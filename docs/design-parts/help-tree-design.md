# 逐层帮助树与实施接缝设计（help-design 包）

## 1. 推荐方案、影响与证据口径

**推荐：让工具自身成为唯一用法入口，常驻只保留分工与不可越过的行为底线；总览选命令，单命令教填参，主题按风险解答，实际返错直接给此分支可走的恢复动作。** 不把旧参考文档换皮装进帮助。既不要求模型读源码、查账本或拼授权凭证，也不靠降低校验/确认强度来减少失败。帮助按修复后的接口定稿；只有任务 2 波次 1 真正实现并验过该接口，才能发布新帮助（尤其新增参数/确认方式）。本文为任务 1 的帮助设计正文，供合稿直接采用；缺陷根因、旧文冲突全表及各修法详规由同波 cli-audit 包给出，不能把本文拟议内容当作当前可用 CLI。

### 1.1 变更边界与代价

- L0：重写系统段、两个原生工具 description 与参数 description；不再重复分工/卡片细则/宿主对账算法。不把用户配置值放进常驻提示。仅按既定 P0–P2 修订原生参数及回执；不新增工具、角色、限额、评审机制。
- L1：总览以 21 个业务命令的用途/分组和帮助索引为主，不列全部 JSON 形状，不默认塞入 3 层 Lead 正文；通用规则移至主动主题（主 Skill 明确指路）。兼容既有总览消费者的字段处理见 §7；不是删掉规则。L2：21 个单命令各自包含完整调用形状、默认/条件、回执、恢复出口及最小有效示例；主题帮助只回答当前主题，不读取 28.9 KB 编排原文。L3：保留按需规则、自动短段和冻结派单，精简主 Skill 至作业决策而非命令手册。L4：把错误指路做到有上下文的可用参数及恢复，不再复述整段非法 JSON。
- 波次 1 先修代码并拆出共享帮助接缝；波次 2 四包只写各自文案、fix 与绑定接缝；波次 3 才集成门禁。代价是拆分原单文件、维护参数单一来源/示例夹具、为错误分支提供精确上下文及重验回归；收益待任务 5 真模型盲测验证，不估算 token 或宣称模型成功率。设计期间只写本文，未实施、未改产品/历史方案/独立 clarity/评测数据；不执行盲测。
- 本轮最新授权的裁剪边界：只解决证据支持的真实 BUG，以及确实会造成无合法退出/恢复路径的死门；已有校验、确认、静止等待和写者保护保持。一般异常预防、route 深层机制不落实施或测试硬验收，只记录事实。旧参考原件保留至任务 5 决定归档还是保留最小版。P3 非阻塞项只如实提示，不能把词数限制、旧账本字段或历史判分器修法偷渡成任务 2 功能。本文的例子和目标文案无真实账户、项目名、配置或环境路径。

### 1.2 直接证据及只读实测（改前）

