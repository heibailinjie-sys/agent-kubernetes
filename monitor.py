"""Interpret the visible CodeAgent TUI. No model calls or disk logging."""

import re
import time
import pyte

LABELS = dict(
    unknown="待确认",
    idle="等待输入",
    running="运行中",
    menu="模型菜单",
    command="命令候选",
    draft="已有草稿",
    done="已结束",
    interrupted="已中断",
    mock="模拟进程",
    exited="已退出",
)


def classify(lines):
    text = "\n".join(lines)

    def find(pattern):
        m = re.search(pattern, text, re.M)
        return m.group(1).strip() if m else ""

    mode = find(r"Cycle shift\+tab\)\s*\|\s*([^|\n]+)\|\s*Agent:")
    info = dict(
        model=mode,
        context=find(r"Context\s+([\d.kKM]+\s*\([\d.]+%\))"),
        runtime=find(r"Runtime +([\d:]+)"),
        credit=find(r"Credit +([\d.]+)"),
    )
    prompts = [i for i, l in enumerate(lines) if re.match(r"^\s*│\s*>\s", l)]
    i = prompts[-1] if prompts else len(lines)
    entry = lines[i] if prompts else ""
    status = lines[max(0, i - 10) : i] if prompts else lines
    result = ""
    if re.search(r"Navigate ↑↓.*Select enter.*Close esc", text):
        phase = "menu"
    elif (
        "补充指令（Enter 排队" in entry
        or any(re.match(r"^\s*[⠀-⣿]?\s*Running(?:…|\.\.\.)", l) for l in status)
        or find(r"^\s*(Interrupt esc)")
    ):
        phase = "running"
        result = find(r"^\s*[⠀-⣿]?\s*Running… *(\([^\n)]*\))")
    elif not prompts or not any("Agent:" in l for l in lines[i : i + 6]):
        phase = "unknown"
    elif re.match(r"^\s*│\s*>\s*/", entry):
        phase = "command"
    elif not re.match(r"^\s*│\s*>\s*Anything I can assist you with\? \(Ctrl\+J", entry):
        phase = "draft"
    else:
        phase = "idle"
        for l in reversed(lines[:i]):
            if re.match(r"^\s*┃", l):
                break
            m = re.match(
                r"^\s*(❖ Worked for |⊘ Interrupted after )([\d.hms ]+)(?:· *↑ *([\d.kKM]+) *↓ *([\d.kKM]+))?",
                l,
            )
            if m:
                phase = "done" if "Worked" in m[1] else "interrupted"
                result = m[2].strip() + (f"  ↑ {m[3]}  ↓ {m[4]}" if m[3] else "")
                break
    return dict(phase=phase, label=LABELS[phase], detail=result, **info)


class Monitor:
    def __init__(self, size):
        self.screen = pyte.Screen(*size)
        self.stream = pyte.ByteStream(self.screen)
        self.info = classify([])
        self.since = time.monotonic()
        self.pending = False
        self.dirty = False
        self.recent = []
        self.previous = None

    def feed(self, data):
        try:
            self.stream.feed(data)
        except Exception:
            self.screen.reset()
            self.stream = pyte.ByteStream(self.screen)
        self.dirty = True

    def sample(self):
        if not self.dirty:
            return
        self.dirty = False
        lines = self.screen.display
        self.info = classify(lines)
        phase = self.info["phase"]
        if self.previous != phase:
            self.since = time.monotonic()
            self.previous = phase
            if phase == "running":
                self.pending = False
            if phase != "unknown":
                self.recent.insert(
                    0,
                    [
                        time.strftime("%H:%M:%S"),
                        self.info["label"],
                        self.info["detail"],
                    ],
                )
                del self.recent[40:]

    def can_send(self):
        return (
            not self.dirty
            and not self.pending
            and self.info["phase"] in ("idle", "done")
            and time.monotonic() - self.since >= 0.8
        )
