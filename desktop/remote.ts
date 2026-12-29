import { Client, ClientChannel } from "ssh2";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { posix } from "node:path";
import { parseVersion, sessionArgs } from "./codeagent";
import { sleep, type Role } from "./core";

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
  if (
    !isIP(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !username ||
    /[\s\x00]/.test(username) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(container)
  )
    throw Error("请检查宿主机 IP、SSH 端口、用户名和容器名称");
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
    super("SSH 主机指纹未确认或已改变");
  }
}
function connect(r: Remote) {
  return new Promise<Client>((resolve, reject) => {
    const ssh = new Client();
    let mismatch: HostKey | undefined;
    ssh.on("error", () => {
      reject(
        mismatch || Error("SSH 连接或认证失败，请检查地址、端口、账号和密码"),
      );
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
      const fail = () =>
        reject(
          Error("容器命令失败，请检查 Docker 权限、容器状态、Bash 和项目目录"),
        );
      const timer = setTimeout(() => {
        fail();
        ssh.destroy();
      }, 15000);
      ssh.once("close", () => {
        clearTimeout(timer);
        fail();
      });
      ssh.exec(docker(r, script, false, cwd), (err, ch) => {
        if (err) return fail();
        const chunks: Buffer[] = [];
        let size = 0;
        ch.stderr.resume();
        ch.on("error", fail)
          .on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > 1000000) {
              fail();
              ssh.destroy();
            } else chunks.push(chunk);
          })
          .on("close", (code: number) => {
            clearTimeout(timer);
            if (code === 0) resolve(Buffer.concat(chunks).toString());
            else fail();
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
  // Discard failed CLI output, but propagate SSH and Docker errors.
  const version = (flag: string) =>
    run(r, login(`v=$(codeagent ${flag} 2>&1) && echo "$v" || true`), cwd);
  const output = await version("--version");
  try {
    return parseVersion(output);
  } catch {
    return parseVersion(await version("-version"));
  }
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
    async read(folder: string) {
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
          '; f="$d/final.md"; test ! -L "$d" && test ! -L "$f" && test -f "$f" && test "$(stat -c %h -- "$f")" = 1 && head -c 1000001 -- "$f"',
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
) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error("无效会话标识");
  const ssh = await connect(r);
  const marker = "AK-" + id + ":";
  const script =
    "cd -- " +
    quote(cwd) +
    " || exit 2; s=$(cat /proc/$$/stat) || exit 2; tick=$(printf '%s' \"$s\" | sed 's/^.*) //' | cut -d' ' -f20); printf '\\n" +
    marker +
    '%s:%s\\n\' "$$" "$tick"; exec ' +
    ["codeagent", ...sessionArgs(role)].join(" ");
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
          const state = await run(
            r,
            processScript(pid, start, stopping || closed),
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
        docker(r, script, true, cwd),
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
