# chrome-cdp-bridge

**One tiny Chrome extension + Native Messaging CLI shared by every AI coding agent to reuse your signed-in Chrome session.**

[中文文档 (README.zh-CN.md)](./README.zh-CN.md) · [Agent Skill (`SKILL.md`)](./SKILL.md)

---

## Why This Exists

Since **Chrome 136**, `--remote-debugging-port` is blocked on your default user profile. Meanwhile, every AI coding harness (Antigravity, Claude Code, Codex, Gemini CLI, Cursor, etc.) either spawns a logged-out headless browser or wants you to install its own dedicated extension or heavy MCP server.

**`chrome-cdp-bridge`** takes the opposite approach:

- **One extension for all agents**: Any shell-capable agent shares one signed-in Chrome profile concurrently via a plain CLI (`node bridge/cli.mjs ...`).
- **Zero dependencies, zero build step**: Lightweight pure ES modules using only Node.js 18+ built-ins and Chrome MV3 (`chrome.debugger` CDP 1.3). No `npm install`, no `node_modules`.
- **Zero background daemon**: Chrome launches and stops the local bridge automatically via **Chrome Native Messaging**—no leftover daemons and no `ERR_CONNECTION_REFUSED` extension errors.
- **Auto-launch foolproofing**: If Chrome isn't open when an agent runs a command, `cli.mjs` launches your normal Chrome automatically and waits for the extension to connect.
- **Deterministic Extension ID**: `extension/manifest.json` pins an RSA public key (`afmdngompgmdippjnedpcceanpdkcjjd`), so cross-machine setup works without copying extension IDs by hand.

```mermaid
flowchart LR
  A1["Agent Harness A<br/>(Antigravity / Codex)"] --> CLI["bridge/cli.mjs<br/>(auto-launches Chrome if closed)"]
  A2["Agent Harness B<br/>(Claude Code / Gemini CLI)"] --> CLI
  CLI -- "HTTP 127.0.0.1:37199" --> Host["bridge/native-host.mjs<br/>(auto-managed by Chrome)"]
  Host <-- "Native Messaging stdio<br/>(4-byte length-prefixed JSON)" --> Ext["Chrome MV3 Extension<br/>chrome.debugger (CDP 1.3)"]
  Ext --> Tabs["Your Signed-In Chrome Tabs"]
```

---

## Install With Any AI Agent (Just Paste This Repo URL)

If you are giving this repository to an AI agent (Antigravity, Claude Code, Codex, Gemini CLI, etc.), tell it:
> *"Install `https://github.com/avalon6/chrome-cdp-bridge` as my chrome-cdp-bridge skill."*

### Instructions for AI Agents

Execute the following steps directly (requires **Node.js 18+** and **Google Chrome 116+**):

1. **Clone into the shared global skills directory (strongly recommended)** — install globally under `%USERPROFILE%\.agents\skills` (Windows) / `~/.agents/skills` (macOS/Linux) rather than inside a single workspace, so **every project and every AI harness shares the exact same skill and unpacked Chrome extension** (the repository root *is* the skill directory):
   - **Windows (PowerShell)**:
     ```powershell
     $SKILL_DIR = "$env:USERPROFILE\.agents\skills\chrome-cdp-bridge"
     git clone https://github.com/avalon6/chrome-cdp-bridge.git $SKILL_DIR
     ```
   - **macOS / Linux**:
     ```bash
     SKILL_DIR="$HOME/.agents/skills/chrome-cdp-bridge"
     git clone https://github.com/avalon6/chrome-cdp-bridge.git "$SKILL_DIR"
     ```
   *(Only use `~/.gemini/config/skills/` if a specific harness does not discover `~/.agents/skills/`.)*

