import {
    ComputerDriverError,
    ComputerGatedError,
    HANDLER_CONFINEMENT_VERSION,
    hasSkyLightFallbackCodeHead,
    isCleanSkyLightFallbackCode,
    isSkyLightFallbackBlockedToken,
    type ComputerDriverErrorOptions,
    type ComputerGatedInfo,
    type DriverErrorCode,
    type DriverUnsupported,
    type ForegroundStepOutcome,
    type SelfHubBounceKind,
} from '../computerActuator/driver';
import {
    canonicalNonFgPolicyCode,
    hasNonFgPolicyToken,
    isFgPostRaiseCoverCode,
    isWaitForUserPolicyToken,
    unsupportedCodeBase,
} from '../computerActuator/driver/errors';
import {
    MAX_APP_ICON_PNG_BASE64_LENGTH,
    SIGNER_SHA256_RE,
    isStrictPaddedBase64,
    isValidAppIconBundleId,
} from './appIconFormat';
import {
    appIdKey,
    hasExecutableSuffix,
    isExecutableAppId,
    normalizeAppId,
    sameAppId,
    stripExecutableSuffix,
} from './appIdCodec';
import type { HelperCallOptions, HelperProbeResult, HelperReply } from './desktopHelper';

/**
 * The AGY Hub's unified computer surface (Layer 3 of the computer actuator):
 * implements ComputerSurfaceDriver and ComputerBackgroundDriver on top of the
 * native `agy-desktop-helper` JSON-lines process (desktopHelper.ts supervises
 * it), parameterized by a frozen {@link DesktopHelperDriverProfile} with zero
 * runtime `process.platform` checks. Each primitive is one helper op; the
 * helper stays authoritative for the deny lists, the per-call allowed apps
 * (§9), system hotkey denies, the browser page policy (R3), and capture
 * redaction, and it enforces the policy each input op carries before posting
 * any event.
 *
 * Temporary per-OS helper gaps are listed in
 * {@link DesktopHelperDriverProfile.unimplementedOps} with a tracking bug and
 * owner, failing closed with `NOT_IMPLEMENTED` (no masking `reason`) instead
 * of optional methods or silent stubs.
 *
 * Kept free of Electron imports so it can be unit tested.
 */

export interface WireDisplayGeometry {
    display_id: number;
    width_points: number;
    height_points: number;
    width_pixels: number;
    height_pixels: number;
    scale_factor: number;
}

export interface DisplayGeometry {
    displayId: number;
    widthPoints: number;
    heightPoints: number;
    widthPixels: number;
    heightPixels: number;
    scaleFactor: number;
}

export interface WireFocusedApp {
    app_name?: string;
    bundle_id?: string;
    pid?: number;
    window_title?: string;
}

export interface FocusedApp {
    appName: string;
    appId: string;
    pid: number;
    windowTitle: string;
}

export interface HelperWindowReport {
    windowId: number;
    title: string;
    x: number;
    y: number;
    widthPoints: number;
    heightPoints: number;
    scaleFactor: number;
}

export interface HelperBrowserPageReport {
    appId: string;
    host: string;
    url: string;
    verdict: string;
    redacted: boolean;
}

export interface DriverActor {
    id: string;
    label?: string;
    colorIndex?: number;
}

export interface Point2D {
    x: number;
    y: number;
}

export interface BoundsRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface MouseOutcome {
    point?: Point2D;
    fromPoint?: Point2D;
    appId?: string;
    bounds?: BoundsRect;
    windowBounds?: BoundsRect;
    background?: true;
    bgAmbiguous?: true;
    occludedSourceFrozen?: true;
    repeatSuppressed?: true;
    bgLanded?: false;
    bgBatchDeferred?: true;
    cursorStreamed?: true;
}

export interface ConfinementPagePolicy {
    enforce: boolean;
    epoch: number;
    blockedDomains: readonly string[];
}

export interface ConfinementPolicy {
    allowedAppIds: readonly string[];
    pagePolicy?: ConfinementPagePolicy;
}

export interface GateForceArg {
    category: string;
}

export type GateDirective =
    | {
          expectFingerprint: string;
          approvedRuleId?: string;
          approvedCategory?: string;
          approvedSource?: 'layer1' | 'layer2';
          approvedTier?: 'hard' | 'standard';
          replayHardOnly?: boolean;
      }
    | {
          hardOnly?: boolean;
          force?: GateForceArg;
      };

export interface GatedOp extends ComputerGatedInfo {
    tier: 'standard' | 'hard';
    subrole: string;
    role: string;
    method: string;
    textToSend: string;
    recipient: string;
    secureField: boolean;
    foregroundDirect?: boolean;
}

export interface WindowTargetArg {
    id: number;
    appId: string;
    expectedWidth: number;
    expectedHeight: number;
}

export interface ClickMouseAction {
    type: 'click';
    x: number;
    y: number;
    button?: 'left' | 'right' | 'middle';
    clickCount?: number;
    holdMs?: number;
    modifiers?: readonly string[];
    window?: WindowTargetArg;
}

export interface MoveMouseAction {
    type: 'move';
    x: number;
    y: number;
    modifiers?: readonly string[];
    holdMs?: number;
    window?: WindowTargetArg;
}

export interface DragMouseAction {
    type: 'drag';
    x: number;
    y: number;
    toX: number;
    toY: number;
    fromRef?: string;
    toRef?: string;
    viaPoints?: readonly Point2D[];
    holdMs?: number;
    modifiers?: readonly string[];
    window?: WindowTargetArg;
}

export interface ScrollMouseAction {
    type: 'scroll';
    x?: number;
    y?: number;
    deltaXLines: number;
    deltaYLines: number;
    modifiers?: readonly string[];
    window?: WindowTargetArg;
}

export type DriverMouseAction =
    | ClickMouseAction
    | MoveMouseAction
    | DragMouseAction
    | ScrollMouseAction;

export interface HelperOpSpec {
    op: string;
    args: Record<string, unknown>;
}

export interface ForegroundStep extends ForegroundStepOutcome {
    pointerRestored?: boolean;
    pointerSkipped?: string;
}

export interface UnsupportedInfo {
    reason: string;
    fallback: string;
    code: string;
    ref: string;
    attemptedRoutes?: string[];
}

export interface CodeIdentity {
    bundleId: string;
    appName: string;
    running: boolean;
    verified: boolean;
    platform: boolean;
    teamId?: string;
    signingId?: string;
    reason?: string;
    pid?: number;
    launchMs?: number;
    iconPng?: string;
}

export type WindowsSignerAnchor =
    | 'microsoft_root'
    | 'microsoft_store'
    | 'authenticode';

export interface WindowsAppIconIdentity {
    bundleId: string;
    appName: string;
    running: boolean;
    verified: boolean;
    platform: boolean;
    signerAnchor?: WindowsSignerAnchor;
    signerSha256?: string;
    reason?: string;
    pid?: number;
    launchMs?: number;
    iconPng?: string;
}

export interface PreviewTarget {
    actorId: string;
    mode: 'window' | 'display';
    appId: string;
    policyArgs: Record<string, unknown>;
    atMs: number;
    windowId?: number;
    windowIdInherited?: true;
    pid?: number;
}

export interface PreviewTargetTrackerOptions {
    now?: () => number;
    normalizeAppId?: (id: string) => string;
    allowDisplay?: boolean;
}

export interface ForgetPreviewTargetsOptions {
    excludeActorIds?: ReadonlySet<string>;
}

export interface UnimplementedOpMeta {
    readonly bug: string;
    readonly owner: string;
}

export type DesktopHelperDriverProfile = {
    readonly unimplementedOps: ReadonlyMap<string, UnimplementedOpMeta>;
    readonly prewarmOnSubscribe: boolean;
    readonly normalizePreviewAppId: (id: string) => string;
    readonly isCanonicalAppId: (s: string) => boolean;
    readonly requireLiveProbeCaps: boolean;
    readonly forwardReplayMetadata: boolean;
    readonly fgWindowPointerMode: 'bg_first' | 'direct';
    readonly staticAppAliases?: ReadonlyMap<string, string>;
};

export interface HelperGrantsState {
    accessibility: boolean;
    screenRecording: boolean;
}

export interface TakeoverEventRaw {
    reason: string;
    observed_at_unix_ms: number;
}

export interface DesktopHelperLike {
    readonly running?: boolean;
    readonly started?: boolean;
    probe(opts?: { bgInput?: boolean }): Promise<HelperReply>;
    call(
        op: string,
        args?: Record<string, unknown>,
        timeoutMs?: number,
        opts?: HelperCallOptions,
    ): Promise<HelperReply>;
    stop(): void;
    onTakeover(cb: (ev: HelperReply) => void): void;
    onReady(cb: () => void): void;
    onExit?(cb: (reason: string) => void): void;
    onEvent?(name: string, cb: (msg: Record<string, unknown>) => void): void;
}

export interface DesktopHelperDriverOptions {
    idleProbe?: () => Promise<HelperProbeResult>;
    bgInput?: () => boolean;
    bgPermissive?: () => boolean;
    log?: (message: string) => void;
    onHelperGrants?: (grants: HelperGrantsState) => void;
    now?: () => number;
}

export interface UserInputEvent {
    reason: string;
    observedAtMs: number;
}

export type DriverExecutorEvent =
    | { state: 'ready' }
    | { state: 'exited'; reason: string };

export interface WindowBoundsEvent {
    appId: string;
    windowId: number;
    bounds: BoundsRect;
}

export interface DescribeOptions {
    live?: boolean;
}

export interface DriverSurfaceDescription {
    mainDisplay: DisplayGeometry;
    permissions: {
        accessibility: boolean;
        screenCapture: boolean;
    };
    osVersion: string;
    executorVersion: string;
    appConfinementVersion: number;
    sensitiveGate?: true;
    backgroundKeys?: true;
    backgroundType?: true;
    backgroundWindowPointer?: true;
    backgroundPointerBatch?: true;
    unsupportedReasons?: true;
    windowCoordinates?: true;
    foregroundStep?: true;
    fgRestore?: true;
    fgRestoreKeepStage?: true;
    dragWaypoints?: true;
    extendedWindowPointer?: true;
    backgroundOpenFile?: true;
    appPrecheck?: true;
    axMenu?: true;
}

export interface DriverCallOptions {
    policy: ConfinementPolicy;
    actor?: DriverActor;
    gate?: GateDirective;
    fgSession?: string;
}

export interface MouseCallOptions extends DriverCallOptions {
    batchVerify?: 'defer' | string;
    backgroundOnly?: boolean;
    forceForeground?: boolean;
}

export interface CaptureOptions {
    maxLongEdgePx: number;
    policy: ConfinementPolicy;
    actor?: DriverActor;
}

export interface CaptureResult {
    png: Uint8Array;
    widthPx: number;
    heightPx: number;
    display: DisplayGeometry | undefined;
    focused: FocusedApp | undefined;
    browserPages?: HelperBrowserPageReport[];
    windowOffDisplay: string | undefined;
}

export interface FocusAppOptions {
    actor?: DriverActor;
    fgSession?: string;
    noLaunch?: boolean;
    windowId?: number;
}

export interface FgRestoreOptions {
    actor?: DriverActor;
    timeoutMs?: number;
    teardown?: boolean;
    keepStage?: boolean;
}

export interface BindAppOptions {
    actor?: DriverActor;
    blockedAppIds?: readonly string[];
}

export interface OpenFileOptions {
    policy: ConfinementPolicy;
    actor?: DriverActor;
    blockedAppIds?: readonly string[];
}

export interface AxMenuOptions extends DriverCallOptions {
    blockedAppIds?: readonly string[];
}

export interface AxSnapshotOptions {
    appId: string;
    windowId?: number;
    includeMenubar?: boolean;
    interactiveOnly?: boolean;
    maxDepth?: number;
    maxNodes?: number;
    aliasRefs?: readonly string[];
    pinBaseline?: boolean;
    policy: ConfinementPolicy;
    actor?: DriverActor;
}

export interface AxSnapshotResult {
    text: string;
    epoch: number;
    nodeCount: number;
    truncated: boolean;
    targetWindow?: HelperWindowReport;
    appId?: string;
    aliases?: string[];
}

export interface FlushBgPointerBatchOptions {
    actor?: DriverActor;
    appId?: string;
    windowId?: number;
    discard?: boolean;
}

export interface FlushBgPointerBatchResult {
    flushed: boolean;
    bgAmbiguous: boolean;
    occludedSourceFrozen?: true;
    repeatSuppressed: boolean;
    bgLanded?: false;
}

export interface AxSetValueOptions extends DriverCallOptions {
    confirm?: boolean;
}

export interface ResolveAppsOptions {
    blockedAppIds?: readonly string[];
    includeRunningCandidates?: boolean;
    consentedBundleIds?: readonly string[];
}

export type ResolveAppStatus =
    | 'found'
    | 'not_found'
    | 'denied'
    | 'blocked_by_user'
    | 'hosted_by_denied';

export interface ResolvedAppRow {
    query: string;
    status: ResolveAppStatus;
    bundleId: string;
    appName: string;
}

export interface RunningCandidateRow {
    bundleId: string;
    appName: string;
}

export interface CodeIdentityOptions {
    softTimeout?: boolean;
    onlyIfRunning?: boolean;
    icon?: boolean;
}

