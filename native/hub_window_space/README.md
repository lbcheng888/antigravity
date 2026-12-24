# `hub_window_space.node` (Antigravity 2.43.1)

Reconstructed C source for `/Applications/Antigravity.app/Contents/Resources/bin/hub_window_space.node` (Mach-O 64-bit arm64 dylib, 71,392 bytes).

## Architecture

- **N-API version**: `8` (`node_api_module_get_api_version_v1` returns `8`).
- **Dynamic SkyLight binding**: Lazy one-time `pthread_once` loader (`load_sls_once`) calls `dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY | RTLD_LOCAL)` and resolves 5 symbols via `dlsym`. If any symbol fails to resolve, the handle is closed with `dlclose` and `g_sls.loaded` stays `false`.
- **Disclosed symbols (5)**:
  1. `SLSMainConnectionID`
  2. `SLSGetActiveSpace`
  3. `SLSCopyManagedDisplaySpaces`
  4. `SLSCopySpacesForWindows`
  5. `SLSMoveWindowsToManagedSpace`

## Exported JavaScript Functions (6)

| Export | Behavior |
|---|---|
| `isAvailable()` | Returns `true` iff SkyLight loaded all 5 symbols and `SLSMainConnectionID() > 0`. |
| `disclosedSymbols()` | Returns the 5-element array of dynamically resolved SkyLight symbol names. |
| `getActiveSpaceId()` | Returns the active space ID as a double (`1..Number.MAX_SAFE_INTEGER`), or `0` on failure. |
| `getManagedSpaces()` | Returns up to 32 display records `{ displayIdentifier, currentSpaceId, spaces }` with up to 128 `{ id, type }` entries each. `Display Identifier` strings are bounded to 1–256 UTF-16 code units and `<1024` UTF-8 bytes. |
| `getWindowSpaceIds(windowId)` | Validates strict integer `windowId` in `1..UINT32_MAX` and returns up to 64 space IDs from `SLSCopySpacesForWindows(cid, 7, [wid])`. |
| `moveOwnWindowToSpace(windowId, targetSpaceId)` | Enforces `getpid()` window ownership via `CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, wid)`, requires the target space to be a live user desktop space (`type == 0`), invokes `SLSMoveWindowsToManagedSpace`, and reads back `SLSCopySpacesForWindows` to verify membership. |

## `moveOwnWindowToSpace` Result Shape & Reason Codes

Returns `{ ok: boolean, verified: boolean, spaceIds: number[], reason?: string }`.

- `invalid_args`: missing arguments or non-integer / out-of-range `windowId` (`1..UINT32_MAX`) or `targetSpaceId` (`1..Number.MAX_SAFE_INTEGER`).
- `not_own_pid`: target window not found in `CGWindowListCopyWindowInfo` or `kCGWindowOwnerPID != getpid()`.
- `unavailable`: SkyLight failed to load or `SLSMainConnectionID() < 1`.
- `invalid_target_space`: target space ID is not present as a `type == 0` user desktop space in `SLSCopyManagedDisplaySpaces`.
- `alloc_failed`: failed to allocate the single-element `CFArray` containing `windowId`.
- `readback_failed`: `copy_window_space_ids_js` failed to construct the readback JS array.
- `readback_mismatch`: `targetSpaceId` was not found in the post-move `SLSCopySpacesForWindows` readback.
- `verified` (boolean property `verified: true`): on verified success the binary sets `{ ok: true, verified: true, spaceIds: [...] }` and omits `reason` (`NULL`).

## All 15 Original Functions

1. `_node_api_module_get_api_version_v1`
2. `_napi_register_module_v1`
3. `_js_is_available`
4. `_js_disclosed_symbols`
5. `_js_get_active_space_id`
6. `_js_get_managed_spaces`
7. `_js_get_window_space_ids`
8. `_js_move_own_window_to_space`
9. `_load_sls_once`
10. `_dict_space_id`
11. `_cf_number_to_i32`
12. `_create_single_wid_array`
13. `_copy_window_space_ids_js`
14. `_make_move_result`
15. `_is_live_user_desktop_space`

## Build

```sh
make
make check-exports
```
