# 意图清晰化：TWR 架构契合与最小落地方案（独立视角）

**推荐“四类语义槽＋按槽完整覆盖”，不再增加一批混合约束或另造审批系统。** 原始需求保留为核对来源，把当前必须达成的要求、明确可省略的要求、明确不得做的事分开；多轮修改只让当前有效条款进下一轮，历史原话、讨论、证据和被替代条款留在现有记录及制品中。沿用 TWR 的完整合同指纹、逐字段授权、确认卡、冻结派单、独立评审与恢复边。这样减少将“无需做”理解成“禁止保留”的机会，也避免只增不减；代价是修改意图输入及快照投影、兼容旧卡，并在已有制品上发生真实执行合同变化（含包级完成标准）时重验当前评审链。

本文为 design 阶段独立方案，供整合、独立评审和用户裁决。以下字段、命令和流程改动均为**拟议**，并非现有能力。本轮只写本文件，不实施、不改规则、测试、已有方案或其他工作区文件，不读取任务内部账本或项目外目录。源码定位基于本轮实际读取的工作区（含未提交确认卡和专家裁决变更）。外部任务实证由 Lead 核验后提供脱敏摘录，本文区分证据层级；未实测模型、未运行 Runtime 测试。

## 1. 为什么不是再加一句提示词

### 1.1 四个真实失效形态（脱敏）

来源：Lead 核验的同宿主另一业务仓库最近四个真实 TWR 任务意图记录及交付报告，2026-11-27 本轮提供的案例 A–D 摘录。以下数字、原话和行为是 Lead 提供的已核验事实，非本文作者直接读取外部任务目录所得；复核由 Lead 在原始记录中按以下字段/序号对照，不公开业务路径、类名或配置名。

| 真实链路 | 证据与定位 | 本方案对应机制 |
| --- | --- | --- |
| A：调度简化设计→实现→清理返工 | 用户原话：“1. 简化不需要支持配置热更 2. 设计实现过于复杂了，其实按我所想按索引名核对就足够了……”；设计 5 次修订，8 条约束/1142 字符，首条被写成所有调度配置启动加载、不再支持运行期动态修改；实现无修订、4 条约束/360 字符、2 条排除，首条排除变成“不实现配置热更新”。实现把既有四个时间窗/节假日配置的热更和每轮实时读取的回收阈值也冻结或删除。后来另开 6 项清理任务，前两条约束专修复原热更及实时读取，只对新增调度配置不额外做热更。 | 豁免只免除指明对象的新增义务，不扩大为对既有能力的禁令；明确的保留行为放验收，评审不要求补做豁免项。 |
| B：调度节点方案反复修订 | 原话 223 字符；7 次修订后约束由 4 条变 14 条/1908 字符，验收 9 条。约束第 3 条仍要求核对物理机与节点映射，第 5、8、10、12 条以“最新方向／修订…覆盖此前／…替代此前”为前缀同时留在当前列表。 | 逐槽覆盖，真实撤回与替换；原→新差异而不继续追加“最新方向”。 |
| C：容量优化方案 | 17 次修订，约束仅 5 条但 3477 字符，另有 9 条排除。约束混有背景用量和观测值、库表字段、缓存调用、位常量、分页及发布顺序等设计细节，还有清除历史版本、改写风格等排版指令。 | 区分批准的技术限制/最终验收与推导材料，详细设计和依据留对应制品；不把条数少误认为上下文短。 |
| D：数据迁移极限膨胀 | 96 次修订，90 条约束/35,273 字符，排除及验收均为 0；背景、通道差异、讨论与取舍全堆一个数组。 | 当前合同不是会议纪要，覆盖替换而非历史回放；保留独立验收及禁止槽。 |

**归因属于设计推断。** A 的实施偏差与清理方向是事实，证明把豁免强化成通用禁令风险真实；不能据此断定所有失败全由字段造成。B–D 证明表示层累积、混装问题，未逐条重建每轮最终合同，不能声称方案已实测修复或测得 token 节约率。

### 1.2 当前源码的直接证据

