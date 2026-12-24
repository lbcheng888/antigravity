/**
 * @fileoverview Ephemeral, conversation-scoped, memory-bounded retention and
 * validation of passive post-control final window screenshots for the Desktop
 * side pane. Node-only, zero Electron, never persisted to disk.
 *
 * Security & privacy invariants:
 * - Strictly scoped to non-empty validated `rootConversationId`s (never leaks
 *   frames across conversations or into unscoped sessions).
 * - Rejects every hard-denied app, browser, and browser WebApp shim
 *   (`appTierOf(bundleId) === 'denied'`), empty/non-bundle targets (e.g.
 *   full-desktop foreground display captures), and cross-app helper replies.
 * - Accepts only canonical `data:image/(png|jpeg|webp);base64,...` payloads
 *   within {@link MAX_FINAL_SINGLE_IMAGE_BYTES} whose decoded header matches
 *   the declared format's magic bytes.
 * - Strips control and Unicode format/bidi characters from plain-text app and
 *   window labels.
 * - Caps memory to {@link MAX_FINAL_APPS_PER_CONVERSATION} apps per
 *   conversation, {@link MAX_FINAL_CONVERSATIONS} conversations (LRU), and
 *   {@link MAX_FINAL_TOTAL_IMAGE_BYTES} total decoded image bytes.
 */
import {
  appIdKey,
  formatAppIdLabel,
  hasExecutableSuffix,
  isAppId,
  isStrictDottedAppId,
  sameAppId,
} from '../computer/appIdCodec';
import { appTierOf } from '../computer/appTiers';

export type FinalScreenshotOutcome = 'completed' | 'stopped' | 'takeover';

export interface FinalAppScreenshot {
  rootConversationId: string;
  actorId: string;
  bundleId: string;
  appName: string;
  windowTitle?: string;
  outcome: FinalScreenshotOutcome;
  imageDataUrl: string;
  widthPx: number;
  heightPx: number;
  finishedAtMs: number;
  windowId?: number;
}

export interface FinalScreenshotsUpdate {
  rootConversationId: string;
  screenshots: FinalAppScreenshot[];
  suppressedBundleIds?: string[];
  allowedBundleIds?: string[];
  policyRevision?: number;
  purgeAll?: boolean;
}

export interface FinalScreenshotStoreOptions {
  maxAppsPerConversation?: number;
  maxConversations?: number;
  maxTotalBytes?: number;
  onChange?: (update: FinalScreenshotsUpdate) => void;
}

export interface FinalScreenshotHelperReply {
  ok: boolean;
  error_code?: unknown;
  [key: string]: unknown;
}

export interface FinalScreenshotFromHelperReplyInput {
  rootConversationId: string;
  actorId: string;
  requestedBundleId: string;
  fallbackAppName?: string;
  outcome: FinalScreenshotOutcome;
  finishedAtMs: number;
  reply: FinalScreenshotHelperReply;
}

interface StoredFinalScreenshot {
  screenshot: FinalAppScreenshot;
  byteLength: number;
}

interface ConversationBucket {
  entries: Map<string, StoredFinalScreenshot>;
  byteLength: number;
}

/** Maximum retained finished apps per root conversation. */
export const MAX_FINAL_APPS_PER_CONVERSATION = 8;
/** Maximum root conversations retaining finished screenshots (LRU). */
export const MAX_FINAL_CONVERSATIONS = 16;
/** Maximum decoded byte size of a single final screenshot (2 MiB). */
export const MAX_FINAL_SINGLE_IMAGE_BYTES = 2 * 1024 * 1024;
/** Maximum decoded byte size across all retained conversations (16 MiB). */
export const MAX_FINAL_TOTAL_IMAGE_BYTES = 16 * 1024 * 1024;
/** Requested long-edge pixel cap for passive final window screenshots. */
export const FINAL_SCREENSHOT_LONG_EDGE_PX = 1280;
/** Non-killing soft RPC timeout for a single passive final window screenshot (ms). */
export const FINAL_SCREENSHOT_TIMEOUT_MS = 2500;
/** Aggregate wall-clock deadline for all passive captures of one release batch (ms). */
export const FINAL_SCREENSHOT_RELEASE_BUDGET_MS = 4000;
/** Maximum concurrent in-flight passive `window_screenshot` calls on the host (matches serial `passiveCaptureQ`). */
export const MAX_CONCURRENT_FINAL_CAPTURES = 1;
/** Maximum queued passive `window_screenshot` calls awaiting a concurrency slot. */
export const MAX_QUEUED_FINAL_CAPTURES = 8;
/**
 * Reserved `rootConversationId` sentinel on {@link FinalScreenshotsUpdate} for
 * cross-conversation `'never'`/denied policy revocations (so renderers purge
 * fallback-only entries even when the host store holds no entry for that app).
 */
