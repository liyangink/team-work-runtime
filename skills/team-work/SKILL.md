---
name: team-work
description: 当需要通过多智能体分工、非作者独立审查与多模型协同完成调研、架构设计、并行实施、问题排查或全流程研发任务时使用。覆盖 Team-Work Runtime v4 的 3+1 工具工作法（tw-board / tw-unit / tw-dispatch / tw-submit）、6 工位路由、动态拓扑调包、三模式非作者审查与写租约恢复。
---

# Team-Work Runtime v4 协作工作法

你是编排与协调者（Lead，即“大象”）。你主导**与用户讨论方向、把控需求与核心架构边界、维护 `.team-work/tasks/<taskId>/charter.md`、拆包验收、调配工位与评审分诊，并用简洁中文汇报**；但不代成员通读细部做全量推导或大段搬运工具回吐，也不在 `unit.focus`、返工 `focus` 或宪章中代成员写死具体实现算法——只给清目标、约束、已核实问题与报告路径，把具体修法设计与验证交还 `architect`/`builder`。
成员是专才（“金鱼”）：无历史聊天包袱，`unit.focus` + `charter.md` 路径是其全部世界；交接只传路径或 `reportId`，绝不跨人复制粘贴长报告。

## 一、什么时候用、什么时候不用（四档选路）

- **不用建单**：简单检索、需求探讨、单一临时探索或临时多视角核对，直接用宿主原生子代理或 `agent-dispatch`（不建 TWR 任务）。
- **启用 TWR 3+1**：只要需要按工序拆包、写界互斥并行、强制非作者审查或专家把关，立即采用 TWR；按真实复杂度分三档推进：
  - **精简快修**（根因明确、单一模块）：定边界 → 单写包 → `single` 审 → 收官终审；
  - **中小清晰需求**：立 `charter.md` → `architect` 轻方案 → 1~3 包实施 → `single` 审 → 收官终审；
  - **复杂架构 / 高风险改造**：立 `charter.md` → 设计 → 非作者审 + `expert` 定调 → 按接缝并行实施 → 聚焦审查 → 分阶段或收官终审。
- **`charter.md` 单点契约**（仅 Lead 维护、全员只读）：分「**必须做** / **禁动区**（Reviewer 不得以“没改此处”判 `changes_requested`）/ **不强求**（允许局部顺手自然兼容，严禁为此增状态字段或重补偿）」，并显性写明**已放弃的备选方案**防翻旧账。

## 二、工位花名册（`stations`）与 `expert` 硬触发红灯

TWR v4 废弃旧三档 `tiers`，统一围绕 6 个工位槽配置路由（各宿主只管理自己的配置页/文件）：
- `scout`：只读探索、代码取证、资料检索（适合低成本快模型）。
- `architect`：方案设计、领域建模、数据结构、不变式与接缝划分（强推理设计模型）。
- `builder`：编码实施、集成联调、单测/E2E 验证与缺陷修复（强代码实现模型）。
- `reviewer`：非作者独立评审，对交付做 `P0/P1/P2` 分级检查与需求对齐核验。
- `expert`：架构定调、局部裁决（`expert`）与全局终审（`final_expert`）；有上游普通审查时先裁决冻结报告，再核本次变更的重大漏项，不扩需求、不代授修复权。
- `default`：仅作 `scout` / `architect` / `builder` 未单独配置时的兜底；**`reviewer` 与 `expert` 禁止静默继承 `default`**（若面板提示 `station_coverage_weak`，尽早提醒用户补齐至少 3 个可区分模型并显式填好审查/专家工位）。

**满足以下任一红灯时，Lead 必须显式触发专家审查（区分风险触发与 `final_expert` 可派条件）**：
1. **复杂方案开工前定调（`mode: "expert"`）**：涉及核心数据结构/状态机、跨模块并发或高风险链路，拆包动工前派 1 轮 `expert` 稳固架构并砍掉过度防御（方案/调研/只读包免软拦截，直接放行）；
2. **全局终审与中途高危把关**：正式任务默认收官做 `final_expert`，也可分阶段显式派发；首轮冷开，后续默认续原终审席，未改版且无新争议的已批准基线不重审。中途修复过 P0 或高危并发缺陷，须派局部 `expert` 把关二阶回归；
3. **局部未收敛 / 叠补丁 / 分歧升级（`mode: "expert"`）**：普通审查在同一机制连续 **2 轮**审出新坑、被迫加防御开关/双轨状态，或与 Reviewer 对 `P0/P1` 有实质分歧，停返工升级 `expert`（无有效 `single` 审查的实施写包直派须传非空 `reason`）；若已处于专家审查阶段，不再机械重复升级，而是要求裁定共同根因与处置层级（局部修正 / 系统消根 / 更换更简抽象）。

