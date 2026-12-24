/**
 * Pure, Electron-free local Chrome Stable profile containment, symlink-safe
 * POSIX `O_NOFOLLOW` + `fstat` file reads, and personal-profile-only gating.
 *
 * Blocks corporate, Google Workspace, and enterprise-managed profiles using
 * profile-level metadata in `Local State` (`profile.info_cache`) and
 * `<profile>/Preferences` (`account_info[]`, `accountcapabilities`,
 * `google.services`, `profile`), failing closed on corrupt or symlinked files
 * while allowing personal `@gmail.com`, `NO_HOSTED_DOMAIN` consumer accounts,
 * signed-out local profiles, and Family Link `managed_user_id`.
 */
import * as fs from 'fs';
import * as path from 'path';
import { getChromeUserDataDirs } from './chromePaths';

/** Email domains treated as corporate/internal Google accounts. */
const CORP_EMAIL_DOMAINS: readonly string[] = [
  'google.com',
  'googleplex.com',
  'googlers.com',
  'corp.goog',
  'cloud.goog',
  'googleprod.com',
];

/**
 * Chromium `Local State` / `Preferences` string keys indicating enterprise
 * profile management (verified against `profile_attributes_entry.cc`).
 */
const ENTERPRISE_STR_KEYS: readonly string[] = [
  'enterprise_label',
  'profile_management_id',
  'profile_management_enrollment_token',
  'profile_management_oidc_auth_token',
  'profile_management_oidc_id_token',
  'profile_management_oidc_state',
];

const CAPABILITY_KEYS: readonly string[] = [
  'is_subject_to_enterprise_policies',
  'is_subject_to_account_level_enterprise_policies',
  'accountcapabilities/is_subject_to_enterprise_policies',
  'accountcapabilities/is_subject_to_account_level_enterprise_policies',
];

const FORBIDDEN_PROFILE_ID_CHAR_RE = /[/\\:]/;
const MAX_METADATA_FILE_BYTES = 16 * 1024 * 1024;

/** Errno codes indicating Chrome currently holds a lock on a Windows DB file. */
export const LOCK_ERRNOS: ReadonlySet<string> = new Set([
  'EBUSY',
  'EPERM',
  'EACCES',
]);

// Guard POSIX-only flags with `?? 0` so `win32` falls back without NaN.
const NOFOLLOW_READ_FLAGS =
  fs.constants.O_RDONLY |
  (fs.constants.O_NOFOLLOW ?? 0) |
  (fs.constants.O_NONBLOCK ?? 0);

export type OpenFileResult =
  | { kind: 'open'; handle: fs.promises.FileHandle; size: number }
  | { kind: 'missing' }
  | { kind: 'locked' }
  | { kind: 'error' };

export type ReadTextResult =
  | { kind: 'ok'; text: string }
  | { kind: 'missing' }
  | { kind: 'locked' }
  | { kind: 'error' };

export type ReadJsonResult =
  | { kind: 'ok'; value: Record<string, unknown> }
  | { kind: 'missing' }
  | { kind: 'error' };

export type LocalStateResult =
  | {
      kind: 'ok';
      infoCache: Map<string, unknown> | null;
      lastUsed: string | null;
      lastActiveProfiles: string[] | null;
    }
  | { kind: 'missing' }
  | { kind: 'error' };

export interface AllowedProfileContext {
  realRoot: string;
  profileDir: string;
  state: LocalStateResult;
}

export interface ChromeUserDataDirDeps {
  chromeUserDataDir?: string;
}

export const toDirPrefix = (d: string): string =>
  d.endsWith(path.sep) ? d : `${d}${path.sep}`;

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const prop = (v: unknown, key: string): unknown =>
  isPlainObject(v) ? Object.getOwnPropertyDescriptor(v, key)?.value : undefined;

export const errnoCode = (err: unknown): string => {
  const code =
    typeof err === 'object' && err !== null
      ? Object.getOwnPropertyDescriptor(err, 'code')?.value
      : undefined;
  return typeof code === 'string' ? code : '';
};

export const hasAsciiControlChar = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f) {
      return true;
    }
  }
  return false;
};

