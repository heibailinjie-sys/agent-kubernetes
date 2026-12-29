import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaults,
  missingForWatch,
  decision,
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
import { Agent, metadata } from "./agents";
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
  assert.throws(() => settings({ ...cfg, review_timeout: 0 }));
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
 draw((m?'CA'+m[1]+' PASS':'OK')+'\\r\\n❖ Worked for 1s')
 })
 `,
      { mode: 0o755 },
    );
    const system: System = {
      ...sys,
      log: console.log,
      start: async (role, n, title, cwd) => {
        const a = new Agent(metadata(role, n, title, cwd), () => {});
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
    const b = new Bridge(
      { ...cfg, project: dir, review_timeout: 8 },
      "",
      dir,
      system,
      http,
    );
    try {
      await b.execute(3, "v1");
      assert.deepEqual(ids, ["review", "worker", "review"]);
      assert.match(messages[0], /OK\n\[已脱敏\]/);
      assert.equal(messages[1], "closed");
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
