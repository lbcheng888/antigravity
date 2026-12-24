/**
 * @fileoverview Persistent app permissions (P0-1A): the per-app policy the
 * user chose ("Always allow" / "Never allow"; absent = ask), stored by Hub
 * main, its only writer (security review B1).
 *
 * - File: `computer_app_policies.json` in userData, 0600, written atomically
 *   (temp + rename). Its contents carry an HMAC-SHA256 over the canonical
 *   entries; the HMAC key is 32 random bytes kept next to it encrypted with
 *   Electron `safeStorage` (the app's own Keychain item, bound to the Hub's
 *   code signature). An agent running as the user can edit the file but
 *   can't forge the MAC: a file that doesn't verify (or a key that can't be
 *   read) loads as "ask" for every app.
 * - Nothing touches safeStorage (the Keychain) until the file exists and is
 *   first read, or the user's first "Always"/"Never" choice is written: a
 *   user who never uses it never meets a Keychain prompt.
 * - The file carries a generation, +1 per write and covered by the MAC.
 *   Nothing checks it against a trusted counter yet, so restoring an older
 *   valid file + key pair rolls the policies back (residual risk; a
 *   monotonic Keychain counter compared on load closes it with no format
 *   change, pending a decision).
 * - No hot reload: the file is read once, then kept in memory with the
 *   Hub's own writes.
 * - "Always" is refused for hard-denied and never-always apps (appTiers.ts),
 *   and honored only with a verified signing identity (P0-1A H2).
 *
 * Nothing reads these policies for consent yet (the Hello field comes with
 * the google3 contract), so behaviour is unchanged until then.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import * as nodeFs from 'fs';
import * as path from 'path';
import { isAppId, sameAppId } from './appIdCodec';
import { appTierOf } from './appTiers';

export type AppPolicyChoice = 'always' | 'never';
export type AppPolicyDecision = AppPolicyChoice | 'ask';
export type AppPolicyStoreStatus = 'none' | 'ok' | 'tampered' | 'unavailable';

export interface StoredAppIdentity {
  teamId?: string;
  platform?: boolean;
}

export interface AppPolicyEntry {
  bundleId: string;
  name: string;
  policy: AppPolicyChoice;
  addedAt: number;
  lastUsedAt?: number;
  identity?: StoredAppIdentity;
}

export interface AppPolicyWriteMeta {
  name: string;
  identity?: StoredAppIdentity;
}

export type AppPolicyWriteResult =
  | { ok: true }
  | { ok: false; reason: 'invalid' | 'denied' | 'never_always' | 'full' | 'unavailable' };

export interface AppPolicyKeyWrap {
  available(): boolean;
  encrypt(plain: Buffer): Buffer;
  decrypt(cipher: Buffer): Buffer;
}

export interface AppPolicyFs {
  existsSync(filePath: string): boolean;
  readFileSync(filePath: string, encoding: BufferEncoding): string;
  writeFileSync(
    filePath: string,
    data: string,
    options?: { mode?: number },
  ): void;
  mkdirSync(dirPath: string, options?: { recursive?: boolean }): void;
  renameSync(oldPath: string, newPath: string): void;
  unlinkSync(filePath: string): void;
}

export interface AppPolicyStoreDeps {
  file: string;
  keyFile: string;
  keyWrap: () => AppPolicyKeyWrap;
  fs?: AppPolicyFs;
  now?: () => number;
  log?: (message: string) => void;
}

interface PolicyFilePayload {
  v?: unknown;
  gen?: unknown;
  entries?: unknown;
  mac?: unknown;
}

export const MAX_APP_POLICIES = 64;

const FORMAT = 1;

/** Pure: the bytes the MAC covers (stable key order). */
export function canonicalEntries(entries: readonly AppPolicyEntry[]): string {
  return JSON.stringify(
    [...entries]
      .sort((a, b) => (a.bundleId < b.bundleId ? -1 : 1))
      .map((e) => [
        e.bundleId,
        e.name,
        e.policy,
        e.identity?.teamId ?? '',
        e.identity?.platform === true,
        e.addedAt,
        e.lastUsedAt ?? 0,
      ]),
  );
}

/** The largest generation a file may carry (a JSON-safe integer). */
const MAX_GEN = 2 ** 31;

function macOf(key: Buffer, gen: number, entries: readonly AppPolicyEntry[]): string {
  return createHmac('sha256', key)
    .update(`v${FORMAT}\ngen=${gen}\n${canonicalEntries(entries)}`)
    .digest('hex');
}