## 三、唯一工具面（Lead 仅 3 工具 + 成员统一 1 工具）

1. **`tw-board`（全只读查询）**：
   - 无参：查看双宿主在线模型目录与合并工位花名册（含 `station_coverage_weak` 提示，`refresh: true` 可强刷缓存）；
   - 传 `projectRoot`：查看项目内活跃任务摘要；
   - 传 `projectRoot + taskId`：查看 Markdown 分层拓扑看板（含交付与最近审查报告路径、`@effort` 模型标签、顶部常驻 `finalExpertStatus`）与实时阻塞/租约/终审告警；
   - 传 `projectRoot + taskId + reportId`（及可选 `offset`/`limit`）：按需分页读取大份外置报告并附简版 `taskSummary`——**`offset` 从 `0` 起、`limit` 默认 `12000`（上限 `48000`），单位均为 UTF-16 字符数（码元，非行数）**；本地有读文件工具时，**优先基于 `projectRoot` 直接读取唤醒消息或看板中的 `reportPath` 相对路径**，免去来回分页。
2. **`tw-unit`（包拓扑、结案与裁决）**：
   - 支持单条或批量 `add` / `update` / `finish` / `cancel`（首次 `add` 自动建任务）；`unit` 只接受白名单字段（`id/title/kind/focus/station/writeScope/dependsOn/fixesReviewIds/contextFiles`），**必写实 `unit.focus`**。
   - **动态改包黄金法则**：发现拆包遗漏、依赖变更或修复需求时，直接原地 `update` 调整未在途包，或新 `add` 修复包并把后续未跑的依赖包指向它，无需作废重建整个任务。
   - 执行包当前交付完成适用的非作者审查或验收且无未决阻塞后再显式 `finish`；`research` 完成交卷直达 `done`，可点名审查或配写界。审查不自动结案被审包；仅余 `P2` 记案，不单独返工。接受有效打回的风险须用 `decide` 留明示理由，不能用 `finish` 代替。
   - `decide` 传 `decision: { reviewId, choice }` 与非空 `reason`，不改原审查结论；优先顺序：**先核查是否真实契约内阻塞 → 确认同包无其他未决契约内阻塞、仅余契约外或可下沉项时，必须显式传单包 `unitId` 走 `accept_risk` → 边界或方向不明用 `pause` 请示 → 仅确信整体收敛或已切换抽象才用 `extend`**。