export const FINAL_SCREENSHOTS_ALL_ROOTS = '*';
/** Maximum `suppressedBundleIds` entries per IPC push frame. */
export const MAX_SUPPRESSED_BUNDLE_BATCH = 32;

const ROOT_ID_RE = /^[\x21-\x7e]{1,256}$/;
const ACTOR_ID_RE = /^[\x21-\x7e]{1,128}$/;

/**
 * Defense-in-depth mirror of the canonical Windows denied and browser `.exe`
 * lists (`windows_profile.go` / `desktophelper_windows/confinement_pure.cc`).
 * Kept local here so `appTiers.ts` stays in 1:1 parity with `Confinement.swift`.
 */
const WINDOWS_DENIED_FINAL_EXES = new Set([
  // Password managers, OS auth/lock, UWP frame host, Hub/helper.
  '1password.exe',
  'agile1pagent.exe',
  'bitwarden.exe',
  'credwiz.exe',
  'dashlane.exe',
  'enpass.exe',
  'keepass.exe',
  'keepassxc.exe',
  'lastpass.exe',
  'nordpass.exe',
  'protonpass.exe',
  'roboform.exe',
  'applicationframehost.exe',
  'authhost.exe',
  'consent.exe',
  'credentialuibroker.exe',
  'lockapp.exe',
  'logonui.exe',
  'microsoft.aad.brokerplugin.exe',
  'useraccountbroker.exe',
  'useraccountcontrolsettings.exe',
  'winlogon.exe',
  'agy-desktop-helper.exe',
  'antigravity - insiders.exe',
  'antigravity companion.exe',
  'antigravity dev.exe',
  'antigravity.exe',
  'jetski.exe',
  // Browsers (embedded WebView2 msedgewebview2.exe and atlas.exe stay allowed).
  'arc.exe',
  'brave.exe',
  'chatgpt-atlas.exe',
  'chrome.exe',
  'chromium.exe',
  'comet.exe',
  'dia.exe',
  'duckduckgo.exe',
  'firefox.exe',
  'floorp.exe',
  'iexplore.exe',
  'librewolf.exe',
  'msedge.exe',
  'opera.exe',
  'operagx.exe',
  'orion.exe',
  'safari.exe',
  'sigmaos.exe',
  'thorium.exe',
  'tor.exe',
  'vivaldi.exe',
  'waterfox.exe',
  'yandex.exe',
  'zen.exe',
]);

const WINDOWS_DENIED_FINAL_EXE_PREFIXES = [
  'antigravity',
  'jetski',
  'brave-',
  'brave_',
  'chrome-',
  'chrome_',
  'firefox-',
  'firefox_',
  'msedge-',
  'msedge_',
  'opera-',
  'opera_',
  'vivaldi-',
  'vivaldi_',
];

function isWindowsDeniedFinalExe(bundleId: string): boolean {
  const lower = appIdKey(bundleId);
  if (!hasExecutableSuffix(lower)) {
    return false;
  }
  return (
    WINDOWS_DENIED_FINAL_EXES.has(lower) ||
    WINDOWS_DENIED_FINAL_EXE_PREFIXES.some((p) => lower.startsWith(p))
  );
}

