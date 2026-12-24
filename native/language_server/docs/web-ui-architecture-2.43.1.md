# Antigravity Desktop `2.43.1` Embedded Web UI & Resources Architecture

Source binary (read-only): `/Applications/Antigravity.app/Contents/Resources/bin/language_server` (`232,557,200` B, SHA-256 `fe6d2adcf92165d09ac06f29d162daf8e2155f562f061e4b79e10e82d5aa0669`, built with `-tags=external,include_agyhub_bundle`).

Extracted bundle: `web-bundle-2.43.1/` via [`scripts/extract-web-bundle.js`](../../../scripts/extract-web-bundle.js) (offset `0xb89c0d0` .. `0xc5ccc93`, `13,831,107` B ZIP, SHA-256 `7dc864b39f017463e0b8a18f29d2daad6a1488ba13cac1f95eba5708d298fb3a`, `579` entries: `570` files + `9` dirs, `51,176,282` B uncompressed, `570/570` CRC-32 PASS).

---

## 1. Entry Flow & Host Bridge

```text
index.html (3,842 B, title: "Jetski Web")
  ├─ inline boot script 1:
  │    ├─ polyfills window.process.env.NODE_ENV (devMode ? "development" : "production")
  │    ├─ sets window.process.platform from navigator.userAgent (darwin / win32 / linux)
  │    └─ wraps window.customElements.define to ignore duplicate mce-autosize-textarea registration
  ├─ stylesheets: /jetbox.css?v=4374f81b (90,462 B), /compiled_tailwind.css?v=b631f49d (480,591 B)
  ├─ inline boot script 2 (anti-flash theme):
  │    └─ reads ?hostTheme=dark|light URL param (fallback: prefers-color-scheme) -> documentElement.style.colorScheme
  ├─ <div id="root"></div>
  ├─ <script defer src="/prism_bundle.js?v=87de4f69"></script> (147,225 B)
  └─ <script src="/main.js?v=ab5ba791"></script> (15,821,888 B, 31,268 lines)
       ├─ React createRoot(document.getElementById("root"))
       ├─ Router mode: memory (when configured) or browser history
       ├─ Reads window.__APP_CONFIG__ & Electron preload globals
       └─ Opens ConnectRPC transport to language_server (header: x-codeium-csrf-token)
```

### Runtime Configuration & Electron Preload Globals

Observed directly in `main.js`:

| Global | Observed properties / methods | Role |
| --- | --- | --- |
| `window.__APP_CONFIG__` | `allowedDomains`, `appVersion`, `csrfToken`, `devMode`, `isRemoteAgents`, `isRemoteAgentsEnterprise`, `isRemoteControl`, `locale`, `productName`, `releaseChannel` | Server-injected boot configuration |
| `window.electronNative` | `customWindowControls`, `setTitleBarOverlay`, `closeContextMenu`, `getPathForFile`, `onWebviewFaviconUpdated`, `openExternal`, `showContextMenu` | Electron window chrome, context menu, file path, webview favicon & external links |
| `window.nativeStorage` | persistence bridge (flushes `pendingChanges` batches) | Native key/value storage |
| `window.nativeNotifications` | `onClicked(...)` | OS-level agent notification bridge |
| `window.electronUpdater` | `getState()`, `onStateChanged(...)` | Desktop auto-updater state stream |
| `window.desktopMic` | `getAccessStatus()`, `requestAccess()`, `openSystemPreferences()` | macOS microphone permission bridge |
| `window.sshRemote` | `connectToHost`, `hiddenConfigHosts`, `hostNoticeShown`, `kind`, `stopServer`, `switchToThisComputer` | SSH remote host switching |
| `window.agyComputerPreview` | Computer Use live preview handle | Feeds Computer Viewer pane |
| `window.agyBrowser*` | `agyBrowserSetInspectMode`, `agyBrowserSetCommentAnchors`, `agyBrowserClearSelection`, `agyBrowserScrollToCommentAnchor`, `agyBrowserSelectionWatcherInstalled` | Embedded browser inspection & comment anchors |
| `window.agentBrowserNav` | Navigation hook | Browser viewer navigation |
| `window.__ANTIGRAVITY_SIDECAR_CONFIG__` | Sidecar config | Embedded sidecar view boot config |

