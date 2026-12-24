# Antigravity CLI (`agy`) 离线二进制架构分析

本文基于对 `/Users/mac/.local/bin/agy`（版本 **`1.6.4`**，`315,470,000` 字节，`Mach-O 64-bit executable arm64`）的无损结构解析与 `gopclntab` 符号表还原（由纯 Go 零依赖工具 [agy-analyzer](file:///Users/mac/antigravity/cli/tools/agy-analyzer) 产出），结合桌面端做对照说明。

---

## 1. 二进制总体解剖（`v1.6.4`）

| 属性 | 实测值 | 说明 |
| :--- | :--- | :--- |
| 文件路径 | `/Users/mac/.local/bin/agy` | 独立终端二进制（严格只读分析） |
| 版本 | `1.6.4` | `agy --version` 输出（较 `1.5.10` 增加 `90,660,752 B`） |
| SHA-256 | `13582618a5470511c1fdecfb77f725757076785defb807e6803a06413e43f926` | 快照记录于 [agy-info.json](file:///Users/mac/antigravity/cli/bin/agy-info.json) |
| Go 构建信息 | `sgo1.28-20261220-RC00 cl/1049412699 +0066243b49 X:fieldtrack,boringcrypto,nogolistexportnewformat,noruntimecgopurego` | Google 内部 Go 1.28 工具链，启用 BoringCrypto 与 FIPS 信息 |
| Mach-O 段布局 | `__PAGEZERO` + `__TEXT` (`226,525,184 B` / `216.03 MB`) + `__DATA_CONST` (`37,109,760 B` / `35.39 MB`) + `__DATA` (`49,709,056 B` / `47.41 MB`) + `__LINKEDIT` (`2,126,000 B` / `2.03 MB`) | 四段文件总长精确等于 `315,470,000 B`，无 `app.asar` 或 `NODE_SEA` |
| macOS 动态库 | `libresolv.9.dylib`、`CoreFoundation`、`Security`、`AVFoundation`、`AudioToolbox`、`CoreAudio`、`ApplicationServices`、`CoreGraphics`、`CoreServices`、`Foundation`、`IOKit`、`libc++.1.dylib` | 钥匙串鉴权、语音采集、桌面权限与系统接口 |

---

## 2. 六层合体架构：`agy` 如何把后端引擎编进单一可执行文件

桌面版 `Antigravity.app` 采用 **Electron 主进程/渲染进程（TS/JS） + 外部独立子进程 `language_server`（Go）** 的进程隔离架构；而 CLI (`agy`) 则是**纯 Go 单体编译产物**，直接把 `language_server` 与 `cortex` 核心引擎静态链接在同一进程中。

按 [jetski-packages.json](file:///Users/mac/antigravity/cli/metadata/jetski-packages.json)（`555` 个 jetski 包、`8,215` 个 Go 文件、`122,442` 个 jetski 函数 / `265,637` 全量二进制函数）分层统计：

| 架构层级 | Go 包数量 | 文件数量 | 函数数量 | 机器码体积（`__text`） | 核心职责 |
| :--- | ---: | ---: | ---: | ---: | :--- |
| `cortex-engine` | 210 | 1,080 | 20,466 | `11,070,288 B` (`10.56 MB`) | Agent 执行循环、Tools、Customizations、PolicyGuardian、Memory、Computer/Browser 插件、SandboxProxy、Native Swarm |
| `cli-frontend` | 94 | 857 | 14,421 | `8,394,048 B` (`8.01 MB`) | TUI（`cli/model`、`cli/render`）、**新增 `cli/agentview`**、`cli/conversations`、`cli/sharedserver`、Swarm TUI、ACP stdio、认证链与入口 |
| `language-server` | 96 | 678 | 15,425 | `7,581,712 B` (`7.23 MB`) | `codeassistclient`、`cloudproxy`、`remotecontrol`（Mesh/WebRTC）、`browserviewerpb`、会话检索、语音、鉴权客户端 |
| `other` | 100 | 268 | 36,385 | `7,363,600 B` (`7.02 MB`) | `connectrpc` 泛型展开、公共基础库、Prompt 模板、`models/defaults`、`model_api/{codecs,common,transports}` 等 |
| `protobuf-rpc` | 48 | 48 | 34,763 | `5,043,904 B` (`4.81 MB`) | `LanguageServerService` 等 `20` 个服务（`437` 方法于 `LanguageServerService`）的 Protobuf/gRPC/Connect 定义 |
| `telemetry-devtools` | 7 | 37 | 982 | `156,096 B` (`152.4 KB`) | `devtools/jetski/telemetry`（含 `usertags`、`latency_profile`、`sandbox_proxy_summary` 等新扩展） |

---

## 3. `1.6.4` 新增核心子系统与模型目录

1. **Agent View (`cli/agentview/*`)**：新增 `digest`、`domain`、`search`、`source`、`tui` 完整多会话总览 TUI，对应 `agy agentview [search] [--needs-you] [--remote-agent]`。
2. **共享本地 CLI Server (`cli/sharedserver/*`)**：新增 `agy server [start|status|stop|restart|run]`，支持跨终端共享会话与 Agent View 状态；含目录属主校验（`EnsureOwnerOnlyDaemonDir`）、文件锁（`AcquireServerLock`）与版本偏斜检测（`EvaluateSkew`）。
3. **会话磁盘管理 (`cli/conversations/*`)**：新增 `agy conversations [list|clean|compact]`，支持安全树清理、SQLite 压缩与撤销备份（`ListBackups`、`UndoCompact`）。
4. **用量查询 (`cli/entrypoints/usage.go`)**：新增 `agy usage [--json] [--output-format text|json|stream-json]` 及 ACP `/usage` 命令（`cli/acp/server/usage_command.go`）。
5. **统一认证与分槽存储 (`cli/backend/auth/{cli_login,cli_logout,token_storage_unified,unified_oauth}.go`)**：新增 `RunCLILogin`/`RunCLILogout`、`newSlottedTokenStorage`、`CLIUnifiedTokenFilePath`（`-oauth-token-unified`）。
6. **Memory 与 PolicyGuardian 重构**：新增 `cortex/memory/{filestore,generate,retrieve/sqlite,scope,store}`、`cortex/policyguardian/{policyguardian_core,adapters,guardian,guardiancache,trajectoryscan}`。
7. **模型默认目录 (`models/defaults/gemini_models.go`)**：反编译实测包含 `Gemini36Flash`、`Gemini37Flash`、`Gemini38Flash`、`Gemini4Argon`、`Gemini4Carbon`、`Gemini4Hydrogen`、`Gemini4Neon`、`GeminiHelium`。

---

## 4. 四种主要运行形态（扩展共享守护态）

1. **交互式 TUI / Agent View 模式（`agy` / `agy agentview`）**：默认接入共享 CLI server（`--no-server` 切回内嵌 LS，`--server` 强制附着），支持 `--hub` / `--hub-port` 本地 Web UI。
2. **脚本 / 无头打印模式（`agy -p` / `--print`）**：由 `cli/printmode` 驱动，支持 `text|json|stream-json` 与 `--json-schema`、`--print-timeout`。
3. **Agent Client Protocol（`agy acp`）**：`--stdio` JSON-RPC 服务端，新增 `acp/legacyimport`、`acp/session/questions.go`（待审批/提问队列）与 `acp/server/usage_command.go`。
4. **远程控制与音频桥接（`agy remote-control` / `agy mic-serve`）**：通过 `language_server/remotecontrol/meshclient` 与 `remotecontrol/baic_signaling.go` 实现（注意 `1.6.4` 已移除旧版 `exa.remoting.RemotingService` 与 `exa.extension_server_pb.ExtensionServerService`）。

---

## 5. 内嵌静态资源（含 `1.6.4` 新增 4 张 `embed.FS` 表）

已无损解包至 [extracted/](file:///Users/mac/antigravity/cli/extracted)：
- **`web-bundle`（`570` 文件，`49.90 MB` / `52,319,069 B` 解压）**：较 `1.5.10` 增加 `30` 个文件；
- **`assets`（`54` 文件，`894.4 KB`）**：较 `1.5.10` 增加 `12` 个文件（含内置 Skills 与 `swarm_board` Sidecar）；
- **新增 4 个 `embed.FS`**：
  - `embed_composite_prompts_`（`3` 文件，`2.2 KB`）：语音复合工具模板（`call_thinker_agent.tmpl`、`cancel_thinker_agent.tmpl`、`hang_up.tmpl`）；
  - `embed_mixed_tape_prompts_`（`9` 文件，`10.0 KB`）：Mixed-tape 实时语音系统提示与双向交接模板；
  - `embed_scenes_`（`6` 个 PNG，`9.2 KB`）：`cabin`/`fireside`/`sleigh`/`snowman`/`terminal`/`tree.png`（配合 `cli/theme/winter/` 冬季主题）；
  - `embed_shared_`（`1` 文件，`0 B`）：`shared/keep.txt` 占位符。
- **其余静态资产保持稳定**：`prompts`（`16`）、`metaschemas`（`35`）、`chroma-lexers`（`279`）、`chroma-styles`（`74`）、`tzdata`（`598`）、`tsserver`（`113`）、`python`（`1,366` + `8` symlinks）、`fonts`（`5`）、`proto-descriptors`（`17`）。
