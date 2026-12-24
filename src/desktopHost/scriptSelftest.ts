/**
 * @fileoverview The sandbox gate of script mode (rt-security #1903 P3 i):
 * before the Hub advertises supports_script it runs `agy-desktop-script
 * selftest` once per binary (cached by its SHA-256) and requires every
 * probe to be denied after the child's lockdown. A macOS update that
 * loosens the pure-computation profile then turns script mode off instead
 * of running unconfined JavaScript.
 */
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';

export interface ScriptSelftestRunResult {
  code: number | null;
  stdout: string;
}

export type ScriptSelftestRunner = (
  binaryPath: string,
) => Promise<ScriptSelftestRunResult>;

export interface ScriptSandboxVerifiedOptions {
  run?: ScriptSelftestRunner;
  log?: (msg: string) => void;
}

/** How many probes the selftest reports (desktop-script/main.swift). */
export const SELFTEST_PROBES = 9;
const SELFTEST_TIMEOUT_MS = 15000;
const MAX_SELFTEST_OUTPUT = 64 * 1024;

/**
 * Whether the selftest's last stdout line shows a locked-down child: every
 * probe denied (non-zero), network-outbound denied, no inherited descriptor,
 * no foreign environment, and JavaScript working with frozen intrinsics
 * and no WebAssembly.
 */
export function selftestPassed(stdout: string): boolean {
  const lines = stdout.trim().split('\n');
  let rep: Record<string, unknown> | null;
  try {
    rep = JSON.parse(lines[lines.length - 1] ?? '') as Record<
      string,
      unknown
    > | null;
  } catch (_e) {
    return false;
  }
  if (!rep || typeof rep !== 'object') {
    return false;
  }
  const probes = rep['probes'];
  if (!probes || typeof probes !== 'object' || Array.isArray(probes)) {
    return false;
  }
  const values = Object.values(probes as Record<string, unknown>);
  if (
    values.length < SELFTEST_PROBES ||
    !values.every((v) => typeof v === 'number' && v !== 0)
  ) {
    return false;
  }
  const fds = rep['fds_open_after_close'];
  if (
    rep['network_outbound_denied'] !== true ||
    !Array.isArray(fds) ||
    fds.length !== 0 ||
    rep['env_foreign'] !== 0
  ) {
    return false;
  }
  let js: Record<string, unknown> | null;
  try {
    js = JSON.parse(String(rep['js'] ?? '')) as Record<string, unknown> | null;
  } catch (_e) {
    return false;
  }
  return (
    !!js &&
    js['frozen_object_prototype'] === true &&
    js['frozen_global'] === true &&
    js['strict_write_throws'] === true &&
    js['wasm_absent'] === true
  );
}

const defaultRun: ScriptSelftestRunner = (binaryPath) =>
  new Promise<ScriptSelftestRunResult>((resolve) => {
    let stdout = '';
    let settled = false;
    const done = (code: number | null): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout });
      }
    };
    let child;
    try {
      // Like a script run: no arguments but the mode, an empty environment.
      child = spawn(binaryPath, ['selftest'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        env: {},
      });
    } catch (_e) {
      resolve({ code: null, stdout: '' });
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done(null);
    }, SELFTEST_TIMEOUT_MS);
    child.stdout?.on('data', (d: Buffer) => {
      if (stdout.length < MAX_SELFTEST_OUTPUT) {
        stdout += d.toString('utf8');
      }
    });
    child.on('error', () => done(null));
    child.on('close', (code) => done(code));
  });

/** Verdicts by binary SHA-256, for the life of the process. */
const verdicts = new Map<string, Promise<boolean>>();

/**
 * Runs the selftest of the binary at `binaryPath` (once per content hash)
 * and resolves whether it passed. Never rejects: any failure is false.
 */
export function scriptSandboxVerified(
  binaryPath: string,
  o: ScriptSandboxVerifiedOptions = {},
): Promise<boolean> {
  let hash: string;
  try {
    hash = createHash('sha256')
      .update(fs.readFileSync(binaryPath))
      .digest('hex');
  } catch (_e) {
    return Promise.resolve(false);
  }
  const cached = verdicts.get(hash);
  if (cached) {
    return cached;
  }
  const v = (o.run ?? defaultRun)(binaryPath).then(
    ({ code, stdout }) => {
      const ok = code === 0 && selftestPassed(stdout);
      o.log?.(
        `[ComputerUse] script sandbox selftest ${ok ? 'passed' : 'FAILED'} sha=${hash.slice(0, 12)} exit=${String(code)}`,
      );
      return ok;
    },
    () => false,
  );
  verdicts.set(hash, v);
  return v;
}

/** Test hook: forget the cached verdicts. */
export function resetScriptSandboxVerdicts(): void {
  verdicts.clear();
}
