# TWR 工具形态简化、防呆确认与提示优化（任务 2）

设计基线：已提交的 `5a31b8a`（keyseal/1）。本稿是任务 2 唯一拟提交人工批准的设计正文；以下新命令、数据增量、回执以及验收结果的期望值均为**拟议合同**，不是已经实现的功能。[三任务规划 §2](twr-post-blind-three-task-roadmap.md#L36-L43) 与本次用户明确要求同包治理帮助、彻底移除历史语义追加参数，是范围依据；[任务 1 批准正文](twr-core-auth-gate-design.md) 的权限/门禁不变量继续有效，历史归档仅用于追溯问题，不自动把归档稿中的其他设施纳入任务 2。

## 1. 核心方向与必须先定下的决定

**让模型只选择它真正知道的业务事实：先声明范围、按需推进；查状态不会暗示它应继续写入；交完整清单但不必为了保留旧文件取得修改权；恢复字节须明确确认；专家分别回答技术是否已定、这版交付是否合格。** 不再用提示文字补偿工具本身的歧义。

- 查询：主入口变为 `tw status <任务>` / `tw gate <任务>`；保留 `run --task` 及两查询的旧命名地址作为同一只读别名，不保留其诱导性下一步提示。推进仍仅使用 `tw-dispatch({task})` 或终端 `tw dispatch-plan --task <任务>`；查得可推进不代表获准推进。
- 计划与授权：单 Owner 的首次/改变范围统一在 `tw plan` 低频入口；推进不收范围。**阶段合同上界、本次写界、当前材料清单是三个不同的事实**：临时缩权不改合同，不把上一版材料移出；真实材料交付前的结清/作废/受阻重派也不恢复宽界；选择实际替换后，旧派单不能再用旧宽权发布新材料。保留通过精确的 keep 登记权核原摘要；移出只按实际生效的 unlist 权处理。仍由 Task 1 的 resource/life、钥匙派生规则、StageProjection、ActionPlan 与 commitRecipe 负责，绝不因省参数扩大权限。
- 风险操作：restore 默认只预览；仅显式无值 `--confirm` 且实际源、目标、写者、授权合规才写原始字节。沿 archive 的低成本防呆方式，不把第二次调用等同于可信签名，不增持久化预览卡或二套授权体系。
- 收单：新默认语法为 deliver 的字面重复 `--path` 和扁平检查项；Expert 用 `--technical` + 条件 `--form`，保留原报告模型的 12 个合法组合和 3 个拒绝组合。技术待决是等待实质输入；尚无候选的原范围补证复用定向取证确认，只派确切获准工作，不再给无效的加轮选项。保留独审、裁决、材料版本、检查欠账和签封语义。
- 切换：清除历史意图追加写入参数、amend 对应旧键及所有活动纠错入口；不承接旧任务写入。帮助、执行语法、原生绑定及帮助测试同包、同一发布集合切换。已有 keyseal/1 冻结成员正文使用的合法报告语法仅经同一规范化入口兼容，不继续主推；低频查询及运维帮助按需展开。

## 2. 改与不改：四类问题分流及运维界面

| 归位 | 本任务处理 |
|---|---|
| ① 本轮代码必解 | 查询中误导推进、地址歧义、旧范围参数被悄悄忽略、阶段范围错继承/同轮失败重派扩界、缩权后原材料静默脱离/被脏字节取代、无权一键覆盖文件、Expert 合法格错误分流、待决卡无实质恢复出口（含原范围内尚无候选的缺证）、帮助与实际参数/角色/回执不一致。现有原子批次、锁内前版校验、父钥匙撤销/次数、并发互斥及证据新鲜度必须保持。 |
| ② 用界面设计消除 | 只读与推进用不同投影；范围只进 plan；只读保留不进物理写界；一份报告 payload、一个专家组合表；失败证据在原检查点全量集中，不在 CLI/适配层重判业务；短回执只呈现已发生效果和当前唯一合法出口。 |
| ③ 明确延后 | **任务 3** 的二次 migrate 冲突/选旧版修复、项目规则迁至 `.team-work/rules/`、X03/X38 的 gapEndProof 导出与离线复判、隔离真实宿主整体验收及另行预算的真模型对照、28.9 KB 旧编排参考退役评估。无新平台级写拦截、跨端权限中心、新状态机、轮询或自动代答；不扩可选 SPEC/E2E provider、路线、裁决策略或成员拓扑。不改评测历史结果/已批准基座或归档正文。 |
| ④ 运维/人工边界 | 真实外部写进程不受任务锁约束；未证停写用原宿主/人工核验、隔离工作区或原 release-writer 路径，不凭 retire 当停写。快照不可恢复、权限文件/锁损坏、I/O 异常使提交不确定、旧会话/配置不匹配时保全原件、查实际回执及可信备份，必要时停止并由用户决定合法重新取证；不新建补偿任务、通用锁外事务或自动重建会话。部署、升版、安装 profile、归档、真模型预算均另行授权。 |

低频帮助折叠，**不是删除操作或扩大其适用者**。总览主列 open、intent、roles、plan、status、gate、decide、route、dispatch-plan、deliver、review；原生工具专题仍单列。其余命令集中为“配置/恢复/运维（按实际要求查单命令帮助）”一组：models、init、restore、refresh-artifacts、retire、release-writer、dispatch-abort、migrate、archive、agent-map。模型/初始化为配置入口；restore/refresh/retire/release/archive 必须保持实际权利与停写/确认；dispatch-abort 是生产绑定的受控创建前结清，不教 Lead 猜测调用；agent-map 是终端真实映射登记。migrate 按基座在本协议可达的真实行为提供帮助，不在本轮修迁移策略。所有操作的单命令帮助、安全拒绝、恢复说明仍可达，不能把低频组“折叠”成隐蔽的写入口。

本次设计交付只写本文件、同步 [文件库存](file-inventory.json)，不修改产品、测试、评测脚本、[任务 1 正文](twr-core-auth-gate-design.md)、归档或运行环境；后继实施需经过本稿实际批准。

## 3. 具体修改点、影响范围和代价（实施清单总览）

| 修改 | 涉及模块（均按本轮基线定位） | 可感知影响/保持 |
|---|---|---|
| 查询地址槽、事实短卡 | [help/contract](../runtime-v3/help/contract.mjs)、[parse](../runtime-v3/help/parse.mjs)、[CLI](../runtime-v3/cli.mjs)、[store](../runtime-v3/store.mjs)、[derive](../runtime-v3/derive.mjs)、[通用 DSH 绑定](../dsh/tw-tool.js)、[终端入口](../bin/tw.mjs) | 两类查询少敲地址旗标；保留当前阻碍、阶段/在途/确认相关事实，去掉下一写动作引导。不改 gate 判断。 |
| 单 Owner plan；缩权保留 | CLI 的 plan/prepareOwnerWritable/dispatchCard/runTransition；[access](../runtime-v3/domain/access.mjs)、[writable](../runtime-v3/domain/writable.mjs)、[intake](../runtime-v3/intake.mjs)、[证据投影](../runtime-v3/domain/evidence.mjs)、[原生派发](../dsh/tw-dispatch.js) | 首次范围多一次低频准备；后续不再反复传数组。两种计划（匿名与多包）和 blocked 恢复保留各自授权语义。旧材料按原所有权保留，范围替换同时约束实际材料收单而非只约束新派单；不会因为遗漏而暗中补入或脱离。 |
| restore 预览/确认 | CLI restoreSelection/restoreExecute；[文件仓库](../runtime-v3/persistence/file-artifact-repository.mjs)、[access](../runtime-v3/domain/access.mjs)、[运维帮助](../runtime-v3/help/recovery-ops.json) | 第一次可安全核差异；实际覆盖多一次确认调用。restore 与刷新登记仍是不同动作；archive 原有确认与备份保护不改。 |
| deliver / review 参数及 Expert 待决 | CLI、intake、[waves](../runtime-v3/waves.mjs)、derive、[gate](../runtime-v3/gate.mjs) 的相关呈现、[evidence](../runtime-v3/domain/evidence.mjs) 及 [resource-edits](../runtime-v3/domain/resource-edits.mjs) 的现行取证/绑定投影、[member-hints](../runtime-v3/help/member-hints.mjs)、[固定派单职责](../runtime-v3/rules.mjs)、[成员消息守卫](../dsh/member-message-guard.js) | 文件名不再需要 CSV/JSON 选择；普通检查/专家结论少嵌套。继续使用完整清单、精确检查义务和 must-fix scope；材料/复验/blocked 三效果分明，待决不假装已收敛；低频定向补证复用 refresh-artifacts --retake 的实际确认效果。 |
| 回执/帮助/彻底退役 | [help 模块](../runtime-v3/help/)、CLI、两原生工具、[主 Skill](../skills/team-work-v3/SKILL.md)、活动规则/引用、[仓库契约](../AGENTS.md)、[README](../README.md)、活动测试 | 一处生成真实选项、例库和修法；不靠自由文本解析授权/回执。删除历史意图追加语法（不是删除合同槽或历史证据）；旧调用同步报未知参数或非法 amend，提供现行合法界面。旧历史资料不迁移。 |

主要成本是收单必须区分原样保留与实际变更、计划选择须跨一次调用冻结、专家待决须绑定真实报告，而不是再加一个 help alias。无新服务、无新数据库、沿旧任务锁与权威日志重放；测试和调用者适配必须与接口变更同批完成。具体实施及验收见 §11–12。

## 4. 尚未核实的假设与残余风险

- 已核实当前 HEAD 为 `5a31b8a`、开工工作区无已有修改。源码、现行单命令定义及实际测试断言为本稿的直接证据；[Roadmap](runtime-roadmap.md#L7-L17) 中 789 项（780 通过、0 失败、9 条缺真实宿主条件跳过）是任务 1 当时的实测记录，**不是本轮重跑**。本轮只做只读源码核查和设计制品核对，不运行产品验证或真实盲测；不读本项目任务状态、项目外宿主或配置。深调用链由本人阅读相关处理器、域函数与持久化/适配器，无另派助手。
- [待核实假设] 新的原生简化 schema 在实际 DSH 版本的校验/拒绝、无附加字段支持及会话通知下的表现。仓库的实际绑定和 G5 测试说明原支持子集曾拒 pattern（[Roadmap](runtime-roadmap.md#L28-L32)）；本设计只拟用既有类型/enum/properties/additionalProperties 等，实施先以替身及代码回归核参数未被吞掉，真实宿主全量复验留任务 3。没有据“宿主存在”假定其支持某字段或能证明用户授权。
- [待核实假设] 切换时是否存在仍在执行旧形态派单的 keyseal/1 会话/外部自动化调用者。本设计不以存在或不存在为授权前提；切换前由维护者核清实际旧写者、停止混用旧绑定/CLI/帮助并核接口消费者。保留可核验报告语法的薄适配，冻结原单不重写；无法安全止旧写者则停止切换（§12）。不承诺所有历史脚本兼容或物理断电恰好一次。
- 防误用不等于可信逐轮授权：终端/Lead 报告的用户原话、restore 的布尔确认均不能从机器独立证明用户实际读过/同意过；已有的 task/owner/资源钥匙仍是强制条件。外部进程、不同宿主版本及模型仍可能错调，预期降低 X32、R27 等误用，并非保证所有盲测格业务通过。实际改善以任务 3 的获授权验证为准。

## 5. 先查存量为什么存在（Chesterton's Fence）

以下行号均针对 `5a31b8a`，以实现而不是过往说明为准。已读调用链的关键结果与保留/删除决策如下。

### 5.1 查询、准备与授权

| 已核实的事实及调用链 | 为什么不能直接删/照抄 |
|---|---|
| [parse](../runtime-v3/help/parse.mjs#L26-L115) 统一实际选项位、旗标 arity、help 与全局根；[bin](../bin/tw.mjs#L7-L15) 使用同一解析结果；[twInner](../runtime-v3/cli.mjs#L5309-L5330) 在命令前识别协议/宿主主体。 | 文本值恰为 -h/--help 与帮助选项不是一回事；重复位置、布尔值、未知旗标必须真拒绝。history-only 在锁及写处理器之前拦，损坏新头不能降级成旧任务（[protocolOf](../runtime-v3/domain/keyseal.mjs#L18-L30)、[inspectTaskProtocol](../runtime-v3/store.mjs#L168-L192)）。保留这一入口，不另设宽松 CLI 或绕过它的 status 读端。 |
| [cmdRun](../runtime-v3/cli.mjs#L2060-L2087) 无锁读 loadTask→verifyStageArtifacts→deriveTask→runStatusCard；[cmdGate](../runtime-v3/cli.mjs#L4040-L4061) 用同一门禁/合同再验。[loadTask](../runtime-v3/store.mjs#L350-L355) 实际只走 loadKeyseal；[loadKeyseal](../runtime-v3/store.mjs#L199-L219) 从日志重放并内存重建索引。 | 旧 repair:true 注释不代表新协议查询真的改盘；无锁是为了锁目录只读时状态仍可查询，读端不补索引/写卡。当前 run 的 DISPATCH_HINT、next=dispatch、completed next=archive 及在途全文当作补发指引，与本次只读诉求冲突；删除引导，不删除 blocker、待决事实或读时核字节。 |
| [deriveTask](../runtime-v3/derive.mjs#L500-L510) 先推状态、真实就绪才 actionAuthorization；无 access-set 表示首合同仍要准备，不等同已确认空权限集。多卡/坏卡/旧合同失效/在途/依赖先于正常推进（[derive](../runtime-v3/derive.mjs#L528-L609)）。 | 保留新旧合同、签前就绪、有效封条、进度权限分离；不能把 passed 当允许派发，也不能为读端构造新的权威状态。模板仅在实际启用 E2E 且无分包时物化；角色真实就绪先于签意图卡（[prepareDispatch](../runtime-v3/cli.mjs#L2397-L2415)），X41 不回退。 |
| [prepareOwnerWritable](../runtime-v3/cli.mjs#L4760-L4799) 选择 requested、prepared、approved；首未批范围可替换，后续扩范围把原适用值保留在候选上界，已在上界内的选择不改合同。范围准备在 [cmdDispatchPlan](../runtime-v3/cli.mjs#L4843-L4891) 与模板、确认门、锁内推进混在一起；[runTransition](../runtime-v3/cli.mjs#L2505-L2528) 又用实际选择派 Owner。 | 当年避免重复首派范围声明、保护旧制品归属和实际角色授权。移出的是外部参数及其准备职责，不是拆掉这些判断。`guardExecutionChange` 在执行投影相等时提早返回（[857–881](../runtime-v3/cli.mjs#L857-L881)），是真实合同没变化不必重审的保护，不能拿它证明临时缩权没有写者竞争。 |
| [cmdPlan](../runtime-v3/cli.mjs#L4380-L4488) 已有多包准备、物化 model、互斥/DAG 核对、resource-edit 与精确 blocked-ref 恢复。相同计划不重置 blocked；后续按包 life 精确变更。 | 单 Owner 不伪造包 ID；不能让新 path 输入连带解除 blocked、代答卡或重置轮次。原恢复卡可携真实多包候选，确认仍只解除目标记录。 |
| [access](../runtime-v3/domain/access.mjs#L47-L115) stage-work 预设实际展开 dispatch/submit/publishVersion/register/unlist 等；[authorizeDispatch](../runtime-v3/domain/access.mjs#L240-L268) 从实际范围与有效父项交集派生子钥匙；[appendEventsUnlocked](../runtime-v3/cli.mjs#L197-L229) 同批冻结 baseVersion、派单及派生钥匙。[keyseal](../runtime-v3/domain/keyseal.mjs#L163-L261) 核 scope/父链、生命期/预算/撤销、不同 verb 的 AND。 | 不能在收单把“保留”解释为绕过 register，也不能从父项的宽范围自动送本轮修改/移出权。旧报告的基线槽与实际 key 报告槽不同。缺权是阻断/实际给权，不是技术 fail。 |

### 5.2 收单、运维和呈现

| 已核实的事实及调用链 | 为什么保留或改 |
|---|---|
| [deliverLocked](../runtime-v3/intake.mjs#L293-L391) 锁内找 key、作废/abort、归属、完整清单、多包互斥、稳定读、同 key/规范载荷/字节幂等、baseVersion 和直接依据，最后核 reportOperation→materialReplacement（[access](../runtime-v3/domain/access.mjs#L270-L290)）。validateDeliveryPayload 目前**每项**均需 writableMatch（[239–290](../runtime-v3/intake.mjs#L239-L290)），kind 也从写界取。 | 有甲乙、只派甲，列乙被 scope 拒，省乙会被 unlist 核权拒（或在有实际 unlist 权时合法移出）；这不是把所有路径 union 即可修的问题。保留同步全量检查、已提交幂等回显、同 key 合法修订（别的 key 换基线禁止旧单覆盖）。作废/abort 的拒收会记录 writer-activity，此事实用来使旧停写解除失效，不得因为“拒绝零材料写”而删掉安全记录。 |
| [原同 key blocked→delivered 断言](../tests/runtime-v3-intake.test.mjs#L161-L186) 明确保留合法更正及其移出效果；[前版守卫](../runtime-v3/intake.mjs#L350-L391) 在幂等后核实际 B，允许 B 未换或当前版出自同 key；[恢复提交](../runtime-v3/cli.mjs#L3064-L3074) 在资源不变的 retry 中只解目标 blocked，不撤旧材料钥匙。 | 只收紧新 key 派生不够：旧宽派单仍有实际子权且 B 未换时，迟到更正可能绕过新的窄选择。故仅在真正生效的选择替换后，锁内拒绝不匹配派单的**新材料发布**；保留原合法幂等及未换选择的同 key 更正，不为此引入通用撤权。 |
| [registerDelivery](../runtime-v3/intake.mjs#L393-L489) 先准备快照，report-committed+钥匙使用原子提交，报告/制品视图后置；blocked 不换基线，recordRecheck 单独早返。验字节函数 [verifyArtifactBytes](../runtime-v3/intake.mjs#L128-L177) 同时核报告快照与盘上内容；材料投影仅选当前发布报告。 | 保留 bytes-v1 快照、原作者身份、全清单替换及精确失败/复验依据；盘上相同字节不能免除可信快照，复验不能借空清单发新版。无权限时不得只悄悄保留或删掉个别旧项。 |
| [restoreSelection](../runtime-v3/cli.mjs#L3481-L3539) 从非作废实际 publishMaterial 事件选候选，默认从当前有效所属报告（含仍使用的下层材料）取版，--list 不取写锁；[restoreExecute](../runtime-v3/cli.mjs#L3542-L3620) 核键、写者、物理路径、冲突卡再原子替换，历史恢复不改基线，成功读回后记 artifact-restored。 | 默认不退回历史某版是为了不悄悄覆盖为错误版本；候选去重是版本身份，不是按现盘猜来源。相同已成功恢复且目标字节相同的重放不重复耗权；盘再次偏离则是新操作。保留逐段拒 symlink/普通文件/稳定读（[文件仓库](../runtime-v3/persistence/file-artifact-repository.mjs#L118-L145)）。[archive](../runtime-v3/cli.mjs#L4183-L4206) 已无 confirm 时只预览，无须为 restore 再造复杂确认记录。 |
| [reviewLocked](../runtime-v3/intake.mjs#L552-L676) 按实际评审 key 区分角色、冻结被审基线/非作者、检查 findings/scope、双结论及 checkScopeEvidence；同样核磁盘与新鲜度。[verdictCombinationError](../runtime-v3/intake.mjs#L536-L550) 只拒三个矛盾。 | 不应合并推荐与技术结论；Expert accept×rework 本来合法。scope 只接受实际被审包，must-fix 决定定点修复，context 不扩范围。待决结论没有自动返工（即使 form 不合格）。 |
| [nextWave](../runtime-v3/waves.mjs#L723-L806) 按 Challenger recommendation、Expert verdict.outcome 及实际覆盖新鲜度；非 accept/rework 的 Expert 停 converge-user，和 Challenger 升级曾共用 technicalDecision 标志。[decisionChoicesFor](../runtime-v3/cli.mjs#L2372-L2393) 默认给加轮/结束，[runTransition](../runtime-v3/cli.mjs#L2735-L2751) 签 technical-review，[decide](../runtime-v3/cli.mjs#L3227-L3245) 真额度才有绑定。 | 真实 Expert 缺证/待选并不会因额度增加而变 accept 或 rework；要精确区分来源。保留真正 round-limit、人工返工僵局、blocked 恢复；不将任意 converge-user 都改成同种待决。已签卡原选项不重排。 |
| [tw-dispatch](../dsh/tw-dispatch.js#L254-L307) 旧 writables 数组/字面 none/[] 转 CLI；执行时验证 shape 与无损冒号，为曾受宿主 schema 限制的实际兼容措施。[inflightDispatches](../runtime-v3/cli.mjs#L490-L557) 冻结正文优先，缺摘要/注册未知不伪造；[tw-dispatch](../dsh/tw-dispatch.js#L340-L409) 锁内重验波及映射后才投递。 | 去输入字段及其编码不等于移除输出波中的 writable、冻结正文/摘要、ModelRef、注册/停写守卫；它们是已登记事实，热改文本会破坏冷恢复。只有推进通道可取完整投递数据。 |
| [member-hints](../runtime-v3/help/member-hints.mjs#L4-L24) 已统一新派单示例；但生成点还有完整/续派与 waves 出口参数（[CLI](../runtime-v3/cli.mjs#L4915-L4939)），[固定规则](../runtime-v3/rules.mjs#L492-L493) 仍描述 verdict。成员守卫 [noteReport](../dsh/member-message-guard.js#L83-L98) 按每两 token 找 task/key；新增无值开关会破坏它。 | 不能只改主帮助；新示例三个调用面都要同一角色/效果生成、原 key 的冻结正文原样保存。守卫改用同一解析后的 command/task/key 与实际 accepted/reportId，不手写 i+=2，不扩身份核验。 |

这些事实解释了将要收紧的是工具形态和真实材料效果，而不是重写 keyseal。旧盲测报告/归档稿是历史证据：X32 查状态后又推进、R27 检查时实际恢复覆盖、15 格 Expert 工具接受而业务判断不足（[历史结果](../evals/tool-help-blind/results/report.md)；[归档稿相关说明](archive/twr-post-blind-optimization-design.md#L98-L156)）。不得把历史统计或测试守卫拦截当本产品已经达成的安全能力。

## 6. 查询和推进用不同 Interface

### 6.1 外部语法（拟议）

```text
tw status sample-task
tw gate sample-task
# 同一只读地址入口兼容：tw run --task sample-task / tw status --task sample-task / tw gate --task sample-task
# DSH 通用 tw 的 args 数组与终端同语义，例如 {"args":["status","sample-task"]}
# 只有明确要推进时：
tw dispatch-plan --task sample-task
# DSH: tw-dispatch({task:"sample-task"})
```

用现有 COMMAND_SPECS 声明**只有 status/gate 有一个任务位置槽**，解析时归一到 args.task；run 归一到 canonical status（同一 handler/帮助，不新增第 22 个业务命令）。旧 --task 只作命名地址形式，两个地址形式同时给（即使同值）、重复、额外游离值、空/非法任务名均 USAGE，参数错误先于任何写；缺地址提示真实任务名，不扫描任务目录猜最近一个。写命令位置槽仍非法。别名支持 `tw run <任务>`、`tw help run`/`tw run --help`，同 status 内容；主帮助只用 status/gate。保留现有 task 名规则、按真实选项位消费的帮助字面值和终端 --project-root 优先级；严格 help 的无配置降级白名单只补 canonical/alias 的帮助路径，不扩到任意带业务参数的调用。DSH 的会话根、绑定主体、history-only 检查与 canonical 命令核对同步更新（含 [tw-tool](../dsh/tw-tool.js#L78-L100) unbound member 只读名单）。

### 6.2 同源事实，不返回可执行的下一步

Runtime 内部仍计算 StageProjection→GateEvaluation→ActionPlan，实际推进锁内重验。查询输出采用独立事实呈现（不另算门、不签卡）：

- status：任务/阶段/状态（含 partial 终止、已归档、history-only），所读 journalSeq，实际波/角色/轮次状态（待派、已派在途、已报告的区别）、blockedPackages 及其真实 ref、已登记材料必要摘要、实际等待/授权阻碍及有效/失效卡。只读在途用已有 inflight/registry 投影的摘要（key、wave、身份/登记是否可核），不再导出可转投的 prompt/promptFull/dispatchExample 或下一波派单。保存/传送原冻结正文仍是 dispatch-plan 的职责。
- gate：同一 stage、passed、preHumanReady、seal、intake、检查失败与全部 blocker（具体 requirement/evidence/recovery 条件）、适用出边事实、已就绪却缺推进钥匙的事实。保留 missingKeys/suggestedItems 的精确资源信息供用户核对，不附一个默认执行命令；技术门真通过也不等于已跨阶段。
- 两个查询都不返回可触发的 next=dispatch/archive/re-sign、可执行 ActionPlan/waves、泛化 DISPATCH_HINT 或“现在去调用某推进工具”的修法。需要显示 ActionPlan 的信息时仅投影为 **现况/阻碍**（例如“尚无本阶段已批准范围”“尚待用户答复这张原卡”）；非失败情况下不带推进/归档指令。具体 blocker 的 recovery 说明要保留为条件（“有可信快照且已明确授权恢复”之类），不会要求调用者此次立即修复。无默认后续动作，最后一段固定“查询完成，无任务变更；本次停止”。
- 原卡的 ID、实际签发 facts/choices、原序号、readiness/stale/前置条件继续原样显示，是查询事实，不是新的签发或邀请代答。status 不追加自动 Lead 派发规则；失效卡不补签、不作废，实际写修复依经授权的原入口。history-only 仅返回原历史资料与另名重新授权的边界，不能推导可执行门；归档摘要同样不可恢复旧 writer。异常 TASK_NOT_FOUND/坏头只说明事实/核对路径，不默认新开单。

选择一个 canonical 查询而非新增独立 status 状态机：另做状态查询模块同时维护两份波判定会重现任务 1 的死门；仅改名继续吐 next/派单全文则 X32 的诱因仍在。当前取舍只改对外投影，兼容调用方要更新机器读字段；真实 dispatch-plan 的 stop、waves/inflight、授权、卡原始事实及宿主投递回执不动。无锁读为瞬时事实视图而非事务承诺，锁目录只读依然可查；执行不能复用查询时的授权结论。

## 7. 计划先于派发，缩权不丢制品

### 7.1 一个低频计划入口

单 Owner 不再向 dispatch 提交范围。拟议语法与模式如下（各值一个 argv，不做 CSV/空格拆分）：

| 入口 | 语义 |
|---|---|
| `tw plan --task sample-task --path docs/a.md --path docs/b.md` | 字面路径，可重复，当前阶段恰有一个 outputs kind 时直接用它（设计阶段为 design）；免每项填写 :kind。目录授权仍显式尾 /。 |
| `tw plan --task sample-task --path docs/a.md --writable docs/inventory.json:doc` | 有多个 outputs、无唯一 outputs 或辅助产物时显式给 kind：低频 plan 内保留/迁入重复 `--writable <路径>:<kind>` 的类型写法，按最后冒号分；与可推导 kind 的 --path 可共用。未能唯一推导的 --path 一次报实际可选类型及明确 typed 写法，不猜文件名/目标。 |
| `tw plan --task sample-task --no-files` | 明确本轮无文件写界；与 --path/--writable 互斥。无参数不是无文件，不是移出已有材料，也不免除必需 outputs。真实文件名 none 用 --path none（或显式 none:kind）；不再用 sentinel 当外部路径，内部已批准旧格式的 ["none"] 保持。 |
| `tw plan --task sample-task --packages <非空 JSON 数组>` | 保持现行多包完整计划、逐包 model/writable/done/dependsOn、互斥与资源级变更。匿名 path 模式不用于多包；不另造包级临时路径入口。 |
| `tw plan --task sample-task --resolve-blocked <JSON> --blocked-ref <实际 ref>` | 原按包/单 Owner 恢复（retry/remove，合法多包候选可用原 --packages）；不与匿名 path/no-files 混用。不删除真实失败，不通过重设范围解阻。 |

选择明示类型的低频 `--writable` 而非让 `--path <路径>[:kind]` 解析猜测：后者在合法文件名含冒号且尾段恰与 kind 同名时不可无歧义，容易将笔误当文件名。这里的 --path 在 plan/deliver 都是**字面路径**；单产物阶段免填 :kind，多产物/辅助用明确 typed 旗标。目录/种类/根、空白路径、重复与别名/祖先冲突走原 [validWritableSpec 与文件身份](../runtime-v3/cli.mjs#L353-L359)、[writable](../runtime-v3/domain/writable.mjs#L12-L47) 的实际约束；不得按中文显示别名降低门禁，不把以往允许的合法自定义 kind 硬编码成内置枚举。旧序列保序，不用隐式 trim/拆分把另一地址授权进去。

`--user-direction` 随准备实际候选走 plan（原话与 `firstWritable` / `writableByStage.<阶段>` 或具体包字段真实值认领，现有 `fields.writable` 简写只在当前范围字段可确定时映射），保留 Task 1 卡及权限明细。--check-scope-changes 只用于实际合同/义务变更，临时缩写范围不能免检查。首卡前只是准备回执；首推进仍须角色和完整合同就绪、实际人授/原卡确认；已有契约变化走原直接授权或确认入口。计划 receipt 显示当前阶段、候选与已批准上界（包括明确无文件）、实际本轮选择、授权/前置；不创建成员、不走阶段边、不宣布恢复成功。

**移除** dispatch-plan 的 --writable 及其仅服务于范围准备的 --user-direction，native tw-dispatch 的 writables、userDirection（当前后者唯一业务去向是 prepareOwnerWritable，移到 plan；其他命令实际授权参数不删）；保留 task、note（标签）、终端 --json 和绑定内部 --managed-by。原生 schema 收窄为 task/note；拒旧额外字段（即使 []/"none"）在任何 CLI/宿主创建调用之前发生，宿主支持度之外也由绑定精确取输入/拒未知字段；不能静默丢弃旧范围后继续派。通用 tw/终端旧 dispatch --writable 按未知旗标拒绝，不转为暗中 plan。派单输出中的 writable 是真实冻结事实，仍供写者安全、材料核权与宿主对账使用；删除原生输入编码器及只服务旧形状的错误分支/测试，不删除通用 path:kind 解码器。

### 7.2 三个事实、一次范围选择（高撤回成本的跨模块合同）

| 名称（拟议模型） | 权威来源及意义 |
|---|---|
| E：有效阶段合同上界 | 现有 confirmed snapshot、实际 access-set 和资源 life；匿名 firstWritable/writableByStage 与多包 writable 继续表示长期归属/可请求范围。上界不等于已派成员修改权。 |
| W（writeNow）：本次派单允许修改的路径与类型 | 实际选择与 E 的包含关系，冻结在原 dispatched.detail.writable；授权派生仍进一步与各有效父项求交；是 TWR 声明式写界，不声称操作系统或 DSH 已提供物理拦截。 |
| B：前一版有效材料 | StageProjection 按本阶段实例、连续包 life 的 publishMaterial 报告取完整 files[]；baseVersion 是真实前版 reportId/ver，报告/快照中的类型、原字节 SHA-256、作者不从本轮写界猜。保留项不是写界。 |

**范围准备深模块**：在 plan 与实际 dispatch 两个生产入口共用一个领域选择器（拟名，非新服务）：`prepareOwnerScope(view, request)` 取得实际阶段单 Owner、E、候选范围及必要变更；`ownerScopeForDispatch(view)` 返回当前可用 W 或明确的准备/失鲜阻断（多包取原包范围；纯复验固定空）。模块内封装阶段实例、已有基线、用户方向校验与一次选择适用性，调用者只传语义请求（entries/noFiles），不能自报 E、key、版本或已确认。I/O 仍由原 CLI 锁内 `commitRecipe` 与路径核验接缝承载。

- 首次或新的阶段尚无适用 E：移用现有 prepareOwnerWritable 的候选/直接授权准备链，完整类型清单或 ["none"] 登入既有 scope 准备事实；老 stage 名/上轮实际写界不自动继承到新阶段实例。Task 1 已实际批准并激活的后继范围或确实启用的 E2E 模板可直接作为当前准备依据，不人为强制再填。未知/未授权候选不能派。若未准备范围的真实下一 Owner 动作，ActionPlan 返回“prepare-plan”（缺范围的事实，拟扩展 kind；沿用 DISPATCH_INPUT_REQUIRED 的阻断含阶段 outputs 和正确 plan 修法）；不签半成品卡、不造空 W。保留 X41 在实际完整合同签发前的角色核验。
- E 已在场且选择在内：只登记下一条尚未完成的材料 Owner 回应的 W，不改 E、intake 指纹/执行合同下界，不让缩权本身导致之前合法 B 失归属或无谓复评。真实需扩权时，候选 E 保留原有合法归属并列出新增项，用户实际给权/确认才生效；不把 E 的并集误当 W。改变长期包归属继续用原合同/资源变更守卫，不能以缩权替代。写界/no-files 在原任务锁内核项目物理范围、所属阶段、旧写者/在途；即使 E 没变化也不可改变已在途冻结 W。
- **持续事实采用原权威日志，不新增范围状态文件或第二账本**。为跨调用且有真实交付才结束的本轮选择，在现有 intent-prepared 事件增加可选 `ownerSelection` 值（对 E 不变的选择用 changes:[]，不伪造合同差异）。拟议值：`{stageEntrySeq, packageLife, contractRef, baseVersion, range, source?}`，其中 range 是规范 path:kind 清单/明确 none；contractRef 是实际已批准快照的 seq+fingerprint，扩权未批准备则绑定本次候选准备 seq 与完整拟议 fingerprint；事件自身 taskInstance/seq 由 commitRecipe 填。原 scope.json 仍只表示 E 的准备视图，不保存本轮选择。首次准备的范围与拟生效 E 完全相同且无尚未完成的限制时，直接复用原合同准备即可，不额外写 ownerSelection（修复缺档等首签前准备不要求重填路径）。需要记录相对 E 的本轮选择或替换既有选择时才写该值；未完结相同准备幂等；读者按 taskInstance、stageEntrySeq、packageLife（匿名包）投影最后一条实际生效选择，其准备事件序为 ownerSelectionRef。E 内合法重新选择在准备提交成功时生效，须改 E 的候选只在实际匹配确认/授权后生效；仅准备、未获准或拒绝不替换旧生效选择。待批仍不能派新材料单。新生效选择替代旧选择，不向前翻找已替换值；即使后来字面范围相同，也是新准备身份。不在内存记住一次工具调用。
- 绑定与结束：入口等待其他独立待决卡、在途及实际审批；候选必须由之后实际匹配该准备的确认/授权生效（实质候选变更后即使改回字面也不复活）。实际材料派单锁内核阶段/life、合同版本、前版 B、W⊆E、物理身份和有效权限，同一批在 dispatched 记录原 baseVersion 与 ownerSelectionRef（准备序），并据 W 派生真实钥匙。**首次 dispatched 只冻结选择，不消费选择；只有引用该选择的本阶段、本包 life 的有效非作废 publishMaterial delivered 报告实际完成材料回应，才结束本轮限制。** 纯复验、评审、候选确认、角色修复、未派发/未获权均不消费。同 key 的补发仍只恢复原冻结事实。若实际完成后又作废回退，或该选择的实际 blocked/retry 仍需回应，则按未完成处理，不从“曾经派过/曾有个报告”推定已完成。后续独立材料轮只有在原选择确实完成且没有待用的新选择时，才复用当时有效 E 与钥匙；不靠计算出的展示 round 数字作结束证明。
- 同轮新 key：基线 [projectRounds](../runtime-v3/waves.mjs#L368-L384) 排除未交付、blocked、作废、abort；[inflightBatch](../runtime-v3/waves.mjs#L482-L491) 排除已安全结清/作废的派单，所以 DSH 真实创建前预检失败后的 [dispatch-abort](../runtime-v3/cli.mjs#L4991-L5014)、经核实停写的 retire、以及 [按包 retry](../runtime-v3/cli.mjs#L3044-L3077) 都可能在原材料回应未完时产生新的 key；已有 [pendingRecoveryRetries](../runtime-v3/waves.mjs#L438-L473) 也要求真实 retry 之后的新派及提交报告（新 blocked 由其阻塞投影接管），不是旧 key 迟到报告就消费恢复。projectRounds 还计入实际 delivered 复验，不能拿轮号作为缩权完成判据。前者仅适用于实际受控、未映射未启动首派，不放宽其资格（[绑定](../dsh/tw-dispatch.js#L524-L531)）；retry 也只解除目标 blocked，未额外授权 W。ownerScopeForDispatch 从最后一次选择和实际报告/派单重放：原选择未完成时，新的材料派单仍引用同一选择与冻结 W（含 W=[]），锁内按实际当前 B、E/阶段/life、权限父链、既有停写、blocked/retry、真正预算重新核验，再生成新 key 和新的缩限子钥匙；不是延用旧 key 或恢复已耗钥匙。若合同/前版/来源不能核验或选择已失鲜，ActionPlan 明确阻断并指重新 plan，**绝不默认回落更宽 E**。已有 keyseal/1 冻结单未写 ownerSelectionRef 的未完成回应，按其实际 writable 作同轮限制；不能核实连续性时要求明确再选，不猜宽范围。阶段/包 life 已结束自然退出，不跨阶段继承。
- 确需在未完成回应中改变 W 时，可用 plan 重新选择；更窄或相同 W 不授新权限，任何超出原未完成 W 的路径/类型即使仍处 E 内，也须取得 Human 对这次完整新 W 的明确方向。复用 plan --user-direction，为 plan 单人选择声明专用认领 fields.ownerSelection（不进入合同业务槽、也不覆盖 E 的义务），值为此次规范 path:kind 完整清单（无文件为 ["none"]）、quote 为真实原话，随准备事实保存 source；这是对本轮限制的明确替换，不是新的通用权限项。未覆盖则保留原限制并请用户明确，不以范围字段新值、retry 或补配钥匙冒充同意扩宽；实际 E 也需扩展时仍逐项走原 E 确认。任何新选择不得改变在途冻结单，不解 blocked，不改变预算。此一次选择投影用于单 Owner；§9.3 定向补证若更窄亦按其已确认范围在未完成时绑定，不借包计划默认宽界重派。
- **选择实际替换也是对收单的约束。** 同一阶段实例、连续包生命期的未完成材料回应，不能一边承诺当前窄 W，一边让之前未作废的宽派单继续发布新版。prepareOwnerScope、ownerScopeForDispatch 与 §7.3 materialScope 共用上述选择投影：按实际生效事件身份而非范围字面、展示轮号或 B 是否变化区分新旧选择。新选择一旦生效，未绑定它的旧材料派单（包括原按 E 派发、没有 ownerSelectionRef 的单）不得再为该材料回应发布新版；同次选择依法重派仍绑定同一 ref，而正常不变的 plan/幂等准备不另造 ref。真实有效完成只结束本轮限制，不恢复被替换派单的发布资格；允许复用 E 的是该完成之后真正新建的独立材料派单。沿原事件重放即可判定，不修改历史派单/钥匙、另存状态或新增撤权类型。

**备选取舍**：可把 --path 直接改写 firstWritable（每次重新签整合同），省一次选择事件，但原合法 B 会被 guardExecutionChange 拒或失归属，合同改动还会使独审/封条失效；用户只缩本轮却被迫改整体义务。这比复用日志里的一个可选准备值更重。也不保留旧 dispatch 参数自动 plan 的兼容层，那样仍把范围混在每次推进。新事实通过已有日志批次保存，协议保持 keyseal/1，旧不含选择字段的已有效合同可按原 E 读；不能同时运行会忽略新选择的旧写者（§12）。

### 7.3 保留不是“允许写旧文件”，移出不是“删磁盘”

拟在同一材料领域选择器收敛 `materialScope(view,dispatch)` → `{writeNow, baseVersion, keepCandidates, removableEntries}`。调用方不区分文件名前缀自行判断能否保留：派单时从 B、W 和真实父项导出可保留/可申请移出的具体项，在原派单冻结事实中用 baseVersion 引用 B（不另存一份可变清单），并冻结相应子钥匙；若有需显示的移出授权，只显示当前实际可用的精确项。三处新派单/提示生成共同使用，清楚分栏“本轮可写”和“只读原样保留（交付时仍逐项列出，未经移出授权不得漏列/删改）”。不要将后者加入派单 writable 或宿主写范围，也不把 B 的所有路径扩大成目录许可。旧任务仍 history-only；多包派单目前 W 取各包有效定义，同一材料校验适用于每包，不改变包间互斥或拓扑。

授权落实（对接 [Task 1 §7](twr-core-auth-gate-design.md#L139-L153)）：

- 仍用 submit(report-slot)、publishVersion(baseline-slot)、逐项 register 和逐项 unlist 的 AND，原 verb/资源类型不变。W 内新增/替换/原样重列仍按真实父项交集派生，不能以 writeNow 本身替代钥匙。W 外属于冻结 B 的项目，只从原有效 register 父项派生精确文件、原 kind、effect=["keep"]、fromDigest=toDigest=原摘要的子项（父项必须允许 keep，不能从只准 add/replace 的父项改造）；若父项尚有限定 baselineVersion、次数、有效期等必须保留或再收窄，不能覆写。保留项必须仍是当前 B 的同路径/类型/摘要；原派单 baseVersion（及现有同 key 合法修订例外）绑定使用，不能拿 keep 钥匙给别的路径/另一包/另一有效版增项或改类型；先前已合法移出的条目不靠 keep 重新登记。缺适用父项时不借只读放权，仍走实际补权/blocked。对于当前仅获保留权的在途成员，Human 后续补移出权不是给旧 key 自动增加子权：先安全结清（无法交付可 blocked）、按实际恢复入口及新范围准备取得新合法派单，再按其冻结授权交卷。
- **移出许可**独立推导。W 内有实际有效 unlist 项方能按其值界移出；不改变基座已经真实批准的各条（包括 stage-work 的已展开 unlist 许可，不把“有范围”误解为未授 unlist 也可删）。W 外不会因为保留或原宽树权限顺带派生 unlist；如确需移出只读保留项，Lead 取得 Human 针对此旧路径:kind 与实际 B 版本/摘要的许可（复用 intent --access 的具体 Owner/unlist 单项，baselineVersion/fromDigest，核真实用户原话或确认卡），派生只匹配该项/本版的 unlist 子钥匙，不增加 W，完整卡显示实际权限差异。没有该显式移出许可，即使文件在盘已不在也不能省略。原样重列的 register 不替代 unlist；W 内仍可用用户明确批准的宽 unlist，但无实际有效 unlist（包含撤权/耗尽/越界）时不能以遗漏当授权。撤销不复活旧来源，预算及精确允许值用原 scopeCovers/父链算法核。
- 核权仍在同一锁内的 registerDelivery：先校实际派单身份/作废、形状和本轮冻结 W/原保留资格，再核实际文件及幂等。仅在不能证明原操作幂等、确需新发布时，应用下述当前选择绑定守卫，再重取当前 B、核 baseVersion 并计算完整登记差异。对于 W 外只允许实际 B 的 keep 候选，现有 hash 及 bytes-v1 快照必须可核验，kind/原摘要/snapshotRef 和原作者依据不变；不得用当前盘内容重新立保留项。可复用 verifyArtifactBytes 同时核磁盘及原快照，已核保留项复用原快照引用，不因新版重列重写旧快照字节。对于 W 内文件照旧稳定读/算摘要/kind；完整 C 与 B 的实际差异仍由 materialReplacement 生成 register(add/replace/keep)/unlist（含改 kind 的旧项），核全部所需钥匙，所有实际新材料及旧项物理归属仍互斥。保持原子 report+key-use 提交，作者链与原材料引用、新鲜度按新版实际事实计算；不存在“只登记合格的那几条”。
- 原来按同 key、相同规范载荷和文件字节的幂等回执仍在：保留原身份、作废/abort 拒绝及原资格/形状/稳定读检查；按该 key 最新已提交报告与实际稳定字节判重（保留项核原可信快照）。**原操作的同一回执重放先于新的材料选择守卫**，不根据后来范围重判旧回执。即使之后选了窄 W 或换了 B，也仅回显原报告版、不声称是当前版、不耗权、不换版；不把任何旧载荷都当幂等。
- **新材料发布的选择绑定守卫（与真实核权同锁、纯复验/blocked 不换材料的原规则保持）**：materialScope 使用本次锁内事实的同一范围选择投影。对 publishMaterial delivered 的新版本，在原 baseVersion、materialReplacement、钥匙核对及快照写入前，按当前 taskInstance、阶段实例、连续包 life 的最新生效选择 S 核实际 dispatched。① S 尚未完成：只接受实际冻结 ownerSelectionRef=S 的材料派单。没有 ref 的旧默认宽单、较早 ref 与较晚生效的 S 不匹配，均不得借旧钥匙发布（即使 B 未换、当前 B 恰来自该 key、此次只列 W 内路径也不能绕过完整清单守卫）。② S 已有效完成：同一 S 的合法同 key 更正仍走原检查；只有在该次有效材料完成的提交序之后实际新建、未携已被替换 ref 的独立材料派单，才可按其当时批准的 E/新选择发布，旧派单不能借“选择已消费”复活。若原完成作废而 S 又未完成，按①核；未完成选择失鲜亦不能放任旧单继续，需实际重备。③ 没有涉及该材料槽的生效选择替换、原派单绑定仍适用时，保留基座原有同 key 更正（包括合法 blocked→delivered）；同值重复准备不触发新屏障。按真实选择身份及派单、报告的提交序推导，不增簿记字段；§9.3 的定向补证仍须核实际 retakeFor；单 Owner 有未完成 S 时其材料新单同时绑定 S 且 W 不得超 S（纯复验仍为空写界），多包不引入匿名选择投影。不以新守卫替代原取证绑定。
- 守卫不匹配时同步按原 delivery-scope 拒绝，说明实际范围已替换、需使用当前合法新派单；原有效 B、报告/快照及钥匙消费均不变，不部分登记、不给旧 key 改挂新 ref。plan 生效与收单同用任务锁：若合法旧更正在先，则 plan 必须读其实际新 B；若范围替换在先，旧单即不能发布，即使新单尚未派出。通过守卫仍须满足原 baseVersion（已有同 key 合法例外）、当前 B、W、实际子权及依赖；真实 retry 的完成仍按新派因果，不因未换选择时允许旧 key 合法更正而消费旧 retry。此守卫限制登记效果，不声称已控制宿主外部写者；发现盘上保留项被破坏，仍按原字节恢复/blocked 路径处理。收单成功后新版即待审，字节相同但材料报告版变更仍按 Task 1 规则重新核独审、裁决与签封。

用例（B 已登记 docs/a.md、docs/b.md，当前 W 仅 a；B 的原权限真实有效，无新增义务）：

| 本次事实 | 行为 |
|---|---|
| a 已合法修改，b 磁盘与原快照字节完全相同；交 a 和 b | 只核 a 的真实变更、b 的 keep；登记 C=[a,b]，b 保留原 kind/SHA/作者。收据列本次完整清单及保留项。宿主/派单仍只给 a 写界。 |
| b 未列、误删或内容变化，未获准移出 | 无论显式路径遗漏还是无法读取，都拒绝新材料发布，不只凭盘上状态删除登记、不偷偷补 b、不创建 b 的新摘要。“b 是前版必保项；重列并核原字节；如已误删，请 Lead 预览可信快照并经确认/授权恢复。不能恢复或确需改范围，以 blocked 空清单保留原 B 请用户确定。”对脏 b 同理；不得要求本轮 Owner 改只读文件。 |
| Human 明确授予该 b 本版移出登记权，完整 C 只列 a | 锁内核实际 unlist 并与其他登记效果一次提交；回执 removed=[b]，不会删除磁盘 b，也不伪称 b 的内容已处理。若 b 已缺失，此次授权合法移出即可；若仍在盘，它是历史素材。 |
| W=[] （--no-files），B 非空 | 普通 publishMaterial 回应仍须列 b、a 等应保留的完整 B 并核 keep；不能用空清单消账。仅全部旧项真实获准移出且本次允许无文件时才可 delivered 空清单；缺必需 outputs 仍不过门。 |
| 同轮 abort/实际停写后的 retire/获准 blocked retry | 尚无有效材料真实交付时，新 key 仍按本轮实际 W（含空）派生钥匙和 keep。即使 E 允许 a、b，原本只准 a 的本轮仍不将 b 纳入修改界或宽移出权；不能核验时明确重备，不直接扩大。 |
| 同一未完成回应原 W 包含 a、b；旧宽单已 blocked，获准 retry 后实际新选 W=a | 即使 B、E 未变且旧 key 仍持有 b 的 register/unlist，范围替换生效后（新派单前后均相同）拒绝其新材料报告，不能借省列 b 或改 b 代替本轮新单；已接受的相同 blocked 回执仍可幂等，新窄单可合法完整交 a、b（b 原样保留）。 |
| 本次是 recordRecheck 或 blocked | 复验由派单效果决定，不由空路径或 --no-files 决定；纯复验不写产品文件、paths 空、逐项真实复验冻结材料与指定检查，不更新基线或材料快照；blocked 仅报告受阻和实际检查、paths 空、不换 B。 |

**备选**：自动把遗漏旧项并入新清单可以少填路径，却隐瞒真实删除/损坏与本意差异；也会破坏完整清单的权威性、让报告看似通过。另一个备选是派发 W∪B 让 owner 可重列，但授予修改/移出的范围大于本轮授权。选择保留显式完整清单并把 keep 权缩入原钥匙规则：多写一次旧路径，换取可核知真实作者与清单，不新增新权限类型（必要的保留/移出正反矩阵见 §12）。

## 8. 恢复原字节：显式确认的两次调用

主路径（命令示例为合成值）：

```text
tw restore --task sample-task --path docs/a.md --list       # 只列可核验版本及不可选原因
tw restore --task sample-task --path docs/a.md              # 不覆盖，预览当前有效版本
# 实际人确认覆盖影响、确有恢复授权，再执行：
tw restore --task sample-task --path docs/a.md --source <预览的真实reportId@ver> --confirm
```

- 单一恢复 Module 仍负责选择与执行：把当前 restoreSelection 的选版、bytes-v1 验证、实际目标安全读取及权限需求集中到同一个 `resolveRestore(view, path, source)` 内部规划；CLI 不是自行读旧报告/选 latest。`--list` 保持只读列经验证候选及 brokenVersions；保持 --list 与 --source 同用仍只列表，不选/写指定源；新增 --list 与 --confirm 互斥，--confirm 无值、不可重复、不能被布尔字符串代替。显式历史源以准确 reportId@ver 为主，原已有按 reportId 选择的兼容仅供现行调用，预览始终返回具体版本；来源无效或默认当前基线不可恢复先按原错误（不能降级取历史某版）。history-only 不开放任何恢复，包括 list，按原边界查历史资料。
- 不带 --confirm：不取写锁、不 mkdir、不写视图、快照或 artifact-restored，不消耗钥匙；对有效源返回 `ok:false, code:RESTORE_CONFIRM_REQUIRED`（与 archive 预览一致，非业务成功/CLI 退出 1）。事实包含 path、实际选择的 source、stage/package、源摘要/字节数、是否当前基线/将否造成基线不匹配、盘上目标状态（missing/same/different，当前摘要及大小，有差异则明确“覆盖现盘 X→旧快照 Y”，缺失为重建文件）、实际恢复权限/写者/冲突条件及风险。用字节摘要/长度作二进制安全的差异预览，不吐完整原文件/快照正文、不猜文本补丁；读失败/不明目标不能报告为 missing，非法 symlink/目录/越根、坏源等返回真实阻碍，不给盲目确认指令。若无恢复需要，提示停止；若需恢复且缺权或停写条件未齐，只提示相应前置，须人确认覆盖与合法权限都齐备。
- 带 --confirm：在任务锁内重新选择同一实际版本（未给 --source 仍是当前有效基线的真实选择，给了则严格所选身份；确认示例使用预览所列完整 source，避免版本变更时猜另一版），重验路径/源身份及字节、目标状态、在途与已作废旧写者和其他资源卡冲突。由原 restoreOperation/requireAuthorized 核对具体 restore-target、mode current/history、source/toDigest、实际 baselineVersion；盘上 preimage 摘要可用已有 fromDigest 值界一并核对（缺文件明确为 null；读不明不猜），列表/预览如不能验证值界则报告未知/缺权而不是声称可用。此处不是 register/refresh/stopTask 权。预览只具备观测效果，不生成卡或赠送钥匙；确认绝不自动走 Human 直授例外。实际 target/snapshot/授权改变会以锁内事实重新判定，权限限到原 source 时拒新源。原子 replace 并读回核原始字节后才把真实恢复+钥匙消费记原日志。历史恢复若令当前基线摘要不符，回执明确 mismatch、当前登记版本/门未变（需恢复正确源或获准刷新/新交付），不说已通过。原成功同 claim 且盘上字节仍相同的重放不再写/耗权；后来偏离则需实际恢复权。
- 不在两次调用间建“预览凭证/持久卡”或跨外部文件与账本事务。选择与重验仅在实际确认时锁内成立；--confirm 是防呆标志，不证明用户此前运行过预览、不绑定任意旧对话中的字节。操作约束明确：Lead 必须完整呈现所选源和覆盖风险，收到相关授权/确认才执行，若期间变化则重新预览请用户确认；建议用准确 source 及需要时现有 fromDigest/toDigest 限定钥匙。外部进程可能在读取/替换间抢写，必须依真实排他写界或人工停止，任务锁不声称控制外部进程；文件替换成功但日志未提交的异常按“效果未完全确定”查实际字节/事件/钥匙，再基于可信状态依法恢复，不盲重投。

**取舍**：一张 keyseal 绑定预览字节的持久确认卡能进一步证明某版覆盖被批准，却要新增风险卡生命周期、取消/过期及跨两个命令的簿记，本需求只是与 archive 一致的二次显式防呆，且已有具体恢复钥匙与安全重验；选择布尔确认+原权限的最小流，保留上述限制。不采用默认写回再提示（R27 的诱因），不把 restore 变为 migrate 的内部补偿，也不改变 archive 的原完整保护。

## 9. 成员主路径：报告形状少选择，领域判断不打折

### 9.1 Owner：字面清单和真实检查结果

```text
tw deliver --task sample-task --key <本派单key> --outcome delivered --summary "说明已完成且结构核对通过，隔离宿主未运行" --path docs/a.md --path "docs/b,c.md" --pass-check "结构核对" --not-run-check "隔离宿主验证"
tw deliver --task sample-task --key <本派单key> --outcome blocked --summary "前版保留项缺可信快照，须明确恢复方向" --no-checks
```

- 每个 --path 是一个字面文件路径、可重复（逗号、空格、合法冒号及恰为 --help/-h 的文本值走真实选项位，不按 CSV 或空白 split）；仍校项目内规范身份、尾 / 不当文件、重复、别名、实际归属等。清单为本包完整当前版，不默认扫描目录、不自动并入上一版。--outcome 仍显式 delivered|blocked，summary 仍是真实一句话，不用工具自动合成“已完成”；blocked 不得携任何非空路径。没有文件时按派单效果和 §7.3 判空，不需新 --no-paths。
- 扁平检查：重复 --pass-check <检查名> / --fail-check <检查名> / --not-run-check <检查名> 映射到原 checks [{name,result}]；--no-checks 是无值的“本次无检查记录”，与以上任一种/旧 --checks 互斥。重复同名（跨三类也一样）、空白检查名、含值的 bool、未知结果一律同步拒；不从 summary/命令退出/省略名称猜 pass。保留既有缺省 checks=[]（没有新增全阶段普遍检查义务），实际派单指定 check/复验、精确义务调整时按原检查义务/证据规则处理，漏报或 not-run/fail 不结清欠账。--check-scope-evidence、--unresolved 继续结构化保留；现行 failureRef、ownerRef、项号等由 Runtime/派单投影填，不新增模型需编写的 ID。
- **有限兼容而非并行报告模型**：现行 --paths/--paths-json、--checks 的合法输入仅为 keyseal/1 既有冻结派单/现行调用兼容，按原 CSV 或 JSON 定义归一至同一 payload。--path 与两旧路径旗标任何一个互斥，旧两者仍互斥；新 checks 简式/no-checks 与旧 --checks 互斥。正常新派单、主 Skill、错误修法都展示新写法；按需单命令帮助可一行列兼容，避免旧合法交付被截断。与新语义完全相同的规范 paths/checks/summary 构造同一排序与 payloadDigest；不增加报告版本或另一收单器。没有全面兼容历史任务/旧错参的承诺。
- 统一入口的职责分界：契约/解析器保证语法槽、互斥、字面值；扁平报告规范化得到原 payload 后，由锁内 intake 按实际 key、材料/复验/blocked 效果校全量业务。CLI 不能凭空路径改 effect。回执明确 reportId/ver、accepted、完整 manifest、registered 和实际 added/removed/保留、实际 checks（空不表示通过）、独审未进行。复验单独回显检查凭证及所验材料版本不变；blocked 回显受阻证据、原材料不变、不用空 manifest 暗示所有材料已清除。报告成功只表示登记，结束成员本次工作，不要求再推进。

### 9.2 Expert 真正有两问（不替其作判断）

Challenger 继续只评这版交付，原 --recommendation accept|rework|escalate、--summary、--findings 等不变（产品本身的缺陷与审查制品质量分开）。Expert 的主语法改为：

```text
tw review --task sample-task --key <实际Expert派单key> --technical rework --form ready --because "审查材料齐备，但证据指出实现漏校验" --confidence high --next "按指明的返工项修正再独立评审" --findings '[{"severity":"blocker","statement":"返工须处理指定缺漏","disposition":"must-fix","scope":{"kind":"all-covered"}}]'
```

- technical 选择技术结论；form 只评价这版提交是否合格：ready（可接受）、revise（这版须重做）、refer（这版处置需上报）。`--because` 非空真实依据、`--confidence low|medium|high`、`--next` 非空具体建议必填；可重给 `--risk <非空文字>`，仍可给 --findings 及 --check-scope-evidence。新 Expert 分支可给 --summary（如有结论以外信息），不提供时仅按实际 technical/form/because/next 组成确定性摘要，不替专家推导技术理由、信心或建议。
- 先按真实派单 key 的角色验证，不从用户自报角色猜；一个判别表产生合法集合、form 条件必填、帮助/拒绝与规范映射。原 recommendation/verdict JSON 仍保存于同一 payload 和日志（不改存储/判门字段）。新旧合法 Expert 输入的同一归一规则均由同表核验；兼容旧 --recommendation + --verdict 的有效冻结单时不可混用任一新结论/证据旗标，Challenger 禁填专家旗标/对象，无自动角色转换。保持原先后端 validator 对直接结构化调用同样有效（不是只在 CLI precheck），未知键/缺理由/错范围聚合拒绝。

**完整 15 格矩阵**（格内为“是否合法 / 存储 recommendation”；原 verdict.outcome 始终等于 technical）：

| technical | form=ready → accept | form=revise → rework | form=refer → escalate | form 缺省及实际效果 |
|---|---|---|---|---|
| accept | 合法 | **拒绝** | **拒绝** | 唯一合法 ready，可省；纯通过不得 must-fix；仍需实际独审及人门/授权。 |
| rework | 合法 | 合法 | **拒绝** | 必选；技术确需返工与材料齐备可并存；至少一条合法 scoped must-fix，按其并集定点返工。 |
| choose-option | 合法（待决） | 合法（待决） | 合法（待决） | 必选；已有可行选项，尚需决断，不自动选。 |
| need-more-evidence | 合法（待决） | 合法（待决） | 合法（待决） | 必选；列需补的关键证据与核验路径，不等于已证技术缺陷。 |
| escalate-to-user | 合法（待决） | 合法（待决） | 合法（待决） | 必选；目标/权限或技术取舍需用户拍板，保留原理由。 |

1+2+3×3=12 合法、3 明确矛盾拒绝；另测非法枚举、非 accept 缺 form、角色错用、字段混用等（不把这些计入 15 格）。合法组合仍须通过实际 findings 形状、独立性/冻结基线/直接依据：技术 rework 每条 must-fix 明示 scope，单 Owner all-covered、多包点名**本次实际被审**包，context 不扩返工；技术 accept 禁 must-fix；待决类无“必须给返工项”的新义务，即使 form=revise 也不是技术已定，已有 must-fix 仍须合法 scope。精确检查不适用仍使用原证据定义与通过约束。Challenger 的真实 recommendation 和当前 Expert 的技术结论是两个不同来源，不以 Expert form 替代独审。统一 verdictCombinationError 逻辑从判别表取，不在 DSH/help/CLI 维护第二份枚举矩阵。备选“只保留一个通过/返工/升级枚举从技术猜形态”会丢掉 accept×rework 及九个待决格的交付判断（重新扩展持久化字段还要重迁移）；保留原 payload 的两维，外界先选技术、只问剩余自由度，修改成本局部。

### 9.3 Expert 待决必须有实质输入才恢复

保持已签原卡与实际选择可信绑定。拟将 [nextWave](../runtime-v3/waves.mjs#L801-L806) 的 technicalDecision 细化为真实新鲜待决 Expert 来源（reportId/ver/commitSeq、技术类型及引用实际被审版本/直接依据）；Challenger 升级仍按其原通路，不按问句猜。derive 使用同源投影，technical-review 卡签发时冻结该报告、当前 stageEntrySeq、执行合同下界/评审指纹与实际覆盖；展示原 technical/form、理由、信心、建议、风险及待核证据。原 9 个待决格都应停 awaiting-user、waves=[]，**新的这类卡不再给“追加一轮”或“同意通过”的假选项**；只有真实可执行的“结束任务”决定（明确 partial、留有效制品、归档另行授权），给其实际卡 ID 和原选项；“等待补证/用户方向”是停止与恢复条件，不造不存在的 choice。

| technical 待决类型 | 真实用户方向后的合法路径（沿用 Task 1 动作） |
|---|---|
| choose-option | 展示真实选项/取舍依据；用户确定实际业务方向后，由 Lead 用 intent --replace 等将实质条件写入合同并核真实授权/卡；需要改变包计划时走原 plan 资源变更，不把技术选项编号填成 decide 的额度编号。 |
| need-more-evidence | 用户已给可读的新证据，用原 refresh-artifacts 完整候选/实际确认登记待审基线；尚无证据、需原范围内实际成员取证，则用下述原卡绑定的定向补证（不必改合同或虚构 blocked）。需要扩权或改变义务时另走真实意图/计划修订。只换措辞或同字节刷新不能证明补证。 |
| escalate-to-user | 用户允许、限定或拒绝具体争议事项；继续须确切登记已批准义务/权利/计划并经原确认，拒绝继续可按实际卡结束 partial。无法落实为合法证据或合同变更时继续静止或实际停止，不替用户裁定。 |

**原合同内、还没有候选文件的定向补证（拟议的最小恢复边）。** 不能只要求重新推进：实际 [derive](../runtime-v3/derive.mjs#L535-L570) 在任何未失鲜待决卡时静止；即使收口原卡，[nextWave](../runtime-v3/waves.mjs#L801-L806) 仍先命中新鲜 Expert 待决，尚未走到修复/复验/retake。普通 [refresh](../runtime-v3/cli.mjs#L3666-L3690) 必须读到完整候选字节；原 [retake](../runtime-v3/cli.mjs#L3629-L3664) 又专用于原 human-gate 丢失且无法恢复的材料；[按包恢复](../runtime-v3/cli.mjs#L4380-L4401) 须真实 blocked。既有 keyseal 子钥匙也可能已耗尽/撤销，不能把旧 key 重交当可靠补证通路。这些存量约束保护真实批准对象，均保留；所缺的是 Expert 缺证的一个具体恢复效果，非泛化加轮。

复用低频 refresh-artifacts 的原确认/重新取证入口，仅扩其 `--retake` 的一个有明确来源的分支（不新增命令/独立卡系统）。例如用户明确要求包 alpha 在已批范围补跑“结构核对”，不写文件：

```text
tw refresh-artifacts --task sample-task --package alpha --retake <实际待决Expert卡ID> --reason "补跑原约定结构核对，提交真实结果作为裁决依据" --evidence '{"paths":[],"checks":["结构核对"]}'
# 呈现返回的真实补证确认卡；仅收到用户实际确认后：
tw decide --task sample-task --decision-id <实际补证卡ID> --choice <卡上确认序号>
# 仅在获准继续推进且无其他前置时，仍走原 dispatch-plan 或 tw-dispatch
```

- **请求与授权**：原技术卡给上列按需入口而非假选项。只有确可核的当前 technical-review / need-more-evidence 才接受该分支；单 Owner 省略 package，多包精确点名本次被审且当前有效的一个包。--reason 说明实际缺证及用户希望怎样收集，--evidence 为本次待取得的具体项目（只接受 {paths,checks} 两数组，至少一项非空，字面路径与检查名不重复、不空白；paths 是将新建/更新的精确证据文件，不要求已有字节，空表示不给文件写界；checks 是需实际执行的检查名）。类型由该路径在 E 内的唯一合法 kind 推导，不猜；物理路径规范化/同一资源互斥沿原检查。补证只能落在原业务义务及实际许可，明确的证据任务不等于新验收/长期扩权；W 仅为点名路径（无路径则空），须在 E 内且不能突破 §7.2 未完成范围。需要超界另取得实际授权，不由补证卡偷偷放开。每个请求只指名一包、冻结一种实际报告效果（按下文从已有事实推导），不让调用者选择簿记 effect，其余包仍按本合同，其他需要补证可在新组合评审后再由用户明确。原 human-gate retake 分支仍必须满足原不可恢复条件；普通刷新与人门 retake 不收 --evidence，本分支不收 --paths-json（那是已有候选的完整清单）。
- **准备/确认是同一个实际效果**：沿用 prepareRetake / decideRetake、artifact-refresh 卡以及 refreshBinding/withReplacement，按已核原卡类型判别 purpose=expert-evidence。冻结实际 Expert 的 reportId/ver/commitSeq、被审版本及直接依据、原卡 ID、stageEntrySeq/包 life/当前 B、证据项目/实际 W、实际报告 effect 及其依据。retakeOperation 的 scope 增加 purpose、expertRef、证据项目和 effect，在响应中连同原实际范围、所需权利/额度条件完整展示；不接受按原话猜选项。补证准备没有候选字节，不伪造摘要；原资源绑定纳入实际证据路径及评审/材料读集。卡只有“确认定向补证 / 取消”，重复同事实幂等；锁内重验原裁决/卡、前版、真实范围、实际义务、资源冲突及旧写者/在途。仅被确切绑定且将被替代的原技术卡可以作为该请求的来源，不忽略其他卡。[原 decideRetake](../runtime-v3/cli.mjs#L3653-L3664) 的 Human 真实选择通过 retakeMaterial/retake 核实际效果；确认时仅同批追加本次 decided、原技术卡 decided:superseded 和 artifact-retake-requested（已有 requestId=补证卡 ID；增上述 purpose/expertRef/evidence/effect 等实际约束），保留最后有效 B/其他卡。取消、仅准备或未获实际确认都不解除原卡。原人门 retake 的 dispatch 权前置保持；新分支的确认只核具体取证请求是否真实获准，后续 dispatch/submit/登记权不由此授予，由实际 ActionPlan 核；缺权/缺额度可先形成已确认但不可执行的取证请求及明确实际阻碍，不造假合同变化、不消耗轮额或签封。
- **真正可派的 ActionPlan**：StageProjection 仍用 retakes 映射从原日志事件投影当前包的未完成请求，按 purpose 区分（[原取证投影](../runtime-v3/domain/evidence.mjs#L174-L191) 因原件不可恢复才删 validMaterials；正常 B 的补证不删）。保持 [gate](../runtime-v3/gate.mjs#L148) 对未兑现取证的 blocker，签前就绪为 false。nextWave 在评审结果通常返回 converge-user 之前按实际 Expert/被审组合/生效义务/包 life 和 B 认领该已确认请求；仅抑制该请求所代替的同一待决裁决，未完成的目标包不进入 done/accepted/待新裁决集合。将目标作为原 respond 的实际定向取证项（按现有 retakes/retakeFor 接缝，从请求取窄 W 和冻结 effect，而非按 staleTargets 默认为写材料）。其他独立待决卡/真实在途优先保持静止。目标可派才走原依赖、真实预算、写者安全和 ActionPlan 核权；无法派则按实际缺项/真实 blocked/recovery 等停止，不回退到重签同一技术卡、宽写或门通过。旧 key 的已耗/已撤子权不复活。实际派单前核 dispatch/submit，并核已知的实际登记前提（publishMaterial 至少须有当前 publishVersion、必保 keep；对明确点名的变更文件再核实际可派父项，不预扣未知未来次数）；以新 key 派生 W 和只读保留所需子权。缺权以原 request-authority 返回实际权限明细，通过 intent --access 的真实补权准备/确认恢复（实际新钥匙须有真实明细，重报同一已耗项不会重新发权）；仅权限增撤（不变实质履约义务/材料）不废掉取证请求，未生效或仍缺权不派。剩余轮额用原 roundLimits/projectRounds；若可派取证仅受已耗尽额度阻挡，签真实 round-limit 卡，绑定本请求 ID、实际反馈/材料、目标包和耗用，按原精确加轮核对，不赠额/重置。
- **向成员收什么**：新证据文件或尚无有效结果且无对应实际 failureRef 的检查，使用 publishMaterial（无证据路径时 W=[]，仍交完整 B 与实际检查；§7.3 keep/unlist 适用）。这是新报告版，不造 failureRef。请求若仅针对基座已有失败的纯复验，必须从 [planFailureActions](../runtime-v3/domain/evidence.mjs#L219-L264) 取实际已就绪 recheck、failureRef/修复与冻结依据，checks 与本包实际复验清单一致，paths=[]、effect=recordRecheck；未满足原修复因果/依据，不确认这种取证任务，而给现有具体修复/补证前置，不降级成宽写。若同时需要写证据或另做检查与纯复验，不能借一个材料报告代替指定纯复验；此次只选择一种真实效果，其他工作按原合法前置在实际新组合中处理。冻结后实际派单记录 retakeFor、W、证据项目和原 requires/checkRequires，不能因后来请求失鲜偷偷改 effect。原 B/Expert 作为历史触发/收单版本条件，不把将被取代的 B/Expert 挂成新增材料必须长期有效的循环 requires；真正材料及复验直接依据仍按基座核。
- **消费与新鲜度**：复用原 [intake 的 retakeFor 守卫](../runtime-v3/intake.mjs#L367-L391)，在新报告锁内额外核本请求实际版本/目标/effect 和已冻点名证据。publishMaterial 的点名路径须真实新增或改动且可核字节，其他 B 按完整清单及本次子权；点名检查须报告本次执行的 pass/fail，fail 留下真实失败；Runtime 只能核记录/版本与字节，实际运行及证据是否足够仍由独审和技术裁决判断。漏项、仅换措辞或点名检查 not-run 的 delivered 不能兑现请求：本次完整收单拒绝、保持原 B；不能取得证据可如实 blocked（空 paths、实际 not-run/fail），原 B 和欠账保留（不改变其他通常报告/复验的 not-run 语义）。只有真实绑定 retakeFor、当前阶段/包 life、规定 effect 的有效非作废 delivered 报告提交才兑现请求（有效指收单与依据合规，不等于检查 pass）；其前的确认、未送达、旧 key 重交均非消费，abort/安全退役或 blocked 的重试仍按此请求窄 W 与权限/预算重验。stageProjection 先核该新报告的实际完成，再判断其他合法合同/相关基线变化造成旧请求失鲜，不能把此补证自身换版当无关失鲜；未完成的同一来源不重签旧专家待决。原材料实际换版按基座即进入新鲜评审；纯复验不换 B，在共用 [currentReviewEvidence](../runtime-v3/waves.mjs#L613-L643) 同一选择器增加对该实际补证报告提交序的覆盖要求，保证该提交之后才获派新 Challenger 与必要 Expert（非旧 key 迟到重交）。保留真实失败检查对门及修复/复验链的约束；不把该请求确认、fail/not-run 或证据不足的报告当作技术通过。

此分支只限 Expert 实际缺证的原范围恢复。备选是在技术卡直接加“补证一轮”或另造通用取证命令：前者未冻结具体包、缺证/W 且收口后仍会命中旧待决；后者重复了原 retake 真实确认、资源绑定与收单模型。复用原取证事件、卡和 retakeFor，只给现有投影一个严格区分的原因并增加具体证据点，成本是低频一张实际确认卡及一个窄参数，不动高频 Expert 的 12/3 格、原人门取证或真实 blocked 语义。

失鲜/恢复由同一技术等待投影负责：重用现有执行合同生效下界、被审材料/报告覆盖、reviewFingerprint 及直接依据；以真实冻结报告/所审材料版本为锚，在读投影中显示失鲜与前置，在合法推进锁内只收口确已失效的这张技术卡（decided:superseded），重新走非作者 Challenger→必要 Expert→人工门。具体修复 [staleExecutionCards](../runtime-v3/derive.mjs#L223-L226) 目前只看 executionFloor，且 [refresh](../runtime-v3/cli.mjs#L3692-L3701) 只默认替代 human-gate；本次须让**实际相关材料/评审来源版本确已变化**也使对应 Expert 待决卡失效，不因为旧卡仍 open 阻止真实新证据进入评审。仅准备新卡、撤权/写界小改、未确认候选、无关包或配置变更不得悄悄吞掉其待决问题。临时同版磁盘偏离只作证据 blocker（恢复原同版可再核），不借之自动解除待决；合法材料换版即使同字节按既有新鲜度需复评，不能因此声称缺证已解决。所有独立未决卡、在途安全、真实轮额保持原判定，不用新的“技术卡解除”写接口。

已经签发的旧 keyseal/1 技术卡：原事实/选项/序号只读原样呈现；若其实际绑定为新鲜 Expert 待决，锁内拒旧 extra-round（不消费卡或额度），给上列实际恢复条件。旧缺新字段时从实际被冻结的报告/评审指纹/阶段核绑定，不由卡标题推测；无法核实则保留待决、原卡确有的安全结束或经合法新输入重签，不降级帮它加轮。真正 round-limit 的精确包额度、Challenger 的原升级处理、人工门可选返工/僵局与按包 blocked 保护不变。实际用户回复尚无法表达为合法的新事实时留等待，不能借允许加轮执行没有新依据的同样裁决。

## 10. 三段式短回执、按需帮助与固定提示

### 10.1 每次只说明一个合法出口

**短不是丢证据**。在现有 executeParsedCommand / renderFailure 与 DSH 投递回执的表现接缝共用一份三段式呈现（拟议 `receipt:{effect,blockers,exit}`，不占用原报告 effect）：

1. **本次效果**：observed（仅读）、not-applied（确知未执行）、committed（实际登记/写入/派发计划）、replayed（原结果重放）、partial（保留实际部分成功）、unknown（提交/收单未能证明）。列操作及实际证据（报告 ID/ver、manifest/差集、卡 ID、实际 key/会话回执、stage 走边事实等），不用 ok=true 推断用户已经批准、成员已完成。
2. **阻碍**：无则明确“无本次操作拒绝项”；否则列所有已知原因和相应证据/位置/必要条件。保留原 reasons/issues、blockers、missingKeys、blocked ref、pending/stale、实际选项及前置。不要将长快照内容或重复全帮助注入回执；失败标签、语法预期与可用作用域可直接对账。
3. **唯一合法出口**：STOP（本次办完/仅查询）、WAIT_USER（原卡真实用户输入/具体前置）、WAIT_MEMBER（已核收单、等通知）、CORRECT（明确参数/必要条件的当前纠正动作）、RECOVER（实际不确定或部分保留先核对）。多个独立阻碍仍完整列出，只给此刻可执行的必要第一步/等待；只有本次明确授权且前置满足才给实际写入口，不把下一阶段的一般建议当本次指令。不明参数/证据留真实空槽，不编造 ID/选择/用户话语。不在异常文案中自动发下一步、不给多个猜测命令串。

| 场合 | 效果 / 阻碍 / 出口示意 |
|---|---|
| status/gate | 已读取、journalSeq 与状态，门/授权缺项如实列出 / 本次查询完成，停止；不因门通过或发现 pending 而派发、代答、归档。 |
| plan 准备 / 意图或刷新卡 | 已准备实际候选（未提交 E/材料）或如实说明已直接登记；列实际待确认项 / 等真实用户确认（有卡原样呈现）或本次准备办完即停。 |
| deliver/review | 登记本次材料/复验/受阻或评审结论的事实，不说验收通过；列未解决检查/真实 findings / 成员本次结束，无需再调用或发摘要。 |
| 明确决定/route/走边/完成 | 决定已记≠已派；route 已记≠已走边；实际 stage-advanced 与 completed/partial 分清 / 仅办该件即停止，不默认归档；需进一步明确授权才推进。 |
| dispatch-plan 与 DSH 派发 | 终端只证计划/真实映射，DSH 保留逐 key receiptVerified、registered、accepted、priorActivityConfirmed 等；全量成功 wait-children；仅旧轮活动与通知确证时 wait-prior-turn（本轮未送）；任何未知/部分失败 recover，不重投已好项；awaiting-user/blocked/completed/archived 静止按事实出口。 |
| RESTORE_CONFIRM_REQUIRED / 授权不足 | 本次仅预览无写入，具体差异/风险、实际权限与冲突；当前唯一出口是完整呈现需确认的内容/先取得具体钥匙或核停写，绝非无条件再执行带 confirm。 |
| 明确语法/业务拒绝、未知 I/O | 明确未生效则标明无新材料/卡/波；退役 key 的实际 writer-activity 仍如实反映；若日志替换后视图写失败、宿主请求超时/返回非 JSON，则 unknown 或可证 partial，先核原事实/版本，不把所有 ok:false 当未提交。 |

保留通用机器契约（ok、code、accepted、manifest/reportRef、stop、waves/inflight、nextAction、原卡等），不要求 Lead 解析中文；query 的可执行字段按 §6 有意收窄。三段式是现有出口的精简，而非在原长 note/hint/next/fix 后再附第四段：删通用推进/旧修法及重复正文；receipt 引用原有结构化事实，确有既有消费者的 fix/短提示最多是同一出口的短别名，不复制原卡或重述全部理由。原生 TW_DISPATCH_OUTPUT_SCHEMA 同步 receipt 说明且宿主 schema 保持支持子集，sleep-confirm / member guard 消费原机器字段不改等待纪律。呈现器只组合处理器/适配器已知的实际效果与 ActionPlan/错误标签（不从文本猜状态，也不另核权）；renderFailure 的旧 fix/reasons 机器字段可保留，正文不重复三次。语法失败不为补提示去读内部任务目录，未知问题不生成可执行修法。卡签发事实、原 choices、授予明细、前置、原话、确认/审阅规则不得为了缩短而删项；完整卡是记录，短回执只是出口提示。

### 10.2 帮助树一次切齐

继续使用 [contract](../runtime-v3/help/contract.mjs)、[content](../runtime-v3/help/content.mjs)、[index](../runtime-v3/help/index.mjs)、[errors](../runtime-v3/help/errors.mjs) 的单语法源/结构化 reason 标签。root 只展示 §2 高频组及一行低频组清单/每命令可查方式；gate 从运维位置提升（业务实现不变），单命令/专题仍查真实参数和例库。commandUsage、requiredWhen/互斥、唯一地址槽、Expert 判别表、原生参数/输出说明及例库同步；读态 L4 恢复只述事实/条件，不返泛用推进模板。低频 restore 帮助明确第一步无写、第二步真实确认、有效/历史源、授权和停写、列表与确认冲突；仅已有合法的恢复/运维条件才提示相应入口。所有被保留的 21 命令、lead/decision/dispatch/progress、clarity 等已有专题仍可到达，alias 不计新增业务命令。

帮助与派单对账：L0 原生短描述/系统固定安全线，L1 总览，L2 参数/范例，L3 实际派单（新命令及本轮 W、保留项/复验/被审范围），L4 收据/错误。plan 说明未完成同轮重派保留限制、选择替换后旧单不可发新版、扩宽需实际方向；L4 对实际选择不匹配只指向当前合法新派单（不教旧宽单重交）；低频 refresh-artifacts 帮助说明 §9.3 的 --retake 两个分支、--evidence 条件/互斥、实际人决及未完成补证范例；更新 [五 JSON 组](../runtime-v3/help/)、member-hints 的正常/blocked/recheck 与 Challenger/Expert 角色示例、CLI 新派/续派/全量变体以及 waves 回执中的新例；inflight 恢复原已冻 prompt/promptFull/摘要**原字节保留**，只在真正新派单用新文案。各层共享同一参数源与实际领域条件，不恢复停用的 28,909 B 编排参考；现有三层规则读取位置不变，更新包内活动规则措辞、主 Skill 和仍活动的 references（source、scenario、topology 等真实命中处），不得重复把整本帮助常驻注入模型。仅主路径文字，帮助完整性/缺资源诊断和严格只读 help 降级行为保留。

## 11. 干净退役及切换清单

Task 1 已在 [protocolOf](../runtime-v3/domain/keyseal.mjs#L18-L30) / [loadTask](../runtime-v3/store.mjs#L350-L355) / [twInner](../runtime-v3/cli.mjs#L5319-L5330) 实际截断旧任务写；新头要求 semanticsVersion=1 与 intakeVersion=2。以下残留写入分支虽多已不可达，却仍在活动帮助/解析器/错误修法表暴露旧接口。仅改文案或继续保留 legacyRejected 的入口不能达成用户这次“彻底移除”。

| 基线已定位的活动入口 | 实施删除/替换 |
|---|---|
| [help/contract](../runtime-v3/help/contract.mjs#L18-L37) legacyOpen、legacyIntent 属性与旗标；publicParameters 只排除 legacyRejected，intent 的 historicalOnly 仍可见。 | 从 open 语法完全删除 --constraint、--exclusion、--acceptance、--scope-note；从 intent 完全删除 --add-constraint、--add-exclusion、--acceptance、--scope-note。删除该语义的 legacyOpen/legacyIntent、replace-version 标签及只服务它的解析/拒绝逻辑，不再把旧名当已识别选项。其他现行校验/不相干的退役旗标（如 agent-map --model-hint）不借机改变。 |
| [CLI](../runtime-v3/cli.mjs#L1994-L2024) cmdOpen 旧追加参数和专拒；[twInner](../runtime-v3/cli.mjs#L5334-L5364) 两入口 forwarding。 | open 只用 validateReplace 的完整五槽初始化；去旧转发与形参（函数内仍从合法 replace 取 constraints/acceptance/exclusions/scope.notes/waivers）。保留真实 rawRequirement / gap / access / routeRequests / expert 等现行字段和双版本防损坏。 |
| [reviseIntent](../runtime-v3/cli.mjs#L3875-L3929) 新旧分支、旧追加循环和 revise change.addConstraints/addExclusions/acceptance/scope；[intentPreparation](../runtime-v3/cli.mjs#L1024-L1079) 的旧 waivers 拒绝/旧语义分流；[intentAmendment](../runtime-v3/cli.mjs#L3973-L3985) 旧参数字段映射。 | keyseal/1 写路径仅保留整槽 replace（缺键不变，[] 清空，非空完整替换）；删除追加循环、旧 param/映射/专用报错和已核在合法新写中不可达的旧分流，不从新版本损坏状态回退旧口径。修订记录继续保存真实 change.replace 等；不改历史日志中已有旧字段。保留 gap 新增/实际唯一答复、--add-gap、--answer-gap/--answer、逐项原话认领/重复键保护、专业路由与权利校验；不删有效 intent.acceptance/constraints/exclusions/waivers/intent.scope.notes 值。 |
| [parseIntentAmendment](../runtime-v3/cli.mjs#L3988-L3998) 旧追加键 allowlist 与 replace-version 专拒；[cmdDecide](../runtime-v3/cli.mjs#L3203-L3206) amend 入口及锁内 [应用](../runtime-v3/cli.mjs#L3421-L3434)。 | amend 顶层仅保留现行允许字段：objective/risk/rawRequirement/answerGap/answer/expertReview，gaps/expertStages/checkScopeChanges/routeRequests，access，replace；删除 addConstraint/addExclusion/acceptance/scopeNotes 旧追加键（包括空数组等形状也不能接受，其他未知旧复数键原样按未知拒）。未知键统一现行 amend allowlist 的 USAGE/decide-amend，指向 amend.replace；取消 replace-version 分支。不改变“仅实际 human-gate rework 且带原 ID”才能附 amend；保留 rejectDuplicateReplaceKeys 对 wrapper/slot 重复 JSON 键的防护，不能因清理旧列表而放过重复键。 |
| [lifecycle.json](../runtime-v3/help/lifecycle.json#L80-L92)、[650–668](../runtime-v3/help/lifecycle.json#L650-L668)、[875–921](../runtime-v3/help/lifecycle.json#L875-L921) 旧参数 notes、branchNotes、replace-version/legacy-flag 修法及历史专例；[errors](../runtime-v3/help/errors.mjs) fallback、topics/native/recovery/member-review 的跨指路。 | 删除旧 flags 的 parameterNotes/专门分支/专拒 fix、旧命令实际 argv/JSON 例及复述旧名的活动提示；未知旗标只按现行解析器拒绝，帮助只给正确 --replace 示例；amend 的错误路径说明现行白名单/slot，不再出现追加写法。history-only 的另名重新授权、坏协议不可降级及其他真正安全拒绝仍保留（不能把“不出现历史追加键”误解成删历史只读保护）。清除 REASON_TAGS 中无发射点的该类标签、同码冗余匹配。 |
| 活动注入资源/规则：[主 Skill](../skills/team-work-v3/SKILL.md)、[scenarios](../skills/team-work-v3/references/scenarios.md#L60)、[固定职责](../runtime-v3/rules.mjs)、team-work/rules 活动文字、[AGENTS](../AGENTS.md#L37)、[README](../README.md)。 | 不再指导“旧任务仍用原追加接口/新旧不混”这种实际上不可执行的写法；统一历史仅查；另名开新任务真实授权；同时改 status、plan、restore 确认、路径/Expert 新主形状及短回执。只改与任务 2 相关契约；规则目录不迁、不恢复旧参考注入。 |
| 现存测试/消费者： [tool-help-governance](../tests/tool-help-governance.test.mjs#L143-L151)、[help-lifecycle](../tests/help-lifecycle.test.mjs)、[intent-contract](../tests/runtime-v3-intent-contract.test.mjs)、[keyseal](../tests/runtime-v3-keyseal.test.mjs#L591-L595) 的旧语义参数/专拒断言。 | 正例统一使用 replace/amend.replace；旧旗标及 amend 旧键变明确负例（包括空值、重复、夹带合法旗标，验证无写和真实现行纠错）；不再期待 replace-version 或 historicalOnly 帮助。旧任务夹具仅作为 history-only/损坏新头对照，保留 Task 1 约束不通过“旧格式可写”修测试。 |

切换时以生产发射点与公开资源逐项扫：`--constraint/--exclusion/--add-constraint/--add-exclusion/--acceptance/--scope-note`、`addConstraint/addExclusion` 及旧复数变体、amend 顶层 acceptance/scopeNotes、`legacyOpen/legacyIntent/historicalOnly/replace-version`、旧追加提示语。活跃 runtime/DSL/原生/主 Skill/仍活动引用/规则及生成帮助中的专用语法、旧错误目录、允许表和正向示例应无残留；负例测试、历史资料、[基座批准正文](twr-core-auth-gate-design.md)、[归档](archive/twr-post-blind-optimization-design.md)、已冻结 28.9 KB 旧参考及历史评测原件允许保留原字面但不得进入当前帮助/自动注入。合法的 replace 内字段或持久 history 原文不是待删项。未知旗标错误引用本次用户实际传入的未知 token 不等于代码保留旧常量；帮助不能主动教历史写法。

另做同一集合的接口巡检：旧 dispatch --writable/writables/userDirection 与 input schema/encode/修法移除；旧 run 主引导改 status 只读；restore 所有自动/错误示例不再指导不带确认的写回；先前 report 例的旧 --paths/--checks/--verdict 仅合法冻结输入兼容说明，所有新生成例用现代短形状。记得更新 aggregate G1–G10 的实际表项、修法 argv、固定职责及字节基线；不为旧计数放松门禁。冻结内容仅核摘要/不注入，不修归档的旧命令。

## 12. 实施顺序、验收矩阵与切换

### 12.1 深模块与抽象门槛复核

现有深模块 ([derive/ActionPlan](../runtime-v3/derive.mjs#L500-L510)、[keyseal 授权](../runtime-v3/domain/keyseal.mjs#L223-L261)、[commitRecipe](../runtime-v3/persistence/commit-recipe.mjs#L47-L69)、[intake](../runtime-v3/intake.mjs)) 继续集中状态判断及其操作。拟议新增只限一个领域范围选择/材料核对的共用 Interface、一个局部恢复选择/预览函数、一份 Expert 判别数据和短收据呈现，不按执行顺序拆多个 StepHelper。I/O 及宿主是实际 seam，纯函数/既有真实 CLI/适配器测试跨同一 Interface，不为了测试在业务参数中塞注入标志。

| 拟增的最小结构 | 三问（不用它差在哪；选错撤回成本；等第二场景的代价） |
|---|---|
| ownerSelection（原 intent-prepared 的一个可选字段）+ ownerScope/materialScope 选择和核对 | 无它要么在 dispatch 反复传范围、要么把缩权写进已批准 E 导致材料失归属；数据一旦发布会跨调用/冷恢复，错误的持久范围很难撤回（需安全切换/重授权）；当前 plan、派发、intake 已是多个实际消费方，推迟会继续留下双口径，必要。复用原事件类型/原权限项，以有效材料回应而非派单开出为结束锚（包括安全结清/重派），选择身份同时核下一派单与实际收单，避免第二份计划账本。 |
| 单专家组合表、原报告规范化 | 直接写多处 if 会使 15 格/help/实际 role validator 漂移；晚改表是局部修改，但第二消费方（帮助/旧结构化 intake）已在，抽成纯有限数据比多套枚举更小；不实现开放式策略引擎。 |
| restoreSelection 的共享预览/确认选择、receipt 的共享呈现 | 不集中则读写选源和修法不一致、CLI 与 DSH 各造“成功”；现已有两入口/多个回执消费方，局部纯组织可一下午撤回；现在做简单函数即可，不增预览票、通用事务、插件适配模式或新的状态图。 |
| 原取证卡/事件的 expert-evidence 分支 | 仅收口旧技术卡仍会被同一裁决静止，只有对具体缺证的已授权任务及实际回应才有实质出口；持久化语义较难撤回，故增加明确 purpose 并保留原人门不可恢复分支，不混为一义。原重新取证与 Expert 缺证均为真实场景，复用原资源绑定、retakeFor、报告及轮额，不造通用恢复命令或新工作流。 |

不增加 service、补偿队列、状态机或通用授权 DSL；防御集中在主路径的原有锁内检查与少量真正不可逆风险处。异常/运维问题按 §2 分流，不为低概率外部环境设永久代码兜底。

### 12.2 建议后续实施分包（不在本轮派发）

共用 CLI/解析器/授权接缝无法安全拆成四个并行 Owner；推荐两包**串行依赖**，不在不同包重复写同一文件，合并才作为候选产品。

| 包（拟） | 唯一 Owner 范围/完成条件 |
|---|---|
| ux-contract | 独占 runtime-v3/ 受影响模块（CLI、域/收单、读卡/波次、规则固定职责，以及 **整个 runtime-v3/help/**），bin/tw.mjs、dsh/ 相关绑定、主 Skill/活动 references（不包括停用的旧 dsh-orchestration.md）、相关 team-work/rules、AGENTS/README 的活动接口说明。**同包拥有 tests/help-lifecycle.test.mjs、tests/help-member-review.test.mjs、tests/help-recovery-ops.test.mjs、tests/help-dsh-skill.test.mjs 及 tests/tool-help-governance.test.mjs**，同时拥有 tests/runtime-v3-*.test.mjs、tests/dsh-dispatch.test.mjs、tests/dsh-plugin.test.mjs、tests/dsh-subagent-session.test.mjs、tests/support/v3-fixtures.mjs 等直接依赖契约的夹具与测试（具体需要的文件由 Lead 依本清单核）；产出可共同运行的核心行为与帮助/真实替身组合，不把帮助测试交另一个 Owner 以后补。内部先实现计划/收单与 keyseal 接缝、技术待决，后改共同语法与 CLI/DSH、回执/帮助，并逐批跑同包正反专项，不能把旧 parser 和新行为作为发布态。 |
| ux-integration（依赖 ux-contract） | 独占 tests/repository-contract.test.mjs、tests/e2e-root.test.mjs、tests/e2e-b-matrix.test.mjs、tests/dsh-plugin-e2e.test.mjs、tests/tag-agent-auto-register.test.mjs、tests/tag-hints-runtime.test.mjs 等剩余组合调用与契约核对（如实际用到则在此迁移调用例）、docs/file-inventory.json（新增/移动文件核对），实际需要的当前进度记载仅在实施验收时更新。核全部入口合版、零模型全仓与发布清单。发现前包代码/帮助问题，由原包合法返工修，不跨包编辑。 |

Lead 获批后按真实路径列可写互斥、完成标准和依赖；若发现共享文件牵连则宁合成一包，不拆 parser/帮助与帮助测试；不为实现顺序硬拆波次。已归档/批准历史材料、盲测评测脚本和结果、停用参考、工作流路线/项目规则目录迁移不在任一包；只有与本次实际接口相关的测试调用/断言迁移，不改变盲测判据、运行预算、gapEndProof 或事后评分。冻结的历史评测不是新工具的正向用例，若后续评测需要适配新契约留 Task 3；不得通过修改历史证据或跳过失败使本任务报告“全绿”。当前 npm test 入口见 [package.json](../package.json#L31-L35)，按实际与生产接口相关的在场测试迁移，保留其独立断言；若确有冻结评测与当前测试发生实质冲突，列证据交 Lead 确认范围，不偷偷兼容旧写协议或改历史评测。

### 12.3 待实施的正反验收矩阵

以下均为拟验收，不是本设计已执行/通过的测试结果。正反都用真实 CLI/parser/锁内域及 DSH 绑定替身的生产入口；不单靠检查帮助文案或注入 fake success。除明确允许的 writer-activity、卡/报告等真实效果外，以日志 seq/字节、原始文件、当前材料/检查、钥匙使用与派发/映射调用数为证；对于预览/只读/语法拒绝同时核锁目录与快照/视图无写。保留 Task 1 已验证的并发、EIO 原子提交/重放、证据与封条新鲜度及历史只读对照。

| 验收点 | 正例（应发生） | 反例（不应发生/正确出口） |
|---|---|---|
| U1 地址/只读 | status/gate 位置槽、兼容 --task/run alias、终端/通用 tw；空项目/活动/待决多卡、blocked、在途、失效、completed/partial、归档及历史仅资料；锁目录/缓存不可写仍返回事实；与实际 gate/ActionPlan 阻碍一致。 | 双地址（含相同）、多位置、缺名/非法名、位置给写命令、非法 help 混用/全局根、旧 dispatch 参数；无写无子会话/签卡/推进/自愈，history-only 或坏新头不降级；查到可推进、可签卡或完成也无 DISPATCH_HINT、next 写提案/归档或可投递正文（X32 回归）。 |
| U2 范围准备与解析 | 单 Owner 单 outputs 多 --path、含逗号空格冒号及 none 文件、目录尾 /、显式 kind/辅助及多 outputs；--no-files 真实空；首次 P→获权 E→实际 W；首次确认/直授已覆盖、缺角色 X41；相同准备/计划、当前阶段已批后继/E2E 模板无重复申请；多包原 --packages 与 recovery 合法。 | --path 遇多/no outputs 拒并列实际选择，no-files+其它、单/多包/恢复模式混用、坏路径/祖先/物理别名/越根/非法 kind、缺计划/未授权、旧 writables (含空数组/none) / --writable 推进拒绝且原生无 CLI/宿主调用；未知额外字段不默默忽略。 |
| U3 缩权生命期与并发 | E=A/B、W 仅 A 或 []：实际派单与选择引用/钥匙同批冻结；有效材料 delivered 才完成选择（复验/待卡/评审不消费）。真实受控首派创建前预检失败→abort→修配置（绑定未变）→冷读新 key；真实安全 retire 或 blocked→按包 retry 同一未完成回应的新 key 均按原 W；显式重新选择（在原 W 内或有 Human 确定扩宽方向）后才用实际新 W。已完成独立新轮才按当时 E 复用。真实宽单 blocked→获准 retry→plan 进一步缩 W（E、B、阶段/包 life 不变）：只让实际新选择生效，不更改原冻结单；新 key 合法绑定。未换选择且实际权限/前版满足的同 key 更正仍成功；相同旧 blocked 回执幂等无新事实。 | --no-files 不使 E 消失；未完成不得回落 E 或复活旧权；在途不可改冻结单；未证停写、未解 blocked、权限耗尽/撤回、合同/前版换版、跨阶段/life、候选改回不能偷派。缺明确扩宽方向拒绝扩大；已交付但又被作废而回到未完成或仍有该回应 blocked/retry 时，不假完成/洗预算，不按展示轮数猜。补测选择替换/材料收单并发的两种锁内先后：替换先提交则旧宽单在新单生成前后均拒新版本；合法旧更正在先，plan 以真实新 B 绑定。仅待批/重复同选择不伪造替换，改回旧范围或真实新选已完成亦不复活旧宽单。 |
| U4 keep 与 unlist（重点） | B=a,b，W=a：改 a 并同列 a,b（普通及含逗号 b 均测）；W=[] 且有 B 的完整回应。分别通过实际 abort/安全 retire/blocked retry 后新 key 核 frozen W、父子钥匙、b 仍仅 keep（原 kind/SHA/作者）及实际 C，不扩大声明/宿主写界；另在上述真实 blocked/retry 后进一步缩权，确认旧宽单尚未作废且其报告/发布/修改及 unlist 子权仍实际有效，E/B 未变；新窄单可依自身 ref 交完整 a,b，b 保留原 kind/字节/作者；原已接受回执仍幂等。不换选择的合法同 key 更正/移出保持。真实明确本版 unlist 移出，W 内已有实际 unlist 的合法移出、全部旧项授权移出且允许无文件。 | b 漏报/误删/脏盘/坏快照且欠 unlist 同步拒保 B（恢复预览或 blocked）；同轮新 key 不得因 E 宽而给 b 派生宽 register/unlist；选择已生效后，真实旧宽单提交新载荷（遗漏 b 或试图更新 b）必须在基础权限仍有效且当前 B 尚未变化时因选择绑定不匹配而拒绝，核原 B、报告/快照及钥匙消费均不变；新选择完成也不能令旧 key 恢复发布资格。越界路径、改 kind、keep 重加、未授权 W 外移出、物理别名/跨包、撤权/耗尽/前版变化仍拒。空 W 不等于空清单，不部分提交。 |
| U5 报告/复验 | 字面重复 --path，三类检查名称与 --no-checks、合法冻结旧 path/check 形状归一等价（同 payload 和字节幂等）；正常修订版/同 key 修正；实质 fail/not-run 保留欠账，按指定检查真复验、精确不适用证据；blocked 记录原因原基线不变。 | CSV 拆新字面路径、混用新旧形状、重复检查（跨不同结果）、空白、带值 --no-checks、未知字段、blocked 非空路径、冒名、逾期依据及把空路径当 recordRecheck/伪 pass 皆拒。原作废迟到活动记录/权限撤销不被删；后续别的 key 新材料不被旧版覆盖，快照/原子批次中断按真实事实恢复。 |
| U6 restore | 默认/指定历史有效源的 preview（无锁/无写/不耗权）、--list 和 brokenVersions，真实目标 missing/same/different、二进制大小/SHA 及基线 mismatch；有实际授权/停写的 --confirm 后原字节恢复、history 不改 B、回 gate 重验；合法重放不重复耗权；已有 archive 同样二次确认。 | R27 类仅预览请求绝不写；无确认/非法布尔/重复/--list+--confirm；坏或不在当前清单的默认源不回退、选错历史/源变更/无实际授权/已耗尽、路径 symlink/非文件/外逃、冲突卡/在途或旧写者、目标再偏离、读写异常不盲覆盖或谎报提交；historical-only 不能执行。 |
| U7 专家矩阵 | 按 §9.2 参数化 15 格，在真实 Expert 派单、其他形状/依据合法时实跑 12 成功（1+2+9）、3 拒绝；accept 缺 form 合法等价，显式 ready 同义，rework 两种均按 scoped must-fix，9 格均真实 awaiting-user/零额外波；兼容旧结构化输入同表，中立 Challenger 三推荐。 | 非 accept 缺 form、错技术/形态/信心/理由、旧新混用、非专家用新旗标、accept 带 must-fix/rework 漏合法 scope、未被审包/错 key/被审基线失鲜/作者评审等拒；未获技术通过不能签门。保留真实 checkScopeEvidence、内容/裁决双结论区别。 |
| U8 待决实质恢复 | 三种待决各测：真实选择→合同生效/独审，已有新证据→合法刷新→新评审/裁决，实际限制/结束。另原业务合同不变、无 blocked、无候选文件且旧 key 无可用报告/发布权的真实 need-more-evidence 卡→--retake/--evidence 精确准备→实际用户确认/必要补授→ActionPlan 真新 key（目标包、W=[] 的完整 B 回应+实际新检查；另测点名新证据路径、真实已就绪 recordRecheck）→实际新报告后新 Challenger/Expert 方可人门。实际预算耗尽时只给绑定此任务的真 round-limit，按原机制加轮。 | 新技术卡无泛化 extra-round、旧此类加轮拒；仅准备/取消/无确认/错 Expert 版/非被审包/超范围/非法 --evidence/不符合原人门 retake 不解除等待。确认不算补证，缺实际权限不派；漏项/未执行/迟到旧 key/无绑定刷新不消费；真实 blocked 须实际 retry 且保窄 W；已确认未完成不重签同一裁决/不越门；fail 是真实失败、not-run/无证据不通过。旁卡、依赖、真实轮额不被吞，未就绪复验不宽写，实际有效复验后不得用旧独审裁决继续。 |
| U9 三段回执及帮助 | 真请求的效果/全部阻碍/一个出口可机械核；DSH 3 nextAction 和 5 stop 保留，部分成功与超时准确；成员 guard 在 --no-checks 置任意合法位及新语法仍凭成功 reportId/实际 task/key；总览折叠、21 命令+alias/7 专题可查；各帮助例按实际前置执行（含 --confirm 的真实授权与 preview），L4 发射码/标签→当前合法修法例与 parser 对齐；root 体积/常驻不因低频文案重复增。 | 纯查询、已办完/已报告不得诱导写；等待不轮询/代答；非法/不可验证投递不重投好项；结构化卡/frozen prompt/promptFull 原序号/摘要完整。未知值/长 canary 不回显私有全文；坏帮助资源按原诊断，严格仅 help 配置失败降级；禁止退役旧语义指导或旧参考注入。 |
| U10 退役切换及组合 | --replace 五槽及 amend.replace 真实清空/替换/缺键不改、合法 gap/精确义务/人门；新旧协议互斥，合法新版日志重放、有效历史资料/冻派单原件保留；实包静态清单与库存吻合。 | 每个旧旗标、amend 每个旧键（含空数组与合法 replace 混用）用真实 CLI 拒绝、无任务事实变化，不由专门 legacy 解析当合法；重复 JSON slot/wrapper、坏新头/混合协议、旧任务写/restore/决定/推进均拒；静态扫活动输入/帮助/例库/固定发射标签无退役专用入口；不可为全绿恢复旧写协议。 |

实施阶段需按同口径运行 help 四套及 G1–G10、真实 CLI/core/keyseal/intake/并发/intent/拓扑/死门、DSH 替身、集成契约等专项，再在临时 HOME、零真实模型环境跑完整 npm test 与 npm pack --dry-run --json --ignore-scripts（核 file-inventory 对应发布文件逐个在场，无新发布测试/evals/历史稿）。记录实际总数/失败原因/条件 skip（如缺 DSH_TEST_HOST）；不承诺与 789 相同、不把宿主未跑或物理断电未测计 pass。若根套件确有失败必须定位、保持真结果并合法修本范围；真宿主完整三层验收、盲测、评测终态导出及旧参考退役仍是 Task 3。任何本轮其他改动若需重开批准，先停依赖工作。设计阶段不执行这些测试/打包或写其他文件。

### 12.4 上线切换与恢复边界

后续合版须同一发布集合完成 CLI/原生/schema/活动 Skill/帮助与测试的新形态；切换前确认旧写者/旧成员冻结调用与自动化脚本已核实，已有 keyseal/1 报告兼容仅读取原事实/规范化报入，不改冻正文、原报告/卡、原版钥匙或历史字节。无新协议版本迁移或双写；ownerSelection 与 purpose=expert-evidence 的精确取证事实仅在新代码同一运行集合产生，禁止让忽略其语义的旧推进器读写任务。不恢复 task1 已截断的旧任务：history-only 仍只查资料、核停写后另名新开并重新授权，不能复用旧卡/钥匙。发布前保存可信基线；发现切换阻塞先停止推进/真实写者，保全日志、快照与原件，依法重用同协议合法重放或从核验备份恢复（如果已产生新选择事实则不可将旧程序当透明回滚运行）。不新增迁移器、自动回滚系统或旧任务强行改头。不得在未批准时覆盖实际 profile、发布、提交/归档；用户批准后由 Lead 按实际运行时契约另行协调，不在本设计阶段执行。

**批准口径**：人工批准本文件表示同意任务 2 §1–12 的具体新工具/权限投影、上界与本轮写界分离、范围内收单、显式 restore 防呆、Expert 两问与待决实质恢复、退役列表、同包治理与零模型验收计划；不表示产品已经修改或任何拟验收已经通过，不包含 Task 3 或新的平台授权设施。实质方向/范围变化按既有评审及人工门重新批准，不能用摘要或历史建议替代本正文。
