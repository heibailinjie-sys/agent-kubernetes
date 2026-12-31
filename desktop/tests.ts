import { controlCommand, Presence, statusTitle } from "./collaboration";
import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  statSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  restoreConfig,
  profileTemplate,
  workspaceTrustPrompt,
  bypassPrompt,
  terminalReply,
  privateReviewPath,
  defaults,
  missingForWatch,
  decision,
  progressReport,
  Activity,
  visibleActivity,
  toolHeader,
  parseIssue,
  scrub,
  pieces,
  identify,
  settings,
  uid,
  sleep,
  hash,
} from "./core";
import { networkFailure, Bridge, Queue, System } from "./bridge";
import {
  Agent,
  metadata,
  InputReadyTimeout,
  checkRuntime,
  startupFailure,
} from "./agents";
test("Windows 终端启动检查定位缺失或空的 ICU 文件，区分普通连接错误", () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-icu-"));
  try {
    const exe = join(dir, "Agent Kubernetes.exe"),
      data = join(dir, "icudtl.dat");
    assert.throws(() => checkRuntime(exe), /icudtl.dat.*ENOENT/);
    writeFileSync(data, "");
    assert.throws(() => checkRuntime(exe), /icudtl.dat/);
    writeFileSync(data, "fixture");
    checkRuntime(exe);
    const msg = startupFailure(
      "[1229/210348.694:ERROR:base\\i18n\\icu_util.cc:237] Invalid file descriptor to ICU data received.",
      "退出码 1",
    );
    assert.match(msg, /icudtl.dat/);
    assert.match(msg, /win-unpacked/);
    assert.equal(startupFailure("SSH 认证失败", "退出码 1"), "SSH 认证失败");
    assert.match(startupFailure("", "退出码 3"), /退出码 3/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
test(
  "终端宿主提前退出时立即报错，无需等完整连接超时",
  { timeout: 6000 },
  async (t) => {
    // POSIX PTYs can accept a missing executable and fail asynchronously.
    // Exit the host itself before it can create a socket.
    const child = require("node:child_process");
    const spawn = child.spawn;
    t.mock.method(
      child,
      "spawn",
      (file: string, _args: string[], options: unknown) =>
        spawn(file, ["-e", "process.exit(17)"], options),
    );
    const a = new Agent(
      metadata("manual", 0, "bad executable", tmpdir()),
      () => {},
    );
    await assert.rejects(a.connect("codeagent"), /退出码 17/);
  },
);
const cfg = {
  ...defaults,
  repo: "demo/repo",
  authors: ["test"],
  tag: "[local]",
  scope: "README",
  project: tmpdir(),
};
test("监听只报告缺项，已存 Token 可复用", () => {
  assert.deepEqual(missingForWatch(settings(cfg), true), []);
  assert.deepEqual(missingForWatch(settings(cfg), false), ["GitHub Token"]);
  assert.deepEqual(
    missingForWatch(settings({ ...cfg, scope: "  ", authors: [] }), true),
    ["允许派单的 GitHub 用户名", "项目授权范围"],
  );
  assert.equal(missingForWatch(defaults, false).length, 6);
});
const issue = {
  number: 3,
  id: 3,
  updated_at: "v1",
  title: "[local] test",
  state: "open",
  user: { login: "test" },
  body: "## CodeAgent v1\n\n### Prompt\n\nread README",
};
const sys: System = {
  start: async () => {
    throw Error("unexpected execution");
  },
  find: () => undefined,
  log: () => {},
  encrypt: (x) => x,
  decrypt: (x) => x,
};
test("config handles old options, excludes secrets and validates local paths", () => {
  assert.deepEqual(settings({ ...cfg, token: "example" }), cfg);
  assert.throws(() => settings({ ...cfg, project: "relative" }));
  assert.deepEqual(settings({ ...cfg, review_timeout: 0 }), cfg);
});
test("issue scope", () => {
  assert.equal(parseIssue(issue, cfg), "read README");
  for (const mod of [
    { pull_request: {} },
    { state: "closed" },
    { title: "unmarked" },
    { user: { login: "stranger" } },
    { body: "bad" },
  ])
    assert.throws(() => parseIssue({ ...issue, ...mod }, cfg));
});
test("secrets and strict review", () => {
  assert.equal(scrub("password=example\n10.0.0.1"), "[已脱敏]\n10.0.0.1");
  assert.equal(decision("CA123 MASK 2", "123", "out", "x\ny"), "x\n[已脱敏]");
  assert.throws(() => decision("CA123 PASS\nCA123 PASS", "123", "out", "x"));
  assert.throws(() => decision("CA123 MASK 2", "123", "in", "x\ny"));
  assert.throws(() => decision("CA111 PASS", "123", "in", "text"));
  assert.throws(() => pieces("a".repeat(8501)));
  assert.equal(pieces("a".repeat(8500)).length, 1);
});
test("running status wins over stale completion and a draft", () => {
  const idle = [
    "│ > Anything I can assist you with?",
    "│ (Cycle shift+tab) | Test | Agent: Standard",
  ];
  const last = "❖ Worked for 2s";
  assert.equal(identify([last, ...idle]).phase, "done");
  assert.equal(identify([last, "⠋ Running…", ...idle]).phase, "running");
  assert.equal(identify(["│ > 草稿", idle[1]]).phase, "draft");
  assert.equal(
    identify(["⊘ Interrupted after 5s", ...idle]).phase,
    "interrupted",
  );
  assert.equal(
    identify(["Navigate ↑↓ | Select enter | Close esc"]).phase,
    "menu",
  );
});

const blankLinux =
  "│ > Anything I can assist you with? (Ctrl+J 换行 · esc×2 清空 · ↑↓ 历史)         │";
function linuxFrame(
  head: string[] = [],
  prompt = blankLinux,
  model = "w3/default",
) {
  return [
    ...head,
    " ● New version available: 1.2616.02. Ctrl+Q ✕",
    " ╭" + "─".repeat(80) + "╮",
    prompt,
    " │    │",
    " │    │",
    " │ Default (Cycle shift+tab) | " +
      model +
      "                      @  ✲  ↵  ▷   │",
    " ╰" + "─".repeat(80) + "╯",
    "Alt+P switch model │ Ctrl+G editor",
  ];
}
test("Linux 1.2615.02.05 七种画面及 Windows 侧栏", () => {
  const glm = "GLM-5.3-CodeAgent-Auto";
  const screens = [
    [...linuxFrame(), "RECENT SESSIONS   /sessions"],
    linuxFrame(["❖ Worked for 7s · ↑ 12.3k"]),
    linuxFrame(
      ["❖ Worked for 10s", " /model 切换模型 command"],
      "│ > /model [provider/model|default] │",
    ),
    [
      "❖ Worked for 10s",
      " ┃ /model",
      " Select model ✕",
      " │ ⌕ Search… │",
      " ❯ 1. " + glm + " default ✓",
      "Navigate ↑ ↓ | Config ctrl+a | Default ctrl+b | Select enter | Back esc",
    ],
    linuxFrame(["❖ Worked for 10s", " ┃ /model", " ┃"], blankLinux, glm),
    [
      ...linuxFrame(
        [" ┃", " ⠴ Running…   █"],
        "│ > 补充指令（Enter 排队等待发送）... │",
        glm,
      ),
      "Interrupt esc",
    ],
    linuxFrame(["❖ Worked for 15s · ↑ 36.3k"], blankLinux, glm),
    [
      "❖ Worked for 6m 39s",
      blankLinux + " file.json U",
      " │ Bypass (Cycle shift+tab) | DeepSeek-V4.1-Flash-1214-CodeAgent | Agent: Standard @ ✲ ↵ ▷ │ SESSION",
    ],
  ].map(identify);
  assert.deepEqual(
    screens.map((x) => x.phase),
    ["idle", "done", "command", "menu", "idle", "running", "done", "done"],
  );
  assert.deepEqual(
    screens.map((x) => x.model),
    [
      "w3/default",
      "w3/default",
      "w3/default",
      "",
      glm,
      glm,
      glm,
      "DeepSeek-V4.1-Flash-1214-CodeAgent",
    ],
  );
  assert.equal(
    identify(linuxFrame(["⊘ Interrupted after 5s"])).phase,
    "interrupted",
  );
  assert.equal(
    identify(linuxFrame([], "│ > 草稿 Anything I can assist you with? │"))
      .phase,
    "draft",
  );
  assert.equal(
    identify([
      ...linuxFrame(),
      blankLinux,
      "│ Default (Cycle shift+tab) | incomplete │",
    ]).phase,
    "unknown",
  );
});
test("执行终端输入超时只发一次固定通知，保留原单", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-timeout-"));
  const worker = new Agent(metadata("worker", 3, "demo", dir), () => {});
  let attempts = 0,
    closed = false;
  worker.submit = async () => {
    attempts++;
    throw new InputReadyTimeout("private-error");
  };
  const messages: string[] = [];
  const b = new Bridge(
    { ...cfg, project: dir, debug: true },
    "",
    dir,
    { ...sys, start: async () => worker },
    async (url, opt) => {
      if (opt?.method === "POST") {
        const obj = JSON.parse(String(opt.body));
        messages.push(obj.body);
        return Response.json(obj);
      }
      if (opt?.method === "PATCH") closed = true;
      return Response.json(
        String(url).includes("comments")
          ? messages.map((body) => ({ body }))
          : issue,
      );
    },
  );
  try {
    b.review = async (n, d, t) => t;
    b.queue.add([], cfg);
    b.queue.add([issue], cfg);
    await b.execute(3, "v1");
    await b.execute(3, "v1");
    assert.equal(attempts, 1);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /30 秒内未识别到空白输入框，未提交任务/);
    assert.doesNotMatch(messages[0], /private|read README|快照/);
    assert.equal(closed, false);
    assert.equal(
      b.queue.db.prepare("select status from jobs where n=3").get()?.status,
      "blocked",
    );
  } finally {
    b.queue.db.close();
    rmSync(dir, { recursive: true });
  }
});
test("first cursor skips old issues and restores queued jobs", () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-"));
  let q = new Queue(dir, sys);
  q.add([{ ...issue, number: 1 }], cfg);
  assert.equal(q.next(), undefined);
  q.add([issue, { ...issue, number: 4, pull_request: {} }], cfg);
  q.mark(3, "desktop");
  q.save(3, { phase: "active" });
  q.db.close();
  q = new Queue(dir, sys);
  assert.equal(q.next()?.n, 3);
  assert.equal(q.load(3).phase, "active");
  q.db.close();
  rmSync(dir, { recursive: true });
});
test("resume only missing parts and close after delivery", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-")),
    events: string[] = [];
  const http: typeof fetch = async (u, o) => {
    if (o?.method === "PATCH") {
      events.push("closed");
      return Response.json({ state: "closed" });
    }
    if (o?.method === "POST") {
      const b = JSON.parse(String(o.body));
      events.push(b.body);
      return Response.json(b);
    }
    return Response.json(
      String(u).includes("comments") ? [{ body: "first" }] : issue,
    );
  };
  const b = new Bridge(cfg, "", dir, sys, http);
  b.queue.save(3, {
    phase: "delivery",
    sig: hash(
      JSON.stringify([
        issue.id,
        issue.title,
        issue.body,
        "test",
        cfg.project,
        cfg.scope,
      ]),
    ),
    messages: ["first", "second"],
  });
  await b.execute(3, "v1");
  assert.deepEqual(events, ["second", "closed"]);
  b.queue.db.close();
  rmSync(dir, { recursive: true });
});
test(
  "PTY reconnect reuses the same process",
  { skip: process.platform === "win32" },
  async () => {
    const meta = metadata("manual", 0, "fixture", tmpdir()),
      a = new Agent(meta, () => {}),
      b = new Agent(meta, () => {});
    try {
      await a.connect("/bin/sh");
      const pid = a.state.pid;
      a.socket?.destroy();
      await b.connect();
      assert.equal(b.state.pid, pid);
      b.send({ op: "key", text: "echo AK-PTY-OK\r" });
      await sleep(300);
      assert.match(b.history, /AK-PTY-OK/);
    } finally {
      b.stop();
      a.stop();
    }
  },
);
test(
  "real PTYs with stub GitHub: two independent reviews, worker, final and close",
  { skip: process.platform === "win32" },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-")),
      entry = join(dir, "fixture"),
      ids: string[] = [],
      messages: string[] = [];
    writeFileSync(
      entry,
      `#!/usr/bin/env node
 process.stdin.setRawMode(true)
 function draw(s){process.stdout.write('\\x1b[2J\\x1b[H'+s+'\\r\\n│ > Anything I can assist you with?\\r\\n│ (Cycle shift+tab) | test | Agent: Standard')}
 draw('hello')
 let buf=''
 process.stdin.setEncoding('utf8')
 process.stdin.on('data',x=>{buf+=x;if(!buf.endsWith('\\r'))return
 const m=buf.match(/编号 ([a-f0-9]+)/)
 if(!m){const dir=JSON.parse(buf.split('输出目录 ')[1].split('。任务 JSON')[0]);require('fs').writeFileSync(dir+'/final.md','OK\\npassword=hidden')}
 if(m)process.stdout.write('\\x1b[2J\\x1b[H⠋ 排队中：您所有已打开窗口中共有2个消息正在排队，请稍候…\\r\\n│ > 补充指令（Enter 排队等待发送）...\\r\\n│ (Cycle shift+tab) | test | Agent: Standard')
 setTimeout(()=>draw((m?'CA'+m[1]+' PASS':'OK')+'\\r\\n❖ Worked for 1s'),m?1800:0)
 })
 `,
      { mode: 0o755 },
    );
    const system: System = {
      ...sys,
      log: console.log,
      start: async (role, n, title, cwd) => {
        const a = new Agent(metadata(role, n, title, cwd), () => {});
        if (ids.length === 0) {
          assert.equal(b.pendingIssue?.title, issue.title);
          assert.equal(b.pendingIssue?.issue, n);
          assert.equal(b.pendingIssue?.checking, true);
        } else if (role === "worker")
          assert.equal(b.pendingIssue?.checking, false);
        else assert.equal(b.pendingIssue, undefined);
        ids.push(role);
        return a.connect(entry);
      },
    };
    const http: typeof fetch = async (u, opt) => {
      if (opt?.method === "POST") {
        const b = JSON.parse(String(opt.body));
        messages.push(b.body);
        return Response.json(b);
      }
      if (opt?.method === "PATCH") {
        messages.push("closed");
        return Response.json({ state: "closed" });
      }
      return Response.json(String(u).includes("comments") ? [] : issue);
    };
    const b = new Bridge({ ...cfg, project: dir }, "", dir, system, http);
    try {
      await b.execute(3, "v1");
      assert.deepEqual(ids, ["review", "worker", "review"]);
      assert.equal(b.pendingIssue, undefined);
      assert.match(messages[0], /^入站审查排队中/);
      assert.match(messages[1], /^出站审查排队中/);
      assert.match(messages[2], /OK\n\[已脱敏\]/);
      assert.equal(messages[3], "closed");
      assert.equal(messages.length, 4);
    } finally {
      b.queue.db.close();
      rmSync(dir, { recursive: true });
    }
  },
);
test("closing an Issue cancels work during independent review", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-"));
  let count = 0;
  const http: typeof fetch = async () =>
    Response.json({ ...issue, state: count++ ? "closed" : "open" });
  const b = new Bridge({ ...cfg, poll: 0.05 }, "", dir, sys, http);
  b.review = async (n, dir, text, signal) =>
    new Promise((_, fail) =>
      signal.addEventListener("abort", () => fail(signal.reason)),
    );
  b.queue.add([], cfg);
  b.queue.add([issue], cfg);
  await b.execute(3, "v1");
  assert.equal(
    b.queue.db.prepare("select status from jobs where n=3").get()?.status,
    "cancelled",
  );
  b.queue.db.close();
  rmSync(dir, { recursive: true });
});

test("GitHub diagnostics classify network errors without exposing request data", () => {
  for (const [code, label] of [
    ["ERR_NAME_NOT_RESOLVED", "DNS"],
    ["ERR_PROXY_CONNECTION_FAILED", "代理"],
    ["ERR_CERT_AUTHORITY_INVALID", "证书"],
    ["ERR_CONNECTION_TIMED_OUT", "超时"],
  ]) {
    const msg = networkFailure(new Error("net::" + code + " Bearer sensitive"));
    assert.ok(msg.includes(label) && msg.includes(code));
    assert.ok(!msg.includes("sensitive"));
  }
  assert.ok(
    !networkFailure(new Error("invalid header Bearer sensitive")).includes(
      "sensitive",
    ),
  );
});

