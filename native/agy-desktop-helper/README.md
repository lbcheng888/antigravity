# `agy-desktop-helper` Reconstruction

Clean architectural and symbol-level reconstruction of `/Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper` (macOS Computer Use native agent).

> **Read-only analysis:** `/Applications/Antigravity.app` was never modified. Unreconstructed instruction-level method bodies explicitly call `fatalError("Unreconstructed binary implementation: ...")` rather than returning stub or mock values.

## Target Binary Receipt

| Field | Value |
| --- | --- |
| Path | `/Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper` |
| Size | `11,861,856` bytes (~11.3 MiB) |
| Format | Mach-O 64-bit executable `arm64` |
| SHA-256 | `78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70` |
| Code Signature | `Developer ID Application: Google LLC (EQHXZ8M8AV)`, hardened runtime (`0x10000`) |
| Compiler / Toolchain (local inspection) | Apple Swift 6.4.4 (`swift-driver 1.168.6`), Node.js v24.14.0 (zero Python) |
| Local Extraction Date | `2026-12-25` |

## Directory Layout

```text
native/agy-desktop-helper/
├── README.md                              # Architecture, IPC, security invariants & receipts
├── Shaders/
│   └── EnergyGlow.metal                   # Verbatim extracted MSL shader (8,811 B)
├── Sources/
│   ├── CLIAndIPC.swift                    # CLI, env vars, error codes, Pairing, PermGuide, handle*
│   ├── SecurityGuardrails.swift           # PagePolicy, GateFacts, SecureEventInput, hard-deny lists
│   ├── Accessibility.swift                # AXWalk, AXRendererWebAreaTracker, AXRendererFlushLimiter
│   ├── InputAndTakeover.swift             # HeldKeyController, mouse/shift holds, takeover tap
│   ├── CaptureAndStreaming.swift          # FramePipe (AGYF/fd 3), H264Encoder, PreviewStream
│   ├── MetalOverlays.swift                # EnergyGlow*, AgentCursor*, AppLock*, FgIndicator*
│   ├── BackgroundLeases.swift             # BgZOrderState, BgKeyWindowLease, BgPopoverFocusLease, BgOp
│   ├── ForegroundStaging.swift            # FgSession, FgStage* panels/specs/restoration/invariants
│   └── AppDiscovery.swift                 # Spotlight, Nix, Home Manager, JetBrains, Steam discovery
├── metadata/
│   ├── swift-symbols-catalog.json         # Full structured Mach-O + Swift 5 reflection catalog
│   ├── main-methods.txt                   # Demangled `main.*` functions/methods with addresses
│   └── cstrings.txt                       # Unique ASCII `__TEXT,__cstring` literals
└── tools/
    └── extract-catalog.mjs                # Pure Node.js Mach-O + chained-fixup + Swift 5 extractor
```

## Catalog Statistics (`metadata/swift-symbols-catalog.json`)

| Metric | Count |
| --- | ---: |
| Defined symbols (`nm -U`) | `28,954` |
| Chained fixup bind imports decoded (`LC_DYLD_CHAINED_FIXUPS`) | `1,285` |
| Nominal type descriptors (all, incl. nested/local) | `352` |
| Top-level `main.*` nominal types | `234` (100% present in `Sources/*.swift`) |
| Swift 5 reflected types (`__swift5_types` / `__swift5_fieldmd`) | `485` |
| Protocol conformance descriptors | `314` |
| File-private source file groups (`_<32-hex>`) | `36` |
| Demangled `main.*` functions & methods (noise filtered) | `2,951` |
| Top-level `main.*` functions | `2,403` |
| `main.handle*` dispatch/event handlers | `10` |
| ObjC-bridged Swift classes (`_TtC4main*`) | `18` |
| Linked system frameworks | `17` |
| Unique `__TEXT,__cstring` ASCII strings | `4,283` |
| CLI flags (`--*`) | `5` |
| Environment variables | `6` |
| Bundle IDs referenced | `436` |
| App discovery path strings | `338` |

### Linked System Frameworks (`otool -L`)

`AppKit`, `ApplicationServices`, `Carbon`, `CoreServices`, `ScreenCaptureKit`, `CoreMedia`, `CoreVideo`, `VideoToolbox`, `Security`, `IOKit`, `Metal`, `QuartzCore`, `CoreFoundation`, `CoreGraphics`, `CoreText`, `CryptoKit`, `Foundation` (plus Swift runtime & weak overlay dylibs).

