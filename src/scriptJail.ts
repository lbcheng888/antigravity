/**
 * Ephemeral, zero-egress Electron Script Jail (`runScriptInJail` / `abortScriptInJail` / `warmScriptJail`).
 *
 * Security & Consumer Contract (for AUIT `CL_0` callers, `scriptJailProtocol === 2`):
 * 1. **Hub-side global FIFO admission & Port-as-admission (`window.addEventListener('message', onPort)`)**:
 *    - Register the `message` listener BEFORE calling `electronNative.runScriptInJail(...)`.
 *    - `runScriptInJail` accepts requests into a main-process global FIFO queue (`QUEUED` state,
 *      bounded at `MAX_QUEUED_JAILS_PER_SENDER = 8` / `MAX_QUEUED_JAILS_GLOBAL = 32`) when the
 *      running caps (`MAX_CONCURRENT_JAILS_PER_SENDER = 4` / `MAX_CONCURRENT_JAILS_GLOBAL = 8`)
 *      are full, and only delivers the `MessagePort` on `agy-script-jail:port` once a jail is
 *      actually assigned (`RUNNING` state).
 *    - The per-script `timeoutMs` clock and `512 MB` RSS watchdog start at jail assignment,
 *      not while waiting in the queue. Callers should start their execution budget, capture
 *      page baselines, and mark active actuation upon receiving the `agy-script-jail-port` event.
 *    - Always verify `event.source === window`, `event.data?.type === 'agy-script-jail-port'`,
 *      `event.data?.jailId === jailId`, and `event.ports[0]` so embedded subframes cannot
 *      spoof the port handoff.
 *    - Generate a fresh random `jailId` (e.g. `crypto.randomUUID()`) per invocation.
 * 2. **Host-side RPC validation (`port.onmessage`)**:
 *    - Stage 1 (`pageFacadeBundle`) executes in the same untrusted Worker realm as Stage 2
 *      (`modelScript`) and is NOT a security boundary (Stage 2 can intercept
 *      `MessagePort.prototype.postMessage` and send arbitrary RPC messages).
 *    - The host handler MUST enforce an explicit per-method allowlist with param schemas
 *      (defined AUIT-side), enforce a per-script operation budget (`maxOps`),
 *      call `electronNative.abortScriptJail(jailId)` on the first fatal/schema/budget error,
 *      and call `port.close()` when the run finishes.
 *    - Host-side first failure wins: classify navigation, domain-gate, and takeover errors
 *      from host-side state rather than trusting `result.errorCode` from the jail.
 */
import {
  app,
  type Event,
  MessageChannelMain,
  type MessagePortMain,
  type ProcessMetric,
  session,
  type Session,
  webContents,
  type WebContents,
  WebContentsView,
} from 'electron';
import * as crypto from 'crypto';
import * as path from 'path';
import { getHubWebContents, getHubWindows } from './utils';
import { executeJavaScriptWhenReady } from './isolatedWorldExec';
import {
  ALLOWED_SCRIPT_JAIL_WORKER_GLOBALS,
  LOCKDOWN_WORKER_GLOBAL_JS,
  SCRIPT_JAIL_LOCKDOWN_CSP,
  SHADOWED_SCRIPT_JAIL_GLOBALS,
} from './scriptJailLockdown';

export { SCRIPT_JAIL_LOCKDOWN_CSP };

export const SCRIPT_JAIL_PROTOCOL_VERSION = 2;
export const SCRIPT_JAIL_PORT_CHANNEL = 'agy-script-jail:port';
export const SCRIPT_JAIL_PORT_MESSAGE_TYPE = 'agy-script-jail-port';
/** Random per-process non-persistent partition so no `<webview partition="...">` can guess it. */
export const SCRIPT_JAIL_PARTITION = `agy-script-jail-${crypto.randomUUID()}`;
/** Blackhole proxy routing all proxyable traffic to dead loopback port 9 without localhost bypass. */
export const SCRIPT_JAIL_BLACKHOLE_PROXY_RULES = 'http://127.0.0.1:9';
export const SCRIPT_JAIL_BLACKHOLE_PROXY_BYPASS_RULES = '<-loopback>';
// Matches the agent browser's 30 s per-script budget.
export const DEFAULT_SCRIPT_JAIL_TIMEOUT_MS = 30000;
export const MAX_SCRIPT_JAIL_TIMEOUT_MS = 30000;
export const MIN_SCRIPT_JAIL_TIMEOUT_MS = 50;
export const SCRIPT_JAIL_ACQUIRE_TIMEOUT_MS = 10000;
/** Timeout for `session.setProxy` inside `hardenScriptJailSession` (strictly below acquire timeout). */
export const SCRIPT_JAIL_SET_PROXY_TIMEOUT_MS = 5000;
/** Budget to wait for a newly launched Windows renderer's `ProcessMetric` to reach untrusted integrity. */
export const SCRIPT_JAIL_SANDBOX_VERIFY_TIMEOUT_MS = 1000;
/** Poll interval while waiting for transient Windows renderer `ProcessMetric` startup states. */
export const SCRIPT_JAIL_SANDBOX_VERIFY_POLL_MS = 25;
export const MAX_CONCURRENT_JAILS_PER_SENDER = 4;
export const MAX_CONCURRENT_JAILS_GLOBAL = 8;
export const MAX_QUEUED_JAILS_PER_SENDER = 8;
export const MAX_QUEUED_JAILS_GLOBAL = 32;
export const SCRIPT_JAIL_POOL_TARGET_IDLE = 2;
/** Idle duration with no active/queued runs before closing pre-warmed jails. */
export const SCRIPT_JAIL_POOL_IDLE_TTL_MS = 5 * 60000;
export const MAX_CONSECUTIVE_IDLE_DEATHS = 3;
export const MAX_SCRIPT_JAIL_RSS_KB = 512 * 1024;
export const SCRIPT_JAIL_RSS_POLL_INTERVAL_MS = 200;
export const MAX_SCRIPT_JAIL_RESULT_BYTES = 1024 * 1024;
/** Maximum JSON-encoded `params` size (UTF-8 bytes) under `lockdownGlobals`. */
export const MAX_SCRIPT_JAIL_RPC_PARAMS_BYTES = 64 * 1024;
/** Maximum JSON node count in `params` under `lockdownGlobals`. */
export const MAX_SCRIPT_JAIL_RPC_PARAMS_NODES = 1024;
export const MAX_SCRIPT_JAIL_ERROR_MESSAGE_LENGTH = 4096;
export const MAX_SCRIPT_JAIL_ERROR_DETAIL_CODE_LENGTH = 64;
export const MAX_SCRIPT_JAIL_STACK_BYTES = 2 * 1024;
/** Grace period after `close()` on timeout/abort before SIGKILLing an exclusive hung renderer. */
export const SCRIPT_JAIL_KILL_GRACE_MS = 250;
export const SCRIPT_JAIL_PRELOAD_PATH = path.join(
  __dirname,
  'scriptJailPreload.js',
);

export type ScriptJailWorkerErrorCode =
  | 'FACADE_ERROR'
  | 'SYNTAX_ERROR'
  | 'RUNTIME_ERROR'
  | 'SERIALIZATION_ERROR';

export type ScriptJailErrorCode =
  | ScriptJailWorkerErrorCode
  | 'SCRIPT_ABORTED'
  | 'TIMEOUT'
  | 'JAIL_CRASHED'
  | 'RESOURCE_LIMIT'
  | 'INTERNAL_ERROR'
  | 'SANDBOX_UNAVAILABLE'
  | 'INVALID_REQUEST';

export interface ScriptJailSuccessResult {
  ok: true;
  value?: unknown;
}

export interface ScriptJailFailureDetails {
  errorDetailCode?: string;
  stack?: string;
}

export interface ScriptJailFailureResult {
  ok: false;
  errorCode: ScriptJailErrorCode;
  errorMessage: string;
  errorDetailCode?: string;
  stack?: string;
}

export type ScriptJailResult =
  | ScriptJailSuccessResult
  | ScriptJailFailureResult;

export interface ScriptJailPoolSnapshot {
  poolActivated: boolean;
  idleWarmJails: number;
  idleWarmWebContentsIds: number[];
  warmingJails: number;
  runningJails: number;
  runningIds: string[];
  queuedJails: number;
  queuedIds: string[];
}

export interface ScriptJailTimeoutConfig {
  timeoutMs?: unknown;
}

export interface ScriptJailRequest {
  jailId: string;
  pageFacadeBundle: string;
  modelScript: string;
  timeoutMs?: number;
}

export interface ScriptJailMainRequest extends ScriptJailRequest {
  onPort: (port: MessagePortMain) => void;
  facadeParam?: string;
  lockdownGlobals?: boolean;
  drainPendingRpcs?: boolean;
}

export interface ScriptJailBootstrapParams {
  pageFacadeBundle: string;
  modelScript: string;
  facadeParam?: string;
  lockdownGlobals?: boolean;
  includeErrorDetails?: boolean;
  drainPendingRpcs?: boolean;
}

export interface ScriptJailNavigationEvent {
  isMainFrame?: boolean;
  isSameDocument?: boolean;
}

export interface ScriptJailSenderFrame {
  readonly parent?: unknown;
}

export interface ScriptJailSenderBase {
  readonly id?: number;
  isDestroyed(): boolean;
  getType(): string;
}

export interface ScriptJailSender extends ScriptJailSenderBase {
  readonly id: number;
  on(event: 'destroyed', listener: () => void): unknown;
  on(event: 'render-process-gone', listener: () => void): unknown;
  on(
    event: 'did-start-navigation',
    listener: (details: ScriptJailNavigationEvent) => void,
  ): unknown;
  removeListener(event: 'destroyed', listener: () => void): unknown;
  removeListener(event: 'render-process-gone', listener: () => void): unknown;
  removeListener(
    event: 'did-start-navigation',
    listener: (details: ScriptJailNavigationEvent) => void,
  ): unknown;
  postMessage(
    channel: string,
    message: unknown,
    transfer?: MessagePortMain[],
  ): void;
}

export interface ScriptJailPreloadScript {
  id: string;
}

export interface ScriptJailSession {
  getPreloadScripts(): ScriptJailPreloadScript[];
  unregisterPreloadScript(id: string): void;
  getPreloads?(): string[];
  setPreloads?(preloads: string[]): void;
  webRequest: {
    onBeforeRequest(
      listener: (
        details: unknown,
        callback: (response: { cancel?: boolean }) => void,
      ) => void,
    ): void;
  };
  setPermissionRequestHandler(
    handler: (
      webContents: unknown,
      permission: string,
      callback: (permissionGranted: boolean) => void,
    ) => void,
  ): void;
  setPermissionCheckHandler(handler: () => boolean): void;
  setDevicePermissionHandler(handler: () => boolean): void;
  setDisplayMediaRequestHandler(
    handler: (
      request: unknown,
      callback: (streams: null) => void,
    ) => void,
    opts?: { useSystemPicker?: boolean },
  ): void;
  setCertificateVerifyProc(
    proc: (
      request: unknown,
      callback: (verificationResult: number) => void,
    ) => void,
  ): void;
  setBluetoothPairingHandler(
    handler: (
      details: unknown,
      callback: (response: { confirmed: boolean }) => void,
    ) => void,
  ): void;
  removeAllListeners(
    event:
      | 'select-hid-device'
      | 'select-serial-port'
      | 'select-usb-device'
      | 'select-webauthn-account'
      | 'will-download',
  ): unknown;
  on(
    event: 'select-hid-device',
    listener: (
      event: Event,
      details: unknown,
      callback: (deviceId?: string | null) => void,
    ) => void,
  ): unknown;
  on(
    event: 'select-serial-port',
    listener: (
      event: Event,
      portList: unknown,
      webContents: unknown,
      callback: (portId: string) => void,
    ) => void,
  ): unknown;
  on(
    event: 'select-usb-device',
    listener: (
      event: Event,
      details: unknown,
      callback: (deviceId?: string) => void,
    ) => void,
  ): unknown;
  on(
    event: 'select-webauthn-account',
    listener: (
      event: Event,
      details: unknown,
      callback: (credentialId?: string | null) => void,
    ) => void,
  ): unknown;
  on(
    event: 'will-download',
    listener: (event: Event) => void,
  ): unknown;
  setProxy(config: {
    mode: 'fixed_servers';
    proxyRules: string;
    proxyBypassRules: string;
  }): Promise<void>;
}

export interface ScriptJailPreventableEvent {
  preventDefault(): void;
}

export interface ScriptJailWebContents {
  setWebRTCIPHandlingPolicy(policy: 'disable_non_proxied_udp'): void;
  setWindowOpenHandler(handler: () => { action: 'deny' }): void;
  on(
    event: 'will-navigate',
    listener: (event: ScriptJailPreventableEvent) => void,
  ): unknown;
  on(
    event: 'will-frame-navigate',
    listener: (event: ScriptJailPreventableEvent) => void,
  ): unknown;
  on(
    event: 'will-redirect',
    listener: (event: ScriptJailPreventableEvent) => void,
  ): unknown;
  on(
    event: 'will-attach-webview',
    listener: (event: ScriptJailPreventableEvent) => void,
  ): unknown;
  on(
    event: 'will-prevent-unload',
    listener: (event: ScriptJailPreventableEvent) => void,
  ): unknown;
  on(
    event: 'select-bluetooth-device',
    listener: (
      event: ScriptJailPreventableEvent,
      devices: unknown,
      callback: (deviceId: string) => void,
    ) => void,
  ): unknown;
  on(
    event: 'certificate-error',
    listener: (
      event: ScriptJailPreventableEvent,
      url: string,
      error: string,
      certificate: unknown,
      callback: (isTrusted: boolean) => void,
    ) => void,
  ): unknown;
}

