# 工具校验修复与逐层帮助治理设计（人工批准稿）

> **阶段：design，第 3 轮按用户人工门返工收缩后的完整批准稿。** 本文覆盖当前验收合同，现状与拟实施接口明确分开；此前的未获批准深入设计不再作为实施依据。批准本文件后由后续任务实施，不代表修复或盲测已经通过。

## 1. 本次请批准什么

**推荐批准“只修已确认的真实缺陷，保留防死门必修出口，从头重写帮助并做机械一致性验证”的方案。** 当前错参被静默吞掉、恢复查询意外写盘、历史制品/决定丢失、模型对象用法与实际校验不一致，均有源码或原实机证据。用户本轮明确：route 尚未完整规划，不做深入实现和过多推测；一般异常防御只在已证会造成无合法退出/恢复的死门时才新增必修。既有校验、授权、静止等待、写者保护及恢复边全部保留，不把豁免误作删掉安全存量。

| 本次批准的核心变化 | 用户、Lead、成员和现有调用的影响 |
|---|---|
| 6 项 P0、5 项 P1、6 项 P2（P2-17 分两个子修） | 全 21 个业务命令的真实选项位校验；restore 查询不落盘且坏版本单列、默认不误恢复旧版；archive 在破坏性清理前明确披露；交付完整清单不吞末项；区分角色坏值落盘和选模语义变化；新 gap ID 唯一、答复成对。仅按 §3 实际修法及合法恢复出口修改。 |
| 仅两个新 CLI 旗标和一个原生兼容形状 | deliver 新增 `--paths-json`（带逗号文件名用 JSON 完整数组，旧重复/CSV 仍可用）；archive 新增无值布尔 `--confirm`（裸调用变只读披露，真实用户同意后执行原归档）；tw-dispatch 的 `writables` 新支持字面 `"none"`，省略/[] 仍沿用。route 参数保持原样。不新增工具、角色、审批机制或状态机。 |
| 最小路由及纠偏修复 | route 只修 skip 空白依据、锁内读取失败误作空记录、同路由旧决定被删除：沿原 decisions.items 追加普通记录，gate/推进用同一末匹配读取当前决定；不设计消费追踪、回流、专用替换或新状态拒绝。refresh 保留可准备、在途不能确认的既有行为和取消/结束/重验出口，仅纠正帮助与 fix。错误回执指出具体错项、合法模板与真实恢复，不回显整段原话/配置。 |
| 从头重建 L0–L4 | L0 常驻分工及既有安全底线；L1 总览发现 21 命令和 7 专题；L2 参数、分支、示例、回执与恢复；L3 精简 Skill、现有 Lead/clarity 真实规则及适用短提示；L4 当前错误指向可做动作。总览移出 Lead 总纲至 `tw help lead`，派发专题不再携带旧参考整文；冻结旧派单正文和摘要原字节保留（§4–7、§9）。 |
| 任务 2 三波实施 | 波1 修已证 BUG/必需合法恢复并拆共用 help 模块；波2 四包互斥编写 8+2+11 个命令与 DSH/主题/主 Skill；波3 验 parser/help/example/原生回执及冻结派单一致性、打包和全量回归。路线图 8+2+10 少一个业务命令，按源码 21 项，不用 help 补数。 |

**改动依据。** [治理路线图](tool-help-governance-roadmap.md) 的 20 项清单、[Runtime 契约](../AGENTS.md)、[既有提示批准方案](prompt-injection-optimization-plan.md)与当前源码；两份修订后正式交付分稿加合稿独立核验（§2、§8、§10）。第一轮实际只读验证 21/21 单命令双入口结构相同、7/7 主题可读，总览紧凑 JSON 13,248 B、派发专题内旧参考正文 28,909 B。历史实机 S1 模型形状拒绝及 S2/S3 成本分化仅是旧证据，不是本轮重跑或新帮助收益。旧参考只用于核验冲突，不从 28.9 KB 参考正文拼贴新文案。

**代价及兼容。** 曾被静默忽略的非法选项以后按真实 parser 拒绝；不普遍收紧既有业务 JSON 默认、合法旧模式或宿主根选择。归档原裸删脚本须先披露、用户同意后用无值确认旗；预检无新的指纹/待决账本，不机械增拦在途或普通异常，Lead 仍须核实真实停止/适宜归档，既有归档失败保护保持。route 原输入/回执形状不变，追加后同路由多行由新 gate/推进取最后；旧单行兼容，旧版取首匹配，不能承诺含新历史多行任务安全降级写/推进。旧帮助 JSON 的大段正文及重复字段收缩，外部消费者/旧 Skill 同版本更新（§9.1）。新增共用语法、内容数据与隔离例库的维护成本可望换来较少漂移；不另建权限验证、第二套 schema、后台帮助、完整路由历史模型或补救设施。

**范围和明确不做。** §3.4 单列真 BUG、防死门及暂缓项；只新增与已证误参/误写/能力失配直接相关的最小校验，以及经证明确实无合法退出的恢复保护。一般性异常拦截不扩充；已有功能和合法恢复不删、不弱化。route 的消费/回流/外部 Provider 等尚未完整规划，留后续独立批准；P3 非阻塞项只记录。旧 references 原件保留至任务5根据纯盲测再决定去留。本轮只写设计文档，不改 runtime-v3/、dsh/、skills/、team-work/、历史批准方案、独立 skills/clarity/ 或历史评测；不发版安装、不实施、不跑盲测。

**尚未验证。** 真 BUG 的修后行为、实际 DSH 对原生 literal union 的 schema 支持、回归、帮助预算及真模型纠错均未在本轮验证。任务2做确定性真实入口、必要隔离宿主和已有保护回归；任务3/4另行设计、实现并零模型验盲测底座，任务5才执行真模型。不能以未运行分支、旧文兜底或静态 B 数冒称模型通过率/成本收益。

**阅读顺序。** §2 改前完整有效接口；§3 逐项修法、兼容、验证及裁剪；§4–7 修后目标文案、逐条四问与例库；§8 独立冲突台账；§9 唯一模块接口、三波路径及 G1–G10；§10 证据、未验证与分稿处置。人工批准绑定本文，分稿仅作证据，不是并行批准合同。


证据定位（以下链接行号均为当前源码行号，不是未来文件）：C = [CLI](../runtime-v3/cli.mjs)，S = [Store](../runtime-v3/store.mjs)，I = [Intake](../runtime-v3/intake.mjs)，M = [DSH 模型映射](../runtime-v3/dsh-map.mjs)，D = [原生派发](../dsh/tw-dispatch.js)，T = [原生 CLI](../dsh/tw-tool.js)，G = [意图值语义](../runtime-v3/domain/intent-contract.mjs)，F = [阶段门禁](../runtime-v3/gate.mjs)，W = [默认工作流](../workflow/definitions/engineering.json)，P = [默认策略](../team-work/policies/default.json)，B = [终端入口](../bin/tw.mjs)，DS = [设置/系统提示](../dsh/settings.js)。用 C:行号 等简记交叉证据。

## 2. 改前接口事实：21 个命令及原生工具的全量参数

### 2.1 通用解析与形状，勿将偶然接受当作公开能力

- 实际命令集合由 C:5611–5635 和 C:6802–6858 交叉核对：21 个业务命令，不含 `help` 自身。当前帮助语法定义已有 21 项，实际强校验白名单 C:80–135 只有 open、intent、deliver、review、plan、refresh-artifacts、decide、restore、dispatch-abort、release-writer 共 10 项；其余 11 项缺同级检查。缺校验不表示其他旗标有语义。没有有效位置参数；旗标形式为 `--参数 值`，布尔为独立开关（不传 true/false），无 `--x=y`、短旗标业务别名。open/intent 固定二元对，其他命令通用读取会忽略游离 token、覆盖重复单值；collectFlags、collectList、collectWritable 又扫描整组 token，可能把值误判为另一旗标。证据 C:23–39、78–135、6730–6884。修复详见 P0-3。
- 表中 **必** = 业务必传，**选** = 可省，**重复** = 可多次且取全部；除明示重复者及帮助自身外，设计上单值只出现一次（现状非白名单中的重复可能被吞；不是兼容承诺）。所有 JSON 参数均为一个字符串 token，原生 tw 外层仍是字符串数组；无自动读 JSON 文件、无参数对象透传。所有涉及任务的命令除 open 的 `--name` 外用 `--task`（必），匹配 S:12–29 的 `^[a-z0-9][a-z0-9-]{0,63}$`；初始字符须字母或数字，长度 1–64。共同拒绝 TASK_NAME_INVALID、TASK_NOT_FOUND、STATE_CORRUPT 等；只读加载不自愈落盘，写命令的锁内修复例外（S:275–367）。
- 终端另有全局 `--project-root <目录>`（选，B:5–8），优先于环境变量 `TW_PROJECT_ROOT`，再缺省当前目录；现状按首次 token 搜索剥离而非选项位，未拒重复、空值等。本轮仅盘点这一真实选择机制；除统一业务选项位必要的解析外，不改变根选择的宿主/终端语义或新增根限制（差异 C31）。终端一律打印 JSON，`--json` 不是全局开关；只有 dispatch-plan 用它去掉 human 数组。B:10–17 根据 `ok:false` 设置非零退出码；成员成功回执不一定有 ok。原生不应据进程退出或平台消息替代报告登记。
- 精确帮助入口（C:5636–5791、6740–6754）：`tw help` / `tw -h` / `tw --help` / `tw help -h|--help` 为总览（最后一种 CLI 识别，但不在原生配置故障降级白名单）；`tw help <21命令>`、`tw <命令> -h|--help`；主题 `tw help tw-dispatch`、`tw help lead` / `tw help lead decision|dispatch|progress`、`tw help clarity public|review`。clarity 裸主题非法。合法业务旗标与选项位帮助混用且结构不歧义时 CLI 也返回帮助；非文本值位、非法结构混用拒 USAGE。字面值为 -h/--help 的既有自由文本/相对路径字段集合（C:5640–5644）：raw-requirement、answer、answer-gap、agent、objective、summary、reason、quote、note、basis、method、constraint、exclusion、scope-note、acceptance、add-constraint、add-exclusion、path、paths；这些在纯业务值位不触发帮助。原生降级严格只认总览单 token、两 token 单命令帮助、精确主题和三 token 的已知子主题，见 T:72–92 与 C:5648–5661。帮助不读取任务状态、不签卡不写盘；总览/lead 按需读规则，clarity 读包内真实规范，tw-dispatch 目前读整篇旧参考（P1-7）。

### 2.2 生命周期命令（8 项）