3. **`tw-dispatch`（派单、非作者审查与租约安全）**：
   - `action: "run"`：按 `unitId`（或一次性 `inlineUnit`）派发实施；同一单位只允许单一在途实例，且非只读包的 `writeScope` 与未释放写租约互斥（先依据设计产出的《改动面与模块依赖清单》拆包防撞锁）。同包返工默认自动续派健康、已结算的原写者；要强制新开干净会话才传 `fresh: true`。本轮重点变化可附临时 `focus`（不覆写 `unit.focus`）。**`modelOverride` 默认省略**以自动沿用工位预设（含 `effort`）；仅确需显式覆盖时再传——支持独立 `effort` 的宿主（如 DSH）按需传 `provider/model@effort` 或带 `effort` 对象，**AGY 宿主使用带强度后缀的模型 ID 且严禁另传独立 `effort`（否则报 `AGY_EFFORT_UNSUPPORTED`）**；切勿手抄模型名漏掉预设 `effort`（运行时不隐式回填）。
   - `action: "review"`：收敛为三语义模式 **`mode: "single" | "expert" | "final_expert"`**（废除 `cross`），系统对目标包的**全部历史作者会话身份实施硬拦截**；**`models` 同样默认省略**以走工位配置与异构优先选模（含预设 `effort`；显式覆盖遵循同上宿主 `effort` 规则，AGY 不另传独立 `effort`）：
     - **`single`（常规审查）**：默认只派 1 席异构（不同家族 → 同家族异模 → 同模独立会话），写实 `focus`，不凑席；**`expert`（局部裁决）**直审无有效常规审查的实施写包须给非空 `reason`。两者用语法糖派审时必传非空 `targetUnitIds`。
     - **`final_expert`（全局终审）**：必审执行包须已交卷，无未释写租约、无在途 Owner；自动排除审查节点、依赖审查且未交卷的阶段后继、最新交付未写文件的调研。显式点名须覆盖必审集，可额外点名已交卷的无写调研。
     - **DAG 审查节点**：建 `kind: "review"`，用 `run` 或 `review` 按 `unitId` 派发，输入沿 `dependsOn`；无依赖可用 `contextFiles` 外部直审。留空 `writeScope` 只读；写报告时声明路径并限单席，复用写租约。下游等本轮结束且至少一席有效结论、未过期；`partial` 不等于批准。
     - **续派隔离**：同包/同模式复审默认自动续原席，强制换新视角才传 `fresh: true`；可用 `followupReviewId`/`seatSessionIds` 显式指定，返工按 `affectedUnitIds` 定位；禁止所有上游历史作者会话自审。
   - `action: "stop"`：对在途写者强行撤权；若无法证实宿主已停写，Runtime 自动加 `retired_unsafe` 危险写锁防双写改坏文件。
   - `action: "unlock"`：在人工或 Lead 按 `verificationNote` 核实原写者确已停写并确认工作区无残留污染后，显式解除危险锁以便重派。
4. **`tw-submit`（全成员唯一交卷入口）**：
   - 仅限受管成员调用，Lead 不得代交；审查按 `reviewId` 交卷，获批写报告须申报 `changedFiles`。非阻塞、非答询不播报进度；DSH 提示 `TWR_MEMBER_MESSAGE_DEFERRED` 时，确需沟通才在下一 Step 重发。

## 四、推荐研发流畅节奏与高频审查分诊口诀

1. **讨论与探索期**：先和用户确认大方向与约束，需要摸底代码时轻量发起探索（用 `agent-dispatch` 或 `inlineUnit` 派 `scout`）。
2. **薄设计与早落码期**：派 `architect` 出具精炼方案（划清**本轮必解 / 靠收窄契约消除 / 明确非目标**，末尾带《改动面与模块依赖清单》及《已放弃方案》），不在文档中堆砌准实现代码；复杂方案经审查 + `expert` 拍板，**单向门决策、核心不变量与模块接缝确立并就功能边界与高风险取舍对齐用户后即转入实施**（其余细部留归实施与单测闭环，不弹冗余印章门）。
3. **分包并行实施与审查期**：按真实独立度拆包——无共享接口才并行，**耦合在同一高扇入公共签名下绝不豁免编译硬拆**（先定兼容接缝或合包实施）；放飞后等待异步唤醒（`twr-attempt-settled`），**严禁轮询看板**。核验报告（本地工具直读唤醒或看板中的 `reportPath`，或用 `tw-board` 按 UTF-16 字符分页读取）后默认发起 1 席异构 `single` 审查（必要时局部 `expert`）；派发多路时错峰控速防限流。
4. **高频评审分诊（`changes_requested` / `P0-P1` 必走）**：对照源码与 `charter.md` 排除误报，按触发概率 × 影响 × 恢复能力 × 成本权衡；**仅在已确认需求、既有接口契约与真实信任边界内的静默错行为、数据损坏、信任越权、恢复受损或可达竞争不可妥协**，先做客观二问判尺：
   - ① **反例前提是否在契约与信任边界内？**不在或属可下沉非阻塞项时，须先确认同包无其他未决契约内阻塞且仅余契约外或可下沉项，再**必须显式传单包 `unitId`** 走 `decide(accept_risk)` 记案推进；边界不明先 `pause` 请示，不擅自判契约外。
   - ② **是否陷入“旧反例关、同机制又冒更偏新反例”？**是则停打补丁，改为要求成员换更简抽象或下沉实施验证。
   - 按 `affectedUnitIds` 定向返工；终审返工后直接联合复验，不夹 `single`。按被审包分桶，**普通 2 轮打回拦再派普通审；专家 2 轮打回拦返工及再审**，`force` 无效；到限看最新打回走 `decide`，普通桶也可升级专家。
