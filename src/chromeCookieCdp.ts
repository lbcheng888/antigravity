/**
 * Pure, Electron-free Tier 1 Chrome DevTools Protocol (CDP) eligibility gate
 * and WebSocket cookie extractor (`Browser.getVersion` handshake followed by
 * `Storage.getCookies`).
 *
 * Points strictly to Chrome 144+'s per-connection-consent
 * `chrome://inspect/#remote-debugging` toggle — never `--remote-debugging-port`
 * and never HTTP `/json/version` (which returns 404 on Chrome 144+ WS-only
 * servers).
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  errnoCode,
  hasAsciiControlChar,
  isCorpOrManagedInfoCacheEntry,
  isCorpOrManagedPreferences,
  isPlainObject,
  isValidChromeProfileId,
  prop,
  readContainedTextNoFollow,
  resolveAllowedProfileContext,
  resolveProfileDirUnderRealRoot,
  type LocalStateResult,
} from './chromeProfileGate';

/** Default timeout for Chrome 144+ interactive CDP consent & OS keyring unlock dialogs. */
export const DEFAULT_TIMEOUT_MS = 60000;

export type CookieSameSite =
  | 'unspecified'
  | 'no_restriction'
  | 'lax'
  | 'strict';

export interface ExtractedChromeCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  session: boolean;
  expirationDate?: number;
  sameSite: CookieSameSite;
  partitionKeyOpaque?: true;
  partitionTopLevelSite?: string;
  hasCrossSiteAncestor?: boolean;
}

export interface WebSocketLike {
  binaryType: string;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  send(data: string): void;
  close(): void;
}

export interface ChromeCookieCdpDeps {
  createWebSocket?: (url: string) => WebSocketLike;
}

const SAME_SITE_MAP: ReadonlyMap<string, CookieSameSite> = new Map([
  ['none', 'no_restriction'],
  ['no_restriction', 'no_restriction'],
  ['lax', 'lax'],
  ['strict', 'strict'],
]);

const CHROME_NAMED_PROFILE_RE = /^Profile \d+$/;

const SIBLING_PROFILE_MARKERS: readonly (readonly string[])[] = [
  ['Preferences'],
  ['Cookies'],
  ['Network', 'Cookies'],
];

/** Normalizes a CDP string or SQLite integer SameSite field. */
export const normalizeSameSite = (raw: unknown): CookieSameSite => {
  if (typeof raw === 'string') {
    return SAME_SITE_MAP.get(raw.trim().toLowerCase()) ?? 'unspecified';
  }
  if (raw === 0n || raw === 0) {
    return 'no_restriction';
  }
  return raw === 1n || raw === 1
    ? 'lax'
    : raw === 2n || raw === 2
      ? 'strict'
      : 'unspecified';
};

const decodeWsData = (d: unknown): string | null => {
  if (typeof d === 'string') {
    return d;
  }
  if (d instanceof ArrayBuffer) {
    return Buffer.from(d).toString('utf8');
  }
  return ArrayBuffer.isView(d)
    ? Buffer.from(d.buffer, d.byteOffset, d.byteLength).toString('utf8')
    : null;
};

/**
 * Checks whether any Chrome profile directory not listed in `skipNames` exists
 * under `realRoot`, ignoring Chrome's non-profile directories (`Crashpad`,
 * `ShaderCache`, `Singleton*`). Fails closed (`true`) if `readdir` fails or a
 * sibling marker cannot be lstat'd.
 */
