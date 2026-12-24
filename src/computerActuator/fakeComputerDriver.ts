/**
 * @fileoverview Scriptable in-memory ComputerSurfaceDrivers for tests of the
 * computer action layer and of hosts that use it: a foreground-only surface
 * and one with the background capability. Framework-free (no jasmine or
 * vitest APIs), so any test runner can use them.
 */
import { formatAppIdLabel } from '../computer/appIdCodec';
import { FINDER_BUNDLE_ID, isFinderAppSpec } from './computerOps';
import {
    type AbortOptions,
    type AxKeyOptions,
    type AxMenuOptions,
    type AxMenuResult,
    type AxScrollDelta,
    type AxSetValueOptions,
    type AxSnapshotOptions,
    type AxSnapshotResult,
    type AxTypeOptions,
    type BgPointerBatchFlushResult,
    type BindAppOptions,
    type BoundApp,
    type CaptureOptions,
    type CaptureResult,
    type ClickRefOptions,
    type ComputerBackgroundDriver,
    ComputerDriverError,
    ComputerGatedError,
    type ComputerGatedInfo,
    type ComputerSurfaceDriver,
    type DisplayGeometry,
    type DriverActor,
    type DriverCallOptions,
    type DriverPermissions,
    type ElementActionResult,
    type ElementBounds,
    type ExecutorEvent,
    type FgRestoreOptions,
    type FgRestoreResult,
    type FocusAppOptions,
    type FocusAppResult,
    type FocusedAppInfo,
    type GateDirective,
    type MouseAction,
    type MouseActionOutcome,
    type MouseCallOptions,
    type NotePreviewTargetOptions,
    type OpenFileOptions,
    type OpenFileResult,
    type ResolveAppsOptions,
    type ResolveAppsResult,
    type ResolvedAppStatus,
    type RunningAppCandidate,
    type SurfaceDescription,
    type UserInputEvent,
    type WindowBoundsChangeEvent,
    type WindowInfo,
    type WindowScreenshotOptions,
    type WindowScreenshotResult,
} from './driver';

/** The main display the fake reports unless a test changes it. */
export const FAKE_DISPLAY: DisplayGeometry = {
    displayId: 3,
    widthPoints: 1512,
    heightPoints: 982,
    widthPixels: 3024,
    heightPixels: 1964,
    scaleFactor: 2,
};

/** The PNG signature the fake captures return. */
export const FAKE_PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/** The frontmost app the fake reports. */
export const FAKE_FOCUSED: FocusedAppInfo = {
    appName: 'TextEdit',
    appId: 'com.apple.TextEdit',
    pid: 42,
    windowTitle: 'Untitled',
};

const META_OPS = new Set<string>([
    'describe',
    'screenshot',
    'focused',
    'arm_takeover',
    'abort',
    'clear_abort',
    'resolve_apps',
]);

export interface RecordedCall {
    op: string;
    args: Record<string, unknown>;
}

export interface RecordedActor {
    op: string;
    actor?: DriverActor;
}

export interface RecordedGateCall {
    op: string;
    gate: GateDirective;
}

export interface ResolveAppsTableEntry {
    status: ResolvedAppStatus;
    bundleId?: string;
    appName?: string;
}

export interface RecordedPreviewTarget {
    appId: string;
    allowedAppIds: string[];
    actorId?: string;
}

/**
 * Records every call under the op names of the AGY Hub's helper protocol
 * (`click`, `double_click`, `right_click`, `move`, `drag`, `scroll`, `key`,
 * `type`, `focus_app`, `screenshot`, ...). A test can fail an op
 * (`failures`), override the capture (`nextCapture`), run code when an op
 * starts (`hooks`), or hold one op until the next abort (`gateOp`).
 */
