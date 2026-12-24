import {
  session,
  webContents,
  WebContentsView,
  type CookiesSetDetails,
  type Debugger,
  type Session,
  type WebContents,
} from 'electron';
import * as net from 'net';
import type { ExtractedChromeCookie } from './chromeCookieCdp';
import {
  extractChromeCookies,
  getCookieSiteForDomain,
  isExcludedGoogleAuthSite,
  isValidChromeProfileId,
  type ExtractChromeCookiesResult,
} from './chromeCookieImporter';
import { VALID_PARTITION_RE } from './constants';
import { ensureGuestDebuggerAttached } from './guestDebugger';

export type ImportChromeCookiesResult =
  | { status: 'imported'; importedCount: number }
  | { status: 'empty'; importedCount: 0 }
  | { status: 'remote_debugging_required'; importedCount: 0 }
  | { status: 'cdp_profile_ineligible'; importedCount: 0 }
  | { status: 'error'; importedCount: 0 };

interface ChipsCookieParams {
  url: string;
  name: string;
  value: string;
  domain?: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires?: number;
  sameSite?: 'None' | 'Lax' | 'Strict';
  partitionKey: {
    topLevelSite: string;
    hasCrossSiteAncestor: boolean;
  };
}

type PreparedCookie =
  | { kind: 'standard'; details: CookiesSetDetails }
  | { kind: 'chips'; params: ChipsCookieParams };

interface TransientViewLike {
  webContents: WebContents;
}

export interface ChromeCookieWriterDeps {
  extractCookies?: (
    profileId: string,
    opts?: { site?: string },
  ) => Promise<ExtractChromeCookiesResult>;
  getSessionFromPartition?: (partition: string) => Session;
  getAllWebContents?: () => WebContents[];
  createTransientView?: (opts: {
    webPreferences: {
      partition: string;
      nodeIntegration: boolean;
      contextIsolation: boolean;
      sandbox: boolean;
    };
  }) => TransientViewLike;
}

const CDP_SAME_SITE_MAP = new Map<string, 'None' | 'Lax' | 'Strict'>([
  ['no_restriction', 'None'],
  ['lax', 'Lax'],
  ['strict', 'Strict'],
]);

const errResult = (): ImportChromeCookiesResult => ({
  status: 'error',
  importedCount: 0,
});

const isDead = (wc: WebContents): boolean =>
  Boolean(wc.isDestroyed() || wc.isCrashed?.());

async function sendChipsCookie(
  dbg: Debugger,
  params: ChipsCookieParams,
): Promise<number> {
  const res: unknown = await dbg.sendCommand('Network.setCookie', params);
  const ok =
    typeof res === 'object' &&
    res !== null &&
    !Array.isArray(res) &&
    Object.getOwnPropertyDescriptor(res, 'success')?.value === true;
  return ok ? 1 : 0;
}