interface LegacyPreloadSession {
  getPreloads?: () => string[];
  setPreloads?: (preloads: string[]) => void;
}

type SenderAbortCallback = (result: ScriptJailFailureResult) => void;

interface SenderWatcher {
  sender: ScriptJailSender;
  callbacks: Set<SenderAbortCallback>;
  onDestroyed: () => void;
  onGone: () => void;
  onNavigate: (details: ScriptJailNavigationEvent) => void;
}

type JailOwner =
  | { kind: 'renderer'; ownerKey: string; sender: ScriptJailSender }
  | {
      kind: 'main';
      ownerKey: string;
      onPort: (port: MessagePortMain) => void;
    };

interface JailRunConfig {
  facadeParam: string;
  lockdownGlobals: boolean;
  includeErrorDetails: boolean;
  drainPendingRpcs: boolean;
}

interface QueuedJailEntry {
  jailId: string;
  owner: JailOwner;
  ownerKey: string;
  req: ScriptJailRequest;
  config: JailRunConfig;
  timeoutMs: number;
  resolveRun: (res: ScriptJailResult) => void;
  detachQueuedWatcher: () => void;
  settleQueued: (res: ScriptJailFailureResult) => void;
}

interface KillTarget {
  pid: number;
  creationTime: number | undefined;
  jailView: WebContentsView;
  jailContents: WebContents;
  isProcessGone: () => boolean;
}

interface ActiveJailEntry {
  ownerKey: string;
  abort: (res?: ScriptJailFailureResult) => void;
  killTarget?: KillTarget;
  abortedByTeardown?: boolean;
}

interface IdleWarmJailEntry {
  jailView: WebContentsView;
  jailContents: WebContents;
  detachIdleListeners: () => void;
}

interface SpawnedJail {
  jailView: WebContentsView;
  jailContents: WebContents;
  spawnEpoch: number;
}

interface AcquiredJail {
  jailView: WebContentsView;
  jailContents: WebContents;
}

type AcquireRaceResult =
  | { kind: 'acquired'; jail: AcquiredJail }
  | { kind: 'early'; res: ScriptJailResult };

type SandboxVerifyOutcome =
  | { kind: 'ok'; pid: number; creationTime: number | undefined }
  | { kind: 'early'; result: ScriptJailFailureResult }
  | { kind: 'crashed'; message: string }
  | { kind: 'unavailable'; reason: string; logFields: string };

interface RawWorkerOutcome {
  ok?: unknown;
  value?: unknown;
  errorCode?: unknown;
  errorMessage?: unknown;
  errorDetailCode?: unknown;
  stack?: unknown;
}

const WORKER_ERROR_CODES: ReadonlySet<string> = new Set([
  'FACADE_ERROR',
  'SYNTAX_ERROR',
  'RUNTIME_ERROR',
  'SERIALIZATION_ERROR',
]);

const MAIN_OWNER_KEY = 'main';
const SHUTDOWN_ERROR_MESSAGE = 'Script jail is shutting down';
const rendererOwnerKey = (senderId: number): string => `renderer:${senderId}`;

const RESERVED_FACADE_PARAMS: ReadonlySet<string> = new Set([
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'with',
  'yield',
  'eval',
  'arguments',
  'console',
  ...SHADOWED_SCRIPT_JAIL_GLOBALS,
]);

class JailSpawnError extends Error {}

const queuedJails = new Map<string, QueuedJailEntry>();
const activeJails = new Map<string, ActiveJailEntry>();
const senderWatchers = new Map<ScriptJailSender, SenderWatcher>();
const pendingKillTimers = new Map<ReturnType<typeof setTimeout>, () => void>();
const idleWarmJails: IdleWarmJailEntry[] = [];
const inFlightWarmups = new Set<Promise<void>>();
/**
 * Strong reference anchor for every live detached `WebContentsView` (warming, idle,
 * running, or orphaned acquire). Because jail views are never attached to a window,
 * dropping the JS `WebContentsView` reference while `webContents` is in use allows V8
 * GC to finalize the C++ view and destroy its `webContents` mid-run.
 */
const liveJailViews = new Set<WebContentsView>();
const hardenedJailWebContents = new WeakSet<object>();
let poolActivated = false;
let shuttingDown = false;
let poolLifecycleEpoch = 0;
let consecutiveIdleDeaths = 0;
let preloadEpoch = 0;
let idleTtlMs = SCRIPT_JAIL_POOL_IDLE_TTL_MS;
let idleEvictionTimer: ReturnType<typeof setTimeout> | undefined;
let idleEvictionDeadlineMs: number | undefined;
let jailSessionInstance: Session | null = null;
let creatingScriptJailSession = false;
let clientCertificatePolicyInstalled = false;

function sandboxUnavailableReason(): string | null {
  if (app.commandLine.hasSwitch('no-sandbox')) {
    return 'Script jail requires Chromium OS sandboxing (--no-sandbox is active)';
  }
  if (app.commandLine.hasSwitch('single-process')) {
    return 'Script jail requires Chromium OS sandboxing (--single-process is active)';
  }
  // Electron checks base::Environment::HasVar("ELECTRON_DISABLE_SANDBOX"),
  // which treats any present value (including '0', 'false', and POSIX '') as
  // set and retries lowercase ASCII.
  if (
    process.env.ELECTRON_DISABLE_SANDBOX !== undefined ||
    process.env.electron_disable_sandbox !== undefined
  ) {
    return 'Script jail requires Chromium OS sandboxing (ELECTRON_DISABLE_SANDBOX is set)';
  }
  return null;
}

/**
 * Returns `true` if the script jail has not been shut down and Chromium OS
 * sandboxing is active (not disabled via `--no-sandbox`, `--single-process`,
 * or `ELECTRON_DISABLE_SANDBOX`).
 */
export function isScriptJailAvailable(): boolean {
  return !shuttingDown && sandboxUnavailableReason() === null;
}

/** Returns `true` if `targetSession` is the dedicated script-jail session. */
export function isScriptJailSession(targetSession: unknown): boolean {
  if (!targetSession || typeof targetSession !== 'object') {
    return false;
  }
  // `app.on('session-created')` fires synchronously inside `session.fromPartition()`.
  return creatingScriptJailSession || targetSession === jailSessionInstance;
}

function getOrCreateScriptJailSession(): Session {
  if (jailSessionInstance) {
    return jailSessionInstance;
  }
  creatingScriptJailSession = true;
  try {
    jailSessionInstance = session.fromPartition(SCRIPT_JAIL_PARTITION, {
      cache: false,
    });
  } finally {
    creatingScriptJailSession = false;
  }
  return jailSessionInstance;
}

/** Returns a read-only snapshot of the script-jail pool and admission queue. */
export function getScriptJailPoolSnapshot(): ScriptJailPoolSnapshot {
  const liveWarmIds: number[] = [];
  for (const entry of idleWarmJails) {
    if (!entry.jailContents.isDestroyed()) {
      liveWarmIds.push(entry.jailContents.id);
    }
  }
  return {
    poolActivated,
    idleWarmJails: liveWarmIds.length,
    idleWarmWebContentsIds: liveWarmIds,
    warmingJails: inFlightWarmups.size,
    runningJails: activeJails.size,
    runningIds: [...activeJails.keys()],
    queuedJails: queuedJails.size,
    queuedIds: [...queuedJails.keys()],
  };
}

/** Waits for all in-flight background pool warmup tasks to settle. */
export async function waitForScriptJailPoolIdle(): Promise<ScriptJailPoolSnapshot> {
  while (inFlightWarmups.size > 0) {
    await Promise.allSettled([...inFlightWarmups]);
  }
  return getScriptJailPoolSnapshot();
}

function closeJailView(
  jailView: WebContentsView | undefined,
  jailContents: WebContents | undefined,
): void {
  if (jailView) {
    liveJailViews.delete(jailView);
  }
  if (jailContents && !jailContents.isDestroyed()) {
    jailContents.close({ waitForBeforeUnload: false });
  }
}

function closeJailViewSafely(
  jailView: WebContentsView | undefined,
  jailContents: WebContents | undefined,
): void {
  try {
    closeJailView(jailView, jailContents);
  } catch {
    // Best-effort cleanup on shutdown, reset, eviction, and error paths.
  }
}

function closeAllLiveJailViewsSafely(): void {
  for (const view of [...liveJailViews]) {
    liveJailViews.delete(view);
    let wc: WebContents | undefined;
    try {
      wc = view.webContents;
    } catch {
      wc = undefined;
    }
    closeJailViewSafely(view, wc);
  }
}

function closeAllIdleWarmJails(): void {
  while (idleWarmJails.length > 0) {
    const entry = idleWarmJails.shift();
    if (!entry) {
      continue;
    }
    try {
      entry.detachIdleListeners();
    } catch {
      // Ignore listener-removal errors during cleanup.
    }
    closeJailViewSafely(entry.jailView, entry.jailContents);
  }
}

function clearIdleEvictionTimer(): void {
  if (idleEvictionTimer !== undefined) {
    clearTimeout(idleEvictionTimer);
    idleEvictionTimer = undefined;
  }
  idleEvictionDeadlineMs = undefined;
}

function recordPoolIdle(reset: boolean): void {
  if (idleEvictionTimer !== undefined) {
    clearTimeout(idleEvictionTimer);
    idleEvictionTimer = undefined;
  }
  if (
    shuttingDown ||
    !poolActivated ||
    activeJails.size > 0 ||
    queuedJails.size > 0
  ) {
    idleEvictionDeadlineMs = undefined;
    return;
  }
  const now = Date.now();
  if (reset || idleEvictionDeadlineMs === undefined) {
    idleEvictionDeadlineMs = now + idleTtlMs;
  }
  if (inFlightWarmups.size > 0) {
    return;
  }
  const delayMs = Math.min(
    idleTtlMs,
    Math.max(0, idleEvictionDeadlineMs - now),
  );
  idleEvictionTimer = setTimeout(() => {
    idleEvictionTimer = undefined;
    if (
      shuttingDown ||
      !poolActivated ||
      activeJails.size > 0 ||
      queuedJails.size > 0 ||
      inFlightWarmups.size > 0
    ) {
      return;
    }
    idleEvictionDeadlineMs = undefined;
    // Deactivate before closing so eviction neither refills nor bumps idle deaths.
    poolActivated = false;
    consecutiveIdleDeaths = 0;
    closeAllIdleWarmJails();
  }, delayMs);
  idleEvictionTimer.unref?.();
}

/**
 * Overrides the warm-pool idle eviction TTL for tests (pass `undefined` to
 * restore {@link SCRIPT_JAIL_POOL_IDLE_TTL_MS}). Never expose over IPC.
 */
export function setScriptJailPoolIdleTtlMsForTests(
  ms: number | undefined,
): void {
  if (ms === undefined) {
    idleTtlMs = SCRIPT_JAIL_POOL_IDLE_TTL_MS;
  } else {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
      throw new RangeError(
        'Script jail pool idle TTL must be a finite non-negative number',
      );
    }
    idleTtlMs = ms;
  }
  if (idleEvictionTimer !== undefined || idleEvictionDeadlineMs !== undefined) {
    recordPoolIdle(true);
  }
}

function readOsPid(wc: WebContents | undefined): number {
  if (!wc) {
    return 0;
  }
  try {
    if (wc.isDestroyed() || typeof wc.getOSProcessId !== 'function') {
      return 0;
    }
    const pid = wc.getOSProcessId();
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0
      ? pid
      : 0;
  } catch {
    return 0;
  }
}

function readProcessMetric(pid: number): ProcessMetric | undefined {
  if (!Number.isInteger(pid) || pid <= 0) {
    return undefined;
  }
  try {
    const matches = app.getAppMetrics().filter((m) => m?.pid === pid);
    return matches.length === 1 ? matches[0] : undefined;
  } catch {
    // Fail safe: callers treat missing metrics as unknown creationTime / unverified.
    return undefined;
  }
}

function tabCreationTime(
  metric: ProcessMetric | undefined,
): number | undefined {
  if (
    metric?.type === 'Tab' &&
    typeof metric.creationTime === 'number' &&
    Number.isFinite(metric.creationTime) &&
    metric.creationTime > 0
  ) {
    return metric.creationTime;
  }
  return undefined;
}

function readPositiveKb(value: unknown): number {
  // Rejects NaN, undefined, <= 0, and -Infinity while keeping +Infinity fail-closed.
  return typeof value === 'number' && value > 0 ? value : 0;
}

function readJailMemoryKb(metric: ProcessMetric): number {
  const workingSetKb = readPositiveKb(metric.memory?.workingSetSize);
  if (process.platform !== 'win32') {
    return workingSetKb;
  }
  return Math.max(
    workingSetKb,
    readPositiveKb(metric.memory?.peakWorkingSetSize),
    readPositiveKb(metric.memory?.privateBytes),
  );
}

function checkJailContentsAlive(jailContents: WebContents): boolean {
  try {
    if (jailContents.isDestroyed()) {
      return false;
    }
    if (
      typeof jailContents.isCrashed === 'function' &&
      jailContents.isCrashed()
    ) {
      return false;
    }
    return true;
  } catch {
    // Treat a throwing liveness probe as a crashed renderer (non-latching).
    return false;
  }
}

