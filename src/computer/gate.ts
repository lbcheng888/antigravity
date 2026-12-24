/**
 * When computer use runs in the Hub, and which environment it reads.
 *
 * Computer use (the `computer` actuator, the desktop helper and the live
 * preview) starts when, in this order:
 * 1. in an unpackaged build only, AGY_ENABLE_CUA=1 (dev / E2E harness): on;
 * 2. the custom flag override of the running OS's flag is a boolean (Hub
 *    Developer Settings, persisted as `jetski.developer.customFlagOverrides`):
 *    that value, so `false` opts out of a server-side rollout;
 * 3. otherwise the server's Mendel value of that flag, cached in app storage
 *    by src/mendelFlagSync.ts at the last poll: on iff `'true'`.
 * Anything else (no cache yet, `'false'`, unreadable storage) is off.
 *
 * The flag is per OS ({@link cuaFlagFor}): `enable-agy-hub-cua-macos` on
 * macOS, `enable-agy-hub-cua-windows` on Windows. Neither OS reads the
 * other's flag, and an OS without a flag is always off.
 *
 * Evaluated at startup and re-evaluated live whenever src/mendelFlagSync.ts or
 * Developer Settings updates app storage (src/main.ts): on Insiders (or when
 * already enabled at startup), the loopback WebRTC switch and viewer allowlist
 * are configured before app ready so computer use activates live on the first
 * Mendel poll and tears down live when turned off, while Stable keeps WebRTC
 * untouched until enabled and picked up on launch.
 *
 * Storage is renderer-writable, so this is a convenience gate, not a security
 * boundary: the LS's own flag, per-app consent and the macOS TCC grants stay
 * authoritative.
 *
 * Node-only, no Electron (callers pass `app.isPackaged`).
 */

import {
  CUA_MACOS_FLAG,
  CUA_WINDOWS_FLAG,
  CUSTOM_FLAG_OVERRIDES_STORAGE_KEY,
} from '../constants';
import {
  clampVideoSlots,
  DEFAULT_VIDEO_SLOTS,
  MAX_VIDEO_SLOTS,
} from '../desktopHost/protocol';

export type StorageItems = Record<string, string | null | undefined>;
export type CuaEnv = Record<string, string | undefined>;

/** The macOS flag (the default of the functions below). */
export const CUA_FLAG = CUA_MACOS_FLAG;
export const CUSTOM_FLAG_OVERRIDES_KEY = CUSTOM_FLAG_OVERRIDES_STORAGE_KEY;

/** The flag that turns computer use on for `platform`; undefined: never on. */
export function cuaFlagFor(platform: string): string | undefined {
  switch (platform) {
    case 'darwin':
      return CUA_MACOS_FLAG;
    case 'win32':
      return CUA_WINDOWS_FLAG;
    default:
      return undefined;
  }
}

/** The override's value: true / false when set to a boolean, else undefined. */
export function cuaFlagOverride(
  items: StorageItems | undefined,
  flag: string = CUA_FLAG,
): boolean | undefined {
  return customFlagOverride(items, flag);
}

