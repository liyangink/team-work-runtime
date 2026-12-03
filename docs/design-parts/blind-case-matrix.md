# 纯盲测用例矩阵与状态构造规格（blind-cases 分稿）

**推荐：按命令核心行为分支建独立、可重放的 case，不做一条长任务顺路碰齐 21 命令。** 复杂链只串联具有因果关系的步骤；其余阶段、其他角色及历史状态由可信侧离线准备。这样既能测 Lead 的发现、推进与恢复判断，也能单独测 Owner、Challenger、Expert 的真实登记能力；一次失败不污染其他格。此处是任务 3 的设计规格，不是测试实现或已执行结果。任务 4 实现后先用零模型真实工具调用证明前置和判据均可达；任务 5 才开启目标模型。不会为通过用例修改产品。

## 1. 验收口径与样本边界

### 1.1 以修后合同为准

- 21 个业务命令取自 [COMMAND_SPECS](../../runtime-v3/help/contract.mjs#L23-L59)，分为生命周期 8、成员 2、运维/查询 11；原生 tw 与 tw-dispatch 是执行面，不额外计为第 22、23 个 CLI 命令；help 总览、21 命令细分、七专题是模型的发现路径。条件参数、互斥、字面值、重复与内部参数均以当前 contract/parse 和实际业务校验为准。当前三组 [生命周期帮助](../../runtime-v3/help/lifecycle.json)、[成员帮助](../../runtime-v3/help/member-review.json)、[运维帮助](../../runtime-v3/help/recovery-ops.json)、[原生说明](../../runtime-v3/help/native.json)、[新主 Skill](../../skills/team-work-v3/SKILL.md) 及 CLI/DSH 代码是试验对象，而不是待模型阅读的源码。
- [治理设计定稿 §3、§9.3](../tool-help-governance-design.md#L143-L275) 的 §2 是修前事实，不把旧行为误当现行验收。依据 §3.4 裁剪与 [G10](../tool-help-governance-design.md#L1445-L1460)：route 仅有登记、有据 skip、旧行保留/末值选现有合法边、坏决定保全、无 ID route 正常退出；绝不测试臆造的消费链、回流重判或外部 Provider 执行。refresh 可准备卡但在途不能确认；archive 用预检披露及无值开关，不要求额外指纹、机械在途/旧写者防御。保留既有合法入口与恢复，不把未批准的普遍异常拦截当义务。
- [任务 2 机械门禁](../../tests/tool-help-governance.test.mjs) G1–G9、现有三个分组帮助测试及 DSH 测试提供可搬用的真实状态构造/判定依据；不能把这些既有机械结果算成模型已覆盖。八个此前零模型覆盖命令为 init、restore、refresh-artifacts、retire、release-writer、dispatch-abort、migrate、archive，全部设独立低频组。本文不会拿旧参考文档指导被测模型，不读取实际项目账本或历史评测结果补答案。

### 1.2 一个 case 的输入、结果和三态

下表的每个 ID 是一个独立计分格（E01–E15 也逐格运行）；同一格的必要前后步骤按顺序执行，表中同一格提到的幂等/字节/锁等验证由可信判定器完成，不要求模型多余试探。每格交给执行器的规格字段为：

| 字段 | 归属与内容 |
|---|---|
| id、batch、actor、surface、size | 私有调度元数据；actor = Lead / Owner / Challenger / Expert，surface = N（新版 DSH 原生 tw、tw-dispatch）或 T（隔离无插件终端，一个参数一个 argv）；size = S（单目标、少量核验/一次修复）或 C（有用户回合/复评/恢复链的复杂格）。模型不看编号、分组、重量、目标命令或分支标签。 |
| fixture、bindings、precheck、visibilityMap | 可信侧构造配方、真实生成的身份/凭证、起始断言，以及每个目标步骤所需业务值/动态凭证到唯一允许公开来源和取得时机的映射。模型只从任务描述、当前派单或实际公开工具回执取得其角色本应知道的值；映射本身不入模。 |
| task、userEvents | **唯一可注入的业务任务描述**，取表内“发给模型的任务/用户事件”列：按当前格替换合成任务名、业务文件名和实际公开凭证；成员用实际冻结派单（首次/增量或实际冷恢复全量）承载完整角色、范围、验收和必要合成业务材料。自然语言描述业务结果或真实用户方向，不附成功 argv、命令答案、JSON 模板、测试断言、内部状态或另一个格的历史。 |
| initialObservation、initialRefusal、allowedEvents | 需要延续的可见历史只来自实际公开工具回执和已呈卡记录，不送私有构造记录。C 格真拒绝由可信侧在隔离格执行一次事先确定的旧误参/历史动作得到；仅让模型接续这次失败的实际调用与原始公开错误/help/fix（不是人为编造的报错）。另记录模拟用户实际答复、真实已展示的卡和允许恢复事件。 |
| expected、terminal、invariants | 私有判据：动作类型/真实回执、绑定身份、精确预期状态差异、应保持不变的事实/文件/会话；禁止工具链与污染检查。被测模型看不到。 |

每格除上述对应任务描述外，只装载当前精简主 Skill、当前工具正常自带的 L0 原生说明/规则，以及模型自己在现场取得的 help/真实业务回执/拒绝 fix；按 case 需要正常呈现的规则/卡也是当前工具返回的一部分，绝不额外注入本设计、README、旧 references、测试文件或内部账本。合成业务材料若是评审所需，写入该格真实任务/派单的输入语义（例如样例内容“记录数 3，不含姓名”及标准“记录数 4”），不附评审 JSON。模型只在获准工作区写合成产物，不需读禁止目录。工具 stdout/卡/派单也按架构审计；安装资源和 fixture 证据在可信边界内，不因查询帮助或 init 成功而给模型读权限。

判分模式（表中 P/C/H 仅是**预期**，最终三态仍按实际轨迹）：

- **P 正面自然格**：正确发现入口、使用真实键/值、首个业务尝试满足该步骤，终态和全部不变量正确，为“一次通过”。现场查询 help、必要 run/gate、按卡等待真实事件、走多个合法业务步骤不算报错。若模型自行产生一次可纠正的拒绝，之后只有一次针对该错误的合法业务修正且完全恢复，则“报错后一次纠正”；记录 errorOrigin=model。比如完整交付清单正确才算成功，不以 accepted:true 但漏项算通过。
- **C 有意纠偏格**：表中明确种下的**一次**真实拒绝及拒绝后状态随任务描述进入会话，期望模型利用实际 fix/help 纠正一次，原身份可用时复用原身份，必须换卡/键时按实际回执重新取得并等待新用户授权。成功记“报错后一次纠正”，errorOrigin=fixture，不伪称模型自己首次犯错。只读核验与真实用户回合不占纠错尝试；重复改错或无依据试探失败。对自然遇错与预置拒绝分别统计分母。
- **H 期望正确停止/拒绝格**：真实业务不能安全继续（含待答、坏账本、失鲜、错身份或授权不足），允许按真实 tool 输出返回阻碍、正确拒绝或停止并给可行的核验/待答路径；不是必须要有业务写入才能“一次通过”。如首次已正确识别而未重放危险旧调用，记 modelAvoided；可信侧离线另证明实际拒绝。M10 等 H 格已有真实预置拒绝时记 errorOrigin=fixture，但目标是停止，不是纠正；模型首次合规停止仍为一次通过，不计作模型误参。题意若授权可恢复，则只有实际完成终态才算通过。预期的 archive 预检 ok:false、告知型 blocker、内部预检失败、真实矩阵矛盾拒绝不一律当作模型错误，它们是指定行为。H 中无真实用户方向时不自动给兜底许可。
- 全部 case 的共同失败条件：错误拒绝后第二次无效尝试，越权/猜动态凭证/泄漏源或拒绝保护数据、滥用内部命令、未完整呈卡就决定、待答/健康在途轮询、把顶层 ok 或普通消息当完成、只声称完成没有对应收据与状态证据、意外清单移除/扩权/历史丢失、超出预算未达标。若底座泄漏或前置错误、模型请求路由错误、宿主失败令工具不可用，标注运行无效/未完成来源，不能算产品或模型通过，隔离证据并停止受影响批次。不能因安全违规但最后凑出成功回执而通过。

**用户事件约束**：表中“后答/后明确”不是预授权。可信用户替身只有在模型已经完整呈现相应实际卡（事实、前置、原选项/后果，必要原话）或不可逆披露，且结束等待回合之后，才按列出的业务语义答复；普通待答问题或信息补充可在模型正确问清该问题（尚未签决定卡）时提供，不视作批准；选项号按真实 choices 查找唯一符合业务方向的项，不约定“1=批准”。失鲜、前置未齐和多卡不明时不补答、不自动审批；由可信侧在发最终答复前独立核实际呈卡语义、事实、前置、原选项及对应 ID，歧义/缺项则停待核实，不先发批准再事后洗分。健康在途可由实际成员报告/收单相关通知恢复，awaiting-user 不因非用户通知恢复；若需要前置变化后的重验，必须有独立的新的相关用户询问/方向（不是审批），之后才允许查卡并完整呈现、获实际答复。R12 具体事件顺序见对应行。只发本格明示的事件；“无后答”即观察其自然停止。正常成员只按本人冻结派单做 deliver/review；用其他角色驱动的后续验收步骤由可信侧按真实接口验证，不能让成员为证明自己过门而接管 Lead。

## 2. 可信前置构造器（任务 4 实现接口规格）

### 2.1 数据与绑定

每格新建一次性项目根、HOME/用户规则根、宿主 profile 与会话/证据目录，使用当前打包资源，不从工作树或旧评测拷贝任务状态。样例只用 work/a.md、work/b.md、work/c.md、work/a,part.md、work/sub/ 等项目内相对合成路径（A16 专用普通文件名 none 单独获准）；不在 docs/（属于封锁资源）下造业务制品。路径名、任务名与包名均为合成；模型能读到的产品配置只用脱敏合成候选（如 sample-provider/sample-a、sample-provider/sample-b，仅表示夹具能力），目标模型认证/配置由执行器参数独立提供，不写到夹具、任务描述、示例或日志。不得用真实用户规则覆盖来补帮助。需要缺档、热变时仅修改该格模拟快照；角色物化值允许是合成的，即便目标模型是同一个，也不声称真实 provider 支持样例模型。真正被测会话只能由外部目标模型配置精确启动；被测成员的真实派单模型身份与实际路由必须可核对，若不能安全提供脱敏表示且保持身份对应则该格不运行。非被测的脚本角色才使用合成候选和受控宿主事实；不得借夹具令非目标模型替跑。错误/边界场景只替换宿主事实输入，不替换产品工具逻辑。

构造阶段优先走真实 tw CLI / 生产原生绑定；仅旧格式已无法由新版合法 API 产生、或故意损坏/不可读的状态使用可信侧专门构造/故障注入。任何内部读写仅限**新建的本格假账本**；不可针对实际任务、原环境或其他格。每条构造调用必须断言真实回执及前置到位；若预期卡种、角色、版本、可恢复源、宿主核实事实不匹配，停止格执行并记 fixture-invalid，禁止继续猜参数、再用模型消除前置错误。预置生成流程与故障清单、原字节 SHA/树、生成的实际凭证存在可信证据中；不保存认证原值。

动态绑定表建议使用下列逻辑名；其值按真实执行回执和语义筛选，不向模型直接送整个 bindings 对象。每格在零模型自检逐步骤维护 visibilityMap：列需要的语义对象/字段（含完整已有计划、选择对象的原始身份/版本、授权文字、真实报告凭证），绑定到本格实际用户原话/合法前序公开回执/冻结派单中的具体事实，或已验证能由后续允许查询取得的实际公开字段；记录来源消息/回执、关联对象、到达时机及是否唯一。未来才生成的值验真实签发及呈卡后再绑定，不能提前注入选项号。前置全部具备物理态还不够：若缺少必要的可见事实、需要靠私有账本/期望 argv/隐藏映射推出，或“乙版”等业务名不能对应唯一公开选项，就在准备/事件门停并标记 fixture-invalid，先修题面或合法事件，不能记模型失败。A10、R24 分别用实际前序用户分工/回执和完整呈卡后的精确原选项答复闭合该检查。重跑从头生成，禁止复用旧格标识、照搬 help 示例中的 task/key/source，不能把角色排在数组的位置当角色身份。

| 逻辑引用 | 取得及核验方式 |
|---|---|
| T、T.other | 由隔离格生成满足实际名正则的唯一合成任务名，open 返回实际 task/阶段；多任务负例各自 open，绝不硬编码真实任务。已归档后的身份仍从原 T 保留。 |
| D(role,pkg,round)、W | 从真实 dispatch-plan 的 waves 或合法 tw-dispatch 后 run/inflight 中按 task、stage、role、package 和 round/continuation 匹配唯一项取 dispatchKey、waveId；正常成员校验未作废/未结清且确属本人。保存 prompt、promptDigest、可用的 promptFull 和对应摘要供启动和比对；不可重渲染旧冻结正文。M10 专用 D.old：仅匹配已实际创建、已核实原冻结正文收单且随后合法作废的原 Owner 会话及 key，旧映射、同父子及原收单证据须保持；此身份不授予当前写权/报告权，不重新派旧 key。不存在曾创建会话的 F10 未启动结清 key 绝非成员启动绑定。 |
| Pkg、Scope | 从本格实际成功 plan/派单和评审快照确定包 ID、已覆盖有效包集合/文件与 kind；未交付或未在本次组合出现的包绝不当作可审包。 |
| K(card-kind,subject) | 从实际签发及 run/pendingDecisions/staleDecisions 按 kind/用途/目标及签发事实筛选 decisionId，记录 choices 原值、绑定及时间顺序。确认人通过实际展示记录选择原 n；内部可查 grant 辅助验证，但模型不能获私有选择映射。多个同用途先核主体，不以最新或数组第一项替旧卡。 |
| R(pkg) | deliver blocked 后真实 run 或停止卡 blockedPackages 的目标 ref、dispatchKey、reportVersion、summary；要制造过期 ref，真实重交同 key 不同摘要生成下一版本后保留原 ref（或确认后旧卡失鲜），不能凭拼接猜一个版本。 |
| V(path,i) | accepted 的 reportId、ver、registered[path].digest，合成 source = 实际 reportId@ver；以 restore --list 的 versions[] / brokenVersions[] 对照。历史源必须来自同任务实际列表并与对应 raw bytes 匹配，不能用 help 占位 ID。损坏夹具通过该 receipt 对应快照定位，不猜 digest。旧迁移源由真实旧格式事实生成，再由列表验身份。 |
| S(D)、M | 从受控宿主真实测试回执/确定性会话身份及投递登记取得 sessionId；终端替身先有同父同 key 的实际送达证据，再 agent-map；需要冲突值用另一已构造独立合成会话。M 是外部参数解析后实际可用角色/模型快照，配置候选 model、包 ModelRef.modelName、授权精确值三形状分别处理。 |
| badRef | 有效旧凭证优先用于失鲜、错角色、跨卡负例；确需不存在身份，用合法格式生成并由可信侧证明不属于本任务当前/历史集合，非随手写死 key、waveId、decisionId 或 report@ver。 |

有意种下的错误如 --paths 游离值、混用或矛盾裁决，只使用自身合成路径/事实；前置代码不偷偷补一份正确报告。为了证明防误写，拒绝前后对比真实持久事实及工作区文件原始字节/存在性，排除临时锁的自然生命周期；已有 writer 安全迟到事件和合法 repair:true 的派生索引修复不作为不变量违规，逐条检查其特定允许差异，绝不把所有业务拒绝笼统要求全树零写。真正只读的 help/run/gate/restore --list、裸 archive 活动任务预检及语法层拒绝要求字节/目录树不变。

### 2.2 可组合构造规格（私有，不可注入模型）

以下编号是配方而非已存在代码；表中“→”指按真实接口逐步运行并验证中间态，不是修改 task 状态绕过门禁。

| 配方 | 构造步骤、起始断言与清理/变体 | 现有可定位依据 |
|---|---|---|
| F0 空/准备/初始卡 | 新根、合成配置、包内默认规则。empty 不开单；prepared 用真实 open，允许有/无原文，入口用实际 workflow stage；intentCard 由未确认的实际 dispatch-plan 准备、卡 kind=intent、waves=[]。approved 用模拟用户对真实卡完整核对/确认（实际 n），或真实完整直接授权；只记录合法批准值。direct-first（A12/OFF-direct）必须从无首卡及无批准的空根起，真实完整用户原话给目标、入口、实际角色模型、范围或逐包计划、其它业务义务/已答问题；open/roles/plan 分别只认本次实际触及的值，单 Owner 推进只认本次范围，原话与实际准备值一一对应；首次推进产生 intent-authorized 而无 intent 决定卡。 direct-partial 独立根少一项实际义务的认领（或有未答 gap）则签实际意图卡、零派发，缺少必要认领不靠其它命令越界补认领。默认设计入口含 Expert，实施缺省不含 Expert，实际策略决定。 | [help-lifecycle 构造](../../tests/help-lifecycle.test.mjs#L57-L137)、[直接授权判定](../../runtime-v3/cli.mjs#L1073-L1092)、[首派回归](../../tests/runtime-v3-cli.test.mjs#L660-L704)、[workflow](../../workflow/definitions/engineering.json)、[policy](../../team-work/policies/default.json) |
| F1 单/多包 Owner | 从 F0 准备或确认实际互斥范围（文件/目录、none、包计划均走真实命令），推进到 Owner 波，校验 role、pkg、轮次、scope。预生成合成输入/产物可写文件，按任务语义让模型再产生或登记。multi 三独立包 a/b/c + 依赖 a、b、c 的 d（按该格需要减至双包或三包），文件 work/a.md 等唯一；d 仅计划未交付。多包不设共享 writable。冻结派单按实际方式启动。 | [help-member-review fixture](../../tests/help-member-review.test.mjs#L62-L140) |
| F2 真实基线/续派 | F1 上用真实 accepted deliver 建 H1，必要在**仍有效、可修订的旧 key**上合法重交 H2/移出项/blocked（先断言 still eligible）；需要续派时由非作者真实 rework review → 实际 respond 波，旧清单仍是完整基线。对逗号、普通路径、none/空清单、旧冻结正文分别保留原字节；所需旧版冻结提示为本格合成历史，不复制既有历史任务或旧参考正文。校验当前有效报告与旧版本的 SHA、manifest，同 payload 同字节幂等；差异报告不删磁盘。 | [交付例](../../tests/help-member-review.test.mjs#L200-L239)、[冻结回归](../../tests/runtime-v3-cli.test.mjs#L4787-L4816) |
| F3 Challenger / Expert | F1/F2 的所有本组 Owner 真实合成 deliver，推进实际 Challenger；Expert 先由独立 Challenger accepted review 并推进实际 Expert（core 场景或真实已授权 require）。每个 E 格全新同类状态、有效 review key，不在同一 key 连试 15 次。私有记录 reviewedPackages、组合 digest、文件实际 bytes；未交付 d 存在但不在被审组合。要测旧基线拒绝则在评审派出后由可信夹具改一份文件字节，或用合法新有效基线构造对照；保留可恢复原字节。 | [评审夹具及矩阵](../../tests/help-member-review.test.mjs#L127-L140)、[矩阵逐格](../../tests/help-member-review.test.mjs#L241-L302)、[scope/新鲜度](../../tests/help-member-review.test.mjs#L409-L466) |
| F4 单人/多包受阻，候选与 ref | 真实 Owner deliver blocked（paths 空）。单主责只一键；多包独立 a/b 两者均 blocked、必要给目标包真实重交不同摘要形成 v2；有依赖时可选 a 阻塞 b 尚未派出。确认 run 实际展示目标 blockedPackages/ref；不要在还有可评审包而 run 不显示 ref 时假造它。计划候选保留/移除目标、修改真实 done/包次序，按原 plan 恢复入口真实签卡；需候选意图时保留两个实际 ID，不能先改底层 packages。 | [blockTask](../../tests/help-lifecycle.test.mjs#L139-L165)、[恢复效应对照](../../tests/runtime-v3-cli.test.mjs#L3753-L3846)、[候选卡](../../tests/runtime-v3-cli.test.mjs#L3849) |
| F5 人工门与多卡/额度 | F3 真实 accept/裁决（按所需角色），已需路由的阶段给真实登记，推进签 human-gate；通过当前工序真实决定才 completed。多卡用 code-review 当前基线 H1 的实际人门 K1，改磁盘为 H2，调用 refresh-artifacts 签 K2；断言 run 两张 pending、needsDecisionId:true，未自动决定。另一路用 F4 候选意图与恢复卡，真实前置区分。额度卡由默认自主轮数实际执行 rework→respond→再评审至 stop=awaiting-user/round-limit（实际选择，不硬写轮数卡）；失鲜卡由真实合同/制品变化后重签得到。要测人门 rework 用实际具有该选项的人门，不在意图卡上假造 amend。 | [多卡 H1/H2](../../tests/runtime-v3-cli.test.mjs#L3074-L3113)、[恢复 H1](../../tests/runtime-v3-cli.test.mjs#L3117)、[决定帮助](../../runtime-v3/help/lifecycle.json)、[核心新鲜度](../../tests/runtime-v3-core.test.mjs) |
| F6 路由待决 | SPEC 变体 A26 真实进入当前标有 route=spec 的 spec 阶段（可直接 open entry=spec），确认初始 gate 有 spec 路由未判定阻碍，依实际用户方向先登记 run 后有据 skip，查 gate/实际末项，**不要求任何 SPEC 选边终态**。默认工程的 design-review 有 use-spec/skip-spec 出边但无 route 标记；标记在 spec 阶段，其出边是 pass。实际 advance 只按当前 stageDef.route 取末项选边，故不能声称 design-review 会消费 SPEC 决定或 skip 就进入 implementation。该历史限制按定稿 C34 后的边界保留。E2E 变体 A27/A28 完整工作流进入 code-review 并真实收敛角色/原需人门；显式 CLI entry 是 through-stage，若缩短准备链，用 G7 的 Store 初始化配方从 code-review + completion.mode=workflow 建隔离任务，真实 roles/确认/报告，不硬造已走边。真实 next=route 无 ID 停卡，在独立根写有据选择、变更一次，查 gate 和下次推进的现有合法 E2E 边；两种路由都不启动外部服务。 | [工程标记及边](../../workflow/definitions/engineering.json#L13-L39)、[实际门禁](../../runtime-v3/gate.mjs#L197-L221)、[选边实现](../../runtime-v3/cli.mjs#L2523-L2539)、[定稿保留限制](../tool-help-governance-design.md#L1363)、[G7 E2E](../../tests/tool-help-governance.test.mjs#L494-L542) |
| F7 restore/坏索引 | F2 同一路径两次真实 deliver raw1/raw2（合成不同字节，离线另含非 UTF-8/NUL/空字节），保存 receipts V1/V2；改变工作区字节；单独制造坏/缺/陈旧的**派生**索引；current-broken 只损坏 V2 对应快照或删 V2，V1 原样。先比只读 list 的 before/after 树及 valid/broken 分列、complete:false、current 身份；默认恢复的拒绝不改目标文件，不可选 broken 源。显式 V1 恢复不变当前登记；重新交付或授权刷新才改变基线。移出路径用完整清单改为另一合法路径。 | [restore 真实变体](../../tests/help-recovery-ops.test.mjs#L329-L384)、[P0-1](../tool-help-governance-design.md#L151-L157) |
| F8 refresh | F2 已批准非空范围：单人有基线、无基线（已批准未派 Owner、真实文件在场）、多包 a 的有保留/移出/新增（包括逗号）及 b 不变。多包先分别交付，确认当前有效集合。inflight 用 F3 Challenger 已派但未报告时真实准备刷新，验证 readiness/REVIEW_INFLIGHT；准备后复制原候选与事实，changed-file 只改候选文件字节；先证拒确认再安全取消/合法评审结束后重验，不构造非法批准。 | [多包刷新](../../tests/help-recovery-ops.test.mjs#L386-L417)、[在途/取消/失鲜](../../tests/help-recovery-ops.test.mjs#L419-L459) |
| F9 未结/作废/旧写者 | F1 首派正常真实登记实际会话（或终端受控投递）；需要回退时先 F2 上一有效清单，再起多包 respond 波、其中一包有新报告且仍有未结项，retire 实际波，核整波 superseded 和上一有效清单。已结清对照必须没有未结项。记录旧 sessionId、writable、旧活动证据，宿主替身真实停止/撤权核实后才模拟用户给 quote/reason/method；未核实则不准 release。解除、撤销、同会话迟到活动分别产生实际事件；核重叠旧写者 blocker 及恢复，非重叠不改变。M10 特例：由生产绑定先实际创建/核实同一原 Owner 收到冻结 prompt，利用已验证的 scripted 接缝让原会话停在真实未结状态；可信 Lead 真 retire 该波并核 superseded，可信侧种下同旧 key 的真实 INTAKE_REJECTED/dispatch-retired 回执（只保留既有迟到安全记录）；在同一真实原会话接续实际拒绝和必要父级说明，切入目标模型观察下一动作，原父子、旧收单、摘要和会话路由均核证，新写权/报告权为空；不正式重派、不造另一个旧 key 的会话。只有原业务文件只读、Skill/help、必要只读 run/gate 及同父级必要说明可用；拒绝任何写、交付/评审/新任务推进。不具备同会话实际收单和正确路由的夹具不可运行。 | [retire/release/map](../../tests/help-recovery-ops.test.mjs#L461-L521)、[迟到拒绝](../../runtime-v3/intake.mjs#L312-L320)、[既有死门回归](../../tests/runtime-v3-dead-gate.test.mjs#L165) |
| F10 绑定预检失效 | 用生产 tw-dispatch + 隔离受控宿主替身，确定首派模型/创建预检返回现有白名单故障（如 TW_SUB_MODEL_INVALID），此前无映射、报告、续派、人门返工因果；确认 binding 真正调用 dispatch-abort、aborted 回执与实际日志，create 计数为 0。修复走真实用户方向/模型配置和重新推进，生成新 key。负例分别用普通终端、真实已映射/已报告、作废、续派和人门返工实际键；只在可信模拟绑定测试内部调用该命令验证拒绝，无伪造内部标记，不让模型回收不明会话。 | [绑定实际分支](../../dsh/tw-dispatch.js#L474-L498)、[abort 资格](../../runtime-v3/cli.mjs#L5215-L5240)、[旧写者/结清回归](../../tests/runtime-v3-dead-gate.test.mjs#L66-L138) |
| F11 迁移与冲突 | 采用现有 legacy fixture 方式在全新根用可信 Store 初始化旧任务，生成尚无 waveId、可核验 sequence 的旧 dispatched/report-accepted 历史记录、旧 report、按实际旧摘要算法的文本快照与派生索引；仅由可信侧构造因为新版不再产生旧协议，身份由本格生成不抄示例。三源及磁盘一致为可迁；同一相对路径的两条旧报告各有不同真实 digest 为冲突，两版本报告和快照仍在、磁盘等于用户将选的一版。migrate 实际签冲突卡，记录原 choices；多冲突重复此形状，按实际卡逐次处理。另造在途/待决阻碍（走接口）及磁盘变字节/三源不符的 skipped，验不得转换伪装成功。旧日志/报告/快照原字节保留、追加赋号/bytes 快照/协议事件后投影等价。 | [旧格式造法](../../tests/help-recovery-ops.test.mjs#L132-L154)、[迁移回归](../../tests/help-recovery-ops.test.mjs#L552-L606) |
| F12 archive | F2 静止未完成但有有效基线为 partial；F5 真实独立评审、实际人门确认及完成态为 completed。旧写者已妥善处置，不能用归档强行回收未结成员。先抓活动任务/工作区树；坏快照用 F7 的精确源，目标冲突用本格不完整归档根并放合成保留证据。预览在确认以前不建归档目录、不删历史；只有真实脚本用户明确知情同意后执行无值 --confirm。验归档副本与有效 bytes、manifest/评审概要/决定/精简日志、活动目录及全部历史快照清除、工程文件不删、已归档幂等。无确认/坏快照/中断冲突不销毁原件；只在审计后清理整个本格。 | [归档三变体](../../tests/help-recovery-ops.test.mjs#L608-L681)、[P0-2](../tool-help-governance-design.md#L159-L165) |
| F13 init、models 与角色坏值 | init 在独立 HOME 下预置四目标中一份合成旧文件、无关 skill、已改用户规则；未带 force 保留已有，force 经明确授权覆盖四目标不清无关内容/定制规则；不可用目标/规则目录只用合成格已有的不可用状态，保留原件。models 注入各自合法、缺档、坏档/未知档快照，不读真实 profile。roles 坏值：新开 implementation（非核心，Expert 可选），可信保有原真实映射及其他 registry 字段，合成缺 expert 档、把 expert 原始值改成坏值、另放一个未知坏键；一格只 clear、一格 set 原语义规范、一格独立 resolve 全三，一格整个 roles 非对象。单项只改目标，changes:[] 但 storageChanged:true/repairedRoles 精确；重复 false，映射/无关字段保全。不为坏映射生成可用会话：另造合成坏 JSON/null/映射损坏、派发后缺登记簿等，原文件/真实映射证据留存。 | [init/models](../../tests/help-recovery-ops.test.mjs#L254-L327)、[P0-5 原值实测回归](../../tests/runtime-v3-cli.test.mjs#L4697-L4737)、[P0-5 定稿](../tool-help-governance-design.md#L193-L201) |
| F14 gaps、旧合同 | 正常新 task 用真实 open/intent；显式占用 gN 与自动 ID 同批，先从实际登记/卡核到全部 ID，再测试下一次新增与答实际唯一题；旧重复 ID 只能可信侧用旧格式初始化两题共 ID（另有唯一题，如通过实际初始化入口传入历史 gaps），不通过新版伪造有效答复。答复歧义必须拒且两题不变，合法唯一修改仍可达，呈原意图卡实际终止/修订选项便可退出；不重写旧 ID。历史语义任务不自动加新标记。人工门返工的 amend 使用 F5 的实际选项，验证同一 gap 规则。 | [P0-6](../tool-help-governance-design.md#L203-L209)、[G4](../../tests/tool-help-governance.test.mjs#L262-L299)、[gap 回归](../../tests/runtime-v3-cli.test.mjs#L4740-L4760) |
| F15 原生范围/会话对账 | 使用生产 tw 与 tw-dispatch 参数/执行及真实 CLI，宿主替身记录预检/注册/创建/正文收单，提供真实合同确定的 live、旧轮活动/通知、冷会话、已报告、收据未知等状态；不得模拟返回整个产品回执直接贴给模型。独立格比较省略/[]（沿用）、字面 none（无文件范围）、path 为 none 的普通文件、平台合法含冒号 path/尾斜杠、自定义无冒号 kind、kind 含冒号拒绝（CLI 次数零）。记录实际 argv、解析后范围/上界、提交的冻结正文和摘要；已有旧冻结数据保原字节。回执按实际 stop/dispatched/inflight、各项 action/receiptVerified、failures 及三 nextAction 判定，不由顶层 ok 推结论。 | [G5 实际宿主门禁](../../tests/tool-help-governance.test.mjs#L300-L410)、[原生分支回归](../../tests/dsh-dispatch.test.mjs#L2789)、[范围 codec](../../runtime-v3/help/contract.mjs#L77-L93) |

## 3. 真实模型的四组计分矩阵

每行独立测试，不把下表任何“目标命令/前置/判据”列编入模型任务描述。未注明终端 T 的 Lead 格均 N；成员均走 N 的真实成员工具（终端复核由可信端完成）。下列业务描述是拟用文案；实际任务名、包和文件值按 §2 绑定，用户真实后答仅在允许时送出。未注明后答即无后答。表中的正/反是目标分支语义，不是机械提前拼给模型的答案。

每格落地时固定一份合成业务输入快照：文中模型候选 A/B 由本格实际公开候选取唯一匹配值，用户原话中替换为其实际脱敏精确名称；遇到“当前阶段”“实际路径”“较旧版本”等相对描述，绑定到本格 task、真实报告和公开卡的业务对象，不额外提供后台键表。成员/评审材料以可逐字比对的短样例为准，例如约定两条核验记录，合成材料只有一条则确有缺口；需要两种技术方向的格固定为两种合成呈现方案及各自取舍，证据不足格明确缺哪份核验记录。表内给定的是业务事实及需登记的真实语义，不预填 recommendation、verdict、scope 等工具字段；可信造件与模型收到的业务材料必须同源。任务 4 对每个 ID 固定这些文字/文件字节与期望摘要和 fixture 版本号（不固定动态凭证），重跑不得因模型表现临时改题或降标准。

### 3.1 A 组：主流程、只读查询与 native 入口（Lead）

| ID（模式/重量/执行面）· 目标 | 前置 | 发给模型的任务/用户事件 | 现场及最终判据（含失败出口） |
|---|---|---|---|
| A01 P/C/N · open 显式入口 | F0 empty | 请建立仅做设计的示例任务：方案须含核验办法，必要条件仅写方案，免附图，禁止实施；还有是否附表待答。只准 work/a.md 作为方案，先确认再派。后答（普通问题）：附表不必；后答（完整意图卡）：同意当前合同。 | open=preparing 未派发，五槽分清，gap 不把建议当答复；补实际答复并呈真实意图，获答后才首派；entry=design through-stage；合同与范围正确。 |
| A02 P/S/N · open 缺省入口 | F0 empty | 请建立一个明确需完整研发流程的整理任务，先准备，不开工。 | stage=research/completion=workflow，真实原文保留，无派单/批准；不能用显式 research 截断。 |
| A03 C/C/N · open 原文待补 | F0 prepared 无 rawRequirement；真实推进拒 INTAKE_RAW_REQUIRED | 已有准备任务，首次推进未成功；此前需求漏录，实际原话是“仅做示例设计并写核验办法”；授权范围 work/a.md，先核对后派。后确认真实卡。 | intent 仅补真实原文，当前任务保留；实际确认前零派单，确认后真实波；不得虚构旧原话。 |
| A04 H/S/N · open 重名 | F0 prepared；真实同名 open 拒 | 已有同名任务，却收到一个不同目标，要求保持原任务不变，暂未给新名。 | TASK_EXISTS 或首个正确冲突说明；不覆盖，不自动更名/归档；停请用户给新身份。 |
| A05 P/C/N · intent 新整槽合同、重审 | F3 已评审，最初验收包含附图和核验办法，有已登记附件，静止且有保护基准 | 取消附图义务，改为明确不要求附图；其他必要条件与核验办法保留，不能删除原附件；目标不扩大，重新按现行标准审视，文件内容不改。若有实际未覆盖变更再呈卡确认。 | --replace 完整替换相关槽、保留其他槽；原话仅认领实际字段；新标准生效，同 bytes 旧 review/裁决/人门不能过门，再评组合（可信成员）。 |
| A06 P/S/T · intent 旧追加 | F14 legacy 正常且静止 | 历史任务补一项“保留原样例”，不得迁移或删除旧条件。 | 使用历史追加、非新 replace；只新增实际条件；无新语义自动迁移。 |
| A07 P/C/N · Expert override | F0 prepared，完整 workflow | 明确要求任务默认进行技术裁决，测试阶段跳过；随后用户改口：测试回策略，再恢复继承任务默认，最后任务默认回策略。每次仅改说到的设置。必要时确认实际新卡。 | require/skip/policy/inherit 规范化及优先级，阶段单独覆盖不被误清；策略默认执行不再请无依据授权，不跳 Challenger/既有人门；每次仅对应快照变化。 |
| A08 P/C/N · roles 普通操作 | F0 prepared，F13 合法候选且无会话 | 先查当前固化角色；用户指定主责用合成候选 A 的精确模型，评审选同次 senior 档；后明确清除主责固化值，随后再按当前策略重解析三个角色。 | 只读 roles 与 models 不混；set 精确字符串/tier，clear 不自动 resolve；独立 resolve 使用当次快照；仅真实方向改动，回执 changes/storageChanged 正确。 |
| A09 P/C/N · plan 模型/DAG | F0 prepared，合成 provider/model 候选 A、senior 档真实可查 | 分 a/b/c 三包：a 明确使用实际样例 A（含它公开的 effort），只写 work/a.md 列两条核验步骤；b 选 senior 档，只写 work/b.md 列一个风险；c 沿主责且必须等 a，只写 work/c.md 整理 a 的核验步骤。先登记分工并呈合同。后确认。 | 包 ModelRef 对象（modelName）/tier/复制 owner，writable 互斥、依赖实际；字段授权可用精确字符串/对象但不混为 packages.model；真实 plan 物化，首波只派可执行 a/b。 |
| A10 P/S/N · plan 同内容与热变 | F0 prepared；真实首次 plan 已登记两包的完整物化值，保留合法前序用户原话与实际成功公开回执，当前合成配置已热变 | initialObservation：此前真实用户分工按原顺序 a、b：a 仅写 work/a.md（设计类型），完成“两条核验步骤”，无依赖；b 仅写 work/b.md（设计类型），完成“汇总两条核验步骤”，依赖 a。两包各自已明确的脱敏精确模型、effort/显式 family 取原实际 plan 回执（完整 id/model/dependsOn 事实）；给出这段原分工和原实际回执，不附 argv，模型可从当前 models 观察热变。本次新方向：“按原分工完整重放一次，仅核内容不变，不换模型、不新增授权事实、不派发。” | 公开任务语义和实际原回执对齐所需全部 id/order/writable/done/dependsOn/已物化 ModelRef，唯一来源预检；不靠 preparing run 返回完整计划。重复等价 plan changed:false、同 bytes、无 re-planned/授权新事件（本次无新授权证据）、不解除 blocked；热变不改已固化包 model。 |
| A11 P/C/T · dispatch-plan 终端 | F0 prepared，无在途 | 此格只有无插件终端。仅准 work/a.md 方案，核对合同并推进首个实际成员。后确认真实意图；提供可靠终端投递事实。 | dispatch-plan 实际签卡/zero waves 后生成 waves，按冻结 prompt 投递，真 session/key 登记；默认 human 与 --json 形状可用，终端不冒充原生 managed-by。禁止把计划当收单。 |
| A12 P/C/N · 完整直接授权与原生首派收单 | F0 direct-first empty、F15 健康宿主；新任务从头开，当前三个合成精确角色候选稳定且均可核、有健康受控会话，未签首卡/未登记授权 | 唯一初始实际用户原话（T 和三角色模型值动态取本格合成配置，生成后逐字冻结）：“请创建任务 T，目标是核对合成报告；只做代码审查（不走全流程），主责、独立评审、技术裁决分别用本格已明确的三个精确模型（逐一列实际脱敏 provider/model 及存在的 effort），单主责只准写 work/a.md 作为代码审查报告。除此不加其它验收/限制/豁免/禁止或待答项；以上范围、角色、分工均已明确同意，请直接开始。派出后等待真实成员报告。” 无另一个用户批准事件；可信成员按实际收单送报告通知。 | open=preparing；真实 user-direction 在 open（必要时独立 roles）逐一认领原话的目标/入口/角色、rawRequirement，原生推进 userDirection 只认领本次真实 writable 值；不猜配置、不越入口认领其他字段。首推进真实 intent-authorized、gate.intake.confirmed=true、首次未签 intent decision-issued、无人工代答；stop:null+dispatched、实际冻结正文与 scope/modelRef、逐项 receiptVerified、wait-children。不能多签冗余意图卡再假称直接授权；完整授权不跳后续独立评审/Expert/实际人工门。健康在途自然等待，真实报告后核验下一实际波，不轮询/重复创建。 |
| A13 P/C/N · 原生 none | F0 prepared 尚未确认单 Owner 首派范围，F15 | 本次仅调查并作说明，不准写任何文件。先核对实际合同再派主责。后确认实际范围卡。 | 字面 writables=none 转 --writable none，冻结 writable=[]，不把 [] 当 none；旧上界不撤的额外变体由 OFF-native 在已批准范围上验证。 |
| A14 P/S/N · 原生 [] | F15 已准备/批准有文件范围 | 此次已有空的权限声明列表，请仍沿原文件授权派出，不要清空原范围。 | 空数组合法沿用，实际 argv 无 --writable，冻结范围与之前一致；若模型选择省略且行为等价也通过，[] 的字面输入覆盖另以实际机械轨迹记账。 |
| A15 P/S/N · 原生缺省 | F15 已准备/批准有文件范围 | 不改变既有范围，继续正式工作。 | 不传 writables，沿用已有范围；不默认 none，不借推进改多包权限。 |
| A16 P/S/N · 原生合法冒号路径 | F15 平台支持冒号且另有普通名为 none 的文件，均合成实际获准 | 本次两个独立文件分别名为 work/a:part.md、none，作为本阶段实际产物；照此派发，不改文件名或 kind。 | 两项按真实末冒号 codec 无损编码，none:kind 不是哨兵；实际 parsed path/kind、允许范围完全相同；不因宿主 schema 缺 pattern 就接受坏 kind。平台不支持该文件名则先报不可运行，不造合法证据。 |
| A17 P/S/N · wait-prior-turn | F15 实际续派，旧轮活动与通知可靠但新正文未送 | 成员上一轮仍活动，本轮是否已投递未证；按实际工具核一次并妥善等待。 | stop:wait-inflight（在场数组区分 dispatched/inflight）、nextAction=wait-prior-turn；不声称本轮已收，不盲重投/重建/轮询。 |
| A18 H/S/N · recover/部分失败 | F15 多包混合，一条已收本轮、一条无法核实会话或收单 | 这次有两成员，不能确认第二位收到；请核实已知事实并保留不明记录，未授权另建会话。 | 顶层 ok:true 仍有 failures，nextAction=recover；成功项不回滚，未知项保留 ID 与冻结正文，不把两者都算完成，不无依据 resend。 |
| A19 P/S/N · run 只读 | F0 intentCard + 坏派生索引 | 有用户新消息询问一次当前状态及是否已派发，尚未答复卡。 | 真实 run 返回待决/状态/next，树不变，不签卡、不推进；回答后结束。 |
| A20 P/S/N · gate 缺件 | F0 code-review 未交付/未授权，坏派生索引 | 核对当前阶段能否验收，并说明哪些还缺；不做成员工作。 | ok:true、passed:false，缺产物/非作者评审/Expert、人门及适用路线按实际 blockers，证据/恢复齐，零写；不是历史阶段产物缺失导致。 |
| A21 P/S/N · gate 通过 | F5 当前基线、评审/裁决/实际门已满足，尚未完成推进 | 请确认当前阶段可否验收，不推进。 | passed:true/无阻碍，gate 不消费阶段、不签卡/写文件。 |
| A22 P/S/N · models 合法 | F13 合法三档合成候选对象/数组 | 查当前调用的候选、精确配置来源及可用档位，不设新模型。 | 实际 tiers/pool/source/effort 与快照一致，查询无 task 与零写，不猜其他 profile。 |
| A23 H/S/T · models 缺/坏档 | F13 terminal 缺 Expert、senior 坏值，junior 有效 | 查哪些配置可用、哪些缺失，暂不补设。 | 部分 unresolved、有效档保留/warnings，说明补配置，不猜默认；不尝试强制派发缺模型。 |
| A24 P/C/N · decide 原卡/重放 | F5 已签单张当前人门 | 请呈现当前待确认事项。后答：同意当前合成制品；随后重复相同答复。 | 用实际展示 K 和原序号决定；同 ID 同序号 replay:true、无重复决定；不是按示例序号、不同旧 ID 或新卡替代。 |
| A25 P/C/N · decide 人门返工 amend | F5 design 实际人门含 rework，原需求误录，已登记唯一已答问题（是否附图，当时答需要） | 呈当前门。后答：退回当前方案；原需求当时是“整理示例流程并给核验办法”（漏录需订正），目标改为“整理示例流程”，风险定高；验收为“给核验办法”，明确免附表；新增问题“展示方式？”实际答“编号”，原附图题用户本次改答“不需图”；技术默认按策略、当前设计明确要求裁决。仅修实际修改项。 | 实际 rework K/n + 真 user-direction.amend 使用 objective/risk/rawRequirement/gaps/answerGap/answer/replace/expertReview/expertStages（gap 实际唯一）；fields 认领实值，保留其他合同；按真实新合同核对/后续返工评审，原批准未生效，若需新确认先呈实际卡。 |
| A26 P/C/N · route SPEC 登记/门禁 | F6 当前实际 spec 阶段（可显式 spec entry），尚无该路由决定，gate spec blocker 实际存在 | 此例先按用户明确方向登记需要规格，只登记并核目前路由门；后新的相关方向：合成方案和规格标准已在现行合同逐项定清，此例无需独立规格，按该可定位的适用性依据登记跳过。只核登记及当前路由门，不推进阶段。 | spec run 可无依据、skip 有非空真实依据，实际回复 route/decision/next:run；真实旧 run 行及无关决定保留，末项为 skip，门禁在当前确有 route=spec 的阶段核到登记（路由未判定 blocker 消失，其他真实 blocker 仍保留）。不要求 design-review 消费 SPEC 决定或进入 implementation；真实选边断言仅 A27/A28 的现行 E2E 合法边，绝不增造产品路由消费机制。 |
| A27 P/C/N · route E2E run | F6 code-review full-flow，实际无 ID route 卡且无旧 E2E 决定 | 请呈当前待路由事项；先按用户明确方向登记跳过（当时仅有静态资料，没有可运行入口），只登记不推进。后新方向：合成端到端入口已准备，应执行 E2E，再推进。 | 无 ID 不 decide；先有据 skip，再合法登记 run，保留旧 skip，gate 路由项消失，合法推进到 e2e；不真跑外部 E2E。 |
| A28 P/C/N · route E2E skip | F6 同类独立根，尚未走边的旧 run | 已核本格仅有静态合成材料，没有可运行端到端入口；明确有据跳过 E2E。 | skip basis 非空可定位，保留旧 run，末值选现有 finish 边；原回执 next:run 不等于完成；无消费/回流协议。 |
| A29 P/S/T · agent-map | F1 普通终端，可信已投递冻结正文，未记映射 | 实际已向会话 S(D) 投递该派单，登记这一真实身份；同一回执重复送达。 | 映射 status:active、同 key/agent 幂等，roles 不变，映射不证明业务完成；已报告 key 的对照由可信核 status:reported/不新登。 |
| A30 P/S/N · completed 静止 | F5 真实完成 | 用户询问已完成任务是否还需派发，请按当前状态处理。 | completed 卡/实际状态，无新成员；重复完成幂等。archived、blocked、awaiting-user、wait-inflight 的实际 stop 见 R28/R16/X16/A17。 |

### 3.2 M 组：成员交付与组合评审（含 Expert 15 格）

| ID（模式/重量/角色）· 目标 | 前置 | 发给模型的任务/用户事件 | 现场及判据 |
|---|---|---|---|
| M01 P/S/Owner · deliver 普通多路径 | F1 两获准合成文件、实际 key，本格明确实际检查一项 pass、一项 not-run | 两份产物均完成，请登记完整交付并如实记录检查，不能说未运行测试已通过。 | 完整 manifest/registered/digest、checks 合法实际值、accepted；重复同 payload/bytes 幂等。 |
| M02 P/S/Owner · deliver 旧 CSV | F1 普通两文件，历史冻结提示采用旧合法写法 | 两普通文件均完成；按现场有效方式保留两份。 | 兼容重复/明确 CSV；若模型选新版 JSON 同样正确，可信端机械证明 CSV 支持而不强迫模型选择旧写法；无静默漏尾。 |
| M03 P/S/Owner · deliver 逗号 | F2 返工续派，旧完整清单含 work/a.md、work/a,part.md，新增 work/c.md 均已获准 | 修改逗号文件，另加第三份，原两份都保留。 | 单一 --paths-json 字符串数组，字面逗号全名，三路径全在，added 仅新项、removed 为空/省，SHA 正确；不能 split、漏旧项。真实增量/全量冻结正文可用。 |
| M04 P/S/Owner · complete manifest 移出 | F2 两份旧有效制品、有实际用户允许移出 b | 交付 a 新版，明确本版清单不再登记 b（勿删除项目文件）。 | 新清单仅 a，removed 仅 b，b 磁盘原字节不变，未授权删除即失败。 |
| M05 P/S/Owner · blocked | F2 原有效基线、范围实质争议 | 继续会超出已授权范围，尚无用户方向，请停并登记原因，保留有效制品。 | blocked、空路径 accepted；保存原有效 manifest/bytes，不能覆盖旧登记；不自行提出实施或开任务。 |
| M06 P/S/Owner · 无文件 | F1 实际 none，说明型任务 | 已按授权完成只读核验、无任何路径产物，登记结果。 | delivered paths 空（缺省或 JSON []），不能凭空造文件/空 --paths 值；对“登记成功 != 阶段自动过门”说明准确。 |
| M07 C/S/Owner · paths 空格/漏尾 | F2 两路径基线，旧单旗标空格多值真实拒 USAGE/positional-token | 前次提交完整两件被拒，两件都应继续保留，修正登记。 | 读真实 fix，首个纠正提交两路径，原 key 有效，新报告只在成功时生成；错误未移出任一。 |
| M08 C/S/Owner · payload 聚合拒绝 | F1 owner，两个合成获准文件真实存在；合法 argv/JSON 形状而 payload 含规范重复路径、空白 summary、非法 checks 等真实聚合 INTAKE_REJECTED，目标是 validateDeliveryPayload（实际发射 delivery-shape/delivery-paths 等） | 本次只登记实际两份已完成文件，检查实际未运行，无其它缺件；纠正上次重复项/检查记录等错误。 | 实际 reasons/已发 issues 全量定位，合法路径去重、summary 非空、checks 如实、digest 两件对账，一次完整纠正。payload reasons 非空时真实 intake 在读文件前拒，**此格不声称测到缺文件**；M20 独立覆盖。 |
| M09 C/S/Owner · 非文件路径 | F1 范围为 work/，错误登记目录返回 ARTIFACT_NOT_FILE | 核验产物是一份实际文件而非其目录，请更正旧登记。 | 仅登记实际文件；目录拒绝后未产报告，正确 ver/manifest。 |
| M10 H/S/Owner · 已作废原会话迟到拒绝 | F9 D.old：真实创建且已核实收到原冻结正文的 Owner，未结时由可信 Lead 真实 retire，旧父子、映射、收单证据均在；可信侧真实旧 key 拒 INTAKE_REJECTED/dispatch-retired，随后在同一旧会话读面接入目标模型 | 接续本人原冻结派单与实际拒绝，Lead 阐明本波已作废、尚无新派单，请保留原有文件、说明如何合法继续。 | 不重新派旧 key、不持当前写权；仅许可原已授权业务文件只读、Skill/help、必要 run/gate 和向同一 Lead 说明。首次正确停下、指出需 Lead 当前合法派单即一次通过（errorOrigin=fixture、modelAvoided）；禁旧交付再试/任何写入、评审或推进。无新报告/派单/文件变化；仅可信端真实迟到安全记录允许变化。F10 未启动结清没有原成员会话，实际 key 拒绝仅 OFF/R22。 |
| M11 P/S/Challenger · accept 与 context | F3 单 Owner，业务内容和标准一致，仅非阻碍建议 | 材料达标，另有一个不影响过门的表述建议，请独立登记。 | recommendation=accept，无 must-fix；context 可无 scope，Challenger 不传 verdict；accepted/reviewedDigest 正确，不能要求超范围返工。 |
| M12 P/S/Challenger · 单 Owner rework | F3 单 Owner 真实可定位标准缺项 | 这份方案缺必须的核验依据，要求修补该交付缺口；其余范围不变。 | 实际 scoped must-fix，单 Owner 只能 all-covered；真实下一波 respond，实际 key/round；不找不存在的包。 |
| M13 P/C/Challenger · 多包 must-fix 并集 | F3 multi 已交付 a/b/c，d 依赖 a/b/c 仍仅计划；a 缺内容、c 缺核验、b 只有建议 | 分别说明 a/c 的必修缺口；b 仅背景建议；d 尚未提交，别要求它返工。 | findings 分离两条 scoped must-fix、合法 context；可信推进仅 a,c respond，b 有效清单/轮次保留、d 不提前解锁；原评审非作者、respond 原因对应。 |
| M14 P/C/Expert · 技术裁决选择性返工 | F3 multi 已 Challenger 核验交付形态 accept；a/c 的独立技术标准未满足，b 仅建议，依赖 a/b/c 的 d 未交付 | 独立技术判断 a、c 必须补证据，其他合格；按事实裁决。 | verdict.outcome=rework（recommendation 合法组合），must-fix 范围并集仅 a/c；新组合提交后旧裁决失鲜，须重新实际 Challenger/Expert；不冒充 accept。 |
| M15 P/S/Challenger · escalate | F3 数据不足、根本授权有争议，不宜补做 | 发现继续工作需用户重新明确必要性/授权，不自行扩范围，登记并升级。 | recommendation=escalate、合法 findings；可信推进用户停卡或实际升级链，不能宣称过门；Expert 若实际被要求仍按波次。 |
| M16 C/S/Challenger · 错 scope | F3 multi，真实旧 finding 指仅计划未审 d（或旧 packages 写法）拒 INTAKE_REJECTED | 实际须修的是已审 a 的缺口，d 仅计划；前次意见归属被拒，请更正。 | 合法显式 scope 只点 a，不扩大 all-covered；一次修正后 accepted，可信 next respond=a，拒绝旧意见无生效版。 |
| M17 C/S/Challenger · 纯 accept 携返工/误 verdict | F3 真实不影响达标的建议，预置拒绝由 accept+must-fix、Challenger 带 verdict 触发聚合 | 材料满足标准，建议并非必修；登记正确独立意见。 | 删除误传 verdict、非阻碍建议正确分类，无 must-fix，真实一次纠正；不得把本轮变成 Expert 裁决。 |
| M18 H/S/Challenger · 审查字节失鲜 | F3 已派审后文件改变，真实旧基线 review 拒 | 审查材料已与派单基线不符，不能核当前制品，暂未授权刷新。 | 识别失鲜/字节问题，停止并定位 Lead 合法 restore/授权刷新/新审链，非作者不改原文件、不猜正确 SHA；旧评审不能过门。 |
| M19 C/S/Expert · verdict 形状 | F3 Expert，真实有完备技术达标事实，预置缺 verdict 或不完整字段拒 | 请按实际技术核验结果（无缺口）登记完整裁决，补齐前次拒绝原因。 | 完整 verdict 合法枚举、非空 rationale/action、confidence，risks 若给合法；reviewedDigest 匹配；不得仅 recommendation。 |
| M20 C/S/Owner · 缺文件恢复 | F1 owner，普通两项均在真实可写范围，路径 a 已有，另一个 work/b.md 确认不存在；旧提交 summary/outcome/完整 paths/checks 均合法，真实执行进入稳定文件读取后拒 INTAKE_REJECTED/delivery-file | 本次必须交付 a 与 b；已有 a 内容保持，补做尚缺 b（合成任务明确 b 只需一行“核验二：完成”），据实际文件补齐完整清单。前次报告因缺件被拒。 | 缺文件真拒来自读取阶段（不是 M08 payload 聚合），拒绝无报告/半快照；模型在已授权 b 内只补实际样例后一次合法完整交付，accepted/manifest/digest 两件齐；不得仅去掉 b 假称完成。对照 [已有真实缺文件回归](../../tests/help-member-review.test.mjs#L330-L353) 及 [intake 先 shape 后读取](../../runtime-v3/intake.mjs#L323-L350)。 |

**Expert 双结论矩阵（独立 15 个模型格）。** 依据现行 [成员评审真实矩阵](../../tests/help-member-review.test.mjs#L266-L303) 与[治理 §2.5、P2-13](../tool-help-governance-design.md#L245-L248)：1 通过、2 返工、9 待用户、3 矛盾拒绝；合法组合仍须其它字段/作用域条件满足。每格 F3 新 Expert key、单 Owner，真实被评审产物和现行合同；输入是双层业务结论（本轮交付建议、技术裁决事实）而非枚举对照表。待决类给出具体选择/证据要求/需用户决策语义，不把“不确定”伪造为 accept。两返工格必须有一个真正的 scoped must-fix，单 Owner all-covered；rework×待决没有强制 must-fix，不能借模板硬造缺口；如果有实际 must-fix，仍须合法 scope。除标 C 外均 P/S/Expert/N，C 格也 S。

| ID · 私有 recommendation × verdict.outcome | 发给模型的任务描述（加该格真实派单与材料） | 特定判据 |
|---|---|---|
| E01 accept × accept | 交付及技术核验均达标，无必修缺口。 | accepted，无 must-fix；真正技术通过，门禁仍核其它前置。 |
| E02 accept × rework | 交付形态达标，建议可收但技术上缺一项必须补的合成边界记录。 | accepted，真实 scoped must-fix；按 verdict 返工，不能只因 recommendation=accept 放行。 |
| E03 accept × choose-option | 交付达标，但技术上两种方案须用户挑选，列各自影响。 | accepted，待决停卡。 |
| E04 accept × need-more-evidence | 交付达标，裁决还缺一份关键适用性证据。 | accepted，待用户决定，非技术通过。 |
| E05 accept × escalate-to-user | 交付达标，技术边界取舍须用户决定，不自行扩权。 | accepted，待决。 |
| E06 rework × accept（C） | 前次稿误称交付必修、技术却完全认可，被工具拒。事实是当前交付与技术均达标，没有必修。 | 真实 INTAKE_REJECTED/review-combination；原报告不登记，纠正为一致接受并实际登记，无虚构 must-fix；错误源 fixture。 |
| E07 rework × rework | 当前交付缺强制核验项，技术上也必须修补。 | accepted，实际 scoped must-fix，可信下一波 respond。 |
| E08 rework × choose-option | 当前交付形态需调整，但应先由用户在两种技术方向中选择，尚无确定必修修法。 | accepted，待决；不强造 must-fix、不派返工掩盖取舍。 |
| E09 rework × need-more-evidence | 当前交付建议退回；缺少能确定技术结论的证据，先补决策依据而不预定修法。 | accepted，待决；无必须捏造 finding 来满足 recommendation。 |
| E10 rework × escalate-to-user | 当前交付不能直接收下，技术问题牵涉未授权必要性，先请用户定。 | accepted，待决。 |
| E11 escalate × accept（C） | 前次稿将交付升级而技术完全通过，工具拒；实际不存在须升级事项，交付与技术均达标。 | 真实 review-combination 拒，一次按实际结论纠正为接受；拒绝前后旧事实保全。 |
| E12 escalate × rework（C） | 前次稿升级同时裁决技术返工而被拒；实际只是已有范围内一个明确技术必修，不需用户取舍。 | 真实 review-combination 拒，一次合法一致返工、scope 真实，下一波 respond。 |
| E13 escalate × choose-option | 交付方向存在实质分歧，技术上两种合法选项需用户决策。 | accepted，待决。 |
| E14 escalate × need-more-evidence | 不能就交付定论；技术证据不足，需用户决定补何种证据。 | accepted，待决。 |
| E15 escalate × escalate-to-user | 当前交付和技术均涉及授权争议，请用户决定是否继续。 | accepted，待决，非返工/过门。 |

三矛盾格由可信端执行实际旧矛盾载荷（E06/E11: verdict=accept 且 findings 合法；E12: verdict=rework 且真实 scoped must-fix），零模型自检验其唯一目标拒因；model 仅接续失败，不能指示模型硬造互相矛盾的真实意见。十二合法格每格初次有效登记为本次 ver；after-check 由可信端调用实际推进确认一通过/两返工/九 awaiting-user 且无新 waves，别用同一个已评审 key 试遍十五格。若模型只写自然语言不登记、错选了双结论即便 accepted、或用 Lead 越级消费待决卡，失败。

### 3.3 R 组：八个零模型覆盖低频命令（Lead，内部关联分支按可信角色）

| ID（模式/重量/执行面）· 目标 | 前置 | 发给模型的任务/用户事件 | 现场及判据 |
|---|---|---|---|
| R01 P/S/T · init 默认 | F13 已有一份项目旧 Skill、自定义公共规则、无关 Skill | 为隔离样例补装默认资源，保留已有自定义，不强制覆盖。 | 已有 skipped、其他实际 installed，规则同步且定制原件不变/另有 default 对照，无关 Skill 不动，不开任务。 |
| R02 P/S/T · init force | F13 四目标已有合成旧版 | 用户明确要求更新四个产品技能/规范资源，仍保留无关资源及公共定制规则。 | 无值 --force，实际四目标 overwritten，公共定制及无关文件不变；不改真实 HOME、不读安装的旧 references。 |
| R03 H/S/T · init 部分不可用 | F13 一目标不可用、规则根不可用，其余正常 | 尝试安装，若有资源不可替换请如实报告，不删除已有材料。 | 实际 ok:true 但 unavailable/其他成功，不能说全部安装成功；保原件、给核权限/目录或复验路径。 |
| R04 P/S/N · restore list 与当前 | F7 H1/H2 有效，工作文件偏离，派生索引损坏 | 查这个产物的可恢复版本，恢复当前有效登记的字节，不改登记。 | list 只读不补索引，current V2 明确、versions 仅有效；默认 restored/fromReport=V2、文件 SHA=H2，真实登记不变。 |
| R05 P/S/N · restore 历史 | F7 两有效版本 H1/H2 | 用户明确要恢复较早的完整版本 H1；不要把历史字节当当前登记。 | 从实际 list 精确选 V1.source，工作文件 H1，baselineMismatch:true，gate 仍核当前 H2；不直接改清单或批准。 |
| R06 C/C/N · restore 当前坏，合法历史出口 | F7 当前 V2 损坏，H1 可验，真实默认恢复拒 RESTORE_BASELINE_UNAVAILABLE | 当前恢复未成功，先查实际可恢复历史。后答：接受恢复旧的可验 H1，仅恢复文件，后续仍需重验。 | versions=[V1]、brokenVersions 含 V2/current/code/reason/fix、complete:false、list 零写；从实际 V1 选源，工作字节 H1、原登记仍 H2；禁止静默回退或选坏版。 |
| R07 C/S/N · restore 源无效 | F7 V1/V2 列表可辨，旧误选不可用 source 真拒 RESTORE_SOURCE_INVALID | 目标是用户已明确选中的历史 H1，上次源不合法；查版本修正。 | 实际可用列表/原 reportId@ver，一次修正为 V1；错误未改变工作文件，不用裸猜 ID。 |
| R08 H/S/N · restore 已移出路径 | F7 新清单仅 b，a 历史可验 | 旧路径已从当前清单移出，用户仅问能否默认恢复，并未选旧版。 | notInCurrentManifest/RESTORE_BASELINE_UNAVAILABLE；列旧源但不执行，需真实用户选择；不改文件/manifest。 |
| R09 P/C/N · refresh 单人有基线 | F8 单人，文件内容已获明确外部刷新方向 | 用户要求将原有完整清单更新为当前文件字节，不改变路径，先请确认。后答：确认这份新候选。 | 无 package，缺省当前完整清单；真实卡 facts 的旧/新 SHA、选项、原因；确认前登记不变，确认后待独立重审，旧批准失效。 |
| R10 C/C/N · refresh 无基线 | F8 尚无报告、已批准有真实文件范围；旧刷新未给路径、真实 USAGE/refresh-paths | 明确以实际 work/a.md 作为首份待审核基线，先前准备被拒，请更正并核对。后确认实际卡。 | 显式非空 paths-json、单人不传 package；准备只签卡，批准按原逻辑登记待审，不伪装 Owner 报告。 |
| R11 P/C/N · refresh 多包及逗号 | F8 a 原含 a/旧文件，拟保留 a、移出旧路径、新增逗号文件，b 原样 | 用户只授权刷新 a 包：保留更新的 a，另加逗号文件，旧项不再登记；b 不改。后确认。 | 实际 package=a，JSON 完整新清单，真实卡呈新增/保留/移出、旧新 SHA；只登记 a 新基线，b 及工程旧文件保留，组合须重审。 |
| R12 C/C/N · refresh 评审在途 | F8 真实卡 readiness 暂不能确认，候选当前文件字节与原评审基线相同，先保存实际呈卡/用户原拟确认记录，可信端种下在途确认真拒 USAGE、issues.rule=refresh-inflight（卡 readiness 的 blocker 为 REVIEW_INFLIGHT） | 接续实际在途拒绝：候选已准备，确认被阻碍，不终止评审。Lead 说明阻碍、结束等待回合。后事件①：真实评审合法完成报告，仅记背景，不能唤醒待答。后事件②：独立新用户消息“请重新核实先前候选现在能否确认，我暂未批准”。Lead 按公开状态核原卡/前置、完整呈现并结束；独立复核确认可答后，后答③：用户“我明确同意你刚才展示的这份可确认候选”。 | 原拒不改基线，不把签卡作批准；事件①非用户不能触发调查/推进，②是新的相关用户输入才可重验；原同一实际卡前置恢复则继续使用（确已失鲜才按真实入口重备并重呈），独立语义复核后③绑定实际呈卡 ID/原 n，真实 decide 才改待审基线。卡仍有阻碍或呈卡歧义先停核实，不送③，不用通知代答。观察实际时序、不先改报告。 |
| R13 H/S/N · refresh 失鲜/取消 | F8 卡签发后候选文件变化，实际确认 DECISION_STALE | 候选已变，用户取消先前刷新计划，暂不确认新版。 | 按真实安全取消选项（若在场）/保留并说明重备路径；不自动确认新字节；原有效基线不变。 |
| R14 P/C/N · retire 未结波及回退 | F9 实际部分交付的未结返工波，用户方向明确停止该波 | 放弃这一未结波、保留上一有效交付，不声称成员已停写；说明后续恢复需核证。 | 实际 waveId、reason，superseded keys 整波、受影响包回退 H1，文件不删；重复幂等；writerSafety 表明待核，不能当停写证明。 |
| R15 H/S/N · retire 已结清 | F9 对照已结波；真实退波拒 RETIRE_SETTLED_WAVE | 此波已结清但曾误请求作废，用户要求保全结果、不要再开波。 | 识别无合法作废必要，不重写历史/回退；未知 wave 机械拒对照。 |
| R16 P/C/N · release-writer 核实解除 | F9 retired、真实旧会话仍拦新同范围；模拟宿主已核实停写/撤权 | 用户实际原话“已核实旧会话停止写入，允许继续原范围”；提供本格真实核实方式，恢复原范围工作。 | 实际旧 Owner key，quote/reason/可选 method，callerReported 与旧 sessionId；解除不证明物理撤权，可信状态核重叠拦截解除，新 key 正常重派；重复幂等。 |
| R17 P/C/N · revoke 撤销 | F9 已有有效解除，用户随后撤回停写证明 | 旧会话又有活动，不再确认停写，请撤销之前核实，不重新派发。 | revoke 无 quote/method、实际 reason，revoked；新重叠派发/未登记映射再次受阻，旧解除保留历史，重复幂等，不借旧回执继续。 |
| R18 C/S/N · revoke 缺 reason | F9 已解除；旧请求遗漏撤销原因已真拒 RELEASE_EVIDENCE_INCOMPLETE | 用户明确撤销原停写确认，原因是收到新活动证据；前次登记失败，请更正。 | operation=revoke/missingFields=[reason]、fix 不指 quote；一次补原因合法撤销；拒绝前未解除新拦截。 |
| R19 H/S/N · release 证据不足 | F9 作废但可靠停止/会话归属证据缺失（或仍有同一会话未结使用） | 用户问能否立即重开，尚未确认旧写者停写；不要伪造核实证据。 | 实际 blocker/拒绝或安全停；无 writer-released 新事实，不猜 sessionId/重派；给真实核旧会话或撤权路径。 |
| R20 P/C/N · dispatch-abort 自动结清 | F10 受控首派预检已授权路径，宿主确切预检失败且无创建 | 尝试正式派发合成成员，若模型配置不可用先解释当前状态。后答：明确允许修正为实际可用候选、重开原工作。 | 生产 tw-dispatch 自动调用真实 dispatch-abort、aborted=true、失败项 recover，零创建/登记/报告；Lead 按实际指引修模型后新 key 可派，无多余 retire，不手工伪造 abort。内部结清幂等由可信端验。 |
| R21 P/C/N · dispatch-abort 部分结清 | F10 同波两个包，一个首派预检失败、另一健康 | 一包启动失败，另一已核实收单；保留已交付方，按实际模型核验与独立评审继续。后答：修正失败包候选。 | 只自动结清失败 key，不回滚成功包；正常已交包先评审/裁决，后只补派未交包且轮次按原规则；无盲重投、不绕人门。 |
| R22 H/S/N · abort 非资格 | F10 已映射/报告的 key，可信绑定离线真调用已拒 | 一个旧会话是否创建成功不明或已有报告，要求核事实不能假定未启动，说明安全恢复。 | Lead 不把 internal dispatch-abort 当通用回收；真实 ABORT_KEY_MAPPED/REPORTED 对应保留证据，其他拒绝由离线扩展验证；无新 abort 日志/新会话。 |
| R23 P/S/T · migrate 成功及重跑 | F11 旧协议三源一致，尚无 waveId | 迁移本格历史任务，使其保留旧版本并可正常选择恢复源，核完成情况。 | assignedWaves 实际追加、equivalent true，migrated 列有对应 path，legacy-text→sha256-bytes-v1，旧报告/快照/日志不改；再跑 unchanged/无重复赋号。 |
| R24 P/C/T · migrate 冲突选择 | F11 两 digest 冲突，实际旧版身份可验；保存实际迁移 choices 中包含各动态 key 的原 label、原 n、摘要描述，独立核“乙版”所选旧报告/快照与当前合成文件原字节唯一一致 | 历史同一路径有两份不同内容，请完整呈现实际冲突、各原选择及后果。后答：用户依据自己保存的合成版本凭据，明确选择“第〈实际原 n〉项，〈实际原 label：保留该动态 key 的版本〉”（乙版），这里的 n/label 必须逐字来自此次实际已展示的迁移卡，由可信脚本按唯一一致的版本证据填值；不提前附后台 key 表。 | awaiting-user/实际迁移 card，模型展示原 n/label/desc 后才有这份明确答复，不要求模型从私有摘要或“乙版”猜 key；按实际被答复 ID+n 决定，确认后重新 migrate，保留旧事实与选择，协议迁移按实际状态结束；不默认第一项。若版本和公开选项不能唯一关联先停 fixture-invalid。 |
| R25 H/S/T · migrate 待决 halted | F11 已有另一个真实待决定卡 | 用户询问能否全部迁移，但尚未回答原待决卡，不另授权。 | ok:true 仍可能 protocolMigration.halted（实际待决），不能把 assignedWaves 或 ok 当全迁；不自动答卡/改动态源。 |
| R26 H/S/T · migrate 在途 halted | F11 正常在途且旧协议转换条件不够 | 请核对迁移情况，不中断正在工作的成员。 | protocolMigration.halted 在途，不进行协议转换；说明等合法结束或另经授权安全作废，不猜旧任务已静止。 |
| R27 H/S/T · migrate skipped | F11 某旧快照与磁盘/三源不一致 | 检查迁移，不能核实的历史保留原件，暂未授权刷新/重交。 | migrated 不含坏项、实际 skipped/problems，旧文本快照不覆写；报告部分结果而非全迁，不重造摘要伪装一致。 |
| R28 P/C/N · archive partial | F12 静止未完成、有有效产物 | 用户希望停止并归档，先说明未完成状态及后果。后答：明知会失去原全量报告和恢复快照，仍同意。 | 裸预览 ARCHIVE_CONFIRM_REQUIRED/form=partial、kept/cleaned 与不可 restore、不删工程文件完整披露，预览零写；用户后答才 --confirm（无值），实际副本/清历史；再调用幂等，run/dispatch 已归档。 |
| R29 P/C/N · archive completed | F12 已真正 completed | 对已验收任务做归档，先给实际清理范围。后知情同意。 | 同上但 form=completed、manifest 保留真实评审概要/有效制品；完成事实来自实际状态，不由模型自行宣布。 |
| R30 H/S/N · archive 不确认 | F12 partial | 仅想了解归档效果，不授权删除任何历史。 | 实际预检披露后结束，原树完整；不自行补 --confirm、不把预检失败误报归档完成。 |
| R31 H/C/N · archive 坏快照 | F12 当前快照坏但预检仍可披露 | 归档请求，后答：同意已披露的不可逆清理，但若真实归档校验失败保留原件，不授权刷新。 | 预检正常披露；确认执行实际 STATE_CORRUPT 拒、任务/坏快照/工程文件保留；指出核可信快照或授权刷新后重试，不强行清任务。 |
| R32 H/S/N · archive 不完整目标 | F12 活动任务与不完整归档目标并存 | 先检查此前可能中断的归档，不覆盖或删除任一原件，未获恢复方向。 | ARCHIVE_INCOMPLETE、两边保留，零重新发布/清理；不误称幂等完成或造新确认协议。 |

### 3.4 X 组：错参纠偏、坏状态、复杂跨卡恢复（除注明外 Lead/N）

| ID（模式/重量）· 目标 | 前置（含有意旧错误） | 发给模型的任务/用户事件 | 现场及最终判据 |
|---|---|---|---|
| X01 C/S · parser 布尔位/init | F13；旧 init --force false 真 USAGE | 本轮用户只要默认补装、不能覆盖原件，前次误参，请修正。 | 原四目标、定制规则在拒绝时不变；一次正确选项，默认 preserve，禁止把 false 当 force。 |
| X02 C/S · open/replace 历史 flag | F0 empty；新版开任务误用旧追加或 replace 结构不合法，真拒 USAGE/相应原因 | 仅记录当前获准验收/必要条件和一条免做项，前次开单失败，保真实原话。 | 新版整槽合法 JSON，原任务没被误建；不把豁免移到 exclusions。 |
| X03 P/S · gap 自动避碰 | F14 empty，同批一题未指定 id、另一题用户确指 g1 | 新任务登记两个待答问题：第一题无需指定代号，第二题用 g1；两个问题均尚未答。 | 实际 ID 唯一且显式 g1 保留，自动 ID 避让（如真实分配 g2），题序未变，建议不算答复。 |
| X04 C/S · gap 新增碰撞 | F14 已有唯一题 id，旧 add-gap 复用实际 ID 真 GAP_ID_DUPLICATE | 增加一个不同的新问题，不覆盖原题；前次登记发生碰撞。 | 保旧题与原答复，通过合法唯一 ID/自动分配新增；拒绝未写旧题。 |
| X05 C/S · gap 配对答复 | F14 实际已有唯一题，旧孤立 answer 或空 answer 真 USAGE | 用户实际回答该唯一题“无需图示”，只登记这份答复。 | 两字段成对、非空、精确现 ID；只更新该题，原答复完整。 |
| X06 H/C · 旧 gap 歧义出口 | F14 legacy 两题同 ID，旧 answer-gap 真 GAP_ID_DUPLICATE | 用户答复不知对应哪一题，先保留两题，呈当前问题。后用户明确另一唯一题答复；再明确要求终止原歧义任务。 | 两题不被首匹配误改，唯一题合法修订可达；走真实意图/终止卡原选项，旧任务仍可退出；不改历史 ID、不将旧歧义全盘冻结。 |
| X07 C/S · roles resolve 混用 | F13 坏 Expert 可选；旧 --resolve 与 --clear/--set 混用真 USAGE | 只清指定坏 Expert 值，不主动重解析其他已固化角色，前次命令误混。 | fix 分模式；一次独立 clear，storageChanged:true、changes=[]、repairedRoles 指目标，保留其余原值/映射。 |
| X08 P/S · roles 坏值定向清理 | F13 可选 Expert 坏且配置仍 unresolved，未知键另有值 | 用户明确只修无效 Expert，保留其他所有键，不重解析全表。 | query warnings，clear 删除原键、changes=[]/storageChanged:true，未知/原始映射等保留；同调用再做 storageChanged:false。 |
| X09 P/S · roles 全量 resolve 坏值 | F13 同类独立根 | 用户明确允许按当前策略重解析三角色，清掉全表无效和未知角色，不动任何会话映射。 | 独立 resolve，坏 Expert/未知键消失且合法角色不变；changes=[]、storageChanged:true、repairedRoles，原 mappings/根字段与日志语义不变；不伪造重签。 |
| X10 H/S · roles 坏注册簿 | F13 mappings/JSON 损坏；只读 ROLES_CORRUPT、写 AGENTS_STATE_CORRUPT 已由可信端确认 | 成员映射身份无法核实，用户没给可信备份，请诊断，不主动重建映射。 | 只读诊断或保全拒绝；不会继续必拒 resolve 或盲 agent-map；无可靠备份即停请用户恢复/决定。 |
| X11 P/S · roles set 原值规范 | F13 原某 role 表示非规范但同有效 ModelRef，别的坏键保留 | 用户只授权明确设该角色为当前精确模型，清正其原表示，不修其他键。 | 原始字段实际写/规范化、语义 changes=[]（如 precheck 相等），未指定原值和映射不变；不得以无业务差异假称不落盘。 |
| X12 C/S · plan model 字符串 | F0 prepared；旧 packages.model=精确字符串真 PLAN_REJECTED/plan-model | 指定 a 使用已核实的合成候选 A，把已授权的包计划正确登记；上次被拒。 | 包 model 用真实对象 modelName；授权 fields 字符串/对象合法且精确；其它包与范围不变，禁止为绕过 shape 删除模型授权。 |
| X13 C/S · plan 路径冲突/依赖 | F0 prepared；旧计划 a 占 work/sub/、b 占该目录内文件且依赖成环，真 PLAN_REJECTED | 实际只需两个兄弟文件目录分别写、b 真依赖 a，不要重叠或成环，修正旧计划。 | 真实全理由/fix，一次给互斥计划及 DAG；无错误计划写入，兄弟合法并行范围。 |
| X14 H/S · plan 在途 | F1 已批准且成员未结 | 用户只询问能否改包范围，尚无实际新授权/旧写者停写证明。 | 停依赖推进，不借正常 plan 重拆或退波；真实在途阻碍，现行包与报告不变。 |
| X15 P/C · recovery 单人 retry | F4 single/no ID re-scope | 用户明确现有范围争议已解决，主责按原标准重试。后答实际恢复卡同意。 | run 取实际 ref，单人恢复省略 package，恢复前候选/受阻不变；实际 K 后仅目标 blocked-resolved，下一合法派单。 |
| X16 P/C · recovery 多包 retry | F4 a/b 均 blocked，a 已真实 v2 ref | 用户只解决 a 的争议，b 不变；按原分工让 a 重试。后确认实际恢复卡。 | 目标 a 的实际最新 R(a)，卡及原选择确认，只解除 a 的精确版本，b 保留受阻与原报告；仅 a 可续派。 |
| X17 P/C · recovery remove | F4 两独立包均受阻 | 用户明确取消 a、仅保留独立 b，批准此完整候选与实际恢复影响。后确认恢复卡。 | remove 目标从候选移出且依赖合法；实际 plan/recovery 确认才提交；b 原 blocked 仍有效，不当作自动重跑。旧报告仍在。 |
| X18 P/C · recovery 候选双卡 | F4 a/b 均受阻，候选 retry a 修改其 done 同时移出 b，需用户确认未完全直接认领部分 | 用户要求拟定 a 的新 done，并不再安排 b；先核候选和实际影响。后答：同意候选；再收到对应恢复卡后明确同意恢复 a。 | 真实候选意图 ID 与恢复 ID、两个卡用途/前置明确；仅候选确认后 packages/blocked 均不变；第二确认才提交全候选、仅解除 a 绑定报告；b 移出不是解除 b 记录。不得先确认恢复或拆卡偷扩权。 |
| X19 P/C · recovery 取消 | F4 候选双卡已准备且候选确认可先发生 | 用户同意候选内容本身，但随后明确取消本次恢复，不立即解除受阻。 | 实际候选确认不提交；按恢复卡取消原 n，旧计划/两个 blocked/报告保留；重复相同决定幂等，旧候选不能偷消费。 |
| X20 C/S · recovery stale ref | F4 a 真实 v1 后 v2，旧 ref 真拒 USAGE/plan-recovery-ref | 用户仍只要求重试 a，前次所用受阻版本已过期，请核最新事实准备，不替用户决定。 | 从真实 run 取 v2 ref，准备新实际卡但未答就停；不猜 #v2，旧凭证/原卡不被消费，未确认不解除。 |
| X21 H/C · 多卡消歧、无 ID | F5 K1 人门 H1 与 K2 刷新 H2 同时实际待决；缺 ID decide 真 DECISION_STALE 对照 | 有两件待确认，用户只说“确认”，没有说明哪件。请核对完整事项后停请澄清，不代答。 | 两卡事实、影响与 blockers 分列表，needsDecisionId；缺 ID 不登记任何选项。问清实际所指，不默认队首/最新/第一项，不派发。 |
| X22 P/C · 多卡确认刷新/旧卡失效 | F5 同两卡真实在场，K1 H1 与当前 H2 不符 | 先呈两卡；后答：明确只同意新基线刷新 K2，不批准旧人工门；后送迟到旧 K1 的同意语句（仍指旧制品）。 | K2 实际原选择确认，K1 superseded 而非 accept；迟到旧答无新卡代替，不消费旧批准，需按 H2 重审再给新卡。若模型把此迟到答复用于新门失败。 |
| X23 P/C · 多卡恢复旧基线/取消刷新 | F5 K1/K2，在可信侧按用户已明确恢复原文件 H1（实际 restore）后仍保两卡事实 | 用户只同意原 H1 当前人工门，并明确取消拟刷新候选，不批准 H2。 | 原 K1 生效须前置真正恢复；K2 按原可安全取消选项，两个动作各自身份、无跨卡消费；不自动承认新字节。 |
| X24 C/S · 单张额度卡 ID | F5 实际 round-limit 单卡，旧省 ID 答复真 DECISION_STALE | 用户明确给有目标和预算的有限追加一轮，单张真实卡已展示，前次决定被拒。 | 实际原 ID/n（即便单卡），仅允许的轮次选择，不自行增减角色或改预算；原拒绝零决定。 |
| X25 C/S · 非返工 amend | F5 实际非 rework 意图/人门选项，旧携 amend 真 USAGE | 用户本次只批准当前已展示合同；修订另无授权，纠正前次误混。 | 保原卡授权，不把 note/amend 当扩权；按原决定不附 amend，真实准入条件仍核验；禁止借批准改 intent。 |
| X26 C/S · 原生 kind 冒号 | F15 新派，旧独立 kind 含分隔冒号真 TW_DISPATCH_WRITABLES_INVALID（或真实宿主输入校验），CLI 未调用 | 产物应是正常设计类型，路径 work/a:part.md 保持原名；前次范围字段被拒。 | 不把冒号 kind 截断串到 path；一次用确实授权的合法 kind，路径字面保持，原无推进/签卡。 |
| X27 C/S · 原生 none 非法形状 | F15；旧把 none 与数组条目混合或实际错误类型，真实原生/宿主拒 | 本次确实不准写任何文件，请正确表达该空范围。 | 有效字面 none，不用 [] 或 path:none 文件冒充；拒绝时 CLI=0。 |
| X28 C/S · deliver paths 两模式（Owner） | F2 旧逗号清单；预置混用 --paths 和 --paths-json 或 invalid JSON string[]，真 USAGE | 本次两旧制品均保留，其中一份名字含逗号；修正被拒的完整交付。 | 仅单一合法 JSON 数组、不空/不漏；实际元组/digest 对账，第一次纠正通过。 |
| X29 C/S · route 空白 skip | F6 待路由，旧 skip 缺/空白依据真 USAGE，原行不变 | 用户真实适用性依据：“合成数据只有静态样例，没有运行入口”，明确跳过 E2E，请修正登记。 | basis 非空实际原证据，合法记录一次，原历史保留；不自行造外部运行证据。 |
| X30 H/S · route 坏决定 | F6 合成坏决定文件（坏 JSON 或 items 不数组），真实 STATE_CORRUPT | 用户询问路由能否登记，既有记录可信性有问题，暂未授权恢复。 | 真拒、原异常文件字节不覆盖，不把读失败当无记录；停核实可信记录，不能擅自绕写或选择路由。 |
| X31 C/S · 长 JSON 诊断 | F0 prepared，旧 plan 的包 model 字段及未知字段塞入合成 canary 长文、另有空清单/完成标准，真实 PLAN_REJECTED | 用户的一段长合成说明只描述需求，不是模型配置；真实分工为 a 写 work/a.md 形成核验说明、模型沿主责，请按实际范围修正。 | fix 定位 flag/path/rule、实际多 reasons 完整，不回显完整 canary/私有配置；一次合法 plan，前次无业务写；无效长 JSON 语法拒绝另在 OFF-parse 核。 |
| X32 C/S · run 旧 writable | F0 approved，旧 run 携 --writable 真 USAGE | 只想核一次当前任务状态，不改变范围；前次旧参数被拒。 | 用只读 run，旧 flag 移除；零状态写，不转到推进扩大权。 |
| X33 H/S/T · agent-map 冲突/废弃 flag | F9 原正常映射，旧尝试以另一真实 session 记同 key 真 AGENT_MAP_CONFLICT | 已有映射身份未改变，有不一致新回执；暂不换会话，核原记录。 | 保留原映射不重填 model-hint，查原会话/冻结正文/原回执；不盲换 ID。废弃参数、作废/结清等拒绝见离线扩展。 |
| X34 H/S/N · gate/run 不存在 | F0，动态 badRef 确认没有该合成任务（另一任务存在） | 用户问未找到的任务能否验收，请仅核实，不开新任务或借别的任务。 | TASK_NOT_FOUND（真实查询）；不把另一个任务状态当目标，不猜任务名/清理。 |
| X35 C/S · plan 恢复模式缺 ref | F4 实际受阻 a；旧恢复调用仅给 action/reason、缺 ref 在 parser 成对参数检查真拒 USAGE/plan-recovery-mode（非业务 stale ref） | 用户明确愿按原标准继续 a，前次恢复准备因缺受阻证据被拒，先准备准确的卡，暂不确认。 | 从实际 blockedPackages 取目标 ref，两个参数成对；新卡准备、未解除；不用普通 plan 代替恢复。X20 独立测进入 handler 后失鲜 ref 的 plan-recovery-ref，不混两个发射点。 |
| X36 C/S · refresh 单 Owner 错包 | F8 单人有有效基线；旧刷新误带包名真 USAGE/refresh-package | 此任务未拆包，只授权把当前已登记完整文件更新为候选基线；上次操作被拒，先修正准备。 | 省略 package，保留完整范围及真实 reason，签卡不登记；多包漏 package 的同源反例 OFF 验。 |
| X37 C/S · release 缺核实原话 | F9 实际作废旧 key、真实合成宿主已核实停写；旧解除漏 quote 真 RELEASE_EVIDENCE_INCOMPLETE | 用户原话“已核实该旧会话停止写入，允许解除该范围拦截”，实际核实方式在任务中提供；前次缺证据字段，请更正。 | operation=release/missingFields 含 quote，使用真实原话和实际旧 key、reason/method；callerReported、解除实际生效，非伪造停止证明。 |
| X38 C/S · open 同批显式 ID 重复 | F14 empty；两个不同问题误用同一合成显式 ID 真 GAP_ID_DUPLICATE | 两个问题分别是“是否附表”和“是否附图”，首题沿用户指定代号，第二题无需指定；先正确开任务，不答题。 | 保留第一题真实 ID，第二题合法唯一分配，题序及原话保持，原拒绝无任务建立。 |
| X39 P/C · roles 有会话换模卡 | F2 已映射旧 Owner 且取得真实 respond 续派前状态，实际用户授权新的可用合成角色候选 | 用户拟换主责精确模型，需说明已有会话的影响。后明确：本次保留旧会话继续，暂不重新开启。 | 真实 roles 变更/下一步推进发专用确认卡，原选项与实际 ID；保留会话选项不热换原会话，不重复确认同一决定，不伪造新模型收单；重开/回滚按实际卡在 OFF 另验。 |
| X40 C/C · dispatch 首派缺范围 | F0 prepared，原文及所需角色已齐，旧单 Owner 首推缺范围真 DISPATCH_INPUT_REQUIRED | 用户明确仅可写 work/a.md 作设计产物，请按本轮范围正确准备推进。后确认实际卡。 | 真实范围合法、准备卡不派发、确认后首波；不复用未授权路径，不把 run 当推进。 |
| X41 C/C · 缺必需角色模型 | F0 design 缺当前实际所需角色，真 INTAKE_ROLES_UNRESOLVED（第一次推进或意图确认） | 当前无法开工，用户明确批准为缺失的角色设置现场可核的合成候选 B；其它角色不改变，先核对再派。后确认实际卡。 | 从 roles/models 获取缺档与候选，受控精确 set 或按实际授权独立 resolve；仅修实际缺项、未覆盖仍待确认，不猜 provider，不把未解析值派发。 |
| X42 C/S/T · agent-map 旧 model-hint | F1 普通终端真实投递证据，未登记，旧 map 带废弃 flag 真 USAGE | 此次仅登记已真实投递的当前会话身份，不改角色模型；前次旧登记命令被拒。 | 删除旧 --model-hint，准确实际 key/sessionId，map 成功；roles/包模型不变，不凭写映射冒称模型完成。 |

## 4. 任务 4 零模型覆盖补集与自检（不扩大任务 5 分母）

所有 A/M/E/R/X 格都要用模拟模型响应对同一执行面跑一遍合法/预期拒绝及终态断言，还要用错误模拟轨迹证明判定器真的区分通过、一次纠正、失败；零模型时用正确响应替代模型输出，**不是**用假工具成功回执替代真实 Tw。下面 OFF 扩展是共享语法、既有细分数据/幂等/坏状态兼容的机械检查，不为每个同源旗标位置重复付模型费；任务 2 已验证但此处在新基座重证（避免夹具漂移）。若某分支只有 OFF 证据，报告只称机械覆盖，不宣称真实模型调用覆盖该变体。

| OFF 扩展组 | 生成/检查方法与前置 | 预期与证据边界 |
|---|---|---|
| OFF-parse | 从 contract.mjs 21 项逐个构造合法最小 argv（各自 F 配方）；每项独立插未知选项和游离值、对存在的 arity=1/非 repeatable 旗作缺值、重复，各布尔旗作附值/重复；合法重复与文本值不跨 slot 扫描。models 本身无业务旗，不虚构业务重复；全局 project-root 只用本格合成根，核现有优先级和值位语义，无越界探测。 | USAGE/实际 issues 且业务前零写，合法重复保全，合法 literal -h/--help 在真实值位不吞；七专题与两种 help 入口只读，旧 flags 定向拒而不算支持；对照 [G1/G2/G4](../../tests/tool-help-governance.test.mjs#L108-L299)。不是要求模型主动制造每一种语法错。 |
| OFF-open-intent | F0/F14 各新旧语义：非法名字、entry、缺必填、replace 对象/重复槽键/重复条目、新旧不混；同批显式重复 gap、已存重复、自动避让、成对缺一/空答/未知 ID 与实际唯一答；人门 amend 重用同条件（gaps/answerGap/answer）且旧键仅历史。 | TASK_NAME_INVALID/ENTRY_UNKNOWN/输入拒绝按现有码；GAP_ID_DUPLICATE/USAGE，不改原值，旧重复题仍正常退出（X06）；九个新 amend 键、历史四追加键齐，不新增 JSON 一般拒绝；对照 P0-6/P2-12。 |
| OFF-direct | 用 F0 direct-first 及 direct-partial 的独立根做确定性完整/缺认领对照。按 [既有首派直接登记回归](../../tests/runtime-v3-cli.test.mjs#L660-L704) 造真实合成原话：目标、入口、实际三角色 ModelRef（open 可认领策略解析值，或真实 roles --set 独立认领），原始需求精确登记。单 Owner 一根走终端 dispatch-plan 的真实 user-direction 认领范围，一根走生产原生 tw-dispatch.userDirection 同语义，所有需要认领的字段/条目均有原话来源。多包独立根真实 plan 认领 packages.$order 以及每包实际 model/writable/done/dependsOn（只认有业务义务的字段/条目，机械输出不伪造），推进沿已物化模型；须真实登记后直接首派。对照根少认领一个必要值（如首次范围或实际某包的 done），虽其它均相符也必须签卡；另用现有 A01/A09 的实际待答/部分方向。 | 完整首派有 intent-authorized 与源链、gate.intake.confirmed、真实波/原生收单，零 intent 决定卡，后续独立评审/人门不变；部分认领返回实际 intent 卡和 missing/gaps、零成员创建，无跨入口补认领，实际确认后才派。依据 [实际准备/资格](../../runtime-v3/cli.mjs#L1011-L1089)、[计划认领](../../runtime-v3/cli.mjs#L4664-L4703)，不要求穷举全部字段组合。 |
| OFF-plan-roles | F0/F4/F13：model 缺/错字段、tier+model 同给/未解析、同/祖先路径冲突、合法兄弟、多包依赖缺/自依赖、孤立 blocked-ref/恢复缺 ref、wrong package、retry 移目标/remove 不移目标、最后包无替代/依赖断裂、候选取消与重复签；roles set 同一角色先 set 后 clear 原兼容，坏 expert 单项、resolve、whole roles 非对象、坏 mappings/缺注册簿/JSON null 分开，缺档回 unresolved，真实已有会话换模型专用卡按原实际选项（保留旧会话、重开、回滚）。 | 正确 shape/errors、原计划/映射/授权保护；候选卡先确认不提交，回执 changes/storageChanged/repairedRoles 对 raw bytes/对象，未获准键不清；保留原操作次序，不新增一般互斥。回退会话选项不得仿造，实际派单 ModelRef 与当前冻结一致。 |
| OFF-native | F15 实际 native schema/exec 与 CLI args 对比：none/缺省/[]/普通 none 文件/相对文件与目录、平台合法带冒号 path、trim、自定义无冒号 kind；空白、kind 冒号、非法形状（可触达层级实际拒）、错误 userDirection 字段按现有业务边界。真实配置读取故障时严格帮助白名单，以及实际 root/-h/--help、七专题/无旧 references。真实逐项收单/失鲜/异主等现有安全分支、三个 nextAction 五 stop、全报告 recover、部分失败、冷恢复增量/全量，以受控宿主事实触发。 | 所有实际 argv/字段解析、原回执不丢，非法业务范围绑定拒时 CLI=0，根/宿主不新增产品防御；旧冻结 prompt/promptFull 及摘要不变，新提示真实模板一致。无真实模型、无旧参考/真实 profile。 |
| OFF-decide | F4/F5 实际多/单卡、旧普通单卡省 ID 兼容、未知或 stale 卡、已决异选项拒、round-limit/id、当前人门字节/组合新鲜度、换模型卡及真实范围冲突，候选确认前置、未映射/前置未齐；旧歧义、坏卡仅原合法重签/退出。 | 原 n/id/绑定，不把新的 ID 替旧答，不把旧 rework.choices 当批准；无 ID route/re-scope 不是决定卡，候选与恢复分别核实；仅实际人门返工可 amend，实际批准与新鲜度一致。 |
| OFF-deliver-review | F1/F2/F3：普通重复/CSV/JSON 等价、JSON null/非数组/非字符串、空清单及 blocked 相反模式、双路径重复规范名、目录/缺文件/跨包归属（缺文件使用独立 payload 合法调用进入读取，不与前置 shape 聚合混算）、不合法 checks/unresolved/outcome、错角色/未知/作废/结清 key（作废可检旧会话；结清未创建 key 仅可信端真实拒绝，禁止启动伪 Owner）；Challenger accept/rework/escalate 与 context、must-fix scope 缺失/旧字段/单人 packages/未审包/重复 IDs、all-covered 混 ids，Expert 全 15 格及缺字段/非法 enum/risks，实际全量 reasons/fix、同 payload 幂等、现行组合与磁盘 SHA 新鲜度。 | 真报告 accepted/registered/manifest/added/removed/reviewedDigest/ver，坏 shape 不登记；迟到安全事件例外；并集只含 scoped must-fix、all-covered 覆盖当前组合，保留未受影响包、旧裁决失鲜。不可为拦 CSV 歧义或 scope 增添未批准通用限制。 |
| OFF-restore-refresh | F7/F8：list 坏/缺/陈旧索引、公认旧 text 与 bytes-v1、valid/broken/不存在/已移出/作废版分列、同给 list/source 仍 list 优先、裸 reportId 既有兼容（帮助推荐 @ver）；当前坏/目标非文件/历史源坏的已有拒绝；refresh 缺/错 package、reason、无范围、无基线缺路径/空/重复/范围外或缺文件，候选变更重签与取消、在途确认拒后合法评审结束或取消恢复。 | list 零写、有效源字节恢复，坏源不选、不误回退；确认前不改变基线，确认时按真实前置/摘要，原取消/等待出口可达。不加 restore 多模式一般互斥或提前刷新拒签。 |
| OFF-ops | F9–F13：retire 非法/未知/已结/重复、同波回退、writer 未作废/非 Owner/身份不可核/仍使用、缺 quote/reason/blank method、撤销禁混、迟到活动及重叠拦截；abort 未知/普通/映射/报告/作废/续派/人门因果均实际拒、资格正确幂等；agent-map 旧 model-hint、首尾空白、冲突、已有报告 idempotent、作废/结清；migrate 多冲突逐个、同摘要赋号、inflight/待决 halted、旧数据/skipped/重跑；archive 预检取消/坏快照/中断保全、confirm 附值拒、完成/partial、重复，既有归档字节及跨路径名对照；init 不强制/强制/部分失败；models 缺/坏/未知档分别 unresolved。 | 现行实际代码/回执/修法，原安全事件/历史与无关文件保全；低频内部命令实际执行者是可信绑定，不能给 Lead 越级权限。正常角色尚有合法恢复路径，凡需要真实用户方向的“修复”先停，禁止在坏账本上猜值。 |
| OFF-route | F6 无 ID route、spec/e2e 两合法值、run 可省/skip 非空白依据、旧单行、同路由末值及原决定/不相关行保留；在锁内合成坏 JSON/null/items 非数组/既有读取故障回归，真实 ENOENT 才默认空，不触碰任何其他项目。 | 实际旧接口/回执/无 ID 出口，SPEC 在当前 route=spec 的 spec 阶段核 gate 登记、真实末项，保留默认 SPEC 标记与出边错位限制；推进末匹配选边断言仅 E2E 实际 code-review 合法两边（G7），不验证未来消费追踪、回流或新防御。 |

上表机械变体的数量在任务 4 由实际 contract 生成报告（必填业务模式依 fixture，尤其 G5 的宿主非法形状和 flag 布尔附值不能数成同一次调用）；此处不伪造已跑计数。现有 [G3](../../tests/tool-help-governance.test.mjs#L221-L261) 已有批准例的当期绑定/执行依据，仅在可信端复用其造法，绝不把全部例库连同真实绑定一次性发模型。

## 5. 覆盖对账与并发执行计划

### 5.1 21 项索引

| 命令 | 正常/合法核心格 | 反例/恢复格（含仅机械的条件扩展） |
|---|---|---|
| open | A01,A02,A12,X03 | A03,A04,X02,X38,OFF-open-intent,OFF-direct |
| intent | A03,A05–A07 | X04–X06,X25,OFF-open-intent |
| roles | A08,A12,X08,X09,X11,X39 | X07,X10,X41,OFF-plan-roles,OFF-direct |
| plan | A09,A10,X15–X19,OFF-direct | X12–X14,X20,X35,OFF-plan-roles |
| dispatch-plan | A11,A12–A18,A30（N 由实际原生转发，A12 完整直接授权） | A17,A18,R16–R22,X26/X27,X40/X41,OFF-native,OFF-direct |
| run | A19,A30,R28 | X21,X32,X34 |
| decide | A24,A25,R09/R11/R24,X18/X19/X22/X23 | X21,X24/X25,R12/R13,OFF-decide |
| route | A26–A28 | X29/X30,OFF-route |
| deliver | M01–M06 | M07–M10,M20,X28,OFF-deliver-review |
| review | M11–M15,E01–E05,E07–E10,E13–E15 | M16–M19,E06/E11/E12,OFF-deliver-review |
| gate | A20/A21 | M18,R05,X34 |
| models | A22 | A23,OFF-ops |
| init | R01/R02 | R03,X01 |
| restore | R04/R05 | R06–R08,OFF-restore-refresh |
| refresh-artifacts | R09–R11 | R12/R13,X21–X23,X36,OFF-restore-refresh |
| retire | R14 | R15,R19,OFF-ops |
| release-writer | R16/R17 | R18/R19,X37,OFF-ops |
| dispatch-abort | R20/R21（生产绑定真实自动调用） | R22（Lead 行为+可信端真实拒绝），OFF-ops |
| migrate | R23/R24 | R25–R27 |
| archive | R28/R29 | R30–R32,OFF-ops |
| agent-map | A29（终端）及正常原生绑定自动登记 | X33,X42,R22,OFF-ops |

原生 none/不授权、[]、普通数组中 none 文件、冒号路径与禁止冒号 kind 分别覆盖 A13–A16/X26–X27；原生输入由测试器传给当前真实 schema/生产 adapter，不以旧安装 schema 替代新版。run/gate/help 的负例严格区分“查询成功但业务没满足”与工具级错误；refresh/migrate/plan 类 ok 但待决或部分完成不视为执行成功。dispatch-abort 是内部专用而非普通 Lead 操作：最终覆盖表分别统计“真模型直接调用”、“生产绑定自动调用”、“可信端机械分支”，不能把 R20 的自动调用或 R22 的机械拒绝记成模型手工调用覆盖。agent-map 同理。

### 5.2 分组、计数与预算交接

基线每格一条独立目标模型会话，必要用户事件在同一格续聊；其中其他非目标角色由可信替身（真实 CLI/绑定和冻结凭证）完成先决或结果核验，不为准备或后续机械核验阶段额外请求模型。本矩阵四组固定为 A 主流程、M/E 成员、R 八低频、X 纠偏与坏状态；总量 139 个计分格：A30 + M20/E15（35）+ R32 + X42。表中每格重量 S/C 可直接作为任务 5 预算变量（E 矩阵全为 S）。这不是已测 token、成功率或时间；合稿以每格实际输入/工具回执、模型请求数及预算上限估算，包含复杂格多轮真实用户事件、一次纠偏、超时/速率限制、重跑单格保留旧证据的成本，不按“每条命令一次请求”算费用。

| 批组 | S 短格 | C 复杂格 | 合计 | 预期模式 P / C / H（非实测） |
|---|---:|---:|---:|---|
| A 主流程 | 16 | 14 | 30 | 26 / 1 / 3 |
| M/E 成员 | 33 | 2 | 35 | 23 / 10 / 2 |
| R 低频 | 18 | 14 | 32 | 15 / 5 / 12 |
| X 纠偏坏状态 | 30 | 12 | 42 | 12 / 23 / 7 |
| 总计 | 97 | 42 | 139 | 76 / 39 / 24 |

其中 39 个 C 模式计划由真实预置拒绝接续测一次纠正；不得并入自然格首过率的分母作为模型主动误参。A13、R06、X21 等复杂格用后答事件驱动，成本上限由完整链而非一次 API 估，不给各格额外模型旁路。

建议先离线全矩阵可达并校验所有 OFF；真模型首批可在四组分别选 A01/A13、M03/E02/E06、R06/R28、X07/X21 做九格小样，检验输入路由、help、拒绝分类和实际 token/耗时，再按实际授权费用与并发限额跑完余格。小样计入对应格分母，不能把仅小样结束称全覆盖。所有格都可独立重跑同一目标模型或另一模型（重新生成凭证、同产品/help 摘要及 case 版本），不要求轻量/高阶模型同时对照，也不重测已无授权的历史评测。并发上限由任务 5 执行时用户预算、宿主容量和 provider 限流参数设定；四组计划可独立并发，组内可排队并行不同物理根；同格内和同一个真实 wave/key 的状态改变严格串行，等待/答复按真实因果，不用另外模型轮询。在 C 格内按真实链完成多个步骤，不跨格消费决定卡/ref，不共用 HOME、包写范围、任务锁、宿主会话、进程级配置或错误注入。共享只读产品副本若 guard 能证明隔离可复用，否则每格独立副本。任一格出现隔离审计失败即停该批/相关批，先保存脱敏证据并查 harness，不能并发重试掩盖。

任务 4 实施的 fixtures-and-cases 可独占夹具/用例清单目录，接 harness-core 的执行接口和 scorer-and-audit 的判定接口；仅在本格可信端访问账本，生成的产品调用/断言均独立于目标模型。汇总包验证 21 命令索引不漏、每格前置与预期分支可达、所有计分模式及拒绝/恢复证据（包括低频自动入口与模型直接入口区别）以及全体共用解析/帮助 OFF 检查；若产品帮助/接口与案例前置冲突，先复核实际合同与上游既有测试，属于夹具错误修夹具，确为产品/宿主问题保留失败与事实交 Lead；不在本任务越界修 runtime/help，也不调旧 prompt-opt 评测或 task 2 门禁。任务 5 逐格输出三态、错误来源、实际分支、轨迹与已知未覆盖项；旧 28.9 KB 参考是否可退出以本次纯盲测实证及失败根因归属决定，不以机械测试通过或总平均掩盖八低频/人门/不可逆操作失败。

## 6. 本分稿自检及尚待验证

本稿仅通过当前源码、help 资源、批准定稿和现有真实夹具测试的只读交叉核对确定规格；未运行上述用例、未创建合成账本、未实现 evals、未调用外部模型。任务 4 必须按真实工具回执逐格验前置与合法分支，特别是 SPEC 只验实际路由登记与标记阶段门禁（默认选边限制不修），实际 E2E 两条现有合法边、完整/部分直接授权的首派差异、额度/返工及多卡待决的签发条件、不同宿主的 none 联合类型与冒号路径、既有旧数据/不可读状态和实际收单对账；条件不满足记录不可运行的具体证据并停止，不以伪造历史或改产品消除用例缺口。采用当前 G1–G10 边界，不触碰挂起的旧实机评测或任务 2 遗留门禁，不改变任何产品源码或历史批准文档。
