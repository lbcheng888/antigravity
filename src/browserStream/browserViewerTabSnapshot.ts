/**
 * Conversation-scoped `WebContentsView` tab discovery, offer-only evicted-tab
 * rehydration, live tab/cursor snapshot watching, and single-encode Retina
 * `read_frame` capture for the `browser_viewer` actuator.
 */
import { create } from '@bufbuild/protobuf';
import { type NativeImage, type Rectangle, type WebContents, screen } from 'electron';
import { onGuestAgentControlArmed } from '../guestAgentControl';
import {
  type BrowserTabInfo,
  BrowserTabInfoSchema,
  type BrowserViewerRequest_ReadFrame,
  type BrowserViewerResult,
  BrowserViewerResultSchema,
} from '../proto/browser_viewer_pb';
import {
  getHubClipView,
  getHubWebContents,
  getLocalHubWindows,
} from '../utils';
import { truncateUtf8 } from '../vendor/actuator/limits';
import {
  DEFAULT_HIDDEN_WCV_BOUNDS,
  WcvBrowserRegistry,
  wcvBrowserRegistry,
} from '../wcvBrowserRegistry';
import {
  getWcvAgentCursorState,
  onWcvAgentCursorStateChanged,
} from '../wcvIpcHandlers';
import {
  mapElectronCursorToCss,
  wcvZOrderController,
} from '../wcvZOrderController';
import {
  MAX_BLOB_BYTES,
  MAX_BLOB_DIMENSION_PX,
  MAX_URL_BYTES,
  isValidRootConversationId,
  parseConversationTabKey,
  parseJpegDimensions,
} from './browserViewerUrlPolicy';
import type { CaptureSessionState, CaptureTabMeta } from './capturePage';

export const MAX_BROWSER_VIEWER_TABS = 64;
export const MAX_TAB_TITLE_BYTES = 4096;
export const MAX_ERROR_BYTES = 1024;
export const DEFAULT_READ_FRAME_MAX_WIDTH_PX = 1920;
export const DEFAULT_READ_FRAME_MAX_HEIGHT_PX = 1080;
export const READ_FRAME_JPEG_QUALITY = 80;
export const READ_FRAME_FALLBACK_JPEG_QUALITY = 50;

export interface BrowserViewerWindowLike {
  isDestroyed?: () => boolean;
  getBounds: () => Rectangle;
}

export interface BrowserViewerWebContentsLike {
  isDestroyed?: () => boolean;
  isCrashed?: () => boolean;
  getURL?: () => string;
  getTitle?: () => string;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  isLoading?: () => boolean;
  reload?: () => void;
  navigationHistory?: {
    canGoBack?: () => boolean;
    canGoForward?: () => boolean;
  };
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  once?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  removeListener?: (
    event: string,
    listener: (...args: unknown[]) => void,
  ) => unknown;
  off?: (event: string, listener: (...args: unknown[]) => void) => unknown;
}

export interface BrowserViewerTabEntryLike {
  tabKey: string;
  parentWindow: BrowserViewerWindowLike;
  hubSender?: (Pick<WebContents, 'id'> & { isDestroyed?: () => boolean }) | null;
  webContentsId: number;
  view: {
    webContents: BrowserViewerWebContentsLike;
    getBounds?: () => Rectangle;
  };
  visible?: boolean;
  lastShownAt?: number;
  crashed?: boolean;
  everAgentOwned?: boolean;
  isAgentStepActive?: boolean;
  lastLoadError?: unknown;
  lastUrl?: string;
  lastTitle?: string;
  appliedBoundsDip?: Partial<Rectangle>;
  contentSizeDip?: Partial<Rectangle>;
  boundsDip?: Partial<Rectangle>;
  lastNonZeroSize?: Partial<Rectangle>;
}

