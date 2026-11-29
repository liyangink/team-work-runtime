# team-work-runtime Roadmap

状态：**v3 工具中心重写进行中**（规约：[`runtime-v3-charter.md`](runtime-v3-charter.md)）。v2 未发布即冻结：V2-8 E2E 台账（20 项）的根因分析结论是 v2 契约设计（MemberReport 回显、EvidenceVerifier 职责、state.json 权威模型）制造了三层不可见校验与平行状态宇宙；继续修补的成本高于重写。**OpenCode PlatformPlugin（plugins/opencode/，约 2.6k 行）自 2026-08-21 冻结**：停止投入、不在 v3 打包清单，OpenCode 支持待 v3 核心稳定后按规约 §4 seam 另起薄适配器。首个 v3 平台绑定为 DSH。不可变规则见 [`AGENTS.md`](../AGENTS.md)，v2 历史设计文档已随实现清理（Git 历史可查；其 §7.3/§8.6/§11 已被 v3 规约替代），真实问题台账见 [`v2-e2e-findings.md`](v2-e2e-findings.md)。

## v3 里程碑（工具中心重写）

- **意图边界隔离实测：新版四组真实角色验证完成，旧版同预算下部分完成**：按批准综合方案 §8/§9，DSH 0.2.2-rc.5 独立临时格双版精确 GLM 5.3/high、实际源码 78 文件及格外写拒绝通过；7/17/96 次六格机械对照均通过，两版 live 各 96 次修订。新版真实 Owner/Challenger/Expert 保留存量、正确区分豁免与禁止，全局和单包 done 两次改标准后组合重审且相同 SHA 合法过门，真实 alpha 增量与 beta 冷恢复全量按 D2 收单。新版 90 条模型消息有完整宿主 input/output usage；旧版两 Owner 与 Challenger 均正确处理最终合同，12 分钟单段超时，30 条模型消息中 29 条有 usage，未取得 Expert/后续链，不声称两版全链成对成本；具体观察、一次参数拒绝、Lead 合成用户澄清恢复与未覆盖项见 [测试报告](../evals/intent-boundary-e2e/results/report.md)。Challenger 返工用原采集修复流分片重构的临时根/路由标识（原摘要、用量、尺寸不变），单次成功与真实获准恢复两条核验分支均有回归，实机13个新版成员 key 的唯一 receipt/准入及冻结原摘要逐项匹配，另如实补记 Lead 对已失鲜旧评审的错误备选建议（未执行，机器无当前可答门）。全仓 640 项（632 通过、8 跳过、0 失败），契约16/16；本轮不再请求模型或读取真实 profile。真实原始会话及复算证据已脱敏。只读认证按专项授权取得，未改真实 profile 或产品源码/四份冻结方案；独立复审与用户验收均已完成；旧版全链成本及自然语言自主归槽仍未测。

- **意图力度与现行验收合同（A1+B1+C1+D2+E1）已实现并验收**：按用户批准的 [`intent-clarity-synthesis.md`](intent-clarity-synthesis.md) §4–§9，新任务独立语义标记与 waivers、完整槽覆盖、事实卡 v2；历史任务和 v1 卡不自动迁移。`runtime-v3/domain/intent-contract.mjs` 共用快照、实际义务与阶段业务投影；沿原日志配对授权、实际计划提交/范围、派发及报告，当前阶段实质变更后重新组合评审与必要 Expert（制品可同字节复用），保留 F5 人工门返工和独立 blocked/刷新/选模绑定。首派及冷恢复 Owner、每次新评审/裁决尾附相关原话，增量 Owner 仅送现行合同；固定契约与技能同批对齐。Challenger 首轮三项缺陷已独立复现并修正（新依赖先完成或按包恢复再组合重审；保留项的原话关联不随无关准备失效、撤回后不复活；三个整槽入口拒绝重复 JSON 键），第二轮复审核实前述三项已关闭，补修无具体认领来源的包级 done 键匹配并用实际包名称及带连字符包名验证保留、撤回、改回与各角色投递；定向合同 25 项全通过；后续复审确认并发旧测试漏认新语义合法归属拒绝，本轮仅调整测试，两种锁序、实际并发及旧语义对照均通过，并发套件连续五次各 13 项全通过，完整自动化回归 633 项中 625 通过、8 跳过、0 失败；最终 Challenger 复审及用户实施验收通过（该阶段策略未要求 Expert）；真实宿主实测见上条，版本保持 1.1.6，已将当前源码打包安装至本机 desktop/web 两个 profile 并核对全部 76 个发布文件一致，原配置及其他依赖锁定版本保持不变，实际应用重载效果待用户使用验证；自由文本意义及物理停写不能仅靠工具证明，重叠旧写者的停写事实不能核验时保留原合同。

- **1.1.5 派发成本、极简角色/包模型实例与初期意图确认门已完成，版本升级并安装到本机**：按用户批准的 [`dispatch-intent-optimization-plan.md`](dispatch-intent-optimization-plan.md)（SHA-256 `04ab622fef47cf43c9ea587e011b70ca8a86c98ee1e22a34e62c20ad8e381628`），默认档位只取 `team-work/policies/default.json`（含 `roles` 兜底段），清除选模链字面量猜档与 `policy/kernel.mjs` 死常量；定义 `ModelRef`（`provider`/`modelName`/`effort?`/`family?`，未设 `effort` 省略字段、禁 `""`/`"none"`），`agents.json` 极简保留 `{mappings, roles}`，`packages.json` 逐包物化 `model: ModelRef`，派发期直接消费 `pkg.model ?? roles[role]` 零配置反查，绑定层集中 `toHostTarget` 单点映射并同时携带顶层参数与 `request` 兼容 DSH `0.2.1-rc.2`/`0.2.2-rc.2` `startActivation`；新增 `tw roles`（只读/`--set`/`--clear`/`--resolve`）；`tw open` 签发 `intake-approval` 确认门（稳定指纹仅计算 `{intent, roles, packages}`，`tw plan` 期间放行并自动重签，未解析角色以 `INTAKE_ROLES_UNRESOLVED` 阻止确认）；续派模型变更签发 `requiresFreshSession` 卡（`keep-session` 持久绑定、`retire-and-recreate` 写 `session-reset` 事件并在 `continuationPrevKey` 加 seq 边界强制新建会话、`rollback` 回滚）；彻底删除独立升档审批卡并将历史未决 `escalation-*` 卡自动按 `decided:superseded` 收口；合入 Lead 汇报对齐认知 gap 规则。隔离测试套件 342 项（334 pass / 0 fail / 8 skip）与本机 DSH `0.2.2-rc.2` 接缝测试 83/83 全部通过，Challenger 与 Expert 终审均 `accept`。

- **独立 clarity 技能源文纳入维护**：`skills/clarity/` 保存技能入口、改写示例和界面元数据，作为全局安装副本的维护源；内容沿用已完成两路交叉审核的版本。现有 Runtime 派单继续使用既有明晰规则。

- **1.1.4 本地安装完成，待体验**：按用户批准，根包版本升至 1.1.4，DSH 加载范围改为 `>=0.2.0-rc.2 <0.3.0-0`；允许从 0.2.0-rc.2 起的 0.2 系列，明确排除 0.3 预发布版。允许加载不等于全版本已验证，隔离宿主实测仍只有 0.2.0-rc.2 与 0.2.1-rc.2。宿主测试入口改用当前 manifest 与官方兼容检查，不再以已测双版名单阻挡后续补丁验证；范围边界测试中的未发布版本号仅作规则输入。两个隔离宿主完整回归均 294/294、零失败零跳过，源码独立复核与 diff 检查通过。

  desktop/web 已安装同一份本地包，当前宿主官方兼容检查、53 个文件的源码/归档/安装一致性及已安装 CLI help 均通过，旧包与配置已备份。desktop 离线安装；web 因新版 pnpm 策略元数据缓存不完整，经原注册源补齐元数据后安装，始终禁用安装脚本并保留供应链与兼容检查。web 包管理器为七个既有锁记录补写的 URL 已在官方锁内核对并恢复原记录，所有非本插件锁项严格比较通过。desktop 安装后两次配置字节核验通过；随后应用重新运行，模型与思考强度两个配置项发生外部变更，新值已保留，其余配置结构与其他配置文件字节一致；web 配置全部字节一致。独立安装复核通过；真实模型派发、完整续聊和最终视觉仍待用户体验。未提交、推送或市场发布。

- **DSH 0.2.1-rc.2 兼容适配，自检与交叉复核通过**：根包原先精确锁定 0.2.0-rc.2，官方兼容检查会拒绝新版；新版同时移除了 startContinuable 公共入口。当前源码仅声明支持这两个精确版本，新版改用 startActivation 并指定父级接收结果，旧版保留原入口；创建拒绝不跨入口重试，会话预分配、登记、防重复和冷恢复逻辑不变。普通委派指引不再要求旧模式字段，按当前原生工具 schema 调用。两个隔离宿主的完整套件均 294/294、零失败零跳过；覆盖官方兼容检查正反对照、真实 SubagentRuntime 公共入口、技能读取、JSONL 冷读、ConfigForms 与 CLI bundle/schema 装配。非作者复核通过，并独立重跑定向 93 项和两个宿主真实接缝各 9 项。公共创建入口之后的调度后端使用测试桩，不等于真实模型全链验收；桌面实际加载、真实模型派发/跨进程续聊和最终视觉尚未验证。技能入口格式、语法与 diff 检查通过，根包 dry-run 为 53 个文件。版本仍为 1.1.3，未安装、升版、提交或发布。

- **1.1.3 本地安装完成，待重开体验**：desktop/web 两个 profile 均已离线安装 1.1.3，53 个包文件已逐一核对源码、归档与安装内容一致。两份 Cordis、workspace 与 npmrc 配置的存在性和字节内容、其他 manifest/bundle 字段及其他依赖锁定项均未变；旧包与配置已备份。desktop 已安装的 `tw help` 执行成功；仓库契约 7/7、diff 检查通过。desktop 待用户重新打开测试，web 未启动；加载和真实模型效果尚未验证。未提交、推送或市场发布。

