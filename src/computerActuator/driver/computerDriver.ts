/**
 * @fileoverview Layer 3 of the computer actuator: the computer surface driver.
 * A surface (the AGY Hub's macOS helper, a future Linux or Windows one)
 * implements these finite host primitives, and the computer action layer
 * (Layer 2) drives it through them. Core methods are required across all
 * surfaces; temporary per-OS gaps fail closed with `NOT_IMPLEMENTED` rather
 * than optional members or silent stubs.
 *
 * Coordinates are global display points with the origin at the top-left of the
 * main display; captures report their pixel size and the display's scale.
 *
 * Confinement is part of every input call, not an optional extra: each input
 * primitive receives the {@link ConfinementPolicy} it must enforce before any
 * event reaches the OS, and a surface that can't enforce it advertises
 * `appConfinementVersion: 0`, which Layer 2 never sends input to.
 */

import type { ForegroundStepOutcome, DriverUnsupported } from './errors';

/**
 * App-confinement level this layer forwards (R4): 1 = allowed apps (§9 lock)
 * plus WINDOW_OFF_DISPLAY; 2 = 1 + the browser page policy (R3 minimal) and
 * browser_pages / blocked_host back; 3 = 2 + background actions (bind_app,
 * AX snapshot/actions, window capture), each confined like input. The Hello
 * advertises min(surface, this).
 */
export const HANDLER_CONFINEMENT_VERSION = 3;

export interface DisplayGeometry {
    displayId: number;
    widthPoints: number;
    heightPoints: number;
    widthPixels: number;
    heightPixels: number;
    scaleFactor: number;
}

export interface DriverPermissions {
    accessibility: boolean;
    screenCapture: boolean;
}

export interface SurfaceDescription {
    mainDisplay: DisplayGeometry;
    permissions: DriverPermissions;
    osVersion: string;
    executorVersion: string;
    appConfinementVersion: number;
    sensitiveGate?: boolean;
    backgroundKeys?: boolean;
    backgroundType?: boolean;
    unsupportedReasons?: boolean;
    foregroundStep?: boolean;
    windowCoordinates?: boolean;
    backgroundWindowPointer?: boolean;
    backgroundPointerBatch?: boolean;
    fgRestore?: boolean;
    fgRestoreKeepStage?: boolean;
    dragWaypoints?: boolean;
    extendedWindowPointer?: boolean;
    backgroundOpenFile?: boolean;
    appPrecheck?: boolean;
    axMenu?: boolean;
}

export interface ConfinementPagePolicy {
    enforce: boolean;
    epoch: number;
    blockedDomains: string[];
}

export interface ConfinementPolicy {
    allowedAppIds: string[];
    pagePolicy?: ConfinementPagePolicy;
}

export interface DriverActor {
    id: string;
    label?: string;
    colorIndex?: number;
}

export interface WindowTarget {
    id: number;
    appId?: string;
    expectedWidth?: number;
    expectedHeight?: number;
}

export interface MouseClickAction {
    type: 'click';
    x: number;
    y: number;
    button?: 'left' | 'right' | 'middle';
    clickCount?: number;
    holdMs?: number;
    modifiers?: string[];
    window?: WindowTarget;
}

export interface MouseMoveAction {
    type: 'move';
    x: number;
    y: number;
    holdMs?: number;
    modifiers?: string[];
    window?: WindowTarget;
}

export interface MousePoint {
    x: number;
    y: number;
}

export interface MouseDragAction {
    type: 'drag';
    x: number;
    y: number;
    toX: number;
    toY: number;
    viaPoints?: MousePoint[];
    holdMs?: number;
    modifiers?: string[];
    window?: WindowTarget;
}

export interface MouseScrollAction {
    type: 'scroll';
    x?: number;
    y?: number;
    deltaXLines: number;
    deltaYLines: number;
    modifiers?: string[];
    window?: WindowTarget;
}

export type MouseAction =
    | MouseClickAction
    | MouseMoveAction
    | MouseDragAction
    | MouseScrollAction;

export interface MouseActionOutcome {
    targetAppId?: string;
    windowId?: number;
    unsupported?: DriverUnsupported;
    fgSessionOpened?: boolean;
    [key: string]: unknown;
}

