import {
  closeSync,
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
import { Meta, scrub, stableHeading } from "./core";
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
> & { session?: string; ended?: number; confirmed?: boolean };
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
  private write(s: string) {
    writeFileSync(this.fd, s, "utf8");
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
  rows(rendered: string[]) {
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

// Apply only to legacy pages with timed headings. Leave the original file
// and byte offsets intact. Do not merge distinct tool calls or numeric output.
export function compactHistory(text: string) {
  if (!/\[(?:Collapse|Expand) Ctrl\+O\]/i.test(text)) return text;
  const out: string[] = [];
  let headingIndex = -1,
    last = -1;
  for (const raw of text.split("\n")) {
    const line = stableHeading(raw);
    if (line !== raw) {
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
      if (last >= 0 && streamingExtension(out[last], line)) {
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
function streamingExtension(prev: string, next: string) {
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
  loadRecord(dir, id);
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error("无效位置");
  const file = await open(historyPath(dir, id), "r");
  try {
    const size = (await file.stat()).size,
      buffer = Buffer.alloc(256 * 1024 + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    let end = Math.min(buffer.length - 1, bytesRead);
    while (end < bytesRead && end > 0 && (buffer[end] & 192) === 128) end--;
    return {
      text: compactHistory(buffer.toString("utf8", 0, end)),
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
  private edge?: number;
  private row(index: number) {
    const line =
      this.term.buffer.active
        .getLine(index)
        ?.translateToString(true, 0, this.edge) ?? "";
    if (/^\s*(?:★\s*公告\s*[｜|]|[⠀-⣿]\s*Running(?:…|\.\.\.))/.test(line))
      return "";
    return stableHeading(
      this.edge ? line.replace(/\s{2,}[█▄▀»]\s*$/, "").trimEnd() : line,
    );
  }
  private partial?: {
    row: string;
    index: number;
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
    private log: Pick<Transcript, "rows">,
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
      const rows = raw.map((_, i) => this.row(b.baseY + i));
      if (!rows.some((r) => r.trim())) return;
      // Match unchanged rows even when the TUI moves its panels. Keep the
      // multiplicity of identical messages on the same screen.
      const remaining = new Map<string, number>();
      for (const line of this.previous[b.type])
        remaining.set(line, (remaining.get(line) ?? 0) + 1);
      const added: string[] = [];
      let lastIndex = -1,
        position = -1;
      let gap = false;
      for (const [index, row] of rows.entries()) {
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
        if (/^ {3,}[\p{L}"'“(]/u.test(row)) {
          lastIndex = index;
          position = added.length - 1;
        }
        gap = false;
      }
      this.previous[b.type] = rows;
      if (!added.length) return;
      const partial = this.partial;
      // Coalesce only replacements of the same indented line inside a live
      // expanded block. Preserve two identical lines visible simultaneously.
      if (
        partial &&
        partial.buffer === b.type &&
        !rows.includes(partial.row) &&
        streamingExtension(partial.row, rows[partial.index] ?? "") &&
        added[0] === rows[partial.index]
      ) {
        partial.row = added.shift()!;
        if (!added.length) return;
        position--;
      }
      this.flushPartial();
      if (position >= 0 && raw.some((l) => /\[Collapse Ctrl\+O\]/i.test(l))) {
        const [row, ...following] = added.splice(position);
        this.partial = { row, index: lastIndex, buffer: b.type, following };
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
