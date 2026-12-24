/**
 * Canonical `unsupported.code` head emitted by `desktop-helper` when a
 * background AX action fell back directly to SkyLight and SkyLight ALSO failed
 * for a non-policy reason, requesting immediate 1-hit `FOREGROUND_STEP`.
 */
export const BG_SKYLIGHT_FALLBACK_FAILED_CODE = 'bg_skylight_fallback_failed';

/**
 * Closed 1:1 92-token set of policy, security, permission, confirmation,
 * takeover/stop, caller-syntax, budget, intrinsic-invalid-control, and
 * transient-TOCTOU tokens (plus `url_*` and `confirmation_*` prefixes) that
 * must NEVER promote or unlock foreground via `bg_skylight_fallback_failed`.
 * Kept in exact 1:1 lockstep with `desktop-helper/Fallback.swift` and Go LS.
 */
export const SKYLIGHT_FALLBACK_BLOCKED_TOKENS: ReadonlySet<string> = new Set([
    // Caller-syntax, lookup, budget, timeout, abort, and frontmost non-strike codes.
    'stale_ref',
    'menu_bar_title',
    'invalid_args',
    'invalid_argument',
    'window_not_found',
    'window_moved',
    'op_budget_exceeded',
    'script_timeout',
    'app_frontmost',
    'aborted',
    'interrupted',
    'screenshot_budget_exceeded',
    'protocol_violation',
    'script_error',
    // Durable security, denial, permission/TCC/confinement, confirmation, and takeover codes.
    'secure_field',
    'secure_field_refused',
    'password_field',
    'gate_unsupported',
    'window_protected',
    'app_identity_changed',
    'app_denied',
    'app_not_allowed',
    'app_blocked_by_user',
    'background_not_allowed',
    'user_denied_sensitive_action',
    'needs_confirmation_unsupported',
    'confirmation_declined',
    'permission_denied',
    'permission_missing',
    'confinement_outdated',
    'tcc_revoked',
    'foreground_takeover_required',
    'foreground_disabled',
    'user_takeover',
    'user_stop',
    // Per-call policy, environment, consent, elevation, and stop codes.
    'window_control',
    'screen_changed',
    'user_idle',
    'app_needs_permission',
    'app_not_found',
    'app_not_locked',
    'app_locked',
    'app_busy',
    'action_denied',
    'key_denied',
    'system_hotkey_denied',
    'wait_for_user',
    'sensitive_action_not_confirmed',
    'screen_locked',
    'needs_confirmation',
    'confirmation_required',
    'confirmation_timeout',
    'confirmation_not_recorded',
    'consent_required',
    'desktop_in_use',
    'desktop_busy',
    'no_desktop_actuator',
    'parked_op_unavailable',
    'circuit_breaker',
    'invalid_desktop_response',
    'script_rejected',
    'try_background_first',
    'foreground_not_declared',
    'agent_stopped',
    'agent_paused',
    'stopped',
    'cancelled',
    'target_elevated',
    'elevation_required',
    // Helper intrinsic invalid-control, format, budget, side-effect, secure-scan, and TOCTOU codes.
    'flag_off',
    'disabled',
    'element_disabled',
    'read_only',
    'not_text',
    'numeric_value',
    'value_changed_by_field',
    'single_line_newline',
    'single_line_tab',
    'messaging_newline',
    'address_newline',
    'sensitive_default_button',
    'multiline_table_cell',
    'event_budget',
    'deadline',
    'depth_limit',
    'in_menu',
    'menu',
    'web_area',
    'window_gone',
    'element_gone',
    'element_moved',
    'user_yield',
]);

/** True when a single normalized token is blocked from 1-hit SkyLight escalation. */
export function isSkyLightFallbackBlockedToken(raw: string | undefined | null): boolean {
    const token = (raw ?? '').trim().toLowerCase();
    if (!token) {
        return false;
    }
    return (
        token.startsWith('url_') ||
        token.startsWith('confirmation_') ||
        token.startsWith('covered_by_overlay') ||
        token.startsWith('covered_after_raise') ||
        SKYLIGHT_FALLBACK_BLOCKED_TOKENS.has(token)
    );
}

/**
 * True iff `rawCode` has canonical head `bg_skylight_fallback_failed` (either
 * bare or `bg_skylight_fallback_failed:<subcode>[:...]`) AND after stripping all
 * leading `bg_skylight_fallback_failed:` prefixes in a loop, every remaining
 * colon-delimited segment is non-empty and outside
 * {@link SKYLIGHT_FALLBACK_BLOCKED_TOKENS} / `url_*` / `confirmation_*`.
 */
