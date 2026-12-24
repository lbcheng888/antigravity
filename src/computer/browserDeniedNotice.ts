/**
 * Main-process browser-refusal notice contract, bundle canonicalization, and
 * synchronous 1-per-(rootConversationId, turnKey) bounded LRU deduplication
 * for macOS Computer Use (`computer-preview:browser-denied`).
 *
 * Pure module (no Electron imports). Emits at most one sanitized 4-key refusal
 * notice per active conversation turn while the AUIT renderer remains the
 * single Browser Use availability gate (rendering zero cards when Browser Use
 * is enabled or flags are still hydrating).
 */

export interface CanonicalBrowserBundle {
  readonly bundleId: string;
  readonly browserName: string;
}

export interface CanonicalBrowserPrefix {
  readonly prefixLower: string;
  readonly canonicalBundleId: string;
  readonly browserName: string;
}

export interface ComputerBrowserDeniedEvent {
  rootConversationId: string;
  cascadeId: string;
  browserName: string;
  bundleId: string;
}

export interface ComputerDenialActionResult {
  ok?: boolean;
  errorCode?: string;
  error?: string;
}

export interface ComputerDenialCandidate {
  rootConversationId?: unknown;
  cascadeId?: unknown;
  errorCode?: string;
  error?: string;
  results?: readonly ComputerDenialActionResult[];
}

interface RootTurnState {
  turnSeq: number;
  lastEmittedTurnSeq?: number;
}

/** Main -> local Hub UI renderer push channel for browser hard-deny notices. */
export const BROWSER_DENIED_CHANNEL = 'computer-preview:browser-denied';

/** Maximum character length for `rootConversationId` and `cascadeId`. */
export const MAX_BROWSER_DENIED_ID_LENGTH = 128;

/** Maximum character length for a sanitized `browserName`. */
export const MAX_BROWSER_DENIED_NAME_LENGTH = 64;

/** Maximum character length for a canonicalized `bundleId`. */
export const MAX_BROWSER_DENIED_BUNDLE_ID_LENGTH = 256;

/** Maximum `(rootConversationId, turnKey)` dedupe entries retained in LRU. */
export const MAX_BROWSER_DENIED_ENTRIES = 64;

/** Maximum `rootConversationId` turn counters retained in LRU. */
export const MAX_BROWSER_DENIED_TRACKED_ROOTS = 64;

const BROWSER_DENIED_EVENT_KEYS = new Set([
  'rootConversationId',
  'cascadeId',
  'browserName',
  'bundleId',
]);

const EVENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const BUNDLE_ID_OR_PREFIX_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,253}\*?$/;
const STRICT_BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,253}$/;

/**
 * Matches only the canonical browser hard-deny first line emitted by
 * `desktop-helper/Confinement.swift` and LS `BrowserDeniedError`:
 * `APP_DENIED: <Name> (<bundleId>) is a web browser; computer use may not control browsers.`
 *
 * Non-browser `APP_DENIED` messages never match.
 */
const BROWSER_DENIED_LINE_RE =
  /^APP_DENIED: ([^\r\n]{1,128}?) \(([A-Za-z0-9][A-Za-z0-9._-]{0,253}\*?)\) is a web browser; computer use may not control browsers\./;

/**
 * Strips C0 controls, DEL, C1 controls, all Unicode `Cf` format/bidi controls
 * (LRM/RLM/ALM, bidi overrides/embeddings/isolates, ZWSP/ZWNJ/ZWJ, BOM, soft
 * hyphen, tag characters), and JS line/paragraph separators.
 */
const CONTROL_AND_FORMAT_RE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F-\u009F\u2028\u2029\p{Cf}]/gu;

