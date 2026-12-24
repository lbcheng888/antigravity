import log from 'electron-log/main';
import type { BrowserWindow } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { type WindowState, parseWindowState } from '../windowState';
import { resolveSshConfigFile } from './sshConfigHosts';
import { parseSshDestination } from './sshDestination';
import { sanitizeRemoteText } from './types';

/** In the app's userData directory. */
export const SSH_WINDOWS_FILE = 'ssh_windows.json';
const FILE_VERSION = 1;
/** Plenty for real use; a damaged file can't open windows without end. */
export const MAX_RESTORED_WINDOWS = 20;
/** Coalesces a drag's moves and a restore's windows into one write. */
const SAVE_DELAY_MS = 250;
/** As listSshConfigHosts' READ_BUDGET_MS: a hung mount can't hold back the rest. */
export const CONFIG_CHECK_BUDGET_MS = 2000;
/**
 * Starts in a row a window isn't reopened (its config file check fails or
 * runs out of time, or it fails to open) before it's forgotten: a volume
 * mounted late keeps its window; a deleted file stops coming back.
 */
export const MAX_CHECK_MISSES = 3;
/** An update's quit that hasn't come this long after it began failed. */
export const UPDATE_QUIT_GRACE_MS = 60_000;

/** Window events after which its bounds may have changed. */
const BOUNDS_EVENTS = [
  'move',
  'resize',
  'maximize',
  'unmaximize',
  'enter-full-screen',
  'leave-full-screen',
] as const;

export interface SavedSshWindow {
  host: string;
  configFile?: string;
  bounds?: WindowState;
  misses?: number;
}

export interface RestoreSshWindowRequest {
  host: string;
  configFile: string | undefined;
  bounds: WindowState | undefined;
}

export interface SshWindowRestoreOptions {
  focus?: boolean;
}

interface TrackedWindow {
  win: BrowserWindow;
  saved: SavedSshWindow;
}

