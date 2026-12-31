import { compactRedraws } from "./redraw";
import {
  closeSync,
  writeSync,
  openSync,
  writeFileSync,
  readFileSync,
  renameSync,
  readdirSync,
  mkdirSync,
  lstatSync,
} from "node:fs";
import { join } from "node:path";
import type { Terminal } from "@xterm/headless";
import {
  Meta,
  scrub,
  stableHeading,
  parseTool,
  ToolCalls,
  queueCount,
} from "./core";
export const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export function sessionFromScreen(lines: string[], allowBanner = true) {
  // The Overview sidebar wraps UUIDs. Never concatenate the conversation column.
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/(?:^|\s{2,})SESSION\s+([a-f0-9-]{8,36})\s*$/i);
    if (
      !m ||
      !lines.slice(i + 1, i + 5).some((x) => /\bVERSION\s+\d+\./.test(x))
    )
      continue;
    let id = m[1];
    for (let j = i + 1; j < lines.length && j <= i + 2 && id.length < 36; j++) {
      const next = lines[j].match(/(?:^|\s{2,})([a-f0-9-]{1,28})\s*$/i);
      if (!next) break;
      id += next[1];
    }
    if (uuidPattern.test(id)) return id.toLowerCase();
  }
  if (!allowBanner) return;
  return lines
    .map((l) => l.match(/^\s*Resumed session: ([0-9a-f-]{36})(?:\s|$)/i)?.[1])
    .findLast((x) => x && uuidPattern.test(x))
    ?.toLowerCase();
}
export type RecordInfo = Pick<
  Meta,
  | "id"
  | "profile"
  | "role"
  | "title"
  | "cwd"
  | "created"
  | "issue"
  | "binding"
  | "parent"
  | "repo"
