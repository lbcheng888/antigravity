# Antigravity CLI (`agy`) 离线解包、深度逆向与源码还原工程

本目录是将本机 `/Users/mac/.local/bin/agy`（v`1.6.4`，`315,470,000` 字节）中的全部**可解包内嵌资源**、**Go 符号/反射类型/Protobuf 描述符**以及**核心模块 1:1 等价 Go 源码**无损提取并深度还原成的离线分析工程。原二进制未被修改（严格只读、离线分析）。

> [!NOTE]
> 与仓库根目录中从 [Antigravity.app](file:///Applications/Antigravity.app) 解包还原的 Electron/TypeScript 桌面端工程不同，`/Users/mac/.local/bin/agy` 是一个由 Google 内部 Go 1.28（`sgo1.28-20261220-RC00 cl/1049412699`）编译的 `Mach-O 64-bit executable arm64` 原生可执行文件（不含 `app.asar` / `NODE_SEA`），核心逻辑已被编译为 `__TEXT` 机器码。本工程已完成 **L1~L2 纯 Go `agy-analyzer` 静态解包与 `gopclntab` 符号提取（零 Python）**、**L3 全量 `423` `.proto` 与 `135,115` Go 类型表导出**、**L4-A `104,805` 节点调用图与 ARM64 反编译工作台**、**L4-B `82` 个 `v1.5.10` 基线 `.go` 源码语义还原（附 `v1.6.4` VA 增量账本）**，以及 **L5~L7 纯标准库可运行 Go SDK 与 CLI (`v1.6.4`)**。

---

## 目录结构

| 路径 | 说明 |
| :--- | :--- |
| [bin/agy-info.json](file:///Users/mac/antigravity/cli/bin/agy-info.json) | 源二进制 SHA-256（`13582618a5470511c1fdecfb77f725757076785defb807e6803a06413e43f926`）、Mach-O 格式、Go 构建版本与动态链接库快照（`v1.6.4`） |
| [docs/architecture.md](file:///Users/mac/antigravity/cli/docs/architecture.md) | `agy 1.6.4` 单体六层架构、与桌面端同源差异、新子系统（`agentview`/`sharedserver`/`conversations`/`usage`）及运行模式分析 |
| [docs/auth-and-requests.md](file:///Users/mac/antigravity/cli/docs/auth-and-requests.md) | CLI (`agy 1.6.4`) 与桌面版 (`Antigravity.app`) 授权及请求链路对比（含 `unified_oauth` / `token_storage_unified` 增量） |
| [docs/cli-reference.md](file:///Users/mac/antigravity/cli/docs/cli-reference.md) | 实测抓取的 `agy 1.6.4` 主参数与 `16` 个子命令参数参考（新增 `agents`/`agentview`/`conversations`/`plugins`/`server`/`usage`） |
| [docs/package-map.md](file:///Users/mac/antigravity/cli/docs/package-map.md) | Go 模块分类统计（`555` 包 / `8,215` 文件 / `122,442` 函数）、`20` 个 RPC 服务与解包清单 |
| [docs/deep-reverse-plan.md](file:///Users/mac/antigravity/cli/docs/deep-reverse-plan.md) | L3/L4 深度向下逆向技术方案、`1.5.10 → 1.6.4` 指标演进与 CraftAnything `0.8.0` 审计记录 |
| [docs/reconstructed-subsystems.md](file:///Users/mac/antigravity/cli/docs/reconstructed-subsystems.md) | L4-B 核心子系统还原文档（`v1.5.10` 基线 `82` 文件 + [DELTAS_1_6_4.md](file:///Users/mac/antigravity/cli/reconstructed/src/third_party/jetski/DELTAS_1_6_4.md) `1.6.4` VA 增量账本） |
| [metadata/](file:///Users/mac/antigravity/cli/metadata) | Go 文件/符号/包索引、`proto-services.json`（`20` 服务）、`recovered-protos.json`（`423` Protos）、`recovered-gotypes.json`（`135,115` Go Types / `456` 包）、`callgraph-summary.json`（`104,805` 节点 / `441,156` 边）、`diff-1.5.10-to-1.6.4.json`、`craft-anything-agy-1.6.4.json` |
| [extracted/](file:///Users/mac/antigravity/cli/extracted) | 无损解包：`assets/`（`54`）、`web-bundle/`（`570` / `49.90 MB`）、`prompts/`（`16`）、`metaschemas/`（`35`）、`chroma-lexers/`（`279`）、`chroma-styles/`（`74`）、`tsserver/`（`113`）、`python/`（`1,366`+`8` symlinks）、`tzdata/`（`598`）、`fonts/`（`5`）、`proto-descriptors/`（`17`），及 4 个 `1.6.4` 新增 `embed.FS`：`embed_composite_prompts_`（`3`）、`embed_mixed_tape_prompts_`（`9`）、`embed_scenes_`（`6` PNG）、`embed_shared_`（`1`） |
| [reconstructed/](file:///Users/mac/antigravity/cli/reconstructed) | 深度还原产物：`proto/`（`423` 个 `.proto`）、`go-types/`（`456` 个包 `types_recovered.go`）、`src/`（`82` 个 `v1.5.10` 基线 `.go` 源文件 + `DELTAS_1_6_4.md`） |
| [tools/agy-analyzer/](file:///Users/mac/antigravity/cli/tools/agy-analyzer) | **纯 Go `1.27.4` 零依赖原生分析器**（`CGO_ENABLED=0`），替代历史 Python 脚本，提供 `extract` / `recover-protos` / `recover-gotypes` / `callgraph` / `decompile` / `diff` / `craft-report` |
| [go-sdk/](file:///Users/mac/antigravity/cli/go-sdk) | **L5~L7 独立可编译运行全栈 Go SDK、Cortex 本地 Agent 与 CLI**（`module antigravity.dev/agy-sdk`，`v1.6.4`，Go `1.27.4` 纯标准库零第三方依赖：`12` 个 `pkg/*` 核心包 + `cmd/agy-sdk` -> `bin/agy-sdk`） |
| [src/](file:///Users/mac/antigravity/cli/src) | 严格类型 TypeScript 分析工具（[cliAnalyzer.ts](file:///Users/mac/antigravity/cli/src/cliAnalyzer.ts)、[deepAnalyzer.ts](file:///Users/mac/antigravity/cli/src/deepAnalyzer.ts)、[metadataLoader.ts](file:///Users/mac/antigravity/cli/src/metadataLoader.ts)、[types.ts](file:///Users/mac/antigravity/cli/src/types.ts)） |
| [scripts/](file:///Users/mac/antigravity/cli/scripts) | 校验脚本 [check-cli.js](file:///Users/mac/antigravity/cli/scripts/check-cli.js)（提取与恢复已全部迁移至纯 Go `tools/agy-analyzer/agy-analyzer`） |

---

## 常用离线分析与逆向命令

所有命令均在 [cli/](file:///Users/mac/antigravity/cli) 目录下执行（或在根目录加 `--prefix cli`）：

```sh
# 1. 类型检查分析工具 TS 代码
npm --prefix cli run typecheck

# 2. 编译并生成全局二进制与架构摘要报告
npm --prefix cli run report

# 3. 统一检索已还原的 Proto / Go Struct / Callgraph / 符号，或调用纯 Go 反编译
npm --prefix cli run deep-query -- "nativeswarm"
./cli/tools/agy-analyzer/agy-analyzer decompile --limit 1 entrypoints.usageRun.run

# 4. 重新编译纯 Go 分析器 / 导出全量 .proto / Go 反射类型 / 调用图 / 解包
npm --prefix cli run analyzer:build
npm --prefix cli run recover:protos
npm --prefix cli run recover:gotypes
npm --prefix cli run callgraph
npm --prefix cli run extract

# 5. 校验全部 L1~L7 提取、还原与全栈 Go SDK / CLI 产物一致性
npm --prefix cli run check

# 6. Go SDK 静态检查、单元测试与编译（零第三方依赖）
npm --prefix cli run go:vet
npm --prefix cli run go:test
npm --prefix cli run go:build
```

---

## `1.5.10 → 1.6.4` 关键增量速览

来自 [diff-1.5.10-to-1.6.4.json](file:///Users/mac/antigravity/cli/metadata/diff-1.5.10-to-1.6.4.json)：

| 维度 | `1.5.10` | `1.6.4` | 变化 |
| :--- | ---: | ---: | ---: |
| 二进制大小 | `224,809,248 B` | `315,470,000 B` | `+90,660,752 B` (`+40.3%`) |
| Go 文件总数 / Jetski / CLI | `7,237` / `2,390` / `668` | `8,215` / `3,157` / `942` | `+978` / `+767` / `+274` |
| Jetski 函数 / 包数 | `73,099` / `495` | `122,442` / `555` | `+49,343` / `+60` (`+115` / `-55`) |
| `proto-services.json` RPC 服务 | `19` | `20` | `+1`（新增 `BrowserViewerService`、`ComputerOutcomeService`、`ConversationGroupService`、`product.v1.ConversationService`；移除 `ExtensionServerService`、`RemotingService`、`jetski.product.v1.ConversationService`） |
| 恢复 `.proto` 文件 | `400` | `423` | `+23`（`+27` / `-4`，`0` problems） |
| 恢复 Go 类型 / 目标包文件 | `95,644` / `396` | `135,115` / `456` | `+39,471` / `+60` |
| 调用图节点 / 唯一边 | `55,834` / `260,173` | `104,805` / `441,156` | `+48,971` / `+180,983`（`642,995/642,995` `bl` 解析） |
| CLI 子命令（`cli-commands.json`） | `10` | `16` | `+6`（`agents`, `agentview`, `conversations`, `plugins`, `server`, `usage`） |
| 内嵌 `embed.FS` 表 | `5` | `9` | `+4`（`embed_composite_prompts_` 3, `embed_mixed_tape_prompts_` 9, `embed_scenes_` 6, `embed_shared_` 1） |

---

## L5 ~ L7 全栈 Go SDK、Cortex 本地 Agent 与 CLI（`cli/go-sdk`）

[cli/go-sdk/](file:///Users/mac/antigravity/cli/go-sdk)（`module antigravity.dev/agy-sdk`，**`v1.6.4`**，Go `1.27.4` `/Users/mac/.local/bin/go`，**100% Go 标准库、零第三方依赖、免 CGO**）提供 **12 个 `pkg/*` 核心包** 与独立可执行 CLI `cli/go-sdk/bin/agy-sdk`（详见 [go-sdk/README.md](file:///Users/mac/antigravity/cli/go-sdk/README.md)）：

- **`v1.6.4` 对齐增量**：
  - `aicode.DefaultClientVersion` 升级为 `"1.6.4"`；
  - 新增 `usage` 子命令（与 `quota` 共享真实 `RetrieveUserQuotaSummary` 调用，支持 `--json` 与 `--output-format text|json|stream-json`）；
  - 新增 `plugins` 别名（映射至 `plugin`）；
  - 新增 `agents` 子命令（列出内置 `agent`/`plan`/`ask` 模式及真实 `*.md` 自定义 Agent 发现 `customizations.DiscoverAgents`）；
  - 新增 `conversations` 子命令（基于本地 JSON `sessionstore` 支持 `list --limit --sort size|age`、`show`、`clean --keep-recent --older-than --min-size --dry-run --yes`；未实现 SQLite `compact`，零 stub）。
- **其他核心能力**：`auth`（`ChainedAuth`、PKCE `S256`、`MaskSecret` 脱敏）、`models`、`prompt`、`agent`（单次/REPL/续聊/`--plan-model`/`--sandbox`/`--mcp`/`--skills`/`--output-format`/`--json-schema`）、`swarm inspect|run`、`mcp`、`skills`、`sessions`、`trace-proxy`、`acp --stdio`。

```sh
cli/go-sdk/bin/agy-sdk --version
cli/go-sdk/bin/agy-sdk usage --output-format stream-json
cli/go-sdk/bin/agy-sdk agents --agents-dir <dir> --json
cli/go-sdk/bin/agy-sdk conversations list --sort size --limit 10
cli/go-sdk/bin/agy-sdk plugins list --plugins-dir <dir> --json
```
