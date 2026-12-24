/**
 * Pure, Electron-free local Chrome Stable profile discovery, domain grouping,
 * Google/corporate domain exclusion, and cookie site listing helpers.
 */
import * as net from 'net';
import {
  canUseCdpForProfile,
  DEFAULT_TIMEOUT_MS,
  isChromeProfileEligibleForCdp,
  tryExtractViaCdp,
  type ChromeCookieCdpDeps,
  type ExtractedChromeCookie,
} from './chromeCookieCdp';
import {
  extractViaSqlite,
  type ChromeCookieDecryptDeps,
} from './chromeCookieDecrypt';
import {
  openCookiesSnapshot,
  rowExpirySec,
  sqlitePartition,
} from './chromeCookieSqlite';
import {
  hasAsciiControlChar,
  isCorpOrManagedInfoCacheEntry,
  isCorpOrManagedPreferences,
  isValidChromeProfileId,
  matchesSuffix,
  prop,
  readLocalState,
  resolveAllowedProfileContext,
  resolveChromeUserDataDir,
  resolveProfileDirUnderRealRoot,
  resolveRealUserDataRoot,
  type ChromeUserDataDirDeps,
} from './chromeProfileGate';
import { extractRegistrableDomain } from './siteSuffixes';

export {
  isChromeProfileEligibleForCdp,
  isValidChromeProfileId,
  resolveChromeUserDataDir,
};

export interface ChromeProfileInfo {
  id: string;
  displayName: string;
}

export interface ChromeCookieSiteEntry {
  site: string;
  cookieCount: number;
}

export type ExtractChromeCookiesResult =
  | {
      status: 'ok';
      cookies: ExtractedChromeCookie[];
      skippedUndecryptableCount?: number;
    }
  | { status: 'remote_debugging_required' }
  | { status: 'cdp_profile_ineligible' }
  | { status: 'error' };

export type ListChromeCookieSitesResult =
  | { status: 'ok'; sites: ChromeCookieSiteEntry[] }
  | { status: 'remote_debugging_required'; sites: ChromeCookieSiteEntry[] }
  | { status: 'cdp_profile_ineligible'; sites: ChromeCookieSiteEntry[] }
  | { status: 'error'; sites: ChromeCookieSiteEntry[] };

export interface ChromeCookieImporterDeps
  extends ChromeUserDataDirDeps,
    ChromeCookieCdpDeps,
    ChromeCookieDecryptDeps {
  platform?: NodeJS.Platform;
  nowSec?: () => number;
  site?: string;
  cdpTimeoutMs?: number;
  keyringTimeoutMs?: number;
}

const EXCLUDED_SUFFIX_SITES: readonly string[] = [
  'youtu.be',
  'gmail.com',
  'googlemail.com',
  'googleplex.com',
  'googlers.com',
  'goog',
  'google',
  'googleprod.com',
  'googlesource.com',
];

const FORBIDDEN_HOST_CHAR_RE = /[\s/\\@#?%]/;
const isTwoLetterAscii = (s: string): boolean => /^[a-z]{2}$/.test(s);

/**
 * Classifies a cookie domain or hostname into a normalized site key for
 * grouping. Preserves distinct loopback and IP hosts (`localhost`,
 * `127.0.0.1`, `[::1]`) and brackets unbracketed IPv6 addresses.
 */
export function getCookieSiteForDomain(domainOrHost: unknown): string {
  if (typeof domainOrHost !== 'string') {
    return '';
  }
  const trimmed = domainOrHost.trim().toLowerCase();
  const host = (trimmed.startsWith('.') ? trimmed.slice(1) : trimmed).replace(
    /\.+$/,
    '',
  );
  if (!host || hasAsciiControlChar(host) || FORBIDDEN_HOST_CHAR_RE.test(host)) {
    return '';
  }
  const canonV6 = (addr: string): string => {
    try {
      return new URL(`http://[${addr}]`).hostname.toLowerCase();
    } catch {
      return '';
    }
  };
  if (host.startsWith('[') && host.endsWith(']')) {
    const inner = host.slice(1, -1);
    return net.isIPv6(inner) ? canonV6(inner) : '';
  }
  if (net.isIPv6(host)) {
    return canonV6(host);
  }
  if (host.includes(':') || host.startsWith('.') || host.includes('..')) {
    return '';
  }
  let parsed: URL;
  try {
    parsed = new URL(`http://${host}`);
  } catch {
    return '';
  }
  if (parsed.port || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    return '';
  }
  const canonical = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!canonical) {
    return '';
  }
  return net.isIPv4(canonical) ||
    canonical === 'localhost' ||
    canonical.endsWith('.localhost')
    ? canonical
    : extractRegistrableDomain(canonical);
}