export class SshWindowRestore {
  /**
   * The open windows, least recently focused first.
   * TODO: this mirrors RemoteManager's SSH windows through their events;
   * listing those when saving would keep one registry.
   */
  private readonly tracked: TrackedWindow[] = [];
  /**
   * The windows closing now stay listed: the app quits ('quit', for good),
   * or an update's quit began ('update', until UPDATE_QUIT_GRACE_MS).
   */
  private frozen: false | 'quit' | 'update' = false;
  private pending: SavedSshWindow[];
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private thawTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly file: string) {
    this.pending = readSavedWindows(file);
  }

  /**
   * Reopens the last session's windows with `open` (restoreWindow): those
   * without a config file at once, the others as their file passes the
   * checks connect() makes, each within CONFIG_CHECK_BUDGET_MS (so a hung
   * mount holds back only its own windows). Then the one focused last comes
   * to the front, unless `focus` is false (a deep link's window keeps it).
   * One whose check fails, or that fails to open, stays saved (see
   * MAX_CHECK_MISSES).
   */
  async restore(
    open: (request: RestoreSshWindowRequest) => BrowserWindow,
    { focus = true }: SshWindowRestoreOptions = {},
  ): Promise<void> {
    const queued = this.pending;
    // Once per file: windows on one hung mount don't each hold a thread.
    const checks = new Map<string, Promise<string | undefined>>();
    const opened = new Map<SavedSshWindow, BrowserWindow>();
    await Promise.all(
      queued.map(async (saved) => {
        let configFile: string | undefined;
        let why: string | undefined;
        if (saved.configFile !== undefined) {
          const check =
            checks.get(saved.configFile) ?? checkConfigFile(saved.configFile);
          checks.set(saved.configFile, check);
          try {
            configFile = await check;
          } catch (err) {
            const message =
              err instanceof Error ? err.message : String(err);
            why = sanitizeRemoteText(message, 300);
          }
        }
        if (this.frozen) {
          return; // Quitting: it stays saved for the next start.
        }
        if (why !== undefined) {
          this.missed(saved, why);
          return;
        }
        const reopen: RestoreSshWindowRequest = {
          host: saved.host,
          configFile,
          bounds: saved.bounds,
        };
        let win: BrowserWindow;
        try {
          win = open(reopen);
        } catch (err) {
          log.warn(
            `[SSH] Could not reopen the window on ${sanitizeRemoteText(saved.host, 200)}:`,
            err,
          );
          this.missed(saved, 'its window failed to open');
          return;
        }
        this.track(win, reopen); // Unless onWindowOpened already did.
        this.pending = this.pending.filter((p) => p !== saved);
        opened.set(saved, win);
      }),
    );
    const front = [...queued].reverse().find((s) => opened.has(s));
    const win = front && opened.get(front);
    if (focus && win && !win.isDestroyed() && !this.frozen) {
      win.focus();
    }
    this.scheduleSave();
  }

  /** Keeps `win` in the list until the user closes it. */
  track(
    win: BrowserWindow,
    { host, configFile }: { host: string; configFile?: string },
  ): void {
    if (this.frozen === 'quit' || this.tracked.some((t) => t.win === win)) {
      return;
    }
    const entry: TrackedWindow = { win, saved: { host, configFile } };
    this.tracked.push(entry);
    // It replaces a saved window of the same host and file (e.g. one a
    // failed update's thaw kept): the user's close forgets that one too.
    this.pending = this.pending.filter(
      (p) => p.host !== host || p.configFile !== configFile,
    );
    const changed = (): void => this.scheduleSave();
    for (const event of BOUNDS_EVENTS) {
      win.on(event as 'move', changed);
    }
    win.on('focus', () => {
      // Last: the one in front at the next start.
      const i = this.tracked.indexOf(entry);
      if (i >= 0 && i < this.tracked.length - 1) {
        this.tracked.push(...this.tracked.splice(i, 1));
        changed();
      }
    });
    // Windows: a shutdown or sign-out closes the windows, without 'before-quit'.
    win.on('session-end' as 'closed', () => this.freeze());
    win.once('closed', () => {
      // By the user: one a quit or an update closes reopens.
      const i = this.tracked.indexOf(entry);
      if (!this.frozen && i >= 0) {
        this.tracked.splice(i, 1);
        changed();
      }
    });
    changed();
  }

  /**
   * Saves the windows as they are now, and keeps that list for good: call
   * it before a quit closes them.
   */
  freeze(): void {
    clearTimeout(this.thawTimer);
    if (!this.frozen) {
      this.save();
    }
    this.frozen = 'quit';
  }

  /**
   * As freeze(), when an update's quit begins: on macOS it closes every
   * window before 'before-quit'. That quit may never come (e.g. Squirrel
   * fails after closing them): then, UPDATE_QUIT_GRACE_MS later, the windows
   * it closed stay saved for the next start, and the list follows the
   * windows again.
   */
  freezeForUpdate(): void {
    if (this.frozen) {
      return;
    }
    this.save();
    this.frozen = 'update';
    this.thawTimer = setTimeout(() => {
      this.frozen = false; // freeze() clears this timer.
      for (const closed of this.tracked.filter((t) => t.win.isDestroyed())) {
        this.tracked.splice(this.tracked.indexOf(closed), 1);
        this.pending.push(closed.saved);
      }
      this.scheduleSave();
    }, UPDATE_QUIT_GRACE_MS);
  }

  /**
   * A window not reopened this start (its check failed or was slow, or it
   * failed to open): kept, unless that happened too many starts in a row.
   */
  private missed(saved: SavedSshWindow, why: string): void {
    saved.misses = (saved.misses ?? 0) + 1;
    const forgotten = saved.misses >= MAX_CHECK_MISSES;
    if (forgotten) {
      this.pending = this.pending.filter((p) => p !== saved);
    }
    const host = sanitizeRemoteText(saved.host, 200);
    const when = forgotten ? 'any more' : 'this time';
    log.warn(`[SSH] Not reopening the window on ${host} ${when}: ${why}`);
  }

  private scheduleSave(): void {
    if (this.frozen) {
      return;
    }
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), SAVE_DELAY_MS);
  }

  private save(): void {
    clearTimeout(this.saveTimer);
    for (const { win, saved } of this.tracked) {
      saved.bounds = boundsOf(win) ?? saved.bounds;
    }
    const windows = [...this.pending, ...this.tracked.map((t) => t.saved)];
    // A Hub that never had an SSH window to keep writes no file.
    if (windows.length > 0 || fs.existsSync(this.file)) {
      writeSavedWindows(this.file, dedupe(windows));
    }
  }
}

