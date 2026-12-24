/**
 * Local signaling and direct MessagePort delivery for the computer pane's live
 * preview (P3-1): the renderer (preload `window.agyComputerPreview`) opens
 * either a loopback WebRTC session (`open`/`answer`, macOS) or a direct
 * `MessagePort` + WebCodecs session (`openPort`, Windows — avoiding Chromium
 * `RTCPeerConnection` ICE/mDNS sockets and first-run Windows Firewall modals).
 *
 * Only the top frame of a registered local Hub UI window showing the Hub UI
 * may call it (previewViewers.ts; not SSH windows, popups, webview guests or
 * subframes), and a session belongs to the webContents that opened it: only
 * it can answer, renew or close it, and its sessions close when it navigates
 * away from the Hub UI, crashes, or is destroyed. SDP is never logged.
 *
 * Stop all / Stop agent (`computer-preview:stop-all`, `:stop-agent`) take the
 * same host path as the viewer's DataChannel messages but need no session,
 * so the Agents pane can stop agents while the preview is down.
 */

import {
  ipcMain,
  MessageChannelMain,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type MessagePortMain,
  type WebContents,
} from 'electron';
import { isRemoteContents } from '../remote/remoteWindowSecurity';
import {
  getHubWebContents,
  resolveHubWindowFromWebContents,
} from '../utils';
import {
  createLocalPreviewPort,
  type LocalPreviewPort,
} from '../desktopHost/localPreviewPort';
import { isActorId } from '../desktopHost/protocol';
import { isFinalRootConversationId } from '../desktopHost/finalScreenshots';
import { isValidAppIconBundleId } from './appIconFormat';
import { isAppId } from './appIdCodec';
import {
  clearConversationComputerFinalScreenshots,
  computerPreview,
  dismissComputerFinalScreenshots,
  exitComputerFgStageSplitForWindow,
  getComputerAppIcon,
  getComputerFgStageStateForWindow,
  getComputerFinalScreenshots,
  isComputerFgStageActiveForWindow,
  isComputerFgStageSplitHeldForWindow,
  openComputerFinishedApp,
  previewSidecarMissing,
  stopAllComputerAgents,
  stopComputerAgent,
} from './index';
import {
  isHubUiUrl,
  isPreviewViewer,
  previewActiveAgents,
  previewActiveAgentScopes,
  previewAgentsActive,
} from './previewViewers';

export interface PreviewSessionOffer {
  sessionId: string;
  [key: string]: unknown;
}

export interface PreviewController {
  open(): Promise<PreviewSessionOffer>;
  openPort?: (
    port: LocalPreviewPort,
    opts?: { maxH264Level?: number },
  ) => PreviewSessionOffer;
  answer(sessionId: string, sdp: unknown): Promise<void>;
  renew(sessionId: string): boolean;
  close(sessionId: string): void;
  onClosed(cb: (sessionId: string) => void): void;
}

export interface PreviewOpenError {
  ok: false;
  error: {
    code: 'SIDECAR_MISSING' | 'UNAVAILABLE' | 'SPAWN_FAILED' | 'OPEN_FAILED';
    message: string;
  };
}

const owners = new Map<string, number>();
const watched = new Map<number, () => void>();
/** Latest in-flight/accepted `open` sequence per Hub `webContents.id`. */
const openSeqByWc = new Map<number, number>();
let nextPreviewOpenSeq = 0;

/** Test-only: number of `webContents` currently tracked in `openSeqByWc`. */
export function trackedPreviewOpenSeqCountForTest(): number {
  return openSeqByWc.size;
}

/** Previews whose session closes we already listen to (owner cleanup). */
const hooked = new WeakSet<PreviewController>();

function checkSender(e: IpcMainInvokeEvent): WebContents {
  const wc = e.sender;
  if (
    wc.getType() !== 'window' ||
    e.senderFrame !== wc.mainFrame ||
    // An SSH window shows another computer's Hub, never this desktop.
    isRemoteContents(wc) ||
    !isPreviewViewer(wc)
  ) {
    throw new Error('computer preview: not allowed from this frame');
  }
  return wc;
}

