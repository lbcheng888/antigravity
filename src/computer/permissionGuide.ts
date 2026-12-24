/**
 * @fileoverview The Hub side of the macOS permission guide: the small native
 * panel (`agy-desktop-helper perm-guide`, desktop-helper/PermGuide.swift)
 * beside System Settings that shows the app to drag into the list (state
 * "add") or the switch to turn on ("enable").
 *
 * Only the permission card's Open click starts it (permissionsIpc.ts), after
 * the pane is open. At most one guide runs: Open on the other pane replaces
 * it, Open on the same pane only updates its state. It is closed (a close
 * line, then EOF on its stdin) when that pane's grant flips on, when the card
 * asks (closePermissionGuide), and on a confirmed Hub quit; the guide also closes itself
 * (its ✕, System Settings gone, Accessibility granted, a 10 min cap). A guide
 * that exits or crashes is gone: it is never restarted.
 */

import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';

export type GuidePane = 'accessibility' | 'screenRecording';
export type GuideState = 'add' | 'enable';

export interface GuideApp {
  bundlePath: string;
  name: string;
}

export interface GuideShowResult {
  guide: 'shown' | 'unavailable';
  appName: string;
}

export interface GuideSpawnOptions {
  env?: NodeJS.ProcessEnv;
}

export type GuideSpawnFn = (
  file: string,
  args: string[],
  opts: GuideSpawnOptions,
) => ChildProcess;

export interface PermissionGuideDeps {
  helperPath: () => string | undefined;
  app: () => GuideApp | undefined;
  fallbackName: () => string;
  env?: () => NodeJS.ProcessEnv | undefined;
  platform?: NodeJS.Platform;
  spawn?: GuideSpawnFn;
  log?: (message: string) => void;
  setTimeout?: (cb: () => void, ms: number) => unknown;
  clearTimeout?: (timer: unknown) => void;
  onQuit?: (cb: () => void) => void;
}

interface GuideRun {
  pane: GuidePane;
  state: GuideState;
  child: ChildProcess;
  closing: boolean;
  killTimer?: unknown;
}

const MAX_NAME_BYTES = 256;
const MAX_PLIST_BYTES = 1024 * 1024;

/**
 * Pure: the outermost `.app` bundle containing `execPath` (the main
 * process's binary, `<X>.app/Contents/MacOS/<X>`), or undefined. Only an
 * absolute path whose components are not empty, "." or ".." (what
 * perm-guide's --app accepts).
 */
export function bundlePathOf(execPath: string): string | undefined {
  if (!execPath.startsWith('/') || execPath.includes('\0')) {
    return undefined;
  }
  const comps = execPath.split('/').slice(1);
  if (comps.some((c) => c === '' || c === '.' || c === '..')) {
    return undefined;
  }
  const i = comps.findIndex(
    (c, k) => c.length > 4 && c.endsWith('.app') && comps[k + 1] === 'Contents',
  );
  return i < 0 ? undefined : '/' + comps.slice(0, i + 1).join('/');
}

function decodeXml(s: string): string {
  return s.replace(
    /&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g,
    (m, e: string) => {
      switch (e) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
      }
      const n = e.startsWith('#x')
        ? parseInt(e.slice(2), 16)
        : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    },
  );
}

/** Trimmed, control characters dropped, at most 256 UTF-8 bytes; or ''. */
function displaySafe(s: string): string {
  // eslint-disable-next-line no-control-regex
  let out = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  // Every code point is at least one UTF-8 byte: cut to MAX_NAME_BYTES code
  // points first, so the byte loop below runs on a short string only.
  if (out.length > MAX_NAME_BYTES) {
    out = Array.from(out).slice(0, MAX_NAME_BYTES).join('');
  }
  while (Buffer.byteLength(out, 'utf8') > MAX_NAME_BYTES) {
    out = Array.from(out).slice(0, -1).join('');
  }
  return out;
}

/**
 * Pure: CFBundleDisplayName, else CFBundleName, from an XML Info.plist (the
 * top-level dict's string values); '' when neither is there or the plist is
 * binary. A minimal read, not a plist parser: no dependency for two keys.
 */
