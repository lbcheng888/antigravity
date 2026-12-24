/**
 * @fileoverview An optional Layer 3 capability: operating apps in the
 * background. A surface that implements ComputerBackgroundDriver can attach to
 * an app without activating it, read its accessibility tree, act on tree
 * elements and capture one window, all without moving the cursor, changing
 * the frontmost app or posting HID events, so the user keeps working while the
 * agent does. Additive to the frozen ComputerSurfaceDriver (v1): surfaces
 * without it keep working in the foreground only.
 *
 * Element refs are opaque `s<epoch>:e<N>` strings from the latest snapshots of
 * an app; a ref from a snapshot the surface no longer keeps fails STALE_REF.
 * Every call that reads or acts on an app enforces its ConfinementPolicy
 * (denied apps, the allowed apps, the browser page policy) before touching the
 * app, exactly like the foreground primitives.
 */

import type {
    BrowserPageReport,
    ComputerSurfaceDriver,
    ConfinementPolicy,
    DriverActor,
    DriverCallOptions,
} from './computerDriver';
import type { ForegroundStepOutcome } from './errors';

export interface BoundApp {
    appId: string;
    appName: string;
    pid: number;
}

export interface BindAppOptions {
    actor?: DriverActor;
    blockedAppIds?: string[];
    signal?: AbortSignal;
}

export interface OpenFileOptions {
    policy: ConfinementPolicy;
    actor?: DriverActor;
    blockedAppIds?: string[];
}

export interface OpenFileResult {
    appId: string;
    appName: string;
    pid: number;
    windowId: number;
    windowTitle: string;
}

export interface AxMenuOptions extends DriverCallOptions {
    blockedAppIds?: string[];
}

export interface AxMenuResult {
    appId: string;
    selected: string;
    path: string[];
    mark?: string;
    checked?: boolean;
}

export interface NotePreviewTargetOptions {
    policy: ConfinementPolicy;
    actor?: DriverActor;
}

export interface ElementBounds {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface WindowInfo {
    windowId: number;
    title: string;
    x: number;
    y: number;
    widthPoints: number;
    heightPoints: number;
    scaleFactor: number;
}

export interface ElementActionResult {
    appId: string;
    bounds?: ElementBounds;
    windowBounds?: ElementBounds;
    foregroundStep?: ForegroundStepOutcome;
    fgSessionOpened?: boolean;
}

export interface AxSnapshotOptions {
    appId: string;
    windowId?: number;
    includeMenubar?: boolean;
    policy: ConfinementPolicy;
    actor?: DriverActor;
    aliasRefs?: string[];
    pinBaseline?: boolean;
}

export interface AxSnapshotResult {
    text: string;
    epoch: number;
    nodeCount: number;
    truncated: boolean;
    targetWindow: WindowInfo;
    appId: string;
    aliases?: string[];
}

export interface AxSetValueOptions extends DriverCallOptions {
    confirm?: boolean;
}

export interface ClickRefOptions extends DriverCallOptions {
    restoreFront?: boolean;
}

export interface AxKeyOptions extends DriverCallOptions {
    app?: string;
    windowId?: number;
}

export interface AxTypeOptions extends DriverCallOptions {
    ref?: string;
    app?: string;
    windowId?: number;
}

export interface AxScrollDelta {
    deltaXLines: number;
    deltaYLines: number;
}

export interface WindowScreenshotOptions {
    appId: string;
    windowId?: number;
    maxLongEdgePx: number;
    policy: ConfinementPolicy;
    actor?: DriverActor;
}

export interface WindowScreenshotResult {
    png: Uint8Array;
    widthPx: number;
    heightPx: number;
    targetWindow: WindowInfo;
    appId: string;
    occludedFreeze?: boolean;
    browserPages?: BrowserPageReport[];
}

export type ResolvedAppStatus =
    | 'found'
    | 'not_found'
    | 'ambiguous'
    | 'blocked_by_user'
    | 'denied'
    | (string & {});

export interface ResolvedAppEntry {
    query: string;
    status: ResolvedAppStatus;
    bundleId: string;
    appName: string;
}

export interface RunningAppCandidate {
    bundleId: string;
    appName: string;
    pid?: number;
}

export interface ResolveAppsOptions {
    blockedAppIds?: string[];
    includeRunningCandidates?: boolean;
    consentedBundleIds?: string[];
}

export interface ResolveAppsResult {
    resolvedApps: ResolvedAppEntry[];
    runningCandidates: RunningAppCandidate[];
}

export interface BgPointerBatchFlushResult {
    flushed: boolean;
    [key: string]: unknown;
}

export interface BgPointerBatchFlushOptions {
    actor?: DriverActor;
    reason?: string;
    appId?: string;
    windowId?: number;
    policy?: ConfinementPolicy;
    signal?: AbortSignal;
}

/**
 * Optional Layer 3 background capability extending {@link ComputerSurfaceDriver}.
 */
export interface ComputerBackgroundDriver extends ComputerSurfaceDriver {
    bindApp(app: string, o?: BindAppOptions): Promise<BoundApp>;
    openFile(app: string, filePath: string, o: OpenFileOptions): Promise<OpenFileResult>;
    axMenu(app: string, menuPath: string[], o: AxMenuOptions): Promise<AxMenuResult>;
    notePreviewTarget(appId: string, o: NotePreviewTargetOptions): void;
    axSnapshot(o: AxSnapshotOptions): Promise<AxSnapshotResult>;
    axPress(ref: string, o: DriverCallOptions): Promise<ElementActionResult>;
    axSetValue(ref: string, text: string, o: AxSetValueOptions): Promise<ElementActionResult>;
    axSelect(ref: string, o: DriverCallOptions): Promise<ElementActionResult>;
    clickRef(ref: string, o: ClickRefOptions): Promise<ElementActionResult>;
    resolveApp(app: string): Promise<string | undefined>;
    resolveApps(apps: string[], o?: ResolveAppsOptions): Promise<ResolveAppsResult>;
    axKey(ref: string, keys: string, o: AxKeyOptions): Promise<ElementActionResult>;
    axType(text: string, o: AxTypeOptions): Promise<ElementActionResult>;
    axScroll(ref: string, delta: AxScrollDelta, o: DriverCallOptions): Promise<ElementActionResult>;
    windowScreenshot(o: WindowScreenshotOptions): Promise<WindowScreenshotResult>;
    flushBgPointerBatch(o?: BgPointerBatchFlushOptions): Promise<BgPointerBatchFlushResult>;
}

/** Whether `d` also implements all 16 required {@link ComputerBackgroundDriver} methods. */
export function supportsBackground(
    d: ComputerSurfaceDriver,
): d is ComputerBackgroundDriver {
    const b = d as Partial<ComputerBackgroundDriver>;
    return (
        typeof b.bindApp === 'function' &&
        typeof b.openFile === 'function' &&
        typeof b.axMenu === 'function' &&
        typeof b.notePreviewTarget === 'function' &&
        typeof b.axSnapshot === 'function' &&
        typeof b.axPress === 'function' &&
        typeof b.axSetValue === 'function' &&
        typeof b.axSelect === 'function' &&
        typeof b.clickRef === 'function' &&
        typeof b.resolveApp === 'function' &&
        typeof b.resolveApps === 'function' &&
        typeof b.axKey === 'function' &&
        typeof b.axType === 'function' &&
        typeof b.axScroll === 'function' &&
        typeof b.windowScreenshot === 'function' &&
        typeof b.flushBgPointerBatch === 'function'
    );
}
