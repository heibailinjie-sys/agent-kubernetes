import asyncio
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from bridge import Queue, Blocked
from lifecycle import Managed, Closed, Retry
from test_bridge import config, FakeHub


class Hub(FakeHub):
    def __init__(self):
        super().__init__("LONG_TEST")
        self.fail_post = False
        self.fail_close = False
        self.events = []

    async def request(self, path, body=None, method=None):
        if method == "PATCH":
            self.events.append("close")
            if self.fail_close:
                self.fail_close = False
                raise Retry()
            self.issue.update(body)
        elif "comments?" in path:
            return [{"body": p} for p in self.posts]
        elif body:
            self.posts.append(body["body"])
            self.events.append("post")
            if self.fail_post:
                self.fail_post = False
                raise Retry()
            return body
        return self.issue.copy()


async def approve(cfg, direction, text):
    return text


class Lifecycle(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cfg = config(self.tmp.name)
        self.gh = Hub()
        self.queue = Queue(self.cfg)
        self.addCleanup(lambda: self.queue.db.close())
        self.queue.add([], self.cfg)
        self.queue.add([self.gh.issue], self.cfg)
        self.job = self.new()
        self.job.save(run="fixture", signature=self.job.verify(self.gh.issue)[1])
        self.queue.mark(5, "running")
        for module in ("bridge", "lifecycle"):
            p = patch(module + ".audit", approve)
            p.start()
            self.addCleanup(p.stop)

    def new(self):
        j = Managed(self.cfg, self.gh, 5, self.queue)
        j.poll_seconds = 0.1
        return j

    def restart(self):
        self.queue.db.close()
        self.queue = Queue(self.cfg)
        self.assertEqual(self.queue.next()[0], 5)
        return self.new()

    async def test_post_accepted_but_response_lost(self):
        self.gh.fail_post = True
        with self.assertRaises(Retry):
            await self.job.prepare("x\n" * 5000, False)
        self.assertEqual(self.gh.events, ["post"])
        await self.restart().execute("stamp")
        self.assertEqual(self.gh.events, ["post", "post", "close"])
        self.assertEqual(self.gh.issue["state_reason"], "completed")

    async def test_recover_close_without_repost(self):
        self.gh.fail_close = True
        with self.assertRaises(Retry):
            await self.job.prepare("refused", True)
        await self.restart().execute("stamp")
        self.assertEqual(self.gh.events, ["post", "close", "close"])
        self.assertEqual(self.gh.issue["state_reason"], "not_planned")

    async def test_no_replay_if_worker_lost(self):
        self.job.save(phase="active")
        with self.assertRaises(Blocked):
            await self.restart().execute("stamp")
        self.assertFalse(self.gh.events)

    async def test_closed_while_in_review(self):
        async def slow(*args):
            await asyncio.sleep(20)

        with patch("lifecycle.audit", slow):
            t = asyncio.create_task(self.job.execute("stamp"))
            await asyncio.sleep(0.2)
            self.gh.issue["state"] = "closed"
            with self.assertRaises(Closed):
                await asyncio.wait_for(t, 2)
        self.assertFalse(self.gh.events)

    async def running(self):
        task = asyncio.create_task(self.job.execute("stamp"))
        for _ in range(150):
            if task.done():
                await task
            if (
                self.job.cp.get("phase") == "active"
                and (Path(self.job.cp["folder"]) / "progress.txt").exists()
            ):
                return task
            await asyncio.sleep(0.1)
        self.fail("no active worker")

    @unittest.skipIf(os.name == "nt", "POSIX PTY fixture")
    async def test_remote_close_stops_real_pty(self):
        t = await self.running()
        self.gh.issue["state"] = "closed"
        with self.assertRaises(Closed):
            await asyncio.wait_for(t, 8)
        self.assertIsNotNone(self.job.agent.proc.poll())
        self.assertFalse(self.gh.posts)

    @unittest.skipIf(os.name == "nt", "POSIX PTY fixture")
    async def test_reconnect_and_finish(self):
        t = await self.running()
        t.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await t
        proc = self.job.agent.proc
        self.assertIsNone(proc.poll())
        j = self.restart()
        await asyncio.wait_for(j.execute("stamp"), 15)
        self.assertIsNone(j.agent.proc)
        self.assertEqual(self.gh.events, ["post", "close"])
        await asyncio.to_thread(proc.wait, 5)
