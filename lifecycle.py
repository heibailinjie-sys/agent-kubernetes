"""One Issue owns a single worker. Remote comments are the delivery receipts."""

import asyncio
import hashlib
import json
import secrets
import time
from pathlib import Path

import aiohttp

from bridge import Job, instruction, parse
from sessions import Session, Blocked, audit, REASONS


class Closed(Exception):
    pass


class Retry(Exception):
    pass


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


class Managed(Job):
    poll_seconds = 5

    def __init__(self, cfg, gh, n, queue):
        super().__init__(cfg, gh, n)
        self.queue = queue
        self.cp = queue.load(n)
        self.agent = None
        self.finishing = False

    def save(self, **fields):
        self.cp.update(fields)
        self.queue.save(self.n, self.cp)

    def verify(self, issue):
        if issue["state"] == "closed":
            raise Closed()
        prompt = parse(issue, self.cfg)
        signature = fingerprint(
            [
                issue["id"],
                issue["title"],
                issue["body"],
                issue["user"]["login"],
                self.cfg["project"],
                self.cfg["scope"],
            ]
        )
        if self.cp.get("signature", signature) != signature:
            raise Blocked("Issue 或项目配置已修改，停止执行")
        return prompt, signature

    async def unchanged(self):
        return self.verify(await self.gh.request(f"/{self.n}"))

    async def monitor_remote(self):
        while True:
            await asyncio.sleep(self.poll_seconds)
            if self.finishing:
                return
            try:
                await self.unchanged()
            except (Retry, aiohttp.ClientError, asyncio.TimeoutError):
                continue
            except Closed:
                if self.finishing:
                    return
                raise

    async def execute(self, stamp):
        work = asyncio.create_task(self.resume(stamp))
        guard = asyncio.create_task(self.monitor_remote())
        detach = False
        try:
            done, _ = await asyncio.wait(
                [work, guard], return_when=asyncio.FIRST_COMPLETED
            )
            if guard in done:
                await guard
            await work
        except (
            asyncio.CancelledError,
            Retry,
            aiohttp.ClientError,
            asyncio.TimeoutError,
        ):
            detach = True
            raise
        finally:
            for task in (guard, work):
                if not task.done():
                    task.cancel()
            await asyncio.gather(work, guard, return_exceptions=True)
            if (
                self.agent
                and hasattr(self.agent, "http")
                and not self.agent.http.closed
            ):
                self.agent.detach = detach and self.cp.get("phase") == "active"
                await self.agent.__aexit__(None, None, None)

    async def resume(self, stamp):
        phase = self.cp.get("phase", "new")
        project = Path(self.cfg["project"]).resolve()
        if self.cp.get("address"):
            agent = Session(self.cfg, "worker", project)
            try:
                await agent.reconnect(self.cp["address"])
                self.agent = agent
            except (aiohttp.ClientConnectorError, Blocked):
                # After a machine restart never automatically resubmit an ambiguous prompt.
                self.agent = None
        issue = await self.gh.request(f"/{self.n}")
        if issue["state"] == "closed" and phase == "closing":
            return
        prompt, signature = self.verify(issue)
        if phase in ("delivering", "closing"):
            await self.deliver()
            return
        if phase == "ready":
            from bridge import read_local

            result = read_local(Path(self.cp["folder"]), "final.md")
            if fingerprint(result) != self.cp["digest"]:
                raise Blocked("最终结果已变化，停止续传")
            await self.finish(result)
            return
        if phase == "active":
            if not self.agent:
                raise Blocked("原终端已丢失，执行状态不明。请核查本地结果，未重发指令")
            await self.watch(self.agent, Path(self.cp["folder"]))
            return
        if issue["updated_at"] != stamp:
            raise Blocked("排队后 Issue 已发生变化")
        self.save(signature=signature, run=secrets.token_hex(12))
        print(f"#{self.n} 入站审查", flush=True)
        try:
            await audit(self.cfg, "in", prompt)
        except Blocked as exc:
            if str(exc) not in REASONS.values():
                raise
            await self.prepare("请求不通过。" + str(exc), True)
            return
        await self.unchanged()
        folder = project / f".codeagent-result-{self.n}-{self.cp['run'][:12]}"
        folder.mkdir(mode=0o700)
        print(f"#{self.n} 入站通过，结果目录 {folder}", flush=True)
        self.agent = Session(self.cfg, "worker", project)
        await self.agent.__aenter__()
        await self.unchanged()
        # Persist dispatch intent before writing to the PTY, even if the HTTP response is lost.
        self.save(
            phase="active",
            address=self.agent.address(),
            folder=str(folder),
            started=time.time(),
        )
        await self.agent.submit(instruction(folder, prompt))
        await self.watch(self.agent, folder)

    async def finish(self, result):
        self.save(phase="ready", digest=fingerprint(result))
        await self.prepare(result, False)

    async def prepare(self, result, refused):
        approved = await self.approve(result)
        if not approved or any(not x.strip() for x in approved):
            raise Blocked("出站内容为空")
        messages = [
            body + f"\n\n<!-- codeagent:{self.cp['run']}:{i}/{len(approved)} -->"
            for i, body in enumerate(approved, 1)
        ]
        self.save(phase="delivering", messages=messages, refused=refused)
        await self.deliver()

    async def receipts(self):
        page = 1
        seen = set()
        while True:
            batch = await self.gh.request(
                f"/{self.n}/comments?per_page=100&page={page}"
            )
            seen.update((r.get("body") or "").replace("\r\n", "\n") for r in batch)
            if len(batch) < 100:
                return seen
            page += 1

    async def deliver(self):
        messages = self.cp["messages"]
        seen = await self.receipts()
        for text in messages:
            if text in seen:
                continue
            await self.unchanged()
            reply = await self.gh.request(f"/{self.n}/comments", {"body": text})
            if (reply.get("body") or "").replace("\r\n", "\n") != text:
                raise Retry("等待确认回帖")
            seen.add(text)
        await self.unchanged()
        self.save(phase="closing")
        self.finishing = True
        response = await self.gh.request(
            f"/{self.n}",
            dict(
                state="closed",
                state_reason="not_planned" if self.cp.get("refused") else "completed",
            ),
            method="PATCH",
        )
        if response.get("state") != "closed":
            raise Retry("等待确认关闭")
