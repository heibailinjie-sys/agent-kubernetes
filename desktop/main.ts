import { listHistory, loadRecord, historyPage, uuidPattern } from "./history";
import {
  endpoint,
  Endpoint,
  sameLogin,
  remoteFiles,
  probe,
  HostKey,
} from "./remote";
import { uid, hash, reviewGroups } from "./core";
import { installation } from "./codeagent";
import {
  app,
  net,
  BrowserWindow,
  screen,
  dialog,
  ipcMain,
  safeStorage,
  Menu,
} from "electron";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  restoreConfig,
  profileTemplate,
  missingForWatch,
  requiredForWatch,
  settings,
  defaults,
  Config,
  Role,
  Meta,
} from "./core";
import { Bridge, System } from "./bridge";
import { Agent, metadata } from "./agents";
const windows = new Map<string, BrowserWindow>();
const agents = new Map<string, Agent>();
const logs: string[] = [];
type Profile = {
  id: string;
  config: Config;
  secret: string;
  remote?: Endpoint;
  password: string;
  bridge?: Bridge;
  starting?: boolean;
};
let db: DatabaseSync,
  profiles: Profile[] = [];
const settingsPrefix = "settings:";
const copySources = new WeakMap<BrowserWindow, Profile>();
let exiting = false,
  quitReady = false;