/** ECMA-262 maximum finite `Date` epoch timestamp (`±8.64e15` ms). */
const MAX_DATE_MS = 8640000000000000;
const DATA_URL_PREFIX_RE = /^data:image\/(png|jpeg|webp);base64,/;
const BASE64_BODY_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_DATA_URL_LENGTH =
  Math.ceil(MAX_FINAL_SINGLE_IMAGE_BYTES / 3) * 4 + 32;
const MAX_IMAGE_DIMENSION_PX = 8192;
const MAX_APP_NAME_CHARS = 80;
const MAX_WINDOW_TITLE_CHARS = 120;
const DROP_FORMAT_CHARS_RE = /[\p{Cf}\p{Co}\p{Cn}\p{Cs}]/gu;
const COLLAPSE_SPACES_RE = /[\p{Cc}\p{White_Space}]+/gu;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

/** Strict check for a valid non-empty root conversation identifier. */
export function isFinalRootConversationId(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v !== FINAL_SCREENSHOTS_ALL_ROOTS &&
    ROOT_ID_RE.test(v)
  );
}

/**
 * Whether `bundleId` is a valid non-denied, non-browser canonical app ID
 * (macOS bundle ID or Windows `.exe`) eligible for post-control screenshot
 * retention or `openFinishedApp`.
 */
export function isEligibleFinalBundleId(bundleId: string): boolean {
  return (
    isStrictDottedAppId(bundleId) &&
    appTierOf(bundleId) !== 'denied' &&
    !isWindowsDeniedFinalExe(bundleId)
  );
}

/**
 * Whether `policyArgs.allowed_bundle_ids` explicitly permits `bundleId`
 * (case-insensitive, fail-closed when missing or empty).
 */
export function isAllowedByPolicyArgs(
  bundleId: string,
  policyArgs: Record<string, unknown>,
): boolean {
  const allowed = policyArgs['allowed_bundle_ids'];
  if (!Array.isArray(allowed) || allowed.length === 0) {
    return false;
  }
  return allowed.some(
    (entry) => typeof entry === 'string' && sameAppId(entry, bundleId),
  );
}

/** Sanitizes a one-line plain-text label (control/bidi format chars stripped). */
export function sanitizeFinalPlainText(raw: unknown, maxChars: number): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const cleaned = raw
    .slice(0, maxChars * 4)
    .replace(DROP_FORMAT_CHARS_RE, '')
    .replace(COLLAPSE_SPACES_RE, ' ')
    .trim();
  if (!cleaned) {
    return '';
  }
  const cps = [...cleaned];
  if (cps.length <= maxChars) {
    return cleaned;
  }
  return `${cps
    .slice(0, maxChars - 1)
    .join('')
    .trimEnd()}…`;
}

/** Human-readable fallback app name from a verified canonical app ID. */
export function fallbackAppNameFromBundleId(bundleId: string): string {
  return (
    sanitizeFinalPlainText(formatAppIdLabel(bundleId), MAX_APP_NAME_CHARS) ||
    bundleId
  );
}

function decodedBase64Bytes(body: string): number {
  if (body.length === 0 || body.length % 4 !== 0) {
    return 0;
  }
  let pad = 0;
  if (body.endsWith('==')) {
    pad = 2;
  } else if (body.endsWith('=')) {
    pad = 1;
  }
  return (body.length / 4) * 3 - pad;
}

function matchesImageMagic(
  format: 'png' | 'jpeg' | 'webp',
  header: Buffer,
): boolean {
  if (format === 'png') {
    return (
      header.length >= PNG_MAGIC.length &&
      PNG_MAGIC.every((b, i) => header[i] === b)
    );
  }
  if (format === 'jpeg') {
    return (
      header.length >= JPEG_MAGIC.length &&
      JPEG_MAGIC.every((b, i) => header[i] === b)
    );
  }
  // WebP: "RIFF" <4-byte size> "WEBP"
  return (
    header.length >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46 &&
    header[8] === 0x57 &&
    header[9] === 0x45 &&
    header[10] === 0x42 &&
    header[11] === 0x50
  );
}