/** The window's normal bounds, and whether it's maximized or full screen. */
function boundsOf(win: BrowserWindow): WindowState | undefined {
  // Never throws: it runs in before-quit, ahead of the teardown.
  try {
    if (win.isDestroyed()) {
      return undefined;
    }
    const { x, y, width, height } = win.getNormalBounds();
    const isMaximized = win.isMaximized();
    return {
      x,
      y,
      width,
      height,
      isMaximized,
      isFullScreen: win.isFullScreen(),
    };
  } catch {
    return undefined;
  }
}

/**
 * The file's canonical path (undefined for ~/.ssh/config), as connect()
 * checks a chosen file, within CONFIG_CHECK_BUDGET_MS. Before the window
 * opens: only a checked path reaches `ssh -F` (on Windows nothing else
 * checks it, and a share's path would send it this computer's credentials).
 */
function checkConfigFile(file: string): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(new Error('its SSH config file took too long to check.')),
      CONFIG_CHECK_BUDGET_MS,
    );
  });
  return Promise.race([resolveSshConfigFile(file), late]).finally(() =>
    clearTimeout(timer),
  );
}

/** The last entry of each host and config file, at most MAX_RESTORED_WINDOWS. */
function dedupe(windows: SavedSshWindow[]): SavedSshWindow[] {
  const seen = new Set<string>();
  const kept: SavedSshWindow[] = [];
  for (const w of [...windows].reverse()) {
    const key = JSON.stringify([w.host, w.configFile ?? null]);
    if (!seen.has(key) && kept.length < MAX_RESTORED_WINDOWS) {
      seen.add(key);
      kept.push(w);
    }
  }
  return kept.reverse();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A copy of a saved entry, or undefined if it isn't one restoreWindow takes. */
function toSavedWindow(entry: unknown): SavedSshWindow | undefined {
  if (!isRecord(entry) || typeof entry.host !== 'string') {
    return undefined;
  }
  const { configFile, bounds, misses } = entry;
  const host = entry.host.trim();
  if (configFile !== undefined && typeof configFile !== 'string') {
    return undefined;
  }
  try {
    parseSshDestination(host); // restoreWindow would throw.
  } catch {
    return undefined;
  }
  const counted =
    typeof misses === 'number' &&
    Number.isInteger(misses) &&
    misses > 0 &&
    misses < MAX_CHECK_MISSES;
  return {
    host,
    configFile,
    bounds: isRecord(bounds) ? parseWindowState(bounds) : undefined,
    misses: counted ? misses : undefined,
  };
}

/** The saved windows; none if the file is missing or damaged. */
export function readSavedWindows(file: string): SavedSshWindow[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      log.warn('[SSH] Could not read the SSH windows to reopen:', err);
    }
    return [];
  }
  if (
    !isRecord(parsed) ||
    parsed.version !== FILE_VERSION ||
    !Array.isArray(parsed.windows)
  ) {
    log.warn(`[SSH] Ignoring ${file}: not a list of SSH windows.`);
    return [];
  }
  const windows = parsed.windows
    .map(toSavedWindow)
    .filter((w): w is SavedSshWindow => w !== undefined);
  return dedupe(windows);
}

/**
 * Replaces the file in one step, so a crash leaves the old or the new list.
 * Synchronous: it also runs in before-quit and before-quit-for-update, whose
 * quit doesn't wait for promises.
 */
function writeSavedWindows(file: string, windows: SavedSshWindow[]): void {
  const data = JSON.stringify({ version: FILE_VERSION, windows }, null, 2);
  const temp = `${file}.${process.pid}.tmp`;
  const write = (target: string): void =>
    fs.writeFileSync(target, data, { encoding: 'utf-8', mode: 0o600 });
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    write(temp);
    try {
      fs.renameSync(temp, file);
      return;
    } catch {
      write(file); // E.g. Windows, while a scanner has the file open.
    }
  } catch (err) {
    log.warn('[SSH] Could not save the open SSH windows:', err);
  }
  try {
    fs.rmSync(temp, { force: true });
  } catch {
    // Best effort: the next save uses the same name.
  }
}
