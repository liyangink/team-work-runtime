# twr 死门修复方案（design，r3）

任务：twr-dead-gate-fix · 阶段：design · 角色：owner · 轮次：3 · 波：wv12

> 本方案是需求、范围与实现方向的人工批准基线。引用行号均基于 HEAD `705477f` 实际读取的源码；标为"拟议/伪代码"的部分尚未实现。r3 按 Challenger 复审四条 must-fix 逐条源码核验后修订（全部成立，无反驳项）：F3 把 `pending` 改为任务锁内的**准入屏障**（重验写者安全后才落盘，落盘后无中间 await 直接调宿主）、拆分预检与创建、修正冷/活等待分流；F1/F5 删除开单时的协议标记，改为**第一次记账时校验无映射并标 start**，自动结清与作废排除同源、观察/身份未知不再视为安全记录；F2/F3 新增 `writer-activity` **失效锚**，登记与消费都要求核实时间晚于该会话最后一次已知活动与显式撤销；F4 对因有效解除被排除的续派身份提供 `expectedAgentIdReleased` → 确定性 ID 全量重建，不再死门。调研依据：[research-report.md](<../.team-work/archive/twr-dead-gate-fix/artifacts/.team-work/tasks/twr-dead-gate-fix/artifacts/research/research-report.md>)（r3）。

