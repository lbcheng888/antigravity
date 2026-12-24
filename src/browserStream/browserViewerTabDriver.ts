/**
 * Live-tab-gated per-tab CDP input, navigation, `STOP`, and `TakeControl`
 * driver for the `browser_viewer` actuator across RPCs and `'agy-browser'`
 * DataChannel messages.
 */
import { create } from '@bufbuild/protobuf';
import {
  type BrowserTabInfo,
  BrowserViewerControlAction,
  type BrowserViewerRequest_Control,
  type BrowserViewerResult,
  BrowserViewerResultSchema,
} from '../proto/browser_viewer_pb';
import {
  WcvBrowserRegistry,
  wcvBrowserRegistry,
} from '../wcvBrowserRegistry';
import {
  WCV_REMOTE_CONTROL_COMMAND_TIMEOUT_MS,
  dispatchWcvRemoteControlCommand,
} from '../wcvIpcHandlers';
import { wcvZOrderController } from '../wcvZOrderController';
import {
  type BrowserViewerSnapshotRegistryLike,
  type BrowserViewerTabEntryLike,
  BrowserViewerTabSnapshotController,
  browserViewerTabSnapshot,
  createBrowserViewerErrorResult,
} from './browserViewerTabSnapshot';
import {
  type CdpInputAction,
  type CdpKeyEventParams,
  type CdpMouseEventParams,
  isValidRootConversationId,
  parseConversationTabKey,
  toCdpInputAction,
  validateBrowserViewerNavigateUrl,
  validateProtoInputEvent,
} from './browserViewerUrlPolicy';
import {
  type CaptureInputEvent,
  parseCaptureViewerMessage,
} from './capturePage';

/** Maximum queued non-`'stop'` DataChannel messages per tab before dropping. */
export const MAX_TAB_INPUT_QUEUE_DEPTH = 64;

export interface RemoteControlCommandResultLike {
  ok: boolean;
  errorCode?: string;
  error?: string;
}

export interface BrowserViewerDriverControllerLike {
  navigate: (tabKey: string, url: string) => Promise<boolean>;
  navigateGuestHistory: (
    tabKey: string,
    direction: 'back' | 'forward',
  ) => void;
  dispatchMouseEvent: (
    tabKey: string,
    params: CdpMouseEventParams,
  ) => Promise<void>;
  dispatchKeyEvent: (
    tabKey: string,
    params: CdpKeyEventParams,
  ) => Promise<void>;
  insertText: (tabKey: string, text: string) => Promise<void>;
  focusHub?: (tabKey: string) => void;
  demote?: (tabKey: string, reason?: string) => void;
}

export interface BrowserViewerDriverSnapshotLike {
  hasBrowserHost: () => boolean;
  getLiveOwnedEntry: (tabKey: string) => BrowserViewerTabEntryLike | undefined;
  notifyTabStateSubscribers: (tabKey: string) => void;
  buildBrowserTabInfo: (
    entry: BrowserViewerTabEntryLike,
    rootConversationId: string,
  ) => BrowserTabInfo;
}

export interface BrowserViewerDriverCallOptions {
  isControlLeaseActive?: () => boolean;
}

export interface BrowserViewerTabDriverOptions {
  registry?: BrowserViewerSnapshotRegistryLike;
  snapshot?: BrowserViewerDriverSnapshotLike;
  controller?: BrowserViewerDriverControllerLike;
  isControlLeaseActive?: (tabKey: string) => boolean;
  dispatchRemoteControlStop?: (
    tabKey: string,
  ) => Promise<RemoteControlCommandResultLike>;
}

interface TabQueue {
  tail: Promise<void>;
  totalPending: number;
  dcQueued: number;
  dcStopQueued: boolean;
}

type ParsedControlOperation =
  | { kind: 'stop' }
  | { kind: 'history'; direction: 'back' | 'forward' }
  | { kind: 'reload' }
  | { kind: 'navigate'; url: string }
  | { kind: 'input'; action: CdpInputAction };