export function isCleanSkyLightFallbackCode(rawCode: string | undefined | null): boolean {
    const trimmed = (rawCode ?? '').trim();
    if (!trimmed) {
        return false;
    }
    const lower = trimmed.toLowerCase();
    if (lower === BG_SKYLIGHT_FALLBACK_FAILED_CODE) {
        return true;
    }
    const prefix = `${BG_SKYLIGHT_FALLBACK_FAILED_CODE}:`;
    if (!lower.startsWith(prefix)) {
        return false;
    }
    let rest = trimmed;
    while (rest.toLowerCase().startsWith(prefix)) {
        rest = rest.slice(prefix.length).trim();
    }
    if (!rest) {
        return false;
    }
    for (const rawSeg of rest.split(':')) {
        const seg = rawSeg.trim().toLowerCase();
        if (
            !seg ||
            seg === BG_SKYLIGHT_FALLBACK_FAILED_CODE ||
            isSkyLightFallbackBlockedToken(seg)
        ) {
            return false;
        }
    }
    return true;
}

/** True iff `rawCode` starts with `bg_skylight_fallback_failed` (case-insensitive). */
export function hasSkyLightFallbackCodeHead(rawCode: string | undefined | null): boolean {
    const head = ((rawCode ?? '').split(':')[0] ?? '').trim().toLowerCase();
    return head === BG_SKYLIGHT_FALLBACK_FAILED_CODE;
}

/**
 * Canonical never-unlock policy, security, confirmation, caller-syntax, stop,
 * and lifecycle tokens shared by Layer 3 surface drivers and Layer 2
 * `ComputerActuatorHandler`, kept in 1:1 lockstep with the Go LS escalation
 * ladder (`bgSignalSpecs` caller/policy entries + `covered_by_overlay`,
 * `app_not_locked`, `system_hotkey_denied`, plus `url_*` prefix).
 */
const CALLER_SYNTAX_NON_FG_TOKENS = new Set<string>([
    'stale_ref',
    'menu_bar_title',
    'invalid_args',
    'invalid_argument',
    'window_not_found',
    'window_moved',
    'op_budget_exceeded',
    'script_timeout',
    'aborted',
    'app_frontmost',
    'interrupted',
]);

const BLOCKING_NON_FG_POLICY_TOKENS = new Set<string>([
    'secure_field',
    'secure_field_refused',
    'password_field',
    'user_idle',
    'app_denied',
    'app_not_allowed',
    'app_not_locked',
    'app_needs_permission',
    'app_blocked_by_user',
    'app_not_found',
    'app_locked',
    'app_busy',
    'app_identity_changed',
    'background_not_allowed',
    'action_denied',
    'key_denied',
    'system_hotkey_denied',
    'wait_for_user',
    'screen_locked',
    'screen_changed',
    'window_protected',
    'window_control',
    'needs_confirmation',
    'needs_confirmation_unsupported',
    'confirmation_required',
    'confirmation_declined',
    'confirmation_timeout',
    'confirmation_not_recorded',
    'user_denied_sensitive_action',
    'sensitive_action_not_confirmed',
    'permission_denied',
    'permission_missing',
    'consent_required',
    'gate_unsupported',
    'confinement_outdated',
    'tcc_revoked',
    'desktop_in_use',
    'desktop_busy',
    'no_desktop_actuator',
    'parked_op_unavailable',
    'circuit_breaker',
    'invalid_desktop_response',
    'script_rejected',
    'try_background_first',
    'foreground_takeover_required',
    'foreground_not_declared',
    'foreground_disabled',
    'agent_stopped',
    'agent_paused',
    'stopped',
    'cancelled',
    'user_takeover',
    'user_stop',
    'covered_by_overlay',
]);

export const NON_FG_POLICY_TOKENS: ReadonlySet<string> = new Set([
    ...CALLER_SYNTAX_NON_FG_TOKENS,
    ...BLOCKING_NON_FG_POLICY_TOKENS,
]);

const COMPOUND_BLOCKING_POLICY_TOKENS = [
    ...BLOCKING_NON_FG_POLICY_TOKENS,
].filter((t) => t.includes('_'));

