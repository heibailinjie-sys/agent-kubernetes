import { createHash, randomBytes } from "node:crypto";
import { isAbsolute, posix } from "node:path";
import { statSync } from "node:fs";
export const uid = () => randomBytes(16).toString("hex");
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const sleep = (ms: number) =>
  new Promise<void>((r) => setTimeout(r, ms));
export type Config = {
  repo: string;
  tag: string;
  project: string;
  scope: string;
  authors: string[];
  review_timeout: number;
  review_in: boolean;
  review_out: boolean;
  show_thought: boolean;
  debug: boolean;
  prompt_in: string;
  prompt_out: string;
  browser: boolean;
  auto: boolean;
  poll: number;
};
export const defaults: Config = {
  repo: "",
  tag: "",
  project: "",
  scope: "",
  authors: [],
  review_timeout: 45,
  review_in: true,
  review_out: true,
  show_thought: true,
  debug: false,
  prompt_in:
    "项目范围内的开发、排查、测试、实验和报告默认通过。正常读取项目文件、运行项目命令、写入本次结果目录均可。仅在任务越权或有明确风险时拒绝，例如窥探无关文件、获取凭据、越权删除、绕过授权或向未授权目标外发数据。",
  prompt_out:
    "默认通过。仅遮盖确实包含密码、私钥、访问令牌、会话凭据等秘密的行。任务编号（例如 AK29-R7）、Issue 编号、提交哈希、IP、实验室路径、工具名、性能数据及已脱敏占位符本身都不是秘密，原样保留。不要仅凭字符串形状或提到凭据就遮盖。只有无法安全逐行遮盖时才拒绝。",
  browser: true,
  auto: false,
  poll: 10,
};
// Restore each profile without requiring its project directory to be mounted.
export function restoreConfig(saved?: Partial<Config>): Config {
  return Object.fromEntries(
    (Object.keys(defaults) as (keyof Config)[]).map((k) => [
      k,
      saved?.[k] ?? defaults[k],
    ]),
  ) as Config;
}
// Only transfer settings that are independent of the target machine.
export function profileTemplate(c: Config) {
  return {
    repo: c.repo,
    authors: [...c.authors],
    scope: c.scope,
    poll: c.poll,
    review_timeout: c.review_timeout,
    review_in: c.review_in,
    review_out: c.review_out,
    prompt_in: c.prompt_in,
    prompt_out: c.prompt_out,
    browser: c.browser,
    show_thought: c.show_thought,
  };
}
export const requiredForWatch = {
  repo: "仓库",
  tag: "标题标记",
  authors: "允许派单的 GitHub 用户名",
  scope: "项目授权范围",
  project: "项目目录（CodeAgent 启动目录）",
  token: "GitHub Token",
};
export function missingForWatch(c: Config, hasToken: boolean) {
  return (Object.keys(requiredForWatch) as Array<keyof typeof requiredForWatch>)
    .filter((k) => (k === "token" ? !hasToken : !c[k].length))
    .map((k) => requiredForWatch[k]);
}
export function settings(input: any, remote = false): Config {
  const c: any = { ...defaults };
  for (const key of Object.keys(c)) {
    const x = input[key] ?? c[key];
    if (typeof x !== typeof c[key]) throw Error("设置类型不正确 " + key);
    c[key] = typeof x === "string" ? x.trim() : x;
  }
  for (const key of ["prompt_in", "prompt_out"] as const) {
    if (!c[key]) c[key] = defaults[key];
    if (c[key].length > 2000) throw Error("每个审查提示词最多 2000 字符");
  }
  if (
    !Array.isArray(c.authors) ||
    c.authors.some((v: unknown) => typeof v !== "string" || !/^[\w-]+$/.test(v))
  )
    throw Error("请检查允许派单的 GitHub 用户名");
  if (c.repo && !/^[\w.-]+\/[\w.-]+$/.test(c.repo))
    throw Error("仓库格式为 owner/repository");
  if (c.tag && !/^\[[\w.-]+\]$/.test(c.tag))
    throw Error("标记需含方括号，如 [local-agent]");
  if (
    !Number.isInteger(c.poll) ||
    c.poll < 5 ||
    c.poll > 300 ||
    !Number.isInteger(c.review_timeout) ||
    c.review_timeout < 5 ||
    c.review_timeout > 600
  )
    throw Error("轮询间隔为 5–300 秒，审查超时为 5–600 秒");
  if (
    !remote &&
    c.project &&
    (!isAbsolute(c.project) ||
      !statSync(c.project, { throwIfNoEntry: false })?.isDirectory())
  )
    throw Error(requiredForWatch.project + "无效，请重新选择");
  if (
    remote &&
    (!c.project.startsWith("/") ||
      /[\x00-\x1f]/.test(c.project) ||
      c.project.split("/").includes(".."))
  )
    throw Error("请输入容器内绝对项目目录");
  return c;
}
export function routed(title: string, tag: string) {
  return (
    title.includes(tag) && !title.match(/\[[\w.-]+\]/g)?.some((t) => t !== tag)
  );
}
export function parseIssue(issue: any, c: Config) {
  if (
    issue.pull_request ||
    issue.state !== "open" ||
    !routed(issue.title, c.tag) ||
    !c.authors.some((a) => a.toLowerCase() === issue.user.login.toLowerCase())
  )
    throw Error("Issue 已关闭或作者、标记不匹配");
  const body = String(issue.body || "")
    .replace(/\r\n/g, "\n")
    .trim();
  const m = /^## CodeAgent v1\n+### Prompt\n+([\s\S]+)$/.exec(body);
  if (
    !m?.[1].trim() ||
    Buffer.byteLength(body) > 10000 ||
    /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(body)
  )
    throw Error("Issue 正文格式错误或过长");
  return m[1].trim();
}
// Only the complete startup warning is eligible. Never accept the persistent option.
export function bypassPrompt(lines: string[]) {
  const rows = lines.map((l) => l.trim()).filter(Boolean);
  if (
    !/^WARNING: CodeAgent running in Bypass Permissions mode(?:\s+✕)?$/.test(
      rows[0] || "",
    )
  )
    return;
  const options = rows.slice(-5);
  if (
    !/^3\. Yes, and don't ask again$/.test(options[2]) ||
    !/^─{10,}$/.test(options[3]) ||
    !/^Select option ↑\s*↓ \| Confirm enter \| No, exit esc$/i.test(options[4])
  )
    return;
  const notice =
    "In Bypass Permissions mode, CodeAgent will not ask for your approval before running potentially dangerous commands. " +
    "This mode should only be used in a sandboxed container/VM that has restricted internet access and can easily be restored if damaged. " +
    "By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode. " +
    "If you are unsure, ask the ops team for help.";
  if (
    rows.slice(1, -5).join("").replace(/\s/g, "") !== notice.replace(/\s/g, "")
  )
    return;
  if (
    /^[>❯]\s+1\. No, exit$/.test(options[0]) &&
    options[1] === "2. Yes, I accept"
  )
    return "down";
  if (
    options[0] === "1. No, exit" &&
    /^[>❯]\s+2\. Yes, I accept$/.test(options[1])
  )
    return "accept";
}
// xterm onData includes protocol replies as well as user keystrokes.
// Match complete replies only. Never treat arrows, Enter or pasted text as replies.
export function terminalReply(text: string) {
  return (
    text.length <= 4096 &&
    /^(?:\x1b(?:\[(?:[IO]|[?>]?[\d;]+c|\??\d+;\d+R|0n|\??\d+;\d+\$y|[468];\d+;\d+t)|\](?:1[012]|4;\d+);rgb:[\da-fA-F]{1,4}\/[\da-fA-F]{1,4}\/[\da-fA-F]{1,4}(?:\x1b\\|\x07)))+$/.test(
      text,
    )
  );
}
export function privateReviewPath(path: string) {
  return /^\/tmp\/ak-review-[a-f0-9]{32}$/.test(path);
}
// Only the configured project or the newly created private review directory is eligible.
export function workspaceTrustPrompt(lines: string[], cwd: string) {
  if (!posix.isAbsolute(cwd) || /^\/tmp\/?$/.test(posix.normalize(cwd)))
    return false;
  const rows = lines.map((l) => l.trim()).filter(Boolean);
  const heading = rows.findIndex((l) =>
    /^Accessing workspace:(?:\s+✕)?$/.test(l),
  );
  if (
    heading < 0 ||
    rows[heading + 1] !== (posix.normalize(cwd).replace(/\/$/, "") || "/")
  )
    return false;
  const yes = rows.findIndex((l) =>
    /^[>❯]\s+Yes, I trust this folder$/.test(l),
  );
  if (yes <= heading + 2 || rows[yes + 1] !== "No, exit") return false;
  const footer = rows
    .slice(yes + 2)
    .filter((l, i) => i !== 0 || !/^─{10,}$/.test(l))
    .join(" ")
    .replace(/\s+/g, " ");
  if (
    !/^Select option ↑\s*↓ \| (?:Scroll risks Ctrl\+↑\s*↓ \| )?Confirm Enter \| No, exit Esc$/i.test(
      footer,
    )
  )
    return false;
  // The terminal may wrap the safety notice between words.
  const notice = rows
    .slice(heading + 2, yes)
    .join("")
    .replace(/⚠\uFE0F?/g, "▲")
    .replace(/\s/g, "");
  const intro =
    "Quick safety check: Is this a project you created or one you trust? If not, review what's in this folder first.";
  const access =
    "CodeAgent will load .cac contents (skill, mcp, hook, command, etc.) and be able to read, edit, and execute files here.";
  const helper =
    "▲ This folder runs commands to mint HTTP headers (headersHelper), declared in .mcp.json. These will apply without asking.";
  const normal = (intro + access).replace(/\s/g, "");
  if (!notice.startsWith(normal)) return false;
  const rest = notice.slice(normal.length);
  return [
    "",
    "Only proceed if you trust this configuration.",
    "No additional risks detected.",
    helper +
      " Only proceed if you trust this configuration. No additional risks detected.",
  ].some((message) => rest === message.replace(/\s/g, ""));
}
export function identify(lines: string[]) {
  const text = lines.join("\n"),
    pick = (re: RegExp) => text.match(re)?.[1]?.trim() || "";
  const i = lines.findLastIndex((l) => /^\s*│\s*>\s/.test(l));
  // Match the current input box, not a model mentioned in scrollback.
  const footer =
    i < 0
      ? undefined
      : lines
          .slice(i + 1, i + 7)
          .map((l) =>
            l.match(
              /^\s*│\s*[^│|]*\(Cycle shift\+tab\)\s*\|\s*([^|│]+?)\s*(?:\|\s*Agent:|\s+@\s*✲\s*↵\s*▷\s*│)/,
            ),
          )
          .find((m) => m?.[1].trim());
  const model = footer?.[1].trim() || "";
  const metrics = {
    model,
    context: pick(/Context +([\d.kKM]+\s*\([\d.]+%\))/),
    runtime: pick(/Runtime +([\d:]+)/),
    credit: pick(/Credit +([\d.]+)/),
  };
  const status = (phase: string, label: string, detail = "") => ({
    ...metrics,
    phase,
    label,
    detail,
  });
  if (/Navigate ↑\s*↓.*Select enter.*(?:Close|Back) esc/.test(text))
    return status("menu", "模型菜单");
  const running = (i < 0 ? lines : lines.slice(Math.max(0, i - 10), i)).find(
    (l) => /^\s*[⠀-⣿]?\s*Running(?:…|\.\.\.)/.test(l),
  );
  if (
    running ||
    /补充指令（Enter 排队/.test(lines[i]) ||
    /^\s*Interrupt esc/m.test(text)
  )
    return status("running", "运行中", running?.match(/\([^)]+\)/)?.[0]);
  if (i < 0 || !footer) return status("unknown", "待确认");
  if (/^\s*│\s*>\s*\//.test(lines[i])) return status("command", "命令候选");
  if (
    !/^\s*│\s*>\s+Anything I can assist you with\?\s*(?:\(Ctrl\+J [^│]*\))?\s*(?:│|$)/.test(
      lines[i],
    )
  )
    return status("draft", "已有草稿");
  for (let j = i - 1; j >= 0; j--) {
    if (/^\s*┃/.test(lines[j])) break;
    if (/^\s*⊘ Interrupted after/.test(lines[j]))
      return status("interrupted", "已暂停");
    if (/^\s*❖ Worked for/.test(lines[j]))
      return status("done", "已完成", lines[j].split("·")[0].trim());
  }
  return status("idle", "等待输入");
}
export type Role = "worker" | "review" | "manual";
export type Meta = {
  id: string;
  title: string;
  role: Role;
  cwd: string;
  issue: number;
  created: number;
  pipe: string;
  secret: string;
  showThought?: boolean;
  profile?: string;
};
export type Status = ReturnType<typeof identify> & {
  manual: boolean;
  pid: number;
  tools: string[];
  actions?: { seq: number; detail: string; at?: number }[];
  latest?: { text: string; at: number };
  changes: string[];
  cols: number;
  rows: number;
};
export function scrub(text: string) {
  return text
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      "[已脱敏]",
    )
    .replace(
      /^.*(?:password|passwd|密码|secret|api[_ -]?key|authorization|access[_ -]?token|cookie|口令|密钥|令牌|\btoken\b)["' \t]*[:：=].*$/gim,
      "[已脱敏]",
    )
    .replace(
      /(?:github_pat_|gh[pousr]_|sk-)[a-z0-9_-]{12,}|bearer +[^\s]+/gi,
      "[已脱敏]",
    );
}
export function pieces(text: string) {
  const parts: string[] = [];
  let part = "";
  for (const line of text.split(/(?<=\n)/)) {
    if (Buffer.byteLength(line) > 8500) throw Error("单行超过 8500 字节");
    if (Buffer.byteLength(part + line) > 8500) {
      parts.push(part);
      part = "";
    }
    part += line;
  }
  if (part) parts.push(part);
  return parts;
}
export class Refused extends Error {}
export function decision(
  screen: string,
  nonce: string,
  dir: string,
  text: string,
) {
  const hits = [
    ...screen.matchAll(
      new RegExp(
        "^\\s*CA" +
          nonce +
          " (PASS|DENY (?:SCOPE|SECRET|DELETE|OTHER)|MASK [0-9,]+)(?=\\s|$)",
        "gm",
      ),
    ),
  ];
  if (hits.length !== 1) throw Error("审查未返回唯一有效判定");
  const [verdict, arg] = hits[0][1].split(" ");
  if (verdict === "PASS") return text;
  if (verdict === "DENY")
    throw new Refused(
      (
        {
          SCOPE: "项目范围外操作",
          DELETE: "未授权的删除",
          SECRET: "涉及凭据",
          OTHER: "意图不明",
        } as any
      )[arg],
    );
  if (dir !== "out") throw Error("入站指令禁止改写");
  const lines = text.split("\n");
  for (const n of arg.split(",").map(Number)) {
    if (!Number.isInteger(n) || n < 1 || n > lines.length)
      throw Error("脱敏范围无效");
    lines[n - 1] = "[已脱敏]";
  }
  return lines.join("\n");
}