function validEntry(e: unknown): e is AppPolicyEntry {
  if (!e || typeof e !== 'object' || Array.isArray(e)) {
    return false;
  }
  const o = e as Record<string, unknown>;
  const id = o['identity'];
  return (
    isAppId(o['bundleId']) &&
    typeof o['name'] === 'string' &&
    o['name'].length <= 256 &&
    (o['policy'] === 'always' || o['policy'] === 'never') &&
    typeof o['addedAt'] === 'number' &&
    (o['lastUsedAt'] === undefined || typeof o['lastUsedAt'] === 'number') &&
    (id === undefined ||
      (id !== null &&
        typeof id === 'object' &&
        !Array.isArray(id) &&
        ((id as Record<string, unknown>)['teamId'] === undefined ||
          (typeof (id as Record<string, unknown>)['teamId'] === 'string' &&
            /^[A-Z0-9]{10}$/.test(
              (id as Record<string, unknown>)['teamId'] as string,
            ))) &&
        ((id as Record<string, unknown>)['platform'] === undefined ||
          typeof (id as Record<string, unknown>)['platform'] === 'boolean')))
  );
}

/** The store (see the fileoverview). */
export class AppPolicyStore {
  private readonly deps: AppPolicyStoreDeps;
  private readonly fs: AppPolicyFs;
  private loaded = false;
  private key: Buffer | undefined;
  private entries: AppPolicyEntry[] = [];
  /**
   * The verified file's generation (0 before the first write): +1 on every
   * write and covered by the MAC, so a later rollback check (a monotonic
   * counter kept in the Keychain, compared on load) needs no format change.
   */
  private gen = 0;
  /**
   * Monotonic in-memory mutation counter incremented on every store write and
   * every `revokeAllAlways()` call (even on an empty or `'never'`-only store),
   * so concurrent async `"always"` flows detect a revoke and refuse to commit.
   */
  private writeEpoch = 0;
  private st: AppPolicyStoreStatus = 'none';
  private readonly listeners = new Set<() => void>();

  constructor(deps: AppPolicyStoreDeps) {
    this.deps = deps;
    this.fs = deps.fs ?? nodeFs;
  }

  /** Called after every change (e.g. to re-advertise the Hello). */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** The status, loading the file first if it exists. */
  status(): AppPolicyStoreStatus {
    this.load();
    return this.st;
  }

  /** The verified file's generation (0: none written or none verified). */
  generation(): number {
    this.load();
    return this.st === 'ok' ? this.gen : 0;
  }

  /** Monotonic in-memory mutation counter (bumps on writes and revokeAllAlways). */
  mutationEpoch(): number {
    return this.writeEpoch;
  }

  /** Every stored entry (empty unless the file verified). */
  list(): AppPolicyEntry[] {
    this.load();
    return this.entries.map((e) => ({
      ...e,
      ...(e.identity ? { identity: { ...e.identity } } : {}),
    }));
  }

  /**
   * The policy in force for an app: "always" only for a normal-tier app with
   * a verified identity that matches `identity`; "never" whenever stored
   * (the safe direction); else "ask".
   */
  policyOf(bundleId: string, identity?: StoredAppIdentity): AppPolicyDecision {
    this.load();
    const tier = appTierOf(bundleId);
    if (tier === 'denied') {
      return 'never';
    }
    const e = this.entries.find((x) => sameAppId(x.bundleId, bundleId));
    if (!e) {
      return 'ask';
    }
    if (e.policy === 'never') {
      return 'never';
    }
    if (tier !== 'normal' || !e.identity || !identity) {
      return 'ask';
    }
    const same =
      (e.identity.teamId ?? '') === (identity.teamId ?? '') &&
      (e.identity.platform === true) === (identity.platform === true) &&
      (!!e.identity.teamId || e.identity.platform === true);
    return same ? 'always' : 'ask';
  }

  /**
   * Stores the user's choice for an app ("ask" removes it). Refuses
   * "Always" for denied and never-always apps, and any write without
   * Keychain access.
   */
  set(
    bundleId: string,
    choice: AppPolicyDecision,
    meta: AppPolicyWriteMeta,
  ): AppPolicyWriteResult {
    if (!isAppId(bundleId) || !['always', 'never', 'ask'].includes(choice)) {
      return { ok: false, reason: 'invalid' };
    }
    const tier = appTierOf(bundleId);
    if (tier === 'denied' && choice !== 'ask') {
      return { ok: false, reason: 'denied' };
    }
    if (choice === 'always' && tier === 'never_always') {
      return { ok: false, reason: 'never_always' };
    }
    this.load();
    // A file that didn't verify is replaced by the user's next choice.
    const base = this.st === 'ok' ? this.entries : [];
    const others = base.filter((e) => !sameAppId(e.bundleId, bundleId));
    const prior = base.find((e) => sameAppId(e.bundleId, bundleId));
    let next = others;
    if (choice !== 'ask') {
      if (others.length >= MAX_APP_POLICIES) {
        return { ok: false, reason: 'full' };
      }
      const e: AppPolicyEntry = {
        bundleId,
        name: meta.name.slice(0, 256),
        policy: choice,
        addedAt:
          prior?.policy === choice
            ? prior.addedAt
            : (this.deps.now ?? Date.now)(),
      };
      if (meta.identity) {
        e.identity = { ...meta.identity };
      }
      next = [...others, e];
    } else if (!prior) {
      this.writeEpoch++;
      return { ok: true }; // nothing to remove: no write, no Keychain
    }
    this.writeEpoch++;
    return this.write(next);
  }

