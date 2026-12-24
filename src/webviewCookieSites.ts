import {
  session,
  webContents,
  type Cookie,
  type IpcMainInvokeEvent,
  type Session,
  type WebFrameMain,
} from 'electron';
import { getSchemefulSite } from './guestCrossSiteCredentials';

/**
 * Partition-keyed cookie and site data controls for the built-in browser
 * (Settings → Browser in the agent UI toolkit). The renderer reaches them as
 * `electronNative.listWebviewCookieSites`, `clearWebviewCookiesForSite` and
 * `clearAllWebviewData`; the contract lives in the toolkit's
 * `electronNativeFeature.ts`:
 * - Only `persist:hub-browser-*` partitions are served, so the renderer can't
 *   reach the Hub's own session or any other one.
 * - Cookie names and values never leave the main process: listing returns a
 *   registrable domain and a count per site.
 * - Errors never carry a site, URL or partition (the renderer reports them to
 *   telemetry), so invalid input resolves `[]` / `false` instead of throwing.
 */
export const WEBVIEW_LIST_COOKIE_SITES_CHANNEL = 'webview:list-cookie-sites';
export const WEBVIEW_CLEAR_COOKIES_FOR_SITE_CHANNEL =
  'webview:clear-cookies-for-site';
export const WEBVIEW_CLEAR_ALL_DATA_CHANNEL = 'webview:clear-all-data';

/** Prefix of every built-in browser partition (account and anonymous). */
export const HUB_BROWSER_PARTITION_PREFIX = 'persist:hub-browser-';
const HUB_BROWSER_PARTITION_RE = /^persist:hub-browser-[A-Za-z0-9_-]{1,128}$/;

/** Longest DNS name, plus room for IPv6 brackets. */
const MAX_SITE_LENGTH = 255;
const SITE_CHARS_RE = /^[a-z0-9._:[\]-]+$/;

export interface WebviewCookieSiteEntry {
  site: string;
  cookieCount: number;
}

export type RegisterWebviewCookieSiteChannel = (
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
) => void;

/** Returns whether `partition` is a built-in browser partition this bridge serves. */
export function isHubBrowserPartition(
  partition: unknown,
): partition is string {
  return (
    typeof partition === 'string' && HUB_BROWSER_PARTITION_RE.test(partition)
  );
}

/**
 * Lowercases `domain` and strips leading and trailing dots, so `.Example.COM`
 * and `example.com` compare equal. Returns `''` for anything else.
 */
export function normalizeCookieDomain(domain: unknown): string {
  if (typeof domain !== 'string') {
    return '';
  }
  return domain.trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '');
}

function isIpOrSingleLabel(host: string): boolean {
  return (
    host.includes(':') ||
    host.startsWith('[') ||
    /^\d+(?:\.\d+){3}$/.test(host) ||
    !host.includes('.')
  );
}

/**
 * Returns the site (registrable domain, eTLD+1) that cookie domain `domain`
 * is listed under, or `''` if it has none.
 *
 * Always a suffix of the normalized domain, so clearing the returned site
 * (which also clears its subdomains) removes every cookie listed under it.
 * IP addresses, single-label and `*.localhost` hosts are their own site.
 * Registrable domains come from {@link getSchemefulSite}, the Hub's Public
 * Suffix List approximation.
 */
export function cookieSiteForDomain(domain: unknown): string {
  const host = normalizeCookieDomain(domain);
  if (!host) {
    return '';
  }
  if (isIpOrSingleLabel(host) || host.endsWith('.localhost')) {
    return host;
  }
  const schemeful = getSchemefulSite(`https://${host}/`);
  const site = schemeful.startsWith('https://')
    ? schemeful.slice('https://'.length)
    : '';
  // Fail safe: a site that isn't the host or one of its parents would make
  // "delete site" leave the listed cookies behind.
  return site && (host === site || host.endsWith(`.${site}`)) ? site : host;
}

/**
 * Whether cookie domain `domain` is `site` or a subdomain of it. Both sides
 * are compared case-insensitively, ignoring leading and trailing dots.
 */