export class FakeComputerDriver implements ComputerSurfaceDriver {
    readonly surfaceId = 'computer-fake';
    calls: RecordedCall[] = [];
    display: DisplayGeometry = { ...FAKE_DISPLAY };
    permissions: DriverPermissions = { accessibility: true, screenCapture: true };
    /** The confinement level `describe` reports. */
    confinement = 2;
    /** Ops that throw this error instead of succeeding. */
    failures: Record<string, Error | undefined> = {};
    hooks: Record<string, (() => void) | undefined> = {};
    /** If set, this op blocks until abort(), then fails with USER_TAKEOVER. */
    gateOp = '';
    /**
     * P0-1B: ops the fake's Layer 1 gate stops (by op name) when a call asks
     * for the gate; `force` gates any gated call with `forceGated`. An
     * expect_fingerprint call runs only if it matches `liveFingerprint[op]`
     * (default: the gated op's own fingerprint).
     */
    gated: Record<string, ComputerGatedInfo | undefined> = {};
    forceGated?: ComputerGatedInfo;
    /** P0-1B: the surface honors the gate (describe's sensitiveGate). */
    sensitiveGate = true;
    /** Background keys (describe's backgroundKeys, AX_KEY). */
    backgroundKeys = false;
    /** Background Unicode typing (describe's backgroundType, AX_TYPE). */
    backgroundType = false;
    /** The ladder: describe's unsupportedReasons and foregroundStep. */
    unsupportedReasons = false;
    foregroundStep = false;
    /** describe's windowCoordinates (window_id on pointer actions). */
    windowCoordinates = false;
    /** describe's backgroundWindowPointer (background window-scoped pointer ops). */
    backgroundWindowPointer = false;
    /** describe's backgroundPointerBatch (deferred background pointer batching). */
    backgroundPointerBatch = false;
    /** Foreground batch restores (describe's fgRestore, fgRestore()). */
    fgRestoreOn = false;
    /** Whether fgRestore honors `keepStage: true` when `fgRestoreOn` is true. */
    fgRestoreKeepStage = true;
    /** DRAG intermediate waypoints (describe's dragWaypoints). */
    dragWaypoints = false;
    /** Extended window pointer ops (describe's extendedWindowPointer). */
    extendedWindowPointer = false;
    /** Background file opening (describe's backgroundOpenFile, OPEN_FILE). */
    backgroundOpenFile = false;
    /** Read-only pre-consent batch app lookup (describe's appPrecheck). */
    appPrecheck = false;
    /** Table for `resolveApps`: lowercased trimmed query -> resolution entry. */
    resolveAppsTable: Record<string, ResolveAppsTableEntry | undefined> = {};
    /** Non-denied running `.regular` app candidates for `not_found` lookups. */
    runningAppCandidates: RunningAppCandidate[] = [];
    /** Background menu-bar invocation (describe's axMenu, MENU / app.menu). */
    axMenuCap = false;
    /** Number of non-blocking {@link prewarm} calls received. */
    prewarmCalls = 0;
    /** Whether {@link dispose} was called. */
    disposed = false;
    /** What fgRestore answers (the default: restored). */
    fgRestoreResult: FgRestoreResult = {
        app: 'com.apple.TextEdit',
        restoredFront: true,
        restoredBundleId: 'com.apple.Terminal',
        skipped: '',
    };
    describeError?: Error;
    nextCapture?: Partial<CaptureResult>;
    liveFingerprint: Record<string, string | undefined> = {};
    /** The gate mode of every gated call, in order (op, mode). */
    gateCalls: RecordedGateCall[] = [];
    armed = false;
    fenced = false;
    /** The actor every call carried, in call order (absent: none). */
    actors: RecordedActor[] = [];
    private readonly inputListeners = new Set<(ev: UserInputEvent) => void>();
    private readonly executorListeners = new Set<(ev: ExecutorEvent) => void>();
    private readonly capabilityListeners = new Set<() => void>();
    private readonly windowBoundsListeners = new Set<
        (ev: WindowBoundsChangeEvent) => void
    >();
    private releaseGate?: () => void;
    /** Optional live global mouse outcomes per op (e.g. click, drag, scroll). */
    mouseOutcomes: Record<string, MouseActionOutcome | undefined> = {};