export interface BrowserViewerSnapshotRegistryLike {
  getEntry: (tabKey: string) => BrowserViewerTabEntryLike | undefined;
  getEntriesForWindow: (
    win: BrowserViewerWindowLike,
  ) => readonly BrowserViewerTabEntryLike[];
  isGuestAgentOwned: (webContentsId: number) => boolean;
  isTabEverAgentOwned?: (tabKey: string) => boolean;
  hasEvicted: (tabKey: string, hubSenderId?: number) => boolean;
  getEvictedSenderId: (tabKey: string) => number | undefined;
  rehydrateEvicted: (
    win: BrowserViewerWindowLike,
    hubSender: unknown,
    tabKey: string,
  ) => Promise<unknown>;
  withOperationPin: <T>(tabKey: string, op: () => Promise<T>) => Promise<T>;
}

export interface BrowserViewerFrameBlob {
  name: string;
  mimeType: string;
  data: Uint8Array;
  widthPx: number;
  heightPx: number;
}

export interface ListConversationTabsResult {
  hasBrowserHost: boolean;
  result: BrowserViewerResult;
}

export interface ReadFrameResult {
  result: BrowserViewerResult;
  blobs?: BrowserViewerFrameBlob[];
}

export interface PinnedOfferTabContext {
  entry: BrowserViewerTabEntryLike;
  tab: BrowserTabInfo;
  initialState: CaptureSessionState;
}

export type WithPinnedOfferTabResult<T> =
  | { ok: true; value: T; tab: BrowserTabInfo }
  | { ok: false; result: BrowserViewerResult };

export interface WatchTabStateCallbacks {
  onStateChange: (state: CaptureSessionState) => void;
  onTabGone: () => void;
}

export interface BuildCaptureSessionStateOptions {
  remoteControlGranted?: boolean;
}

export interface BrowserViewerSnapshotControllerOptions {
  registry?: BrowserViewerSnapshotRegistryLike;
  getLocalWindows?: () => BrowserViewerWindowLike[];
  getWindowClipView?: (win: BrowserViewerWindowLike) => unknown;
  getWindowWebContents?: (
    win: BrowserViewerWindowLike,
  ) => (Pick<WebContents, 'id'> & { isDestroyed?: () => boolean }) | undefined;
  getDisplayScaleFactor?: (win: BrowserViewerWindowLike) => number;
  getAgentCursorState?: (tabKey: string) => unknown;
  onAgentCursorStateChanged?: (
    listener: (tabKey: string) => void,
  ) => () => void;
  onAgentControlArmed?: (
    listener: (webContentsId: number) => void,
  ) => () => void;
  controller?: {
    capturePageImage: (tabKey: string) => Promise<NativeImage | null>;
  };
}

const LONE_SURROGATE_RE = /[\ud800-\udfff]/gu;
const INVALID_REQ = 'ACTUATOR_ERROR_CODE_INVALID_REQUEST';

const GUEST_EVENTS = [
  'did-navigate',
  'did-navigate-in-page',
  'page-title-updated',
  'did-start-loading',
  'did-stop-loading',
  'did-fail-load',
  'cursor-changed',
] as const;

function cleanUtf8(
  raw: string,
  max: number,
  keep: (code: number) => boolean,
): string {
  if (typeof raw !== 'string' || raw.length === 0 || max <= 0) {
    return '';
  }
  const clean = raw.replace(LONE_SURROGATE_RE, '');
  let out = '';
  for (let i = 0; i < clean.length; i++) {
    out += keep(clean.charCodeAt(i)) ? clean[i] : '';
  }
  return truncateUtf8(out, max);
}

/** Strips lone surrogates and C0/C1 control chars, then UTF-8-truncates. */
export function sanitizeControlFreeUtf8(raw: string, maxBytes: number): string {
  return cleanUtf8(raw, maxBytes, (c) => c > 0x1f && (c < 0x7f || c > 0x9f));
}

/** Strips lone surrogates and NUL (`\0`), preserving `\t`/`\n`/`\r`, then truncates. */
export function sanitizeNulFreeUtf8(raw: string, maxBytes: number): string {
  return cleanUtf8(raw, maxBytes, (c) => c !== 0);
}

