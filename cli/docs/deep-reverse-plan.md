# Antigravity CLI (`agy` v1.6.4) 深度向下逆向与源码级重建工程方案

> **文档状态**：✅ `v1.6.4` 全链路提取/恢复/调用图/diff 与 `go-sdk v1.6.4` 验收通过（L4-B `.go` 文件保留 `v1.5.10` 基线 + `DELTAS_1_6_4.md` 增量账本）  
> **目标二进制**：`/Users/mac/.local/bin/agy`（v`1.6.4`，`315,470,000` 字节，`Mach-O 64-bit executable arm64`）  
> **SHA-256**：`13582618a5470511c1fdecfb77f725757076785defb807e6803a06413e43f926`  
> **Go 构建工具链**：`sgo1.28-20261220-RC00 cl/1049412699 +0066243b49 X:fieldtrack,boringcrypto,nogolistexportnewformat,noruntimecgopurego`  
> **分析工具链**：已从历史 Python 脚本全部迁移至**纯 Go `1.27.4` 零依赖原生二进制** [cli/tools/agy-analyzer/agy-analyzer](file:///Users/mac/antigravity/cli/tools/agy-analyzer/agy-analyzer)（`CGO_ENABLED=0`，动态 `debug/macho` 段解析，零硬编码偏移）+ TypeScript (`tsc` / `node`) + `/Users/mac/.local/bin/go`。

---

## 1. 五层递进式逆向全景（`v1.5.10 → v1.6.4`）

| 层级 | 逆向目标 | `v1.5.10` | `v1.6.4` 实测产物 | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| **L1** | 内嵌静态资产与运行时 | `5` 张 `embed.FS`；`web-bundle` `540`；`assets` `42` | `9` 张 `embed.FS`（新增 `composite_prompts` 3 / `mixed_tape_prompts` 9 / `scenes` 6 / `shared` 1）；`web-bundle` `570` (`49.90 MB`)；`assets` `54`；`python` `1,366`；`tsserver` `113`；`fonts` `5`；`proto-descriptors` `17` | ✅ 已完成 |
| **L2** | Go 包树、函数符号、PC/行号表 | `7,237` 文件、`73,099` jetski 函数、`495` 包、`19` 服务 | `8,215` 文件（`3,157` jetski / `942` CLI）、`265,637` 全量函数、`122,442` jetski 函数、`555` 包、`20` RPC 服务 | ✅ 已完成 |
| **L3-A** | 全量 Protobuf 协议重建 (`.proto`) | `400` 个 `.proto` | **`423` 个 `.proto`**（`413` `rawDesc` + `10` gzip，`364` 机器码精确核验 / `59` 未确认），`6,975` Message、`1,432` Enum、`40` Service、`1,189` RPC、`304` `map`、`0` problems | ✅ 已验收 |
| **L3-B** | Go 运行时反射类型与 Struct 重建 | `95,644` 类型 / `396` 包 | **`135,115` 条 `abi.Type`** / **`456` 目标包文件**（`12,407` 具名 + `34` 匿名、`10,238` Struct、`918` Interface、`55,187` 字段、`53,397/53,397` 方法符号匹配、`0` 裁剪 / `0` 重叠） | ✅ 已验收 |
| **L4-A** | ARM64 静态反编译与调用图工作台 | `55,834` 节点 / `260,173` 边 | **`104,805` 节点 / `441,156` 唯一边**（`367,343` jetski→external、`73,813` jetski→jetski）、`642,995/642,995` `bl` 全解析（`0` 未解析）；`agy-analyzer decompile` | ✅ 已验收 |
| **L4-B** | 核心子系统 Go 源码还原 | `82` 个 `.go`（`v1.5.10` VA） | `82` 个 `v1.5.10` 基线 `.go` + [DELTAS_1_6_4.md](file:///Users/mac/antigravity/cli/reconstructed/src/third_party/jetski/DELTAS_1_6_4.md) `v1.6.4` VA 增量账本 | ✅ 如实对齐 |
| **L5~L7** | 纯标准库 Go SDK & CLI (`go-sdk`) | `v1.5.10`，`12` `pkg/*` | **`v1.6.4`**，`12` `pkg/*`（新增 `usage`、`plugins`、`agents`、`conversations`）+ `bin/agy-sdk` 全绿 | ✅ 已验收 |

---

## 2. 二进制底层布局实测参数（`v1.6.4`）

来自 [macho-segments.json](file:///Users/mac/antigravity/cli/metadata/macho-segments.json)：

| Segment / Section | Virtual Address (`vmaddr`) | File Offset (`fileoff`) | Size (Bytes) | 逆向用途 |
| :--- | :--- | :--- | ---: | :--- |
| `__TEXT.__text` | `0x1000012c0` | `4,800` | `85,316,500` | ARM64 机器码指令流 |
| `__TEXT.__rodata` | `0x105161060` | `85,332,064` | `24,214,521` | Go 字符串常量池、未压缩 `rawDesc`、错误串 |
| `__TEXT.__lrodata_gopcln` | `0x106878c60` | `109,546,592` | `116,252,115` | Go 1.20+ `gopclntab`（文件表、`pcfile`、`pcln`） |
| `__DATA_CONST.__rodata` | `0x10d812f00` | `226,569,984` | `5,955,024` | 只读结构化常量与接口表 |
| `__DATA_CONST.__go_type` | `0x10ddc0cd0` | `232,525,008` | `31,043,432` | `sgo1.28` `abi.Type` / `StructType` / `InterfaceType` / `UncommonType` |
| `__DATA_CONST.__go_func` | `0x10fb5bc38` | `263,568,440` | `57,728` | 运行时函数调度元数据 |
| `__DATA.__go_buildinfo` | `0x10fb6ce20` | `263,638,560` | `656` | Go 构建信息与版本串 |
| `__DATA.__go_module` | `0x10fb6d140` | `263,639,360` | `568` | `runtime.moduledata` |

段总览对比（`1.5.10 → 1.6.4`）：`__TEXT` `+73,400,320 B`、`__DATA_CONST` `+10,829,824 B`、`__DATA` `+5,865,472 B`、`__LINKEDIT` `+565,136 B`。

---

## 3. 纯 Go 分析器 `cli/tools/agy-analyzer/agy-analyzer`

替代旧版 Python 脚本（`extract-agy.py`、`recover-protos.py`、`recover-gotypes.py`、`decompile-workbench.py`），支持：
- `extract`：动态定位 Mach-O 段、解析 `gopclntab`、提取 9 张 `embed.FS` + 2 个 ZIP + 2 个 `tar.gz` + 字体 + proto 描述符；
- `recover-protos`：双源扫描（`rawDesc` + gzip）与 wire-format 状态机截断，产出 `423` 个可精确重解析的 `.proto`；
- `recover-gotypes`：动态解析 `abi.Type`、`UncommonType`、`abi.Name` 与 Struct Tag，产出 `456` 个包 `types_recovered.go`；
- `callgraph`：全仓 `bl` 分支解析（`0.39s` 构建 `104,805` 节点 / `441,156` 边，`0` 未解析）；
- `decompile <sym|0xVA> [--limit N]`：带源码行号、字符串常量、`__go_type` 类型注解与符号化 `bl` 目标的 ARM64 反编译；
- `diff` / `craft-report`：跨版本结构化差异与 CraftAnything `0.8.0` 报告聚合。

---

## 4. CraftAnything `0.8.0` 交叉审计与已知限制

详见 [craft-anything-agy-1.6.4.json](file:///Users/mac/antigravity/cli/metadata/craft-anything-agy-1.6.4.json)：
- **成功**：`native_objdump_run`（`otool -L`、`otool -l`、`nm -n`）与 `js_app_map`（`extracted/web-bundle/`，`max_files: 100`）；
- **如实记录的 `0.8.0` 工具缺口**：
  1. `native_otool_run`、`native_strings_run`、`native_nm_run` 非注册工具 ID（实际封装为 `native_objdump_run`）；
  2. `native_objdump_run` 传入 `tool:"strings"` 返回 `tool_not_allowed: strings`；
  3. 内置直读工具（`apple_macho_show`、`native_go_binary_show`、`native_layout_show`、`native_library_calls_list`、`native_strings_find`、`core_target_triage`）在 `315,470,000 B` 大二进制上均返回 `file_error: Failed reading file`。

---

## 5. 总体验收门槛

1. `npm --prefix /Users/mac/antigravity/cli run typecheck` → `rc=0`
2. `npm --prefix /Users/mac/antigravity/cli run report` → `rc=0`
3. `npm --prefix /Users/mac/antigravity/cli run go:vet && npm --prefix /Users/mac/antigravity/cli run go:test && npm --prefix /Users/mac/antigravity/cli run go:build` → `rc=0`
4. `npm --prefix /Users/mac/antigravity/cli run check` → `rc=0`（校验 `423` protos、`456` go-types 包、`104,805` 调用图节点、`0` 未解析目标、`>=82` 重建源文件与 `go-sdk` 布局/vet）
