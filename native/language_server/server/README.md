# Standalone Go HTTP + ConnectRPC `language_server` (`2.43.1`)

Pure Go stdlib server serving `web-bundle-2.43.1/` (or `web-ui/dist/`) with `window.__APP_CONFIG__` injection, CSRF enforcement, ConnectRPC JSON unary & 5-byte envelope streaming, gRPC-Web JSON interoperability, and atomic local JSON persistence.

## Files

- `go.mod` — zero-dependency Go module (`antigravity/native/language_server/server`)
- `main.go` — CLI flags, startup banner, graceful shutdown
- `webhost.go` — static asset MIME serving, `<head>` injection of `window.__APP_CONFIG__` (all 10 keys observed in `web-bundle-2.43.1/main.js`), 12-route SPA fallback, `/healthz`
- `ws.go` — pure Go stdlib RFC 6455 `/connect-websocket` multiplexer (eliminates Chromium's 6-connection HTTP/1.1 cap when all 6 live boot streams run concurrently)
- `connect.go` — `x-codeium-csrf-token` enforcement (`401 unauthenticated`), Connect unary (`application/json`), Connect envelope streaming (`application/connect+json`, `[flags:1][len:4 BE]` + `flags=0x02` end-stream trailer), gRPC-Web JSON (`application/grpc-web+json`, trailer `flags=0x80`), explicit `415` for binary `application/*proto`, explicit `404 unimplemented` for unknown RPCs, per-RPC request logging
- `store.go` — thread-safe atomic temp+sync+rename JSON store (`state.json`), seeded with 1 multi-turn sample trajectory (3 turns / 6 steps, 2 chapters) on first run, in-process pub/sub for live streams
- `rpc_handlers.go` — `exa.language_server_pb.LanguageServerService` handlers
- `server_test.go` — unit/integration tests covering static serving, config injection, SPA fallback, CSRF rejection, unimplemented/415 paths, persistence roundtrip, Connect streaming, and gRPC-Web JSON framing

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

> **Transport note for `web-bundle-2.43.1/`**: `main.js` defaults to `/connect-websocket` multiplexing (preferred — open `http://127.0.0.1:8765/` directly with zero 6-connection HTTP/1.1 stall). Passing `?useWebSocket=false` switches `main.js` to gRPC-Web JSON (`application/grpc-web+json`), which is also supported.

## Implemented RPCs (`/exa.language_server_pb.LanguageServerService/*`)

### Core `2.43.1` Proto RPCs
- `Heartbeat`
- `GetStatus`
- `GetUserStatus`
- `GetUserSettings`
- `SetUserSettings`
- `GetAllCascadeTrajectories`
- `GetCascadeTrajectory`
- `GetTrajectoryTurns`
- `GetChapterTitles`
- `StartCascade`
- `SendUserCascadeMessage`
- `GetWorkingDirectories`
- `GetWorkspaceInfos`
- `GetServerConfiguration`
- `GetAuthStatus`
- `HasAuthToken`
- `GetLocalUserInfo`
- `GetMcpServerStates`
- `GetCustomizationStates`
- `GetCascadeModelConfigData`
- `ListAvailableModels`
- `GetAvailableModels`
- `ListProjects`
- `GetCascadeNuxes`
- `GetUpdateStatus`
- `GetPermissionSettings`
- `RecordAnalyticsEvent`
- `FetchAdminControls`
- `GetMendelFlags`
- `WarmUpEnvironment`
- `GetAllSkills`
- `GetRemoteControlInfo`
- `ListRemotePlugins`
- `GetAllWorkflows`
- `ListMcpPrompts`
- `GetAllRules`
- `GetAgentScripts`
- `GetAllPlugins`
- `RecordError`
- `RetrieveUserQuotaSummary`
- `FetchUserInfo`
- `JetboxReadAppState`
- `JetboxReadUserConfig`
- `ListPluginPermissionGrants`
- `StreamAgentStateUpdates` (server-streaming)
- `StreamCascadeReactiveUpdates` (server-streaming)
- `SubscribeToMcpServerStates` (server-streaming)
- `SubscribeToSidecars` (server-streaming)
- `ProjectUpdatesStream` (server-streaming)
- `JetboxSubscribeToState` (server-streaming)
- `JetboxSubscribeToSummaries` (server-streaming, live trajectory summary updates)
- `SubscribeToNuxes` (server-streaming)
- `SubscribeToPlugins` (server-streaming)

### Compatibility RPCs
Not present in `language_server 2.43.1`'s `LanguageServerService` proto (where `GetMcpServerStates`, `GetCustomizationStates`, `GetCascadeModelConfigData`, and `RecordAnalyticsEvent` are the active names), included for compatibility with standalone clients:
- `ListMcpServers`
- `GetCustomizations`
- `GetUnleashData`
- `GetModelConfigs`
- `GetCommandModelConfigs`
- `RecordClientEvent`

All other RPC paths return explicit HTTP `404` with Connect `{"code":"unimplemented","message":"..."}`.

## Verification

```bash
go build ./... && go vet ./... && go test -v ./...
```