export interface ClickRefOptions extends DriverCallOptions {
    backgroundOnly?: boolean;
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

export interface OccludedFreezeInfo {
    windowOccluded100Pct: boolean;
    occludedPct: number;
    contentFps?: number;
    occludedSourceFrozen: true;
    reason?: string;
}

export interface WindowScreenshotResult {
    png: Uint8Array;
    widthPx: number;
    heightPx: number;
    targetWindow: HelperWindowReport;
    browserPages?: HelperBrowserPageReport[];
    appId?: string;
    occludedFreeze?: OccludedFreezeInfo;
}

export interface ElementActionResult {
    appId: string;
    bounds?: BoundsRect;
    windowBounds?: BoundsRect;
    foregroundStep?: ForegroundStep;
    bgAmbiguous?: true;
    repeatSuppressed?: true;
}

export interface NotePreviewTargetOptions {
    policy: ConfinementPolicy;
    actor?: DriverActor;
    windowId?: number;
    pid?: number;
}

export type PassiveWindowScreenshotState =
    | 'unknown'
    | 'supported'
    | 'unsupported';

const INPUT_TIMEOUT_MS = 10000;
const FOCUS_APP_TIMEOUT_MS = 25000;
const CAPTURE_TIMEOUT_MS = 15000;
const FOCUSED_TIMEOUT_MS = 5000;
/** bind_app may launch the app (15 s) and wait for its first window (5 s). */
const BIND_APP_TIMEOUT_MS = 25000;
const AX_SNAPSHOT_TIMEOUT_MS = 10000;
const AX_ACTION_TIMEOUT_MS = 10000;
/** click_ref may focus the app first (like focus_app), then clicks. */
const CLICK_REF_TIMEOUT_MS = 25000;
/** fg_restore: 300 ms pointer + 150 ms pre-wait + 500 ms activation poll + 1.5 s Space settle + AX/main-thread margin. */
const FG_RESTORE_TIMEOUT_MS = 8000;
const RESOLVE_APP_TIMEOUT_MS = 5000;
/** code_identity checks a signature (main executable only): a few hundred ms. */
const CODE_IDENTITY_TIMEOUT_MS = 10000;
/** Passive display-icon lookups shed quickly if the helper stalls. */
const ICON_CODE_IDENTITY_TIMEOUT_MS = 2000;
const WINDOW_CAPTURE_TIMEOUT_MS = 15000;
/** Soft-timeout `clear_abort` budget when clearing a stale global fence. */
const CLEAR_STALE_ABORT_TIMEOUT_MS = 3000;
const MAX_RESOLVED_APP_ALIASES = 64;
const SUPPRESS_ALL_FINAL_CAPTURES = '*';

export function geometryOf(g: WireDisplayGeometry): DisplayGeometry {
    return {
        displayId: g.display_id,
        widthPoints: g.width_points,
        heightPoints: g.height_points,
        widthPixels: g.width_pixels,
        heightPixels: g.height_pixels,
        scaleFactor: g.scale_factor,
    };
}

export function focusedOf(f: WireFocusedApp | undefined | null): FocusedApp | undefined {
    if (!f) {
        return undefined;
    }
    return {
        appName: f.app_name ?? '',
        appId: f.bundle_id ?? '',
        pid: Number(f.pid ?? 0),
        windowTitle: f.window_title ?? '',
    };
}

/** A helper window report (global points). */
export function windowOf(raw: unknown): HelperWindowReport {
    const w = (raw ?? {}) as Record<string, unknown>;
    return {
        windowId: Number(w.window_id ?? 0),
        title: String(w.title ?? ''),
        x: Number(w.x ?? 0),
        y: Number(w.y ?? 0),
        widthPoints: Number(w.width_points ?? 0),
        heightPoints: Number(w.height_points ?? 0),
        scaleFactor: Number(w.scale_factor ?? 0),
    };
}

/** The helper's page reports; verdicts pass through lowercased. */
function browserPagesOf(raw: unknown): HelperBrowserPageReport[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    return raw.map((item) => {
        const p = (item ?? {}) as Record<string, unknown>;
        return {
            appId: String(p.bundle_id ?? ''),
            host: String(p.host ?? ''),
            url: String(p.url ?? ''),
            // Unknown verdicts reach Layer 2 as is, which maps them to UNSPECIFIED.
            verdict: String(p.verdict ?? '').toLowerCase(),
            redacted: p.redacted === true,
        };
    });
}

/**
 * The agent as the helper's JSON args: {actor: {id, label?, color_index?}},
 * or nothing when the call names no agent. The helper namespaces the agent's
 * refs and fences by it.
 */
export function actorArgs(o?: { actor?: DriverActor }): Record<string, unknown> {
    const a = o?.actor;
    if (!a || !a.id) {
        return {};
    }
    const actor: Record<string, unknown> = { id: a.id };
    if (a.label) {
        actor['label'] = a.label;
    }
    if (a.colorIndex !== undefined) {
        actor['color_index'] = a.colorIndex;
    }
    return { actor };
}

/** An abort scope as the actor argument (id only). */
function actorOf(o?: { actorId?: string }): { actor?: DriverActor } {
    return o?.actorId ? { actor: { id: o.actorId } } : {};
}

/** A valid global point {x, y}, else undefined. */
function pointOf(v: unknown): Point2D | undefined {
    if (!v || typeof v !== 'object') {
        return undefined;
    }
    const o = v as Record<string, unknown>;
    const x = o['x'];
    const y = o['y'];
    if (
        typeof x === 'number' &&
        typeof y === 'number' &&
        Number.isFinite(x) &&
        Number.isFinite(y)
    ) {
        return { x, y };
    }
    return undefined;
}

/** Extracts live global pointer / target metadata from a helper mouse reply. */
export function mouseOutcomeOf(
    r: Record<string, unknown>,
    background: boolean,
): MouseOutcome | undefined {
    const point = pointOf(r['clicked']) ?? pointOf(r['point']) ?? pointOf(r);
    const fromPoint = pointOf(r['from']);
    const appId =
        typeof r['bundle_id'] === 'string' && r['bundle_id']
            ? r['bundle_id']
            : undefined;
    const bounds = boundsOf(r['bounds']);
    const windowBounds = boundsOf(r['window_bounds']);
    const bgLanded = r['bg_landed'] === true;
    const occludedSourceFrozen =
        background && !bgLanded && r['occluded_source_frozen'] === true;
    const bgAmbiguous = r['bg_ambiguous'] === true || occludedSourceFrozen;
    const repeatSuppressed = r['repeat_suppressed'] === true;
    const bgUnlanded = r['bg_landed'] === false && !bgAmbiguous;
    const bgBatchDeferred = r['bg_batch_deferred'] === true;
    const cursorStreamed = r['cursor_streamed'] === true;
    if (
        !point &&
        !fromPoint &&
        !appId &&
        !bounds &&
        !windowBounds &&
        !background &&
        !bgAmbiguous &&
        !occludedSourceFrozen &&
        !repeatSuppressed &&
        !bgUnlanded &&
        !bgBatchDeferred &&
        !cursorStreamed
    ) {
        return undefined;
    }
    return {
        ...(point ? { point } : {}),
        ...(fromPoint ? { fromPoint } : {}),
        ...(appId ? { appId } : {}),
        ...(bounds ? { bounds } : {}),
        ...(windowBounds ? { windowBounds } : {}),
        ...(background ? { background: true } : {}),
        ...(bgAmbiguous ? { bgAmbiguous: true } : {}),
        ...(occludedSourceFrozen ? { occludedSourceFrozen: true } : {}),
        ...(repeatSuppressed ? { repeatSuppressed: true } : {}),
        ...(bgUnlanded ? { bgLanded: false } : {}),
        ...(bgBatchDeferred ? { bgBatchDeferred: true } : {}),
        ...(cursorStreamed ? { cursorStreamed: true } : {}),
    };
}

/** A helper `bounds` reply (global points), if well formed. */
export function boundsOf(raw: unknown): BoundsRect | undefined {
    const b = raw as Record<string, unknown> | null | undefined;
    if (!b || typeof b !== 'object') {
        return undefined;
    }
    const v = [b.x, b.y, b.width, b.height].map(Number);
    if (!v.every(Number.isFinite) || v[2] < 0 || v[3] < 0) {
        return undefined;
    }
    return { x: v[0], y: v[1], width: v[2], height: v[3] };
}

/** The policy as the helper's JSON args (always sends allowed_bundle_ids). */
export function policyArgs(policy: ConfinementPolicy): Record<string, unknown> {
    const args: Record<string, unknown> = {
        allowed_bundle_ids: [...policy.allowedAppIds],
    };
    if (policy.pagePolicy) {
        args['url_policy'] = {
            enforce: policy.pagePolicy.enforce,
            epoch: policy.pagePolicy.epoch,
            policy_blocked_domains: [...policy.pagePolicy.blockedDomains],
        };
    }
    return args;
}

/** The P0-1B gate arguments of a call (SensitiveGate.swift). */
export function gateArgs(
    o?: { gate?: GateDirective },
    forwardReplayMetadata = true,
): Record<string, unknown> {
    const g = o?.gate;
    if (!g) {
        return {};
    }
    if ('expectFingerprint' in g) {
        const args: Record<string, unknown> = {
            expect_fingerprint: g.expectFingerprint,
        };
        if (forwardReplayMetadata) {
            if (typeof g.approvedRuleId === 'string') {
                args['approved_rule_id'] = g.approvedRuleId;
            }
            if (
                typeof g.approvedCategory === 'string' &&
                g.approvedCategory.length > 0
            ) {
                args['approved_category'] = g.approvedCategory;
            }
            if (g.approvedSource === 'layer1' || g.approvedSource === 'layer2') {
                args['approved_source'] = g.approvedSource;
            }
            if (g.approvedTier === 'hard' || g.approvedTier === 'standard') {
                args['approved_tier'] = g.approvedTier;
            }
            if (g.replayHardOnly === true) {
                args['gate_mode'] = 'hard_only';
            }
        }
        return args;
    }
    const args: Record<string, unknown> = { gate: true };
    if (g.hardOnly === true) {
        args['gate_mode'] = 'hard_only';
    }
    if (g.force) {
        args['gate_force'] = true;
        args['approval_category'] = g.force.category;
    }
    return args;
}

/** Extra time a gated call may take (AX sheet/dialog inspection). */
export const GATE_EXTRA_TIMEOUT_MS = 6000;

function capStr(v: unknown, max: number): string {
    if (typeof v !== 'string') {
        return '';
    }
    const chars = Array.from(
        v
            .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
            .replace(/\s+/g, ' ')
            .trim(),
    );
    return chars.length > max
        ? chars.slice(0, max - 1).join('') + '…'
        : chars.join('');
}

/**
 * Pure: a helper `gated` reply as a GatedOp, or undefined if malformed (a
 * malformed one is treated as a failure, never as "ran").
 */
export function gatedOf(raw: unknown): GatedOp | undefined {
    if (!raw || typeof raw !== 'object') {
        return undefined;
    }
    const g = raw as Record<string, unknown>;
    const r = g['receipt'] as Record<string, unknown> | null | undefined;
    const fp = g['fingerprint'];
    if (
        !r ||
        typeof r !== 'object' ||
        typeof fp !== 'string' ||
        !/^[0-9a-f]{64}$/.test(fp)
    ) {
        return undefined;
    }
    const secureField = r['secure_field'] === true;
    const tier: 'standard' | 'hard' =
        !secureField && r['tier'] === 'standard' ? 'standard' : 'hard';
    const pid =
        typeof r['pid'] === 'number' && Number.isInteger(r['pid']) && r['pid'] > 0
            ? r['pid']
            : undefined;
    const ownerWindowId =
        typeof r['owner_window_id'] === 'number' &&
        Number.isInteger(r['owner_window_id']) &&
        r['owner_window_id'] > 0
            ? r['owner_window_id']
            : undefined;
    const rawWindowSubrole = capStr(r['window_subrole'], 40).trim();
    const windowSubrole =
        rawWindowSubrole.length > 0 ? rawWindowSubrole : undefined;
    const rawOrigin =
        typeof r['web_origin'] === 'string' ? r['web_origin'].trim() : '';
    const originTooLong = rawOrigin.length > 2048;
    const webOrigin =
        rawOrigin.length > 0 && !originTooLong
            ? rawOrigin.slice(0, 7).toLowerCase() === 'file://'
                ? `file://${rawOrigin.slice(7)}`
                : rawOrigin.toLowerCase()
            : undefined;
    const rawDialogHash =
        typeof r['dialog_context_hash'] === 'string'
            ? r['dialog_context_hash'].trim().toLowerCase()
            : '';
    const dialogContextHash = /^[0-9a-f]{64}$/.test(rawDialogHash)
        ? rawDialogHash
        : undefined;
    const hostUnreadable = r['host_unreadable'] === true || originTooLong;
    const op: GatedOp = {
        ruleId: capStr(r['rule_id'], 64),
        category: capStr(r['category'], 16),
        tier,
        bundleId: capStr(r['bundle_id'], 255),
        ...(pid ? { pid } : {}),
        appName: capStr(r['app_name'], 120),
        windowId:
            typeof r['window_id'] === 'number' &&
            Number.isInteger(r['window_id']) &&
            r['window_id'] > 0
                ? r['window_id']
                : 0,
        ...(ownerWindowId ? { ownerWindowId } : {}),
        ...(windowSubrole ? { windowSubrole } : {}),
        ...(r['always_confirm_bundle'] === true
            ? { alwaysConfirmBundle: true }
            : {}),
        ...(hostUnreadable ? { hostUnreadable: true } : {}),
        ...(webOrigin ? { webOrigin } : {}),
        ...(dialogContextHash ? { dialogContextHash } : {}),
        windowTitle: capStr(r['window_title'], 120),
        role: capStr(r['role'], 40),
        subrole: capStr(r['subrole'], 40),
        identifier: capStr(r['identifier'], 120),
        label: capStr(r['label'], 120),
        method: capStr(r['method'], 64),
        textToSend: capStr(r['text_to_send'], 500),
        recipient: capStr(r['recipient'], 120),
        host: capStr(r['host'], 120),
        secureField,
        fingerprint: fp,
    };
    return op;
}

/** The helper op and args of a pointer action. */
export function mouseOp(a: DriverMouseAction): HelperOpSpec {
    const r = mouseOpOf(a);
    const w = a.window;
    if (w) {
        // Window-scoped coordinates: the helper re-reads the window, checks it
        // and maps the points onto its live frame (WindowClick.swift).
        r.args['window_id'] = w.id;
        r.args['app'] = w.appId;
        r.args['expected_width'] = w.expectedWidth;
        r.args['expected_height'] = w.expectedHeight;
    }
    return r;
}

function mouseOpOf(a: DriverMouseAction): HelperOpSpec {
    switch (a.type) {
        case 'click': {
            let op = 'click';
            if (a.button === 'right') {
                op = 'right_click';
            } else if (a.button === 'middle') {
                op = 'middle_click';
            } else if (a.clickCount === 3) {
                op = 'triple_click';
            } else if (a.clickCount === 2) {
                op = 'double_click';
            }
            return {
                op,
                args: {
                    x: a.x,
                    y: a.y,
                    ...(a.holdMs !== undefined &&
                    Number.isFinite(a.holdMs) &&
                    a.holdMs > 0
                        ? { hold_ms: a.holdMs }
                        : {}),
                    modifiers: [...(a.modifiers ?? [])],
                },
            };
        }
        case 'move':
            return {
                op: 'move',
                args: {
                    x: a.x,
                    y: a.y,
                    ...(a.modifiers?.length ? { modifiers: [...a.modifiers] } : {}),
                    ...(a.holdMs !== undefined &&
                    Number.isFinite(a.holdMs) &&
                    a.holdMs > 0
                        ? { hold_ms: a.holdMs }
                        : {}),
                },
            };
        case 'drag':
            return {
                op: 'drag',
                args: {
                    x: a.x,
                    y: a.y,
                    to_x: a.toX,
                    to_y: a.toY,
                    ...(a.window && a.fromRef ? { from_ref: a.fromRef } : {}),
                    ...(a.window && a.toRef ? { to_ref: a.toRef } : {}),
                    ...(a.viaPoints?.length
                        ? { via: a.viaPoints.map((pt) => [pt.x, pt.y]) }
                        : {}),
                    ...(a.holdMs !== undefined &&
                    Number.isFinite(a.holdMs) &&
                    a.holdMs > 0
                        ? { hold_ms: a.holdMs }
                        : {}),
                    modifiers: [...(a.modifiers ?? [])],
                },
            };
        case 'scroll':
            return {
                op: 'scroll',
                args: {
                    ...(a.x !== undefined && a.y !== undefined
                        ? { x: a.x, y: a.y }
                        : {}),
                    dx: a.deltaXLines,
                    dy: a.deltaYLines,
                    modifiers: [...(a.modifiers ?? [])],
                },
            };
    }
}

/**
 * Typing timeout: ~60 ms per character, plus Return/Tab cost a key tap, a
 * 200 ms settle and two focus checks in the helper.
 */
export function typeTimeoutMs(text: string): number {
    return (
        INPUT_TIMEOUT_MS +
        60 * [...text].length +
        300 * (text.match(/[\n\r\t]/g)?.length ?? 0)
    );
}

/**
 * Background typing timeout: 10 s base + 40 ms per Unicode scalar rune so max
 * 1500-rune payloads finish comfortably before timeout.
 */
export function axTypeTimeoutMs(text: string): number {
    return AX_ACTION_TIMEOUT_MS + 40 * [...text].length;
}

const UNSUPPORTED_REASONS: ReadonlySet<string> = new Set([
    'NO_AX_ACTION',
    'SHOW_MENU_ONLY',
    'SELECTION_IGNORED',
    'CONFIRM_UNSUPPORTED',
    'BRIDGE_UNAVAILABLE',
    'OS_UNTESTED',
    'BRIDGE_DEGRADED',
    'NON_STANDARD_WINDOW',
    'WINDOW_UNIDENTIFIED',
    'TARGET_COVERED',
    'APP_FRONTMOST',
    'USER_IDLE',
    'NOT_FOCUSED',
    'SECURE_FIELD',
    'ELEMENT_OFF_VIEWPORT',
]);

const UNSUPPORTED_FALLBACKS: ReadonlySet<string> = new Set([
    'NONE',
    'RESNAPSHOT',
    'ALTERNATIVE',
    'FOREGROUND_STEP',
    'ASK_USER',
    'WAIT_FOR_USER',
]);

/** Any window-scoped click, move (hover), drag, or scroll eligible for background-first M4. */
export function windowPointerInBackground(a: DriverMouseAction): boolean {
    return (
        (a.type === 'click' ||
            a.type === 'move' ||
            a.type === 'drag' ||
            a.type === 'scroll') &&
        !!a.window
    );
}

/**
 * Explicit positive allowlist of safe pre-post `unsupported.reason` codes where
 * `window_bg_pointer` may fall back to the foreground route. Never falls back
 * on policy, security, gate, user-idle, abort, invalid-window, or helper
 * timeout (`ACTION_FAILED` without an allowlisted reason) errors.
 */
const BG_POINTER_FALLBACK_REASONS: ReadonlySet<string> = new Set([
    'NO_AX_ACTION',
    'OS_UNTESTED',
    'BRIDGE_UNAVAILABLE',
    'BRIDGE_DEGRADED',
    'NON_STANDARD_WINDOW',
    'WINDOW_UNIDENTIFIED',
    'APP_FRONTMOST',
    'TARGET_COVERED',
    'SHOW_MENU_ONLY',
]);

function isGateUnsupportedError(de: ComputerDriverError): boolean {
    const code = unsupportedCodeBase(de.unsupported?.code);
    return de.reason === 'GATE_UNSUPPORTED' || code === 'gate_unsupported';
}

function isPureAppFrontmostAskUser(u: DriverUnsupported | undefined): boolean {
    if (!u || u.reason !== 'APP_FRONTMOST' || u.fallback !== 'ASK_USER') {
        return false;
    }
    const base = unsupportedCodeBase(u.code);
    return (
        (base === '' || base === 'app_frontmost') &&
        !hasNonFgPolicyToken(u.code, { allowAppFrontmost: true })
    );
}

function isHoverOccludedError(de: ComputerDriverError): boolean {
    if (
        de instanceof ComputerGatedError ||
        de.code !== 'ACTION_FAILED' ||
        isGateUnsupportedError(de) ||
        isFgPostRaiseCoverCode(de.unsupported?.code) ||
        hasNonFgPolicyToken(de.reason) ||
        hasNonFgPolicyToken(de.unsupported?.reason) ||
        hasNonFgPolicyToken(de.unsupported?.code)
    ) {
        return false;
    }
    const code = unsupportedCodeBase(de.unsupported?.code);
    return code === 'hover_occluded' || de.reason === 'HOVER_OCCLUDED';
}

function isGateBgUnresolvableError(de: ComputerDriverError): boolean {
    if (
        de instanceof ComputerGatedError ||
        de.code !== 'ACTION_FAILED' ||
        isGateUnsupportedError(de) ||
        isFgPostRaiseCoverCode(de.unsupported?.code) ||
        hasNonFgPolicyToken(de.reason) ||
        hasNonFgPolicyToken(de.unsupported?.reason) ||
        hasNonFgPolicyToken(de.unsupported?.code)
    ) {
        return false;
    }
    const code = unsupportedCodeBase(de.unsupported?.code);
    return (
        de.reason === 'GATE_BG_UNRESOLVABLE' || code === 'gate_bg_unresolvable'
    );
}

function isRetryOnlyEscalationCode(code: string | undefined): boolean {
    if (hasSkyLightFallbackCodeHead(code)) {
        return !isCleanSkyLightFallbackCode(code);
    }
    if (isFgPostRaiseCoverCode(code) || hasNonFgPolicyToken(code)) {
        return false;
    }
    const base = unsupportedCodeBase(code);
    return (
        base === 'not_focused' ||
        base === 'check_budget' ||
        base.startsWith('covered_')
    );
}

function isBgSkyLightFallbackFailedError(de: ComputerDriverError): boolean {
    const u = de.unsupported;
    if (!u || !isCleanSkyLightFallbackCode(u.code)) {
        return false;
    }
    if (
        u.reason === 'SECURE_FIELD' ||
        u.reason === 'USER_IDLE' ||
        u.reason === 'APP_FRONTMOST' ||
        u.reason === 'CONFIRM_UNSUPPORTED' ||
        isSkyLightFallbackBlockedToken(u.reason) ||
        isSkyLightFallbackBlockedToken(de.reason) ||
        isSkyLightFallbackBlockedToken(de.code)
    ) {
        return false;
    }
    return de.code === 'ACTION_FAILED' || de.code === 'TARGET_CHANGED';
}

const PRESERVED_NON_FG_FALLBACKS: ReadonlySet<string> = new Set([
    'ASK_USER',
    'WAIT_FOR_USER',
    'ALTERNATIVE',
    'NONE',
]);

export function rethrowBgFallbackError(err: unknown): never {
    if (err instanceof ComputerGatedError) {
        throw err;
    }
    if (
        err instanceof ComputerDriverError &&
        isBgSkyLightFallbackFailedError(err)
    ) {
        const u = err.unsupported!;
        const fallback =
            u.fallback && PRESERVED_NON_FG_FALLBACKS.has(u.fallback)
                ? u.fallback
                : 'FOREGROUND_STEP';
        throw new ComputerDriverError(err.code, err.message, {
            appId: err.appId,
            reason: err.reason ?? 'ACTION_NOT_SUPPORTED',
            unsupported: {
                reason: u.reason,
                fallback,
                code: u.code,
                ref: u.ref,
                ...(u.attemptedRoutes
                    ? { attemptedRoutes: [...u.attemptedRoutes] }
                    : {}),
            },
        });
    }
    if (
        err instanceof ComputerDriverError &&
        isGateBgUnresolvableError(err)
    ) {
        const u = err.unsupported;
        const reason =
            u?.reason && UNSUPPORTED_REASONS.has(u.reason)
                ? u.reason
                : 'NON_STANDARD_WINDOW';
        throw new ComputerDriverError('ACTION_FAILED', err.message, {
            appId: err.appId,
            reason: 'GATE_BG_UNRESOLVABLE',
            unsupported: {
                reason,
                fallback:
                    u?.fallback === 'ASK_USER' ||
                    u?.fallback === 'WAIT_FOR_USER' ||
                    u?.fallback === 'ALTERNATIVE'
                        ? u.fallback
                        : 'FOREGROUND_STEP',
                code:
                    u?.code &&
                    unsupportedCodeBase(u.code) === 'gate_bg_unresolvable'
                        ? u.code.trim()
                        : 'gate_bg_unresolvable',
                ref: u?.ref ?? '',
            },
        });
    }
    if (err instanceof ComputerDriverError && isHoverOccludedError(err)) {
        const u = err.unsupported;
        const reason =
            u?.reason && UNSUPPORTED_REASONS.has(u.reason)
                ? u.reason
                : 'TARGET_COVERED';
        throw new ComputerDriverError('ACTION_FAILED', err.message, {
            appId: err.appId,
            reason: 'HOVER_OCCLUDED',
            unsupported: {
                reason,
                fallback:
                    u?.fallback === 'ASK_USER' || u?.fallback === 'WAIT_FOR_USER'
                        ? u.fallback
                        : 'FOREGROUND_STEP',
                code: u?.code?.trim() || 'hover_occluded',
                ref: u?.ref ?? '',
                ...(u?.attemptedRoutes
                    ? { attemptedRoutes: [...u.attemptedRoutes] }
                    : {}),
            },
        });
    }
    if (windowBgPointerFallsBack(err)) {
        const de = err as ComputerDriverError;
        const u = de.unsupported;
        const defaultFallback = isRetryOnlyEscalationCode(u?.code)
            ? 'RESNAPSHOT'
            : 'FOREGROUND_STEP';
        const fallback =
            u?.fallback && u.fallback !== 'NONE' ? u.fallback : defaultFallback;
        throw new ComputerDriverError('ACTION_FAILED', de.message, {
            appId: de.appId,
            reason: de.reason ?? 'ACTION_NOT_SUPPORTED',
            unsupported: {
                reason:
                    u?.reason && UNSUPPORTED_REASONS.has(u.reason)
                        ? u.reason
                        : 'NO_AX_ACTION',
                fallback,
                code: u?.code?.trim() ?? 'bg_pointer_unavailable',
                ref: u?.ref ?? '',
                ...(u?.attemptedRoutes
                    ? { attemptedRoutes: [...u.attemptedRoutes] }
                    : {}),
            },
        });
    }
    throw err;
}

export function windowBgPointerFallsBack(err: unknown): boolean {
    if (err instanceof ComputerGatedError) {
        return false;
    }
    if (!(err instanceof ComputerDriverError)) {
        return false;
    }
    if (err.code !== 'ACTION_FAILED') {
        return false;
    }
    // Never fall back on genuine security/policy/foreground gate refusals,
    // policy-tainted subtags (e.g. `gate_bg_unresolvable:secure_field`),
    // post-raise/overlay cover (`covered_after_raise*`, `covered_by_overlay*`),
    // or explicit `WAIT_FOR_USER` / non-frontmost `ASK_USER` stops. Pure
    // `APP_FRONTMOST` remains eligible on authorized FG calls via `BG_POINTER_FALLBACK_REASONS`.
    if (
        isGateUnsupportedError(err) ||
        isFgPostRaiseCoverCode(err.unsupported?.code) ||
        hasNonFgPolicyToken(err.reason, { allowAppFrontmost: true }) ||
        hasNonFgPolicyToken(err.unsupported?.reason, { allowAppFrontmost: true }) ||
        hasNonFgPolicyToken(err.unsupported?.code, { allowAppFrontmost: true }) ||
        err.unsupported?.fallback === 'WAIT_FOR_USER' ||
        (err.unsupported?.fallback === 'ASK_USER' &&
            !isPureAppFrontmostAskUser(err.unsupported))
    ) {
        return false;
    }
    // Background-only gate resolution failure: on an already-authorized
    // `foreground: true` call (`backgroundOnly !== true`), advance to the
    // foreground route where live `gateForeground` inspects the active window
    // (confirming sensitive targets and failing closed with `GATE_UNSUPPORTED`
    // + `ASK_USER` if still unresolvable). When `backgroundOnly === true`,
    // `rethrowBgFallbackError` intercepts first and never touches foreground.
    if (isGateBgUnresolvableError(err)) {
        return true;
    }
    // Older helper without window_bg_pointer falls through cleanly.
    if (err.message.includes("unknown op 'window_bg_pointer'")) {
        return true;
    }
    return (
        !!err.unsupported?.reason &&
        BG_POINTER_FALLBACK_REASONS.has(err.unsupported.reason)
    );
}

/**
 * Post-dispatch `SELECTION_IGNORED` fallback for callers that explicitly permit
 * foreground (`backgroundOnly !== true`, i.e. `req.foreground === true`). Kept
 * separate from `BG_POINTER_FALLBACK_REASONS` and `windowBgPointerFallsBack` so
 * those remain strictly pre-dispatch; `window_bg_pointer` emits this only on a
 * verified-idempotent, non-frozen, zero-change single unmodified left click.
 */
function isVerifiedSelectionIgnoredFallback(err: unknown): boolean {
    if (err instanceof ComputerGatedError) {
        return false;
    }
    if (!(err instanceof ComputerDriverError)) {
        return false;
    }
    return (
        err.code === 'ACTION_FAILED' &&
        err.reason === 'SELECTION_UNCHANGED' &&
        err.unsupported?.reason === 'SELECTION_IGNORED' &&
        err.unsupported.fallback === 'FOREGROUND_STEP'
    );
}

/** A window-scoped left single click with no modifiers: background first. */
export function windowClickInBackground(a: DriverMouseAction): boolean {
    return (
        a.type === 'click' &&
        !!a.window &&
        (a.button ?? 'left') === 'left' &&
        (a.clickCount ?? 1) === 1 &&
        !(a.modifiers?.length ?? 0)
    );
}

/** The helper's foreground_step (a step's front-app restore), bounded. */
export function foregroundStepOf(v: unknown): ForegroundStep | undefined {
    if (!v || typeof v !== 'object') {
        return undefined;
    }
    const fs = v as Record<string, unknown>;
    const skipped = String(fs['skipped'] ?? '');
    const pointerSkipped = String(fs['pointer_skipped'] ?? '');
    return {
        app: String(fs['app'] ?? '').slice(0, 256),
        restoredFront: fs['restored_front'] === true,
        restoredBundleId: String(fs['restored_bundle_id'] ?? '').slice(0, 256),
        skipped: /^[a-z_]{0,32}$/.test(skipped) ? skipped : '',
        ...('pointer_restored' in fs
            ? {
                  pointerRestored: fs['pointer_restored'] === true,
                  pointerSkipped: /^[a-z_]{0,32}$/.test(pointerSkipped)
                      ? pointerSkipped
                      : '',
              }
            : {}),
    };
}

const WIRE_UNSUPPORTED_CODE_RE = /^[a-z0-9_:A-Z]{1,64}$/;

/** The helper's structured refusal, only with known reason and fallback. */
export function unsupportedOf(v: unknown): UnsupportedInfo | undefined {
    if (!v || typeof v !== 'object') {
        return undefined;
    }
    const o = v as Record<string, unknown>;
    const reason = o['reason'];
    const rawFallback = o['fallback'];
    if (
        typeof reason !== 'string' ||
        typeof rawFallback !== 'string' ||
        !UNSUPPORTED_FALLBACKS.has(rawFallback)
    ) {
        return undefined;
    }
    const rawCode = o['code'];
    const validCode =
        typeof rawCode === 'string' && WIRE_UNSUPPORTED_CODE_RE.test(rawCode);
    const isBgAmbiguousUnspecified =
        reason === 'REASON_UNSPECIFIED' &&
        validCode &&
        unsupportedCodeBase(rawCode) === 'bg_ambiguous' &&
        !hasNonFgPolicyToken(rawCode);
    if (!UNSUPPORTED_REASONS.has(reason) && !isBgAmbiguousUnspecified) {
        return undefined;
    }
    let fallback = rawFallback;
    let code = '';
    if (validCode) {
        code = rawCode;
        if (fallback === 'FOREGROUND_STEP' && isFgPostRaiseCoverCode(rawCode)) {
            fallback = 'ASK_USER';
        }
    } else if (typeof rawCode === 'string' && hasNonFgPolicyToken(rawCode)) {
        // Fail closed before wire sanitization: never strip a policy-tainted or
        // overlong subtag (e.g. `gate_bg_unresolvable/app_denied`,
        // `covered_by_overlay/hud`, or >64-byte `:secure_field`) down to `''`.
        code = canonicalNonFgPolicyCode(rawCode);
        if (fallback === 'FOREGROUND_STEP') {
            fallback = isWaitForUserPolicyToken(rawCode)
                ? 'WAIT_FOR_USER'
                : 'ASK_USER';
        }
    } else if (typeof rawCode === 'string' && isFgPostRaiseCoverCode(rawCode)) {
        code = 'covered_after_raise';
        if (fallback === 'FOREGROUND_STEP') {
            fallback = 'ASK_USER';
        }
    } else if (
        rawCode !== undefined &&
        rawCode !== '' &&
        !hasNonFgPolicyToken(reason, { allowAppFrontmost: true })
    ) {
        code = 'gate_unsupported';
        if (fallback === 'FOREGROUND_STEP') {
            fallback = 'ASK_USER';
        }
    }
    const ref =
        typeof o['ref'] === 'string' && /^[\w:.-]{1,64}$/.test(o['ref'])
            ? o['ref']
            : '';
    const rawRoutes = o['attempted_routes'];
    const attemptedRoutes =
        Array.isArray(rawRoutes) &&
        rawRoutes.length >= 1 &&
        rawRoutes.length <= 4 &&
        rawRoutes.every(
            (x) => typeof x === 'string' && /^[a-z_]{1,24}$/.test(x),
        )
            ? [...rawRoutes]
            : undefined;
    return attemptedRoutes
        ? { reason, fallback, code, ref, attemptedRoutes }
        : { reason, fallback, code, ref };
}

function hasMalformedRawUnsupportedCode(v: unknown): boolean {
    if (!v || typeof v !== 'object') {
        return false;
    }
    const rawCode = (v as Record<string, unknown>)['code'];
    return (
        rawCode !== undefined &&
        rawCode !== '' &&
        !(typeof rawCode === 'string' && WIRE_UNSUPPORTED_CODE_RE.test(rawCode))
    );
}

/**
 * Synthesizes a fail-closed non-foreground `UnsupportedInfo` when a reply with
 * an escalating `reason` (`GATE_BG_UNRESOLVABLE` / `HOVER_OCCLUDED`) carried a
 * non-null `unsupported` object that `unsupportedOf` rejected (e.g.
 * `reason: 'REASON_UNSPECIFIED'` with `code: 'gate_bg_unresolvable/app_denied'`
 * or `code: 'bg_ambiguous:secure_field'`, or an unknown `reason`/`fallback`),
 * preserving any canonical policy / `WAIT_FOR_USER` / `covered_after_raise` stop.
 */
function failClosedRejectedUnsupported(raw: unknown): UnsupportedInfo {
    const o = (Array.isArray(raw) ? {} : raw) as Record<string, unknown>;
    const rawReason = typeof o['reason'] === 'string' ? o['reason'] : '';
    const rawFallback = typeof o['fallback'] === 'string' ? o['fallback'] : '';
    const rawCode = typeof o['code'] === 'string' ? o['code'] : '';
    const clampFront = (c: string): string =>
        c === 'app_frontmost' ? 'gate_unsupported' : c;
    const combinedPolicy = [rawCode, rawReason].filter(Boolean).join(':');
    let code = 'gate_unsupported';
    if (combinedPolicy && hasNonFgPolicyToken(combinedPolicy)) {
        code = clampFront(canonicalNonFgPolicyCode(combinedPolicy));
    } else if (rawCode && isFgPostRaiseCoverCode(rawCode)) {
        code = 'covered_after_raise';
    } else if (rawFallback && isWaitForUserPolicyToken(rawFallback)) {
        code = 'user_idle';
    }
    const waitStop =
        code !== 'secure_field' &&
        (rawFallback === 'WAIT_FOR_USER' ||
            isWaitForUserPolicyToken(code) ||
            (code === 'gate_unsupported' &&
                isWaitForUserPolicyToken(rawReason)));
    const fallback = waitStop ? 'WAIT_FOR_USER' : 'ASK_USER';
    let reason = 'NO_AX_ACTION';
    if (UNSUPPORTED_REASONS.has(rawReason) && rawReason !== 'APP_FRONTMOST') {
        reason = rawReason;
    } else if (code === 'secure_field') {
        reason = 'SECURE_FIELD';
    } else if (waitStop) {
        reason = 'USER_IDLE';
    } else if (code === 'covered_after_raise' || code === 'covered_by_overlay') {
        reason = 'TARGET_COVERED';
    }
    const ref =
        typeof o['ref'] === 'string' && /^[\w:.-]{1,64}$/.test(o['ref'])
            ? o['ref']
            : '';
    return { reason, fallback, code, ref };
}

/** A failed helper reply as the driver error Layer 2 reports. */
export function failure(r: HelperReply): ComputerDriverError {
    const blocked =
        typeof r['blocked_host'] === 'string' && r['blocked_host']
            ? r['blocked_host']
            : undefined;
    // The app the op reached before it failed (F2, TARGET_CHANGED mapping).
    const app =
        typeof r['bundle_id'] === 'string' && r['bundle_id']
            ? r['bundle_id']
            : undefined;
    // A finer reason under error_code (e.g. SECURE_FIELD_REFUSED), if any.
    const reason =
        typeof r['reason'] === 'string' && /^[A-Z][A-Z_]{1,63}$/.test(r['reason'])
            ? r['reason']
            : undefined;
    const rawUnsupported = r['unsupported'];
    let unsupported = unsupportedOf(rawUnsupported);
    if (reason === 'GATE_BG_UNRESOLVABLE' || reason === 'HOVER_OCCLUDED') {
        if (
            !unsupported &&
            rawUnsupported !== null &&
            typeof rawUnsupported === 'object'
        ) {
            unsupported = failClosedRejectedUnsupported(rawUnsupported);
        } else if (
            unsupported &&
            !unsupported.code &&
            hasMalformedRawUnsupportedCode(rawUnsupported)
        ) {
            const waitStop =
                unsupported.fallback === 'WAIT_FOR_USER' ||
                isWaitForUserPolicyToken(unsupported.reason);
            const canon = hasNonFgPolicyToken(unsupported.reason)
                ? canonicalNonFgPolicyCode(unsupported.reason)
                : 'gate_unsupported';
            unsupported = {
                ...unsupported,
                fallback: waitStop ? 'WAIT_FOR_USER' : 'ASK_USER',
                code: canon === 'app_frontmost' ? 'gate_unsupported' : canon,
            };
        }
    }
    const foregroundStep = foregroundStepOf(r['foreground_step']);
    const options: ComputerDriverErrorOptions = {};
    if (foregroundStep) {
        options.foregroundStep = foregroundStep;
    }
    if (unsupported) {
        options.unsupported = unsupported;
    }
    if (blocked) {
        options.blockedHost = blocked;
    }
    if (app) {
        options.appId = app;
    }
    if (reason) {
        options.reason = reason;
    }
    const rawBounce = r['self_hub_bounce'];
    const validBounce: SelfHubBounceKind | undefined =
        rawBounce === 'frontmost' ||
        rawBounce === 'point' ||
        rawBounce === 'after_action'
            ? rawBounce
            : undefined;
    if (
        r['is_self_hub'] === true &&
        validBounce !== undefined &&
        typeof r['pid'] === 'number' &&
        Number.isSafeInteger(r['pid']) &&
        r['pid'] > 1
    ) {
        options.pid = r['pid'];
        options.isSelfHub = true;
        options.selfHubBounce = validBounce;
    }
    if (typeof r['fg_session_opened'] === 'boolean') {
        options.fgSessionOpened = r['fg_session_opened'];
    }
    return new ComputerDriverError(
        (r.error_code ?? 'ACTION_FAILED') as DriverErrorCode,
        r.error ?? 'ACTION_FAILED: unknown helper error',
        blocked ||
            app ||
            reason ||
            unsupported ||
            foregroundStep ||
            options.isSelfHub !== undefined ||
            options.fgSessionOpened !== undefined
            ? options
            : undefined,
    );
}

const TEAM_ID_RE = /^[A-Z0-9]{10}$/;

/** Pure: the helper's code_identity reply, or undefined if malformed. */
export function codeIdentityOf(
    r: Record<string, unknown>,
): CodeIdentity | undefined {
    const s = (k: string, max = 256): string | undefined => {
        const v = r[k];
        return typeof v === 'string' && v.length > 0 && v.length <= max
            ? v
            : undefined;
    };
    const bundleId = s('bundle_id');
    if (!bundleId) {
        return undefined;
    }
    const verified = r['verified'] === true;
    const platform = verified && r['platform'] === true;
    const team = s('team_id', 10);
    const out: CodeIdentity = {
        bundleId,
        appName: s('app_name') ?? bundleId,
        running: r['running'] === true,
        verified,
        platform,
    };
    if (verified && !platform && team && TEAM_ID_RE.test(team)) {
        out.teamId = team;
    }
    if (verified && !platform && !out.teamId) {
        // A verified reply always names its anchor; anything else isn't trusted.
        out.verified = false;
        out.reason = 'no_anchor';
    }
    const sid = s('signing_id');
    if (sid) {
        out.signingId = sid;
    }
    const reason = s('reason', 64);
    if (!out.verified && reason && !out.reason) {
        out.reason = reason;
    }
    if (typeof r['pid'] === 'number' && Number.isInteger(r['pid'])) {
        out.pid = r['pid'];
    }
    if (typeof r['launch_ms'] === 'number' && Number.isFinite(r['launch_ms'])) {
        out.launchMs = r['launch_ms'];
    }
    // 64 px PNGs are a few KB; cap raw base64 so the full
    // `data:image/png;base64,...` URL fits in 128 KiB (131,072 chars).
    const icon = s('icon_png', MAX_APP_ICON_PNG_BASE64_LENGTH);
    if (icon && isStrictPaddedBase64(icon)) {
        out.iconPng = icon;
    }
    return out;
}

const WINDOWS_SIGNER_ANCHORS: ReadonlySet<string> = new Set([
    'microsoft_root',
    'microsoft_store',
    'authenticode',
]);

/**
 * Pure: parses the Windows helper's read-only `app_icon` reply, or returns
 * undefined when malformed. Never populates Apple `teamId` (Windows does not
 * expose P0-1A `code_identity`), and pins `appName` to canonical `bundleId` so
 * untrusted PE metadata can never spoof display names.
 */
export function windowsAppIconOf(
    r: Record<string, unknown>,
): WindowsAppIconIdentity | undefined {
    const s = (k: string, max = 256): string | undefined => {
        const v = r[k];
        return typeof v === 'string' && v.length > 0 && v.length <= max
            ? v
            : undefined;
    };
    const bundleId = s('bundle_id', 255);
    if (!bundleId || !isValidAppIconBundleId(bundleId)) {
        return undefined;
    }
    const verified = r['verified'] === true;
    const platform = verified && r['platform'] === true;
    const out: WindowsAppIconIdentity = {
        bundleId,
        appName: bundleId,
        running: r['running'] === true,
        verified,
        platform,
    };
    if (verified) {
        const anchorRaw = s('signer_anchor', 32);
        const anchor =
            anchorRaw && WINDOWS_SIGNER_ANCHORS.has(anchorRaw)
                ? (anchorRaw as WindowsSignerAnchor)
                : undefined;
        const sha = s('signer_sha256', 64);
        const validSha = sha && SIGNER_SHA256_RE.test(sha) ? sha : undefined;
        if (!anchor || !validSha || (platform && anchor !== 'microsoft_root')) {
            out.verified = false;
            out.platform = false;
            out.reason = 'no_anchor';
        } else {
            out.signerAnchor = anchor;
            out.signerSha256 = validSha;
        }
    }
    const reason = s('reason', 64);
    if (!out.verified && reason && !out.reason) {
        out.reason = reason;
    }
    if (
        typeof r['pid'] === 'number' &&
        Number.isInteger(r['pid']) &&
        r['pid'] > 0
    ) {
        out.pid = r['pid'];
    }
    if (
        typeof r['launch_ms'] === 'number' &&
        Number.isFinite(r['launch_ms']) &&
        r['launch_ms'] > 0
    ) {
        out.launchMs = r['launch_ms'];
    }
    const icon = s('icon_png', MAX_APP_ICON_PNG_BASE64_LENGTH);
    if (icon && isStrictPaddedBase64(icon)) {
        out.iconPng = icon;
    }
    return out;
}

/**
 * Element ops that the helper's P0-1B SensitiveGate classifies. Any other
 * element op fails closed via assertNoGate so a call never forwards gate keys
 * to an ungated op (note `ax_menu` calls `input()` directly, not `element()`).
 */
export const GATED_ELEMENT_OPS: ReadonlySet<string> = new Set([
    'ax_key',
    'ax_press',
    'ax_select',
    'ax_set_value',
    'ax_type',
    'click_ref',
]);

/** Most preview targets remembered (oldest dropped first). */
export const MAX_PREVIEW_TARGETS = 32;

export const FOREGROUND_OPS: ReadonlySet<string> = new Set([
    'screenshot',
    'click',
    'double_click',
    'triple_click',
    'right_click',
    'middle_click',
    'move',
    'drag',
    'scroll',
    'key',
    'type',
]);

export const WINDOW_OPS: ReadonlySet<string> = new Set([
    // Only via notePreviewTarget: the helper's bind_app carries no policy.
    'bind_app',
    'open_file',
    'ax_snapshot',
    'ax_press',
    'ax_set_value',
    'ax_select',
    'ax_scroll',
    'ax_key',
    'ax_type',
    'ax_menu',
    'window_screenshot',
    'click_ref',
    'window_click',
    'window_bg_pointer',
]);

/** A positive integer window id, else 0. */
export function windowIdOf(v: unknown): number {
    return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 0;
}

/**
 * The window a window op reached: its reply's window, else the one it asked
 * for (when it was for the same app or window-scoped), else the agent's
 * previous one there.
 */
export function targetWindowId(
    appId: string,
    r: Record<string, unknown>,
    args: Record<string, unknown>,
    previous: Pick<PreviewTarget, 'windowId'> | undefined,
    normalize: (id: string) => string,
): number {
    const w = r['window'];
    const replied =
        (w && typeof w === 'object'
            ? windowIdOf((w as Record<string, unknown>)['window_id'])
            : 0) || windowIdOf(r['window_id']);
    const askedApp =
        typeof args['app'] === 'string' ? normalize(args['app']) : undefined;
    const sameApp =
        askedApp !== undefined && sameAppId(askedApp, normalize(appId));
    const asked =
        sameApp || args['app'] === undefined ? windowIdOf(args['window_id']) : 0;
    return replied || asked || (previous?.windowId ?? 0);
}

/** The policy part of a helper request, copied. */
export function policyPart(
    args: Record<string, unknown>,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (Array.isArray(args['allowed_bundle_ids'])) {
        out['allowed_bundle_ids'] = [...args['allowed_bundle_ids']];
    }
    if (args['url_policy'] && typeof args['url_policy'] === 'object') {
        out['url_policy'] = JSON.parse(JSON.stringify(args['url_policy']));
    }
    return out;
}

/**
 * Tracks the most recent preview targets reached by policy-carrying helper ops,
 * shared by the macOS and Windows surface drivers.
 */
export class PreviewTargetTracker {
    /** Preview targets by "<actor>\n<mode>\n<app>", insertion = recency. */
    private readonly targets = new Map<string, PreviewTarget>();
    /**
     * Last positive PID explicitly reported for each target key, retained across
     * PID-less window hops (e.g. `WindowInfo` on Windows or older `ax_snapshot`
     * replies) without stamping a stale `t.pid`, so a subsequent restart with a
     * new PID never inherits the old instance's `windowId`.
     */
    private readonly lastSeenPids = new Map<string, number>();
    private readonly listeners = new Set<() => void>();
    private readonly now: () => number;
    private readonly normalizePreviewAppId: (id: string) => string;
    private readonly allowDisplay: boolean;

