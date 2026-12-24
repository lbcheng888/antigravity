import type { IpcMainInvokeEvent } from 'electron';
import {
  getCookieSiteForDomain,
  isExcludedGoogleAuthSite,
  isValidChromeProfileId,
  listChromeCookieSites,
  listChromeProfiles,
  type ChromeCookieSiteEntry,
  type ChromeProfileInfo,
  type ListChromeCookieSitesResult,
} from './chromeCookieImporter';
import {
  importChromeCookiesForSite,
  type ImportChromeCookiesResult,
} from './chromeCookieWriter';
import { VALID_PARTITION_RE } from './constants';
import { isAuthorizedHubMainFrameEvent } from './wcvIpcHandlers';

export const LIST_CHROME_PROFILES_CHANNEL = 'list-chrome-profiles';
export const LIST_CHROME_COOKIE_SITES_CHANNEL = 'list-chrome-cookie-sites';
export const IMPORT_CHROME_COOKIES_FOR_SITE_CHANNEL =
  'import-chrome-cookies-for-site';

export type RegisterChromeCookieChannel = (
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
) => void;

export interface ChromeCookieImportIpcDeps {
  isEnabled?: () => boolean;
  listProfiles?: () => Promise<ChromeProfileInfo[]>;
  listCookieSites?: (profileId: string) => Promise<ListChromeCookieSitesResult>;
  importCookiesForSite?: (
    partition: string,
    profileId: string,
    site: string,
  ) => Promise<ImportChromeCookiesResult>;
}

function assertAuthorizedSender(
  event: IpcMainInvokeEvent,
  channel: string,
): void {
  let authorized = false;
  try {
    // Require an explicit window getType and non-null mainFrame match before
    // isAuthorizedHubMainFrameEvent, which treats missing getType as 'window'
    // and skips frame identity when mainFrame becomes null during teardown.
    const s = event?.sender;
    authorized = Boolean(
      s &&
        typeof s.getType === 'function' &&
        s.getType() === 'window' &&
        Boolean(s.mainFrame) &&
        event.senderFrame === s.mainFrame &&
        isAuthorizedHubMainFrameEvent(event),
    );
  } catch {
    authorized = false;
  }
  if (!authorized) {
    throw new Error(`Unauthorized ${channel} sender`);
  }
}

function readPlainProperty(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return undefined;
  }
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function sanitizeListCookieSitesResult(
  result: unknown,
): ListChromeCookieSitesResult {
  const status = readPlainProperty(result, 'status');
  if (
    status === 'remote_debugging_required' ||
    status === 'cdp_profile_ineligible'
  ) {
    return { status, sites: [] };
  }
  const rawSites = readPlainProperty(result, 'sites');
  if (status === 'ok' && Array.isArray(rawSites)) {
    const sites: ChromeCookieSiteEntry[] = [];
    for (const item of rawSites) {
      const site = readPlainProperty(item, 'site');
      const cookieCount = readPlainProperty(item, 'cookieCount');
      if (
        typeof site === 'string' &&
        site.length > 0 &&
        !isExcludedGoogleAuthSite(site) &&
        typeof cookieCount === 'number' &&
        Number.isInteger(cookieCount) &&
        cookieCount > 0
      ) {
        sites.push({ site, cookieCount });
      }
    }
    return { status: 'ok', sites };
  }
  return { status: 'error', sites: [] };
}

function sanitizeImportCookiesResult(
  result: unknown,
): ImportChromeCookiesResult {
  const status = readPlainProperty(result, 'status');
  const importedCount = readPlainProperty(result, 'importedCount');
  if (
    status === 'imported' &&
    typeof importedCount === 'number' &&
    Number.isInteger(importedCount) &&
    importedCount > 0
  ) {
    return { status: 'imported', importedCount };
  }
  if (
    status === 'empty' ||
    status === 'remote_debugging_required' ||
    status === 'cdp_profile_ineligible'
  ) {
    return { status, importedCount: 0 };
  }
  return { status: 'error', importedCount: 0 };
}

/**
 * Registers main-frame-authorized Chrome cookie import IPC handlers through
 * `registerChannel` (typically `localOnly` in `ipcHandlers.ts`).
 */