const home = join(homedir(), ".codeagent-bridge");
const archiveDir = join(home, "history");
let historyRevision = 0;
function binding(p: Profile) {
  const c = p.config,
    r = p.remote;
  return hash(
    JSON.stringify([
      p.id,
      c.tag,
      c.repo,
      c.scope,
      c.project,
      r && [r.host, r.port, r.username, r.container, r.fingerprint],
    ]),
  );
}
function log(s: string) {
  logs.unshift(
    new Date().toLocaleTimeString("zh-CN", { hour12: false }) + "  " + s,
  );
  logs.length = Math.min(80, logs.length);
}
function encrypt(text: string) {
  if (!safeStorage.isEncryptionAvailable())
    throw Error("Windows 加密服务不可用");
  return safeStorage.encryptString(text).toString("base64");
}
function decrypt(text: string) {
  return safeStorage.decryptString(Buffer.from(text, "base64"));
}
function put(key: string, value: string) {
  db.prepare("INSERT OR REPLACE INTO kv VALUES(?,?)").run(key, value);
}
function get(key: string) {
  return String(
    db.prepare("SELECT value FROM kv WHERE key=?").get(key)?.value || "",
  );
}
function remember() {
  put(
    "live",
    encrypt(
      JSON.stringify(
        [...agents.values()]
          .filter((a) => !a.closed && a.meta.role !== "review")
          .map((a) => a.meta),
      ),
    ),
  );
}
function open(key: string, cascade?: number) {
  const archived = key.startsWith("history:");
  const terminal = agents.get(key);
  if (terminal && !terminal.state.pid)
    throw Error("终端正在启动，请等待连接成功。");
  const old = windows.get(key);
  if (old) {
    if (terminal && !old.isVisible() && !old.isMinimized()) return;
    if (old.isMinimized()) old.restore();
    old.show();
    old.focus();
    return;
  }
  const main = key === "home",
    prefs = key.startsWith(settingsPrefix);
  const w = new BrowserWindow({
    title: main
      ? "Agent Kubernetes"
      : prefs
        ? key === settingsPrefix + "new"
          ? "新增 Agent"
          : "Agent 设置"
        : archived
          ? "历史会话"
          : agents.get(key)?.meta.title,
    width: prefs ? 770 : main ? 1190 : 1390,
    height: prefs ? 850 : 840,
    minWidth: prefs ? 610 : 850,
    minHeight: 580,
    show: false,
    backgroundColor: "#f5f7fa",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  windows.set(key, w);
  w.on("page-title-updated", (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.on("closed", () => windows.delete(key));
  const show = () => {
    if (w.isDestroyed()) return;
    if (cascade !== undefined) {
      const home = windows.get("home");
      const area = (
        home
          ? screen.getDisplayMatching(home.getBounds())
          : screen.getPrimaryDisplay()
      ).workArea;
      const offset = 24 * (cascade % 5);
      w.setBounds({
        x: area.x + offset,
        y: area.y + offset,
        width: Math.min(1390, Math.max(850, area.width - 100)),
        height: Math.min(840, Math.max(580, area.height - 100)),
      });
      w.setTitle(terminal!.meta.title + " · " + (cascade + 1));
    } else if (terminal || archived) w.maximize();
    w.show();
  };
  let failed = false;
  function failWindow(reason: string) {
    if (failed || exiting || w.isDestroyed()) return;
    failed = true;
    const message = "会话窗口加载失败 · " + reason;
    log(message);
    w.destroy();
    void dialog.showMessageBox({
      type: "error",
      message,
      detail:
        "窗口故障不会自动停止任务。请从主界面检查会话状态，确认程序文件完整后重新打开窗口。",
    });
  }
  if (terminal) {
    // A painted Electron window is not evidence that xterm and IPC are ready.
    const timer = setTimeout(() => failWindow("等待终端界面就绪超时"), 15000);
    w.once("closed", () => clearTimeout(timer));
    w.webContents.ipc.once("session-ready", (_event, ok) => {
      clearTimeout(timer);
      if (ok === true) show();
      else failWindow("无法初始化终端或读取会话状态");
    });
    w.webContents.on("preload-error", () => failWindow("预加载脚本不可用"));
    w.webContents.on("render-process-gone", (_event, details) =>
      failWindow(
        "渲染进程退出（" + details.reason + "，" + details.exitCode + "）",
      ),
    );
    w.webContents.on(
      "did-fail-load",
      (_event, code, _message, _url, mainFrame) => {
        if (mainFrame) failWindow("页面加载失败（" + code + "）");
      },
    );
  } else w.once("ready-to-show", show);
  w.on("close", (e) => {
    if (!main || exiting) return;
    if (
      profiles.some((p) => p.bridge?.listening) ||
      [...agents.values()].some((a) => !a.closed)
    ) {
      const choice = dialog.showMessageBoxSync(w, {
        type: "question",
        message: "退出 Agent Kubernetes？",
        detail:
          "监听将停止。执行和手动终端最多保留 180 秒，期间重新打开可重连。审查进程会停止。",
        buttons: ["取消", "退出"],
        defaultId: 0,
        cancelId: 0,
      });
      if (!choice) {
        e.preventDefault();
        return;
      }
    }
    e.preventDefault();
    exiting = true;
    app.quit();
  });
  void w
    .loadFile(join(__dirname, "../desktop/app.html"), { hash: key })
    .catch(() => {
      if (terminal) failWindow("应用页面文件不可用");
      else if (!exiting && !w.isDestroyed())
        dialog.showErrorBox(
          "界面加载失败",
          "请检查应用目录是否完整，退出后重新启动程序。",
        );
    });
}
function attach(meta: Meta) {
  let warned = false;
  const a = new Agent(meta, (m) => {
    if (!warned && (m.archiveError || m.status?.archiveError)) {
      warned = true;
      log(meta.title + " 历史写入失败，请检查本地磁盘与权限");
    }
    if (m.diagnostic) log(meta.title + " · " + m.diagnostic);
    if (m.exit && meta.role !== "review") historyRevision++;
    const w = windows.get(meta.id);
    if (w && !w.isDestroyed()) w.webContents.send("frame", m);
    if (m.exit && !exiting) {
      if (meta.role !== "review" || m.unconfirmed)
        log(meta.title + (m.unconfirmed ? " 连接断开，退出未确认" : " 已退出"));
      remember();
      setTimeout(() => {
        if (!windows.has(meta.id)) agents.delete(meta.id);
      }, 60000);
    }
  });
  agents.set(meta.id, a);
  return a;
}
const checkCodeAgent = installation();
function system(p: Profile): System {
  const c = p.config;
  const remote = p.remote
    ? { ...p.remote, password: decrypt(p.password) }
    : undefined;
  const logFor = (msg: string) => log((c.tag || "本机") + " " + msg);
  return {
    encrypt,
    decrypt,
    log: logFor,
    files: remote ? remoteFiles(remote, c.project) : undefined,
    find: (id) => {
      const a = agents.get(id);
      return (a?.meta.profile || "default") === p.id ? a : undefined;
    },
    history: true,
    start: async (role: Role, issue, title, cwd, parent) => {
      const entry = remote ? "codeagent" : (await checkCodeAgent()).entry;
      let resume: string | undefined;
      if (parent) {
        const h = loadRecord(archiveDir, parent);
        if (
          h.role === "review" ||
          role === "review" ||
          !h.confirmed ||
          !h.ended ||
          !h.session ||
          !uuidPattern.test(h.session) ||
          h.profile !== p.id ||
          h.binding !== binding(p) ||
          h.cwd !== cwd ||
          (role === "worker" && (h.role !== "worker" || issue !== h.issue)) ||
          !profiles.includes(p)
        )
          throw Error(
            "无法续做，请核对原 Agent、工作目录、授权范围、会话 ID 和退出状态",
          );
        resume = h.session;
        if (
          [...agents.values()].some(
            (a) =>
              !a.closed &&
              a.meta.profile === p.id &&
              (a.meta.resume === resume || a.state.session === resume),
          )
        )
          throw Error("该会话正在使用");
      }
      const subject =
        issue && c.tag && title.startsWith(c.tag)
          ? title.slice(c.tag.length).trimStart()
          : title;
      const label =
        (c.tag ? c.tag + " " : "") +
        (issue ? "#" + issue + " · " + subject : title);
      const a = attach({
        ...metadata(role, issue, label, cwd),
        profile: p.id,
        archiveDir: role === "review" ? undefined : archiveDir,
        repo: c.repo,
        binding: binding(p),
        resume,
        parent,
        showThought: c.show_thought,
      });
      if (role !== "review") logFor("启动 " + label);
      try {
        await a.connect(entry, remote);
        remember();
        if (role === "manual" || (role === "worker" && c.browser))
          open(a.meta.id);
        return a;
      } catch (e) {
        a.stop();
        agents.delete(a.meta.id);
        logFor(
          (issue ? "#" + issue + " " : "") +
            (role === "review" ? title + " · " : "") +
            "启动失败 · " +
            (e instanceof Error ? e.message : String(e)),
        );
        throw e;
      }
    },
  };
}
async function listen(p: Profile) {
  if (p.starting || p.bridge?.listening) return;
  p.starting = true;
  try {
    const c = settings(p.config, !!p.remote);
    const missing = missingForWatch(c, !!p.secret);
    if (missing.length) throw Error("已保存的设置缺少 " + missing.join("、"));
    const sys = system(p);
    if (!sys.files) await checkCodeAgent();
    if (exiting) return;
    const b = new Bridge(c, decrypt(p.secret), home, sys, (url, init) =>
      net.fetch(String(url), init),
    );
    p.bridge = b;
    b.start();
    sys.log("开始监听 " + c.repo);
  } finally {
    p.starting = false;
  }
}
function assertEditable(p: Profile) {
  if (
    p.starting ||
    p.bridge?.listening ||
    [...agents.values()].some(
      (a) => !a.closed && (a.meta.profile || "default") === p.id,
    )
  )
    throw Error("请先暂停该 Agent 接单并结束其会话");
}
function persist(next: Profile[]) {
  put(
    "settings",
    JSON.stringify({
      profiles: next.map(({ bridge, starting, ...saved }) => saved),
    }),
  );
  profiles = next;
  historyRevision++;
}
function summary(p: Profile) {
  const c = p.config,
    bridge = p.bridge;
  return {
    id: p.id,
    kind: p.remote ? "Linux 容器" : "Windows 本机",
    canExport: !!bridge?.canExport,
    onlineIssue: bridge?.presence.number,
    location: p.remote
      ? p.remote.host + ":" + p.remote.port + " · " + p.remote.container
      : "",
    starting: !!p.starting,
    missing: missingForWatch(c, !!p.secret),
    repo: c.repo,
    project: c.project,
    tag: c.tag,
    active: bridge?.active,
    pendingIssue: bridge?.pendingIssue,
    watch: !!bridge?.listening,
    message: p.starting
      ? "检测中"
      : bridge?.listening
        ? bridge.stopping
          ? "等待当前任务结束"
          : bridge.message
        : "未监听",
  };
}
function getProfile(id: string) {
  const p = profiles.find((p) => p.id === id);
  if (!p) throw Error("请选择已保存的 Agent");
  return p;
}
async function testRemote(w: BrowserWindow, arg: any, old?: Profile) {
  const r = endpoint(arg.remote);
  const password =
    arg.password ||
    (sameLogin(old?.remote, r) && old?.password ? decrypt(old.password) : "");
  if (!password) throw Error("请填写 SSH 密码，修改主机或用户后需重新输入");
  if (!arg.project?.trim())
    throw Error("配置 · 请填写容器内项目目录，例如 /workspace/project。");
  const project = settings({ project: arg.project }, true).project;
  const test = () => probe({ ...r, password }, project);
  try {
    return { version: await test(), fingerprint: r.fingerprint };
  } catch (e) {
    if (!(e instanceof HostKey)) throw e;
    if (r.fingerprint)
      throw Error(
        "SSH 主机指纹已改变，已停止连接，未发送密码。\n当前指纹 " +
          e.fingerprint +
          "\n请向管理员核实主机身份及密钥变更原因。",
      );
    const choice = await dialog.showMessageBox(w, {
      type: "warning",
      buttons: ["取消", "指纹一致，继续"],
      defaultId: 0,
      cancelId: 0,
      message: "请向管理员核对 SSH 主机指纹",
      detail:
        r.host +
        ":" +
        r.port +
        "\n" +
        e.fingerprint +
        "\n核对一致后才会发送密码。保存设置后固定该指纹。",
    });
    if (!choice.response) throw Error("已取消连接");
    r.fingerprint = e.fingerprint;
    return { version: await test(), fingerprint: r.fingerprint };
  }
}
function setup() {
  ipcMain.handle("request", async (event, op: string, arg: any) => {
    const key = [...windows.entries()].find(
      ([, w]) => w.webContents === event.sender,
    )?.[0];
    if (!key || event.senderFrame !== event.sender.mainFrame)
      throw Error("窗口不可用");
    const w = windows.get(key)!;
    if (key === "home") {
      if (op === "list" || op === "openReviews") {
        const active = [...agents.values()].filter(
          (a) => !a.closed && a.state.pid,
        );
        const groups = reviewGroups(active.map((a) => a.meta));
        if (op === "openReviews") {
          const ids = groups.get(arg)?.ids;
          if (!ids) throw Error("此组审查已结束");
          ids.forEach((id, i) => open(id, ids.length > 1 ? i : undefined));
          return;
        }
        const reviews = [...groups.values()].map(({ ids, ...group }) => ({
          ...group,
          count: ids.length,
          queued: ids.filter(
            (id) => agents.get(id)?.state.label === "模型排队中",
          ).length,
          created: agents.get(ids[0])!.meta.created,
        }));
        return {
          reviews,
          historyRevision,
          profiles: profiles.map(summary),
          agents: active
            .filter((a) => a.meta.role !== "review")
            .map((a) => a.publicInfo()),
          logs,
        };
      }
      if (op === "history") {
        if (!existsSync(archiveDir)) return [];
        return listHistory(archiveDir).filter(
          (h) => !agents.has(h.id) || agents.get(h.id)?.closed,
        );
      }
      if (op === "readHistory") {
        open("history:" + loadRecord(archiveDir, arg).id);
        return;
      }
      if (op === "open") {
        if (!agents.has(arg) || agents.get(arg)?.meta.role === "review")
          throw Error("会话已结束或启动失败，请查看活动记录。");
        open(arg);
        return;
      }
      if (op === "add") {
        open(settingsPrefix + "new");
        return;
      }
      if (op === "skill") {
        const group = profiles.filter((x) => x.bridge?.canExport);
        const current = group.map((x) => x.bridge!);
        if (!group.length || current.some((b) => !b?.canExport))
          throw Error("请等待监听成功");
        const result = await dialog.showSaveDialog(w, {
          defaultPath: "SKILL.md",
          filters: [{ name: "Markdown", extensions: ["md"] }],
        });
        if (!result.filePath) return false;
        if (
          profiles.filter((x) => x.bridge?.canExport).length !== group.length ||
          group.some((x, i) => x.bridge !== current[i] || !current[i].canExport)
        )
          throw Error("监听已变化，请重新导出");
        const doc = current[0].exportSkill(current);
        if (group.some((x) => x.password && doc.includes(decrypt(x.password))))
          throw Error("授权范围包含与 SSH 密码相同的文本，请核对设置");
        writeFileSync(result.filePath, doc, "utf8");
        log("已导出协作 Skill");
        return group.length;
      }
      const p = getProfile(arg);
      const bridge = p.bridge;
      switch (op) {
        case "configure":
          open(settingsPrefix + p.id);
          return;
        case "start":
          await listen(p);
          return;
        case "listen":
          if (bridge?.listening) {
            bridge.stop();
            log("暂停接单，已开始的任务继续执行");
          } else await listen(p);
          return;
        case "new":
          if (!p.config.project)
            throw Error("请先在设置中选择项目目录（CodeAgent 启动目录）");
          await system(p).start("manual", 0, "手动会话", p.config.project);
          return;
      }
    }
    if (key.startsWith(settingsPrefix)) {
      // Bind reads, writes and credential reuse to the window that opened them.
      const id = key.slice(settingsPrefix.length);
      const profile = id === "new" ? undefined : getProfile(id);
      switch (op) {
        case "version":
          try {
            return { version: (await checkCodeAgent(arg === true)).version };
          } catch (e) {
            return { error: (e as Error).message };
          }
        case "test":
          return testRemote(w, arg, profile);
        case "remove": {
          if (!profile) throw Error("尚未保存此 Agent");
          assertEditable(profile);
          persist(profiles.filter((x) => x !== profile));
          w.close();
          return;
        }
        case "template": {
          if (profile) throw Error("仅新增 Agent 时可以复制配置");
          copySources.delete(w);
          if (!arg) return profileTemplate(defaults);
          const source = getProfile(arg);
          copySources.set(w, source);
          return {
            ...profileTemplate(source.config),
            hasToken: !!source.secret,
          };
        }
        case "read": {
          copySources.delete(w);
          return {
            sources: profile
              ? []
              : profiles.map((p) => ({
                  id: p.id,
                  tag: p.config.tag,
                  repo: p.config.repo,
                  environment: p.remote
                    ? "Linux · " + p.remote.host + " / " + p.remote.container
                    : "PC · " + p.config.project,
                })),
            ...(profile?.config ?? defaults),
            id: profile?.id ?? "",
            remote: profile?.remote,
            hasPassword: !!profile?.password,
            hasToken: !!profile?.secret,
            requiredForWatch,
            rules: {
              prompt_in: defaults.prompt_in,
              prompt_out: defaults.prompt_out,
            },
          };
        }
        case "browse": {
          const r = await dialog.showOpenDialog(w, {
            properties: ["openDirectory"],
          });
          return r.filePaths[0];
        }
        case "import": {
          const r = await dialog.showOpenDialog(w, {
            properties: ["openFile"],
            filters: [{ name: "旧配置", extensions: ["json"] }],
          });
          if (r.canceled) return;
          if (lstatSync(r.filePaths[0]).size > 100000)
            throw Error("配置文件过大");
          const x = JSON.parse(
            readFileSync(r.filePaths[0], "utf8").replace(/^\uFEFF/, ""),
          );
          return Object.fromEntries(
            Object.keys(defaults).map((k) => [
              k,
              x[k] ?? defaults[k as keyof Config],
            ]),
          );
        }
        case "save": {
          const old = profile;
          if (arg.id !== (old?.id ?? "")) throw Error("配置与当前窗口不匹配");
          if (old) assertEditable(old);
          const next = settings(arg, !!arg.remote);
          const prev = old?.config ?? defaults;
          const warnings = [
            next.debug &&
              (!prev.debug ||
                prev.repo !== next.repo ||
                prev.tag !== next.tag ||
                prev.review_out !== next.review_out) &&
              "Debug 快照会将当前可见终端文本附到任务回帖，可能包含敏感信息。",
            next.show_thought &&
              !prev.show_thought &&
              "进度回帖会包含最新可见 Thought 全文和历史摘要。",
            !next.review_in &&
              prev.review_in &&
              "关闭入站审查后，符合派单规则的任务会直接执行。",
            !next.review_out &&
              prev.review_out &&
              "关闭出站审查后，评论只做本地脱敏。",
          ].filter(Boolean);
          if (
            warnings.length &&
            !dialog.showMessageBoxSync(w, {
              type: "warning",
              buttons: ["取消", "保存配置"],
              defaultId: 0,
              cancelId: 0,
              message: "确认保存 " + (next.tag || "此 Agent") + " 的设置？",
              detail: [next.repo, ...warnings].filter(Boolean).join("\n"),
            })
          )
            return false;
          const remote = arg.remote ? endpoint(arg.remote) : undefined;
          if (
            profiles.some(
              (x) =>
                x !== old &&
                next.tag &&
                x.config.tag.toLowerCase() === next.tag.toLowerCase(),
            )
          )
            throw Error("每个 Agent 必须使用不同的标题标记");
          if (arg.clear && arg.token?.trim())
            throw Error("请取消清除选项后再更新 Token");
          let inherited = "";
          if (arg.copyTokenFrom && !arg.token?.trim() && !arg.clear) {
            const source = copySources.get(w);
            if (
              old ||
              !source ||
              source.id !== arg.copyTokenFrom ||
              !profiles.includes(source) ||
              !source.secret
            )
              throw Error(
                "来源 Agent 已变更或不可用，请重新选择来源或填写新 Token",
              );
            inherited = source.secret;
          }
          const secret = arg.clear
            ? ""
            : arg.token?.trim()
              ? encrypt(arg.token.trim())
              : old?.secret || inherited;
          const missing = missingForWatch(next, !!secret);
          if (next.auto && missing.length)
            throw Error("自动监听还缺少 " + missing.join("、"));
          let password = "";
          if (remote) {
            if (!remote.fingerprint)
              throw Error("请先测试连接并确认 SSH 主机指纹");
            password = arg.password
              ? encrypt(arg.password)
              : sameLogin(old?.remote, remote)
                ? old!.password
                : "";
            if (!password) throw Error("请填写 SSH 密码");
          }
          const updated: Profile = {
            id: old?.id || uid(),
            config: next,
            secret,
            password,
            remote,
          };
          persist(
            old
              ? profiles.map((x) => (x === old ? updated : x))
              : [...profiles, updated],
          );
          log((next.tag || "Agent") + " 设置已保存");
          w.close();
          return true;
        }
      }
    }
    if (key.startsWith("history:")) {
      const id = key.slice(8),
        h = loadRecord(archiveDir, id);
      if (op === "archiveInfo")
        return {
          ...h,
          canResume:
            !!h.confirmed &&
            !!h.session &&
            h.role !== "review" &&
            profiles.some(
              (p) => p.id === h.profile && binding(p) === h.binding,
            ),
        };
      if (op === "archivePage") return historyPage(archiveDir, id, arg);
      if (op === "resume") {
        await system(getProfile(h.profile!)).start(
          "manual",
          h.issue,
          "人工续做 · " + new Date(h.created).toLocaleString(),
          h.cwd,
          h.id,
        );
        return;
      }
      if (op === "maximize") {
        if (w.isMaximized()) w.unmaximize();
        else w.maximize();
        return;
      }
      throw Error("历史会话仅可查看或续做");
    }
    const a = agents.get(key);
    if (!a) throw Error("会话已结束");
    if (op === "maximize") {
      if (w.isMaximized()) w.unmaximize();
      else w.maximize();
      return;
    }
    if (op === "snapshot")
      return {
        status: a.publicInfo(),
        // Do not start the renderer inside a truncated ANSI sequence.
        data:
          a.state.liveGrid && !a.closed && a.history.length >= 2000000
            ? ""
            : a.history,
        serial: a.frameSerial,
      };
    if (
      op === "input" &&
      ["resize", "mode", "key", "prompt", "redraw"].includes(arg.op)
    ) {
      if (a.meta.role === "review") throw Error("审查窗口仅可观察");
      a.send(arg);
      return;
    }
    if (op === "pause" || op === "continue") {
      if (a.closed || a.meta.role === "review") throw Error("会话不可控制");
      const ok = await a.localControl(op);
      if (!ok) throw Error("未确认操作，请核对终端状态。未结束会话。");
      return;
    }
    if (op === "stop") {
      if (a.closed) return;
      if (a.meta.role === "manual") a.stop();
      else {
        const bridge = getProfile(a.meta.profile || "default").bridge;
        if (!bridge) throw Error("未找到任务监听器");
        bridge.manualStop(a);
        for (const other of agents.values()) {
          if (
            other !== a &&
            other.meta.profile === a.meta.profile &&
            !other.closed &&
            other.meta.role !== "manual" &&
            other.meta.issue === a.meta.issue
          )
            other.stop();
        }
      }
      return;
    }
    if (op === "export") {
      const result = await dialog.showSaveDialog(w, {
        defaultPath: "CodeAgent-" + Date.now() + ".txt",
        filters: [{ name: "文本", extensions: ["txt"] }],
      });
      if (result.filePath)
        writeFileSync(result.filePath, "\uFEFF" + String(arg), "utf8");
      return !!result.filePath;
    }
    throw Error("操作不可用");
  });
}
async function init() {
  Menu.setApplicationMenu(null);
  db = new DatabaseSync(join(app.getPath("userData"), "workspace.db"));
  db.exec(
    "PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY,value TEXT NOT NULL)",
  );
  const raw = get("settings");
  const saved = raw ? JSON.parse(raw) : {};
  const stored =
    saved.profiles ??
    (saved.config || saved.secret
      ? [
          {
            id: "default",
            config: saved.config,
            secret: saved.secret || "",
            password: "",
          },
        ]
      : []);
  profiles = stored.map((p: Profile) => ({
    ...p,
    config: restoreConfig(p.config),
  }));
  if (profiles.some((p) => !p.remote))
    void checkCodeAgent().catch((e) => log(e.message));
  setup();
  const live = get("live");
  if (live)
    try {
      const prev: Meta[] = JSON.parse(decrypt(live));
      await Promise.all(
        prev.map(async (m) => {
          const a = attach(m);
          try {
            await a.connect();
            log("重连 " + m.title);
          } catch {
            agents.delete(m.id);
            log(m.title + " 无法恢复");
          }
        }),
      );
      remember();
    } catch {
      log("历史会话恢复失败，请核查原任务");
    }
  open("home");
  setInterval(() => {
    for (const a of agents.values())
      if (!a.closed && a.socket?.writable) a.send({ op: "ping" });
  }, 2500);
  for (const p of profiles)
    if (
      p.config.auto ||
      [...agents.values()].some(
        (a) =>
          a.meta.role === "worker" && (a.meta.profile || "default") === p.id,
      )
    )
      void listen(p).catch((e) => log(p.config.tag + " " + String(e)));
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (windows.has("home")) open("home");
  });
  app.on("before-quit", (event) => {
    if (quitReady) return;
    exiting = true;
    for (const a of agents.values()) if (a.meta.role === "review") a.stop();
    const running = profiles.filter((p) => p.bridge?.listening);
    if (!running.length) return;
    event.preventDefault();
    void Promise.race([
      Promise.all(running.map((p) => p.bridge!.shutdown())),
      new Promise((resolve) => setTimeout(resolve, 10000)),
    ]).finally(() => {
      quitReady = true;
      app.quit();
    });
  });
  app
    .whenReady()
    .then(init)
    .catch((e) => {
      dialog.showErrorBox("启动失败", String(e));
      app.quit();
    });
}
