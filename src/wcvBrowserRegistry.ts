import {
  app,
  shell,
  WebContentsView,
  type BrowserWindow,
  type ContextMenuParams,
  type NavigationEntry,
  type Rectangle,
  type RenderProcessGoneDetails,
  type RestoreOptions,
  type View,
  type WebContents,
  type WebPreferences,
} from 'electron';
import {
  configureWebviewSessionProxy,
  type WebviewProxySession,
} from './beyondcorpPac';
import { VALID_PARTITION_RE } from './constants';
import {
  deviceChooserController,
  type DeviceChooserHostContext,
} from './deviceChooser';
import {
  isGuestAgentControlled,
  notifyGuestAgentControlArmed,
  registerGuestAgentControlPredicate,
  registerGuestAgentOwnershipPredicate,
} from './guestAgentControl';
import {
  guestDialogController,
  type DialogGuestWebContents,
} from './guestDialogController';
import {
  guestNetworkController,
  isNetworkTrackableContents,
} from './guestNetworkController';
import {
  configureSessionPromptPreload,
  guestPromptController,
  type PromptHostContext,
} from './guestPromptController';
import { guestWebMcpController } from './guestWebMcpController';
import {
  dismissNativeGuestPopups,
  executeJavaScriptInIsolatedWorldWhenReady,
  POPUP_GUARD_ISOLATED_WORLD_ID,
} from './isolatedWorldExec';
import {
  getHubClipView,
  getHubCurtainView,
  getHubView,
  registerWindowWebContents,
  setHubSurfaceTransparent,
} from './utils';
import {
  attachWebviewWebAuthnUserActivationTracking,
  configureSessionWebAuthn,
} from './webauthn';
import {
  configureWebviewBrowserContents,
  isAppDeepLinkUrl,
  isExternalOnlyAuthUrl,
  validateWebviewNavigationUrl,
} from './webviewBrowser';

export const MAX_HIDDEN_WCV_TABS = 20;
export const DEFAULT_MIN_HIDDEN_WCV_TABS = 3;
export const DEFAULT_HIDDEN_WCV_MEMORY_BUDGET_BYTES = 2 * 1024 * 1024 * 1024;
export const FALLBACK_HIDDEN_WCV_MEMORY_BYTES = 50 * 1024 * 1024;
export const DEFAULT_LOAD_SETTLED_REVEAL_TIMEOUT_MS = 500;
/** Releases a slide hold this long after the last transitioning update. */
export const SLOT_TRANSITION_RELEASE_TIMEOUT_MS = 1000;

/** Guest identifier paired with its optional renderer OS PID for memory accounting. */
export interface WcvGuestPidInfo {
  webContentsId: number;
  pid?: number;
}

/** Minimal `app.getAppMetrics()` entry inspected for working-set memory size in KB. */
export interface WcvProcessMetricLike {
  pid?: number;
  memory?: {
    workingSetSize?: number;
  };
}

/**
 * Computes physical working-set memory in bytes per guest `webContentsId` from
 * Electron `app.getAppMetrics()` (`workingSetSize` is reported in KB), dividing
 * shared renderer OS PIDs evenly across guests sharing that PID so physical RAM
 * is not double-counted.
 */
export function computeGuestMemoryBytesByWebContentsId(
  guests: readonly WcvGuestPidInfo[],
  metrics: readonly WcvProcessMetricLike[] | null | undefined,
): Map<number, number> {
  const result = new Map<number, number>();
  if (!Array.isArray(metrics) || metrics.length === 0 || guests.length === 0) {
    return result;
  }
  const bytesByPid = new Map<number, number>();
  for (const metric of metrics) {
    const pid = metric?.pid;
    const kb = metric?.memory?.workingSetSize;
    if (
      typeof pid === 'number' &&
      pid > 0 &&
      typeof kb === 'number' &&
      Number.isFinite(kb) &&
      kb >= 0
    ) {
      bytesByPid.set(pid, Math.round(kb * 1024));
    }
  }
  const uniqueGuests: WcvGuestPidInfo[] = [];
  const seenIds = new Set<number>();
  for (const guest of guests) {
    if (!seenIds.has(guest.webContentsId)) {
      seenIds.add(guest.webContentsId);
      uniqueGuests.push(guest);
    }
  }
  const pidCounts = new Map<number, number>();
  for (const guest of uniqueGuests) {
    if (typeof guest.pid === 'number' && bytesByPid.has(guest.pid)) {
      pidCounts.set(guest.pid, (pidCounts.get(guest.pid) ?? 0) + 1);
    }
  }
  for (const guest of uniqueGuests) {
    if (typeof guest.pid !== 'number') {
      continue;
    }
    const pidBytes = bytesByPid.get(guest.pid);
    const sharedCount = pidCounts.get(guest.pid) ?? 1;
    if (pidBytes !== undefined) {
      result.set(guest.webContentsId, Math.round(pidBytes / sharedCount));
    }
  }
  return result;
}

export const DEFAULT_HIDDEN_WCV_BOUNDS: Rectangle = {
  x: 0,
  y: 0,
  width: 1280,
  height: 800,
};

export const WCV_GUEST_EVENT_CHANNEL = 'wcv:guest-event';
export const NO_DRAG_USER_CSS =
  '*, *::before, *::after { -webkit-app-region: no-drag !important; app-region: no-drag !important; }';

/** Maximum UTF-16 length of a forwarded guest `console-message` string. */
export const MAX_WCV_CONSOLE_MESSAGE_LENGTH = 512;

/** Maximum UTF-16 length of a forwarded guest `console-message` `sourceId`. */
export const MAX_WCV_CONSOLE_SOURCE_ID_LENGTH = 256;

/** Maximum UTF-16 length of an isolated-world selection watcher payload. */
export const MAX_WCV_SELECTION_CONSOLE_MESSAGE_LENGTH = 65536;

const GUEST_SELECTION_CONSOLE_PREFIX = '__AGY_BROWSER_SELECTION__';

/** Normalized string severity for a forwarded guest console event. */
export type WcvConsoleLevel = 'debug' | 'info' | 'warning' | 'error';

/** Sanitized, bounded payload emitted to the Hub renderer for guest `console-message` events. */
export interface NormalizedWcvConsoleMessage {
  level: 0 | 1 | 2 | 3;
  consoleLevel: WcvConsoleLevel;
  message: string;
  line: number;
  lineNumber: number;
  sourceId: string;
}

function parseConsoleSeverity(rawLevel: unknown): {
  level: 0 | 1 | 2 | 3;
  consoleLevel: WcvConsoleLevel;
} {
  if (typeof rawLevel === 'string') {
    switch (rawLevel.toLowerCase()) {
      case 'error':
        return { level: 3, consoleLevel: 'error' };
      case 'warning':
      case 'warn':
        return { level: 2, consoleLevel: 'warning' };
      case 'debug':
      case 'verbose':
        return { level: 0, consoleLevel: 'debug' };
      default:
        return { level: 1, consoleLevel: 'info' };
    }
  }
  if (typeof rawLevel === 'number' && Number.isFinite(rawLevel)) {
    if (rawLevel >= 3) {
      return { level: 3, consoleLevel: 'error' };
    }
    if (rawLevel === 2) {
      return { level: 2, consoleLevel: 'warning' };
    }
    if (rawLevel <= 0) {
      return { level: 0, consoleLevel: 'debug' };
    }
  }
  return { level: 1, consoleLevel: 'info' };
}

/**
 * Normalizes and bounds an Electron `WebContents` `'console-message'` event
 * (supporting both Electron 35+/44 `Event<WebContentsConsoleMessageEventParams>`
 * objects and legacy positional arguments) for safe IPC forwarding.
 *
 * Drops empty lines, internal Electron/DevTools bundle warnings, and high-rate
 * `debug`/`info` guest log chatter (except isolated-world selection payloads),
 * while truncating `warning`/`error` messages and `sourceId` at the IPC boundary.
 */
export function normalizeWcvConsoleMessageEvent(
  details: unknown,
  legacyArgs: readonly unknown[] = [],
): NormalizedWcvConsoleMessage | null {
  const obj =
    details && typeof details === 'object'
      ? (details as Record<string, unknown>)
      : undefined;
  const hasEventObjectMessage = typeof obj?.message === 'string';
  const rawMessage = hasEventObjectMessage
    ? (obj?.message as string)
    : typeof legacyArgs[1] === 'string'
      ? legacyArgs[1]
      : '';
  if (rawMessage.length === 0) {
    return null;
  }
  const rawSourceId =
    typeof obj?.sourceId === 'string'
      ? obj.sourceId
      : typeof legacyArgs[3] === 'string'
        ? legacyArgs[3]
        : '';
  if (
    rawSourceId.startsWith('node:electron/') ||
    rawSourceId.startsWith('devtools://') ||
    rawSourceId.startsWith('chrome-extension://')
  ) {
    return null;
  }
  const rawLevel = hasEventObjectMessage
    ? (obj?.level ?? legacyArgs[0])
    : legacyArgs[0];
  const { level, consoleLevel } = parseConsoleSeverity(rawLevel);
  const rawLine = hasEventObjectMessage
    ? (obj?.lineNumber ?? obj?.line ?? legacyArgs[2])
    : legacyArgs[2];
  const lineNumber =
    typeof rawLine === 'number' && Number.isFinite(rawLine) && rawLine >= 0
      ? Math.floor(rawLine)
      : 0;
  const sourceId =
    rawSourceId.length > MAX_WCV_CONSOLE_SOURCE_ID_LENGTH
      ? rawSourceId.slice(0, MAX_WCV_CONSOLE_SOURCE_ID_LENGTH)
      : rawSourceId;
  if (rawMessage.startsWith(GUEST_SELECTION_CONSOLE_PREFIX)) {
    if (rawMessage.length > MAX_WCV_SELECTION_CONSOLE_MESSAGE_LENGTH) {
      return null;
    }
    return {
      level,
      consoleLevel,
      message: rawMessage,
      line: lineNumber,
      lineNumber,
      sourceId,
    };
  }
  if (level < 2) {
    return null;
  }
  const message =
    rawMessage.length > MAX_WCV_CONSOLE_MESSAGE_LENGTH
      ? `${rawMessage.slice(0, MAX_WCV_CONSOLE_MESSAGE_LENGTH - 1)}…`
      : rawMessage;
  return {
    level,
    consoleLevel,
    message,
    line: lineNumber,
    lineNumber,
    sourceId,
  };
}

export const MAX_WCV_FIND_TEXT_LENGTH = 1000;
const MAX_TRACKED_FIND_TOKENS_PER_TAB = 64;
export const WCV_STOP_FIND_ACTIONS = [
  'clearSelection',
  'keepSelection',
  'activateSelection',
] as const;

export type WcvStopFindAction = (typeof WCV_STOP_FIND_ACTIONS)[number];

export interface WcvFindOptions {
  forward: boolean;
  findNext: boolean;
  matchCase: boolean;
}

export interface WcvFindInPageResult {
  requestId: number;
  activeMatchOrdinal: number;
  matches: number;
  finalUpdate: boolean;
}

export interface WcvBoundsOptions {
  contentWidth?: number;
  contentHeight?: number;
  isTransitioning?: boolean;
}

/**
 * Clamps a content size to a non-empty clip, allowing 1 extra DIP because the
 * clip's edges and the content size round separately at fractional zoom.
 */
function clampContentToClip(size: WcvSize, clip: Rectangle): WcvSize {
  return {
    width: Math.min(size.width, clip.width + 1),
    height: Math.min(size.height, clip.height + 1),
  };
}

interface CapturedNavigationHistory {
  entries: NavigationEntry[];
  index: number;
}

type RestoreHistoryResult = 'restored' | 'cache-miss' | 'not-restored';

/**
 * Drops history entries the guest may not navigate to (the same checks a fresh
 * `loadURL` gets) and re-points `index` at the active entry. Returns undefined
 * when the active entry itself is dropped, so the caller falls back to
 * loading the last URL.
 */
function filterRestorableHistory(
  history: CapturedNavigationHistory | undefined,
): RestoreOptions | undefined {
  if (!history) {
    return undefined;
  }
  const entries: NavigationEntry[] = [];
  let index = -1;
  history.entries.forEach((navEntry, i) => {
    if (
      isExternalOnlyAuthUrl(navEntry.url) ||
      !validateWebviewNavigationUrl(navEntry.url, 'http://127.0.0.1').allowed
    ) {
      return;
    }
    if (i === history.index) {
      index = entries.length;
    }
    entries.push(navEntry);
  });
  return index >= 0 ? { entries, index } : undefined;
}

export function getLiveGuestWebContents(
  entry: { view: { webContents: WebContents } },
): WebContents | undefined {
  const wc = entry.view.webContents;
  return wc && !wc.isDestroyed() ? wc : undefined;
}

/** Captures a live guest's back/forward stack so eviction can restore it later. */
function captureHistory(
  wc: WebContents | undefined,
): CapturedNavigationHistory | undefined {
  if (!wc || wc.isDestroyed()) {
    return undefined;
  }
  try {
    const entries = wc.navigationHistory?.getAllEntries?.() ?? [];
    const index = wc.navigationHistory?.getActiveIndex?.() ?? -1;
    return entries.length > 0 && index >= 0 && index < entries.length
      ? { entries, index }
      : undefined;
  } catch {
    return undefined;
  }
}

function isCacheMissError(err: unknown): boolean {
  const { code, errno } = (err ?? {}) as { code?: unknown; errno?: unknown };
  return code === 'ERR_CACHE_MISS' || errno === -10;
}

