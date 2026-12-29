declare const desk: {
  request: (op: string, arg?: any) => Promise<any>;
  frames: (fn: (msg: any) => void) => void;
};
declare const Terminal: any, FitAddon: any;
const el = (id: string) => document.getElementById(id)!;
const content = el("app"),
  route = location.hash.slice(1);
const icons: Record<string, string> = {
  book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  logo: "M4 6l8-4 8 4-8 4-8-4zm0 6 8 4 8-4M4 17l8 4 8-4",
  gear: "M9 4l1-2h4l1 2 2 1 2-.3 2 3.6-1.5 1.6v4l1.5 1.6-2 3.6-2-.3-2 1-1 2h-4l-1-2-2-1-2 .3-2-3.6 1.5-1.6v-4L3 8.3l2-3.6 2 .3z M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  plus: "M5 12h14M12 5v14",
  terminal: "M4 6l6 6-6 6m9 0h7",
  arrow: "M9 6l6 6-6 6",
  repo: "M5 5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1-2-2V5zm0 14a2 2 0 0 1 2-2h12M10 3v8l2-2 2 2V3",
  shield: "M12 2l8 3v6q0 7-8 11-8-4-8-11V5l8-3zm-4 10 3 3 5-6",
  time: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
};
function icon(key: string, size = 17) {
  return (
    '<svg width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="' +
    icons[key] +
    '"/></svg>'
  );
}
const esc = (s: any) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
let timeout: number;
function toast(msg: string) {
  el("toast").hidden = false;
  el("toast").textContent = msg.replace(
    /^Error invoking remote method.*?Error: /,
    "",
  );
  clearTimeout(timeout);
  timeout = window.setTimeout(() => (el("toast").hidden = true), 5000);
}
window.onunhandledrejection = (e) =>
  toast(e.reason.message || String(e.reason));
const req = desk.request;
const roleName = (role: string) =>
  (({ manual: "手动会话", worker: "Issue 执行", review: "独立审查" }) as any)[
    role
  ];