    async describe(): Promise<SurfaceDescription> {
        this.record('describe', {});
        if (this.describeError) {
            const err = this.describeError;
            this.describeError = undefined;
            throw err;
        }
        return {
            mainDisplay: { ...this.display },
            permissions: { ...this.permissions },
            osVersion: 'macOS 15.8.1',
            executorVersion: '0.1.0',
            appConfinementVersion: this.confinement,
            sensitiveGate: this.sensitiveGate,
            ...(this.backgroundKeys ? { backgroundKeys: true } : {}),
            ...(this.backgroundType ? { backgroundType: true } : {}),
            ...(this.unsupportedReasons ? { unsupportedReasons: true } : {}),
            ...(this.foregroundStep ? { foregroundStep: true } : {}),
            ...(this.windowCoordinates ? { windowCoordinates: true } : {}),
            ...(this.backgroundWindowPointer ? { backgroundWindowPointer: true } : {}),
            ...(this.backgroundPointerBatch ? { backgroundPointerBatch: true } : {}),
            ...(this.fgRestoreOn ? { fgRestore: true } : {}),
            ...(this.fgRestoreOn && this.fgRestoreKeepStage
                ? { fgRestoreKeepStage: true }
                : {}),
            ...(this.dragWaypoints ? { dragWaypoints: true } : {}),
            ...(this.extendedWindowPointer ? { extendedWindowPointer: true } : {}),
            ...(this.backgroundOpenFile ? { backgroundOpenFile: true } : {}),
            ...(this.appPrecheck ? { appPrecheck: true } : {}),
            ...(this.axMenuCap ? { axMenu: true } : {}),
        };
    }

    prewarm(): void {
        if (!this.disposed) {
            this.prewarmCalls++;
        }
    }

    dispose(): void {
        this.disposed = true;
    }

    async capture(o: CaptureOptions): Promise<CaptureResult> {
        this.noteActor('screenshot', o);
        await this.run('screenshot', {
            maxLongEdgePx: o.maxLongEdgePx,
            policy: o.policy,
        });
        const shot: CaptureResult = {
            png: FAKE_PNG,
            widthPx: 1440,
            heightPx: 935,
            display: { ...this.display },
            focused: FAKE_FOCUSED,
            ...this.nextCapture,
        };
        this.nextCapture = undefined;
        return shot;
    }

    async mouse(
        action: MouseAction,
        o: MouseCallOptions,
    ): Promise<MouseActionOutcome | undefined> {
        let op: string = action.type;
        if (action.type === 'click') {
            if (action.button === 'right') {
                op = 'right_click';
            } else if (action.button === 'middle') {
                op = 'middle_click';
            } else if (action.clickCount === 3) {
                op = 'triple_click';
            } else if (action.clickCount === 2) {
                op = 'double_click';
            } else {
                op = 'click';
            }
        }
        this.noteActor(op, o);
        this.checkGate(op, o);
        await this.run(op, {
            ...action,
            policy: o.policy,
            ...(o.fgSession ? { fgSession: o.fgSession } : {}),
            ...(o.backgroundOnly ? { backgroundOnly: true } : {}),
            ...(o.forceForeground ? { forceForeground: true } : {}),
            ...(o.batchVerify ? { batchVerify: o.batchVerify } : {}),
        });
        return this.mouseOutcomes[op];
    }

    async key(keys: string, o: DriverCallOptions): Promise<void> {
        this.noteActor('key', o);
        this.checkGate('key', o);
        await this.run('key', {
            keys,
            policy: o.policy,
            ...(o.fgSession ? { fgSession: o.fgSession } : {}),
        });
    }

    async text(text: string, o: DriverCallOptions): Promise<void> {
        this.noteActor('type', o);
        this.checkGate('type', o);
        await this.run('type', {
            text,
            policy: o.policy,
            ...(o.fgSession ? { fgSession: o.fgSession } : {}),
        });
    }

    async focusApp(app: string, o?: FocusAppOptions): Promise<FocusAppResult> {
        this.noteActor('focus_app', o ?? {});
        await this.run('focus_app', {
            app,
            ...(o?.fgSession ? { fgSession: o.fgSession } : {}),
            ...(o?.noLaunch ? { noLaunch: true } : {}),
            ...(o?.windowId ? { windowId: o.windowId } : {}),
        });
        return { appId: app.includes('.') ? app : FAKE_FOCUSED.appId };
    }