/**
 * Verifies on Windows that a `lockdownGlobals` jail renderer is a live
 * sandboxed `'Tab'` process at `'untrusted'` integrity before any script or
 * `MessagePort` is delivered. Retries briefly only for transient startup states
 * (missing PID/metric, `'unknown'`, or `sandboxed: true` + `'low'` prior to
 * `LowerToken()`).
 */
async function verifyJailRendererSandbox(
  jailContents: WebContents,
  earlyExitPromise: Promise<ScriptJailFailureResult>,
  getEarlyResult: () => ScriptJailFailureResult | undefined,
): Promise<SandboxVerifyOutcome> {
  const deadline = performance.now() + SCRIPT_JAIL_SANDBOX_VERIFY_TIMEOUT_MS;
  for (;;) {
    const existingEarly = getEarlyResult();
    if (existingEarly) {
      return { kind: 'early', result: existingEarly };
    }
    if (!checkJailContentsAlive(jailContents)) {
      return {
        kind: 'crashed',
        message: 'Script jail renderer exited before sandbox verification',
      };
    }
    const pid = readOsPid(jailContents);
    const metric =
      pid > 0 && pid !== process.pid ? readProcessMetric(pid) : undefined;
    if (
      pid > 0 &&
      pid !== process.pid &&
      metric?.type === 'Tab' &&
      metric.sandboxed === true &&
      metric.integrityLevel === 'untrusted'
    ) {
      return { kind: 'ok', pid, creationTime: tabCreationTime(metric) };
    }
    const canRetry =
      pid === 0 ||
      (pid !== process.pid &&
        (!metric ||
          (metric.type === 'Tab' &&
            (metric.integrityLevel === 'unknown' ||
              (metric.integrityLevel === 'low' &&
                metric.sandboxed === true)))));
    const remainingMs = deadline - performance.now();
    if (!canRetry || remainingMs <= 0) {
      const lateEarly = getEarlyResult();
      if (lateEarly) {
        return { kind: 'early', result: lateEarly };
      }
      if (!checkJailContentsAlive(jailContents)) {
        return {
          kind: 'crashed',
          message: 'Script jail renderer exited before sandbox verification',
        };
      }
      const timedOut = canRetry && remainingMs <= 0;
      const status =
        pid === process.pid
          ? 'self-pid'
          : pid === 0
            ? 'no-pid'
            : !metric
              ? 'missing'
              : 'mismatch';
      const typeLabel = metric?.type ?? 'none';
      const sandboxedLabel =
        typeof metric?.sandboxed === 'boolean'
          ? String(metric.sandboxed)
          : 'none';
      const integrityLabel = metric?.integrityLevel ?? 'none';
      const logFields = `status=${status} timedOut=${timedOut} type=${typeLabel} sandboxed=${sandboxedLabel} integrityLevel=${integrityLabel}`;
      return {
        kind: 'unavailable',
        reason: `Script jail renderer failed OS sandbox verification (${logFields})`,
        logFields,
      };
    }
    const waitMs = Math.max(
      1,
      Math.ceil(Math.min(SCRIPT_JAIL_SANDBOX_VERIFY_POLL_MS, remainingMs)),
    );
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raced = await Promise.race<
        { kind: 'early'; result: ScriptJailFailureResult } | { kind: 'tick' }
      >([
        earlyExitPromise.then((result) => ({ kind: 'early' as const, result })),
        new Promise<{ kind: 'tick' }>((resolve) => {
          pollTimer = setTimeout(() => resolve({ kind: 'tick' }), waitMs);
          pollTimer.unref?.();
        }),
      ]);
      if (raced.kind === 'early') {
        return raced;
      }
    } finally {
      if (pollTimer !== undefined) {
        clearTimeout(pollTimer);
      }
    }
  }
}

function isPidSharedWithOtherWebContents(
  pid: number,
  targetView: WebContentsView | undefined,
  targetContents: WebContents | undefined,
): boolean {
  for (const view of liveJailViews) {
    if (view === targetView) {
      continue;
    }
    let wc: WebContents | undefined;
    try {
      wc = view.webContents;
    } catch {
      // Fail closed: cannot inspect sibling jail view, so avoid killing PID.
      return true;
    }
    if (wc && wc !== targetContents && readOsPid(wc) === pid) {
      return true;
    }
  }
  try {
    if (typeof webContents?.getAllWebContents !== 'function') {
      // Fail closed: cannot enumerate live WebContents, so avoid killing PID.
      return true;
    }
    for (const wc of webContents.getAllWebContents()) {
      if (wc && wc !== targetContents && readOsPid(wc) === pid) {
        return true;
      }
    }
  } catch {
    // Fail safe: if we cannot enumerate live WebContents, avoid killing the PID.
    return true;
  }
  try {
    for (const win of getHubWindows()) {
      if (!win || win.isDestroyed()) {
        continue;
      }
      const hubWc = getHubWebContents(win);
      if (hubWc && hubWc !== targetContents && readOsPid(hubWc) === pid) {
        return true;
      }
    }
  } catch {
    // Fail closed: if we cannot enumerate Hub windows, avoid killing the PID.
    return true;
  }
  return false;
}

function forceKillExclusiveTab(
  pid: number,
  expectedCreationTime: number | undefined,
  jailView: WebContentsView | undefined,
  jailContents: WebContents | undefined,
  isProcessGone: () => boolean,
  currentMetric?: ProcessMetric,
): boolean {
  if (
    isProcessGone() ||
    !Number.isInteger(pid) ||
    pid <= 0 ||
    pid === process.pid ||
    typeof expectedCreationTime !== 'number' ||
    !Number.isFinite(expectedCreationTime) ||
    expectedCreationTime <= 0
  ) {
    return false;
  }
  if (isPidSharedWithOtherWebContents(pid, jailView, jailContents)) {
    return false;
  }
  // Only kill a live Electron-owned renderer ('Tab') matching the original
  // positive finite creationTime (guards against PID reuse and non-Tab PIDs).
  const currentCreationTime = tabCreationTime(
    currentMetric ?? readProcessMetric(pid),
  );
  if (currentCreationTime !== expectedCreationTime) {
    return false;
  }
  try {
    process.kill(pid, 'SIGKILL');
    return true;
  } catch {
    // Ignore if the process already exited or cannot be signaled.
    return false;
  }
}

function scheduleForceKillIfLingering(
  pid: number,
  initialCreationTime: number | undefined,
  jailView: WebContentsView | undefined,
  jailContents: WebContents | undefined,
  isProcessGone: () => boolean,
): void {
  if (
    isProcessGone() ||
    !Number.isInteger(pid) ||
    pid <= 0 ||
    pid === process.pid ||
    typeof initialCreationTime !== 'number' ||
    !Number.isFinite(initialCreationTime) ||
    initialCreationTime <= 0
  ) {
    return;
  }
  const runKill = (): void => {
    forceKillExclusiveTab(
      pid,
      initialCreationTime,
      jailView,
      jailContents,
      isProcessGone,
    );
  };
  const timer = setTimeout(() => {
    pendingKillTimers.delete(timer);
    runKill();
  }, SCRIPT_JAIL_KILL_GRACE_MS);
  timer.unref?.();
  pendingKillTimers.set(timer, runKill);
}

/**
 * Permanently shuts down the script jail during app quit. Synchronous,
 * idempotent, and never throws.
 *
 * The first call (committed `before-quit`) sets the one-way shutdown latch,
 * flushes any already-pending lingering-kill timers, aborts queued and active
 * runs with `SCRIPT_ABORTED`, closes all idle and live jail views, and arms
 * the unref'd {@link SCRIPT_JAIL_KILL_GRACE_MS} SIGKILL fallback for active
 * runs. A follow-up call (`will-quit`) flushes those kill checks immediately.
 * Keeps `jailSessionInstance` intact so {@link isScriptJailSession} still
 * identifies the partition during teardown. Never expose over IPC.
 */
export function shutdownScriptJail(): void {
  shuttingDown = true;
  poolActivated = false;
  clearIdleEvictionTimer();
  const flushedKills = [...pendingKillTimers.values()];
  for (const timer of pendingKillTimers.keys()) {
    clearTimeout(timer);
  }
  pendingKillTimers.clear();
  for (const entry of [...queuedJails.values()]) {
    try {
      entry.settleQueued(failResult('SCRIPT_ABORTED', SHUTDOWN_ERROR_MESSAGE));
    } catch {
      // Never let a queued-entry callback interrupt quit teardown.
    }
  }
  queuedJails.clear();
  const activeSnapshot = [...activeJails.values()];
  activeJails.clear();
  const killTargets: KillTarget[] = [];
  for (const record of activeSnapshot) {
    const kt = record.killTarget;
    if (
      kt &&
      !kt.isProcessGone() &&
      kt.pid > 0 &&
      readOsPid(kt.jailContents) === kt.pid
    ) {
      killTargets.push(kt);
    }
    record.abortedByTeardown = true;
    try {
      // Abort before closing so synchronous 'destroyed' cannot overwrite earlyResult.
      record.abort(failResult('SCRIPT_ABORTED', SHUTDOWN_ERROR_MESSAGE));
    } catch {
      // Never let an abort callback interrupt quit teardown.
    }
  }
  closeAllIdleWarmJails();
  closeAllLiveJailViewsSafely();
  for (const runKill of flushedKills) {
    try {
      runKill();
    } catch {
      // Ignore errors while flushing pending kill checks.
    }
  }
  for (const kt of killTargets) {
    try {
      scheduleForceKillIfLingering(
        kt.pid,
        kt.creationTime,
        kt.jailView,
        kt.jailContents,
        kt.isProcessGone,
      );
    } catch {
      // Ignore timer-scheduling errors during quit.
    }
  }
}

/** Resets pool, queue, and shutdown state (closing live jails). Intended for unit tests. */
export function resetScriptJailStateForTests(): void {
  poolLifecycleEpoch++;
  shuttingDown = false;
  creatingScriptJailSession = false;
  poolActivated = false;
  consecutiveIdleDeaths = 0;
  preloadEpoch = 0;
  idleTtlMs = SCRIPT_JAIL_POOL_IDLE_TTL_MS;
  clearIdleEvictionTimer();
  for (const timer of pendingKillTimers.keys()) {
    clearTimeout(timer);
  }
  pendingKillTimers.clear();
  for (const entry of [...queuedJails.values()]) {
    entry.settleQueued(
      failResult('SCRIPT_ABORTED', 'Script jail state reset'),
    );
  }
  queuedJails.clear();
  const activeSnapshot = [...activeJails.values()];
  activeJails.clear();
  for (const record of activeSnapshot) {
    record.abortedByTeardown = true;
    record.abort(failResult('SCRIPT_ABORTED', 'Script jail state reset'));
  }
  closeAllIdleWarmJails();
  closeAllLiveJailViewsSafely();
}

function truncateUtf8Bytes(s: string, maxBytes: number): string {
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) {
    return s;
  }
  let out = '';
  let bytes = 0;
  for (const ch of s) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (bytes + n > maxBytes) {
      break;
    }
    out += ch;
    bytes += n;
  }
  return out;
}

function failResult(
  errorCode: ScriptJailErrorCode,
  errorMessage: string,
  details?: ScriptJailFailureDetails,
): ScriptJailFailureResult {
  const res: ScriptJailFailureResult = {
    ok: false,
    errorCode,
    errorMessage: errorMessage.slice(0, MAX_SCRIPT_JAIL_ERROR_MESSAGE_LENGTH),
  };
  if (details?.errorDetailCode) {
    res.errorDetailCode = details.errorDetailCode.slice(
      0,
      MAX_SCRIPT_JAIL_ERROR_DETAIL_CODE_LENGTH,
    );
  }
  if (details?.stack) {
    res.stack = truncateUtf8Bytes(details.stack, MAX_SCRIPT_JAIL_STACK_BYTES);
  }
  return res;
}

export function resolveScriptJailTimeoutMs(req?: unknown): number {
  const candidate =
    req && typeof req === 'object'
      ? (req as ScriptJailTimeoutConfig).timeoutMs
      : undefined;
  if (typeof candidate !== 'number' || !Number.isFinite(candidate)) {
    return DEFAULT_SCRIPT_JAIL_TIMEOUT_MS;
  }
  return Math.min(
    MAX_SCRIPT_JAIL_TIMEOUT_MS,
    Math.max(MIN_SCRIPT_JAIL_TIMEOUT_MS, Math.floor(candidate)),
  );
}

function isValidJailId(rawJailId: unknown): rawJailId is string {
  return (
    typeof rawJailId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(rawJailId)
  );
}

function isValidFacadeParam(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(raw) &&
    !RESERVED_FACADE_PARAMS.has(raw)
  );
}

function getRunningCountForOwner(ownerKey: string): number {
  let count = 0;
  for (const entry of activeJails.values()) {
    if (entry.ownerKey === ownerKey) {
      count++;
    }
  }
  return count;
}

function getQueuedCountForOwner(ownerKey: string): number {
  let count = 0;
  for (const entry of queuedJails.values()) {
    if (entry.ownerKey === ownerKey) {
      count++;
    }
  }
  return count;
}