## CLI Interface & Environment Variables

Usage string (verbatim from `__TEXT,__cstring`):

```text
usage: agy-desktop-helper [probe [--no-tcc]|serve|perm-guide]
```

Subcommands & flags:
- `probe [--no-tcc]` — Capability probe (`main.probeInfo(checkTCC:checkBgInput:)`).
- `serve` — Main stdin/stdout JSON-RPC / line-framed IPC event loop (`main.serve()`).
- `perm-guide --pane <accessibility|screenRecording> --app <abs .app path> --name <display name <= 256B> --state <add|enable>` — Floating macOS System Settings permission helper (`main.runPermGuide(_:)`).

Environment variables:
- `AGY_DESKTOP_SELFTEST`
- `AGY_DESKTOP_TAKEOVER`
- `AGY_DESKTOP_TEST_HARD_BLOCK`
- `AGY_DESKTOP_TYPE_ANIMATION`
- `AGY_HELPER_TRACE`

### `main.handle*` Entrypoints (10)

1. `main.handle(_: [String: Any], fgRestoreStageEnqueueEpoch: UInt64?) throws -> [String: Any]`
2. `main.handleAgentColors([String: Any]) -> [String: Any]`
3. `main.handleAppLockSet([String: Any]) -> [String: Any]`
4. `main.handleBackground(String, [String: Any], OpContext) throws -> [String: Any]`
5. `main.handleHeldKeyAppActivation(NSRunningApplication?)`
6. `main.handlePairingOp(String, [String: Any]) throws -> [String: Any]`
7. `main.handlePermGuideOp(String, [String: Any]) throws -> [String: Any]`
8. `main.handlePreviewOp(String, [String: Any]) throws -> [String: Any]`
9. `main.handleTakeoverTapEvent(type: CGEventType, event: CGEvent, tapGen: UInt64?) -> Unmanaged<CGEvent>?`
10. `main.handleTakeoverTapSelftest([String: Any]) throws -> [String: Any]`

## Subsystem Architecture

1. **CLI & IPC (`Sources/CLIAndIPC.swift`)**: Entrypoints, `HelperError`, `OpContext`/`OpActor`, `PairingPrompt`/`PairingPanel`, `PermGuideController`/`PermGuidePanel`/`PermGuideTile`, `ScreenRecordingGate`, and 33 verbatim helper error codes (`SECURE_FIELD_REFUSED`, `WINDOW_PROTECTED`, `E1_SOURCE_OCCLUDED_FROZEN`, `E2_CAPTURE_DROPPED`, `POLICY_BLOCKED`, `URL_NEEDS_PERMISSION`, etc.).
2. **Security Guardrails (`Sources/SecurityGuardrails.swift`)**:
   - `PagePolicy` protocol implemented by `HardDenyPagePolicy(hardBlocked:)` and `FailClosedEnforcePolicy(base:)`.
   - `GateFacts` (36 fields covering role/subrole/identifier/label, sheet/system-dialog/upload-picker flags, secure field detection, default-button inspection, and fail-closed read-failure booleans).
   - `CodeSignAuthority` (`.appleTeam(String)`, `.applePlatform`, `.unverified`), `IdentityFacts`/`IdentityVerdict`, and `GateXcodeCodeSignatureFacts` (hardened runtime + Apple dev-tools team anchor verification).
   - `SecureEventInputOwnerInfo` + 18-case `SecureEventInputDecisionReason` enum for diagnosing Secure Event Input locks (cross-UID, system security process, remote view/extension, affiliated ancestry/bundle, ambiguous frontmost owner).
   - Extracted hard-deny lists for browsers, browser WebApp prefixes, password managers, auth/security UI panels, terminal emulators, and dangerous code-sign entitlements.
   - Passive non-browser web-area/URL/secure-field scanner types.