/** Restores a captured stack without re-posting form data. */
async function restoreHistory(
  wc: WebContents,
  history: RestoreOptions | undefined,
): Promise<RestoreHistoryResult> {
  if (!history || typeof wc.navigationHistory?.restore !== 'function') {
    return 'not-restored';
  }
  try {
    await wc.navigationHistory.restore(history);
    return 'restored';
  } catch (err) {
    // restore() also rejects when the active page fails to load (including
    // ERR_ABORTED from a superseding navigation) after the stack is already in
    // place; loading the last URL then would clobber it. The tab may also
    // have been closed while restore() was pending.
    if (wc.isDestroyed()) {
      return 'not-restored';
    }
    let stackInPlace: boolean;
    try {
      stackInPlace = (wc.navigationHistory.getAllEntries?.().length ?? 0) > 0;
    } catch {
      return 'not-restored';
    }
    if (!stackInPlace) {
      return 'not-restored';
    }
    return isCacheMissError(err) ? 'cache-miss' : 'restored';
  }
}

/** Request payload accepted by {@link WcvBrowserRegistry.acquire}. */
export interface WcvAcquireRequest {
  tabKey: string;
  partition: string;
  initialUrl?: string;
  title?: string;
  defaultMuted?: boolean;
}

/** Normalized main-frame load failure metadata retained per tab entry. */
export interface WcvLoadError {
  errorCode: number;
  errorDescription: string;
  validatedURL: string;
}

/** Partial or complete DIP bounds accepted when showing or resizing a tab view. */
export interface WcvBoundsInput {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

/** Positive DIP dimensions cached for a guest view. */
export interface WcvSize {
  width: number;
  height: number;
}

/** Reason codes emitted when a window's `clipView` reveal state changes. */
export type WcvClipVisibilityReason =
  | 'load-settled'
  | 'load-settled-timeout'
  | 'slot-transition-timeout'
  | 'tab-reparented'
  | 'bounds-changed'
  | 'guest-load-failed'
  | 'guest-render-process-gone'
  | 'remote-stream-started'
  | 'remote-stream-stopped'
  | 'remote-stream-recovered'
  | 'disposed'
  | 'guest-destroyed';

/** Event names forwarded to the owning Hub renderer on {@link WCV_GUEST_EVENT_CHANNEL}. */
export type WcvGuestEventType =
  | 'will-navigate'
  | 'did-start-navigation'
  | 'did-redirect-navigation'
  | 'dom-ready'
  | 'did-start-loading'
  | 'did-stop-loading'
  | 'did-navigate'
  | 'did-navigate-in-page'
  | 'page-title-updated'
  | 'page-favicon-updated'
  | 'audio-state-changed'
  | 'remote-state-changed'
  | 'found-in-page'
  | 'context-menu'
  | 'console-message'
  | 'did-fail-load'
  | 'render-process-gone';

/** Live registry record for a managed built-in browser `WebContentsView` tab. */
export interface WcvEntry extends WcvAcquireRequest {
  view: WebContentsView;
  webContentsId: number;
  parentWindow: BrowserWindow;
  hubSender: WebContents;
  lastShownAt: number;
  lastUrl: string;
  lastTitle: string;
  clipRevealReady: boolean;
  visible?: boolean;
  pinned?: boolean;
  crashed?: boolean;
  htmlFullscreen?: boolean;
  isAgentStepActive?: boolean;
  everAgentOwned?: boolean;
  defaultMuted?: boolean;
  audible?: boolean;
  lastEmittedAudioMuted?: boolean;
  lastEmittedAudible?: boolean;
  remoteStreamActive?: boolean;
  remoteControlActive?: boolean;
  boundsDip?: Rectangle;
  appliedBoundsDip?: Rectangle;
  contentSizeDip?: WcvSize;
  isSlotTransitioning?: boolean;
  slotTransitionTimer?: ReturnType<typeof setTimeout>;
  lastNonZeroSize?: WcvSize;
  shownInVisibleClip?: boolean;
  clipRevealTimer?: ReturnType<typeof setTimeout>;
  hasCommittedNonBlankNav?: boolean;
  lastHttpResponseCode?: number | null;
  lastLoadError?: WcvLoadError | null;
}

/** Serializable state snapshot returned to callers and included in guest events. */
export interface WcvTabSnapshot {
  tabKey: string;
  webContentsId: number;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  visible: boolean;
  pinned: boolean;
  crashed: boolean;
  audioMuted: boolean;
  audible: boolean;
  remoteStreamActive: boolean;
  remoteControlActive: boolean;
  lastHttpResponseCode: number | null;
  lastLoadError: WcvLoadError | null;
}

/** Dependency-injection and eviction budget options for {@link WcvBrowserRegistry}. */
export interface WcvBrowserRegistryOptions {
  now?: () => number;
  createView?: (
    partition: string,
    webPreferences: WebPreferences,
  ) => WebContentsView;
  configureProxy?: (
    targetSession: WebviewProxySession | null | undefined,
  ) => Promise<void>;
  openExternal?: (url: string) => Promise<void> | void;
  dialogController?: {
    disposeGuest(wc: DialogGuestWebContents | null | undefined): void;
  };
  getAppMetrics?: () => readonly WcvProcessMetricLike[];
  maxHiddenTabs?: number;
  minHiddenTabs?: number;
  memoryBudgetBytes?: number;
  fallbackGuestMemoryBytes?: number;
}

interface EvictedWcvRecord {
  url: string;
  title: string;
  partition: string;
  hubSenderId: number;
  parentWindow: BrowserWindow;
  history?: CapturedNavigationHistory;
  everAgentOwned?: boolean;
  defaultMuted?: boolean;
}

interface GuestNavigationEventDetails {
  url?: string;
  isMainFrame?: boolean;
  isSameDocument?: boolean;
  isInPlace?: boolean;
}

const contentViewOf = (win: BrowserWindow | null | undefined): View | undefined =>
  !win || win.isDestroyed?.() ? undefined : win.contentView;

const sameRect = (a: Rectangle | undefined, b: Rectangle): boolean =>
  Boolean(
    a &&
      a.x === b.x &&
      a.y === b.y &&
      a.width === b.width &&
      a.height === b.height,
  );

const isNonBlankDocUrl = (raw: string | undefined): boolean =>
  Boolean(
    raw &&
      raw.toLowerCase() !== 'about:blank' &&
      !raw.startsWith('chrome-error://'),
  );

const hasRevealableClipDoc = (
  entry: WcvEntry,
  url: string | undefined,
): boolean => Boolean(entry.hasCommittedNonBlankNav || isNonBlankDocUrl(url));

/** Main-process registry managing built-in browser `WebContentsView` instances keyed by `tabKey`. */
export class WcvBrowserRegistry {
  private readonly options: WcvBrowserRegistryOptions;
  private readonly entries = new Map<string, WcvEntry>();
  private readonly byWebContentsId = new Map<number, WcvEntry>();
  private readonly evicted = new Map<string, EvictedWcvRecord>();
  private readonly rehydrating = new Map<string, Promise<WcvTabSnapshot | null>>();
  private readonly operationPins = new Map<string, number>();
  private readonly activeRequestedTabByWindow = new WeakMap<
    BrowserWindow,
    string
  >();
  private readonly windowResetEpoch = new WeakMap<BrowserWindow, number>();
  private readonly monitoredWindows = new WeakSet<BrowserWindow>();
  private readonly userMuteOverrides = new Map<string, boolean>();
  private readonly bootstrappedBlankEntries = new WeakSet<WcvEntry>();
  private readonly externallyNavigatedEntries = new WeakSet<WcvEntry>();
  private readonly guestListenerCleanups = new WeakMap<WcvEntry, () => void>();
  private readonly htmlFullscreenListeners = new Set<
    (entry: WcvEntry, active: boolean) => void
  >();
  private readonly tabAcquiredListeners = new Set<
    (entry: WcvEntry) => Promise<void> | void
  >();
  private readonly clipVisibilityListeners = new Set<
    (win: BrowserWindow, reason: WcvClipVisibilityReason) => void
  >();
  private readonly remoteControlRevokedListeners = new Set<
    (tabKey: string, reason: string) => void
  >();
  private readonly remoteStreamDisconnectListeners = new Set<
    (tabKey: string) => void
  >();
  private readonly windowSlotBounds = new WeakMap<BrowserWindow, Rectangle>();
  private readonly findTokensByEntry = new WeakMap<
    WcvEntry,
    Map<number, number>
  >();
  private readonly inFlightFindTokenByEntry = new WeakMap<WcvEntry, number>();

  constructor(options: WcvBrowserRegistryOptions = {}) {
    this.options = options;
  }

  private getVisibleEntryForWindow(win: BrowserWindow): WcvEntry | undefined {
    const isVis = (e: WcvEntry | undefined): e is WcvEntry =>
      Boolean(
        e &&
          e.parentWindow === win &&
          e.visible &&
          Boolean(getLiveGuestWebContents(e)),
      );
    const reqKey = this.activeRequestedTabByWindow.get(win);
    const req = reqKey !== undefined ? this.entries.get(reqKey) : undefined;
    if (isVis(req)) {
      return req;
    }
    for (const e of this.entries.values()) {
      if (isVis(e)) {
        return e;
      }
    }
    return undefined;
  }

  private resolveInnerSlotSize(
    win: BrowserWindow,
    preferred?: Rectangle,
  ): WcvSize {
    if (preferred && preferred.width > 0 && preferred.height > 0) {
      return { width: preferred.width, height: preferred.height };
    }
    const s = this.windowSlotBounds.get(win);
    if (s && s.width > 0 && s.height > 0) {
      return { width: s.width, height: s.height };
    }
    // Floor cold-park height to window content height so deferred mid-step reveals back clipView from frame 1.
    const w = win as {
      isDestroyed?: () => boolean;
      getContentSize?: () => number[];
    };
    const rawH = !w.isDestroyed?.() ? w.getContentSize?.()?.[1] : undefined;
    const contentH =
      typeof rawH === 'number' && Number.isFinite(rawH) ? Math.round(rawH) : 0;
    return {
      width: DEFAULT_HIDDEN_WCV_BOUNDS.width,
      height: Math.max(DEFAULT_HIDDEN_WCV_BOUNDS.height, contentH),
    };
  }

  private applyClipInnerBounds(entry: WcvEntry, sz: WcvSize): void {
    const inner: Rectangle = { x: 0, y: 0, width: sz.width, height: sz.height };
    if (!sameRect(entry.appliedBoundsDip, inner)) {
      entry.appliedBoundsDip = { ...inner };
      entry.view.setBounds?.(inner);
    }
  }

  private canHoldClipTarget(e: WcvEntry): boolean {
    return (
      !e.crashed &&
      !e.lastLoadError &&
      Boolean(getLiveGuestWebContents(e))
    );
  }

  private isStreamKeepaliveEntry(entry: WcvEntry): boolean {
    return Boolean(entry.remoteStreamActive && this.canHoldClipTarget(entry));
  }

  private isClipEntryRevealReady(entry: WcvEntry): boolean {
    return this.canHoldClipTarget(entry) && Boolean(entry.clipRevealReady);
  }

  /**
   * Whether a visible tab in a clip window needs `hubWcv` see-through: it has
   * a non-empty clip, is mid-slide, or is in HTML fullscreen. A tab left at a
   * zero-size clip after its slide ends shows nothing, so `hubWcv` can be
   * opaque even before the renderer hides it.
   */
  hasClipSurface(entry: WcvEntry): boolean {
    const b = entry.boundsDip;
    return Boolean(
      entry.htmlFullscreen ||
        entry.isSlotTransitioning ||
        (b && b.width > 0 && b.height > 0),
    );
  }

  isClipEntryRevealed(entry: WcvEntry): boolean {
    const win = entry.parentWindow;
    if (
      !getHubClipView(win) ||
      win.isDestroyed?.() ||
      !entry.visible ||
      !this.isClipEntryRevealReady(entry) ||
      this.getVisibleEntryForWindow(win) !== entry
    ) {
      return false;
    }
    const b = entry.boundsDip;
    return Boolean(entry.htmlFullscreen || (b && b.width > 0 && b.height > 0));
  }

  private clearSlotTransitionTimer(entry: WcvEntry): void {
    if (entry.slotTransitionTimer !== undefined) {
      clearTimeout(entry.slotTransitionTimer);
      entry.slotTransitionTimer = undefined;
    }
  }

  /**
   * Restarts the timer that ends `entry`'s slide hold if the renderer stops
   * sending frames without a final non-transitioning update.
   */
  private armSlotTransitionTimer(entry: WcvEntry): void {
    this.clearSlotTransitionTimer(entry);
    entry.slotTransitionTimer = setTimeout(() => {
      entry.slotTransitionTimer = undefined;
      const win = entry.parentWindow;
      if (
        this.entries.get(entry.tabKey) !== entry ||
        !entry.isSlotTransitioning ||
        !getLiveGuestWebContents(entry)
      ) {
        return;
      }
      entry.isSlotTransitioning = false;
      const b = entry.boundsDip;
      if (entry.contentSizeDip && b && b.width > 0 && b.height > 0) {
        entry.contentSizeDip = clampContentToClip(entry.contentSizeDip, b);
      }
      if (
        getHubClipView(win) &&
        !win.isDestroyed?.() &&
        this.getVisibleEntryForWindow(win) === entry
      ) {
        this.syncWindowClipAndEntryBounds(win);
        this.notifyClipVisibilityChanged(win, 'slot-transition-timeout');
      }
    }, SLOT_TRANSITION_RELEASE_TIMEOUT_MS);
  }