export function bundleNameFromPlist(xml: string): string {
  if (xml.startsWith('bplist')) {
    return '';
  }
  for (const key of ['CFBundleDisplayName', 'CFBundleName']) {
    const m = new RegExp(
      `<key>\\s*${key}\\s*</key>\\s*<string>([^<]*)</string>`,
    ).exec(xml);
    const name = m ? displaySafe(decodeXml(m[1])) : '';
    if (name) {
      return name;
    }
  }
  return '';
}

/**
 * The app to drag into the list, from (execPath, isPackaged):
 * - packaged: the .app containing execPath, named by its Info.plist
 *   (CFBundleDisplayName || CFBundleName), else the bundle's basename
 *   without ".app";
 * - dev: the .app containing execPath (Electron.app, or a renamed copy used
 *   as a throwaway test app), named by its Info.plist like a packaged build,
 *   else "Electron" (what the System Settings list shows for Electron.app).
 * Undefined when execPath isn't inside an .app bundle. `readPlist` returns
 * the Info.plist text or throws (tests fake it).
 */
export function resolveGuideApp(
  execPath: string,
  isPackaged: boolean,
  readPlist: (p: string) => string = readPlistFile,
): GuideApp | undefined {
  const bundlePath = bundlePathOf(execPath);
  if (!bundlePath) {
    return undefined;
  }
  let name = '';
  try {
    name = bundleNameFromPlist(
      readPlist(path.posix.join(bundlePath, 'Contents', 'Info.plist')),
    );
  } catch (_e) {
    name = '';
  }
  return {
    bundlePath,
    name:
      name ||
      (isPackaged
        ? displaySafe(path.posix.basename(bundlePath).replace(/\.app$/, ''))
        : 'Electron'),
  };
}

