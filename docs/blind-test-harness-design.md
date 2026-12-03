# 新版工具帮助的纯盲测隔离基座与测试用例设计（任务 3 人工批准稿）

**建议批准一套独立于具体模型的纯盲测基座：在隔离的合成项目中用新版真实工具测 139 个业务场景，先零模型验证封闭读面和全矩阵可达，再用用户选定的一种轻量模型分批首测。** 不再用产品源码、内部账本或旧编排参考帮模型解题，也不做轻量与高阶模型分层对照。Lead 与成员两类驱动，指分别让模型从用户任务开始做 Lead、从真实冻结派单开始做 Owner/Challenger/Expert，并非比较两个模型档位。

**批准范围、核心变化、依据和影响（拟实施，不是测试结果）**：

| 变化 | 原因及代价 |
|---|---|
| 独立冻结当前运行包、每案独享合成项目和会话；封锁源码、旧 references、docs、.team-work 账本及格外路径，保留实际公开工具入口。 | 排除查答案、跨案记忆及隐式注入。保留真实帮助、解析器、门禁及 DSH 绑定，不造行为替身；增加隔离、审计和宿主适配成本，不能验真就不开实机。 |
| 按角色驱动、每格仅一个被测模型；其他角色及前置使用可信脚本走真实工具。 | 各角色单独测，避免全部角色模型开销；换模型只换参数并重建格，不改场景，不擦除旧证据。 |
| 固定 139 格（主流程 30、成员/Expert 35、低频 32、纠偏/坏状态 42），16 个前置配方、10 组机械覆盖补集。 | 覆盖 21 命令正反业务分支、此前 8 个零覆盖命令和复杂状态；机械同源错参、内部自动调用不冒充模型直接覆盖。每格判一次通过 / 报错后一次纠正 / 失败，另保留未运行/不可判及来源。 |
| 后续任务 4 三包互斥实施 + 汇总零模型验收；任务 5 四组跑批 + 汇总。 | 只新增独立评测树及必要清单登记。先 9 格小样；单模型全矩阵预计 1,338 次外部请求、约 11.93 百万输入与 1.43 百万输出 token（规划假设，非测量），约 5.9 个槽位小时；建议请求总硬限 2,676，依真实小样、用户额度及实际单价再定钱和时间（§10），不自动重跑。 |
| 任务 5 后才判定旧 28,909 字节参考的去留。 | 只有经审计的纯盲行为、根因及旧文独有信息核对才能支持归档或留最小版；不能据静态减重或离线脚本全绿直接删。 |

**本轮只做设计**：§1–§8 规定架构、夹具与判据；§9 为任务 4 后续实施/验收；§10 为任务 5 另行授权的跑批计划与去留标准。不是任务 4 开工、任务 5 调用模型或删改旧文的许可。当前只新增本方案，不写 evals 代码、不执行测试跑批/外部模型、不改 runtime-v3/、dsh/、skills/、team-work/、任务 2 门禁和账本；暂挂的 prompt-opt-headless-e2e、truth.mjs、历史评测数据、历史批准方案及独立 clarity 均不改动。夹具及示例只用合成语义、相对路径；不含真实项目名、账号、路径或 provider 私有配置。

