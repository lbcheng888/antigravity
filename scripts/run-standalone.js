#!/usr/bin/env node
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_DIR = path.join(REPO_ROOT, 'native', 'language_server', 'server');
const BUNDLE_DIR = path.join(REPO_ROOT, 'web-bundle-2.43.1');
const SRC_BUILD_SCRIPT = path.join(REPO_ROOT, 'web-ui', 'build.mjs');
const SRC_DIST_DIR = path.join(REPO_ROOT, 'web-ui', 'dist');
const EXTRACT_SCRIPT = path.join(REPO_ROOT, 'scripts', 'extract-web-bundle.js');
const DEFAULT_DATA_DIR = path.join(os.homedir(), '.antigravity-standalone');
const SERVICE_PREFIX = '/exa.language_server_pb.LanguageServerService/';
const HEARTBEAT_PATH = `${SERVICE_PREFIX}Heartbeat`;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const SPA_ROUTES = [
  '/',
  '/artifact',
  '/chatski-connect',
  '/customizations',
  '/customizations/bundles',
  '/feeds',
  '/onboarding',
  '/s',
  '/settings',
  '/settings-standalone',
  '/sidecars',
  '/terminal-standalone',
];

function parseArgs(argv) {
  const opts = {
    mode: 'bundle',
    addr: '',
    port: 0,
    dataDir: '',
    csrfToken: '',
    serverBin: '',
    serverBinExplicit: false,
    check: false,
    full: false,
    liveModel: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--full') {
      opts.full = true;
    } else if (arg === '--live-model') {
      opts.liveModel = true;
    } else if (arg.startsWith('--mode=')) {
      opts.mode = arg.slice('--mode='.length);
    } else if (arg === '--mode' && i + 1 < argv.length) {
      opts.mode = argv[++i];
    } else if (arg.startsWith('--addr=')) {
      opts.addr = arg.slice('--addr='.length);
    } else if (arg === '--addr' && i + 1 < argv.length) {
      opts.addr = argv[++i];
    } else if (arg.startsWith('--port=')) {
      opts.port = Number(arg.slice('--port='.length));
    } else if (arg === '--port' && i + 1 < argv.length) {
      opts.port = Number(argv[++i]);
    } else if (arg.startsWith('--data-dir=')) {
      opts.dataDir = path.resolve(arg.slice('--data-dir='.length));
    } else if (arg === '--data-dir' && i + 1 < argv.length) {
      opts.dataDir = path.resolve(argv[++i]);
    } else if (arg.startsWith('--csrf-token=')) {
      opts.csrfToken = arg.slice('--csrf-token='.length);
    } else if (arg === '--csrf-token' && i + 1 < argv.length) {
      opts.csrfToken = argv[++i];
    } else if (arg.startsWith('--server-bin=')) {
      opts.serverBin = arg.slice('--server-bin='.length);
      opts.serverBinExplicit = true;
    } else if (arg === '--server-bin' && i + 1 < argv.length) {
      opts.serverBin = argv[++i];
      opts.serverBinExplicit = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (opts.serverBinExplicit && !opts.serverBin.trim()) {
    throw new Error('--server-bin requires a non-empty path');
  }
  if (!opts.serverBinExplicit) {
    const envServerBin = (process.env.AGY_SERVER_BIN || '').trim();
    if (envServerBin) {
      opts.serverBin = envServerBin;
    }
  } else {
    opts.serverBin = opts.serverBin.trim();
  }

  if (opts.mode !== 'bundle' && opts.mode !== 'src') {
    throw new Error(`Invalid --mode=${opts.mode}; expected "bundle" or "src"`);
  }
  return opts;
}

function printHelp() {
  console.log(
    [
      'Usage: node scripts/run-standalone.js [options]',
      '',
      'Options:',
      '  --mode=bundle|src      Serve web-bundle-2.43.1/ (default) or web-ui/dist/',
      '  --addr=HOST:PORT       Listen address (default: 127.0.0.1:8765)',
      '  --port=PORT            Shortcut for 127.0.0.1:PORT',
      '  --data-dir=DIR         Persistent state directory for language_server',
      '  --csrf-token=TOKEN     Explicit CSRF token (random 32-hex if omitted)',
      '  --server-bin=PATH      Use an existing executable server binary instead of',
      '                         running go build (fallback env: AGY_SERVER_BIN)',
      '  --check                Run self-check on ephemeral port and exit 0',
      '  --full                 With --check: run full end-to-end suite (assets,',
      '                         /connect-websocket multiplexing, Project->Cascade->',
      '                         multi-turn->Turns->Chapters, restart persistence)',
      '  --live-model           With --check --full: require AGY_APP_DATA_DIR or',
      '                         AGY_LLM_API_KEY and verify real streamed live replies,',
      '                         persistent ACP session/PID reuse, timing, restart',
      '                         persistence, and clean child reap on shutdown',
      '  --help                 Show this help',
      '',
      'Environment forwarded to the server:',
      '  AGY_SERVER_BIN                   Fallback path for --server-bin',
      '  AGY_APP_DATA_DIR                 Enables live agy provider when non-empty',
      '  AGY_LLM_MODE                     "acp" (default with AGY_APP_DATA_DIR) or "cli-print"',
      '  AGY_ACP_SANDBOX                  "1" (default) or "0" to disable --sandbox',
      '  AGY_ACP_LEAN                     "1" adds --include-default-customizations=false',
      '  AGY_ACP_PERMISSION_POLICY        Default fail-closed; "deny" or explicit "allow"',
      '  AGY_ACP_PERMISSION_TIMEOUT_MS    Wait timeout for pending permission prompt (default 15000)',
      '  AGY_CLI_FORCE_FILE_TOKEN_STORAGE Passed through to agy (default 1 in Go)',
      '  AGY_BIN                          Explicit path to agy binary (optional)',
      '  AGY_LLM_API_KEY                  Enables OpenAI-compatible provider (fallback off)',
    ].join('\n')
  );
}

function ensureWebDir(mode) {
  if (mode === 'bundle') {
    const indexHtml = path.join(BUNDLE_DIR, 'index.html');
    const mainJs = path.join(BUNDLE_DIR, 'main.js');
    if (!fs.existsSync(indexHtml) || !fs.existsSync(mainJs)) {
      console.log('[run-standalone] web-bundle-2.43.1 missing; running scripts/extract-web-bundle.js ...');
      const res = spawnSync(process.execPath, [EXTRACT_SCRIPT], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
      });
      if (res.error) throw res.error;
      if (res.status !== 0) {
        throw new Error(`extract-web-bundle.js exited with rc=${res.status}`);
      }
    }
    if (!fs.existsSync(indexHtml) || !fs.existsSync(mainJs)) {
      throw new Error(`Bundle directory incomplete after extraction: ${BUNDLE_DIR}`);
    }
    return BUNDLE_DIR;
  }

  const indexHtml = path.join(SRC_DIST_DIR, 'index.html');
  const mainJs = path.join(SRC_DIST_DIR, 'main.js');
  if (!fs.existsSync(indexHtml) || !fs.existsSync(mainJs)) {
    console.log('[run-standalone] web-ui/dist missing; running web-ui/build.mjs ...');
    const res = spawnSync(process.execPath, [SRC_BUILD_SCRIPT], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
    if (res.error) throw res.error;
    if (res.status !== 0) {
      throw new Error(`web-ui/build.mjs exited with rc=${res.status}`);
    }
  }
  return SRC_DIST_DIR;
}

function resolveExternalServerBinary(rawPath) {
  const resolved = path.resolve(rawPath);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch (err) {
    throw new Error(`External server binary not found or inaccessible: ${resolved} (${err.message})`);
  }
  if (!stat.isFile()) {
    throw new Error(`External server binary is not a regular file: ${resolved}`);
  }
  try {
    fs.accessSync(resolved, fs.constants.X_OK);
  } catch (err) {
    throw new Error(`External server binary is not executable: ${resolved} (${err.message})`);
  }
  return resolved;
}

function buildServerArgs(addr, webDir, dataDir, csrfToken) {
  return ['--addr', addr, '--web-bundle', webDir, '--data-dir', dataDir, '--csrf-token', csrfToken];
}

function buildServerBinary(tmpDir) {
  const goMod = path.join(SERVER_DIR, 'go.mod');
  if (!fs.existsSync(goMod)) {
    throw new Error(
      `Standalone Go server not found at ${SERVER_DIR} (missing go.mod).`
    );
  }
  const outBin = path.join(tmpDir, 'language-server-standalone');
  console.log(`[run-standalone] Building ${SERVER_DIR} -> ${outBin}`);
  const res = spawnSync('go', ['build', '-o', outBin, '.'], {
    cwd: SERVER_DIR,
    stdio: 'inherit',
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`go build failed with rc=${res.status}`);
  }
  return outBin;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to obtain ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function httpRequest({ host, port, method, reqPath, headers = {}, body = '', timeoutMs = 10000 }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: host,
        port,
        method,
        path: reqPath,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            bytes: chunks.reduce((sum, c) => sum + c.length, 0),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`HTTP timeout: ${method} ${reqPath}`));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function rpcCall(host, port, csrfToken, method, payload = {}, timeoutMs = 10000) {
  const res = await httpRequest({
    host,
    port,
    method: 'POST',
    reqPath: `${SERVICE_PREFIX}${method}`,
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-codeium-csrf-token': csrfToken,
    },
    body: JSON.stringify(payload),
    timeoutMs,
  });
  let json = {};
  if (res.body.trim()) {
    try {
      json = JSON.parse(res.body);
    } catch {
      throw new Error(`${method} returned invalid JSON (status=${res.status}): ${res.body}`);
    }
  }
  return { status: res.status, json, raw: res.body };
}

