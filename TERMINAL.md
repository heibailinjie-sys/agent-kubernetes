# CodeAgent 终端控制台 · #74

## Windows PowerShell 7 快速启动

在解压后包含 server.py 的目录打开 pwsh。首次安装使用当前 Python 的 pip，可按需使用公司镜像和虚拟环境。

```powershell
python -m pip install -r .\requirements.txt
python .\server.py --real
```

也可以使用脚本自动定位 PowerShell 当前可找到的 CodeAgent 入口。首次加 -Install，后续可省略。默认保留权限确认。

```powershell
pwsh -NoProfile -File .\start.ps1 -Install -Project "D:\work\my-project"
```

若当前目录就是项目，在该目录执行 pwsh -File "D:\tools\agent-kubernetes\start.ps1" 即可。参数 -Mock 启动固定输出演示，-Port 选择端口，-Python 指定解释器，-SkipPermissions 仅在可信项目中显式启用跳过权限确认。工作目录和程序路径允许空格。

若命令仅在个人 PowerShell 配置中定义，先在原 pwsh 执行 Get-Command codeagent -All 检查 Source。用 -AgentPath 指定真实 .exe、.cmd 或 .ps1 文件。脚本策略受限时可直接运行以下命令并将路径替换为实际入口，不需要修改执行策略。

```powershell
python .\server.py --real --agent-path "C:\Tools\codeagent.cmd"
```

服务执行 .ps1 入口时使用 pwsh -NoProfile -File，其他入口直接由 PTY 托管。无法自动继承别名和函数。打开打印的完整链接。pwsh 是启动方式，网页仍是虚拟终端，CodeAgent 可能继续显示推荐 Windows Terminal 的提示。

## #74 界面识别和程序写入

服务端每 200 ms 检查已变化的屏幕。网页关闭后继续工作。右侧显示状态、可读取的模型及统计值，保留最近 40 次状态切换。时间取自本机。仅内存保存，不记录完整对话。屏幕窄时可放大浏览器窗口或缩小页面比例，参考样本为 124 列 × 35 行。

- GET /state 增加 agent、transitions、pending、can_prompt。程序请在 can_prompt 为 true 时发送，收到 409 请检查状态。仍需先点击交还程序。
- 真实模式下，输入框空闲或显示结束并稳定 0.8 秒才开放 API。下发后锁定至观察到运行信号，再等界面恢复。若短任务跳过运行信号，先人工核对，再接管并交还。已中断、未知界面、菜单、草稿和运行中均拒绝自动提交。模拟模式沿用原来的手动测试流程。
- 运行中用「发送 Esc」请求中断，菜单中 Esc 通常返回。人工按 Enter 可能排队。切换控制权不会撤销已下发的命令。
- 基于 #74 的文本特征。屏幕重绘、改变语言或版本、菜单遮挡和未采样到的瞬时状态可能造成误判。done 仅表示屏幕显示结束，无法验证实验成功。建议初次使用时对照终端。python -m unittest 可运行识别器测试。

## 其他启动方式与接口

适用于 Windows 10/11、Linux、WSL 或 macOS，建议 Python 3.10+。使用 WSL 时，codeagent 和 Python 需要在同一个 WSL 环境中。前端依赖已打包，无需访问 CDN。Python 环境需能安装 aiohttp，可使用公司内部镜像。

## 先试模拟进程

在解压目录运行

```bash
python -m venv .venv
# Windows Git Bash
source .venv/Scripts/activate
# Linux / WSL / macOS 使用 source .venv/bin/activate
python -m pip install -r requirements.txt
python server.py
```

打开终端打印的带 # 的完整链接。另开终端，在同一目录运行

```bash
python send.py "检查 NPU 占用，先不要启动服务"
```

按提示粘贴完整链接。点击人工接管，再次调用应返回 409。点击发送 Ctrl+C，手工输入一句话，刷新页面观察 PID 和终端输出。交还程序后再次调用。模拟进程的输出是预设的，所有命令都只展示。

## Windows 排查

