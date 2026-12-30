# chrome-cdp-bridge

**一个极简的 Chrome MV3 扩展 + Native Messaging 命令行桥接工具，让所有 AI Agent 共用你日常 Chrome 的登录态。**

[English README](./README.md) · [Agent Skill (`SKILL.md`)](./SKILL.md)

---

## 为什么做这个工具

从 **Chrome 136** 开始，Chrome 禁止在默认用户目录上使用 `--remote-debugging-port`。而市面上不同 AI 编程工具（Antigravity、Claude Code、Codex、Gemini CLI、Cursor 等）要么只能起无登录态的无头浏览器，要么要求各自安装独立的浏览器插件或沉重的 MCP Server。

**`chrome-cdp-bridge`** 走极简路线：

- **一个插件，所有 Agent 共享**：任何能执行命令行工具的 Agent/Harness 都通过统一的 `node bridge/cli.mjs` 并发复用同一份 Chrome 登录态与 Cookie，无需为每个工具重复装插件。
- **零依赖、零构建**：轻量级纯 ES Module（仅使用 Node.js 18+ 内置模块与 Chrome MV3 `chrome.debugger` CDP 1.3），无需 `npm install`、`node_modules` 或打包步骤。
- **无需常驻守护进程**：通过 **Chrome Native Messaging** 由 Chrome 按需拉起和关闭本地 Host，彻底告别端口未监听导致的扩展控制台红标报错。
- **自动拉起 Chrome 防呆**：当 Chrome 未打开时，`cli.mjs` 会自动正常启动 Chrome 并等待扩展连上，避免小模型误以为工具不可用而放弃。
- **跨机固定扩展 ID**：`extension/manifest.json` 内置固定 RSA 公钥，所有机器加载后扩展 ID 恒为 `afmdngompgmdippjnedpcceanpdkcjjd`，无需手工复制粘贴。

---

## 让任意 AI 直接安装（仅需把本仓库链接发给 AI）

把本仓库地址 `https://github.com/avalon6/chrome-cdp-bridge` 发给任意 AI Agent，并说：
> *“帮我安装这个 chrome-cdp-bridge skill。”*

### 给 AI Agent 的标准安装步骤

环境要求：**Node.js 18+**、**Google Chrome 116+**。

1. **克隆到全局共享 Skill 目录（强烈推荐）**：明确建议全局安装到 `%USERPROFILE%\.agents\skills\chrome-cdp-bridge`（Windows）或 `~/.agents/skills/chrome-cdp-bridge`（macOS / Linux），**不要装在单个项目目录里**——这样所有工作区、所有 AI Harness 共用同一份 Skill 与 Chrome 扩展本体（仓库根目录即 Skill 目录）：
   - **Windows (PowerShell)**：
     ```powershell
     $SKILL_DIR = "$env:USERPROFILE\.agents\skills\chrome-cdp-bridge"
     git clone https://github.com/avalon6/chrome-cdp-bridge.git $SKILL_DIR
     ```
   - **macOS / Linux**：
     ```bash
     SKILL_DIR="$HOME/.agents/skills/chrome-cdp-bridge"
     git clone https://github.com/avalon6/chrome-cdp-bridge.git "$SKILL_DIR"
     ```
   *（仅在特定工具不扫描 `~/.agents/skills/` 时，再改用 `~/.gemini/config/skills/`。）*

2. **注册 Native Messaging Host**（仅写入当前用户配置，无需管理员权限）：
   ```bash
   node "$SKILL_DIR/bridge/install-host.mjs"
   ```
   执行后会输出包含本机 `extensionDir` 绝对路径的 JSON 摘要：
   - **Windows**：生成 `bridge/native-host.cmd`、`bridge/com.antigravity.chrome_cdp_bridge.json`，并写入 `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.antigravity.chrome_cdp_bridge`。
   - **macOS**：生成 `bridge/native-host.sh`，并写入 `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.antigravity.chrome_cdp_bridge.json`。
   - **Linux**：生成 `bridge/native-host.sh`，并写入 `~/.config/google-chrome/NativeMessagingHosts/com.antigravity.chrome_cdp_bridge.json`。