/** Builds an error `BrowserViewerResult` with zero success fields and bounded `error`. */
export function createBrowserViewerErrorResult(
  errorCode: string,
  error: string,
): BrowserViewerResult {
  return create(BrowserViewerResultSchema, {
    errorCode,
    error: sanitizeNulFreeUtf8(error, MAX_ERROR_BYTES),
  });
}

const errRes = createBrowserViewerErrorResult;

const failOffer = <T>(
  c: string,
  m: string,
): WithPinnedOfferTabResult<T> => ({
  ok: false,
  result: errRes(c, m),
});

const failFrame = (c: string, m: string): ReadFrameResult => ({
  result: errRes(c, m),
});

const isPos = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;

const isCap = (v: unknown): v is number =>
  typeof v === 'number' &&
  Number.isInteger(v) &&
  v >= 0 &&
  v <= MAX_BLOB_DIMENSION_PX;

const clampPx = (n: number): number =>
  Math.min(MAX_BLOB_DIMENSION_PX, Math.max(1, n));

const cmpVisRecent = (
  a: BrowserViewerTabEntryLike,
  b: BrowserViewerTabEntryLike,
): number =>
  Number(Boolean(b.visible)) - Number(Boolean(a.visible)) ||
  (b.lastShownAt || 0) - (a.lastShownAt || 0) ||
  a.tabKey.localeCompare(b.tabKey);

function toDip(
  r: Partial<Rectangle> | undefined,
): { widthDip: number; heightDip: number } | null {
  const [w, h] =
    r && isPos(r.width) && isPos(r.height)
      ? [Math.round(r.width), Math.round(r.height)]
      : [0, 0];
  return w > 0 && h > 0 ? { widthDip: clampPx(w), heightDip: clampPx(h) } : null;
}

function fitFloor(
  w: number,
  h: number,
  capW: number,
  capH: number,
): { width: number; height: number } {
  const r = Math.min(capW / w, capH / h);
  return {
    width: Math.max(1, Math.min(capW, Math.floor(w * r))),
    height: Math.max(1, Math.min(capH, Math.floor(h * r))),
  };
}

function bindGuest(
  wc: BrowserViewerWebContentsLike,
  fn: () => void,
  gone: () => void,
): () => void {
  GUEST_EVENTS.forEach((ev) => wc.on?.(ev, fn));
  const addGone = (typeof wc.once === 'function' ? wc.once : wc.on)?.bind(wc);
  addGone?.('render-process-gone', gone);
  addGone?.('destroyed', gone);
  return () => {
    const off = (
      typeof wc.removeListener === 'function' ? wc.removeListener : wc.off
    )?.bind(wc);
    GUEST_EVENTS.forEach((ev) => off?.(ev, fn));
    off?.('render-process-gone', gone);
    off?.('destroyed', gone);
  };
}