/**
 * Returns whether `siteOrHost` belongs to an excluded Google auth/DBSC or
 * corp/internal domain (`google.*` 187/187 ccTLDs incl. `google.cat`,
 * `youtube.*`, `youtu.be`, `gmail.com`, `googlemail.com`, `googleplex.com`,
 * `googlers.com`, `*.goog`, `*.google`, `googleprod.com`,
 * `googlesource.com`). Fails closed (`true`) on non-string, empty, or
 * empty-interior-label input (`foo..bar.google.de`).
 */
export function isExcludedGoogleAuthSite(siteOrHost: unknown): boolean {
  if (typeof siteOrHost !== 'string') {
    return true;
  }
  const normalized = siteOrHost
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, '');
  const labels = normalized ? normalized.split('.') : [];
  if (labels.length === 0 || labels.some((l) => !l)) {
    return true;
  }
  if (matchesSuffix(normalized, EXCLUDED_SUFFIX_SITES)) {
    return true;
  }
  const n = labels.length;
  const last = labels[n - 1];
  const prev = n >= 2 ? labels[n - 2] : '';
  const prev2 = n >= 3 ? labels[n - 3] : '';
  return (
    ((prev === 'google' || prev === 'youtube') &&
      (last === 'com' || last === 'cat' || isTwoLetterAscii(last))) ||
    ((prev2 === 'google' || prev2 === 'youtube') &&
      (prev === 'co' || prev === 'com') &&
      isTwoLetterAscii(last))
  );
}

/**
 * Resolves `profileId` under `userDataDir` with lexical/realpath containment,
 * symlink rejection, and the personal-profile-only gate (`Local State` +
 * `<profileId>/Preferences`, failing closed on corrupt/symlinked metadata).
 */
export async function resolveExistingChromeProfileDir(
  userDataDir: string | null | undefined,
  profileId: string,
): Promise<string | null> {
  return (
    (await resolveAllowedProfileContext(userDataDir, profileId))?.profileDir ??
    null
  );
}

/**
 * Discovers personal and signed-out local Chrome Stable profiles under the
 * resolved User Data directory (`getChromeUserDataDirs()[0]`; Beta/Canary-only
 * installs return `[]` unless `chromeUserDataDir` is supplied). Excludes corp,
 * Workspace, and managed profiles via profile-level signals in `Local State`
 * and `<profile>/Preferences` (never machine-wide enrollment).
 */
export async function listChromeProfiles(
  deps?: ChromeUserDataDirDeps,
): Promise<ChromeProfileInfo[]> {
  try {
    const realRoot = await resolveRealUserDataRoot(
      resolveChromeUserDataDir(deps),
    );
    const state = realRoot ? await readLocalState(realRoot) : null;
    if (!realRoot || !state || state.kind === 'error') {
      return [];
    }
    if (state.kind === 'ok' && state.infoCache !== null) {
      const profiles: ChromeProfileInfo[] = [];
      for (const [id, entry] of state.infoCache.entries()) {
        if (isCorpOrManagedInfoCacheEntry(entry)) {
          continue;
        }
        const dir = await resolveProfileDirUnderRealRoot(realRoot, id);
        if (!dir || (await isCorpOrManagedPreferences(dir))) {
          continue;
        }
        const raw = prop(entry, 'name');
        profiles.push({
          id,
          displayName: (typeof raw === 'string' ? raw.trim() : '') || id,
        });
      }
      return profiles.sort((a, b) =>
        a.id === b.id
          ? 0
          : a.id === 'Default'
            ? -1
            : b.id === 'Default'
              ? 1
              : a.id.localeCompare(b.id, undefined, { numeric: true }),
      );
    }
    const def = await resolveProfileDirUnderRealRoot(realRoot, 'Default');
    return def && !(await isCorpOrManagedPreferences(def))
      ? [{ id: 'Default', displayName: 'Default' }]
      : [];
  } catch {
    return [];
  }
}

function importableSiteFor(domain: string): string {
  if (isExcludedGoogleAuthSite(domain)) {
    return '';
  }
  const site = getCookieSiteForDomain(domain);
  return site && !isExcludedGoogleAuthSite(site) ? site : '';
}

function addSiteCount(counts: Map<string, number>, domain: string): void {
  const site = importableSiteFor(domain);
  if (site) {
    counts.set(site, (counts.get(site) ?? 0) + 1);
  }
}

const toSortedSites = (counts: Map<string, number>): ChromeCookieSiteEntry[] =>
  Array.from(counts.entries())
    .map(([site, cookieCount]) => ({ site, cookieCount }))
    .sort((a, b) => a.site.localeCompare(b.site));

/**
 * Extracts cookies from a personal/signed-out local Chrome profile via Tier 1
 * CDP (gated by `Local State` `last_used` / `last_active_profiles`) with Tier 2
 * SQLite fallback. Filters by `deps.site` and `!isExcludedGoogleAuthSite`
 * before decryption; encrypted `darwin` (`v10`) and `win32` (`v10`/`v20`) rows
 * require live CDP (`'remote_debugging_required'`). Never throws.
 */