    constructor(opts: PreviewTargetTrackerOptions = {}) {
        this.now = opts.now ?? (() => Date.now());
        this.normalizePreviewAppId = opts.normalizeAppId ?? ((id) => id);
        this.allowDisplay = opts.allowDisplay ?? true;
    }

    /** The preview targets, most recent first. */
    list(): PreviewTarget[] {
        return [...this.targets.values()].reverse();
    }

    /** Iterates stored targets in insertion order. */
    values(): IterableIterator<PreviewTarget> {
        return this.targets.values();
    }

    /** Called whenever the targets change. */
    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Previews a just-bound app's window (recorded as a bind_app target). */
    noteBoundApp(appId: string, o: NotePreviewTargetOptions): void {
        const windowId = windowIdOf(o.windowId);
        const pid = windowIdOf(o.pid);
        this.record(
            'bind_app',
            {
                app: appId,
                ...policyArgs(o.policy),
                ...actorArgs(o),
                ...(windowId > 0 ? { window_id: windowId } : {}),
                ...(pid > 0 ? { pid } : {}),
            },
            {
                ok: true,
                ...(windowId > 0 ? { window_id: windowId } : {}),
                ...(pid > 0 ? { pid } : {}),
            },
        );
    }

    /** Forgets an agent's targets (its lease ended or it was stopped). */
    forget(actorId: string): void {
        let changed = false;
        for (const [k, t] of this.targets) {
            if (t.actorId === actorId) {
                this.targets.delete(k);
                this.lastSeenPids.delete(k);
                changed = true;
            }
        }
        if (changed) {
            this.emit();
        }
    }

