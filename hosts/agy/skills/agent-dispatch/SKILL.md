---
name: agent-dispatch
description: 当需要临时并行派发多模型只读探索、独立代码审查对照、多视角讨论或追问直派会话（不建 TWR 正式包任务）时使用。通过 tw-board(refresh?) 查询模型，再由 agent-dispatch / agent-status 两工具执行。
---

# 异构自由探索与直派指南（v4）

本指南仅适用于**轻量直派与并行只读辅助（`mode: "direct"`）**；如需写入隔离租约、包依赖拓扑与非作者强制门禁，请改用 `team-work` 技能的 `tw-unit` 与 `tw-dispatch`。

## 核心工具（2 个 + 看板查模型）

1. **`tw-board({ refresh? })`**：获取当前 AGY 与 DSH 在线可用模型及推荐工位路由（`stations`）；传 `refresh: true` 强刷缓存。
2. **`agent-dispatch`（统一控制入口，`action: "spawn" | "followup" | "cancel"`）**：
   - `action: "spawn"`：单任务**优先用顶层扁平参数**（`prompt`、`title`、`station` 或 `model`）；并发多个时再传 `tasks` 数组（最多 8 个）。通过 `station`（如 `"scout"` / `"reviewer"` / `"architect"`，**`tier` 已废除**）或精确 `"provider/model[@effort]"` 选模，放飞后**立即停止等待唤醒**。
   - `action: "followup"`：传 `sessionId`/`sessionKey` 与 `prompt` 对既往 `direct` 会话追问（**严禁介入 `tw-dispatch` 托管会话，系统将拦截 `MANAGED_SESSION_FORBIDDEN`**）。
   - `action: "cancel"`：传 `batchId` 或 `sessionId`/`sessionKey` 中止探索。
3. **`agent-status`（纯只读查询，`action: "status" | "result"`）**：
   - 仅在收到 `agent-batch-settled` 唤醒后调用一次 `action: "result"` 拉取最终回复；**严禁循环轮询 `action: "status"`**。

## 常用调用样例

- 扁平单任务派发：`agent-dispatch({ "action": "spawn", "station": "scout", "title": "查锁逻辑", "prompt": "只读检查..." })`
- 追问已有直派会话：`agent-dispatch({ "action": "followup", "sessionKey": "dsh:xxx", "prompt": "补充核对..." })`
- 唤醒后拉取完整结果：`agent-status({ "batchId": "batch-xxx", "action": "result" })`
