/**
 * Pure, Electron-free SQLite `Cookies` snapshot reader for local Chrome
 * profiles using Node 22 built-in `node:sqlite`.
 *
 * Copies `Network/Cookies` (prioritized ahead of legacy `Cookies`, never by
 * mtime) plus `-wal`/`-shm` sidecars via open POSIX `O_NOFOLLOW` file handles
 * into a `0o700` temp directory with `0o600` files, unlinking partial sidecars
 * on mid-copy `ENOENT`/`ENOTDIR` races.
 */
import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import {
  errnoCode,
  LOCK_ERRNOS,
  openContainedFileNoFollow,
  prop,
} from './chromeProfileGate';

const WEBKIT_EPOCH_SEC = 11644473600n;

export interface SqliteStatement {
  all(): unknown[];
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type DatabaseSyncCtor = new (
  filePath: string,
  options?: { readOnly?: boolean; readBigInts?: boolean },
) => SqliteDatabase;

export interface CookiesSnapshot {
  db: SqliteDatabase;
  metaVer: number;
  cols: Set<string>;
  cleanup: () => Promise<void>;
}

export type OpenCookiesSnapshotResult =
  | { status: 'ok'; snap: CookiesSnapshot }
  | { status: 'missing' }
  | { status: 'remote_debugging_required' }
  | { status: 'error' };

export interface SqlitePartitionFields {
  partitionKeyOpaque?: true;
  partitionTopLevelSite?: string;
  hasCrossSiteAncestor?: boolean;
}

const loadDatabaseSync = (): DatabaseSyncCtor => {
  const ctor = prop(createRequire(__filename)('node:sqlite'), 'DatabaseSync');
  if (typeof ctor !== 'function') {
    throw new Error('node:sqlite DatabaseSync unavailable');
  }
  return ctor as DatabaseSyncCtor;
};

/** Converts a SQLite bigint/integer value to `bigint`, returning `fallback` otherwise. */
export const toBigInt = (v: unknown, fallback: bigint): bigint => {
  if (typeof v === 'bigint') {
    return v;
  }
  return typeof v === 'number' && Number.isInteger(v) ? BigInt(v) : fallback;
};

const mapOpenErr = (
  kind: 'missing' | 'locked' | 'error',
  platform: NodeJS.Platform,
): 'missing' | 'remote_debugging_required' | 'error' =>
  kind === 'missing'
    ? 'missing'
    : kind === 'locked' && platform === 'win32'
      ? 'remote_debugging_required'
      : 'error';

const copyHandle = async (
  handle: fs.promises.FileHandle,
  dest: string,
): Promise<void> => {
  try {
    await fs.promises.writeFile(
      dest,
      handle.createReadStream({ autoClose: false }),
      { mode: 0o600, flag: 'wx' },
    );
  } finally {
    await handle.close().catch(() => {});
  }
};

/**
 * Opens a read-only `node:sqlite` snapshot of `<profileDir>/Network/Cookies`
 * (or legacy `<profileDir>/Cookies`) without following symlinks on any segment.
 */
export async function openCookiesSnapshot(
  profileDir: string,
  platform: NodeJS.Platform,
): Promise<OpenCookiesSnapshotResult> {
  // Prioritize active Network/Cookies (Chrome 96+) over legacy Cookies (never by mtime).
  let sel: string[] = ['Network', 'Cookies'];
  let mainOpen = await openContainedFileNoFollow(profileDir, sel);
  if (mainOpen.kind === 'missing') {
    sel = ['Cookies'];
    mainOpen = await openContainedFileNoFollow(profileDir, sel);
  }
  if (mainOpen.kind !== 'open') {
    return { status: mapOpenErr(mainOpen.kind, platform) };
  }
  if (sel.length === 1) {
    console.debug('[ChromeCookieImporter] Reading legacy Cookies fallback');
  }
  const mapIo = (err: unknown): 'remote_debugging_required' | 'error' =>
    platform === 'win32' && LOCK_ERRNOS.has(errnoCode(err))
      ? 'remote_debugging_required'
      : 'error';
  let snapDir: string | null = null;
  let db: SqliteDatabase | null = null;
  const cleanup = async (): Promise<void> => {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    if (snapDir) {
      await fs.promises
        .rm(snapDir, { recursive: true, force: true })
        .catch(() => {});
    }
  };
  try {
    snapDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'agy-chrome-cookies-'),
    );
    await fs.promises.chmod(snapDir, 0o700);
    const snapDb = path.join(snapDir, 'Cookies');
    await copyHandle(mainOpen.handle, snapDb);
    for (const sfx of ['-wal', '-shm']) {
      const side = await openContainedFileNoFollow(profileDir, [
        ...sel.slice(0, -1),
        `${sel[sel.length - 1]}${sfx}`,
      ]);
      if (side.kind === 'missing') {
        continue;
      }
      if (side.kind !== 'open') {
        await cleanup();
        return { status: mapOpenErr(side.kind, platform) };
      }
      try {
        await copyHandle(side.handle, `${snapDb}${sfx}`);
      } catch (err) {
        if (errnoCode(err) !== 'ENOENT' && errnoCode(err) !== 'ENOTDIR') {
          await cleanup();
          return { status: mapIo(err) };
        }
        await fs.promises.unlink(`${snapDb}${sfx}`).catch(() => {});
      }
    }
    db = new (loadDatabaseSync())(snapDb, {
      readOnly: true,
      readBigInts: true,
    });
    const rawVer = prop(
      db.prepare("SELECT value FROM meta WHERE key = 'version'").all()[0],
      'value',
    );
    const verStr =
      typeof rawVer === 'string' ||
      typeof rawVer === 'number' ||
      typeof rawVer === 'bigint'
        ? String(rawVer)
        : '';
    const metaVer = /^\d+$/.test(verStr) ? Number(verStr) : 0;
    const cols = new Set(
      db
        .prepare('PRAGMA table_info(cookies)')
        .all()
        .map((c) => prop(c, 'name'))
        .filter((n): n is string => typeof n === 'string'),
    );
    if (!Number.isSafeInteger(metaVer) || metaVer < 1 || cols.size === 0) {
      await cleanup();
      return { status: 'error' };
    }
    return { status: 'ok', snap: { db, metaVer, cols, cleanup } };
  } catch (err) {
    await mainOpen.handle.close().catch(() => {});
    const status = snapDir && !db ? mapIo(err) : 'error';
    await cleanup();
    return { status };
  }
}