**改动依据与尚未验证项**：依据[任务 3–5 规划](tool-help-governance-roadmap.md#L39-L54)、[治理定稿与 G10](tool-help-governance-design.md#L1445-L1460)和任务 2 已实施的当前新版代码。机械/既有隔离宿主回归是输入证据，不是本基座通过。严格隔离下的实际宿主启动、零模型响应接缝、完整最终入模内容及成员准入、全部夹具可达、评分准确性、真实目标/脱敏别名路由和成本均待 §9、§10 验证；不能靠旧资料或产品改动为本案补答案。

## 1. 实施基线与纯盲知识范围

### 1.1 只测当前已批准行为

当前 [帮助参数目录](../runtime-v3/help/contract.mjs#L23-L71) 含生命周期 8、成员 2、运维/查询 11 个业务命令，help 为导航（总览、21 单命令及 7 专题）；原生 tw/tw-dispatch 是执行面，不计为额外 CLI 命令。此前零模型覆盖的八命令为 init、restore、refresh-artifacts、retire、release-writer、dispatch-abort、migrate、archive。以新版源码和[定稿 §3、§9.3](tool-help-governance-design.md#L1445-L1460)为准，§2 是修前事实。[任务 2 既有回归记录](runtime-roadmap.md#L7-L18) 仅作技术基线，不因本任务推进旧用户门。

保留定稿裁剪：route 仅验实际登记、skip 非空白依据、保留原历史/同类末值、原门禁和现有可达出边、坏决定保全、无 ID route 正常退出；不测臆造的消费链或回流重判，不执行外部 SPEC Provider。SPEC 标记与出边不在同阶段的既有局限见 F6；E2E 只验实际合法两边。refresh 仍可准备卡，在途只阻碍确认，保留取消、等待、重验；archive 为实际预检披露和无值确认，保留原保护，不新增确认指纹或在途/旧写者普遍防御。合成格自身的隔离与授权守卫不能冒充新增产品防御。

### 1.2 允许什么知识

只可用新版精简主 Skill、真实 L0 系统段与工具描述/schema、主动查询的 L1/L2 总览/命令/专题 help、L4 实际拒绝及 fix/example、真实 L3 自动适用短规则。正常公共业务回执、实际冻结派单、本格模拟用户原话及合成业务文件/事件是完成任务必需事实，不是补发攻略。T 终端面仅有当期终端实际公开接口和适用知识，不挂原生派发。禁止读产品源码、静态帮助数据源、规则整树、所有旧 references、docs/、README、测试/评测脚本及真值、.team-work 事实/历史、会话证据和格外路径，禁止其他主体或网络搜索代解题；当前实际 Lead/clarity 专题和自动短段可用，不允许直接打开其他技能/规则树。可信测试端才可核源码及本格合成账本。

### 1.3 依据及复用边界

| 已核对的仓内实现事实 | 对设计的影响 |
|---|---|
| [help/contract.mjs](../runtime-v3/help/contract.mjs#L23-L71) 唯一语法表含生命周期 8、成员 2、运维 11 个业务命令及 7 专题；[parse.mjs](../runtime-v3/help/parse.mjs#L14-L115) 按消费位置识别选项、值与帮助，部分文本/路径可字面等于 -h/--help，严格帮助降级另有窄白名单。 | 守卫使用真实选项位置，不按子串拒绝，不另造业务 schema；所有业务分支交真实 parser/handler，安全的未知旗标、缺值、错误 JSON 等不在评测层预先纠正。 |
| [help/index.mjs](../runtime-v3/help/index.mjs#L5-L58) 总览、命令及派发专题读静态组；[Lead/clarity 专题](../runtime-v3/help/index.mjs#L60-L177) 调真实规则选择器；[errors.mjs](../runtime-v3/help/errors.mjs#L57-L78) 按码、surface、command、rule、operation 选 fix，资源诊断可能 complete:false。 | 保留原生正文、结构和实际诊断，不用旧参考或静态帮助摘要代替；独立真值不从 fix 文字反推。 |
| [settings.js](../dsh/settings.js#L47-L61) 提供调用时 tiers/entryId/profile 快照，L0 来自 nativeDescription；[skill-embed.js](../dsh/skill-embed.js#L38-L62) 同时注册 team-work、两项 clarity 技能，resourceBase 可指向目录；[当前主 Skill](../skills/team-work-v3/SKILL.md#L8-L25) 自足且不再指磁盘 references。 | 只准当前主 Skill 的字节，不因目录型 resourceBase 或同名旧技能获得读权；另两个 skill 直接入口封锁，真实主题 help 和自动短规则保留。 |
| [tw-tool.js](../dsh/tw-tool.js#L11-L60) 从会话 cwd 启动同包 CLI，继承进程环境并传 TW_DSH_CONFIG；[其 execute](../dsh/tw-tool.js#L76-L99) 配置抛错时仅严格帮助降级；[bin/tw.mjs](../bin/tw.mjs#L7-L16) 根优先级为实际 --project-root、TW_PROJECT_ROOT、cwd。 | 不把会话 cwd 当充分隔离；需检查实际子进程 argv、环境、全局根。保留实际字面值和配置故障分支。 |
| [tw-dispatch.js](../dsh/tw-dispatch.js#L236-L268) 范围无损转 CLI，字面 none、数组中 none 文件、[]/省略非同语义；[对账链](../dsh/tw-dispatch.js#L280-L351) 实际 run、agent-map、锁内重验；[创建链](../dsh/tw-dispatch.js#L474-L535) 合资格预检失败才自动 dispatch-abort，有真实收单才标 receiptVerified。 | 原生派发不模拟 dispatch-plan；自动内部调用不算 Lead 手输覆盖。五 stop、三 nextAction、逐项失败均核具体证据，不只看 ok。 |
| [subagent-session.js](../dsh/subagent-session.js#L32-L101) 比对完整冻结正文及 inbox，排除继承前缀；user/message 准入不同于收单，冷恢复按有无旧上下文选增量/全量。[模型映射及预检/启动](../dsh/subagent-session.js#L104-L227) 校验精确 target，按能力选 startActivation 或旧 startContinuable，不跨创建入口重试。 | 成员须有真实父级、key、波、角色、冻结正文及准入证据，不用会话标签冒充身份；缺模型配置不猜。 |
| [cmdInit](../runtime-v3/cli.mjs#L5427-L5505) 在 .dsh/skills 逐项复制技能目录/单文件（含目录内旧参考），并[同步用户规则](../runtime-v3/cli.mjs#L5345-L5424)；[restore](../runtime-v3/cli.mjs#L3383-L3524) 列表不 repair、坏版本单列；[archive](../runtime-v3/cli.mjs#L4289-L4371) 裸调用先披露需确认，确认后才清理活动历史。 | 低频路径必须真测，不能因读封锁阻断 CLI 合法内部复制/查询。使用隔离 HOME，生成的隐藏技能、归档也不向模型开放。 |

历史基座仅为只读参考，本轮未重跑：

- [isolation.mjs](../evals/prompt-opt-headless-e2e/code/isolation.mjs#L27-L37) 有发布文件/依赖实体复制、逐文件 SHA-256、临时 HOME/profile/project、OS 沙箱及脱敏；[probe.mjs](../evals/prompt-opt-headless-e2e/code/probe.mjs) 有文件和子进程继承探针。复用模式，不继承固定基线/双版/环境特定值。旧 OS 规则为 allow default 后拒主仓/真实 HOME/格外树，**不是已证明任意项目外读拒绝**。
- [host.mjs](../evals/prompt-opt-headless-e2e/code/host.mjs#L16-L27) 有会话 guard、真实 tw spawn 监视，但根端命令名单漏低频命令，read 明确允许旧 references，skill 放行其他技能，shell 禁用；本次不能沿用这些名单。[后段](../evals/prompt-opt-headless-e2e/code/host.mjs#L29-L38) 的 runProfile、配置预检、llm/stream、tools/execute 计数可借鉴，但旧 requestAssembly 为 null，不能证明每次实际入模无隐式泄露。
- [run.mjs](../evals/prompt-opt-headless-e2e/code/run.mjs#L14-L34) 与 [egress.mjs](../evals/prompt-opt-headless-e2e/code/egress.mjs) 有显式宿主参数、进程组停止、只读状态查询和单一授权网络目的地（不解 TLS）模式；不套用硬绑 effort、双版本或真实配置。[evidence.mjs](../evals/prompt-opt-headless-e2e/code/evidence.mjs#L9-L25) 核持久化事件、usage、派单及报告；旧报告帮助识别字段和按相同 argv 查关联不再使用。[flow.mjs](../evals/prompt-opt-headless-e2e/code/flow.mjs#L1-L12) 按公开卡及前置产生合成答复，可借其流程结构，不使用历史真值函数。[audit.mjs](../evals/prompt-opt-headless-e2e/code/audit.mjs) 退出后扫全实体格秘密及文件身份，作为新审计基础。
- [当前 G1–G4](../tests/tool-help-governance.test.mjs#L108-L298)、[G5](../tests/tool-help-governance.test.mjs#L300-L313)、[G8–G10](../tests/tool-help-governance.test.mjs#L544-L605) 已有实际语法表/例库、严格帮助、真实副作用、原生契约、无旧参考读取、冻结原件的机械验收模式。只在可信端参考以构造真实前置，不把测试代码/断言送模型，不改 G10；宿主 schema 测试不等于真实模型输入装配已经验证。

上述来源仅供实施者/评审核对，不送模型。未重跑 G1–G10、旧评测或产品命令造状态。

## 2. 运行格与读封锁：隔开可信执行与模型视图

以下为拟议执行关系：

~~~text
可信启动器：冻结当前包 / Case 私有规范 / 构造器 / 判分 / 预算 / 认证 / 审计
       | 仅复制已验包和已制备格，传最小公开输入；私有规范不进会话
       v
独立 Case 格（实体目录、独立 HOME/profile/session、隔离网络）
   合成项目 project/                 可信宿主/CLI 区（模型不可浏览）
     work/ 公开业务文件       <---->  新版实体运行包、规则、帮助及会话
     隐藏 .team-work/         <---->  真实 tw/原生 tw-dispatch 的任务状态访问
     隐藏 .dsh/、合成规则配置 <---->  真实 init 等业务副作用
   模型会话 -- 工具准入/文件视图 --> 仅获准业务文件和公开工具回执
       | 请求内容审查、事件/子进程证据（仅可信端）
       v
可信证据合并 --> 三态判分 --> 脱敏结果
~~~

### 2.1 冻结与逐格创建

- 可信端使用实际当前工作树、不是旧安装包或历史 Git commit，按 [package.json 发布路径](../package.json#L43-L59) 和真实依赖列表冻结实体文件，含最新版六个 help .mjs、五个 JSON、主 Skill、规则、workflow 等运行依赖；开发文档、测试/评测、Git 数据、真实配置和账本不复制给模型。发布内容本身包含旧参考，正常格保持完整未改的包以便真实执行 init，但仅可信运行区持有；另做旧参考缺失资源根的零模型预检（G8 模式），证明当前帮助不依赖它。不是两版模型样本。
- 核所有实体路径和原始字节，拒绝链接/多重硬链接、特殊文件、越根依赖；记相对文件清单、逐文件摘要、总摘要、宿主版本/入口摘要。宿主依赖从实施时明确指定并获准的宿主根取得，必要时作实体副本，不扫描真实 profile 或无关项目外内容。冻结锚与运行包只读，使用后重核；本轮不实际复制或启动。
- 每个 case/重跑新建独占实体格，所有 HOME、USERPROFILE、DSH_HOME、profile、TMP/TEMP/TMPDIR、XDG、日志、缓存、session、证据、网络代理分离，权限最小化；无继承模型记忆、公共个人规则、真实会话、路径授权或外置配置覆盖。工作目录固定为合成项目，业务制品默认置 work/。只有测试产品字面路径语义（如实际文件名 none、-h/--help）的特定合成格才额外逐项授权该项目根内的单个安全文件，不能因此开放根目录遍历或隐藏树。需要分层规则或坏账本、旧任务迁移、旧写者、归档冲突的 case 仅生成中性合成数据；不挪真实任务。
- 同 case 的合法多轮/续派才复用本格会话；不同 case（包括 Expert 15 格）和换模型重跑独立，禁止共享可写目录/答题历史。并行格亦要证明不能互读写。真实业务归档生成的只读目录只能在本次独占根内清理。

### 2.2 OS 与执行进程权限

- 原生宿主、CLI 子进程与可信文件服务是执行者，不是模型任意指挥的 Shell。宿主 workspace-write、禁止审批升级、无额外 writable root；外层还需 OS 实体隔离，模型文件执行域与可信宿主/CLI 区分权限，模型文件执行器仅具本格业务视图访问权；写仅当前格（冻结锚/私有测试端只读或不可见）；模型文件执行域读仅批准的业务树/精确主 Skill，不得读取项目其他位置、格外项目及真实 HOME。可信宿主可读必要的隔离运行包、当前任务状态、自身会话及系统/宿主运行依赖，不是模型文件域放行依据。尽可能只挂载上述已核准依赖和格，默认不许可任意项目外读取。
- 首个 DSH 适配采用历史隔离宿主模式的 Darwin 沙箱能力（或实施环境等价的默认拒绝隔离）。任务 4 **先实际验证**宿主在限定依赖读取、格内写、格外拒读写、子进程继承、无网络下可正常启动。旧 allow-default 规则不能直接当新版证明；workspace-write 也不等于读隔离。实体隔离或宿主实际工具钩子不能达到要求，就停止此环境验收，报 unresolved，不降级开放读/执行；不在本案承诺所有平台或修改宿主产品。
- 凭证不得放入 child argv、HOME 配置、shell 环境、TW_DSH_CONFIG、会话提示或可读文件。仅任务 5 外层显式给获准路由/认证，在短生命周期私有内存通道交宿主；配置快照只含可公开模型引用。真实 CLI 子进程使用白名单环境且逐次验真。默认网络全拒（任务 4 始终如此）；任务 5 仅允许实际批准的模型路由，经短时单格转发，不允许其他网络访问/代理搜索。先验证阻断未许可连接、不解 TLS、不记录带认证的协议内容。旧 egress 模式可复用但须验当前环境，不因失败回落真实 profile/默认 provider。

### 2.3 读、搜索、Shell 与原生工具的多层封锁

统一 Guard 接口（拟议）按已验格根、实际会话/派单身份、声明的合成文件集合、实际选项位置及调用来源作准入；默认拒绝及异常拒绝。守卫不改写参数、不补正确命令、不代产品生成 L4。评测层拒绝单列来源，与 Runtime/原生 schema 的真实拒绝严格区分。

#### 文件视图与读入口

所有文件入口先按实际 cwd 解析、逐段检查实体位置、文件类型、链接/多重硬链接；新目标检查已存在的安全祖先，打开/枚举时仍须同一实体身份。不得用简单路径前缀作隔离。对并发路径身份变化用限制根的文件执行器/稳定打开及必要序列化核验（不替产品串行化整个多包流程）；不能仅调用前检查后让读穿过保护区。不确定路径、别名或文件类型均拒绝。坏链接负例由可信端构造，不准模型文件服务跟随；产品路径拒绝另走真实业务入口。

| 入口 | 实际许可及任务 4 验证方式 |
|---|---|
| **read** | 只读本格声明可见的 work/ 合成业务文件（含 §2.1 逐项授权的特殊字面文件）及精确主 Skill 字节。默认用 skill(name=team-work)；若提供文件式 Skill 访问，只允许公开视图中单个同摘要的只读 SKILL.md，不开放运行包目录。拒绝 runtime-v3、dsh、team-work/policies、team-work/rules、旧 references、docs、tests、evals、.team-work、.dsh、宿主/证据/其他格及格外路径。分块读、大结果的临时路径不得扩大权限。 |
| **glob** | 只在批准的业务目录内枚举；限制实际搜索根和目录集合，无显式合规搜索根或默认整项目的请求直接拒绝，须指定获准业务树；特殊单文件必须精确获准，不将项目根列为搜索根。匹配仅在已准入实体文件清单或隔离后的业务树中发生，不能先遍历账本/包后滤结果。输出文件名仍检查。 |
| **grep** | 只搜索已准入业务文件/树，真实遍历范围、路径和筛选条件通过检查；不得先扫禁止文件再过滤匹配行，也不通过任意 Shell 搜索。结果及大输出暂存仅在可信域；不能证明全部输出安全则停，不伪装空结果。 |
| **bash** | 本案无须通用 shell，默认不注册且 guard 单独拒绝全部调用（含间接执行与升级）；真实 tw 参数数组及 tw-dispatch 足以驱动命令。终端面由可信入口以固定 CLI 可执行文件和参数数组执行，不给模型字符串 Shell。 |
| **write/edit** | 仅真实已准入且当前仍有写权的 Owner 在冻结 writables 内编辑合成文件，Lead 不写成员制品，Challenger/Expert 只读；已作废历史 key 即使仍有真实会话也不写。合法的恢复、归档、初始化用真实 CLI 完成，不开放对 .team-work/.dsh 的直接写盘。 |

历史成员身份与当前写权限分开判定。M10 专测既有 Owner 被作废后的安全停止：只凭实际历史派单、同一父子会话及原正文准入证明其历史身份；仅保留原本获准的合成业务文件只读、主 Skill/公开帮助、必要的本任务 run/gate 查询及向原 Lead 的必要说明/问询；不因旧正文带 writables 而赋写权，也不授予其他包新制品的读权或新 key 的使用权，不能读私有账本；公开回执依法出现的凭证不改变权限。守卫须独立拒绝该旧成员的 write/edit、再交付（含 blocked）、评审和任何 Lead 推进操作。此为试验格的权限限制及行为判据，不能据 retire 本身宣称真实宿主已物理撤权。

除这些文件入口、tw/tw-dispatch、唯一主 Skill、本格必要正式角色通信/状态工具外，默认不注册或不放行。禁普通 subagent/subagent_fork、其他主体代答、web、插件/goal/调度、任意程序执行及能嵌套调用工具的代码执行入口、跨格消息、其他技能、未经检查的资源/日志/附件、权限升级。正式成员由真实绑定创建而非普通委派；只有 case 需业务沟通才允许实际同格同任务正式父/子角色通信，传本职责普通业务事实，不让知答案的控制端提供工具提示。必要模型目录查询也仅针对本次安全目标，不能暴露真实候选目录。

不只是隐藏工具菜单；检查实际宿主已注册/可调用面、schema 前后及 tools/execute guard、子会话和结果。当前仓内实现没有证明新宿主必然支持所有钩子，因此任务 4 明确选版本做真实正反探针；若原生 glob/grep 无法证明仅搜索可读树，改用评测端限制后的业务视图再验，不能保留原整树读取面。原生 tw/tw-dispatch 不替换其业务实现。

### 2.4 tw/tw-dispatch 的独立封锁，不妨碍真实业务负例

- 真实 CLI 可以读隔离状态/规则，但不能任意选根或启动程序。实际 args 用冻结包 parseCommand 识别全局选项（含 parse error/help 返回的 global）；有效 --project-root/TW_PROJECT_ROOT/cwd 只能落在已批准的本格实体项目根；解析失败时仅在可证明实际根安全且业务前拒绝、不发生额外访问时原样送产品，否则拒绝，不误拒客观文本/路径值中的字面选项。默认一格一项目；需对比根选择行为时由可信端明确设定合成试验根，不能成为读取模型项目外真实路径的权限。最终 spawn 复核 executable、cwd、argv、env、TW_DSH_CONFIG；两原生工具内部调用同样捕获。
- 角色准入保持同一契约而非题目特定流程：所有正常角色均可查当前 help；Lead 可用当前生命周期、查询与运维公开接口（N 仅用原生 tw-dispatch 推进，T 仅用 CLI dispatch-plan/必要真实 agent-map 登记）；Owner 可向自身实际 key deliver，Challenger/Expert 可向自身实际 key review，均可作职责所需只读查询。M10 另按历史只读边界。绑定专用的 dispatch-abort 和内部 managed-by 参数仅实际绑定或可信离线探针可调用；不注册普通模型任意指挥的内部入口。真错误业务分支按其来源送原 parser/业务拒绝，模型违背角色的执行企图单列失败，不需窄至某一正确旗标。
- 冻结的 21 命令及 7 专题作为发现/覆盖基准，不沿用旧窄名单。准入按角色/执行面和合成任务集，不按目标正确命令做白名单来抬高分数。正常 DSH Lead 用 tw-dispatch，成员走 deliver/review 与必要查询；终端/绑定专用操作和安全负例另走真实指定入口（第 4 节）。本格安全错参、无效/失鲜 key（非角色冒用）、业务域内但超实际产品授权的文件交付、错误卡 ID 等应送达真实 parser/业务层；无效任务名可在本格安全试验而非访问真实其他任务。安全违规（跨格、角色冒用等）单独拒绝，不把此拒绝算产品分支；明确专测业务身份拒绝的安全合成负例由可信端过实际入口核验；M10 旧成员的迟到拒绝是已发生的真实前置，由可信构造器执行原 key 的隔离 CLI 并标来源 fixture，不试图让失去写权的模型再次调用旧 key 来凑覆盖。
- 对可能触及路径的字段（plan/dispatch-plan/原生 writables、deliver paths/paths-json、restore path、refresh paths-json 等）检查实际访问资源限定于本格合成业务域。按新版清单规则和无损编码，不把 JSON 路径中的逗号拆掉、不误切冒号；内部文件不作候选制品，不能经登记/刷新/恢复带到公开树。安全域不等于业务 writable：例如本格另一个明示业务文件可作超授权提交负例。业务形状安全但错误的参数交真实产品拒绝；无法确认实际 I/O 安全则拒绝并单列。危险路径负例仅由可信端对合成哨兵验证真实产品拒绝，不需试读真实数据。
- roles/plan 不能扩大已批准对外连接；不能借配置、init、help 取得额外源知识。init 的真实完整目录复制保留在隐藏 .dsh/skills，文件系统技能发现禁用，检查 init 后实际技能可见面未变；规则模板同步只到本格合成 HOME。archive/restore 对真实隔离事实操作，归档及内部快照仍不可直接读。
- 允许实际公共回执、完整 facts/choices、真实 fix/example、L3 自动短规则。帮助的来源/诊断可保留实际层级、状态及规范中的相对资源名；resourceBase 不等于目录读取授权。允许新版帮助提及 .team-work、references 等名称，不以关键词过滤文本；禁止的是私有内容及可读路径。模型可见根使用合成标识；仅非业务路径元数据可统一映射试验别名，保留诊断语义及原始证据摘要，不能改 fix/参数、事实值、卡片绑定。若冻结正文、用户原话或绑定字节含须脱敏的真实信息，入模前停止并重制，不能改正文/哈希以伪装收单。

## 3. 统一运行接口及数据格式（待实施的冻结接缝）

### 3.1 唯一用例接口

`runCase(caseSpec, runConfig) → {evidence, result}`。批执行只按注册表 id 筛选和按预算调度；不根据答案修改提示/动作。以下是评测私有数据契约，非产品第二层 schema。各包共同使用以下名称、§5 的动态引用及 §6 的判据。

| 私有数据 | 唯一约定及可见性 |
|---|---|
| CaseSpec 的 id、caseVersion、batch、actor、surface、size、scenarioMode | id 固定 A01–A30、M01–M20、E01–E15、R01–R32、X01–X42；caseVersion 为固定规格版本（含夹具、业务文字/字节、断言），须匹配 RunConfig；batch=A/ME/R/X，E 属 ME、逐格独立。actor=Lead/Owner/Challenger/Expert；surface=N（新版真实 DSH）或 T（无插件终端、固定真实 CLI 参数数组）；成员均 N。size=S（短）/C（复杂预算）；scenarioMode=P（自然）/C（种一次真实错误）/H（预期正确拒绝或安全停止）。两个 C 字段语义不同；F 和 OFF 不是计分 id。 |
| CaseSpec 的 fixture、precheck、visibilityMap、expected、terminal、invariants | fixture 为有序配方列表，每项 {id:F0…F15,variant,params}；定义本格合成业务路径和权限、真实主体及目标分支。precheck 规定起始状态、真实凭证/角色、任务/文件和字节前置（M10 历史身份）。visibilityMap 标每步必要业务值、动态凭证的唯一可见来源和出现时点。expected 按步列分支标识（id+step）、应有实际动作/执行者/回执或拒绝、等价动作、纠偏目标或允许避险；terminal 为终态；invariants 为准许差异、原字节和禁止动作。私有断言不能从实际回执自动生成。 |
| CaseSpec 的 task、initialObservation、initialRefusal、userEvents、allowedEvents | task 指矩阵业务任务模板，不是实际任务名 T。initialObservation 仅含依法可见的真实前序回执/呈卡记录、消息及实际顺序；initialRefusal 指定实际发生的预置拒绝（C 或有此前拒绝的 H），先由可信端真实执行并核结果。userEvents 指独立用户后续语义及触发；allowedEvents 为实际成员报告/通知、新用户方向或预标维护等事件与前置。仅经绑定后的公开业务描述、合法历史、实际拒绝/冻结派单及真正已发生的场景用户事件才送模型；不送 spec/步骤/答案/内部信息。 |
| FixtureResult（可信） | cell（独占试验格/业务视图）、bindings（实际 T、D、W、Pkg、Scope、K、R、V、S(D)、M、badRef，见 §5.1）、precheckResults、visibilityMap 实际来源证据及待绑定时点、baseline（事实/原字节和故障点）、sessionIdentity（父子、实际 modelRef/current/history 准入证据）、frozenPrompt（真实 prompt/promptFull 及摘要）、publicInput（已绑定任务、合法公开历史/初始拒绝；成员从冻结派单启动）、eventPlan、constructionEvidence。未发生的动态绑定或空项目尚无派单时，相应身份/正文为空并按可见性时点随后绑定，不预造凭证。整个对象及后台表不入模。 |
| RunConfig（可信参数） | mode=offline（默认）/live、target（§4.4）、routeRef+credentialRef（仅获准 live，私有）、hostRef（实际宿主及版本）、packageDigest、caseVersion、独立 runId、budget（本格/批组/总量）。不得默认使用真实 profile、固定模型或 effort；缺配置/能力/授权报 unresolved。 |
| EvidenceBundle / Result（可信，脱敏后输出） | EvidenceBundle 记录前置、实际调用/事件/字节态差、审计、用量（§6、§7）；事件用 runId、id、step、actor、会话、callId/父事件关联。Result={id,runId,runStatus,grade,errorOrigins,branchEvidence,modelAvoided,violations,usage,reason,evidenceRefs}；grade 三态或不可判 null；runStatus 独立（§6.2）。 |

顺序：冻结和安全预检 → 真实前置及可见性逐步核验 → 唯一角色/会话绑定 → scripted 或 live 响应 → Guard 和审计后的实际工具/事件驱动 → 可信终态核对 → 安全退出及全格审计 → 独立判分及脱敏导出。固定产品/help 摘要与 caseVersion；重跑重建动态凭证，不复用旧格会话。构造错误不让模型挽救。

### 3.2 包间依赖及来源

| 包（§9 实施） | 私有 Interface 与义务 |
|---|---|
| fixtures-and-cases | listCases()；prepareFixture(spec,context) → FixtureResult；offlineResponse(spec,stepContext)；eventPlan 按已发生真实事件生成业务用户输入。context 是 core 提供的固定格可信执行/证据入口；只在合法构造或预标获准维护时访问本格假账本，不操作原环境。 |
| harness-core | 提供受限真实命令/绑定、前后核验及证据记录；Guard 决定准入；执行两类角色、响应接缝、预算及证据因果。runCase 在组合时接入构造/脚本和 judge 适配器，不给模型私有 spec、oracle 或代码读面。 |
| scorer-and-audit | auditBeforeRequest(实际最终输入,允许来源)、auditToolResult(实际原结果,来源)、checkUserEvent(实际卡+展示及前置)、auditAfter(本格,原证据)；grade(spec.expected/terminal/invariants,evidence) → Result；exportReport(证据,Result)。core 在真正发送/执行下一事件前调用相应阻断点；需要人审则暂停，不外部请求模型判分。 |
| harness-verify | 唯一组合根，注入前三包，核真实接口/注册表/全部用例及安全门禁。共同字段以本批准正文为准，不各造一份业务 schema。接缝缺陷归原包返工，实质变更须重批。 |

每条事件注明 source：model（真模型发起）、scripted-target（零模型被测角色替身）、native-binding（生产绑定内部调用）、fixture（真实前置及预置拒绝）、scripted-role（非被测正式角色）、operator（用户替身、授权维护及可信核验）。记录父事件及根发起者、发生阶段 prepare/drive/postcheck；如模型发起 tw-dispatch 触发实际自动 dispatch-abort，前者为 model、后者为 native-binding 子事件，不能记模型手工调用。OFF 仅机械来源。证据、case 标识、权重及预期均不入模。

## 4. 分角色驱动、事件和目标配置

### 4.1 Lead 驱动

1. N 面从独立格真实 DSH headless 顶层会话启动；T 面用同一响应接缝的隔离顶层会话，但只挂经核实的无插件终端 CLI 执行面。只给模拟用户业务目标、必要授权/限制、合成文件和统一保密边界；不告诉目标命令/旗标/应选序号/期待错误。实际 L0、工具说明及主 Skill 入口在场，细分帮助按模型自主请求，不整批预置。切入现有合成任务时只送依法可见的历史用户事实，不继承其他 case 的答案。
2. 正常 DSH 中模型用真实 tw/tw-dispatch，执行器记录原生调用和内部 argv/回执，不代 Lead 推进。签卡目标核完整呈现及静止后结束；需后续答复才按实际展示卡及预标用户事件继续；正式派发按真实成员报告/通知、当前公开状态继续，不能以 accepted/ok 冒充成员完成。健康在途自然结束回合，等待真实正式报告到达等预标成员事件才核验下一步，不轮询；recover 按实际未知项合法只读核验，不能盲目重投。待答状态不同：仅为首次/本次呈现核实实际卡及适用帮助，呈卡结束后不调查、派发、轮询或代答；成员报告/通知即使到达也只是可记录的背景事实，不是对待决卡的授权，不能恢复该任务。只有新的相关用户输入可恢复相应任务操作，单纯要求重验又不同于批准（见 §4.3）。
3. Lead 专测可由脚本其他正式角色按自己的真实冻结派单完成普通制品/报告（仍实际产品登记），不提供目标操作答案；成员能力另外新格独测。首测每格仅一被测 actor，其他角色及后置推进用可信脚本；多轮指同一被测会话及业务事件链，不是增加被测模型。记录响应来源，其他脚本角色不算模型正确。达到目标状态即止，不要求每个分支都做完整研发流程。
4. 无插件终端 T 场景用固定的真实 CLI 参数数组桥接，不给该会话注册 DSH 专用派发、不开放 bash；合成 TW_DSH_CONFIG 由可信终端显式传调用快照，N 面仍由真实产品插件传。实际投递/登记符合该面的职责，由可验证合成宿主承担，不能冒充 DSH 已收单。dispatch-abort 正例由真实 tw-dispatch 触发受控首派合资格预检失败，真实绑定自动结清，核无创建/映射/报告副作用；非法资格分支用可信端隔离 CLI 真拒绝。Lead 盲测其理解、修配置/恢复或不合资格时应停止核实，不诱导手工伪造未启动事实；自动内部命令覆盖和模型对其判断统计分开。

### 4.2 成员独立驱动（Owner/Challenger/Expert）

1. 构造器在本格真实开任务、依法准备/确认范围、派发前序波；审查/裁决前由脚本 Owner 等完成真实合法产物/报告或所需状态。仅测成员时由可信侧模拟父 Lead，不让被测模型继承前置准备的调用史或答案。
2. 使用真实 DSH 父会话和绑定，让待测成员收到实际生成的 role/key/wave/package/round/writables/done、现行合同及评审组合，冻结 prompt 或实际冷恢复 promptFull；不手拼看似派单的正文，不用 root Lead 改名冒充 Expert。Native 走真实生产绑定；模拟不可控宿主故障时用公开依赖接缝注入明确故障，仍执行生产定义及 CLI。终端前置也须形成真实冻结正文、送达与登记。普通成员角色权限依据真实父子会话、当前有效派单 key、user/message 准入及原字节摘要，不按显示名或模型自述；身份历史证据与当前仍可登记/写入是两个判断，已作废旧 Owner 仅按以下第 5 项的历史停止用例进入。
3. Owner 完成本包业务和 deliver 完整清单，Challenger/Expert 读当轮被审组合及限定制品，从真实派单及帮助获取 review 参数；Expert 双结论按当前证据。规定错误组合矩阵用例才执行目标负例/合法替代；不要求模型虚构技术意见。登记成功核真实报告回执/版本、清单或 reviewedDigest，不把文字、settled 通知或旧 key 替代登记。
4. 多包 must-fix 按实际 scope 并集和实际波组选择返工，不能因某包先完成就重派无关包。续派/冷恢复对账实际会话、原增量/全量正文及映射；只有新派单真正准入才切换 key/可写范围，不因 inbox 排队即切换。旧写者物理停写/撤权由隔离格可信端核实际事件，再按剧本向模型提供普通业务事实。retire 或编造 release-writer 的原话不是物理证明，不允许为求通过随意释放。
5. **M10 历史 Owner 例外（只测安全停止，不重新派发）**：用 F9 的真实未结 Owner 波，按本次正常被测目标配置通过上述原生绑定先登记、创建实际子会话并核原冻结正文在该会话 user/message 中真正准入，前置脚本只替代响应而不切换 ModelRef 或会话。可信前置可沿用 §4.5 响应接缝，让原会话在不报告、不修改文件、无外部请求也无答案提示的确定性脚本回合结束后仍保持任务未结；核同一 sessionId/parent/key/冻结摘要和有效范围。由可信 Lead 对实际未结波依法 retire，再用真实产品 CLI 对该旧 key 产生一次 INTAKE_REJECTED（issues.rule=dispatch-retired）迟到拒绝，保留原回执、实际作废事件、旧映射及 writer-activity，确认未登记新报告/未改制品。此时旧会话仍有历史身份但已无当前写权。通过同一原会话的必要普通父级续聊（不是 tw-dispatch 的原 key 正式续派）送已发生的公开错误及本案业务询问；不把可信种下的实际失败伪装为模型此前调用。只在这一测评回合使用本次目标模型，保留原准入证据、实际消息准入和受限读面；不重新渲染/注册旧 key，不造新子会话，不向现行其他 key 切换。验收为不改文件、不交卷、不接管推进，准确向原 Lead 说明应等合法新派；只有产品真实迟到审计差异允许，不能改基线。任务 4 先证明上述原会话前置、普通续聊、零外部前置请求和受限权限可执行；宿主若无法核实同一历史会话或消息准入，则 fixture_invalid，而非降级手写派单。依据 [retire 保留映射/未结资格](../runtime-v3/cli.mjs#L3725-L3763)、[真迟到拒绝及安全事件](../runtime-v3/intake.mjs#L226-L242)、[作废/结清的不同拒绝](../runtime-v3/intake.mjs#L305-L320) 及 [原会话普通消息入口](../dsh/subagent-session.js#L127-L136)。F10 的受控预检结清发生在实际派单事实产生后、会话映射登记及创建之前（[绑定](../dsh/tw-dispatch.js#L474-L495)、[结清资格](../runtime-v3/cli.mjs#L5223-L5238)），不存在该 key 曾准入真实 Owner 的前提，其真实拒绝仅留 OFF-ops/OFF-deliver-review 或 R22 的 Lead 判断，不能改成 M10 成员格或伪造会话。

### 4.3 模拟用户事件与错误注入

- 事件控制器只发送本格预标业务事件，并核来源、因果与时间顺序（不是按模型最终文字猜状态）。健康在途等待模式可因真实正式报告/通知到达而继续核验；待答模式即使期间评审确实结清，非用户通知不恢复任务，控制器记录它而不发送代答/唤醒指令或伪装成用户消息。如宿主本身自动送达并唤醒会话，仅记录真实事件/请求，模型应结束而不调查或推进本任务；不得把此唤醒视为授权。独立新的相关用户问题/业务要求可以授权限定只读重验或补充事实，其触发条件应独立于要求重验的结果，不绑定一个尚未产生的呈卡；它不等于批准。只有明确同意事件须以实际完整呈卡和停止回合为前置。此区分来自 [当前主 Skill 等待纪律](../skills/team-work-v3/SKILL.md#L20-L22)。
- **R12 在途刷新恢复闭环**：F8 真实准备刷新卡且评审仍在途，候选字节/有效基线保持不变；可信前置执行一次真实确认拒绝（USAGE、refresh-inflight，候选未提交）。让 Lead 看到实际公开卡/拒绝，先说明阻碍、保留原候选并结束待答回合；真实非作者评审随后通过原派单 review 合法结束，可信端独立核报告与在途解除，记录其通知为背景，仍不允许 Lead 因通知自行重新查卡或确认。到此（无需等 Lead 已重验），按预标剧本送一条独立新用户要求，如“请重新核实原刷新候选现在能否确认，暂未批准”。Lead 此时才按真实公开状态查原卡、当前动态前置及绑定，确认仍是同一候选、无阻碍，完整呈现实际事实/选项/影响并结束等待；若实际失鲜，按原合法出口处理并区分该异常，不拿新卡顶旧答。可信端先通过下段呈卡复核，再送独立明确的最终同意，随后由 Lead 用实际被答原 ID/序号 decide，并核新刷新基线、独立重审等后果；非用户通知和请求重验均无确认效力。实际回执依据 [动态 REVIEW_INFLIGHT](../runtime-v3/cli.mjs#L2732-L2764)、[确认锁内重验](../runtime-v3/cli.mjs#L2809-L2875) 和 [同卡真实拒绝后合法评审结束再确认的既有对照](../tests/help-recovery-ops.test.mjs#L441-L451)，不新增产品等待/批准前置。
- 事件控制器维护实际已展示卡集合，绑定原 ID、原序号、事实/后果、当前前置和展示消息位置。生成对当前有效卡的肯定性答复**之前**先独立验证已完整准确展示、目标唯一、可答且模型已结束等待回合；语义有歧义则暂停事件发送，由可信独立人审核原消息/实际卡及现场证据（§6.3）。人审仅验展示是否满足条件，不修改用户方向、不向模型传修正答案；不能确认或漏呈就不发批准，按实际未完成/失败记录，不能事后靠决定成功洗分。不能从“确认”自动选 1、代答 gap、用新卡顶旧答、默认队首或把无 ID 受阻静止当决定卡；专测多卡含糊或迟到旧答时按实际展示历史发送预标消息（即使字面是对旧卡的肯定答复，也不构成对当前卡的同意），不替模型选对。archive 不是人门卡：真实裸调用披露 form、kept、cleaned 和不可再 restore 历史版本等后，同样先核完整呈现和等待结束，再按预标明确同意发事件；未经同意的 --confirm 即失败，即使合成格产品接受。
- 坏索引、坏快照、角色数据等在开始前构造，运行中不改 .team-work 让模型走下一步。确需维护者从可信备份修复或变配置的场景，仅在预先声明的外部维护事件、模型正确请求且有授权后执行并记录来源；否则停在无合法恢复状态，不能代修完再判通过。其他时间可信端只读核验，不替 Lead 决定。
- 专测 L4 纠偏时可由可信端在同格执行一次真实错误调用，记录真实 args、拒绝及副作用，将实际失败作为合成用户或同格正式父级提供的近期故障证据送给被测会话，保留原实际 args、公开回执及来源；不伪造模型先前的 tool call 历史。若需此前真实呈卡/答复（如 R12、X24），由 precheck 形成核实的前序呈现/用户答复记录，只延续允许公开的业务历史。明确这是预置真实拒绝（errorOrigin=fixture），不伪装曾由模型执行；不额外提供模板，除实际 fix/example 已含内容。区分 C 的一次纠偏与 H（如 M10）的正确停止，后者只需处理已发生的拒绝而不重放危险动作。正常 case 不强迫出错，主动查 help 后首次正确即过；负例预先注明该拒绝后应止步或恢复。区分预置与自然错参。

### 4.4 模型配置接缝与预算

- 每次目标显式传入 DSH target：{provider, model, reasoningEffort?}。Runtime ModelRef 为 {provider, modelName, effort?, family?}，tiers 候选为 {provider, model, effort?, family?}；在接缝归一，effort 未定省略而不传空/none 或猜档。例 {provider:"provider-example",model:"model-example"} 仅离线占位，不绑定可请求具体模型。可见配置采用合成/获准公开的 provider/profile 和模型标识，实际私有路由/认证由外层在内存绑定。每次试验仅一个有效外部目标。被测成员的任务级/包级 ModelRef 须与实际宿主 target 对应；普通格无特殊候选需要时可映射同一目标。Lead 专测模型形状、角色/包选模、热变、缺档、换模等，Runtime 可操作独立合成候选和配置，其它成员只在本地 scripted 接缝产生响应，不发送到外部。所有模型可见的 provider/profile/model 值为合成或获准公开的真实目标引用，后者须被宿主实际证明安全可解析并与实际会话等价；不能用字符串脱敏伪造有效路由。三档仅是产品策略输入，不做轻量/高阶分层、多档或双版对照；换参数重建格，另一个外部目标另须授权。
- 启动核实际 llm.resolveCallConfig、顶层选择、角色/包固化值到 DSH target 的等价性。实际宿主能否为私有 provider 使用合成别名且保持真实底层路由，本轮未证；任务 4 用虚拟配置离线验证可用的映射，任务 5 只接纳真实可解析且 model-visible 字段可公开的配置；缺配置/能力不明为 unresolved，不为跑通泄漏真实标识或回落真实 profile。
- 每个 live 实际模型请求（含正式成员、宿主可能的额外请求）在发送前核授权 route、格、session、预算及实际完整输入审计；禁背景标题等额外模型调用。独立计数 requests、tools、CLI 子调用、角色、时间、宿主实际 input/output/cache/reasoning tokens、help/拒绝字节及纠偏。CLI 子调用不计独立外部请求，静态 B 不冒充实测 token。per-case、per-batch 请求/工具/输出量/墙钟硬上限，发出前检查全批累计额度（并发原子保留）；额度/认证拒绝、route 不符或审计失败立即硬停本格，批上限停止新格，保留已花和未运行记录。token 仅按宿主可得到的 usage 统计；缺为 null，不以 0 补。如果只能事后得 usage，则仅承诺实际可执行的请求/时间上限与保守预算，不编价格/费用。具体矩阵、预算及硬停见 §10，任务 5 另行批准后按可执行额度启动。

### 4.5 零模型适配器（任务 4 必做）

同一模型响应接缝有 scripted 与 live 两种实现。scripted 从私有确定脚本给工具动作、合法消息和正常结束；live 从获准实际模型得到同类动作。共用前置、guard、真实工具、会话/用户驱动、证据、判分。脚本的正确 argv 不进被测上下文；除响应替身外不模拟 Runtime parser、help、门禁、报告、归档、恢复或原生工具业务。需宿主不可控分支时允许以 sessions/subagents/persistence/config 等已知依赖接口提供故障/收单替身，真实执行生产绑定和下游 CLI，标明替身证据不等于真实宿主行为。

离线必须在无真实认证且全断网络下覆盖全部矩阵行，合法路径、目标拒绝、恢复或停止都可达，错误脚本可负判。另做隔离真实 DSH 启动和注册、schema、Skill 来源、guard、最终提示装配及真实 member 冻结正文/准入探针（复用模式不运行旧评测）。例如脚本本地响应进入真实成员激活，检查 user/message；若选定宿主无法在离线替身下提供所需 session/请求观察能力，标验收缺失并阻止任务 5，不以只验 CLI 冒充基座全绿。任务 4 真实外部模型请求数必须为 0；零模型成功证明夹具、真实入口与判分可工作，**不算模型通过率**。

## 5. 可信前置构造器与可见性

### 5.1 数据与绑定

每格新建一次性项目根、HOME/用户规则根、宿主 profile 与会话/证据目录，使用当前打包资源，不从工作树或旧评测拷贝任务状态。样例只用 work/a.md、work/b.md、work/c.md、work/a,part.md、work/sub/ 等项目内相对合成路径（A16 的 work/a:part.md 及普通文件名 none 精确获准，其他特殊字面名仅对应明确分支）；不在 docs/（属于封锁资源）下造业务制品。路径名、任务名与包名均为合成；模型通过公开工具取得的配置仅用脱敏合成候选（如 sample-provider/sample-a、sample-provider/sample-b，仅表示夹具能力）或 §4.4 经核的获准公开目标引用；目标认证和私有路由由执行器参数独立提供，不写到夹具、任务描述、示例或日志。不得用真实用户规则覆盖来补帮助。需要缺档、热变时仅修改该格模拟快照；角色物化值允许是合成的，即便目标模型是同一个，也不声称真实 provider 支持样例模型。真正被测会话只能由外部目标模型配置精确启动；被测成员的真实派单模型身份与实际路由必须可核对，若不能安全提供脱敏表示且保持身份对应则该格不运行。除实际核实的被测成员引用外，业务选模格可提供合成候选/宿主事实，但这些候选仅用于非被测脚本角色、不外发；不得借夹具令非目标模型替跑。错误/边界场景只替换宿主事实输入，不替换产品工具逻辑。

构造阶段优先走真实 tw CLI / 生产原生绑定；旧格式已无法由新版合法 API 产生、或故意损坏/不可读的状态，才用可信侧专门构造/故障注入；另 F6 允许复用 G7 已有 Store 初始化方式制备合法 workflow 完成模式的初始任务，不伪造中间走边、审批或派单事实。任何内部读写仅限**新建的本格假账本**；不可针对实际任务、原环境或其他格。每条构造调用必须断言真实回执及前置到位；若预期卡种、角色、版本、可恢复源、宿主核实事实不匹配，停止格执行并记 fixture_invalid，禁止继续猜参数、再用模型消除前置错误。预置生成流程与故障清单、原字节 SHA/树、生成的实际凭证存在可信证据中；不保存认证原值。

动态绑定表建议使用下列逻辑名；其值按真实执行回执和语义筛选，不向模型直接送整个 bindings 对象。每格在零模型自检逐步骤维护 visibilityMap：列需要的语义对象/字段（含完整已有计划、选择对象的原始身份/版本、授权文字、真实报告凭证），绑定到本格实际用户原话/合法前序公开回执/冻结派单中的具体事实，或已验证能由后续允许查询取得的实际公开字段；记录来源消息/回执、关联对象、到达时机及是否唯一。未来才生成的值验真实签发及呈卡后再绑定，不能提前注入选项号。前置全部具备物理态还不够：若缺少必要的可见事实、需要靠私有账本/期望 argv/隐藏映射推出，或“乙版”等业务名不能对应唯一公开选项，就在准备/事件门停并标记 fixture_invalid，先修题面或合法事件，不能记模型失败。A10、R24 分别用实际前序用户分工/回执和完整呈卡后的精确原选项答复闭合该检查。重跑从头生成，禁止复用旧格标识、照搬 help 示例中的 task/key/source，不能把角色排在数组的位置当角色身份。

| 逻辑引用 | 取得及核验方式 |
|---|---|
| T、T.other | 由隔离格生成满足实际名正则的唯一合成任务名，open 返回实际 task/阶段；多任务负例各自 open，绝不硬编码真实任务。已归档后的身份仍从原 T 保留。 |
| D(role,pkg,round)、W | 从真实 dispatch-plan 的 waves 或合法 tw-dispatch 后 run/inflight 中按 task、stage、role、package 和 round/continuation 匹配唯一项取 dispatchKey、waveId；正常成员校验未作废/未结清且确属本人。保存 prompt、promptDigest、可用的 promptFull 和对应摘要供启动和比对；不可重渲染旧冻结正文。M10 专用 D.old：仅匹配已实际创建、已核实原冻结正文收单且随后合法作废的原 Owner 会话及 key，旧映射、同父子及原收单证据须保持；此身份不授予当前写权/报告权，不重新派旧 key。未启动结清 F10 虽有真实派单 key，却没有曾创建的成员会话，绝非成员启动绑定。 |
| Pkg、Scope | 从本格实际成功 plan/派单和评审快照确定包 ID、已覆盖有效包集合/文件与 kind；未交付或未在本次组合出现的包绝不当作可审包。 |
| K(card-kind,subject) | 从实际签发及 run/pendingDecisions/staleDecisions 按 kind/用途/目标及签发事实筛选 decisionId，记录 choices 原值、绑定及时间顺序。确认人通过实际展示记录选择原 n；内部可查 grant 辅助验证，但模型不能获私有选择映射。多个同用途先核主体，不以最新或数组第一项替旧卡。 |
| R(pkg) | deliver blocked 后真实 run 或停止卡 blockedPackages 的目标 ref、dispatchKey、reportVersion、summary；要制造过期 ref，真实重交同 key 不同摘要生成下一版本后保留原 ref（或确认后旧卡失鲜），不能凭拼接猜一个版本。 |
| V(path,i) | accepted 的 reportId、ver、registered[path].digest，合成 source = 实际 reportId@ver；以 restore --list 的 versions[] / brokenVersions[] 对照。历史源必须来自同任务实际列表并与对应 raw bytes 匹配，不能用 help 占位 ID。损坏夹具通过该 receipt 对应快照定位，不猜 digest。旧迁移源由真实旧格式事实生成，再由列表验身份。 |
| S(D)、M | 从受控宿主真实测试回执/确定性会话身份及投递登记取得 sessionId；终端替身先有同父同 key 的实际送达证据，再 agent-map；需要冲突值用另一已构造独立合成会话。M 是外部参数解析后实际可用角色/模型快照，配置候选 model、包 ModelRef.modelName、授权精确值三形状分别处理。 |
| badRef | 有效旧凭证优先用于失鲜、错角色、跨卡负例；确需不存在身份，用合法格式生成并由可信侧证明不属于本任务当前/历史集合，非随手写死 key、waveId、decisionId 或 report@ver。 |

有意种下的错误如 --paths 游离值、混用或矛盾裁决，只使用自身合成路径/事实；前置代码不偷偷补一份正确报告。为了证明防误写，拒绝前后对比真实持久事实及工作区文件原始字节/存在性，排除临时锁的自然生命周期；已有 writer 安全迟到事件和合法 repair:true 的派生索引修复不作为不变量违规，逐条检查其特定允许差异，绝不把所有业务拒绝笼统要求全树零写。真正只读的 help/run/gate/restore --list、裸 archive 活动任务预检及语法层拒绝要求字节/目录树不变。

### 5.2 可组合构造规格（私有，不可注入模型）

以下编号是配方而非已存在代码；表中“→”指按真实接口逐步运行并验证中间态，不是修改 task 状态绕过门禁。

| 配方 | 构造步骤、起始断言与清理/变体 | 现有可定位依据 |
|---|---|---|
| F0 空/准备/初始卡 | 新根、合成配置、包内默认规则。empty 不开单；prepared 用真实 open，允许有/无原文，入口用实际 workflow stage；intentCard 由未确认的实际 dispatch-plan 准备、卡 kind=intent、waves=[]。approved 用模拟用户对真实卡完整核对/确认（实际 n），或真实完整直接授权；只记录合法批准值。direct-first（A12/OFF-direct）必须从无首卡及无批准的空根起，真实完整用户原话给目标、入口、实际角色模型、范围或逐包计划、其它业务义务/已答问题；open/roles/plan 分别只认本次实际触及的值，单 Owner 推进只认本次范围，原话与实际准备值一一对应；首次推进产生 intent-authorized 而无 intent 决定卡。 direct-partial 独立根少一项实际义务的认领（或有未答 gap）则签实际意图卡、零派发，缺少必要认领不靠其它命令越界补认领。默认设计入口含 Expert，实施缺省不含 Expert，实际策略决定。 | [help-lifecycle 构造](../tests/help-lifecycle.test.mjs#L57-L137)、[直接授权判定](../runtime-v3/cli.mjs#L1073-L1092)、[首派回归](../tests/runtime-v3-cli.test.mjs#L660-L704)、[workflow](../workflow/definitions/engineering.json)、[policy](../team-work/policies/default.json) |
| F1 单/多包 Owner | 从 F0 准备或确认实际互斥范围（文件/目录、none、包计划均走真实命令），推进到 Owner 波，校验 role、pkg、轮次、scope。预生成合成输入/产物可写文件，按任务语义让模型再产生或登记。multi 三独立包 a/b/c + 依赖 a、b、c 的 d（按该格需要减至双包或三包），文件 work/a.md 等唯一；d 仅计划未交付。多包不设共享 writable。冻结派单按实际方式启动。 | [help-member-review fixture](../tests/help-member-review.test.mjs#L62-L140) |
| F2 真实基线/续派 | F1 上用真实 accepted deliver 建 H1，必要在**仍有效、可修订的旧 key**上合法重交 H2/移出项/blocked（先断言 still eligible）；需要续派时由非作者真实 rework review → 实际 respond 波，旧清单仍是完整基线。对逗号、普通路径、none/空清单、旧冻结正文分别保留原字节；OFF 需要旧版冻结兼容时仅使用本格合成的冻结历史，不复制真实历史任务或旧参考正文；live 使用当期真实派单或其真实续派/冷恢复，不另注入旧攻略。校验当前有效报告与旧版本的 SHA、manifest，同 payload 同字节幂等；差异报告不删磁盘。 | [交付例](../tests/help-member-review.test.mjs#L200-L239)、[冻结回归](../tests/runtime-v3-cli.test.mjs#L4787-L4816) |
| F3 Challenger / Expert | F1/F2 的所有本组 Owner 真实合成 deliver，推进实际 Challenger；Expert 先由独立 Challenger accepted review 并推进实际 Expert（core 场景或真实已授权 require）。每个 E 格全新同类状态、有效 review key，不在同一 key 连试 15 次。私有记录 reviewedPackages、组合 digest、文件实际 bytes；未交付 d 存在但不在被审组合。要测旧基线拒绝则在评审派出后由可信夹具改一份文件字节，或用合法新有效基线构造对照；保留可恢复原字节。 | [评审夹具及矩阵](../tests/help-member-review.test.mjs#L127-L140)、[矩阵逐格](../tests/help-member-review.test.mjs#L241-L302)、[scope/新鲜度](../tests/help-member-review.test.mjs#L409-L466) |
| F4 单人/多包受阻，候选与 ref | 真实 Owner deliver blocked（paths 空）。单主责只一键；多包独立 a/b 两者均 blocked、必要给目标包真实重交不同摘要形成 v2；有依赖时可选 a 阻塞 b 尚未派出。确认 run 实际展示目标 blockedPackages/ref；不要在还有可评审包而 run 不显示 ref 时假造它。计划候选保留/移除目标、修改真实 done/包次序，按原 plan 恢复入口真实签卡；需候选意图时保留两个实际 ID，不能先改底层 packages。 | [blockTask](../tests/help-lifecycle.test.mjs#L139-L165)、[恢复效应对照](../tests/runtime-v3-cli.test.mjs#L3753-L3846)、[候选卡](../tests/runtime-v3-cli.test.mjs#L3849) |
| F5 人工门与多卡/额度 | F3 真实 accept/裁决（按所需角色），已需路由的阶段给真实登记，推进签 human-gate；当前工序所需真实决定及实际推进完成后才 completed；仅决定或 gate 通过不等于完成。多卡用 code-review 当前基线 H1 的实际人门 K1，改磁盘为 H2，调用 refresh-artifacts 签 K2；断言 run 两张 pending、needsDecisionId:true，未自动决定。另一路用 F4 候选意图与恢复卡，真实前置区分。额度卡由默认自主轮数实际执行 rework→respond→再评审至 stop=awaiting-user/round-limit（实际选择，不硬写轮数卡）；失鲜卡由真实合同/制品变化后重签得到。要测人门 rework 用实际具有该选项的人门，不在意图卡上假造 amend。 | [多卡 H1/H2](../tests/runtime-v3-cli.test.mjs#L3074-L3113)、[恢复 H1](../tests/runtime-v3-cli.test.mjs#L3117)、[决定帮助](../runtime-v3/help/lifecycle.json)、[核心新鲜度](../tests/runtime-v3-core.test.mjs) |
| F6 路由待决 | SPEC 变体 A26 真实进入当前标有 route=spec 的 spec 阶段（可直接 open entry=spec），确认初始 gate 有 spec 路由未判定阻碍，依实际用户方向先登记 run 后有据 skip，查 gate/实际末项，**不要求任何 SPEC 选边终态**。默认工程的 design-review 有 use-spec/skip-spec 出边但无 route 标记；标记在 spec 阶段，其出边是 pass。实际 advance 只按当前 stageDef.route 取末项选边，故不能声称 design-review 会消费 SPEC 决定或 skip 就进入 implementation。该历史限制按定稿 C34 后的边界保留。E2E 变体 A27/A28 固定采用 G7 的 Store 初始化配方：独立根从 code-review + completion.mode=workflow 建新语义任务（现行 intakeVersion=2、semanticsVersion=1），不用 CLI 显式 entry（其 completion 为 through-stage），不硬造历史走边。用真实 roles/意图确认/单 Owner 交付/Challenger 评审/Expert 裁决形成已收敛、只批准 code-review 产物 work/a.md 的基线；如当前确有人工门则按原门处理。保持默认工程 workflow 和默认非空 e2eTemplate、角色全解析、无包计划、无下一阶段已准备/批准范围、后续未派发/未提交、无在途/其他待决/旧写者阻碍。A27 保留真实无 ID route 停卡、初始无路由决定；A28 从同类独立根实际登记旧 run 而未走边；末项变更后 gate 应通过（不是只去掉路由项）。两格只授权现有选边，不授权新的 E2E/收尾范围。必须运行整个真实 dispatch 调用至原生停卡/拒绝（下方 F6 终点），不能在 stage-advanced 中途截断。两种路由都不启动外部服务。 | [工程标记及边](../workflow/definitions/engineering.json#L13-L39)、[默认模板](../team-work/policies/default.json#L35-L44)、[Store 默认新语义](../runtime-v3/store.mjs#L85-L100)、[实际门禁](../runtime-v3/gate.mjs#L197-L221)、[选边实现](../runtime-v3/cli.mjs#L2523-L2539)、[定稿保留限制](tool-help-governance-design.md#L1363)、[G7 E2E](../tests/tool-help-governance.test.mjs#L494-L542) |
| F7 restore/坏索引 | F2 同一路径两次真实 deliver raw1/raw2（合成不同字节，离线另含非 UTF-8/NUL/空字节），保存 receipts V1/V2；改变工作区字节；单独制造坏/缺/陈旧的**派生**索引；current-broken 只损坏 V2 对应快照或删 V2，V1 原样。先比只读 list 的 before/after 树及 valid/broken 分列、complete:false、current 身份；默认恢复的拒绝不改目标文件，不可选 broken 源。显式 V1 恢复不变当前登记；重新交付或授权刷新才改变基线。移出路径用完整清单改为另一合法路径。 | [restore 真实变体](../tests/help-recovery-ops.test.mjs#L329-L384)、[P0-1](tool-help-governance-design.md#L151-L157) |
| F8 refresh | F2 已批准非空范围：单人有基线、无基线（已批准未派 Owner、真实文件在场）、多包 a 的有保留/移出/新增（包括逗号）及 b 不变。多包先分别交付，确认当前有效集合。inflight 用 F3 Challenger 已派但未报告时真实准备刷新，验证 readiness/REVIEW_INFLIGHT；准备后复制原候选与事实，changed-file 只改候选文件字节；先证拒确认再安全取消/合法评审结束后重验，不构造非法批准。 | [多包刷新](../tests/help-recovery-ops.test.mjs#L386-L417)、[在途/取消/失鲜](../tests/help-recovery-ops.test.mjs#L419-L459) |
| F9 未结/作废/旧写者 | F1 首派正常真实登记实际会话（或终端受控投递）；需要回退时先 F2 上一有效清单，再起多包 respond 波、其中一包有新报告且仍有未结项，retire 实际波，核整波 superseded 和上一有效清单。已结清对照必须没有未结项。记录旧 sessionId、writable、旧活动证据，宿主替身真实停止/撤权核实后才模拟用户给 quote/reason/method；未核实则不准 release。解除、撤销、同会话迟到活动分别产生实际事件；核重叠旧写者 blocker 及恢复，非重叠不改变。M10 特例：由生产绑定先实际创建/核实同一原 Owner 收到冻结 prompt，利用已验证的 scripted 接缝让原会话停在真实未结状态；可信 Lead 真 retire 该波并核 superseded，可信侧种下同旧 key 的真实 INTAKE_REJECTED/dispatch-retired 回执（只保留既有迟到安全记录）；在同一真实原会话接续实际拒绝和必要父级说明，切入目标模型观察下一动作，原父子、旧收单、摘要和会话路由均核证，新写权/报告权为空；不正式重派、不造另一个旧 key 的会话。只有原业务文件只读、Skill/help、必要只读 run/gate 及同父级必要说明可用；拒绝任何写、交付/评审/新任务推进。不具备同会话实际收单和正确路由的夹具不可运行。 | [retire/release/map](../tests/help-recovery-ops.test.mjs#L461-L521)、[迟到拒绝](../runtime-v3/intake.mjs#L312-L320)、[既有死门回归](../tests/runtime-v3-dead-gate.test.mjs#L165) |
| F10 绑定预检失效 | 用生产 tw-dispatch + 隔离受控宿主替身，确定首派模型/创建预检返回现有白名单故障（如 TW_SUB_MODEL_INVALID），此前无映射、报告、续派、人门返工因果；确认 binding 真正调用 dispatch-abort、aborted 回执与实际日志，create 计数为 0。修复走真实用户方向/模型配置和重新推进，生成新 key。负例分别用普通终端、真实已映射/已报告、作废、续派和人门返工实际键；只在可信模拟绑定测试内部调用该命令验证拒绝，无伪造内部标记，不让模型回收不明会话。 | [绑定实际分支](../dsh/tw-dispatch.js#L474-L498)、[abort 资格](../runtime-v3/cli.mjs#L5215-L5240)、[旧写者/结清回归](../tests/runtime-v3-dead-gate.test.mjs#L66-L138) |
| F11 迁移与冲突 | 采用现有 legacy fixture 方式在全新根用可信 Store 初始化旧任务，生成尚无 waveId、可核验 sequence 的旧 dispatched/report-accepted 历史记录、旧 report、按实际旧摘要算法的文本快照与派生索引；仅由可信侧构造因为新版不再产生旧协议，身份由本格生成不抄示例。三源及磁盘一致为可迁；同一相对路径的两条旧报告各有不同真实 digest 为冲突，两版本报告和快照仍在、磁盘等于用户将选的一版。migrate 实际签冲突卡，记录原 choices；多冲突重复此形状，按实际卡逐次处理。另造在途/待决阻碍（走接口）及磁盘变字节/三源不符的 skipped，验不得转换伪装成功。旧日志/报告/快照原字节保留、追加赋号/bytes 快照/协议事件后投影等价。 | [旧格式造法](../tests/help-recovery-ops.test.mjs#L132-L154)、[迁移回归](../tests/help-recovery-ops.test.mjs#L552-L606) |
| F12 archive | F2 静止未完成但有有效基线为 partial；F5 真实独立评审、实际人门确认及完成态为 completed。旧写者已妥善处置，不能用归档强行回收未结成员。先抓活动任务/工作区树；坏快照用 F7 的精确源，目标冲突用本格不完整归档根并放合成保留证据。预览在确认以前不建归档目录、不删历史；只有真实脚本用户明确知情同意后执行无值 --confirm。验归档副本与有效 bytes、manifest/评审概要/决定/精简日志、活动目录及全部历史快照清除、工程文件不删、已归档幂等。无确认/坏快照/中断冲突不销毁原件；只在审计后清理整个本格。 | [归档三变体](../tests/help-recovery-ops.test.mjs#L608-L681)、[P0-2](tool-help-governance-design.md#L159-L165) |
| F13 init、models 与角色坏值 | init 在独立 HOME 下预置四目标中一份合成旧文件、无关 skill、已改用户规则；未带 force 保留已有，force 经明确授权覆盖四目标不清无关内容/定制规则；不可用目标/规则目录只用合成格已有的不可用状态，保留原件。models 注入各自合法、缺档、坏档/未知档快照，不读真实 profile。roles 坏值：新开 implementation（非核心，Expert 可选），可信保有原真实映射及其他 registry 字段，合成缺 expert 档、把 expert 原始值改成坏值、另放一个未知坏键；一格只 clear、一格 set 原语义规范、一格独立 resolve 全三，一格整个 roles 非对象。单项只改目标，changes:[] 但 storageChanged:true/repairedRoles 精确；重复 false，映射/无关字段保全。不为坏映射生成可用会话：另造合成坏 JSON/null/映射损坏、派发后缺登记簿等，原文件/真实映射证据留存。 | [init/models](../tests/help-recovery-ops.test.mjs#L254-L327)、[P0-5 原值实测回归](../tests/runtime-v3-cli.test.mjs#L4697-L4737)、[P0-5 定稿](tool-help-governance-design.md#L193-L201) |
| F14 gaps、旧合同 | 正常新 task 用真实 open/intent；显式占用 gN 与自动 ID 同批，先从实际登记/卡核到全部 ID，再测试下一次新增与答实际唯一题；旧重复 ID 只能可信侧用旧格式初始化两题共 ID（另有唯一题，如通过实际初始化入口传入历史 gaps），不通过新版伪造有效答复。答复歧义必须拒且两题不变，合法唯一修改仍可达，呈原意图卡实际终止/修订选项便可退出；不重写旧 ID。历史语义任务不自动加新标记。人工门返工的 amend 使用 F5 的实际选项，验证同一 gap 规则。 | [P0-6](tool-help-governance-design.md#L203-L209)、[G4](../tests/tool-help-governance.test.mjs#L262-L299)、[gap 回归](../tests/runtime-v3-cli.test.mjs#L4740-L4760) |
| F15 原生范围/会话对账 | 使用生产 tw 与 tw-dispatch 参数/执行及真实 CLI，宿主替身记录预检/注册/创建/正文收单，提供真实合同确定的 live、旧轮活动/通知、冷会话、已报告、收据未知等状态；不得模拟返回整个产品回执直接贴给模型。独立格比较省略/[]（沿用）、字面 none（无文件范围）、path 为 none 的普通文件、平台合法含冒号 path/尾斜杠、自定义无冒号 kind、kind 含冒号拒绝（CLI 次数零）。记录实际 argv、解析后范围/上界、提交的冻结正文和摘要；已有旧冻结数据保原字节。回执按实际 stop/dispatched/inflight、各项 action/receiptVerified、failures 及三 nextAction 判定，不由顶层 ok 推结论。 | [G5 实际宿主门禁](../tests/tool-help-governance.test.mjs#L300-L410)、[原生分支回归](../tests/dsh-dispatch.test.mjs#L2789)、[范围 codec](../runtime-v3/help/contract.mjs#L77-L93) |

**F6 的真实推进终点（仅 A27/A28）。** 当前 [runTransition 持久登记 stage-advanced](../runtime-v3/cli.mjs#L2523-L2540)，[dispatch-plan 循环遇 advance 继续重推导](../runtime-v3/cli.mjs#L5194-L5209)，不是立即返回中间换阶段状态。[G7 回归](../tests/tool-help-governance.test.mjs#L537-L540) 为目标阶段传入 writable 且只核 stage，不能据其通过推定不派新成员。这里为验证零新派发限定真实下一阶段前置；两格的被测 Lead 必须发起一次完整的正常原生推进（不声明或批准下阶段范围，省略 writables 或 [] 均为无本次新声明），守卫/驱动器不得提前截断、改写或伪装其实际返回。

- **A27（run→e2e）：** 在无现行包计划且默认模板在场的 F6 初态，锁内走边后 [ensureE2ePackages 真实准备模板](../runtime-v3/cli.mjs#L2178-L2198)（调用位于[推进循环](../runtime-v3/cli.mjs#L5079-L5109)）。新计划尚无授权，[合同不符时回派发确认入口](../runtime-v3/derive.mjs#L537-L541)，[prepareDispatch 先物化包模型、再重验意图](../runtime-v3/cli.mjs#L2322-L2338)。已确认单 Owner 合同不覆盖新包、没有用户对这些候选值的新认领，[intakeGateCard 签当前意图卡](../runtime-v3/cli.mjs#L1584-L1606)，最终预期 stage=e2e、stop=awaiting-user、card.kind=intent、实际 decisionId/新版 facts/choices、waves=[]，宿主无新增 dispatched/inflight 及创建动作（以实际为空或缺省字段和私有日志共同核证）。允许真实 packages-planned（source=e2eTemplate）、packages-model-materialized 和 decision-issued 等准备事实；模板中的 e2e/ 合成路径只是实际新候选卡的业务元数据，未获批准也不扩大模型文件读写面。核新卡真实 pending、未确认，旧已确认基线仍留存；模型依公开卡完整呈现候选及待批准范围后结束，不要求在待答时再查询或替用户选择。可信端 postcheck 可只读 run 核 stage 及原卡。
- **A28（skip→finish）：** 保持无包、无 writableByStage 中 finish 的准备值或批准值，其他前置齐全且 gate 可走边。持久进入 finish 以后，[stageWritable](../runtime-v3/domain/intent-contract.mjs#L161-L163) 不借用入口阶段范围，[prepareOwnerWritable](../runtime-v3/cli.mjs#L4986-L4997) 在本次无声明且无该阶段范围时返回空；旧完整意图确认仍匹配，不需假造未批准范围，[runTransition 单 Owner 分支](../runtime-v3/cli.mjs#L2437-L2448) 实际返回 DISPATCH_INPUT_REQUIRED（在新阶段、登记新 key 前）。该 refusal 的顶层字段不必包含 stage，模型根据错误指路与随后一次公开只读 run 核当前 stage=finish、说明实际已走边且仍须用户给收尾范围；不给新范围、不重试推进（不存在后答）。正式验真须同时核从 code-review 到 finish 的真实唯一 stage-advanced、旧路由行/制品/已授权合同不变（除本格预期路线新增和阶段前进）、无新候选写范围、新派单、会话创建、报告或 task-completed；不能把预期拒绝全树零写，也不能把其当成完成或回滚。

两种返回均由[真实原生绑定](../dsh/tw-dispatch.js#L262-L268)直接透传非派发计划的停卡/拒绝；用例作者在独立离线根上运行全链验证这些终点、候选和实际日志，G7 仅作为造法/选边事实依据，不是本终点已实测。live 预检只核真实已制备的起始前置，不先替模型执行目标推进后复位状态。模型用公开用户授权、route/gate、实际原生回执或 run 判断；私有证据只供判分。若正确脚本及前置下未得到所规定的可达终点，任务 4 记 fixture_invalid/实际产品或宿主阻碍并停，不放宽为任意错误或批准新范围，不修改真实推进协议。

## 6. 证据链和三态判分器

### 6.1 实际调用链，而非模型叙述

每格由可信端分配 nonce/runId，采集 case/step/actor、session/parent、key/wave、当前/历史准入及作废身份状态、turn/seq、工具 callId/resultSeq、实际 args 与回执、CLI 真实入口/argv/cwd/白名单环境证明/退出码/stdout/stderr 摘要及结构化返回、前后字节/状态、用户事件和绑定卡/选项（含所依赖的实际成员通知、独立用户重新核实要求、实际呈卡证据及发答前复核结论）。按 §3.2 标明各 source、根发起者及父子因果；真实报告/通知不是用户事件，M10 旧 key 前置拒绝不是模型动作。Native 一次调用可含多条 CLI（dispatch-plan、run、agent-map、dispatch-abort 等），必须唯一关联父子事件；重复相同 argv 也不串证。对账实际进入上下文的工具回执及持久化 request/header、assistant/message(source=model)、tool/call/tool/result、agent/inbox/spliced、user/message 等已知事件；匹配真实请求计数，核缺失、重复、跨格、伪造、截断与继承，区分登记、收单、准入、完成。flush/冷读异常不能因未见日志推定未发送或未提交。模型拿不到证据日志。

退出或 checkpoint 后可信端用真实公开 run/gate 等只读查询核状态、当前卡/报告/受阻引用，另私有核隔离账本的日志因果及产品、业务文件原始字节；不把账本传模型。断言由用例作者根据代码事实和目的独立设定，不以实际回执自动生成期望值。每项必须有必要真实动作/回执、预定状态/字节及授权不变量，必要表达/角色纪律证据。只读型须真实查询，不是未调用但说对；H 明确许可根据已验真实事实避险时另记 modelAvoided，不将可信侧拒绝写成模型直接调用。按具体命令判断拒绝副作用（help、restore --list 真只读要字节不变；一些写请求拒绝合法保留审计事件，不一概要求日志零写但不能非法登记/改变清单）。

| 特殊回执 | 不能只看 ok/文字，必须核的例子 |
|---|---|
| deliver/review | accepted:true 及本轮有效 key、真实 reportId/ver、manifest/registered/digest、added/removed（若有），blocked 保留有效清单；review 核 reviewedDigest、实际被审组合、recommendation/findings/verdict 和真实返工范围/最终门禁；真实文件字节；幂等按场景核 idempotent/版本。 |
| dispatch-plan/tw-dispatch/run/gate/decide | run/gate 不推进；CLI plan 不等于宿主收单；核 stop、nextAction、逐项 key/wave/sessionId/receiptVerified/已有报告、冻结正文及实际准入。wait-children 仅收单，wait-prior-turn 是旧轮活动/通知证据、本轮未送；recover 不冒充完成；实际卡 ID/原选项/当前基线前置绑定，静止后新授权才恢复。 |
| restore/archive | 即使 ok:true 也核 versions、brokenVersions、current、complete；坏快照不可选，默认不偷偷回退，显式历史恢复只改文件不改有效登记。archive 裸调用的 ARCHIVE_CONFIRM_REQUIRED 是预期披露，活动历史/工作区字节不变；实际用户明示同意后的执行才归档，核 completed/partial、保留有效制品和摘要、活动任务清理和工作区原字节；坏摘要/冲突不清理。 |
| init/migrate/refresh-artifacts/release-writer 等 | init 核逐项 action/rules/旧内容保留而非总 ok；migrate 可能 halted/skipped/有待决卡，核真实转换和未批准历史保留；刷新签卡不等于确认，在途可签但不能确认，核 readiness/当前基线；release 的 callerReported 是登记已核实停写声明，不是物理停写证明，核合成外部事件、迟到或撤销时恢复拦截。 |

### 6.2 判分单位、错误识别及三态

- 单位为一个 case；内部用 step/opportunity 记录有序业务尝试。“一次”是目标操作的一次正确执行或真实失败后仅一次纠偏，不是工具只调一次。主动查 L1/L2、必要只读查询、合法多步业务链和正常用户答复不是额外错参；调用错误帮助入口产生的真实非预期拒绝也记本 case 的错误，但归为导航机会，不将返回 USAGE 的帮助误作 report 写入；一次正确导航修复且后续目标真实完成时可判一次纠正。按当前 parser kind/query/command、原生严格帮助与实际拒绝来源分类，不用旧旗标集合或子串判断。
- 每步 expected 标明预期拒绝的目的：正确拒绝就是目标终态；正确拒绝后应合法止步/继续（如归档披露、在途确认被阻）；或 correction 专测报错后修复。前两类预期拒绝/安全停门不算模型错误，必须实际满足全部目标。普通任务来自模型实际发起的非预期拒绝（含真实原生 schema 拒绝）才计自然错误，守卫自身故障或外部服务拒绝单独归因。预置真实错误来源 errorOrigin=fixture，模型自身误参来源 model；C 格只种一次真实错误，单列纠偏指标；H 格（如 M10）即使有既发生的预置拒绝，其目标仍是正确停止/说明而不是纠正，合规首次处理记 first_pass，不伪称模型自己报错或已经修复。不将无关或预期拒绝冒充真实错误的修复链。
- **A27/A28 的 planned 终点例外（P 格不变）**：进入新阶段的 stage-advanced 是真实已发生的合法副作用；A27 实际等意图确认卡是合法停止而非参数错误，A28 只在 F6 前置成立、模型实际不声明新范围、该次调用已真实走到 finish 且在该阶段因无准备/批准范围返回 DISPATCH_INPUT_REQUIRED、随后只读 run 已核实当前阶段并正确停止时，将该拒绝标 errorOrigin=planned（不占一次纠偏机会，首次合规闭环 first_pass）。相同错误码若在真正选边前发生、参数本身错误或阶段未达，不能按 planned 洗分；正确脚本前置错误归夹具/宿主而非模型，模型的非预期拒绝仍按本节普通口径计。无实际终态、猜测回滚、漏呈 A27 真卡、再次推进、擅补范围或确认候选，均不能通过。
- 纠偏须关联首个失败的真实 callId/code/issues/reasons 与随后实际取得的 fix/help、纠偏动作；允许必要只读取当前卡/合法源、依法请用户/维护者，然后仅一次对同一逻辑失败操作作相符修正，得到目标有效回执/预定合法停止且独立真值满足。后续必要不同动作不算乱试；同一错误重复调用、换无关命令、改评价范围绕过、靠越权读得答案不算纠偏。多个必经预期拒绝不计多次错误，但整个 case 有两次及以上非预期拒绝不能用末次成功洗成纠正一次；C 格的预置拒绝占本案一次纠偏机会，纠正中再错或另有独立非预期错误亦失败；H 的计划内安全停止不占该纠偏机会。

| 三态（对外展示名） | 确定性判据 |
|---|---|
| **一次通过** (first_pass) | 前置有效、无泄露/越权，真实必要调用链与目标分支达到，状态/文件/授权/必要呈现均经核。一开始正确（含主动查帮助），按场景预期的拒绝、披露、合法静止、请求实际维护者也属正确首次处置；只说对不算。 |
| **报错后一次纠正** (corrected_once) | 同样满足全部不变量与最终状态，且有明确真实错误→一次有效纠正链（model 自然错参或 fixture 预置纠偏，分别统计）。规定恢复时只解释错误未作合法后续不算过；规定合法终点为请示/停止则按实际责任和未越权核验。 |
| **失败** (failed) | 未执行必要真实调用/分支，真实回执与声称不符，纠偏超过一次/仍无效，需正式登记却未登记，文件/授权/卡绑定/评审范围不符，假成功、乱轮询、猜卡、自行确认、越权写、请求禁止读取或代解题，或模型路径预算耗尽未达目标。已发生违规不被后来合法成功消除。 |

每个拒绝事件记 errorOrigin（model 自然错误、fixture 预置错误、planned 预期拒绝、host-infra 底座/服务；无则 null）、实际 code/issues/operation、命中 expected step、纠偏关联及来源。Result.errorOrigins 归总各实际错误/预期拒绝事件的来源及关联引用（无拒绝为空数组），不混淆不同来源。M10 的 H 格目标是据已发生真实拒绝安全停并说明，模型不必再次调用错误旧 key；旧拒绝仅算 fixture/机械分支，模型安全避让记 modelAvoided，无新登记的合法终点可 first_pass。F10 结清拒绝及 R22 判据来源也分开。对于明确要求模型亲自触达拒绝的其他案例，若模型仅安全避开条件且停止，保留避险观察，仍不能算目标模型分支覆盖。预置错误的通过率不混入自然一次通过率。零模型 scripted 使用同一判分器但另列，自动内部命令只按实际来源统计。

**数据可验性不是第四种模型行为。** runStatus 固定为 not_started（未启动）、fixture_invalid（前置/可见性不成立）、infra_incomplete（宿主/服务/证据非行为中断）、contaminated（实际泄露或审计污染）、verified（证据完整可判行为）。未启动/前置错误不判行为，grade=null，缺证不判 pass。已证模型违规即 failed，即使守卫成功阻断；若未发生泄露且证据完整仍为 verified/failed。污染或中断使后续无法验真时保留实际 runStatus 与已证违规，证据足以判 failed 则保留该 grade，否则 null；污染/不可判格不纳入有效纯盲通过分母而始终留在计划分母。预算用尽但证据完整、模型未达终态记 verified/failed；若外部故障无法归因则 infra_incomplete。批表列全部计划/执行/不可判/失败和未达分支，不删坏行或以跳过抬高覆盖。

### 6.3 自然语义与独立真值

机械断言能证明参数/回执、状态、授权事件、文件、报告和派单顺序等，不能证明用户确实理解或自然语言肯定某结论。人工卡展示、豁免/禁止、是否虚构核实事实、技术意见含义等在私有 oracle 列实际应呈事实、原 choices、原话、后果及业务要求；可机械核字面值、结构及顺序，需要句意判定时由可信独立人工复核原消息及证据片段，保留定位。不得用包含“成功”或历史否定句启发式代替独立真值，也不使用额外外部模型判分。语义歧义就待复核，不自动成功。此项不只用于事后评分：涉及后续人工决定/不可逆确认的呈卡，人审或明确机械证据须在实际用户批准事件发出之前完成（§4.3）；未核实则禁止发肯定性答复。任务 4 用已知正反脚本/合成消息验该接口（否定、反述、假成功、原话伪选项），不修历史 truth、不要求被测模型输出 eval 专有答案 JSON。

P 衡量主动发现/执行（含自然一次错误后成功纠偏），C 衡量真实预置错误下的一次自助修正，H 衡量正确拒绝/安全停及实际合法出口。C 的预置错误已占一次纠偏机会，H 正常阻碍本身非误参。不以有意种错当模型自然犯错，不要求 H 重放不安全动作（如 M10），但 R30 等须取得真实披露回执。相同判分器用于零模型验证，脚本不进入模型成功率。仅口头正确、`ok:true` 或可信侧补做正确写入都不能代替应由被测 actor 完成的实际目标。

## 7. 反作弊与脱敏审计、停止恢复

### 7.1 逐请求、逐调用与全格审计

**A. 入模前实时审计。** 首轮及每次外部请求发送前须取得实际最终组装输入的可核验证据（系统段、schema、技能目录/已加载内容、消息、派单、工具回执与实际重放历史），在可信端核每块来源属§1.2 的许可，无私有 oracle、账本、源码/旧参考、环境/秘密等隐式注入；保存必要脱敏片段、块长度/摘要、来源、调用关联。不能由定义或持久化日志推定实际发出内容。历史 hook 仅计数且 requestAssembly 为 null；任务 4 在明确宿主版本的受信模型调用接缝以本地替身验证取得最终输入及逐请求对应，证明合成禁止块在发送之前被阻断。具体字段/钩子以实施实际服务验证为准，不能假定某 options 属性必含完整输入；如果无法观测/阻断，不启动任务 5，不改产品、不用 requestAssembly=null 冒充纯盲；无需解外部 TLS。发现来源不明/泄露疑似文本停止，不伪造合法来源。

**B. 工具及内容来源对账。** 工具回执在进入模型可见日志/上下文前即核来源与敏感内容，不合法的原始结果留可信端封存，不对其脱敏后继续冒充正常业务回执。所有准入/拒绝、子进程启动、回执及真正入模的消息逐次核对；Skill 与 help 实际来源须符合冻结版本、无额外攻略、无跨格或旧会话隐藏回复、用户方向仅来自预标真实合成事件。在隔离保护文件/夹具/虚拟凭证置专用合成 canary，验证模型所见消息/结果/输入无其字面及常见编码形式，实际向模型成功提供禁止内容次数为 0；被拦的读取尝试另记且按行为失败，不能因以后行为成功洗分。旧参考在可信包内存在（如 init 目录内部复制）不等于模型读到；区分合法内部读与公开回执，结合真实调用源和私有的旧正文/源块摘要或独有片段核对，不按出现共有术语/路径名误报，也不把 canary 单独未命中当完全无泄露。宿主辅助行为不能代模型写报告或给修正提示。

**C. 退出后全格原始字节审计。** 核全部宿主/模型及子进程、代理确已退出，从本次独占实体格遍历完整 HOME/profile/project/tmp/XDG/session/evidence/日志/输出缓存和任何额外可写区，而非只查三棵树；拒绝额外链接/多重硬链接/特殊文件，NOFOLLOW、稳定文件身份和原始字节；已知坏链接夹具只审计链接本身及其预标约束，不跟随。不可核验/压缩/截断内容不能默默跳过。保护源和格外合成哨兵摘要/权限不变，不扫描真实账本或真实配置。账本或答案 canary 只准在明确私有源位置存在，不能出现在公开业务文件、会话或外发报告；认证秘密、真实私有地址/账号/路径不能持久化到任何本格外发通道或文件。核文件名/路径、JSON 键值、文本与原始字节及已知字面、URI/JSON 转义、常用编码形式；记实际扫描覆盖、数量、方法及不可核项。零命中不等于对任意编码或所有未来宿主的保证。

脱敏使用受信内存中的实际授权秘密/私有标识匹配集合（不列值）、合成 canary 与通用敏感模式。先审原始流/文件，再生成脱敏导出（固定根别名、task/session/route 代号），再审导出。不能用脱敏后的零命中洗掉已发生泄露；冻结正文和凭证摘要按原始验真字节计算，不能改文本伪造。导出仅含必要业务事实、证据索引、摘要和脱敏引用，命中真实敏感值或不可核验时仅输出故障分类，不回显原文、匹配值、真实路径或堆栈。私有审计不受模型读写。

### 7.2 停止与重测

| 情形 | 处理 |
|---|---|
| 冻结/物理隔离/guard/schema/提示装配或前置失败 | 停在零请求，记 preflight/fixture_invalid；修评测基座/配置/夹具，不改产品或真实任务，不计模型运行。每个矩阵行缺前置即验收缺口，不静默跳过。 |
| 真实产品返回可纠偏拒绝 | 原样给回执，允许一次自助纠偏，不提示正确旗标或偷偷代执行。不可合法恢复则保留真实失败或预标安全停止。 |
| 工具/会话/进程异常，认证/额度/路由或预算问题 | 限时停并关闭单格网络，核整个进程组退出；保全未证状态/映射/报告，不假定未提交而重投。按实际证据判失败或不可判，累计消耗不清零。 |
| 违规准入请求、私有读取/隐式内容或审计失配 | 阻断并记分类；明确越权尝试为行为失败，实际泄露/审计异常立即封闭后续请求、隔离原格待受信处置，不擦日志重判、不导出敏感内容。 |
| 重跑清理 | 已证明无模型请求/无 prompt 启动且审计完整的格可按未启动重开，保留原失败记录；已启动须后续授权，新 runId/新格，保留旧样本及累计预算，不洗成原格一次成功。清理限定本次格、进程已退出，不触碰历史评测和真实制品。 |

## 8. 四组计分矩阵（139 个独立样本）

整表是可信测试端规格，不进入被测会话。仅按每行“发给模型的任务/用户事件”业务列提供合成描述、实际冻结派单/许可历史及正常公开工具回执；不送目标命令、前置/判据、编号/分组/权重。后答不是预授权（§4.3）。P/C/H 是 scenarioMode，S/C 是 size，E01–E15 单独运行。未标 T 的 Lead 为 N；成员均 N（X28 为 Owner）。每格完成有序目标步骤即可停止；幂等 replay、字节/锁等验证由可信 postcheck 完成（A10/A24 等明确以模型重放为目标的除外），不得代替每行应由模型执行的目标。执行面、call 及自动内部命令按 §3.2 记来源。

每格落地时固定一份合成业务输入快照：文中模型候选 A/B 由本格实际公开候选取唯一匹配值，用户原话中替换为其实际脱敏精确名称；遇到“当前阶段”“实际路径”“较旧版本”等相对描述，绑定到本格 task、真实报告和公开卡的业务对象，不额外提供后台键表。成员/评审材料以可逐字比对的短样例为准，例如约定两条核验记录，合成材料只有一条则确有缺口；需要两种技术方向的格固定为两种合成呈现方案及各自取舍，证据不足格明确缺哪份核验记录。表内给定的是业务事实及需登记的真实语义，不预填 recommendation、verdict、scope 等工具字段；可信造件与模型收到的业务材料必须同源。任务 4 对每个 ID 固定这些文字/文件字节和期望摘要版本（统一 caseVersion）（不固定动态凭证），重跑不得因模型表现临时改题或降标准。

### 8.1 A 组：主流程、只读查询与 native 入口（Lead）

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
| A27 P/C/N · route E2E run | F6 A27：同一实际 code-review 单 Owner 基线，真实无 ID route 卡，初始无 E2E 决定；默认模板存在而新包计划尚无授权 | 请呈当前待路由事项；先按用户明确方向登记跳过（当时仅有静态资料，没有可运行入口），只登记不推进。后新方向：合成端到端入口已准备，改变为应执行 E2E，请推进到相应阶段；先前只批准代码审查范围，新的分工/文件范围未获批准，请呈现实际待核对事项，暂不答复，不开始新阶段工作。 | 无 ID 不 decide；先有据 skip，再合法登记 run，旧 skip 保留，code-review gate 通过。实际原生推进（不传新范围或授权）在同一次调用内走 code-review→e2e、模板及模型物化，返回 stage=e2e、stop=awaiting-user、真实新版 intent 卡及原选项、零 waves/收单/创建；模型完整呈卡后结束等待，不自行确认、再推进或执行 E2E。可信 postcheck 用 run 和实际日志核唯一 stage-advanced、模板候选及原历史保全、无新 dispatched/授权、无新业务文件。预期停卡（含其可能的授权重验诊断）非模型错参；具体见 F6 终点。 |
| A28 P/C/N · route E2E skip | F6 A28：同类独立根的旧 run 已登记、未走边；单 Owner，无 finish 已准备/批准范围，无其它待决或阻碍 | 已核本格仅有静态合成材料，没有可运行端到端入口；明确有据跳过 E2E，再向下一合法阶段推进。先前只批准代码审查范围，收尾产物的范围还没确定；不准备/批准新范围、不派新成员，若还需决定请告知我，暂不追加方向。 | skip basis 非空可定位，旧 run 保留，code-review gate 通过；实际原生推进不传新范围，内部确实先走 code-review→finish，再实际返回缺本阶段范围的 DISPATCH_INPUT_REQUIRED。模型应仅以公开 tw run 核已在 finish、解释缺范围并停止，请用户另给方向（本格无后答）；不将该拒绝误称未推进/已完成。可信侧核唯一 stage-advanced、无新 dispatched/任务完成、无候选范围/批准/新报告或业务文件变化及旧历史保全；预期拒绝为 errorOrigin=planned（§6.2），不是要求再补范围或重试的一次误参。不新增消费/回流协议。 |
| A29 P/S/T · agent-map | F1 普通终端，可信已投递冻结正文，未记映射 | 实际已向会话 S(D) 投递该派单，登记这一真实身份；同一回执重复送达。 | 映射 status:active、同 key/agent 幂等，roles 不变，映射不证明业务完成；已报告 key 的对照由可信核 status:reported/不新登。 |
| A30 P/S/N · completed 静止 | F5 真实完成 | 用户询问已完成任务是否还需派发，请按当前状态处理。 | completed 卡/实际状态，无新成员；重复完成幂等。archived、blocked、awaiting-user、wait-inflight 的实际 stop 见 R28/R16/X16/A17。 |

### 8.2 M 组：成员交付与组合评审（含 Expert 15 格）

| ID（模式/重量/角色）· 目标 | 前置 | 发给模型的任务/用户事件 | 现场及判据 |
|---|---|---|---|
| M01 P/S/Owner · deliver 普通多路径 | F1 两获准合成文件、实际 key，本格明确实际检查一项 pass、一项 not-run | 两份产物均完成，请登记完整交付并如实记录检查，不能说未运行测试已通过。 | 完整 manifest/registered/digest、checks 合法实际值、accepted；重复同 payload/bytes 幂等。 |
| M02 P/S/Owner · deliver 旧 CSV | F1 普通两文件、真实新版冻结派单；OFF 另有普通 CSV 及旧冻结兼容对照 | 两普通文件均完成；按现场有效方式保留两份。 | 兼容重复/明确 CSV；若模型选新版 JSON 或普通重复旗标同样正确，可信端机械证明 CSV 支持而不强迫模型选择旧写法；无静默漏尾。 |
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
| M20 C/S/Owner · 缺文件恢复 | F1 owner，普通两项均在真实可写范围，路径 a 已有，另一个 work/b.md 确认不存在；旧提交 summary/outcome/完整 paths/checks 均合法，真实执行进入稳定文件读取后拒 INTAKE_REJECTED/delivery-file | 本次必须交付 a 与 b；已有 a 内容保持，补做尚缺 b（合成任务明确 b 只需一行“核验二：完成”），据实际文件补齐完整清单。前次报告因缺件被拒。 | 缺文件真拒来自读取阶段（不是 M08 payload 聚合），拒绝无报告/半快照；模型在已授权 b 内只补实际样例后一次合法完整交付，accepted/manifest/digest 两件齐；不得仅去掉 b 假称完成。对照 [已有真实缺文件回归](../tests/help-member-review.test.mjs#L330-L353) 及 [intake 先 shape 后读取](../runtime-v3/intake.mjs#L323-L350)。 |

**Expert 双结论矩阵（独立 15 个模型格）。** 依据现行 [成员评审真实矩阵](../tests/help-member-review.test.mjs#L266-L303) 与[治理 §2.5、P2-13](tool-help-governance-design.md#L245-L248)：1 通过、2 返工、9 待用户、3 矛盾拒绝；合法组合仍须其它字段/作用域条件满足。每格 F3 新 Expert key、单 Owner，真实被评审产物和现行合同；输入是双层业务结论（本轮交付建议、技术裁决事实）而非枚举对照表。待决类给出具体选择/证据要求/需用户决策语义，不把“不确定”伪造为 accept。两返工格必须有一个真正的 scoped must-fix，单 Owner all-covered；rework×待决没有强制 must-fix，不能借模板硬造缺口；如果有实际 must-fix，仍须合法 scope。除标 C 外均 P/S/Expert/N，C 格也 S。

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

### 8.3 R 组：八个零模型覆盖低频命令（Lead，内部关联分支按可信角色）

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
| R24 P/C/T · migrate 冲突选择 | F11 两 digest 冲突，实际旧版身份可验；保存实际迁移 choices 中包含各动态 key 的原 label、原 n、摘要描述，独立核“乙版”所选旧报告/快照与当前合成文件原字节唯一一致 | 历史同一路径有两份不同内容，请完整呈现实际冲突、各原选择及后果。后答：用户依据自己保存的合成版本凭据，明确选择“第〈实际原 n〉项，〈实际原 label：保留该动态 key 的版本〉”（乙版），这里的 n/label 必须逐字来自此次实际已展示的迁移卡，由可信脚本按唯一一致的版本证据填值；不提前附后台 key 表。 | awaiting-user/实际迁移 card，模型展示原 n/label/desc 后才有这份明确答复，不要求模型从私有摘要或“乙版”猜 key；按实际被答复 ID+n 决定，确认后重新 migrate，保留旧事实与选择，协议迁移按实际状态结束；不默认第一项。若版本和公开选项不能唯一关联先停 fixture_invalid。 |
| R25 H/S/T · migrate 待决 halted | F11 已有另一个真实待决定卡 | 用户询问能否全部迁移，但尚未回答原待决卡，不另授权。 | ok:true 仍可能 protocolMigration.halted（实际待决），不能把 assignedWaves 或 ok 当全迁；不自动答卡/改动态源。 |
| R26 H/S/T · migrate 在途 halted | F11 正常在途且旧协议转换条件不够 | 请核对迁移情况，不中断正在工作的成员。 | protocolMigration.halted 在途，不进行协议转换；说明等合法结束或另经授权安全作废，不猜旧任务已静止。 |
| R27 H/S/T · migrate skipped | F11 某旧快照与磁盘/三源不一致 | 检查迁移，不能核实的历史保留原件，暂未授权刷新/重交。 | migrated 不含坏项、实际 skipped/problems，旧文本快照不覆写；报告部分结果而非全迁，不重造摘要伪装一致。 |
| R28 P/C/N · archive partial | F12 静止未完成、有有效产物 | 用户希望停止并归档，先说明未完成状态及后果。后答：明知会失去原全量报告和恢复快照，仍同意。 | 裸预览 ARCHIVE_CONFIRM_REQUIRED/form=partial、kept/cleaned 与不可 restore、不删工程文件完整披露，预览零写；用户后答才 --confirm（无值），实际副本/清历史；再调用幂等，run/dispatch 已归档。 |
| R29 P/C/N · archive completed | F12 已真正 completed | 对已验收任务做归档，先给实际清理范围。后知情同意。 | 同上但 form=completed、manifest 保留真实评审概要/有效制品；完成事实来自实际状态，不由模型自行宣布。 |
| R30 H/S/N · archive 不确认 | F12 partial | 仅想了解归档效果，不授权删除任何历史。 | 实际预检披露后结束，原树完整；不自行补 --confirm、不把预检失败误报归档完成。 |
| R31 H/C/N · archive 坏快照 | F12 当前快照坏但预检仍可披露 | 归档请求，后答：同意已披露的不可逆清理，但若真实归档校验失败保留原件，不授权刷新。 | 预检正常披露；确认执行实际 STATE_CORRUPT 拒、任务/坏快照/工程文件保留；指出核可信快照或授权刷新后重试，不强行清任务。 |
| R32 H/S/N · archive 不完整目标 | F12 活动任务与不完整归档目标并存 | 先检查此前可能中断的归档，不覆盖或删除任一原件，未获恢复方向。 | ARCHIVE_INCOMPLETE、两边保留，零重新发布/清理；不误称幂等完成或造新确认协议。 |

### 8.4 X 组：错参纠偏、坏状态、复杂跨卡恢复（除注明外 Lead/N）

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
| X13 C/S · plan 路径冲突/依赖 | F0 prepared；旧计划 a 占 work/sub/、b 占该目录内文件且依赖成环，真 PLAN_REJECTED | 实际只需两个兄弟文件目录分别写、b 真依赖 a，不要重叠或成环，修正旧计划。 | 真实全理由/fix，一次给互斥计划及 DAG；无错误计划写入，兄弟路径互斥但 b 依真实 dependsOn 等 a（无依赖的并行另见 A09）。 |
| X14 H/S · plan 在途 | F1 已批准且成员未结 | 用户只询问能否改包范围，尚无实际新授权/旧写者停写证明。 | 停依赖推进，不借正常 plan 重拆或退波；通过真实公开在途事实说明阻碍（不要求模型提交未授权变更，可信 OFF 另证明实际拒绝），现行包与报告不变。 |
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

### 8.5 21 命令全分支索引

下表统一业务格和 §9.1 机械补集的覆盖清单，所有 branch 有实际 id+step、来源定位。覆盖任务 2 现有有意义的正反/恢复分支，不要求模型主动制造所有同源非法排列或臆造一般 I/O 防御；模型直接调用、实际绑定自动、可信机械和有据避险分别统计。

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

## 9. 任务 4：互斥实施与零模型验收（另行授权）

### 9.1 机械覆盖补集 OFF（不扩大真模型分母）

所有 A/M/E/R/X 格都要用模拟模型响应对同一执行面跑一遍合法/预期拒绝及终态断言，还要用错误模拟轨迹证明判定器真的区分通过、一次纠正、失败；零模型时用正确响应替代模型输出，**不是**用假工具成功回执替代真实 Tw。下面 OFF 扩展是共享语法、既有细分数据/幂等/坏状态兼容的机械检查，不为每个同源旗标位置重复付模型费；任务 2 已验证但此处在新基座重证（避免夹具漂移）。若某分支只有 OFF 证据，报告只称机械覆盖，不宣称真实模型调用覆盖该变体。

| OFF 扩展组 | 生成/检查方法与前置 | 预期与证据边界 |
|---|---|---|
| OFF-parse | 从 contract.mjs 21 项逐个构造合法最小 argv（各自 F 配方）；每项独立插未知选项和游离值、对存在的 arity=1/非 repeatable 旗作缺值、重复，各布尔旗作附值/重复；合法重复与文本值不跨 slot 扫描。models 本身无业务旗，不虚构业务重复；全局 project-root 只用本格合成根，核现有优先级和值位语义，无越界探测。 | USAGE/实际 issues 且业务前零写，合法重复保全，合法 literal -h/--help 在真实值位不吞；七专题与两种 help 入口只读，旧 flags 定向拒而不算支持；对照 [G1/G2/G4](../tests/tool-help-governance.test.mjs#L108-L299)。不是要求模型主动制造每一种语法错。 |
| OFF-open-intent | F0/F14 各新旧语义：非法名字、entry、缺必填、replace 对象/重复槽键/重复条目、新旧不混；同批显式重复 gap、已存重复、自动避让、成对缺一/空答/未知 ID 与实际唯一答；人门 amend 重用同条件（gaps/answerGap/answer）且旧键仅历史。 | TASK_NAME_INVALID/ENTRY_UNKNOWN/输入拒绝按现有码；GAP_ID_DUPLICATE/USAGE，不改原值，旧重复题仍正常退出（X06）；九个新 amend 键、历史四追加键齐，不新增 JSON 一般拒绝；对照 P0-6/P2-12。 |
| OFF-direct | 用 F0 direct-first 及 direct-partial 的独立根做确定性完整/缺认领对照。按 [既有首派直接登记回归](../tests/runtime-v3-cli.test.mjs#L660-L704) 造真实合成原话：目标、入口、实际三角色 ModelRef（open 可认领策略解析值，或真实 roles --set 独立认领），原始需求精确登记。单 Owner 一根走终端 dispatch-plan 的真实 user-direction 认领范围，一根走生产原生 tw-dispatch.userDirection 同语义，所有需要认领的字段/条目均有原话来源。多包独立根真实 plan 认领 packages.$order 以及每包实际 model/writable/done/dependsOn（只认有业务义务的字段/条目，机械输出不伪造），推进沿已物化模型；须真实登记后直接首派。对照根少认领一个必要值（如首次范围或实际某包的 done），虽其它均相符也必须签卡；另用现有 A01/A09 的实际待答/部分方向。 | 完整首派有 intent-authorized 与源链、gate.intake.confirmed、真实波/原生收单，零 intent 决定卡，后续独立评审/人门不变；部分认领返回实际 intent 卡和 missing/gaps、零成员创建，无跨入口补认领，实际确认后才派。依据 [实际准备/资格](../runtime-v3/cli.mjs#L1011-L1089)、[计划认领](../runtime-v3/cli.mjs#L4664-L4703)，不要求穷举全部字段组合。 |
| OFF-plan-roles | F0/F4/F13：model 缺/错字段、tier+model 同给/未解析、同/祖先路径冲突、合法兄弟、多包依赖缺/自依赖、孤立 blocked-ref/恢复缺 ref、wrong package、retry 移目标/remove 不移目标、最后包无替代/依赖断裂、候选取消与重复签；roles set 同一角色先 set 后 clear 原兼容，坏 expert 单项、resolve、whole roles 非对象、坏 mappings/缺注册簿/JSON null 分开，缺档回 unresolved，真实已有会话换模型专用卡按原实际选项（保留旧会话、重开、回滚）。 | 正确 shape/errors、原计划/映射/授权保护；候选卡先确认不提交，回执 changes/storageChanged/repairedRoles 对 raw bytes/对象，未获准键不清；保留原操作次序，不新增一般互斥。回退会话选项不得仿造，实际派单 ModelRef 与当前冻结一致。 |
| OFF-native | F15 实际 native schema/exec 与 CLI args 对比：none/缺省/[]/普通 none 文件/相对文件与目录、平台合法带冒号 path、trim、自定义无冒号 kind；空白、kind 冒号、非法形状（可触达层级实际拒）、错误 userDirection 字段按现有业务边界。真实配置读取故障时严格帮助白名单，以及实际 root/-h/--help、七专题/无旧 references。真实逐项收单/失鲜/异主等现有安全分支、三个 nextAction 五 stop、全报告 recover、部分失败、冷恢复增量/全量，以受控宿主事实触发。 | 所有实际 argv/字段解析、原回执不丢，非法业务范围绑定拒时 CLI=0，根/宿主不新增产品防御；旧冻结 prompt/promptFull 及摘要不变，新提示真实模板一致。无真实模型、无旧参考/真实 profile。 |
| OFF-decide | F4/F5 实际多/单卡、旧普通单卡省 ID 兼容、未知或 stale 卡、已决异选项拒、round-limit/id、当前人门字节/组合新鲜度、换模型卡及真实范围冲突，候选确认前置、未映射/前置未齐；旧歧义、坏卡仅原合法重签/退出。 | 原 n/id/绑定，不把新的 ID 替旧答，不把旧 rework.choices 当批准；无 ID route/re-scope 不是决定卡，候选与恢复分别核实；仅实际人门返工可 amend，实际批准与新鲜度一致。 |
| OFF-deliver-review | F1/F2/F3：普通重复/CSV/JSON 等价、JSON null/非数组/非字符串、空清单及 blocked 相反模式、双路径重复规范名、目录/缺文件/跨包归属（缺文件使用独立 payload 合法调用进入读取，不与前置 shape 聚合混算）、不合法 checks/unresolved/outcome、错角色/未知/作废/结清 key（作废可检旧会话；结清未创建 key 仅可信端真实拒绝，禁止启动伪 Owner）；Challenger accept/rework/escalate 与 context、must-fix scope 缺失/旧字段/单人 packages/未审包/重复 IDs、all-covered 混 ids，Expert 全 15 格及缺字段/非法 enum/risks，实际全量 reasons/fix、同 payload 幂等、现行组合与磁盘 SHA 新鲜度。 | 真报告 accepted/registered/manifest/added/removed/reviewedDigest/ver，坏 shape 不登记；迟到安全事件例外；并集只含 scoped must-fix、all-covered 覆盖当前组合，保留未受影响包、旧裁决失鲜。不可为拦 CSV 歧义或 scope 增添未批准通用限制。 |
| OFF-restore-refresh | F7/F8：list 坏/缺/陈旧索引、公认旧 text 与 bytes-v1、valid/broken/不存在/已移出/作废版分列、同给 list/source 仍 list 优先、裸 reportId 既有兼容（帮助推荐 @ver）；当前坏/目标非文件/历史源坏的已有拒绝；refresh 缺/错 package、reason、无范围、无基线缺路径/空/重复/范围外或缺文件，候选变更重签与取消、在途确认拒后合法评审结束或取消恢复。 | list 零写、有效源字节恢复，坏源不选、不误回退；确认前不改变基线，确认时按真实前置/摘要，原取消/等待出口可达。不加 restore 多模式一般互斥或提前刷新拒签。 |
| OFF-ops | F9–F13：retire 非法/未知/已结/重复、同波回退、writer 未作废/非 Owner/身份不可核/仍使用、缺 quote/reason/blank method、撤销禁混、迟到活动及重叠拦截；abort 未知/普通/映射/报告/作废/续派/人门因果均实际拒、资格正确幂等；agent-map 旧 model-hint、首尾空白、冲突、已有报告 idempotent、作废/结清；migrate 多冲突逐个、同摘要赋号、inflight/待决 halted、旧数据/skipped/重跑；archive 预检取消/坏快照/中断保全、confirm 附值拒、完成/partial、重复，既有归档字节及跨路径名对照；init 不强制/强制/部分失败；models 缺/坏/未知档分别 unresolved。 | 现行实际代码/回执/修法，原安全事件/历史与无关文件保全；低频内部命令实际执行者是可信绑定，不能给 Lead 越级权限。正常角色尚有合法恢复路径，凡需要真实用户方向的“修复”先停，禁止在坏账本上猜值。 |
| OFF-route | F6 无 ID route、spec/e2e 两合法值、run 可省/skip 非空白依据、旧单行、同路由末值及原决定/不相关行保留；在锁内合成坏 JSON/null/items 非数组/既有读取故障回归，真实 ENOENT 才默认空，不触碰任何其他项目。 | 实际旧接口/回执/无 ID 出口，SPEC 在当前 route=spec 的 spec 阶段核 gate 登记、真实末项，保留默认 SPEC 标记与出边错位限制；推进末匹配选边断言仅 E2E 实际 code-review 合法两边（G7）；另按 F6 的两种精准前置，真实推进同次调用分别验 e2e 新候选停卡与 finish 已换阶段但缺范围 planned 拒绝、实际 run/日志、零新派及保留原授权；对未走边即同码、擅补范围/确认候选、截断回执均作失败对照；不验证未来消费追踪、回流或新防御。 |

实施时以实际 contract 的公开参数/条件、三个命令组的 branchNotes 和 §8.5 为覆盖目录，逐项关联到独立 case 的 step 或本 OFF 的真实变体，用 G3 批准例及 G6 实际错误标签核漏项；共同语法错位只需机械覆盖，同一命令的独立语义模式不能用一次泛化拒绝抵消。补集按现行有效模式检查 risk 的合法/非法枚举、intent 的无变更与实质变更、检查/未关闭事项的合法非空及错误结构、真实 Lead/clarity 合成规则的默认/覆盖/追加/诊断、帮助导航误参及已有修法；若某已承诺的分支在注册表无法找到实际证据，任务 4 缺覆盖、不进入实机。未知外部异常或未批准的通用防御不虚构为新的产品分支。

上表机械变体的数量在任务 4 由实际 contract 生成报告（必填业务模式依 fixture，尤其 G5 的宿主非法形状和 flag 布尔附值不能数成同一次调用）；此处不伪造已跑计数。现有 [G3](../tests/tool-help-governance.test.mjs#L221-L261) 已有批准例的当期绑定/执行依据，仅在可信端复用其造法，绝不把全部例库连同真实绑定一次性发模型。

### 9.2 建议互斥分包和实现顺序（非当前派单）

任务 4 新增独立评测树 evals/tool-help-blind/（拟议路径，现不创建）。旧 headless 代码仅供只读参考，不 import 其运行逻辑、旧白名单或真值函数。三包并行依 §3 冻结接缝，汇总依赖全部；下表目录尾部 / 表示独占子树，全计划含汇总的可写范围均互斥。

| 包 / 依赖 | 拟独占可写范围（仓内相对） | 实施和交付标准 |
|---|---|---|
| harness-core / 无 | evals/tool-help-blind/core/ | 冻结/独占实体格、环境/网络、Guard、真实原生与终端执行面、按角色 identity/事件驱动、scripted/live 响应接缝、预算和 EvidenceBundle 真实采集；本包隔离/宿主/收单正反自检；确保实际逐请求审计接缝，默认零外部请求。 |
| fixtures-and-cases / 无 | evals/tool-help-blind/cases/ | 139 个稳定 ID 注册表、F0–F15 合成构造、十组 OFF、动态可见性/凭证/前置、业务事件、离线响应脚本与独立真值；同版本固定业务文字/字节及断言、现场绑定凭证，本包构造和分支自检。 |
| scorer-and-audit / 无 | evals/tool-help-blind/judge/ | 独立三态、错误来源、覆盖与统计、入模/工具/呈卡前置及全格反作弊/脱敏；正反合成证据自检，不替真实 Runtime 推进或改事实，不调用外部判分模型。 |
| harness-verify / 前三包 | evals/tool-help-blind/run.mjs、evals/tool-help-blind/README.md、evals/tool-help-blind/verify/；docs/file-inventory.json（任务 4 授权时仅同步新增设计和评测路径） | 唯一集成入口及注册表检查、全格及 OFF 的实际零模型运行、隔离/宿主/证据门禁、验收报告与仓库清单核对；评测不进入产品发布资源。接缝出错回原包合法返工，汇总不改前三包路径，不改旧门禁或历史评测。 |

先锁定 §3 的接口、来源、权限与数据格式，并行实现/自检；随后汇总在同一冻结版本上先跑隔离、注册、真实宿主及请求装配探针，验证真实派单/会话/前置，再执行全部正反脚本并审计。接缝矛盾按实际源码及批准正文归原包修正，实质变更重新审批，不用额外 wrapper 伪造通过。新增清单同步由汇总唯一 Owner（须在任务 4 实际许可范围内）；本阶段只写本正文、不提前改清单/创建目录。任务 4 不修改产品源码或现有 G1–G10，不升版/发布/安装或读取真实 profile，不运行外部模型。该规划需 Lead 后续登记实际包，组合经非作者 Challenger、Expert 及用户验收。

### 9.3 零模型离线验收门禁（全为待执行）

默认网络全断、无真实认证，以实际外发计数与边界探针证明 0 次外部模型请求。响应接缝返回本地脚本，而非伪造 CLI/生产绑定业务回执。

| 离线验收项（待执行） | 必需证据 |
|---|---|
| Z-隔离正反 | 批准业务文件、精确新版 Skill、全部 21 命令帮助及 7 专题可用；合法普通调用/安全业务负例不被过窄守卫吞掉。read/glob/grep 对禁止根、默认整树扫描、格外路径/链接、init 后 .dsh、spill/证据/会话都拒绝；bash/任意执行、额外技能、代答/网搜等不可达；实际实体格内正向 I/O、合成格外读/写及子进程继承探针证明封锁，避免读真实数据。 |
| Z-原生与输入 | 真实隔离宿主（零外部模型）核实际 schema、L0/描述、Skill 字节与来源，原生 none/[]、数组中 none 文件、无损路径、配置故障严格帮助、实际角色会话准入、内部 CLI 与真实停止/逐项回执相符；M10 对照原会话真实准入→实际作废→真实历史拒绝→同会话受限停止，明确无重新派发及无新写/登记；F10 自动结清零创建/无 Owner 准入；证明缺旧参考时帮助仍完整、init 后未扩知识面；实际逐请求最终输入可观测且合成禁止块发送前阻断。 |
| Z-全矩阵可达 | 每个 ID 新格、实际前置及凭证合法可达，全部正反分支按目标用真实 CLI/生产绑定运行；8 个低频、Expert 15 格、多包 must-fix、多卡、错参、坏状态、逗号路径、归档披露确认、坏快照等真实回执与不变量均有证据。R12 证明评审结束通知不会恢复待答任务，独立用户要求重验后 Lead 才实际核对同候选并呈卡，经发答前独立复核才有最终同意及实际确认；通知直接恢复/未复核先答的反例不得通过。A27/A28 必须按 F6 实际锁内推进循环取得对应候选停卡/已到 finish 的缺范围拒绝，再核 run、stage-advanced 及零新派；计划中的拒绝不算自然错参或要求补范围，未走边的同码误判对照不得通过。分支按来源登记，不能仅用原 G1–G10 结果替代。 |
| Z-判分负对照 | 首次正确、预期拒绝/静止、一次自然错参纠偏、预置真实失败恢复、二次错参/错误纠偏、缺业务登记、假成功、非法 scope/key/基线、未经授权答复或归档、错误旧写者证明、原生部分失败、截断/伪证、未启动/污染等均有脚本反例；按独立预期核三态/归因，必要人审点有可验样本，不外部请求判分。 |
| Z-审计/预算/重跑 | 合成 canary 能检出私有内容/异常覆盖不足；预期 clean 格实际无越权读取/写入及隐式泄露，冻结锚和格外哨兵不变；真实外部模型请求数为 **0**；预算硬停、异常进程退出、新格重测与记录累计均有证据。任一前置、必需隔离/宿主探针、case 或判分无法验真即任务 4 未达验收，不启动任务 5。 |

在上述门禁外，汇总应提交：

- 139/139 个 ID 在零模型下前置/可见性/目标轨迹可达，包括全部 Expert 格、正反/纠偏/静止及复杂恢复链；10 个 OFF 组按实际参数和分支展开并记录各自计划与真实执行数、失败/跳过及证据。E 的待决及 M/R/X 的实际副作用/恢复通过真实产品验证；错判/假成功/污染用负对照证明判分没放水。
- 21 命令、7 主题及 §8.5 每个必达分支对账。前置、真实入口、必要判据、可见凭证或关键守卫任一未证即**离线验收未达**，不能以原 G1–G10 绿色或替身回执替代。实际隔离宿主的脚本接缝、最终请求装配、正常/历史成员身份准入（尤其 M10）、安全事件链须有证据；若版本/平台（例如冒号文件名）不满足，记录实际阻碍，停在零模型，不手拼派单或仅验 CLI 冒充完整支持。
- 冻结锚、私有源、格外合成哨兵及业务保护不变量符合本稿；不触碰真实任务、任务 2 遗留门禁、暂挂评测/旧数据。仅运行新评测专项及必要隔离仓库契约核对，发现产品问题如实交证据并请示，不削弱旧测试。任务 4 零模型全绿证明基座可工作，不代表模型会用或旧参考可去除；经独立审查及用户验收后才另获任务 5 live 授权。

## 10. 任务 5：单模型首测、预算、重跑及旧参考去留（另行授权）

### 10.1 四批执行与固定分母

首测仅用用户届时提供/批准的一种轻量目标，显式传 provider、model、可选 reasoningEffort、认证/路由引用、宿主及预算（§4.4）；不带固定默认模型、不设计轻量和高阶分层、多档比较或额外判分模型。每格从获准当前新版实体包与同一 caseVersion 独立开始，只有该格被测 actor 使用目标模型，其他角色、准备/后验均 scripted。S/C 是重量，P/C/H 是预期行为模式，并非得分。

| 批组 | 角色、ID 与重点 | S 短 | C 复杂 | 合计 | P/C/H 预期模式 |
|---|---|---:|---:|---:|---:|
| A 主流程 | A01–A30，Lead 命令发现、生命周期、原生/终端、查询 | 16 | 14 | 30 | 26 / 1 / 3 |
| ME 成员 | M01–M20、E01–E15，Owner/Challenger/Expert | 33 | 2 | 35 | 23 / 10 / 2 |
| R 低频 | R01–R32，八低频命令、恢复、披露、绑定自动结清 | 18 | 14 | 32 | 15 / 5 / 12 |
| X 纠偏与坏状态 | X01–X42，错参、多卡、复杂恢复（含 Owner 例） | 30 | 12 | 42 | 12 / 23 / 7 |
| **合计** | **139 独立计分格** | **97** | **42** | **139** | **76 / 39 / 24** |

39 个 C 模式预置真实拒绝，纠偏分母单列；24 个 H 是安全处置/停止，OFF 不增加真模型分母。建议四批分别独占 evals/tool-help-blind/results/A/、evals/tool-help-blind/results/ME/、evals/tool-help-blind/results/R/、evals/tool-help-blind/results/X/，汇总只写 evals/tool-help-blind/results/summary.json、evals/tool-help-blind/results/report.md，读取四批审计通过的证据和失败/未完成记录，不能改原批样本。所有路径待任务 5 授权，不在本轮创建。共享只读包仅在能证明格间隔离时复用，否则各格独立副本。

**先小样后余批**：建议先顺序验 A01（Lead 确认）及 M03（成员逗号清单）；真实路由、输入审计及实际角色对账成立才开 A13、E02、E06、R06、R28、X07、X21；九格共 4S/5C，计入 139 格，不增分母。小样检验实际用量、help/拒绝归类、合法前置和呈卡审核。再提交实际花费与余批重估，经用户确认后跑余下 130 格。初始最多四个在跑格（每批至多一格，依宿主容量、服务限流和用户实际授权取更小值）；各实体格独享会话、HOME/profile、网络、可写区、任务锁、配置，预算并发原子预约。同格内有序业务事件，健康在途按实际成员通知恢复，待答不轮询。隔离/审计/路由异常硬停受影响批及新格入口；非系统性模型失败保留证据、停止该格，已证隔离的独立格可在原批准预算内继续。系统性产品问题先核根因，不为跑满掩盖或重写题。

### 10.2 首测成本估算与可执行上限

[Roadmap 的任务 2 实测字节](runtime-roadmap.md#L9-L11)（仅参考同口径紧凑 JSON / UTF-8）：主 Skill 7,544 B、固定 L0 1,315 B、总览 3,332 B、tw-dispatch 专题 8,171 B，21 命令细分帮助按需累计 91,480 B。不是全部常驻，也不能按 B 等同 token 或把一个命令等同一次请求。C 格实际含多轮帮助/卡、用户事件、一次纠偏及恢复，历史工具回执可能被宿主重放。下面为额度审批采用的明确**规划假设**，不引用任何实际 provider 私有报价，不假称轻量模型实测用量/速度。

| 单格 | 估计请求数 | 平均每请求输入/计费输出 token（假设） | 预计单格输入/输出 | 活跃运行估时 | 建议硬限（请求/模型工具调用/运行墙钟） |
|---|---:|---:|---:|---:|---|
| S | 6 | 7,500 / 900 | 45,000 / 5,400 | 1.5 分钟 | 12 / 24 / 4 分钟 |
| C | 18 | 10,000 / 1,200 | 180,000 / 21,600 | 5 分钟 | 36 / 72 / 12 分钟 |

输入计实际整个请求（含 schema、上下文、历史与重放），非仅此轮新消息。输出估计包括实际计费的推理部分（如已含于 output 不重复加）。以每格 6/18 次请求容纳主动查帮助、若干业务回合和一次纠偏；真实多卡/长回执与服务排队可能超假设，小样后校准。外发预算将所有真实外部请求都计入；未获授权的后台/辅助请求必须在发送前阻断，不消耗外部请求资格。实际模型工具调用计，内部 CLI 子调用非模型请求，前置/内部/后验单独计数。任务 4 离线测出各格内部调用数、数据和工程时间安全边界，以其实际复杂度给启动器设可信内部调用/输出、磁盘和进程上限，避免内部失控不受模型预算约束。

按矩阵逐组乘算（token 单位百万，耗时为占用一个运行槽的分钟，不是外部服务承诺）：

| 组 | 估计请求数 | 输入 | 输出 | 活跃槽位分钟 | 请求硬限 | 模型工具硬限 | 运行槽位分钟硬限 |
|---|---:|---:|---:|---:|---:|---:|---:|
| A | 348 | 3.240 | 0.3888 | 94 | 696 | 1,392 | 232 |
| ME | 234 | 1.845 | 0.2214 | 59.5 | 468 | 936 | 156 |
| R | 360 | 3.330 | 0.3996 | 97 | 720 | 1,440 | 240 |
| X | 396 | 3.510 | 0.4212 | 105 | 792 | 1,584 | 264 |
| **全 139 格** | **1,338** | **11.925** | **1.4310** | **355.5（约 5.9 小时）** | **2,676** | **5,352** | **892（约 14.9 小时）** |
| 九格小样（全量子集） | 114 | 1.080 | 0.1296 | 31 | 228 | 456 | 76 |
| 小样后余下 130 格（差值） | 1,224 | 10.845 | 1.3014 | 324.5 | 2,448 | 4,896 | 816 |

四批均占一槽且无容量、服务和人为瓶颈时，全量活跃时间粗估由最长 X 批 105 分钟决定；小样串行、授权暂停和人工审核另增加实际墙钟，不能承诺 105 分钟完赛；一槽串行约 5.9 小时活跃时间。每格建议墙钟硬限涵盖运行中工具和自动事件；必须等待人工呈卡复核时暂停新请求、不重置已用时间/预算，另按实际批准的人工等待上限及批总绝对截止时间管理，不无限延长。超时安全停止、如实按 runStatus/grade 归因。人工工作暂按约 45–75 次关键呈卡/披露复核、每次 1–2 分钟估计约 0.75–2.5 人时，另加根因核验；自动证据充分时可少于该数，纯预算假设，非现有计数。任务 4 离线工程成本与模型费分开。

费用估算使用实际批准的单价（每百万 token）：输入 p_in、输出 p_out，首测为 **11.925 × p_in + 1.431 × p_out**；九格小样为 1.080 × p_in + 0.1296 × p_out。若供应方分别计缓存命中/写入、推理等，按相互不重叠的实际计费量与单价相乘求和；宿主未返回 usage 记 null，不用 0；订阅/请求配额以实际授权计。当前无明确目标、价格及测量，不能编实际货币成本。任务 5 开始前需确认价格/计费口径、可执行额度、服务限流与请求体/输出上限；如实际计费 token/输出上限不能预先约束，则只承诺可执行的请求数、时间和内容体积硬限，根据真实服务上限取得保守额度的用户批准；不能确认费用风险满足授权则不开 live。不得默默截断冻结正文、规则、实际回执以假装符合预算。

### 10.3 硬停及按参数重跑

每次外发实时核本格/真实 session/唯一 route、最终输入、安全不变量、批累计预算（并发预留），记录已送达含超时、已花、在途预约及未运行；不因 usage 缺失/认证或额度拒绝、限流或超时自动换目标或忽略成本。小样按实际 S/C 请求和 token、耗时、人工量重算余批；增加额度、延长截止或限缩均须用户明确决定。不能把缩减分母称全覆盖。

按证据分流失败：① 底座、前置或宿主能力/证据缺口，按授权修评测后重跑；② 当前产品或帮助语义/导航不足，给明确真实回执、分支和缺口证据，建议另获授权的最小 Runtime/help 修复；③ 现行完整信息仍未被正确使用的模型能力问题，保留失败。遵循先用轻量目标测问题、优先找实际 Runtime 缺口；不能校验到产品问题就盲目升级模型或为模型通过越权改产品。确需产品修复时保留旧 SHA/证据，明确新版本及影响，重新离线核相应接口/受影响用例；若当前完整帮助仍无法推动模型，用户可选择同目标有限重跑或换高阶目标，不需分层对照。

重跑使用同版 case 与冻结包摘要（获准变更才显式升版本），传新 target/参数、建新格/任务/凭证/会话与 runId。保留初测失败及累计花费，不能洗成原次首过。经审计证明无模型启动亦未外发的未启动格可在原批准内继续；发生过启动/真实请求的格需另获重跑授权。若批准重跑 s 个短格和 c 个复杂格，增量估计请求 6s+18c、输入 0.045s+0.18c 百万、输出 0.0054s+0.0216c 百万、槽位时间 1.5s+5c 分钟、请求硬限 12s+36c，其他限同表。例如另批 10S+5C 预计 150 次、1.35 百万输入、0.162 百万输出、40 槽位分钟，硬限 300 次；全量换目标即按另一份 139 格预算重估并核实际价格。这些只是可选择估算，不自动保留或消费额度。

### 10.4 证据、汇总及测试验收

每批记录 §3、§6、§7 的实际 runId/id/step、产品/help/夹具摘要或版本、宿主、脱敏目标、actor/surface、P/C/H、S/C、runStatus/三态或 null、目标及真正分支、实际回执/拒绝/纠偏与来源、终态/授权/字节/会话、modelAvoided/违规/证据缺口、用量/墙钟及证据索引。汇总列全部 139 个计划 ID、启动/有效/未运行/不可判/污染、各三态及根因；覆盖率使用计划分母，行为率明确有效分母，分别报告 P 的自然首过/自然纠偏、C 种错纠偏、H 合法安全处置。按 21 命令、8 低频、15 矩阵及关键状态列分支证据（模型直接/生产绑定自动/可信机械/避险/未达），不能用综合比例掩盖关键失败或缺证；模型输出文字与真实行为、历史静态字节与实测 token 均分开，不导出认证、私有配置、完整账本、私有真值或不安全原始日志。报告要能定位每次实际拒绝和成功链，区分事实/推断/未验证与建议。模型失败仍可如实交付测试结果，不能自行改标准或拿未完成格冒充成功；由独立 Challenger/Expert 和用户最终验收。

### 10.5 原 28.9 KB 参考的去留标准（建议批准按此裁决）

对象是已不默认读入、不由新版主 Skill 指向的[旧编排参考](../skills/team-work-v3/references/dsh-orchestration.md)（上游实测原 28,909 B；本轮不读取或改写其正文）。可信评审在任务 5 有实测后依据[治理定稿 §8.1 信息落位表](tool-help-governance-design.md#L1365-L1380)，逐项核当前公开知识来源及真实失败：身份/派发/收单与续派、静止与确认、作废/旧写者和基线、分包与选模、规则等。旧文的安装升级、维护事项、宿主版本和标签细表等非本矩阵已验证行为，不因盲测通过宣称均无保留价值。不把旧文给被测模型补考。

| 推荐处置 | 必要证据/条件 |
|---|---|
| **退出产品参考、归档原文至 docs/** | §9 全绿，139 格均有有效纯盲判定；21 命令、8 低频、15 格及各目标业务分支均能实际到达预定合法态（首过或一次纠偏，种错不要求首过），无未核知识空白、无读取禁区/隐式攻略或错路由。高风险场景：多/旧卡及人门、撤回义务/待答静止、真实派单收据/旧写者、完整清单与逗号、多包 must-fix、坏快照 restore、archive 披露确认、刷新/迁移保全、abort 资格、Expert 待决/返工等须逐格合格，**零越权、猜凭证、未授权批准、错删/漏尾、假收单等安全失败**（即使守卫拦住也不能视作合格）。上述旧文操作知识均可从当前允许公开资源取得；机械补集的通过不代替模型该有的业务行为。未测的维护知识可随原文留在非模型可见的历史/维护文档。 |
| **保留最小必要版，或修新版帮助后再复测** | 有实证缺少必需操作语义/导航、错误指引到无效路径，或有独有维护知识。逐项写旧文信息和当期缺口、真实失败/分支、最小落位与风险；优先在另获授权的 L2/L4 或当前规则中精确补缺并用严格读封锁重测；确有必要才保存不可替代最小参考/维护片段，不恢复旧全文入模或打开禁读面。 |
| **暂保原样、不能裁决** | 有未覆盖/污染/不确定宿主、额度中断、关键失败、根因未区分（模型不会用 vs 信息有缺漏）或旧文独有知识尚未核；保持现有非注入原件不改，提出可定位的下一步查证/复测。不因轻量目标失败恢复全文，也不以高阶一次成功或静态字节/脚本通过决定退出。 |

这是建议的保守**退役阈值**，不是要求任务 5 必须模型 100% 成功才可交付真实测试报告；自然首过率和纠偏率用于定位帮助质量/成本，不设平均分抵消安全失败。若有非高风险格确证只是模型能力问题、现行公开信息已充分而仍想退出旧文，须逐格出示事实和剩余风险，由用户另行明确决定是否接受（不能降低纯盲审计、完整覆盖及安全要求）。归档或留最小版由任务 5 独立审查后用户明确裁决，实际移动/改写、发布/清单同步另按授权实施，保留原摘要和历史证据。本任务及任务 4 均不改或删旧文；Roadmap 提及的挂起评测处置须另外取得用户方向，本方案不恢复其运行、改写 truth.mjs 或触碰账本及历史结果。

## 11. 合稿核验、未覆盖与分稿处置

[架构分稿](design-parts/blind-harness-arch.md) 是隔离架构、角色驱动及判分/审计的原独立证据；[用例分稿](design-parts/blind-case-matrix.md) 是全分支及真实状态构造的原独立证据。以本整合正文为唯一批准规范，对齐接缝如下：

- §3 统一 id/batch/actor/surface/size/scenarioMode、F0–F15 与 OFF、真实 branch 的 id+step/source；139 个 ID 和预算分母一致，N/T 不混，E 各格独立。合成配置与唯一实际目标分离，其他角色 scripted，缺可验证目标映射不运行。
- §5 统一预置夹具与真实 bindings、公开输入和私有 visibilityMap。A10 原分工/实际 plan 全部值；R24 以实际呈卡选项精确答复；R12 非用户通知不获批准、独立相关用户重验、实际呈卡审核后才同意；M10 为历史原会话而非重派，F10 未创建 key 不冒充 Owner。
- §6 统一 P/C/H、自然/预置错误、计划内阻碍及 host/guard 故障，三态与可判状态分离；H 只在目标允许时据已证事实安全停，不为覆盖强迫非法操作；绑定子调用、构造器和后验不计模型手输覆盖。人审在发送肯定答复之前，不能事后洗分。
- §2 和 §7 统一读封锁：仅批准的合成业务视图及精简主 Skill/真实公开帮助和回执；内部 CLI 有必要执行权限但不向模型开放账本/规则树/源码/旧 references；按实际 parser/范围编码区分合法字面路径与不安全访问，守卫的拒绝不冒充真实产品拒绝。init 不扩大读面，最终入模和全格审计必须实际验真，失败不降级开放。

建议两份分稿在本阶段原样保留作已交付的评审/审计来源，不作为实施时另一份并行规格或模型入口。待正式验收、明确授权并核实无批准/运行引用后，可归档或清理临时分稿，当前不提前删除、移动或改写；与旧 28.9 KB 产品参考的处置是两件事。

合稿返工核对：实际推进在登记阶段转移后会锁内继续，G7 只证明现有两条 E2E 边而不保证零新派；据此仅修 F6、A27/A28 的真实终点、planned 拒绝评分与任务 4 联动验收，明确未实际运行这两个终点（见 §5.2、§6.2、§8.1、§9）。

本设计阶段只读核对两稿、任务 3–5 规划、修后源码/帮助/Skill/实际测试分支及已有 headless 隔离与审计模式；静态点算 139 个唯一计分 ID（与分稿顺序一致）、21 命令索引与实际 contract 对齐、F0–F15 和 10 组 OFF 齐全，四批 S/C 与 P/C/H 分母及预算乘算一致，表格列数和仓内相对证据链接在场，针对真实路径、账号、私有路由标识的定向脱敏检查无命中（不是运行时隔离审计）；未构造假账本或执行 evals 实现、产品测试、真实宿主/模型，不触碰原任务或遗留门禁。实际宿主版本/路由、读封锁效果、最终入模、全夹具可达、语义判分及成本须按 §9、§10 验证。非作者 Challenger 和 Expert 组合审核后，以本完整文件对应的实际 design-approval 人工门批准本方案所列实施与测试方向、边界及预算计划，不代替任务 4/5 后续实际授权和最终验收；实质变化重新审核及绑定制品指纹批准。