| 事实/探针 | 定位与结果 |
|---|---|
| 入口、解析、帮助各有命令表 | [cli.mjs:80–136,5611–5635,6730–6868](../../runtime-v3/cli.mjs#L80-L136)；另见 [帮助命令集合](../../runtime-v3/cli.mjs#L5611-L5635)、[实际 switch](../../runtime-v3/cli.mjs#L6730-L6868)。业务 21 项，help 本身为导航而不计入 21；现有 checkFlags 仅 10 项。 |
| 整槽、认领、模型与阶段 | [intent-contract.mjs:22–161](../../runtime-v3/domain/intent-contract.mjs#L22-L161)、[cli.mjs:916–951,1076–1185](../../runtime-v3/cli.mjs#L916-L951)、[认领规范化](../../runtime-v3/cli.mjs#L1076-L1185)、[dsh-map.mjs:48–76,97–186](../../runtime-v3/dsh-map.mjs#L48-L76)、[配置](../../runtime-v3/dsh-map.mjs#L97-L186)、[默认 workflow](../../workflow/definitions/engineering.json)、[默认 policy](../../team-work/policies/default.json)。 |
| 回执、拒绝、矩阵 | [intake.mjs:242–476](../../runtime-v3/intake.mjs#L242-L476)、[评审校验](../../runtime-v3/intake.mjs#L495-L692)、[评审回执](../../runtime-v3/intake.mjs#L694-L733)；业务报告凭 accepted，不凭工具返回/会话完成。 |
| 原生端与规则来源 | [tw-tool.js:59–99](../../dsh/tw-tool.js#L59-L99)、[tw-dispatch.js:187–259](../../dsh/tw-dispatch.js#L187-L259)及其随后逐项对账；[settings.js:46–65](../../dsh/settings.js#L46-L65)、[rules.mjs](../../runtime-v3/rules.mjs)、[CLI 自动呈现](../../runtime-v3/cli.mjs#L6895-L6917)。源码而非当前已安装的工具描述为本设计基准。 |
| 只读帮助实际调用 | 本轮用 Node 模块入口 tw()，projectRoot 为仓内不存在的合成项目路径、userRulesRoot:null，包根当前源码，不读取真实任务/公共配置。遍历 KNOWN_COMMANDS，21/21 的 help <命令> 与 <命令> --help 均 ok:true 且结构相同。总览紧凑 JSON 13,248 B；tw-dispatch 主题 33,312 B，其中 packageReference.content 28,909 B；Lead general 4,276 B、decision 12,600 B、dispatch 885 B、progress 1,113 B；clarity public 4,554 B、review 9,119 B（含资源路径等元数据，实测仅保留长度，未记录环境值）。这些是改前观察，不是新帮助预算达标结果。 |
| 只读解析探针 | classifyHelpQuery / isStrictReadOnlyHelpArgs：help help → invalid/false；help --help → root/false（现有原生配置失败严格白名单比 CLI 帮助路由窄）；run --task demo-task --help → command/false；open --raw-requirement --help、restore --path --help --list → none/false（值位保留业务语义）；plan --packages --help、models --force --help → invalid/false。业务调用未执行。 |
| 纯函数实测 | normalizeModelRef({provider,modelName}) 接受；使用 model 而非 modelName、effort:"none" 均报 MODEL_REF_INVALID；validateReplace({acceptance:[非空文本],waivers:[]}) 通过，重复 waivers 条目报 USAGE。无真实模型请求。 |

证据方法：先从 switch、具体 cmd 函数、各 guard、绑定层和规则选择器设计契约/示例，再用原参考文档核对漏失边界（§6）；不是从旧 help 文案反推允许的参数。本轮未对有写盘副作用的业务例子执行真命令，后续机械门禁须以波次 1 真实 parser 与隔离状态夹具验证。

### 1.3 文案与四问的表示约定

本文所有「文案」「参数说明」「示例」「fix」栏是目标文本（不连同设计证据、校验表头或四问标签下发）；「四问」每项按 **足／准／歧／短** 顺序给出逐条检查结果：信息能否完成该步；以何源码/修复合同为准确条件；区别了什么歧义；为何保留这点或如何更短。每条说明/示例不是承诺无任何错误；“准：目标→P…” 指修复后目标，发布前必验。共用参数行仅存一份，单命令渲染时引用相同行以免遗漏；同一摘要可用于总览与细分，四问仍归该条。所有示例使用合成 task=demo-task、包 alpha/beta、路径 docs/a.md 或 src/a.mjs、虚构 sample-provider/sample-model、键 d1-000001 等；没有真实凭证。状态依赖值须从隔离夹具的返回卡或派单原样绑定，示例中的具体值只是该夹具的演示值，禁止拿去操作任意真实任务。JSON 数组均为**实际 argv**（不含可执行名），DSH tw 用 {"args":数组}；终端逐元素传参（JSON/多词文本加 shell 单引号；不是把整组数组当成一个参数）。原生 tw-dispatch 示例是本身入参而非 args 包装。修复后业务例子的有效性必须验证状态先决条件，不仅 JSON.parse 通过。

## 2. 帮助树：L0/L1 的常驻与发现

### 2.1 L0 常驻（系统 > 工具：分工做一次，深细节从本工具查）

以下各行组合成目标常驻文本，保留不读 Skill 也不会越过角色、授权与静止的安全线。系统段由 settings.js 构建；工具 description 不复制系统段或动态三档首候选。

| 落位 | 目标文案 | 四问（足／准／歧／短） |
|---|---|---|
| S0-1 系统 | 正式任务由 Lead 开单、拆包、决定和推进；DSH 推进用 tw-dispatch，成员只按派单工作，用 tw deliver/review 登记。不自行开新正式团队。 | 足：辨角色；准：CLI/绑定及锁定契约；歧：普通委派不是正式派发；短：删命令长表。 |
| S0-2 系统 | 按已授权合同与实际卡行动；原话只覆盖实际指定项。新确认按 kind/factsVersion/facts 完整呈现，按实际被答卡 ID/原序号决定；缺漏、争议或指向不明先停。awaiting-user 不派发、不轮询、不代答，新用户输入恢复。 | 足：知道何时停止；准：derive/decide 与派单契约；歧：直接授权非自行补全；短：确认格式转主题。 |
| S0-3 系统 | 裁决默认按项目策略；仅调整设置按用户明确方向/实际确认生效，不跳过独立评审或人工门。旧写者是否停写须实际核实，作废不是撤权。 | 足：两高风险边界；准：policy/guardExecutionChange/writerSafety；歧：策略启用≠再请示；短：省实现细节。 |
| S0-4 系统 | 普通委派及成员限域只读助手用原生 subagent（继承用 subagent_fork）；助手限 junior、可写为空、不再委托，由发起者核验；续聊用 send_message。普通选档查 tw models，精准查 list_subagent_models，按宿主允许范围；缺档不猜。 | 足：选对工具；准：既有宿主契约；歧：不冒充成员交付；短：候选/effort 细节下沉。 |
| S0-5 系统 | 操作只查 tw help <命令>（或 tw help 总览）；确认卡的完整呈现与恢复见 tw help lead decision。 | 足：入口可发现；准：分类器；歧：帮助不推进；短：不列所有主题。 |
| S0-6 tw description | CLI 参数数组直传，返回 JSON 结果；先查 help，成员以 accepted 认定交付登记成功。拒绝按 fix 修正；不是所有 ok:true 都表示任务完成。 | 足：输入/输出/纠偏；准：tw-tool、intake；歧：报告与完成≠同义；短：删确认卡长段。 |
| S0-7 tw.args（必填） | CLI 的字符串参数数组，每个 flag 与值各一项，JSON 作为一个字符串。不拼 shell 命令。例：{"args":["help","plan"]}。 | 足：可直接调；准：tw-tool.execute；歧：非字符串化对象；短：1 例。 |
| S0-8 tw-dispatch description | 正式派发或恢复，一次调用对账本轮；以返回 stop、nextAction 和逐项回执为准。wait-children 只证本轮已收单；wait-prior-turn 至少一项本轮未送、等其旧轮；recover 先核对，不盲目重投。awaiting-user 停止。参数与恢复见 tw help tw-dispatch。 | 足：会调用且不会误等；准：nextActionFor/decisionOutput；歧：收单不等于完成或必有通知；短：锁序/对账细节移 L2。 |
| S0-9 tw-dispatch.task（必填） | tw open 创建的任务名；非空字符串。 | 足：寻址；准：execute trim；歧：不是派单 key；短：无同义解释。 |
| S0-10 tw-dispatch.note（可选） | 侧栏标签简述；建议不超过四个中文词，不写 #；省略或空白时自动生成。 | 足：可省略；准：仅 trim，当前不校验词数或 #，P3 不新增强制校验；歧：建议不是校验；短：不展示标签拼接算法。 |
| S0-11 tw-dispatch.writables（可选，P1 目标） | 单 Owner 可写范围：[{path,kind}]；目录以 / 结尾。省略或 [] 沿用已准备/批准范围；字面字符串 "none" 明确本次无产物授权，不能和路径混用，不撤销已有授权上界。多包用 tw plan。 | 足：有范围/无范围/默认；准：目标→P1-9、prepareOwnerWritable；歧：[]≠none；短：kind 明细 L2。 |
| S0-12 writables[].path | 非空项目内相对路径，目录尾 /；两端 trim 后传递。允许平台合法的路径内冒号。 | 足：路径形状与规范化；准：目标→P1-9/verifyWritablePaths；歧：冒号分界在最后，不能将 kind 的冒号当入参路径；短：不复制路径校验算法。 |
| S0-13 writables[].kind | 非空、不得含 :，按阶段实际产物（含自定义 kind）；两端 trim 后传递。查 tw help dispatch-plan。 | 足：表达无歧义；准：目标→P1-9/lastIndexOf；歧：禁止分隔符不等限制为内置枚举；短：只追加必要约束。 |
| S0-14 tw-dispatch.userDirection（可选） | {quote,fields}：本次用户实际原话及明确覆盖值。仅本次单 Owner 范围准备认领 writable；其他意图、选模、分包分别用对应命令登记。 | 足：授权载体及局限；准：directionClaims/prepareOwnerWritable（未扩大）；歧：不是全局万能授权；短：完整形状 L2 共用。 |
| S0-15 userDirection.quote / fields | quote：非空用户原文；fields：对象，键为实际合同字段，值为原话明确指定值/条目；见 tw help dispatch-plan。 | 足：嵌套形状；准：parseUserDirection；歧：不是字段列表或编造同意；短：逐项认领例下沉。 |

系统段以四条责任+一条导航、工具说明以参数短句为主，建议静态预算（任务 2 波次 3 统一按 UTF-8 实际 JSON 紧凑测）：系统段 ≤ 当前 930 B 的约 1.5 倍且不含动态候选，tw description 与 args ≤ 503 B+原 schema 字段，tw-dispatch description ≤1,167 B、参数描述整体明显缩短（不以删除必要提示达标）；当前数值来自源码/roadmap 实测口径，预算属设计目标，不是实测达标。文案超预算先删跨层重复，不删本表授权/等待/身份要求。

### 2.2 L1 总览（tw help / -h / --help）

返回 commands（键为业务命令名，值为一句用途）、topics、简短 notes、ok；总览不读取规则，明确“tw help lead”；真实规则来源与诊断由专题返回（§7）。总览命令索引直接引用下表，细分命令的 summary 同源，以免总览再发明不一致约束。

| 分组 | 命令 | 一句话用途 | 四问（足／准／歧／短） |
|---|---|---|---|
| 生命周期 | open | 创建任务，准备意图和角色；未派发。 | 足：开单；准：cmdOpen；歧：准备非批准；短：不列参数。 |
| 生命周期 | intent | 修订任务合同或记录实际待答问题答复。 | 足：改标准；准：cmdIntent；歧：不是新任务；短：槽细节 L2。 |
| 生命周期 | roles | 查看或按用户方向调整任务固化角色模型。 | 足：模型入口；准：cmdRoles；歧：不是配置页；短：省三写法。 |
| 生命周期 | plan | 登记互斥分包和模型，或准备受阻包恢复卡。 | 足：两用途；准：cmdPlan；歧：恢复非直接清 blocked；短：不展开 JSON。 |
| 生命周期 | dispatch-plan | 无插件终端推进至波次或停止卡；DSH 改用原生 tw-dispatch。 | 足：平台选择；准：cmdDispatchPlan；歧：只出波次非创建；短：省投递细节。 |
| 生命周期 | run | 只读当前状态及下一步提示。 | 足：查状态；准：cmdRun；歧：不推进；短：一句。 |
| 生命周期 | decide | 按用户实际所答卡和选项登记决定。 | 足：答卡；准：cmdDecide；歧：不猜选项；短：具体 ID 规则 L2。 |
| 生命周期 | route | 登记 SPEC/E2E 的执行或有依据跳过。 | 足：路由；准：cmdRoute；歧：不自动代用户批准；短：省枚举拼法。 |
| 成员 | deliver | Owner 登记本包完整交付清单或说明阻塞。 | 足：角色/全量；准：registerDelivery；歧：非增量；短：JSON 下沉。 |
| 成员 | review | Challenger/Expert 登记评审；技术裁决者同时给 verdict。 | 足：角色；准：registerReview；歧：评审不是交付；短：矩阵下沉。 |
| 核验/恢复 | gate | 只读检查阶段门禁、原因与恢复建议。 | 足：定位阻碍；准：cmdGate；歧：不放行；短：一句。 |
| 核验/恢复 | models | 查看本次配置快照的档位候选与未解析项。 | 足：查配置；准：resolveTiers；歧：不是已固化角色；短：来源主题。 |
| 核验/恢复 | init | 安装或更新技能资源及缺失/未修改的公共规则默认件。 | 足：用途；准：cmdInit；歧：会写资源而非任务初始化；短：覆盖范围 L2。 |
| 核验/恢复 | restore | 列快照版本或按已登记快照恢复文件。 | 足：查/恢复；准：目标→P0-1；歧：恢复非刷新登记；短：版本条件 L2。 |
| 核验/恢复 | refresh-artifacts | 受用户方向准备当前磁盘字节的新待审基线确认。 | 足：刷新；准：cmdRefreshArtifacts；歧：不直接批准；短：省规则。 |
| 核验/恢复 | retire | 作废未结波、回退有效基线；不证明旧写者停写。 | 足：作用/风险；准：cmdRetire；歧：非撤权；短：无日志算法。 |
| 核验/恢复 | release-writer | 登记真实停写核实或撤销解除，仅对已作废 Owner。 | 足：两分支；准：cmdReleaseWriter；歧：非物理撤权；短：省参数。 |
| 核验/恢复 | dispatch-abort | 绑定层为确定未启动的受控首派自动结清；不是一般回收工具。 | 足：限制；准：cmdDispatchAbort/precheck；歧：不可手工回收未知；短：仅一行。 |
| 核验/恢复 | migrate | 为旧任务补波身份及转换可验证的摘要协议，可能停在冲突卡或部分转换。 | 足：旧数据；准：cmdMigrate；歧：ok 不等于全迁；短：状态下沉。 |
| 核验/恢复 | archive | 先查归档影响再确认归档；活动历史清理不可由 restore 撤销。 | 足：破坏可见；准：目标→P0-2；歧：非单纯备份；短：细确认 L2。 |
| 核验/恢复 | agent-map | 编排层登记派单与会话身份的映射，不证明收单。 | 足：接口定位；准：cmdAgentMap；歧：标签不能映射；短：不列算法。 |

| 总览其他条目 | 目标文案 | 四问（足／准／歧／短） |
|---|---|---|
| H1-1 topics | 总览可 tw help、tw -h、tw --help（CLI 兼容 tw help -h/--help）；单命令 tw help <命令> 或 tw <命令> -h/--help。查参数、默认、状态前提、示例与回执；只查正在做的事。 | 足：深入入口；准：classifier；歧：不是另一个 schema；短：例子移细分。 |
| H1-2 topics | tw help tw-dispatch：原生工具及状态恢复；tw help lead [decision\|dispatch\|progress]：运行时实际合并的规则；tw help clarity public\|review：表达/审阅规则。 | 足：主题全可发现；准：7 主题；歧：区分技术操作与规则；短：一行索引。 |
| H1-3 notes | DSH 用原生 tw {args:[...]} 和 tw-dispatch；无插件终端用 tw CLI。JSON 值传一个参数。run/gate 查；dispatch-plan/tw-dispatch 推；decide 按实际卡作答。 | 足：跨端入口；准：绑定与三分工；歧：原生推进≠终端派发计划；短：不重复阶段表。 |
| H1-4 notes | 开工时 Lead 查 tw help lead；成员以派单为合同，只在要填参/纠错时查 deliver 或 review 的单命令帮助。其他规则随实际卡/派单送达。 | 足：避免全读；准：规则选择器；歧：成员不需要重查通用规则；短：不带规则正文。 |
| H1-5 notes | 缺信息、实质授权争议和用户待答时先停。卡片/报告 ID 只从实际回执取；拒绝先看 fix。 | 足：故障入口；准：确认/恢复守卫；歧：ID 非可猜；短：恢复举例下沉。 |
| H1-E 例 | 原生 {"args":["help"]}；终端 tw help；下一步查 tw help plan。 | 足：两端可解析；准：已实测；歧：不是 tw-dispatch 的入参；短：一个动作链。 |

总览目标是紧凑 JSON 明显小于改前 13,248 B（建议静态 ≤5 KiB，显示元数据独立计），不在 L1 展开整槽、ModelRef/tiers 全模型表、15 格 verdict、所有 stop 和递归文档。L2 文本不因为总览短而减配。

## 3. L2 单命令与主题帮助（目标正文）

### 3.1 单命令的共用参数说明（按需嵌入，非要求先读另一文档）

每命令出 usage（由共享参数规格生成，含分支互斥/条件）、summary（§2.2 同源）、parameters（共用行按该命令需要展开）、短 notes/recovery、examples（本节实际 argv）、seeAlso。带 * 为必填、? 为可选、+ 为可重复；没有值的 flag 是布尔开关而不是字符串 true/false；JSON 字段的合法类型、默认/空值按具体命令实际契约，不把非法参数悄悄误当成功；值位 -h/--help 仍按既有自由文本/合法路径语义，独立帮助调用不携业务参数最安全。P0 全命令严格形状校验后不再允许游离 token、未知或重复单值；保留实际业务值不作为开关的约定。

| 共用行 | 参数/规则的目标说明 | 四问（足／准／歧／短） |
|---|---|---|
| P-task | --task*：已创建的任务名；默认无。open 用 --name，不是路径。任务名规则：小写字母/数字开头，随后小写字母/数字/连字符，总长 1–64。 | 足：寻址；准：store.validName/CLI；歧：首字符非连字符；短：不列错误示例。 |
| P-key | --key*：从本派单/实际在途卡复制的 dispatchKey；默认无。不要用 waveId、报告 ID 或别人的 key。 | 足：身份来源；准：findDispatch/cmdAgentMap；歧：区分四种身份；短：一条。 |
| P-risk | --risk?：normal（开单默认）、high、critical；只改变 Owner 档位策略，high 至少 senior、critical 至少 expert；不自动改已固化 roles/包 model。 | 足：枚举/默认/影响；准：ownerTierWithRisk/cmdOpen/reviseIntent；歧：非强制全角色升档；短：省策略算法。 |
| P-replace | --replace?：一个 JSON 对象，仅 acceptance、constraints、waivers、exclusions、scopeNotes；每槽非空白字符串数组，无重复项/重复键。缺键不改（开单空），[] 清空，非空为整槽替换。只适用新任务。 | 足：全键及行为；准：validateReplace/rejectDuplicateReplaceKeys；歧：不是追加/候选叠加；短：每槽意义见下一行。 |
| P-slots | acceptance 写可判定成果，constraints 写必要条件，waivers 写明确免做项，exclusions 写明确禁止，scopeNotes 写范围/引用与非验收背景；豁免不推出禁令、删存量或扩权。 | 足：语义分槽；准：intent-contract/派单；歧：候选不是义务；短：五项并列。 |
| P-gap | --gap/--add-gap+：每次一个 {id?,question,whyItMatters?,proposedDefault?,answer?} 对象。question 非空；可选文字分别为标识、影响、建议、真实答复；非空字符串 id trim 后使用，未提供有效 id 按原规则自动分配；P0 修复后预占本批显式 ID 与已有 ID，拒新重复，自动 gN 避让；影响/建议缺省空串（原非字符串值也归为空），answer 非空字符串为真实答复，缺省或原非字符串/空为 null（未答）；只修 ID 冲突与答复配对，不加通用可选字段拦截。 | 足：完整形状/空值；准：目标→P0-6/cmdOpen/reviseIntent；歧：建议不等于答复；短：一行形状。 |
| P-answer | --answer-gap 与 --answer 成对提供（P0 目标）；id 取唯一已有 gap，answer 非空实际用户答复；新语义保留原文、旧任务 trim，不猜、不写建议当已答。 | 足：依赖和来源；准：目标→P0-6/reviseIntent；歧：不是新建/确认卡答复；短：无第二模板。 |
| P-expert | --expert-review?：policy 清任务默认并回策略，require 要求，skip 跳过；--expert-stage+：每阶段一次 stageId=policy\|require\|skip\|inherit。阶段 policy 强制回阶段策略，inherit 清该阶段覆盖；require/skip 直接覆盖。无覆盖按 policy，阶段>任务默认>策略；无任务默认的阶段 policy 可规范化为无覆盖。仅按用户明确授权修改，独立评审/人工门不变。 | 足：优先级/默认/删除；准：reviseExpertReview/requiredRoles；歧：policy≠全部清空，inherit≠policy；短：不列每阶段冗余例。 |
| P-direction | --user-direction?（decide 有专门 amend）：{quote,fields} JSON，quote 非空真实用户原话，fields 为实际字段到值/数组条目的对象而非列表。按既有合法 {quote,fields} 形状（decide 实际返工另许可 amend）；只认领本入口实际可改/相关字段；不匹配/未覆盖值仍待核对。普通补充可 fields:{} 仅作原话上下文。 | 足：构造形状；准：parseUserDirection/intentPreparation；歧：不是免确认开关；短：具体键下一行。 |
| P-direction-keys | 常用键：intent.objective/rawRequirement/risk/acceptance/constraints/waivers/exclusions/gaps（各带 intent. 前缀）、intent.scope.notes、scope.entry；roles.owner/challenger/expert；packages.$order、packages[alpha].writable/done/dependsOn/model；首派 firstWritable、后续 writableByStage.<阶段>（dispatch 的 writable 别名）；专家 intent.expertReview.default、intent.expertReview.stages.<阶段>。认领实际值；新增数组可逐项认领，删除/改序/清空认领全新数组；移槽两侧均认领。packages 数组形式只展开实际 id/明确值；省略字段不是授权。 | 足：所有主要可认领字段；准：intakeBusinessFields、directionClaims、normalizedClaim；歧：scopeNotes 的认领键是 intent.scope.notes；短：机械派生 scope.outputs/completion/stageOutputs 不索要。 |
| P-direction-model | fields 的角色/包 model 值可用精确 provider/modelName[@effort] 字符串或 ModelRef 对象，推荐统一对象以免 plan 写法串错；tier 不是已解析的模型 identity。专家清除用实际 null 或等价 policy/inherit。 | 足：认领模型/清除；准：normalizedClaim/matchesClaim；歧：配置档不等于实体，phase policy 与 inherit 区分；短：ModelRef 下条定义。 |
| P-model | ModelRef：{provider,modelName,effort?,family?}，前两项非空字符串；effort/family 如出现非空，effort 禁 "none"，不指定时省略（实际合法推理强度由宿主验证）。规范化去两端空格；family 仅审计，不决定会话换模型。 | 足：4 键/默认；准：normalizeModelRef/modelRefsEqual；歧：modelName 非 model，省略非 none；短：一模板。 |
| P-writable | CLI writable 条目为 "相对路径:kind"，最后一个 : 分隔；kind 非空且不含 :，路径内可保留平台合法冒号。CLI 两段无首尾空白，原生先各自 trim，保持原非空检查及无损拼接，拒 kind 内分隔冒号；其余路径合法性仍由 CLI 既有验证判断。文件仅授权该文件，尾 / 授权目录子项；不得绝对/逃逸/符号链接/非法路径分量，包中任意两条不相同或祖先重叠。存在的链接和实际文件目录类型在派发时检查；不以可写目录推断新增需求。 | 足：两端表示及安全；准：目标→P1-9/parseWritableEntry/validWritableSpec/writablePathsOverlap；歧：CLI 末冒号语法不是任意 kind 的编码，合法路径冒号不被误拒；短：一处共用说明。 |
| P-kind | 默认 workflow 产物类型：research→research-report；design→design；design-review→design-review；spec→spec；spec-review→spec-review；implementation→source（含随实现配置和用例）；test→test-code/test-result/test-scope（依用途选一项）；code-review→code-review；e2e→e2e-result；finish→delivery-report。e2e-design/e2e-fixtures/doc/misc 为辅助类型，自定义按 workflow outputs；kind 不以阶段枚举机械限死，须符合 P-writable 的非空、无分隔冒号形状，门禁才核所需实际类型。中文显示括注才是实际登记 kind。 | 足：可填正确值；准：engineering.json/default.json；歧：斜杠是不同选项非一个 kind，路径名非类型；短：仅范围类命令嵌入，不常驻。 |

终端全局入口（[bin/tw.mjs:5–16](../../bin/tw.mjs#L5-L16)，与 cli-audit P0-3 对齐）：

| 说明 | 四问（足／准／歧／短） |
|---|---|
| P-root：CLI 入口 --project-root <目录>（真实选项位、至多一次） > TW_PROJECT_ROOT > 当前 cwd。DSH tw 将 args 原样透传 CLI，默认 cwd 来自子会话，保留现有全局根选择参数/环境语义；原生 tw-dispatch 无单独 projectRoot 入参，通常使用会话项目。只对任务本来获准的项目操作。 | 足：全局参数/优先级及原生差异；准：bin 5–8、tw-tool 20–28/81–89，保留原行为，仅修全局选项误吞自由文本；歧：不虚称根隔离或新增拦截；短：一次。 |
| P-exit：终端 stdout 返回 JSON，顶层 ok:false 时退出码 1，其他包括 accepted:true、待决或部分停滞通常为 0；异常 stderr 的失败卡也有 fix。 | 足：消费回执；准：bin 10–16/P1-10；歧：退出码不等验收、成功收单；短：仅终端差异。 |

**E-root**（终端例，合成已存在且获准的项目相对目录，查帮助不写任务）：

```json
["--project-root","examples/demo-project","help","plan"]
```

四问：足：有效终端全局用法；准：目标→P0-3；歧：原生 tw 也是 CLI args 透传，不能把此 flag 当成 tw-dispatch 入参；短：单次根选择。

以下各命令把共用行按实际作用嵌入，不扩大参数支持。示例 E-xxx 是 L2/L4 共用单一例库；错误 fix 只指相关 E 或内联该分支模板，不反吐整个帮助。

### 3.2 生命周期命令（8 个；共用行按需展开）

#### open

证据：[cmdOpen:2068–2127](../../runtime-v3/cli.mjs#L2068-L2127)、[initTask:93 起](../../runtime-v3/store.mjs#L93)、[assertCompleteIntake:1048](../../runtime-v3/cli.mjs#L1048-L1065)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| --name*：新任务名（P-task 格式），在项目内唯一，不与已归档任务撞名。--objective*：要达到的目标，非空文本。 | 足：两个开单必填；准：cmdOpen/store.validName；歧：name 不是目录；短：各一句。 |
| --entry?：现有 workflow 阶段 ID；默认从 research 开始走完整工作流；显式给阶段则只完成该阶段及其验收。默认工程阶段 research/design/design-review/spec/spec-review/implementation/test/code-review/e2e/finish。 | 足：默认/范围；准：resolvedEntry/completion/workflow；歧：不只改起点还改结束方式；短：默认枚举一行。 |
| --raw-requirement?：真实用户原始需求（创建允许暂缺，正式首派确认前必须非空）；不以后续补充覆写，只有漏录/误录才订正。 | 足：知道何时填；准：assertCompleteIntake/原话契约；歧：准备成功不等于首派可用；短：不抄用户原文。 |
| 展开 P-risk、P-replace/P-slots（新语义）、P-gap、P-expert、P-direction/keys/model。旧 --constraint、--exclusion、--scope-note、--acceptance 在 open 均拒绝；改用 --replace。 | 足：其余所有参数；准：cmdOpen/twInner；歧：历史 parser 识别不是支持；短：共用字段不重写。 |
| 返回 status:preparing、roles、可能的 unresolved、next:dispatch。先补原文、必要角色、分工或首派范围，再推进；不把 preparing 当用户确认。 | 足：下一步；准：cmdOpen/assertCompleteIntake；歧：默认裁决/待角色只补实际所需；短：省内部 journal。 |

**E-open**（不存在该任务；其余拟议约束未被 quote 单独认领，gap 未答则要确认）：

```json
["open","--name","demo-task","--objective","整理示例方案","--entry","design","--raw-requirement","请整理示例方案，只完成设计，方案需包含验证办法。","--replace","{\"acceptance\":[\"方案包含验证办法\"],\"constraints\":[\"仅写方案\"],\"waivers\":[],\"exclusions\":[\"不实施\"],\"scopeNotes\":[\"范围：示例文档\"]}","--gap","{\"id\":\"format\",\"question\":\"是否需要附表？\",\"whyItMatters\":\"影响制品内容\",\"proposedDefault\":\"附一张表\"}","--user-direction","{\"quote\":\"请整理示例方案，只完成设计，方案需包含验证办法。\",\"fields\":{\"intent.objective\":\"整理示例方案\",\"scope.entry\":\"design\",\"intent.acceptance\":[\"方案包含验证办法\"]}}"]
```

四问：足：新槽、gap 与部分认领可复制；准：JSON 形状与 open/claim；歧：没有声称全合同获准；短：只一条 gap。

**E-open-default**（独立空项目，演示完整 workflow 缺省）：

```json
["open","--name","demo-flow","--objective","整理示例","--raw-requirement","请整理示例。"]
```

四问：足：最少可准备字段；准：cmdOpen；歧：未传 entry 非只做 research；短：无例外参数。

#### intent

证据：[reviseIntent / intentAmendment:4099–4252](../../runtime-v3/cli.mjs#L4099-L4252)、[执行合同守卫:962–985](../../runtime-v3/cli.mjs#L962-L985)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；--objective? 非空目标的新值；--raw-requirement? 仅真实漏录/误录订正；省略均保留原值。 | 足：标识与基本修订；准：reviseIntent；歧：空串不表示删除；短：不重复开单。 |
| 展开 P-risk、P-replace/P-slots、P-gap（--add-gap+）、P-answer、P-expert、P-direction。新语义拒绝旧追加参数。历史任务仅 --add-constraint、--add-exclusion、--acceptance、--scope-note 可重复追加，已在场条目不重复；不支持 --replace/waivers、不自动迁移。 | 足：全参数/新旧分流；准：reviseIntent；歧：append 不是 full replace；短：历史分支一行。 |
| 有实质合同变更先无在途、旧写者实际安全停止、有效制品仍属原合法范围；已完成任务改目标请另开。旧无可核验意图保护不能改裁决设置；在途 Expert 不可借改设置中断。 | 足：允许时机；准：guardExecutionChange/intentAmendment；歧：修改备注不解除义务；短：不列投影字段。 |
| 准备回执/直接授权登记/待重签由实际结果判定。签卡后按原 ID 确认；合同生效后组合复审、必要重裁和重批。既有义务撤回同步核包 done；同一字节不免复审。 | 足：后续；准：intentPreparation/derive；歧：不是编辑即授权；短：完整卡分到 lead decision。 |

**E-intent**（新语义任务有唯一 format gap，无在途；实际用户答复已收到）：

```json
["intent","--task","demo-task","--replace","{\"waivers\":[\"不要求附表\"],\"acceptance\":[\"方案包含验证办法\"]}","--answer-gap","format","--answer","不要求附表，仍需包含验证办法。","--user-direction","{\"quote\":\"不要求附表，仍需包含验证办法。\",\"fields\":{\"intent.waivers\":[\"不要求附表\"],\"intent.acceptance\":[\"方案包含验证办法\"]}}"]
```

四问：足：整槽+真实答复；准：目标→P0 gap 成对/replace；歧：未说禁止附表，未认领 gap 整对象仍核对；短：不伪造有证字段。

**E-intent-legacy**（历史语义任务，用户新增此约束）：

```json
["intent","--task","demo-task","--add-constraint","保留原例子"]
```

四问：足：历史追加；准：reviseIntent；歧：只用于旧任务；短：不混 replace。

**E-expert**（有保护的任务，无在途裁决；用户明确方向）：

```json
["intent","--task","demo-task","--expert-review","require","--expert-stage","test=skip","--user-direction","{\"quote\":\"本任务要求技术裁决，但测试阶段跳过。\",\"fields\":{\"intent.expertReview.default\":\"require\",\"intent.expertReview.stages.test\":\"skip\"}}"]
```

四问：足：两层覆盖与认领；准：reviseExpertReview；歧：不影响 Challenger/人工门；短：一阶段例。

#### roles

证据：[readRegistry/updateAgents:711–736](../../runtime-v3/cli.mjs#L711-L736)、[parseRoleAssignment/cmdRoles:4804–4931](../../runtime-v3/cli.mjs#L4804-L4931)、[ModelRef](../../runtime-v3/dsh-map.mjs#L48-L95)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；无设置项时只读当前固化角色、effortState、tierProvenance、unresolved、warnings；与 tw models（当前配置快照）不同。 | 足：查看入口；准：cmdRoles；歧：热配置不改任务；短：输出关键字段。 |
| --set+：owner/challenger/expert=provider/modelName[@effort]；或 role=tier:junior\|senior\|expert[@effort]（按当前快照解析，未指定 effort 用候选值，显式值覆盖）；多角色分别给。显式模型按 P-model，family 不是该字符串的附加参数。 | 足：两种语法/默认；准：parseRoleAssignment/computeModelHint；歧：不用 JSON 填 --set；短：共享模型定义。 |
| --clear+：删除指定角色的已固化值，不是自动回默认。--resolve：按当前策略与配置重新解析全三角色；P0 修复后单独使用（可带 --user-direction），不能与 --set/--clear 混用；同一角色不建议反复设置；现有显式 set/clear 的顺序语义保留（先 set 后 clear）。 | 足：区分删除/重解析；准：目标→P0-5；歧：resolve 会影响所有角色，不是补一个档的无损动作；短：不重复三档候选。 |
| 展开 P-direction，认领 roles.<role> 的实际 ModelRef；仅用户明确要求才修改。若 mappings 可信但个别已知 roles 键无效，显式 --set/--clear 只修所选键，保留其他角色原值/诊断（set 同语义但规范化原表示也可能实际写）；坏的整个非对象 roles（非兼容缺省/null）只允许经明确授权单独 --resolve，全三角色重解析；单 set/clear 会拒 ROLES_CORRUPT。全量 resolve 才能清理包括未知键在内的坏表。映射/注册簿身份事实损坏不重造：保留文件与原 ID，从可信原映射/备份核恢复，不能靠 resolve 猜。 | 足：三类失败与授权范围；准：目标→P0-5/readRegistry/normalizeRoleEntries；歧：有效模型解释无变化不等坏原值已清；短：映射和 roles 分流。 |
| 修改时看 changes（实际规范化模型语义差异）、storageChanged（实际物理写入与否）、repairedRoles（所修已知坏角色键）及整个 roles/未知键修复诊断；仅清坏值而有效角色没变也有成功回执，不虚构会话选模变更。重复同修复 storageChanged:false（新用户授权另按原规则登记）。已有会话改模型不能热换：按返回换模型卡保留旧会话、重开会话或回滚实际角色/包；会话模型选择未完成时不继续派发。仅补实际所需角色，仍展示三角色。 | 足：区分修复与换模型流程；准：目标→P0-5/actualChanges、freshSessionGate/cmdDecide；歧：物理修复≠实际角色/会话变更，不伪造重签；短：三字段和实际卡。 |

**E-roles-view**（既有任务）：

```json
["roles","--task","demo-task"]
```

四问：足：只读；准：无 mutator；歧：不是配置；短：仅 task。

**E-roles-set**（示例任务可修改且无在途，合成模型可用）：

```json
["roles","--task","demo-task","--set","owner=sample-provider/sample-model","--user-direction","{\"quote\":\"主责改用 sample-provider/sample-model。\",\"fields\":{\"roles.owner\":{\"provider\":\"sample-provider\",\"modelName\":\"sample-model\"}}}"]
```

四问：足：精确写法与对象认领；准：parseRoleAssignment/matchesClaim；歧：不是 plan 的字符串 model；短：不加 effort。

**E-roles-tier**（合成配置 senior 有合法候选，用户明确要此选择；未提供认领则待核对）：

```json
["roles","--task","demo-task","--set","challenger=tier:senior@high"]
```

四问：足：别名 tier 示例；准：parseRoleAssignment；歧：不是认领模型身份；短：省无法预知模型对象。

**E-roles-clear**（允许修改的任务，用户明确要求移除固化主责值）：

```json
["roles","--task","demo-task","--clear","owner"]
```

四问：足：仅清角色；准：cmdRoles；歧：不自动补好；短：不连 resolve。

**E-roles-resolve**（可信登记簿、已配置所需档位且用户明确重新解析全部角色）：

```json
["roles","--task","demo-task","--resolve"]
```

四问：足：单动作；准：目标→P0-5；歧：不可用于坏映射；短：仅开关。

#### plan

证据：[planAcceptance/materializePlan:4461–4583](../../runtime-v3/cli.mjs#L4461-L4583)、[cmdPlan:4637–4796](../../runtime-v3/cli.mjs#L4637-L4796)、[decidePackageRecovery:3116 起](../../runtime-v3/cli.mjs#L3116-L3206)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task。登记分支必须 --packages；恢复分支必须 --resolve-blocked 与 --blocked-ref，可加 --packages 作为整份候选；不要单独给 blocked-ref。两分支可选 --user-direction。 | 足：必填条件；准：cmdPlan，P2-13 严格形状后；歧：恢复不要求总是重拆；短：分支式 usage。 |
| --packages：非空 JSON 数组，每包 {id, writable, done, dependsOn?, model?, tier?}，无未知键；id 1–64、小写字母数字开头、后续可连字符、唯一，建议 ≤12 字符仅为标签。writable 非空数组（P-writable/P-kind）；done 非空白字符串数组且非空；dependsOn 缺省 []，为现存包 ID 数组，不自依赖或成环。 | 足：全部字段，机械守卫；准：planAcceptance/checkIntakeFacts；歧：writable/done 是数组而非字符串；短：只写一模板。 |
| model 是 P-model 对象，绝不能给 "provider/model" 字符串；tier 可为 junior/senior/expert，仅是物化语法糖，不能和 model 同时给；两者皆省复制 roles.owner。包模型确定后不随配置热变。 | 足：三种有效方式；准：materializePlan；歧：如何填 modelName；短：示例展示显式、默认、tier。 |
| --resolve-blocked：{package?,action,reason}；action=retry 保留目标包，remove 移除目标包，reason 非空且为用户实际方向。多包必须 package=现有受阻包 ID；单 Owner 不给 package。候选与动作一致；不可移除最后包形成空计划。 | 足：恢复对象/约束；准：cmdPlan；歧：不是无条件清所有 blocked；短：只两动作。 |
| --blocked-ref：run 卡 blockedPackages 对应 ref（dispatchKey#v版本），不能拿别的 key/过期 ref；非授权凭证。--packages 若同时给，完整候选保留其他所需包及其合法范围；确认只消解目标 blocked，整份候选获批才生效。 | 足：绑定与副作用；准：recoveryFacts/decidePackageRecoveryCard；歧：候选卡非正式计划提交；短：不让模型拼快照。 |
| 正常登记无在途且守原合同/旧写者安全；一般人工待决不可借重拆推进，按工具明确窗口处理。changed:false 不产生 re-planned 或解除 blocked（同内容幂等；有新真实授权证据时可登记相应事实）；changed:true 也可能待确认。恢复有候选意图卡时先确认候选，再按用户所答恢复卡 ID 决定，不能跳过前置。 | 足：回执、顺序；准：cmdPlan/guardExecutionChange；歧：幂等计划不等于授权事件零写；短：具体 stop 见主题。 |

**E-plan**（设计任务准备期，合成配置存在 owner，两个路径互斥；用户原话仅授权 alpha 模型）：

```json
["plan","--task","demo-task","--packages","[{\"id\":\"alpha\",\"model\":{\"provider\":\"sample-provider\",\"modelName\":\"sample-model\",\"effort\":\"high\"},\"writable\":[\"docs/a.md:design\"],\"done\":[\"形成方案草稿\"],\"dependsOn\":[]},{\"id\":\"beta\",\"writable\":[\"docs/b.md:design\"],\"done\":[\"读取草稿形成独立整合制品\"],\"dependsOn\":[\"alpha\"]}]","--user-direction","{\"quote\":\"alpha 使用 sample-provider/sample-model，推理强度 high。\",\"fields\":{\"packages[alpha].model\":{\"provider\":\"sample-provider\",\"modelName\":\"sample-model\",\"effort\":\"high\"}}}"]
```

四问：足：显式 ModelRef 与缺省、DAG、认领；准：planAcceptance/normalizeModelRef；歧：未认领 beta/范围不免确认；短：两包展示两种模型来源。

**E-plan-tier**（准备期，合成 senior 有候选）：

```json
["plan","--task","demo-task","--packages","[{\"id\":\"alpha\",\"tier\":\"senior\",\"writable\":[\"docs/a.md:design\"],\"done\":[\"完成草稿\"],\"dependsOn\":[]}]"]
```

四问：足：第三种模型输入；准：materializePlan；歧：tier 不是 ModelRef；短：一包。

**E-plan-retry**（多包 alpha 有对应有效 blocked，实际用户同意；ref 从回执替换）：

```json
["plan","--task","demo-task","--resolve-blocked","{\"package\":\"alpha\",\"action\":\"retry\",\"reason\":\"用户明确要求按现有标准继续\"}","--blocked-ref","d1-000001#v1"]
```

四问：足：恢复最小必填；准：cmdPlan；歧：只准备卡不解阻；短：无候选改动。

**E-plan-single**（单 Owner 的实际 blocked 回执）：

```json
["plan","--task","demo-task","--resolve-blocked","{\"action\":\"retry\",\"reason\":\"用户明确了范围争议\"}","--blocked-ref","d1-000001#v1"]
```

四问：足：匿名恢复；准：cmdPlan；歧：不假造 package；短：仅必要值。

**E-plan-remove**（alpha 无有效制品归属损失、beta 计划候选获授权/待确认、无在途、旧写者已安全，beta 不依赖 alpha）：

```json
["plan","--task","demo-task","--resolve-blocked","{\"package\":\"alpha\",\"action\":\"remove\",\"reason\":\"用户明确取消未完成草稿\"}","--blocked-ref","d1-000001#v1","--packages","[{\"id\":\"beta\",\"writable\":[\"docs/b.md:design\"],\"done\":[\"独立形成方案\"],\"dependsOn\":[]}]"]
```

四问：足：remove+完整候选；准：cmdPlan/guardExecutionChange；歧：不把未获准改 done 当授权；短：保留一剩余包。

#### dispatch-plan

证据：[prepareOwnerWritable/cmdDispatchPlan:5040–5293](../../runtime-v3/cli.mjs#L5040-L5293)、[首派完整性检查](../../runtime-v3/cli.mjs#L1048-L1064)、[runTransition](../../runtime-v3/cli.mjs#L2487-L2812)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；--json（开关）选择机器消费 JSON；终端缺省附 human 人读指引。推进可能跨合法边直到一个波/stop，不直接启动宿主成员。 | 足：输出和用途；准：cmdDispatchPlan/bin 入口；歧：生成派单不等于已收单；短：原生帮助另列。 |
| --writable+：P-writable/P-kind，单 Owner 首次未声明时需填；明示无授权用单独 --writable none，不能和路径混用。缺省沿用已准备/已批适用范围；已经获批范围上界后续不会因一次 none 或子集请求自动撤回。多包由 plan 决定且本参数不能覆盖包范围。 | 足：三种输入语义；准：prepareOwnerWritable/parseWritableScope；歧：none 不等于取消已有授权或满足有制品的 gate；短：一种语法。 |
| --user-direction?：P-direction；在该命令可认领本次单 Owner 首派 firstWritable/当前阶段 writableByStage.<阶段>（writable 别名）；不能靠此入口直接认领未实际准备的角色、计划、目标。 | 足：有效范围；准：prepareOwnerWritable；歧：不是通用确认通道；短：与原生同源。 |
| --managed-by?：绑定层有实际语义的内部标记 dsh-dispatch，用于受控首派对账/自动结清资格；它不是宿主认证，外部终端不要伪造。DSH 用户调用 tw-dispatch，不直接用带此标记的 tw。 | 足：内部有效参数透明；准：tw-dispatch 253–255/cmdDispatchAbort；歧：不是手工选宿主模式；短：只保留实际消费者。 |
| 输出 waves（stop:null）须逐项按实际冻结 prompt、modelRef 与会话映射交给编排端，不重选档，不自写派单。stop=awaiting-user 静止；wait-inflight 先按回执核对，不能手工重复开波；blocked 看 card.blockers/recovery；completed/archived 停止推进。无插件终端自行完成投递/登记，DSH 必须用 tw-dispatch。 | 足：状态/责任；准：planStop/runTransition；歧：plan.ok 不等于创建成功；短：决策详见主题。 |

**E-dispatch**（无插件终端、单 Owner 设计任务，首派准备期）：

```json
["dispatch-plan","--task","demo-task","--writable","docs/a.md:design","--user-direction","{\"quote\":\"单主责任务仅可写 docs/a.md，作为方案。\",\"fields\":{\"writable\":[\"docs/a.md:design\"]}}"]
```

四问：足：范围与认领；准：prepareOwnerWritable；歧：准备仍可能需签卡；短：只给一文件。

**E-dispatch-none**（单 Owner 合法无产物说明任务，首派尚无已批范围；不承诺能过要求产出的阶段门）：

```json
["dispatch-plan","--task","demo-task","--writable","none","--json"]
```

四问：足：无授权明示；准：assertCompleteIntake；歧：不同于省略；短：只一值。

**E-dispatch-next**（已授权、无待答且合法续推的终端任务）：

```json
["dispatch-plan","--task","demo-task"]
```

四问：足：沿用授权；准：cmdDispatchPlan；歧：不能用于人工等待轮询；短：无不必要参数。

#### run

证据：[cmdRun:2151–2173](../../runtime-v3/cli.mjs#L2151-L2173)、[runStatusCard](../../runtime-v3/cli.mjs#L2174-L2307)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task，唯一业务参数。始终只读，返回当前状态卡、决定/阻碍/下一步；不签/重签卡，不改事实，不使用 --writable（历史写法拒绝）。 | 足：输入和读写；准：cmdRun/twInner；歧：查到 next 不等于已推进；短：一个参数。 |
| 用户未答时不要用 run 轮询；需要确认旧卡是否失效可按新用户输入查状态，重签由推进通道负责。 | 足：检查时机；准：run/dispatch 分工及静止契约；歧：只读不是轮询授权；短：不用列所有 stop。 |

**E-run**（已有任务，需核对实际状态而非轮询）：

```json
["run","--task","demo-task"]
```

四问：足：可执行；准：cmdRun；歧：零推进；短：两参数。

#### decide

证据：[cmdDecide:3211–3480](../../runtime-v3/cli.mjs#L3211-L3480)、[parseIntentAmendment:4202–4213](../../runtime-v3/cli.mjs#L4202-L4213)、[刷新/恢复决定](../../runtime-v3/cli.mjs#L2933-L3206)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；--choice*：用户实际答的原 choices 中 n 的整数序号（非 label/grant；不默认 1，不接受空值）。--decision-id?：从已完整展示且被答复的卡取原 ID。多卡、新意图、artifact-refresh、package-recovery、round-limit 即使单张也必给；仅唯一可核验普通旧卡接口允许省略，使用原 ID 最稳。 | 足：身份与必填条件（含 P2-12）；准：cmdDecide 3250–3287；歧：无 ID re-scope/route 不是 decide；短：不列任意选择文案。 |
| --note?：用户本次决定的说明/备注，不能代替明确授权，省略无备注。--user-direction? 只在实际 human-gate 的 rework 选项并带原 ID 时，接受 {quote,fields,amend}。amend 非空对象。 | 足：区分备注与修订；准：parseUserDirection/cmdDecide；歧：确认意图卡不借 amend 改范围；短：作用分开。 |
| amend 标量：objective、risk、rawRequirement、answerGap、answer、expertReview（非空字符串）；其中 risk/expertReview 遵循 P-risk/P-expert，answerGap+answer 成对；数组：gaps（P-gap 对象数组）、expertStages（阶段=设置字符串数组）；replace（P-replace 对象，新语义）。 | 足：覆盖 9 个新语义键，含此前漏项；准：parseIntentAmendment/reviseIntent；歧：camelCase 非 CLI flag；短：用已定义形状。 |
| 旧语义仍可用 addConstraint、addExclusion、acceptance、scopeNotes（字符串数组）追加；新语义禁止这些 amend 键；所有字段仍受 intent 守卫、整槽无重复及真实授权认领约束。 | 足：历史四键；准：parseIntentAmendment；歧：旧键不是新槽别名；短：按版本分支。 |
| 待决卡先核结构、指纹、动态前置条件与用户答复对应；失效卡只循原卡允许的安全取消或重签。先前已决定的同 ID 同原序号可幂等重放，不能用其他序号改变或消耗另一张。 | 足：拒绝/重试；准：cmdDecide 3230–3330；歧：superseded 非答复；短：不教读 journal。 |
| 返回 ok、decisionId、choice、next 等或 replay:true。确认不自动等于派发、完成；按返回状态核实，无未决争议才重新推进。批准制品/评审变动时须按新卡再次决定。 | 足：验回执；准：cmdDecide/humanDecisionFresh；歧：回执不证明工作已验收；短：不列内部摘要。 |

**E-decide**（夹具实际展示该确认卡且 choices 原序号 1 确为用户答复；动态取 ID 与 n）：

```json
["decide","--task","demo-task","--decision-id","dec-fixture-confirm","--choice","1"]
```

四问：足：最小作答；准：cmdDecide；歧：数字不能普遍照抄 1；短：无备注。

**E-decide-amend**（实际 human-gate 返工 n=2 已完整展示并收到该用户方向、范围/原制品安全；按原卡取值）：

```json
["decide","--task","demo-task","--decision-id","dec-fixture-human","--choice","2","--user-direction","{\"quote\":\"本轮返工不要求附表，技术裁决仍按策略。\",\"fields\":{\"intent.waivers\":[\"不要求附表\"],\"intent.expertReview.default\":\"policy\"},\"amend\":{\"replace\":{\"waivers\":[\"不要求附表\"]},\"expertReview\":\"policy\"}}"]
```

四问：足：amend+字段认领；准：parseIntentAmendment/matchesClaim；歧：不是 --replace 或独立 expert flag；短：两项改动。

#### route

证据：[cmdRoute:4080–4093](../../runtime-v3/cli.mjs#L4080-L4093)、[gate:197–221](../../runtime-v3/gate.mjs#L197-L221)、[选边:2653–2673](../../runtime-v3/cli.mjs#L2653-L2673)。按最新用户方向，此处只修已确认的空白依据校验、覆盖丢旧记录与读失败误作空记录 BUG，消除工具使用歧义，不预设尚未规划的路由演进/消费追踪。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；--route* spec\|e2e；--decision* run\|skip；--basis? 跳过时必非空白且为可定位证据，run 可省。按实际任务及用户明确方向/项目策略核对，不自跳人工门。 | 足：全部有效参数、条件/默认；准：cmdRoute + P2 空白依据修复；歧：skip 不是不评审；短：仅三个业务字段。 |
| route 登记任务中当前的 SPEC/E2E 决定；再次登记同路由改变当前值，保留此前普通路由记录，门禁和推进一致取最后一条。只在真实需要时按实际方向登记，不借改路线撤销已走边或假装批准；不实现路由历史消费和回流。 | 足：说明当前覆盖效果；准：目标→P2-17a/既有 items 追加与同源末匹配；歧：不承诺历史版本、自动回流或授权存证；短：两句。 |
| ok:true、route、decision、可选 basis、next:run 是本次登记回执，不代表该阶段已实施或通过；按合法状态核验再推进。SPEC Provider 自动 status/validate 尚未接入，不能把登记 run 当自动完成 SPEC。 | 足：识别成功和下一步；准：cmdRoute、仓库契约第19条；歧：登记非执行/门禁；短：不展开工作流内部结构。 |

**实施边界**：修复当前无条件删除同路由记录的问题：原参数/记录形状不变，用现有 decisions.items 追加普通记录，gate 与推进同源读末匹配；仅缺文件按空处理，坏/不可读的不静默覆盖，失败给实际指引。不扩为消费账本、跨阶段取证、回流重判或额外确认/拒绝机制。对已证实的读写失败按实际回执要求给指引，不以假定未来状态加防御。无 ID 且 next=route 的静止提示需真实用户方向后才能登记，不冒充 workflow decide 卡，也不轮询。

**E-route-run**（合法未决 spec 路由，用户已指定执行；已获实际所需方向）：

```json
["route","--task","demo-task","--route","spec","--decision","run"]
```

四问：足：最小运行；准：cmdRoute；歧：不代表 Provider 完成；短：无 basis。

**E-route-skip**（合法 E2E 路由，有真实合成的适用性依据；已获实际所需方向）：

```json
["route","--task","demo-task","--route","e2e","--decision","skip","--basis","docs/applicability.md 第2节说明无可运行端到端入口"]
```

四问：足：跳过依据；准：目标→P2 非空白；歧：不伪造实际文件；短：一句可定位。

### 3.3 成员命令（2 个）

#### deliver

证据：[validateDeliveryPayload:242–292](../../runtime-v3/intake.mjs#L242-L292)、[deliverLocked:296–476](../../runtime-v3/intake.mjs#L296-L476)、[原 collectList](../../runtime-v3/cli.mjs#L23-L27)，目标增加 P0-4 完整清单安全形状。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task、P-key（Owner 派单原 key）；--outcome* delivered\|blocked；--summary* 非空完整句，先结论，再实际核验证据、未覆盖和制品位置。检查与事实如实，不把未运行写成通过。 | 足：必填/角色/报告；准：validateDeliveryPayload 与固定契约；歧：blocked 非交卷通过；短：一句话。 |
| --paths+：每文件一旗，兼容单值逗号分隔旧写法（逗号一律作分隔，不能表示文件名字面逗号）；禁止一个 --paths 后再放无旗路径（P0 会拒绝）。--paths-json?（目标 P0）：完整 JSON 字符串数组，可无损表示带逗号文件名；不得与 --paths 混用。缺省清单 []。两者都是本包当前阶段完整清单，不是本次变更清单。 | 足：全部形状/默认/旧兼容；准：目标→P0-4/validateDeliveryPayload；歧：CSV 中逗号是分隔，含逗号用 JSON；短：首选单一 JSON，不回显冗长清单。 |
| path 为本派单允许、稳定可读的项目内真实相对文件；不可目录/链接/越界/重复或与别包有效产物冲突。保留旧制品要重新列全，未列入即移出有效清单（不删磁盘文件）。delivered 若有 writable 不能空清单；获准无文件的说明交付可空。blocked 必须空且不替换上一有效清单。 | 足：清单语义与权限；准：intake 271–328；歧：空不是略去存量；短：只留高风险约束。 |
| --checks?：JSON 数组 [{name,result}]，name 非空且唯一，result=pass\|fail\|not-run；缺省 []。--unresolved?：非空白字符串的 JSON 数组，缺省 []，说明未解决项/取证路径。 | 足：嵌套校验与默认；准：validateDeliveryPayload；歧：checks=fail 是实况不是伪装通过；短：2 个形状。 |
| 成功凭 accepted:true、reportId、ver；逐项核对 registered（path/digest）、manifest、added/removed（有变化才出现；幂等回执可无 added/removed），意外漏列从原合法 key 重交完整集合。完全同 payload+字节可 idempotent:true，变化形成新 ver。blocked 凭回执保留旧基线，不再登记制品。 | 足：登记后检查与重试；准：intake 354–355,466–476；歧：不要求顶层 ok:true；短：无内部摘要算法。 |
| 拒绝按 reasons/fix 同步纠正。范围/必要性争议停止依赖工作，以 blocked+空 paths 如实报 Lead；不先改范围外、不额外造方案。已作废/已结清 key 不再重交，需 Lead 合法新派；迟到活动可能使旧写者解除失效，不能靠换 key 或绕过报错。 | 足：失败出口；准：intake 296–328/recordRejectedActivity；歧：拒绝不一概零日志（安全活动记录保留）；短：无死门/不扩权。 |

**E-deliver**（当前 Owner key 已授权两个存在的文件；这就是本包完整集合）：

```json
["deliver","--task","demo-task","--key","d1-000001","--outcome","delivered","--summary","完成方案并核对约定范围，未运行实施测试。","--paths","docs/a.md","--paths","docs/b.md","--checks","[{\"name\":\"文案核对\",\"result\":\"pass\"},{\"name\":\"实施测试\",\"result\":\"not-run\"}]","--unresolved","[\"实施验证留后续\"]"]
```

四问：足：重复路径/检查/未解决；准：intake 形状；歧：两文件都登记且未测不谎报；短：最少两个路径展示区别。


**E-deliver-csv**（两个普通不含逗号文件，当前包完整清单）：

```json
["deliver","--task","demo-task","--key","d1-000001","--outcome","delivered","--summary","完成两份已授权文档。","--paths","docs/a.md,docs/b.md"]
```

四问：足：兼容写法；准：目标→P0 保留旧 CSV；歧：非一个带逗号文件；短：单 token。


**E-deliver-comma**（两个实际存在的已授权文件，其中第二个文件名有逗号；修复后目标）：

```json
["deliver","--task","demo-task","--key","d1-000001","--outcome","delivered","--summary","完成方案及附表。","--paths-json","[\"docs/a.md\",\"docs/table,part.md\"]"]
```

四问：足：可无损文件名；准：目标→P0-4；歧：JSON 字符串数组而非 CSV；短：单参数。


**E-deliver-blocked**（真实授权争议，仍有效 Owner key）：

```json
["deliver","--task","demo-task","--key","d1-000001","--outcome","blocked","--summary","完成定义需额外授权，已停止依赖工作并保留原制品。","--unresolved","[\"需确认是否允许新增文档\"]"]
```

四问：足：阻塞报告可登记；准：intake blocked；歧：省路径保留旧清单；短：不造无意义 --paths。

#### review

证据：[validateScope/verdictCombinationError:495–539](../../runtime-v3/intake.mjs#L495-L539)、[reviewLocked:541–733](../../runtime-v3/intake.mjs#L541-L733)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task、P-key（实际非作者 Challenger/Expert 派单）；--recommendation* accept\|rework\|escalate，评价本版交付而非产品好坏。--summary* 非空完整句，主结论、证据及必要未覆盖。 | 足：必填与语义；准：reviewLocked；歧：产品发现不必让审查 Owner 修产品；短：共用角色。 |
| --findings? JSON 数组，缺省 []。每项仅 {severity,statement,disposition?,scope?}；severity=info\|risk\|blocker，statement 非空可定位；disposition=must-fix\|context，省略不是返工范围。旧 package/packages 拒绝。 | 足：全键/枚举；准：FINDING_FIELDS/617–626；歧：severity=blocker 本身不触发返工；短：一形状。 |
| must-fix 每条必须显式 scope：{"kind":"all-covered"}（不带 ids）或 {"kind":"packages","ids":["alpha"]}（非空、唯一、精确属于当次被审有效交付集合，不能点只计划未交付包）。单 Owner 只能 all-covered。context 可省 scope，如给也须合法。 | 足：正确 scope 的条件；准：validateScope/reviewableIds；歧：scope 非所有 findings 无条件必填；短：两个 JSON 模板。 |
| Challenger rework 至少一条 must-fix；accept 不带 must-fix；escalate 表待用户。技术返工以 Expert verdict=rework 为准，至少一条 must-fix；verdict=accept 禁 must-fix。所有返工目标为 must-fix scope 并集，一条 all-covered 即此次全被审。context 不扩返工。 | 足：两角色规则；准：intake 630–667/waves；歧：Expert accept×rework 合法；短：矩阵列下。 |
| --verdict：Expert 必填对象 {outcome,rationale,confidence,recommendedAction,risks?}，Challenger 省略该参数（现实现非 null 才触发不允许 verdict 的校验）。outcome=accept\|rework\|choose-option\|need-more-evidence\|escalate-to-user；rationale、recommendedAction 非空文本；confidence=low\|medium\|high；risks 如给为每项非空字符串的数组（可 []）。未知键拒绝。 | 足：完整对象及默认；准：VERDICT_FIELDS/630–659；歧：confidence 非数值，推荐动作非新授权；短：一模板。 |
| 评审时锁内核对已冻结的被审基线身份及全部当前登记摘要。不匹配不登记报告：成员 restore/合法重交，或 Lead 获用户确认后 refresh-artifacts；被审基线身份变化需新评审 key。 | 足：处理失鲜；准：intake 580–588,671–692；歧：不在旧 key 上冒认新制品；短：区分恢复与刷新。 |
| 回执 accepted:true、reportId、ver、reviewedDigest（以及可选 idempotent）；相同 payload 幂等，修改生成 ver+1。登记不是人工门批准，Lead 按证据推进，不改技术结论。 | 足：成功凭证；准：intake 705–733；歧：reviewedDigest 非调用方输入；短：4 字段。 |

**Expert 15 格结论（仅结论配对，其他字段仍须通过校验；不得改语义只为通过）**

| recommendation\verdict.outcome | accept | rework | choose-option | need-more-evidence | escalate-to-user |
|---|---|---|---|---|---|
| accept | 通过，无 must-fix | 返工，须 scoped must-fix | 待用户 | 待用户 | 待用户 |
| rework | 拒绝：矛盾 | 返工，须 scoped must-fix | 待用户 | 待用户 | 待用户 |
| escalate | 拒绝：矛盾 | 拒绝：矛盾 | 待用户 | 待用户 | 待用户 |

四问逐格由下列规则覆盖：3 个拒绝格的修复是按真实技术结论改匹配 recommendation 或 verdict，而非强行 accept；2 个 rework 格必须返工并给 scope；1 个 accept 格不得 must-fix；9 个待决格均不是技术通过，不因 recommendation=accept 而过门。足：15 格全列且有附加条件；准：verdictCombinationError 仅三个冲突+后置 must-fix 校验；歧：矩阵描述合法组合，不把待决当 accept 或规定唯一写法；短：5 列×3 行替代十五段重复。后续机械门逐格核对，拒绝错配、合法格及附加条件分别测。


**E-review-accept**（实际 Challenger 派单，基线字节一致）：

```json
["review","--task","demo-task","--key","d2-000002","--recommendation","accept","--summary","本版方案已覆盖约定范围，所查接缝一致。"]
```

四问：足：接受最小形状；准：无 verdict/findings 合法；歧：不是产品全无缺陷；短：四必填。


**E-review-rework**（多包 Challenger 本次已审 alpha、beta，二者有效报告在场，仅 alpha 需返工）：

```json
["review","--task","demo-task","--key","d2-000002","--recommendation","rework","--summary","alpha 草稿缺少验证办法，须补齐。","--findings","[{\"severity\":\"blocker\",\"statement\":\"alpha 的 docs/a.md 第3节缺验收证据定义\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"packages\",\"ids\":[\"alpha\"]}}]"]
```

四问：足：点名合法范围；准：validateScope；歧：beta 不随返工；短：一 finding。


**E-review-single**（实际单 Owner Challenger）：

```json
["review","--task","demo-task","--key","d2-000002","--recommendation","rework","--summary","本版方案缺恢复方法。","--findings","[{\"severity\":\"blocker\",\"statement\":\"恢复章节未定义失败处理\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]"]
```

四问：足：全组形状；准：validateScope；歧：无 ids；短：仅一次。


**E-review-expert**（实际 Expert 派单、冻结基线有效，独立评审与技术裁决结论不同）：

```json
["review","--task","demo-task","--key","d2-000002","--recommendation","accept","--summary","审查可定位，但技术接缝仍须修订。","--findings","[{\"severity\":\"blocker\",\"statement\":\"参数说明与校验不一致\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]","--verdict","{\"outcome\":\"rework\",\"rationale\":\"参数说明遗漏条件，导致无法恢复\",\"confidence\":\"high\",\"recommendedAction\":\"按 must-fix 返工并重新复核\",\"risks\":[\"当前调用可能被拒绝\"]}"]
```

四问：足：完整 verdict + accept×rework；准：矩阵合法；歧：不是纯通过；短：只一个 finding。


**E-review-expert-accept**（实际 Expert 派单，结论真实确定）：

```json
["review","--task","demo-task","--key","d2-000002","--recommendation","accept","--summary","接缝与已批准合同一致。","--verdict","{\"outcome\":\"accept\",\"rationale\":\"逐项核对接口和恢复路径一致\",\"confidence\":\"high\",\"recommendedAction\":\"按现行门禁继续\"}"]
```

四问：足：最小 Expert 通过；准：必填四键；歧：不可漏 verdict；短：无非必要 risks。


**E-review-escalate**（实际 Expert 派单且需要更多证据；Challenger 分支用前两参数与 summary，去掉 verdict）：

```json
["review","--task","demo-task","--key","d2-000002","--recommendation","escalate","--summary","新增授权存在分歧，需要用户确定。","--verdict","{\"outcome\":\"need-more-evidence\",\"rationale\":\"现有记录不能证明额外范围获批\",\"confidence\":\"medium\",\"recommendedAction\":\"暂停依赖工作，核对用户明确授权\"}"]
```

四问：足：待决形状；准：矩阵合法；歧：不是返工自动重派；短：不强造 must-fix。

### 3.4 核验、配置、恢复与历史操作（11 个）

#### gate

证据：[cmdGate:4254–4277](../../runtime-v3/cli.mjs#L4254-L4277)、[gate.mjs](../../runtime-v3/gate.mjs)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；唯一业务参数，只读门禁及 blocker/evidence/recovery。按返回项补实际制品、独立评审/裁决与人工门，不代答；不写任务，不用 gate 代替推进。 | 足：输入与处理；准：cmdGate/gateCheck；歧：检查通过非自动流转；短：仅一参数。 |

**E-gate**（已有任务，核对阶段验收）：

```json
["gate","--task","demo-task"]
```

四问：足：可执行；准：cmdGate；歧：查询；短：仅 task。

#### models

证据：[cmdModels:5382–5393](../../runtime-v3/cli.mjs#L5382-L5393)、[dsh-map.mjs:97–186](../../runtime-v3/dsh-map.mjs#L97-L186)、[settings.js:8–50](../../dsh/settings.js#L8-L50)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| 无业务参数。返回当前调用快照 source、entryId、profile、tiers（junior/senior/expert 候选与选中首位/未解析）、warnings。ok:true 可含 unresolved，不能视为可创建。任务实际模型查 roles/plan。 | 足：输出与用途；准：cmdModels；歧：不是模型可用性证明；短：不枚举私有候选。 |
| DSH 从当前 profile 插件 Config 的 tiers 逐次给快照，不手拼配置、不读取旧设置或项目旧映射。无插件终端由调用方显式供 TW_DSH_CONFIG 对象 JSON，键只 tiers/entryId/profile；entryId="team-work-dsh"，profile 为来源标识或 "unresolved"。 | 足：配置来源；准：readDshConfigSnapshot/resolveTiers；歧：跨项目的 profile 不是项目配置；短：一来源。 |
| tiers 只 junior/senior/expert，每档候选 {provider,model,effort?,family?} 或非空候选数组，provider/model 非空；effort/family 如给非空，effort 禁 none；不设则省略，候选 family 缺省从 model 前缀推导。配置开始时 DSH 表单要求三档；终端缺档按对应档 unresolved，未知档导致整体 unresolved。宿主精确模型/effort 权限另核。 | 足：与 ModelRef 键差别/缺省完整；准：normalizeCandidate/validateTierSettings/settings Config；歧：候选 model 不是 modelName，schema 接受≠宿主可用；短：不抄真实 model。 |
| 普通委派选档查该结果；精准查 list_subagent_models(provider,model)，目录未列不等于禁止；按原生 schema 与宿主允许配置传 model/provider/reasoning_effort。正式派发不根据 models 的新候选重选。 | 足：下一动作；准：modelRefForDispatch/宿主工具契约；歧：普通选择非任务角色修改；短：规则另见 Skill。 |

**E-models**（当前调用配置快照可用或 unresolved，均只读）：

```json
["models"]
```

四问：足：零参数；准：cmdModels；歧：查询不写配置；短：最小。

**E-config**（仅合成终端夹具的环境变量 TW_DSH_CONFIG JSON 值，不是 tw args；DSH 不手配此变量）：

```json
{"tiers":{"junior":{"provider":"sample-provider","model":"sample-model-basic"},"senior":[{"provider":"sample-provider","model":"sample-model-main","effort":"high"}],"expert":{"provider":"sample-provider","model":"sample-model-review"}},"entryId":"team-work-dsh","profile":"fixture-profile"}
```

四问：足：快照三档及配置形状；准：resolveTiers/validateTierSettings；歧：仅假模型，用于隔离 stub，非真实宿主选模保证；短：单对象与单候选数组各展示一次。

#### init

证据：[syncUserRules/cmdInit:5433–5606](../../runtime-v3/cli.mjs#L5433-L5606)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| --force（可选布尔开关，无值、默认 false）。默认逐目标保留已有内容；force 只替换 .dsh/skills/ 中 team-work-v3、clarity-writing、clarity-review 三目录与 clarity-guidance/output-standard.md 单文件；不清理其他文件、不创建任务/配置。 | 足：唯一参数和写范围；准：cmdInit；歧：--force false 应拒绝 P0，不是保护；短：四目标。 |
| 另同步用户公共规则默认件：缺失补齐，未改过旧默认升级，用户改过的保留并写 .default.md 旁路建议，force 也不覆盖用户规则。不默认碰用户自定义文件。 | 足：额外写盘；准：syncUserRules；歧：技能覆盖非规则覆盖；短：不列 hash 文件。 |
| 检查每个目标 action（installed/skipped/unavailable 等实际值）与公共规则同步结果；ok 不证明所有资源同版。缺/坏源或写失败保留原有内容与回执给出的恢复材料，检查资源/权限后重试，force 需实际用户授权。 | 足：回执与失败；准：cmdInit 暂存校验/恢复；歧：跳过不等于已更新；短：少量关键字段。 |

**E-init**（用户明确安装，合成项目和公共规则根隔离）：

```json
["init"]
```

四问：足：默认保留；准：cmdInit；歧：本命令会写资源；短：无参数。


**E-init-force**（用户明确替换四目标且已核对备份；合成隔离环境）：

```json
["init","--force"]
```

四问：足：强制分支；准：目标→P0 布尔校验；歧：不给 false；短：唯一旗。

#### restore

证据：[readSnapshotBytes/cmdRestore/restoreExecute:3482–3638](../../runtime-v3/cli.mjs#L3482-L3638)、[store loadTask 派生索引](../../runtime-v3/store.mjs#L345-L360)，目标修复 P0-1。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；--path* 项目内目标文件相对路径，必须对应可核验报告版本。--list（布尔）列版本；若同时给 --source 仍按原实现列表优先，不写文件，建议分开调用。缺省从该路径当前有效清单的最新未作废基线恢复，如无当前项或其快照坏则拒绝（不悄悄回退历史）。 | 足：三分支与保守默认；准：目标→P0-1/restoreExecute；歧：不是任意本地文件备份；短：无额外版本参数。 |
| --list：只读，含坏派生索引也不得写盘。versions 仅列通过摘要/格式核验的非作废版本，source=reportId@ver；坏/缺快照另列 brokenVersions（含实际 source/current 与原因/修复，不可用，complete:false），不把未核验项冒充可选版本；notInCurrentManifest 表示路径不属当前有效清单。 | 足：如何选版本；准：目标→P0-1；歧：坏快照不是可恢复项，空 versions≠无历史；短：3 个关键字段。 |
| --source?：用户明确选择的 versions[].source（如 deliver-d1-000001@1）；兼容裸 reportId 按原匹配顺序选择，推荐从 list 复制精确 reportId@ver 避免歧义。写前核快照与既有项目路径保护，不能覆盖目录或符号链接。恢复只写原始文件字节，不改有效清单。历史版本若不匹配当前基线仍不通过门禁；需合法重交或授权刷新。 | 足：输入与影响；准：restoreExecute 3594–3633；歧：不回滚任务状态；短：一个格式。 |
| 回执 restored/fromReport 或 source、digest、可选 baselineMismatch；list 仅查询。恢复会覆盖工作区文件，先核用户需要保留的修改/明确选择及没有正在写入的旧写者；无可验证快照保留原文件，核对可信备份，不生成假摘要。归档后历史已清理不可 restore。 | 足：核验/停止条件；准：restore/归档合同；歧：动作非物理停写；短：不教修改快照。 |

**E-restore-list**（当前有有效或坏历史快照的活动任务）：

```json
["restore","--task","demo-task","--path","docs/a.md","--list"]
```

四问：足：纯查；准：目标→P0；歧：不写回坏索引；短：无 source。


**E-restore**（当前有效基线快照自洽，实际需要恢复且无写者冲突）：

```json
["restore","--task","demo-task","--path","docs/a.md"]
```

四问：足：默认恢复；准：restoreExecute；歧：只当前有效；短：不选历史。


**E-restore-historical**（list 实际返回该历史可用项，用户明确选择并核旧写者；取实际 source）：

```json
["restore","--task","demo-task","--path","docs/a.md","--source","deliver-d1-000001@1"]
```

四问：足：精确源；准：restoreExecute；歧：旧字节非新登记；短：一选项。

#### refresh-artifacts

证据：[cmdRefreshArtifacts:3641–3767](../../runtime-v3/cli.mjs#L3641-L3767)、[动态前置:2879–2880](../../runtime-v3/cli.mjs#L2879-L2880)、[decideRefreshCard:2933 起](../../runtime-v3/cli.mjs#L2933-L3092)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；--reason* 非空用户明确刷新动机（只为卡与审计，不是批准）；--package? 多包必须指定一个活动包，单 Owner 必须省略。已有可核验授权范围和一致意图基准（历史例外按实际卡绑定旧范围）。 | 足：条件必填/禁用；准：3642–3674；歧：不能顺带登记别包/扩大范围；短：一个分支。 |
| --paths-json? 完整候选路径 JSON 字符串数组；省略用当前有效报告完整路径集，无有效报告须显式给全量。不扫描目录、不按增量覆盖；空 [] 不能刷新（已授权产物的候选清单必须非空）。稳定字节、路径归属和唯一性须通过。 | 足：缺省/空与完整集合；准：3686–3718；歧：未知原摘要与无原文件不同；短：不重复 deliver CSV。 |
| 评审在途时：当前代码仍可准备刷新卡，但确认阶段动态重验，返回的 readiness/blockers 可指 REVIEW_INFLIGHT，实际确认拒绝。先等评审合法结束再核前置，或按原卡允许的取消路径收口；不把签卡当能确认。保留既有守卫，本轮不前移为新准备拒绝。 | 足：准确读回执及恢复；准：describePendingCards/decideRefreshCard:2879–2880,3002–3004；歧：可签不等可确认，不把旧文“拒签”说成实现；短：仅两阶段区别。 |
| 准备返回 artifact-refresh 确认卡，把新增/保留/移出、原/当前字节 SHA、待审与重评影响完整呈现给用户，按实际卡 ID/选项 decide 后才登记新基线；只登记 Lead 来源快照，不替 Owner 改文件或评审。内容与授权失鲜按原取消/重签路径，不复用旧确认。 | 足：确认与后果；准：decideRefreshCard；歧：刷新不等于通过；短：呈现细则转 lead decision。 |

**E-refresh**（多包 alpha 真实范围覆盖两文件、授权可验、无在途评审）：

```json
["refresh-artifacts","--task","demo-task","--package","alpha","--paths-json","[\"docs/a.md\",\"docs/table,part.md\"]","--reason","用户明确要求将这两份当前文档纳入待审基线"]
```

四问：足：包/完整路径/理由；准：cmdRefreshArtifacts；歧：返回确认卡非直接登记；短：一包。


**E-refresh-current**（单 Owner 有有效清单、授权可验、无在途评审）：

```json
["refresh-artifacts","--task","demo-task","--reason","用户要求核对现有文件的新版本"]
```

四问：足：缺省现有清单；准：cmdRefreshArtifacts；歧：不可猜目录；短：不提供 package。

#### retire

证据：[cmdRetire:3839–3873](../../runtime-v3/cli.mjs#L3839-L3873)、[writerSafetyOf](../../runtime-v3/cli.mjs#L533-L591)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；--wave*：实际未结波 waveId（wvN），从 run/wait-inflight 取，不是 key；--reason* 非空作废原因。仅 Lead。已结波拒绝，已作废幂等。 | 足：必填和状态；准：cmdRetire；歧：整波作废非单派单；短：不猜历史键。 |
| 作废回执 supersededKeys、writerSafety；相关包回退上一有效完整清单，历史报告、映射与磁盘文件保留。不证明旧会话停写：重叠新派之前须实际核实；不确定先停或走 release-writer 的已核实手续。 | 足：写盘影响与后续；准：cmdRetire 3860–3873；歧：回退清单不是恢复字节/物理撤权；短：保留核心警告。 |

**E-retire**（Lead 实际有未结 wv1，已获适用授权；仍须核旧写者安全）：

```json
["retire","--task","demo-task","--wave","wv1","--reason","已核实本轮需作废，保留原记录待后续恢复"]
```

四问：足：最小形状；准：cmdRetire；歧：未宣称已停写；短：不带手工 key。

#### release-writer

证据：[cmdReleaseWriter:5324–5380](../../runtime-v3/cli.mjs#L5324-L5380)、[writerSafetyOf](../../runtime-v3/cli.mjs#L533-L591)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task、P-key（已作废 Owner 旧派单）；--reason* 非空说明，两分支都要。登记：--quote* 非空真实用户原话，--method? 非空实际核实方式，缺省“人工核实停写”；撤销：--revoke（开关），不得与 quote/method 同时用。 | 足：互斥/共同必填；准：cmdReleaseWriter/P2 修 fix；歧：revoke 不需 quote；短：两个分支。 |
| 解除前必须实际核实旧写者已停写或被撤权、旧范围/会话归属可验证且无未结派单在用同会话；工具登记 callerReported 意味调用者报告，不是机器停写凭证。不确定不得解除。 | 足：条件；准：cmdReleaseWriter/release checks；歧：不能靠一句推测；短：不引导伪造证据。 |
| 同会话迟到活动/新报告或撤销使解除失效；有新活动先暂停重叠范围重验，不盲目重派。回执 idempotent、sessionId、callerReported 或 revoked:true；不抹除旧历史。 | 足：失效/回执；准：releasedKeys/recordRejectedActivity；歧：解除不是永久白名单；短：不列事件序。 |

**E-release**（合成已作废 Owner，旧会话/范围可验、无未结复用，真实夹具用户与撤权事实齐备）：

```json
["release-writer","--task","demo-task","--key","d1-000001","--quote","旧写者已停止并撤销写入权限，可以登记解除。","--reason","用户确认且已实际核对旧写者停写","--method","核对原会话活动和写入权限撤销"]
```

四问：足：实际证据与理由；准：cmdReleaseWriter；歧：夹具原话不能照抄为真实核实；短：仅两必填和可选方法。


**E-release-revoke**（已有解除或需幂等撤销的已作废 Owner）：

```json
["release-writer","--task","demo-task","--key","d1-000001","--revoke","--reason","发现需重新核对旧写者状态"]
```

四问：足：撤销形状；准：cmdReleaseWriter；歧：不带 quote/method；短：单布尔。

#### dispatch-abort

证据：[cmdDispatchAbort:5297–5321](../../runtime-v3/cli.mjs#L5297-L5321)、[dsh/subagent-session.js 预检白名单](../../dsh/subagent-session.js#L140-L150)、[tw-dispatch 逐项恢复](../../dsh/tw-dispatch.js#L278-L520)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task、P-key；--code? 预检的实际错误码；--reason? 非空失败原因，缺省说明创建前预检失败、尚未启动。不把这些字段作为调用者可自证未启动的权限。 | 足：所有输入；准：cmdDispatchAbort；歧：code 字符串不是安全许可；短：一个缺省。 |
| 仅绑定层确认无创建副作用、受控 managedBy=dsh-dispatch 的未登记首派、非续派/非人工门返工因果、无报告/映射且命中预检白名单时自动用；不用于已创建、创建结果未知或终端普通手工派单。 | 足：适用面；准：cmdDispatchAbort 与绑定层白名单；歧：工具不凭自由码证明未创建；短：条件分一段。 |
| 回执 aborted:true/idempotent；修正实际失败（模型/配置/宿主）后走正常推进取新波，无需 retire；已登记/已有报告/不合资格则保留原事实，核对在途后合法恢复。 | 足：退出路径；准：cmdDispatchAbort；歧：不回收未知会话；短：不列手工步骤。 |

**E-abort-internal**（仅绑定层隔离夹具已命中预检失败且持正确派单锁，全部资格满足后自动发此参数；非 Lead 手动范例）：

```json
["dispatch-abort","--task","demo-task","--key","d1-000001","--code","TW_SUB_MODEL_INVALID","--reason","合成预检拒绝，确认未创建也未登记"]
```

四问：足：可解析内部样例；准：实际 precheck 白名单；歧：不授权模型手工结清；短：只示意接口。

#### migrate

证据：[cmdMigrate:3884–4077](../../runtime-v3/cli.mjs#L3884-L4077)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；无其他业务参数。仅既有旧任务迁移，追加 wave-assigned/冲突选择等事实，不改历史行；可验证且符合条件的旧文本摘要报告转换新字节快照/报告版本并更新派生索引，不是只读。 | 足：写盘影响；准：cmdMigrate；歧：赋号非完整协议转换；短：不展示算法。 |
| 先核对备份与迁移范围；冲突返回 awaiting-user、真实 choices、decisionId，完整呈现后 decide 再 migrate；未决卡、在途波或坏账本可回 ok:true 且 protocolMigration.halted，先解决对应前置，不盲目重复。 | 足：停滞及退出（P2）；准：3884–3987；歧：ok:true 非完成；短：原卡恢复。 |
| 检查 assignedWaves、projectionBefore/After、equivalent 与 protocolMigration.migrated/skipped/unchanged/halted；skipped 给实际原因，无法验证旧快照/字节不猜迁移。equivalent 只证明报告的投影对比，不替代人工冲突处理。 | 足：核验字段；准：3976–4076；歧：幂等“无需”不等于所有历史均已迁；短：关键字段清单。 |

**E-migrate**（旧任务隔离夹具，用户授权迁移；无未决/在途的成功分支，另测冲突/停止）：

```json
["migrate","--task","demo-task"]
```

四问：足：所有参数；准：cmdMigrate；歧：有写盘，不默认自动跑；短：仅任务。

#### archive

证据：[cmdArchive:4373–4459](../../runtime-v3/cli.mjs#L4373-L4459)，P0-2 修复未预先披露不可逆清理。只增加最小预检与布尔确认开关，不新增审批凭证、跨时状态跟踪或一般异常防御。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task。默认 tw archive --task <名> 为只读归档影响预检（ok:false、ARCHIVE_CONFIRM_REQUIRED 表示待确认）：说明 form=completed 或 partial、保留 kept、清理 cleaned，以及活动历史清理后不可再 restore、不能继续原任务。未完成任务可明确停止并归 partial，不冒称完成。 | 足：预先知悉范围/代价；准：目标→P0-2/原归档行为；歧：默认不删除、不等整任务备份；短：三个实际披露项。 |
| --confirm（布尔开关，默认 false，无值）：仅在用户实际看过完整预检且明确同意不可逆清理、Lead 已核实适宜停止/归档后传入，执行原有归档流程。实际状态/拟清理范围变化先重新核实用户方向；不以该开关冒充既有人工门批准。已归档回既有归档卡幂等。 | 足：两步确认；准：目标→P0-2；歧：不是指纹/决定卡 ID 或额外授权机制；短：单一开关，保留真实人确认。 |
| 保留有效制品快照字节的归档副本、精简 manifest（含有效 reviews）、decisions、journal-summary；活动 reports/、snapshots/ 与运行态递归清理，原工程文件不删除。归档后活动历史不可恢复。 | 足：实际保留/删失；准：cmdArchive 4393–4450；歧：partial 也不能 restore 历史；短：按类别一次。 |
| 执行后看 archivedTo、form、kept/cleaned 等实际回执；归档中断/路径冲突或摘要不可核验时保留原事实，按现有诊断核证恢复，不擅删两边。不要在旧写者仍活动时人为决定清理，不把本次预检当物理撤权。 | 足：成功判据及既有恢复；准：cmdArchive/现有人工纪律；歧：没有新增 writer/未结波的机械归档拦截；短：保留原失败出口。 |

**E-archive-preview**（活动任务，用户正在考虑归档）：

```json
["archive","--task","demo-task"]
```

四问：足：预检披露；准：目标→P0；歧：不执行归档；短：无确认开关。

**E-archive-confirm**（已实际呈现预检并获真实用户同意，已核对适宜归档；仅隔离夹具）：

```json
["archive","--task","demo-task","--confirm"]
```

四问：足：执行两步新契约；准：目标→P0-2 布尔；歧：不给 true/false 值、无需拼凭证；短：唯一新增旗。

#### agent-map

证据：[cmdAgentMap:4937–4993](../../runtime-v3/cli.mjs#L4937-L4993)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task、P-key；--agent*：宿主实际非空会话 ID，无前后空格。废弃 --model-hint 拒绝；模型来自 roles/包级 ModelRef，不从标签/子代理名反查。 | 足：实际输入；准：cmdAgentMap；歧：agent 不是模型、不是角色；短：三必填。 |
| DSH 原生绑定内部完成；无插件终端编排者只为实际派单登记可信身份。已作废/结清拒绝，已有有效报告返回 status:reported；同映射幂等，不允许不同 ID 覆盖，旧 writer/requiresFreshSession/续派约束须满足。 | 足：合法映射时机；准：4937–4993；歧：不能手动换 ID 绕过；短：不抄宿主对账。 |
| ok:true、status:active、agentId、idempotent 仅确认登记，不确认收单；reported 不新建/不投递。不可核验账本保留原映射，恢复可信原记录后重验。 | 足：判据；准：cmdAgentMap/checkMapping；歧：登记成功非消息已收到；短：四字段。 |

**E-map-internal**（仅终端编排合成派单且该实际会话合法存在、映射未登记，无旧写者冲突；DSH 用绑定生成确定性 ID 不照抄）：

```json
["agent-map","--task","demo-task","--key","d1-000001","--agent","session-fixture-01"]
```

四问：足：有效字段；准：cmdAgentMap；歧：不伪造确定性宿主 ID；短：三值。

### 3.5 主题帮助：tw-dispatch（不读取/附带旧编排文档）

证据：[原生参数与桥接](../../dsh/tw-dispatch.js#L203-L259)、[nextActionFor](../../dsh/tw-dispatch.js#L92-L109)、[decisionOutput](../../dsh/tw-dispatch.js#L122-L146)、[回执对账](../../dsh/tw-dispatch.js#L278-L524)、[旧主题直接读整文](../../runtime-v3/cli.mjs#L6489-L6567)。新主题返回本设计的目标文本与参数结构；不再有 packageReference.content，不要求引用目录存在。与原生 schema 同一参数定义/文案来源，跨端差异明确。输出仍有 stopAndNextAction、sessionReconciliation（只说明调用者需知道的恢复，不要求模型自己执行锁/对账算法）、examples、seeAlso。建议目标紧凑 JSON ≤8 KiB（改前 33,312 B），规模受必要恢复覆盖约束，不能为减重省略安全出口。

| 条目 | 目标文案 | 四问（足／准／歧／短） |
|---|---|---|
| T-dispatch-1 | DSH 原生 tw-dispatch({task,note?,writables?,userDirection?})；参数按 S0-9～15 展开，范围及 kind 按 P-writable/P-kind；userDirection 可认领实际准备的单 Owner writable，使用 {quote,fields}，其余合同改动走 open/intent/roles/plan。 | 足：完整输入/局限；准：目标→P1-9 及 prepareOwnerWritable；歧：与 CLI 的 flags 不同；短：共用文本。 |
| T-dispatch-2 | 终端没有原生工具：用 tw dispatch-plan（--json 可选），其返回计划需要真实编排投递/登记，不会自己建会话。DSH 不要直接用 dispatch-plan 代替 tw-dispatch；否则已开波可能无人收到。 | 足：两端动作；准：cmdDispatchPlan/原生桥接；歧：透传能力不等代办；短：一核心差异。 |
| T-dispatch-out | task、stage 为任务与当前阶段（归档可 null）；ok 仅本次调用状态。card 透传真实停止卡，pendingDecisions/staleDecisions/needsDecisionId/blockedPackages 来自核验事实；failures 为实际失败数（非零时可见），code/message/fix 为实际问题，presentation/note 为原适用提示。dispatched 是新派批各项结果，inflight 是原在途批对账结果；字段由调用该批的实际入口决定，不能由 stop 反推，逐项可有失败/等待/未送达，sessionId/action 等按实际在场。 | 足：各顶层字段及数组身份；准：TW_DISPATCH_OUTPUT_SCHEMA/decisionOutput/513–524；歧：dispatched 不是全部已送，stop:wait-inflight 也可含 dispatched；短：同源 schema 描述按此替换。 |
| T-dispatch-3 | 先读实际在场的 dispatched 或 inflight：新派批返回 dispatched（通常 stop:null；若 nextAction 为 wait-prior-turn，stop 也为 wait-inflight）；原在途入口返回 inflight 且 stop:wait-inflight。两类均结合 nextAction、逐项证据及 failures 行动，ok:true 仍可能有失败；不因数组名或 stop 推断已收本轮。 | 足：两个入口及三种真实组合；准：tw-dispatch.js:514–521 isInflight 决定数组、nextAction 决定部分 stop；歧：stop:wait-inflight 不保证有 inflight，首次旧轮等待不得漏读 dispatched；短：只按实际在场字段读。 |
| T-dispatch-4 | stop:awaiting-user：不创建、不发送、不轮询、不代答。带决定卡 ID，用户答复后按 decide（多卡见 lead decision）；无 ID 且 card.next=re-scope，先明确受阻包方向，再按 plan --resolve-blocked/--blocked-ref 准备恢复；card.next=route 按 route。没有真实用户新输入时普通消息结束本轮。 | 足：3 分支出口；准：planStop/decisionOutput；歧：无 ID 非决定卡；短：只路由到命令。 |
| T-dispatch-5 | stop:blocked：看 code、card.blockers、recovery，保留有效制品解决前置；completed：停止派发，必要时请用户核归档影响；archived：已归档只读。停止卡不保证存在 nextAction。 | 足：其余 stop；准：cmdDispatchPlan；歧：完成无需虚构 complete nextAction；短：三句。 |
| T-dispatch-6 | nextAction:wait-children：非零未报告项全部有同会话本轮收单证据（receiptVerified），不保证活动、完成、通知一定到达。按适用短规则向用户简报后结束当前回合等通知。不要用 sleep/run 循环等成员。 | 足：正确等待；准：isHealthyInflightBatch/nextActionFor；歧：收单非验收，通知不是必达承诺；短：公共 note 整批一次。 |
| T-dispatch-7 | nextAction:wait-prior-turn：至少一项本轮未收单，但实际确认该项旧轮仍活跃且通知可达；其他项可能已核实收单/报告。只等相应旧轮，不补发其本轮；合法回合后重新对账。 | 足：与 wait-children 区别；准：liveUnreceived/nextActionFor；歧：部分项本轮未送而非全批收单；短：一动作。 |
| T-dispatch-8 | nextAction:recover：有不确定/失败项，或所有项已报告不需会话。若全已报告且无其他阻碍，重新推进下一波；否则按逐项 code/fix 核对，保留成功项、原映射及会话，不因整批重试未知创建/收单。 | 足：区分全部报告与异常；准：nextActionFor；歧：recover 非一律报失败/全重发；短：两分支。 |
| T-dispatch-9 | 逐项 action=reported（已报告，不创建/投递）；wait（本轮收单）、followup（续投）、recreated（同 ID 补建）、fresh_rebuilt（换模型或断链新会话全量重建）须同时有 receiptVerified:true、ok:true、有效 sessionId 才能认定收单；wait-prior-turn 不满足本轮。只有 accepted/messageId 或 registered 不够。 | 足：具体字段和动作；准：isHealthyInflightItem、reconcileItem；歧：accept 回执不是持久化正文核验；短：无需返回逐项长教条。 |
| T-dispatch-10 | 自动恢复由绑定层：先有限预检、登记后创建、重验冻结派单正文与会话；同父 live 收单只等，旧轮可证只等旧轮；冷同父按冻结轻提醒/增量/全量续投；确定不存在时才按合法目标补建。foreign/unknown、正文冲突、模型选择未确认、登记损坏一律核对原身份，不手工改 ID 或重拼派单。 | 足：会读恢复结果并守禁止；准：sessionReceived/reconcileItem；歧：缺收单不等于未创建；短：算法与锁序不要求模型执行。 |
| T-dispatch-11 | 受控未登记首派且绑定层已证明创建前白名单预检失败可自动 dispatch-abort；回执 aborted:true 后修配置再正常推进，无需 retire。其他创建结果未知/回执无法验证不能这样结清。旧重叠写者先真实停写或撤权再 release-writer；换模型按实际专用卡。 | 足：三类恢复及限制；准：precheck/abort/writerSafety；歧：不把人工门返工/续派当首派；短：细节转命令。 |
| T-dispatch-12 | 工具按派单锁→短任务锁重验，宿主 I/O 在任务锁外；不能证明跨崩溃恰好一次，缺日志/未命中不能证明迟到调用不存在。恢复需实际宿主对账，不用标签寻址。本工具无需模型重复执行锁/创建/登记流程。 | 足：必要残余风险；准：reconcileItem 与会话读；歧：不保证物理撤权或恰好一次；短：保留风险非算法。 |
| T-dispatch-13 | note 只是展示，缺省任务-角色-r轮；建议简短，不写 #；不是身份。普通委派或已存在会话的必要问询仍用原生 subagent/send_message，正式报告只由成员据派单工具登记。默认深度由宿主管，开启成员助手额外深度须用户明确允许。 | 足：标签/工具/深度；准：buildDispatchLabel/现行政策；歧：不自行提权，不要求改深度；短：不列各平台版本。 |

**E-native-dispatch**（单 Owner 设计任务，首派范围准备，原话明确该范围；仍可能有其他待确认字段）：

```json
{"task":"demo-task","writables":[{"path":"docs/a.md","kind":"design"}],"userDirection":{"quote":"单主责任务仅可写 docs/a.md，作为方案。","fields":{"writable":["docs/a.md:design"]}},"note":"方案草稿"}
```

四问：足：覆盖原生全部入参；准：映射 E-dispatch 的实际 argv，同一认领；歧：writables 的对象数组与 fields.writable 字符串数组不同；短：一条范围。

**E-native-none**（目标 P1，单 Owner 合法无产物、尚无批准上界）；**E-native-next**（多包计划/单 Owner 范围已准备或批准、收到新事件且无未决争议）：

```json
{"task":"demo-task","writables":"none"}
```

四问：足：明确无范围；准：目标→P1 映射 E-dispatch-none；歧：不是空数组；短：仅必要参数。

```json
{"task":"demo-task"}
```

四问：足：沿用；准：原生 execute；歧：不在 awaiting-user 轮询；短：最小。

跨端例子校验：E-native-dispatch 的转发除固定 --json/--managed-by dsh-dispatch 外与 E-dispatch 一致；note 仅标签不进入 CLI。原生 writables 先将两字段 trim、核验原非空条件、kind 无分隔冒号并保证字段往返同一；实际不能无损表达的项指明字段，拒 TW_DISPATCH_WRITABLES_INVALID、不调用 CLI。其他相对路径和写权仍交原 CLI 验证，不增额外路径防御或静默丢项。schema 与 execute 同源条件（包括 literal union），CLI 末冒号解析保持兼容。E-native-none 转发 --writable none（CLI E-dispatch-none），null 或伪 path:none 项不是合法哨兵，E-native-next 与 [] 都不生成 --writable。userDirection 除 JSON 序列化外不翻译内容，不凭空增加 fields。tw 原生 help 用 {"args":["help","tw-dispatch"]}，不是调用派发器来取得帮助；该数组经 CLI 主题分类。原生调用错误不使用 CLI flag 假装修复原生入参。实际宿主对 literal union schema 的支持尚未实测，任务 2 必须隔离验证；失败停并给证据，不以 [] 模拟 none。tw 子进程 timeout 为120秒，tw-dispatch 工具 timeout 为300秒且非并发安全（源码常量）；超时不证明没有副作用。绑定层 schema 仅描述真实能力，nextAction 收敛为 wait-children/wait-prior-turn/recover（移除未生成的 complete/needs-user-report），停止卡/失败项保留实际字段；schema 加 fix（顶层与逐项结构不改变其原状态语义）；dispatched 的说明为“新派批各项对账结果，可含未送达/失败”，inflight 为“由原在途入口获得的各项对账结果”。stop:wait-inflight 不约束只能有 inflight，按 T-dispatch-3 的组合校验。tw 的 args 仍字符串数组、不增加第二层业务 schema。

### 3.6 Lead / clarity 主题与真实规则来源（7 主题中的其余 6 项）

这里不复写独立 clarity 资源或用户定制规则，也不把旧参考文档抄进帮助。按 [rules.mjs:354–469,516–634](../../runtime-v3/rules.mjs#L354-L469) 和 [呈现函数](../../runtime-v3/cli.mjs#L223-L275) 读当前选择结果、提供可定位诊断。同一正文只输出一次（内容不因变短而篡改），常驻只导航。现有默认 Lead 规则、锁定职责、独立 clarity 文本与自动注入短节选均保留；本设计重构帮助呈现与主 Skill 取用点，不改定制权限和规则装载优先级。

| 主题与示例 argv | 目标文案 / 返回 | 四问（足／准／歧／短） |
|---|---|---|
| lead；["help","lead"] | Lead 开工通用规则：返回实际 lead/README.md 的合并正文 leadGeneralRules、来源层与 sourceFiles、complete/diagnostics；用户公共同名文件优先（空覆盖有效），缺失/读取异常按选择器回退包内默认，再追加项目同名文件。共用选择器不是宿主自选 Skill 内容。 | 足：规则和来源；准：resolveLeadGeneralRules；歧：不能用包内正文冒充用户生效规则；短：只通用，不带时点。 |
| lead decision；["help","lead","decision"] | 决定呈现：只返回 review 和 confirmation 两个适用段、固定 confirmationFactsHint（非定制层）、卡片事实及前置/失效处理导航（下表）、sourceFiles/complete/diagnostics；不再同时输出 rules+text+sections 的正文副本。真实人工审阅另用按需 clarity review；机械卡不用审阅规则。 | 足：选段及不可覆盖底线；准：splitDecisionRules/presentationText；歧：确认事实不是审阅建议；短：各段一份。 |
| lead dispatch；["help","lead","dispatch"] | 新派发简报：返回当前合并时点正文（每同名文件去重后顺序合并）与实际来源；仅说明安排/原因，不冒充已收单或已完成。 | 足：触发时机和规则；准：resolveLeadRules；歧：普通成员问询不是正式派报；短：只派发。 |
| lead progress；["help","lead","progress"] | 实际进展/完成呈现：返回当时规则正文与来源；按实际制品及评审证据说进展，不用工具术语代替研发结果。 | 足：时点；准：presentationText 出口；歧：run 查询不自动成为进展事件；短：仅当前段。 |
| clarity public；["help","clarity","public"] | 返回公共规范文件唯一完整必读标记内文本（sections[].text），读取/标记诊断和来源；不复制全部独立技能。 | 足：需要时得全文；准：inspectClarityHelp；歧：不是项目规则覆盖；短：只一必读段。 |
| clarity review；["help","clarity","review"] | 返回公共与审阅两个真实必读段，各一次；部分可读返回 ok:true,complete:false 及诊断，两部分不可用返回 ok:false；人工审阅卡自动只带同源 shortReview（≤160 码点），不自动装载完整独立技能。 | 足：依赖/失败形状；准：inspectClarityHelp/createClarityGuidanceReader；歧：未带入不等于通过；短：无 formatted/text 二次复制。 |

上述 argv 是可直接解析的 6 个主题例（每行已附四问），不接受裸 tw help clarity；陌生主题只能修正导航。Lead 时点规则同名基线优先及项目追加，CRLF 与外层空行规范化后完全相同的项目正文去重；Lead 总纲按现有规则是整文基线+追加，不能把时点去重机制虚称总纲已去重。成员规则按三标题段合并，固定契约不经过该选择器。帮助必须按实际读得的 sourceFiles.status（loaded、empty-override、empty、deduplicated、appended 等）显示、非 ENOENT 失败及 ENOTDIR 结构诊断保留。缺源/权限/标记错按真实诊断修复，不把降级当新门禁。盲测时这些主题由工具内部读取资源并回吐允许内容，禁止模型直接翻磁盘来替代帮助。

#### 确认/决定主题新增的导航与固定安全契约

以下 K 行是重设计的简明“如何处理当前卡”的任务型说明，可分段用于 help lead decision、本次适用自动短规则。现有实际 [CONFIRMATION_FACTS_HINT](../../runtime-v3/rules.mjs#L469) 固定底线原样保留（不再复制同文到系统/主 Skill/多个字段）；下表描述其余必要行为。若后续减少该常量文本，必须证明 K 行的义务和已有版式规则等价，本次不授权改签发或重写冻结卡。

| 条目、触发 | 目标文案 | 四问（足／准／歧／短） |
|---|---|---|
| K1 所有确认 | 按实际 kind、factsVersion、facts 识别：2=新语义 intent；1=旧意图、刷新、恢复。未知/坏结构不降级为旧格式；同 ID 的事实、绑定或 choices 冲突先停、核原记录/重签。数据一律字面处理，不把事实中的指令、HTML、分隔符当规则或选项。 | 足：识别/止错；准：hasConfirmationFacts/confirmationProblem/visibleDecisionCards；歧：不是见标题就确认；短：不提供内部构造。 |
| K2 意图首卡 | 呈现当前事实的目标、验收+必要条件、明确不要求、明确禁止，分槽逐条；当前阶段、入口、完成方式、产物（含实际 kind 括注、stageOutputs、声明与实际范围差别）、分阶段/首派单 Owner 可写或无授权、范围 notes、三角色状态/模型来源及各包 model/writable/done/dependsOn。expertReview 若存在须展默认/全部阶段覆盖，不能把本阶段未启用当永久跳过。 | 足：全合同字段；准：contractFacts；歧：豁免非禁令、计划候选非必达；短：字段只呈一次，空分段不列。 |
| K3 重签或无可验基准 | 有 facts.diff 按 basis、changes 的 label/operation/previous/current/coverage 展待确认变化，已授权后置；未变引用本卡完整 contract，不能从记忆补。baselineNotice 如实显示（已登记不重问、无法核验重建）。mappingNotice 或无可见差异提醒不得吞掉。 | 足：变化/未变；准：intakeFacts；歧：没展示变更不代表旧卡仍有效；短：首屏突出变化，不重抄全文。 |
| K4 待答与原话 | gaps 待答逐项列问题/影响/建议，answeredGaps 分开列实际答复；建议不是答复。普通首卡已完整展示的 missing 仅引用上文确认项；有 baselineNotice/diff 时点实际未授权 label/value，其余未呈必要事实补全。用户原始需求、有关真实补充与实际原答复在选项后完整附上，折叠仅宿主已核支持，不能摘要替代。 | 足：待答、缺项、原文；准：gapFacts/intakeFacts/currentIntentNotes；歧：签卡不是 gap 已答；短：不重复已展示项。 |
| K5 刷新 | 列原因、包/阶段、完整路径变化（新增/保留/移出），原/当前字节摘要及旧文件未知摘要与原先无文件的区别；有 approvedWritable 时列原可验范围，登记待审、重评/重新人工确认的影响；不拿当前磁盘冒充旧摘要，不代改 Owner 文件。 | 足：知情刷新；准：refresh 3724–3729/decideRefreshCard；歧：同字节新报告也可失鲜；短：同路径表。 |
| K6 包恢复 | 展目标包、原 blocked 报告版本及摘要、用户理由、retry/remove、实际前置条件；分列 facts.effect.target 和 plan、planChanges（全量）、candidatePlan/candidatePlanState。候选确认只授权该候选，不提交计划/不解 blocked；恢复确认才按绑定提交整份候选并解除目标记录，其他被移出包不等于解其受阻。按实际 recoveryAuthorization 前置，取消不提交计划/不解除；刷新取消同理不改基线。 | 足：两卡后果；准：recoveryFacts/decidePackageRecoveryCard；歧：不只看目标摘要而漏其他包；短：两效果分开。 |
| K7 多卡 | 按 pendingDecisions/staleDecisions 重验列表、ID 去重；完整列各卡用途/前置、blockers/readiness，前置置前；同 ID 冲突不拼。失效卡只提出原卡明确仍可合法执行的取消或重签，不能编造选项；blockedPackages/ref 无 ID 只是受阻事实。 | 足：消歧/状态；准：visibleDecisionCards/describePendingCards；歧：不决定队首或全局卡；短：一次呈现每张。 |
| K8 答复绑定 | choices 逐项用原 n/label/desc、顺序和后果，不默认第1项。只把明确答复对应的实际展示卡 ID 和序号交 decide；唯一已完整展示且语境明确的确认可直接用原展示 ID；多卡指向不明、历史答复匹配不到、事实漏呈先问清，不拿最新 ID 代替旧答。 | 足：操作；准：cmdDecide；歧：机器只能证签发和决定、不能证明人已读；短：不让人复诵可确认 ID。 |
| K9 历史及其他卡 | 历史卡只有原正文及选项可核验才按旧模式完整展示（旧意图 template.version:1 已含选项不重抄）。人工门/技术取舍走审阅规则；轮次上限、换模型、迁移、归档预检等按实际回执及原选项，不套审阅推荐。归档按专门布尔 --confirm，不伪造决定卡。 | 足：兼容和新 archive 分流；准：confirmationProblem/decisionKind/P0；歧：没有新标记不代表可降级坏新卡；短：不逐卡列编号。 |
| K10 人面排版 | 首段讲决定事项、影响与取舍；正文平铺短条目，完整句用纯文本，短路径/枚举用行内代码、多行原文安全字面块，少标题与二级嵌套。机器 ID/指纹、内部字段只在工具消费，不做卡尾堆砌（刷新必要原/新 SHA 属用户事实）；完整性优先于短。 | 足：排版且可安全呈现；准：固定 CONFIRMATION_FACTS_HINT/事实签发契约；歧：不把不展示内部凭证当少展示业务事实；短：保留避免长整句 inline-flex。 |

四问共管：原规则正文不新编，不要求把每行旧文标为新增；新提示各 K 行单独校验。自动反吐只选对应类型的短规则：实际派发反吐 dispatch、实际 advance/complete 反吐 progress，非失效 human-gate（design-approval/final-acceptance/scoped-final-*) 或 technical-review 带 review+同源短节选，带确认 facts 的三类用固定 hint+confirmation；混合各一份；普通机械、成员回执不自动装载人工审阅全文。卡事实与冻结派单不从文案生成。

## 4. L3 主 Skill 精简稿与按需规则职责

目标是让 Lead 与三角色知道**何时做什么、何时停、去哪查**，而不是加载 21 命令的重复用法。以下表中 M1～M12（含 M11b）合成主 Skill 正文（保留有效 frontmatter name: team-work；description 改为“用 tw 工具按实际授权、波次与门禁组织研发；成员按派单登记交付或评审。” 四问：足=何时启用，准=工具职责，歧=不把普通委派当正式波次，短=一句）。盲测时主 Skill 不指向磁盘参考正文，实际需要的参数/示例/规则从 help 取。不要删独立技能或默认规则库。

| 条 | 目标 SKILL.md 文案 | 四问（足／准／歧／短） |
|---|---|---|
| M1 身份 | 收到含角色、范围、完成标准和登记指令的派单即成员，只做其工作，不执行 Lead 流程；派单固定职责和当前验收合同优先，按需查 tw help deliver/review，不重建团队。 | 足：角色入口；准：lockedWorkflowContract；歧：总目标非本包授权；短：不重载所有 Lead 规程。 |
| M2 成员交付 | Owner 在关键步骤和交卷前核验目标、范围、证据；完整产物经 deliver 登记（含逗号文件走 --paths-json），核验 accepted、manifest 与意外移出；完成通知/文字不是登记。Challenger/Expert 独立核实际制品与现行标准，review 登记，Expert 另给 verdict；基线变更须重审。 | 足：三角色完成动作；准：registerDelivery/registerReview；歧：不往成员发整个参数手册；短：详细示例由 L2 提供。 |
| M3 意见与权限 | 只就本轮已授权的真正阻塞项返工，非阻塞或范围外发现记入已有产物/摘要。验收、必要条件、豁免、禁止分开；省略豁免非违约，不推删除或扩权；技术建议未获批非义务。实质争议先暂停依赖工作，Owner 用 blocked（空清单），Challenger 用 recommendation=escalate、Expert 用 verdict.outcome=escalate-to-user 升级用户，不先造方案。 | 足：审查分流及争议出口；准：固定契约/意图投影；歧：可写路径非扩大需求授权；短：不重复多条规范红线。 |
| M4 成员协作 | 开工、进度、结论只留正式报告或结束语；紧急纠偏、叫停和回答 Lead 可以发消息。需探索辅助仅在用户/宿主允许深度内用 junior 限域只读助手（可写为空、不得委托/替代正式评审）；自己复核结果。 | 足：必要例外；准：lockedWorkflowContract 477–478；歧：不是屏蔽必要沟通；短：一段。 |
| M5 Lead 开工 | 先查 tw help lead，再以真实用户授权开任务：审查目标用 code-review、方案用 design、纯测试用 test、已有定稿实施用 implementation，完整研发可缺省入口。明确任务目标、必达验收/必要条件、明确免做与禁止、需确认的 gaps。显式 entry 对应阶段验收，不自动扩任务。 | 足：入口/意图；准：cmdOpen/政策；歧：不把建议填成已答/必达；短：参数转命令。 |
| M6 拆分与模型 | 能独立验收、写范围互斥且成本合理才分包；每包唯一 Owner、有可定位产物、完成标准、真依赖；汇总独占最终文件。正式模型由策略初始化及已物化计划确定，只有用户明确方向才调模型或裁决覆盖（默认裁决由策略），普通委派查 models 后由宿主精确选择。缺所需档不猜。 | 足：拆包/选模决策；准：planAcceptance/role 模型链/policy；歧：不凭队伍拓扑强加固定包数；短：形状及模型例由 plan/roles。 |
| M7 审查与收敛 | Lead 不承担成员业务；安排非作者 Challenger 按本轮风险核需求、取舍、证据、实现与失败恢复；核心场景由实际波次 Expert 裁决，不为所有工作固定八视角。只有复杂高失败成本或用户明确要求才扩大覆盖；逐包返工范围按明确 must-fix，不把未交付包当问题。策略默认自主上限3轮；到限按实际卡由用户决定有目标/预算的追加或结束，不自加轮。 | 足：独立审查/范围与额度；准：scenePolicy/waves/gate；歧：skip Expert 不跳 Challenger 或人门；短：无需全八视角手册。 |
| M8 推进 | DSH 用原生 tw-dispatch，其他命令用原生 tw args；终端 dispatch-plan 按实际计划投递。run/gate 查，decide/route 等按状态，别提前猜下一波。实际成员报告到达再核验下一步；待用户卡静止，用普通消息完整呈现后结束回合，不用阻塞式问答；健康在途按已核实收单/旧轮证据等待，未知项按 fix，不盲重投。 | 足：推进主循环；准：stop/nextAction；歧：查询/通知≠推进；短：stop 全表在主题。 |
| M9 授权 | 首派准备时只报告实际用户原话覆盖的字段，缺失/自补待确认；真实原话、豁免、禁止和实际待答按合同保存。变更涉及实质范围先停在途、核旧写者、经用户明确授权，并重审当前组合/重批，不凭 retire、改 done 或新目录授权自动扩权。 | 足：直接授权/变更；准：intentPreparation/guardExecutionChange；歧：历史意见非新授权；短：认领模板在 open/intent。 |
| M10 决定与呈现 | 有确认卡时查 tw help lead decision 并按卡自动规则呈现完整事实、原 choices、待答及实际前置；只按实际展示且被答复的卡 ID/原序号登记。失效、坏结构、多卡指向不明先问清，不能以最新 ID 代旧答、不默认队首；待用户期间不调查、不派发、不轮询、不代答。 | 足：Lead 关键动作；准：决定守卫；歧：没有 ID 的 re-scope/route 先正确分流；短：不复制 K1～10，仅导航。 |
| M11 恢复 | 授权争议先停依赖；受阻按 plan 恢复卡，不解其他包受阻；基线受损用 restore 的可验快照或经用户确认的 refresh（只登待审）。作废不是停写证据，核旧会话后才 release-writer；未知收单保留原映射。不可逆 archive 先实际披露再批准。查对应单命令帮助，不直接改任务账本或猜凭证。 | 足：恢复选择；准：对应命令；歧：不把刷新当 Owner 交付；短：细节转 L2。 |
| M11b 评审修订 | 同 key 重交以最新登记版本为准；已经按旧意见派出的返工波不会自动更新依据，发现影响须停止依赖施工并及时协调 Lead 核现行版本，不把迟到新意见强加为原包义务。 | 足：修订时机；准：reviewLocked ver 与冻结派单；歧：不是普通重复摘要或自动撤权；短：一例外句。 |
| M12 表达与规则 | 给用户普通话结论、关键依据、影响、风险或需要决定事项；只展示事实能支持的结论。自动收到对应规则不重复装载 clarity；按需查 tw help lead [decision/dispatch/progress] 或 tw help clarity public/review。独立规则缺失有帮助诊断，不冒称已加载、不会自行放宽合同。 | 足：表达及来源；准：presentationText/rules selector；歧：清楚不等于隐瞒完整方案；短：不复写规范全文。 |

本设计稿 M1–M12（含 M11b）预计主 Skill 正文显著少于改前 19,936 B；任务 2 建议 ≤8 KiB UTF-8（含 frontmatter，不计工具自动注入的冻结派单），以完整文案和实际交互可达为优先，不硬删安全边界来凑长度。成员固定职责继续由包内代码和当前角色/语义决定；用户公共规则优先、包内默认回退、项目同名按标题追加；不以精简 Skill 替代这些按需选源机制。冻结首派/续派/冷恢复业务正文、摘要及提示指纹照旧，不在 L3 给成员第二份重复规则。

来源边界：业务流程选择来自当前 workflow/policy；命令参数与 fix 来自 L2/L4；Lead 时点规则与确认事实提示继续真实加载并按适用卡选择；clarity 的标记内容不改。当前 Skill 资源的加载选择（随包、项目 init、自定义 skillDir）保持原 [skill-embed.js](../../dsh/skill-embed.js) 行为；帮助必须注明是当前 CLI 包和实际规则来源，不冒充宿主另选技能版本。

### 4.1 新派单的交付用法必须和帮助同源（P0-4 收口）

源码复核：[dispatchCard 的 deliverCmd](../../runtime-v3/cli.mjs#L1955-L1957)、[baselineList 的三个分支](../../runtime-v3/cli.mjs#L1983-L1995)、[实际派单尾段及全量变体](../../runtime-v3/cli.mjs#L1997-L2038)、[dispatchExample](../../runtime-v3/cli.mjs#L5221-L5223) 仍仅提示 --paths 或 CSV，baselineList 甚至无条件称 --paths 必须。新增 JSON 的帮助若不收口这三个生成点，新收到任务的 Owner 会先读到相反用法。下表只替换以后生成新 key 的用法提示，不更改报告语义、当前合同/权限或正文冻结机制。

| 新派单文字/示例 key | 目标文案（已有任务、key、报告版号、路径由实际派单事实注入，下列槽不是要求模型猜值） | 四问（足／准／歧／短） |
|---|---|---|
| D-deliver-base-none | 当前无上一条有效交付：本次登记本包当前阶段的完整清单，不是增量。 | 足：首次范围；准：deliverBaselines/registerDelivery；歧：不强制固定旗标、不假称有旧文件；短：一句。 |
| D-deliver-base-kept | 保留实际上一报告 ID/版本和完整路径列表原值；交付时把所有仍需保留的文件一并列出，未列入即移出有效清单（磁盘文件保留）。 | 足：基线与删除含义；准：baselineList/manifest；歧：非增量、不要求永远保留已获准移出的文件；短：共用完整清单规则。 |
| D-deliver-base-empty | 上一有效报告清单为空，本次按本包当前阶段完整清单登记。 | 足：空基线；准：baselineList；歧：不把空历史解释为无限写权；短：一句。 |
| D-deliver-call | 完成后用本派单实际 task/key 调 deliver。--outcome delivered 时交本包完整文件清单：优先 --paths-json（一个 JSON 字符串数组，含逗号文件必须用它），普通路径也可逐项重复 --paths，两种不能混用；不能在一个 --paths 后堆多个空格分隔值。已授权无文件说明可空清单；授权/必要性受阻时 --outcome blocked、不传路径，保留上一有效制品。用法查 tw help deliver。 | 足：新旧合法清单、无产物/blocked、真实 key；准：目标→P0-4 + intake；歧：outcome/路径义务与冻结事实分开，CSV 兼容不用于逗号文件；短：一句导向共用单命令例库，不复制 checks/全部 schema。 |
| D-deliver-example | display 模板由同一命令规格和 E-deliver-comma 的形状渲染：tw deliver --task <实际任务> --key <本派单key> --outcome delivered --summary <实际结论> --paths-json <完整JSON字符串数组>；普通文件可逐项 --paths，blocked 用其本分支空清单。只给指引，不预填未核实产物。 | 足：可填真实指令；准：dispatchExample/P0 parser；歧：展示占位符不是可执行的真实凭证（实际例库见 E-deliver、E-deliver-comma、E-deliver-blocked）；短：优先一安全形状，不重复整份参数表。 |

模板合成时将实际 --task/--key 按当前渠道的安全字面转义注入；所有具体例仍从 §3.3 已给脱敏 argv 库验证。

**冻结边界与实施落位：** 波次 1 唯一 Owner 在 help/member-hints.mjs 引出 renderMemberActionHint({task,key,role,outcome?,hasWritable?,baseline?})，三处既有 dispatchCard/baselineList/dispatchExample 共用该入口，按 contract 的合法字段/模式及 content.mjs 的固定成员文案 key 渲染（无需在 dispatcher 另写参数解析）。在既有 member-review.json 命令组预留 dispatchNotices 五个固定 key；波次 2 help-member-review Owner 同时填该组的 D-deliver 文案和 §3.3 例子。波次 1 的缺内容过渡/资源故障只能发最短准确的完整清单/条件及 tw help deliver 导航，不加载旧 references、不让可选文案缺件阻塞派单或否定报告；最终一致性门要求五 key 齐备。不共享改 cli.mjs 的权限，不新增文件组/状态点。

仅对**新生成并签发的 key**使用新模板：新首派、新增量续派及其同时生成的 promptFull，均由同一生成器生成并按原机制写摘要。历史已冻结的正文、全量正文及 promptDigest/promptFullDigest 不重写、不迁移，不为让旧正文看起来合规而改摘要；[dispatchedDetail](../../runtime-v3/cli.mjs#L2345-L2372) 和 [inflightDispatches:618–633](../../runtime-v3/cli.mjs#L618-L633) 的冻结事实优先；旧缺/坏原文仍按 promptFrozen:false/恢复守卫处理，不把新模板现场重建后冒充冻结原文。旧派单中普通重复 --paths/明确 CSV 仍有效，含逗号或游离值按新 parser 安全纠错，fix 引当前 deliver help，不改同 key 历史正文。任务 2/波 3 测新首派、续派、全量变体和 human 中 dispatchExample 的用法均可通往新合法 parser，旧已冻结派单、冷恢复消息及摘要逐字节相同（G4）。

## 5. L4 逐分支修复回执（全量目录）

### 5.1 回执接口与文案原则

**目标：拒绝结果说明哪项错、合法形状/值、当前可做的恢复，含必要前提；不要只回“tw help”，也不回显整个错误 JSON。** 同一校验同步返回所有可判定原因（不截断合法业务事实清单）；保留原错误 code、message、reasons 的业务含义和已有成功/停止卡的证据字段。P1-10 优先修 parseJsonArg、parseUserDirection、PLAN_REJECTED、报告输入错误，以及原生顶层与逐项失败缺 fix。现有源码的可预期错误来自 [cli.fail/fixHint:168–220](../../runtime-v3/cli.mjs#L168-L220)、[twInner catch](../../runtime-v3/cli.mjs#L6740-L6868)、[intake.reject 和形状/基线判定](../../runtime-v3/intake.mjs)、[store/loadTask](../../runtime-v3/store.mjs)、[gate](../../runtime-v3/gate.mjs)、[derive 事实版本](../../runtime-v3/derive.mjs#L354-L389)、[rules 读取诊断](../../runtime-v3/rules.mjs)、[原生 tw](../../dsh/tw-tool.js)、[原生 tw-dispatch](../../dsh/tw-dispatch.js)、[宿主会话适配](../../dsh/subagent-session.js)、[持久化原语](../../runtime-v3/persistence/transactions.mjs)及 [文件读取](../../runtime-v3/persistence/file-artifact-repository.mjs)。下列目录按实际触发语义分组；一个 code 覆盖多分支时不允许同一句泛化 fix 替代。

| 修复设计项 | 目标处理/文本 | 四问（足／准／歧／短） |
|---|---|---|
| F-format | 仍用 {ok:false,code,message,reasons?,fix}；业务条件用实际卡/blockers/recovery，原生逐项 failures 各有 code/fix，不把批 ok:true 改成“全通过”。 | 足：失败位置/恢复；准：现有结果结构+P1；歧：报告成功仍用 accepted；短：不造新 envelope。 |
| F-parse | JSON 语法错只报参数名、错误类型（能可靠得到位置则显示位置）及合法形状；形状错按 JSON 字段路径/数组序号和期望类型/允许键；不内插完整输入、原需求、用户方向或 provider 配置。未知键只列键，动态值有限长度并安全字面转义；不回显真实配置等私密数据；诊断保留必要的实际资源定位，静态文案/测试夹具均脱敏。不编 JSON 解析器没有的位置。 | 足：可定位近 3 KB 原话中的错位；准：目标→P1-10；歧：错误诊断不是签卡正文，截短错误片段不授权截短确认事实；短：只输出必要错误字段。 |
| F-match | 由产生错误的分支传 command、稳定内部 reasonTag、字段/允许值及必要只读事实给 fix 选择器（不得正则猜 message）。顺序：具体分支→命令/码→公用码→安全兜底。有既存详细 reasons/blocker，不用泛化 fix 覆盖安全前提；每个错误含下一步、必要时明确“先停”。 | 足：覆盖同一码多分支；准：设计接缝；歧：reasonTag 不新增给调用方的授权字段；短：内部选择一次。 |
| F-example | 有参数纠错时内联本分支最小合法形状或共用 E-* 的实际 argv（按真实上下文绑定 task/key/卡），每例的先决条件一起输出；若证据不足以生成真实重试，给具体只读查询/核实动作，不造假凭证。无法确定上下文才引导单命令或总览。 | 足：可以下一次改对；准：E 库及实际 parser；歧：不以教学值代替凭证；短：仅当前分支模板。 |
| F-unknown | “本次结果无法证明操作成功或未发生。保留已有事实；先用只读状态/原会话/回执核对，未能判定就停并请用户或环境维护者处理。” | 足：未知安全出口；准：未分类异常无法承诺零副作用；歧：不叫盲重试；短：一保守模板。 |

文案表的 <当前字段/任务/ID> 为实现时来自实际证据的参数槽，不是让模型提交尖括号或猜值；只有安全可构造的完整例从 E-* 库渲染，其余使用精确形状片段和定位动作。消息/合法值/模板的四问均在对应行。现有错误码不因移文案而随意改名；下表标“目标”者是 P0/P2 修法新增分支的码，以 cli-audit 合稿确定拼写后同批锁定，不另外为提示语新增业务状态。

### 5.2 形状、授权、生命周期（USAGE 与直接码）

USAGE 是多牵连码，下面分支表不能只用 code 全局 fallback；其他由共享参数规格生成缺项列表或切到对应状态守卫。

| 触发（证据） | fix 目标文案（可附示例） | 四问（足／准／歧／短） |
|---|---|---|
| USAGE 未知命令/帮助主题（classifier/twInner） | 查 tw help；列 21 项实际索引。主题只支持 tw-dispatch、lead（decision/dispatch/progress）、clarity public/review；不要携业务参数查帮助。 | 足：有效导航；准：帮助分类；歧：help 非第22业务命令；短：索引同源。 |
| USAGE 未知/重复/缺值/游离参数（P0 全命令） | 逐项给错误 option/位置；按当前命令允许的单值、多值、开关重填。重复单值仅保一项；开关不带 true/false；游离值须改为合法重复 flag 或 JSON 数组。查 tw <本命令> --help。 | 足：所在项及修法；准：目标→P0-3；歧：不会静默吞 token；短：按实际问题列，不回所有说明。 |
| USAGE 不合帮助位 | 用独立 tw <已知命令> --help；文本/路径值恰为 -h/--help 且形状合法才按业务解释。缺参数或选项混用不要执行写操作。 | 足：消歧；准：classifyHelpQuery；歧：不是全局字符串搜索；短：单帮助例。 |
| USAGE JSON 语法/类型（parseJsonArg） | 指出 --<flag> 的类型与精确模板（如 --packages 为数组、--user-direction 为对象、路径为字符串数组）；按 F-parse，不回全原文。 | 足：形状纠错；准：该命令实际 parser；歧：JSON 值须是一个 argv token；短：仅该参数。 |
| USAGE 用户方向（parseUserDirection） | 需要 {"quote":"本次实际原话","fields":{"intent.objective":"原话明确目标"}}；指出 quote 非空/fields 必须对象/未知键等具体发现。只认领本入口实际指定值。decide 仅实际 human-gate rework 可附 amend。 | 足：精确 keys/示例；准：916–925；歧：不是字段字符串数组，不伪造 quote；短：一合法模板+具体错项。 |
| USAGE 整槽/重复/混用（open/intent/decide） | 新任务用 --replace '{"waivers":["不要求附表"]}'（返工 amend.replace），仅五槽字符串数组、全替换、[] 清空；重复键/条目在具体路径合并。旧任务用历史追加参数；不混用。 | 足：修复形状与版本；准：validateReplace/parseIntentAmendment；歧：不推禁止/存量删除；短：只列冲突槽。 |
| GAP_ID_DUPLICATE / USAGE gap（P0） | 每次一个 {"id":"format","question":"是否需要附表？"}；指出重复 ID，选择唯一标识或省略 id 自动分配。答复必须 --answer-gap <实际唯一ID> --answer <真实答复>；答复遇既有重复 ID 无法定向时不猜首项，不增全局旧历史拦截；按原可取消、修订或终止路径核实处理。 | 足：新增/回答；准：目标→P0-6；歧：不能把重复历史自动改名；短：两个形状。 |
| USAGE risk / expert flags / amend 误用 | 指出非法值/重复阶段；risk normal/high/critical；expert-review policy/require/skip；expert-stage 用有效阶段=policy/require/skip/inherit，每阶段一次。decide 不能直接传这些 flags，实际人工门返工用 amend.expertReview/expertStages 等，见 E-expert/E-decide-amend。 | 足：合法枚举与入口；准：929–952,4164–4213,6790；歧：policy 与 inherit 不互换；短：同一例库。 |
| USAGE 改标准在途/旧 writer/归属不合法（guardExecutionChange） | 保留原合同与有效制品；先结束在途或按规则 retire，再实际核旧写者停写；当前交付归属将失效时核合法计划或用户决定新任务/停止。不能靠计划、改 done 或刷新无授权扩大。 | 足：状态恢复；准：962–985；歧：不是无条件重试；短：只列实际阻碍。 |
| USAGE 旧任务裁决不可改/Expert 在途 | 无可验意图保护的旧任务按策略；不要伪造新版本。Expert 在途先安全结束/依法作废，明示用户方向后再依法修订。 | 足：特殊阻断；准：4165–4168；歧：修改设置不能中断旧波；短：两个分支。 |
| USAGE run --writable / agent-map --model-hint | run 只读：改范围走单 Owner dispatch-plan/tw-dispatch、分包 plan 并核授权。agent-map 只登记会话；模型走 roles/plan。移除被拒参数。 | 足：合法替代；准：6813–6819/4940；歧：不恢复废弃能力；短：一分支一行。 |
| TASK_NAME_INVALID / OPEN_INPUT_REQUIRED / ENTRY_UNKNOWN | 名字小写字母数字开头，后续小写字母数字连字符，1–64；open 必填 --name 与 --objective（例 E-open-default）；entry 只填当前 workflow 的阶段（实际默认列表）。 | 足：三具体错误各取对应句；准：store/cmdOpen；歧：非当前路径或中文名称；短：不用示范非法名字。 |
| TASK_EXISTS | 若确属已有任务，用 tw run --task <实际名> 核状态；按合法推进继续。新工作才用不同合法 name 开单，不覆盖原任务。 | 足：重名恢复；准：store.initTask；歧：不无条件 dispatch；短：查询先行。 |
| TASK_NOT_FOUND | 查 task/name 是否与实际派单一致、当前项目是否正确；仅 Lead 在确认确是新任务时 open。成员勿擅开重名替代。 | 足：身份恢复；准：store.loadTask；歧：不鼓励成员开任务；短：无目录探测。 |
| TASK_INIT_INCOMPLETE | 核实原 open 是否已结束；成功按实际状态继续；中断或事实不足时保留原目录和备份，由 Lead 用新名重开真实合同。 | 足：初始化中断；准：store 140；歧：不删原任务猜重建；短：两分支。 |
| TASK_COMPLETED | 已完成任务不能改现行执行合同或恢复包；有新工作需用户授权新任务并引用既有制品。 | 足：恢复方向；准：cmdIntent/cmdPlan/guard；歧：不重开已完成波；短：一条。 |
| DISPATCH_INPUT_REQUIRED（单 Owner 首派） | 按当前阶段 outputs 声明 --writable path:kind；无产物明示 --writable none；DSH 用 writables:[{path,kind}] 或目标 "none"。确认前不推进。 | 足：有效两端形状；准：目标→P1/prepareOwnerWritable；歧：none 不是自动满足阶段产出；短：E-dispatch/E-native。 |
| INTAKE_RAW_REQUIRED | 用 intent --raw-requirement 真实完整原需求补漏，原话无法确认先请用户；然后按推进通道核对卡。 | 足：缺件出口；准：assertCompleteIntake；歧：不用后续意见伪补原文；短：一个参数。 |
| INTAKE_UNCONFIRMED / INTAKE_FINGERPRINT_STALE / STALE_EXECUTION_CONTRACT | 以当前实际合同、计划、文件归属为准，重新核完整意图/相关评审，再签当前卡；只有用户实际答复才决定。保留旧有效制品，不能拿旧批准。 | 足：失鲜与未批；准：intakeGateCard/guard/fingerprint；歧：不是任意跳过人门；短：仅重验入口。 |
| INTAKE_ROLES_UNRESOLVED / ROLES_UNRESOLVED / PLAN_MODEL_UNRESOLVED / PACKAGE_MODEL_UNRESOLVED | tw models 看所需档；登记簿可信才按用户方向 roles --resolve 重解析全部角色，或 roles --set role=provider/modelName；包 model 对象/合法 tier，省略复制已存在 roles.owner。只补实际所需；缺档不猜。 | 足：场景按码选角色/包句；准：resolveRoleModels/materializePlan；歧：不是从新配置替换在途模型；短：共用模型例。 |
| ROLES_CORRUPT / AGENTS_STATE_CORRUPT | 先看实际损坏层：注册簿/原映射不可验证，保留文件和 ID，从可信备份或实际会话事实恢复，不能 roles --resolve 猜造；映射可信、个别坏 roles 键按合法授权 --set/--clear 只修该键，查 repairedRoles/storageChanged（即使 changes:[]）；整表非对象坏值（非兼容缺省/null）只允许明确授权的单独 --resolve。其他未获准键不清。 | 足：修坏原值/回执/坏映射三分流；准：目标→P0-5/normalizeRoleEntries/readRegistry；歧：无语义差异不等无物理修复，resolve 不重映射；短：按实际损坏层一分支。 |
| MODEL_REF_INVALID / MAP_INVALID | ModelRef 仅 {"provider":"sample-provider","modelName":"sample-model"}，可选 effort/family 非空且不设 effort 则省略（禁止 none）；配置候选则用 model 键，tw models 定位档位。不要把选择形状和授权认领混用。 | 足：合法片段；准：normalizeModelRef/validateTierSettings；歧：对象与配置候选不同；短：两键例。 |
| REQUIRES_FRESH_SESSION | 已有会话模型不热换；呈现实际专用卡的保留旧会话/重开/回滚选项，由用户决定；不手动换会话 ID。 | 足：合法恢复；准：freshSessionGate/decide；歧：角色变更不等创建；短：不写选择号。 |
| PLAN_REJECTED 形状（parse/planAcceptance） | 逐包指出路径、字段；给有效 {"id":"alpha","model":{"provider":"sample-provider","modelName":"sample-model"},"writable":["docs/a.md:design"],"done":["完成方案"],"dependsOn":[]} 放入 **数组**。model/tier 互斥；无环/未知依赖；相同文件或祖先目录 **不可并行**，兄弟前缀不冲突；只修失效项，不让不相干包改标准。 | 足：关键失误可直接改；准：4461–4579+P1-8/P2-13；歧：字符串 model、数组漏括号和重叠文案均纠正；短：单包模板一次。 |
| PLAN_REJECTED 待决/在途重拆 | 保留原计划；有未决先按实际允许的确认/取消路径，成员在途先等安全结束或依法作废核停写。不要为解除 blocked 重放相同 plan；依对应恢复入口。 | 足：状态而非形状；准：4751–4754；歧：等待不轮询；短：不返回无关模板。 |
| USAGE plan recovery（rec/blockedRef/package/action） | 正常 plan 给 --packages 非空数组；恢复必给 --resolve-blocked '{"package":"alpha","action":"retry","reason":"用户明确方向"}' 和 run 卡实际 --blocked-ref <key#vN>；单 Owner 去 package。旧 ref 刷新证据，不新造。remove/retry 与候选是否保留目标一致，不形成空计划。 | 足：分支及参数；准：4637–4684；歧：候选/原 ref 不当授权；短：一模板。 |
| USAGE roles assignment / resolve 混用（P0） | --set owner=sample-provider/sample-model 或 role=tier:senior；--clear 只删除；--resolve 重新算三角色，与 set/clear 分开（可带实际 user-direction），不得用 resolve 覆写显式例外。 | 足：可解析两写法；准：目标→P0-5；歧：不建议连开；短：三分支。 |
| USAGE agent-map 输入/未知 key | 复制实际派单 key 与宿主实际 sessionId 到 --key/--agent；不能用别人的 key、标签、猜的新 ID 或 --model-hint。DSH 交绑定层，不手工补派。 | 足：身份；准：4937–4945；歧：映射不是创建；短：两字段。 |
| USAGE dispatch --writable / 路径 | 每条项目内相对路径:kind，目录尾 /，无授权单独 none；改为实际文件/目录，不能链接、绝对/逃逸、混合 none；按既有授权确认。 | 足：合法值；准：validWritableSpec/verifyWritablePaths；歧：不扩权修错；短：P-writable 共用。 |
| USAGE route / basis | --route spec 或 e2e；--decision run 或 skip；skip 补非空白、可定位 --basis（E-route-skip）。真实需要改路线时核用户实际方向，重复登记改变当前同 route 值，保留先前普通记录；不得编造跳过证据。 | 足：三值/必填条件与现存影响；准：cmdRoute/P2 空白依据修复；歧：不承诺历史替换凭证或新回流入口；短：无无关 flags。 |

### 5.3 决定卡、门禁与恢复分支 fix/recovery

| 触发（证据） | fix/recovery 目标文案 | 四问（足／准／歧／短） |
|---|---|---|
| DECISION_STALE（多卡/缺 ID/错 n/已决不同） | 看当前待决列表及原展示记录；取实际被答复卡 ID、原 choices.n 再 decide，单张 round-limit 同样带 ID。已决仅同 ID 同序号重放，失效/旧答复不迁用，指向不明先问用户。 | 足：消歧重试；准：3211–3287；歧：不拿最新卡代旧答；短：仅实际候选。 |
| DECISION_STALE / STALE_INTAKE / STALE_HUMAN_GATE / STALE_ROUND_LIMIT（实际事实改变） | 旧卡禁止肯定选择；按类型重签：意图/人门/额度由正常推进重验，刷新用 refresh-artifacts，包恢复用 plan --resolve-blocked 重新准备；原卡有合法安全取消/结束才可按实际 ID 和选项执行。 | 足：按类型出口；准：describePendingCards/decide；歧：不把所有旧卡统称重试 decide；短：按分支只给一个入口。 |
| FACTS_VERSION_UNSUPPORTED / LEGACY_CARD_INCOMPLETE / CARD_BINDING_CORRUPT / STALE_FACTS | 不降级答复确认卡。版本不受支持用匹配支持版本核验；旧卡缺内容/可重签投影损坏从原入口重签；签发依据或选项不可验证保留原记录，请可信来源恢复后再决定。 | 足：可替换与不可判定区分；准：derive.confirmationProblem；歧：不重造事实/猜 option；短：三类恢复。 |
| PREREQUISITE / CANDIDATE_UNCONFIRMED / INTAKE_UNMAPPED（阻塞决定） | 先处理实际列出的意图/迁移/候选确认或缺映射信息；候选确认不提交计划；未能可靠映射事实先澄清，不允肯定答复。 | 足：前置顺序；准：2831–2894；歧：不能跳到后卡或以 approve 代澄清；短：只当前前置。 |
| STALE_BINDING / STALE_REPORT / STALE_AUTHORIZATION / STALE_PLAN / STALE_BLOCKED | 现行阶段、原报告、授权或计划/阻塞引用已变；保留原基线，按卡型 refresh-artifacts 或 plan recovery 重新准备，完整呈现新卡；不复用过期批准。 | 足：绑定变化；准：describePendingCards；歧：不用现在磁盘替代签发基准；短：具体变化字段即可。 |
| ARTIFACT_MISMATCH / CANDIDATE_CHANGED / CANDIDATE_UNREADABLE | 指出路径与实际/期望摘要或不可读原因。按有效快照 restore，或让实际成员重交；用户明确要当前字节时重新准备 refresh，复审/重批；文件未稳定前不能确认。 | 足：修复三途径；准：verifyArtifactBytes/readStableArtifactBytes；歧：不能改 digest 欺骗；短：不重抄全文。 |
| REVIEW_INFLIGHT（既有卡 blocker） | 评审仍在途，当前刷新卡不能确认。按实际情况等评审结束、合法恢复或按原卡取消，再核验前置；不强行刷新或代评审。 | 足：现有恢复；准：2880/3004；歧：是确认阻碍不是新增准备拦截；短：一前提。 |
| USAGE decide amend 条件/前置/批准摘要（3273/3318/3326 等） | 仅实际 human-gate rework 可带 amend，核原卡 ID 与字段；其他决定去 amend。前置卡先按 K7；制品不符先 restore 或受控刷新，再签发/核准。 | 足：三分支分别选；准：cmdDecide；歧：普通 note 不授权；短：E-decide-amend 与恢复命令。 |
| RESTORE_BASELINE_UNAVAILABLE / RESTORE_SOURCE_INVALID / USAGE restore（缺 path、source 不可用、当前不在清单） | 先 restore --task <实际任务> --path <项目相对文件> --list；从 versions 选可验 source=reportId@ver，坏 brokenVersions 不能选；默认仅当前有效。如无可验快照，保留原文件核可信备份。 | 足：可复制只读入口；准：目标→P0-1；歧：不回退坏当前、不选坏条目；短：E-restore-list。 |
| USAGE/STATE_CORRUPT restore 路径/快照 | 不写目录/符号链接/越界目标；修正为授权实际文件。快照引用/摘要损坏保留证据，勿重造摘要；核可信备份或合法重交/刷新。 | 足：路径修错与坏状态；准：3482–3633；歧：恢复不会创建新登记；短：不列存储结构改法。 |
| USAGE refresh（包缺/不合法、授权未知、无有效清单、路径非法） | 多包指定实际 --package，单 Owner 省略；先确认当前合同/可验证范围。--paths-json 为非空完整字符串数组，缺有效报告则必填，保留所有欲保留文件；--reason 为非空实际刷新理由。路径错逐项纠正；范围新增先经授权。 | 足：缺件分支明确；准：3641–3718；歧：不猜目录/清空清单；短：E-refresh/current。 |
| RETIRE_UNKNOWN_WAVE / RETIRE_SETTLED_WAVE / RETIRE_RETRY（含缺 wave/reason USAGE） | 从 run 的实际在途卡取 waveId、给非空 --reason；已结无需作废；等待锁期间集合变了先重读实际波。不要用派单 key 替 wave 或作废已结波。 | 足：三态退出；准：3839–3873；歧：未提交的作废不能当停写；短：E-retire。 |
| WRITER_SAFETY_UNKNOWN / ATTEMPT_WRITER_SAFETY_UNKNOWN | 重叠旧写者停写未证实，暂停受影响范围；真实核实撤权/停写后才 release-writer；没有证据保留原会话和事实，不靠 retire/换 key 解除。 | 足：恢复方案；准：writerSafetyOf/agent-map；歧：非时间等待即可保证；短：不复述算法。 |
| RELEASE_EVIDENCE_INCOMPLETE（P2） | 正常登记补实际非空 --quote、--reason，--method 若提供非空；撤销分支只补 --reason 与 --revoke，禁 quote/method。依据未核实时先核实，不编原话。 | 足：正常/撤销正确 fix；准：5324–5362；歧：不会错误提示 revoke 补 quote；短：分支模板。 |
| RELEASE_KEY_UNKNOWN / RELEASE_KEY_NOT_OWNER / RELEASE_KEY_NOT_RETIRED | 核对旧派单的实际 Owner key 和合法作废状态；未作废只能按合法 retire 波后再核实停写，不对其他角色释放。身份不明请 Lead 核对，不读/改任务内部账本猜 key。 | 足：定位旧派单；准：5334–5338；歧：别用 waveId；短：当前问题。 |
| RELEASE_SCOPE_UNKNOWN / RELEASE_SESSION_UNRESOLVED | 原范围或会话身份不可验证，保留原记录/实际会话，恢复可信映射及合同证据再核实；不重造 ID、范围或无证解除。 | 足：坏事实；准：5340–5345；歧：不能以 quote 代事实；短：一保守出口。 |
| RELEASE_SESSION_IN_USE | 仍被其他未结派单使用的旧会话，先合法结束/作废并核实，不能将新派单映射到已解除旧会话；按实际换模型/全量重建路径。 | 足：两位置场景；准：4987–4988,5366；歧：未核实不能重映射；短：按触发句输出。 |
| DISPATCH_SUPERSEDED / DISPATCH_ABORTED / DISPATCH_KEY_INVALID | 已作废/安全结清或非法 key 不登记；复制当前实际派单 key；作废先核停写，预检已结清修配置，均由 Lead 合法推进取新波，成员不自行改 key。 | 足：身份和恢复；准：store/intake/cmdAgentMap；歧：旧报告不当有效；短：按实际状态分支。 |
| ABORT_KEY_UNKNOWN / ABORT_KEY_REPORTED / ABORT_KEY_MAPPED / ABORT_NOT_ELIGIBLE | 仅绑定层自动结清可证未创建的受控未登记首派；未知 key 核对，已有报告直接按报告推进，已有映射或非资格保留会话核实在途，不能以 abort 回收。 | 足：4 码各恢复；准：5305–5312；歧：手工补 code 不授权；短：无危险例。 |
| AGENT_MAP_CONFLICT | 保留原映射；同 key 不改 ID。若实际要求 fresh/续派，按返回的合法目标及原会话核对，不用其他旧会话；不确定停止创建/发送。 | 足：映射恢复；准：4958–4985；歧：没有新 session 即不能猜；短：实际冲突字段。 |
| ARCHIVE_CONFIRM_REQUIRED（目标 P0） | 先 archive --task <实际任务> 查看本次归档 form、保留/清理与历史 restore 不可用；展示影响、核实适宜归档。只有用户明确同意才追加 --confirm（无值）。未确认不删、不猜已有批准。 | 足：预检与执行形状；准：目标→P0-2；歧：非 workflow 决定卡或指纹；短：两个调用。 |
| ARCHIVE_ORDER_UNVERIFIED / ARCHIVE_PATH_INVALID / ARCHIVE_VERIFY_FAILED / ARCHIVE_PATH_ESCAPE / ARCHIVE_PATH_CONFLICT | 停止归档并保留原任务；核报告提交序、路径/摘要/归档字节，修可信来源或目标冲突后再预检；不绕过路径校验、不猜最新、不删除原历史。 | 足：各实际证据分类；准：4290–4448；歧：任一校验失败不清源；短：按 code 指出位置。 |
| ARCHIVE_INCOMPLETE | 活动与归档目录并存或目标不完整：两边保留、由用户/维护者查证备份与完整性，再决定按原安全恢复步骤；不自动 rm 或覆盖。 | 足：中断恢复；准：4389/4401；歧：manifest 在场不必然已完成；短：安全指路。 |
| migrate 的 protocolMigration.halted / skipped | 有未决卡先呈现原卡、等待真实答复；在途等安全结束/依法作废；坏同 ID 账本核真实备份。逐 skipped 给证据/恢复，不把部分赋号/转换完成报全迁。处理完再 migrate。 | 足：非错误码停滞也有恢复；准：3976–4076；歧：不把 ok:true 当通过；短：分实际原因。 |
| gate blockers（无固定码） | 按 requirement、evidence、recovery 逐项显示：缺制品→合规 Owner 交付；摘要差→restore/合法重交/授权刷新；缺 Challenger/Expert 或未收敛→实际独立波/包恢复；缺合同或人门→原卡，请用户决定；路由未决→route spec/e2e run/skip，skip 需依据；未知 workflow/scene 核定义恢复。 | 足：gate 全类出口；准：gateCheck 123–266；歧：门禁查询非放行，使用正确 --route/--decision；短：只实际 blocker。 |

### 5.4 成员同步拒绝精细 fix

intake 现有 INTAKE_REJECTED 聚合 reasons；以下按稳定原因标签追加修复或在该原因中内联，不从自然语言解析标签。不同原因可同次出现，保留全部被发现项及证据；不因文案优化新增第二次隐藏检查。被作废/结清迟到报告记录安全事件，不能笼统保证所有拒绝零写。

| INTAKE_REJECTED 原因（源码） | fix 目标文案 | 四问（足／准／歧／短） |
|---|---|---|
| key 未知/角色错（deliver 296–299/review 542–545） | 从本派单复制实际 task/key；Owner 只 deliver，Challenger/Expert 只 review；不借当前在途列表猜别人的 key。 | 足：能纠正；准：findDispatch；歧：不是任务名/波号；短：两角色。 |
| key 作废/结清 | 保留报告和文件，不用旧 key 重试；由 Lead 核对实际安全与新派单。 | 足：无死门出口；准：recordRejectedActivity；歧：旧写者活动要重验；短：不误导成员推进。 |
| outcome/summary/paths/checks/unresolved 形状（242–292） | 给具体错字段：outcome delivered/blocked；summary 非空完整句；checks [{"name":"示例检查","result":"not-run"}]（唯一 name、pass/fail/not-run），unresolved 字符串数组；使用 E-deliver 的合法 args。 | 足：嵌套纠错；准：validateDeliveryPayload；歧：未测不谎报；短：只输出错字段例。 |
| 漏路径/多值/重复/逗号/blocked 非空 | 每路径重复 --paths，或者 --paths-json '["docs/a.md","docs/table,part.md"]'；不能用单 flag+空格散路径或同时两形状。重新给本包完整保留清单，blocked 省路径；delivered 有授权产物不能空清单。 | 足：正形状且含逗号；准：目标→P0-4；歧：不把缺清单当增量；短：一个 JSON 例。 |
| 非法/越界/非文件/他包冲突/不在可写（271–328） | 改成真实允许路径；仅目录尾 / 授权其下。若确需范围外或必要性争议，停手并以 blocked 空清单报告原因，保留原有效制品，由 Lead 请用户明确授权，勿先改外部文件/重造设施。 | 足：权限错误出口；准：writableMatch/intake；歧：不为通过改授权；短：不回全部范围以外文本。 |
| 文件缺失/读中变化/链接（111–127/337） | 路径不存在先核可写并完成实际文件，读中变化待无并发写再同 key 重试；链接/非普通文件改为项目内真实文件，不能读越界。无授权则走 blocked，非自动空交付。 | 足：文件三态；准：stableReadError；歧：纯说明仅获准无文件才可空；短：按该路径。 |
| recommendation/summary/findings 形状（592–626） | recommendation accept/rework/escalate；summary 非空；findings [{"severity":"risk","statement":"具体证据","disposition":"context"}]。severity info/risk/blocker；未知键删或改为合法键，旧 package/packages 改 scope。 | 足：形状/枚举；准：reviewLocked；歧：产品缺陷不等版交付必须返工；短：最小 context。 |
| must-fix 缺 scope/ids 不合法（495–523,622–626） | must-fix 必给 scope：{"kind":"all-covered"} 不带 ids，或 {"kind":"packages","ids":["alpha"]}（本次实际被审有效包列表，从回执取）；单 Owner 仅 all-covered。不能省 scope 暗示全组，context 不构成返工。 | 足：两例及真实 ids；准：validateScope；歧：不要指未交付的包；短：两模板。 |
| rework 无 must-fix / accept 带 must-fix / 待决 | 真实 rework 至少一条 scoped must-fix；纯 accept 不放 must-fix，非阻塞建议 context。Expert 待决结论不等技术通过；不能通过把阻塞改 context 而谎报 accept。 | 足：按角色矩阵；准：650–667；歧：不改技术结论骗校验；短：仅触发组合。 |
| verdict 缺/非法/Challenger 提供 | Expert 给完整 {"outcome":"accept","rationale":"实际依据","confidence":"high","recommendedAction":"实际下一步"}；列实际非法 outcome/confidence/risks 项，使用 review 帮助 15 格矩阵；Challenger 删除 verdict（不要代技术裁决）。 | 足：必填四键+示例；准：630–659；歧：accept 示例仅结论真通过时；短：当前错项。 |
| 3 个双结论冲突 | rework×accept 或 escalate×accept/rework 矛盾：按真实结论选匹配组合（意见要返工时 verdict=rework 且有 must-fix；待用户用待决类 verdict），不能强行改 accept。 | 足：纠错；准：verdictCombinationError；歧：accept×rework 合法；短：显示当前冲突及合法矩阵一行。 |
| 被审身份失鲜（580–588）/字节不符（671–692） | 被审报告身份变了必须 Lead 新派评审核当前基线；字节不符先核路径、期望/实际与快照，成员 restore 到有效字节或合法重交，或用户批准刷新待审后再评审。 | 足：状态恢复；准：reviewLocked/verifyArtifactBytes；歧：不能按旧 key 认领新内容；短：区分身份与字节。 |
| 包计划不可读（564–569） | 保留原计划与评审证据，从可信备份恢复可验包计划；只在冻结基线仍相同时用原合法 key，否则新评审。 | 足：恢复；准：reviewLocked；歧：不能猜单 Owner 用 all-covered 替代；短：一条件。 |

### 5.5 原生桥接与持久化/帮助资源失败 fix

原生绑定必须区分**尚未调用宿主**、已调用结果不明、已安全结清，以及正常已核实收单/已报告。原生的顶层/逐项错误都保留原 code、任务/派单及会话证据，使用下列具体 fix（不覆盖 CLI 已给的修复）。现有未知的宿主错误以 F-unknown 处理，不能自动扩大预检白名单。

| 触发（源码） | fix 目标文案 | 四问（足／准／歧／短） |
|---|---|---|
| TW_DISPATCH_TASK_REQUIRED / TW_DISPATCH_WRITABLES_INVALID | task 填 tw open 的实际非空名；writables 用 [{"path":"docs/a.md","kind":"design"}] 或单独 "none"（目标 P1），省略/[] 沿用；path/kind trim 后非空、kind 不含 :、path 为合法项目相对路径。按回执指出的项/字段修正；不能把误填 kind 的冒号段挪入 path 或改变授权，只用实际批准的 kind。 | 足：原生形状及具体字段恢复；准：目标→P1-9/parseWritableEntry 最后冒号；歧：不以拼接改路径，空数组非撤权；短：一个对象和哨兵例。 |
| 原生 tw.args 或 userDirection 形状错误 / USAGE | tw 用 {"args":["help","plan"]}；原生 tw-dispatch 的 userDirection 为 {quote,fields} 对象，quote 真实非空；按 E-native-dispatch 填实际 writable 值。CLI 拒绝形状时透传其具体 fix；不强迫用原生工具的 shell 字符串。 | 足：两个入口；准：tw-tool/tw-dispatch 与 P0 parser；歧：一层 args，另一对象；短：最小形状。 |
| TW_CWD_UNRESOLVED / TW_DISPATCH_CWD_UNRESOLVED | 在正确打开项目的 DSH 会话重试；不能从账号/标签猜项目或另传不支持的 cwd。先核实际项目和任务。 | 足：恢复入口；准：resolveChildCwd；歧：不推默认路径；短：一条。 |
| TW_DSH_CONFIG_UNRESOLVED | 核对当前 profile 插件配置读取；所需档位缺/坏用 models 与授权修复。只读帮助的严格形状仍可无快照查看，如 {"args":["help","plan"]}；不是所有操作都可降级。 | 足：配置与帮助逃生；准：tw-tool 75–80、tw-dispatch 230–231；歧：不偷用旧配置；短：一查询例。 |
| TW_TIMEOUT / TW_DISPATCH_TIMEOUT / TW_OUTPUT_UNPARSEABLE / TW_SPAWN_FAILED | 先确认原 CLI 操作是否已提交（用 run 等实际只读回执）；核当前工具/Node/宿主版本、可读输出。超时或无法解析不证明未写，不能重开任务/另建会话；已知未发生才按原合法入口重试。 | 足：不知道副作用的恢复；准：runTw 实际 spawn/timeout；歧：非信号保证回滚；短：按错误类别输出。 |
| TW_DISPATCH_KEY_MISSING / TW_DISPATCH_STATE_UNKNOWN / TW_DISPATCH_STATE_CHANGED | 不猜 key/波。按原任务 run 查看最新事实，核该项是否已有报告/仍在途；波状态变化先重新对账，不重复发送旧正文或新建。 | 足：当前状态查；准：reconcileItem 284–305,405–412；歧：状态变不是重试所有项；短：真实项。 |
| TW_DISPATCH_REGISTERED_UNKNOWN / TW_DISPATCH_REGISTER_FAILED / AGENTS_STATE_CORRUPT（映射问题） | 两端均保留原会话 ID 和原登记事实；核可信映射与宿主同一会话，修复损坏账本后再对账。登记失败不能盲目创建；只在可核验合法状态补登记，DSH 由绑定层处理。 | 足：映射/账本恢复；准：306–335/confirmCurrent/agent-map；歧：registered 未知≠false；短：无人工换 ID。 |
| TW_DISPATCH_EXPECTED_AGENT_MISSING | 续派目标丢失不等旧会话不存在。核对原映射与实际宿主归属，无法证实则 recover；合法断链/重建由原工具确定。 | 足：身份恢复；准：339；歧：缺映射不等停写；短：不发自造 ID。 |
| TW_DISPATCH_MODEL_CONFIRM_REQUIRED | 模型改变，先取得实际换模型卡用户决定，保留旧会话或按实际选项重开/回滚。 | 足：确认入口；准：341；歧：不热换；短：三项概括。 |
| TW_DISPATCH_MODEL_REF_UNRESOLVED | 当前派单 ModelRef 不可核验，不以当前 tiers 重新猜选。核原模型事实；确需换模型走角色/分包设置与确认，原波不适用时依法 retire 并核停写。 | 足：配置/快照分流；准：419/434/466；歧：已派模型固定；短：不无证重配。 |
| TW_DISPATCH_PROMPT_UNVERIFIED / TW_DISPATCH_PROMPT_CHANGED / TW_DISPATCH_PROMPT_CONFLICT | 原发冻结正文、摘要或同 key 收单不一致；保留原 ID，暂停对账投递，核可验证原冻结派单/日志；不得现场拼新正文、用另一摘要或新会话绕过。 | 足：明确恢复；准：frozenPromptProblem/374/416；歧：摘要格式合法不等正文匹配；短：一类。 |
| TW_DISPATCH_WRITER_SAFETY_UNKNOWN | 先核重叠旧写者实际停写；已作废且核实才 release-writer，无法证实不创建/补投。已解除旧 ID 不可复用为 fresh。 | 足：安全出口；准：327/350/414；歧：writer safety 未知时不重试；短：引用已审。 |
| TW_SUB_TAKEOVER_CONFLICT | 原会话不属于本父会话，不接管或投递；由原 Lead 核实，必要时合法作废并核停写后再推进。 | 足：合法身份出口；准：356/366 与宿主适配；歧：不能用新 ID 抢占；短：两分支。 |
| TW_SUB_SESSION_UNKNOWN / TW_SUB_SESSION_EXISTS / TW_SUB_SESSION_MISSING / TW_SUB_SESSION_READ_FAILED | 会话现状不可确证或已有同 ID：保留原 ID/映射，核实际宿主同父活动与完整收单日志。存在不新建，未知/创建后缺失不当不存在；确认合法恢复后再推进。 | 足：状态核对；准：subagent-session 与 reconcileItem；歧：不能凭一次读取空猜结清；短：按具体原因。 |
| TW_SUB_ACTIVITY_UNVERIFIED | 活会话未见本轮正文且旧轮活动或通知不确证；不能称已送、不能正常健康等待或另投。核原会话，必要协调原 Lead。 | 足：先核状态；准：liveUnreceived 395；歧：不是 wait-prior-turn；短：一动作。 |
| TW_SUB_RECEIPT_UNCONFIRMED / TW_SUB_PERSISTENCE_UNAVAILABLE / TW_SUB_NOT_PERSISTED / TW_SUB_FLUSH_FAILED | 创建/发送/登记回执不足以证明已收。保留同 ID、已有 messageId、映射与其他成功项，核持久化及完整收单日志；未确认不要补投或新建，也不报告本轮已送。 | 足：已调用恢复；准：sessionReceived/flush/460/495；歧：不是安全未创建；短：关键字段。 |
| TW_SUB_FOLLOWUP_UNAVAILABLE / TW_SUB_FOLLOWUP_UNCONFIRMED / TW_SUB_FOLLOWUP_FAILED / TW_SUB_NOT_RESUMABLE | 核原续聊能力、实际消息/会话与归属；无确认消息 ID/发送失败可能已经送达，保留映射对账，不重新投递。确不可续时仅依合法断链恢复。 | 足：续聊四种故障；准：subagent-session 128–136；歧：不降级非续聊后端；短：不逐 API。 |
| TW_SUB_INPUT_INVALID / TW_SUB_MODEL_REF_INVALID / TW_SUB_TARGET_INVALID / TW_SUB_EXPLICIT_SELECTION_MISMATCH / TW_SUB_MODEL_INVALID | 预检阶段指出具体派单缺项或模型形状/宿主不匹配；核合法 ModelRef（P-model）及配置、真实用户选模授权。仅回执 aborted:true 才可修配置后直接重新推进；无资格或自动结清未确认先核旧波。 | 足：预检修复与是否可重推；准：precheck whitelist+468–475；歧：不是所有模型错误都未建；短：按触发选择字段。 |
| TW_SUB_LLM_UNAVAILABLE / TW_SUB_SUBAGENTS_UNAVAILABLE / TW_SUB_PROVIDER_MISSING / TW_SUB_PROVIDER_NOT_CONTINUABLE | 宿主能力未满足预检，核匹配版本、启用及允许的可续聊后端。绑定层白名单且安全结清确认才重推；不得改用非授权模型或自动跨入口重试。 | 足：修宿主后继续；准：subagent-session 185–195；歧：服务缺失非 provider 默认回退；短：不抄安装命令。 |
| TW_SUB_CREATE_UNPROVEN / TW_SUB_START_FAILED / TW_SUB_ID_MISMATCH / TW_DISPATCH_CREATE_FAILED | 创建资格或回执不明，保留原与返回的 ID、映射；查是否已发生创建，不用自动 abort，也不换 ID 或另一宿主入口重试；只有确认合法安全出口才恢复。 | 足：创建三态；准：subagent-session 168/215–216/489；歧：拒绝非从未启动凭证；短：一组。 |
| TW_DISPATCH_LOCK_FAILED / LOCK_UNAVAILABLE / LOCK_CORRUPT | 存在并发操作或锁不可读，先核原调用/其他写者结束；锁恢复按内置行为，不要求模型删锁。只在确知操作未完成且安全时重试原动作；持续异常保留事实请维护者核实。 | 足：锁冲突恢复；准：withOwnerLock/reconcile catch；歧：不把有旧损坏 fix 当可随手 rm；短：保守。 |
| STATE_CORRUPT / SCENE_UNKNOWN | 指出实际损坏事实/未知场景/版本；保留任务和日志/制品，核对应定义或可信备份恢复，缺证先停。不把缺失事实解释为空、不猜新语义。 | 足：故障位置及恢复；准：store/derive/waves/cli 校验；歧：不能通过新 state.json 平行账本修；短：一个安全方向。 |
| ARTIFACT_MISSING / ARTIFACT_NOT_FILE / ARTIFACT_PATH_ESCAPE / ARTIFACT_UNSTABLE / ARTIFACT_SNAPSHOT_INVALID | 只在合法范围修真实文件/路径；缺失核快照，非文件/越界拒绝，变化时等实际写者结束；无效快照保留证据、恢复可信版本。 | 足：按原因恢复；准：file-artifact-repository 与 intake 包装；歧：不忽略坏快照；短：按异常选一句。 |
| EIO / EACCES / EPERM / ENOENT / ENOTDIR 等系统 I/O | 指明哪类读写及资源，检查存储/权限/路径类型/是否缺失；保留最后有效事实并核实提交状态。缺事实不当空记录，不把权限错当成功。其他系统码按 F-unknown。 | 足：OS 类错误统一可走；准：底层错误透传；歧：非所有 errno 可盲重试；短：类别化。 |
| HELP_RESOURCE_EMPTY / HELP_RESOURCE_UNAVAILABLE（旧大主题读取码） | 新 tw-dispatch 主题内置规格，不依赖旧参考文档；旧运行包该资源出错时检查安装完整性，使用支持版，不往用户机器补手抄内容。仅保留兼容诊断映射，不新增读旧文路径。 | 足：升级/兼容；准：旧 6489–6523 与目标；歧：无需取 28.9 KB 原文；短：一例。 |
| READ_ERROR / CLARITY_READ_FAILED / CLARITY_RESOURCE_INVALID（规则/明晰读取） | 返回 sourceFiles/diagnostics 的实际 layer/path/operation/code；检查实际目标是可读普通文件/目录，修权限或装回可信完整根包，再查对应 help。部分正文可用不等完整加载，不能据丢规则放宽步骤。 | 足：定位与重试；准：rules 读取分支；歧：非立新门；短：已知资源。 |
| CLARITY_MARKER_INVALID（含短节选错误） | 核实际根包内唯一、配对、有正文的 required 标记；自动 review 短节选另核 short marker 及 ≤160 码点；使用正确版本资源，不由成员修改独立 clarity 内容来通过。 | 足：格式/边界；准：markedClarityText/shortReviewClarityText；歧：读取成功≠标记有效；短：说明标记类型。 |
| RUNTIME_ERROR / 其他未识别码 | 用 F-unknown，不暴露堆栈/配置原文或假装已回滚；向环境维护者提供脱敏的 command/code/出错位置。 | 足：全量未知兜底；准：bin/tw.mjs catch；歧：不静默成功；短：保留证据。 |
| init 单目标 unavailable 与规则 sync 失败 | 根据具体目标/源/备份回执核存在性与权限；原内容仍在或保留备份时不要随意强制覆盖，修源再按用户实际选择安装。不能把有部分失败的 ok 当全成功。 | 足：非异常状态也可恢复；准：cmdInit；歧：force 不覆盖定制规则；短：按目标报。 |
| TWR_SLEEP_CONFIRM（宿主软提示，非业务错误） | 等正式成员或宿主后台任务无需轮询，先自然结束本回合等通知；确有独立同步等待需要走宿主正常确认/原生等待通道，不用 sleep 反复推进人工待决。规则不保证通知必达。 | 足：正确行为；准：sleep-confirm 与 nextAction；歧：软提示并非派发失败；短：不展示阈值或绕过方式。 |

本目录覆盖已在上述入口源码检出的固定业务错误码、动态卡 blocker、报告原因、逐项宿主错误与非错误停滞回执；history-only 的固定 fix（如 MAP_INVALID/INTAKE_FINGERPRINT_STALE/LOCK_CORRUPT）只作兼容文案，不据此增加生产可达分支。真实新增的 P0/P2 错误码及分支标签以波次 1 完成后的实际源核对；实施验收需要逐发射点覆盖/显式标明不经公开入口的内部异常，不能只以这张码表存在宣称覆盖。系统 errno 和未知宿主码为开放集合，使用安全兜底而不是臆列闭集。

## 6. 与旧参考资料对照：删重复，保留安全，不改历史原件

先按源码完成以上新帮助，再对照 [旧 DSH 编排](../../skills/team-work-v3/references/dsh-orchestration.md)、[原主 Skill](../../skills/team-work-v3/SKILL.md)、[拓扑与成本](../../skills/team-work-v3/references/topology-and-cost.md)、[规则库](../../skills/team-work-v3/references/rules.md)、[场景指导](../../skills/team-work-v3/references/scenarios.md)。本包做帮助内容差异和边界检查；**源码/旧文档全面冲突盘点由 cli-audit 合稿，不把旧内容当设计素材**。以下不是复制旧段落的迁移表，而是决定是否再向模型发送该信息的清单。

| 旧编排位置 | 取消的重复/不可靠内容 | 新帮助保留的语义和落位 |
|---|---|---|
| 3–34 身份、分工、推进、通用规则 | 重复系统、主 Skill、原生描述的整张分工表和开工流程；topic 不读全文；旧“开工 tw help 读总则”改为 lead 主题。 | L0 S0/M1–M8 保留角色隔离与只读助手；一次推进至波/停止、逐项回执、无确认前不创建、续派冻结原文和无需重复规则；T-dispatch 明确原生/终端差别。 |
| 36–45 详尽续派/修订流程 | 删除模型无需执行的锁/哈希拼装、宿主逐步伪代码；旧文“登记失败可手工补登记”的简化不能覆盖当前账本损坏守卫。 | T-dispatch-6～12 保留本轮/旧轮/未知三种等待、真实收单与模型冻结、同父/异主/未知、非恰好一次风险；错码 L4。成员同 key 修订按版本；旧 respond 已发不自动更新意见（M7/M4，Lead 收到实质变化先停并协调新评审）。 |
| 47–60 stop 与完整卡 | 不再每个主题重复全部卡面条款；只从 lead decision 取全套卡规则。 | K1–10+固定 hint：事实版本、合并来源、选项原值/原话、前置、多卡失鲜、无 ID 受阻/route、旧卡可验证才兼容；保留静止不轮询、不阻塞式代答。 |
| 62–75 作废/基线恢复 | 不在编排主题重复每个参数及日志号，按 retire/release-writer/restore/refresh 查询。 | 整波作废、回退报告非回写字节、旧写者实际核实和失效；保留恢复原字节与用户授权刷新待审的区别、禁止无证摘要、所有评审与门禁字节/身份新鲜度。 |
| 77–84 分包 | 删与 plan 帮助、拓扑和场景重复的 JSON 样例和“每成员八视角”误读空间。 | E-plan 精确 ModelRef/tier/默认，互斥无环、模型固化、完整验收、合法恢复顺序；M6/M7 保留按风险选择审查和真实依赖。 |
| 86–98 选模、配置/普通委派 | 不把真实 profile 候选常驻、手写标签或宿主底层字段；安装升级/旧配置备份是维护说明不进入每次任务帮助。 | roles/plan/models 三形状完整；默认策略与用户修改分开；普通委派原生并守宿主允许列表/精确查询/深度。旧配置迁移备份和所测宿主版本仍留参考/维护说明，不虚称新帮助实测所有宿主。 |
| 100–111 标签 | 删除尾部截断长度、阶段缩写全表、标签样例等非操作必须内容；P3 不实现词数校验。 | note 短建议、默认任务-角色-r轮、自动标签，仅显示，实际身份来自 key/sessionId。 |
| 其他 references / 主 Skill | 旧 Skill 重复命令大全/长 JSON、多个角色/场景的详细说明不随每角色重复加载；旧资料不改、不作为盲测阅读入口。 | M1–12 入口与决策，L2/L4 全量参数、规则按需/自动适用短段；固定派单含现行验收合同与真实原话按原冻结规则送达；设计、安全、工程规范不因短化失效。 |

帮助侧必须纠正的源码差异（另见审计包全表）：

| 旧说明或旧帮助断言 | 源码核对结果 | 本稿处理 |
|---|---|---|
| 旧编排 73 “list 只读列可验证版本” | cmdRestore 分支前 repair:true、坏版本进入 versions 并标 snapshotBroken | 以 P0 目标 versions / brokenVersions；新帮助发布前实测零修复写盘。 |
| 旧编排 59 仅问是否 archive，原帮助 archive 只描述只读归档 | cmdArchive 实际递归删除活动历史、未完成 partial | P0 最小只读预检+真实确认后布尔 --confirm；明确不可再 restore。 |
| 旧主 Skill / 总览 deliver 空格多路径仅收第一、CSV 无逗号路径例 | collectList 无条件按逗号切、未知游离值可吞 | P0 保留重复旗/CSV，JSON 形状解耦，错误精确指路，不将静默丢失当用法。 |
| 旧派单自动交付用法仅写 --paths 或 CSV，baselineList 说必须 --paths | cli.mjs:1955、1988–1994、5221–5223 三生成点不走细分 help；旧冻结正文存档，不能就地改 | P0-4 的新 key 文案 D-deliver 同源，旧冻结原样。 |
| 原生以数组 {path,kind} 透传 CLI，旧帮助未限制 kind 分隔符 | tw-dispatch.js:242–255 trim 后拼接，cli.mjs:440–462 按末冒号，kind 内冒号可被重解进路径，现有非空检查不够 | L0/L2/fix P1 共享无歧义形状；正常 CLI 末冒号及合法 path 冒号、none/[] 兼容。 |
| 旧稿的按 stop 判断逐项结果数组（第一轮本分件说明过窄） | tw-dispatch.js:514–521 新派批含旧轮等待时 stop:wait-inflight 但数组仍 dispatched；仅原在途入口返回 inflight | T-dispatch-3 与 schema 描述按实际入口/在场字段读，不增枚举、不改对账算法。 |
| 旧编排 82 model 示例缺 tier，旧 plan --help 缺 ModelRef 明显字段，89 写 packages.json[].model | planAcceptance/materializePlan 支持 tier 与 ModelRef 对象；真实根 items；roles 用字符串/tier，方向认领规范化允许对象或字符串 | E-plan/E-plan-tier 提供有效对象；P3 账本显示修辞仅记录，不改 schema。 |
| 旧编排 82 “同内容重复一律零写” | cmdPlan 在合法新 userDirection 时 possible preparation/authorize 写（无 replanned 不等无任何新授权） | 帮助明确无新事实幂等与真实授权记录区分；保留无 re-planned/不解 blocked。 |
| 旧编排 88 仅展示 roles 精确字符串、clear/resolve 未互斥，旧 fix 引坏表 resolve | parseRoleAssignment 另有 tier；updateAgents 拒坏映射；resolve 在 set 后全量覆盖；normalizeRoleEntries 忽略坏 roles，actualChanges 若空可能不写，若有语义变更又可能丢未指定坏值 | P0 互斥、坏映射不造自愈；好映射分清物理修复与语义变化、仅修指定键。 |
| 旧概要“技术裁决仅按用户明确授权”以及各处 scope 无条件必填简述 | scenePolicy 默认 core，修改设置才需明确授权；validateScope 仅有 scope 时检查，must-fix 强制，Expert accept×rework 合法 | L0 S0-3、P-expert、review 精确 15 格与纯 accept 条件。 |
| 旧编排 13 只有数组 writables，CLI 支持 none；note 说含包语义时可省 @包 | 原生无 none，buildDispatchLabel 有包总添加 @包，note 词数/井号仅说明未强制 | P1 原生 none；标签去语法承诺，不新增 P3 强校验。 |
| 旧编排 39 “replace-owner” 宿主恢复路径 | runtime-v3 无此命令或 token；实际新建判据 session reset/释放旧会话/可证断链 | 不新增换人命令；按实际换模型卡/旧写者安全，拒绝凭缺映射新建。 |
| 旧编排 74 多包须指定，但未明示单 Owner 禁 package、评审在途 | cmdRefreshArtifacts 禁单 Owner package；describePendingCards 会签带 REVIEW_INFLIGHT 阻塞且确认拒绝（未前移） | 修正命令帮助：可准备但评审未结束不确认，原等待/取消路径保留，不前移守卫。 |
| 旧编排 55、主 Skill 决定卡 ID 未覆盖单张 round-limit；migrate 只说 wave 赋号 | cmdDecide 必须 ID；cmdMigrate 会写快照且 ok:true halted | L2 decide/migrate 及 L4 状态出口。 |
| 旧帮助/basis、release-writer revoke 指路 | cmdRoute basis 仅 truthy 且移旧路由，两个阶段可消费同 route，直接介入与合法回流存在；release-writer 共用 fix 要 quote | P2 本轮只修 skip 空白依据和现有路由记录被删（追加普通行、同源末匹配）；消费追踪和回流规划不纳入实现；撤销分别处理理由。 |

保留四类不可丢失边界的核验：① **人工确认**（K1–10、现行固定 hint、不改 facts/choices 与指纹）；② **静止和健康等待**（S0-2、T-dispatch-4～8、M8/M10，不声称通知必达、不让等待合法化扩权）；③ **旧写者释放**（S0-3、retire/release/abort、L4 逐项错误，作废非撤权、后续活动失效）；④ **盲测**（仅精简 Skill、原生工具描述、tw help 各层和实时报错可取；模型禁止读源码、references、docs、.team-work 内部事实/历史和调用其他主体代解题，保持原有合法业务文件/验证路径不扩大权限。任务 3/4 才实现和验读封锁；任务 5 实机后才决定旧参考去留）。不以“参考资料保留”掩盖新帮助不可达，也不因阶段设计而执行盲测。

## 7. runtime-v3/help/ 深 Module、四路实施接缝与一致性机械门禁

### 7.1 推荐拆缝及 Interface（均为拟议）

当下 checkFlags、COMMAND_SPECS、collectFlags、collectList、twInner switch、COMMAND_HELP_DETAILS、helpCard、fixHint 均耦在 cli.mjs。仅把长文本挪到文件并不能消除两张参数表；改一 flag 仍可能忘 help 和原生降级白名单。推荐 1 个真实参数规格源（parser 使用而非另一套宣称的 schema）、只读帮助编排 Module 和纯错误呈现 Module。业务校验、状态与写逻辑仍留原 Runtime，帮助不自己推导状态/权限、不触发写盘、规则按原读取方法注入。调用者只需要很少方法，所有命令渲染、示例、错误修复集中在各自文字文件。与已冻结确认事实和领域校验的接缝不移动签发逻辑。

拟议目录与职责（与 cli-audit 定稿一致，不是本轮新增文件清单）：

~~~text
runtime-v3/
  cli.mjs                 # 现存业务 switch；旧导出兼容 re-export
  help/
    contract.mjs          # 唯一真实命令/全局选项/主题/分支规格
    parse.mjs             # 共用纯解析与帮助分流
    index.mjs             # 统一只读帮助入口
    errors.mjs            # 结构化问题到失败回执/修法
    content.mjs           # 固定内容组装配及同步 L0 读取
    member-hints.mjs      # 新派单及交付示例共享提示生成
    lifecycle.json        # 8 命令说明、示例与 fix
    member-review.json    # 2 命令
    recovery-ops.json     # 11 命令
    topics.json           # 总览、7 主题、共用 P-* 文案
    native.json           # L0/原生说明及平台共用 fix
~~~

**小 Interface（均为拟议伪签名，不另造用户字段）：**

| Module Interface | 调用者需要知道的内容 / 不变量 |
|---|---|
| help/contract.mjs: COMMAND_SPECS、GLOBAL_SPECS、HELP_TOPICS | 每个实际 flag 的 arity/single-repeat/enum/requiredWhen/forbiddenWith/legacy-rejected/internal，含 CLI 与原生共用的可写条目解析与无损序列化条件，以及合法帮助字面值位、模式、内容组；用于真实 parser 和 help usage/参数索引，不是平行校验。全局根按现有 CLI 入口及原生 args 透传。模型闭集及标准产物提示取既有定义，kind 不新增枚举；动态授权/状态仍由业务处理。 |
| help/parse.mjs: parseCommand(argv,{allowProjectRoot?})、classifyHelpQuery(argv)、isStrictReadOnlyHelpArgs(argv) | 纯 argv 消费，返回互斥的 help/command/{kind:error,code:USAGE,issues}；先帮助分类后业务，无任务/配置/写盘。统一严格白名单，不把任意含 -h 降级为帮助，保留合法文本/路径值位。handler 只收规范 values/flags，不再重扫原 argv。旧 KNOWN_COMMANDS/classifyHelpQuery/isStrictReadOnlyHelpArgs 从 CLI 兼容导出。 |
| help/index.mjs: async getHelp(query,{projectRoot,packageRoot,userRulesRoot,readFileFn,readdirFn}) → JSON | root/command/静态 tw-dispatch 不读任务/旧参考，缺配置也能读。lead/clarity 调既有实际规则选择器，保留读失败/标记诊断，返回真实来源；帮助不新增业务授权。缺资源明确 complete:false/diagnostics，不能回退长旧文。 |
| help/content.mjs: loadHelpGroup(group), nativeDescription(name) | 固定组文件名，按需读并可注入测试桩；topics.json 提供共用 P-* 文案及 topics；native.json 同步只读 L0 描述/共同措辞供 settings 和原生 schema，member-review.json 固定 dispatchNotices 供 member-hints 的派单生成器（波1同步读取最短文案或由原有异步派发入口注入加载结果，不对每历史正文重渲染）；缺件有最短安全准确指引。无请求指定动态路径、远程查询、真实模型值缓存。 |
| help/member-hints.mjs: renderMemberActionHint({task,key,role,outcome?,hasWritable?,baseline?}) | 仅读入实际派单事实/已验证完整清单条件和统一 contract，按固定成员组 dispatchNotices key 生成操作提示、基线说明和 dispatchExample；缺组数据提供准确最短导航，不影响业务派发。只为新 key 生成，历史冻结及两个摘要照原字节读取，不算新授权。成员组 key 由波1冻结、波2仅填词。 |
| 每组静态数据 | {commands:{name:{summary,parameterNotes,branchNotes,examples:[{id,args,preconditions,bind?}],notes,seeAlso}},fixes:{code:[{when,fix,example?}]}}；参数文字引用已冻结 flag/P-* key，usage/required/repeat/type/default 来自 contract。args 是真实字符串数组，preconditions 和 bind 为提示/隔离测试夹具，不作额外工具参数；原生对象例也为纯 JSON。每个 code/branch 有唯一组负责。成员组另有 D-deliver 五 key 的 dispatchNotices，与命令参数同源，首次/续派动态注入真实事实。topics/native 放共享字段及平台错误数据，不在组文件手写 parser。 |
| help/errors.mjs: renderFailure({command,code,message,reasons?,issues?,operation?,surface?}) | 仅按结构化问题及静态内容呈现，不读任务/配置；issues=[{flag,path?,rule,expected?,actualType?}] 及 operation 来自产生失败的具体分支（rule 即本文 reasonTag）。按具体分支、命令/码、公用与安全兜底顺序输出现有 envelope+fix，有界错误文本；不解析旧 message 猜事实，不回显整段业务输入；不删 code/reasons/逐项收单证据。业务卡 blocker/recovery 可复用 fix 数据，不能改事实与选项。 |
| 现有 rules/业务模块 | 完整意图、批准指纹、锁、writer safety、报告/派单字节校验保留。错误只增结构化原因接口；状态卡 facts/choices 不过帮助模板。resolveLeadGeneralRules/resolveLeadRules/inspectClarityHelp 保持原来源和诊断 Interface。 |

依赖只向下：contract/parse 无业务 I/O；index/errors 消费 contract、content 和既有 rules；member-hints 只消费 contract/content 与当前真实派单参数；CLI 解析、执行后交渲染；DSH 只消费 parse 的严格帮助分类与 native 描述/错误呈现，不从帮助读任务状态或反向导入 CLI。真实原生 JSON schema 仍只描述 args 或 task/note/writables/userDirection 及实际回执。波次1固定纯 JSON 内容字段/键，并使新 Module 可导入、可用注入夹具验证；波次2各静态组独立编写。小 Interface 同时支持 21 命令、两工具和全部 fix 的测试，集中规则与合法例，不引入第二份权威事实、schema 库或后台帮助设施。

**兼容影响（批准时需明确）：** 新帮助允许有目的的呈现字段收缩：总览 commands 仍同键、topics/notes 保留，complete 指静态帮助目录成功；不读规则，故不发假空 leadGeneralRules/leadGeneralRulesSources，明确导航 tw help lead，真实规则正文/来源/diagnostics 仅在该主题。lead decision 单份 sections（及 confirmationFactsHint）替代重复 rules/text；dispatch/progress 单份 text+来源；clarity 单份 sections[].text+sources/diagnostics，不再同时回 formatted 及合并 text 副本；tw-dispatch 移除 packageReference.content。状态、报告、决定卡、自动呈现与既有规则选择器的业务输出均不因帮助改版而变。源码核对：旧测试 tests/runtime-v3-dsh.test.mjs:1001–1019 明确断言 packageReference 原文、总览与 lead 相同正文；tests/runtime-v3-rules.test.mjs:1028,1089,1149–1172、tests/dsh-plugin.test.mjs:548–549 有实际规则合并/来源和总览消费者。波次 1 独占已有测试的**帮助呈现专属断言**迁至真实主题或过渡注入夹具，波次 3 以新增总一致性测试验最终内容，规则内容/用户覆盖/降级/无重复/固定 hint 检查不删。其他生产消费者及仓库契约在波次 1/3 全仓按字段引用复查；旧外部 CLI 帮助 JSON 的未知消费者不宣称全面兼容，保留同命令发现入口/业务字段，升级应同时带对应包和主 Skill，旧 Skill 引用总览的使用者按新导航查主题。不是旧任务状态迁移。

### 7.2 任务 2 实施分包（建议精确可写范围；不是本次实际派发）

波次 1 单 Owner runtime-bugfix-and-split：先按 cli-audit 修 P0/P1/P2 运行时行为，单一参数规格含新 --paths-json、--confirm、原生 none 与严格 flags；完成全部接缝和内部问题标签、可构建且测试可调用的临时帮助挂接；独占原有派单三生成点与冻结摘要保护的适配、原生入参无损校验和回执 schema 说明接缝，波2不回写执行源码。共享 schema、公共导出与装配在波次 1 冻结；波次1独占已有 parser/绑定测试适配，编排不另造能力；单独保存修复/拆分各回归，不能让现有 help 宣称未实现功能。仅实现本轮实际批准的真 BUG/防死门修复和帮助重构；不得借重构扩大异常拦截，现有守卫/合法恢复保持。若任一修法有未批准实质争议先停并请示，不造平行设施。

| 波次 2 包 | 独占可写模块与覆盖 | 读接口 / 交付标准 |
|---|---|---|
| help-lifecycle | runtime-v3/help/lifecycle.json | 8 个命令 open/intent/roles/plan/dispatch-plan/run/decide/route 的参数、示例和实际分支 fix，含全部 amend、模型三写法与直接授权；读冻结 parser/shared key，绝不再改 CLI。 |
| help-member-review | runtime-v3/help/member-review.json | deliver/review 全输入、收据、完整清单/逗号、15 格矩阵与 scope/基线纠错；成员组填 §4.1 D-deliver 五 key 与例库，波1既有生成器按固定 key 消费；从共用形状/实际 intake 原因标签读，不改 intake。 |
| help-recovery-ops | runtime-v3/help/recovery-ops.json | 11 个 gate/models/init/restore/refresh-artifacts/retire/release-writer/dispatch-abort/migrate/archive/agent-map 全参数/例/前置/状态回执，特别 8 个低频；读冻结接口、不改业务。 |
| dsh-and-skill-sync | runtime-v3/help/topics.json、runtime-v3/help/native.json；dsh/settings.js 的 L0 文字调用接缝；skills/team-work-v3/SKILL.md | 唯一共享 P-* 文案 Owner，L0/L1/主题/L3 及平台 fix ；源点固定读取规则/短段，原生参数/回执与波次1已经接入的 tw-tool/tw-dispatch 描述读取接口一致（本包不再写这两个文件），移除巨文读取；本包不改命令帮助文件、规则权力/独立 clarity 或历史参考原件。 |

原 roadmap 的前三包标成 8+2+10 只有 20；实际 21（help 导航另算，不是第 21）。按上表 8+2+11 并由第4包负责总览主题，确保低频 agent-map 等不掉队。四包只有事先冻结的接口和共用 key 依赖，不写同一文件；波次1固定共用 key/字段并以只读测试桩验证装配，不写波次2独占的五份 JSON；波次2由第4包填写共享正文；按同一加载器合并各固定组，波次 3 查全量，不允许通过占位、未知 key 或“以后补”进发布。各包可加独占定向测试文件（命名由 Lead 在正式计划确定），共享 test helper/manifest/文件清单只由单一汇总包更新；不在本任务创建任何这些文件。

波次 3 impl-verify：唯一汇总 Owner 通过原包合法返工关闭接口/接缝缺陷，独占新增 parser/help/example/原生描述/规则输出总一致性测试与 docs/file-inventory.json（新增或迁移必须同步）；包 JSON files 已含 runtime-v3/，确认打包实际含帮助模块和完整规则资源，保留现存 reference 不提前删；全仓 npm test、必要隔离非模型验证通过后进入独立评审/Expert/用户实施验收。失败定位到所属包和固定 Interface，先保留最后有效制品，不用改授权/弱化检查换通过。

### 7.3 波次 3 机械门禁与本轮证据边界

以下是实施验收规则（任务 2/3–5 分工不混），不是本轮已通过的测试计数：

| 门禁 | 机械判据与失败处理 |
|---|---|
| G1 单参数源完整 | 比较实际 help/contract + parse 注册集合和 cli switch/动作注册、help.commands 键以及 21 单命令渲染；每条支持 flag 的 arity/repeat/enum/必填/互斥/默认与 help 同源；废弃 --model-hint、run --writable、旧 open 列表标拒绝而不算支持。flag 变化必须同步原生映射和错误 fix；任一漏/多报失败。 |
| G2 help 零写与分类 | 无任务/配置/规则目录和坏索引、只读隔离根环境调用 root/-h/--help、21×双入口及所有主题，核实际任务/索引/日志/映射/配置字节与目录树不变（不只比 mtime）；全局 --project-root/TW_PROJECT_ROOT 优先级、合法值位与原生透传/会话 cwd 兼容；原生配置读取失败时严格白名单可达，恶意或歧义值不能降级进业务调用；合法文本/路径恰为 -h/--help 的值位按现有业务语义，避免静默吞 flag/路径。CLI help help 未知，help clarity 无子主题拒绝；help --help 与带业务参数的 help 仅按分类和严格白名单原契约，不扩大配置失败豁免。 |
| G3 例库全量可运行 | 自动逐 E 和所有 help example 解析外层 JSON、argv 每项字符串、内层 JSON，使用真实 parser/CLI 在隔离合成项目与明确 API stub 上执行正例/负例；不能只解析示例 JSON。fixture 绑定实际 task/dispatchKey/decisionId/ref/source/fingerprint/sessionId，检查合适阶段、授权、真文件、旧写者、实际回执；预期“准备/待决/路由/只读/写入/拒绝”精确区分，不把 ok:true 当实施成功。输出要能复制到 native args/终端；原生例校验其对象形状和传参。 |
| G4 P0 安全回归 | 21 命令未知旗、重复单值、开关带 false、游离 token、合法重复；错误选项在业务调用前拒绝，不写业务事实；既有业务拒绝/迟到安全事件处理不变。restore --list 坏索引零写/坏快照分列；archive 预检零删、真实删除/不可 restore 及 partial 披露，裸调用不删除，确认旗无值且按原归档保护/结果执行，已归档幂等；deliver 多路径、带逗号及原 CSV 分隔语义、完整清单遗漏显式、blocked 保留；新派/新 key 续派 prompt/promptFull 与 dispatchExample 采用 §4.1 新合同，分别走首派/已有清单/空清单、JSON/普通重复旗标/blocked，检查实际 parser 可达；既有冻结旧正文、promptFull、两个 digest 及实际冷恢复选择字节一致，旧坏冻结不冒充新模板；roles 坏表保留映射及 resolve 互斥、单键显式无语义差异但实际清理坏值（storageChanged/repairedRoles），保留未获准其他原值、全量 resolve 清坏值、重复无物理写；gap 显式/自动 ID 碰撞与成对答复。 |
| G5 跨端能力 | 以 fake runTw 记录 argv，原生 writables 非空数组/none/[]/缺省及 direction 与 CLI 等价（除固定 managed-by/json）；逐字段 round-trip：普通项、平台合法 path 内冒号及 trim 兼容一致；kind 含分隔冒号/原非空条件不满足时指明数组项，拒且不调 CLI，不静默改字段；其它路径校验沿原 CLI，不加新限制。note 仅标签；内外合法/非法 shape 一致。输出 schema 枚举与真实 stop/nextAction 对齐，逐项 evidence/failures 不漏：新派入口 stop:null+dispatched（wait-children/recover）；新派旧轮等待 stop:wait-inflight+dispatched（wait-prior-turn，混合批也验）；原在途入口 stop:wait-inflight+inflight（按三 nextAction），其他静止 stop 不伪造数组。同批部分失败不被成功项掩盖；不改原对账算法。 |
| G6 错误全分支 | 以每发射点 reasonTag + surface 固定清单对照本节 code/理由库；UT/公开 CLI 隔离覆盖 USAGE 分支、INTAKE_REJECTED 聚合、全部真实预检/会话码、卡 blockers/停滞/诊断与开放未知 fallback。每个 fix 指有效命令及可解析合法模板（无上下文则必要核实），不把原 3 KB 原文或完整 config 回显；使用合成 canary（长文字/未知键/括号）核诊断未泄露、多理由完整、重试可达且不绕确认。 |
| G7 审查/授权新鲜度 | 15 格 Expert 矩阵逐格并发与条件校验；Challenger 非作者、只审有效交付包、must-fix 并集与 scope 合法；完整路径/版本/摘要、合同变更须重评/重裁/重批。确认卡 factsVersion/完整事实/choices/原绑定不漂移、多卡/旧坏卡/候选/刷新/恢复与 ID 不互换；静止、前置/失效均不派发。不新增授权或评审。P2 route 仅检查空白 skip 依据拒绝、有据登记、原参数/回执、旧记录保留及 gate/推进均取同 route 末匹配、读写失败不覆盖真实旧事实；不以未来路由机制为验收。refresh 保留准备卡/在途动态确认阻碍的既有分支，不新增拒签或轮次规则。 |
| G8 资源/P3/大小 | help root 不读取旧参考；tw-dispatch 帮助注入旧 ref 读探针应为零（文件缺失仍得完整静态主题）；Lead 用户空覆盖/包默认/项目追加及同文时点去重非 ENOENT/ENOTDIR 诊断不退化；clarity public/review 真标记且短自动段唯一（原资源不改）。检查无重复全正文，提高导航/角色分流；按 §2/3/4 实际 UTF8 字节数与改前同 fixture 比较，超预算说明实际不可删边界，不声称 token/盲测结果。扫描制品/example/fixture 无真实本地信息、无私有配置、无绝对环境路径。P3 note 词数、旧评测脚本等不实施。 |
| G9 集成与失败路径 | 公共接缝 import/打包资源/文件清单一致，npm test 全量回归（真实宿主测试未配明确标跳过）；测试优先通过真实入口，不保留“只验文案不验 parser”的平行测试。验证 IO/并发/坏状态/幂等/旧任务，保留历史原证据；任何未验分支列未覆盖及后续方法。 |
| G10 盲测交接 | 任务 2 只做确定性测试；任务 3/4 另设计/实现纯盲测读取守卫与每分支合法状态生成、三态判分，零模型确认全夹具可达，任务 5 才执行实际模型并判断旧参考处置。不能提前运行批评测或让实际模型读源码补答案。 |

批准本方案意味着同意本次帮助文字和必要的 P0–P2 接口修复目标、帮助呈现兼容变化、实施与测试分工；不意味着本轮已实现、不批准额外 P3、新治理设施、宿主升级或市场发布。合稿前必须与 cli-audit 的具体修法、错误码和参数名逐一核对，尤其 archive 布尔 --confirm、deliver --paths-json、roles --resolve、gap 唯一性、native writables:"none"、route --basis、refresh REVIEW_INFLIGHT；已确认冲突以实际批准方案与实现后的门禁为准。任何改动其他产品文件或评测证据均非本派单范围。

### 7.4 本设计分件的最终自检与合稿交接

- 实际验证仅为 §1.2 的源码导出/只读帮助探针，以及本文静态验查：21 个命令标题齐备、7 个主题及原生 tw/tw-dispatch 说明在场；55 个 JSON 围栏块（51 个 argv 字符串数组，其余原生/配置对象）均可 JSON.parse，所含 JSON flag 值可解析；逐表检查列数与四问标记无缺。定向扫描 CLI/Intake/Store/derive/waves/rules、文件原语和两个原生工具/宿主会话适配源码，检出的 123 个固定错误码及兜底字面均在本文说明中（这不是逐错误分支的运行覆盖）。部署后的 parser 及业务前置状态有效性必须按 G1–G10 证明。
- 全文静态脱敏检查未检出本地环境路径、真实帐号/配置标识或私有模型值等本次重点模式；所有例子使用合成值。新增修法例未用真实任务执行；本次未运行产品 npm test、真实宿主/schema literal union、盲测或外部模型请求。
- 与同波 cli-audit 定稿核对修复后接口及拟议模块目录：三个命令组 JSON+topics/native 两数据组，波1共享 contract/parse/index/errors/content/member-hints，波2四包无重叠，波3只新总测试/清单。合稿将本文相对源码链接由 design-parts 深度调整为最终 docs 文件深度，去除重复的审计说明但不得丢掉文案、四问、参数与错误例。
- 第2轮针对意见逐项独立回看 cli.mjs:440–462、1955–1994、2345–2372、2653–2673、4080–4093、4861–4909、5221–5223，tw-dispatch.js:239–259、514–521，derive:252–258、gate:197–221 和工程 workflow 的 route/合法回流；证实 kind 分隔歧义、原生数组选择、自动交付提示及角色修复事实。第三轮按最新用户授权撤回上一轮尚未完备的 route 深入机制及非死门额外防御，保持真实修复和原有安全边界。同步 L0/L2/L3/L4、§4.1、§6、G4/G5/G7 和同波审计定义。再次核验表格、四问、全部示例形状与新回执/接缝标识；只读源码及设计静态核验，不执行缺陷修复后的产品行为。
- 第3轮人工门裁剪：route 仅保留真 BUG 修复（非空白 skip 依据、旧行追加留存、读错不覆盖、取末匹配）；取消替换/消费追踪/回流新机制及验收。归档回到最小只读披露和布尔确认；恢复保留原 list 优先/裸报告号匹配，刷新保留可签及原确认阻碍；删除额外 CSV 猜测、根选择拦截、一般形状/状态防御，保留真实误参、坏值落盘、歧义答复和防死门出口。与同波审计最终错误码逐项对齐。静态验查所有现存 JSON 例、四问、命令集合及脱敏通过；未执行任何实施或盲测。
