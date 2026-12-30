const NATIVE_HOST_NAME = 'com.antigravity.chrome_cdp_bridge';
const CDP_VERSION = '1.3';
const ALARM_NAME = 'local-cdp-bridge-keepalive';
const MIN_BACKOFF_MS = 2000;
const MAX_BACKOFF_MS = 30000;

let port = null;
let reconnectTimer = null;
let backoffMs = MIN_BACKOFF_MS;
let hostMissing = false;
const attachedTabs = new Set();
const attachingTabs = new Map();
const chunkBuffers = new Map();

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId != null) attachedTabs.delete(source.tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId);
});

async function ensureAttached(tabId) {
  if (attachedTabs.has(tabId)) return;
  if (attachingTabs.has(tabId)) return await attachingTabs.get(tabId);

  const promise = (async () => {
    try {
      await chrome.debugger.attach({ tabId }, CDP_VERSION);
      attachedTabs.add(tabId);
    } catch (err) {
      if (String(err?.message || err).includes('Another debugger is already attached')) {
        attachedTabs.add(tabId);
        return;
      }
      throw err;
    } finally {
      attachingTabs.delete(tabId);
    }
  })();

  attachingTabs.set(tabId, promise);
  return await promise;
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = async () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      try {
        resolve(await chrome.tabs.get(tabId));
      } catch {
        resolve({ id: tabId });
      }
    };
    const onUpdated = (updatedId, changeInfo) => {
      if (updatedId === tabId && changeInfo.status === 'complete') {
        finish();
      }
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.get(tabId).then((tab) => {
      if (tab?.status === 'complete') finish();
    }).catch(() => {});
  });
}

async function handleAction(action, params = {}) {
  switch (action) {
    case 'ping':
      return { ok: true, ts: Date.now() };

    case 'list_tabs': {
      const tabs = await chrome.tabs.query({});
      return tabs.map((t) => ({
        id: t.id,
        windowId: t.windowId,
        active: t.active,
        status: t.status,
        title: t.title,
        url: t.url,
      }));
    }

    case 'open_tab': {
      const { url, active = false, waitMs = 15000 } = params;
      if (!url) throw new Error('url is required');
      const tab = await chrome.tabs.create({ url, active });
      const loaded = await waitForTabComplete(tab.id, waitMs);
      return { id: loaded.id, title: loaded.title, url: loaded.url, status: loaded.status };
    }

    case 'navigate': {
      const { tabId, url, waitMs = 15000 } = params;
      if (tabId == null || !url) throw new Error('tabId and url are required');
      await chrome.tabs.update(tabId, { url });
      const loaded = await waitForTabComplete(tabId, waitMs);
      return { id: loaded.id, title: loaded.title, url: loaded.url, status: loaded.status };
    }

    case 'close_tab': {
      const { tabId } = params;
      if (tabId == null) throw new Error('tabId is required');
      await chrome.tabs.remove(tabId);
      return { closed: tabId };
    }

    case 'cdp': {
      const { tabId, method, cdpParams = {} } = params;
      if (tabId == null || !method) throw new Error('tabId and method are required');
      await ensureAttached(tabId);
      return await chrome.debugger.sendCommand({ tabId }, method, cdpParams);
    }

    case 'eval': {
      const { tabId, expression, awaitPromise = true } = params;
      if (tabId == null || !expression) throw new Error('tabId and expression are required');
      await ensureAttached(tabId);
      const res = await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise,
      });
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS evaluation error');
      }
      return res.result?.value;
    }

    case 'snapshot': {
      const { tabId } = params;
      if (tabId == null) throw new Error('tabId is required');
      return await handleAction('eval', {
        tabId,
        expression: `(() => ({
          title: document.title,
          url: location.href,
          text: (document.body?.innerText || '').slice(0, 20000)
        }))()`,
      });
    }

    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

function safePostMessage(targetPort, payload) {
  if (!targetPort || port !== targetPort) return false;
  try {
    targetPort.postMessage(payload);
    return true;
  } catch {
    if (port === targetPort) port = null;
    return false;
  }
}

function decodeBase64Utf8(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function unwrapIncomingMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  if (msg.type !== 'chunk') return msg;
  const { id, index, total, data } = msg;
  if (id == null || typeof index !== 'number' || typeof total !== 'number' || typeof data !== 'string') {
    return null;
  }
  let entry = chunkBuffers.get(id);
  if (!entry) {
    entry = { total, parts: new Array(total), received: 0 };
    chunkBuffers.set(id, entry);
  }
  if (entry.parts[index] == null) {
    entry.parts[index] = data;
    entry.received += 1;
  }
  if (entry.received < entry.total) return null;
  chunkBuffers.delete(id);
  try {
    return JSON.parse(decodeBase64Utf8(entry.parts.join('')));
  } catch {
    return null;
  }
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect() {
  if (reconnectTimer || hostMissing) return;
  const delay = backoffMs;
  backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

async function handleNativeMessage(targetPort, rawMsg) {
  const msg = unwrapIncomingMessage(rawMsg);
  if (!msg) return;

  backoffMs = MIN_BACKOFF_MS;
  hostMissing = false;

  if (msg.type === 'ping') {
    safePostMessage(targetPort, { type: 'pong', ts: Date.now() });
    return;
  }

  if (msg.type === 'host_error') {
    // Port conflict or host configuration notice; avoid tight reconnect loop.
    return;
  }

  if (msg.type === 'request' && msg.id != null) {
    try {
      const result = await handleAction(msg.action, msg.params);
      safePostMessage(targetPort, {
        type: 'response',
        id: msg.id,
        ok: true,
        result: result === undefined ? null : result,
      });
    } catch (err) {
      safePostMessage(targetPort, {
        type: 'response',
        id: msg.id,
        ok: false,
        error: String(err?.message || err),
      });
    }
  }
}

function connect() {
  if (port) return;
  clearReconnectTimer();

  let nextPort;
  try {
    nextPort = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  } catch {
    hostMissing = true;
    return;
  }

  port = nextPort;

  nextPort.onMessage.addListener((msg) => {
    handleNativeMessage(nextPort, msg);
  });

  nextPort.onDisconnect.addListener(() => {
    // Always read lastError so Chrome never logs "Unchecked runtime.lastError".
    const errMsg = chrome.runtime.lastError?.message || '';
    if (port === nextPort) port = null;
    chunkBuffers.clear();

    if (
      errMsg.includes('not found') ||
      errMsg.includes('forbidden') ||
      errMsg.includes('disallowed')
    ) {
      hostMissing = true;
      clearReconnectTimer();
      return;
    }
    scheduleReconnect();
  });

  safePostMessage(nextPort, {
    type: 'hello',
    extensionId: chrome.runtime.id,
    version: chrome.runtime.getManifest().version,
  });
}

chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME && !port) {
    hostMissing = false;
    backoffMs = MIN_BACKOFF_MS;
    connect();
  }
});

chrome.action?.onClicked?.addListener(() => {
  hostMissing = false;
  backoffMs = MIN_BACKOFF_MS;
  connect();
});

chrome.runtime.onInstalled.addListener(() => {
  hostMissing = false;
  backoffMs = MIN_BACKOFF_MS;
  connect();
});

chrome.runtime.onStartup.addListener(() => {
  hostMissing = false;
  backoffMs = MIN_BACKOFF_MS;
  connect();
});

connect();