/** A custom flag override's boolean value, else undefined. */
export function customFlagOverride(
  items: StorageItems | undefined,
  flag: string,
): boolean | undefined {
  // A store that failed to load reads as no override.
  const raw = items?.[CUSTOM_FLAG_OVERRIDES_KEY];
  if (typeof raw !== 'string' || !raw) {
    return undefined;
  }
  try {
    const o: unknown = JSON.parse(raw);
    if (!o || typeof o !== 'object' || Array.isArray(o)) {
      return undefined;
    }
    const v = (o as Record<string, unknown>)[flag];
    return typeof v === 'boolean' ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The accelerator of the global Stop all shortcut (P0-2): the
 * `computer.stopAllShortcut` app storage item (a JSON string or a bare one),
 * else none. Electron accelerator syntax, e.g. "CommandOrControl+Shift+.".
 */
export const STOP_ALL_SHORTCUT_KEY = 'computer.stopAllShortcut';

export function stopAllShortcut(
  items: StorageItems | undefined,
): string | undefined {
  const raw = items?.[STOP_ALL_SHORTCUT_KEY];
  if (typeof raw !== 'string' || !raw.trim()) {
    return undefined;
  }
  let v: unknown = raw;
  try {
    v = JSON.parse(raw);
  } catch {
    // a bare string
  }
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 64) : undefined;
}

/**
 * How many windows the live preview shows at once: the single
 * `computer.maxPreviewSlots` setting (an app storage item, or a custom flag
 * override of that name in Developer Settings), 1..12, default 6. In an
 * unpackaged build AGY_MAX_PREVIEW_SLOTS wins (dev / E2E). Read at startup.
 */
export const MAX_PREVIEW_SLOTS_KEY = 'computer.maxPreviewSlots';
export const DEFAULT_PREVIEW_SLOTS = DEFAULT_VIDEO_SLOTS;
export const MIN_PREVIEW_SLOTS = 1;
export const MAX_PREVIEW_SLOTS = MAX_VIDEO_SLOTS;

export function resolveMaxPreviewSlots(
  items: StorageItems,
  env: CuaEnv,
  packaged: boolean,
): number {
  if (!packaged && env.AGY_MAX_PREVIEW_SLOTS) {
    return clampVideoSlots(env.AGY_MAX_PREVIEW_SLOTS);
  }
  const direct = items[MAX_PREVIEW_SLOTS_KEY];
  if (typeof direct === 'string' && direct.trim()) {
    // Stored by the renderer as JSON (a number or a numeric string).
    let v: unknown = direct;
    try {
      v = JSON.parse(direct);
    } catch {
      // a bare string
    }
    return clampVideoSlots(v);
  }
  const raw = items[CUSTOM_FLAG_OVERRIDES_KEY];
  if (typeof raw === 'string' && raw) {
    try {
      const o: unknown = JSON.parse(raw);
      if (o && typeof o === 'object' && !Array.isArray(o)) {
        const v = (o as Record<string, unknown>)[MAX_PREVIEW_SLOTS_KEY];
        if (v !== undefined) {
          return clampVideoSlots(v);
        }
      }
    } catch {
      // ignore a bad overrides blob
    }
  }
  return DEFAULT_PREVIEW_SLOTS;
}

/**
 * The server's flag value as cached by mendelFlagSync at the last poll:
 * true / false, or undefined if never cached (or the store failed to load).
 */
export function cuaServerFlagCached(
  items: StorageItems | undefined,
  flag: string = CUA_FLAG,
): boolean | undefined {
  const raw = items?.[flag];
  return raw === 'true' ? true : raw === 'false' ? false : undefined;
}

/**
 * Whether computer use starts (see the file comment) on `platform` (macOS
 * when omitted). An OS without a flag is off, AGY_ENABLE_CUA included.
 */
export function isComputerUseEnabled(
  items: StorageItems | undefined,
  env: CuaEnv,
  packaged: boolean,
  platform: string = 'darwin',
): boolean {
  const flag = cuaFlagFor(platform);
  if (flag === undefined) {
    return false;
  }
  if (!packaged && env.AGY_ENABLE_CUA === '1') {
    return true;
  }
  return (
    cuaFlagOverride(items, flag) ?? cuaServerFlagCached(items, flag) === true
  );
}

/**
 * The environment computer use reads its overrides from: as is in an
 * unpackaged build; without any AGY_* variable in a packaged app.
 */
export function cuaEnv(env: CuaEnv, packaged: boolean): CuaEnv {
  if (!packaged) {
    return env;
  }
  const out: CuaEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith('AGY_')) {
      out[k] = v;
    }
  }
  return out;
}

/** The only variables a packaged app passes to its helper processes. */
export const HELPER_ENV_ALLOWLIST: readonly string[] = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
];

/**
 * The same on Windows, where the helper is one .exe:
 * - SystemRoot: Windows needs it in every process to find its own DLLs (COM,
 *   WinRT and UI Automation fail to load without it);
 * - PATH and LOCALAPPDATA: how the helper resolves an app name to an .exe
 *   (PATH, and the app execution aliases under LOCALAPPDATA);
 * - TEMP and TMP: the temp directory.
 * Nothing else: no AGY_* (so not AGY_DESKTOP_ALLOW_NO_INPUT_DESKTOP, which
 * lifts the helper's locked-screen gate), no proxy or credential variables.
 */
export const WINDOWS_HELPER_ENV_ALLOWLIST: readonly string[] = [
  'SystemRoot',
  'PATH',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
];

/**
 * The environment of the desktop helper and the RTC sidecar: the full
 * environment in an unpackaged build (dev and E2E overrides), only
 * {@link HELPER_ENV_ALLOWLIST} in a packaged app (no AGY_*, DYLD_*, ...);
 * {@link WINDOWS_HELPER_ENV_ALLOWLIST} when `platform` is Windows.
 */
export function helperEnv(
  env: CuaEnv,
  packaged: boolean,
  platform: string = 'darwin',
): CuaEnv {
  if (!packaged) {
    return env;
  }
  const out: CuaEnv = {};
  const allow =
    platform === 'win32' ? WINDOWS_HELPER_ENV_ALLOWLIST : HELPER_ENV_ALLOWLIST;
  for (const k of allow) {
    if (env[k] !== undefined) {
      out[k] = env[k];
    }
  }
  return out;
}