function prepareCookieWrite(
  cookie: ExtractedChromeCookie,
  normalizedSite: string,
): PreparedCookie | null {
  if (
    cookie.partitionKeyOpaque === true ||
    typeof cookie.name !== 'string' ||
    typeof cookie.value !== 'string' ||
    typeof cookie.domain !== 'string' ||
    getCookieSiteForDomain(cookie.domain) !== normalizedSite ||
    isExcludedGoogleAuthSite(cookie.domain)
  ) {
    return null;
  }
  const rawTop = cookie.partitionTopLevelSite;
  const topLevelSite = typeof rawTop === 'string' ? rawTop.trim() : undefined;
  if (
    rawTop !== undefined &&
    (!topLevelSite || topLevelSite.toLowerCase() === 'null')
  ) {
    return null;
  }
  const trimmed = cookie.domain.trim().toLowerCase();
  const hasDot = trimmed.startsWith('.');
  const rawHost = (hasDot ? trimmed.slice(1) : trimmed).replace(/\.+$/, '');
  if (!rawHost) {
    return null;
  }
  const bracketIpv6 = rawHost.includes(':') && !rawHost.startsWith('[');
  const urlHost = bracketIpv6 ? `[${rawHost}]` : rawHost;
  const isHost = cookie.name.startsWith('__Host-');
  const secure =
    Boolean(cookie.secure) || isHost || cookie.name.startsWith('__Secure-');
  const rawPath =
    !isHost && typeof cookie.path === 'string' && cookie.path
      ? cookie.path
      : '/';
  const cookiePath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  let originUrl: URL;
  try {
    originUrl = new URL(`${secure ? 'https' : 'http'}://${urlHost}/`);
  } catch {
    return null;
  }
  const host = originUrl.hostname.toLowerCase();
  if (!host || originUrl.port || originUrl.username || originUrl.password) {
    return null;
  }
  originUrl.pathname = cookiePath;
  // Derive domain from canonical `host` so WHATWG shorthand/octal/integer IPv4
  // forms (e.g. `.127.1` -> `127.0.0.1`) omit `domain` instead of failing with
  // `EXCLUDE_INVALID_DOMAIN`, and IDN domains emit canonical punycode.
  const includeDomain =
    hasDot && !isHost && !host.startsWith('[') && net.isIP(host) === 0;
  const exp = cookie.expirationDate;
  const validExp =
    !cookie.session && typeof exp === 'number' && Number.isFinite(exp) && exp > 0
      ? exp
      : undefined;
  const cdpSameSite = CDP_SAME_SITE_MAP.get(cookie.sameSite);
  const sameSite: CookiesSetDetails['sameSite'] = cdpSameSite
    ? cookie.sameSite
    : 'unspecified';
  const base = {
    url: originUrl.toString(),
    name: cookie.name,
    value: cookie.value,
    ...(includeDomain ? { domain: `.${host}` } : {}),
    path: cookiePath,
    secure,
    httpOnly: Boolean(cookie.httpOnly),
  };
  if (topLevelSite === undefined) {
    return {
      kind: 'standard',
      details: {
        ...base,
        ...(validExp !== undefined ? { expirationDate: validExp } : {}),
        sameSite,
      },
    };
  }
  return {
    kind: 'chips',
    params: {
      ...base,
      ...(validExp !== undefined ? { expires: validExp } : {}),
      ...(cdpSameSite ? { sameSite: cdpSameSite } : {}),
      partitionKey: {
        topLevelSite,
        hasCrossSiteAncestor: cookie.hasCrossSiteAncestor ?? true,
      },
    },
  };
}

function findReusableGuest(
  candidates: WebContents[],
  targetSession: Session,
): { wc: WebContents; dbg: Debugger } | null {
  for (const wc of candidates) {
    if (isDead(wc) || wc.session !== targetSession) {
      continue;
    }
    const wcType = typeof wc.getType === 'function' ? wc.getType() : 'window';
    const url = typeof wc.getURL === 'function' ? wc.getURL().trim() : 'ok';
    if (
      wcType === 'window' &&
      url.length > 0 &&
      !url.toLowerCase().startsWith('devtools:') &&
      wc.debugger &&
      ensureGuestDebuggerAttached(wc.debugger)
    ) {
      return { wc, dbg: wc.debugger };
    }
  }
  return null;
}