/**
 * Validates a `data:image/(png|jpeg|webp);base64,...` URL and returns its exact
 * decoded byte count, or `undefined` if invalid, oversized, or magic-mismatched.
 */
export function validateFinalImageDataUrl(
  value: unknown,
): { dataUrl: string; byteLength: number } | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_DATA_URL_LENGTH
  ) {
    return undefined;
  }
  const prefix = DATA_URL_PREFIX_RE.exec(value);
  if (!prefix) {
    return undefined;
  }
  const format = prefix[1] as 'png' | 'jpeg' | 'webp';
  const body = value.slice(prefix[0].length);
  if (body.length === 0 || !BASE64_BODY_RE.test(body)) {
    return undefined;
  }
  const byteLength = decodedBase64Bytes(body);
  if (byteLength <= 0 || byteLength > MAX_FINAL_SINGLE_IMAGE_BYTES) {
    return undefined;
  }
  // Decode only the first 16 base64 chars (12 bytes) to verify magic bytes.
  const header = Buffer.from(body.slice(0, 16), 'base64');
  if (!matchesImageMagic(format, header)) {
    return undefined;
  }
  return { dataUrl: value, byteLength };
}

const SUPPRESSION_ERROR_CODES = new Set([
  'WINDOW_PROTECTED',
  'APP_DENIED',
  'APP_NOT_ALLOWED',
  'SCREEN_LOCKED',
  'PERMISSION_MISSING',
  'URL_BLOCKED',
  'URL_UNREADABLE',
  'URL_NEEDS_PERMISSION',
]);

const SUPPRESSION_REASONS = new Set([
  'WINDOW_PROTECTED',
  'SECURE_FIELD_REFUSED',
  'SECURE_FIELD',
  'TARGET_ELEVATED',
]);

/**
 * Whether a failed passive `window_screenshot` reply represents a privacy or
 * security suppression (requiring any prior/fallback frame for that app to be
 * dropped), as opposed to a benign closed/off-Space window (`NO_WINDOW`).
 */
export function isSuppressionRefusal(r: FinalScreenshotHelperReply): boolean {
  if (
    typeof r.error_code === 'string' &&
    SUPPRESSION_ERROR_CODES.has(r.error_code)
  ) {
    return true;
  }
  const reason = typeof r['reason'] === 'string' ? r['reason'] : '';
  if (SUPPRESSION_REASONS.has(reason)) {
    return true;
  }
  const unsupported = r['unsupported'];
  if (unsupported && typeof unsupported === 'object') {
    const uReason = (unsupported as Record<string, unknown>)['reason'];
    if (typeof uReason === 'string' && SUPPRESSION_REASONS.has(uReason)) {
      return true;
    }
  }
  return false;
}

/**
 * Builds a validated {@link FinalAppScreenshot} from a passive
 * `window_screenshot` helper reply, verifying bundle-ID parity, dimensions, and
 * PNG payload safety; returns `undefined` if anything is missing or invalid.
 */
