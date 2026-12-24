/**
 * @fileoverview Unified Route-1 un-occlusion escalation policy for
 * `E1_SOURCE_OCCLUDED_FROZEN`.
 *
 * Keeps Layer 2 (`src/computerActuator`) decoupled from `src/desktopHost` via a
 * narrow structural input contract (`OccludedFreezeHealthInput`) and enforces
 * zero app-name/bundle-ID hardcoding:
 * - Escalates to foreground stage ONLY when a live stream has a confirmed,
 *   unexpired `E1_SOURCE_OCCLUDED_FROZEN` latch at `occPct === 100`, the action
 *   did not complete as a pure semantic AX operation, foreground stage is
 *   allowed, and the target is not already foreground.
 * - Never triggers on healthy occluded apps, partially visible windows
 *   (`occPct < 100`), missing/non-finite `occPct`, recycled `CGWindowID`s from
 *   another bundle, or sibling windows of the same bundle.
 */
import { normalizeAppId } from '../computer/appIdCodec';

/**
 * Fail-safe maximum age (ms) of an `E1_SOURCE_OCCLUDED_FROZEN` latch without a
 * renewal event (helper renews every 10 s during ongoing frozen write ops or
 * sustained occluded dynamic-surface throttling and clears explicitly on
 * recovery, non-live, retarget, pause, or stop).
 */
export const E1_LATCH_TTL_MS = 15000;

/**
 * Helper `E1_SOURCE_OCCLUDED_FROZEN` reasons that prove a 100%-occluded dynamic
 * window's rendering is passively throttled or FPS-collapsed in background and
 * must auto-escalate active background target-window ops directly to
 * `FOREGROUND_STEP` (`occluded_source_frozen`), even when semantic AX or slow
 * (~0.3-1.5 fps) `bg_first` pixel-diff checks would otherwise succeed.
 */
export const DIRECT_OCCLUDED_FREEZE_REASONS: ReadonlySet<string> = new Set([
    'occluded_render_throttled',
    'occluded_fps_collapsed',
]);

export interface OccludedFreezeEscalationInput {
    occPct: number;
    e1Active: boolean;
    pureSemanticAxSuccess: boolean;
    foregroundAllowed: boolean;
    alreadyForeground: boolean;
    reason?: string;
}

export interface OccludedFreezeEscalationDecision {
    escalate: boolean;
    reason:
        | 'already_foreground'
        | 'foreground_disallowed'
        | 'semantic_ax_succeeded'
        | 'no_e1_freeze'
        | 'not_occluded_100pct'
        | 'E1_SOURCE_OCCLUDED_FROZEN';
}

export interface OccludedBackgroundStatusInput {
    alreadyForeground?: boolean;
    windowOccluded100Pct?: boolean;
    occludedPct?: number;
    contentFps?: number;
    occludedSourceFrozen?: boolean;
    reason?: string;
}

export interface OccludedFreezeHealthInput {
    streamId: string;
    state: string;
    code?: string;
    bundleId?: string;
    windowId?: number;
    occPct?: number;
    realChangeFps?: number;
    reason?: string;
}

export interface OccludedFreezeLatch {
    streamId: string;
    bundleId: string;
    windowId: number;
    occPct: number;
    realChangeFps: number;
    reason?: string;
    latchedAtMs: number;
}

export interface ActiveDirectLatchOptions {
    alreadyForeground?: boolean;
    allowSingleWindowFallback?: boolean;
}

export interface OccludedFreezeEvaluateQuery {
    bundleId: string;
    windowId?: number;
    pureSemanticAxSuccess: boolean;
    foregroundAllowed: boolean;
    alreadyForeground: boolean;
}

/** Returns `true` when `reason` is a direct-escalation occluded render freeze. */
export function isDirectOccludedFreezeReason(
    reason: string | undefined,
): boolean {
    return (
        typeof reason === 'string' &&
        DIRECT_OCCLUDED_FREEZE_REASONS.has(reason.trim())
    );
}

/** Pure Route-1 `E1_SOURCE_OCCLUDED_FROZEN` escalation decision. */
export function evaluateOccludedFreezeEscalation(
    input: OccludedFreezeEscalationInput,
): OccludedFreezeEscalationDecision {
    if (input.alreadyForeground) {
        return { escalate: false, reason: 'already_foreground' };
    }
    if (!input.foregroundAllowed) {
        return { escalate: false, reason: 'foreground_disallowed' };
    }
    if (
        input.pureSemanticAxSuccess &&
        !isDirectOccludedFreezeReason(input.reason)
    ) {
        return { escalate: false, reason: 'semantic_ax_succeeded' };
    }
    if (!input.e1Active) {
        return { escalate: false, reason: 'no_e1_freeze' };
    }
    if (!Number.isFinite(input.occPct) || input.occPct < 100) {
        return { escalate: false, reason: 'not_occluded_100pct' };
    }
    return { escalate: true, reason: 'E1_SOURCE_OCCLUDED_FROZEN' };
}

