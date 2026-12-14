---
name: agent-dispatch
description: 当需要临时并行派发多模型只读探索、独立代码审查对照、多视角讨论或追问直派会话（不建 TWR 正式包任务）时使用。通过 agent-models / agent-spawn / agent-followup / agent-status 四工具执行。
---

# 异构自由探索与直派指南（v4）

本指南仅适用于**轻量直派与并行只读辅助（`mode: "direct"`）**；如需写入隔离租约、包依赖拓扑与非作者强制门禁，请改用 `team-work` 技能的 `tw-unit` 与 `tw-dispatch`。

## 核心工具（4 个）

1. **`agent-models({ refresh? })`**：获取当前 AGY 与 DSH 在线可用模型及推荐工位路由（`stations`）。
2. **`agent-spawn({ projectRoot?, station?, tasks })`**：
   - 为每个只读辅助任务指定清晰的 `prompt` 与 `title`；
   - 通过 `station`（如 `"scout"` / `"reviewer"` / `"architect"`，**注意：`tier` 参数已在 v4 废除**）或显式 `model`（如 `"dsh-provider/model@effort"` 或 `"agy/claude-..."`）指定模型；
   - 多成员任务同批放飞并行执行，放飞后**立即结束本轮等待唤醒**。
3. **`agent-followup({ sessionId, prompt, projectRoot? })`**：对既往 `direct` 会话原地追加追问；**严禁向受 `tw-dispatch` 托管的 `mode: "managed"` 会话发起追问（系统将 Fail-Closed 拦截并报 `MANAGED_SESSION_FORBIDDEN`）**。
4. **`agent-status({ batchId | sessionId, action: "status" | "result" | "cancel", projectRoot? })`**：
   - 仅在收到 `agent-batch-settled` 唤醒后调用一次 `action: "result"` 拉取最终回复；
   - **严禁循环轮询 `action: "status"`**；需要中止失控探索时可传 `action: "cancel"`。