const LONE_SURROGATE_RE = /[\ud800-\udfff]/u;
const INVALID_REQ = 'ACTUATOR_ERROR_CODE_INVALID_REQUEST';
const errRes = createBrowserViewerErrorResult;

const hasLoneSurrogate = (v: string | undefined): boolean =>
  v !== undefined && LONE_SURROGATE_RE.test(v);

const matchesConversationTab = (rootId: string, tabKey: string): boolean =>
  isValidRootConversationId(rootId) &&
  parseConversationTabKey(tabKey)?.rootConversationId === rootId;

function isValidViewerInputEvent(event: CaptureInputEvent): boolean {
  if (event.kind === 'keydown') {
    return (
      !hasLoneSurrogate(event.key) &&
      !hasLoneSurrogate(event.code) &&
      !hasLoneSurrogate(event.text)
    );
  }
  if (event.kind === 'keyup') {
    return !hasLoneSurrogate(event.key) && !hasLoneSurrogate(event.code);
  }
  if (event.kind === 'paste') {
    return (
      event.text.length > 0 &&
      !event.text.includes('\0') &&
      !hasLoneSurrogate(event.text)
    );
  }
  return true;
}

function parseControlOperation(
  control: BrowserViewerRequest_Control,
): ParsedControlOperation | null {
  const noExtra = control.url === '' && control.inputEvent === undefined;
  switch (control.action) {
    case BrowserViewerControlAction.STOP:
      return noExtra ? { kind: 'stop' } : null;
    case BrowserViewerControlAction.BACK:
    case BrowserViewerControlAction.FORWARD:
      return noExtra
        ? {
            kind: 'history',
            direction:
              control.action === BrowserViewerControlAction.BACK
                ? 'back'
                : 'forward',
          }
        : null;
    case BrowserViewerControlAction.RELOAD:
      return noExtra ? { kind: 'reload' } : null;
    case BrowserViewerControlAction.NAVIGATE:
      return control.inputEvent === undefined &&
        typeof control.url === 'string' &&
        validateBrowserViewerNavigateUrl(control.url)
        ? { kind: 'navigate', url: control.url }
        : null;
    case BrowserViewerControlAction.INPUT_EVENT: {
      const parsed =
        control.url === '' ? validateProtoInputEvent(control.inputEvent) : null;
      return parsed ? { kind: 'input', action: toCdpInputAction(parsed) } : null;
    }
    default:
      return null;
  }
}

/**
 * Serializes per-tab navigation, CDP input, `STOP`, and `TakeControl`
 * operations on live conversation tabs without rehydrating evicted tabs.
 */
export class BrowserViewerTabDriver {
  private readonly queues = new Map<string, TabQueue>();
  private readonly registry: BrowserViewerSnapshotRegistryLike;
  private readonly snapshot: BrowserViewerDriverSnapshotLike;
  private readonly controller: BrowserViewerDriverControllerLike;
  private readonly isControlLeaseActive?: (tabKey: string) => boolean;
  private readonly dispatchRemoteControlStop: (
    tabKey: string,
  ) => Promise<RemoteControlCommandResultLike>;

  constructor(opts: BrowserViewerTabDriverOptions = {}) {
    const reg = opts.registry;
    this.registry =
      reg ??
      (wcvBrowserRegistry as unknown as BrowserViewerSnapshotRegistryLike);
    this.snapshot =
      opts.snapshot ??
      (reg instanceof WcvBrowserRegistry
        ? new BrowserViewerTabSnapshotController({ registry: reg })
        : browserViewerTabSnapshot);
    this.controller =
      opts.controller ??
      (wcvZOrderController as unknown as BrowserViewerDriverControllerLike);
    this.isControlLeaseActive = opts.isControlLeaseActive;
    const cReg =
      this.registry instanceof WcvBrowserRegistry ? this.registry : null;
    this.dispatchRemoteControlStop =
      opts.dispatchRemoteControlStop ??
      ((k) =>
        cReg
          ? dispatchWcvRemoteControlCommand(
              k,
              'STOP',
              cReg as Parameters<typeof dispatchWcvRemoteControlCommand>[2],
              WCV_REMOTE_CONTROL_COMMAND_TIMEOUT_MS,
            )
          : Promise.resolve({
              ok: false,
              errorCode: 'FAILED_PRECONDITION',
              error: 'Inactive',
            }));
  }

