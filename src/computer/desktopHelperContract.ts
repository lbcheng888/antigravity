/**
 * @fileoverview Self-contained, OS-neutral TypeScript contract for the live
 * `agy-desktop-helper serve` JSON-lines protocol (stdio requests, responses,
 * fire-and-forget notifications, and unsolicited events).
 *
 * Matches the live wire protocol 1:1 across:
 * - macOS: `desktop-helper/*.swift` (in this repo)
 * - Windows: `//third_party/jetski/cortex/ext/plugins/computer/desktophelper_windows/`
 *
 * Wire fields intentionally keep `bundle_id` as the OS-native canonical app ID
 * (reverse-DNS bundle ID on macOS, bare `.exe` basename on Windows).
 *
 * Scope exclusions (not part of the live `serve` contract):
 * - `AGY_DESKTOP_SELFTEST=1`-only ops in `desktop-helper/*.swift` (Windows has
 *   none). Note: `gate_verdict` collides with a selftest-only op at
 *   `desktop-helper/Serve.swift:6383`, so the unshipped Phase 3b shared-gate
 *   design reserves `gate_decision` instead.
 * - Unshipped Phase 3b shared-gate payloads (e.g. `ElementFacts`,
 *   `gate_classify`, `gate_decision`).
 * - The separate `agy-desktop-helper perm-guide` CLI subcommand, its
 *   `perm_guide_*` events, and its `BAD_ARGS` error code (macOS TCC guidance).
 * - The separate `agy-desktop-rtc` sidecar protocol (`open`, `answer`, `close`,
 *   `stats`, `dc_send`, `state`, `dc_open`, `dc_message`, `keyframe`), which
 *   temporarily shares `DesktopHelper` as a process supervisor until Phase 1a-3.
 *
 * Wire payload shapes use `type` aliases (rather than `interface`s) so they
 * carry implicit index signatures assignable to `Record<string, unknown>` and
 * {@link HelperResult} while still enforcing excess-property checks on fresh
 * object literals.
 *
 * Pure types only (no runtime code, no Electron imports).
 */

/** Base JSON-lines object carried in helper stdio responses. */
export type HelperResult = Record<string, unknown>;

/** Helper stdio request envelope. */
export type HelperRequest = {
  id: number;
  op: string;
} & Record<string, unknown>;

/** Helper stdio response envelope. */
export type HelperResponse =
  | {
      id: number;
      ok: true;
      result?: HelperResult;
    }
  | {
      id: number;
      ok: false;
      error?: string;
      code?: string;
    };

/** Helper stdio unsolicited event envelope. */
export type HelperEvent = {
  event: string;
} & Record<string, unknown>;

/** OS-neutral permission grant snapshot reported by `probe` and `serve`. */
export type HelperGrants = {
  accessibility: boolean;
  screen_recording: boolean;
  checked?: boolean;
};

/** Result payload for the `probe` op / CLI subcommand. */
export type HelperProbeResult = {
  ok: true;
  grants: HelperGrants;
} & Record<string, unknown>;

/** Code identity payload returned by `code_identity` / `app_icon`. */
export type HelperCodeIdentity = {
  bundle_id: string;
  app_name: string;
  verified: boolean;
  platform?: boolean;
  team_id?: string;
  signing_id?: string;
  signer_sha256?: string;
  signer_anchor?: string;
  reason?: string;
  icon_png?: string;
  running?: boolean;
  pid?: number;
  launch_ms?: number;
};

/** Common live `serve` op names used by `DesktopHelperDriver`. */
export type HelperServeOp =
  | 'probe'
  | 'abort'
  | 'clear_abort'
  | 'arm_takeover'
  | 'app_icon'
  | 'code_identity'
  | 'resolve_app'
  | 'resolve_apps'
  | 'focused'
  | 'fg_restore'
  | 'bg_pointer_batch_flush'
  | 'move'
  | 'drag'
  | 'scroll';