- **范围争议提前暂停已实施，自检与两路实施复核通过**：用户批准 [`scope-dispute-pause-plan.md`](scope-dispute-pause-plan.md)（SHA-256 `2a34118282a87e873f9988678db6ed9c07ba158d15f8dcf2e10ef7c8b00e1248`），正文冻结。详则集中 scenarios，角色/Lead 提前暂停依赖动作、普通消息请求方向，公共自动段在项目覆盖后仍送达；返工、路径拒绝与 blocked 提示不再暗示自行扩权。Runtime 只改文字，未新增角色、轮次、状态、审批接口或恢复算法。四个定向用例先红后绿；专项 138 项通过，完整套件 290/290、零失败零跳过，验证升级/并行限制、同 key 修订、原待决卡、覆写/续派与真实投递接缝。两路非作者复核接受；其中角色歧义已最小修正，后续引导专项 21/21，三个技能入口校验通过。五包独立脱敏回放观察到提前暂停、评审升级、Lead 普通消息请示、原卡与方向分开、范围内纠偏及历史发现分流；它们只是候选响应，未登记报告或修改任务，不是 DSH 完整模型实机验证，也不保证未来模型都能早停。公共/专项自动短段实际分别增加 64/18 字符，非 token 统计。版本保持 1.1.2；本轮未升版、安装、提交或推送，真实任务未动。

- **1.1.2 本地安装完成，待重开体验**：通过 DSH 0.2.0-rc.2 共享包管理 API 与桌面自带 pnpm 离线更新，desktop/web 两个 profile 实际版本均为 1.1.2；53 个包文件已逐一核对源码、打包归档与安装内容一致。原有配置（两份 Cordis、workspace、npmrc）、其他 manifest 字段、bundle 顺序与其他依赖锁定内容均未变。仓库契约 7/7、diff 检查通过；desktop 已退出，待用户重开测试，web 未启动。未提交、推送或发布；真实模型全链仍待用户体验。

- **Clarity 已实施，自检与交叉复核通过**：两独立技能与公共规范同根包发布，对齐授权 decision-review 0.3.0 三份源；TWR 自动选择同源必读段，覆盖派单、汇报、续派及恢复，不依赖主动 skill 调用。批准基线为 [`clarity-integration-plan.md`](clarity-integration-plan.md)，SHA-256 `f73df1ced1f47309a151c0330338d492d28f7d351d9da5de4812cd88cd96c9cb`，正文未改。

  最新完整套件 **285 项通过，零失败、零跳过**；两技能格式校验、语法/链接/空白检查及根包 dry-run 通过，53 个文件包含六份新资源。隔离宿主验证真实技能选源、相邻资源的只读文件服务权限及 JSONL 跨实例冷读；真实 CLI→插件创建核心接缝确认两块投递、Lead 结果不重复成员规则。默认终端与 JSON 输出各保留一份适用正文。init 四目标默认保留，明确覆盖前验证公共/专项及暂存副本，回滚失败保留旧内容备份；原任务事实、门禁、报告、选模及会话判重未改。

  规范/核心技术与需求两路复核均接受；修正了普通 run 进展漏规则、缺专项源仍覆盖旧目录、终端正文重复三项实质遗漏。独立三样例及恢复续片核对通过：前两例仅自动短段，第三例按独立入口恢复，实际缺源/保存失败不冒称当前通过或保存成功；不将小样例等同真实模型全链验收。

  成本按实际字符核对，不编 token 收益：两段投递样例新增 1539 字符（含资源路由），不加载完整技能或独立账本；统一命令占位的同场景业务正文由 1982 变为 2014 字符，含规则共 3553 字符。自动送达有新增上下文成本，不声称总体节省。完整真实 DSH start/send 调度及真实 LLM 会话效果仍未验证；已取得的是调用参数、真实服务和持久化后端的分层证据。本轮版本仍为 **1.1.0**，未升版、安装、提交、推送或发布，个人技能、真实 profile 与历史任务未动。

- **审查范围与返工收敛已实施，自检和交叉复核通过**：统一各角色、续派及恢复正文的当前验收基线，评审/裁决者补包完成标准；引导明确本轮阻塞、非阻塞建议与范围外发现的分流，保留证据反驳、真实重大问题及扩范围先获批准。仅改引导、skill 与派单呈现，不新增角色、轮次、工具字段或复杂流程，不改波次机、门禁、报告消费和 DSH 会话实现。专项 52 项及全套 267 项通过，零失败、零跳过；需求/规格与规范/事实两路复核均接受。用户随后授权提交及同版本本地安装：两个现有 profile 已通过新临时本地包更新，全部 47 个包文件与源码一致，原有配置、其他依赖和插件层未变；版本仍为 1.1.0，Web 未启动，未推送或发布。方案与实施记录见 [`review-scope-control-plan.md`](review-scope-control-plan.md)；桌面重启后的加载、模型实际分流及收敛效果仍待使用验收，不声称机器强制控制范围。

- **1.1.0 已本地更新**：包含人工审查减负与灵活审查/成员职责修复；本地打包 47 个文件，版本与仓库契约专项 6 项通过。两个现有 profile 均安装 1.1.0 并保留插件层，已核对 Runtime、skill 与三份场景引导和源码一致，原有配置未变。web 按用户要求未启动，桌面应用重新打开后使用新包；本次未发布到市场或推送，真实模型递归行为仍待使用验证。

- **灵活审查与防递归展开已修复并完成独立复核**：默认正式轻量交叉审查，不固定视角、人数或包数；完整八视角仅由 Lead 按复杂范围或明确要求组织，方案审查不套代码清单，返工按变更及关联范围复核。公开八包派发回归先复现了总目标透传而本包完成标准缺失；现已投影本包 done 并声明成员边界，覆盖新派、增量续派、全量恢复和在途重建，原 Owner 映射与组合评审保留。成员不再被指示重建团队，限定 junior 只读助手仍可使用；原正式交付、Challenger、核心 Expert、门禁和选模未变。全套 265 项通过，规范与需求复核均接受，打包检查包含新增 code-review 引导。测试证明提示输入修复，不等于实测阻止 64 次真实模型派发；未增加硬数量上限或复杂度机器评分，未升版、发布或更新本机安装。

- **人工审查减负已实施并完成自检与独立复核**：方案首屏说明批准范围、依据和代价，后续修订说明变化及影响；新增 design/design-review 场景引导，Lead 摘要细则集中于场景说明，人工决定卡携带短呈现要求。摘要与正文同篇，待核实、风险和分歧分开说明；只有进行版本对比或引用既有批准时才检查对应依据，首次决定不报告无关缺失。工具参数、任务状态、门禁和现有审查链未变。全套 262 项通过，复核修正后呈现专项 1 项通过，规范与需求两轴均接受，打包检查包含两份新引导；未升版、发布或更新本机安装。自动验证确认规则到达与既有行为，实际写作质量仍待使用验收。

- **1.0.9 发版验证**：用户已授权升版、提交推送与本地打包安装；完整自动套件 260 项通过，0 失败、0 跳过，包含错误诊断修正。市场发布不在本次范围；真实 LLM、跨进程续聊与最终页面视觉仍待用户验收。

- **DSH 0.2.0-rc.2 适配、自动验证与独立代码复核已完成；未发布**：下线旧委派工具和注入链，仅注册 tw/tw-dispatch；普通委派、@ 选档和成员内部助手统一使用原生工具。正式波次保留精确模型快照、确定性会话 ID、先登记后创建与冷恢复；配置改为当前 profile 的热更新 Config，同一 profile 跨项目共用，通过 TW_DSH_CONFIG 逐次传给 CLI，无宿主终端显式输入且无旧 YAML 回退。新配置页保留冲突草稿，目录未列出不代表模型不存在或不允许，创建前由宿主精确核验。诊断修正前全套 259 项通过、0 失败、0 跳过；修正后含新增用例的专项 4 项通过，未重复全套。Spec 与 Standards 均接受，诊断问题已确认关闭。隔离 Web 插件和三档表单加载、可见页面编辑/保存、官方 ConfigForms 空配置/完整配置往返均通过；pack dry-run 的 44 个 entries 不含旧委派工具或注入实现。真实 LLM、跨进程续聊与最终页面视觉待用户验收。范围、配置迁移风险和恢复限制见 [`dsh-020-adaptation-plan.md`](dsh-020-adaptation-plan.md)。下列旧版平台实现记录仅用于追溯，不代表新版实机验收。