2. **Register the Chrome Native Messaging Host** (current-user only, no admin/sudo required):
   ```bash
   node "$SKILL_DIR/bridge/install-host.mjs"
   ```
   The script prints a JSON summary containing the exact `extensionDir` path.
   - Windows: generates `bridge/native-host.cmd` + `bridge/com.antigravity.chrome_cdp_bridge.json` and writes `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.antigravity.chrome_cdp_bridge`.
   - macOS: generates `bridge/native-host.sh` and writes `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.antigravity.chrome_cdp_bridge.json`.
   - Linux: generates `bridge/native-host.sh` and writes `~/.config/google-chrome/NativeMessagingHosts/com.antigravity.chrome_cdp_bridge.json`.

3. **PAUSE here — send the exact `extensionDir` path to the user and wait for confirmation** (Chrome blocks silent programmatic extension installs; **do NOT run Step 4 until the user confirms they loaded the extension**):
   - Give the user the exact `extensionDir` absolute path printed in Step 2 (e.g. `%USERPROFILE%\.agents\skills\chrome-cdp-bridge\extension`).
   - Ask the user to do this once in normal Google Chrome:
     1. Open `chrome://extensions/`.
     2. Enable **Developer mode** (top right).
     3. Click **Load unpacked** and select that exact `extensionDir` folder.
     4. Confirm **Local Chrome CDP Bridge** appears enabled with ID `afmdngompgmdippjnedpcceanpdkcjjd` and zero errors, then reply to continue.

4. **After the user confirms, verify end-to-end connectivity**:
   ```bash
   node "$SKILL_DIR/bridge/cli.mjs" status
   node "$SKILL_DIR/bridge/cli.mjs" tabs
   ```
   Expected output from `status`: `"connected": true` and `"transport": "nativeMessaging"`.

---

## CLI Usage

```bash
CLI="$HOME/.agents/skills/chrome-cdp-bridge/bridge/cli.mjs"

# Check status (auto-launches Chrome if it isn't running; pass --no-launch to disable)
node "$CLI" status

# List all open tabs (returns tabId, title, url)
node "$CLI" tabs

# Open a tab and wait for load complete (--active focuses it)
node "$CLI" open "https://example.com" --active

# Navigate an existing tab
node "$CLI" navigate <tabId> "https://example.com"

# Grab page title, URL, and up to 20k chars of innerText
node "$CLI" snapshot <tabId>

# Evaluate JavaScript in the page context
node "$CLI" eval <tabId> 'document.title'

# Send any raw CDP 1.3 command (screenshots, input, DOM, AXTree, etc.)
node "$CLI" cdp <tabId> Page.captureScreenshot '{"format":"png"}'

# Close a tab
node "$CLI" close <tabId>
```

---

## Notes & Architecture Details

- **Multiple harnesses at once**: Multiple local agents/processes can call `cli.mjs` concurrently. Requests are multiplexed by incremental ID over the single Native Messaging pipe, and `chrome.debugger.attach` calls per tab are deduplicated.
- **Headed vs. Headless Chrome**: The extension itself has no GUI assumptions—whether Chrome runs headed or `--headless=new` is controlled entirely by Chrome. In practice, reusing your daily signed-in profile (and manually stepping in for 2FA/CAPTCHAs) works best with normal headed Chrome.
- **Public `"key"` in `manifest.json`**: Only the RSA *public* key is committed (the private key was discarded at generation time). This is Chrome's standard mechanism to keep an unpacked extension's ID identical across machines.
- **Do not move the folder after installing**: Chrome and the Native Messaging manifest store the absolute path. If you move it, re-run `node bridge/install-host.mjs` and reload the extension path in `chrome://extensions/`.
- **Uninstall**:
  ```bash
  node "$SKILL_DIR/bridge/install-host.mjs" --uninstall
  ```
  Then remove **Local Chrome CDP Bridge** from `chrome://extensions/`.

---

## Disclaimer

This is a lightweight local developer tool that exposes CDP access to your signed-in Chrome tabs over `127.0.0.1:37199` (cross-origin browser requests carrying an `Origin` header are rejected with HTTP 403, while any local process on your machine can invoke the bridge). Use it on trusted local workstations and assume full responsibility for actions performed by agents through your browser session.

---

## Credits

Created by **avalon6** & **Gemini** (built with Antigravity).

Licensed under the [MIT License](./LICENSE).
