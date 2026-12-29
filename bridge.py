"""Poll one GitHub repo, queue new issues and run one supervised PTY task at a time."""

import asyncio, getpass, json, os, re, secrets, sqlite3, stat, sys, time
from pathlib import Path
import aiohttp
from sessions import Session, Blocked, audit


def parse(issue, cfg):
    if (
        "pull_request" in issue
        or issue.get("state") != "open"
        or cfg["tag"] not in issue["title"]
        or issue["user"]["login"].casefold()
        not in {a.casefold() for a in cfg["authors"]}
    ):
        raise Blocked("标题、作者或状态不匹配")
    body = (issue["body"] or "").replace("\r\n", "\n").strip()
    m = re.fullmatch(r"## CodeAgent v1\n+### Prompt\n+(.+)", body, re.S)
    if (
        not m
        or not m[1].strip()
        or len(body.encode()) > 10000
        or re.search(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", body)
    ):
        raise Blocked("Issue 格式无效或超过 10000 字节")
    return m[1].strip()


def scrub(s):
    s = re.sub(
        r"(?s)-----BEGIN [^-]*PRIVATE KEY-----.*?(?:-----END [^-]*PRIVATE KEY-----|\Z)",
        "[已脱敏]",
        s,
    )
    s = re.sub(
        r'(?im)^.*(?:password|passwd|密码|secret|api[_ -]?key|authorization|access[_ -]?token|cookie|口令|密钥|令牌|\btoken\b)["\x27\s]*[:：=].*$',
        "[已脱敏]",
        s,
    )
    return re.sub(
        r"(?i)(?:github_pat_|gh[pousr]_|sk-)[a-z0-9_-]{12,}|bearer +[^\s]+",
        "[已脱敏]",
        s,
    )


def pieces(text):
    # Keep line boundaries. Never split an exceptionally long secret into unreviewed fragments.
    part = ""
    for line in text.splitlines(keepends=True):
        if len(line.encode()) > 8500:
            raise Blocked("单行超过 8500 字节，请在本地核对结果")
        if len((part + line).encode()) > 8500:
            yield part
            part = ""
        part += line
    if part:
        yield part


class GitHub:
    def __init__(self, http, repo):
        self.http = http
        self.url = "https://api.github.com/repos/" + repo + "/issues"
        self.pause = 0
        self.lock = asyncio.Lock()

    async def request(self, path="", body=None, method=None):
        async with self.lock:
            await asyncio.sleep(max(0, self.pause - time.time()))
            async with self.http.request(
                method or ("GET" if body is None else "POST"),
                self.url + path,
                json=body,
                allow_redirects=False,
            ) as response:
                if response.status not in (200, 201):
                    if (
                        response.status >= 500
                        or response.status == 429
                        or (
                            response.status == 403
                            and (
                                "Retry-After" in response.headers
                                or response.headers.get("X-RateLimit-Remaining") == "0"
                            )
                        )
                    ):
                        from lifecycle import Retry

                        self.pause = max(
                            time.time() + int(response.headers.get("Retry-After", "5")),
                            int(response.headers.get("X-RateLimit-Reset", "0"))
                            if response.headers.get("X-RateLimit-Remaining") == "0"
                            else 0,
                        )
                        raise Retry()
                    if response.status in (403, 429):
                        self.pause = time.time() + int(
                            response.headers.get("Retry-After", "60")
                        )
                        if response.headers.get("X-RateLimit-Remaining") == "0":
                            self.pause = max(
                                self.pause,
                                int(response.headers.get("X-RateLimit-Reset", "0")),
                            )
                    raise Blocked("GitHub HTTP " + str(response.status))
                return await response.json()

    async def newer(self, after):
        result = []
        page = 1
        while True:
            rows = await self.request(
                f"?state=all&sort=created&direction=desc&per_page=100&page={page}"
            )
            for issue in rows:
                if after is None:
                    return [issue]
                if issue["number"] > after:
                    result.append(issue)
            if len(rows) < 100 or any(x["number"] < after for x in rows):
                return result
            page += 1


class Queue:
    def __init__(self, cfg):
        self.db = sqlite3.connect(Path(cfg["home"]) / "queue.db")
        self.db.execute("PRAGMA secure_delete=ON")
        self.db.executescript("""CREATE TABLE IF NOT EXISTS cursor(id INTEGER PRIMARY KEY,n INTEGER);
        CREATE TABLE IF NOT EXISTS jobs(n INTEGER PRIMARY KEY, stamp TEXT, status TEXT);
        CREATE TABLE IF NOT EXISTS checkpoints(n INTEGER PRIMARY KEY, data TEXT NOT NULL);
        UPDATE jobs SET status='interrupted' WHERE status='running' AND n NOT IN (SELECT n FROM checkpoints);
        UPDATE jobs SET status='queued' WHERE status='running';""")
        self.db.commit()

    def save(self, n, data):
        with self.db:
            self.db.execute(
                "INSERT OR REPLACE INTO checkpoints VALUES(?,?)", (n, json.dumps(data))
            )

    def load(self, n):
        row = self.db.execute("SELECT data FROM checkpoints WHERE n=?", (n,)).fetchone()
        return json.loads(row[0]) if row else {}

    def cursor(self):
        row = self.db.execute("SELECT n FROM cursor WHERE id=1").fetchone()
        return row[0] if row else None

    def add(self, rows, cfg):
        after = self.cursor()
        with self.db:
            for r in rows:
                if (
                    after is None
                    or "pull_request" in r
                    or cfg["tag"] not in r["title"]
                    or r["state"] != "open"
                ):
                    continue
                if r["user"]["login"].casefold() not in {
                    x.casefold() for x in cfg["authors"]
                }:
                    continue
                self.db.execute(
                    "INSERT OR IGNORE INTO jobs VALUES(?,?,'queued')",
                    (r["number"], r["updated_at"]),
                )
            self.db.execute(
                "INSERT OR REPLACE INTO cursor VALUES(1,?)",
                (max([after or 0] + [r["number"] for r in rows]),),
            )

    def next(self):
        return self.db.execute(
            "SELECT n,stamp FROM jobs WHERE status='queued' ORDER BY n LIMIT 1"
        ).fetchone()

    def mark(self, n, status):
        with self.db:
            self.db.execute("UPDATE jobs SET status=? WHERE n=?", (status, n))
            if status in ("done", "cancelled", "rejected"):
                self.db.execute("DELETE FROM checkpoints WHERE n=?", (n,))


def read_local(folder, name, limit=1000000):
    path = folder / name
    if not path.exists():
        return ""
    meta = path.lstat()
    if (
        folder.is_symlink()
        or path.is_symlink()
        or not stat.S_ISREG(meta.st_mode)
        or meta.st_nlink != 1
        or meta.st_size > limit
        or folder.resolve() != folder
        or path.resolve() != path
    ):
        raise Blocked("结果文件路径、类型或大小异常")
    return path.read_text(encoding="utf-8-sig")


def summary(folder, state, minute, offset):
    notes = [
        s.strip()
        for s in read_local(folder, "progress.txt", 64000).splitlines()
        if s.strip()
    ]
    latest = notes[-1][:360] if notes else "暂无新的公开工作摘要"
    brief = " · ".join(x[:18] for x in notes[offset:])[:900]
    tools = "、".join(state["tools"]) or "暂未识别到工具"
    return (
        f"**进度 · {minute} 分钟**\n\n最近进展：{latest}\n\n本分钟摘要：{brief or '暂无新增'}"
        f"\n\n已观测工具类型：{tools}"
    ), len(notes)


def instruction(folder, prompt):
    return (
        "执行下述已审查项目任务。仅在授权项目范围操作，不访问凭据或无关文件，不直接向 GitHub 发帖。"
        "保持本地用户可接管。仅把可公开的短工作摘要逐条追加到指定目录的 progress.txt，每行一句，"
        "不记录内部推理、工具参数、凭据和原始日志。结束前必须将完整最终答复原文用 UTF-8 写入该目录 final.md，"
        "聊天最终回复须与文件一致。不要提交这些文件。若不能写文件则明确告知本地用户。"
        "输出目录 "
        + json.dumps(str(folder), ensure_ascii=False)
        + "。任务 JSON "
        + json.dumps(prompt, ensure_ascii=False)
    )


class Job:
    def __init__(self, cfg, gh, n):
        self.cfg, self.gh, self.n = cfg, gh, n
        self.interval = 60

    async def unchanged(self):
        issue = await self.gh.request(f"/{self.n}")
        parse(issue, self.cfg)
        if self.snapshot != [issue[k] for k in ("id", "title", "body")] + [
            issue["user"]["login"]
        ]:
            raise Blocked("Issue 已修改")

    async def approve(self, text):
        blocks = list(pieces(scrub(text)))
        if not blocks or not text.strip():
            raise Blocked("没有可发布内容")
        approved = []
        for i, part in enumerate(blocks, 1):
            if len(blocks) > 1:
                part = f"**最终答复 {i}/{len(blocks)}**\n\n" + part
            approved.append(await audit(self.cfg, "out", part))
        return approved

    async def publish(self, text):
        for body in await self.approve(text):
            await self.unchanged()
            await self.gh.request(f"/{self.n}/comments", {"body": body})
            if self.n:
                print(f"#{self.n} 已发布审查通过的评论", flush=True)

    async def execute(self, stamp):
        issue = await self.gh.request(f"/{self.n}")
        if issue["updated_at"] != stamp:
            raise Blocked("排队后 Issue 已发生变化，请新建任务")
        prompt = parse(issue, self.cfg)
        self.snapshot = [issue[k] for k in ("id", "title", "body")] + [
            issue["user"]["login"]
        ]
        print(f"#{self.n} 入站审查", flush=True)
        try:
            await audit(self.cfg, "in", prompt)
        except Blocked as e:
            from sessions import REASONS

            if str(e) in REASONS.values():
                await self.publish("请求不通过。" + str(e))
            raise
        print(f"#{self.n} 入站通过", flush=True)
        await self.unchanged()
        project = Path(self.cfg["project"]).resolve()
        folder = project / (
            ".codeagent-result-" + str(self.n) + "-" + secrets.token_hex(6)
        )
        folder.mkdir(mode=0o700)
        print(f"#{self.n} 本地结果目录", folder, flush=True)
        async with Session(self.cfg, "worker", project) as agent:
            await self.unchanged()
            await agent.submit(instruction(folder, prompt))
            print(f"#{self.n} 已写入本地终端", flush=True)
            await self.watch(agent, folder)

    async def finish(self, result):
        await self.publish(result)

    async def watch(self, agent, folder):
        checkpoint = getattr(self, "cp", {})
        started = time.monotonic() - max(
            0, time.time() - checkpoint.get("started", time.time())
        )
        minute = max(
            checkpoint.get("minute", 1),
            int((time.monotonic() - started) // self.interval) + 1,
        )
        offset = checkpoint.get("offset", 0)
        pending = None
        observed = False
        done_at = None

        async def report(text):
            try:
                await self.publish(text)
            except Exception as e:
                print("进度未发布", error(e), flush=True)

        try:
            while True:
                await asyncio.sleep(0.4)
                state = await agent.state()
                elapsed = time.monotonic() - started
                phase = state["agent"]["phase"]
                if state["manual"]:
                    done_at = None
                    continue
                if phase == "running":
                    observed = True
                if (
                    not observed
                    and elapsed > 50
                    and phase in ("draft", "idle", "command")
                ):
                    raise Blocked("50 秒内未观察到提交成功，未自动重发")
                if phase == "interrupted":
                    raise Blocked("执行已中断，未发布结果")
                if phase == "done":
                    if done_at is None:
                        done_at = elapsed
                    if elapsed - done_at < 1:
                        continue
                    if pending:
                        await pending
                    result = read_local(folder, "final.md")
                    if not result.strip():
                        raise Blocked("未找到完整 final.md，不使用截断的屏幕内容回帖")
                    await self.finish(result)
                    return
                done_at = None
                if elapsed >= minute * self.interval and observed:
                    if not pending or pending.done():
                        text, offset = summary(folder, state, minute, offset)
                        pending = asyncio.create_task(report(text))
                    minute += 1
                    if hasattr(self, "save"):
                        self.save(minute=minute, offset=offset)
        finally:
            if pending and not pending.done():
                pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)


def error(exc):
    return str(exc) if isinstance(exc, Blocked) else type(exc).__name__


async def run(cfg, token):
    queue = Queue(cfg)
    headers = {
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json",
    }
    async with aiohttp.ClientSession(
        headers=headers, timeout=aiohttp.ClientTimeout(total=25)
    ) as http:
        gh = GitHub(http, cfg["repo"])

        async def poll():
            while True:
                try:
                    n = queue.cursor()
                    rows = await gh.newer(n)
                    queue.add(rows, cfg)
                    if n != queue.cursor():
                        print(
                            "监听",
                            cfg["repo"],
                            cfg["tag"],
                            "游标",
                            queue.cursor(),
                            flush=True,
                        )
                except Exception as exc:
                    print("轮询失败", error(exc), flush=True)
                    await asyncio.sleep(10)
                await asyncio.sleep(5)

        task = asyncio.create_task(poll())
        try:
            while True:
                row = queue.next()
                if row is None:
                    await asyncio.sleep(0.5)
                    continue
                n, stamp = row
                from lifecycle import Managed, Closed, Retry

                job = Managed(cfg, gh, n, queue)
                job.save()
                queue.mark(n, "running")
                try:
                    await job.execute(stamp)
                except Closed:
                    queue.mark(n, "cancelled")
                    print(f"#{n} 已关闭，停止本地任务", flush=True)
                except (Retry, aiohttp.ClientError, asyncio.TimeoutError) as exc:
                    queue.mark(n, "queued")
                    print(f"#{n} 等待恢复", error(exc), flush=True)
                    await asyncio.sleep(10)
                except Exception as exc:
                    print(f"#{n} 停止", error(exc), flush=True)
                    queue.mark(n, "blocked")
                else:
                    queue.mark(n, "rejected" if job.cp.get("refused") else "done")
                    print(f"#{n} 已确认关闭", flush=True)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            queue.db.close()


async def local_test(cfg):
    class LocalHub:
        async def request(self, path, body=None):
            if body:
                print("本地预览，未向 GitHub 发帖", body["body"], flush=True)
                return {}
            return dict(
                number=0,
                id=0,
                state="open",
                user=dict(login=cfg["authors"][0]),
                title=cfg["tag"] + " 只读联调",
                updated_at="test",
                body=Path(__file__)
                .with_name("issue-template.md")
                .read_text(encoding="utf-8"),
            )

    await Job(cfg, LocalHub(), 0).execute("test")


if __name__ == "__main__":
    sys.modules["bridge"] = sys.modules[__name__]
    cfg = json.loads(
        Path(sys.argv[1] if len(sys.argv) > 1 else "bridge.json").read_text(
            encoding="utf-8-sig"
        )
    )
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", cfg["repo"]) or not re.fullmatch(
        r"\[[\w.-]+\]", cfg["tag"]
    ):
        sys.exit("请检查仓库和标记")
    if not Path(cfg["project"]).is_absolute():
        sys.exit("project 必须为绝对路径")
    if (
        not isinstance(cfg["authors"], list)
        or not cfg["authors"]
        or not cfg["scope"]
        or not Path(cfg["project"]).is_dir()
    ):
        sys.exit("请配置项目路径、允许作者及项目范围")
    home = (
        Path.home() / ".codeagent-bridge" / cfg["repo"].replace("/", "@") / cfg["tag"]
    )
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    cfg["home"] = str(home)
    if not cfg.get("agent"):
        cfg["agent"] = os.environ.get("BRIDGE_AGENT_PATH")
    if "--local-test" in sys.argv:
        try:
            asyncio.run(local_test(cfg))
        except Blocked as exc:
            sys.exit(str(exc))
        sys.exit(0)
    token = (
        os.environ.pop("BRIDGE_GITHUB_TOKEN", "")
        or getpass.getpass("GitHub Token（隐藏输入）: ").strip()
    )
    if not token:
        sys.exit("缺少 GitHub Token")
    try:
        asyncio.run(run(cfg, token))
    except KeyboardInterrupt:
        pass
