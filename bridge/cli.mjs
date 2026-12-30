import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const BASE_URL = 'http://127.0.0.1:37199';
const LAUNCH_WAIT_MS = 12000;
const POLL_INTERVAL_MS = 500;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchStatus() {
  const r = await fetch(`${BASE_URL}/api/status`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return await r.json();
}

function isChromeRunning() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq chrome.exe', '/NH'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return out.toLowerCase().includes('chrome.exe');
    }
    const target = process.platform === 'darwin' ? 'Google Chrome' : 'chrome';
    execFileSync('pgrep', ['-x', target], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function launchChrome() {
  if (process.platform === 'win32') {
    const candidates = [
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ].filter(Boolean);
    const exe = candidates.find((p) => fs.existsSync(p));
    if (!exe) return false;
    spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
    return true;
  }
  if (process.platform === 'darwin') {
    spawn('open', ['-a', 'Google Chrome'], { detached: true, stdio: 'ignore' }).unref();
    return true;
  }
  for (const bin of ['google-chrome', 'google-chrome-stable']) {
    try {
      const resolved = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (resolved) {
        spawn(resolved, [], { detached: true, stdio: 'ignore' }).unref();
        return true;
      }
    } catch {}
  }
  return false;
}

async function ensureBridgeReady(allowLaunch) {
  try {
    const st = await fetchStatus();
    if (st.connected) return st;
  } catch {}

  if (!allowLaunch) {
    throw new Error(
      `Bridge host unreachable at ${BASE_URL}. Chrome may not be running, or the extension/native host is not enabled.`
    );
  }

  const running = isChromeRunning();
  if (!running) {
    const launched = launchChrome();
    if (!launched) {
      throw new Error(
        'Google Chrome is not running and could not be auto-launched. Start Chrome normally (without --remote-debugging-port) and retry.'
      );
    }
    process.stderr.write('[chrome-cdp-bridge] Chrome was not running; launched Google Chrome and waiting for bridge...\n');
  }

  const deadline = Date.now() + (running ? 2500 : LAUNCH_WAIT_MS);
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    try {
      const st = await fetchStatus();
      if (st.connected) return st;
    } catch {}
  }

  if (running) {
    throw new Error(
      `Chrome is running, but the bridge host at ${BASE_URL} did not respond. Run "node install-host.mjs" and verify "Local Chrome CDP Bridge" is enabled in chrome://extensions/ (click its toolbar icon or reload it).`
    );
  }
  throw new Error(
    `Launched Google Chrome, but the bridge did not connect within ${LAUNCH_WAIT_MS / 1000}s. Wait a few seconds and retry "node cli.mjs status" before trying other tools.`
  );
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const noLaunch = rawArgs.includes('--no-launch');
  const args = rawArgs.filter((a) => a !== '--no-launch');
  const [cmd, ...rest] = args;

  if (!cmd || cmd === 'status') {
    const st = await ensureBridgeReady(!noLaunch);
    console.log(JSON.stringify(st, null, 2));
    return;
  }

  let action;
  let params = {};
  if (cmd === 'tabs') {
    action = 'list_tabs';
  } else if (cmd === 'open') {
    action = 'open_tab';
    params = { url: rest[0], active: rest.includes('--active') };
  } else if (cmd === 'navigate') {
    action = 'navigate';
    params = { tabId: Number(rest[0]), url: rest[1] };
  } else if (cmd === 'close') {
    action = 'close_tab';
    params = { tabId: Number(rest[0]) };
  } else if (cmd === 'snapshot') {
    action = 'snapshot';
    params = { tabId: Number(rest[0]) };
  } else if (cmd === 'eval') {
    action = 'eval';
    params = { tabId: Number(rest[0]), expression: rest.slice(1).join(' ') };
  } else if (cmd === 'cdp') {
    action = 'cdp';
    params = { tabId: Number(rest[0]), method: rest[1], cdpParams: rest[2] ? JSON.parse(rest[2]) : {} };
  } else {
    console.error(
      'Usage: node cli.mjs <status|tabs|open <url> [--active]|navigate <tabId> <url>|snapshot <tabId>|eval <tabId> <js>|cdp <tabId> <method> [json]|close <tabId>> [--no-launch]'
    );
    process.exit(1);
  }

  await ensureBridgeReady(!noLaunch);

  const r = await fetch(`${BASE_URL}/api/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, params }),
  });
  const data = await r.json();
  console.log(JSON.stringify(data, null, 2));
  if (!data.ok) process.exit(1);
}

main().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});