> & { format?: number; session?: string; ended?: number; confirmed?: boolean };
export function historyPath(dir: string, id: string) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error("无效历史编号");
  return join(dir, id + ".txt");
}
export function loadRecord(dir: string, id: string): RecordInfo {
  const path = historyPath(dir, id);
  if (!lstatSync(path).isFile() || !lstatSync(path + ".json").isFile())
    throw Error("历史文件不可用");
  const item = JSON.parse(readFileSync(path + ".json", "utf8"));
  if (item.id !== id) throw Error("历史记录不匹配");
  return item;
}
export function listHistory(dir: string) {
  const out: RecordInfo[] = [];
  for (const file of readdirSync(dir)) {
    if (!/^[a-f0-9]{32}\.txt\.json$/.test(file)) continue;
    try {
      const record = loadRecord(dir, file.slice(0, 32));
      if (record.role !== "review") out.push(record);
    } catch {
      /* One incomplete record must not hide others. */
    }
  }
  return out.sort((a, b) => b.created - a.created);
}
export class Transcript {
  private file: string;
  private fd: number;
  private info: RecordInfo;
  private privateKey = false;
  constructor(dir: string, m: Meta) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = historyPath(dir, m.id);
    this.fd = openSync(this.file, "wx", 0o600);
    const {
      id,
      profile,
      role,
      title,
      cwd,
      created,
      issue,
      binding,
      parent,
      repo,
    } = m;
    this.info = {
      format: 6,
      id,
      profile,
      role,
      title,
      cwd,
      created,
      issue,
      binding,
      parent,
      repo,
    };
    this.write(
      "\uFEFF" +
        scrub(title) +
        "\n" +
        new Date(created).toISOString() +
        " · " +
        scrub(cwd) +
        "\n" +
        (parent ? "续自 " + parent + "\n" : ""),
    );
    this.save();
  }
  private offset = 0;
  private slots = new Map<number, number>();
  // Reserve ASCII space at the end of an active header. Positional writes
  // preserve UTF-8 offsets and do not move the append cursor.
  duration(id: number, elapsed: string) {
    const at = this.slots.get(id);
    if (at === undefined || !/^[0-9.ms ]{1,20}$/.test(elapsed)) return;
    writeSync(this.fd, elapsed.padEnd(20), at, "utf8");
  }
  private write(s: string) {
    writeFileSync(this.fd, s, "utf8");
    this.offset += Buffer.byteLength(s);
  }
  private save() {
    const path = this.file + ".json";
    writeFileSync(path + ".tmp", JSON.stringify(this.info), {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(path + ".tmp", path);
  }
  observe(session?: string) {
    if (!session || session === this.info.session || !uuidPattern.test(session))
      return;
    this.info.session = session;
    this.write("\n[SESSION " + session + "]\n");
    this.save();
  }
  event(text: string) {
    this.write("\n[" + new Date().toISOString() + "] " + scrub(text) + "\n");
  }
  // Only accept rendered terminal rows, never raw escape sequences or input.
  rows(rendered: string[], pending?: number) {
    const lines: string[] = [];
    for (const row of rendered) {
      const line = row.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").trimEnd();
      if (/-----BEGIN [^-]*PRIVATE KEY-----/.test(line)) {
        this.privateKey = true;
        lines.push("[已脱敏]");
      }
      if (!this.privateKey) lines.push(scrub(line));
      if (/-----END [^-]*PRIVATE KEY-----/.test(line)) this.privateKey = false;
    }
    if (
      pending !== undefined &&
      lines.length === 1 &&
      !lines[0].includes("[已脱敏]")
    ) {
      this.slots.set(pending, this.offset + Buffer.byteLength(lines[0]) + 3);
      if (this.slots.size > 150)
        this.slots.delete(this.slots.keys().next().value!);
      lines[0] += " ".repeat(23);
    }
    if (lines.length) this.write(lines.join("\n") + "\n");
  }
  finish(confirmed: boolean) {
    this.info.ended = Date.now();
    this.info.confirmed = confirmed;
    this.write(
      "\n" +
        new Date(this.info.ended).toISOString() +
        (confirmed ? " · 已退出" : " · 退出未确认") +
        "\n",
    );
    closeSync(this.fd);
    this.save();
  }
}

// Mask known CLI panels in place to keep terminal row offsets stable.
function conversationRows(rows: string[]) {
  const result = rows.slice();
  const welcome = rows.some((l) => /RECENT SESSIONS\s+\/sessions/.test(l));
  for (let i = 0; i < rows.length; i++) {
    const s = rows[i].trim();
    if (
      /^(?:● 当前终端非推荐终端|● New version available:|Interrupt esc\s+.*Alt\+P|[☰≡].*\? help|▀{12,}\s*$)/.test(
        s,
      ) ||
      (welcome &&
        /^(?:[█ ]{12,}|\d+ extension update|信息由AI生成，可能有误)/.test(s))
    )
      result[i] = "";
    if (!/^│\s*(?:>\s|RECENT SESSIONS\s+\/sessions)/.test(s)) continue;
    let end = i;
    while (end < rows.length && /^\s*│/.test(rows[end])) end++;
    if (
      !s.includes("RECENT SESSIONS") &&
      !rows.slice(i, end).some((x) => x.includes("(Cycle shift+tab)")) &&
      !(welcome && /^\s*│\s*>/.test(s))
    )
      continue;
    const from = i > 0 && /^\s*╭─{10,}/.test(rows[i - 1]) ? i - 1 : i;
    result.fill("", from, end + Number(/^\s*╰─{10,}/.test(rows[end] || "")));
    i = end - 1;
  }
  return result;
}
const activityHeading = /^\s*(?:▸\s*)?[▸▾]\s*(?:Thought|思考)[:：]/i;
function stableAnimation(row: string) {
  const count = queueCount(row);
  if (count !== undefined) return "排队中 · " + count + " 个消息";
  return undefined;
}
// Legacy pages have no frame boundaries. Only join animated or timed
// transitions, never globally deduplicate static commands.
export function compactAnimations(text: string) {
  const out: string[] = [];
  const active = new Map<string, { index: number; raw: string }>();
  let previous: string | undefined;
  const rows = text.split("\n");
  for (const [i, raw] of rows.entries()) {
    const tool = parseTool(raw);
    if (tool?.placeholder) continue;
    if (tool) {
      const { title, duration, pending } = tool;
      const old = active.get(title);
      if (
        old &&
        (pending || duration) &&
        (old.raw !== raw || /\btask_id=/.test(tool.args))
      ) {
        if (duration) {
          out[old.index] = title + "   " + duration;
          active.delete(title);
        } else old.raw = raw;
        continue;
      }
      // A static heading can reappear inside a streamed line. Only fold
      // it if the following row demonstrably extends that interrupted line.
      const prior = out.findLastIndex((l) => l.trim());
      const next = i + (rows[i + 1]?.trim() ? 1 : 2);
      const before = out[prior] || "",
        after = rows[next] || "";
      const continuedList =
        /^\s*[-*]\s+/.test(before) &&
        /^\s*[-*]\s+/.test(after) &&
        rows[next + 1]?.startsWith(after) &&
        rows[next + 1].length > after.length;
      if (
        !duration &&
        !pending &&
        prior >= 0 &&
        out.slice(-32).includes(title) &&
        out[prior].trim().length >= 4 &&
        ((after.startsWith(before) && after.length > before.length) ||
          continuedList)
      )
        continue;
      if (pending) active.set(title, { index: out.length, raw });
      else active.delete(title);
      out.push(title + (duration ? "   " + duration : ""));
      previous = undefined;
      continue;
    }
    const key = stableAnimation(raw);
    if (key && key === previous) continue;
    out.push(key ?? raw);
    previous = key;
  }
  return out.join("\n");
}
// Old pages may already have their heading timers removed. Compact the
// displayed copy only, preserving file offsets, distinct tools and numbers.
export function compactHistory(text: string) {
  text = compactAnimations(text);
  if (
    !/^[ \t]*[▸▾].*(?:Thought|思考)[:：]|RECENT SESSIONS\s+\/sessions/im.test(
      text,
    )
  )
    return text;
  const out: string[] = [];
  let headingIndex = -1,
    last = -1;
  const rows = conversationRows(text.split("\n"));
  for (const [index, raw] of rows.entries()) {
    const line = stableHeading(raw);
    if (line !== raw || activityHeading.test(line)) {
      const previous = out[headingIndex];
      if (
        previous &&
        (line.startsWith(previous) || previous.startsWith(line))
      ) {
        if (line.length > previous.length) out[headingIndex] = line;
        continue;
      }
      headingIndex = out.length;
      last = -1;
    } else if (/^\s*(?:[▸▾✦┃❖]|⊘ |\[20\d\d-)/.test(line)) {
      headingIndex = -1;
      last = -1;
    } else if (headingIndex >= 0 && line.trim()) {
      if (last >= 0 && streamingExtension(out[last], line, rows[index + 1])) {
        out[last] = line;
        continue;
      }
      last = out.length;
    }
    if (!line && !out.at(-1)) continue;
    out.push(line);
  }
  return out.join("\n");
}
function streamingExtension(prev: string, next: string, following?: string) {
  if (!/\p{L}/u.test(prev)) return false;
  // Word wrap can shorten a row when the last word moves onto the next
  // line. Require positive evidence for the displaced text before merging.
  if (
    next.length >= 24 &&
    prev.length > next.length &&
    prev.startsWith(next) &&
    /^ {3,}\S/.test(next)
  ) {
    const tail = prev.slice(next.length).trim();
    return !!tail && !!following?.trimStart().startsWith(tail);
  }
  return (
    /^ {3,}\S/.test(prev) &&
    (prev.trim().length >= 6 || /\p{Script=Han}{3}/u.test(prev)) &&
    next.length > prev.length &&
    next.startsWith(prev)
  );
}

// Read one bounded UTF-8 page. Offsets point to byte boundaries, even in CJK output.
export async function historyPage(dir: string, id: string, offset: number) {
  const { open } = await import("node:fs/promises");
  const record = loadRecord(dir, id);
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error("无效位置");
  const file = await open(historyPath(dir, id), "r");
  try {
    const size = (await file.stat()).size,
      buffer = Buffer.alloc(256 * 1024 + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    let end = Math.min(buffer.length - 1, bytesRead);
    while (end < bytesRead && end > 0 && (buffer[end] & 192) === 128) end--;
    const page = buffer.toString("utf8", 0, end);
    if (record.format === 6) {
      const compact = compactRedraws(page);
      return {
        text: compact,
        raw: compact === page ? undefined : page,
        next: offset + end < size && end ? offset + end : null,
      };
    }
    return {
      text:
        record.format === 5
          ? page
          : record.format === 4 || record.format === 3 || record.format === 2
            ? compactAnimations(page)
            : compactHistory(page),
      next: offset + end < size && end ? offset + end : null,
    };
  } finally {
    await file.close();
  }
}

// The same parser and cell widths drive the live console and the recording.
// Coalesce fragmented PTY writes. Preserve short-lived screens before clears
// and rows scrolled out before the next sample, including long command output.
export class ScreenRecorder {
  private previous: Record<"normal" | "alternate", string[]> = {
    normal: [],
    alternate: [],
  };
  private calls = { normal: new ToolCalls(), alternate: new ToolCalls() };
  private edge?: number;
  private row(index: number) {
    const line =
      this.term.buffer.active
        .getLine(index)
        ?.translateToString(true, 0, this.edge) ?? "";
    if (/^\s*(?:★\s*公告\s*[｜|]|[⠀-⣿]\s*Running(?:…|\.\.\.))/.test(line))
      return "";
    const clipped = this.edge
      ? line.replace(/\s{2,}[█▄▀»]\s*$/, "").trimEnd()
      : line;
    const tool = parseTool(clipped);
    if (tool?.placeholder) return "";
    return tool
      ? clipped
      : (stableAnimation(clipped) ?? stableHeading(clipped));
  }
  private streaming = false;
  private partial?: {
    row: string;
    buffer: string;
    following: string[];
  };
  private flushPartial() {
    if (this.partial)
      this.log.rows([this.partial.row, ...this.partial.following]);
    this.partial = undefined;
  }
  private overflow: string[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private finished = false;
  constructor(
    private term: Terminal,
    private log: Pick<Transcript, "rows"> &
      Partial<Pick<Transcript, "duration">>,
    private record: (fn: () => void) => void,
  ) {
    const beforeClear = () => {
      this.capture();
      return false;
    };
    term.parser.registerCsiHandler({ final: "J" }, (params) =>
      params[0] === 2 ||
      params[0] === 3 ||
      (!params[0] && !term.buffer.active.cursorX && !term.buffer.active.cursorY)
        ? beforeClear()
        : false,
    );
    for (const final of ["h", "l"])
      term.parser.registerCsiHandler({ prefix: "?", final }, (params) =>
        params.some((n) => n === 1049 || n === 1047 || n === 47)
          ? beforeClear()
          : false,
      );
    // Alternate-screen apps have no scrollback. Capture at the bottom
    // margin before the next line feed can discard the top row.
    term.onLineFeed(() => {
      const b = term.buffer.active;
      if (b.type === "alternate" && b.cursorY === term.rows - 1) this.capture();
    });
    // Switching buffers also emits a scroll notification, but no line was lost.
    let active = term.buffer.active.type;
    term.onScroll(() =>
      this.record(() => {
        const b = term.buffer.active;
        if (b.type !== active) {
          active = b.type;
          if (active === "alternate") this.previous.alternate = [];
          return;
        }
        if (this.finished || b.cursorY !== term.rows - 1) return;
        if (b.type === "alternate") {
          this.previous[b.type].shift();
          return;
        }
        if (!b.baseY) return;
        const row = this.row(b.baseY - 1);
        if (row !== this.previous[b.type].shift()) this.overflow.push(row);
        if (this.overflow.length >= 128) this.drain();
      }),
    );
    term.onWriteParsed(() => {
      if (this.finished || this.timer) return;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.capture();
      }, 150);
    });
  }
  private drain() {
    if (this.overflow.length) {
      this.flushPartial();
      this.log.rows(this.overflow.splice(0));
    }
  }
  capture() {
    if (this.finished) return;
    this.record(() => {
      this.drain();
      const b = this.term.buffer.active;
      // Detect the two-pane layout from its divider or editor border.
      // Count cells on these width-one borders, never on CJK content.
      const raw = Array.from(
        { length: this.term.rows },
        (_, i) => b.getLine(b.baseY + i)?.translateToString(true) ?? "",
      );
      const divider = raw
        .map((l) => l.match(/^( *▀{12,}) +─{10,}/)?.[1].length)
        .find(Boolean);
      const box = raw
        .map((l) => l.match(/^ {0,3}╭─{12,}╮/)?.[0].length)
        .findLast(Boolean);
      this.edge =
        divider ??
        (box &&
        box + 16 < this.term.cols &&
        raw.some((l) =>
          /Overview\s+Messages|▾ Stats|SESSION [\da-f]{8}-|Runtime\s+\d\d:/.test(
            l,
          ),
        )
          ? box
          : undefined);
      const rows = conversationRows(raw.map((_, i) => this.row(b.baseY + i)));
      if (!rows.some((r) => r.trim())) return;
      // Match unchanged rows even when the TUI moves its panels. Keep the
      // multiplicity of identical messages on the same screen.
      const remaining = new Map<string, number>();
      for (const line of this.previous[b.type])
        remaining.set(line, (remaining.get(line) ?? 0) + 1);
      const added: string[] = [];
      let position = -1;
      let gap = false;
      const tools = this.calls[b.type].frame(rows);
      for (const [i, row] of rows.entries()) {
        const tool = tools[i];
        if (tool) {
          const id = b.type === "alternate" ? -tool.id : tool.id;
          if (tool.fresh) {
            this.flushPartial();
            if (added.length) this.log.rows(added.splice(0));
            if (this.log.duration) this.log.rows([tool.title], id);
            else
              this.log.rows([
                tool.title + (tool.duration ? "   " + tool.duration : ""),
              ]);
            this.streaming = false;
            position = -1;
            gap = false;
          }
          if (tool.timingChanged) this.log.duration?.(id, tool.duration);
          continue;
        }
        if (!row.trim()) {
          gap = added.length > 0;
          continue;
        }
        const count = remaining.get(row) ?? 0;
        if (count) {
          remaining.set(row, count - 1);
          continue;
        }
        if (gap) added.push("");
        added.push(row);
        if (activityHeading.test(row)) this.streaming = true;
        else if (/^\s*(?:[▸▾✦┃❖]|⊘ )/.test(row)) this.streaming = false;
        else if (this.streaming && /^ {3,}\S/.test(row))
          position = added.length - 1;
        gap = false;
      }
      this.previous[b.type] = rows;
      if (!added.length) return;
      const partial = this.partial;
      // The heading can scroll away and a new row can appear at a different
      // Y after reflow. Only merge if the old version has left the screen.
      if (
        partial &&
        partial.buffer === b.type &&
        !rows.includes(partial.row) &&
        streamingExtension(partial.row, added[0], added[1])
      ) {
        partial.row = added.shift()!;
        if (!added.length) return;
        position--;
      }
      this.flushPartial();
      if (position >= 0 && this.streaming) {
        const [row, ...following] = added.splice(position);
        this.partial = { row, buffer: b.type, following };
      }
      if (added.length) this.log.rows(added);
    });
  }
  finish() {
    clearTimeout(this.timer);
    this.capture();
    this.record(() => this.flushPartial());
    this.finished = true;
  }
}
