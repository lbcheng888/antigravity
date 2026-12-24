/**
 * @fileoverview IPC for the Hub UI's macOS permission onboarding card
 * (preload `window.agyComputerPreview.getPermissions`, `openPermissionSettings`,
 * `closePermissionGuide` and `relaunchApp`), and the cards' attention
 * snapshot for the menu bar status item (`syncAgentAttention`, P0-2).
 * Registered by main.ts while computer use is on; onboarding and P0-1A
 * app-policy channels are opt-in via {@link PermissionsIpcDeps}.
 *
 * Only the top frame of a Hub UI window may call it (not popups, webview
 * guests or subframes). Reading the grants is passive (Electron's TCC queries;
 * the desktop helper is never started for it, and nothing prompts). The card
 * shows the grants the actuator's Hello carries, the ones the LS gates on
 * (actuatorGrants.ts): the running helper's own read once it has started,
 * else the Hub's read minus any grant the helper reported missing. Settings
 * panes are named, not passed as URLs, and a relaunch quits gracefully (the
 * language server and the helper are shut down) before the Hub starts again.
 *
 * Open never asks macOS for a permission (no prompting TCC call, so no
 * "would like to control this computer" alert): it opens the named pane and
 * reports whether that pane is already granted, read passively. Unless the
 * pane is granted, it then shows the permission guide (permissionGuide.ts)
 * beside System Settings, always starting with the drag tile; a grant read
 * that sees the pane flip on closes it.
 */

