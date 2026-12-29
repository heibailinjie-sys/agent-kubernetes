"""Local single-session PTY host. Run from the intended project directory."""

import hashlib, hmac
import argparse, asyncio, base64, json, os, secrets, shutil
import re, signal, struct, sys, time, threading

WINDOWS = os.name == "nt"
if WINDOWS:
    try:
        from winpty import PtyProcess
    except ImportError as exc:
        raise SystemExit(
            f"无法加载 pywinpty ({exc})。请用当前 Python 执行 python -m pip install -r requirements.txt"
        )
else:
    import fcntl, pty, termios
from pathlib import Path
from aiohttp import web
from monitor import Monitor

root = Path(__file__).resolve().parent
args = argparse.ArgumentParser()
args.add_argument("--agent-path", help="CodeAgent 可执行文件或 .cmd 的路径")
args.add_argument("--real", action="store_true")
args.add_argument("--skip-permissions", action="store_true")
args.add_argument("--port", type=int, default=8765)
args.add_argument("--managed", choices=["worker", "review"])
opt = args.parse_args()
if opt.managed and (not opt.real or opt.skip_permissions):
    args.error("托管模式使用真实进程且不跳过权限确认")
if not 1 <= opt.port <= 65535:
    args.error("端口范围 1–65535")
cmd = [sys.executable, "-u", str(root / "mock.py")]
if opt.real:
    executable = shutil.which(opt.agent_path or "codeagent")
    if opt.agent_path and Path(opt.agent_path).is_file():
        executable = str(Path(opt.agent_path).resolve())
    if not executable:
        args.error(
            "找不到 codeagent，请运行 where.exe codeagent 并使用 --agent-path 指定完整路径"
        )
    cmd = [executable] + ["--dangerously-skip-permissions"] * opt.skip_permissions
    if Path(executable).suffix.lower() == ".ps1":
        shell = shutil.which("pwsh")
        if not shell:
            args.error("执行 .ps1 需要 pwsh，或改用 --agent-path 指向 .cmd 或 .exe")
        cmd = [shell, "-NoLogo", "-NoProfile", "-File", *cmd]
    elif WINDOWS:
        ext = Path(executable).suffix.lower()
        if ext in (".cmd", ".bat"):
            # Resolve only the startup wrapper through cmd. Prompts go to the PTY.
            cmd = [
                os.environ.get("COMSPEC", "cmd.exe"),
                "/d",
                "/v:off",
                "/c",
                "call",
                *cmd,
            ]
        elif ext not in (".exe", ".com"):
            args.error("请通过 --agent-path 指定 .exe 或 .cmd 文件")
elif opt.skip_permissions:
    args.error("--skip-permissions 需要 --real")

host = f"127.0.0.1:{opt.port}"
token = secrets.token_urlsafe(32)
clients = {}
history = bytearray()
events = []
alive = True
manual = opt.real and not opt.managed
lock = asyncio.Lock()
size = (142, 42)
tools_seen = set()

monitor = Monitor(size)


def state():
    info = monitor.info.copy() if opt.real else dict(phase="mock", label="模拟进程")
    if not alive:
        info = dict(phase="exited", label="已退出")
    return dict(
        role=opt.managed,
        tools=sorted(tools_seen),
        agent=info,
        transitions=monitor.recent,
        pending=monitor.pending,
        can_prompt=alive and not manual and (not opt.real or monitor.can_send()),
        manual=manual,
        alive=alive,
        events=events,
        real=opt.real,
        skip=opt.skip_permissions,
        cwd=os.getcwd(),
        size=size,
        pid=pid,
    )


def publish(data):
    for ws, queue in list(clients.items()):
        if queue.full():
            clients.pop(ws)
            asyncio.create_task(ws.close())
        else:
            queue.put_nowait(data)


def update(event=None):
    if event:
        events.insert(0, [time.strftime("%H:%M:%S"), event])
        del events[30:]
    publish(json.dumps(state()))


def resize(cols, rows):
    global size
    size = (max(20, min(400, int(cols))), max(5, min(150, int(rows))))
    monitor.screen.resize(lines=size[1], columns=size[0])
    monitor.dirty = True
    monitor.since = time.monotonic()
    if WINDOWS:
        process.setwinsize(*size[::-1])
        return
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", *size[::-1], 0, 0))


def read_output():
    global alive
    try:
        data = os.read(fd, 32768)
    except BlockingIOError:
        return
    except OSError:
        data = b""
    accept_output(data)


