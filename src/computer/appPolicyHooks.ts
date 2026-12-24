import {
  sameIdentity,
  type CodeIdentity,
  type CodeIdentityReadOptions,
} from './appConsent';
import { appIdKey, sameAppId } from './appIdCodec';
import type {
  AppPolicyDecision,
  AppPolicyEntry,
  AppPolicyWriteMeta,
  AppPolicyWriteResult,
  StoredAppIdentity,
} from './appPolicyStore';

export type AdvertisedAppPolicyEntry =
  | { bundleId: string; policy: 'never'; names: string[] }
  | {
      bundleId: string;
      policy: 'always';
      platform?: true;
      teamId?: string;
      names: string[];
    };

export type VerifyIdentityResult = 'ok' | 'absent' | 'unverified' | 'changed';

export interface AppPolicyHooksStore {
  list(): AppPolicyEntry[];
  policyOf(bundleId: string, identity?: StoredAppIdentity): AppPolicyDecision;
  set(
    bundleId: string,
    choice: AppPolicyDecision,
    meta: AppPolicyWriteMeta,
  ): AppPolicyWriteResult;
  noteUsed(bundleId: string): AppPolicyWriteResult;
}

export interface AppPolicyHooksDeps {
  store: () => AppPolicyHooksStore;
  codeIdentity: (
    bundleId: string,
    opts: CodeIdentityReadOptions,
  ) => Promise<CodeIdentity | undefined>;
  now?: () => number;
  log?: (message: string) => void;
  onRevoked?: () => void;
}

export interface AppPolicyHooks {
  entries: () => AdvertisedAppPolicyEntry[];
  verifyIdentity: (bundleId: string) => Promise<VerifyIdentityResult>;
  onIdentityChanged: (bundleId: string) => void;
  onUsed: (bundleId: string) => void;
}

interface RevokedEntryRecord {
  addedAt: number | undefined;
  identity: string;
}

export const IDENTITY_OK_CACHE_MS = 30000;

function identityKey(id?: StoredAppIdentity): string {
  if (!id) {
    return '';
  }
  return id.platform ? 'platform' : `team:${id.teamId ?? ''}`;
}

export function appPolicyHooks(deps: AppPolicyHooksDeps): AppPolicyHooks {
  const now = deps.now ?? Date.now;
  /**
   * Revoked stale entries (lowercased bundleId -> {addedAt, identity}) so a
   * revoked entry stays suppressed even if persistence failed AND unrelated
   * store writes (such as noteUsed on another app) occur, while a later user
   * re-allow (new addedAt or new identity) takes effect without Hub restart.
   */
  const revokedEntry = new Map<string, RevokedEntryRecord>();
  const okUntil = new Map<string, number>();

  const isRevokedEntry = (e: AppPolicyEntry): boolean => {
    const r = revokedEntry.get(appIdKey(e.bundleId));
    if (!r) {
      return false;
    }
    return r.addedAt === e.addedAt && r.identity === identityKey(e.identity);
  };

  const find = (bundleId: string): AppPolicyEntry | undefined =>
    deps
      .store()
      .list()
      .find((e) => sameAppId(e.bundleId, bundleId));

  return {
    entries: () => {
      const s = deps.store();
      const out: AdvertisedAppPolicyEntry[] = [];
      for (const e of s.list()) {
        const p = s.policyOf(e.bundleId, e.identity);
        if (p === 'never') {
          out.push({ bundleId: e.bundleId, policy: 'never', names: [e.name] });
        } else if (p === 'always' && e.identity && !isRevokedEntry(e)) {
          out.push({
            bundleId: e.bundleId,
            policy: 'always',
            ...(e.identity.platform
              ? { platform: true }
              : { teamId: e.identity.teamId }),
            names: [e.name],
          });
        }
      }
      return out;
    },
    verifyIdentity: async (bundleId: string): Promise<VerifyIdentityResult> => {
      const key = appIdKey(bundleId);
      const e = find(bundleId);
      if (!e?.identity || isRevokedEntry(e)) {
        return 'unverified';
      }
      if ((okUntil.get(key) ?? 0) > now()) {
        return 'ok';
      }
      let id: CodeIdentity | undefined;
      try {
        id = await deps.codeIdentity(bundleId, {});
      } catch (err) {
        deps.log?.(
          `[AppPolicies] ${bundleId}: code identity unreadable: ${String(err)}`,
        );
        return 'unverified';
      }
      if (!id) {
        return 'absent';
      }
      if (!id.verified) {
        // Outside a readable location we can't tell; a bad, missing or
        // foreign signature is not the app the user allowed.
        return id.reason === 'location' ? 'unverified' : 'changed';
      }
      if (!sameIdentity({ bundleId: e.bundleId, identity: e.identity }, id)) {
        return 'changed';
      }
      okUntil.set(key, now() + IDENTITY_OK_CACHE_MS);
      return 'ok';
    },
    onIdentityChanged: (bundleId: string): void => {
      const key = appIdKey(bundleId);
      okUntil.delete(key);
      const e = find(bundleId);
      if (!e || e.policy !== 'always') {
        revokedEntry.set(key, {
          addedAt: e?.addedAt,
          identity: identityKey(e?.identity),
        });
        deps.onRevoked?.();
        return;
      }
      const r = deps.store().set(e.bundleId, 'ask', { name: e.name });
      revokedEntry.set(key, {
        addedAt: e.addedAt,
        identity: identityKey(e.identity),
      });
      if (!r.ok) {
        deps.log?.(
          `[AppPolicies] ${bundleId}: could not remove Always allow (${r.reason}); dropped until re-allowed or restart`,
        );
        deps.onRevoked?.();
      }
    },
    onUsed: (bundleId: string): void => {
      try {
        deps.store().noteUsed(bundleId);
      } catch (_e) {
        // Bookkeeping only.
      }
    },
  };
}
