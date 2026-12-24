/**
 * @fileoverview P0-1A H2: the "Always allow / Never allow" choice from the
 * AUIT consent card in the Hub UI.
 *
 * The card names an app with an untrusted key (a bundle id or display name
 * from the model's request). {@link AppConsent.view} resolves it read-only
 * through the helper's code_identity (never launches the app, reads only
 * bundles in standard locations, no prompt) and answers what the card shows:
 * the app's verified name and icon, its tier, whether "Always" can be offered
 * and a one-time token. {@link AppConsent.choose} records the user's choice
 * for that token only:
 *
 * - the token is bound to the Hub UI frame (webContents id) that fetched it,
 *   lives 2 minutes and is used once;
 * - no choice before a 500 ms dwell after the card fetched it (a click meant
 *   for something else lands on nothing);
 * - "Always" only for a normal-tier app with a verified signing identity, and
 *   only if the identity read again at the click still matches the one shown
 *   (an app swapped in the meantime gets "ask");
 * - the IPC adds: Hub UI top frame only, focused window; the preload adds:
 *   a real user activation in that frame.
 *
 * Nothing here reads or writes the policy store before the user's choice, so
 * showing the card never touches the Keychain.
 */

import { randomBytes } from 'crypto';
import { sameAppId } from './appIdCodec';
import { appIconDataUrlOf } from './appIconFormat';
import type {
  AppPolicyChoice,
  AppPolicyWriteMeta,
  AppPolicyWriteResult,
  StoredAppIdentity,
} from './appPolicyStore';
import { appTierOf, type AppTier } from './appTiers';

export interface CodeIdentity {
  bundleId: string;
  appName: string;
  verified: boolean;
  platform?: boolean;
  teamId?: string;
  signingId?: string;
  signerSha256?: string;
  signerAnchor?: string;
  reason?: string;
  iconPng?: string;
}

export interface CodeIdentityReadOptions {
  icon?: boolean;
  softTimeout?: boolean;
  onlyIfRunning?: boolean;
}

export interface AppConsentStore {
  generation?: () => number;
  mutationEpoch?: () => number;
  set(
    bundleId: string,
    choice: AppPolicyChoice,
    meta: AppPolicyWriteMeta,
  ): AppPolicyWriteResult;
}

export interface AppConsentDeps {
  identity: (
    appKey: string,
    opts: CodeIdentityReadOptions,
  ) => Promise<CodeIdentity | undefined>;
  store: () => AppConsentStore;
  now?: () => number;
  log?: (message: string) => void;
}

export interface AppConsentView {
  token: string;
  bundleId: string;
  name: string;
  iconDataUrl: string | null;
  tier: AppTier;
  canAlways: boolean;
  identityVerified: boolean;
}

export interface AppConsentChooseOptions {
  beforeWrite?: () => boolean;
}

export type AppConsentChooseResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'unavailable'
        | 'not_shown'
        | 'too_soon'
        | 'denied'
        | 'cannot_always';
    };

interface PendingConsent {
  viewer: number;
  bundleId: string;
  name: string;
  identity?: StoredAppIdentity;
  canAlways: boolean;
  issuedAt: number;
}

export const CONSENT_TOKEN_TTL_MS = 120000;
export const CONSENT_MIN_DWELL_MS = 500;

/** Tokens kept at once (older ones are dropped first). */
const MAX_TOKENS = 32;
const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

/** Pure: an untrusted app key the card may ask about. */
export function validAppKey(k: unknown): k is string {
  return (
    typeof k === 'string' &&
    k.trim().length > 0 &&
    k.length <= 255 &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(k)
  );
}

/** Pure: the store's identity for a verified code identity. */
export function storedIdentityOf(
  id: Pick<CodeIdentity, 'verified' | 'platform' | 'teamId'>,
): StoredAppIdentity | undefined {
  if (!id.verified) {
    return undefined;
  }
  if (id.platform) {
    return { platform: true };
  }
  return id.teamId ? { teamId: id.teamId } : undefined;
}

/** Pure: the same app and signer (bundle id case-insensitively). */
export function sameIdentity(
  a: { bundleId: string; identity?: StoredAppIdentity },
  b: Pick<CodeIdentity, 'bundleId' | 'verified' | 'platform' | 'teamId'>,
): boolean {
  const bi = storedIdentityOf(b);
  return (
    !!a.identity &&
    !!bi &&
    sameAppId(a.bundleId, b.bundleId) &&
    (a.identity.teamId ?? '') === (bi.teamId ?? '') &&
    (a.identity.platform === true) === (bi.platform === true)
  );
}

