import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOST = '127.0.0.1';
const PORT = 37199;
const ALLOWED_HOSTS = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);
const MAX_INCOMING_BYTES = 64 * 1024 * 1024;
const NATIVE_WRITE_LIMIT = 768 * 1024;
const CHUNK_SIZE = 512 * 1024;
const LOG_FILE = path.join(os.tmpdir(), 'chrome-cdp-bridge-host.log');
const MAX_BIND_RETRIES = 20;
const BIND_RETRY_DELAY_MS = 250;

let extensionInfo = null;
let nextReqId = 1;
let nextChunkId = 1;
let shuttingDown = false;
let stdinBuf = Buffer.alloc(0);
const pending = new Map();

function log(message) {
  try {
    try {
      const st = fs.statSync(LOG_FILE);
      if (st.size > 512 * 1024) fs.truncateSync(LOG_FILE, 0);
    } catch {}
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] [pid:${process.pid}] ${message}\n`);
  } catch {}
}

function writeRawNativeFrame(payloadBuf) {
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(payloadBuf.length, 0);
  process.stdout.write(Buffer.concat([header, payloadBuf]));
}

function sendNativeMessage(obj) {
  if (shuttingDown) {
    throw new Error('Native messaging host is shutting down');
  }
  const payloadBuf = Buffer.from(JSON.stringify(obj), 'utf8');
  if (payloadBuf.length <= NATIVE_WRITE_LIMIT) {
    writeRawNativeFrame(payloadBuf);
    return;
  }

  // Host -> Chrome limit is 1 MiB; split oversized payloads into Base64 chunks.
  const b64 = payloadBuf.toString('base64');
  const total = Math.ceil(b64.length / CHUNK_SIZE);
  const chunkId = `chunk-${nextChunkId++}`;
  for (let index = 0; index < total; index++) {
    const data = b64.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE);
    const frameBuf = Buffer.from(JSON.stringify({ type: 'chunk', id: chunkId, index, total, data }), 'utf8');
    writeRawNativeFrame(frameBuf);
  }
}

function handleNativeInput(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'hello') {
    extensionInfo = {
      connectedAt: new Date().toISOString(),
      extensionId: msg.extensionId,
      version: msg.version,
    };
    log(`Extension connected: ${msg.extensionId} v${msg.version}`);
    return;
  }
  if (msg.type === 'response' && pending.has(msg.id)) {
    const entry = pending.get(msg.id);
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    entry.resolve(msg);
  }
}

function rejectAllPending(reason) {
  for (const [id, entry] of pending.entries()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
    pending.delete(id);
  }
}

function callExtension(action, params = {}, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    if (shuttingDown) {
      return reject(new Error('Native messaging host is shutting down'));
    }
    const id = nextReqId++;
    const effectiveTimeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : 30000;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout waiting for extension response (${effectiveTimeout}ms)`));
    }, effectiveTimeout);
    pending.set(id, { resolve, reject, timer });
    try {
      sendNativeMessage({ type: 'request', id, action, params });
    } catch (err) {
      clearTimeout(timer);
      pending.delete(id);
      reject(err);
    }
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const hostHeader = String(req.headers.host || '').toLowerCase();
  if (!ALLOWED_HOSTS.has(hostHeader) || req.headers.origin || req.headers['sec-fetch-site']) {
    res.statusCode = 403;
    res.end(JSON.stringify({ ok: false, error: 'Browser or non-loopback Host requests are rejected' }));
    return;
  }
  if (req.method === 'GET' && req.url === '/api/status') {
    res.end(
      JSON.stringify({
        connected: !shuttingDown && Boolean(extensionInfo),
        transport: 'nativeMessaging',
        pid: process.pid,
        extension: extensionInfo,
      })
    );
    return;
  }
  if (req.method === 'POST' && req.url === '/api/call') {
    let body = '';
    for await (const chunk of req) body += chunk;
    try {
      const { action, params, timeoutMs } = JSON.parse(body || '{}');
      const result = await callExtension(action, params, timeoutMs);
      res.end(JSON.stringify(result));
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    }
    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ ok: false, error: 'Not found' }));
});

function shutdown(exitCode = 0, reason = 'stdin closed') {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`Shutting down (${reason})`);
  rejectAllPending(`Native messaging host closed (${reason})`);
  try {
    server.closeAllConnections?.();
    server.close(() => process.exit(exitCode));
  } catch {
    process.exit(exitCode);
  }
  setTimeout(() => process.exit(exitCode), 100).unref();
}

process.stdin.on('data', (chunk) => {
  stdinBuf = Buffer.concat([stdinBuf, chunk]);
  while (stdinBuf.length >= 4) {
    const msgLen = stdinBuf.readUInt32LE(0);
    if (msgLen === 0 || msgLen > MAX_INCOMING_BYTES) {
      log(`Invalid incoming frame length: ${msgLen}`);
      shutdown(1, 'invalid frame length');
      return;
    }
    if (stdinBuf.length < 4 + msgLen) break;
    const payloadBuf = stdinBuf.subarray(4, 4 + msgLen);
    stdinBuf = stdinBuf.subarray(4 + msgLen);
    try {
      const msg = JSON.parse(payloadBuf.toString('utf8'));
      handleNativeInput(msg);
    } catch (err) {
      log(`Failed to parse incoming JSON: ${err?.message || err}`);
    }
  }
});

process.stdin.on('end', () => shutdown(0, 'stdin end'));
process.stdin.on('close', () => shutdown(0, 'stdin close'));
process.stdin.on('error', () => shutdown(1, 'stdin error'));
process.stdout.on('error', () => shutdown(1, 'stdout error'));
process.on('SIGTERM', () => shutdown(0, 'SIGTERM'));
process.on('SIGINT', () => shutdown(0, 'SIGINT'));

let bindAttempts = 0;

function listenWithRetry() {
  if (shuttingDown) return;
  server.listen(PORT, HOST);
}

server.on('listening', () => {
  log(`Listening on http://${HOST}:${PORT} via Native Messaging`);
});

server.on('error', (err) => {
  if (err?.code === 'EADDRINUSE' && bindAttempts < MAX_BIND_RETRIES && !shuttingDown) {
    bindAttempts += 1;
    setTimeout(listenWithRetry, BIND_RETRY_DELAY_MS).unref();
    return;
  }
  log(`HTTP listen failed (${err?.code || 'ERR'}): ${err?.message || err}`);
  try {
    sendNativeMessage({
      type: 'host_error',
      error: err?.code || 'LISTEN_FAILED',
      message: String(err?.message || err),
      port: PORT,
    });
  } catch {}
  shutdown(1, `listen error: ${err?.code || err?.message}`);
});

listenWithRetry();