function encodeBoundedJpeg(
  img: NativeImage,
  capW: number,
  capH: number,
): { jpegBytes: Uint8Array; dims: { widthPx: number; heightPx: number } } | null {
  const enc = (im: NativeImage, q = READ_FRAME_JPEG_QUALITY) => {
    const jpegBytes = new Uint8Array(im.toJPEG(q));
    return { jpegBytes, dims: parseJpegDimensions(jpegBytes) };
  };
  try {
    const sz = img.getSize?.();
    if (!sz || !isPos(sz.width) || !isPos(sz.height)) {
      return null;
    }
    const raw = img.getScaleFactors?.();
    const maxS = Math.max(1, ...(Array.isArray(raw) ? raw.filter(isPos) : []));
    const [estW, estH] = [
      Math.round(sz.width * maxS),
      Math.round(sz.height * maxS),
    ];
    let [cur, lastReq] = [img, { width: sz.width, height: sz.height }];
    const didPre = estW > capW || estH > capH;
    if (didPre) {
      lastReq = fitFloor(estW, estH, capW, capH);
      cur = img.resize({ ...lastReq, quality: 'good' });
    }
    let { jpegBytes, dims } = enc(cur);
    if (dims && (dims.widthPx > capW || dims.heightPx > capH) && !didPre) {
      lastReq = fitFloor(dims.widthPx, dims.heightPx, capW, capH);
      cur = img.resize({ ...lastReq, quality: 'good' });
      ({ jpegBytes, dims } = enc(cur));
    }
    if (dims && (dims.widthPx > capW || dims.heightPx > capH)) {
      const want = fitFloor(dims.widthPx, dims.heightPx, capW, capH);
      const cs = cur.getSize?.() ?? lastReq;
      const bw = cs.width > 0 ? cs.width : lastReq.width;
      const bh = cs.height > 0 ? cs.height : lastReq.height;
      const width = Math.max(
        1,
        Math.floor(want.width / (bw > 0 ? dims.widthPx / bw : 1)),
      );
      const height = Math.max(
        1,
        Math.floor(want.height / (bh > 0 ? dims.heightPx / bh : 1)),
      );
      cur = img.resize({ width, height, quality: 'good' });
      ({ jpegBytes, dims } = enc(cur));
    }
    if (jpegBytes.byteLength > MAX_BLOB_BYTES) {
      ({ jpegBytes, dims } = enc(cur, READ_FRAME_FALLBACK_JPEG_QUALITY));
    }
    const ok =
      dims !== null &&
      dims.widthPx >= 1 &&
      dims.heightPx >= 1 &&
      dims.widthPx <= capW &&
      dims.heightPx <= capH &&
      jpegBytes.byteLength >= 1 &&
      jpegBytes.byteLength <= MAX_BLOB_BYTES;
    return ok && dims ? { jpegBytes, dims } : null;
  } catch {
    return null;
  }
}

export class BrowserViewerTabSnapshotController {
  private readonly cssCursors = new WeakMap<object, string>();
  private readonly cursorHooked = new WeakSet<object>();
  private readonly subscribers = new Map<
    string,
    Set<(entry: BrowserViewerTabEntryLike, state: CaptureSessionState) => void>
  >();
  private readonly reg: BrowserViewerSnapshotRegistryLike;
  private readonly cReg: WcvBrowserRegistry | null;

  constructor(private readonly opts: BrowserViewerSnapshotControllerOptions = {}) {
    this.reg =
      opts.registry ??
      (wcvBrowserRegistry as unknown as BrowserViewerSnapshotRegistryLike);
    this.cReg =
      this.reg instanceof WcvBrowserRegistry ? this.reg : null;
  }

  private openWins(): BrowserViewerWindowLike[] {
    const getWins =
      this.opts.getLocalWindows ??
      (getLocalHubWindows as () => BrowserViewerWindowLike[]);
    return getWins().filter((w) => Boolean(w && !w.isDestroyed?.()));
  }

  private isEverOwned(
    tabKey: string,
    entry?: BrowserViewerTabEntryLike,
  ): boolean {
    if (typeof this.reg.isTabEverAgentOwned === 'function') {
      return this.reg.isTabEverAgentOwned(tabKey);
    }
    const e = entry ?? this.reg.getEntry(tabKey);
    return Boolean(
      e &&
        (e.everAgentOwned ||
          e.isAgentStepActive ||
          this.reg.isGuestAgentOwned(e.webContentsId)),
    );
  }

  hasBrowserHost(): boolean {
    return this.openWins().length > 0;
  }

  getLiveOwnedEntry(tabKey: string): BrowserViewerTabEntryLike | undefined {
    const e = this.reg.getEntry(tabKey);
    const wc = e?.view?.webContents;
    const ok = Boolean(
      e &&
        !e.crashed &&
        wc &&
        !wc.isDestroyed?.() &&
        !wc.isCrashed?.() &&
        this.isEverOwned(tabKey, e),
    );
    return ok && e && this.openWins().includes(e.parentWindow) ? e : undefined;
  }