function readPlistFile(p: string): string {
  const fd = fs.openSync(p, 'r');
  try {
    const buf = Buffer.alloc(MAX_PLIST_BYTES);
    const n = fs.readSync(fd, buf, 0, MAX_PLIST_BYTES, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** How long a closed guide may take to exit before it is killed. */
export const GUIDE_KILL_AFTER_MS = 3000;

const defaultSpawn: GuideSpawnFn = (file, args, o) =>
  spawn(file, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    ...(o.env ? { env: o.env } : {}),
  });

/** One permission guide at a time; see the fileoverview. */
export class PermissionGuide {
  private readonly spawn: GuideSpawnFn;
  private readonly log: (message: string) => void;
  private readonly setTimer: (cb: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  private current: GuideRun | undefined;

  constructor(private readonly deps: PermissionGuideDeps) {
    this.spawn = deps.spawn ?? defaultSpawn;
    this.log = deps.log ?? ((m) => console.log(`[PermGuide] ${m}`));
    this.setTimer = deps.setTimeout ?? ((cb, ms) => setTimeout(cb, ms));
    this.clearTimer =
      deps.clearTimeout ??
      ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    deps.onQuit?.(() => this.close());
  }

  /** The pane whose guide is up, if any (for tests and logs). */
  get pane(): GuidePane | undefined {
    return this.current?.pane;
  }

  private resolveApp(): GuideApp | undefined {
    try {
      return this.deps.app();
    } catch (_e) {
      return undefined;
    }
  }

  /** The app's name in the list (also when no guide can be shown). */
  appName(): string {
    return this.resolveApp()?.name || this.deps.fallbackName();
  }

  /**
   * Shows the guide for `pane` in `state`: updates the running guide of the
   * same pane, else replaces any other guide with a new one.
   */
  show(pane: GuidePane, state: GuideState): GuideShowResult {
    const app = this.resolveApp();
    const appName = app?.name || this.deps.fallbackName();
    const cur = this.current;
    if (cur && cur.pane === pane && !cur.closing) {
      if (cur.state !== state) {
        cur.state = state;
        this.send(cur, { op: 'state', state });
      }
      return { guide: 'shown', appName };
    }
    this.close();
    if ((this.deps.platform ?? process.platform) !== 'darwin' || !app) {
      return { guide: 'unavailable', appName };
    }
    const helper = this.deps.helperPath();
    if (!helper) {
      this.log('helper binary missing; no guide');
      return { guide: 'unavailable', appName };
    }
    let child: ChildProcess;
    try {
      child = this.spawn(
        helper,
        [
          'perm-guide',
          '--pane',
          pane,
          '--app',
          app.bundlePath,
          '--name',
          appName,
          '--state',
          state,
        ],
        { env: this.deps.env?.() },
      );
    } catch (err) {
      this.log(`spawn failed: ${String(err)}`);
      return { guide: 'unavailable', appName };
    }
    const run: GuideRun = { pane, state, child, closing: false };
    this.current = run;
    this.watch(run);
    return { guide: 'shown', appName };
  }

  /** Closes the guide if it is for `pane` (its grant flipped on). */
  setGranted(pane: GuidePane): void {
    if (this.current?.pane === pane) {
      this.close();
    }
  }

  /** Closes the guide, if any: a close line, then EOF on its stdin. */
  close(): void {
    const run = this.current;
    if (!run) {
      return;
    }
    this.current = undefined;
    run.closing = true;
    this.send(run, { op: 'close' });
    try {
      run.child.stdin?.end();
    } catch (_e) {
      // Already gone.
    }
    run.killTimer = this.setTimer(() => {
      try {
        run.child.kill('SIGTERM');
      } catch (_e) {
        // Already gone.
      }
    }, GUIDE_KILL_AFTER_MS);
  }

  private send(run: GuideRun, msg: Record<string, unknown>): void {
    try {
      run.child.stdin?.write(`${JSON.stringify(msg)}\n`);
    } catch (err) {
      this.log(`write failed: ${String(err)}`);
    }
  }

  private watch(run: GuideRun): void {
    const { child } = run;
    // A guide that exited leaves EPIPE on the next write: not a crash here.
    child.stdin?.on('error', () => {});
    const gone = (why: string): void => {
      if (run.killTimer !== undefined) {
        this.clearTimer(run.killTimer);
        run.killTimer = undefined;
      }
      if (this.current === run) {
        this.current = undefined;
        this.log(`guide gone (${why}); not restarting`);
      }
    };
    child.on('exit', (code, signal) =>
      gone(signal ? `signal ${signal}` : `exit ${code}`),
    );
    child.on('error', (err) => gone(`error: ${err.message}`));
    if (child.stdout) {
      readline
        .createInterface({ input: child.stdout })
        .on('line', (line) => this.onEvent(run, line));
    }
    if (child.stderr) {
      readline
        .createInterface({ input: child.stderr })
        .on('line', (line) => this.log(line.slice(0, 500)));
    }
  }

  private onEvent(run: GuideRun, line: string): void {
    let ev: Record<string, unknown>;
    try {
      const v: unknown = JSON.parse(line);
      if (!v || typeof v !== 'object') {
        return;
      }
      ev = v as Record<string, unknown>;
    } catch (_e) {
      return;
    }
    switch (ev['event']) {
      case 'perm_guide_state':
        // A drop or the user's "Not in the list?" changed it.
        if (ev['state'] === 'add' || ev['state'] === 'enable') {
          run.state = ev['state'];
          this.log(
            `state: ${ev['state']}` +
              (ev['hint'] === 'stale_row' ? ' hint=stale_row' : '') +
              (typeof ev['by'] === 'string'
                ? ` by=${logToken(ev['by'])}`
                : ''),
          );
        }
        break;
      case 'perm_guide_closed':
        // Going away: the next show() starts a new guide.
        run.closing = true;
        this.log(`closed: ${String(ev['reason'])}`);
        break;
      case 'perm_guide_dropped': {
        // For drag checks on a Mac: did the target take it, with which
        // operation (copy/generic/link/none), and was it on Settings.
        const onSettings = ev['on_settings'];
        this.log(
          `dropped: accepted=${ev['accepted'] === true}` +
            ` operation=${typeof ev['operation'] === 'string' ? logToken(ev['operation']) : 'unknown'}` +
            ` on_settings=${typeof onSettings === 'boolean' ? String(onSettings) : 'unknown'}`,
        );
        break;
      }
      case 'perm_guide_shown':
        break;
    }
  }
}

/** A child-reported word for the log: short [a-z0-9_] only, else "other". */
function logToken(v: string): string {
  return /^[a-z0-9_]{1,24}$/.test(v) ? v : 'other';
}