/**
 * Pure: formats truthful background window telemetry so a 100%-occluded window
 * whose live stream is frozen/throttled (`E1_SOURCE_OCCLUDED_FROZEN`) never
 * claims `(background control healthy; stay in background mode)`, even while
 * pure semantic AX actions continue succeeding in background.
 */
export function formatOccludedBackgroundStatus(
    input: OccludedBackgroundStatusInput,
): string | undefined {
    if (input.alreadyForeground || !input.windowOccluded100Pct) {
        return undefined;
    }
    const pct =
        typeof input.occludedPct === 'number' && Number.isFinite(input.occludedPct)
            ? Math.max(0, Math.min(100, Math.round(input.occludedPct)))
            : 100;
    if (pct < 100) {
        return undefined;
    }
    const fpsPart =
        typeof input.contentFps === 'number' &&
        Number.isFinite(input.contentFps) &&
        input.contentFps >= 0
            ? `, content_fps=${input.contentFps}`
            : '';
    if (input.occludedSourceFrozen) {
        const reasonPart = input.reason ? `, reason=${input.reason}` : '';
        return (
            `window_occluded_100pct=true, occluded_pct=${pct}%${fpsPart}, ` +
            `stream_health=E1_SOURCE_OCCLUDED_FROZEN${reasonPart} ` +
            '(background rendering frozen while occluded; escalating to foreground)'
        );
    }
    if (fpsPart) {
        return (
            `window_occluded_100pct=true, occluded_pct=${pct}%${fpsPart} ` +
            '(background control healthy; stay in background mode)'
        );
    }
    return undefined;
}

/**
 * Tracks active per-stream `E1_SOURCE_OCCLUDED_FROZEN` latches fed from helper
 * `stream_health` / `stream_health_reset` and stream lifecycle updates.
 */
export class OccludedFreezePolicy {
    private readonly byStream = new Map<string, OccludedFreezeLatch>();
    private readonly now: () => number;

    constructor(now: () => number = () => Date.now()) {
        this.now = now;
    }

    /** Updates or clears the `E1` latch for a stream from a `stream_health` event. */
    noteStreamHealth(ev: OccludedFreezeHealthInput): void {
        this.pruneExpired();
        if (!ev.streamId) {
            return;
        }
        if (ev.code === 'E1_SOURCE_OCCLUDED_FROZEN' && ev.state === 'degraded') {
            const occPct = ev.occPct ?? 0;
            if (!Number.isFinite(occPct) || occPct < 100) {
                this.byStream.delete(ev.streamId);
                return;
            }
            const bundleId = normalizeAppId(ev.bundleId ?? '');
            if (!bundleId) {
                this.byStream.delete(ev.streamId);
                return;
            }
            const rfps =
                ev.realChangeFps !== undefined && Number.isFinite(ev.realChangeFps)
                    ? Math.max(0, ev.realChangeFps)
                    : 0;
            const wid =
                ev.windowId !== undefined &&
                Number.isFinite(ev.windowId) &&
                ev.windowId > 0
                    ? Math.trunc(ev.windowId)
                    : 0;
            const reason =
                typeof ev.reason === 'string' && ev.reason.trim().length > 0
                    ? ev.reason
                          .replace(/[^\x20-\x7e]+/g, ' ')
                          .trim()
                          .slice(0, 64)
                    : undefined;
            this.byStream.set(ev.streamId, {
                streamId: ev.streamId,
                bundleId,
                windowId: wid,
                occPct: Math.min(100, Math.round(occPct)),
                realChangeFps: rfps,
                ...(reason ? { reason } : {}),
                latchedAtMs: this.now(),
            });
            return;
        }
        // Any HEALTHY or non-E1 transition (e.g. E2_CAPTURE_DROPPED) clears stale E1 state.
        this.byStream.delete(ev.streamId);
    }

    /** Clears the latch for a stream that ended, retargeted, or paused. */
    clearStream(streamId: string): void {
        this.byStream.delete(streamId);
    }

    /** Retains only latches belonging to currently live stream IDs. */
    retainStreams(liveStreamIds: ReadonlySet<string>): void {
        for (const id of [...this.byStream.keys()]) {
            if (!liveStreamIds.has(id)) {
                this.byStream.delete(id);
            }
        }
    }

    /** Clears all latched `E1` state (e.g. on host stop). */
    clearAll(): void {
        this.byStream.clear();
    }

