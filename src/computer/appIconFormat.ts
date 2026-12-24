/**
 * @fileoverview Shared validation and formatting helpers for desktop app
 * display icons (`data:image/png;base64,...`, bundle IDs, and display names).
 * Node-only (zero Electron imports) so `desktopHelperDriver` and standalone host
 * code can share it. Sandboxed `src/preload.ts` keeps an inline mirror because
 * Hub compiles with unbundled `tsc` and forbids relative runtime `require()`s.
 */

import { isExecutableAppId, isStrictDottedAppId } from './appIdCodec';
import { appTierOf } from './appTiers';

export interface AppIcon {
  bundleId: string;
  name: string;
  iconDataUrl: string;
}

export const PNG_ICON_DATA_URL_PREFIX = 'data:image/png;base64,';

/**
 * Maximum character length of a PNG app icon data URL (128 KiB, ~96 KiB
 * decoded), aligned with AUIT's `MAX_APP_ICON_DATA_URL_LENGTH`.
 */
export const MAX_APP_ICON_DATA_URL_LENGTH = 131072;

/**
 * Maximum 4-char-aligned raw base64 `icon_png` length whose
 * `data:image/png;base64,<icon_png>` URL fits within
 * {@link MAX_APP_ICON_DATA_URL_LENGTH} (131,048 chars; 131,050 rounded down).
 */
export const MAX_APP_ICON_PNG_BASE64_LENGTH =
  (MAX_APP_ICON_DATA_URL_LENGTH - PNG_ICON_DATA_URL_PREFIX.length) & ~3;

/** Maximum sanitized display-name UTF-16 length (matches AUIT `parseAppIcon`). */
export const MAX_APP_ICON_NAME_LENGTH = 120;

/** Lowercase 64-hex SHA-256 of a verified Windows Authenticode leaf cert. */
export const SIGNER_SHA256_RE = /^[0-9a-f]{64}$/;

const NON_BASE64_CHAR_RE = /[^A-Za-z0-9+/]/;
const STRIP_DISPLAY_CHARS_RE = /\p{Cc}|\p{Cf}|\p{Cs}|\p{Zl}|\p{Zp}/gu;
const DOT_LOOKALIKES_RE =
  /[\u00b7\u0387\u2022\u2027\u2219\u22c5\u30fb\uff65]/g;

/**
 * Validates a bundle ID or bare Windows `.exe` basename (such as `notepad.exe`,
 * `notepad++.exe`, or `My App.exe`) for read-only app icon lookups: either a
 * strict dotted identifier ({@link isStrictDottedAppId}, <= 255 chars, no empty
 * segments, trailing dots, or non-alphanumeric segment starts) or a bare `.exe`
 * basename ({@link isExecutableAppId}, <= 255 chars, allowing `+` and single
 * internal ASCII spaces, with no leading/trailing/pre-extension spaces, `..`,
 * paths, colons, or `!` AUMIDs). Always excludes hard-denied / browser /
 * self-Hub apps (`appTierOf !== 'denied'`); Windows `.exe` denylisting is
 * enforced by L3.
 */
export function isValidAppIconBundleId(v: unknown): v is string {
  return (
    (isStrictDottedAppId(v) || isExecutableAppId(v)) &&
    appTierOf(v) !== 'denied'
  );
}

/**
 * Linear-time check for a non-empty, 4-char-aligned RFC-4648 base64 payload
 * with at most two trailing `=` padding characters.
 */
export function isStrictPaddedBase64(payload: string): boolean {
  const len = payload.length;
  if (len === 0 || (len & 3) !== 0) {
    return false;
  }
  let bodyEnd = len;
  if (payload.charCodeAt(len - 1) === 0x3d /* '=' */) {
    bodyEnd =
      payload.charCodeAt(len - 2) === 0x3d /* '=' */ ? len - 2 : len - 1;
  }
  return !NON_BASE64_CHAR_RE.test(payload.slice(0, bodyEnd));
}

/**
 * Formats a raw base64 PNG payload as `data:image/png;base64,...` when it is
 * strictly padded RFC-4648 base64 within {@link MAX_APP_ICON_DATA_URL_LENGTH}.
 */
export function appIconDataUrlOf(iconPng: unknown): string | null {
  if (
    typeof iconPng !== 'string' ||
    iconPng.length > MAX_APP_ICON_PNG_BASE64_LENGTH ||
    !isStrictPaddedBase64(iconPng)
  ) {
    return null;
  }
  return `${PNG_ICON_DATA_URL_PREFIX}${iconPng}`;
}

/** Validates a bounded, strictly padded `data:image/png;base64,...` URL. */
export function parseAppIconDataUrl(v: unknown): string | null {
  if (
    typeof v !== 'string' ||
    v.length > MAX_APP_ICON_DATA_URL_LENGTH ||
    !v.startsWith(PNG_ICON_DATA_URL_PREFIX)
  ) {
    return null;
  }
  return isStrictPaddedBase64(v.slice(PNG_ICON_DATA_URL_PREFIX.length))
    ? v
    : null;
}

/**
 * Sanitizes an app display name (NFKC, strips control/format/lone-surrogate/
 * line-separator chars, replaces dot lookalikes, collapses whitespace) and
 * truncates to at most {@link MAX_APP_ICON_NAME_LENGTH} UTF-16 code units
 * without splitting a surrogate pair, falling back to `fallback` when empty.
 */
export function sanitizeAppIconName(v: unknown, fallback: string): string {
  if (typeof v !== 'string') {
    return fallback;
  }
  let cleaned = v
    .normalize('NFKC')
    .replace(STRIP_DISPLAY_CHARS_RE, '')
    .replace(DOT_LOOKALIKES_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length > MAX_APP_ICON_NAME_LENGTH) {
    cleaned = cleaned.slice(0, MAX_APP_ICON_NAME_LENGTH);
    const last = cleaned.charCodeAt(cleaned.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      cleaned = cleaned.slice(0, -1);
    }
    cleaned = cleaned.trimEnd();
  }
  return cleaned || fallback;
}