  private hasActiveControlLease(
    tabKey: string,
    callOpts?: BrowserViewerDriverCallOptions,
  ): boolean {
    if (this.isControlLeaseActive && !this.isControlLeaseActive(tabKey)) {
      return false;
    }
    return callOpts?.isControlLeaseActive
      ? callOpts.isControlLeaseActive()
      : true;
  }

  private getOrCreateQueue(tabKey: string): TabQueue {
    let q = this.queues.get(tabKey);
    if (!q) {
      q = {
        tail: Promise.resolve(),
        totalPending: 0,
        dcQueued: 0,
        dcStopQueued: false,
      };
      this.queues.set(tabKey, q);
    }
    return q;
  }

  private enqueueTabTask<T>(
    tabKey: string,
    queue: TabQueue,
    task: () => Promise<T>,
  ): Promise<T> {
    queue.totalPending += 1;
    const prevTail = queue.tail;
    const run = (async () => {
      await prevTail;
      try {
        return await task();
      } finally {
        queue.totalPending -= 1;
        if (queue.totalPending === 0 && this.queues.get(tabKey) === queue) {
          this.queues.delete(tabKey);
        }
      }
    })();
    queue.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private tabGoneOrFailed(
    tabId: string,
    goneMsg: string,
    failMsg: string,
  ): BrowserViewerResult {
    return !this.snapshot.getLiveOwnedEntry(tabId)
      ? errRes('TAB_NOT_FOUND', goneMsg)
      : errRes('FAILED_PRECONDITION', failMsg);
  }

  private async runStopAndNotify(
    tabId: string,
  ): Promise<BrowserViewerResult | null> {
    let stopRes: RemoteControlCommandResultLike;
    try {
      stopRes = await this.dispatchRemoteControlStop(tabId);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Failed to stop agent browser';
      stopRes = { ok: false, errorCode: 'FAILED_PRECONDITION', error: msg };
    }
    this.snapshot.notifyTabStateSubscribers(tabId);
    return stopRes.ok
      ? null
      : this.tabGoneOrFailed(
          tabId,
          'Browser tab closed while stopping agent',
          stopRes.error || 'Failed to stop agent browser',
        );
  }

  private async dispatchInputAction(
    tabKey: string,
    action: CdpInputAction,
  ): Promise<void> {
    if (action.type === 'history') {
      this.controller.navigateGuestHistory(tabKey, action.direction);
    } else if (action.type === 'mouse') {
      await this.controller.dispatchMouseEvent(tabKey, action.params);
    } else if (action.type === 'key') {
      await this.controller.dispatchKeyEvent(tabKey, action.params);
    } else if (action.type === 'paste') {
      await this.controller.insertText(tabKey, action.text);
    }
  }

  private async executeControlOperation(
    tabId: string,
    entry: BrowserViewerTabEntryLike,
    op: ParsedControlOperation,
  ): Promise<BrowserViewerResult | null> {
    switch (op.kind) {
      case 'stop':
        return this.runStopAndNotify(tabId);
      case 'navigate':
        return (await this.controller.navigate(tabId, op.url))
          ? null
          : this.tabGoneOrFailed(
              tabId,
              'Browser tab closed while navigating',
              'Navigation rejected',
            );
      case 'history':
        this.controller.navigateGuestHistory(tabId, op.direction);
        return null;
      case 'reload':
        entry.view.webContents.reload?.();
        return null;
      case 'input':
        await this.dispatchInputAction(tabId, op.action);
        return null;
    }
  }

  /**
   * Acquires remote control readiness on `tabId` by stopping/disowning any
   * active agent ownership (`USER_TAKEOVER`) and demoting local Hub elevation.
   */
  async takeControlTab(
    rootConversationId: string,
    tabId: string,
    onAcquired?: (tab: BrowserTabInfo) => Promise<BrowserViewerResult>,
  ): Promise<BrowserViewerResult> {
    if (
      typeof tabId !== 'string' ||
      !matchesConversationTab(rootConversationId, tabId)
    ) {
      return errRes(INVALID_REQ, 'Invalid takeControlTab request');
    }
    if (!this.snapshot.hasBrowserHost()) {
      return errRes('FAILED_PRECONDITION', 'No open local browser host');
    }
    const queue = this.getOrCreateQueue(tabId);
    return this.enqueueTabTask(tabId, queue, async () => {
      try {
        return await this.registry.withOperationPin(tabId, async () => {
          const entry = this.snapshot.getLiveOwnedEntry(tabId);
          if (!entry) {
            return errRes('TAB_NOT_FOUND', 'Browser tab not found');
          }
          const needsStop =
            Boolean(entry.isAgentStepActive) ||
            Boolean(this.registry.isGuestAgentOwned?.(entry.webContentsId));
          if (needsStop) {
            const stopErr = await this.runStopAndNotify(tabId);
            if (stopErr) {
              return stopErr;
            }
          }
          const postEntry = this.snapshot.getLiveOwnedEntry(tabId);
          if (!postEntry) {
            return errRes('TAB_NOT_FOUND', 'Browser tab closed during takeControl');
          }
          if (postEntry.isAgentStepActive) {
            return errRes(
              'FAILED_PRECONDITION',
              'Tab remains under active agent control',
            );
          }
          this.controller.focusHub?.(tabId);
          this.controller.demote?.(tabId, 'remote-control');
          const tab = this.snapshot.buildBrowserTabInfo(
            postEntry,
            rootConversationId,
          );
          return onAcquired
            ? await onAcquired(tab)
            : create(BrowserViewerResultSchema, { tab });
        });
      } catch (err) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Take control failed';
        return this.tabGoneOrFailed(
          tabId,
          'Browser tab closed during takeControl',
          msg,
        );
      }
    });
  }