function assertOkRpc(method, res) {
  if (res.status !== 200) {
    throw new Error(`${method} expected HTTP 200, got ${res.status}: ${res.raw}`);
  }
  return res.json;
}

async function waitForServer(host, port, child, timeoutMs = 10000, getStderr = null) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const detail = getStderr ? getStderr().trim() : '';
      throw new Error(
        `Server exited prematurely with code ${child.exitCode}${detail ? `: ${detail}` : ''}`
      );
    }
    try {
      const res = await httpRequest({ host, port, method: 'GET', reqPath: '/' });
      if (res.status > 0) return res;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for http://${host}:${port}/ (${lastErr ? lastErr.message : 'no response'})`);
}

function stopChild(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

// --- Minimal zero-dependency RFC 6455 client for /connect-websocket checks ---

function encodeMaskedWsFrame(opcode, payloadBuf) {
  const mask = crypto.randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
    mask.copy(header, 2);
  } else if (len <= 65535) {
    header = Buffer.alloc(8);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    mask.copy(header, 4);
  } else {
    header = Buffer.alloc(14);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    mask.copy(header, 10);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payloadBuf[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, masked]);
}

function connectWsMux(host, port, csrfToken) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const expectedAccept = crypto
      .createHash('sha1')
      .update(key + WS_GUID)
      .digest('base64');

    const req = http.request({
      hostname: host,
      port,
      path: '/connect-websocket',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
      },
    });

    req.once('error', reject);
    req.once('response', (res) => {
      reject(new Error(`WS upgrade rejected with HTTP ${res.statusCode}`));
    });

    req.once('upgrade', (res, socket, head) => {
      const accept = res.headers['sec-websocket-accept'];
      if (accept !== expectedAccept) {
        socket.destroy();
        reject(new Error(`Invalid Sec-WebSocket-Accept: ${accept}`));
        return;
      }

      let buf = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      const listeners = new Map();
      let seq = 0;
      let closed = false;

      const failAll = (err) => {
        for (const [, entry] of listeners) {
          entry.onEnd(0, { code: 'ws_closed', message: err.message });
        }
        listeners.clear();
      };

      const sendFrame = (obj) => {
        // Enforce headers values are string[] on the wire.
        if (obj.headers) {
          for (const [hk, hv] of Object.entries(obj.headers)) {
            if (!Array.isArray(hv) || !hv.every((x) => typeof x === 'string')) {
              throw new Error(`WS header "${hk}" must be string[], got ${JSON.stringify(hv)}`);
            }
          }
        }
        const raw = Buffer.from(JSON.stringify(obj), 'utf8');
        socket.write(encodeMaskedWsFrame(0x1, raw));
      };

      const processBuffer = () => {
        while (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          const masked = (buf[1] & 0x80) !== 0;
          let payloadLen = buf[1] & 0x7f;
          let offset = 2;
          if (payloadLen === 126) {
            if (buf.length < 4) return;
            payloadLen = buf.readUInt16BE(2);
            offset = 4;
          } else if (payloadLen === 127) {
            if (buf.length < 10) return;
            payloadLen = Number(buf.readBigUInt64BE(2));
            offset = 10;
          }
          if (masked) offset += 4;
          if (buf.length < offset + payloadLen) return;
          const payload = buf.subarray(offset, offset + payloadLen);
          buf = buf.subarray(offset + payloadLen);

          if (opcode === 0x9) {
            socket.write(encodeMaskedWsFrame(0xa, payload));
            continue;
          }
          if (opcode === 0x8) {
            closed = true;
            socket.end();
            return;
          }
          if (opcode === 0x1 || opcode === 0x2) {
            let msg;
            try {
              msg = JSON.parse(payload.toString('utf8'));
            } catch {
              continue;
            }
            const entry = listeners.get(msg.streamId);
            if (!entry) continue;
            if (msg.type === 'data') {
              entry.onData(msg.payload ?? {});
            } else if (msg.type === 'end') {
              listeners.delete(msg.streamId);
              entry.onEnd(msg.statusCode ?? 200, msg.error);
            }
          }
        }
      };

      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        processBuffer();
      });
      socket.on('error', (err) => failAll(err));
      socket.on('close', () => {
        closed = true;
        failAll(new Error('socket closed'));
      });
      if (buf.length > 0) processBuffer();

      const buildHeaders = (contentType) => ({
        'Content-Type': [contentType],
        'Connect-Protocol-Version': ['1'],
        'x-codeium-csrf-token': [csrfToken],
      });

      resolve({
        unary(method, payload = {}) {
          const streamId = `s${++seq}`;
          return new Promise((resUnary, rejUnary) => {
            let data = {};
            const timer = setTimeout(() => {
              listeners.delete(streamId);
              rejUnary(new Error(`WS unary timeout: ${method}`));
            }, 8000);
            listeners.set(streamId, {
              onData: (p) => {
                data = p;
              },
              onEnd: (statusCode, error) => {
                clearTimeout(timer);
                if (error) {
                  rejUnary(new Error(`WS ${method} error (${statusCode}): ${error.code} ${error.message}`));
                } else if (statusCode >= 400) {
                  rejUnary(new Error(`WS ${method} status ${statusCode}`));
                } else {
                  resUnary(data);
                }
              },
            });
            sendFrame({
              streamId,
              type: 'start',
              procedure: `${SERVICE_PREFIX}${method}`,
              stream: false,
              headers: buildHeaders('application/json'),
              payload,
            });
          });
        },
        openStream(method, payload = {}) {
          const streamId = `s${++seq}`;
          const frames = [];
          let waiter = null;
          let ended = false;
          let endErr = null;
          listeners.set(streamId, {
            onData: (p) => {
              if (waiter) {
                const w = waiter;
                waiter = null;
                w.resolve(p);
              } else {
                frames.push(p);
              }
            },
            onEnd: (statusCode, error) => {
              ended = true;
              if (error && error.code !== 'canceled') {
                endErr = new Error(`WS stream ${method} error (${statusCode}): ${error.code} ${error.message}`);
              }
              if (waiter) {
                const w = waiter;
                waiter = null;
                if (endErr) w.reject(endErr);
                else w.resolve(null);
              }
            },
          });
          sendFrame({
            streamId,
            type: 'start',
            procedure: `${SERVICE_PREFIX}${method}`,
            stream: true,
            headers: buildHeaders('application/connect+json'),
            payload,
          });
          return {
            nextFrame(timeoutMs = 5000) {
              if (frames.length > 0) return Promise.resolve(frames.shift());
              if (endErr) return Promise.reject(endErr);
              if (ended) return Promise.resolve(null);
              return new Promise((resNext, rejNext) => {
                const timer = setTimeout(() => {
                  if (waiter) {
                    waiter = null;
                    rejNext(new Error(`WS stream ${method} timed out waiting for data frame`));
                  }
                }, timeoutMs);
                waiter = {
                  resolve: (val) => {
                    clearTimeout(timer);
                    resNext(val);
                  },
                  reject: (err) => {
                    clearTimeout(timer);
                    rejNext(err);
                  },
                };
              });
            },
            cancel() {
              if (!closed) {
                sendFrame({ streamId, type: 'cancel' });
              }
              listeners.delete(streamId);
            },
          };
        },
        close() {
          if (!closed) {
            closed = true;
            try {
              socket.write(encodeMaskedWsFrame(0x8, Buffer.alloc(0)));
              socket.end();
            } catch {}
          }
        },
      });
    });
    req.end();
  });
}