def accept_output(data):
    global alive
    if not data:
        if not WINDOWS:
            asyncio.get_running_loop().remove_reader(fd)
        alive = False
        update("终端已退出")
        return
    if opt.real:
        monitor.feed(data)
    history.extend(data)
    del history[:-2097152]
    publish(data)


def windows_reader(loop):
    try:
        while True:
            chunk = process.read(32768)
            if chunk:
                loop.call_soon_threadsafe(accept_output, chunk.encode("utf-8"))
    except (EOFError, OSError, UnicodeError):
        pass
    finally:
        if not loop.is_closed():
            loop.call_soon_threadsafe(accept_output, b"")


async def write(data):
    if WINDOWS:
        await asyncio.to_thread(process.write, data.decode("utf-8"))
        return
    pending = memoryview(data)
    deadline = time.monotonic() + 2
    while pending:
        try:
            n = os.write(fd, pending)
            if not n:
                raise OSError("终端写入未完成")
            pending = pending[n:]
        except BlockingIOError:
            if time.monotonic() > deadline:
                raise ValueError("终端繁忙，可能仅写入部分内容，请核对")
            await asyncio.sleep(0.01)


async def action(msg, api=False):
    global manual
    async with lock:
        if not alive:
            raise ValueError("终端已退出")
        op = msg["op"]
        if opt.managed == "review" and not api and op != "resize":
            raise ValueError("审查会话只读")
        if op == "mode" and not api:
            if type(msg["manual"]) is not bool:
                raise ValueError("控制权参数无效")
            manual = msg["manual"]
            if manual:
                monitor.pending = False
            monitor.since = time.monotonic()
            update("人工接管" if manual else "允许程序输入")
        elif op == "resize" and not api:
            resize(msg["cols"], msg["rows"])
            update()
        elif op == "key" and manual and not api:
            if not isinstance(msg["text"], str) or len(msg["text"].encode()) > 16384:
                raise ValueError("按键数据无效或过长")
            await write(msg["text"].encode())
        elif op == "escape" and manual and not api:
            await write(bytes([27]))
            update("已发送 Esc")
        elif op == "interrupt" and manual and not api:
            await write(b"\x03")
            update("已发送 Ctrl+C")
        elif op == "prompt" and manual != api:
            s = msg["text"]
            if (
                not s.strip()
                or len(s.encode()) > (48000 if api and opt.managed else 3000)
                or any(ord(c) < 32 or 127 <= ord(c) <= 159 for c in s)
            ):
                raise ValueError("仅支持单行文本，最多 3000 字节")
            if api and opt.real:
                monitor.sample()
                if not monitor.can_send():
                    raise ValueError("终端未就绪或上次提交尚未确认，请检查界面")
                monitor.pending = True
            if api and opt.managed:
                await write(b"\x1b[200~" + s.encode() + b"\x1b[201~")
            else:
                await write(s.encode())
            await asyncio.sleep(0.12)
            await write(b"\r")
            update("程序发送 Prompt" if api else "人工发送 Prompt")
        else:
            raise ValueError("当前控制权不允许此操作")


lease = time.monotonic()


async def identity(request):
    nonce = request.query.get("nonce", "")
    if not opt.managed or not re.fullmatch("[a-f0-9]{40}", nonce):
        raise web.HTTPForbidden()
    return web.Response(
        text=hmac.new(token.encode(), nonce.encode(), hashlib.sha256).hexdigest()
    )


async def api(request):
    global lease
    if (
        request.host != host
        or "Origin" in request.headers
        or request.headers.get("Authorization") != "Bearer " + token
    ):
        raise web.HTTPForbidden()
    lease = time.monotonic()
    if request.method == "GET":
        if opt.managed:
            monitor.sample()
            return web.json_response(
                {
                    **state(),
                    "screen": monitor.screen.display if opt.managed == "review" else [],
                }
            )
        return web.json_response(
            {**state(), "tail_b64": base64.b64encode(history[-32768:]).decode()}
        )
    try:
        await action(dict(op="prompt", text=(await request.json())["text"]), True)
    except (KeyError, TypeError, ValueError, OSError, AttributeError) as e:
        return web.json_response({"error": str(e)}, status=409)
    return web.json_response({"written": True})


async def pump(ws, q):
    while True:
        data = await q.get()
        if isinstance(data, bytes):
            await ws.send_bytes(data)
        else:
            await ws.send_str(data)


