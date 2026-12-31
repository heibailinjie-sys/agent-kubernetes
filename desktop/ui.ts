declare const desk: {
  sessionReady: (ok: boolean) => void;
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
// Earlier archives used both the profile tag and the routed Issue title.
function sessionTitle(title: string) {
  return title.replace(/^(\[[\w.-]+\])(\s+#\d+\s*·\s*)\1\s*/, "$1$2");
}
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
    esc(
      a.closed
        ? a.confirmed === false || !a.ended
          ? "退出未确认"
          : "已退出"
        : a.label,
    ) +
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
 <input class="push" id="historySearch" placeholder="搜索会话、Issue 或目录" aria-label="搜索会话"><div class="tabs"><button data-filter="all" class="sel">全部</button><button data-filter="running">运行中</button><button data-filter="history">历史会话</button></div></div>
 <section class="panel sessions"><div class="cols"><span>会话名称</span><span>类型</span><span>状态</span><span class="session-model">模型</span><span>时长</span><span></span></div><div id="rows"></div><nav class="row" id="pager" aria-label="会话分页" hidden><button id="prevPage">上一页</button><span id="pageInfo" aria-live="polite"></span><button id="nextPage">下一页</button></nav></section>
 <section class="panel events"><h2 class="row">${icon("time")}活动记录</h2><div id="events"></div></section></div>`;
  let records: any[] = [],
    seenRevision = -1;
  const pages = new Map<string, number>(),
    pageSize = 10;
  for (const [id, delta] of [
    ["prevPage", -1],
    ["nextPage", 1],
  ] as const)
    el(id).onclick = () => {
      pages.set(filter, (pages.get(filter) ?? 1) + delta);
      render(last);
      el("historySearch")
        .closest(".sectionTitle")
        ?.scrollIntoView({ block: "nearest" });
    };
  el("historySearch").oninput = () => {
    pages.clear();
    if (last) render(last);
  };
  let filter = "all",
    last: any;
  const addAgent = () => req("add");
  el("add").onclick = addAgent;
  const guide = document.createElement("dialog");
  guide.id = "guide";
  guide.setAttribute("aria-labelledby", "guideTitle");
  guide.innerHTML = `<div class="row guide-head"><h1 id="guideTitle">使用说明</h1><button class="bare push" id="closeGuide" aria-label="关闭使用说明" autofocus>关闭 ✕</button></div>
  <div class="guide-body" tabindex="0" role="region" aria-label="操作步骤">
    <p>让 GPT 在 GitHub 上创建 Issue（任务单），桌面程序自动接单，在指定的电脑或容器里启动 CodeAgent，再把结果回复到原 Issue。</p>
    <div class="guide-flow">
      <div><b>GPT</b><span>派发任务，验收结果</span></div><span>↔</span>
      <div><b>GitHub Issue</b><span>保存任务和回帖</span></div><span>↔</span>
      <div><b>桌面程序与 Agent</b><span>接单、执行、回报</span></div>
    </div>
    <h2>七步跑通第一次派单</h2>
    <ol>
      <li><b>安装 CodeAgent 并完成登录</b>
        在实际执行任务的 Windows 本机或 Linux 容器中，用执行任务的账号运行 <code>codeagent</code>。按提示登录，发送一句“请回复 OK”，确认收到回复。只用容器时，Windows 无需安装 CodeAgent。</li>
      <li><b>准备存放 Issue 的 GitHub 仓库</b>
        打开或新建一个已启用 Issues 的仓库，确认可以创建 Issue。比如仓库地址是 <code>https://github.com/team/project</code>，派单仓库就填 <code>team/project</code>。项目源码可以放在别处。</li>
      <li><b>申请对该仓库有效的个人访问令牌（Token）</b>
        在 GitHub 个人设置的 Developer settings 中创建细粒度个人访问令牌。选择仓库所属账号或组织，在 Repository access 中选中派单仓库，将 Issues 权限设为 Read and write。若需组织审批，等批准后再使用。
        <span class="guide-note">Token 只填在桌面程序里。不要发给 GPT，也不要写进 Issue。</span></li>
      <li><b>新增 Agent 并完成配置</b>
        点击主界面「新增 Agent」，选择运行环境和项目目录。Linux 容器还需填写 SSH 信息和容器名，核对主机指纹并测试连接。只选可信目录，程序可能自动确认项目的信任提示。
        <p>填写唯一标记（如 <code>[local-agent]</code>）、派单仓库、允许派单的 GitHub 用户名（GPT 创建 Issue 时使用的账号）、项目授权范围和 Token。首次测试可授权“只读项目根目录的 README.md，禁止修改文件”。点击「创建 Agent」。</p></li>
      <li><b>开启监听，等到显示“已连接”</b>
        点击该 Agent 右侧的「开始监听」，保持桌面程序运行。系统自动创建的在线状态单用于更新心跳，请保留它。测试任务要在连接成功后另开一张 Issue。</li>
      <li><b>导出 Skill，把全文复制到 GPT 会话</b>
        点击顶部「导出 Skill」并保存。用记事本打开导出的内容，核对仓库和授权范围后，按 <kbd>Ctrl+A</kbd> 全选、<kbd>Ctrl+C</kbd> 复制。在已连接 GitHub 且有权创建 Issue 的 GPT 会话中按 <kbd>Ctrl+V</kbd> 粘贴并发送。无需上传文件。</li>
      <li><b>让 GPT 下发测试任务</b>
        在同一会话中发送下面的指令。先确认方括号内的标记与目标 Agent 一致。
        <blockquote id="testPrompt">请按上面的派单规则，给 <span id="exampleTag">[local-agent]</span> 新建一张 GitHub Issue，执行只读测试。只读取项目根目录 README.md 的第一行标题，文件不存在就说明原因，不修改任何文件。请发我 Issue 链接，跟进到 Agent 回帖并核对结果。</blockquote>
        <button type="button" id="copyTest">复制测试指令</button> <span class="sub" role="status" id="copyResult"></span></li>
    </ol>
    <p class="guide-success"><b>如何确认跑通了？</b>打开 GPT 返回的 Issue 链接，确认标题带有目标标记，并看到 Agent 在同一张 Issue 下回复文件标题或说明文件不存在。</p>
    <details><summary>如何暂停、继续或回看会话？</summary>
      <p>打开运行中的会话，点「暂停」，等状态变成「已暂停」后点「继续执行」。暂停保留进程，终止才会退出。暂停不会撤销已执行的命令，也不保证外部服务停止。</p>
      <p>会话结束后仍在「全部」中，切到「历史会话」可单独筛选。点开记录只读查看输出，点击「人工续做」才会按原配置启动 CodeAgent。</p>
    </details>
    <details><summary>只想手动使用 CodeAgent？</summary>
      <p>完成登录后，新增 Agent 并配置运行环境和项目目录。保存后点击齿轮旁的命令行图标即可启动手动会话，无需配置 GitHub 或开启监听。</p>
    </details>
    <details><summary>没有接到任务时，先检查什么？</summary>
     <p>保持桌面程序运行，查看「活动记录」。确认任务是在首次连接成功后新建的，仓库、创建者和唯一标记匹配。标题示例为「[local-agent] 读取 README 标题」，正文按粘贴给 GPT 的派单模板填写。如果 GPT 无法建单，请检查 GPT 的 GitHub 连接和仓库权限。每个 Agent 依次处理任务，已连接时也可能正在忙。</p>
    </details>
    <details><summary>如何增加 Agent，控制哪些信息会上传？</summary>
      <p>在主界面点「新增 Agent」，可从已有 Agent 复制 GitHub 和审查等配置。来源已保存 Token 时默认勾选复用，也可取消或输入新 Token。为新 Agent 单独填写唯一标记、项目目录和连接信息。不同 Agent 可并行执行，建议 Windows 和 Linux 合计同时活跃不超过 3 个。</p>
      <p>点击对应行的齿轮，在「执行、进度与审查」中设置该 Agent 的开关。修改已有配置前，先暂停该 Agent 接单并结束其会话。能查看 Issue 的人都能看到回帖。请核对仓库权限，避免上传敏感信息，切勿把 Token 或密码写进任务。</p>
    </details>
  </div><div class="guide-foot row"><button class="primary push" id="guideAdd">新增 Agent ${icon("arrow")}</button></div>`;
  content.append(guide);
  el("copyTest").onclick = async () => {
    const prompt = el("testPrompt");
    try {
      await navigator.clipboard.writeText(prompt.innerText);
      el("copyResult").textContent = "已复制，请粘贴到同一 GPT 会话";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(prompt);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      el("copyResult").textContent = "请按 Ctrl+C 复制选中的指令";
    }
  };
  el("help").onclick = () => {
    const online = last?.profiles.filter((p: any) => p.canExport) ?? [];
    el("exampleTag").textContent =
      online.length === 1 ? online[0].tag : "[local-agent]";
    el("copyResult").textContent = "";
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
    if (n)
      toast(
        "已导出 " +
          n +
          " 个在线 Agent。请打开导出内容，核对后复制全文到 GPT 会话",
      );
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
    if (b?.dataset.op === "openReviews")
      return void req("openReviews", b.dataset.group);
    if (b?.dataset.pending) return toast(b.dataset.pending);
    if (b?.dataset.id)
      req(b.dataset.past ? "readHistory" : "open", b.dataset.id);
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
    const reviewButtons = (profile: string, issue: number) =>
      (d.reviews ?? [])
        .filter((r: any) => r.profile === profile && issue === r.issue)
        .map(
          (r: any) =>
            `<button class="review-link" data-op="openReviews" data-group="${esc(r.key)}" title="打开该组全部审查终端（调试）">${esc(r.queued === r.count && r.queued ? r.label.replace(/中$/, "排队中") : r.label)}${r.queued && r.queued < r.count ? "（排队 " + r.queued + "）" : ""}${r.count > 1 ? " ×" + r.count : ""}</button>`,
        )
        .join("");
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
        <small>${p.onlineIssue ? "在线单 #" + p.onlineIssue : ""}${p.active ? " · 任务 #" + p.active : ""}</small></div>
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
    const query = (el("historySearch") as HTMLInputElement).value
      .trim()
      .toLowerCase();
    // Keep one row per Issue during retries and when reviewing a saved
    // result after restart. A live worker always takes precedence.
    const active = d.agents.slice();
    for (const p of d.profiles) {
      const pending = p.pendingIssue;
      const checks = (d.reviews ?? []).filter((r: any) => r.profile === p.id);
      for (const check of pending ? [pending, ...checks] : checks) {
        if (
          active.some(
            (a: any) =>
              a.role === "worker" &&
              a.profile === p.id &&
              a.issue === check.issue,
          )
        )
          continue;
        const starting = check === pending && !check.checking;
        const outbound = check.label === "出站审查中";
        active.push({
          issue: check.issue,
          created: check.created,
          placeholder: true,
          profile: p.id,
          role: "worker",
          repo: p.repo,
          cwd: p.project,
          title: `#${check.issue} · ${check.title || p.tag}`,
          phase: "pending",
          label: starting ? "启动中" : check.label || "入站审查中",
          subtitle: starting
            ? "正在启动执行会话"
            : outbound
              ? "等待回帖"
              : "待审查",
          hint: starting
            ? "执行会话正在启动，请稍候。"
            : outbound
              ? "出站审查中，当前没有可进入的执行会话。"
              : "待审查，入站审查通过后可进入执行会话。",
        });
      }
    }
    const inProgress = (a: any) =>
      a.placeholder ||
      a.phase === "running" ||
      (a.role === "worker" &&
        d.reviews?.some(
          (r: any) => r.profile === a.profile && r.issue === a.issue,
        ));
    active.sort(
      (a: any, b: any) =>
        Number(!!inProgress(b)) - Number(!!inProgress(a)) ||
        b.created - a.created,
    );
    const past = records
      .filter((h) => !active.some((a: any) => a.id === h.id))
      .map((h) => ({ ...h, closed: true }));
    el("count").textContent =
      active.length + " 个活跃 · " + past.length + " 个历史";
    const rows = (
      filter === "history"
        ? past
        : filter === "running"
          ? active.filter(inProgress)
          : [...active, ...past]
    ).filter((a: any) =>
      [a.title, sessionTitle(a.title), a.cwd, a.repo, a.session]
        .join(" ")
        .toLowerCase()
        .includes(query),
    );
    const total = Math.max(1, Math.ceil(rows.length / pageSize));
    const page = Math.max(1, Math.min(total, pages.get(filter) ?? 1));
    pages.set(filter, page);
    el("pager").hidden = total === 1;
    el("pageInfo").textContent =
      `第 ${page} / ${total} 页 · 共 ${rows.length} 条`;
    (el("prevPage") as HTMLButtonElement).disabled = page === 1;
    (el("nextPage") as HTMLButtonElement).disabled = page === total;
    const visible = rows.slice((page - 1) * pageSize, page * pageSize);
    el("rows").parentElement!.classList.toggle(
      "no-model",
      !visible.some((a: any) => a.model),
    );
    const html =
      visible
        .map((a: any) => {
          const name = sessionTitle(a.title);
          const secs = Math.floor(((a.ended ?? Date.now()) - a.created) / 1000);
          const duration = [
            Math.floor(secs / 3600),
            Math.floor(secs / 60) % 60,
            secs % 60,
          ]
            .map((x) => ("0" + x).slice(-2))
            .join(":");
          const reviews =
            !a.closed && a.role === "worker"
              ? reviewButtons(a.profile, a.issue)
              : "";
          const action = a.placeholder
            ? `data-pending="${esc(a.hint)}"`
            : `data-past="${a.closed ? "yes" : ""}" data-id="${esc(a.id)}"`;
          const subtitle = a.placeholder
            ? a.subtitle
            : a.closed
              ? new Date(a.created).toLocaleString() + " · 历史会话"
              : "PID " + a.pid + " · " + (a.manual ? "人工控制" : "程序控制");
          return `<div class="item ${a.phase === "running" ? "busy" : ""}">
            <button ${action} class="row slim session-link"><span class="sq">${icon("terminal")}</span>
            <span class="slim"><b class="session-name" title="${esc(name)}">${esc(name)}</b><small>${esc(subtitle)}${a.model ? `<span class="inline-model"> · ${esc(a.model)}</span>` : ""}</small></span></button>
            <span>${roleName(a.role)}</span><span>${a.placeholder && reviews ? "" : badge(a)}${reviews}</span>
            <span class="session-model" title="${esc(a.model)}">${esc(a.model || "—")}</span><time>${a.closed && !a.ended ? "—" : duration}</time>${a.placeholder ? "" : icon("arrow")}</div>`;
        })
        .join("") ||
      `<div class="empty"><div class="sq">${icon("terminal", 23)}</div><h2>${filter === "history" ? "暂无匹配的历史会话" : "没有符合条件的会话"}</h2><p>${!d.profiles.length ? "点击上方「新增 Agent」，选择 Windows 本机或 Linux 容器。" : !d.project ? "请在 Agent 对应行配置项目目录。" : d.watch ? "收到匹配的 Issue 后，执行会话会在这里显示。" : "点击「开始监听」接收 GitHub 任务，或用齿轮旁的命令行图标新建会话。"}</p></div>`;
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
    if (
      state.historyRevision !== undefined &&
      seenRevision !== state.historyRevision
    ) {
      seenRevision = state.historyRevision;
      records = await req("history");
      if (current === revision) render(last);
    }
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
    progress_interval: [
      "进度上报间隔（秒）",
      "每隔多少秒将运行进度回帖到任务 Issue。可填 10–3600 秒，默认 60 秒。不影响接单轮询、心跳或最终回帖。频繁上报会增加 GitHub 请求和出站审查次数。",
      "填 30 表示每 30 秒上报一次。",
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
      "按顺序回传可见 Thought 和工具摘要。历史每条一行，最新一条保留终端可见全文，可能包含内部信息。关闭后只报告状态和工具摘要。",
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
 <small class="wide wrap" id="testStatus" role="status"></small>
 <small class="wide warn">仅配置可信项目。Linux 启动时会自动确认匹配的目录信任提示，项目中的 .cac 配置和 .mcp.json 的 headersHelper 命令可能自动执行。</small>
 </div>
 ${field("project", '<span class="row"><input id="project" placeholder="选择 CodeAgent 工作目录"><button type="button" data-pick="project">浏览…</button></span>', true)}
 <div class="wide row" id="localVersion"><small id="version" role="status">正在检测 CodeAgent…</small><button type="button" id="retry" style="display:none">重新检测</button></div>
</section>
 <section class="panel fields"><h2 class="wide">GitHub Issue 监听</h2>
 ${field("repo", '<input id="repo" placeholder="owner/repository">')}
 ${field("authors", '<input id="authors" placeholder="多个用户名用逗号分隔">', true)}
 ${field("scope", '<textarea rows="2" id="scope" placeholder="允许处理的代码、文档和实验范围"></textarea>', true)}
 ${field("poll", '<input type="number" min="5" max="300" id="poll" required>')}<label class="check"><input type="checkbox" id="auto">应用启动时自动监听</label>
 ${field("token", '<input id="token" type="password" autocomplete="new-password" placeholder="仅监听 GitHub 时需要 Issues 读写权限">', true)}
 <label class="check wide" id="clearbox"><input type="checkbox" id="clear">清除已保存的 Token</label></section>
 <details class="panel common">
   <summary>执行、进度与审查 <span>仅对当前 Agent 生效</span></summary>
   ${field("progress_interval", '<input id="progress_interval" type="number" min="10" max="3600" step="1" required>')}
   ${options.map(([key, label, hint]) => `<label class="check"><input type="checkbox" id="${key}"><span><b>${label}</b><small>${hint}</small></span></label>`).join("")}
 </details>
 <section class="panel fields"><h2 class="wide">独立审查</h2><small class="wide">每次审查最长 5 分钟。执行故障最多重试两次，明确拒绝不重试。</small>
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
    "repo tag project authors scope poll progress_interval auto prompt_in prompt_out"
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
    status.classList.remove("warn");
    status.textContent = "正在测试 SSH、Docker 容器、项目目录和 CodeAgent…";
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
      if (edits !== version) return;
      const message = (e as Error).message.replace(
        /^Error invoking remote method.*?Error: /,
        "",
      );
      status.classList.add("warn");
      status.textContent =
        message === "已取消连接"
          ? message
          : "连接测试失败 · " + message.replace(/。(?=请)/, "。\n");
    } finally {
      input("test").disabled = false;
    }
  };
  el("prefs").addEventListener("input", (e) => {
    const id = (e.target as HTMLElement).id;
    if ([...names, "password", "project", "kind"].includes(id)) {
      edits++;
      if (["host", "port"].includes(id)) fingerprint = "";
      status.classList.remove("warn");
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
 <aside class="panel"><div class="block"><h2>会话控制</h2><p id="mode"></p><button id="toggle" class="primary"></button><button id="pause">暂停</button><button id="esc">发送 Esc</button><button class="danger" id="end">结束会话</button></div>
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
  let controlling = false;
  el("pause").onclick = async () => {
    if (controlling) return;
    controlling = true;
    (el("pause") as HTMLButtonElement).disabled = true;
    try {
      await req(state.phase === "interrupted" ? "continue" : "pause");
    } finally {
      controlling = false;
      render(state);
    }
  };
  let redrawTimer: number | undefined;
  function followingLiveOutput() {
    const b = term.buffer.active;
    return b.viewportY === b.baseY && !term.hasSelection();
  }
  function render(s: any) {
    state = s;
    el("title").textContent = sessionTitle(s.title);
    el("pid").textContent = roleName(s.role) + "  ·  PID " + s.pid;
    el("model").textContent = s.model || "CodeAgent";
    el("phase").innerHTML = badge(s);
    const write = s.manual && !s.closed,
      review = s.role === "review";
    document.querySelector(".compose")!.classList.toggle("inactive", !write);
    if (s.closed) window.clearInterval(redrawTimer);
    el("mode").textContent = s.closed
      ? "已断开"
      : review
        ? "审查会话只读"
        : write
          ? "人工控制"
          : "程序控制";
    el("toggle").textContent = write ? "交还程序" : "人工接管";
    (el("toggle") as HTMLButtonElement).disabled = review || s.closed;
    const pause = el("pause") as HTMLButtonElement;
    pause.hidden = review || s.closed;
    pause.disabled =
      !!controlling || !["interrupted", "running"].includes(s.phase);
    pause.textContent = s.phase === "interrupted" ? "继续执行" : "暂停";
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
          ? s.role === "worker"
            ? "人工接管中，仍会回报状态并发布最终结果。交还程序后恢复远程控制。"
            : "支持直接在终端输入。运行中按 Enter 可能将指令排队。"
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
    const legacy = (s.startupProtocol ?? 0) < 4 && !s.closed && s.pid;
    el("changes").textContent =
      (legacy ? "旧版终端进程，需新建会话才能使用新版启动检查。\n" : "") +
      s.changes.join("\n");
  }
  let buffering = true;
  const early: any[] = [];
  function receive(m: any) {
    // The user may have scrolled or selected text while the frame was in flight.
    if (
      m.paint &&
      !state?.closed &&
      m.cols === term.cols &&
      m.rows === term.rows &&
      followingLiveOutput()
    )
      term.write(m.paint);
    if (m.data) term.write(m.data);
    if (m.status) render(m.status);
    if (m.diagnostic && state)
      render({
        ...state,
        changes: [m.diagnostic, ...state.changes].slice(0, 40),
      });
    if (m.error) toast(m.error);
    if (m.exit) render({ ...state, closed: true });
  }
  desk.frames((m) => (buffering ? early.push(m) : receive(m)));
  const initial = await req("snapshot");
  let zoom: number | undefined;
  let scale = 1;
  const box = el("screen");
  const grid = box.querySelector(".xterm-screen") as HTMLElement;
  const terminal = term.element as HTMLElement;
  // xterm computes mouse cells from unscaled cell dimensions. Map screen
  // coordinates back into the grid, including a drag ending outside it.
  let dragging = false;
  function mapMouse(e: MouseEvent) {
    const inside = grid.contains(e.target as Node);
    if (e.type === "mousedown") dragging = inside;
    const active = inside || dragging;
    if (e.type === "mouseup") dragging = false;
    if (!active || scale === 1) return;
    const r = grid.getBoundingClientRect();
    Object.defineProperties(e, {
      clientX: {
        value: r.left + (e.clientX - r.left) / scale,
        configurable: true,
      },
      clientY: {
        value: r.top + (e.clientY - r.top) / scale,
        configurable: true,
      },
    });
  }
  for (const event of [
    "mousedown",
    "mousemove",
    "mouseup",
    "click",
    "dblclick",
    "contextmenu",
    "wheel",
  ] as const)
    window.addEventListener(event, mapMouse, true);
  window.addEventListener("blur", () => {
    dragging = false;
  });
  {
    content.classList.add("session-view");
    el("dims").insertAdjacentHTML(
      "afterend",
      '<div class="term-zoom"><button id="smaller" aria-label="缩小终端字号">−</button><span id="point"></span><button id="larger" aria-label="放大终端字号">+</button><button id="autoFit">适应窗口</button></div>',
    );
    const adjust = (step: number) => {
      const current = term.options.fontSize * scale;
      zoom = step
        ? Math.max(
            8,
            Math.min(
              28,
              (step > 0
                ? Math.floor(current + 0.001)
                : Math.ceil(current - 0.001)) + step,
            ),
          )
        : undefined;
      fitTerm();
    };
    el("smaller").onclick = () => adjust(-1);
    el("larger").onclick = () => adjust(1);
    el("autoFit").onclick = () => adjust(0);
    if (initial.status.role !== "manual") term.options.lineHeight = 1.15;
  }
  term.resize(initial.status.cols, initial.status.rows);
  receive(initial);
  buffering = false;
  for (const m of early) if (!m.data || m.serial > initial.serial) receive(m);
  term.onData((text: string) => {
    if (state.manual && !state.closed) key(text);
  });
  function fitTerm() {
    if (!box.clientWidth || !box.clientHeight) return;
    const auto = zoom === undefined;
    box.classList.toggle("fitted", auto);
    const scrollbar = 14; // xterm 6 default, also reserved by FitAddon
    scale = 1;
    terminal.style.transform = "";
    terminal.style.width = "";
    const width = () =>
      (parseFloat(grid.style.width) || grid.offsetWidth) + scrollbar;
    const height = () => parseFloat(grid.style.height) || grid.offsetHeight;
    if (state.role !== "manual") {
      // Pick a native font close to the target, then fit the remaining
      // fraction uniformly without ever resizing the execution PTY.
      if (auto) {
        let lo = 8,
          hi = 28;
        while (lo < hi) {
          const size = Math.ceil((lo + hi) / 2);
          term.options.fontSize = size;
          if (width() <= box.clientWidth && height() <= box.clientHeight)
            lo = size;
          else hi = size - 1;
        }
        term.options.fontSize = lo;
      } else term.options.fontSize = zoom;
    } else {
      term.options.fontSize = zoom ?? 16;
      const { cols, rows } = term;
      fit.fit();
      // Match the host's limits even on very small or ultra-wide displays.
      term.resize(
        Math.min(400, Math.max(40, term.cols)),
        Math.min(150, Math.max(12, term.rows)),
      );
      if (!state.closed && (cols !== term.cols || rows !== term.rows)) {
        void input("resize", { cols: term.cols, rows: term.rows });
        if (state.liveGrid) void input("redraw");
      }
    }
    const w = width(),
      h = height();
    if (!h || w <= scrollbar) return;
    terminal.style.width = w + "px";
    if (auto) {
      const x = box.clientWidth,
        y = box.clientHeight;
      scale = Math.min(x / w, y / h);
      terminal.style.transform =
        "translate(" +
        (x - w * scale) / 2 +
        "px, " +
        (y - h * scale) / 2 +
        "px) scale(" +
        scale +
        ")";
    }
    const point = Math.round(term.options.fontSize * scale * 10) / 10;
    el("point").textContent = point + " px";
    (el("smaller") as HTMLButtonElement).disabled = point <= 8;
    (el("larger") as HTMLButtonElement).disabled = point >= 28;
    el("autoFit").setAttribute("aria-pressed", String(auto));
    el("dims").textContent = term.cols + " × " + term.rows;
  }
  new ResizeObserver(fitTerm).observe(el("screen"));
  fitTerm();
  if (
    state.liveGrid &&
    !state.closed &&
    (state.role !== "manual" ||
      (term.cols === initial.status.cols && term.rows === initial.status.rows))
  )
    void input("redraw");
  if (state.liveGrid && !state.closed) {
    const syncVisibleGrid = () => {
      if (!document.hidden && !state.closed && followingLiveOutput())
        void input("redraw").catch(() => {
          /* A closed or reconnecting host may miss one tick. */
        });
    };
    redrawTimer = window.setInterval(syncVisibleGrid, 10000);
    document.addEventListener("visibilitychange", syncVisibleGrid);
    window.addEventListener(
      "pagehide",
      () => {
        window.clearInterval(redrawTimer);
        document.removeEventListener("visibilitychange", syncVisibleGrid);
      },
      { once: true },
    );
  }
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
    rows.push(
      "===== 启动检查 v" + (state.startupProtocol || "旧版") + " =====",
      ...state.changes.filter(
        (line: string) =>
          line.includes("Bypass ·") ||
          line.includes("自动确认 Linux") ||
          line.includes("启动检查 ·"),
      ),
    );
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
if (route.startsWith("history:")) void historyWindow();
else if (route.startsWith("settings:")) void preferences();
else if (route === "home") home();
else
  void terminalWindow().then(
    () => desk.sessionReady(true),
    () => desk.sessionReady(false),
  );

// Archive content is untrusted terminal text. Keep every character, including
// whitespace and page fragments, and never interpret the transcript as HTML.
function paintTranscript(screen: HTMLElement, text: string) {
  const page = document.createDocumentFragment();
  let offset = 0;
  function tint(start: number, end: number, tone: string) {
    if (end <= start) return;
    if (start > offset) page.append(text.slice(offset, start));
    const span = document.createElement("span");
    span.className = "log-" + tone;
    span.textContent = text.slice(start, end);
    page.append(span);
    offset = end;
  }
  for (const row of text.matchAll(/[^\r\n]+/g)) {
    const line = row[0],
      start = row.index!,
      end = start + line.length;
    const stamp = line.match(
      /^\s*\[?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\]?/,
    );
    const from = start + (stamp?.[0].length ?? 0);
    if (stamp) tint(start, from, "time");
    const body = line.slice(from - start);
    if (!body.trim()) continue;
    if (stamp) {
      const tone = /失败|异常|错误|超时|拒绝|故障/.test(body)
        ? "error"
        : /暂停|未确认|等待|重试|接管|排队|停止/.test(body)
          ? "warn"
          : /已完成|已退出|成功|已恢复|已确认/.test(body)
            ? "ok"
            : "state";
      if (!/^ · (?:[A-Za-z]:[\\/]|\/)/.test(body)) tint(from, end, tone);
      continue;
    }
    if (/^\s*(?:\[SESSION |续自 )/.test(body)) {
      tint(start, end, "time");
      continue;
    }
    const thought = body.match(/^[\s▸▾✧✦]*(?:Thought|思考)[:：]/i);
    if (thought) {
      tint(start, start + thought[0].length, "thought");
      continue;
    }
    const tool = body.match(
      /^\s*(?:[▾▸]\s*)?[✧✦]\s*[\w.-]+|^\s*[▾▸→]\s*[A-Za-z][\w.-]*(?=\s*\()/,
    );
    if (tool) {
      const nameEnd = start + tool[0].length;
      tint(start, nameEnd, "tool");
      const time = body
        .slice(-90)
        .match(
          /\s+(?:(?:\d+h\s+)?(?:\d+m\s+)?\d+(?:\.\d+)?m?s|--)(?:\s+\[(?:Expand|Collapse) Ctrl\+O\])?\s*$/i,
        );
      if (time && end - time[0].length >= nameEnd)
        tint(end - time[0].length, end, "time");
      continue;
    }
    if (/^\s*(?:[↑┃]|[>$❯]\s)/.test(body)) tint(start, end, "prompt");
    else if (
      /^\s*(?:✖|✗|❌|\[?(?:error|fatal|panic|failed|failure|exception|traceback|[a-z]+Error)\b|错误|失败|异常|执行失败|命令失败|退出码[ ：:]+[1-9])/i.test(
        body,
      )
    )
      tint(start, end, "error");
    else if (
      /^\s*(?:⚠|\[?warn(?:ing)?\b|警告|排队中|⊘ Interrupted|已暂停|超时|重试)/i.test(
        body,
      )
    )
      tint(start, end, "warn");
    else if (
      /^\s*(?:✓|✔|✅|❖ Worked for|\[?(?:success|passed)\b|已完成|已成功)/i.test(
        body,
      )
    )
      tint(start, end, "ok");
    else if (/^\s*(?:#{1,4}\s|\[.+?\]\s+#\d+\s+·)/.test(body))
      tint(start, end, "state");
  }
  if (offset < text.length) page.append(text.slice(offset));
  screen.replaceChildren(page);
}

async function historyWindow() {
  content.classList.add("session-view");
  content.innerHTML = `<header><span class="mark">${icon("terminal", 22)}</span><div class="slim"><h2 id="title" class="cut">历史会话</h2><small id="pid"></small></div><span class="push pill">只读回看</span></header>
  <div class="termgrid"><section class="panel terminal"><div class="row darkbar"><span>历史终端输出</span><div class="push term-zoom"><button id="smaller">−</button><span id="point"></span><button id="larger">+</button></div></div>
  <pre tabindex="0" class="transcript" id="screen">正在读取…</pre>
  <div class="row note" id="archivePages"><button id="prev">上一页</button><span id="page"></span><button id="next">下一页</button><label class="check"><input type="checkbox" id="wrapLines">自动换行</label></div></section>
  <aside class="panel"><div class="block"><h2>会话控制</h2><button class="primary" id="resume" disabled>人工续做</button><p class="wrap" id="why"></p></div><div class="block"><h2>会话信息</h2><p id="time" class="wrap"></p><small>工作目录</small><p class="wrap" id="cwd"></p><small>会话 ID</small><p class="wrap" id="sid"></p></div></aside></div>`;
  const screen = el("screen"),
    button = (id: string) => el(id) as HTMLButtonElement;
  const wrap = el("wrapLines") as HTMLInputElement;
  wrap.onchange = () => screen.classList.toggle("wrapped", wrap.checked);
  let size = 15;
  function resize(n: number) {
    size = Math.max(8, Math.min(28, size + n));
    screen.style.fontSize = size + "px";
    el("point").textContent = size + " px";
  }
  resize(0);
  el("smaller").onclick = () => resize(-1);
  el("larger").onclick = () => resize(1);
  const raw = el("rawLines") as HTMLInputElement;
  const offsets = [0];
  let page = 0;
  async function show(index: number) {
    button("prev").disabled = button("next").disabled = true;
    try {
      const data = await req("archivePage", offsets[index]);
      el("rawChoice").hidden = data.raw === undefined;
      const paint = () =>
        paintTranscript(
          screen,
          (raw.checked ? (data.raw ?? data.text) : data.text) || "没有终端输出",
        );
      raw.onchange = paint;
      paint();
      screen.scrollTop = 0;
      page = index;
      el("page").textContent = "第 " + (index + 1) + " 页";
      if (data.next !== null) offsets[index + 1] = data.next;
    } finally {
      button("prev").disabled = page === 0;
      button("next").disabled = offsets[page + 1] === undefined;
    }
  }
  button("prev").onclick = () => show(page - 1);
  button("next").onclick = () => show(page + 1);
  try {
    const h = await req("archiveInfo");
    el("title").textContent = sessionTitle(h.title);
    el("pid").textContent =
      roleName(h.role) + " · " + (h.confirmed ? "已退出" : "退出未确认");
    el("time").textContent =
      new Date(h.created).toLocaleString() +
      "\n至 " +
      (h.ended ? new Date(h.ended).toLocaleString() : "未知");
    el("cwd").textContent = h.cwd;
    el("sid").textContent = h.session || "未识别";
    button("resume").disabled = !h.canResume;
    el("why").textContent = h.canResume
      ? "按原配置启动 CodeAgent，不向 Issue 回帖。"
      : h.role === "review"
        ? "独立审查仅供查看。"
        : "续做需要确认退出、识别会话 ID 且原配置匹配。";
    el("resume").onclick = async () => {
      button("resume").disabled = true;
      try {
        await req("resume");
      } finally {
        button("resume").disabled = false;
      }
    };
    await show(0);
  } catch (e) {
    screen.textContent = "无法读取历史记录，请检查文件是否仍存在。";
    throw e;
  }
}
