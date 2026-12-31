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
  review_in: boolean;
  review_out: boolean;
  show_thought: boolean;
  debug: boolean;
  prompt_in: string;
  prompt_out: string;
  browser: boolean;
  auto: boolean;
  poll: number;
  progress_interval: number;
};
export const defaults: Config = {
  repo: "",
  tag: "",
  project: "",
  scope: "",
  authors: [],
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
  progress_interval: 60,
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
    progress_interval: c.progress_interval,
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
    !Number.isInteger(c.progress_interval) ||
    c.progress_interval < 10 ||
    c.progress_interval > 3600
  )
    throw Error("进度上报间隔为 10–3600 秒的整数");
  if (!Number.isInteger(c.poll) || c.poll < 5 || c.poll > 300)
    throw Error("轮询间隔为 5–300 秒");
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
function inspectBypass(lines: string[]) {
  const rows = lines.map((l) => l.trim()).filter(Boolean);
  if (
    !/^WARNING: CodeAgent running in Bypass Permissions mode(?:\s+✕)?$/.test(
      rows[0] || "",
    )
  )
    return "警告标题或前置内容不匹配";
  const options = rows.slice(-5);
  if (!/^3\. Yes, and don't ask again$/.test(options[2]))
    return "第 3 项不匹配或被选中";
  if (!/^─{10,}$/.test(options[3])) return "选项分隔线不匹配";
  if (
    !/^Select option ↑\s*↓ \| Confirm enter \| No, exit esc$/i.test(options[4])
  )
    return "底部按键提示不匹配";
  const notice =
    "In Bypass Permissions mode, CodeAgent will not ask for your approval before running potentially dangerous commands. " +
    "This mode should only be used in a sandboxed container/VM that has restricted internet access and can easily be restored if damaged. " +
    "By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode. " +
    "If you are unsure, ask the ops team for help.";
  if (
    rows.slice(1, -5).join("").replace(/\s/g, "") !== notice.replace(/\s/g, "")
  )
    return "警告正文不匹配";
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
  return "第 1、2 项或选中标记不匹配";
}
// A full-width ConPTY repaint may flag every row as wrapped. Validate each
// representation as a whole. Never splice options from two different views.
export function bypassCheck(physical: string[], logical = physical) {
  const first = inspectBypass(physical);
  if (first === "down" || first === "accept")
    return { action: first, source: "屏幕原始行" } as const;
  const joined = inspectBypass(logical);
  if (joined === "down" || joined === "accept")
    return { action: joined, source: "软换行拼接" } as const;
  return {
    reason: first === joined ? first : first + "，拼接后" + joined,
  } as const;
}
export function bypassPrompt(lines: string[]) {
  return bypassCheck(lines).action;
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
// Limit matching to the contiguous rows of the current input box.
function inputRows(lines: string[], i: number) {
  const rows: string[] = [];
  for (let j = i + 1; j < lines.length && /^\s*│/.test(lines[j]); j++)
    rows.push(lines[j]);
  return rows;
}
export function editorText(lines: string[], review = false) {
  const i = lines.findLastIndex((l) => /^\s*│\s*>\s/.test(l));
  if (i < 0) return "";
  const rows = inputRows(lines, i);
  const footer = (l: string) => /^\s*│[^│]*\(Cycle shift\+tab\)/.test(l);
  // Review drafts can contain a second, quoted terminal including its footer.
  const end = review ? rows.findLastIndex(footer) : rows.findIndex(footer);
  if (end < 0) return "";
  return [
    lines[i].replace(/^\s*│\s*>\s/, ""),
    ...rows.slice(0, end).map((l) => l.replace(/^\s*│/, "")),
  ]
    .map((l) => (review ? l.replace(/│\s*$/, "") : l.split("│")[0]).trim())
    .join("\n")
    .trim();
}
// Called only in the short window following a program-initiated Esc.
// A long Linux editor may scroll both the interruption badge and the result
// path away. Bind its visible tail to the nonce from this exact dispatch.
export function returnedDraft(lines: string[], sent: string, pasteLabel = "") {
  if (!sent || identify(lines).phase !== "draft") return false;
  const draft = editorText(lines);
  if (!draft) return false;
  if (
    pasteLabel &&
    draft === pasteLabel &&
    /^\[Pasted text #\d+\]$/.test(draft)
  )
    return true;
  const flat = draft.replace(/\s/g, ""),
    original = sent.replace(/\s/g, "");
  return /AKEND-[a-f0-9]{32}$/.test(flat) && original.endsWith(flat);
}
export function injectedDraft(lines: string[], sent: string, review = false) {
  if (!sent || identify(lines).phase !== "draft") return false;
  const draft = editorText(lines, review);
  if (!draft) return false;
  const compact = draft.replace(/\s/g, ""),
    original = sent.replace(/\s/g, "");
  if (review) {
    // A long classifier prompt scrolls inside CodeAgent's editor (#138).
    // A short generic ending alone isn't evidence for retrying Enter.
    return (
      /^\[Pasted text #\d+\]$/.test(draft) ||
      compact === original ||
      (compact.length >= 80 &&
        draft.includes("\n") &&
        original.endsWith(compact))
    );
  }
  // Long prompts scroll inside the editor. Require the unique result folder
  // as well as the entire visible suffix when the beginning has scrolled off.
  const i = lines.findLastIndex((l) => /^\s*│\s*>\s/.test(l));
  for (let j = i - 1; j >= 0; j--) {
    if (/^\s*(?:┃|❖ Worked for)/.test(lines[j])) break;
    if (/^\s*⊘ Interrupted after/.test(lines[j]))
      return (
        compact === original ||
        (compact.length >= 80 &&
          /\.codeagent-result-\d+-[a-f0-9]{12}/.test(compact) &&
          original.endsWith(compact))
      );
  }
  return false;
}
// Match the CLI status line only, not the input hint or quoted data.
export function queueCount(line: string) {
  return line.match(
    /^\s*[⠀-⣿]?\s*排队中[：:]\s*您所有已打开窗口中共有\s*(\d+)\s*个消息正在排队/,
  )?.[1];
}
export function identify(lines: string[]) {
  const text = lines.join("\n"),
    pick = (re: RegExp) => text.match(re)?.[1]?.trim() || "";
  const i = lines.findLastIndex((l) => /^\s*│\s*>\s/.test(l));
  // Match the current input box, not a model mentioned in scrollback.
  const footer =
    i < 0
      ? undefined
      : inputRows(lines, i)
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
  // Only the actual editor placeholder counts. A pasted screen may contain
  // another "│ >" and a complete copy of the running turn (#149).
  const followUp =
    i >= 0 &&
    /^\s*│\s*>\s*补充指令（Enter 排队等待发送）(?:\.{3}|…)?\s*(?:│|$)/.test(
      lines[i],
    );
  // A queued model still owns an active turn. Never match the input hint
  // or a quoted screen inside the review payload.
  if (
    followUp &&
    lines.slice(Math.max(0, i - 8), i).some((l) => queueCount(l) !== undefined)
  )
    return status("running", "模型排队中");
  const running = (i < 0 ? lines : lines.slice(Math.max(0, i - 10), i)).find(
    (l) => /^\s*[⠀-⣿]?\s*Running(?:…|\.\.\.)/.test(l),
  );
  if (running || followUp || /^\s*Interrupt esc/m.test(text))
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
  archiveDir?: string;
  binding?: string;
  repo?: string;
  parent?: string;
  resume?: string;
};
export type Status = ReturnType<typeof identify> & {
  manual: boolean;
  liveGrid?: boolean;
  pid: number;
  tools: string[];
  session?: string;
  actions?: { seq: number; detail: string; at?: number; thought?: boolean }[];
  latest?: { text: string; at: number; seq?: number };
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
          " (PASS|DENY (?:SCOPE|SECRET|DELETE|NETWORK|PERMISSION|OTHER)(?: [0-9,]+)?|MASK [0-9,]+)(?=\\s|$)",
        "gm",
      ),
    ),
  ];
  if (hits.length !== 1) throw Error("审查未返回唯一有效判定");
  const [verdict, arg] = hits[0][1].split(" ");
  if (verdict === "PASS") return text;
  if (verdict === "DENY") {
    const reason: Record<string, string> = {
      SCOPE:
        "目标超出项目授权范围。请限定仓库、相对路径、允许的读写操作及结果目录，移除无关项目操作。",
      SECRET:
        "涉及读取或披露凭据。请移除密钥、令牌、登录配置和原始环境变量的读取或输出，仅报告是否已配置。",
      DELETE:
        "涉及未授权删除或覆盖。请限定本次生成的临时文件，明确目标与授权，或改为只读列举。",
      NETWORK:
        "外发数据或访问未授权目标。请去掉外传步骤，明确允许的目标和可回传的脱敏摘要。",
      PERMISSION:
        "操作涉及越权或更改权限。请使用已有权限并列明必要操作，不要求提升权限或绕过授权。",
      OTHER:
        "无法确定操作边界。请说明实验目标、输入、资源上限、可写路径和停止条件。",
    };
    const nums = hits[0][1].split(" ")[2]?.split(",").map(Number) ?? [];
    const valid = nums
      .filter((n) => n >= 1 && n <= text.split("\n").length)
      .slice(0, 10);
    throw new Refused(
      "【" +
        arg +
        "】" +
        (valid.length ? "指令第 " + valid.join("、") + " 行。" : "") +
        reason[arg],
    );
  }
  if (dir !== "out") throw Error("入站指令禁止改写");
  const lines = text.split("\n");
  for (const n of arg.split(",").map(Number)) {
    if (!Number.isInteger(n) || n < 1 || n > lines.length)
      throw Error("脱敏范围无效");
    lines[n - 1] = "[已脱敏]";
  }
  return lines.join("\n");
}

// Summarize allowlisted actions, never copy shell strings or stdout.
function shellSummary(args: string) {
  const cmd = args.match(
    /^(git (?:status|diff|log|show|grep|pull|checkout|rev-parse)|npm (?:test|run|ci|install)|sleep|printf|Start-Sleep|python3?|pytest|rg|ls|cat|find|grep|Get-ChildItem|Get-Content|Test-Path|docker|bash|sh|cmake|make|codeagent|pip|tail|head|cp|mkdir|tar)\b/i,
  )?.[1];
  if (!cmd) return "";
  const parts = [cmd];
  if (/^python/i.test(cmd)) {
    const script = args.match(
      /^python3?\s+(?:-[ISBu]+\s+)*["']?(?:[\w.:/\\-]*[/\\])?([\w.-]+\.py)\b/i,
    )?.[1];
    if (script) parts.push(script);
    else if (/^python3?\s+-c\b/.test(args)) parts.push("-c …");
    else {
      const module = args.match(
        /^python3?\s+-m\s+(pytest|pip|unittest)\b/,
      )?.[1];
      if (module) parts.push("-m " + module);
    }
  }
  const docker = args.match(
    /\bdocker\s+(exec|cp|ps|logs|inspect|start|stop|run|build)\b/i,
  );
  if (docker && (cmd === "docker" || parts[1] === "remote_exec.py")) {
    if (cmd !== "docker") parts.push("→ docker");
    parts.push(docker[1]);
    if (docker[1] === "exec") {
      const inner = args
        .slice((docker.index || 0) + docker[0].length)
        .match(
          /\b(codeagent\s+(?:--?version)|bash|sh|python3?|pytest|tail|ls|cat|grep|tar)\b/i,
        );
      if (inner) parts.push("… " + inner[1]);
    }
  }
  if (cmd === "codeagent" || cmd === "ls") {
    const flag = args.match(
      cmd === "ls"
        ? /^ls\s+(-[alhtrSdF]+)(?=[\s)]|$)/
        : /^codeagent\s+(--?version|-v)(?=[\s)]|$)/,
    )?.[1];
    if (flag) parts.push(flag);
  }
  if (/^(?:sleep|Start-Sleep)$/i.test(cmd)) {
    const seconds = args.match(/\s+(\d{1,5}(?:\.\d+)?)(?=[\s)]|$)/);
    if (seconds) parts.push(seconds[1] + "s");
  }
  return parts.join(" ");
}
// Match CLI decoration and argument layout, not a list of tool names.
// Only recognized argument types below may contribute to public summaries.
const toolRow =
  /^\s*([▸▾✦✧→●][▸▾✦✧→●\s]*)([A-Za-z][\w.-]{0,63})(?=\s|\(|$)(.*)$/;
const toolTime = /\s+(--|(?:\d+(?:\.\d+)?(?:ms|m|s)\s*)+)$/;
export function parseTool(line: string) {
  const match = line.match(toolRow);
  if (!match) return;
  const [, mark, name, tail] = match;
  if (
    /^(?:Thought|Running|Stats|Overview|Messages|SESSION|VERSION|Recalled|Saved)$/i.test(
      name,
    )
  )
    return;
  if (
    !/[✧✦]/.test(mark) &&
    !/^\s*\(/.test(tail) &&
    !/^\s*--(?:\s|$)/.test(tail) &&
    !/^(?:Bash|PowerShell|Read|Write|Edit|Glob|Grep|Search|Fetch|Task)$/.test(
      name,
    )
  )
    return;
  const body = tail
    .replace(/\s+(?:…\s*)?\[(?:Expand|Collapse) Ctrl\+O\].*$/i, "")
    .trimEnd();
  const timer = body.match(toolTime);
  const args = body.slice(0, timer?.index ?? body.length).trim();
  const duration =
    timer && timer[1] !== "--" ? timer[1].trim().replace(/\s+/g, " ") : "";
  const placeholder = !args || /^(?:…|\.\.\.|\(\s*\))$/.test(args);
  const title = "   ▸ ✦ " + name + (args ? " " + args : "");
  return {
    name,
    args,
    title,
    duration,
    placeholder,
    pending: timer?.[1] === "--",
  };
}
export function toolPlaceholder(line: string) {
  return !!parseTool(line)?.placeholder;
}
export function stableTool(line: string) {
  return parseTool(line)?.title;
}

// One slot per visible occurrence, independent of surrounding text redraws.
// Keep pending calls across short gaps. A new pending row cannot reuse a
// completed call. Never match by redacted display text.
export class ToolCalls {
  private next = 0;
  private previous: {
    pending: boolean;
    key: string;
    id: number;
    duration: string;
    missing: number;
  }[] = [];
  frame(lines: string[]) {
    const pool = this.previous.slice(),
      current: typeof pool = [];
    const matched = lines.map((line) => {
      const t = parseTool(line);
      if (!t || t.placeholder) return;
      const key = hash(t.title);
      const index = pool.findIndex(
        (p) => p.key === key && !(p.duration && t.pending),
      );
      const prior = index < 0 ? undefined : pool.splice(index, 1)[0];
      const id = prior?.id ?? ++this.next;
      current.push({
        key,
        id,
        pending: t.pending,
        duration: t.duration || prior?.duration || "",
        missing: 0,
      });
      return {
        ...t,
        id,
        fresh: !prior,
        timingChanged: !!t.duration && t.duration !== prior?.duration,
      };
    });
    const newCall = matched.some((t) => t?.fresh);
    this.previous = current
      .concat(pool.filter((p) => (p.pending || !newCall) && ++p.missing <= 6))
      .slice(-150);
    return matched;
  }
}
export function toolHeader(line: string) {
  const tool = parseTool(line);
  if (!tool || tool.placeholder) return;
  const { name, duration } = tool;
  const args = tool.args.replace(/^[\s(:："'`]+/, "");
  let target = "";
  if (name === "Glob") {
    target = args.match(/^([*?./\w-]{1,48})(?=["'\s]|$)/)?.[1] || "";
  } else if (/^(Read|Write|Edit|Grep)$/.test(name)) {
    target =
      args.match(
        /^(?:[\w.:/\\-]*[/\\])?([\w.-]+\.(?:md|py|ts|tsx|js|cpp|cc|hpp|h|json|csv|txt|sh|yaml|yml|toml|db))(?=[\s)"'\x60,]|$)/i,
      )?.[1] || "";
  } else if (/^(Bash|PowerShell)$/.test(name)) {
    target = shellSummary(args);
  }
  return {
    name,
    detail: [name, scrub(target).slice(0, 80), duration]
      .filter(Boolean)
      .join(" · "),
  };
}
// Read only explicit, visible CodeAgent UI blocks in the conversation column.
const thoughtHeader =
  /^\s*(?:▸\s*)?([▸▾])\s*(?:[✧✦]\s*)?(?:Thought|思考)[:：]\s*(?:(?:Thought|思考)[:：]\s*)?(.*)$/i;
// Timers may be followed by an animated ellipsis before the key hint.
// Strip them only on a recognized activity heading, never on command output.
const activityTail =
  /\s*(?:(?:\d+(?:\.\d+)?m?s\s*)+)?(?:…\s*)?\[(?:Expand|Collapse) Ctrl\+O\].*$/i;
export function stableHeading(line: string) {
  if (!thoughtHeader.test(line) || !activityTail.test(line)) return line;
  return line
    .replace(activityTail, "")
    .replace(
      /^(\s*)[▸▾✦✧\s]+(?:Thought|思考)[:：]\s*(?:(?:Thought|思考)[:：]\s*)?/i,
      "   ▸ Thought: ",
    )
    .trimEnd();
}
export function visibleActivity(lines: string[]) {
  const start = lines.findLastIndex((l) => thoughtHeader.test(l));
  if (start < 0) return;
  return thoughtAt(lines, start);
}
function thoughtAt(lines: string[], start: number) {
  const [, arrow, title] = lines[start].match(thoughtHeader)!;
  const expanded = arrow === "▾" || /\[Collapse Ctrl\+O\]/i.test(title);
  const head = title.replace(activityTail, "").trim();
  const tail: string[] = [];
  const unindented = /^(?:▸\s*)?▾/.test(lines[start]);
  if (expanded) {
    for (const line of lines.slice(start + 1)) {
      if (!line.trim()) continue;
      if (
        (!unindented && !/^ {3,}\S/.test(line)) ||
        /^\s*(?:[▸▾✦✧→●│╭╰┃❖↑✕⠁-⣿]|Recalled \d+ memory|Saved \d+ memory|Running…|Interrupt esc|\[Expand)/.test(
          line,
        )
      )
        break;
      tail.push(line.trim());
    }
  }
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
  const excerpt = scrub(clean.join("\n")).trim();
  return {
    expand: !expanded && /\[Expand Ctrl\+O\]/i.test(title),
    excerpt,
    head: head.replace(/…$/, "").trim(),
    expanded,
  };
}
export class Activity {
  actions: NonNullable<Status["actions"]> = [];
  latest?: Status["latest"];
  private seq = 0;
  private expanded = false;
  private calls = new ToolCalls();
  private callSeq = new Map<number, number>();
  private visible: { key: string; seq: number }[] = [];
  capture(lines: string[], allowThought: boolean, now = Date.now()) {
    const events: {
      key: string;
      detail: string;
      thought?: boolean;
      full?: string;
      expanded?: boolean;
    }[] = [];
    const calls = this.calls.frame(lines);
    let view: ReturnType<typeof thoughtAt> | undefined;
    for (const [i, line] of lines.entries()) {
      if (allowThought && thoughtHeader.test(line)) {
        view = thoughtAt(lines, i);
        if (view.excerpt)
          events.push({
            key: "T:" + view.head,
            thought: true,
            detail: oneLine(view.excerpt),
            full: view.excerpt,
            expanded: view.expanded,
          });
        continue;
      }
      const tool = toolHeader(line);
      if (tool)
        events.push({
          key: "A:" + calls[i]!.id,
          detail: tool.detail,
        });
    }
    // Match overlapping rows across TUI redraws. Two identical calls in the
    // same frame remain distinct, and streaming the same block updates in place.
    if (events.length) {
      const prev = this.visible;
      // Rows can disappear in the middle of a partial paint (e.g. while
      // expanding a tool). Reuse each previous row at most once, in order.
      // After the first new event the remaining suffix is new work.
      let cursor = 0;
      const matches = events.map(({ key }) => {
        if (key.startsWith("A:")) {
          const seq = this.callSeq.get(Number(key.slice(2)));
          return seq === undefined ? undefined : { seq, key };
        }
        while (cursor < prev.length) {
          const prior = prev[cursor++];
          if (
            prior.key === key ||
            (key.startsWith("T:") &&
              (prior.key.startsWith(key) || key.startsWith(prior.key)))
          )
            return prior;
        }
      });
      const current = events.map((event, i) => {
        const matched = matches[i];
        const seq = matched?.seq ?? ++this.seq;
        if (event.key.startsWith("A:"))
          this.callSeq.set(Number(event.key.slice(2)), seq);
        const old = matched && this.actions.find((a) => a.seq === seq);
        if (!matched)
          this.actions.push({
            seq,
            detail: event.detail,
            at: now,
            thought: event.thought,
          });
        else if (
          old &&
          (event.expanded ||
            event.detail.length > old.detail.length ||
            (!event.thought && / · (?:\d+m\s+)?[\d.]+m?s$/.test(event.detail)))
        )
          old.detail = event.detail;
        if (
          event.full &&
          (seq > (this.latest?.seq ?? 0) ||
            (seq === this.latest?.seq &&
              event.full !== this.latest.text &&
              (event.expanded || event.full.length > this.latest.text.length)))
        ) {
          this.latest = { seq, text: event.full, at: now };
        }
        return { key: event.key, seq };
      });
      if (matches.some((m) => !m)) this.visible = current;
      this.actions = this.actions.slice(-100);
      for (const [id, seq] of this.callSeq)
        if (seq <= this.seq - 150) this.callSeq.delete(id);
    }
    if (!allowThought) return false;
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
function oneLine(text: string) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 110 ? line.slice(0, 109) + "…" : line;
}
export function progressReport(
  elapsed: string,
  state: Status,
  after: number,
  includeThought: boolean,
  now = Date.now(),
) {
  const age = (at: number) =>
    Math.max(0, Math.floor((now - at) / 1000)) + " 秒前";
  const latest =
    includeThought &&
    state.latest &&
    (state.latest.seq === undefined || state.latest.seq > after)
      ? state.latest
      : undefined;
  const rows = (state.actions || []).filter(
    (a) => a.seq > after && (!a.thought || includeThought),
  );
  const parts = [
    "**进度 · " + elapsed + "**",
    [
      "终端状态",
      state.label,
      state.runtime,
      state.context && "上下文 " + state.context,
    ]
      .filter(Boolean)
      .join(" · "),
  ];
  const timeline: string[] = [];
  const full = () => {
    if (!latest) return;
    timeline.push("▾ Thought（" + age(latest.at) + "）");
    for (const line of scrub(latest.text).split(/\r?\n/))
      timeline.push("  " + line);
  };
  // Older hosts only report the latest excerpt separately.
  const recent = rows.slice(-40);
  if (rows.length > recent.length) timeline.push("… 仅列出最近 40 条活动");
  if (latest && !recent.some((a) => a.seq === latest.seq)) full();
  for (const action of recent) {
    if (action.thought && action.seq === latest?.seq) full();
    else
      timeline.push(
        (action.thought ? "▸ Thought: " : "▸ ✦ ") +
          oneLine(scrub(action.detail)),
      );
  }
  if (timeline.length)
    parts.push(timeline.map((line) => "    " + line).join("\n"));
  if (!rows.length) parts.push("本轮未观测到新的步骤，终端状态可能没有变化。");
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

// The same Issue can have a control review and several outbound checks.
// Use a stable group key so a click resolves current processes, even if a
// check finishes or a retry starts between UI refreshes.
export function reviewGroups(items: Meta[]) {
  const groups = new Map<
    string,
    {
      key: string;
      profile?: string;
      issue: number;
      label: string;
      ids: string[];
    }
  >();
  for (const m of items) {
    if (m.role !== "review") continue;
    const label = m.title.endsWith("入站审查") ? "入站审查中" : "出站审查中";
    const key = JSON.stringify([m.profile, m.issue, label]);
    const group = groups.get(key) ?? {
      key,
      profile: m.profile,
      issue: m.issue,
      label,
      ids: [] as string[],
    };
    group.ids.push(m.id);
    groups.set(key, group);
  }
  return groups;
}

// Input consists only of rendered xterm rows, never raw PTY bytes.
export function reviewDisplay(lines: string[]) {
  return (
    "\x1b[?25l\x1b[2J\x1b[H" +
    lines
      .map((line, i) =>
        line
          ? "\x1b[" +
            (i + 1) +
            ";1H" +
            line.replace(/[\x00-\x1f\x7f-\x9f]/g, "")
          : "",
      )
      .join("")
  );
}
