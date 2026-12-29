# Agent Kubernetes

Windows x64 桌面应用，用于管理 CodeAgent 交互终端和 GitHub Issue 任务。应用使用 TypeScript、Electron、node-pty、xterm.js 和 Node 内置 SQLite。运行便携版无需 Python、Node.js、PowerShell 启动脚本或额外的浏览器。仍需安装并登录 CodeAgent。

## 首次使用

1. 在支持 ConPTY 的 Windows 10/11 x64 电脑上双击 Agent-Kubernetes-1.0.0-x64.exe。首次启动需要解压到临时目录。当前版本未签名，企业设备请遵循本地软件策略。
2. 打开「设置」。手动会话只需指定工作目录。CodeAgent 不在 PATH 中时，浏览选择 .exe 或 .cmd，也支持 .bat 和合规的 .ps1 入口。仅 .ps1 入口需要 pwsh。审查入口留空时使用相同的 CodeAgent，新建独立进程。
3. 点击「保存设置」后可用「新建会话」启动多个手动终端。启动的 Agent 会显示在主窗口，正在运行的会话置顶。点击任意一行打开独立窗口。关闭子窗口保留进程，手动会话可单独结束。只管理由本应用启动和恢复的终端。
4. 如需从 GitHub 接单，在设置中填入派单仓库 owner/repo、方括号标记、允许派单的 GitHub 用户名、项目授权范围、轮询间隔、审查超时和目标仓库 Issues 读写 Token。可选启动时自动监听、任务开始自动打开终端。Token 使用系统加密存储，不会在设置中回显。
5. 「本地联调」以真实 CodeAgent 测试 README 只读任务、入站和出站审查，回帖仅在本地预览，不调用 GitHub。可能产生模型用量。点击「开始监听」，等待显示已连接和游标后再创建任务。要改配置，先暂停接单，等待当前任务完成。

## 从旧版升级

等待旧版任务结束并停止旧监听器。在「设置 → 导入旧配置」选择原来的 bridge.json，检查项目路径和作者，再输入 Token 并保存。旧 browser 开关现在控制执行窗口是否自动打开。之后无需维护 JSON 文件。

设置、加密凭据和会话连接信息保存在 Electron 用户数据目录下的 workspace.db。Issue 状态继续使用用户主目录 .codeagent-bridge 下按仓库和标记区分的 queue.db。沿用旧游标和排队任务。旧 Python 版已运行中的进程无法转交给桌面版，旧版在途记录标记为 legacy，不会重复下发。请勿并行启动旧监听器。桌面版使用本地 IPC，不再提供旧版 HTTP 控制端口或 send.py。旧源码可在 [迁移前版本](https://github.com/heibailinjie-sys/agent-kubernetes/tree/dd496a34b711949ce2c6ecf65dedfe7d26e250b4) 查看。

## 派单协议

在配置的仓库中新建 Issue，标题包含设置中的标记，例如 `[local-agent] 核对 README`。正文参考 [issue-template.md](issue-template.md)。两个固定标题后的全部文字作为 Prompt。正文 UTF-8 最大 10000 字节。仅新建、开放、白名单作者、标记匹配的普通 Issue 参与派单。首次启动跳过已有任务。编辑、重开和评论不会产生新任务。

每个请求及每条待发评论分别启动只读审查窗口，未通过或超时不放行。审查失败原因见主界面活动记录。独立进程无法代替操作系统隔离，仍需可信工作目录、低权限运行账户与合适的 CodeAgent 工具授权。应用不传跳过权限开关。不要提交 .codeagent-result-* 目录，分享导出记录前请核对敏感内容。

主界面可同时观察多个进程。自动任务按编号串行调度，人工会话可并行。终端支持接管、交还、Esc、Ctrl+C、单行指令和文本导出。人工接管会暂停新的进度报告和完成检测，已在途的请求可能完成。审查窗口仅可观察。终端状态来自屏幕识别，模型版本或布局变化可能影响准确性。

每满一分钟可汇报公开进度和已观测工具类型。最终答案来自执行会话写入的 final.md。超过 8500 字节时按行分段，单行过长、文件异常或未写入时停止发布。确认完整回帖后关闭 Issue 并结束会话。明确拒绝且成功回帖时标记为 not_planned。监听时发现 Issue 已关闭会终止对应任务，不保证终止独立的远程服务。

退出主程序会停止监听。桌面版工作进程和手动终端在没有心跳时最多保留 180 秒。重启时尝试恢复存活终端，已确认的结果可核对评论并补发缺失段落。进程已丢失且无完成检查点时停止，避免重复执行。网络错误会影响取消和回帖时间，远端写入不提供跨请求的严格事务保证。

## 开发和构建

使用 Node.js 24 和 npm。Windows x64 构建产物位于 release 目录。依赖包含 Windows x64 的原生终端模块，构建脚本不会另行编译 Windows 原生绑定。

```sh
npm ci
npm test
npm start
npm run win
```

- desktop/main.ts 管理窗口、持久化设置、受限 IPC 及会话注册。
- desktop/host.ts 和 agents.ts 在独立进程中托管 PTY，通过本机命名管道连接桌面端。
- desktop/bridge.ts 和 core.ts 管理派单、审查、回帖和重启恢复。
- desktop/ui.ts、app.html、style.css 实现主窗口、设置和终端。
- desktop/tests.ts 包含离线测试。真实 PTY 的两项 Linux 测试使用本地桩程序，Windows 上使用应用内联调验证实际 CodeAgent。
