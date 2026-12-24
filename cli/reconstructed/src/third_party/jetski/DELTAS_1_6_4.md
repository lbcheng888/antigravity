# `agy 1.5.10 → 1.6.4` Reconstructed Subsystems Delta Ledger

> **Honesty notice**: The existing **82** `.go` files under [cli/reconstructed/src/third_party/jetski/](file:///Users/mac/antigravity/cli/reconstructed/src/third_party/jetski/) remain **v`1.5.10` baseline** semantic reconstructions. Their `// Binary VA: 0x...` comments point to `agy v1.5.10` (`780ee763...`) addresses and have **not** been rewritten to `1.6.4` addresses.
>
> All VAs, sizes, and source line numbers below are verified directly against **`agy v1.6.4`** (`/Users/mac/.local/bin/agy`, `315,470,000 B`, SHA-256 `13582618a5470511c1fdecfb77f725757076785defb807e6803a06413e43f926`) via `cli/metadata/jetski-functions.jsonl` and `cli/tools/agy-analyzer/agy-analyzer decompile`.

---

## 1. Subsystem 1: `cli/backend/auth/` (`11 → 16` files, `91 → 237` funcs, `37,488 B → 93,936 B`)

New files introduced in `1.6.4` (see `metadata/diff-1.5.10-to-1.6.4.json`):
- `cli_login.go` (`29` funcs), `cli_logout.go` (`1` func)
- `token_storage_unified.go` (`24` funcs), `token_storage_external.go` (`1` func)
- `unified_oauth.go` (`20` funcs), `unified_enterprise.go` (`0` emitted funcs)

### Verified `1.6.4` Key Symbols & VAs

| VA | Size | Symbol | Source |
| :--- | ---: | :--- | :--- |
| `0x102cf2500` | `608 B` | `auth.RunCLILogin` | `cli/backend/auth/cli_login.go:L134` |
| `0x102cf2760` | `2080 B` | `auth.CheckCLILoginStatus` | `cli/backend/auth/cli_login.go:L173` |
| `0x102cf2f80` | `336 B` | `auth.authenticateADCWithContext` | `cli/backend/auth/cli_login.go:L293` |
| `0x102cf3180` | `1136 B` | `auth.validateCLIToken` | `cli/backend/auth/cli_login.go:L319` |
| `0x102cf35f0` | `304 B` | `auth.classifyRefreshError` | `cli/backend/auth/cli_login.go:L346` |
| `0x102cf3720` | `1344 B` | `auth.listenLoopbackDualStack` | `cli/backend/auth/cli_login.go:L365` |
| `0x102cf3c60` | `2208 B` | `auth.runLoopbackLogin` | `cli/backend/auth/cli_login.go:L407` |
| `0x102cf4500` | `880 B` | `auth.runPasteCodeLogin` | `cli/backend/auth/cli_login.go:L484` |
| `0x102cf4870` | `768 B` | `auth.exchangeCLIToken` | `cli/backend/auth/cli_login.go:L520` |
| `0x102cf5e50` | `528 B` | `auth.RunCLILogout` | `cli/backend/auth/cli_logout.go:L36` |
| `0x102cf89c0` | `176 B` | `auth.ActiveCLITokenFilePath` | `cli/backend/auth/token_storage_external.go:L11` |
| `0x102cf8a70` | `256 B` | `auth.resolveSessionFlagPath` | `cli/backend/auth/token_storage_unified.go:L54` |
| `0x102cf8b70` | `688 B` | `auth.newSlottedTokenStorage` | `cli/backend/auth/token_storage_unified.go:L65` |
| `0x102cf8e20` | `176 B` | `auth.CLIUnifiedTokenFilePath` | `cli/backend/auth/token_storage_unified.go:L93` |
| `0x102cf8ed0` | `176 B` | `auth.CLIUnifiedSessionFlagPath` | `cli/backend/auth/token_storage_unified.go:L99` |
| `0x102cf8f80` | `288 B` | `auth.ActiveSlottedFileTokenPath` | `cli/backend/auth/token_storage_unified.go:L130` |
| `0x102cf90a0` | `256 B` | `(*daemonSlotCleanupStorage).UpdateStoredToken` | `cli/backend/auth/token_storage_unified.go:L162` |
| `0x102cfa040` | `1264 B` | `(*unifiedOAuth).StartInteractive` | `cli/backend/auth/unified_oauth.go:L88` |
| `0x102cfa530` | `320 B` | `(*unifiedOAuth).SubmitAuthorizationCode` | `cli/backend/auth/unified_oauth.go:L131` |
| `0x102cfa6f0` | `784 B` | `auth.parseAuthorizationInput` | `cli/backend/auth/unified_oauth.go:L216` |

Key verified behavior from `agy-analyzer decompile`:
- `RunCLILogout` calls `codeassistclient.ExtractOIDCClaims` and `codeassistclient.RemoveTokenStrictly`, surfacing `"failed to remove saved credentials: %w"` or `"token storage is required"`.
- `CLIUnifiedTokenFilePath` joins `<dir>/<app>-oauth-token-unified` (slotted storage via `newSlottedTokenStorage` and `daemonSlotCleanupStorage`).

---

## 2. Subsystem 2: `cortex/core/native_swarm/` (`17 → 18` root files, `191 → 258` root funcs)

New file: `kill_cleanup.go` (`17` funcs) — symlink-safe scratch directory cleanup after worker termination (plus `cli/swarm/live/remote.go` and `remote_fs.go` for remote live swarm boards).

| VA | Size | Symbol | Source |
| :--- | ---: | :--- | :--- |
| `0x10264b290` | `6656 B` | `nativeswarm.cleanupKilledWorkersScratch` | `cortex/core/native_swarm/kill_cleanup.go:L63` |
| `0x10264cc90` | `336 B` | `nativeswarm.safeConversationArtifactDir` | `cortex/core/native_swarm/kill_cleanup.go:L218` |
| `0x10264cde0` | `912 B` | `nativeswarm.liveForkSourceDirKeys` | `cortex/core/native_swarm/kill_cleanup.go:L230` |
| `0x10264d170` | `224 B` | `nativeswarm.narratorRank` | `cortex/core/native_swarm/kill_cleanup.go:L269` |
| `0x10264d250` | `736 B` | `nativeswarm.pickNarrator` | `cortex/core/native_swarm/kill_cleanup.go:L288` |
| `0x10264d530` | `688 B` | `nativeswarm.boardScreenshotPaths` | `cortex/core/native_swarm/kill_cleanup.go:L318` |
| `0x10264d7e0` | `1568 B` | `nativeswarm.viewReferencedPaths` | `cortex/core/native_swarm/kill_cleanup.go:L338` |
| `0x10264de00` | `112 B` | `nativeswarm.pathKey` | `cortex/core/native_swarm/kill_cleanup.go:L392` |

`cleanupKilledWorkersScratch` resolves `artifacts.GetArtifactBaseDirectoryPath`, enforces `resolvePathStrict` + `isLocalSymlink` (`"native swarm: refusing to clean scratch under sy..."`), and avoids deleting the coordinator or live fork source dirs.

---

## 3. Subsystem 3: `cli/acp/` (new `usage_command.go`, `questions.go`, `legacyimport/`)

| VA | Size | Symbol | Source |
| :--- | ---: | :--- | :--- |
| `0x1047c2620` | `352 B` | `server.isUsageCommand` | `cli/acp/server/usage_command.go:L32` |
| `0x1047c2780` | `1168 B` | `(*Server).handleUsageCommand` | `cli/acp/server/usage_command.go:L50` |
| `0x1047c2c10` | `592 B` | `(*Server).fetchAccountQuota` | `cli/acp/server/usage_command.go:L101` |
| `0x1047c2e60` | `160 B` | `server.hasQuotaContent` | `cli/acp/server/usage_command.go:L129` |
| `0x1047c2f00` | `2864 B` | `server.formatUsageReport` | `cli/acp/server/usage_command.go:L141` |
| `0x1047c3a30` | `1248 B` | `server.formatTokenBreakdown` | `cli/acp/server/usage_command.go:L191` |
| `0x103690480` | `32 B` | `AskedQuestion.QuestionStep` | `cli/acp/session/questions.go:L31` |
| `0x103690510` | `496 B` | `(*State).ClaimToolPermission` | `cli/acp/session/questions.go:L59` |
| `0x103690830` | `432 B` | `(*State).SetPendingQuestion` | `cli/acp/session/questions.go:L83` |
| `0x103690c70` | `272 B` | `(*State).EnqueueAskedQuestion` | `cli/acp/session/questions.go:L138` |
| `0x1047951f0` | `208 B` | `legacyimport.isSafeSessionID` | `cli/acp/legacyimport/legacyimport.go:L104` |
| `0x1047955c0` | `384 B` | `legacyimport.LegacyConversationsDirs` | `cli/acp/legacyimport/legacyimport.go:L167` |
| `0x104795740` | `704 B` | `legacyimport.readSidecarMeta` | `cli/acp/legacyimport/legacyimport.go:L214` |

`formatUsageReport` queries `(*State).ContextOccupancy` and `(*State).SessionUsage`, printing `"- Context: %d / %d tokens (%.0f%%)"`, `"- Total tokens: %d"`, and token breakdowns sanitized via `types.StripControl`.

---

## 4. New CLI `1.6.4` Subcommand Packages (outside the 3 baseline subsystems)

- **`cli/entrypoints/usage.go`** (`7` funcs): `usageMode` (`0x104c59400`), `usageRun.run` (`0x104c59660`, `1936 B`), `usageRun.waitForAuth` (`0x104c59df0`), `classifyUsageAuth` (`0x104c5a000`), `startUsageProgress` (`0x104c5a260`).
- **`cli/conversations/`** (`44` funcs): `clean.go` (`PlanClean` `0x1048bdd80`, `ExecuteClean` `0x1048bf9c0`), `compact.go` (`PlanCompact` `0x1048c10a0`, `UndoCompact` `0x1048c1cc0`, `ListBackups` `0x1048c1990`, `DeleteBackups` `0x1048c2480`), `store.go` (`List` `0x1048c4490`, `enrichParentLinks` `0x1048c4e50`).
- **`cli/sharedserver/`** (`35` funcs): `EnsureOwnerOnlyDaemonDir` (`0x1035d9b00`), `AcquireServerLock` (`0x1035da5a0`), `EvaluateSkew` (`sharedserver.go`), `Publish`, `WaitReadyNewPID`.
- **`cli/agentview/`** (`agentview.go` + `digest/`, `domain/`, `search/`, `source/`, `tui/`): full conversation overview TUI (`agy agentview [--needs-you] [--remote-agent]`).
- **`models/defaults/gemini_models.go`** (model catalog in `1.6.4`): `Gemini36Flash` (`0x10193c7e0`), `Gemini37Flash` (`0x10193c8b0`), `Gemini38Flash` (`0x10193c980`), `Gemini4Argon` (`0x10193ca60`), `Gemini4Carbon` (`0x10193cb40`), `Gemini4Hydrogen` (`0x10193cc20`), `Gemini4Neon` (`0x10193ccf0`), `GeminiHelium` (`0x10193cdc0`).

> Note: `cli/reconstructed/src/third_party/jetski/language_server/code_assist_client/http_helpers.go` line 90 retains `"1.5.10" /* inferred */` because that file carries `v1.5.10` VA annotations. Live `go-sdk` defaults to `"1.6.4"` (`pkg/aicode/client.go`).