  private clearClipRevealTimer(entry: WcvEntry): void {
    if (entry.clipRevealTimer !== undefined) {
      clearTimeout(entry.clipRevealTimer);
      entry.clipRevealTimer = undefined;
    }
  }

  private armClipRevealTimerIfNeeded(
    entry: WcvEntry,
    resetExisting = false,
  ): void {
    const win = entry.parentWindow;
    if (
      !getHubClipView(win) ||
      win.isDestroyed?.() ||
      !this.canHoldClipTarget(entry) ||
      entry.clipRevealReady ||
      this.getVisibleEntryForWindow(win) !== entry
    ) {
      this.clearClipRevealTimer(entry);
      return;
    }
    if (entry.clipRevealTimer !== undefined) {
      if (!resetExisting) {
        return;
      }
      this.clearClipRevealTimer(entry);
    }
    entry.clipRevealTimer = setTimeout(() => {
      entry.clipRevealTimer = undefined;
      if (
        this.entries.get(entry.tabKey) === entry &&
        this.canHoldClipTarget(entry) &&
        this.getVisibleEntryForWindow(entry.parentWindow) === entry
      ) {
        this.markClipEntryRevealReady(entry, 'load-settled-timeout');
      }
    }, DEFAULT_LOAD_SETTLED_REVEAL_TIMEOUT_MS);
  }

  private markClipEntryRevealReady(
    entry: WcvEntry,
    reason: WcvClipVisibilityReason,
  ): void {
    this.clearClipRevealTimer(entry);
    if (!this.canHoldClipTarget(entry)) {
      return;
    }
    const wasRevealReady = Boolean(entry.clipRevealReady);
    entry.clipRevealReady = true;
    const win = entry.parentWindow;
    if (
      !wasRevealReady &&
      getHubClipView(win) &&
      !win.isDestroyed?.() &&
      this.getVisibleEntryForWindow(win) === entry
    ) {
      this.syncWindowClipAndEntryBounds(win);
      this.notifyClipVisibilityChanged(win, reason);
    }
  }

  private hideClipEntryOnFault(
    entry: WcvEntry,
    reason: WcvClipVisibilityReason,
    forceSync = false,
  ): void {
    entry.clipRevealReady = false;
    this.clearClipRevealTimer(entry);
    const win = entry.parentWindow;
    if (!getHubClipView(win)) {
      return;
    }
    if (entry.htmlFullscreen) {
      this.clearHtmlFullscreen(entry, false);
    }
    entry.view.setVisible?.(false);
    if (
      (entry.visible || forceSync || entry.remoteStreamActive) &&
      !win.isDestroyed?.()
    ) {
      this.syncWindowClipAndEntryBounds(win);
      this.notifyClipVisibilityChanged(win, reason);
    }
  }

  /**
   * Synchronizes `clipView` and inner guest `WebContentsView` bounds for `win`;
   * holds `appliedBoundsDip` steady while `isAgentStepActive` is true (preserving
   * screenshot-to-CDP coordinate correspondence) until `setAgentStepActive` clears.
   * While a slide is in flight on an already-revealed tab, the guest never
   * shrinks below its applied size, so it lays out at most once per slide;
   * `bypassTransitionRatchet` skips that hold when the window had no visible
   * clip area, so an opening slide sizes the guest to its target on frame 0.
   */
  private syncWindowClipAndEntryBounds(
    win: BrowserWindow,
    bypassTransitionRatchet = false,
  ): void {
    const clipView = getHubClipView(win);
    if (!win || win.isDestroyed?.() || !clipView) {
      return;
    }
    const active = this.getVisibleEntryForWindow(win);
    const streamedHidden: WcvEntry[] = [];
    for (const e of this.getEntriesForWindow(win)) {
      if (e !== active && getLiveGuestWebContents(e)) {
        if (this.isStreamKeepaliveEntry(e)) {
          if (
            !Array.isArray(clipView.children) ||
            !clipView.children.includes(e.view)
          ) {
            e.appliedBoundsDip = undefined;
            clipView.addChildView?.(e.view, 0);
          }
          if (
            !e.appliedBoundsDip ||
            e.appliedBoundsDip.width <= 0 ||
            e.appliedBoundsDip.height <= 0
          ) {
            this.applyClipInnerBounds(
              e,
              this.resolveInnerSlotSize(
                win,
                e.contentSizeDip
                  ? { x: 0, y: 0, ...e.contentSizeDip }
                  : e.boundsDip,
              ),
            );
          }
          e.view.setVisible?.(true);
          streamedHidden.push(e);
        } else {
          e.view.setVisible?.(false);
        }
      }
    }
    if (!active) {
      if (streamedHidden.length > 0) {
        const first = streamedHidden[0];
        const baseSize = this.resolveInnerSlotSize(
          win,
          first.contentSizeDip
            ? { x: 0, y: 0, ...first.contentSizeDip }
            : first.boundsDip,
        );
        let width = baseSize.width;
        let height = baseSize.height;
        for (const e of streamedHidden) {
          if (e.appliedBoundsDip) {
            width = Math.max(width, e.appliedBoundsDip.width);
            height = Math.max(height, e.appliedBoundsDip.height);
          }
        }
        clipView.setBounds?.({ x: 0, y: 0, width, height });
        clipView.setVisible?.(true);
      } else {
        clipView.setVisible?.(false);
      }
      return;
    }
    const b = active.boundsDip;
    const hasSlot = Boolean(b && b.width > 0 && b.height > 0);
    const fs = active.htmlFullscreen
      ? this.resolveFullscreenBounds(active)
      : undefined;
    const baseDesired = this.resolveInnerSlotSize(
      win,
      active.contentSizeDip
        ? { x: 0, y: 0, ...active.contentSizeDip }
        : b,
    );
    // Never lay the guest out narrower or shorter than the clip, which can be
    // 1 DIP larger than the rounded content size at fractional zoom.
    const desired: WcvSize = fs ?? {
      width: Math.max(baseDesired.width, b?.width ?? 0),
      height: Math.max(baseDesired.height, b?.height ?? 0),
    };
    const shouldRatchet = Boolean(
      !fs &&
        !bypassTransitionRatchet &&
        active.isSlotTransitioning &&
        active.shownInVisibleClip &&
        active.appliedBoundsDip &&
        active.appliedBoundsDip.width > 0 &&
        active.appliedBoundsDip.height > 0,
    );
    const targetInnerSize: WcvSize =
      shouldRatchet && active.appliedBoundsDip
        ? {
            width: Math.max(active.appliedBoundsDip.width, desired.width),
            height: Math.max(active.appliedBoundsDip.height, desired.height),
          }
        : desired;
    const deferAgentResize = Boolean(
      active.isAgentStepActive &&
        !fs &&
        active.appliedBoundsDip &&
        active.appliedBoundsDip.width > 0 &&
        active.appliedBoundsDip.height > 0,
    );
    if (!deferAgentResize) {
      this.applyClipInnerBounds(active, targetInnerSize);
    }
    if (!this.isClipEntryRevealReady(active) || (!fs && !hasSlot)) {
      active.view.setVisible?.(false);
      if (b) {
        clipView.setBounds?.(b);
      }
      clipView.setVisible?.(false);
      return;
    }
    const kids = clipView.children;
    if (!Array.isArray(kids) || kids[kids.length - 1] !== active.view) {
      clipView.addChildView?.(active.view);
    }
    active.view.setVisible?.(true);
    const clipTargetBounds = fs ?? b;
    if (clipTargetBounds) {
      clipView.setBounds?.(clipTargetBounds);
    }
    clipView.setVisible?.(true);
    active.shownInVisibleClip = true;
  }

  /** Registers a listener notified when a window's `clipView` reveal state changes. */
  onClipVisibilityChanged(
    listener: (win: BrowserWindow, reason: WcvClipVisibilityReason) => void,
  ): () => void {
    this.clipVisibilityListeners.add(listener);
    return () => {
      this.clipVisibilityListeners.delete(listener);
    };
  }

  private notifyClipVisibilityChanged(
    win: BrowserWindow,
    reason: WcvClipVisibilityReason,
  ): void {
    for (const listener of [...this.clipVisibilityListeners]) {
      try {
        listener(win, reason);
      } catch {
        // Isolate listener errors from guest lifecycle paths.
      }
    }
  }

  /** Registers a listener notified when a guest enters or exits HTML fullscreen. */
  onHtmlFullscreenChanged(
    listener: (entry: WcvEntry, active: boolean) => void,
  ): () => void {
    this.htmlFullscreenListeners.add(listener);
    return () => {
      this.htmlFullscreenListeners.delete(listener);
    };
  }

  /** Registers a listener awaited after `acquire` attaches or re-parents a tab. */
  onTabAcquired(
    listener: (entry: WcvEntry) => Promise<void> | void,
  ): () => void {
    this.tabAcquiredListeners.add(listener);
    return () => {
      this.tabAcquiredListeners.delete(listener);
    };
  }

  private async notifyTabAcquired(entry: WcvEntry): Promise<void> {
    for (const fn of this.tabAcquiredListeners) {
      await Promise.resolve(fn(entry)).catch(() => undefined);
    }
  }

