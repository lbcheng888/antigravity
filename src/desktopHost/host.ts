/**
 * The desktop host: everything a machine needs to serve the `computer`
 * actuator and its live preview, with no Electron:
 *
 * - the helper supervisor (DesktopHelper, with the fd 3 frame pipe when the
 *   preview is on) and the unified surface (Layer 3): DesktopHelperDriver,
 *   configured by a frozen DesktopHostPlatformConfig;
 * - Layer 2 (`registerComputerActuator`) on a Layer 1 ActuatorClient;
 * - the kill switch and the user's Stop (it ends the turn; nothing is kept);
 * - the preview (P3-1): PreviewManager (helper streams for what the agents
 *   work in) feeding RtcSender (WebRTC to viewers, loopback only).
 *
 * The Hub embeds it (src/computer/index.ts adds the Electron lifecycle);
 * `main.ts` runs it headless.
 */

import {
  OccludedFreezePolicy,
  ScriptRunner,
  registerComputerActuator,
} from '../computerActuator';
import {
  DesktopHelper,
  type HelperGrants,
} from '../computer/desktopHelper';
import {
  DesktopHelperDriver,
  MACOS_DRIVER_PROFILE,
  WINDOWS_DRIVER_PROFILE,
  boundsOf,
  windowIdOf,
} from '../computer/desktopHelperDriver';
import {
  KILL_SWITCH_POLL_MS,
  confinementCap,
  killSwitchEngaged,
} from './config';
import { ActivityThrottle } from './activityThrottle';
import {
  scriptSandboxVerified,
  type ScriptSelftestRunner,
} from './scriptSelftest';
import { AgentColors } from './colors';
import {
  PreviewManager,
  type PreviewStream,
  type PreviewTarget,
} from './previewManager';
import { Takeovers } from './takeovers';
import { FG_STAGE_EXIT_BUDGET_MS } from '../computer/fgStage';
import {
  AppLockSync,
  appLocksFor,
  fgScreenIndicatorFor,
  fgStageFor,
  handleAppLockTakeover,
  type FgStageControllerLike,
} from './appLock';
import { AgentColorSync } from './agentCursor';
import {
  DEFAULT_VIDEO_SLOTS,
  REDACT_STARTING,
  clampVideoSlots,
} from './protocol';
import { appIdKey, isAppId, normalizeAppId } from '../computer/appIdCodec';
import { ComputerDriverError } from '../computerActuator/driver';
import {
  FINAL_SCREENSHOTS_ALL_ROOTS,
  FINAL_SCREENSHOT_LONG_EDGE_PX,
  FINAL_SCREENSHOT_RELEASE_BUDGET_MS,
  FINAL_SCREENSHOT_TIMEOUT_MS,
  FinalScreenshotStore,
  MAX_CONCURRENT_FINAL_CAPTURES,
  MAX_FINAL_APPS_PER_CONVERSATION,
  MAX_QUEUED_FINAL_CAPTURES,
  MAX_SUPPRESSED_BUNDLE_BATCH,
  finalScreenshotFromHelperReply,
  isAllowedByPolicyArgs,
  isEligibleFinalBundleId,
  isFinalRootConversationId,
  isSuppressionRefusal,
  type FinalAppScreenshot,
  type FinalScreenshotOutcome,
  type FinalScreenshotsUpdate,
} from './finalScreenshots';
import { PairingStore } from './pairing';
import {
  RtcSender,
  type LocalPreviewPort,
  type OpenLocalOffer,
  type OpenLocalPortResult,
  type RtcTransport,
  type ViewerControlMessage,
} from './rtcSender';
import type { ActuatorClient } from '../vendor/actuator';
import {
  ComputerViewerHandler,
  type ViewerActuatorClient,
} from './viewerHandler';
import { SidecarRtcTransport } from './rtcTransport';

export type FocusWindowsHubWindowResult = 'ok' | 'fenced' | 'skipped';

export type RaiseHubWindowFn = (
  helper: DesktopHelper,
  windowId?: unknown
) => Promise<FocusWindowsHubWindowResult>;

export interface DriverProfileLike {
  readonly unimplementedOps: ReadonlyMap<string, unknown>;
  readonly [key: string]: unknown;
}

export interface DesktopHostPlatformConfig {
  readonly driverProfile: DriverProfileLike;
  readonly supportsScriptPath: boolean;
  readonly focusAppOnLockTakeover: boolean;
  readonly raiseHubWindow?: RaiseHubWindowFn;
}

export interface HostBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HostAgentActor {
  id: string;
  label?: string;
  colorIndex?: number;
  [key: string]: unknown;
}

export interface HostAgentState {
  actor: HostAgentActor;
  rootConversationId: string;
  stopped: boolean;
  paused?: boolean;
  foreground?: boolean;
  foregroundSession?: boolean;
  foregroundBundleId?: string;
  mode?: string;
  lockedApps?: readonly string[];
  lastActivityMs?: number;
  appName?: string;
  userInControl?: boolean;
  takenOverBy?: string;
  [key: string]: unknown;
}

export interface HostPauseState {
  paused: boolean;
  pauseCause?: string;
  agentActive?: boolean;
}

export interface HostState {
  connected: boolean;
  paused: boolean;
  pauseCause?: string;
  agentActive?: boolean;
  mode?: string;
  appName?: string;
  agents: HostAgentState[];
  [key: string]: unknown;
}

export interface HostActivity {
  actor: HostAgentActor;
  rootConversationId: string;
  kind: string;
  mode: 'foreground' | 'background';
  ok: boolean;
  appId?: string;
  bounds?: HostBounds;
  point?: { x: number; y: number };
  phase?: 'start' | 'end';
  travelMs?: number;
  pressMs?: number;
  [key: string]: unknown;
}

export interface HostScriptRunner {
  available?(): boolean;
  run(source: string, opts: unknown): Promise<unknown>;
}

export interface HostFeatureToggle {
  enabled(): boolean;
}

export interface FgStageSnapshotLike {
  readonly stageState: string;
  readonly splitHeld?: boolean;
}

export interface FgStageColocateReportLike {
  readonly skippedReason?: string;
  readonly repaired?: boolean;
}

export interface HostFgStageController extends FgStageControllerLike {
  getState?(): FgStageSnapshotLike;
  setUserExitFocusDeferred?(deferred: boolean): void;
  flushUserExitFocus?(shouldFocusHub: boolean): void;
  canDirectMoveSpace?(): boolean;
  armCrossSpaceCarry?(): boolean;
  colocateToActiveSpace?(opts: {
    bundleId: string;
    targetWindowId: number;
    hubWindowId: number;
    hubDisplayId: number;
    targetDisplayId: number;
    expiresAtMs: number;
    activeSpaceId?: number;
    activeSpaceFullscreen?: boolean;
    hubSpaceIds?: number[];
    targetSpaceIds?: number[];
    hubOnScreen?: boolean;
    targetOnScreen?: boolean;
  }): FgStageColocateReportLike;
  raiseZOrder?(opts: { hubWindowId: number; expiresAtMs: number }): void;
}

export interface HostFgStageOption extends HostFeatureToggle {
  controller?: HostFgStageController;
}

export interface HostAppPolicyEntry {
  bundleId: string;
  policy: string;
}

export interface HostPoliciesEvaluatedInfo {
  alwaysBundles: Iterable<string>;
  blockedBundles?: Iterable<string>;
  revokedBundles: Iterable<string>;
  globalRevoke?: boolean;
}

export interface HostAppPolicyOption {
  entries(): HostAppPolicyEntry[];
  onPoliciesEvaluated?(info: HostPoliciesEvaluatedInfo): void;
  [key: string]: unknown;
}

export interface HostPreviewOptions {
  transport?: RtcTransport;
  rtcPath?: string;
  localPort?: boolean;
  maxSlots?: number;
  maxFps?: number;
  maxLongEdgePx?: number;
}

export interface HostRemoteViewOptions {
  desktopLabel: string;
  pairingFile: string;
}

export interface DesktopHostOptions {
  client: ActuatorClient & ViewerActuatorClient;
  clientName?: string;
  actuatorId: string;
  helperPath: string;
  helperArgs?: string[];
  helperEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  hostPlatform?: DesktopHostPlatformConfig;
  idleProbe?: unknown;
  onHelperGrants?: (grants: HelperGrants) => void;
  bgInput?: HostFeatureToggle;
  bgPermissive?: HostFeatureToggle;
  bgPassthrough?: HostFeatureToggle;
  fgStage?: HostFgStageOption;
  fgScreenIndicator?: HostFeatureToggle;
  scriptPath?: string;
  scriptRunner?: HostScriptRunner;
  scriptTimeoutMs?: number;
  scriptSelftest?: ScriptSelftestRunner;
  confirmation?: Record<string, unknown>;
  appPolicy?: HostAppPolicyOption;
  axDiff?: unknown;
  preview?: HostPreviewOptions;
  remoteView?: HostRemoteViewOptions;
  killSwitch?: () => boolean;
  maxConfinementVersion?: () => number;
  onAgentActivity?: (activity: HostActivity) => void;
  onState?: (state: HostState) => void;
  onStopAll?: (info: { stoppedAgents: number; source: string }) => void;
  onFinalScreenshots?: (update: FinalScreenshotsUpdate) => void;
  onBrowserDenied?: (event: unknown) => void;
  onRootTurnIdle?: (rootConversationId: string) => void;
  log?: (msg: string) => void;
}

export interface HostPreviewHandle {
  open(): Promise<OpenLocalOffer>;
  openPort?(
    port: LocalPreviewPort,
    opts?: { maxH264Level?: number }
  ): OpenLocalPortResult;
  answer(sessionId: string, sdp: string): Promise<void>;
  renew(sessionId: string): boolean;
  close(sessionId: string): void;
  onClosed(cb: (sessionId: string) => void): () => void;
}

export type OpenFinishedAppResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'unavailable'
        | 'invalid_request'
        | 'denied'
        | 'screen_locked'
        | 'not_controlled'
        | 'not_running';
    };

export interface DesktopHostRegistration {
  setEnabled(on: boolean): unknown;
  stop(detail?: string): Promise<unknown>;
  resume(): Promise<unknown>;
  stopAgent(actorId: string): void;
  pauseAgent?(actorId: string): void;
  takeOverAgent?(actorId: string): void;
  resumeAgent(actorId: string): Promise<unknown>;
  releaseForeground?(): Promise<unknown>;
  hasForegroundControl?(): boolean;
  onScreenLocked?(): void;
  refreshHello(): Promise<unknown>;
  dispose(): Promise<unknown>;
}

export interface DesktopHost {
  registration: DesktopHostRegistration;
  helper: DesktopHelper;
  driver: DesktopHelperDriver;
  occludedFreezePolicy: OccludedFreezePolicy;
  preview: HostPreviewHandle | undefined;
  stopAgent(actorId: string): void;
  takeOver(actorId: string): void;
  handBack(actorId: string): Promise<void>;
  stopAll(detail?: string, source?: string): Promise<void>;
  resume(): Promise<void>;
  revokeViewerDevice(deviceId: string): boolean;
  setScreenLocked(locked: boolean): void;
  isScreenLocked(): boolean;
  shouldFocusOnAttention?(): boolean | Promise<boolean>;
  focusHub?(windowId?: unknown): Promise<boolean>;
  syncAppLocks(): void;
  exitFgStageSplit(reason?: string): Promise<boolean>;
  getFinalScreenshots(rootConversationId: string): FinalAppScreenshot[];
  dismissFinalScreenshots(rootConversationId: string, bundleId?: string): void;
  clearConversationFinalScreenshots(rootConversationId: string): void;
  syncFinalScreenshotPolicies(): void;
  openFinishedApp(
    rootConversationId: string,
    bundleId: string
  ): Promise<OpenFinishedAppResult>;
  stop(): Promise<void>;
}

interface HeldFgStageState {
  bundleId?: string;
  ownerRootConversationId?: string;
  stickyOverride?: boolean;
  stickyPrevFgBundle?: string;
  takeoverPaused?: boolean;
}

interface StickyEnteringStage {
  bundleId: string;
  ownerRootConversationId?: string;
  actorId?: string;
  onEnterCommitted?: () => void;
}

interface FgStageExitFocusRequest {
  takeoverEpoch: number;
  actorTakeoverEpoch: number;
  screenLockEpoch: number;
}

/** Helper focus_hub budget (1500 ms activate + 1000 ms restore + headroom). */
const FOCUS_HUB_TIMEOUT_MS = 3000;

/**
 * Best-effort navigation-only lift of a verified Hub window via the Windows
 * helper's `focus_hub` op; never spawns, kills, or throws.
 */
export async function focusWindowsHubWindow(
  helper: DesktopHelper,
  windowId?: unknown
): Promise<FocusWindowsHubWindowResult> {
  if (helper.running === false) {
    return 'skipped';
  }
  const raw = windowIdOf(windowId);
  const args: Record<string, unknown> =
    raw && raw <= 0xffffffff ? { window_id: raw } : {};
  try {
    const r = await helper.call('focus_hub', args, FOCUS_HUB_TIMEOUT_MS, {
      softTimeout: true,
      onlyIfRunning: true,
    });
    if (r.ok) {
      return r['focused'] === true ? 'ok' : 'skipped';
    }
    return r.error_code === 'USER_TAKEOVER' ? 'fenced' : 'skipped';
  } catch {
    return 'skipped';
  }
}

/** Default host platform config for macOS (and non-win32 platforms). */
export const MACOS_HOST_PLATFORM: DesktopHostPlatformConfig = Object.freeze({
  driverProfile: MACOS_DRIVER_PROFILE,
  supportsScriptPath: true,
  focusAppOnLockTakeover: true,
});

/** Default host platform config for Windows. */
export const WINDOWS_HOST_PLATFORM: DesktopHostPlatformConfig = Object.freeze({
  driverProfile: WINDOWS_DRIVER_PROFILE,
  supportsScriptPath: false,
  focusAppOnLockTakeover: false,
  raiseHubWindow: focusWindowsHubWindow,
});

/**
 * Rejects host options unsupported by `hp` before spawning the helper, so a
 * wiring bug fails fast instead of running a feature half-on.
 */
