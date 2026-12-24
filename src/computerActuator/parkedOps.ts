/**
 * @fileoverview The ops the actuator parked behind a NEEDS_CONFIRMATION
 * (P0-1B). One parked op per actor at most. Each has a secret 32-byte nonce
 * (only the LS gets it, in ComputerResult.confirmation) and a non-secret
 * display id (the Hub UI's card fetches the text-only receipt with it over the
 * preload bridge, and records the user's choice).
 *
 * An op runs only when BOTH hold: the LS sends parked_op EXECUTE with its
 * nonce, and the Hub UI recorded an approve for its display id. Everything
 * is in memory; a parked op is dropped on expiry (10 min), when its nonce is
 * consumed, and on the discard triggers the handler calls (lease end, stream
 * loss, helper restart, Stop / Stop all, takeover or pause, real user input,
 * another request of the actor).
 */
import { randomBytes, timingSafeEqual } from 'crypto';
import { type ConfirmTier, normalizeConfirmTier } from './driver';

/** How long a parked op waits for the LS's parked_op (contract v3). */
export const PARKED_OP_TTL_MS = 10 * 60000;
/** The card may not record a choice sooner than this after it fetched it. */
export const CONFIRM_MIN_DWELL_MS = 500;
/** Non-secret display id: 16 random bytes, base64url. */
export const DISPLAY_ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const NONCE_BYTES = 32;

const CATEGORIES = new Set([
    'delete',
    'send',
    'purchase',
    'share',
    'auth',
    'foreground',
    'other',
]);

export type ConfirmCategory =
    | 'delete'
    | 'send'
    | 'purchase'
    | 'share'
    | 'auth'
    | 'foreground'
    | 'other';

export type ParkedConfirmChoice = 'approve' | 'deny' | 'take_over';

export interface ParkedConfirmReceipt {
    ruleId: string;
    category: string;
    label: string;
    bundleId: string;
    appName: string;
    windowTitle: string;
    host: string;
    webOrigin?: string;
    hostUnreadable?: boolean;
    secureField?: boolean;
    fingerprint: string;
    tier?: ConfirmTier;
    pid?: number;
    windowId?: number;
    ownerWindowId?: number;
    windowSubrole?: string;
    identifier?: string;
    dialogContextHash?: string;
    alwaysConfirmBundle?: boolean;
    explicitLayer2?: boolean;
    explicitLayer2Category?: string;
    source?: 'layer1' | 'layer2';
    canApprove?: boolean;
    hardOnly?: boolean;
    locked?: boolean;
    [key: string]: unknown;
}

export interface ParkedOpInit {
    actorId: string;
    streamGen: number;
    receipt: ParkedConfirmReceipt;
    [key: string]: unknown;
}

export interface ParkedOp extends ParkedOpInit {
    nonce: Uint8Array;
    displayId: string;
    expiresAtMs: number;
    canApprove: boolean;
    shown: Map<number, number>;
    decision?: ParkedConfirmChoice;
}

export interface ParkedOpStoreDeps {
    now?: () => number;
    ttlMs?: number;
    randomBytes?: (n: number) => Uint8Array;
    setTimeout?: typeof setTimeout;
    clearTimeout?: typeof clearTimeout;
    onChange?: (actorId: string, present: boolean) => void;
    onTakeOver?: (op: ParkedOp) => void;
    log?: (msg: string) => void;
}

export type ParkedRecordResult =
    | { ok: true }
    | {
          ok: false;
          reason:
              | 'unavailable'
              | 'not_shown'
              | 'too_soon'
              | 'cannot_approve'
              | 'already_decided';
      };

export type ParkedConsumeResult =
    | { op: ParkedOp }
    | { refused: 'PARKED_OP_UNAVAILABLE' };

export type ParkedTakeDeclinedResult =
    | { choice: 'deny' | 'take_over' | undefined }
    | { refused: 'PARKED_OP_UNAVAILABLE' };

/** Pure: a category from the wire, anything unknown being 'other'. */
export function confirmCategory(v: unknown): ConfirmCategory {
    return typeof v === 'string' && CATEGORIES.has(v)
        ? (v as ConfirmCategory)
        : 'other';
}

/**
 * Normalizes a Layer-2 `requireApproval.category` once before `'foreground'` or
 * Turbo suppression checks, trimming and lowercasing first and mapping all
 * unrecognized non-empty strings (including U+0085-suffixed inputs) to `'unknown'`.
 */
export function normalizeLayer2ApprovalCategory(
    raw: unknown,
): ConfirmCategory | 'unknown' {
    const norm = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (norm.length === 0) {
        return 'other';
    }
    const known = confirmCategory(norm);
    if (known !== 'other' || norm === 'other') {
        return known;
    }
    return 'unknown';
}