export function finalScreenshotFromHelperReply(
  input: FinalScreenshotFromHelperReplyInput,
): FinalAppScreenshot | undefined {
  if (!input.reply.ok || input.reply['blank'] === true) {
    return undefined;
  }
  if (!isEligibleFinalBundleId(input.requestedBundleId)) {
    return undefined;
  }
  // Reject any reply carrying browser page metadata (defense in depth).
  if (
    Array.isArray(input.reply['browser_pages']) &&
    input.reply['browser_pages'].length > 0
  ) {
    return undefined;
  }
  const repliedBundle =
    typeof input.reply['bundle_id'] === 'string'
      ? input.reply['bundle_id']
      : '';
  if (
    !isEligibleFinalBundleId(repliedBundle) ||
    !sameAppId(repliedBundle, input.requestedBundleId)
  ) {
    return undefined;
  }
  const pngB64 = input.reply['png_b64'];
  const jpegB64 = input.reply['jpeg_b64'];
  let dataUrl: string | undefined;
  if (typeof pngB64 === 'string' && pngB64.length > 0) {
    dataUrl = `data:image/png;base64,${pngB64}`;
  } else if (typeof jpegB64 === 'string' && jpegB64.length > 0) {
    dataUrl = `data:image/jpeg;base64,${jpegB64}`;
  }
  if (!dataUrl || !validateFinalImageDataUrl(dataUrl)) {
    return undefined;
  }
  if (
    typeof input.finishedAtMs !== 'number' ||
    !Number.isFinite(input.finishedAtMs) ||
    input.finishedAtMs < 0 ||
    input.finishedAtMs > MAX_DATE_MS
  ) {
    return undefined;
  }
  const widthPx = input.reply['width_px'];
  const heightPx = input.reply['height_px'];
  if (
    typeof widthPx !== 'number' ||
    typeof heightPx !== 'number' ||
    !Number.isInteger(widthPx) ||
    !Number.isInteger(heightPx) ||
    widthPx <= 0 ||
    heightPx <= 0 ||
    widthPx > MAX_IMAGE_DIMENSION_PX ||
    heightPx > MAX_IMAGE_DIMENSION_PX
  ) {
    return undefined;
  }
  const helperAppName = sanitizeFinalPlainText(
    input.reply['app_name'],
    MAX_APP_NAME_CHARS,
  );
  const fallbackName = sanitizeFinalPlainText(
    input.fallbackAppName,
    MAX_APP_NAME_CHARS,
  );
  const appName =
    helperAppName ||
    (fallbackName &&
    !sameAppId(fallbackName, repliedBundle) &&
    !isAppId(fallbackName)
      ? fallbackName
      : '') ||
    fallbackAppNameFromBundleId(repliedBundle);
  const win =
    input.reply['window'] && typeof input.reply['window'] === 'object'
      ? (input.reply['window'] as Record<string, unknown>)
      : undefined;
  const windowTitle = win
    ? sanitizeFinalPlainText(win['title'], MAX_WINDOW_TITLE_CHARS)
    : '';
  const rawWindowId = win?.['window_id'];
  const windowId =
    typeof rawWindowId === 'number' &&
    Number.isInteger(rawWindowId) &&
    rawWindowId > 0
      ? rawWindowId
      : undefined;
  return {
    rootConversationId: input.rootConversationId,
    actorId: input.actorId,
    bundleId: repliedBundle,
    appName,
    ...(windowTitle ? { windowTitle } : {}),
    outcome: input.outcome,
    imageDataUrl: dataUrl,
    widthPx,
    heightPx,
    finishedAtMs: input.finishedAtMs,
    ...(windowId ? { windowId } : {}),
  };
}

/**
 * Bounded, LRU, conversation-isolated in-memory store of post-control window
 * screenshots. All returned objects are defensive shallow copies.
 */
export class FinalScreenshotStore {
  /** Insertion order = least-recently-used -> most-recently-used conversation. */
  private readonly buckets = new Map<string, ConversationBucket>();
  private totalBytes = 0;
  private readonly maxApps: number;
  private readonly maxConversations: number;
  private readonly maxTotalBytes: number;
  private readonly onChange?: (update: FinalScreenshotsUpdate) => void;

  constructor(opts: FinalScreenshotStoreOptions = {}) {
    this.maxApps = Math.max(
      1,
      opts.maxAppsPerConversation ?? MAX_FINAL_APPS_PER_CONVERSATION,
    );
    this.maxConversations = Math.max(
      1,
      opts.maxConversations ?? MAX_FINAL_CONVERSATIONS,
    );
    this.maxTotalBytes = Math.max(
      1,
      opts.maxTotalBytes ?? MAX_FINAL_TOTAL_IMAGE_BYTES,
    );
    this.onChange = opts.onChange;
  }

  /** Total decoded image bytes currently retained across all conversations. */
  get retainedBytes(): number {
    return this.totalBytes;
  }