import {
  app,
  ipcMain,
  shell,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';
import {
  getHubWebContents,
  getLocalHubWindows,
  resolveHubWindowFromWebContents,
} from '../utils';
import {
  actuatorGrants,
  appConsent,
  appPolicies,
  computerCodeIdentity,
  confirmParkedOp,
  getComputerAppIcon,
  getParkedConfirmation,
  refreshComputerHello,
  syncComputerAgentAttention,
} from './index';
import type { ActuatorGrants } from './actuatorGrants';
import type {
  AppConsent,
  CodeIdentity,
  CodeIdentityReadOptions,
} from './appConsent';
import {
  isValidAppIconBundleId,
  parseAppIconDataUrl,
  type AppIcon,
} from './appIconFormat';
import { isAppId, sameAppId } from './appIdCodec';
import type { AppPolicyStore } from './appPolicyStore';
import { appTierOf } from './appTiers';
import { storedIdentityOf } from './appConsent';
import {
  DISPLAY_ID_RE,
  type ParkedConfirmChoice,
  type ParkedOp,
} from '../computerActuator/parkedOps';
import type { PermissionGuide } from './permissionGuide';
import {
  accessibilityPaneName,
  currentMacOSMajor,
  permissionPaneUrl,
  PermissionTracker,
  readGrantsSafely,
  type PermissionGrants,
  type PermissionPane,
} from './permissions';
import { isHubUiUrl } from './previewViewers';
import type { TrayAttentionKind } from './desktopTrayController';

export const PERMISSIONS_CHANNELS = Object.freeze({
  get: 'computer-permissions:get',
  openSettings: 'computer-permissions:open-settings',
  relaunch: 'computer-permissions:relaunch',
  closeGuide: 'computer-permissions:close-guide',
  getParkedConfirmation: 'computer-permissions:get-parked-confirmation',
  confirmParkedOp: 'computer-permissions:confirm-parked-op',
  getAppPolicies: 'computer-permissions:get-app-policies',
  setAppPolicy: 'computer-permissions:set-app-policy',
  revokeAllAlways: 'computer-permissions:revoke-all-always',
  getAppConsent: 'computer-permissions:get-app-consent',
  setAppPolicyFromCard: 'computer-permissions:set-app-policy-from-card',
  syncAttention: 'computer-permissions:sync-attention',
});

const CONFIRM_CHOICES = new Set<string>(['approve', 'take_over', 'deny']);

export interface ParkedConfirmationReceiptView {
  category: string;
  source: string | undefined;
  ruleId: string;
  appName: string;
  bundleId: string;
  windowTitle: string;
  element: {
    role: string | null;
    subrole: string | null;
    label: string;
  };
  method: string | null;
  textToSend: string | null;
  recipient: string | null;
  host: string | null;
  secureField: boolean | undefined;
  agentSays: null;
  expiresAtMs: number;
  canApprove: boolean;
}

export interface ParkedConfirmationInput {
  receipt: {
    category: string;
    source?: string;
    ruleId: string;
    appName: string;
    bundleId: string;
    windowTitle: string;
    role?: string;
    subrole?: string;
    label: string;
    method?: string;
    textToSend?: string;
    recipient?: string;
    host?: string;
    secureField?: boolean;
  };
  expiresAtMs: number;
  canApprove: boolean;
}

export interface OnboardingDeps {
  readGrants: () => Partial<PermissionGrants>;
  createGuide: () => {
    guide: Pick<PermissionGuide, 'appName' | 'show' | 'close' | 'setGranted'>;
    dispose?: () => void;
  };
}

export interface PermissionsIpcDeps {
  isHubUi?: (wc: WebContents) => boolean;
  isFocused?: (wc: WebContents) => boolean;
  onboarding?: OnboardingDeps;
  openExternal?: (url: string) => Promise<void>;
  relaunch?: () => void;
  refreshHello?: () => Promise<void>;
  grants?: Pick<ActuatorGrants, 'card'>;
  syncAttention?: (
    source: string,
    snapshot: Map<string, TrayAttentionKind> | null,
  ) => void;
  getParked?: (
    displayId: string,
    viewer: number,
  ) => ParkedOp | ParkedConfirmationInput | undefined;
  confirmParked?: (
    displayId: string,
    choice: ParkedConfirmChoice,
    viewer: number,
  ) => unknown;
  includeAppPolicies?: boolean;
  appPolicies?: () => Pick<
    AppPolicyStore,
    | 'list'
    | 'status'
    | 'set'
    | 'revokeAllAlways'
    | 'generation'
    | 'mutationEpoch'
  >;
  codeIdentity?: (
    appKey: string,
    opts: CodeIdentityReadOptions,
  ) => Promise<CodeIdentity | undefined>;
  getAppIcon?: (bundleId: string) => Promise<AppIcon | null>;
  appConsent?: () => Pick<AppConsent, 'view' | 'choose'>;
}

/** Pure: a parked op as the card gets it (never the nonce). */
export function parkedConfirmationResponse(
  v: ParkedConfirmationInput | ParkedOp,
): ParkedConfirmationReceiptView {
  const r = v.receipt as Record<string, unknown>;
  const orNull = (s: unknown): string | null =>
    typeof s === 'string' && s ? s : null;
  return {
    category: r['category'] as string,
    source: r['source'] as string | undefined,
    ruleId: r['ruleId'] as string,
    appName: r['appName'] as string,
    bundleId: r['bundleId'] as string,
    windowTitle: r['windowTitle'] as string,
    element: {
      role: (r['role'] as string | null | undefined) ?? null,
      subrole: (r['subrole'] as string | null | undefined) ?? null,
      label: r['label'] as string,
    },
    method: (r['method'] as string | null | undefined) ?? null,
    textToSend: orNull(r['textToSend']),
    recipient: orNull(r['recipient']),
    host: orNull(r['host']),
    secureField: r['secureField'] as boolean | undefined,
    agentSays: null,
    expiresAtMs: v.expiresAtMs,
    canApprove: v.canApprove,
  };
}

/** At most this many actors per attention snapshot. */
export const ATTENTION_MAX_ACTORS = 64;
const ACTOR_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Pure: a renderer's attention snapshot as main takes it: a plain object of
 * actor id (a subagent cascade id) to kind. Entries with a malformed id or
 * any other kind (e.g. 'none') are dropped; anything that isn't a plain
 * object, or has more than {@link ATTENTION_MAX_ACTORS} keys, is refused.
 */
export function parseAttentionSnapshot(
  state: unknown,
): Map<string, TrayAttentionKind> {
  if (
    typeof state !== 'object' ||
    state === null ||
    Array.isArray(state) ||
    Object.getPrototypeOf(state) !== Object.prototype
  ) {
    throw new Error('syncAgentAttention: expected an object');
  }
  const keys = Object.keys(state);
  if (keys.length > ATTENTION_MAX_ACTORS) {
    throw new Error('syncAgentAttention: too many agents');
  }
  const rec = state as Record<string, unknown>;
  const out = new Map<string, TrayAttentionKind>();
  for (const id of keys) {
    const kind = rec[id];
    if (
      ACTOR_ID_RE.test(id) &&
      (kind === 'needs_permission' || kind === 'needs_confirmation')
    ) {
      out.set(id, kind);
    }
  }
  return out;
}

function makeHubUiCheck(
  isHubUi: (wc: WebContents) => boolean,
): (e: IpcMainInvokeEvent) => void {
  return (e) => {
    const wc = e.sender;
    if (
      wc.isDestroyed() ||
      wc.getType() !== 'window' ||
      e.senderFrame !== wc.mainFrame ||
      !isHubUi(wc)
    ) {
      throw new Error('computer permissions: not allowed from this frame');
    }
  };
}

function defaultIsFocused(wc: WebContents): boolean {
  return !!resolveHubWindowFromWebContents(wc)?.isFocused();
}

/** Max wait for macOS click-to-focus activation when approving from a tiled FG window. */
export const APPROVE_FOCUS_SETTLE_MS = 100;

async function waitForApproveFocus(
  wc: WebContents,
  isFocused: (wc: WebContents) => boolean,
): Promise<boolean> {
  if (isFocused(wc)) {
    return true;
  }
  const win = resolveHubWindowFromWebContents(wc);
  if (win) {
    if (
      (typeof win.isDestroyed === 'function' && win.isDestroyed()) ||
      (typeof win.isMinimized === 'function' && win.isMinimized()) ||
      (typeof win.isVisible === 'function' && !win.isVisible())
    ) {
      return false;
    }
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (win && typeof win.removeListener === 'function') {
        win.removeListener('focus', onFocus);
      }
      resolve(ok);
    };
    const onFocus = (): void => {
      if (!wc.isDestroyed() && isFocused(wc)) {
        finish(true);
      }
    };
    if (win && typeof win.once === 'function') {
      win.once('focus', onFocus);
    }
    const timer = setTimeout(() => {
      finish(!wc.isDestroyed() && isFocused(wc));
    }, APPROVE_FOCUS_SETTLE_MS);
  });
}

