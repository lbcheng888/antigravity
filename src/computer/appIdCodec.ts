/**
 * @fileoverview Shared, OS-neutral canonical app-ID normalization, validation,
 * and display-label formatting for Hub's Computer Use layer.
 *
 * Wire fields keep the `bundle_id` name across OSes and hold an OS-native
 * canonical app ID (reverse-DNS bundle ID on macOS, bare `.exe` basename on
 * Windows). Pure and Node-only (zero Electron or denylist imports) so
 * `src/computer`, `src/computerActuator`, and `src/desktopHost` share one
 * implementation. Sandboxed `src/preload.ts` intentionally keeps its own inline
 * mirror because Hub compiles with unbundled `tsc` and forbids relative runtime
 * `require()` calls there.
 *
 * Note on reserved synthetic IDs (e.g. `unbundled.exec.<hash32>.<slug>`):
 * four-segment lowercase dotted IDs satisfy {@link isAppId},
 * {@link isStrictDottedAppId}, and {@link looksLikeAppId}, and
 * {@link formatAppIdLabel} yields `<slug>` (except the literal slug `exe`,
 * which also matches {@link isExecutableAppId} and {@link hasExecutableSuffix}
 * and hits the OS-independent `.exe` suffix rule unless an OS-specific
 * {@link AppIdCodec} overrides it). Reserved-namespace policy and
 * denylist tiering stay in `appTiers.ts` and caller-owned denylists.
 */

export interface AppIdCodec {
  normalize(raw: string): string;
  key(appId: string): string;
  equals(a: string, b: string): boolean;
  isValid(v: unknown): v is string;
  isStrictDotted(v: unknown): v is string;
  isExecutable(v: unknown): v is string;
  hasExecutableSuffix(appId: string): boolean;
  stripExecutableSuffix(appId: string): string;
  looksLikeId(name: string, canonicalAppId?: string): boolean;
  formatLabel(appId: string): string;
}

/** Maximum canonical app-ID length in UTF-16 code units (ASCII). */
export const MAX_APP_ID_LENGTH = 255;

/**
 * Permissive canonical app-ID syntax (1..255 ASCII chars, starting with an
 * alphanumeric; no spaces, path separators, or control characters).
 */
export const BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

/**
 * Strict dotted app-ID syntax: at least two non-empty dot-separated segments,
 * each starting with an ASCII alphanumeric (no empty segments, trailing dots,
 * or leading `-`/`_` in a segment). Kept module-private (matching
 * {@link EXECUTABLE_APP_ID_RE}) and paired with {@link BUNDLE_ID_RE} in
 * {@link isStrictDottedAppId} to enforce {@link MAX_APP_ID_LENGTH}.
 */
const STRICT_DOTTED_APP_ID_RE =
  /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)+$/;

/**
 * Bare `.exe` basename syntax allowing `+` and internal ASCII spaces (e.g.
 * `notepad++.exe`, `My App.exe`). Kept distinct from {@link BUNDLE_ID_RE} so
 * consent, app policies, and final screenshots do not widen; raw AUMIDs (`!`)
 * remain excluded.
 */
const EXECUTABLE_APP_ID_RE =
  /^[A-Za-z0-9][A-Za-z0-9._+ -]{0,250}\.[Ee][Xx][Ee]$/;

const EXECUTABLE_SUFFIX_RE = /\.exe$/i;

/** Three or more dot-separated segments (avoids flagging names like `Paint.NET`). */
const REVERSE_DNS_LABEL_RE =
  /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*){2,}$/;

/**
 * Trims surrounding whitespace and lowercases a raw app ID or lookup key.
 * Use {@link appIdKey} instead when whitespace-padded inputs must not match
 * canonical entries in allowlists, denylists, or policy stores.
 */