async function hasSiblingProfileDir(
  realRoot: string,
  skipNames: ReadonlySet<string>,
): Promise<boolean> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(realRoot, { withFileTypes: true });
  } catch {
    return true;
  }
  for (const entry of entries) {
    if (skipNames.has(entry.name)) {
      continue;
    }
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      continue;
    }
    if (CHROME_NAMED_PROFILE_RE.test(entry.name)) {
      return true;
    }
    if (entry.isSymbolicLink() && entry.name.startsWith('Singleton')) {
      continue;
    }
    const siblingDir = path.join(realRoot, entry.name);
    for (const marker of SIBLING_PROFILE_MARKERS) {
      try {
        await fs.promises.lstat(path.join(siblingDir, ...marker));
        return true;
      } catch (err) {
        const code = errnoCode(err);
        if (code !== 'ENOENT' && code !== 'ENOTDIR') {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Checks Tier 1 CDP eligibility via `Local State` `last_used` / `last_active_profiles`.
 * Fails closed if any active (or, when `last_active_profiles` is missing/empty,
 * known) sibling profile is corporate/managed, or when `Local State` is absent
 * and any non-`Default` profile directory exists under `realRoot`.
 */
export async function canUseCdpForProfile(
  realRoot: string,
  profileId: string,
  state: LocalStateResult,
): Promise<boolean> {
  if (state.kind !== 'ok') {
    return (
      state.kind === 'missing' &&
      profileId === 'Default' &&
      !(await hasSiblingProfileDir(realRoot, new Set(['Default'])))
    );
  }
  const active = state.lastActiveProfiles;
  const isBlocked = async (
    id: string,
    requireDir: boolean,
  ): Promise<boolean> => {
    if (
      !isValidChromeProfileId(id) ||
      (state.infoCache?.has(id) &&
        isCorpOrManagedInfoCacheEntry(state.infoCache.get(id)))
    ) {
      return true;
    }
    const dir = await resolveProfileDirUnderRealRoot(realRoot, id);
    return dir ? isCorpOrManagedPreferences(dir) : requireDir;
  };
  if (active !== null && active.length > 0) {
    for (const id of active) {
      if (await isBlocked(id, true)) {
        return false;
      }
    }
    if (!active.includes(profileId)) {
      return false;
    }
  } else {
    const checked = new Set<string>([profileId]);
    if (state.infoCache) {
      for (const id of state.infoCache.keys()) {
        checked.add(id);
        if (id !== profileId && (await isBlocked(id, false))) {
          return false;
        }
      }
    }
    if (await hasSiblingProfileDir(realRoot, checked)) {
      return false;
    }
  }
  if (state.lastUsed !== null) {
    return state.lastUsed === profileId;
  }
  return active?.length === 1 && active[0] === profileId
    ? true
    : state.infoCache !== null
      ? state.infoCache.size === 1 && state.infoCache.has(profileId)
      : profileId === 'Default';
}

/**
 * Returns whether `profileId` is a valid personal/signed-out profile AND
 * eligible for Tier 1 CDP (`last_used` matches; zero active corp profiles).
 */
export async function isChromeProfileEligibleForCdp(
  userDataDir: string | null | undefined,
  profileId: string,
): Promise<boolean> {
  const ctx = await resolveAllowedProfileContext(userDataDir, profileId);
  return ctx ? canUseCdpForProfile(ctx.realRoot, profileId, ctx.state) : false;
}

function cdpPartition(raw: unknown): {
  partitionKeyOpaque?: true;
  partitionTopLevelSite?: string;
  hasCrossSiteAncestor?: boolean;
} {
  const key = prop(raw, 'partitionKey');
  const opaque = prop(raw, 'partitionKeyOpaque');
  if ((key === null || key === undefined) && opaque !== true) {
    return {};
  }
  if (opaque === true) {
    return { partitionKeyOpaque: true };
  }
  const rawSite = isPlainObject(key) ? prop(key, 'topLevelSite') : undefined;
  const s =
    typeof key === 'string'
      ? key.trim()
      : isPlainObject(key) &&
          prop(key, 'hasOpaqueOrigin') !== true &&
          typeof rawSite === 'string'
        ? rawSite.trim()
        : '';
  if (!s || s === 'null') {
    return { partitionKeyOpaque: true };
  }
  const hasCross =
    typeof key === 'string'
      ? true
      : Boolean(prop(key, 'hasCrossSiteAncestor') ?? true);
  return { partitionTopLevelSite: s, hasCrossSiteAncestor: hasCross };
}

function normalizeCdpCookies(
  rawList: readonly unknown[],
  nowSec: number,
  matchesDomain: (domain: string) => boolean,
): ExtractedChromeCookie[] {
  const out: ExtractedChromeCookie[] = [];
  for (const raw of rawList) {
    const domain = prop(raw, 'domain');
    const name = prop(raw, 'name');
    const value = prop(raw, 'value');
    if (
      typeof domain !== 'string' ||
      !domain.trim() ||
      typeof name !== 'string' ||
      typeof value !== 'string' ||
      !matchesDomain(domain)
    ) {
      continue;
    }
    const re = prop(raw, 'expires');
    const session =
      Boolean(prop(raw, 'session')) ||
      typeof re !== 'number' ||
      !Number.isFinite(re) ||
      re <= 0;
    if (!session && (re as number) <= nowSec) {
      continue;
    }
    const rp = prop(raw, 'path');
    out.push({
      name,
      value,
      domain,
      path: typeof rp === 'string' && rp ? rp : '/',
      secure: Boolean(prop(raw, 'secure')),
      httpOnly: Boolean(prop(raw, 'httpOnly')),
      session,
      ...(session ? {} : { expirationDate: Math.floor(re as number) }),
      sameSite: normalizeSameSite(prop(raw, 'sameSite')),
      ...cdpPartition(raw),
    });
  }
  return out;
}

/** Parses Chrome's `DevToolsActivePort` contents into a loopback WebSocket URL. */
export function parseDevToolsWsUrl(text: string): string | null {
  const [portLine = '', wsPath = ''] = text.split(/\r?\n/);
  const port = /^\d+$/.test(portLine) ? Number(portLine) : 0;
  return Number.isSafeInteger(port) &&
    port >= 1 &&
    port <= 65535 &&
    wsPath.startsWith('/devtools/browser/') &&
    !/\s/.test(wsPath) &&
    !hasAsciiControlChar(wsPath)
    ? `ws://127.0.0.1:${port}${wsPath}`
    : null;
}

/**
 * Attempts to read cookies over Chrome's loopback CDP WebSocket endpoint
 * after verifying the peer reports a `Chrome/` or `Chromium/` product via
 * `Browser.getVersion`. Returns `null` on missing port file, timeout, or error.
 */
export async function tryExtractViaCdp(
  realRoot: string,
  deps: ChromeCookieCdpDeps | undefined,
  nowSec: () => number,
  timeoutMs: number,
  matchesDomain: (domain: string) => boolean,
): Promise<ExtractedChromeCookie[] | null> {
  const pf = await readContainedTextNoFollow(realRoot, ['DevToolsActivePort']);
  const wsUrl = pf.kind === 'ok' ? parseDevToolsWsUrl(pf.text) : null;
  if (!wsUrl) {
    return null;
  }
  const createWs = deps?.createWebSocket ?? ((u: string) => new WebSocket(u));
  return new Promise<ExtractedChromeCookie[] | null>((resolve) => {
    let settled = false;
    let verified = false;
    let ws: WebSocketLike | undefined;
    const finish = (
      res: ExtractedChromeCookie[] | null,
      closeWs: boolean,
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (closeWs && ws) {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      }
      resolve(res);
    };
    const timer = setTimeout(() => finish(null, true), timeoutMs);
    try {
      ws = createWs(wsUrl);
      ws.binaryType = 'arraybuffer';
    } catch {
      finish(null, false);
      return;
    }
    // Never call ws.close() in error/close handlers: undici recurses if CONNECTING.
    ws.addEventListener('error', () => finish(null, false));
    ws.addEventListener('close', () => finish(null, false));
    ws.addEventListener('open', () => {
      if (settled) {
        return;
      }
      try {
        // Verify Chrome/Chromium via WS Browser.getVersion (never HTTP /json/version,
        // which returns 404 on Chrome 144+ WS-only server).
        ws?.send(JSON.stringify({ id: 0, method: 'Browser.getVersion' }));
      } catch {
        finish(null, true);
      }
    });
    ws.addEventListener('message', (event) => {
      if (settled) {
        return;
      }
      try {
        const text = decodeWsData(event.data);
        if (text === null) {
          return;
        }
        const msg: unknown = JSON.parse(text);
        const id = prop(msg, 'id');
        if (!verified) {
          if (id === 0) {
            const p = prop(prop(msg, 'result'), 'product');
            if (
              prop(msg, 'error') === undefined &&
              typeof p === 'string' &&
              (p.startsWith('Chrome/') || p.startsWith('Chromium/'))
            ) {
              verified = true;
              ws?.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' }));
            } else {
              finish(null, true);
            }
          } else if (id === 1) {
            finish(null, true);
          }
          return;
        }
        if (id === 1) {
          const raw = prop(prop(msg, 'result'), 'cookies');
          finish(
            prop(msg, 'error') === undefined && Array.isArray(raw)
              ? normalizeCdpCookies(raw, Math.floor(nowSec()), matchesDomain)
              : null,
            true,
          );
        }
      } catch {
        finish(null, true);
      }
    });
  });
}