function extractReferencedAssets(indexHtml) {
  const urls = new Set();
  const re = /(?:src|href)=["'](\/[^"'#]+)["']/gi;
  let m;
  while ((m = re.exec(indexHtml)) !== null) {
    urls.add(m[1]);
  }
  urls.add('/main.js');
  return Array.from(urls);
}

async function checkStaticAssetsAndImports(host, port, indexHtml) {
  const visited = new Set();
  const queue = extractReferencedAssets(indexHtml);
  const results = [];
  const importRe = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+\.js)['"]/g;

  while (queue.length > 0) {
    const u = queue.shift();
    if (!u || visited.has(u)) continue;
    visited.add(u);
    const res = await httpRequest({ host, port, method: 'GET', reqPath: u });
    if (res.status !== 200 || res.bytes === 0) {
      throw new Error(`Static asset check failed for ${u}: status=${res.status}, bytes=${res.bytes}`);
    }
    results.push({ path: u, status: res.status, bytes: res.bytes });

    const cleanPath = u.split('?')[0];
    if (cleanPath.endsWith('.js') && res.bytes < 512 * 1024) {
      const baseDir = path.posix.dirname(cleanPath);
      let m;
      importRe.lastIndex = 0;
      while ((m = importRe.exec(res.body)) !== null) {
        const resolved = path.posix.normalize(path.posix.join(baseDir, m[1]));
        if (resolved.startsWith('/') && !visited.has(resolved)) {
          queue.push(resolved);
        }
      }
    }
  }
  return results;
}

