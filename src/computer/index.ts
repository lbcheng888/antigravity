import * as fs from 'fs';
import * as path from 'path';
import {
  app,
  powerMonitor,
  safeStorage,
  screen,
  systemPreferences,
  type BrowserWindow,
  type Display,
} from 'electron';
import { AppPolicyStore } from './appPolicyStore';
import {
  AppConsent,
  type CodeIdentity,
  type CodeIdentityReadOptions,
} from './appConsent';
import { AppIconCache } from './appIconCache';
import type { AppIcon } from './appIconFormat';
import { appPolicyHooks } from './appPolicyHooks';
import { getMainActuatorClient } from '../actuator/mainClient';
import {
  clearSavedPause,
  confinementCap,
  killSwitchEngaged,
  persistedActuatorId,
} from '../desktopHost/config';
import { getAppStoragePath } from '../paths';
import { StorageManager } from '../storage';
import { probeHelperOnce, type HelperProbeResult } from './desktopHelper';
import { ActuatorGrants, type MacGrants } from './actuatorGrants';
import { IdleHelperProbe } from './idleProbe';
import {
  startComputerTray,
  windowsRaiseHubWindow,
  type ComputerTrayHandle,
  type ComputerTrayHost,
} from './computerTray';
import {
  getFocusedHubWindow,
  getHubWebContents,
  getLastFocusedLocalHubWindow,
} from '../utils';
import {
  MIN_WINDOW_WIDTH,
  setTransientWindowBoundsActive,
} from '../windowState';
import { createHubFgStageController } from './fgStage';
import { loadHubWindowSpaceBridge } from './hubWindowSpace';
import {
  createScriptJailRunner,
  type ScriptRunnerLike,
} from './scriptJailRunner';
import {
  cuaEnv,
  helperEnv,
  isComputerUseEnabled,
  resolveMaxPreviewSlots,
  stopAllShortcut,
  type CuaEnv,
  type StorageItems,
} from './gate';
import { startDesktopHost } from '../desktopHost/host';
import {
  FINAL_SCREENSHOTS_ALL_ROOTS,
  type FinalAppScreenshot,
} from '../desktopHost/finalScreenshots';
import {
  configurePreviewWebRtc as configurePreviewWebRtcImpl,
  notifyPreviewBrowserDenied,
  notifyPreviewFgStageTransition,
  notifyPreviewFinalScreenshots,
  notifyPreviewStopAll,
  setPreviewActiveAgents,
  setPreviewActiveAgentScopes,
  setPreviewAgentsActive,
  type FgStageTransitionEvent,
} from './previewViewers';
import {
  BrowserDeniedDeduper,
  type ComputerBrowserDeniedEvent,
} from './browserDeniedNotice';
import { PermissionGuide, resolveGuideApp } from './permissionGuide';
import { watchScreenLock } from './screenLock';
import type {
  ParkedConfirmChoice,
  ParkedOp,
} from '../computerActuator/parkedOps';
import type {
  TrayAttentionKind,
  TrayHostState,
} from './desktopTrayController';
import type { PermissionsIpcDeps } from './permissionsIpc';

export {
  clearSavedPause,
  confinementCap,
  KILL_SWITCH_FILE,
  killSwitchEngaged,
  makeActuatorId,
  persistedActuatorId,
} from '../desktopHost/config';

export interface DesktopDisplayGeometry {
  display_id: number;
  width_points: number;
  height_points: number;
  width_pixels: number;
  height_pixels: number;
  scale_factor: number;
}

export interface DesktopProbeInfo {
  ok: true;
  protocol_version: number;
  helper_version: string;
  confinement_version: number;
  agent_queues?: boolean;
  sensitive_gate?: number;
  window_coordinates?: number;
  foreground_step?: number;
  fg_restore?: number;
  drag_waypoints?: number;
  extended_window_pointer?: number;
  unsupported_reasons?: number;
  bg_keys?: string;
  bg_type?: string;
  bg_window_pointer?: string;
  os_version: string;
  geometry: DesktopDisplayGeometry;
  grants: {
    accessibility: boolean;
    screen_recording: boolean;
  };
  [key: string]: unknown;
}

export interface ResolvedPreviewConfig {
  preview?: {
    rtcPath?: string;
    localPort?: boolean;
    maxSlots: number;
  };
  rtcMissing: boolean;
  remoteView?: {
    desktopLabel: string;
    pairingFile: string;
  };
}

export interface PlatformHostAdapter {
  platform: NodeJS.Platform;
  helperArgs: (pid: number, execPath: string) => string[];
  idleProbe?: () => Promise<DesktopProbeInfo | HelperProbeResult>;
  scriptPath?: () => string | undefined;
  scriptRunner?: (opts: { onSandboxFailed: () => void }) => ScriptRunnerLike;
  resolvePreview: (
    e: CuaEnv,
    items: StorageItems,
    userData: string,
  ) => ResolvedPreviewConfig;
  onHelperGrants?: (g: Partial<MacGrants>) => void;
  focusOnAttention?: boolean;
  raiseWindow?: (
    win: BrowserWindow,
    host: ComputerTrayHost | undefined,
  ) => void | Promise<unknown>;
  bgPermissive: boolean;
  browserDeniedNotices: boolean;
  appPolicies: boolean;
  permissionsIpcDeps: () => Partial<PermissionsIpcDeps>;
}

export interface RegisterComputerUseOptions {
  adapter?: PlatformHostAdapter;
  client?: ReturnType<typeof getMainActuatorClient>;
}

export interface FgStageStateSnapshot {
  active: boolean;
  splitHeld: boolean;
  stageState: string;
  stagedSessionId?: string;
}

interface HubFgStageControllerLike {
  getState?: () => { stageState: string; stagedSessionId?: string };
  isActiveForWindow?: (win: BrowserWindow) => boolean;
  isSplitHeldForWindow?: (win: BrowserWindow) => boolean;
  getStateForWindow?: (win: BrowserWindow) => FgStageStateSnapshot;
  enter: (bundleId: string, actorIds: readonly string[], options?: unknown) => unknown;
  exit: (reason: string) => void;
}

interface DesktopHostHandle extends ComputerTrayHost {
  preview?: unknown;
  driver: {
    supportsCodeIdentity?: boolean;
    appIcon(
      appKey: string,
      opts: CodeIdentityReadOptions,
    ): Promise<CodeIdentity | undefined>;
  };
  registration: {
    confirmations: {
      get(displayId: string, viewer: number): ParkedOp | undefined;
      record(
        displayId: string,
        choice: ParkedConfirmChoice,
        viewer: number,
      ): unknown;
    };
    refreshHello(): Promise<void>;
    onAppPoliciesChanged(): void;
  };
  getFinalScreenshots(rootConversationId: string): FinalAppScreenshot[];
  dismissFinalScreenshots(rootConversationId: string, bundleId?: string): void;
  clearConversationFinalScreenshots(rootConversationId: string): void;
  openFinishedApp(
    rootConversationId: string,
    bundleId: string,
  ): Promise<unknown>;
  syncFinalScreenshotPolicies(): void;
  syncAppLocks(): void;
  exitFgStageSplit?: (reason: string) => Promise<boolean>;
  setScreenLocked(locked: boolean): void;
  stop(): Promise<void>;
}