const COMPOUND_CALLER_NON_FG_TOKENS = [
    ...CALLER_SYNTAX_NON_FG_TOKENS,
].filter((t) => t.includes('_') && t !== 'app_frontmost');

const COMPOUND_NON_FG_POLICY_TOKENS = [...NON_FG_POLICY_TOKENS].filter((t) =>
    t.includes('_'),
);

const WAIT_FOR_USER_POLICY_TOKENS = new Set([
    'user_idle',
    'screen_locked',
    'wait_for_user',
]);

export type BgImmediateStructuralNoneReason =
    | 'NON_STANDARD_WINDOW'
    | 'WINDOW_UNIDENTIFIED'
    | 'BRIDGE_DEGRADED'
    | 'BRIDGE_UNAVAILABLE';

/** Closed `(reason, codeBase)` pairs eligible for BG `NONE -> FOREGROUND_STEP` promotion. */
const BG_IMMEDIATE_STRUCTURAL_NONE_PAIRS: Readonly<
    Record<BgImmediateStructuralNoneReason, ReadonlySet<string>>
> = {
    NON_STANDARD_WINDOW: new Set([
        'non_standard_window',
        'no_standard_window',
        'window_minimized',
        'window_off_screen',
        'offscreen_or_minimized',
        'window_hidden_while_inactive',
        'hides_on_deactivate',
        'deactivated_hidden',
        'window_fullscreen',
        'native_fullscreen',
        'space_switch',
    ]),
    WINDOW_UNIDENTIFIED: new Set([
        'window_unidentified',
        'window_ambiguous',
        'ancestry_truncated',
        'window_mismatch',
    ]),
    BRIDGE_DEGRADED: new Set([
        'degraded',
        'bridge_degraded',
        'bg_win_ptr_degraded',
    ]),
    BRIDGE_UNAVAILABLE: new Set(['bridge_unavailable', 'no_process']),
};

/** Trims whitespace and normalizes camelCase/PascalCase to lowercase snake_case. */
function normalizePolicyCode(raw: string): string {
    return raw
        .trim()
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
        .toLowerCase();
}

/** Trimmed, lowercased head token before `:` of an `unsupported.code`. */
export function unsupportedCodeBase(raw: string | undefined | null): string {
    return (raw ?? '').trim().split(':')[0].trim().toLowerCase();
}

/** Matches foreground post-raise or overlay cover codes (`covered_after_raise*`, `covered_by_overlay*`). */
export function isFgPostRaiseCoverCode(raw: string | undefined | null): boolean {
    const norm = unsupportedCodeBase(normalizePolicyCode(raw ?? ''));
    return /^covered_(?:after_raise|by_overlay)(?:$|[^a-z0-9])/.test(norm);
}

function hasSecureMarker(norm: string): boolean {
    const s = norm.replace(/[\s-]+/g, '_');
    return (
        s.includes('secure_field') ||
        s.includes('secure_text_field') ||
        s.includes('secure_event_input') ||
        s.includes('axsecuretextfield') ||
        s.includes('ax_secure_text_field') ||
        s.includes('password')
    );
}

function hasMenuBarTitleMarker(norm: string): boolean {
    return norm.replace(/[\s-]+/g, '_').includes('menu_bar_title');
}

function hasSecureOrMenuBarMarker(norm: string): boolean {
    return hasSecureMarker(norm) || hasMenuBarTitleMarker(norm);
}

function hasUnderscoreBoundedToken(seg: string, tok: string): boolean {
    return (
        seg === tok ||
        seg.startsWith(`${tok}_`) ||
        seg.endsWith(`_${tok}`) ||
        seg.includes(`_${tok}_`)
    );
}

export interface HasNonFgPolicyTokenOptions {
    allowAppFrontmost?: boolean;
}

/**
 * True if `raw` (full value, any `:` segment, any non-`[a-z0-9_]` token, any
 * `covered_by_`/`covered_` policy tail, any underscore-joined compound policy
 * token, or any camelCase/snake_case secure/password/menu-bar marker) carries a
 * never-unlock policy or caller-syntax stop.
 */