/** Guards unlisted-browser fallback names against accidental URL or path tokens. */
const URL_LIKE_TOKEN_RE =
  /(?:(?:https?|file|chrome):\/\/|\b(?:mailto|about|data|blob):|(?:^|[\s(])(?:~?\/[A-Za-z0-9._-]+|[A-Za-z]:\\))/i;

/**
 * All 26 exact macOS browser bundle IDs (`appTiers.ts` `BROWSER_BUNDLE_IDS` /
 * `BrowserPolicy.swift` `browserBundleIds` / `computer_denylist.golden.json`).
 */
export const CANONICAL_BROWSER_BUNDLES: readonly CanonicalBrowserBundle[] =
  Object.freeze([
    { bundleId: 'ai.perplexity.comet', browserName: 'Comet' },
    { bundleId: 'app.zen-browser.zen', browserName: 'Zen' },
    { bundleId: 'com.apple.Safari', browserName: 'Safari' },
    {
      bundleId: 'com.apple.SafariTechnologyPreview',
      browserName: 'Safari Technology Preview',
    },
    { bundleId: 'com.brave.Browser', browserName: 'Brave' },
    { bundleId: 'com.duckduckgo.macos.browser', browserName: 'DuckDuckGo' },
    { bundleId: 'com.google.Chrome', browserName: 'Chrome' },
    { bundleId: 'com.google.Chrome.beta', browserName: 'Chrome Beta' },
    { bundleId: 'com.google.Chrome.canary', browserName: 'Chrome Canary' },
    { bundleId: 'com.google.Chrome.dev', browserName: 'Chrome Dev' },
    {
      bundleId: 'com.google.chrome.for.testing',
      browserName: 'Chrome for Testing',
    },
    { bundleId: 'com.kagi.kagimacOS', browserName: 'Orion' },
    { bundleId: 'com.kagi.orion', browserName: 'Orion' },
    { bundleId: 'com.microsoft.edgemac', browserName: 'Microsoft Edge' },
    { bundleId: 'com.openai.atlas', browserName: 'ChatGPT Atlas' },
    { bundleId: 'com.operasoftware.Opera', browserName: 'Opera' },
    { bundleId: 'com.sigmaos.sigmaos.macos', browserName: 'SigmaOS' },
    { bundleId: 'com.vivaldi.Vivaldi', browserName: 'Vivaldi' },
    { bundleId: 'company.thebrowser.Browser', browserName: 'Arc' },
    { bundleId: 'company.thebrowser.dia', browserName: 'Dia' },
    { bundleId: 'org.chromium.Chromium', browserName: 'Chromium' },
    { bundleId: 'org.mozilla.firefox', browserName: 'Firefox' },
    {
      bundleId: 'org.mozilla.firefoxdeveloperedition',
      browserName: 'Firefox Developer Edition',
    },
    { bundleId: 'org.mozilla.nightly', browserName: 'Firefox Nightly' },
    { bundleId: 'org.mozilla.zen', browserName: 'Zen' },
    { bundleId: 'org.torproject.torbrowser', browserName: 'Tor Browser' },
  ]);

const CANONICAL_BROWSER_BY_LOWER = new Map<string, CanonicalBrowserBundle>(
  CANONICAL_BROWSER_BUNDLES.map((entry) => [
    entry.bundleId.toLowerCase(),
    entry,
  ]),
);

/**
 * All 6 macOS browser family prefixes (`appTiers.ts` `BROWSER_BUNDLE_PREFIXES`).
 * Matching bundle IDs collapse to `<CanonicalPrefix>*` so profile or PWA shim
 * suffixes under a browser family never cross IPC.
 */
export const CANONICAL_BROWSER_FAMILY_PREFIXES: readonly CanonicalBrowserPrefix[] =
  Object.freeze(
    [
      { prefix: 'com.brave.Browser.', browserName: 'Brave' },
      { prefix: 'com.google.Chrome.', browserName: 'Chrome' },
      { prefix: 'com.microsoft.edgemac.', browserName: 'Microsoft Edge' },
      { prefix: 'com.operasoftware.Opera', browserName: 'Opera' },
      { prefix: 'com.vivaldi.Vivaldi.', browserName: 'Vivaldi' },
      { prefix: 'org.mozilla.firefox.', browserName: 'Firefox' },
    ].map(({ prefix, browserName }) => ({
      prefixLower: prefix.toLowerCase(),
      canonicalBundleId: `${prefix}*`,
      browserName,
    })),
  );

/**
 * All 5 macOS standalone Web App shim prefixes (`appTiers.ts`
 * `BROWSER_WEB_APP_PREFIXES`). Matching bundle IDs collapse to
 * `<CanonicalPrefix>*` and a generic Web App name, stripping the per-site UUID
 * or profile/app-id suffix and custom docked site title.
 */
export const CANONICAL_BROWSER_WEB_APP_PREFIXES: readonly CanonicalBrowserPrefix[] =
  Object.freeze(
    [
      { prefix: 'com.apple.Safari.WebApp.', browserName: 'Safari Web App' },
      {
        prefix: 'com.apple.SafariTechnologyPreview.WebApp.',
        browserName: 'Safari Technology Preview Web App',
      },
      { prefix: 'com.kagi.kagimacOS.WebApp.', browserName: 'Orion Web App' },
      { prefix: 'com.kagi.orion.WebApp.', browserName: 'Orion Web App' },
      {
        prefix: 'org.chromium.Chromium.app.',
        browserName: 'Chromium Web App',
      },
    ].map(({ prefix, browserName }) => ({
      prefixLower: prefix.toLowerCase(),
      canonicalBundleId: `${prefix}*`,
      browserName,
    })),
  );

const CANONICAL_WILDCARD_BUNDLES = new Set<string>(
  [
    ...CANONICAL_BROWSER_FAMILY_PREFIXES,
    ...CANONICAL_BROWSER_WEB_APP_PREFIXES,
  ].map((entry) => entry.canonicalBundleId),
);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function stripLoneSurrogates(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input[i] + input[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += input[i];
  }
  return out;
}

function sliceWithoutSplittingSurrogate(
  input: string,
  maxCodeUnits: number,
): string {
  if (input.length <= maxCodeUnits) {
    return input;
  }
  let end = maxCodeUnits;
  const last = input.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  return input.slice(0, end);
}

/**
 * Strips C0/C1/Cf bidi & format controls and lone surrogates, collapses
 * whitespace runs to a single ASCII space, trims, and caps at
 * {@link MAX_BROWSER_DENIED_NAME_LENGTH} UTF-16 code units without splitting
 * surrogate pairs. Returns `''` when nothing printable remains.
 */
export function sanitizeBrowserDeniedName(raw: string): string {
  const cleaned = stripLoneSurrogates(raw)
    .replace(CONTROL_AND_FORMAT_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return '';
  }
  return sliceWithoutSplittingSurrogate(
    cleaned,
    MAX_BROWSER_DENIED_NAME_LENGTH,
  ).trim();
}

/**
 * Canonicalizes a browser `(bundleId, rawName)` pair:
 *  - exact listed browsers (26) -> canonical bundle ID + canonical display name;
 *  - Web App shims (5) -> `<CanonicalPrefix>*` + generic Web App name (strips
 *    UUID/profile/app-id suffix and custom site title);
 *  - browser family prefixes (6) -> `<CanonicalPrefix>*` + canonical family name
 *    (strips channel/profile/app-shim suffix);
 *  - unlisted dynamic browsers -> validated reverse-DNS bundle ID (no wildcard)
 *    + sanitized display name (max 64 chars, never a URL).
 */
export function canonicalizeBrowserDenial(
  rawBundleId: string,
  rawBrowserName: string,
): CanonicalBrowserBundle | undefined {
  if (
    typeof rawBundleId !== 'string' ||
    rawBundleId.length === 0 ||
    rawBundleId.length > MAX_BROWSER_DENIED_BUNDLE_ID_LENGTH ||
    !BUNDLE_ID_OR_PREFIX_RE.test(rawBundleId)
  ) {
    return undefined;
  }
  const hasWildcard = rawBundleId.endsWith('*');
  const stem = hasWildcard ? rawBundleId.slice(0, -1) : rawBundleId;
  const stemLower = stem.toLowerCase();
  if (!hasWildcard) {
    const exact = CANONICAL_BROWSER_BY_LOWER.get(stemLower);
    if (exact) {
      return { bundleId: exact.bundleId, browserName: exact.browserName };
    }
  }
  for (const webApp of CANONICAL_BROWSER_WEB_APP_PREFIXES) {
    if (stemLower.startsWith(webApp.prefixLower)) {
      return {
        bundleId: webApp.canonicalBundleId,
        browserName: webApp.browserName,
      };
    }
  }
  for (const family of CANONICAL_BROWSER_FAMILY_PREFIXES) {
    if (stemLower.startsWith(family.prefixLower)) {
      return {
        bundleId: family.canonicalBundleId,
        browserName: family.browserName,
      };
    }
  }
  // Dynamic unlisted browsers never carry a trailing wildcard; also reject the
  // synthetic LS shell-guard `url` sentinel on the Hub actuator path.
  if (
    hasWildcard ||
    !STRICT_BUNDLE_ID_RE.test(rawBundleId) ||
    stemLower === 'url'
  ) {
    return undefined;
  }
  const sanitizedName = sanitizeBrowserDeniedName(rawBrowserName);
  if (!sanitizedName) {
    return undefined;
  }
  const safeName = URL_LIKE_TOKEN_RE.test(sanitizedName)
    ? 'Web Browser'
    : sanitizedName;
  return { bundleId: rawBundleId, browserName: safeName };
}

/**
 * Validates a closed 4-key {@link ComputerBrowserDeniedEvent}, returning a
 * fresh plain object with sanitized `browserName`, or `undefined` on any
 * schema, length, character-class, or prototype violation.
 */
export function validateBrowserDeniedEvent(
  raw: unknown,
): ComputerBrowserDeniedEvent | undefined {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const keys = Object.keys(raw);
  if (keys.length !== BROWSER_DENIED_EVENT_KEYS.size) {
    return undefined;
  }
  for (const key of keys) {
    if (!BROWSER_DENIED_EVENT_KEYS.has(key)) {
      return undefined;
    }
  }
  const rootConversationId = raw['rootConversationId'];
  const cascadeId = raw['cascadeId'];
  const rawBrowserName = raw['browserName'];
  const bundleId = raw['bundleId'];
  if (
    typeof rootConversationId !== 'string' ||
    typeof cascadeId !== 'string' ||
    typeof rawBrowserName !== 'string' ||
    typeof bundleId !== 'string'
  ) {
    return undefined;
  }
  if (
    rootConversationId.length === 0 ||
    rootConversationId.length > MAX_BROWSER_DENIED_ID_LENGTH ||
    !EVENT_ID_RE.test(rootConversationId)
  ) {
    return undefined;
  }
  if (
    cascadeId.length === 0 ||
    cascadeId.length > MAX_BROWSER_DENIED_ID_LENGTH ||
    !EVENT_ID_RE.test(cascadeId)
  ) {
    return undefined;
  }
  if (
    rawBrowserName.length === 0 ||
    rawBrowserName.length > MAX_BROWSER_DENIED_NAME_LENGTH
  ) {
    return undefined;
  }
  const browserName = sanitizeBrowserDeniedName(rawBrowserName);
  if (
    browserName.length === 0 ||
    browserName.length > MAX_BROWSER_DENIED_NAME_LENGTH
  ) {
    return undefined;
  }
  if (
    bundleId.length === 0 ||
    bundleId.length > MAX_BROWSER_DENIED_BUNDLE_ID_LENGTH ||
    !BUNDLE_ID_OR_PREFIX_RE.test(bundleId)
  ) {
    return undefined;
  }
  if (bundleId.endsWith('*') && !CANONICAL_WILDCARD_BUNDLES.has(bundleId)) {
    return undefined;
  }
  return { rootConversationId, cascadeId, browserName, bundleId };
}

function parseBrowserDeniedLine(
  errorText: unknown,
): CanonicalBrowserBundle | undefined {
  if (typeof errorText !== 'string' || !errorText.startsWith('APP_DENIED: ')) {
    return undefined;
  }
  const match = BROWSER_DENIED_LINE_RE.exec(errorText);
  if (!match) {
    return undefined;
  }
  return canonicalizeBrowserDenial(match[2], match[1]);
}

/**
 * Extracts and canonicalizes a {@link ComputerBrowserDeniedEvent} from a
 * fulfilled `ComputerResult` (top-level `APP_DENIED` or first failed action
 * `APP_DENIED`). Returns `undefined` for non-browser errors, missing/invalid
 * conversation IDs, or malformed payloads.
 */
export function extractBrowserDenialFromResult(
  candidate: ComputerDenialCandidate,
): ComputerBrowserDeniedEvent | undefined {
  let parsed: CanonicalBrowserBundle | undefined;
  if (candidate.errorCode === 'APP_DENIED') {
    parsed = parseBrowserDeniedLine(candidate.error);
  }
  if (!parsed && candidate.results) {
    for (const action of candidate.results) {
      if (action.ok !== true && action.errorCode === 'APP_DENIED') {
        parsed = parseBrowserDeniedLine(action.error);
        if (parsed) {
          break;
        }
      }
    }
  }
  if (!parsed) {
    return undefined;
  }
  return validateBrowserDeniedEvent({
    rootConversationId: candidate.rootConversationId,
    cascadeId: candidate.cascadeId,
    browserName: parsed.browserName,
    bundleId: parsed.bundleId,
  });
}

function setBoundedLru<K, V>(
  map: Map<K, V>,
  key: K,
  val: V,
  max: number,
): void {
  if (map.has(key)) {
    map.delete(key);
  } else {
    while (map.size >= max) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      map.delete(oldest);
    }
  }
  map.set(key, val);
}

