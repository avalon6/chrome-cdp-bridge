---
name: chrome-cdp-bridge
description: "Reuse the user's signed-in local Chrome browser session via one shared MV3 extension (Chrome Native Messaging + chrome.debugger CDP 1.3). Use whenever a task needs to open, inspect, or interact with web pages that require the user's existing Chrome login state (e.g., ERP, internal admin portals, SaaS apps) without re-logging in or using --remote-debugging-port."
---

# Chrome CDP Bridge（复用用户本地 Chrome 登录态）

通过用户日常 Chrome 中安装的单个 MV3 扩展（`Local Chrome CDP Bridge`）+ Chrome `nativeMessaging` 本地桥接（`127.0.0.1:37199`），让任意 Agent / Harness 共用同一份浏览器登录态与 Cookie。无需常驻守护进程，也不依赖 `--remote-debugging-port`（规避 Chrome 136+ 对默认用户目录的调试端口限制）。

## 必读执行规则（防呆，切勿跳过）

1. **禁止因首次无响应就放弃本 Skill**：当任务需要访问用户已登录页面时，**严禁**看到连接失败就改用 `curl`、无头 Playwright/Puppeteer 或其它工具绕行——最常见的根因仅仅是**用户还没打开 Chrome**。
2. **CLI 会自动拉起 Chrome**：`bridge/cli.mjs` 在检测不到本地桥接且 Chrome 未运行时，会自动正常启动 Chrome（不加 `--remote-debugging-port`）并等待最多 12 秒直到扩展自动连上，然后直接执行你的命令。
3. **仅在以下顺序失败后再提示用户**：
   - 先运行 `node "$CLI" status`（若 Chrome 未开，CLI 会自动拉起并等待连接）；
   - 如果超时报错（Chrome 冷启动较慢），**先等待 3 秒再重试一次 `node "$CLI" status`**；
   - 如果明确提示 **`Chrome is running, but the bridge host ... did not respond`**，再运行一次 `node "$SKILL_DIR/bridge/install-host.mjs"` 并请用户在 `chrome://extensions/` 确认 `Local Chrome CDP Bridge` 已加载且已开启。

## 定位 Skill 目录（推荐全局安装至 `%USERPROFILE%\.agents\skills\chrome-cdp-bridge` / `~/.agents/skills/chrome-cdp-bridge`）

- **Windows (PowerShell)**:
  ```powershell
  $SKILL_DIR = @(
    "$env:USERPROFILE\.agents\skills\chrome-cdp-bridge",
    "$PWD\.agents\skills\chrome-cdp-bridge",
    "$env:USERPROFILE\.gemini\config\skills\chrome-cdp-bridge"
  ) | Where-Object { Test-Path (Join-Path $_ "bridge\cli.mjs") } | Select-Object -First 1
  $CLI = "$SKILL_DIR\bridge\cli.mjs"
  ```
- **macOS / Linux (bash/zsh)**:
  ```bash
  for d in "$HOME/.agents/skills/chrome-cdp-bridge" "./.agents/skills/chrome-cdp-bridge" "$HOME/.gemini/config/skills/chrome-cdp-bridge"; do
    [ -f "$d/bridge/cli.mjs" ] && SKILL_DIR="$d" && break
  done
  CLI="$SKILL_DIR/bridge/cli.mjs"
  ```

## 标准执行流程

### 1. 确认连通（Chrome 未启动时会自动拉起）

```powershell
node "$CLI" status
```

返回 `"connected": true` 即就绪。若首次提示冷启动超时，等待 3 秒再执行一次 `node "$CLI" status`。

### 2. 常用 CLI 命令

```powershell
# 列出当前所有标签页（获取 tabId）
node "$CLI" tabs

# 打开新标签页并等待加载完成（加 --active 切到前台）
node "$CLI" open "https://example.com" --active

# 已有标签页跳转
node "$CLI" navigate <tabId> "https://example.com"

# 获取页面标题、URL 和正文文本快照（SPA 页面建议先等 1~2 秒）
node "$CLI" snapshot <tabId>

# 在页面上下文执行 JS（PowerShell 下用单引号 '...' 包裹，避免解析 $ 和引号）
node "$CLI" eval <tabId> 'document.title'

# 调用任意 CDP 1.3 指令（如截屏、输入、DOM/AXTree）
node "$CLI" cdp <tabId> Page.captureScreenshot '{"format":"png"}'

# 关闭标签页
node "$CLI" close <tabId>
```

> 附加 `--no-launch` 可禁止自动拉起 Chrome（仅探测状态）。

## 注意事项

- **PowerShell 引号**：传给 `eval` 的 JS 代码务必用单引号 `'...'` 包裹，内部字符串用双引号 `"..."`。
- **SPA 异步渲染**：`open` / `navigate` 返回 `complete` 后，Vue/React 接口数据可能仍在加载，执行 `snapshot` 或 `eval` 前可等待 1~2 秒。
- **勿随意移动目录**：Chrome 与 Native Messaging Host 均记录了绝对路径；若移动目录，重新运行 `node "$SKILL_DIR/bridge/install-host.mjs"` 并在 Chrome 重新加载 `extension/`。
- **敏感操作与人机验证**：遇到 2FA、Passkey、CAPTCHA 或资金/账号高敏确认时，暂停并交由用户在 Chrome 窗口中手动完成，切勿绕过反机器人校验。
