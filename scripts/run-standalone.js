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
const HEARTBEAT_PATH = '/exa.language_server_pb.LanguageServerService/Heartbeat';

function parseArgs(argv) {
  const opts = {
    mode: 'bundle',
    addr: '',
    port: 0,
    dataDir: '',
    csrfToken: '',
    check: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--check') {
      opts.check = true;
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
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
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
      '  --check                Run self-check on ephemeral port and exit 0',
      '  --help                 Show this help',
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

function httpRequest({ host, port, method, reqPath, headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: host,
        port,
        method,
        path: reqPath,
        headers,
        timeout: 5000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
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

async function waitForServer(host, port, child, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited prematurely with code ${child.exitCode}`);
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

async function runCheck(opts) {
  const webDir = ensureWebDir(opts.mode);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-standalone-'));
  const dataDir = opts.dataDir || path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const csrfToken = opts.csrfToken || crypto.randomBytes(16).toString('hex');

  let child = null;
  try {
    const serverBin = buildServerBinary(tmpDir);
    const port = await getFreePort();
    const host = '127.0.0.1';
    const addr = `${host}:${port}`;

    child = spawn(
      serverBin,
      ['--addr', addr, '--web-bundle', webDir, '--data-dir', dataDir, '--csrf-token', csrfToken],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    let stderrBuf = '';
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    const indexRes = await waitForServer(host, port, child);
    if (indexRes.status !== 200) {
      throw new Error(`GET / returned HTTP ${indexRes.status}`);
    }
    if (!indexRes.body.includes('__APP_CONFIG__')) {
      throw new Error('GET / response missing window.__APP_CONFIG__ injection');
    }
    if (!indexRes.body.includes(csrfToken)) {
      throw new Error('GET / injected __APP_CONFIG__ missing expected CSRF token');
    }

    const mainJsRes = await httpRequest({ host, port, method: 'GET', reqPath: '/main.js' });
    if (mainJsRes.status !== 200 || mainJsRes.body.length === 0) {
      throw new Error(`GET /main.js failed: status=${mainJsRes.status}, bytes=${mainJsRes.body.length}`);
    }

    const unauthRes = await httpRequest({
      host,
      port,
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

    const authRes = await httpRequest({
      host,
      port,
      method: 'POST',
      reqPath: HEARTBEAT_PATH,
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-codeium-csrf-token': csrfToken,
      },
      body: '{}',
    });
    if (authRes.status !== 200) {
      throw new Error(`Authenticated Heartbeat expected 200, got ${authRes.status}: ${authRes.body}\n${stderrBuf}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: opts.mode,
          webDir,
          addr,
          checks: {
            indexHtmlStatus: indexRes.status,
            appConfigInjected: true,
            mainJsStatus: mainJsRes.status,
            mainJsBytes: mainJsRes.body.length,
            csrfRejectStatus: unauthRes.status,
            heartbeatAuthStatus: authRes.status,
          },
        },
        null,
        2
      )
    );
  } finally {
    await stopChild(child);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runForeground(opts) {
  const webDir = ensureWebDir(opts.mode);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-standalone-bin-'));
  const dataDir = opts.dataDir || DEFAULT_DATA_DIR;
  fs.mkdirSync(dataDir, { recursive: true });
  const csrfToken = opts.csrfToken || crypto.randomBytes(16).toString('hex');
  const addr = opts.addr || `127.0.0.1:${opts.port || 8765}`;

  const serverBin = buildServerBinary(tmpDir);
  const url = `http://${addr}/`;
  console.log(`[run-standalone] mode=${opts.mode}`);
  console.log(`[run-standalone] web-bundle=${webDir}`);
  console.log(`[run-standalone] data-dir=${dataDir}`);
  console.log(`[run-standalone] url=${url}`);
  console.log(`[run-standalone] csrf-token=${csrfToken}`);

  const child = spawn(
    serverBin,
    ['--addr', addr, '--web-bundle', webDir, '--data-dir', dataDir, '--csrf-token', csrfToken],
    { stdio: 'inherit' }
  );

  const cleanup = () => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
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