export interface FocusHubStageWindowOptions {
  platform?: NodeJS.Platform;
  focusApp?: (opts: { steal: boolean }) => void;
  isWindowFocused?: (win: BrowserWindow) => boolean;
  canFocusContentsAfterRaise?: (win: BrowserWindow) => boolean;
  raiseWindow?: (
    win: BrowserWindow,
  ) => void | boolean | Promise<void | boolean | unknown>;
  focusContents?: (win: BrowserWindow) => void;
}

/** The overrides computer use reads: none (no AGY_*) in a packaged app. */
function env(): CuaEnv {
  return cuaEnv(process.env, app.isPackaged);
}

/**
 * Whether computer use should run for `items` (defaults to current app storage;
 * see src/computer/gate.ts): the running OS's flag (`enable-agy-hub-cua-macos`
 * / `enable-agy-hub-cua-windows`) as an override in app storage, else the
 * server flag value mendelFlagSync synced there (AGY_ENABLE_CUA=1 in an
 * unpackaged build wins). Evaluated at startup and on live app storage changes.
 */
export function evaluateComputerUseEnabled(items?: StorageItems): boolean {
  if (!computerUseSupportedHere()) {
    return false;
  }
  return isComputerUseEnabled(
    items ?? appItems(),
    process.env,
    app.isPackaged,
    process.platform,
  );
}

/**
 * Whether computer use is enabled at startup from persisted app storage
 * (delegates to {@link evaluateComputerUseEnabled}).
 */
export function computerUseEnabledAtStartup(): boolean {
  return evaluateComputerUseEnabled();
}

/**
 * Whether this machine can run computer use at all, whatever the flag says:
 * - macOS 14+ (the helper's ScreenCaptureKit APIs; the build target);
 * - Windows 10+ with the helper .exe present. No Hub build ships that .exe
 *   yet, so on Windows the flag alone turns nothing on.
 */
export function computerUseSupportedHere(
  platform: NodeJS.Platform = process.platform,
  osMajor: number = systemMajor(),
  exists: (p: string) => boolean = fs.existsSync,
): boolean {
  switch (platform) {
    case 'darwin':
      return osMajor >= 14;
    case 'win32':
      return osMajor >= 10 && exists(desktopHelperPath(platform));
    default:
      return false;
  }
}

/** The app storage items (the startup settings), {} if unreadable. */
function appItems(): StorageItems {
  try {
    return new StorageManager(getAppStoragePath()).getItemsSync();
  } catch (err) {
    console.error('[ComputerUse] could not read app storage:', err);
    return {};
  }
}

/**
 * The running OS's major version (Electron): e.g. 15 on macOS 15.1, 10 on
 * Windows 10 and 11 (both are 10.0.x); 0 when unknown.
 */
function systemMajor(): number {
  const v =
    typeof process.getSystemVersion === 'function'
      ? process.getSystemVersion()
      : '';
  return Number.parseInt(v.split('.')[0] ?? '', 10) || 0;
}

/** Bundled helper constants (desktop-helper/Common.swift, Confinement.swift). */
export const BUNDLED_HELPER_PROTOCOL = 1;
export const BUNDLED_HELPER_VERSION = '0.2.0';
export const BUNDLED_HELPER_CONFINEMENT = 3;

/**
 * The Hub main process's TCC grants, read without prompting: what
 * {@link idleHelperProbe} reports (the helper, the Hub's child, is charged to
 * the same responsible process, so it has the same grants). Accessibility
 * updates live; Electron caches the Screen Recording read for the Hub's
 * lifetime, so a new grant shows after a relaunch.
 */
export function hubTccGrants(): {
  accessibility: boolean;
  screen_recording: boolean;
} {
  return {
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    screen_recording: systemPreferences.getMediaAccessStatus('screen') === 'granted',
  };
}

/**
 * The surface info from Electron: the main display, the Hub process's TCC
 * grants ({@link hubTccGrants}) and the bundled helper's versions. The
 * fallback for {@link idleHelperProbe} when the helper's probe fails.
 */
export function electronHelperProbe(): DesktopProbeInfo {
  const d = screen.getPrimaryDisplay();
  const scale = d.scaleFactor || 1;
  return {
    ok: true,
    protocol_version: BUNDLED_HELPER_PROTOCOL,
    helper_version: BUNDLED_HELPER_VERSION,
    confinement_version: BUNDLED_HELPER_CONFINEMENT,
    agent_queues: true,
    os_version:
      typeof process.getSystemVersion === 'function'
        ? `macOS ${process.getSystemVersion()}`
        : 'macOS',
    geometry: {
      display_id: d.id,
      width_points: d.bounds.width,
      height_points: d.bounds.height,
      width_pixels: Math.round(d.bounds.width * scale),
      height_pixels: Math.round(d.bounds.height * scale),
      scale_factor: scale,
    },
    grants: hubTccGrants(),
  };
}

/**
 * The grants the actuator's Hello last carried (actuatorGrants.ts): the
 * permission card shows these, not the Hub's own read.
 */
export const actuatorGrants = new ActuatorGrants();

/**
 * What an idle Hello (the helper hasn't started) reports: the Hub's read,
 * minus a grant the helper reported missing in this run (actuatorGrants.ts).
 */
function idleGrants(since: number): {
  accessibility: boolean;
  screen_recording: boolean;
} {
  const hub = hubTccGrants();
  const g = actuatorGrants.idle(
    {
      accessibility: hub.accessibility,
      screenRecording: hub.screen_recording,
    },
    since,
  );
  return { accessibility: g.accessibility, screen_recording: g.screenRecording };
}

/**
 * The actuator Hello's surface info while the helper hasn't started
 * (idleProbe.ts): a one-shot `agy-desktop-helper probe --no-tcc` (geometry,
 * versions, the frontmost app) with both grants from the Hub main process. It
 * never makes a TCC check in a fresh process, which makes macOS list the app
 * (or re-add a deleted row) and show its alert. Screen Recording is
 * Electron's per-process cached read: the LS sees a new grant after the Hub
 * relaunches, as the card's "Relaunch to finish" says.
 */
let idleSince = 0;
const idleProbe = new IdleHelperProbe<DesktopProbeInfo | HelperProbeResult>({
  probeOnce: () => {
    // The generation this probe started in: if the helper starts (and
    // reports) while it runs, its grants are stale (actuatorGrants.ts).
    idleSince = actuatorGrants.generation();
    return probeHelperOnce(
      desktopHelperPath(),
      helperEnv(process.env, app.isPackaged),
      undefined,
      { noTcc: true, bgInput: true },
    );
  },
  hubGrants: () => idleGrants(idleSince),
  fallback: () => ({ ...electronHelperProbe(), grants: idleGrants(idleSince) }),
});