export class AppConsent {
  private readonly deps: AppConsentDeps;
  private readonly tokens = new Map<string, PendingConsent>();
  private readonly now: () => number;

  constructor(deps: AppConsentDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** What the card shows for `appKey`, or null (no such app, or off). */
  async view(appKey: string, viewer: number): Promise<AppConsentView | null> {
    if (!validAppKey(appKey)) {
      return null;
    }
    let id: CodeIdentity | undefined;
    try {
      id = await this.deps.identity(appKey.trim(), { icon: true });
    } catch (err) {
      this.deps.log?.(`[AppConsent] code_identity failed: ${String(err)}`);
      return null;
    }
    if (!id) {
      return null;
    }
    const tier = appTierOf(id.bundleId);
    const identity = storedIdentityOf(id);
    const canAlways = tier === 'normal' && !!identity;
    this.prune(true);
    const token = randomBytes(16).toString('base64url');
    this.tokens.set(token, {
      viewer,
      bundleId: id.bundleId,
      name: id.appName.slice(0, 256),
      ...(identity ? { identity } : {}),
      canAlways,
      issuedAt: this.now(),
    });
    return {
      token,
      bundleId: id.bundleId,
      name: id.appName.slice(0, 256),
      iconDataUrl: appIconDataUrlOf(id.iconPng),
      tier,
      canAlways,
      identityVerified: !!identity,
    };
  }

  /**
   * Records the user's choice for the card's token (see the fileoverview).
   * The caller has checked the frame and focus.
   */
  async choose(
    token: unknown,
    choice: unknown,
    viewer: number,
    opts?: AppConsentChooseOptions,
  ): Promise<AppConsentChooseResult> {
    if (
      typeof token !== 'string' ||
      !TOKEN_RE.test(token) ||
      (choice !== 'always' && choice !== 'never')
    ) {
      return { ok: false, reason: 'unavailable' };
    }
    this.prune(false);
    const p = this.tokens.get(token);
    if (!p || p.viewer !== viewer) {
      return { ok: false, reason: 'not_shown' };
    }
    if (this.now() - p.issuedAt < CONSENT_MIN_DWELL_MS) {
      return { ok: false, reason: 'too_soon' };
    }
    // Used once from here, whatever the outcome.
    this.tokens.delete(token);
    if (appTierOf(p.bundleId) === 'denied') {
      return { ok: false, reason: 'denied' };
    }
    if (choice === 'always') {
      if (!p.canAlways) {
        return { ok: false, reason: 'cannot_always' };
      }
      const st = this.deps.store();
      const genBefore = st.generation?.();
      const epochBefore = st.mutationEpoch?.();
      let fresh: CodeIdentity | undefined;
      try {
        fresh = await this.deps.identity(p.bundleId, {});
      } catch (_e) {
        fresh = undefined;
      }
      if (!fresh || !sameIdentity(p, fresh)) {
        this.deps.log?.(
          `[AppConsent] ${p.bundleId}: identity changed or unreadable since the card was shown; not stored`,
        );
        return { ok: false, reason: 'cannot_always' };
      }
      const stAfter = this.deps.store();
      if (
        (genBefore !== undefined && stAfter.generation?.() !== genBefore) ||
        (epochBefore !== undefined &&
          stAfter.mutationEpoch?.() !== epochBefore) ||
        (opts?.beforeWrite && !opts.beforeWrite())
      ) {
        // Another policy write (e.g. Never, Ask, or Revoke all) occurred while
        // code_identity was in flight; never silently overwrite the newer choice.
        return { ok: false, reason: 'unavailable' };
      }
    } else if (opts?.beforeWrite && !opts.beforeWrite()) {
      return { ok: false, reason: 'unavailable' };
    }
    const r = this.deps.store().set(p.bundleId, choice, {
      name: p.name,
      ...(p.identity ? { identity: p.identity } : {}),
    });
    if (r.ok) {
      return r;
    }
    switch (r.reason) {
      case 'denied':
        return { ok: false, reason: 'denied' };
      case 'never_always':
        return { ok: false, reason: 'cannot_always' };
      default:
        return { ok: false, reason: 'unavailable' };
    }
  }

  /** Drops expired tokens, then (before adding one) the oldest at the cap. */
  private prune(makeRoom: boolean): void {
    const t = this.now();
    for (const [k, p] of this.tokens) {
      if (t - p.issuedAt > CONSENT_TOKEN_TTL_MS) {
        this.tokens.delete(k);
      }
    }
    while (makeRoom && this.tokens.size >= MAX_TOKENS) {
      const oldest = this.tokens.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.tokens.delete(oldest);
    }
  }
}