async function writeChipsViaTransientView(
  partition: string,
  cookies: ChipsCookieParams[],
  createView: NonNullable<ChromeCookieWriterDeps['createTransientView']>,
): Promise<number> {
  try {
    const transientView = createView({
      webPreferences: {
        partition,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    const transientWc = transientView.webContents;
    try {
      await transientWc.loadURL('about:blank');
      if (
        isDead(transientWc) ||
        !transientWc.debugger ||
        !ensureGuestDebuggerAttached(transientWc.debugger)
      ) {
        return 0;
      }
      let imported = 0;
      for (const params of cookies) {
        try {
          imported += await sendChipsCookie(transientWc.debugger, params);
        } catch {
          // Per-cookie CDP rejection or transient target failure.
        }
      }
      return imported;
    } finally {
      if (transientWc && !transientWc.isDestroyed()) {
        try {
          transientWc.close();
        } catch {
          // Ignore teardown race if the transient WebContents closed concurrently.
        }
      }
      // Keep transientView strongly referenced across awaits until after close().
      void transientView;
    }
  } catch {
    // Creation or about:blank navigation failed; fail closed for remaining CHIPS cookies.
    return 0;
  }
}

async function writeChipsCookies(
  partition: string,
  chipsParams: ChipsCookieParams[],
  targetSession: Session,
  deps?: ChromeCookieWriterDeps,
): Promise<number> {
  const defaultList =
    typeof webContents?.getAllWebContents === 'function'
      ? () => webContents.getAllWebContents()
      : () => [];
  const candidates = (deps?.getAllWebContents ?? defaultList)();
  const createView =
    deps?.createTransientView ?? ((opts) => new WebContentsView(opts));
  const reused = findReusableGuest(candidates, targetSession);
  if (!reused) {
    return writeChipsViaTransientView(partition, chipsParams, createView);
  }
  let imported = 0;
  for (let i = 0; i < chipsParams.length; i++) {
    try {
      imported += await sendChipsCookie(reused.dbg, chipsParams[i]);
    } catch {
      if (isDead(reused.wc) || !reused.dbg.isAttached()) {
        const rest = chipsParams.slice(i);
        return (
          imported +
          (await writeChipsViaTransientView(partition, rest, createView))
        );
      }
    }
  }
  return imported;
}

/**
 * Extracts cookies from `profileId` and writes cookies matching `site` into the
 * Hub browser session `partition`. Preserves standard and CHIPS partitioned
 * cookie attributes while failing closed on invalid inputs, excluded Google
 * auth domains, or total write failure. Never throws.
 */
export async function importChromeCookiesForSite(
  partition: string,
  profileId: string,
  site: string,
  deps?: ChromeCookieWriterDeps,
): Promise<ImportChromeCookiesResult> {
  try {
    const normalizedSite =
      typeof site === 'string' ? getCookieSiteForDomain(site) : '';
    if (
      typeof partition !== 'string' ||
      !VALID_PARTITION_RE.test(partition) ||
      !isValidChromeProfileId(profileId) ||
      !normalizedSite ||
      isExcludedGoogleAuthSite(site) ||
      isExcludedGoogleAuthSite(normalizedSite)
    ) {
      return errResult();
    }
    // Pass normalizedSite into extractChromeCookies so Tier 2 SQLite filters
    // rows by site before OS keyring lookup / decryption.
    const extract = deps?.extractCookies ?? extractChromeCookies;
    const extraction = await extract(profileId, { site: normalizedSite });
    if (
      extraction.status === 'remote_debugging_required' ||
      extraction.status === 'cdp_profile_ineligible'
    ) {
      return { status: extraction.status, importedCount: 0 };
    }
    if (extraction.status !== 'ok') {
      return errResult();
    }
    const standardCookies: CookiesSetDetails[] = [];
    const chipsCookies: ChipsCookieParams[] = [];
    for (const cookie of extraction.cookies) {
      const prepared = prepareCookieWrite(cookie, normalizedSite);
      if (prepared?.kind === 'standard') {
        standardCookies.push(prepared.details);
      } else if (prepared?.kind === 'chips') {
        chipsCookies.push(prepared.params);
      }
    }
    if (standardCookies.length === 0 && chipsCookies.length === 0) {
      return { status: 'empty', importedCount: 0 };
    }
    const sess = (
      deps?.getSessionFromPartition ?? ((p) => session.fromPartition(p))
    )(partition);
    let importedCount = 0;
    for (const details of standardCookies) {
      try {
        await sess.cookies.set(details);
        importedCount++;
      } catch {
        // Per-cookie validation or store rejection; continue remaining cookies.
      }
    }
    if (chipsCookies.length > 0) {
      importedCount += await writeChipsCookies(
        partition,
        chipsCookies,
        sess,
        deps,
      );
    }
    if (importedCount === 0) {
      return errResult();
    }
    try {
      await sess.cookies.flushStore?.();
    } catch {
      // Best-effort persistence flush; cookies are already live in targetSession.
    }
    return { status: 'imported', importedCount };
  } catch {
    return errResult();
  }
}
