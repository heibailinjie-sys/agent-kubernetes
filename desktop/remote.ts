import { Client, ClientChannel } from "ssh2";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { posix } from "node:path";
import { parseVersion, sessionArgs } from "./codeagent";
import { sleep, privateReviewPath, type Role } from "./core";

export type Endpoint = {
  host: string;
  port: number;
  username: string;
  container: string;
  fingerprint: string;
};
export type Remote = Endpoint & { password: string };
export function endpoint(raw: Endpoint): Endpoint {
  const { host, port, username, container, fingerprint } = raw;
  if (!isIP(host))
    throw Error(
      "配置 · 宿主机 IP 无效。请填写 IPv4 或 IPv6 地址，端口单独填写。",
    );
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("配置 · SSH 端口必须是 1 到 65535 的整数。");
  if (!username || /[\s\x00]/.test(username))
    throw Error("配置 · SSH 用户名不能为空或包含空格。");
  if (!container || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(container))
    throw Error(
      "配置 · 容器名称或 ID 须以字母或数字开头，其余只能包含字母、数字、点、下划线和连字符。",
    );
  return { host, port, username, container, fingerprint: fingerprint || "" };
}
export function sameLogin(a: Endpoint | undefined, b: Endpoint) {
  return (
    !!a &&
    a.host === b.host &&
    a.port === b.port &&
    a.username === b.username &&
    a.fingerprint === b.fingerprint
  );
}
export class HostKey extends Error {
  constructor(public fingerprint: string) {
    super("SSH 主机指纹未确认或与保存值不一致。请先向管理员核实主机身份。");
  }
}
// Match known diagnostics only. SSH banners, stderr and shell output may contain secrets.
export function sshFailure(e: {
  code?: string;
  level?: string;
  message?: string;
}) {
  switch (e.code) {
    case "ECONNREFUSED":
      return Error(
        "网络 · 连接被拒绝（ECONNREFUSED）。请核对 SSH 端口和宿主机 sshd 监听状态。",
      );
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return Error(
        "网络 · 目标不可达（" + e.code + "）。请检查 IP、VPN 和路由。",
      );
    case "ETIMEDOUT":
      return Error(
        "网络 · 连接超时（ETIMEDOUT）。请检查 VPN、防火墙和端口放行规则。",
      );
    case "ECONNRESET":
      return Error(
        "SSH · 连接被重置（ECONNRESET）。请检查服务端连接限制及 sshd 日志。",
      );
  }
  if (
    e.level === "client-authentication" ||
    /authentication methods failed/i.test(e.message || "")
  )
    return Error(
      "SSH 认证 · 服务器未接受登录。请核对 SSH 用户名、密码及服务器是否允许密码登录。",
    );
  if (e.level === "client-timeout")
    return Error(
      "SSH · 12 秒内未完成连接或握手。请核对网络、SSH 端口和服务端响应。",
    );
  if (
    e.level === "handshake" ||
    /handshake|key exchange/i.test(e.message || "")
  )
    return Error(
      "SSH 握手 · 协商失败。请确认端口提供 SSH 服务，并检查双方支持的密钥交换和加密算法。",
    );
  return Error("SSH · 未能建立会话。请核对 SSH 服务状态和服务端登录日志。");
}