test("review defaults and editable policies", () => {
  const old = settings({});
  assert.equal(old.review_in && old.review_out, true);
  assert.equal(
    settings({ ...cfg, prompt_in: " " }).prompt_in,
    defaults.prompt_in,
  );
  assert.throws(() => settings({ ...cfg, prompt_out: "x".repeat(2001) }));
  assert.throws(() => settings({ ...cfg, review_in: "false" }));
  assert.equal(scrub("AK29-R7"), "AK29-R7");
});
test("review toggles independently route requests and keep local redaction", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-review-"));
  const prompts: string[] = [];
  const system = {
    ...sys,
    start: async () =>
      ({
        state: { phase: "done" },
        screen: "",
        stop() {},
        async submit(this: { screen: string }, prompt: string) {
          prompts.push(prompt);
          this.screen = "CA" + prompt.match(/编号 ([a-f0-9]+)/)![1] + " PASS";
        },
      }) as unknown as Agent,
  };
  const custom = settings({
    ...cfg,
    prompt_in: "in-rule\nline",
    prompt_out: "out-rule",
  });
  const b = new Bridge(custom, "", dir, system);
  const signal = new AbortController().signal;
  try {
    for (const input of [false, true])
      for (const output of [false, true]) {
        custom.review_in = input;
        custom.review_out = output;
        prompts.length = 0;
        assert.equal(await b.review(1, "in", "hello", signal), "hello");
        assert.equal(await b.review(1, "out", "AK29-R7", signal), "AK29-R7");
        if (!output)
          assert.equal(
            await b.review(1, "out", "password=hidden", signal),
            "[已脱敏]",
          );
        assert.equal(prompts.length, Number(input) + Number(output));
        assert.equal(
          prompts.some((p) => p.includes("in-rule\\nline")),
          input,
        );
        assert.equal(
          prompts.some((p) => p.includes("out-rule")),
          output,
        );
      }
  } finally {
    b.queue.db.close();
    rmSync(dir, { recursive: true });
  }
});
test("进度间隔独立于接单轮询，旧配置默认 60 秒", () => {
  assert.equal(restoreConfig({ poll: 15 }).progress_interval, 60);
  for (const seconds of [10, 30, 90, 3600])
    assert.equal(
      settings({ ...cfg, progress_interval: seconds }).progress_interval,
      seconds,
    );
  for (const seconds of [0, 9, 12.5, 3601])
    assert.throws(
      () => settings({ ...cfg, progress_interval: seconds }),
      /进度上报间隔/,
    );
});
test("按时间交错显示终端活动，历史单行、最新可见段落完整，重复工具分开", () => {
  const a = new Activity();
  const long = "step " + "x".repeat(480);
  const lines = [
    "▸Thought: " + long,
    '▸✦ Bash (python .cac/remote_exec.py vm2 "docker cp /private target")',
    "▸Thought: test",
    '▸✦ Bash (python .cac/remote_exec.py vm2 "docker exec -d instance sh -c …")',
    '▸✦ Bash (python .cac/remote_exec.py vm2 "docker exec -d instance sh -c …")',
    "▸ ▾Thought: Thought: verify…",
    "   verify " + long,
    "   next row",
    "   ▸ Read file.md",
    "   private output",
  ];
  a.capture(lines, true, 1000);
  a.capture(lines, true, 1500);
  assert.equal(a.actions.length, 7);
  const state = new Agent(metadata("worker", 3, "demo", tmpdir()), () => {})
    .state;
  Object.assign(state, { actions: a.actions, latest: a.latest });
  const summary = progressReport("30 秒", state, 0, true, 4000);
  assert.match(
    summary,
    /30 秒.*Thought: step.*remote_exec\.py → docker cp.*Thought: test.*docker exec … sh.*verify.*next row.*file.md/s,
  );
  assert.equal(summary.split(long).length, 2);
  assert.equal(summary.split("docker exec").length, 3);
  assert.doesNotMatch(summary, /private|vm2|instance/);
  assert.doesNotMatch(
    progressReport("30 秒", state, 0, false),
    /Thought|verify|step/,
  );
  a.capture([...lines.slice(3), "▸ Bash (sleep 5)"], true, 2000);
  assert.equal(a.actions.length, 8);
  assert.match(a.actions.at(-1)!.detail, /sleep 5s/);
});
test("progress summarizes new public steps and only safe terminal headers", () => {
  assert.equal(toolHeader("    Read output.txt"), undefined);
  assert.equal(
    toolHeader("▸ Bash (codeagent -version)")?.detail,
    "Bash · codeagent -version",
  );
  assert.equal(toolHeader("   ▸ Thought: Read private.md"), undefined);
  assert.equal(
    toolHeader('   ▸ ✦ Bash (ls -la "C:/Users/name")    2.1s   [Expand Ctrl+O]')
      ?.detail,
    "Bash · ls -la · 2.1s",
  );
  assert.equal(
    toolHeader('   ▸ Glob "**/*" in C:/Users/name')?.detail,
    "Glob · **/*",
  );
  assert.equal(
    toolHeader("   → Read C:\\Users\\name\\README.md")?.detail,
    "Read · README.md",
  );
});
test("visible CodeAgent activity expands once, respects opt-out, isolates tool and input rows", () => {
  const a = new Activity();
  const compact = [" ▸ Thought: brief…    1.1s  [Expand Ctrl+O]"];
  assert.equal(a.capture(compact, false), false);
  assert.equal(a.latest, undefined);
  assert.equal(a.capture(compact, true), true);
  assert.equal(a.capture(compact, true), false);
  const lines = [
    " ▾ ✦ Thought: brief…   [Collapse Ctrl+O]",
    "   sample status",
    "   password=hidden",
    "   ▸ Bash (ls -la)  2.1s  [Collapse Ctrl+O]",
    "   tool output",
    " │ > private",
  ];
  assert.equal(a.capture(lines, true, 1000), false);
  const state = new Agent(metadata("worker", 3, "demo", tmpdir()), () => {})
    .state;
  Object.assign(state, { actions: a.actions, latest: a.latest });
  const text = progressReport("1 分钟", state, 0, true, 61000);
  assert.match(text, /sample status/);
  assert.match(text, /60 秒前/);
  assert.match(text, /Bash · ls -la · 2.1s/);
  assert.doesNotMatch(text, /hidden|tool output|private/);
  assert.doesNotMatch(
    progressReport("1 分钟", state, 0, false),
    /sample status/,
  );
  assert.equal(visibleActivity([" ▸ Read example.py"]), undefined);
  assert.equal(
    visibleActivity([" ▸ Thought: " + "a".repeat(400)])?.excerpt.length,
    400,
  );
  const b = new Activity();
  assert.equal(b.capture(lines, true), false);
  assert.equal(b.capture(compact, true), false);
});
test(
  "30 秒进度独立触发，保留新操作，脱敏并发送最终答复",
  { timeout: 8000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-progress-"));
    const messages: string[] = [];
    const worker = new Agent(metadata("worker", 3, "demo", dir), () => {});
    Object.assign(worker.state, {
      phase: "running",
      label: "运行中",
      actions: [
        { seq: 1, detail: "old.py" },
        { seq: 2, detail: "Read · README.md" },
      ],
    });
    worker.state.latest = { text: "读取文档完成", at: Date.now() };
    writeFileSync(join(dir, "final.md"), "AK29-R7\npassword=hidden");
    const b = new Bridge(
      { ...cfg, progress_interval: 30, review_in: false, review_out: false },
      "",
      dir,
      { ...sys, find: () => worker },
      async (u, opt) => {
        if (opt?.method === "POST") {
          const obj = JSON.parse(String(opt.body));
          messages.push(obj.body);
          worker.state.phase = "done";
          return Response.json(obj);
        }
        if (opt?.method === "PATCH") return Response.json({ state: "closed" });
        return Response.json(String(u).includes("comments") ? [] : issue);
      },
    );
    try {
      b.queue.save(3, {
        phase: "active",
        started: Date.now() - 31000,

        toolSeq: 1,
        id: worker.meta.id,
        folder: dir,
      });
      await b.execute(3, "v1");
      assert.equal(messages.length, 2);
      assert.match(messages[0], /进度 · 30 秒/);
      assert.match(messages[0], /读取文档完成/);
      assert.match(messages[0], /Read · README.md/);
      assert.match(messages[1], /AK29-R7/);
      assert.doesNotMatch(messages.join(""), /之前|old.py|hidden/);
    } finally {
      b.queue.db.close();
      rmSync(dir, { recursive: true });
    }
  },
);

for (const scenario of [
  "接管中完成",
  "交还后完成",
  "临时对话先结束",
  "交还后继续报进度",
]) {
  test("人工接管 · " + scenario, { timeout: 12000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-manual-"));
    const worker = new Agent(metadata("worker", 3, "demo", dir), () => {});
    const messages: string[] = [];
    let closed = 0;
    const missing = scenario === "临时对话先结束";
    const returned = scenario === "交还后继续报进度";
    Object.assign(worker.state, {
      manual: !returned,
      phase: missing ? "done" : returned ? "idle" : "running",
      label: returned ? "等待输入" : "运行中",
      latest: { text: "private-input", at: Date.now() },
    });
    const b = new Bridge(
      {
        ...cfg,
        review_in: false,
        review_out: false,
        debug: false,
        show_thought: true,
      },
      "",
      dir,
      { ...sys, find: () => worker },
      async (u, opt) => {
        if (opt?.method === "POST") {
          const obj = JSON.parse(String(opt.body));
          messages.push(obj.body);
          if (messages.length === 1) {
            if (scenario !== "接管中完成") worker.state.manual = false;
            writeFileSync(join(dir, "final.md"), "TASK-OK\npassword=hidden");
            worker.state.phase = "done";
          }
          return Response.json(obj);
        }
        if (opt?.method === "PATCH") {
          closed++;
          return Response.json({ state: "closed" });
        }
        return Response.json(String(u).includes("comments") ? [] : issue);
      },
    );
    try {
      b.queue.save(3, {
        phase: "active",
        started: Date.now() - 61000,
        id: worker.meta.id,
        folder: dir,
        hadTakeover: returned,
      });
      await b.execute(3, "v1");
      assert.equal(messages.length, 2);
      assert.match(messages[0], returned ? /等待输入/ : /人工接管中/);
      if (missing) assert.match(messages[0], /等待任务 final.md/);
      if (!returned) assert.doesNotMatch(messages.join(""), /private-input/);
      assert.match(messages[1], /TASK-OK/);
      assert.doesNotMatch(messages[1], /hidden/);
      assert.equal(closed, 1);
    } finally {
      b.queue.db.close();
      rmSync(dir, { recursive: true });
    }
  });
}

for (const stage of ["入站", "进度", "最终答复"])
  test(stage + "审查异常只报固定通知，不能泄漏内容或递归审查", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-fail-"));
    const worker = new Agent(metadata("worker", 3, "demo", dir), () => {});
    Object.assign(worker.state, {
      phase: "running",
      latest: { text: "private-progress", at: Date.now() },
    });
    const messages: string[] = [];
    let checks = 0,
      closed = false;
    const b = new Bridge(
      cfg,
      "",
      dir,
      { ...sys, find: () => worker },
      async (url, opt) => {
        if (opt?.method === "POST") {
          const obj = JSON.parse(String(opt.body));
          messages.push(obj.body);
          worker.state.phase = "done";
          return Response.json(obj);
        }
        if (opt?.method === "PATCH") {
          closed = true;
          return Response.json({ state: "closed" });
        }
        return Response.json(
          String(url).includes("comments")
            ? messages.map((body) => ({ body }))
            : issue,
        );
      },
    );
    try {
      b.queue.add([], cfg);
      b.queue.add([issue], cfg);
      const result = stage === "进度" ? "approved" : "private-result";
      writeFileSync(join(dir, "final.md"), result);
      if (stage === "进度")
        b.queue.save(3, {
          phase: "active",
          started: Date.now() - 61000,
          id: worker.meta.id,
          folder: dir,
        });
      if (stage === "最终答复")
        b.queue.save(3, { phase: "ready", folder: dir, digest: hash(result) });
      b.review = async (n, d, t) => {
        if (++checks === 1) throw Error("private-failure");
        return t;
      };
      await b.execute(3, "v1");
      assert.match(messages[0], new RegExp(stage + "审查失败"));
      assert.doesNotMatch(messages.join(""), /private|read README/);
      assert.equal(closed, stage === "进度");
      assert.equal(checks, stage === "进度" ? 2 : 1);
      assert.equal(messages.length, checks);
      if (stage === "进度") assert.match(messages[1], /approved/);
      else {
        assert.equal(
          b.queue.db.prepare("select status from jobs where n=3").get()?.status,
          "blocked",
        );
        await b.execute(3, "v1");
        assert.equal(messages.length, 1);
        assert.equal(checks, 1);
      }
    } finally {
      b.queue.db.close();
      rmSync(dir, { recursive: true });
    }
  });
test(
  "worker PTY expands folded activity exactly once",
  { skip: process.platform === "win32", timeout: 12000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-expand-"));
    const entry = join(dir, "fixture");
    writeFileSync(
      entry,
      `#!/usr/bin/env node
 process.stdin.setRawMode(true);
 const draw=t=>process.stdout.write('\\x1b[2J\\x1b[H'+t);
 draw('│ > Anything I can assist you with?\\r\\n│ (Cycle shift+tab) | test | Agent: Standard');
 let count=0;
 process.stdin.on('data',x=>{
  if(x.includes(13))draw(' ▸ Thought: brief  [Expand Ctrl+O]\\r\\n Running… (1s)\\r\\n Interrupt esc');
  if(x.includes(15))draw(' ▾ Thought: brief  [Collapse Ctrl+O]\\r\\n   expanded '+(++count)+'\\r\\n Running… (2s)\\r\\n Interrupt esc');
 });
 `,
      { mode: 0o755 },
    );
    const w = new Agent(metadata("worker", 3, "fixture", dir), () => {});
    try {
      await w.connect(entry);
      await w.submit("test", AbortSignal.timeout(6000));
      for (let i = 0; i < 30 && !w.state.latest?.text.includes("expanded"); i++)
        await sleep(100);
      assert.equal(w.state.latest?.text, "expanded 1");
      const frame = await w.capture(AbortSignal.timeout(4000));
      assert.equal(frame.lines.length, frame.rows);
      assert.match(frame.lines.join("\n"), /expanded 1/);
      assert.doesNotMatch(frame.lines.join("\n"), /Anything I can assist/);
      assert.match(w.history, /Anything I can assist/);
    } finally {
      w.stop();
      rmSync(dir, { recursive: true });
    }
  },
);

function checkDispatchRules(doc: string) {
  assert.match(doc, /什么时候需要本地 Agent/);
  assert.match(doc, /每 60 秒上报进度/);
  assert.match(doc, /派单后必须持续跟踪/);
  assert.match(doc, /sleep.*60 秒.*所有未结束/);
  assert.doesNotMatch(doc, /按用户要求等待时/);
  assert.match(doc, /默认由 GPT 负责方案设计、项目源码修改与提交/);
  assert.match(doc, /除非用户明确授权本地 Agent 改源码/);
  assert.match(doc, /默认不修改项目源码/);
  assert.match(doc, /不同 Agent 并行执行/);
  assert.match(
    doc,
    /Windows 本机和 Linux 容器合计尽量保持同时活跃的 Agent 不超过 3 个/,
  );
  assert.match(doc, /执行和审查会话，空闲监听不计入/);
  assert.match(doc, /优先分批派发/);
}