    /**
     * Drops preview targets that reference any revoked bundle/exe ID (either as
     * the window target's `appId` or in its stored `allowed_bundle_ids` policy
     * args) so policy revocations immediately tear down active previews. When
     * `options.excludeActorIds` is provided (for example on `Always -> Ask`
     * downgrade, where live in-flight agents keep their active `app_lock` shield
     * while non-live targets are revoked), targets belonging to those actors are
     * left intact.
     */
    forgetForBundles(
        revokedBundles: ReadonlySet<string>,
        options?: ForgetPreviewTargetsOptions,
    ): boolean {
        if (revokedBundles.size === 0) {
            return false;
        }
        const normalized = new Set<string>();
        for (const raw of revokedBundles) {
            const lower = normalizeAppId(raw);
            if (lower) {
                normalized.add(lower);
            }
        }
        if (normalized.size === 0) {
            return false;
        }
        const excluded = options?.excludeActorIds;
        let changed = false;
        for (const [k, t] of [...this.targets]) {
            if (excluded?.has(t.actorId)) {
                continue;
            }
            if (
                t.mode === 'window' &&
                normalized.has(normalizeAppId(t.appId))
            ) {
                this.targets.delete(k);
                this.lastSeenPids.delete(k);
                changed = true;
                continue;
            }
            const allowed = t.policyArgs['allowed_bundle_ids'];
            if (Array.isArray(allowed)) {
                const filtered = allowed.filter(
                    (x) =>
                        typeof x === 'string' &&
                        !normalized.has(normalizeAppId(x)),
                );
                if (filtered.length !== allowed.length) {
                    if (filtered.length === 0) {
                        this.targets.delete(k);
                        this.lastSeenPids.delete(k);
                    } else {
                        this.targets.set(k, {
                            ...t,
                            policyArgs: {
                                ...t.policyArgs,
                                allowed_bundle_ids: filtered,
                            },
                        });
                    }
                    changed = true;
                }
            }
        }
        if (changed) {
            this.emit();
        }
        return changed;
    }

    /**
     * Remembers what a successful policy-carrying call reached: the app of an
     * AX / window op (its reply's bundle_id, else the requested app) or, for a
     * foreground op when `allowDisplay` is enabled, the display.
     */
    record(
        op: string,
        args: Record<string, unknown>,
        r: Record<string, unknown>,
    ): void {
        if (!Array.isArray(args['allowed_bundle_ids'])) {
            return;
        }
        const actor = args['actor'] as Record<string, unknown> | undefined;
        const actorId = typeof actor?.id === 'string' ? actor.id : '';
        const askedWindowId = windowIdOf(args['window_id']);
        let t: PreviewTarget;
        if (
            WINDOW_OPS.has(op) ||
            (FOREGROUND_OPS.has(op) && askedWindowId > 0)
        ) {
            const replied = r['bundle_id'];
            const rawAppId =
                typeof replied === 'string' && replied
                    ? replied
                    : typeof args['app'] === 'string'
                      ? args['app']
                      : '';
            let appId = rawAppId ? this.normalizePreviewAppId(rawAppId) : '';
            if (!appId && askedWindowId > 0) {
                for (const prev of this.targets.values()) {
                    if (
                        prev.actorId === actorId &&
                        prev.mode === 'window' &&
                        prev.windowId === askedWindowId
                    ) {
                        appId = prev.appId;
                        break;
                    }
                }
            }
            if (!appId) {
                return;
            }
            t = {
                actorId,
                mode: 'window',
                appId,
                policyArgs: policyPart(args),
                atMs: 0,
            };
            const targetMapKey = `${actorId}\nwindow\n${appId}`;
            const previous = this.targets.get(targetMapKey);
            const lastSeenPid =
                (previous?.pid ?? 0) || (this.lastSeenPids.get(targetMapKey) ?? 0);
            const wObj = r['window'];
            const explicitPid =
                windowIdOf(r['pid']) ||
                (wObj && typeof wObj === 'object'
                    ? windowIdOf((wObj as Record<string, unknown>)['pid'])
                    : 0) ||
                windowIdOf(args['pid']);
            if (explicitPid > 0) {
                this.lastSeenPids.set(targetMapKey, explicitPid);
            }
            const pidChanged =
                explicitPid > 0 && lastSeenPid > 0 && explicitPid !== lastSeenPid;
            const explicitWid = targetWindowId(
                appId,
                r,
                args,
                undefined,
                this.normalizePreviewAppId,
            );
            const inheritedWid =
                explicitWid === 0 && !pidChanged
                    ? windowIdOf(previous?.windowId)
                    : 0;
            const wid = explicitWid || inheritedWid;
            if (wid) {
                t.windowId = wid;
                if (explicitWid === 0) {
                    t.windowIdInherited = true;
                }
            }
            const pid =
                explicitPid ||
                (!pidChanged && (!wid || wid === previous?.windowId)
                    ? (previous?.pid ?? 0)
                    : 0);
            if (pid) {
                t.pid = pid;
            }
        } else if (this.allowDisplay && FOREGROUND_OPS.has(op)) {
            t = {
                actorId,
                mode: 'display',
                appId: '',
                policyArgs: policyPart(args),
                atMs: 0,
            };
        } else {
            return;
        }
        t.atMs = this.now();
        const key = `${t.actorId}\n${t.mode}\n${t.appId}`;
        this.targets.delete(key);
        this.targets.set(key, t);
        while (this.targets.size > MAX_PREVIEW_TARGETS) {
            const oldest = this.targets.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.targets.delete(oldest);
            this.lastSeenPids.delete(oldest);
        }
        this.emit();
    }