function badge(a: any) {
  return (
    '<span class="pill ' +
    (a.closed
      ? ""
      : a.phase === "running"
        ? "live"
        : a.phase === "idle"
          ? "purple"
          : "amber") +
    '">' +
    esc(a.closed ? "已退出" : a.label) +
    "</span>"
  );
}
function events(items: string[]) {
  return items
    .map(
      (l) =>
        '<div class="event"><time>' +
        esc(l.slice(0, 8)) +
        "</time><span>" +
        esc(l.slice(8)) +
        "</span></div>",
    )
    .join("");
}
function home() {
  content.innerHTML = `<header><div class="brand"><span class="mark">${icon("logo", 24)}</span>Agent Kubernetes</div>
  <span class="push sub" id="exportCount"></span><button id="skill" disabled title="导出全部已连接且心跳有效的 Agent">导出 Skill</button><button id="help" aria-haspopup="dialog">${icon("book", 18)} 使用说明</button></header>
  <div class="content"><div class="row"><h2>已注册 Agent</h2><span id="total" class="count"></span><span class="push"></span><button id="startAll" hidden>全部开始监听</button><button class="primary" id="add">${icon("plus")} 新增 Agent</button></div>
  <div id="targets"></div>
  <div class="sectionTitle row"><h1>Agent 会话</h1><span class="count" id="count"></span>
 <div class="tabs push"><button data-filter="all" class="sel">全部</button><button data-filter="running">运行中</button><button data-filter="manual">人工控制</button></div></div>
 <section class="panel"><div class="cols"><span>会话名称</span><span>类型</span><span>状态</span><span>模型</span><span>已启动</span><span></span></div><div id="rows"></div></section>
 <section class="panel events"><h2 class="row">${icon("time")}活动记录</h2><div id="events"></div></section></div>`;
  let filter = "all",
    last: any;
  const addAgent = () => req("add");
  el("add").onclick = addAgent;
  const guide = document.createElement("dialog");
  guide.id = "guide";
  guide.setAttribute("aria-labelledby", "guideTitle");
  guide.innerHTML = `<div class="row guide-head"><h1 id="guideTitle">使用说明</h1><button class="bare push" id="closeGuide" aria-label="关闭使用说明" autofocus>关闭 ✕</button></div>
  <div class="guide-body" tabindex="0" role="region" aria-label="操作步骤">
    <p>用这台电脑管理 Windows 本机或 Linux 容器里的 CodeAgent。你可以直接操作终端，也可以让 GPT 通过 GitHub Issue（任务单）派发实验。</p>
    <div class="guide-flow">
      <div><b>GPT</b><span>拆解任务，验收结果</span></div><span>↔</span>
      <div><b>GitHub Issue</b><span>保存任务和回帖</span></div><span>↔</span>
      <div><b>桌面程序与 Agent</b><span>接单、执行、回报</span></div>
    </div>
    <h2>添加接单的 Agent</h2>
    <p>在实际执行任务的环境里安装并登录 CodeAgent。在主界面点击「新增 Agent」，选择 Windows 本机和项目目录，或选择 Linux 容器，填写宿主机 SSH 信息、容器名和容器内项目路径，核对指纹并测试连接。只需本地操作时，保存后点击齿轮旁的命令行图标即可新建会话，无需配置 GitHub。</p>
    <h2>让 GPT 派发第一张任务单</h2>
    <ol>
      <li><b>设置接单规则。</b>在新建窗口或该行的齿轮设置中给 Agent 一个唯一标记，例如 <code>[local-agent]</code>。填写派单仓库（如 <code>team/project</code>）、允许创建任务的 GitHub 登录名、项目授权范围和对该仓库有 Issues 读写权限的 Token。字段旁的问号有填写示例。</li>
      <li><b>保存并开始监听。</b>点击对应行的「开始监听」，等状态变为「已连接」。程序会定期检查新 Issue。自动创建的在线状态单用于更新心跳，请保留它，另开任务单。</li>
      <li><b>把派单规则交给 GPT。</b>点击「导出 Skill」，将生成的 SKILL.md 提供给已连接 GitHub 且能创建 Issue 的 GPT。文件包含全部在线 Agent 的标记、仓库和授权范围。配置变化后重新导出。</li>
      <li><b>先试一个只读任务。</b>把下方标记换成自己的，再把这段话发给 GPT。请确保授权范围允许读取 README。
      <blockquote>请按 SKILL.md 给 [local-agent] 派一张任务单。只读取项目根目录的 README.md，回复第一行标题。文件不存在就说明原因。不要修改源码。</blockquote></li>
    </ol>
    <p>任务开始后，点击主界面的会话可看执行过程。到原 Issue 查看进度和最终回复，再让 GPT 检查结果。关闭终端窗口会保留会话，「暂停接单」也会让已开始的任务继续执行。</p>
    <details><summary>没有接到任务时，先检查什么？</summary>
     <p>保持桌面程序运行，查看「活动记录」。确认任务是在首次连接成功后新建的，仓库、创建者和唯一标记匹配。标题示例为「[local-agent] 读取 README 标题」，正文按 SKILL.md 中的模板填写。每个 Agent 依次处理任务，已连接时也可能正在忙。</p>
    </details>
    <details><summary>如何增加 Agent，控制哪些信息会上传？</summary>
      <p>在主界面点「新增 Agent」，可从已有 Agent 复制 GitHub 和审查等配置。来源已保存 Token 时默认勾选复用，也可取消或输入新 Token。为新 Agent 单独填写唯一标记、项目目录和连接信息。不同 Agent 可并行执行，建议 Windows 和 Linux 合计同时活跃不超过 3 个。</p>
      <p>点击对应行的齿轮，在「执行、进度与审查」中设置该 Agent 的开关。修改已有配置前，先暂停该 Agent 接单并结束其会话。能查看 Issue 的人都能看到回帖。请核对仓库权限，避免上传敏感信息，切勿把 Token 或密码写进任务。</p>
    </details>
  </div><div class="guide-foot row"><button class="primary push" id="guideAdd">新增 Agent ${icon("arrow")}</button></div>`;
  content.append(guide);
  el("help").onclick = () => {
    guide.showModal();
    guide.querySelector(".guide-body")!.scrollTop = 0;
  };
  el("closeGuide").onclick = () => guide.close();
  el("guideAdd").onclick = () => {
    guide.close();
    void addAgent();
  };
  el("skill").onclick = async () => {
    const n = await req("skill");
    if (n) toast("已导出 " + n + " 个在线 Agent，请核对授权范围后再分享");
  };
  const busy = new Set<string>();
  async function action(id: string, op: string) {
    const key = id + op;
    if (busy.has(key)) return;
    busy.add(key);
    try {
      await req(op, id);
    } finally {
      busy.delete(key);
    }
  }
  el("targets").onclick = async (e) => {
    const button = (e.target as Element).closest<HTMLButtonElement>(
      "button[data-op]",
    );
    if (!button) return;
    button.disabled = true;
    try {
      await action(button.dataset.profile!, button.dataset.op!);
    } finally {
      button.disabled = false;
      await update();
    }
  };
  el("startAll").onclick = async () => {
    await Promise.all(
      last.profiles
        .filter((p: any) => !p.watch && !p.starting && !p.missing.length)
        .map((p: any) =>
          action(p.id, "start").catch((e) => toast(p.tag + " " + e.message)),
        ),
    );
    await update();
  };
  document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach(
    (b) =>
      (b.onclick = () => {
        document.querySelector(".tabs .sel")?.classList.remove("sel");
        b.classList.add("sel");
        filter = b.dataset.filter!;
        render(last);
      }),
  );
  el("rows").onclick = (e) => {
    const b = (e.target as Element).closest("button");
    if (b?.dataset.id) req("open", b.dataset.id);
  };
  function render(snapshot: any) {
    if (!snapshot) return;
    const d = {
      ...snapshot,
      project: snapshot.profiles.some((p: any) => p.project),
      watch: snapshot.profiles.some((p: any) => p.watch),
    };
    const count = d.profiles.filter((p: any) => p.canExport).length;
    el("exportCount").textContent = count + " 个可导出";
    (el("skill") as HTMLButtonElement).disabled = !count;
    el("total").textContent = String(d.profiles.length);
    const start = el("startAll") as HTMLButtonElement;
    start.hidden = d.profiles.length < 2;
    start.disabled = !d.profiles.some(
      (p: any) => !p.watch && !p.starting && !p.missing.length,
    );
    const targets = d.profiles
      .map((p: any) => {
        const id = esc(p.id),
          details =
            [p.repo, p.project].filter(Boolean).join(" · ") || "尚未配置项目";
        const state = p.watch ? (p.canExport ? "green" : "amber") : "";
        const missing = p.missing.length && !p.watch;
        return `<section class="panel source">
        <div class="slim"><div class="row target-title"><h2>${esc(p.tag || "未命名")}</h2>
        <b class="platform">${p.location ? "Linux" : "PC"}</b>
        <span class="location">${esc(p.location || "Windows 本机")}</span></div>
        <small class="cut" title="${esc(details)}">${esc(details)}</small>
        ${missing ? `<small class="warn">监听还缺少 ${esc(p.missing.join("、"))}</small>` : ""}</div>
        <div class="target-state"><span class="pill ${state}">${esc(p.message)}</span>
        <small>${p.onlineIssue ? "在线单 #" + p.onlineIssue : ""}${p.active ? " · 执行 #" + p.active : ""}</small></div>
        <div class="row actions"><button class="bare" data-profile="${id}" data-op="configure" aria-label="设置 ${esc(p.tag)}" title="设置">${icon("gear")}</button>
        <button class="bare" data-profile="${id}" data-op="new" title="${p.project ? "新建会话" : "请先在设置中配置项目目录"}" aria-label="新建会话 ${esc(p.tag)}" ${p.project ? "" : "disabled"}>${icon("terminal", 18)}</button>
        <button class="${!p.watch && !missing && !p.starting ? "primary" : ""}" data-profile="${id}" data-op="listen" ${missing || p.starting ? "disabled" : ""}>${p.watch ? "暂停接单" : "开始监听"}</button></div></section>`;
      })
      .join("");
    if (
      el("targets").dataset.rendered !== targets &&
      !el("targets").matches(":active")
    ) {
      el("targets").innerHTML = targets;
      el("targets").dataset.rendered = targets;
    }
    const sorted = d.agents.sort(
      (a: any, b: any) =>
        Number(b.phase === "running") - Number(a.phase === "running") ||
        b.created - a.created,
    );
    el("count").textContent =
      sorted.length +
      " 个活跃  ·  " +
      sorted.filter((a: any) => a.phase === "running").length +
      " 个运行中";
    const rows = sorted.filter(
      (a: any) =>
        filter === "all" ||
        (filter === "manual" ? a.manual : a.phase === "running"),
    );
    const html =
      rows
        .map((a: any) => {
          const secs = Math.floor((Date.now() - a.created) / 1000);
          const duration = [
            Math.floor(secs / 3600),
            Math.floor(secs / 60) % 60,
            secs % 60,
          ]
            .map((x) => ("0" + x).slice(-2))
            .join(":");
          return `<button data-id="${esc(a.id)}" class="item ${a.phase === "running" ? "busy" : ""}"><span class="row slim"><span class="sq">${icon(a.role === "review" ? "shield" : "terminal")}</span><span class="slim"><b class="cut" title="${esc(a.title)}">${esc(a.title)}</b><small>PID ${a.pid || "…"} · ${a.manual ? "人工控制" : a.role === "review" ? "只读" : "程序控制"}</small></span></span><span>${roleName(a.role)}</span><span>${badge(a)}</span><span class="cut" title="${esc(a.model)}">${esc(a.model || "—")}</span><time>${duration}</time>${icon("arrow")}</button>`;
        })
        .join("") ||
      `<div class="empty"><div class="sq">${icon("terminal", 23)}</div><h2>${filter === "all" ? "暂无活跃会话" : "没有符合条件的会话"}</h2><p>${!d.profiles.length ? "点击上方「新增 Agent」，选择 Windows 本机或 Linux 容器。" : !d.project ? "请在 Agent 对应行配置项目目录。" : d.watch ? "收到匹配的 Issue 后，执行与审查会话会在这里显示。" : "点击「开始监听」接收 GitHub 任务，或用齿轮旁的命令行图标新建会话。"}</p></div>`;
    if (el("rows").innerHTML !== html && !el("rows").matches(":active"))
      el("rows").innerHTML = html;
    el("events").innerHTML = events(d.logs) || "<small>暂无活动</small>";
  }
  let revision = 0;
  async function update() {
    const current = ++revision;
    const state = await req("list");
    if (current !== revision) return;
    last = state;
    render(last);
  }
  update();
  setInterval(update, 950);
}
async function preferences() {
  const data = await req("read");
  const adding = !data.id;
  const canCopy = adding && data.sources.length > 0;
  const guidance: Record<string, [string, string, string?]> = {
    tag: [
      "唯一标题标记",
      "在 GitHub Issue 标题中用这个标记指定接单的 Agent。每个 Agent 的标记要唯一，保留方括号，每个标题只放一个标记。",
      "填 [local-agent]，标题写「[local-agent] 运行测试」。",
    ],
    repo: [
      "派单仓库",
      "Agent 在这个 GitHub 仓库查找任务并回帖。填写“仓库所有者/仓库名”，省略网址和 /issues。项目代码可以放在另一个仓库。",
      "example-team/decode-experiments",
    ],
    authors: [
      "允许派单的 GitHub 用户名",
      "只接收这些账号创建的 Issue。GPT 代发时，填 GitHub 上显示的 Issue 作者登录名。省略 @，多个账号用逗号分隔。",
      "alice-dev, bob-lab",
    ],
    scope: [
      "项目授权范围",
      "用文字说明允许操作的项目、设备、输出目录和禁止事项。GPT 派单和 Agent 审查会参考这些约定。系统文件权限仍需单独设置。",
      "仅在 /workspace/project 用 NPU 3 运行 Decode 实验。结果写入 results/，禁止修改源码或上传原始日志。",
    ],
    project: [
      "项目目录（CodeAgent 启动目录）",
      "CodeAgent 从这里启动。Windows 选择本机目录，Linux 填容器内的绝对路径。",
      "Windows 用 D:\work\project，Linux 用 /workspace/project。",
    ],
    host: [
      "宿主机 IP",
      "填写 Windows 可以通过 SSH 连接的 Docker 宿主机地址，容器内部地址不适用。",
      "192.168.1.20",
    ],
    username: [
      "SSH 用户名",
      "填写宿主机的登录账号。该账号需要能直接运行 docker exec。",
      "lab-user",
    ],
    container: [
      "容器名称",
      "在宿主机运行 docker ps，填写目标容器的 NAMES 列。容器需已启动。",
      "decode-lab",
    ],
    poll: [
      "轮询间隔（秒）",
      "每隔多少秒检查 GitHub 上的新任务和更新。可填 5 到 300 的整数，间隔越短，请求越频繁。",
      "填 10 表示每 10 秒检查一次。",
    ],
    token: [
      "GitHub Token",
      "供监听账号读取任务、维护在线状态和回帖。使用对派单仓库有 Issues 读写权限的令牌。请勿把令牌写进 Issue 或授权范围。",
    ],
    review_timeout: [
      "审查超时（秒）",
      "每次独立审查最多等待的秒数，范围为 5 到 600。此项不限制实验运行时间。",
      "45",
    ],
    prompt_in: [
      "入站审查提示词",
      "任务执行前，告诉审查 Agent 哪些操作应当拒绝。留空保存可恢复默认规则。",
      "允许执行指定实验。拒绝修改项目源码或访问无关目录的任务。",
    ],
    prompt_out: [
      "出站审查提示词",
      "发布评论前，告诉审查 Agent 哪些内容需要遮盖或禁止发布。留空保存可恢复默认规则。",
      "保留性能指标，遮盖凭据，禁止发布原始日志。",
    ],
  };
  function field(id: string, control: string, wide = false) {
    const [title, hint, example] = guidance[id];
    return `<div class="help-field${wide ? " wide" : ""}">
      <div class="help-heading">
        <label for="${id}"${id === "token" ? ' id="tokenState"' : ""}>${esc(title)}</label>
        <button type="button" class="field-help" aria-label="${esc(title)}填写说明" aria-describedby="${id}-tip">?</button>
        <span id="${id}-tip" role="tooltip" hidden>${esc(hint)}${example ? `<strong>示例</strong>${esc(example)}` : ""}</span>
      </div>${control}
    </div>`;
  }
  const options = [
    ["browser", "自动打开执行窗口", "收到 Issue 任务后自动显示执行终端。"],
    [
      "show_thought",
      "Thought 摘录",
      "新任务自动展开 Ctrl+O，向 GitHub 进度评论发送最多 320 字符的可见 Thought，可能包含内部信息。",
    ],
    [
      "debug",
      "Debug 快照",
      "将当前终端可见文本附到 GitHub 进度和最终报告。即使关闭 Thought 摘录也可能包含对话、路径和敏感信息。",
    ],
    [
      "review_in",
      "入站审查",
      "执行前检查任务。关闭后，符合派单规则的任务将直接执行。",
    ],
    [
      "review_out",
      "出站审查",
      "发布前检查评论。关闭后只做本地脱敏，可能遗漏敏感信息。",
    ],
  ];
  content.innerHTML = `<div class="settings"><div class="row"><h1 class="cut">${adding ? "新增 Agent" : "设置 · " + esc(data.tag || data.remote?.container || "Windows 本机")}</h1><button type="button" id="import" class="push">导入旧配置</button></div>
 <form id="prefs">
 ${
   canCopy
     ? `<section class="panel fields">
   <label class="wide">从已有 Agent 复制配置<select id="source"><option value="">不复制，使用默认配置</option>${data.sources.map((p: any) => `<option value="${esc(p.id)}">${esc([p.tag || "未命名", p.environment, p.repo].filter(Boolean).join(" · "))}</option>`).join("")}</select></label>
   <label class="wide check" id="reuseBox" hidden><input id="reuse" type="checkbox">复用来源 Agent 的 GitHub Token</label>
   <small class="wide" id="sourceHint" role="status">可带入 GitHub、轮询、审查和会话偏好。标记、项目目录及 SSH 连接需单独填写。</small>
 </section>`
     : ""
 }
 <section class="panel fields"><div class="wide row"><h2>运行环境与项目</h2><button type="button" id="remove" class="push danger" ${adding ? "hidden" : ""}>删除配置</button></div>
 <label>运行环境<select id="kind"><option value="local">Windows 本机</option><option value="remote">Linux 容器 · SSH</option></select></label>
 ${field("tag", '<input id="tag" placeholder="[local-agent]">')}
 <div id="connection" class="wide fields">
 ${field("host", '<input id="host" placeholder="192.168.1.20">')}
 <label>SSH 端口<input id="port" type="number" min="1" max="65535"></label>
 ${field("username", '<input id="username" autocomplete="off">')}
 <label>SSH 密码<input id="password" type="password" autocomplete="new-password"></label>
 ${field("container", '<input id="container" placeholder="my-container">')}
 <button type="button" id="test">测试连接</button>
 <small class="wide wrap" id="testStatus"></small>
 <small class="wide warn">仅配置可信项目。Linux 启动时会自动确认匹配的目录信任提示，项目中的 .cac 配置和 .mcp.json 的 headersHelper 命令可能自动执行。</small>
 </div>
 ${field("project", '<span class="row"><input id="project" placeholder="选择 CodeAgent 工作目录"><button type="button" data-pick="project">浏览…</button></span>', true)}
 <div class="wide row" id="localVersion"><small id="version" role="status">正在检测 CodeAgent…</small><button type="button" id="retry" style="display:none">重新检测</button></div>
 ${field("review_timeout", '<input type="number" min="5" max="600" id="review_timeout" required>')}</section>
 <section class="panel fields"><h2 class="wide">GitHub Issue 监听</h2>
 ${field("repo", '<input id="repo" placeholder="owner/repository">')}
 ${field("authors", '<input id="authors" placeholder="多个用户名用逗号分隔">', true)}
 ${field("scope", '<textarea rows="2" id="scope" placeholder="允许处理的代码、文档和实验范围"></textarea>', true)}
 ${field("poll", '<input type="number" min="5" max="300" id="poll" required>')}<label class="check"><input type="checkbox" id="auto">应用启动时自动监听</label>
 ${field("token", '<input id="token" type="password" autocomplete="new-password" placeholder="仅监听 GitHub 时需要 Issues 读写权限">', true)}
 <label class="check wide" id="clearbox"><input type="checkbox" id="clear">清除已保存的 Token</label></section>
 <details class="panel common">
   <summary>执行、进度与审查 <span>仅对当前 Agent 生效</span></summary>
   ${options.map(([key, label, hint]) => `<label class="check"><input type="checkbox" id="${key}"><span><b>${label}</b><small>${hint}</small></span></label>`).join("")}
 </details>
 <section class="panel fields"><h2 class="wide">独立审查</h2>
 <small class="wide">修改判定规则即可。程序会自动附加项目范围、待审内容和回复格式。留空保存会恢复默认规则。</small>
 <b>入站审查规则</b>
 <button class="push" type="button" id="reset_in">恢复入站默认</button>
 ${field("prompt_in", '<textarea id="prompt_in" rows="4" maxlength="2000"></textarea>', true)}
 <b>出站审查规则</b>
 <button class="push" type="button" id="reset_out">恢复出站默认</button>
 ${field("prompt_out", '<textarea id="prompt_out" rows="5" maxlength="2000"></textarea>', true)}
 <small class="wide">每条提示词最多 2000 字符。</small></section>
 <div class="actionbar row"><span class="sub" id="ready" role="status"></span><button type="button" class="push" id="cancel">取消</button><button class="primary" id="save">${adding ? "创建 Agent" : "保存设置"}</button></div></form></div>`;
  let activeTip: HTMLElement | undefined;
  const closeTip = () => {
    if (activeTip) activeTip.hidden = true;
    activeTip = undefined;
  };
  window.onscroll = window.onresize = closeTip;
  for (const button of content.querySelectorAll<HTMLButtonElement>(
    ".field-help",
  )) {
    const tip = el(button.getAttribute("aria-describedby")!);
    const id = tip.id.slice(0, -4);
    el(id).setAttribute("aria-describedby", tip.id);
    const hide = () => {
      tip.hidden = true;
    };
    const show = () => {
      closeTip();
      activeTip = tip;
      tip.hidden = false;
      const rect = button.getBoundingClientRect();
      const left = Math.min(rect.left, innerWidth - tip.offsetWidth - 12);
      const top =
        rect.bottom + 6 + tip.offsetHeight <= innerHeight - 12
          ? rect.bottom + 6
          : rect.top - tip.offsetHeight - 6;
      tip.style.left = Math.max(12, left) + "px";
      tip.style.top = Math.max(12, top) + "px";
    };
    button.onmouseenter = button.onfocus = show;
    button.onmouseleave = button.onblur = hide;
    button.onkeydown = (event) => {
      if (event.key === "Escape") hide();
    };
  }
  const fields =
    "repo tag project authors scope poll review_timeout auto prompt_in prompt_out"
      .split(" ")
      .concat(options.map(([key]) => key));
  const input = (k: string) => el(k) as HTMLInputElement;
  function fill(c: any) {
    for (const k of fields) {
      if (!Object.hasOwn(c, k)) continue;
      const f = input(k);
      if (f.type === "checkbox") f.checked = !!c[k];
      else f.value = k === "authors" ? c[k].join(", ") : c[k];
    }
  }
  async function showVersion(retry = false) {
    el("retry").style.display = "none";
    el("version").textContent = "正在检测 CodeAgent…";
    const result = await req("version", retry);
    el("version").textContent =
      result.error || "CodeAgent " + result.version + " · 执行和审查共用此版本";
    el("retry").style.display = result.error ? "" : "none";
  }
  el("retry").onclick = () => void showVersion(true);
  fill(data);
  const useRemote = () => input("kind").value === "remote";
  input("kind").value = data.remote ? "remote" : "local";
  const names = ["host", "port", "username", "container"];
  for (const k of names)
    input(k).value = data.remote?.[k] ?? (k === "port" ? 22 : "");
  let fingerprint = data.remote?.fingerprint || "";
  el("remove").onclick = async () => {
    if (
      confirm("删除此 Agent 的注册配置与已保存的凭据？不会删除容器或项目文件。")
    ) {
      await req("remove");
    }
  };
  if (data.hasPassword) input("password").placeholder = "已加密保存，留空保留";
  function target() {
    return {
      host: input("host").value.trim(),
      port: Number(input("port").value),
      username: input("username").value.trim(),
      container: input("container").value.trim(),
      fingerprint,
    };
  }
  function mode() {
    const remote = useRemote();
    el("connection").style.display = remote ? "grid" : "none";
    el("localVersion").style.display = remote ? "none" : "";
    (document.querySelector("[data-pick]") as HTMLElement).style.display =
      remote ? "none" : "";
    input("project").placeholder = remote
      ? "/workspace/project"
      : "选择 CodeAgent 工作目录";
    for (const k of [...names, "password"]) input(k).disabled = !remote;
    if (!remote) void showVersion();
  }
  input("kind").onchange = mode;
  mode();
  const status = el("testStatus");
  status.textContent = fingerprint
    ? "已固定指纹 " + fingerprint
    : "请核对主机指纹后测试容器中的 CodeAgent";
  let edits = 0;
  el("test").onclick = async () => {
    input("test").disabled = true;
    const version = edits;
    status.textContent = "正在连接容器…";
    try {
      const r = await req("test", {
        id: data.id,
        remote: target(),
        project: input("project").value,
        password: input("password").value,
      });
      if (edits !== version) return;
      fingerprint = r.fingerprint;
      status.textContent =
        "连接成功 · CodeAgent " + r.version + " · " + fingerprint;
    } catch (e) {
      status.textContent = (e as Error).message.replace(
        /^Error invoking remote method.*?Error: /,
        "",
      );
    } finally {
      input("test").disabled = false;
    }
  };
  el("prefs").addEventListener("input", (e) => {
    const id = (e.target as HTMLElement).id;
    if ([...names, "password", "project"].includes(id)) {
      edits++;
      if (["host", "port"].includes(id)) fingerprint = "";
      status.textContent = "配置已变更，请重新测试连接";
    }
  });
  for (const side of ["in", "out"]) {
    const key = "prompt_" + side;
    el("reset_" + side).onclick = () => {
      templateEdited = true;
      input(key).value = data.rules[key];
      input(key).focus();
    };
  }
  if (data.hasToken) input("token").placeholder = "已加密保存，留空保留原值";
  else el("clearbox").style.display = "none";
  let sourceId = "";
  let templateEdited = false;
  const tokenPlaceholder = input("token").placeholder;
  function reuseToken() {
    return !!sourceId && input("reuse").checked && !input("token").value.trim();
  }
  if (canCopy) {
    const source = input("source");
    source.onchange = async () => {
      const id = source.value;
      if (
        (templateEdited || input("token").value) &&
        !confirm(
          "切换来源会替换已填写的 GitHub、审查和会话偏好，并清空手填 Token。保留当前标记、项目目录和连接信息。继续吗？",
        )
      ) {
        source.value = sourceId;
        return;
      }
      const form = el("prefs");
      form.inert = true;
      try {
        const template = await req("template", id);
        fill(template);
        sourceId = id;
        templateEdited = false;
        input("token").value = "";
        input("reuse").checked = !!template.hasToken;
        el("reuseBox").hidden = !template.hasToken;
        el("sourceHint").textContent = id
          ? "已带入 GitHub、轮询、审查和会话偏好。请核对授权范围，填写新标记和项目目录。" +
            (template.hasToken
              ? "创建后两份配置独立保存。"
              : "来源未保存 Token，请按需填写。")
          : "已恢复默认配置。保留当前标记、项目目录和连接信息。";
        refresh();
      } catch (e) {
        source.value = sourceId;
        toast((e as Error).message);
      } finally {
        form.inert = false;
      }
    };
  }
  function refresh() {
    const typed = !!input("token").value.trim();
    const clear = input("clear").checked;
    const reuse = reuseToken();
    if (canCopy) {
      input("reuse").disabled = typed;
      input("token").placeholder = reuse
        ? "留空复用来源 Token，填写新值则替换"
        : tokenPlaceholder;
    }
    const hasToken = typed || reuse || (data.hasToken && !clear);
    el("tokenState").textContent =
      "GitHub Token · " +
      (typed
        ? "待保存"
        : reuse
          ? "将复用来源 Token"
          : clear
            ? "保存时清除"
            : data.hasToken
              ? "已加密保存"
              : "未设置");
    const missing = Object.keys(data.requiredForWatch).filter((k) => {
      const f = input(k);
      const empty =
        k === "token"
          ? !hasToken
          : k === "authors"
            ? !/[^,，\s]/.test(f.value)
            : !f.value.trim();
      f.classList.toggle("needed", empty);
      return empty;
    });
    el("ready").textContent =
      typed && clear
        ? "更新 Token 前请取消清除选项"
        : missing.length
          ? "监听还缺少 " +
            missing.map((k) => data.requiredForWatch[k]).join("、")
          : "监听配置已填齐，保存后生效";
  }
  refresh();
  el("prefs").oninput = (event) => {
    const key = (event.target as HTMLElement).id;
    if (
      fields.includes(key) &&
      !["tag", "project", "auto", "debug"].includes(key)
    )
      templateEdited = true;
    refresh();
  };
  el("cancel").onclick = () => window.close();
  el("import").onclick = async () => {
    const c = await req("import");
    if (c) {
      if (canCopy) {
        sourceId = "";
        input("source").value = "";
        input("reuse").checked = false;
        el("reuseBox").hidden = true;
        el("sourceHint").textContent =
          "已导入旧配置，未复用其他 Agent 的 Token。";
        templateEdited = true;
      }
      fill(c);
      refresh();
      toast("已填入配置，请核对后保存");
    }
  };
  document.querySelectorAll<HTMLButtonElement>("[data-pick]").forEach(
    (b) =>
      (b.onclick = async () => {
        const k = b.dataset.pick!,
          v = await req("browse", k);
        if (v) input(k).value = v;
        refresh();
      }),
  );
  el("prefs").onsubmit = async (e) => {
    e.preventDefault();
    const c: any = {};
    for (const k of fields.concat("token", "clear")) {
      const f = input(k);
      c[k] =
        f.type === "checkbox"
          ? f.checked
          : f.type === "number"
            ? Number(f.value)
            : k === "authors"
              ? f.value.split(/[,，\s]+/).filter(Boolean)
              : f.value;
    }
    if (input("save").disabled) return;
    input("save").disabled = true;
    try {
      await req("save", {
        ...c,
        copyTokenFrom: reuseToken() ? sourceId : undefined,
        id: data.id,
        remote: useRemote() ? target() : undefined,
        password: useRemote() ? input("password").value : "",
      });
    } finally {
      input("save").disabled = false;
    }
  };
}
async function terminalWindow() {
  content.innerHTML = `<header><span class="mark">${icon("terminal", 22)}</span><div class="slim"><h2 class="cut" id="title"></h2><small id="pid"></small></div><div class="push" id="phase"></div><label class="check sub"><input type="checkbox" id="history">含回滚历史</label><button id="export">${icon("download")} 导出文本</button></header>
 <div class="termgrid"><section class="panel terminal"><div class="row darkbar"><span id="model"></span><span class="push" id="dims"></span></div><div id="screen"></div><form class="row compose"><input id="prompt" placeholder="请输入单行指令"><button class="primary" id="send">发送 ↵</button></form><div class="sub note" id="hint"></div></section>
 <aside class="panel"><div class="block"><h2>会话控制</h2><p id="mode"></p><button id="toggle" class="primary"></button><button id="esc">发送 Esc</button><button class="danger" id="end">结束会话</button></div>
 <div class="block"><h2>会话信息</h2><p class="wrap" id="metrics"></p><small>工作目录</small><p id="cwd"></p></div><div class="block"><h2>状态变化</h2><p id="changes" class="wrap"></p></div></aside></div>`;
  const term = new Terminal({
    fontFamily: 'Consolas, "Liberation Mono", monospace',
    fontSize: 14,
    cols: 142,
    rows: 42,
    lineHeight: 1.32,
    scrollback: 5000,
    cursorBlink: true,
    disableStdin: true,
    theme: {
      background: "#101827",
      foreground: "#dfebfc",
      green: "#60ddb2",
      cyan: "#76cdff",
    },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(el("screen"));
  let state: any;
  const input = (op: string, other = {}) => req("input", { op, ...other });
  const key = (text: string) => input("key", { text });
  const prompt = el("prompt") as HTMLInputElement;
  function render(s: any) {
    state = s;
    el("title").textContent = s.title;
    el("pid").textContent = roleName(s.role) + "  ·  PID " + s.pid;
    el("model").textContent = s.model || "CodeAgent";
    el("phase").innerHTML = badge(s);
    const write = s.manual && !s.closed,
      review = s.role === "review";
    el("mode").textContent = s.closed
      ? "已断开"
      : review
        ? "审查会话只读"
        : write
          ? "人工控制"
          : "程序控制";
    el("toggle").textContent = write ? "交还程序" : "人工接管";
    (el("toggle") as HTMLButtonElement).disabled = review || s.closed;
    el("end").style.display = s.closed ? "none" : "flex";
    el("end").textContent =
      s.role === "manual" ? "结束会话" : "人工停止任务 #" + s.issue;
    for (const id of ["send", "esc", "prompt"])
      (el(id) as HTMLButtonElement).disabled = !write;
    term.options.disableStdin = !write;
    el("hint").textContent = s.closed
      ? "终端已结束，仍可导出画面。"
      : review
        ? "独立审查中，关闭窗口不会中断审查。"
        : write
          ? "支持直接在终端输入。运行中按 Enter 可能将指令排队。"
          : "接管后可输入。关闭窗口会保留会话。";
    el("metrics").textContent =
      [
        s.detail,
        s.context && "上下文  " + s.context,
        s.runtime && "运行  " + s.runtime,
        s.credit && "Credit  " + s.credit,
        s.tools?.join(" · "),
      ]
        .filter(Boolean)
        .join("\n") || "暂无统计";
    el("cwd").textContent = s.cwd;
    el("changes").textContent = s.changes.join("\n");
  }
  let buffering = true;
  const early: any[] = [];
  function receive(m: any) {
    if (m.data) term.write(m.data);
    if (m.status) render(m.status);
    if (m.error) toast(m.error);
    if (m.exit) render({ ...state, closed: true });
  }
  desk.frames((m) => (buffering ? early.push(m) : receive(m)));
  const initial = await req("snapshot");
  term.resize(initial.status.cols, initial.status.rows);
  receive(initial);
  buffering = false;
  for (const m of early) if (!m.data) receive(m);
  term.onData((text: string) => {
    if (state.manual && !state.closed) key(text);
  });
  function fitTerm() {
    if (state.role !== "manual") {
      term.resize(state.cols, state.rows);
      term.options.fontSize = Math.max(
        8,
        Math.min(
          14,
          Math.floor(el("screen").clientWidth / (state.cols * 0.64)),
          Math.floor(el("screen").clientHeight / (state.rows * 1.5)),
        ),
      );
    } else {
      fit.fit();
      if (!state.closed) input("resize", { cols: term.cols, rows: term.rows });
    }
    el("dims").textContent = term.cols + " × " + term.rows;
  }
  new ResizeObserver(fitTerm).observe(el("screen"));
  fitTerm();
  el("toggle").onclick = () => input("mode", { manual: !state.manual });
  el("esc").onclick = () => key("\x1b");
  el("end").onclick = async () => {
    const message =
      state.role === "manual"
        ? "确定结束此手动会话？"
        : "人工停止任务 #" +
          state.issue +
          "？将退出该任务的执行和审查会话，向 GitHub 回帖「人工停止」并关闭该 Issue。已执行的操作不会撤销。";
    if (!confirm(message)) return;
    const button = el("end") as HTMLButtonElement;
    button.disabled = true;
    try {
      await req("stop");
    } catch (e) {
      button.disabled = false;
      throw e;
    }
  };
  el("export").onclick = async () => {
    const b = term.buffer.active,
      rows = [
        new Date().toISOString(),
        term.cols + " × " + term.rows,
        "光标 " + (b.cursorY + 1) + " 行 " + (b.cursorX + 1) + " 列",
        "===== 当前可见屏幕 =====",
      ];
    for (let i = 0; i < term.rows; i++)
      rows.push(b.getLine(b.viewportY + i)?.translateToString(true) || "");
    const colors = new Map<string, number>();
    const bg = (c: any) => c.getBgColorMode() + "-" + c.getBgColor();
    for (let i = 0; i < term.rows; i++)
      for (let j = 0; j < term.cols; j++) {
        const cell = b.getLine(b.viewportY + i)?.getCell(j);
        if (cell) colors.set(bg(cell), (colors.get(bg(cell)) || 0) + 1);
      }
    const base = [...colors].sort((a, b) => b[1] - a[1])[0]?.[0];
    const marks: string[] = [];
    for (let i = 0; i < term.rows; i++) {
      let from = -1;
      for (let j = 0; j <= term.cols; j++) {
        const cell =
          j < term.cols ? b.getLine(b.viewportY + i)?.getCell(j) : null;
        const on = cell && (cell.isInverse() || bg(cell) !== base);
        if (on && from < 0) from = j;
        if (!on && from >= 0) {
          marks.push(
            "第 " + (i + 1) + " 行，第 " + (from + 1) + "–" + j + " 列",
          );
          from = -1;
        }
      }
    }
    if (marks.length) rows.push("===== 反色或背景高亮 =====", ...marks);
    if ((el("history") as HTMLInputElement).checked) {
      const normal = term.buffer.normal;
      rows.push("===== 回滚历史 =====");
      for (let i = 0; i < normal.length; i++)
        rows.push(normal.getLine(i)?.translateToString(true) || "");
    }
    if (await req("export", rows.join("\r\n")))
      toast("已导出，请核对敏感信息后再分享");
  };
  document.querySelector("form")!.onsubmit = async (e) => {
    e.preventDefault();
    if (prompt.value.trim()) {
      await input("prompt", { text: prompt.value });
      prompt.value = "";
    }
  };
}
if (route.startsWith("settings:")) void preferences();
else if (route === "home") home();
else terminalWindow();