/**
 * The surface info on Windows while the helper hasn't started, from Electron
 * alone. It runs no helper (the Windows helper has no one-shot `probe` mode)
 * and reads no macOS TCC state (those Electron APIs don't exist on Windows).
 *
 * - Geometry is in physical pixels with scale 1, as the Windows helper
 *   reports it.
 * - Both grants are true: Windows has no per-app permission to grant for UI
 *   Automation or window capture, so there is nothing to onboard. Whether UI
 *   Automation actually works is known once the helper runs (its own probe).
 * - Advertises WINDOWS_APP_CONFINEMENT_VERSION, sensitive_gate,
 *   window_coordinates, foreground_step, fg_restore, drag_waypoints,
 *   extended_window_pointer, unsupported_reasons, and background PostMessageW
 *   capabilities for the initial idle Hello; execution-time
 *   describe({live: true}) probes the real binary and fails closed if it
 *   reports lower, missing, or invalid capabilities.
 */
export function windowsIdleProbe(
  d: Pick<Display, 'id' | 'bounds' | 'scaleFactor'>,
  systemVersion: string,
): DesktopProbeInfo {
  const scale = d.scaleFactor || 1;
  const width = Math.round(d.bounds.width * scale);
  const height = Math.round(d.bounds.height * scale);
  return {
    ok: true,
    protocol_version: BUNDLED_HELPER_PROTOCOL,
    helper_version: 'not-started',
    confinement_version: BUNDLED_HELPER_CONFINEMENT,
    sensitive_gate: 1,
    window_coordinates: 1,
    foreground_step: 1,
    fg_restore: 1,
    drag_waypoints: 1,
    extended_window_pointer: 1,
    unsupported_reasons: 1,
    bg_keys: 'ok',
    bg_type: 'ok',
    bg_window_pointer: 'ok',
    os_version: systemVersion ? `Windows ${systemVersion}` : 'Windows',
    geometry: {
      display_id: d.id,
      width_points: width,
      height_points: height,
      width_pixels: width,
      height_pixels: height,
      scale_factor: 1,
    },
    grants: { accessibility: true, screen_recording: true },
  };
}

/**
 * See {@link idleProbe} (macOS) and {@link windowsIdleProbe}. Concurrent
 * calls share one probe.
 */
export function idleHelperProbe(): Promise<
  DesktopProbeInfo | HelperProbeResult
> {
  return (
    platformHostAdapterFor(process.platform)?.idleProbe?.() ?? idleProbe.probe()
  );
}

/**
 * Wires computer use into the Hub main process: the desktop host
 * (src/desktopHost: helper, Mac surface, Layer 2 on the shared main-process
 * ActuatorClient, kill switch, the Stop path, and the P3 live preview) plus
 * what needs Electron: the screen-lock watcher and the userData paths
 * (main.ts tears it down on a confirmed quit). There is no floating HUD and
 * no desktop cursor overlay: Stop lives in the Agents pane and the agent UI,
 * and the pane draws the agents' cursors on its preview. macOS and Windows via
 * {@link PlatformHostAdapter}; a no-op elsewhere.
 */
let host: DesktopHostHandle | undefined;
let unwatchScreenLock: (() => void) | undefined;
/** The menu bar status item's computer-use section (P0-2), when on. */
let computerTray: ComputerTrayHandle | undefined;
/** Listeners notified whenever {@link computerTray} starts or is cleared. */
const computerTrayActiveListeners = new Set<(active: boolean) => void>();

function setComputerTray(next: ComputerTrayHandle | undefined): void {
  const prevActive = computerTray !== undefined;
  computerTray = next;
  const nextActive = next !== undefined;
  if (prevActive === nextActive) {
    return;
  }
  for (const cb of [...computerTrayActiveListeners]) {
    try {
      cb(nextActive);
    } catch (err) {
      console.error('[ComputerUse] tray state listener failed:', err);
    }
  }
}

function clearComputerTray(): void {
  const prev = computerTray;
  try {
    prev?.dispose();
  } finally {
    setComputerTray(undefined);
  }
}

/** Whether the computer-use tray section is currently active. */
export function isComputerTrayActive(): boolean {
  return computerTray !== undefined;
}

/** Subscribes to transitions of {@link isComputerTrayActive}. */
export function onComputerTrayActiveChanged(
  cb: (active: boolean) => void,
): () => void {
  computerTrayActiveListeners.add(cb);
  return () => {
    computerTrayActiveListeners.delete(cb);
  };
}

/** Monotonic host lifecycle generation; guards async callbacks once teardown starts. */
let hostGeneration = 0;
/** Generation currently draining inside `unregisterComputerUse` (purge-only). */
let teardownGeneration = 0;

/**
 * Path of the desktop helper next to the language server binary: the Swift
 * helper on macOS, `agy-desktop-helper.exe` on Windows.
 */
export function desktopHelperPath(
  platform: NodeJS.Platform = process.platform,
): string {
  const name =
    platform === 'win32' ? 'agy-desktop-helper.exe' : 'agy-desktop-helper';
  return app.isPackaged
    ? path.join(process.resourcesPath, 'bin', name)
    : path.join(__dirname, '..', '..', 'bin', name);
}

/**
 * {@link hubHelperArgs} for Windows, which has no app bundle: the Hub's pid
 * and its executable.
 */
export function windowsHubHelperArgs(pid: number, execPath: string): string[] {
  return ['--hub-pid', String(pid), '--hub-path', execPath];
}

/**
 * Path of agy-desktop-script (script mode's sandboxed child), next to the
 * helper; undefined when it isn't there (supports_script stays off).
 */
export function desktopScriptPath(
  exists: (p: string) => boolean = fs.existsSync,
): string | undefined {
  const p = app.isPackaged
    ? path.join(process.resourcesPath, 'bin', 'agy-desktop-script')
    : path.join(__dirname, '..', '..', 'bin', 'agy-desktop-script');
  return exists(p) ? p : undefined;
}

/**
 * Path of the agy-desktop-rtc sidecar (pion WebRTC, P3 d1), next to the
 * helper; AGY_DESKTOP_RTC overrides it.
 */
export function desktopRtcPath(
  e: CuaEnv = env(),
  platform: NodeJS.Platform = process.platform,
): string {
  if (e.AGY_DESKTOP_RTC) {
    return e.AGY_DESKTOP_RTC;
  }
  const name = platform === 'win32' ? 'agy-desktop-rtc.exe' : 'agy-desktop-rtc';
  return app.isPackaged
    ? path.join(process.resourcesPath, 'bin', name)
    : path.join(__dirname, '..', '..', 'bin', name);
}

/**
 * AGY_DESKTOP_PREVIEW=0 turns the live preview (P3) off; it is on by
 * default in the Hub.
 */
export function previewEnabled(e: CuaEnv = env()): boolean {
  return e.AGY_DESKTOP_PREVIEW !== '0';
}

/**
 * Whether the agy-desktop-rtc sidecar is at `rtcPath`. A checkout run
 * without scripts/install_desktop_rtc.sh has none: the host then starts
 * without the preview, logged here once, instead of every pane open failing
 * with a spawn ENOENT.
 */