    private emit(): void {
        for (const l of [...this.listeners]) {
            try {
                l();
            } catch {
                // A listener never affects the call.
            }
        }
    }
}

const WINDOWS_PARITY_GAP: UnimplementedOpMeta = Object.freeze({
    bug: 't-209546',
    owner: 'yushis',
});

/** Frozen driver profile for the macOS `agy-desktop-helper`. */
export const MACOS_DRIVER_PROFILE: DesktopHelperDriverProfile = Object.freeze({
    unimplementedOps: new Map<string, UnimplementedOpMeta>(),
    prewarmOnSubscribe: true,
    normalizePreviewAppId: (id: string) => id,
    isCanonicalAppId: (s: string) => s.length > 0,
    requireLiveProbeCaps: false,
    forwardReplayMetadata: true,
    fgWindowPointerMode: 'bg_first',
});

/** Frozen driver profile for the Windows `agy-desktop-helper.exe`. */
export const WINDOWS_DRIVER_PROFILE: DesktopHelperDriverProfile = Object.freeze({
    unimplementedOps: new Map<string, UnimplementedOpMeta>([
        ['open_file', WINDOWS_PARITY_GAP],
        ['ax_menu', WINDOWS_PARITY_GAP],
        ['resolve_apps', WINDOWS_PARITY_GAP],
        ['code_identity', WINDOWS_PARITY_GAP],
        ['bg_pointer_batch_flush', WINDOWS_PARITY_GAP],
        ['ax_snapshot_menubar', WINDOWS_PARITY_GAP],
        ['bind_app_blocked_ids', WINDOWS_PARITY_GAP],
        ['bg_drag_refs', WINDOWS_PARITY_GAP],
        ['bg_permissive', WINDOWS_PARITY_GAP],
        ['resolve_app', WINDOWS_PARITY_GAP],
        ['agent_queues', WINDOWS_PARITY_GAP],
        ['pairing_prompt', WINDOWS_PARITY_GAP],
        ['preview_display', WINDOWS_PARITY_GAP],
    ]),
    prewarmOnSubscribe: false,
    // PreviewManager keys window streams case-sensitively on `window:${appId}`;
    // Windows executable names are case-insensitive (e.g. Notepad.exe vs notepad.exe).
    normalizePreviewAppId: appIdKey,
    isCanonicalAppId: isExecutableAppId,
    requireLiveProbeCaps: true,
    forwardReplayMetadata: false,
    fgWindowPointerMode: 'direct',
    staticAppAliases: new Map<string, string>([
        ['file explorer', 'explorer.exe'],
    ]),
});

/** See the file overview. */
export class DesktopHelperDriver {
    readonly supportsCodeIdentity: boolean;
    private readonly inputListeners = new Set<(ev: UserInputEvent) => void>();
    /** The last probe said the helper keeps per-agent state (agent_queues). */
    private agentQueues = false;
    /** Live-probe capability booleans (cleared on helper exit; never set from idleProbe). */
    private gateSupported = false;
    private windowCoordinatesSupported = false;
    private foregroundStepSupported = false;
    private fgRestoreSupported = false;
    private fgRestoreKeepStageSupported = false;
    private dragWaypointsSupported = false;
    private extendedWindowPointerSupported = false;
    private bgKeysSupported = false;
    private bgTypeSupported = false;
    private bgWindowPointerSupported = false;
    /**
     * Running helper's probe capability for fail-closed passive post-control
     * `window_screenshot` (`passive_window_screenshot >= 1`).
     */
    private passiveShotSupport: PassiveWindowScreenshotState = 'unknown';
    private passiveShotProbeInFlight: Promise<boolean> | null = null;
    /**
     * Bounded FIFO cache (refreshed on write) mapping observed app aliases and
     * `.exe`-less stems to canonical lowercased app IDs when `resolve_app` is
     * unimplemented.
     */
    private readonly resolvedAppAliases = new Map<string, string>();
    /** Coalesces concurrent prewarm() triggers and stops late warmups on dispose. */
    private prewarmInFlight: Promise<void> | null = null;
    private disposed = false;
    private readonly executorListeners = new Set<
        (ev: DriverExecutorEvent) => void
    >();
    private readonly capabilityListeners = new Set<() => void>();
    private readonly windowBoundsListeners = new Set<
        (ev: WindowBoundsEvent) => void
    >();
    /** Host clock (tests). */
    private readonly now: () => number = () => Date.now();
    /** Set once the helper reported the bridge degraded (for this session). */
    private bgInputDegraded = false;
    private readonly suppressedFinalCaptures = new Map<string, Set<string>>();
    private readonly previewTracker: PreviewTargetTracker;
    private lastIdleGrants?: HelperGrantsState;

    constructor(
        private readonly helper: DesktopHelperLike,
        /** The actuator_id (e.g. a persisted "desktop-<sha8>"). */
        readonly surfaceId: string,
        private readonly opts: DesktopHelperDriverOptions,
        private readonly profile: DesktopHelperDriverProfile,
    ) {
        if (opts.bgPermissive !== undefined) {
            this.assertImplemented(
                'bg_permissive',
                'permissive background input',
            );
        }
        this.supportsCodeIdentity = !this.isUnimplemented('code_identity');
        if (opts.now) {
            this.now = opts.now;
        }
        this.previewTracker = new PreviewTargetTracker({
            now: () => this.now(),
            normalizeAppId: profile.normalizePreviewAppId,
            allowDisplay: !this.isUnimplemented('preview_display'),
        });
        helper.onTakeover((ev) => {
            const e: UserInputEvent = {
                reason: String(ev['reason'] ?? ''),
                observedAtMs: Number(ev['observed_at_unix_ms'] ?? 0),
            };
            for (const l of [...this.inputListeners]) {
                l(e);
            }
        });
        helper.onReady(() => this.emitExecutor({ state: 'ready' }));
        helper.onExit?.((reason) => {
            // Preserve agentQueues so the handler re-fences stopped actors properly
            // when a multi-agent helper restarts.
            this.gateSupported = false;
            this.windowCoordinatesSupported = false;
            this.foregroundStepSupported = false;
            this.fgRestoreSupported = false;
            this.fgRestoreKeepStageSupported = false;
            this.dragWaypointsSupported = false;
            this.extendedWindowPointerSupported = false;
            this.bgKeysSupported = false;
            this.bgTypeSupported = false;
            this.bgWindowPointerSupported = false;
            this.resolvedAppAliases.clear();
            this.passiveShotSupport = 'unknown';
            this.passiveShotProbeInFlight = null;
            this.emitExecutor({ state: 'exited', reason });
        });
        helper.onEvent?.('fg_stage_bounds', (m) => {
            const appId = typeof m['bundle_id'] === 'string' ? m['bundle_id'] : '';
            const windowId = windowIdOf(m['window_id']);
            const bounds = boundsOf(m['bounds']);
            if (!appId || !(windowId > 0) || !bounds) {
                return;
            }
            if (!(bounds.width > 0) || !(bounds.height > 0)) {
                return;
            }
            for (const l of [...this.windowBoundsListeners]) {
                try {
                    l({ appId, windowId, bounds });
                } catch {
                    // Listener failure never disrupts helper event processing.
                }
            }
        });
    }

    /** Whether `op` is listed as unimplemented in this driver's profile. */
    isUnimplemented(op: string): boolean {
        return this.profile.unimplementedOps.has(op);
    }

    private assertImplemented(op: string, what: string): void {
        if (this.isUnimplemented(op)) {
            throw new ComputerDriverError(
                'NOT_IMPLEMENTED',
                `NOT_IMPLEMENTED: ${what} is not implemented by this desktop helper.`,
            );
        }
    }

    private applyLiveProbe(p: HelperProbeResult, bgOn: boolean): void {
        const windowCoordinates = windowIdOf(p.window_coordinates) >= 1;
        this.agentQueues =
            !this.isUnimplemented('agent_queues') && p.agent_queues === true;
        this.gateSupported = windowIdOf(p.sensitive_gate) >= 1;
        this.windowCoordinatesSupported = windowCoordinates;
        this.foregroundStepSupported = windowIdOf(p.foreground_step) >= 1;
        const fgRestoreVersion = windowIdOf(p.fg_restore);
        this.fgRestoreSupported = fgRestoreVersion >= 1;
        this.fgRestoreKeepStageSupported = fgRestoreVersion >= 2;
        this.dragWaypointsSupported = windowIdOf(p.drag_waypoints) >= 1;
        this.extendedWindowPointerSupported =
            windowIdOf(p.extended_window_pointer) >= 1 && windowCoordinates;
        this.bgKeysSupported = bgOn && p.bg_keys === 'ok';
        this.bgTypeSupported = bgOn && p.bg_type === 'ok';
        this.bgWindowPointerSupported =
            bgOn && p.bg_window_pointer === 'ok' && windowCoordinates;
        this.notePassiveShotProbe(p);
    }

    async describe(o?: DescribeOptions): Promise<DriverSurfaceDescription> {
        const idle = this.opts.idleProbe;
        const bgOn = this.bgInputEnabled();
        // Idle answers only for non-live describes of a helper that never started:
        // one that crashed (in restart backoff) or a live describe is probed.
        const fromIdle =
            !o?.live &&
            !!idle &&
            this.helper.running === false &&
            this.helper.started !== true;
        const p = (fromIdle
            ? await idle()
            : await this.helper.probe(bgOn ? { bgInput: true } : undefined)) as HelperProbeResult;
        const level = Math.min(
            windowIdOf(p.confinement_version),
            HANDLER_CONFINEMENT_VERSION,
        );
        const sensitiveGate = windowIdOf(p.sensitive_gate) >= 1;
        const windowCoordinates = windowIdOf(p.window_coordinates) >= 1;
        const foregroundStep = windowIdOf(p.foreground_step) >= 1;
        const fgRestoreVersion = windowIdOf(p.fg_restore);
        const fgRestore = fgRestoreVersion >= 1;
        const fgRestoreKeepStage = fgRestoreVersion >= 2;
        const dragWaypoints = windowIdOf(p.drag_waypoints) >= 1;
        const extendedWindowPointer =
            windowIdOf(p.extended_window_pointer) >= 1 && windowCoordinates;
        const unsupportedReasons = windowIdOf(p.unsupported_reasons) >= 1;
        const backgroundKeys = bgOn && p.bg_keys === 'ok';
        const backgroundType = bgOn && p.bg_type === 'ok';
        const backgroundWindowPointer =
            bgOn && p.bg_window_pointer === 'ok' && windowCoordinates;
        const backgroundPointerBatch =
            backgroundWindowPointer &&
            !this.isUnimplemented('bg_pointer_batch_flush');
        const backgroundOpenFile =
            !this.isUnimplemented('open_file') &&
            bgOn &&
            windowIdOf(p.open_file) >= 1;
        const appPrecheck =
            !this.isUnimplemented('resolve_apps') &&
            level >= 3 &&
            windowIdOf(p.app_precheck) >= 1;
        const axMenu =
            !this.isUnimplemented('ax_menu') &&
            bgOn &&
            level >= 3 &&
            windowIdOf(p.ax_menu) >= 1;
        if (fromIdle) {
            this.lastIdleGrants = {
                accessibility: p.grants.accessibility === true,
                screenRecording: p.grants.screen_recording === true,
            };
            this.agentQueues =
                !this.isUnimplemented('agent_queues') && p.agent_queues === true;
        } else {
            this.applyLiveProbe(p, bgOn);
            try {
                this.opts.onHelperGrants?.({
                    accessibility: p.grants.accessibility === true,
                    screenRecording: p.grants.screen_recording === true,
                });
            } catch {
                // An observer never breaks the Hello.
            }
        }
        return {
            mainDisplay: geometryOf(p.geometry as WireDisplayGeometry),
            permissions: {
                accessibility: p.grants.accessibility,
                screenCapture: p.grants.screen_recording,
            },
            osVersion: String(p.os_version ?? ''),
            executorVersion: String(p.helper_version ?? ''),
            appConfinementVersion: level,
            ...(sensitiveGate ? { sensitiveGate: true } : {}),
            ...(backgroundKeys ? { backgroundKeys: true } : {}),
            ...(backgroundType ? { backgroundType: true } : {}),
            ...(backgroundWindowPointer
                ? { backgroundWindowPointer: true }
                : {}),
            ...(backgroundPointerBatch ? { backgroundPointerBatch: true } : {}),
            ...(unsupportedReasons ? { unsupportedReasons: true } : {}),
            ...(windowCoordinates ? { windowCoordinates: true } : {}),
            ...(foregroundStep ? { foregroundStep: true } : {}),
            ...(fgRestore ? { fgRestore: true } : {}),
            ...(fgRestoreKeepStage ? { fgRestoreKeepStage: true } : {}),
            ...(dragWaypoints ? { dragWaypoints: true } : {}),
            ...(extendedWindowPointer ? { extendedWindowPointer: true } : {}),
            ...(backgroundOpenFile ? { backgroundOpenFile: true } : {}),
            ...(appPrecheck ? { appPrecheck: true } : {}),
            ...(axMenu ? { axMenu: true } : {}),
        };
    }

    /**
     * Asynchronously pre-spawns/warms `agy-desktop-helper serve` on actuator
     * subscribe/connect when enabled by the profile. Never blocks, never throws,
     * skips cleanly when Accessibility is not granted, and stops immediately if
     * disposed while warming.
     */
    prewarm(): void {
        if (
            !this.profile.prewarmOnSubscribe ||
            this.disposed ||
            this.helper.running === true ||
            this.prewarmInFlight !== null
        ) {
            return;
        }
        const task = (async () => {
            try {
                const idle = this.opts.idleProbe;
                if (
                    idle &&
                    this.helper.running === false &&
                    this.helper.started !== true
                ) {
                    let grants = this.lastIdleGrants;
                    if (!grants) {
                        const ip = await idle();
                        grants = {
                            accessibility: ip.grants.accessibility === true,
                            screenRecording: ip.grants.screen_recording === true,
                        };
                        this.lastIdleGrants = grants;
                    }
                    if (!grants.accessibility) {
                        return;
                    }
                }
                if (this.disposed || this.helper.running === true) {
                    return;
                }
                const bgOn = this.bgInputEnabled();
                const p = (await this.helper.probe(
                    bgOn ? { bgInput: true } : undefined,
                )) as HelperProbeResult;
                if (this.disposed) {
                    this.helper.stop();
                    return;
                }
                this.applyLiveProbe(p, bgOn);
                try {
                    this.opts.onHelperGrants?.({
                        accessibility: p.grants.accessibility === true,
                        screenRecording: p.grants.screen_recording === true,
                    });
                } catch {
                    // Best-effort observer.
                }
            } catch {
                // Best-effort pre-warm: missing grants/binary never fail subscribe.
            }
        })().finally(() => {
            if (this.prewarmInFlight === task) {
                this.prewarmInFlight = null;
            }
        });
        this.prewarmInFlight = task;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.prewarmInFlight = null;
        this.passiveShotSupport = 'unsupported';
        this.passiveShotProbeInFlight = null;
        try {
            this.helper.stop();
        } catch {
            // Best-effort shutdown.
        }
    }

    onCapabilityChange(listener: () => void): () => void {
        this.capabilityListeners.add(listener);
        return () => {
            this.capabilityListeners.delete(listener);
        };
    }

    async capture(o: CaptureOptions): Promise<CaptureResult> {
        // Through input(): a display capture records the agent's display preview
        // target, and a failure keeps its blocked host and app like any input.
        const r = await this.input(
            'screenshot',
            {
                max_long_edge_px: o.maxLongEdgePx,
                ...policyArgs(o.policy),
                ...actorArgs(o),
            },
            CAPTURE_TIMEOUT_MS,
        );
        const g = r['geometry'] as WireDisplayGeometry | undefined;
        const offDisplay = r['window_off_display'];
        const browserPages = browserPagesOf(r['browser_pages']);
        return {
            png: new Uint8Array(
                Buffer.from(String(r['png_b64'] ?? ''), 'base64'),
            ),
            widthPx: Number(r['width_px'] ?? 0),
            heightPx: Number(r['height_px'] ?? 0),
            display: g ? geometryOf(g) : undefined,
            focused: focusedOf(r['focused'] as WireFocusedApp | undefined),
            ...(browserPages ? { browserPages } : {}),
            windowOffDisplay:
                typeof offDisplay === 'string' && offDisplay
                    ? offDisplay
                    : undefined,
        };
    }