### ConnectRPC Transport & Auth

- Sends `x-codeium-csrf-token` from `options.csrfToken()` (populated via `window.__APP_CONFIG__.csrfToken`).
- Optional host headers: `x-host-client`, `x-host-ide-version`, `x-host-browser-enabled`.
- Supports client variants detected via `window.electronNative` (Electron Desktop vs AndroidDesktop vs Web Desktop/Mobile vs RemoteControl vs RemoteAgents/Enterprise).
- Uses protobuf-es generated descriptors targeting `exa.language_server_pb.LanguageServerService` (`435` RPCs in `language_server 2.43.1`, vs `437` in `agy 1.6.4`; removed RPCs: `GetActivityStats`, `UpdateCustomMarketplace`).

### Router Paths (12)

`/`, `/artifact`, `/chatski-connect`, `/customizations`, `/customizations/bundles`, `/feeds`, `/onboarding`, `/s`, `/settings`, `/settings-standalone`, `/sidecars`, `/terminal-standalone`.

---

## 2. Major UI Surfaces & Components

Key feature areas identified via `main.js` symbols, router paths, feature flags, and `i18n/en.json` (`7,577` keys across `30` locales including `zh-CN.json`):

1. **Conversation Navigator & Conversation Chapters**
   - Uses two RPCs on `LanguageServerService`:
     - `getTrajectoryTurns` (`rpc GetTrajectoryTurns(GetTrajectoryTurnsRequest) returns (GetTrajectoryTurnsResponse);`) — called with `trajectoryVerbosity: ClientTrajectoryVerbosity.PROD_UI` to load per-turn metadata for navigation.
     - `getChapterTitles` (`rpc GetChapterTitles(GetChapterTitlesRequest) returns (GetChapterTitlesResponse);`) — called with `{ cascadeId, ranges }` to fetch heading titles for turn ranges.
   - RTK Query endpoint `getChapterTitle` uses `forceRefetch: ({ endpointState }) => endpointState?.data === ""` so empty chapter titles retry cleanly.
   - UI labels (`i18n/en.json`):
     - `1566130768706463701`: `"Turn $TURN_NUMBER$"`
     - `6091080407144246870`: `"$CHAPTER_HEADING$, $TURN_COUNT$"`
     - `8098657862661050713`: `"$CHAPTER_HEADING$ · $TURN_COUNT$"`
   - React hook `Fvd({ cascadeId, turns, trajectorySlice, getTrajectoryTurns, debugMode, enabled })` coordinates turn loading and tracks mounted conversations (`trackMountedConversation`, including `parentConversationId` and `rootConversationId`).

2. **Swarm UI / Board**
   - Rendered via `LastTextResponse` (`ptd`) with `showSwarmBoardPill` prop; renders `ntd` pill when gated by experiment flag `enable-remote-swarm-pill` and response text does not already contain `sidecar://swarm/swarm_board` or `sidecar://swarm_board`.
   - Sidecar deep-link protocol: `sidecar://swarm/swarm_board` (and shorthand `sidecar://swarm_board`).
   - `i18n/en.json` `1669312866762993269`: `"Open the Swarm UI"`.

3. **Plan / Execute**
   - `planMode` (`49` references) and `implementation_plan` (`4` references) inside `main.js`.
   - `i18n/en.json` contains `64` plan-related and `12` execute-related strings governing planning workflows and command execution permissions.

