import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOST_NAME = 'com.antigravity.chrome_cdp_bridge';
const HOST_DESC = 'Local Chrome CDP Bridge Native Messaging Host';

const __filename = fileURLToPath(import.meta.url);
const BRIDGE_DIR = path.dirname(__filename);
const SKILL_DIR = path.dirname(BRIDGE_DIR);
const EXT_DIR = path.join(SKILL_DIR, 'extension');
const EXT_MANIFEST_PATH = path.join(EXT_DIR, 'manifest.json');
const NATIVE_HOST_SCRIPT = path.join(BRIDGE_DIR, 'native-host.mjs');

function deriveExtensionIdFromKey(base64Spki) {
  const der = Buffer.from(base64Spki, 'base64');
  const hex = crypto.createHash('sha256').update(der).digest().subarray(0, 16).toString('hex');
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

function getChromeUserDataDirs() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [path.join(localAppData, 'Google', 'Chrome', 'User Data')];
  }
  if (process.platform === 'darwin') {
    return [path.join(home, 'Library', 'Application Support', 'Google', 'Chrome')];
  }
  return [path.join(home, '.config', 'google-chrome')];
}

function discoverInstalledExtensionIds() {
  const ids = new Set();
  const normalizedTarget = path.resolve(EXT_DIR).toLowerCase();

  for (const userDataDir of getChromeUserDataDirs()) {
    if (!fs.existsSync(userDataDir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(userDataDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name !== 'Default' && !ent.name.startsWith('Profile ')) continue;
      for (const prefName of ['Secure Preferences', 'Preferences']) {
        const prefPath = path.join(userDataDir, ent.name, prefName);
        if (!fs.existsSync(prefPath)) continue;
        try {
          const json = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
          const settings = json?.extensions?.settings || {};
          for (const [extId, info] of Object.entries(settings)) {
            if (info?.path && path.resolve(info.path).toLowerCase() === normalizedTarget) {
              ids.add(extId);
            }
          }
        } catch {}
      }
    }
  }
  return [...ids];
}

function getTargetHostPaths() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    return {
      wrapperPath: path.join(BRIDGE_DIR, 'native-host.cmd'),
      manifestPath: path.join(BRIDGE_DIR, `${HOST_NAME}.json`),
      regKey: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
    };
  }
  const hostDir =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts')
      : path.join(home, '.config', 'google-chrome', 'NativeMessagingHosts');
  return {
    wrapperPath: path.join(BRIDGE_DIR, 'native-host.sh'),
    manifestPath: path.join(hostDir, `${HOST_NAME}.json`),
    hostDir,
  };
}

function uninstall() {
  const targets = getTargetHostPaths();
  if (process.platform === 'win32') {
    try {
      execFileSync('reg', ['delete', targets.regKey, '/f'], { stdio: 'pipe' });
      console.log(`Removed registry key: ${targets.regKey}`);
    } catch {
      console.log(`Registry key not present (skipped): ${targets.regKey}`);
    }
  }
  for (const file of [targets.manifestPath, targets.wrapperPath]) {
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      console.log(`Removed file: ${file}`);
    }
  }
  console.log('Uninstall complete.');
}

function parseExtraIds(argv) {
  const extra = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--extension-id' && argv[i + 1]) {
      for (const id of argv[i + 1].split(',')) {
        const trimmed = id.trim();
        if (/^[a-p]{32}$/.test(trimmed)) extra.push(trimmed);
      }
      i += 1;
    }
  }
  return extra;
}

function install(argv) {
  const majorNode = Number(process.versions.node.split('.')[0]);
  if (majorNode < 18) {
    throw new Error(`Node.js 18+ is required, found ${process.versions.node}`);
  }
  if (!fs.existsSync(EXT_MANIFEST_PATH)) {
    throw new Error(`Extension manifest not found: ${EXT_MANIFEST_PATH}`);
  }
  if (!fs.existsSync(NATIVE_HOST_SCRIPT)) {
    throw new Error(`Native host script not found: ${NATIVE_HOST_SCRIPT}`);
  }

  const extManifest = JSON.parse(fs.readFileSync(EXT_MANIFEST_PATH, 'utf8'));
  const allowedIds = new Set();

  if (extManifest.key) {
    allowedIds.add(deriveExtensionIdFromKey(extManifest.key));
  }
  for (const discoveredId of discoverInstalledExtensionIds()) {
    allowedIds.add(discoveredId);
  }
  for (const extraId of parseExtraIds(argv)) {
    allowedIds.add(extraId);
  }

  if (allowedIds.size === 0) {
    throw new Error('Could not determine extension ID. Ensure manifest.json has "key" or pass --extension-id <id>.');
  }

  const targets = getTargetHostPaths();
  const nodeExe = process.execPath;

  if (process.platform === 'win32') {
    const cmdContent = `@echo off\r\n"${nodeExe}" "${NATIVE_HOST_SCRIPT}" %*\r\n`;
    fs.writeFileSync(targets.wrapperPath, cmdContent, 'utf8');
  } else {
    fs.mkdirSync(targets.hostDir, { recursive: true });
    const shContent = `#!/bin/sh\nexec "${nodeExe}" "${NATIVE_HOST_SCRIPT}" "$@"\n`;
    fs.writeFileSync(targets.wrapperPath, shContent, 'utf8');
    fs.chmodSync(targets.wrapperPath, 0o755);
  }

  const hostManifest = {
    name: HOST_NAME,
    description: HOST_DESC,
    path: targets.wrapperPath,
    type: 'stdio',
    allowed_origins: [...allowedIds].map((id) => `chrome-extension://${id}/`),
  };

  fs.writeFileSync(targets.manifestPath, JSON.stringify(hostManifest, null, 2) + '\n', 'utf8');

  if (process.platform === 'win32') {
    execFileSync('reg', ['add', targets.regKey, '/ve', '/t', 'REG_SZ', '/d', targets.manifestPath, '/f'], {
      stdio: 'pipe',
    });
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        hostName: HOST_NAME,
        extensionDir: EXT_DIR,
        nodeExe,
        wrapperPath: targets.wrapperPath,
        manifestPath: targets.manifestPath,
        registryKey: targets.regKey || null,
        allowedOrigins: hostManifest.allowed_origins,
      },
      null,
      2
    )
  );
}

const argv = process.argv.slice(2);
if (argv.includes('--uninstall')) {
  uninstall();
} else {
  install(argv);
}