function base64url(b: Uint8Array): string {
    return Buffer.from(b)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

interface DeclinedEntry {
    actorId: string;
    nonce: Uint8Array;
    choice: 'deny' | 'take_over';
}

/** The parked ops of one actuator. */
export class ParkedOpStore {
    private readonly deps: ParkedOpStoreDeps;
    private readonly byActor = new Map<string, ParkedOp>();
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    /** Ops the user chose take over or deny for: kept for DECLINED. */
    private readonly declined = new Map<string, DeclinedEntry>();

    constructor(deps: ParkedOpStoreDeps = {}) {
        this.deps = deps;
    }

    private now(): number {
        return (this.deps.now ?? Date.now)();
    }

    /** Parks an op for its actor, replacing (discarding) any earlier one. */
    park(init: ParkedOpInit): ParkedOp {
        this.discard(init.actorId, 'replaced by a new parked op');
        const rnd = this.deps.randomBytes ?? ((n: number) => randomBytes(n));
        const nonce = rnd(NONCE_BYTES);
        let displayId = base64url(rnd(16));
        while (!DISPLAY_ID_RE.test(displayId)) {
            displayId = base64url(rnd(16));
        }
        const ttlMs = this.deps.ttlMs ?? PARKED_OP_TTL_MS;
        const op: ParkedOp = {
            ...init,
            nonce,
            displayId,
            expiresAtMs: this.now() + ttlMs,
            canApprove: !init.receipt.secureField,
            shown: new Map(),
        };
        this.byActor.set(init.actorId, op);
        const st = this.deps.setTimeout ?? setTimeout;
        this.timers.set(
            init.actorId,
            st(() => this.discard(init.actorId, 'expired'), ttlMs),
        );
        this.deps.onChange?.(init.actorId, true);
        return op;
    }

    /** The actor's parked op, if any. */
    of(actorId: string): ParkedOp | undefined {
        return this.byActor.get(actorId);
    }

    /** Every actor with a parked op. */
    actors(): string[] {
        return [...this.byActor.keys()];
    }

    /** The user chose take over or deny for `actorId`'s op (not yet taken). */
    hasDeclined(actorId: string): boolean {
        return this.declined.has(actorId);
    }

    /** The parked op with this display id, if it is still alive. */
    byDisplayId(displayId: string): ParkedOp | undefined {
        if (!DISPLAY_ID_RE.test(displayId)) {
            return undefined;
        }
        for (const op of this.byActor.values()) {
            if (op.displayId === displayId && op.expiresAtMs > this.now()) {
                return op;
            }
        }
        return undefined;
    }

    /** The card fetched it (the dwell before a choice starts now). */
    noteShown(displayId: string, viewer: number): ParkedOp | undefined {
        const op = this.byDisplayId(displayId);
        if (op && !op.shown.has(viewer)) {
            op.shown.set(viewer, this.now());
        }
        return op;
    }

    /**
     * Records the Hub UI's choice. Deny and take over may replace a pending
     * approve (the safe direction); approve never replaces either. Take over
     * and deny are acted on at once: the op is dropped (take over also pauses
     * the agent, through onTakeOver), and DECLINED later reads what was chosen.
     */
    record(
        displayId: string,
        choice: ParkedConfirmChoice,
        viewer: number,
    ): ParkedRecordResult {
        const op = this.byDisplayId(displayId);
        if (!op) {
            return { ok: false, reason: 'unavailable' };
        }
        const shownAt = op.shown.get(viewer);
        if (shownAt === undefined) {
            return { ok: false, reason: 'not_shown' };
        }
        if (choice === 'approve' && this.now() - shownAt < CONFIRM_MIN_DWELL_MS) {
            return { ok: false, reason: 'too_soon' };
        }
        if (choice === 'approve') {
            if (!op.canApprove) {
                return { ok: false, reason: 'cannot_approve' };
            }
            if (op.decision && op.decision !== 'approve') {
                return { ok: false, reason: 'already_decided' };
            }
            op.decision = 'approve';
            return { ok: true };
        }
        op.decision = choice;
        this.declined.set(op.actorId, {
            actorId: op.actorId,
            nonce: op.nonce,
            choice,
        });
        this.drop(op.actorId, `the user chose ${choice}`);
        if (choice === 'take_over') {
            try {
                this.deps.onTakeOver?.(op);
            } catch (err) {
                this.deps.log?.(`[ParkedOps] take over failed: ${String(err)}`);
            }
        }
        return { ok: true };
    }

    /**
     * Consumes `nonce` for `actorId` on stream `streamGen` (atomically: the op
     * is gone afterwards whatever happens next). An unknown, discarded, other
     * actor's or other stream's nonce is refused.
     */
    consume(
        nonce: Uint8Array,
        actorId: string,
        streamGen: number,
    ): ParkedConsumeResult {
        const op = this.byActor.get(actorId);
        if (
            !op ||
            op.streamGen !== streamGen ||
            op.expiresAtMs <= this.now() ||
            !sameNonce(op.nonce, nonce)
        ) {
            return { refused: 'PARKED_OP_UNAVAILABLE' };
        }
        this.drop(actorId, 'consumed');
        return { op };
    }

    /**
     * DECLINED: resolves `nonce` for `actorId` on `streamGen`. Returns the
     * recorded Hub UI choice (`take_over` or `deny`), `{choice: undefined}` if
     * a matching live parked op had no card choice yet (dropping it), or
     * `{refused: 'PARKED_OP_UNAVAILABLE'}` on unknown, expired, cross-stream,
     * or mismatched nonces without touching any unrelated active parked op.
     */
    takeDeclined(
        nonce: Uint8Array,
        actorId: string,
        streamGen: number,
    ): ParkedTakeDeclinedResult {
        const d = this.declined.get(actorId);
        if (d && sameNonce(d.nonce, nonce)) {
            this.declined.delete(actorId);
            return { choice: d.choice };
        }
        const c = this.consume(nonce, actorId, streamGen);
        if ('refused' in c) {
            return c;
        }
        return { choice: c.op.decision === 'take_over' ? 'take_over' : undefined };
    }

    /**
     * Drops the actor's parked op (idempotent). `keepDecision` keeps a choice
     * the Hub UI already recorded for DECLINED to read: the card's "Take over
     * myself" pauses the agent, and that pause drops the op again.
     */
    discard(
        actorId: string,
        reason: string,
        o: { keepDecision?: boolean } = {},
    ): boolean {
        if (!o.keepDecision) {
            this.declined.delete(actorId);
        }
        return this.drop(actorId, reason);
    }

    /** Drops every parked op. */
    discardAll(reason: string): void {
        this.declined.clear();
        for (const id of [...this.byActor.keys()]) {
            this.drop(id, reason);
        }
    }

    private drop(actorId: string, reason: string): boolean {
        const op = this.byActor.get(actorId);
        const t = this.timers.get(actorId);
        if (t !== undefined) {
            (this.deps.clearTimeout ?? clearTimeout)(t);
            this.timers.delete(actorId);
        }
        if (!op) {
            return false;
        }
        this.byActor.delete(actorId);
        this.deps.log?.(`[ParkedOps] dropped ${actorId}'s parked op: ${reason}`);
        this.deps.onChange?.(actorId, false);
        return true;
    }
}

/** Constant-time nonce comparison. */
function sameNonce(a: Uint8Array, b: Uint8Array): boolean {
    return (
        a.length === NONCE_BYTES &&
        b.length === NONCE_BYTES &&
        timingSafeEqual(Buffer.from(a), Buffer.from(b))
    );
}

/** Monotonic lifetime of a single-use 1-hop approval carry-over lease (ms). */
export const CARRY_OVER_TTL_MS = 90000;
/** Maximum length accepted for a canonical `http(s)://host[:port]` origin key. */
const MAX_CARRY_WEB_ORIGIN_CHARS = 2048;

const CARRY_OVER_CATEGORIES = new Set<string>(['delete', 'send', 'share']);
const DIALOG_CONFIRM_RULES = new Set<string>([
    'sheet.default',
    'sheet.affirmative',
    'sheet.ocr',
    'bgkey.return.default_button',
]);
const CARRY_OVER_DENY_RULES = new Set<string>([
    'secure_field',
    'sheet.system',
    'sheet.browser_upload',
    'fg.step',
    'unlabeled.button',
]);

/** True when `ruleId` is a Layer-1 dialog confirmation rule. */
export function isDialogConfirmRule(ruleId: string): boolean {
    return DIALOG_CONFIRM_RULES.has(ruleId);
}

const NON_RETRYABLE_DIALOG_ERROR_RE =
    /\b(?:SCREEN_CHANGED|OCCLUDED_FRAME_THROTTLED|occluded_source_frozen|APP_DENIED|APP_NOT_ALLOWED|APP_BLOCKED_BY_USER|APP_FRONTMOST|URL_BLOCKED|URL_NEEDS_PERMISSION|URL_UNREADABLE|URL_POLICY_BLOCKED|URL_POLICY_UNAVAILABLE|SECURE_FIELD_REFUSED|SECURE_INPUT|CONFIRMATION_DECLINED|CONFIRMATION_NOT_RECORDED|CONFIRMATION_REQUIRED|PARKED_OP_UNAVAILABLE|USER_TAKEOVER|USER_IDLE|AGENT_STOPPED|AGENT_PAUSED|PERMISSION_MISSING|SCREEN_LOCKED|GATE_UNSUPPORTED)\b/i;

/** Explicit closed set of pre-dispatch zero-actuation error codes eligible for 1 same-dialog retry. */
const ZERO_ACTUATION_DIALOG_ERROR_RE =
    /^(?:WINDOW_OFF_SCREEN|WINDOW_MINIMIZED|WINDOW_MINIMIZED_OR_CLOSED|WINDOW_OFF_DISPLAY|GATE_BG_UNRESOLVABLE|NON_STANDARD_WINDOW|NO_AX_ACTION|TARGET_COVERED|NOT_FOCUSED|FOREGROUND_STEP)\b/;

/** Explicit closed set of pre-dispatch zero-actuation `unsupported.code` reasons. */
const ZERO_ACTUATION_UNSUPPORTED_CODES = new Set<string>([
    'window_off_screen',
    'window_minimized',
    'window_off_display',
    'window_not_visible',
    'window_unidentified',
    'gate_bg_unresolvable',
    'non_standard_window',
    'no_ax_action',
    'show_menu_only',
    'target_covered',
    'covered_by_other_app',
    'covered_by_app_window',
    'covered_by_sheet',
    'covered_by_modal',
    'covered_by_system_ui',
    'not_focused',
    'foreground_step',
]);

export interface ZeroActuationDialogRetryFailureInput {
    ok?: boolean;
    anyResultOk?: boolean;
    errorCode?: string;
    error?: string;
    unsupportedCode?: string;
    hasForegroundStepFallback?: boolean;
}

/**
 * True when replaying an approved or carry-over-consumed confirmation dialog
 * failed strictly before any actuation (e.g. `WINDOW_OFF_SCREEN`,
 * `GATE_BG_UNRESOLVABLE`, `NO_AX_ACTION`, `TARGET_COVERED`/`covered_by_*`
 * escalating to a foreground retry). Post-dispatch outcomes (such as
 * `occluded_source_frozen` / `OCCLUDED_FRAME_THROTTLED` or `SCREEN_CHANGED`)
 * and all security/policy/TOCTOU errors are excluded so clicks never double-fire.
 */
export function isZeroActuationDialogRetryFailure(
    opts: ZeroActuationDialogRetryFailureInput,
): boolean {
    if (opts.ok || opts.anyResultOk) {
        return false;
    }
    const combined = `${opts.errorCode ?? ''} ${opts.error ?? ''}`.trim();
    if (NON_RETRYABLE_DIALOG_ERROR_RE.test(combined)) {
        return false;
    }
    const uCode = (opts.unsupportedCode ?? '').trim().toLowerCase();
    if (
        uCode === 'gate_unsupported' ||
        uCode === 'secure_field' ||
        uCode === 'secure_input' ||
        uCode === 'screen_locked' ||
        uCode === 'user_idle' ||
        uCode === 'app_frontmost' ||
        uCode === 'occluded_source_frozen' ||
        uCode === 'occluded_frame_throttled' ||
        uCode.startsWith('url_')
    ) {
        return false;
    }
    if (uCode.length > 0) {
        if (
            opts.hasForegroundStepFallback &&
            (ZERO_ACTUATION_UNSUPPORTED_CODES.has(uCode) ||
                uCode.startsWith('covered_by_'))
        ) {
            return true;
        }
        return false;
    }
    return (
        ZERO_ACTUATION_DIALOG_ERROR_RE.test((opts.error ?? '').trim()) ||
        ZERO_ACTUATION_DIALOG_ERROR_RE.test((opts.errorCode ?? '').trim())
    );
}

function normalizeRetryLabel(raw: unknown): string {
    return typeof raw === 'string'
        ? raw.trim().replace(/\s+/g, ' ').toLowerCase()
        : '';
}

function normalizeRetryIdentifier(raw: unknown): string {
    return typeof raw === 'string' ? raw.trim() : '';
}

function normalizeRetryDialogHash(raw: unknown): string {
    if (typeof raw !== 'string') {
        return '';
    }
    const s = raw.trim().toLowerCase();
    return /^[0-9a-f]{64}$/.test(s) ? s : '';
}

function positiveWindowId(windowId: number | undefined): number {
    return windowId !== undefined && Number.isInteger(windowId) && windowId > 0
        ? windowId
        : 0;
}

function effectiveWindowId(
    windowId: number | undefined,
    ownerWindowId: number | undefined,
): number {
    const owner = positiveWindowId(ownerWindowId);
    return owner > 0 ? owner : positiveWindowId(windowId);
}

function normalizeProcessId(pid: number | undefined): number {
    return pid !== undefined && Number.isInteger(pid) && pid > 0 ? pid : 0;
}

const STRICT_HTTP_ORIGIN_RE =
    /^(https?):\/\/(\[[0-9a-f:]+\]|[^[\]:/?#@\\%\s]+)(?::([0-9]+))?$/;

function hasControlChar(s: string): boolean {
    for (let i = 0; i < s.length; i++) {
        const code = s.charCodeAt(i);
        if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
            return true;
        }
    }
    return false;
}

const STRICT_FILE_PATH_CHAR_RE = /^[A-Za-z0-9\-._~!$&'()*+,;=:@]$/;

function encodeCanonicalFileSegment(seg: string): string {
    let out = '';
    for (const b of Buffer.from(seg, 'utf8')) {
        const ch = String.fromCharCode(b);
        if (b < 0x80 && STRICT_FILE_PATH_CHAR_RE.test(ch)) {
            out += ch;
        } else {
            out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
        }
    }
    return out;
}

/**
 * Validates and canonicalizes a `file://[localhost]/<path>` carry-over origin
 * (exact parity with `canonicalFileOrigin` in `BrowserPolicy.swift`), rejecting
 * bare `file://`, non-empty/non-`localhost` hosts, percent-encoded hosts, ports,
 * userinfo, queries, fragments, backslashes, control/whitespace chars, malformed
 * `%XX`, and encoded `/` or `\` or control bytes, while standardizing `.`, `..`,
 * duplicate `/`, and trailing `/` so distinct local files never share a lease.
 */
function canonicalCarryFileOrigin(trimmed: string): string | undefined {
    if (
        trimmed.includes('\\') ||
        trimmed.includes('?') ||
        trimmed.includes('#') ||
        /\s/.test(trimmed)
    ) {
        return undefined;
    }
    const rest = trimmed.slice('file://'.length);
    const slashIdx = rest.indexOf('/');
    if (slashIdx < 0) {
        return undefined;
    }
    const authority = rest.slice(0, slashIdx);
    if (authority.length > 0 && authority.toLowerCase() !== 'localhost') {
        return undefined;
    }
    const rawPath = rest.slice(slashIdx);
    if (!rawPath.startsWith('/')) {
        return undefined;
    }
    // Validate every percent-escape and reject encoded control chars, '/', and '\'.
    for (let i = 0; i < rawPath.length; i++) {
        if (rawPath[i] === '%') {
            const hex = rawPath.slice(i + 1, i + 3);
            if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
                return undefined;
            }
            const byte = parseInt(hex, 16);
            if (byte < 0x20 || byte === 0x7f || byte === 0x2f || byte === 0x5c) {
                return undefined;
            }
            i += 2;
        }
    }
    const resolved: string[] = [];
    for (const part of rawPath.split('/')) {
        if (part === '' || part === '.') {
            continue;
        }
        if (part === '..') {
            resolved.pop();
            continue;
        }
        let decoded: string;
        try {
            decoded = decodeURIComponent(part);
        } catch {
            return undefined;
        }
        if (
            decoded.length === 0 ||
            hasControlChar(decoded) ||
            decoded.includes('/') ||
            decoded.includes('\\')
        ) {
            return undefined;
        }
        if (decoded === '.') {
            continue;
        }
        if (decoded === '..') {
            resolved.pop();
            continue;
        }
        resolved.push(encodeCanonicalFileSegment(decoded));
    }
    const out = `file:///${resolved.join('/')}`;
    return out.length <= MAX_CARRY_WEB_ORIGIN_CHARS ? out : undefined;
}

/**
 * Validates and canonicalizes an `http(s)://host[:port]` or `file:///<path>`
 * carry-over origin key (defense-in-depth parity with `BrowserPolicy.swift`),
 * rejecting userinfo `@`, `\`, `%` in hosts, control/whitespace chars, empty
 * hosts or bare `file://`, queries/fragments, trailing `:`, and ports outside
 * `1..65535`.
 */
function canonicalCarryWebOrigin(raw: string): string | undefined {
    if (hasControlChar(raw)) {
        return undefined;
    }
    const trimmed = raw.trim();
    if (
        trimmed.length === 0 ||
        trimmed.length > MAX_CARRY_WEB_ORIGIN_CHARS ||
        /\s/.test(trimmed)
    ) {
        return undefined;
    }
    if (trimmed.slice(0, 7).toLowerCase() === 'file://') {
        return canonicalCarryFileOrigin(trimmed);
    }
    const s = trimmed.toLowerCase();
    const m = STRICT_HTTP_ORIGIN_RE.exec(s);
    if (!m) {
        return undefined;
    }
    const [, scheme, rawHost, rawPort] = m;
    if (!rawHost || rawHost === '[]') {
        return undefined;
    }
    let explicitPort: number | undefined;
    if (rawPort !== undefined) {
        explicitPort = Number(rawPort);
        if (
            !Number.isInteger(explicitPort) ||
            explicitPort < 1 ||
            explicitPort > 65535 ||
            rawPort !== String(explicitPort)
        ) {
            return undefined;
        }
    }
    let parsed: URL;
    try {
        parsed = new URL(s);
    } catch {
        return undefined;
    }
    const host = parsed.hostname.toLowerCase();
    if (
        parsed.protocol !== `${scheme}:` ||
        parsed.username !== '' ||
        parsed.password !== '' ||
        parsed.pathname !== '/' ||
        parsed.search !== '' ||
        parsed.hash !== '' ||
        host.length === 0 ||
        host.includes('%')
    ) {
        return undefined;
    }
    const defaultPort = scheme === 'http' ? 80 : 443;
    return explicitPort !== undefined && explicitPort !== defaultPort
        ? `${scheme}://${host}:${explicitPort}`
        : `${scheme}://${host}`;
}

export interface CarryOverCandidate {
    bundleId: string;
    pid?: number;
    windowId?: number;
    ownerWindowId?: number;
    windowSubrole?: string;
    host: string;
    webOrigin?: string;
    hostUnreadable?: boolean;
    secureField?: boolean;
    alwaysConfirmBundle?: boolean;
    explicitLayer2?: boolean;
    explicitLayer2Category?: string;
    canApprove?: boolean;
    hardOnly?: boolean;
    locked?: boolean;
    ruleId: string;
    category: string;
    tier?: ConfirmTier;
    label?: string;
    identifier?: string;
    windowTitle?: string;
    dialogContextHash?: string;
    source?: 'layer1' | 'layer2';
}

export interface CarryOverContext {
    hardOnly?: boolean;
    locked?: boolean;
    canApprove?: boolean;
    expiresAtMs?: number;
    [key: string]: unknown;
}

export interface CarryOverLease {
    actorId: string;
    streamGen: number;
    bundleId: string;
    pid: number;
    windowId: number;
    host: string;
    category: ConfirmCategory;
    tier: ConfirmTier;
    hardOnly: boolean;
    wasLocked: boolean;
    ruleId: string;
    expiresAtMs: number;
    retryOnly?: boolean;
    retryLabel?: string;
    retryOwnerWindowId?: number;
    retryIdentifier?: string;
    retryWindowTitle?: string;
    retryDialogHash?: string;
}

export interface CarryOverShift {
    bundleId?: string;
    windowId?: number;
    readOnly?: boolean;
    locked?: readonly string[];
}

export interface ApprovalCarryOverStoreDeps {
    now?: () => number;
    ttlMs?: number;
    log?: (msg: string) => void;
}

function normalizeOriginKey(
    candidate: Pick<CarryOverCandidate, 'host' | 'webOrigin'>,
): string | undefined {
    const rawOrigin = candidate.webOrigin ?? '';
    if (rawOrigin.length > 0 && rawOrigin.trim().length > 0) {
        return canonicalCarryWebOrigin(rawOrigin);
    }
    if (rawOrigin.length > 0 && hasControlChar(rawOrigin)) {
        return undefined;
    }
    return candidate.host.trim().length === 0 ? '' : undefined;
}

function hasAllowedCarryRule(ruleId: string, allowLayer2Rule: boolean): boolean {
    if (CARRY_OVER_DENY_RULES.has(ruleId)) {
        return false;
    }
    if (ruleId === '' || ruleId.startsWith('layer2.')) {
        return allowLayer2Rule;
    }
    return true;
}

function isEligibleForCarryOver(
    candidate: CarryOverCandidate,
    category: ConfirmCategory,
    pid: number,
    windowId: number,
    originKey: string | undefined,
    allowLayer2Rule: boolean,
): boolean {
    const rawExplicitL2Cat = candidate.explicitLayer2
        ? (candidate.explicitLayer2Category ?? '').trim().toLowerCase()
        : '';
    const explicitL2Cat =
        rawExplicitL2Cat.length > 0 ? confirmCategory(rawExplicitL2Cat) : undefined;
    const hasConflictingExplicitL2 =
        rawExplicitL2Cat.length > 0 &&
        rawExplicitL2Cat !== 'other' &&
        (explicitL2Cat === 'other' || explicitL2Cat !== category);
    return (
        pid > 0 &&
        windowId > 0 &&
        originKey !== undefined &&
        candidate.canApprove !== false &&
        !hasConflictingExplicitL2 &&
        !candidate.secureField &&
        !candidate.alwaysConfirmBundle &&
        !candidate.hostUnreadable &&
        CARRY_OVER_CATEGORIES.has(category) &&
        hasAllowedCarryRule(candidate.ruleId, allowLayer2Rule)
    );
}

/**
 * Owning `AXWindow` subroles identifying a genuine standalone modal
 * confirmation dialog or alert window. Excludes `AXStandardWindow`,
 * `AXFloatingWindow` (non-modal palettes/inspectors), `AXSystemDialog` (OS
 * system dialogs, which never carry over), attached orphan `AXSheet`,
 * `AXUnknown`, and empty/missing subroles so a sheet, DOM modal, floating
 * panel, system dialog, or default-Return in a sibling window never consumes
 * a different window's 1-hop carry-over lease.
 */
const STANDALONE_DIALOG_WINDOW_SUBROLES = new Set<string>([
    'AXDialog',
    'AXApplicationDialog',
    'AXApplicationAlertDialog',
]);

/**
 * True when a follow-up `DIALOG_CONFIRM_RULES` candidate's window matches
 * `lease`:
 * - `retryOnly` leases require the exact same dialog `windowId`.
 * - Normal 1-hop leases accept the same window, an attached sheet linked to
 *   `lease.windowId`, or a standalone app/tab-modal confirmation dialog window
 *   (verified non-`AXStandardWindow` `windowSubrole`) of the exact same
 *   `(bundleId, pid, originKey)` without a different parent `ownerWindowId`
 *   (e.g. Finder's standalone `Empty Trash` alert or a browser tab-modal
 *   confirm dialog on the exact same canonical `webOrigin`).
 */
function matchesCarryOverWindow(
    lease: CarryOverLease,
    candidate: CarryOverCandidate,
    resolvedWindowId: number,
): boolean {
    if (lease.retryOnly === true) {
        const rawWin = positiveWindowId(candidate.windowId);
        const ownerWin = positiveWindowId(candidate.ownerWindowId);
        return (
            rawWin > 0 &&
            rawWin === lease.windowId &&
            ownerWin === (lease.retryOwnerWindowId ?? 0)
        );
    }
    if (resolvedWindowId === lease.windowId) {
        return true;
    }
    const rawWin = positiveWindowId(candidate.windowId);
    if (rawWin <= 0) {
        return false;
    }
    const ownerWin = positiveWindowId(candidate.ownerWindowId);
    if (ownerWin === lease.windowId) {
        return true;
    }
    if (ownerWin !== 0 && ownerWin !== rawWin) {
        return false;
    }
    const winSubrole = candidate.windowSubrole?.trim() ?? '';
    return (
        winSubrole.length > 0 &&
        winSubrole !== 'AXStandardWindow' &&
        STANDALONE_DIALOG_WINDOW_SUBROLES.has(winSubrole)
    );
}

/**
 * Single-use 1-hop carry-over covering only an initial action's follow-up
 * modal confirmation dialog in the same actor, bundle, process, origin, and
 * category (with `step2.tier <= step1.tier`), plus single-use pre-actuation
 * BG->FG retry on the exact same dialog button.
 */
export class ApprovalCarryOverStore {
    private readonly deps: ApprovalCarryOverStoreDeps;
    private readonly leases = new Map<string, CarryOverLease>();
    private readonly monotonicNow: () => number;

    constructor(deps: ApprovalCarryOverStoreDeps = {}) {
        this.deps = deps;
        this.monotonicNow = deps.now ?? (() => performance.now());
    }

    record(
        actorId: string,
        streamGen: number,
        receipt: CarryOverCandidate,
        context: CarryOverContext = {},
    ): boolean {
        const bundleId = receipt.bundleId.trim().toLowerCase();
        const pid = normalizeProcessId(receipt.pid);
        const windowId = effectiveWindowId(receipt.windowId, receipt.ownerWindowId);
        const category = confirmCategory(receipt.category);
        const merged: CarryOverCandidate = { ...receipt, ...context };
        const originKey = normalizeOriginKey(merged);
        const isLayer2 = receipt.source === 'layer2';
        const validSource =
            receipt.source === undefined ||
            receipt.source === 'layer1' ||
            receipt.source === 'layer2';
        if (
            !actorId ||
            !bundleId ||
            !validSource ||
            DIALOG_CONFIRM_RULES.has(receipt.ruleId) ||
            !isEligibleForCarryOver(
                merged,
                category,
                pid,
                windowId,
                originKey,
                isLayer2,
            ) ||
            originKey === undefined
        ) {
            this.leases.delete(actorId);
            return false;
        }
        this.leases.set(actorId, {
            actorId,
            streamGen,
            bundleId,
            pid,
            windowId,
            host: originKey,
            category,
            tier: normalizeConfirmTier(receipt.tier),
            hardOnly: Boolean(context.hardOnly),
            wasLocked: Boolean(context.locked),
            ruleId: receipt.ruleId || `layer2.${category}`,
            expiresAtMs:
                this.monotonicNow() + (this.deps.ttlMs ?? CARRY_OVER_TTL_MS),
        });
        return true;
    }

    /**
     * Records a single-use pre-actuation BG->FG retry lease scoped strictly to
     * the exact confirmation dialog (`windowId > 0`, `ownerWindowId`, `ruleId`,
     * normalized button `label`, `identifier`, `windowTitle`, and
     * `dialogContextHash`), capped to any prior lease's remaining monotonic expiry.
     */
    recordDialogRetry(
        actorId: string,
        streamGen: number,
        receipt: CarryOverCandidate,
        context: CarryOverContext = {},
    ): boolean {
        const bundleId = receipt.bundleId.trim().toLowerCase();
        const pid = normalizeProcessId(receipt.pid);
        const dialogWindowId = positiveWindowId(receipt.windowId);
        const retryOwnerWindowId = positiveWindowId(receipt.ownerWindowId);
        const category = confirmCategory(receipt.category);
        const retryLabel = normalizeRetryLabel(receipt.label);
        const retryIdentifier = normalizeRetryIdentifier(receipt.identifier);
        const retryWindowTitle = normalizeRetryLabel(receipt.windowTitle);
        const retryDialogHash = normalizeRetryDialogHash(receipt.dialogContextHash);
        const merged: CarryOverCandidate = {
            ...receipt,
            ...context,
            canApprove: context.canApprove ?? receipt.canApprove,
            hardOnly: context.hardOnly ?? receipt.hardOnly,
            locked: context.locked ?? receipt.locked,
        };
        const originKey = normalizeOriginKey(merged);
        const now = this.monotonicNow();
        const defaultExpiry = now + (this.deps.ttlMs ?? CARRY_OVER_TTL_MS);
        const expiresAtMs =
            context.expiresAtMs !== undefined
                ? Math.min(context.expiresAtMs, defaultExpiry)
                : defaultExpiry;
        if (
            !actorId ||
            !bundleId ||
            dialogWindowId <= 0 ||
            !retryLabel ||
            !retryDialogHash ||
            expiresAtMs <= now ||
            !DIALOG_CONFIRM_RULES.has(receipt.ruleId) ||
            !isEligibleForCarryOver(
                merged,
                category,
                pid,
                dialogWindowId,
                originKey,
                false,
            ) ||
            originKey === undefined
        ) {
            this.leases.delete(actorId);
            return false;
        }
        this.leases.set(actorId, {
            actorId,
            streamGen,
            bundleId,
            pid,
            windowId: dialogWindowId,
            host: originKey,
            category,
            tier: normalizeConfirmTier(receipt.tier),
            hardOnly: Boolean(context.hardOnly),
            wasLocked: Boolean(context.locked),
            ruleId: receipt.ruleId,
            expiresAtMs,
            retryOnly: true,
            retryLabel,
            retryOwnerWindowId,
            retryIdentifier,
            retryWindowTitle,
            retryDialogHash,
        });
        return true;
    }

    consumeIfCovered(
        actorId: string,
        streamGen: number,
        candidate: CarryOverCandidate,
        source: 'layer1' | 'layer2',
    ): boolean {
        const lease = this.leases.get(actorId);
        if (
            !lease ||
            lease.streamGen !== streamGen ||
            lease.expiresAtMs <= this.monotonicNow() ||
            (lease.hardOnly && !candidate.hardOnly) ||
            (lease.wasLocked && candidate.locked === false)
        ) {
            if (lease) {
                this.leases.delete(actorId);
            }
            return false;
        }
        const category = confirmCategory(candidate.category);
        const tier = normalizeConfirmTier(candidate.tier);
        const rawWin = positiveWindowId(candidate.windowId);
        const windowId =
            lease.retryOnly === true
                ? rawWin
                : effectiveWindowId(candidate.windowId, candidate.ownerWindowId);
        const originKey = normalizeOriginKey(candidate);
        const candidatePid = normalizeProcessId(candidate.pid);
        if (
            source !== 'layer1' ||
            !isEligibleForCarryOver(
                candidate,
                category,
                candidatePid,
                windowId,
                originKey,
                false,
            ) ||
            !DIALOG_CONFIRM_RULES.has(candidate.ruleId) ||
            category !== lease.category ||
            (lease.tier === 'standard' && tier === 'hard') ||
            candidate.bundleId.trim().toLowerCase() !== lease.bundleId ||
            lease.pid <= 0 ||
            candidatePid !== lease.pid ||
            originKey !== lease.host ||
            !matchesCarryOverWindow(lease, candidate, windowId) ||
            (lease.retryOnly === true &&
                (!lease.retryLabel ||
                    !lease.retryDialogHash ||
                    candidate.ruleId !== lease.ruleId ||
                    normalizeRetryLabel(candidate.label) !== lease.retryLabel ||
                    normalizeRetryIdentifier(candidate.identifier) !==
                        (lease.retryIdentifier ?? '') ||
                    normalizeRetryLabel(candidate.windowTitle) !==
                        (lease.retryWindowTitle ?? '') ||
                    normalizeRetryDialogHash(candidate.dialogContextHash) !==
                        lease.retryDialogHash))
        ) {
            return false;
        }
        this.leases.delete(actorId);
        this.deps.log?.(
            `[CarryOver] consumed ${lease.retryOnly ? 'retry' : '1-hop'} actor=${actorId} bundle=${lease.bundleId} pid=${lease.pid} win=${windowId} cat=${category} tier=${lease.tier}->${tier} rule=${lease.ruleId}->${candidate.ruleId}`,
        );
        return true;
    }

    of(actorId: string): CarryOverLease | undefined {
        const lease = this.leases.get(actorId);
        if (lease && lease.expiresAtMs <= this.monotonicNow()) {
            this.leases.delete(actorId);
            return undefined;
        }
        return lease;
    }

    clear(actorId: string): void {
        this.leases.delete(actorId);
    }

    clearAll(): void {
        this.leases.clear();
    }

    clearOthers(exceptActorId: string): void {
        for (const actorId of this.leases.keys()) {
            if (actorId !== exceptActorId) {
                this.leases.delete(actorId);
            }
        }
    }

    clearBundle(bundleId: string, exceptActorId?: string): boolean {
        const normalized = bundleId.trim().toLowerCase();
        if (!normalized) {
            return false;
        }
        let cleared = false;
        for (const [actorId, lease] of this.leases) {
            if (actorId !== exceptActorId && lease.bundleId === normalized) {
                this.leases.delete(actorId);
                cleared = true;
            }
        }
        return cleared;
    }

    clearOnShift(actorId: string, shift: CarryOverShift): void {
        const lease = this.leases.get(actorId);
        if (!lease) {
            return;
        }
        const bundleId = shift.bundleId?.trim().toLowerCase();
        const switchedBundle = Boolean(
            bundleId && bundleId.includes('.') && bundleId !== lease.bundleId,
        );
        const switchedWindow =
            shift.windowId !== undefined &&
            shift.windowId > 0 &&
            shift.windowId !== lease.windowId &&
            !(shift.readOnly === true && !lease.retryOnly);
        const lostAppLock = Boolean(
            lease.wasLocked &&
                shift.locked &&
                !shift.locked.some(
                    (lockedId) => lockedId.trim().toLowerCase() === lease.bundleId,
                ),
        );
        if (switchedBundle || switchedWindow || lostAppLock) {
            this.leases.delete(actorId);
        }
    }
}
