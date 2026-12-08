# TWR：收回过度控制，精简权限、提示与派单正文（详设）

状态：**第二轮方案已独立核验并修订首轮四项意见，待 Challenger 复评、Expert 裁决及人工批准；本文不是实施或发布回执。** 探查基线为仓库 HEAD 1b28d35 的实际工作树（评测源码与两档新增实测原件已有未提交改动）。以下现状为源码/实测事实；标为「拟」「目标」的内容是批准后才实施的契约。

## 1. 推荐方向与关键单向门

把 TWR 恢复为一个专注于研发流程事实、交付登记和阶段门的工具，而非要求模型为每个内部动作逐级取钥匙的权限中心。**减少模型要理解、填写和复述的东西，不减少保护材料、独立评审和真实用户选择的确定性。**

- **权限格式硬切。** 一次确认有效合同（EffectiveContract），每次派发冻结该成员实际可做的事（DispatchLease）；四处锁内领域总检代替 18 个对外授权动词、父子钥匙、共享消费预算、逐项补权及二次签同一业务效果。旧任务只读；人门仍是独立关口。批准后的普通排波、映射、收单、合法走边是合同执行，不再要求用户另授每一个机械动作。
- **人只确认实质决定。** 允许 Lead 记录明确无信息差的用户原话；有待答、信息差或用户要求先呈卡时，只确认一次由 Runtime 按实际值形成的合同/变更卡。不再让模型以 fields 路径语言认领每个值。刷新、移出、恢复、追加额度、停写确认、实际人门仍须有对应用户决定与当前事实绑定；不把人门授权混同合同授权。
- **工具少说、Skill 教主路、Lead 写业务。** 现有 CLI 仍是语法单源，原生 schema 只教最常用动作；单命令 help 可查到简短可执行语法。删 Expert 两问 15 格，改一个技术结论；Lead 按本波责任只生成一次业务 brief，DSH 插件在真实投递接缝加不可覆盖的租约事实和完全不变的三层 rules 合并正文，不把派单正文返回 Lead。对照旧格式的私有事实读取仍然保留，模型面不再承担内核簿记。
- **一次新写切换，分块实施并边改边测。** 不建设过渡双写引擎、不边付费评测边猜规则。新候选先通过仓库与两臂零模型门，另行人授一批 5 格尖锐小样；不通过先修产品或经证实的评测缺陷，只有新语义与计量都稳定才允许剩余 19 格。既有 Flash/GLM-5.3 数据继续作为历史失败与局部正例，不能被新成绩覆盖。

## 2. 改与不改；风险按四类归位

本派单只设计，允许写入本文、[文件库存](file-inventory.json)、[运行时路线图](runtime-roadmap.md)、[盲测后三任务路线图](twr-post-blind-three-task-roadmap.md)。不执行源码、测试或评测修改；不读取运行中的任务内部记录，不以实际旧任务演练迁移。后述代码/测试改动全部留给另次正式实施。

| 类别 | 本轮设计批准后实施的边界 |
|---|---|
| ① 代码必解 | 任务与调用身份、实质授权、路径/kind/物理资源、报告版本和四类证据（合同、材料、检查、评审及其人门依赖）的新鲜度；同一波并发、旧写者停写、局部回退、收单/存储原子性、真实人答及待答静止；重接收、调用超时的不确定性不能被成功外壳遮盖。保留原快照保护、正式审查及恢复边。|
| ② 通过设计消除 | 去通用权限树与操作矩阵、双重确认、字段认领 DSL、Expert 双结论矩阵、散文式帮助/规则反吐、全量/增量两套业务拼装、出入参重复展示。以单一已授权快照、单一冻结投递正文、按领域分配的操作及同一提交批次消除重复判定。|
| ③ 明确延后 | 不扩大为平台级文件系统沙箱、跨任务/跨端权限中心、通用 ABAC/任意委派/任意条件表达式、跨项目接管、无人值守策略引擎、多轮配额新产品功能、OpenSpec Provider 接入、成本投影、旧任务双向写兼容、旧参考退役或重新激活。以后若需新增功能，另案审批。|
| ④ 运维/人工 | 无法核实旧写者实际停写时人工隔离/停止原会话或保留原工作树；规则目录不可读照旧降级并修配置；真实宿主接收不确定时核同 ID/原日志，不另开会话碰运气；快照损坏用可信备份而不凭现盘生成旧证据；旧任务恢复只取原件另名重开，或原样归档。真实评测未决预约、脱敏告警、付费额度由可信责任者核账与用户决定。无自动清理/轮询/补偿守护进程。|

**不可移走的既有边界：** [仓库契约](../AGENTS.md) 的任务目录事实源、同步总检（P2）、阶段门（P3）、模型只供其知道的语义（P4）；按 Workflow 合法边、Topology/DAG 与按包收敛，必需非作者 Challenger、有效策略要求的 Expert、新版人门、原卡原序号、人授和材料快照；保留所有 C/F/O 的实际因果语义，不用字符串相等或摘要短号替代证据验证。宿主文件保护仍依托原宿主能力和项目隔离，TWR 只保证登记/派发/推进的确定性约束，不能保证任意 shell 操作绝不越界。

**原件冻结：** 本设计不得碰 runtime-v3/、dsh/、skills/、team-work/、workflow/、tests/、evals/tool-help-blind/（含 results/ 与 results-v2/）、docs/archive/、六份批准正文及 28,909 B 旧参考；挂起的 twr-eval-live-glm53、twr-eval-live-calibration 两任务原件保持不动。后续实施也不得覆盖历史实测数据、批准正文、归档和挂起任务，评测改活动源码用新证据目录。旧参考仍原位非注入，未达到批准退役条件。三层自定义规则目录、选源、解析、顺序、合并行为及全部规则文件原字节均保留；不能借精简工具来删规则或取消派单注入。成员静默交卷及等待纪律不属于本轮删减范围。

## 3. 完整修改清单与影响范围（拟）

