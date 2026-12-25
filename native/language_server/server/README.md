# Standalone Go HTTP + ConnectRPC `language_server` (`2.43.1`)

Pure Go stdlib server serving `web-bundle-2.43.1/` (or `web-ui/dist/`) with `window.__APP_CONFIG__` injection, CSRF enforcement, RFC 6455 `/connect-websocket` multiplexing, ConnectRPC JSON unary & 5-byte envelope streaming, gRPC-Web JSON interoperability, model/quota metadata, persistent official `agy acp --stdio` client (default when `AGY_APP_DATA_DIR` is set), optional `agy-cli` print mode (`AGY_LLM_MODE=cli-print`), optional OpenAI-compatible HTTP streaming (fail-closed), or honest deterministic local offline assistant, and atomic local JSON persistence (`state.json`).

## Files

- `go.mod` — zero-dependency Go module (`antigravity/native/language_server/server`)
- `main.go` — CLI flags, env config loading, `ACPManager` lifecycle, startup banner, graceful shutdown (terminates & reaps all child `agy` processes on SIGINT/SIGTERM)
- `webhost.go` — static asset MIME serving, `<head>` injection of `window.__APP_CONFIG__`, 12-route SPA fallback, `/healthz`
- `ws.go` — pure Go stdlib RFC 6455 `/connect-websocket` multiplexer (eliminates Chromium's 6-connection HTTP/1.1 cap when all 6 live boot streams run concurrently)
- `connect.go` — `x-codeium-csrf-token` enforcement (`401 unauthenticated`), Connect unary (`application/json`), Connect envelope streaming (`application/connect+json`, `[flags:1][len:4 BE]` + `flags=0x02` end-stream trailer), gRPC-Web JSON (`application/grpc-web+json`, trailer `flags=0x80`), explicit `415` for binary `application/*proto`, explicit `404 unimplemented` for unknown RPCs
- `models.go` — `clientModelConfigs` aligned with live `agy models` catalog (Gemini 4 Neon/Carbon/Helium/Hydrogen + Orchestrator + Claude Opus 5.5/Sonnet 5.5 with `modelOrAlias`), legacy ID mapping (`gemini-2.5-pro` → `gemini-4-neon-high`, `gemini-2.5-flash` → `gemini-helium-low`, etc.), `clientModelSorts`, `ListAvailableModels`, and `RetrieveUserQuotaSummary` `groups` matching `gBa`/`eBa`/`Tnb`
- `acp_client.go` — thread-safe persistent per-cascade `agy acp --stdio` JSON-RPC 2.0 client (`initialize`, `session/new`, `session/set_model`, `session/set_mode`, `session/prompt`, `session/cancel`, live `agent_thought_chunk`/`agent_message_chunk`/`tool_call`/`tool_call_update` streaming, fail-closed `session/request_permission` waiter, clean SIGTERM→SIGKILL reaping)
- `llm.go` — provider selection & env config (`agy-acp`, opt-in `agy-cli` print mode, `openai-compatible` HTTP SSE streaming, deterministic local workspace assistant)
- `store.go` — thread-safe atomic temp+chmod+fsync+rename+dirsync JSON store (`state.json` schema v2, backward-compatible with v1) persisting trajectories (including `agyConversationId` and `toolCalls`), settings, projects, skills, rules, workflows, MCP servers, and events with in-memory pending permission interactions and pub/sub
- `rpc_handlers.go` — `exa.language_server_pb.LanguageServerService` handlers (unary + server-streaming) including `CancelCascadeInvocation`, `GetPendingInteractions`, and `HandleCascadeUserInteraction`
- `server_test.go` — unit/integration tests covering static serving, config injection, SPA fallback, CSRF rejection, unimplemented/415 paths, models/quota schema, OpenAI-compatible SSE + fail-closed errors, `agy-cli` print mode, persistent `agy-acp` reuse/streaming/permissions/cancel/clean reap, full CRUD restart persistence, Connect streaming, gRPC-Web JSON framing, and `/connect-websocket` multiplexing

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
- `AGY_APP_DATA_DIR` — default is empty (offline mode unless explicitly set). When non-empty and `AGY_LLM_MODE != "cli-print"`, enables the persistent official `agy acp --stdio` client (`provider = "agy-acp"`), reusing a single child process and `sessionId` per `cascadeId` and persisting `sessionId` as `agyConversationId` in `state.json`.
- `AGY_LLM_MODE` — optional override; set to `cli-print` (with `AGY_APP_DATA_DIR`) to opt in to legacy one-shot `agy --no-server --output-format stream-json -p ...` mode (`provider = "agy-cli"`).
- `AGY_ACP_SANDBOX` — `--sandbox` is enabled by default in `agy-acp` mode; set `AGY_ACP_SANDBOX=0` to disable.
- `AGY_ACP_LEAN` — set to `1` to pass `--include-default-customizations=false` to `agy acp`.
- `AGY_ACP_PERMISSION_POLICY` — default is empty (fail-closed interactive approval via `GetPendingInteractions` / `HandleCascadeUserInteraction`, timing out to reject/cancel). Set `deny` to reject immediately, or `allow` to explicitly auto-approve.
- `AGY_ACP_PERMISSION_TIMEOUT_MS` — interactive permission wait timeout in milliseconds (default `15000`).
- `AGY_BIN` — explicit path to the `agy` CLI binary (resolution order: `AGY_BIN` → `PATH` → `$HOME/.local/bin/agy`).
- `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` — forwarded to `agy` (defaults to `1` when unset; preserves explicit caller value when set).
- `AGY_LLM_API_KEY` — when `AGY_APP_DATA_DIR` is empty, enables real OpenAI-compatible `/chat/completions` HTTP streaming (fail-closed on HTTP/transport/parse errors). When neither `AGY_APP_DATA_DIR` nor `AGY_LLM_API_KEY` is set, the server runs in honest deterministic local offline assistant mode reading real local workspace metadata only.
- `AGY_LLM_BASE_URL` — base URL for OpenAI-compatible mode (default `https://api.openai.com/v1`)
- `AGY_LLM_MODEL` — model override (defaults to request model, then `gemini-4-neon-high`)

## Implemented RPCs (`/exa.language_server_pb.LanguageServerService/*`)

- **Core / Boot**: `Heartbeat`, `GetStatus`, `GetUserStatus`, `GetUserSettings`, `SetUserSettings`, `GetWorkingDirectories`, `GetWorkspaceInfos`, `GetServerConfiguration`, `GetAuthStatus`, `HasAuthToken`, `GetLocalUserInfo`, `GetCustomizationStates`, `GetCascadeNuxes`, `GetUpdateStatus`, `GetPermissionSettings`, `RecordAnalyticsEvent`, `FetchAdminControls`, `GetMendelFlags`, `WarmUpEnvironment`, `GetRemoteControlInfo`, `ListRemotePlugins`, `ListMcpPrompts`, `GetAgentScripts`, `GetAllPlugins`, `GetSidecars`, `RecordError`, `FetchUserInfo`, `JetboxReadAppState`, `JetboxReadUserConfig`, `ListPluginPermissionGrants`
- **Models & Quota**: `GetCascadeModelConfigData`, `ListAvailableModels`, `GetAvailableModels`, `RetrieveUserQuotaSummary`, `GetUserQuotaSummary`
- **Cascades & Streaming**: `GetAllCascadeTrajectories`, `GetCascadeTrajectory`, `DeleteCascadeTrajectory`, `CancelCascadeInvocation`, `GetPendingInteractions`, `HandleCascadeUserInteraction`, `GetTrajectoryTurns`, `GetChapterTitles`, `StartCascade`, `SendUserCascadeMessage`, `GetModelResponse`, `StreamModelResponse` (stream)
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
gofmt -w . && gofmt -l . && go vet ./... && go test -v -race ./...
```