  private resolveGuestDipSize(e: BrowserViewerTabEntryLike): {
    widthDip: number;
    heightDip: number;
  } {
    const getClip =
      this.opts.getWindowClipView ??
      (getHubClipView as (w: BrowserViewerWindowLike) => unknown);
    const clip = getClip(e.parentWindow);
    let viewBounds: Rectangle | undefined;
    try {
      viewBounds = e.view?.getBounds?.();
    } catch {
      viewBounds = undefined;
    }
    for (const r of [
      clip ? e.appliedBoundsDip : undefined,
      e.contentSizeDip,
      e.boundsDip,
      e.lastNonZeroSize,
      viewBounds,
    ]) {
      const sz = toDip(r);
      if (sz) {
        return sz;
      }
    }
    return {
      widthDip: DEFAULT_HIDDEN_WCV_BOUNDS.width,
      heightDip: DEFAULT_HIDDEN_WCV_BOUNDS.height,
    };
  }

  private ensureCursorHook(wc: BrowserViewerWebContentsLike | undefined): void {
    if (
      !wc ||
      wc.isDestroyed?.() ||
      typeof wc.on !== 'function' ||
      this.cursorHooked.has(wc)
    ) {
      return;
    }
    this.cursorHooked.add(wc);
    const onCursor = (_ev: unknown, t: unknown): void => {
      this.cssCursors.set(wc, mapElectronCursorToCss(t));
    };
    wc.on('cursor-changed', onCursor);
    wc.once?.('destroyed', () => {
      const off = (
        typeof wc.removeListener === 'function' ? wc.removeListener : wc.off
      )?.bind(wc);
      off?.('cursor-changed', onCursor);
      this.cssCursors.delete(wc);
      this.cursorHooked.delete(wc);
    });
  }

  private resolveDpr(win: BrowserViewerWindowLike): number {
    try {
      const fn = this.opts.getDisplayScaleFactor;
      const r = fn
        ? fn(win)
        : screen.getDisplayMatching(win.getBounds()).scaleFactor;
      return isPos(r) ? r : 1;
    } catch {
      return 1;
    }
  }

  private readTabMeta(
    e: BrowserViewerTabEntryLike,
    remoteControlGranted?: boolean,
  ): CaptureTabMeta {
    const wc = e.view?.webContents;
    const alive = Boolean(wc && !wc.isDestroyed?.());
    const liveUrl = alive ? wc.getURL?.() || '' : '';
    const low = liveUrl.toLowerCase();
    const okLive =
      liveUrl !== '' &&
      low !== 'about:blank' &&
      !low.startsWith('chrome-error://');
    const rawUrl = !e.lastLoadError && okLive ? liveUrl : e.lastUrl || '';
    const rawTitle = (alive ? wc.getTitle?.() || '' : '') || e.lastTitle || '';
    const hist = alive ? wc.navigationHistory : undefined;
    const { widthDip, heightDip } = this.resolveGuestDipSize(e);
    return {
      tabId: e.tabKey,
      widthDip,
      heightDip,
      url: sanitizeControlFreeUtf8(rawUrl, MAX_URL_BYTES),
      title: sanitizeNulFreeUtf8(rawTitle, MAX_TAB_TITLE_BYTES),
      canGoBack: Boolean(hist?.canGoBack?.() ?? (alive && wc.canGoBack?.())),
      canGoForward: Boolean(
        hist?.canGoForward?.() ?? (alive && wc.canGoForward?.()),
      ),
      isLoading: Boolean(alive && wc.isLoading?.()),
      isAgentStepActive: Boolean(e.isAgentStepActive),
      ...(remoteControlGranted !== undefined ? { remoteControlGranted } : {}),
    };
  }

  buildBrowserTabInfo(
    entry: BrowserViewerTabEntryLike,
    rootId: string,
  ): BrowserTabInfo {
    const m = this.readTabMeta(entry);
    return create(BrowserTabInfoSchema, {
      tabId: m.tabId,
      rootConversationId: rootId,
      url: m.url ?? '',
      title: m.title ?? '',
      active: Boolean(entry.visible),
      loading: Boolean(m.isLoading),
      agentOwned: this.reg.isGuestAgentOwned(entry.webContentsId),
      widthPx: m.widthDip,
      heightPx: m.heightDip,
    });
  }

