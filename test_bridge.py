import unittest, tempfile, os, asyncio
from pathlib import Path
from bridge import Job, Queue, parse, Blocked, scrub, pieces
from sessions import decision

ROOT = Path(__file__).resolve().parent


class FakeHub:
    def __init__(self, task):
        self.issue = dict(
            number=5,
            id=5,
            title="[local] smoke",
            body="## CodeAgent v1\n\n### Prompt\n" + task,
            user={"login": "test"},
            state="open",
            updated_at="stamp",
        )
        self.posts = []

    async def request(self, path, body=None):
        if body:
            self.posts.append(body["body"])
        return self.issue.copy()


def config(p):
    return dict(
        tag="[local]",
        authors=["test"],
        home=p,
        project=p,
        scope="demo",
        agent=str(ROOT / "fake_agent.py"),
        review_timeout=15,
        browser=False,
    )


class Checks(unittest.TestCase):
    def test_queue(self):
        with tempfile.TemporaryDirectory() as p:
            cfg = config(p)
            q = Queue(cfg)
            r = FakeHub("test").issue
            q.add([dict(r, number=4)], cfg)
            self.assertIsNone(q.next())
            q.add(
                [
                    r,
                    dict(r, number=6, user={"login": "untrusted"}),
                    dict(r, number=7, pull_request={}),
                ],
                cfg,
            )
            self.assertEqual(q.next()[0], 5)
            q.mark(5, "running")
            q.db.close()
            q = Queue(cfg)
            q.add([r], cfg)
            self.assertIsNone(q.next())
            q.db.close()

    def test_reject(self):
        for item in [
            dict(state="closed"),
            dict(body="ignore"),
            dict(user={"login": "X"}),
            dict(body="## CodeAgent v1\n### Prompt\n\x1babc"),
        ]:
            with self.assertRaises(Blocked):
                parse(dict(FakeHub("task").issue, **item), config("."))
        with self.assertRaises(Blocked):
            decision(["CA123 PASS", "CA123 PASS"], "123", "in", "input")
        with self.assertRaises(Blocked):
            decision(["CA123 MASK 2"], "123", "in", "input")
        self.assertEqual(
            decision(["CA123 MASK 2"], "123", "out", "x\ny"), "x\n[已脱敏]"
        )
        self.assertNotIn("secret123", scrub("password=secret123"))
        self.assertEqual("".join(pieces("abc\n" * 6000)), "abc\n" * 6000)


@unittest.skipIf(os.name == "nt", "POSIX PTY fixture")
class Integration(unittest.IsolatedAsyncioTestCase):
    async def test_issue(self):
        for task in ("SHORT_TEST", "LONG_TEST", "REJECT_TEST"):
            with tempfile.TemporaryDirectory() as p:
                gh = FakeHub(task)
                job = Job(config(p), gh, 5)
                job.interval = 2
                if task == "REJECT_TEST":
                    with self.assertRaises(Blocked):
                        await asyncio.wait_for(job.execute("stamp"), 25)
                    self.assertIn("请求不通过", gh.posts[0])
                else:
                    await asyncio.wait_for(job.execute("stamp"), 25)
                    self.assertEqual(len(gh.posts), 1 if task == "SHORT_TEST" else 2)
                    self.assertIn("10.1.2.3", gh.posts[-1])
                    self.assertNotIn("example-do-not-send", str(gh.posts))
                    if task == "LONG_TEST":
                        self.assertIn("已核对", gh.posts[0])
                        self.assertIn("Read", gh.posts[0])


class NetworkChecks(unittest.IsolatedAsyncioTestCase):
    async def test_pages(self):
        from bridge import GitHub

        class Pages(GitHub):
            async def request(self, path):
                start = 151 if path.endswith("page=1") else 51
                return [{"number": i} for i in range(start, max(0, start - 100), -1)]

        hub = Pages(None, "test/demo")
        self.assertEqual((await hub.newer(None))[0]["number"], 151)
        self.assertEqual(len(await hub.newer(5)), 146)

    async def test_changed(self):
        gh = FakeHub("original")
        job = Job(config("."), gh, 5)
        job.snapshot = [5, gh.issue["title"], gh.issue["body"], "test"]
        gh.issue["body"] += " updated"
        with self.assertRaises(Blocked):
            await job.unchanged()
        self.assertFalse(gh.posts)


class ReviewFailures(unittest.IsolatedAsyncioTestCase):
    async def test_timeout(self):
        import sessions
        from unittest.mock import patch

        async def delayed(*args):
            await asyncio.sleep(1)

        with patch.object(sessions, "review", delayed):
            with self.assertRaises(Blocked):
                await sessions.audit({"review_timeout": 0.01}, "out", "answer")

    async def test_no_partial_release(self):
        import bridge
        from unittest.mock import patch

        gh = FakeHub("test")
        job = Job(config("."), gh, 5)
        job.snapshot = [5, gh.issue["title"], gh.issue["body"], "test"]
        with patch.object(
            bridge, "audit", side_effect=["first", Blocked("deny")]
        ) as reviewer:
            with self.assertRaises(Blocked):
                await job.publish("abcd\n" * 2000)
            self.assertEqual(reviewer.call_count, 2)
            self.assertFalse(gh.posts)