> **最终实施口径：精简可维护版**。§0–§10 保留 r3 原方案及早期论证供追溯；现行命令、事件、锁和验收以 [§11](#11-定稿修订与实施收口精简可维护版) 为准，不再执行此前的完整投递记账与时间窗方案。

## 0. 结论与推荐方向

两个缺陷都在 runtime 的事实层：journal 没有任何事件能表达"该派单是否进入过宿主投递入口"，也没有任何事件能表达"某作废派单的旧写者已被用户核实不会写"。推荐方向是**只增事件、不改开单在宿主之前的原则、不改锁序、不持任务锁等宿主**：

1. **投递记账 + 准入屏障 + 首派自动结清。** tw-dispatch 对每次处理无论在哪一步退出都记 `dispatch-attempt`；其中 `pending` 是**准入屏障**——由 CLI 在任务锁内重验写者安全、key 资格与状态机后才落盘，tw-dispatch 收到 ok 后不再有任何 await 直接调宿主。首派 produce 派单若从第一次记账起全部记录都是"未投递"类且含 `precheck-failed`，runtime 同锁追加 `dispatch-aborted`。用户场景（模型未注册 → 子会话物理未创建 → 任务卡在在途波）由此消失。
2. **开单前写者检查。** dispatch-plan 在 Owner 波开单前检查旧写者冲突，命中不开单、返回带恢复指引的 stop 卡；不再产生"开了单却被拦"的波。
3. **仅 Lead 的 `tw release-writer`。** 绑定旧派单 key、映射会话身份、核实时间与覆盖范围；登记与消费都要求核实时间晚于该会话最后一次已知活动（`writer-activity` 锚）与显式撤销；锁内同源匹配当前映射与派单范围；只对同一有效事实幂等；24h 有效期从核实时间起算；`--revoke` 显式失效。因有效解除被排除的续派身份走确定性 ID 全量重建，不唤醒旧会话也不死门。

代价：runtime 侧改 4 个既有文件（waves/cli/intake；derive 不改），绑定层改 2 个（tw-dispatch/subagent-session），新增 5 类 journal 事件与 2 个 CLI 命令，补约 40 个测试用例并调整 2 个既有用例；同步 5 份文档与清单。不改"先登记后创建"与确定性 ID，不改波串行守卫，不改 retire 保留映射，不改独立评审与人工门。

## 1. 范围、依据与边界

### 1.1 依据

- 用户原话：两个机制缺陷叠加把任务锁死——创建前校验失败却提前登记在途；作废后同路径缺少安全解除通道。
- 已批准方案 [confirmation-card-layout-plan.md §5.1](<confirmation-card-layout-plan.md#L291-L295>)：遗留缺口单独立项；先查证宿主能提供哪类可靠停写或撤权证据，再设计按旧派单身份及重叠范围绑定、锁内重验、可追溯的解除入口；至少验证证据有效时同路径可重派，无证据、证据过期或停写/投递并发时仍阻断；不把包恢复卡当撤权通道。
- 调研报告 r3：定位、复现、证明单次 A 档失败不是"整个派单无写者"的证明。

### 1.2 宿主能力事实及其对设计的影响

以下事实由派单调研输入给出（Lead 已基于宿主源码查证），本方案按此设计，不另行假设宿主行为：

| 宿主事实 | 对本方案的约束 |
| --- | --- |
| `llm.resolveCallConfig` 与 subagents 能力检查均在 `startActivation` 之前完成且无会话副作用 | A 档错误码可被信任为"本次调用未进入创建入口"；预检可拆为无副作用阶段放在准入之前 |
| `subagents.interrupt` 仅发取消信号并保留收件箱与子代；`sendMessage/prompt` 可冷唤醒 | "已停写"不是永久状态：解除须绑定核实时间并晚于已知活动；released 会话不得被 TWR 续派回溯唤醒 |
| DSH 无永久停写或撤权原语 | 不存在机器可核验的"已撤权"；人工核实只能是 caller-reported |
| `agents.get(id).status` 仅反映当前进程瞬态 | 不能作为证据；事实源只在 journal |

### 1.3 不在范围

- 当前会话某模型是否可用属于宿主允许列表不热刷新的规则，不是缺陷判断依据。
- 不修改 `docs/prompt-injection-optimization-plan.md`；不发布；不改本机全局宿主配置。
- 不新增全局权限体系（§3.1.2 信任边界）。
- 不为历史死锁任务（修复前已 retire、无记账）提供机器出口。
- 不新增停止运行中会话的能力；准入后发生的撤销按 §3.2.4 处置，不承诺无竞态。
- **终端手工派发不登记映射**（规程 [cli.mjs:5071-5073](<../runtime-v3/cli.mjs#L5071-L5073>) 要求 agent-map）的事实 runtime 无法观测，不在防御范围；方案只保证"有映射即历史不明"。
- 调研报告列出的 10 个既有 docs 文件清单缺口不在本任务处理。

## 2. 现状（源码事实，已核对）

### 2.1 派发序列与投递入口

| 步骤 | 位置 | 事实 |
| --- | --- | --- |
| ① 开单 | [cli.mjs:2483](<../runtime-v3/cli.mjs#L2483>)、[2415](<../runtime-v3/cli.mjs#L2415>)、[2500](<../runtime-v3/cli.mjs#L2500>) | 任务锁内追加 `dispatched`；Owner 波开单**不检查**旧写者冲突，冲突只在导出时投影（[5036](<../runtime-v3/cli.mjs#L5036>)）。终端 dispatch-plan 与 tw-dispatch 共用此入口 |
| ② `tw run` | [cli.mjs:2053-2069](<../runtime-v3/cli.mjs#L2053-L2069>) | **无锁只读快照**（[2048-2052](<../runtime-v3/cli.mjs#L2048-L2052>) 注释明示） |
| ③ 投递锁内对账 | [tw-dispatch.js:290-324](<../dsh/tw-dispatch.js#L290-L324>) | 持 key 锁 → `tw run` 快照 → 各项检查；[318-320](<../dsh/tw-dispatch.js#L318-L320>) 前置拦截 `writerSafety` |
| ④ 观察与分流 | [326-339](<../dsh/tw-dispatch.js#L326-L339>) | `observe(id)`：foreign/unknown 报错；live/ours 分流；none 走创建。注释明示"none 仅是当前观察" |
| ⑤ 登记映射 | [349-354](<../dsh/tw-dispatch.js#L349-L354>) | `ensureMapping` → `agent-map`（[cli.mjs:4788-4814](<../runtime-v3/cli.mjs#L4788-L4814>)，任务锁，**不检查 writerSafety**） |
| ⑥ 登记后重验 | [377-393](<../dsh/tw-dispatch.js#L377-L393>) | `confirmCurrent`：再读无锁 `tw run` + agent-map CAS；[386](<../dsh/tw-dispatch.js#L386>) 再拦 `writerSafety`。之后仍有 observe/readReceipt 多个 await |
| ⑦ 活会话等待 | [395-404](<../dsh/tw-dispatch.js#L395-L404>)、[360-367](<../dsh/tw-dispatch.js#L360-L367>) | **仅 live** 且已收本轮正文 → `wait`；live 未收单但旧轮活动可达 → `wait-prior-turn`。无副作用 |
| ⑧ 冷会话续投 | [405-433](<../dsh/tw-dispatch.js#L405-L433>) | **ours 一律投递**：ensureMapping → confirmCurrent → observe → readReceipt → `followupChild`（[424-425](<../dsh/tw-dispatch.js#L424-L425>)），即使已收单也发提醒 |
| ⑨ 创建 | [445-446](<../dsh/tw-dispatch.js#L445-L446>) → [subagent-session.js:139-206](<../dsh/subagent-session.js#L139-L206>) | 内部 [147](<../dsh/subagent-session.js#L147>) 对账、[171](<../dsh/subagent-session.js#L171>) `resolveCallConfig`、能力检查均为 await 且无副作用，全在 [190](<../dsh/subagent-session.js#L190>) `startActivation` 之前；A 档 [142-180](<../dsh/subagent-session.js#L142-L180>)；[194](<../dsh/subagent-session.js#L194>) START_FAILED；[195](<../dsh/subagent-session.js#L195>) 返回不同 childId |
| ⑩ 失败处理 | [447-449](<../dsh/tw-dispatch.js#L447-L449>)、[459-461](<../dsh/tw-dispatch.js#L459-L461>) | 只返回错误卡，不回写；`hostAttempted` 局部变量（[288](<../dsh/tw-dispatch.js#L288>)） |

在途判定只看 journal 与报告：[`inflightBatch`](<../runtime-v3/waves.mjs#L331-L341>)；守卫 [derive.mjs:652-665](<../runtime-v3/derive.mjs#L652-L665>)。journal 事件集合（[charter §5.1](<runtime-v3-charter.md#L150>)）无投递结果类事件。`tw` 工具原样透传 CLI（[tw-tool.js:77-79](<../dsh/tw-tool.js#L77-L79>)），与 `agent-map` 同样无调用方身份校验。

### 2.2 作废、写者安全守卫与续派回溯

- [`cmdRetire`](<../runtime-v3/cli.mjs#L3690-L3726>)：key 锁字典序 → 任务锁；只追加 `dispatch-superseded`；保留映射（[3719](<../runtime-v3/cli.mjs#L3719>)）；"已结波"只取报告 key（[3713-3717](<../runtime-v3/cli.mjs#L3713-L3717>)）。
- [`writerSafetyOf`](<../runtime-v3/cli.mjs#L477-L498>)：作废波 Owner 派单 ∩ 路径重叠 → `conflicts`；范围未知保守阻断；`mappingStatus` 只标注。
- 消费点：新波导出 [5036](<../runtime-v3/cli.mjs#L5036>)、在途重建 [552](<../runtime-v3/cli.mjs#L552>)、实质合同守卫 [880](<../runtime-v3/cli.mjs#L880>)（`registry=null`）；retire 回执 [3711](<../runtime-v3/cli.mjs#L3711>)、[3723](<../runtime-v3/cli.mjs#L3723>)。
- [`continuationPrevKey`](<../runtime-v3/cli.mjs#L429-L446>)：倒序找同角色同包、跳过 superseded、取有映射的 key——会沿更早已报告 key 回溯到旧会话；找不到时导出 `expectedAgentIdMissing`（[5047-5048](<../runtime-v3/cli.mjs#L5047-L5048>)），tw-dispatch [307](<../dsh/tw-dispatch.js#L307>)、[317](<../dsh/tw-dispatch.js#L317>) 拒绝；[333-339](<../dsh/tw-dispatch.js#L333-L339>) 的 fresh_rebuilt 只在**已知** expectedAgentId 且 observe none 时进入。
- [`readRegistry`](<../runtime-v3/cli.mjs#L620-L634>)：映射缺失/损坏为未知。
- 既有测试钉死"无停写证明就拦"：[dsh-dispatch.test.mjs:2112-2122](<../tests/dsh-dispatch.test.mjs#L2112-L2122>)、[2253-2262](<../tests/dsh-dispatch.test.mjs#L2253-L2262>)。

### 2.3 交付入口与返工波形态

- `registerDelivery` 只取任务锁（[intake.mjs:219](<../runtime-v3/intake.mjs#L219>)）；superseded key 拒绝且**不登记任何事实**（[284-286](<../runtime-v3/intake.mjs#L284-L286>)）；未作废旧 key 异内容重交被允许（[287](<../runtime-v3/intake.mjs#L287>)）；review 同款拒绝 [524-525](<../runtime-v3/intake.mjs#L524-L525>)。
- 人工门返工覆盖波 `respondWave` 固定 `continuation: true`（[derive.mjs:577-581](<../runtime-v3/derive.mjs#L577-L581>)）；绑定波 retire 后仍构造同款 respond（[591-594](<../runtime-v3/derive.mjs#L591-L594>)）。

### 2.4 锁语义

- `withOwnerLock` 独占创建锁文件，最多等待约 2 秒抛 `LOCK_UNAVAILABLE`；只回收死进程孤儿锁；无重入（[transactions.mjs:95-130](<../runtime-v3/persistence/transactions.mjs#L95-L130>)）。
- tw-dispatch 持 key 锁期间经子进程调 CLI；撤销（intake）只取任务锁，与 key 锁不互斥。由 tw-dispatch 发起的记账必须走只取任务锁的命令。

## 3. 修复方案

### 3.1 缺陷 1：投递记账、准入屏障与首派自动结清

**目标**：runtime 能从 journal 可核验地判断"该派单从第一次记账起从未进入任何投递入口"，据此结清；历史不明、悬挂、不确定尝试、观察到会话、身份未知一律保持阻断。

#### 3.1.1 新事件

- `dispatch-attempt {key, waveId, outcome, start?, attemptId?, code?, returnedSessionId?}`：
  - `outcome` 七类。**安全（未投递且身份确定）**：`precheck-failed`（A 档预检失败）、`not-delivered`（投递前其他退出）。**不安全·未投递**：`session-observed`（observe 或预检对账看到 live/ours/foreign，或 A′ 对账类错误码）、`identity-unknown`（observe unknown、registeredUnresolved、expectedAgentIdMissing、映射 CAS 失败）。**投递相关**：`pending`（准入，见 3.1.2）、`delivered`（投递成功：创建成功或续投成功）、`uncertain`（投递后不确定：START_FAILED、ID_MISMATCH、回执不确定；`returnedSessionId` 在此记录）。
  - `start: true`：该 key 的**第一条** attempt 必须带，且 runtime 校验当时 `mappings[key]` 不存在（§3.1.2）。
  - `attemptId`：每次投递随机生成；`pending` 与其 `delivered`/`uncertain` 同 ID。
- `dispatch-aborted {key, waveId, reason, evidence: [seq, …]}`：引用该 key 全部 attempt 事件 seq，可重放（P1）。

#### 3.1.2 新命令（绑定层内部）：记账即准入

```
tw dispatch-attempt --task <n> --key <k> --outcome <枚举> [--start] [--attempt-id <id>] [--code <错误码>] [--returned-session-id <id>]
```

- **只取任务锁**；锁超时（`LOCK_UNAVAILABLE`）返回失败，调用方按 not-delivered 处理并提示重试，不持锁等宿主。
- **信任边界**（与 `agent-map` 同款）：runtime 信任调用方是持锁绑定层，不验证调用方身份；`tw` 工具透传与可透传 `agent-map` 是同一风险级别。本方案不新增权限体系；但记账**不解除任何冲突**，自动结清只对"从 start 起全部安全"的首派生效，普通 CLI 自报一条 `precheck-failed` 不能单独构成未创建证明。
- 锁内重验与状态机：
  - key 须是本任务派单；未作废；无报告。违反拒绝 `ATTEMPT_KEY_UNKNOWN` / `ATTEMPT_KEY_SUPERSEDED` / `ATTEMPT_KEY_REPORTED`。
  - **第一条记录**（该 key 尚无 attempt）：必须 `--start`，且 `mappings[key]` 不存在；否则拒绝 `ATTEMPT_PROTOCOL_NOT_STARTED`（"该派单已有映射或曾由其他通道投递，历史不明"）。第一条不得为 `pending`/`delivered`/`uncertain`。
  - `pending`（**准入屏障**）：当且仅当最后一条不是 `pending` 且未结清，**且**对该 key 调 `writerSafetyOf(task, registry, d.writable, null, {now})` 不 `required`，**且** `d` 仍是当前在途条目；任一不满足拒绝 `ATTEMPT_PENDING_DANGLING` / `ATTEMPT_KEY_ABORTED` / `ATTEMPT_WRITER_SAFETY_UNKNOWN` / `ATTEMPT_NOT_INFLIGHT`，**不落盘**。通过则落盘并返回 ok——调用方此后不得再有 await，直接调宿主。
  - `delivered` / `uncertain`：当且仅当最后一条是 `pending` 且 `attemptId` 相同（错配拒绝 `ATTEMPT_ID_MISMATCH`）；同 ID 重复同一结果幂等。
  - 其余 outcome：当且仅当最后一条不是 `pending`；同 outcome 连续重复幂等。
  - 已结清 key 再记同一 `precheck-failed`（同 attemptId）幂等返回 `{aborted: true, idempotent: true}`；其他 outcome 拒绝 `ATTEMPT_KEY_ABORTED`。
- **自动结清**（与 `precheck-failed` / `not-delivered` 同锁同批追加）。条件全部满足：
  1. `dispatched` 的 `continuation === false` 且无 `causeDecisionId`（首派 produce）；
  2. attempt 历史非空、第一条带 `start`、全部 outcome ∈ {precheck-failed, not-delivered}、至少一条 `precheck-failed`、无悬挂/投递类/不安全类记录；
  3. 无报告、未作废、未结清。
- 回执：`{ok, task, key, outcome, idempotent, aborted, callerReported: true, reason?}`。

#### 3.1.3 绑定层改动（tw-dispatch.js / subagent-session.js）——全部入口覆盖

- **拆分** `createDirectedSubagent` 为两个导出：`precheckDirectedSubagent`（[139-180](<../dsh/subagent-session.js#L139-L180>)：输入校验、对账、ModelRef、`resolveCallConfig`、能力检查；无副作用）与 `startDirectedSubagent`（[181-206](<../dsh/subagent-session.js#L181-L206>)：`startActivation` + flush）。原函数保留为两者顺序组合（兼容既有调用与测试）。
- `PRECHECK_FAILURE_CODES` 从 subagent-session.js 导出（A 档：`TW_SUB_INPUT_INVALID`、`TW_SUB_MODEL_REF_INVALID`、`TW_SUB_TARGET_INVALID`、`TW_SUB_LLM_UNAVAILABLE`、`TW_SUB_EXPLICIT_SELECTION_MISMATCH`、`TW_SUB_SUBAGENTS_UNAVAILABLE`、`TW_SUB_PROVIDER_MISSING`、`TW_SUB_PROVIDER_NOT_CONTINUABLE`、`TW_SUB_MODEL_INVALID`）；A′ 对账类（`TW_SUB_SESSION_UNKNOWN`、`TW_SUB_TAKEOVER_CONFLICT`、`TW_SUB_SESSION_EXISTS`、`TW_SUB_CREATE_UNPROVEN`）映射为 `session-observed`。

拟议流程（伪代码）：

```
// 贯穿规则：reconcileItem 内每个 return errorCard(...) 之前都先记 attempt（幂等），按退出原因选 outcome：
//   observe/precheck 看到 live|ours|foreign 或 A′ 码 → session-observed
//   observe unknown / registeredUnresolved / expectedAgentIdMissing / 映射 CAS 失败 → identity-unknown
//   其他任何投递前退出（含 writerSafety 拦截、STATE_CHANGED、PROMPT_*）→ not-delivered
// 记账本身的 CLI 调用失败 → 返回错误卡，不进入任何投递路径（"记账失败不投递"）。
// 第一条记录自动带 --start；若 runtime 拒 PROTOCOL_NOT_STARTED → 返回错误卡并保持阻断。

// 活会话（无副作用，不经准入）：
//   live + 已收本轮正文 → wait；live + 未收单但旧轮活动可达 → wait-prior-turn

// 冷会话续投（投递）与创建（投递）：所有 await（ensureMapping、confirmCurrent、observe、readReceipt、precheck）完成后：
const attemptId = randomUUID()
const admitted = await runTw(["dispatch-attempt", "--task", task, "--key", key, "--outcome", "pending", "--attempt-id", attemptId])
if (admitted?.ok !== true) return errorCard("TW_DISPATCH_NOT_ADMITTED", "投递准入未通过（" + admitted.code + "），未投递；" + admitted.message)
hostAttempted = true
// 紧接着、无中间 await：
const result = isCreate ? await startDirectedSubagent(...) : await followupChild(...)
const outcome = result?.ok === true ? "delivered" : "uncertain"
await runTw(["dispatch-attempt", "--task", task, "--key", key, "--outcome", outcome, "--attempt-id", attemptId,
  "--code", result?.code ?? "", ...(result?.returnedSessionId ? ["--returned-session-id", result.returnedSessionId] : [])])
// 创建路径：若 recorded.aborted（仅 precheck-failed 时可能，pending 后不会）…
// 实际上 aborted 只在 precheck-failed 落盘时发生：precheck A 档 → 记 precheck-failed → 若回执 aborted →
// 返回 "该派单已结清（从未创建子会话），修正模型配置后重新推进即以新模型开新波"。
```

- [318-320](<../dsh/tw-dispatch.js#L318-L320>) 的前置拦截改为"读入快照、若 required 则直接记 not-delivered 并退出"（快速失败，不进入 precheck）；[386](<../dsh/tw-dispatch.js#L386>) 保留为快速失败；**权威准入在 `pending`**。
- 工具描述同步。

#### 3.1.4 runtime 消费点改动

| 消费点 | 改动 | 语义 |
| --- | --- | --- |
| `waves.mjs` 新增 `abortedKeys(journal)`、`attemptHistoryOf(journal, key)`、`undeliveredProofOf(journal, key, dispatch)` | 纯函数：aborted 集合；按 key 聚合并校验 attemptId 配对；`undeliveredProofOf` 与自动结清条件 1–2 同源（仅不要求"至少一条 precheck-failed"） | 自动结清与作废排除共用同一判定 |
| `waves.mjs` `inflightBatch` | `openKeys` 同时排除 aborted | 结清派单不再使波在途 |
| `cli.mjs` `continuationPrevKey` | 跳过 aborted key；对映射到 released 会话的 key 返回排除信息（§3.2.3）而非静默跳过 | 结清或已核实停写的会话不被续派继承，且不死门 |
| `cli.mjs` `writerSafetyOf` | 跳过 aborted key；对 superseded key 若 `undeliveredProofOf` 成立则记入 `undelivered` 不计冲突 | 作废的、有完整未投递证明的首派不再制造冲突 |
| `cli.mjs` `cmdAgentMap` | 对 aborted key 拒绝 | 不再登记或覆盖 |
| `cli.mjs` `cmdRetire` 已结判定 | `settled` 并入 aborted | 全部结清的波 retire 拒绝 |
| `intake.mjs` deliver/review | 对 aborted key 拒绝 | 迟到报告不进入评审链 |

不改：`reworkBinding`（只处理 `causeDecisionId` 派单，respond 永不自动结清）、`deliverBaselines`、`projectRounds`、`humanReworkRounds`、`artifactProjectionSeq`。

#### 3.1.5 可达边界（明确口径）

- **自动结清与作废排除仅限首派 produce 派单**。respond / 续派派单（`continuation: true`，[derive.mjs:579](<../runtime-v3/derive.mjs#L579>)）即使全部 not-delivered 也不排除——其 expectedAgentId 对应的旧会话可能存在，冲突由该旧会话的 key 自身承载。
- **历史不明**：第一条记录被拒（已有映射）、或无任何记录（终端开单后从未经绑定层）→ 不结清、不排除。
- **观察/身份未知**：`session-observed` / `identity-unknown` 永久剥夺该 key 的结清资格。
- 多包首派部分结清：其余 key 不受影响；波结后 `nextWave` 按"该包无 delivered 报告"重派。实施验证不重派已成功包。

### 3.2 缺陷 2：作废写者安全解除

**目标**：为已作废 Owner 派单提供绑定身份、核实时间、覆盖范围、可追溯、锁内同源匹配、晚于已知活动的人工核实通道。

#### 3.2.1 新事件

- `writer-released {key, waveId, sessionId, scope, verifiedAt, evidence: {kind, method, quote}, reason, callerReported: true}`。`sessionId` 取当前映射；`scope` 由 runtime 从该 key `dispatched.writable` 推导。
- `writer-activity {key?, sessionId, kind, at}`：**失效锚**。`kind ∈ {late-report-rejected, alias-report-accepted}`。由 intake 追加（§3.2.3），无论当时是否有有效 release。
- `writer-release-revoked {key, sessionId, reason, by: "lead"}`：仅 `--revoke` 产生；迟到报告不再用 revoked 而用 `writer-activity`。

#### 3.2.2 新命令（仅 Lead）

```
tw release-writer --task <n> --key <旧派单key> --evidence verified-stopped --verified-at <ISO8601> --method <核实方式> --quote <用户原话> --reason <说明>
tw release-writer --task <n> --key <旧派单key> --revoke --reason <说明>
```

- **锁序按 retire**：key 锁 → 任务锁。登记时锁内重验：
  1. key 存在、`role === owner`、属于已作废波：`RELEASE_KEY_UNKNOWN` / `RELEASE_KEY_NOT_OWNER` / `RELEASE_KEY_NOT_RETIRED`。
  2. 映射可核验：`agents.json` 可读且 `mappings[key]` 非空：`RELEASE_SESSION_UNRESOLVED`。若该 key 任一 attempt 带 `returnedSessionId` 且 ≠ 当前映射：同码。
  3. 该 sessionId 未被任何**未结**派单复用：`RELEASE_SESSION_IN_USE`。
  4. `--verified-at` 有效、不晚于当前、距当前不超过 TTL：`RELEASE_EVIDENCE_EXPIRED`；`--method` / `--quote` / `--reason` 非空：`RELEASE_EVIDENCE_INCOMPLETE`。
  5. **因果重验**：`verifiedAt` 必须晚于该 sessionId 的最后一次 `writer-activity.at` 与最后一次 `writer-release-revoked(by lead).at`；否则 `RELEASE_EVIDENCE_STALE`（"核实早于已知活动/撤销，须重新核实"）。这一条同时关闭"核实 → 旧会话活动 → 首次登记""过期后活动""撤销后重报原材料"三种路径。
  6. **幂等只对同一有效事实**：最新有效 release 的 `verifiedAt/method/quote` 全部相同 → `idempotent: true`；任一不同 → 追加新事件（须通过第 5 条）。
- **核实材料的准入边界**（文案明确，runtime 不解析自由文本）：准入的是用户实际核实"该派单对应会话（含其子代）已停止或写权限已撤销"且核实时间晚于一切已知活动，覆盖全部 scope；`--quote` 只是来源。**以下不构成核实**：仅 `interrupt`、仅宿主瞬态 idle、仅"同意风险/继续"、仅非空文本。
- `--revoke`：最新有效 release 存在则追加 revoked；不存在幂等。
- `WRITER_RELEASE_TTL_MS = 24h`（常量）。

#### 3.2.3 消费：锁内同源匹配与失效锚

拟议（伪代码）：

```
// releasedKeys(journal, registry, { now }) → { byKey: Map<key, event>, sessionIds: Set }
//   对每个 key 取最新 writer-released；以下任一不满足则该 key 不在 byKey（保持阻断）：
//   · 存在后续 writer-release-revoked(by lead) 同 sessionId
//   · verifiedAt + TTL ≤ now
//   · verifiedAt ≤ 该 sessionId 最后一次 writer-activity.at
//   · registry 不可读 / mappings[key] ≠ event.sessionId / event.scope ≠ 当前 dispatched.writable
function writerSafetyOf(task, registry, targetWritable, restrictKeys, { now = Date.now() } = {})
//   循环内：aborted → continue；undeliveredProofOf 成立 → 记 undelivered 后 continue；
//   released.byKey.has(d.key) → 记 released 后 continue；否则 conflicts.push(...)
```

- **全部消费点传当前时刻与可读 registry**：新波导出（5036）、在途重建（552，`now`）、retire 回执（3711/3723）；实质合同守卫（880）改为由调用方 `readRegistry` 后传入——registry 缺失/损坏时 released 一律不生效。
- **失效锚记录点**（intake，任务锁内，均在拒绝/接受判定之后、返回之前追加）：
  - superseded key 的 deliver/review 拒绝路径（[284-286](<../runtime-v3/intake.mjs#L284-L286>)、[524-525](<../runtime-v3/intake.mjs#L524-L525>)）：**无条件**追加 `writer-activity {sessionId: mappings[key], kind: "late-report-rejected"}`。
  - 任何 key 的报告**接受**路径（含 [287](<../runtime-v3/intake.mjs#L287>) 允许的迟到重交）：若 `mappings[key]` 曾出现在任一 `writer-released` 事件中（含已撤销/过期）→ 追加 `writer-activity {kind: "alias-report-accepted"}`。
  - 两者使"核实后才发生的活动"即使没有有效 release 也可审计，并阻止更早 verifiedAt 的后续登记。
- `continuationPrevKey`：遇到 `mappings[key] ∈ released.sessionIds` 的 key 时返回 `{excludedByRelease: true, prevKey: key, sessionId}`（不再继续向前找更早别名）。dispatch-plan 导出时据此输出 `expectedAgentIdReleased: {sessionId, prevKey}` 并附 `promptFull`，不输出 expectedAgentId。真正缺映射（无 release）仍输出 `expectedAgentIdMissing`，guard 不放宽。
- 两者之外不放行：另建任务、另建会话、人工同意风险都不构成解除事实。

#### 3.2.4 续派身份因解除被排除时的安全重建

- tw-dispatch 收到 `expectedAgentIdReleased`：`id = deterministicSessionId(task, key)`；走与 [333-339](<../dsh/tw-dispatch.js#L333-L339>) fresh_rebuilt 同款路径——ensureMapping 登记新 ID → confirmCurrent → precheck → **pending 准入** → `startDirectedSubagent`（全量 `promptFull`）→ delivered/uncertain；action = `released_rebuilt`，`replacesReleasedSession: sessionId`。
- 保持原 key / causeDecisionId / 轮次与"先登记后创建"；不唤醒旧别名；派单本身 continuation=true，不自动结清（§3.1.5），其 A 档失败走 retire + release。
- 人工返工绑定波 retire 后 derive 仍构造 respond（[591-594](<../runtime-v3/derive.mjs#L591-L594>)）——此路径使"真实旧轮交付 → 同会话 respond → retire → 有效 release → 新会话完成原返工"可达。

#### 3.2.5 投递准入与竞态处置

- **准入屏障**：所有投递（创建 / 冷续投 / released_rebuilt）前最后一个 await 是 `pending`，它在任务锁内以当前 journal、当前映射、当前时刻重验写者安全并落盘；通过后无中间 await 直接调宿主。撤销（intake，任务锁）与准入互斥，先后可由 journal seq 审计。
- **准入后的新事实**：宿主调用返回后再读一次 `tw run`；若同范围解除已失效导致 `required`，回执标 `writerSafetyChangedAfterDelivery: true`，Lead 须人工核对两个写者。该处置只针对准入**之后**落盘的事实，不替代准入拦截。
- **冷/活分流**：仅 live+已收单（`wait`）与 live+旧轮活动可达（`wait-prior-turn`）为无副作用等待，不经准入；**ours 一律投递**（即使已收单也发提醒，[405-433](<../dsh/tw-dispatch.js#L405-L433>)），须经准入。冷等待不产生通知，不能当作恢复。
- 锁超时：`pending` 遇 `LOCK_UNAVAILABLE` → 不落盘、不投递，回执"任务锁忙，重试"。

### 3.3 开单前写者检查（dispatch-plan）

- `runTransition` Owner 波分支在 `appendEventsUnlocked` 之前（[2472-2483](<../runtime-v3/cli.mjs#L2472-L2483>)）调 `writerSafetyOf(task, registry, 并集可写范围, null, {now})`；`required` 时**不开单**，返回 `{ok: true, stop: "blocked", code: "WRITER_SAFETY_UNKNOWN", writerSafety, blockers: [{message, recovery}]}`。单 Owner 扩权重派分支（[2404-2416](<../runtime-v3/cli.mjs#L2404-L2416>)）同款。多包任一冲突整波不开。

## 4. 接口汇总

### 4.1 CLI

| 命令 | 参数 | 锁 | 调用方 |
| --- | --- | --- | --- |
| `dispatch-attempt` | `--task --key --outcome [--start] [--attempt-id] [--code] [--returned-session-id]` | 任务锁（`pending` 即准入） | tw-dispatch（已持 key 锁） |
| `release-writer` | `--task --key (--evidence verified-stopped --verified-at --method --quote --reason | --revoke --reason)` | key 锁 → 任务锁 | 仅 Lead |

`FLAG_SPECS`、分发表（[cli.mjs:5391-5448](<../runtime-v3/cli.mjs#L5391-L5448>)）、`helpCard`、`fixHint` 同步。

### 4.2 错误码与恢复指引

| 码 | 含义 | 恢复指引 |
| --- | --- | --- |
| `ATTEMPT_PROTOCOL_NOT_STARTED` | 首条记账时已有映射或曾由其他通道投递 | 历史不明，不结清；retire 后人工核实 |
| `ATTEMPT_PENDING_DANGLING` | 上次投递结果未落盘 | 保持不确定；retire 后核实 |
| `ATTEMPT_WRITER_SAFETY_UNKNOWN` | 准入时旧写者冲突仍有效 | 核实后 release-writer 再重试本 key |
| `ATTEMPT_NOT_INFLIGHT` | 准入时该 key 已不在在途 | 重新推进 |
| `ATTEMPT_ID_MISMATCH` | 结果与 pending 的 attemptId 不符 | 核对绑定层 |
| `ATTEMPT_KEY_SUPERSEDED` / `ABORTED` / `REPORTED` | 已作废/已结清/已有报告 | 不再记账；重新推进取新卡 |
| `TW_DISPATCH_NOT_ADMITTED` | 准入未通过 | 未投递；按 code 指引处理后重试本 key |
| `WRITER_SAFETY_UNKNOWN`（dispatch-plan stop） | 开单前命中旧写者冲突 | 核实后 release-writer 再推进 |
| `RELEASE_KEY_NOT_RETIRED` | 派单仍属在途波 | 先 `tw retire --wave` |
| `RELEASE_SESSION_UNRESOLVED` | 映射缺失/损坏或曾返回不同 childId | 保留账本核对恢复；先核对真实写者 |
| `RELEASE_SESSION_IN_USE` | 会话仍被其他未结派单复用 | 先结束或作废那些派单 |
| `RELEASE_EVIDENCE_EXPIRED` | 核实时间超过 TTL 或晚于当前 | 重新核实 |
| `RELEASE_EVIDENCE_STALE` | 核实早于该会话已知活动或显式撤销 | 重新核实，不得重报旧材料 |
| `RELEASE_EVIDENCE_INCOMPLETE` | 缺核实方式/原话/说明 | 补齐后重试 |

### 4.3 journal 事件

新增 5 类：`dispatch-attempt`、`dispatch-aborted`、`writer-released`、`writer-activity`、`writer-release-revoked`；只增不改。`parseJournal` 只校验 `type` 非空（[store.mjs:44-53](<../runtime-v3/store.mjs#L44-L53>)），旧 runtime 读到新事件忽略。

## 5. 并发、恢复与幂等

| 场景 | 预期 |
| --- | --- |
| abort 与 retire 同 key | tw-dispatch 持 key 锁期间 retire 等待或 `LOCK_UNAVAILABLE`；完成后 retire 要么遇波已全部结清被拒，要么作废成功且 aborted/未投递 key 不进冲突集 |
| `pending` 落盘后、结果落盘前崩溃 | 重试 `ATTEMPT_PENDING_DANGLING`，不自动结清；retire + 人工核实 |
| 结果已提交但回执丢失 | 再记同 attemptId 同结果幂等；Lead 再推进波已结开新波 |
| **撤销先于准入落盘** | `pending` 在任务锁内读到新 journal → `ATTEMPT_WRITER_SAFETY_UNKNOWN` → 宿主调用次数为零 |
| **准入先于撤销落盘** | 投递发生；投递后重读标 `writerSafetyChangedAfterDelivery`，人工核对；先后由 journal seq（pending vs revoked/activity）可审计 |
| 首条记账前已有映射（终端曾登记） | `ATTEMPT_PROTOCOL_NOT_STARTED` → 不结清、不排除 |
| 终端开单后绑定层首次 A 档 | 首条 start 落盘（无映射）→ precheck-failed → 若从未投递则结清正确；若终端曾手工创建未登记，runtime 无法观测（§1.3） |
| 首派 key 曾 observe live/ours/foreign 或 A′ | 有 `session-observed` → 不结清 |
| 首派 key observe unknown / 映射未知 | 有 `identity-unknown` → 不结清 |
| 续派/respond 派单全部 not-delivered | 不排除（§3.1.5） |
| 升级前开单的新波被拦 → retire → 原冲突核实 | 新 key 若首条 start 成立且全部 not-delivered → 不计冲突；release 原 key 后同路径放行 |
| 新协议下同路径推进遇旧冲突 | 开单前即 stop，不产生新派单 |
| 核实 → 旧会话迟到交卷 → 首次登记 | intake 落 `writer-activity`；登记时 `RELEASE_EVIDENCE_STALE` |
| 解除过期后旧会话活动 | activity 落盘；新登记须 verifiedAt 晚于它 |
| Lead 撤销后重报原材料 | `RELEASE_EVIDENCE_STALE` |
| 解除后旧成员经别名 key 迟到重交（接受） | intake 落 activity → 该 release 在消费时失效 |
| released 会话被续派回溯命中 | 导出 `expectedAgentIdReleased` → 确定性 ID 全量重建，不唤醒旧会话 |
| 真正缺映射（无 release） | 仍 `expectedAgentIdMissing` → 拒绝，不放宽 |
| 解除过期：在途已收单 live | `wait` 不受影响；需投递时在 `pending` 被拒 |
| 两进程同时 release 同 key | key 锁互斥；同事实幂等，不同事实追加 |
| 事件 detail 缺失/损坏、attemptId 错配 | 视为无该事实：不结清、不排除、不放行 |

## 6. 不改什么

- "先登记后创建"与确定性 ID、`dispatched` 开单在宿主之前、波串行守卫。
- retire 保留映射；retire 不是停写证明；任务锁不隔离工作区写者。
- 独立评审与人工门；包恢复卡不作为撤权通道；F5 覆盖波与 `reworkBinding` 语义；`expectedAgentIdMissing` guard。
- `docs/prompt-injection-optimization-plan.md`、本机全局宿主配置、市场版本号。

## 7. 实施顺序与验证

### 7.1 实施顺序

1. `runtime-v3/waves.mjs`：`abortedKeys`、`attemptHistoryOf`、`undeliveredProofOf`、`releasedKeys`；`inflightBatch` 排除 aborted。
2. `runtime-v3/cli.mjs`：`cmdDispatchAttempt`（含准入与自动结清）、`cmdReleaseWriter`（含 `--revoke` 与因果重验）；`writerSafetyOf` 改造与全消费点传参（880 处传 registry）；开单前写者检查；`continuationPrevKey` 排除信息与导出；`cmdAgentMap`、`cmdRetire`；FLAG_SPECS/分发表/helpCard/fixHint。
3. `runtime-v3/intake.mjs`：aborted 拒绝；两处 `writer-activity` 记录点。
4. `dsh/subagent-session.js`：拆 precheck/start；导出 `PRECHECK_FAILURE_CODES`。
5. `dsh/tw-dispatch.js`：全入口记账（按退出原因选 outcome）；pending 准入为最后 await；released_rebuilt；投递后重读；工具描述。
6. 测试（§7.2）→ 全量 `node --test tests/*.test.mjs` 与 `repository-contract` 通过。
7. 文档与清单（§7.3）。

### 7.2 测试清单

| 类别 | 用例 |
| --- | --- |
| 记账与自动结清·正例 | 首派 produce 首条 start 落盘（无映射）、A 档每个错误码 → `precheck-failed` + `dispatch-aborted` 同批，evidence 引用 seq；`not-delivered` 后重试再 A 档 → 结清 |
| 记账与自动结清·反例（均不结清） | 首条记账时已有映射（终端曾 agent-map）→ PROTOCOL_NOT_STARTED；悬挂 pending 后 A 档；先 uncertain/delivered 再 A 档；先 session-observed（含 A′ 对账码）再 A 档；先 identity-unknown（observe unknown / registeredUnresolved / expectedAgentIdMissing）再 A 档；续派/respond 派单全部 not-delivered 不排除；终端开单无记录；attemptId 错配；detail 损坏；returnedSessionId 存在 |
| 记账拒绝矩阵 | key 不存在/已作废/已结清/已有报告/重复 pending/无 pending 记结果/已结清记非 A 档；首条不带 start 或为 pending；重复同结果幂等 |
| 准入屏障 | 撤销/activity 先落盘 → pending 被拒且宿主调用次数为零（创建、冷续投、released_rebuilt 三路径）；LOCK_UNAVAILABLE → 不落盘不投递；pending 通过后无中间 await（断言调用顺序）；386 快速失败仍有效 |
| 结清消费 | 结清后 `inflightBatch` 为 null；改 roles 后推进开新波用新模型；结清 key 的 deliver/review/agent-map 被拒；整波全部结清后 retire 被拒；结清 key 后整波 retire 不计冲突 |
| 开单前检查 | 同路径有旧冲突 → stop 不开单、无新 dispatched；多包任一冲突整波不开；release 后推进正常开单 |
| 未投递排除 | 升级前开单的新波被拦（首条 start 成立，全部 not-delivered）→ retire → 不计冲突；原冲突 release 后同路径放行；无记录或续派的作废 key 仍阻断 |
| release 准入 | 未作废/非 owner/缺 method·quote·reason/verified-at 无效·晚于当前·超 TTL/映射缺失/账本损坏/会话被未结 key 复用/returnedSessionId 不符 → 各自错误码；正例事件含 scope、sessionId、verifiedAt、callerReported |
| release 因果与幂等 | 核实→旧会话迟到交卷→首次登记 → STALE；过期后活动→新登记 STALE；--revoke 后重报原材料 → STALE；--revoke 后新核实（晚于撤销）通过；同事实重复幂等；不同 verifiedAt 追加新事件 |
| release 消费匹配 | 事件 sessionId ≠ 当前映射 → 不放行；scope ≠ dispatched.writable → 不放行；registry 缺失/损坏 → 不放行（含 880 处）；verifiedAt ≤ 最后 activity → 不放行；TTL 过期新派单拦截；三消费点与 retire 回执列 released/undelivered |
| 投递分流 | 解除过期：live 已收单 `wait` 不受影响；ours 已收单仍经准入投递提醒；需补投/创建时 pending 被拒；投递后撤销 → 标 writerSafetyChangedAfterDelivery |
| 会话身份闭合 | 同 session 已结别名被回溯命中 → 导出 expectedAgentIdReleased → 新建会话（action released_rebuilt），旧会话 sendMessage 次数为零；真正缺映射仍 EXPECTED_AGENT_MISSING 拒绝；别名迟到重交（接受）→ activity 落盘 → release 失效 |
| 人工返工恢复正例 | 真实旧轮交付 → 同会话 respond 在途 → retire → 有效 release → 推进 → respond 派单经 expectedAgentIdReleased 以新会话完成；原 causeDecisionId/轮次不变；证据无效或身份未知仍阻断 |
| 并发与恢复 | §5 全部行 |
| 多包首派部分结清 | 其余包正常；结清包被重派且轮次不增；已成功包不重派 |
| 既有用例调整 | [dsh-dispatch.test.mjs:703-722](<../tests/dsh-dispatch.test.mjs#L703-L722>) 改为"全入口回写、首派 A 档结清"；2112-2122、2253-2262 改为"需投递时 pending 准入被拒并记 not-delivered，宿主调用为零" |

### 7.3 文档与清单同步

- `docs/runtime-v3-charter.md`：§4.1 retire 行订正"清退该波 agents.json 映射"为"保留映射"，新增 `dispatch-attempt` / `release-writer` 行；§5.1 事件类型加 5 类。
- `skills/team-work-v3/references/dsh-orchestration.md`：作废节补"核实后如何登记"、"记账只由持锁调用方追加、pending 即准入"、"released 会话不回溯、走 released_rebuilt"、"终端手工派发必须 agent-map"。
- `skills/team-work-v3/SKILL.md`：命令表加 `release-writer`。
- `docs/runtime-roadmap.md`：基线条目。
- `docs/file-inventory.json`：登记本方案文件；实施若新增文件一并登记。
- `AGENTS.md`：不改。

## 8. 影响面与风险

- **改动文件**：`runtime-v3/{waves,cli,intake}.mjs`、`dsh/{tw-dispatch,subagent-session}.js`、`tests/dsh-dispatch.test.mjs` 及新增 runtime 测试；文档 5 份 + 清单。不新增源码文件。
- **兼容**：旧 journal 无新事件，新函数返回空集，行为与现状一致；旧 runtime 忽略新事件；`createDirectedSubagent` 保留为组合入口。
- **风险**：准入与宿主调用之间仍有任务锁释放到同步调用的微窗口，按 §3.2.5 定义为"准入后新事实"处置，不承诺无竞态；开单前检查把"开出带冲突的波"改为 stop 卡（Lead 可见）；TTL 为武断常量。

## 9. 未解决项

- 绑定层 `TW_SUB_MODEL_INVALID` 是 catch-all（[subagent-session.js:180](<../dsh/subagent-session.js#L180>)），覆盖 `resolveCallConfig` / `getProvider` / `resolveMaxDepth` 三处异常；三处均在 `startActivation` 之前（派单调研输入已查证），实施时在宿主 checkout 定向复核一次即可。

## 10. 验收对照

| 派单验收项 | 本方案覆盖 |
| --- | --- |
| 修复创建前校验失败却提前落盘在途派单与映射，确保未创建子会话时不会锁死在未结波或阻断换模型 | §3.1 首条 start 记账 + 全入口 outcome + pending 准入 + 首派自动结清；结清后波结、改模型推进用新模型、不经 retire |
| 为作废 Owner 派单后的重叠拦截实现安全解除通道，区分物理未创建与已核实停写/撤权，锁内重验且可追溯 | 物理未创建 → §3.1 自动结清与未投递排除；已核实停写 → §3.2 绑定 key/会话身份/核实时间/推导范围，晚于 activity 锚，锁内同源匹配，released_rebuilt 恢复 |
| 补齐单测、并发、恢复与幂等回归测试，保持全量自动化测试与仓库契约检查通过 | §7.2；基线 640 tests / 632 pass / 0 fail / 8 skipped（HEAD 705477f，r1 实测），实施后重跑 |
| 必要条件：基于源码与实测，无可靠停写/未创建证据时保持阻断 | §2 全部行号已核对；§3.1.2 自动结清三前提与七类 outcome 安全分类；§3.2.2 因果重验；§3.2.3 同源匹配；§5 损坏/错配保持阻断 |
| 必要条件：AGENTS.md 脱敏、P1–P6 与 I1–I10、file-inventory 同步 | 无真实 provider/任务名；§7.3 列同步点；P1/P2/P4/I5 在 §3/§4 落实 |
| 明确禁止 | 未修改 `docs/prompt-injection-optimization-plan.md`，未发布，未改宿主配置 |

## 11. 定稿修订与实施收口（精简可维护版）

最终按精简可维护版收口：只记录会改变后续动作的事实，不为每次宿主查询、补投、创建结果另建尝试状态机。保留两类死门的恢复边、换模型重开、先登记后创建及独立评审、人工门约束。

1. **创建前失败结清**：`tw-dispatch` 开单时传 `--managed-by dsh-dispatch`，先执行无创建副作用的宿主预检，通过后才登记映射、重验并调用创建。白名单预检失败且为受控未登记首派（无续派、无人工门返工因果）时调用 `tw dispatch-abort --task <任务> --key <key> [--code <错误码>] [--reason <说明>]`；任务锁内重核派单存在、未作废、无报告、无映射且账本有效后仅追加 `dispatch-aborted {key, waveId?, code?, reason}`，重复结清幂等。已结清 key 拒绝交付、评审与映射；整波全交付或结清后不得 retire。修正模型可直接重推，部分结清不会让已交付包重派或消费未启动包的轮次。

2. **作废与停写解除**：所有 Owner 开单前统一核对重叠旧写者；未解除返回 `WRITER_SAFETY_UNKNOWN` 而不写新派单，未登记补派与映射也受拦截。作废保留映射；除已结清 key 外，受控首派/明确全新重建 key 在登记簿完好且无映射、报告或迟到活动时按未进入创建处理。终端或普通续派不能据零映射推定未投递。解除仅由 Lead 在实际核实停写或撤权后登记：

   ```bash
   tw release-writer --task <任务> --key <旧key> --quote <用户原话> --reason <说明> [--method <核实方式>]
   tw release-writer --task <任务> --key <旧key> --revoke --reason <说明>
   ```

   锁内校验已作废 Owner、有效冻结范围、可解析的会话身份（映射优先，否则冻结 `expectedAgentId` 或受控新建的 `deterministicTargetId`）、无其他未结派单复用该会话；登记 `writer-released {key, waveId, sessionId, scope, method, quote, reason, callerReported:true}`，method 缺省为“人工核实停写”。撤销不接受 method/quote，追加 `writer-release-revoked {key, sessionId, reason}`；有效同事实重放及重复撤销幂等。损坏的身份、范围或撤销事实不作为安全证明。

3. **失效与重建**：`releasedKeys` 按 journal 的 seq 比较解除之后同会话（含映射或冻结身份别名）的撤销、`writer-activity` 及新报告提交；任一出现即使解除失效，恢复拦截。旧作废/结清 key 迟到交付评审同步拒收并写 `writer-activity {key, sessionId, kind:"late-report-rejected"}`；同 payload 的幂等重交不增加事件。有效解除的旧会话不再续用；`session-reset` 或 `expectedAgentIdReleased` 对应的派单冻结 `rebuildsFreshSession`，以新 key 的确定性 ID 及 `promptFull` 重建，返回 `fresh_rebuilt`。重建不能映射到其他已用或已解除会话，真正的续派身份缺失保持阻断。

4. **双锁及取舍**：锁序回到派单锁（retire 多 key 按字典序）→ `task.lock`。`dispatch-abort` 在绑定层已持派单锁时只取任务锁，intake 仅取任务锁；宿主调用始终不持任务锁。删除八态 `dispatch-attempt`、独立写者安全锁、24 小时 TTL 与核实时间字段。解除以调用者当次核实和后续日志事实为准，不自动证明物理停写，也不承诺最后一次重验与宿主调用之间不存在撤销/迟到活动；发现新活动立即停止受影响的继续派发，核对旧会话及磁盘制品，再按实情重新核实。已收本轮冻结正文的已登记活会话只等待而不再投递，不受新增写者冲突误伤。Lead 不得并行启动可能冲突的恢复/派发，也不得用旧原话冒充新的核实。

5. **验证范围**：保留真实 CLI + 模拟宿主的结清重开、作废拦截/解除/撤销、换模型重开及 live 等待；Runtime 专项覆盖幂等、拒绝、并发 abort×retire、部分交付、零映射冻结身份、范围/账本损坏、同会话活动失效及终端补派守卫。自动回归不等于真实宿主物理停写或跨崩溃恰好一次验证，实测结果以 Roadmap 本轮记录为准。