let confirmationIpcGen = 0;

function registerConfirmationHandlers(
  check: (e: IpcMainInvokeEvent) => void,
  isFocused: (wc: WebContents) => boolean,
  deps: PermissionsIpcDeps,
): void {
  const gen = ++confirmationIpcGen;
  // P0-1B: the confirmation card. Only the Hub UI's own top frame reads a
  // parked op (text-only receipt; never its nonce) and records the user's
  // choice; the op runs only once the LS also sends EXECUTE with its nonce.
  const getParked = deps.getParked ?? getParkedConfirmation;
  const confirmParked = deps.confirmParked ?? confirmParkedOp;
  handleChannel(
    PERMISSIONS_CHANNELS.getParkedConfirmation,
    (e, displayId: unknown) => {
      check(e);
      if (typeof displayId !== 'string' || !DISPLAY_ID_RE.test(displayId)) {
        return null;
      }
      const v = getParked(displayId, e.sender.id);
      return v ? parkedConfirmationResponse(v) : null;
    },
  );
  handleChannel(
    PERMISSIONS_CHANNELS.confirmParkedOp,
    async (e, displayId: unknown, choice: unknown) => {
      check(e);
      if (
        typeof displayId !== 'string' ||
        !DISPLAY_ID_RE.test(displayId) ||
        typeof choice !== 'string' ||
        !CONFIRM_CHOICES.has(choice)
      ) {
        return { ok: false, reason: 'unavailable' };
      }
      // Fail-closed `deny` and `take_over` immediately drop the parked op with
      // zero desktop actuation and never bounce on focus; `approve` requires a
      // focused (or visible tiled click-through settled) Hub window.
      if (choice === 'approve') {
        const focused = await waitForApproveFocus(e.sender, isFocused);
        if (gen !== confirmationIpcGen) {
          return { ok: false, reason: 'unavailable' };
        }
        check(e);
        if (!focused) {
          return { ok: false, reason: 'not_focused' };
        }
      }
      return confirmParked(
        displayId,
        choice as ParkedConfirmChoice,
        e.sender.id,
      );
    },
  );
}

/**
 * A local Hub window (never an SSH remote window) showing the Hub UI (not a
 * page it navigated to). Independent of the preview, so onboarding works with
 * AGY_DESKTOP_PREVIEW=0.
 */
function defaultIsHubUi(wc: WebContents): boolean {
  return (
    getLocalHubWindows().some((w) => getHubWebContents(w) === wc) &&
    isHubUiUrl(wc.getURL())
  );
}

/** How long a grant flip waits for the Hello refresh before answering. */
const REFRESH_HELLO_TIMEOUT_MS = 2000;