| 命令及用途 | 现状有效参数（除表内说明，均单值） | 约束、默认值、回执与边界 | 源码定位 |
|---|---|---|---|
| 1 open：开任务/准备意图，写 | 必：name、objective；选：entry、risk、raw-requirement、replace、user-direction、expert-review；重复：gap、expert-stage。 | name 须合法且活动任务名不重；objective 必真值（当前空白非空字符串仍可能通过，推荐非空白）。entry 指实际 workflow 阶段：缺省 research + 完整 workflow；显式 entry（包括 research）= through-stage 仅此阶段验收。risk=normal/high/critical，默认 normal；只影响 owner 档位解析，不自动覆盖已固化模型。raw-requirement 缺省空串，首推确认前必有完整非空白原文。replace 缺省各槽空；gap 默认 []；expert 无覆盖回策略；新任务语义版本 1、intakeVersion 2。constraint/exclusion/scope-note/acceptance 虽识别但非有效入参，新任务明确拒旧追加语法。返回 status:preparing / next:dispatch 与 roles、必要角色 unresolved，不在 open 签第一张确认卡。 | [C:2068–2127](../runtime-v3/cli.mjs#L2068-L2127)；[S:85–137](../runtime-v3/store.mjs#L85-L137)；[C:665–695](../runtime-v3/cli.mjs#L665-L695) |
| 2 intent：修订意图，写/无变可幂等 | 必：task；选：objective、risk、raw-requirement、replace、answer-gap、answer、user-direction、expert-review；重复：add-gap、expert-stage；**仅历史旧语义**重复：add-constraint、add-exclusion、acceptance、scope-note。 | 省略字段保留。objective/risk 真值才改，raw-requirement 非空白才改；risk 同 open。新语义整槽 replace，旧任务只追加且去重，不互混、不自动迁移。add-gap 追加，answer-gap 选定 ID + 非空白 answer；现状仅 answer 会忽略（P0-6）。旧任务答复 trim，新任务保留原字面。expert 设置仅有意图保护的任务、在途 Expert 不得改。新语义实质合同变更守卫：不得已完成/在途/旧写者未核实/使现有有效制品失归属；生效后重审/重裁，即使字节相同。首卡前准备回执；已明确覆盖且无待答可直接登记，否则签/重签确认卡。 | [C:4099–4239](../runtime-v3/cli.mjs#L4099-L4239)；[C:962–986](../runtime-v3/cli.mjs#L962-L986) |
| 3 roles：查/改任务角色模型 | 必 task；重复 set、clear；选布尔 resolve；选 user-direction。set 为 role=provider/modelName[@effort] 或 role=tier:junior\|senior\|expert[@effort]；clear=owner\|challenger\|expert。 | 不带写设置只读，返回 roles、details、effortState、tierProvenance、unresolved、warnings、最近 5 条变更；正常 clear 删除键而非自动回落，resolve 按策略与本次快照重解析全部三个角色；但现先过滤坏角色、仅有规范化语义差异才落盘，单清无效角色或重解析仍为相同有效集合可能未清坏值；若同时有其他实际变化又会用规范化对象整体覆盖、无意删未指定坏角色；当前按 set→clear→resolve 顺序允许混用，最后 resolve 会覆盖前两者（P0-5）。同角色多次值现仍按 set 后 clear 的既有次序处理，本次不额外加一般性冲突守卫。set 的字符串以首 / 分隔 provider，最后 @ 分隔 effort；模型字段规范见 2.5。有已有会话的角色变更，下次续派按专用卡处置；任务原包级 model 不自动随 roles 变。需要的 owner/challenger 必须解析；Expert 按当前/前向可达阶段是否需要而定。坏注册簿读失败 ROLES_CORRUPT、写 AGENTS_STATE_CORRUPT。 | [C:4804–4931](../runtime-v3/cli.mjs#L4804-L4931)；[C:711–791](../runtime-v3/cli.mjs#L711-L791) |
| 4 plan：登记包计划或准备恢复卡，写 | 必 task；正常模式必 packages；恢复模式必 resolve-blocked + blocked-ref，选 packages（候选完整计划）；两模式均选 user-direction。 | packages 非空 JSON 对象数组，验收详见 2.5；不改同内容且无新授权证据时 changed:false、无计划事件、无受阻解除，带新的有效原话仍可能记准备/授权事实（不是普遍零写）。已在途禁止正常重拆，待决窗口有意图卡、轮次卡、部分可对齐合同卡、受阻静止等例外；完成的新任务拒。恢复只准备一个目标、锁定有效 blocked 版本，确认前不提交候选、不解除受阻，可能先需候选意图卡；细节 2.5。 | [C:4461–4796](../runtime-v3/cli.mjs#L4461-L4796) |
| 5 dispatch-plan：推进通道，写 | 必 task；重复 writable；选布尔 json；选 user-direction；内部 managed-by=dsh-dispatch（当前任意字符串可进入标记，只有此值具有受控首派语义）。 | writable=项目相对路径:kind（最后一个冒号为分隔，kind 不能表达带冒号值）或单独 none；未传沿已准备/批准范围，单 Owner 首派没有范围必须声明（可 none）；后续实际派单可缩范围，扩展须核对完整授权，已有批准上界不会因本次 none 自动撤销。多包用 plan 中的 writable，其他波与静止/在途不会因随带 writable 自动扩权（不能将此参数当普遍计划修改入口）。userDirection 别名 writable 只对应当阶段单 Owner 字段；不认领此入口未写的意图/包字段。默认有 human 的 JSON，json=true 去人读附加。内部锁内推进多个纯过渡直至波或 stop；stop:null 才有新 waves；stop=awaiting-user/wait-inflight/completed/blocked/archived；含冻结 prompt、promptDigest、promptFull 等、modelRef、key、waveId、writerSafety。无插件终端由调用者投递登记；DSH 用原生派发。已完成/归档幂等，不再开波。 | [C:5040–5175](../runtime-v3/cli.mjs#L5040-L5175)；[C:2555–2625](../runtime-v3/cli.mjs#L2555-L2625)；[C:5200–5293](../runtime-v3/cli.mjs#L5200-L5293) |
| 6 run：只读状态 | 必 task；没有其他有效业务参数（旧 writable 明确拒）。 | 不签卡/不作废/不落盘/不推进，按已登记事实推导 next、transition、在途、待决/失效列表、blockedPackages、journalSeq；未签卡只指路；归档返回摘要，无任务则拒。状态与真实宿主活动不同，不能靠轮询完成。 | [C:2151–2226](../runtime-v3/cli.mjs#L2151-L2226)；[C:6813–6820](../runtime-v3/cli.mjs#L6813-L6820) |
| 7 decide：消费用户答复，写 | 必 task、choice（实际原序号，当前 Number 转换后与 choices[].n 严格相等）；按条件必 decision-id；选 note；仅实际人门返工可带 user-direction（须含 amend）。 | 多卡、单张 intake、artifact-refresh、package-recovery、round-limit 均必须 ID；仅可核验的普通单张历史卡可省，始终推荐原 ID。拒错误序号、失效/矛盾/缺结构卡及前置未满足；不能拿新 ID 消费旧回答；同 ID 同选项重放不重复写。实际人工门 rework + 实际卡 ID 才可 amend，详见 2.5；note 非权限。人工门核摘要/评审链、前置及磁盘原始字节；变则重签或恢复；迁移、恢复、刷新、技术/额度/换模型各卡使用原选项。成功 next:run 是查状态指引，不是推进。 | [C:3211–3474](../runtime-v3/cli.mjs#L3211-L3474)；[C:4202–4213](../runtime-v3/cli.mjs#L4202-L4213) |
| 8 route：登记显式路由，写 | 必 task、route=spec\|e2e、decision=run\|skip；skip 必 basis=<依据>，run 可省。 | 不会调用外部 SPEC 系统或跑 E2E；只写 route 决定（当前 !basis 检查，纯空白可过、无幂等、旧同 route 行被滤掉，P2-17；旧参数与显式调用职责不新增模式）。现返回 next:run；真正推进仍 dispatch，门禁按阶段定义和路由记录判定。 | [C:4080–4094](../runtime-v3/cli.mjs#L4080-L4094)；[C:2653–2674](../runtime-v3/cli.mjs#L2653-L2674)；[F:197–221](../runtime-v3/gate.mjs#L197-L221) |

### 2.3 成员（2 项）

| 命令 | 现状所有有效参数 | 约束、默认、回执 | 证据 |
|---|---|---|---|
| 9 deliver | 必 task、key、outcome=delivered\|blocked、summary（非空白）；重复 paths；选 checks(JSON)、unresolved(JSON)。 | key 是本人有效 Owner 派单；无默认 outcome/summary。paths 缺省 []，完整清单（非增量）；现按重复旗标收集，任一值再无条件按逗号切分、trim、过滤空段；单旗标空格多值丢尾部。checks 默认 []、unresolved 默认 []。详见下节 2.5。无合法范围的纯调查可 delivered 空清单；有范围则至少一文件；blocked 空清单且保留旧有效制品。稳定读所有文件原始字节、校验归属，在锁内提交报告版本与快照；同 key payload+所有字节相同幂等；不同可 ver+1，未作废旧 key 并非一律拒。成功凭据 accepted:true、reportId、ver、registered[{path,digest}]、manifest；有实际变化时 added/removed（可省）；幂等 idempotent:true；blocked 有 accepted:true 且 manifest 空（非移出）。拒 INTAKE_REJECTED/reasons，过时作废/已结清 key 亦拒（迟到活动可留安全日志）。 | [C:137–141,6848–6853](../runtime-v3/cli.mjs#L137-L141)；[I:243–355](../runtime-v3/intake.mjs#L243-L355)；[I:380–476](../runtime-v3/intake.mjs#L380-L476) |
| 10 review | 必 task、key、recommendation=accept\|rework\|escalate、summary 非空白；选 findings JSON（默认 []），Expert 必 verdict JSON（无默认，Challenger 不应传，现状 null 等同无）。 | key 必对应 Challenger 或 Expert 派单；作废/结清 key 拒。冻结被审基线、当前已交付有效包集合、磁盘 bytes 校验。返工 must-fix/scope、Expert 双结论规则见 2.5；只有实际返工义务的 scope 并集才选择性重派。成功 accepted:true、reportId、ver、reviewedDigest；相同 payload 幂等标 idempotent；改变 ver+1；并非成功即独立审查已判 accept，更不能由 Lead 重写技术结论。拒 INTAKE_REJECTED，reasons 全量聚合。 | [C:143–148,6854–6858](../runtime-v3/cli.mjs#L143-L148)；[I:496–669](../runtime-v3/intake.mjs#L496-L669)；[I:671–733](../runtime-v3/intake.mjs#L671-L733) |

### 2.4 查询、恢复与低频运维（11 项）

| 命令 | 现状所有有效参数 | 约束、默认、回执 | 证据 |
|---|---|---|---|
| 11 gate（只读） | 必 task，无其他。 | 以当前阶段已登记产物、真实字节、组合独立评审、所需裁决、路由和人门判断 blockers；不签门、不推进。任务不存在或事实损坏拒。 | [C:4254–4290](../runtime-v3/cli.mjs#L4254-L4290)；[F:197–228](../runtime-v3/gate.mjs#L197-L228) |
| 12 models（只读） | 无业务参数（不需要 task）。 | 读本次配置快照，输出 source、entryId、profile、tiers 三档 pool/首候选/来源与 warnings；缺/坏返回 unresolved，不猜。原生快照读取抛错时不是帮助降级，返回 TW_DSH_CONFIG_UNRESOLVED。 | [C:5381–5393](../runtime-v3/cli.mjs#L5381-L5393)；[M:128–185](../runtime-v3/dsh-map.mjs#L128-L185)；[T:71–92](../dsh/tw-tool.js#L71-L92) |
| 13 init（写，不开任务） | 选布尔 force（默认 false）。 | 装载 .dsh/skills/ 下 team-work-v3、clarity-writing、clarity-review、clarity-guidance/output-standard.md 四目标；逐项已有默认 skipped，force 覆盖四目标而非清空整个技能根；先验证源/暂存/替换，失败回滚、回滚失败保留备份。独立同步用户公共规则目录：缺补齐、上版未改静默更新、用户改过保留并写 .default.md，force 不覆盖用户规则。返回 ok:true 可能有各项 unavailable/skipped，不能据 ok 判完整同版；rules 独立结果。配置仍由宿主管。当前 force 判全 argv.includes，错参 false 也覆盖，P0-3。 | [C:5395–5509](../runtime-v3/cli.mjs#L5395-L5509)；[C:5510–5604](../runtime-v3/cli.mjs#L5510-L5604)；[C:6846](../runtime-v3/cli.mjs#L6846) |
| 14 restore（list 应只读，其他写文件） | 必 task、path；选布尔 list，选 source（文档互斥，当前并给时 list 胜）；缺两者默认恢复。 | path 按登记相对路径全等，不扫描目录。list 的 versions 候选从未作废 delivered journal 版本取，没候选才旧报告/索引回退；当前基线取本阶段各包有效完整清单；坏快照现也入 versions 并标 snapshotBroken/error；loadTask(repair:true) 过早执行，可能落索引。source=reportId@ver（list 提取）也实际支持裸 reportId 取首匹配；显式历史恢复只覆盖工作区文件、不变报告；默认无当前清单拒，但找不到当前候选会回退候选首（P0-1）。快照可 bytes-v1 base64+SHA 或旧 content+旧摘要；写前路径/符号链接、目标文件类型、摘要核验。回执 restored、source 或 fromReport、digest、可能 baselineMismatch / versions。已归档不可用 restore。 | [C:3482–3634](../runtime-v3/cli.mjs#L3482-L3634)；[S:345–360](../runtime-v3/store.mjs#L345-L360) |
| 15 refresh-artifacts（准备卡，非直接改基线） | 必 task、reason（非空白）；多包必 package（单 Owner 禁传）；选 paths-json（JSON 字符串数组）。 | 无有效基线时 paths-json 必传，否则缺省取本包当前完整清单；绝不猜扫描结果。列表必须非空、路径合法唯一、处于已批准范围、可稳定读取。已批准范围为空拒；旧任务绑定可核验范围、新任务完整当前确认须一致。相同候选重复签卡幂等，不同候选作废同包旧卡。签发 artifact-refresh facts/choices，待用户按 ID 决定，确认前不变制品。评审在途现仍可签但 readiness block，decide 拒确认，P2-16；确认时重验授权、基线版本、文件字节、前置、在途，单 journal 提交刷新报告与旧批准失效；非 Owner 轮。 | [C:3641–3764](../runtime-v3/cli.mjs#L3641-L3764)；[C:2862–2881](../runtime-v3/cli.mjs#L2862-L2881)；[C:2933–3005](../runtime-v3/cli.mjs#L2933-L3005) |
| 16 retire（作废未结波） | 必 task、wave（wv+十进制数字，实际必须存在）、reason 非空白。 | 先全部 key 投递锁（字典序）再 task.lock，锁内重验；整波作废且保留历史/映射/磁盘文件，受影响包回退上一未作废有效清单；相同作废幂等；全已交付/结清波拒 RETIRE_SETTLED_WAVE，未知波 RETIRE_UNKNOWN_WAVE，波集合变化 RETIRE_RETRY。返回 supersededKeys 与 writerSafety；物理停写须另核实，作废不是停写证明。 | [C:3839–3875](../runtime-v3/cli.mjs#L3839-L3875) |
| 17 release-writer（解除或撤销核实记录） | 必 task、key、reason 非空白。解除必 quote 非空白，选 method 非空白（缺省“人工核实停写”）；撤销选布尔 revoke=true，且禁止 quote/method。 | key 对应已作废的 Owner 派单，冻结 writable 可验证，能核验 sessionId，注册簿完好；解除时不能复用在其他未结派单；撤销在此前无有效解除时可幂等。先派单锁后任务锁。重复相同解除证据幂等；迟到活动/报告/撤销恢复拦截，原会话不可再作为安全新续派目标。返回 key/sessionId/idempotent/callerReported 或 revoked；不是物理撤权证明。RELEASE_EVIDENCE_INCOMPLETE 当前统一 fix 同时指 quote，撤销错误指引见 P2-17。 | [C:5324–5379](../runtime-v3/cli.mjs#L5324-L5379)；[C:533–579](../runtime-v3/cli.mjs#L533-L579) |
| 18 dispatch-abort（绑定层内部未启动结清） | 必 task、key；选 code、reason。 | reason 默认创建前预检失败未启动；code 文本无枚举校验（宿主调用前有白名单，CLI 本身不验证宿主事实）。仅 managedBy=dsh-dispatch 首派、无续派/人门返工因果、无报告、无映射、未作废、注册簿可验证。幂等返回 aborted:true/idempotent；其余 ABORT_KEY_UNKNOWN/REPORTED/MAPPED/NOT_ELIGIBLE、DISPATCH_SUPERSEDED 等。绑定先持派单锁，本命令仅拿任务锁；不是 Lead 通用回收未知旧会话入口。 | [C:5297–5321](../runtime-v3/cli.mjs#L5297-L5321)；[D:470–475](../dsh/tw-dispatch.js#L470-L475) |
| 19 migrate（写历史迁移） | 必 task，无其他。 | 当前最近 stage-advanced 后无 waveId 的派单分组追加 wave-assigned；异 digest 冲突签卡按实际 ID 决定，解决后重跑；赋号可处理在途，旧摘要协议转换须静止（无重复损坏卡、未决、在途）。转换验证旧事件路径并集/索引/最新清单三源与旧快照和磁盘字节一致；补 bytes-v1 快照、写 protocol-migrated，旧快照/报告/日志行保留，更新派生索引。返回 assignedWaves/projectionBefore/After/equivalent/protocolMigration.{migrated,skipped,unchanged,halted?}，ok:true 也可能 halted 或有 skipped、待决卡；不能一概称已迁完。 | [C:3884–4078](../runtime-v3/cli.mjs#L3884-L4078) |
| 20 archive（写归档、破坏性） | 必 task，无其他现行参数。 | 已归档且活动任务不存在幂等；活动任务完成/未完成分别归 completed/partial（用户停止事件 partial 亦为 partial）。验证有效基线、快照、目标路径；构建临时归档→验证字节→发布→只读→递归删除活动任务；保留有效产物副本、简化 manifest(含评审概要)、decisions、journal-summary；删除活动 reports、snapshots、运行状态，不能再 restore；工作区文件原位保留。现用户确认只有文字纪律，调用不带预检/确认参数也会删除。冲突/中断保护 ARCHIVE_INCOMPLETE，坏摘要 STATE_CORRUPT 等。P0-2 定修。 | [C:4373–4455](../runtime-v3/cli.mjs#L4373-L4455)；[C:6879–6890](../runtime-v3/cli.mjs#L6879-L6890) |
| 21 agent-map（绑定/终端登记） | 必 task、key、agent（准确非空且无首尾空白的 sessionId）。 | 已废弃 model-hint 明确拒，不能再传。任务锁内检查 key、状态、原映射、会话重建/续派身份、旧写者安全，写 mappings 不改 roles；同 key 同 agent 幂等；不同 ID 拒 AGENT_MAP_CONFLICT；已报告 ok:true/status:reported 不新增；作废/结清拒；坏账本 AGENTS_STATE_CORRUPT 不重建。返回 status/agentId/idempotent，映射不代表收单。 | [C:4937–4994](../runtime-v3/cli.mjs#L4937-L4994) |

### 2.5 JSON 子形状、默认与运行时条件（与三张表合读）

**工作流与可写形状**。内置 W:11–20 十阶段及 outputs（阶段到 kind，不是 kind 字符串硬枚举）：research→research-report；design→design；design-review→design-review；spec→spec；spec-review→spec-review；implementation→source；test→test-code/test-result/test-scope（各为独立 kind）；code-review→code-review；e2e→e2e-result；finish→delivery-report。工作流从项目定义一组同读（C:150–165），失败回根包；辅助 doc/misc/e2e-design/e2e-fixtures 不能自动满足必需 kind，别名只展示。可写声明按最后一个冒号分离路径/kind，二者非空无首尾空白，路径项目内相对；kind 实际是最后一个冒号后的单段，原生独立 kind 若含冒号当前会被错误重解；合法平台相对 path 可含冒号，不能将多个冒号一概拒为非法声明；拒空中段、点段、父段、绝对路径、Windows 盘符相对等；尾 / 为目录授权，文件/目录精确边界、比较分隔符按平台标准化，兄弟前缀不重叠；存在的符号链接和不匹配文件/目录在派发时拒。同路径或祖先关系不得跨包（同包重复/祖先也被当前 plan 拒）。未存在的新产物路径可声明；kind 当前只校验形状，不机械限制为阶段标准，门禁判实际所需产出。单 Owner none 是独立哨兵（非路径，不能同其他可写混合）；包 writable 必非空具体声明，不能以 none 代包范围；声明与交付路径不同，deliver 登记文件，不登记目录条目。证据 C:440–462, 4482–4499, 5040–5103, 2555–2580；I:34–38, 271–289；W:11–20。

**ModelRef 的三种输入写法（不要合并成一种含糊形状）**：

| 接口 | 精确字段与约束 | 缺省/物化 |
|---|---|---|
| DSH 配置 / 环境快照 | {tiers,entryId,profile} 三个根键都在，禁止其他根键；entryId 固定 team-work-dsh，profile 非空来源名或 unresolved。tiers 键仅 junior/senior/expert；每档对象或非空对象数组，候选只有 provider、model（非空白字符串）、effort?、family?，未知键拒；effort 非空且不可 none，family 非空。DS:11–44 的宿主设置形状允许空 {} 或三档完整，DSH 表单静态只查非空字符串，none 的进一步拒绝由 M。CLI M:128–185 可对缺/坏单档报 unresolved，其余有效；未知档位使整份三档 unresolved。 | family 未指定取 model 按 - 切首段；effort 缺省省略，不能写空串或 none；无快照返回 unresolved，无旧 YAML/项目配置回退。 |
| 包计划/固化模型 | {provider,modelName,effort?,family?} 对象，严格无未知键；必填 provider/modelName 非空白，trim；effort/family 若出现均非空白字符串，effort 禁 none。没有固定宿主 effort 枚举硬编码（精确解析交宿主预检）。 | 包显式 model 对象或 tier（二选一）；tier 是入参语法糖，解析已物化 model；省略两者复制当时 roles.owner；family 可省，模型同一性比较 provider/modelName/effort，不比较 family。 |
| roles --set / 授权认领 fields 的模型值 | set 是 role=provider/modelName[@effort] 或 role=tier:档[@effort]，重复可设不同角色；直接模型以 / 分，effort 末尾 @，不接受 JSON 模型对象作 set 参数。fields 中 roles.<role> / packages[包ID].model 可用前述精确 provider/modelName[@effort] 字符串或完整 ModelRef 对象；tier 字符串不是已物化模型认领。 | 授权中的 family 省略时允许匹配自动补齐家族，显式 family 要匹配；清除角色认领 null；策略/档位只是选择来源，最终派发模型固定。 |

证据 [M:4–125](../runtime-v3/dsh-map.mjs#L4-L125)、[DS:11–50](../dsh/settings.js#L11-L50)、C:4804–4831, 1098–1125, 4540–4565。普通使用档位要根据宿主真实模型能力，不能推定任意字符串 effort 均合法；无需在本设计验证外部 provider 枚举。默认 P:9–19,21–38 是 riskTiers high→senior / critical→expert，角色兜底 owner junior、challenger senior、expert expert，design owner senior；core 场景是否需 Expert 与具体模型独立。C:665–695 只升不降 owner，C:760–791 在同档多个角色优先未用家族，open/roles --resolve 共用；显式 tier 取候选池顺序；配置变不自动改固定 roles/packages。已派模型快照从 journal 使用，旧 modelHint 兼容转 ModelRef（C:794–801），不可拿现代配置猜历史模型。

**新旧意图及授权**：

- replace 只有 acceptance、constraints、waivers、exclusions、scopeNotes 五槽（对应 intent.acceptance/constraints/waivers/exclusions/scope.notes）；均为非空白、无重复条目的字符串数组；[] 清、未给键保留、非空整槽替换，空对象不改，整槽 JSON 重复键拒；旧无语义标记任务禁止 replace，新任务拒绝旧追加。G:22–45、C:50–76,4099–4135,6780–6789。旧新增参数是单次一个字符串、允许重复 flags、不是逗号拆。意图显式语义标记缺损不回退旧契约（S:300–312）。
- gap/add-gap 的对象实际字段：question 必非空白 trim；id 可选非空白字符串 trim（现空/非字符串/缺省自动 g+序号），whyItMatters、proposedDefault 若非字符串默认为 ""；answer 若非空白字符串保存原文，否则 null；当前其他字段被丢弃、重复 id 未校验（P0-6）。open 缺 gap 为 []，intent 无新增保持原有；answer-gap 在已有 ID 上按严格相等找首项，非空白 answer；建议不是实际答复。C:2079–2087,4136–4158。
- 裁决 override：expert-review 仅 policy/require/skip；expert-stage 可多次，每实际阶段一次，格式 stageId=policy|require|skip|inherit；阶段 require/skip 覆盖任务，policy 强制阶段回策略，inherit 删除覆盖继承任务，任务 policy 删除任务默认而不清其他覆盖，无默认时阶段 policy 规范化删除；未设置由有效策略决定。只有实际明确授权/人工卡批准后才生效；不跳 Challenger 与既有人工门。C:928–951,4164–4187 及 P。
- user-direction JSON 顶层仅 quote 非空白真实原话、fields 对象（可 {} 只记录相关原话，不是授权字段列表）；decide 才允许 amend 对象。字段 map 对照 G:89–136：intent.objective/rawRequirement/risk/constraints/exclusions/acceptance/waivers/gaps，intent.scope.notes（及实际声明 scope 条目），intent.expertReview.default/stages.<阶段>；scope.entry/completion/outputs/stageOutputs.<阶段>（机械值不是让调用者自造），firstWritable/writableByStage.<阶段>，roles.owner/challenger/expert，packages.$order，packages[包ID].model/writable/done/dependsOn。intent.expertReview 对象可按实有 default/stages 键展开；packages 数组可按 ID 顺序及对象实有字段展开；writable 别名**只有 dispatch-plan 单 Owner 实际准备阶段**展开为 firstWritable 或 writableByStage.<阶段>。除 open 初始覆盖，其他入口仅认领本次实际修改/相关证据，不允许用 dispatch 认领包计划/roles/intent 等任意未写字段。新增可仅认领明确条目，删除/改序/清空认领完整新数组；移槽两边都核。模型规范见上；清除 expert 默认可认领 null/policy，阶段 null/inherit（无任务默认时 policy 等价清除）。未知/不匹配字段**现状一般未认领而非立即拒**，留 missing，不能作为明确授权；原话只供人核实，工具只能验值。证据 C:916–925,1076–1185；G:89–136。
- decide 的 amend 全集（必须实际人门 rework 选择、带对应 ID、非空对象；fields 仍认领真实新值）：标量 objective、risk、rawRequirement、answerGap、answer、expertReview 非空白字符串；列表 gaps（gap 对象数组）、expertStages（阶段=设置字符串数组）；replace（新语义同整槽对象）；旧任务另支持 addConstraint、addExclusion、acceptance、scopeNotes 非空白字符串数组，禁止 replace；新任务禁止这四旧键。不接受其他键；gap/answer 专门约束同 intent；amend.replace 路径拒重复成员（C:50–76,916–925,3270–3277,4202–4213,3448–3473）。

**计划与恢复**：packages 形状数组项只能 {id,writable,done,dependsOn?,model?,tier?}；id 符合任务名同样正则且唯一，>12 字符只是标签警告；writable 非空路径声明数组，done 非空非空白字符串数组；dependsOn 可省（投影视为 []），若给必须数组、各依赖必须是现存包 ID、自依赖/环拒；现状未单独拒重复依赖或 done 重复，不应在新帮助许诺不存在的校验。model 与 tier 互斥，模型细节见上；计划对象键序归一化，数组顺序保留。非法 JSON/空数组 USAGE；机械校验不合格 PLAN_REJECTED；模型 unresolved PLAN_MODEL_UNRESOLVED；语义完整性由 Lead。只有 packages[].model 对象形状，授权 string 不等于包入参。C:4461–4583,4755–4795。

恢复模式 resolve-blocked JSON：action 必 retry/remove；reason 必非空白用户方向；package 多包中必且实际存在、单 Owner 省略/null（不可任意字符串）；blocked-ref 来实际 blockedPackages 中 ref=<dispatchKey>#v<ver>（当前校验正则并与有效 refKey/ver 比较），不凭其证明授权。当前 resolve-blocked 未对白名单之外的 JSON 键做严格拒；正常计划无 resolve-blocked 时多余 blocked-ref 目前被忽略（P2-14）。retry 无候选=只恢复该目标，带候选须保留目标包；remove 候选须移出目标，缺候选以原计划扣该包重验非空且依赖无缺；最后包不能无有效替代计划直接删，单 Owner 通常走 retry 或用户停止，不能虚构包。绑定当前计划摘要、原受阻 key/ver、理由与候选，候选变化旧卡作废；候选获意图确认不是提交或解除；恢复确认才原子提交并仅解除绑定目标，可能改变整份其他包的计划，移出其他包不等于解除其记录。C:4637–4735,4585–4635。

**交付 payload**：I:243–293 严格接受 outcome、summary、paths、checks、unresolved；paths 每项字符串，去首 ./ 与 trim，禁止不合法相对路径、重复规范路径；按 writableMatch 归属，实际文件稳定读取、拒符号链接/逃逸（I:93–133,330–339；只描述保护，不给规避方法）；当前包不能认领其他活动包基线同路径（I:315–328）。checks 项严格仅 {name,result}，name 非空白且按原值唯一，result 枚举 pass/fail/not-run；fail/not-run 可登记但不能声称测试通过。unresolved 是非空白字符串数组，[] 合法；没有额外 evidence 字段。paths、checks、unresolved 规范排序供幂等比较，summary 保留语义。parseJsonArg 当前空值/JSON null 对 checks、unresolved（review findings 类似）可能被缺省掩盖，保留这些既有默认行为；只新增 --paths-json 的明确字符串数组契约及真误参修复（P0-3/4），不普遍收紧旧 JSON 默认。

**评审 payload**：I:496–669 严格接受 summary/recommendation/findings/verdict。finding 仅 severity=info|risk|blocker（必）、statement 非空白（必）、disposition?=must-fix|context、scope?。must-fix 每条显式 scope；context 或省 disposition 可不带 scope，若带仍校验。all-covered 严禁 ids；packages 必非空、唯一、非空白字符串 ID 列表，来自本次有效已交付被审包集合而不是仅列于 plan，单 Owner 禁用 packages；旧 package/packages 字段拒。Challenger rework 至少一条合法 scoped must-fix；accept 无 must-fix；escalate 不强制 must-fix，但若填仍须合法 scope。Expert verdict 必对象，严格 outcome=accept/rework/choose-option/need-more-evidence/escalate-to-user，rationale 和 recommendedAction 非空白，confidence=low/medium/high，risks? 非空白字符串数组（实际允许 []，可省）。判定 15 格（只表示组合合法性，还需满足本列 finding 条件与全部其他校验）：

| recommendation \ verdict.outcome | accept | rework | choose-option | need-more-evidence | escalate-to-user |
|---|---|---|---|---|---|
| accept | 合法，无 must-fix | 合法，至少一条 scoped must-fix | 合法，待用户 | 合法，待用户 | 合法，待用户 |
| rework | 拒：矛盾 | 合法，至少一条 scoped must-fix | 合法，待用户 | 合法，待用户 | 合法，待用户 |
| escalate | 拒：矛盾 | 拒：矛盾 | 合法，待用户 | 合法，待用户 | 合法，待用户 |

说明：9 个待决组合不视为 accept；源码对 Expert 的 must-fix 数量约束基于 verdict.outcome 而不是 recommendation，故 rework×待决不要求至少一条，若提交 must-fix 仍必 scope。纯通过不是泛指 recommendation=accept；accept×rework 明确允许且返工。scope 的 ids 可排序规范化，findings 保序。证据 [I:525–539](../runtime-v3/intake.mjs#L525-L539)、[I:592–707](../runtime-v3/intake.mjs#L592-L707)。

### 2.6 原生工具与配置/帮助接缝（现状）

#### 2.6.1 tw

[T:59–99](../dsh/tw-tool.js#L59-L99) schema 仅 **args:string[] 必填**。无其它有效字段；execute 自己对非数组取 []、数组项 String()（宿主 schema 才可能先拒，不能用源码推断所有版本破例允许）；无 shell 插值，运行根包 bin；cwd 来 exec.agent.session.header.cwd，缺拒 TW_CWD_UNRESOLVED；本次 configSnapshot，缺注入依赖时 {tiers:{},entryId:"team-work-dsh",profile:"unresolved"}，读异常仅严格帮助白名单降级，实际子进程环境剔除 TW_DSH_CONFIG（T:20–28,71–92）。超时 120000ms，子进程 stdout 优先、否则 stderr，合并 UTF-8 再 JSON.parse；失败 TW_TIMEOUT/TW_OUTPUT_UNPARSEABLE/TW_SPAWN_FAILED，当前部分无 fix，仅 message；输出 schema 泛对象，render JSON 文本块。帮助调用不触发 memberGuard.noteReport；业务调用按 receipt 记录，不改变 CLI 合同。终端全局根选择与原生 cwd 保证冲突详见 P0-3，不宣称原生身份/目录隔离全覆盖真实宿主。

#### 2.6.2 tw-dispatch

[D:187–259](../dsh/tw-dispatch.js#L187-L259) 参数全部 4 项：

| 字段 | schema / 默认 | execute 实际语义、边界 |
|---|---|---|
| task | string 必填 | trim 后非空，否则 TW_DISPATCH_TASK_REQUIRED；CLI 再校验任务名。 |
| note | string 可省 | 仅标签简述；非字符串/空白则 null→任务名-角色-r轮（轮缺省 1），非空 trim。描述建议 ≤4 中文词且不含 #，没有机械校验；P3 不改标签规则。stage 缩写与 role/chal、@包、末尾 #任务名来自派单事实；note 不去掉 @包。 |
| writables | Array<{path:string,kind:string}> 可省，每项两键必填 | 传入非数组或项非对象/空白类型拒 TW_DISPATCH_WRITABLES_INVALID；trim 后逐项转 --writable path:kind；没有额外键拒或 kind 枚举，也未拒 kind 中的分隔冒号；拼接后的 CLI 按最后一个冒号切分，不能忠实表达原生含冒号 kind（P1-9）；空 [] 与省略同义（沿用已准备/授权范围），没有原生 none 哨兵（P1-9）。CLI 仍验路径与范围。 |
| userDirection | 对象可省，quote:string、fields 必填；fields schema 没声明类型 | JSON.stringify 原样转 --user-direction，实际 CLI 要 {quote,fields对象}，不支持 amend；只对本入口单 Owner 范围准备的对应字段/条目认领，不能代其他命令；无值不传。 |

内部自动 args 固定 dispatch-plan --task ... --json --managed-by dsh-dispatch，并转上述字段；无需用户填写 key/model/sessionId/cwd/platformId；timeout 300000ms（子进程 120000ms）、isConcurrencySafe:false；模型来源 task.roles/package.model 的冻结派单，不每波重新选档。DS:46–50 每次从当前配置读取快照；错误 TW_DSH_CONFIG_UNRESOLVED，不回退。缺 cwd TW_DISPATCH_CWD_UNRESOLVED。D:154–185 子进程异常码 TW_DISPATCH_TIMEOUT/TW_OUTPUT_UNPARSEABLE/TW_SPAWN_FAILED。

**输出合同，不把 OK 等同于工作完成**（D:61–110,122–146,256–259,278–510,513–529）：

- stop 非派发/在途：照 Runtime 卡透传 awaiting-user、completed、blocked、archived，错误卡也透传；不创建成员，不补送。awaiting-user 有原 card 及 pendingDecisions/staleDecisions/needsDecisionId/blockedPackages（在场则透传），多卡删除单卡快捷字段；有可答 ID 走 decide；无 ID next=re-scope 先用户方向再 plan 恢复；next=route 走 route。原卡 factsVersion、facts、choices、凭证不重新构造，不能臆造确认选项。
- 新波 stop:null，逐项返回 dispatched 数组；在途 stop:wait-inflight 返回 inflight；初派遇 wait-prior-turn 也可能 stop:wait-inflight（仍为 dispatched 数组）；顶层 task/stage/ok:true、nextAction，必要时 presentation、failures、note；每个对象 key、label、waveId（在场）、ok、action、sessionId（可缺），成功创建有 registered/accepted/receiptVerified/messageId/provider/model/effort（可选）；分支额外 continuation/recovered/freshRebuilt/旧 ID；失败 code/message，不必全部字段都有。单条失败不回滚其他条，顶层 ok:true 仍可 failures>0。
- nextAction 真实仅三值：wait-children = 所有未报告条均核实本轮冻结收单（不保证成员活动、完成、通知可达）；wait-prior-turn = 至少一条只核实旧轮活动+通知、本轮未送，其余健康；recover = 任意失败、不确定、空条目或全部已报告需要重推。健康 action 列表 wait/followup/recreated/fresh_rebuilt，必须 ok、receiptVerified、非空 sessionId；reported 无需会话，全部 reported 不等待（D:92–110）。schema 多出 complete、needs-user-report，运行体未生成（P1-9）。完成/已归档等由 stop，不生成 nextAction。
- 会话核对：每 key 先投递锁（S:32–36 用 key SHA-256 文件名），后由短 task.lock 的 CLI 重验，宿主 I/O 在任务锁之外；校验 frozen 正文、摘要与收单，状态不明保留原映射、禁止盲目重投或另造。首派预检→登记→确认当前事实→创建；白名单且受控/未登记/非续派/非人门返工才自动 abort，不把创建失败等同于未创建。活会话只等待/旧轮等待/不确定恢复；冷会话依据可靠自身历史及精确正文选轻提醒/增量/全量；明确需新会话由原派单的 reset/released 事实；异主拒。不得承诺跨崩溃恰好一次。运行期外部宿主语义仅以仓库绑定可见分支为限。

#### 2.6.3 常驻系统段与规则来源

DS:46–64：配置快照与 systemPromptSection 分离，现 systemPromptSection 返回 delegation 段、order 150、静态 decisionTableText()，不展开真实候选。裁决短句“技术裁决仅按用户明确授权”未指明是**设置变更**（默认策略执行本就要求时不重复问），P1-11 修。L0 不是审批证据、机械校验或角色权限控制；Lead/成员纪律、精确选模与既有卡约束保留。帮助/返回 presentation 的规则加载和既有固定契约见 C:223–249,6569–6686,6892–6918；本次不改规则合并优先级、不裁剪派单冻结业务正文，也不把资料中的动态原值当指令。

## 3. P0–P2 修复规格（拟实施，按路线图编号逐项验收）

通用约束：本节区分【真 BUG】（已有实际误参、误写、能力失配或帮助/指引使合法动作失败，必须修）、【死门】（没有合法退出或恢复路径，必须修到有出口）、【暂缓】（非死门的一般性异常防御/流程增强，不新增）。语法错误尽可能在业务动作前解析，业务校验继续各自现有锁/原子写规则；需要取锁时，零写指不改变持久业务事实/制品/索引，允许暂时锁生命周期；迟到报告使旧写者解除失效等现有专项安全事件按原契约保留。不改变真实用户授权、非作者评审、原卡指纹、冻结派单、阶段推进，更不以用户豁免为由删除既有保护。后续验证只针对实际修复、必须的合法恢复边及现有回归，不额外制造一般异常拒绝。

新增业务旗标只有 deliver --paths-json、archive --confirm（布尔）。P2-12/13/15/16 主要补完整帮助与 fix，P2-14 修实际孤立参数被忽略，P2-17a 仅修路由原写入的真缺陷，P2-17b 修撤销 fix；不增一般异常守卫、权限机制或业务流程。

### 3.1 P0（6 项，第一波先验）

#### P0-1 restore：纯只读列表、核验后的源才可选【真 BUG；恢复出口】

**证据**：C:3513–3586 在 list 分支前 repair:true，S:345–360 会写索引，验证失败仍 push 进 versions；C:3626–3633 匹配不到当前基线候选时回退历史候选首，可能恢复其他版本却称当前，属于实际错写；C:3616 支持裸 reportId，list 优先于 source。

**修法**：list 走 loadTask(repair:false) 的内存投影，保持纯读；沿原有效清单与历史候选规则验证快照及摘要，新旧格式继续支持。versions[] 只含可验证的非作废版（原 source/current/inCurrentManifest/dispatchKey/stage/digestAlgorithm/digest/at），坏版分列 brokenVersions[]（可核的 source/current 与实际 code/reason/fix；身份未知则省相应身份字段，不编造），存在坏版返回 complete:false 并提示恢复路径；ok:true 可以为空，不能将坏版当可恢复。默认写恢复只能选择匹配当前 reportId@ver 的候选，不回退历史；当前源丢失/坏或不在当前清单，用 RESTORE_BASELINE_UNAVAILABLE（准确 fix：list、用户明确选择可用历史源、重新交付或授权刷新），不改原工作区。明确所选源坏/不存在用 RESTORE_SOURCE_INVALID，列真正可选版本。保留原写分支、稳定字节/路径与符号链接保护，写入不新增复杂锁协议或额外文件状态；历史恢复只写文件不改登记。现有 list 与 source 同给时 list 优先、裸 reportId 首匹配行为保留，帮助推荐只传实际模式和精确 reportId@ver（不再新增一般性互斥/歧义拒绝）。

**兼容与验证**：有效 @ver 及原合法输入保持；调用者区分 versions 与 brokenVersions，默认不再误恢复旧版。坏、缺、陈旧索引 list 前后字节/存在性不变；有效新旧快照、坏快照、作废/已移出及多版本正确分列；当前候选缺失/损坏而历史好时默认拒，显式选择好版可恢复且门禁仍核当前登记；list 与 source 旧兼容及裸 ID 行为不改，原路径保护回归。无需设置全面新锁/恢复设施。

#### P0-2 archive：在实际删除以前披露后果【真 BUG；非必要重型确认退出】

**证据**：C:4393–4450 暂存、发布、设只读后递归删除活动任务；C:6423–6437 帮助只说归档/partial/只读、不告知历史 restore 全失；现裸调用直接生效。用户即使知道需确认，也可能没被告知删掉全版本历史的后果。

**最小修法**：保留现有归档过程，只增加一次必需的明确披露入口。裸 `tw archive --task <n>` 对活动任务只读返回 ok:false、ARCHIVE_CONFIRM_REQUIRED，并列实际 form（completed/partial）、kept（有效产物副本、精简 manifest 含评审、决定与精简日志）、cleaned（活动报告/快照/映射和运行状态）、归档不可再 restore 原历史且工程文件不删除；partial 要明确未完成。真实用户了解后果并同意后运行 `tw archive --task <n> --confirm`；confirm 是无值布尔开关，不是指纹或工作流卡 ID，不另建确认状态。已归档且活动任务不存在仍按原幂等回执。cmdArchive 接收 confirm=false，既有归档目标与并存异常检查保留；在活动任务的非 repair 预读后，用 C:4403–4405 原 form 推导返回上述披露，不新增动态清理清单或签卡状态。该预检不建目录、不修索引、不发布，也不替代执行时原有验证；执行调用沿原 task.lock、重读、assertArchiveBaselines、快照校验、暂存验证、发布、只读、清理步骤，已有 ARCHIVE_INCOMPLETE 等保留和核对恢复指引不删；结束卡及帮助改为先披露、按真实用户方向归档。取消不调用 confirm 即保留原任务，不制造待决过程。Lead 按原纪律先核在途与旧写者及用户方向；本轮不新增强制未结波/旧写者/映射拦截、指纹失鲜匹配、动态清理清单追踪、第二确认卡或确认账本（尚未证这些防御是防死门所必需），不宣称已物理阻止外部写者。

**兼容与验证**：过去会直接删除的裸调用现变为披露而不删除，脚本和新帮助改用确认开关；原有效归档格式、partial 和已归档幂等保留。合成完成/未完成任务检查裸调用及取消前零写、明确披露；确认开关按原校验归档，原任务报告/快照确被清除不能 restore、工程文件不删；坏快照/目标冲突及发布中断继续原失败/恢复保护；不增加失鲜确认状态或普通异常拒绝矩阵。

#### P0-3 全命令严格选项位解析：取消静默误参

**证据**：C:80–135 与 C:5611–5635 差 11 项：roles/run/dispatch-plan/route/gate/models/init/retire/migrate/archive/agent-map。C:6730–6884 先松散 args 后 check/多次扫描；即便白名单命令也跳游离 token；init 以 argv.includes 判 force，带 false 仍覆盖；B:5–8 全局根按首次 token 剥离、非选项位。§10 纯探针证实只读 models 对未知旗标仍 ok:true。

**修法**：一个命令定义表（§9），覆盖 21 命令实际单值/重复/布尔、已明确的必选与模式、历史兼容及字面文本位。纯 parseCommand(argv) 一次消费每个 token，返回 {kind:help,...}、{kind:command,command,values,flags} 或 {kind:error,code:USAGE,issues:[...]}。未知、位置/游离、缺值、重复单值或布尔、布尔附值拒 USAGE；多值保序。替换 argv.includes/collectFlags/collectWritable/collectList 的误扫路径；handler 使用规范结果。只前置已有有效命令必填/参数形状和会造成静默误解的模式条件，依任务语义版本仍由业务判断。保留 open 旧列表旗标定向拒、历史 intent 旧参数、run 旧 writable 与 agent-map 旧 model-hint 的现有拒绝，不把它们列为有效选项。修正真实缺值及错参被丢弃（如必填 choice 不给值、init force false、--paths 空格多值），新 paths-json/confirm 按准确形状解析。既有各业务 JSON 的 null/空默认及旧明确允许行为不额外统一收严；内部 managed-by 仍仅 dsh-dispatch 具原业务效果，不新增身份/值拒绝。

**兼容要点**：保留 open/intent 固定成对的自由文本字面值（含旗标样式，不跨值位搜索），非文本仍按既有形状拒；其他命令保留已知相邻旗标当缺值规则及 C:5640–5644 的 -h/--help 字面值。合法帮助形状只读，保留已有选项位/值位的歧义拒绝；新主题与严格降级白名单同源。终端 --project-root、TW_PROJECT_ROOT > cwd 的既有根选择与原生透传不另改合同，不新增原生拒根或环境剥离机制、项目边界防御。记录当前全局根实现与工具描述差异 C31，不扩到权限治理。

**验证**：21 命令逐个未知/重复单值/缺值/游离负例，实际布尔带值及重复拒（含新增 confirm）；合法重复多值不丢。保留原保护、旧/新意图、literal help 与配置失败时严格帮助降级。init 合成默认 preserve/force 合法覆盖/--force false 不写目标或公共规则；错误 USAGE 指真实参数和帮助。终端根选择与原生透传的现有回归不变，不加通用根限制、所有 JSON 类型/宿主防御矩阵。

**解析器与业务校验接缝：** 选项位未知/重复/游离、缺值和有已证缺陷的模式误用以 USAGE 在业务前拒；既有 OPEN_INPUT_REQUIRED、RELEASE_EVIDENCE_INCOMPLETE（operation）、INTAKE_REJECTED/reasons、DECISION_STALE 等业务条件仍由原校验承担，不用通用 USAGE 抢占或增一套业务 validator。B:5–8 真实误吞文本的最小修正是按实际选项位认全局 --project-root（而不在已消费的业务值中剥离），根选择优先级/会话 cwd/环境原样，原生 tw 仍透传；不加根隔离、拒原生根或清环境。全局选项的有效写法只需一项，不设计新增通用根保护。非字符串 native args 旧边界不变。终端 human 选择消费已解析的 json 开关。除 P0-4 新 paths-json 类型等已证修法外不新增 JSON null、空默认、字段未知键普遍拦截；帮助/原生配置故障白名单兼容原形状。

#### P0-4 deliver：清单不丢末项，带逗号路径有无歧义入口

**证据**：C:23–26 无条件 split/trim/filter；C:6136–6139 说明错误吞尾而非拒，I:358–476 完整清单提交使未列路径移出有效制品，发生静默丢清单风险。

**修法**：保留重复 --paths 和明确 CSV 兼容（逗号为分隔，不表示文件名），每个旗标必须有值；新增单值 --paths-json（完整 JSON 字符串数组，逗号作文件字面字符），与 --paths 互斥。游离位置/缺值/paths-json 非数组或元素非字符串/两旗标混用→USAGE 且给正确写法；重复规范路径仍 INTAKE_REJECTED。无清单旗标或 paths-json [] 允许无路径；blocked 只能空，有授权范围的 delivered 必非空。CSV 的逗号仍明确是分隔符；带逗号文件用 JSON 入口，不能让工具猜 CSV 是多文件还是一个逗号名。取消额外文件存在性探测、二义路径扫描等一般性防御。业务层只收一个完整规范 paths[]，继续 I:243–355,380–476 现有聚合、字节核验、单次提交、幂等/版本和差异，绝不第二份清单。正例：两文件 docs/a.md、docs/b,part.md，原生 args 给 --paths-json 后一个 JSON 文本 ["docs/a.md","docs/b,part.md"]。完整清单不是新增量；成功凭据 accepted/reportId/ver/registered/manifest、added/removed 如实列。

**自动派单接缝（与 P0-4 同修）**：现行 C:1955、1988–1994 的 deliverCmd/baselineList 直接给旧 --paths/CSV，且哪怕空清单也写成 --paths 必须给出；C:5221–5223 dispatchExample 另硬编码旧形状。这不是只修单命令 help 能解决的：自动生成的新派单和续派必须与新 parser 一致。波1在共用帮助模块引出仅接真实 task/key/role 与清单条件的 renderMemberActionHint 生成入口（§9）；dispatchCard 的交付调用、初始/当前报告清单说明和 dispatch-plan 的 dispatchExample 用同入口；正文不得把某一个旗标写成完整清单唯一形式，按已登记文件全量说明，交卷可用重复 --paths 或 --paths-json 单个 JSON 字符串，存在逗号文件名必须用后者；blocked 或确无文件授权时可不传清单旗标或 JSON []（不能示例空 --paths）。给实际命令帮助指针（tw deliver --help）而非再复制长参数表，动态路径、key、基线只取当波事实。波2成员帮助组填新短文案和可验证示例；波1模板接口不依赖旧 reference 或未来文案齐备才能完成业务派发（缺数据仅用由真实语法生成的最短准确导航）。

**冻结兼容**：C:2024–2038 增量和全量共用尾段，故新 key 的首派、续派和新全量变体均更新提示；已有 journal 中被冻结的 prompt/promptFull 及各自 SHA-256 必逐字保持（C:618–633 的在途导出及 D:112–119 重算），即使历史提示只有旧形状也不重写、不重签，旧合法重复/CSV 继续可调用，出现新一轮拒绝时查当前 help/fix。旧无冻结或缺摘要继续 promptFrozen:false 不冒充旧原文，不因新提示重建就可安全补发。只改提示生成接缝，不改报告语义、键和派单权限。

**模板四问**：足——动态实际 task/key、完整清单（含保留/移出）、两入口择一、逗号用 JSON、空清单分支及命令帮助指针齐备；准——参数取共享 contract，基线来自原冻结事实而非扫描目录；不歧义——重复 flag 与 JSON 不混用，CSV 是分隔而非逗号名，旧冻结版本不追改；短——只给本角色本次操作和指路，不在派单重贴 L2/L4 或完整 Skill。

**兼容与验证**：正常重复、CSV、JSON 等效，历史报告无迁移；先有合成两文件有效清单后用错误空格多值，报告/ver/快照/日志/基线全部不变；逗号路径全名登记及幂等，CSV 仍按分隔、带逗号名用 JSON；新 JSON 非数组/非字符串、重复规范路径及互斥方式按真误参拒，不另查文件是否存在二义。有意移出一项仍正确 removed（不替用户禁止删除），blocked accepted 保留旧有效清单；继续原路径安全、跨包归属与字节测试。 新派、增量续派及新 key 的冷恢复全量模板均含当前语法，dispatchExample 与其一致、清单说明不强制旧 --paths，带逗号名/blocked/无文件授权均有正确导航；固定旧 prompt/promptFull 及 digest 在模板/规则变化前后逐字保持，旧现场重建仍不标冻结。

#### P0-5 roles：坏账本不指向必拒修复，写模式互斥

**证据**：C:200 的 ROLES_CORRUPT fix 诱导 resolve 并暗示可丢映射，但 C:711–734 updateAgents 对坏注册簿拒 AGENTS_STATE_CORRUPT；C:4842–4844 只读拒，C:4861–4909 写分支按 set→clear→resolve，覆盖三角色。 C:737–753 丢弃无效 role，C:4833–4835、4906–4909 的 actualChanges 只比较派生有效 ModelRef，故在 mappings 可信、坏可选 Expert 值被过滤且 resolve 后有效角色集合不变时不会写盘；clear 已被过滤的坏角色同样可能不写；反过来有实际语义变化时若直接用规范化 roles 覆盖，未指定的坏条目也会无授权消失。C:4929 的 note 不等于真实持久化成功。

**修法【真 BUG；死门修复指引】**：纯读（无 set/clear/resolve）、显式 set/clear、独立 resolve；resolve 与 set/clear 混用会覆盖实际所设模型→USAGE，给分别调用的真实语法。不同/相同角色重复 set/clear（先所有 set 再 clear）等其他历史操作次序保留（不再加一般性互斥守卫）。① 注册簿 JSON/mappings 损坏、已有派单却缺登记簿/映射或不可读，继承现有 readRegistry/updateAgents 的拒绝并保留文件与 ID（只读 ROLES_CORRUPT、写 AGENTS_STATE_CORRUPT）；fix 指可信备份或原已核验映射的恢复，无法核实则保原任务并交用户决定，不指必拒 resolve 或盲 agent-map。② mappings 完好而 roles 缺失/坏值：保留 warnings/unresolved；实际所需角色按明确用户方向 set/clear 或独立 resolve，clear 去键、resolve 全三重解析且可能覆盖例外；整个 roles 非对象时只把独立 resolve 作为明确可行的全量修复指引，局部操作沿原语义、不能承诺清除整表，不新增此形状通用拒绝。③ 无派单且确未初始化的新任务保留原空事实，不扩大旧映射自愈。

**必须落盘的精确条件**：锁内从 lockedRegistry.agents 取原始 roles 字段（含是否存在），保留 normalizeRoleEntries 仅用于业务快照/已解析角色。原 roles 是对象时，显式 set/clear 用原始对象副本（原缺省/null 或非对象时仅有实际局部设置需要写入才沿原模式创建有效对象；没有可删的具体键不谎称整表被清理），只替换/删除被授权的角色键；未指名键，包括其他无效角色/未知键/原始表示，不改不删。resolve 是明确全三重解析，候选 raw roles 取本次完整规范化结果，清无效值、未解析项及不可用旧键，保留其它 registry 字段。计算两项而不是以 actualChanges 兼代：storageChanged 比较原始 roles 字段存在性及内容与拟写字段（对象键序无义、不得以规范化快照吞掉真实物理差异），actualChanges 仍按 before/after 的有效 ModelRef 比较实际语义。仅 storageChanged 为 true 才在同任务锁内原子写原注册簿中的 roles 部分，mappings 原值及其余字段全保全；单独修目标坏值即使 actualChanges=[] 也必须写；有实际语义变化仍走已存在的 role-models-changed、完整意图准备/重签、已有会话换模型保护，不能以物理修复跳过授权。纯物理修复不伪造角色变动事件、已批准值或新卡，确有新原话证据仍照原机制处理。返回兼容 changes（业务实际差异）并附 storageChanged:boolean、repairedRoles:已清理/替换的已知坏角色键列表，无从逐键识别的整表/未知键实际清理以简短诊断说明，不回显坏值；storageChanged:true 不写“无变化”，真正第二次相同无变化才 false。将 receipt 字段贯通 preparing/重签/已授权各成功返回，不让后续错误假称清理成功。P0-5 错误 fix 依据映射/roles 故障分流，不保证坏映射在线修复。

**验证**：resolve 与实际 set/clear 混用拒且持久事实不变；坏 JSON、缺映射、已有派单却登记簿缺失均保原，ROLES_CORRUPT/AGENTS_STATE_CORRUPT 的映射类 fix 不指必拒操作。必增正例：合成映射完好、owner/challenger 有效、可选 Expert 原始值坏且按当前配置依然 unresolved，resolve 映射后的有效集合不变但 storageChanged:true 且坏键消失，原 mappings 及无关根字段等价，语义 changes=[]、无伪造模型变更/重签；clear 已指名坏 Expert 也必须真实删键，重复后 storageChanged:false。set 同一语义但纠正规范表示仍实际写；显式改另一个角色时未指名坏/未知键保留、不能借 actualChanges 顺手删除；整个 roles 非对象时已授权 resolve 重建角色对象且保全映射，原局部操作习惯不另加拦截。继续核缺档、合法 clear→独立 resolve、已有会话专用卡和包模型固化、配置变化、并发锁重验。只改角色存储/纠偏，不猜或重造任何会话。

#### P0-6 gap：唯一身份、成对答复，返工修订同口径【真 BUG；保既有确认退出边】

**证据**：C:2079–2087 自动 ID index+1；C:4136–4157 追加按现长度、答复 find 首匹配，无重复保护，单传 answer 被忽略；人工门 amend 也走共同修订。旧任务存在多项同 ID 的事实，不能继续用首匹配答错问题。

**修法**：open、intent 与 decide.amend 共用最小 ID 分配/应答校验：已有 ID 及本批全部实际显式 ID 先占位，新插入显式重复拒 GAP_ID_DUPLICATE；自动用原编号习惯 gN 往后找未占，保持原题序及不冲突值；不新增说明字段的一般性形状严格化，question 及缺省字段沿原要求。answer-gap 与 answer（amend 的 answerGap/answer）必须成对且非空，实际 ID 的候选唯一才更新；不匹配用 USAGE，歧义用 GAP_ID_DUPLICATE（列相关问题，不能只改第一条）。已有旧重复 ID 不自动合并、改名、迁移已确认原文，也不因此全面禁止其他有效修改/签卡或 task 推进：歧义答复无法精确登记时，按实际完整问题呈现、取得用户实际方向后走原意图确认/修订或“终止任务”合法选择（C:1657–1665、3337–3358），不要猜答或伪造原问题身份。若实际实现发现原卡退出也会被本修拒绝，必须移除该阻断以保死门出口；不额外设计全局旧数据封锁。新/旧答复原有 trim/字面语义不变。

**验证**：同批/已存 ID 新增碰撞、显式占自动编号、自动正常编号、配对缺一/空白/不存在/歧义、同形 amend，验证无错误写入和正确目标更新；已有重复数据仍能沿原实际卡核对、修订或终止，其他明确唯一的操作不因历史异常被封死；锁内追加按现有机制重验分配，不重写历史。

### 3.2 P1（5 项，第一波定运行契约，第二波重写文字）

#### P1-7 tw help tw-dispatch 默认过重

- 证据：C:6489–6562 读取整篇旧编排 reference，原样放 packageReference.content；§10 本轮探针实测正文 28,909 B。路线图 26 行记录历史 S2 拉取 49.2 KB 细分帮助（派发帮助 33.8 KB）与 230.2 KB reasoning 逐轮重放，输入/耗时增长同现；非本轮实测，不能据静态字节推断因果比例。
- 拟修：默认主题只返回派发职责、4 参数、真实 stop/nextAction、动作导航与必要不变量，按需细分首次/在途/恢复/收单/确认卡等（见 §5.5：原生主题内按状态分节，深入转现有命令和 Lead 专题，不新增额外主题路由）；从 D/C 事实新写，禁止剪旧文拼装或整篇附送/失败长文 fallback。原 tw help tw-dispatch 仍可到达，去掉 packageReference.content（有意的回执兼容变化）；旧 reference 不作为默认依赖，不因其缺失而拒帮助。Lead/clarity 真实规则读取、来源诊断不删除。任务 5 决定旧文件去留，本轮不归档/删除。
- 验收：禁读旧参考桩下默认 tw-dispatch 主题及所指向的现有帮助节点均可达；read 记录零旧文访问；无 packageReference.content；同脱敏路径计美化/紧凑 UTF-8 字节显著小于原大包、逐节点按帮助树预算与充分性验（非单纯删字）；合成 stop/失败分支导航测试。实际模型通过率、token 与时长后续盲测，不抢跑。

#### P1-8 plan 模型对象与授权字符串厘清

- 证据：C:5942–5985 plan 帮助仅 model?、全文缺 modelName，M:56–76 包值严格对象，C:4490–4494,4540–4565 明确 model/tier 互斥；C:1098–1125 授权 fields 接受精确字符串。本轮纯探针及历史 S1 模型对象错误均印证形状不同。
- 拟修：不放宽包 model 成字符串，不新增模型类型；共享 §2.5 ModelRef 解释/模板。plan help 必有三种包物化示例（显式 {provider,modelName,effort?,family?}、兼容 tier、未给两者自动 owner），同时区分 roles --set 精确字符串、user-direction.fields 字符串或对象、配置候选名 model 区别。仅按真实授权设例外模型，不猜宿主 effort；PLAN_REJECTED 指明包索引/字段、合法对象模板，MODEL_REF_INVALID、PLAN_MODEL_UNRESOLVED 给对应补配置/显式合法对象指引；未知字段不回显整对象。
- 验收：示例 JSON 可解析且用真实 plan 物化校验；显式对象成功/字符串拒、tier+model 互斥和缺档、owner 复制、fields 精确认领或未覆盖留待核对；不修改已固化模型、已有会话换模型/用户确认保持。help 与 fix 同模板源。

#### P1-9 原生派发与终端范围表达及回执等价

- 证据：D:207–255 数组省或 [] 均无 --writable，C:5064–5103 CLI 支持独立 none；D:74–77 schema 含 complete/needs-user-report，实际 D:103–109,513–524 三值；C:5068–5086 dispatch userDirection 仅单 Owner 当阶段实际范围认领。本轮 §10 桩验证原生字面 none 拒。 D:242–255 仅非空检查并拼接 trim 后 path + ":" + kind，C:440–462 按最后一冒号分隔；原生 kind 若含分隔冒号，实际声明的 path/kind 不再等于调用者两字段，底层路径合法并不能弥补字段语义损失。
- 拟修：原生 writables=Array<{path,kind}> | "none"（字面枚举，非 [{path:"none",kind:...}]、非 null），缺省/[] 保留沿用，不改变既有数组语义；字面 none 恰转 --writable none，与数组不可混（数组中的 path:"none" 若是合法文件声明仍是文件路径，不解释为哨兵），schema 与 execute 一致检查非法值/项，沿 TW_DISPATCH_WRITABLES_INVALID。原生两字段先沿既有 trim 规范化；path 非空（实际相对路径形状仍由 CLI 原校验判断）（平台合法时允许字面冒号，目录尾 / 保留），kind 非空且**不得包含分隔冒号**，不新增产物种类闭集。抽业务无 I/O 的可写声明 grammar/codec：CLI parseWritableEntry(token) 保留原返回 {path,artifactKind}，原生 encodeWritableSpec({path,kind}) 共用末冒号分隔（§9.1）；原 validWritableSpec 继续负责 CLI 路径语义。原生编码后反解，比较 path 与规范化 path、artifactKind 与规范化 kind，保证往返无损；原生提供的数组项在转发前只按原非空条件与共用分隔/无损编码规则检查后调用 CLI，非法项直接 TW_DISPATCH_WRITABLES_INVALID 指具体项/字段，不推进、不签卡，底层再按原逻辑核真实路径/权限。Schema 的 kind pattern/字段描述与 execute 共享约束（非空白、无冒号），实际 host 支持待验证。CLI 直接 token 的最后冒号仍为分隔，不能把所有多冒号合法 path 一律禁止，也不能承诺自定义带冒号 kind。none 仅本次实际无文件授权，不撤既有批准上界、不代多包计划。userDirection schema/说明如实标出 fields object 与实际认领仅 firstWritable/writableByStage；继续由 CLI 校验原来支持的形状，无新增宿主二级拦截或 dispatch 批量意图/角色权限。nextAction enum 仅 wait-children/wait-prior-turn/recover，完成等以 stop 透传，不造 nextAction；schema 明确真实可选 fields 与 failures/receiptVerified，不要求 stop 均带成功回执，不丢 presentation/note。
- 验收：桩核省略/[]/数组/none 实际 args，终端与原生首派/重派范围一致、旧上界不撤、多包用计划；fields 只免实际触及的授权核对，不能偷代其它入口；三值/五 stop、部分失败/全报告/未知的回执与 schema 对照，顶层 ok 真不代表各条成功，保留原锁序、冻结正文、续派/预检结清/写者安全回归。真实宿主 literal union 支持需任务2隔离宿主验证，失败停并报告证据，不猜 []=none。无真实私有配置作夹具。 G5 补字段级往返：合法相对路径/目录、自定义无冒号 kind、trim 后规范值保持；在平台允许的合法 path 含字面冒号时，原生与 CLI 的 parsed path/kind 完全同；kind 含分隔冒号/原非空条件不满足及数组/none 无法表达的形状按实际约束拒（调用计数 CLI=0）；其余路径/权限沿原 CLI 判断，不新增前置拒绝；合成夹具只验证输入约束，不对真实路径试探。四问：有规范字段、none/[]、拒绝与恢复足够；语义取最后分隔真实源码准确；不混淆两个字段、不把 path 冒号一刀切，合法自定义 kind 保留；L0/L2/fix 共用短约束与实例、不复述路径校验实现。

#### P1-10 拒绝回执与成功凭证可操作

- 证据：C:41–47 无效 JSON 拼全值，C:168–219 fix 仅 code，C:4532–4535/4575–4579 PLAN_REJECTED 缺合法形状；I:27–31 同步聚合 reasons，C:6862–6867 输出；T:36–54/D:150–185 原生异常可无 fix。历史 S5 长原文回显约 3 KB；C:6093–6141/6143–6223 未明示完整成功凭据。
- 拟修：保留 {ok:false,code,message,fix,reasons?}，可附 issues=[{flag,path?,rule,expected?,actualType?}]（校验处结构化生成，不解析文案，不把业务 payload 再交模型回填）。JSON 错误标旗标、类别、可安全获取的长度/位置（无可靠位置不编造），给正确脱敏模板，禁止回显整段原始需求、quote、JSON 或真实环境信息。全量理由仍保留，但定位每项字段/索引/必要短值，避免重复原文；动态数据按字面显示。统一错误 render 按 command+code+issue 选精确 fix/help 节点（§9），USAGE 明示错缺/互斥值，PLAN_REJECTED 指合法包/路径/模型，INTAKE_REJECTED 含逐项合法修法、DECISION_STALE 指原卡呈现/重签，不把拒绝引向必拒接口；restore/archive 新码和 release-writer 分模式；原 I/O/账本损坏指安全保留与核实。T/D 的超时、启动、坏输出、回执不明有界诊断+恢复（先核原任务报告/同 ID/配置，不能假称未写盘或未启动），不引导盲重投。成员帮助列 accepted/reportId/ver/registered/manifest/added/removed、reviewedDigest/idempotent，blocked 不覆盖旧清单；保留成功回执形状，不新增强制 ok，不能以普通消息代替登记。
- 验收：无效合成长 JSON 不回显原文且定位旗标，坏包多个原因完整+模板能通过校验，全部命令非法参数有码和具体入口；历史报告身份/重放、全量 reasons 与迟到活动保护；正常 accepted/差异/幂等字段按实际在场说明；中文多行作为字面，不伪造选项；启动/超时/不确认收单均不得建议直接重建。真实模型一次纠错率后续测。

#### P1-11 常驻裁决措辞及角色帮助路径

- 证据：DS:53–64 未限定“技术裁决仅按用户明确授权”为设置修改；C:928–951、4164–4187 与 P 的策略/覆盖是事实源；历史 S3 Challenger 重读大 Skill、Expert 查 review help 成本分化，不是本轮模型实测。
- 拟修：L0 明确“裁决默认按策略执行；仅调整设置按实际授权；获派按实际波次，独立评审与人门不变”，不重复动态候选/完整授予语法。主 Skill 成员入口直接指 Owner deliver help 与 Challenger/Expert review help，派单固定契约、真实现行验收和原话边界原封保留；成员不为参数重读整篇参考且不被提示充当 Lead；主 Skill 与工具描述/系统段职责分开。Lead 规则与清晰表达仍按位置取真实规范。
- 验收：静态不存在“默认裁决也得另问”，policy/require/skip/inherit 与历史裁决新鲜度不变；三角色只读帮助独立可用，不误导成员开单/派发；大小按角色/常驻分别测，实际模型行为和节省比例不在本阶段承诺。

### 3.3 P2（6 项，路线图 12–17 的细分，第 17 含 route/release-writer 两个子修）

| 编号 | 现状证据与判断 | 定修、错误码及兼容 | 后续测试验收 |
|---|---|---|---|
| P2-12 decide：单张额度卡 ID、amend 全集 | C:3249–3261,3282–3294 round-limit 必 ID；C:4202–4213 除 replace/expertReview/expertStages 还有 objective/risk/rawRequirement/gaps/answerGap/answer 六键、旧四追加键；help C:6046–6090 漏。 | 不改业务选项；帮助和 fix 按 §2.5 列完整九个新键及历史四键，actual human-gate rework+原 ID 条件，区分前置/重放。缺 ID/迟到→DECISION_STALE，非返工/非法 amend→USAGE；P0-6 配对。保留历史普通单卡省 ID 兼容。 | 单张额度缺/正确 ID、多卡消歧/失鲜/同答复重放、9 个新键及旧键的正反、返工/非返工和原话授权；真实原卡事实与指纹不改。 |
| P2-13 review：scope 与 15 格 | C:6707 总览将 scope 必填化；C:6151 可选、6219 将 recommendation=rework 绝对化；I:617–669 Expert 实际按 verdict。 | 仅修帮助/错误引导：must-fix 条件必 scope，其余可省（若给校验）；Challenger 与 Expert 分明、§2.5 15 格表；待决不视为 accept，risks [] 可省/空；不改原 validator。INTAKE_REJECTED/reasons 指当前被审有效包/整组写法。 | 全 3×5 格（其他形状合法），Challenger 三推荐，普通 context 无 scope、错误 scope、未交付包、跨包 must-fix 并集、纯 accept 禁 must-fix；旧基线拒/重放/门禁新鲜度保持。 |
| P2-14 plan：模式及重叠提示 | C:4637–4735 恢复必 resolve-blocked+blocked-ref，候选 packages；常规 4736–4738 packages 必；孤立 blocked-ref 被忽略。C:4498 将不可并行重叠写反。 | 双语法，正常带 blocked-ref 或恢复缺 ref→USAGE；恢复 JSON 明列实际读取的 package?/action/reason，保留现有其它键处理（不增普遍未知键守卫）。PLAN_REJECTED 重叠明确相同或祖先不重复授予，兄弟无重叠可并行。物化、候选与普通登记的确认、已可复审重拆窗口保持。同内容无新授权事实零写，无权解除 blocked；新原话可记证据，不等于重新 plan。 | 缺 mode/错 ref key/ver/包/候选 retry/remove/最后包依赖缺、合法待决窗口与在途拒；相同、祖先、兄弟、目录尾 /；候选确认不提交、不解除；原基线保留。 |
| P2-15 migrate：写与部分完成 | C:3971–3995,4046–4076 有真实新快照+事件+索引写，ok:true 可 protocolMigration.halted/skipped 或 awaiting-user；C:6384–6399 漏。 | 不改迁移算法；明确先赋号、冲突卡再处理，静止才旧摘要转换；旧报告/快照保留，追加快照/事件。按 actual awaited/halted/skipped/migrated/unchanged 判完成，fix 据失败原因：实际 decide、等/依法 retire、坏账本保留核实、证据不全授权刷新；不添加自动迁移入口。 | 同/异 digest、多冲突逐个、重复幂等；多卡/在途/重复损坏卡 halted 不写转换；三源一致补 bytes 快照；坏证据/变文件 skipped 保留旧事实；ok 不冒称全迁。 |
| P2-16 refresh：目标、在途状态说明【真实文档缺口】 | C:3650–3652 单 Owner 禁 package；C:3686–3710 默认/非空；C:2879–2880 readiness REVIEW_INFLIGHT，C:3002–3004 拒确认 USAGE。路线图“评审在途拒签”不准确，现可签但不能确认。 | 不前移守卫、不加新拒签：原卡可安全取消、等待评审结束（或按原规则作废未结波）再重验/确认，已有合法恢复边，非死门。帮助实际写单 Owner 禁 package、多包实一包、无基线须显式非空 paths-json；readiness=暂不能确认 不等于批准成功，确认时仍按现有校验拒在途，附真实修法。 | 单/多包与无基线用法，真实在途可签但 readiness 阻碍、正向确认仍拒且不变基线，按原安全取消/结束/作废恢复；现有指纹、授权/字节变化失鲜保护继续回归，不额外增加异常拦截。 |
| P2-17a route：空白依据、静默覆盖【真 BUG】 | C:4085–4092 skip 只 !basis，锁内读任何异常当空，filter 删除同 route 行后写；F:198–219/C:2659 消费首匹配。 | 仅修 skip 的非空白校验（USAGE）、锁内读取失败不吞/不覆盖（原 STATE_CORRUPT 或 I/O 错），在现有 decisions.json.items 追加普通 route 决定行而不删历史，门禁/推进共用末匹配判当前值；不新增 route 参数、状态或错误码，具体见附段。 | 合成空白/缺依据、读失败不覆盖、改值旧行保持且当前门禁/推进取最新、旧单行、正常无 ID 的 route 等待有出口。非死门异常与深入 route 规划不做。 |
| P2-17b release-writer：撤销 fix（同项） | C:5325–5328 禁 revoke+quote/method，但缺 reason 用 RELEASE_EVIDENCE_INCOMPLETE，C:217 fix 混指 quote。 | 保留 code，校验传 operation=release/revoke 与 missingFields；撤销只补非空 --reason，禁 quote/method；解除缺 quote/reason/空 method 分别给准确模板。不改变登记承诺、迟到安全保护和物理停写职责。 | 撤销缺 reason fix 不指 quote、混用拒；解除字段缺/空各分支；合法解除/撤销幂等、新迟到活动恢复拦截不变。 |

#### P2-17a 路由最小真 BUG 修复（本轮裁剪定稿）

route 本身尚未完整规划，不依据阶段排序、stage-advanced 或回流日志推测消费与重判。保持原接口 `tw route --task <n> --route spec|e2e --decision run|skip [--basis <依据>]`，只修以下直接可证的三件事：

1. C:4085 的 skip basis 只判真值，改非空白验证并以 USAGE 给出真实 skip 语法；run 仍可省 basis，保留其它原值处理。F:204 误写的 E2E 修复旗标也改为 --route e2e --decision run/skip（skip 给依据）。登记只是选择，不运行 SPEC Provider 或 E2E。
2. C:4088 的锁内读失败统一回退空对象，沿原 readFile/JSON.parse（及 S:61–70 的错误语义），仅捕获文件 ENOENT 为旧合法默认 {items:[]}；其它 I/O 向上传原码，坏 JSON 或非 items 数组返回 STATE_CORRUPT 保留原文件（参照 C:3399–3401）。注意 allowMissing:true 返回 null 不能区分真实缺失与 JSON null，本分支不使用 nullish 默认吞掉后者。不新建通用坏状态修复设施。
3. C:4089 删除同 route 旧记录属于真历史丢失。最小修法是在原任务锁内**保留原 items 全部行，追加原来同形的 route/choice/basis/decisionId/at 记录**，用现行 C:1648 的生成/已用集合重试习惯（route 前缀仍区分路由，实际已有 ID 不碰撞），以原 atomicJson 写；不新建历史替代链、消费事件、访问状态、确认凭证、替换旗标或专用路由拒绝码。F:199/211 以及 C:2659 原使用 find，改用现有 gate.mjs 内导出的纯 latestRouteDecision(decisions,route)（按数组顺序取该 route 最后一条；CLI 与 gate 共用，未找到仍 undefined/null 语义）；C:2286/2710 存在性分支仍等价。S:323–331,362–367 已保留 decisions.json 行序并追加 journal 摘要，route 原行序不需新排序或新投影；检查回归，不改其它决定/门禁；旧单行直接兼容。改变选择仍按真实用户方向调用原 route，不重新定义何时允许跨阶段改向，不承诺特殊同值幂等协议、历史走边关联或可追溯曾消费哪个决定。新的旧记录留存后，实际门禁/推进须同时更新相同取值，不能只追加却让旧值继续生效。旧版读取多记录只取首匹配，故不声称新增历史后可无风险降级到旧版推进。

**异常边界及防死门**：沿原 task.lock 串行写，不新增自动收口、阶段冻结或在途/待决全局拒绝。F:197–221 只检查是否有 route 决定，现有未决卡仍有原答复/安全取消/重签/终止路径，未找到需要额外路由状态守卫才能退出的源码证据。无 ID 的 next=route（C:2286–2294,2710–2717）必须保留为可直接登记的正常恢复边，不能把 awaiting-user 状态一律拒绝 route。Lead 仍按固定契约在实际用户授权、无争议时选择，不代答或借此推进真实未决卡；若后续机械验收发现具体路由与卡/在途互锁会造成死门，才局部修其合法出口，不把未证的一般防御列为本次必修。合法的旧门禁和阶段推进判断不变，明确不实现跨阶段路由消费、回流或替换追踪。

**验收**：空白/缺 skip 依据拒且不写；锁内损坏/不可读文件不覆盖（真实缺失仍走原默认）；依次写选择后原决定行与不相关用户决定都保留，gate/advance 使用同一最后匹配（测试正常的现有边，不制造未实现回流），旧单行和直入该阶段仍能经原 route 入口、无 ID route 提示可恢复。确认卡/在途仍沿现有合法处理，不新增测试要求某类未证异常必须拦截；本轮不做消费/回流、复杂替代协议、外部 Provider 设计。

### 3.4 本轮裁剪对照（批准范围的一部分）

| 分类 | 本次处理 |
|---|---|
| 真 BUG | P0-1–6 对应的真实误写/误参/错版恢复、隐蔽清理、清单丢失、错误模型恢复/覆盖及重复问题；P1-7–11 的上下文膨胀、形状/原生无损能力、回执引导与裁决措辞；P2-12–17 的实际帮助遗漏、误参、路由空白/旧决定销毁/读错误及撤销提示。保留必要的共用 parser、help 拆缝与新生成派单提示，不改原冻结正文。 |
| 防死门必修 | 防止恢复入口自身成为必拒：restore 当前坏版可显式选择核验历史版、重新交或授权刷新；角色映射错误不得指必拒 resolve，保全证据并给可核旧映射恢复选择；旧 gap 歧义仅拒错误的定向答复，其他合法确认/修订/终止保持可达；实际缺路由时无 ID next=route 的登记出口不能被新守卫挡住；原 refresh 取消/等待/作废/确认、migrate/多卡及既有原流程恢复边不删除。只有实际证据表明没有合法退出时，才增加局部防死门修复；不把一般可能的异常当死门。 |
| 非死门/本次不做 | 不新增 route 消费日志、访问状态、回流重判、替换参数、历史替代链、定制冲突或 busy 错误码；不新增归档指纹/多卡/在途/旧写者机械拦截或跨确认时序协议（仅真实删除披露）；不前移 refresh 拒签；不新增 restore 通用锁/裸 ID/多模式一般互斥、CSV 文件存在性探测、角色同一键的普通重复限制、gap 旧异常全局冻结、根/宿主隔离新防御、不必要 JSON 默认/未知键强制化。上述风险/源事实可如实记载，不构成任务2实施或验收义务；既有产品保护正常保留，不顺手删除。P3 非设计阻塞项仍只记录。 |

路线图另记 8 个低频命令（refresh-artifacts/restore/retire/release-writer/migrate/archive/init/dispatch-abort）无模型覆盖，多卡与多包 must-fix 无模型覆盖：是验证缺口，并非额外第七个 P2 代码修复。先在任务2按本节合成机械验证，盲测底座、执行留任务3–5。P3（漏命令导航、任务名首字符、包根键，note 词数，历史 truth 否定句拦截）只如实记录；L1 本就必须完整且事实准确，其他 P3 非设计阻塞实现不做，不改变已有名称正则、标签算法或历史数据。

## 4. 帮助树：L0/L1 的常驻与发现

**文案与四问的表示约定：**

§4–7 所有「文案」「参数说明」「示例」「fix」栏是目标文本（不连同设计证据、校验表头或四问标签下发）；「四问」每项按 **足／准／歧／短** 顺序给出逐条检查结果：信息能否完成该步；以何源码/修复合同为准确条件；区别了什么歧义；为何保留这点或如何更短。每条说明/示例不是承诺无任何错误；“准：目标→P…” 指修复后目标，发布前必验。共用参数行仅存一份，单命令渲染时引用相同行以免遗漏；同一摘要可用于总览与细分，四问仍归该条。所有示例使用合成 task=demo-task、包 alpha/beta、路径 docs/a.md 或 src/a.mjs、虚构 sample-provider/sample-model、键 d1-000001 等；没有真实凭证。状态依赖值须从隔离夹具的返回卡或派单原样绑定，示例中的具体值只是该夹具的演示值，禁止拿去操作任意真实任务。JSON 数组均为**实际 argv**（不含可执行名），DSH tw 用 {"args":数组}；终端逐元素传参（JSON/多词文本加 shell 单引号；不是把整组数组当成一个参数）。原生 tw-dispatch 示例是本身入参而非 args 包装。修复后业务例子的有效性必须验证状态先决条件，不仅 JSON.parse 通过。

全树发现路径：L0 → L1 总览 → L2 单命令与专题 → L3 即时规则与主 Skill；拒绝经 L4 指回实际分支及示例。非线性使用、不要求逐层全文读取。tw-dispatch 专题按状态分节，深入转现有命令和 lead decision，不新增额外子主题参数。

### 4.1 L0 常驻（系统 > 工具：分工做一次，深细节从本工具查）

以下各行组合成目标常驻文本，保留不读 Skill 也不会越过角色、授权与静止的安全线。系统段由 settings.js 构建；工具 description 不复制系统段或动态三档首候选。S0-2 的静止纪律来自[既有固定系统段](../dsh/settings.js#L53-L64)、[Lead 规则](../team-work/rules/lead/README.md#L11-L15)及[已批准提示方案 §4.1](prompt-injection-optimization-plan.md#L114-L116)、[确认约束](prompt-injection-optimization-plan.md#L195)：保留在包内 native.json 的 system 文案并由 systemPromptSection 固定输出，不经用户或项目规则选择器（即使通用规则为空覆盖或缺失亦不丢失）。M10、T-dispatch-4 明示同一纪律。仅为本次卡准备和完整、可靠呈现所需的事实核验照常；一旦呈卡进入待答，本任务停止调查，非用户通知不恢复；其他独立任务不受此限。固定确认 hint（rules.mjs:469）及现有状态、门禁不改：这是保留原行为指导，不新增机械禁令。

| 落位 | 目标文案 | 四问（足／准／歧／短） |
|---|---|---|
| S0-1 系统 | 正式任务由 Lead 开单、拆包、决定和推进；DSH 推进用 tw-dispatch，成员只按派单工作，用 tw deliver/review 登记。不自行开新正式团队。 | 足：辨角色；准：CLI/绑定及锁定契约；歧：普通委派不是正式派发；短：删命令长表。 |
| S0-2 系统 | 按已授权合同与实际卡行动；原话只覆盖实际指定项。新确认按 kind/factsVersion/facts 完整呈现，按实际被答卡 ID/原序号决定；缺漏、争议或指向不明先停。awaiting-user 核实并呈卡后结束回合；待答本任务不调查、不派发、不轮询、不代答，仅新的相关用户输入恢复。 | 足：知道何时停、等谁；准：既有固定系统段与 derive/decide；歧：准备呈现非待答后继续调查，非用户通知不恢复；短：一条静止底线，卡格式转主题。 |
| S0-3 系统 | 裁决默认按项目策略；仅调整设置按用户明确方向/实际确认生效，不跳过独立评审或人工门。旧写者是否停写须实际核实，作废不是撤权。 | 足：两高风险边界；准：policy/guardExecutionChange/writerSafety；歧：策略启用≠再请示；短：省实现细节。 |
| S0-4 系统 | 普通委派及成员限域只读助手用原生 subagent（继承用 subagent_fork）；成员辅助限 junior、可写为空、不再委托，由发起者核验；续聊用 send_message。普通选档查 tw models，精准查 list_subagent_models，按宿主允许范围；缺档不猜。 | 足：选对工具；准：既有宿主契约；歧：不冒充成员交付；短：候选/effort 细节下沉。 |
| S0-5 系统 | 工具用法从 tw help <命令>（或 tw help 总览）查；确认卡的完整呈现与恢复见 tw help lead decision。 | 足：入口可发现；准：分类器；歧：帮助不推进；短：不列所有主题。 |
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

### 4.2 L1 总览（tw help / -h / --help）

返回 commands（键为业务命令名，值为一句用途）、topics、简短 notes、ok；总览不读取规则，明确“tw help lead”；真实规则来源与诊断由专题返回（§9）。总览命令索引直接引用下表，细分命令的 summary 同源，以免总览再发明不一致约束。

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

## 5. L2 单命令与主题帮助（目标正文）

### 5.1 单命令的共用参数说明（按需嵌入，非要求先读另一文档）

每命令出 usage（由共享参数规格生成，含分支互斥/条件）、summary（§4.2 同源）、parameters（共用行按该命令需要展开）、短 notes/recovery、examples（本节实际 argv）、seeAlso。带 * 为必填、? 为可选、+ 为可重复；没有值的 flag 是布尔开关而不是字符串 true/false；JSON 字段的合法类型、默认/空值按具体命令实际契约，不把非法参数悄悄误当成功；值位 -h/--help 仍按既有自由文本/合法路径语义，独立帮助调用不携业务参数最安全。P0 全命令严格形状校验后不再允许游离 token、未知或重复单值；保留实际业务值不作为开关的约定。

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

终端全局入口（[bin/tw.mjs:5–16](../bin/tw.mjs#L5-L16)，与 §3.1 P0-3 对齐）：

| 说明 | 四问（足／准／歧／短） |
|---|---|
| P-root：CLI 入口 --project-root <目录>（按真实选项位识别，正常用法传一次） > TW_PROJECT_ROOT > 当前 cwd。DSH tw 将 args 原样透传 CLI，默认 cwd 来自子会话，保留现有全局根选择参数/环境语义；原生 tw-dispatch 无单独 projectRoot 入参，cwd 来自会话，子进程仍按既有 CLI 根选择语义。只对任务本来获准的项目操作。 | 足：全局参数/优先级及原生差异；准：bin 5–8、tw-tool 20–28/81–89，保留原行为，仅修全局选项误吞自由文本；歧：不虚称根隔离或新增拦截；短：一次。 |
| P-exit：终端 stdout 返回 JSON，顶层 ok:false 时退出码 1，其他包括 accepted:true、待决或部分停滞通常为 0；异常 stderr 的失败卡也有 fix。 | 足：消费回执；准：bin 10–16/P1-10；歧：退出码不等验收、成功收单；短：仅终端差异。 |

**E-root**（终端例，合成已存在且获准的项目相对目录，查帮助不写任务）：

```json
["--project-root","examples/demo-project","help","plan"]
```

四问：足：有效终端全局用法；准：目标→P0-3；歧：原生 tw 也是 CLI args 透传，不能把此 flag 当成 tw-dispatch 入参；短：单次根选择。

以下各命令把共用行按实际作用嵌入，不扩大参数支持。示例 E-xxx 是 L2/L4 共用单一例库；错误 fix 只指相关 E 或内联该分支模板，不反吐整个帮助。

### 5.2 生命周期命令（8 个；共用行按需展开）

#### open

证据：[cmdOpen:2068–2127](../runtime-v3/cli.mjs#L2068-L2127)、[initTask:93 起](../runtime-v3/store.mjs#L93)、[assertCompleteIntake:1048](../runtime-v3/cli.mjs#L1048-L1065)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| --name*：新任务名（P-task 格式），活动任务名不得重复；不要复用已归档名称（现行开单只检活动同名，避免后续归档冲突，并不新增机械约束）。--objective*：要达到的目标，非空文本。 | 足：两个开单必填；准：cmdOpen/store.validName；歧：name 不是目录；短：各一句。 |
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

证据：[reviseIntent / intentAmendment:4099–4252](../runtime-v3/cli.mjs#L4099-L4252)、[执行合同守卫:962–985](../runtime-v3/cli.mjs#L962-L985)。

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

证据：[readRegistry/updateAgents:711–736](../runtime-v3/cli.mjs#L711-L736)、[parseRoleAssignment/cmdRoles:4804–4931](../runtime-v3/cli.mjs#L4804-L4931)、[ModelRef](../runtime-v3/dsh-map.mjs#L48-L95)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；无设置项时只读当前固化角色、effortState、tierProvenance、unresolved、warnings；与 tw models（当前配置快照）不同。 | 足：查看入口；准：cmdRoles；歧：热配置不改任务；短：输出关键字段。 |
| --set+：owner/challenger/expert=provider/modelName[@effort]；或 role=tier:junior\|senior\|expert[@effort]（按当前快照解析，未指定 effort 用候选值，显式值覆盖）；多角色分别给。显式模型按 P-model，family 不是该字符串的附加参数。 | 足：两种语法/默认；准：parseRoleAssignment/computeModelHint；歧：不用 JSON 填 --set；短：共享模型定义。 |
| --clear+：删除指定角色的已固化值，不是自动回默认。--resolve：按当前策略与配置重新解析全三角色；P0 修复后单独使用（可带 --user-direction），不能与 --set/--clear 混用；同一角色不建议反复设置；现有显式 set/clear 的顺序语义保留（先 set 后 clear）。 | 足：区分删除/重解析；准：目标→P0-5；歧：resolve 会影响所有角色，不是补一个档的无损动作；短：不重复三档候选。 |
| 展开 P-direction，认领 roles.<role> 的实际 ModelRef；仅用户明确要求才修改。若 mappings 可信但个别已知 roles 键无效，显式 --set/--clear 只修所选键，保留其他角色原值/诊断（set 同语义但规范化原表示也可能实际写）；整个 roles 非对象时只推荐经明确授权的单独 --resolve 全三角色重解析，作为可靠全表修复；局部 set/clear 沿既有语义，不新设拒绝、也不承诺全表修复。全量 resolve 才能清理包括未知键在内的坏表。映射/注册簿身份事实损坏不重造：保留文件与原 ID，从可信原映射/备份核恢复，不能靠 resolve 猜。 | 足：三类失败与授权范围；准：目标→P0-5/readRegistry/normalizeRoleEntries；歧：有效模型解释无变化不等坏原值已清；短：映射和 roles 分流。 |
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

证据：[planAcceptance/materializePlan:4461–4583](../runtime-v3/cli.mjs#L4461-L4583)、[cmdPlan:4637–4796](../runtime-v3/cli.mjs#L4637-L4796)、[decidePackageRecovery:3116 起](../runtime-v3/cli.mjs#L3116-L3206)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task。登记分支必须 --packages；恢复分支必须 --resolve-blocked 与 --blocked-ref，可加 --packages 作为整份候选；不要单独给 blocked-ref。两分支可选 --user-direction。 | 足：必填条件；准：cmdPlan，P2-14 严格形状后；歧：恢复不要求总是重拆；短：分支式 usage。 |
| --packages：非空 JSON 数组，每包 {id, writable, done, dependsOn?, model?, tier?}，无未知键；id 1–64、小写字母数字开头、后续可连字符、唯一，建议 ≤12 字符仅为标签。writable 非空数组（P-writable/P-kind）；done 非空白字符串数组且非空；dependsOn 缺省 []，为现存包 ID 数组，不自依赖或成环。 | 足：全部字段，机械守卫；准：planAcceptance/checkIntakeFacts；歧：writable/done 是数组而非字符串；短：只写一模板。 |
| model 是 P-model 对象，绝不能给 "provider/model" 字符串；tier 可为 junior/senior/expert，仅是物化语法糖，不能和 model 同时给；两者皆省复制 roles.owner。包模型确定后不随配置热变。 | 足：三种有效方式；准：materializePlan；歧：如何填 modelName；短：示例展示显式、默认、tier。 |
| --resolve-blocked：{package?,action,reason}；action=retry 保留目标包，remove 移除目标包，reason 非空且为用户实际方向。多包必须 package=现有受阻包 ID；单 Owner 推荐省略 package（兼容 null）；其他未知键不作为有效参数，不新增普遍未知键守卫。候选与动作一致；不可移除最后包形成空计划。 | 足：恢复对象/约束；准：cmdPlan；歧：不是无条件清所有 blocked；短：只两动作。 |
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

证据：[prepareOwnerWritable/cmdDispatchPlan:5040–5293](../runtime-v3/cli.mjs#L5040-L5293)、[首派完整性检查](../runtime-v3/cli.mjs#L1048-L1064)、[runTransition](../runtime-v3/cli.mjs#L2487-L2812)。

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

证据：[cmdRun:2151–2173](../runtime-v3/cli.mjs#L2151-L2173)、[runStatusCard](../runtime-v3/cli.mjs#L2174-L2307)。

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

证据：[cmdDecide:3211–3480](../runtime-v3/cli.mjs#L3211-L3480)、[parseIntentAmendment:4202–4213](../runtime-v3/cli.mjs#L4202-L4213)、[刷新/恢复决定](../runtime-v3/cli.mjs#L2933-L3206)。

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

证据：[cmdRoute:4080–4093](../runtime-v3/cli.mjs#L4080-L4093)、[gate:197–221](../runtime-v3/gate.mjs#L197-L221)、[选边:2653–2673](../runtime-v3/cli.mjs#L2653-L2673)。按最新用户方向，此处只修已确认的空白依据校验、覆盖丢旧记录与读失败误作空记录 BUG，消除工具使用歧义，不预设尚未规划的路由演进/消费追踪。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；--route* spec\|e2e；--decision* run\|skip；--basis? 跳过时必非空白且为可定位证据，run 可省，供值沿原处理。按实际任务及用户明确方向/项目策略核对，不自跳人工门。 | 足：全部有效参数、条件/默认；准：cmdRoute + P2 空白依据修复；歧：skip 不是不评审；短：仅三个业务字段。 |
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

### 5.3 成员命令（2 个）

#### deliver

证据：[validateDeliveryPayload:242–292](../runtime-v3/intake.mjs#L242-L292)、[deliverLocked:296–476](../runtime-v3/intake.mjs#L296-L476)、[原 collectList](../runtime-v3/cli.mjs#L23-L27)，目标增加 P0-4 完整清单安全形状。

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

证据：[validateScope/verdictCombinationError:495–539](../runtime-v3/intake.mjs#L495-L539)、[reviewLocked:541–733](../runtime-v3/intake.mjs#L541-L733)。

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

### 5.4 核验、配置、恢复与历史操作（11 个）

#### gate

证据：[cmdGate:4254–4277](../runtime-v3/cli.mjs#L4254-L4277)、[gate.mjs](../runtime-v3/gate.mjs)。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；唯一业务参数，只读门禁及 blocker/evidence/recovery。按返回项补实际制品、独立评审/裁决与人工门，不代答；不写任务，不用 gate 代替推进。 | 足：输入与处理；准：cmdGate/gateCheck；歧：检查通过非自动流转；短：仅一参数。 |

**E-gate**（已有任务，核对阶段验收）：

```json
["gate","--task","demo-task"]
```

四问：足：可执行；准：cmdGate；歧：查询；短：仅 task。

#### models

证据：[cmdModels:5382–5393](../runtime-v3/cli.mjs#L5382-L5393)、[dsh-map.mjs:97–186](../runtime-v3/dsh-map.mjs#L97-L186)、[settings.js:8–50](../dsh/settings.js#L8-L50)。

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

证据：[syncUserRules/cmdInit:5433–5606](../runtime-v3/cli.mjs#L5433-L5606)。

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

证据：[readSnapshotBytes/cmdRestore/restoreExecute:3482–3638](../runtime-v3/cli.mjs#L3482-L3638)、[store loadTask 派生索引](../runtime-v3/store.mjs#L345-L360)，目标修复 P0-1。

| 参数或规则（目标文案） | 四问（足／准／歧／短） |
|---|---|
| P-task；--path* 项目内目标文件相对路径，必须对应可核验报告版本。--list（布尔）列版本；若同时给 --source 仍按原实现列表优先，不写文件，建议分开调用。缺省从该路径当前有效清单的最新未作废基线恢复，如无当前项或其快照坏则拒绝（不悄悄回退历史）。 | 足：三分支与保守默认；准：目标→P0-1/restoreExecute；歧：不是任意本地文件备份；短：无额外版本参数。 |
| --list：只读，含坏派生索引也不得写盘。versions 仅列通过摘要/格式核验的非作废版本，source=reportId@ver；坏/缺快照另列 brokenVersions（可核的 source/current、实际 code/reason/fix，不可用，complete:false；未知身份省对应字段），不把未核验项冒充可选版本；notInCurrentManifest 表示路径不属当前有效清单。 | 足：如何选版本；准：目标→P0-1；歧：坏快照不是可恢复项，空 versions≠无历史；短：3 个关键字段。 |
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

证据：[cmdRefreshArtifacts:3641–3767](../runtime-v3/cli.mjs#L3641-L3767)、[动态前置:2879–2880](../runtime-v3/cli.mjs#L2879-L2880)、[decideRefreshCard:2933 起](../runtime-v3/cli.mjs#L2933-L3092)。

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

证据：[cmdRetire:3839–3873](../runtime-v3/cli.mjs#L3839-L3873)、[writerSafetyOf](../runtime-v3/cli.mjs#L533-L591)。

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

证据：[cmdReleaseWriter:5324–5380](../runtime-v3/cli.mjs#L5324-L5380)、[writerSafetyOf](../runtime-v3/cli.mjs#L533-L591)。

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

证据：[cmdDispatchAbort:5297–5321](../runtime-v3/cli.mjs#L5297-L5321)、[dsh/subagent-session.js 预检白名单](../dsh/subagent-session.js#L140-L150)、[tw-dispatch 逐项恢复](../dsh/tw-dispatch.js#L278-L520)。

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

证据：[cmdMigrate:3884–4077](../runtime-v3/cli.mjs#L3884-L4077)。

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

证据：[cmdArchive:4373–4459](../runtime-v3/cli.mjs#L4373-L4459)，P0-2 修复未预先披露不可逆清理。只增加最小预检与布尔确认开关，不新增审批凭证、跨时状态跟踪或一般异常防御。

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

证据：[cmdAgentMap:4937–4993](../runtime-v3/cli.mjs#L4937-L4993)。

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

### 5.5 主题帮助：tw-dispatch（不读取/附带旧编排文档）

证据：[原生参数与桥接](../dsh/tw-dispatch.js#L203-L259)、[nextActionFor](../dsh/tw-dispatch.js#L92-L109)、[decisionOutput](../dsh/tw-dispatch.js#L122-L146)、[回执对账](../dsh/tw-dispatch.js#L278-L524)、[旧主题直接读整文](../runtime-v3/cli.mjs#L6489-L6567)。新主题返回本设计的目标文本与参数结构；不再有 packageReference.content，不要求引用目录存在。专题分节覆盖最小收单、恢复判断，深入按 seeAlso 到相应单命令/lead decision，不新增额外子主题。与原生 schema 同一参数定义/文案来源，跨端差异明确。输出仍有 stopAndNextAction、sessionReconciliation（只说明调用者需知道的恢复，不要求模型自己执行锁/对账算法）、examples、seeAlso。建议目标紧凑 JSON ≤8 KiB（改前 33,312 B），规模受必要恢复覆盖约束，不能为减重省略安全出口。

| 条目 | 目标文案 | 四问（足／准／歧／短） |
|---|---|---|
| T-dispatch-1 | DSH 原生 tw-dispatch({task,note?,writables?,userDirection?})；参数按 S0-9～15 展开，范围及 kind 按 P-writable/P-kind；userDirection 可认领实际准备的单 Owner writable，使用 {quote,fields}，其余合同改动走 open/intent/roles/plan。 | 足：完整输入/局限；准：目标→P1-9 及 prepareOwnerWritable；歧：与 CLI 的 flags 不同；短：共用文本。 |
| T-dispatch-2 | 终端没有原生工具：用 tw dispatch-plan（--json 可选），其返回计划需要真实编排投递/登记，不会自己建会话。DSH 不要直接用 dispatch-plan 代替 tw-dispatch；否则已开波可能无人收到。 | 足：两端动作；准：cmdDispatchPlan/原生桥接；歧：透传能力不等代办；短：一核心差异。 |
| T-dispatch-out | task、stage 为任务与当前阶段（归档可 null）；ok 仅本次调用状态。card 透传真实停止卡，pendingDecisions/staleDecisions/needsDecisionId/blockedPackages 来自核验事实；failures 为实际失败数（非零时可见），code/message/fix 为实际问题，presentation/note 为原适用提示。dispatched 是新派批各项结果，inflight 是原在途批对账结果；字段由调用该批的实际入口决定，不能由 stop 反推，逐项可有失败/等待/未送达，sessionId/action 等按实际在场。 | 足：各顶层字段及数组身份；准：TW_DISPATCH_OUTPUT_SCHEMA/decisionOutput/513–524；歧：dispatched 不是全部已送，stop:wait-inflight 也可含 dispatched；短：同源 schema 描述按此替换。 |
| T-dispatch-3 | 先读实际在场的 dispatched 或 inflight：新派批返回 dispatched（通常 stop:null；若 nextAction 为 wait-prior-turn，stop 也为 wait-inflight）；原在途入口返回 inflight 且 stop:wait-inflight。两类均结合 nextAction、逐项证据及 failures 行动，ok:true 仍可能有失败；不因数组名或 stop 推断已收本轮。 | 足：两个入口及三种真实组合；准：tw-dispatch.js:514–521 isInflight 决定数组、nextAction 决定部分 stop；歧：stop:wait-inflight 不保证有 inflight，首次旧轮等待不得漏读 dispatched；短：只按实际在场字段读。 |
| T-dispatch-4 | stop:awaiting-user：核实呈卡所需事实，用普通消息完整呈现后结束回合；待答本任务不调查、不派发（不创建/发送）、不轮询、不代答，仅新的相关用户输入恢复（成员等非用户通知不恢复）。收到真实用户答复后：有决定卡 ID 按 decide（多卡见 lead decision）；无 ID 且 card.next=re-scope，先明确受阻包方向，再按 plan --resolve-blocked/--blocked-ref 准备恢复；card.next=route 按 route。 | 足：静止及 3 分支出口；准：planStop/decisionOutput 与既有固定等待纪律；歧：无 ID 非决定卡，非用户通知不复工；短：一条静止规则加命令指路。 |
| T-dispatch-5 | stop:blocked：看 code、card.blockers、recovery，保留有效制品解决前置；completed：停止派发，必要时请用户核归档影响；archived：已归档只读。停止卡不保证存在 nextAction。 | 足：其余 stop；准：cmdDispatchPlan；歧：完成无需虚构 complete nextAction；短：三句。 |
| T-dispatch-6 | nextAction:wait-children：无失败，非零未报告项全部有同会话本轮收单证据（receiptVerified），不保证活动、完成、通知一定到达。按适用短规则向用户简报后结束当前回合等通知。不要用 sleep/run 循环等成员。 | 足：正确等待；准：isHealthyInflightBatch/nextActionFor；歧：收单非验收，通知不是必达承诺；短：公共 note 整批一次。 |
| T-dispatch-7 | nextAction:wait-prior-turn：至少一项本轮未收单，但实际确认该项旧轮仍活跃且通知可达；无失败且其余未报告项也均有本轮收单或可靠旧轮活动/通知证据，已报告项不需会话。只等相应旧轮，不补发其本轮；合法回合后重新对账。 | 足：与 wait-children 区别；准：liveUnreceived/nextActionFor；歧：部分项本轮未送而非全批收单；短：一动作。 |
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

### 5.6 Lead / clarity 主题与真实规则来源（7 主题中的其余 6 项）

这里不复写独立 clarity 资源或用户定制规则，也不把旧参考文档抄进帮助。按 [rules.mjs:354–469,516–634](../runtime-v3/rules.mjs#L354-L469) 和 [呈现函数](../runtime-v3/cli.mjs#L223-L275) 读当前选择结果、提供可定位诊断。同一正文只输出一次（内容不因变短而篡改），常驻只导航。现有默认 Lead 规则、锁定职责、独立 clarity 文本与自动注入短节选均保留；本设计重构帮助呈现与主 Skill 取用点，不改定制权限和规则装载优先级。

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

以下 K 行是重设计的简明“如何处理当前卡”的任务型说明，可分段用于 help lead decision、本次适用自动短规则。现有实际 [CONFIRMATION_FACTS_HINT](../runtime-v3/rules.mjs#L469) 固定底线原样保留（不再复制同文到系统/主 Skill/多个字段）；下表描述其余必要行为。若后续减少该常量文本，必须证明 K 行的义务和已有版式规则等价，本次不授权改签发或重写冻结卡。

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


## 6. L3 主 Skill 精简稿与按需规则职责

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
| M10 决定与呈现 | 有确认卡时查 tw help lead decision 并核实完整呈现所需事实，按卡自动规则呈现完整事实、原 choices、待答及实际前置；只按实际展示且被答复的卡 ID/原序号登记。失效、坏结构、多卡指向不明先问清，不能以最新 ID 代旧答、不默认队首。呈卡后结束回合，待答本任务不调查、不派发、不轮询、不代答，仅新的相关用户输入恢复；非用户通知不恢复，其他独立任务不受此限。 | 足：呈现、答复与静止恢复；准：决定守卫与既有固定等待纪律；歧：必要的卡事实核验先做，无 ID 的 re-scope/route 仍正确分流，不限制独立任务；短：只述待答底线，不复制 K1～10。 |
| M11 恢复 | 授权争议先停依赖；受阻按 plan 恢复卡，不解其他包受阻；基线受损用 restore 的可验快照或经用户确认的 refresh（只登待审）。作废不是停写证据，核旧会话后才 release-writer；未知收单保留原映射。不可逆 archive 先实际披露再批准。查对应单命令帮助，不直接改任务账本或猜凭证。 | 足：恢复选择；准：对应命令；歧：不把刷新当 Owner 交付；短：细节转 L2。 |
| M11b 评审修订 | 同 key 重交以最新登记版本为准；已经按旧意见派出的返工波不会自动更新依据，发现影响须停止依赖施工并及时协调 Lead 核现行版本，不把迟到新意见强加为原包义务。 | 足：修订时机；准：reviewLocked ver 与冻结派单；歧：不是普通重复摘要或自动撤权；短：一例外句。 |
| M12 表达与规则 | 给用户普通话结论、关键依据、影响、风险或需要决定事项；只展示事实能支持的结论。自动收到对应规则不重复装载 clarity；按需查 tw help lead [decision/dispatch/progress] 或 tw help clarity public/review。独立规则缺失有帮助诊断，不冒称已加载、不会自行放宽合同。 | 足：表达及来源；准：presentationText/rules selector；歧：清楚不等于隐瞒完整方案；短：不复写规范全文。 |

本设计稿 M1–M12（含 M11b）预计主 Skill 正文显著少于改前 19,936 B；任务 2 建议 ≤8 KiB UTF-8（含 frontmatter，不计工具自动注入的冻结派单），以完整文案和实际交互可达为优先，不硬删安全边界来凑长度。成员固定职责继续由包内代码和当前角色/语义决定；用户公共规则优先、包内默认回退、项目同名按标题追加；不以精简 Skill 替代这些按需选源机制。冻结首派/续派/冷恢复业务正文、摘要及提示指纹照旧，不在 L3 给成员第二份重复规则。

来源边界：业务流程选择来自当前 workflow/policy；命令参数与 fix 来自 L2/L4；Lead 时点规则与确认事实提示继续真实加载并按适用卡选择；clarity 的标记内容不改。当前 Skill 资源的加载选择（随包、项目 init、自定义 skillDir）保持原 [skill-embed.js](../dsh/skill-embed.js) 行为；帮助必须注明是当前 CLI 包和实际规则来源，不冒充宿主另选技能版本。

### 6.1 新派单的交付用法必须和帮助同源（P0-4 收口）

源码复核：[dispatchCard 的 deliverCmd](../runtime-v3/cli.mjs#L1955-L1957)、[baselineList 的三个分支](../runtime-v3/cli.mjs#L1983-L1995)、[实际派单尾段及全量变体](../runtime-v3/cli.mjs#L1997-L2038)、[dispatchExample](../runtime-v3/cli.mjs#L5221-L5223) 仍仅提示 --paths 或 CSV，baselineList 甚至无条件称 --paths 必须。新增 JSON 的帮助若不收口这三个生成点，新收到任务的 Owner 会先读到相反用法。下表只替换以后生成新 key 的用法提示，不更改报告语义、当前合同/权限或正文冻结机制。

| 新派单文字/示例 key | 目标文案（已有任务、key、报告版号、路径由实际派单事实注入，下列槽不是要求模型猜值） | 四问（足／准／歧／短） |
|---|---|---|
| D-deliver-base-none | 当前无上一条有效交付：本次登记本包当前阶段的完整清单，不是增量。 | 足：首次范围；准：deliverBaselines/registerDelivery；歧：不强制固定旗标、不假称有旧文件；短：一句。 |
| D-deliver-base-kept | 保留实际上一报告 ID/版本和完整路径列表原值；交付时把所有仍需保留的文件一并列出，未列入即移出有效清单（磁盘文件保留）。 | 足：基线与删除含义；准：baselineList/manifest；歧：非增量、不要求永远保留已获准移出的文件；短：共用完整清单规则。 |
| D-deliver-base-empty | 上一有效报告清单为空，本次按本包当前阶段完整清单登记。 | 足：空基线；准：baselineList；歧：不把空历史解释为无限写权；短：一句。 |
| D-deliver-call | 完成后用本派单实际 task/key 调 deliver。--outcome delivered 时交本包完整文件清单：优先 --paths-json（一个 JSON 字符串数组，含逗号文件必须用它），普通路径也可逐项重复 --paths，两种不能混用；不能在一个 --paths 后堆多个空格分隔值。已授权无文件说明可空清单；授权/必要性受阻时 --outcome blocked、不传路径，保留上一有效制品。用法查 tw help deliver。 | 足：新旧合法清单、无产物/blocked、真实 key；准：目标→P0-4 + intake；歧：outcome/路径义务与冻结事实分开，CSV 兼容不用于逗号文件；短：一句导向共用单命令例库，不复制 checks/全部 schema。 |
| D-deliver-example | display 模板由同一命令规格和 E-deliver-comma 的形状渲染：tw deliver --task <实际任务> --key <本派单key> --outcome delivered --summary <实际结论> --paths-json <完整JSON字符串数组>；普通文件可逐项 --paths，blocked 用其本分支空清单。只给指引，不预填未核实产物。 | 足：可填真实指令；准：dispatchExample/P0 parser；歧：展示占位符不是可执行的真实凭证（实际例库见 E-deliver、E-deliver-comma、E-deliver-blocked）；短：优先一安全形状，不重复整份参数表。 |

模板合成时将实际 --task/--key 按当前渠道的安全字面转义注入；所有具体例仍从 §5.3 已给脱敏 argv 库验证。

**冻结边界与实施落位：** 波次 1 唯一 Owner 在 help/member-hints.mjs 引出 renderMemberActionHint({task,key,role,outcome?,hasWritable?,baseline?})，三处既有 dispatchCard/baselineList/dispatchExample 共用该入口，按 contract 的合法字段/模式及 content.mjs 的固定成员文案 key 渲染（无需在 dispatcher 另写参数解析）。在既有 member-review.json 命令组预留 dispatchNotices 五个固定 key；波次 2 help-member-review Owner 同时填该组的 D-deliver 文案和 §5.3 例子。波次 1 的缺内容过渡/资源故障只能发最短准确的完整清单/条件及 tw help deliver 导航，不加载旧 references、不让可选文案缺件阻塞派单或否定报告；最终一致性门要求五 key 齐备。不共享改 cli.mjs 的权限，不新增文件组/状态点。

仅对**新生成并签发的 key**使用新模板：新首派、新增量续派及其同时生成的 promptFull，均由同一生成器生成并按原机制写摘要。历史已冻结的正文、全量正文及 promptDigest/promptFullDigest 不重写、不迁移，不为让旧正文看起来合规而改摘要；[dispatchedDetail](../runtime-v3/cli.mjs#L2345-L2372) 和 [inflightDispatches:618–633](../runtime-v3/cli.mjs#L618-L633) 的冻结事实优先；旧缺/坏原文仍按 promptFrozen:false/恢复守卫处理，不把新模板现场重建后冒充冻结原文。旧派单中普通重复 --paths/明确 CSV 仍有效，含逗号或游离值按新 parser 安全纠错，fix 引当前 deliver help，不改同 key 历史正文。任务 2/波 3 测新首派、续派、全量变体和 human 中 dispatchExample 的用法均可通往新合法 parser，旧已冻结派单、冷恢复消息及摘要逐字节相同（G4）。

## 7. L4 逐分支修复回执（全量目录）

### 7.1 回执接口与文案原则

**目标：拒绝结果说明哪项错、合法形状/值、当前可做的恢复，含必要前提；不要只回“tw help”，也不回显整个错误 JSON。** 同一校验同步返回所有可判定原因（不截断合法业务事实清单）；保留原错误 code、message、reasons 的业务含义和已有成功/停止卡的证据字段。P1-10 优先修 parseJsonArg、parseUserDirection、PLAN_REJECTED、报告输入错误，以及原生顶层与逐项失败缺 fix。现有源码的可预期错误来自 [cli.fail/fixHint:168–220](../runtime-v3/cli.mjs#L168-L220)、[twInner catch](../runtime-v3/cli.mjs#L6740-L6868)、[intake.reject 和形状/基线判定](../runtime-v3/intake.mjs)、[store/loadTask](../runtime-v3/store.mjs)、[gate](../runtime-v3/gate.mjs)、[derive 事实版本](../runtime-v3/derive.mjs#L354-L389)、[rules 读取诊断](../runtime-v3/rules.mjs)、[原生 tw](../dsh/tw-tool.js)、[原生 tw-dispatch](../dsh/tw-dispatch.js)、[宿主会话适配](../dsh/subagent-session.js)、[持久化原语](../runtime-v3/persistence/transactions.mjs)及 [文件读取](../runtime-v3/persistence/file-artifact-repository.mjs)。下列目录按实际触发语义分组；一个 code 覆盖多分支时不允许同一句泛化 fix 替代。

| 修复设计项 | 目标处理/文本 | 四问（足／准／歧／短） |
|---|---|---|
| F-format | 仍用 {ok:false,code,message,reasons?,fix}；业务条件用实际卡/blockers/recovery，原生逐项 failures 各有 code/fix，不把批 ok:true 改成“全通过”。 | 足：失败位置/恢复；准：现有结果结构+P1；歧：报告成功仍用 accepted；短：不造新 envelope。 |
| F-parse | JSON 语法错只报参数名、错误类型（能可靠得到位置则显示位置）及合法形状；形状错按 JSON 字段路径/数组序号和期望类型/允许键；不内插完整输入、原需求、用户方向或 provider 配置。未知键只列键，动态值有限长度并安全字面转义；不回显真实配置等私密数据；诊断保留必要的实际资源定位，静态文案/测试夹具均脱敏。不编 JSON 解析器没有的位置。 | 足：可定位近 3 KB 原话中的错位；准：目标→P1-10；歧：错误诊断不是签卡正文，截短错误片段不授权截短确认事实；短：只输出必要错误字段。 |
| F-match | 由产生错误的分支传 command、稳定内部 reasonTag、字段/允许值及必要只读事实给 fix 选择器（不得正则猜 message）。顺序：具体分支→命令/码→公用码→安全兜底。有既存详细 reasons/blocker，不用泛化 fix 覆盖安全前提；每个错误含下一步、必要时明确“先停”。 | 足：覆盖同一码多分支；准：设计接缝；歧：reasonTag 不新增给调用方的授权字段；短：内部选择一次。 |
| F-example | 有参数纠错时内联本分支最小合法形状或共用 E-* 的实际 argv（按真实上下文绑定 task/key/卡），每例的先决条件一起输出；若证据不足以生成真实重试，给具体只读查询/核实动作，不造假凭证。无法确定上下文才引导单命令或总览。 | 足：可以下一次改对；准：E 库及实际 parser；歧：不以教学值代替凭证；短：仅当前分支模板。 |
| F-unknown | “本次结果无法证明操作成功或未发生。保留已有事实；先用只读状态/原会话/回执核对，未能判定就停并请用户或环境维护者处理。” | 足：未知安全出口；准：未分类异常无法承诺零副作用；歧：不叫盲重试；短：一保守模板。 |

文案表的 <当前字段/任务/ID> 为实现时来自实际证据的参数槽，不是让模型提交尖括号或猜值；只有安全可构造的完整例从 E-* 库渲染，其余使用精确形状片段和定位动作。消息/合法值/模板的四问均在对应行。现有错误码不因移文案而随意改名；下表标“目标”者是 P0/P2 修法新增分支的码，以 §3 定稿为准并在波次1同批锁定，不另外为提示语新增业务状态。

### 7.2 形状、授权、生命周期（USAGE 与直接码）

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
| ROLES_CORRUPT / AGENTS_STATE_CORRUPT | 先看实际损坏层：注册簿/原映射不可验证，保留文件和 ID，从可信备份或实际会话事实恢复，不能 roles --resolve 猜造；映射可信、个别坏 roles 键按合法授权 --set/--clear 只修该键，查 repairedRoles/storageChanged（即使 changes:[]）；整表非对象坏值推荐明确授权的单独 --resolve 全表修复，局部操作不新设拒绝且不宣称能修全表。其他未获准键不清。 | 足：修坏原值/回执/坏映射三分流；准：目标→P0-5/normalizeRoleEntries/readRegistry；歧：无语义差异不等无物理修复，resolve 不重映射；短：按实际损坏层一分支。 |
| MODEL_REF_INVALID / MAP_INVALID | ModelRef 仅 {"provider":"sample-provider","modelName":"sample-model"}，可选 effort/family 非空且不设 effort 则省略（禁止 none）；配置候选则用 model 键，tw models 定位档位。不要把选择形状和授权认领混用。 | 足：合法片段；准：normalizeModelRef/validateTierSettings；歧：对象与配置候选不同；短：两键例。 |
| REQUIRES_FRESH_SESSION | 已有会话模型不热换；呈现实际专用卡的保留旧会话/重开/回滚选项，由用户决定；不手动换会话 ID。 | 足：合法恢复；准：freshSessionGate/decide；歧：角色变更不等创建；短：不写选择号。 |
| PLAN_REJECTED 形状（parse/planAcceptance） | 逐包指出路径、字段；给有效 {"id":"alpha","model":{"provider":"sample-provider","modelName":"sample-model"},"writable":["docs/a.md:design"],"done":["完成方案"],"dependsOn":[]} 放入 **数组**。model/tier 互斥；无环/未知依赖；相同文件或祖先目录 **不可并行**，兄弟前缀不冲突；只修失效项，不让不相干包改标准。 | 足：关键失误可直接改；准：4461–4579+P1-8/P2-14；歧：字符串 model、数组漏括号和重叠文案均纠正；短：单包模板一次。 |
| PLAN_REJECTED 待决/在途重拆 | 保留原计划；有未决先按实际允许的确认/取消路径，成员在途先等安全结束或依法作废核停写。不要为解除 blocked 重放相同 plan；依对应恢复入口。 | 足：状态而非形状；准：4751–4754；歧：等待不轮询；短：不返回无关模板。 |
| USAGE plan recovery（rec/blockedRef/package/action） | 正常 plan 给 --packages 非空数组；恢复必给 --resolve-blocked '{"package":"alpha","action":"retry","reason":"用户明确方向"}' 和 run 卡实际 --blocked-ref <key#vN>；单 Owner 推荐省略 package（兼容 null）。旧 ref 刷新证据，不新造。remove/retry 与候选是否保留目标一致，不形成空计划。 | 足：分支及参数；准：4637–4684；歧：候选/原 ref 不当授权；短：一模板。 |
| USAGE roles assignment / resolve 混用（P0） | --set owner=sample-provider/sample-model 或 --set challenger=tier:senior；--clear owner 只删除 owner；--resolve 重新算三角色，与 set/clear 分开（可带实际 user-direction），不得用 resolve 覆写显式例外。 | 足：可解析两写法；准：目标→P0-5；歧：不建议连开；短：三分支。 |
| USAGE agent-map 输入/未知 key | 复制实际派单 key 与宿主实际 sessionId 到 --key/--agent；不能用别人的 key、标签、猜的新 ID 或 --model-hint。DSH 交绑定层，不手工补派。 | 足：身份；准：4937–4945；歧：映射不是创建；短：两字段。 |
| USAGE dispatch --writable / 路径 | 每条项目内相对路径:kind，目录尾 /，无授权单独 none；改为实际文件/目录，不能链接、绝对/逃逸、混合 none；按既有授权确认。 | 足：合法值；准：validWritableSpec/verifyWritablePaths；歧：不扩权修错；短：P-writable 共用。 |
| USAGE route / basis | --route spec 或 e2e；--decision run 或 skip；skip 补非空白、可定位 --basis（E-route-skip）。真实需要改路线时核用户实际方向，重复登记改变当前同 route 值，保留先前普通记录；不得编造跳过证据。 | 足：三值/必填条件与现存影响；准：cmdRoute/P2 空白依据修复；歧：不承诺历史替换凭证或新回流入口；短：无无关 flags。 |

### 7.3 决定卡、门禁与恢复分支 fix/recovery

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
| gate blockers（无固定码） | 按 requirement、evidence、recovery 逐项显示：缺制品→合规 Owner 交付；摘要差→restore/合法重交/授权刷新；缺 Challenger/Expert 或未收敛→实际独立波/包恢复；缺合同或人门→原卡，请用户决定；路由未决→tw route --task <实际任务> --route spec 或 e2e --decision run 或 skip，skip 需非空白依据；未知 workflow/scene 核定义恢复。 | 足：gate 全类出口；准：gateCheck 123–266；歧：门禁查询非放行，使用正确 --route/--decision；短：只实际 blocker。 |

### 7.4 成员同步拒绝精细 fix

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

### 7.5 原生桥接与持久化/帮助资源失败 fix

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

本目录覆盖已在上述入口源码检出的固定业务错误码、动态卡 blocker、报告原因、逐项宿主错误与非错误停滞回执；history-only 的固定 fix（如 MAP_INVALID/INTAKE_FINGERPRINT_STALE/LOCK_CORRUPT）只作兼容文案，不据此增加生产可达分支。真实新增的 P0/P2 错误码及分支标签以波次 1 完成后的实际源核对；按实际源静态核发射点及现有错误指路，执行 §3 真缺陷/防死门和已有回归（G6/G9）；不为一般异常补造生产分支或新增全面拦截验收，不以码表存在冒称运行覆盖。系统 errno 和未知宿主码为开放集合，使用安全兜底而不是臆列闭集。

## 8. 旧文档与当前帮助的冲突/遗漏独立台账

对照对象：O=[DSH 编排旧参考](../skills/team-work-v3/references/dsh-orchestration.md)（111 行、28.9 KB），TC=[拓扑与成本](../skills/team-work-v3/references/topology-and-cost.md)，SC=[场景指导](../skills/team-work-v3/references/scenarios.md)，RU=[规则库](../skills/team-work-v3/references/rules.md)，SK=[仓库内主 Skill](../skills/team-work-v3/SKILL.md)；不要用相同名称的已安装技能副本反推仓库事实。下列记录的是逐项对照发现的事实矛盾、遗漏及约束层次差异（非完整新帮助文案）。O/TC/SC/RU/SK 的协作判断、人类授权、呈现及宿主纪律不能一律当机械校验；“仅 Lead”等是行为契约，不保证 CLI 识别调用者身份。没有强制校验不自动构成本轮新增 BUG。这里只记录并指导从源码独立新设计；旧参考全文保留至任务5批准处置。

| 项 | 旧参考 / 当前帮助证据 | 源码反证或遗漏 | 归属与处置 |
|---|---|---|---|
| C01 命令白名单 | SK:64 指核心入口；C:6800–6858 实际 21；默认拒绝 C:6859–6860 列表漏 agent-map、refresh-artifacts、dispatch-abort、release-writer；C:6139 自称拒未知/重复仅对应部分。 | C:80–135 十命令强校验，11 未覆盖；有位置参数误忽略；init false 仍 force。 | P0-3；P3 导航单列，不改名称/扩工作流；新 L1 同源全 21。 |
| C02 名称范围 | C:179、5798，旧提示“小写字母/数字/连字符，≤64”。 | S:12–29 与 C:4479 都要求首字符字母/数字且至少1；包 >12 警告，O:106 建议 ≤10 非硬限。 | P3 如实记录；新参数说明准确，不变正则/警告算法。 |
| C03 计划持久化键 | O:89、TC:5,13、总览 C:6719 用 packages.json[].model 暗示根数组。 | C:4781、S:153–165,315–320 根为 {items:[...]}，模型在 items[i].model，journal 新计划事件权威。 | P3 文案偏差记录；不迁文件。帮助只需业务参数，不鼓励直接读改账本。 |
| C04 计划模型字段 | O:82 例只 provider/modelName/effort?，TC:13 仅 model/复制 owner；SK:50 例省 model；当前 plan C:5947、5979–5980 缺完整对象示例且遗漏 tier 形状、family。 | M:56–76、C:4490–4494,4540–4565；tier 兼容语法糖，model 对象与 fields string 不同，family 可选；dependsOn 可省而 SK:50 的数组说法可能让读者误判必填。 | P1-8、P2-14；按实际形状分开，不能用旧形状猜。 |
| C05 授权与认领范围 | C:5993 以“如 writable、intent 等”描述 dispatch；总览 C:6722 多入口并列；D:209–211 fields 未声明类型。 | C:1076–1095,1129–1139,5064–5086 入口触及具体字段，dispatch 仅单 Owner 范围，其他未覆盖须确认；字段对象而非列表。 | P1-9；完整字段和各入口区别，不能跨入口授权。 |
| C06 计划重拆/同值零写 | O:82“待决人工门或在途会拒”；O:82、SC:54、C:5981,6688 同内容零写。 | C:4742–4754 有意图、受阻、额度和合同卡窗口；C:4773–4778 即使 changed:false 也可能因新原话准备/直接授权写事实；不写 re-planned 或解除受阻才是稳定保证。 | P2-14；对实际窗口与只在没有新证据时零写分别说明。 |
| C07 受阻恢复形状/候选 | O:57、SC:54 与 C:5943–5950 模式必填不直观，使用 remove 或 retry 单 Owner 时易误解。 | C:4642–4685 恢复必须 ref、action/reason、实际包；移除最后包无有效替代拒，retry 保目标；普通 plan 孤立 ref 静默忽略。 | P2-14；分模式帮助/校验，保留候选确认非提交，拒不合模式。 |
| C08 包路径重叠 | O:80 目录祖先不可跨包正确；C:4498 的拒绝文本把相同/祖先“才可写”写反。 | C:4496–4499 实际重叠返回 reasons；同包重叠也拒。 | P2-14；相同规范路径或祖先不可重复授予，兄弟可并行；不新增文件身份/inode 判定机制。 |
| C09 角色模型修复 | O:58 说坏 agents 不自愈（正确）；C:200 ROLES_CORRUPT fix 诱导 resolve/丢映射；C:5914,5936 clear 解释“置空”“配合 resolve”，可能连用。 | C:711–734 损坏映射拒；C:4885–4899 delete roles 键（不写 null）；resolve 覆盖全部，set/clear 先执行；C:737–753、4906–4909 的规范化差异判定会漏仅坏值的清除，也可能随其他语义变化误清非目标坏值。 | P0-5；修法区分映射与角色、互斥、区分原始物理与有效语义差、定向清理并真实落盘、保留映射及无授权其它键。 |
| C10 家族与配置 | TC:41 “家族去重只发生在 open”过窄；O:89 “配置快照只用于 open/resolve 与普通委派”漏 plan tier、roles set tier；旧规则对三档齐全的笼统理解。 | C:760–791 resolve 共用家族选择；C:4541–4559 plan tier、4874–4878 set tier；M:128–185 CLI 可部分 unresolved，DS:37–44 设置页启动配置须三档；何需 Expert 由实际有效阶段。 | P1-8/11 帮助准确，配置 schema 不改其他档位功能。 |
| C11 风险/裁决默认 | C:2072,2118 的风险提示对 high=senior/critical=expert 是策略默认，但 C:666–670 实际只上调、场景原高档保留；常驻 DS:58 与 T:63 裁决限定不足；TC:20 用 core 默认正确。 | policy/scenes、ownerTierWithRisk、角色固化；intent risk 变更不自动重选 roles。 | P1-11；说明默认策略与调整授权、实际模型变化分离；不扩大新风控。 |
| C12 --writable none 与原生能力 | O:11–13 说直接透传，C:5991 终端 none；原生 topic C:6533 只有数组；SK:68 要保明确无授权写。 | D:237–255 空数组只沿用，原生 none 无等价；C:5074–5083 approved 上界不能被 none 撤除。 | P1-9；literal none 与 [] 区别，不把可写字段当功能授权。 |
| C13 可写 kind/路径 | SK:47、D:220 产物分类有机械口径但会被误读为 kind 闭集/目录合法即路径确认。 | C:440–462,5049–5062 只形状+实际路径，D:242–255 未禁 kind 分隔冒号造成原生字段语义不能忠实转发；阶段输出由 W/F 判；标准种类与辅助种类不同，不以中文别名替代。 | P1-9 共享无损分隔/前置验证；保留合法含冒号相对 path、自定义无冒号 kind、既有路径与 gate 保护；不添加 kind 闭集。 |
| C14 原生回执枚举与字段 | O:17 只列逐项 {key,sessionId,provider/model/effort,标签,registered}；D:74–77 schema 多 complete/needs-user-report。 | D:92–110,513–524 顶层 stop/nextAction、真实三值、partial failures、receiptVerified、reported 等；item 无 model 或 id 的错误分支合法。 | P1-9/10；说明非每项都已登记/完成，不把 schema 无生成值用作恢复。 |
| C15 续派先登记时序 | O:38 “先登记本轮 key 到原会话，再按宿主状态对账”；O:15 通用新建路径正确。 | D:301–371 先重验/确定目标/observe，existing live/ours 再读 receipt，某些分支只在证据足后 ensureMapping（D:424–462）；不在未知会话直接登记或投递。 | 新 topic 据实际分支写，保留锁序/防重；不改宿主状态机。 |
| C16 缺映射与断链重建 | O:39 似乎映射缺失也可证明不存在后同 ID fresh；提到 replace-owner 入口；O:38、15 混合“同 ID 重建”与断链。 | D:338–339 缺 expectedAgentId 直接 recover，不能靠零映射自动新建；已知 expected ID 且确不存在、未登记普通续派时 D:361–369 改新确定性 key ID；已有注册确无记录则同已登记 ID 重建；显式 reset/released 另走确定性新 ID。CLI 21 命令没有 replace-owner。 | P1-7 新操作树准确分流；不加 replace-owner/猜 ID 功能。不承诺物理已停止。 |
| C17 标签与锁名 | O:104 “简述含包可省 @包”、O:102 侧栏截断 32 字符且简述殿后；C:6552 写 dispatch-<key>.lock；D:207、C:6532 词数/#限制。 | D:39–49 多包总拼 @包，note 无机械词数/#过滤，缺省 task-role-rN；S:32–36 key 经 SHA-256 文件名；真实 UI 截断长度仓库未核。 | P3 词数非阻塞只记录，不修改；新帮助不写未证 UI 长度，不把标签作寻址；锁仅说明序。 |
| C18 默认归档 | O:59 问是否 archive；C:6423–6437 仅说明只读/partial、当前总览 C:6705 不披露删除；SK:64 路径导航。 | C:4393–4450 清除 reports/snapshots 等、不能 restore，未完成裸调用即可 partial。 | P0-2 最小只读披露与布尔确认；无额外指纹/流程拦截，真实用户核后执行。 |
| C19 restore list/版本 | O:73、C:6282–6305、6700 称 list 纯只读、只列可验证非作废；默认“最新未作废”可能误取历史。 | C:3516 repair:true、3583–3586 坏版本在 versions；S:360 写索引；C:3628 默认匹配失败回退候选；C:3616 裸 ID 也匹配。 | P0-1；只读/可选版本集合准确，默认当前阶段有效清单，不会改登记。 |
| C20 refresh 真条件 | O:74、多包选择描述；C:6446/6465 漏单 Owner 禁 --package、非空清单和评审在途；路线图称拒签。 | C:3650–3652,3686–3710,2879–2880,3002–3004；现签但确认被阻；无可验旧摘要与无报告的区别，卡 beforeSha256 可 null。 | P2-16；准确说明原可签但不可确认、已有取消/结束/重验出口，不新增拒签；O:52 展示规则正确保留。 |
| C21 决定 ID 与修订 | SK:64、C:6052,6694 漏单张 round-limit 强制 ID；C:6054 只写三个 amend 字段，O:92 只强调裁决。 | C:3249–3261,3282–3294、4202–4213 九新/四旧全字段。 | P2-12；多卡、迟到拒、原 ID/原选择；不改合法历史卡。 |
| C22 gap 唯一/配对 | C:5804,5866–5868 与 SK:67 的用户答复纪律未提示重复 ID；帮助声称 answer-gap/answer 成对。 | C:2079–2087,4136–4157 重复可过、单 answer 静默忽略。 | P0-6；唯一与成对校验、不猜答；不全面封锁旧历史，留原卡合法出口。 |
| C23 deliver 完整清单 | O/SC 正确以报告消费；SK:79、C:6137–6139,6706 兼容重复/CSV，承认空格多条丢首项之后、无逗号名路径办法；成功凭据漏 reportId/ver。 | C:23–26,102–125；I:343–355,465–476 注册全清单，遗漏真移出，报告 accepted 不一定有 ok。 | P0-3/4、P1-10；JSON 完整清单及防静默，回执详列。 |
| C24 review scope 与双结论 | C:6707 scope 像必填，细分 C:6151 可省；C:6217 “必须使用 scope”、6219 泛称 recommendation=rework 及 pure accept；SC:31、SK:79–80 主要写返工规则。 | I:617–669 only must-fix 条件必 scope，Expert 裁决按 verdict；accept×rework 合法有 must-fix；rework×待决实际不要求。I:643–644 risks=[] 可接受，Challenger verdict:null 实际同缺（不推荐）。 | P2-13；完整 15 格及角色分流，现行校验不放弱/不加无关约束。 |
| C25 迁移范围/回执 | 总览 C:6704、C:6384–6399 只赋号、冲突卡及幂等。 | C:3896–3903 仅最近阶段之后赋号；C:3971–4076 protocol-migrated/新快照/索引，halted/skipped/awaiting-user 都不可算完成。 | P2-15；明确写盘及停滞/恢复。 |
| C26 route 签发/依据/误参 | C:6408–6419 说 skip 非空；C:6696 仅可选 basis，F:204 恢复指引写 --route run 或 --route skip（实际不是相同字段）；O:47–57 主要决定卡，缺 route 无 ID 分流。 | C:4080–4094 skip 仅 !basis、旧决定覆盖、无外部运行；run/dispatch-plan route blocker 给无 ID next=route（C:2286–2290,2710–2716）。 | P2-17a 及 P1-10 修文字与值校验、保旧记录；仅校依据、保留旧记录并取最新普通值，不深入消费/回流/替换；路由不等于用户批准外部动作。 |
| C27 release-writer 撤销 | O:68 正确两形状；C:6353–6381 notes 把复用检查泛化为所有模式；C:217 缺证据 fix 通用 quote+reason。 | C:5325–5328 revoke 禁 quote/method，C:5348–5359 撤销分支在之后复用检查之前返回。 | P2-17b fix；保持原撤销条件，分别列模式。 |
| C28 dispatch-abort 可用条件 | O:15、C:6347–6348 白名单预检，说明内部使用，但 C:6702/错误修复可能让人手工回收；help 未解释可选 code 无 CLI 枚举。 | D:470–475 宿主白名单过滤；C:5297–5320 CLI 仅事实条件，不机械认证调用者/预检码。 | P1-10 与 P0-3 指内部并保默认，不提供手工结清未知会话步骤。 |
| C29 init/规则旁路/结果 | RU:50 同称 .default.md/.new.md 由 init 写；C:6699 概括安装/同步；SK 可按已装目录猜资源。 | C:5487–5491 当前只写 .default.md，规则忽略两种；C:5549–5603 默认保已有不证同版，ok:true 可 unavailable、rules 独立，force 不覆盖用户修改。 | P0-3/P1-10 准确帮助，保留旧旁路识别及用户内容；不修改 clarity 源或用户规则策略。 |
| C30 帮助与旧文依赖 | SK:30–40 支持按需入口；C:6489–6562 默认整篇 O、缺资源返回不可用，C:5674 CLI help -h 别名与原生严格白名单不同；旧文件不是当前宿主实际资源保证。 | C:5648–5661,T:72–92,6489–6562；L1 总览仍长。 | P1-7 和 P0-3；topic 变自足，严格只读形状明确，真实 lead/clarity 来源诊断保留。 |
| C31 终端/原生根选择 | T:1–2 的注释宣称只来自会话 cwd，SK:44 原生参数透传；旧文未列终端全局参数和根优先级。 | B:5–8 存根选择，T:20–28 透传子进程环境；B 的首 token 搜索会误吞业务字面值；根选择优先级/会话 cwd 是既有行为。 | 仅按 P0-3 的真实选项位修复误吞值；盘点现有根选择差异，不新增根限制/隔离或环境剥离，不改变原根语义。 |
| C32 自动派单的交付指令 | C:1955 deliverCmd 与 C:1988–1994 baselineList 仅旧 --paths/CSV，C:5221–5223 dispatchExample 另硬编码；单命令帮助不能覆盖这些自动提示入口。 | C:2024–2038 新增量/全量共用尾段，而 C:618–633 已冻结正文原样回读；新增 --paths-json 需同时替换新生成提示，不可追改旧正文。 | P0-4 波1共用模板/示例接缝、波2成员组填词及四问；新 key 提示一致，冻结旧 key 的正文与摘要不变。 |
| C33 活动与历史归档名称 | AGENTS 规则1 的项目内任务名唯一与帮助容易被理解为跨归档强制拒绝。 | S:85–117 开单只检活动任务目录；C:4373–4392,4401 归档时目标并存拒；未见 open 查 archiveRoot 的守卫。 | 不宣称开单会机械拒所有历史名称；建议不复用归档名。P0-2 保持归档冲突保护，不扩大命名生命周期。 |
| C34 stop 与批数组名称 | 原生 schema D:79–80 暗示 dispatched 已发送、inflight 由 wait-inflight 唯一决定；旧文简述不含新派旧轮等待回执。 | D:514–521 isInflight 决定数组，新派发生 wait-prior-turn 也可 stop:wait-inflight 并带 dispatched；D:103–109 部分失败/全已报告 recover。 | P1-9；schema/专题/等待文案据实际数组与逐项凭证，G5 按真实组合测，不改对账算法。 |

**只记录、不额外修复**：① 旧任务 route SPEC/E2E 的全工作流边选择有更大边界：内置 W:14/18/19 的 route 标记与 W:25–28 的 design-review SPEC 出边不是同一处，C:2653–2668 只按 stageDef.route 取决定/edge；因此不宣传“任意阶段登记 route 就保证完整 SPEC 流程通过”，本轮明确禁止猜路由消费/跨阶段回流重判，不借 P2-17 扩改走边或接入外部 SPEC Provider，后续独立规划才定。② dsh settings 候选 schema 的 effort 非空但 M 禁 none（§2.5）；当前以运行时 unresolved 为准，此为输入层/语义层差异，不单开外部配置页修法。③ O:1 已测宿主版本仅历史报告，目录截断、宿主默认深度/允许列表/选模与冷恢复的真实运行状态本轮没有外部宿主源码/实测授权；保留能力边界，必要的隔离宿主 schema 接缝在任务2验，不声称所有版本。④ P3 挂起评测 truth.mjs 的否定句拦截由路线图 8、35 行记录；本轮不读/改历史评测，不补造 P3 实测。SC 中验收分流、成员不越权、固定职责、原话与历史卡/展示规范，RU 中规则三层覆盖、同源 clarity 诊断及角色/Lead 规则界线，与当前工具方向一致（参见 C:223–249,6569–6686,6892–6918）；不因没机械强制就删掉业务纪律。以上冲突/遗漏为本任务可核的全部接口事实差异；外部宿主私有/未读环境不是额外断言。

### 8.1 旧参考信息负载处置（不复制为新文案）

以上是接口事实冲突台账；以下只说明已有知识不再在哪一层重复发送、仍由哪个新层承载。

| 旧编排位置 | 取消的重复/不可靠内容 | 新帮助保留的语义和落位 |
|---|---|---|
| 3–34 身份、分工、推进、通用规则 | 重复系统、主 Skill、原生描述的整张分工表和开工流程；topic 不读全文；旧“开工 tw help 读总则”改为 lead 主题。 | L0 S0/M1–M8 保留角色隔离与只读助手；一次推进至波/停止、逐项回执、无确认前不创建、续派冻结原文和无需重复规则；T-dispatch 明确原生/终端差别。 |
| 36–45 详尽续派/修订流程 | 删除模型无需执行的锁/哈希拼装、宿主逐步伪代码；旧文“登记失败可手工补登记”的简化不能覆盖当前账本损坏守卫。 | T-dispatch-6～12 保留本轮/旧轮/未知三种等待、真实收单与模型冻结、同父/异主/未知、非恰好一次风险；错码 L4。成员同 key 修订按版本；旧 respond 已发不自动更新意见（M11b，Lead 收到实质变化先停并协调新评审）。 |
| 47–60 stop 与完整卡 | 不再每个主题重复全部卡面条款；只从 lead decision 取全套卡规则。 | K1–10+固定 hint：事实版本、合并来源、选项原值/原话、前置、多卡失鲜、无 ID 受阻/route、旧卡可验证才兼容；保留静止不轮询、不阻塞式代答。 |
| 62–75 作废/基线恢复 | 不在编排主题重复每个参数及日志号，按 retire/release-writer/restore/refresh 查询。 | 整波作废、回退报告非回写字节、旧写者实际核实和失效；保留恢复原字节与用户授权刷新待审的区别、禁止无证摘要、所有评审与门禁字节/身份新鲜度。 |
| 77–84 分包 | 删与 plan 帮助、拓扑和场景重复的 JSON 样例和“每成员八视角”误读空间。 | E-plan 精确 ModelRef/tier/默认，互斥无环、模型固化、完整验收、合法恢复顺序；M6/M7 保留按风险选择审查和真实依赖。 |
| 86–98 选模、配置/普通委派 | 不把真实 profile 候选常驻、手写标签或宿主底层字段；安装升级/旧配置备份是维护说明不进入每次任务帮助。 | roles/plan/models 三形状完整；默认策略与用户修改分开；普通委派原生并守宿主允许列表/精确查询/深度。旧配置迁移备份和所测宿主版本仍留参考/维护说明，不虚称新帮助实测所有宿主。 |
| 100–111 标签 | 删除尾部截断长度、阶段缩写全表、标签样例等非操作必须内容；P3 不实现词数校验。 | note 短建议、默认任务-角色-r轮、自动标签，仅显示，实际身份来自 key/sessionId。 |
| 其他 references / 主 Skill | 旧 Skill 重复命令大全/长 JSON、多个角色/场景的详细说明不随每角色重复加载；旧资料不改、不作为盲测阅读入口。 | M1–12 入口与决策，L2/L4 全量参数、规则按需/自动适用短段；固定派单含现行验收合同与真实原话按原冻结规则送达；设计、安全、工程规范不因短化失效。 |

保留四类不可丢失边界的核验：① **人工确认**（K1–10、现行固定 hint、不改 facts/choices 与指纹）；② **静止和健康等待**（S0-2、T-dispatch-4～8、M8/M10；待答本任务不调查、不派发、不轮询、不代答，仅新的相关用户输入恢复，非用户通知不恢复；健康在途不同于人工待答，不声称通知必达、不让等待合法化扩权）；③ **旧写者释放**（S0-3、retire/release/abort、L4 逐项错误，作废非撤权、后续活动失效）；④ **盲测**（仅精简 Skill、原生工具描述、tw help 各层和实时报错可取；模型禁止读源码、references、docs、.team-work 内部事实/历史和调用其他主体代解题，保持原有合法业务文件/验证路径不扩大权限。任务 3/4 才实现和验读封锁；任务 5 实机后才决定旧参考去留）。不以“参考资料保留”掩盖新帮助不可达，也不因阶段设计而执行盲测。

## 9. runtime-v3/help/ 深 Module、四路实施接缝与一致性机械门禁

### 9.1 推荐拆缝及 Interface（均为拟议）

当下 checkFlags、COMMAND_SPECS、collectFlags、collectList、twInner switch、COMMAND_HELP_DETAILS、helpCard、fixHint 均耦在 cli.mjs。仅把长文本挪到文件并不能消除两张参数表；改一 flag 仍可能忘 help 和原生降级白名单。推荐 1 个真实参数规格源（parser 使用而非另一套宣称的 schema）、只读帮助编排 Module 和纯错误呈现 Module。业务校验、状态与写逻辑仍留原 Runtime，帮助不自己推导状态/权限、不触发写盘、规则按原读取方法注入。调用者只需要很少方法，所有命令渲染、示例、错误修复集中在各自文字文件。与已冻结确认事实和领域校验的接缝不移动签发逻辑。

拟议目录与职责（合稿定稿，不是本轮新增文件清单）：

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
| help/contract.mjs: COMMAND_SPECS、GLOBAL_SPECS、HELP_TOPICS | 每个实际 flag 的 arity/single-repeat/enum/requiredWhen/forbiddenWith/legacy-rejected/internal，含 CLI 与原生共用的 parseWritableEntry(token)→{path,artifactKind} 和 encodeWritableSpec({path,kind})→token（原生 trim、非空及末冒号无损；反解 artifactKind 对应原生 kind；实际路径合法性仍由原 CLI validWritableSpec/文件校验负责，不新增原生路径/权限校验），以及合法帮助字面值位、模式、内容组；用于真实 parser 和 help usage/参数索引，不是平行校验。全局根按原优先级和原生 args 透传，只修真实选项位误吞值，不增根限制。新增旗标仅 paths-json、无值布尔 confirm，route 仍原参数。受支持档位、默认阶段及标准产物提示取既有定义，kind 不新增枚举；动态授权/状态仍由业务处理。 |
| help/parse.mjs: parseCommand(argv)、classifyHelpQuery(argv)、isStrictReadOnlyHelpArgs(argv) | 纯 argv 消费，返回互斥的 help/command/{kind:error,code:USAGE,issues}；先帮助分类后业务，无任务/配置/写盘。统一严格白名单，不把任意含 -h 降级为帮助，保留合法文本/路径值位。handler 只收规范 values/flags，不再重扫原 argv；实际终端全局字段单列在解析结果 global，供 bin 按原优先级选择根并把同一规范结果交 CLI 内部执行入口；公开 tw(argv,opts) 和 opts.projectRoot 仍兼容、复用内部执行入口，原直接模块 API 不新增根机制。严格原生配置失败降级仍按原 args 精确形状。旧 KNOWN_COMMANDS/classifyHelpQuery/isStrictReadOnlyHelpArgs 从 CLI 兼容导出。 |
| help/index.mjs: async getHelp(query,{projectRoot,packageRoot,userRulesRoot,readFileFn,readdirFn,readStaticFn?}) → JSON | root/command/静态 tw-dispatch 不读任务/旧参考，缺配置也能读。lead/clarity 调既有实际规则选择器，保留读失败/标记诊断，返回真实来源；帮助不新增业务授权。缺资源明确 complete:false/diagnostics，不能回退长旧文。 |
| help/content.mjs: loadHelpGroup(group,{packageRoot?,readStaticFn?}) → {data,complete,diagnostics}；nativeDescription(name) → {description,parameterDescriptions,outputDescriptions} | 固定组，纯同步按需读静态 JSON，测试注入同步 readStaticFn，校验组结构只做一次实现（rules 仍使用原异步读接口）；topics.json 提供 P-* 文案及 topics，nativeDescription 名称只 system/tw/tw-dispatch，system 只用 description，其余两个字典按真实 schema 键映射文案，不定义参数类型。settings 与原生工具均消费此接口。member-hints 在生成新 key 时经同一 loader 读固定 member-review 并取 dispatchNotices，不重渲染历史正文；缺件最短安全导航，无请求指定动态路径、远程查询或真实模型值缓存。 |
| help/member-hints.mjs: renderMemberActionHint({task,key,role,outcome?,hasWritable?,baseline?}) | 仅读入实际派单事实/已验证完整清单条件和统一 contract，按固定成员组 dispatchNotices key 生成操作提示、基线说明和 dispatchExample；缺组数据提供准确最短导航，不影响业务派发。返回 {actionHint,baselineNotice,dispatchExample} 三个展示字符串，baseline 来自实际报告与完整清单；非 Owner 的原 review 合同不变。只为新 key 生成，历史冻结及两个摘要照原字节读取，不算新授权。成员组 key 由波1冻结、波2仅填词。 |
| 每组静态数据 | {commands:{name:{summary,parameterNotes,branchNotes,examples:[{id,args,preconditions,bind?}],notes,seeAlso}},fixes:{code:[{when,fix,example?}]}}；参数文字引用已冻结 flag/P-* key，usage/required/repeat/type/default 来自 contract。args 是真实字符串数组，preconditions 和 bind 为提示/隔离测试夹具，不作额外工具参数；原生对象例也为纯 JSON。每个 code/branch 有唯一组负责。成员组另有 D-deliver 五 key 的 dispatchNotices，与命令参数同源，首次/续派动态注入真实事实。topics/native 放共享字段及平台错误数据，不在组文件手写 parser。 |
| help/errors.mjs: renderFailure({command,code,message,reasons?,issues?,operation?,surface?}) | 仅按结构化问题及静态内容呈现，不读任务/配置；issues=[{flag,path?,rule,expected?,actualType?}] 及 operation 来自产生失败的具体分支（rule 即本文 reasonTag）。按具体分支、命令/码、公用与安全兜底顺序输出现有 envelope+fix，有界错误文本；不解析旧 message 猜事实，不回显整段业务输入；不删 code/reasons/逐项收单证据。业务卡 blocker/recovery 可复用 fix 数据，不能改事实与选项。 |
| 现有 rules/业务模块 | 完整意图、批准指纹、锁、writer safety、报告/派单字节校验保留。错误只增结构化原因接口；状态卡 facts/choices 不过帮助模板。resolveLeadGeneralRules/resolveLeadRules/inspectClarityHelp 保持原来源和诊断 Interface。 |

依赖只向下：contract/parse 无业务 I/O；index/errors 消费 contract、content 和既有 rules；member-hints 只消费 contract/content 与当前真实派单参数；CLI 解析、执行后交渲染；DSH 只消费 parse 的严格帮助分类与 native 描述/错误呈现，不从帮助读任务状态或反向导入 CLI。真实原生 JSON schema 仍只描述 args 或 task/note/writables/userDirection 及实际回执。波次1固定纯 JSON 内容字段/键，并使新 Module 可导入、可用注入夹具验证；波次2各静态组独立编写。小 Interface 同时支持 21 命令、两工具和全部 fix 的测试，集中规则与合法例，不引入第二份权威事实、schema 库或后台帮助设施。

**数据与装配定名。** COMMAND_SPECS / GLOBAL_SPECS / HELP_TOPICS 是唯一真实选项语法；command ID、flag、topic ID、字段类型、条件/默认、固定错误标签归它，JSON 内容不定义第二套规则。root 的 commands 和细分 summary 取对应组同一 summary。topics.json 独占共用 P-* 字段、H1、T-dispatch、K 导航；native.json 独占 S0 系统/工具/参数短说明与平台错误文案；三个命令组各自包含其说明、notes、branchNotes、examples、seeAlso 和 fixes。dispatchNotices 固定五键 D-deliver-base-none、D-deliver-base-kept、D-deliver-base-empty、D-deliver-call、D-deliver-example（§6.1）；波1锁定键和生成器、波2只填词。例库 id/args/preconditions/bind 内部供渲染和验证，不是新工具输入。

**错误与资源恢复。** rule 即稳定 reasonTag；operation 区分 release/revoke 等同码分支，surface 区分 CLI/native tw/native tw-dispatch。固定匹配键为 (surface,command,code,rule,operation)，本次新增/修正的具体分支在所属命令组登记一次（原通用码保留，按实有错误选，非新增拦截）；共用 CLI 语法/未知导航等公用码文案归 topics.json，原生平台共用及逐项 TW_* 文案归 native.json；透传的业务拒绝优先使用原命令组 fix，不重覆盖。errors.mjs 按具体分支→命令/码→共用→最短安全兜底选择，有错误指路的实际可用性及歧义由 G6 检查，不为覆盖虚构错误新增拒绝。HELP_TOPICS 固定 7 条路由（tw-dispatch；lead 总纲及 3 时点；clarity 两专题），不把用户字符串当文件路径。原事实、选项、收单凭证不重算，错误附在实际失败位置，保留安全前置、不正则猜 message。仅波1、波2 的中间态允许文案组暂缺：公共语法查询与合法执行、冻结派单回读仍工作，帮助 complete:false/diagnostics，描述和新成员提示降为最短准确导航（固定系统段即使阶段性缺 native 文案也保留原角色、确认、S0-2 待答安全底线）；不得读旧参考兜底、不得让缺文案成为业务门。波3验齐所有组、键和引用才进入实施验收或发布准备。删除该 Module 会令参数、模板和诊断重新分散至 CLI、DSH 和测试，故其深度来自共用语法、呈现及真实规则读取，不另造状态机。

**兼容影响（批准时需明确）：** 新帮助允许有目的的呈现字段收缩：总览 commands 仍同键、topics/notes 保留，complete 指静态帮助目录成功；不读规则，故不发假空 leadGeneralRules/leadGeneralRulesSources，明确导航 tw help lead，真实规则正文/来源/diagnostics 仅在该主题。lead decision 单份 sections（及 confirmationFactsHint）替代重复 rules/text；dispatch/progress 单份 text+来源；clarity 单份 sections[].text+sources/diagnostics，不再同时回 formatted 及合并 text 副本；tw-dispatch 移除 packageReference.content。状态、报告、决定卡、自动呈现与既有规则选择器的业务输出均不因帮助改版而变。源码核对：旧测试 tests/runtime-v3-dsh.test.mjs:1001–1019 明确断言 packageReference 原文、总览与 lead 相同正文；tests/runtime-v3-rules.test.mjs:1028,1089,1149–1172、tests/dsh-plugin.test.mjs:548–549 有实际规则合并/来源和总览消费者。波次 1 独占已有测试的**帮助呈现专属断言**迁至真实主题或过渡注入夹具，波次 3 以新增总一致性测试验最终内容，规则内容/用户覆盖/降级/无重复/固定 hint 检查不删。其他生产消费者及仓库契约在波次 1/3 全仓按字段引用复查；旧外部 CLI 帮助 JSON 的未知消费者不宣称全面兼容，保留同命令发现入口/业务字段，升级应同时带对应包和主 Skill，旧 Skill 引用总览的使用者按新导航查主题。不是旧任务状态迁移。

### 9.2 任务 2 实施分包（建议精确可写范围；不是本次实际派发）

波次 1 单 Owner runtime-bugfix-and-split：先按 §3 修 P0/P1/P2 运行时行为，单一参数规格含新 --paths-json、--confirm、原生 none 与严格 flags；完成全部接缝和内部问题标签、可构建且测试可调用的临时帮助挂接；独占原有派单三生成点与冻结摘要保护的适配、原生入参无损校验和回执 schema 说明接缝，波2不回写执行源码。共享 schema、公共导出与装配在波次 1 冻结；波次1独占已有 parser/绑定测试适配，编排不另造能力；单独保存修复/拆分各回归，不能让现有 help 宣称未实现功能。仅实现本轮实际批准的真 BUG/防死门修复和帮助重构；不得借重构扩大异常拦截，现有守卫/合法恢复保持。若任一修法有未批准实质争议先停并请示，不造平行设施。

| 波次 2 包 | 独占可写模块与覆盖 | 读接口 / 交付标准 |
|---|---|---|
| help-lifecycle | runtime-v3/help/lifecycle.json | 8 个命令 open/intent/roles/plan/dispatch-plan/run/decide/route 的参数、示例和实际分支 fix，含全部 amend、模型三写法与直接授权；读冻结 parser/shared key，绝不再改 CLI。 |
| help-member-review | runtime-v3/help/member-review.json | deliver/review 全输入、收据、完整清单/逗号、15 格矩阵与 scope/基线纠错；成员组填 §6.1 D-deliver 五 key 与例库，波1既有生成器按固定 key 消费；从共用形状/实际 intake 原因标签读，不改 intake。 |
| help-recovery-ops | runtime-v3/help/recovery-ops.json | 11 个 gate/models/init/restore/refresh-artifacts/retire/release-writer/dispatch-abort/migrate/archive/agent-map 全参数/例/前置/状态回执，特别 8 个低频；读冻结接口、不改业务。 |
| dsh-and-skill-sync | runtime-v3/help/topics.json、runtime-v3/help/native.json；dsh/settings.js 的 L0 文字调用接缝；skills/team-work-v3/SKILL.md | 唯一共享 P-* 文案 Owner，L0/L1/主题/L3 及平台 fix ；源点固定读取规则/短段，原生参数/回执与波次1已经接入的 tw-tool/tw-dispatch 描述读取接口一致（本包不再写这两个文件），巨文读取已由波1移除，本包填静态短专题；本包不改命令帮助文件、规则权力/独立 clarity 或历史参考原件。 |

原 roadmap 的前三包标成 8+2+10 只有 20；实际 21（help 导航另算，不是第 21）。按上表 8+2+11 并由第4包负责总览主题，确保低频 agent-map 等不掉队。四包只有事先冻结的接口和共用 key 依赖，不写同一文件；波次1固定共用 key/字段并以只读测试桩验证装配，不写波次2独占的五份 JSON；波次2由第4包填写共享正文；按同一加载器合并各固定组，波次 3 查全量，不允许通过占位、未知 key 或“以后补”进发布。各包可加独占定向测试文件（命名由 Lead 在正式计划确定），共享 test helper/manifest/文件清单只由单一汇总包更新；不在本任务创建任何这些文件。

波次 3 impl-verify：唯一汇总 Owner 通过原包合法返工关闭接口/接缝缺陷，独占新增 parser/help/example/原生描述/规则输出总一致性测试与 docs/file-inventory.json（新增或迁移必须同步）；包 JSON files 已含 runtime-v3/，确认打包实际含帮助模块和完整规则资源，保留现存 reference 不提前删；全仓 npm test、必要隔离非模型验证通过后进入独立评审/Expert/用户实施验收。失败定位到所属包和固定 Interface，先保留最后有效制品，不用改授权/弱化检查换通过。

**跨波次可写范围约束。** 以下是任务2建议非当前派单。全计划路径互斥。波1 独占现有 CLI、Store/Intake、gate（实际路由末匹配与 fix；Store 已保序则只回归不改）、必要的现存 intent/domain 校验、bin/tw.mjs（只修真实选项位）、dsh/tw-tool.js、dsh/tw-dispatch.js（仅本次已证接口/回执），以及六个 help/.mjs，共用解析及必要回归；不写波2五个 JSON、settings.js 或主 Skill，不改路由走边/状态机或宿主创建算法。波2 精确文件以上表为准，各包新增定向测试不同文件，不共同写 helper。波3 独占新增总一致性测试（建议 tests/tool-help-governance.test.mjs）及 docs/file-inventory.json；现 package.json files 已含 runtime-v3/，确需实际打包清单调整时由波3唯一最小同步，不顺带升版/安装。前包真缺陷按原包合法返工，不抢写其它包文件。

### 9.3 波次 3 机械门禁与本轮证据边界

以下是实施验收规则（任务 2/3–5 分工不混），不是本轮已通过的测试计数：

| 门禁 | 机械判据与失败处理 |
|---|---|
| G1 单参数源完整 | 比较实际 help/contract + parse 注册集合和 cli switch/动作注册、help.commands 键以及 21 单命令渲染；每条支持 flag 的 arity/repeat/enum/必填/互斥/默认与 help 同源；动态状态及既有嵌套 JSON/null/空默认按原业务语义标注，不扩类型拦截；废弃 --model-hint、run --writable、旧 open 列表标拒绝而不算支持。flag 变化必须同步原生映射和错误 fix；任一漏/多报失败。 |
| G2 help 零写与分类 | 无任务/配置/规则目录和坏索引、只读隔离根环境调用 root/-h/--help、21×双入口及所有主题，核实际任务/索引/日志/映射/配置字节与目录树不变（不只比 mtime）；全局 --project-root/TW_PROJECT_ROOT/cwd 优先级、合法值位不被全局扫描误吞与原生透传/会话 cwd 兼容；不增新的根隔离验收；原生配置读取失败时严格白名单可达，恶意或歧义值不能降级进业务调用；合法文本/路径恰为 -h/--help 的值位按现有业务语义，避免静默吞 flag/路径。CLI help help 未知，help clarity 无子主题拒绝；help --help 与带业务参数的 help 仅按分类和严格白名单原契约，不扩大配置失败豁免。 |
| G3 例库全量可运行 | 自动逐 E 和所有 help example 解析外层 JSON、argv 每项字符串、内层 JSON，使用真实 parser/CLI 在隔离合成项目与明确宿主替身上执行正例/负例；不能只解析示例 JSON。fixture 绑定实际 task/dispatchKey/decisionId/ref/source/sessionId（归档 confirm 无值，不绑定确认指纹），检查合适阶段、授权、真文件、旧写者、实际回执；预期“准备/待决/路由/只读/写入/拒绝”精确区分，不把 ok:true 当实施成功。输出要能复制到 native args/终端；原生例校验其对象形状和传参。 |
| G4 P0 安全与冻结派单 | 21 命令未知旗、重复单值、开关带 false、游离 token、合法重复；错误选项在业务调用前拒绝，不写业务事实；既有业务拒绝/迟到安全事件处理不变。restore --list 坏索引零写/坏快照分列、当前坏版不得误恢复历史、合法源恢复及旧 list/source 优先与裸 ID 兼容；archive 预检零删、真实删除/不可 restore 及 partial 披露，裸调用不删除，确认旗无值且按原归档保护/结果执行，已归档幂等；deliver 多路径、带逗号及原 CSV 分隔语义、完整清单遗漏显式、blocked 保留；新派/新 key 续派 prompt/promptFull 与 dispatchExample 采用 §6.1 新合同，分别走首派/已有清单/空清单、JSON/普通重复旗标/blocked，检查实际 parser 可达；既有冻结旧正文、promptFull、两个 digest 及实际冷恢复选择字节一致，旧坏冻结不冒充新模板；roles 坏表保留映射及 resolve 互斥、既有 set/clear 重复及其它历史操作顺序保留，单键显式无语义差异但实际清理坏值（storageChanged/repairedRoles），保留未获准其他原值、全量 resolve 清坏值、重复无物理写；gap 显式/自动 ID 碰撞与成对答复，旧歧义答复不误写且原有明确唯一操作、修订/终止等合法出口不封死。 |
| G5 跨端范围与收单 | 以 fake runTw 记录 argv，原生 writables 非空数组/none/[]/缺省及 direction 与 CLI 等价（除固定 managed-by/json）；逐字段 round-trip：普通项、平台合法 path 内冒号及 trim 兼容一致；kind 含分隔冒号/原非空条件不满足时指明数组项，拒且不调 CLI，不静默改字段；其它路径校验沿原 CLI，不加新限制。note 仅标签；内外已证 shape 与真实映射一致。输出 schema 枚举与真实 stop/nextAction 对齐，逐项 evidence/failures 不漏：新派入口 stop:null+dispatched（wait-children/recover）；新派旧轮等待 stop:wait-inflight+dispatched（wait-prior-turn，混合批也验）；原在途入口 stop:wait-inflight+inflight（按三 nextAction），其他静止 stop 不伪造数组。同批部分失败不被成功项掩盖；不改原对账算法。 |
| G6 真实错误指路与死门出口 | 以已存在/本次修正的错误发射点和结构化原因核 §7 的 code/修法，检验 actual USAGE、INTAKE_REJECTED 聚合、本轮真实 P0–P2 失败及防死门恢复，沿既有预检/会话及卡 blocker 回归。无需为未知或一般性异常新增拦截、逐项新造拒绝状态。每个 fix 指有效命令及可解析合法模板（无上下文则必要核实），不把原 3 KB 原文或完整 config 回显；使用合成 canary（长文字/未知键/括号）核诊断未泄露、多理由完整、重试可达且不绕确认。 |
| G7 审查/授权新鲜度与路由最小修复 | 15 格 Expert 矩阵逐格结论及条件校验；Challenger 非作者、只审有效交付包、must-fix 并集与 scope 合法；完整路径/版本/摘要、合同变更须重评/重裁/重批。确认卡 factsVersion/完整事实/choices/原绑定不漂移、多卡/旧坏卡/候选/刷新/恢复与 ID 不互换；静止、前置/失效均不派发。静态核 S0-2、M10、T-dispatch-4 已呈卡待答的四项禁止、不以非用户通知恢复、只凭新的相关用户输入恢复；不误限呈卡所需核验及其他独立任务。不新增授权或评审。P2 route 仅检查空白 skip 依据拒绝、有据登记、原参数/回执、旧记录保留及 gate/推进均取同 route 末匹配、锁内真实缺文件才默认空、坏/不可读不覆盖，旧单行、无 ID next=route 的正常退出保持；在既有可达边只验证选边取末匹配，不以未来路由消费/回流机制为验收。refresh 保留可准备卡/在途动态确认阻碍的既有分支，核实际确认拒时不改基线、原取消/合法结束后重验出口可达；不新增拒签或轮次规则。 |
| G8 资源/P3/大小 | help root 不读取旧参考；tw-dispatch 帮助注入旧 ref 读探针应为零（文件缺失仍得完整静态主题）；Lead 用户空覆盖/包默认/项目追加及同文时点去重非 ENOENT/ENOTDIR 诊断不退化；合成 Lead 规则空覆盖、定制层缺失或读取异常，核实际 systemPromptSection 固定 S0-2 仍含待答本任务不调查、不派发、不轮询、不代答及仅新相关用户输入恢复，M10/T-dispatch-4 同义可达不依赖可定制文本；仅静态/装配验，不增行为硬校验、不称模型已遵守。clarity public/review 真标记且短自动段唯一（原资源不改）。检查无重复全正文，提高导航/角色分流；按 §4/5/6 实际 UTF-8 字节数与改前同 fixture 比较，超预算说明实际不可删边界，不声称 token/盲测结果。扫描制品/example/fixture 无真实本地信息、无私有配置、无绝对环境路径。P3 note 词数、旧评测脚本等不实施。 |
| G9 集成与失败路径 | 公共接缝 import/打包资源/文件清单一致，npm test 全量回归（真实宿主测试未配明确标跳过）；测试优先通过真实入口，不保留“只验文案不验 parser”的平行测试。执行 §3 真缺陷/必修合法出口对应回归及现有 IO/并发/坏状态/幂等/旧任务回归，非死门一般防御无新增实现/验收义务，保留历史原证据；任何未验分支列未覆盖及后续方法。 |
| G10 盲测交接 | 任务 2 只做确定性测试；任务 3/4 另设计/实现纯盲测读取守卫与每分支合法状态生成、三态判分，零模型确认全夹具可达，任务 5 才执行实际模型并判断旧参考处置。不能提前运行批评测或让实际模型读源码补答案。 |

## 10. 证据、未覆盖与分稿处置

### 10.1 本轮事实证据（不是实施测试报告）

| 事实/探针 | 定位与结果 |
|---|---|
| 入口、解析、帮助各有命令表 | [cli.mjs:80–136,5611–5635,6730–6868](../runtime-v3/cli.mjs#L80-L136)；另见 [帮助命令集合](../runtime-v3/cli.mjs#L5611-L5635)、[实际 switch](../runtime-v3/cli.mjs#L6730-L6868)。业务 21 项，help 本身为导航而不计入 21；现有 checkFlags 仅 10 项。 |
| 整槽、认领、模型与阶段 | [intent-contract.mjs:22–161](../runtime-v3/domain/intent-contract.mjs#L22-L161)、[cli.mjs:916–951,1076–1185](../runtime-v3/cli.mjs#L916-L951)、[认领规范化](../runtime-v3/cli.mjs#L1076-L1185)、[dsh-map.mjs:48–76,97–186](../runtime-v3/dsh-map.mjs#L48-L76)、[配置](../runtime-v3/dsh-map.mjs#L97-L186)、[默认 workflow](../workflow/definitions/engineering.json)、[默认 policy](../team-work/policies/default.json)。 |
| 回执、拒绝、矩阵 | [intake.mjs:242–476](../runtime-v3/intake.mjs#L242-L476)、[评审校验](../runtime-v3/intake.mjs#L495-L692)、[评审回执](../runtime-v3/intake.mjs#L694-L733)；业务报告凭 accepted，不凭工具返回/会话完成。 |
| 原生端与规则来源 | [tw-tool.js:59–99](../dsh/tw-tool.js#L59-L99)、[tw-dispatch.js:187–259](../dsh/tw-dispatch.js#L187-L259)及其随后逐项对账；[settings.js:46–65](../dsh/settings.js#L46-L65)、[rules.mjs](../runtime-v3/rules.mjs)、[CLI 自动呈现](../runtime-v3/cli.mjs#L6895-L6917)。源码而非当前已安装的工具描述为本设计基准。 |
| 只读帮助实际调用 | 上游帮助分稿用 Node 模块入口 tw()，projectRoot 为仓内不存在的合成项目路径、userRulesRoot:null，包根当前源码，不读取真实任务/公共配置。遍历 KNOWN_COMMANDS，21/21 的 help <命令> 与 <命令> --help 均 ok:true 且结构相同。总览紧凑 JSON 13,248 B；tw-dispatch 主题 33,312 B，其中 packageReference.content 28,909 B；Lead general 4,276 B、decision 12,600 B、dispatch 885 B、progress 1,113 B；clarity public 4,554 B、review 9,119 B（含资源路径等元数据，实测仅保留长度，未记录环境值）。这些是改前观察，不是新帮助预算达标结果。 |
| 只读解析探针 | classifyHelpQuery / isStrictReadOnlyHelpArgs：help help → invalid/false；help --help → root/false（现有原生配置失败严格白名单比 CLI 帮助路由窄）；run --task demo-task --help → command/false；open --raw-requirement --help、restore --path --help --list → none/false（值位保留业务语义）；plan --packages --help、models --force --help → invalid/false。业务调用未执行。 |
| 纯函数实测 | normalizeModelRef({provider,modelName}) 接受；使用 model 而非 modelName、effort:"none" 均报 MODEL_REF_INVALID；validateReplace({acceptance:[非空文本],waivers:[]}) 通过，重复 waivers 条目报 USAGE。无真实模型请求。 |

- 上游审计分件的单次无写盘探针：KNOWN_COMMANDS.size=21；models 携未声明参数返回 ok:true（确认白名单缺项）；run --help 为 command/strict=true，intent 的 raw-requirement 值为 --help 时 none/false；合成 ModelRef 字符串拒、对象成功。tw help tw-dispatch 的旧 packageReference.content 28,909 B，审计分件按归一化路径计紧凑 JSON 33,231 B，帮助分件记录未归一化 33,312 B；两者路径元数据差不作节省对比。注入合成空档快照与 runTw 回桩验证原生缺省/[] 转发一致、字面 none 拒 TW_DISPATCH_WRITABLES_INVALID；未启动实际会话。
- 合稿独立复核：以不存在的仓内合成项目根及 userRulesRoot:null 调用实际源码模块，只执行帮助和纯函数。21/21 双入口均 ok:true、序列化相同，7/7 专题均 ok:true、complete:true；总览 13,248 B，派发旧参考正文 28,909 B。help --help 为 root/strict=false，help help 为 invalid/false，run --task demo-task --help 为 command/false，open raw-requirement 值及 restore path 值为 --help 时均 none/false，plan packages 值为 --help 为 invalid/false。合成 ModelRef 对象接受、字符串拒 MODEL_REF_INVALID。未触及活动任务或真实配置、无外部模型调用。
- 合稿直接复核 P0 入口/解析、角色原值/有效语义差异、恢复/归档及 P2 路由原写入/读取、原生数组/收单及规则返回字段；行号为当前工作树，不是已安装版或历史证据。本轮无写行为测试，历史路线图低频 8 命令零模型调用、多卡、多包返工与实机 S1/S2/S3/S5 观察保留原证据，不重新评价历史数据。
- 前两轮合稿静态核对了 21 个单命令、57 个 JSON 示例及所含 JSON 参数的语法；逐 Markdown 表核对列数、相对证据链接均在仓内可达，重点脱敏模式无命中。这里只证明示例字符串结构和文档链接，不证明拟修接口已可执行；有效业务前提须任务2 G3 用隔离状态回执绑定。

第2轮合稿返工独立复核：当前系统提示与包内 Lead 规则明确人工等待不调查，固定确认 hint 只写不派发、不轮询、不代答，且 Lead 通用规则允许空覆盖；上一版合稿缺失“不调查”的固定提醒成立。第2轮仅在 §4.1、§5.5、§6、§8.1、G7/G8 对齐既有语义及静态验收；未改分稿、原批准文件或产品，不引入新门禁或状态，也未运行实现后的等待行为验证。

第3轮按实际用户新合同，待两份修订分稿均正式交付后再读其全部内容并合并，独立复查 bin 根解析、registry 现有缺失/损坏守卫（C:711–754）、route 原写入/读者（C:4080–4094,2653–2669；F:197–221）、Store 既有决定合并序（S:323–331,362–367）及真正的选择/待决区别（derive:459–476）。确认只需口径一致的末匹配及普通追加、仅真实缺文件默认空；没有新增消费追踪或一般异常流程拦截的证据/授权。保留第2轮固定待答纪律。归档布尔预检、restore 既有兼容、roles 局部操作/旧 gap 出口、refresh 既有阻碍、native/CLI 根透传均按 §3.4 收缩；不是报告已实施。

本轮合稿静态已核：21 命令、34 条独立差异、55 个 JSON 示例（移除未批准的两个深入 route 例）、52 张表的列数及 292 个带四问的表格条目；无已撤回参数/错误码/接缝残留。只是静态设计结构和语法检查，不是修后业务行为验证。

### 10.2 实施前后的验证与失败处理

- §3 逐项验收方法及 §9 G1–G10 全为待实施验证。上游仅定位既有 [CLI 回归](../tests/runtime-v3-cli.test.mjs#L1362)、[DSH 回归](../tests/runtime-v3-dsh.test.mjs#L642) 等接缝；本设计未运行产品全量 npm test、实际宿主 literal union/schema 兼容、写盘/并发坏状态测试、盲测或真实模型。若宿主接口与目标形状冲突，禁止用 [] 假装 none 或另开工具，先报告实际阻碍、保留原件、按批准方向处理。
- 任务2 波3 必按 §9.3 执行全量真实入口、隔离坏状态及发布资源核验，记录实际通过、失败/跳过及未覆盖，安全/一致性失败不得进入验收；完整帮助可访问不证明模型一定选择正确。失败沿对应命令/包、最后有效制品恢复，不借改授权、弱化检查、伪造源或改旧证据完成。
- 任务3/4 单独设计、实现 21 命令全正反分支、8 个未测低频、多卡、多包 must-fix、15 格矩阵、已批准真缺陷、逗号路径、既有旧写者、最小路由登记与末匹配等夹具（不为未批准的异常防御/路由消费创造新分支）和读封锁，先零模型验证；任务5 才执行实际模型，按“一次通过 / 报错后一次纠正 / 失败”逐 case 记录，模型只取精简主 Skill、原生描述、现场 tw help 与报错，不直接读源码/旧 references/内部账本或让其他主体代解题。盲测具体预算和实现另行获批；本文件不授权提前跑批或删旧参考。

### 10.3 分稿定位与后续处置建议

- [cli-bug-audit.md](design-parts/cli-bug-audit.md) 是独立现状盘点、缺陷修法及冲突证据来源；其旧行为不等于目标接口。本合稿 §2、§3、§8 保留所需技术修法、兼容和验证，新增反证及接口统一以本稿为准。
- [help-tree-design.md](design-parts/help-tree-design.md) 是新写 L0–L4 文案、四问、例库及验收设计来源，不是旧参考截取。本合稿 §4–7、§9 保留并统一参数、错误、模块。两份分件同波独立审查后合稿，统一 dispatchNotices 五键、P2-14 计划模式、G4 冻结派单、G5 跨端范围与收单、G7 最小路由修复及 8+2+11 命令归组，纠正相对证据链接的目录深度。
- 建议两份分稿本阶段原样保留为审计来源和已交付评审证据，不作为实施时并行适用的规格或模型帮助阅读入口。任务2 不清理产品外临时草稿，不改旧批准原文；最终交接/归档且用户单独同意后，再归档或清理能确认不再被批准、运行引用的临时稿，不提前删登记制品。旧 28.9 KB 编排 reference 的去留由任务5 实测后决定，与分稿处置分开。

**人工批准口径：** 批准本完整文件表示同意 §3 的必要运行时修复与明确兼容变化、§4–7 的从头文案及安全约束、§9 的三波实施和确定性验收方向。不是本轮已修复或盲测通过，不授权额外 P3、独立历史问题、宿主升级/发布或降低门禁。经独立 Challenger、Expert 复核本稿再以实际 design-approval 卡绑定批准；当前用户裁剪版取代前版未批准的深度机制，不以分稿历史读法恢复范围；后续实质变更按现有授权及重批机制处理。