    async mouse(
        action: DriverMouseAction,
        o: MouseCallOptions,
    ): Promise<MouseOutcome | undefined> {
        if (action.type !== 'click') {
            this.assertNoGate(o);
        }
        if (o.batchVerify === 'defer') {
            this.assertImplemented(
                'bg_pointer_batch_flush',
                'deferred background pointer batching',
            );
        }
        const { op, args } = mouseOp(action);
        const extraHoldMs =
            'holdMs' in action &&
            typeof action.holdMs === 'number' &&
            Number.isFinite(action.holdMs) &&
            action.holdMs > 0
                ? action.holdMs
                : 0;
        const t0 = Date.now();
        let bgAttemptMs = 0;
        let fellBackFromBg = false;
        if (
            o.backgroundOnly === true &&
            action.type === 'drag' &&
            action.window &&
            (action.fromRef || action.toRef)
        ) {
            this.assertImplemented(
                'bg_drag_refs',
                'background drag element refs (fromRef/toRef)',
            );
        }
        // Background window-scoped move requires extended_window_pointer when
        // live-probe caps are enforced; foreground window-scoped move only needs
        // window_coordinates.
        const bgPointerReady =
            this.bgInputEnabled() &&
            windowPointerInBackground(action) &&
            (!this.profile.requireLiveProbeCaps ||
                (this.bgWindowPointerSupported &&
                    this.windowCoordinatesSupported &&
                    (op !== 'move' || this.extendedWindowPointerSupported)));
        if (o.backgroundOnly === true && !bgPointerReady) {
            const degraded = this.bgInputDegraded;
            throw new ComputerDriverError(
                'ACTION_FAILED',
                `ACTION_FAILED: background ${op} unavailable (${degraded ? 'bridge degraded' : 'background input disabled or unsupported'}); try accessibility actions or a distinct background route.`,
                {
                    reason: 'ACTION_NOT_SUPPORTED',
                    unsupported: {
                        reason: degraded ? 'BRIDGE_DEGRADED' : 'NO_AX_ACTION',
                        fallback: 'FOREGROUND_STEP',
                        code: degraded ? 'degraded' : 'bg_input_unavailable',
                        ref: '',
                    },
                },
            );
        }
        if (this.profile.requireLiveProbeCaps) {
            if (action.window && !this.windowCoordinatesSupported) {
                throw new ComputerDriverError(
                    'ACTION_FAILED',
                    `ACTION_FAILED: window-scoped ${op} is not supported by this desktop helper, so this action was not performed.`,
                    { reason: 'ACTION_NOT_SUPPORTED' },
                );
            }
            if (
                action.type === 'drag' &&
                action.viaPoints?.length &&
                !this.dragWaypointsSupported
            ) {
                throw new ComputerDriverError(
                    'ACTION_FAILED',
                    'ACTION_FAILED: drag waypoints (via) are not supported by this desktop helper, so this action was not performed.',
                    { reason: 'ACTION_NOT_SUPPORTED' },
                );
            }
            if (
                !this.extendedWindowPointerSupported &&
                (op === 'triple_click' ||
                    op === 'middle_click' ||
                    'hold_ms' in args)
            ) {
                const what =
                    op === 'triple_click' || op === 'middle_click'
                        ? op
                        : 'hold_ms';
                throw new ComputerDriverError(
                    'ACTION_FAILED',
                    `ACTION_FAILED: ${what} is not supported by this desktop helper, so this action was not performed.`,
                    { reason: 'ACTION_NOT_SUPPORTED' },
                );
            }
        }
        // Direct foreground pointer: route directly to foreground CGEvent when
        // requested for `move` (explicit foreground / active `fgSession`), or when
        // replaying an approved `expectFingerprint` confirmation that was parked on
        // the foreground `this.input` path (e.g., Layer-2 `gate_force` or post-raise
        // dialog click where `window_bg_pointer` would fail `SCREEN_CHANGED`).
        // Never bypasses `backgroundOnly === true` (zero silent BG -> FG).
        const directFgPointer =
            o.forceForeground === true &&
            o.backgroundOnly !== true &&
            (op === 'move' ||
                Boolean(
                    o.gate &&
                        'expectFingerprint' in o.gate &&
                        o.gate.expectFingerprint,
                ));
        const tryBgPointer =
            o.backgroundOnly === true ||
            (this.profile.fgWindowPointerMode === 'bg_first' &&
                !directFgPointer &&
                bgPointerReady);
        if (tryBgPointer) {
            if (
                action.type === 'drag' &&
                (action.fromRef || action.toRef)
            ) {
                this.assertImplemented(
                    'bg_drag_refs',
                    'background drag element refs (fromRef/toRef)',
                );
            }
            // Run `window_bg_pointer`. Under `backgroundOnly === true`, never fall
            // back to foreground; under `'bg_first'`, fall back only on allowlisted
            // non-policy refusals.
            const helperOp = 'window_bg_pointer';
            try {
                const r = await this.input(
                    helperOp,
                    {
                        ...args,
                        op_kind: op,
                        bg_input: true,
                        ...(o.batchVerify === 'defer'
                            ? { batch_verify: 'defer' }
                            : {}),
                        ...policyArgs(o.policy),
                        ...actorArgs(o),
                        ...gateArgs(
                            o,
                            this.profile.forwardReplayMetadata !== false,
                        ),
                    },
                    AX_ACTION_TIMEOUT_MS +
                        extraHoldMs +
                        (o.gate ? GATE_EXTRA_TIMEOUT_MS : 0),
                );
                bgAttemptMs = Date.now() - t0;
                this.noteBgInput(helperOp, r);
                const ambiguous = r['bg_ambiguous'] === true;
                const deferred = r['bg_batch_deferred'] === true;
                const route = deferred
                    ? 'bg_batch_deferred'
                    : ambiguous
                      ? 'bg_ambiguous'
                      : 'background';
                this.opts.log?.(
                    `[ComputerUse] bg_first_timing route=${route} op=${op} bg_attempt_ms=${bgAttemptMs} diff_px=${String(r['diff_pixels'] ?? -1)}${ambiguous && typeof r['warning'] === 'string' ? ` warning=${r['warning']}` : ''}`,
                );
                return mouseOutcomeOf(r, true);
            } catch (err) {
                bgAttemptMs = Date.now() - t0;
                if (o.backgroundOnly === true) {
                    rethrowBgFallbackError(err);
                }
                if (
                    !windowBgPointerFallsBack(err) &&
                    !(
                        windowClickInBackground(action) &&
                        isVerifiedSelectionIgnoredFallback(err)
                    )
                ) {
                    if (
                        o.fgSession &&
                        err instanceof ComputerDriverError &&
                        !(err instanceof ComputerGatedError) &&
                        err.fgSessionOpened === undefined
                    ) {
                        throw new ComputerDriverError(err.code, err.message, {
                            blockedHost: err.blockedHost,
                            appId: err.appId,
                            reason: err.reason,
                            unsupported: err.unsupported,
                            foregroundStep: err.foregroundStep,
                            pid: err.pid,
                            isSelfHub: err.isSelfHub,
                            selfHubBounce: err.selfHubBounce,
                            fgSessionOpened: false,
                        });
                    }
                    throw err;
                }
                fellBackFromBg = true;
                const why =
                    err instanceof ComputerDriverError
                        ? (err.unsupported?.reason ?? err.code)
                        : err instanceof Error
                          ? err.message
                          : String(err);
                this.opts.log?.(
                    `[ComputerUse] window_bg_pointer op=${op} fallback reason=${why} bg_attempt_ms=${bgAttemptMs} -> foreground`,
                );
            }
        }
        const tFg0 = Date.now();
        let r: HelperReply;
        try {
            r = await this.input(
                op,
                {
                    ...args,
                    ...policyArgs(o.policy),
                    ...actorArgs(o),
                    ...gateArgs(
                        o,
                        this.profile.forwardReplayMetadata !== false,
                    ),
                    ...this.fgSessionArgs(o),
                },
                INPUT_TIMEOUT_MS +
                    extraHoldMs +
                    (o.gate ? GATE_EXTRA_TIMEOUT_MS : 0),
            );
        } catch (err) {
            if (
                err instanceof ComputerGatedError &&
                !(err.gated as GatedOp).foregroundDirect
            ) {
                const updated: GatedOp = {
                    ...(err.gated as GatedOp),
                    foregroundDirect: true,
                };
                throw new ComputerGatedError(
                    updated,
                    err.fgSessionOpened !== undefined
                        ? { fgSessionOpened: err.fgSessionOpened }
                        : undefined,
                );
            }
            throw err;
        }
        const fgMs = Date.now() - tFg0;
        this.opts.log?.(
            `[ComputerUse] bg_first_timing route=${fellBackFromBg ? 'bg_fallback_fg' : 'foreground'} op=${op} bg_attempt_ms=${bgAttemptMs} fg_ms=${fgMs} total_ms=${Date.now() - t0}`,
        );
        return mouseOutcomeOf(r, false);
    }

    async key(keys: string, o: DriverCallOptions): Promise<void> {
        await this.input(
            'key',
            {
                keys,
                ...policyArgs(o.policy),
                ...actorArgs(o),
                ...gateArgs(o, this.profile.forwardReplayMetadata !== false),
                ...this.fgSessionArgs(o),
            },
            INPUT_TIMEOUT_MS + (o.gate ? GATE_EXTRA_TIMEOUT_MS : 0),
        );
    }

    async text(text: string, o: DriverCallOptions): Promise<void> {
        await this.input(
            'type',
            {
                text,
                ...policyArgs(o.policy),
                ...actorArgs(o),
                ...gateArgs(o, this.profile.forwardReplayMetadata !== false),
                ...this.fgSessionArgs(o),
            },
            typeTimeoutMs(text) + (o.gate ? GATE_EXTRA_TIMEOUT_MS : 0),
        );
    }

    async focusApp(
        app: string,
        o?: FocusAppOptions,
    ): Promise<{ appId: string }> {
        // With the agent: its Stop fences this op like its other input.
        const wid = windowIdOf(o?.windowId);
        const r = await this.input(
            'focus_app',
            {
                app,
                ...actorArgs(o),
                ...this.fgSessionArgs(o),
                ...(o?.noLaunch ? { no_launch: true } : {}),
                ...(wid ? { window_id: wid } : {}),
            },
            FOCUS_APP_TIMEOUT_MS,
        );
        return { appId: String(r['resolved_bundle_id'] ?? '') };
    }

    /** fg_session for a helper that restores foreground batches. */
    private fgSessionArgs(o?: { fgSession?: string }): Record<string, unknown> {
        return this.fgRestoreSupported && o?.fgSession
            ? { fg_session: o.fgSession }
            : {};
    }

    async fgRestore(
        session: string,
        o?: FgRestoreOptions,
    ): Promise<ForegroundStep | undefined> {
        if (
            !this.fgRestoreSupported ||
            (o?.keepStage && !this.fgRestoreKeepStageSupported) ||
            !session ||
            this.helper.running === false
        ) {
            return undefined;
        }
        const timeoutMs =
            typeof o?.timeoutMs === 'number' &&
            Number.isFinite(o.timeoutMs) &&
            o.timeoutMs > 0
                ? Math.min(Math.trunc(o.timeoutMs), FG_RESTORE_TIMEOUT_MS)
                : FG_RESTORE_TIMEOUT_MS;
        // Not through input(): it runs after a Stop or non-user teardown abort too
        // (user takeover always stays fenced/user_input-blocked), and it is not
        // agent input.
        // On teardown, callers bound their own wait (ComputerActuatorHandler's
        // restoreFrontSession races against fgRestoreTeardownTimeoutMs, default
        // 500 ms). Give the underlying shared-helper RPC the full
        // FG_RESTORE_TIMEOUT_MS with softTimeout + onlyIfRunning so a queued
        // restore behind a slow in-flight op (e.g. a serialized 2-8 s accessibility
        // op) can finish cleanly and never cold-spawns or SIGKILLs the shared
        // helper, bypassing graceful shutdown or dropping sibling ops / live
        // preview streams. Keep non-teardown at 3 args (no trailing undefined).
        const args: Record<string, unknown> = {
            fg_session: session,
            ...actorArgs(o),
            ...(o?.teardown ? { teardown: true } : {}),
            ...(o?.keepStage ? { keep_stage: true } : {}),
        };
        const r = o?.teardown
            ? await this.helper.call(
                  'fg_restore',
                  args,
                  FG_RESTORE_TIMEOUT_MS,
                  {
                      softTimeout: true,
                      onlyIfRunning: true,
                  },
              )
            : await this.helper.call('fg_restore', args, timeoutMs);
        return r.ok ? foregroundStepOf(r['foreground_step']) : undefined;
    }

    async focused(): Promise<FocusedApp | undefined> {
        const r = await this.helper.call('focused', {}, FOCUSED_TIMEOUT_MS);
        return r.ok
            ? focusedOf(r['focused'] as WireFocusedApp | undefined)
            : undefined;
    }

    /** Read-only foreground app ID from a running helper; never spawns, kills, or throws. */
    async focusedAppIdIfRunning(timeoutMs = 500): Promise<string | undefined> {
        const ms = Math.max(
            1,
            Math.min(FOCUSED_TIMEOUT_MS, Math.floor(timeoutMs)),
        );
        const r = await this.callIfRunning('focused', {}, ms);
        const f = r?.ok ? r['focused'] : undefined;
        if (
            f &&
            typeof f === 'object' &&
            'bundle_id' in f &&
            typeof (f as Record<string, unknown>).bundle_id === 'string'
        ) {
            return (
                ((f as Record<string, unknown>).bundle_id as string).trim() ||
                undefined
            );
        }
        return undefined;
    }

    /** Soft-timeout `clear_abort` on a running helper; never spawns, kills, or throws. */
    async clearStaleAbort(): Promise<boolean> {
        const r = await this.callIfRunning(
            'clear_abort',
            {},
            CLEAR_STALE_ABORT_TIMEOUT_MS,
        );
        return !!r?.ok && r['aborted'] !== true;
    }

    private async callIfRunning(
        op: string,
        args: Record<string, unknown>,
        timeoutMs: number,
    ): Promise<HelperReply | undefined> {
        if (this.helper.running === false) {
            return undefined;
        }
        try {
            return await this.helper.call(op, args, timeoutMs, {
                softTimeout: true,
                onlyIfRunning: true,
            });
        } catch {
            return undefined;
        }
    }

    // ---- background (ComputerBackgroundDriver) ----

    async bindApp(
        app: string,
        o?: BindAppOptions,
    ): Promise<{ appId: string; appName: string; pid: number }> {
        const args: Record<string, unknown> = { app, ...actorArgs(o) };
        if (o?.blockedAppIds?.length) {
            this.assertImplemented(
                'bind_app_blocked_ids',
                'bind_app blockedAppIds',
            );
            args['blocked_bundle_ids'] = [...o.blockedAppIds];
        }
        const r = await this.input('bind_app', args, BIND_APP_TIMEOUT_MS);
        const appId = String(r['resolved_bundle_id'] ?? '');
        return {
            appId,
            appName: String(r['app_name'] ?? appId),
            pid: Number(r['pid'] ?? 0),
        };
    }

    async openFile(
        app: string,
        filePath: string,
        o: OpenFileOptions,
    ): Promise<{
        appId: string;
        appName: string;
        pid: number;
        windowId: number;
        windowTitle: string;
    }> {
        this.assertImplemented(
            'open_file',
            'background file opening (open_file)',
        );
        const args: Record<string, unknown> = {
            app,
            file_path: filePath,
            ...policyArgs(o.policy),
            ...actorArgs(o),
            ...this.bgInputArgs(),
            ...this.bgPermissiveArgs(),
        };
        if (o.blockedAppIds?.length) {
            args['blocked_bundle_ids'] = [...o.blockedAppIds];
        }
        const r = await this.input('open_file', args, BIND_APP_TIMEOUT_MS);
        const rawWid = Number(r['window_id'] ?? 0);
        const windowId =
            Number.isFinite(rawWid) && rawWid > 0 ? Math.trunc(rawWid) : 0;
        return {
            appId: String(r['bundle_id'] ?? ''),
            appName: String(r['name'] ?? ''),
            pid: Number(r['pid'] ?? 0),
            windowId,
            windowTitle: String(r['window_title'] ?? ''),
        };
    }

    async axMenu(
        app: string,
        menuPath: readonly string[],
        o: AxMenuOptions,
    ): Promise<{
        appId: string;
        selected: string;
        path: string[];
        mark?: string;
        checked?: boolean;
    }> {
        this.assertImplemented(
            'ax_menu',
            'background menu-bar invocation (ax_menu)',
        );
        const trimmed = menuPath.map((s) => s.trim());
        const bgArgs = this.bgInputArgs();
        const args: Record<string, unknown> = {
            app,
            menu_path: trimmed,
            ...policyArgs(o.policy),
            ...actorArgs(o),
            ...gateArgs(o, this.profile.forwardReplayMetadata !== false),
            ...bgArgs,
            ...this.bgPermissiveArgs(),
        };
        if (o.blockedAppIds?.length) {
            args['blocked_bundle_ids'] = [...o.blockedAppIds];
        }
        const r = await this.input(
            'ax_menu',
            args,
            AX_ACTION_TIMEOUT_MS + (o.gate ? GATE_EXTRA_TIMEOUT_MS : 0),
        );
        if ('bg_input' in bgArgs) {
            this.noteBgInput('ax_menu', r);
        }
        const rawPath = r['path'];
        const path =
            Array.isArray(rawPath) &&
            rawPath.length > 0 &&
            rawPath.every((x): x is string => typeof x === 'string')
                ? rawPath
                : trimmed;
        const selected =
            typeof r['selected'] === 'string' && r['selected']
                ? r['selected']
                : (path[path.length - 1] ?? '');
        const bundleId =
            typeof r['bundle_id'] === 'string' && r['bundle_id']
                ? r['bundle_id']
                : typeof r['resolved_bundle_id'] === 'string'
                  ? r['resolved_bundle_id']
                  : '';
        const mark =
            typeof r['mark'] === 'string' && r['mark'].length > 0
                ? r['mark']
                : undefined;
        const checked =
            typeof r['checked'] === 'boolean' ? r['checked'] : undefined;
        return {
            appId: bundleId,
            selected,
            path,
            ...(mark !== undefined ? { mark } : {}),
            ...(checked !== undefined ? { checked } : {}),
        };
    }

    async axSnapshot(o: AxSnapshotOptions): Promise<AxSnapshotResult> {
        if (o.includeMenubar) {
            this.assertImplemented(
                'ax_snapshot_menubar',
                'a separate menu bar snapshot (include_menubar)',
            );
        }
        const args: Record<string, unknown> = {
            app: o.appId,
            ...(o.includeMenubar === true ? { include_menubar: true } : {}),
            ...policyArgs(o.policy),
            ...actorArgs(o),
        };
        if (o.windowId !== undefined) {
            args['window_id'] = o.windowId;
        }
        if (o.interactiveOnly) {
            args['interactive_only'] = true;
        }
        if (o.maxDepth !== undefined) {
            args['max_depth'] = o.maxDepth;
        }
        if (o.maxNodes !== undefined) {
            args['max_nodes'] = o.maxNodes;
        }
        if (o.aliasRefs?.length) {
            args['alias_refs'] = o.aliasRefs.slice(0, 4096);
        }
        if (o.pinBaseline) {
            args['pin_baseline'] = true;
        }
        Object.assign(args, this.bgPermissiveArgs());
        const r = await this.input('ax_snapshot', args, AX_SNAPSHOT_TIMEOUT_MS);
        const snap: AxSnapshotResult = {
            text: String(r['text'] ?? ''),
            epoch: Number(r['epoch'] ?? 0),
            nodeCount: Number(r['node_count'] ?? 0),
            truncated: r['truncated'] === true,
        };
        if (r['window']) {
            snap.targetWindow = windowOf(r['window']);
        }
        if (typeof r['bundle_id'] === 'string' && r['bundle_id']) {
            snap.appId = r['bundle_id'];
        }
        // P0-3B: only an answer for exactly the refs sent (else no diff).
        const al = r['aliases'];
        if (
            o.aliasRefs?.length &&
            Array.isArray(al) &&
            al.length === Math.min(o.aliasRefs.length, 4096) &&
            al.every(
                (x): x is string => typeof x === 'string' && x.length <= 64,
            )
        ) {
            snap.aliases = al;
        }
        return snap;
    }

    axPress(ref: string, o: DriverCallOptions): Promise<ElementActionResult> {
        return this.element(
            'ax_press',
            { ref, ...this.bgInputArgs(), ...this.bgPermissiveArgs() },
            o,
        );
    }

