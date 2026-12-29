import unittest
from monitor import Monitor, classify


class StateTests(unittest.TestCase):
    def phase(self, *lines):
        return classify(
            [*lines, "│ Bypass (Cycle shift+tab) | Test | Agent: Standard"]
        )["phase"]

    def test_states(self):
        empty = "│ > Anything I can assist you with? (Ctrl+J 换行)"
        last = "❖ Worked for 31s · ↑ 3 ↓ 1"
        self.assertEqual(self.phase(last, empty), "done")
        self.assertEqual(self.phase(last, "┃ /model", empty), "idle")
        self.assertEqual(
            self.phase(last, "⠼ Running…", "│ > 补充指令（Enter 排队等待发送）..."),
            "running",
        )
        self.assertEqual(self.phase(last, "│ > [Pasted text #1 +4 lines]"), "draft")
        self.assertEqual(self.phase("│ > /model"), "command")
        self.assertEqual(self.phase("Navigate ↑↓ | Select enter | Close esc"), "menu")
        self.assertEqual(self.phase("⊘ Interrupted after 2m 11s", empty), "interrupted")
        self.assertEqual(self.phase(""), "unknown")

    def test_partial_utf8(self):
        mon = Monitor((124, 35))
        for byte in "\x1b[2J⠋ Running…".encode():
            mon.feed(bytes([byte]))
        mon.sample()
        self.assertEqual(mon.info["phase"], "running")
        self.assertFalse(mon.can_send())
