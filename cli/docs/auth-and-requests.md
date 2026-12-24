# Antigravity CLI (`agy`) 与桌面端授权及请求链路对比分析

本文基于 **`agy v1.6.4`**（`315,470,000 B`，SHA-256 `13582618a5470511c1fdecfb77f725757076785defb807e6803a06413e43f926`）的符号表（[jetski-functions.jsonl](file:///Users/mac/antigravity/cli/metadata/jetski-functions.jsonl)）、CLI 参数快照（[cli-commands.json](file:///Users/mac/antigravity/cli/metadata/cli-commands.json)）、纯 Go `agy-analyzer decompile` 输出及 `v1.5.10` 基线还原源码，梳理 **CLI（`agy`）** 与 **桌面端（`Antigravity.app`）** 在授权认证和请求链路上的同源性与差异。

---

## 1. 总结结论

- **云端账号体系与上游业务请求高度同源**：两者内置同一套 Go 引擎（`language_server/auth_client`、`language_server/code_assist_client` 与 `cortex`），共用 Google OAuth 2.0 端点、Scope 与 Cloud Code / Gemini API 请求层。
- **本地拓扑演进为“共享 CLI Server 可选守护态”**：`1.6.4` 默认通过 `cli/sharedserver` 启动或附着本地共享 CLI server（保留 `--no-server` 内嵌模式），不再使用桌面端 Electron + 独立 `language_server` 子进程的 HTTPS/CSRF 跨进程壳层。
- **认证链新增统一分槽存储与独立登录/登出入口**：`cli/backend/auth` 从 `11` 个文件 / `91` 个函数扩展至 `16` 个文件 / `237` 个函数，新增 `cli_login.go`、`cli_logout.go`、`token_storage_unified.go`、`unified_oauth.go`、`unified_enterprise.go`、`token_storage_external.go`。

```mermaid
flowchart LR
  subgraph Desktop["桌面版 Antigravity.app"]
    Hub["Electron Hub 渲染进程"] -->|"HTTPS + x-codeium-csrf-token"| ExtLS["独立子进程 language_server"]
    ExtLS -->|"HostBridge HTTP + Bearer Token"| Main["Electron 主进程"]
  end

  subgraph CLI["CLI 版 agy 1.6.4"]
    TUI["CLI TUI / agentview / PrintMode / acp"] -->|"sharedserver (默认) 或 --no-server 进程内直连"| InLS["内嵌 language_server + cortex"]
    Auth["cli/backend/auth (ChainedAuth + unified_oauth)"] --> InLS
  end

  ExtLS -->|"CodeAssistClient / OAuth 2.0"| Cloud["Cloud Code PA / Gemini API"]
  InLS -->|"CodeAssistClient / OAuth 2.0"| Cloud
```

---

## 2. 同源部分：云端 OAuth 与上游请求客户端

- **OAuth 2.0 客户端与端点**（`v1.5.10` 基线已核验）：
  - Google 个人账号：`https://accounts.google.com/o/oauth2/auth`（`1071006060591-<redacted-consumer-client-id>`，含 `aicode` Scope）；
  - Google Cloud 企业账号：`https://accounts.google.com/o/oauth2/auth`（`884354919052-<redacted-gcp-client-id>`，不含 `aicode`）；
  - WIF：`https://auth.cloud.google/authorize` + `https://sts.googleapis.com/v1/oauthtoken`（`wif_browser.go`）。
- **底层获取器（`language_server/auth_client`）**：`1.6.4` 扩展至 `29` 个文件 / `974` 个函数，继续提供双栈回环浏览器回调（`BrowserTokenAcquirer`）、终端交互（`TerminalTokenAcquirer`）与远程 OOB（`OutOfBandTokenAcquirer`）。
- **上游请求层（`language_server/code_assist_client`）**：`1.6.4` 扩展至 `79` 个文件 / `1,928` 个函数（新增 `slotted_token_storage.go`、`unified_token.go`、`token_identity.go`、`aicode_fallback.go`、`remote_agent_transport.go`、`tos_violation.go` 等），默认端点仍为 `https://daily-cloudcode-pa.googleapis.com`（见 `agy acp --help` `--cloud_code_endpoint` 默认值）。

---

## 3. `1.6.4` 核心认证增量与安全边界

### 3.1 `cli/backend/auth` 新增文件与 VA

| 文件 | 函数数 | 代表函数与 `1.6.4` VA | 职责 |
| :--- | ---: | :--- | :--- |
| `cli_login.go` | 29 | `RunCLILogin` (`0x102cf2500`), `CheckCLILoginStatus` (`0x102cf2760`), `listenLoopbackDualStack` (`0x102cf3720`), `runLoopbackLogin` (`0x102cf3c60`), `runPasteCodeLogin` (`0x102cf4500`) | 统一 CLI 登录流程、双栈回环、粘贴码 OOB 登录与刷新错误分类 |
| `cli_logout.go` | 1 | `RunCLILogout` (`0x102cf5e50`) | 调用 `ExtractOIDCClaims` + `RemoveTokenStrictly` 严格清除凭据 |
| `token_storage_unified.go` | 24 | `newSlottedTokenStorage` (`0x102cf8b70`), `CLIUnifiedTokenFilePath` (`0x102cf8e20`), `CLIUnifiedSessionFlagPath` (`0x102cf8ed0`), `ActiveSlottedFileTokenPath` (`0x102cf8f80`) | 生成 `-oauth-token-unified` 分槽令牌存储与守护槽位清理包装器 |
| `unified_oauth.go` | 20 | `(*unifiedOAuth).StartInteractive` (`0x102cfa040`), `SubmitAuthorizationCode` (`0x102cfa530`), `parseAuthorizationInput` (`0x102cfa6f0`) | 统一 OAuth 交互、单次提交防重与授权码/URL 解析 |
| `token_storage_external.go` | 1 | `ActiveCLITokenFilePath` (`0x102cf89c0`) | 外部构建版令牌文件路径解析 |
| `unified_enterprise.go` | 0 | — | 外部构建未发射符号 |

### 3.2 新增 CLI 顶层命令与 ACP 鉴权桥接

- `agy login` / `agy logout`（`cmd/cli/login.go`、`cmd/cli/logout.go`）直接封装 `RunCLILogin` 与 `RunCLILogout`；
- `agy usage`（`cli/entrypoints/usage.go`）先经 `usageRun.waitForAuth` 与 `classifyUsageAuth` 校验登录态，再查询配额汇总；
- `cli/acp/auth`（`5` 文件 / `115` 函数）继续负责 ACP `--stdio` 会话的 `settings.json` / MDM / Vertex / Gateway 鉴权桥接。

### 3.3 远程会话变更（`1.5.10 → 1.6.4`）

- 移除了旧版 `exa.remoting.RemotingService` 与 `exa.extension_server_pb.ExtensionServerService`；
- 远程控制迁移至 `language_server/remotecontrol/meshclient`、`baic_signaling.go`、`v2_http_transport.go`、`host_pairing.go` 与 `language_server/backend/remotecontrol/*`。

---

## 4. 一览对照表

| 环节 | 桌面版（`Antigravity.app`） | CLI 版（`agy 1.6.4`） |
| :--- | :--- | :--- |
| **前端 ↔ 引擎通信** | Electron ↔ 外部 `language_server`（HTTPS + `x-codeium-csrf-token`） | 默认附着/拉起 `cli/sharedserver`；`--no-server` 时进程内直连；ACP 对外 `stdio JSON-RPC` |
| **反向宿主控制** | `HostBridgeServer`（`127.0.0.1` + `Host` + Bearer Token） | 进程内处理（保留 `HostBridgeService` 协议类型） |
| **交互 OAuth 登录** | `auth_client` + Deep Link / LS stdout | `auth_client` + `cli_login.go` / `unified_oauth.go` 双栈回环 & 粘贴码 OOB |
| **令牌存储** | 系统钥匙串 / 文件回退 | `CompositeTokenStorage` + 新增 `token_storage_unified` 分槽文件（`-oauth-token-unified`） |
| **无头 / 密钥认证** | 依赖已登录会话或外部 LS 配置 | `ChainedAuth`：`GEMINI_API_KEY`、`ADC`、`Gateway`、`Keyring`/分槽文件令牌 |
| **上游 AI 请求** | `CodeAssistClient` → `daily-cloudcode-pa` / `generativelanguage` | 同一套 `CodeAssistClient`（`79` 文件 / `1,928` 函数） |
| **默认状态目录** | `~/.gemini/<appDataDir>`（如 `antigravity`） | `~/.gemini/antigravity-cli`（可通过 `--app-data-dir` 覆盖） |
