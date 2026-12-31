import { displayGrid } from "./display";
import { ScreenRecorder, Transcript, sessionFromScreen } from "./history";
import { remoteTerminal, Remote } from "./remote";
import {
  sleep,
  uid,
  returnedDraft,
  workspaceTrustPrompt,
  bypassCheck,
  terminalReply,
  privateReviewPath,
} from "./core";
// Dedicated per-terminal child. No renderer, GitHub token or network listener.
import { Terminal } from "@xterm/headless";
import { createServer, Socket } from "node:net";
import { createInterface } from "node:readline";
import { spawn } from "node-pty";
import { command, agentEnv } from "./codeagent";
import {
  reviewDisplay,
  editorText,
  injectedDraft,
  identify,
  Meta,
  toolHeader,
  Activity,
} from "./core";

async function start() {
  let boot = "";
  process.stdin.setEncoding("utf8");
  for await (const data of process.stdin) boot += data;
  const meta: Meta & { entry: string; remote?: Remote } = JSON.parse(boot);
  const term = new Terminal({
    allowProposedApi: true,
    cols: 142,
    rows: 42,
    scrollback: meta.archiveDir ? 1 : 0,
  });
  const cmd = meta.remote
    ? undefined
    : await command(meta.entry, meta.role, undefined, meta.resume);
  const env = { ...agentEnv(), TERM: "xterm-256color" };
  const linuxReview = !!meta.remote && meta.role === "review";
  const diagnostics: { message: string; fatal?: boolean }[] = [];
  let report = (message: string, fatal?: boolean) => {
    diagnostics.push({ message, fatal });
  };
  const p = meta.remote
    ? await remoteTerminal(
        meta.remote,
        meta.cwd,
        meta.id,
        meta.role,
        meta.resume,
        (message, fatal) => report(message, fatal),
      )
    : spawn(cmd!.file, cmd!.args, {
        cwd: meta.cwd,
        env,
        name: "xterm-256color",
        cols: 142,
        rows: 42,
        useConpty: true,
      });
  // Use the actual path reported by this PTY, never a shared parent.
  const workspace =
    linuxReview && "reviewDirectory" in p ? p.reviewDirectory : meta.cwd;
  let journal: Transcript | undefined,
    archiveError = false,
    session: string | undefined;
  function record(fn: () => void) {
    if (archiveError) return;
    try {
      fn();
    } catch {
      archiveError = true;
    }
  }
  if (meta.archiveDir && meta.role !== "review")
    record(() => {
      journal = new Transcript(meta.archiveDir!, meta);
    });
  const recorder = journal
    ? new ScreenRecorder(term, journal, record)
    : undefined;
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
  const linuxWorker = !!meta.remote && meta.role === "worker";
  let pasteLabel = "",
    draftCandidate = "",
    draftSince = 0;
  let submitted = "",
    clearOnPause = false;
  let dispatched = false,
    pauseUntil = 0,
    held = false;
  const review = meta.role === "review";
  let checkingStartup =
    !review || (!!meta.remote && !!workspace && privateReviewPath(meta.cwd));
  let workspacePending = !!meta.remote,
    reportedReply = false,
    workspaceSeen = false;
  let downCount = 0,
    lastDown = 0;
  let warningSeen = false,
    accepted = false;
  const settleMs = () => (checkingStartup && !review && !accepted ? 1800 : 800);
  const startupDeadline = Date.now() + 30000;
  let candidate = "";
  function checkStartup() {
    if (!checkingStartup) return;
    if (
      stopping ||
      finished ||
      Date.now() >= startupDeadline ||
      !["unknown", "idle"].includes(info.phase)
    ) {
      if (warningSeen && !accepted)
        change("Bypass · 启动检查结束，未确认第 2 项");
      checkingStartup = false;
      return;
    }
    // The splash input box can render before the modal.
    if (info.phase === "idle") {
      candidate = "";
      return;
    }
    // Re-read the live screen after each key. Never send Down and Enter together.
    // A resize can wrap the close glyph or separator onto the next physical
    // row. Join only soft wraps reported by xterm, preserving actual newlines.
    const physical = screen();
    const lines: string[] = [];
    const buffer = term.buffer.active;
    for (const [i, line] of physical.entries()) {
      if (i && buffer.getLine(buffer.baseY + i)?.isWrapped)
        lines[lines.length - 1] += line;
      else lines.push(line);
    }
    const current = JSON.stringify([physical, lines]);
    if (candidate !== current) {
      candidate = current;
      return;
    }
    if (
      workspacePending &&
      !workspaceSeen &&
      lines.some((l) => l.trimStart().startsWith("Accessing workspace:"))
    ) {
      workspaceSeen = true;
      change(
        workspaceTrustPrompt(lines, workspace ?? "")
          ? "启动检查 · 已核对工作区提示"
          : "启动检查 · 工作区路径、风险提示或选项不匹配，等待完整画面",
      );
    }
    if (workspacePending && workspaceTrustPrompt(lines, workspace ?? "")) {
      workspacePending = false;
      p.write("\r");
      change(
        review
          ? "已自动确认 Linux 独立审查目录信任提示"
          : "已自动确认 Linux 项目目录信任提示",
      );
      return;
    }
    if (review || accepted) return;
    const { action, reason, source } = bypassCheck(physical, lines);
    if (
      !warningSeen &&
      lines.some((l) =>
        l.includes("WARNING: CodeAgent running in Bypass Permissions mode"),
      )
    ) {
      warningSeen = true;
      change(
        action
          ? "Bypass · 已识别启动警告 · " + source
          : "Bypass · " + reason + "，等待刷新",
      );
    }
    if (action === "down" && downCount < 2 && Date.now() - lastDown >= 2000) {
      const application = term.modes.applicationCursorKeysMode;
      downCount++;
      lastDown = Date.now();
      p.write(application ? "\x1bOB" : "\x1b[B");
      change("Bypass · 选中第 1 项，已发送 ↓ " + downCount + "/2，等待第 2 项");
    } else if (action === "accept") {
      accepted = true;
      p.write("\r");
      change("已自动确认 Bypass · 仅本次会话（第 2 项已发送 Enter）");
    }
  }
  function send(packet: any) {
    if (conn?.writable) conn.write(JSON.stringify(packet) + "\n");
  }
  function change(s: string) {
    record(() => journal?.event(s));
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
  function currentSession(lines: string[]) {
    // The sidebar is right-aligned and separated from tool output. For a
    // resumed worker the CLI banner can confirm only the requested UUID.
    const sidebar = lines.map(
      (_, i) =>
        term.buffer.active
          .getLine(term.buffer.active.baseY + i)
          ?.translateToString(true, Math.max(0, term.cols - 38)) ?? "",
    );
    const id = sessionFromScreen(sidebar, false);
    if (id) return id;
    const banner = sessionFromScreen(lines);
    if (meta.role === "manual" || banner === meta.resume) return banner;
  }
  function refresh() {
    if (!dirty) return;
    dirty = false;
    const lines = screen();
    const detected = currentSession(lines);
    if (detected && (!session || meta.role === "manual")) session = detected;
    record(() => journal?.observe(session));
    const next = identify(lines);
    if (
      clearOnPause &&
      pauseUntil > Date.now() &&
      next.phase === "draft" &&
      !busy &&
      !stopping
    ) {
      const draft = editorText(lines);
      if (draft !== draftCandidate) {
        draftCandidate = draft;
        draftSince = Date.now();
      } else if (
        Date.now() - draftSince >= 300 &&
        (injectedDraft(lines, submitted) ||
          (linuxWorker && returnedDraft(lines, submitted, pasteLabel)))
      ) {
        clearOnPause = false;
        // A bracketed paste is a single logical line even when it wraps.
        // Never submit the restored draft. Require the blank prompt afterwards.
        p.write(linuxWorker ? "\x05\x15" : "\x15");
        change("暂停 · 已核对本轮草稿并请求清空，等待空白输入框");
      }
    } else draftCandidate = "";
    // Resumed screens can still contain the previous turn's completion badge.
    if (
      meta.role === "worker" &&
      meta.resume &&
      !dispatched &&
      next.phase === "done"
    ) {
      next.phase = "idle";
      next.label = "等待续做";
    }

    if (
      next.phase === "interrupted" ||
      (next.phase === "idle" && (held || Date.now() < pauseUntil))
    ) {
      held = true;
      pending = false;
      pauseUntil = 0;
      next.phase = "interrupted";
      next.label = "已暂停";
    } else if (
      next.phase === "done" ||
      (next.phase === "running" && !pauseUntil)
    ) {
      held = false;
      pauseUntil = 0;
    }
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
  let frozen = false;
  function status() {
    if (!frozen) {
      refresh();
      checkStartup();
    }
    // Render complete, fixed-grid review frames. Never attach a second parser
    // mid-escape sequence or replay the CLI's alternate-screen teardown.
    if (linuxReview && !frozen) {
      const lines = screen();
      if (lines.some((l) => l.trim())) {
        const frame = reviewDisplay(lines);
        if (frame !== history) {
          history = frame;
          send({ data: frame, replace: true });
        }
      }
    }
    send({
      status: {
        ...info,
        startupProtocol: 4,
        liveGrid: !review,
        archiveError,
        session,
        manual,
        pid: p.pid,
        tools: [...tools],
        actions: activity.actions,
        latest: activity.latest,
        changes,
        cols: term.cols,
        rows: term.rows,
        ready:
          (!meta.resume || session === meta.resume) &&
          (!manual || info.phase === "interrupted") &&
          !pending &&
          !busy &&
          (info.phase === "idle" ||
            (!review && info.phase === "interrupted")) &&
          Date.now() - since >= settleMs(),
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
      if (linuxReview) {
        frozen = true;
        if (info.phase === "done" && "gracefulExit" in p && p.gracefulExit()) {
          change("审查判定已完成，已请求 CLI 正常退出");
          return;
        }
      }
      p.kill();
    } catch {
      send({ error: "停止进程失败，尚未确认退出" });
    }
    if (!meta.remote) void verifyLocal();
  }
  let finished = false;
  function finish(confirmed: boolean) {
    if (finished) return;
    finished = true;
    term.write("", () => {
      recorder?.finish();
      record(() => {
        journal?.observe(
          meta.role === "manual"
            ? currentSession(screen())
            : (session ?? currentSession(screen())),
        );
        journal?.finish(confirmed);
      });
      send({ exit: true, confirmed, archiveError });
      setTimeout(() => process.exit(), 150);
    });
  }
  let verifying = false;
  async function verifyLocal() {
    if (verifying) return;
    verifying = true;
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(p.pid, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ESRCH") {
          finish(true);
          return;
        }
      }
      await sleep(80);
    }
    send({ error: "未能确认 CodeAgent 进程退出" });
    verifying = false;
    stopping = false;
  }
  report = (message, fatal) => {
    if (!conn) {
      diagnostics.push({ message, fatal });
      return;
    }
    change(message);
    if (linuxReview && fatal) {
      frozen = true;
      send({ error: "Linux 审查终端异常退出", diagnostic: message });
    } else send({ diagnostic: message });
  };
  p.onExit((result: unknown) => {
    if (meta.remote) finish(result === true);
    else void verifyLocal();
  });
  p.onData((data) => {
    if (linuxReview) {
      if (!frozen) term.write(data, () => (dirty = true));
      return;
    }
    term.write(data, () => {
      // Keep deltas and requested screen copies in parser order.
      history = (history + data).slice(-2000000);
      send({ data });
      dirty = true;
      if (linuxWorker && pending && submitted && !manual) {
        const label = editorText(screen());
        if (/^\[Pasted text #\d+\]$/.test(label)) pasteLabel = label;
      }
    });
  });
  function input(m: any) {
    lease = Date.now();
    if (stopping || m.op === "ping") return;
    if (m.op === "stop") return stop();
    if (m.op === "redraw" && !review) {
      const viewer = conn;
      term.write("", () => {
        if (viewer === conn && !finished && !stopping)
          send({ paint: displayGrid(term), cols: term.cols, rows: term.rows });
      });
      return;
    }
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
      recorder?.capture();
      p.resize(w, h);
      term.resize(w, h);
      dirty = true;
      return;
    }
    // xterm can answer terminal capability/cursor queries without a keystroke.
    if (
      manual &&
      m.op === "key" &&
      typeof m.text === "string" &&
      terminalReply(m.text)
    ) {
      p.write(m.text);
      if (checkingStartup && !reportedReply) {
        reportedReply = true;
        change("启动检查 · 已转发终端自动应答，继续检查");
      }
      return;
    }
    if (checkingStartup && ["mode", "key", "prompt"].includes(m.op))
      change(
        "启动检查 · " +
          (m.op === "mode"
            ? "切换控制权"
            : m.op === "prompt"
              ? "输入框提交"
              : "终端按键或粘贴") +
          "，停止启动检查",
      );
    if (m.op === "mode" && meta.role !== "review") {
      checkingStartup = false;
      clearOnPause = false;
      manual = !!m.manual;
      if (manual) {
        clearTimeout(secondEsc);
        secondEsc = undefined;
      }
      change(manual ? "人工接管" : "交还程序");
      status();
      return;
    }
    if (m.op === "pause" && !review) {
      refresh();
      if ((manual && !m.local) || busy || info.phase !== "running") return;
      if (secondEsc) return;
      draftCandidate = "";
      clearOnPause = !!submitted;
      pauseUntil = Date.now() + 8500;
      // Separate writes: two adjacent escape bytes can be parsed as a key sequence.
      p.write("\x1b");
      change("暂停 · 已发送 Esc 1/2");
      secondEsc = setTimeout(() => {
        dirty = true;
        refresh();
        secondEsc = undefined;
        change("首次 Esc 后复查 · " + info.label);
        if (
          (manual && !m.local) ||
          busy ||
          !conn?.writable ||
          !["running", "unknown"].includes(info.phase)
        ) {
          change("暂停 · 状态已变化，取消第二次 Esc");
          return;
        }
        p.write("\x1b");
        change("暂停 · 已发送 Esc 2/2");
      }, 1000);
      return;
    }
    if (m.op === "dispatch") {
      refresh();
      if (
        (manual && !m.local) ||
        (meta.resume && session !== meta.resume) ||
        (m.correction
          ? review || info.phase !== "interrupted"
          : info.phase !== "idle") ||
        pending ||
        busy ||
        Date.now() - since < settleMs()
      ) {
        if (m.correction) return;
        throw Error("终端未就绪");
      }
      const payload = linuxWorker
        ? m.text + "。本轮输入标记（无需回显） AKEND-" + uid()
        : m.text;
      if (
        Buffer.byteLength(payload) > 48000 ||
        /[\x00-\x1f\x7f-\x9f]/.test(m.text)
      )
        throw Error("输入内容过长或含控制字符");
      checkingStartup = false;
      // Do not deliver a delayed second Esc to the resumed turn.
      clearTimeout(secondEsc);
      secondEsc = undefined;
      held = false;
      pauseUntil = 0;
      pending = true;
      pasteLabel = "";
      submitted = payload;
      clearOnPause = false;
      busy = true;
      p.write("\x1b[200~" + submitted + "\x1b[201~");
      if (review) {
        // A slow TUI may swallow Enter while rendering a bracketed paste.
        // Never re-paste. Retry only while the same editor contents persist.
        const started = Date.now();
        let attempts = 0,
          last = started,
          previousDraft = "";
        const confirm = () => {
          if (stopping || finished || frozen) return;
          refresh();
          if (
            attempts > 0 &&
            (info.phase === "running" || info.phase === "done")
          ) {
            pending = busy = false;
            change("审查指令已确认提交");
            return;
          }
          const now = Date.now();
          // Once the paste leaves the editor, give the model the full
          // review budget even if the running spinner is delayed.
          if (now - started >= 12000 && (!attempts || info.phase === "draft")) {
            const detail = !attempts
              ? "未发送回车"
              : "已发送 " + attempts + " 次回车，草稿仍在";
            change("审查指令未确认提交 · " + detail + " · " + info.label);
            send({ error: "审查指令未确认提交", reviewAttempts: attempts });
            return;
          }
          // Only the dedicated, previously empty, read-only review PTY can
          // submit once without matching the entire paste. Never press Enter
          // on a dialog, menu, unknown screen or a running turn.
          const draft = info.phase === "draft";
          const first = attempts === 0;
          if (
            attempts < 3 &&
            now - last >= (first ? 450 : 2000) &&
            ((first && info.phase === "idle") || (draft && now - since >= 300))
          ) {
            const lines = screen();
            const visible = editorText(lines, true);
            if (
              first ||
              (injectedDraft(lines, submitted, true) &&
                (!previousDraft || previousDraft === visible))
            ) {
              previousDraft = draft ? visible : "";
              p.write("\r");
              change(
                attempts
                  ? "审查草稿仍在，仅补发 Enter"
                  : "审查已发送 Enter，等待确认",
              );
              attempts++;
              last = now;
            }
          }
          setTimeout(confirm, 150);
        };
        setTimeout(confirm, 150);
        return;
      }
      setTimeout(() => {
        if (stopping) return;
        dispatched = true;
        p.write("\r");
        busy = false;
      }, 140);
      return;
    }
    submitted = "";
    clearOnPause = false;
    if (!manual || busy) throw Error("请先接管终端");
    checkingStartup = false;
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
          const before = history;
          status();
          if (!linuxReview || history === before)
            send({ data: history, replace: linuxReview });
          for (const { message, fatal } of diagnostics.splice(0))
            report(message, fatal);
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
    else if (conn) {
      if (pauseUntil && Date.now() > pauseUntil) {
        if (clearOnPause && info.phase === "draft")
          change("暂停 · 未能核对草稿，保留输入内容");
        pauseUntil = 0;
        clearOnPause = false;
      }
      if (clearOnPause && pauseUntil && info.phase === "draft") dirty = true;
      status();
    }
  }, 350);
}
start().catch((e) => {
  process.stderr.write(String(e));
  process.exitCode = 1;
});