    async fgRestore(
        session: string,
        o?: FgRestoreOptions,
    ): Promise<FgRestoreResult | undefined> {
        if (!this.fgRestoreOn || (o?.keepStage && !this.fgRestoreKeepStage)) {
            return undefined;
        }
        this.noteActor('fg_restore', o ?? {});
        this.record('fg_restore', {
            session,
            ...(o?.teardown ? { teardown: true } : {}),
            ...(o?.keepStage ? { keepStage: true } : {}),
        });
        return { ...this.fgRestoreResult };
    }

    async focused(): Promise<FocusedAppInfo> {
        this.record('focused', {});
        return { ...FAKE_FOCUSED, appName: 'Finder' };
    }

    multiAgent(): boolean {
        return false;
    }

    abort(o?: AbortOptions): void {
        this.record('abort', o?.actorId ? { actorId: o.actorId } : {});
        if (!o?.actorId) {
            this.fenced = true;
        }
        this.releaseGate?.();
    }

    async clearAbort(o?: AbortOptions): Promise<void> {
        this.record('clear_abort', o?.actorId ? { actorId: o.actorId } : {});
        if (!o?.actorId) {
            this.fenced = false;
        }
    }

    setTakeoverArmed(armed: boolean): void {
        this.record('arm_takeover', { armed });
        this.armed = armed;
    }

    onUserInput(listener: (ev: UserInputEvent) => void): () => void {
        this.inputListeners.add(listener);
        return () => {
            this.inputListeners.delete(listener);
        };
    }

    onExecutorEvent(listener: (ev: ExecutorEvent) => void): () => void {
        this.executorListeners.add(listener);
        return () => {
            this.executorListeners.delete(listener);
        };
    }

    onCapabilityChange(listener: () => void): () => void {
        this.capabilityListeners.add(listener);
        return () => {
            this.capabilityListeners.delete(listener);
        };
    }

    emitCapabilityChange(): void {
        for (const l of [...this.capabilityListeners]) {
            l();
        }
    }

    onWindowBoundsChange(
        listener: (ev: WindowBoundsChangeEvent) => void,
    ): () => void {
        this.windowBoundsListeners.add(listener);
        return () => {
            this.windowBoundsListeners.delete(listener);
        };
    }

    emitWindowBoundsChange(ev: WindowBoundsChangeEvent): void {
        for (const l of [...this.windowBoundsListeners]) {
            l(ev);
        }
    }

    /** Simulates real user input (the surface fences itself first). */
    fireUserInput(reason = 'hid_input'): void {
        this.fenced = true;
        for (const l of [...this.inputListeners]) {
            l({ reason, observedAtMs: 1 });
        }
    }

    /** Simulates the executor exiting (and, with `ready`, coming back). */
    fireExecutor(e: ExecutorEvent): void {
        for (const l of [...this.executorListeners]) {
            l(e);
        }
    }

    /** The input ops in call order (no describe/capture/fence/arming). */
    inputOps(): string[] {
        return this.calls.map((c) => c.op).filter((op) => !META_OPS.has(op));
    }

    /** The args of the first call of `op`. */
    argsOf(op: string): Record<string, unknown> {
        const c = this.calls.find((x) => x.op === op);
        if (!c) {
            throw new Error(`no ${op} call`);
        }
        return c.args;
    }