  private now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  async acquire(
    parentWindow: BrowserWindow,
    hubSender: WebContents,
    request: WcvAcquireRequest,
  ): Promise<WcvTabSnapshot> {
    if (!request.tabKey || !VALID_PARTITION_RE.test(request.partition)) {
      throw new Error(`Invalid WCV tabKey or partition: ${request.tabKey}`);
    }
    const existing = this.entries.get(request.tabKey);
    const existingWc = existing ? getLiveGuestWebContents(existing) : undefined;
    if (existing && existingWc && existing.partition === request.partition) {
      if (
        !existing.hubSender.isDestroyed() &&
        existing.hubSender.id !== hubSender.id &&
        existing.parentWindow !== parentWindow &&
        !existing.parentWindow.isDestroyed?.()
      ) {
        throw new Error(
          `Tab ${request.tabKey} is already owned by another Hub window`,
        );
      }
      const oldWindow = existing.parentWindow;
      const wasVisibleOnOld = Boolean(existing.visible);
      const hadOldClip = Boolean(getHubClipView(oldWindow));
      const reparentClip =
        oldWindow !== parentWindow &&
        Boolean(hadOldClip || getHubClipView(parentWindow));
      if (reparentClip) {
        this.clearClipRevealTimer(existing);
        if (this.activeRequestedTabByWindow.get(oldWindow) === request.tabKey) {
          this.activeRequestedTabByWindow.delete(oldWindow);
        }
        existing.visible = false;
        if (existing.htmlFullscreen) {
          this.clearHtmlFullscreen(existing, false);
        }
      }
      existing.parentWindow = parentWindow;
      existing.hubSender = hubSender;
      existing.lastShownAt = this.now();
      if (oldWindow !== parentWindow) {
        registerWindowWebContents(parentWindow, existingWc);
      }
      if (reparentClip) {
        this.ensureWindowMonitored(parentWindow);
        getHubClipView(oldWindow)?.removeChildView?.(existing.view);
        contentViewOf(oldWindow)?.removeChildView?.(existing.view);
        if (hadOldClip && !oldWindow.isDestroyed?.()) {
          this.syncWindowClipAndEntryBounds(oldWindow);
          if (wasVisibleOnOld || existing.remoteStreamActive) {
            this.notifyClipVisibilityChanged(oldWindow, 'tab-reparented');
          }
        }
        existing.boundsDip = undefined;
        existing.appliedBoundsDip = undefined;
        existing.contentSizeDip = undefined;
        existing.shownInVisibleClip = false;
        if (hadOldClip && !getHubClipView(parentWindow)) {
          existing.view.setVisible?.(true);
        } else if (!hadOldClip && Boolean(getHubClipView(parentWindow))) {
          existing.clipRevealReady =
            this.canHoldClipTarget(existing) &&
            !existingWc.isLoading?.() &&
            hasRevealableClipDoc(existing, existing.lastUrl);
        }
        this.parkHiddenView(existing);
        if (
          existing.remoteStreamActive &&
          getHubClipView(parentWindow) &&
          !parentWindow.isDestroyed?.()
        ) {
          this.notifyClipVisibilityChanged(parentWindow, 'tab-reparented');
        }
      }
      if (isNetworkTrackableContents(existingWc)) {
        guestNetworkController.trackGuest(existingWc, {
          ownerId: hubSender.id,
          sender: hubSender,
        });
      }
      if (reparentClip) {
        await this.notifyTabAcquired(existing);
      }
      return this.toSnapshot(existing);
    }

    const saved = this.evicted.get(request.tabKey);
    if (
      saved &&
      saved.hubSenderId !== hubSender.id &&
      saved.parentWindow !== parentWindow &&
      !saved.parentWindow.isDestroyed?.()
    ) {
      throw new Error(
        `Tab ${request.tabKey} is already owned by another Hub window`,
      );
    }
    const preservedUrl = existing?.lastUrl || saved?.url || '';
    const lastTitle =
      existing?.lastTitle || saved?.title || request.title || '';
    const everAgentOwned = Boolean(
      existing?.everAgentOwned || saved?.everAgentOwned,
    );
    const defaultMuted = Boolean(
      existing?.defaultMuted || saved?.defaultMuted || request.defaultMuted,
    );
    if (existing) {
      this.dispose(request.tabKey, false);
    }
    this.evicted.delete(request.tabKey);

    const blinkWebMcp = guestWebMcpController.isEnabled();
    const webPreferences: WebPreferences = {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      focusOnNavigation: false,
      backgroundThrottling: false,
      partition: request.partition,
      // Chromium fixes `enableBlinkFeatures` at view creation; `setEnabled(false)`
      // disables CDP and settles calls on already-created tabs.
      ...(blinkWebMcp ? { enableBlinkFeatures: 'WebMCP' } : {}),
    };
    const view = this.options.createView
      ? this.options.createView(request.partition, webPreferences)
      : new WebContentsView({ webPreferences });
    const wc = view.webContents;
    guestWebMcpController.noteGuestCreated(wc.id, blinkWebMcp);
    wc.setMaxListeners?.(32);

    const rawTargetUrl =
      preservedUrl && preservedUrl !== 'about:blank'
        ? preservedUrl
        : request.initialUrl || '';
    const isExternalAuth = isExternalOnlyAuthUrl(rawTargetUrl);
    const lastUrl = isExternalAuth ? '' : rawTargetUrl;
    const { defaultMuted: _reqDefaultMuted, ...requestFields } = request;
    const entry: WcvEntry = {
      ...requestFields,
      view,
      webContentsId: wc.id,
      parentWindow,
      hubSender,
      lastShownAt: this.now(),
      lastUrl,
      lastTitle,
      clipRevealReady: false,
      ...(everAgentOwned ? { everAgentOwned: true } : {}),
      ...(defaultMuted ? { defaultMuted: true } : {}),
    };
    entry.lastEmittedAudioMuted = this.isTabEffectivelyMuted(
      entry.tabKey,
      entry,
    );
    this.entries.set(request.tabKey, entry);
    this.byWebContentsId.set(wc.id, entry);

    const openExternal = (url: string): Promise<void> | void =>
      this.openExternalUrl(url);
    registerWindowWebContents(parentWindow, wc);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    configureSessionWebAuthn(wc.session as any);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    configureSessionPromptPreload(wc.session as any);
    attachWebviewWebAuthnUserActivationTracking(wc);
    configureWebviewBrowserContents(wc, {
      hostWebContents: hubSender,
      getHostWebContents: () => entry.hubSender,
      getParentWindow: () => entry.parentWindow,
      openExternal,
      now: this.options.now,
      isAgentControlled: () => Boolean(entry.isAgentStepActive),
      isVisible: () => Boolean(entry.visible),
    });
    wc.setAudioMuted?.(true);
    wc.setZoomLevel?.(0);
    void Promise.resolve(wc.setVisualZoomLevelLimits?.(1, 1)).catch(
      () => undefined,
    );
    wc.setIgnoreMenuShortcuts?.(true);
    this.attachGuestListeners(entry);
    this.ensureWindowMonitored(parentWindow);
    this.parkHiddenView(entry);

    let guestNavigationStarted = false;
    const onPreProxyNav = (
      details?: GuestNavigationEventDetails,
      url?: string,
      _isInPlace?: boolean,
      isMainFrame = true,
    ): void => {
      const navUrl = (url ?? details?.url ?? '').trim();
      const mainFrame = (details?.isMainFrame ?? isMainFrame) !== false;
      if (mainFrame && navUrl && navUrl.toLowerCase() !== 'about:blank') {
        guestNavigationStarted = true;
      }
    };
    wc.on?.('did-start-navigation', onPreProxyNav);
    wc.on?.('will-navigate', onPreProxyNav);
    const configureProxy =
      this.options.configureProxy ?? configureWebviewSessionProxy;
    try {
      await configureProxy(wc.session);
    } finally {
      wc.removeListener?.('did-start-navigation', onPreProxyNav);
      wc.removeListener?.('will-navigate', onPreProxyNav);
    }

    if (!wc.isDestroyed() && this.entries.get(entry.tabKey) === entry) {
      const currentLiveUrl = (wc.getURL?.() || '').trim();
      const hasConcurrentNavigation =
        guestNavigationStarted ||
        this.externallyNavigatedEntries.has(entry) ||
        Boolean(wc.isLoading?.()) ||
        (Boolean(currentLiveUrl) &&
          currentLiveUrl.toLowerCase() !== 'about:blank') ||
        (Boolean(entry.lastUrl) && entry.lastUrl !== lastUrl);
      if (isExternalAuth && !hasConcurrentNavigation) {
        void openExternal(rawTargetUrl);
      }
      if (hasConcurrentNavigation) {
        if (hasRevealableClipDoc(entry, currentLiveUrl) && !wc.isLoading?.()) {
          this.markClipEntryRevealReady(entry, 'load-settled');
        }
      } else {
        // A restored stack is the tab's real history, so it must skip the
        // blank bootstrap whose first did-navigate clears history.
        const restoreResult = isExternalAuth
          ? 'not-restored'
          : await restoreHistory(wc, filterRestorableHistory(saved?.history));
        // restore() is async: the tab may have closed, been replaced, or been
        // navigated elsewhere meanwhile, and none of those may be clobbered.
        const superseded =
          wc.isDestroyed() ||
          this.entries.get(entry.tabKey) !== entry ||
          this.externallyNavigatedEntries.has(entry);
        const lastUrlAllowed =
          !isExternalAuth &&
          validateWebviewNavigationUrl(lastUrl, 'http://127.0.0.1').allowed;
        if (!superseded && restoreResult !== 'restored') {
          if (lastUrlAllowed) {
            // On a cache miss this reloads the POST result's URL with GET on
            // top of the restored back stack, instead of leaving Chromium's
            // form-resubmission page.
            await wc.loadURL(lastUrl).catch(() => undefined);
          } else if (restoreResult === 'not-restored') {
            this.bootstrappedBlankEntries.add(entry);
            await wc.loadURL('about:blank').catch(() => undefined);
          }
        }
        if (
          !superseded &&
          (restoreResult === 'restored' || lastUrlAllowed) &&
          !wc.isDestroyed() &&
          this.entries.get(entry.tabKey) === entry &&
          !wc.isLoading?.()
        ) {
          this.markClipEntryRevealReady(entry, 'load-settled');
        }
      }
      if (isNetworkTrackableContents(wc)) {
        guestNetworkController.trackGuest(wc, {
          ownerId: hubSender.id,
          sender: hubSender,
        });
      }
    }

    this.evictHiddenIfNeeded();
    if (
      !wc.isDestroyed() &&
      this.entries.get(entry.tabKey) === entry &&
      getHubClipView(entry.parentWindow)
    ) {
      await this.notifyTabAcquired(entry);
    }
    return this.toSnapshot(entry);
  }

  show(
    tabKey: string,
    boundsDip: WcvBoundsInput,
    parentWindow?: BrowserWindow,
    optionsDip?: WcvBoundsOptions,
  ): WcvTabSnapshot | null {
    const entry = this.entries.get(tabKey);
    const targetWindow = entry?.parentWindow ?? parentWindow;
    const prevWindowHasClipArea =
      targetWindow !== undefined && this.windowHasClipArea(targetWindow);
    if (targetWindow) {
      this.activeRequestedTabByWindow.set(targetWindow, tabKey);
    }
    if (!entry || !getLiveGuestWebContents(entry)) {
      if (targetWindow) {
        this.detachVisibleSiblings(targetWindow);
        if (getHubClipView(targetWindow)) {
          this.syncWindowClipAndEntryBounds(targetWindow);
        }
      }
      return null;
    }
    entry.visible = true;
    entry.lastShownAt = this.now();
    this.syncAudioMuted(entry);

    const clipView = getHubClipView(entry.parentWindow);
    if (clipView) {
      const wasInClip =
        Array.isArray(clipView.children) &&
        clipView.children.includes(entry.view);
      if (!wasInClip) {
        entry.appliedBoundsDip = undefined;
        entry.view.setVisible?.(false);
        clipView.addChildView?.(entry.view, 0);
      }
      this.recordNormalizedBoundsDip(entry, boundsDip, optionsDip);
      // The tab shows through the Hub UI's hole, so `hubWcv` must be
      // see-through before the tab is placed; `reconcileWindow` makes it
      // opaque again once no tab on the window has a surface.
      if (this.hasClipSurface(entry)) {
        setHubSurfaceTransparent(entry.parentWindow, true);
      }
      this.detachVisibleSiblings(entry.parentWindow, entry);
      this.armClipRevealTimerIfNeeded(entry);
      this.syncWindowClipAndEntryBounds(
        entry.parentWindow,
        !prevWindowHasClipArea,
      );
      return this.toSnapshot(entry);
    }
    setHubSurfaceTransparent(entry.parentWindow, true);

    const contentView = contentViewOf(entry.parentWindow);
    const hubView = getHubView(entry.parentWindow);
    const children = contentView?.children;
    if (hubView && Array.isArray(children)) {
      const withoutEntry = children.filter((child) => child !== entry.view);
      const hubIdx = withoutEntry.indexOf(hubView);
      if (hubIdx >= 0) {
        contentView?.addChildView?.(entry.view, hubIdx);
      } else {
        contentView?.addChildView?.(entry.view);
        contentView?.addChildView?.(hubView);
      }
    } else {
      contentView?.addChildView?.(entry.view);
      if (hubView) {
        contentView?.addChildView?.(hubView);
      }
    }
    // Apply bounds after `addChildView` so `views::View::SetBoundsRect` updates
    // the attached native widget's screen origin (required for Blink `PagePopup`
    // widgets such as `<input type="date">`); calling `setBounds` while detached
    // caches `bounds_` at `(0, 0)` and causes subsequent same-rect calls to no-op.
    this.setBounds(tabKey, boundsDip);
    this.detachVisibleSiblings(entry.parentWindow, entry);
    return this.toSnapshot(entry);
  }

  getEvictedSenderId(tabKey: string): number | undefined {
    return this.evicted.get(tabKey)?.hubSenderId;
  }

  hasEvicted(tabKey: string, hubSenderId?: number): boolean {
    const saved = this.evicted.get(tabKey);
    if (!saved) {
      return false;
    }
    return hubSenderId === undefined || saved.hubSenderId === hubSenderId;
  }

  /**
   * Recreates an evicted tab as a parked hidden guest at its saved URL, so
   * main-process agent operations (CDP input, `capturePage`) can reach it
   * again. Concurrent callers share one in-flight rehydration and resolve once
   * the guest has loaded. Returns null when `tabKey` is neither evicted by
   * `hubSender` nor being rehydrated.
   */
  rehydrateEvicted(
    parentWindow: BrowserWindow,
    hubSender: WebContents,
    tabKey: string,
  ): Promise<WcvTabSnapshot | null> {
    const inFlight = this.rehydrating.get(tabKey);
    if (inFlight) {
      return inFlight;
    }
    const saved = this.evicted.get(tabKey);
    if (!saved || saved.hubSenderId !== hubSender.id) {
      return Promise.resolve(null);
    }
    const pending: Promise<WcvTabSnapshot | null> = this.acquire(
      parentWindow,
      hubSender,
      {
        tabKey,
        partition: saved.partition,
        initialUrl: saved.url,
        title: saved.title,
      },
    ).finally(() => {
      if (this.rehydrating.get(tabKey) === pending) {
        this.rehydrating.delete(tabKey);
      }
    });
    this.rehydrating.set(tabKey, pending);
    return pending;
  }

  /**
   * Runs `op` with `tabKey` exempt from hidden-tab eviction, so a concurrent
   * acquire cannot evict the tab mid-operation and rehydrating it for the
   * operation does not evict another hidden tab. Releasing the pin does not
   * evict; the next budget check (acquire, hide, or tab state change) does.
   */
  async withOperationPin<T>(
    tabKey: string,
    op: () => Promise<T> | T,
  ): Promise<T> {
    this.operationPins.set(tabKey, (this.operationPins.get(tabKey) ?? 0) + 1);
    try {
      return await op();
    } finally {
      const remaining = (this.operationPins.get(tabKey) ?? 1) - 1;
      if (remaining > 0) {
        this.operationPins.set(tabKey, remaining);
      } else {
        this.operationPins.delete(tabKey);
      }
    }
  }

  /**
   * Cancels any active or in-flight tab show request for `parentWindow` and
   * parks currently visible tabs on that window below the curtain.
   */
  cancelWindowShowRequests(parentWindow: BrowserWindow): void {
    this.windowResetEpoch.set(
      parentWindow,
      (this.windowResetEpoch.get(parentWindow) ?? 0) + 1,
    );
    this.activeRequestedTabByWindow.delete(parentWindow);
    const visibleKeys: string[] = [];
    for (const entry of this.entries.values()) {
      if (entry.parentWindow === parentWindow && entry.visible) {
        visibleKeys.push(entry.tabKey);
      }
    }
    for (const tabKey of visibleKeys) {
      this.hide(tabKey);
    }
    if (visibleKeys.length === 0 && getHubClipView(parentWindow)) {
      this.syncWindowClipAndEntryBounds(parentWindow);
    }
  }

  async rehydrateEvictedAndShow(
    parentWindow: BrowserWindow,
    hubSender: WebContents,
    tabKey: string,
    boundsDip: WcvBoundsInput,
    optionsDip?: WcvBoundsOptions,
  ): Promise<WcvTabSnapshot | null> {
    if (!this.hasEvicted(tabKey, hubSender.id)) {
      return null;
    }
    const startEpoch = this.windowResetEpoch.get(parentWindow) ?? 0;
    this.activeRequestedTabByWindow.set(parentWindow, tabKey);
    this.detachVisibleSiblings(parentWindow);
    if (getHubClipView(parentWindow)) {
      this.syncWindowClipAndEntryBounds(parentWindow);
    }
    const rehydrated = await this.rehydrateEvicted(
      parentWindow,
      hubSender,
      tabKey,
    );
    const current = rehydrated ? this.entries.get(tabKey) : undefined;
    if (
      !rehydrated ||
      !current ||
      current.webContentsId !== rehydrated.webContentsId
    ) {
      return null;
    }
    if (parentWindow.isDestroyed?.() || hubSender.isDestroyed?.()) {
      this.dispose(tabKey);
      return null;
    }
    const epochChanged =
      (this.windowResetEpoch.get(parentWindow) ?? 0) !== startEpoch;
    const activeTab = this.activeRequestedTabByWindow.get(parentWindow);
    if (epochChanged || activeTab !== tabKey) {
      if (activeTab !== tabKey) {
        this.hide(tabKey);
      } else if (getHubClipView(parentWindow)) {
        this.syncWindowClipAndEntryBounds(parentWindow);
      }
      return null;
    }
    return optionsDip !== undefined
      ? this.show(tabKey, boundsDip, parentWindow, optionsDip)
      : this.show(tabKey, boundsDip, parentWindow);
  }

