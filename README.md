<p align="center">
  <img src="assets/logo.svg" width="96" height="96" alt="Codex CLI Orchestrator Logo" />
</p>

<h1 align="center">Codex CLI Orchestrator</h1>

<p align="center">
  <strong>Antigravity 全局协作插件：自动调度本地 OpenAI Codex CLI（GPT）协同编码、排查与审查，自带对话内嵌实时工作台与额度监测。</strong><br/>
  <sub>An Antigravity plugin that turns Antigravity into an Orchestrator / Tech Lead dispatching OpenAI Codex CLI (GPT) workers with a live in-chat MCP App monitor &amp; quota gauge.</sub>
</p>

---

## 核心特性 / Features

- **每个新对话自动生效（Always-On Rules）**：内置全局规则 `rules/AGENTS.md`，无需每次重复提醒，Antigravity 自动承担拆解、派发与 Diff 验收，把多文件调研、编码实现、重构、单测、排查和 `codex exec review` 委派给本地 Codex CLI。
- **极致节省主模型 Token**：PowerShell 封装脚本通过 `-o` 仅回传精简最终结论与 `[codex-session] <uuid>`，冗长中间执行日志完全隔离在主模型上下文之外；内嵌面板通过 `app-only` 工具轮询，**不消耗任何大模型 Token**。
- **原会话续跑（`-Resume`）**：返工修正或继续同一子任务时，直接通过 `-Resume <session_id>` 复用 Codex 热上下文与 Prompt Cache，更快更省额度。
- **对话内嵌 & 侧边栏实时工作台（MCP App）**：
  - 支持对话内嵌卡片（`show_codex_monitor`）与右侧栏 / 左侧全局栏常驻（`open_codex_pane` / **GPT Monitor**）。
  - 自动跟随 Antigravity 浅色 / 深色主题，多路并行任务标签切换，启动前 12 秒 `700ms` 快轮询。
  - **两步确认急停按钮**：运行中随时可点 `停止` → `确认停止?` 安全终止任务进程树。
- **零成本 GPT 额度监测**：只读解析本地 `~/.codex/sessions/` 最新会话官方写入的 `rate_limits`，以电量条形式展示 **5 小时额度** 与 **7 天周额度**（有色 = 剩余，空白 = 已用）及精确重置倒计时，并在低额度时自动预警。
- **Windows UTF-8 安全封装**：优先使用 PowerShell 7（`pwsh`）并向下兼容 Windows PowerShell 5.1，彻底避免中文提示词管道乱码，自动检测非 Git 目录与沙箱权限切换（`read-only` / `workspace-write` / `review`）。

---

## 目录结构 / Structure

```text
codex-orchestrator/
├── plugin.json                                      # Antigravity 插件清单
├── mcp_config.json                                  # MCP App 服务配置
├── assets/logo.svg                                  # 插件矢量 Logo
├── rules/AGENTS.md                                  # 全局常驻统筹调度规则
├── skills/codex-dispatch/
│   ├── SKILL.md                                     # Codex CLI 调度手册
│   └── scripts/
│       ├── invoke-codex.ps1                         # UTF-8 安全封装 / Resume / 状态上报
│       └── codex-monitor.ps1                        # 可选外置 Windows Terminal 监控窗
└── mcp/
    ├── server.mjs                                   # MCP Server（状态轮询、急停、额度解析）
    ├── ui-src/app.js                                # 内嵌工作台前端逻辑
    ├── build-ui.mjs                                 # 单文件 HTML 打包脚本
    └── dist/app.html                                # 预构建 MCP App 页面
```

---

## 环境要求 / Prerequisites

- **Antigravity**（支持 Plugins & MCP Apps）
- **Windows** + **PowerShell 7 (`pwsh`)**（同时兼容 Windows PowerShell 5.1）
- **Node.js 20+**
- **OpenAI Codex CLI**（已安装且完成 `codex login` 登录）

---

## 安装方式 / Installation

将本仓库克隆到 Antigravity 全局插件目录并安装 MCP 依赖即可：

```powershell
git clone https://github.com/superchen061220/codex-orchestrator.git "$env:USERPROFILE\.gemini\config\plugins\codex-orchestrator"
npm install --prefix "$env:USERPROFILE\.gemini\config\plugins\codex-orchestrator\mcp"
```

如需自行修改工作台前端并重新构建：

```powershell
npm run build --prefix "$env:USERPROFILE\.gemini\config\plugins\codex-orchestrator\mcp"
```

安装完成后重启或刷新 Antigravity，即可在 **Customizations / Plugins** 中看到 **Codex CLI Orchestrator**，并在任意新对话中自动启用；也可从右侧边栏 `+` 菜单或左侧栏随时打开 **GPT Monitor**。

---

## 安全与隐私说明 / Privacy & Security

- 额度监测仅以只读方式读取本机 `~/.codex/sessions/` 中 Codex 自身写入的 `rate_limits` 元数据与 `~/.codex/config.toml` 的默认模型名，**不读取任何认证凭据，不发起任何外部网络请求**。
- `stop_codex_run` 仅允许终止由 `invoke-codex.ps1` 记录在 `%TEMP%\codex-dispatch\runs\` 下且处于 `running` 状态的 worker 进程树。

## License

[MIT](./LICENSE) © 2026 [superchen061220](https://github.com/superchen061220)