/** Extracts CHIPS partition key fields from a SQLite `cookies` row. */
export function sqlitePartition(
  row: unknown,
  hasTop: boolean,
  hasCross: boolean,
): SqlitePartitionFields {
  if (!hasTop) {
    return {};
  }
  const raw = prop(row, 'top_frame_site_key');
  if (raw === null || raw === undefined || raw === '') {
    return {};
  }
  const s = typeof raw === 'string' ? raw.trim() : '';
  return !s || s === 'null'
    ? { partitionKeyOpaque: true }
    : {
        partitionTopLevelSite: s,
        hasCrossSiteAncestor: hasCross
          ? toBigInt(prop(row, 'has_cross_site_ancestor'), 1n) !== 0n
          : true,
      };
}

/** Classifies a SQLite `cookies` row expiration timestamp into session/expired/epoch seconds. */
export function rowExpirySec(
  row: unknown,
  nowBig: bigint,
): 'session' | 'expired' | number {
  const exp = toBigInt(prop(row, 'expires_utc'), 0n);
  if (toBigInt(prop(row, 'is_persistent'), 0n) === 0n || exp <= 0n) {
    return 'session';
  }
  const sec = exp / 1000000n - WEBKIT_EPOCH_SEC;
  return sec <= nowBig ? 'expired' : Number(sec);
}