function assertHostPlatformOptions(
  o: DesktopHostOptions,
  hp: DesktopHostPlatformConfig
): void {
  const unimpl = hp.driverProfile.unimplementedOps;
  const unsupported = [
    o.remoteView && unimpl.has('pairing_prompt') ? 'remote viewing' : '',
    o.scriptPath && !hp.supportsScriptPath ? 'script mode' : '',
    o.appPolicy &&
    (unimpl.has('code_identity') ||
      unimpl.has('resolve_app') ||
      unimpl.has('bind_app_blocked_ids'))
      ? 'app policies'
      : '',
    o.bgPermissive && unimpl.has('bg_permissive')
      ? 'permissive background input'
      : '',
  ].filter(Boolean);
  if (unsupported.length) {
    throw new Error(
      `this desktop host does not support ${unsupported.join(', ')}`
    );
  }
}

/**
 * Script mode's runner: a fresh ScriptRunner (one sandboxed child) per
 * script. Logs only the runner's content-free fields (lengths, codes, a
 * sha256 prefix; never source, text or values). `available` gates it (the
 * sandbox selftest); by default it always is.
 */
export function scriptRunnerFor(
  binaryPath: string,
  log: (msg: string) => void,
  available?: () => boolean
): HostScriptRunner {
  return {
    ...(available ? { available } : {}),
    run: (source, o) =>
      new ScriptRunner({
        binaryPath,
        log: (event: string, fields: Record<string, unknown>) =>
          log(
            `[ComputerUse] ${event} ${Object.entries(fields)
              .map(([k, v]) => `${k}=${String(v)}`)
              .join(' ')}`
          ),
      }).run(source as string, o as never),
  };
}

/**
 * A pause that must end the previews like the user's Stop: Layer 2 names a
 * cause other than a takeover (USER_STOP from the LS, the LS fence;
 * rt-security P3-SEC-UC-3). Without a cause (older Layer 2) a pause reads
 * as a takeover.
 */
export function stopLikePause(s: HostPauseState): boolean {
  return (
    s.paused && s.pauseCause !== undefined && s.pauseCause !== 'user_takeover'
  );
}

/**
 * A Stop or takeover (from anywhere: Stop all, the agent UI, real input)
 * ends the tile takeovers too: the handler ends their per-agent pauses with
 * the turn.
 */
export function endsTileTakeovers(s: { paused: boolean }): boolean {
  return s.paused;
}

/**
 * The user's Stop ends the previews until the LS hands out new agent work
 * (a request or an active lease). The fence lifts right after a Stop (no
 * pause is kept), which alone must not bring the previews back.
 */
export function endsUserStop(s: {
  agentActive?: boolean;
  paused: boolean;
}): boolean {
  return Boolean(s.agentActive && !s.paused);
}

/**
 * The log line for a helper focus guard event (focus_restored,
 * activation_unexplained): app ids, reason and outcome only. A restore is
 * only requested (activate()); whether it landed is not confirmed.
 */
export function focusEventLine(
  m: Record<string, unknown>
): string | undefined {
  const s = (k: string): string => {
    const v = m[k];
    return typeof v === 'string' ? v.slice(0, 256) : '';
  };
  if (m['event'] === 'focus_restored') {
    return `[DesktopHost] focus_restored reason=${s('reason')} app=${s('app_id')} restored=${s('restored_bundle_id')} restore_requested=${m['restore_requested'] === true}`;
  }
  if (m['event'] === 'activation_unexplained') {
    return `[DesktopHost] activation_unexplained app=${s('app_id')} actor=${s('actor_tag')} restore_requested=${m['restore_requested'] === true} focus_guard=${s('focus_guard')} window=${s('window')} skip=${s('skip_reason')}`;
  }
  return undefined;
}

const TYPING_OPS = new Set([
  'ax_set_value',
  'ax_key',
  'ax_type',
  'type',
  'key',
]);

/**
 * The activity of a helper `typing` event: caret progress (`ax_set_value`) or
 * live keyboard typing (`type`, `key`, `ax_key`) of a running agent of the
 * lease. Never carries text content. Undefined for an unknown, stopped, or
 * paused agent, or a malformed event.
 */
export function typingActivity(
  m: Record<string, unknown>,
  agents: readonly HostAgentState[],
  opts?: { displayStream?: boolean }
): HostActivity | undefined {
  const id = m['actor_id'];
  const agent =
    typeof id === 'string' && id
      ? agents.find((x) => x.actor.id === id && !x.stopped && !x.paused)
      : undefined;
  if (!agent) {
    return undefined;
  }
  const rawOp = m['op'];
  let kind: string;
  if (rawOp === undefined) {
    kind = 'ax_set_value';
  } else if (typeof rawOp === 'string' && TYPING_OPS.has(rawOp)) {
    kind = rawOp;
  } else {
    return undefined;
  }
  const bounds = boundsOf(m['bounds']);
  // Legacy ax_set_value caret chunks require valid bounds; type/key/ax_key
  // may omit bounds when the focused element has no AX frame (stays at parked cursor).
  if (kind === 'ax_set_value' && !bounds) {
    return undefined;
  }
  const mode: 'foreground' | 'background' =
    kind === 'type' || kind === 'key' ? 'foreground' : 'background';
  const a: HostActivity = {
    actor: agent.actor,
    rootConversationId: agent.rootConversationId,
    kind,
    mode,
    ok: true,
    ...(bounds ? { bounds } : {}),
  };
  const app = m['bundle_id'];
  // Mirror cursorStartActivity: display-mode liveview streams have empty appId
  // on the preview tile, so omit appId on foreground typing events when streaming a display.
  if (
    typeof app === 'string' &&
    app &&
    !(opts?.displayStream && mode === 'foreground')
  ) {
    a.appId = app;
  }
  return a;
}

/**
 * Kinds accepted by AUIT liveview `model.ts` `INTENTS` for pre-action
 * `cursor_start` (cl/1033440212) and live `cursor_step` updates. Excludes
 * `ax_set_value` (progressive typing chunks + 2-pt insertion carets stay
 * unphased).
 */
const CURSOR_START_KINDS = new Set([
  'ax_press',
  'click',
  'click_ref',
  'double_click',
  'triple_click',
  'right_click',
  'middle_click',
  'ax_select',
  'ax_key',
  'ax_scroll',
  'scroll',
  'move',
  'drag',
  'pointer',
]);

/** Caps mirroring AUIT `model.ts` `MAX_TRAVEL_MS` / `MAX_PRESS_MS`. */
const CURSOR_START_MAX_TRAVEL_MS = 2000;
const CURSOR_START_MAX_PRESS_MS = 1500;

/**
 * Pure: whether a foreground `cursor_start` for `actorId` targeting `rawAppId`
 * renders on a `display`-mode stream (empty `appId`/`bundleId` on the tile)
 * rather than a matching `window`-mode stream.
 */
export function isDisplayStreamForCursorStart(
  actorId: string,
  rawAppId: string | undefined,
  streams: readonly Pick<PreviewStream, 'mode' | 'state' | 'bundleId' | 'appId' | 'actorId'>[],
  previewTargets: readonly Pick<PreviewTarget, 'mode' | 'appId' | 'actorId'>[]
): boolean {
  if (!actorId) {
    return false;
  }
  const app = (rawAppId ?? '').toLowerCase();
  const hasWindowStream =
    !!app &&
    streams.some(
      (st) =>
        st.mode === 'window' &&
        st.state !== 'ended' &&
        (st.bundleId.toLowerCase() === app || st.appId.toLowerCase() === app)
    );
  if (hasWindowStream) {
    return false;
  }
  if (
    streams.some(
      (st) =>
        st.mode === 'display' && st.state !== 'ended' && st.actorId === actorId
    )
  ) {
    return true;
  }
  const hasWindowTarget =
    !!app &&
    previewTargets.some(
      (t) => t.mode === 'window' && t.appId.toLowerCase() === app
    );
  return (
    !hasWindowTarget &&
    previewTargets.some((t) => t.mode === 'display' && t.actorId === actorId)
  );
}

/**
 * The activity of a helper `cursor_start` event (paired with AUIT
 * cl/1033440212): emitted right as cursor-first travel begins BEFORE the
 * action executes so liveview glides and presses ahead of the video frame.
 *
 * Matches cl/1033440212's contract:
 * - Drops stopped or paused agents (matching `ComputerActuatorHandler`'s
 *   `phase: 'end'` suppression).
 * - Maps helper `"window_click"` to `"click"` (matching `phase: 'end'`).
 * - Excludes `"ax_set_value"` (kept unphased).
 * - Includes `"drag"` (`cursor_start` at `from`, followed by `cursor_step` updates).
 * - Foreground `cursor_start` without an `app_id` — or when the actor is on a
 *   `display`-mode stream — emits `kind: 'pointer'` with `appId` omitted so
 *   AUIT matches `stream.actorId` and never inherits a stale previous `appId`
 *   across a cross-app switch (`model.ts:800,1319`), while preserving `pressMs`
 *   so clicks still animate their press ripple (`model.ts:983`).
 */
function cursorPhaseActivity(
  m: Record<string, unknown>,
  agents: readonly HostAgentState[],
  phase: 'start' | 'end',
  opts?: { displayStream?: boolean }
): HostActivity | undefined {
  const id = m['actor_id'];
  const agent =
    typeof id === 'string' && id
      ? agents.find((x) => x.actor.id === id && !x.stopped && !x.paused)
      : undefined;
  const pt = m['point'];
  if (!agent || !pt || typeof pt !== 'object') {
    return undefined;
  }
  const ptRec = pt as Record<string, unknown>;
  const px = ptRec['x'];
  const py = ptRec['y'];
  if (
    typeof px !== 'number' ||
    typeof py !== 'number' ||
    !Number.isFinite(px) ||
    !Number.isFinite(py)
  ) {
    return undefined;
  }
  const rawKind = typeof m['kind'] === 'string' ? m['kind'] : '';
  const normKind = rawKind === 'window_click' ? 'click' : rawKind;
  if (!CURSOR_START_KINDS.has(normKind)) {
    return undefined;
  }
  const mode: 'foreground' | 'background' =
    m['mode'] === 'foreground' ? 'foreground' : 'background';
  const rawApp = m['app_id'];
  const rawAppId = typeof rawApp === 'string' && rawApp ? rawApp : undefined;
  const omitAppForDisplay =
    mode === 'foreground' && opts?.displayStream === true;
  const appId = omitAppForDisplay ? undefined : rawAppId;
  const kind = mode === 'foreground' && !appId ? 'pointer' : normKind;
  const a: HostActivity = {
    actor: agent.actor,
    rootConversationId: agent.rootConversationId,
    kind,
    mode,
    ok: phase === 'end' ? m['ok'] === true : true,
    point: { x: px, y: py },
    phase,
  };
  if (appId) {
    a.appId = appId;
  }
  const bounds = boundsOf(m['bounds']);
  if (bounds) {
    a.bounds = bounds;
  }
  if (phase === 'start') {
    const travelMs = m['travel_ms'];
    if (
      typeof travelMs === 'number' &&
      Number.isFinite(travelMs) &&
      travelMs >= 0
    ) {
      a.travelMs = Math.min(CURSOR_START_MAX_TRAVEL_MS, Math.round(travelMs));
    }
    const pressMs = m['press_ms'];
    if (
      typeof pressMs === 'number' &&
      Number.isFinite(pressMs) &&
      pressMs >= 0
    ) {
      a.pressMs = Math.min(CURSOR_START_MAX_PRESS_MS, Math.round(pressMs));
    }
  }
  return a;
}

export function cursorStartActivity(
  m: Record<string, unknown>,
  agents: readonly HostAgentState[],
  opts?: { displayStream?: boolean }
): HostActivity | undefined {
  return cursorPhaseActivity(m, agents, 'start', opts);
}

/**
 * The cancellation/end activity of a helper `cursor_end` event when a
 * background pointer op falls back or fails after emitting `cursor_start`,
 * keeping AUIT `pendingStarts` 1:1 paired.
 */
export function cursorEndActivity(
  m: Record<string, unknown>,
  agents: readonly HostAgentState[],
  opts?: { displayStream?: boolean }
): HostActivity | undefined {
  return cursorPhaseActivity(m, agents, 'end', opts);
}

