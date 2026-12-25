# Antigravity

本工作区由 `/Applications/Antigravity.app`（`com.google.antigravity` **`2.43.1`**）中的 `Contents/Resources/app.asar` 与 `Contents/Resources/app.asar.unpacked` 完整解包，并将 `dist/` 下全部 **`212`** 个已编译 CommonJS JavaScript 模块还原为严格类型检查通过、可读可维护的 TypeScript 源码（`src/`）。原 `/Applications/Antigravity.app` 保持未修改状态。

> 解包校验：共校验 `1,204` 个 ASAR 条目（`826` 打包 + `378` unpacked），全部通过 ASAR 头记录的 SHA-256 完整性校验；在此基础上完成全部 `212` 个模块的 TypeScript 源码还原、`tsc --noEmit` 类型检查（0 错误）与 `tsc` 编译输出及导出符号一致性校验。同步升级 `cli/` 至 `agy 1.6.4`（纯 Go `1.27.4` 零依赖 `cli/tools/agy-analyzer` 与 `cli/go-sdk/bin/agy-sdk`）。

---

## 目录结构

```text
/Users/mac/antigravity/
├── README.md                 # 本工程说明、架构概览与构建校验指南
├── tsconfig.json             # TypeScript 编译配置（strict: true, rootDir: src, outDir: build）
├── jsconfig.json             # JavaScript/dist 浏览辅助配置
├── package.json              # 应用清单（2.43.1）及 typecheck / build / check 脚本
├── .gitignore                # Git 忽略规则（忽略 node_modules、build、dist、/docs 等）
├── metadata/
│   └── craft-anything/       # CraftAnything 0.8.0 离线证据、ASAR 差分、原生二进制与 source-vs-dist 回执
├── docs/
│   ├── modules.md                        # 全量 212 个模块按功能域分类索引
│   ├── desktop-native-binaries-2.43.1.md # 6 个桌面原生二进制与 Assets.car 分析报告
│   └── v2.43.1-and-v1.6.4-diff-report.md # 桌面 2.43.1 与 agy 1.6.4 总差分报告（含 CraftAnything 0.8.0 缺口）
├── scripts/
│   ├── unpack-asar.js        # 纯 Node ASAR 解包与 SHA-256 差分脚本
│   ├── extract-web-bundle.js # 纯 Node language_server 内嵌 agy_hub_web_bundle ZIP 提取与 CRC-32 校验脚本
│   ├── check-project.js      # 离线完整性、语法、模块覆盖与导出一致性校验脚本
│   └── native-go-inspect/    # 纯 Go stdlib gopclntab 辅助检查工具
├── native/                   # 6 个 Desktop 2.43.1 原生二进制重建、协议与内嵌 Web UI 资源
│   ├── hub_window_space/     # C/N-API + SkyLight（15 函数、6 导出，`clang` 实编 & Node 加载通过）
│   ├── cable_ble_scanner/    # Swift + CoreBluetooth（`FFF9/FDE2/FDDE`，`swiftc -O` 通过）
│   ├── agy-desktop-script/   # 原文 `bootstrap.js` (93,780 B) + Swift Seatbelt `Runner`（`selftest` 通过）
│   ├── agy-desktop-rtc/      # Go + 真实 `pion/webrtc/v4 v4.1.2`（`AGYF` 帧 + 信令，`go test` 6/6 通过）
│   ├── agy-desktop-helper/   # 原文 `EnergyGlow.metal` (8,811 B) + 9 模块 Swift 架构 (234/234 类型) + 符号目录
│   └── language_server/      # 225 个 Desktop-only `.proto`、366 KB 一方 Web 资源、差分元数据与架构报告
├── web-bundle-2.43.1/        # gitignored：由 `scripts/extract-web-bundle.js` 解包的 570 个 Web 文件 (51.1 MB)
├── cli/                      # agy 1.6.4 离线逆向工程（纯 Go agy-analyzer、423 Protos、456 Go 类型包、go-sdk）
├── src/                      # 还原后的 TypeScript 源码（212 个模块 + types/vitest.d.ts）
│   ├── main.ts               # Electron 主进程入口
│   ├── preload.ts            # Hub 窗口 contextBridge 预加载脚本
│   ├── actuator/             # ActuatorService 客户端与渲染进程代理（4 模块）
│   ├── vendor/actuator/      # 共享 Actuator 协议栈（5 模块）
│   ├── computer/             # Computer Use 桌面宿主、fgStage、权限与托盘（27 模块）
│   ├── computerActuator/     # ComputerActuatorHandler、Intent/Script Mediator（19 模块）
│   ├── desktopHost/          # 无头宿主、WebRTC sender、配对与预览管理（20 模块）
│   ├── browserStream/        # agy-browser-stream:// 标签页捕获与串流（7 模块）
│   ├── ideInstall/           # IDE 下载与安装向导
│   ├── proto/                # 5 个 Protobuf 描述（HostBridge/Actuator/BrowserViewer/Computer*）
│   ├── remote/               # SSH 远程连接、SOCKS 传输与远端自举（23 模块）
│   ├── services/             # 设置持久化服务
│   ├── test/                 # Vitest 测试辅助
│   └── __mocks__/            # Vitest Mock（electron / electron-updater / electron-log）
├── build/                    # `npm run build` (`tsc`) 从 src/ 编译输出的 JS、.d.ts 与 .js.map
├── dist/                     # 从 app.asar 解包的原始 CommonJS 参考基线（保留未改）
└── node_modules/             # 解包合并的运行时依赖与 TypeScript / @types/node / Electron 44 类型声明
```