export function previewSidecarInstalled(
  rtcPath: string,
  exists: (p: string) => boolean = fs.existsSync,
  log: (m: string) => void = (m) => console.warn(m),
): boolean {
  if (exists(rtcPath)) {
    return true;
  }
  log(
    `[ComputerUse] live preview unavailable: no agy-desktop-rtc at ${rtcPath} (scripts/install_desktop_rtc.sh installs it)`,
  );
  return false;
}

/** Set when the preview is on but its sidecar isn't installed. */
let rtcMissing = false;

/** Whether the preview is off because agy-desktop-rtc isn't installed. */
export function previewSidecarMissing(): boolean {
  return rtcMissing;
}

/**
 * Tracks local Hub UI windows (for Stop IPC on macOS and Windows) and, when
 * the preview is on, lets them reach the desktop host over loopback WebRTC;
 * see previewViewers.ts. Call before the app is ready.
 */
export function configurePreviewWebRtc(
  lsPort: () => number,
  e: CuaEnv = env(),
): void {
  configurePreviewWebRtcImpl(previewEnabled(e), lsPort);
}

/**
 * AGY_DESKTOP_REMOTE_VIEW=1 turns remote viewing (P3-2, paired devices via
 * the LS) on; it is off by default and needs the preview.
 */
export function remoteViewEnabled(e: CuaEnv = env()): boolean {
  return e.AGY_DESKTOP_REMOTE_VIEW === '1' && previewEnabled(e);
}

/** The live preview for the renderer's computer pane, if running. */
export function computerPreview(): unknown {
  return host?.preview;
}

const confirmationAttention = new Set<
  (actorId: string, waiting: boolean) => void
>();

/**
 * P0-1B: an agent starts or stops waiting on the confirmation card (e.g.
 * for the menu bar status item's needs_confirmation). Returns an unsubscribe.
 */
export function onComputerConfirmationAttention(
  cb: (actorId: string, waiting: boolean) => void,
): () => void {
  confirmationAttention.add(cb);
  return () => confirmationAttention.delete(cb);
}

/**
 * P0-1B: the parked op with this display id, as the Hub UI's card shows it
 * (marks it shown to `viewer`); undefined when unknown, expired or gone, or
 * while computer use isn't running.
 */
export function getParkedConfirmation(
  displayId: string,
  viewer: number,
): ParkedOp | undefined {
  return host?.registration.confirmations.get(displayId, viewer);
}

/** P0-1B: records the user's choice on the card (see ParkedOpStore.record). */
export function confirmParkedOp(
  displayId: string,
  choice: ParkedConfirmChoice,
  viewer: number,
): unknown {
  const c = host?.registration.confirmations;
  return c
    ? c.record(displayId, choice, viewer)
    : { ok: false, reason: 'unavailable' };
}

let appPolicyStore: AppPolicyStore | undefined;
let unwatchAppPolicies: (() => void) | undefined;

/**
 * P0-1A: the persistent app permissions (Hub main is the only writer). Made
 * on first use; safeStorage (the Keychain) is touched only when the policy
 * file exists and is read, or on the first write.
 */
export function appPolicies(): AppPolicyStore {
  if (!appPolicyStore) {
    const userData = app.getPath('userData');
    appPolicyStore = new AppPolicyStore({
      file: path.join(userData, 'computer_app_policies.json'),
      keyFile: path.join(userData, 'computer_app_policies.key'),
      keyWrap: () => ({
        available: () => safeStorage.isEncryptionAvailable(),
        encrypt: (b) => safeStorage.encryptString(b.toString('base64')),
        decrypt: (b) => Buffer.from(safeStorage.decryptString(b), 'base64'),
      }),
      log: (m) => console.log(m),
    });
  }
  return appPolicyStore;
}

function canReadComputerCodeIdentity(): boolean {
  return host?.driver.supportsCodeIdentity === true;
}

function canReadComputerAppIcon(): boolean {
  return Boolean(host?.driver);
}

function rawComputerAppIconIdentity(
  appKey: string,
  o: CodeIdentityReadOptions = {},
): Promise<CodeIdentity | undefined> {
  return host?.driver
    ? host.driver.appIcon(appKey, o)
    : Promise.resolve(undefined);
}

let appIconCacheInstance: AppIconCache | undefined;

function appIconCache(): AppIconCache {
  appIconCacheInstance ??= new AppIconCache({
    identity: rawComputerAppIconIdentity,
    isEnabled: canReadComputerAppIcon,
    onlyIfRunning: true,
  });
  return appIconCacheInstance;
}

/**
 * P0-1A H2: an app's signing identity through the helper's code_identity
 * (read-only; may start the helper). Never cached: always queries the helper,
 * observing the reply solely to warm or invalidate the display icon cache.
 * Undefined while computer use is off, on platforms without code_identity, or
 * when no app matches.
 */
export async function computerCodeIdentity(
  appKey: string,
  o: CodeIdentityReadOptions = {},
): Promise<CodeIdentity | undefined> {
  // The Windows helper has no code_identity: no identity, so no consent
  // card or app policy can name an app there.
  if (!canReadComputerCodeIdentity()) {
    return undefined;
  }
  return appIconCache().readIdentity(appKey, o);
}

/**
 * Read-only cached verified display icon for `bundleId` (uses
 * `onlyIfRunning: true` and a non-killing soft timeout on a cache miss so it
 * never cold-spawns the helper or triggers a TCC check, never launches the app,
 * and never prompts). Returns null cleanly for invalid, denied, or unverified
 * apps, while the helper is not yet running, while computer use is off, or on
 * platforms without a display-icon helper op.
 */
export async function getComputerAppIcon(
  bundleId: string,
): Promise<AppIcon | null> {
  if (!canReadComputerAppIcon()) {
    return null;
  }
  return appIconCache().get(bundleId);
}

let appConsentInstance: AppConsent | undefined;

/** P0-1A H2: the consent card's tokens (see appConsent.ts). */
export function appConsent(): AppConsent {
  appConsentInstance ??= new AppConsent({
    identity: computerCodeIdentity,
    store: appPolicies,
    log: (m) => console.log(m),
  });
  return appConsentInstance;
}

/**
 * The user's Stop all from the Hub UI: the same host path as the live
 * preview's `stopAll` viewer message, so it works without a preview session.
 * A no-op while computer use isn't running.
 */
export async function stopAllComputerAgents(detail: string): Promise<void> {
  await host?.stopAll(detail, 'pane');
}

/**
 * The user stopped one agent from the Hub UI: the same host path as the live
 * preview's `stopAgent` viewer message. A no-op while computer use isn't
 * running.
 */
export function stopComputerAgent(actorId: string): void {
  host?.stopAgent(actorId);
}

/** Retained post-control final screenshots for `rootConversationId` (newest first). */
export function getComputerFinalScreenshots(
  rootConversationId: string,
): FinalAppScreenshot[] {
  return host?.getFinalScreenshots(rootConversationId) ?? [];
}

