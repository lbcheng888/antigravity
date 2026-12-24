/**
 * Pure, Electron-free Tier 2 SQLite cookie decryption for local Chrome
 * profiles (`linux` `v10` peanuts and `v11` keyring via fixed `secret-tool`
 * paths). Encrypted `darwin` (`v10`) and `win32` (`v10`/`v20`) rows return
 * `'remote_debugging_required'` without spawning OS keyring subprocesses.
 *
 * Applies target-site and `!isExcludedGoogleAuthSite` filtering BEFORE keyring
 * lookup or decryption, and tracks mixed Linux `v10`/`v11` decryption outcomes
 * per scheme to handle AES-128-CBC ~1/255 PKCS#7 wrong-key collisions safely.
 */
import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import {
  normalizeSameSite,
  type ExtractedChromeCookie,
} from './chromeCookieCdp';
import {
  openCookiesSnapshot,
  rowExpirySec,
  sqlitePartition,
} from './chromeCookieSqlite';
import { prop } from './chromeProfileGate';

const AES_CBC_IV = Buffer.alloc(16, 0x20);
const SECRET_TOOL_PATHS: readonly string[] = [
  '/usr/bin/secret-tool',
  '/bin/secret-tool',
  '/usr/local/bin/secret-tool',
];

export type ReadOsCookieSecretFn = (
  scheme: 'v10' | 'v11',
  platform: NodeJS.Platform,
  timeoutMs: number,
) => Promise<string | null>;

export interface ChromeCookieDecryptDeps {
  readOsCookieSecret?: ReadOsCookieSecretFn;
}

export type ExtractViaSqliteResult =
  | {
      status: 'ok';
      cookies: ExtractedChromeCookie[];
      skippedUndecryptableCount?: number;
    }
  | { status: 'remote_debugging_required' }
  | { status: 'error' };

type DecryptPayloadResult =
  | { kind: 'ok'; value: string }
  | { kind: 'decrypt_error' }
  | { kind: 'digest_mismatch' };

async function resolveSecretToolBin(): Promise<string | null> {
  for (const p of SECRET_TOOL_PATHS) {
    try {
      if ((await fs.promises.stat(p)).isFile()) {
        await fs.promises.access(p, fs.constants.X_OK);
        return p;
      }
    } catch {
      /* try next */
    }
  }
  return null;
}

async function readSystemKeyringSecret(
  scheme: 'v10' | 'v11',
  platform: NodeJS.Platform,
  timeoutMs: number,
): Promise<string | null> {
  if (platform !== 'linux' || scheme !== 'v11') {
    return null;
  }
  const cmd = await resolveSecretToolBin();
  if (!cmd) {
    return null;
  }
  return new Promise<string | null>((resolve) => {
    execFile(
      cmd,
      ['lookup', 'application', 'chrome'],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true },
      (err, stdout) => {
        resolve(
          !err && typeof stdout === 'string'
            ? stdout.replace(/\r?\n$/, '') || null
            : null,
        );
      },
    );
  });
}

function decryptPayload(
  ciphertext: Buffer,
  key: Buffer,
  hostKey: string,
  metaVer: number,
): DecryptPayloadResult {
  if (ciphertext.length === 0 || ciphertext.length % 16 !== 0) {
    return { kind: 'decrypt_error' };
  }
  let dec: Buffer;
  try {
    const d = crypto.createDecipheriv('aes-128-cbc', key, AES_CBC_IV);
    dec = Buffer.concat([d.update(ciphertext), d.final()]);
  } catch {
    return { kind: 'decrypt_error' };
  }
  if (metaVer < 24) {
    return { kind: 'ok', value: dec.toString('utf8') };
  }
  if (dec.length < 32) {
    return { kind: 'decrypt_error' };
  }
  const exp = crypto.createHash('sha256').update(hostKey, 'utf8').digest();
  return crypto.timingSafeEqual(exp, dec.subarray(0, 32))
    ? { kind: 'ok', value: dec.subarray(32).toString('utf8') }
    : { kind: 'digest_mismatch' };
}

/**
 * Extracts matching non-excluded cookies from Chrome's SQLite snapshot
 * (Tier 2 fallback). Returns `'remote_debugging_required'` on `win32` `v10`/`v20`
 * and `darwin` `v10` encrypted rows without spawning OS keyring subprocesses.
 */