function buildServerEnv() {
  const env = { ...process.env };
  const forwarded = [
    'AGY_APP_DATA_DIR',
    'AGY_CLI_FORCE_FILE_TOKEN_STORAGE',
    'AGY_BIN',
    'AGY_LLM_MODE',
    'AGY_ACP_SANDBOX',
    'AGY_ACP_LEAN',
    'AGY_ACP_PERMISSION_POLICY',
    'AGY_ACP_PERMISSION_TIMEOUT_MS',
  ];
  for (const key of forwarded) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  return env;
}

async function waitForPidExit(pid, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err && err.code === 'ESRCH') {
        return true;
      }
      throw err;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    if (err && err.code === 'ESRCH') {
      return true;
    }
    throw err;
  }
}

async function spawnServer(serverBin, host, port, webDir, dataDir, csrfToken) {
  const child = spawn(
    serverBin,
    buildServerArgs(`${host}:${port}`, webDir, dataDir, csrfToken),
    { stdio: ['ignore', 'pipe', 'pipe'], env: buildServerEnv() }
  );
  let stderrBuf = '';
  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });
  const getStderr = () => stderrBuf;
  const indexRes = await waitForServer(host, port, child, 10000, getStderr);
  return { child, indexRes, getStderr };
}

async function runCheck(opts) {
  const hasAgyDir = Boolean((process.env.AGY_APP_DATA_DIR || '').trim());
  const hasApiKey = Boolean((process.env.AGY_LLM_API_KEY || '').trim());
  if (opts.liveModel && !hasAgyDir && !hasApiKey) {
    throw new Error('--live-model requires AGY_APP_DATA_DIR or AGY_LLM_API_KEY to be set (fail-closed)');
  }

  const isExternalServer = Boolean(opts.serverBin);
  let serverBin = '';
  if (isExternalServer) {
    serverBin = resolveExternalServerBinary(opts.serverBin);
    console.log(`[run-standalone] Using external server binary: ${serverBin}`);
  }

  const webDir = ensureWebDir(opts.mode);
  const ownsDataDir = !opts.dataDir;
  const tmpDir = !isExternalServer || ownsDataDir ? fs.mkdtempSync(path.join(os.tmpdir(), 'ag-standalone-')) : '';
  const dataDir = opts.dataDir || path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const csrfToken = opts.csrfToken || crypto.randomBytes(16).toString('hex');
  const host = '127.0.0.1';

  let child = null;
  let ws = null;
  try {
    if (!isExternalServer) {
      serverBin = buildServerBinary(tmpDir);
    }
    const port1 = await getFreePort();
    const s1 = await spawnServer(serverBin, host, port1, webDir, dataDir, csrfToken);
    child = s1.child;
    const indexRes = s1.indexRes;

    if (indexRes.status !== 200) {
      throw new Error(`GET / returned HTTP ${indexRes.status}`);
    }
    if (!indexRes.body.includes('__APP_CONFIG__')) {
      throw new Error('GET / response missing window.__APP_CONFIG__ injection');
    }
    if (!indexRes.body.includes(csrfToken)) {
      throw new Error('GET / injected __APP_CONFIG__ missing expected CSRF token');
    }

    const mainJsRes = await httpRequest({ host, port: port1, method: 'GET', reqPath: '/main.js' });
    if (mainJsRes.status !== 200 || mainJsRes.body.length === 0) {
      throw new Error(`GET /main.js failed: status=${mainJsRes.status}, bytes=${mainJsRes.body.length}`);
    }

    const unauthRes = await httpRequest({
      host,
      port: port1,
      method: 'POST',
      reqPath: HEARTBEAT_PATH,
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
      },
      body: '{}',
    });
    if (unauthRes.status !== 401) {
      throw new Error(`Unauthenticated Heartbeat expected 401, got ${unauthRes.status}: ${unauthRes.body}`);
    }

    const authRes = await rpcCall(host, port1, csrfToken, 'Heartbeat', {});
    assertOkRpc('Heartbeat', authRes);

    const report = {
      ok: true,
      mode: opts.mode,
      full: opts.full,
      liveModel: opts.liveModel,
      serverSource: isExternalServer ? 'external' : 'go-build',
      serverBin,
      webDir,
      addr: `${host}:${port1}`,
      checks: {
        indexHtmlStatus: indexRes.status,
        appConfigInjected: true,
        mainJsStatus: mainJsRes.status,
        mainJsBytes: mainJsRes.bytes,
        csrfRejectStatus: unauthRes.status,
        heartbeatAuthStatus: authRes.status,
      },
    };

    if (opts.full) {
      // 1. Static assets (including ES module imports) + all 12 SPA routes (0 404/500)
      const assetResults = await checkStaticAssetsAndImports(host, port1, indexRes.body);
      for (const route of SPA_ROUTES) {
        const res = await httpRequest({ host, port: port1, method: 'GET', reqPath: route });
        if (res.status !== 200 || !res.body.includes('__APP_CONFIG__')) {
          throw new Error(`SPA route ${route} failed: status=${res.status}`);
        }
      }
      report.checks.staticAssetsCount = assetResults.length;
      report.checks.spaRoutesCount = SPA_ROUTES.length;
      report.checks.asset404Or500 = 0;

      // 2. /connect-websocket multiplexing with headers: Record<string, string[]>
      ws = await connectWsMux(host, port1, csrfToken);
      const liveStream = ws.openStream('StreamCascadeReactiveUpdates', { protocolVersion: 1, id: '' });
      const [wsHb, wsModels, wsQuota, initialStreamFrame] = await Promise.all([
        ws.unary('Heartbeat', {}),
        ws.unary('GetCascadeModelConfigData', {}),
        ws.unary('RetrieveUserQuotaSummary', {}),
        liveStream.nextFrame(5000),
      ]);
      if (!wsHb || !wsHb.lastExtensionHeartbeat) {
        throw new Error(`WS Heartbeat missing lastExtensionHeartbeat: ${JSON.stringify(wsHb)}`);
      }
      const modelConfigs = wsModels.clientModelConfigs ?? [];
      if (!Array.isArray(modelConfigs) || modelConfigs.length === 0) {
        throw new Error(`WS GetCascadeModelConfigData returned empty clientModelConfigs`);
      }
      const quotaGroups = wsQuota.response?.groups ?? wsQuota.groups ?? [];
      if (!Array.isArray(quotaGroups)) {
        throw new Error(`WS RetrieveUserQuotaSummary returned invalid groups: ${JSON.stringify(wsQuota)}`);
      }
      if (!initialStreamFrame) {
        throw new Error('WS StreamCascadeReactiveUpdates did not emit initial frame');
      }
      liveStream.cancel();
      ws.close();
      ws = null;

      report.checks.wsMultiplexed = true;
      report.checks.wsHeadersAsStringArray = true;
      report.checks.modelCount = modelConfigs.length;
      report.checks.quotaGroupCount = quotaGroups.length;
      report.checks.wsStreamInitialFrame = true;

      // 3. CreateProject -> StartCascade -> SendUserCascadeMessage (2 turns) -> GetTrajectoryTurns -> GetChapterTitles
      const projectName = `e2e-project-${Date.now()}`;
      const projectUri = `file://${dataDir}/workspace`;
      const createdProj = assertOkRpc(
        'CreateProject',
        await rpcCall(host, port1, csrfToken, 'CreateProject', {
          name: projectName,
          description: 'Round 2 standalone E2E verification project',
          projectResources: { resources: [{ workspaceUri: projectUri }] },
        })
      );
      const projectId = createdProj.project?.id ?? createdProj.id ?? '';
      if (!projectId) {
        throw new Error(`CreateProject returned no project.id: ${JSON.stringify(createdProj)}`);
      }
      const listed = assertOkRpc('ListProjects', await rpcCall(host, port1, csrfToken, 'ListProjects', {}));
      if (!Array.isArray(listed.projectIds) || !listed.projectIds.includes(projectId)) {
        throw new Error(`ListProjects missing created projectId=${projectId}: ${JSON.stringify(listed)}`);
      }

      const started = assertOkRpc(
        'StartCascade',
        await rpcCall(host, port1, csrfToken, 'StartCascade', { workspaceUris: [projectUri] })
      );
      const cascadeId = started.cascadeId ?? '';
      if (!cascadeId) {
        throw new Error(`StartCascade returned no cascadeId: ${JSON.stringify(started)}`);
      }

      let expectedAgyConvId = '';
      let liveAcpPid = 0;
      let expectedProvider = '';
      if (opts.liveModel) {
        const llmMode = (process.env.AGY_LLM_MODE || '').trim();
        expectedProvider = hasAgyDir
          ? llmMode === 'cli-print'
            ? 'agy-cli'
            : 'agy-acp'
          : 'openai-compatible';

        const pendingInit = assertOkRpc(
          'GetPendingInteractions',
          await rpcCall(host, port1, csrfToken, 'GetPendingInteractions', { cascadeId })
        );
        if (!Array.isArray(pendingInit.interactions)) {
          throw new Error(`GetPendingInteractions expected interactions array: ${JSON.stringify(pendingInit)}`);
        }

        const liveWs = await connectWsMux(host, port1, csrfToken);
        const stateStream = liveWs.openStream('StreamAgentStateUpdates', { conversationId: cascadeId });
        const initState = await stateStream.nextFrame(5000);
        if (!initState) {
          stateStream.cancel();
          liveWs.close();
          throw new Error('WS StreamAgentStateUpdates did not emit initial frame');
        }

        const turn1Prompt = 'Reply with exactly one token: STANDALONE_LIVE_GECK_OK';
        const t1Start = Date.now();
        const turn1RpcPromise = rpcCall(
          host,
          port1,
          csrfToken,
          'SendUserCascadeMessage',
          {
            cascadeId,
            items: [{ text: turn1Prompt }],
            model: 'gemini-helium-low',
            modelId: 'gemini-helium-low',
          },
          100000
        );

        let streamFrames = 0;
        let lastStreamedText = '';
        let maxThoughtChars = 0;
        let maxToolCalls = 0;
        let sawPendingInteractionsArray = Array.isArray(initState?.update?.pendingInteractions);
        let turn1Done = false;
        let turn1RawRes = null;
        turn1RpcPromise.then(
          (res) => {
            turn1Done = true;
            turn1RawRes = res;
          },
          () => {
            turn1Done = true;
          }
        );

        while (!turn1Done) {
          let frame;
          try {
            frame = await stateStream.nextFrame(1500);
          } catch {
            continue;
          }
          if (!frame) break;
          streamFrames++;
          if (Array.isArray(frame.update?.pendingInteractions)) {
            sawPendingInteractionsArray = true;
          }
          const steps = frame.update?.mainTrajectoryUpdate?.stepsUpdate?.steps ?? [];
          if (steps.length >= 2) {
            if (steps[1]?.plannerResponse?.response) {
              lastStreamedText = steps[1].plannerResponse.response;
            }
            const thinkLen = (steps[1]?.plannerResponse?.thinking ?? '').length;
            if (thinkLen > maxThoughtChars) maxThoughtChars = thinkLen;
            const tcLen = Array.isArray(steps[1]?.toolCalls) ? steps[1].toolCalls.length : 0;
            if (tcLen > maxToolCalls) maxToolCalls = tcLen;
          }
          if (frame.update?.status === 'CASCADE_RUN_STATUS_IDLE' && lastStreamedText) {
            break;
          }
        }
        const turn1Res = assertOkRpc('SendUserCascadeMessage[live-1]', await turn1RpcPromise);
        const liveTurn1Ms = Date.now() - t1Start;
        if (!lastStreamedText) {
          // Drain one more frame if the RPC returned just before the socket delivered it.
          try {
            const finalFrame = await stateStream.nextFrame(2000);
            const steps = finalFrame?.update?.mainTrajectoryUpdate?.stepsUpdate?.steps ?? [];
            if (steps.length >= 2) {
              if (steps[1]?.plannerResponse?.response) {
                lastStreamedText = steps[1].plannerResponse.response;
                streamFrames++;
              }
              const thinkLen = (steps[1]?.plannerResponse?.thinking ?? '').length;
              if (thinkLen > maxThoughtChars) maxThoughtChars = thinkLen;
              const tcLen = Array.isArray(steps[1]?.toolCalls) ? steps[1].toolCalls.length : 0;
              if (tcLen > maxToolCalls) maxToolCalls = tcLen;
            }
            if (Array.isArray(finalFrame?.update?.pendingInteractions)) {
              sawPendingInteractionsArray = true;
            }
          } catch {}
        }
        stateStream.cancel();
        liveWs.close();

        const traj1 = assertOkRpc(
          'GetCascadeTrajectory[live-1]',
          await rpcCall(host, port1, csrfToken, 'GetCascadeTrajectory', { cascadeId })
        );
        const reply1 = traj1.trajectory?.steps?.[1]?.plannerResponse?.response ?? '';
        const observed1 = lastStreamedText || reply1;
        if (!observed1.includes('STANDALONE_LIVE_GECK_OK')) {
          throw new Error(`Live turn 1 reply missing STANDALONE_LIVE_GECK_OK: ${JSON.stringify(observed1)}`);
        }
        if (observed1.includes('[Local offline assistant')) {
          throw new Error(`Live turn 1 unexpectedly emitted offline assistant banner: ${JSON.stringify(observed1)}`);
        }
        if (turn1Res.provider !== expectedProvider) {
          throw new Error(
            `Live turn 1 expected provider="${expectedProvider}", got ${JSON.stringify(turn1Res.provider)}`
          );
        }
        if (hasAgyDir && !turn1Res.agyConversationId) {
          throw new Error(`Live turn 1 missing agyConversationId: ${JSON.stringify(turn1Res)}`);
        }

        const turn1AcpSessionId = turn1Res.acpSessionId || '';
        const turn1AcpPid = typeof turn1Res.acpPid === 'number' ? turn1Res.acpPid : 0;
        if (expectedProvider === 'agy-acp') {
          if (!turn1AcpSessionId) {
            throw new Error(`Live turn 1 (agy-acp) missing acpSessionId: ${JSON.stringify(turn1Res)}`);
          }
          if (!(turn1AcpPid > 0)) {
            throw new Error(`Live turn 1 (agy-acp) missing valid acpPid: ${JSON.stringify(turn1Res)}`);
          }
          if (traj1.acpSessionId && traj1.acpSessionId !== turn1AcpSessionId) {
            throw new Error(
              `GetCascadeTrajectory[live-1] acpSessionId mismatch: rpc=${turn1AcpSessionId}, traj=${traj1.acpSessionId}`
            );
          }
          if (typeof traj1.acpPid === 'number' && traj1.acpPid > 0 && traj1.acpPid !== turn1AcpPid) {
            throw new Error(
              `GetCascadeTrajectory[live-1] acpPid mismatch: rpc=${turn1AcpPid}, traj=${traj1.acpPid}`
            );
          }
          liveAcpPid = turn1AcpPid;
        }
        expectedAgyConvId = turn1AcpSessionId || turn1Res.agyConversationId || '';

        const t2Start = Date.now();
        const turn2Res = assertOkRpc(
          'SendUserCascadeMessage[live-2]',
          await rpcCall(
            host,
            port1,
            csrfToken,
            'SendUserCascadeMessage',
            {
              cascadeId,
              items: [{ text: 'Reply with exactly one token: FOLLOWUP_OK' }],
              model: 'gemini-helium-low',
              modelId: 'gemini-helium-low',
            },
            100000
          )
        );
        const liveTurn2Ms = Date.now() - t2Start;
        const traj2 = assertOkRpc(
          'GetCascadeTrajectory[live-2]',
          await rpcCall(host, port1, csrfToken, 'GetCascadeTrajectory', { cascadeId })
        );
        const reply2 = traj2.trajectory?.steps?.[3]?.plannerResponse?.response ?? '';
        if (!reply2.includes('FOLLOWUP_OK')) {
          throw new Error(`Live turn 2 reply missing FOLLOWUP_OK: ${JSON.stringify(reply2)}`);
        }
        if (reply2.includes('[Local offline assistant')) {
          throw new Error(`Live turn 2 unexpectedly emitted offline assistant banner: ${JSON.stringify(reply2)}`);
        }
        if (hasAgyDir && turn2Res.agyConversationId !== expectedAgyConvId) {
          throw new Error(
            `Live turn 2 did not reuse conversation: turn1=${expectedAgyConvId}, turn2=${turn2Res.agyConversationId}`
          );
        }

        const turn2AcpSessionId = turn2Res.acpSessionId || '';
        const turn2AcpPid = typeof turn2Res.acpPid === 'number' ? turn2Res.acpPid : 0;
        let liveAcpSessionReused = false;
        let liveAcpPidReused = false;
        if (expectedProvider === 'agy-acp') {
          liveAcpSessionReused = Boolean(turn1AcpSessionId) && turn2AcpSessionId === turn1AcpSessionId;
          liveAcpPidReused = turn1AcpPid > 0 && turn2AcpPid === turn1AcpPid;
          if (!liveAcpSessionReused) {
            throw new Error(
              `Live turn 2 did not reuse ACP sessionId: turn1=${turn1AcpSessionId}, turn2=${turn2AcpSessionId}`
            );
          }
          if (!liveAcpPidReused) {
            throw new Error(
              `Live turn 2 did not reuse persistent ACP PID: turn1=${turn1AcpPid}, turn2=${turn2AcpPid}`
            );
          }
        }

        report.checks.liveProvider = turn1Res.provider;
        report.checks.liveTurn1Model = turn1Res.model;
        report.checks.liveTurn1Ms = liveTurn1Ms;
        report.checks.liveTurn2Ms = liveTurn2Ms;
        report.checks.liveTurn1StreamFrames = streamFrames;
        report.checks.liveTurn1ThoughtChars = maxThoughtChars;
        report.checks.liveTurn1ToolCallCount = maxToolCalls;
        report.checks.livePendingInteractionsArrayOk = sawPendingInteractionsArray;
        report.checks.liveTurn1TokenMatched = true;
        report.checks.liveTurn2TokenMatched = true;
        report.checks.liveConversationReused = hasAgyDir ? turn2Res.agyConversationId === expectedAgyConvId : true;
        if (expectedProvider === 'agy-acp') {
          report.checks.liveAcpSessionId = turn1AcpSessionId;
          report.checks.liveAcpPid = turn1AcpPid;
          report.checks.liveAcpSessionReused = liveAcpSessionReused;
          report.checks.liveAcpPidReused = liveAcpPidReused;
        }
        void turn1RawRes;
      } else {
        assertOkRpc(
          'SendUserCascadeMessage[1]',
          await rpcCall(host, port1, csrfToken, 'SendUserCascadeMessage', {
            cascadeId,
            items: [{ text: 'First E2E turn: verify standalone persistence.' }],
            model: 'gemini-2.5-pro',
            modelId: 'gemini-2.5-pro',
          })
        );
        assertOkRpc(
          'SendUserCascadeMessage[2]',
          await rpcCall(host, port1, csrfToken, 'SendUserCascadeMessage', {
            cascadeId,
            items: [{ text: 'Second E2E turn: verify turns and chapters.' }],
            model: 'gemini-2.5-flash',
            modelId: 'gemini-2.5-flash',
          })
        );
      }

      const turnsRes = assertOkRpc(
        'GetTrajectoryTurns',
        await rpcCall(host, port1, csrfToken, 'GetTrajectoryTurns', { cascadeId })
      );
      const turns = turnsRes.turns ?? [];
      if (turns.length < 2) {
        throw new Error(`GetTrajectoryTurns expected >=2 turns, got ${turns.length}`);
      }

      const chaptersRes = assertOkRpc(
        'GetChapterTitles',
        await rpcCall(host, port1, csrfToken, 'GetChapterTitles', {
          cascadeId,
          ranges: [{ startStepIndex: 0, endStepIndexExclusive: 4 }],
        })
      );
      const chapters = chaptersRes.chapters ?? [];
      if (chapters.length === 0 || !chapters[0].title) {
        throw new Error(`GetChapterTitles returned no titled chapter: ${JSON.stringify(chaptersRes)}`);
      }

      const settingsMarker = `e2e-${Date.now()}`;
      assertOkRpc(
        'SetUserSettings',
        await rpcCall(host, port1, csrfToken, 'SetUserSettings', {
          userSettings: { lastSelectedModelName: 'gemini-helium-low', e2eMarker: settingsMarker },
        })
      );

      report.checks.projectId = projectId;
      report.checks.cascadeId = cascadeId;
      report.checks.turnsBeforeRestart = turns.length;
      report.checks.chaptersBeforeRestart = chapters.length;

      // 4. Restart server against the SAME dataDir and verify state.json persistence
      //    and clean shutdown of any persistent ACP child process.
      await stopChild(child);
      child = null;

      if (opts.liveModel && expectedProvider === 'agy-acp' && liveAcpPid > 0) {
        const reaped = await waitForPidExit(liveAcpPid, 3000);
        if (!reaped) {
          throw new Error(`Persistent ACP child PID ${liveAcpPid} is still alive after server shutdown`);
        }
        report.checks.liveAcpChildReaped = true;
      }

      const statePath = path.join(dataDir, 'state.json');
      if (!fs.existsSync(statePath)) {
        throw new Error(`Expected state.json to exist at ${statePath}`);
      }
      if (opts.liveModel && hasAgyDir) {
        const persistedState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        const persistedConvId = persistedState?.trajectories?.[cascadeId]?.agyConversationId ?? '';
        if (!persistedConvId || persistedConvId !== expectedAgyConvId) {
          throw new Error(
            `state.json did not preserve agyConversationId for ${cascadeId}: expected ${expectedAgyConvId}, got ${persistedConvId}`
          );
        }
        report.checks.liveAgyConversationIdPersisted = true;
      }

      const port2 = await getFreePort();
      const s2 = await spawnServer(serverBin, host, port2, webDir, dataDir, csrfToken);
      child = s2.child;

      const listedAfter = assertOkRpc(
        'ListProjects[after-restart]',
        await rpcCall(host, port2, csrfToken, 'ListProjects', {})
      );
      if (!Array.isArray(listedAfter.projectIds) || !listedAfter.projectIds.includes(projectId)) {
        throw new Error(`Project ${projectId} did NOT survive restart: ${JSON.stringify(listedAfter)}`);
      }

      const trajAfter = assertOkRpc(
        'GetCascadeTrajectory[after-restart]',
        await rpcCall(host, port2, csrfToken, 'GetCascadeTrajectory', { cascadeId })
      );
      const stepsAfter = trajAfter.trajectory?.steps ?? [];
      if (stepsAfter.length < 4) {
        throw new Error(`Cascade ${cascadeId} expected >=4 steps after restart, got ${stepsAfter.length}`);
      }

      const turnsAfter = assertOkRpc(
        'GetTrajectoryTurns[after-restart]',
        await rpcCall(host, port2, csrfToken, 'GetTrajectoryTurns', { cascadeId })
      );
      if ((turnsAfter.turns ?? []).length < 2) {
        throw new Error(`Turns did NOT survive restart: ${JSON.stringify(turnsAfter)}`);
      }

      const settingsAfter = assertOkRpc(
        'GetUserSettings[after-restart]',
        await rpcCall(host, port2, csrfToken, 'GetUserSettings', {})
      );
      if (settingsAfter.userSettings?.e2eMarker !== settingsMarker) {
        throw new Error(
          `Settings marker did NOT survive restart: expected ${settingsMarker}, got ${JSON.stringify(settingsAfter.userSettings)}`
        );
      }

      report.checks.stateJsonPersisted = true;
      report.checks.restartAddr = `${host}:${port2}`;
      report.checks.projectSurvivedRestart = true;
      report.checks.stepsAfterRestart = stepsAfter.length;
      report.checks.turnsAfterRestart = (turnsAfter.turns ?? []).length;
      report.checks.settingsSurvivedRestart = true;
    }

    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (ws) ws.close();
    await stopChild(child);
    if (ownsDataDir && dataDir) {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

async function runForeground(opts) {
  const isExternalServer = Boolean(opts.serverBin);
  let serverBin = '';
  if (isExternalServer) {
    serverBin = resolveExternalServerBinary(opts.serverBin);
    console.log(`[run-standalone] Using external server binary: ${serverBin}`);
  }

  const webDir = ensureWebDir(opts.mode);
  const tmpDir = isExternalServer ? '' : fs.mkdtempSync(path.join(os.tmpdir(), 'ag-standalone-bin-'));
  const dataDir = opts.dataDir || DEFAULT_DATA_DIR;
  fs.mkdirSync(dataDir, { recursive: true });
  const csrfToken = opts.csrfToken || crypto.randomBytes(16).toString('hex');
  const addr = opts.addr || `127.0.0.1:${opts.port || 8765}`;

  if (!isExternalServer) {
    serverBin = buildServerBinary(tmpDir);
  }
  const url = `http://${addr}/`;
  console.log(`[run-standalone] mode=${opts.mode}`);
  console.log(`[run-standalone] web-bundle=${webDir}`);
  console.log(`[run-standalone] data-dir=${dataDir}`);
  console.log(`[run-standalone] url=${url}`);
  console.log(`[run-standalone] csrf-token=${csrfToken}`);

  const child = spawn(
    serverBin,
    buildServerArgs(addr, webDir, dataDir, csrfToken),
    { stdio: 'inherit', env: buildServerEnv() }
  );

  const cleanup = () => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
  const forwardSignal = (sig) => {
    try {
      child.kill(sig);
    } catch {}
  };
  process.on('SIGINT', () => forwardSignal('SIGINT'));
  process.on('SIGTERM', () => forwardSignal('SIGTERM'));

  await new Promise((resolve, reject) => {
    child.on('error', (err) => {
      cleanup();
      reject(err);
    });
    child.on('exit', (code, signal) => {
      cleanup();
      if (signal) process.exit(0);
      if (code && code !== 0) process.exit(code);
      resolve();
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.check) {
    await runCheck(opts);
  } else {
    await runForeground(opts);
  }
}

main().catch((err) => {
  console.error(`[run-standalone] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