4. **Artifacts**
   - Dedicated route `/artifact`, `artifactView` (`84` refs), `artifactReview` (`23` refs), plus PDF viewer backed by `workers/pdf.min.mjs`, `workers/pdf.worker.mjs`, and `workers/pdfjs_loader.mjs`.
   - Includes annotation/comment selection state (`pendingAnnotations`, `activeAnnotationId`, `isCommenting`, `showSmartTextNotice`).

5. **Browser Viewer**
   - Feature gates: `browserAuxPane` (`24` refs), `liveBrowserView` (`23` refs), `browserSubagentWebview` (`18` refs), `remoteConversationBrowserPane` (`6` refs).
   - Inspect/comment overlays injected via `window.agyBrowserSetInspectMode(bool)`, `window.agyBrowserSetCommentAnchors`, `window.agyBrowserClearSelection`, `window.agyBrowserScrollToCommentAnchor`.
   - `i18n/en.json`: `"Browser Subagent Viewer"` (`1252340821582821325`, `8715962654034875490`), `200` browser-related strings including new Split View copy (`4015780547729769198`, `6737332830796389600`).

6. **Computer Viewer**
   - `window.agyComputerPreview` paired with `liveBrowserView` gating in `i1e(window.agyComputerPreview, { includeLiveBrowser })`.
   - Mirrors backend `language_server` `computer` / `computerviewerpb` services and `agy-desktop-helper` / `agy-desktop-rtc` native agents.
   - `i18n/en.json`: `103` computer-related strings including `"Waiting for computer app access approval"` (`1029043806992501477`) and new app allowlist guardrail copy (`8428472580090980684`: password managers, web browsers, system authentication prompts, and Terminal always blocked).

7. **Settings**
   - Routes `/settings` and `/settings-standalone`, plus `i18n/en.json` `145` setting-related strings (`"Project Settings"`, `"No settings match $QUERY$"`).
   - Covers sandbox rules, remote control/agents, permissions, theme customizer (`getThemeCustomizer`), and voice mode selection (`27` files in `voices/`).

8. **MCP / Plugins / Customizations**
   - Routes `/customizations`, `/customizations/bundles`, `/sidecars`.
   - `main.js`: `mcpServers` (`149` refs), `customMarketplace` (`15` refs), `listMcp` (`8` refs), `callMcpAppTool` (`4` refs).
   - `i18n/en.json`: `245` plugin-related strings and `125` MCP-related strings.

### Auxiliary Web Assets (`native/language_server/web-assets/`, `366,241` B total)

- `index.html` (`3,842` B) — entry HTML documented above.
- `jetbox.css` (`90,462` B) — core layout/component CSS.
- `audio_processor.js` (`3,732` B, `132` lines) — `AudioWorkletProcessor` subclass `AudioStreamingProcessor` registered as `'audio-streaming-processor'`; resamples mic input to `TARGET_SAMPLE_RATE = 16000` Hz in `CHUNK_SAMPLES = 640` sample frames (40 ms). Mirrors `src/hooks/voiceAudio.ts` `createMicWorkletKernel`.
- `diff_worker.js` (`13,255` B, `474` lines) — Web Worker handling `{ id, original, modified }` -> `{ id, additions, deletions }` (or `{ id, error }`), supporting `diffArrays` and `diffStats`.
- `page_agent_bundle.js` (`163,405` B) & `page_facade_bundle.js` (`91,545` B) — detailed below.

---

## 3. `page_agent_bundle.js` & `page_facade_bundle.js` Architecture

Both bundles are loaded via `main.js` helper `ync(name, expectedVersion)` (reads `globalThis.__agyExpectedPageAgentBundleVersion` / `globalThis.__agyExpectedPageFacadeBundleVersion`, falling back to `"2.0.0"`), supporting `/jetski-devs/web/<id>/...`, `/web/<id>/...`, and root paths.

### `page_agent_bundle.js` (`163,405` B, SHA-256 `2870562687d12dbbed0eb38f518fe3296f4c2b60045c1137017d2d4c44d60699`)