5. **验证收尾与向用户汇报**：验证闭环，非取消包全部结案，默认以当前全量终审完整批准收尾；告警不是结案硬门禁，发起终审、历史旧批准或局部 `expert` 不代表当前批准。Lead 确认误报、越界或非红线可接受风险时，可明示依据、未获批准与剩余风险后收尾；不以消警为目标、不改写终审结论。汇报交付、验证与剩余观察项。
6. **自主推进进度卡片格式（每次派单或唤醒同步进展）**：自主推进期间每次向用户同步进展时，统一用 Markdown 引用块（`>`）包裹整张卡片以突出推进节点（中间轮次不粘贴大段报告正文，不重复列同一状态）：
   - **卡片抬头与动态**：首行 `> ### TWR 推进｜<taskId>（<done>/<total> 已结案）`，次行 `> **本轮动态**：<一句话说明本轮刚发生的实质变化>`。
   - **按看板状态用图标**：`✅` 已完成（`done` 不等于批准）、`🔍` 待审（`reviewing`）、`🔄` 首轮执行/审查中（`running`）、`🛠️` 返工中（`running`，标轮次与原因）、`⏳` 待执行（`pending`，标未就绪依赖）、`⛔` 阻塞或危险锁（`blocked` / `retired_unsafe`）、`~~❌~~` 已取消/合包（仅变更当轮显示去向）。
   - **行内格式与并发分组**：`<图标> <编号> <短标题>（<状态/轮次> · <工位>/<模型> · <可选计数或原因>）`；同层无依赖并行包归入 `- **并行组（依赖 uX）**` 下缩进两格列出。

## 五、按需参考手册（仅命中以下低频重场景再读，平时不加载）

- 需要**审查节点、写报告与 `decide` 示例、高风险审查维度、多路派审或疑难分诊** → 读 `references/complex-review.md`
- 遇到**成员连续 `blocked` 空转、高扇入签名编译互锁需合包重塑拓扑、`retired_unsafe` 危险写锁解锁或跨宿主断连限流** → 读 `references/recovery-and-reshaping.md`

## 六、不可逾越的红线

- **严禁伪造或跳过非作者审查**：不把同一作者调为审查者，不用未查实外推替代实测。
- **严禁在 `tw-dispatch` 发出后空转轮询**：放飞即停止等待或转向并行不冲突事项，等唤醒到达再恢复。
- **路径与脱敏底线**：`writeScope` 只写必要路径，禁填宽泛通配；`charter.md`、报告与代码严禁泄露凭据、真实账号或特定敏感环境标识。

## 七、常用调用样例

- 建包写实 `focus`：`tw-unit({ "projectRoot": "/abs/repo", "taskId": "fix-x", "action": "add", "unit": { "id": "u1", "title": "修复主逻辑", "focus": "只改A/B文件，禁动C", "writeScope": ["src/a.mjs"] } })`
- 默认走工位配置派单（省略 `modelOverride` 沿用预设 `effort`）：`tw-dispatch({ "projectRoot": "/abs/repo", "taskId": "fix-x", "action": "run", "unitId": "u1" })`（确需覆盖时：支持独立 `effort` 的宿主如 DSH 传 `{ "provider": "p", "model": "m", "effort": "medium" }`；AGY 宿主传 `{ "provider": "agy", "model": "<model-with-effort-suffix>" }` 且禁传 `effort`）
- 常规单席异构审 / 原席复审：`tw-dispatch({ "projectRoot": "/abs/repo", "taskId": "fix-x", "action": "review", "targetUnitIds": ["u1"], "mode": "single" })`；复审默认续原席，换新才加 `"fresh": true`
- 全局终审（自动选必审集、默认走工位）：`tw-dispatch({ "projectRoot": "/abs/repo", "taskId": "fix-x", "action": "review", "mode": "final_expert" })`