export async function extractViaSqlite(
  profileDir: string,
  platform: NodeJS.Platform,
  deps: ChromeCookieDecryptDeps | undefined,
  nowSec: () => number,
  keyringTimeoutMs: number,
  matchesDomain: (domain: string) => boolean,
): Promise<ExtractViaSqliteResult> {
  const opened = await openCookiesSnapshot(profileDir, platform);
  if (opened.status !== 'ok') {
    return opened.status === 'missing'
      ? { status: 'ok', cookies: [] }
      : { status: opened.status };
  }
  const { db, metaVer, cols, cleanup } = opened.snap;
  try {
    const hasTop = cols.has('top_frame_site_key');
    const hasCross = cols.has('has_cross_site_ancestor');
    const sql = `host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, is_persistent, samesite${hasTop ? ', top_frame_site_key' : ''}${hasCross ? ', has_cross_site_ancestor' : ''}`;
    const rows = db.prepare(`SELECT ${sql} FROM cookies`).all();
    const readSecret = deps?.readOsCookieSecret ?? readSystemKeyringSecret;
    const cache = new Map<'v10' | 'v11', Buffer | null>();
    const getKey = async (scheme: 'v10' | 'v11'): Promise<Buffer | null> => {
      if (cache.has(scheme)) {
        return cache.get(scheme) ?? null;
      }
      const s =
        scheme === 'v10' && platform === 'linux'
          ? 'peanuts'
          : await readSecret(scheme, platform, keyringTimeoutMs);
      const k = s ? crypto.pbkdf2Sync(s, 'saltysalt', 1, 16, 'sha1') : null;
      cache.set(scheme, k);
      return k;
    };
    const nowBig = BigInt(Math.floor(nowSec()));
    const cookies: ExtractedChromeCookie[] = [];
    const schemeStats: Record<
      'v10' | 'v11',
      { ok: number; err: number; mm: number }
    > = {
      v10: { ok: 0, err: 0, mm: 0 },
      v11: { ok: 0, err: 0, mm: 0 },
    };
    let encCount = 0;
    let decCount = 0;
    let skipped = 0;
    for (const row of rows) {
      const hk = prop(row, 'host_key');
      const name = prop(row, 'name');
      if (
        typeof hk !== 'string' ||
        !hk.trim() ||
        typeof name !== 'string' ||
        !matchesDomain(hk)
      ) {
        continue;
      }
      const exp = rowExpirySec(row, nowBig);
      if (exp === 'expired') {
        continue;
      }
      const rawEnc = prop(row, 'encrypted_value');
      if (
        rawEnc !== null &&
        rawEnc !== undefined &&
        !(rawEnc instanceof Uint8Array)
      ) {
        return { status: 'error' };
      }
      const encBuf =
        rawEnc instanceof Uint8Array
          ? Buffer.from(rawEnc.buffer, rawEnc.byteOffset, rawEnc.byteLength)
          : Buffer.alloc(0);
      let value: string;
      if (encBuf.length === 0) {
        const plain = prop(row, 'value');
        value = typeof plain === 'string' ? plain : '';
      } else {
        encCount++;
        if (encBuf.length < 3) {
          if (platform === 'win32') {
            return { status: 'error' };
          }
          skipped++;
          continue;
        }
        const prefix = encBuf.subarray(0, 3).toString('latin1');
        if (platform === 'win32') {
          return prefix === 'v20' || prefix === 'v10'
            ? { status: 'remote_debugging_required' }
            : { status: 'error' };
        }
        if (platform === 'darwin' && prefix === 'v10') {
          return { status: 'remote_debugging_required' };
        }
        if (!(platform === 'linux' && (prefix === 'v10' || prefix === 'v11'))) {
          skipped++;
          continue;
        }
        const key = await getKey(prefix);
        const res = key
          ? decryptPayload(encBuf.subarray(3), key, hk, metaVer)
          : { kind: 'decrypt_error' as const };
        if (res.kind !== 'ok') {
          schemeStats[prefix][res.kind === 'digest_mismatch' ? 'mm' : 'err']++;
          skipped++;
          continue;
        }
        schemeStats[prefix].ok++;
        decCount++;
        value = res.value;
      }
      const rp = prop(row, 'path');
      cookies.push({
        name,
        value,
        domain: hk,
        path: typeof rp === 'string' && rp ? rp : '/',
        secure: Boolean(prop(row, 'is_secure')),
        httpOnly: Boolean(prop(row, 'is_httponly')),
        session: exp === 'session',
        ...(typeof exp === 'number' ? { expirationDate: exp } : {}),
        sameSite: normalizeSameSite(prop(row, 'samesite')),
        ...sqlitePartition(row, hasTop, hasCross),
      });
    }
    // Fail closed on digest_mismatch if key is valid (ok > 0) or has 0 padding errors
    // (ignores ~1/255 wrong-key PKCS#7 collisions when ok === 0 && err > 0).
    const badDigest = [schemeStats.v10, schemeStats.v11].some(
      (s) => s.mm > 0 && (s.ok > 0 || s.err === 0),
    );
    if (badDigest || (encCount > 0 && decCount === 0)) {
      return { status: 'error' };
    }
    return {
      status: 'ok',
      cookies,
      ...(skipped > 0 ? { skippedUndecryptableCount: skipped } : {}),
    };
  } catch {
    return { status: 'error' };
  } finally {
    await cleanup();
  }
}
