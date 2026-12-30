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
import { stripVTControlCharacters } from "node:util";
import { Meta, scrub } from "./core";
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
      out.push(loadRecord(dir, file.slice(0, 32)));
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
  private pending = "";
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
  // Only the output stream, never the input socket or the SSH bootstrap object.
  data(data: string) {
    this.pending += data;
    const end = Math.max(
      this.pending.lastIndexOf("\n"),
      this.pending.lastIndexOf("\r"),
    );
    if (end < 0 && this.pending.length < 65536) return;
    this.flush(end < 0 ? this.pending.length : end + 1);
  }
  private flush(n: number) {
    const clean = stripVTControlCharacters(
      this.pending.slice(0, n).replace(/\x1b\[[\d;]*[HfABEF]/g, "\n"),
    )
      .replace(/\r\n?/g, "\n")
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
    this.pending = this.pending.slice(n);
    const lines: string[] = [];
    for (const line of clean.split("\n")) {
      if (/-----BEGIN [^-]*PRIVATE KEY-----/.test(line)) {
        this.privateKey = true;
        lines.push("[已脱敏]");
      }
      if (!this.privateKey && line.trim()) lines.push(scrub(line.trimEnd()));
      if (/-----END [^-]*PRIVATE KEY-----/.test(line)) this.privateKey = false;
    }
    if (lines.length) this.write(lines.join("\n") + "\n");
  }
  finish(confirmed: boolean) {
    this.flush(this.pending.length);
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
      text: buffer.toString("utf8", 0, end),
      next: offset + end < size && end ? offset + end : null,
    };
  } finally {
    await file.close();
  }
}