function owned(e: IpcMainInvokeEvent, sessionId: unknown): string {
  const wc = checkSender(e);
  if (typeof sessionId !== 'string' || owners.get(sessionId) !== wc.id) {
    throw new Error('computer preview: unknown session');
  }
  return sessionId;
}

function preview(): PreviewController {
  const p = computerPreview() as PreviewController | undefined;
  if (!p) {
    throw new Error('computer preview is not available');
  }
  return p;
}

export const STOP_CHANNELS = Object.freeze({
  stopAll: 'computer-preview:stop-all',
  stopAgent: 'computer-preview:stop-agent',
});

/** One-way channel transferring a local preview `MessagePort` to preload. */
export const PREVIEW_PORT_CHANNEL = 'computer-preview:port';
const PORT_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export const PREVIEW_CHANNELS = Object.freeze({
  open: 'computer-preview:open',
  openPort: 'computer-preview:open-port',
  getActive: 'computer-preview:get-active',
  getActiveAgents: 'computer-preview:get-active-agents',
  getActiveAgentScopes: 'computer-preview:get-active-agent-scopes',
  getAppIcon: 'computer-preview:get-app-icon',
  getFinalScreenshots: 'computer-preview:get-final-screenshots',
  dismissFinalScreenshots: 'computer-preview:dismiss-final-screenshots',
  clearConversationFinalScreenshots:
    'computer-preview:clear-conversation-final-screenshots',
  openFinishedApp: 'computer-preview:open-finished-app',
  getFgStageActive: 'computer:get-fg-stage-active',
  getFgStageSplitHeld: 'computer:get-fg-stage-split-held',
  getFgStageState: 'computer:get-fg-stage-state',
  exitFgStageSplit: 'computer:exit-fg-stage-split',
  answer: 'computer-preview:answer',
  renew: 'computer-preview:renew',
  close: 'computer-preview:close',
});

/**
 * Stop all / Stop agent for the Hub UI. With computer use off they resolve
 * as no-ops (nothing can run), so the Agents pane's Stop never errors.
 * Safe to call repeatedly as computer use toggles on and off live.
 */
export function registerComputerStopIpc(computerUseOn: boolean): void {
  ipcMain.removeHandler?.(STOP_CHANNELS.stopAll);
  ipcMain.removeHandler?.(STOP_CHANNELS.stopAgent);
  if (!computerUseOn) {
    ipcMain.handle(STOP_CHANNELS.stopAll, () => {});
    ipcMain.handle(STOP_CHANNELS.stopAgent, () => {});
    return;
  }
  ipcMain.handle(STOP_CHANNELS.stopAll, async (e) => {
    checkSender(e);
    await stopAllComputerAgents('Agents pane Stop');
  });
  ipcMain.handle(STOP_CHANNELS.stopAgent, (e, actorId: unknown) => {
    checkSender(e);
    if (!isActorId(actorId)) {
      throw new Error('computer preview: bad actor id');
    }
    stopComputerAgent(actorId);
  });
}

/** The failure for an open with no preview running. */
export function previewUnavailable(sidecarMissing: boolean): PreviewOpenError {
  return sidecarMissing
    ? {
        ok: false,
        error: {
          code: 'SIDECAR_MISSING',
          message: 'live preview unavailable: agy-desktop-rtc is not installed',
        },
      }
    : {
        ok: false,
        error: {
          code: 'UNAVAILABLE',
          message: 'computer preview is not available',
        },
      };
}

/** The failure for an open that threw (never SDP: an error message only). */
export function previewOpenFailed(err: unknown): PreviewOpenError {
  const message = (err instanceof Error ? err.message : String(err)).slice(
    0,
    200,
  );
  // DesktopHelper fails what waits on a child that never spawned this way.
  const code = /helper spawn error/.test(message)
    ? 'SPAWN_FAILED'
    : 'OPEN_FAILED';
  return { ok: false, error: { code, message } };
}

let previewIpcGeneration = 0;