function registerSenderAbortCallback(
  sender: ScriptJailSender,
  cb: SenderAbortCallback,
): () => void {
  let watcher = senderWatchers.get(sender);
  if (!watcher) {
    const callbacks = new Set<SenderAbortCallback>();
    const fireAll = (res: ScriptJailFailureResult): void => {
      for (const fn of [...callbacks]) {
        fn(res);
      }
    };
    const onDestroyed = (): void =>
      fireAll(
        failResult(
          'SCRIPT_ABORTED',
          'Requesting sender WebContents was destroyed',
        ),
      );
    const onGone = (): void =>
      fireAll(
        failResult(
          'SCRIPT_ABORTED',
          'Requesting sender renderer process exited',
        ),
      );
    const onNavigate = (details: ScriptJailNavigationEvent): void => {
      if (details?.isMainFrame && !details.isSameDocument) {
        fireAll(
          failResult(
            'SCRIPT_ABORTED',
            'Requesting sender WebContents navigated',
          ),
        );
      }
    };
    sender.on('destroyed', onDestroyed);
    sender.on('render-process-gone', onGone);
    sender.on('did-start-navigation', onNavigate);
    watcher = { sender, callbacks, onDestroyed, onGone, onNavigate };
    senderWatchers.set(sender, watcher);
  }
  watcher.callbacks.add(cb);
  let removed = false;
  return () => {
    if (removed) {
      return;
    }
    removed = true;
    const current = senderWatchers.get(sender);
    if (!current) {
      return;
    }
    current.callbacks.delete(cb);
    if (current.callbacks.size === 0) {
      senderWatchers.delete(sender);
      sender.removeListener('destroyed', current.onDestroyed);
      sender.removeListener('render-process-gone', current.onGone);
      sender.removeListener('did-start-navigation', current.onNavigate);
    }
  };
}

/** Verifies `sender` belongs to the main frame of an active Hub `BrowserWindow`. */
export function assertAuthorizedJailSender(
  sender: ScriptJailSenderBase | null | undefined,
  senderFrame?: ScriptJailSenderFrame | null,
): asserts sender is ScriptJailSenderBase {
  if (!sender || sender.isDestroyed()) {
    throw new Error(
      'Unauthorized script-jail sender: WebContents is missing or destroyed',
    );
  }
  if (sender.getType() !== 'window') {
    throw new Error(
      `Unauthorized script-jail sender: expected type "window", got "${sender.getType()}"`,
    );
  }
  if (senderFrame?.parent) {
    throw new Error(
      'Unauthorized script-jail sender: subframe cannot invoke script jail',
    );
  }
  const matchingHubWindow = getHubWindows().find((win) => {
    if (!win || win.isDestroyed()) {
      return false;
    }
    const hubContents = getHubWebContents(win);
    return (
      hubContents === sender ||
      (typeof sender.id === 'number' && hubContents?.id === sender.id)
    );
  });
  if (!matchingHubWindow) {
    throw new Error(
      'Unauthorized script-jail sender: WebContents is not an active Hub BrowserWindow',
    );
  }
}

function scrubAndAssertZeroSessionPreloads(
  jailSession: ScriptJailSession,
): number {
  const modernPreloads = jailSession.getPreloadScripts();
  for (const script of modernPreloads) {
    jailSession.unregisterPreloadScript(script.id);
  }
  const legacySession: LegacyPreloadSession = jailSession;
  const legacyPreloadCount =
    typeof legacySession.getPreloads === 'function'
      ? legacySession.getPreloads().length
      : 0;
  if (
    legacyPreloadCount > 0 &&
    typeof legacySession.setPreloads === 'function'
  ) {
    legacySession.setPreloads([]);
  }
  const remainingModern = jailSession.getPreloadScripts().length;
  const remainingLegacy =
    typeof legacySession.getPreloads === 'function'
      ? legacySession.getPreloads().length
      : 0;
  if (remainingModern !== 0 || remainingLegacy !== 0) {
    throw new Error(
      'Script jail session has unexpected preload scripts registered',
    );
  }
  const removedCount = modernPreloads.length + legacyPreloadCount;
  if (removedCount > 0) {
    preloadEpoch++;
    closeAllIdleWarmJails();
  }
  return removedCount;
}

function isScriptJailContents(contents: WebContents | null | undefined): boolean {
  if (!contents) {
    return false;
  }
  if (hardenedJailWebContents.has(contents)) {
    return true;
  }
  try {
    return !contents.isDestroyed?.() && isScriptJailSession(contents.session);
  } catch {
    return false;
  }
}

function refuseScriptJailClientCertificates(): void {
  if (clientCertificatePolicyInstalled) {
    return;
  }
  clientCertificatePolicyInstalled = true;
  app.on(
    'select-client-certificate',
    (event, contents, _url, _list, callback) => {
      if (event.defaultPrevented || !isScriptJailContents(contents)) {
        return;
      }
      event.preventDefault();
      callback();
    },
  );
}

/**
 * Re-asserts full fail-closed hardening on the script-jail `Session` before each run.
 *
 * Actively strips any session-level preload scripts (such as `electron-log-preload`
 * injected by `electron-log`'s `app.on('session-created')` listener via
 * `registerPreloadScript`, or legacy `setPreloads` entries) so only
 * `SCRIPT_JAIL_PRELOAD_PATH` runs in the jail, then asserts zero session preloads
 * remain (failing closed if removal did not stick). Returns the number of preloads removed.
 */
export async function hardenScriptJailSession(
  jailSession: ScriptJailSession,
): Promise<number> {
  const startEpoch = poolLifecycleEpoch;
  const removedCount = scrubAndAssertZeroSessionPreloads(jailSession);
  refuseScriptJailClientCertificates();
  jailSession.webRequest.onBeforeRequest((_details, callback) => {
    callback({ cancel: true });
  });
  jailSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });
  jailSession.setPermissionCheckHandler(() => false);
  jailSession.setDevicePermissionHandler(() => false);
  jailSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      callback(null);
    },
    { useSystemPicker: false },
  );
  // net::ERR_FAILED (-2) rejects every server certificate unconditionally.
  jailSession.setCertificateVerifyProc((_request, callback) => {
    callback(-2);
  });
  // Do not call setSpellCheckerEnabled(false), setSpellCheckerLanguages([]), or
  // setSpellCheckerDictionaryDownloadURL(...): non-`persist:` in-memory
  // ElectronBrowserContext still backs browser_context_->prefs() with a
  // JsonPrefStore on shared <userData>/Preferences (disabling or clobbering
  // defaultSession spellcheck across launches), and the download URL setter is
  // a process-global static. Renderer spellcheck stays off via
  // webPreferences.spellcheck: false, and dictionary egress fails closed via
  // setProxy('http://127.0.0.1:9') and setCertificateVerifyProc(-2).
  if (process.platform === 'win32' || process.platform === 'linux') {
    jailSession.setBluetoothPairingHandler((_details, callback) => {
      callback({ confirmed: false });
    });
  }
  // Strip per-event (never argumentless) before re-attaching so repeated
  // per-run hardening stays idempotent without leaking or double-calling.
  jailSession.removeAllListeners('select-hid-device');
  jailSession.on('select-hid-device', (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  jailSession.removeAllListeners('select-serial-port');
  jailSession.on(
    'select-serial-port',
    (event, _portList, _webContents, callback) => {
      event.preventDefault();
      callback('');
    },
  );
  jailSession.removeAllListeners('select-usb-device');
  jailSession.on('select-usb-device', (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  jailSession.removeAllListeners('select-webauthn-account');
  jailSession.on('select-webauthn-account', (_event, _details, callback) => {
    callback();
  });
  jailSession.removeAllListeners('will-download');
  jailSession.on('will-download', (event) => {
    event.preventDefault();
  });
  const proxyPromise = Promise.resolve(
    jailSession.setProxy({
      mode: 'fixed_servers',
      proxyRules: SCRIPT_JAIL_BLACKHOLE_PROXY_RULES,
      proxyBypassRules: SCRIPT_JAIL_BLACKHOLE_PROXY_BYPASS_RULES,
    }),
  );
  // Prevent unhandledRejection if setProxy rejects after the timeout settles.
  void proxyPromise.catch(() => {});
  let proxyTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      proxyPromise,
      new Promise<never>((_resolve, reject) => {
        proxyTimer = setTimeout(() => {
          reject(
            new Error(
              `Script jail session setProxy timed out after ${SCRIPT_JAIL_SET_PROXY_TIMEOUT_MS}ms`,
            ),
          );
        }, SCRIPT_JAIL_SET_PROXY_TIMEOUT_MS);
        proxyTimer.unref?.();
      }),
    ]);
  } finally {
    if (proxyTimer !== undefined) {
      clearTimeout(proxyTimer);
    }
  }
  if (removedCount > 0 && poolActivated && poolLifecycleEpoch === startEpoch) {
    schedulePoolRefill();
  }
  return removedCount;
}

export function hardenScriptJailWebContents(
  jailContents: ScriptJailWebContents,
): void {
  refuseScriptJailClientCertificates();
  jailContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  jailContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (hardenedJailWebContents.has(jailContents)) {
    return;
  }
  hardenedJailWebContents.add(jailContents);
  jailContents.on('will-navigate', (event) => event.preventDefault());
  jailContents.on('will-frame-navigate', (event) => event.preventDefault());
  jailContents.on('will-redirect', (event) => event.preventDefault());
  jailContents.on('will-attach-webview', (event) => event.preventDefault());
  // Calling preventDefault() on will-prevent-unload ignores beforeunload and allows closing.
  jailContents.on('will-prevent-unload', (event) => event.preventDefault());
  jailContents.on('select-bluetooth-device', (event, _devices, callback) => {
    event.preventDefault();
    callback('');
  });
  jailContents.on(
    'certificate-error',
    (event, _url, _error, _certificate, callback) => {
      event.preventDefault();
      callback(false);
    },
  );
}

/**
 * Builds the dedicated Worker script that executes Stage 1 and Stage 2 in
 * `DedicatedWorkerGlobalScope`.
 *
 * When `init.lockdownGlobals` is `true`, the Worker asserts an opaque `"null"`
 * origin, scrubs `globalThis` and its prototype chain to an explicit allowlist,
 * pins ambient globals as non-writable non-configurable `undefined` on
 * `globalThis`, disables `Function`/`AsyncFunction`/`GeneratorFunction`/
 * `AsyncGeneratorFunction` constructors and string timers, emits a one-time
 * `{type: 'lockdown-ok'}` marker, and injects a frozen no-op `console` stub
 * before evaluating Stage 1 or compiling Stage 2. Dynamic `import()` is blocked
 * by {@link SCRIPT_JAIL_LOCKDOWN_CSP} injected into `about:blank` before
 * spawning the `blob:` Worker; `import.meta` is a native `SyntaxError` in
 * classic `AsyncFunction` bodies.
 */
