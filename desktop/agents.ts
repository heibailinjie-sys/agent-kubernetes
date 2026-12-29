import type { Remote } from "./remote";
import { createConnection, Socket } from "node:net";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { join } from "node:path";

import { Frame, Meta, Role, Status, uid, sleep, identify } from "./core";
export class InputReadyTimeout extends Error {}
export class Agent {
  socket?: Socket;
  history = "";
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
    let failure = "";
    if (entry !== undefined) {
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
      const child = spawn(process.execPath, [join(__dirname, "host.js")], {
        env,
        detached: true,
        windowsHide: true,
        stdio: ["pipe", "ignore", "pipe"],
      });
      child.stdin!.on("error", () => {});
      child.stdin!.end(JSON.stringify({ ...this.meta, entry, remote }));
      child.stderr!.on(
        "data",
        (data) => (failure += String(data).slice(0, 400)),
      );
      child.on("error", (e) => (failure = e.message));
      child.unref();
      (child.stderr as any).unref?.();
    }
    const until =
      Date.now() + (entry === undefined ? 1800 : remote ? 30000 : 10000);
    while (Date.now() < until) {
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
          if (m.data) this.history = (this.history + m.data).slice(-2000000);
          if (m.error) this.error = m.error;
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
      for (let i = 0; i < 30 && !this.closed; i++) {
        await sleep(100);
        if (this.state.pid && !this.closed) return this;
      }
      s.destroy();
      break;
    }
    throw Error(
      failure || "终端启动或重连失败，请核对 CodeAgent 安装、PATH 及启动目录",
    );
  }
  send(m: any) {
    if (this.closed || !this.socket?.writable) throw Error("终端已关闭");
    this.socket.write(JSON.stringify(m) + "\n");
  }
  stop() {
    if (!this.closed && this.socket?.writable) this.send({ op: "stop" });
  }
  async pauseForControl(signal: AbortSignal) {
    if (this.state.manual || this.closed) return false;
    if (this.state.phase === "running") {
      this.send({ op: "pause" });
      await sleep(1000);
    }
    const until = Date.now() + 8000;
    while (Date.now() < until) {
      signal.throwIfAborted();
      const state = this.state;
      if (this.closed || state.manual || state.phase === "done") return false;
      if (state.phase === "interrupted" && state.ready) return true;
      await sleep(120);
    }
    return false;
  }
  async correct(text: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (
      this.closed ||
      this.state.manual ||
      this.state.phase !== "interrupted" ||
      !this.state.ready
    )
      return false;
    this.send({ op: "dispatch", correction: true, text });
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      await sleep(150);
      signal.throwIfAborted();
      if (this.closed || this.state.manual) return false;
      if (["running", "done"].includes(this.state.phase)) return true;
    }
    return false;
  }
  async submit(text: string, signal: AbortSignal) {
    const until = Date.now() + 30000;
    while (Date.now() < until) {
      signal.throwIfAborted();
      if (this.closed) throw Error("终端提前退出");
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