    /** P0-1B: the fake's gate (see `gated`); throws when it stops the op. */
    protected checkGate(op: string, o: { gate?: GateDirective }): void {
        const g = o.gate;
        if (!g) {
            return;
        }
        if (!this.sensitiveGate) {
            // Like the Mac driver with an older helper: refused, never run.
            throw new ComputerDriverError(
                'ACTION_FAILED',
                'ACTION_FAILED: the desktop helper is too old to check sensitive actions',
                { reason: 'GATE_UNSUPPORTED' },
            );
        }
        this.gateCalls.push({ op, gate: g });
        if ('expectFingerprint' in g) {
            const live =
                this.liveFingerprint[op] ??
                this.gated[op]?.fingerprint ??
                this.forceGated?.fingerprint;
            if (live !== g.expectFingerprint) {
                throw new ComputerDriverError(
                    'SCREEN_CHANGED',
                    'SCREEN_CHANGED: what the user approved changed on screen',
                );
            }
            return;
        }
        const l1 = this.gated[op];
        const l2 = g.force ? this.forceGated : undefined;
        const knownL2Cats = new Set([
            'delete',
            'send',
            'purchase',
            'share',
            'auth',
            'other',
        ]);
        const rawCat = (g.force?.category ?? '').trim().toLowerCase();
        const l2ExplicitOther = rawCat === '' || rawCat === 'other';
        const isFgStep = rawCat === 'foreground';
        const l2Cat = isFgStep
            ? 'foreground'
            : knownL2Cats.has(rawCat)
              ? rawCat
              : 'other';
        const resolvedL2: ComputerGatedInfo | undefined =
            l2 === undefined
                ? undefined
                : {
                      ...l2,
                      category: l2Cat,
                      tier: 'hard',
                      ruleId: isFgStep ? 'fg.step' : l2.ruleId,
                  };
        let hit: ComputerGatedInfo | undefined;
        if (l1 !== undefined) {
            if (g.hardOnly && !l1.secureField && l1.tier === 'standard') {
                hit =
                    resolvedL2 !== undefined &&
                    l2Cat !== l1.category &&
                    !l2ExplicitOther
                        ? { ...resolvedL2, fingerprint: l1.fingerprint }
                        : undefined;
            } else {
                hit = l1;
            }
        } else if (
            resolvedL2 !== undefined &&
            !(g.hardOnly && l2ExplicitOther)
        ) {
            hit = resolvedL2;
        }
        if (hit) {
            throw new ComputerGatedError({ ...hit });
        }
    }

    protected noteActor(op: string, o: { actor?: DriverActor } | undefined): void {
        this.actors.push(o?.actor ? { op, actor: { ...o.actor } } : { op });
    }

    protected record(op: string, args: Record<string, unknown>): void {
        this.calls.push({ op, args });
    }

    protected async run(op: string, args: Record<string, unknown>): Promise<void> {
        this.record(op, args);
        this.hooks[op]?.();
        if (op === this.gateOp) {
            await new Promise<void>((r) => {
                this.releaseGate = r;
            });
            throw new ComputerDriverError('USER_TAKEOVER', 'aborted');
        }
        const err = this.failures[op];
        if (err) {
            throw err;
        }
    }
}

/** The window the background fake binds, snapshots and captures. */
export const FAKE_WINDOW: WindowInfo = {
    windowId: 77,
    title: 'Untitled',
    x: 100,
    y: 80,
    widthPoints: 800,
    heightPoints: 600,
    scaleFactor: 2,
};

/** The app the background fake binds. */
export const FAKE_BOUND: BoundApp = {
    appId: 'com.apple.TextEdit',
    appName: 'TextEdit',
    pid: 42,
};

/**
 * A FakeComputerDriver with the background capability (confinement level 3).
 * Records `bind_app`, `ax_snapshot`, `ax_press`, `ax_set_value`, `ax_select`,
 * `ax_scroll` and `window_screenshot`; `failures` can fail any of them (e.g.
 * STALE_REF).
 */
