#!/usr/bin/env node
/**
 * Unified zero-Python verification harness for all 6 reconstructed native
 * components under /Users/mac/antigravity/native/, plus:
 *   - live Swift (agy-desktop-helper fd 3) -> Go (agy-desktop-rtc recordReader)
 *     AGYF binary pipe interop check (linking the real desktoprtc/frames.go)
 *   - scripts/extract-web-bundle.js --list-only CRC verification
 *
 * All temporary compiled binaries and Go harness files live inside os.tmpdir()
 * and are removed unconditionally in the finally block.
 *
 * Usage:
 *   node native/verify-all.mjs [--skip-ls] [--json]
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const NATIVE_DIR = path.dirname(__filename);
const REPO_ROOT = path.dirname(NATIVE_DIR);

const ARGS = new Set(process.argv.slice(2));
const SKIP_LS = ARGS.has('--skip-ls');
const JSON_MODE = ARGS.has('--json');

const EXPECTED_BOOTSTRAP_BYTES = 93780;
const EXPECTED_BOOTSTRAP_SHA256 = '288cebfdf81802a3ea853fcf7f4ff59031c69bf155a6bc95aa8ebe656250cb4e';
const EXPECTED_SKYLIGHT_SYMBOLS = [
  'SLSMainConnectionID',
  'SLSGetActiveSpace',
  'SLSCopyManagedDisplaySpaces',
  'SLSCopySpacesForWindows',
  'SLSMoveWindowsToManagedSpace',
];
const HELPER_FRAMEWORKS = [
  'AppKit',
  'ApplicationServices',
  'Carbon',
  'CoreGraphics',
  'CoreMedia',
  'CoreServices',
  'CoreVideo',
  'Foundation',
  'IOKit',
  'Metal',
  'QuartzCore',
  'ScreenCaptureKit',
  'Security',
  'VideoToolbox',
];

function runCmd(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    env: opts.env ?? process.env,
    input: opts.input,
    encoding: opts.encoding ?? 'utf8',
    timeout: opts.timeout ?? 120_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error ?? null,
  };
}

function assert(cond, msg) {
  if (!cond) {
    throw new Error(msg);
  }
}

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function findNodeIncludeDir() {
  const execDir = path.dirname(process.execPath);
  const candidate = path.resolve(execDir, '..', 'include', 'node');
  if (fs.existsSync(path.join(candidate, 'node_api.h'))) {
    return candidate;
  }
  throw new Error(`node_api.h not found at ${candidate}`);
}

function makeResult(name, status, elapsedMs, metrics, detail = '') {
  return { name, status, elapsedMs: Math.round(elapsedMs), metrics, detail };
}

async function runCheck(name, fn) {
  const t0 = performance.now();
  try {
    const { metrics, detail } = await fn();
    return makeResult(name, 'PASS', performance.now() - t0, metrics ?? '', detail ?? '');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return makeResult(name, 'FAIL', performance.now() - t0, '', detail);
  }
}

// ---------------------------------------------------------------------------
// 1. hub_window_space (clang native addon + Node load)
// ---------------------------------------------------------------------------
async function verifyHubWindowSpace(tmpDir) {
  const dir = path.join(NATIVE_DIR, 'hub_window_space');
  const src = path.join(dir, 'hub_window_space.c');
  const out = path.join(tmpDir, 'hub_window_space.node');
  const nodeInclude = findNodeIncludeDir();

  const build = runCmd('clang', [
    '-O2', '-Wall', '-Wextra', '-fPIC',
    `-I${nodeInclude}`,
    '-bundle', '-undefined', 'dynamic_lookup',
    '-framework', 'CoreFoundation',
    '-framework', 'CoreGraphics',
    '-o', out,
    src,
  ], { cwd: dir });
  assert(build.status === 0, `clang failed (rc=${build.status}): ${build.stderr.trim()}`);

  const nm = runCmd('nm', ['-gU', out]);
  assert(nm.status === 0, `nm failed (rc=${nm.status}): ${nm.stderr.trim()}`);
  assert(nm.stdout.includes('_napi_register_module_v1'), 'missing _napi_register_module_v1 export');
  assert(nm.stdout.includes('_node_api_module_get_api_version_v1'), 'missing _node_api_module_get_api_version_v1 export');

  const probeScript = [
    'const mod = require(process.argv[1]);',
    'const syms = mod.disclosedSymbols();',
    'const avail = mod.isAvailable();',
    'const activeSpaceId = mod.getActiveSpaceId();',
    'const managed = mod.getManagedSpaces();',
    'const badWin = mod.getWindowSpaceIds(0);',
    'const badMove = mod.moveOwnWindowToSpace(0, 1);',
    'console.log(JSON.stringify({ avail, syms, activeSpaceId, displays: managed.length, badWinLen: Array.isArray(badWin) ? badWin.length : -1, badMove }));',
  ].join('\n');

  const load = runCmd(process.execPath, ['-e', probeScript, out]);
  assert(load.status === 0, `node addon load failed (rc=${load.status}): ${load.stderr.trim()}`);
  const info = JSON.parse(load.stdout.trim());

  assert(typeof info.avail === 'boolean', 'isAvailable() did not return boolean');
  assert(Array.isArray(info.syms) && info.syms.length === EXPECTED_SKYLIGHT_SYMBOLS.length, `unexpected disclosedSymbols: ${JSON.stringify(info.syms)}`);
  for (const sym of EXPECTED_SKYLIGHT_SYMBOLS) {
    assert(info.syms.includes(sym), `missing SkyLight symbol ${sym}`);
  }
  assert(Number.isInteger(info.activeSpaceId) && info.activeSpaceId >= 0, `invalid activeSpaceId: ${info.activeSpaceId}`);
  assert(Number.isInteger(info.displays) && info.displays >= 0, `invalid displays count: ${info.displays}`);
  assert(info.badWinLen === 0, `expected empty array for getWindowSpaceIds(0), got length ${info.badWinLen}`);
  assert(info.badMove && info.badMove.ok === false && info.badMove.verified === false && info.badMove.reason === 'invalid_args', `unexpected badMove: ${JSON.stringify(info.badMove)}`);

  const stat = fs.statSync(out);
  return {
    metrics: `size=${stat.size}B avail=${info.avail} syms=${info.syms.length} activeSpace=${info.activeSpaceId} displays=${info.displays}`,
  };
}

// ---------------------------------------------------------------------------
// 2. cable_ble_scanner (swiftc -O + Mach-O arm64 check)
// ---------------------------------------------------------------------------
async function verifyCableBleScanner(tmpDir) {
  const dir = path.join(NATIVE_DIR, 'cable_ble_scanner');
  const src = path.join(dir, 'main.swift');
  const out = path.join(tmpDir, 'cable_ble_scanner');

  const build = runCmd('swiftc', [
    '-O', src,
    '-framework', 'CoreBluetooth',
    '-framework', 'Foundation',
    '-o', out,
  ], { cwd: dir });
  assert(build.status === 0, `swiftc failed (rc=${build.status}): ${build.stderr.trim()}`);

  const fileCmd = runCmd('file', [out]);
  assert(fileCmd.status === 0 && fileCmd.stdout.includes('Mach-O 64-bit executable arm64'), `unexpected binary format: ${fileCmd.stdout.trim()}`);

  const nm = runCmd('nm', [out]);
  assert(nm.status === 0, `nm failed (rc=${nm.status})`);
  assert(nm.stdout.includes('CableBleScanner'), 'missing CableBleScanner symbol');

  const stat = fs.statSync(out);
  return {
    metrics: `size=${stat.size}B arch=arm64 (skipped live BLE scan to avoid TCC prompt)`,
  };
}

// ---------------------------------------------------------------------------
// 3. agy-desktop-script (bootstrap.js + Swift Seatbelt Runner + selftest)
// ---------------------------------------------------------------------------
async function verifyDesktopScript(tmpDir) {
  const dir = path.join(NATIVE_DIR, 'agy-desktop-script');
  const bootstrapPath = path.join(dir, 'bootstrap.js');
  const src = path.join(dir, 'main.swift');
  const out = path.join(tmpDir, 'agy-desktop-script');

  const syntax = runCmd(process.execPath, ['--check', bootstrapPath]);
  assert(syntax.status === 0, `bootstrap.js syntax check failed: ${syntax.stderr.trim()}`);

  const bStat = fs.statSync(bootstrapPath);
  const bSha = sha256File(bootstrapPath);
  assert(bStat.size === EXPECTED_BOOTSTRAP_BYTES, `bootstrap.js size ${bStat.size} != ${EXPECTED_BOOTSTRAP_BYTES}`);
  assert(bSha === EXPECTED_BOOTSTRAP_SHA256, `bootstrap.js sha256 mismatch: ${bSha}`);

  const build = runCmd('swiftc', [
    '-O', src,
    '-framework', 'JavaScriptCore',
    '-framework', 'Foundation',
    '-o', out,
  ], { cwd: dir });
  assert(build.status === 0, `swiftc failed (rc=${build.status}): ${build.stderr.trim()}`);

  const selfTest = runCmd(out, ['selftest', '--bootstrap', bootstrapPath], { cwd: dir, timeout: 30_000 });
  assert(selfTest.status === 0, `selftest failed (rc=${selfTest.status}): ${selfTest.stderr.trim()}`);

  const report = JSON.parse(selfTest.stdout.trim());
  assert(report.selftest === true, 'selftest field is not true');
  assert(report.network_outbound_denied === true, 'network_outbound_denied is not true');
  assert(report.env_foreign === 0, `expected env_foreign=0, got ${report.env_foreign}`);
  assert(report.policy_denied && report.policy_denied['file-write*'] === true, 'file-write* not denied by Seatbelt');
  assert(report.policy_denied['process-fork'] === true, 'process-fork not denied by Seatbelt');

  const jsReport = JSON.parse(report.js);
  assert(jsReport.collator === -1, `unexpected collator: ${jsReport.collator}`);
  assert(jsReport.unicode_regex === true, 'unicode_regex failed');
  assert(jsReport.frozen_object_prototype === true, 'frozen_object_prototype failed');
  assert(jsReport.frozen_global === true, 'frozen_global failed');
  assert(jsReport.wasm_absent === true, 'wasm_absent failed');
  assert(jsReport.strict_write_throws === true, 'strict_write_throws failed');

  const deniedCount = Object.values(report.policy_denied).filter(Boolean).length;
  const totalPolicies = Object.keys(report.policy_denied).length;
  const stat = fs.statSync(out);
  return {
    metrics: `size=${stat.size}B bootstrap=${bStat.size}B denied=${deniedCount}/${totalPolicies} envForeign=${report.env_foreign} jsOK=true`,
  };
}

// ---------------------------------------------------------------------------
// 4. agy-desktop-rtc (Go + pion/webrtc/v4)
// ---------------------------------------------------------------------------
async function verifyDesktopRtc(tmpDir) {
  const dir = path.join(NATIVE_DIR, 'agy-desktop-rtc');
  const out = path.join(tmpDir, 'agy-desktop-rtc');

  const vet = runCmd('go', ['vet', './...'], { cwd: dir });
  assert(vet.status === 0, `go vet failed (rc=${vet.status}): ${vet.stderr.trim()}`);

  const build = runCmd('go', ['build', '-o', out, './cmd/agy-desktop-rtc'], { cwd: dir });
  assert(build.status === 0, `go build failed (rc=${build.status}): ${build.stderr.trim()}`);

  const test = runCmd('go', ['test', '-race', './...'], { cwd: dir });
  assert(test.status === 0, `go test -race failed (rc=${test.status}): ${test.stdout}${test.stderr}`);

  const neg = runCmd(out, [], { cwd: dir });
  assert(neg.status === 2, `expected rc=2 for missing subcommand, got ${neg.status}`);
  assert(neg.stderr.includes('usage: agy-desktop-rtc serve'), `unexpected usage output: ${neg.stderr.trim()}`);

  const stat = fs.statSync(out);
  return {
    metrics: `size=${stat.size}B vet=OK test-race=OK negCli=rc2`,
  };
}

// ---------------------------------------------------------------------------
// 5. agy-desktop-helper (Swift + EnergyGlow.metal + FramePipe + VideoToolbox)
// ---------------------------------------------------------------------------
async function verifyDesktopHelper(tmpDir) {
  const dir = path.join(NATIVE_DIR, 'agy-desktop-helper');
  const sourcesDir = path.join(dir, 'Sources');
  const swiftFiles = fs.readdirSync(sourcesDir)
    .filter((f) => f.endsWith('.swift'))
    .sort()
    .map((f) => path.join(sourcesDir, f));
  assert(swiftFiles.length === 9, `expected 9 Swift files in Sources/, found ${swiftFiles.length}`);

  let fatalCount = 0;
  for (const file of swiftFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const matches = content.match(/\bfatalError\b/g);
    if (matches) fatalCount += matches.length;
  }
  assert(fatalCount === 0, `found ${fatalCount} fatalError placeholder(s) in Sources/*.swift`);

  const out = path.join(tmpDir, 'agy-desktop-helper');
  const fwArgs = HELPER_FRAMEWORKS.flatMap((fw) => ['-framework', fw]);
  const build = runCmd('swiftc', [
    '-O',
    '-target', 'arm64-apple-macosx13.0',
    ...swiftFiles,
    ...fwArgs,
    '-o', out,
  ], { cwd: dir, timeout: 180_000 });
  assert(build.status === 0, `swiftc failed (rc=${build.status}): ${build.stderr.trim()}`);

  const probe = runCmd(out, ['probe', '--no-tcc'], { cwd: dir });
  assert(probe.status === 0, `probe --no-tcc failed (rc=${probe.status}): ${probe.stderr.trim()}`);
  const probeJson = JSON.parse(probe.stdout.trim());
  assert(probeJson.ok === true, `probe ok != true: ${probe.stdout.trim()}`);
  assert(probeJson.frame_pipe_fd === 3, `expected frame_pipe_fd=3, got ${probeJson.frame_pipe_fd}`);
  assert(probeJson.energy_glow_shader_available === true, 'energy_glow_shader_available != true');
  assert(probeJson.energy_glow_compiled === true, 'energy_glow_compiled != true');

  const serveInput = [
    { id: 1, op: 'ping' },
    { id: 2, op: 'discover_apps', query: 'TextEdit' },
    { id: 3, op: 'check_gate', bundle_id: 'com.1password.1password' },
    { id: 4, op: 'check_gate', bundle_id: 'com.apple.TextEdit' },
    { id: 5, op: 'preview_op', sub_op: 'encode_test', width: 320, height: 180 },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n';

  const serve = runCmd(out, ['serve'], { cwd: dir, input: serveInput, timeout: 30_000 });
  assert(serve.status === 0, `serve failed (rc=${serve.status}): ${serve.stderr.trim()}`);
  const lines = serve.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert(lines.length === 5, `expected 5 serve responses, got ${lines.length}`);
  const byId = new Map(lines.map((r) => [r.id, r]));

  assert(byId.get(1)?.ok === true && byId.get(1)?.result?.pong === true, 'ping failed');
  assert(byId.get(2)?.ok === true && byId.get(2)?.result?.count >= 1, 'discover_apps TextEdit failed');
  assert(byId.get(3)?.ok === true && byId.get(3)?.result?.allowed === false && byId.get(3)?.result?.denied === true, 'check_gate 1password did not deny');
  assert(byId.get(4)?.ok === true && byId.get(4)?.result?.allowed === true && byId.get(4)?.result?.denied === false, 'check_gate TextEdit did not allow');
  const enc = byId.get(5)?.result;
  assert(byId.get(5)?.ok === true && enc?.encoded_bytes > 0 && enc?.is_keyframe === true, `encode_test failed: ${JSON.stringify(byId.get(5))}`);

  const neg = runCmd(out, ['perm-guide', '--pane', 'bogus'], { cwd: dir });
  assert(neg.status === 2, `expected perm-guide --pane bogus rc=2, got ${neg.status}`);

  const stat = fs.statSync(out);
  return {
    helperBin: out,
    metrics: `size=${stat.size}B fatalError=0 metal=${probeJson.metal_device} h264=${enc.encoded_bytes}B`,
  };
}

// ---------------------------------------------------------------------------
// 6. LIVE Swift (agy-desktop-helper fd 3) -> Go (agy-desktop-rtc recordReader)
//    Zero duplicated parser: symlinks real desktoprtc/frames.go into os.tmpdir().
// ---------------------------------------------------------------------------
async function verifySwiftGoAgyfInterop(tmpDir, helperBin) {
  assert(helperBin && fs.existsSync(helperBin), 'agy-desktop-helper binary was not built');

  const harnessDir = path.join(tmpDir, 'agyf-interop');
  const pkgDir = path.join(harnessDir, 'desktoprtc');
  fs.mkdirSync(pkgDir, { recursive: true });

  const realFramesGo = path.join(NATIVE_DIR, 'agy-desktop-rtc', 'desktoprtc', 'frames.go');
  fs.symlinkSync(realFramesGo, path.join(pkgDir, 'frames.go'));

  fs.writeFileSync(path.join(harnessDir, 'go.mod'), 'module agyfinterop\n\ngo 1.24\n');
  fs.writeFileSync(
    path.join(pkgDir, 'interop_bridge.go'),
    [
      'package desktoprtc',
      '',
      'import (',
      '\t"bytes"',
      '\t"errors"',
      '\t"io"',
      ')',
      '',
      'type InteropFrame struct {',
      '\tSessionID  string `json:"session_id"`',
      '\tSlot       int    `json:"slot"`',
      '\tTsMs       int64  `json:"ts_ms"`',
      '\tKey        bool   `json:"key"`',
      '\tPayloadLen int    `json:"payload_len"`',
      '\tPayloadHex string `json:"payload_hex_prefix"`',
      '}',
      '',
      'type InteropResult struct {',
      '\tRawBytes int            `json:"raw_bytes"`',
      '\tFrames   []InteropFrame `json:"frames"`',
      '\tEOF      bool           `json:"eof"`',
      '\tError    string         `json:"error,omitempty"`',
      '}',
      '',
      'func DecodeStream(r io.Reader) InteropResult {',
      '\traw, readErr := io.ReadAll(r)',
      '\tres := InteropResult{RawBytes: len(raw), Frames: []InteropFrame{}}',
      '\tif readErr != nil {',
      '\t\tres.Error = "read_all: " + readErr.Error()',
      '\t\treturn res',
      '\t}',
      '\trr := newRecordReader(bytes.NewReader(raw))',
      '\tfor {',
      '\t\trec, err := rr.next()',
      '\t\tif err != nil {',
      '\t\t\tif errors.Is(err, io.EOF) {',
      '\t\t\t\tres.EOF = true',
      '\t\t\t} else {',
      '\t\t\t\tres.Error = err.Error()',
      '\t\t\t}',
      '\t\t\treturn res',
      '\t\t}',
      '\t\tslot := -1',
      '\t\tif rec.hdr.Slot != nil {',
      '\t\t\tslot = *rec.hdr.Slot',
      '\t\t}',
      '\t\tprefix := rec.payload',
      '\t\tif len(prefix) > 16 {',
      '\t\t\tprefix = prefix[:16]',
      '\t\t}',
      '\t\tconst hexDigits = "0123456789abcdef"',
      '\t\thexBuf := make([]byte, len(prefix)*2)',
      '\t\tfor i, b := range prefix {',
      '\t\t\thexBuf[i*2] = hexDigits[b>>4]',
      '\t\t\thexBuf[i*2+1] = hexDigits[b&0x0f]',
      '\t\t}',
      '\t\tres.Frames = append(res.Frames, InteropFrame{',
      '\t\t\tSessionID:  rec.hdr.SessionID,',
      '\t\t\tSlot:       slot,',
      '\t\t\tTsMs:       rec.hdr.TsMs,',
      '\t\t\tKey:        rec.hdr.Key,',
      '\t\t\tPayloadLen: len(rec.payload),',
      '\t\t\tPayloadHex: string(hexBuf),',
      '\t\t})',
      '\t}',
      '}',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(harnessDir, 'main.go'),
    [
      'package main',
      '',
      'import (',
      '\t"encoding/json"',
      '\t"os"',
      '',
      '\t"agyfinterop/desktoprtc"',
      ')',
      '',
      'func main() {',
      '\tres := desktoprtc.DecodeStream(os.Stdin)',
      '\t_ = json.NewEncoder(os.Stdout).Encode(res)',
      '\tif res.Error != "" || len(res.Frames) == 0 || !res.EOF {',
      '\t\tos.Exit(1)',
      '\t}',
      '}',
      '',
    ].join('\n'),
  );

  const goBin = path.join(harnessDir, 'agyf-reader');
  const goBuild = runCmd('go', ['build', '-o', goBin, '.'], { cwd: harnessDir });
  assert(goBuild.status === 0, `go interop harness build failed: ${goBuild.stderr.trim()}`);

  const expectedSession1 = '0123456789abcdef0123456789abcdef';
  const expectedSession2 = 'fedcba9876543210fedcba9876543210';

  // Live pipe: Swift helper fd 3 -> Go harness stdin
  const { goOut, goCode, swiftOut, swiftErr, swiftCode } = await new Promise((resolve, reject) => {
    const goProc = spawn(goBin, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let gOut = '';
    let gErr = '';
    goProc.stdout.on('data', (d) => { gOut += d.toString('utf8'); });
    goProc.stderr.on('data', (d) => { gErr += d.toString('utf8'); });

    const swiftProc = spawn(helperBin, ['serve'], {
      cwd: path.join(NATIVE_DIR, 'agy-desktop-helper'),
      stdio: ['pipe', 'pipe', 'pipe', goProc.stdin],
    });
    let sOut = '';
    let sErr = '';
    swiftProc.stdout.on('data', (d) => { sOut += d.toString('utf8'); });
    swiftProc.stderr.on('data', (d) => { sErr += d.toString('utf8'); });

    const timer = setTimeout(() => {
      swiftProc.kill('SIGKILL');
      goProc.kill('SIGKILL');
      reject(new Error('live Swift -> Go pipe timed out after 15s'));
    }, 15_000);

    swiftProc.on('error', (err) => {
      clearTimeout(timer);
      goProc.kill('SIGKILL');
      reject(err);
    });
    goProc.on('error', (err) => {
      clearTimeout(timer);
      swiftProc.kill('SIGKILL');
      reject(err);
    });

    let swiftExit = null;
    swiftProc.on('close', (code) => {
      swiftExit = code;
      // Parent also holds a ref to goProc.stdin; close it so Go receives real EOF.
      goProc.stdin.end();
    });
    goProc.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        goOut: gOut,
        goErr: gErr,
        goCode: code,
        swiftOut: sOut,
        swiftErr: sErr,
        swiftCode: swiftExit,
      });
    });

    const reqs = [
      {
        id: 1,
        op: 'preview_op',
        sub_op: 'frame_pipe_test',
        stream: 'interop-live',
        session_id: expectedSession1,
        slot: 0,
        ts_ms: 1700000000123,
        key: true,
        write_fd3: true,
        payload: 'hello-agyf-interop',
      },
      {
        id: 2,
        op: 'preview_op',
        sub_op: 'frame_pipe_test',
        stream: 'interop-neg',
        session_id: '',
        slot: 0,
        ts_ms: 1700000000200,
        key: false,
        write_fd3: true,
        payload: 'should-be-rejected',
      },
      {
        id: 3,
        op: 'preview_op',
        sub_op: 'encode_test',
        session_id: expectedSession2,
        slot: 1,
        ts_ms: 1700000000456,
        width: 320,
        height: 180,
        write_fd3: true,
      },
    ];
    for (const r of reqs) {
      swiftProc.stdin.write(JSON.stringify(r) + '\n');
    }
    swiftProc.stdin.end();
  });

  assert(swiftCode === 0, `swift helper serve exited rc=${swiftCode}: ${swiftErr.trim()}`);
  const swiftResps = swiftOut.trim().split('\n').map((l) => JSON.parse(l));
  assert(swiftResps.length === 3, `expected 3 swift responses, got ${swiftResps.length}`);
  const rById = new Map(swiftResps.map((r) => [r.id, r]));

  const r1 = rById.get(1);
  assert(r1?.ok === true && r1?.result?.sent_fd3 === true, `frame_pipe_test failed: ${JSON.stringify(r1)}`);
  const r2 = rById.get(2);
  assert(r2?.ok === false, `expected empty session_id to be rejected fail-closed, got ${JSON.stringify(r2)}`);
  const r3 = rById.get(3);
  assert(r3?.ok === true && r3?.result?.sent_fd3 === true && r3?.result?.frames_written_fd3 === 1, `encode_test fd3 write failed: ${JSON.stringify(r3)}`);

  const decoded = JSON.parse(goOut.trim());
  assert(
    goCode === 0 && !decoded.error && decoded.eof === true && decoded.frames.length === 2,
    `AGYF decode failed (goCode=${goCode}, raw=${decoded.raw_bytes}B, frames=${decoded.frames.length}, eof=${decoded.eof}, err="${decoded.error || ''}")`,
  );

  const [f0, f1] = decoded.frames;
  assert(
    f0.session_id === expectedSession1 && f0.slot === 0 && f0.ts_ms === 1700000000123 && f0.key === true && f0.payload_len === 18,
    `unexpected frame[0]: ${JSON.stringify(f0)}`,
  );
  assert(
    f1.session_id === expectedSession2 && f1.slot === 1 && f1.ts_ms === 1700000000456 && f1.key === true && f1.payload_len === r3.result.encoded_bytes && f1.payload_len > 0,
    `unexpected frame[1]: ${JSON.stringify(f1)} (encode_test=${JSON.stringify(r3.result)})`,
  );
  assert(
    f1.payload_hex_prefix.startsWith('00000001'),
    `expected Annex-B H.264 start code 00000001 in frame[1], got ${f1.payload_hex_prefix}`,
  );

  const totalPayload = f0.payload_len + f1.payload_len;
  return {
    metrics: `frames=2 raw=${decoded.raw_bytes}B payload=${totalPayload}B f0=(${f0.session_id.slice(0, 8)}.. s=${f0.slot} ts=${f0.ts_ms} k=${f0.key} ${f0.payload_len}B) f1=(h264 s=${f1.slot} k=${f1.key} ${f1.payload_len}B ${f1.payload_hex_prefix.slice(0, 12)}) negReject=OK eof=true`,
  };
}

// ---------------------------------------------------------------------------
// 7. language_server/server (Go stdlib Connect + /connect-websocket)
// ---------------------------------------------------------------------------
async function verifyLanguageServer(tmpDir) {
  const dir = path.join(NATIVE_DIR, 'language_server', 'server');
  const out = path.join(tmpDir, 'language_server_bin');

  const stray = path.join(dir, 'server');
  assert(!fs.existsSync(stray), `stray binary found at ${stray}`);

  const vet = runCmd('go', ['vet', './...'], { cwd: dir });
  assert(vet.status === 0, `go vet failed (rc=${vet.status}): ${vet.stderr.trim()}`);

  const build = runCmd('go', ['build', '-o', out, '.'], { cwd: dir });
  assert(build.status === 0, `go build failed (rc=${build.status}): ${build.stderr.trim()}`);

  const test = runCmd('go', ['test', '-race', './...'], { cwd: dir });
  assert(test.status === 0, `go test -race failed (rc=${test.status}): ${test.stdout}${test.stderr}`);

  const stat = fs.statSync(out);
  return {
    metrics: `size=${stat.size}B vet=OK test-race=OK strayBin=none`,
  };
}

// ---------------------------------------------------------------------------
// 8. scripts/extract-web-bundle.js --list-only
// ---------------------------------------------------------------------------
async function verifyWebBundleListOnly() {
  const script = path.join(REPO_ROOT, 'scripts', 'extract-web-bundle.js');
  const res = runCmd(process.execPath, [script, '--list-only']);
  assert(res.status === 0, `extract-web-bundle --list-only failed (rc=${res.status}): ${res.stderr.trim()}`);
  const info = JSON.parse(res.stdout);
  const sel = info.selected;
  assert(sel && sel.list_only === true, 'selected.list_only != true');
  assert(sel.crc_failures === 0, `crc_failures=${sel.crc_failures}`);
  assert(sel.crc_verified === sel.files_extracted && sel.files_extracted > 0, `crc mismatch: verified=${sel.crc_verified} extracted=${sel.files_extracted}`);
  return {
    metrics: `entries=${sel.entries_total} files=${sel.files_extracted} crcOK=${sel.crc_verified} crcFail=${sel.crc_failures} zip=${sel.zip_size_bytes}B`,
  };
}

function formatTable(results) {
  const nameW = Math.max(12, ...results.map((r) => r.name.length));
  const lines = [];
  const header = `${'COMPONENT'.padEnd(nameW)}  STATUS   TIME      METRICS / DETAIL`;
  lines.push(header);
  lines.push('-'.repeat(Math.max(header.length, 80)));
  for (const r of results) {
    const info = r.status === 'FAIL' ? r.detail : r.metrics;
    lines.push(`${r.name.padEnd(nameW)}  ${r.status.padEnd(6)}  ${String(r.elapsedMs + 'ms').padStart(7)}  ${info}`);
  }
  return lines.join('\n');
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-verify-all-'));
  const results = [];
  let helperBin = null;

  try {
    results.push(await runCheck('hub_window_space', () => verifyHubWindowSpace(tmpDir)));
    results.push(await runCheck('cable_ble_scanner', () => verifyCableBleScanner(tmpDir)));
    results.push(await runCheck('agy-desktop-script', () => verifyDesktopScript(tmpDir)));
    results.push(await runCheck('agy-desktop-rtc', () => verifyDesktopRtc(tmpDir)));

    const helperRes = await runCheck('agy-desktop-helper', async () => {
      const r = await verifyDesktopHelper(tmpDir);
      helperBin = r.helperBin;
      return r;
    });
    results.push(helperRes);

    results.push(await runCheck('swift-go-agyf-interop', () => verifySwiftGoAgyfInterop(tmpDir, helperBin)));

    if (SKIP_LS) {
      results.push(makeResult('language_server', 'SKIP', 0, '--skip-ls passed'));
    } else {
      results.push(await runCheck('language_server', () => verifyLanguageServer(tmpDir)));
    }

    results.push(await runCheck('extract-web-bundle', () => verifyWebBundleListOnly()));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const failed = results.filter((r) => r.status === 'FAIL');
  const passed = results.filter((r) => r.status === 'PASS');
  const skipped = results.filter((r) => r.status === 'SKIP');

  if (JSON_MODE) {
    console.log(JSON.stringify({
      ok: failed.length === 0,
      passed: passed.length,
      failed: failed.length,
      skipped: skipped.length,
      results,
    }, null, 2));
  } else {
    console.log(formatTable(results));
    console.log(`\nSummary: ${passed.length} PASS, ${failed.length} FAIL, ${skipped.length} SKIP (temp dir cleaned)`);
  }

  process.exitCode = failed.length === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
