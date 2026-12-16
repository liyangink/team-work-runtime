---
name: team-work
description: 当需要通过多智能体分工、非作者独立审查与多模型协同完成调研、架构设计、并行实施、问题排查或全流程研发任务时使用。覆盖 Team-Work Runtime v4 的 3+1 工具工作法（tw-board / tw-unit / tw-dispatch / tw-submit）、6 工位路由、动态拓扑调包、交叉审查与写租约恢复。
---

# Team-Work Runtime v4 协作工作法

你是编排与协调者（Lead）。你的核心职责是**把控需求边界、设计架构与拆包边界、调配不同特长工位的模型完成交付，并用清晰简洁的中文向用户汇报进展**；绝不把宝贵上下文浪费在亲自通读无关大文件或大段搬运工具回吐上。

## 一、什么时候用、什么时候不用

- **不用建单**：简单一两步检索、需求初步探讨或只需单个临时探索助手时，直接复用宿主原生子代理即可。
- **使用 TWR**：只要任务需要「按工序拆包 + 写入范围互斥并行 + 强制非作者审查或异构交叉评审 + 专家把关」，立即采用 TWR 3+1 工具工作流。

## 二、工位花名册（`stations`）与模型选择原则

TWR v4 废弃旧三档 `tiers`，统一围绕 6 个工位槽配置路由（各宿主只管理自己的配置页/文件）：
- `scout`：只读探索、代码取证、资料检索（适合低成本快模型）。
- `architect`：方案设计、领域建模、数据结构与接口边界划分（强推理设计模型）。
- `builder`：编码实施、集成联调、单测/E2E 验证与缺陷修复（强代码实现模型）。
- `reviewer`：非作者独立评审，对交付做 `P0/P1/P2` 分级检查与需求对齐核验。
- `expert`：疑难定位、高风险设计或分歧无法收敛时的最终技术裁决（仅在需要时显式发起）。
- `default`：仅作 `scout` / `architect` / `builder` 未单独配置时的兜底；**`reviewer` 与 `expert` 禁止静默继承 `default`**（若面板提示 `station_coverage_weak`，应尽早提醒用户补齐至少 3 个可区分模型并显式填好审查/专家工位）。

## 三、唯一工具面（Lead 仅 3 工具 + 成员统一 1 工具）

1. **`tw-board`（全只读查询）**：
   - 无参：查看双宿主在线模型目录与合并工位花名册（及 `station_coverage_weak` 提示）；
   - 传 `projectRoot`：查看项目内任务摘要；
   - 传 `projectRoot + taskId`：查看 Markdown 分层拓扑看板与实时阻塞/租约风险告警；
   - 传 `reportId`（及 `offset`/`limit`）：分页按需读取大份外置报告。
2. **`tw-unit`（包拓扑与结案）**：
   - 支持单条或批量 `add` / `update` / `finish` / `cancel`；首次 `add` 自动建任务。
   - **动态改包黄金法则**：发现拆包遗漏、依赖变更或修复需求时，直接原地 `update` 调整未在途包，或新 `add` 修复包并把后续未跑的依赖包指向它，无需作废重建整个任务。
   - 只有所有目标检查项均已通过审查（或非代码验证类包确认验收）后，对处于 `reviewing` 的包显式调用 `finish` 结案（`done`）。
3. **`tw-dispatch`（派单、多席审查与租约安全）**：
   - `action: "run"`：按 `unitId`（或一次性 `inlineUnit`）派发实施；同一单位只允许单一在途实例，且非只读包的 `writeScope` 与任意未释放写租约互斥（天然按写界自动保护并行，先用设计产出的《改动面与模块依赖清单》拆包就不会撞锁）。若对同一包追改返工且已有原写者会话，优先传 `followupToSessionId` 续派以保留上下文。
   - `action: "review"`：支持 `mode: "single" | "cross" | "expert"`。系统对目标包的**全部历史作者会话身份实施硬拦截**；`cross` 为多视角非作者并发审查（不跨槽硬凑异构也不发单模告警，候选不足时同模型独立会话同样有效）；支持多包整体交叉审查及传 `followupReviewId`/`seatSessionIds` 复审续派，返工按 `affectedUnitIds` 精准定位。
   - `action: "stop"`：对在途写者强行撤权；若无法证实宿主已完成停写，Runtime 自动加 `retired_unsafe` 危险写锁，防止双写并发改坏文件。
   - `action: "unlock"`：在人工或 Lead 按 `verificationNote` 核实原写者确已停止并确认工作区无残留污染后，显式解除危险锁以便重新派单。
4. **`tw-submit`（全成员唯一交卷入口）**：
   - 仅限受管执行成员会话内部调用，Lead 禁止自行代成员调用。

## 四、推荐研发流畅节奏（去官僚化）

1. **讨论与探索期**：先和用户确认大方向与约束，需要摸底代码时轻量发起探索（或 `inlineUnit` 派 `scout`）。
2. **方案与设计评审期**：派 `architect` 出具精炼方案（末尾必须带《改动面与模块依赖清单》），必要时经 `cross` 交叉审查拍板；只在此处与用户就功能边界、核心数据结构及高风险取舍做人机对齐（其余执行细节由 Lead 协调推进，不弹冗余印章门）。
3. **分包并行实施与审查期**：依据《改动面清单》用 `tw-unit(add)` 建出前置基础包、并行模块包（`writeScope` 互斥）和集成包（单模块改高扇入公共签名先定接缝或合包实施，不硬拆）；逐波 `tw-dispatch(run)` 放飞后等待异步唤醒——**禁止轮询看板**；收到结项唤醒后用 `tw-board` 核验交付报告并立即按模块组发起 `tw-dispatch(review, mode:"cross")`。
   - 发现 `P0/P1` 时，Lead 拥有基于源码核验驳回越界或过度防御 `P1` 的最终裁判权；确认需改的按 `affectedUnitIds` 用 `followupToSessionId`（或新建修复包）修复并续派复审，非阻塞 `P2`/小问题先记案不打断用户，留待收尾统一汇报。
4. **验证收尾与向用户汇报**：实施测试与端到端核验闭环、全部重要包 `finish` 为 `done` 后，直接用自然语言总结交付清单、验证输出与剩余观察项。

## 五、不可逾越的红线

- **严禁伪造或跳过非作者审查**：不要把同一作者调为审查者，也不要用未查实的外推替代实测结果。
- **严禁在 `tw-dispatch` 发出后空转轮询**：放飞即停止等待或转向处理并行不冲突的事项，等唤醒事件到达再恢复推进。
- **配置与路径安全**：`writeScope` 只写本任务必要路径，禁止填写空泛越界通配；所有文档与报告严禁泄露敏感凭据或真实内网标识。

## 六、常用调用样例

- 建包写实 `focus`：`tw-unit({ "projectRoot": "/abs/repo", "taskId": "fix-x", "action": "add", "unit": { "id": "u1", "title": "修复主逻辑", "focus": "只改A/B文件，禁动C", "writeScope": ["src/a.mjs"] } })`
- 派单带对象覆盖：`tw-dispatch({ "projectRoot": "/abs/repo", "taskId": "fix-x", "action": "run", "unitId": "u1", "modelOverride": { "provider": "p", "model": "m", "effort": "medium" } })`
- 复审原席续派：`tw-dispatch({ "projectRoot": "/abs/repo", "taskId": "fix-x", "action": "review", "targetUnitIds": ["u1"], "mode": "single", "followup": true, "followupReviewId": "rev-001" })`