export function hasNonFgPolicyToken(
    raw: string | undefined | null,
    opts?: HasNonFgPolicyTokenOptions,
): boolean {
    if (!raw) {
        return false;
    }
    const norm = normalizePolicyCode(raw);
    if (!norm) {
        return false;
    }
    if (hasSecureOrMenuBarMarker(norm)) {
        return true;
    }
    const allowFront = opts?.allowAppFrontmost === true;
    const isBlockedAtom = (tok: string): boolean => {
        if (!tok || (allowFront && tok === 'app_frontmost')) {
            return false;
        }
        if (
            tok.startsWith('url_') ||
            tok.includes('_url_') ||
            /^covered_by_overlay(?:$|[^a-z0-9])/.test(tok) ||
            NON_FG_POLICY_TOKENS.has(tok)
        ) {
            return true;
        }
        for (const c of COMPOUND_NON_FG_POLICY_TOKENS) {
            if (allowFront && c === 'app_frontmost') {
                continue;
            }
            if (hasUnderscoreBoundedToken(tok, c)) {
                return true;
            }
        }
        return false;
    };
    const isBlockedSeg = (seg: string): boolean => {
        if (!seg) {
            return false;
        }
        if (isBlockedAtom(seg)) {
            return true;
        }
        if (seg.startsWith('covered_by_')) {
            const rem = seg.slice('covered_by_'.length);
            if (rem && isBlockedAtom(rem)) {
                return true;
            }
        }
        if (seg.startsWith('covered_')) {
            const rem = seg.slice('covered_'.length);
            if (rem && isBlockedAtom(rem)) {
                return true;
            }
        }
        return false;
    };
    return (
        isBlockedSeg(norm) ||
        norm.split(':').some((seg) => isBlockedSeg(seg.trim())) ||
        norm.split(/[^a-z0-9_]+/).some(isBlockedSeg)
    );
}

/** True when `raw` denotes a user-idle / screen-locked `WAIT_FOR_USER` policy stop. */
export function isWaitForUserPolicyToken(raw: string | undefined | null): boolean {
    if (!raw) {
        return false;
    }
    const norm = normalizePolicyCode(raw);
    if (!norm) {
        return false;
    }
    return norm.split(/[^a-z0-9_]+/).some((seg) => {
        if (!seg) {
            return false;
        }
        if (WAIT_FOR_USER_POLICY_TOKENS.has(seg)) {
            return true;
        }
        for (const t of WAIT_FOR_USER_POLICY_TOKENS) {
            if (hasUnderscoreBoundedToken(seg, t)) {
                return true;
            }
        }
        return false;
    });
}

/**
 * Maps a raw policy-tainted `unsupported.code` (including values outside the
 * wire `/^[a-z0-9_:A-Z]{1,64}$/` pattern) to a safe canonical policy code so
 * wire sanitization never strips a policy veto down to `''`.
 *
 * Priority across all delimited segments:
 * 1. Secure/password markers (`secure_field`, `secure_text_field`,
 *    `secure_event_input`, `axsecuretextfield`, `password`, including space-,
 *    hyphen-, and camelCase variants) -> `'secure_field'`.
 * 2. Blocking policy / `WAIT_FOR_USER` / `url_*` / `covered_by_overlay` tokens
 *    (so caller-syntax or `app_frontmost` prefixes never shadow a hard policy
 *    stop).
 * 3. `menu_bar_title` and non-`app_frontmost` caller-syntax tokens.
 * 4. Pure `app_frontmost` only when every segment is `'app_frontmost'`; any
 *    extra non-`app_frontmost` token falls back to `'gate_unsupported'` so
 *    malformed compound codes never pass `isPureAppFrontmostAskUser`.
 */
