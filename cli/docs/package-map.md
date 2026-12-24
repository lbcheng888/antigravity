# Go 模块树、RPC 服务与解包资源映射（`agy v1.6.4`）

数据全部来源于纯 Go 原生工具 [agy-analyzer](file:///Users/mac/antigravity/cli/tools/agy-analyzer) 对 `/Users/mac/.local/bin/agy`（`v1.6.4`，`315,470,000 B`）的 `__lrodata_gopcln`、`__DATA_CONST` 与压缩段解析，并保存在 [metadata/](file:///Users/mac/antigravity/cli/metadata)。

---

## 1. CLI 前端层核心包（`third_party/jetski/cli/*`，共 `94` 个包 / `857` 文件 / `14,421` 函数 / `8,394,048 B`）

| Go 包路径 | 文件数 | 函数数 | 机器码大小 | 职责说明 |
| :--- | ---: | ---: | ---: | :--- |
| `cli/model/model` | 172 | 3,570 | 2,732,752 B | TUI 主状态机、消息流、输入区、弹窗、补全与交互生命周期 |
| `cli/store/store` | 119 | 2,498 | 1,370,304 B | 会话、轨迹、项目、权限及本地缓存存储 |
| `cli/backend/backend` | 59 | 1,337 | 635,280 B | `ServerBackend`：直连进程内引擎或共享 server、配置/活动统计/统一认证 |
| `cli/render/render` | 55 | 626 | 554,592 B | Markdown / 代码高亮 / Diff / 表格 / 流式终端渲染 |
| `cli/agentview/tui/tui` | 21 | 347 | 246,816 B | **1.6.4 新增**：Agent View 终端界面 |
| `cli/acp/server/server` | 21 | 916 | 224,960 B | ACP stdio JSON-RPC 服务（含新增 `usage_command.go`） |
| `cli/plugins/plugins` | 28 | 286 | 222,544 B | 插件安装、卸载、启用/禁用、校验（含 `claude` / `gemini` 导入与 hooks 审查） |
| `cli/types/types` | 28 | 317 | 139,760 B | CLI 内部事件与视图数据结构 |
| `cli/agentview/source/source` | 7 | 177 | 137,104 B | **1.6.4 新增**：Agent View 会话数据源 |
| `cli/commands/commands` | 50 | 362 | 115,344 B | `/` 斜杠命令实现 |
| `cli/swarm/tui/tui` | 14 | 127 | 96,960 B | 原生多代理 Swarm 终端看板 |
| `cli/agentview/domain/domain` | 4 | 125 | 96,768 B | **1.6.4 新增**：Agent View 领域模型与过滤 |
| `cli/printmode/printmode` | 16 | 133 | 94,688 B | `-p` / `--print` 非交互与 `stream-json` NDJSON 流模式 |
| `cli/backend/auth/auth` | 16 | 237 | 93,936 B | `ChainedAuth`、`cli_login`/`cli_logout`、`token_storage_unified`、`unified_oauth` |
| `cli/editing/editing` | 8 | 203 | 75,600 B | 终端多行输入编辑（含 `vim`、`undo`、`textedit`） |
| `cli/mermaid/mermaid` | 7 | 88 | 72,272 B | 终端 Mermaid 图渲染 |
| `cli/acp/session/session` | 4 | 271 | 70,672 B | ACP 会话状态机（含新增 `questions.go`） |
| `cli/theme/custom/custom` | 4 | 53 | 67,696 B | **1.6.4 新增**：自定义配色主题导入 |
| `cli/entrypoints/entrypoints` | 13 | 108 | 63,088 B | `launchCLI`、子命令路由（含 `usage.go`、`exit_quiesce.go`） |
| `cli/acp/auth/auth` | 5 | 115 | 62,880 B | ACP 模式下配置解析、Gateway / Vertex / OAuth loopback |
| `cli/keybindings/keybindings` | 10 | 88 | 60,320 B | 自定义快捷键解析与绑定（含 `agent_view_remap.go`） |
| `cli/steps/steps` | 7 | 91 | 56,672 B | 步骤渲染模型（含 `memory.go`、`rewind_request.go`） |
| `cli/analytics/analytics` | 10 | 94 | 54,528 B | CLI 使用指标记录 |
| `cli/swarm/live/live` | 4 | 160 | 53,280 B | Live Swarm 看板（新增 `remote.go` / `remote_fs.go`） |
| `cli/variant/loader/loader` | 7 | 120 | 53,088 B | **1.6.4 新增**：变体加载器 |

完整清单见 [cli-files.txt](file:///Users/mac/antigravity/cli/metadata/cli-files.txt)（`942` 个文件）与 [jetski-functions.jsonl](file:///Users/mac/antigravity/cli/metadata/jetski-functions.jsonl)（`122,442` 个函数符号）。

---

## 2. 进程内引擎层核心包（`language_server/*` 与 `cortex/*`）

| Go 包路径 | 文件数 | 函数数 | 机器码大小 | 职责说明 |
| :--- | ---: | ---: | ---: | :--- |
| `language_server/language_server` | 176 | 4,138 | 2,013,376 B | 语言服务器核心服务实现与本地管理 |
| `cortex/ext/plugins/computer/computer` | 62 | 1,562 | 1,403,440 B | Computer-Use 桌面插件（较 `1.5.10` `266` 函数暴涨 `5.8×`） |
| `language_server/code_assist_client/codeassistclient` | 79 | 1,928 | 826,000 B | Cloud Code Assist 请求客户端 |
| `language_server/interceptor/mockdata/mockdata` | 33 | 930 | 681,952 B | 内置 Mock 数据拦截器（测试/开发） |
| `cortex/customizations/customizations` | 49 | 1,108 | 665,712 B | Skills、Hooks、Rules、Workflows、Plugins 加载器 |
| `language_server/backend/cloudproxy/cloudproxy` | 45 | 1,087 | 612,768 B | 远程代理与云端转发后端 |
| `cortex/policyguardian/vetting/vetting` | 38 | 752 | 497,584 B | 工具调用与命令安全审查 |
| `cortex/policyguardian/provenance/toolclassify/toolclassify` | 15 | 451 | 491,424 B | 工具溯源与分类 |
| `cortex/cortex` | 22 | 985 | 467,504 B | Cortex 执行编排与轨迹步进引擎 |
| `cortex/utils/utils` | 42 | 637 | 366,976 B | 上下文、媒体、文件工具集 |
| `language_server/auth_client/authclient` | 29 | 974 | 312,912 B | OAuth 获取器与凭证客户端 |
| `language_server/remotecontrol/remotecontrol` | 13 | 596 | 312,064 B | 信令 / WebRTC 远程会话通道 |
| `cortex/permissions/permissions` | 18 | 309 | 293,024 B | 对话级权限解析 |
| `cortex/policyguardian/policyguardian_core/policyguardiancore` | 23 | 307 | 288,112 B | **1.6.4 新增**：PolicyGuardian 核心状态机与审计 |
| `cortex/command/sandboxproxy/sandboxproxy` | 22 | 453 | 278,608 B | `--sandbox` 终端命令沙箱代理 |
| `language_server/remote_plugin/remoteplugin` | 7 | 282 | 267,616 B | 远端插件协调与同步 |
| `cortex/utils/mcp/mcp` | 17 | 562 | 265,696 B | MCP 客户端与传输层 |
| `cortex/ext/plugins/browser/browser` | 12 | 303 | 248,320 B | 浏览器控制插件 |
| `cortex/ext/plugins/computer/desktophelperbridge/desktophelperbridge` | 9 | 370 | 242,992 B | **1.6.4 新增**：桌面 Helper 桥接 |
| `cortex/shared/shared` | 27 | 360 | 231,472 B | 共享授权与插件工具 |

---

## 3. 从符号表恢复的 `20` 个 RPC 服务（`proto-services.json`）

完整方法名清单见 [proto-services.json](file:///Users/mac/antigravity/cli/metadata/proto-services.json)（另：`recovered-protos.json` 含 `40` 个 proto 级 `service` / `1,189` 个 RPC 方法）：

| 服务全称 | 状态 | 方法数 | 用途 |
| :--- | :--- | ---: | :--- |
| `exa.language_server_pb.LanguageServerService` | 基线（扩展） | 437 | 本地引擎核心 API（`+60` 方法 vs `1.5.10` 的 `377`） |
| `exa.api_server_pb.ApiServerService` | 基线 | 113 | 云端 API 服务 |
| `exa.seat_management_pb.SeatManagementService` | 基线 | 96 | 座席许可、团队域名、审批与配额管理 |
| `exa.opensearch_clients_pb.KnowledgeBaseService` | 基线 | 20 | 知识库索引与数据源集成 |
| `exa.index_pb.IndexManagementService` | 基线 | 19 | 仓库索引生命周期管理 |
| `exa.browser_viewer_pb.BrowserViewerService` | **1.6.4 新增** | 9 | 远程浏览器标签查看与控制流 |
| `exa.analytics_pb.AnalyticsService` | 基线 | 7 | 轨迹与补全指标上报 |
| `exa.computer_viewer_pb.ComputerViewerService` | 基线 | 5 | 桌面远程视图管理 |
| `jetski.product.v1.ConversationGroupService` | **1.6.4 新增** | 5 | 对话分组 CRUD 服务 |
| `product.v1.ConversationService` | **1.6.4 新增（重命名）** | 5 | 对话 CRUD（替换 `jetski.product.v1.ConversationService`） |
| `exa.actuator_pb.ActuatorService` | 基线 | 4 | 桌面/浏览器执行器指令流 |
| `exa.index_pb.IndexService` | 基线 | 4 | 语义检索与向量查询 |
| `exa.opensearch_clients_pb.CodeIndexService` | 基线 | 4 | 图检索与混合代码检索 |
| `exa.cascade_plugins_pb.CascadePluginsService` | 基线 | 3 | Cascade 插件市场查询与安装 |
| `exa.host_bridge_pb.HostBridgeService` | 基线 | 3 | `GetOAuthToken`、`ApplyUpdate`、`GetUpdateStatus` |
| `exa.plugin_context_pb.ContextProviderService` | 基线 | 3 | StdioRPC 插件上下文探测与解析 |
| `exa.computer_viewer_pb.ComputerOutcomeService` | **1.6.4 新增** | 1 | `GetSubagentTurnOutcome` |
| `exa.dev_pb.DevService` | 基线 | 1 | 开发调试服务 |
| `google3/third_party/jetski/api_server_pb.EvalApiServerService` | 基线 | 1 | 评测 API 服务 |
| `google3/third_party/jetski/chat_client_server_pb.ChatClientServerService` | 基线 | 1 | 聊天客户端流服务 |

> **1.6.4 已移除**：`exa.extension_server_pb.ExtensionServerService`（53 方法）、`exa.remoting.RemotingService`（7 方法）、`jetski.product.v1.ConversationService`（5 方法）。

---

## 4. 解包出的全部内嵌静态资源清单

详见 [embedded-manifest.json](file:///Users/mac/antigravity/cli/metadata/embedded-manifest.json)：

| 目标目录 | 来源类型 | 文件数 | 大小 | 说明 |
| :--- | :--- | ---: | ---: | :--- |
| [assets](file:///Users/mac/antigravity/cli/extracted/assets) | `embed.FS` | 54 (`+12`) | 894.4 KB | 内置 Skills 文档、`swarm` 插件与 `swarm_board` Sidecar |
| [prompts](file:///Users/mac/antigravity/cli/extracted/prompts) | `embed.FS` | 16 | 28.1 KB | 核心 Prompt `.tmpl` 模板 |
| [embed_composite_prompts_](file:///Users/mac/antigravity/cli/extracted/embed_composite_prompts_) | `embed.FS` (**新增**) | 3 | 2.2 KB | 语音复合工具模板 |
| [embed_mixed_tape_prompts_](file:///Users/mac/antigravity/cli/extracted/embed_mixed_tape_prompts_) | `embed.FS` (**新增**) | 9 | 10.0 KB | Mixed-tape 语音对话与交接模板 |
| [embed_scenes_](file:///Users/mac/antigravity/cli/extracted/embed_scenes_) | `embed.FS` (**新增**) | 6 | 9.2 KB | 冬季主题场景 PNG（`cabin`/`fireside`/`sleigh`/`snowman`/`terminal`/`tree.png`） |
| [embed_shared_](file:///Users/mac/antigravity/cli/extracted/embed_shared_) | `embed.FS` (**新增**) | 1 | 0 B | `shared/keep.txt` |
| [metaschemas](file:///Users/mac/antigravity/cli/extracted/metaschemas) | `embed.FS` | 35 | 43.7 KB | JSON Schema 元模式 |
| [chroma-styles](file:///Users/mac/antigravity/cli/extracted/chroma-styles) | `embed.FS` | 74 | 155.8 KB | 语法高亮配色主题 XML |
| [chroma-lexers](file:///Users/mac/antigravity/cli/extracted/chroma-lexers) | `embed.FS` | 279 | 1.88 MB | 语法高亮词法规则 XML |
| [web-bundle](file:///Users/mac/antigravity/cli/extracted/web-bundle) | ZIP | 570 (`+30`) | 49.90 MB | `Jetski Web` 前端包 |
| [tzdata](file:///Users/mac/antigravity/cli/extracted/tzdata) | ZIP | 598 | 337.6 KB | Go `time/tzdata` 嵌入式时区库 |
| [tsserver](file:///Users/mac/antigravity/cli/extracted/tsserver) | `.tar.gz` | 113 | 12.37 MB | `lib/_tsserver.js` 与 TypeScript `.d.ts` |
| [python](file:///Users/mac/antigravity/cli/extracted/python) | `.tar.gz` | 1,366 (+8 symlinks) | 55.48 MB | 嵌入式独立 Python 3.13 运行时 |
| [fonts](file:///Users/mac/antigravity/cli/extracted/fonts) | Gzip | 5 | 3.61 MB | 内嵌 TTF 字体文件 |
| [proto-descriptors](file:///Users/mac/antigravity/cli/extracted/proto-descriptors) | Gzip | 17 | 20.1 KB | `google/protobuf/*.pb`、`errorspb/*.pb`、`gogo.pb`、`descriptor.pb` |
