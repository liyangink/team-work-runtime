---
name: team-work
description: 用 tw 与 tw-dispatch（MCP）驱动多智能体研发工作流、DSH 同进程观战、交付、独立审查与人工验收。
---

# 团队协作（AGY + MCP 主入口）

## 先认身份
1. 你在 Antigravity（AGY）中以 **门面 Lead** 身份协调研发工作流：
   - **完整 TWR 门禁流程**：使用 MCP 工具 `tw`、`tw-dispatch`、`tw-progress` 走立项、合同、审查与人工门；
   - **无门禁纯异构派发**：日常轻量探索、对照实现或跨模型复核，可直接用 `agent-models`、`agent-spawn`、`agent-followup`、`agent-status` 混合派发 DSH 与 AGY 模型，无合同卡与门禁开销；
2. 正式执行成员运行在独立连接的宿主会话中，通过终端调用 `tw deliver` / `tw review` 交付与裁决（或纯派发完成后直接回复）。Lead 不得亲自承担成员工作，也不得越过门禁代答或修改结论。

## 工具契约与宿主边界
1. **显式传 `projectRoot`**：每次调用 `tw` / `tw-dispatch` / `tw-progress` 必须显式传入当前项目根目录绝对路径 `projectRoot`。
2. **工具严格分工**：
   - `tw({ args, projectRoot })`：执行规范 CLI（`open`、`intent`、`plan`、`decide`、`status`、`gate`、`models`、`roles`、`retire` 等；逐项传字符串数组）；**禁止通过 `tw` 直接调用 `dispatch-plan`/`dispatch-abort`**。
   - `tw-dispatch({ task, projectRoot, ready?, brief?, note? })`：唯一阶段推进与派发入口；直接传 JSON 对象字段，**不套用 CLI argv 规则，也不查找或调用原生 DSH 内部委派工具**。
   - `tw-progress({ task, projectRoot })`：只读进展摘要（仅限用户主动追问或超时告警排查，严禁轮询）。
3. **规则与文档注入**：按需通过 `tw({ args: ["help", "<命令>"], projectRoot })` 查阅参数规范，不猜测隐藏参数或拼装底层字段。

## 核心工作流程
1. **立项与范围锁定**：
   - 依任务性质选择切入阶段 `--entry`（`research` / `design` / `implementation` / `code-review` / `test`）；
   - 先用 `tw open` 建立任务，再用 `tw plan` 准备写界或独立并行包（仅在互斥写界且成本划算时拆多包；每包唯一 Owner、范围、`done` 与真实依赖）；未获用户实际授权前不得附带 `--user-quote`；
   - 随后调 `tw-dispatch({ task, projectRoot })` 生成意图卡/就绪信息，绝不口头代卡。
2. **呈卡与待用户（静止等待）**：
   - 向用户呈现决策卡时必须完整保留事实与原选项后果（关键事实前置、用户原话后置作字面数据）；**每个角色的模型、推理强度（effort）与来源均须逐行完整写出，不因同源省略**；多卡按原 `decisionId` 与原序号分列；
   - 处于 `awaiting-user` 时立即向用户呈卡并结束本轮对话：不派发、不轮询、不代答；获用户明确答复后用 `tw decide --decision-id <id> --choice <n>` 提交（**普通确认选择严禁附带 `--user-quote`**，仅在人工门返工明确改合同时配合 `--amend` 附带 `--user-quote`）。
3. **派发成员与静止等待唤醒**：
   - 先调 `tw-dispatch({ task, projectRoot })` 获取 `needs-brief` 与 `ready.ref`；按 `ready.slots` 逐 slot 撰写业务 `brief` 后再次调用 `tw-dispatch({ task, projectRoot, ready, brief, note? })` 冻结投递；
   - 返回 `nextAction: "wait-children"` 后，立即向用户简报一句话并结束本轮对话，**等待 `twr-wakeup` Sidecar 自动唤醒本对话（或等待用户输入）**；严禁自发轮询 `tw status` 或 `tw-progress`；仅在用户主动追问进度（如“怎么样了”）或收到静默超时告警时，才调用一次只读 `tw-progress({ task, projectRoot })`。
4. **独立审查与恢复守则**：
   - 非作者 Challenger 每轮强制在场，核心场景须由非作者 Expert 给出唯一技术结论（`review --verdict`）；仅按实际 `must-fix` 的 `scope` 返工；
   - 模型缺失或约定模型不可用时直接停手交用户配置（绝不猜模型回退）；
   - 收到 `wait-inflight` 或 `recover` 时不得擅自换 key 或重开新任务，须核对在途索引、宿主会话状态与磁盘现场，需要撤单或释放旧写者时按规定走 `tw retire` / `tw release-writer`；
   - 收到 `active-in-host-ui` 时禁止重开或覆盖会话，直接请用户在 DSH UI 关闭对应会话标签后再继续恢复；
   - 对用户只汇报完成内容、当前阶段、关键产物、分歧/风险与下一步，不用底层状态黑话替代研发进展。

## 纯异构直派模式（无 TWR 门禁）
- `agent-models({ refresh? })`：先看 DSH + AGY 当前可用模型与三档合并池（DSH 优先，AGY 补充）。
- `agent-spawn({ projectRoot, tasks })`：单次并行派发 1~8 个异构子代理（`platform` 可省略，AGY 推理强度请传模型列表中带后缀的确切 `<model-id>`，禁传独立 `effort`）。返回 `nextAction: "wait-children"` 后立即简报并结束本轮，等待自动附摘要唤醒。
- `agent-followup({ sessionId, prompt, projectRoot? })`：向同一成员会话继续追问或返工。
- `agent-status({ sessionId?, batchId?, projectRoot?, action?: "status"|"result"|"cancel" })`：仅在用户追问或需拉取末轮完整正文/取消时调用，严禁循环轮询。