  /** Number of conversations currently retaining at least one screenshot. */
  get conversationCount(): number {
    return this.buckets.size;
  }

  /**
   * Validates and stores `entry` under `entry.rootConversationId`. Returns true
   * when accepted and retained.
   */
  record(entry: FinalAppScreenshot): boolean {
    if (
      !isFinalRootConversationId(entry.rootConversationId) ||
      typeof entry.actorId !== 'string' ||
      !ACTOR_ID_RE.test(entry.actorId) ||
      !isEligibleFinalBundleId(entry.bundleId) ||
      (entry.outcome !== 'completed' &&
        entry.outcome !== 'stopped' &&
        entry.outcome !== 'takeover') ||
      !Number.isInteger(entry.widthPx) ||
      !Number.isInteger(entry.heightPx) ||
      entry.widthPx <= 0 ||
      entry.heightPx <= 0 ||
      entry.widthPx > MAX_IMAGE_DIMENSION_PX ||
      entry.heightPx > MAX_IMAGE_DIMENSION_PX ||
      typeof entry.finishedAtMs !== 'number' ||
      !Number.isFinite(entry.finishedAtMs) ||
      entry.finishedAtMs < 0 ||
      entry.finishedAtMs > MAX_DATE_MS
    ) {
      return false;
    }
    const img = validateFinalImageDataUrl(entry.imageDataUrl);
    if (!img || img.byteLength > this.maxTotalBytes) {
      return false;
    }
    const appName =
      sanitizeFinalPlainText(entry.appName, MAX_APP_NAME_CHARS) ||
      fallbackAppNameFromBundleId(entry.bundleId);
    const windowTitle = entry.windowTitle
      ? sanitizeFinalPlainText(entry.windowTitle, MAX_WINDOW_TITLE_CHARS)
      : '';
    const windowId =
      typeof entry.windowId === 'number' &&
      Number.isInteger(entry.windowId) &&
      entry.windowId > 0
        ? entry.windowId
        : undefined;
    const normalized: FinalAppScreenshot = {
      rootConversationId: entry.rootConversationId,
      actorId: entry.actorId,
      bundleId: entry.bundleId,
      appName,
      ...(windowTitle ? { windowTitle } : {}),
      outcome: entry.outcome,
      imageDataUrl: img.dataUrl,
      widthPx: entry.widthPx,
      heightPx: entry.heightPx,
      finishedAtMs: Math.floor(entry.finishedAtMs),
      ...(windowId ? { windowId } : {}),
    };
    const root = normalized.rootConversationId;
    const key = appIdKey(normalized.bundleId);
    let bucket = this.buckets.get(root);
    if (bucket) {
      // Touch conversation LRU order.
      this.buckets.delete(root);
      const prev = bucket.entries.get(key);
      if (prev) {
        bucket.entries.delete(key);
        bucket.byteLength -= prev.byteLength;
        this.totalBytes -= prev.byteLength;
      }
    } else {
      bucket = { entries: new Map(), byteLength: 0 };
    }
    bucket.entries.set(key, {
      screenshot: normalized,
      byteLength: img.byteLength,
    });
    bucket.byteLength += img.byteLength;
    this.totalBytes += img.byteLength;
    // Enforce per-conversation app count cap (evict oldest finished app first).
    while (bucket.entries.size > this.maxApps) {
      const oldestKey = bucket.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      const evicted = bucket.entries.get(oldestKey)!;
      bucket.entries.delete(oldestKey);
      bucket.byteLength -= evicted.byteLength;
      this.totalBytes -= evicted.byteLength;
    }
    this.buckets.set(root, bucket);
    const evictedRoots = this.evictToBudget(root);
    for (const evictedRoot of evictedRoots) {
      this.emit({ rootConversationId: evictedRoot, screenshots: [] });
    }
    this.emit({
      rootConversationId: root,
      screenshots: this.snapshotBucket(bucket),
    });
    return true;
  }