export function buildScriptJailWorkerCode(): string {
  const allowedJson = JSON.stringify(ALLOWED_SCRIPT_JAIL_WORKER_GLOBALS);
  const shadowedJson = JSON.stringify(SHADOWED_SCRIPT_JAIL_GLOBALS);
  return `(() => {
  'use strict';
  const globalObj = typeof globalThis === 'object' && globalThis ? globalThis : self;
  const selfObj = typeof self !== 'undefined' && self ? self : globalObj;
  const postOutcome = selfObj.postMessage.bind(selfObj);
  const rawGlobalOrigin = Reflect.get(globalObj, 'origin');
  const rawOrigin = rawGlobalOrigin !== undefined ? rawGlobalOrigin : Reflect.get(selfObj, 'origin');
  const initialOrigin = typeof rawOrigin === 'string' ? rawOrigin : '';
  const origEval = typeof eval === 'function' ? eval : Reflect.get(globalObj, 'eval');
  const origFunction = typeof Function === 'function' ? Function : Reflect.get(globalObj, 'Function');
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const GeneratorFunction = Object.getPrototypeOf(function* () {}).constructor;
  const AsyncGeneratorFunction = Object.getPrototypeOf(async function* () {}).constructor;
  const origConsole = typeof console !== 'undefined' ? console : undefined;
  const callBind = Function.prototype.call.bind.bind(Function.prototype.call);
  const origPromise = Promise;
  const origPromiseResolve = Promise.resolve.bind(Promise);
  const origPromiseReject = Promise.reject.bind(Promise);
  const promiseThen = callBind(Promise.prototype.then);
  const origMap = Map;
  const mapGet = callBind(Map.prototype.get);
  const mapSet = callBind(Map.prototype.set);
  const mapDelete = callBind(Map.prototype.delete);
  const mapClear = callBind(Map.prototype.clear);
  const mapSize = callBind(Object.getOwnPropertyDescriptor(Map.prototype, 'size').get);
  const arrayPush = callBind(Array.prototype.push);
  const arraySplice = callBind(Array.prototype.splice);
  const origIsArray = Array.isArray;
  const origError = Error;
  const origTypeError = TypeError;
  const origDefineProperty = Object.defineProperty;
  const origObjectCreate = Object.create;
  const origSetPrototypeOf = Object.setPrototypeOf;
  const origHasOwn = callBind(Object.prototype.hasOwnProperty);
  const origString = String;
  const sliceStr = callBind(String.prototype.slice);
  const charCodeAt = callBind(String.prototype.charCodeAt);
  const origStringify = JSON.stringify;
  const origParse = JSON.parse;
  const rawSetTimeout = Reflect.get(globalObj, 'setTimeout');
  const origSetTimeout = typeof rawSetTimeout === 'function' ? rawSetTimeout.bind(globalObj) : null;
  const origNoop = () => {};
  const ALLOWED_GLOBALS = ${allowedJson};
  const SHADOWED_GLOBALS = ${shadowedJson};
  const lockdownWorkerGlobal = ${LOCKDOWN_WORKER_GLOBAL_JS};
  const MAX_DETAIL_CODE = ${MAX_SCRIPT_JAIL_ERROR_DETAIL_CODE_LENGTH};
  const MAX_STACK_CHARS = ${MAX_SCRIPT_JAIL_STACK_BYTES};
  const MAX_RPC_PARAMS_BYTES = ${MAX_SCRIPT_JAIL_RPC_PARAMS_BYTES};
  const MAX_RPC_PARAMS_NODES = ${MAX_SCRIPT_JAIL_RPC_PARAMS_NODES};

  const utf8ByteLen = (s) => {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = charCodeAt(s, i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        const lo = charCodeAt(s, i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) { n += 4; i++; }
        else n += 3;
      } else n += 3;
    }
    return n;
  };

  const formatErr = (err, fallback) => {
    try {
      if (err && typeof err === 'object') {
        const msg = err.message;
        if (typeof msg === 'string' && msg) return msg;
      } else if (typeof err === 'string' && err) {
        return err;
      }
    } catch (_e) {}
    return fallback;
  };

  // Build null-prototype outcomes without object-spread or plain-object
  // property writes so user-installed Object.prototype setters/toJSON cannot
  // forge ok, errorCode, or errorDetailCode (e.g. LOCKDOWN_FAILED).
  const makeOkOutcome = (hasValue, value) => {
    const out = origObjectCreate(null);
    out.ok = true;
    if (hasValue) out.value = value;
    return out;
  };

  const makeErrorOutcome = (errorCode, errorMessage, err, includeDetails) => {
    let detailCode;
    let stack;
    if (includeDetails && err && typeof err === 'object') {
      try {
        const rawCode = err.code;
        if (typeof rawCode === 'string' && rawCode) {
          detailCode = sliceStr(rawCode, 0, MAX_DETAIL_CODE);
        }
      } catch (_e) {}
      try {
        const rawStack = err.stack;
        if (typeof rawStack === 'string' && rawStack) {
          stack = sliceStr(rawStack, 0, MAX_STACK_CHARS);
        }
      } catch (_e) {}
    }
    const out = origObjectCreate(null);
    out.ok = false;
    out.errorCode = errorCode;
    out.errorMessage = errorMessage;
    if (detailCode !== undefined) out.errorDetailCode = detailCode;
    if (stack !== undefined) out.stack = stack;
    return out;
  };

  const applyLockdown = () => {
    if (initialOrigin !== 'null') {
      throw new origError(
        'Worker environment lockdown failed: expected opaque origin "null", got ' +
          origStringify(initialOrigin)
      );
    }
    lockdownWorkerGlobal(globalObj, ALLOWED_GLOBALS, SHADOWED_GLOBALS);
    const blockedConstructor = function BlockedFunction() {
      throw new origTypeError('Dynamic code evaluation is disabled in isolated script worker');
    };
    if (origFunction && origFunction.prototype) {
      blockedConstructor.prototype = origFunction.prototype;
    }
    const fnProtos = [
      origFunction && origFunction.prototype,
      AsyncFunction && AsyncFunction.prototype,
      GeneratorFunction && GeneratorFunction.prototype,
      AsyncGeneratorFunction && AsyncGeneratorFunction.prototype,
    ];
    for (let i = 0; i < fnProtos.length; i++) {
      if (fnProtos[i]) {
        origDefineProperty(fnProtos[i], 'constructor', {
          value: blockedConstructor,
          writable: false,
          configurable: false,
        });
      }
    }
    origDefineProperty(globalObj, 'Function', {
      value: blockedConstructor,
      writable: false,
      configurable: false,
    });
    const forbidden =
      'eval WebAssembly SharedArrayBuffer Atomics WeakRef FinalizationRegistry fetch WebSocket XMLHttpRequest EventSource BroadcastChannel importScripts navigator location self window document caches indexedDB Worker SharedWorker WebTransport process require electronNative electronAPI'.split(' ');
    for (const key of forbidden) {
      if (Reflect.get(globalObj, key) !== undefined) {
        throw new origError(
          'Worker environment lockdown self-test failed: global "' + key + '" remained reachable'
        );
      }
    }
    const allowedSet = new Set(ALLOWED_GLOBALS);
    for (const ownKey of Object.getOwnPropertyNames(globalObj)) {
      if (!allowedSet.has(ownKey) && Reflect.get(globalObj, ownKey) !== undefined) {
        throw new origError(
          'Worker environment lockdown self-test failed: unallowlisted global "' + ownKey + '" remained reachable'
        );
      }
    }
    const lockedUrl = Reflect.get(globalObj, 'URL');
    if (
      (typeof lockedUrl === 'function' || (typeof lockedUrl === 'object' && lockedUrl !== null)) &&
      (Reflect.get(lockedUrl, 'createObjectURL') !== undefined ||
        Reflect.get(lockedUrl, 'revokeObjectURL') !== undefined)
    ) {
      throw new origError('Worker environment lockdown self-test failed: URL object-URL API remained reachable');
    }
    const ctors = [
      ['Function', Reflect.get(globalObj, 'Function')],
      ['AsyncFunction', AsyncFunction && AsyncFunction.prototype ? Reflect.get(AsyncFunction.prototype, 'constructor') : undefined],
      ['GeneratorFunction', GeneratorFunction && GeneratorFunction.prototype ? Reflect.get(GeneratorFunction.prototype, 'constructor') : undefined],
      ['AsyncGeneratorFunction', AsyncGeneratorFunction && AsyncGeneratorFunction.prototype ? Reflect.get(AsyncGeneratorFunction.prototype, 'constructor') : undefined],
    ];
    for (const [name, ctor] of ctors) {
      let threw = false;
      if (typeof ctor === 'function') {
        try { ctor('return 1'); } catch (e) { threw = e instanceof origTypeError; }
      }
      if (!threw) {
        throw new origError(
          'Worker environment lockdown self-test failed: ' + name + ' constructor did not throw TypeError'
        );
      }
    }
    for (const timerName of ['setTimeout', 'setInterval']) {
      const timerFn = Reflect.get(globalObj, timerName);
      if (timerFn === undefined) continue;
      let threw = false;
      if (typeof timerFn === 'function') {
        try {
          const id = timerFn('1', 0);
          const clearFn = Reflect.get(
            globalObj,
            timerName === 'setTimeout' ? 'clearTimeout' : 'clearInterval'
          );
          if (typeof clearFn === 'function') clearFn(id);
        } catch (e) {
          threw = e instanceof origTypeError;
        }
      }
      if (!threw) {
        throw new origError(
          'Worker environment lockdown self-test failed: ' + timerName + ' did not reject string handler'
        );
      }
    }
  };

  let initialized = false;
  selfObj.onmessage = (initEvent) => {
    const data = initEvent && initEvent.data;
    const port = initEvent && initEvent.ports && initEvent.ports[0];
    if (!data || data.type !== 'init' || initialized || !port) return;
    initialized = true;

    const lockdownGlobals = data.lockdownGlobals === true;
    const includeErrorDetails = data.includeErrorDetails === true;
    const drainPendingRpcs = data.drainPendingRpcs === true;
    const facadeParam =
      typeof data.facadeParam === 'string' && /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(data.facadeParam)
        ? data.facadeParam
        : 'page';

    // Capture and attach MessagePort hooks BEFORE lockdownGlobals scrubs
    // EventTarget.prototype (shared with DedicatedWorkerGlobalScope's chain).
    const portPostMessage = port.postMessage.bind(port);
    const portAddEventListener = port.addEventListener.bind(port);
    const portStart = port.start.bind(port);

    let nextRpcId = 1;
    let finished = false;
    const pendingRpcs = new origMap();
    const pendingIdleWaiters = origSetPrototypeOf([], null);
    let facadeDrain = null;
    let facadeIsIdle = null;

    const notifyPendingIdle = () => {
      if (mapSize(pendingRpcs) !== 0 || pendingIdleWaiters.length === 0) return;
      const waiters = arraySplice(pendingIdleWaiters, 0, pendingIdleWaiters.length);
      for (let i = 0; i < waiters.length; i++) waiters[i]();
    };

    const finish = (outcome) => {
      if (finished) return;
      finished = true;
      mapClear(pendingRpcs);
      notifyPendingIdle();
      postOutcome(outcome);
    };

    const settle = async (outcome) => {
      if (!drainPendingRpcs) {
        finish(outcome);
        return;
      }
      for (;;) {
        if (finished) return;
        if (facadeDrain) {
          try { await facadeDrain(); } catch (_e) {}
        }
        while (!finished && mapSize(pendingRpcs) > 0) {
          await new origPromise((resolve) => { arrayPush(pendingIdleWaiters, resolve); });
        }
        if (finished) return;
        // Drain the full microtask queue via a macrotask turn so arbitrarily
        // deep .then()/async continuations attached to the last settled RPC
        // enqueue any follow-up call before finish(). Fall back to microtask
        // hops only in bare vm contexts lacking setTimeout.
        if (origSetTimeout) {
          await new origPromise((resolve) => { origSetTimeout(resolve, 0); });
        } else {
          await origPromiseResolve();
          await origPromiseResolve();
          await origPromiseResolve();
        }
        if (finished) return;
        let facadeBusy = false;
        if (facadeIsIdle) {
          try { facadeBusy = facadeIsIdle() !== true; } catch (_e) { facadeBusy = false; }
        }
        if (mapSize(pendingRpcs) === 0 && !facadeBusy) {
          // Call finish() synchronously (no await after the idle check) so no
          // continuation can enqueue an RPC between the check and finished=true.
          finish(outcome);
          return;
        }
      }
    };

    portAddEventListener('message', (pEvent) => {
      const msg = pEvent && pEvent.data;
      if (!msg || msg.type !== 'rpc-result' || typeof msg.id !== 'number') return;
      const entry = mapGet(pendingRpcs, msg.id);
      if (!entry) return;
      mapDelete(pendingRpcs, msg.id);
      if (msg.ok) {
        entry.resolve(msg.value);
      } else {
        const errObj = msg.error && typeof msg.error === 'object' ? msg.error : null;
        const rawErrMsg = errObj && origHasOwn(errObj, 'message') ? errObj.message : undefined;
        const errMsg = typeof rawErrMsg === 'string' && rawErrMsg ? rawErrMsg : 'RPC call failed';
        const err = new origError(errMsg);
        const rawErrCode = errObj && origHasOwn(errObj, 'code') ? errObj.code : undefined;
        if (typeof rawErrCode === 'string' && rawErrCode) {
          const desc = origObjectCreate(null);
          desc.value = rawErrCode;
          desc.enumerable = true;
          desc.writable = false;
          desc.configurable = true;
          origDefineProperty(err, 'code', desc);
        }
        entry.reject(err);
      }
      notifyPendingIdle();
    });
    portStart();

    const normalizeLockedParams = (rawParams) => {
      let nodes = 0;
      let strChars = 0;
      const encoded = origStringify(rawParams, (k, v) => {
        if (++nodes > MAX_RPC_PARAMS_NODES) {
          throw new origTypeError('callRpc: params exceeds maximum node count');
        }
        if (typeof k === 'string' && k.length > 0) {
          strChars += k.length;
          if (strChars > MAX_RPC_PARAMS_BYTES) {
            throw new origTypeError('callRpc: params exceeds maximum size');
          }
        }
        if (typeof v === 'string') {
          strChars += v.length;
          if (strChars > MAX_RPC_PARAMS_BYTES) {
            throw new origTypeError('callRpc: params exceeds maximum size');
          }
        } else if (origIsArray(v) && v.length > MAX_RPC_PARAMS_NODES - nodes) {
          throw new origTypeError('callRpc: params array exceeds maximum length');
        }
        return v;
      });
      if (typeof encoded !== 'string') {
        throw new origTypeError('callRpc: params must be JSON-serializable');
      }
      if (
        encoded.length > MAX_RPC_PARAMS_BYTES ||
        (encoded.length * 3 > MAX_RPC_PARAMS_BYTES && utf8ByteLen(encoded) > MAX_RPC_PARAMS_BYTES)
      ) {
        throw new origTypeError('callRpc: params exceeds maximum size');
      }
      return origParse(encoded);
    };

    const callRpc = (method, params) => {
      if (finished) return origPromiseReject(new origError('Script execution has already finished'));
      if (typeof method !== 'string' || !method) {
        return origPromiseReject(new origTypeError('callRpc: method must be a non-empty string'));
      }
      let wireParams = params;
      if (lockdownGlobals) {
        if (method.length > 64) {
          return origPromiseReject(new origTypeError('callRpc: method exceeds maximum length'));
        }
        if (params !== undefined) {
          try {
            wireParams = normalizeLockedParams(params);
          } catch (normErr) {
            return origPromiseReject(normErr);
          }
        }
      }
      const id = nextRpcId++;
      const promise = new origPromise((resolve, reject) => {
        const entry = origObjectCreate(null);
        entry.resolve = resolve;
        entry.reject = reject;
        mapSet(pendingRpcs, id, entry);
        try {
          portPostMessage({type: 'rpc', id, method, params: wireParams});
        } catch (postErr) {
          mapDelete(pendingRpcs, id);
          notifyPendingIdle();
          reject(postErr);
        }
      });
      promiseThen(promise, undefined, origNoop);
      return promise;
    };

    const registerDrain = (drainFn, isIdleFn) => {
      if (typeof drainFn === 'function') facadeDrain = drainFn;
      if (typeof isIdleFn === 'function') facadeIsIdle = isIdleFn;
    };

    (async () => {
      if (lockdownGlobals) {
        try {
          applyLockdown();
        } catch (lockErr) {
          const lockOut = makeErrorOutcome(
            'FACADE_ERROR',
            formatErr(lockErr, 'Worker environment lockdown failed'),
            null,
            false
          );
          if (includeErrorDetails) lockOut.errorDetailCode = 'LOCKDOWN_FAILED';
          finish(lockOut);
          return;
        }
        // One-time marker sent before Stage 1/2 so the main-world bootstrap
        // rejects any later forged LOCKDOWN_FAILED outcome.
        const okMarker = origObjectCreate(null);
        okMarker.type = 'lockdown-ok';
        postOutcome(okMarker);
      }

      let pageFacade;
      try {
        const createPageFacade = origEval(data.pageFacadeBundle);
        if (typeof createPageFacade !== 'function') {
          throw new origError('pageFacadeBundle must evaluate to a createPageFacade function');
        }
        const facadeInit = drainPendingRpcs ? {callRpc, registerDrain} : {callRpc};
        pageFacade = await createPageFacade(facadeInit);
        if (!pageFacade || (typeof pageFacade !== 'object' && typeof pageFacade !== 'function')) {
          throw new origError('createPageFacade({callRpc}) must return a valid page facade');
        }
      } catch (facadeErr) {
        finish(makeErrorOutcome('FACADE_ERROR', formatErr(facadeErr, 'Failed to initialize pageFacadeBundle'), null, false));
        return;
      }

      let modelFn;
      try {
        modelFn = new AsyncFunction(
          facadeParam,
          'console',
          "'use strict';\\n" + origString(data.modelScript || '') + '\\n'
        );
      } catch (syntaxErr) {
        finish(makeErrorOutcome(
          'SYNTAX_ERROR',
          formatErr(syntaxErr, 'Failed to compile modelScript'),
          syntaxErr,
          includeErrorDetails
        ));
        return;
      }

      const noop = Object.freeze(() => undefined);
      const consoleArg = lockdownGlobals
        ? Object.freeze({log: noop, info: noop, warn: noop, error: noop, debug: noop, trace: noop})
        : origConsole;

      try {
        const rawValue = await modelFn(pageFacade, consoleArg);
        if (rawValue === undefined) {
          await settle(makeOkOutcome(false));
          return;
        }
        let serializedValue;
        try {
          const encoded = origStringify(rawValue);
          if (encoded === undefined) throw new origTypeError('script return value is not JSON-serializable');
          serializedValue = origParse(encoded);
        } catch (serErr) {
          let serFallback = 'unserializable value';
          try { serFallback = origString(serErr); } catch (_e) {}
          await settle(makeErrorOutcome(
            'SERIALIZATION_ERROR',
            'script return value is not JSON-serializable: ' + formatErr(serErr, serFallback),
            null,
            false
          ));
          return;
        }
        await settle(makeOkOutcome(true, serializedValue));
      } catch (runErr) {
        await settle(makeErrorOutcome(
          'RUNTIME_ERROR',
          formatErr(runErr, 'Script execution failed'),
          runErr,
          includeErrorDetails
        ));
      }
    })();
  };
})()`;
}