3. **Accessibility (`Sources/Accessibility.swift`)**: Priority-queued `AXWalk` (`chrome`, `overlay`, `tailProbes`, `content`, `deferredContent`), `AXRendererWebAreaTracker` (bounded PID cache), `AXRendererFlushLimiter` (flush rate limiter), snapshot pinning (`AXPinnedBaseline`), and open-file Finder validation.
4. **Input & Takeover (`Sources/InputAndTakeover.swift`)**: `HeldKeyController` with dual locking (`os_unfair_lock_s` fast-path for modifier/drift flags + `NSLock` slow-path for hold entries, watchdog & monitor `DispatchSourceTimer`s, active mouse/typing-shift holds), plus takeover tap and Escape fallback controls.
5. **Capture & Streaming (`Sources/CaptureAndStreaming.swift`)**:
   - `FramePipe` writing framed packets to **`fd 3`** (`kFramePipeFD = 3`) with 4-byte **`AGYF`** magic bytes located in `__TEXT,__const` at file offset **`0x7bb6c0` (`8,107,712`)**.
   - `H264Encoder` wrapping `VTCompressionSession` with low-latency fallback logging and dynamic fps/bitrate/keyframe control.
   - `PreviewStream` orchestrating `SCStream`, crop/matte `CVPixelBufferPool`s, async window/policy judge (`PreviewJudgeState`), oversize step-down state machine (`PreviewOversizeDropState.Action`), and occlusion/health tracking (`PreviewStreamHealthTracker`).
6. **Metal Overlays (`Sources/MetalOverlays.swift`)**: `EnergyGlowMetal` / `EnergyGlowView` / `EnergyGlowStyle` / `EnergyGlowUniforms` (exact layout matching `Shaders/EnergyGlow.metal`), `AgentCursor*` panels/view/drag tracker, `AppLock*` overlay/pill/cursor/Mission-Control sync, and `FgIndicatorGlowPanel` / `FgIndicatorHudPanel`.
7. **Background Leases (`Sources/BackgroundLeases.swift`)**: `BgZOrderState` & `BgSideEffectState` for non-disruptive background input and z-order recovery, `BgKeyWindowLease` / `BgKeyLeaseDecision`, `BgPopoverFocusLease` / `BgPopoverLeaseAction`, `BgOp`, and `BgWindowSessionState`.
8. **Foreground Staging (`Sources/ForegroundStaging.swift`)**: `FgSession`, `FgOverlayInvariantSnapshot` (14 invariant booleans), `FgStageSpec`, `FgStageBackdropPanel`, cross-space colocation checks (`FgStageColocationCheck`), dynamic flex planning, child-dialog clamping, pointer disruption detection, and verified restore loop.
9. **App Discovery (`Sources/AppDiscovery.swift`)**: Tiered lookup (`standardPrimary`, `standardExtended`, `packageManager`, `spotlightOrLaunchServices`) supporting Spotlight (`com.google.antigravity.desktop-helper.spotlight-apps`), `/Applications/Nix Apps`, `/Applications/Home Manager Apps`, `/Library/Application Support/JetBrains/Toolbox/apps`, `/Library/Application Support/Steam/steamapps/common`, Homebrew Caskroom/opt, and vendor one-level scans.

## Metal Shader Extraction Receipt

| Field | Value |
| --- | --- |
| Output File | `Shaders/EnergyGlow.metal` |
| Binary File Offset | `8184912` (`0x7ce450`) |
| Length | `8811` bytes (221 lines, null-terminated C string) |
| SHA-256 | `41de015d5d5370e92205755ade1b54948a65329f593c8bcf493b3704dcb8d250` |
| Entrypoints | `vertex VOut energy_vertex(uint vid [[vertex_id]])`, `fragment float4 energy_fragment(VOut in [[stage_in]], constant Uniforms &u [[buffer(0)]])` |
| `metal` Compile Test | `xcrun -sdk macosx metal -c Shaders/EnergyGlow.metal -o /tmp/energy_glow.air` → `rc=1` (`cannot execute tool 'metal' due to missing Metal Toolchain; use: xcodebuild -downloadComponent MetalToolchain`) |

## Verification Receipts

- `node tools/extract-catalog.mjs` → `rc=0` (wrote `metadata/swift-symbols-catalog.json`, `metadata/main-methods.txt`, `metadata/cstrings.txt`, `Shaders/EnergyGlow.metal`).
- `swiftc -parse Sources/*.swift` → `rc=0` (0 errors across all 9 Swift files).
- Nominal type coverage check against `metadata/swift-symbols-catalog.json` → `234 / 234` top-level `main.*` nominal types present (`0` missing).
- Zero Python invoked or created; pure Node.js + macOS developer tools (`nm`, `otool`, `xcrun swift-demangle`, `swiftc`, `xcrun metal`).
