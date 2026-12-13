# team-work-runtime AGY 原生插件包

本目录打包了在 Antigravity（AGY）中以门面 Lead 身份驱动 `team-work-runtime`（TWR）所需的全部原生资产：

- `plugin.json`：AGY 插件清单；
- `mcp_config.json`：声明 `tw-mcp` Stdio MCP Server（暴露 `tw`、`tw-dispatch`、`tw-progress`、方向 A 直派 `agent-models`/`agent-spawn`/`agent-followup`/`agent-status` 以及 `tw-config-open` MCP App 全局配置中心）；
- `hooks.json` + `hooks/record-conv.mjs`：`PreToolUse` Hook 在 `tw-dispatch` 与 `agent-*` 调用前记录当前主对话 `conversationId`，并拦截无归属或越权成员工具调用；
- `sidecars/twr-wakeup/`：常驻 Unix Socket 唤醒服务 + `agy-rpc.sock` AGY 对话代理 + 右侧栏 `AUX_PANE` **「TWR 成员」** 跨波观战面板（动态加载 `sidecar_sdk`，按 `leadConversationId` 严格隔离；点击 AGY 或 DSH 成员均在面板内直接进入统一只读实时观战时间线，实时呈现下发指令、思考、工具调用与 Token 占用）；
- `skills/team-work/SKILL.md` & `skills/agent-dispatch/SKILL.md`：分别面向完整 TWR 工作流与轻量异构纯派发的协作技能契约。

---

## 前置准备

1. **安装或链接 CLI 与 MCP 入口**：在 `team-work-runtime` 仓库根目录执行 `npm link`（或全局安装），确保宿主 `PATH` 中可直接运行 `tw` 与 `tw-mcp`。
2. **启动并配置独立 DSH（`>=0.2.2-rc.5`）**：
   - 在当前使用的 DSH Profile 中启用通用基础设施插件 `dsh-plugin-acp-socket`（监听 `~/.dsh/acp-desktop.sock` 或 `acp-web.sock`）；
   - 启用 `team-work-dsh`（即 `team-work-runtime`）插件并在其设置页配置好三档模型 `tiers`（`junior` / `senior` / `expert`），并在 DSH Models 页配置有效默认模型；
   - 若约定模型或默认模型缺失，派发会严格报错拦截交由用户修正，绝不会静默猜测回退。

---

## 安装与启用插件

1. 将本 `agy/` 目录注册或复制到 AGY 插件目录（例如 `~/.gemini/config/plugins/team-work-runtime/`，确保无符号链接）。
2. 在 AGY Customizations 页面启用 **Team-Work Runtime** 插件，确认 MCP Servers 中 `tw-mcp` 已就绪。
   > 注：作为插件注册的 MCP 工具在宿主中可能被命名空间化为 `team-work-runtime` 前缀（Hook 已通过正则匹配自动兼容）。
3. **首次启用唤醒 Sidecar**：前往 AGY **Automations** 面板找到 **TWR 成员结项唤醒**（`twr-wakeup`）并手动开启（插件首次安装默认不会自动编辑用户配置强制开启 Sidecar）。

---

## 环境变量说明（均可选）

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `TWR_ACP_SOCKET` | 自动探测 `$DSH_HOME/acp-desktop.sock` → `acp-web.sock` | 显式指定 DSH Socket 插件监听路径 |
| `TWR_WAKE_SOCKET` | `~/.team-work/agy-wake.sock` | 覆盖 `tw-mcp` 与 `twr-wakeup` 间唤醒 Socket 路径 |
| `TWR_CONV_MAP_PATH` | `~/.team-work/agy-conv-map.json` | 覆盖 Hook 与 `tw-mcp` 共享的对话映射文件位置 |
| `TWR_STALL_MS` | `600000`（10 分钟） | 成员无事件更新触发静默看门狗告警的毫秒阈值 |
| `TWR_WAKE_AS_USER` | 未开启 | 设为 `1` 时 Sidecar 唤醒附加 `--as-user` 参数 |
| `TWR_LOG_DIR` / `TWR_LOG_LEVEL` | `~/.team-work/logs` / `info` | 全局轮转日志目录（单文件 5MB、保留 3 份）与级别（`off`/`info`/`debug`） |

---

## 排障与观测

- **实时观战与上下文**：在 AGY 右侧栏打开 **「TWR 成员」** 面板，点击任意 AGY 或 DSH 成员卡片即可在面板内只读实时观战思考过程、工具调用、流式正文与上下文 Token 占用；DSH 成员亦可同时在 DSH 客户端侧栏查看（避免切入接管引发 `active-in-host-ui` 恢复保护）；
- **全局排障日志**：查看 `~/.team-work/logs/tw-mcp.jsonl` 与 `~/.team-work/logs/agy-wakeup.jsonl`（全量脱敏，绝不写入任何业务仓库目录）；
- **外置对账索引**：`~/.team-work/mcp-inflight.json` 仅作跨重启在途追踪辅助，唯一权威状态仍在项目根 `.team-work/`。