- **Exports**: `globalThis.__agyBuildPageAgentScript` (factory function) and `globalThis.__agyPageAgentBundleVersion`.
- **Versioning**: internal version `"2.0.0"`, overridden at bundle tail with build hash **`"c2ad55ef"`**.
- **Responsibility**: In-page DOM instrumentation & accessibility/ARIA snapshot generator injected into browser pages:
  - Builds YAML ARIA snapshots (`ariaSnapshot`, `snapshotId`, `hudName`, `rawAriaName`, `role`, `highStakes`, `autosaveHint`, `frameSlots`, `opaqueFrameCount`, `occludedBy`, `truncated`).
  - Handles frame-owner bookkeeping (`registerDomPath`, `setFrameOwners`, `scrollFrameOwnerIntoView`, `focusFrameOwner`, `checkFramePointHit`, `enterFrame`, `crossOriginFrames`).
  - Performs safe element actions & scroll visibility checks (`scrollIntoView`, `ensureCheckedAfterClick`, `handledHtml5`, `matchesExpected`, `strictError`, `violation`).
- **Delta vs `agy 1.6.4`**: `+117` B (`163,405` vs `163,288` B); minor codegen/minifier shift.

### `page_facade_bundle.js` (`91,545` B, SHA-256 `223b901d099d3d41fda66f3b8ab8e9c36ec93397a3f77fe5efb7dfdccffa87a5`)

- **Exports**: `globalThis.__agyBuildPageFacade` (Playwright-like automation facade factory) and `globalThis.__agyPageFacadeBundleVersion`.
- **Versioning**: internal version `"2.0.0"`, overridden at bundle tail with build hash **`"bd37080b"`**.
- **Responsibility**: High-level page/frame/locator API mirroring Playwright semantics:
  - Navigation & lifecycle: `goBack`, `goForward`, `reload`, `url`, `title`, `viewportSize`, `setViewportSize`, `waitForLoadState`, `waitForURL`, `waitForTimeout`, `waitForResponse`, `waitForEvent`, `networkRequests`, `bringToFront`, `close`, `opener`, `isClosed`, `context`, `once`, `off`, `setDefaultDialogAction`.
  - Locators: `locator`, `frameLocator`, `getByRole`, `getByText`, `getByLabel`, `getByPlaceholder`, `getByAltText`, `getByTitle`, `getByTestId`, `filter`, `and`, `first`, `nth`, `last`, `all`, `owner`, `contentFrame`.
  - Actions & sensing: `click`, `dblclick`, `tap`, `hover`, `dragTo`, `focus`, `blur`, `fill`, `clear`, `type`, `insertText`, `press`, `pressSequentially`, `dispatchEvent`, `ariaSnapshot`, `formSchema`, `fillForm`, `screenshot`.
  - Dispatches synthetic CDP/input events: `mouseMove`, `mouseDown`, `mouseUp`, `mouseWheel`, `keyDown`, `char`, `keyUp`, `typingPulse`.
  - Standardized error codes: `ACTION_FAILED`, `SCRIPT_ERROR`, `NAVIGATION_NEEDS_PERMISSION`, `UPLOAD_NEEDS_PERMISSION`, `HIGH_STAKES_CONFIRMATION_REQUIRED`, `NAVIGATION_BLOCKED`, `ERR_DISALLOWED_URL`, `OPTION_NOT_FOUND`, `USER_TAKEOVER`, `TIMEOUT`.
- **Notable delta vs `agy 1.6.4`**: `-118` B (`91,545` vs `91,663` B). **`BOT_CHECK_DETECTED` error mapping was removed** (`4` occurrences in `1.6.4` -> `0` occurrences in `2.43.1`), while `USER_TAKEOVER` remains (`1` -> `1`).

---

## 4. Diff Summary: `web-bundle-2.43.1` vs `cli/extracted/web-bundle` (`agy 1.6.4`)

Full receipt: [`../metadata/web-bundle-diff.json`](../metadata/web-bundle-diff.json).

