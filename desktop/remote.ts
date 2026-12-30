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

// Only send fixed classifications across the terminal boundary. A Docker PTY
// may merge stderr into stdout; neither stream is safe to put in activity logs.
export function terminalFailure(output: string, code?: number, review = false) {
  const suffix = Number.isInteger(code) ? "（退出码 " + code + "）" : "";
  if (/ak-exec-no-directory/.test(output))
    return Error(
      "执行临时目录创建失败" +
        suffix +
        "，请检查容器 /tmp、/var/tmp 或主目录的权限及空间。",
    );
  if (review && /ak-review-no-directory/.test(output))
    return Error(
      "审查目录创建失败" +
        suffix +
        "，/tmp、/var/tmp 和用户主目录均无法创建或进入私有目录，请检查挂载、权限及剩余空间。",
    );
  if (!review && /ak-review-collision/.test(output))
    return Error("执行临时目录已存在，拒绝复用" + suffix);
  if (review && /ak-review-collision/.test(output))
    return Error(
      "审查目录创建失败" + suffix + "，随机目录名已存在，拒绝复用。",
    );
  if (review && /ak-review-tmp-unavailable/.test(output))
    return Error(
      "审查临时目录 /tmp 不存在或不可进入" +
        suffix +
        "，请检查容器挂载与目录权限。",
    );
  if (review && /ak-review-cd-failed/.test(output))
    return Error(
      "无法进入刚创建的私有审查目录" + suffix + "，请检查 /tmp 权限及挂载。",
    );
  if (review && code === 126)
    return Error(
      (/chdir to cwd|working directory/i.test(output)
        ? "Docker 无法进入审查启动目录 /，请检查容器根目录挂载及运行时"
        : "审查启动命令无法执行，请检查容器 Bash 执行权限和登录脚本") + suffix,
    );
  if (/ak-proc-unavailable|\/proc\/\d+\/stat:/.test(output))
    return Error(
      "读取容器 PID 或进程启动时间失败" +
        suffix +
        "，请检查 /proc 挂载与访问权限。",
    );
  if (/mkdir:.*ak-review-/i.test(output))
    return Error(
      "审查目录创建失败" + suffix + "，请检查容器临时目录权限、空间及 inode。",
    );
  if (/no space left on device|disk quota exceeded/i.test(output))
    return Error("容器空间或配额不足" + suffix + "，请检查磁盘及 inode。");
  if (
    /resource temporarily unavailable|cannot allocate memory|unable to start container process.*fork/i.test(
      output,
    )
  )
    return Error(
      "容器进程或内存资源不足" + suffix + "，请检查进程数和内存限制。",
    );
  if (
    /(?:command not found.*codeagent|codeagent: (?:command )?not found|exec: codeagent:)/i.test(
      output,
    )
  )
    return Error("容器找不到 CodeAgent" + suffix + "，请检查登录环境的 PATH。");
  if (
    /(?:not a tty|not a terminal|pseudo-terminal allocation|input device is not a tty)/i.test(
      output,
    )
  )
    return Error(
      "容器终端分配失败" + suffix + "，请检查 SSH PTY 及容器终端支持。",
    );
  return containerFailure(output, code);
}
export function panicSignature(output: string) {
  return /(?:^|[\r\n])\s*(?:panic:|fatal error:|thread '[^'\r\n]{1,120}' panicked at |panic\([^)\n]{1,60}\):)/im.test(
    output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""),
  );
}

// Some CLI shell helpers ignore TMPDIR and write /tmp/codeagent-*-cwd.
// Only repair a missing container directory. Never replace links, chmod
// existing paths, or escalate privileges.
export const executionTempSetup = [
  "if [[ ! -e /tmp && ! -L /tmp && $EUID == 0 ]]; then",
  "  if mkdir -m 1777 -- /tmp 2>/dev/null; then echo ak-exec-tmp-created >&2; fi",
  "fi",
].join("\n");