export function containerFailure(stderr: string, code?: number) {
  const suffix = Number.isInteger(code) ? "（退出码 " + code + "）" : "";
  const error = (reason: string, hint: string) =>
    Error(reason + suffix + "。" + hint);
  if (
    /chdir to cwd|working directory|(?:bash|environment): (?:line \d+: )?cd:|invalid mount config/i.test(
      stderr,
    )
  )
    return error(
      "项目目录 · 无法进入容器内工作目录",
      "请核对容器内绝对路径、挂载和目录访问权限。",
    );
  if (/no such container|no such object/i.test(stderr))
    return error(
      "Docker · 未找到容器",
      "请在宿主机用 docker ps -a 核对容器名或 ID。",
    );
  if (
    /is not running|is paused|is restarting|container .* stopped/i.test(stderr)
  )
    return error(
      "Docker · 容器未运行、已暂停或正在重启",
      "请用 docker ps -a 查看容器状态。",
    );
  if (
    /permission denied.*(?:docker|daemon)|docker\.sock.*permission denied|authorization denied/i.test(
      stderr,
    )
  )
    return error(
      "Docker · 当前 SSH 用户没有访问权限",
      "请用相同账号在宿主机运行 docker ps，核对 Docker 套接字权限。",
    );
  if (
    /cannot connect to the docker daemon|is the docker daemon running|docker\.sock.*(?:refused|no such file)/i.test(
      stderr,
    )
  )
    return error(
      "Docker · 无法连接守护进程",
      "请检查宿主机 Docker 服务和套接字。",
    );
  if (/docker: (?:command )?not found/i.test(stderr))
    return error(
      "宿主机 · 找不到 docker 命令",
      "请检查 Docker 安装及 SSH 非交互会话的 PATH。",
    );
  if (/exec: ["']?bash["']?:|bash: (?:command )?not found/i.test(stderr))
    return error(
      "容器 · 无法启动 Bash",
      "请确认镜像中已安装 bash 且允许执行。",
    );
  return error(
    "容器 · docker exec 执行失败",
    "请用相同 SSH 账号检查容器状态、项目目录和 Bash 启动脚本。",
  );
}
function connect(r: Remote) {
  return new Promise<Client>((resolve, reject) => {
    const ssh = new Client();
    let mismatch: HostKey | undefined;
    ssh.on("error", (err) => {
      reject(mismatch || sshFailure(err));
      ssh.destroy();
    });
    ssh.once("close", () => reject(mismatch || Error("SSH 连接已关闭")));
    ssh.once("ready", () => resolve(ssh));
    ssh.connect({
      host: r.host,
      port: r.port,
      username: r.username,
      password: r.password,
      readyTimeout: 12000,
      keepaliveInterval: 5000,
      keepaliveCountMax: 3,
      hostVerifier: (key: Buffer) => {
        const fp =
          "SHA256:" +
          createHash("sha256").update(key).digest("base64").replace(/=+$/, "");
        if (fp !== r.fingerprint) mismatch = new HostKey(fp);
        return !mismatch;
      },
    });
  });
}
export const quote = (v: string) => "'" + v.replaceAll("'", "'\\''") + "'";
function docker(r: Remote, script: string, tty = false, cwd = "") {
  return (
    "docker exec " +
    (tty ? "-it -e TERM=xterm-256color " : "") +
    (cwd ? "-w " + quote(cwd) + " " : "") +
    quote(r.container) +
    " bash " +
    "-c " +
    quote(tty ? login(script) : script)
  );
}
async function run(r: Remote, script: string, cwd = "") {
  const ssh = await connect(r);
  try {
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          Error(
            "容器 · SSH 已连接，但远程命令在 15 秒内未完成。请检查 Docker 响应、Bash 启动脚本和 CodeAgent 启动耗时。",
          ),
        );
        ssh.destroy();
      }, 15000);
      function fail(message: string) {
        clearTimeout(timer);
        reject(Error(message));
      }
      ssh.once("close", () =>
        fail("SSH · 远程命令完成前连接已断开，请检查网络和服务端日志。"),
      );
      ssh.exec(docker(r, script, false, cwd), (err, ch) => {
        if (err)
          return fail(
            "SSH · 无法打开远程命令通道。请检查账号执行权限和 SSH 会话数限制。",
          );
        const chunks: Buffer[] = [];
        let size = 0;
        let stderr = "";
        ch.stderr.on("data", (buf: Buffer) => {
          if (stderr.length < 8192)
            stderr += buf.toString("utf8", 0, 8192 - stderr.length);
        });
        ch.on("error", () =>
          fail("SSH · 远程命令通道异常中断，请检查连接稳定性。"),
        )
          .on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > 1000000) {
              fail("容器 · 命令输出超过 1 MB 限制，请检查启动脚本或结果文件。");
              ssh.destroy();
            } else chunks.push(chunk);
          })
          .on("close", (code: number) => {
            clearTimeout(timer);
            if (code === 0) resolve(Buffer.concat(chunks).toString());
            else reject(containerFailure(stderr, code));
          });
        ch.end();
      });
    });
  } finally {
    ssh.end();
  }
}