/** Builds the main-world bootstrap that spawns the dedicated Worker and enforces result/error size caps. */
export function buildScriptJailBootstrapCode(
  params: ScriptJailBootstrapParams,
): string {
  const serializedParams = JSON.stringify({
    pageFacadeBundle: params.pageFacadeBundle,
    modelScript: params.modelScript,
    facadeParam: params.facadeParam ?? 'page',
    lockdownGlobals: params.lockdownGlobals === true,
    lockdownCsp: SCRIPT_JAIL_LOCKDOWN_CSP,
    includeErrorDetails: params.includeErrorDetails === true,
    drainPendingRpcs: params.drainPendingRpcs === true,
    portMessageType: SCRIPT_JAIL_PORT_MESSAGE_TYPE,
    maxResultBytes: MAX_SCRIPT_JAIL_RESULT_BYTES,
    maxErrorLength: MAX_SCRIPT_JAIL_ERROR_MESSAGE_LENGTH,
    maxDetailCodeLength: MAX_SCRIPT_JAIL_ERROR_DETAIL_CODE_LENGTH,
    maxStackChars: MAX_SCRIPT_JAIL_STACK_BYTES,
    workerCode: buildScriptJailWorkerCode(),
  });
  return `(() => {
  'use strict';
  const __cfg = ${serializedParams};
  return new Promise((resolveBootstrap) => {
    if (__cfg.lockdownGlobals) {
      // HTML only enforces CSP <meta> inside <head>, so fail closed if absent.
      const head = typeof document === 'object' && document ? document.head : null;
      if (!head || typeof document.createElement !== 'function' || typeof head.appendChild !== 'function') {
        const cspErr = {
          ok: false,
          errorCode: 'FACADE_ERROR',
          errorMessage: 'Cannot install script jail CSP on document head',
        };
        if (__cfg.includeErrorDetails) cspErr.errorDetailCode = 'LOCKDOWN_FAILED';
        resolveBootstrap(cspErr);
        return;
      }
      const meta = document.createElement('meta');
      meta.setAttribute('http-equiv', 'Content-Security-Policy');
      meta.setAttribute('content', __cfg.lockdownCsp);
      head.appendChild(meta);
    }
    const blobUrl = URL.createObjectURL(new Blob([__cfg.workerCode], {type: 'text/javascript'}));
    const worker = new Worker(blobUrl);
    let portTransferred = false;
    let lockdownCompleted = !__cfg.lockdownGlobals;

    const cleanup = () => {
      window.removeEventListener('message', onWindowMessage);
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
    };

    worker.onmessage = (event) => {
      const data = event && event.data;
      if (data && typeof data === 'object' && data.type === 'lockdown-ok') {
        if (__cfg.lockdownGlobals && !lockdownCompleted) {
          lockdownCompleted = true;
          return;
        }
        cleanup();
        resolveBootstrap({ok: false, errorCode: 'RUNTIME_ERROR', errorMessage: 'Invalid Worker outcome'});
        return;
      }
      cleanup();
      if (!data || typeof data !== 'object') {
        resolveBootstrap({ok: false, errorCode: 'RUNTIME_ERROR', errorMessage: 'Invalid Worker outcome'});
        return;
      }
      if (data.ok === true) {
        if (!lockdownCompleted) {
          const lockErr = {
            ok: false,
            errorCode: 'FACADE_ERROR',
            errorMessage: 'Worker completed without lockdown confirmation',
          };
          if (__cfg.includeErrorDetails) lockErr.errorDetailCode = 'LOCKDOWN_FAILED';
          resolveBootstrap(lockErr);
          return;
        }
        if (data.value === undefined) {
          resolveBootstrap({ok: true});
          return;
        }
        let encoded;
        try {
          encoded = JSON.stringify(data.value);
        } catch (_err) {
          resolveBootstrap({ok: false, errorCode: 'SERIALIZATION_ERROR', errorMessage: 'Script return value is not JSON-serializable'});
          return;
        }
        if (typeof encoded === 'string' && encoded.length > __cfg.maxResultBytes) {
          resolveBootstrap({
            ok: false,
            errorCode: 'SERIALIZATION_ERROR',
            errorMessage: 'Script return value exceeded maximum size (' + __cfg.maxResultBytes + ' bytes)',
          });
          return;
        }
        resolveBootstrap({ok: true, value: JSON.parse(encoded)});
        return;
      }
      let rawErrorCode = typeof data.errorCode === 'string' ? data.errorCode : 'RUNTIME_ERROR';
      const rawDetailCode =
        typeof data.errorDetailCode === 'string' && data.errorDetailCode
          ? data.errorDetailCode.slice(0, __cfg.maxDetailCodeLength)
          : '';
      const rejectLockdownFailed =
        rawDetailCode === 'LOCKDOWN_FAILED' && (!__cfg.lockdownGlobals || lockdownCompleted);
      if (rejectLockdownFailed && rawErrorCode === 'FACADE_ERROR') {
        rawErrorCode = 'RUNTIME_ERROR';
      }
      const errOutcome = {
        ok: false,
        errorCode: rawErrorCode,
        errorMessage: String(data.errorMessage || 'Script execution failed').slice(0, __cfg.maxErrorLength),
      };
      if (__cfg.includeErrorDetails) {
        if (
          rawDetailCode &&
          !rejectLockdownFailed &&
          (rawErrorCode !== 'FACADE_ERROR' || rawDetailCode === 'LOCKDOWN_FAILED')
        ) {
          errOutcome.errorDetailCode = rawDetailCode;
        }
        if (rawErrorCode !== 'FACADE_ERROR' && typeof data.stack === 'string' && data.stack) {
          errOutcome.stack = data.stack.slice(0, __cfg.maxStackChars);
        }
      }
      resolveBootstrap(errOutcome);
    };

    worker.onerror = (err) => {
      if (err && typeof err.preventDefault === 'function') err.preventDefault();
      cleanup();
      resolveBootstrap({
        ok: false,
        errorCode: 'RUNTIME_ERROR',
        errorMessage: String((err && err.message) || 'Worker execution failed').slice(0, __cfg.maxErrorLength),
      });
    };

    const onWindowMessage = (event) => {
      const data = event && event.data;
      if (!data || data.type !== __cfg.portMessageType) return;
      const port = event.ports && event.ports[0];
      if (!port || portTransferred) return;
      portTransferred = true;
      window.removeEventListener('message', onWindowMessage);
      worker.postMessage(
        {
          type: 'init',
          pageFacadeBundle: __cfg.pageFacadeBundle,
          modelScript: __cfg.modelScript,
          facadeParam: __cfg.facadeParam,
          lockdownGlobals: __cfg.lockdownGlobals,
          includeErrorDetails: __cfg.includeErrorDetails,
          drainPendingRpcs: __cfg.drainPendingRpcs,
        },
        [port]
      );
    };

    window.addEventListener('message', onWindowMessage);
    window.postMessage({type: 'agy-script-jail-ready'}, '*');
  });
})()`;
}

/**
 * Spawns and initializes a single hardened `WebContentsView` (`about:blank`) for either the
 * warm pool or an on-demand cold start. Closes the view on any initialization failure or timeout.
 */
async function spawnJail(): Promise<SpawnedJail> {
  if (shuttingDown) {
    throw new JailSpawnError(SHUTDOWN_ERROR_MESSAGE);
  }
  const jailSession = getOrCreateScriptJailSession();
  scrubAndAssertZeroSessionPreloads(jailSession);
  const spawnEpoch = preloadEpoch;
  const jailView = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      navigateOnDragDrop: false,
      backgroundThrottling: false,
      webgl: false,
      spellcheck: false,
      devTools: false,
      safeDialogs: true,
      partition: SCRIPT_JAIL_PARTITION,
      preload: SCRIPT_JAIL_PRELOAD_PATH,
    },
  });
  liveJailViews.add(jailView);
  const jailContents = jailView.webContents;
  jailContents.once('destroyed', () => {
    liveJailViews.delete(jailView);
  });
  hardenScriptJailWebContents(jailContents);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onDead: (() => void) | undefined;
  try {
    await Promise.race([
      jailContents.loadURL('about:blank'),
      new Promise<never>((_, reject) => {
        onDead = () =>
          reject(
            new JailSpawnError(
              'Script jail renderer exited during initialization',
            ),
          );
        jailContents.once('render-process-gone', onDead);
        jailContents.once('destroyed', onDead);
        timer = setTimeout(
          () =>
            reject(
              new JailSpawnError(
                `Script jail initialization timed out after ${SCRIPT_JAIL_ACQUIRE_TIMEOUT_MS}ms`,
              ),
            ),
          SCRIPT_JAIL_ACQUIRE_TIMEOUT_MS,
        );
        timer.unref?.();
      }),
    ]);
    if (shuttingDown) {
      throw new JailSpawnError(SHUTDOWN_ERROR_MESSAGE);
    }
    if (jailContents.isDestroyed()) {
      throw new JailSpawnError(
        'Script jail WebContents was destroyed during initialization',
      );
    }
    return { jailView, jailContents, spawnEpoch };
  } catch (err: unknown) {
    closeJailViewSafely(jailView, jailContents);
    throw err instanceof JailSpawnError
      ? err
      : new JailSpawnError(err instanceof Error ? err.message : String(err));
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (onDead) {
      jailContents.removeListener('render-process-gone', onDead);
      jailContents.removeListener('destroyed', onDead);
    }
  }
}

async function createWarmJailEntry(
  attempt = 0,
): Promise<IdleWarmJailEntry | null> {
  if (shuttingDown || !poolActivated) {
    return null;
  }
  const startEpoch = poolLifecycleEpoch;
  try {
    const { jailView, jailContents, spawnEpoch } = await spawnJail();
    if (
      shuttingDown ||
      !poolActivated ||
      poolLifecycleEpoch !== startEpoch ||
      preloadEpoch !== spawnEpoch ||
      jailContents.isDestroyed()
    ) {
      closeJailViewSafely(jailView, jailContents);
      return !shuttingDown &&
        poolActivated &&
        poolLifecycleEpoch === startEpoch &&
        preloadEpoch !== spawnEpoch &&
        attempt < 2
        ? createWarmJailEntry(attempt + 1)
        : null;
    }
    const onIdleDead = (): void => {
      const idx = idleWarmJails.indexOf(entryRef);
      if (idx !== -1) {
        idleWarmJails.splice(idx, 1);
      }
      try {
        entryRef.detachIdleListeners();
      } catch {
        // Ignore listener-removal errors during cleanup.
      }
      closeJailViewSafely(jailView, jailContents);
      if (shuttingDown || !poolActivated) {
        return;
      }
      consecutiveIdleDeaths++;
      schedulePoolRefill();
    };
    const detachIdleListeners = (): void => {
      jailContents.removeListener('render-process-gone', onIdleDead);
      jailContents.removeListener('destroyed', onIdleDead);
    };
    const entryRef: IdleWarmJailEntry = {
      jailView,
      jailContents,
      detachIdleListeners,
    };
    jailContents.once('render-process-gone', onIdleDead);
    jailContents.once('destroyed', onIdleDead);
    return entryRef;
  } catch {
    return null;
  }
}

