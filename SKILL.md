---
name: chrome-cdp-bridge
description: "Reuse the user's signed-in local Chrome browser session via one shared MV3 extension (Chrome Native Messaging + chrome.debugger CDP 1.3). Use whenever a task needs to open, inspect, or interact with web pages that require the user's existing Chrome login state (e.g., ERP, internal admin portals, SaaS apps) without re-logging in or using --remote-debugging-port."
---

# Chrome CDP Bridge

Reuse the user's signed-in local Google Chrome session across any AI agent or harness via one shared MV3 extension (`Local Chrome CDP Bridge`) and Chrome `nativeMessaging` (`127.0.0.1:37199`). No background daemon is required, and it avoids `--remote-debugging-port` (which Chrome 136+ blocks on the default user profile).

## Mandatory Execution Rules (Do Not Skip)

1. **Never abandon this skill on a first connection failure**: When a task needs the user's signed-in Chrome session, **do NOT** fall back to `curl`, headless Playwright/Puppeteer, or scraping if the first call fails. The most common cause is simply that **Chrome is not open yet**.
2. **The CLI auto-launches Chrome**: If `127.0.0.1:37199` is unreachable and Chrome is not running, `bridge/cli.mjs` automatically launches normal Google Chrome (without `--remote-debugging-port`) and waits up to 12 seconds for the extension to connect before running your command.
3. **Only prompt the user after this exact sequence fails**:
   - Run `node "$CLI" status` (auto-launches Chrome if closed).
   - If it reports a cold-start timeout, **wait 3 seconds and retry `node "$CLI" status` once**.
   - Only if it reports **`Chrome is running, but the bridge host ... did not respond`**, run `node "$SKILL_DIR/bridge/install-host.mjs"` (it prints `extensionDir`), ask the user to verify `Local Chrome CDP Bridge` is loaded and enabled in `chrome://extensions/`, and wait for confirmation before retrying.

## Locate the Skill Directory

Global installation under `%USERPROFILE%\.agents\skills\chrome-cdp-bridge` (Windows) or `~/.agents/skills/chrome-cdp-bridge` (macOS/Linux) is strongly recommended so all workspaces and harnesses share one copy.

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

## Standard Workflow

### 1. Ensure Connectivity (Auto-Launches Chrome If Closed)

```bash
node "$CLI" status
```

Ready when `"connected": true` is returned. If the first attempt hits a cold-start timeout, wait 3 seconds and run `node "$CLI" status` once more.

### 2. Common CLI Commands

```bash
# List all open tabs (returns tabId, title, url)
node "$CLI" tabs

# Open a new tab and wait for load complete (--active focuses it)
node "$CLI" open "https://example.com" --active

# Navigate an existing tab
node "$CLI" navigate <tabId> "https://example.com"

# Capture page title, URL, and up to 20,000 chars of body innerText (wait 1-2s for SPAs)
node "$CLI" snapshot <tabId>

# Evaluate JavaScript in the page context (in PowerShell, wrap JS in single quotes '...')
node "$CLI" eval <tabId> 'document.title'

# Send any CDP 1.3 command (e.g., screenshot, input, DOM/AXTree)
node "$CLI" cdp <tabId> Page.captureScreenshot '{"format":"png"}'

# Close a tab
node "$CLI" close <tabId>
```

> Pass `--no-launch` to check or run without auto-launching Chrome.

## Important Notes

- **PowerShell quoting**: Wrap JavaScript passed to `eval` in single quotes `'...'` and use double quotes `"..."` inside to avoid PowerShell variable expansion.
- **SPA rendering**: After `open` or `navigate` reports `complete`, React/Vue data fetches may still be in flight; wait 1-2 seconds before calling `snapshot` or `eval`.
- **Do not move the directory**: Chrome and the Native Messaging manifest store absolute paths. If moved, re-run `node "$SKILL_DIR/bridge/install-host.mjs"` and reload `extension/` in `chrome://extensions/`.
- **Sensitive actions & bot checks**: On 2FA, Passkey, CAPTCHA, or high-risk account/financial confirmations, pause and let the user complete them manually in Chrome. Never bypass anti-bot verification.