export function registerChromeCookieImportIpcHandlers(
  registerChannel: RegisterChromeCookieChannel,
  deps?: ChromeCookieImportIpcDeps,
): void {
  const isEnabled = (): boolean => {
    try {
      return deps?.isEnabled?.() === true;
    } catch {
      return false;
    }
  };
  const listProfiles = deps?.listProfiles ?? (() => listChromeProfiles());
  const listCookieSites =
    deps?.listCookieSites ??
    ((profileId: string) => listChromeCookieSites(profileId));
  const importCookiesForSite =
    deps?.importCookiesForSite ??
    ((partition: string, profileId: string, site: string) =>
      importChromeCookiesForSite(partition, profileId, site));

  // Closure-scoped per-profile single-flight guards (never global).
  // Coalesces concurrent list calls (e.g., React StrictMode double-mount) while
  // rejecting any concurrent import or list-during-import on the same profile.
  const inFlightList = new Map<string, Promise<ListChromeCookieSitesResult>>();
  const inFlightImport = new Set<string>();

  registerChannel(
    LIST_CHROME_PROFILES_CHANNEL,
    async (event: IpcMainInvokeEvent): Promise<ChromeProfileInfo[]> => {
      assertAuthorizedSender(event, LIST_CHROME_PROFILES_CHANNEL);
      if (!isEnabled()) {
        return [];
      }
      try {
        const rawProfiles = await listProfiles();
        if (!Array.isArray(rawProfiles)) {
          throw new Error('Failed to list Chrome profiles');
        }
        const profiles: ChromeProfileInfo[] = [];
        for (const entry of rawProfiles) {
          const id = readPlainProperty(entry, 'id');
          const displayName = readPlainProperty(entry, 'displayName');
          if (
            typeof id === 'string' &&
            id.length > 0 &&
            typeof displayName === 'string' &&
            displayName.length > 0
          ) {
            profiles.push({ id, displayName });
          }
        }
        return profiles;
      } catch {
        throw new Error('Failed to list Chrome profiles');
      }
    },
  );

  registerChannel(
    LIST_CHROME_COOKIE_SITES_CHANNEL,
    async (
      event: IpcMainInvokeEvent,
      profileId: unknown,
    ): Promise<ListChromeCookieSitesResult> => {
      assertAuthorizedSender(event, LIST_CHROME_COOKIE_SITES_CHANNEL);
      if (!isEnabled()) {
        return { status: 'error', sites: [] };
      }
      if (typeof profileId !== 'string' || !isValidChromeProfileId(profileId)) {
        return { status: 'error', sites: [] };
      }
      if (inFlightImport.has(profileId)) {
        return { status: 'error', sites: [] };
      }
      const existing = inFlightList.get(profileId);
      if (existing) {
        return existing;
      }
      let finished = false;
      const task = (async (): Promise<ListChromeCookieSitesResult> => {
        try {
          return sanitizeListCookieSitesResult(
            await listCookieSites(profileId),
          );
        } catch {
          return { status: 'error', sites: [] };
        } finally {
          finished = true;
          inFlightList.delete(profileId);
        }
      })();
      if (!finished) {
        inFlightList.set(profileId, task);
      }
      return task;
    },
  );

  registerChannel(
    IMPORT_CHROME_COOKIES_FOR_SITE_CHANNEL,
    async (
      event: IpcMainInvokeEvent,
      partition: unknown,
      profileId: unknown,
      site: unknown,
    ): Promise<ImportChromeCookiesResult> => {
      assertAuthorizedSender(event, IMPORT_CHROME_COOKIES_FOR_SITE_CHANNEL);
      if (!isEnabled()) {
        return { status: 'error', importedCount: 0 };
      }
      if (
        typeof partition !== 'string' ||
        !VALID_PARTITION_RE.test(partition) ||
        typeof profileId !== 'string' ||
        !isValidChromeProfileId(profileId) ||
        typeof site !== 'string'
      ) {
        return { status: 'error', importedCount: 0 };
      }
      const normalizedSite = getCookieSiteForDomain(site);
      if (
        !normalizedSite ||
        isExcludedGoogleAuthSite(site) ||
        isExcludedGoogleAuthSite(normalizedSite)
      ) {
        return { status: 'error', importedCount: 0 };
      }
      if (inFlightImport.has(profileId) || inFlightList.has(profileId)) {
        return { status: 'error', importedCount: 0 };
      }
      inFlightImport.add(profileId);
      try {
        return sanitizeImportCookiesResult(
          await importCookiesForSite(partition, profileId, site),
        );
      } catch {
        return { status: 'error', importedCount: 0 };
      } finally {
        inFlightImport.delete(profileId);
      }
    },
  );
}