// Prefer the login PATH. Interactive Bash also loads ~/.bashrc in many lab containers.
function login(script: string) {
  return (
    "exec bash -lc " +
    quote(
      "if type -P codeagent >/dev/null; then " +
        script +
        "; else exec bash -ic " +
        quote(script) +
        "; fi",
    )
  );
}
export async function probe(r: Remote, cwd: string) {
  const attempts: string[] = [];
  for (const flag of ["--version", "-version"]) {
    const script =
      "if ! type -P codeagent >/dev/null; then echo AK_CLI_MISSING; else " +
      "if v=$(codeagent " +
      flag +
      ' 2>&1); then printf "AK_CLI_OK\\n%s\\n" "$v"; else echo AK_CLI_EXIT=$?; fi; fi';
    const output = await run(r, login(script), cwd);
    const result = output.match(/^AK_CLI_(MISSING|EXIT=(\d+)|OK)\r?$/m);
    if (result?.[1] === "MISSING")
      throw Error(
        "CodeAgent · 容器内找不到可执行的 codeagent。请在同一容器用 bash -ic 'type -P codeagent' 检查安装和 PATH。",
      );
    if (result?.[1] === "OK") {
      try {
        return parseVersion(output.slice(result.index! + result[0].length));
      } catch {
        attempts.push(flag + " 未返回有效版本号");
      }
    } else
      attempts.push(
        flag + (result?.[2] ? " 退出码 " + result[2] : " 未执行到版本检测"),
      );
  }
  throw Error(
    "CodeAgent · 版本检测失败（" +
      attempts.join("，") +
      "）。请在容器内核对 Bash 初始化脚本和 codeagent -version 输出。",
  );
}
export function remoteFiles(r: Remote, project: string) {
  return {
    identity: JSON.stringify([
      r.host,
      r.port,
      r.username,
      r.container,
      r.fingerprint,
    ]),
    health: () => probe(r, project),
    async create(name: string) {
      if (!/^\.codeagent-result-[\w-]+$/.test(name))
        throw Error("输出目录无效");
      const folder = posix.join(project, name);
      await run(r, "umask 077; mkdir -- " + quote(folder));
      return folder;
    },
    async read(folder: string, allowMissing = false) {
      if (
        (posix.dirname(folder) !==
          posix.normalize(project).replace(/\/$/, "") &&
          !(project === "/" && posix.dirname(folder) === "/")) ||
        !/^\.codeagent-result-[\w-]+$/.test(posix.basename(folder))
      )
        throw Error("输出目录不匹配");
      const data = await run(
        r,
        "set -e; d=" +
          quote(folder) +
          '; f="$d/final.md"; test ! -L "$d" && test ! -L "$f" && ' +
          (allowMissing
            ? 'if test -d "$d" && test -x "$d" && test ! -e "$f"; then exit 0; fi && '
            : "") +
          'test -f "$f" && test "$(stat -c %h -- "$f")" = 1 && head -c 1000001 -- "$f"',
      );
      return data.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    },
  };
}

// The tty control channel is not proof of exit. Check the original Linux PID and
// start time from a separate docker exec, including after transport failure.
export function processScript(pid: number, start: string, stop: boolean) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || !/^\d+$/.test(start))
    throw Error("远程进程标识无效");
  return [
    "set -e",
    "test -r /proc/self/stat || exit 2",
    "pid=" + pid,
    "start=" + start,
    "check(){",
    '  if [ ! -d "/proc/$pid" ]; then echo gone; exit 0; fi',
    '  s=$(cat "/proc/$pid/stat") || exit 2',
    '  s=$(printf "%s" "$s" | sed "s/^.*) //")',
    '  set -- $s; test "$#" -ge 20 || exit 2',
    '  if [ "${20}" != "$start" ]; then echo gone; exit 0; fi',
    "}",
    "check",
    ...(stop
      ? [
          'kill -TERM "$pid" || true',
          "for i in {1..20}; do sleep .1; check; done",
          'kill -KILL "$pid" || true',
          "for i in {1..20}; do sleep .1; check; done",
        ]
      : []),
    "echo alive",
  ].join("\n");
}