function defaultRelaunch(): void {
  app.relaunch();
  // A graceful quit ('before-quit' stops the LS and the helper), then the
  // relaunch.
  app.quit();
}

let cleanupPermissionsIpc: (() => void) | undefined;
const registeredChannels = new Set<string>();

function handleChannel(
  channel: string,
  listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
): void {
  ipcMain.handle(channel, listener);
  registeredChannels.add(channel);
}

function registerSyncAttentionHandler(
  check: (e: IpcMainInvokeEvent) => void,
  syncAttention: (
    source: string,
    snapshot: Map<string, TrayAttentionKind> | null,
  ) => void,
): () => void {
  // Attention snapshots, one per renderer. A renderer that reloads,
  // navigates, crashes or goes away waits on nothing (its next snapshot, if
  // any, restores what is still up).
  const watched = new Map<WebContents, () => void>();
  handleChannel(
    PERMISSIONS_CHANNELS.syncAttention,
    (e, state: unknown) => {
      check(e);
      const snapshot = parseAttentionSnapshot(state);
      const wc = e.sender;
      const source = `wc:${wc.id}`;
      if (!watched.has(wc)) {
        const drop = (): void => syncAttention(source, null);
        const onDestroyed = (): void => {
          watched.delete(wc);
          drop();
        };
        // did-navigate: main-frame, cross-document only (a reload too), not
        // the Hub UI's in-page route changes.
        wc.on('did-navigate', drop);
        wc.on('render-process-gone', drop);
        wc.once('destroyed', onDestroyed);
        watched.set(wc, () => {
          if (!wc.isDestroyed()) {
            wc.removeListener?.('did-navigate', drop);
            wc.removeListener?.('render-process-gone', drop);
            wc.removeListener?.('destroyed', onDestroyed);
          }
          drop();
        });
      }
      syncAttention(source, snapshot);
    },
  );
  return () => {
    for (const detach of watched.values()) {
      detach();
    }
    watched.clear();
  };
}

/** Removes active computer-permissions IPC handlers and tears down active state. */
export function unregisterComputerPermissionsIpc(): void {
  confirmationIpcGen++;
  const cleanup = cleanupPermissionsIpc;
  cleanupPermissionsIpc = undefined;
  try {
    cleanup?.();
  } finally {
    for (const channel of registeredChannels) {
      ipcMain.removeHandler?.(channel);
    }
    registeredChannels.clear();
  }
}

/**
 * Registers confirmation and attention-sync IPC handlers, plus optional
 * onboarding (sampling grants now) and P0-1A app-policy handlers.
 */