export const matchesSuffix = (host: string, list: readonly string[]): boolean =>
  list.some((s) => host === s || host.endsWith(`.${s}`));

/**
 * Chromium `signin::Tribool`: kUnknown = -1, kFalse = 0, kTrue = 1 (also accept
 * boolean true/false). Treating `-1` as false avoids false-positiving on fresh
 * or signed-out personal profiles (`profile_attributes_entry.cc`).
 */
const isTriboolTrueOrInvalid = (v: unknown): boolean =>
  v !== undefined && v !== null && v !== false && v !== 0 && v !== -1;

const isHostedDomainManaged = (raw: unknown): boolean => {
  if (raw === undefined || raw === null) {
    return false;
  }
  if (typeof raw !== 'string') {
    return true;
  }
  const t = raw.trim();
  return t.length > 0 && t.toUpperCase() !== 'NO_HOSTED_DOMAIN';
};

const isCorpGoogleEmail = (raw: unknown): boolean => {
  if (typeof raw !== 'string') {
    return false;
  }
  const s = raw.trim().toLowerCase();
  const at = s.lastIndexOf('@');
  const d = at > 0 ? s.slice(at + 1).replace(/\.+$/, '') : '';
  return d.length > 0 && matchesSuffix(d, CORP_EMAIL_DOMAINS);
};

const hasEnterpriseMarkers = (obj: unknown): boolean =>
  isTriboolTrueOrInvalid(prop(obj, 'is_managed')) ||
  isTriboolTrueOrInvalid(prop(obj, 'user_accepted_account_management')) ||
  ENTERPRISE_STR_KEYS.some((k) => {
    const v = prop(obj, k);
    return (
      v !== undefined &&
      v !== null &&
      (typeof v !== 'string' || v.trim() !== '')
    );
  });

const classifyErr = (
  err: unknown,
): { kind: 'missing' } | { kind: 'locked' } | { kind: 'error' } => {
  const code = errnoCode(err);
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return { kind: 'missing' };
  }
  return LOCK_ERRNOS.has(code) ? { kind: 'locked' } : { kind: 'error' };
};

/**
 * Resolves Chrome Stable's local User Data directory
 * (`getChromeUserDataDirs()[0]`). Beta/Canary-only installs return `null`
 * unless `chromeUserDataDir` override is provided.
 */
export function resolveChromeUserDataDir(
  deps?: ChromeUserDataDirDeps,
): string | null {
  return deps?.chromeUserDataDir !== undefined
    ? deps.chromeUserDataDir || null
    : (getChromeUserDataDirs()[0] ?? null);
}

/** Validates that `profileId` is a single safe directory name under User Data. */
export function isValidChromeProfileId(profileId: unknown): profileId is string {
  return (
    typeof profileId === 'string' &&
    profileId.length > 0 &&
    profileId.trim() === profileId &&
    profileId !== '.' &&
    !profileId.includes('..') &&
    !FORBIDDEN_PROFILE_ID_CHAR_RE.test(profileId) &&
    !hasAsciiControlChar(profileId)
  );
}

/**
 * Opens a regular file inside `realRoot` without following symlinks on any
 * intermediate directory or the final component, using POSIX
 * `O_NOFOLLOW | O_NONBLOCK` (`?? 0` guarded for `win32`) plus `fstat`.
 */
export async function openContainedFileNoFollow(
  realRoot: string,
  relSegments: readonly string[],
): Promise<OpenFileResult> {
  if (relSegments.length === 0) {
    return { kind: 'error' };
  }
  const prefix = toDirPrefix(realRoot);
  let cur = realRoot;
  for (let i = 0; i < relSegments.length; i++) {
    const seg = relSegments[i];
    if (!seg || seg === '.' || seg === '..' || /[/\\]/.test(seg)) {
      return { kind: 'error' };
    }
    cur = path.resolve(cur, seg);
    if (!cur.startsWith(prefix)) {
      return { kind: 'error' };
    }
    try {
      const ls = await fs.promises.lstat(cur);
      const isFinal = i === relSegments.length - 1;
      if (ls.isSymbolicLink() || (isFinal ? !ls.isFile() : !ls.isDirectory())) {
        return { kind: 'error' };
      }
    } catch (err) {
      return classifyErr(err);
    }
  }
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(cur, NOFOLLOW_READ_FLAGS);
  } catch (err) {
    return classifyErr(err);
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      await handle.close().catch(() => {});
      return { kind: 'error' };
    }
    return { kind: 'open', handle, size: stat.size };
  } catch (err) {
    await handle.close().catch(() => {});
    return LOCK_ERRNOS.has(errnoCode(err))
      ? { kind: 'locked' }
      : { kind: 'error' };
  }
}