export async function extractChromeCookies(
  profileId: string,
  deps?: ChromeCookieImporterDeps,
): Promise<ExtractChromeCookiesResult> {
  try {
    let target: string | null = null;
    if (deps?.site !== undefined) {
      target = getCookieSiteForDomain(deps.site);
      if (
        !target ||
        isExcludedGoogleAuthSite(deps.site) ||
        isExcludedGoogleAuthSite(target)
      ) {
        return { status: 'error' };
      }
    }
    const ctx = await resolveAllowedProfileContext(
      resolveChromeUserDataDir(deps),
      profileId,
    );
    if (!ctx) {
      return { status: 'error' };
    }
    const platform = deps?.platform ?? process.platform;
    const nowSec = deps?.nowSec ?? (() => Math.floor(Date.now() / 1000));
    const matchesDomain = (domain: string): boolean => {
      const site = importableSiteFor(domain);
      return Boolean(site) && (!target || site === target);
    };
    const cdpEligible = await canUseCdpForProfile(
      ctx.realRoot,
      profileId,
      ctx.state,
    );
    if (cdpEligible) {
      const cdp = await tryExtractViaCdp(
        ctx.realRoot,
        deps,
        nowSec,
        deps?.cdpTimeoutMs ?? DEFAULT_TIMEOUT_MS,
        matchesDomain,
      );
      if (cdp !== null) {
        return { status: 'ok', cookies: cdp };
      }
    }
    const sqlite = await extractViaSqlite(
      ctx.profileDir,
      platform,
      deps,
      nowSec,
      deps?.keyringTimeoutMs ?? DEFAULT_TIMEOUT_MS,
      matchesDomain,
    );
    if (!cdpEligible && sqlite.status === 'remote_debugging_required') {
      return { status: 'cdp_profile_ineligible' };
    }
    return sqlite;
  } catch {
    return { status: 'error' };
  }
}

/**
 * Lists distinct importable cookie sites and counts for `profileId`, sorted
 * alphabetically. Reads ONLY plaintext `host_key`/expiry/CHIPS metadata from
 * SQLite (zero `encrypted_value`, zero keyring/Keychain access, works on
 * unlocked Windows `v20` DBs). Excludes corp/managed profiles and excluded
 * Google/corp domains; falls back to CDP on `win32` only when SQLite is locked.
 */
export async function listChromeCookieSites(
  profileId: string,
  deps?: ChromeCookieImporterDeps,
): Promise<ListChromeCookieSitesResult> {
  try {
    const ctx = await resolveAllowedProfileContext(
      resolveChromeUserDataDir(deps),
      profileId,
    );
    if (!ctx) {
      return { status: 'error', sites: [] };
    }
    const platform = deps?.platform ?? process.platform;
    const nowSec = deps?.nowSec ?? (() => Math.floor(Date.now() / 1000));
    const nowBig = BigInt(Math.floor(nowSec()));
    const counts = new Map<string, number>();
    const opened = await openCookiesSnapshot(ctx.profileDir, platform);
    if (opened.status === 'missing') {
      return { status: 'ok', sites: [] };
    }
    if (opened.status === 'ok') {
      const { db, cols, cleanup } = opened.snap;
      try {
        const hasTop = cols.has('top_frame_site_key');
        const rows = db
          .prepare(
            `SELECT host_key, expires_utc, is_persistent${hasTop ? ', top_frame_site_key' : ''} FROM cookies`,
          )
          .all();
        for (const row of rows) {
          const hk = prop(row, 'host_key');
          if (
            typeof hk === 'string' &&
            hk.trim() &&
            rowExpirySec(row, nowBig) !== 'expired' &&
            !sqlitePartition(row, hasTop, false).partitionKeyOpaque
          ) {
            addSiteCount(counts, hk);
          }
        }
      } finally {
        await cleanup();
      }
      return { status: 'ok', sites: toSortedSites(counts) };
    }
    if (opened.status === 'remote_debugging_required' && platform === 'win32') {
      if (!(await canUseCdpForProfile(ctx.realRoot, profileId, ctx.state))) {
        return { status: 'cdp_profile_ineligible', sites: [] };
      }
      const cdp = await tryExtractViaCdp(
        ctx.realRoot,
        deps,
        nowSec,
        deps?.cdpTimeoutMs ?? DEFAULT_TIMEOUT_MS,
        (domain) => Boolean(importableSiteFor(domain)),
      );
      if (cdp !== null) {
        for (const c of cdp) {
          if (!c.partitionKeyOpaque) {
            addSiteCount(counts, c.domain);
          }
        }
        return { status: 'ok', sites: toSortedSites(counts) };
      }
    }
    return { status: opened.status, sites: [] };
  } catch {
    return { status: 'error', sites: [] };
  }
}
