# `agy` 命令行参数与子命令参考（`v1.6.4`）

以下内容直接抓取自本机 `/Users/mac/.local/bin/agy`（v`1.6.4`）实测 `--help` 输出，完整原始 JSON 快照保存在 [cli-commands.json](file:///Users/mac/antigravity/cli/metadata/cli-commands.json)。

---

## 1. 主命令全局参数（`agy --help`）

### 会话、项目与服务端模式
- `--add-dir`：向工作区追加目录（可重复传参）
- `--project`：指定会话所属 Project ID 或名称
- `--new-project`：为当前会话新建项目
- `-c` / `--continue`：继续最近一次会话
- `-r` / `--resume` / `--conversation`：按会话 ID 恢复历史对话
- `--agent`：指定本次会话使用的自定义 Agent
- `--model`：指定本次会话模型
- `--effort`：设置推理深度（`none|low|medium|high|xhigh|max`）
- `--mode`：设置执行模式（`accept-edits`、`auto`、`plan`）
- `--settings`：仅本次会话生效、不落盘的 JSON 配置（可传内联 JSON 或路径）
- `--log-file`：覆盖 CLI 日志路径
- `--server`：**（1.6.4 新增）** 附着到运行中的共享 CLI server（无运行中实例则失败）
- `--no-server`：**（1.6.4 新增）** 使用内嵌 language server，不附着也不启动共享 server
- `--hub` / `--hub-port`：**（1.6.4 新增）** 在本地端口提供 Web UI（`0` 使用默认端口 `4400`）

### 权限与安全边界
- `--sandbox`：启用终端限制的沙箱模式
- `--dangerously-skip-permissions`：跳过所有工具权限确认弹窗并自动放行

### 非交互 / 脚本模式（Print Mode）
- `-p` / `--print` / `--prompt`：运行单次提示并输出结果后退出
- `-i` / `--prompt-interactive`：带初始提示词进入交互会话
- `--input-format`：`text`（默认）或 `stream-json`（从 stdin 按行读取 NDJSON 消息并逐轮执行，需配合 `--output-format stream-json`）
- `--output-format`：`text`（默认）、`json` 或 `stream-json`
- `--json-schema`：为最终输出强制校验 JSON Schema（字符串或文件路径）
- `--print-timeout`：print 模式超时限制（默认 `0s` 等待回合结束）
- `--disable-slash-commands`：在 print 模式下禁用斜杠命令和 Skill 展开

### 远程代理与远程控制
- `--remote-agent`：使用远端 Agent 运行会话（可配合 `--project` 指定远端项目）
- `--remote-control`：启动 CLI 时同步建立远程控制连接

---

## 2. 子命令全览（`cli-commands.json` 收录 `16` 个子命令；`root_help` 另列 `help`、`login`、`logout`）

| 子命令 | 状态 | 用途 | 关键参数 / 次级子命令 |
| :--- | :--- | :--- | :--- |
| `acp` | 基线 | 启动 Agent Client Protocol (ACP) stdio JSON-RPC 服务 | `--stdio`、`--login`、`--process-per-session`、`--ide-mcp-port`、`--app-data-dir`、`--cloud_code_endpoint`、`--sandbox`、`--dangerously-skip-permissions`、`--use_stubby_auth`、`--worker`、`--include-default-customizations` |
| `agent` | 基线 | 列出可用 Agent | `-h` / `--help` |
| `agents` | **1.6.4 新增** | `agent` 别名：列出可用 Agent | `-h` / `--help` |
| `agentview` | **1.6.4 新增** | 打开 Agent View（总览全部对话及待处理项） | `[search]`、`--needs-you`、`--remote-agent` |
| `changelog` | 基线 | 查看版本更新日志 | `-h` / `--help` |
| `conversations` | **1.6.4 新增** | 管理本地保存的对话与磁盘占用 | `list [--limit 20] [--sort size\|age]`、`clean [--dry-run] [--keep-recent] [--min-size] [--older-than] [-y\|--yes]`、`compact [--dry-run] [--delete-backups] [--undo] [-y\|--yes]` |
| `install` | 基线 | 配置环境变量与 Shell PATH/Alias | `--dir`、`--skip-aliases`、`--skip-path` |
| `mcp` | 基线 | 管理 MCP 服务器配置 | `add`（`--type stdio\|http`、`--env`、`--header`）、`remove`、`list`、`enable`、`disable` |
| `mic-serve` | 基线 | 将本机麦克风音频流共享给另一台主机上的 CLI | `--addr`（默认 `127.0.0.1:4713`） |
| `models` | 基线 | 列出可用模型 | `-h` / `--help` |
| `plugin` | 基线 | 管理 Antigravity 插件 | `list [--json]`、`import [source]`、`install <target>`、`uninstall <name>`、`enable <name>`、`disable <name>`、`validate [target] [--strict] [--json]` |
| `plugins` | **1.6.4 新增** | `plugin` 别名 | 同 `plugin` |
| `remote-control` | 基线 | 管理本地远程控制后台守护进程 | `start [--name] [--session]`、`status`、`stop`、`pair`（Business）、`unpair`（Business） |
| `server` | **1.6.4 新增** | 管理共享本地 CLI server | `start`、`status`、`stop`、`restart [--wait \| --force]`、`run`（默认） |
| `update` | 基线 | 升级 `agy` CLI | （无额外导出 help flags） |
| `usage` | **1.6.4 新增** | 显示账号配额使用情况 | `--json`、`--output-format (text\|json\|stream-json)` |

> 另注：`agy --help` 输出中还列有 `login`、`logout` 与 `help`（`cli-commands.json` 的 `subcommands` 对象共 `16` 个条目）。

---

## 3. 常用子命令语法示例

```sh
# 1) 查看配额与对话磁盘占用（1.6.4 新增）
agy usage --output-format json
agy conversations list --sort size --limit 20
agy conversations clean --older-than 30d --keep-recent 5 --dry-run

# 2) 管理共享本地 CLI Server 与 Agent View（1.6.4 新增）
agy server start
agy server status
agy agentview --needs-you

# 3) Print 模式流式 JSON 与 ACP stdio 模式
agy -p --input-format stream-json --output-format stream-json --json-schema schema.json
agy acp --stdio --process-per-session

# 4) 校验本地插件清单（含 URL / zip / marketplace.json）
agy plugin validate ./my-plugin --strict --json
```