/** Dismisses one finished app or all finished screenshots for `rootConversationId`. */
export function dismissComputerFinalScreenshots(
  rootConversationId: string,
  bundleId?: string,
): void {
  host?.dismissFinalScreenshots(rootConversationId, bundleId);
}

/** Purges all retained final screenshots for a closed/deleted conversation. */
export function clearConversationComputerFinalScreenshots(
  rootConversationId: string,
): void {
  browserDeniedDeduper.forgetConversation(rootConversationId);
  host?.clearConversationFinalScreenshots(rootConversationId);
}

const browserDeniedDeduper = new BrowserDeniedDeduper();

/**
 * Clears per-conversation browser-denied dedupe state (called on LS exit,
 * LS port change, CUA teardown, and app quit).
 */
export function resetComputerBrowserDeniedState(): void {
  browserDeniedDeduper.reset();
}

function handleMacBrowserDenied(
  activeGeneration: number,
  event: ComputerBrowserDeniedEvent,
): void {
  if (activeGeneration !== hostGeneration) {
    return;
  }
  if (browserDeniedDeduper.tryRecordCurrentTurn(event.rootConversationId)) {
    notifyPreviewBrowserDenied(event);
  }
}

/**
 * Brings a finished, non-denied, already-running app controlled in
 * `rootConversationId` to the front (never launches arbitrary apps).
 */
export async function openComputerFinishedApp(
  rootConversationId: string,
  bundleId: string,
): Promise<unknown> {
  if (!host) {
    return { ok: false, reason: 'unavailable' };
  }
  return host.openFinishedApp(rootConversationId, bundleId);
}

/**
 * An agent starts or stops waiting on the user (a permission or confirmation
 * card), for the menu bar status item (P0-2): it sorts first, the title
 * shows `⚠ N`, and a native notification fires if no Hub window is focused.
 * A no-op while the status item is off. The actuator's parked
 * confirmations (P0-1B) set needs_confirmation here; the renderer's cards
 * sync theirs through syncComputerAgentAttention.
 */
export function setComputerAgentAttention(
  actorId: string,
  kind: TrayAttentionKind | null,
): void {
  computerTray?.controller.setAttention(actorId, kind);
}

/**
 * A Hub UI renderer's whole attention snapshot (preload
 * `agyComputerPreview.syncAgentAttention`, validated by permissionsIpc.ts):
 * the actors (subagent cascade ids) whose permission or confirmation card is
 * up. `source` names the renderer; null drops it (reload, destroyed). Actors
 * the actuator hasn't seen yet are listed pending. A no-op while the status
 * item is off.
 */
export function syncComputerAgentAttention(
  source: string,
  snapshot: ReadonlyMap<string, TrayAttentionKind> | null,
): void {
  computerTray?.controller.syncAttention(source, snapshot);
}

function notifyConfirmationAttention(
  actorId: string,
  waiting: boolean,
): void {
  // The menu bar status item (P0-2): the agent sorts first under
  // needs_confirmation while its card is up (no-op when tray is off).
  setComputerAgentAttention(actorId, waiting ? 'needs_confirmation' : null);
  for (const l of confirmationAttention) {
    try {
      l(actorId, waiting);
    } catch (_e) {
      // A listener's failure never affects the actuator.
    }
  }
}

function existingHelperPath(): string | undefined {
  const p = desktopHelperPath('darwin');
  return fs.existsSync(p) ? p : undefined;
}

/**
 * The helper args that name this Hub: its pid and its app bundle (packaged:
 * Antigravity.app; dev: node_modules/electron/dist/Electron.app). The helper
 * refuses every input and read on them (isHub), the only barrier between an
 * agent and the Hub's own consent / confirmation cards.
 */
export function hubHelperArgs(
  pid: number = process.pid,
  execPath: string = process.execPath,
): string[] {
  const args = ['--hub-pid', String(pid)];
  const m = /^(.*?\.app)\/Contents\//.exec(execPath);
  if (m) {
    args.push('--hub-path', m[1]);
  }
  return args;
}

const macHostAdapter: PlatformHostAdapter = {
  platform: 'darwin',
  helperArgs: hubHelperArgs,
  idleProbe: () => idleProbe.probe(),
  scriptPath: () => desktopScriptPath(),
  resolvePreview(e, items, userData) {
    // previewEnabled() alone still gates the viewer allowlist and the pane's
    // agents-active pushes, so the pane auto-opens and can say why.
    if (!previewEnabled(e)) {
      return { rtcMissing: false };
    }
    const rtcPath = desktopRtcPath(e, 'darwin');
    if (!previewSidecarInstalled(rtcPath)) {
      return { rtcMissing: true };
    }
    return {
      preview: {
        rtcPath,
        maxSlots: resolveMaxPreviewSlots(items, process.env, app.isPackaged),
      },
      rtcMissing: false,
      // Remote viewing needs the preview (startDesktopHost throws without).
      ...(remoteViewEnabled(e)
        ? {
            remoteView: {
              desktopLabel: app.getName(),
              pairingFile: path.join(userData, 'desktop_view_pairings.json'),
            },
          }
        : {}),
    };
  },
  onHelperGrants: (g) => actuatorGrants.noteLive(g),
  bgPermissive: true,
  browserDeniedNotices: true,
  appPolicies: true,
  permissionsIpcDeps: () => ({
    onboarding: {
      readGrants: () => {
        const g = hubTccGrants();
        return {
          accessibility: g.accessibility,
          screenRecording: g.screen_recording,
        };
      },
      createGuide: () => {
        let unsub: (() => void) | undefined;
        const guide = new PermissionGuide({
          helperPath: existingHelperPath,
          app: () => resolveGuideApp(process.execPath, app.isPackaged),
          fallbackName: () => app.getName(),
          env: () => helperEnv(process.env, app.isPackaged, 'darwin'),
          // The confirmed quit / computer-use teardown only (not 'before-quit',
          // which runs before the Cmd+Q confirmation, so Cancel would close
          // the guide too). PermissionGuide calls onQuit once synchronously.
          onQuit: (cb) => {
            unsub = onComputerUseTeardown(cb);
          },
        });
        return {
          guide,
          dispose: () => {
            unsub?.();
            unsub = undefined;
          },
        };
      },
    },
    includeAppPolicies: true,
  }),
};

/**
 * Windows host wiring: wires lazy `scriptJail`-backed `scriptRunner` (dark
 * until L1 flips Windows `supportsScript` and `scriptOffered()`). Remote view,
 * `scriptPath` (`agy-desktop-script`), app policies, and `bgPermissive` remain
 * macOS-only (refused by `startDesktopHost` on Windows), along with
 * browser-denied notices and TCC onboarding.
 */