3. **在此暂停——将 `extensionDir` 绝对路径直接发给用户并等待确认**（Chrome 禁止程序静默安装未打包扩展；**在用户确认加载完成之前，不要提前执行第 4 步**）：
   - 将第 2 步输出的 `extensionDir` 绝对路径（例如 `%USERPROFILE%\.agents\skills\chrome-cdp-bridge\extension`）发给用户。
   - 引导用户在日常使用的 Google Chrome 中执行一次：
     1. 打开 `chrome://extensions/`。
     2. 打开右上角 **开发者模式**。
     3. 点击 **加载已解压的扩展程序**，选择上面给出的 `extensionDir` 目录。
     4. 确认出现 **Local Chrome CDP Bridge**（ID：`afmdngompgmdippjnedpcceanpdkcjjd`）、已启用且无报错后，回复确认即可继续。

4. **收到用户确认后，验证连通性**：
   ```bash
   node "$SKILL_DIR/bridge/cli.mjs" status
   node "$SKILL_DIR/bridge/cli.mjs" tabs
   ```
   `status` 返回 `"connected": true` 且 `"transport": "nativeMessaging"` 即安装成功。

---

## 常用命令

```powershell
$CLI = "$env:USERPROFILE\.agents\skills\chrome-cdp-bridge\bridge\cli.mjs"

# 查看状态（若 Chrome 未运行会自动拉起并等待连接；加 --no-launch 可禁用自动拉起）
node "$CLI" status

# 列出所有打开的标签页（获取 tabId）
node "$CLI" tabs

# 打开新标签页并等待加载完成（--active 切到前台）
node "$CLI" open "https://example.com" --active

# 已有标签页跳转
node "$CLI" navigate <tabId> "https://example.com"

# 获取页面标题、URL 与正文文本快照（最多 20000 字符）
node "$CLI" snapshot <tabId>

# 在页面上下文执行 JS（PowerShell 建议单引号包裹）
node "$CLI" eval <tabId> 'document.title'

# 调用任意 CDP 1.3 指令（如截屏、输入、DOM/AXTree）
node "$CLI" cdp <tabId> Page.captureScreenshot '{"format":"png"}'

# 关闭标签页
node "$CLI" close <tabId>
```

---

## 使用说明与常见问题

- **多 Harness 并发**：多个 Agent 进程同时调用 `cli.mjs` 时，本地 Host 按自增请求 `id` 复用同一条 Native Messaging 通道，扩展端对同一 `tabId` 的 `chrome.debugger.attach` 做了并发去重。
- **有头模式 vs 无头模式**：扩展本身不依赖界面（纯 Service Worker + CDP 1.3），有头或无头取决于 Chrome 启动方式；日常复用已登录 Profile 及手动处理 2FA/人机验证时直接使用正常有头 Chrome 即可。
- **关于 `manifest.json` 中的 `"key"`**：提交的仅为 RSA **公钥**（私钥生成后已丢弃），是 Chrome 官方用于固定未打包扩展 ID 的标准字段。
- **目录移动**：Chrome 与 Native Messaging 清单均记录了绝对路径。若移动目录，请重新运行 `node bridge/install-host.mjs` 并在 `chrome://extensions/` 重新加载。
- **卸载**：
  ```bash
  node "$SKILL_DIR/bridge/install-host.mjs" --uninstall
  ```
  然后在 `chrome://extensions/` 中移除该扩展即可。
- **日志排查**：Host 运行日志位于系统临时目录 `chrome-cdp-bridge-host.log`（Windows 为 `%TEMP%\chrome-cdp-bridge-host.log`）。

---

## 免责声明

本工具为轻量级本地开发辅助工具，在 `127.0.0.1:37199` 提供本地 CDP 桥接（已拦截带 `Origin` 请求头的浏览器跨站请求，但本机其它本地进程仍可访问）。请仅在受信任的个人开发环境中使用，使用本工具及由 Agent 经浏览器执行的一切操作风险由用户自行承担。

---

## 致谢

由 **avalon6** 与 **Gemini** 共同创作（基于 Antigravity 构建）。

采用 [MIT License](./LICENSE) 开源。