| 接缝 | 当前代码事实 | 直接影响 |
| --- | --- | --- |
| 任务语义 | [store.mjs:76–126](../runtime-v3/store.mjs#L76-L126) 初始化 intent、scope、journal；intent 有 rawRequirement、objective、constraints、exclusions、scope、acceptance、gaps、revisions、risk 和可选 expertReview，独立 scope 含机械 entry/completion。 | 原话已有位置，不需新文件；约束/排除自由文本未区分“不要求”和“不可做”。 |
| 修订 | [cli.mjs reviseIntent/intentAmendment:3850–3939](../runtime-v3/cli.mjs#L3850-L3939) 克隆原对象，objective/rawRequirement 可覆盖，addConstraint/addExclusion/acceptance/scopeNotes 按不重复字符串追加，gap 可追加或答复。实际修改才增 revision；准备事件携完整 intent；[cmdIntent:3953–3989](../runtime-v3/cli.mjs#L3953-L3989) 锁内先提交事件再写视图，[store:291–295](../runtime-v3/store.mjs#L291-L295) 用较新的事件视图恢复中断。 | “替代此前”写进字符串不等于机器替换。最小改造修当前列表操作，不发明历史账本。 |
| 授权 | [cli.mjs intakeSnapshot:832–865](../runtime-v3/cli.mjs#L832-L865) 计算完整 intent、scope、roles、packages 快照，不含 revisions；[956–1109](../runtime-v3/cli.mjs#L956-L1109) 按业务字段/数组义务匹配 user-direction 及实际写入口，删除或改变旧条目/次序须认领完整目标数组，纯增加可认领条目，并防简单 A→B→A 复活旧批准。[derive.mjs:99–143](../runtime-v3/derive.mjs#L99-L143) 重建最近核验授权；authorizedEffectiveIntent 当前仅 expertReview 特别取授权快照，其他语义取任务当前 intent。 | 有确定性授权链，新增槽必须进入该链，不靠显示标签或 quote 有值就放行。 |
| 确认卡 | [cli.mjs contractFacts/fieldProjection/intakeFacts/signIntakeApproval:1301–1520](../runtime-v3/cli.mjs#L1301-L1520) 输出中文完整合同、missing、待答/已答、相关用户补充、增量 diff、原 choices，不拼新式卡 Markdown；[derive.mjs:225–319](../runtime-v3/derive.mjs#L225-L319) 验事实版本 1、原始依据及投影摘要，损坏或未知版本不降级。 | 保留路线 Y（[确认卡布局方案](confirmation-card-layout-plan.md) §1–2、4）；改业务字段，不退回固定排版。 |
| 派单 | [cli.mjs dispatchCard:1774–1883](../runtime-v3/cli.mjs#L1774-L1883) objective、constraints/exclusions、scope、acceptance、本包/各包 done 构成验收基线；原始需求、全部 revisions 未注入。首派和续派全量变体同源；[505–520](../runtime-v3/cli.mjs#L505-L520) 在途取冻结正文，[2180–2181](../runtime-v3/cli.mjs#L2180-L2181) 记正文及 SHA，[dsh/tw-dispatch.js:113–119](../dsh/tw-dispatch.js#L113-L119)、[322–324](../dsh/tw-dispatch.js#L322-L324) 投递核对 key、摘要与原值。 | 不能只修 Lead 卡不修成员基线；不能用新条款改冻结的旧 key。 |
| 推进与复核 | [cli.mjs:4847–4874](../runtime-v3/cli.mjs#L4847-L4874) 真正推进前核授权并重推导；[derive.mjs:394–449](../runtime-v3/derive.mjs#L394-L449)、[538–573](../runtime-v3/derive.mjs#L538-L573) 待决静止、波次/门禁/在途守卫；[gate.mjs:77–115](../runtime-v3/gate.mjs#L77-L115)、[123–271](../runtime-v3/gate.mjs#L123-L271) 人门绑制品/评审指纹及裁决开关，检查产物、检查证据、独立评审和人工门；[waves.mjs:463–542](../runtime-v3/waves.mjs#L463-L542) 评审新鲜度主要是基线及报告提交序。 | 意图确认不等于已有制品已按新合同审核，简单换文字且字节/报告不变，旧人工门/评审不必然失效；须处置此接缝。 |
| 规则 | [rules.mjs:110–159](../runtime-v3/rules.mjs#L110-L159)、[222–286](../runtime-v3/rules.mjs#L222-L286) 用户同路径覆盖出厂默认、项目追加，按规范/红线/建议拼接；[348–402](../runtime-v3/rules.mjs#L348-L402) 固定确认提示及包内锁定工作职责。Owner/Challenger/Expert 默认规则本就要求当前验收、必要性/授权、证据，不自行扩需（见 §5.2）。 | 复用现有纪律及可 DIY 体系，关键槽词义不能由规则文件另行解释；增加多份长规则不能解决错分字段。 |

**包级接缝的独立核验。** [cli.mjs:857–863](../runtime-v3/cli.mjs#L857-L863) 的快照含包 done、writable、依赖，[1796–1798](../runtime-v3/cli.mjs#L1796-L1798) 对 Owner 和独立评审投影完成标准；[cmdPlan:4475–4523](../runtime-v3/cli.mjs#L4475-L4523) 允许无在途、无禁止待决时提交新计划及随后的授权；[decidePackageRecoveryCard:2893–2962](../runtime-v3/cli.mjs#L2893-L2962) 肯定恢复可提交整份候选，直接认领与计划同批提交，而 [effectiveIntakeIssued:33–39](../runtime-v3/derive.mjs#L33-L39) 确认候选须待匹配的 re-planned 才有效。仅修改已交付包 done、其 id/路径/字节与交付报告均不变时，原 reviewedPackages 的覆盖轮及 Expert 基线仍可能匹配；[packageInstancesOf:346–366](../runtime-v3/waves.mjs#L346-L366) 是轮次实例绑定，[roundLimits:426–455](../runtime-v3/waves.mjs#L426-L455) 消费它，并不是评审新鲜度检查。在完整工作流的无本阶段人门实施阶段（[engineering.json](../workflow/definitions/engineering.json#L5-L16)），现行推进可能据原评审通过新验收，故须将包级生效合同纳入 §4.3，不仅是 intent 字段。

## 2. 成熟做法能直接复用到哪里

以下为本轮真实搜索并读取内容。GitHub main 为本轮读取时源码视图，并非固定版本承诺；按路径、函数/段落定位，实施前核对目标版本。仅核验摘要的研究不引用未经核验的定量结果。

| 依据 | 已核验内容 | 直接借鉴与必要适配 |
| --- | --- | --- |
| [OpenSpec schema](https://github.com/Fission-AI/OpenSpec/blob/main/schemas/spec-driven/schema.yaml) Delta operations、MODIFIED workflow；[specs-apply.ts](https://github.com/Fission-AI/OpenSpec/blob/main/src/core/specs-apply.ts?plain=1) buildUpdatedSpec 的 REMOVED/MODIFIED/ADDED；[archive.ts](https://github.com/Fission-AI/OpenSpec/blob/main/src/core/archive.ts) 调用 | MODIFIED 要完整 requirement block，旧名不存在、头不匹配、漏已有 scenario 等拒绝；实现 nameToBlock.delete / set，不将新旧两份要求并列生效；相同 ADDED/已同步变更有无变更处理。模板另分 Context、Goals/Non-goals、Decisions、Risks。 | 直接借鉴“完整替换当前真值、保留差异和理由、幂等”，不搬入 requirement 名、Markdown 解析、archive delta 合并或强制 SPEC。现有 [AGENTS §19](../AGENTS.md#L50) 已注明 v3 OpenSpec Provider 尚未接入路由和 validate。 |
| [Spec Kit spec-template](https://github.com/github/spec-kit/blob/main/templates/spec-template.md)；[clarify.md](https://github.com/github/spec-kit/blob/main/templates/commands/clarify.md) Integration after EACH accepted answer、Validation | 模板分别给功能 MUST、验收场景、成功标准；clarify 将 Q→A 记入 Clarifications 后更新实际相应章节，明确替换不再成立的旧陈述而非重复，核验不留矛盾与未解决占位。 | 复用“澄清记录为来源，正文为现行条款”；TWR 已有 gaps/answeredGaps、intent-prepared、人工门，不另建澄清文件、5 问预算、constitution 或 hook；模板并非机器语义证明。 |
| [RFC 2119 §1–5](https://www.rfc-editor.org/rfc/rfc2119)；[微软公开 AGENTS.md 生成技能，Boundaries](https://github.com/microsoft/skills/blob/main/.github/plugins/deep-wiki/skills/wiki-agents-md/SKILL.md) | MUST 绝对义务、MUST NOT 绝对禁止、MAY 真正可选、SHOULD 可有理由例外；生成技能确实用 Always do / Ask first / Never do 三层。GitHub 官方博客《How to write a great agents.md》搜索命中但全文请求失败，故只用已读取的公开三层源码核验模式。 | 直接借鉴强度区分与升级：豁免是某义务不再必需，不等于推荐实施、全局许可或禁止。Ask first 已有 blocked、人工澄清和恢复，不新增一个审批槽。 |
| [ACC：AI Agents Need Memory Control Over More Context，arXiv:2601.11653v1](https://arxiv.org/abs/2601.11653)；[Constraint Drift，arXiv:2605.10481v1](https://arxiv.org/abs/2605.10481) | ACC 摘要提出有界在线状态代替全文重放，分离 artifact recall 和 state commitment，报告长程多轮评价；Constraint Drift 摘要把跨记忆、委派、工具、审计产生的约束弱化/丢失称为漂移，主张保持新鲜、继承、可执行、可审计状态，为研究立场/范式提案。 | 借用“当前批准态持续到达，候选及历史不冒充生效”；不接入学习型压缩器、向量记忆、独立 Constraint State Governance 状态、轨迹强化学习或 NLP 裁判。TWR 已有账本、确认凭证、物理沙箱。两篇仅核验摘要，全文实验细节及作者实现未核验，不给模型收益百分比。 |

## 3. 推荐数据与语义：一份现行合同

四槽为语义分类，**不是四份各自生效的文件**。保留 intent.json 及 journal，建议新任务形状（伪数据；键名供综合方案统一）：

~~~json
{
  "semanticsVersion": 1,
  "rawRequirement": "请简化新增调度，不需要配置热更，按索引名核对即可。",
  "objective": "完成调度简化",
  "acceptance": [
    "新增调度配置启动读取即可；按索引名核对。",
    "保持已有四类配置的热更新及既有阈值的每轮实时读取。"
  ],
  "waivers": ["仅本次新增调度配置不要求另外提供热更新能力。"],
  "prohibitions": [],
  "scope": { "entry": "implementation", "outputs": ["source"] },
  "gaps": [],
  "revisions": [],
  "risk": "normal"
}
~~~

本例以 A 初始简化原话的脱敏概括及后来的明确纠偏形成说明性目标合同；真实任务 rawRequirement 须逐字记录，不能用概括代换。第二条验收依据后续清理方向，非开局用户已逐字明确。若开局缺保留范围的证据，先问或按不改变既有未授权行为的职责处理，不把“不确定要不要保留”转入禁止。

| 槽位 | 定义与用法 | 不塞什么 |
| --- | --- | --- |
| 原始需求 rawRequirement | 初始用户原话，完整字面来源。通常不变；后续真实原话作关联补充及历史来源，不将助手改写冒充原话。 | 自己的归纳、会议纪要，不是独立执行权限。 |
| 必须满足/验收 acceptance[] | 当前批准的正向要求及必要正向限制，尽量以可观察结果描述，必要过程约束也须短且明确。任务验收和包 done 同向。 | 理想附加能力、未选择设想、观测数据或整段论证。 |
| 明确放宽 waivers[] | 本次、指定对象/动作及条件的“允许不做/不要求”。不完成该项本身不能成为未达验收；满足其他必要条件即可省略。不赋予在任务范围外实施该功能的权限，不要求拆掉既有功能。 | 禁止项、无对象的“放宽全部要求”、无依据退化、借此跳过 Expert/人门。 |
| 硬禁止 prohibitions[] | 当前任务明确不得做的事，含明确不纳入施工的对象或不可回归的范围，写明对象、动作、条件；不是一般“不做优先级”。 | 把“不需要新增某项”推成全局不允许保留；不是平台/项目固定红线的可覆盖副本。 |

objective 是一句目标，scope 的 entry/outputs、completion、角色、分工、可写范围、risk、expertReview 属既有任务合同，其中分包 done 是**实际必须满足的包级验收**，不能与进度信息/模型设置等同。scope.notes 只作适用对象和必要输入引用，不是第五规范桶；硬要求放相应槽，保留已批准方案文件的路径引用，不复制全文。包 done 细化而不覆盖全局槽、禁止或豁免；全局变化涉及的各包旧 done 及适用范围须同步清查，例如全局豁免已取消某义务，在同一适用对象上的 done 不得仍要求该项。Lead 用现有 intent、plan（含恢复候选）准备所有受影响条款和分工并核对同一个完整授权合同；若两操作暂不一致、待确认或者来源冲突，先停依赖推进，按原卡/澄清修正，不让模型任选其一、也不凭词匹配自动判语义一致。gaps 是待澄清项（问题/影响/建议/答复）；实际答复影响需求须同步修相应槽和包标准，不把建议或答复记录本身视为批准；gaps 生命周期、阶段跳转、Expert 设置既有要求不因分类放宽。

**强度与冲突。** 平台、项目、TWR 固定职责、实际可写集和合法阶段动作仍先成立。任务禁止项只能在用户明确授权、经过现有意图修订确认后撤回，不能被 waiver、done、报告、可写路径或讨论自行解除。必须目标、硬禁或豁免在同一适用条件下相冲突时，不机械删掉另一项或“取最严格”继续开工；Lead 澄清，成员按已有 blocked/escalate 停依赖工作。没列禁止也不是无限权限；省略某要求不是任意替代实现的权限。保留既有未授权行为是默认职责，不必逐项列为禁止。“不新增 X”仅在原话明确是范围禁令时为 prohibition；“不用为本次额外支持 X”是 waiver。范围或必要性有争议才 Ask first，证据核验照常。

**思考过程产物。** 研究数据、代码定位、候选结构、理由、性能分析、被推翻方向、后续建议、排版习惯留在相应方案/研究/评审制品、必要依据引用及报告；真实用户补充留现有准备/授权日志。已批准方案仍是方向基线，不因技术文档就降为可选。合同只留下影响做什么、怎样验收、可省略什么、绝不能做什么的当前承诺和最小引用。不得将过程大段塞入 scope.notes、objective、done、gap 建议以绕过。没有新增过程制品种类、状态或成员读取任务目录的通道，原有制品两分法不变。

## 4. 最小修订 Interface 与授权

### 4.1 按受影响槽完整替换，其他字段不动

复用 open/intent/decide，不新建命令。一个 JSON 参数 --contract（名称供裁决）传三个当前执行槽和可选 scopeNotes 目标数组；CLI --help 给全部形状。这里 contract 是字段补丁而非新的存储对象。原 objective、raw-requirement、risk、gap、answer-gap、expert-review/expert-stage、user-direction 仍按现有用途。以下为拟议参数：

~~~bash
tw open --name example-task --entry design --objective '调度简化方案' \
  --raw-requirement '这里填写用户完整原话' \
  --contract '{"acceptance":["按索引名核对"],"waivers":["本次新增调度配置无需额外热更"],"prohibitions":[]}'
tw intent --task example-task \
  --contract '{"acceptance":["按索引名核对","保留既有配置热更与阈值实时读取"],"waivers":["仅新增调度配置无需额外热更"]}'
tw intent --task example-task --contract '{"waivers":[]}'
~~~

- 新开缺省槽为空列表；修订**字段缺省＝不改，[]＝清空，非空数组＝完整覆盖该槽**，其余不动。scopeNotes 同理替换 intent.scope.notes；机械 entry/outputs/completion 不在此参数内。保留字符串实际值与次序；拒绝空白、非字符串、重复精确条目、未知键、重复 --contract、null、非对象/非数组，以及在新模式混用旧约束/排除/验收/范围追加参数。空对象/相同实际值不增 revision、不因调用次数重签；新用户授权来源确待登记时沿用无变更的准备机制；真正改回旧值不能凭旧指纹复活凭证。
- 新任务用新接口；旧任务原口径保留旧参数（constraints/exclusions/acceptance/scope-note 追加），新模式拒绝其旧形式并给正确新形状，不自动猜槽、不静默丢弃；add-gap 仍合法。CLI 要明确区分参数缺省与空列表，新参数实际进入校验；当前 FLAG_SPECS 未覆盖 open/intent（[cli:48–57](../runtime-v3/cli.mjs#L48-L57)），不能以为未知参数已自动被拒绝。新增一条也传该槽当前完整值，模型无需条款 ID、版本号、哈希、旧数组回显或编辑操作序列。
- 新任务 rawRequirement 第一次完整录入后保留原字面，未录入的准备期可补齐。更正/补充作为本次实际 --user-direction.quote，不能抹去先前原话。rawRequirement 仍进完整意图指纹。真实 quote 允许记录在现有 intent-prepared 事件，即使尚无可认领项（fields 可空对象）；只有原 covered＋proof 通过才是授权来源，未匹配 quote 不自动批准。只记录涉及当前合同准备/澄清的原话，纯讨论不再进合同副本。
- 人工门实际返工选项的 --user-direction.amend 增 contract 对象，走同一验证、覆盖函数；不能在普通 note、accept、结束或其他卡答复夹带。所有路径均复用 intentAmendment，不能由 decide 另写一套。在途安全见 §4.3。

为何不用条款 ID/JSON Patch 或整份 intent 覆盖？OpenSpec 产品 spec 需要按 requirement 名定位跨版本块；日常任务简短列表没有必要让模型记稳定 ID、索引、编辑操作和版本先决条件。完整 intent 覆盖易误删无关字段或 scope/模型设置。按槽替换用现有 diff 自动显示变更，漏删风险与输入成本折中；待有证据表明需要很长列表独立并发编辑时才考虑条款级方案，非本轮必需。

### 4.2 一次授权核对，由现有流程确定当前生效值

拟议把合同规范化、业务字段提取集中为小纯函数（优先在现有模块复用；CLI/derive 若需共用则置 runtime-v3/domain 单个小模块），删除它会使多个调用方分别解释分类，不是无行为的转发层。对外仍 CLI，不另套 schema/LLM 校验器。

1. store.initTask 写新字段，维持首开/修订/回执丢失后的日志与视图恢复语义。cli.intakeSnapshot 对新模式将 semanticsVersion、三个原值数组、rawRequirement 纳入完整快照；既有 scope/roles/packages/gaps/risk/expertReview 不减项。revision、原话历史、展示排版不进入现行值指纹。旧模式快照字节不变。checkIntakeFacts/parseIntentAmendment 与 open/intent 按模式同步检形，现有任务锁内执行，不在 deliver 后另设校验。
2. intakeBusinessFields 增 intent.waivers/prohibitions，acceptance/scope.notes 仍按字段认领，版本由工具生成而非用户义务；复用 intentObligations、matchesClaim、latestPreparationFor、directIntentEligibility。纯新增可认领具体条目，删除/重排/修改须认领完整结果数组（清空认领 []）；没有把“覆盖此前”当授权。waiver→prohibition 须同时移出原槽、新增目标槽，两种义务都核对；尤其删除禁令不能只通过新增一个放宽项冲销。quote 不覆盖的值仍列 missing/待答，按原卡确认；有语义歧义 Lead 先澄清，不补造 quote 或把自己的建议当答复。
3. 仍以 intent-prepared→intent-authorized 或原意图卡签发→实际 decide（原 ID、选项、完整指纹）承载授权。derive.latestConfirmedIntake 对新模式直接授权重验新增槽及包业务验收字段的实际变更义务与 covered 来源（参照现有 expertReviewChangesCovered，使用与 CLI 同源的纯函数，含清空/移槽/改回保护）；不可核验基准回现有完整重签路径，不把缺字段当空槽。工具核结构和实际值与调用方来源匹配，不能鉴别用户是否真说过话或自动判断自然语言同义/矛盾；仍需 Lead、独立评审及现有用户门。
4. 新模式派单业务合同从核验通过、且同实际登记计划及当前意图匹配的有效 intake snapshot 读，而非草案；各包 done 与范围用该同一生效合同，不能用新全局、旧包标准或尚未提交的候选混搭。新波仍经原推进核对才生成。derive.authorizedEffectiveIntent 保留专家设置的已生效判定，对新语义读同一授权态；拟议卡看拟议值。无有效授权不派新合同、不以磁盘拼旧卡。新增槽纳入刷新/候选恢复的原 intake 绑定，变更后按既有指纹/前置判断失效，不改变各卡批准效果；包计划实际提交与授权的接缝见 §4.3。
5. intakeFacts/currentIntentNotes 选取与当前条款/澄清有关的实际原话；无直接覆盖但经卡确认的相关真实补充也应随卡供核对，非授权 quote 只作核对数据，与 covered 隔离。可在原 intent-prepared 中用实际 changes/covered 的最新有效字段变更选择来源，被撤回/替代者留历史、不进每卡；不能仅因文字碰巧重现而复活旧来源。确有争议的原话与当前补充完整呈现，不用摘要代替。相同值重复调用不增长有效数组或重复签卡。

### 4.3 修订影响已有交付或待决工作：全局和包级合同同一保护

当前 gateCheck/reviewChainFingerprint 不见完整执行语义（§1.2）；仅核对新的全局槽而不核包 done，或“先确认新意图，再用旧会审立即过门”，都不成立。以下推荐兼顾阶段内实际纠偏和已有评审，不为历史其他问题重写波次机。

- **安全切换。** 首派前正常核对后开工。已在途的冻结旧 key 保持原字节与职责，实际执行语义变化的 cmdIntent、人门 amend、普通 cmdPlan 和恢复卡实际提交（decidePackageRecoveryCard，含直接认领候选及先确认候选两路）在锁内不得与未结波并发切换；普通 plan 已有在途保护，候选准备本身不切换，实际肯定提交需同样重验。先停依赖动作、旧波安全结束或合法 retire 并确认旧写者停止，保留旧制品/报告，再修订和授权（或退出/重签恢复卡）。同值/只记来源不增加本项阻碍；不重写旧派单，retire 不等于物理停写。
- **生效对象。** 本阶段有交付时，新的必须/豁免/禁止、适用范围或包的实际完成标准改变，经原授权链生效后，旧 Owner 完整清单仍保留，但须按新合同取得独立评审和必要裁决。已有制品满足新合同可直接复审，无须制造文件差异。不得把已移出包的旧报告继承给新包；若改变可写范围或移包涉及既有制品归属迁移且原机制无法合法处理，停下按现有恢复/用户授权重开，不新增制品转移。旧报告、裁决、blocked、轮次预算留审计，上一阶段已完成批准不追溯改写；需要重开历史阶段走现有合法返工或用户明确授权的新任务。
- **同一执行语义投影（拟议）。** 从已核验的完整授权快照，比对 objective、acceptance、waivers、prohibitions、scope.notes，以及实际适用的单 Owner 首派/本阶段可写范围；有包时比较全当前计划按 id 的包集合及各包 done、writable、dependsOn（各列表保序，使用现有规范化实际值，包序的纯展示/派发排序、model/effort/roles/risk、原话和历史不是新增业务要求，仍按既有授权及选模规则处理）。这是一个只读纯投影，不是新增合同存储或每包状态；包级适用范围及完成标准与全局槽同为有效要求，变化不能被当作只改进度。组合评审本就判断已交付包接缝，为避免额外按包维护新鲜度状态，任一实质业务字段变化统一使**当前阶段全部实际已交付且仍属计划的组合**需要重新 Challenger/必要 Expert；未交付包不因复审变成缺件，不自动重派全部 Owner，也不为纯选模副作用增加评审轮。
- **何时推动 executionFloor。** latestConfirmedIntake 共用核验后的授权链，按有效合同生效顺序纯推导最后一次上述投影实际变化的 journal seq。普通 plan 已写 packages-planned/re-planned 但待意图确认时不生效；已授权完整 snapshot 与实际登记的规范化计划/当前意图匹配后才可执行，取对应授权与实质计划提交两者中较晚的序号。候选恢复以实际恢复 decide 中同一 decisionId、匹配 planDigest 的 re-planned 完整计划事实为提交锚：显式候选卡 accept 只确认候选、未提交不进执行态；直接方向分支虽在同一原子批内先写 intent-authorized，也必须等该批计划提交事实，取实际提交与有效授权较晚的序。不能用 latestConfirmedIntake 的候选接受序直接当计划生效序。保留现有授权/恢复绑定口径，不新增事件；按 store 的日志计划重建事实而非 packages.json 写回时钟。初次有效基准或不可核验后重建取本次生效序；A→B→A 若 B 确实生效，旧序不复活；仅候选取消、同值、只有模型变化均不推动此序。旧语义模式不启用；新模式实际计划与授权不一致、缺确认或可信基准时，原 intake 恢复路径阻止新派/肯定推进和人门批准，run/gate 只读给出待授权原因而非声称新合同已评审。
- **同源评审选择。** waves.nextWave、gateCheck、reviewChainFingerprint 共用当前评审证据选择：当前评审/裁决只取实际 dispatched 晚于 executionFloor 的本阶段报告，同时保持原基线身份、提交序、覆盖包、非作者和裁决条件；不能按 report-committed 新时间将迟到旧 key 算新评审。旧评审供历史、复核上下文和续派身份；旧 Owner 清单、checks、blocked、恢复承诺、轮次/额度按原机制判定。候选涉及其他包时比较整份实际提交计划（不是只比较恢复目标包）；[effectiveBlockedSet:272–283](../runtime-v3/waves.mjs#L272-L283) 仍只认匹配 key/ver 的 blocked-resolved，移出包退出当前集合不等于替其解除记录；[packageInstancesOf](../runtime-v3/waves.mjs#L346-L366) 和 [roundLimits](../runtime-v3/waves.mjs#L426-L455) 的原实例额度绑定不作为评审新鲜度凭证，原授权额度可按既有规则过期，但不能因修改合同自动增加轮数。保留同职责 continuation、有新 key 才用新完整基线；已有实际人门 rework 决定且未消费的 F5 Owner respond 保持原绑定优先，完成后再复审，不能因过滤旧评审跳过待执行返工。复审发现缺陷走原 findings、按包返工与收敛预算。落点：[waves:463–652](../runtime-v3/waves.mjs#L463-L652)、[derive:449–539](../runtime-v3/derive.mjs#L449-L539)、[gate:77–115](../runtime-v3/gate.mjs#L77-L115)、[173–195](../runtime-v3/gate.mjs#L173-L195)、[224–268](../runtime-v3/gate.mjs#L224-L268)。
- 新模式人门签发和批准保留原双指纹及 expertRequired，附工具派生的生效合同序（机器内部，旧记录不加）；humanDecisionFresh 同时比较，不变卡样式/用户参数。CLI currentReviewFpOf 与 gateCheck 同源，runStatusCard、runTransition、describePendingCards、cmdDecide、cmdGate 同源消费。合同实际改变后未决旧人门经原 superseded＋重推导回新评审波，旧肯定答复拒绝；已批准旧人门不充当前批准。真实 rework 与 amend 同批时保留未消费因果。其他绑定旧评审依据的技术分歧/轮次卡只按原失效、重签或安全结束路径，刷新、恢复、换模型按各自绑定和前置，不借新合同扩权、解除其他 blocked 或省停写义务。**无本阶段人门也须重审**，不能依赖下一阶段或最终人工验收补救。

检查仅在既有工具与阶段门，从 journal、报告和凭证重算，不增成员报告字段/审批卡种。精确并发和 F5 组合须实施回归，现均非已实现。若综合方案优先更少代码，可选**受限修订窗口**：全局实质变化仅允许本阶段首派前，或实际人门 rework 且原 F5 能保证新 Owner 响应与重新评审时；普通 plan 可在本阶段首派前提交实质包合同变化；首派后普通 plan 与候选恢复凡改变上述包/适用范围投影（包括只改已交付包 done，或候选改变非目标包；blocked 后不能借 retry/remove 例外绕过）均不得实际提交。现有 amend 不支持计划替换，不能假设普通 plan 会自动触发人门 rework。准备阶段能判定超窗口即同步拒绝，实际提交锁内再次核对，说明受影响包与原始事实；未提交不改计划、制品、报告和 blocked，原候选安全取消可用；同业务投影的选模、恢复无计划变更等仍按原规则。若用户坚持调整，先安全停止本阶段、明确授权继续的新任务（引用原制品作为输入，旧评审不转移）；用户实际选停/取消、或明确要求且符合原归档条件时按 [cmdArchive 的 partial 形态](../runtime-v3/cli.mjs#L4131-L4141) 保留既有成果，不自动终止或归档。此备选减少波次选择改动，却限制包括带新计划的 blocked 恢复在内的阶段内纠偏、增加重开与复核成本。不可选择“任意时刻改且认可旧评审”的伪简化。

## 5. 一份语义，两种投影（保留确认卡布局）

### 5.1 人看确认卡：沿用路线 Y

当前路由为 kind、factsVersion: 1、facts、原 choices 和 binding。推荐新模式仅对意图合同用 factsVersion: 2（拟议，为识别不同必要字段，不是布局引擎换代）；老意图/刷新/恢复仍 v1，历史 Markdown 原分支。若删 constraints/exclusions 却仍声称 v1，旧 Lead 可能遗漏陌生槽；若双写字段则重复事实且可能误读。保持签事实、不签屏幕、原 ID/选项/凭证，不增 type 或固定 Markdown。

- contractFacts 新模式给 objective、acceptance（必须满足）、waivers（本次明确不要求）、prohibitions（明确不得做）、scope、roles、packages 或 singleOwner、expertReview（如有）、rawRequirement、相关 userNotes。空数组结构显式；人读空项可合并短提示、不单设空标题；不得把空当缺失。fieldProjection/FIELD_LABELS/intakeFacts 同时扩展新字段映射、missing、diff 增/删/改（清空、移槽、整组认领），保证实际未授权值不隐藏，原快照比较而非显示值比较。
- derive.factsShapeValid、rawConfirmationValid、confirmationProblem、freezeConfirmationFacts、acceptedIntakeFor 配对校验已知卡版本与 snapshot 意图模式，严验原值三数组与投影一致、完整选项及摘要；保留 bindingDigest/projectionDigest/intakeFingerprint。不将任意 v2 或未知版当旧卡处理。首签、重签、直接登记后完整卡、候选恢复卡、同 ID 读回均走同源投影。DSH 只透传、更新说明及已知版本识别，不设第二套渲染器/校验 schema。
- Lead 首屏：一句目标→必须满足→明确放宽→硬禁止→当前阶段/入口/结束方式/逐项产出/实际可写范围；长项逐条平铺，保持角色三行与分包五项，技术裁决任务默认及阶段覆盖完整。增量先原→新及影响、待确认/已授权分开，未变从本卡完整 contract 核对；普通首卡已展示值不重复抄 missing，待答/已答分开。原 choices 不重编号不增删，原话及相关补充后置，宿主未验证安全展开则尾附全文，不以摘要代换，原值字面化。实际原 ID、多卡、前置、失效、紧凑自然文本与单层列表均保留，见[Lead 决定规则](../team-work/rules/lead/decision/index.md#L5-L16)。其他卡样式和决定语义不动。

人读示意节选（不是冻结模板）：

**目标：**完成调度简化方案。

**必须满足**
- 按索引名称核对。
- 保留既有四类配置的热更新和阈值实时读取。

**明确不要求：**本次新增调度配置无需额外热更新。

**明确不得做：**本例无额外明确禁令，固定写边界仍成立。

后续仍是原范围、分工、待答、原选项与完整用户原话；示例保留要求来自实际后续纠偏，首轮无依据不得虚构。

### 5.2 成员看派单：当前批准值到达，不重放历史

- [dispatchCard](../runtime-v3/cli.mjs#L1774-L1859) 的验收基线改为任务总目标（背景）／必须满足／明确放宽（不强求，不推相反禁令）／明确不得做／范围及本包 done。三角色同一合同词义和已生效包计划，共同硬项不因角色省略；Owner 仅负责本包；组合评审仅覆盖本轮已交付包，按当前批准的 done 而不按上轮旧标准判断，不用包 done 变相要求豁免项。默认继续不整段传原始需求和历史补充给每位成员；Lead 卡有完整来源，现有阶段制品引用承载必要证据。若实际研究输入必须看原话，用既有上下文或制品最小必要引用，标明来源数据，不是另一份活跃规则。
- 新派、续派及全量恢复变体各携当前完整批准基线一次，简短说明“本轮基线取代历史同字段方向”；旧 findings、blocked 原因或原会话建议不升格为现行义务。冻结原 prompt/promptFull 与摘要保持，已发旧 key 不按当前规则重写；下一轮新 key 才用新值。
- [rules.mjs lockedWorkflowContract](../runtime-v3/rules.mjs#L354-L402) 只增加一条适用于新模式、不可被 DIY 覆盖的词义解释（拟句：“以最新实际派单的批准验收为准；明确放宽只免对应义务，不是拆除旧能力、扩大范围或违反硬禁止的授权；不把原话、历史意见或过程材料当成新的有效条款；冲突或必要性有争议按原 blocked/escalate 处理。”）。这是固定事实解释而非新的协作策略，不在三个角色重复整段。无分类信息的旧任务仍用原标题，歧义要澄清。
- 工厂规则最小修既有句：[Owner](../team-work/rules/owner/README.md) 核验验收、禁止，豁免可省且不自行破坏原能力；[Challenger](../team-work/rules/challenger/README.md) must-fix 说明未满足当前验收/禁令或确实阻塞目标的证据，缺豁免项本身、历史建议及未选设计不成 must-fix；[Expert](../team-work/rules/expert/README.md) 同基线判断，真实重大风险和分歧照旧处理，不能凭豁免强行接受缺陷；[Lead 规则](../team-work/rules/lead/README.md) 与 [SKILL](../skills/team-work-v3/SKILL.md) 指导先分类、覆盖、核相应授权再派。保留原三层选源、懒加载、固定职责和授权争议暂停，用户公共规则覆盖默认时关键槽词义仍在固定段。DIY 不能改变硬禁止或授权。讨论不再临时写规则文件。

## 6. 兼容、失败与不变量

**建议新任务新模式，旧任务原义运行完，不自动分类迁移。** 用 intent.semanticsVersion: 1 识别新数据，不改变 scope.intakeVersion: 2（既有授权保护版本）及机械阶段范围。无标记保留旧快照、旧卡和原指纹，不根据中文“不要/不支持/不仅”等词自动分类，更不填空数组改变旧指纹。未受保护旧任务维持原恢复；确需清理旧任务语义，保留原记录后由用户明确批准新任务或单独过渡方案，不暗承诺任意在途迁移。未知版本、非法混合模式 fail-closed 并指引恢复；新版可核验历史待决卡原文和原 choices，不承诺旧二进制读新契约，CLI/DSH/skill/rules 同批部署。

| 不变量/失败 | 处理及恢复（拟议） |
| --- | --- |
| P1、I3/I4：目录即状态 | intent/journal/decisions/报告仍为事实，当前槽覆盖而历史不删；有效评审序从授权事件推导，不建 contract.json、审批账本、ACC 缓存或平行会话状态。archive manifest 的现行摘要改为新槽或旧模式原样；不新建全历史归档。 |
| P2/P3、I5/I6：同步检查、阶段门 | CLI 入参拒绝给真实缺件、正确形状，未提交修订；待澄清/授权走原意图卡或 blocked 升级，不新增工具、异步语义裁判。结构检验不是语义证明；实际制品、检查、独立评审、必要 Expert、人门仍在。 |
| P4/P5：语义与单一来源 | 不让模型填 digest/条款 ID/版本/证据 ref 或手工 diff；工具 help、同一修改/快照/投影及短词义规则避免多处解释；DSH 选模及深工具 Interface 不改。 |
| P6、I8/I10：行动权限与最后有效制品 | 硬禁是语义合同，不是新机器权限语言；行动仍由沙箱/Hook、实际可写范围拦截，deliver 路径校验、快照/restore 不变。不声称自然语言能自动阻止目录内语义越界或外部操作。越界、不足或冲突先停，原报告和快照保留。 |
| I1/I2/I7/I9：身份、人工静止、路由 | 稳定 task 名、路径安全及实际卡 ID 不变，完整指纹、原选项、同源重验；过期旧 ID 不复活、候选未消费或前置未满足不推进，不轮询不代答；SPEC/E2E route 原样、人门不降级、已完成/归档不再开。 |
| 失败/回执丢失 | 原 withOwnerLock、appendEventsUnlocked 日志原子提交和视图读回：提交前完整校验，提交后 intent.json 写失败则以日志中完整 intent/revision 序恢复；重试同值不多写、不重签、不把候选当批准。拒绝或恢复不覆盖原有效制品。新投影坏件且原依据可核验才原入口重签；依据坏、未知版不猜测或降级，提示核对账本/用支持版本。 |

兼容成本主要在新旧授权和卡分流，不是字段数。最小升级也须保留旧有效卡与快照核验，不批量改名解决历史含混。跨进程写者安全、旧任务任意格式迁移或其他历史缺陷独立立项，不借本案扩权。

## 7. 实施顺序与验收计划

仅在用户批准综合方案后，按以下小批另行派发；不是本轮写授权。

| 顺序/预计文件 | 改动及影响 |
| --- | --- |
| 1. [runtime-v3-cli.test.mjs](../tests/runtime-v3-cli.test.mjs)、[runtime-v3-core.test.mjs](../tests/runtime-v3-core.test.mjs)、[runtime-v3-invariants.test.mjs](../tests/runtime-v3-invariants.test.mjs) | 先建新旧形状、覆盖/清空/同值、授权、过期旧评审反例，不改真实任务。 |
| 2. [store.mjs](../runtime-v3/store.mjs)、[cli.mjs](../runtime-v3/cli.mjs)、必要时一个纯合同 helper | 初始化、唯一参数面/help、reviseIntent/intentAmendment/parse/snapshot/businessFields/obligations、原话来源、日志与归档摘要；不改 deliver/review 参数。 |
| 3. [derive.mjs](../runtime-v3/derive.mjs)、[gate.mjs](../runtime-v3/gate.mjs)、[waves.mjs](../runtime-v3/waves.mjs) 与 CLI 同源评审计算及 cmdPlan/decidePackageRecoveryCard | 全局/包级实际生效合同投影、计划提交与授权序、当前阶段评审序、人门与 F5 接缝；普通、候选提交均受安全切换约束，原包恢复/额度绑定、旧快照和 Expert 四态不动；选择受限窗口时两种计划实际提交同受 §4.3 限制。 |
| 4. [cli.mjs](../runtime-v3/cli.mjs)、[derive.mjs](../runtime-v3/derive.mjs)、[dsh/tw-tool.js](../dsh/tw-tool.js)、[dsh/tw-dispatch.js](../dsh/tw-dispatch.js) | 中文合同与差异、新旧事实版本、待决/失效、派单投影；DSH 只同步说明、已知版本识别与透传，不重写冻结投递、选模及卡面布局。 |
| 5. [rules.mjs](../runtime-v3/rules.mjs)、[lead/decision](../team-work/rules/lead/decision/index.md)、[lead/README](../team-work/rules/lead/README.md)、三角色规则 (§5.2)、[SKILL](../skills/team-work-v3/SKILL.md)、[scenarios](../skills/team-work-v3/references/scenarios.md)、[rules](../skills/team-work-v3/references/rules.md)、[topology](../skills/team-work-v3/references/topology-and-cost.md)、[dsh-orchestration](../skills/team-work-v3/references/dsh-orchestration.md) 相关段落 | 词义、任务分流与新旧字段/版本/命令同步；固定职责、版式、懒加载、权限及报告不变。若新增 helper/正式文档按仓库规则同步 [file-inventory](file-inventory.json)、说明和 Roadmap，不扩写其他能力。 |
| 6. [runtime-v3-topology](../tests/runtime-v3-topology.test.mjs)、[runtime-v3-dsh](../tests/runtime-v3-dsh.test.mjs)、[dsh-dispatch](../tests/dsh-dispatch.test.mjs)、[runtime-v3-rules](../tests/runtime-v3-rules.test.mjs)、[runtime-v3-rules-lazy](../tests/runtime-v3-rules-lazy.test.mjs)、[repository-contract](../tests/repository-contract.test.mjs) 与现有 e2e 矩阵 | 定向核查 CLI→卡→决定→波次→宿主冻结派单，随后完整测试及独立复核。旧方案的历史文字保留，活动接口断言更新，不引入新测试框架。 |

须覆盖的反例（尚未执行）：

| 场景 | 可观察通过条件 |
| --- | --- |
| A 脱敏真实故障回放 | 从原话和范围分类“本次新增配置无需额外热更”，成员不把它当现有热更/阈值实时读禁令，评审不强求豁免；真改坏既有行为才按验收/范围证据返工。明确“禁止新增热更机制”才进硬禁，不软化。 |
| B/C/D 多轮替换回放 | 修订后仅当前有效条款进卡、派单/续派；历史、原话仍可核对，背景和推导留制品；载荷不随被替代历史线性累加。覆盖空槽、缺省槽、移槽/改回、同值、多行及逗号、未知/重复/混旧参数；未确认建议不自动成为义务。 |
| 完整授权及候选 | 新增、移除、硬禁转豁免的覆盖/未覆盖对照；只有实际值匹配才直接登记。原 ID/原选项幂等，迟到/错 ID/指纹变化拒绝。直接授权后首张完整卡，基准不可信回完整卡，候选恢复和刷新绑定，新旧事实版本、未知版/坏投影、历史卡原选项。 |
| 在途、中断、并发 | 首派冻结、续派/全量恢复同 key 原字节；实际修订不与未结波并行切换；停写证实后发新 key；同值/丢回执/并发重复修订单次提交，无部分清空；run/gate 只读，待决不派发、错误保留有效制品。 |
| 评审新鲜度 | 同字节旧交付已 accept 后改变必须/禁令/豁免：旧评审、人门不可直接过门，按新合同重新 Challenger 和必要 Expert；新评审接受无需制造字节差异；迟到旧 key 不算新证明。人门 rework+amend 仍消费 Owner 响应；blocked/额度/恢复不绕过；真新字节旧评审与批准仍失效。 |
| 包 done 单独变化（无人工门反例） | 完整工作流的实施阶段，包 A 已交付并获 Challenger/必要 Expert 接受；id、路径、字节、全局槽、包轮均不变，仅把已授权 done 从“核对名称”改为“核对名称及空结果”。推荐路线：普通 plan 准备/授权前不执行新标准，获准后旧评审不足以通过，按新 done 重新组合评审/必要裁决；有证据满足可同字节通过，不强派 Owner；不满足则按原 findings 返工。受限路线：锁内拒绝已过窗口的实际计划提交、明确 A 旧→新与恢复/重开指引，无 re-planned 或新批准。相同计划和只改 model 的对照不推进 executionFloor、不给新额度；全局豁免与包 done 相冲突时先同步修订或澄清。 |
| 恢复候选涉及非目标包 | A 已交付且旧评审接受，B blocked；恢复 B 的候选同时改变 A.done，另一个仍在计划的 C 可保持 blocked。准备卡、单独候选意图 accept 或取消均不提交计划、不刷新当前评审、不解除 blocked；分别覆盖直接认领与候选卡两路。推荐路线在实际恢复肯定提交时才生效（匹配完整计划提交序），A 旧评审不能证明新标准，必须经新评审/必要裁决后才推进；只 B 的目标 key/ver 被解除，C 继续 blocked，原报告、额度不被自动刷新。受限路线在准备及提交守卫拒绝超窗口的整个候选、新计划与解除记录均未写，允许取消后重做无合同变化的合法 retry，或经用户明确方向安全停止并重开；在途/迟到旧卡及丢回执重试不改变这些判据。 |
| 布局和规则 | 控制台/DSH 新卡事实及 choices 一致，首屏、原话后置、长值、多卡原 ID、无法可靠映射先停；历史读回不改账本；公共覆盖/项目追加和缺规则不覆盖固定词义；新派/续派/恢复均同一批准槽。 |
| 模型实际行为与成本 | 隔离宿主用脱敏 A–D 短/长样本比较真实提示及产物，记录误删/漏保留/强求豁免、漏送硬禁、超范围返工、实际 token 和轮数；以制品与报告为准，不把格式断言说成模型遵循实测。 |

## 8. token、复杂度与可抉择项

**可量化的是载荷，不是模型收益。** 当前 dispatchCard 每次成员投影全部约束；续派还有可恢复全量变体，宿主实际选择一种。D 的约束正文独自 35,273 字符（不含标题/其他项/规则），若发送该版本 N 次，仅此为 35,273×N 字符，不能把两种冻结变体当必然两次模型输入。新模式约为当前有效验收/豁免/禁止的长度加必要引用、少量标签/固定解释，只随实际有效要求增长。没有 B–D 最终逐条归类，不给实际节约百分比。容量敏感性例：若 35,273 字符历史堆叠实际只需 10 条×80 字符现行合同，则该段为 800 字符＋标签（条件示例，非历史实测）。中文 token/字与模型分词、缓存、余下上下文相关，不能把字符直接换算为 token。原话/相关补充在确认卡仍完整显示；journal 仍保存历史及冻结正文，存储不变成常量；覆盖单槽也可能比追加一项多一次输入。收益集中每次成员派发、语义核对及减少因旧要求矛盾导致的返工。

计算：新槽形状检查、覆盖、精确去重及摘要的新增工作近似与有效文字/条数线性（Set 去重）；现有授权匹配和 diff 算法继续（LCS 有 before.length×after.length >100000 的整组差异退化上限），不宣称所有核对严格线性。评审序随既有授权链、实际计划提交与报告/journal 推导，不增模型参数或后台探测；为保持单一组合判定，包级业务变化也可能重评未直接修改但已交付的其他包，成本是一次组合 Challenger 和必要 Expert（若有缺陷才进入原 Owner 返工，不凭空加轮）。字段本身低复杂度，较大代价在新旧授权、清空/移槽认领、事实版本和真实合同变化后评审新鲜度回归。与只改提示相比中等复杂度，但比另建规格/权限解释器低。

| 待用户裁决方向（供整合） | 推荐及代价 |
| --- | --- |
| 语义组织 | **四槽，原话＋acceptance/waivers/prohibitions。** 只修提示词和已有 append 便宜却不解决 B–D；如必须保留旧字段名改词义，仍需版本分流，不得无迁移重新解释旧数据。 |
| 修订粒度 | **按槽完整覆盖、[] 清空。** 借 OpenSpec/Spec Kit 替换原则，不搬 requirement ID/patch DSL；按条 patch 对超长数组输入更省，但增加操作复杂度和漏删；整份 intent 覆盖易误动其他项。 |
| 原话、过程材料 | **保留首次原话＋关联真实补充，历史与现行槽隔离。** 默认不全量传每位成员；若要求成员每轮看到完整原话，须标来源数据、当前批准优先，接受额外 token。不接 ACC/治理框架，不删确认必读事实。 |
| 何时重验、兼容 | **有版本的新任务用新语义，旧任务原义完成；全局或已生效包标准改变后当前阶段按新合同重验评审，沿既有门及恢复。** 低成本选项限制首派前及原有人门返工的全局变更，首派后普通 plan/候选恢复均不能提交实质包合同变化（§4.3），其余停并以获授权新任务继续，减少 waves 改动但限制中段及受阻恢复、增加周转；均不自动迁移旧条款或重开历史阶段。 |
| 卡结构 | **仅新增意图合同用新的已知事实版本，保持路线 Y 和原凭证。** 老意图、刷新/恢复仍 v1；双写旧槽、仅显示未入指纹别名易遗漏豁免/硬禁或造成人机认可不同内容。同批更新 CLI/绑定/技能和回归，不增客户端卡片引擎。 |

本视角与“四类语义桶＋覆盖更新”交叉印证的核心：用现有 intent 当前值明确强度，用既有日志保存过去，用原指纹决定授权，用同一事实给人和各角色。真正所需自研是 TWR 的授权、评审新鲜度及冻结投递接缝，不是并行状态、规则 DSL 或模型内存系统。综合方案若选择不同字段名或受限修订窗口，仍须明确空值、来源认领、旧卡、旧评审和恢复以及真实案例预期，不只交付字段列表。