// Try the actual mkdir and cd in the launch shell. A separate access probe
// can succeed on a read-only mount or race another session.
function selectPrivateDirectory(name: string, review: boolean) {
  return [
    review ? "umask 077" : executionTempSetup,
    "ak_dir=''",
    'for ak_base in /tmp /var/tmp "${HOME:-}"; do',
    '  [[ "$ak_base" == /* && "$ak_base" != / && ! "$ak_base" =~ [[:cntrl:]] ]] || continue',
    '  test -d "$ak_base" && test -x "$ak_base" || continue',
    '  ak_path="$ak_base"/' + name,
    '  if [[ -e "$ak_path" || -L "$ak_path" ]]; then echo ak-review-collision >&2; exit 2; fi',
    '  mkdir -m 700 -- "$ak_path" 2>/dev/null || continue',
    '  if [[ ! -L "$ak_path" && -O "$ak_path" ]] && cd -P -- "$ak_path" 2>/dev/null; then',
    '    ak_dir="$PWD"',
    '    export TMPDIR="$ak_dir" TMP="$ak_dir" TEMP="$ak_dir"',
    "    break",
    "  fi",
    '  rmdir -- "$ak_path" 2>/dev/null || true',
    "done",
    review
      ? 'if [[ -z "$ak_dir" ]]; then echo ak-review-no-directory >&2; exit 2; fi'
      : 'if [[ -z "$ak_dir" ]]; then echo ak-exec-no-directory >&2; exit 2; fi',
    "",
  ].join("\n");
}

