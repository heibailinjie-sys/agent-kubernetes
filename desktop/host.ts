// Dedicated per-terminal child. No renderer, GitHub token or network listener.
import { Terminal } from "@xterm/headless";
import { createServer, Socket } from "node:net";
import { createInterface } from "node:readline";
import { spawn } from "node-pty";
import { join, extname, isAbsolute } from "node:path";
import { existsSync } from "node:fs";
import { identify, Meta, toolHeader, Activity } from "./core";

function command(input: string) {
  if (process.platform !== "win32")
    return { file: input || "codeagent", args: [] as string[] };
  let file = input;
  const paths = process.env.PATH?.split(";") || [];
  if (!file)
    for (const dir of paths) {
      if (!isAbsolute(dir.replace(/"/g, ""))) continue;
      const found = [".exe", ".cmd", ".bat", ".ps1"]
        .map((x) => join(dir.replace(/"/g, ""), "codeagent" + x))
        .find(existsSync);
      if (found) {
        file = found;
        break;
      }
    }
  if (!file) throw Error("未找到 CodeAgent，请在设置中选择执行入口");
  switch (extname(file).toLowerCase()) {
    case ".exe":
      return { file, args: [] };
    case ".ps1": {
      const pwsh = paths
        .map((d) => d.replace(/"/g, ""))
        .filter(isAbsolute)
        .map((d) => join(d, "pwsh.exe"))
        .find(existsSync);
      if (!pwsh) throw Error("未找到 pwsh.exe，请选择 .cmd 或 .exe 入口");
      return { file: pwsh, args: ["-NoLogo", "-NoProfile", "-File", file] };
    }
    case ".cmd":
    case ".bat":
      if (/[%"\r\n]/.test(file)) throw Error("启动路径包含特殊字符");
      return {
        file: process.env.ComSpec || "cmd.exe",
        args: '/d /v:off /s /c ""' + file + '""',
      };
    default:
      throw Error("请选择 .exe、.cmd、.bat 或 .ps1");
  }
}
async function start() {
  let boot = "";
  for await (const data of process.stdin) boot += data;
  const meta: Meta & { entry: string } = JSON.parse(boot);
  const term = new Terminal({
    allowProposedApi: true,
    cols: 142,
    rows: 42,
    scrollback: 0,
  });
  const cmd = command(meta.entry);
  const env = { ...process.env, TERM: "xterm-256color" } as NodeJS.ProcessEnv;
  for (const key in env)
    if (
      /^(?:ELECTRON_RUN_AS_NODE|BRIDGE_GITHUB_TOKEN|GITHUB_TOKEN|GH_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|NODE_OPTIONS)$/i.test(
        key,
      )
    )
      delete env[key];
  const p = spawn(cmd.file, cmd.args, {
    cwd: meta.cwd,
    env,
    name: "xterm-256color",
    cols: 142,
    rows: 42,
    useConpty: true,
  });
  let conn: Socket | undefined,
    history = "",
    manual = meta.role === "manual",
    dirty = true,
    lease = Date.now(),
    busy = false;
  let info = identify([]),
    since = Date.now(),
    pending = false;
  const changes: string[] = [],
    tools = new Set<string>();
  const activity = new Activity();
  let dispatched = false;
  function send(packet: any) {
    if (conn?.writable) conn.write(JSON.stringify(packet) + "\n");
  }
  function change(s: string) {
    changes.unshift(
      new Date().toLocaleTimeString("zh-CN", { hour12: false }) + "  " + s,
    );
    changes.length = Math.min(changes.length, 40);
  }
  function screen() {
    return Array.from(
      { length: term.rows },
      (_, i) =>
        term.buffer.active
          .getLine(term.buffer.active.baseY + i)
          ?.translateToString(true) ?? "",
    );
  }
  function refresh() {
    if (!dirty) return;
    dirty = false;
    const lines = screen(),
      next = identify(lines);
    if (next.phase !== info.phase) {
      since = Date.now();
      change(next.label);
    }
    if (next.phase === "running") {
      pending = false;
      // Slice xterm cells, not JS string indices (wide CJK characters).
      const edge = lines
        .map((l) => l.match(/^ *╭─{12,}╮/)?.[0].length)
        .findLast(Boolean);
      const conversation = lines.map((l, i) =>
        edge
          ? (term.buffer.active
              .getLine(term.buffer.active.baseY + i)
              ?.translateToString(true, 0, edge) ?? "")
          : l,
      );
      for (const l of conversation) {
        const tool = toolHeader(l);
        if (tool) tools.add(tool.name);
      }
      if (
        meta.role === "worker" &&
        dispatched &&
        !manual &&
        !busy &&
        !secondEsc &&
        activity.capture(conversation, meta.showThought !== false)
      ) {
        p.write("\x0f");
        change("已发送 Ctrl+O 展开详情");
      }
    }
    info = next;
  }
  function status() {
    refresh();
    send({
      status: {
        ...info,
        manual,
        pid: p.pid,
        tools: [...tools],
        actions: activity.actions,
        latest: activity.latest,
        changes,
        cols: term.cols,
        rows: term.rows,
        ready:
          !manual &&
          !pending &&
          !busy &&
          (info.phase === "idle" ||
            (meta.role === "worker" && info.phase === "interrupted")) &&
          Date.now() - since >= 800,
      },
      screen:
        meta.role === "review" && info.phase === "done"
          ? screen().join("\n")
          : undefined,
    });
  }
  let secondEsc: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    clearTimeout(secondEsc);
    try {
      p.kill();
    } finally {
      setTimeout(() => process.exit(), 1100);
    }
  }
  p.onExit(() => {
    clearTimeout(secondEsc);
    send({ exit: true });
    setTimeout(() => process.exit(), 100);
  });
  p.onData((data) => {
    history = (history + data).slice(-2000000);
    term.write(data, () => (dirty = true));
    send({ data });
  });
  function input(m: any) {
    lease = Date.now();
    if (stopping || m.op === "ping") return;
    if (m.op === "stop") return stop();
    if (
      m.op === "capture" &&
      meta.role === "worker" &&
      typeof m.id === "string"
    ) {
      // Wait for all PTY bytes already received to reach xterm. Never use replay history.
      term.write("", () => {
        if (stopping || manual) return;
        const buffer = term.buffer.active;
        send({
          frameId: m.id,
          frame: {
            at: new Date().toISOString(),
            cols: term.cols,
            rows: term.rows,
            x: buffer.cursorX + 1,
            y: buffer.cursorY + 1,
            lines: screen(),
          },
        });
      });
      return;
    }
    if (
      m.op === "resize" &&
      meta.role !== "review" &&
      Number.isInteger(m.cols) &&
      Number.isInteger(m.rows)
    ) {
      const w = Math.min(400, Math.max(40, m.cols)),
        h = Math.min(150, Math.max(12, m.rows));
      p.resize(w, h);
      term.resize(w, h);
      dirty = true;
      return;
    }
    if (m.op === "mode" && meta.role !== "review") {
      manual = !!m.manual;
      if (manual) {
        clearTimeout(secondEsc);
        secondEsc = undefined;
      }
      change(manual ? "人工接管" : "交还程序");
      status();
      return;
    }
    if (m.op === "pause" && meta.role === "worker") {
      refresh();
      if (manual || busy || info.phase !== "running") return;
      if (secondEsc) return;
      // Separate writes: two adjacent escape bytes can be parsed as a key sequence.
      p.write("\x1b");
      change("远程暂停 · 已发送 Esc 1/2");
      secondEsc = setTimeout(() => {
        dirty = true;
        refresh();
        secondEsc = undefined;
        change("首次 Esc 后复查 · " + info.label);
        if (
          manual ||
          busy ||
          !conn?.writable ||
          !["running", "unknown"].includes(info.phase)
        ) {
          change("远程暂停 · 状态已变化，取消第二次 Esc");
          return;
        }
        p.write("\x1b");
        change("远程暂停 · 已发送 Esc 2/2");
      }, 1000);
      return;
    }
    if (m.op === "dispatch") {
      refresh();
      if (
        manual ||
        (m.correction
          ? meta.role !== "worker" || info.phase !== "interrupted"
          : info.phase !== "idle") ||
        pending ||
        busy ||
        Date.now() - since < 800
      ) {
        if (m.correction) return;
        throw Error("终端未就绪");
      }
      if (
        Buffer.byteLength(m.text) > 48000 ||
        /[\x00-\x1f\x7f-\x9f]/.test(m.text)
      )
        throw Error("输入内容过长或含控制字符");
      pending = true;
      busy = true;
      p.write("\x1b[200~" + m.text + "\x1b[201~");
      setTimeout(() => {
        if (stopping) return;
        dispatched = true;
        p.write("\r");
        busy = false;
      }, 140);
      return;
    }
    if (!manual || busy) throw Error("请先接管终端");
    if (m.op === "key" && typeof m.text === "string" && m.text.length <= 65536)
      p.write(m.text);
    if (
      m.op === "prompt" &&
      typeof m.text === "string" &&
      m.text.trim() &&
      !/[\x00-\x1f]/.test(m.text)
    ) {
      p.write(m.text);
      setTimeout(() => p.write("\r"), 120);
      change("发送指令");
    }
  }
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.setTimeout(10000, () => socket.destroy());
    const lines = createInterface({ input: socket });
    let allowed = false;
    lines.on("line", (line) => {
      try {
        const m = JSON.parse(line);
        if (!allowed) {
          if (m.auth !== meta.secret) return socket.destroy();
          allowed = true;
          conn?.destroy();
          conn = socket;
          lease = Date.now();
          status();
          send({ data: history });
          return;
        }
        if (conn === socket) input(m);
      } catch (e) {
        send({ error: String(e) });
      }
    });
    socket.on("close", () => {
      if (socket === conn) conn = undefined;
    });
  });
  if (process.platform === "win32") server.listen(meta.pipe);
  else server.listen(Number(meta.pipe), "127.0.0.1");
  setInterval(() => {
    if (Date.now() - lease > 180000) stop();
    else if (conn) status();
  }, 350);
}
start().catch((e) => {
  process.stderr.write(String(e));
  process.exitCode = 1;
});