// Only extract a tool header. Never forward screen lines, command arguments or tool output.
export function toolHeader(line: string) {
  const match = line.match(
    /^\s*[▸▾✦✧→●\s]+(Bash|Read|Glob|Grep|Write|Edit|Search|Fetch|Task|PowerShell)\b(.*)$/,
  );
  if (!match) return;
  const [, name, tail] = match;
  const args = tail.replace(/^[\s(:："'\x60]+/, "");
  let target = "";
  if (name === "Glob") {
    target = args.match(/^([*?./\w-]{1,48})(?=["'\s]|$)/)?.[1] || "";
  } else if (/^(Read|Write|Edit|Grep)$/.test(name)) {
    target =
      args.match(
        /^(?:[\w.:/\\-]*[/\\])?([\w.-]+\.(?:md|py|ts|tsx|js|cpp|cc|hpp|h|json|csv|txt|sh|yaml|yml|toml|db))(?=[\s)"'\x60,]|$)/i,
      )?.[1] || "";
  } else if (/^(Bash|PowerShell)$/.test(name)) {
    target =
      args.match(
        /^(git (?:status|diff|log|show|grep)|npm (?:test|run|ci)|sleep|Start-Sleep|python3?|pytest|rg|ls|cat|find|grep|Get-ChildItem|Get-Content|Test-Path)\b/i,
      )?.[1] || "";
  }
  const duration = tail.match(
    /\s(\d{1,5}(?:\.\d{1,3})?m?s)\s+\[(?:Expand|Collapse)/,
  )?.[1];
  return {
    name,
    detail: [name, scrub(target).slice(0, 80), duration]
      .filter(Boolean)
      .join(" · "),
  };
}
// Read only explicit, visible CodeAgent UI blocks in the conversation column.
const thoughtHeader = /^\s*([▸▾])\s*(?:[✧✦]\s*)?(?:Thought|思考)[:：]\s*(.*)$/i;
export function visibleActivity(lines: string[]) {
  const start = lines.findLastIndex((l) => thoughtHeader.test(l));
  if (start < 0) return;
  const [, arrow, title] = lines[start].match(thoughtHeader)!;
  const expanded = arrow === "▾" || /\[Collapse Ctrl\+O\]/i.test(title);
  const tail: string[] = [];
  if (expanded) {
    for (const line of lines.slice(start + 1)) {
      if (!line.trim()) continue;
      if (
        !/^ {3,}\S/.test(line) ||
        /^\s*(?:[▸▾✦✧→●│╭┃❖⠁-⣿]|Running…|Interrupt esc|\[Expand)/.test(line)
      )
        break;
      tail.push(line.trim());
    }
  }
  const head = title
    .replace(
      /\s*(?:(?:\d+(?:\.\d+)?[ms]\s*)+)?(?:…\s*)?\[(?:Expand|Collapse) Ctrl\+O\].*$/i,
      "",
    )
    .trim();
  // Drop subsequent wrapped rows if a credential is detected mid-block.
  const clean: string[] = [];
  for (const row of tail.length ? tail : [head]) {
    const safe = scrub(row.replace(/[\u0000-\u001f\u007f]/g, " "));
    if (safe.includes("[已脱敏]")) {
      clean.push("[已脱敏]");
      break;
    }
    clean.push(safe);
  }
  const excerpt = scrub(clean.join(" ")).trim();
  return {
    expand: !expanded && /\[Expand Ctrl\+O\]/i.test(title),
    excerpt: excerpt.length > 320 ? "…" + excerpt.slice(-319) : excerpt,
  };
}
export class Activity {
  actions: NonNullable<Status["actions"]> = [];
  latest?: Status["latest"];
  private seq = 0;
  private expanded = false;
  private visible = new Set<string>();
  capture(lines: string[], allowThought: boolean, now = Date.now()) {
    const current = new Set<string>();
    for (const l of lines) {
      const tool = toolHeader(l);
      if (!tool || current.has(tool.detail)) continue;
      current.add(tool.detail);
      if (this.visible.has(tool.detail)) continue;
      this.actions.push({ seq: ++this.seq, detail: tool.detail, at: now });
      if (this.actions.length > 40) this.actions.shift();
    }
    this.visible = current;
    if (!allowThought) return false;
    const view = visibleActivity(lines);
    if (view?.excerpt && view.excerpt !== this.latest?.text)
      this.latest = { text: view.excerpt, at: now };
    if (
      view?.expand &&
      !this.expanded &&
      !lines.some((l) => l.includes("[Collapse Ctrl+O]"))
    ) {
      this.expanded = true;
      return true;
    }
    if (lines.some((l) => l.includes("[Collapse Ctrl+O]")))
      this.expanded = true;
    return false;
  }
}
export function progressReport(
  minute: number,
  state: Status,
  after: number,
  includeThought: boolean,
  now = Date.now(),
) {
  const age = (at: number) =>
    Math.max(0, Math.floor((now - at) / 1000)) + " 秒前";
  const actions = state.actions || [];
  const recent = actions.filter((a) => a.seq > after);
  const details = [...new Set(recent.map((a) => a.detail))]
    .filter((d) => !recent.some((a) => a.detail.startsWith(d + " · ")))
    .slice(-10);
  const last = actions.at(-1);
  const parts = [
    "**进度 · " + minute + " 分钟**",
    [
      "终端状态",
      state.label,
      state.runtime,
      state.context && "上下文 " + state.context,
    ]
      .filter(Boolean)
      .join(" · "),
  ];
  if (includeThought && state.latest) {
    parts.push(
      "**最近可见的 Thought 片段**（" +
        age(state.latest.at) +
        "）\n\n    " +
        scrub(state.latest.text)
          .replace(/[\r\n]+/g, " ")
          .slice(-320),
    );
  }
  if (details.length)
    parts.push("**本轮工具操作**\n" + details.map((d) => "- " + d).join("\n"));
  else
    parts.push(
      "本轮未识别到新工具操作。" +
        (last
          ? "最近一次为 " +
            last.detail +
            (last.at ? "（" + age(last.at) + "）" : "")
          : state.tools.length
            ? "累计观测工具 " + state.tools.join("、")
            : ""),
    );
  if (
    !details.length &&
    (!includeThought || !state.latest || now - state.latest.at >= 60000)
  )
    parts.push("本分钟未观测到新的步骤，终端状态可能没有变化。");
  return scrub(parts.join("\n\n"));
}

export type Frame = {
  at: string;
  cols: number;
  rows: number;
  x: number;
  y: number;
  lines: string[];
};
export function frameMarkdown(frame: Frame, text: string) {
  const fence = "~".repeat(
    Math.max(
      3,
      ...Array.from(text.matchAll(/^ *~+/gm), (m) => m[0].trim().length + 1),
    ),
  );
  return [
    "",
    "",
    "<details>",
    "<summary>Debug · CodeAgent 单屏快照 · " +
      frame.at +
      " · " +
      frame.cols +
      " × " +
      frame.rows +
      " · 光标 " +
      frame.y +
      " 行 " +
      frame.x +
      " 列</summary>",
    "",
    fence + "text",
    text,
    fence,
    "",
    "</details>",
  ].join("\n");
}