  buildCaptureSessionState(
    target: string,
    stateOpts?: BuildCaptureSessionStateOptions,
  ): CaptureSessionState | null;
  buildCaptureSessionState(
    target: BrowserViewerTabEntryLike,
    stateOpts?: BuildCaptureSessionStateOptions,
  ): CaptureSessionState;
  buildCaptureSessionState(
    target: string | BrowserViewerTabEntryLike,
    stateOpts?: BuildCaptureSessionStateOptions,
  ): CaptureSessionState | null {
    const e =
      typeof target === 'string' ? this.getLiveOwnedEntry(target) : target;
    if (!e) {
      return null;
    }
    const wc = e.view?.webContents;
    this.ensureCursorHook(wc);
    const showAgc =
      Boolean(e.isAgentStepActive) ||
      this.reg.isGuestAgentOwned(e.webContentsId);
    const cReg = this.cReg;
    const getAgc =
      this.opts.getAgentCursorState ??
      ((k: string) =>
        cReg
          ? getWcvAgentCursorState(
              k,
              cReg as Parameters<typeof getWcvAgentCursorState>[1],
            )
          : null);
    return {
      tabMeta: this.readTabMeta(e, stateOpts?.remoteControlGranted),
      cssCursor: (wc && this.cssCursors.get(wc)) ?? 'default',
      agentCursor: showAgc ? getAgc(e.tabKey) : null,
      devicePixelRatio: this.resolveDpr(e.parentWindow),
    };
  }

  private collectEntries(
    wins: readonly BrowserViewerWindowLike[],
    rootId: string,
  ): BrowserViewerTabEntryLike[] {
    const out: BrowserViewerTabEntryLike[] = [];
    const seen = new Set<string>();
    for (const win of wins) {
      for (const e of this.reg.getEntriesForWindow(win)) {
        const wc = e.view?.webContents;
        if (
          !seen.has(e.tabKey) &&
          !e.crashed &&
          wc &&
          !wc.isDestroyed?.() &&
          !wc.isCrashed?.() &&
          wins.includes(e.parentWindow) &&
          parseConversationTabKey(e.tabKey)?.rootConversationId === rootId &&
          this.isEverOwned(e.tabKey, e)
        ) {
          seen.add(e.tabKey);
          out.push(e);
        }
      }
    }
    return out;
  }

  listConversationTabs(rootId: string): ListConversationTabsResult {
    if (!isValidRootConversationId(rootId)) {
      return {
        hasBrowserHost: this.hasBrowserHost(),
        result: errRes(INVALID_REQ, 'Invalid rootConversationId'),
      };
    }
    const wins = this.openWins();
    if (wins.length === 0) {
      return {
        hasBrowserHost: false,
        result: create(BrowserViewerResultSchema, { tabs: [] }),
      };
    }
    const tabs = this.collectEntries(wins, rootId)
      .sort(cmpVisRecent)
      .slice(0, MAX_BROWSER_VIEWER_TABS)
      .map((e) => this.buildBrowserTabInfo(e, rootId));
    return {
      hasBrowserHost: true,
      result: create(BrowserViewerResultSchema, { tabs }),
    };
  }

  private async resolveLiveOrRehydratedTab(
    tabKey: string,
  ): Promise<BrowserViewerTabEntryLike | undefined> {
    const wins = this.openWins();
    if (wins.length === 0) {
      return undefined;
    }
    const rehydrate = (win: BrowserViewerWindowLike, s: unknown) =>
      this.reg.withOperationPin(tabKey, async () => {
        try {
          await this.reg.rehydrateEvicted(win, s, tabKey);
        } catch {
          return undefined;
        }
        return this.getLiveOwnedEntry(tabKey);
      });
    const ex = this.reg.getEntry(tabKey);
    if (ex) {
      if (!this.isEverOwned(tabKey, ex)) {
        return undefined;
      }
      return wins.includes(ex.parentWindow) &&
        Boolean(ex.hubSender && !ex.hubSender.isDestroyed?.())
        ? rehydrate(ex.parentWindow, ex.hubSender)
        : this.getLiveOwnedEntry(tabKey);
    }
    if (
      typeof this.reg.isTabEverAgentOwned === 'function' &&
      !this.reg.isTabEverAgentOwned(tabKey)
    ) {
      return undefined;
    }
    const sid = this.reg.hasEvicted(tabKey)
      ? this.reg.getEvictedSenderId(tabKey)
      : undefined;
    const getWc =
      this.opts.getWindowWebContents ??
      (getHubWebContents as (
        win: BrowserViewerWindowLike,
      ) => (Pick<WebContents, 'id'> & { isDestroyed?: () => boolean }) | undefined);
    for (const win of sid === undefined ? [] : wins) {
      const s = getWc(win);
      if (s && !s.isDestroyed?.() && s.id === sid) {
        return rehydrate(win, s);
      }
    }
    return undefined;
  }

