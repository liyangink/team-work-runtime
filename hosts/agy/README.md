# Team-Work Runtime AGY 宿主集成指南

本目录是 Team-Work Runtime v4 针对 Antigravity (AGY) 宿主的原生配套插件包，包含：

1. `mcp_config.json`：声明挂载 `tw-mcp` 标准 Stdio MCP Server（暴露精简 10 工具，零传统 CLI 控制面）。
2. `hooks.json` & `hooks/record-conv.mjs`：PreToolUse 守卫与调用绑定，防止执行成员递归派发并建立 `(projectRoot, taskId) -> conversationId` 唤醒路由。
3. `sidecars/twr-wakeup/`：常驻守护进程与右侧成员观战面板，承接 `agy/create_session`（含 `createOnly: true` 预先建立空白会话绑定）、`agy/send_turn`、`agy/session_status` 及 v4 唤醒事件转发。
4. `skills/`：提供 Lead 专用的 `team-work` 与 `agent-dispatch` 协作工作法。

## 配置文件说明

AGY 侧工位花名册与运行时设置统一存储在用户目录 `~/.team-work/agy-stations.json`（可通过环境变量 `TWR_AGY_STATIONS_PATH` 覆盖），仅保存 `provider: "agy"` 且不携带独立 `effort` 字段的模型配置。可用 `tw-config-open` 打开配置中心图形界面进行可视化编辑与对照。