test("online issue and heartbeat reused across clean exits, export gated on successful polling", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-online-"));
  const user = { login: "listener" };
  let status: any,
    pulse: any,
    created = 0,
    beats = 0;
  const http: typeof fetch = async (u, opt) => {
    const url = new URL(String(u)),
      p = url.pathname.split("/issues").at(-1)!;
    const body = JSON.parse(String(opt?.body || "{}"));
    if (url.pathname === "/user") return Response.json(user);
    if (p === "" && opt?.method === "POST") {
      created++;
      status = {
        user,
        number: 9,
        state: "open",
        title: body.title,
        body: null,
      };
      return Response.json(status);
    }
    if (!p) return Response.json(status ? [status] : []);
    if (p === "/9") {
      Object.assign(status, body);
      return Response.json(status);
    }
    if (p === "/9/comments" && opt?.method === "GET")
      return Response.json(pulse ? [pulse] : []);
    if (p === "/9/comments" && opt?.method === "POST") beats++;
    if (p === "/9/comments" || p === "/comments/42") {
      pulse = { id: 42, user, body: body.body };
      return Response.json(pulse);
    }
    throw Error("unexpected " + p);
  };
  try {
    for (let i = 0; i < 2; i++) {
      const b = new Bridge(
        { ...cfg, project: dir, prompt_in: "custom private" },
        "private-value",
        dir,
        sys,
        http,
      );
      assert.throws(() => b.exportSkill());
      b.start();
      for (let x = 0; x < 20 && !b.canExport; x++) await sleep(50);
      const content = b.exportSkill();
      checkDispatchRules(content);
      assert.match(content, /每 10 秒轮询接单/);
      assert.match(content, /每 10 分钟更新/);
      assert.match(content, /1800 秒/);
      assert.match(content, /小而明确/);
      assert.match(content, /GPT 可主动终止/);
      assert.match(content, /Debug 单屏快照已关闭/);
      assert.equal(settings({ ...cfg, poll: 5 }).poll, 5);
      assert.ok(
        content.includes("demo/repo/issues/9") &&
          content.includes("## CodeAgent correct v1"),
      );
      assert.ok(
        !content.includes("private-value") &&
          !content.includes("custom private") &&
          !content.includes(dir),
      );
      assert.equal(status.title, statusTitle(cfg));
      assert.ok(!status.title.includes(cfg.tag));
      assert.equal(status.state, "open");
      assert.equal(b.queue.next(), undefined);
      if (i) b.stop();
      else await b.shutdown();
      assert.throws(() => b.exportSkill());
      for (let x = 0; x < 30 && b.listening; x++) await sleep(50);
      assert.equal(status.state, "closed");
    }
    assert.equal(created, 1);
    assert.equal(beats, 1);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
const comment = {
  id: 44,
  created_at: "t",
  updated_at: "t",
  user: { login: "test" },
  body: "## CodeAgent correct v1\n\nread README only",
};
test("controls require original author, exact syntax and an unedited comment", () => {
  assert.equal(controlCommand(comment, "TEST")?.text, "read README only");
  assert.equal(controlCommand(comment, "other"), undefined);
  assert.equal(
    controlCommand({ ...comment, updated_at: "later" }, "test"),
    undefined,
  );
  assert.equal(
    controlCommand({ ...comment, body: "## CodeAgent pause v1" }, "test")?.text,
    "",
  );
  for (const body of [
    "ordinary comment",
    "> " + comment.body,
    comment.body + "\x1b",
    comment.body.repeat(500),
  ])
    assert.equal(controlCommand({ ...comment, body }, "test"), undefined);
});
for (const simple of [false, true])
  test(
    simple
      ? "原 Issue 暂停后只发继续指令，保留原进程和目录"
      : "live worker double Esc without an English hint, confirmed pause and same-session correction via mock GitHub",
    { skip: process.platform === "win32", timeout: 22000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "ak-control-"));
      const follow = simple
        ? { ...comment, body: "## CodeAgent continue v1" }
        : comment;
      const entry = join(dir, "fixture");
      writeFileSync(
        entry,
        `#!/usr/bin/env node
 process.stdin.setRawMode(true);
 function draw(t){process.stdout.write('\\x1b[2J\\x1b[H'+t+'\\r\\n│ > Anything I can assist you with?\\r\\n│ (Cycle shift+tab) | test | Agent: Standard')}
 draw("hello");
 let esc=0,buf="",first=0;
 process.stdin.on("data",x=>{
  if(x.length===1&&x[0]===27){if(++esc===1)first=Date.now();else if(esc===2 && Date.now()-first>=900)draw(${simple ? '"ready"' : '"⊘ Interrupted after 2s"'});return;}
  buf+=x;
  if(!buf.endsWith("\\r"))return;
  if(!esc)draw(" Running… (1s)\\r\\n Interrupt esc");
  else if(esc===2&&buf.includes("read README")&&buf.includes("不得通过检索会话记录")&&buf.includes(${simple ? '"从暂停处继续"' : '"read README only"'})){
   const dir=${simple ? JSON.stringify(dir) : 'JSON.parse(buf.split("新输出目录 ")[1].split("。原项目范围")[0])'};
   require("fs").writeFileSync(dir+"/final.md","corrected");
   draw("❖ Worked for 1s");
  }
  buf="";
 });
 `,
        { mode: 0o755 },
      );
      const actor = new Agent(metadata("worker", 3, "demo", dir), () => {});
      const messages: string[] = [];
      const comments: any[] = [
        { ...comment, id: 43, body: "## CodeAgent pause v1" },
      ];
      const b = new Bridge(
        { ...cfg, project: dir, poll: 0.2 },
        "",
        dir,
        { ...sys, find: () => actor },
        async (u, opt) => {
          if (opt?.method === "POST") {
            const obj = JSON.parse(String(opt.body));
            messages.push(obj.body);
            if (messages.length === 1) comments.push(follow);
            return Response.json(obj);
          }
          if (opt?.method === "PATCH")
            return Response.json({ state: "closed" });
          if (String(u).endsWith("/comments/44")) return Response.json(follow);
          return Response.json(
            String(u).includes("comments")
              ? comments
              : { ...issue, comments: comments.length },
          );
        },
      );
      let reviews: string[] = [];
      b.review = async (n, d, t) => {
        reviews.push(d);
        return t;
      };
      try {
        await actor.connect(entry);
        await actor.submit("initial", AbortSignal.timeout(6000));
        b.queue.save(3, {
          phase: "active",
          run: uid(),
          started: Date.now(),
          id: actor.meta.id,
          folder: dir,
        });
        await b.execute(3, "v1");
        assert.match(messages[0], /已暂停/);
        assert.match(messages[1], /已在原会话/);
        assert.match(messages[2], /^corrected/);
        assert.deepEqual(reviews, simple ? ["out"] : ["in", "out"]);
      } finally {
        actor.stop();
        b.queue.db.close();
        rmSync(dir, { recursive: true });
      }
    },
  );
test("failed heartbeat keeps export disabled and shutdown closes the status issue", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-no-pulse-"));
  const user = { login: "listener" };
  const item = {
    number: 70,
    title: statusTitle(cfg),
    body: null,
    state: "open",
    user,
  };
  const b = new Bridge(cfg, "token", dir, sys, async (u, o) => {
    const p = new URL(String(u)).pathname.split("/issues").at(-1);
    if (p === "/user") return Response.json(user);
    if (p === "/70/comments" && o?.method === "POST")
      return Response.json({}, { status: 403 });
    if (p === "/70/comments") return Response.json([]);
    if (p === "/70") {
      if (o?.method === "PATCH") item.state = "closed";
      return Response.json(item);
    }
    return Response.json([item]);
  });
  try {
    b.start();
    for (let i = 0; i < 30 && !b.message.includes("403"); i++) await sleep(40);
    assert.match(b.message, /403/);
    assert.throws(() => b.exportSkill());
    await b.shutdown();
    assert.equal(item.state, "closed");
  } finally {
    for (let i = 0; i < 20 && b.listening; i++) await sleep(50);
    rmSync(dir, { recursive: true });
  }
});

test("heartbeat waits ten minutes and expires after three missed updates", async (t) => {
  let now = 2000000,
    writes = 0;
  t.mock.method(Date, "now", () => now);
  const user = { login: "listener" };
  const issue = { number: 9, title: statusTitle(cfg), state: "open", user };
  const status = new Presence(cfg, async (path) => {
    if (path === "/user") return user;
    if (path.startsWith("?")) return [issue];
    if (path === "/9") return issue;
    if (path.startsWith("/9/comments?")) return [];
    assert.equal(path, writes ? "/comments/42" : "/9/comments");
    writes++;
    return { id: 42, user };
  });
  await status.online();
  now += 599999;
  await status.online();
  assert.equal(writes, 1);
  now++;
  await status.online();
  assert.equal(writes, 2);
  now += 1800000;
  assert.equal(status.fresh, false);
});

test(
  "人工停止终止指定执行进程，重启只补发关闭请求，不重放任务",
  { skip: process.platform === "win32", timeout: 12000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-cancel-"));
    const actor = new Agent(metadata("worker", 3, "demo", dir), () => {});
    const comments: { body: string }[] = [];
    let attempts = 0;
    const http: typeof fetch = async (u, opt) => {
      if (opt?.method === "POST") {
        const data = JSON.parse(String(opt.body));
        comments.push(data);
        return Response.json(data);
      }
      if (opt?.method === "PATCH") {
        assert.deepEqual(JSON.parse(String(opt.body)), {
          state: "closed",
          state_reason: "not_planned",
        });
        if (++attempts === 1) throw Error("offline");
        return Response.json({ state: "closed" });
      }
      return Response.json(String(u).includes("comments") ? comments : issue);
    };
    const system = {
      ...sys,
      find: (id: string) => (id === actor.meta.id ? actor : undefined),
    };
    let b = new Bridge(cfg, "", dir, system, http);
    try {
      await actor.connect("/bin/sh");
      b.queue.add([], cfg);
      b.queue.add([issue], cfg);
      b.queue.save(3, {
        phase: "active",
        id: actor.meta.id,
        run: uid(),
        started: Date.now(),
        folder: dir,
      });
      const executing = b.execute(3, "v1");
      await sleep(100);
      b.manualStop(actor);
      await executing;
      await b.syncStops();
      assert.equal(actor.closed, true);
      assert.equal(comments.length, 1);
      assert.match(comments[0].body, /人工停止/);
      assert.equal(attempts, 1);
      b.queue.db.close();
      b = new Bridge(cfg, "", dir, system, http);
      assert.equal(b.queue.next(), undefined);
      await b.syncStops();
      await b.syncStops();
      assert.equal(comments.length, 1);
      assert.equal(attempts, 2);
      assert.equal(
        b.queue.db.prepare("select status from jobs where n=3").get()?.status,
        "cancelled",
      );
    } finally {
      actor.stop();
      b.queue.db.close();
      rmSync(dir, { recursive: true });
    }
  },
);
test("人工停止入站审查时，任务不再执行或发布审查失败", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-cancel-review-"));
  const review = new Agent(metadata("review", 3, "入站", dir), () => {});
  review.stop = () => {
    review.closed = true;
  };
  const events: string[] = [];
  const b = new Bridge(cfg, "", dir, sys, async (u, opt) => {
    if (opt?.method === "POST") {
      const data = JSON.parse(String(opt.body));
      events.push(data.body);
      return Response.json(data);
    }
    if (opt?.method === "PATCH") {
      events.push("closed");
      return Response.json({ state: "closed" });
    }
    return Response.json(String(u).includes("comments") ? [] : issue);
  });
  b.review = async (n, dir, text, signal) => {
    b.manualStop(review);
    signal.throwIfAborted();
    return text;
  };
  try {
    b.queue.add([], cfg);
    b.queue.add([issue], cfg);
    await b.execute(3, "v1");
    await b.syncStops();
    assert.ok(review.closed);
    assert.equal(events.length, 2);
    assert.match(events[0], /人工停止/);
    assert.equal(events[1], "closed");
  } finally {
    b.queue.db.close();
    rmSync(dir, { recursive: true });
  }
});

test(
  "首次 Esc 延迟 750 ms 才确认暂停时不会多按一次",
  { skip: process.platform === "win32", timeout: 12000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-delay-"));
    const entry = join(dir, "fixture");
    writeFileSync(
      entry,
      `#!/usr/bin/env node
 process.stdin.setRawMode(true);
 function draw(t){process.stdout.write('\\x1b[2J\\x1b[H'+t+'\\r\\n│ > Anything I can assist you with?\\r\\n│ (Cycle shift+tab) | test | Agent: Standard')}
 draw("hello");
 let presses=0;
 process.stdin.on("data",x=>{
  if(x.length===1&&x[0]===27){
    if(++presses===1)setTimeout(()=>draw("⊘ Interrupted after 2s"),750);
    else draw("unexpected second key");
  } else if(x.includes(13))draw(" Running… (1s)\\r\\n Interrupt esc");
 });
 `,
      { mode: 0o755 },
    );
    const actor = new Agent(metadata("worker", 3, "demo", dir), () => {});
    try {
      await actor.connect(entry);
      const signal = AbortSignal.timeout(10000);
      await actor.submit("initial", signal);
      for (let i = 0; i < 30 && actor.state.phase !== "running"; i++)
        await sleep(100);
      assert.equal(await actor.pauseForControl(signal), true);
      assert.doesNotMatch(actor.history, /unexpected second key/);
      assert.ok(actor.state.changes.some((l) => l.includes("取消第二次 Esc")));
    } finally {
      actor.stop();
      rmSync(dir, { recursive: true });
    }
  },
);

test("Debug snapshots show one current screen on progress and last final part only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-debug-"));
  const actor = new Agent(metadata("worker", 3, "debug", dir), () => {});
  actor.state.phase = "running";
  actor.history = "old-page";
  let captures = 0;
  actor.capture = async () => ({
    at: new Date().toISOString(),
    cols: 142,
    rows: 5,
    x: 1,
    y: 2,
    lines: [
      "   current-" + ++captures,
      "",
      "password=hidden",
      "~~~",
      "end of screen",
    ],
  });
  const comments: string[] = [];
  const b = new Bridge(
    { ...cfg, debug: true, review_out: false },
    "",
    dir,
    { ...sys, find: () => actor },
    async (url, opt) => {
      if (opt?.method === "POST") {
        const m = JSON.parse(String(opt.body));
        comments.push(m.body);
        actor.state.phase = "done";
        return Response.json(m);
      }
      if (opt?.method === "PATCH") return Response.json({ state: "closed" });
      return Response.json(String(url).includes("comments") ? [] : issue);
    },
  );
  try {
    writeFileSync(
      join(dir, "final.md"),
      "a".repeat(8200) + "\n" + "b".repeat(500),
    );
    b.queue.save(3, {
      phase: "active",
      id: actor.meta.id,
      started: Date.now() - 61000,
      folder: dir,
    });
    await b.execute(3, "v1");
    assert.equal(captures, 2);
    assert.equal(comments.length, 3);
    assert.match(comments[0], /   current-1\n\n\[已脱敏\]/);
    assert.doesNotMatch(comments[1], /Debug/);
    assert.match(comments[2], /current-2/);
    assert.match(comments[2], /~~~~text/);
    assert.doesNotMatch(comments.join(""), /hidden|old-page/);
  } finally {
    b.queue.db.close();
    rmSync(dir, { recursive: true });
  }
});
test("closed issue found by list poll stops paused worker immediately", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-close-"));
  const actor = new Agent(metadata("worker", 3, "paused", dir), () => {});
  actor.state.phase = "interrupted";
  let stopped = false;
  actor.stop = () => {
    stopped = true;
    actor.closed = true;
  };
  const b = new Bridge(
    cfg,
    "",
    dir,
    { ...sys, find: () => actor },
    async (url, opt) => {
      assert.equal(opt?.method, "GET");
      return Response.json(
        String(url).includes("?state")
          ? [{ ...issue, state: "closed" }]
          : issue,
      );
    },
  );
  try {
    b.presence.online = async () => {};
    b.queue.add([], cfg);
    b.queue.add([issue], cfg);
    b.queue.save(3, {
      phase: "active",
      id: actor.meta.id,
      started: Date.now(),
      paused: true,
    });
    const job = b.execute(3, "v1");
    await sleep(50);
    await b.poll();
    assert.ok(stopped);
    await job;
    assert.equal(
      b.queue.db.prepare("select status from jobs where n=3").get()?.status,
      "cancelled",
    );
    assert.deepEqual(b.queue.load(3), {});
  } finally {
    b.queue.db.close();
    rmSync(dir, { recursive: true });
  }
});