function closeOwnedSessions(
  wcId: number,
  exceptSessionId?: string,
  targetPreview: PreviewController | undefined = computerPreview() as
    | PreviewController
    | undefined,
): void {
  for (const [sid, owner] of [...owners]) {
    if (owner === wcId && sid !== exceptSessionId) {
      owners.delete(sid);
      targetPreview?.close(sid);
    }
  }
}

function hookPreviewCloses(p: PreviewController): void {
  if (!hooked.has(p)) {
    hooked.add(p);
    // TTL expiry, PC/port failure, DataChannel close: forget the owner too.
    p.onClosed((sid) => owners.delete(sid));
  }
}

function watchViewer(wc: WebContents): void {
  const id = wc.id;
  if (watched.has(id)) {
    return;
  }
  const invalidateAndClose = (): void => {
    if (openSeqByWc.has(id)) {
      openSeqByWc.set(id, ++nextPreviewOpenSeq);
    }
    closeOwnedSessions(id);
  };
  const onStartNavigation = (details: {
    isMainFrame: boolean;
    isSameDocument?: boolean;
    url: string;
  }): void => {
    if (
      details.isMainFrame &&
      (details.isSameDocument === false || !isHubUiUrl(details.url))
    ) {
      invalidateAndClose();
    }
  };
  const onNavigate = (_event: unknown, url: string): void => {
    if (!isHubUiUrl(url)) {
      invalidateAndClose();
    }
  };
  const onRenderProcessGone = (): void => {
    invalidateAndClose();
  };
  const onDestroyed = (): void => {
    watched.delete(id);
    openSeqByWc.delete(id);
    closeOwnedSessions(id);
  };
  wc.once('destroyed', onDestroyed);
  wc.on?.('did-start-navigation', onStartNavigation);
  wc.on?.('did-navigate', onNavigate);
  wc.on?.('render-process-gone', onRenderProcessGone);
  watched.set(id, () => {
    if (!wc.isDestroyed()) {
      wc.removeListener?.('destroyed', onDestroyed);
      wc.removeListener?.('did-start-navigation', onStartNavigation);
      wc.removeListener?.('did-navigate', onNavigate);
      wc.removeListener?.('render-process-gone', onRenderProcessGone);
    }
  });
}

/**
 * Removes the live preview IPC handlers, closes any tracked preview sessions,
 * and detaches per-WebContents listeners.
 */
export function unregisterComputerPreviewIpc(): void {
  previewIpcGeneration++;
  for (const channel of Object.values(PREVIEW_CHANNELS)) {
    ipcMain.removeHandler?.(channel);
  }
  const p = computerPreview() as PreviewController | undefined;
  for (const sid of [...owners.keys()]) {
    owners.delete(sid);
    p?.close(sid);
  }
  for (const detach of watched.values()) {
    detach();
  }
  watched.clear();
  openSeqByWc.clear();
}