async def socket(request):
    if request.host != host or request.headers.get("Origin") != "http://" + host:
        raise web.HTTPForbidden()
    ws = web.WebSocketResponse(heartbeat=20, max_msg_size=65536)
    await ws.prepare(request)
    try:
        auth = await ws.receive_str(timeout=8)
    except (asyncio.TimeoutError, TypeError, ValueError, ConnectionError):
        auth = None
    if auth != token:
        await ws.close(code=1008)
        return ws
    q = clients[ws] = asyncio.Queue(256)
    q.put_nowait(json.dumps(state()))
    q.put_nowait(bytes(history))
    task = asyncio.create_task(pump(ws, q))
    try:
        async for m in ws:
            try:
                await action(m.json())
            except (KeyError, TypeError, ValueError, AttributeError, OSError) as e:
                await ws.send_json({"error": str(e)})
    finally:
        clients.pop(ws, None)
        task.cancel()
    return ws


async def session(app):
    global pid, fd, process
    if WINDOWS:
        process = PtyProcess.spawn(
            cmd,
            cwd=os.getcwd(),
            dimensions=size[::-1],
            env=dict(os.environ, TERM="xterm-256color", PYTHONUTF8="1"),
        )
        pid = process.pid
        threading.Thread(
            target=windows_reader, args=(asyncio.get_running_loop(),), daemon=True
        ).start()
        update("启动 CodeAgent" if opt.real else "启动模拟进程")
        print(f"http://{host}/#{token}", flush=True)
        try:
            yield
        finally:
            await asyncio.to_thread(process.close, force=True)
        return
    pid, fd = pty.fork()
    if pid == 0:
        os.environ.update(TERM="xterm-256color", PYTHONUTF8="1")
        os.execv(cmd[0], cmd)
    os.set_blocking(fd, False)
    resize(*size)
    loop = asyncio.get_running_loop()
    loop.add_reader(fd, read_output)
    update("启动 CodeAgent" if opt.real else "启动模拟进程")
    print(f"http://{host}/#{token}", flush=True)
    try:
        yield
    finally:
        loop.remove_reader(fd)
        os.close(fd)
        for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGKILL):
            if os.waitpid(pid, os.WNOHANG)[0]:
                break
            try:
                os.killpg(pid, sig)
            except ProcessLookupError:
                break
            await asyncio.sleep(0.15)


async def observe(app):
    async def watch():
        last = None
        while True:
            await asyncio.sleep(0.2)
            if opt.managed and time.monotonic() - lease > 180:
                asyncio.get_running_loop().call_soon(halt)
                return
            if not alive:
                if not opt.managed:
                    return
                continue
            monitor.sample()
            if opt.managed == "worker" and monitor.info["phase"] == "running":
                for row in monitor.screen.display:
                    m = re.match(
                        r"^\s*[▸✦✧→●\s]+(Bash|Read|Glob|Grep|Write|Edit|Search|Fetch|Task|PowerShell)\b",
                        row,
                    )
                    if m:
                        tools_seen.add(m[1])
            current = (monitor.info, monitor.can_send(), monitor.pending)
            if current != last:
                update()
                last = current

    task = asyncio.create_task(watch())
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def stop(request):
    if (
        not opt.managed
        or "Origin" in request.headers
        or request.host != host
        or request.headers.get("Authorization") != "Bearer " + token
    ):
        raise web.HTTPForbidden()
    asyncio.get_running_loop().call_later(0.1, halt)
    return web.json_response({"closed": True})


def halt():
    raise web.GracefulExit()


async def page(request):
    return web.FileResponse(
        root / "index.html",
        headers={
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "no-store",
            "X-Frame-Options": "DENY",
            "X-Content-Type-Options": "nosniff",
        },
    )


async def shutdown(app):
    for ws in list(clients):
        await ws.close(code=4001, message=b"session ended")


app = web.Application(client_max_size=65536)
app.cleanup_ctx.append(session)
if opt.real:
    app.cleanup_ctx.append(observe)
app.on_shutdown.append(shutdown)
app.router.add_get("/", page)
app.router.add_static("/static/", root / "static")
app.router.add_get("/ws", socket)
app.router.add_post("/prompt", api)
app.router.add_post("/stop", stop)
app.router.add_get("/state", api)
app.router.add_get("/identity", identity)
web.run_app(app, host="127.0.0.1", port=opt.port, access_log=None, print=None)
