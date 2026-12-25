# Team-Work Runtime AGY 宿主集成指南

本目录是 Team-Work Runtime v4 针对 Antigravity (AGY) 宿主的原生配套插件包，包含：

1. [`mcp_config.json`](mcp_config.json)：仓库内的命令模板；运行 [`install.mjs`](install.mjs) 时会在目标插件目录生成自包含 `mcp_config.json`（直接使用当前 Node 与包内 `bin/tw-mcp.mjs --host agy`），无需全局安装 `tw-mcp`，由通用 Stdio MCP Server 暴露 8 个工具，AGY 差异经 [`mcp-adapter.mjs`](mcp-adapter.mjs) 注入。
2. `hooks.json` & `hooks/record-conv.mjs`：PreToolUse 守卫与调用绑定，防止执行成员递归派发并建立 `(projectRoot, taskId) -> conversationId` 唤醒路由。
3. `sidecars/twr-wakeup/`：常驻守护进程与右侧成员观战面板，承接 `agy/create_session`、`agy/send_turn`、`agy/session_status` 及 v4 唤醒事件转发。
4. `skills/`：仅包含 AGY 专属的 [`agent-dispatch`](skills/agent-dispatch/SKILL.md)；主 Skill 复用仓库根的 [`team-work`](../../skills/team-work/SKILL.md)。

## 安装与升级

- **一键安装 / 升级（推荐，无需 npm 全局安装）**：运行 `curl -fsSL https://raw.githubusercontent.com/liyangink/team-work-runtime/main/hosts/agy/install.sh | bash`，由 [`install.sh`](install.sh) 将源码同步到 `~/.team-work/runtime` 后调用 [`install.mjs`](install.mjs)（支持 `--repo`、`--ref`、`--runtime-dir`、`--target` 与对应环境变量）。
- **本地源码挂载（开发调试）**：从仓库根目录运行 `node hosts/agy/install.mjs`（支持 `--target <dir>` 与 `--node <path>`）。

[`install.mjs`](install.mjs) 会在 `~/.gemini/config/plugins/team-work-runtime` 创建 4 处受管软链（`plugin.json`、`hooks.json`、`hooks`、`sidecars`）、2 处受管实体技能目录拷贝（`skills/team-work`、`skills/agent-dispatch`），并原子写入受管自包含 `mcp_config.json`。技能入口与参考资料位于插件自身的 `skills/` 内，不再沿软链读取工作区外的源码。

重跑安装会刷新链接与配置、同步技能文件并删除源目录已移除的文件。旧插件目录、技能目录和配置软链（含悬空链接）会升级为对应的实体目录或文件。实体技能目录用 `.twr-managed-skill.json` 标记；受管位已有非受管文件或目录时拒绝覆盖，其它自建内容不受影响。

## 配置文件说明

AGY 侧工位花名册与运行时设置统一存储在用户目录 `~/.team-work/agy-stations.json`（可通过环境变量 `TWR_AGY_STATIONS_PATH` 覆盖），仅保存 `provider: "agy"` 且不携带独立 `effort` 字段的模型配置。可在 Antigravity 客户端左侧边栏点击 **`TWR 配置`** 打开全局配置中心图形界面进行可视化编辑与对照。