  hide(tabKey: string): void {
    this.mutate(tabKey, (entry) => {
      if (this.activeRequestedTabByWindow.get(entry.parentWindow) === tabKey) {
        this.activeRequestedTabByWindow.delete(entry.parentWindow);
      }
      this.detachView(entry);
    });
  }

  /** Whether the tab visible in `win` currently has a non-zero clip area. */
  private windowHasClipArea(win: BrowserWindow): boolean {
    const b = this.getVisibleEntryForWindow(win)?.boundsDip;
    return Boolean(b && b.width > 0 && b.height > 0);
  }

  private recordNormalizedBoundsDip(
    entry: WcvEntry,
    bounds: WcvBoundsInput,
    optionsDip?: WcvBoundsOptions,
  ): Rectangle {
    const collapsed =
      !(typeof bounds.width === 'number' && Math.round(bounds.width) > 0) ||
      !(typeof bounds.height === 'number' && Math.round(bounds.height) > 0);
    const popupWc =
      collapsed && !entry.htmlFullscreen
        ? getLiveGuestWebContents(entry)
        : undefined;
    if (popupWc) {
      dismissNativeGuestPopups(popupWc, {
        onlyPopupControls: false,
        shouldStillDismiss: () => {
          const cur = entry.boundsDip;
          return !entry.visible || !cur || cur.width <= 0 || cur.height <= 0;
        },
      });
    }
    const round = (value: number | undefined): number =>
      typeof value === 'number' && Number.isFinite(value)
        ? Math.round(value)
        : 0;
    const nextBounds: Rectangle = {
      x: round(bounds.x),
      y: round(bounds.y),
      width: Math.max(0, round(bounds.width)),
      height: Math.max(0, round(bounds.height)),
    };
    entry.boundsDip = nextBounds;
    const win = entry.parentWindow;
    if (!getHubClipView(win)) {
      if (nextBounds.width > 0 && nextBounds.height > 0) {
        entry.lastNonZeroSize = {
          width: nextBounds.width,
          height: nextBounds.height,
        };
      }
      return nextBounds;
    }
    const transitioning = Boolean(optionsDip?.isTransitioning);
    entry.isSlotTransitioning = transitioning;
    if (transitioning) {
      this.armSlotTransitionTimer(entry);
    } else {
      this.clearSlotTransitionTimer(entry);
    }
    const cw = round(optionsDip?.contentWidth);
    const ch = round(optionsDip?.contentHeight);
    let size: WcvSize = {
      width: cw > 0 ? cw : nextBounds.width,
      height: ch > 0 ? ch : nextBounds.height,
    };
    // Outside a slide, a stale content hint must not leave the page wider
    // than its pane. A zero-area clip keeps the size to reopen at.
    if (!transitioning && nextBounds.width > 0 && nextBounds.height > 0) {
      size = clampContentToClip(size, nextBounds);
    }
    const { width, height } = size;
    if (width > 0 && height > 0) {
      entry.contentSizeDip = { width, height };
      // Record the content size rather than the clip, so a closing sliver
      // never becomes the default size for newly acquired tabs.
      if (
        entry.visible ||
        !this.getVisibleEntryForWindow(win) ||
        !this.windowSlotBounds.has(win)
      ) {
        this.windowSlotBounds.set(win, {
          x: nextBounds.x,
          y: nextBounds.y,
          width,
          height,
        });
      }
    }
    return nextBounds;
  }

  setBounds(
    tabKey: string,
    bounds: WcvBoundsInput,
    optionsDip?: WcvBoundsOptions,
  ): void {
    const entry = this.entries.get(tabKey);
    if (!entry) {
      return;
    }
    const win = entry.parentWindow;
    const hasClip = Boolean(getHubClipView(win));
    const prevRevealed = hasClip && this.isClipEntryRevealed(entry);
    const prevSurface = hasClip && this.hasClipSurface(entry);
    const prevWindowHasClipArea = hasClip && this.windowHasClipArea(win);
    const nextBounds = this.recordNormalizedBoundsDip(
      entry,
      bounds,
      optionsDip,
    );
    if (hasClip) {
      const hasArea = nextBounds.width > 0 && nextBounds.height > 0;
      if (entry.visible || (hasArea && !this.getVisibleEntryForWindow(win))) {
        if (entry.visible && hasArea) {
          this.armClipRevealTimerIfNeeded(entry);
        }
        this.syncWindowClipAndEntryBounds(win, !prevWindowHasClipArea);
        // A zero-size settle leaves the tab unrevealed on both sides, so also
        // reconcile when its surface (and so `hubWcv` transparency) changes.
        if (
          this.isClipEntryRevealed(entry) !== prevRevealed ||
          this.hasClipSurface(entry) !== prevSurface
        ) {
          this.notifyClipVisibilityChanged(win, 'bounds-changed');
        }
      }
      return;
    }
    if (entry.visible && getLiveGuestWebContents(entry)) {
      if (entry.htmlFullscreen) {
        entry.appliedBoundsDip = undefined;
        entry.view.setBounds(this.resolveFullscreenBounds(entry));
      } else if (!sameRect(entry.appliedBoundsDip, nextBounds)) {
        entry.appliedBoundsDip = { ...nextBounds };
        entry.view.setBounds(nextBounds);
      }
    }
  }

  private emitGuestStateEvent(
    entry: WcvEntry,
    type: WcvGuestEventType,
  ): void {
    if (!entry.hubSender.isDestroyed()) {
      entry.hubSender.send(WCV_GUEST_EVENT_CHANNEL, {
        type,
        ...this.toSnapshot(entry),
      });
    }
  }

  setPinned(tabKey: string, pinned: boolean): void {
    this.mutate(tabKey, (entry) => {
      entry.pinned = pinned;
      if (pinned) {
        entry.everAgentOwned = true;
      }
    });
  }

  /** Returns whether `tabKey` was ever created or controlled by an agent before disposal. */
  isTabEverAgentOwned(tabKey: string): boolean {
    return Boolean(
      this.entries.get(tabKey)?.everAgentOwned ||
        this.evicted.get(tabKey)?.everAgentOwned,
    );
  }

  /**
   * Marks whether `tabKey` is actively streamed remotely so hidden compositor
   * capture and eviction exemption stay active until released, disposed, or crashed.
   */
  setRemoteStreamActive(tabKey: string, active: boolean): void {
    const next = Boolean(active);
    const entry = this.entries.get(tabKey);
    if (!entry) {
      return;
    }
    if (next && (entry.crashed || !getLiveGuestWebContents(entry))) {
      return;
    }
    if (Boolean(entry.remoteStreamActive) === next) {
      if (!next && entry.remoteControlActive) {
        entry.remoteControlActive = false;
        this.emitGuestStateEvent(entry, 'remote-state-changed');
      }
      return;
    }
    entry.remoteStreamActive = next;
    if (!next) {
      entry.remoteControlActive = false;
    }
    const win = entry.parentWindow;
    const reason: WcvClipVisibilityReason = next
      ? 'remote-stream-started'
      : 'remote-stream-stopped';
    if (getHubClipView(win)) {
      if (!win.isDestroyed?.()) {
        this.syncWindowClipAndEntryBounds(win);
        this.notifyClipVisibilityChanged(win, reason);
      }
    } else {
      if (!entry.visible && getLiveGuestWebContents(entry)) {
        if (next) {
          entry.view.setVisible?.(true);
        }
        this.parkHiddenView(entry);
      }
      if (!win.isDestroyed?.()) {
        this.notifyClipVisibilityChanged(win, reason);
      }
    }
    this.emitGuestStateEvent(entry, 'remote-state-changed');
    if (!next) {
      this.evictHiddenIfNeeded();
    }
  }

  /** Returns whether `tabKey` is live and actively marked for remote streaming. */
  isRemoteStreamActive(tabKey: string): boolean {
    const entry = this.entries.get(tabKey);
    return Boolean(
      entry &&
        entry.remoteStreamActive &&
        !entry.crashed &&
        Boolean(getLiveGuestWebContents(entry)),
    );
  }

  /** Marks whether a remote viewer holds an active control grant on `tabKey`. */
  setRemoteControlActive(tabKey: string, active: boolean): void {
    const next = Boolean(active);
    const entry = this.entries.get(tabKey);
    if (!entry) {
      return;
    }
    if (
      next &&
      (entry.crashed ||
        entry.isAgentStepActive ||
        !getLiveGuestWebContents(entry))
    ) {
      return;
    }
    if (Boolean(entry.remoteControlActive) === next) {
      return;
    }
    entry.remoteControlActive = next;
    this.emitGuestStateEvent(entry, 'remote-state-changed');
    if (!next) {
      this.evictHiddenIfNeeded();
    }
  }

  /** Returns whether `tabKey` is live and currently under an active remote control grant. */
  isRemoteControlActive(tabKey: string): boolean {
    const entry = this.entries.get(tabKey);
    return Boolean(
      entry &&
        entry.remoteControlActive &&
        !entry.crashed &&
        !entry.isAgentStepActive &&
        Boolean(getLiveGuestWebContents(entry)),
    );
  }

  /** Registers a listener invoked whenever local activity or an agent step revokes remote control on `tabKey`. */
  onRemoteControlRevoked(
    listener: (tabKey: string, reason: string) => void,
  ): () => void {
    this.remoteControlRevokedListeners.add(listener);
    return () => {
      this.remoteControlRevokedListeners.delete(listener);
    };
  }

  /** Revokes any active remote control grant on `tabKey` and notifies registered host listeners. */
  requestRemoteControlRevocation(
    tabKey: string,
    reason = 'local-user-interaction',
  ): void {
    this.setRemoteControlActive(tabKey, false);
    for (const listener of [...this.remoteControlRevokedListeners]) {
      try {
        listener(tabKey, reason);
      } catch {
        // Isolate listener errors from local input and agent step transitions.
      }
    }
  }

  /** Registers a listener invoked when the local Hub requests disconnecting remote viewer streams on `tabKey`. */
  onRemoteStreamDisconnectRequested(
    listener: (tabKey: string) => void,
  ): () => void {
    this.remoteStreamDisconnectListeners.add(listener);
    return () => {
      this.remoteStreamDisconnectListeners.delete(listener);
    };
  }

  /** Revokes remote control and requests disconnecting all remote viewer streams on `tabKey`. */
  requestRemoteStreamDisconnect(tabKey: string): void {
    this.requestRemoteControlRevocation(tabKey, 'local-disconnect');
    for (const listener of [...this.remoteStreamDisconnectListeners]) {
      try {
        listener(tabKey);
      } catch {
        // Isolate listener errors from local UI handlers.
      }
    }
  }

  setAgentStepActive(tabKey: string, active: boolean): void {
    const wasActive = Boolean(this.entries.get(tabKey)?.isAgentStepActive);
    if (active) {
      const entry = this.entries.get(tabKey);
      if (entry) {
        guestPromptController.cancelForGuest(entry.webContentsId);
      }
    }
    this.mutate(tabKey, (entry) => {
      entry.isAgentStepActive = active;
      if (active) {
        entry.everAgentOwned = true;
        notifyGuestAgentControlArmed(entry.webContentsId);
      }
      this.syncAudioMuted(entry, true);
      if (active && entry.htmlFullscreen) {
        this.clearHtmlFullscreen(entry, true);
      } else if (
        wasActive &&
        !active &&
        getHubClipView(entry.parentWindow) &&
        !entry.parentWindow.isDestroyed?.() &&
        this.getVisibleEntryForWindow(entry.parentWindow) === entry
      ) {
        this.syncWindowClipAndEntryBounds(entry.parentWindow);
      }
    });
    if (active) {
      this.requestRemoteControlRevocation(tabKey, 'agent-step-started');
    }
  }

  /** Exits HTML fullscreen for `tabKey` and restores its split-pane bounds. */
  exitHtmlFullscreen(tabKey: string): void {
    const entry = this.entries.get(tabKey);
    if (entry?.htmlFullscreen) {
      this.clearHtmlFullscreen(entry, true);
    }
  }

  /**
   * Resolves the owning Hub renderer and visibility state for `webContentsId`
   * when it belongs to a live registered `WebContentsView` tab.
   */
  resolvePromptHostContext(webContentsId: number): PromptHostContext | null {
    const entry = this.byWebContentsId.get(webContentsId);
    if (!entry || !getLiveGuestWebContents(entry)) {
      return null;
    }
    return {
      hostSender: entry.hubSender,
      tabKey: entry.tabKey,
      visible: Boolean(entry.visible),
    };
  }

  /**
   * Whether the WCV guest belongs to an agent: it runs an agent step now or
   * the agent pinned it (pinned tabs stay agent-owned between steps).
   */
  isGuestAgentOwned(webContentsId: number): boolean {
    const entry = this.byWebContentsId.get(webContentsId);
    return Boolean(
      entry &&
        (entry.isAgentStepActive || entry.pinned) &&
        Boolean(getLiveGuestWebContents(entry)),
    );
  }