function schedulePoolRefill(): void {
  if (
    shuttingDown ||
    !poolActivated ||
    consecutiveIdleDeaths > MAX_CONSECUTIVE_IDLE_DEATHS
  ) {
    return;
  }
  const startEpoch = poolLifecycleEpoch;
  while (
    idleWarmJails.length + inFlightWarmups.size <
    SCRIPT_JAIL_POOL_TARGET_IDLE
  ) {
    const taskPromise: Promise<void> = createWarmJailEntry()
      .then((entry) => {
        if (!entry) {
          return;
        }
        if (
          !shuttingDown &&
          poolActivated &&
          poolLifecycleEpoch === startEpoch &&
          idleWarmJails.length < SCRIPT_JAIL_POOL_TARGET_IDLE &&
          !entry.jailContents.isDestroyed()
        ) {
          idleWarmJails.push(entry);
        } else {
          try {
            entry.detachIdleListeners();
          } catch {
            // Ignore listener-removal errors during discard.
          }
          closeJailViewSafely(entry.jailView, entry.jailContents);
        }
      })
      .finally(() => {
        inFlightWarmups.delete(taskPromise);
        recordPoolIdle(false);
      });
    inFlightWarmups.add(taskPromise);
  }
  recordPoolIdle(false);
}

async function ensurePoolReady(opts?: {
  deferRefill?: boolean;
  isCanceled?: () => boolean;
}): Promise<void> {
  if (shuttingDown) {
    throw new JailSpawnError(SHUTDOWN_ERROR_MESSAGE);
  }
  if (opts?.isCanceled?.()) {
    throw new JailSpawnError('Script jail acquisition was canceled');
  }
  const startEpoch = poolLifecycleEpoch;
  const jailSession = getOrCreateScriptJailSession();
  await hardenScriptJailSession(jailSession);
  if (shuttingDown) {
    throw new JailSpawnError(SHUTDOWN_ERROR_MESSAGE);
  }
  if (poolLifecycleEpoch !== startEpoch || opts?.isCanceled?.()) {
    throw new JailSpawnError('Script jail acquisition was canceled');
  }
  if (!opts?.deferRefill) {
    poolActivated = true;
    consecutiveIdleDeaths = 0;
  }
}

async function acquireJailForRun(opts?: {
  deferRefill?: boolean;
  isCanceled?: () => boolean;
}): Promise<AcquiredJail> {
  const deferRefill = opts?.deferRefill === true;
  const isCanceled = opts?.isCanceled;
  await ensurePoolReady({ deferRefill, isCanceled });
  while (idleWarmJails.length > 0) {
    const warm = idleWarmJails.shift();
    if (!warm) {
      continue;
    }
    warm.detachIdleListeners();
    if (!warm.jailContents.isDestroyed()) {
      if (!deferRefill) {
        schedulePoolRefill();
      }
      return { jailView: warm.jailView, jailContents: warm.jailContents };
    }
    liveJailViews.delete(warm.jailView);
  }
  try {
    const { jailView, jailContents } = await spawnJail();
    return { jailView, jailContents };
  } finally {
    if (!deferRefill && !isCanceled?.()) {
      schedulePoolRefill();
    }
  }
}

async function warmScriptJailInternal(): Promise<boolean> {
  if (!isScriptJailAvailable()) {
    return false;
  }
  const startEpoch = poolLifecycleEpoch;
  clearIdleEvictionTimer();
  try {
    await ensurePoolReady();
    schedulePoolRefill();
    await waitForScriptJailPoolIdle();
    return (
      !shuttingDown &&
      poolLifecycleEpoch === startEpoch &&
      idleWarmJails.length > 0
    );
  } catch {
    return false;
  } finally {
    if (!shuttingDown && poolLifecycleEpoch === startEpoch) {
      recordPoolIdle(true);
    }
  }
}

/**
 * Activates and pre-warms the disposable script-jail pool (`SCRIPT_JAIL_POOL_TARGET_IDLE = 2`).
 *
 * The pool is NOT warmed at Hub startup so flag-off users pay zero memory or process cost.
 * Once activated via `warmScriptJail` or the first `runScriptInJail` call, the pool maintains
 * 2 idle pre-warmed jails (with `about:blank` loaded) and refills asynchronously as jails are consumed.
 */
export async function warmScriptJail(
  sender: ScriptJailSenderBase | null | undefined,
  senderFrame?: ScriptJailSenderFrame | null,
): Promise<boolean> {
  assertAuthorizedJailSender(sender, senderFrame);
  return warmScriptJailInternal();
}

/**
 * Internal main-process-only variant of {@link warmScriptJail}. Never expose
 * through `preload.ts` or `ipcHandlers.ts`.
 */
export async function warmScriptJailMain(): Promise<boolean> {
  return warmScriptJailInternal();
}

function abortScriptInJailForOwner(
  ownerKey: string,
  jailId: unknown,
): boolean {
  if (!isValidJailId(jailId)) {
    return false;
  }
  const queued = queuedJails.get(jailId);
  if (queued) {
    if (queued.ownerKey !== ownerKey) {
      return false;
    }
    queued.settleQueued(
      failResult('SCRIPT_ABORTED', 'Script aborted by host'),
    );
    return true;
  }
  const active = activeJails.get(jailId);
  if (!active || active.ownerKey !== ownerKey) {
    return false;
  }
  active.abort(failResult('SCRIPT_ABORTED', 'Script aborted by host'));
  return true;
}

/** Aborts a queued or running script-jail execution owned by `sender`. */
export function abortScriptInJail(
  sender: ScriptJailSenderBase | null | undefined,
  jailId: unknown,
  senderFrame?: ScriptJailSenderFrame | null,
): boolean {
  assertAuthorizedJailSender(sender, senderFrame);
  return abortScriptInJailForOwner(
    rendererOwnerKey(sender.id as number),
    jailId,
  );
}

/**
 * Internal main-process-only variant of {@link abortScriptInJail}; only aborts
 * runs started via {@link runScriptInJailMain}. Never expose over IPC.
 */
export function abortScriptInJailMain(jailId: unknown): boolean {
  return abortScriptInJailForOwner(MAIN_OWNER_KEY, jailId);
}

function pumpJailQueue(): void {
  if (shuttingDown) {
    return;
  }
  while (activeJails.size < MAX_CONCURRENT_JAILS_GLOBAL) {
    let nextEntry: QueuedJailEntry | undefined;
    for (const entry of queuedJails.values()) {
      if (
        getRunningCountForOwner(entry.ownerKey) <
        MAX_CONCURRENT_JAILS_PER_SENDER
      ) {
        nextEntry = entry;
        break;
      }
    }
    if (!nextEntry) {
      break;
    }
    queuedJails.delete(nextEntry.jailId);
    admitAndRunJailEntry(nextEntry);
  }
}