/** Reads a contained UTF-8 text file without following symlinks, capped at `maxBytes`. */
export async function readContainedTextNoFollow(
  realRoot: string,
  relSegments: readonly string[],
  maxBytes: number = MAX_METADATA_FILE_BYTES,
): Promise<ReadTextResult> {
  const opened = await openContainedFileNoFollow(realRoot, relSegments);
  if (opened.kind !== 'open') {
    return opened;
  }
  try {
    if (opened.size > maxBytes) {
      return { kind: 'error' };
    }
    const buf = await opened.handle.readFile();
    return buf.byteLength > maxBytes
      ? { kind: 'error' }
      : { kind: 'ok', text: buf.toString('utf8') };
  } catch (err) {
    return LOCK_ERRNOS.has(errnoCode(err))
      ? { kind: 'locked' }
      : { kind: 'error' };
  } finally {
    await opened.handle.close().catch(() => {});
  }
}

/** Reads and parses a contained JSON object without following symlinks. */
export async function readJsonObjectNoFollow(
  realRoot: string,
  fileName: string,
): Promise<ReadJsonResult> {
  const raw = await readContainedTextNoFollow(realRoot, [fileName]);
  if (raw.kind !== 'ok') {
    return raw.kind === 'missing' ? { kind: 'missing' } : { kind: 'error' };
  }
  try {
    const parsed: unknown = JSON.parse(raw.text);
    return isPlainObject(parsed)
      ? { kind: 'ok', value: parsed }
      : { kind: 'error' };
  } catch {
    return { kind: 'error' };
  }
}

/** Reads `Local State` under `realRoot` without following symlinks. */
export async function readLocalState(
  realRoot: string,
): Promise<LocalStateResult> {
  const res = await readJsonObjectNoFollow(realRoot, 'Local State');
  if (res.kind !== 'ok') {
    return res;
  }
  const prof = prop(res.value, 'profile');
  if (prof === undefined) {
    return {
      kind: 'ok',
      infoCache: null,
      lastUsed: null,
      lastActiveProfiles: null,
    };
  }
  if (!isPlainObject(prof)) {
    return { kind: 'error' };
  }
  const rawCache = prop(prof, 'info_cache');
  const rawActive = prop(prof, 'last_active_profiles');
  if (
    (rawCache !== undefined && !isPlainObject(rawCache)) ||
    (rawActive !== undefined &&
      (!Array.isArray(rawActive) ||
        !rawActive.every((x): x is string => typeof x === 'string')))
  ) {
    return { kind: 'error' };
  }
  const rawLastUsed = prop(prof, 'last_used');
  return {
    kind: 'ok',
    infoCache: rawCache ? new Map(Object.entries(rawCache)) : null,
    lastUsed:
      typeof rawLastUsed === 'string' && rawLastUsed.trim()
        ? rawLastUsed
        : null,
    lastActiveProfiles: rawActive ?? null,
  };
}

/** Returns true if a `Local State` `info_cache` entry signals corp/managed ownership. */
export const isCorpOrManagedInfoCacheEntry = (entry: unknown): boolean =>
  !isPlainObject(entry) ||
  isHostedDomainManaged(prop(entry, 'hosted_domain')) ||
  hasEnterpriseMarkers(entry) ||
  isCorpGoogleEmail(prop(entry, 'user_name'));

