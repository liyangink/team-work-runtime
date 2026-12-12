---
name: agent-dispatch
description: 当用户要求派发 DSH、AGY 或指定异构模型/子代理执行任务、代码审查、多模型对照、查子代理结果或追问已派发成员，且未显式启用完整 TWR 门禁流程时使用。仅调用 agent-models / agent-spawn / agent-followup / agent-status，零合同卡与门禁开销。
---

# 异构子代理直派（无 TWR 门禁）

仅用 `agent-models`、`agent-spawn`、`agent-followup`、`agent-status` 四个 MCP 工具协调子代理，**不初始化任务目录，不走 TWR 合同、波次或人工门**。

1. **先查再配对**：调用 `agent-models({})` 读取当前 DSH 与 AGY 实时可用模型及三档池；按用户点名的平台或模型关键词精确匹配真实 `<provider>/<model>` 或 `<model-id>`（找不到或不可用立即停手报错，绝不静默换模）。
2. **明确参数派发**：调用 `agent-spawn({ projectRoot, tasks })` 单派或并行派发：
   - `DSH` 成员支持可选 `effort`；
   - `AGY` 成员**禁止传独立 `effort`**，需在模型列表中选带强度后缀的精确 `<model-id>`。
3. **等唤醒不轮询**：返回 `nextAction: "wait-children"` 后，向用户简报一句话（已派出的模型与目标）并立即结束本轮，等待自动附末轮摘要唤醒。
4. **按需查改续聊**：仅在用户追问、需要取完整答复或取消时调 `agent-status`；在同一成员原会话继续追问或返工调 `agent-followup`。