export class FakeBackgroundComputerDriver
    extends FakeComputerDriver
    implements ComputerBackgroundDriver
{
    override confinement = 3;
    /** Whether it reports per-agent state (`multiAgent()`). */
    multi = true;
    /** notePreviewTarget calls, in order (not in `calls`: no surface op). */
    previewTargets: RecordedPreviewTarget[] = [];
    /** P0-3B: alias_refs each snapshot was asked for, and the answers. */
    aliasRefsSeen: string[][] = [];
    /** P0-3B: whether each ax_snapshot asked to pin the model baseline slot. */
    pinBaselineSeen: boolean[] = [];
    aliasMap: Record<string, string | undefined> = {};
    snapshotTruncated = false;
    /** The text the next snapshots return. */
    snapshotText = 's1:e1 AXWindow "Untitled"\n  s1:e2 AXTextArea value=""';
    /** The app element actions report as the element's owner. */
    elementAppId = FAKE_BOUND.appId;
    /** The window frame element actions report (undefined: unknown). */
    elementWindowBounds: ElementBounds | undefined = undefined;
    /** The frame element actions report (undefined: the surface doesn't know). */
    elementBounds: ElementBounds | undefined = {
        x: 120,
        y: 200,
        width: 80,
        height: 24,
    };
    window: WindowInfo = { ...FAKE_WINDOW };
    flushBgPointerBatch = async (): Promise<BgPointerBatchFlushResult> => ({
        flushed: false,
    });
    /** Default window details returned by {@link openFile}. */
    openFileWindow = {
        windowId: FAKE_BOUND.pid > 0 ? 101 : 0,
        windowTitle: 'Untitled',
    };
    /** Display names resolveApp knows (bundle ids resolve to themselves). */
    appNames: Record<string, string | undefined> = {
        textedit: FAKE_BOUND.appId,
        calculator: 'com.apple.calculator',
    };

    override multiAgent(): boolean {
        return this.multi;
    }

    async bindApp(app: string, o?: BindAppOptions): Promise<BoundApp> {
        this.noteActor('bind_app', o);
        await this.run('bind_app', {
            app,
            ...(o?.blockedAppIds?.length
                ? { blockedAppIds: [...o.blockedAppIds] }
                : {}),
        });
        return { ...FAKE_BOUND };
    }

    async openFile(
        app: string,
        filePath: string,
        o: OpenFileOptions,
    ): Promise<OpenFileResult> {
        this.noteActor('open_file', o);
        const resolved = isFinderAppSpec(app)
            ? FINDER_BUNDLE_ID
            : app.includes('.')
              ? app
              : (this.appNames[app.toLowerCase()] ?? FAKE_BOUND.appId);
        if (
            o.blockedAppIds?.some(
                (id) => id.toLowerCase() === resolved.toLowerCase(),
            )
        ) {
            throw new ComputerDriverError(
                'APP_BLOCKED_BY_USER',
                `APP_BLOCKED_BY_USER: ${resolved} is blocked by user policy`,
                { appId: resolved },
            );
        }
        if (
            !o.policy.allowedAppIds.some(
                (id) => id.toLowerCase() === resolved.toLowerCase(),
            )
        ) {
            throw new ComputerDriverError(
                'APP_NOT_ALLOWED',
                `APP_NOT_ALLOWED: ${resolved} is not allowed in this conversation`,
                { appId: resolved },
            );
        }
        await this.run('open_file', {
            app,
            filePath,
            policy: o.policy,
            ...(o.blockedAppIds?.length
                ? { blockedAppIds: [...o.blockedAppIds] }
                : {}),
        });
        const appName =
            resolved === FAKE_BOUND.appId
                ? FAKE_BOUND.appName
                : resolved.toLowerCase() === 'com.apple.finder'
                  ? 'Finder'
                  : formatAppIdLabel(app) || app;
        return {
            appId: resolved,
            appName,
            pid: FAKE_BOUND.pid,
            windowId: this.openFileWindow.windowId,
            windowTitle: this.openFileWindow.windowTitle,
        };
    }

    async axMenu(
        app: string,
        menuPath: string[],
        o: AxMenuOptions,
    ): Promise<AxMenuResult> {
        this.noteActor('ax_menu', o);
        const resolved = isFinderAppSpec(app)
            ? FINDER_BUNDLE_ID
            : app.includes('.')
              ? app
              : (this.appNames[app.toLowerCase()] ?? FAKE_BOUND.appId);
        if (
            o.blockedAppIds?.some(
                (id) => id.toLowerCase() === resolved.toLowerCase(),
            )
        ) {
            throw new ComputerDriverError(
                'APP_BLOCKED_BY_USER',
                `APP_BLOCKED_BY_USER: ${resolved} is blocked by user policy`,
                { appId: resolved },
            );
        }
        if (
            !o.policy.allowedAppIds.some(
                (id) => id.toLowerCase() === resolved.toLowerCase(),
            )
        ) {
            throw new ComputerDriverError(
                'APP_NOT_ALLOWED',
                `APP_NOT_ALLOWED: ${resolved} is not allowed in this conversation`,
                { appId: resolved },
            );
        }
        const path = menuPath.map((s) => s.trim());
        await this.run('ax_menu', {
            app,
            menuPath: path,
            policy: o.policy,
            ...(o.gate ? { gate: o.gate } : {}),
            ...(o.blockedAppIds?.length
                ? { blockedAppIds: [...o.blockedAppIds] }
                : {}),
        });
        this.checkGate('ax_menu', o);
        return {
            appId: resolved,
            selected: path[path.length - 1] ?? '',
            path,
        };
    }

    notePreviewTarget(appId: string, o: NotePreviewTargetOptions): void {
        this.previewTargets.push({
            appId,
            allowedAppIds: [...o.policy.allowedAppIds],
            ...(o.actor ? { actorId: o.actor.id } : {}),
        });
    }

    async axSnapshot(o: AxSnapshotOptions): Promise<AxSnapshotResult> {
        const args: Record<string, unknown> = {
            appId: o.appId,
            includeMenubar: o.includeMenubar === true,
            policy: o.policy,
        };
        if (o.windowId !== undefined) {
            args.windowId = o.windowId;
        }
        if (o.aliasRefs) {
            this.aliasRefsSeen.push([...o.aliasRefs]);
        }
        this.pinBaselineSeen.push(o.pinBaseline === true);
        this.noteActor('ax_snapshot', o);
        await this.run('ax_snapshot', args);
        return {
            text: this.snapshotText,
            epoch: 1,
            nodeCount: this.snapshotText.split('\n').length,
            truncated: this.snapshotTruncated,
            targetWindow: { ...this.window },
            appId: this.resolve(o.appId),
            ...(o.aliasRefs?.length
                ? { aliases: o.aliasRefs.map((r) => this.aliasMap[r] ?? '') }
                : {}),
        };
    }

    async axPress(ref: string, o: DriverCallOptions): Promise<ElementActionResult> {
        this.noteActor('ax_press', o);
        this.checkGate('ax_press', o);
        await this.run('ax_press', { ref, policy: o.policy });
        return this.target();
    }

    async resolveApp(app: string): Promise<string | undefined> {
        this.record('resolve_app', { app });
        if (isFinderAppSpec(app)) {
            return FINDER_BUNDLE_ID;
        }
        return app.includes('.') ? app : this.appNames[app.toLowerCase()];
    }

    async resolveApps(
        apps: string[],
        o?: ResolveAppsOptions,
    ): Promise<ResolveAppsResult> {
        this.record('resolve_apps', {
            apps: [...apps],
            ...(o?.blockedAppIds ? { blockedAppIds: [...o.blockedAppIds] } : {}),
        });
        const blocked = new Set(
            (o?.blockedAppIds ?? []).map((b) => b.toLowerCase()),
        );
        let sawNotFound = false;
        const resolvedApps = apps.map((query) => {
            const hit = this.resolveAppsTable[query.trim().toLowerCase()];
            if (!hit) {
                sawNotFound = true;
                return {
                    query,
                    status: 'not_found' as ResolvedAppStatus,
                    bundleId: '',
                    appName: '',
                };
            }
            const bundleId = hit.bundleId ?? '';
            const status: ResolvedAppStatus =
                hit.status === 'found' &&
                bundleId &&
                blocked.has(bundleId.toLowerCase())
                    ? 'blocked_by_user'
                    : hit.status;
            if (status === 'not_found') {
                sawNotFound = true;
            }
            return {
                query,
                status,
                bundleId: status === 'not_found' ? '' : bundleId,
                appName: status === 'not_found' ? '' : (hit.appName ?? ''),
            };
        });
        const allowCands = o?.includeRunningCandidates === true;
        const consented =
            o?.consentedBundleIds !== undefined
                ? new Set(o.consentedBundleIds.map((b) => b.toLowerCase()))
                : undefined;
        const runningCandidates =
            sawNotFound && allowCands
                ? this.runningAppCandidates
                      .filter(
                          (c) =>
                              !blocked.has(c.bundleId.toLowerCase()) &&
                              (consented === undefined ||
                                  consented.has(c.bundleId.toLowerCase())),
                      )
                      .slice(0, 5)
                : [];
        return { resolvedApps, runningCandidates };
    }

    async clickRef(ref: string, o: ClickRefOptions): Promise<ElementActionResult> {
        this.noteActor('click_ref', o);
        this.checkGate('click_ref', o);
        await this.run('click_ref', {
            ref,
            policy: o.policy,
            ...(o.restoreFront ? { restoreFront: true } : {}),
            ...(o.fgSession ? { fgSession: o.fgSession } : {}),
        });
        const t = this.target();
        return o.restoreFront
            ? {
                  ...t,
                  foregroundStep: {
                      app: t.appId,
                      restoredFront: true,
                      restoredBundleId: 'com.apple.Terminal',
                      skipped: '',
                  },
              }
            : t;
    }

    async axSetValue(
        ref: string,
        text: string,
        o: AxSetValueOptions,
    ): Promise<ElementActionResult> {
        this.noteActor('ax_set_value', o);
        this.checkGate('ax_set_value', o);
        await this.run('ax_set_value', {
            ref,
            text,
            confirm: o.confirm === true,
            policy: o.policy,
        });
        return this.target();
    }

    async axSelect(ref: string, o: DriverCallOptions): Promise<ElementActionResult> {
        this.noteActor('ax_select', o);
        this.checkGate('ax_select', o);
        await this.run('ax_select', { ref, policy: o.policy });
        return this.target();
    }

    async axKey(
        ref: string,
        keys: string,
        o: AxKeyOptions,
    ): Promise<ElementActionResult> {
        this.noteActor('ax_key', o);
        this.checkGate('ax_key', o);
        const args: Record<string, unknown> = { ref, keys, policy: o.policy };
        if (o.app !== undefined) {
            args['app'] = o.app;
        }
        if (o.windowId !== undefined) {
            args['windowId'] = o.windowId;
        }
        await this.run('ax_key', args);
        return this.target();
    }

    async axType(text: string, o: AxTypeOptions): Promise<ElementActionResult> {
        this.noteActor('ax_type', o);
        this.checkGate('ax_type', o);
        await this.run('ax_type', {
            text,
            ...(o.ref ? { ref: o.ref } : {}),
            ...(o.app ? { app: o.app } : {}),
            ...(o.windowId ? { windowId: o.windowId } : {}),
            policy: o.policy,
        });
        return o.ref ? this.target() : { appId: this.resolve(o.app ?? '') };
    }

    async axScroll(
        ref: string,
        delta: AxScrollDelta,
        o: DriverCallOptions,
    ): Promise<ElementActionResult> {
        this.noteActor('ax_scroll', o);
        await this.run('ax_scroll', { ref, ...delta, policy: o.policy });
        return this.target();
    }

    async windowScreenshot(
        o: WindowScreenshotOptions,
    ): Promise<WindowScreenshotResult> {
        const args: Record<string, unknown> = {
            appId: o.appId,
            maxLongEdgePx: o.maxLongEdgePx,
            policy: o.policy,
        };
        if (o.windowId !== undefined) {
            args.windowId = o.windowId;
        }
        this.noteActor('window_screenshot', o);
        await this.run('window_screenshot', args);
        return {
            png: FAKE_PNG,
            widthPx: 1600,
            heightPx: 1200,
            targetWindow: { ...this.window },
            appId: this.resolve(o.appId),
        };
    }

    /** What element actions resolve with. */
    private target(): ElementActionResult {
        const t: ElementActionResult = { appId: this.elementAppId };
        if (this.elementBounds) {
            t.bounds = { ...this.elementBounds };
        }
        if (this.elementWindowBounds) {
            t.windowBounds = { ...this.elementWindowBounds };
        }
        return t;
    }

    /** A bundle id as is; a display name as the bound app's id. */
    private resolve(app: string): string {
        return app.includes('.') ? app : FAKE_BOUND.appId;
    }
}
