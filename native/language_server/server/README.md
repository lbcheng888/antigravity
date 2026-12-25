# Standalone Go HTTP + ConnectRPC `language_server` (`2.43.1`)

Pure Go stdlib server serving `web-bundle-2.43.1/` (or `web-ui/dist/`) with `window.__APP_CONFIG__` injection, CSRF enforcement, RFC 6455 `/connect-websocket` multiplexing, ConnectRPC JSON unary & 5-byte envelope streaming, gRPC-Web JSON interoperability, model/quota metadata, optional OpenAI-compatible HTTP streaming (fail-closed) or honest deterministic local offline assistant, and atomic local JSON persistence (`state.json`).

## Files

- `go.mod` — zero-dependency Go module (`antigravity/native/language_server/server`)
- `main.go` — CLI flags, env config loading, startup banner, graceful shutdown
- `webhost.go` — static asset MIME serving, `<head>` injection of `window.__APP_CONFIG__`, 12-route SPA fallback, `/healthz`
- `ws.go` — pure Go stdlib RFC 6455 `/connect-websocket` multiplexer (eliminates Chromium's 6-connection HTTP/1.1 cap when all 6 live boot streams run concurrently)
- `connect.go` — `x-codeium-csrf-token` enforcement (`401 unauthenticated`), Connect unary (`application/json`), Connect envelope streaming (`application/connect+json`, `[flags:1][len:4 BE]` + `flags=0x02` end-stream trailer), gRPC-Web JSON (`application/grpc-web+json`, trailer `flags=0x80`), explicit `415` for binary `application/*proto`, explicit `404 unimplemented` for unknown RPCs
- `models.go` — `clientModelConfigs` aligned with live `agy models` catalog (Gemini 4 Neon/Carbon/Helium/Hydrogen + Orchestrator + Claude Opus 5.5/Sonnet 5.5 with `modelOrAlias`), legacy ID mapping (`gemini-2.5-pro` → `gemini-4-neon-high`, `gemini-2.5-flash` → `gemini-helium-low`, etc.), `clientModelSorts`, `ListAvailableModels`, and `RetrieveUserQuotaSummary` `groups` matching `gBa`/`eBa`/`Tnb`
- `llm.go` — optional live `agy-cli` NDJSON streaming provider (`AGY_APP_DATA_DIR`, `AGY_BIN`, `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`; strictly fail-closed, persists `agyConversationId` for multi-turn `--conversation` reuse), optional OpenAI-compatible HTTP SSE streaming client (`AGY_LLM_API_KEY`, `AGY_LLM_BASE_URL`, `AGY_LLM_MODEL`; strictly fail-closed), and honest deterministic local workspace assistant when neither is configured
- `store.go` — thread-safe atomic temp+chmod+fsync+rename+dirsync JSON store (`state.json` schema v2, backward-compatible with v1) persisting trajectories, settings, projects, skills, rules, workflows, MCP servers, and events with in-process pub/sub
- `rpc_handlers.go` — `exa.language_server_pb.LanguageServerService` handlers (unary + server-streaming)
- `server_test.go` — unit/integration tests covering static serving, config injection, SPA fallback, CSRF rejection, unimplemented/415 paths, models/quota schema, OpenAI-compatible SSE + fail-closed errors, full CRUD restart persistence, Connect streaming, gRPC-Web JSON framing, and `/connect-websocket` multiplexing

## Usage

```bash
cd /Users/mac/antigravity/native/language_server/server
go run . \
  --addr 127.0.0.1:8765 \
  --web-bundle ../../../web-bundle-2.43.1 \
  --data-dir ./data
```

Flags:
- `--addr` (default `127.0.0.1:8765`)
- `--web-bundle` (path to `web-bundle-2.43.1/` or `web-ui/dist/`)
- `--data-dir` (default `./data`)
- `--csrf-token` (random 32-hex if omitted)
- `--locale` (default `en`)
- `--release-channel` (default `stable`)
- `--dev-mode` (default `false`)
- `--allowed-domains` (comma-separated, optional)

Optional live LLM environment variables:
- `AGY_APP_DATA_DIR` — enables live `agy-cli` NDJSON streaming (`agy --app_data_dir <dir> --no-server --output-format stream-json --model <model> --print-timeout 90s [--conversation <agyConvID>] -p <prompt>`). Default is empty (offline mode unless explicitly set). Strictly fail-closed on non-zero exit, non-SUCCESS status, malformed JSON, or empty response; never falls back to the local offline banner.
- `AGY_BIN` — explicit path to the `agy` CLI binary (resolution order: `AGY_BIN` → `PATH` → `$HOME/.local/bin/agy`).
- `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` — forwarded to `agy-cli` (defaults to `1` when unset; preserves explicit caller value when set).
- `AGY_LLM_API_KEY` — when `AGY_APP_DATA_DIR` is empty, enables real OpenAI-compatible `/chat/completions` HTTP streaming (fail-closed on HTTP/transport/parse errors). When neither `AGY_APP_DATA_DIR` nor `AGY_LLM_API_KEY` is set, the server runs in honest deterministic local offline assistant mode reading real local workspace metadata only.
- `AGY_LLM_BASE_URL` — base URL for OpenAI-compatible mode (default `https://api.openai.com/v1`)
- `AGY_LLM_MODEL` — model override (defaults to request model, then `gemini-4-neon-high`)

## Implemented RPCs (`/exa.language_server_pb.LanguageServerService/*`)

- **Core / Boot**: `Heartbeat`, `GetStatus`, `GetUserStatus`, `GetUserSettings`, `SetUserSettings`, `GetWorkingDirectories`, `GetWorkspaceInfos`, `GetServerConfiguration`, `GetAuthStatus`, `HasAuthToken`, `GetLocalUserInfo`, `GetCustomizationStates`, `GetCascadeNuxes`, `GetUpdateStatus`, `GetPermissionSettings`, `RecordAnalyticsEvent`, `FetchAdminControls`, `GetMendelFlags`, `WarmUpEnvironment`, `GetRemoteControlInfo`, `ListRemotePlugins`, `ListMcpPrompts`, `GetAgentScripts`, `GetAllPlugins`, `GetSidecars`, `RecordError`, `FetchUserInfo`, `JetboxReadAppState`, `JetboxReadUserConfig`, `ListPluginPermissionGrants`
- **Models & Quota**: `GetCascadeModelConfigData`, `ListAvailableModels`, `GetAvailableModels`, `RetrieveUserQuotaSummary`, `GetUserQuotaSummary`
- **Cascades & Streaming**: `GetAllCascadeTrajectories`, `GetCascadeTrajectory`, `DeleteCascadeTrajectory`, `GetTrajectoryTurns`, `GetChapterTitles`, `StartCascade`, `SendUserCascadeMessage`, `GetModelResponse`, `StreamModelResponse` (stream)
- **Projects CRUD**: `ListProjects`, `ReadProject`, `ReadProjects`, `CreateProject`, `UpdateProject`, `SetProjectArchived`, `DeleteProject`
- **Skills CRUD**: `GetAllSkills`, `UploadSkill`, `DeleteSkill`
- **Rules CRUD**: `GetAllRules`, `SaveRule`, `DeleteRule`
- **Workflows CRUD**: `GetAllWorkflows`, `SaveWorkflow`, `DeleteWorkflow`
- **MCP CRUD**: `GetMcpServerStates`, `RefreshMcpServers`, `SaveMcpServer`, `ToggleMcpServer`, `DeleteMcpServer`
- **Live Server Streams**: `StreamAgentStateUpdates`, `StreamCascadeReactiveUpdates`, `SubscribeToMcpServerStates`, `SubscribeToSidecars`, `ProjectUpdatesStream`, `JetboxSubscribeToState`, `JetboxSubscribeToSummaries`, `SubscribeToNuxes`, `SubscribeToPlugins`
- **Compatibility Aliases**: `GetProject`, `ListMcpServers`, `GetCustomizations`, `GetUnleashData`, `GetModelConfigs`, `GetCommandModelConfigs`, `RecordClientEvent`

All other RPC paths return explicit HTTP `404` with Connect `{"code":"unimplemented","message":"..."}`.

## Verification

```bash
gofmt -l . && go build -o /tmp/agy_ls_r2 . && rm -f /tmp/agy_ls_r2 && go vet ./... && go test -v -race ./...
```