export function startDesktopHost(o: DesktopHostOptions): DesktopHost {
  const log = o.log ?? ((m: string) => console.log(m));
  const hp =
    o.hostPlatform ??
    ((o.platform ?? process.platform) === 'win32'
      ? WINDOWS_HOST_PLATFORM
      : MACOS_HOST_PLATFORM);
  assertHostPlatformOptions(o, hp);
  if (o.scriptPath && o.scriptRunner) {
    throw new Error('specify either scriptPath or scriptRunner, not both');
  }
  const helper = new DesktopHelper(o.helperPath, log, o.helperArgs ?? [], {
    framePipe: !!o.preview,
    ...(o.platform ? { platform: o.platform } : {}),
    ...(o.helperEnv ? { env: o.helperEnv } : {}),
  });
  // Register before constructing `driver` so `ready` and `helper_exit` clear
  // `heldFgStage` and suppress in-flight FG actors before `driver`'s
  // `onExecutorEvent` calls `pushState()` (while `activeForegroundRuns` is
  // still > 0), avoiding a transient re-tile of a restored `FG_UNTILED` window.
  const beforeHelperReset: {
    exitCleared: boolean;
    run?: () => boolean;
  } = {
    exitCleared: false,
  };
  helper.onReady(() => {
    beforeHelperReset.run?.();
  });
  helper.onExit(() => {
    beforeHelperReset.exitCleared = beforeHelperReset.run?.() === true;
  });
  const driver = new DesktopHelperDriver(
    helper,
    o.actuatorId,
    {
      idleProbe: o.idleProbe,
      onHelperGrants: o.onHelperGrants,
      ...(o.bgInput ? { bgInput: o.bgInput.enabled, log } : {}),
      ...(o.bgPermissive ? { bgPermissive: o.bgPermissive.enabled, log } : {}),
    } as never,
    hp.driverProfile as never
  );
  /**
   * The agents' preview targets: recorded by DesktopHelperDriver (window-mode
   * live preview, AppLock, FgIndicator, FgStage).
   */
  const previews = driver;
  const raiseHubWindow = hp.raiseHubWindow;
  let wasConnected = false;
  const clientName = o.clientName ?? 'desktop-host';
  let latest: HostState | undefined;
  /** One color per agent in the lease, the same on every surface. */
  const colors = new AgentColors();
  /** The same colours for the helper's on-screen agent cursor. */
  const cursorColors = new AgentColorSync(helper);
  /** Typing chunks: at most ~15 activities/s per agent, the latest kept. */
  const activities = new ActivityThrottle<HostActivity>((a) => {
    sender?.sendActivity(a);
    safe(() => o.onAgentActivity?.(a), log);
  });
  /** The user pressed Stop (until new agent work): previews end. */
  let userStopped = false;
  /** The lease's agents plus the retained taken-over ones. */
  const agentsView = (): HostAgentState[] =>
    takeovers.view(latest?.agents ?? []);
  let sender: RtcSender | undefined;
  let transport: RtcTransport | undefined;
  let manager: PreviewManager | undefined;
  let latestStreams: PreviewStream[] = [];
  let isScreenLocked = false;
  let screenLockEpoch = 0;
  let takeoverEpoch = 0;
  let stopped = false;
  // Set once registered (the callbacks below run only afterwards).
  const ref: { reg?: DesktopHostRegistration } = {};

  const emitFinalScreenshots = (update: FinalScreenshotsUpdate): void => {
    safe(() => o.onFinalScreenshots?.(update), log);
  };
  /** Ephemeral, conversation-scoped post-control window screenshots. */
  const finalScreenshots = new FinalScreenshotStore({
    onChange: emitFinalScreenshots,
  });
  /**
   * Per-`(rootConversationId, lowerBundleId)` generation counter: invalidates
   * any in-flight passive capture on dismiss, conversation clear, new live
   * control of that app, takeover, or suppression.
   */
  const finalCaptureGens = new Map<string, number>();
  /** Actors already captured/handled via stopAgent, takeOver, or stopAll. */
  const finalizedActors = new Set<string>();
  /** Bounded non-killing passive final-capture work queue. */
  let inFlightFinalCaptures = 0;
  const pendingFinalCaptures: Array<() => Promise<void>> = [];

  const pumpFinalCaptures = (): void => {
    while (
      !stopped &&
      inFlightFinalCaptures < MAX_CONCURRENT_FINAL_CAPTURES &&
      pendingFinalCaptures.length > 0
    ) {
      const next = pendingFinalCaptures.shift();
      if (!next) {
        break;
      }
      inFlightFinalCaptures++;
      void next()
        .catch(() => {
          // Best-effort passive capture: never affects control or teardown.
        })
        .finally(() => {
          inFlightFinalCaptures = Math.max(0, inFlightFinalCaptures - 1);
          pumpFinalCaptures();
        });
    }
  };

  const enqueueFinalCapture = (task: () => Promise<void>): void => {
    if (stopped) {
      return;
    }
    if (
      inFlightFinalCaptures >= MAX_CONCURRENT_FINAL_CAPTURES &&
      pendingFinalCaptures.length >= MAX_QUEUED_FINAL_CAPTURES
    ) {
      // Bound pending work strictly: drop oldest queued capture when saturated.
      pendingFinalCaptures.shift();
    }
    pendingFinalCaptures.push(task);
    pumpFinalCaptures();
  };

  const finalSlotKey = (root: string, bundleId: string): string =>
    `${root}\n${bundleId.toLowerCase()}`;

  const bumpFinalCaptureGen = (root: string, bundleId: string): number => {
    const key = finalSlotKey(root, bundleId);
    const next = (finalCaptureGens.get(key) ?? 0) + 1;
    finalCaptureGens.set(key, next);
    if (finalCaptureGens.size > 256) {
      const oldest = finalCaptureGens.keys().next().value;
      if (oldest !== undefined) {
        finalCaptureGens.delete(oldest);
      }
    }
    return next;
  };

  const bumpFinalCaptureGensForRoot = (root: string): void => {
    const prefix = `${root}\n`;
    for (const key of [...finalCaptureGens.keys()]) {
      if (key.startsWith(prefix)) {
        finalCaptureGens.set(key, (finalCaptureGens.get(key) ?? 0) + 1);
      }
    }
  };

  const isPolicyDeniedBundle = (bundleId: string): boolean => {
    if (!o.appPolicy) {
      return false;
    }
    const lower = bundleId.toLowerCase();
    try {
      return o.appPolicy
        .entries()
        .some(
          (entry) =>
            entry.policy === 'never' && entry.bundleId.toLowerCase() === lower
        );
    } catch {
      return true;
    }
  };

  const bumpFinalCaptureGensMatching = (
    predicate: (lowerBundle: string) => boolean
  ): void => {
    for (const [key, cur] of [...finalCaptureGens.entries()]) {
      const sep = key.indexOf('\n');
      const lowerBundle = sep >= 0 ? key.slice(sep + 1) : '';
      if (lowerBundle && predicate(lowerBundle)) {
        finalCaptureGens.set(key, cur + 1);
      }
    }
  };

  /** Previous eligible `'never'`-revoked bundle IDs (lowercased -> canonical). */
  const prevNeverPolicyBundles = new Map<string, string>();
  /** Monotonic positive safe integer revision on cross-conversation policy pushes. */
  let nextFinalPolicyRevision = 1;
  /** Per-actor takeover generation (bounded LRU) invalidating in-flight passive captures even after actor exit. */
  const actorTakeoverEpochs = new Map<string, number>();
  let nextActorTakeoverEpoch = 1;

  const bumpActorTakeoverEpoch = (actorId: string): void => {
    if (!actorId) {
      return;
    }
    actorTakeoverEpochs.delete(actorId);
    actorTakeoverEpochs.set(actorId, nextActorTakeoverEpoch++);
    while (actorTakeoverEpochs.size > 128) {
      const oldest = actorTakeoverEpochs.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      actorTakeoverEpochs.delete(oldest);
    }
  };

  const invalidateFinalCapturesForAppLockEvent = (
    m: Record<string, unknown>
  ): void => {
    let scoped = false;
    const rawActorIds = m['actor_ids'];
    if (Array.isArray(rawActorIds)) {
      for (const id of rawActorIds.slice(0, 32)) {
        if (typeof id === 'string' && id.length > 0 && id.length <= 128) {
          bumpActorTakeoverEpoch(id);
          scoped = true;
        }
      }
    }
    const rawBundleId = m['bundle_id'];
    if (
      typeof rawBundleId === 'string' &&
      rawBundleId.length > 0 &&
      rawBundleId.length <= 255
    ) {
      const lower = rawBundleId.toLowerCase();
      bumpFinalCaptureGensMatching((b) => b.toLowerCase() === lower);
      scoped = true;
    }
    if (!scoped) {
      takeoverEpoch++;
      pendingFinalCaptures.length = 0;
    }
  };

  const syncFinalScreenshotPolicies = (): void => {
    if (stopped) {
      return;
    }
    if (!o.appPolicy) {
      bumpFinalCaptureGensMatching((b) => !isEligibleFinalBundleId(b));
      finalScreenshots.purgeMatchingBundles(
        (b) => !isEligibleFinalBundleId(b)
      );
      return;
    }
    let entries: HostAppPolicyEntry[];
    try {
      entries = o.appPolicy.entries();
    } catch {
      // Fail closed if the policy store cannot be read: cancel all pending and
      // in-flight captures, retain prevNeverPolicyBundles (never lifting any
      // block), and purge both host and renderer fallback caches.
      pendingFinalCaptures.length = 0;
      bumpFinalCaptureGensMatching(() => true);
      finalScreenshots.clearAll();
      emitFinalScreenshots({
        rootConversationId: FINAL_SCREENSHOTS_ALL_ROOTS,
        screenshots: [],
        purgeAll: true,
      });
      return;
    }
    const revokedByLower = new Map<string, string>();
    const nextNeverByLower = new Map<string, string>();
    const allowedCasingByLower = new Map<string, string>();
    for (const entry of entries) {
      if (!isAppId(entry.bundleId)) {
        continue;
      }
      const lower = appIdKey(entry.bundleId);
      const eligible = isEligibleFinalBundleId(entry.bundleId);
      if (entry.policy === 'never' || !eligible) {
        if (!revokedByLower.has(lower)) {
          revokedByLower.set(lower, entry.bundleId);
        }
        if (eligible && !nextNeverByLower.has(lower)) {
          nextNeverByLower.set(lower, entry.bundleId);
        }
      } else if (!allowedCasingByLower.has(lower)) {
        allowedCasingByLower.set(lower, entry.bundleId);
      }
    }
    const reallowedList: string[] = [];
    for (const [lower, prevBundleId] of prevNeverPolicyBundles) {
      if (revokedByLower.has(lower)) {
        continue;
      }
      const candidate = allowedCasingByLower.get(lower) ?? prevBundleId;
      if (isEligibleFinalBundleId(candidate)) {
        reallowedList.push(candidate);
      }
    }
    prevNeverPolicyBundles.clear();
    for (const [lower, bundleId] of nextNeverByLower) {
      prevNeverPolicyBundles.set(lower, bundleId);
    }
    const isRevoked = (bundleId: string): boolean =>
      !isEligibleFinalBundleId(bundleId) ||
      revokedByLower.has(bundleId.toLowerCase());
    bumpFinalCaptureGensMatching(isRevoked);
    finalScreenshots.purgeMatchingBundles(isRevoked);
    // Broadcast authoritative `'never' -> allowed` transitions (strictly
    // eligible, non-denied bundle IDs) and all active `'never'`/denied bundle
    // IDs under one monotonic `policyRevision` (revocations emitted last so
    // `'never'` always wins fail-closed).
    const revokedList = [...revokedByLower.values()];
    if (reallowedList.length === 0 && revokedList.length === 0) {
      return;
    }
    const policyRevision = nextFinalPolicyRevision++;
    for (
      let i = 0;
      i < reallowedList.length;
      i += MAX_SUPPRESSED_BUNDLE_BATCH
    ) {
      emitFinalScreenshots({
        rootConversationId: FINAL_SCREENSHOTS_ALL_ROOTS,
        screenshots: [],
        allowedBundleIds: reallowedList.slice(
          i,
          i + MAX_SUPPRESSED_BUNDLE_BATCH
        ),
        policyRevision,
      });
    }
    for (let i = 0; i < revokedList.length; i += MAX_SUPPRESSED_BUNDLE_BATCH) {
      emitFinalScreenshots({
        rootConversationId: FINAL_SCREENSHOTS_ALL_ROOTS,
        screenshots: [],
        suppressedBundleIds: revokedList.slice(
          i,
          i + MAX_SUPPRESSED_BUNDLE_BATCH
        ),
        policyRevision,
      });
    }
  };

  const isStreamSuppressedForFinal = (
    actorId: string,
    bundleId: string
  ): boolean => {
    const lower = bundleId.toLowerCase();
    for (const s of latestStreams) {
      if (s.mode !== 'window') {
        continue;
      }
      if (s.actorId && s.actorId !== actorId) {
        continue;
      }
      if (
        s.bundleId.toLowerCase() !== lower &&
        s.appId.toLowerCase() !== lower
      ) {
        continue;
      }
      if (s.state === 'minimized') {
        return true;
      }
      if (
        s.state === 'redacted' &&
        s.redactReason !== REDACT_STARTING &&
        s.redactReason !== 'hold'
      ) {
        return true;
      }
    }
    return false;
  };

  const isActivelyControlledByOther = (
    root: string,
    bundleId: string,
    finishingActorId: string
  ): boolean => {
    if (!previews || !latest || userStopped) {
      return false;
    }
    const lower = bundleId.toLowerCase();
    const activeByActor = new Map(
      latest.agents
        .filter(
          (a) =>
            a.actor.id !== finishingActorId &&
            !a.stopped &&
            a.rootConversationId === root
        )
        .map((a) => [a.actor.id, a])
    );
    if (activeByActor.size === 0) {
      return false;
    }
    return previews
      .previewTargets()
      .some(
        (t: PreviewTarget) =>
          t.mode === 'window' &&
          t.appId.toLowerCase() === lower &&
          activeByActor.has(t.actorId)
      );
  };

  /**
   * Schedules non-activating, zero-focus-steal passive `window_screenshot`
   * captures for `agent`'s controlled window targets right before its targets
   * and app locks are released (`completed` / `stopped`).
   *
   * Safety & privacy invariants:
   * - Never blocks lock release, preview teardown, or `stop` / `stopAll`.
   * - Uses non-killing `{softTimeout: true, onlyIfRunning: true}` calls with
   *   bounded concurrency, bounded queue depth, and a bounded per-release
   *   aggregate deadline so a slow capture never `SIGKILL`s the shared helper.
   * - Strictly gated on the helper's `passive_window_screenshot >= 1` probe
   *   capability so older helpers never receive an ignored `passive: true`.
   * - On `outcome === 'takeover'`, never issues a new post-takeover
   *   `window_screenshot` RPC (still purges/suppresses any tainted target and
   *   cancels in-flight captures; any clean unredacted pre-takeover frame
   *   already cached by the open live preview stays labeled stopped).
   * - Never captures display-only foreground targets, hard-denied apps,
   *   browsers, `'never'`-policy apps, redacted/minimized streams,
   *   secure-field sessions, or while the screen is locked.
   */
  const captureFinalScreenshotsForActor = (
    agent: HostAgentState | undefined,
    outcome: FinalScreenshotOutcome,
    sharedReleaseDeadlineMs?: number
  ): void => {
    if (!agent || stopped) {
      return;
    }
    const actorId = agent.actor.id;
    if (finalizedActors.has(actorId)) {
      return;
    }
    finalizedActors.add(actorId);
    while (finalizedActors.size > 128) {
      const oldest = finalizedActors.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      finalizedActors.delete(oldest);
    }
    const root = agent.rootConversationId;
    if (!isFinalRootConversationId(root)) {
      return;
    }
    const actorTargets = driver
      .previewTargets()
      .filter((t: PreviewTarget) => t.actorId === actorId && t.mode === 'window')
      .slice(0, MAX_FINAL_APPS_PER_CONVERSATION);
    if (actorTargets.length === 0) {
      return;
    }
    const finishedAtMs = Date.now();
    const releaseDeadlineMs =
      sharedReleaseDeadlineMs ??
      finishedAtMs + FINAL_SCREENSHOT_RELEASE_BUDGET_MS;
    const lockEpochAtStart = screenLockEpoch;
    const takeoverEpochAtStart = takeoverEpoch;
    const actorTakeoverEpochAtStart = actorTakeoverEpochs.get(actorId) ?? 0;
    const fallbackAppName = agent.appName;
    // Process oldest -> newest so newest ends up first in `get(root)`.
    for (const target of [...actorTargets].reverse()) {
      const bundleId = target.appId;
      const slotKey = finalSlotKey(root, bundleId);
      const gen = bumpFinalCaptureGen(root, bundleId);
      const suppressed =
        isScreenLocked ||
        !isEligibleFinalBundleId(bundleId) ||
        !isAllowedByPolicyArgs(bundleId, target.policyArgs) ||
        isPolicyDeniedBundle(bundleId) ||
        driver.isFinalCaptureSuppressed(actorId, bundleId) ||
        isStreamSuppressedForFinal(actorId, bundleId);
      if (suppressed) {
        finalScreenshots.suppress(root, bundleId);
        continue;
      }
      // Never trigger a fresh `window_screenshot` after user takeover: the
      // user has reclaimed control and may already be viewing or typing
      // sensitive content. Also skips when the helper isn't running or has
      // already probed without `passive_window_screenshot`.
      if (
        outcome === 'takeover' ||
        helper.running === false ||
        driver.passiveWindowScreenshotState() === 'unsupported'
      ) {
        continue;
      }
      const args: Record<string, unknown> = {
        app: bundleId,
        actor: { id: actorId },
        ...(target.windowId ? { window_id: target.windowId } : {}),
        ...target.policyArgs,
        passive: true,
        inline: true,
        max_long_edge_px: FINAL_SCREENSHOT_LONG_EDGE_PX,
      };
      enqueueFinalCapture(async () => {
        const isSuperseded = (): boolean =>
          stopped ||
          finalCaptureGens.get(slotKey) !== gen ||
          takeoverEpoch !== takeoverEpochAtStart ||
          (actorTakeoverEpochs.get(actorId) ?? 0) !==
            actorTakeoverEpochAtStart ||
          isActivelyControlledByOther(root, bundleId, actorId);
        const checkLateSuppression = (): boolean => {
          if (
            isScreenLocked ||
            screenLockEpoch !== lockEpochAtStart ||
            isPolicyDeniedBundle(bundleId)
          ) {
            finalScreenshots.suppress(root, bundleId);
            return true;
          }
          return false;
        };
        if (isSuperseded() || checkLateSuppression()) {
          return;
        }
        let remainingMs = releaseDeadlineMs - Date.now();
        if (remainingMs <= 0) {
          return;
        }
        if (driver.passiveWindowScreenshotState() !== 'supported') {
          const supported = await driver.ensurePassiveWindowScreenshot(
            Math.min(FINAL_SCREENSHOT_TIMEOUT_MS, remainingMs)
          );
          if (!supported || isSuperseded() || checkLateSuppression()) {
            return;
          }
          remainingMs = releaseDeadlineMs - Date.now();
          if (remainingMs <= 0) {
            return;
          }
        }
        const rpcTimeoutMs = Math.max(
          1,
          Math.min(FINAL_SCREENSHOT_TIMEOUT_MS, remainingMs)
        );
        const reply = await helper.call('window_screenshot', args, rpcTimeoutMs, {
          softTimeout: true,
          onlyIfRunning: true,
        });
        if (isSuperseded() || checkLateSuppression()) {
          return;
        }
        if (!reply.ok) {
          if (isSuppressionRefusal(reply)) {
            finalScreenshots.suppress(root, bundleId);
          }
          return;
        }
        const shot = finalScreenshotFromHelperReply({
          rootConversationId: root,
          actorId,
          requestedBundleId: bundleId,
          fallbackAppName,
          outcome,
          finishedAtMs,
          reply,
        });
        if (shot) {
          finalScreenshots.record(shot);
        }
      });
    }
  };

  let hostEnabled = true;

  const syncPreview = (): void => {
    if (!manager || !latest) {
      return;
    }
    manager.update(
      previews?.previewTargets() ?? [],
      agentsView().map((a) => ({
        actorId: a.actor.id,
        stopped: a.stopped,
        mode: a.mode ?? 'background',
        root: a.rootConversationId,
        userControl: takeovers.has(a.actor.id),
      })),
      latest.paused,
      !hostEnabled || userStopped || stopLikePause(latest) || !latest.connected
    );
  };

  /** The agents as viewers see them (colors, who the user controls). */
  const pushAgents = (): void => {
    if (!latest) {
      return;
    }
    sender?.setAgents(
      agentsView().map((a) =>
        takeovers.has(a.actor.id)
          ? { ...a, userInControl: true, takenOverBy: 'local' }
          : a
      ),
      latest.paused
    );
  };

  const stopAgent = (actorId: string): void => {
    const agent = latest?.agents.find((a) => a.actor.id === actorId);
    captureFinalScreenshotsForActor(agent, 'stopped');
    takeovers.end(actorId);
    // C13b per-agent stop: that agent's batches answer AGENT_STOPPED (also
    // after its lease ends); other agents continue.
    ref.reg?.stopAgent(actorId);
    driver.forgetPreviewTargets(actorId);
    pushAgents();
    syncPreview();
    appLock.sync();
  };

  /** Agents the user took over from their tile (stopped, still streamed). */
  const takeovers = new Takeovers<HostAgentState>({
    // Its batches answer AGENT_STOPPED until handBack; the targets (and so
    // the stream) are kept.
    // A non-sticky per-agent pause (AGENT_PAUSED, #1377) when Layer 2 has
    // it; otherwise a stop (AGENT_STOPPED: hand-back then can't revive the
    // agent on the LS side).
    stopAgent: (id) => {
      const reg = ref.reg;
      if (reg?.pauseAgent) {
        reg.pauseAgent(id);
      } else {
        reg?.stopAgent(id);
      }
    },
    resumeAgent: async (id) => {
      await ref.reg?.resumeAgent(id);
    },
    // A retained agent's tile goes with its takeover.
    onReleased: (id) => driver.forgetPreviewTargets(id),
    onExpired: (id) => {
      log('[DesktopHost] takeover not handed back in time: stopping the agent');
      stopAgent(id);
      pushAgents();
      syncPreview();
    },
  });

  const takeOver = (actorId: string): void => {
    const agent = latest?.agents.find((a) => a.actor.id === actorId);
    if (!agent) {
      log('[DesktopHost] takeOver: not an agent of this lease');
      return;
    }
    if (agent.stopped) {
      return;
    }
    // Take over stops the computer subagent immediately without snapping any
    // post-takeover `window_screenshot` (and cancels in-flight captures for the
    // actor and its windows while still purging suppressed targets).
    if (
      heldFgStage &&
      (!agent.rootConversationId ||
        !heldFgStage.ownerRootConversationId ||
        heldFgStage.ownerRootConversationId === agent.rootConversationId)
    ) {
      heldFgStage.takeoverPaused = true;
    }
    bumpActorTakeoverEpoch(actorId);
    captureFinalScreenshotsForActor(agent, 'takeover');
    takeovers.end(actorId);
    if (ref.reg?.takeOverAgent) {
      ref.reg.takeOverAgent(actorId);
    } else {
      ref.reg?.stopAgent(actorId);
    }
    driver.forgetPreviewTargets(actorId);
    pushAgents();
    syncPreview();
    appLock.sync();
  };

  /**
   * The app lock (appLock.ts): the apps running agents work in, minus what
   * the user stopped, paused or took over. Declared before the registration,
   * whose first state push already syncs it.
   */
  const bgPassthrough = o.bgPassthrough;
  const fgStage = o.fgStage;
  const fgScreenIndicator = o.fgScreenIndicator;
  let heldFgStage: HeldFgStageState | undefined;
  let stickyEnteringStage: StickyEnteringStage | undefined;
  let fgStageExitReason = 'teardown';
  /** Actors actively executing a FG run when a split exit or helper reset fired. */
  const exitedFgBurstActors = new Set<string>();
  /** Idle actors holding a `foregroundSession` when a split exit fired (pruned once cleared). */
  const exitedFgIdleActors = new Set<string>();
  let fgStageEnterSeq = 0;
  let fgStageExitSeq = 0;
  let fgStageExitRunning = false;
  /** Epoch snapshot captured when explicit `user_exit` starts `pendingFgStageExit`. */
  let fgStageExitFocusRequest: FgStageExitFocusRequest | undefined;
  let pendingFgStageExit: Promise<boolean> | undefined;

  const isSuppressedFgActor = (actorId: string): boolean =>
    exitedFgBurstActors.has(actorId) || exitedFgIdleActors.has(actorId);

  const hasAnyFgAgent = (): boolean =>
    (latest?.agents ?? []).some(
      (a) => !a.stopped && (a.foregroundSession || a.foreground)
    );

  const hasUnsuppressedFgAgent = (): boolean =>
    (latest?.agents ?? []).some(
      (a) =>
        !a.stopped &&
        !isSuppressedFgActor(a.actor.id) &&
        (a.foregroundSession || a.foreground)
    );

  const hasLiveFgNow = (excludeSuppressed = false): boolean =>
    Boolean(latest?.connected && !latest?.paused) &&
    (latest?.agents ?? []).some(
      (a) =>
        !a.stopped &&
        !a.paused &&
        !takeovers.has(a.actor.id) &&
        (!excludeSuppressed || !isSuppressedFgActor(a.actor.id)) &&
        Boolean(a.foregroundSession || a.foreground)
    );

  const recordExitedFgBurstActors = (): void => {
    for (const a of latest?.agents ?? []) {
      if (a.stopped) {
        continue;
      }
      if (a.foreground) {
        exitedFgBurstActors.add(a.actor.id);
      } else if (a.foregroundSession) {
        exitedFgIdleActors.add(a.actor.id);
      }
    }
  };

  const clearHeldFgStage = (reason = 'teardown'): boolean => {
    const wasHeld =
      heldFgStage !== undefined ||
      fgStage?.controller?.isSplitHeld?.() === true;
    heldFgStage = undefined;
    exitedFgBurstActors.clear();
    exitedFgIdleActors.clear();
    fgStageExitReason = reason;
    if (reason === 'teardown') {
      fgStageExitFocusRequest = undefined;
    }
    return wasHeld;
  };

  const clearHeldFgStageOnHelperReset = (): boolean => {
    const wasHeld =
      heldFgStage !== undefined ||
      fgStage?.controller?.isSplitHeld?.() === true;
    if (!wasHeld) {
      return false;
    }
    heldFgStage = undefined;
    fgStageExitReason = 'teardown';
    if (hasLiveFgNow()) {
      recordExitedFgBurstActors();
    }
    return true;
  };

  beforeHelperReset.run = clearHeldFgStageOnHelperReset;

  const onFgStageWindowUnavailable = (wasSplitHeld: boolean): void => {
    heldFgStage = undefined;
    fgStageExitReason = 'teardown';
    if (wasSplitHeld && hasAnyFgAgent()) {
      // Suppress synchronously before exitFgStageSplit so any re-entrant
      // appLock.sync() cannot migrate the dead pinned window's live fgSession
      // onto a second Hub window. (AppLockSync calls this after sending its
      // `fg_stage: {active: false}` payload.)
      recordExitedFgBurstActors();
      if (!fgStageExitRunning) {
        void exitFgStageSplit('teardown');
      }
    }
  };

  const occludedFreezePolicy = new OccludedFreezePolicy();
  // L3's `fg_stage` is process-global, so suppress full stage-clearing
  // `fg_restore` whenever any split is held; `isFgStageHeldForRoot` gates
  // split-preserving (`keep_stage: true`) cursor/focus restore on the owning
  // root's `FG_TILED -> BG_HELD` transition.
  const isFgStageHeld = (): boolean =>
    !stopped &&
    hostEnabled &&
    fgStage?.enabled() === true &&
    heldFgStage !== undefined;

  const isFgStageHeldForRoot = (rootConversationId: string): boolean => {
    if (!isFgStageHeld() || fgStageExitRunning) {
      return false;
    }
    const heldRoot = heldFgStage?.ownerRootConversationId?.trim() ?? '';
    if (!heldRoot) {
      return true;
    }
    const root = rootConversationId.trim();
    return root.length > 0 && heldRoot === root;
  };

  const isFgStageTiled = (): boolean => {
    if (
      !fgStage?.enabled() ||
      !hostEnabled ||
      stopped ||
      fgStageExitRunning
    ) {
      return false;
    }
    const ctrl = fgStage.controller;
    if (!ctrl) {
      return heldFgStage !== undefined;
    }
    const state = ctrl.getState?.();
    if (state !== undefined) {
      return state.stageState === 'FG_TILED';
    }
    return ctrl.isSplitHeld?.() === true;
  };

  const noteFgStageUserTakeover = (rootConversationId?: string): void => {
    if (!heldFgStage) {
      return;
    }
    const root = rootConversationId?.trim();
    if (
      !root ||
      !heldFgStage.ownerRootConversationId ||
      heldFgStage.ownerRootConversationId === root
    ) {
      heldFgStage.takeoverPaused = true;
    }
  };

  /**
   * Called strictly on a fresh explicit `foreground: true` entry: clears any
   * prior `takeoverPaused` latch only while unlocked, and drops any stale
   * `stickyOverride` when the explicit call targets a different app (e.g.
   * switching back from `B` to `A` in a multi-app `[A, B]` lock).
   */
  const noteExplicitFgStageEntry = (req: {
    rootConversationId?: string;
    bundleId?: string;
    preserveTakeoverPaused?: boolean;
  }): void => {
    if (
      !heldFgStage ||
      isScreenLocked ||
      stopped ||
      !hostEnabled ||
      userStopped ||
      latest?.paused === true ||
      fgStageExitRunning
    ) {
      return;
    }
    const root = req.rootConversationId?.trim() ?? '';
    if (
      heldFgStage.ownerRootConversationId &&
      (!root || heldFgStage.ownerRootConversationId !== root)
    ) {
      return;
    }
    if (!req.preserveTakeoverPaused) {
      delete heldFgStage.takeoverPaused;
    }
    const explicitBundle = req.bundleId?.trim();
    if (explicitBundle) {
      delete heldFgStage.stickyOverride;
      delete heldFgStage.stickyPrevFgBundle;
      if (
        !heldFgStage.bundleId ||
        appIdKey(explicitBundle) !== appIdKey(heldFgStage.bundleId)
      ) {
        heldFgStage.bundleId = explicitBundle;
      }
    }
  };

  /**
   * Single source of truth for the active foreground Stage bundle across
   * `appLock` (`fg_stage`), `fg_stage_colocate` validation, and `fgIndicator`.
   * Preserves a sticky multi-app `[A, B]` swap to `B` while `B` remains in the
   * primary actor's lock, but yields immediately when `primaryAgent` explicitly
   * holds a foreground session on another app (e.g. `foreground: true` on `A`).
   */
  const resolveActiveFgStageSelection = (
    live: { bundle_id?: string; actor_ids?: string[] },
    agents: readonly HostAgentState[]
  ): {
    bundleId?: string;
    ownerRootConversationId?: string;
    keepStickyBundle: boolean;
    stickyPrevFgBundle?: string;
  } => {
    const primaryId = live.actor_ids?.[0];
    const primaryAgent = primaryId
      ? agents.find((a) => a.actor.id === primaryId)
      : undefined;
    const primaryRoot = primaryAgent?.rootConversationId;
    const ownerRootConversationId =
      primaryRoot || heldFgStage?.ownerRootConversationId;
    const primaryLocks = primaryAgent?.lockedApps ?? [];
    const rawPrimaryFgBundle = primaryAgent?.foregroundBundleId?.trim();
    const heldBundle = heldFgStage?.bundleId?.trim();
    // Respect `primaryFgBundle` when present in `primaryLocks` (preserving lock
    // casing; ignores stale previous-request `fgSessions` bundle when a new
    // request locks only `[C]`), and during think gaps when `primaryLocks` is
    // empty (preserving exact bundle casing from `live.bundle_id` / `heldBundle`
    // and never falling back to a prior sticky app's preview target).
    const primaryFgBundle = rawPrimaryFgBundle
      ? primaryLocks.length > 0
        ? primaryLocks.find(
            (id) => appIdKey(id) === appIdKey(rawPrimaryFgBundle)
          )
        : live.bundle_id &&
            appIdKey(live.bundle_id) === appIdKey(rawPrimaryFgBundle)
          ? live.bundle_id
          : heldBundle &&
              appIdKey(heldBundle) === appIdKey(rawPrimaryFgBundle)
            ? heldBundle
            : rawPrimaryFgBundle
      : undefined;
    const prevStickyFg = heldFgStage?.stickyPrevFgBundle?.trim();
    const rawMatchesPrevSticky = Boolean(
      rawPrimaryFgBundle &&
        prevStickyFg &&
        appIdKey(rawPrimaryFgBundle) === appIdKey(prevStickyFg)
    );
    const explicitSwitchedAway = Boolean(
      primaryFgBundle &&
        heldBundle &&
        appIdKey(primaryFgBundle) !== appIdKey(heldBundle) &&
        !rawMatchesPrevSticky
    );
    const keepStickyBundle =
      !explicitSwitchedAway &&
      Boolean(heldFgStage?.stickyOverride && heldBundle) &&
      (!ownerRootConversationId ||
        !heldFgStage?.ownerRootConversationId ||
        heldFgStage.ownerRootConversationId === ownerRootConversationId) &&
      (primaryLocks.length === 0 ||
        primaryLocks.some((id) => appIdKey(id) === appIdKey(heldBundle!)));
    const keepStickyPrevFgBundle =
      keepStickyBundle &&
      rawMatchesPrevSticky &&
      (!rawPrimaryFgBundle ||
        !heldBundle ||
        appIdKey(rawPrimaryFgBundle) !== appIdKey(heldBundle))
        ? prevStickyFg
        : undefined;
    const bundleId = keepStickyBundle
      ? heldBundle
      : primaryFgBundle || live.bundle_id || heldBundle;
    return {
      ...(bundleId ? { bundleId } : {}),
      ...(ownerRootConversationId ? { ownerRootConversationId } : {}),
      keepStickyBundle,
      ...(keepStickyPrevFgBundle
        ? { stickyPrevFgBundle: keepStickyPrevFgBundle }
        : {}),
    };
  };

  const getStickyHeldFgStage = (
    rootConversationId: string
  ):
    | {
        rootConversationId: string;
        bundleId: string;
        tiled: true;
        activeTiled: boolean;
        stickyOverride?: true;
      }
    | undefined => {
    const root = rootConversationId.trim();
    if (
      !root ||
      stopped ||
      !hostEnabled ||
      isScreenLocked ||
      userStopped ||
      fgStageExitRunning ||
      latest?.paused === true ||
      fgStage?.enabled() !== true ||
      !heldFgStage ||
      heldFgStage.takeoverPaused === true ||
      heldFgStage.ownerRootConversationId !== root
    ) {
      return undefined;
    }
    for (const a of latest?.agents ?? []) {
      if (
        !a.stopped &&
        a.rootConversationId === root &&
        takeovers.has(a.actor.id)
      ) {
        return undefined;
      }
    }
    const ctrl = fgStage.controller;
    let activeTiled = true;
    if (ctrl?.getState) {
      const snap = ctrl.getState();
      if (
        !snap.splitHeld ||
        (snap.stageState !== 'FG_TILED' && snap.stageState !== 'BG_HELD')
      ) {
        return undefined;
      }
      activeTiled = snap.stageState === 'FG_TILED';
    } else if (ctrl?.isSplitHeld && !ctrl.isSplitHeld()) {
      return undefined;
    }
    return {
      rootConversationId: root,
      bundleId: (heldFgStage.bundleId ?? '').trim(),
      tiled: true,
      activeTiled,
      ...(heldFgStage.stickyOverride ? { stickyOverride: true } : {}),
    };
  };

  const isFgStageActiveForBundle = (bundleId: string): boolean => {
    const norm = bundleId.trim().toLowerCase();
    if (
      !norm ||
      stopped ||
      !hostEnabled ||
      fgStage?.enabled() !== true ||
      fgStageExitRunning ||
      !heldFgStage?.bundleId ||
      heldFgStage.bundleId.trim().toLowerCase() !== norm
    ) {
      return false;
    }
    const ctrl = fgStage.controller;
    if (!ctrl) {
      return true;
    }
    const state = ctrl.getState?.();
    if (state !== undefined) {
      return state.stageState === 'FG_TILED';
    }
    return false;
  };

  const appLock = new AppLockSync(
    helper,
    (bgPassthroughEnabled) =>
      appLocksFor({
        targets: driver.previewTargets(),
        agents: latest?.agents ?? [],
        connected: latest?.connected ?? false,
        paused: latest?.paused ?? false,
        userStopped,
        userControl: (id) => takeovers.has(id),
        bgPassthrough: bgPassthroughEnabled ?? true,
        nowMs: Date.now(),
      }),
    log,
    {
      ...(bgPassthrough ? { bgPassthrough: () => bgPassthrough.enabled() } : {}),
      ...(fgStage
        ? {
            fgStage: () => {
              const enabled = fgStage.enabled();
              const stoppedByUser =
                userStopped ||
                Boolean(latest?.paused && latest.pauseCause === 'user_stop');
              if (!enabled || !hostEnabled || stopped || stoppedByUser) {
                clearHeldFgStage('teardown');
                return {
                  enabled,
                  controller: fgStage.controller,
                  state: { active: false },
                  exitReason: fgStageExitReason,
                };
              }
              if (stickyEnteringStage) {
                const {
                  bundleId,
                  ownerRootConversationId,
                  actorId,
                  onEnterCommitted,
                } = stickyEnteringStage;
                return {
                  enabled,
                  controller: fgStage.controller,
                  state: {
                    active: true,
                    bundle_id: bundleId,
                    actor_ids: actorId ? [actorId] : ['sticky-fg'],
                  },
                  heldOnly: false,
                  onWindowUnavailable: onFgStageWindowUnavailable,
                  ...(onEnterCommitted ? { onEnterCommitted } : {}),
                  ownerRootConversationId,
                };
              }
              const agents = latest?.agents ?? [];
              const eligibleAgents =
                exitedFgBurstActors.size > 0 || exitedFgIdleActors.size > 0
                  ? agents.filter((a) => !isSuppressedFgActor(a.actor.id))
                  : agents;
              const live = fgStageFor({
                enabled,
                targets: driver.previewTargets(),
                agents: eligibleAgents,
                agentMode: latest?.mode,
                connected: latest?.connected ?? false,
                paused: latest?.paused ?? false,
                userStopped: false,
                userControl: (id) => takeovers.has(id),
              });
              if (live.active) {
                if (fgStageExitRunning && !heldFgStage) {
                  return {
                    enabled,
                    controller: fgStage.controller,
                    state: { active: false },
                    exitReason: fgStageExitReason,
                  };
                }
                const {
                  bundleId,
                  ownerRootConversationId,
                  keepStickyBundle,
                  stickyPrevFgBundle,
                } = resolveActiveFgStageSelection(live, agents);
                const sameHeldRoot =
                  !heldFgStage?.ownerRootConversationId ||
                  (Boolean(ownerRootConversationId) &&
                    heldFgStage.ownerRootConversationId ===
                      ownerRootConversationId);
                const keepTakeoverPaused =
                  heldFgStage?.takeoverPaused === true &&
                  (sameHeldRoot || isScreenLocked);
                return {
                  enabled,
                  controller: fgStage.controller,
                  state: bundleId ? { ...live, bundle_id: bundleId } : live,
                  heldOnly: false,
                  onWindowUnavailable: onFgStageWindowUnavailable,
                  onEnterCommitted: () => {
                    if (!heldFgStage) {
                      fgStageEnterSeq += 1;
                    }
                    heldFgStage = {
                      ...(bundleId ? { bundleId } : {}),
                      ...(ownerRootConversationId
                        ? { ownerRootConversationId }
                        : {}),
                      ...(keepStickyBundle ? { stickyOverride: true } : {}),
                      ...(stickyPrevFgBundle ? { stickyPrevFgBundle } : {}),
                      ...(keepTakeoverPaused ? { takeoverPaused: true } : {}),
                    };
                    if (bundleId) {
                      occludedFreezePolicy.clearBundle(bundleId);
                    }
                  },
                  ...(ownerRootConversationId
                    ? { ownerRootConversationId }
                    : {}),
                };
              }
              if (heldFgStage) {
                return {
                  enabled,
                  controller: fgStage.controller,
                  state: fgStageFor({
                    enabled,
                    agents: [],
                    paused: latest?.paused ?? false,
                    userStopped: false,
                    userControl: () => false,
                    held: heldFgStage,
                  }),
                  heldOnly: true,
                  onWindowUnavailable: onFgStageWindowUnavailable,
                  ...(heldFgStage.ownerRootConversationId
                    ? {
                        ownerRootConversationId:
                          heldFgStage.ownerRootConversationId,
                      }
                    : {}),
                };
              }
              return {
                enabled,
                controller: fgStage.controller,
                state: { active: false },
                exitReason: fgStageExitReason,
              };
            },
          }
        : {}),
      ...(fgScreenIndicator
        ? {
            fgIndicator: () => {
              const enabled = fgScreenIndicator.enabled();
              const agents = latest?.agents ?? [];
              const targets = driver.previewTargets();
              let activeBundleOverride: string | undefined;
              if (
                enabled &&
                fgStage?.enabled() === true &&
                heldFgStage &&
                !fgStageExitRunning &&
                !userStopped
              ) {
                const eligibleAgents =
                  exitedFgBurstActors.size > 0 || exitedFgIdleActors.size > 0
                    ? agents.filter((a) => !isSuppressedFgActor(a.actor.id))
                    : agents;
                const live = fgStageFor({
                  enabled: true,
                  targets,
                  agents: eligibleAgents,
                  agentMode: latest?.mode,
                  connected: latest?.connected ?? false,
                  paused: latest?.paused ?? false,
                  userStopped: false,
                  userControl: (id) => takeovers.has(id),
                });
                if (live.active) {
                  const sel = resolveActiveFgStageSelection(live, agents);
                  if (
                    sel.bundleId &&
                    (sel.keepStickyBundle ||
                      !live.bundle_id ||
                      appIdKey(sel.bundleId) !== appIdKey(live.bundle_id))
                  ) {
                    activeBundleOverride = sel.bundleId;
                  }
                }
              }
              return {
                enabled,
                state: fgScreenIndicatorFor({
                  enabled,
                  targets,
                  agents,
                  agentMode: latest?.mode,
                  appName: latest?.appName,
                  connected: latest?.connected ?? false,
                  paused: latest?.paused ?? false,
                  userStopped,
                  userControl: (id) => takeovers.has(id),
                  ...(activeBundleOverride ? { activeBundleOverride } : {}),
                }),
              };
            },
          }
        : {}),
    }
  );

  const handBack = async (actorId: string): Promise<void> => {
    // Pause / Resume / Hand back removed: Take over terminates the subagent.
    log(
      `[DesktopHost] handBack(${actorId}) ignored (Take over stops the agent; prompt the main agent to resume)`
    );
  };

  const exitFgStageSplit = (reason = 'user_exit'): Promise<boolean> => {
    const hasLiveFg = pendingFgStageExit
      ? hasUnsuppressedFgAgent()
      : hasAnyFgAgent();
    const wasHeld =
      heldFgStage !== undefined ||
      fgStage?.controller?.isSplitHeld?.() === true ||
      hasLiveFg;
    if (pendingFgStageExit) {
      if (wasHeld) {
        heldFgStage = undefined;
        fgStageExitReason = reason;
        recordExitedFgBurstActors();
        fgStageExitSeq += 1;
        if (!stopped) {
          appLock.sync(true);
        } else {
          fgStage?.controller?.exit(reason);
        }
      }
      return pendingFgStageExit;
    }
    if (!wasHeld) {
      return Promise.resolve(false);
    }
    const exitController = fgStage?.controller;
    heldFgStage = undefined;
    fgStageExitReason = reason;
    fgStageExitFocusRequest =
      reason === 'user_exit'
        ? {
            takeoverEpoch,
            actorTakeoverEpoch: nextActorTakeoverEpoch,
            screenLockEpoch,
          }
        : undefined;
    exitController?.setUserExitFocusDeferred?.(true);
    recordExitedFgBurstActors();
    fgStageExitSeq += 1;
    // Set before calling `release()` because `flushFgSession` fires
    // `pushState()` synchronously before awaiting `fg_restore`.
    fgStageExitRunning = true;
    // Single total wall-clock budget across all passes (under AUIT's 8 s cap).
    const deadlineMs = performance.now() + FG_STAGE_EXIT_BUDGET_MS;
    const runReleasePass = async (budgetMs: number): Promise<boolean> => {
      const release = ref.reg?.releaseForeground;
      if (!release) {
        return true;
      }
      if (budgetMs <= 0) {
        return false;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          release().then(
            () => true,
            () => false
          ),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), budgetMs);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      }
    };
    const run = (async (): Promise<boolean> => {
      let ok = true;
      try {
        let first = true;
        let lastEnterSeq = fgStageEnterSeq;
        let handledExitSeq = 0;
        while (first || handledExitSeq !== fgStageExitSeq) {
          const needRelease =
            heldFgStage === undefined &&
            (first || fgStageEnterSeq !== lastEnterSeq || hasAnyFgAgent());
          first = false;
          handledExitSeq = fgStageExitSeq;
          lastEnterSeq = fgStageEnterSeq;
          if (needRelease) {
            const remainingMs = Math.max(0, deadlineMs - performance.now());
            if (remainingMs <= 0 && ref.reg?.releaseForeground) {
              // Synchronously detach remaining sessions without exceeding the
              // 4.5 s wall-clock budget waiting on `fg_restore`.
              void ref.reg.releaseForeground().catch(() => {});
              ok = false;
              break;
            }
            ok = (await runReleasePass(remainingMs)) && ok;
          }
        }
        if (!stopped) {
          appLock.sync(true);
        } else {
          fgStage?.controller?.exit(fgStageExitReason);
        }
        const focusReq = fgStageExitFocusRequest;
        fgStageExitFocusRequest = undefined;
        const shouldFocusHub =
          focusReq !== undefined &&
          ok &&
          !stopped &&
          hostEnabled &&
          fgStage?.enabled() === true &&
          !userStopped &&
          !(latest?.paused && latest.pauseCause === 'user_stop') &&
          !isScreenLocked &&
          screenLockEpoch === focusReq.screenLockEpoch &&
          takeoverEpoch === focusReq.takeoverEpoch &&
          nextActorTakeoverEpoch === focusReq.actorTakeoverEpoch &&
          heldFgStage === undefined &&
          !hasLiveFgNow(false);
        exitController?.flushUserExitFocus?.(shouldFocusHub);
        return ok;
      } finally {
        fgStageExitFocusRequest = undefined;
        fgStageExitReason = 'teardown';
        exitController?.flushUserExitFocus?.(false);
        fgStageExitRunning = false;
        pendingFgStageExit = undefined;
        if (!stopped && !heldFgStage && hasLiveFgNow(true)) {
          appLock.sync();
        }
      }
    })();
    if (fgStageExitRunning) {
      pendingFgStageExit = run;
    }
    return run;
  };

  const stopAll = async (
    detail?: string,
    source = 'viewer'
  ): Promise<void> => {
    const activeAgents = agentsView().filter((a) => !a.stopped);
    const stoppedAgents = activeAgents.length;
    const captureCandidates = activeAgents.filter(
      (a) => !finalizedActors.has(a.actor.id)
    );
    const releaseDeadlineMs = Date.now() + FINAL_SCREENSHOT_RELEASE_BUDGET_MS;
    // Set `userStopped = true` before queuing captures so co-active agents
    // sharing the same app do not cancel each other via
    // `isActivelyControlledByOther` (the last candidate's slot gen wins).
    userStopped = true;
    clearHeldFgStage('teardown');
    takeovers.clear();
    for (const agent of captureCandidates) {
      captureFinalScreenshotsForActor(agent, 'stopped', releaseDeadlineMs);
    }
    syncPreview();
    appLock.sync();
    await ref.reg?.stop(detail);
    safe(() => o.onStopAll?.({ stoppedAgents, source }), log);
  };

  const resume = async (): Promise<void> => {
    userStopped = false;
    syncPreview();
    appLock.sync();
    await ref.reg?.resume();
  };

  /** The running agents of a root conversation. */
  const agentsOf = (root: string): HostAgentState[] =>
    (latest?.agents ?? []).filter(
      (a) => a.rootConversationId === root && !a.stopped
    );

  const onControl = (
    m: ViewerControlMessage,
    sessionId: string,
    root: string | undefined
  ): void => {
    log(
      `[DesktopHost] ${root === undefined ? 'viewer' : 'remote viewer'} ${sessionId.slice(0, 8)}: ${m.t}`
    );
    if (root !== undefined) {
      // A remote viewer controls only its own conversation's agents: its
      // Stop all stops those agents one by one, never the whole actuator.
      const mine = (latest?.agents ?? [])
        .filter((a) => a.rootConversationId === root)
        .map((a) => a.actor.id);
      const running = agentsOf(root).map((a) => a.actor.id);
      switch (m.t) {
        case 'stopAgent':
          if (mine.includes(m.actorId)) {
            stopAgent(m.actorId);
          }
          break;
        case 'stopAll':
          running.forEach(stopAgent);
          break;
        case 'takeOver':
        case 'handBack':
          // Remote takeover is P3-3 (the remote user must keep seeing the
          // window, which remote sessions don't while the user is in
          // control); not accepted yet.
          log(`[DesktopHost] remote ${m.t} ignored (P3-3)`);
          break;
      }
      return;
    }
    switch (m.t) {
      case 'stopAgent':
        stopAgent(m.actorId);
        break;
      case 'stopAll':
        void stopAll('viewer Stop', 'viewer');
        break;
      case 'takeOver':
        takeOver(m.actorId);
        break;
      case 'handBack':
        void handBack(m.actorId);
        break;
    }
  };

  const closedListeners = new Set<(sessionId: string) => void>();
  if (o.preview) {
    const p = o.preview;
    if (!p.transport && !p.rtcPath && !p.localPort) {
      throw new Error('the preview needs the agy-desktop-rtc path');
    }
    transport = p.transport
      ? p.transport
      : p.rtcPath
        ? new SidecarRtcTransport(p.rtcPath, log, o.helperEnv, o.platform)
        : undefined;
    const slots = clampVideoSlots(p.maxSlots ?? DEFAULT_VIDEO_SLOTS);
    sender = new RtcSender(
      transport,
      {
        onControl,
        onDemand: (local, roots, viewerCap, configGen) => {
          manager?.setDemand(local, roots, viewerCap, configGen);
        },
        onNeedKeyframe: () => manager?.requestKeyframes(),
        onStreamKeyframe: (id) => manager?.requestKeyframe(id),
        onSessionClosed: (id) => {
          for (const l of [...closedListeners]) {
            safe(() => l(id), log);
          }
        },
        log,
      },
      undefined,
      { slots }
    );
    const s = sender;
    manager = new PreviewManager(
      helper,
      {
        onStreams: (streams) => {
          latestStreams = streams;
          occludedFreezePolicy.retainStreams(
            new Set(
              streams.filter((x) => x.state === 'live').map((x) => x.streamId)
            )
          );
          s.setStreams(streams);
        },
        onFrame: (stream, r) => s.sendFrame(stream, r),
        onStreamHealth: (ev) => {
          const isLive = latestStreams.some(
            (x) => x.streamId === ev.streamId && x.state === 'live'
          );
          if (
            ev.code === 'E1_SOURCE_OCCLUDED_FROZEN' &&
            ev.state === 'degraded' &&
            ev.bundleId &&
            isFgStageActiveForBundle(ev.bundleId)
          ) {
            occludedFreezePolicy.clearStream(ev.streamId);
          } else if (
            ev.code !== 'E1_SOURCE_OCCLUDED_FROZEN' ||
            ev.state !== 'degraded' ||
            isLive
          ) {
            occludedFreezePolicy.noteStreamHealth(ev);
          }
          s.emitStreamHealth(ev);
        },
        onStreamHealthReset: (streamId) => {
          occludedFreezePolicy.clearStream(streamId);
        },
      },
      {
        maxFps: p.maxFps,
        maxLongEdgePx: p.maxLongEdgePx,
        maxStreams: slots,
        log,
      }
    );
    previews?.onPreviewTargets(syncPreview);
  }

  let viewer: ComputerViewerHandler | undefined;
  if (o.remoteView) {
    if (!sender || !transport) {
      throw new Error('remote viewing needs the preview');
    }
    viewer = new ComputerViewerHandler({
      actuatorId: o.actuatorId,
      desktopLabel: o.remoteView.desktopLabel,
      sender,
      pairing: new PairingStore(o.remoteView.pairingFile),
      prompter: helper,
      log,
    });
    viewer.register(o.client);
    log('[DesktopHost] remote viewing on (computer_viewer)');
  }

  // Script mode only once the child's sandbox selftest passed (then the
  // Hello is re-sent with supports_script).
  let scriptVerified = false;
  const scriptPath = o.scriptPath;

  const handleAppPoliciesEvaluated = (
    info: HostPoliciesEvaluatedInfo
  ): void => {
    const always = new Set<string>();
    for (const raw of info.alwaysBundles) {
      const b = normalizeAppId(raw);
      if (b) {
        always.add(b);
      }
    }
    const blocked = new Set<string>();
    if (info.blockedBundles) {
      for (const raw of info.blockedBundles) {
        const b = normalizeAppId(raw);
        if (b) {
          blocked.add(b);
        }
      }
    }
    const revoked = new Set<string>();
    for (const raw of info.revokedBundles) {
      const b = normalizeAppId(raw);
      if (b) {
        revoked.add(b);
      }
    }
    for (const b of blocked) {
      revoked.add(b);
    }
    for (const b of revoked) {
      always.delete(b);
    }
    // Live active lease actors (and taken-over actors) keep their active
    // `app_lock` shield across `Always -> Ask` and `globalRevoke` while an
    // in-flight batch finishes (only non-live targets drop there), whereas
    // explicit `'never'` (`blocked`) drops preview targets immediately in 0 ms.
    const liveProtectedIds = new Set<string>();
    for (const a of latest?.agents ?? []) {
      if (!a.stopped && !a.paused) {
        liveProtectedIds.add(a.actor.id);
      }
    }
    for (const a of agentsView()) {
      if (takeovers.has(a.actor.id)) {
        liveProtectedIds.add(a.actor.id);
      }
    }
    let changed = false;
    if (info.globalRevoke && o.appPolicy && previews) {
      for (const t of previews.previewTargets()) {
        if (t.actorId && !liveProtectedIds.has(t.actorId)) {
          driver.forgetPreviewTargets(t.actorId);
          changed = true;
        }
      }
    }
    if (
      blocked.size > 0 &&
      previews?.forgetPreviewTargetsForBundles(blocked)
    ) {
      changed = true;
    }
    const askDowngraded = new Set<string>();
    for (const b of revoked) {
      if (!blocked.has(b)) {
        askDowngraded.add(b);
      }
    }
    if (
      askDowngraded.size > 0 &&
      previews?.forgetPreviewTargetsForBundles(askDowngraded, {
        excludeActorIds: liveProtectedIds,
      })
    ) {
      changed = true;
    }
    if (changed) {
      syncPreview();
      appLock.sync();
    }
  };

  const registration = registerComputerActuator({
    client: o.client,
    driver,
    occludedFreezePolicy,
    script:
      o.scriptRunner ??
      (scriptPath
        ? scriptRunnerFor(scriptPath, log, () => scriptVerified)
        : undefined),
    scriptTimeoutMs: o.scriptTimeoutMs,
    ...(o.confirmation
      ? {
          confirmation: {
            ...o.confirmation,
            // "Take over myself" on the card: the tile's per-agent takeover
            // (AGENT_PAUSED, the LS waits for the hand back), then the app
            // comes forward for the user (best effort; never for the agent).
            onTakeOver: (actorId: string, bundleId?: string) => {
              takeOver(actorId);
              if (bundleId) {
                driver.focusApp(bundleId).catch((err: unknown) => {
                  log(
                    `[DesktopHost] could not bring the app forward for the user: ${String(err)}`
                  );
                });
              }
            },
          },
        }
      : {}),
    ...(o.appPolicy
      ? {
          appPolicy: {
            ...o.appPolicy,
            onPoliciesEvaluated: (info: HostPoliciesEvaluatedInfo) => {
              handleAppPoliciesEvaluated(info);
              safe(() => o.appPolicy?.onPoliciesEvaluated?.(info), log);
            },
          },
        }
      : {}),
    ...(o.axDiff ? { axDiff: o.axDiff } : {}),
    ...(fgStage
      ? {
          isFgStageHeld,
          isFgStageHeldForRoot,
          isFgStageActiveForBundle,
          fgStageSticky: {
            getHeld: getStickyHeldFgStage,
            noteUserTakeover: noteFgStageUserTakeover,
            noteExplicitForeground: noteExplicitFgStageEntry,
            rollbackBundle: (req: {
              rootConversationId: string;
              failedBundleId: string;
              previousBundleId: string;
              previousStickyOverride?: boolean;
              previousStickyPrevFgBundle?: string;
            }) => {
              const root = req.rootConversationId.trim();
              const failed = req.failedBundleId.trim();
              const prev = req.previousBundleId.trim();
              if (
                !root ||
                !failed ||
                !heldFgStage ||
                stopped ||
                !hostEnabled ||
                userStopped ||
                fgStageExitRunning ||
                heldFgStage.ownerRootConversationId !== root ||
                !heldFgStage.bundleId ||
                appIdKey(heldFgStage.bundleId) !== appIdKey(failed)
              ) {
                return;
              }
              const keepTakeoverPaused = heldFgStage.takeoverPaused === true;
              const prevStickyFg =
                req.previousStickyPrevFgBundle?.trim() ||
                (prev && appIdKey(prev) === appIdKey(failed)
                  ? heldFgStage.stickyPrevFgBundle?.trim()
                  : undefined);
              heldFgStage = {
                ...(prev ? { bundleId: prev } : {}),
                ownerRootConversationId: root,
                ...(req.previousStickyOverride && prev
                  ? { stickyOverride: true }
                  : {}),
                ...(req.previousStickyOverride &&
                prev &&
                prevStickyFg &&
                appIdKey(prevStickyFg) !== appIdKey(prev)
                  ? { stickyPrevFgBundle: prevStickyFg }
                  : {}),
                ...(keepTakeoverPaused ? { takeoverPaused: true } : {}),
              };
              appLock.sync(true);
            },
            swapBundle: async (req: {
              rootConversationId: string;
              bundleId: string;
              actorId?: string;
              signal?: AbortSignal;
            }) => {
              const bundleId = req.bundleId.trim();
              const cur = getStickyHeldFgStage(req.rootConversationId);
              if (!cur || !bundleId || req.signal?.aborted === true) {
                return { tiled: false, swapped: false, aborted: true };
              }
              const swapped =
                cur.bundleId.toLowerCase() !== bundleId.toLowerCase();
              const agents = latest?.agents ?? [];
              const actorPrevFg = req.actorId
                ? agents
                    .find(
                      (a) =>
                        a.actor.id === req.actorId &&
                        Boolean(a.foregroundBundleId)
                    )
                    ?.foregroundBundleId?.trim()
                : undefined;
              const rootPrimaryPrevFg = [...agents]
                .filter(
                  (a) =>
                    !a.stopped &&
                    !a.paused &&
                    !takeovers.has(a.actor.id) &&
                    a.rootConversationId === cur.rootConversationId &&
                    Boolean(a.foregroundBundleId) &&
                    (a.foregroundSession !== undefined
                      ? a.foregroundSession
                      : a.foreground !== undefined
                        ? a.foreground
                        : a.mode === 'foreground')
                )
                .sort(
                  (a, b) => (b.lastActivityMs ?? 0) - (a.lastActivityMs ?? 0)
                )[0]
                ?.foregroundBundleId?.trim();
              const prevFgBundle = actorPrevFg || rootPrimaryPrevFg;
              const prevHeldSnapshot = heldFgStage
                ? { ...heldFgStage }
                : undefined;
              const prevEnterSeq = fgStageEnterSeq;
              fgStageEnterSeq += 1;
              heldFgStage = {
                bundleId,
                ownerRootConversationId: cur.rootConversationId,
                stickyOverride: true,
                ...(prevFgBundle &&
                appIdKey(prevFgBundle) !== appIdKey(bundleId)
                  ? { stickyPrevFgBundle: prevFgBundle }
                  : {}),
              };
              occludedFreezePolicy.clearBundle(bundleId);
              for (const a of latest?.agents ?? []) {
                if (a.rootConversationId === cur.rootConversationId) {
                  exitedFgBurstActors.delete(a.actor.id);
                  exitedFgIdleActors.delete(a.actor.id);
                }
              }
              if (swapped) {
                appLock.clearTargetFgStageSkipped();
              }
              let enterCommitted = false;
              stickyEnteringStage = {
                bundleId,
                ownerRootConversationId: cur.rootConversationId,
                ...(req.actorId ? { actorId: req.actorId } : {}),
                onEnterCommitted: () => {
                  enterCommitted = true;
                },
              };
              try {
                appLock.sync(true);
              } finally {
                stickyEnteringStage = undefined;
              }
              if (
                !enterCommitted &&
                prevHeldSnapshot &&
                fgStage.controller?.isSplitHeld?.() === true
              ) {
                heldFgStage = prevHeldSnapshot;
                fgStageEnterSeq = prevEnterSeq;
                return { tiled: false, swapped: false };
              }
              const tiled = isFgStageTiled();
              if (tiled && !fgStage.controller?.canDirectMoveSpace?.()) {
                if (fgStage.controller?.armCrossSpaceCarry?.()) {
                  appLock.sync(true);
                }
              }
              return { tiled, swapped };
            },
          },
        }
      : {}),
    ...(o.onBrowserDenied
      ? {
          onBrowserDenied: (event: unknown) =>
            safe(() => o.onBrowserDenied?.(event), log),
        }
      : {}),
    ...(o.onRootTurnIdle
      ? {
          onRootTurnIdle: (rootConversationId: string) =>
            safe(() => o.onRootTurnIdle?.(rootConversationId), log),
        }
      : {}),
    onStreamLost: () => {
      if (clearHeldFgStage('teardown') && !stopped) {
        appLock.sync(true);
      }
    },
    onRunSettled: (actorId: string) => {
      exitedFgBurstActors.delete(actorId);
    },
    onAgentActivity: (raw: HostActivity) => {
      activities.push(colors.recolor(raw));
    },
    onState: (raw: HostState) => {
      colors.sync(raw.agents.map((a) => a.actor.id));
      const s: HostState = {
        ...raw,
        agents: raw.agents.map((a) => colors.recolor(a)),
      };
      if (s.connected && !wasConnected) {
        log(
          `[ComputerUse] subscribed actuator_type=computer actuator_id=${driver.surfaceId} client=${clientName}`
        );
      } else if (!s.connected && wasConnected) {
        clearHeldFgStage('teardown');
      }
      wasConnected = s.connected;
      const prev = latest;
      const clearTakeovers = endsTileTakeovers(s);
      const endedByStop = userStopped || stopLikePause(s);
      const endedByTakeover =
        !endedByStop && s.paused && s.pauseCause === 'user_takeover';
      if (
        endedByStop ||
        (endedByTakeover &&
          !(prev?.paused && prev.pauseCause === 'user_takeover'))
      ) {
        fgStageExitFocusRequest = undefined;
      }
      // Collect agents that left the lease before updating `latest`, but defer
      // `takeovers.clear()` and `driver.forgetPreviewTargets()` until after
      // `latest`, `userStopped`, and `exitedFg*` are updated: both can
      // synchronously emit `onPreviewTargets` -> `appLock.sync()`, which must
      // never read stale `latest` (e.g. re-tiling a restored `FG_UNTILED` Hub
      // window on takeover, task end, or stream loss).
      const departed: Array<{
        agent: HostAgentState;
        outcome: FinalScreenshotOutcome;
        capture: boolean;
      }> = [];
      if (prev) {
        const now = new Set(s.agents.map((a) => a.actor.id));
        for (const a of prev.agents) {
          if (now.has(a.actor.id)) {
            continue;
          }
          const wasTakenOver = takeovers.has(a.actor.id);
          // A taken-over agent returned on AGENT_STOPPED: its tile stays
          // unless the turn paused and `takeovers.clear()` ends it below.
          if (clearTakeovers || !takeovers.leftLease(a)) {
            const outcome: FinalScreenshotOutcome = endedByTakeover
              ? 'takeover'
              : a.stopped || endedByStop
                ? 'stopped'
                : 'completed';
            departed.push({
              agent: a,
              outcome,
              capture: !(clearTakeovers && wasTakenOver),
            });
          }
        }
      }
      for (const a of s.agents) {
        if (!a.stopped) {
          finalizedActors.delete(a.actor.id);
        }
      }
      if (!clearTakeovers) {
        for (const a of raw.agents) {
          takeovers.inLease(a.actor.id);
        }
      }
      if (endsUserStop(s)) {
        userStopped = false;
      }
      latest = s;
      if (exitedFgBurstActors.size > 0 || exitedFgIdleActors.size > 0) {
        if (!s.connected || s.paused || userStopped) {
          exitedFgBurstActors.clear();
          exitedFgIdleActors.clear();
        } else {
          const liveById = new Map(s.agents.map((a) => [a.actor.id, a]));
          for (const id of [...exitedFgBurstActors]) {
            const row = liveById.get(id);
            if (
              !row ||
              row.stopped ||
              row.paused ||
              (!clearTakeovers && takeovers.has(id))
            ) {
              exitedFgBurstActors.delete(id);
            }
          }
          for (const id of [...exitedFgIdleActors]) {
            const row = liveById.get(id);
            if (
              !row ||
              row.stopped ||
              row.paused ||
              (!clearTakeovers && takeovers.has(id)) ||
              !row.foregroundSession
            ) {
              exitedFgIdleActors.delete(id);
            }
          }
        }
      }
      // Run final-screenshot captures after `latest = s` (and before forgetting
      // preview targets) so two co-active agents departing in the same update
      // do not cancel each other via `isActivelyControlledByOther` (the last
      // candidate's slot gen wins, matching `stopAll`).
      for (const d of departed) {
        if (d.capture) {
          captureFinalScreenshotsForActor(d.agent, d.outcome);
        }
        finalizedActors.delete(d.agent.actor.id);
      }
      if (clearTakeovers) {
        // The handler ended them with the turn: their timers go now, and
        // their tiles with the rows below (as after Stop all).
        takeovers.clear();
      }
      for (const d of departed) {
        driver.forgetPreviewTargets(d.agent.actor.id);
      }
      cursorColors.update(s.agents);
      pushAgents();
      syncPreview();
      appLock.sync();
      safe(() => o.onState?.(s), log);
    },
    maxConfinementVersion:
      o.maxConfinementVersion ?? (() => confinementCap()),
    log,
  } as never) as unknown as DesktopHostRegistration;

  const hostRegistration: DesktopHostRegistration = {
    ...registration,
    setEnabled: (on: boolean) => {
      if (hostEnabled !== on) {
        hostEnabled = on;
        const wasHeld = !on && clearHeldFgStage('teardown');
        syncPreview();
        if (!on && !stopped) {
          appLock.sync(wasHeld);
        }
      }
      return registration.setEnabled(on);
    },
  };
  ref.reg = hostRegistration;

  if (scriptPath) {
    void scriptSandboxVerified(scriptPath, {
      run: o.scriptSelftest,
      log,
    }).then((ok) => {
      scriptVerified = ok;
      if (ok) {
        void registration.refreshHello();
      }
    });
  }

  // The helper's caret progress while it types (#1459): an activity for that
  // agent (bounds only, never text), throttled like the rest.
  helper.onEvent('typing', (m) => {
    const actorId = typeof m['actor_id'] === 'string' ? m['actor_id'] : '';
    const rawApp =
      typeof m['bundle_id'] === 'string' ? m['bundle_id'] : undefined;
    const displayStream = isDisplayStreamForCursorStart(
      actorId,
      rawApp,
      latestStreams,
      driver.previewTargets()
    );
    const a = typingActivity(m, latest?.agents ?? [], { displayStream });
    if (a && !takeovers.has(a.actor.id)) {
      activities.push(colors.recolor(a));
    }
  });

  // Cursor-first pre-action events (paired with AUIT cl/1033440212): forwarded
  // immediately so liveview glides and presses BEFORE the frame changes, and
  // cancelled via `cursor_end` if a background op falls back on error.
  const forwardCursorPhase = (
    m: Record<string, unknown>,
    phase: 'start' | 'end'
  ): void => {
    const actorId = typeof m['actor_id'] === 'string' ? m['actor_id'] : '';
    const rawApp = typeof m['app_id'] === 'string' ? m['app_id'] : undefined;
    const displayStream = isDisplayStreamForCursorStart(
      actorId,
      rawApp,
      latestStreams,
      driver.previewTargets()
    );
    const a =
      phase === 'start'
        ? cursorStartActivity(m, latest?.agents ?? [], { displayStream })
        : cursorEndActivity(m, latest?.agents ?? [], { displayStream });
    if (a && !takeovers.has(a.actor.id)) {
      activities.push(colors.recolor(a));
    }
  };
  helper.onEvent('cursor_start', (m) => forwardCursorPhase(m, 'start'));
  helper.onEvent('cursor_step', (m) => forwardCursorPhase(m, 'end'));
  helper.onEvent('cursor_end', (m) => forwardCursorPhase(m, 'end'));

  // The app lock: the set follows the agents' targets; a (re)started helper
  // holds none, so it gets the set again. Take over on a lock panel is the
  // tile's per-agent takeover for each agent there, then the app comes
  // forward for the user (as the card's "Take over myself").
  previews.onPreviewTargets(() => {
    // Invalidate any stale in-flight final screenshot capture when a live
    // (non-finalized) agent resumes controlling an app in the same conversation.
    if (latest && !userStopped) {
      const rootByActor = new Map(
        latest.agents
          .filter(
            (a) =>
              !a.stopped &&
              !finalizedActors.has(a.actor.id) &&
              isFinalRootConversationId(a.rootConversationId)
          )
          .map((a) => [a.actor.id, a.rootConversationId])
      );
      for (const t of previews.previewTargets()) {
        if (t.mode !== 'window') {
          continue;
        }
        const root = rootByActor.get(t.actorId);
        if (root) {
          bumpFinalCaptureGen(root, t.appId);
          finalScreenshots.dropIfPresent(root, t.appId);
        }
      }
    }
    appLock.sync();
  });

  // Physical user input takeover immediately invalidates any in-flight passive
  // final screenshot so no post-takeover frame can ever be retained.
  helper.onTakeover(() => {
    takeoverEpoch++;
    pendingFinalCaptures.length = 0;
  });

  helper.onReady(() => {
    // A superseded SIGKILL restart emits `ready` without `helper_exit`; the
    // fresh helper lost saved bounds, so never resend a stale held stage.
    clearHeldFgStageOnHelperReset();
    appLock.resend();
    cursorColors.resend();
  });

  helper.onExit(() => {
    const clearedNow = clearHeldFgStageOnHelperReset();
    const cleared = beforeHelperReset.exitCleared || clearedNow;
    beforeHelperReset.exitCleared = false;
    if (cleared && !stopped) {
      appLock.sync(true);
    }
  });

  helper.onEvent('fg_stage_flex', (m) => {
    const reqWidth =
      typeof m['required_target_width'] === 'number' &&
      Number.isFinite(m['required_target_width'])
        ? m['required_target_width']
        : undefined;
    if (reqWidth === undefined || reqWidth <= 0) {
      return;
    }
    const bundleId =
      typeof m['bundle_id'] === 'string' && m['bundle_id'].length > 0
        ? m['bundle_id']
        : undefined;
    const requestId =
      typeof m['request_id'] === 'number' &&
      Number.isSafeInteger(m['request_id']) &&
      m['request_id'] > 0
        ? m['request_id']
        : undefined;
    appLock.flexFgStageTargetWidth(reqWidth, bundleId, requestId);
  });

  helper.onEvent('fg_stage_skipped', (m) => {
    const reason =
      typeof m['reason'] === 'string' && m['reason'].length > 0
        ? m['reason']
        : undefined;
    appLock.markFgStageSkipped(reason);
  });

  const parsePositiveU32 = (v: unknown): number | undefined =>
    typeof v === 'number' &&
    Number.isSafeInteger(v) &&
    v > 0 &&
    v <= 4294967295
      ? v
      : undefined;

  const parsePositiveSafeInt = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined;

  const parseSafeSpaceList = (v: unknown): number[] | undefined => {
    if (!Array.isArray(v)) {
      return undefined;
    }
    const out: number[] = [];
    for (const item of v) {
      const parsed = parsePositiveSafeInt(item);
      if (parsed !== undefined && !out.includes(parsed)) {
        out.push(parsed);
        if (out.length >= 64) {
          break;
        }
      }
    }
    return out;
  };

  helper.onEvent('fg_stage_colocate', (m) => {
    if (
      stopped ||
      !hostEnabled ||
      isScreenLocked ||
      userStopped ||
      fgStageExitRunning ||
      !fgStage?.enabled() ||
      !heldFgStage
    ) {
      return;
    }
    const targetWindowId = parsePositiveU32(m['target_window_id']);
    const hubWindowId = parsePositiveU32(m['hub_window_id']);
    const hubDisplayId = parsePositiveU32(m['hub_display_id']);
    const targetDisplayId = parsePositiveU32(m['target_display_id']);
    const expiresAtMs = parsePositiveSafeInt(m['expires_at_unix_ms']);
    const nowMs = Date.now();
    if (
      targetWindowId === undefined ||
      hubWindowId === undefined ||
      hubDisplayId === undefined ||
      targetDisplayId === undefined ||
      hubDisplayId !== targetDisplayId ||
      expiresAtMs === undefined ||
      nowMs > expiresAtMs
    ) {
      return;
    }
    const agents = latest?.agents ?? [];
    const eligibleAgents =
      exitedFgBurstActors.size > 0 || exitedFgIdleActors.size > 0
        ? agents.filter((a) => !isSuppressedFgActor(a.actor.id))
        : agents;
    const live = fgStageFor({
      enabled: true,
      targets: driver.previewTargets(),
      agents: eligibleAgents,
      agentMode: latest?.mode,
      connected: latest?.connected ?? false,
      paused: latest?.paused ?? false,
      userStopped: false,
      userControl: (id) => takeovers.has(id),
    });
    if (!live.active) {
      return;
    }
    const bundleId =
      typeof m['bundle_id'] === 'string' && m['bundle_id'].trim().length > 0
        ? m['bundle_id'].trim()
        : undefined;
    const { bundleId: activeBundle } = resolveActiveFgStageSelection(
      live,
      agents
    );
    if (
      !bundleId ||
      !activeBundle ||
      activeBundle.trim().length === 0 ||
      appIdKey(activeBundle) !== appIdKey(bundleId)
    ) {
      return;
    }
    const hasActiveSpaceField = m['active_space_id'] !== undefined;
    const activeSpaceId = parsePositiveSafeInt(m['active_space_id']);
    if (hasActiveSpaceField && activeSpaceId === undefined) {
      return;
    }
    const activeSpaceFullscreen =
      typeof m['active_space_fullscreen'] === 'boolean'
        ? m['active_space_fullscreen']
        : undefined;
    const hubSpaceIds = parseSafeSpaceList(m['hub_space_ids']);
    const targetSpaceIds = parseSafeSpaceList(m['target_space_ids']);
    const hubOnScreen =
      typeof m['hub_on_screen'] === 'boolean' ? m['hub_on_screen'] : undefined;
    const targetOnScreen =
      typeof m['target_on_screen'] === 'boolean'
        ? m['target_on_screen']
        : undefined;
    const isSpaceColocation =
      activeSpaceId !== undefined ||
      activeSpaceFullscreen !== undefined ||
      hubSpaceIds !== undefined ||
      targetSpaceIds !== undefined ||
      hubOnScreen === false;
    if (isSpaceColocation && fgStage.controller?.colocateToActiveSpace) {
      const report = fgStage.controller.colocateToActiveSpace({
        bundleId,
        targetWindowId,
        hubWindowId,
        hubDisplayId,
        targetDisplayId,
        expiresAtMs,
        ...(activeSpaceId !== undefined ? { activeSpaceId } : {}),
        ...(activeSpaceFullscreen !== undefined
          ? { activeSpaceFullscreen }
          : {}),
        ...(hubSpaceIds !== undefined ? { hubSpaceIds } : {}),
        ...(targetSpaceIds !== undefined ? { targetSpaceIds } : {}),
        ...(hubOnScreen !== undefined ? { hubOnScreen } : {}),
        ...(targetOnScreen !== undefined ? { targetOnScreen } : {}),
      });
      if (stopped) {
        return;
      }
      if (report.skippedReason === 'target_fullscreen_space') {
        appLock.markFgStageSkipped('target_fullscreen_space');
      } else if (report.repaired) {
        appLock.sync();
      }
      return;
    }
    fgStage.controller?.raiseZOrder?.({ hubWindowId, expiresAtMs });
  });

  helper.onEvent('app_lock_takeover', (m) => {
    // Invalidate any queued or in-flight passive captures for the taken-over
    // actor(s) and bundle even if the actor already exited `latest.agents`.
    invalidateFinalCapturesForAppLockEvent(m);
    handleAppLockTakeover(m, {
      agents: latest?.agents ?? [],
      takeOver,
      focusApp: (bundleId: string) => {
        if (!hp.focusAppOnLockTakeover) {
          return;
        }
        driver.focusApp(bundleId).catch((err: unknown) => {
          log(
            `[DesktopHost] could not bring the app forward for the user: ${String(err)}`
          );
        });
      },
      resend: () => appLock.resend(),
      log,
    });
  });

  // The focus guard (agent apps never take focus from the user): log each
  // self-activation and each restore requested for the user's app, so how
  // often it happens can be measured.
  for (const ev of ['focus_restored', 'activation_unexplained'] as const) {
    helper.onEvent(ev, (m) => {
      const line = focusEventLine(m);
      if (line) {
        log(line);
      }
    });
  }

  const killSwitch = o.killSwitch ?? (() => killSwitchEngaged());
  const poll = (): void => void hostRegistration.setEnabled(!killSwitch());
  poll();
  const killTimer = setInterval(poll, KILL_SWITCH_POLL_MS);

  const preview: HostPreviewHandle | undefined = sender
    ? {
        open: () => sender!.open(),
        ...(o.preview?.localPort
          ? {
              openPort: (port: LocalPreviewPort, opts?: { maxH264Level?: number }) =>
                sender!.openLocalPort(port, opts),
            }
          : {}),
        answer: (id: string, sdp: string) => sender!.answer(id, sdp),
        renew: (id: string) => sender!.renew(id),
        close: (id: string) => sender!.close(id),
        onClosed: (cb: (sessionId: string) => void) => {
          closedListeners.add(cb);
          return () => {
            closedListeners.delete(cb);
          };
        },
      }
    : undefined;

  const activeActorIds = (): Set<string> =>
    new Set(
      (latest?.agents ?? []).filter((a) => !a.stopped).map((a) => a.actor.id)
    );

  const controlledAppIds = (): Set<string> => {
    const live = (latest?.agents ?? []).filter(
      (a) => !a.stopped && !a.paused && !takeovers.has(a.actor.id)
    );
    const liveIds = new Set(live.map((a) => a.actor.id));
    const raw = live.flatMap((a) => a.lockedApps ?? []);
    for (const t of liveIds.size > 0 ? driver.previewTargets() : []) {
      if (t.mode === 'window' && liveIds.has(t.actorId)) {
        raw.push(t.appId);
      }
    }
    return new Set(raw.map(normalizeAppId).filter(Boolean));
  };

  const clearStaleGlobalAbort = async (): Promise<boolean> => {
    const canClear = (): boolean =>
      !stopped &&
      !isScreenLocked &&
      !latest?.paused &&
      activeActorIds().size === 0 &&
      !registration.hasForegroundControl?.();
    if (!driver.isUnimplemented('agent_queues') || !canClear()) {
      return false;
    }
    const lockEpoch = screenLockEpoch;
    const cleared = await driver.clearStaleAbort();
    if (latest?.paused) {
      // Re-fence if a pause/takeover landed while clear_abort was in flight.
      driver.abort();
      return false;
    }
    return cleared && screenLockEpoch === lockEpoch && canClear();
  };

  const openFinishedApp = async (
    rootConversationId: string,
    bundleId: string
  ): Promise<OpenFinishedAppResult> => {
    if (stopped) {
      return { ok: false, reason: 'unavailable' };
    }
    if (
      !isFinalRootConversationId(rootConversationId) ||
      typeof bundleId !== 'string' ||
      bundleId.length === 0
    ) {
      return { ok: false, reason: 'invalid_request' };
    }
    if (!isEligibleFinalBundleId(bundleId) || isPolicyDeniedBundle(bundleId)) {
      if (isAppId(bundleId)) {
        finalScreenshots.suppress(rootConversationId, bundleId);
      }
      return { ok: false, reason: 'denied' };
    }
    if (isScreenLocked) {
      return { ok: false, reason: 'screen_locked' };
    }
    const controlled = finalScreenshots.controlledBundleId(
      rootConversationId,
      bundleId
    );
    if (!controlled) {
      return { ok: false, reason: 'not_controlled' };
    }
    if (isPolicyDeniedBundle(controlled)) {
      finalScreenshots.suppress(rootConversationId, controlled);
      return { ok: false, reason: 'denied' };
    }
    // Never disturb an app currently controlled by an active running agent
    // (including in another conversation).
    const activeActors = activeActorIds();
    if (
      activeActors.size > 0 &&
      previews
        .previewTargets()
        .some(
          (t: PreviewTarget) =>
            t.mode === 'window' &&
            t.appId.toLowerCase() === controlled.toLowerCase() &&
            activeActors.has(t.actorId)
        )
    ) {
      return { ok: false, reason: 'unavailable' };
    }
    try {
      try {
        await driver.focusApp(controlled, { noLaunch: true });
      } catch (err) {
        const fenced =
          driver.isUnimplemented('agent_queues') &&
          err instanceof ComputerDriverError &&
          err.code === 'USER_TAKEOVER';
        if (!fenced || !(await clearStaleGlobalAbort())) {
          if (fenced && isScreenLocked) {
            return { ok: false, reason: 'screen_locked' };
          }
          throw err;
        }
        const rechecked = finalScreenshots.controlledBundleId(
          rootConversationId,
          bundleId
        );
        if (!rechecked) {
          return { ok: false, reason: 'not_controlled' };
        }
        await driver.focusApp(rechecked, { noLaunch: true });
      }
      return { ok: true };
    } catch (err) {
      const code =
        err instanceof ComputerDriverError ? err.code : undefined;
      if (
        code === 'APP_DENIED' ||
        code === 'APP_NOT_ALLOWED' ||
        code === 'APP_BLOCKED_BY_USER'
      ) {
        finalScreenshots.suppress(rootConversationId, controlled);
        return { ok: false, reason: 'denied' };
      }
      if (code === 'SCREEN_LOCKED') {
        return { ok: false, reason: 'screen_locked' };
      }
      log(`[DesktopHost] openFinishedApp(${controlled}) failed: ${String(err)}`);
      if (code === 'SCREEN_CHANGED') {
        return { ok: false, reason: 'not_running' };
      }
      return { ok: false, reason: 'unavailable' };
    }
  };

  return {
    registration: hostRegistration,
    helper,
    driver,
    occludedFreezePolicy,
    preview,
    stopAgent,
    takeOver,
    handBack,
    stopAll,
    resume,
    revokeViewerDevice: (id: string) => viewer?.revokeDevice(id) ?? false,
    setScreenLocked: (l: boolean) => {
      if (l !== isScreenLocked) {
        isScreenLocked = l;
        if (l) {
          screenLockEpoch++;
          noteFgStageUserTakeover();
          registration.onScreenLocked?.();
        }
      }
      sender?.setScreenLocked(l);
    },
    isScreenLocked: () => isScreenLocked,
    ...(raiseHubWindow
      ? {
          shouldFocusOnAttention: () => {
            const canRaise = (): boolean =>
              !stopped && !isScreenLocked && !latest?.paused && !userStopped;
            if (!canRaise()) {
              return false;
            }
            if (registration.hasForegroundControl?.()) {
              return true;
            }
            if (helper.running === false || controlledAppIds().size === 0) {
              return false;
            }
            return driver.focusedAppIdIfRunning().then((front: string | undefined) => {
              const norm = front ? normalizeAppId(front) : undefined;
              return !!norm && canRaise() && controlledAppIds().has(norm);
            });
          },
          focusHub: async (windowId?: unknown) => {
            if (stopped || isScreenLocked) {
              return false;
            }
            const first = await raiseHubWindow(helper, windowId);
            if (first === 'ok') {
              return true;
            }
            if (first === 'fenced' && (await clearStaleGlobalAbort())) {
              return (await raiseHubWindow(helper, windowId)) === 'ok';
            }
            return false;
          },
        }
      : {}),
    syncAppLocks: () => appLock.sync(),
    exitFgStageSplit,
    getFinalScreenshots: (root: string) => finalScreenshots.get(root),
    dismissFinalScreenshots: (root: string, bundleId?: string) => {
      if (isFinalRootConversationId(root)) {
        if (bundleId === undefined) {
          bumpFinalCaptureGensForRoot(root);
        } else if (typeof bundleId === 'string' && bundleId) {
          bumpFinalCaptureGen(root, bundleId);
        }
      }
      finalScreenshots.dismiss(root, bundleId);
    },
    clearConversationFinalScreenshots: (root: string) => {
      if (isFinalRootConversationId(root)) {
        bumpFinalCaptureGensForRoot(root);
      }
      finalScreenshots.clearConversation(root);
      if (root && heldFgStage?.ownerRootConversationId === root) {
        void exitFgStageSplit('teardown');
      }
    },
    syncFinalScreenshotPolicies,
    openFinishedApp,
    stop: async () => {
      if (stopped) {
        return;
      }
      stopped = true;
      clearInterval(killTimer);
      pendingFinalCaptures.length = 0;
      finalCaptureGens.clear();
      finalizedActors.clear();
      finalScreenshots.clearAll();
      occludedFreezePolicy.clearAll();
      takeovers.clear();
      activities.clear();
      clearHeldFgStage('teardown');
      appLock.stop();
      sender?.closeAll();
      transport?.stop();
      await manager?.stop();
      await hostRegistration.dispose();
      await viewer?.dispose();
      helper.stop();
    },
  };
}

function safe(f: () => void, log: (msg: string) => void): void {
  try {
    f();
  } catch (err) {
    log(`[DesktopHost] embedder hook failed: ${String(err)}`);
  }
}