    /** Clears all latches matching `bundleId` (e.g. once the app is focused to foreground). */
    clearBundle(bundleId: string): void {
        const key = normalizeAppId(bundleId);
        if (!key) {
            return;
        }
        for (const [id, latch] of [...this.byStream.entries()]) {
            if (latch.bundleId === key) {
                this.byStream.delete(id);
            }
        }
    }

    /** Clears only latches matching `(bundleId, windowId)`, preserving sibling windows. */
    clearWindow(bundleId: string, windowId: number): void {
        const key = normalizeAppId(bundleId);
        const wid =
            Number.isFinite(windowId) && windowId > 0 ? Math.trunc(windowId) : 0;
        if (!key || wid <= 0) {
            return;
        }
        for (const [id, latch] of [...this.byStream.entries()]) {
            if (latch.bundleId === key && latch.windowId === wid) {
                this.byStream.delete(id);
            }
        }
    }

    private pruneExpired(): void {
        const now = this.now();
        for (const [id, latch] of [...this.byStream.entries()]) {
            if (now - latch.latchedAtMs > E1_LATCH_TTL_MS) {
                this.byStream.delete(id);
            }
        }
    }

    /**
     * Returns the active, unexpired `E1` latch matching `(bundleId, windowId)`.
     * Requires a non-empty matching `bundleId` (recycled `CGWindowID` guard) and
     * requires a positive matching `windowId` for window-scoped latches so
     * sibling windows and window-less ref actions never cross-contaminate.
     */
    activeLatch(
        bundleId: string,
        windowId?: number,
    ): OccludedFreezeLatch | undefined {
        this.pruneExpired();
        const key = normalizeAppId(bundleId);
        if (!key) {
            return undefined;
        }
        const wid =
            windowId !== undefined && Number.isFinite(windowId) && windowId > 0
                ? Math.trunc(windowId)
                : 0;
        for (const latch of this.byStream.values()) {
            if (latch.bundleId !== key) {
                continue;
            }
            if (latch.windowId > 0) {
                if (wid > 0 && latch.windowId === wid) {
                    return latch;
                }
                continue;
            }
            if (wid === 0) {
                return latch;
            }
        }
        return undefined;
    }

    /**
     * Returns the active, unexpired direct-escalation `E1_SOURCE_OCCLUDED_FROZEN`
     * latch (`occluded_render_throttled` or `occluded_fps_collapsed`, `occPct >= 100`)
     * for `(bundleId, windowId)` when not already running in foreground.
     *
     * - When `windowId > 0`, requires an exact `(bundleId, windowId)` match so
     *   sibling windows never cross-contaminate.
     * - When `windowId` is omitted/`0` and `allowSingleWindowFallback` is `true`,
     *   matches a single unambiguous latched window for `bundleId` and fails
     *   closed (`undefined`) if multiple distinct windows of `bundleId` are latched.
     */
    activeDirectLatch(
        bundleId: string,
        windowId?: number,
        opts?: ActiveDirectLatchOptions,
    ): OccludedFreezeLatch | undefined {
        if (opts?.alreadyForeground) {
            return undefined;
        }
        const hasExplicitWindow =
            windowId !== undefined && Number.isFinite(windowId) && windowId > 0;
        const direct = this.activeLatch(bundleId, windowId);
        if (direct) {
            return Number.isFinite(direct.occPct) &&
                direct.occPct >= 100 &&
                isDirectOccludedFreezeReason(direct.reason)
                ? direct
                : undefined;
        }
        if (hasExplicitWindow || opts?.allowSingleWindowFallback !== true) {
            return undefined;
        }
        const key = normalizeAppId(bundleId);
        if (!key) {
            return undefined;
        }
        let matched: OccludedFreezeLatch | undefined;
        let matchedWid = 0;
        for (const candidate of this.byStream.values()) {
            if (
                candidate.bundleId !== key ||
                !Number.isFinite(candidate.occPct) ||
                candidate.occPct < 100
            ) {
                continue;
            }
            if (!isDirectOccludedFreezeReason(candidate.reason)) {
                continue;
            }
            if (!matched) {
                matched = candidate;
                matchedWid = candidate.windowId;
            } else if (candidate.windowId !== matchedWid) {
                return undefined;
            }
        }
        return matched;
    }

    /** Evaluates Route-1 un-occlusion escalation for a target `(bundleId, windowId)`. */
    evaluate(q: OccludedFreezeEvaluateQuery): OccludedFreezeEscalationDecision {
        const latch = this.activeLatch(q.bundleId, q.windowId);
        return evaluateOccludedFreezeEscalation({
            occPct: latch?.occPct ?? 0,
            e1Active: latch !== undefined,
            pureSemanticAxSuccess: q.pureSemanticAxSuccess,
            foregroundAllowed: q.foregroundAllowed,
            alreadyForeground: q.alreadyForeground,
            ...(latch?.reason ? { reason: latch.reason } : {}),
        });
    }
}