function admitAndRunJailEntry(entry: QueuedJailEntry): void {
  const { jailId, owner, ownerKey, req, config, timeoutMs, resolveRun } = entry;
  let earlyResult: ScriptJailFailureResult | undefined;
  let resolveEarlyResult!: (res: ScriptJailFailureResult) => void;
  const earlyExitPromise = new Promise<ScriptJailFailureResult>((resolve) => {
    resolveEarlyResult = (res) => {
      earlyResult ??= res;
      resolve(earlyResult);
    };
  });
  entry.detachQueuedWatcher();
  const unregisterRunningSenderAbort =
    owner.kind === 'renderer'
      ? registerSenderAbortCallback(owner.sender, (res) =>
          resolveEarlyResult(res),
        )
      : () => {};
  const activeRecord: ActiveJailEntry = {
    ownerKey,
    abort: (res) =>
      resolveEarlyResult(
        res ?? failResult('SCRIPT_ABORTED', 'Script aborted by host'),
      ),
  };
  clearIdleEvictionTimer();
  activeJails.set(jailId, activeRecord);
  void (async (): Promise<ScriptJailResult> => {
    // Keep jailView anchored in the run closure (in addition to liveJailViews)
    // so V8 GC cannot finalize the detached WebContentsView while webContents is executing.
    let jailView: WebContentsView | undefined;
    let jailContents: WebContents | undefined;
    let port1: MessagePortMain | undefined;
    let port2: MessagePortMain | undefined;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let rssWatchdogHandle: ReturnType<typeof setInterval> | undefined;
    const shouldVerifySandbox =
      process.platform === 'win32' && config.lockdownGlobals;
    let refillAllowed = !shouldVerifySandbox;
    let processGone = false;
    let forceKillSent = false;
    let acquiredPid = 0;
    let acquiredCreationTime: number | undefined;
    try {
      let acquireTimeoutHandle: ReturnType<typeof setTimeout> | undefined;
      let acquireCanceled = false;
      const acquirePromise = acquireJailForRun({
        deferRefill: shouldVerifySandbox,
        isCanceled: () =>
          acquireCanceled ||
          earlyResult !== undefined ||
          activeRecord.abortedByTeardown === true,
      });
      const closeOrphanAcquire = (): void => {
        acquireCanceled = true;
        void acquirePromise.then(
          (j) => {
            closeJailViewSafely(j.jailView, j.jailContents);
          },
          () => {},
        );
      };
      try {
        const acquiredOrEarly = await Promise.race<AcquireRaceResult>([
          acquirePromise.then(
            (jail): AcquireRaceResult => ({ kind: 'acquired', jail }),
          ),
          earlyExitPromise.then(
            (res): AcquireRaceResult => ({ kind: 'early', res }),
          ),
          new Promise<never>((_, reject) => {
            acquireTimeoutHandle = setTimeout(
              () =>
                reject(
                  new JailSpawnError(
                    `Script jail acquisition timed out after ${SCRIPT_JAIL_ACQUIRE_TIMEOUT_MS}ms`,
                  ),
                ),
              SCRIPT_JAIL_ACQUIRE_TIMEOUT_MS,
            );
          }),
        ]);
        if (acquiredOrEarly.kind === 'early') {
          closeOrphanAcquire();
          return acquiredOrEarly.res;
        }
        ({ jailView, jailContents } = acquiredOrEarly.jail);
      } catch (acquireErr: unknown) {
        closeOrphanAcquire();
        throw acquireErr;
      } finally {
        if (acquireTimeoutHandle !== undefined) {
          clearTimeout(acquireTimeoutHandle);
        }
      }
      if (earlyResult || shuttingDown) {
        return (
          earlyResult ?? failResult('SCRIPT_ABORTED', SHUTDOWN_ERROR_MESSAGE)
        );
      }
      // Attach death listeners before Windows sandbox verification so a crash
      // during startup resolves JAIL_CRASHED instead of latching SANDBOX_UNAVAILABLE.
      jailContents.once('render-process-gone', (_event, details) => {
        processGone = true;
        resolveEarlyResult(
          failResult(
            'JAIL_CRASHED',
            `Script jail renderer process exited (${details?.reason ?? 'unknown'})`,
          ),
        );
      });
      jailContents.once('destroyed', () => {
        resolveEarlyResult(
          failResult('JAIL_CRASHED', 'Script jail WebContents was destroyed'),
        );
      });
      if (shouldVerifySandbox) {
        const verifyOutcome = await verifyJailRendererSandbox(
          jailContents,
          earlyExitPromise,
          () => earlyResult,
        );
        if (earlyResult || shuttingDown) {
          return (
            earlyResult ?? failResult('SCRIPT_ABORTED', SHUTDOWN_ERROR_MESSAGE)
          );
        }
        if (verifyOutcome.kind === 'early') {
          return verifyOutcome.result;
        }
        if (verifyOutcome.kind === 'crashed') {
          return failResult('JAIL_CRASHED', verifyOutcome.message);
        }
        if (verifyOutcome.kind === 'unavailable') {
          // Content-free (SM-7) metadata only; ScriptJailRunner drops errorMessage.
          console.warn(
            `[ScriptJail] Renderer sandbox verification failed: ${verifyOutcome.logFields}`,
          );
          poolActivated = false;
          clearIdleEvictionTimer();
          closeAllIdleWarmJails();
          for (const queued of [...queuedJails.values()]) {
            if (queued.config.lockdownGlobals) {
              queued.settleQueued(
                failResult('SANDBOX_UNAVAILABLE', verifyOutcome.reason),
              );
            }
          }
          return failResult('SANDBOX_UNAVAILABLE', verifyOutcome.reason);
        }
        acquiredPid = verifyOutcome.pid;
        acquiredCreationTime = verifyOutcome.creationTime;
        activeRecord.killTarget = {
          pid: acquiredPid,
          creationTime: acquiredCreationTime,
          jailView,
          jailContents,
          isProcessGone: () => processGone,
        };
        poolActivated = true;
        consecutiveIdleDeaths = 0;
        refillAllowed = true;
        schedulePoolRefill();
      } else {
        // Sample PID and creationTime at acquire (not teardown) so a PID
        // reused before finally can never match the SIGKILL guard.
        acquiredPid = readOsPid(jailContents);
        acquiredCreationTime = tabCreationTime(readProcessMetric(acquiredPid));
        activeRecord.killTarget = {
          pid: acquiredPid,
          creationTime: acquiredCreationTime,
          jailView,
          jailContents,
          isProcessGone: () => processGone,
        };
      }
      // Start execution timeout at jail assignment (not while queued or acquiring a jail).
      timeoutHandle = setTimeout(() => {
        resolveEarlyResult(
          failResult(
            'TIMEOUT',
            `Script execution timed out after ${timeoutMs}ms`,
          ),
        );
      }, timeoutMs);
      ({ port1, port2 } = new MessageChannelMain());
      const bootstrapCode = buildScriptJailBootstrapCode({
        pageFacadeBundle: req.pageFacadeBundle,
        modelScript: req.modelScript,
        facadeParam: config.facadeParam,
        lockdownGlobals: config.lockdownGlobals,
        includeErrorDetails: config.includeErrorDetails,
        drainPendingRpcs: config.drainPendingRpcs,
      });
      rssWatchdogHandle = setInterval(() => {
        if (processGone || earlyResult) {
          return;
        }
        const pid = readOsPid(jailContents);
        if (pid <= 0 || pid === process.pid) {
          return;
        }
        const metric = readProcessMetric(pid);
        if (!metric || metric.type !== 'Tab') {
          return;
        }
        const currentCreationTime = tabCreationTime(metric);
        if (
          pid === acquiredPid &&
          acquiredCreationTime !== undefined &&
          currentCreationTime !== undefined &&
          currentCreationTime !== acquiredCreationTime
        ) {
          return;
        }
        if (readJailMemoryKb(metric) > MAX_SCRIPT_JAIL_RSS_KB) {
          resolveEarlyResult(
            failResult(
              'RESOURCE_LIMIT',
              `Script jail exceeded memory limit (${MAX_SCRIPT_JAIL_RSS_KB / 1024} MB)`,
            ),
          );
          forceKillSent = forceKillExclusiveTab(
            pid,
            pid === acquiredPid ? acquiredCreationTime : undefined,
            jailView,
            jailContents,
            () => processGone,
            metric,
          );
          if (forceKillSent) {
            activeRecord.killTarget = undefined;
          }
        }
      }, SCRIPT_JAIL_RSS_POLL_INTERVAL_MS);
      rssWatchdogHandle.unref?.();
      const execPromise: Promise<ScriptJailResult> = executeJavaScriptWhenReady(
        jailContents,
        bootstrapCode,
        false,
      ).then(
        (rawOutcome): ScriptJailResult => {
          if (!rawOutcome || typeof rawOutcome !== 'object') {
            return failResult(
              'JAIL_CRASHED',
              'Script jail returned an invalid bootstrap response',
            );
          }
          const outcome = rawOutcome as RawWorkerOutcome;
          if (outcome.ok === true) {
            return outcome.value === undefined
              ? { ok: true }
              : { ok: true, value: outcome.value };
          }
          const mappedErrorCode: ScriptJailErrorCode =
            typeof outcome.errorCode === 'string' &&
            WORKER_ERROR_CODES.has(outcome.errorCode)
              ? (outcome.errorCode as ScriptJailWorkerErrorCode)
              : 'RUNTIME_ERROR';
          const allowDetails =
            config.includeErrorDetails &&
            (mappedErrorCode === 'RUNTIME_ERROR' ||
              mappedErrorCode === 'SYNTAX_ERROR' ||
              mappedErrorCode === 'FACADE_ERROR');
          const details: ScriptJailFailureDetails | undefined = allowDetails
            ? {
                ...(typeof outcome.errorDetailCode === 'string' &&
                outcome.errorDetailCode &&
                (mappedErrorCode !== 'FACADE_ERROR' ||
                  (config.lockdownGlobals &&
                    outcome.errorDetailCode === 'LOCKDOWN_FAILED'))
                  ? { errorDetailCode: outcome.errorDetailCode }
                  : {}),
                ...(typeof outcome.stack === 'string' &&
                outcome.stack &&
                mappedErrorCode !== 'FACADE_ERROR'
                  ? { stack: outcome.stack }
                  : {}),
              }
            : undefined;
          return failResult(
            mappedErrorCode,
            typeof outcome.errorMessage === 'string' && outcome.errorMessage
              ? outcome.errorMessage
              : 'Script execution failed',
            details,
          );
        },
        (err: unknown): ScriptJailResult =>
          failResult(
            'JAIL_CRASHED',
            err instanceof Error ? err.message : String(err),
          ),
      );
      // Port-as-admission: deliver port2 to the caller ONLY when a jail has
      // been assigned and started (before forwarding port1 into the jail).
      if (owner.kind === 'renderer') {
        owner.sender.postMessage(SCRIPT_JAIL_PORT_CHANNEL, { jailId }, [port2]);
      } else {
        owner.onPort(port2);
      }
      if (earlyResult || shuttingDown) {
        return (
          earlyResult ?? failResult('SCRIPT_ABORTED', SHUTDOWN_ERROR_MESSAGE)
        );
      }
      jailContents.postMessage(SCRIPT_JAIL_PORT_CHANNEL, null, [port1]);
      return await Promise.race([execPromise, earlyExitPromise]);
    } catch (err: unknown) {
      if (earlyResult) {
        return earlyResult;
      }
      if (shuttingDown) {
        return failResult('SCRIPT_ABORTED', SHUTDOWN_ERROR_MESSAGE);
      }
      const code: ScriptJailErrorCode =
        err instanceof JailSpawnError ? 'JAIL_CRASHED' : 'INTERNAL_ERROR';
      return failResult(code, err instanceof Error ? err.message : String(err));
    } finally {
      const inTeardown = shuttingDown || activeRecord.abortedByTeardown === true;
      if (activeJails.get(jailId) === activeRecord) {
        activeJails.delete(jailId);
      }
      unregisterRunningSenderAbort();
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
      if (rssWatchdogHandle !== undefined) {
        clearInterval(rssWatchdogHandle);
      }
      const needsForceKillFallback =
        !inTeardown &&
        !processGone &&
        !forceKillSent &&
        earlyResult !== undefined &&
        !earlyResult.ok &&
        (earlyResult.errorCode === 'TIMEOUT' ||
          earlyResult.errorCode === 'SCRIPT_ABORTED' ||
          earlyResult.errorCode === 'RESOURCE_LIMIT');
      const teardownPid = needsForceKillFallback ? readOsPid(jailContents) : 0;
      const teardownCreationTime =
        teardownPid > 0 && teardownPid === acquiredPid
          ? acquiredCreationTime
          : undefined;
      try {
        if (inTeardown) {
          try {
            port1?.close();
          } catch {
            // Ignore port-close errors during shutdown/reset.
          }
          try {
            port2?.close();
          } catch {
            // Ignore port-close errors during shutdown/reset.
          }
          closeJailViewSafely(jailView, jailContents);
        } else {
          port1?.close();
          port2?.close();
          closeJailView(jailView, jailContents);
        }
      } finally {
        if (!inTeardown && !shuttingDown) {
          if (teardownPid > 0) {
            scheduleForceKillIfLingering(
              teardownPid,
              teardownCreationTime,
              jailView,
              jailContents,
              () => processGone,
            );
          }
          // A throwing teardown step must not stall the queue or the warm pool.
          pumpJailQueue();
          if (refillAllowed) {
            schedulePoolRefill();
          }
          recordPoolIdle(true);
        }
      }
    }
  })().then(resolveRun, (err: unknown) =>
    resolveRun(
      failResult(
        'INTERNAL_ERROR',
        err instanceof Error ? err.message : String(err),
      ),
    ),
  );
}

async function enqueueScriptJailRun(
  owner: JailOwner,
  req: unknown,
  config: JailRunConfig,
): Promise<ScriptJailResult> {
  if (shuttingDown) {
    return failResult('SCRIPT_ABORTED', SHUTDOWN_ERROR_MESSAGE);
  }
  const unavailable = sandboxUnavailableReason();
  if (unavailable !== null) {
    return failResult('SANDBOX_UNAVAILABLE', unavailable);
  }
  if (!req || typeof req !== 'object') {
    return failResult('INVALID_REQUEST', 'Request payload must be an object');
  }
  const rawReq = req as Record<string, unknown>;
  if (!isValidJailId(rawReq.jailId)) {
    return failResult(
      'INVALID_REQUEST',
      'jailId must be a valid non-empty identifier',
    );
  }
  const jailId = rawReq.jailId;
  if (activeJails.has(jailId) || queuedJails.has(jailId)) {
    return failResult('INVALID_REQUEST', `Duplicate active jailId: ${jailId}`);
  }
  if (
    typeof rawReq.pageFacadeBundle !== 'string' ||
    rawReq.pageFacadeBundle.trim() === ''
  ) {
    return failResult(
      'INVALID_REQUEST',
      'pageFacadeBundle must be a non-empty string',
    );
  }
  if (typeof rawReq.modelScript !== 'string') {
    return failResult('INVALID_REQUEST', 'modelScript must be a string');
  }
  if (!isValidFacadeParam(config.facadeParam)) {
    return failResult(
      'INVALID_REQUEST',
      'facadeParam must be a valid non-reserved JS identifier',
    );
  }
  const { ownerKey } = owner;
  const canAdmitImmediately =
    activeJails.size < MAX_CONCURRENT_JAILS_GLOBAL &&
    getRunningCountForOwner(ownerKey) < MAX_CONCURRENT_JAILS_PER_SENDER &&
    getQueuedCountForOwner(ownerKey) === 0;
  if (!canAdmitImmediately) {
    if (getQueuedCountForOwner(ownerKey) >= MAX_QUEUED_JAILS_PER_SENDER) {
      return failResult(
        'RESOURCE_LIMIT',
        `Too many queued script jails for sender (max ${MAX_QUEUED_JAILS_PER_SENDER})`,
      );
    }
    if (queuedJails.size >= MAX_QUEUED_JAILS_GLOBAL) {
      return failResult(
        'RESOURCE_LIMIT',
        `Too many queued script jails globally (max ${MAX_QUEUED_JAILS_GLOBAL})`,
      );
    }
  }
  const timeoutMs = resolveScriptJailTimeoutMs(rawReq);
  const validatedReq: ScriptJailRequest = {
    jailId,
    pageFacadeBundle: rawReq.pageFacadeBundle,
    modelScript: rawReq.modelScript,
    ...(typeof rawReq.timeoutMs === 'number'
      ? { timeoutMs: rawReq.timeoutMs }
      : {}),
  };
  return new Promise<ScriptJailResult>((resolveRun) => {
    const detachQueuedWatcher =
      owner.kind === 'renderer'
        ? registerSenderAbortCallback(owner.sender, (res) =>
            entry.settleQueued(res),
          )
        : () => {};
    const entry: QueuedJailEntry = {
      jailId,
      owner,
      ownerKey,
      req: validatedReq,
      config,
      timeoutMs,
      resolveRun,
      detachQueuedWatcher,
      settleQueued: (res) => {
        if (!queuedJails.delete(jailId)) {
          return;
        }
        detachQueuedWatcher();
        resolveRun(res);
      },
    };
    clearIdleEvictionTimer();
    queuedJails.set(jailId, entry);
    pumpJailQueue();
  });
}

/**
 * Enqueues or admits an untrusted agent script for execution inside a single-use,
 * zero-egress `WebContentsView` from the pre-warmed pool (or cold-started on demand).
 */
export async function runScriptInJail(
  sender: ScriptJailSender | null | undefined,
  req: unknown,
  senderFrame?: ScriptJailSenderFrame | null,
): Promise<ScriptJailResult> {
  assertAuthorizedJailSender(sender, senderFrame);
  const authorizedSender = sender;
  return enqueueScriptJailRun(
    {
      kind: 'renderer',
      ownerKey: rendererOwnerKey(authorizedSender.id),
      sender: authorizedSender,
    },
    req,
    {
      facadeParam: 'page',
      lockdownGlobals: false,
      includeErrorDetails: false,
      drainPendingRpcs: false,
    },
  );
}

/**
 * Internal main-process-only entrypoint sharing the global FIFO queue, warm
 * pool, `--no-sandbox` fail-closed gate, 30 s timeout cap, 512 MB RSS watchdog,
 * and session hardening with {@link runScriptInJail}. Delivers `port2` directly
 * to `req.onPort` on admission. Never expose through `preload.ts` or `ipcHandlers.ts`.
 */
export async function runScriptInJailMain(
  req: unknown,
): Promise<ScriptJailResult> {
  if (shuttingDown) {
    return failResult('SCRIPT_ABORTED', SHUTDOWN_ERROR_MESSAGE);
  }
  const unavailable = sandboxUnavailableReason();
  if (unavailable !== null) {
    return failResult('SANDBOX_UNAVAILABLE', unavailable);
  }
  if (!req || typeof req !== 'object') {
    return failResult('INVALID_REQUEST', 'Request payload must be an object');
  }
  const rawReq = req as Record<string, unknown>;
  if (typeof rawReq.onPort !== 'function') {
    return failResult('INVALID_REQUEST', 'onPort must be a function');
  }
  const facadeParam =
    rawReq.facadeParam === undefined ? 'page' : rawReq.facadeParam;
  if (typeof facadeParam !== 'string' || !isValidFacadeParam(facadeParam)) {
    return failResult(
      'INVALID_REQUEST',
      'facadeParam must be a valid non-reserved JS identifier',
    );
  }
  return enqueueScriptJailRun(
    {
      kind: 'main',
      ownerKey: MAIN_OWNER_KEY,
      onPort: rawReq.onPort as (port: MessagePortMain) => void,
    },
    req,
    {
      facadeParam,
      lockdownGlobals: rawReq.lockdownGlobals === true,
      includeErrorDetails: true,
      drainPendingRpcs: rawReq.drainPendingRpcs === true,
    },
  );
}