    /** Whether background input is currently enabled and not degraded. */
    private bgInputEnabled(): boolean {
        return this.opts.bgInput?.() === true && !this.bgInputDegraded;
    }

    /** `bg_input: true` while the flag is on and the bridge isn't degraded. */
    private bgInputArgs(): Record<string, unknown> {
        return this.bgInputEnabled() ? { bg_input: true } : {};
    }

    /** `bg_permissive: true` only while the permissive flag is on (else omitted). */
    private bgPermissiveArgs(): Record<string, unknown> {
        return this.opts.bgPermissive?.() === true
            ? { bg_permissive: true }
            : {};
    }

    /** Logs how a background-input-eligible op acted (codes only). */
    private noteBgInput(op: string, r: Record<string, unknown>): void {
        const viaOf = (k: string): unknown =>
            (r[k] as Record<string, unknown> | undefined)?.via;
        const vias = [
            viaOf('pressed'),
            viaOf('selected'),
            viaOf('scrolled'),
            viaOf('typed'),
            viaOf('confirmed'),
            viaOf('keyed'),
        ];
        for (const v of vias) {
            if (
                v === 'background_click' ||
                v === 'background_scroll' ||
                v === 'background_type' ||
                v === 'background_return' ||
                v === 'background_key'
            ) {
                this.opts.log?.(`[ComputerUse] ${op} via ${v}`);
            }
        }
        const ff = r['focused_first'];
        if (
            ff === 'true' ||
            ff === 'already' ||
            ff === 'late' ||
            ff === 'refused'
        ) {
            this.opts.log?.(`[ComputerUse] ${op} focused_first=${ff}`);
        }
        const se = r['bg_side_effect'];
        if (typeof se === 'string') {
            this.opts.log?.(
                `[ComputerUse] ${op} bg_side_effect=${se.replace(/[^a-z_:]/g, '').slice(0, 40)}`,
            );
        }
        const d = r['bg_degraded'];
        if (typeof d === 'string' && !this.bgInputDegraded) {
            this.bgInputDegraded = true;
            this.opts.log?.(
                `[ComputerUse] background input degraded for this session (${d.replace(/[^a-z_:]/g, '').slice(0, 40)})`,
            );
            for (const l of [...this.capabilityListeners]) {
                l();
            }
        }
    }

    async flushBgPointerBatch(
        o: FlushBgPointerBatchOptions,
    ): Promise<FlushBgPointerBatchResult> {
        this.assertImplemented(
            'bg_pointer_batch_flush',
            'background pointer batch flush',
        );
        const args: Record<string, unknown> = {
            bg_input: true,
            ...actorArgs(o),
            ...(o.appId ? { app: o.appId } : {}),
            ...(o.windowId && o.windowId > 0 ? { window_id: o.windowId } : {}),
            ...(o.discard ? { discard: true } : {}),
        };
        const r = await this.helper.call(
            'bg_pointer_batch_flush',
            args,
            AX_ACTION_TIMEOUT_MS,
        );
        if (!r.ok) {
            if (typeof r['bg_degraded'] === 'string') {
                this.noteBgInput('bg_pointer_batch_flush', r);
            }
            rethrowBgFallbackError(failure(r));
        }
        this.noteBgInput('bg_pointer_batch_flush', r);
        const flushed = r['flushed'] === true;
        const bgLanded = r['bg_landed'] === true;
        const occludedSourceFrozen =
            flushed && !bgLanded && r['occluded_source_frozen'] === true;
        const bgAmbiguous = r['bg_ambiguous'] === true || occludedSourceFrozen;
        if (flushed) {
            const t = r['timing'] as Record<string, unknown> | undefined;
            this.opts.log?.(
                `[ComputerUse] bg_first_timing route=${bgAmbiguous ? 'bg_ambiguous' : 'bg_batch_flush'} op=batch op_count=${String(r['op_count'] ?? 0)} diff_px=${String(r['diff_pixels'] ?? -1)} noise_px=${String(r['noise_pixels'] ?? 0)} verify_ms=${String(t?.['verify_ms'] ?? 0)}` +
                    (occludedSourceFrozen ? ' occluded_source_frozen=true' : ''),
            );
        }
        return {
            flushed,
            bgAmbiguous,
            ...(occludedSourceFrozen ? { occludedSourceFrozen: true } : {}),
            repeatSuppressed: r['repeat_suppressed'] === true,
            ...(r['bg_landed'] === false ? { bgLanded: false } : {}),
        };
    }

    async axSetValue(
        ref: string,
        text: string,
        o: AxSetValueOptions,
    ): Promise<ElementActionResult> {
        const confirm = o.confirm === true;
        if (
            this.profile.requireLiveProbeCaps &&
            confirm &&
            (!this.bgInputEnabled() || !this.bgKeysSupported)
        ) {
            // Checked before the value is written: a set without its confirm would
            // leave the app half way.
            const degraded = this.bgInputDegraded;
            throw new ComputerDriverError(
                'ACTION_FAILED',
                'ACTION_FAILED: confirming a value after setting it (confirm) is not supported by this desktop helper, so this action was not performed.',
                {
                    reason: 'ACTION_NOT_SUPPORTED',
                    unsupported: {
                        reason: degraded ? 'BRIDGE_DEGRADED' : 'NO_AX_ACTION',
                        fallback: 'NONE',
                        code: degraded ? 'degraded' : 'bg_input_unavailable',
                        ref,
                    },
                },
            );
        }
        return this.element(
            'ax_set_value',
            {
                ref,
                text,
                confirm,
                // With the flag the helper focuses the field first (focus-first),
                // may fall back to background typing when AXValue writes are ignored,
                // and a confirm without AXConfirm may use a background Return. Profiles
                // enforcing live-probe caps forward bg_input only when confirm is true.
                ...(!this.profile.requireLiveProbeCaps || confirm
                    ? this.bgInputArgs()
                    : {}),
                ...this.bgPermissiveArgs(),
            },
            o,
        );
    }

    axSelect(ref: string, o: DriverCallOptions): Promise<ElementActionResult> {
        return this.element(
            'ax_select',
            { ref, ...this.bgInputArgs(), ...this.bgPermissiveArgs() },
            o,
        );
    }

    /**
     * Read-only (helper resolve_app): never launches or activates. Undefined
     * when no app matches; throws when the helper couldn't answer (e.g. a
     * timeout), which is not a verdict on the app.
     */
    async resolveApp(app: string): Promise<string | undefined> {
        if (this.isUnimplemented('resolve_app')) {
            const key = normalizeAppId(app);
            return key
                ? (this.resolvedAppAliases.get(key) ??
                      this.profile.staticAppAliases?.get(key))
                : undefined;
        }
        const r = await this.helper.call(
            'resolve_app',
            { app },
            RESOLVE_APP_TIMEOUT_MS,
        );
        if (!r.ok) {
            if (r['error_code'] === 'APP_NOT_FOUND') {
                return undefined;
            }
            throw failure(r);
        }
        const id = r['bundle_id'];
        return typeof id === 'string' && id ? id : undefined;
    }

    /**
     * Read-only pre-consent batch app lookup (helper `resolve_apps`): never
     * launches, activates, binds, locks, or exposes window titles/paths/PIDs.
     */
    async resolveApps(
        apps: readonly string[],
        o?: ResolveAppsOptions,
    ): Promise<{
        resolvedApps: ResolvedAppRow[];
        runningCandidates: RunningCandidateRow[];
    }> {
        this.assertImplemented(
            'resolve_apps',
            'batch app resolution (resolve_apps)',
        );
        const blocked = (o?.blockedAppIds ?? []).filter(
            (b) => typeof b === 'string' && b.length > 0,
        );
        const r = await this.helper.call(
            'resolve_apps',
            {
                apps: [...apps],
                ...(blocked.length > 0 ? { blocked_bundle_ids: blocked } : {}),
                ...(o?.includeRunningCandidates
                    ? { include_running_candidates: true }
                    : {}),
                ...(o?.consentedBundleIds && o.consentedBundleIds.length > 0
                    ? { consented_bundle_ids: [...o.consentedBundleIds] }
                    : {}),
            },
            RESOLVE_APP_TIMEOUT_MS,
        );
        if (!r.ok) {
            throw failure(r);
        }
        const rawResolved = Array.isArray(r['resolved_apps'])
            ? r['resolved_apps']
            : [];
        const parseStatus = (s: unknown): ResolveAppStatus => {
            switch (s) {
                case 'found':
                case 'not_found':
                case 'denied':
                case 'blocked_by_user':
                case 'hosted_by_denied':
                    return s;
                default:
                    return 'not_found';
            }
        };
        const resolvedApps: ResolvedAppRow[] = apps.map((query, i) => {
            const row =
                i < rawResolved.length &&
                typeof rawResolved[i] === 'object' &&
                rawResolved[i] !== null
                    ? (rawResolved[i] as Record<string, unknown>)
                    : undefined;
            if (!row) {
                return {
                    query,
                    status: 'not_found',
                    bundleId: '',
                    appName: '',
                };
            }
            const status = parseStatus(row['status']);
            if (status === 'not_found') {
                return {
                    query,
                    status: 'not_found',
                    bundleId: '',
                    appName: '',
                };
            }
            const bundleId =
                typeof row['bundle_id'] === 'string'
                    ? row['bundle_id'].slice(0, 256)
                    : '';
            const appName =
                typeof row['app_name'] === 'string'
                    ? row['app_name'].slice(0, 256)
                    : '';
            return { query, status, bundleId, appName };
        });
        const hasNotFound = resolvedApps.some((x) => x.status === 'not_found');
        const runningCandidates: RunningCandidateRow[] = [];
        if (hasNotFound && Array.isArray(r['running_candidates'])) {
            const seen = new Set<string>();
            for (const item of r['running_candidates']) {
                if (runningCandidates.length >= 5) {
                    break;
                }
                if (typeof item !== 'object' || item === null) {
                    continue;
                }
                const rec = item as Record<string, unknown>;
                const bundleId =
                    typeof rec['bundle_id'] === 'string'
                        ? rec['bundle_id'].trim().slice(0, 256)
                        : '';
                const appName =
                    typeof rec['app_name'] === 'string'
                        ? rec['app_name'].trim().slice(0, 256)
                        : '';
                if (!bundleId || !appName) {
                    continue;
                }
                const key = appIdKey(bundleId);
                if (seen.has(key)) {
                    continue;
                }
                seen.add(key);
                runningCandidates.push({ bundleId, appName });
            }
        }
        return { resolvedApps, runningCandidates };
    }

    /**
     * Read-only (helper code_identity): the signing identity of an app named
     * by bundle id or display name; never launches or activates it, and reads
     * only bundles in standard locations (no file-access prompt). Undefined
     * when no app matches; throws when the helper couldn't answer.
     */
    async codeIdentity(
        app: string,
        o: CodeIdentityOptions = {},
    ): Promise<CodeIdentity | undefined> {
        this.assertImplemented(
            'code_identity',
            'code signing identity (code_identity)',
        );
        const callOpts: HelperCallOptions = {};
        if (o.softTimeout) {
            callOpts.softTimeout = true;
        }
        if (o.onlyIfRunning) {
            callOpts.onlyIfRunning = true;
        }
        const r = await this.helper.call(
            'code_identity',
            o.icon ? { app, icon: true } : { app },
            o.softTimeout
                ? ICON_CODE_IDENTITY_TIMEOUT_MS
                : CODE_IDENTITY_TIMEOUT_MS,
            callOpts.softTimeout || callOpts.onlyIfRunning
                ? callOpts
                : undefined,
        );
        if (!r.ok) {
            if (r['error_code'] === 'APP_NOT_FOUND') {
                return undefined;
            }
            throw failure(r);
        }
        const id = codeIdentityOf(r);
        if (!id) {
            throw new ComputerDriverError(
                'ACTION_FAILED',
                'code_identity returned no bundle id',
            );
        }
        return id;
    }

    /**
     * Read-only display icon + signing metadata lookup. Delegates verbatim to
     * {@link codeIdentity} when supported; otherwise calls the helper's
     * dedicated `app_icon` op with `{softTimeout: true}` (never launches,
     * prompts, or updates preview targets; returns `undefined` for invalid,
     * missing, denied, or malformed replies).
     */
    async appIcon(
        app: string,
        o: CodeIdentityOptions = {},
    ): Promise<CodeIdentity | WindowsAppIconIdentity | undefined> {
        if (this.supportsCodeIdentity) {
            return this.codeIdentity(app, o);
        }
        if (!isValidAppIconBundleId(app)) {
            return undefined;
        }
        const callOpts: HelperCallOptions = { softTimeout: true };
        if (o.onlyIfRunning) {
            callOpts.onlyIfRunning = true;
        }
        const r = await this.helper.call(
            'app_icon',
            { app },
            o.softTimeout
                ? ICON_CODE_IDENTITY_TIMEOUT_MS
                : CODE_IDENTITY_TIMEOUT_MS,
            callOpts,
        );
        if (!r.ok) {
            if (
                r.error_code === 'APP_NOT_FOUND' ||
                r.error_code === 'APP_DENIED' ||
                r['reason'] === 'APP_NOT_FOUND' ||
                r['reason'] === 'APP_DENIED'
            ) {
                return undefined;
            }
            throw failure(r);
        }
        return windowsAppIconOf(r);
    }

    async clickRef(
        ref: string,
        o: ClickRefOptions,
    ): Promise<ElementActionResult> {
        if (o.backgroundOnly === true) {
            throw new ComputerDriverError(
                'ACTION_FAILED',
                'ACTION_FAILED: background click_ref unavailable (requires foreground); try accessibility actions or a distinct background route.',
                {
                    reason: 'ACTION_NOT_SUPPORTED',
                    unsupported: {
                        reason: 'NO_AX_ACTION',
                        fallback: 'FOREGROUND_STEP',
                        code: 'bg_input_unavailable',
                        ref,
                    },
                },
            );
        }
        if (
            this.profile.requireLiveProbeCaps &&
            !this.foregroundStepSupported
        ) {
            throw new ComputerDriverError(
                'ACTION_FAILED',
                'ACTION_FAILED: click_ref is not supported by this desktop helper, so this action was not performed.',
                { reason: 'ACTION_NOT_SUPPORTED' },
            );
        }
        if (!o.restoreFront) {
            return this.element(
                'click_ref',
                { ref, ...this.fgSessionArgs(o) },
                o,
                CLICK_REF_TIMEOUT_MS,
            );
        }
        // The consented foreground step: the helper brings the user's front
        // app back afterwards when that is safe (+ the restore's 450 ms).
        let step: Record<string, unknown> | undefined;
        const t = await this.element(
            'click_ref',
            { ref, restore_front: true },
            o,
            CLICK_REF_TIMEOUT_MS + 1000,
            (r) => {
                step = r;
            },
        );
        const fs = foregroundStepOf(step?.['foreground_step']);
        if (fs) {
            t.foregroundStep = fs;
        }
        return t;
    }

    /**
     * AX_KEY: a background key combo to a snapshot element (`ref`) or bound app
     * window (`o.app`, optional `o.windowId`); see bgInputArgs / bgPermissiveArgs.
     */
    async axKey(
        ref: string,
        keys: string,
        o: AxKeyOptions,
    ): Promise<ElementActionResult> {
        if (
            this.profile.requireLiveProbeCaps &&
            (!this.bgInputEnabled() || !this.bgKeysSupported)
        ) {
            const degraded = this.bgInputDegraded;
            throw new ComputerDriverError(
                'ACTION_FAILED',
                'ACTION_FAILED: background ax_key is not supported by this desktop helper, so this action was not performed.',
                {
                    reason: 'ACTION_NOT_SUPPORTED',
                    unsupported: {
                        reason: degraded ? 'BRIDGE_DEGRADED' : 'NO_AX_ACTION',
                        fallback: ref ? 'FOREGROUND_STEP' : 'NONE',
                        code: degraded ? 'degraded' : 'bg_input_unavailable',
                        ref,
                    },
                },
            );
        }
        const args: Record<string, unknown> = {
            keys,
            ...this.bgInputArgs(),
            ...this.bgPermissiveArgs(),
        };
        if (ref) {
            args['ref'] = ref;
        }
        if (o.app) {
            args['app'] = o.app;
        }
        if (o.windowId !== undefined && o.windowId !== 0) {
            args['window_id'] = o.windowId;
        }
        return this.element('ax_key', args, o);
    }

    /**
     * AX_TYPE: background Unicode typing into a snapshot element (`ref`) or
     * window (`app`, optional `windowId`); see bgInputArgs.
     */
    async axType(
        text: string,
        o: AxTypeOptions,
    ): Promise<ElementActionResult> {
        if (
            this.profile.requireLiveProbeCaps &&
            (!this.bgInputEnabled() || !this.bgTypeSupported)
        ) {
            const degraded = this.bgInputDegraded;
            throw new ComputerDriverError(
                'ACTION_FAILED',
                'ACTION_FAILED: background ax_type is not supported by this desktop helper, so this action was not performed.',
                {
                    reason: 'ACTION_NOT_SUPPORTED',
                    unsupported: {
                        reason: degraded ? 'BRIDGE_DEGRADED' : 'NO_AX_ACTION',
                        fallback: 'NONE',
                        code: degraded ? 'degraded' : 'bg_input_unavailable',
                        ref: o.ref ?? '',
                    },
                },
            );
        }
        const args: Record<string, unknown> = {
            text,
            ...this.bgInputArgs(),
            ...this.bgPermissiveArgs(),
        };
        if (o.ref) {
            args['ref'] = o.ref;
        }
        if (o.app) {
            args['app'] = o.app;
        }
        if (o.windowId !== undefined && o.windowId !== 0) {
            args['window_id'] = o.windowId;
        }
        return this.element('ax_type', args, o, axTypeTimeoutMs(text));
    }