在 Git Bash 中用 python -c "import sys; print(sys.executable,sys.platform)" 查看解释器。win32 会自动使用 pywinpty，原生 Windows 不需要 fcntl。建议使用 64 位 CPython 3.11 或 3.12。若 pip 找不到 pywinpty，请确认公司镜像提供对应 Python 版本和架构的 wheel。PowerShell 可使用 .\.venv\Scripts\python.exe 直接执行脚本。

若命令在 Git Bash 中可用但服务找不到它，请运行 type -a codeagent 和 where.exe codeagent。Git Bash 别名不在 Windows PATH 中。若同时存在无扩展名脚本和 .cmd 包装器，请指定实际路径，例如 python server.py --real --agent-path "C:/Tools/codeagent.cmd"。不要把命令参数写入路径。Windows 的 .cmd 和 .bat 经 cmd.exe 启动，显示的 PID 可能属于包装器。Ctrl+C 可能出现终止批处理提示。

## 使用真实 CodeAgent

先在服务所在终端按 Ctrl+C 关闭模拟服务。在虚拟环境激活的窗口中运行以下命令，将项目目录替换成实际路径。

```bash
DEMO_DIR="$PWD"
cd /path/to/project
python "$DEMO_DIR/server.py" --real
```

默认执行 codeagent。若确需沿用跳过权限确认的命令，改为运行

```bash
python "$DEMO_DIR/server.py" --real --skip-permissions
```

这会直接执行 codeagent --dangerously-skip-permissions。请仅在可信、隔离的项目环境使用。默认端口 8765，可加 --port 其他端口。只监听 127.0.0.1。完整地址包含每次启动随机生成的控制密钥，持有者可读取终端并输入指令。不要分享链接、记录密钥、公开转发端口或让不可信程序接入。服务与 Agent 同用户运行，不提供进程隔离。

真实模式初始为人工控制。先处理信任提示、登录和菜单，确认处于空白 Prompt 输入框，再点击交还程序。用 send.py 发送一条无副作用的测试指令。若只填入未提交，请接管后手动按 Enter，核对内部版本按键行为。此 Demo 新建会话，无法接入已单独启动的终端。

## 调度程序

参考 send.py。可由父程序通过 CODEAGENT_URL 环境变量向调用脚本传递完整地址。未传参时 send.py 查询状态。API 仅供本机非浏览器客户端调用，使用 Authorization: Bearer 后接 # 后的令牌。

- POST /prompt 接收 JSON {"text":"单行指令"}，最多 3000 UTF-8 字节，写入后等待 120 ms 再发送回车。人工模式返回 409，拒绝的输入不会排队。成功仅说明写入 PTY。超时请先核对屏幕，勿盲目重试。
- GET /state 返回 pid、alive、manual、events、工作目录、终端尺寸和最近 32 KiB 输出的 Base64 字段 tail_b64。原始输出包含 ANSI 控制序列，可能截断。alive 仅表示终端仍在。
- WebSocket /ws 用于本页面，首帧认证，二进制帧为终端输出，文本帧为状态。浏览器用 xterm.js 5.5.0 与 addon-fit 0.10.0 渲染，许可见 static。

## 边界

单进程单会话，建议只打开一个控制页。所有标签共享人工权限，最后调整窗口的页面决定终端尺寸。接管仅阻止后续 API 写入，已输入的内容仍在。交还前请清空未提交的终端输入。终端直接粘贴可含换行，可能立即执行。Ctrl+C 发送控制字符，可能中断任务或关闭 Agent，无法保证远端服务停止。

关闭网页不会关闭服务。重新打开原链接可回放内存中最近 2 MiB 输出，全屏应用或历史截断时可能需要调整窗口触发重绘。停止服务会关闭 PTY，重启后不恢复历史。状态是对可见界面的推断，不代表业务成功。

## 导出终端文本

点击终端上方的「导出文本」即可下载带 UTF-8 BOM 的 TXT。默认只记录当前可见区域，保留缩进、空行和屏幕折行，并标注光标坐标与反色或背景色区域。上滚后导出的是上滚位置的画面。程序控制和人工控制状态均可导出。

勾选「包含回滚历史」还会附上浏览器普通缓冲区保留的内容，包括使用备用屏幕之前的内容。已覆盖或已清除的文字无法恢复。导出在本地进行，分享前请自行检查账号、公司路径、密钥、业务数据和历史命令。