export async function remoteTerminal(
  r: Remote,
  cwd: string,
  id: string,
  role: Role,
  resume?: string,
  diagnostic: (message: string, fatal?: boolean) => void = () => {},
) {
  const args = sessionArgs(role, resume);
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error("无效会话标识");
  const review = role === "review";
  if (review && !privateReviewPath(cwd))
    throw Error("独立审查必须使用新的私有目录");
  const ssh = await connect(r);
  const marker = "AK-" + id + ":";
  const tempName = review ? posix.basename(cwd) : "ak-exec-" + id;
  let tempPath = "";
  const script =
    "type -P codeagent >/dev/null || { echo 'codeagent: command not found' >&2; exit 127; }; " +
    selectPrivateDirectory(tempName, review) +
    (review
      ? ""
      : "cd -- " +
        quote(cwd) +
        ' || { rmdir -- "$ak_dir" 2>/dev/null; exit 2; }; ') +
    "s=$(cat /proc/$$/stat) || { echo ak-proc-unavailable >&2; exit 2; }; tick=$(printf '%s' \"$s\" | sed 's/^.*) //' | cut -d' ' -f20); [[ $tick =~ ^[0-9]+$ ]] || { echo ak-proc-unavailable >&2; exit 2; }; printf '\\n" +
    marker +
    '%s:%s:%s\\n\' "$$" "$tick" "$ak_dir"; exec ' +
    ["codeagent", ...args].join(" ");
  let pid = 0,
    start = "",
    closed = false,
    stopping = false,
    verifying = false;
  let exitResult: boolean | undefined,
    panic = false,
    tail = "",
    errTail = "";
  let exit: (confirmed: boolean) => void = (ok) => {
      exitResult = ok;
    },
    data: (s: string) => void = (chunk) => {
      initial += chunk;
    };
  let ch: ClientChannel;
  const verify = async () => {
    if (verifying || exitResult !== undefined || !pid) return;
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
            "status=$(\n" +
              check +
              "\n) || exit 2\n" +
              'if [ "$status" = gone ]; then rmdir -- ' +
              quote(tempPath) +
              " 2>/dev/null || true; fi\n" +
              'echo "$status"',
            "/",
          );
          if (state.trim() === "gone") {
            confirmed = true;
            break;
          }
        } catch (e) {
          if (i === 1)
            diagnostic(
              "退出核验命令失败，请检查 SSH、Docker 和 /proc 访问权限",
            );
        }
        await sleep(300);
      }
    } finally {
      closed = true;
      exitResult = confirmed;
      ssh.end();
      if (!confirmed) diagnostic("PID 与启动时间核验未能确认远程进程退出");
      exit(confirmed);
    }
  };
  let initial = "";
  try {
    await new Promise<void>((resolve, reject) => {
      const began = Date.now();
      let code: number | undefined,
        signal = "",
        stderr = "";
      function observe(chunk: string, isError = false) {
        if (!review || panic) return;
        const combined = (isError ? errTail : tail) + chunk;
        if (isError) errTail = combined.slice(-256);
        else tail = combined.slice(-256);
        if (panicSignature(combined)) {
          panic = true;
          diagnostic(
            "检测到 CodeAgent panic 或致命错误标记（" +
              (stopping ? "退出阶段" : "运行阶段") +
              "）",
            !stopping,
          );
        }
      }
      const ended = (reason: string) => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        const elapsed = Math.round((Date.now() - began) / 100) / 10 + " 秒";
        if (!pid) {
          const detail = terminalFailure(initial + "\n" + stderr, code, review);
          reject(
            Error(
              "远程终端启动失败 · " +
                reason +
                " · 未收到 PID 标记 · " +
                elapsed +
                " · " +
                detail.message,
            ),
          );
          return;
        }
        if (
          !stopping ||
          panic ||
          (code !== undefined && code !== 0 && code !== 143)
        ) {
          diagnostic(
            "远程终端" +
              (stopping ? "退出" : "提前结束") +
              " · " +
              reason +
              " · " +
              elapsed +
              (code === undefined ? "" : " · 退出码 " + code) +
              (signal ? " · " + signal : "") +
              (code === 127 ? " · 请核对容器 CodeAgent 的 PATH" : ""),
            !stopping,
          );
        }
        void verify();
      };
      const timer = setTimeout(() => ended("等待 Docker PTY 超时"), 12000);
      ssh.once("error", (e) => ended(sshFailure(e).message));
      ssh.once("close", () => ended("SSH 连接关闭"));
      ssh.exec(
        docker(r, script, true, review ? "/" : cwd),
        { pty: { term: "xterm-256color", cols: 142, rows: 42 } },
        (err, stream) => {
          if (err) return ended("SSH 拒绝打开 PTY 或执行通道");
          if (closed) {
            stream.destroy();
            return;
          }
          ch = stream;
          ch.stderr.setEncoding("utf8");
          ch.stderr.on("data", (s: string) => {
            if (!pid) stderr = (stderr + s).slice(-8192);
            else observe(s, true);
          });
          ch.stderr.on("error", () => ended("SSH 标准错误通道异常"));
          ch.on("error", () => ended("SSH PTY 通道异常"));
          ch.on("exit", (status: number | null, sig?: string) => {
            if (typeof status === "number") code = status;
            if (
              sig &&
              /^(?:SIG)?(?:ABRT|SEGV|KILL|TERM|HUP|INT|PIPE|BUS|ILL)$/.test(sig)
            )
              signal = sig;
          });
          ch.once("close", (status?: number) => {
            if (Number.isInteger(status)) code = status;
            ended("SSH PTY 关闭");
          });
          ch.setEncoding("utf8");
          ch.on("data", (s: string) => {
            if (closed) return;
            if (pid) {
              observe(s);
              data(s);
              return;
            }
            initial += s;
            const m = new RegExp(
              marker + "(\\d+):(\\d+)" + ":([^\\r\\n]+)" + "\\r*\\n",
            ).exec(initial);
            if (!m) {
              if (initial.length > 65536) ended("启动输出超过 64 KiB");
              return;
            }
            {
              const actual = m[3];
              if (
                !posix.isAbsolute(actual) ||
                posix.normalize(actual) !== actual ||
                /[\x00-\x1f\x7f]/.test(actual) ||
                posix.basename(actual) !== tempName
              )
                return ended("私有临时目录标记无效");
              tempPath = actual;
              if (review) cwd = actual;
              const parent = posix.dirname(actual);
              diagnostic(
                (review ? "已创建私有审查目录 · " : "已创建执行临时目录 · ") +
                  (parent === "/tmp" || parent === "/var/tmp"
                    ? parent
                    : "用户主目录或挂载路径"),
              );
            }
            if (!review) {
              if ((initial + stderr).includes("ak-exec-tmp-created"))
                diagnostic("已在容器内补建缺失的 /tmp（1777）");
              if (!tempPath.startsWith("/tmp/"))
                diagnostic(
                  "已回退临时目录。若工具固定写入 /tmp，请检查容器该目录是否可用。",
                );
            }
            pid = Number(m[1]);
            start = m[2];
            if (!Number.isSafeInteger(pid) || pid <= 1) {
              pid = 0;
              return ended("进程标记无效");
            }
            initial = initial.slice(m.index + m[0].length);
            observe(initial);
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
    reviewDirectory: review ? cwd : undefined,
    pid,
    write: (s: string) => {
      if (!closed && !stopping && ch.writable) ch.write(s);
    },
    resize: (cols: number, rows: number) => {
      if (!closed) ch.setWindow(rows, cols, 0, 0);
    },
    onData: (fn: typeof data) => {
      data = fn;
      if (initial) fn(initial);
      initial = "";
    },
    onExit: (fn: typeof exit) => {
      exit = fn;
      if (exitResult !== undefined) fn(exitResult);
    },
    gracefulExit: () => {
      if (closed || stopping || !review || !ch.writable) return false;
      stopping = true;
      ch.write("\x04");
      // Keep SSH and both PTYs alive while the TUI restores the terminal.
      setTimeout(() => {
        if (closed || verifying) return;
        diagnostic("审查退出等待 2 秒未结束，转为核对 PID 和启动时间后终止");
        void verify();
      }, 2000);
      return true;
    },
    kill: () => {
      stopping = true;
      void verify();
    },
  };
}