export interface GateForceRequest {
    category?: string;
    summary?: string;
}

export type GateDirective =
    | { expectFingerprint: string }
    | { force?: GateForceRequest; hardOnly?: boolean };

export interface DriverCallOptions {
    policy: ConfinementPolicy;
    actor?: DriverActor;
    gate?: GateDirective;
    fgSession?: string;
}

export interface MouseCallOptions extends DriverCallOptions {
    backgroundOnly?: boolean;
    forceForeground?: boolean;
    batchVerify?: Record<string, unknown> | string;
    signal?: AbortSignal;
}

export interface CaptureOptions {
    maxLongEdgePx: number;
    policy: ConfinementPolicy;
    actor?: DriverActor;
    signal?: AbortSignal;
}

export type BrowserPageVerdict =
    | 'allowed'
    | 'neutral'
    | 'needs_permission'
    | 'unreadable'
    | 'policy_blocked'
    | 'unspecified';

export interface BrowserPageReport {
    appId: string;
    host: string;
    url: string;
    verdict: BrowserPageVerdict;
    redacted?: boolean;
}

export interface FocusedAppInfo {
    appName: string;
    appId: string;
    pid: number;
    windowTitle: string;
}

export interface CaptureResult {
    png: Uint8Array;
    widthPx: number;
    heightPx: number;
    display: DisplayGeometry;
    focused?: FocusedAppInfo;
    browserPages?: BrowserPageReport[];
    windowOffDisplay?: string;
}

export interface FocusAppOptions {
    actor?: DriverActor;
    fgSession?: string;
    noLaunch?: boolean;
    windowId?: number;
    signal?: AbortSignal;
}

export interface FocusAppResult {
    appId: string;
    appName?: string;
    pid?: number;
    windowId?: number;
    windowTitle?: string;
    fgSessionOpened?: boolean;
}

export interface FgRestoreOptions {
    actor?: DriverActor;
    teardown?: boolean;
    keepStage?: boolean;
}

export type FgRestoreResult = ForegroundStepOutcome;

export interface AbortOptions {
    actorId?: string;
}

export interface UserInputEvent {
    reason: string;
    observedAtMs: number;
}

export interface ExecutorEvent {
    kind: 'exited' | 'restarted' | 'ready' | (string & {});
    code?: number | null;
    signal?: string | null;
    detail?: string;
}

export interface WindowBoundsChangeEvent {
    windowId: number;
    appId?: string;
    x?: number;
    y?: number;
    widthPoints?: number;
    heightPoints?: number;
}

export interface DescribeOptions {
    force?: boolean;
    signal?: AbortSignal;
    live?: boolean;
}

/**
 * Layer 3 surface primitive contract implemented by platform drivers and
 * {@link FakeComputerDriver}.
 */
export interface ComputerSurfaceDriver {
    readonly surfaceId: string;
    describe(o?: DescribeOptions): Promise<SurfaceDescription>;
    prewarm?(): void;
    dispose?(): void | Promise<void>;
    capture(o: CaptureOptions): Promise<CaptureResult>;
    mouse(action: MouseAction, o: MouseCallOptions): Promise<MouseActionOutcome | void>;
    key(keys: string, o: DriverCallOptions): Promise<void>;
    text(text: string, o: DriverCallOptions): Promise<void>;
    focusApp(app: string, o?: FocusAppOptions): Promise<FocusAppResult>;
    fgRestore?(session: string, o?: FgRestoreOptions): Promise<FgRestoreResult | undefined>;
    focused(o?: { signal?: AbortSignal }): Promise<FocusedAppInfo | undefined>;
    multiAgent(): boolean;
    abort(o?: AbortOptions): void;
    clearAbort(o?: AbortOptions): Promise<void>;
    setTakeoverArmed(armed: boolean): void;
    onUserInput(listener: (ev: UserInputEvent) => void): () => void;
    onExecutorEvent(listener: (ev: ExecutorEvent) => void): () => void;
    onCapabilityChange?(listener: () => void): () => void;
    onWindowBoundsChange?(listener: (ev: WindowBoundsChangeEvent) => void): () => void;
}
