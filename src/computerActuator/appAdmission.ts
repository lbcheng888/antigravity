/**
 * @fileoverview P0-1A on the wire: the user's persistent app policies (the
 * Hub's AppPolicyStore) as the actuator sees them.
 *
 * - The Hello lists them (`persisted_app_policies`, only while P0-1B's
 *   sensitive_action_confirmation is advertised), so the LS can admit an
 *   "Always" app without a consent card and never offer a "Never" app.
 * - Each request is checked against them, whatever the LS sent:
 *   - "Never" apps are refused (APP_BLOCKED_BY_USER): never in a policy's
 *     allowed apps, never focused or bound;
 *   - `always_admitted_bundle_ids` (within locked_bundle_ids) must still be
 *     "Always" here (else APP_NEEDS_PERMISSION) and keep their verified code
 *     identity (else APP_IDENTITY_CHANGED, and the host drops the "Always");
 *   - "Always" is background only: foreground input or focus on an
 *     always-admitted app is refused (APP_NEEDS_PERMISSION).
 */
import { create } from '@bufbuild/protobuf';
import { createHash } from 'crypto';
import { appIdKey, normalizeAppId } from '../computer/appIdCodec';
import {
    type ComputerAppPolicy,
    ComputerAppPolicy_Policy,
    ComputerAppPolicySchema,
} from '../proto/computer_payload_pb';

export const MAX_HELLO_POLICIES = 64;
const MAX_NAMES = 4;
const MAX_NAME_BYTES = 64;

export interface PersistedAppPolicyEntry {
    bundleId: string;
    teamId?: string;
    platform?: boolean;
    policy: 'always' | 'never';
    names: string[];
}

export interface AdmissionSetsInput {
    entries: readonly PersistedAppPolicyEntry[];
    lockedBundleIds: readonly string[];
    alwaysAdmittedBundleIds: readonly string[];
    foregroundAlwaysBundleIds?: readonly string[];
}

export interface AdmissionSets {
    blocked: Set<string>;
    admitted: Set<string>;
    notAlways: string[];
    foregroundAdmitted: Set<string>;
    foregroundNotAlways: string[];
}

export interface RemappedRefusal {
    code: 'APP_BLOCKED_BY_USER' | 'APP_NEEDS_PERMISSION';
    text: string;
}

function truncBytes(s: string, max: number): string {
    let out = '';
    for (const ch of s) {
        if (Buffer.byteLength(out + ch, 'utf8') > max) {
            break;
        }
        out += ch;
    }
    return out;
}

/** Pure: the Hello's persisted_app_policies (<= 64; names <= 4 x 64 B). */
export function helloPoliciesOf(
    entries: readonly PersistedAppPolicyEntry[],
): ComputerAppPolicy[] {
    return [...entries]
        .sort((a, b) => (a.bundleId < b.bundleId ? -1 : 1))
        .slice(0, MAX_HELLO_POLICIES)
        .map((e) => {
            const names: string[] = [];
            for (const n of e.names) {
                const t = truncBytes(n.trim(), MAX_NAME_BYTES);
                if (t && !names.includes(t) && names.length < MAX_NAMES) {
                    names.push(t);
                }
            }
            return create(ComputerAppPolicySchema, {
                bundleId: e.bundleId,
                teamId: e.platform ? '' : (e.teamId ?? ''),
                platform: e.platform === true,
                policy:
                    e.policy === 'always'
                        ? ComputerAppPolicy_Policy.ALWAYS
                        : ComputerAppPolicy_Policy.NEVER,
                names,
            });
        });
}

/** Pure: a short key of the policies for the advert key (changes re-send). */
export function policiesKey(
    entries: readonly PersistedAppPolicyEntry[],
): string {
    if (entries.length === 0) {
        return '';
    }
    const canon = helloPoliciesOf(entries).map((p) => [
        appIdKey(p.bundleId),
        p.policy,
        p.teamId,
        p.platform,
        p.names,
    ]);
    return createHash('sha256')
        .update(JSON.stringify(canon))
        .digest('hex')
        .slice(0, 16);
}

/** Pure: the sets for a request. */
export function admissionSetsOf(o: AdmissionSetsInput): AdmissionSets {
    const {
        entries,
        lockedBundleIds,
        alwaysAdmittedBundleIds,
        foregroundAlwaysBundleIds = [],
    } = o;
    const blocked = new Set(
        entries
            .filter((e) => e.policy === 'never')
            .map((e) => appIdKey(e.bundleId)),
    );
    const always = new Set(
        entries
            .filter((e) => e.policy === 'always')
            .map((e) => appIdKey(e.bundleId)),
    );
    const locked = new Set(lockedBundleIds.map(appIdKey));
    const admitted = new Set(
        alwaysAdmittedBundleIds.map(appIdKey).filter((b) => locked.has(b)),
    );
    const foregroundAdmitted = new Set(
        foregroundAlwaysBundleIds
            .map(normalizeAppId)
            .filter((b) => b.length > 0),
    );
    return {
        blocked,
        admitted,
        notAlways: [...admitted].filter((b) => !always.has(b)),
        foregroundAdmitted,
        foregroundNotAlways: [...foregroundAdmitted].filter((b) => !always.has(b)),
    };
}

export const ADMISSION_TEXT = {
    blocked: (app: string): string =>
        `APP_BLOCKED_BY_USER: the user set ${app} to Never allow on this Mac; the agent may not use it. Use another approach or ask the user to do this step.`,
    identityChanged: (app: string): string =>
        `APP_IDENTITY_CHANGED: ${app} is not the app the user set to Always allow (its code signature changed), so its Always allow was removed. Ask the user for consent before using it again.`,
    notAlways: (app: string): string =>
        `APP_NEEDS_PERMISSION: ${app} is no longer set to Always allow on this Mac; ask the user for consent before using it.`,
    unverified: (app: string): string =>
        `APP_NEEDS_PERMISSION: the AGY Hub could not verify ${app}'s code signature, so its Always allow doesn't apply now; ask the user for consent before using it.`,
    backgroundOnly: (app: string): string =>
        `APP_NEEDS_PERMISSION: ${app} is allowed only in the background (Always allow); foreground input to it needs the user's consent in this conversation.`,
    foregroundAlwaysRequiresForeground: (): string =>
        'FOREGROUND_NOT_DECLARED: foreground_always_bundle_ids requires foreground=true on the request; nothing was performed.',
};

/**
 * Pure: the code and text a surface refusal maps to under the policies: an
 * app refused as not allowed/locked is "blocked by the user" when it is a
 * "Never" app, and "needs permission" when it is always-admitted (only
 * background calls reach it). Undefined: keep the surface's error.
 */
export function remapRefusal(
    code: string,
    appId: string | undefined,
    sets: Pick<AdmissionSets, 'blocked' | 'admitted'>,
): RemappedRefusal | undefined {
    if (!appId || (code !== 'APP_NOT_ALLOWED' && code !== 'APP_NOT_LOCKED')) {
        return undefined;
    }
    const b = appIdKey(appId);
    if (sets.blocked.has(b)) {
        return { code: 'APP_BLOCKED_BY_USER', text: ADMISSION_TEXT.blocked(appId) };
    }
    if (sets.admitted.has(b)) {
        return {
            code: 'APP_NEEDS_PERMISSION',
            text: ADMISSION_TEXT.backgroundOnly(appId),
        };
    }
    return undefined;
}