/**
 * Bounded 1-per-`(rootConversationId, turnKey)` main-process deduplicator
 * (`<= 64` explicit `(root, turnKey)` entries, `<= 64` tracked root
 * conversations).
 *
 * Supports both explicit `turnKey` claims (`tryRecord(root, turnKey)`) and
 * synchronous monotonic per-root turn tracking (`tryRecordCurrentTurn` +
 * `advanceTurn`) where `lastEmittedTurnSeq` is stored inside the single
 * `roots` map so eviction can never leave stale cross-map suppression.
 */
export class BrowserDeniedDeduper {
  private readonly emitted = new Map<string, boolean>();
  private readonly roots = new Map<string, RootTurnState>();
  private readonly maxEntries: number;
  private readonly maxRoots: number;

  constructor(
    maxEntries = MAX_BROWSER_DENIED_ENTRIES,
    maxRoots = MAX_BROWSER_DENIED_TRACKED_ROOTS,
  ) {
    this.maxEntries = Math.max(
      1,
      Math.min(MAX_BROWSER_DENIED_ENTRIES, maxEntries),
    );
    this.maxRoots = Math.max(
      1,
      Math.min(MAX_BROWSER_DENIED_TRACKED_ROOTS, maxRoots),
    );
  }

  /** Number of retained explicit `(rootConversationId, turnKey)` dedupe entries. */
  get size(): number {
    return this.emitted.size;
  }