> 注：原 `dist/browserEngine/`（3 模块）已在 `2.43.1` 移除；桌面端新增 4 个原生二进制：`agy-desktop-helper`（Swift Computer Use）、`agy-desktop-rtc`（Go + Pion WebRTC v4）、`agy-desktop-script`（Swift + JSC 沙箱）与 `hub_window_space.node`（C/N-API + SkyLight）。

---

## 常用命令（开发、类型检查与编译）

```bash
# 1. 严格 TypeScript 类型检查（tsc --noEmit）
npm run typecheck

# 2. 编译 src/**/*.ts -> build/（生成 .js / .d.ts / .js.map，不覆盖参考基线 dist/）
npm run build

# 3. 离线全量结构校验（检查 dist/、src/ 覆盖率、build/ 语法、相对 require 与导出符号一致性）
npm run check
```

---

## 整体架构概览

1. **主进程启动与窗口管理**
   - 入口为 [`src/main.ts`](src/main.ts)（对应 [`dist/main.js`](dist/main.js)）。
   - 启动时处理单实例锁、命令行开关（如 `ELECTRON_OZONE_PLATFORM_HINT=headless`、`DEV_URL`、`--wsl-distro`、`--ssh-host=`）、自定义协议（`plugin://` 与 `agy-favicon://`，见 [`src/customScheme.ts`](src/customScheme.ts)）以及 `antigravity://` 深链。
   - 初始化 [`StorageManager`](src/storage.ts)、[`SettingsService`](src/services/settingsService.ts)、[`RemoteManager`](src/remote/remoteManager.ts)、[`registerIpcHandlers`](src/ipcHandlers.ts) 与 [`registerWcvIpcHandlers`](src/wcvIpcHandlers.ts)。
   - Hub 渲染进程通过 [`src/preload.ts`](src/preload.ts) 暴露的 `contextBridge` API 与主进程通信。

2. **Language Server 与 HostBridge**
   - [`src/languageServer.ts`](src/languageServer.ts) 定位并拉起外部原生二进制 `language_server`（打包态位于 `process.resourcesPath/bin/language_server`，未打包态可通过 `CODEIUM_LANGUAGE_SERVER_BIN` 指定或回退到 `../bin/language_server`），同时通过环境变量 `CHROME_DEVTOOLS_MCP_JS` 指向 `node_modules/chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js`。
   - [`src/hostBridgeServer.ts`](src/hostBridgeServer.ts) 在本地回环 `127.0.0.1` 启动 Connect HTTP 服务，基于 [`src/proto/host_bridge_pb.ts`](src/proto/host_bridge_pb.ts) 定义的 `HostBridgeService`（`GetUpdateStatus`、`ApplyUpdate`）供 Language Server 查询和触发宿主应用更新。