export function normalizeAppId(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * Case-folds an app ID without trimming so whitespace-padded values never
 * collapse onto a validated canonical ID.
 */
export function appIdKey(appId: string): string {
  return appId.toLowerCase();
}

/**
 * Non-widening, case-insensitive equality for canonical app IDs. Never trims
 * whitespace, and empty strings never match each other.
 */
export function sameAppId(a: string, b: string): boolean {
  return a.length > 0 && a.toLowerCase() === b.toLowerCase();
}

/** Whether `v` matches {@link BUNDLE_ID_RE} (1..255 ASCII chars, no spaces). */
export function isAppId(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= MAX_APP_ID_LENGTH &&
    BUNDLE_ID_RE.test(v)
  );
}

/**
 * Whether `v` is a strict dotted canonical app ID (<= 255 chars, at least two
 * non-empty dot-separated segments starting with ASCII alphanumerics).
 */
export function isStrictDottedAppId(v: unknown): v is string {
  return isAppId(v) && STRICT_DOTTED_APP_ID_RE.test(v);
}

/**
 * Whether `v` is a bare `.exe` executable basename (<= 255 chars, allowing `+`
 * and single internal ASCII spaces, with no leading/trailing/pre-extension
 * spaces, `..`, path separators, colons, or `!` AUMIDs).
 */
export function isExecutableAppId(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length > 4 &&
    v.length <= MAX_APP_ID_LENGTH &&
    EXECUTABLE_APP_ID_RE.test(v) &&
    v.charCodeAt(v.length - 5) !== 0x20 /* ' ' */ &&
    !v.includes('  ') &&
    !v.includes('..')
  );
}

/** Whether `appId` has a non-empty stem followed by a `.exe` suffix (any case). */
export function hasExecutableSuffix(appId: string): boolean {
  return appId.length > 4 && EXECUTABLE_SUFFIX_RE.test(appId);
}

/** Strips a trailing `.exe` suffix (any case) when a non-empty stem remains. */
export function stripExecutableSuffix(appId: string): string {
  return hasExecutableSuffix(appId) ? appId.slice(0, -4) : appId;
}

/**
 * Whether a candidate display name looks like a raw canonical app ID rather
 * than a human-readable app title (matches `canonicalAppId`, a bare `.exe`
 * basename, or a 3+ segment reverse-DNS identifier).
 */
export function looksLikeAppId(name: string, canonicalAppId?: string): boolean {
  if (canonicalAppId !== undefined && sameAppId(name, canonicalAppId)) {
    return true;
  }
  return isExecutableAppId(name) || REVERSE_DNS_LABEL_RE.test(name);
}

/**
 * Formats a fallback human-readable label from a canonical app ID while
 * preserving original casing:
 * - `.exe` basenames drop only the `.exe` suffix (`notepad.exe` -> `notepad`,
 *   `Microsoft.Photos.exe` -> `Microsoft.Photos`).
 * - Dotted bundle IDs keep their trailing segment (`com.apple.Notes` ->
 *   `Notes`).
 *
 * Expects a canonical app ID (not a filesystem path) and does not strip
 * control/bidi characters; callers rendering untrusted text must sanitize the
 * returned label.
 */
export function formatAppIdLabel(appId: string): string {
  const trimmed = appId.trim();
  if (!trimmed) {
    return '';
  }
  if (hasExecutableSuffix(trimmed)) {
    return stripExecutableSuffix(trimmed);
  }
  if (trimmed.toLowerCase() === '.exe') {
    return trimmed;
  }
  const tail = trimmed.split('.').pop() ?? '';
  return tail || trimmed;
}

/** Default OS-neutral {@link AppIdCodec} backed by the module's pure helpers. */
export const appIdCodec: AppIdCodec = {
  normalize: normalizeAppId,
  key: appIdKey,
  equals: sameAppId,
  isValid: isAppId,
  isStrictDotted: isStrictDottedAppId,
  isExecutable: isExecutableAppId,
  hasExecutableSuffix,
  stripExecutableSuffix,
  looksLikeId: looksLikeAppId,
  formatLabel: formatAppIdLabel,
};
