/**
 * Narrowly-scoped macOS own-window Space query & move wrapper for Foreground
 * Side-by-Side Stage Mode (`bin/hub_window_space.node`).
 *
 * Dynamically loads the ABI-stable N-API addon on macOS when present and fails
 * safe (graceful public-only fallback, zero throws) on non-macOS platforms,
 * unbuilt dev checkouts, and any macOS release where the 5 disclosed dynamic
 * SkyLight symbols (`SLSMainConnectionID`, `SLSGetActiveSpace`,
 * `SLSCopyManagedDisplaySpaces`, `SLSCopySpacesForWindows`,
 * `SLSMoveWindowsToManagedSpace`) are absent or decline a move.
 *
 * Cross-process window movement is never attempted (and rejected by `getpid()`
 * enforcement inside `hub_window_space.c`). Single-Space own-PID moves via
 * `moveOwnWindowToSpace` are always verified against `SLSCopySpacesForWindows`
 * readback so staged Hub windows bind to one live user Desktop Space (never
 * leaking across all Spaces) and return cleanly to their original home Space
 * on Stage Mode exit.
 *
 * Node-only, no static Electron import (tested directly in Vitest).
 */

export interface ManagedSpaceEntry {
  id: number;
  type: number;
}

export interface ManagedDisplaySpaces {
  displayIdentifier: string;
  currentSpaceId: number;
  spaces: ManagedSpaceEntry[];
}

export interface MoveOwnWindowResult {
  ok: boolean;
  verified: boolean;
  spaceIds: number[];
  reason?: string;
}

export interface HubWindowSpaceBridge {
  isAvailable(): boolean;
  getActiveSpaceId(): number;
  getManagedSpaces(): ManagedDisplaySpaces[];
  getWindowSpaceIds(windowId: number): number[];
  moveOwnWindowToSpace(windowId: number, spaceId: number): MoveOwnWindowResult;
}

export interface RawHubWindowSpaceAddon {
  isAvailable?: () => unknown;
  getActiveSpaceId?: () => unknown;
  getManagedSpaces?: () => unknown;
  getWindowSpaceIds?: (windowId: number) => unknown;
  moveOwnWindowToSpace?: (windowId: number, spaceId: number) => unknown;
}

export interface TargetSpaceRelationInput {
  bridge?: HubWindowSpaceBridge;
  hubWindowId?: number;
  targetWindowId?: number;
  hubDisplayId?: number;
  targetDisplayId?: number;
  hubOnPrimaryDisplay?: boolean;
  targetOnPrimaryDisplay?: boolean;
  targetFullScreen?: boolean;
  targetOnScreen?: boolean;
  targetMinimized?: boolean;
  targetHidden?: boolean;
}

export type TargetSpaceRelation =
  | { kind: 'target_fullscreen'; targetSpaceId?: number }
  | {
      kind: 'cross_display_desktop';
      origHubSpaceId?: number;
      targetSpaceId?: number;
      hubDisplayId?: number;
      targetDisplayId?: number;
    }
  | { kind: 'cross_space_desktop'; origHubSpaceId?: number; targetSpaceId?: number }
  | { kind: 'same_space'; origHubSpaceId?: number };

export interface LoadHubWindowSpaceOptions {
  bypassCache?: boolean;
  loadAddon?: (isPackaged: boolean) => unknown;
  platform?: NodeJS.Platform | string;
  isPackaged?: boolean;
  log?: (message: string) => void;
}

/** Standard macOS user Desktop Space type in `SLSCopyManagedDisplaySpaces`. */
export const MAC_SPACE_TYPE_USER_DESKTOP = 0;

/** Native macOS full-screen / Split View Space type in `SLSCopyManagedDisplaySpaces`. */
export const MAC_SPACE_TYPE_FULLSCREEN = 4;

/** Exact 5 dynamically `dlsym`-resolved SkyLight symbols in `hub_window_space.node`. */
export const HUB_WINDOW_SPACE_DISCLOSED_SYMBOLS: readonly string[] =
  Object.freeze([
    'SLSMainConnectionID',
    'SLSGetActiveSpace',
    'SLSCopyManagedDisplaySpaces',
    'SLSCopySpacesForWindows',
    'SLSMoveWindowsToManagedSpace',
  ]);

const MAX_CG_WINDOW_ID = 4294967295;

export function isValidSpaceId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isValidWindowId(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_CG_WINDOW_ID
  );
}

function sanitizeSpaceIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: number[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    if (isValidSpaceId(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

/** Pure: builds a fail-safe bridge returning unavailable / empty results. */
export const UNAVAILABLE_HUB_WINDOW_SPACE: HubWindowSpaceBridge = Object.freeze(
  {
    isAvailable: () => false,
    getActiveSpaceId: () => 0,
    getManagedSpaces: () => [],
    getWindowSpaceIds: () => [],
    moveOwnWindowToSpace: () => ({
      ok: false,
      verified: false,
      spaceIds: [],
      reason: 'unavailable',
    }),
  },
);

/** Pure: wraps a raw N-API addon object with defensive input/output validation. */
export function wrapHubWindowSpaceAddon(raw: unknown): HubWindowSpaceBridge {
  const addon = raw as RawHubWindowSpaceAddon | null | undefined;
  if (
    !addon ||
    typeof addon !== 'object' ||
    typeof addon.isAvailable !== 'function' ||
    typeof addon.getActiveSpaceId !== 'function' ||
    typeof addon.getManagedSpaces !== 'function' ||
    typeof addon.getWindowSpaceIds !== 'function' ||
    typeof addon.moveOwnWindowToSpace !== 'function'
  ) {
    return UNAVAILABLE_HUB_WINDOW_SPACE;
  }

  const isAvailable = (): boolean => {
    try {
      return addon.isAvailable?.() === true;
    } catch {
      return false;
    }
  };

  const getActiveSpaceId = (): number => {
    try {
      const v = addon.getActiveSpaceId?.();
      return isValidSpaceId(v) ? v : 0;
    } catch {
      return 0;
    }
  };

  const getManagedSpaces = (): ManagedDisplaySpaces[] => {
    try {
      const list = addon.getManagedSpaces?.();
      if (!Array.isArray(list)) {
        return [];
      }
      const out: ManagedDisplaySpaces[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') {
          continue;
        }
        const rec = item as Record<string, unknown>;
        const displayIdentifier =
          typeof rec['displayIdentifier'] === 'string'
            ? rec['displayIdentifier']
            : '';
        const currentSpaceId = isValidSpaceId(rec['currentSpaceId'])
          ? rec['currentSpaceId']
          : 0;
        const spaces: ManagedSpaceEntry[] = [];
        if (Array.isArray(rec['spaces'])) {
          for (const sp of rec['spaces']) {
            if (!sp || typeof sp !== 'object') {
              continue;
            }
            const srec = sp as Record<string, unknown>;
            const id = srec['id'];
            const type = srec['type'];
            if (
              isValidSpaceId(id) &&
              typeof type === 'number' &&
              Number.isSafeInteger(type)
            ) {
              spaces.push({ id, type });
            }
          }
        }
        out.push({ displayIdentifier, currentSpaceId, spaces });
      }
      return out;
    } catch {
      return [];
    }
  };

  const getWindowSpaceIds = (windowId: number): number[] => {
    if (!isValidWindowId(windowId)) {
      return [];
    }
    try {
      return sanitizeSpaceIds(addon.getWindowSpaceIds?.(windowId));
    } catch {
      return [];
    }
  };

  const moveOwnWindowToSpace = (
    windowId: number,
    spaceId: number,
  ): MoveOwnWindowResult => {
    if (!isValidWindowId(windowId) || !isValidSpaceId(spaceId)) {
      return {
        ok: false,
        verified: false,
        spaceIds: [],
        reason: 'invalid_args',
      };
    }
    try {
      const res = addon.moveOwnWindowToSpace?.(windowId, spaceId);
      if (!res || typeof res !== 'object') {
        return {
          ok: false,
          verified: false,
          spaceIds: [],
          reason: 'invalid_result',
        };
      }
      const rec = res as Record<string, unknown>;
      const spaceIds = sanitizeSpaceIds(rec['spaceIds']);
      const verified = rec['verified'] === true && spaceIds.includes(spaceId);
      const ok = rec['ok'] === true && verified;
      const reason =
        typeof rec['reason'] === 'string' && rec['reason']
          ? rec['reason']
          : ok
            ? undefined
            : 'readback_mismatch';
      return {
        ok,
        verified,
        spaceIds,
        ...(reason ? { reason } : {}),
      };
    } catch {
      return {
        ok: false,
        verified: false,
        spaceIds: [],
        reason: 'addon_error',
      };
    }
  };

  return {
    isAvailable,
    getActiveSpaceId,
    getManagedSpaces,
    getWindowSpaceIds,
    moveOwnWindowToSpace,
  };
}

/** Pure: looks up `spaceId` in `displays` and returns its type (`0` = Desktop, `4` = fullscreen). */
export function lookupManagedSpaceType(
  displays: readonly ManagedDisplaySpaces[],
  spaceId: number,
): number | undefined {
  if (!isValidSpaceId(spaceId)) {
    return undefined;
  }
  for (const d of displays) {
    for (const s of d.spaces) {
      if (s.id === spaceId) {
        return s.type;
      }
    }
  }
  return undefined;
}

/** Pure: true iff `spaceId` is currently a live user Desktop Space (`type === 0`). */
export function isLiveUserDesktopSpace(
  displays: readonly ManagedDisplaySpaces[],
  spaceId: number,
): boolean {
  return lookupManagedSpaceType(displays, spaceId) === MAC_SPACE_TYPE_USER_DESKTOP;
}

/** Pure: looks up the `displayIdentifier` owning `spaceId` in `displays` (when non-empty). */
export function lookupManagedDisplayIdentifier(
  displays: readonly ManagedDisplaySpaces[],
  spaceId: number,
): string | undefined {
  if (!isValidSpaceId(spaceId)) {
    return undefined;
  }
  for (const d of displays) {
    for (const s of d.spaces) {
      if (s.id === spaceId) {
        const id = d.displayIdentifier.trim();
        return id.length > 0 ? id : undefined;
      }
    }
  }
  return undefined;
}

function isValidDisplayId(raw: unknown): raw is number {
  return (
    typeof raw === 'number' &&
    Number.isSafeInteger(raw) &&
    raw > 0 &&
    raw <= MAX_CG_WINDOW_ID
  );
}

export function classifyTargetSpaceRelation(
  input: TargetSpaceRelationInput,
): TargetSpaceRelation {
  if (input.targetFullScreen) {
    return { kind: 'target_fullscreen' };
  }
  const hubDid = isValidDisplayId(input.hubDisplayId)
    ? input.hubDisplayId
    : undefined;
  const targetDid = isValidDisplayId(input.targetDisplayId)
    ? input.targetDisplayId
    : undefined;
  const hasExplicitDisplayIds = hubDid !== undefined && targetDid !== undefined;
  const crossDisplayById = hasExplicitDisplayIds && hubDid !== targetDid;
  const crossDisplayByPrimaryFlag =
    !hasExplicitDisplayIds &&
    input.hubOnPrimaryDisplay !== undefined &&
    input.targetOnPrimaryDisplay !== undefined &&
    input.hubOnPrimaryDisplay !== input.targetOnPrimaryDisplay;
  const makeCrossDisplay = (
    origHubSpaceId?: number,
    targetSpaceId?: number,
  ): TargetSpaceRelation => ({
    kind: 'cross_display_desktop',
    ...(origHubSpaceId !== undefined ? { origHubSpaceId } : {}),
    ...(targetSpaceId !== undefined ? { targetSpaceId } : {}),
    ...(hubDid !== undefined ? { hubDisplayId: hubDid } : {}),
    ...(targetDid !== undefined ? { targetDisplayId: targetDid } : {}),
  });

  const bridge =
    input.bridge && input.bridge.isAvailable() ? input.bridge : undefined;
  if (bridge) {
    const displays = bridge.getManagedSpaces();
    const activeSpace = bridge.getActiveSpaceId();
    const hubSpaces = isValidWindowId(input.hubWindowId)
      ? bridge.getWindowSpaceIds(input.hubWindowId)
      : [];
    const origHubSpaceId =
      (hubSpaces.length === 1
        ? hubSpaces[0]
        : (hubSpaces.find((id) => id === activeSpace) ?? hubSpaces[0])) ??
      (isValidSpaceId(activeSpace) ? activeSpace : undefined);
    const targetSpaces = isValidWindowId(input.targetWindowId)
      ? bridge.getWindowSpaceIds(input.targetWindowId)
      : [];
    if (targetSpaces.length > 0) {
      const fsSpace = targetSpaces.find(
        (id) =>
          lookupManagedSpaceType(displays, id) === MAC_SPACE_TYPE_FULLSCREEN,
      );
      if (fsSpace !== undefined) {
        return { kind: 'target_fullscreen', targetSpaceId: fsSpace };
      }
      const targetSpaceId = targetSpaces[0];
      const targetType = lookupManagedSpaceType(displays, targetSpaceId);
      if (
        targetType !== undefined &&
        targetType !== MAC_SPACE_TYPE_USER_DESKTOP
      ) {
        return { kind: 'target_fullscreen', targetSpaceId };
      }
      const hubDispIdent =
        origHubSpaceId !== undefined
          ? lookupManagedDisplayIdentifier(displays, origHubSpaceId)
          : undefined;
      const targetDispIdent = lookupManagedDisplayIdentifier(
        displays,
        targetSpaceId,
      );
      const crossDisplayByManagedSpace =
        !hasExplicitDisplayIds &&
        hubDispIdent !== undefined &&
        targetDispIdent !== undefined &&
        hubDispIdent !== targetDispIdent;
      if (
        crossDisplayById ||
        crossDisplayByManagedSpace ||
        crossDisplayByPrimaryFlag
      ) {
        return makeCrossDisplay(origHubSpaceId, targetSpaceId);
      }
      if (origHubSpaceId !== undefined && targetSpaces.includes(origHubSpaceId)) {
        return { kind: 'same_space', origHubSpaceId };
      }
      return {
        kind: 'cross_space_desktop',
        ...(origHubSpaceId !== undefined ? { origHubSpaceId } : {}),
        targetSpaceId,
      };
    }
    if (crossDisplayById || crossDisplayByPrimaryFlag) {
      return makeCrossDisplay(origHubSpaceId);
    }
    if (
      !input.targetOnScreen &&
      !input.targetMinimized &&
      !input.targetHidden
    ) {
      return {
        kind: 'cross_space_desktop',
        ...(origHubSpaceId !== undefined ? { origHubSpaceId } : {}),
      };
    }
    return {
      kind: 'same_space',
      ...(origHubSpaceId !== undefined ? { origHubSpaceId } : {}),
    };
  }

  if (crossDisplayById || crossDisplayByPrimaryFlag) {
    return makeCrossDisplay();
  }
  if (!input.targetOnScreen && !input.targetMinimized && !input.targetHidden) {
    return { kind: 'cross_space_desktop' };
  }
  return { kind: 'same_space' };
}

/**
 * Loads `hub_window_space.node` from its fixed bundle-relative location
 * relative to compiled `dist/computer/hubWindowSpace.js`:
 *   - Packaged (`Contents/Resources/app.asar/dist/computer` or
 *     `Contents/Resources/app/dist/computer`):
 *     `Contents/Resources/bin/hub_window_space.node` (outside `app.asar`).
 *   - Unpackaged dev (`<repo>/dist/computer`):
 *     `<repo>/bin/hub_window_space.node`.
 */
function requireBundledHubWindowSpaceAddon(isPackaged: boolean): unknown {
  if (isPackaged) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('../../../bin/hub_window_space.node');
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('../../bin/hub_window_space.node');
}

let cachedBridge: HubWindowSpaceBridge | undefined;

/**
 * Loads (and caches) `bin/hub_window_space.node` on macOS, returning a
 * fail-safe unavailable bridge whenever absent or unsupported.
 */
export function loadHubWindowSpaceBridge(
  options?: LoadHubWindowSpaceOptions,
): HubWindowSpaceBridge {
  const useCache = !options?.bypassCache && !options?.loadAddon;
  if (useCache && cachedBridge) {
    return cachedBridge;
  }
  const platform = options?.platform ?? process.platform;
  if (platform !== 'darwin') {
    if (useCache) {
      cachedBridge = UNAVAILABLE_HUB_WINDOW_SPACE;
    }
    return UNAVAILABLE_HUB_WINDOW_SPACE;
  }
  const isPackaged =
    options?.isPackaged ?? /[\\/]app\.asar(?:[\\/]|$)/.test(__dirname);
  try {
    const load = options?.loadAddon ?? requireBundledHubWindowSpaceAddon;
    const bridge = wrapHubWindowSpaceAddon(load(isPackaged));
    if (useCache) {
      cachedBridge = bridge;
    }
    return bridge;
  } catch (err) {
    options?.log?.(
      `[ComputerUse] hub_window_space addon unavailable (using public fallback): ${String(err)}`,
    );
    if (useCache) {
      cachedBridge = UNAVAILABLE_HUB_WINDOW_SPACE;
    }
    return UNAVAILABLE_HUB_WINDOW_SPACE;
  }
}