export function canonicalNonFgPolicyCode(raw: string): string {
    const norm = normalizePolicyCode(raw);
    if (hasSecureMarker(norm)) {
        return 'secure_field';
    }
    const segs = norm.split(/[^a-z0-9_]+/).filter(Boolean);
    for (const seg of segs) {
        if (/^covered_by_overlay(?:$|[^a-z0-9])/.test(seg)) {
            return 'covered_by_overlay';
        }
        if (seg.startsWith('url_') && /^[a-z0-9_]{1,64}$/.test(seg)) {
            return seg;
        }
        if (BLOCKING_NON_FG_POLICY_TOKENS.has(seg)) {
            return seg;
        }
        for (const pfx of ['covered_by_', 'covered_']) {
            if (seg.startsWith(pfx)) {
                const rem = seg.slice(pfx.length);
                if (rem.startsWith('url_') && /^[a-z0-9_]{1,64}$/.test(rem)) {
                    return rem;
                }
                if (BLOCKING_NON_FG_POLICY_TOKENS.has(rem)) {
                    return rem;
                }
            }
        }
    }
    for (const seg of segs) {
        for (const c of COMPOUND_BLOCKING_POLICY_TOKENS) {
            if (hasUnderscoreBoundedToken(seg, c)) {
                return c;
            }
        }
        if (seg.includes('_url_')) {
            return 'url_blocked';
        }
    }
    if (hasMenuBarTitleMarker(norm)) {
        return 'menu_bar_title';
    }
    for (const seg of segs) {
        if (seg !== 'app_frontmost' && CALLER_SYNTAX_NON_FG_TOKENS.has(seg)) {
            return seg;
        }
        for (const pfx of ['covered_by_', 'covered_']) {
            if (seg.startsWith(pfx)) {
                const rem = seg.slice(pfx.length);
                if (rem !== 'app_frontmost' && CALLER_SYNTAX_NON_FG_TOKENS.has(rem)) {
                    return rem;
                }
            }
        }
    }
    for (const seg of segs) {
        for (const c of COMPOUND_CALLER_NON_FG_TOKENS) {
            if (hasUnderscoreBoundedToken(seg, c)) {
                return c;
            }
        }
    }
    if (segs.length > 0 && segs.every((s) => s === 'app_frontmost')) {
        return 'app_frontmost';
    }
    return 'gate_unsupported';
}

/** True if `(reason, codeBase)` is in the closed BG `NONE -> FOREGROUND_STEP` structural set. */
export function isBgImmediateStructuralNonePair(
    reason: string | undefined,
    codeBase: string | undefined,
): boolean {
    if (!reason || !codeBase) {
        return false;
    }
    return (
        (BG_IMMEDIATE_STRUCTURAL_NONE_PAIRS as Readonly<Record<string, ReadonlySet<string> | undefined>>)[
            reason
        ]?.has(codeBase) === true
    );
}

export type ConfirmTier = 'standard' | 'hard';

export type DriverErrorCode =
    | 'PERMISSION_MISSING'
    | 'ACTION_FAILED'
    | 'NOT_IMPLEMENTED'
    | 'USER_TAKEOVER'
    | 'USER_IDLE'
    | 'AGENT_STOPPED'
    | 'AGENT_PAUSED'
    | 'APP_DENIED'
    | 'APP_NOT_ALLOWED'
    | 'APP_NOT_LOCKED'
    | 'APP_NOT_FOUND'
    | 'APP_BLOCKED_BY_USER'
    | 'APP_NEEDS_PERMISSION'
    | 'APP_IDENTITY_CHANGED'
    | 'APP_FRONTMOST'
    | 'BACKGROUND_NOT_ALLOWED'
    | 'URL_BLOCKED'
    | 'URL_NEEDS_PERMISSION'
    | 'URL_UNREADABLE'
    | 'URL_POLICY_BLOCKED'
    | 'URL_POLICY_UNAVAILABLE'
    | 'KEY_DENIED'
    | 'SYSTEM_HOTKEY_DENIED'
    | 'SCREEN_LOCKED'
    | 'SCREEN_CHANGED'
    | 'STALE_REF'
    | 'WINDOW_OFF_DISPLAY'
    | 'WINDOW_OFF_SCREEN'
    | 'WINDOW_MINIMIZED'
    | 'WINDOW_MINIMIZED_OR_CLOSED'
    | 'WINDOW_PROTECTED'
    | 'WINDOW_GEOMETRY_CHANGED'
    | 'NO_WINDOW'
    | 'TARGET_CHANGED'
    | 'OCCLUDED_FRAME_THROTTLED'
    | 'ELEMENT_NOT_FOUND'
    | 'ELEMENT_DISABLED'
    | 'AX_ACTION_FAILED'
    | 'ACTION_NOT_SUPPORTED'
    | 'VALUE_NOT_APPLIED'
    | 'NO_AX_ACTION'
    | 'SELECTION_UNCHANGED'
    | 'HOVER_OCCLUDED'
    | 'POINTER_BUSY'
    | 'SECURE_FIELD_REFUSED'
    | 'GATE_UNSUPPORTED'
    | 'CONFIRMATION_REQUIRED'
    | 'CONFIRMATION_DECLINED'
    | 'CONFIRMATION_NOT_RECORDED'
    | 'PARKED_OP_UNAVAILABLE'
    | 'FOREGROUND_NOT_DECLARED'
    | 'INVALID_ARGUMENT'
    | (string & {});