  /**
   * Lists retained final screenshots for `rootConversationId`, newest first.
   */
  get(rootConversationId: string): FinalAppScreenshot[] {
    if (!isFinalRootConversationId(rootConversationId)) {
      return [];
    }
    const bucket = this.buckets.get(rootConversationId);
    if (!bucket) {
      return [];
    }
    return this.snapshotBucket(bucket);
  }

  /**
   * Resolves the canonical retained bundle ID for `(rootConversationId, bundleId)`
   * if and only if that exact conversation currently retains a non-denied final
   * screenshot for that app (used to confine `openFinishedApp`).
   */
  controlledBundleId(
    rootConversationId: string,
    bundleId: string,
  ): string | undefined {
    if (
      !isFinalRootConversationId(rootConversationId) ||
      !isEligibleFinalBundleId(bundleId)
    ) {
      return undefined;
    }
    const entry = this.buckets
      .get(rootConversationId)
      ?.entries.get(appIdKey(bundleId));
    if (!entry || !isEligibleFinalBundleId(entry.screenshot.bundleId)) {
      return undefined;
    }
    return entry.screenshot.bundleId;
  }

  /**
   * Drops a prior retained entry for `(rootConversationId, bundleId)` when a
   * new active control run begins on that app, without marking it suppressed.
   */
  dropIfPresent(rootConversationId: string, bundleId: string): boolean {
    if (!isFinalRootConversationId(rootConversationId) || !isAppId(bundleId)) {
      return false;
    }
    const bucket = this.buckets.get(rootConversationId);
    if (!bucket) {
      return false;
    }
    const key = appIdKey(bundleId);
    const prev = bucket.entries.get(key);
    if (!prev) {
      return false;
    }
    bucket.entries.delete(key);
    bucket.byteLength -= prev.byteLength;
    this.totalBytes -= prev.byteLength;
    if (bucket.entries.size === 0) {
      this.buckets.delete(rootConversationId);
    }
    this.emit({
      rootConversationId,
      screenshots: this.get(rootConversationId),
    });
    return true;
  }

  /**
   * Purges `bundleId` from `rootConversationId` and notifies viewers that any
   * fallback frame for `bundleId` must also be discarded (privacy suppression).
   */
  suppress(rootConversationId: string, bundleId: string): void {
    if (!isFinalRootConversationId(rootConversationId) || !isAppId(bundleId)) {
      return;
    }
    const bucket = this.buckets.get(rootConversationId);
    const key = appIdKey(bundleId);
    const prev = bucket?.entries.get(key);
    if (bucket && prev) {
      bucket.entries.delete(key);
      bucket.byteLength -= prev.byteLength;
      this.totalBytes -= prev.byteLength;
      if (bucket.entries.size === 0) {
        this.buckets.delete(rootConversationId);
      }
    }
    this.emit({
      rootConversationId,
      screenshots: this.get(rootConversationId),
      suppressedBundleIds: [bundleId],
    });
  }

  /**
   * User-initiated dismiss of one app (when `bundleId` is provided) or all
   * finished screenshots in `rootConversationId`.
   */
  dismiss(rootConversationId: string, bundleId?: string): boolean {
    if (!isFinalRootConversationId(rootConversationId)) {
      return false;
    }
    if (bundleId === undefined) {
      return this.clearConversation(rootConversationId);
    }
    if (!isAppId(bundleId)) {
      return false;
    }
    const bucket = this.buckets.get(rootConversationId);
    if (!bucket) {
      return false;
    }
    const key = appIdKey(bundleId);
    const prev = bucket.entries.get(key);
    if (!prev) {
      return false;
    }
    bucket.entries.delete(key);
    bucket.byteLength -= prev.byteLength;
    this.totalBytes -= prev.byteLength;
    if (bucket.entries.size === 0) {
      this.buckets.delete(rootConversationId);
    }
    this.emit({
      rootConversationId,
      screenshots: this.get(rootConversationId),
      suppressedBundleIds: [prev.screenshot.bundleId],
    });
    return true;
  }