3. **内置浏览器、WebContentsView 与安全策略**
   - `src/wcv*.ts`、`src/webview*.ts` 与 `src/guest*.ts` 负责多标签 `WebContentsView` / `<webview>` 生命周期、CDP 调试连接、下载与文件上传校验、对话框/提示窗拦截、网络事件脱敏以及跨站凭据隔离。
   - [`src/scriptJail.ts`](src/scriptJail.ts) 提供临时、无外网出口的脚本隔离执行环境；[`src/browserEngine/`](src/browserEngine/browserEngine.ts) 通过 CDP Pipe 对接外部 Chrome。
   - [`src/cablev2.ts`](src/cablev2.ts)、[`src/webauthn.ts`](src/webauthn.ts)、[`src/qrEncoder.ts`](src/qrEncoder.ts) 与 [`src/deviceChooser.ts`](src/deviceChooser.ts) 实现 WebAuthn / caBLEv2 认证与设备选择器。

4. **远程 SSH 与 WSL**
   - [`src/remote/`](src/remote/remoteManager.ts) 使用本机 `ssh` 与 `SSH_ASKPASS` 中继在远端主机部署/连接持久化的 Language Server，并通过 SOCKS 代理与侧车路由接入 Electron 窗口。
   - [`src/wsl.ts`](src/wsl.ts) 与 [`src/provisionSplash.ts`](src/provisionSplash.ts) 负责 Windows WSL 环境下的服务端部署与引导。

详细模块列表见 [`docs/modules.md`](docs/modules.md)（其所列模块路径均同时对应 `src/` 下的同名 `.ts` 文件与 `dist/` 下的同名 `.js` 文件）；关于账号 OAuth 授权、进程间鉴权与网络请求代理的详细分析见 [`docs/auth-and-requests.md`](docs/auth-and-requests.md)。

---

## 原生二进制重建与 `language_server` 内嵌 Web UI

| 组件 | 语言 / 技术栈 | 产物体积 | 重建目录 | 验证状态 |
| --- | --- | ---: | --- | --- |
| `hub_window_space.node` | C / N-API + SkyLight | `71,392 B` | [`native/hub_window_space/`](native/hub_window_space/) | `clang` 编译 & Node v24 加载通过 |
| `cable_ble_scanner` | Swift + CoreBluetooth | `114,624 B` | [`native/cable_ble_scanner/`](native/cable_ble_scanner/) | `swiftc -O` 编译通过 |
| `agy-desktop-script` | Swift + JSC + Seatbelt | `212,944 B` | [`native/agy-desktop-script/`](native/agy-desktop-script/) | 原文 `bootstrap.js` + `swiftc -O` + `selftest` 通过 |
| `agy-desktop-rtc` | Go + Pion WebRTC v4 | `14.96 MB` | [`native/agy-desktop-rtc/`](native/agy-desktop-rtc/) | `go build/vet` & `go test` 6/6 通过 |
| `agy-desktop-helper` | Swift + SCK + VT + Metal | `11.86 MB` | [`native/agy-desktop-helper/`](native/agy-desktop-helper/) | `0` `fatalError`，`swiftc -O` 实编，真实 `AGYF` fd 3 协议 + Metal + H.264 通过，与 `agy-desktop-rtc` 实时管道联调通过 |
| `language_server` | Go + `agy_hub_web_bundle` | `232.56 MB` | [`native/language_server/`](native/language_server/) | `225` Desktop-only `.proto` + `570/570` ZIP CRC + 独立 Go 服务端（RFC 6455 `/connect-websocket` + 原子 `state.json` v2 CRUD + 持久化 `agy acp --stdio` / 可选 `cli-print` / OpenAI 兼容 SSE / 离线助手 + 权限审批与取消） |
| `web-ui`（源码镜像） | Strict TS + `jetbox`/`tailwind` CSS | — | [`web-ui/`](web-ui/) | `tsc` strict 0 错误 + `build.mjs` + WS 多路复用 + Thinking/推理折叠、实时工具调用胶囊、Stop 取消、模式选择器（Default/Plan/Accept Edits）、权限审批卡片、模型/配额/项目/多轮对话/设置/Swarm 空态（`--check --full --mode=bundle\|src` 全绿） |