export async function remoteTerminal(
  r: Remote,
  cwd: string,
  id: string,
  role: Role,
  resume?: string,
) {
  const args = sessionArgs(role, resume);
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error("无效会话标识");
  const review = role === "review";
  if (review && !privateReviewPath(cwd))
    throw Error("独立审查必须使用新的私有目录");
  const ssh = await connect(r);
  const marker = "AK-" + id + ":";
  const script =
    (review
      ? "umask 077; mkdir -m 700 -- " + quote(cwd) + " || exit 2; "
      : "") +
    "cd -- " +
    quote(cwd) +
    " || exit 2; s=$(cat /proc/$$/stat) || exit 2; tick=$(printf '%s' \"$s\" | sed 's/^.*) //' | cut -d' ' -f20); printf '\\n" +
    marker +
    '%s:%s\\n\' "$$" "$tick"; exec ' +
    ["codeagent", ...args].join(" ");
  let pid = 0,
    start = "",
    closed = false,
    stopping = false,
    verifying = false;
  let exit: (confirmed: boolean) => void = () => {},
    data: (s: string) => void = (chunk) => {
      initial += chunk;
    };
  let ch: ClientChannel;
  const verify = async () => {
    if (verifying || !pid) return;
    verifying = true;
    let confirmed = false;
    try {
      for (let i = 0; i < 2; i++) {
        try {
          const check = processScript(pid, start, stopping || closed);
          // The host exits immediately after confirmation. Clean up in the same
          // SSH command, only after PID verification and only if still empty.
          const state = await run(
            r,
            review
              ? "status=$(\n" +
                  check +
                  "\n) || exit 2\n" +
                  'if [ "$status" = gone ]; then rmdir -- ' +
                  quote(cwd) +
                  " 2>/dev/null || true; fi\n" +
                  'echo "$status"'
              : check,
          );
          if (state.trim() === "gone") {
            confirmed = true;
            break;
          }
        } catch {}
        await sleep(300);
      }
    } finally {
      ssh.end();
      exit(confirmed);
    }
  };
  let initial = "";
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer);
        closed = true;
        reject(Error("远程终端启动失败"));
        void verify();
      };
      const timer = setTimeout(fail, 12000);
      ssh.once("close", fail);
      ssh.exec(
        docker(r, script, true, review ? "" : cwd),
        { pty: { term: "xterm-256color", cols: 142, rows: 42 } },
        (err, stream) => {
          if (err || closed) return fail();
          ch = stream;
          ch.stderr.resume();
          ch.on("error", fail).once("close", fail);
          ch.setEncoding("utf8");
          ch.on("data", (s: string) => {
            if (pid) {
              data(s);
              return;
            }
            initial += s;
            const m = new RegExp(marker + "(\\d+):(\\d+)\\r*\\n").exec(initial);
            if (!m) {
              if (initial.length > 65536) fail();
              return;
            }
            pid = Number(m[1]);
            start = m[2];
            initial = initial.slice(m.index + m[0].length);
            clearTimeout(timer);
            resolve();
          });
        },
      );
    });
  } catch (e) {
    ssh.destroy();
    throw e;
  }
  return {
    pid,
    write: (s: string) => {
      if (!closed) ch.write(s);
    },
    resize: (cols: number, rows: number) => {
      if (!closed) ch.setWindow(rows, cols, 0, 0);
    },
    onData: (fn: typeof data) => {
      data = fn;
      if (initial) fn(initial);
    },
    onExit: (fn: typeof exit) => {
      exit = fn;
    },
    kill: () => {
      stopping = true;
      void verify();
    },
  };
}
