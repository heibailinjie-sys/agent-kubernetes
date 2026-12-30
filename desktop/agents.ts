import type { Remote } from "./remote";
import { createConnection, Socket } from "node:net";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { openSync, closeSync, fstatSync } from "node:fs";

import { Frame, Meta, Role, Status, uid, sleep, identify } from "./core";
const icuHelp =
  "Windows 桌面运行环境 · Electron 无法读取 ICU 数据（icudtl.dat）。请在任务结束后完全退出并重新启动便携版。若仍失败，请从完整的 win-unpacked 目录运行 Agent Kubernetes.exe，检查临时目录清理和文件隔离记录。";
export function checkRuntime(executable: string) {
  try {
    const fd = openSync(join(dirname(executable), "icudtl.dat"), "r");
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || !stat.size) throw Error();
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw Error(icuHelp + (code ? "（" + code + "）" : ""));
  }
}
export function startupFailure(stderr: string, exit: string) {
  if (
    /icu_util\.cc|Invalid file descriptor to ICU data|icudtl\.dat/i.test(stderr)
  )
    return icuHelp;
  return (
    stderr.trim() ||
    (exit
      ? "本地终端子进程在就绪前退出（" +
        exit +
        "），请检查桌面程序文件是否完整。"
      : "终端启动或重连失败，请核对 CodeAgent 安装、PATH 及启动目录")
  );
}
export class InputReadyTimeout extends Error {}
export class Agent {
  socket?: Socket;
  history = "";
  frameSerial = 0;
  reviewAttempts?: number;
  screen = "";
  private captures = new Map<string, (frame: Frame) => void>();
  async capture(signal: AbortSignal): Promise<Frame> {
    signal.throwIfAborted();
    if (this.closed || this.state.manual || this.meta.role !== "worker")
      throw Error("执行屏幕不可用");
    const id = uid();
    return new Promise((resolve, reject) => {
      const clear = () => {
        this.captures.delete(id);
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
      };
      const abort = () => {
        clear();
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        clear();
        reject(Error("单屏快照超时"));
      }, 3000);
      signal.addEventListener("abort", abort, { once: true });
      this.captures.set(id, (frame) => {
        clear();
        resolve(frame);
      });
      try {
        this.send({ op: "capture", id });
      } catch (e) {
        clear();
        reject(e);
      }
    });
  }
  error = "";
  closed = false;
  confirmedAt?: string;
  state: Status & { ready?: boolean };
  constructor(
    public meta: Meta,
    public notify: (message: any) => void,
  ) {
    this.state = {
      ...identify([]),
      manual: meta.role === "manual",
      tools: [],
      pid: 0,
      cols: 142,
      rows: 42,
      changes: [],
    };
  }
  publicInfo() {
    const { pipe, secret, ...summary } = this.meta;
    return {
      ...summary,
      ...this.state,
      closed: this.closed,
      error: this.error,
    };
  }
  async connect(entry?: string, remote?: Remote) {
    let failure = "",
      exited = "";
    if (entry !== undefined) {
      if (process.platform === "win32" && process.versions.electron)
        checkRuntime(process.execPath);
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
      const child = spawn(process.execPath, [join(__dirname, "host.js")], {
        env,
        detached: true,
        windowsHide: true,
        stdio: ["pipe", "ignore", "pipe"],
      });
      child.stdin!.on("error", () => {});
      child.stdin!.end(JSON.stringify({ ...this.meta, entry, remote }));
      child.stderr!.setEncoding("utf8");
      child.stderr!.on("data", (data) => {
        if (failure.length < 2048)
          failure += String(data).slice(0, 2048 - failure.length);
      });
      child.once("error", (e) => {
        failure = e.message;
        exited = "启动失败";
      });
      child.once("exit", (code, signal) => {
        exited = signal || "退出码 " + code;
      });
      child.unref();
      (child.stderr as any).unref?.();
    }
    const until =
      Date.now() + (entry === undefined ? 1800 : remote ? 30000 : 10000);
    while (Date.now() < until && !exited) {
      const s =
        process.platform === "win32"
          ? createConnection(this.meta.pipe)
          : createConnection(Number(this.meta.pipe), "127.0.0.1");
      const ok = await new Promise<boolean>((res) => {
        s.once("error", () => res(false));
        s.once("connect", () => res(true));
      });
      if (!ok) {
        s.destroy();
        await sleep(120);
        continue;
      }
      this.socket = s;
      s.on("close", () => {
        if (!this.closed) {
          this.closed = true;
          this.notify({ exit: true, unconfirmed: true });
        }
      });
      s.on("error", () => s.destroy());
      createInterface({ input: s }).on("line", (line) => {
        try {
          const m = JSON.parse(line);
          if (m.frameId) {
            this.captures.get(m.frameId)?.(m.frame);
            return;
          }
          if (m.status) this.state = m.status;
          if (m.screen) this.screen = m.screen;
          if (m.data) {
            m.serial = ++this.frameSerial;
            this.history = m.replace
              ? m.data
              : (this.history + m.data).slice(-2000000);
          }
          if (m.error) {
            this.error = m.error;
            if (
              Number.isInteger(m.reviewAttempts) &&
              m.reviewAttempts >= 0 &&
              m.reviewAttempts <= 3
            )
              this.reviewAttempts = m.reviewAttempts;
          }
          if (m.exit) {
            this.closed = true;
            if (m.confirmed === true)
              this.confirmedAt = new Date().toISOString();
            else m.unconfirmed = true;
          }
          this.notify(m.status ? { status: this.publicInfo() } : m);
        } catch {
          s.destroy();
        }
      });
      this.send({ auth: this.meta.secret });
      for (let i = 0; i < 30 && !this.closed && !exited; i++) {
        await sleep(100);
        if (this.state.pid && !this.closed) return this;
      }
      s.destroy();
      break;
    }
    throw Error(startupFailure(failure, exited));
  }
  send(m: any) {
    if (this.closed || !this.socket?.writable) throw Error("终端已关闭");
    this.socket.write(JSON.stringify(m) + "\n");
  }
  async waitForExit(ms: number) {
    const until = Date.now() + ms;
    while (!this.closed && this.socket?.writable && Date.now() < until)
      await sleep(100);
    return !!this.confirmedAt;
  }
  stop() {
    if (!this.closed && this.socket?.writable) this.send({ op: "stop" });
  }
  // Never put the original task or corrections into publicInfo or a progress post.
  private taskContext?: {
    prompt: string;
    scope: string;
    folder: string;
    corrections: string[];
  };
  setTaskContext(
    prompt: string,
    scope: string,
    folder: string,
    corrections: string[] = [],
  ) {
    this.taskContext = { prompt, scope, folder, corrections: [...corrections] };
  }
  resumeText() {
    const c = this.taskContext;
    if (!c)
      return this.meta.role === "worker" && this.meta.issue
        ? ""
        : "从暂停处继续上一项任务，遵循原指令、授权和输出目录。先核实已有结果，不重复已完成的操作。";
    // Only include evidence of observed tool names and explicitly permitted
    // filenames. An echoed command or a Write heading is not proof of success.
    const requested = [c.prompt, ...c.corrections].join(" ");
    const hints = (this.state.actions || [])
      .flatMap((a) => {
        if (a.thought) return [];
        const m =
          /^(Read|Write|Edit|Bash|PowerShell)(?: · ([a-zA-Z0-9_.-]+\.[a-zA-Z]+))?/.exec(
            a.detail,
          );
        if (!m) return [];
        return [m[1] + (m[2] && requested.includes(m[2]) ? " " + m[2] : "")];
      })
      .slice(-10);
    return (
      "从暂停处继续上一项任务。项目授权范围 " +
      JSON.stringify(c.scope) +
      "。本轮原任务 JSON " +
      JSON.stringify(c.prompt) +
      "。已审核纠偏（按时间顺序，冲突时遵循最新纠偏，不能扩大授权） " +
      JSON.stringify(c.corrections) +
      "。本轮唯一输出目录 " +
      JSON.stringify(c.folder) +
      "。暂停前最近可见工具（仅为操作线索，不证明成功） " +
      JSON.stringify(hints) +
      "。严格保留原任务的工具、文件、资源和停止限制。只在授权范围内核实本轮已完成步骤及结果，复用已完成的步骤，不重复有副作用的操作。不得通过检索会话记录、日志、其他任务目录或凭据找回上下文。无法安全确定进度时停止并报告，不猜测。不得直接发帖。将完整最终回答用 UTF-8 写入本轮输出目录的 final.md，聊天最终答复与文件一致，不提交文件。"
    );
  }
  private localBusy = false;
  async localControl(op: "pause" | "continue") {
    if (this.localBusy || this.meta.role === "review" || this.closed)
      return false;
    this.localBusy = true;
    try {
      const signal = AbortSignal.timeout(15000);
      if (op === "pause") return await this.pauseForControl(signal, true);
      if (
        this.state.phase !== "interrupted" ||
        !(await this.pauseForControl(signal, true))
      )
        return false;
      return await this.correct(this.resumeText(), signal, true);
    } finally {
      this.localBusy = false;
    }
  }
  async pauseForControl(signal: AbortSignal, local = false) {
    if ((!local && (this.state.manual || this.localBusy)) || this.closed)
      return false;
    if (this.state.phase === "running") {
      this.send({ op: "pause", local });
      await sleep(1000);
    }
    const until = Date.now() + 8000;
    while (Date.now() < until) {
      signal.throwIfAborted();
      const state = this.state;
      if (this.closed || (!local && state.manual) || state.phase === "done")
        return false;
      if (state.phase === "interrupted" && state.ready) return true;
      await sleep(120);
    }
    return false;
  }
  async correct(text: string, signal: AbortSignal, local = false) {
    signal.throwIfAborted();
    if (
      this.closed ||
      (!local && (this.state.manual || this.localBusy)) ||
      this.state.phase !== "interrupted" ||
      !this.state.ready
    )
      return false;
    if (!text || Buffer.byteLength(text) > 47900) return false;
    this.send({ op: "dispatch", correction: true, text, local });
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      await sleep(150);
      signal.throwIfAborted();
      if (this.closed || (!local && this.state.manual)) return false;
      if (["running", "done"].includes(this.state.phase)) return true;
    }
    return false;
  }
  async submit(text: string, signal: AbortSignal) {
    const until = Date.now() + 30000;
    while (Date.now() < until) {
      signal.throwIfAborted();
      if (this.closed || this.error) throw Error("终端提前退出");
      if (this.state.ready && this.state.phase === "idle") {
        this.send({ op: "dispatch", text });
        return;
      }
      await sleep(200);
    }
    throw new InputReadyTimeout("未识别到空白输入框，请核对登录或信任提示");
  }
}
export function metadata(
  role: Role,
  issue: number,
  title: string,
  cwd: string,
): Meta {
  const id = uid();
  return {
    id,
    title,
    issue,
    role,
    cwd,
    created: Date.now(),
    secret: uid() + uid(),
    pipe:
      process.platform === "win32"
        ? "\\\\.\\pipe\\ak-" + id
        : String(20000 + (parseInt(id.slice(0, 4), 16) % 40000)),
  };
}