Wave 10 Pure-Cheng CraftAnything 验证回执见 [`metadata/craft-anything/wave10-verified-2.43.1.json`](metadata/craft-anything/wave10-verified-2.43.1.json)；内嵌 Web UI 架构报告见 [`native/language_server/docs/web-ui-architecture-2.43.1.md`](native/language_server/docs/web-ui-architecture-2.43.1.md)。

```bash
# 重新提取 language_server 内嵌的 agy_hub_web_bundle 到 web-bundle-2.43.1/ (gitignored)
node scripts/extract-web-bundle.js

# 统一零 Python 验证全部 6 个原生组件 + Swift -> Go AGYF fd 3 实时管道联调 + web-bundle CRC
node native/verify-all.mjs

# 启动独立 Go 服务端托管 1:1 原版 Web UI（默认 RFC 6455 /connect-websocket 多路复用，或 --mode=src 托管 web-ui/dist）
node scripts/run-standalone.js --mode=bundle
node scripts/run-standalone.js --check --full --mode=bundle
node scripts/run-standalone.js --check --full --mode=src

# 可选：通过 --server-bin <path>（或环境变量 AGY_SERVER_BIN）跳过 go build，直接对接任意协议兼容的外部服务端（如纯 Cheng antigravity_server）
# 若文件不存在或不可执行则 fail-closed 退出；启动参数与默认 Go 服务端一致：--addr / --web-bundle / --data-dir / --csrf-token
node scripts/run-standalone.js --server-bin /path/to/server --check --full --mode=bundle
AGY_SERVER_BIN=/path/to/server node scripts/run-standalone.js --check --full --mode=src

# 可选：显式设置 AGY_APP_DATA_DIR=<dir> 启用持久化 `agy acp --stdio` 流式会话（默认空值保持离线模式）
# 支持环境变量：
#   AGY_APP_DATA_DIR=<dir>             启用真实 agy 提供方（未设置则保持离线本地助手）
#   AGY_LLM_MODE=acp|cli-print         默认 acp（持久化 stdio 会话）；cli-print 为单次子进程模式
#   AGY_ACP_SANDBOX=1|0                默认 1（传递 --sandbox）；0 关闭
#   AGY_ACP_LEAN=1                     可选添加 --include-default-customizations=false
#   AGY_ACP_PERMISSION_POLICY=deny|allow 默认 fail-closed 等待审批，超时/deny 拒绝；仅显式 allow 自动放行
#   AGY_ACP_PERMISSION_TIMEOUT_MS=15000 权限审批等待超时（毫秒）
#   AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 透传给 agy 进程
#   AGY_BIN=<path>                     可选显式指定 agy 可执行文件路径
AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 AGY_APP_DATA_DIR=<dir> node scripts/run-standalone.js --check --full --live-model --mode=bundle
AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 AGY_APP_DATA_DIR=<dir> node scripts/run-standalone.js --check --full --live-model --mode=src
```

---

## 关于运行的边界说明

- **编译产物输出在 `build/`**：[`tsconfig.json`](tsconfig.json) 将编译输出设为 `build/`（同时保留 [`package.json`](package.json) 中 `"main": "dist/main.js"` 指向原始解包产物），以便保留原始 `dist/` 作为参考基线不被覆盖。
- **实际运行需 Electron 与外部原生二进制**：
  - 本目录内只包含 Electron `44` 的类型声明（`node_modules/electron/electron.d.ts`），未下载 Electron 桌面二进制，因此纯 `node` 无法直接运行含 `electron` 模块的主进程代码；
  - `language_server`、`webm_encoder`、`cable_ble_scanner` 等原生可执行文件位于原 `/Applications/Antigravity.app/Contents/Resources/bin/`；若使用本机 Electron 二进制试运行编译后的 `build/main.js`，需传入对应的原生二进制路径（如 `CODEIUM_LANGUAGE_SERVER_BIN` 等）。