  /** Executes a `control_tab` RPC operation on a live conversation tab. */
  async controlTab(
    rootConversationId: string,
    control: BrowserViewerRequest_Control,
    callOpts?: BrowserViewerDriverCallOptions,
  ): Promise<BrowserViewerResult> {
    if (
      !control ||
      typeof control !== 'object' ||
      typeof control.tabId !== 'string' ||
      !matchesConversationTab(rootConversationId, control.tabId)
    ) {
      return errRes(INVALID_REQ, 'Invalid controlTab request');
    }
    const op = parseControlOperation(control);
    if (!op) {
      return errRes(INVALID_REQ, 'Invalid controlTab action or fields');
    }
    if (!this.snapshot.hasBrowserHost()) {
      return errRes('FAILED_PRECONDITION', 'No open local browser host');
    }
    const { tabId } = control;
    const queue = this.getOrCreateQueue(tabId);
    return this.enqueueTabTask(tabId, queue, async () => {
      try {
        return await this.registry.withOperationPin(tabId, async () => {
          const entry = this.snapshot.getLiveOwnedEntry(tabId);
          if (!entry) {
            return errRes('TAB_NOT_FOUND', 'Browser tab not found');
          }
          if (op.kind !== 'stop') {
            if (!this.hasActiveControlLease(tabId, callOpts)) {
              return errRes('CONTROL_REQUIRED', 'Active control lease required');
            }
            if (entry.isAgentStepActive) {
              return errRes(
                'FAILED_PRECONDITION',
                'Tab is under active agent control; stop the agent first',
              );
            }
          }
          const actionErr = await this.executeControlOperation(tabId, entry, op);
          if (actionErr) {
            return actionErr;
          }
          const postEntry = this.snapshot.getLiveOwnedEntry(tabId);
          if (!postEntry) {
            return errRes(
              'TAB_NOT_FOUND',
              'Browser tab closed during control action',
            );
          }
          return create(BrowserViewerResultSchema, {
            tab: this.snapshot.buildBrowserTabInfo(
              postEntry,
              rootConversationId,
            ),
          });
        });
      } catch (err) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Browser control action failed';
        return this.tabGoneOrFailed(
          tabId,
          'Browser tab closed during control action',
          msg,
        );
      }
    });
  }

  /**
   * Validates and executes a viewer DataChannel message on a live conversation
   * tab's FIFO queue, coalescing `'stop'` frames and bounding queue depth.
   */
  async handleViewerMessage(
    rootConversationId: string,
    tabKey: string,
    message: unknown,
    callOpts?: BrowserViewerDriverCallOptions,
  ): Promise<void> {
    if (
      typeof tabKey !== 'string' ||
      !matchesConversationTab(rootConversationId, tabKey) ||
      !message ||
      typeof message !== 'object'
    ) {
      return;
    }
    let rawJson: string | undefined;
    try {
      rawJson = JSON.stringify(message);
    } catch {
      return;
    }
    const normalized =
      typeof rawJson === 'string' ? parseCaptureViewerMessage(rawJson) : null;
    const validMsg =
      normalized !== null &&
      (normalized.type === 'navigate'
        ? validateBrowserViewerNavigateUrl(normalized.url)
        : normalized.type === 'input_event'
          ? isValidViewerInputEvent(normalized.event)
          : true);
    if (!normalized || !validMsg || !this.snapshot.hasBrowserHost()) {
      return;
    }
    const liveEntry = this.snapshot.getLiveOwnedEntry(tabKey);
    if (!liveEntry) {
      return;
    }
    if (normalized.type === 'stop') {
      const existingQueue = this.queues.get(tabKey);
      if (existingQueue?.dcStopQueued) {
        return;
      }
      const queue = existingQueue ?? this.getOrCreateQueue(tabKey);
      queue.dcStopQueued = true;
      await this.enqueueTabTask(tabKey, queue, async () => {
        queue.dcStopQueued = false;
        try {
          await this.registry.withOperationPin(tabKey, async () => {
            if (!this.snapshot.getLiveOwnedEntry(tabKey)) {
              return;
            }
            try {
              await this.dispatchRemoteControlStop(tabKey);
            } finally {
              this.snapshot.notifyTabStateSubscribers(tabKey);
            }
          });
        } catch {
          // Isolate DataChannel task errors so subsequent queued operations continue.
        }
      });
      return;
    }
    if (
      liveEntry.isAgentStepActive ||
      !this.hasActiveControlLease(tabKey, callOpts)
    ) {
      return;
    }
    const existingQueue = this.queues.get(tabKey);
    if (existingQueue && existingQueue.dcQueued >= MAX_TAB_INPUT_QUEUE_DEPTH) {
      return;
    }
    const queue = existingQueue ?? this.getOrCreateQueue(tabKey);
    queue.dcQueued += 1;
    await this.enqueueTabTask(tabKey, queue, async () => {
      queue.dcQueued -= 1;
      try {
        await this.registry.withOperationPin(tabKey, async () => {
          const entry = this.snapshot.getLiveOwnedEntry(tabKey);
          if (
            !entry ||
            Boolean(entry.isAgentStepActive) ||
            !this.hasActiveControlLease(tabKey, callOpts)
          ) {
            return;
          }
          if (normalized.type === 'navigate') {
            await this.controller.navigate(tabKey, normalized.url);
          } else if (
            normalized.type === 'back' ||
            normalized.type === 'forward'
          ) {
            this.controller.navigateGuestHistory(tabKey, normalized.type);
          } else if (normalized.type === 'reload') {
            entry.view.webContents.reload?.();
          } else if (normalized.type === 'input_event') {
            await this.dispatchInputAction(
              tabKey,
              toCdpInputAction(normalized.event),
            );
          }
        });
      } catch {
        // Isolate DataChannel task errors so subsequent queued operations continue.
      }
    });
  }
}

export const browserViewerTabDriver = new BrowserViewerTabDriver();