  /** Number of retained per-root turn counters. */
  get trackedRootCount(): number {
    return this.roots.size;
  }

  private getOrCreateRoot(rootConversationId: string): RootTurnState {
    const existing = this.roots.get(rootConversationId);
    if (existing) {
      setBoundedLru(this.roots, rootConversationId, existing, this.maxRoots);
      return existing;
    }
    const created: RootTurnState = { turnSeq: 0 };
    setBoundedLru(this.roots, rootConversationId, created, this.maxRoots);
    return created;
  }

  private static makeKey(rootConversationId: string, turnKey: string): string {
    return `${rootConversationId}\0${turnKey}`;
  }

  private isValidKeyPart(value: unknown): value is string {
    return (
      typeof value === 'string' &&
      value.length > 0 &&
      value.length <= MAX_BROWSER_DENIED_ID_LENGTH &&
      !value.includes('\0')
    );
  }

  /** Whether `(rootConversationId, turnKey)` has already emitted (refreshes LRU). */
  has(rootConversationId: string, turnKey: string): boolean {
    if (
      !this.isValidKeyPart(rootConversationId) ||
      !this.isValidKeyPart(turnKey)
    ) {
      return false;
    }
    const key = BrowserDeniedDeduper.makeKey(rootConversationId, turnKey);
    if (!this.emitted.has(key)) {
      return false;
    }
    setBoundedLru(this.emitted, key, true, this.maxEntries);
    return true;
  }