const windowsHostAdapter: PlatformHostAdapter = {
  platform: 'win32',
  helperArgs: windowsHubHelperArgs,
  idleProbe: () =>
    Promise.resolve().then(() =>
      windowsIdleProbe(
        screen.getPrimaryDisplay(),
        typeof process.getSystemVersion === 'function'
          ? process.getSystemVersion()
          : '',
      ),
    ),
  // Lazy Electron scriptJail runner (no startup warm; dark until L1 flips
  // Windows supportsScript and scriptOffered()).
  scriptRunner: ({ onSandboxFailed }) =>
    createScriptJailRunner({
      log: (m) => console.log(m),
      onSandboxFailed,
    }),
  resolvePreview(e, items) {
    // Windows local preview streams exclusively over MessagePort + WebCodecs;
    // omit rtcPath so a skewed renderer can never spawn agy-desktop-rtc or
    // trigger the Windows Firewall modal.
    if (!previewEnabled(e)) {
      return { rtcMissing: false };
    }
    return {
      preview: {
        localPort: true,
        maxSlots: resolveMaxPreviewSlots(items, process.env, app.isPackaged),
      },
      rtcMissing: false,
    };
  },
  focusOnAttention: true,
  raiseWindow: windowsRaiseHubWindow,
  bgPermissive: false,
  browserDeniedNotices: false,
  appPolicies: false,
  permissionsIpcDeps: () => ({}),
};

function platformHostAdapterFor(
  platform: NodeJS.Platform,
): PlatformHostAdapter | undefined {
  switch (platform) {
    case 'darwin':
      return macHostAdapter;
    case 'win32':
      return windowsHostAdapter;
    default:
      return undefined;
  }
}

/**
 * Platform-specific dependencies for `registerComputerPermissionsIpc`.
 * Side-effect-free (safe to call before {@link registerComputerUse}); returns
 * `{}` on Windows and unsupported platforms.
 */
export function computerPermissionsIpcDeps(): Partial<PermissionsIpcDeps> {
  return platformHostAdapterFor(process.platform)?.permissionsIpcDeps() ?? {};
}

/**
 * Registers computer use with the main-process ActuatorClient (by default
 * `getMainActuatorClient()`), which owns the LS connection (port changes,
 * reconnects). Safe to call repeatedly.
 */
export function registerComputerUse(
  opts: RegisterComputerUseOptions = {},
): void {
  const adapter = opts.adapter ?? platformHostAdapterFor(process.platform);
  if (host || !adapter || !computerUseSupportedHere(adapter.platform)) {
    return;
  }
  try {
    const userData = app.getPath('userData');
    // No Stop outlives its turn: drop one an older Hub saved.
    clearSavedPause(path.join(userData, 'desktop_pause.json'));
    const e = env();
    const items = appItems();
    const resolvedPreview = adapter.resolvePreview(e, items, userData);
    rtcMissing = resolvedPreview.rtcMissing;
    // The status item (P0-2): created before the host so the first state
    // (the lease starting) already reaches it.
    setComputerTray(
      startComputerTray({
        host: () => host,
        stopAllShortcut: stopAllShortcut(items),
        mainOwnsConfirmations: true,
        ...(adapter.focusOnAttention ? { focusOnAttention: true } : {}),
        ...(adapter.raiseWindow ? { raiseWindow: adapter.raiseWindow } : {}),
        log: (m) => console.log(m),
      }),
    );
    const scriptPath = adapter.scriptPath?.();
    const activeGeneration = ++hostGeneration;
    const scriptRunner = adapter.scriptRunner?.({
      onSandboxFailed: () => {
        if (activeGeneration === hostGeneration) {
          void refreshComputerHello().catch(() => {});
        }
      },
    });
    const started = startDesktopHost({
      platform: adapter.platform,
      client: (opts.client ?? getMainActuatorClient()) as unknown as Parameters<
        typeof startDesktopHost
      >[0]['client'],
      clientName: opts.client ? 'custom' : 'hub-main',
      helperPath: desktopHelperPath(adapter.platform),
      helperArgs: adapter.helperArgs(process.pid, process.execPath),
      // Packaged: the platform allowlist only (gate.ts; no AGY_*, DYLD_*).
      helperEnv: helperEnv(process.env, app.isPackaged, adapter.platform),
      // Script mode: sandboxed child path (macOS) or pre-built runner (Windows);
      // startDesktopHost rejects passing both.
      ...(scriptPath !== undefined ? { scriptPath } : {}),
      ...(scriptRunner !== undefined ? { scriptRunner } : {}),
      // The helper starts with the first desktop request, not here.
      ...(adapter.idleProbe ? { idleProbe: adapter.idleProbe } : {}),
      ...(adapter.onHelperGrants
        ? {
            onHelperGrants: adapter.onHelperGrants as unknown as Parameters<
              typeof startDesktopHost
            >[0]['onHelperGrants'],
          }
        : {}),
      killSwitch: () => killSwitchEngaged(e),
      maxConfinementVersion: (() =>
        confinementCap(e)) as unknown as () => number,
      actuatorId: persistedActuatorId(
        path.join(userData, 'desktop_endpoint_id'),
      ),
      preview: resolvedPreview.preview,
      ...(resolvedPreview.remoteView
        ? { remoteView: resolvedPreview.remoteView }
        : {}),
      // P0-1B: sensitive-action confirmation, on with computer use (the CUA
      // flag); the Hub UI's card reads and answers it over the preload bridge.
      confirmation: {
        onAttention: notifyConfirmationAttention,
      },
      onStopAll: (ev: { stoppedAgents: number; source: string }) => {
        if (activeGeneration !== hostGeneration) {
          return;
        }
        notifyPreviewStopAll(ev);
      },
      onFinalScreenshots: (update: {
        rootConversationId: string;
        screenshots: readonly FinalAppScreenshot[];
        suppressedBundleIds?: readonly string[];
        allowedBundleIds?: readonly string[];
        policyRevision?: number;
        purgeAll?: boolean;
      }) => {
        const isTeardownPurge =
          host === undefined &&
          activeGeneration === teardownGeneration &&
          update.screenshots.length === 0 &&
          update.allowedBundleIds === undefined;
        if (activeGeneration !== hostGeneration && !isTeardownPurge) {
          return;
        }
        notifyPreviewFinalScreenshots(update as never);
      },
      ...(adapter.browserDeniedNotices
        ? {
            onBrowserDenied: (ev: unknown) => {
              handleMacBrowserDenied(
                activeGeneration,
                ev as ComputerBrowserDeniedEvent,
              );
            },
            onRootTurnIdle: (rootConversationId: string) => {
              if (activeGeneration !== hostGeneration) {
                return;
              }
              browserDeniedDeduper.advanceTurn(rootConversationId);
            },
          }
        : {}),
      // Background input (always on with computer use).
      bgInput: {
        enabled: () => true,
      },
      // P0-3B: AX snapshot diffs (always on with computer use).
      axDiff: {
        enabled: () => true,
      },
      // Side-by-side foreground stage mode (always on with computer use).
      fgStage: {
        enabled: () => true,
        controller: (fgStageController = makeHubFgStageController(
          activeGeneration,
          adapter,
        )) as unknown as NonNullable<
          Parameters<typeof startDesktopHost>[0]['fgStage']
        >['controller'],
      },
      // Full-screen perimeter glow + HUD banner during foreground control.
      fgScreenIndicator: {
        enabled: () => true,
      },
      // Background AppLock pass-through.
      bgPassthrough: {
        enabled: () => true,
      },
      ...(adapter.bgPermissive
        ? {
            // Permissive background CUA.
            bgPermissive: {
              enabled: () => true,
            },
          }
        : {}),
      ...(adapter.appPolicies
        ? {
            // P0-1A: the user's persistent app policies. Read at the Hello only
            // while confirmation is on; a user with no policy file never
            // touches the Keychain.
            appPolicy: appPolicyHooks({
              store: appPolicies,
              codeIdentity: computerCodeIdentity,
              onRevoked: () => host?.registration.onAppPoliciesChanged(),
              log: (m) => console.log(m),
            }) as unknown as NonNullable<
              Parameters<typeof startDesktopHost>[0]['appPolicy']
            >,
          }
        : {}),
      onState: (s) => {
        if (activeGeneration !== hostGeneration) {
          return;
        }
        const active = s.agents.filter((a) => !a.stopped);
        setPreviewAgentsActive(Boolean(s.agentActive) && !s.paused);
        setPreviewActiveAgents(active.map((a) => a.actor.id));
        setPreviewActiveAgentScopes(
          active.map((a) => ({
            actorId: a.actor.id,
            rootConversationId: a.rootConversationId,
          })),
        );
        computerTray?.controller.update({
          ...s,
          agentActive: Boolean(s.agentActive),
        } as TrayHostState);
      },
      log: (m) => console.log(m),
    }) as unknown as DesktopHostHandle;
    host = started;
    if (adapter.appPolicies) {
      if (fs.existsSync(path.join(userData, 'computer_app_policies.json'))) {
        started.syncFinalScreenshotPolicies();
      }
      // P0-1A live revocation: any policy change re-sends the Hello at once
      // and syncs final-screenshot 'never' revocations and 'never' -> allow
      // lifts.
      unwatchAppPolicies = appPolicies().onChange(() => {
        started.registration.onAppPoliciesChanged();
        started.syncFinalScreenshotPolicies();
      });
    }
    // The Agents pane says agents wait for an unlock instead of "idle".
    unwatchScreenLock = watchScreenLock(
      powerMonitor,
      (l) => {
        if (l) {
          screenLockGeneration++;
        }
        started.setScreenLocked(l);
      },
      adapter.platform,
    );
    // main.ts's confirmed-quit path calls unregisterComputerUse() (rt P3-21):
    // a bare 'before-quit' hook would run before the Cmd+Q confirmation, so
    // Cancel would leave computer use torn down.
  } catch (err) {
    if (!host) {
      fgStageController = undefined;
      clearComputerTray();
    }
    // Never let computer use break Hub startup.
    console.error('[ComputerUse] failed to register:', err);
  }
}

