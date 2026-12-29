#!/usr/bin/env python3
"""Offline TUI fixture. Never connects to GitHub or executes the prompt."""

import json, os, re, time
from pathlib import Path

if os.name != "nt":
    import tty

    tty.setraw(0)


def draw(msg):
    print(
        "\x1b[2J\x1b[H"
        + msg
        + "\r\n│ > Anything I can assist you with? (Ctrl+J 换行)\r\n│ Bypass (Cycle shift+tab) | Fixture | Agent: Standard",
        end="",
        flush=True,
    )


draw("Ready")
buf = bytearray()
while not buf.endswith(b"\x1b[201~\r"):
    buf.extend(os.read(0, 1))
s = buf[6:-7].decode()
print("\x1b[2J\x1b[H⠋ Running…\r\n→ Read demo.py", end="", flush=True)
if s.startswith("你是只读"):
    nonce = re.search("编号 ([a-f0-9]+)", s)[1]
    result = "CA" + nonce + " " + ("DENY SCOPE" if "REJECT_TEST" in s else "PASS")
    time.sleep(0.4)
else:
    directory = Path(json.loads(s.split("输出目录 ")[1].split("。任务 JSON")[0]))
    (directory / "progress.txt").write_text(
        "已核对配置文件\n正在检查测试结果\n", encoding="utf-8"
    )
    time.sleep(3 if "LONG_TEST" in s else 0.6)
    (directory / "final.md").write_text(
        "测试完成。\npassword=example-do-not-send\n路径 /lab/data 和 10.1.2.3",
        encoding="utf-8",
    )
    result = "测试完成"
draw(result + "\r\n❖ Worked for 1s · ↑ 3 ↓ 1")
time.sleep(90)