  async withPinnedOfferTab<T>(
    rootId: string,
    requestedTabId: string,
    op: (ctx: PinnedOfferTabContext) => Promise<T>,
    onPostOpTabGone?: (value: T) => Promise<void> | void,
  ): Promise<WithPinnedOfferTabResult<T>> {
    const validTab =
      typeof requestedTabId === 'string' &&
      (requestedTabId === '' ||
        parseConversationTabKey(requestedTabId)?.rootConversationId === rootId);
    if (!isValidRootConversationId(rootId) || !validTab) {
      return failOffer(INVALID_REQ, 'Invalid rootConversationId or tabId');
    }
    const wins = this.openWins();
    if (wins.length === 0) {
      return failOffer('FAILED_PRECONDITION', 'No open local browser host');
    }
    const cmpOffer = (
      a: BrowserViewerTabEntryLike,
      b: BrowserViewerTabEntryLike,
    ): number =>
      Number(this.reg.isGuestAgentOwned(b.webContentsId)) -
        Number(this.reg.isGuestAgentOwned(a.webContentsId)) ||
      cmpVisRecent(a, b);
    const key =
      requestedTabId ||
      this.collectEntries(wins, rootId).sort(cmpOffer)[0]?.tabKey ||
      '';
    if (!key) {
      return failOffer('TAB_NOT_FOUND', 'No live browser tab for conversation');
    }
    return this.reg.withOperationPin(key, async () => {
      const entry = await this.resolveLiveOrRehydratedTab(key);
      if (!entry) {
        return failOffer('TAB_NOT_FOUND', 'Browser tab not found');
      }
      const tab = this.buildBrowserTabInfo(entry, rootId);
      const initialState = this.buildCaptureSessionState(entry);
      const value = await op({ entry, tab, initialState });
      const post = this.getLiveOwnedEntry(key);
      if (!post) {
        if (onPostOpTabGone) {
          try {
            await onPostOpTabGone(value);
          } catch {
            // Cleanup errors must not mask TAB_NOT_FOUND result.
          }
        }
        return failOffer('TAB_NOT_FOUND', 'Tab closed while opening view');
      }
      return { ok: true, value, tab: this.buildBrowserTabInfo(post, rootId) };
    });
  }

  notifyTabStateSubscribers(tabKey: string): void {
    const subs = this.subscribers.get(tabKey);
    const live =
      subs && subs.size > 0 ? this.getLiveOwnedEntry(tabKey) : undefined;
    if (!subs || !live) {
      return;
    }
    const snap = this.buildCaptureSessionState(live);
    for (const sub of [...subs]) {
      if (subs.has(sub)) {
        try {
          sub(live, snap);
        } catch {
          // Isolate subscriber errors so remaining listeners still receive updates.
        }
      }
    }
  }