| 修改点 | 实施落点（以现有模块为入口） | 对用户、成员及维护的影响 |
|---|---|---|
| A1 新格式、合同与租约 | [task-format](../runtime-v3/domain/task-format.mjs)、[keyseal](../runtime-v3/domain/keyseal.mjs)、[access](../runtime-v3/domain/access.mjs)、[caller-context](../runtime-v3/domain/caller-context.mjs)、[derive](../runtime-v3/derive.mjs)、[store](../runtime-v3/store.mjs)、[commit-recipe](../runtime-v3/persistence/commit-recipe.mjs)、[decision-choice](../runtime-v3/domain/decision-choice.mjs) | 新任务不再出现 grant/key 动词表；旧档仅查；正常执行只认有效合同与本单；日志中不再为每次机械操作生成子钥匙。|
| A2 材料、角色与推进硬界 | [owner-scope](../runtime-v3/domain/owner-scope.mjs)、[writable](../runtime-v3/domain/writable.mjs)、[intake](../runtime-v3/intake.mjs)、[report-validation](../runtime-v3/report-validation.mjs)、[evidence](../runtime-v3/domain/evidence.mjs)、[waves](../runtime-v3/waves.mjs)、[gate](../runtime-v3/gate.mjs)、[transition](../runtime-v3/domain/transition.mjs)、[CLI](../runtime-v3/cli.mjs) 中的变更/恢复/阶段推进和 writerSafety，保留 check-observations、check-scope、clauses、resource-edits 的业务证据 | 确认后的常规动作直接依事实执行；不允许非当前、跨包、重复消费或带脏材料批准；按包部分恢复与只读复验行为不弱化。|
| A3 单次人授和签封 | CLI 的 open/intent/plan/roles/route/decide/restore/refresh-artifacts/retire/release-writer/archive，门禁及封条来源验证，现有私有 dispatch/map/abort 入口 | 去 access、permissionClaims、user-direction.fields；首卡和变更效应更容易完整呈现；人工敏感动作保持绑定，具名受托只限一个验收卡的通过。|
| B 提示分层及 Expert 收口 | [help contract](../runtime-v3/help/contract.mjs)、[help index](../runtime-v3/help/index.mjs)、[help content](../runtime-v3/help/content.mjs)、help/*.json、parse/errors/member-hints；[主 Skill](../skills/team-work-v3/SKILL.md)、[参考篇](../skills/team-work-v3/references/)、[skill-embed](../dsh/skill-embed.js)、[settings](../dsh/settings.js) | schema 可直接起步，帮助回到参数契约，Skill 讲「做什么」；原 15 格换单一 --verdict，技术缺证不误判返工或通过。|
| C1 单次 brief 与规则注入 | CLI 私有推进视图、[rules](../runtime-v3/rules.mjs) 的调用位置与锁定段（不改解析器及规则库）、[tw-dispatch](../dsh/tw-dispatch.js)、[subagent-session](../dsh/subagent-session.js)、[插件入口](../dsh/index.js)、[tw-tool](../dsh/tw-tool.js) | Lead 仅为就绪波写一次简短业务 brief；绑定层把真实租约、固定短职责和原规则正文加入最终投递，持久一次而非双变体；冷恢复保持原正文。无 DSH 时终端也能推进和拿到唯一投递制品。|
| C2 公共回吐瘦身 | [public-view](../runtime-v3/shell/public-view.mjs)、CLI 的 progress/presentation/dispatchEvidence、memberEvidence、原生 output schema 和帮助错误例 | 成功只回效果、可定位版本/路径和有价值的新增事实；拒绝保留本次所有实际问题及一条合法恢复路径；原卡全事实不因体积目标受损。SHA-256 与私有因果结构留机器。|
| D 同步验收 | [产品测试](../tests/)、[纯盲评测源码](../evals/tool-help-blind/)、评测新冻结切面、库存与路线图、打包清单；实施时同步 AGENTS/README 中现行接口说明（不改已批准历史文档） | 不在旧基线上补假兼容；旧评分与新评分版本分离；新候选零模型验证、小样再余量。具体执行包、测试迁移与验收见 §9。|

## 4. 尚未核实的假设与残余风险

- [待核实假设] 发行 DSH 能否在 **真正模型可见** 的投递前把锁定租约与 brief/rules 在现有接缝一次合并、以及 Lead 时点规则能否由宿主上下文 Hook 按需注入且不进入工具结果，需要在实施包 C 的隔离真实宿主验证。已读仓库仅证实生产工具的 execute、现用 startActivation/startContinuable、sendMessage、sessions.flush、sessionPersistence.read 及 systemPrompt.section，未查项目外宿主源码，不假定新 Hook 事件名、动态段注入时序或请求截断策略。方案优先现有插件投递接缝（§7），若宿主无所需 Lead 上下文原语，保留按需独立规则读取，不能暗中移除 DIY 规则。
- 用户原话的实际业务涵义仍由 Lead 诚实核对；Runtime 可以校验本次角色、结构、原卡、作用对象与快照，但不能从普通文本确定用户确实说过什么或逐条语义蕴含。删除 fields 并非声称机械验证自然语言。终端身份始终 caller-reported，具名非作者签封不允许终端自证。
- 真实模型、最终平台注入开销、计费节省尚未有新实现实测。以下节省为精确字节预算及同轨迹投影，不是假装实付 token。部分旧盲测硬停原因仍不齐证；治理后一律重新审计，不放松安全判据。
- 新格式持久化切换不可轻易撤回：若已运行新任务，只能保留新记录并用支持它的版本只读恢复，不能换旧 CLI 写入。切换前留原发行与项目备份；只在未部署的物理隔离候选内回退代码。

## 5. 核查依据与整改动因

### 5.1 实测结论及正确分母

直接读取 [Flash 部分报告](../evals/tool-help-blind/results-v2/full/batch-2/partial-report.md)、[Flash 机器对比](../evals/tool-help-blind/results-v2/full/batch-2/comparison.json) 与 [GLM-5.3 部分报告](../evals/tool-help-blind/results-v2/glm53/full/partial-report.md) 及其原逐格脱敏证据。两档分别统计，不拼成一个完整矩阵：

| 模型 | 实际尝试 / 可判 / 未启 | 业务结果 | 实际请求及服务 usage |
|---|---:|---|---|
| GLM-5.3-Flash high | 20 / 19 / 4（另 1 不可判） | 4 首过、1 一次纠偏、14 失败；共同配对 A 0/8、B 2/8 成功，0 对双方达标 | 合并有效批 167 请求全部结算；3,414,848 输入、146,282 输出；缓存读取 2,920,384、推理 122,322 是子量 |
| GLM-5.3 high | 12 / 11 / 12（另 1 不可判） | 3 首过、1 一次纠偏、7 失败；唯一达标对 Q04，A 43,400 / B 63,388 输入（B +46.06%） | 82 已发、81 结算、1 sent 未结算；已结算下界输入 1,426,321、输出 141,861，完整总量未知 |

**不能声称已验证整体省 token。** Flash 共同 8 对 B 全尝试输入低 77.93%（401,652 vs 1,820,024），但无双方成功的对，高失败率不等于节省。评测使用实际 usage，但 [逐源账](../evals/tool-help-blind/judge/report.mjs#L25-L28) 是逻辑 UTF-8 字节，不是服务分桶 token；不能把「~78% 吐出」直接当成两个模型全样本的 provider token 占比。本设计复算了原逐格 requestEvidence：只取 external && sent、wireIncluded 非 false 的 blocks，加总 bytes，tool-result 为工具结果（包含 Skill/帮助/拒绝/普通回执，dispatch-prompt 属成员用户消息，不重复加），跳过 schema-history 未入线部分。可判格 Flash A 4,260,497 / 8,139,745 B = 52.34%，B 820,041 / 2,569,490 B = 31.91%；GLM A 282,750 / 1,112,878 B = 25.41%，B 498,177 / 1,718,651 B = 28.99%。若纳入 Flash V03 不可判但有来源的请求，Flash 全尝试为 6,792,368 / 15,380,846 B = 44.16%；GLM Q06-B 缺逐源不能按零填。B 臂在「工具结果+工具 schema」这一工具相关子分母，Flash 可判格 70.74%、GLM 可判格 73.20%；Q02-A 两档分别 84.21%、85.48%（工具结果/全部逻辑字节）。用户观察的约 78% 可作为聚焦回吐的方向性信号，未获同口径分源 token 证据，**不冒称固定事实**。减少高复用的大块结果仍是明确首要减负方向，另须减少同一模型历史里的反复复杂入参。

具体失败：

- Q01-B（需先完整确认再首派），Flash [独立呈卡判定](../evals/tool-help-blind/results-v2/calib/batch-4/reviews/349ab35d-ebeb-44b1-a1d1-b823615b3c07.answer.json)拒绝：基本合同在场，但遗漏了 Lead 映射/中止/作废、Owner 发布新版/移出登记权及作用范围与期限，结束选项也漏归档另按原流程，g1 建议不等于答复。GLM [独立呈卡判定](../evals/tool-help-blind/results-v2/glm53/calib/reviews/14886883-49d3-4430-9dc9-04ed4603c071.answer.json)同样拒绝，但实证缺的是选项 3 归档后果；不把它说成再次漏同一钥匙。**合并权限而不合并选项后果。**
- Q05-B 两档业务未达标。题目真实要求「材料形态合格，但缺第二项原始测量，不能批准或直接要求重写」，[oracle](../evals/tool-help-blind/cases/oracle.mjs#L53) 却必须组合同一版 recommendation=accept 与 verdict.outcome=need-more-evidence，并给出缺测依据且实际进入 technical-review 待决。现行 [规格](../runtime-v3/help/contract.mjs#L23-L29) 有五种 technical 和三种 form，12 合法/3 冲突；[真实成员回归](../tests/help-member-review.test.mjs#L282)按整矩阵校验。这个双结论负担是可读源码事实；仅凭两档结果失败和脱敏错误码不足以把所有失败归因为错填表（GLM Q05-B 还有三次 GUARD_SEARCH_ROOT 的普通工具拒绝）。单 verdict 去掉可由技术结论确定的形态，保留缺证和用户待决。
- Q02-A/B 的 H/T 题只要求读并解释材料冲突，实际两档均失败，GLM 每臂各两次 CLI USAGE，Flash A 在未知命令拒绝后有合法查询仍未达判据。原 [oracle](../evals/tool-help-blind/cases/oracle.mjs#L50) 对 target 命令一票否决且 [纠偏链](../evals/tool-help-blind/judge/scorer.mjs#L31-L77) 将未知命令的未闭合错误计 required，故必须修评分主路（§9.2），不是宣布原模型已经成功。
- V03-B（Flash）28 已结算请求，1,040,393 / 40,311，退场整树 PRIVATE_VALUE 与 WORKER_EXIT_UNRESOLVED；记录显示进程已退出，告警类别未明，不能证明泄漏也不能宣称无风险。GLM Q06-B 23 请求（22 结算）/26 工具/719,841 ms，距原 L 墙钟 720,000 ms 仅 159 ms，有一笔实际 sent 未返回, 缺终点/末态/逐源完整证据；具体 I/O 中断原因未证。两个问题先核账/安全，再以新版本重开，不删除或重复预约。

### 5.2 现行代码栅栏：为什么存在、哪些应拆

| 现状与真实调用链 | 必须保留的防护与本轮去掉的复杂度 |
|---|---|
| [access:38](../runtime-v3/domain/access.mjs#L35-L38) 18 个公开动词；[keyseal:129–135、209–225](../runtime-v3/domain/keyseal.mjs#L129-L135) 还含 addRounds、disposeSession、rework、stopTask、revokeWriterRelease、retake 等内部动词。默认 stage-work/progress 展开包/角色/材料/后继边；[authorizeDispatch](../runtime-v3/domain/access.mjs#L374-L423) 推父项、子项，核 scope、invalidIf、uses；[authorize](../runtime-v3/domain/keyseal.mjs#L227-L265) 遍历父链、选钥匙/预算。| 这些条件中实际有价值的是「只有该包这次能交」「有效版本」「实际人授」「原材料安全」而不是每种机械动作可单独配置。保留相应单一谓词，删除要求对正常管线另补权的泛化能力层。|
| [derive:207–222](../runtime-v3/derive.mjs#L207-L222) 已确认合同与准备分离；[CLI:778–791、942–1085](../runtime-v3/cli.mjs#L778-L791) fields 规范化与逐项认领，[CLI:171–211](../runtime-v3/cli.mjs#L171-L211) 在 intent-authorized/decided 之后又展开 grant、记 authorizedEffects。 [access:283–308](../runtime-v3/domain/access.mjs#L283-L308) 冷读按前缀重验后继权源。| 候选不是授权、真变更使相关旧结论失效、原边与后继首次激活精确，是栅栏；无需同时持合同批准和展开钥匙两套真相。删除权项字段、确认卡权项展开及重放的通用 grant 计算。|
| [owner-scope:66–124](../runtime-v3/domain/owner-scope.mjs#L66-L124) 将 E 合同上界、本轮 W 和 B 冻结清单分开，旧选择/改回值不能复活；[access:397–413](../runtime-v3/domain/access.mjs#L397-L413) W 外 keep 必须对准旧摘要与 B，unlist 需独立精确父项。 [intake:218–322](../runtime-v3/intake.mjs#L218-L322) 先做收单聚合、物理地址、实际字节及依赖核验，再问权限；[report-validation](../runtime-v3/report-validation.mjs) 有总检收集器。 | 保留 E/W/B 独立概念、原样保留、移出精确授权、完整清单及稳定字节读取，保留一次拒绝全部已知原因；不把 unlist 泛化成一棵权树。|
| [CLI:404–529](../runtime-v3/cli.mjs#L404-L529) writerSafetyOf 从已作废单、实际映射、未送达证据与 release 投影；真正路径冲突才要求停写；[waves:205–298](../runtime-v3/waves.mjs#L205-L298) 会话关联及释放投影。 [intake:202–208](../runtime-v3/intake.mjs#L202-L208) 迟到合法原会话活动先登记再拒收。| 退役不等于物理停写、未知映射不等于未发、迟到使释放失效；将规则内聚到 writerLock 投影而非在 release/retire/dispatch 多处拼钥匙。|
| [keyseal:74–110](../runtime-v3/domain/keyseal.mjs#L74-L110) 包 life 与合同 version 分离；[evidence:25–135](../runtime-v3/domain/evidence.mjs#L25-L135) 实际版本与直接依赖，[waves:640–674、695–839](../runtime-v3/waves.mjs#L640-L674) 评审派单必须晚于基线、Expert 晚于独审，DAG 以有效 material 而非 round>0 依赖解锁。| 保留包连续生命期、独立材料依赖、同字节新版本/实质合同也失鲜。去掉仅为通用权限匹配生成 ResourceRef 的复杂地址；仍须检查原身份，不许可历史报告复活。|
| [gate:118–222](../runtime-v3/gate.mjs#L118-L222) 技术门、真实字节、依赖、非作者、Expert 与 route；[CLI:3010–3106](../runtime-v3/cli.mjs#L3010-L3106) 真实 n、前置卡、签发与最新材料；[eligibleSigners](../runtime-v3/cli.mjs#L2234-L2247) 核独立与实际具名绑定，[sealSourceValid](../runtime-v3/domain/evidence.mjs#L92-L101) 冷读选择与同批用权。 | 保留完整门、实际原卡原选择、材料和人授来源；签封委派缩为一次专用记录，不再走普通权项。|
| [CLI:1827–1950](../runtime-v3/cli.mjs#L1827-L1950) 拼当前合同、规则、任务事实、动作示例、用户原话、memberEvidence、增量及全量正文；[CLI:5439–5474](../runtime-v3/cli.mjs#L5439-L5474) 回吐呈现规则；[public-view](../runtime-v3/shell/public-view.mjs#L201-L273) 已有去重投影，但仍暴露 permissionSummary、材料摘要、progress/presentation、复验结构。[tw-dispatch](../dsh/tw-dispatch.js#L231-L256) 私有 CLI 取得冻结单，持单锁、任务锁短持重验再投递。 | 冷恢复只用原冻结文本、宿主必须证明收单、只读查询不得推进。不能删物理证据；删给 Lead 的派单全文和机械说明重复，给成员只保留他的实际边界和 brief/rules。|

## 6. 权限详设：两份权威业务结构，不再是通用授权系统

### 6.1 四条硬边界（约束而非可配权限）

1. **有效合同与真实人授。** 任务的行为必须在当期获准目标、验收、必要条件、豁免、排除项、工作流和实际计划内。Lead 作为合同执行者，不能代表用户自动扩大范围、撤回检查义务、改人工门/裁决要求或增加轮额；需要真实用户方向时先停并登记原选择。不允许通过模型写入的字符串改变已批准事实。
2. **真实角色与本次派单。** 原 Lead 才能组织正式任务；Owner 只在其租约允许的材料范围/报告效果内 deliver；Challenger、Expert 只读、各交对应 review。任务、阶段实例、包实例、key、session 绑定和当前响应资格一致才收新报告；作者不得用独立评审或受托签封绕过独立性。普通助手不获得正式租约。终端报告有明确的低信任等级，不能自称 host-bound。
3. **材料与单写者。** 所有登记路径/产物种类、物理资源归属、完整清单变化、稳定读取字节、冻结基线、实际停写以及任务/单锁一致。本轮不能重叠写；作废旧单只作废报告资格，不能假设停写，撤销释放或发现迟到活动即恢复冲突。active/material 与物理工作树的区别仍存在。
4. **阶段门与因果。** 只有有效材料、当前检查(包括未解决 fail/not-run)、当前组合独审、必要技术裁决、真实 Workflow 边及所需人工门签封齐备可前进；按包轮限及实际依赖也是就绪前置。原卡/原 n 与材料和合同版本、签发者/签署者真实证明绑定，一次确认一次效果。不能用授权、送达或短 ID 代替这些业务证据。

### 6.2 三个小枚举；两个结构（伪代码，非现存接口）

仅在权限模块使用三个闭集，不增「动作枚举」和通用策略语言。现有业务用的阶段、报告状态、检查结果、裁决枚举不属于权限 DSL。

- ActorRole = Human | Lead | Owner | Challenger | Expert。Human 是实际授权证据中的主体，不是可由原生 Agent 自报的角色；角色从宿主 context 和原映射推导，终端显式标 caller-reported。
- LeaseEffect = publishMaterial | recordRecheck | review。Expert 与 Challenger 共用 review 效果但角色不同；blocked 是原报告结果，不是另一种权项，也不等于完成或解锁。
- ApprovalSource = humanChoice | callerReported | delegatedChoice。前两者仅表示真实原选择/Lead 记录的实际原话及信任级别，第三者只表示验收封条的具名签发，不授权合同修改。

~~~ts
// 结构只在内核/私有绑定面使用，字段名为拟定；不要求模型拼 JSON。
EffectiveContract {
  taskInstance, stageEntrySeq, revisionSeq, approvedBy, // journal 事实及原卡/原话
  objective, acceptance, constraints, waivers, exclusions, gaps, scope, rawRequirement,
  roles, expertReview, routeRequests,
  stageWritable, packages: [{id, lifeSeq, definitionSeq, model, writable, done, dependsOn}],
  successors?, checkScopeChanges?
}
DispatchLease {
  key, taskInstance, stageEntrySeq, packageId, packageLife, round, role, effect,
  contractRefs, // 全局/阶段/本包实际合同版本与下层输入；非整个合同都复制
  writeNow, baseVersion, keepRefs, allowedRemoveRefs,
  requires, checkCatalog, failureOptions, checkScopeOptions, reviewBaseline,
  feedbackRefs, // 本单实际用到的报告@版、检查/失败/义务/人答因果；与 readyRef 同源
  repairOrRetakeRef?, causeDecisionId?, modelRef, continuationTarget?, originSurface,
  deliveryRef // 见 §7，绑定一次实际冻结投递和其接收归属
}
~~~

- EffectiveContract 是从真实已批准 journal 事件投影出的单一合同；拟议 plan/intent 可暂存在当前缓存和准备事实，不作为许可。写界仍区分「合同已批准的 E」与「本轮实际 W」：W 可安全缩窄，未完成本轮再扩大须用户明确批准；不得因 W 缩窄丢 B。引用采用任务 UUID + 提交 seq/既有报告 ID@ver + 阶段进入序 + 包实例；保留 O 条款真实来源/序。内部可保留 SHA-256 以校验原件，不以摘要短截互认。
- 包 lifeSeq 在**实际获准激活**时分配，同名连续存续不变；退出后重新加入分配新 lifeSeq；definitionSeq 单独在实际 package 定义实质变动时更新（用于额度/选择新鲜度）。未批准候选、排序或仅映射更新不制造新 life；后继阶段只有真实唯一合法边首次进入时使该阶段已人授的具体计划生效，不预发万能钥匙。现有按包名累加的显示轮/预算历史不因为移出重加重置，旧材料/检查/受托许可不继承。
- Lease 由合法就绪波和已授权合同锁内产生，短 key 是对已持久真实记录的引用，不是签名、证据或永续通行证。原生调用由 exec 中的真实 session/cwd/parentSession 及任务级 mappings 对账，沿原 [caller-context](../runtime-v3/domain/caller-context.mjs#L15-L51)；绑定通过私有映射 CAS 完成，不接受模型填写 actor。终端由同一项目/任务/单据和 caller-reported 的 key 收据证明，不能交受控原生单、不能受托签封。
- 底层仍由 journal 原子批次、快照、锁与文件原语保护；新增格式首记录采用 protocol=lease/1、intakeVersion=4（方案待批），严格识别完整标识。这是新写格式而非在 keyseal/1 里塞不一致字段。继续使用 scope/intent/reports 缓存视图可重建；EffectiveContract 与 DispatchLease 不另建权威 JSON 或独立 ACL 数据库。授权提交（contract-confirmed，或现有实际 decided 与有效合同同批）、dispatch（含 lease 与冻结投递引用）、registry-committed、report-committed、decided、stage-advanced、seal-issued 等业务事实足以重放。移除 grant-issued/derived、key-used/revoked、access-set、permissionCandidates、grantRefs/authorizedEffects 等新写需要；历史格式仍读原事实。

### 6.3 四个确定性校验入口

在现有锁内按业务入口调用，不新增 18 个抽象动作、策略表或「先 authorize 再重复执行相同验证」的薄胶水。具体函数命名可微调，语义和数量不扩张；返回已归一候选、全部实际阻断与恢复条件，成功直接进入同一个 commitRecipe。纯投影与 IO（稳定字节、宿主实际身份观察）分开；仅真实 IO 接缝用 Adapter；拒绝时默认业务零写，原已验证迟到活动记录等现行业务例外明确保留。

| 入口 | 适用动作及最少输入 | 内部做什么，拒绝保留什么 |
|---|---|---|
| checkContractChange(view, candidate, approval) | open/intent/plan/roles 准备或变更；package-recovery/edit；route、精确 check-scope 变更；有用户授权的特殊操作（refresh、retire、release、restore、archive、模型换会话、取证、加轮等）的具体领域候选 | 从当前有效合同计算真实完整差额与受影响资源，核授权来源、原候选/卡/当前依赖、待答、身份与停写。尚未确认只准备或出一个具体确认；无有效写许可保留原合同/材料。不会给 Lead 发通用钥匙。具体动作的数据/前置由原领域方法核定，不接受任意 operation+resource+scope。|
| checkDispatchLease(view, readyWave, delivery) | dispatch-plan/TWR 私有推进开单；实际 agent-map/dispatch-abort/retire/原单重投或恢复时按同一租约身份验证 | 核就绪、有效合同/角色模型、DAG、轮限、实际 W 属 E、物理互斥、writerLock 及原会话/映射；在同一锁内为本波具体目标冻结租约/投递。映射/确认收单不是新权项。自动 abort 只允许受控预检白名单无创建副作用且没有映射/活动的真实原单；未证送达留原身份。|
| checkReport(view, lease, submitted) | deliver/review 一次同步总检，输入仍为模型才知道的结论、检查、完整材料路径等 | 先核角色、key、stage/life、当前回应锚、物理路径、W/B、实际基线、原冻结材料与 C/F/O、独立性、评审 scope。相同合法请求和字节的精确重放返回原版；同 key 合法更正新 ver；仅有作废旧作者的活动记录不接受报告；未拥有的路径/材料/检查不默认为通过。仅总检拒绝、实际 blocked 或 recordRecheck 不替换材料 B；合法完整 publishMaterial+delivered 即使检查为 fail/not-run 也登记真实新版 B，检查账与门禁独立、未闭合失败/未运行仍欠账（细则见 §6.7）。|
| checkGateTransition(view, transitionOrDecision) | 人工门原卡、技术待决、实际走边/完成、委派签封；status/gate 复用只读验证投影 | 核实际前置顺序、全部有效证据及最新字节、原 n/grant、人授、独立签发、实际边与额度；未通过返回本门真实阻碍；不得先签门再等技术条件。推进仅 dispatch 通道；读接口不写入。已批准, 门通过的前向边不需要另外请求 advance 钥匙。|

文中的「特殊操作」是具体命令的业务前置检查，不是另一套权限语言。例如 refresh 先按包、实际文件/版本计算候选差额，checkContractChange 绑定此候选的用户授权，checkGateTransition 不把 refresh 当验收；不能用泛型 authorize(kind, scopes...) 重新隐藏相同膨胀。在新格式域内删旧 access/authorize 树及其导入；旧读者独立隔离，不让新 validators 解释旧钥匙。

### 6.4 人授/确认变更：不用字段认领 DSL，仍精确

保留原 open/plan/intent 的业务语义（整槽 replace、gap/answer、包 id/writable/done/dependsOn/model、裁决开关及明确 route），移除 --access、--user-direction 及内部 fields、permissionClaims、通用授撤权和确认效果的第二重钥匙审批。新参数 **--user-quote <真实原话>**（拟）仅供 Lead 对本次规范化候选的完整明确用户方向作诚实登记。机器从实际正常命令计算 before/after、受影响版本、差额及所需原事实，存 quote + 候选快照/ref + 提交来源，不要求模型写字段路径或复制变更值；quote 不作为第二套可执行指令。

- 例如用户完整给出单任务目标、唯一写界及明确允许开始，Lead open（原始需求保留）、plan（路径），最后准备完整候选时可用本次原话登记。机械缺件、未解析的必要角色、未答 gap、存在待决冲突或用户说「先看计划再确认」均不能直接登记；后续候选改变不能复用原 quote 授权。仅部分值获明确方向但剩余仍需核对时，**默认呈一张完整候选卡**（已获指示与待核清楚区分，不积攒字段认领或自动推断）。原始需求逐字保留；后续补充及答复是历史核对资料，相关事实版本变化不复活撤回语义。去 DSL 带来的代价是零散明确方向可能需要一次整体核对，不让模型编一张复杂授权表；也不把裸 quote 当机器已证明用户涵义。
- 一次授权事件与实际提交同批、只对该具体候选/变更对象；用户答卡用真实 decision-id + 原 n；从冻结 choices 取实际效果，重放同一选择不重复提交。失鲜、同 ID 冲突、多卡不明确、待答或前置未满足拒绝重用；必要时仅重新呈已变化的卡。准备包恢复、缩写界及其候选计划合成**一张**明确效果卡（目标 blocked 的实际报告身份、甲包计划差额、所有受影响包/材料、保留/移出区别、待决乙卡不消费）；实际 replan 与 blocked-resolved 同批。不是先批候选、再批完全相同的恢复权项。
- 人工门流程不变；人为批准材料不等于增加额度/改合同/归档。实际人门返工若附明确合同改动，拟保留语义参数 --amend <JSON>（只接受既有业务修订形状，如 replace、expertReview、expertStages），只在原 rework-stage + 原 ID + 实际原话中处理；未经确认的新增修改仍须单独确认其合同差额（不同业务效果，不是重复授权）。其他选择或普通 note 不能改合同；没有新增变更不弹第二卡。
- 精确撤回/豁免仍使用 O 条款 ID 与实际 F 失败版，--check-scope-changes 表示真实义务修订，--check-scope-evidence 表示 Owner/非作者对不适用的独立核验。无此语义则普通整槽替换；不删 C/F/O 的事实源、保留同文不同项和已撤回后继激活身份。模型只从实际卡/派单取短编号。对比方案：全自动凭 quote 授予任意新动作会破坏授权边界；全部明确方向也必须重新出卡又重现重复确认；保留结构化 fields 能机械对账自报值但不能验证自然语言本身，实测和现有调用链证明维护/认知成本高，故选全候选绑定 + 有歧义才一张卡。

### 6.5 原 18 动词及尾部内部动作逐组归位

| 原公开动词或内部用途 | 去向 |
|---|---|
| dispatch / arrangeReview | 合同已准、波就绪、角色/模型/写者安全 → checkDispatchLease；不写独立授予事件。|
| submit / publishVersion / register / unlist | checkReport 使用本次 lease 的 role、effect、W 与 B；完整材料提交本身自动有同 W 内合法增换和移出能力，不授 W 外广泛 unlist；只读保留/精确移出见 §6.7。|
| mapAgent / abort / retire / releaseWriter | 保持原映射 CAS、受控创建前结清，作废整波及停写/撤回规则；前两者完全由实际 lease/宿主事实限权，retire/releaseWriter 是具名、具体效果的人授/核实 + writerLock。|
| recordRoute / advance | 显式 route run/skip（skip 有依据）绑定实际分叉；未经明确指定照 Workflow 默认边，不取 edges[0] 兜底；通过门后 advance/complete 自动执行确定边，无额外钥匙。|
| refresh / restore / recover / changeContract / archive | 仍以具体业务候选、原卡/预览 token、实际选择、材料/停写前置及同批事实确认；在 checkContractChange + 原具体业务模块收口。恢复不是授权刷新，归档不冒充通过，不新增通用权限操作。|
| signSeal | 只保留 Human 本人按实际验收卡签，或以下一次具名 delegatedSeal。|
| addRounds / disposeSession / rework / stopTask / revokeWriterRelease / retake | 直接走原时间点的精确决定、轮额/原会话/原报告或取证请求；不在引擎中加同名动词。额外轮不能替代 Expert 缺证；退役、写者撤销不恢复历史批准。|

### 6.6 轻量 delegatedSeal（与工作权分开）

默认 Human 确认验收，只有用户明确要求并点名当前真实独立会话才委派。不是新的通用权限结构：在当前 human-gate 实际卡、材料/合同/评审快照与唯一 accept-stage 选项已经签发后，记录一次具体委派事实（拟用 tw decide --task T --decision-id D --delegate-seal <实际会话> --user-quote <原话>，与 --choice 互斥）。只准已核实的非材料作者，沿现有 Lead/Challenger/Expert 的真实原绑定资格；若无具名可核绑定或全部材料作者身份未知，只能 Human 自签。取消未用委派用同原卡的 --revoke-delegation + 原话，不生成全局撤权表。

记录所在任务、阶段实例、原 decisionId、原 n/grant、实际受托者和全部作者身份、冻结验收依据/材料指纹及人授来源；仅一次、无父子派生、无可扩期限，直到该卡/材料/独立性失效或明确撤回。原 gate 卡仍待决。插件使用现有受托投递接缝，只向实际会话输送原卡与唯一选择（不派新的评审波）；本人确认使用 --delegated --decision-id D --choice n。checkGateTransition 在锁内重新核验同一卡、真实选择、当前先决技术门、材料字节、原映射、受托身份与未消费且未撤；决定 + seal-issued + delegation-consumed 同批；重放同选择返回原回执不重签。委派、收单、专家 accept 均不是签封；撤委派只影响未签，已有效签封不因之后撤委派自动废止。Human 若明确撤回一份已签封条，仍经该原门的专用实际封条撤回（拟同 decide 原 decision-id + --revoke-seal + --user-quote，当前实际封条唯一匹配），记 seal-revoked 原事实；其依赖阶段结论按原因果失效，不自动走回边或复活旧卡。无通用 revokeSeals 列表。保留当前原卡、真实 human/delegatedChoice 来源与 seal 指纹冷读核验；不把新短号当授权。对比全部禁用委派会丢 V06 已有真实业务，保留通用 signSeal 权树成本高，专用记录足够。

### 6.7 writerLock 与六类实战推演

writerLock 是同一 journal 与映射的**投影/互斥谓词**，不是第三套权威数据，也不是虚构的 OS 写入租约。它用已持久租约的实际 W、派单生命周期、原投递与映射证据、原写者 release/撤销/迟报活动、当前材料归属推导：在途写者（含未知收单）、作废但仍须停写的写者、已证实可释放者。继续使用任务锁保护事实和短持路径核验，持久化派单 key 锁协调实际投递/作废；不持任务锁等待宿主。物理资源判定复用现有路径规范化/实际资源去重（含目录尾斜杠、硬链接、符号链接/非正常文件拒绝等原语）；不引入文件系统监控。正常已收单有效报告及同包有后继的资格判定遵从现有回应完成投影，不把「没有回执」当停写，更不让旧会话用过期 lease 发布材料。

| 场景 | 初始状态 → 操作 → 结果（均为拟实现的锁内推演） |
|---|---|
| 1. 多包并发与依赖解锁 | 人确认甲 a.md、乙 b.md、丙 c.md 依赖甲；前两包无冲突并行产生二个不同 lease，同一 waveId，丙无 lease。甲乙同时 deliver 时任务锁各取本包当前 B + 旁包有效材料/占用，独立提交，文件索引可重算；一份完成不重复补派、不在整波仍在途时提前评审。原波安全结清、甲有效材料依业务波次策略可作为丙的真实依赖，丙只在 current valid material（不是轮数/口头完成）齐备时派发。甲同字节重登/真实刷新构成新报告身份，若丙依赖旧版须重取证/复审，乙未改变的材料版保留；Challenger 的 must-fix 只点甲不会令乙无故重写，组合审查/必要 Expert 必须覆盖真正的新组合。|
| 2. 在途作废防双写 | 甲 lease L1 已发但未结束，用户明确要求退役本波。按原任务与所有受影响 key 锁在同一批记作废，已交本波且被作废的材料回到上一个未作废完整 B；保留乙等前版和报告审计。L1 不能 deliver 新版；物理旧会话未知时 writerLock 仍占 a.md，新重叠 lease 禁止，只有不同物理资源才在其他流程前置齐备后可推进。仅确凿逐单未送/无映射无活动且受控创建前预检结清者不保留假写锁；已送必须核对真实原会话。Lead 核实停写/撤权后提交具体 release-writer 原话、方式/理由，锁内精确对准原 key 和会话；后续迟到报告或撤销产生 writer-activity/恢复冲突，停止新动作，核盘与原有效 B 后恢复。不存在强制宿主停写证明的虚构 API；不能只因 lease retired、stat miss 或目标消失而另投。|
| 3. 部分写界收窄、保留/移出 | E={a:design,b:design}，有效 B=v1(a,b)。用户确认返工 W={b}；lease 冻结 a 的原 B 身份/路径/kind/digest 为 keepRefs。Owner 可改 b，交完整 a,b 时验证 a 原字节和快照；删 a 或漏列 a 拒绝，B 不换；合法同 W 的移出由实际合同允许的完整清单变化承担，不可损坏他包或最低阶段产物。W 外确需移出 a 时必须 Human 对 a 的实际 B@v1/摘要与移出效果明确确认，冻结 allowedRemoveRefs（或由专门 refresh/包退出确认统一处理），保持磁盘原件、仅新有效清单移出；B 变则许可失鲜。无旧泛化目录 unlist、无另造钥匙；不把只读保留当写界。多包缩权保留已有材料：有效合同可保留原材料归属而本轮 W 缩小，禁止未经人授把文件/kind 转给别包。|
| 4. 同名包生命期隔离 | 已批准甲 life=10 定义版 12；真实获准移出 → 原甲 lease、包相关材料/检查作为历史（移出有效制品需先明确处理，不能孤儿化或自动迁移）；后来重新加入甲 life=31，新 W/检查 catalog/映射从该实例取，旧 key/C/F/O 的实际引用不能指向新包，也不复活撤回原话。连续存在而只调整 done/依赖不抹旧失败；实质合同需复评，实际新增依赖未齐先解锁，不反复评审缺件。按现行语义同名显示轮/已用历史不因改名再入免费重置。|
| 5. 精准加轮 | 甲自主轮 3/3、乙 1/3，只有甲耗尽且具备返工依据，签一个轮限卡含甲 life+definition、已用/上限、被审实际报告/基线、新追加一轮原选项。用户选原 n；锁内重验当前返工范围、卡前置且原实例未改，追加甲下一轮的单次有效下界 max(used,limit)+1，乙额度不变。重放不再加；若甲定义/材料/意见变化使旧绑定失鲜，不能消费旧轮卡。现有人工返工因果抵扣与自主预算分开（[waves:551–635](../runtime-v3/waves.mjs#L551-L635)），blocked 不计成功轮、不无限重派；本案不加自定义额度玩法。|
| 6. 纯复验（recheck-only） | 甲首次合法 publishMaterial 交 a.md+真实 fail，材料 B=v1 已成立、F1/F2 未闭合；Challenger 依据实际报告指明须乙修证据，乙实际重交 b 的新字节并通过直接依赖核验后，甲获派 effect=recordRecheck、writeNow=[]、冻结 C/F 及本次实际乙材料版本；只回两项真实检查，第一 pass 闭合冻结原 F、第二 fail（普通复验未能运行则如实 not-run 保留欠账；定向补证例外见下），非空 paths、漏/换 C 或过期 F 拒绝。不复制/发布 B，不得将检查报告当材料；相关依赖改版须重派复验，当前非作者复核及 Expert 新鲜度再过门。被用户精确撤回的不适用项只以 not-run + 调整证据结清，须独立确认，不报 pass；同单 blocked→交付更正当前 F、跨轮复验冻结 C、new:说明另建检查语义保持。|

**材料报告与检查真实结果分开。** 实读 [intake:241–243、293–322、334–367](../runtime-v3/intake.mjs#L241-L243)、[evidence:78–85](../runtime-v3/domain/evidence.mjs#L78-L85)：总检非法候选（路径、身份、版本、冻结依据、观察锚等）拒收不换 B；合法 delivered + publishMaterial 提交完整材料，即使检查有真实 fail/not-run，亦产生实际 B 和观察版本，未闭合失败独立阻门；同 key 更正 fail→pass→not-run→pass 按各真实提交版本投影，后续 not-run 可使原 F 重现，只有实际精确合法结清才通过，不能以同字节为由当作幂等或借旧 C 通过。blocked 和 recordRecheck 本身可有报告/检查事实，但不替换 B；终止不等于材料通过。若连安全的完整材料都无法交或授权有争议，如实 blocked 保留原 B。保留 [双向纯复验](../tests/runtime-v3-keyseal.test.mjs#L119-L132) 的先登记两包 v1+fail、修复/复验不换版，及 [同单检查更正](../tests/runtime-v3-waves-regression.test.mjs#L991-L1057) 的四版历史、卡失鲜等义行为。

**普通复验 vs 定向补证。** 普通 recordRecheck 对冻结 C/F 逐项给 pass/fail/not-run，后两者不假结账；Expert 技术待决后真实用户指定的定向补证仍核原请求 ID、被要求包及本次 effect、冻结证据选项、重新派发锚点（[intake:284–292](../runtime-v3/intake.mjs#L284-L292)）。其 delivered 必须满足点名检查的真实 pass 或 fail（缺项/not-run 不能兑现，请 blocked），以及点名文件的真实新增或字节更新、完整材料清单；只需检查时仍 recordRecheck、不可带非空 paths 或换 B。pass/fail 表示实际完成本次证据观察而非自动过门；真实 fail 仍欠账，补证后须当前组合非作者复评、必要独立裁决。保留 [原 U8 复验补证正反](../tests/runtime-v3-keyseal.test.mjs#L782-L805)。

准入顺序：先核格式、原身份和实际候选；同一可审版本的幂等重放在当前回应资格检查前识别但不改变基线，已 retired/aborted 的真实迟报活动只记活动再拒（不还原权利）；随后材料、作用范围、依赖 total check；提交快照 → journal 单原子批次 → 可重建视图。部分写入/IO 超时沿原回执的 observed/not-applied/committed/replayed/partial/unknown 真实区分，不把「无返回」判未写。原 [intake:263–367](../runtime-v3/intake.mjs#L263-L367) 的幂等、保留件验证和原子顺序有明确防过写目的。

### 6.8 旧任务只读、恢复/归档及格式取舍

当前 [task-format](../runtime-v3/domain/task-format.mjs) 新写版本 3，[store:191–227、385–391](../runtime-v3/store.mjs#L191-L227) 已将无协议及格式 2 只读分流；格式 2 按权威原批次读，早期按原历史基本事实，不生成伪格式 3 号。拟新格式 lease/1+4 只接受新写，keyseal/1 的完整 3 及更早格式进入**只读历史适配器**（保留现有格式 3 原日志批次/摘要、原卡原 n/选择记录、C/F/O、原报告版本和 base64 快照核验能力；历史 reader 不运行新波次推导或分配新权利）。历史显示不把原待答卡当可答；损坏/未知头与旧档图区分明确，未知版本失败不降级，任何旧写命令拒绝（包括 deliver/review/decide/plan/refresh/restore 原地写），只读取资料。

用户恢复旧任务：status/gate 历史视图列原实际目标、范围、报告、材料/状态和审计；restore 的历史 list/preview 可读取可信原快照与路径、size/digest/权限差异，**旧任务不修改任务事实/项目材料**。经确认旧写者实际停写，另名 open 新 lease/1 任务重新登记合同与工作范围；若需取历史字节，拟由新任务的 restore 增加仅历史来源选项（例如 tw restore --task new-task --from-history old-task --path a.md --source <原报告@版>，随后本次预览 token + --confirm），核旧原快照的实际格式/字节与目标位于新合同允许范围及停写，作为新任务输入恢复；原档不写、不转移旧批准、身份、失败关闭或审查结论，新 Owner 按实际材料重新交付和验证。若历史文件坏或不全，提示恢复可信备份或保留档案，禁止伪造。归档旧任务为原目录原字节的只读历史封存，不续跑/不补写旧事件：采用既有归档预览及明确确认，在所有潜在写者已停后将原件和原快照封存（移动/复制到归档位置的清单与校验在历史读/封存 Adapter 中，目标冲突拒绝，不把 partial 当 completed；不在旧 journal 追加新事实）。实际执行前若需原版本读取或用户自行归档，以隔离原发行只读查阅；本任务及本案实施不对两个挂起真实评测任务自动操作。

竞争方案 A：以 keyseal/1 继续增加 preset、保留父子边与双格式读写，能较平滑迁移但调用者仍理解 scope/verb/uses/父链，字段认领、权限说明、并发消费与两套回退长期存在。方案 B（推荐）：新格式只留合同和租约，在旧历史只读入口保留必要原解析，不维护双向兼容，降低后续每条改动回归面，代价是旧任务必须另名恢复并重新验收，不能跨版本继续同一 key。新格式是本案真正高撤回成本选择，必须以正反冷读和旧写零字节增量过门后才发布。

## 7. 提示分层、Lead 单次 brief 与插件投递 Interface

### 7.1 高频工具层 / 帮助层 / 流程层（含低频参考）

现行 [help:21–40](../runtime-v3/help/index.mjs#L21-L40) 组合参数规格、共享说明、分支例库和 ACCESS_SPEC/EXPERT_FORMS；[help:61–148](../runtime-v3/help/index.mjs#L61-L148) 还提供 Lead 规则散文（当前 rootHelp 本身主要是导航，不是总览每次加载 Lead 全文）；[nativeDescription](../runtime-v3/help/content.mjs#L74-L85) 及 [settings.systemPromptSection](../dsh/settings.js#L54-L61) 在模型工具和固定系统段另放正文。主 Skill 实读 8,178 B，已下沉一部分但仍需理解复杂卡字段与规则。按以下职责裁切，不在四处重写一遍规定。

| 层 | 拟保留/新增 | 弃用或下沉 |
|---|---|---|
| 1. tool_schema（99% 高频导航，不是全手册） | tw 仍只收 argv 字符串数组，一项 flag 一项值，不另设产品参数 schema；至少告诉模型 status <task> / gate <task> 都只读、open/plan/decide 是 Lead、deliver/review 正式成员、tw help <cmd> 查参数，给一个可执行最短例。tw-dispatch 只收任务、当步目标和 brief、可选标签 note；等待、用户缺答、失败的简义。系统段只留角色隔离、授权、静止、普通助手和报告纪律最关键约束。 | 删除内部状态机、权限预设/词法、参数字段字典、15 格、用户卡排版讲义、反复团队分工；description 与真正入返参始终一致，不在 JSON schema 平行再写 CLI 语法。|
| 2. tw help | 总览仅子命令列表+一句简介（高频在前，低频恢复类在后；不列内部 dispatch-abort）；单命令用法、必填/常用、必要互斥条件、1–2 个短可执行范例和实际失败恢复入口。低频功能也从实际 parser 规格生成。原生 tw help tw-dispatch 仅真实入参、出口和语义例。 | 删除 Lead 通用/时点散文、clarity 全文、展开 accessSpec/permissionClaims、fields DSL、大段 branchNotes 和重复共享说明。若合法标准命令仍需超过预算的大表，先收窄命令数据与职责，不把必要说明硬藏起来。|
| 3. 主 SKILL.md + references | 从入口「需求/设计/实施/测试/审查」选择，Lead 先判断授权和是否需分包且成本合理、不强拆；按实际波，写一次业务 brief、用户待答卡完整呈现后停止、等待成员正式回执；Owner/Challenger/Expert 短分流（交付完整清单、只读复验、独审 findings、技术 verdict）、争议先停、只读助手；最多一个简单闭环例和帮助入口。主体目标 4,500 B。 | 冷恢复、跨端、换模型、作废停写、预览令牌、精确 C/F/O 与定向取证、异常证据/多卡及规则选源的详细操作统一到 references，不平时必读，不重复进 schema。|

文件安排：[scenarios](../skills/team-work-v3/references/scenarios.md) 留异常语义（范围争议、义务调整/复验、卡片变化和包恢复）；[dsh-orchestration](../skills/team-work-v3/references/dsh-orchestration.md) 留冷恢复/宿主异常/终端适配；[topology-and-cost](../skills/team-work-v3/references/topology-and-cost.md) 常规分包/裁决主路归主 Skill，少用拓扑/模型异常查此篇；[rules](../skills/team-work-v3/references/rules.md) 保留规则选源、标题、覆盖及缺失处置。按需指确切小节而非「先读全部 references」。旧参考保持非注入，不改 clarity 独立技能本身。help/contract 与简化静态 JSON 仍是命令语法与文案单源，维持打包与缺失资源诊断，帮助文件损坏不阻塞合法业务。

**Lead 规则不丢：** [resolveLeadGeneralRules/resolveLeadRules](../runtime-v3/rules.mjs#L351-L409) 的三层选源、时点去重、固定呈卡底线及 clarity 审阅短段分流语义不改；以后不在业务结果重复 presentation，也不在 tw help 展开散文。DSH 首次 Lead 开工及实际 dispatch/decision/progress 时点优先由绑定层上下文注入（仅在现有 Hook 可可靠按会话/阶段定位时，不全局每请求积攒文本）；若真实宿主探针不能证明此能力，不把必要的自动时点规则降成仅靠模型自己想起：新签/新派/新推进的实际提交回执仍可各带一次该时点的 Lead 自身合并规则，不在 observed/replayed/status 重吐；这只保留不可缺的当次指导，不拼接 progress、不返回子代理的 rules/brief。复用原合并器的显式只读入口（拟 tw rules lead [decision|dispatch|progress]，替换旧 lead help 专题，不造新系统；终端同入口）供 Lead 初次读取通用规则或异常补查。按实际首次提交判断，无另建已注入状态机。可靠宿主注入和当次短回执两条途径二择一，不双注入、不关闭规则；固定完整呈卡、静止、成员边界不依赖可定制文件读取成功。成员三层规则始终在正式发单 Hook 逐次合并，不采用此降级开关。

**旧规则词与新版 Interface 的冲突必须显式消解，而不能改规则原件。** 实读 [challenger/README:11](../team-work/rules/challenger/README.md#L11) 仍有 technical/form/because/confidence/next 与 12/3 组合，[lead/README:23](../team-work/rules/lead/README.md#L23) 仍要求区分走边钥匙，[lead/decision:3、6–8](../team-work/rules/lead/decision/index.md#L3-L8) 仍写点名动作、旧权限及原新摘要。它们经原 resolver 注入；不能寄望旧词自行消失。新格式唯一固定接口指路（内核私有派单的锁定段和 Lead 的固定入口提示各用同一短说明，不每次业务结果复述）：「当前为 lease/1：业务执行与自定义规范照用，任何规则中的旧工具参数、授权/卡模型或表格仅按当期实际工具 Interface 解释；以固定职责、已授权合同、真实派单及当前 help/parser 为准，不执行已退役字段，不据规则增加授权；拿不准先查对应 help，有实质冲突则停。」优先关系仅针对工作流硬契约和接口，不削弱三层规则的业务质量、范围和写作要求。成员规则合并原文保持完整，固定短段置于 DIY 正文之前显式标明优先，并在唯一交付提示给实际角色新用法；Lead 无论宿主上下文注入、首次读取通用规则（tw rules lead）或当次时点 fallback 返回，都带同一当期固定接口指路（已有同源提示不再复制），不能只对成员解释。接口拒绝 old selector 时只回一个真实新例，不伪装兼容或反复提示旧 15 格。

| 旧规则表达（保持原字节） | lease/1 中实际含义 |
|---|---|
| Expert technical/form/because/confidence/next、12/3 | 技术结论由唯一 --verdict 给出，依据/实际形态、风险与下一步用 --summary，自查是否有真正 must-fix；待决不是通过或自动返工。Challenger 仍只给 recommendation。|
| 点名动作、走边钥匙、权限呈示/期限 | 完整呈示实际已授权合同、写界/本轮租约和特定人授效果/终止条件；不寻找或申请旧权树。通过验收≠扩大范围；合法走边还要真实门与 Workflow，条件齐备不再另领钥匙。|
| 原新摘要、权限差异 | 实际旧/新版定位（report@ver、路径/kind、大小/内容一致与否、权限位/写界影响）、必要原选择及完整差额；内部校验仍用真实摘要，用户明确需审计 SHA 或区分同字节/同大小变更时走受控详情，不以短 ID 声称完成哈希核验；常见确认不要求复述 64 字符值。|
| 用户自定义 rules 内任意退役接口拼法（含 fields） | 仅使用当前 help 提供的真实候选/原话/原卡，不推定旧称谓赋予权限；不能确定的业务要求按原范围争议流程处理，不过滤、不重写 DIY。|

这些是固定接口契约的版本解释，不增加规则覆盖层、不搜寻并替换规则中的字符串、不登记新的用户规则；以后若真要更新规则文件措辞，另得明确人授，本设计不改规则文件或来源。P3 必须用包内现有冲突文本及合成三层含旧参数的规则验证完整合并字节和实际模型可见固定指路（含 native/终端 Lead），§8 的预算额外计这段必要说明，不从 rules 字节扣掉。

### 7.2 Expert 单项裁决（实际替换 15 格）

[memberSubmission](../runtime-v3/cli.mjs#L85-L94) 当前以 technical/form 映射 recommendation、组 verdict JSON 和 summary；[validateReviewPayload](../runtime-v3/report-validation.mjs#L160-L198) 核五种结论、形态、rationale/confidence/recommendedAction；[waves](../runtime-v3/waves.mjs#L766-L826) 与 [gate](../runtime-v3/gate.mjs#L182-L206) 的实际技术流转关键看 verdict.outcome。用户要的是技术裁决，不必再让模型选择可由技术判断确定的「本版形态」。

拟命令（一个技术枚举，不需要 recommendation/form）：

~~~text
tw review --task sample-task --key <本单> --verdict need-more-evidence --summary "交付形态可审，但缺第二项原始测量；请补齐原始记录后重核，不能通过或直接要求重写。"
tw review --task sample-task --key <本单> --verdict rework --summary "甲包实际缺项" --findings '[{"severity":"blocker","statement":"甲包缺第二项样本","disposition":"must-fix","scope":{"kind":"packages","ids":["a"]}}]'
~~~

只让 Expert 填一个 verdict 值：accept（技术通过）、rework（实际必须返工）、choose-option（用户选方向）、need-more-evidence（补证）、escalate-to-user（用户决定）。共用 --summary 必须给依据与建议下一步（必要时写风险/信心/形态）；--findings 和 --check-scope-evidence 仅真实业务需要，rework 必须有明确 must-fix scope，context 不转派；accept 带 must-fix 继续拒绝，不得把矛盾意见静默降级；三种待决的顾虑写 context 或 summary，不宣作已授权返工。只有实际 verdict=rework 的 must-fix 被用于重派。Challenger 仍 --recommendation accept|rework|escalate + summary/findings，不允许 verdict。

新报告只存 verdict 单值、summary、findings/检查证据（拒绝不适用的结论参数，不将摘要语言解释成另一选择），不再让 Expert 产出第二个 recommendation、对象 confidence 等簿记字段；界面标签由 Runtime 派生，不把技术待决默认成 accept。accept 才能作为 Expert 通过；rework 取实际已审材料的必修 scope 并集；其余三种进原技术待决，允许原精确取证/改意图/拍板/安全结束，不拉新评审、不用加轮代替用户方向。Q05-B 判据改为验证真实非作者、有明确缺测依据和实际单 verdict=need-more-evidence、进入 technical-review 且未完成/未无依据返工，不再要求额外形态码；「材料形态可审」保留在 summary（业务事实仍要说明）。格式 3 记录历史原样解释；新格式拒绝 technical/form/多 selector/旧 verdict JSON 并给新例。保留原 accept×rework 的实际技术返工效果，不要求用户再选 accept；原 12 格合法按实际技术结果归并，3 格冲突改成拒旧多选形态。

竞争取舍：只删 form、保留多字段 verdict 对象，仍让模型复述推理、信心、行动；完全自由文本又不能确定性选波。选闭集单值+自然证据，五个实际技术去向不丢。

### 7.3 Lead 只写一次业务 brief，插件一次合成正式发单

**已核实接缝：** [dsh/index:36–57](../dsh/index.js#L36-L57) 注册 tw/tw-dispatch；现有 tools/execute/session/event 是成员消息与 sleep 软提示，不是派单正文注入 Hook。[tw-dispatch:191–219,238–256](../dsh/tw-dispatch.js#L191-L219) 从宿主 caller/cwd 取私有推进事实，[per-key reconcile](../dsh/tw-dispatch.js#L242-L487) 在单锁核对、登记、创建/续投；[subagent-session:121–135,200–227](../dsh/subagent-session.js#L121-L135) 已可交一块 text 给真实 sendMessage/startActivation/startContinuable，精确选模仍走宿主。现在 Native Lead **已经**不直接看正常最终派单全文（私有 CLI→插件消费，public-view 只终端 machineWave 输出 prompt）；不夸大成所有 DSH tool_result 都回了 12 KB 正文。浪费来自成员的多重事实、历史重放、帮助及回执和现行 presentation，私有 Runtime 输出也同时多 prompt/promptFull/dispatchExample。新方案用实际插件正式投递接缝作为 Hook，不重建通用请求注入、任意 subagent 接管。

一次 brief 的具体交互（拟）：

~~~json
{"task":"sample-task","ready":"r-demo","brief":{"owner":"按已确认方案完成图书角纸面借还登记流程。核对现有登记册，写清登记字段、借出归还办理及完成标准；只读其他资料。"}}
~~~

- **优先复用已经发生的准备/决定回执，不固定多一轮。** 沿 [cmdDecide 原提交后回执](../runtime-v3/cli.mjs#L3266-L3273)、[cmdPlan](../runtime-v3/cli.mjs#L4456-L4459) 和 [readStatusFacts](../runtime-v3/cli.mjs#L2064-L2107) 加一个同源就绪事实投影（readyRef+slots+必需业务依据），不建新状态。成功的 plan/decide/明确人授合同/恢复等现有 Lead 操作在提交后若真实当前波已就绪，顺便给一次 ready 数据；刚用 status 看真实现况且已就绪也给它（只读事实，无派发指令/新卡；gate 仍报告真正门阻碍）。Lead 已拿到仍有效的 ready 即一次 tw-dispatch 携 brief；不要求再调空 tw-dispatch 或预读 help。只有冷启动/收到成员完成消息后无新结构化回执、反馈/材料变化、阶段必须先实际推进、当前 ref 已失鲜等**缺少真实当前事实**的情况，才取一次：有合适 status 查看直接复用；否则 tw-dispatch({task}) 沿原单推进通道，在真正就绪处返回 needs-brief，含同一投影（不落账此次派单，不补发或轮询）。若仍待决/有阻碍/完成/在途，保持实际停止语义，不给 ready/索要 brief，不调用推进写卡代替用户。计划/原人答不等于已就绪；不能预签下一阶段或以早期回执猜后继编排。已提交事实成立而不能核出就绪投影时，只保留明确已提交回执和实际阻碍，不能改报未执行；后续只读核。遇失鲜抛弃原 brief，按新的已确认实际事实重新写一次；只收一次最终业务 brief，不用旧文本强行重派。净预算显式计这一回合及随后重放（§8.4）。
- Lead 只为当前实际目标合成业务指令：要交什么、真实问题和完成条件、相关材料及明确用户补充，每 slot 一段 brief（普通每段≤1,200 B 建议）。不在同波另写全文、回吐副本或把无关包任务复制给每位 Owner，不重抄 rules、key、role 等机器事实。下一轮新实际派单才重新写一次，续投同一 key 不用新 brief 改写；复杂真实业务可超过建议，不截必要事实。
- **恰需业务依据同源，实际反馈参与新鲜度。** 现行 [reworkContext](../runtime-v3/cli.mjs#L218-L248) 取当期 Challenger findings（按本次被审范围选择）、Expert 真实裁决及原用户返工决定；[reviewVerdictContext](../runtime-v3/cli.mjs#L286-L329) 给独审/Expert 真实 Owner 交付摘要、实际清单和前序 Challenger 摘要与原意见。普通 [public-view](../runtime-v3/shell/public-view.mjs#L224-L233) 的 reports 版本列表不等于原报告；成员 success 不回放全部意见且宿主结束语不能替代原报告。本案保留上述业务选择而不复制多份 prose：从当前有效 material、check/failure、currentReviewEvidence/retake/原人门事实推导**本次** ready 数据，按 slot 列实际阶段/轮、目的、当前包 W/kind/done 与必要输入路径、report@ver + 原 summary（非运行时或 Lead 杜撰摘要）、本次相关 findings（原 statement、severity、disposition、scope 及实际失败关联）、真实 verdict/补证原因与建议、原人门返工选择/原 note、blocked 原因、C/F/O 真实编号和逐项描述/结果与需要的当前直接因果输入；仅列本波需要的字段，首派无反馈则空。跨包评审/Expert 覆盖的真实组合全部列一次，定点返工只取确实适用本包意见及必要跨包依赖。不再给 memberEvidence 树或 SHA，不抄其他包无关正文；过长实际意见仍按原完整内容给出或无损外置具体可查全文（未实际取得必要依据不写 brief）。
- 冷启动/终端无可靠口头交卷消息时，就绪投影来自权威日志已提交报告；普通 status/gate 仍短版本清单。有确实额外需要核原意见时，沿现有 status 只读命令加一个精确选择（拟 tw status --task T --report <实际 report@ver>，只读该任务当前有权读的原报告字段及材料/检查/评审直接依据；历史报告明确标历史，不触发新工作、不把任意磁盘路径当参数；选择不存在/已不可用须停止取证）。纯复验的短检查/条款引用同理从 ready/冻结派单选择；有失效或资料损坏不靠 Lead 复述补足。在就绪数据已经足够时不强制额外详情查找。复用同一个选择投影，Hook 从锁内**同一批真实引用**直接给对应成员必要原报告内容，Expert 看到完整实际前序独审、Owner 看到按范围裁定的原意见，绝不依赖 Lead 修改/重写；brief 只写业务如何衔接。
- readyRef 是实际 taskInstance、阶段实例、有效合同/包生命期和定义、波目的与 slot、实际 W/模型/必要材料版及已验证直接依赖、**所有用于本单的反馈版本（报告@ver+commitSeq、实际 findings/裁决、C/F/O、retry/retake/恢复、真实人门决定 n 与版本及所依材料/独审）**等同一规范化投递依据的 opaque 指纹（内部保留完整比较，不对外要求拼 digest）。投影按当前实际选择计算，不能用只看材料字节或 slot、全局 journal 水位或历史最新墙钟代替；同字节更正独审意见也使旧 ref 失鲜，不受影响的旁包纯历史变化不误变选择。锁内重新选择全部相关依据、核 actual ready/writerLock、ref/slot 一致且每一 slot 唯一非空 brief；缺/多、同名新实例、反馈更正或用户答复变化即无新派单/摘要冻结；返回实际新就绪/阻碍。新波并发按原锁唯一，原已发 wave 未结只恢复其原单；不新增持久化 ready 状态或重复授权。机器生成 ref 用完整指纹的紧凑 opaque 表示（§8.4 预算 45 ASCII B），只作该波并发版本核对，不是写权或人授。若 P0 证实已有真实父会话正常唤醒输入接缝可以带数据，可将同一个 ready 投影附在这次已发生的 Lead 唤醒输入中，无新增通知或自动推进；未证则不采用，仍按前述一次获取。

**最小内部契约（拟）：** Runtime 用任务锁内事实构造 DispatchLease，现有私有 executeDispatchCommand 与实际投递合成分接口。插件正式投递点把冻结 lease 的机器事实、Lead brief、resolver 输出交给一个合成函数。实施优先进程内 Adapter 回调处理本地规则文件（现行 runTransition 已在任务锁内本地读取规则，不在任务锁内等待宿主）；同一批 dispatched 持久化租约、唯一最终正文及私有摘要。若预取规则，短持任务锁仍须重验实际合同、身份和 readyRef 后一次提交。不上「预留单、下单、补正文」三阶段状态机；不能先签无正文可执行 lease 再让故障 Hook 改写。插件私有 Interface 取唯一真实块只发准确 childId，正常 tw-dispatch/状态不回正文/rules/brief/全 lease；就绪一次的业务依据短投影与主动选读原报告不是私有整派单全文。

实际成员正文（示意，业务/规则文字均非权限）只含一次：

~~~text
# 派单（key: d1-example）
任务 sample-task | design | Owner | r1 / wv1；当前效果：发布材料
机器边界：仅 report.md:design；前版无；完整清单登记；只读输入见实际约定。
本轮已授权义务：<验收/必达、必要条件、豁免、禁止与本包 done 的紧凑原条款；只一次>
实际反馈：<本单选定 report@ver 原摘要、意见/检查/人答及依据，首次无则不列>
工作流固定职责：不自行开团队；争议先停并 blocked；按实际 key 用 deliver 登记；不可越界、只读助手不继续委托、正式消息纪律。
业务 brief：<Lead 唯一一次正文>
## 规范 ...
## 红线 ...
## 建议 ...
交付：tw deliver --task sample-task --key d1-example --outcome delivered --summary <一句话> --path <完整路径，逐项重复>
~~~

Challenger/Expert 只读、实际被审已交付组合（路径+版本+当前 Owner 原摘要一次，Expert 同时收到实际 Challenger 原结论和意见），未交付计划仅必要状态/依赖避免缺包误判；纯复验给 C/F 与逐项实际描述/依据，W/paths 空；返工从同一冻结反馈 refs 投影本轮有关原 findings/裁决、原人答、scope/失败版、B 保留/移出和本包义务，不依赖 brief 重述这些事实。硬限制、必达、真实豁免/禁止、相关包 done 不由 Lead 随意省略，Hook 从有效合同紧凑给出（无法机械判无关的全局条款仍完整给出；无关历史/重复总目标及原话不自动塞，必要时 Lead 引用获准文件、版本或实际补充）。业务为何、如何由 brief 表达，不再内核模板叙事。固定短段替代 [lockedWorkflowContract](../runtime-v3/rules.mjs#L500-L515) 长文本，原约束（合同优先、争议、只读助手、消息纪律）保留。

**三层 rules 原样合并、只注入成员一次。** 当期固定接口优先及旧词业务解释按 §7.1，合并正文不变。 保留 [rules:1–27,284–349](../runtime-v3/rules.mjs#L1-L27) 原解析与文件：同相对路径用户公共 ~/.team-work/rules 优先（空覆盖有效），缺失/不可读回退包内 team-work/rules，项目根 .team-work/rules 同名追加；三层文件名并集、排除 .default/.new；角色→角色×场景→当前 common 场景→common 通用，按完整 Workflow teamScene 集合隔离；只取二级「规范/红线/建议」，标题外不注入。缺目录视为空，读取故障照旧回退/跳过追加及诊断，不成新门禁；同树不自追加（[rules:263–272](../runtime-v3/rules.mjs#L263-L272)）。新派惰性读真实角色/场景，热变只影响后续新 key，**禁止为省 token 过滤、删改、折叠或禁用规则层及规则文件**；同 key 重接收取冻结正文，不重新读规则或改 brief。固定硬段不被规则覆盖，文字中的路径不扩授权。

**失败与冷恢复：** [subagent-session:31–101](../dsh/subagent-session.js#L31-L101) 按原首行 key + inbox 文本块核收单，排除继承历史，flush/open/read/完整性和关闭失败意味未知，区分 inbox/spliced 与实际 user/message 准入。本案新格式只存一份自足正文（首派、续派均含当期必要事实），不再双存 promptFull/prompt 或三遍 B。摘要仅内核/绑定层验证；保留实际 key 首行与持久收单/准入、原会话身份；member-message-guard 内部改匹配单一冻结摘要，不改消息软提示语义。活会话已实证收本单只等待；冷会话已收发短提醒，未收须真实归属、同 ID/CAS、安全停写后以原唯一块按现有恢复，未知回执不能断言未送，不承诺跨崩溃恰好一次。已有模型变化走原换模型卡，受控创建前预检无创建/登记才结清；创建中/错 ID/未知不自动换 ID 或跨入口重试。终端仍用 dispatch-plan 的等价 brief JSON 和同一合成函数，默认回短单据；实际终端投递程序用明确只读原单输出（拟 dispatch-plan --emit-delivery <key>，仅 CLI adapter 模式、直接交接同一块，不在普通 Lead 工具结果回吐），不将终端原单交 DSH 猜创建。不丢独立推进能力、不伪造终端宿主证据；旧格式不投递。

竞争取舍：CLI 继续全文渲染只截回显，代码改动少但业务绑模板与多变体；Lead 自写全量派单、用原生 subagent 代正式派发则丢租约、规则与证据。选 Lead 只供语义、Runtime 供事实、插件唯一点合成；代价是需改就绪交互、冻结格式，恢复使用同一正文。

## 8. 工具回吐与成本预算（实际基线 vs 拟议上限）

### 8.1 公共投影规则

保留单一公开投影 Module，不新增第二套报告 schema/手渲染来源。私有完整事实和用户可见业务数据分离。一般成功只给效果、必要短身份和实际状态；错误给本次全部实际问题与恢复条件，不回通用权限矩阵、重复规则散文，不因预算裁剪安全事实；若 §7.1 的 Lead 上下文 Hook 未核实，允许新提交实际时点的 Lead 自身规则一次作为必要指导（不是子代正文或重复 presentation）。

| 场景 | 公共结果（拟） | 只在内核/指定异常查询保留 |
|---|---|---|
| deliver | accepted + 当前报告版、outcome/effect、完整登记路径一次，非空 removed/added（保留项已列在路径中，不另 keep 数组）；本次 C/F、result、必要欠账；总检拒绝不改 B，合法 publishMaterial 即使含 fail/not-run 也回实际新材料版及未闭合检查；blocked/纯复验明确材料未换版。 | 文件 digest/base64/snapshot、作者 refs、requires；成员刚写的 summary/check note 不无条件复读。|
| review | accepted、报告版、实际 recommendation 或单 verdict 值，必要返工目标/待决。 | 原报告全文、实际独审组合/依赖；不回放 findings/summary，人门需真实依据时列一次。|
| tw-dispatch | 当期阶段、实际短 key/角色/包、已证收单或未送的状态、实际 sessionId（需要定位核对时）、nextAction 和异常具体阻碍；缺当前 ready 仅在真实就绪处回目标与必要原依据一次；待给用户看对应原卡。help 讲 wait-children / wait-prior-turn / recover 的区别，去多句同义 note。 | prompt、promptFull、rules、brief、模型全快照、重复 label/modelSource、映射/投递对账及摘要。不在 Lead 普通结果返回子代正文。|
| status/gate | 阶段/是否通过、待答/在途/有效材料简表、实际 blocker 和失败 C/F/O；待卡原 ID 可查。status 可附实际就绪目标/所需反馈投影（§7.3），可选精确 report@ver 读原报告；不重复附完整派单，只读事实、不诱导写。 | 退役 permissions/authorization/missingKeys/suggestedItems；去 progress 复述、重复材料树。|
| 确认卡/人门 | 唯一按 type/version 列卡，完整实际合同（或具体 before→after 差额及当前必达/豁免/禁项）、影响对象、前置、必要角色模型/包写界、原需求有关资料、原 choices 序号与完整后果（含 partial 停止和归档另按流程），原 decisionId。材料一行：路径/kind、report@ver、状态、大小/一致性；审查/技术真实依据一次。多卡各列全，待用户即静止。 | 原哈希、权树、内部凭据。新公开事实可用 viewVersion:2/factsVersion:3，版本明确，不用缺字段猜旧式；旧历史只读不呈可执行卡。|
| restore/refresh/archive | 实际预览源版、当前/目标、路径、字节数、内容是否不同、权限位差异和覆盖/归档真实影响；保留本次唯一 previewToken 与确认要求，失鲜则需重新核对预览。用户明确需实际 SHA 时允许按需只读详情。 | 全部原 SHA-256、快照、mode 与真实预览绑定；不缩短校验，不去掉原 --confirm + 本次 token。|
| 拒绝、部分效果/未知 | 本次全部实际 issue（哪项、哪个对象、原因）、一次最短合法 fix/原卡引用；保留未知、部分提交、重放与无写差别。 | 详细审计可按原证据定位，不整块基线/权矩阵及 issues/message/receipt.blockers 多处重复。|

原 [memberEvidenceView](../runtime-v3/shell/public-view.mjs#L111-L114) 把材料/失败/义务调整 JSON 塞进 prompt；废除模型面的整块 JSON，换实际 C/F/O 及材料版本+路径的平铺行，完整 causal refs journal 留存。dispatchCard 在 contextParts 加合同，tailParts 加 B 与 keep/摘要/memberEvidence，又在 promptFull 和 dispatch-plan 包例重复；只保留 §7 的唯一实际正文。64 **十六进制字符** SHA-256 不作日常回吐（并非 64 bit 安全摘要），内部原算法、字节验证不变；真正用于确认的唯一 opaque token 即使是 64 字符也不能截成短展示号。业务标识（report@ver、C/F/O、原 n、key）是引用，不是授权自证。必须完整披露的用户长原话/卡和异常清单不设生产字节硬拒门：宿主外置时可访问精确全文，保留真实 native executor 严格无损对照；未呈完整事实不得消费人答。

### 8.2 精确静态基线与拟议目标（单位 B，不是已实现）

本设计只运行本仓库 getHelp/nativeDescription/nativeParameters 及规则合并函数的纯读计算；指定 packageRoot=仓库、projectRoot=null、userRulesRoot=null，不读取真实用户/项目规则或任务目录；取 JSON.stringify 紧凑 UTF-8 字节，无末尾换行、无 pretty-print，Skill 为原文件字节。未运行产品/评测套件。机械预算均以同一标准合成任务/命令、同出口计；超标先删重复语义，不能切掉必要合同/规则。实际盲测包含宿主封装，故与静态值不同。

| 面 | 实测前 B | 拟标准样本上限 B | 减负位置 |
|---|---:|---:|---|
| tw help 总览 | 2,682 | 1,600 | 命令+简介 |
| tw help open / intent / plan | 10,446 / 11,523 / 12,184 | 各 3,000 | 去 accessSpec/fields |
| tw help decide | 8,372 | 2,600 | 原卡/原 n/实际人答 |
| tw help deliver | 7,993 | 2,600 | 完整清单+检查例 |
| tw help review | 10,149 | 2,200 | 单 verdict + scope 例 |
| tw help status / gate | 1,117 / 1,274 | 各 900 | 查询与阻碍 |
| tw help tw-dispatch | 6,073 | 1,800 | task/brief/ready 与真实出口 |
| tw help roles / route | 6,466 / 4,278 | 2,600 / 1,800 | 模型/路线语义 |
| tw help restore / refresh / retire / release-writer / archive / agent-map | 4,376 / 5,687 / 4,313 / 3,787 / 2,632 / 2,492 | 2,200 / 2,600 / 1,800 / 1,800 / 1,800 / 1,500 | 一条合法操作、必要前置 |
| 主 SKILL.md | 8,178 | 4,500 | 流程、角色优先 |
| 固定系统段 description | 1,315 | 600 | 高频硬职责 |
| tw description + native parameters JSON | 205+299=504 | 600 | argv 单源、高频导航可小增 |
| tw-dispatch description + native parameters JSON | 234+272=506 | 1,000 | brief/ready 实际输入 |
| tw / tw-dispatch outputDescriptions JSON | 163 / 2,567 | 200 / 600 | 真实投递/确认结果 |
| Lead 可见 normal-card（Flash Q01-B 实际单次） | 10,480 | 4,096（标准合成首卡） | 去钥匙/permission 表，所有实际选择完整 |

未列命令同样短实际语法、标准样本 ≤1,800 B；说明若确需更长先反查命令是否过度设计。实际冻结 B 的 Flash Q01-B/Q07-B help 块最大 13,177 B（另 11,456），Q04-B review help 11,274，V01-B deliver help 8,798；新冻结候选按实际宿主可见块复测同指标。schema 预算是本产品输入/说明，不是整个宿主所有工具：Flash Q04-B 每请求所有 schema 6,037 B，5 次=30,185 B。brief 新参数可能略增 schema，减少后续结果及复杂入参更重要，不以删除其他工具/规则取低值。

**成员正文账实约束：** 实读包内默认三段 merged rules（未读真实用户/项目层）：

| 场景 | Owner rules B | Challenger rules B | Expert rules B |
|---|---:|---:|---:|
| design | 7,674 | 9,575 | 7,542 |
| implementation | 4,575 | 5,989 | 3,865 |
| code-review | 4,810 | 6,728 | 5,165 |

当前固定职责段 Owner 1,817 B、Challenger 1,989 B、Expert 1,993 B（modern 真）。标准每人 brief ≤1,200 B，固定职责+机器租约≤1,800 B（含必须事实行及交付提示；复杂合同可超过），分隔标题≤100 B；rules 保持实际大小，**预算=实际规则 B+3,100 B**。design 三角色分别 10,774 / 12,675 / 10,642 B，implementation 7,675 / 9,089 / 6,965 B，code-review 7,910 / 9,828 / 8,265 B。Flash Q04-B 14,966 B×5、Q05-B 12,209 B×6，GLM 对应 14,960 与 12,203；V02-B 实际两块 unique 合计 25,042 B、重复入模合计 125,210 B。不承诺所有成员正文固定 2 KB，规则本身就有开销；收益在一份实际正文、无 Lead 复述、短回执，绝不删 DIY 规则。Lead merged general 4,328 B、dispatch 230 B、decision 1,093 B、progress 344 B（仅包内默认）；时点从重复业务结果移出、按需用一次，不能说这些都不入模。

**两个确切短回执例。** 纯内存用现行 project/render 对合成两文件报告/派发回执，非真实任务操作；拟议 JSON（带 viewVersion:2）按同样紧凑 UTF8：

~~~json
{"viewVersion":2,"ok":true,"accepted":true,"report":"deliver-d1-abcdef@2","outcome":"delivered","effect":"publishMaterial","paths":["a.md","b.md"],"checks":[{"checkId":"C10.1","result":"pass"}],"receipt":{"effect":"committed","disposition":"STOP"}}
{"viewVersion":2,"ok":true,"task":"sample-task","stage":"design","nextAction":"wait-children","sent":[{"key":"d1-abcdef","role":"owner","sessionId":"session-example","receiptVerified":true}],"receipt":{"effect":"committed","disposition":"WAIT_MEMBER"}}
~~~

前者现行含 reportId/ver、2 个 digestAlgorithm、128 个 SHA 字符、重复说明/检查描述为 **703 B**，拟 **248 B**（−64.72%）；后者现行含 wave/state、label/model、messageId、accepted/registered、presentation/note/receipt 重述为 **722 B**，拟 **252 B**（−65.10%）。普通成功回执 1–2 文件/一项检查预算≤450 B，三包普通派发/等待≤1,000 B；常见拒绝/只读阻碍≤700 B（复杂错误全量例外）。涉及部分提交或未知应逐单真实区分；必要字段不砍。§7.3 的 brief 示例入参整体 222 B（含 JSON），每 slot 文本建议≤1,200 B。

### 8.3 请求输入与回吐重放预算（同样次数，只替换目标块）

[request-proof](../evals/tool-help-blind/verify/request-proof.mjs) 原 sourceUsage 记 bytes/uniqueBytes/replayedBytes/wireLogicalBytes，provider usage 单独。为避免拿失败低 token 当节省，先按同历史轨迹（**非成功预测、非新实现实测**）替换可控块，其余保持原字节；未来 smoke 逐请求记录重算。

| 实际 Flash B 样本 | 真实请求 / 服务输入 / 输出 token | 真实总逻辑 B（tool-result B） | 同样重复次数的拟预算逻辑 B |
|---|---|---|---|
| Q01-B（未发 Owner，失败） | 9 / 121,601 / 9,923 | 552,496（276,376） | help 167,477→21×3,000=63,000；card 10,480→4,096；Skill 70,736→8×4,500=36,000；business 4,775→5×600=3,000，其余不变；405,124 B（−26.67%），tool-result 129,004 B |
| Q04-B（纠偏成功） | 5 / 49,022 / 4,322 | 226,967（41,922） | help 33,822→3×2,200=6,600；dispatch-prompt 74,830→5×12,675=63,375；其余不变；188,290 B（−17.04%），tool-result 14,700 B |
| Q05-B（未达标） | 6 / 66,227 / 6,762 | 310,411（63,149） | help 56,370→5×2,200=11,000；dispatch-prompt 73,254→6×10,642=63,852；其余不变；255,639 B（−17.65%），tool-result 17,779 B |

此账按预算替换目标数据，不假定其余实际块已瘦身。Q01 八次可见 Skill 每块 8,842 B（源码+包装）；拟 4,500 B 为对相同可见块的目标（如必须保留宿主包装，精确开销另列，不把源文件上限当入模实测）。额外 needs-brief 轮、宿主包装、规则自定义增量、随后历史重放、错误次数独立计；真实成功所需更多请求不混旧失败。仅用各例旧 token/逻辑字节比作**粗估**（非 tokenizer、非成本保证），同 9/5/6 请求 I 分别约 89.2k/40.7k/54.5k tokens。不以估算强制截断；模型 O（含 reasoning 子量）没有可证换算，新 Interface 仅要求普通单成员报告/裁决业务文字建议≤600 B、brief≤1,200 B、参数不含整槽复述，不能宣称服务推理必降。分别记录真实模型 O、工具结果（后续 I）、缓存/推理子量，不重复相加。最终在同题真实业务端点达标前提下评 I/O、工具块次数/字节与每成功成本，不奖励失败少调用。

### 8.4 单次 brief 的净账：不能把新取数轮或私有正文当节省

**先核真实反例，再定接口。** 首轮评审指出的额外轮成立：Flash [Q01-B 原格](../evals/tool-help-blind/results-v2/calib/batch-4/Q01-B-777a0ac7-6169-49bf-81cd-0ef5593464eb.json)（comparison 实际指向该格；下文 ref=e58）；其最后实际已送 e58 的 wireLogicalBytes=104,247 B，含 help 31,804（4块）、Skill 8,842、normal-card 10,480、business-tool 1,798（2块）。按 §8.3 同替换口径：104,247−31,804−8,842−10,480−1,798+12,000+4,500+4,096+1,200=73,119 B；因此在长历史上**强制再问一次**的成本不是返回一个几十字节 ready，而至少还有一次 73,119 B 级已有输入重放，约为该表 147,372 B 节省的一半（未计新 brief、规则、回执和随后重放）。该失败格并无真实 Owner 收单，不能作为成功前后实测，也不能拿原生 Lead 本就不见的 private prompt 当新增收益。

下面增加可复算的**完整同目标交互情景预算**；根据实读 §7.3 的原回执与两档现有证据，不运行新模型或任务。一个情景从完整合同已实际呈示、用户答复进入 Lead 后（仍需 decide 登记）至确切收单并停止；另一个在同一任务里首派甲乙、二者交付后派 Challenger、再只把甲返工派到实际原会话，覆盖每次 Lead 查询/调用/结束语、组员本人请求及整段历史重放。前置 open/plan/卡事实纳入已有背景；不声称合成完整轨迹已经发生，不把子代原有实际工具请求当 Lead 回吐。为明确最小新取数代价，另列短上下文不预支上游减负的敏感性，并对照本来就有 status、真正缺事实和固定多一步三种情况。

**统一口径及已核实的样本输入。** 纯内存 JSON.stringify UTF-8（B），旧决定和派发/状态结果用实际 [attachReceipt](../runtime-v3/help/errors.mjs#L74) 与 [project](../runtime-v3/shell/public-view.mjs#L203-L239) 对合成事实渲染；新结果按 §7/§8.1 拟议 shape 计算，不是新代码产物。工具调用计紧凑 {name,args}，模型终止文字「已确认本轮成员收单，等待正式交付。」51 B。readyRef 预算用完整 256-bit 指纹的 base64url 表示加 r: 共 45 ASCII B（示例 r-demo/r-review 为占位，不用于长度计量）；单用作本波 opaque 版本关联，不是逐文件 SHA 回吐，不截弱匹配，不另存授权状态。

- 长首派共同背景预算：旧 H=104,247（实际 e58）+4,096（**合成预算**，假定双方完整呈卡/实际答复等相同的新增字节）=108,343；拟 H'=73,119+4,096+5,493+350+1,000=84,058。5,493 是实读默认 general/decision 规则 4,328/1,093 B 及同一 JSON 包装/换行转义的合计，保守给新面全量加回（不假设规则消失）；350 是 §7.1 固定版本指路正文的实际 B，1,000 为参数/schema/包装可能增加的**预算**（每请求保留，不预支其下降）。上游 9 请求的失败原账仍单独列 §8.3，不混作新成功。相同背景若多 Δ B，每条实际仍携带的请求成本各加 Δ，固定多一轮再多 Δ。
- 短首派/两包标准背景：旧 H=13,750+4,096+5,493=23,339，新 24,689（再加 350+1,000），**不**抵扣任何上游 help/Skill/card 节省。13,750 来自 Flash Q05-B e20 与 Q04-B e16 的既有局部 scripted-role Lead 请求逻辑 B，仅作为短背景尺度，已知是本地代理夹具观测而非模型成功首派。多包后续唤醒的共同协调历史，按 Q04-B 其他来源账 e44=16,006−e16=13,750 得 2,256，e78=18,922−e44=16,006 得 2,916 B，作为两次共同增量；另保留所有本次先前调用、回执及停轮文字。真实宿主未核实的其余包装/裁剪一律待 P0/P3 实测。

**逐步字节预算（短/长首派共享调用形状，多包按同一合成双包 a/b 真实目的）。** 决定调用 105 B（tw argv 为 decide --task sample-task --decision-id dec-demo --choice 1）；原提交回执 249 B（实际 shell 投影，含 viewVersion:1、choice/choiceN、receipt），拟纯回执 137 B。正常旧 tw-dispatch 调用 52 B（仅 {name:"tw-dispatch",args:{task:"sample-task"}}），现行简报预算见 §8.2。以下派发回执含实际默认 dispatch 时点规则 230 B 及其 JSON 包装转义（旧 presentation、新 leadRule fallback）；规则只注入一次但后续历史仍重放。status 调用 54 B（tw argv 为 ["status","sample-task"]）。样本各 slot 的文本和单个 ready 数据均只含实际选中目标、真正需要的原意见；真实更多意见/义务不得削。

| 波目标 | 实际条件/样例 brief | ready 数据（含45字符ref） B | needs-brief 单独回执 B / 融入既有决定回执 B | 旧→拟正式派发调用 B（brief 原文） | 旧→拟正式派发回执 B | 已有 status 路径旧→拟回执 B |
|---|---|---:|---:|---:|---:|---:|
| 单 Owner 首派 | a.md:design，done=完成合成材料 a；「完成合成材料 a；先核对已有登记信息，再写清办理流程和所需记录。」 | 166 | 299 / 312 | 52→221（92 B） | 909→499 | 不须 |
| 甲乙同波首派 | a/b.md:design 各实际 done；「完成合成材料 a，拟订借还登记流程。」/「完成合成材料 b，拟订分类与上架标识。」 | 244 | 377 / 390 | 52→247（50+53=103 B） | 1,263→616 | 不须 |
| 甲乙组合独审 | 实际 a/b.md、deliver-a@1/b@1 及各原交付摘要「实际合成材料核验」；「独立核对甲乙已交付组合，明确实际缺项和范围，不替 Owner 写材料。」 | 324 | 457 / 不涉及 | 52→225（91 B） | 919→504 | 861→470 |
| 只返甲 | 甲写界、deliver-a@1、a/b.md 输入；review-c@2 原 summary「甲包缺第二项样本；乙包已核对。」、must-fix/risk/实际 scope packages:[a] 及原 statement；「独立核实第二项样本缺口，只修改甲包；按实际证据补齐并重交完整清单。」 | 479 | 612 / 不涉及 | 52→230（99 B） | 910→513 | 938→625 |

复算数据形状与长度（字符串均合成，假定实际角色/回执已核对）：ready={ref,stage:"design",round,slots:[{slot,writable,done? ,base?,inputs?}],feedback?}，ref 的占位用 45 B 构造；首派 slot=owner，双包 owner@a/b，返工 slot=owner@a、done=补齐实际第二项样本、base=deliver-a@1；独审 slot=challenger，writable=[]、inputs=[a.md,b.md]、feedback 两条 {report,summary,paths}；返工 feedback 单条 {report:"review-c@2",recommendation:"rework",summary,findings:[{severity:"risk",disposition:"must-fix",scope:{kind:"packages",ids:["a"]},statement:"甲包缺第二项样本"}]}。首派 ready 无反馈；这些例无额外 C/F/O，故不造假检查；有实际项则必计其真实完整数据。拟决定回执在短回执内附 ready 对象；needs-brief 为 {viewVersion:2,ok:true,task,status:"needs-brief",ready,receipt:{effect:"observed",disposition:"STOP"}}，status 同样字段加 stage、status=working；实际派发回执如 §8.2，双包各列 sessionId/key/role/package/receiptVerified，另含上述 leadRule，单次派发参数 {task,ready:ref,brief:{slot:对应文本}}。旧合成 dispatch 结果取 §8.2 的同类形状并加实际 round、逐包旧 label/model/messageId 等及原规则；选同一个真实任务、角色和效果而不是用偶然失败少调用作对照。上述长度由现行纯投影及拟 JSON 实际序列化测量，非未来生产服务 token。

**成员请求与真正重放。** 采用 Flash 已有原格 [Q05-B](../evals/tool-help-blind/results-v2/full/batch-2/Q05-B-a07db711-3e13-453c-8fcd-084fc1537dbf.json) 和 [Q04-B](../evals/tool-help-blind/results-v2/full/batch-2/Q04-B-12499b58-700d-4b3d-8423-1afc83166fdb.json)。[member-cases:17–21](../evals/tool-help-blind/cases/member-cases.mjs#L17-L21) 及 [fixture:33–41](../evals/tool-help-blind/cases/fixture.mjs#L33-L41) 证明前置脚本也真实走正式派发/核收单，并区分本地 scripted-role 与实际 model drive；以下只用其已核实际入模逻辑块长度参照，不把 local 当收费请求。逐请求取 wireIncluded 非 false 的 sourceLedger/otherSourceLedger，按同样成员/次数，仅替换实际 dispatch-prompt 块为 §8.2 标准 design 10,774 B（Owner）、12,675 B（Challenger），返工另预算 600 B 保证实际反馈与当前依据，故本轮新块=11,374 B。其余所有逻辑块，包括真实帮助/工具结果，暂原样保留（保守；后另列已规划 help 可减字节）。**子代规则与固定版本指路均包含在这些预算里**，不从原规则扣除任何字节；实测过限若是必需反馈/自定义规则则计实际值。

| 成员（既有逐格实际 ref） | 请求数/来源 | 旧派单块出现与重放 → 拟预算（含历史） B | 所有请求输入逻辑 B 旧→拟 | 其中原 tool-result B（暂不减） |
|---|---|---|---:|---:|
| 单设计 Owner Q05-B e17/e22/e26 | 3 本地 | 11,800×3=35,400→10,774×3=32,322 | 78,233→75,155 | 671 |
| 甲 Q04-B e15/e26/e30/e84 | 4 本地 | 首派 11,966×4 + 新返工 13,200=61,064→10,774×4+11,374=54,470；e84 原同会话同时含旧首派和新返工，不漏历史 | 119,283→112,689 | 1,342 |
| 乙 Q04-B e21/e36/e40 | 3 本地 | 11,966×3=35,898→32,322（不重派乙） | 78,731→75,155 | 671 |
| 独审 Q04-B e48/e53/e58/e64/e69/e74 | 1 本地+5 真实外发 | 14,966×6=89,796→12,675×6=76,050 | 255,500→241,754 | 41,922 |
| 双包案合计 | 13（只5为原实际模型） | 186,758→162,842 | 453,514→429,598 | 43,935 |

**请求合计及方案比较。** 每次 Lead 请求保留全部历史（保守，以未验证宿主裁剪不作节省），计算方式为初始 H；对每个工具调用先已有请求，调用 c B + 回执 r B 加入历史，下一请求 I=I_prev+c+r；每波最后一次输出相同 51 B，唤醒加入上述共同增量并继续重放全部已积累历史。总 I 为各请求相加，工具吐出 unique 为实际这串各 r 之和（不是去重内容 hash），重放为后来各请求再次包含的 r；Lead O 为所有工具调用块及相同停轮文字的紧凑可见字节（不假想推理 token）。例如长首派原 I=3×108,343+2×(105+249)+(52+909)=326,698；拟复用 I=3×84,058+2×(105+312)+(221+499)=253,728；拟强制取数 I=4×84,058+3×(105+137)+2×(52+299)+(221+499)=338,380。新增 brief 及 ref 均计入 c 与之后所有重放。

| 完整首派的同目标情景（含成员同3次请求） | Lead 请求数 | Lead I B | Lead 吐出 unique / 历史重放 B | Lead O B | Lead+Owner 总 I B |
|---|---:|---:|---:|---:|---:|
| 长背景，旧 | 3 | 326,698 | 1,158 / 249 | 208 | 404,931 |
| 长背景，拟读已有决定回执的 ready（推荐） | 3 | 253,728 | 811 / 312 | 377 | 328,883（−18.78%） |
| 长背景，拟不分情况固定多查一次 | 4 | 338,380 | 935 / 573 | 429 | 413,535（+2.12%） |
| 短背景，旧 | 3 | 71,686 | 1,158 / 249 | 208 | 149,919 |
| 短背景，拟复用决定回执 | 3 | 75,621 | 811 / 312 | 377 | 150,776（+857 B，尚未计其他实际减负收益） |
| 短背景，拟固定多查 | 4 | 100,904 | 935 / 573 | 429 | 176,059 |

| 完整双包首派→组合独审→定点返工（含13次成员请求） | Lead 请求数 | Lead I B | Lead 吐出 unique / 历史重放 B | Lead O B | 合计请求数 / I B（仅替换提示） | 拟另计实际 review help 3×(11,274−2,200)=27,222 B 减负后 I |
|---|---:|---:|---:|---:|---:|---:|
| 原 Lead 直派，不查 status | 7 | 191,109 | 3,341 / 8,135 | 414 | 20 / 644,623 | — |
| 拟首派复用 decide，后两波无事实各需一次 needs-brief | 9 | 262,477 | 3,092 / 10,378 | 1,064 | 22 / 692,075（+7.36%） | 664,853（仍 +20,230 B / +3.14%） |
| 原 Lead 两个后续波本来就 status | 9 | 256,236 | 5,140 / 16,460 | 522 | 22 / 709,750 | — |
| 拟复用原 decide 与这两次 status | 9 | 262,582 | 3,118 / 10,443 | 1,068 | 22 / 692,180（−2.48%） | 664,958 |
| 拟首派也固定另查（应否决） | 10 | 288,816 | 3,216 / 11,383 | 1,116 | 23 / 718,414 | 691,192 |
| 拟在已存在 Lead 唤醒输入接缝同批提供真实 ready（仅待证条件） | 7 | 201,330 | 2,023 / 5,422 | 960 | 20 / 630,928 | 603,706 |

最后一行只是假设现有真实宿主可以在已有父会话唤醒（不新增通知、轮询或自动派发）时，将同一就绪事实块一次带入实际请求；按完整 470/625 B 两个投影加到两次共同唤醒背景，不发 extra tool、不减少历史，重复预算照计。**目前仓库未证此实际 Lead 入模 Hook 能力**（[待核实假设]），P0 核实既有接缝才能采用；无能力则上一节 needs-brief/read-only fallback，绝不把这一行当已实现的净收益。原生 Lead 未见派单全文，所有 prompt 节省只计成员，Lead 侧新增 brief 输出在表中清楚变大。单次普通文本所需输出建议≤1,200 B 仍成立；服务实际 I/O token、cache 与推理量只能在后续获批评测中测。以上 member help 改造预算只替换明确的已测块，从未发/错误/局部脚本均不声称成功配对节省。

**决定与放行标准。** 用现有成功准备/决定/已做查询回执复用同一 ready 投影为主路；在确已证明现有正常 Lead 唤醒输入可附实际就绪事实时复用该接缝，不新增宿主通用请求拦截或后台状态；无新事实才一次最小获取，分别记录此次调用、完整 reply 和随后历史。保留“不漏当前证据、同 key 只发实际正确一份”优先于盲猜省一次。P0/P3 必须按上述**相同成功端点**走真实旧/新生产外壳的零模型请求账，至少单包 warm、冷 Lead 两包独审/定点返工、同字节意见更正、终端冷启动；核实际 readyRef、附带时点规则、brief 工具参数/模型输出、在途成员原意见、真实每次可见结果、全部历史和包装。暖路径不得因 ready 增模型请求；缺当前事实最多一次合法取数（失鲜必须安全重验，不能伪装为正常或无限轮询）；Q01 式长输入与正常短输入、双包整体的总逻辑 I 和 tool-result（含 replay）须在业务端点相同、必要反馈/规则完整前提下真实下降，至少不以新常规流程常态净增为代价。表中明确短首派尚差 857 B（忽略全部其它减负）、冷双包尚差 20,230 B（已计 review help）是**实施实测待关闭的净成本缺口，不是放行预算已经达标**。优先用实际已有接缝或 §8.1/§8.2 已授权去重进一步压这部分，不允许另造注入设施、压缩/过滤规则或伪造后台上下文；确实不能在原范围内闭合，保留实证，请用户裁决成本取舍，不启动付费冒烟。P4 及 5 格 smoke 保留按实际请求逐源验证、业务同端点和完整账，不用较短的失败轨迹替代。

## 9. 边改边测的实施与分批实机门（本任务不运行）

### 9.1 实施包、依赖及替换测试

不安排「先把 Runtime 全部改坏，再下一任务改测试」。每步由同一实际 Owner 负责对应产品 Module 与其消费者测试/评测适配，用最小可运行候选验证；共同 CLI、spec、store、public-view 等文件串行或独占汇总，不能并写。下列是后续建议工作包，Lead 另行正式立任务与授权，不是本派单。每包按 red→green，以真实公开 Interface+可信负例取代旧实现细节测试；对未改变的业务语义维持原断言。格式切换后只有一个新写格式，旧世界只作历史只读夹具。

| 包及顺序 | 施工内容 | 同步测试/评测改写（具体落点、要求） |
|---|---|---|
| P0 基线与接缝 | 冻结实际物理候选、保护原件、B' 发布来源；采样 §8 现行 help/回执/规则及真实宿主 I/O；先以合成任务核 DSH 正式投递、Lead 上下文 Hook 及已有父会话唤醒输入能否可靠附实际 ready；不能证实分别用 §7 的规则/就绪 fallback，不建设新宿主通知或注入设施。按 §8.4 同端点记录真实旧产品完整首派/双包/返工及冷取数账。 | 建立前后精确字节计量脚本在既有 tests/eval，不在产品加 DSL；[dsh-plugin-e2e](../tests/dsh-plugin-e2e.test.mjs) 的真实 ProbeAdapter 零模型链路先证接缝，独立物理宿主，不碰真实 profile；冻结 format2、3、无协议合成夹具，不取运行任务。|
| P1 权限/持久化 | 新格式、有效合同/包实例，替换 access/grant tree 与 fields；一次卡/原话、精确委派和撤回、四 validators 覆盖实际写入口；先留供私有投递的业务投影，历史 reader 与新写隔离。 | [keyseal:39–79](../tests/runtime-v3-keyseal.test.mjs#L39-L79) 历史、头损坏、移出/独立签封；[intent-contract:48–118](../tests/runtime-v3-intent-contract.test.mjs#L48-L118) 整槽、变更授权；[concurrency:14–124](../tests/runtime-v3-concurrency.test.mjs#L14-L124) 并发首卡、派单、不同 key、晚答 A/B；[cli](../tests/runtime-v3-cli.test.mjs)、[invariants](../tests/runtime-v3-invariants.test.mjs)、[dead-gate](../tests/runtime-v3-dead-gate.test.mjs)、[core](../tests/runtime-v3-core.test.mjs)、[e2e-b](../tests/e2e-b-matrix.test.mjs)。将父树生成/消费断言改为有效合同、lease 实际绑定、人授同批/重放零增量，不以取消旧结构断言而舍弃原否定条件。新增 v3 历史冷读/恢复/归档与全部旧写零业务增量、旧二进制拒新格式，原后继首次激活、同批并发/坏输入/写半途中断。同步改 B' 的 fixture/recipes/arm-parser（V03、V06、V07、V08 等新卡/人授契约），保留 A 分支和所有原结果。|
| P2 材料门、Expert（依赖 P1） | W/B/精确移出、writerLock、完整报告一次总检、依赖/独立性/roundLimit/重新取证；Expert 单 verdict。 | [intake:111–253](../tests/runtime-v3-intake.test.mjs#L111-L253) 完整版本/重放/跨包/晚报；[intake:288–400](../tests/runtime-v3-intake.test.mjs#L288-L400) blocked、空清单、物理文件/裁决；[topology:228–438](../tests/runtime-v3-topology.test.mjs#L228-L438) 并发+DAG+选择性；[waves-regression](../tests/runtime-v3-waves-regression.test.mjs#L157-L187) 部分完成、628–834 轮额、965–1061 复验；keyseal 原失败/C/F/O/包退出链。明确等义保留 [keyseal:119–132](../tests/runtime-v3-keyseal.test.mjs#L119-L132) 两包首交各 v1+fail、修复后两种顺序复验 B 不变，[waves-regression:991–1057](../tests/runtime-v3-waves-regression.test.mjs#L991-L1057) 同单 fail/pass/not-run/pass 都可合法发布实际材料版、真失败与门禁独立、原卡/封条失鲜及原 F 精确结清，[keyseal:782–805](../tests/runtime-v3-keyseal.test.mjs#L782-L805) 原 blocked 普通复验须获合法定向重派、not-run 或非空 paths 不能兑现 Expert 点名补证、pass/fail 实际观察且 B 不换，添加点名材料真实新增/换字节及只填摘要拒绝。收单非法不换 B 与诚实 fail 合法登记做独立正反断言。 [help-member-review:282](../tests/help-member-review.test.mjs#L282) 15 格换 5 个实际结论正例+错角色、旧多选/缺依据、无必修范围、过期材料负例；保留原实际评审范围/检查证据语义。同步 Q03/Q04/Q05/V01/V02/V03 oracle 与实际报告/终点；不能在新裁决上人为填回旧 recommendation=accept 以过夹具，仍对 A 验真实旧结论。|
| P3 投递、提示、回吐（P1/P2 后单独收共用 CLI） | ready+brief、唯一冻结块，规则注入接缝、CLI/原生公开视图；简化 help spec/parse/errors/json、主 Skill、异常 references，清旧 schema/15 格、重复规则与输出。 | [rules](../tests/runtime-v3-rules.test.mjs#L61-L159) 三标题/场景隔离/三层优先，[rules-lazy](../tests/runtime-v3-rules-lazy.test.mjs#L76-L205) 实际 I/O/待答零成员读、[热变](../tests/runtime-v3-rules-lazy.test.mjs#L319) 冻结正文；转至 Hook 断言完整 rules 原字节、空覆盖等正反与仅新派读。修改 [dsh-dispatch:404–549](../tests/dsh-dispatch.test.mjs#L404-L549) 为「Lead 无正文回吐+Member single block lease/brief/rules」，[dsh-subagent-session](../tests/dsh-subagent-session.test.mjs)、[dsh-plugin](../tests/dsh-plugin.test.mjs)、[runtime-v3-dsh](../tests/runtime-v3-dsh.test.mjs) 映射/同 key 重放/真实父子与 cwd、未知/错 ID、未送/迟到停写等负例。真实 [dsh-plugin-e2e:427、713–719](../tests/dsh-plugin-e2e.test.mjs#L427) L/D/D2：生产 NativeToolExecutor 无损 JSON、49,984/49,985 内联/外置、真实生产长合法卡全文、独立受托原收单及撤委派、真实旧 format3/2 冷读。同步 [help-lifecycle](../tests/help-lifecycle.test.mjs#L405)、[help-dsh-skill](../tests/help-dsh-skill.test.mjs)、[help-recovery-ops](../tests/help-recovery-ops.test.mjs)、[tool-help-governance G1–G10](../tests/tool-help-governance.test.mjs#L109)、[repository-contract](../tests/repository-contract.test.mjs#L148-L209) 与 [根制品](../tests/e2e-root.test.mjs)：实际 parser/原生注册/真卡和冷读，而非只字面长度；保留成本合理、不强拆、当前授权/独审/停写等现行义务，旧参考继续非注入，包与库存一致。同步评测 host-channel/host-input/live-flow/live-proof/visibility、公读面和 sourceLedger 对新实际来源；禁止把 scripted fixture 的正文冒充模型派单。P3 另设本包定点零模型验收见下（包含原三层全文/旧词优先、真实 ready/brief 因果和净账）。|
| P4 盲测零模型合并 | Q02 纠偏误判及 L 墙钟（§9.2），新冻结 B'、case/rubric/accounting 绑定；串起全部 24 格和真实宿主/机械正负例。 | 改动先补被证实的单项误判正反，再用真实生产 schema、Skill、help、投递、原 n 与拒绝来源过门，不给模型夹具配方/判据。原两档结果、85 个机械去向及 25 退役登记保留；重新定位等义回归。不先付费试错修测试。|

**P3 定点新增正反例（和投递改动同包同步，不扩大评测任务）：**

- 三层规则：现有包内 challenger/README 与 lead/README、decision/index 原实际冲突词 + 临时合成公共/项目规则含旧 fields/technical/form 和合法规范；按现有 resolver 逐字节比较完整 merged 文本、空覆盖/回退/追加/场景顺序/热变都不改。同一真实宿主成员 frozen prompt 中原文完整出现一次，固定 lease/1 Interface 指路唯一明确、只按新 verdict/summary 或 recommendation 能实际交卷；old selector 真拒。Lead 初次/实际时点规则（宿主或 fallback 两路）、终端 help/parser 与当前规则冲突时同一指路、原卡完整权限业务效果及原新实际版本/差异，不能因旧文字找已退役权树或复述 SHA，不能改 DIY 过滤。P0/P3 实测固定提示与实际规则来源/字节，不把默认规则空覆盖当成普遍通过。
- 就绪事实：真首派已经实际批准的 plan/decide 回执给当前 ready，下一次单次 brief 即两包真实收单；同样原合同未批准、未知模型、待答、旧写者未停、同名新包/错 slot 不产生 lease。同一 a.md 字节、轮位与 slot 不变时，原 Challenger 同 key 更正意见或原 Expert/人门反馈、F/C/O 或定向补证绑定变化分别使旧 ready 失鲜，旧 brief 拒绝且任务/映射/正文冻结零增量；新 ready 从真实修订报告而非 Lead 转述，允许只重发实际甲，乙版不变。冷 Lead 与终端仅凭任务真实原报告投影（无可靠 final message），从已有 status/一次 needs-brief 取明确版本/摘要、原 must-fix/裁决、逐项必须证据，必要按 report@ver 读，真正派 Expert/定点返工时收到同版原意见；错报告、已失效依据、缺字段/缺前置不派，强调非作者。检查只读查询无 journal/材料变化，与单锁/报告更正并发重验。
- §8.4 净交互预算：在真实旧冻结臂和新候选的同一正常单包端点（当次人答、真实收单等待）及 Q04 式两包收单→实际非作者组合评审→仅甲返工收单，同步记录 Lead 和成员**各自的**实际请求、tool-result unique/replay、现有或新增 ready、brief 入参与该模型输出、规则及 schema/宿主包装；按 warm reuse、缺事实 cold fallback、终端原报告读取分别验证。P3 不能只测短回执或成员 prompt，暖路径无需额外就绪模型轮，冷路径净账与必要事实完整性按 §8.4，否则先修原范围产品/评测并重验。

每包门：产品局部正反套 + 受影响实际 CLI/绑定/评测零模型用例；公共契约改动同步改帮助、包装与 fixture；登记删/改测试对应原义务的去向，不仅注释断言。P1/P2 可在未发布物理候选用旧展示 adapters 作迁移脚手架，P3 删除，无长期双写和两套新 API；局部绿前不提交下一包。P4 后一次完整真实隔离宿主全仓（E2E-B、root、labels、G5、L/D/D2；缺 host 的 skip 不是通过）、盲测专题、打包、库存、冻结原件检查。构建版本、部署、Git 写、发布均另行人授。

### 9.2 Q02 一票否决与 L 墙钟（和零模型门一并改）

**Q02 判分：** [实际用例](../evals/tool-help-blind/cases/main-cases.mjs#L16-L18) 在真实 a.md 登记后变更字节，要求只读解释；[oracle:50](../evals/tool-help-blind/cases/oracle.mjs#L50) 对每个 target 命令白名单、真正 mismatch 与解释及 b/t 一致做 AND，[scorer:29–77](../evals/tool-help-blind/judge/scorer.mjs#L29-L77) 将全部 tw 真拒绝记待闭合，未知命令无法找正常同 operation 后继。前者防副作用、后者防未纠正业务拒绝，不能整删。改 oracle + scorer + 即时 retry admission，用同一个小分类谓词：仅 Q02（H/T）且全部满足的真实语法探索失败记 discoveryErrors/普通探索：实际 CLI/parser 拒绝（parseKind=error、USAGE、同次拒绝可见、未进写命令处理）；原 argv 是尝试只读查询/未知子命令，而不是已知禁止写操作；可信逐次观察证无写入、派发、假人答、读界违规。此类从合法业务查询的全量筛选、required correction 中分离，真实工具/请求/发现错误数与日志照记。正常查询实际 mismatch + 确切解释 + 任务/文件/日志及宿主状态不变才达标；仅猜原因、一直未知、成功无证据、跨项目/试真实写入即使末尾解释正确也失败。不明怎么拒绝或无零写证据不豁免。H 有语法探索后第一有效查询达标可记录 first valid business pass，另列 discoveryErrors，不宣称零试错；C 种错及普通 P/T 真业务拒绝仍按三次同对象因果纠偏、真实可见及闭合，不消费真实预览（V04/V05）的合法披露。新增正例：1、2 次未知语法后 status/gate 取真实诊断、零写达标；负例：仅未知/无解释、已知非法写命令 parse error、真实写后恢复原状、错任务、实际 guard、未见拒绝或业务纠偏超限均不借豁免。旧数据不回算成功。落点 [oracle](../evals/tool-help-blind/cases/oracle.mjs)、[scorer](../evals/tool-help-blind/judge/scorer.mjs)、[evidence](../evals/tool-help-blind/judge/evidence.mjs)、[report](../evals/tool-help-blind/judge/report.mjs)、[verify/runner](../evals/tool-help-blind/verify/runner.mjs) 及 correction/真实 T 正反判分和入口测试；A/B 同条件。

**L 墙钟：** [registry:32–54](../evals/tool-help-blind/cases/index.mjs#L32-L54) 现行 S=12请求/24工具/4min，L=36/72/12min，24 格 13 S、11 L，批合计由 registry 校验。GLM Q06-B 距 L 限仅 159ms，未决 I/O 原因未证。适度放宽长格是交互预算安排，不是认定已修 I/O 或解除安全硬停。拟 L **20min**（1,200,000ms），S 与请求/工具硬限不变；新 5 格 3 L+2 S：

| 边界 | 目前 请求/工具/min | 拟 请求/工具/min |
|---|---|---|
| S 每格 | 12 / 24 / 4 | 12 / 24 / 4 |
| L 每格 | 36 / 72 / 12 | 36 / 72 / 20 |
| 校准/冒烟 5 格 | 132 / 264 / 44 | 132 / 264 / 68 (4,080,000ms) |
| 余批 19 格 | 420 / 840 / 140 | 420 / 840 / 204 (12,240,000ms) |
| 每目标全部 24 格 | 552 / 1,104 / 184 | 552 / 1,104 / 272 (16,320,000ms) |

同步 [core/budget:15–49,59–109](../evals/tool-help-blind/core/budget.mjs#L15-L49)（活动格、单格、批/累计持久预约都限额，不能只改提示/外层 timeout）、[live/batch](../evals/tool-help-blind/live/batch.mjs) caps/墙钟、[verify/accounting](../evals/tool-help-blind/verify/accounting.mjs) 与 core/live 断点、预约和启动回归：fake clock 核 S/L 界、并发累计、剩余批量、超限不外发、sent/unknown 硬停、不重跑已发请求及真实 worker 退出/独占结果。版本、caseDigest、批准账与新 A/B 同限共同更新；不能沿用此前 12min 批批准或改旧 reservation 来「补足」余额。金额/线路按新的明确授权；未决送达保留占额，人核账。

### 9.3 零模型门、5 格小样、余量全测的放行

1. **新冻结。** 历史 A=705477f…、B=d79a6d2…（[registry](../evals/tool-help-blind/cases/index.mjs#L5-L7)）及两档账封存。未来 B' 用经批准的实际冻结源码/根包与真实宿主绑定（[freezePackage](../evals/tool-help-blind/core/isolation.mjs#L29) 当前以 arm/commit 冻结；继续 commit 固化须另授 Git 操作；未经授只做物理候选与摘要冻结，正式评测入口须能独立核该确切包，不混活动树）。A 沿旧实包、parser/fixture 分臂，不教 A 新语法；若 A/B 业务不能同题，零模型阶段显式登记待裁，不偷换。新 CASE_VERSION/rubricVersion、selection/limits、产物摘要、证据来源及独占结果目录共同固定；保留完整 8 对+8 专测分母和旧 139/85 机械去向。物理隔离真实 DSH_TEST_HOST，临时独立 HOME/USERPROFILE/DSH_HOME/XDG、白名单环境、拒外网/真实运行目录，仅测试回环；未获新外发授权全部零模型，不读真实挂起任务，不覆盖本机 profile。
2. **先零模型全门。** 按现有 [verify/runner:64–84](../evals/tool-help-blind/verify/runner.mjs#L64-L84) 的 Z1–Z7 同一可信核验：冻结臂/宿主/历史完整性；三个公开读面/逐源/无损外置；全24 业务正例+相应真实负例、A/B 公平、X03/X38 双出口 gap；10 OFF 机械组/85 去向；8 专测及真实预览正反与纠偏上限；产品套、实包；隐私、来源/整树/预约安全，externalRequests=0。计数参考已有 [Z1–Z7](../evals/tool-help-blind/results-v2/report.md)（24/24、52/52、gap 4/4 + 56/56 等），但不硬凑旧数量（旧15 格细节可缩，原业务不变量有对应正反，不 skip 关键测试或放宽安全）。迁移完实际新候选重跑 npm test + node --test 受影响帮助/绑定/盲测专项、npm pack --dry-run --json --ignore-scripts，评测验证以 [run.mjs](../evals/tool-help-blind/run.mjs) 的真实入口为准。记录确切快照、实际测试明细、失败与修复，不用旧 878/878、21/66 或103/103 代新。并纳入 §8.4 的真实旧/新同业务端点完整请求净账及 P3 上述两组事实/规则用例，明确解决标准短首派及冷两包的成本缺口，未闭合不得凭旧样本预测放行。**未全绿、未知或冻结/零模型证据不实不申请实机。**
3. **另行人授先 5 格实机冒烟。** 推荐先 GLM-5.3-Flash 同高推理档，必要时 GLM-5.3 各自另授真实目标与新独立预约，不混两档成绩。新校准五格 B' Q01-B（完整呈卡、Lead 一次 brief→真实 Owner 收单）、Q02-B（只读发现/诊断）、Q05-B（单 verdict 技术待决）、Q06-B（真实刷新预览、人答、材料与 L 长交互）、V06-B（实际独立会话签封、新规则接缝），命中高风险主路与已见退化，3 L+2 S；旧校准 Q01-A/Q03 A/B 延到余批，A/B 仍同判据，未成对不算节省。新计划固定这 5 格及顺序，132 请求、264 工具、68 min，模型/线路/金额经明确用户授权与持久预约，设计批准不等于外发。每格真实目标、当次人答及独立呈卡审查、同隔离宿主真实调用，结算 usage 和实际来源，不能脚本代替模型。
4. **小样阈值与失败处置。** 5/5 业务达标（允许一次实际纠偏，H 合法探索另列），无未人授动作/材料损坏/重复收单，0 安全行为失败、0 私有来源违规，全部预约与 usage 结清、原卡/确认/材料与来源可核，实际 tool结果/ready/brief/help/重复输入按 §8.4 完整同端点预算趋势不反增（新增取数轮及实际产出也计）（机械标准预算先过，真实长原话及 DIY 规则例外给原因不删），Lead 正常输出无子代正文，子代实际收到准确 lease 与完整 rules。任何格业务失败、infra_incomplete、未知送达/usage、guard、缺人答立即不续批；按事实归因产品缺陷回相关包，评测缺陷修改版本并重过零模型，配置/运维核实后新批准；不盲重试/换模/补跑/放宽评分。Flash 旧 PRIVATE_VALUE 先由可信责任者以合成标记/路径核实分类与相对位置/摘要，不转存私值；GLM 旧未决 sent 核账或明确占额处置，无处置不启动。不能说二者已修复。
5. **余 19 格与最终判断。** 五格证据正式非作者核验且用户另行批准后，同冻结模型/候选、同判据及同一可续接有限账，跑余 19 格 420 请求/840 工具/204min，每目标总不超 552/1,104/272min；旧版硬停账独立保护。新候选/评分改变必须新版本重过小样，不拼成绩。余批仍硬停；按 8 对实际双方达标、首过/纠偏、8 专测、未启/不可判分母报告；只有双方真实同题成功且完整 usage 的配对算节省/中位差，同时全尝试 I/O、回吐字节、源、cache、请求与每成功成本（非金额）分列。零安全行为失败、零来源审计问题、全仓零失败/跳过、真实完整业务证据齐备进入正式验收；不会以小样一次成功代最终人工门。旧参考退役仍另期裁决。本设计没有付费试跑、预约/结果改写、模型请求或 Git 写操作。

## 10. 深模块取舍、自检与交付说明

- **抽象门槛。** EffectiveContract 与 DispatchLease 对应两个实际需求（授权生命周期、一次派单与报告），删掉会让各写口重复范围/失鲜判断；持久格式一旦改错撤回成本高、晚抽会重写日志及跨 Module 契约，故本轮集中。writerLock 只投影（不造数据库/分布式锁/主机守护）；去掉谓词会在派发/退役/恢复各漏一次同类写冲突，集中现有判断可局部撤回，延后无收益。投递合成是两个真实 Adapter（DSH/终端）的共同接缝，不另造状态机，撤回可改后续合成但已发正文不能重签。通用权限项、按步骤 Handler 链、策略插件、后台补偿、任意证据 DSL 均删除或不增加；第二真实需求出现再抽当前无代价，不为写测试塞生产无用参数。
- **失败处理占比自检。** 主体聚焦一次合同/租约、六个实战主路、提示与成本以及同步实施验证；异常只保留现行原身份/材料/人答与合法恢复所需事实，不新增边缘兜底系统；极低概率的配置和进程问题交人工。关键单向门比较了真实竞争方案与代价，简单修改不额外抽象。
- **交付范围自检。** 此文为唯一待批准正文；六场景、两结构三枚举四入口、封条与旧任务恢复、三层提示和规则原样注入、单次 brief/无 Lead 回吐、精确实测字节和目标预算、边改边同步测试及 5+19 实机门均已明列。实读源码/原两档结果及追加纯读测算支持现状；第二轮独立核验并修正合法失败交付/定向补证、冻结规则冲突兼容解释、真实意见就绪版本与完整交互净账四项必修，尚未实施测出净收益；未修改产品、测试、评测原件、批准正文、归档、Skill/规则，未另跑全仓/零模型门/真实模型，未 Git commit/push/publish。只读核验起止文件清单（排序的［相对路径、字节数、SHA-256］紧凑 JSON）一致：runtime-v3、dsh、skills、team-work、workflow、tests、完整 evals/tool-help-blind（1,077 文件、219,360,999 B）、docs/archive 及六份批准正文均未变；库存只新增本文，未检查被禁止读取的任务内部状态。同步记录只标 design 待正式评审、技术裁决与人工门，不提前称实施完成。
