import { installation } from "./codeagent";
import {
  app,
  net,
  BrowserWindow,
  dialog,
  ipcMain,
  safeStorage,
  Menu,
} from "electron";
import { join } from "node:path";
import { readFileSync, writeFileSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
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
let db: DatabaseSync,
  c: Config = { ...defaults },
  token = "",
  bridge: Bridge | undefined;
let exiting = false,
  quitReady = false;
const home = join(homedir(), ".codeagent-bridge");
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
function open(key: string) {
  const old = windows.get(key);
  if (old) {
    old.restore();
    old.show();
    old.focus();
    return;
  }
  const main = key === "home",
    prefs = key === "settings";
  const w = new BrowserWindow({
    title: main
      ? "Agent Kubernetes"
      : prefs
        ? "设置"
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
  w.once("ready-to-show", () => w.show());
  w.on("close", (e) => {
    if (!main || exiting) return;
    if (bridge?.listening || [...agents.values()].some((a) => !a.closed)) {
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
  void w.loadFile(join(__dirname, "../desktop/app.html"), { hash: key });
}
function attach(meta: Meta) {
  const a = new Agent(meta, (m) => {
    const w = windows.get(meta.id);
    if (w && !w.isDestroyed()) w.webContents.send("frame", m);
    if (m.exit && !exiting) {
      log(meta.title + " 已退出");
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
const sys: System = {
  encrypt,
  decrypt,
  log,
  find: (id) => agents.get(id),
  start: async (role: Role, issue, title, cwd) => {
    const { entry } = await checkCodeAgent();
    const label = issue ? "#" + issue + " · " + title : title;
    const a = attach({
      ...metadata(role, issue, label, cwd),
      showThought: c.show_thought,
    });
    log("启动 " + label);
    try {
      await a.connect(entry);
      remember();
      if (role === "manual" || (role === "worker" && c.browser))
        open(a.meta.id);
      return a;
    } catch (e) {
      a.stop();
      agents.delete(a.meta.id);
      log("启动失败 " + String(e));
      throw e;
    }
  },
};
async function listen() {
  await checkCodeAgent();
  if (exiting) return;
  if (bridge?.listening) return;
  c = settings(c);
  const missing = missingForWatch(c, !!token);
  if (missing.length) throw Error("已保存的设置缺少 " + missing.join("、"));
  bridge = new Bridge(c, token, home, sys, (url, init) =>
    net.fetch(String(url), init),
  );
  bridge.start();
  log("开始监听 " + c.repo);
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
      switch (op) {
        case "skill": {
          const current = bridge;
          if (!current?.canExport) throw Error("请等待监听成功");
          const result = await dialog.showSaveDialog(w, {
            defaultPath: "SKILL.md",
            filters: [{ name: "Markdown", extensions: ["md"] }],
          });
          if (!result.filePath) return false;
          if (bridge !== current || !current.canExport)
            throw Error("监听已变化，请重新导出");
          writeFileSync(result.filePath, current.exportSkill(), "utf8");
          log("已导出协作 Skill");
          return true;
        }
        case "list":
          return {
            canExport: !!bridge?.canExport,
            onlineIssue: bridge?.presence.number,
            debug: c.debug,
            reviewIn: c.review_in,
            reviewOut: c.review_out,
            missing: missingForWatch(c, !!token),
            agents: [...agents.values()]
              .filter((a) => !a.closed)
              .map((a) => a.publicInfo()),
            repo: c.repo,
            project: c.project,
            tag: c.tag,
            logs,
            active: bridge?.active,
            watch: !!bridge?.listening,
            message:
              bridge?.stopping && bridge.listening
                ? "等待当前任务结束"
                : bridge?.listening
                  ? bridge.message
                  : "未监听",
          };
        case "open":
          if (arg === "settings" || agents.has(arg)) open(arg);
          return;
        case "listen":
          if (bridge?.listening) {
            bridge.stop();
            log("暂停接单，已开始的任务继续执行");
          } else await listen();
          return;
        case "new":
          if (!c.project)
            throw Error("请先在设置中选择项目目录（CodeAgent 启动目录）");
          await sys.start("manual", 0, "手动会话", c.project);
          return;
      }
    }
    if (key === "settings") {
      switch (op) {
        case "version":
          try {
            return { version: (await checkCodeAgent(arg === true)).version };
          } catch (e) {
            return { error: (e as Error).message };
          }
        case "read":
          return {
            ...c,
            hasToken: !!token,
            requiredForWatch,
            rules: {
              prompt_in: defaults.prompt_in,
              prompt_out: defaults.prompt_out,
            },
          };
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
          if (bridge?.listening)
            throw Error("请先在主窗口暂停接单并等待当前任务完成");
          const next = settings(arg);
          if (arg.clear && arg.token?.trim())
            throw Error("请取消清除选项后再更新 Token");
          const nextToken = arg.clear ? "" : arg.token?.trim() || token;
          const missing = missingForWatch(next, !!nextToken);
          if (next.auto && missing.length)
            throw Error("自动监听还缺少 " + missing.join("、"));
          const secret = nextToken ? encrypt(nextToken) : "";
          put("settings", JSON.stringify({ config: next, secret }));
          c = next;
          token = nextToken;
          log(
            missing.length
              ? "设置已保存，监听还缺少 " + missing.join("、")
              : "设置已保存，监听配置已填齐",
          );
          setTimeout(() => w.close(), 100);
          return true;
        }
      }
    }
    const a = agents.get(key);
    if (!a) throw Error("会话已结束");
    if (op === "snapshot") return { status: a.publicInfo(), data: a.history };
    if (
      op === "input" &&
      ["resize", "mode", "key", "prompt"].includes(arg.op)
    ) {
      if (a.meta.role === "review") throw Error("审查窗口仅可观察");
      a.send(arg);
      return;
    }
    if (op === "stop") {
      if (a.closed) return;
      if (a.meta.role === "manual") a.stop();
      else {
        if (!bridge) throw Error("未找到任务监听器");
        bridge.manualStop(a);
        for (const other of agents.values()) {
          if (
            other !== a &&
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
  if (raw) {
    const saved = JSON.parse(raw);
    c = Object.fromEntries(
      Object.keys(defaults).map((k) => [
        k,
        saved.config?.[k] ?? defaults[k as keyof Config],
      ]),
    ) as Config;
    try {
      if (saved.secret) token = decrypt(saved.secret);
    } catch {
      log("凭据解密失败，请重新设置 Token");
    }
  }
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
  if (c.auto || [...agents.values()].some((a) => a.meta.role === "worker"))
    try {
      await listen();
    } catch (e) {
      log(String(e));
    }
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
    if (!bridge?.listening) return;
    event.preventDefault();
    void Promise.race([
      bridge.shutdown(),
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