/**
 * Re-sends the computer actuator's Hello, e.g. after a TCC grant changed, so
 * the LS sees the new permission state at once. A no-op while computer use is
 * off.
 */
export async function refreshComputerHello(): Promise<void> {
  await host?.registration.refreshHello();
}

/** Callbacks run by {@link unregisterComputerUse}. */
const teardownHooks = new Set<() => void>();

/**
 * Runs `cb` on computer use's teardown: main.ts's confirmed quit
 * ({@link unregisterComputerUse}), never before the Cmd+Q confirmation (a
 * bare 'before-quit' hook would, so Cancel would still tear it down; rt
 * P3-21). E.g. the permission guide closes here. Returns an unsubscribe
 * function.
 */
export function onComputerUseTeardown(cb: () => void): () => void {
  teardownHooks.add(cb);
  return () => {
    teardownHooks.delete(cb);
  };
}

/** Active Stage Mode controller for synchronous exit before quit flush. */
let fgStageController: HubFgStageControllerLike | undefined;
/** Monotonic counter bumped on each screen lock to fence async post-raise focus. */
let screenLockGeneration = 0;

/**
 * Restores (if minimized), shows, and focuses the exiting local Hub window
 * after an explicit `user_exit` ("Exit split"). Never called on non-user exits.
 */
export function focusHubStageWindow(
  win: BrowserWindow,
  opts: FocusHubStageWindowOptions = {},
): void {
  if (win.isDestroyed?.() === true) {
    return;
  }
  const wasMinimized = win.isMinimized();
  if (wasMinimized) {
    win.restore?.();
    if (win.isDestroyed?.() === true) {
      return;
    }
  }
  const platform = opts.platform ?? process.platform;
  if (platform === 'darwin') {
    const focusApp =
      opts.focusApp ??
      (typeof app?.focus === 'function'
        ? (focusOpts: { steal: boolean }) => app.focus(focusOpts)
        : undefined);
    focusApp?.({ steal: true });
    if (win.isDestroyed?.() === true) {
      return;
    }
  }
  if (opts.raiseWindow) {
    if (
      opts.isWindowFocused?.(win) === true &&
      !wasMinimized &&
      win.isVisible?.() !== false
    ) {
      opts.focusContents?.(win);
      return;
    }
    win.show?.();
    if (win.isDestroyed?.() === true) {
      return;
    }
    const lifted = opts.raiseWindow(win);
    if (opts.isWindowFocused?.(win) === true) {
      if (win.isDestroyed?.() !== true) {
        opts.focusContents?.(win);
      }
      return;
    }
    if (
      lifted !== undefined &&
      lifted !== null &&
      typeof (lifted as PromiseLike<unknown>).then === 'function'
    ) {
      void Promise.resolve(lifted)
        .then((raised) => {
          if (
            raised !== false &&
            win.isDestroyed?.() !== true &&
            win.isMinimized() !== true &&
            win.isVisible?.() !== false &&
            (opts.isWindowFocused ? opts.isWindowFocused(win) : true) &&
            (opts.canFocusContentsAfterRaise
              ? opts.canFocusContentsAfterRaise(win)
              : true)
          ) {
            opts.focusContents?.(win);
          }
        })
        .catch(() => {});
      return;
    }
  } else {
    win.show?.();
    if (win.isDestroyed?.() === true) {
      return;
    }
    win.focus?.();
  }
  if (win.isDestroyed?.() !== true) {
    opts.focusContents?.(win);
  }
}