  /**
   * Returns `true` when `webContentsId` belongs to a live registered
   * `WebContentsView` tab currently undergoing an agent step.
   */
  isGuestAgentActive(webContentsId: number): boolean {
    const entry = this.byWebContentsId.get(webContentsId);
    return Boolean(
      entry &&
        entry.isAgentStepActive &&
        Boolean(getLiveGuestWebContents(entry)),
    );
  }

  private isTabEffectivelyMuted(tabKey: string, entry: WcvEntry): boolean {
    const userOverride = this.userMuteOverrides.get(tabKey);
    if (userOverride !== undefined) {
      return userOverride;
    }
    return Boolean(entry.defaultMuted || entry.isAgentStepActive);
  }

  private resolveAudioMuted(tabKey: string, entry: WcvEntry): boolean {
    if (!entry.visible) {
      return true;
    }
    return this.isTabEffectivelyMuted(tabKey, entry);
  }

  private isTabEffectivelyAudible(entry: WcvEntry): boolean {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wc = getLiveGuestWebContents(entry) as any;
    return Boolean(
      wc && entry.visible && (entry.audible ?? wc.isCurrentlyAudible?.()),
    );
  }

  private syncAudioMuted(entry: WcvEntry, emitEvent = false): void {
    const prevEffectiveMuted = entry.lastEmittedAudioMuted;
    const prevEffectiveAudible = Boolean(entry.lastEmittedAudible);
    const nextEffectiveMuted = this.isTabEffectivelyMuted(entry.tabKey, entry);
    const wc = getLiveGuestWebContents(entry);
    if (wc) {
      wc.setAudioMuted?.(this.resolveAudioMuted(entry.tabKey, entry));
    }
    const nextEffectiveAudible = this.isTabEffectivelyAudible(entry);
    entry.lastEmittedAudioMuted = nextEffectiveMuted;
    entry.lastEmittedAudible = nextEffectiveAudible;
    if (
      emitEvent &&
      (prevEffectiveMuted !== nextEffectiveMuted ||
        prevEffectiveAudible !== nextEffectiveAudible)
    ) {
      this.emitGuestStateEvent(entry, 'audio-state-changed');
    }
  }

  setUserMuted(tabKey: string, muted: boolean): void {
    this.userMuteOverrides.set(tabKey, muted);
    const entry = this.entries.get(tabKey);
    if (entry) {
      this.syncAudioMuted(entry, true);
    }
  }

  isUserMuted(tabKey: string): boolean {
    return this.userMuteOverrides.get(tabKey) === true;
  }

  openExternalUrl(url: string): Promise<void> | void {
    const fn =
      this.options.openExternal ??
      ((targetUrl: string) => shell.openExternal(targetUrl));
    return fn(url);
  }

  /**
   * Whether `tabKey` has run a find session since its last stop, navigation, or
   * crash, so its page may still show find highlights.
   */
  hasActiveFind(tabKey: string): boolean {
    const entry = this.entries.get(tabKey);
    return Boolean(entry && this.findTokensByEntry.has(entry));
  }

  private clearFindTokens(entry: WcvEntry): void {
    this.findTokensByEntry.delete(entry);
    this.inFlightFindTokenByEntry.delete(entry);
  }

  /**
   * Starts or steps a guest find-in-page session for `tabKey` and records its
   * caller `token` against Electron's returned request ID. No-ops while the
   * guest is under agent control.
   */
  find(
    tabKey: string,
    text: string,
    options: WcvFindOptions,
    token: number,
  ): void {
    const entry = this.entries.get(tabKey);
    const wc = entry ? getLiveGuestWebContents(entry) : undefined;
    if (
      !entry ||
      !wc ||
      entry.crashed ||
      entry.isAgentStepActive ||
      isGuestAgentControlled(entry.webContentsId)
    ) {
      return;
    }
    if (typeof wc.findInPage !== 'function') {
      return;
    }
    let tokens = this.findTokensByEntry.get(entry);
    if (!tokens) {
      tokens = new Map();
      this.findTokensByEntry.set(entry, tokens);
    }
    this.inFlightFindTokenByEntry.set(entry, token);
    let chromeRequestId: number | undefined;
    let stillActive = false;
    try {
      chromeRequestId = wc.findInPage(text, {
        forward: options.forward,
        findNext: options.findNext,
        matchCase: options.matchCase,
      });
      stillActive = this.inFlightFindTokenByEntry.get(entry) === token;
    } finally {
      this.inFlightFindTokenByEntry.delete(entry);
    }
    if (
      stillActive &&
      typeof chromeRequestId === 'number' &&
      Number.isFinite(chromeRequestId)
    ) {
      if (
        !tokens.has(chromeRequestId) &&
        tokens.size >= MAX_TRACKED_FIND_TOKENS_PER_TAB
      ) {
        const oldestKey = tokens.keys().next().value;
        if (oldestKey !== undefined) {
          tokens.delete(oldestKey);
        }
      }
      tokens.set(chromeRequestId, token);
    }
  }

  /**
   * Stops any active guest find-in-page session on `tabKey` and clears pending
   * request-ID mappings, regardless of whether an agent step is active.
   */
  stopFind(tabKey: string, action: WcvStopFindAction): void {
    const entry = this.entries.get(tabKey);
    if (!entry) {
      return;
    }
    this.clearFindTokens(entry);
    const wc = getLiveGuestWebContents(entry);
    if (!entry.crashed && wc) {
      wc.stopFindInPage?.(action);
    }
  }

  /**
   * Records an explicit caller-initiated navigation for `tabKey` so an
   * in-flight `acquire()` awaiting `configureProxy` will not overwrite it with
   * an `about:blank` bootstrap or stale `initialUrl`.
   */
  noteExternalNavigation(tabKey: string, url: string): void {
    const entry = this.entries.get(tabKey);
    if (!entry) {
      return;
    }
    this.clearFindTokens(entry);
    this.externallyNavigatedEntries.add(entry);
    if (url && url !== 'about:blank') {
      entry.lastUrl = url;
      if (
        getHubClipView(entry.parentWindow) &&
        !this.isClipEntryRevealed(entry)
      ) {
        entry.clipRevealReady = false;
        this.armClipRevealTimerIfNeeded(entry, true);
      }
    }
  }

  noteExternalNavigationSettled(tabKey: string, succeeded: boolean): void {
    const entry = this.entries.get(tabKey);
    const wc = entry ? getLiveGuestWebContents(entry) : undefined;
    if (!entry || !wc) {
      return;
    }
    if (wc.isLoading?.()) {
      return;
    }
    const liveUrl = (wc.getURL?.() || '').trim();
    if (succeeded || hasRevealableClipDoc(entry, liveUrl)) {
      this.markClipEntryRevealReady(entry, 'load-settled');
    }
  }

  dispose(tabKey: string, clearEvicted = true): void {
    const existingEntry = this.entries.get(tabKey);
    this.rehydrating.delete(tabKey);
    if (clearEvicted) {
      const ownerWindow =
        existingEntry?.parentWindow ?? this.evicted.get(tabKey)?.parentWindow;
      if (
        ownerWindow &&
        this.activeRequestedTabByWindow.get(ownerWindow) === tabKey
      ) {
        this.activeRequestedTabByWindow.delete(ownerWindow);
      }
      this.evicted.delete(tabKey);
      this.userMuteOverrides.delete(tabKey);
    }
    const entry = existingEntry;
    if (!entry) {
      return;
    }
    this.clearFindTokens(entry);
    this.clearClipRevealTimer(entry);
    this.clearSlotTransitionTimer(entry);
    const ownerWindow = entry.parentWindow;
    const clipView = getHubClipView(ownerWindow);
    const wasVisible = Boolean(entry.visible);
    const wasRemoteStreamActive = Boolean(entry.remoteStreamActive);
    entry.remoteStreamActive = false;
    entry.remoteControlActive = false;
    if (clipView) {
      entry.visible = false;
    }
    if (entry.htmlFullscreen) {
      this.clearHtmlFullscreen(entry, false);
    }
    entry.visible = false;
    guestPromptController.cancelForGuest(entry.webContentsId);
    const guestWc = entry.view.webContents;
    dismissNativeGuestPopups(guestWc, {
      onlyPopupControls: false,
    });
    (this.options.dialogController ?? guestDialogController).disposeGuest(
      guestWc,
    );
    clipView?.removeChildView?.(entry.view);
    contentViewOf(ownerWindow)?.removeChildView?.(entry.view);
    this.entries.delete(tabKey);
    this.byWebContentsId.delete(entry.webContentsId);
    this.detachGuestListeners(entry);
    guestWebMcpController.noteGuestDisposed(entry.webContentsId);
    const liveWc = getLiveGuestWebContents(entry);
    if (liveWc) {
      liveWc.close?.();
    }
    deviceChooserController.cancelForGuest(entry.webContentsId);
    if (clipView) {
      this.syncWindowClipAndEntryBounds(ownerWindow);
      if ((wasVisible || wasRemoteStreamActive) && !ownerWindow.isDestroyed?.()) {
        this.notifyClipVisibilityChanged(ownerWindow, 'disposed');
      }
    }
  }

  disposeForWindow(win: BrowserWindow): void {
    this.windowResetEpoch.set(win, (this.windowResetEpoch.get(win) ?? 0) + 1);
    this.activeRequestedTabByWindow.delete(win);
    this.windowSlotBounds.delete(win);
    for (const [tabKey, entry] of this.entries.entries()) {
      if (entry.parentWindow === win) {
        this.dispose(tabKey);
      }
    }
    for (const [tabKey, saved] of this.evicted.entries()) {
      if (saved.parentWindow === win) {
        this.evicted.delete(tabKey);
        this.userMuteOverrides.delete(tabKey);
      }
    }
  }

  getEntry(tabKey: string): WcvEntry | undefined {
    return this.entries.get(tabKey);
  }

  /** Returns the registered tab whose guest is `webContentsId`, if any. */
  getEntryByWebContentsId(webContentsId: number): WcvEntry | undefined {
    return this.byWebContentsId.get(webContentsId);
  }