export function cookieDomainMatchesSite(
  domain: unknown,
  site: unknown,
): boolean {
  const host = normalizeCookieDomain(domain);
  const target = normalizeCookieDomain(site);
  return (
    Boolean(host && target) && (host === target || host.endsWith(`.${target}`))
  );
}

/** Normalizes a renderer-supplied site, or returns `''` if it isn't one. */
export function normalizeSiteInput(site: unknown): string {
  const normalized = normalizeCookieDomain(site);
  if (
    !normalized ||
    normalized.length > MAX_SITE_LENGTH ||
    !SITE_CHARS_RE.test(normalized)
  ) {
    return '';
  }
  return normalized;
}

/** Groups `cookies` by {@link cookieSiteForDomain}, sorted by site. */
export function groupCookiesBySite(
  cookies: readonly Pick<Cookie, 'domain'>[],
): WebviewCookieSiteEntry[] {
  const counts = new Map<string, number>();
  for (const cookie of cookies) {
    const site = cookieSiteForDomain(cookie.domain);
    if (site) {
      counts.set(site, (counts.get(site) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([site, cookieCount]) => ({ site, cookieCount }));
}

/** URL that `Session.cookies.remove` needs to target `cookie`. */
function removalUrlFor(cookie: Cookie): string {
  const host = normalizeCookieDomain(cookie.domain);
  const hostPart =
    host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const cookiePath =
    typeof cookie.path === 'string' && cookie.path.startsWith('/')
      ? cookie.path
      : '/';
  return `${cookie.secure ? 'https' : 'http'}://${hostPart}${cookiePath}`;
}

/** Lists cookie sites in `ses`; see {@link groupCookiesBySite}. */
export async function listWebviewCookieSites(
  ses: Session,
): Promise<WebviewCookieSiteEntry[]> {
  return groupCookiesBySite(await ses.cookies.get({}));
}

/** Runs `action`, ignoring a failure (for best-effort cleanup steps). */
async function bestEffort(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch {
    // Best effort: the caller re-checks or doesn't depend on the result.
  }
}

/**
 * Removes every cookie in `ses` whose domain is `site` or a subdomain of it
 * (case-insensitive, ignoring a leading `.`). Resolves `false` for an invalid
 * `site`, and `true` only if no matching cookie is left afterwards.
 */
export async function clearWebviewCookiesForSite(
  ses: Session,
  site: unknown,
): Promise<boolean> {
  const target = normalizeSiteInput(site);
  if (!target) {
    return false;
  }
  const matching = (await ses.cookies.get({})).filter((c) =>
    cookieDomainMatchesSite(c.domain, target),
  );
  await Promise.all(
    matching.map((c) =>
      bestEffort(() => ses.cookies.remove(removalUrlFor(c), c.name)),
    ),
  );
  await bestEffort(async () => ses.cookies.flushStore?.());
  const left = (await ses.cookies.get({})).some((c) =>
    cookieDomainMatchesSite(c.domain, target),
  );
  return !left;
}

/**
 * How long one frame may take to clear its sessionStorage. A hung tab must not
 * keep Clear spinning: the step is best effort, so it gives up on that frame.
 */
export const SESSION_STORAGE_CLEAR_TIMEOUT_MS = 2000;

/** Rejects if `promise` hasn't settled within `ms`. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs in each frame's main world: `WebFrameMain` has no isolated-world
 * variant, and subframes need it too. Best-effort, so a page that patches
 * `Storage.prototype.clear` or `window.sessionStorage` can keep its own
 * sessionStorage until the tab closes; cookies, persistent storage and caches
 * are cleared by the session calls regardless.
 */
const CLEAR_SESSION_STORAGE_JS =
  '(() => { try { window.sessionStorage.clear(); } catch (e) {} })()';

/**
 * Clears all cookies, site storage, HTTP cache and auth cache in `ses`, closes
 * its open connections (so a keep-alive socket can't carry old credentials),
 * and clears sessionStorage in `liveFrames` (every frame of the session's live
 * guests): Electron's `clearStorageData` can't reach sessionStorage, and a
 * reload keeps it. A frame that can't run script (gone or navigating) or
 * takes longer than {@link SESSION_STORAGE_CLEAR_TIMEOUT_MS} is skipped.
 */
export async function clearAllWebviewData(
  ses: Session,
  liveFrames: readonly Pick<WebFrameMain, 'executeJavaScript'>[],
): Promise<boolean> {
  await ses.closeAllConnections?.();
  await ses.clearStorageData();
  await ses.clearCache();
  await ses.clearAuthCache();
  await bestEffort(async () => ses.cookies.flushStore?.());
  await Promise.all(
    liveFrames.map((frame) =>
      bestEffort(async () =>
        withTimeout(
          frame.executeJavaScript(CLEAR_SESSION_STORAGE_JS),
          SESSION_STORAGE_CLEAR_TIMEOUT_MS,
        ),
      ),
    ),
  );
  return true;
}

/** Every frame of every live `WebContents` (guests) using `ses`. */
function liveFramesOf(ses: Session): WebFrameMain[] {
  const frames: WebFrameMain[] = [];
  for (const wc of webContents.getAllWebContents()) {
    if (wc.isDestroyed() || wc.session !== ses) {
      continue;
    }
    try {
      frames.push(...wc.mainFrame.framesInSubtree);
    } catch {
      // A crashed or closing guest has no frames to clear.
    }
  }
  return frames;
}

/**
 * Registers the three IPC channels through `register` (the Hub's `localOnly`,
 * which refuses SSH windows). `isTrustedSender` gates every call; an
 * untrusted sender gets an error that names only the channel.
 */
export function registerWebviewCookieSiteHandlers(
  register: RegisterWebviewCookieSiteChannel,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  const guard = (channel: string, event: IpcMainInvokeEvent): void => {
    if (!isTrustedSender(event)) {
      throw new Error(`Unauthorized ${channel} sender`);
    }
  };
  const sessionFor = (partition: string): Session =>
    session.fromPartition(partition);

  register(
    WEBVIEW_LIST_COOKIE_SITES_CHANNEL,
    async (
      event: IpcMainInvokeEvent,
      partition: unknown,
    ): Promise<WebviewCookieSiteEntry[]> => {
      guard(WEBVIEW_LIST_COOKIE_SITES_CHANNEL, event);
      if (!isHubBrowserPartition(partition)) {
        return [];
      }
      try {
        return await listWebviewCookieSites(sessionFor(partition));
      } catch {
        // Reject (not `[]`) so Settings shows its load error and retry
        // instead of "no sites"; the fixed message carries no partition.
        throw new Error(`${WEBVIEW_LIST_COOKIE_SITES_CHANNEL} failed`);
      }
    },
  );

  register(
    WEBVIEW_CLEAR_COOKIES_FOR_SITE_CHANNEL,
    async (
      event: IpcMainInvokeEvent,
      partition: unknown,
      site: unknown,
    ): Promise<boolean> => {
      guard(WEBVIEW_CLEAR_COOKIES_FOR_SITE_CHANNEL, event);
      const normalizedSite = normalizeSiteInput(site);
      if (!isHubBrowserPartition(partition) || !normalizedSite) {
        return false;
      }
      try {
        return await clearWebviewCookiesForSite(
          sessionFor(partition),
          normalizedSite,
        );
      } catch {
        return false;
      }
    },
  );

  register(
    WEBVIEW_CLEAR_ALL_DATA_CHANNEL,
    async (event: IpcMainInvokeEvent, partition: unknown): Promise<boolean> => {
      guard(WEBVIEW_CLEAR_ALL_DATA_CHANNEL, event);
      if (!isHubBrowserPartition(partition)) {
        return false;
      }
      try {
        const ses = sessionFor(partition);
        return await clearAllWebviewData(ses, liveFramesOf(ses));
      } catch {
        return false;
      }
    },
  );
}