- Both bundles contain **570 files** (`added: 0`, `removed: 0`).
- **535 files are byte-for-byte identical**: `prism/` (179), `symbols-icons/` (316), `voices/` (27), `workers/` (4), and 9 root files.
- **35 files changed** (net `-1,142,787` B):
  - `main.js`: `15,821,888` vs `16,144,824` B (`-322,936` B)
  - `compiled_tailwind.css`: `480,591` vs `496,151` B (`-15,560` B)
  - `index.html`: `3,842` vs `3,842` B (`0` B; cache-busting `?v=` hashes updated)
  - `page_agent_bundle.js`: `163,405` vs `163,288` B (`+117` B)
  - `page_facade_bundle.js`: `91,545` vs `91,663` B (`-118` B)
  - All `30` `i18n/*.json` files (`en.json`: `7,577` keys vs `7,915` keys; `+9` added for cloud `/env-setup`, Chrome Split View, HTTPS/git remote plugin pointer, Permission Details, link copied, and app allowlist guardrails; `-347` removed including the **Activity** stats dashboard strings matching the removed `GetActivityStats` RPC and `activity_cache.proto`).

---

## 5. Other Embedded Archives in `language_server 2.43.1`

### Embedded Python 3.13.18 (`tar.gz`)

- **Offset**: `0xc5ccc93` .. `0xdae0383` (immediately following the `agy_hub_web_bundle` ZIP).
- **Compressed size**: `22,099,696` B (`21.08 MiB`, gzip magic `1f 8b 08 00 ...`).
- **Uncompressed tar size**: `59,289,600` B (`56.54 MiB`, SHA-256 `3113459e0f4f1d4028b94bee82f26b4286df4cf2fc73fe5bd4d1fdda9771b28f`).
  *(Note: actual uncompressed archive measured directly via `zlib.gunzipSync` is `56.54 MiB`, not `29.6 MB`.)*
- **Build identity (`python/BUILDINFO`)**:
  ```text
  python-build-standalone 20261123
  CPython 3.13.18
  target darwin-arm64 (aarch64-apple-darwin)
  ```
- **Tar entries**: `1,478` total (`1,366` files, `104` directories, `8` symlinks).
- **Largest components**:
  - `python/lib/python3.13/` (`21,000,465` B, `187` top-level stdlib entries; includes `venv`, `sqlite3`, `ssl.py`, `ctypes`, `json`, `asyncio`, `unittest`; excludes `pip` and `ensurepip`)
  - `python/bin/python3.13` (`17,660,544` B) + symlinks `python`, `python3`, `python3-config`, `pydoc3`
  - `python/lib/libpython3.13.dylib` (`17,660,368` B)
  - `python/include/python3.13/` (`1,830,501` B)
  - `python/share/man/` (`24,945` B)
  - `site-packages/` contains only `README.txt` (clean stdlib runtime).
- **Trailing bytes after gzip (`0xdae0383` .. EOF)**: `3,049,229` B (overlaps `__LINKEDIT` at file offset `230,801,408` / `0xdc1e900` containing code signature).

### Embedded `tzdata` ZIP

- **Offset**: `0x4ac6ae3` .. `0x4b2a568` (inside `__TEXT`).
- **ZIP size**: `408,197` B (`398.6 KiB`, SHA-256 `e134486e2884878a957e658bce719f58fd8e169b0cfaa00c10707ae4ed52c7ac`).
- **Contents**: `598` entries, `345,719` B total uncompressed zoneinfo data, `36,012` B central directory.
- **Region breakdown**: `America` (169), `Asia` (99), `Europe` (64), `Africa` (54), `<top>` (45), `Pacific` (44), `Etc` (35), `Australia` (23), `Antarctica` (12), `Atlantic` (12), `US` (12), `Indian` (11), `Canada` (8), `Brazil` (4), `Mexico` (3), `Chile` (2), `Arctic` (1).