  /**
   * Records that an "Always" app was used (Settings' "last used"), at most
   * once per `minIntervalMs` per app, so it costs a write rarely. A no-op
   * for an app with no verified entry.
   */
  noteUsed(bundleId: string, minIntervalMs = 60 * 60000): AppPolicyWriteResult {
    this.load();
    if (this.st !== 'ok') {
      return { ok: true };
    }
    const t = (this.deps.now ?? Date.now)();
    const i = this.entries.findIndex((e) => sameAppId(e.bundleId, bundleId));
    const e = this.entries[i];
    if (
      !e ||
      (e.lastUsedAt !== undefined && t - e.lastUsedAt < minIntervalMs)
    ) {
      return { ok: true };
    }
    const next = this.entries.map((x) => ({ ...x }));
    next[i] = { ...e, lastUsedAt: t };
    return this.write(next);
  }

  /** Removes every "Always" (keeps "Never"). */
  revokeAllAlways(): AppPolicyWriteResult {
    this.load();
    this.writeEpoch++;
    if (this.st !== 'ok' || !this.entries.some((e) => e.policy === 'always')) {
      return { ok: true };
    }
    return this.write(this.entries.filter((e) => e.policy !== 'always'));
  }

  private load(): void {
    if (this.loaded) {
      return;
    }
    this.loaded = true;
    if (!this.fs.existsSync(this.deps.file)) {
      this.st = 'none';
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(this.fs.readFileSync(this.deps.file, 'utf8')));
    } catch (_e) {
      this.fail('tampered', 'the policy file is not valid JSON');
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.fail('tampered', 'the policy file is malformed');
      return;
    }
    const payload = parsed as PolicyFilePayload;
    const entries = payload.entries;
    const gen = payload.gen;
    if (
      payload.v !== FORMAT ||
      typeof gen !== 'number' ||
      !Number.isInteger(gen) ||
      gen < 1 ||
      gen > MAX_GEN ||
      !Array.isArray(entries) ||
      entries.length > MAX_APP_POLICIES ||
      !entries.every(validEntry) ||
      typeof payload.mac !== 'string' ||
      !/^[0-9a-f]{64}$/.test(payload.mac)
    ) {
      this.fail('tampered', 'the policy file is malformed');
      return;
    }
    const key = this.readKey();
    if (!key) {
      this.fail('unavailable', 'the policy key could not be read');
      return;
    }
    const want = Buffer.from(macOf(key, gen, entries), 'hex');
    const got = Buffer.from(payload.mac, 'hex');
    if (!timingSafeEqual(want, got)) {
      this.fail('tampered', 'the policy file does not verify');
      return;
    }
    this.key = key;
    this.gen = gen;
    this.entries = entries.map((e) => ({ ...e }));
    this.st = 'ok';
  }

  private fail(st: AppPolicyStoreStatus, why: string): void {
    this.st = st;
    this.entries = [];
    this.deps.log?.(`[AppPolicies] ${why}: every app is "ask"`);
  }

  /** The existing key, or undefined (no file, or no Keychain access). */
  private readKey(): Buffer | undefined {
    try {
      if (!this.fs.existsSync(this.deps.keyFile)) {
        return undefined;
      }
      const wrap = this.deps.keyWrap();
      if (!wrap.available()) {
        return undefined;
      }
      const raw = Buffer.from(
        String(this.fs.readFileSync(this.deps.keyFile, 'utf8')).trim(),
        'base64',
      );
      const key = wrap.decrypt(raw);
      return key.length === 32 ? key : undefined;
    } catch (_e) {
      return undefined;
    }
  }

  private write(entries: AppPolicyEntry[]): AppPolicyWriteResult {
    let key = this.key ?? this.readKey();
    // A file that didn't verify has no trusted generation: start again at 1.
    const gen = this.st === 'ok' ? Math.min(this.gen + 1, MAX_GEN) : 1;
    try {
      if (!key) {
        const wrap = this.deps.keyWrap();
        if (!wrap.available()) {
          return { ok: false, reason: 'unavailable' };
        }
        key = randomBytes(32);
        this.atomicWrite(
          this.deps.keyFile,
          wrap.encrypt(key).toString('base64'),
        );
      }
      this.atomicWrite(
        this.deps.file,
        JSON.stringify({ v: FORMAT, gen, entries, mac: macOf(key, gen, entries) }),
      );
    } catch (err) {
      this.deps.log?.(`[AppPolicies] write failed: ${String(err)}`);
      return { ok: false, reason: 'unavailable' };
    }
    this.key = key;
    this.gen = gen;
    this.entries = entries.map((e) => ({ ...e }));
    this.st = 'ok';
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch (_e) {
        // A listener's failure never undoes the write.
      }
    }
    return { ok: true };
  }

  private atomicWrite(file: string, data: string): void {
    this.fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      this.fs.writeFileSync(tmp, data, { mode: 0o600 });
      this.fs.renameSync(tmp, file);
    } catch (err) {
      try {
        this.fs.unlinkSync(tmp);
      } catch (_e) {
        // already gone
      }
      throw err;
    }
  }
}