function makeHubFgStageController(
  activeGeneration: number,
  adapter: PlatformHostAdapter | undefined,
): HubFgStageControllerLike {
  const targetPlatform = adapter?.platform ?? process.platform;
  const raiseWindow = adapter?.raiseWindow;
  const spaceBridge =
    targetPlatform === 'darwin'
      ? loadHubWindowSpaceBridge({
          isPackaged: app?.isPackaged,
          log: (m) => console.log(m),
        })
      : undefined;
  // Keep Windows on 0.38 + MIN_WINDOW_WIDTH (with dynamic flex disabled) until
  // `desktophelper_windows` (`overlay_pure.{h,cc}`) moves off its 0.38 ratio,
  // avoiding a dead gap between Hub and the Windows helper's right-pane slot.
  const win32StageOverrides =
    targetPlatform === 'win32'
      ? {
          ratio: 0.38,
          minHubWidth: MIN_WINDOW_WIDTH,
          allowDynamicFlex: false,
        }
      : {};
  const controller = createHubFgStageController({
    ...win32StageOverrides,
    platform: targetPlatform,
    // Only `createWindow`-registered local Hub windows (never unregistered dialogs).
    getTargetWindow: () => getLastFocusedLocalHubWindow(),
    getPrimaryWorkArea: () => screen.getPrimaryDisplay().workArea,
    // Keep Hub's stage display `D_hub` on the primary display (matching full-screen
    // capture and pointer bounds while pulling secondary-display target windows onto
    // primary); expose per-display ID + work-area lookup so single-step cross-display
    // user moves of staged Hub still register cleanly as user adjustments, and wire
    // the macOS own-window CGS Space bridge for single-Space cross-Space co-location.
    ...(targetPlatform === 'darwin'
      ? {
          getDisplayIdForWindow: (win: BrowserWindow) => {
            try {
              const bounds =
                win.isMaximized?.() === true &&
                typeof win.getNormalBounds === 'function'
                  ? win.getNormalBounds()
                  : win.getBounds();
              const id = screen.getDisplayMatching(bounds).id;
              return typeof id === 'number' &&
                Number.isSafeInteger(id) &&
                id > 0 &&
                id <= 4294967295
                ? id
                : undefined;
            } catch {
              return undefined;
            }
          },
          getWorkAreaForDisplayId: (displayId: number) => {
            try {
              return screen.getAllDisplays().find((d) => d.id === displayId)
                ?.workArea;
            } catch {
              return undefined;
            }
          },
          ...(spaceBridge ? { spaceBridge } : {}),
          log: (m: string) => console.log(m),
        }
      : {}),
    focusWindow: (win) => {
      if (activeGeneration !== hostGeneration) {
        return;
      }
      const bwin = win as BrowserWindow;
      const activeHost = host;
      const exitSessionId = controller.getState?.().stagedSessionId;
      const exitLockGeneration = screenLockGeneration;
      focusHubStageWindow(bwin, {
        platform: targetPlatform,
        ...(raiseWindow
          ? {
              isWindowFocused: (target) => getFocusedHubWindow() === target,
              canFocusContentsAfterRaise: () => {
                const state = controller.getState?.();
                return (
                  activeGeneration === hostGeneration &&
                  host === activeHost &&
                  activeHost?.isScreenLocked?.() !== true &&
                  screenLockGeneration === exitLockGeneration &&
                  fgStageController === controller &&
                  state?.stageState === 'IDLE' &&
                  state.stagedSessionId === exitSessionId
                );
              },
              raiseWindow: (target) => raiseWindow(target, activeHost),
            }
          : {}),
        focusContents: (target) => {
          if (activeGeneration !== hostGeneration) {
            return;
          }
          const hubWc = getHubWebContents(target);
          if (hubWc && !hubWc.isDestroyed?.() && !hubWc.isFocused?.()) {
            hubWc.focus?.();
          }
        },
      });
    },
    setTransientBounds: (win, active: boolean) =>
      setTransientWindowBoundsActive(win as BrowserWindow, active),
    onTransition: (event) => {
      if (activeGeneration !== hostGeneration) {
        return;
      }
      notifyPreviewFgStageTransition(
        getHubWebContents(event.win as BrowserWindow),
        event,
      );
    },
    onWindowClosed: () => {
      if (activeGeneration !== hostGeneration) {
        return;
      }
      void host?.exitFgStageSplit?.('teardown');
    },
    onWindowUntiled: () => {
      if (activeGeneration !== hostGeneration) {
        return;
      }
      host?.syncAppLocks();
    },
  }) as unknown as HubFgStageControllerLike;
  return controller;
}

/** Whether `win` is actively tiled in `FG_TILED` foreground stage mode. */
export function isComputerFgStageActiveForWindow(win: BrowserWindow): boolean {
  return fgStageController?.isActiveForWindow?.(win) ?? false;
}

/** Whether `win` currently holds an exitable foreground-stage session. */
export function isComputerFgStageSplitHeldForWindow(
  win: BrowserWindow,
): boolean {
  return fgStageController?.isSplitHeldForWindow?.(win) ?? false;
}

/** Structured per-window foreground-stage snapshot for `win`. */
export function getComputerFgStageStateForWindow(
  win: BrowserWindow,
): FgStageStateSnapshot {
  return (
    fgStageController?.getStateForWindow?.(win) ?? {
      active: false,
      splitHeld: false,
      stageState: 'IDLE',
    }
  );
}

/**
 * Exits the held foreground-stage split owned by `win`, restoring target and
 * Hub window bounds and returning `true` once acknowledged.
 */
export async function exitComputerFgStageSplitForWindow(
  win: BrowserWindow,
): Promise<boolean> {
  if (!fgStageController?.isSplitHeldForWindow?.(win)) {
    return false;
  }
  if (host?.exitFgStageSplit) {
    return host.exitFgStageSplit('user_exit');
  }
  fgStageController.exit('user_exit');
  return true;
}

/**
 * Synchronously exits Stage Mode and restores any staged Hub bounds before
 * window-state flush or teardown runs.
 */
export function exitComputerFgStage(): void {
  fgStageController?.exit('teardown');
}

/**
 * Unsubscribes (GOING_AWAY), stops the host and runs the teardown hooks
 * ({@link onComputerUseTeardown}).
 */
export async function unregisterComputerUse(): Promise<void> {
  exitComputerFgStage();
  fgStageController = undefined;
  const h = host;
  const stoppingGeneration = h && hostGeneration > 0 ? hostGeneration : 0;
  host = undefined;
  hostGeneration++;
  resetComputerBrowserDeniedState();
  appIconCacheInstance?.clear();
  appIconCacheInstance = undefined;
  if (h) {
    // Push a cross-conversation purge to live (`!isDestroyed()`) registered
    // viewers before tearing down subscriptions (also clearing fallback-only
    // renderer frames), and permit `h.stop()`'s synchronous per-conversation
    // `clearAll()` empty purges while keeping non-empty & state updates fenced.
    notifyPreviewFinalScreenshots({
      rootConversationId: FINAL_SCREENSHOTS_ALL_ROOTS,
      screenshots: [],
      purgeAll: true,
    });
  }
  for (const cb of [...teardownHooks]) {
    try {
      cb();
    } catch (err) {
      console.error('[ComputerUse] teardown hook failed:', err);
    }
  }
  unwatchScreenLock?.();
  unwatchScreenLock = undefined;
  clearComputerTray();
  unwatchAppPolicies?.();
  unwatchAppPolicies = undefined;
  rtcMissing = false;
  setPreviewAgentsActive(false);
  setPreviewActiveAgents([]);
  setPreviewActiveAgentScopes([]);
  if (h) {
    teardownGeneration = stoppingGeneration;
    try {
      await h.stop();
    } finally {
      if (teardownGeneration === stoppingGeneration) {
        teardownGeneration = 0;
      }
    }
  }
}