  /**
   * Atomically records `(rootConversationId, turnKey)`. Returns `true` only on
   * the first emission for that pair; subsequent calls return `false` and
   * refresh the entry's LRU recency.
   */
  tryRecord(rootConversationId: string, turnKey: string): boolean {
    if (
      !this.isValidKeyPart(rootConversationId) ||
      !this.isValidKeyPart(turnKey)
    ) {
      return false;
    }
    const key = BrowserDeniedDeduper.makeKey(rootConversationId, turnKey);
    if (this.emitted.has(key)) {
      setBoundedLru(this.emitted, key, true, this.maxEntries);
      return false;
    }
    setBoundedLru(this.emitted, key, true, this.maxEntries);
    return true;
  }

  /**
   * Synchronously records an emission for the root conversation's current
   * monotonic turn (returns `true` only once per active turn).
   */
  tryRecordCurrentTurn(rootConversationId: string): boolean {
    if (
      typeof rootConversationId !== 'string' ||
      !EVENT_ID_RE.test(rootConversationId)
    ) {
      return false;
    }
    const state = this.getOrCreateRoot(rootConversationId);
    if (state.lastEmittedTurnSeq === state.turnSeq) {
      return false;
    }
    state.lastEmittedTurnSeq = state.turnSeq;
    return true;
  }

  /**
   * Advances `rootConversationId` to its next turn once all active computer-use
   * actors for that root have gone idle. Untracked roots are ignored so idle
   * non-browser turns allocate zero entries.
   */
  advanceTurn(rootConversationId: string): void {
    const state = this.roots.get(rootConversationId);
    if (!state) {
      return;
    }
    state.turnSeq += 1;
    setBoundedLru(this.roots, rootConversationId, state, this.maxRoots);
  }

  /** Purges all dedupe and turn-counter state for a deleted/closed conversation. */
  forgetConversation(rootConversationId: string): void {
    if (!rootConversationId) {
      return;
    }
    this.roots.delete(rootConversationId);
    const prefix = `${rootConversationId}\0`;
    for (const key of [...this.emitted.keys()]) {
      if (key.startsWith(prefix)) {
        this.emitted.delete(key);
      }
    }
  }

  /** Clears all per-root turn and dedupe state. */
  reset(): void {
    this.emitted.clear();
    this.roots.clear();
  }
}