- 规约冻结：P1–P6 原则、I1–I10 不变量、台账 20 课处置映射、目录约定与归档、模块判决——已完成；
- 核心实现：waves/gate/derive/store/intake、tw CLI 九命令（open/run/decide/intent/route/archive/gate/deliver/review）、bin/tw.mjs 入口——已完成；
- DSH 绑定：唯一 skill team-work-v3（Lead 判断指引 + 成员纪律）、派发经后台 subagent——已落地；
- 真实 E2E（DoD #4）：已完成。audit-live 任务全链路实测：code-review 介入 → Owner 交付 → Challenger/Expert 评审 → 用户人工门 rework → Owner 原地修订 → Challenger/Expert 复审（裁决新鲜度强制重裁）→ E2E 路由 skip（带依据）→ 人工门 accept → completed → 归档（只读强制 + 终态幂等 + 归档摘要卡）。五位成员交互零参数形状拒绝（优于 DoD 允许的一次）；返工轮实测暴露并修复了人工门 rework 分支丢失、Expert 裁决无新鲜度校验、respond 派单不含返工原因三个缺陷，各有回归测试（33/33 绿，v2 套件不受影响）；
- 预算终核（DoD #3）：实现 979 行 ≤3k；断言测试 599 行（复核修复后现状：实现 1059 行、断言 678 行、42/42 测试绿，比率 0.64 略超 0.6，为并发安全与恢复闭环的增量）；
- 旧实现清理（2026-08-21，用户批准）：v2 Runtime 状态机、OpenCode PlatformPlugin、installer、v2 skills/schemas/测试/文档已全部删除（Git 历史可恢复）；保留件仅 persistence 原语、workflow 定义、team-work policy、OpenSpec provider、policy kernel；package.json 零运行时依赖，bin 只剩 `tw`。
- **交叉复核与修复（2026-08-21，双 subagent 独立审计）**：修复两个实证竞态——并发 deliver 丢登记（读-算-写整体入任务锁）、并发/重复 run 双派发（derive 增加在途波次检查：派发未交付=等待态）；补 I8 恢复闭环 `tw restore`（快照恢复死代码激活）；project.json 版本标记显式化；部分失败孤儿快照消除（先读全部再写）。文档对齐：charter §5 与实现一致（gates/runtime.json 删除、decisions 单文件、journal 七事件、reviews 入 manifest）、route 补进工具面（九命令）、§6.2 文件名纠正。遗留已知项：cmdRun 职责集中（重构候选）、checks 平台对账待 DSH 绑定层、成员越级模型调用治理待插件 hook。
- **v3.2 团队拓扑与全局选模已完成**：波次机波组化（多包 produce/respond 波带 owners、DAG 分层派发与依赖解锁、按包计轮、challenger findings 带包归属选择性重派、聚合裁决新鲜度、reviewedPackages 评审覆盖快照）、`tw plan` 机械验收、continuation 增量续派、`tw agent-map` 派单映射、候选池、同波家族多样性、可选 effort、risk 升档、wait-inflight 卡与标签规范均已实施。tier→模型的唯一配置源改为 DSH 全局 settings 的 `team-work-dsh.tiers`（DSH Web“插件配置”页）：兼容单对象或数组，provider/model 必填，family/effort 可选；无完整三档时 dispatch-plan 返回可恢复 blocked 卡。项目 `.team-work/platform/dsh.json` 不读取、不创建，遗留文件可手动删除；`.team-work/tasks/<任务>/agents.json`（任务级注册表）保存该任务的映射与 modelHint 快照。全局配置热变只影响后续波次，已派发波次不重选。
- **角色/场景公共引导库已完成（2026-08-26）**：`team-work/guidance/roles/<role>.md`（owner/challenger/expert 通用纪律）与 `team-work/guidance/scenes/<sceneId>.md`（编码/测试场景指引，键 = 阶段 teamScene）两级数据；`runtime-v3/guidance.mjs` 分层加载——包内默认基线 + 项目根 `team-work/guidance/` 同名文件逐文件覆盖，缺失目录/文件静默跳过（引导是增强不是门禁）；派单按 `role+teamScene` 检索注入（run 与 dispatch-plan 同源，含续派与在途重建），扩展 = 新增 md 文件；skill 增 references/guidance.md 说明检索层级与扩展方式；7 项回归测试覆盖加载、覆盖、注入与缺失跳过。（该引导库已于 2026-11-06 由规则库替换并删除，见本节末尾的规则库条目。）
- **v3.3 DSH 定向委派（第一阶段已实施，真实 DSH 验收待做）**：在基础设施层的 DSH PlatformBinding 内增加 `tw-tool-subagent`（命名对齐 DSH 工具目录的 `dsh-tool-subagent`，短横线风格），复用 DSH 原生可续聊子会话。工具支持档位或精确 provider/model/effort；插件使用 UUID v4 预生成 sessionId，创建前验证模型，并在启动持久化确认（sessionPersistence 在场 + flush 参与）后才报告成功；首请求 header 运行期对账经用户裁决砍除（2026-09-01，模型生效由客户端徽标展示承载）。第一阶段同时交付完整工具和 `@junior|senior|expert` 候选，工具说明含三档成本/速度价值主张（junior 快而廉、senior 性价比、expert 最强推理），工作流内外均可主动选档委派；真实会话验收后，第二阶段将 team-work 首派统一切换到新工具，续派继续使用现有 `agent-map` 和 `send_message`，然后清理标签注入链。方案经 Challenger/Expert 多轮评审（r1 rework 后连续 accept，Expert 裁决 accept）与人工门批准（dec-2ffeb0，2026-08-31），批准后两轮用户裁决增量：更名 `tw-tool-subagent`、新增 §3.7 档位价值主张。详见 `docs/dsh-directed-delegation-plan.md`。第一阶段实施：`dsh/tw-tool-subagent.js`（档位/精确模型、UUID v4 sessionId、§10.3 三风险落点——selection 与 agentOptions 同源派生、provider 钉死 spawn + prepareContinuable 创建前校验、inject.js 直接选择通道 + request/header 回读通道承载 effort 冷恢复）；`dsh/index.js` 装配（工具注册 + systemPrompt 决策表 section，可选服务缺失降级不阻塞）；`dsh/client/badge.js` @ 候选（描述与三档价值主张字面同文）。2026-09-01 实机 Web 装载暴露 `inputTriggers` 未声明属性直读导致 Cordis `without inject`；修复为可选/运行期服务统一走 `ctx.get()`，并一并消除 `systemPrompt` 静默失效及工具执行期 `llm/sessions/sessionPersistence` 的同类风险。`tests/dsh-tw-tool-subagent.test.mjs` 34 条（含严格 Cordis Context 属性守卫）；全量回归 213 pass / 0 fail / 1 skip。§7 真实 DSH 验收七条中 1/2/3/4/5/6 已通过实机验证（2026-09-01，记录见 dsh-delegation-acceptance.md），第 7 项（主动选档行为）待真实使用样本积累。**第二阶段切链清理已实施（2026-09-06，任务 twsub-phase2-switch）**：team-work 首派切换为 `tw-tool-subagent`（target 直接采用 dispatch-plan 的 modelHint，不重选档位）+ `agent-map` 登记续派映射；runtime 写端删除 persistTagHints（tagHints/pendingTags 落盘）与 agent-map 的 modelHints 落盘（任务级 agents.json 收敛为纯 mappings）、删除 dispatch-plan 的 effortNote 硬编码（effort 已可经新工具下发）；插件读端（dsh/inject.js）删除标签反查、childId 轮询补读与 pendingTags 自动回填，仅剩 ⓪直接选择 + ①request/header 回读双通道；skill（dsh-orchestration.md）首派规程同步切换，标签规范降级为纯展示语义并补 @ 候选/自然语言选档指引；旧字段只读兼容窗口经用户增量裁决取消（header 回读天然覆盖旧会话冷恢复，方案 §9 第 6 条）。全量回归 205 pass / 0 fail / 1 skip（skip 为 schemastery 环境预期跳过）。**tw-dispatch 工作流派发工具已实施（任务 tw-dispatch-tool；方案 docs/dsh-dispatch-tool-plan.md 经用户批准，推翻旧方案 §5「不另造工作流专用派发模式」裁决）**：Lead 推进循环收敛为反复调 tw-dispatch——单次调用完成波次派发三步（子进程 `tw dispatch-plan` 拿波次事实 → 派单逐张串行经共享创建核心 createDirectedSubagent 以 target 直取 modelHint 创建子代理 → 子进程 `tw agent-map` 登记续派映射），非派发卡（awaiting-user/wait-inflight/completed/blocked/archived 与拒绝卡）原样透传且不创建子代理；标签 `阶段缩写·角色[@包] · 简述 #任务名` 由工具按派单事实自动拼接（P4 回归：阶段/角色/包/任务名是 Runtime 自有事实，简述 note 是唯一语义参数、缺省自动生成 任务名-角色-轮次），skill 标签规范降为机制说明；tw-tool-subagent 退守非工作流委派（只读子派单/@档位/并行调查/独立审查），三工具分工表（tw-dispatch / tw-tool-subagent / tw）在两工具说明与 systemPrompt 决策表以同一 decisionTableText 同源更新；dispatch-plan 对 Lead 的直接使用随之上线终止，降级为本工具的内部依赖与跨绑定编排接口（CLI 语义不变）。实施文件：dsh/tw-dispatch.js（新）、dsh/tw-tool-subagent.js（抽创建核心，对外参数面与行为不变）、dsh/index.js（三工具注册 + directSelections 共享）、skills/team-work-v3/references/dsh-orchestration.md（波次推进一律先调 tw-dispatch、续派仍 send_message、标签规范改为工具行为说明）、tests/dsh-dispatch.test.mjs（19 项：卡片透传/三步集成/标签拼接含缺省 note/多包逐项串行/登记失败补登记指引/创建失败回收语义/分工文案同源），DSH 工具套件 53 pass / 0 fail；真实任务全链路实机验收（Lead 只用 tw-dispatch/send_message/tw decide 走完 open→派发→交付→评审→门禁→归档）待做。
- **v3.4 波身份与恢复已完成（2026-08-27，方案 `docs/wave-identity-recovery-plan.md` 已批准实施）**：F1 波身份 waveId（`wv1/wv2/…` 全任务递增、dispatched 落盘，波与波永远串行由统一在途守卫维护）；F8 派发 key 改 `d<序号>-<hex>`（消除与 wave 的歧义，旧 w 键只读保留）；F2 轮次唯一算法（每包 max 已交付报告 round，round 由派发事件抄写，删除报告计数口径，reviewedPackages 写入处与判定处同源）；F3 在途守卫统一（所有派发路径同一 waveId 批次守卫，重复/并发推进返回同一在途卡）+ `tw retire` 作废恢复边（只增 `dispatch-superseded`，仅 Lead，幂等矩阵齐备）；F4 续派身份倒序回溯（同角色同包最近有映射的 key，遇 stage-advanced 停止、跳过 superseded）；F5 人工门返工改结构因果（总派 respond + `causeDecisionId` 绑定，删除 deliveredAfter 时间判定，blocked/僵局转 converge-user 仲裁卡）；F6 人工门双指纹（artifactFingerprint 每包映射 + reviewFingerprint 评审链复合，等待期评审变化自动作废旧卡重签）；F7 报告版本 ver（身份 = key+ver，同 key 同 payloadDigest 幂等、变化 ver+1，`report-accepted` 带 ver+payloadDigest，旧报告视为 ver 1）；F9 既有任务迁移（`tw migrate` 追加 `wave-assigned` 映射事件不改写历史行，同轮重复/package=null 各自成波，异 digest 多报告出用户选择卡、其余作废）。回归：新增 `tests/runtime-v3-waves-regression.test.mjs`（1011 行）覆盖方案 §5 验收表第 1–14 行（台账 V3-E2E-01~04 确定性复现 + F1–F9 + 五类鲁棒性），全量 179 pass / 0 fail / 1 skip（skip 为 schemastry 环境预期跳过）；验收表第 15 行（真实 DSH 人工门 rework 复验）由用户实机执行，判据见方案 §6 步骤 7。
- **可写范围目录授权与 blocked 恢复闭环（2026-09-01，用户实测反馈两项推进缺陷的修复）**：① writable 条目显式尾斜杠 = 目录授权（`docs/:doc` 授权其下全部路径；kind 继承条目 artifactKind），匹配收敛为 `domain/writable.mjs` 纯函数三处共用（intake 交付校验 / plan 包间互斥 / 组合评审清单），互斥判定同步升级为前缀感知（目录与其下路径视为重叠，精确文件条目不误伤同名"目录"）；② produce/respond 波的 blocked 交付此前无消费（blocked 不入投影轮 → 轮次上限永不触发 → 无限重派同形状派单，且新派单丢失 blocked 原因）——现在 nextWave 按"最新 blocked 报告晚于该包最近派发/重拆"判定有效 blocked，无波可派时出 `re-scope` 静止卡（非 decision 卡、幂等；恢复 = 单 owner 带新 `--writable` 重跑 run、多包 `plan` 重拆后 run，重拆窗口对该卡放行），重派派单自动内嵌上一轮 blocked 原因；intake 范围外拒绝文案补双层恢复边（目录写法纠正 + blocked 升级引导）。回归：intake 4 项（含骨架清理）+ topology 3 项（目录授权/前缀边界/精确不扩张、plan 目录互斥、单 owner 与多包 blocked 全链路、respond blocked）。**Expert 裁决返工（r2，2026-09-01）已实施**：① 互斥判定升级为祖先组件语义（docs 与 docs/、docs 与 docs/x 均重叠——同一路径只一个 inode；docs/ 与 docs-x/ 兄弟不重叠）；② `gate.mjs` artifactFingerprints 归属匹配改 `writableMatch`（目录条目下制品进包指纹，人工门双指纹/僵局检测不漏检）；③ 有效 blocked 因果从墙钟 `at` 改 journal seq 全序（同毫秒/时钟回拨不误判，提取 `waves.mjs` 导出 `effectiveBlockedSet`）；④ produceBlocked 静止卡不再遮蔽 F5 人工门 rework 仲裁卡（derive 让位检查），F5 消费规则 2 改用统一有效 blocked 投影（扩权重派/重拆交付后旧绑定波 blocked 不二次触发）；Challenger findings 同轮处置（本条目回归口径修正 + 方案文档 D7/§5 精化与实现内容清单）。返工回归 +5 项（重叠/指纹/seq 因果纯函数、derive 规则 2、F5×produceBlocked 交叉 E2E）+ topology 互斥断言扩展，全量 218 tests / 217 pass / 0 fail / 1 skip。方案文档 `docs/writable-scope-blocked-recovery-plan.md`。
- **run 只读化与派发兜底已完成（2026-09-06，任务 run-dispatch-split；`docs/dsh-dispatch-tool-plan.md` §7 修订 v2，两轮交叉评审后用户裁决定稿）**：背景是实机事故——先 `tw run`（开单落盘、波次进入在途）再调 tw-dispatch 会领到 wait-inflight 卡且按设计透传不创建，派单无人执行、流程死锁；根因是 run 在无派发工具年代兼任推进者，工具就位后职责未收缩，常态制造「已开单无人干」中间态。修订两层：**第一层（源头）**——`tw run` 撤推进改只读（只读状态卡 + 下一步指引；awaiting-user 仅呈现已签发待决卡，人工门首签归 dispatch 通道；humanDecisionFresh 检测失效待决卡给「调 tw-dispatch / tw dispatch-plan 重签」指引而不作废不重签，封堵写路径死循环；e2e 模板物化副作用移出 run 路径），AGENTS 规则 6 修订为双模式（dispatch 侧单一写者；run/gate/dispatch-plan 三分工：查状态/查门/推进），`tw dispatch-plan` 顶上无插件终端推进通道并补人读输出（waves + 全部 stop 卡含登记提醒；`plan.human`），SKILL.md 与 topology-and-cost.md 推进循环整体改写，blocked 恢复五处文案改指 dispatch 侧（cli produceBlocked/plan 卡/helpCard、waves 静止卡、SKILL 命令表与恢复节）+ DECISION_STALE 两处改向；**第二层（兜底）**——wait-inflight 卡 inflight 条目由 runtime 锁内投影三判定事实（modelHint：journal 快照回填→按重建 tier 从当前全局 tiers 解析降级→仍不可解析标 modelHintUnresolved 指 tw retire；expectedAgentId：仅续派，continuationPrevKey 回溯老 key 查 mappings；registered：锁内查 agents.json mappings，agents.json 缺失=零登记事实 registered=false、损坏=字段缺失降级透传），tw-dispatch 按优先级逐条自动处置（registered 缺失→降级透传不补派；true→等待透传，优先于续派；续派→send_message 指引；其余→自动补派+登记，结果标注「补派」并附 dispatchKey 防双发核对指引与 tw retire 提示；登记失败回执带子代理 ID +「先补登记勿重复创建」），isConcurrencySafe 改 false（同任务连点排队串行，首调用完成登记后次调用见 registered=true，防补派双发）；判定权边界：事实判定（未执行）归工具，「该波要不要」归 tw retire。存量 11 个测试文件 run 推进用例批量迁移 dispatch-plan（夹具先行），新增评审矩阵（run 只读无副作用/人读模式全 stop 卡/崩溃补派/已登记透传优先于续派/降级透传/modelHint 降级链/并发串行不双发/retire 提示在场）。实施文件：runtime-v3/cli.mjs、runtime-v3/waves.mjs、runtime-v3/intake.mjs、dsh/tw-dispatch.js、AGENTS.md、skills/team-work-v3/SKILL.md、references/topology-and-cost.md、references/dsh-orchestration.md、tests/*、docs/*。
- **汇报呈现注入（2026-09-02，用户实测反馈：人工门汇报不说人话、随会话轮数恶化）**：病灶是 Lead 汇报只依赖 skill 一次性装载的汇报要求——会话越长越被卡片 JSON 的编号/术语同化（认知不对等随轮数漂移），且人工门卡本身信息极薄（question + choices），Lead 手里没有现成人话素材。修复为**随卡片输出的稳定注入**（runtime-v3/cli.mjs）：`tw()` 出口统一附加 `presentation` 呈现纪律——awaiting-user 用户决定点（人工门/升档审批/僵局/blocked 静止/converge-user，含 dispatch-plan 嵌套 stop 卡）带完整纪律（自足汇报/完整句/禁抛编号术语/选项必须解释后果），dispatch 卡带派发简报纪律，advance/complete/blocked/wait-inflight 带轻量提醒；注入为纯静态文本，E2E-14 终态幂等不受影响。同时用户决定点卡片新增 `progress` 阶段工作摘要（P4：runtime 从 reports/artifacts 自有事实推导各包交付/评审结论/Expert 裁决/产出物路径，Lead 不必翻任务目录）。skill 契约同步（SKILL.md「汇报说人话」硬约束 + scenarios.md 认知对等节）。回归：CLI 呈现注入专项测试（纪律/素材在场、回执不注入、静止期注入稳定、dispatch-plan 嵌套卡、completed 轻量版），全量 220 tests / 219 pass / 0 fail / 1 skip。

- **派发防双发机器保障与死门根治已完成（2026-09-06，任务 run-dispatch-split §8 修订 v3；Expert 裁决 rework 后用户裁决定稿）**：五项处置——①升档批准绑定包配置指纹（escalationFingerprint：签发/批准/幂等查找三处同源；re-plan 改档后旧批准失效重出卡、未决旧卡先作废重签、decide 端同构校验，封堵幽灵复活误授权）；②防双发按用户方案重构：确定性 sessionId（sha256(task+key) 组装 UUID v4 形态）先登记后创建（登记失败零子会话残留）+ 会话存在性对账，wait-inflight 投影升级 mappedAgentId、registered=true 不再盲信（**注：本条的 sessions.get 三态对账与空收件箱→回收重建路径已于 2026-09-07 返工终版取代——冷持久会话可判定后原路径与宿主判重冲突，见下条**）；③续派恢复边修复：expectedAgentId 存活对账，断链自动 fresh 重建（key 映射回填；**增量照发已于返工终版改为全量变体照发**）；④run 隐藏写与锁外覆盖根治：loadTask 重建默认纯内存（repair=false），run/gate/锁外预读零写，自愈写回收敛到锁内写命令（decide/retire/migrate/dispatch-plan/agent-map/plan/deliver/review），损坏 artifacts.json 不再抛错（降级重建）；⑤损坏账本死门根治：agent-map/retire 自愈重建（registryRebuilt 声明）、dispatch-plan 降级推进（warnings + fresh 恢复边）、deliver 遇损坏账本照常接受。另：prompt 缺失拒绝登记与创建（零副作用）。问题 6 按用户裁决降级为**发布提示**（非阻塞）：真实 DSH 实机全链路验收待做（tw-dispatch 全链路、判定链实机行为），发布前须完成；登记失败重试双发窗口已随 ② 消解。实施文件：runtime-v3/store.mjs、intake.mjs、cli.mjs、dsh/tw-dispatch.js、dsh/tw-tool-subagent.js、skills dsh-orchestration、tests（dsh-dispatch/dsh-tw-tool-subagent/invariants/topology 等）。

- **tw-dispatch 返工终版已实施（2026-09-07，任务 run-dispatch-split 轮次 4；Expert 复裁 rework + 两轮交叉审查后的终版方案 `docs/dispatch-rework-investigation.md`，用户裁决升档 senior 实施）**：五问题修复——**A 防双发判定链重写**（判定原语与宿主判重标准一致：sessions.get 活会话只读内存事件流按 own-suffix agent/inbox/spliced(inserted) 判收单、禁盘读防 write-behind 双投误判；sessionPersistence.listSnapshots 判冷存在与 parentSession 归属——异主出接管冲突卡、归属一致 followup 冷唤醒且 readRaw 判收单决定消息为补发正文或轻量续行提示；无记录（含未物化崩溃壳）同 id 重建；废弃 empty→drain→同 id 重建路径，活会话未收单一律 followup 补发；两处落点 dsh/tw-tool-subagent.js 创建核心与 dsh/tw-dispatch.js 判定链同源原语）；**B 未决卡统一静止化**（derive 所有未决决定卡（升档/人工门/migrate）静止且优先于派发阻塞判定，修「升档卡期间 run/dispatch 仍走 dispatch 分支重签」错位；渲染一律同钉账本 pending.choices/pending.reason 禁止重算；签发幂等；升档指纹扩为完整包配置序列化（id+tier+writable+done+dependsOn），历史无字段批准视为失效）；**C 续派恢复边**（在场 followup 机器投递本轮派单；runtime 在 waves/inflight 导出层附全量 prompt 变体 promptFull（objective/constraints/exclusions 内嵌，绑定层只选用不拼装），断链 fresh 重建与空壳补发用全量变体）；**D run 无锁只读快照**（与 gate 同口径；锁目录只读时 run 照常返回、盘上零变化含锁文件；卡面标注 journalSeq；自愈写回只在锁内写命令）；**E 损坏账本重建等价**（rebuildArtifacts 三源拼接：journal report-accepted 全序 + reports 文件事实 + snapshots digest；每路径取最新报告完整事实；kind 按 dispatchKey→writable→writableMatch 目录继承同口径推导；保守降级=结构校验失败跳过并列出 degraded；快照文件保留多 path 标签使同 digest 多路径可恢复）。声明修正：多宿主并发写同任务显式不支持（单写者前提，最坏后果=报错可 retire 恢复）；fake 宿主契约 5 条固化（sessions.get 只活会话/listSnapshots 只物化/followup 接受即落盘/事件形态 seedLength+spliced+parentSession+UNAUTHORIZED·DUPLICATE_CHILD/readRaw 按需）。实施文件：dsh/tw-dispatch.js、dsh/tw-tool-subagent.js、runtime-v3/derive.mjs、cli.mjs、store.mjs、intake.mjs、skills dsh-orchestration、docs/dsh-dispatch-tool-plan.md §9、tests（dsh-dispatch 判定链矩阵/dsh-tw-tool-subagent 判定原语/cli 静止化+无锁+promptFull/invariants 重建等价矩阵）。真实 DSH 实机判定链验收仍为发布提示项。

- **成员/Lead 规则库替换原角色/场景引导库（2026-11-06；方案 `docs/wave-card-guidance-plan.md` 经人工门批准实施）**：`team-work/guidance/`、`runtime-v3/guidance.mjs`、`skills/team-work-v3/references/guidance.md` 删除，改为 `team-work/rules/`（27 个 md：`common/index.md` 与 `common/<teamScene>.md`、`<角色>/README.md` 与 `<角色>/<场景>/`、`lead/<时点>/`）与 `runtime-v3/rules.mjs`。成员卡纪律区由包内锁定 `## 工作流职责（TWR 固定契约）`（`lockedWorkflowContract(role)`，不可被任何规则目录覆盖）与可 DIY 规则库合成 `## 规范` / `## 红线` / `## 建议` 三段，来源顺序为角色 → 角色×场景 → 场景公共 → 公共通用；同一相对路径按「用户公共目录 `~/.team-work/rules/` 优先、缺失回退包内出厂默认、项目根 `team-work/rules/` 按同名三标题追加」三层合并，`tw init` 增量释放模板（未改文件静默升版、用户已改文件保留并写 `.default.md` 旁路供对照）。成员消息收为单块业务正文（`requiredGuidance` 第二块删除）；Lead 规则走 skill 指路 + 工具在决定点、派发与在途、进展三个时点反吐 `lead/<时点>/` 与同源明晰必读段，时点判定完全沿用原呈现判定。测试收口为 `tests/runtime-v3-rules.test.mjs`（模块解析与 cli 卡片接线）与 `tests/runtime-v3-rules-lazy.test.mjs`（惰性读取计数）；仓库契约、`runtime-v3-*` 与 `dsh-*` 套件 309 项：301 通过、8 跳过、0 失败（跳过数与改动前一致）。

## v3.5+ 规划（2026-09 规划稿：全管线闭环、制品分区与评审收敛）

> 状态：**规划中，未实施**。基线：最小工作单元已实测闭环——各角色按角色指引完成单步（波次）工作、主动规划与复核，agent loop 与 task loop 稳定产出阶段制品。剩余问题集中在最外层工作流（任务间管线）推动、制品落位、返工语义与评审方式选择。本节为批次目标与验收标准；每批实施前照例出方案经 Challenger/Expert 评审与人工门批准。

### 问题归类（实测反馈 → 机制根因，均已代码勘察定位）

1. **最外层工作流无显式控制**：`open --entry <stage>` 把起点与终点绑死（completion 恒 through-stage，`cli.mjs` cmdOpen），"从某阶段介入并继续走完流程"无法表达（工作模型文档 §能力边界缺口 2 的预留方向）；实践因此退化为"每阶段一个独立任务"，任务间衔接（下一任务开箱、上游制品引用、跨阶段返工路由）全部落在 Lead 自由裁量，runtime 无显式推进；跨会话冷启动无活动任务发现入口，agent 无主动接手意识。
2. **制品路径不确定 + 工程空间污染**：produce 派单不内嵌上游产出物（dispatchCard 只含 objective/约束/边界/返工上下文），下游引用靠成员记忆与 Lead 转述；outputs 只有 kind 无落位约定，场景指引示例即项目根 `review/`——八视角评审报告等流程制品写进工程树。
3. **返工语义歧义（两层混用）**：①轮内返工（respond 波打磨本阶段交付物）与②跨阶段返工（评审结论指向上游制品缺陷）未在工具与卡片层消歧；机制上 advance 边选择只消费 spec/e2e 路由决定与 `pass` 兜底（cmdRun advance 分支），workflow 声明的回退边（`rework`/`implementation-defect`/`product-defect`/`test-gap`/`return-*`）**无任何消费者**——跨阶段返工在单任务内也走不通，多任务形态下"回旧任务还是开新任务、跨会话 send_message 续派还是新派 agent"更无决策表。
4. **评审进入与方式不稳定**：是否组团、八视角全量还是轻量、用本机其他 review skill 还是 twr 评审链，判断指引是语义描述非查表，执行漂移；方案审查与代码审查共用一套指引，视角集未区分。
5. **局部效率缺口**：成员缺乏借助 junior 只读子派单并行采集的意识（工具已就绪，纯引导缺口）；spec 阶段成员未按 OpenSpec skill 指导流程执行（自己读 skill 凭记忆编写，产出半成品——provider v3 接入未实现，规则 19 注记的既知缺口）。

### 方向裁决（三条，实施批不再重开）

- **不引入管线层（epic/多任务编排实体）**：那会制造平行状态宇宙（P1 冲突）。管线显式化的正路 = 让"单任务承载完整工作流"恢复为主形态，阶段边、跨阶段回退边、制品登记、人工门全部复用既有机制；阶段任务（scoped，审查请求/测试补充等单点介入）降级为例外形态，以"返工任务规程"衔接。
- **簿记收回 Runtime（P4 延伸）**：上游制品路径、流程制品默认落位、评审强度默认档，凡 runtime 可从自有事实（artifacts 登记表、workflow/policy 数据）推导的一律由派单生成内嵌，不靠 Lead 记忆与转述。
- **引导数据优先于代码**：视角集、强度档、场景纪律是 policy/rules/skill 数据决策；runtime 只提供机制与注入通道。

### 批次 A（v3.5）：单任务全管线闭环

- **A1 起点终点解耦**：`tw open --entry <stage> [--through <stage>|--through workflow]`；缺省 --through = through-stage（向后兼容），显式走完 = 从介入阶段推进到 finish。scope 冻结语义不变。SKILL 判断指引同步：新需求默认单任务全程（research 起点或 --entry 介入 --through workflow），仅单点请求开 scoped 任务。
- **A2 派单内嵌上游产出物**：produce/respond 派单自动追加"上游产出物"段——从 artifacts 登记表按当前阶段 requiredInputs 各 kind 取最新登记路径与 digest；跨阶段回退时同步带入目标阶段输入。scoped 例外形态仍由 objective 显式引用（现状）。
- **A3 `tw status` 项目级投影**：只读，列活动任务、当前阶段、在途波次、待决定卡与下一步指引；冷启动发现入口，不推进不代答（I7 不变）。
- **A4 跨会话主动发现（DSH 绑定层）**：插件在会话启动/首条用户消息时检测活动任务并注入一条事实提示（存在活动任务与停滞点，指引 `tw status`）；skill 触发描述补"接手工作先查活动任务"。注入只做发现，不自动推进。
- 验收：一个真实需求以单任务从 design 介入走到 finish（含两道人工门与一次跨阶段返工）；中途换会话后新 Lead 经 A3/A4 发现并继续；全程下游派单含上游制品路径与 digest，无一次依赖 Lead 转述。

### 批次 B（v3.5）：制品分区与工程空间卫生

- **B1 流程制品默认落任务制品区**：workflow 阶段 outputs 按类分流——流程制品（research-report/design/design-review/spec-review/code-review/e2e-result/delivery-report）默认落 `.team-work/tasks/<name>/artifacts/<stage>/`，produce 波未显式声明 writable 时按模板预填（deliver 登记与门禁逻辑不变，路径即身份）；工程制品（source/test-code）无默认，仍须 Lead 显式声明（项目结构知识在 Lead）。
- **B2 评审报告迁出项目树**：八视角 findings 与正式审查报告默认落任务制品区（scenarios 场景指引、plan 示例同步改）；确需留工程树的正式交付物由 Lead 显式声明 writable。归档语义复核：流程制品随归档保留内容副本。
- 验收：全管线任务完成后工程树零流程制品残留；评审制品任务目录内可寻址、随归档可查。

### 批次 C（v3.5/v3.6）：返工语义与评审强度收敛

- **C1 跨阶段回退边接入波次机**：给回退边补消费者——评审结论（Challenger findings 严重度 / Expert verdict recommendedAction）与人工门新选项可显式选择回退边，波次机回目标阶段派 respond 波（reworkContext 已有上下文机制，扩展带跨阶段 findings 与上游制品）；修订重走门禁回下游。返工双层语义在工具拒绝文本、卡片与 skill 三处消歧：review 的 recommendation 只评价本版交付，指向制品缺陷的内容走 findings + 回退边。
- **C2 跨任务返工规程（scoped 例外形态）**：决策表写入 skill——上游任务未完（罕见，scoped 任务不应提前收尾）回旧任务 send_message 续派（agent-map 映射在）；已归档则 open 返工任务（--entry 目标阶段 --through workflow，objective 引用上游任务名与制品路径，writable 沿用上游登记），成员新建不跨任务复用映射（agents.json 任务级，归档不保留）。
- **C3 评审强度决策表数据化（后置）**：本次已明确默认正式轻量交叉审查，不固定视角、人数或包数；复杂完整代码交付或明确要求时由 Lead 组织全面审查，方案审查不套代码八视角。上述选择由 skill/场景引导承载，候选目录不决定招募数量；机器可读强度决策、复杂度判据及其确定性执行尚未实现，如需增加另行出方案，不把本次提示修复描述为机器评分能力。
- **C4 外部评审工具纪律**：进 team-work 工作流的评审一律经 deliver/review 登记制品；本机其他 review skill 只能作成员内部工具，产出不得绕过登记成为事实源。写入 skill 与场景指引。
- 验收：同场景同风险下强度选择可复现；一次真实跨阶段返工在单任务内完成（评审→回退→修订→复审→过门），无新开任务；返工路径无"回旧任务还是新开"的歧义。

### 批次 D（v3.6）：角色效率与 SPEC 正规化

- **D1 只读子派单并行采集意识**：角色引导（owner/challenger/expert）与关键场景引导补"可并行开 junior 只读子派单做探索/检索/数据整理、结论自行核验整合"（工具与档位已就绪，纯引导数据变更）。
- **D2 spec 场景引导（过渡缓解）**：新增 `team-work/rules/common/spec.md`：OpenSpec 流程纪律（proposal→design→specs→tasks、活动 change 与任务名同名、先装载 openspec skill 按其指导执行、不凭记忆编写）。
- **D3 OpenSpec Provider v3 接入（规则 19 正式解法）**：route spec=run 时调 provider status/instructions 将其流程指令内嵌 spec 阶段派单（P5 单一来源，取代成员自行读 skill）；spec-review 门禁接 provider validate。
- 验收：spec 阶段产出为完整 OpenSpec change（provider validate 通过），不再出现半成品。

### 待用户裁决点（实施前收敛）

1. 单任务全程为主形态的方向裁决（含 SKILL 判断指引改写）；
2. 是否需要进一步引入机器可读的审查强度决策；本次默认灵活交叉视角已由用户裁决，不重复请求批准；
3. 流程制品默认任务制品区（是否保留"正式审查报告留工程树"的显式豁免通道）；
4. 跨阶段回退边的触发权归属（Expert verdict 自动映射 vs 一律人工门/Lead 确认后选边）。

### 后置项（沿用既有记录，不重复定义）

memberSlot 成员独立槽位、轮次预算任务级参数（"只跑一轮"）、npm 正式发布与真实 LLM 注入实机确认（本文件既有遗留条目），在上述批次后按需排期。

下列 Phase 0–3 仅记录 v1 历史基线，Phase 4 记录迁移前的平台能力；它们用于追溯可复用的不变量，不再代表当前结构或后续实施计划。当前实现与验收状态以 v3 里程碑为准（见上文 v3 里程碑各批次记录）。

## v2 重构进度

- 产品边界与不变约束：以 [`AGENTS.md`](../AGENTS.md) 为唯一事实源；
- 目标架构与 Interface：设计已完成并通过交叉终审和人工确认；
- 工作流分支、角色、成本与恢复演化：已完成非规范性验证；
- v2 实现：V2-0 至 V2-7 已完成；V2-8 已通过 363/363 完整仓库测试和 npm 打包清单验证。用户配置的 Agent 目录改为 role 驱动（junior/senior/expert/challenger/assistant，challenger 回退 senior、assistant 回退 junior），能力快照 digest 保持兼容，挂起任务可跨升级续跑；平台层强制派单写边界、任务制品内容快照与越权自动恢复已落地并经真实任务复验。无 OMO 的 DeepSeek/Luna 正式 code-review 场景已完成 Owner、Senior Challenger、Expert、多轮收敛、重启恢复和最终人工验收；最新修复后的新人工门禁复验仍待完成。

| v2 里程碑 | 状态 |
| --- | --- |
| V2-0 契约与骨架 | 完成 |
| V2-1 Domain 与 Store | 完成 |
| V2-2 Driver、Observation 与 durable effect | 完成 |
| V2-3 人工等待与决定凭证 | 完成 |
| V2-4 Workflow/Team-work Compiler | 完成 |
| V2-5 平台无关 in-memory E2E | 完成 |
| V2-6 OpenCode/OpenSpec Adapter | 完成 |
| V2-7 OpenCode 控制面切换 | 完成 |
| V2-8 安装生命周期、真实 E2E 与发布 | 实现与复验收敛：待发布决策 |

## v3.1 DSH 适配：编排引擎与成本映射（规划 2026-08-21 第二稿，修正两处认知偏差）

> **迁移说明（当前实现）**：本节保留最初方案与旧版平台调研。当前工具分工与配置读取以 [DSH 0.2.0-rc.2 适配方案](dsh-020-adaptation-plan.md) 为准：仅 tw/tw-dispatch，普通委派与助手用原生工具；tiers 写入当前 profile 的插件 Config，每次操作传调用快照，无项目覆盖或旧 YAML 回退。任务 agents.json 只保存 mappings，精确模型快照在 journal；旧模型注入、全局 settings 和标签寻址的说明均为历史。

### 设计原则（修正稿）

1. **团队拓扑在平台层编排，不在 runtime 重建**：DSH 的 workflow 编排工具（`agent(prompt, opts)` / `pipeline(items, ...stages)` / `parallel(thunks)` / 结构化 `schema` 结果）是拓扑执行引擎。runtime 只提供**波次事实**（`tw dispatch-plan`）与**验收**（deliver/review/gate），不实现派发循环与 DAG 调度——E2E 时"Lead 手动逐个 subagent"是权宜形态，目标形态是编排脚本一次驱动整段房间（从当前波次到下一扇门）。
2. **成本控制的本质是 tier→模型映射**：`agent(prompt, {provider, model})` 的独立 LLM target 覆盖是平台原语。简单任务用廉价模型、复杂任务投入高预算 = 派单时按 tier 指定模型；`costWeights`（1:10:50）是映射的权重标注，服务于成本展示与限额判断——不是记账。
3. `awaiting-user` 语义在编排下的落点：编排脚本推进到人工门即终止返回卡片；不越门、不代答。
4. **嵌套派发（实测 2026-08-21）**：DSH subagent 拥有完整工具面（含 `subagent/subagent_fork/workflow`），成员可自行派发子代理；跨层通信受限——`send_message` 仅达 depth-1 直接子代，更深层只能 `interrupt_agent`。团队树深度纪律：Lead(0) → 成员(1) → 只读子派单(2) 为止（规则 16"不得继续委托"即深度上限）。成员层成本治理当前只能靠派单纪律（成员可越级调用昂贵模型，Phase 3 调查 hook 拦截）。

### Phase 1：编排绑定（目标形态，待实测）

1. **`tw dispatch-plan --task <name>`**（runtime 侧新增）：输出当前可派发波次的机器可读描述 `[{dispatchKey, role, tier, kind, round, prompt, writable[], dependsOn[]}]`——编排脚本的唯一输入；波次推进逻辑（waves.mjs 纯函数）不变，门与人工门语义不变。
2. **tier→模型配置（当前实现）**：当前 profile 的插件 Config `team-work-dsh.tiers` 是来源，DSH Web 原生插件配置页负责编辑；同一 profile 跨项目共用，每次操作通过 TW_DSH_CONFIG 传快照，无宿主终端显式提供。`junior`、`senior`、`expert` 必须同时完整；每档兼容单个候选对象或候选数组，provider/model 非空必填，family/effort 可选。运行时按候选池并在同波优先不同 family 挑选，dispatch-plan 写入精确 modelHint 快照；`tw init` 只安装 skill，不生成映射。角色消费档位：Owner 用场景 `ownerTier`，**Challenger 用场景 `challengerTier`（默认 senior）**，Expert 用 expert。**只读子派单 = 原生工具按 junior 档派发 + writable 为空**，不设专属角色。
3. **编排脚本模板**（skill references 提供，Lead 经 workflow 工具执行）：读映射 + dispatch-plan → 循环 {并行派发无依赖波次（`agent(prompt, modelByTier[tier])`，成员在 agent 内调 `tw deliver/review --key`）→ `tw dispatch-plan` 消费推进（`tw run` 只读查状态）} 直到 gate/awaiting-user 返回卡片。
4. **review 复杂拓扑模板**：八视角 Owner → 并行多 Challenger（`parallel`，按视角分组）→ Expert 裁决 → 门；重派轮在脚本内闭环（rework 波次由 dispatch-plan 顺序导出）。
5. skill 投递：`tw init` 安装到项目 `.dsh/skills/`（DSH filesystem provider 扫描该根）。
- **已知边界（如实记录）**：成员写边界仍是派单纪律 + deliver 校验 + 快照恢复（三层已实现）；编排层按派单沙箱待 Phase 3 调查插件 hook。

### Phase 2：成本投影与限额（建立在映射之上）

- `tw status --task <name>`：journal 的 dispatched 波次 × 映射权重 **纯推导**累计相对成本与"下一波预估"（P1：投影非账本，无新状态文件）；
- 编排脚本在下一波预估将越过 `automaticLimits` 时先出用户卡片（软预算门），不静默升级；
- `concurrencySoftLimit` 作为编排脚本 `parallel` 的并发上限参数。

### Phase 3：DSH 根制品绑定——**已实施**

- **唯一市场制品**：根 `package.json` 同时发布 Runtime、CLI、skill、`dsh/` host/client 与 bundle patch。早期 tgz 子包、重复 skill、子包 build/manifest/README、手工安装脚本和专属装载脚本已删除，仅由 Git 历史保留；
- **DSH 能力**：host 插件提供模型/effort 注入（二阶段切链后：⓪直接选择 + ①header 回读双通道，见 v3.3 条目）、skill 注册、tw 原生工具与全局 settings；client 提供真实模型/effort 徽标和插件配置卡。`tw` 工具直接执行同一根制品内的 `bin/tw.mjs`，不依赖 PATH 或第二包身份；
- **注入寻址（v2 评审后定稿）**：childId 主键（childCtx.agent.id 直查 modelHints——时序证伪了 seed 文本解析）+ agent-map 自动落盘（P4：零手动转录）；隔离性源码证实（每子代独立 session/agent/ctx）；
- **验收状态（功能矩阵 F-1..F-12）**：F-1..F-4/F-6/F-8..F-11 已由自动层验证（Cordis 装载层 + Runtime 功能矩阵 + 根制品宿主 boot 链 + 隔离 Web 实例）；**F-5/F-7/F-12（真实 LLM 注入、effort header、徽标最终位置与样式）仍待用户以带凭据的真实会话确认**（根 README 的 DSH 节）。
- **客户端启动回归修复（2026-08-25）**：实机刷新暴露 client 工厂误用 Node `(module, exports)` 形态，导致 `factory(require)` 返回 `undefined`；修正为直接返回 Cordis 插件导出，并移除把内建 `logger` 误声明为注入服务的第二层 pending blocker。新增工厂协议回归测试，隔离 web profile 已验证完整进入主界面且控制台零错误；
- **插件配置卡视觉回归修复（2026-08-25）**：实机确认 `settings.plugin.item` 只负责排列，带 client 的插件必须自己绘制卡片外壳；原实现直接渲染常开表单并使用原生 HTML/内联样式，未继承宿主视觉。现改为与 DSH 内建插件一致的默认折叠卡（折叠态为插件名与一行简述），展开后按宿主字号、间距、圆角与 `--dsw-alias-*` 主题 token 渲染字段和操作；回归测试覆盖折叠/展开、无内联样式、主题与字体继承，重新安装后的最终视觉仍待用户实机确认；
- **子代理模型徽标修复（2026-08-25）**：实机暴露席位不显示真实模型/effort。根因四项：RPC 漏解 `result.value`；动态插件抢占 `single` 模型席位且父会话 inject 返回 null 会使条目退席；只拉取一次导致运行中选择变化不刷新；addressed 子代理在部分宿主不开放 models RPC。修复为追加到相邻 `conversation.input.right`、inject 恒返对象、声明 connection 生命周期、运行状态切换刷新，并优先显示会话最新真实 requestConfig（RPC 仅兜底）；6 项 I4 行为测试覆盖工厂/释放、显示、父会话隔离、刷新与 RPC 真拒绝降级。UI 位置与样式仍待用户安装后实机过目；
- 剩余：npm 正式发布（本地 pack 已验证）；写边界平台 hook 不做（用户裁决：skill 规范承载，派单边界声明已落地）；
- **台账（2026-08-25 复盘，记录待批不实施）**：① runtime 引导缺口——writable 形状校验应前移到 run 派发时（目录粒度警告、kind 不在阶段合同当场拒绝），DISPATCH_INPUT_REQUIRED 提示补文件级语义；② 归档 manifest 应保留 deliver 的 paths/digest 明细（当前 completed 归档精简后 P1 重算不完全成立）；③ Lead 纪律拟固化进 skill：派单禁伪代码级注入、"已验证"断言逐条真验、归档重开后新成员核验自交；④ skill 装载故障：宿主 skill 工具对仓库内 team-work-v3 报 "loaded skill source must be a string"（平台侧或 skill 资源形态问题，待查）；⑤ 后台 continuable 子代死亡根因见下条（已修）。
- **DSH 用户卡片超时输入丢失（2026-08-31，宿主缺陷已确认/未修复）**：实机错误为 `Error: code run failed (timeout): wall-clock ceiling reached (600000ms)`。Lead 在 DSH 外层代码执行工具中 `await tools.ask_user_question(...)` 呈现人工门；用户等待计入 code run 的 10 分钟墙钟上限，超时后外层调用及其 continuation 被销毁，而界面卡片仍可能接受输入，导致晚到回答静默丢失。该上限不来自 Runtime；Runtime 本地复验表明 `awaiting-user` 持久静止且重复 `run` 返回同一 `decisionId`。DSH 根治：交互等待必须从 code run 墙钟计时中挂起并持久化 continuation，或让 `ask_user_question` 脱离 code run、以稳定 questionId 独立收件；提交须先持久化并确认，等待者已结束时自动转成新一轮用户消息，重复提交幂等，失效问题显式拒绝并保留原文。必须覆盖超过 600000ms 后提交、进程重启后提交、确认丢失后重试、问题失效四类宿主回归；仅延长 ceiling 不视为修复。team-work 立即绕行：skill 明确禁止在 stop=`awaiting-user` 时调用阻塞式问答工具，Lead 将 question/choices 写入普通最终消息并结束本轮，下一条普通用户消息到达后再执行 `tw decide`。本仓库无 DSH 内建问答工具的可执行 seam，只能增加 skill 文本守卫并以真实 DSH 验收。
- **注入致命 bug 修复（2026-08-25，实机铁证）**：inject.js selection 占位值 `{provider:null, model:null}` 违背宿主语义——installModelSelection 里 `selected === undefined` 才是不干预（继承默认），null 对象会把 variables.provider/model 覆写为 null → 子代 no provider/model 直接 turn error（两个后台子代无遗言死亡的根因；前台子代未登记 modelHints 未触发注入所以存活）。修复：占位改 undefined，hint 就绪才赋值完整对象；守护测试同步改判 undefined 语义。注意：此前"F-5 注入侧证"结论作废——当时 3 个前台子代正常恰因未注入。
- **tw 工具 render 契约崩溃修复（2026-08-25，实机两崩铁证）**：render 返回纯字符串违背宿主契约——commit 管线 result.content.some（dsh-tools:1294）对字符串抛 TypeError → unhandled → 宿主进程整体退出（调 tw/skill 工具即触发）。修正为 content 块数组 [{type:"text",text}]（官方 dsh-tool-bash:384 同形态实证）；补 render 契约守护测试。契约病根第五例：早先"平台事实"只验 schema/render 被调用，未验 render 返回形态。
- **effort=thinking 与首轮边界的组合缺陷（2026-08-25 实机实证）**：注入首轮必用默认模型（childId 不可预知边界），若默认模型为非 thinking 而 hint 带 reasoningEffort，其首轮 assistant 消息无 reasoning_content 写入会话历史 → 后续 thinking 请求被 DeepSeek 平台 400（reasoning_content must be passed back，INVALID_REQUEST）。实测证据：请求1 v4-pro 无 reasoning 块 → 请求2-4 flash/max 中 turn 尾部 400。宿主序列化器对无 reasoning 轮不发空字段（按规则回传）。处置选项：A 插件降级 effort（牺牲功能）；B 文档标注组合风险（最小）；C 平台侧序列化器实验空字段回传（根治在平台）。待用户裁决。
- **agent-map 自动回填实施（2026-08-26，方案 docs/tag-agent-auto-register-plan.md v2）**：交叉评审 F1-F8 全处置——pendingTags[标签]=key（runtime 派发落盘）+ 插件标签命中后 fire-and-forget 回填 mappings[key]=childId（任务作用域键，有界重试 3 次，幂等）；锁面统一（agent-map 改 agents.lock 与 persistTagHints/插件互斥）；续派卡 expectedAgentId 缺失显式提示；skill 规程统一标签格式并条件化保留 agent-map 兜底。136/136 绿。真机验证待用户重启后执行。
- **agents.json 任务级迁移实施（2026-08-26，方案 docs/agents-json-task-scope-plan.md，用户裁决硬切）——真机闭环**：实机四验全过——①任务级落盘（tasks/<任务>/agents.json 13:36 写入，项目级旧文件时间戳停 10:33 零再写）；②带 #任务名 标签子代首请求即注入（official/flash/max）；③零 agent-map 插件自动回填 mappings（key→childId）；④同标签两任务 mappings 各归各（残余窗口消灭实锤）。真机为 cp 同步版（市场 0.2.1-beta.3 落后于 HEAD，市场重发后覆盖）。
- **agents.json 任务级迁移实施（2026-08-26，方案 docs/agents-json-task-scope-plan.md，用户裁决硬切）**：注册表迁 .team-work/tasks/<任务>/agents.json（与 journal 同层，随任务归档）；标签形态 `阶段·角色[@包] · 简述 #任务名`（任务段殿后，# 定界三重防线：形态约束+目录存在性事实校验+简述不含 # 规范）；pendingTags 跨任务覆盖窗口根除（键空间任务作用域+同任务串行）；锁面简化为 task.lock；持久化原语不再项目级共享。139 pass/0 fail/1 skip（schemastery 环境预期跳过）。真机验证待已装包同步+重启。
- **注入寻址回归实施（2026-08-25，方案 v2 批准后）——真机闭环**：标签寻址主通道实机三验全过——①带规范标签子代（CR·owner · 简述）**首请求 header 即注入** deepseek-official/flash/max（旧行为首轮默认，二轮才注入）；②tagHints 落盘确认（RES·owner/CR·owner 键俱在）；③无标签回退三态正确（首轮默认→补读二轮注入）。cross-resume 幂等/续派 hint 更新/并发合并由单测覆盖（128/128）。剩余真机项（resume/续派/并发）风险低可后置。
- **注入寻址回归实施（2026-08-25，方案 docs/dsh-tag-injection-plan.md v2 批准后）**：标签寻址主通道——dispatched 落盘自动写 agents.json.tagHints（键=阶段缩写·角色[@包]，P4 零转录，项目级 owner 锁，实测 RES·owner 命中）；插件 contribution 同步段读 seed descriptor.label 首轮同步注入（三态回退全序：标签命中→锁死互斥 F-7 / 标签在 hint 缺→降级 childId 补读 / 无标签→现状）；首轮边界消灭，effort=thinking 历史污染 400 随之消除。6 项标签测试 + 126/126 全绿。实施修正一处：方案 v2 承诺的归档清理因标签键无任务身份不可精确实现，改语义为最近快照覆盖（§2.2 已同步修正）。E2E（真实子代首请求 header 注入）待真机。
- **注入修复补全（2026-08-25 二轮复核，94aa091 定性为部分修复）**：独立复核发现三处残留——① contribution 必须是同步函数（宿主 SetupRegistry.apply 把返回值直接存为 disposer、不 await；async contribution 同步段在首个 await 让出，install 晚于首请求）；② childId 首轮不可预知（agent-map 在 spawn 后调用，而 startContinuable 返回 ID 前首 prompt 已被接受）——首轮必为默认模型，靠自循环补读（500ms 间隔/120s 上限，命中即停）在 Lead 写入 hint 后的下轮请求生效；③ 测试曾用 await contribution() 掩盖同步契约——已改为不 await 直接断言同步效果 + 迟到写入用例。安装器解析改双通道（contribution 同步段 createRequire 直取——Node 22+ require(esm) 实测可行；apply 时异步预解析填缓存兜底旧 Node）。skill 注册名改 team-work，skill 注册补 source 字段。
- **注入残留闭环（2026-08-25 三轮代码审查修复）**：补齐 SetupRegistry disposer 契约（禁用、安装器缺失、异常均返回可安全释放函数）；cold-resume 对已存在 hint 同步首读，fresh 子代保留“首轮默认、补读命中后下一请求注入”的平台边界；插件改为 Cordis async apply 激活门槛，安装器解析完成后才注册 setup，消除 Node 18/20 首子代竞态；单次安装器解析设 5 秒上限，失败或超时后每 5 秒后台重试，恢复后新子代可注入，并在根制品显式声明直接使用的 dsh-agent peer；损坏 agents.json、权限错误、补读超时与安装器失败均记录分类原因及可执行恢复指引；skill E2E 改为严格断言 team-work。自动回归已覆盖上述契约，真实 LLM F-5/F-7/F-12 仍待实机确认。
- `e2eTemplate` 物化已实施（run 路由 → e2e 阶段 → 三包依赖链，E2E-B F-11 验证）。

## v1 Phase 0：规则冻结

状态：完成。

仓库已提供 `AGENTS.md`、本 Roadmap、Runtime 契约和约束测试，并只保留当前实现；旧 OMO/Claude Code 资产仅存在于拆分前的 Git 历史。后续 Agent 不依赖聊天历史或本地 memory 即可恢复方向。

## v1 Phase 1：Runtime 契约

状态：完成。

定义：

- `task.json`：身份、不可变 workflow pin、阶段、SPEC 状态、团队决策、权威 gates/evidence 和任务验收；
- `context.jsonl`：路径、类型、profile、优先级、摘要和必读标记；
- `work-items.json`：带 revision 的 document、Owner、attempt、产物、验证和验收，不包含成本或拓扑策略；
- `events.jsonl`：流转、门禁、恢复、派发和验收事件；
- `bindings/<platform>/<session-key>.json`：可重建的会话到 task-id 绑定；
- Workflow：阶段、合法边、门禁、团队评估点和恢复策略；
- Platform Profile：Agent 目录、原生工具映射、平台限制和增量指南路径；
- Project Config、session binding 与稳定 success/error response envelope；
- 活动任务解析与稳定 JSON 错误协议。

完成标准：schema 有正常和损坏 fixture；状态边可测试枚举；契约不包含平台私有字段。

## v1 Phase 2：Core Runtime MVP

状态：完成。

实现任务初始化、活动绑定、上下文索引和渲染、workflow 加载、门禁、原子阶段切换、通用 work-item、事件和审计恢复。提供 `task/context/flow/work/event/doctor` 命令族。

完成标准：

- 无 PlatformPlugin 也能运行；
- 并发写入不会静默覆盖，多活动任务不会猜测；
- 损坏状态可诊断，恢复保留原因和 blocker；
- 上下文只输出最小索引和路径；
- 写操作具有 dry-run 或等价检查路径。

## v1 Phase 3：Workflow 与 Team-work

状态：完成。

- Workflow 驱动十阶段任务流、上下文计划、solo/team 判断和 SPEC Skill 路由；
- 方案批准与最终验收默认使用 `required` 人工门禁，可按项目配置为 `optional|disabled`；
- Team-work 保留成本、拓扑、Owner/挑战者/Expert 协作、三轮自主收敛、有限人工续轮、汇报和评分能力；
- 两个 Skill 通过 CoreRuntime 记录状态，通过 Project Config/Profile 获取安装结果和平台增量信息。

完成标准：两者可独立 forward test；Team-work 可 standalone 从适配的实际研发阶段创建轻量任务；不解析平台原始配置或复制 Runtime 状态机。

## v1 Phase 4：OpenCode PlatformPlugin

状态：进行中。

打包 Workflow、Team-work、CoreRuntime、Junior/Senior/Expert Agent 和 OpenCode Plugin：

- 用户级安装时扫描模型并物化 Platform Profile，用 OpenCode 全局目录安装 Workflow、Team-work、Runtime 与 Plugin；Agent 在 OpenCode 启动时由用户配置动态注入；
- 首次项目调用时懒初始化 `.team-work/`，物化当前平台 Profile/指南并探测默认 OpenSpec；
- 通过 Plugin 的 session、message、tool 事件完成活动任务识别、上下文注入和生命周期记录；
- 复用原生 subagent child session 与 session 导航，不实现第二套 Agent 调度器；
- 所有受管 Team-work subagent 强制 background/non-blocking 派发；Lead 在显式同步点挂起一次 Plugin 工具调用，由 session 事件直接唤醒并收集结果，等待期间不得通过模型或定时状态轮询；
- 可选地从独立 `helper` 模型配置生成只读 explore/librarian 助手；受管成员通过原生后台 child session 并行检索，助手不成为团队成员或 Runtime work item；
- 使用稳定 task/work-item ID 关联 child session；同一 work item 跨轮次复用会话，Lead 只记录并转发成员与 Expert 结论；
- 跨会话恢复 Runtime 任务、制品与映射；只有失联、停止、换 Owner、职责变化或独立第二意见才新建 child session，并保留旧映射历史；
- 模型/provider/网关仍由 OpenCode 管理，PlatformPlugin 只解析用户 Agent 绑定并注入能力档位。

完成标准：可独立创建、恢复和完成团队任务；多模型 Agent 能正常调用工具；受管派发测试证明不会进入阻塞模式；Lead 与 subagent 获得不同的最小上下文；Plugin 失败不损坏状态或形成死门；卸载不删除项目数据。

已完成：最低版本校验、模型唯一解析、启动时动态 Agent model/effort 注入、独立 helper 模型与只读 explore/librarian 后台辅助链路、跨平台用户配置路径、版本化配置 Schema、用户级 Skill/Plugin 装配、可配置软启停、npm 安装器、项目懒初始化、安装清单、更新备份与回滚、安全卸载、doctor、原生 `promptAsync` child session、稳定 task/work-item 映射、事件驱动挂起与派发轮次级持久提示、深 Runtime `continue` 控制面、阶段重开轮次隔离、人工等待静止协议、最小上下文 Hook、OpenSpec 自动重探测与受管生命周期（活动 change、instructions、路径门禁、完成校验和最终归档）、平台事件审计、右侧 Team 会话与原生 session 跳转，以及网关失败—续派—成员失联的故障注入。侧栏只依赖 OpenCode 官方响应式 session state 重算同步文件快照，不自行创建定时器或订阅事件。

真实网关已完成 DeepSeek/Luna 文本、检索、修改、双 Junior 后台派发、跨进程续派，以及无 OMO 正式 code-review 团队闭环和最终人工验收。完整 Workflow、OpenSpec、网关错误与成员失联由平台无关 E2E、Adapter 集成和故障矩阵覆盖；当前待完成最新修复后新任务的人工门禁实测，详见问题台账。

## v1 Phase 5：Claude Code 与 OMO PlatformPlugin

状态：待开始。

- Claude Code：适配 Agent Teams、Agent/SendMessage/task、Hook 和分屏展示，但不改变通用 Workflow/Team-work。
- OMO：在 OpenCode Plugin 之上可选适配 `team_*`，把消息、重试和关闭增量规则限制在 PlatformPlugin 内。

完成标准：同一个任务可以由不同 CLI 继续，平台 ID 变化不影响任务身份和制品历史。

## v1 Phase 6：稳定性

状态：待开始。

覆盖进程中断、半写入、锁竞争、Hook 超时、网关错误和成员失联；完善 `doctor`、事件查询和团队状态视图，并用真实任务评估恢复率、误阻断率、上下文体积和成本。

完成标准：关键失败路径都有稳定错误码、恢复建议和自动测试，平台故障不会破坏 Core Runtime 数据。

## 暂不实施

N-to-N 消息总线、分布式调度、常驻 daemon、默认数据库、统一多 CLI UI，以及由评分自动触发返工或模型升级。只有真实使用证据证明必要时再加入路线。