  /** Purges every retained screenshot for `rootConversationId`. */
  clearConversation(rootConversationId: string): boolean {
    if (!isFinalRootConversationId(rootConversationId)) {
      return false;
    }
    const bucket = this.buckets.get(rootConversationId);
    if (!bucket) {
      return false;
    }
    const removed = [...bucket.entries.values()].map(
      (e) => e.screenshot.bundleId,
    );
    this.totalBytes -= bucket.byteLength;
    this.buckets.delete(rootConversationId);
    this.emit({
      rootConversationId,
      screenshots: [],
      suppressedBundleIds: removed,
    });
    return true;
  }

  /**
   * Purges every retained screenshot matching `predicate` across all
   * conversations (e.g. when an app policy becomes `'never'`).
   */
  purgeMatchingBundles(predicate: (bundleId: string) => boolean): void {
    for (const [root, bucket] of [...this.buckets.entries()]) {
      const removed: string[] = [];
      for (const [key, entry] of [...bucket.entries.entries()]) {
        if (!predicate(entry.screenshot.bundleId)) {
          continue;
        }
        removed.push(entry.screenshot.bundleId);
        bucket.entries.delete(key);
        bucket.byteLength -= entry.byteLength;
        this.totalBytes -= entry.byteLength;
      }
      if (removed.length === 0) {
        continue;
      }
      if (bucket.entries.size === 0) {
        this.buckets.delete(root);
      }
      this.emit({
        rootConversationId: root,
        screenshots: this.get(root),
        suppressedBundleIds: removed,
      });
    }
  }

  /** Purges every retained screenshot across all conversations (teardown / sign-out). */
  clearAll(): void {
    if (this.buckets.size === 0) {
      this.totalBytes = 0;
      return;
    }
    const roots = [...this.buckets.entries()].map(([root, bucket]) => ({
      root,
      bundles: [...bucket.entries.values()].map((e) => e.screenshot.bundleId),
    }));
    this.buckets.clear();
    this.totalBytes = 0;
    for (const { root, bundles } of roots) {
      this.emit({
        rootConversationId: root,
        screenshots: [],
        suppressedBundleIds: bundles,
      });
    }
  }

  private evictToBudget(protectedRoot: string): string[] {
    const evictedRoots: string[] = [];
    // 1. Enforce conversation count cap via oldest-LRU eviction.
    while (this.buckets.size > this.maxConversations) {
      const oldestRoot = this.buckets.keys().next().value;
      if (oldestRoot === undefined || oldestRoot === protectedRoot) {
        break;
      }
      const b = this.buckets.get(oldestRoot)!;
      this.totalBytes -= b.byteLength;
      this.buckets.delete(oldestRoot);
      evictedRoots.push(oldestRoot);
    }
    // 2. Enforce total byte budget: evict oldest other conversations first,
    // then oldest entries within `protectedRoot` if a single conversation alone
    // exceeds `maxTotalBytes`.
    for (const [root, b] of [...this.buckets.entries()]) {
      if (this.totalBytes <= this.maxTotalBytes) {
        break;
      }
      if (root === protectedRoot) {
        continue;
      }
      this.totalBytes -= b.byteLength;
      this.buckets.delete(root);
      evictedRoots.push(root);
    }
    if (this.totalBytes > this.maxTotalBytes) {
      const active = this.buckets.get(protectedRoot);
      if (active) {
        while (
          this.totalBytes > this.maxTotalBytes &&
          active.entries.size > 1
        ) {
          const oldestKey = active.entries.keys().next().value;
          if (oldestKey === undefined) {
            break;
          }
          const e = active.entries.get(oldestKey)!;
          active.entries.delete(oldestKey);
          active.byteLength -= e.byteLength;
          this.totalBytes -= e.byteLength;
        }
      }
    }
    return evictedRoots;
  }

  private snapshotBucket(bucket: ConversationBucket): FinalAppScreenshot[] {
    return [...bucket.entries.values()]
      .reverse()
      .map((e) => ({ ...e.screenshot }));
  }

  private emit(update: FinalScreenshotsUpdate): void {
    this.onChange?.(update);
  }
}