  getEntriesForWindow(win: BrowserWindow): WcvEntry[] {
    const result: WcvEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.parentWindow === win) {
        result.push(entry);
      }
    }
    return result;
  }

  computeGuestMemoryBytes(
    guests: readonly WcvGuestPidInfo[],
    metrics?: readonly WcvProcessMetricLike[],
  ): Map<number, number> {
    let resolved = metrics;
    if (resolved === undefined) {
      try {
        resolved = (
          this.options.getAppMetrics ?? (() => app.getAppMetrics?.() ?? [])
        )();
      } catch {
        resolved = [];
      }
    }
    return computeGuestMemoryBytesByWebContentsId(guests, resolved);
  }

  isRegisteredWcv(webContentsId: number): boolean {
    const entry = this.byWebContentsId.get(webContentsId);
    return Boolean(entry && getLiveGuestWebContents(entry));
  }

  resolveDeviceChooserHost(
    webContentsId: number,
  ): DeviceChooserHostContext | null {
    const entry = this.byWebContentsId.get(webContentsId);
    return entry && getLiveGuestWebContents(entry)
      ? {
          hostSender: entry.hubSender,
          tabKey: entry.tabKey,
          visible: Boolean(entry.visible),
          isAgentStepActive: Boolean(entry.isAgentStepActive),
        }
      : null;
  }

  isOwnedBySender(
    webContentsId: number,
    senderId: number | undefined,
  ): boolean {
    const entry = this.byWebContentsId.get(webContentsId);
    return Boolean(
      senderId !== undefined &&
        entry &&
        Boolean(getLiveGuestWebContents(entry)) &&
        entry.hubSender.id === senderId,
    );
  }

  private mutate(tabKey: string, fn: (entry: WcvEntry) => void): void {
    const entry = this.entries.get(tabKey);
    if (entry) {
      fn(entry);
      if (entry.isAgentStepActive) {
        deviceChooserController.cancelForGuest(entry.webContentsId);
      }
      this.evictHiddenIfNeeded();
    }
  }

  private resolveFullscreenBounds(entry: WcvEntry): Rectangle {
    const win = entry.parentWindow;
    const contentSize = win?.getContentSize?.();
    const winBounds = !contentSize ? win?.getBounds?.() : undefined;
    const width = Math.max(
      1,
      Math.round(
        contentSize?.[0] ??
          winBounds?.width ??
          entry.lastNonZeroSize?.width ??
          DEFAULT_HIDDEN_WCV_BOUNDS.width,
      ),
    );
    const height = Math.max(
      1,
      Math.round(
        contentSize?.[1] ??
          winBounds?.height ??
          entry.lastNonZeroSize?.height ??
          DEFAULT_HIDDEN_WCV_BOUNDS.height,
      ),
    );
    return { x: 0, y: 0, width, height };
  }

  private requestGuestExitDomFullscreen(wc: WebContents | undefined): void {
    if (
      !wc ||
      wc.isDestroyed?.() ||
      typeof wc.executeJavaScriptInIsolatedWorld !== 'function'
    ) {
      return;
    }
    void executeJavaScriptInIsolatedWorldWhenReady(
      wc,
      POPUP_GUARD_ISOLATED_WORLD_ID,
      [
        {
          code: 'if (document.fullscreenElement) { void document.exitFullscreen().catch(() => {}); }',
        },
      ],
    ).catch(() => undefined);
  }

  private ensureWindowMonitored(parentWindow: BrowserWindow): void {
    if (this.monitoredWindows.has(parentWindow)) {
      return;
    }
    this.monitoredWindows.add(parentWindow);
    const onResize = (): void => {
      if (parentWindow.isDestroyed?.()) {
        return;
      }
      for (const e of this.entries.values()) {
        if (
          e.parentWindow === parentWindow &&
          Boolean(getLiveGuestWebContents(e)) &&
          e.visible &&
          e.htmlFullscreen
        ) {
          if (getHubClipView(parentWindow)) {
            e.appliedBoundsDip = undefined;
            this.syncWindowClipAndEntryBounds(parentWindow);
          } else {
            e.view.setBounds?.(this.resolveFullscreenBounds(e));
          }
        }
      }
    };
    const onLeave = (): void => {
      if (!parentWindow.isDestroyed?.()) {
        for (const e of this.entries.values()) {
          if (e.parentWindow === parentWindow && e.htmlFullscreen) {
            this.clearHtmlFullscreen(e, true);
          }
        }
      }
    };
    parentWindow.on?.('resize', onResize);
    parentWindow.on?.('enter-full-screen', onResize);
    parentWindow.on?.('enter-html-full-screen', onResize);
    parentWindow.on?.('leave-full-screen', onLeave);
    parentWindow.on?.('leave-html-full-screen', onLeave);
    parentWindow.once?.('closed', () => {
      parentWindow.off?.('resize', onResize);
      parentWindow.off?.('enter-full-screen', onResize);
      parentWindow.off?.('enter-html-full-screen', onResize);
      parentWindow.off?.('leave-full-screen', onLeave);
      parentWindow.off?.('leave-html-full-screen', onLeave);
      this.disposeForWindow(parentWindow);
    });
  }

  private clearHtmlFullscreen(entry: WcvEntry, exitGuestDom: boolean): void {
    const wasFullscreen = Boolean(entry.htmlFullscreen);
    entry.htmlFullscreen = false;
    if (exitGuestDom) {
      this.requestGuestExitDomFullscreen(getLiveGuestWebContents(entry));
    }
    if (!wasFullscreen) {
      return;
    }
    const clipView = getHubClipView(entry.parentWindow);
    if (clipView) {
      if (getLiveGuestWebContents(entry)) {
        entry.appliedBoundsDip = undefined;
        if (
          exitGuestDom &&
          !entry.visible &&
          Array.isArray(clipView.children) &&
          clipView.children.includes(entry.view)
        ) {
          this.applyClipInnerBounds(
            entry,
            this.resolveInnerSlotSize(
              entry.parentWindow,
              entry.contentSizeDip
                ? { x: 0, y: 0, ...entry.contentSizeDip }
                : entry.boundsDip,
            ),
          );
        }
        this.syncWindowClipAndEntryBounds(entry.parentWindow);
      }
    } else if (
      entry.visible &&
      entry.boundsDip &&
      Boolean(getLiveGuestWebContents(entry))
    ) {
      entry.appliedBoundsDip = { ...entry.boundsDip };
      entry.view.setBounds(entry.boundsDip);
    }
    this.notifyHtmlFullscreenChanged(entry, false);
  }

  private notifyHtmlFullscreenChanged(entry: WcvEntry, active: boolean): void {
    for (const listener of [...this.htmlFullscreenListeners]) {
      try {
        listener(entry, active);
      } catch {
        // Isolate listener errors from guest lifecycle paths.
      }
    }
  }

  private resolveHiddenBounds(entry: WcvEntry): Rectangle {
    const win = entry.parentWindow;
    const contentSize = win?.getContentSize?.();
    const winBounds = !contentSize ? win?.getBounds?.() : undefined;
    const maxW =
      contentSize?.[0] ?? winBounds?.width ?? DEFAULT_HIDDEN_WCV_BOUNDS.width;
    const maxH =
      contentSize?.[1] ?? winBounds?.height ?? DEFAULT_HIDDEN_WCV_BOUNDS.height;
    const desiredW =
      entry.lastNonZeroSize?.width ?? DEFAULT_HIDDEN_WCV_BOUNDS.width;
    const desiredH =
      entry.lastNonZeroSize?.height ?? DEFAULT_HIDDEN_WCV_BOUNDS.height;
    const width = Math.max(1, Math.min(desiredW, maxW > 0 ? maxW : desiredW));
    const height = Math.max(1, Math.min(desiredH, maxH > 0 ? maxH : desiredH));
    const bounds = entry.boundsDip;
    const rawX = bounds && bounds.width > 0 ? bounds.x : 0;
    const rawY = bounds && bounds.height > 0 ? bounds.y : 0;
    const x =
      maxW > 0
        ? Math.max(0, Math.min(rawX, Math.max(0, maxW - width)))
        : Math.max(0, rawX);
    const y =
      maxH > 0
        ? Math.max(0, Math.min(rawY, Math.max(0, maxH - height)))
        : Math.max(0, rawY);
    return { x, y, width, height };
  }

  /**
   * Moves hidden tab `tabKey` directly below the curtain so no other hidden
   * tab occludes it, keeping its compositor surface capturable.
   */
  prepareHiddenCapture(tabKey: string): void {
    const entry = this.entries.get(tabKey);
    if (entry && !entry.visible && getLiveGuestWebContents(entry)) {
      this.parkHiddenView(entry);
    }
  }

  private parkHiddenView(entry: WcvEntry): void {
    entry.visible = false;
    entry.isSlotTransitioning = false;
    this.clearSlotTransitionTimer(entry);
    const win = entry.parentWindow;
    const clipView = getHubClipView(win);
    if (clipView) {
      this.clearClipRevealTimer(entry);
      deviceChooserController.cancelForGuest(entry.webContentsId);
      if (!getLiveGuestWebContents(entry)) {
        clipView.removeChildView?.(entry.view);
        contentViewOf(win)?.removeChildView?.(entry.view);
      } else {
        if (!this.isStreamKeepaliveEntry(entry)) {
          entry.view.setVisible?.(false);
        }
        if (
          !Array.isArray(clipView.children) ||
          !clipView.children.includes(entry.view)
        ) {
          entry.appliedBoundsDip = undefined;
          clipView.addChildView?.(entry.view, 0);
          this.applyClipInnerBounds(entry, this.resolveInnerSlotSize(win));
        }
      }
      this.syncWindowClipAndEntryBounds(win);
      return;
    }
    entry.appliedBoundsDip = undefined;
    const contentView = contentViewOf(entry.parentWindow);
    deviceChooserController.cancelForGuest(entry.webContentsId);
    if (!getLiveGuestWebContents(entry)) {
      contentView?.removeChildView?.(entry.view);
      return;
    }
    const curtainView = getHubCurtainView(entry.parentWindow);
    if (!curtainView) {
      contentView?.removeChildView?.(entry.view);
      return;
    }
    // Insert directly below the curtain (above older hidden tabs) — or below
    // any hidden streamed tabs when non-streamed — so stacked hidden tabs never
    // occlude an active remote stream or the most recently parked tab, and set
    // bounds after `addChildView` so the attached view updates its native origin.
    const children = contentView?.children ?? [];
    const withoutEntry = children.filter((child) => child !== entry.view);
    const curtainIdx = withoutEntry.indexOf(curtainView);
    let insertIdx = Math.max(0, curtainIdx);
    if (!this.isStreamKeepaliveEntry(entry) && curtainIdx > 0) {
      const streamedViews = new Set<View>();
      for (const e of this.getEntriesForWindow(win)) {
        if (e !== entry && !e.visible && this.isStreamKeepaliveEntry(e)) {
          streamedViews.add(e.view);
        }
      }
      if (streamedViews.size > 0) {
        for (let i = 0; i < curtainIdx; i += 1) {
          if (streamedViews.has(withoutEntry[i])) {
            insertIdx = i;
            break;
          }
        }
      }
    }
    contentView?.addChildView?.(entry.view, insertIdx);
    entry.view.setBounds?.(this.resolveHiddenBounds(entry));
  }

  private detachVisibleSiblings(
    parentWindow: BrowserWindow,
    exceptEntry?: WcvEntry,
  ): void {
    for (const sibling of this.entries.values()) {
      if (
        sibling !== exceptEntry &&
        sibling.parentWindow === parentWindow &&
        sibling.visible
      ) {
        this.detachView(sibling);
      }
    }
  }

  private detachView(entry: WcvEntry): void {
    const wasEffectiveAudible =
      entry.lastEmittedAudible ?? this.isTabEffectivelyAudible(entry);
    if (getHubClipView(entry.parentWindow)) {
      entry.visible = false;
    }
    guestPromptController.cancelForGuest(entry.webContentsId);
    if (entry.htmlFullscreen) {
      this.clearHtmlFullscreen(entry, true);
    }
    const wc = getLiveGuestWebContents(entry);
    if (wc) {
      dismissNativeGuestPopups(wc, {
        onlyPopupControls: false,
        shouldStillDismiss: () => !entry.visible,
      });
      wc.setAudioMuted?.(true);
    }
    this.parkHiddenView(entry);
    const nextEffectiveAudible = this.isTabEffectivelyAudible(entry);
    entry.lastEmittedAudible = nextEffectiveAudible;
    if (wasEffectiveAudible !== nextEffectiveAudible) {
      this.emitGuestStateEvent(entry, 'audio-state-changed');
    }
  }

  private evictHiddenIfNeeded(): void {
    const maxHidden = this.options.maxHiddenTabs ?? MAX_HIDDEN_WCV_TABS;
    const minHidden = Math.min(
      maxHidden,
      this.options.minHiddenTabs ?? DEFAULT_MIN_HIDDEN_WCV_TABS,
    );
    const memoryBudget =
      this.options.memoryBudgetBytes ?? DEFAULT_HIDDEN_WCV_MEMORY_BUDGET_BYTES;
    const fallbackBytes =
      this.options.fallbackGuestMemoryBytes ?? FALLBACK_HIDDEN_WCV_MEMORY_BYTES;

    const idleHidden = [...this.entries.values()]
      .filter(
        (e) =>
          !e.visible &&
          !e.pinned &&
          !e.isAgentStepActive &&
          !e.remoteStreamActive &&
          !e.remoteControlActive &&
          !this.operationPins.has(e.tabKey),
      )
      .sort((a, b) => a.lastShownAt - b.lastShownAt);
    if (idleHidden.length === 0) {
      return;
    }

    const allGuests: WcvGuestPidInfo[] = [];
    for (const entry of this.entries.values()) {
      const wc = getLiveGuestWebContents(entry);
      if (!wc) {
        continue;
      }
      let pid: number | undefined;
      try {
        pid = wc.getOSProcessId?.();
      } catch {
        pid = undefined;
      }
      allGuests.push({ webContentsId: entry.webContentsId, pid });
    }
    const bytesByWcId = this.computeGuestMemoryBytes(allGuests);
    const memoryOf = (entry: WcvEntry): number =>
      bytesByWcId.get(entry.webContentsId) ?? fallbackBytes;
    let totalMemory = idleHidden.reduce((sum, e) => sum + memoryOf(e), 0);

    while (idleHidden.length > 0) {
      const exceedsMaxCount = idleHidden.length > maxHidden;
      const exceedsMemoryBudget =
        idleHidden.length > minHidden && totalMemory > memoryBudget;
      if (!exceedsMaxCount && !exceedsMemoryBudget) {
        break;
      }
      const victim = idleHidden.shift();
      if (!victim) {
        break;
      }
      totalMemory -= memoryOf(victim);
      const snap = this.toSnapshot(victim);
      this.evicted.set(victim.tabKey, {
        url: snap.url,
        title: snap.title,
        partition: victim.partition,
        hubSenderId: victim.hubSender.id,
        parentWindow: victim.parentWindow,
        history: captureHistory(getLiveGuestWebContents(victim)),
        ...(victim.everAgentOwned ? { everAgentOwned: true } : {}),
        ...(victim.defaultMuted ? { defaultMuted: true } : {}),
      });
      this.dispose(victim.tabKey, false);
    }
  }

  private detachGuestListeners(entry: WcvEntry): void {
    const cleanup = this.guestListenerCleanups.get(entry);
    if (!cleanup) {
      return;
    }
    this.guestListenerCleanups.delete(entry);
    cleanup();
  }

  private attachGuestListeners(entry: WcvEntry): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wc = entry.view.webContents as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const attached: Array<[string, (...args: any[]) => void]> = [];
    this.guestListenerCleanups.set(entry, () => {
      const remove = wc.off ?? wc.removeListener;
      if (typeof remove !== 'function') {
        attached.length = 0;
        return;
      }
      for (const [event, listener] of attached.splice(0)) {
        remove.call(wc, event, listener);
      }
    });
    const injectNoDragCss = (): void => {
      if (!wc.isDestroyed()) {
        void wc
          .insertCSS?.(NO_DRAG_USER_CSS, { cssOrigin: 'user' })
          .catch(() => undefined);
      }
    };
    const emit = (
      type: WcvGuestEventType,
      extra?: Record<string, unknown>,
    ): void => {
      if (
        this.entries.get(entry.tabKey) === entry &&
        !entry.hubSender.isDestroyed()
      ) {
        entry.hubSender.send(WCV_GUEST_EVENT_CHANNEL, {
          type,
          ...this.toSnapshot(entry),
          ...extra,
        });
      }
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const on = (event: string, listener: (...args: any[]) => void): void => {
      attached.push([event, listener]);
      wc.on?.(event, listener);
    };
    const forwardNavEvent = (
      type:
        | 'will-navigate'
        | 'did-start-navigation'
        | 'did-redirect-navigation',
      resetError = false,
    ): void =>
      on(
        type,
        (
          details?: GuestNavigationEventDetails,
          url?: string,
          isInPlace?: boolean,
          isMainFrame = true,
        ) => {
          const navUrl = url ?? details?.url;
          const mainFrame = (details?.isMainFrame ?? isMainFrame) !== false;
          if (
            !mainFrame ||
            (typeof navUrl === 'string' && isAppDeepLinkUrl(navUrl))
          ) {
            return;
          }
          const inPlace = Boolean(details?.isInPlace ?? isInPlace);
          const isSameDocument = Boolean(details?.isSameDocument ?? inPlace);
          const isRedirect = type === 'did-redirect-navigation';
          if (
            resetError &&
            !inPlace &&
            !isSameDocument &&
            navUrl &&
            !navUrl.startsWith('chrome-error://')
          ) {
            entry.crashed = false;
            entry.lastLoadError = null;
            entry.lastHttpResponseCode = null;
            if (navUrl.toLowerCase() !== 'about:blank') {
              if (!this.isClipEntryRevealed(entry) && wc.isLoading?.()) {
                entry.clipRevealReady = false;
              }
              this.armClipRevealTimerIfNeeded(entry, true);
            }
          }
          emit(type, {
            url: navUrl,
            isInPlace: inPlace,
            isSameDocument,
            isRedirect,
            isMainFrame: true,
          });
        },
      );
    const enforceGuestZoomLock = (): void => {
      if (!wc.isDestroyed()) {
        if (typeof wc.getZoomLevel !== 'function' || wc.getZoomLevel() !== 0) {
          wc.setZoomLevel?.(0);
        }
      }
    };

    forwardNavEvent('will-navigate');
    forwardNavEvent('did-start-navigation', true);
    forwardNavEvent('did-redirect-navigation');
    on('zoom-changed', (event?: { preventDefault?: () => void }) => {
      event?.preventDefault?.();
      if (!wc.isDestroyed()) {
        wc.setZoomLevel?.(0);
      }
    });
    on('dom-ready', () => {
      enforceGuestZoomLock();
      injectNoDragCss();
      emit('dom-ready');
    });
    on('did-finish-load', () => {
      enforceGuestZoomLock();
    });
    on('did-start-loading', () => emit('did-start-loading'));
    on('did-stop-loading', () => {
      const liveUrl = !wc.isDestroyed() ? (wc.getURL?.() || '').trim() : '';
      if (
        !wc.isDestroyed() &&
        !wc.isLoading?.() &&
        hasRevealableClipDoc(entry, liveUrl)
      ) {
        this.markClipEntryRevealReady(entry, 'load-settled');
      }
      emit('did-stop-loading');
    });
    on(
      'did-navigate',
      (
        _event: unknown,
        url?: string,
        httpResponseCode?: number,
        httpStatusText?: string,
      ) => {
        this.clearFindTokens(entry);
        const hadErrorOrCrash = Boolean(entry.crashed || entry.lastLoadError);
        if (!url?.startsWith('chrome-error://')) {
          entry.crashed = false;
          entry.lastLoadError = null;
          entry.lastHttpResponseCode =
            typeof httpResponseCode === 'number' && httpResponseCode > 0
              ? httpResponseCode
              : null;
          entry.hasCommittedNonBlankNav = Boolean(
            url && url.toLowerCase() !== 'about:blank',
          );
          if (url && url !== 'about:blank') {
            entry.lastUrl = url;
            if (this.bootstrappedBlankEntries.delete(entry)) {
              wc.navigationHistory?.clear?.();
            }
          }
          if (hadErrorOrCrash) {
            this.armClipRevealTimerIfNeeded(entry);
          }
          const win = entry.parentWindow;
          if (
            this.isStreamKeepaliveEntry(entry) &&
            !entry.visible &&
            !win.isDestroyed?.()
          ) {
            if (getHubClipView(win)) {
              this.syncWindowClipAndEntryBounds(win);
              if (!this.getVisibleEntryForWindow(win)) {
                this.notifyClipVisibilityChanged(
                  win,
                  'remote-stream-recovered',
                );
              }
            } else {
              this.parkHiddenView(entry);
            }
          }
        }
        if (entry.htmlFullscreen) {
          this.clearHtmlFullscreen(entry, false);
        }
        enforceGuestZoomLock();
        void Promise.resolve(wc.setVisualZoomLevelLimits?.(1, 1)).catch(
          () => undefined,
        );
        injectNoDragCss();
        emit('did-navigate', {
          url,
          ...(typeof httpResponseCode === 'number'
            ? { httpResponseCode }
            : undefined),
          ...(typeof httpStatusText === 'string'
            ? { httpStatusText }
            : undefined),
        });
      },
    );
    on(
      'did-navigate-in-page',
      (_event: unknown, url?: string, isMainFrame = true) => {
        if (isMainFrame && url) {
          entry.lastUrl = url;
          emit('did-navigate-in-page', { url });
        }
      },
    );
    on('page-title-updated', (_event: unknown, title: string) => {
      entry.lastTitle = title;
      emit('page-title-updated', { title });
    });
    on('page-favicon-updated', (_event: unknown, favicons: string[]) =>
      emit('page-favicon-updated', { favicons }),
    );
    on('audio-state-changed', (event?: { audible?: boolean }) => {
      const prevAudible = Boolean(entry.lastEmittedAudible);
      entry.audible = Boolean(event?.audible);
      const nextAudible = this.isTabEffectivelyAudible(entry);
      if (prevAudible !== nextAudible) {
        entry.lastEmittedAudible = nextAudible;
        entry.lastEmittedAudioMuted = this.isTabEffectivelyMuted(
          entry.tabKey,
          entry,
        );
        emit('audio-state-changed');
      }
    });
    on('enter-html-full-screen', () => {
      if (
        !entry.visible ||
        entry.isAgentStepActive ||
        (getHubClipView(entry.parentWindow) &&
          !this.isClipEntryRevealReady(entry))
      ) {
        this.clearHtmlFullscreen(entry, true);
        return;
      }
      entry.htmlFullscreen = true;
      this.notifyHtmlFullscreenChanged(entry, true);
      if (
        entry.htmlFullscreen &&
        entry.visible &&
        Boolean(getLiveGuestWebContents(entry))
      ) {
        entry.appliedBoundsDip = undefined;
        if (getHubClipView(entry.parentWindow)) {
          this.syncWindowClipAndEntryBounds(entry.parentWindow);
        } else {
          entry.view.setBounds(this.resolveFullscreenBounds(entry));
        }
      }
    });
    on('leave-html-full-screen', () => {
      this.clearHtmlFullscreen(entry, false);
    });
    on('context-menu', (_event: unknown, params: ContextMenuParams) =>
      emit('context-menu', { params }),
    );
    on(
      'found-in-page',
      (_event: unknown, rawResult?: Record<string, unknown> | null) => {
        if (
          entry.isAgentStepActive ||
          isGuestAgentControlled(entry.webContentsId) ||
          !rawResult ||
          typeof rawResult !== 'object' ||
          typeof rawResult.requestId !== 'number' ||
          !Number.isFinite(rawResult.requestId)
        ) {
          return;
        }
        const token =
          this.findTokensByEntry.get(entry)?.get(rawResult.requestId) ??
          this.inFlightFindTokenByEntry.get(entry);
        if (token === undefined) {
          return;
        }
        const result: WcvFindInPageResult = {
          requestId: token,
          activeMatchOrdinal:
            typeof rawResult.activeMatchOrdinal === 'number' &&
            Number.isFinite(rawResult.activeMatchOrdinal)
              ? rawResult.activeMatchOrdinal
              : 0,
          matches:
            typeof rawResult.matches === 'number' &&
            Number.isFinite(rawResult.matches)
              ? rawResult.matches
              : 0,
          finalUpdate: Boolean(rawResult.finalUpdate),
        };
        emit('found-in-page', { result });
      },
    );
    on('console-message', (details: unknown, ...legacyArgs: unknown[]) => {
      const normalized = normalizeWcvConsoleMessageEvent(details, legacyArgs);
      if (normalized) {
        emit(
          'console-message',
          normalized as unknown as Record<string, unknown>,
        );
      }
    });
    on(
      'did-fail-load',
      (
        _e: unknown,
        errorCode: number,
        errorDescription: string,
        validatedURL: string,
        isMainFrame = true,
      ) => {
        if (isMainFrame && errorCode !== -3) {
          if (
            validatedURL &&
            validatedURL !== 'about:blank' &&
            !validatedURL.startsWith('chrome-error://')
          ) {
            entry.lastUrl = validatedURL;
          }
          if (errorCode !== -379) {
            entry.lastLoadError = {
              errorCode,
              errorDescription,
              validatedURL,
            };
            this.hideClipEntryOnFault(entry, 'guest-load-failed');
          }
          emit('did-fail-load', {
            errorCode,
            errorDescription,
            validatedURL,
          });
        }
      },
    );
    on(
      'render-process-gone',
      (_e: unknown, details?: Partial<RenderProcessGoneDetails>) => {
        this.clearFindTokens(entry);
        const wasRemoteStreamActive = Boolean(entry.remoteStreamActive);
        entry.remoteStreamActive = false;
        entry.remoteControlActive = false;
        entry.audible = false;
        entry.lastEmittedAudible = false;
        entry.crashed = true;
        const win = entry.parentWindow;
        const clipView = getHubClipView(win);
        if (clipView) {
          entry.shownInVisibleClip = false;
        }
        this.hideClipEntryOnFault(
          entry,
          'guest-render-process-gone',
          wasRemoteStreamActive,
        );
        if (!clipView && wasRemoteStreamActive && !win.isDestroyed?.()) {
          if (!entry.visible) {
            this.parkHiddenView(entry);
          }
          this.notifyClipVisibilityChanged(win, 'guest-render-process-gone');
        }
        emit('render-process-gone', { reason: details?.reason ?? 'crashed' });
      },
    );
    const onDestroyed = (): void => {
      this.detachGuestListeners(entry);
      this.clearFindTokens(entry);
      this.clearClipRevealTimer(entry);
      this.clearSlotTransitionTimer(entry);
      const wasVisible = Boolean(entry.visible);
      const wasRemoteStreamActive = Boolean(entry.remoteStreamActive);
      entry.remoteStreamActive = false;
      entry.remoteControlActive = false;
      guestWebMcpController.noteGuestDisposed(entry.webContentsId);
      this.byWebContentsId.delete(entry.webContentsId);
      const isCurrent = this.entries.get(entry.tabKey) === entry;
      const win = entry.parentWindow;
      if (isCurrent) {
        this.entries.delete(entry.tabKey);
      }
      const clipView = getHubClipView(win);
      if (clipView) {
        if (isCurrent) {
          entry.visible = false;
          if (this.activeRequestedTabByWindow.get(win) === entry.tabKey) {
            this.activeRequestedTabByWindow.delete(win);
          }
          if (entry.htmlFullscreen) {
            this.clearHtmlFullscreen(entry, false);
          }
        }
        clipView.removeChildView?.(entry.view);
        contentViewOf(win)?.removeChildView?.(entry.view);
        if (!win.isDestroyed?.()) {
          this.syncWindowClipAndEntryBounds(win);
          if (isCurrent && (wasVisible || wasRemoteStreamActive)) {
            this.notifyClipVisibilityChanged(win, 'guest-destroyed');
          }
        }
      }
    };
    attached.push(['destroyed', onDestroyed]);
    wc.once?.('destroyed', onDestroyed);
  }

  private toSnapshot(entry: WcvEntry): WcvTabSnapshot {
    const wc = getLiveGuestWebContents(entry);
    const isAlive = Boolean(wc);
    const liveUrl = isAlive && wc ? wc.getURL?.() || '' : '';
    const hasValidLiveUrl =
      Boolean(liveUrl) &&
      liveUrl !== 'about:blank' &&
      !liveUrl.startsWith('chrome-error://');
    const history = isAlive && wc ? wc.navigationHistory : null;
    return {
      tabKey: entry.tabKey,
      webContentsId: entry.webContentsId,
      url: !entry.lastLoadError && hasValidLiveUrl ? liveUrl : entry.lastUrl,
      title: (isAlive && wc ? wc.getTitle?.() || '' : '') || entry.lastTitle,
      canGoBack: Boolean(
        history?.canGoBack?.() ?? (isAlive && wc?.canGoBack?.()),
      ),
      canGoForward: Boolean(
        history?.canGoForward?.() ?? (isAlive && wc?.canGoForward?.()),
      ),
      isLoading: Boolean(isAlive && wc?.isLoading?.()),
      visible: Boolean(entry.visible),
      pinned: Boolean(entry.pinned),
      crashed: Boolean(entry.crashed),
      audioMuted: this.isTabEffectivelyMuted(entry.tabKey, entry),
      audible: this.isTabEffectivelyAudible(entry),
      remoteStreamActive: Boolean(entry.remoteStreamActive),
      remoteControlActive: Boolean(entry.remoteControlActive),
      lastHttpResponseCode: entry.lastHttpResponseCode ?? null,
      lastLoadError: entry.lastLoadError ?? null,
    };
  }
}

export const wcvBrowserRegistry = new WcvBrowserRegistry();

/**
 * Returns `true` when `webContentsId` belongs to a live `WebContentsView` tab
 * in the default registry with an active agent step.
 */
export function isWcvGuestAgentActive(webContentsId: number): boolean {
  return wcvBrowserRegistry.isGuestAgentActive(webContentsId);
}

registerGuestAgentControlPredicate(isWcvGuestAgentActive);
registerGuestAgentOwnershipPredicate((webContentsId) =>
  wcvBrowserRegistry.isGuestAgentOwned(webContentsId),
);
guestPromptController.setHostResolver((guest) =>
  wcvBrowserRegistry.resolvePromptHostContext(guest.id),
);