import { command, installation, parseVersion } from "./codeagent";
test("保留项目目录，忽略旧执行和审查入口", () => {
  const c = settings({ ...cfg, agent: "missing", review_agent: "other" });
  assert.equal(c.project, cfg.project);
  assert.ok(!("agent" in c || "review_agent" in c));
  assert.ok(
    missingForWatch(defaults, false).includes("项目目录（CodeAgent 启动目录）"),
  );
});
test("CodeAgent 版本与 Windows 带空格的启动路径", async () => {
  assert.equal(
    parseVersion("\x1b[32mCodeAgent v1.2616.02\x1b[0m"),
    "1.2616.02",
  );
  assert.equal(parseVersion("1.2615.02.05 (CodeAgentCLI)"), "1.2615.02.05");
  assert.throws(() => parseVersion("1.2615.02.05.7"));
  assert.throws(() => parseVersion("127.0.0.1"));
  assert.throws(() => parseVersion("not installed"));
  const path = "C:\\Program Files\\codeagent.cmd";
  assert.equal(
    (await command(path, "version", true)).args,
    '/d /v:off /s /c ""' + path + '" --version"',
  );
  assert.equal(
    (await command(path, "review", true)).args,
    '/d /v:off /s /c ""' + path + '""',
  );
  assert.deepEqual((await command("codeagent.exe", "version", true)).args, [
    "--version",
  ]);
});
test("Windows 执行和手动会话使用 Bypass，独立审查与版本检测不继承", async () => {
  const flag = "--dangerously-skip-permissions";
  const dir = mkdtempSync(join(tmpdir(), "ak pwsh "));
  const old = process.env.PATH;
  try {
    writeFileSync(join(dir, "pwsh.exe"), "");
    process.env.PATH = dir;
    for (const role of ["worker", "manual", "review", "version"] as const) {
      const args =
        role === "version" ? ["--version"] : role === "review" ? [] : [flag];
      assert.deepEqual((await command("codeagent.exe", role, true)).args, args);
      const ps = join(dir, "codeagent.ps1");
      assert.deepEqual((await command(ps, role, true)).args, [
        "-NoLogo",
        "-NoProfile",
        "-File",
        ps,
        ...args,
      ]);
      for (const ext of ["cmd", "bat"]) {
        const path = join(dir, "codeagent." + ext);
        assert.equal(
          (await command(path, role, true)).args,
          '/d /v:off /s /c ""' +
            path +
            '"' +
            (args.length ? " " + args[0] : "") +
            '"',
        );
      }
    }
  } finally {
    if (old === undefined) delete process.env.PATH;
    else process.env.PATH = old;
    rmSync(dir, { recursive: true, force: true });
  }
});
test("失败后手动重试，设置、监听与多个会话只检测一次", async () => {
  const dir = mkdtempSync(join(tmpdir(), "codeagent test "));
  try {
    const check = installation(dir);
    await assert.rejects(check(), /PATH/);
    const win = process.platform === "win32";
    const entry = join(dir, win ? "codeagent.cmd" : "codeagent");
    writeFileSync(
      entry,
      win
        ? '@echo off\r\nif not "%1"=="--version" exit /b 1\r\necho 1.2616.02 1>&2\r\n'
        : '#!/bin/sh\n[ "$1" = --version ] || exit 1\necho 1.2616.02 >&2\n',
      { mode: 0o755 },
    );
    await assert.rejects(check(), /PATH/);
    const first = check(true);
    assert.equal(check(), first);
    assert.deepEqual(await first, { entry, version: "1.2616.02" });
    rmSync(entry);
    assert.equal(check(true), first);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
import {
  endpoint,
  HostKey,
  probe,
  remoteFiles,
  Remote,
  containerFailure,
  sshFailure,
} from "./remote";
import { Server as SSHServer } from "ssh2";
import { generateKeyPairSync } from "node:crypto";
import { spawn as child } from "node:child_process";
import { symlinkSync } from "node:fs";

test("多 Agent 分离队列、在线标记，拒绝一单多投", () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-multi-"));
  const c = settings(
    { ...cfg, tag: "[gpu]", project: "/workspace/remote" },
    true,
  );
  const a = new Bridge(cfg, "", dir, sys),
    b = new Bridge(c, "", dir, sys);
  try {
    assert.notEqual(statusTitle(cfg), statusTitle(c));
    const both = { ...issue, number: 4, title: "[local] [gpu] duplicate" };
    const only = { ...issue, number: 5, title: "[gpu] other" };
    for (const listener of [a, b]) {
      listener.queue.add([], listener.cfg);
      listener.queue.add([both, issue, only], listener.cfg);
      assert.throws(() => parseIssue(both, listener.cfg));
    }
    assert.equal(a.queue.next()?.n, 3);
    assert.equal(b.queue.next()?.n, 5);
    assert.throws(() => settings({ ...cfg, project: "C:\\temp" }, true));
  } finally {
    a.queue.db.close();
    b.queue.db.close();
    rmSync(dir, { recursive: true });
  }
});

test(
  "远程关闭只在收到真实进程退出后回帖，响应丢失时重启去重",
  { skip: process.platform === "win32", timeout: 20000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-ack-"));
    const a = new Agent(metadata("worker", 3, "ack", dir), () => {});
    const comments: any[] = [];
    const mock: typeof fetch = async (u, opt) => {
      if (opt?.method === "POST") {
        assert.ok(a.confirmedAt);
        assert.throws(() => process.kill(a.state.pid, 0), { code: "ESRCH" });
        comments.push(JSON.parse(String(opt.body)));
        throw Error("response lost");
      }
      assert.equal(opt?.method, "GET");
      return Response.json(
        String(u).includes("comments")
          ? comments
          : { ...issue, state: "closed" },
      );
    };
    const system = { ...sys, find: () => a };
    let b = new Bridge(cfg, "", dir, system, mock);
    try {
      await a.connect("/bin/sh");
      b.queue.save(3, { run: "run-a", id: a.meta.id, phase: "active" });
      await b.execute(3, "v1");
      assert.equal(comments.length, 1);
      assert.match(comments[0].body, /CodeAgent 已退出.*\[local\]/);
      assert.equal(
        b.queue.db.prepare("SELECT * FROM pending_exit").all().length,
        1,
      );
      b.queue.db.close();
      b = new Bridge(cfg, "", dir, system, mock);
      await b.syncExits();
      assert.equal(comments.length, 1);
      assert.equal(
        b.queue.db.prepare("SELECT * FROM pending_exit").all().length,
        0,
      );
    } finally {
      a.stop();
      b.queue.db.close();
      rmSync(dir, { recursive: true });
    }
  },
);

function bypassScreen(selection: number) {
  return [
    ...Array<string>(14).fill(""),
    "   WARNING: CodeAgent running in Bypass Permissions mode" +
      " ".repeat(80) +
      "✕",
    "",
    "",
    "In Bypass Permissions mode, CodeAgent will not ask for your approval before running potentially dangerous commands.",
    "This mode should only be used in a sandboxed container/VM that has restricted internet access and can easily be restored if damaged.",
    "By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode.",
    "If you are unsure, ask the ops team for help.",
    "",
    ...["1. No, exit", "2. Yes, I accept", "3. Yes, and don't ask again"].map(
      (v, i) => (selection === i + 1 ? "> " : "  ") + v,
    ),
    "",
    "   " + "─".repeat(136),
    "",
    "Select option ↑↓ | Confirm enter | No, exit esc",
    ...Array<string>(13).fill(""),
  ];
}
test("Bypass 启动警告仅确认本次，拒绝残缺、额外风险和永久选项", () => {
  assert.equal(bypassPrompt(bypassScreen(1)), "down");
  assert.equal(bypassPrompt(bypassScreen(2)), "accept");
  assert.equal(bypassPrompt(bypassScreen(3)), undefined);
  assert.equal(bypassPrompt(bypassScreen(0)), undefined);
  assert.equal(bypassPrompt(bypassScreen(2).slice(0, 28)), undefined);
  assert.equal(
    bypassPrompt(["Do you want to proceed?", ...bypassScreen(2)]),
    undefined,
  );
  assert.equal(
    bypassPrompt(
      bypassScreen(2).map((l) => l.replace("ops team", "another team")),
    ),
    undefined,
  );
});
function trustScreen(cwd: string) {
  return [
    "Accessing workspace:",
    "",
    cwd,
    "Quick safety check: Is this a project you created or one you trust? If not, review what's in this folder first.",
    "CodeAgent will load .cac contents (skill, mcp, hook, command, etc.) and be able to read, edit, and execute files here.",
    "",
    "▲ This folder runs commands to mint HTTP headers (headersHelper), declared in .mcp.json.",
    "These will apply without asking. Only proceed if you trust this configuration.",
    "No additional risks detected.",
    "",
    "> Yes, I trust this folder",
    "  No, exit",
    "Select option ↑ ↓ | Scroll risks Ctrl+↑ ↓ | Confirm Enter | No, exit Esc",
  ];
}
function compactTrust(cwd: string) {
  const lines = trustScreen(cwd);
  lines[0] += "                         ✕";
  lines[6] = lines[6].replace("▲", "⚠");
  lines.splice(
    -1,
    1,
    "─".repeat(130),
    "Select option ↑↓ | Scroll risks Ctrl+↑ ↓ | Confirm enter | No, exit esc",
  );
  return lines;
}
test("启动检查 v3 区分 xterm 焦点、配色、模式回复与人工输入", () => {
  const color = "\x1b]11;rgb:1010/1818/2727\x1b\\";
  for (const reply of [
    "\x1b[I",
    "\x1b[O",
    color,
    "\x1b[?2026;2$y",
    "\x1b[8;24;136t",
    color + "\x1b[17;23R",
  ])
    assert.ok(terminalReply(reply));
  for (const input of [
    "\r",
    "\x1b[B",
    "\x1b",
    "abc",
    color + "x",
    "\x1b[200~paste\x1b[201~",
  ])
    assert.ok(!terminalReply(input));
  const wrapped = bypassScreen(2)
    .map((l) =>
      l
        .replace(" ".repeat(80) + "✕", " ".repeat(74) + "✕")
        .replace("─".repeat(136), "─".repeat(130)),
    )
    .join("\n")
    .replace("if damaged.", "if\ndamaged.")
    .split("\n");
  assert.equal(bypassPrompt(wrapped), "accept");
});
test("新工作区布局仅在匹配目录中确认，拒绝共享 /tmp 和附加风险", () => {
  const dir = "/tmp/ak-review-" + uid();
  assert.ok(privateReviewPath(dir));
  assert.ok(!privateReviewPath("/tmp"));
  assert.ok(workspaceTrustPrompt(compactTrust(dir), dir));
  assert.ok(workspaceTrustPrompt(compactTrust("/data1"), "/data1"));
  assert.ok(!workspaceTrustPrompt(compactTrust("/tmp"), "/tmp"));
  assert.ok(!workspaceTrustPrompt(compactTrust("/tmp"), dir));
  assert.ok(
    !workspaceTrustPrompt(
      compactTrust(dir).map((l) =>
        l.replace("No additional risks detected.", "Unexpected risk."),
      ),
      dir,
    ),
  );
});
test("Linux 首次信任仅匹配本项目、完整提示和默认 Yes 选项", () => {
  const lines = trustScreen("/data1");
  assert.ok(workspaceTrustPrompt(lines, "/data1/"));
  assert.ok(
    workspaceTrustPrompt([...lines.slice(0, 6), ...lines.slice(8)], "/data1"),
  );
  assert.ok(!workspaceTrustPrompt(lines, "/data"));
  assert.ok(!workspaceTrustPrompt(lines.slice(0, -1), "/data1"));
  assert.ok(!workspaceTrustPrompt([...lines, "Continue?"], "/data1"));
  assert.ok(
    !workspaceTrustPrompt(
      lines.map((l) => l.replace("  No, exit", "> No, exit")),
      "/data1",
    ),
  );
  assert.ok(
    !workspaceTrustPrompt(
      lines.map((l) => l.replace("headersHelper", "other command")),
      "/data1",
    ),
  );
  assert.ok(
    !workspaceTrustPrompt(
      lines.map((l) => l.replace("> Yes", "  Yes")),
      "/data1",
    ),
  );
});
test("连接测试区分字段、网络和容器故障，错误消息不回显原始输出", () => {
  const base = {
    host: "127.0.0.1",
    port: 22,
    username: "user",
    container: "mock",
    fingerprint: "",
  };
  assert.throws(
    () => endpoint({ ...base, host: "http://example" }),
    /宿主机 IP/,
  );
  assert.throws(() => endpoint({ ...base, port: 0 }), /SSH 端口/);
  assert.throws(() => endpoint({ ...base, username: "" }), /用户名/);
  assert.throws(() => endpoint({ ...base, container: "bad!" }), /容器名称/);
  for (const code of [
    "ECONNREFUSED",
    "EHOSTUNREACH",
    "ETIMEDOUT",
    "ECONNRESET",
    "ENETUNREACH",
  ]) {
    assert.match(
      sshFailure({ code, message: "private-value" }).message,
      new RegExp(code),
    );
  }
  assert.match(sshFailure({ level: "client-timeout" }).message, /12 秒/);
  assert.match(sshFailure({ level: "handshake" }).message, /握手/);
  assert.doesNotMatch(
    sshFailure({ message: "private-value" }).message,
    /private/,
  );
  for (const [line, expected] of [
    ["bash: docker: command not found", "找不到 docker"],
    [
      "permission denied while trying to connect to the Docker daemon socket",
      "访问权限",
    ],
    ["Cannot connect to the Docker daemon", "守护进程"],
    ["Error response from daemon: No such container: demo", "未找到容器"],
    ["Container 123 is not running", "未运行"],
    [
      "OCI runtime exec failed: chdir to cwd failed: no such file or directory",
      "项目目录",
    ],
    ['exec: "bash": executable file not found in $PATH', "启动 Bash"],
    ["unknown failure", "docker exec"],
  ]) {
    const msg = containerFailure(line + " password=private-value", 125).message;
    assert.ok(msg.includes(expected), msg);
    assert.match(msg, /退出码 125/);
    assert.doesNotMatch(msg, /private-value/);
  }
});
test(
  "SSH 真实握手、指纹锁定、模拟 Docker、远程结果与独立进程退出核验",
  { skip: process.platform !== "linux", timeout: 80000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-ssh 'dir-"));
    const key = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    }).privateKey.export({ type: "pkcs1", format: "pem" });
    let passwords = 0,
      tty = false;
    const server = new SSHServer({ hostKeys: [key] }, (conn) => {
      conn.on("error", () => {});
      conn
        .on("authentication", (ctx) => {
          if (ctx.method === "password") {
            passwords++;
            if (ctx.username === "test" && ctx.password === "example-only")
              return ctx.accept();
          }
          ctx.reject(["password"]);
        })
        .on("ready", () =>
          conn.on("session", (accept) => {
            const session = accept();
            session.on("pty", (ok) => {
              tty = true;
              ok();
            });
            session.on("exec", (ok, _, info) => {
              const ch = ok();
              const shim = [
                "docker(){",
                'test "$1" = exec || exit 21; shift',
                'if [ "$1" = -it ]; then shift 3; fi',
                'if [ "$1" = -w ] && [ "$2" = /tmp ]; then echo "chdir to cwd" >&2; exit 126; fi',
                'if [ "$1" = -w ]; then cd "$2" || exit 22; shift 2; fi',
                'test "$1" = mock || exit 23; shift',
                'export BASH_ENV="$FIXTURE/env"; exec "$@"',
                "}",
              ].join("\n");
              const p = child("/bin/bash", ["-c", shim + "\n" + info.command], {
                cwd: dir,
                env: { ...process.env, FIXTURE: dir },
              });
              p.stdout.pipe(ch, { end: false });
              p.stderr.pipe(ch.stderr, { end: false });
              ch.on("data", (x: Buffer) => p.stdin.write(x));
              p.stdin.on("error", () => {});
              p.once("close", (code) => {
                ch.exit(code ?? 1);
                ch.end();
              });
              ch.once("close", () => {
                if (p.exitCode === null && !p.signalCode) p.kill();
              });
            });
          }),
        );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;
    const r: Remote = {
      host: "127.0.0.1",
      username: "test",
      password: "example-only",
      container: "mock",
      port,
      fingerprint: "",
    };
    const a = new Agent(metadata("worker", 3, "SSH", dir), () => {});
    try {
      writeFileSync(join(dir, "env"), 'export PATH="$FIXTURE:$PATH"\n');
      writeFileSync(
        join(dir, "codeagent"),
        '#!/bin/bash\nif [ "$1" = --version ]; then echo 1.2616.02; exit; fi\necho ready-ssh\nexec cat\n',
        { mode: 0o755 },
      );
      assert.throws(() => endpoint({ ...r, container: "bad;command" }));
      await assert.rejects(probe(r, dir), (e) => {
        if (!(e instanceof HostKey)) return false;
        r.fingerprint = e.fingerprint;
        return true;
      });
      assert.equal(passwords, 0);
      assert.equal(await probe(r, dir), "1.2616.02");
      await assert.rejects(
        probe({ ...r, password: "wrong-password" }, dir),
        /SSH 认证/,
      );
      await assert.rejects(
        probe(r, join(dir, "absent")),
        /项目目录.*退出码 22/,
      );
      writeFileSync(
        join(dir, "codeagent"),
        "#!/bin/bash\necho private-value >&2\nexit 42\n",
      );
      await assert.rejects(probe(r, dir), (err: Error) => {
        assert.match(err.message, /--version 退出码 42.*-version 退出码 42/);
        assert.doesNotMatch(err.message, /private-value/);
        return true;
      });
      writeFileSync(
        join(dir, "codeagent"),
        `#!/bin/bash
if [ "$1" = --version ]; then exit 2; fi
if [ "$#" = 1 ] && [ "$1" = -version ]; then echo '1.2615.02.05 (CodeAgentCLI)' >&2; exit; fi
[[ "$#" == 1 && "$1" == --dangerously-skip-permissions ]] || exit 6
printf '\\033[2J\\033[H\\033[33m'
cat <<'TRUST'
${trustScreen(dir).join("\r\n")}
TRUST
printf '\\033[0m'
IFS= read -r -n 1 key
[[ "$key" == $'\\r' ]] || exit 3
printf '\\033[2J\\033[H'
printf '│ > Anything I can assist you with?\\r\\n│ Default (Cycle shift+tab) | Test | Agent: Standard'
sleep 1
printf '\\033[2J\\033[H'
cat <<'WARNING'
${bypassScreen(1).slice(0, 29).join("\r\n")}
WARNING
IFS= read -r -N 3 key
[[ "$key" == $'\\033[B' ]] || exit 7
# Drop the first key like a CLI still attaching its input handler.
IFS= read -r -N 3 key
[[ "$key" == $'\\033[B' ]] || exit 10
if IFS= read -r -n 1 -t 0.5 key; then exit 8; fi
printf '\\033[2J\\033[H'
cat <<'SELECTED'
${bypassScreen(2).slice(0, 29).join("\r\n")}
SELECTED
IFS= read -r -n 1 key
[[ "$key" == $'\\r' ]] || exit 9
printf '\\033[2J\\033[H'
cat <<'IDLE'
${linuxFrame(["ready-ssh"])
  .map((l) => l.replace("Default (Cycle", "Bypass (Cycle"))
  .join("\r\n")}
IDLE
IFS= read -r -d $'\\r' payload
[[ "$payload" == *cpu-probe* ]] || exit 4
printf '\\033[2J\\033[H'
cat <<'DONE'
${linuxFrame(["❖ Worked for 1s"])
  .map((l) => l.replace("Default (Cycle", "Bypass (Cycle"))
  .join("\r\n")}
DONE
exec cat
`,
      );
      assert.equal(await probe(r, dir), "1.2615.02.05");
      const files = remoteFiles(r, dir),
        folder = await files.create(".codeagent-result-3-ab");
      assert.equal(await files.read(folder, true), "");
      writeFileSync(join(folder, "final.md"), "result\r\n");
      assert.equal(await files.read(folder), "result\n");
      rmSync(join(folder, "final.md"));
      symlinkSync(join(dir, "env"), join(folder, "final.md"));
      await assert.rejects(files.read(folder));
      await assert.rejects(files.read(folder, true));
      await a.connect("codeagent", r);
      for (let i = 0; i < 110 && !a.history.includes("ready-ssh"); i++)
        await sleep(100);
      assert.ok(tty);
      assert.match(a.history, /ready-ssh/);
      await sleep(800);
      assert.equal(
        a.state.changes.filter((x) => x.includes("自动确认 Linux")).length,
        1,
      );
      assert.equal(
        a.state.changes.filter((x) => x.includes("已自动确认 Bypass")).length,
        1,
      );
      await a.submit("cpu-probe", AbortSignal.timeout(5000));
      for (let j = 0; j < 40 && a.state.phase !== "done"; j++) await sleep(100);
      assert.equal(a.state.phase, "done");
      assert.equal(a.state.model, "w3/default");
      a.send({ op: "mode", manual: true });
      a.send({ op: "key", text: "remote-input\\n" });
      for (let i = 0; i < 30 && !a.history.includes("remote-input"); i++)
        await sleep(100);
      assert.match(a.history, /remote-input/);
      assert.ok(!JSON.stringify(a.publicInfo()).includes(r.password));
      a.stop();
      for (let i = 0; i < 100 && !a.closed; i++) await sleep(100);
      assert.ok(a.confirmedAt);
      assert.throws(() => process.kill(a.state.pid, 0), { code: "ESRCH" });
      const privateDir = "/tmp/ak-review-" + uid();
      const reviewer = new Agent(
        metadata("review", 5, "review", privateDir),
        () => {},
      );
      writeFileSync(
        join(dir, "codeagent"),
        `#!/bin/bash
[[ "$#" == 0 && "$PWD" == "${privateDir}" ]] || exit 20
cat <<'NOTICE'
${compactTrust(privateDir).join("\r\n")}
NOTICE
IFS= read -r -n 1 key
[[ "$key" == $'\\r' ]] || exit 21
echo private-review-ready
exec cat
`,
      );
      try {
        await reviewer.connect("codeagent", r);
        for (
          let i = 0;
          i < 50 && !reviewer.history.includes("private-review-ready");
          i++
        )
          await sleep(100);
        assert.match(reviewer.history, /private-review-ready/);
        assert.equal(statSync(privateDir).mode & 0o777, 0o700);
      } finally {
        reviewer.stop();
        for (
          let i = 0;
          i < 100 && (!reviewer.closed || existsSync(privateDir));
          i++
        )
          await sleep(100);
      }
      assert.ok(!existsSync(privateDir));
      // #144: simulate a container with /tmp missing, then both shared
      // paths unusable. Run the real shell and trust only its selected cwd.
      for (const base of ["/var/tmp", dir, ""]) {
        const seed = "/tmp/ak-review-" + uid();
        const fallback = new Agent(
          metadata("review", 144, "review", seed),
          () => {},
        );
        writeFileSync(
          join(dir, "env"),
          [
            'export PATH="$FIXTURE:$PATH" HOME="$FIXTURE"',
            "test(){",
            ' if [[ "$1" == -d && "$2" == /tmp ]]; then return 1; fi',
            !base
              ? ' if [[ "$1" == -d && "$2" == "$HOME" ]]; then return 1; fi'
              : "",
            ' builtin test "$@"',
            "}",
            // Accessible but read-only /var/tmp must also fall through.
            base === "/var/tmp"
              ? ""
              : 'mkdir(){ if [[ "${!#}" == /var/tmp/* ]]; then return 1; fi; command mkdir "$@"; }',
            "",
          ].join("\n"),
        );
        try {
          if (!base) {
            await assert.rejects(
              fallback.connect("codeagent", r),
              /审查目录创建失败.*用户主目录/,
            );
            continue;
          }
          const actual = join(
            require("node:fs").realpathSync(base),
            seed.slice(5),
          );
          writeFileSync(
            join(dir, "codeagent"),
            `#!/bin/bash
[[ "$PWD" == "$TMPDIR" ]] || exit 20
cat <<'NOTICE'
${compactTrust(actual).join("\r\n")}
NOTICE
IFS= read -r -n 1 key
[[ "$key" == $'\\r' ]] || exit 21
echo fallback-ready
exec cat
`,
          );
          try {
            await fallback.connect("codeagent", r);
            for (
              let j = 0;
              j < 50 && !fallback.history.includes("fallback-ready");
              j++
            )
              await sleep(100);
            assert.match(fallback.history, /fallback-ready/);
            assert.equal(statSync(actual).mode & 0o777, 0o700);
          } finally {
            fallback.stop();
            assert.ok(await fallback.waitForExit(10000));
          }
          assert.ok(!existsSync(actual));
        } finally {
          writeFileSync(join(dir, "env"), 'export PATH="$FIXTURE:$PATH"\n');
        }
      }
      // #148: long rolled-back prompt, no visible interruption badge,
      // /tmp not available to the session. Use the real SSH PTY bridge.
      const paused = new Agent(
        metadata("worker", 148, "resume", dir),
        () => {},
      );
      const job = "P30L8X 仅用 Write Read，禁止 Bash，不查历史，已写 stage.txt";
      paused.setTaskContext(job, "仅离线计数", dir, ["只算首尾值"]);
      writeFileSync(
        join(dir, "env"),
        'export PATH="$FIXTURE:$PATH" HOME="$FIXTURE"\ntest(){ if [[ "$1" == -d && "$2" == /tmp ]]; then return 1; fi; builtin test "$@"; }\n',
      );
      writeFileSync(
        join(dir, "codeagent"),
        `#!/usr/bin/env node
const fs=require("fs"),dir=process.env.FIXTURE;
if(process.cwd()!==dir||!process.env.TMPDIR.startsWith(fs.realpathSync("/var/tmp")+"/ak-exec-")||
  process.env.TMP!==process.env.TMPDIR||process.env.TEMP!==process.env.TMPDIR)process.exit(31);
fs.writeFileSync(dir+"/actual-tmp",process.env.TMPDIR);
let buf="",turn=0,esc=0,nonce="";
function draw(status,editor="Anything I can assist you with?"){
 process.stdout.write("\\x1b[2J\\x1b[H"+status+"\\r\\n│ > "+editor+" │\\r\\n│ Default (Cycle shift+tab) | Test | Agent: Standard");
}
draw("ready");
process.stdin.setEncoding("utf8");
process.stdin.on("data",s=>{
 if(s==="\\x1b"){ if(++esc===2)draw("rolled back",nonce);return }
 if(s.includes("\\x15")){draw("ready");return;}
 buf+=s;
 if(!buf.endsWith("\\r"))return;
 if(!turn++){
   nonce=buf.match(/AKEND-[a-f0-9]{32}/)[0];
   draw(" Running…");
 } else {
   if(!buf.includes("P30L8X")||!buf.includes("禁止 Bash")||!buf.includes("只算首尾值")||
       !buf.includes("仅离线计数")||buf.includes(nonce))process.exit(32);
   draw("❖ Worked for 1s");
 }
 buf="";
});
`,
      );
      try {
        await paused.connect("codeagent", r);
        await paused.submit(job, AbortSignal.timeout(6000));
        for (let i = 0; i < 30 && paused.state.phase !== "running"; i++)
          await sleep(100);
        const pid = paused.state.pid;
        assert.ok(
          await paused.localControl("pause"),
          paused.state.changes.join(" | "),
        );
        assert.equal(paused.state.phase, "interrupted");
        assert.ok(await paused.localControl("continue"));
        assert.equal(paused.state.pid, pid);
        assert.equal(paused.state.phase, "done");
      } finally {
        paused.stop();
        writeFileSync(join(dir, "env"), 'export PATH="$FIXTURE:$PATH"\n');
        assert.ok(await paused.waitForExit(10000));
      }
      assert.ok(!existsSync(readTranscript(join(dir, "actual-tmp"), "utf8")));
      // #139: crash, the next failed Docker launch, then a clean review.
      const notices: string[] = [];
      const reviewAgent = () =>
        new Agent(
          metadata("review", 139, "入站审查", "/tmp/ak-review-" + uid()),
          (m) => {
            if (m.diagnostic) notices.push(m.diagnostic);
          },
        );
      const crashed = reviewAgent();
      writeFileSync(
        join(dir, "codeagent"),
        `#!/bin/bash
printf '正在审查\\r\\n'
sleep 1
printf 'pan'
sleep .1
printf 'ic: private-value\\r\\n'
exit 101
`,
      );
      await crashed.connect("codeagent", r);
      assert.ok(await crashed.waitForExit(10000));
      assert.match(notices.join(" "), /panic.*运行阶段.*退出码 101/);
      assert.doesNotMatch(notices.join(" "), /private-value/);
      assert.ok(!existsSync(crashed.meta.cwd));
      const denied = reviewAgent();
      mkdirSync(denied.meta.cwd);
      try {
        await assert.rejects(
          denied.connect("codeagent", r),
          /未收到 PID 标记.*审查目录创建失败.*退出码 2/,
        );
      } finally {
        rmSync(denied.meta.cwd, { recursive: true });
      }
      const clean = reviewAgent();
      writeFileSync(
        join(dir, "codeagent"),
        `#!/bin/bash
printf '│ > Anything I can assist you with?\\r\\n│ Default (Cycle shift+tab) | Test | Agent: Standard'
IFS= read -r -d $'\\r' payload || exit 7
printf '\\033[2J\\033[H审查完成\\r\\n❖ Worked for 1s\\r\\n│ > Anything I can assist you with?\\r\\n│ Default (Cycle shift+tab) | Test | Agent: Standard'
IFS= read -r -n 1 key
[[ "$key" == $'\\004' ]] || exit 8
printf '\\033[?1049l\\033[2Jteardown'
echo ok > "$FIXTURE/graceful"
`,
      );
      try {
        await clean.connect("codeagent", r);
        await clean.submit("check", AbortSignal.timeout(6000));
        for (let j = 0; j < 50 && clean.state.phase !== "done"; j++)
          await sleep(100);
        assert.equal(clean.state.phase, "done");
      } finally {
        clean.stop();
      }
      assert.ok(await clean.waitForExit(10000));
      assert.ok(existsSync(join(dir, "graceful")));
      assert.match(clean.history, /审查完成/);
      assert.doesNotMatch(clean.history, /teardown|1049l|�/);
      assert.ok(!existsSync(clean.meta.cwd));
      const manual = new Agent(
        metadata("manual", 0, "auto replies", dir),
        () => {},
      );
      writeFileSync(
        join(dir, "codeagent"),
        `#!/bin/bash
IFS= read -r -N 3 reply
[[ "$reply" == $'\\033[I' ]] || exit 20
cat <<'PROMPT'
${bypassScreen(2).slice(14, 29).join("\r\n").replace("if damaged.", "if\r\ndamaged.")}
PROMPT
IFS= read -r -n 1 key
[[ "$key" == $'\\r' ]] || exit 21
echo bypass-manual-ready
exec cat
`,
      );
      try {
        await manual.connect("codeagent", r);
        manual.send({ op: "resize", cols: 136, rows: 24 });
        manual.send({ op: "key", text: "\x1b[I" });
        for (
          let i = 0;
          i < 50 && !manual.history.includes("bypass-manual-ready");
          i++
        )
          await sleep(100);
        assert.match(manual.history, /bypass-manual-ready/);
      } finally {
        manual.stop();
        for (let i = 0; i < 100 && !manual.closed; i++) await sleep(100);
      }
      // Deliver the same screen only after the user takes over.
      const taken = new Agent(
        metadata("worker", 4, "manual takeover", dir),
        () => {},
      );
      writeFileSync(
        join(dir, "codeagent"),
        `#!/bin/bash
IFS= read -r line
printf '\\033[2J\\033[H'
cat <<'TRUST'
${trustScreen(dir).join("\r\n")}
TRUST
IFS= read -r -n 1 key
echo received-key
exec cat
`,
      );
      try {
        await taken.connect("codeagent", r);
        taken.send({ op: "mode", manual: true });
        taken.send({ op: "key", text: "show\n" });
        for (let i = 0; i < 30 && !taken.history.includes("Confirm Enter"); i++)
          await sleep(100);
        assert.match(taken.history, /Confirm Enter/);
        await sleep(1100);
        assert.doesNotMatch(taken.history, /received-key/);
        taken.send({ op: "key", text: "\r" });
        for (let i = 0; i < 30 && !taken.history.includes("received-key"); i++)
          await sleep(100);
        assert.match(taken.history, /received-key/);
      } finally {
        taken.stop();
        for (let i = 0; i < 80 && !taken.closed; i++) await sleep(100);
      }
    } finally {
      a.stop();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("合并导出只允许已上线 Agent，分开账号、标记和授权范围，不携带主机配置", () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-fleet-"));
  const remote = {
    host: "192.0.2.12",
    port: 22,
    username: "private-user",
    container: "secret-container",
    fingerprint: "test-key",
    password: "hidden-password",
  };
  const project = "/srv/private-worktree";
  const a = new Bridge(cfg, "fake-token", dir, sys);
  const b = new Bridge(
    {
      ...cfg,
      repo: "team/lab",
      scope: "Remote KV",
      tag: "[gpu]",
      project,
      poll: 15,
    },
    "other-token",
    dir,
    { ...sys, files: remoteFiles(remote, project) },
  );
  try {
    for (const [idx, x] of [a, b].entries()) {
      x.presence.number = 100 + idx;
      x.presence.owner = "operator" + idx;
      Object.defineProperty(x.presence, "fresh", { get: () => true });
      x.listening = true;
      x.message = "已连接";
    }
    const doc = a.exportSkill([a, b]);
    checkDispatchRules(doc);
    for (const text of [
      "[local] · Windows 本机",
      "[gpu] · Linux 容器",
      "demo/repo/issues/100",
      "team/lab/issues/101",
      "operator0",
      "operator1",
      "Remote KV",
      "每 15 秒",
      "CodeAgent 已退出",
      "不要自行换机",
    ])
      assert.ok(doc.includes(text), text);
    for (const v of [
      project,
      remote.host,
      remote.username,
      remote.fingerprint,
      remote.password,
      remote.container,
      "fake-token",
      "other-token",
    ])
      assert.ok(!doc.includes(v));
    assert.equal(doc.match(/## CodeAgent v1/g)?.length, 1);
    b.listening = false;
    assert.throws(() => a.exportSkill([a, b]));
    assert.ok(!a.exportSkill().includes("[gpu]"));
  } finally {
    a.queue.db.close();
    b.queue.db.close();
    rmSync(dir, { recursive: true });
  }
});

test("Agent 配置独立恢复，未保存的字段使用默认值", () => {
  const a = settings({ ...cfg, debug: true, review_in: false, browser: false });
  const b = settings({
    ...cfg,
    tag: "[other]",
    review_out: false,
    show_thought: false,
  });
  const restored = JSON.parse(JSON.stringify([a, b])).map(restoreConfig);
  assert.deepEqual(restored, [a, b]);
  assert.deepEqual(restoreConfig(), defaults);
  assert.deepEqual(restoreConfig({ debug: true }), {
    ...defaults,
    debug: true,
  });
});

test("新增 Agent 复制 GitHub 和审查配置，排除目标身份、凭据与自动启动", () => {
  const source = {
    ...cfg,
    poll: 37,
    progress_interval: 25,
    review_in: false,
    prompt_out: "保留指标",
    debug: true,
    auto: true,
    secret: "private",
    password: "private",
    remote: { host: "private" },
  };
  const copy = profileTemplate(source);
  assert.deepEqual(copy, {
    repo: source.repo,
    authors: source.authors,
    scope: source.scope,
    poll: 37,
    progress_interval: 25,
    review_in: false,
    review_out: source.review_out,
    prompt_in: source.prompt_in,
    prompt_out: "保留指标",
    browser: source.browser,
    show_thought: source.show_thought,
  });
  copy.authors.push("extra");
  assert.deepEqual(source.authors, ["test"]);
  const next = settings(copy);
  assert.equal(next.tag, "");
  assert.equal(next.project, "");
  assert.equal(next.debug, false);
  assert.equal(next.auto, false);
});

import {
  historyPath,
  sessionFromScreen,
  Transcript,
  listHistory,
} from "./history";
import { historyPage } from "./history";
import { readFileSync as readTranscript } from "node:fs";
import { resumePrompt } from "./bridge";
import { sessionArgs } from "./codeagent";
const exampleID = "4cd49acf-793c-4b61-8897-21170743e4df";
test("历史会话 · 侧栏跨行、参数校验、长记录、脱敏和重启读取", async () => {
  assert.equal(
    sessionFromScreen([
      "  │     SESSION 4cd49acf-793c-4b61-8",
      "abc │      897-21170743e4df",
      " │    VERSION 1.2616.02",
    ]),
    exampleID,
  );
  assert.equal(sessionFromScreen(["SESSION 123"]), undefined);
  assert.equal(
    sessionFromScreen([" Resumed session: " + exampleID]),
    exampleID,
  );
  assert.deepEqual(
    (await command("C:\\test.exe", "worker", true, exampleID)).args,
    ["--dangerously-skip-permissions", "--sessions", exampleID],
  );
  assert.throws(() => sessionArgs("review", exampleID));
  assert.throws(() => sessionArgs("manual", exampleID + ";ls"));
  const dir = mkdtempSync(join(tmpdir(), "ak-history-"));
  try {
    const meta = metadata("manual", 0, "sample", dir);
    const a = new Transcript(dir, meta);
    a.rows(["首次输出", "password=hidden"]);
    for (let i = 0; i < 2100; i++) a.rows(["x".repeat(1000)]);
    a.observe(exampleID);
    a.rows(["中文输出".repeat(80000) + "末尾"]);
    a.finish(true);
    const saved = listHistory(dir);
    assert.equal(saved[0].confirmed, true);
    assert.equal(saved[0].session, exampleID);
    assert(!JSON.stringify(saved).includes(meta.secret));
    const log = readTranscript(historyPath(dir, meta.id), "utf8");
    assert(
      log.includes("首次输出") && log.includes("末尾") && log.length > 2000000,
    );
    assert.doesNotMatch(log, /hidden|\x1b/);
    let output = "",
      offset: number | null = 0;
    while (offset !== null) {
      const page = await historyPage(dir, meta.id, offset);
      output += page.text;
      offset = page.next;
    }
    assert.equal(output === log, true);
    assert.throws(() => historyPath(dir, "../test"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("已完成原单 · 仅作者未编辑的新指令恢复，使用新目录并去重", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-resume-"));
  const prior = uid(),
    source = uid(),
    worker = new Agent(metadata("worker", 3, "test", dir), () => {});
  const i = { ...issue, comments: 1, updated_at: "2026-12-29T13:00:00Z" };
  const comment = {
    id: 99,
    user: i.user,
    created_at: "t",
    updated_at: "t",
    body: "## CodeAgent resume v1\n\n" + prior + "\nR2 only",
  };
  assert.equal(
    resumePrompt({ ...comment, user: { login: "other" } }, "test", prior),
    undefined,
  );
  assert.equal(
    resumePrompt({ ...comment, updated_at: "x" }, "test", prior),
    undefined,
  );
  assert.equal(resumePrompt(comment, "test", uid()), undefined);
  const posted: string[] = [];
  let parent = "",
    submitted = "",
    closed = false;
  const b = new Bridge(
    { ...cfg, project: dir, review_in: false, review_out: false, debug: false },
    "",
    dir,
    {
      ...sys,
      history: true,
      start: async (_r, _n, _t, _c, id) => {
        parent = id!;
        return worker;
      },
    },
    async (url, opt) => {
      if (opt?.method === "PATCH") {
        closed = true;
        return Response.json({ state: "closed" });
      }
      if (opt?.method === "POST") {
        const body = JSON.parse(String(opt.body));
        posted.push(body.body);
        return Response.json(body);
      }
      const path = String(url);
      return Response.json(
        path.endsWith("/comments/99")
          ? comment
          : path.includes("comments?")
            ? [comment]
            : path.includes("?state=")
              ? [i]
              : i,
      );
    },
  );
  worker.submit = async (text) => {
    submitted = text;
    const cp = b.queue.load(3);
    writeFileSync(join(cp.folder!, "final.md"), "R2 OK");
    worker.state.phase = "done";
  };
  try {
    b.queue.add([], cfg);
    b.queue.add([i], cfg);
    b.queue.complete(3, {
      id: source,
      sig: hash(
        JSON.stringify([i.id, i.title, i.body, i.user.login, dir, cfg.scope]),
      ),
      run: prior,
    });
    assert.equal(b.queue.next(), undefined);
    await (b as any).pollResumes();
    const next = b.queue.next()!;
    assert.equal(next.n, 3);
    assert.equal(b.queue.enqueueResume(i, comment), false);
    await b.execute(next.n, next.stamp);
    assert.equal(parent, source);
    assert.match(submitted, /R2 only/);
    assert.doesNotMatch(submitted, /read README/);
    assert.equal(closed, true);
    assert.match(posted[0], /R2 OK/);
    assert(!posted[0].includes(prior));
    assert.equal(b.queue.enqueueResume(i, comment), false);
  } finally {
    b.queue.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "终端宿主 · 续做必须核对 CLI 会话，并在退出后保留 TXT",
  { skip: process.platform === "win32", timeout: 16000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-hist-pty-"));
    try {
      const entry = join(dir, "fixture");
      writeFileSync(
        entry,
        [
          "#!/usr/bin/env node",
          "process.stdin.setRawMode(true);",
          "if(process.argv.slice(2).join(' ')!=='--dangerously-skip-permissions --sessions " +
            exampleID +
            "')process.exit(2);",
          "console.log('Resumed session: " + exampleID + "');",
          "console.log('❖ Worked for 10s');",
          "console.log('│ > Anything I can assist you with?');",
          "console.log('│ (Cycle shift+tab) | test | Agent: Standard');",
          "process.stdin.on('data',x=>{if(x.includes(13))console.log('accepted-new-turn')});",
        ].join("\n"),
        { mode: 0o755 },
      );
      const worker = new Agent(
        {
          ...metadata("worker", 3, "fixture", dir),
          archiveDir: dir,
          resume: exampleID,
        },
        () => {},
      );
      try {
        await worker.connect(entry);
        await worker.submit("R2", AbortSignal.timeout(6500));
        for (
          let i = 0;
          i < 20 && !worker.history.includes("accepted-new-turn");
          i++
        )
          await sleep(100);
        assert.match(worker.history, /accepted-new-turn/);
      } finally {
        worker.stop();
      }
      for (let i = 0; i < 30 && !worker.closed; i++) await sleep(100);
      const [record] = listHistory(dir);
      assert.equal(record.session, exampleID);
      assert.equal(record.confirmed, true);
      assert.match(
        readTranscript(historyPath(dir, record.id), "utf8"),
        /accepted-new-turn/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
test("审查故障自动重试，入站拒绝仅报告安全原因与行号，出站拒绝只遮盖该段", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-retry-"));
  let attempts = 0;
  const b = new Bridge(cfg, "", dir, {
    ...sys,
    start: async () => {
      attempts++;
      if (attempts === 1) throw Error("private error");
      const a = new Agent(metadata("review", 0, "review", dir), () => {});
      a.submit = async (t) => {
        a.state.phase = "done";
        a.screen =
          "CA" +
          t.match(/编号 ([a-f0-9]+)/)![1] +
          " " +
          (attempts === 2
            ? "DENY SECRET 2"
            : attempts === 3
              ? "MASK 2"
              : "DENY OTHER");
      };
      return a;
    },
  });
  try {
    const signal = AbortSignal.timeout(6000);
    await assert.rejects(
      b.review(3, "in", "one\nprivate", signal),
      (e) =>
        e instanceof Error &&
        /SECRET.*2 行.*凭据/.test(e.message) &&
        !e.message.includes("private"),
    );
    assert.equal(attempts, 2);
    assert.equal(
      await b.review(3, "out", "ok\nprivate\nok", signal),
      "ok\n[已脱敏]\nok",
    );
    assert.match(
      await b.review(3, "out", "private", signal),
      /^\[出站审查拒绝/,
    );
    assert.equal(attempts, 4);
  } finally {
    b.queue.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test(
  "手动与执行会话均可本地暂停并在同一 PID 恢复",
  { skip: process.platform === "win32", timeout: 18000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-local-pause-"));
    try {
      const entry = join(dir, "fixture");
      writeFileSync(
        entry,
        [
          "#!/usr/bin/env node",
          "process.stdin.setRawMode(true);",
          "function draw(t){process.stdout.write('\\x1b[2J\\x1b[H'+t+'\\r\\n│ > Anything I can assist you with?\\r\\n│ (Cycle shift+tab) | test | Agent: Standard')}",
          "draw(' Running…');process.stdin.on('data',x=>{if(x.length===1&&x[0]===27)draw('ready');else if(x.includes(13))draw(' Running…')})",
        ].join("\n"),
        { mode: 0o755 },
      );
      for (const role of ["manual", "worker"] as const) {
        const actor = new Agent(metadata(role, 0, "fixture", dir), () => {});
        try {
          await actor.connect(entry);
          for (let i = 0; i < 30 && actor.state.phase !== "running"; i++)
            await sleep(100);
          assert.equal(actor.state.phase, "running");
          const pid = actor.state.pid;
          assert(await actor.localControl("pause"));
          assert.equal(actor.state.phase, "interrupted");
          assert(await actor.localControl("continue"));
          assert.equal(actor.state.pid, pid);
          assert.equal(actor.state.phase, "running");
          assert(!actor.closed);
        } finally {
          actor.stop();
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("连续故障只重试审查，出站遮盖，入站保留原单且无原文", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-exhaust-"));
  let count = 0;
  const posts: string[] = [];
  const b = new Bridge(
    cfg,
    "",
    dir,
    {
      ...sys,
      start: async (role) => {
        assert.equal(role, "review");
        count++;
        throw Error("private diagnostic");
      },
    },
    async (u, opt) => {
      if (opt?.method === "POST") {
        const obj = JSON.parse(String(opt.body));
        posts.push(obj.body);
        return Response.json(obj);
      }
      return Response.json(String(u).includes("comments") ? [] : issue);
    },
  );
  try {
    const hidden = await b.review(
      3,
      "out",
      "private-output",
      AbortSignal.timeout(6000),
    );
    assert.match(hidden, /执行失败.*3 次.*遮盖/);
    assert.doesNotMatch(hidden, /private/);
    assert.equal(count, 3);
    b.queue.add([], cfg);
    b.queue.add([issue], cfg);
    await b.execute(3, "v1");
    assert.equal(count, 6);
    assert.equal(posts.length, 1);
    assert.match(posts[0], /执行故障.*3 次/);
    assert.doesNotMatch(posts[0], /private|read README/);
    assert.equal(
      b.queue.db.prepare("SELECT status FROM jobs WHERE n=3").get()?.status,
      "blocked",
    );
  } finally {
    b.queue.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

import { Terminal } from "@xterm/headless";
import { ScreenRecorder } from "./history";
test("终端归档按实际坐标恢复中英文、覆盖、清屏和滚动，退出写入最后一帧", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-layout-"));
  const t = new Terminal({
    cols: 80,
    rows: 8,
    scrollback: 1,
    allowProposedApi: true,
  });
  const m = metadata("worker", 1, "session", dir);
  const a = new Transcript(dir, m);
  const r = new ScreenRecorder(t, a, (fn) => fn());
  const write = (s: string) =>
    new Promise<void>((resolve) => t.write(s, resolve));
  try {
    const chinese = "项目授权范围";
    const draw =
      Array.from(chinese, (ch, i) => "\x1b[2;" + (3 + i * 2) + "H" + ch).join(
        "",
      ) +
      "\x1b[3;1HNew\x1b[3;5Hversion\x1b[3;13Havailable:\x1b[3;24H1.2616.02" +
      "\x1b[4;1H\x1b[31mpass\x1b[4;5Hword=hidden\x1b[0m" +
      "\x1b[5;1H进度 0%\r进度 9%";
    await write(draw.slice(0, 4));
    await write(draw.slice(4));
    r.capture();
    await write("\x1b[2J\x1b[H" + draw);
    r.capture();
    await write(
      "\x1b[2J\x1b[H短暂页面\x1b[2J\x1b[H" +
        Array.from({ length: 260 }, (_, i) => "line-" + i).join("\r\n") +
        "\r\n最后一行",
    );
    await write(
      "\x1b[?1049h\x1b[H" +
        Array.from({ length: 20 }, (_, i) => "全屏输出-" + i).join("\r\n") +
        "\x1b[?1049l",
    );
    r.finish();
    a.finish(true);
    const log = readTranscript(historyPath(dir, m.id), "utf8");
    assert.equal(log.split(chinese).length, 2);
    assert.match(
      log,
      /  项目授权范围\nNew version available: 1\.2616\.02\n\[已脱敏\]\n进度 9%/,
    );
    assert.doesNotMatch(log, /hidden|进度 0%|\x1b/);
    assert.match(log, /短暂页面/);
    assert.deepEqual(
      log.match(/line-\d+/g),
      Array.from({ length: 260 }, (_, i) => "line-" + i),
    );
    assert.match(log, /最后一行/);
    assert.deepEqual(
      log.match(/全屏输出-\d+/g),
      Array.from({ length: 20 }, (_, i) => "全屏输出-" + i),
    );
  } finally {
    t.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

import { injectedDraft } from "./core";
test("暂停草稿只匹配当前中断及本轮已发指令，支持滚动长输入框", () => {
  const lines = [
    '输出目录 "/root/.codeagent-result-133-4ef1bcf38791"。',
    ...Array.from({ length: 10 }, (_, i) => "任务分行测试第" + i + "项。"),
  ];
  const sent = "项目授权范围 只读。" + lines.join("");
  const frame = [
    "⊘ Interrupted after 49.3s",
    ...lines.map(
      (l, i) => " │ " + (i ? "  " : "> ") + l + " │    SESSION demo",
    ),
    " │ Bypass (Cycle shift+tab) | GLM    @  ✲  ↵  ▷   │",
  ];
  assert.equal(identify(frame).phase, "draft");
  assert.equal(injectedDraft(frame, sent), true);
  assert.equal(injectedDraft(frame.slice(1), sent), false);
  assert.equal(injectedDraft(frame, sent + "改动"), false);
  assert.equal(
    injectedDraft(
      linuxFrame(["⊘ Interrupted after 1s"], "│ > 人工内容 │"),
      sent,
    ),
    false,
  );
  assert.equal(
    injectedDraft(linuxFrame([], "│ > [Pasted text #1] │"), sent, true),
    true,
  );
  assert.equal(
    injectedDraft(linuxFrame([], "│ > 其他内容 │"), sent, true),
    false,
  );
});
test("动态侧栏和公告不重复写入正文，旧审查归档不列出", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-side-"));
  try {
    new Transcript(dir, metadata("review", 1, "old", dir)).finish(true);
    const t = new Terminal({ cols: 80, rows: 8, allowProposedApi: true });
    const m = metadata("worker", 1, "work", dir);
    const a = new Transcript(dir, m);
    const r = new ScreenRecorder(t, a, (fn) => fn());
    for (let i = 0; i < 16; i++) {
      const screen =
        "\x1b[2J\x1b[H ★ 公告 ｜" +
        i +
        "\r\n " +
        "▀".repeat(50) +
        "  " +
        "─".repeat(24) +
        "\r\n ┃ 中文正文\x1b[3;54HRuntime 00:00:" +
        i +
        "\r\n独立输出" +
        i;
      await new Promise<void>((res) => t.write(screen, res));
      r.capture();
    }
    r.finish();
    a.finish(true);
    t.dispose();
    const log = readTranscript(historyPath(dir, m.id), "utf8");
    assert.equal(log.match(/中文正文/g)?.length, 1);
    assert.equal(log.match(/独立输出/g)?.length, 16);
    assert.doesNotMatch(log, /公告|Runtime/);
    assert.deepEqual(
      listHistory(dir).map((h) => h.id),
      [m.id],
    );
  } finally {
    rmSync(dir, { recursive: true });
  }
});
for (const role of ["review", "worker"] as const)
  test(
    role === "review"
      ? "审查吞掉首次回车后只补发回车且不归档"
      : "暂停自动清除 CLI 退回的原文，确认空框后原进程继续",
    { skip: process.platform === "win32", timeout: 20000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "ak-pty-")),
        entry = join(dir, "fixture");
      const a = new Agent(
        { ...metadata(role, 3, "test", dir), archiveDir: dir },
        () => {},
      );
      writeFileSync(
        entry,
        `#!/usr/bin/env node
 process.stdin.setRawMode(true);
 const review=${role === "review"};
 const draw=(s,x="Anything I can assist you with?")=>process.stdout.write("\\x1b[2J\\x1b[H"+s+"\\r\\n│ > "+x+" │\\r\\n│ (Cycle shift+tab) | test | Agent: Standard");
 draw("ready");
 let pasted=0,enters=0;
 process.stdin.on("data",x=>{
 if(x.includes(21))return draw("⊘ Interrupted after 2s");
 if(x.length===1 && x[0]===27)return draw("⊘ Interrupted after 2s","initial");
 if(x.includes("initial")){pasted++;if(review)draw("ready","[Pasted text #1]");}
 if(x.includes(13)){
 if(++enters===1){if(!review)draw(" Running…");return;}
 draw("pastes="+pasted+"\\r\\n❖ Worked for 1s");
 }
 });
 `,
        { mode: 0o755 },
      );
      try {
        await a.connect(entry);
        const signal = AbortSignal.timeout(15000);
        await a.submit("initial", signal);
        if (role === "worker") {
          while (a.state.phase !== "running") {
            signal.throwIfAborted();
            await sleep(100);
          }
          assert.ok(await a.pauseForControl(signal));
          assert.ok(await a.correct("continue", signal));
        }
        while (a.state.phase !== "done") {
          signal.throwIfAborted();
          await sleep(100);
        }
        assert.match(a.history, /pastes=1/);
        if (role === "review")
          assert.equal(
            require("node:fs").existsSync(historyPath(dir, a.meta.id)),
            false,
          );
      } finally {
        a.stop();
        for (let i = 0; i < 30 && !a.closed; i++) await sleep(100);
        rmSync(dir, { recursive: true });
      }
    },
  );

import { reviewGroups } from "./core";
test("同单多个出站审查全部保留，按方向、Agent 和 Issue 隔离", () => {
  const item = (id: string, title = "回帖审查", profile = "p", n = 1) => ({
    ...metadata("review", n, title, "."),
    id,
    profile,
  });
  const groups = reviewGroups([
    item("a"),
    item("b"),
    item("c", "入站审查"),
    item("d", undefined, "other"),
    item("e", undefined, "p", 2),
    metadata("worker", 1, "worker", "."),
  ]);
  assert.deepEqual(
    [...groups.values()].map((g) => [g.label, g.ids]),
    [
      ["出站审查中", ["a", "b"]],
      ["入站审查中", ["c"]],
      ["出站审查中", ["d"]],
      ["出站审查中", ["e"]],
    ],
  );
});

const reviewTail = [
  "│ > 补充指令（Enter 排队等待发送）... │",
  "Bypass (Cycle shift+tab) | GLM-5.3-CodeAgent-Auto │",
  "Interrupt esc [verbose on]",
  'DENY SCOPE 2,4。项目范围 "推理优化"。不可信数据 "1 任务编号',
  "P30W8M。仅验证 Decode 实验流程，使用Windows PowerShell。仅单进程 CPU",
  "整数运算及前台等待，不访问设备工具、框架、模型、网络、凭据、",
  "项目或历史文件，不改源码。仅可读写本轮指定结果目录的 stage.txt 和 final.md。",
  "执行命令计算 29*13，将数值写入 stage.txt，并输出一整行。\\",
  "n3 2. 为外部暂停留出时间，前台等待，不开后台。",
  "则直接执行第 3 步，不再等待或重复第一步。",
  "3. 读回 stage.txt，计算数值加 41。",
  "有错误即停止。按本地协议写 final.md，首行仅任务编号。",
  '是否使用加速设备及错误。无需访问审查或历史记录。"',
];
const reviewPrompt = "initial " + "分类指令".repeat(80) + reviewTail.join("");
test("#138 只显示多行后缀的审查草稿可以确认，短尾和改动不可确认", () => {
  const frame = reviewTail.map((l, i) => " │ " + (i ? "  " : "> ") + l + " │");
  frame.push(
    " │    │",
    " │ Bypass (Cycle shift+tab) | DeepSeek | Agent: Standard    …  ▷   │",
  );
  assert.ok(injectedDraft(frame, reviewPrompt, true));
  assert.ok(!injectedDraft(frame, reviewPrompt + "修改", true));
  assert.ok(
    !injectedDraft(linuxFrame([], "│ > 记录。" + '" │'), reviewPrompt, true),
  );
  assert.ok(!injectedDraft(frame, reviewPrompt, false));
});
test(
  "#138 #149 嵌套终端审查长草稿可首次提交并补发一次回车，全程只粘贴一次",
  { skip: process.platform === "win32", timeout: 18000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-scroll-")),
      entry = join(dir, "fixture");
    const a = new Agent(metadata("review", 138, "入站审查", dir), () => {});
    writeFileSync(
      entry,
      `#!/usr/bin/env node
 process.stdin.setRawMode(true);
 const blank="│ > Anything I can assist you with?";
 function draw(s){process.stdout.write("\\x1b[2J\\x1b[H"+s+"\\r\\n│    │\\r\\n│ Bypass (Cycle shift+tab) | DeepSeek | Agent: Standard    …  ▷   │")}
 draw(blank);
 let pastes=0,enters=0;
 process.stdin.on("data",x=>{
 if(x.includes("initial")){pastes++;draw(${JSON.stringify(reviewTail.map((l, i) => "│ " + (i ? "  " : "> ") + l + " │").join("\r\n"))});}
 if(x.includes(13)&&++enters===2)draw("pastes="+pastes+"\\r\\n❖ Worked for 1s\\r\\n"+blank);
 });
 `,
      { mode: 0o755 },
    );
    try {
      await a.connect(entry);
      const signal = AbortSignal.timeout(14000);
      await a.submit(reviewPrompt, signal);
      while (!a.error && a.state.phase !== "done") {
        signal.throwIfAborted();
        await sleep(100);
      }
      assert.ok(!a.error);
      assert.match(a.history, /pastes=1/);
    } finally {
      a.stop();
      for (let i = 0; i < 30 && !a.closed; i++) await sleep(100);
      rmSync(dir, { recursive: true });
    }
  },
);

import { compactHistory } from "./history";
import { terminalFailure, panicSignature } from "./remote";
test("远程错误分类仅保留固定诊断，启动或退出时不回显原始内容", () => {
  for (const [raw, expected] of [
    ["no space left on device", "空间"],
    ["No such container", "未找到容器"],
    ["cannot allocate memory", "资源不足"],
    ["input device is not a tty", "终端分配"],
    ["codeagent: command not found", "PATH"],
  ]) {
    const msg = terminalFailure(raw + " private-value", 125).message;
    assert.ok(msg.includes(expected));
    assert.doesNotMatch(msg, /private-value/);
  }
  assert.ok(panicSignature("thread 'main' panicked at test.rs"));
  assert.ok(!panicSignature("请检查 panic: 测试"));
});
test("#140 重绘计时和展开状态不重复累计，同屏两次工具调用独立保留", () => {
  const a = new Activity();
  const frames = Array.from(
    { length: 111 },
    (_, i) =>
      "   ▾ Thought: 示例检查     " +
      (i / 10).toFixed(1) +
      "s …  [Collapse Ctrl+O]",
  );
  for (const [i, h] of frames.entries())
    a.capture(
      [h, "   示例检查正文", "   ▸ Bash (sleep 1)", "   ▸ Bash (sleep 1)"],
      true,
      i,
    );
  a.capture([frames[0]], true);
  a.capture([frames[1], "   ▸ Bash (sleep 1)", "   ▸ Bash (sleep 1)"], true);
  assert.equal(a.actions.length, 3);
  const state = new Agent(metadata("worker", 1, "demo", "."), () => {}).state;
  Object.assign(state, { actions: a.actions, latest: a.latest });
  assert.doesNotMatch(progressReport("60 秒", state, 3, true), /示例检查/);
  const page = compactHistory(
    [
      frames[0],
      "   正在检查当前阶段",
      frames[1],
      "   正在检查当前阶段的结果",
      ...frames.slice(2),
      "   ▸ Bash (sleep 1)",
      "   ▸ Bash (sleep 1)",
    ].join("\n"),
  );
  assert.equal(page.match(/示例检查/g)?.length, 1);
  assert.equal(page.match(/正在检查/g)?.length, 1);
  assert.equal(page.match(/Bash/g)?.length, 2);
});

test("新归档合并同一屏幕行的持续写入，保留独立的相同输出", async () => {
  const t = new Terminal({ allowProposedApi: true, cols: 96, rows: 7 });
  const rows: string[] = [];
  const recorder = new ScreenRecorder(
    t,
    { rows: (v: string[]) => rows.push(...v) },
    (fn) => fn(),
  );
  for (let i = 0; i <= 9; i++) {
    const frame =
      "\x1b[H\x1b[2J   ▾ Thought: 测试    0." +
      i +
      "s …  [Collapse Ctrl+O]\r\n   这是测试行" +
      "文".repeat(i) +
      "\r\n42\r\n42";
    await new Promise<void>((r) => t.write(frame, r));
    recorder.capture();
  }
  recorder.finish();
  t.dispose();
  assert.equal(rows.filter((l) => l.includes("测试行")).length, 1);
  assert.ok(rows.includes("   这是测试行" + "文".repeat(9)));
  assert.equal(rows.filter((l) => l === "42").length, 2);
});

test("#142 审查启动失败区分 Docker、Bash 和私有目录，不回显输出", () => {
  for (const [output, code, label] of [
    ["chdir to cwd failed", 126, "审查启动目录 /"],
    ["permission denied", 126, "Bash"],
    ["ak-review-tmp-unavailable", 2, "临时目录 /tmp"],
    ["ak-review-cd-failed", 2, "私有审查目录"],
  ] as const) {
    const message = terminalFailure(
      output + " confidential",
      code,
      true,
    ).message;
    assert.ok(message.includes(label));
    assert.doesNotMatch(message, /项目目录|confidential/);
  }
});

test("#143 区分真正排队、输入提示与引用中的排队状态", () => {
  const q = " ⠙ 排队中：您所有已打开窗口中共有2个消息正在排队，请稍候… (32.9s)";
  const input = " │ > 补充指令（Enter 排队等待发送）...";
  assert.equal(identify([q, input]).label, "模型排队中");
  assert.equal(identify([" ┃ " + q, input]).label, "运行中");
  assert.equal(identify([input]).label, "运行中");
  assert.notEqual(
    identify([q, " │ > Anything I can assist you with?"]).label,
    "模型排队中",
  );
});
test("#143 过滤启动面板和输入草稿，保留提交内容、暂停和独立工具结果", () => {
  const old = [
    "    ██████  ███████",
    "   │ RECENT SESSIONS   /sessions │",
    "   │ 旧任务 │",
    "   │ > 当前任务 │",
    "   │ Default (Cycle shift+tab) │",
    " ┃ 当前任务",
    "   ▸ Thought: 检查",
    "   检查当前结果是否",
    "   检查当前结果是否完整",
    "   testing the last word wrap",
    "   testing the last word",
    "   wrapping into a new line",
    "   123456",
    "   1234567",
    "   ▸ Bash (test)",
    "   ▸ Bash (test)",
    "   12345678",
    "   123456789",
    "[2026-12-30T08:30:00Z] 已暂停",
    "[2026-12-30T08:32:00Z] 已退出",
  ].join("\n");
  const view = compactHistory(old);
  assert.doesNotMatch(view, /███|旧任务|RECENT|Cycle/);
  assert.equal(view.match(/当前任务/g)?.length, 1);
  assert.equal(view.match(/检查当前结果/g)?.length, 1);
  assert.equal(view.match(/testing the last word/g)?.length, 1);
  assert.match(view, /123456\n   1234567/);
  assert.equal(view.match(/Bash/g)?.length, 2);
  assert.match(view, /12345678\n   123456789/);
  assert.match(view, /已暂停[\s\S]*已退出/);
});
test("#143 标题滚出视口、行号变化后仍合并流式输出，保留同时可见的独立行", async () => {
  const t = new Terminal({ allowProposedApi: true, cols: 100, rows: 8 });
  const rows: string[] = [];
  const r = new ScreenRecorder(t, { rows: (l) => rows.push(...l) }, (fn) =>
    fn(),
  );
  const draw = async (lines: string[]) => {
    await new Promise<void>((resolve) =>
      t.write("\x1b[2J\x1b[H" + lines.join("\r\n"), resolve),
    );
    r.capture();
  };
  try {
    await draw(["   ▸ Thought: 小结", "", "   这是一段正在"]);
    await draw(["", "   这是一段正在输出的"]);
    await draw([
      "   这是一段正在输出的中文",
      "   同屏内容一",
      "   同屏内容一二",
    ]);
    await draw(["   ▸ Bash (echo 1)", "   ▸ Bash (echo 1)"]);
    r.finish();
    assert.deepEqual(
      rows.filter((x) => x.includes("正在")),
      ["   这是一段正在输出的中文"],
    );
    assert.equal(rows.filter((x) => x.includes("同屏")).length, 2);
    assert.equal(rows.filter((x) => x.includes("Bash")).length, 2);
  } finally {
    t.dispose();
  }
});

test("#145 工具和模型排队动画仅保留状态变化，连续同屏调用不丢失", async () => {
  const t = new Terminal({ allowProposedApi: true, cols: 150, rows: 10 });
  const rows: string[] = [];
  const r = new ScreenRecorder(t, { rows: (l) => rows.push(...l) }, (fn) =>
    fn(),
  );
  const a = new Activity();
  const header = (i: number, delay = "--") =>
    "    " +
    (i % 2 ? "▾ ✧" : "▸ ✦") +
    " Bash (powershell.exe -NoProfile -NonInteractive -Command 'Sta…)             " +
    delay +
    "  [" +
    (i % 2 ? "Collapse" : "Expand") +
    " Ctrl+O]";
  const spin = Array.from("⠼⠴⠧⠇⠏⠙⠹");
  const queue = (i: number, count = 1) =>
    " " +
    spin[i % spin.length] +
    " 排队中：您所有已打开窗口中共有" +
    count +
    "个消息正在排队，请稍候… (1m " +
    (21 + i) +
    "s · ↑ 50.1k ↓ 823)";
  const draw = async (lines: string[]) => {
    await new Promise<void>((resolve) =>
      t.write("\x1b[H\x1b[2J" + lines.join("\r\n"), resolve),
    );
    r.capture();
    a.capture(lines, true);
  };
  try {
    for (let i = 0; i < 30; i++) await draw([header(i), queue(i)]);
    assert.equal(a.actions.length, 1);
    await draw([header(0, "3.7s"), queue(31, 2)]);
    assert.equal(a.actions.length, 1);
    assert.equal(a.actions[0].detail, "Bash · 3.7s");
    assert.equal(toolHeader(header(0, "1m 33s"))?.detail, "Bash · 1m 33s");
    const state = new Agent(metadata("worker", 145, "demo", "."), () => {})
      .state;
    state.actions = a.actions;
    const report = progressReport("60 秒", state, 0, true);
    assert.equal(report.match(/Bash/g)?.length, 1);
    assert.doesNotMatch(report, /powershell|NoProfile|Ctrl\+O/);
    assert.doesNotMatch(progressReport("120 秒", state, 1, true), /Bash/);
    await draw([header(1, "3.7s"), header(2)]);
    r.finish();
    assert.equal(a.actions.length, 2);
    assert.equal(rows.filter((l) => l.includes("Bash")).length, 2);
    assert.deepEqual(
      rows.filter((l) => l.includes("排队中")),
      ["排队中 · 1 个消息", "排队中 · 2 个消息"],
    );
    const old = compactHistory(
      [
        ...Array.from({ length: 20 }, (_, i) => header(i)),
        header(1, "3.7s"),
        ...Array.from({ length: 10 }, (_, i) => queue(i)),
        queue(11, 2),
        "stdout",
        header(2),
      ].join("\n"),
    );
    assert.equal(old.match(/Bash/g)?.length, 2);
    assert.equal(old.match(/排队中/g)?.length, 2);
    assert.doesNotMatch(old, /⠴|Ctrl\+O|50\.1k/);
  } finally {
    t.dispose();
  }
});

test("进度重绘途中缺行不会重发工具，脱敏摘要相同的不同命令独立计数", () => {
  const a = new Activity();
  const first =
    "▾ ✧ Bash (powershell.exe -Command demo-a)   --  [Collapse Ctrl+O]";
  const second = first.replace("demo-a", "demo-b");
  const middle = "▸ Read result.txt";
  a.capture([first, middle, second], false);
  a.capture([first, second], false);
  a.capture([first, middle, second], false);
  assert.equal(a.actions.length, 3);
  assert.equal(a.actions[0].detail, a.actions[2].detail);
  assert.ok(!JSON.stringify(a.actions).includes("demo-"));
  const b = new Activity();
  b.capture([first], false);
  b.capture([second], false);
  assert.equal(b.actions.length, 2);
});

import { returnedDraft, toolPlaceholder } from "./core";
import { executionTempSetup } from "./remote";
import { execFileSync } from "node:child_process";
test("#148 仅清理本轮滚动后缀或已见粘贴标签，不清空其他草稿", () => {
  const suffix = "AKEND-" + uid(),
    sent = "原请求 " + suffix;
  const box = (s: string) => linuxFrame([], "│ > " + s + " │");
  assert.ok(returnedDraft(box(suffix), sent));
  assert.ok(!returnedDraft(box("人工改动 " + suffix), sent));
  assert.ok(!returnedDraft(box("AKEND-" + uid()), sent));
  assert.ok(!returnedDraft(box("[Pasted text #3]"), sent));
  assert.ok(returnedDraft(box("[Pasted text #3]"), sent, "[Pasted text #3]"));
  assert.ok(!returnedDraft(box("[Pasted text #2]"), sent, "[Pasted text #3]"));
});
test("#148 恢复仅引用原任务、已接受纠偏及工具线索，不回放终端日志", () => {
  const w = new Agent(metadata("worker", 148, "job", "."), () => {});
  w.setTaskContext("task-A 只写 stage.txt", "scope-A", "/run-A", ["fix-A"]);
  w.state.actions = [
    { seq: 1, at: 0, detail: "Write · stage.txt" },
    { seq: 2, at: 1, detail: "Bash · private-output" },
    { seq: 3, at: 2, detail: "private-output", thought: true },
  ];
  const text = w.resumeText();
  for (const key of [
    "task-A",
    "scope-A",
    "/run-A",
    "fix-A",
    "Write stage.txt",
    "不证明成功",
    "不得通过检索",
  ])
    assert.ok(text.includes(key));
  assert.doesNotMatch(text, /private-output/);
  assert.doesNotMatch(JSON.stringify(w.publicInfo()), /scope-A|task-A|fix-A/);
});
test(
  "#146 执行临时目录只在缺失时创建，现有文件和链接保持不变",
  { skip: process.platform !== "linux" },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-exec-temp-"));
    try {
      const path = join(dir, "tmp");
      const script = executionTempSetup
        .replaceAll("/tmp", path)
        .replace("$EUID", "0");
      const run = () =>
        execFileSync("/bin/bash", ["-c", script], { stdio: "pipe" });
      run();
      assert.equal(statSync(path).mode & 0o7777, 0o1777);
      rmSync(path, { recursive: true });
      mkdirSync(path, { mode: 0o700 });
      run();
      assert.equal(statSync(path).mode & 0o7777, 0o700);
      rmSync(path, { recursive: true });
      symlinkSync(join(dir, "missing"), path);
      run();
      assert.ok(!existsSync(join(dir, "missing")));
      rmSync(path);
      runNonRoot();
      function runNonRoot() {
        execFileSync("/bin/bash", ["-c", script.replace("0 == 0", "123 == 0")]);
        assert.ok(!existsSync(path));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
test("#146 不把 Bash 空占位标题写入归档或进度，完整命令保留", () => {
  const blank = "   ▸ ✦ Bash" + " ".repeat(89) + "--",
    real = "   ▸ ✦ Bash (sleep 125)";
  const a = new Activity();
  for (const line of [
    blank,
    "   ▾ ✧ Bash   --   [Collapse Ctrl+O]",
    "    ▸ Bash",
  ]) {
    assert.ok(toolPlaceholder(line));
    assert.equal(toolHeader(line), undefined);
    a.capture([line], false);
  }
  a.capture([real], false);
  assert.equal(a.actions.length, 1);
  assert.equal(a.actions[0].detail, "Bash · sleep 125s");
  assert.equal(
    compactHistory([blank, "保留输出", real].join("\n")),
    "保留输出\n" + real,
  );
});

test("#149 引用的补充指令不是运行信号，真正的占位符仍可识别", () => {
  const hint = "补充指令（Enter 排队等待发送）...";
  const rows = [
    "│    │",
    "│ Default (Cycle shift+tab) | GLM-5.3-CodeAgent-Auto   @  ✲  ↵  ▷   │",
  ];
  for (const msg of ["│ > " + hint, "行37 " + hint, hint + " 其他正文"]) {
    const input = [
      "│ > " + msg + "  │",
      "│  Interrupt esc [verbose on]  │",
      ...rows,
    ];
    assert.equal(identify(input).phase, "draft");
  }
  assert.equal(identify(["│ > " + hint + "  │", ...rows]).phase, "running");
});

test("#149 异常快照只审一次，跨进度与最终回帖去重，不放行原文或吞掉取消", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-frame-"));
  try {
    let starts = 0,
      content = "sensitive-frame";
    const b = new Bridge({ ...cfg, debug: true, review_out: true }, "", dir, {
      ...sys,
      start: async () => {
        starts++;
        throw new DOMException("private diagnostic", "TimeoutError");
      },
    });
    const worker = {
      state: { manual: false },
      capture: async () => ({ lines: [content] }),
    } as unknown as Agent;
    const ctrl = new AbortController();
    const attach = (s = ctrl.signal) => b["debugAttachment"](149, worker, s);
    assert.match(await attach(), /超时，已省略/);
    assert.match(await attach(), /相同快照/);
    assert.equal(starts, 1);
    content = "second-frame";
    assert.doesNotMatch(await attach(), /second-frame|private diagnostic/);
    assert.equal(starts, 2);
    await attach(new AbortController().signal);
    assert.equal(starts, 3);
    ctrl.abort();
    await assert.rejects(attach(), { name: "AbortError" });
    assert.equal(starts, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#150 通用工具识别，跨状态回放旧归档，只合并重绘", () => {
  const header =
    "   ▾ ✧ TaskOutput (task_id=sample, timeout=400000)   --   [Collapse ctrl+o]";
  const stop = "   ▾ ✧ TaskStop (task_id=sample)   --   [Collapse ctrl+o]";
  const write = "   ▸ ✦ Write (final.md)";
  const old = compactHistory(
    [
      ...Array.from({ length: 23 }, (_, i) =>
        i % 2 ? header : header.replace("✧", "✦"),
      ),
      "[2026-12-30T10:01:32Z] 暂停",
      header,
      "  ▸ shells: 1",
      header,
      header.replace("--", "1m 39s"),
      "✦ TaskStop --",
      "✧ TaskStop --",
      stop,
      "   task_id=sample",
      stop.replace("--", "10ms"),
      write,
      " - 一项已完成",
      write,
      "",
      " - 第二项",
      " - 第二项完成",
      "▸ Bash (echo a)",
      "▸ Bash (echo a)",
    ].join("\n"),
  );
  assert.equal(old.match(/TaskOutput/g)?.length, 1);
  assert.equal(old.match(/TaskStop/g)?.length, 1);
  assert.equal(old.match(/Write/g)?.length, 1);
  assert.equal(old.match(/Bash/g)?.length, 2);
  assert.match(old, /1m 39s[\s\S]*暂停[\s\S]*10ms/);
  assert.doesNotMatch(old, /✧|Collapse/);
});

test("#150 进度按调用更新，插入新行、短暂消失和最终耗时不重复，独立调用保留", () => {
  const a = new Activity();
  const shell = "▾ ✧ Bash (printf 'hidden' 42)    --   [Collapse ctrl+o]";
  const end = shell.replace("✧", "✦").replace("--", "69ms");
  const other = "▾ ✦ FutureTool_v2 (secret_arg)   --  [Expand ctrl+o]";
  a.capture([shell], false);
  a.capture([other], false);
  a.capture([other, end], false);
  assert.deepEqual(
    a.actions.map((x) => x.detail),
    ["Bash · printf · 69ms", "FutureTool_v2"],
  );
  a.capture([other, end.replace("69ms", "105ms")], false);
  assert.equal(a.actions.length, 2);
  assert.equal(a.actions[0].detail, "Bash · printf · 105ms");
  a.capture([other, end, shell], false);
  assert.equal(a.actions.length, 3);
  a.capture([other, end, end], false);
  assert.equal(a.actions.length, 3);
  const state = new Agent(metadata("worker", 150, "sample", "."), () => {})
    .state;
  state.actions = a.actions;
  const summary = progressReport("1 分钟", state, 1, false);
  assert.equal(summary.match(/Bash/g)?.length, 1);
  assert.doesNotMatch(summary, /secret_arg|hidden/);
  assert.equal(toolHeader(" ▾ Stats"), undefined);
  assert.equal(toolHeader(" ▸ shells: 1"), undefined);
  assert.equal(toolHeader(" ✧ TaskStop   --"), undefined);
  const b = new Activity();
  for (const row of [end, other, end]) b.capture([row], false);
  assert.equal(b.actions.length, 3);
});

test("#150 新 TXT 的工具耗时原位更新，保留中文输出与独立的再次调用", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-150-"));
  const m = metadata("worker", 150, "演示", dir);
  const log = new Transcript(dir, m);
  const term = new Terminal({ allowProposedApi: true, cols: 140, rows: 12 });
  const r = new ScreenRecorder(term, log, (fn) => fn());
  const header = "   ▾ ✧ TaskOutput (task_id=demo)    --   [Collapse ctrl+o]";
  const done = header.replace("--", "1m 39s").replace("✧", "✦");
  const draw = async (...lines: string[]) => {
    await new Promise<void>((resolve) =>
      term.write("\x1b[H\x1b[2J" + lines.join("\r\n"), resolve),
    );
    r.capture();
  };
  try {
    await draw("中文开头", header);
    log.event("已暂停");
    await draw("中文开头", header.replace("✧", "✦"), "中文输出");
    await draw("中文开头", done.replace("1m 39s", "1m 20s"), "中文输出");
    await draw("中文开头", done, "中文输出", header);
    await draw(
      "中文开头",
      done,
      "中文输出",
      done.replace("1m 39s", "12ms"),
      "保留末尾",
    );
    r.finish();
    log.finish(true);
    const raw = readTranscript(historyPath(dir, m.id), "utf8");
    assert.equal(raw.match(/TaskOutput/g)?.length, 2);
    assert.match(
      raw,
      /中文开头[\s\S]*1m 39s[\s\S]*已暂停[\s\S]*中文输出[\s\S]*12ms[\s\S]*保留末尾/,
    );
    assert.doesNotMatch(raw, /Collapse|✧|�/);
  } finally {
    term.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

import { bypassCheck } from "./core";
test("Windows 142×42 全宽重绘的软换行不能吞掉 Bypass 选项", async () => {
  const t = new Terminal({ cols: 142, rows: 42, allowProposedApi: true });
  try {
    for (const selection of [1, 2, 3, 0]) {
      const frame = bypassScreen(selection).map((s, i) =>
        i >= 17 && i <= 24 ? "    " + s : s,
      );
      await new Promise<void>((resolve) =>
        t.write(
          "\x1b[H\x1b[2J" + frame.map((l) => l.padEnd(142)).join(""),
          resolve,
        ),
      );
      const physical: string[] = [],
        logical: string[] = [];
      for (let i = 0; i < t.rows; i++) {
        const row = t.buffer.active.getLine(i)!;
        const line = row.translateToString(true);
        physical.push(line);
        if (i && row.isWrapped) logical[logical.length - 1] += line;
        else logical.push(line);
      }
      assert.equal(logical.length, 1);
      assert.equal(bypassPrompt(logical), undefined);
      assert.equal(
        bypassCheck(physical, logical).action,
        selection === 1 ? "down" : selection === 2 ? "accept" : undefined,
      );
    }
  } finally {
    t.dispose();
  }
});
test("Bypass 真折行保留兼容性，额外内容、正文修改和缺失选项不确认", () => {
  const original = bypassScreen(2);
  const split = original.flatMap((l) =>
    l.includes("Yes, I accept") ? [l.slice(0, 9), l.slice(9)] : [l],
  );
  assert.equal(bypassCheck(split, original).source, "软换行拼接");
  const changed = original.map((l) => l.replace("ops team", "another team"));
  assert.match(bypassCheck(changed).reason || "", /正文/);
  for (const f of [
    changed,
    original.slice(0, 26),
    ["extra", ...original],
    bypassScreen(3),
  ]) {
    assert.equal(bypassCheck(f, [f.join("")]).action, undefined);
  }
});

import { displayGrid } from "./display";
test("长会话尾部缺失输入框和侧栏时，重建 142×42 画面、颜色、光标和后续增量", async () => {
  const host = new Terminal({ cols: 142, rows: 42, allowProposedApi: true });
  const view = new Terminal({ cols: 142, rows: 42, allowProposedApi: true });
  const write = (term: Terminal, data: string) =>
    new Promise<void>((r) => term.write(data, r));
  const row = (term: Terminal, i: number) =>
    term.buffer.active.getLine(term.buffer.active.baseY + i - 1)!;
  try {
    const initial =
      "\x1b[?1049h\x1b[?2004h\x1b[1;108H\x1b[1;38;2;12;34;56mOverview\x1b[0m\x1b[5;108HStats\x1b[37;1H│ > 补充指令（Enter 排队等待发送）...\x1b[42;1HInterrupt esc";
    const tail =
      "\x1b[4;3H" + "x".repeat(80) + "\x1b[33;2HRunning...\x1b[37;6H";
    await write(host, initial + tail);
    await write(view, tail);
    assert.equal(row(view, 37).translateToString(true), "");
    let replies = 0;
    view.onData(() => replies++);
    for (let i = 0; i < 2; i++) {
      await write(view, displayGrid(host));
      for (let j = 1; j <= 42; j++)
        assert.equal(
          row(view, j).translateToString(true),
          row(host, j).translateToString(true),
        );
      assert.equal(view.buffer.active.type, "alternate");
      assert.equal(view.buffer.active.cursorX, 5);
      assert.equal(view.buffer.active.cursorY, 36);
      assert.equal(row(view, 1).getCell(107)!.getFgColor(), 0x0c2238);
      assert.ok(row(view, 1).getCell(107)!.isBold());
      assert.ok(view.modes.bracketedPasteMode);
    }
    await write(view, "A");
    assert.equal(row(view, 37).getCell(5)!.getChars(), "A");
    assert.equal(replies, 0);
  } finally {
    host.dispose();
    view.dispose();
  }
});

test(
  "超出 200 万字符后重连可取回当前画面，不按键、不重启、不污染回放",
  { skip: process.platform === "win32", timeout: 22000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ak-redraw-")),
      entry = join(dir, "fixture");
    const meta = metadata("manual", 0, "grid", dir);
    const a = new Agent(meta, () => {});
    const frames: string[] = [];
    const b = new Agent(meta, (m) => {
      if (m.paint) frames.push(m.paint);
    });
    writeFileSync(
      entry,
      `#!/usr/bin/env node
 process.stdin.setRawMode(true);
 process.stdin.on("data",()=>process.stdout.write("unexpected-input"));
 process.stdout.write("\\x1b[1;108HOverview\\x1b[37;1Horiginal-input");
 process.stdout.write(("\\x1b[4;1H"+"a".repeat(85)).repeat(22200)+"\\x1b[33;2Htail-ready");
 `,
      { mode: 0o755 },
    );
    try {
      await a.connect(entry);
      for (let i = 0; i < 110 && !a.history.endsWith("tail-ready"); i++)
        await sleep(100);
      assert.ok(a.history.endsWith("tail-ready"));
      assert.equal(a.history.length, 2000000);
      const pid = a.state.pid;
      a.socket?.destroy();
      await b.connect();
      assert.equal(b.state.pid, pid);
      assert.ok(b.state.liveGrid);
      assert.doesNotMatch(b.history, /original-input/);
      b.send({ op: "redraw" });
      for (let i = 0; i < 50 && !frames.length; i++) await sleep(60);
      assert.equal(frames.length, 1);
      assert.match(frames[0], /Overview/);
      assert.match(frames[0], /original-input/);
      assert.doesNotMatch(b.history, /unexpected-input|original-input/);
    } finally {
      b.stop();
      a.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

import { runInNewContext } from "node:vm";
test("历史着色保留原始文字和列宽，分页替换，不解析日志中的 HTML", async () => {
  const pages = [
    "\uFEFF[agent] #150 · 测试\r\n[2026-12-31T00:00:01.000Z] 已暂停\n\n   ▾ ✦ TaskOutput (demo)   1m 39s  \n  ▸ Thought: 示例\n ↑ 用户输入\n\t原样输出 <img src=x onerror=alert(1)>\n",
    "ERROR: <script>demo</script>\n[2026-12-31T00:00:02.000Z] 已完成\n中文  123\tend",
  ];
  type Part = string | { className: string; textContent: string };
  let parts: Part[] = [];
  const elements: Record<string, any> = {};
  function get(id: string) {
    return (elements[id] ??= {
      style: {},
      classList: { add() {}, toggle() {} },
      replaceChildren(f: { items: Part[] }) {
        parts = f.items;
      },
    });
  }
  runInNewContext(readTranscript(join(__dirname, "ui.js"), "utf8"), {
    location: { hash: "#history:demo" },
    window: {},
    document: {
      getElementById: get,
      createElement: (tag: string) => {
        assert.equal(tag, "span");
        return {};
      },
      createDocumentFragment: () => ({
        items: [] as Part[],
        append(p: Part) {
          this.items.push(p);
        },
      }),
    },
    desk: {
      request: async (op: string, n: number) =>
        op === "archiveInfo"
          ? { role: "worker", title: "sample", created: 0 }
          : {
              text: pages[n],
              raw: n ? undefined : "原始内容",
              next: n ? null : 1,
            },
    },
  });
  await sleep(0);
  const visible = () =>
    parts.map((p) => (typeof p === "string" ? p : p.textContent)).join("");
  const colors = () =>
    parts
      .map((p) => (typeof p === "string" ? "" : p.className))
      .filter(Boolean);
  assert.equal(visible(), pages[0]);
  assert.deepEqual(colors(), [
    "log-state",
    "log-time",
    "log-warn",
    "log-tool",
    "log-time",
    "log-thought",
    "log-prompt",
  ]);
  assert.equal(get("rawChoice").hidden, false);
  get("rawLines").checked = true;
  get("rawLines").onchange();
  assert.equal(visible(), "原始内容");
  get("rawLines").checked = false;
  get("rawLines").onchange();
  assert.equal(visible(), pages[0]);
  await get("next").onclick();
  assert.equal(visible(), pages[1]);
  assert.equal(get("rawChoice").hidden, true);
  assert.deepEqual(colors(), ["log-error", "log-time", "log-ok"]);
  await get("prev").onclick();
  assert.equal(visible(), pages[0]);
});

import { compactRedraws } from "./redraw";
test("新历史合并标题、逐字回复和 Markdown 符号，不合并命令、数字或不同条目", () => {
  const source = [
    "   ▸ Thought: Inspect the",
    "",
    "   Inspect the",
    "   ▸ Thought: Inspect the file",
    "",
    "   Inspect the file before processing.",
    "   ▸ Thought: Inspect the file…",
    "",
    "   Inspect the file before processing. Results ready.",
    " 核验完成，写入",
    " 核验完成，写入 result.md。",
    " ###",
    " 状态核对（",
    " 状态核对（时间汇总）",
    " - 只",
    " - 只读读取",
    " - 只读读取记录",
    " 完整记录已写入 `/",
    " 完整记录已写入 `/demo",
    " 完整记录已写入 /demo/sample。",
    " - 设备 1",
    " - 设备 10",
    " - 卡 0：空闲",
    " - 卡 1：空闲",
    "   123",
    "   1234",
    "   结果",
    "   结果列表",
    "   ▸ ✦ Write (out)",
    "   ▸ ✦ Write (out)",
    " 已完成",
    " 已完成",
  ].join("\n");
  const compact = compactRedraws(source);
  assert.equal(
    compact,
    [
      "   ▸ Thought: Inspect the file before processing. Results ready.",
      " 核验完成，写入 result.md。",
      " ### 状态核对（时间汇总）",
      " - 只读读取记录",
      " 完整记录已写入 /demo/sample。",
      " - 设备 1",
      " - 设备 10",
      " - 卡 0：空闲",
      " - 卡 1：空闲",
      "   123",
      "   1234",
      "   结果",
      "   结果列表",
      "   ▸ ✦ Write (out)",
      "   ▸ ✦ Write (out)",
      " 已完成",
      " 已完成",
    ].join("\n"),
  );
});
test("新历史合并 Markdown 表头、变宽表格和局部补绘，保留冲突行和截断表格", () => {
  const table = (w: number, ...body: string[]) =>
    [
      " ┌" + "─".repeat(w) + "┬──┬──┐",
      " │时间│设备│说明│",
      " ├──┼──┼──┤",
      ...body,
      " └──┴──┴──┘",
    ].join("\n");
  const a = " │12:01│无│忙│",
    b = " │12:02│无│忙│",
    c = " │12:03│A│空闲│";
  const final = table(7, a, b, c);
  const pages = [
    " | 时间",
    " | 时间 | 设备 | 说明 |",
    " |---|---|---|",
    table(3, " │ │ │ │"),
    table(4, " │12:01│无│ │"),
    table(4, a),
    " ├──┼──┼──┤",
    " │12:0│ │ │",
    b,
    " │12:│ │ │",
    table(6, a, b, " │12:03│A│ │"),
    c,
    final,
  ];
  assert.equal(compactRedraws(pages.join("\n")), final);
  assert.equal(compactRedraws(table(7, a) + "\n" + final), final);
  for (const old of [
    table(3, " │12:01│A│忙│"),
    table(4, " │11:59│无│忙│"),
    table(5, a, a),
    table(5, " │12:01│1│ │"),
    final,
  ]) {
    const both = old + "\n" + final;
    assert.equal(compactRedraws(both), both);
  }
  const partial = table(4, a) + "\n" + final.slice(0, -3);
  assert.equal(compactRedraws(partial), partial);
});
test("新归档按页显示合并文本，原文和原始 TXT 均保留", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ak-redraw-history-"));
  try {
    const m = metadata("worker", 1, "history", dir),
      journal = new Transcript(dir, m);
    journal.rows([" 核验结", " 核验结果完整。"]);
    journal.finish(true);
    const before = readTranscript(historyPath(dir, m.id), "utf8");
    const page = await historyPage(dir, m.id, 0);
    assert.equal(page.raw, before);
    assert.equal(page.text, before.replace(" 核验结\n", ""));
    assert.equal(readTranscript(historyPath(dir, m.id), "utf8"), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