const isAccountManaged = (acc: unknown): boolean => {
  if (!isPlainObject(acc)) {
    return true;
  }
  if (
    isHostedDomainManaged(prop(acc, 'hd')) ||
    isHostedDomainManaged(prop(acc, 'hosted_domain')) ||
    isTriboolTrueOrInvalid(prop(acc, 'is_managed_account')) ||
    hasEnterpriseMarkers(acc) ||
    isCorpGoogleEmail(prop(acc, 'email'))
  ) {
    return true;
  }
  const caps = prop(acc, 'accountcapabilities');
  if (caps !== undefined && caps !== null) {
    if (!isPlainObject(caps)) {
      return true;
    }
    if (CAPABILITY_KEYS.some((k) => isTriboolTrueOrInvalid(prop(caps, k)))) {
      return true;
    }
  }
  return false;
};

/** Returns true if `<realProfileDir>/Preferences` signals corp/managed ownership or cannot be parsed. */
export async function isCorpOrManagedPreferences(
  realProfileDir: string,
): Promise<boolean> {
  const res = await readJsonObjectNoFollow(realProfileDir, 'Preferences');
  if (res.kind !== 'ok') {
    return res.kind !== 'missing';
  }
  const accounts = prop(res.value, 'account_info');
  if (
    accounts !== undefined &&
    accounts !== null &&
    (!Array.isArray(accounts) || accounts.some(isAccountManaged))
  ) {
    return true;
  }
  const google = prop(res.value, 'google');
  if (google !== undefined && google !== null) {
    const svc = isPlainObject(google) ? prop(google, 'services') : null;
    if (
      !isPlainObject(google) ||
      (svc !== undefined &&
        svc !== null &&
        (!isPlainObject(svc) ||
          isHostedDomainManaged(prop(svc, 'hosted_domain')) ||
          isCorpGoogleEmail(prop(svc, 'username')) ||
          isCorpGoogleEmail(prop(svc, 'last_username')) ||
          isCorpGoogleEmail(prop(svc, 'last_signed_in_username'))))
    ) {
      return true;
    }
  }
  const prof = prop(res.value, 'profile');
  return (
    prof !== undefined &&
    prof !== null &&
    (!isPlainObject(prof) || hasEnterpriseMarkers(prof))
  );
}

/** Resolves a User Data directory to its real path, returning `null` if missing or not a directory. */
export async function resolveRealUserDataRoot(
  dir: unknown,
): Promise<string | null> {
  if (typeof dir !== 'string' || !dir) {
    return null;
  }
  try {
    const realRoot = await fs.promises.realpath(path.resolve(dir));
    return (await fs.promises.stat(realRoot)).isDirectory() ? realRoot : null;
  } catch {
    return null;
  }
}

/** Resolves a single profile directory under `realRoot`, rejecting symlinks and escapes. */
export async function resolveProfileDirUnderRealRoot(
  realRoot: string,
  profileId: string,
): Promise<string | null> {
  if (!isValidChromeProfileId(profileId)) {
    return null;
  }
  const candidate = path.resolve(realRoot, profileId);
  if (!candidate.startsWith(toDirPrefix(realRoot))) {
    return null;
  }
  try {
    const ls = await fs.promises.lstat(candidate);
    if (ls.isSymbolicLink() || !ls.isDirectory()) {
      return null;
    }
    const realTarget = await fs.promises.realpath(candidate);
    return realTarget.startsWith(toDirPrefix(realRoot)) ? realTarget : null;
  } catch {
    return null;
  }
}

/** Resolves and verifies that `profileId` is an existing personal/signed-out profile. */
export async function resolveAllowedProfileContext(
  userDataDir: string | null | undefined,
  profileId: string,
): Promise<AllowedProfileContext | null> {
  const realRoot = isValidChromeProfileId(profileId)
    ? await resolveRealUserDataRoot(userDataDir)
    : null;
  const profileDir = realRoot
    ? await resolveProfileDirUnderRealRoot(realRoot, profileId)
    : null;
  if (!realRoot || !profileDir) {
    return null;
  }
  const state = await readLocalState(realRoot);
  const blocked =
    state.kind === 'error' ||
    (state.kind === 'ok' &&
      state.infoCache?.has(profileId) &&
      isCorpOrManagedInfoCacheEntry(state.infoCache.get(profileId))) ||
    (await isCorpOrManagedPreferences(profileDir));
  return blocked ? null : { realRoot, profileDir, state };
}