export function registerComputerPermissionsIpc(
  deps: PermissionsIpcDeps = {},
): void {
  unregisterComputerPermissionsIpc();
  const isHubUi = deps.isHubUi ?? defaultIsHubUi;
  const check = makeHubUiCheck(isHubUi);
  let policyWriteEpoch = 0;
  let cleanupOnboarding: (() => void) | undefined;

  if (deps.onboarding) {
    const { readGrants } = deps.onboarding;
    const tracker = new PermissionTracker(readGrants);
    const openExternal = deps.openExternal ?? ((url) => shell.openExternal(url));
    const relaunch = deps.relaunch ?? defaultRelaunch;
    const refreshHello = deps.refreshHello ?? refreshComputerHello;
    const { guide, dispose: disposeGuide } = deps.onboarding.createGuide();
    const grants = deps.grants ?? actuatorGrants;
    /** What the card shows now (no TCC read but the Hub's passive one). */
    const cardGrants = (): PermissionGrants =>
      grants.card(readGrantsSafely(readGrants));
    /**
     * Bumped by every Open and close-guide: an Open whose
     * `await openExternal` was overtaken (a close or a newer Open meanwhile)
     * shows no guide, so no guide outlives a close and only the newest Open's
     * pane gets one.
     */
    let generation = 0;
    let guideShown = false;
    /** What an Open reports: the pane's grant, read passively; never asks. */
    const paneState = (pane: PermissionPane) => {
      const granted = cardGrants()[pane];
      return {
        registered: granted ? ('already-granted' as const) : ('skipped' as const),
        promptedThisSession: false as const,
      };
    };
    let last = tracker.track(cardGrants());

    handleChannel(PERMISSIONS_CHANNELS.get, async (e) => {
      check(e);
      // Every check re-reads the helper's grants (the ones the LS gates on),
      // which can change without the Hub's own read flipping. The card waits
      // for that refresh (bounded) when what it would show changed, so the LS
      // sees the new grants before the card offers to continue (not a stale
      // PERMISSION_MISSING on the next Hello timer), and whenever it would
      // show both granted: the card stops polling once ready, so a grant the
      // helper has seen removed since the last Hello must show on this read,
      // not stick at "Ready".
      const before = cardGrants();
      const refreshed = refreshHello().catch(() => {});
      if (
        before.accessibility !== last.accessibility ||
        before.screenRecording !== last.screenRecording ||
        (before.accessibility && before.screenRecording)
      ) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          refreshed,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, REFRESH_HELLO_TIMEOUT_MS);
          }),
        ]);
        clearTimeout(timer);
      }
      // The latest Hello's grants, read after the refresh: a grant the helper
      // has seen removed shows missing even while the Hub's own (cached) read
      // still says granted.
      const now = tracker.track(cardGrants());
      // A pane granted since the last read: its guide is done (Screen
      // Recording's only close path; the guide sees Accessibility itself).
      for (const pane of ['accessibility', 'screenRecording'] as const) {
        if (now[pane] && !last[pane]) {
          guide.setGranted(pane);
        }
      }
      last = now;
      // The pane's name on this Mac (macOS 27: Device Control and Data Access).
      return {
        ...now,
        accessibilityPaneName: accessibilityPaneName(currentMacOSMajor()),
      };
    });

    handleChannel(
      PERMISSIONS_CHANNELS.openSettings,
      async (e, pane: unknown) => {
        check(e);
        // Validated before anything runs: only the two named panes.
        const url = permissionPaneUrl(pane);
        const p = pane as PermissionPane;
        const mine = ++generation;
        let result = paneState(p);
        await openExternal(url);
        if (mine !== generation) {
          // Overtaken while System Settings opened: the close or the newer
          // Open decides about the guide; this one leaves it alone.
          return { ...result, guide: 'unavailable' as const, appName: guide.appName() };
        }
        // Granted while System Settings opened: report the fresh read
        // (already-granted, as if it had been granted before) and show no guide.
        if (result.registered !== 'already-granted') {
          result = paneState(p);
        }
        if (result.registered === 'already-granted') {
          // Nothing to add or turn on: no guide over System Settings (nor the
          // other pane's, beside this one).
          guideShown = false;
          guide.close();
          return { ...result, guide: 'unavailable' as const, appName: guide.appName() };
        }
        // Nothing asked macOS to list the app, so the guide starts with the
        // drag tile (its text also covers an app that is already listed).
        guideShown = true;
        return { ...result, ...guide.show(p, 'add') };
      },
    );

    handleChannel(PERMISSIONS_CHANNELS.closeGuide, (e) => {
      check(e);
      generation++;
      guideShown = false;
      guide.close();
    });

    let relaunching = false;
    handleChannel(PERMISSIONS_CHANNELS.relaunch, (e) => {
      check(e);
      if (!relaunching) {
        relaunching = true;
        relaunch();
      }
    });

    cleanupOnboarding = () => {
      generation++;
      try {
        if (guideShown) {
          guideShown = false;
          guide.close();
        }
      } finally {
        disposeGuide?.();
      }
    };
  }

  const syncAttention = deps.syncAttention ?? syncComputerAgentAttention;
  const detachSyncAttention = registerSyncAttentionHandler(
    check,
    syncAttention,
  );
  cleanupPermissionsIpc = () => {
    detachSyncAttention();
    policyWriteEpoch++;
    cleanupOnboarding?.();
  };

  const isFocused = deps.isFocused ?? defaultIsFocused;
  registerConfirmationHandlers(check, isFocused, deps);

  if (deps.includeAppPolicies) {
    // P0-1A: persistent app permissions. Reads are passive (and never touch
    // the Keychain unless a policy file exists); writes come only from the
    // Hub UI's focused top frame with a user gesture (the preload checks the
    // activation), never from an agent or a page.
    const policies = deps.appPolicies ?? appPolicies;
    const codeIdentity = deps.codeIdentity ?? computerCodeIdentity;
    const getAppIcon = deps.getAppIcon ?? getComputerAppIcon;

    handleChannel(
      PERMISSIONS_CHANNELS.getAppPolicies,
      async (e, opts: unknown) => {
        check(e);
        const s = policies();
        const list = s.list();
        // Icons only when Settings' section asks (passive cached lookup via
        // getAppIcon; never cold-spawns the helper on a miss, never launches an
        // app, and returns null on any miss, unverified entry, or denied id).
        const withIcons =
          !!opts &&
          typeof opts === 'object' &&
          (opts as Record<string, unknown>)['icons'] === true;
        const icons = withIcons
          ? await Promise.all(
              list.map((x) =>
                !isValidAppIconBundleId(x.bundleId)
                  ? Promise.resolve(null)
                  : getAppIcon(x.bundleId).then(
                      (icon) =>
                        icon &&
                        isValidAppIconBundleId(icon.bundleId) &&
                        sameAppId(icon.bundleId, x.bundleId)
                          ? parseAppIconDataUrl(icon.iconDataUrl)
                          : null,
                      () => null,
                    ),
              ),
            )
          : [];
        const apps = list.map((x, i) => ({
          bundleId: x.bundleId,
          name: x.name,
          iconDataUrl: icons[i] ?? null,
          policy: x.policy,
          tier: appTierOf(x.bundleId),
          identityVerified: !!(x.identity?.teamId || x.identity?.platform),
          lastUsedAt: x.lastUsedAt ?? null,
        }));
        return { status: s.status(), apps };
      },
    );

    handleChannel(
      PERMISSIONS_CHANNELS.setAppPolicy,
      async (e, bundleId: unknown, choice: unknown, name: unknown) => {
        check(e);
        if (!isFocused(e.sender)) {
          return { ok: false, reason: 'not_focused' };
        }
        if (
          !isAppId(bundleId) ||
          (choice !== 'always' && choice !== 'never' && choice !== 'ask')
        ) {
          return { ok: false, reason: 'invalid' };
        }
        const meta = {
          name: typeof name === 'string' ? name.slice(0, 256) : bundleId,
        };
        if (choice !== 'always') {
          policyWriteEpoch++;
          return policies().set(bundleId, choice, meta);
        }
        // "Always" binds to the signing identity read now (read-only helper
        // code_identity); an app that can't be verified stays "ask".
        if (appTierOf(bundleId) !== 'normal') {
          policyWriteEpoch++;
          return policies().set(bundleId, choice, meta); // the store refuses
        }
        const epochBefore = policyWriteEpoch;
        const genBefore = policies().generation?.();
        const storeEpochBefore = policies().mutationEpoch?.();
        let id: CodeIdentity | undefined;
        try {
          id = await codeIdentity(bundleId, {});
        } catch (_e) {
          id = undefined;
        }
        const identity =
          id && sameAppId(id.bundleId, bundleId)
            ? storedIdentityOf(id)
            : undefined;
        if (!identity || !id) {
          return { ok: false, reason: 'cannot_always' };
        }
        if (
          policyWriteEpoch !== epochBefore ||
          (genBefore !== undefined && policies().generation?.() !== genBefore) ||
          (storeEpochBefore !== undefined &&
            policies().mutationEpoch?.() !== storeEpochBefore)
        ) {
          return { ok: false, reason: 'unavailable' };
        }
        policyWriteEpoch++;
        return policies().set(bundleId, choice, { name: id.appName, identity });
      },
    );

    // P0-1A H2: the consent card. Only the Hub UI's own top frame fetches a
    // token and records the choice; appConsent.ts checks the token, dwell and
    // identity, the preload the user activation.
    const consent = deps.appConsent ?? appConsent;
    handleChannel(
      PERMISSIONS_CHANNELS.getAppConsent,
      (e, appKey: unknown) => {
        check(e);
        return consent().view(appKey as string, e.sender.id);
      },
    );
    handleChannel(
      PERMISSIONS_CHANNELS.setAppPolicyFromCard,
      async (e, token: unknown, choice: unknown) => {
        check(e);
        if (!isFocused(e.sender)) {
          return { ok: false, reason: 'not_focused' };
        }
        const epochBefore = policyWriteEpoch;
        const r = await consent().choose(token, choice, e.sender.id, {
          beforeWrite: () => policyWriteEpoch === epochBefore,
        });
        if (r.ok) {
          policyWriteEpoch++;
        }
        return r;
      },
    );
    handleChannel(PERMISSIONS_CHANNELS.revokeAllAlways, (e) => {
      check(e);
      if (!isFocused(e.sender)) {
        return { ok: false, reason: 'not_focused' };
      }
      policyWriteEpoch++;
      return policies().revokeAllAlways();
    });
  }
}
