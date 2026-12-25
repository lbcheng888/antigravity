# Antigravity Native Components (`native/`)

This directory holds the 6 reconstructed native components for Antigravity `2.43.1` on macOS arm64, plus the unified zero-Python verification harness (`verify-all.mjs`).

## Prerequisites

- **OS / Arch**: macOS `arm64` (tested on Darwin arm64)
- **Xcode Command Line Tools**: `clang` and `swiftc` (`Apple Swift 6.4+`)
- **Go**: `1.24+` (tested with `go1.27.4 darwin/arm64`)
- **Node.js**: `20+` (tested with `v24.14.0`, including `include/node/node_api.h` for N-API builds)
- **Zero Python**: all tooling and verification scripts are pure Node.js, Go, Swift, or C.

## Components

| # | Directory | Language / Runtime | Purpose |
|---|---|---|---|
| 1 | `hub_window_space/` | C (N-API v8 `.node` addon) | Dynamic `SkyLight.framework` bindings (`isAvailable`, `disclosedSymbols`, `getActiveSpaceId`, `getManagedSpaces`, `getWindowSpaceIds`, `moveOwnWindowToSpace`) |
| 2 | `cable_ble_scanner/` | Swift (`CoreBluetooth`) | caBLE v2 FIDO BLE advertisement scanner (`FFF9`, `FDE2`, `FDDE`) with parent-EOF watchdog |
| 3 | `agy-desktop-script/` | Swift (`JavaScriptCore` + Seatbelt) + `bootstrap.js` | Sandboxed JS runner (`(version 1)(deny default)`, zero `rlimit`s, env scrubbing, FD hygiene, `selftest` probes) |
| 4 | `agy-desktop-rtc/` | Go (`pion/webrtc/v4`) | WebRTC media/data-channel sidecar reading `AGYF` frames from fd `3` (`desktoprtc/frames.go`) |
| 5 | `agy-desktop-helper/` | Swift (`AppKit`, `AX`, `ScreenCaptureKit`, `VideoToolbox`, `Metal`) | Desktop Computer Use agent with `Shaders/EnergyGlow.metal`, TCC/hard-deny gates, H.264 encoder, and `FramePipe` fd `3` writer |
| 6 | `language_server/server/` | Go stdlib | Standalone HTTP + ConnectRPC + RFC 6455 `/connect-websocket` server with atomic `state.json` persistence |

## `AGYF` Media Pipe Wire Protocol (`fd 3`)

Unix sidecars transfer media frames from `agy-desktop-helper` to `agy-desktop-rtc` over inherited file descriptor **`3`** (`kFramePipeFD = 3`):

```text
+------------+----------------+----------------------+------------------+----------------+
| 4B "AGYF"  | 4B BE hdrLen   | JSON frameHeader     | 4B BE payloadLen | payload bytes  |
| magic      | (1 .. 16384)   | (hdrLen UTF-8 bytes) | (0 .. 8388608)   | (payloadLen B) |
+------------+----------------+----------------------+------------------+----------------+
```

Required `frameHeader` fields (parsed by `native/agy-desktop-rtc/desktoprtc/frames.go`):

```json
{
  "session_id": "0123456789abcdef0123456789abcdef",
  "slot": 0,
  "ts_ms": 1000,
  "key": true
}
```

- `session_id`: non-empty string (`""` rejected)
- `slot`: integer pointer (`nil` / omitted rejected)
- `ts_ms`: presentation timestamp in milliseconds (inter-frame delta clamped to `[1ms, 1s]`, default `33ms`)
- `key`: boolean keyframe indicator
- On malformed headers, oversized lengths, or invalid JSON, `recordReader` resyncs to the next `"AGYF"` marker. On truncated trailing bytes, it returns `io.ErrUnexpectedEOF`.
- Both `agy-desktop-helper` (`Sources/CaptureAndStreaming.swift` / `Sources/CLIAndIPC.swift`) and `agy-desktop-rtc` (`desktoprtc/frames.go`) enforce this exact wire format with strict bounds validation and fail-closed rejection of invalid headers.

## Running Verification

```bash
# Run all 6 components + live Swift->Go AGYF interop + web bundle CRC list-only check
node native/verify-all.mjs

# Skip language_server/server while it is being edited concurrently
node native/verify-all.mjs --skip-ls

# Emit structured JSON summary
node native/verify-all.mjs --json
```

`verify-all.mjs` compiles all temporary binaries and the Go `recordReader` interop harness into `os.tmpdir()`, removes them unconditionally on exit, leaves no stray artifacts in `native/`, and exits non-zero on any failure.

### What Each Check Validates

1. **`hub_window_space`**: `clang -O2 -Wall -Wextra` build, `nm -gU` N-API exports, live Node load verifying all 5 disclosed SkyLight symbols and invalid-arg handling.
2. **`cable_ble_scanner`**: `swiftc -O` build, Mach-O `arm64` check, `CableBleScanner` symbol presence (does not invoke live Bluetooth scan to avoid interactive TCC prompts).
3. **`agy-desktop-script`**: `node --check bootstrap.js`, exact byte-size (`93780`) and SHA-256 verification, `swiftc -O` build, live `selftest` validating Seatbelt denials, zero foreign env vars, and JSC integrity.
4. **`agy-desktop-rtc`**: `go vet ./...`, `go build ./cmd/agy-desktop-rtc`, `go test -race ./...`, negative CLI usage check (`rc=2`).
5. **`agy-desktop-helper`**: zero `fatalError` scan across all 9 `Sources/*.swift`, `swiftc -O` build, `probe --no-tcc` (live `EnergyGlow.metal` compilation), `serve` IPC smoke (`ping`, `discover_apps`, `check_gate` deny `1password` / allow `TextEdit`, `encode_test` H.264), negative `perm-guide` check (`rc=2`).
6. **`swift-go-agyf-interop`**: compiles a temporary Go reader in `os.tmpdir()` symlinking the real `agy-desktop-rtc/desktoprtc/frames.go`, pipes live `agy-desktop-helper` fd `3` straight into the Go process's stdin, and validates decoded `frameHeader` fields, `payload_len > 0`, and clean EOF.
7. **`language_server`**: asserts no stray `native/language_server/server/server` binary, then runs `go vet ./...`, `go build`, and `go test -race ./...`.
8. **`extract-web-bundle`**: runs `node scripts/extract-web-bundle.js --list-only` and verifies zero CRC failures across all embedded entries.