export function registerComputerPreviewIpc(): void {
  unregisterComputerPreviewIpc();
  ipcMain.handle(PREVIEW_CHANNELS.open, async (e) => {
    const wc = checkSender(e);
    const mine = previewIpcGeneration;
    const p = computerPreview() as PreviewController | undefined;
    if (!p) {
      return previewUnavailable(previewSidecarMissing());
    }
    if (p.openPort) {
      return previewUnavailable(false);
    }
    hookPreviewCloses(p);
    const wcId = wc.id;
    const openSeq = ++nextPreviewOpenSeq;
    openSeqByWc.set(wcId, openSeq);
    let offer: PreviewSessionOffer;
    try {
      offer = await p.open();
    } catch (err) {
      if (openSeqByWc.get(wcId) === openSeq && !watched.has(wcId)) {
        openSeqByWc.delete(wcId);
      }
      console.warn('[ComputerUse] preview open failed:', err);
      return previewOpenFailed(err);
    }
    if (mine !== previewIpcGeneration) {
      p.close(offer.sessionId);
      return previewUnavailable(previewSidecarMissing());
    }
    if (wc.isDestroyed()) {
      // The window went away while the offer was gathered.
      if (openSeqByWc.get(wcId) === openSeq) {
        openSeqByWc.delete(wcId);
      }
      p.close(offer.sessionId);
      throw new Error('computer preview: the window closed');
    }
    if (openSeqByWc.get(wcId) !== openSeq) {
      // A newer open from the same webContents superseded this gather (e.g.
      // rapid pane remount or task switch): close immediately so stale idle
      // `streams=[]` sessions never accumulate or displace the newer session.
      p.close(offer.sessionId);
      return previewOpenFailed(
        new Error('computer preview: superseded by a newer session'),
      );
    }
    // Retire any prior local session opened by the same Hub webContents (e.g.
    // pane remount/reconnect) so duplicate idle `streams=[]` sessions never stack.
    closeOwnedSessions(wcId, offer.sessionId, p);
    owners.set(offer.sessionId, wcId);
    watchViewer(wc);
    return { ok: true, ...offer };
  });

  ipcMain.handle(PREVIEW_CHANNELS.openPort, (e, request: unknown) => {
    const wc = checkSender(e);
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      throw new Error('computer preview: bad port request');
    }
    const rec = request as Record<string, unknown>;
    const token = rec['token'];
    if (typeof token !== 'string' || !PORT_TOKEN_RE.test(token)) {
      throw new Error('computer preview: bad port token');
    }
    const rawLevel = rec['maxH264Level'];
    const maxH264Level =
      typeof rawLevel === 'number' && Number.isInteger(rawLevel)
        ? rawLevel
        : undefined;
    const p = computerPreview() as PreviewController | undefined;
    if (!p || !p.openPort) {
      return previewUnavailable(false);
    }
    hookPreviewCloses(p);
    const wcId = wc.id;
    const openSeq = ++nextPreviewOpenSeq;
    openSeqByWc.set(wcId, openSeq);
    // Retire any prior session for this webContents before reserving a slot
    // so rapid reconnects never transiently exhaust MAX_SESSIONS.
    closeOwnedSessions(wcId, undefined, p);
    let port2: MessagePortMain | undefined;
    let localPort: LocalPreviewPort | undefined;
    let opened: PreviewSessionOffer;
    try {
      const channel = new MessageChannelMain();
      port2 = channel.port2;
      localPort = createLocalPreviewPort(channel.port1);
      opened = p.openPort(
        localPort,
        maxH264Level !== undefined ? { maxH264Level } : undefined,
      );
    } catch (err) {
      try {
        port2?.close();
      } catch {
        // ignore close failure during cleanup
      }
      localPort?.close();
      if (openSeqByWc.get(wcId) === openSeq && !watched.has(wcId)) {
        openSeqByWc.delete(wcId);
      }
      console.warn('[ComputerUse] preview port open failed:', err);
      return previewOpenFailed(err);
    }
    if (!port2 || wc.isDestroyed() || !isPreviewViewer(wc)) {
      try {
        port2?.close();
      } catch {
        // ignore close failure during cleanup
      }
      if (openSeqByWc.get(wcId) === openSeq && !watched.has(wcId)) {
        openSeqByWc.delete(wcId);
      }
      p.close(opened.sessionId);
      throw new Error('computer preview: the window closed');
    }
    try {
      wc.postMessage(
        PREVIEW_PORT_CHANNEL,
        { token, sessionId: opened.sessionId },
        [port2],
      );
    } catch (err) {
      try {
        port2.close();
      } catch {
        // ignore close failure during cleanup
      }
      if (openSeqByWc.get(wcId) === openSeq && !watched.has(wcId)) {
        openSeqByWc.delete(wcId);
      }
      p.close(opened.sessionId);
      return previewOpenFailed(err);
    }
    owners.set(opened.sessionId, wcId);
    watchViewer(wc);
    return { ok: true, ...opened };
  });

  ipcMain.handle(PREVIEW_CHANNELS.getActive, (e) => {
    checkSender(e);
    return previewAgentsActive();
  });
  ipcMain.handle(PREVIEW_CHANNELS.getActiveAgents, (e) => {
    checkSender(e);
    return previewActiveAgents();
  });
  ipcMain.handle(PREVIEW_CHANNELS.getActiveAgentScopes, (e) => {
    checkSender(e);
    return previewActiveAgentScopes();
  });

  const resolveSenderLocalHubWindow = (
    e: IpcMainInvokeEvent,
  ): BrowserWindow | null => {
    const wc = checkSender(e);
    const win = resolveHubWindowFromWebContents(wc) ?? null;
    if (!win) {
      return null;
    }
    const hubWc = getHubWebContents(win);
    if (!hubWc || hubWc !== wc) {
      return null;
    }
    return win;
  };

  ipcMain.handle(PREVIEW_CHANNELS.getFgStageActive, (e) => {
    const win = resolveSenderLocalHubWindow(e);
    return win ? isComputerFgStageActiveForWindow(win) : false;
  });
  ipcMain.handle(PREVIEW_CHANNELS.getFgStageSplitHeld, (e) => {
    const win = resolveSenderLocalHubWindow(e);
    return win ? isComputerFgStageSplitHeldForWindow(win) : false;
  });
  ipcMain.handle(PREVIEW_CHANNELS.getFgStageState, (e) => {
    const win = resolveSenderLocalHubWindow(e);
    return win
      ? getComputerFgStageStateForWindow(win)
      : { active: false, splitHeld: false, stageState: 'IDLE' };
  });
  ipcMain.handle(PREVIEW_CHANNELS.exitFgStageSplit, async (e) => {
    const win = resolveSenderLocalHubWindow(e);
    if (!win) {
      return false;
    }
    return exitComputerFgStageSplitForWindow(win);
  });
  ipcMain.handle(
    PREVIEW_CHANNELS.getAppIcon,
    async (e, bundleId: unknown) => {
      checkSender(e);
      if (!isValidAppIconBundleId(bundleId)) {
        return null;
      }
      return getComputerAppIcon(bundleId);
    },
  );
  ipcMain.handle(
    PREVIEW_CHANNELS.getFinalScreenshots,
    (e, rootConversationId: unknown) => {
      checkSender(e);
      if (!isFinalRootConversationId(rootConversationId)) {
        return [];
      }
      return getComputerFinalScreenshots(rootConversationId);
    },
  );
  ipcMain.handle(
    PREVIEW_CHANNELS.dismissFinalScreenshots,
    (e, rootConversationId: unknown, bundleId: unknown) => {
      checkSender(e);
      if (!isFinalRootConversationId(rootConversationId)) {
        return;
      }
      if (bundleId === undefined) {
        dismissComputerFinalScreenshots(rootConversationId);
        return;
      }
      if (isAppId(bundleId)) {
        dismissComputerFinalScreenshots(rootConversationId, bundleId);
      }
    },
  );
  ipcMain.handle(
    PREVIEW_CHANNELS.clearConversationFinalScreenshots,
    (e, rootConversationId: unknown) => {
      checkSender(e);
      if (!isFinalRootConversationId(rootConversationId)) {
        return;
      }
      clearConversationComputerFinalScreenshots(rootConversationId);
    },
  );
  ipcMain.handle(
    PREVIEW_CHANNELS.openFinishedApp,
    async (e, rootConversationId: unknown, bundleId: unknown) => {
      checkSender(e);
      if (
        !isFinalRootConversationId(rootConversationId) ||
        !isAppId(bundleId)
      ) {
        return { ok: false, reason: 'invalid_request' };
      }
      return openComputerFinishedApp(rootConversationId, bundleId);
    },
  );
  ipcMain.handle(
    PREVIEW_CHANNELS.answer,
    async (e, sessionId: unknown, sdp: unknown) => {
      const id = owned(e, sessionId);
      await preview().answer(id, sdp);
    },
  );
  ipcMain.handle(PREVIEW_CHANNELS.renew, (e, sessionId: unknown) => {
    const id = owned(e, sessionId);
    const ok = preview().renew(id);
    if (!ok) {
      owners.delete(id);
    }
    return ok;
  });
  ipcMain.handle(PREVIEW_CHANNELS.close, (e, sessionId: unknown) => {
    let id: string;
    try {
      id = owned(e, sessionId);
    } catch {
      return; // closing something unknown is a no-op
    }
    owners.delete(id);
    (computerPreview() as PreviewController | undefined)?.close(id);
  });
}