    axScroll(
        ref: string,
        delta: AxScrollDelta,
        o: DriverCallOptions,
    ): Promise<ElementActionResult> {
        return this.element(
            'ax_scroll',
            {
                ref,
                dx: delta.deltaXLines,
                dy: delta.deltaYLines,
                ...this.bgInputArgs(),
                ...this.bgPermissiveArgs(),
            },
            o,
        );
    }

    async windowScreenshot(
        o: WindowScreenshotOptions,
    ): Promise<WindowScreenshotResult> {
        const args: Record<string, unknown> = {
            app: o.appId,
            max_long_edge_px: o.maxLongEdgePx,
            ...policyArgs(o.policy),
            ...actorArgs(o),
        };
        if (o.windowId !== undefined) {
            args['window_id'] = o.windowId;
        }
        const r = await this.input(
            'window_screenshot',
            args,
            WINDOW_CAPTURE_TIMEOUT_MS,
        );
        const shot: WindowScreenshotResult = {
            png: new Uint8Array(
                Buffer.from(String(r['png_b64'] ?? ''), 'base64'),
            ),
            widthPx: Number(r['width_px'] ?? 0),
            heightPx: Number(r['height_px'] ?? 0),
            targetWindow: windowOf(r['window']),
        };
        const pages = browserPagesOf(r['browser_pages']);
        if (pages) {
            shot.browserPages = pages;
        }
        if (typeof r['bundle_id'] === 'string' && r['bundle_id']) {
            shot.appId = r['bundle_id'];
        }
        if (
            r['occluded_source_frozen'] === true &&
            r['window_occluded_100pct'] === true
        ) {
            const rawPct = r['occluded_pct'];
            const occludedPct =
                typeof rawPct === 'number' && Number.isFinite(rawPct)
                    ? Math.max(0, Math.min(100, Math.round(rawPct)))
                    : 100;
            const rawFps = r['content_fps'];
            const contentFps =
                typeof rawFps === 'number' &&
                Number.isFinite(rawFps) &&
                rawFps >= 0
                    ? rawFps
                    : undefined;
            const rawReason = r['occluded_freeze_reason'];
            const reason =
                typeof rawReason === 'string' && rawReason.length > 0
                    ? rawReason.slice(0, 64)
                    : undefined;
            shot.occludedFreeze = {
                windowOccluded100Pct: occludedPct >= 100,
                occludedPct,
                ...(contentFps !== undefined ? { contentFps } : {}),
                occludedSourceFrozen: true,
                ...(reason ? { reason } : {}),
            };
        }
        return shot;
    }

    // ---- fence, arming, events ----

    /** True while the helper runs agents concurrently (from the last probe). */
    multiAgent(): boolean {
        return this.agentQueues;
    }

    abort(o?: { actorId?: string }): void {
        // A helper that isn't running has no op to stop and no fence to keep:
        // Layer 2 fences paused and stopped agents itself and fences a helper
        // again when it (re)starts. Never start one just to abort.
        if (this.helper.running === false) {
            return;
        }
        // Out of band in the helper: also stops an op that is already running.
        // Profiles without agent_queues send {} to fence everything.
        void this.helper.call(
            'abort',
            this.isUnimplemented('agent_queues') ? {} : actorArgs(actorOf(o)),
        );
    }

    async clearAbort(o?: { actorId?: string }): Promise<void> {
        // A helper that isn't running starts unfenced.
        if (this.helper.running === false) {
            return;
        }
        // Queues behind the running helper op (that agent's, with an actor).
        await this.helper.call(
            'clear_abort',
            this.isUnimplemented('agent_queues') ? {} : actorArgs(actorOf(o)),
        );
    }

    setTakeoverArmed(armed: boolean): void {
        // A helper that isn't running starts disarmed; arming starts it.
        if (!armed && this.helper.running === false) {
            return;
        }
        void this.helper.call('arm_takeover', { armed });
    }

    onUserInput(listener: (ev: UserInputEvent) => void): () => void {
        this.inputListeners.add(listener);
        return () => {
            this.inputListeners.delete(listener);
        };
    }

    onExecutorEvent(listener: (ev: DriverExecutorEvent) => void): () => void {
        this.executorListeners.add(listener);
        return () => {
            this.executorListeners.delete(listener);
        };
    }

    onWindowBoundsChange(listener: (ev: WindowBoundsEvent) => void): () => void {
        this.windowBoundsListeners.add(listener);
        return () => {
            this.windowBoundsListeners.delete(listener);
        };
    }

    private emitExecutor(e: DriverExecutorEvent): void {
        for (const l of [...this.executorListeners]) {
            l(e);
        }
    }

    /**
     * P0-1B fail closed: non-click pointer ops and element ops outside
     * {@link GATED_ELEMENT_OPS} must never run unchecked when gated.
     */
    private assertNoGate(o: { gate?: GateDirective }): void {
        if (o.gate) {
            throw new ComputerDriverError(
                'ACTION_FAILED',
                'ACTION_FAILED: the desktop helper does not support sensitive-action confirmation for this action, so this action was not performed.',
                { reason: 'GATE_UNSUPPORTED' },
            );
        }
    }

    /**
     * Whether the running helper honors the gate: known from the last live
     * probe; if not, asks the (now started) helper once more. Updates only
     * `gateSupported` and `passiveShotSupport` (never `applyLiveProbe`, because
     * this probe omits `{bgInput: true}`).
     */
    private async ensureGate(): Promise<boolean> {
        if (!this.gateSupported) {
            try {
                const p = await this.helper.probe();
                this.gateSupported = windowIdOf(p.sensitive_gate) >= 1;
                this.notePassiveShotProbe(p);
            } catch {
                return false;
            }
        }
        return this.gateSupported;
    }

    /** An AX action on a ref: resolves with the element's app and frame. */
    private async element(
        op: string,
        args: Record<string, unknown>,
        o: DriverCallOptions,
        timeoutMs = AX_ACTION_TIMEOUT_MS,
        raw?: (r: HelperReply) => void,
    ): Promise<ElementActionResult> {
        if (!GATED_ELEMENT_OPS.has(op)) {
            this.assertNoGate(o);
        }
        let r: HelperReply;
        try {
            r = await this.input(
                op,
                {
                    ...args,
                    ...policyArgs(o.policy),
                    ...actorArgs(o),
                    ...gateArgs(
                        o,
                        this.profile.forwardReplayMetadata !== false,
                    ),
                },
                timeoutMs + (o.gate ? GATE_EXTRA_TIMEOUT_MS : 0),
            );
        } catch (err) {
            if (
                'bg_input' in args &&
                err instanceof ComputerDriverError &&
                isBgSkyLightFallbackFailedError(err)
            ) {
                rethrowBgFallbackError(err);
            }
            throw err;
        }
        raw?.(r);
        if ('bg_input' in args) {
            this.noteBgInput(op, r);
        }
        const t: ElementActionResult = { appId: String(r['bundle_id'] ?? '') };
        const b = boundsOf(r['bounds']);
        if (b) {
            t.bounds = b;
        }
        // The element's window frame at action time (display only: Layer 2
        // places an agent's visual hint in it, #1456).
        const w = boundsOf(r['window_bounds']);
        if (w && w.width > 0 && w.height > 0) {
            t.windowBounds = w;
        }
        if (op !== 'click_ref') {
            if (r['bg_ambiguous'] === true) {
                t.bgAmbiguous = true;
            }
            if (r['repeat_suppressed'] === true) {
                t.repeatSuppressed = true;
            }
        }
        return t;
    }

    private async input(
        op: string,
        args: Record<string, unknown>,
        timeoutMs: number,
    ): Promise<HelperReply> {
        if (
            (args['gate'] === true || 'expect_fingerprint' in args) &&
            !(await this.ensureGate())
        ) {
            // P0-1B fail closed: a helper that doesn't know the gate would ignore
            // it and run the op unchecked.
            throw new ComputerDriverError(
                'ACTION_FAILED',
                'ACTION_FAILED: the AGY Hub desktop helper is too old to check sensitive actions, so this action was not performed; update the AGY Hub.',
                { reason: 'GATE_UNSUPPORTED' },
            );
        }
        const r = await this.helper.call(op, args, timeoutMs);
        if (!r.ok) {
            if ('bg_input' in args && typeof r['bg_degraded'] === 'string') {
                this.noteBgInput(op, r);
            }
            this.noteFinalCaptureRefusal(args, r);
            throw failure(r);
        }
        if ('gated' in r) {
            // P0-1B: the helper's gate stopped the op; it did not run. Only a call
            // that asked for the gate can get this answer.
            const g = args['gate'] === true ? gatedOf(r['gated']) : undefined;
            if (!g) {
                throw new ComputerDriverError(
                    'ACTION_FAILED',
                    'ACTION_FAILED: the desktop helper answered an unexpected confirmation request',
                );
            }
            if (g.secureField) {
                this.recordFinalCaptureSuppression(
                    args,
                    g.bundleId,
                    !g.bundleId.trim(),
                );
            }
            throw new ComputerGatedError(
                g,
                typeof r['fg_session_opened'] === 'boolean'
                    ? { fgSessionOpened: r['fg_session_opened'] }
                    : undefined,
            );
        }
        this.recordResolvedAppAlias(
            args['app'],
            r['resolved_bundle_id'] ?? r['bundle_id'],
        );
        this.previewTracker.record(op, args, r);
        return r;
    }

    // ---- preview targets (P3) ----

    /** The preview targets, most recent first. */
    previewTargets(): PreviewTarget[] {
        return this.previewTracker.list();
    }

    /** Called whenever the targets change. */
    onPreviewTargets(listener: () => void): () => void {
        return this.previewTracker.onChange(listener);
    }

    /** Previews a just-bound app's window (recorded as a bind_app target). */
    notePreviewTarget(appId: string, o: NotePreviewTargetOptions): void {
        this.previewTracker.noteBoundApp(appId, o);
    }

    /** Forgets an agent's targets (its lease ended or it was stopped). */
    forgetPreviewTargets(actorId: string): void {
        this.suppressedFinalCaptures.delete(actorId);
        this.previewTracker.forget(actorId);
    }

    /**
     * Immediately forgets any window preview targets whose bundle ID is in
     * `revokedBundles` (matched case-insensitively) and prunes revoked bundle
     * IDs from remaining target `allowed_bundle_ids` (dropping targets left with
     * zero allowed apps). When `options.excludeActorIds` is supplied (for
     * example on `Always -> Ask` downgrade, where live in-flight agents keep
     * their active `app_lock` shield while non-live targets are revoked),
     * targets belonging to those actors are left intact.
     */
    forgetPreviewTargetsForBundles(
        revokedBundles: ReadonlySet<string>,
        options?: ForgetPreviewTargetsOptions,
    ): boolean {
        return this.previewTracker.forgetForBundles(revokedBundles, options);
    }

    /** Cached capability state for `window_screenshot` with `passive: true`. */
    passiveWindowScreenshotState(): PassiveWindowScreenshotState {
        return this.disposed ? 'unsupported' : this.passiveShotSupport;
    }

    /**
     * Verifies that the running helper advertises `passive_window_screenshot >= 1`,
     * probing once via a non-killing soft timeout when not yet known from a live
     * `describe()` / `prewarm()`. Fails closed so older helpers never receive an
     * ignored `passive: true` flag.
     */
    ensurePassiveWindowScreenshot(timeoutMs = 1500): Promise<boolean> {
        if (this.disposed || this.passiveShotSupport === 'unsupported') {
            return Promise.resolve(false);
        }
        if (this.passiveShotSupport === 'supported') {
            return Promise.resolve(true);
        }
        if (this.helper.running === false) {
            return Promise.resolve(false);
        }
        if (this.passiveShotProbeInFlight) {
            return this.passiveShotProbeInFlight;
        }
        const boundedMs = Math.max(1, Math.min(2500, Math.floor(timeoutMs)));
        const task = this.callIfRunning('probe', {}, boundedMs)
            .then((r) => {
                if (
                    !r?.ok ||
                    this.disposed ||
                    this.passiveShotProbeInFlight !== task
                ) {
                    return false;
                }
                this.notePassiveShotProbe(r);
                return this.passiveShotSupport === 'supported';
            })
            .finally(() => {
                if (this.passiveShotProbeInFlight === task) {
                    this.passiveShotProbeInFlight = null;
                }
            });
        this.passiveShotProbeInFlight = task;
        return task;
    }

    private notePassiveShotProbe(p: Record<string, unknown>): void {
        this.passiveShotSupport =
            windowIdOf(p.passive_window_screenshot) >= 1
                ? 'supported'
                : 'unsupported';
    }

    /**
     * Whether `actorId` hit a privacy/security refusal (secure field, protected
     * window, elevated target, denied app, blocked URL, or locked screen) on
     * `appId` during its current lease, suppressing passive post-control final
     * screenshot capture for that app.
     */
    isFinalCaptureSuppressed(actorId: string, appId: string): boolean {
        const key = normalizeAppId(appId);
        if (!actorId || !key) {
            return false;
        }
        const set = this.suppressedFinalCaptures.get(actorId);
        return (
            !!set && (set.has(SUPPRESS_ALL_FINAL_CAPTURES) || set.has(key))
        );
    }

    private recordResolvedAppAlias(rawApp: unknown, resolvedApp: unknown): void {
        if (
            !this.isUnimplemented('resolve_app') ||
            typeof resolvedApp !== 'string'
        ) {
            return;
        }
        const canonical = normalizeAppId(resolvedApp);
        if (!canonical || !canonical.includes('.')) {
            return;
        }
        const put = (alias: string): void => {
            if (!alias || alias === canonical) {
                return;
            }
            this.resolvedAppAliases.delete(alias);
            this.resolvedAppAliases.set(alias, canonical);
            while (this.resolvedAppAliases.size > MAX_RESOLVED_APP_ALIASES) {
                const oldest = this.resolvedAppAliases.keys().next().value;
                if (oldest === undefined) {
                    break;
                }
                this.resolvedAppAliases.delete(oldest);
            }
        };
        if (typeof rawApp === 'string') {
            put(normalizeAppId(rawApp));
        }
        if (hasExecutableSuffix(canonical)) {
            put(stripExecutableSuffix(canonical));
        }
    }

    private resolveSuppressedApp(raw: unknown): {
        raw: string;
        canonical?: string;
        fromAlias: boolean;
    } {
        const lower = typeof raw === 'string' ? normalizeAppId(raw) : '';
        if (!lower) {
            return { raw: '', fromAlias: false };
        }
        const aliased = this.resolvedAppAliases.get(lower);
        if (aliased && this.profile.isCanonicalAppId(aliased)) {
            return { raw: lower, canonical: aliased, fromAlias: true };
        }
        if (this.profile.isCanonicalAppId(lower)) {
            return { raw: lower, canonical: lower, fromAlias: false };
        }
        return { raw: lower, fromAlias: false };
    }

    private recordFinalCaptureSuppression(
        args: Record<string, unknown>,
        repliedApp: unknown,
        forceAll = false,
    ): void {
        const rawActor = args['actor'];
        const actorId =
            rawActor !== null &&
            typeof rawActor === 'object' &&
            'id' in rawActor &&
            typeof (rawActor as Record<string, unknown>).id === 'string'
                ? ((rawActor as Record<string, unknown>).id as string)
                : '';
        if (!actorId) {
            return;
        }
        let set = this.suppressedFinalCaptures.get(actorId);
        const add = (id: string | undefined): void => {
            if (!id) {
                return;
            }
            if (!set) {
                set = new Set<string>();
                this.suppressedFinalCaptures.set(actorId, set);
            }
            set.add(id);
        };
        const rep = this.resolveSuppressedApp(repliedApp);
        const req = this.resolveSuppressedApp(args['app']);
        add(rep.raw);
        add(rep.canonical);
        add(req.raw);
        add(req.canonical);
        // Error replies may omit bundle_id; fail closed for the rest of this
        // actor's lease (including later-tracked windows) unless the reply carries
        // a canonical app ID or the request maps to a known alias or an
        // already-tracked canonical app.
        let trackedReq = !!req.canonical && req.fromAlias;
        if (!trackedReq && req.canonical) {
            for (const t of this.previewTracker.values()) {
                if (
                    t.actorId === actorId &&
                    t.mode === 'window' &&
                    normalizeAppId(t.appId) === req.canonical
                ) {
                    trackedReq = true;
                    break;
                }
            }
        }
        if (forceAll || (!rep.canonical && !trackedReq)) {
            add(SUPPRESS_ALL_FINAL_CAPTURES);
        }
    }

    private noteFinalCaptureRefusal(
        args: Record<string, unknown>,
        r: HelperReply,
    ): void {
        const code = typeof r.error_code === 'string' ? r.error_code : '';
        const reason = typeof r['reason'] === 'string' ? r['reason'] : '';
        const unsupported =
            r['unsupported'] && typeof r['unsupported'] === 'object'
                ? (r['unsupported'] as Record<string, unknown>)['reason']
                : undefined;
        const suppress =
            reason === 'SECURE_FIELD_REFUSED' ||
            reason === 'WINDOW_PROTECTED' ||
            reason === 'TARGET_ELEVATED' ||
            unsupported === 'SECURE_FIELD' ||
            code === 'WINDOW_PROTECTED' ||
            code === 'APP_DENIED' ||
            code === 'APP_NOT_ALLOWED' ||
            code === 'URL_BLOCKED' ||
            code === 'URL_UNREADABLE' ||
            code === 'SCREEN_LOCKED';
        if (!suppress) {
            return;
        }
        this.recordFinalCaptureSuppression(
            args,
            r['bundle_id'],
            code === 'SCREEN_LOCKED',
        );
    }
}