  watchTabState(tabKey: string, cb: WatchTabStateCallbacks): () => void {
    const initial = this.getLiveOwnedEntry(tabKey);
    if (!initial) {
      return () => undefined;
    }
    const [wc, wcId] = [initial.view.webContents, initial.webContentsId];
    this.ensureCursorHook(wc);
    let disposed = false;
    const sub = (
      live: BrowserViewerTabEntryLike,
      s: CaptureSessionState,
    ): void => {
      if (!disposed && live.view?.webContents === wc) {
        cb.onStateChange(s);
      }
    };
    const set = this.subscribers.get(tabKey) ?? new Set();
    this.subscribers.set(tabKey, set.add(sub));
    const push = (): void => {
      const live = !disposed ? this.getLiveOwnedEntry(tabKey) : undefined;
      if (live && live.view?.webContents === wc) {
        sub(live, this.buildCaptureSessionState(live));
      }
    };
    const cReg = this.cReg;
    const onAgc =
      this.opts.onAgentCursorStateChanged ??
      ((fn: (k: string) => void) =>
        cReg
          ? onWcvAgentCursorStateChanged(
              fn,
              cReg as Parameters<typeof onWcvAgentCursorStateChanged>[1],
            )
          : () => undefined);
    const offCursor = onAgc((k) => {
      if (k === tabKey) {
        push();
      }
    });
    const offArmed = (
      this.opts.onAgentControlArmed ?? onGuestAgentControlArmed
    )((id) => {
      if (id === wcId) {
        push();
      }
    });
    const offWc = bindGuest(wc, push, () => {
      if (!disposed) {
        cleanup();
        cb.onTabGone();
      }
    });
    const cleanup = (): void => {
      if (!disposed) {
        disposed = true;
        offWc();
        offCursor();
        offArmed();
        const cur = this.subscribers.get(tabKey);
        cur?.delete(sub);
        if (cur && cur.size === 0) {
          this.subscribers.delete(tabKey);
        }
      }
    };
    return cleanup;
  }

  async readFrame(
    rootId: string,
    req: BrowserViewerRequest_ReadFrame,
  ): Promise<ReadFrameResult> {
    if (
      !isValidRootConversationId(rootId) ||
      !req ||
      typeof req !== 'object' ||
      typeof req.tabId !== 'string' ||
      parseConversationTabKey(req.tabId)?.rootConversationId !== rootId ||
      !isCap(req.maxWidthPx) ||
      !isCap(req.maxHeightPx)
    ) {
      return failFrame(INVALID_REQ, 'Invalid readFrame request');
    }
    if (!this.hasBrowserHost()) {
      return failFrame('FAILED_PRECONDITION', 'No open local browser host');
    }
    const { tabId, maxWidthPx, maxHeightPx } = req;
    const capW =
      maxWidthPx > 0 ? maxWidthPx : DEFAULT_READ_FRAME_MAX_WIDTH_PX;
    const capH =
      maxHeightPx > 0 ? maxHeightPx : DEFAULT_READ_FRAME_MAX_HEIGHT_PX;
    const capturer =
      this.opts.controller ??
      (wcvZOrderController as unknown as {
        capturePageImage: (tabKey: string) => Promise<NativeImage | null>;
      });
    return this.reg.withOperationPin(tabId, async () => {
      if (!this.getLiveOwnedEntry(tabId)) {
        return failFrame('TAB_NOT_FOUND', 'Browser tab not found');
      }
      let img: NativeImage | null;
      try {
        img = await capturer.capturePageImage(tabId);
      } catch {
        img = null;
      }
      if (!img || img.isEmpty?.()) {
        return !this.getLiveOwnedEntry(tabId)
          ? failFrame('TAB_NOT_FOUND', 'Tab closed while capturing frame')
          : failFrame('FAILED_PRECONDITION', 'Failed to capture browser frame');
      }
      const encoded = encodeBoundedJpeg(img, capW, capH);
      const post = this.getLiveOwnedEntry(tabId);
      if (!post) {
        return failFrame('TAB_NOT_FOUND', 'Tab closed while capturing frame');
      }
      if (!encoded) {
        return failFrame('FAILED_PRECONDITION', 'Failed to encode JPEG frame');
      }
      return {
        result: create(BrowserViewerResultSchema, {
          tab: this.buildBrowserTabInfo(post, rootId),
        }),
        blobs: [
          {
            name: 'frame.jpg',
            mimeType: 'image/jpeg',
            data: encoded.jpegBytes,
            widthPx: encoded.dims.widthPx,
            heightPx: encoded.dims.heightPx,
          },
        ],
      };
    });
  }
}

export const browserViewerTabSnapshot =
  new BrowserViewerTabSnapshotController();