export type UnsupportedReasonName =
    | 'UNSPECIFIED'
    | 'REASON_UNSPECIFIED'
    | 'NO_AX_ACTION'
    | 'ACTION_NOT_SUPPORTED'
    | 'VALUE_NOT_APPLIED'
    | 'SELECTION_UNCHANGED'
    | 'KEY_DENIED'
    | 'NON_STANDARD_WINDOW'
    | 'WINDOW_UNIDENTIFIED'
    | 'WINDOW_MINIMIZED'
    | 'WINDOW_OFF_DISPLAY'
    | 'WINDOW_OFF_SCREEN'
    | 'WINDOW_PROTECTED'
    | 'TARGET_COVERED'
    | 'APP_FRONTMOST'
    | 'BRIDGE_DEGRADED'
    | 'BRIDGE_UNAVAILABLE'
    | 'BG_INPUT_DISABLED'
    | 'SECURE_FIELD'
    | 'OCCLUDED'
    | 'FOREGROUND_REQUIRED'
    | (string & {});

export type UnsupportedFallbackName =
    | 'UNSPECIFIED'
    | 'NONE'
    | 'AX_ACTION'
    | 'AX_KEY'
    | 'AX_TYPE'
    | 'CLICK_REF'
    | 'FOREGROUND_STEP'
    | 'WAIT_FOR_USER'
    | 'ASK_USER'
    | (string & {});

export interface DriverUnsupported {
    reason?: UnsupportedReasonName;
    fallback?: UnsupportedFallbackName;
    code?: string;
    detail?: string;
    ref?: string;
    attemptedRoutes?: string[];
}

export interface ForegroundStepOutcome {
    app: string;
    restoredFront: boolean;
    restoredBundleId: string;
    skipped: string;
    pointerRestored?: boolean;
    pointerSkipped?: string;
}

export type SelfHubBounceKind = 'frontmost' | 'point' | 'after_action';

export interface ComputerDriverErrorOptions {
    blockedHost?: string;
    appId?: string;
    reason?: string;
    unsupported?: DriverUnsupported;
    foregroundStep?: ForegroundStepOutcome;
    pid?: number;
    isSelfHub?: boolean;
    selfHubBounce?: SelfHubBounceKind;
    fgSessionOpened?: boolean;
}

/** A failed driver call. Its message reaches the model as is. */
export class ComputerDriverError extends Error {
    readonly code: DriverErrorCode;
    readonly blockedHost?: string;
    readonly appId?: string;
    readonly reason?: string;
    readonly unsupported?: DriverUnsupported;
    readonly foregroundStep?: ForegroundStepOutcome;
    readonly pid?: number;
    readonly isSelfHub?: boolean;
    readonly selfHubBounce?: SelfHubBounceKind;
    readonly fgSessionOpened?: boolean;

    constructor(
        code: DriverErrorCode,
        message: string,
        options?: ComputerDriverErrorOptions,
    ) {
        super(message);
        this.code = code;
        this.name = 'ComputerDriverError';
        this.blockedHost = options?.blockedHost;
        this.appId = options?.appId;
        this.reason = options?.reason;
        this.unsupported = options?.unsupported;
        this.foregroundStep = options?.foregroundStep;
        this.pid = options?.pid;
        this.isSelfHub = options?.isSelfHub;
        this.selfHubBounce = options?.selfHubBounce;
        this.fgSessionOpened = options?.fgSessionOpened;
    }
}

/** Normalizes a wire confirmation tier, failing closed to `'hard'`. */
export function normalizeConfirmTier(raw: unknown): ConfirmTier {
    return raw === 'standard' ? 'standard' : 'hard';
}

export interface ComputerGatedInfo {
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
}

export interface ComputerGatedErrorOptions {
    fgSessionOpened?: boolean;
}

/**
 * The surface's Layer 1 gate stopped the call (it was sent with `gate`): the
 * op did NOT run. Not a failure the model sees: the actuator parks the op.
 */
export class ComputerGatedError extends ComputerDriverError {
    readonly gated: ComputerGatedInfo;

    constructor(gated: ComputerGatedInfo, options?: ComputerGatedErrorOptions) {
        super('ACTION_FAILED', "ACTION_FAILED: the op needs the user's confirmation", {
            appId: gated.bundleId || undefined,
            ...(options?.fgSessionOpened !== undefined
                ? { fgSessionOpened: options.fgSessionOpened }
                : {}),
        });
        this.gated = gated;
        this.name = 'ComputerGatedError';
    }
}
