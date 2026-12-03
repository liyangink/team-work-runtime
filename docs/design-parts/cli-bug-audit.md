# 工具帮助治理设计分件：CLI、原生工具及运行时缺陷审计

## 1. 建议与批准边界

**建议先消除破坏性操作、错参被静默接受、清单丢失和无效恢复路径，再以一份命令语法定义同时供解析器和帮助导航消费；业务含义仍由原运行时校验，不靠提示词代替校验。** 用户批准后，任务 2 的第一波一次处理解析/写盘/能力缺陷与模块拆分，第二波只在互斥帮助模块及绑定/Skill 中填写新文案，第三波核查一致性。这样不需要更换状态机、迁移所有历史任务或引入额外调度器。 本轮按人工门新授权收缩：只关闭已确认的真缺陷；异常拦截只有在会造成无合法退出/恢复的死门时才新增必修。已有正常授权、锁、路径/制品、有效评审证据、防旧写者及恢复保护不删除；未知是否是死门不能作为扩修理由。route 尚未完整规划，本次不设计消费追踪、回流重判或复杂替换链。

本分件承担 [治理路线图](../tool-help-governance-roadmap.md#L15-L35) 的 21 个业务命令（另有帮助入口）、两个原生工具、6 项 P0、5 项 P1、6 项 P2 的事实/修复规格、文档差异和拆缝。下文“现状”是本工作树源码及少量无副作用探针所得；“拟修”“验收”是尚未实施的规格，不能作为已具备能力。只改本设计文件；不修改历史批准方案、实机数据、独立 clarity 技能或产品文件；没有执行状态变更命令、全量测试、外部模型调用或盲测。未查看任何活动任务账本或真实配置，也未读取仓库外宿主源码。示例全用虚构任务、相对路径、`sample-provider/sample-model` 及合成值。

证据定位（以下链接行号均为当前源码行号，不是未来文件）：C = [CLI](../../runtime-v3/cli.mjs)，S = [Store](../../runtime-v3/store.mjs)，I = [Intake](../../runtime-v3/intake.mjs)，M = [DSH 模型映射](../../runtime-v3/dsh-map.mjs)，D = [原生派发](../../dsh/tw-dispatch.js)，T = [原生 CLI](../../dsh/tw-tool.js)，G = [意图值语义](../../runtime-v3/domain/intent-contract.mjs)，F = [阶段门禁](../../runtime-v3/gate.mjs)，W = [默认工作流](../../workflow/definitions/engineering.json)，P = [默认策略](../../team-work/policies/default.json)，B = [终端入口](../../bin/tw.mjs)，DS = [设置/系统提示](../../dsh/settings.js)。用 C:行号 等简记交叉证据。

## 2. 源码有效参数盘点（现状）

### 2.1 通用解析与形状，勿将偶然接受当作公开能力

- 实际命令集合由 C:5611–5635 和 C:6802–6858 交叉核对：21 个业务命令，不含 `help` 自身。当前帮助语法定义已有 21 项，实际强校验白名单 C:80–135 只有 open、intent、deliver、review、plan、refresh-artifacts、decide、restore、dispatch-abort、release-writer 共 10 项；其余 11 项缺同级检查。缺校验不表示其他旗标有语义。没有有效位置参数；旗标形式为 `--参数 值`，布尔为独立开关（不传 true/false），无 `--x=y`、短旗标业务别名。open/intent 固定二元对，其他命令通用读取会忽略游离 token、覆盖重复单值；collectFlags、collectList、collectWritable 又扫描整组 token，可能把值误判为另一旗标。证据 C:23–39、78–135、6730–6884。修复详见 P0-3。
- 表中 **必** = 业务必传，**选** = 可省，**重复** = 可多次且取全部；除明示重复者及帮助自身外，设计上单值只出现一次（现状非白名单中的重复可能被吞；不是兼容承诺）。所有 JSON 参数均为一个字符串 token，原生 tw 外层仍是字符串数组；无自动读 JSON 文件、无参数对象透传。所有涉及任务的命令除 open 的 `--name` 外用 `--task`（必），匹配 S:12–29 的 `^[a-z0-9][a-z0-9-]{0,63}$`；初始字符须字母或数字，长度 1–64。共同拒绝 TASK_NAME_INVALID、TASK_NOT_FOUND、STATE_CORRUPT 等；只读加载不自愈落盘，写命令的锁内修复例外（S:275–367）。
- 终端另有全局 `--project-root <目录>`（选，B:5–8），优先于环境变量 `TW_PROJECT_ROOT`，再缺省当前目录；现状按首次 token 搜索剥离而非选项位，未拒重复、空值等。本轮仅盘点这一真实选择机制；除统一业务选项位必要的解析外，不改变根选择的宿主/终端语义或新增根限制（差异 C31）。终端一律打印 JSON，`--json` 不是全局开关；只有 dispatch-plan 用它去掉 human 数组。B:10–17 根据 `ok:false` 设置非零退出码；成员成功回执不一定有 ok。原生不应据进程退出或平台消息替代报告登记。
- 精确帮助入口（C:5636–5791、6740–6754）：`tw help` / `tw -h` / `tw --help` / `tw help -h|--help` 为总览（最后一种 CLI 识别，但不在原生配置故障降级白名单）；`tw help <21命令>`、`tw <命令> -h|--help`；主题 `tw help tw-dispatch`、`tw help lead` / `tw help lead decision|dispatch|progress`、`tw help clarity public|review`。clarity 裸主题非法。合法业务旗标与选项位帮助混用且结构不歧义时 CLI 也返回帮助；非文本值位、非法结构混用拒 USAGE。字面值为 -h/--help 的既有自由文本/相对路径字段集合（C:5640–5644）：raw-requirement、answer、answer-gap、agent、objective、summary、reason、quote、note、basis、method、constraint、exclusion、scope-note、acceptance、add-constraint、add-exclusion、path、paths；这些在纯业务值位不触发帮助。原生降级严格只认总览单 token、两 token 单命令帮助、精确主题和三 token 的已知子主题，见 T:72–92 与 C:5648–5661。帮助不读取任务状态、不签卡不写盘；总览/lead 按需读规则，clarity 读包内真实规范，tw-dispatch 目前读整篇旧参考（P1-7）。

### 2.2 生命周期命令（8 项）

| 命令及用途 | 现状有效参数（除表内说明，均单值） | 约束、默认值、回执与边界 | 源码定位 |
|---|---|---|---|
| 1 open：开任务/准备意图，写 | 必：name、objective；选：entry、risk、raw-requirement、replace、user-direction、expert-review；重复：gap、expert-stage。 | name 须合法且活动任务名不重；objective 必真值（当前空白非空字符串仍可能通过，推荐非空白）。entry 指实际 workflow 阶段：缺省 research + 完整 workflow；显式 entry（包括 research）= through-stage 仅此阶段验收。risk=normal/high/critical，默认 normal；只影响 owner 档位解析，不自动覆盖已固化模型。raw-requirement 缺省空串，首推确认前必有完整非空白原文。replace 缺省各槽空；gap 默认 []；expert 无覆盖回策略；新任务语义版本 1、intakeVersion 2。constraint/exclusion/scope-note/acceptance 虽识别但非有效入参，新任务明确拒旧追加语法。返回 status:preparing / next:dispatch 与 roles、必要角色 unresolved，不在 open 签第一张确认卡。 | [C:2068–2127](../../runtime-v3/cli.mjs#L2068-L2127)；[S:85–137](../../runtime-v3/store.mjs#L85-L137)；[C:665–695](../../runtime-v3/cli.mjs#L665-L695) |
| 2 intent：修订意图，写/无变可幂等 | 必：task；选：objective、risk、raw-requirement、replace、answer-gap、answer、user-direction、expert-review；重复：add-gap、expert-stage；**仅历史旧语义**重复：add-constraint、add-exclusion、acceptance、scope-note。 | 省略字段保留。objective/risk 真值才改，raw-requirement 非空白才改；risk 同 open。新语义整槽 replace，旧任务只追加且去重，不互混、不自动迁移。add-gap 追加，answer-gap 选定 ID + 非空白 answer；现状仅 answer 会忽略（P0-6）。旧任务答复 trim，新任务保留原字面。expert 设置仅有意图保护的任务、在途 Expert 不得改。新语义实质合同变更守卫：不得已完成/在途/旧写者未核实/使现有有效制品失归属；生效后重审/重裁，即使字节相同。首卡前准备回执；已明确覆盖且无待答可直接登记，否则签/重签确认卡。 | [C:4099–4239](../../runtime-v3/cli.mjs#L4099-L4239)；[C:962–986](../../runtime-v3/cli.mjs#L962-L986) |
| 3 roles：查/改任务角色模型 | 必 task；重复 set、clear；选布尔 resolve；选 user-direction。set 为 role=provider/modelName[@effort] 或 role=tier:junior\|senior\|expert[@effort]；clear=owner\|challenger\|expert。 | 不带写设置只读，返回 roles、details、effortState、tierProvenance、unresolved、warnings、最近 5 条变更；正常 clear 删除键而非自动回落，resolve 按策略与本次快照重解析全部三个角色；但现先过滤坏角色、仅有规范化语义差异才落盘，单清无效角色或重解析仍为相同有效集合可能未清坏值；若同时有其他实际变化又会用规范化对象整体覆盖、无意删未指定坏角色；当前按 set→clear→resolve 顺序允许混用，最后 resolve 会覆盖前两者（P0-5）。同角色多次值现仍按 set 后 clear 的既有次序处理，本次不额外加一般性冲突守卫。set 的字符串以首 / 分隔 provider，最后 @ 分隔 effort；模型字段规范见 2.5。有已有会话的角色变更，下次续派按专用卡处置；任务原包级 model 不自动随 roles 变。需要的 owner/challenger 必须解析；Expert 按当前/前向可达阶段是否需要而定。坏注册簿读失败 ROLES_CORRUPT、写 AGENTS_STATE_CORRUPT。 | [C:4804–4931](../../runtime-v3/cli.mjs#L4804-L4931)；[C:711–791](../../runtime-v3/cli.mjs#L711-L791) |
| 4 plan：登记包计划或准备恢复卡，写 | 必 task；正常模式必 packages；恢复模式必 resolve-blocked + blocked-ref，选 packages（候选完整计划）；两模式均选 user-direction。 | packages 非空 JSON 对象数组，验收详见 2.5；不改同内容且无新授权证据时 changed:false、无计划事件、无受阻解除，带新的有效原话仍可能记准备/授权事实（不是普遍零写）。已在途禁止正常重拆，待决窗口有意图卡、轮次卡、部分可对齐合同卡、受阻静止等例外；完成的新任务拒。恢复只准备一个目标、锁定有效 blocked 版本，确认前不提交候选、不解除受阻，可能先需候选意图卡；细节 2.5。 | [C:4461–4796](../../runtime-v3/cli.mjs#L4461-L4796) |
| 5 dispatch-plan：推进通道，写 | 必 task；重复 writable；选布尔 json；选 user-direction；内部 managed-by=dsh-dispatch（当前任意字符串可进入标记，只有此值具有受控首派语义）。 | writable=项目相对路径:kind（最后一个冒号为分隔，kind 不能表达带冒号值）或单独 none；未传沿已准备/批准范围，单 Owner 首派没有范围必须声明（可 none）；后续实际派单可缩范围，扩展须核对完整授权，已有批准上界不会因本次 none 自动撤销。多包用 plan 中的 writable，其他波与静止/在途不会因随带 writable 自动扩权（不能将此参数当普遍计划修改入口）。userDirection 别名 writable 只对应当阶段单 Owner 字段；不认领此入口未写的意图/包字段。默认有 human 的 JSON，json=true 去人读附加。内部锁内推进多个纯过渡直至波或 stop；stop:null 才有新 waves；stop=awaiting-user/wait-inflight/completed/blocked/archived；含冻结 prompt、promptDigest、promptFull 等、modelRef、key、waveId、writerSafety。无插件终端由调用者投递登记；DSH 用原生派发。已完成/归档幂等，不再开波。 | [C:5040–5175](../../runtime-v3/cli.mjs#L5040-L5175)；[C:2555–2625](../../runtime-v3/cli.mjs#L2555-L2625)；[C:5200–5293](../../runtime-v3/cli.mjs#L5200-L5293) |
| 6 run：只读状态 | 必 task；没有其他有效业务参数（旧 writable 明确拒）。 | 不签卡/不作废/不落盘/不推进，按已登记事实推导 next、transition、在途、待决/失效列表、blockedPackages、journalSeq；未签卡只指路；归档返回摘要，无任务则拒。状态与真实宿主活动不同，不能靠轮询完成。 | [C:2151–2226](../../runtime-v3/cli.mjs#L2151-L2226)；[C:6813–6820](../../runtime-v3/cli.mjs#L6813-L6820) |
| 7 decide：消费用户答复，写 | 必 task、choice（实际原序号，当前 Number 转换后与 choices[].n 严格相等）；按条件必 decision-id；选 note；仅实际人门返工可带 user-direction（须含 amend）。 | 多卡、单张 intake、artifact-refresh、package-recovery、round-limit 均必须 ID；仅可核验的普通单张历史卡可省，始终推荐原 ID。拒错误序号、失效/矛盾/缺结构卡及前置未满足；不能拿新 ID 消费旧回答；同 ID 同选项重放不重复写。实际人工门 rework + 实际卡 ID 才可 amend，详见 2.5；note 非权限。人工门核摘要/评审链、前置及磁盘原始字节；变则重签或恢复；迁移、恢复、刷新、技术/额度/换模型各卡使用原选项。成功 next:run 是查状态指引，不是推进。 | [C:3211–3474](../../runtime-v3/cli.mjs#L3211-L3474)；[C:4202–4213](../../runtime-v3/cli.mjs#L4202-L4213) |
| 8 route：登记显式路由，写 | 必 task、route=spec\|e2e、decision=run\|skip；skip 必 basis=<依据>，run 可省。 | 不会调用外部 SPEC 系统或跑 E2E；只写 route 决定（当前 !basis 检查，纯空白可过、无幂等、旧同 route 行被滤掉，P2-17；旧参数与显式调用职责不新增模式）。现返回 next:run；真正推进仍 dispatch，门禁按阶段定义和路由记录判定。 | [C:4080–4094](../../runtime-v3/cli.mjs#L4080-L4094)；[C:2653–2674](../../runtime-v3/cli.mjs#L2653-L2674)；[F:197–221](../../runtime-v3/gate.mjs#L197-L221) |

### 2.3 成员（2 项）

| 命令 | 现状所有有效参数 | 约束、默认、回执 | 证据 |
|---|---|---|---|
| 9 deliver | 必 task、key、outcome=delivered\|blocked、summary（非空白）；重复 paths；选 checks(JSON)、unresolved(JSON)。 | key 是本人有效 Owner 派单；无默认 outcome/summary。paths 缺省 []，完整清单（非增量）；现按重复旗标收集，任一值再无条件按逗号切分、trim、过滤空段；单旗标空格多值丢尾部。checks 默认 []、unresolved 默认 []。详见下节 2.5。无合法范围的纯调查可 delivered 空清单；有范围则至少一文件；blocked 空清单且保留旧有效制品。稳定读所有文件原始字节、校验归属，在锁内提交报告版本与快照；同 key payload+所有字节相同幂等；不同可 ver+1，未作废旧 key 并非一律拒。成功凭据 accepted:true、reportId、ver、registered[{path,digest}]、manifest；有实际变化时 added/removed（可省）；幂等 idempotent:true；blocked 有 accepted:true 且 manifest 空（非移出）。拒 INTAKE_REJECTED/reasons，过时作废/已结清 key 亦拒（迟到活动可留安全日志）。 | [C:137–141,6848–6853](../../runtime-v3/cli.mjs#L137-L141)；[I:243–355](../../runtime-v3/intake.mjs#L243-L355)；[I:380–476](../../runtime-v3/intake.mjs#L380-L476) |
| 10 review | 必 task、key、recommendation=accept\|rework\|escalate、summary 非空白；选 findings JSON（默认 []），Expert 必 verdict JSON（无默认，Challenger 不应传，现状 null 等同无）。 | key 必对应 Challenger 或 Expert 派单；作废/结清 key 拒。冻结被审基线、当前已交付有效包集合、磁盘 bytes 校验。返工 must-fix/scope、Expert 双结论规则见 2.5；只有实际返工义务的 scope 并集才选择性重派。成功 accepted:true、reportId、ver、reviewedDigest；相同 payload 幂等标 idempotent；改变 ver+1；并非成功即独立审查已判 accept，更不能由 Lead 重写技术结论。拒 INTAKE_REJECTED，reasons 全量聚合。 | [C:143–148,6854–6858](../../runtime-v3/cli.mjs#L143-L148)；[I:496–669](../../runtime-v3/intake.mjs#L496-L669)；[I:671–733](../../runtime-v3/intake.mjs#L671-L733) |

### 2.4 查询、恢复与低频运维（11 项）

| 命令 | 现状所有有效参数 | 约束、默认、回执 | 证据 |
|---|---|---|---|
| 11 gate（只读） | 必 task，无其他。 | 以当前阶段已登记产物、真实字节、组合独立评审、所需裁决、路由和人门判断 blockers；不签门、不推进。任务不存在或事实损坏拒。 | [C:4254–4290](../../runtime-v3/cli.mjs#L4254-L4290)；[F:197–228](../../runtime-v3/gate.mjs#L197-L228) |
| 12 models（只读） | 无业务参数（不需要 task）。 | 读本次配置快照，输出 source、entryId、profile、tiers 三档 pool/首候选/来源与 warnings；缺/坏返回 unresolved，不猜。原生快照读取抛错时不是帮助降级，返回 TW_DSH_CONFIG_UNRESOLVED。 | [C:5381–5393](../../runtime-v3/cli.mjs#L5381-L5393)；[M:128–185](../../runtime-v3/dsh-map.mjs#L128-L185)；[T:71–92](../../dsh/tw-tool.js#L71-L92) |
| 13 init（写，不开任务） | 选布尔 force（默认 false）。 | 装载 .dsh/skills/ 下 team-work-v3、clarity-writing、clarity-review、clarity-guidance/output-standard.md 四目标；逐项已有默认 skipped，force 覆盖四目标而非清空整个技能根；先验证源/暂存/替换，失败回滚、回滚失败保留备份。独立同步用户公共规则目录：缺补齐、上版未改静默更新、用户改过保留并写 .default.md，force 不覆盖用户规则。返回 ok:true 可能有各项 unavailable/skipped，不能据 ok 判完整同版；rules 独立结果。配置仍由宿主管。当前 force 判全 argv.includes，错参 false 也覆盖，P0-3。 | [C:5395–5509](../../runtime-v3/cli.mjs#L5395-L5509)；[C:5510–5604](../../runtime-v3/cli.mjs#L5510-L5604)；[C:6846](../../runtime-v3/cli.mjs#L6846) |
| 14 restore（list 应只读，其他写文件） | 必 task、path；选布尔 list，选 source（文档互斥，当前并给时 list 胜）；缺两者默认恢复。 | path 按登记相对路径全等，不扫描目录。list 的 versions 候选从未作废 delivered journal 版本取，没候选才旧报告/索引回退；当前基线取本阶段各包有效完整清单；坏快照现也入 versions 并标 snapshotBroken/error；loadTask(repair:true) 过早执行，可能落索引。source=reportId@ver（list 提取）也实际支持裸 reportId 取首匹配；显式历史恢复只覆盖工作区文件、不变报告；默认无当前清单拒，但找不到当前候选会回退候选首（P0-1）。快照可 bytes-v1 base64+SHA 或旧 content+旧摘要；写前路径/符号链接、目标文件类型、摘要核验。回执 restored、source 或 fromReport、digest、可能 baselineMismatch / versions。已归档不可用 restore。 | [C:3482–3634](../../runtime-v3/cli.mjs#L3482-L3634)；[S:345–360](../../runtime-v3/store.mjs#L345-L360) |
| 15 refresh-artifacts（准备卡，非直接改基线） | 必 task、reason（非空白）；多包必 package（单 Owner 禁传）；选 paths-json（JSON 字符串数组）。 | 无有效基线时 paths-json 必传，否则缺省取本包当前完整清单；绝不猜扫描结果。列表必须非空、路径合法唯一、处于已批准范围、可稳定读取。已批准范围为空拒；旧任务绑定可核验范围、新任务完整当前确认须一致。相同候选重复签卡幂等，不同候选作废同包旧卡。签发 artifact-refresh facts/choices，待用户按 ID 决定，确认前不变制品。评审在途现仍可签但 readiness block，decide 拒确认，P2-16；确认时重验授权、基线版本、文件字节、前置、在途，单 journal 提交刷新报告与旧批准失效；非 Owner 轮。 | [C:3641–3764](../../runtime-v3/cli.mjs#L3641-L3764)；[C:2862–2881](../../runtime-v3/cli.mjs#L2862-L2881)；[C:2933–3005](../../runtime-v3/cli.mjs#L2933-L3005) |
| 16 retire（作废未结波） | 必 task、wave（wv+十进制数字，实际必须存在）、reason 非空白。 | 先全部 key 投递锁（字典序）再 task.lock，锁内重验；整波作废且保留历史/映射/磁盘文件，受影响包回退上一未作废有效清单；相同作废幂等；全已交付/结清波拒 RETIRE_SETTLED_WAVE，未知波 RETIRE_UNKNOWN_WAVE，波集合变化 RETIRE_RETRY。返回 supersededKeys 与 writerSafety；物理停写须另核实，作废不是停写证明。 | [C:3839–3875](../../runtime-v3/cli.mjs#L3839-L3875) |
| 17 release-writer（解除或撤销核实记录） | 必 task、key、reason 非空白。解除必 quote 非空白，选 method 非空白（缺省“人工核实停写”）；撤销选布尔 revoke=true，且禁止 quote/method。 | key 对应已作废的 Owner 派单，冻结 writable 可验证，能核验 sessionId，注册簿完好；解除时不能复用在其他未结派单；撤销在此前无有效解除时可幂等。先派单锁后任务锁。重复相同解除证据幂等；迟到活动/报告/撤销恢复拦截，原会话不可再作为安全新续派目标。返回 key/sessionId/idempotent/callerReported 或 revoked；不是物理撤权证明。RELEASE_EVIDENCE_INCOMPLETE 当前统一 fix 同时指 quote，撤销错误指引见 P2-17。 | [C:5324–5379](../../runtime-v3/cli.mjs#L5324-L5379)；[C:533–579](../../runtime-v3/cli.mjs#L533-L579) |
| 18 dispatch-abort（绑定层内部未启动结清） | 必 task、key；选 code、reason。 | reason 默认创建前预检失败未启动；code 文本无枚举校验（宿主调用前有白名单，CLI 本身不验证宿主事实）。仅 managedBy=dsh-dispatch 首派、无续派/人门返工因果、无报告、无映射、未作废、注册簿可验证。幂等返回 aborted:true/idempotent；其余 ABORT_KEY_UNKNOWN/REPORTED/MAPPED/NOT_ELIGIBLE、DISPATCH_SUPERSEDED 等。绑定先持派单锁，本命令仅拿任务锁；不是 Lead 通用回收未知旧会话入口。 | [C:5297–5321](../../runtime-v3/cli.mjs#L5297-L5321)；[D:470–475](../../dsh/tw-dispatch.js#L470-L475) |
| 19 migrate（写历史迁移） | 必 task，无其他。 | 当前最近 stage-advanced 后无 waveId 的派单分组追加 wave-assigned；异 digest 冲突签卡按实际 ID 决定，解决后重跑；赋号可处理在途，旧摘要协议转换须静止（无重复损坏卡、未决、在途）。转换验证旧事件路径并集/索引/最新清单三源与旧快照和磁盘字节一致；补 bytes-v1 快照、写 protocol-migrated，旧快照/报告/日志行保留，更新派生索引。返回 assignedWaves/projectionBefore/After/equivalent/protocolMigration.{migrated,skipped,unchanged,halted?}，ok:true 也可能 halted 或有 skipped、待决卡；不能一概称已迁完。 | [C:3884–4078](../../runtime-v3/cli.mjs#L3884-L4078) |
| 20 archive（写归档、破坏性） | 必 task，无其他现行参数。 | 已归档且活动任务不存在幂等；活动任务完成/未完成分别归 completed/partial（用户停止事件 partial 亦为 partial）。验证有效基线、快照、目标路径；构建临时归档→验证字节→发布→只读→递归删除活动任务；保留有效产物副本、简化 manifest(含评审概要)、decisions、journal-summary；删除活动 reports、snapshots、运行状态，不能再 restore；工作区文件原位保留。现用户确认只有文字纪律，调用不带预检/确认参数也会删除。冲突/中断保护 ARCHIVE_INCOMPLETE，坏摘要 STATE_CORRUPT 等。P0-2 定修。 | [C:4373–4455](../../runtime-v3/cli.mjs#L4373-L4455)；[C:6879–6890](../../runtime-v3/cli.mjs#L6879-L6890) |
| 21 agent-map（绑定/终端登记） | 必 task、key、agent（准确非空且无首尾空白的 sessionId）。 | 已废弃 model-hint 明确拒，不能再传。任务锁内检查 key、状态、原映射、会话重建/续派身份、旧写者安全，写 mappings 不改 roles；同 key 同 agent 幂等；不同 ID 拒 AGENT_MAP_CONFLICT；已报告 ok:true/status:reported 不新增；作废/结清拒；坏账本 AGENTS_STATE_CORRUPT 不重建。返回 status/agentId/idempotent，映射不代表收单。 | [C:4937–4994](../../runtime-v3/cli.mjs#L4937-L4994) |

### 2.5 JSON 子形状、默认与运行时条件（与三张表合读）

**工作流与可写形状**。内置 W:11–20 十阶段及 outputs（阶段到 kind，不是 kind 字符串硬枚举）：research→research-report；design→design；design-review→design-review；spec→spec；spec-review→spec-review；implementation→source；test→test-code/test-result/test-scope（各为独立 kind）；code-review→code-review；e2e→e2e-result；finish→delivery-report。工作流从项目定义一组同读（C:150–165），失败回根包；辅助 doc/misc/e2e-design/e2e-fixtures 不能自动满足必需 kind，别名只展示。可写声明按最后一个冒号分离路径/kind，二者非空无首尾空白，路径项目内相对；kind 实际是最后一个冒号后的单段，原生独立 kind 若含冒号当前会被错误重解；合法平台相对 path 可含冒号，不能将多个冒号一概拒为非法声明；拒空中段、点段、父段、绝对路径、Windows 盘符相对等；尾 / 为目录授权，文件/目录精确边界、比较分隔符按平台标准化，兄弟前缀不重叠；存在的符号链接和不匹配文件/目录在派发时拒。同路径或祖先关系不得跨包（同包重复/祖先也被当前 plan 拒）。未存在的新产物路径可声明；kind 当前只校验形状，不机械限制为阶段标准，门禁判实际所需产出。单 Owner none 是独立哨兵（非路径，不能同其他可写混合）；包 writable 必非空具体声明，不能以 none 代包范围；声明与交付路径不同，deliver 登记文件，不登记目录条目。证据 C:440–462, 4482–4499, 5040–5103, 2555–2580；I:34–38, 271–289；W:11–20。

**ModelRef 的三种输入写法（不要合并成一种含糊形状）**：

| 接口 | 精确字段与约束 | 缺省/物化 |
|---|---|---|
| DSH 配置 / 环境快照 | {tiers,entryId,profile} 三个根键都在，禁止其他根键；entryId 固定 team-work-dsh，profile 非空来源名或 unresolved。tiers 键仅 junior/senior/expert；每档对象或非空对象数组，候选只有 provider、model（非空白字符串）、effort?、family?，未知键拒；effort 非空且不可 none，family 非空。DS:11–44 的宿主设置形状允许空 {} 或三档完整，DSH 表单静态只查非空字符串，none 的进一步拒绝由 M。CLI M:128–185 可对缺/坏单档报 unresolved，其余有效；未知档位使整份三档 unresolved。 | family 未指定取 model 按 - 切首段；effort 缺省省略，不能写空串或 none；无快照返回 unresolved，无旧 YAML/项目配置回退。 |
| 包计划/固化模型 | {provider,modelName,effort?,family?} 对象，严格无未知键；必填 provider/modelName 非空白，trim；effort/family 若出现均非空白字符串，effort 禁 none。没有固定宿主 effort 枚举硬编码（精确解析交宿主预检）。 | 包显式 model 对象或 tier（二选一）；tier 是入参语法糖，解析已物化 model；省略两者复制当时 roles.owner；family 可省，模型同一性比较 provider/modelName/effort，不比较 family。 |
| roles --set / 授权认领 fields 的模型值 | set 是 role=provider/modelName[@effort] 或 role=tier:档[@effort]，重复可设不同角色；直接模型以 / 分，effort 末尾 @，不接受 JSON 模型对象作 set 参数。fields 中 roles.<role> / packages[包ID].model 可用前述精确 provider/modelName[@effort] 字符串或完整 ModelRef 对象；tier 字符串不是已物化模型认领。 | 授权中的 family 省略时允许匹配自动补齐家族，显式 family 要匹配；清除角色认领 null；策略/档位只是选择来源，最终派发模型固定。 |

证据 [M:4–125](../../runtime-v3/dsh-map.mjs#L4-L125)、[DS:11–50](../../dsh/settings.js#L11-L50)、C:4804–4831, 1098–1125, 4540–4565。普通使用档位要根据宿主真实模型能力，不能推定任意字符串 effort 均合法；无需在本设计验证外部 provider 枚举。默认 P:9–19,21–38 是 riskTiers high→senior / critical→expert，角色兜底 owner junior、challenger senior、expert expert，design owner senior；core 场景是否需 Expert 与具体模型独立。C:665–695 只升不降 owner，C:760–791 在同档多个角色优先未用家族，open/roles --resolve 共用；显式 tier 取候选池顺序；配置变不自动改固定 roles/packages。已派模型快照从 journal 使用，旧 modelHint 兼容转 ModelRef（C:794–801），不可拿现代配置猜历史模型。

**新旧意图及授权**：

- replace 只有 acceptance、constraints、waivers、exclusions、scopeNotes 五槽（对应 intent.acceptance/constraints/waivers/exclusions/scope.notes）；均为非空白、无重复条目的字符串数组；[] 清、未给键保留、非空整槽替换，空对象不改，整槽 JSON 重复键拒；旧无语义标记任务禁止 replace，新任务拒绝旧追加。G:22–45、C:50–76,4099–4135,6780–6789。旧新增参数是单次一个字符串、允许重复 flags、不是逗号拆。意图显式语义标记缺损不回退旧契约（S:300–312）。
- gap/add-gap 的对象实际字段：question 必非空白 trim；id 可选非空白字符串 trim（现空/非字符串/缺省自动 g+序号），whyItMatters、proposedDefault 若非字符串默认为 ""；answer 若非空白字符串保存原文，否则 null；当前其他字段被丢弃、重复 id 未校验（P0-6）。open 缺 gap 为 []，intent 无新增保持原有；answer-gap 在已有 ID 上按严格相等找首项，非空白 answer；建议不是实际答复。C:2079–2087,4136–4158。
- 裁决 override：expert-review 仅 policy/require/skip；expert-stage 可多次，每实际阶段一次，格式 stageId=policy|require|skip|inherit；阶段 require/skip 覆盖任务，policy 强制阶段回策略，inherit 删除覆盖继承任务，任务 policy 删除任务默认而不清其他覆盖，无默认时阶段 policy 规范化删除；未设置由有效策略决定。只有实际明确授权/人工卡批准后才生效；不跳 Challenger 与既有人工门。C:928–951,4164–4187 及 P。
- user-direction JSON 顶层仅 quote 非空白真实原话、fields 对象（可 {} 只记录相关原话，不是授权字段列表）；decide 才允许 amend 对象。字段 map 对照 G:89–136：intent.objective/rawRequirement/risk/constraints/exclusions/acceptance/waivers/gaps，intent.scope.notes（及实际声明 scope 条目），intent.expertReview.default/stages.<阶段>；scope.entry/completion/outputs/stageOutputs.<阶段>（机械值不是让调用者自造），firstWritable/writableByStage.<阶段>，roles.owner/challenger/expert，packages.$order，packages[包ID].model/writable/done/dependsOn。intent.expertReview 对象可按实有 default/stages 键展开；packages 数组可按 ID 顺序及对象实有字段展开；writable 别名**只有 dispatch-plan 单 Owner 实际准备阶段**展开为 firstWritable 或 writableByStage.<阶段>。除 open 初始覆盖，其他入口仅认领本次实际修改/相关证据，不允许用 dispatch 认领包计划/roles/intent 等任意未写字段。新增可仅认领明确条目，删除/改序/清空认领完整新数组；移槽两边都核。模型规范见上；清除 expert 默认可认领 null/policy，阶段 null/inherit（无任务默认时 policy 等价清除）。未知/不匹配字段**现状一般未认领而非立即拒**，留 missing，不能作为明确授权；原话只供人核实，工具只能验值。证据 C:916–925,1076–1185；G:89–136。
- decide 的 amend 全集（必须实际人门 rework 选择、带对应 ID、非空对象；fields 仍认领真实新值）：标量 objective、risk、rawRequirement、answerGap、answer、expertReview 非空白字符串；列表 gaps（gap 对象数组）、expertStages（阶段=设置字符串数组）；replace（新语义同整槽对象）；旧任务另支持 addConstraint、addExclusion、acceptance、scopeNotes 非空白字符串数组，禁止 replace；新任务禁止这四旧键。不接受其他键；gap/answer 专门约束同 intent；amend.replace 路径拒重复成员（C:50–76,916–925,3270–3277,4202–4213,3448–3473）。

**计划与恢复**：packages 形状数组项只能 {id,writable,done,dependsOn?,model?,tier?}；id 符合任务名同样正则且唯一，>12 字符只是标签警告；writable 非空路径声明数组，done 非空非空白字符串数组；dependsOn 可省（投影视为 []），若给必须数组、各依赖必须是现存包 ID、自依赖/环拒；现状未单独拒重复依赖或 done 重复，不应在新帮助许诺不存在的校验。model 与 tier 互斥，模型细节见上；计划对象键序归一化，数组顺序保留。非法 JSON/空数组 USAGE；机械校验不合格 PLAN_REJECTED；模型 unresolved PLAN_MODEL_UNRESOLVED；语义完整性由 Lead。只有 packages[].model 对象形状，授权 string 不等于包入参。C:4461–4583,4755–4795。

恢复模式 resolve-blocked JSON：action 必 retry/remove；reason 必非空白用户方向；package 多包中必且实际存在、单 Owner 省略/null（不可任意字符串）；blocked-ref 来实际 blockedPackages 中 ref=<dispatchKey>#v<ver>（当前校验正则并与有效 refKey/ver 比较），不凭其证明授权。当前 resolve-blocked 未对白名单之外的 JSON 键做严格拒；正常计划无 resolve-blocked 时多余 blocked-ref 目前被忽略（P2-14）。retry 无候选=只恢复该目标，带候选须保留目标包；remove 候选须移出目标，缺候选以原计划扣该包重验非空且依赖无缺；最后包不能无有效替代计划直接删，单 Owner 通常走 retry 或用户停止，不能虚构包。绑定当前计划摘要、原受阻 key/ver、理由与候选，候选变化旧卡作废；候选获意图确认不是提交或解除；恢复确认才原子提交并仅解除绑定目标，可能改变整份其他包的计划，移出其他包不等于解除其记录。C:4637–4735,4585–4635。

**交付 payload**：I:243–293 严格接受 outcome、summary、paths、checks、unresolved；paths 每项字符串，去首 ./ 与 trim，禁止不合法相对路径、重复规范路径；按 writableMatch 归属，实际文件稳定读取、拒符号链接/逃逸（I:93–133,330–339；只描述保护，不给规避方法）；当前包不能认领其他活动包基线同路径（I:315–328）。checks 项严格仅 {name,result}，name 非空白且按原值唯一，result 枚举 pass/fail/not-run；fail/not-run 可登记但不能声称测试通过。unresolved 是非空白字符串数组，[] 合法；没有额外 evidence 字段。paths、checks、unresolved 规范排序供幂等比较，summary 保留语义。parseJsonArg 当前空值/JSON null 对 checks、unresolved（review findings 类似）可能被缺省掩盖，拟修明确供值不当省略（P0-3）。

**评审 payload**：I:496–669 严格接受 summary/recommendation/findings/verdict。finding 仅 severity=info|risk|blocker（必）、statement 非空白（必）、disposition?=must-fix|context、scope?。must-fix 每条显式 scope；context 或省 disposition 可不带 scope，若带仍校验。all-covered 严禁 ids；packages 必非空、唯一、非空白字符串 ID 列表，来自本次有效已交付被审包集合而不是仅列于 plan，单 Owner 禁用 packages；旧 package/packages 字段拒。Challenger rework 至少一条合法 scoped must-fix；accept 无 must-fix；escalate 不强制 must-fix，但若填仍须合法 scope。Expert verdict 必对象，严格 outcome=accept/rework/choose-option/need-more-evidence/escalate-to-user，rationale 和 recommendedAction 非空白，confidence=low/medium/high，risks? 非空白字符串数组（实际允许 []，可省）。判定 15 格（只表示组合合法性，还需满足本列 finding 条件与全部其他校验）：

| recommendation \ verdict.outcome | accept | rework | choose-option | need-more-evidence | escalate-to-user |
|---|---|---|---|---|---|
| accept | 合法，无 must-fix | 合法，至少一条 scoped must-fix | 合法，待用户 | 合法，待用户 | 合法，待用户 |
| rework | 拒：矛盾 | 合法，至少一条 scoped must-fix | 合法，待用户 | 合法，待用户 | 合法，待用户 |
| escalate | 拒：矛盾 | 拒：矛盾 | 合法，待用户 | 合法，待用户 | 合法，待用户 |

说明：9 个待决组合不视为 accept；源码对 Expert 的 must-fix 数量约束基于 verdict.outcome 而不是 recommendation，故 rework×待决不要求至少一条，若提交 must-fix 仍必 scope。纯通过不是泛指 recommendation=accept；accept×rework 明确允许且返工。scope 的 ids 可排序规范化，findings 保序。证据 [I:525–539](../../runtime-v3/intake.mjs#L525-L539)、[I:592–707](../../runtime-v3/intake.mjs#L592-L707)。

## 3. 原生工具与配置/帮助接缝（现状）

### 3.1 tw

[T:59–99](../../dsh/tw-tool.js#L59-L99) schema 仅 **args:string[] 必填**。无其它有效字段；execute 自己对非数组取 []、数组项 String()（宿主 schema 才可能先拒，不能用源码推断所有版本破例允许）；无 shell 插值，运行根包 bin；cwd 来 exec.agent.session.header.cwd，缺拒 TW_CWD_UNRESOLVED；本次 configSnapshot，缺注入依赖时 {tiers:{},entryId:"team-work-dsh",profile:"unresolved"}，读异常仅严格帮助白名单降级，实际子进程环境剔除 TW_DSH_CONFIG（T:20–28,71–92）。超时 120000ms，子进程 stdout 优先、否则 stderr，合并 UTF-8 再 JSON.parse；失败 TW_TIMEOUT/TW_OUTPUT_UNPARSEABLE/TW_SPAWN_FAILED，当前部分无 fix，仅 message；输出 schema 泛对象，render JSON 文本块。帮助调用不触发 memberGuard.noteReport；业务调用按 receipt 记录，不改变 CLI 合同。终端全局根选择与原生 cwd 保证冲突详见 P0-3，不宣称原生身份/目录隔离全覆盖真实宿主。

### 3.2 tw-dispatch

[D:187–259](../../dsh/tw-dispatch.js#L187-L259) 参数全部 4 项：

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

### 3.3 常驻系统段与规则来源

DS:46–64：配置快照与 systemPromptSection 分离，现 systemPromptSection 返回 delegation 段、order 150、静态 decisionTableText()，不展开真实候选。裁决短句“技术裁决仅按用户明确授权”未指明是**设置变更**（默认策略执行本就要求时不重复问），P1-11 修。L0 不是审批证据、机械校验或角色权限控制；Lead/成员纪律、精确选模与既有卡约束保留。帮助/返回 presentation 的规则加载和既有固定契约见 C:223–249,6569–6686,6892–6918；本次不改规则合并优先级、不裁剪派单冻结业务正文，也不把资料中的动态原值当指令。

## 4. P0–P2 修复规格（拟实施，按路线图编号逐项验收）

通用约束：本节区分【真 BUG】（已有实际误参、误写、能力失配或帮助/指引使合法动作失败，必须修）、【死门】（没有合法退出或恢复路径，必须修到有出口）、【暂缓】（非死门的一般性异常防御/流程增强，不新增）。语法错误尽可能在业务动作前解析，业务校验继续各自现有锁/原子写规则；需要取锁时，零写指不改变持久业务事实/制品/索引，允许暂时锁生命周期；迟到报告使旧写者解除失效等现有专项安全事件按原契约保留。不改变真实用户授权、非作者评审、原卡指纹、冻结派单、阶段推进，更不以用户豁免为由删除既有保护。后续验证只针对实际修复、必须的合法恢复边及现有回归，不额外制造一般异常拒绝。

### 4.1 P0（6 项，第一波先验）

#### P0-1 restore：纯只读列表、核验后的源才可选【真 BUG；恢复出口】

**证据**：C:3513–3586 在 list 分支前 repair:true，S:345–360 会写索引，验证失败仍 push 进 versions；C:3626–3633 匹配不到当前基线候选时回退历史候选首，可能恢复其他版本却称当前，属于实际错写；C:3616 支持裸 reportId，list 优先于 source。

**修法**：list 走 loadTask(repair:false) 的内存投影，保持纯读；沿原有效清单与历史候选规则验证快照及摘要，新旧格式继续支持。versions[] 只含可验证的非作废版（原 source/current/inCurrentManifest/dispatchKey/stage/digestAlgorithm/digest/at），坏版分列 brokenVersions[]（原身份/错误/不可选原因；未知身份不编造），存在坏版返回 complete:false 并提示恢复路径；ok:true 可以为空，不能将坏版当可恢复。默认写恢复只能选择匹配当前 reportId@ver 的候选，不回退历史；当前源丢失/坏或不在当前清单，用 RESTORE_BASELINE_UNAVAILABLE（准确 fix：list、用户明确选择可用历史源、重新交付或授权刷新），不改原工作区。明确所选源坏/不存在用 RESTORE_SOURCE_INVALID，列真正可选版本。保留原写分支、稳定字节/路径与符号链接保护，写入不新增复杂锁协议或额外文件状态；历史恢复只写文件不改登记。现有 list 与 source 同给时 list 优先、裸 reportId 首匹配行为保留，帮助推荐只传实际模式和精确 reportId@ver（不再新增一般性互斥/歧义拒绝）。

**兼容与验证**：有效 @ver 及原合法输入保持；调用者区分 versions 与 brokenVersions，默认不再误恢复旧版。坏、缺、陈旧索引 list 前后字节/存在性不变；有效新旧快照、坏快照、作废/已移出及多版本正确分列；当前候选缺失/损坏而历史好时默认拒，显式选择好版可恢复且门禁仍核当前登记；list 与 source 旧兼容及裸 ID 行为不改，原路径保护回归。无需设置全面新锁/恢复设施。

#### P0-2 archive：在实际删除以前披露后果【真 BUG；非必要重型确认退出】

**证据**：C:4393–4450 暂存、发布、设只读后递归删除活动任务；C:6423–6437 帮助只说归档/partial/只读、不告知历史 restore 全失；现裸调用直接生效。用户即使知道需确认，也可能没被告知删掉全版本历史的后果。

**最小修法**：保留现有归档过程，只增加一次必需的明确披露入口。裸 `tw archive --task <n>` 对活动任务只读返回 ok:false、ARCHIVE_CONFIRM_REQUIRED，并列实际 form（completed/partial）、kept（有效产物副本、精简 manifest 含评审、决定与精简日志）、cleaned（活动报告/快照/映射和运行状态）、归档不可再 restore 原历史且工程文件不删除；partial 要明确未完成。真实用户了解后果并同意后运行 `tw archive --task <n> --confirm`；confirm 是无值布尔开关，不是指纹或工作流卡 ID，不另建确认状态。已归档且活动任务不存在仍按原幂等回执。只读披露不建目录、不修索引、不发布；执行调用沿原 task.lock、重读、assertArchiveBaselines、快照校验、暂存验证、发布、只读、清理步骤，已有 ARCHIVE_INCOMPLETE 等保留和核对恢复指引不删；结束卡及帮助改为先披露、按真实用户方向归档。取消不调用 confirm 即保留原任务，不制造待决过程。Lead 按原纪律先核在途与旧写者及用户方向；本轮不新增强制未结波/旧写者/映射拦截、指纹失鲜匹配、动态清理清单追踪、第二确认卡或确认账本（尚未证这些防御是防死门所必需），不宣称已物理阻止外部写者。

**兼容与验证**：过去会直接删除的裸调用现变为披露而不删除，脚本和新帮助改用确认开关；原有效归档格式、partial 和已归档幂等保留。合成完成/未完成任务检查裸调用及取消前零写、明确披露；确认开关按原校验归档，原任务报告/快照确被清除不能 restore、工程文件不删；坏快照/目标冲突及发布中断继续原失败/恢复保护；不增加失鲜确认状态或普通异常拒绝矩阵。

#### P0-3 全命令严格选项位解析：取消静默误参

**证据**：C:80–135 与 C:5611–5635 差 11 项：roles/run/dispatch-plan/route/gate/models/init/retire/migrate/archive/agent-map。C:6730–6884 先松散 args 后 check/多次扫描；即便白名单命令也跳游离 token；init 以 argv.includes 判 force，带 false 仍覆盖；B:5–8 全局根按首次 token 剥离、非选项位。§7 纯探针证实只读 models 对未知旗标仍 ok:true。

**修法**：一个命令定义表（§6），覆盖 21 命令实际单值/重复/布尔、已明确的必选与模式、历史兼容及字面文本位。纯 parseCommand(argv) 一次消费每个 token，返回 {kind:help,...}、{kind:command,command,values,flags} 或 {kind:error,code:USAGE,issues:[...]}。未知、位置/游离、缺值、重复单值或布尔、布尔附值拒 USAGE；多值保序。替换 argv.includes/collectFlags/collectWritable/collectList 的误扫路径；handler 使用规范结果。只前置已有有效命令必填/参数形状和会造成静默误解的模式条件，依任务语义版本仍由业务判断。保留 open 旧列表旗标定向拒、历史 intent 旧参数、run 旧 writable 与 agent-map 旧 model-hint 的现有拒绝，不把它们列为有效选项。修正真实缺值及错参被丢弃（如必填 choice 不给值、init force false、--paths 空格多值），新 paths-json/confirm 按准确形状解析。既有各业务 JSON 的 null/空默认及旧明确允许行为不额外统一收严；内部 managed-by 仍仅 dsh-dispatch 具原业务效果，不新增身份/值拒绝。

**兼容要点**：保留 open/intent 固定成对的自由文本字面值（含旗标样式，不跨值位搜索），非文本仍按既有形状拒；其他命令保留已知相邻旗标当缺值规则及 C:5640–5644 的 -h/--help 字面值。合法帮助形状只读，保留已有选项位/值位的歧义拒绝；新主题与严格降级白名单同源。终端 --project-root、TW_PROJECT_ROOT > cwd 的既有根选择与原生透传不另改合同，不新增原生拒根或环境剥离机制、项目边界防御。记录当前全局根实现与工具描述差异 C31，不扩到权限治理。

**验证**：21 命令逐个未知/重复单值/缺值/游离负例，实际布尔带值及重复拒（含新增 confirm）；合法重复多值不丢。保留原保护、旧/新意图、literal help 与配置失败时严格帮助降级。init 合成默认 preserve/force 合法覆盖/--force false 不写目标或公共规则；错误 USAGE 指真实参数和帮助。终端根选择与原生透传的现有回归不变，不加通用根限制、所有 JSON 类型/宿主防御矩阵。

#### P0-4 deliver：清单不丢末项，带逗号路径有无歧义入口

**证据**：C:23–26 无条件 split/trim/filter；C:6136–6139 说明错误吞尾而非拒，I:358–476 完整清单提交使未列路径移出有效制品，发生静默丢清单风险。

**修法**：保留重复 --paths 和明确 CSV 兼容（逗号为分隔，不表示文件名），每个旗标必须有值；新增单值 --paths-json（完整 JSON 字符串数组，逗号作文件字面字符），与 --paths 互斥。游离位置/缺值/paths-json 非数组或元素非字符串/两旗标混用→USAGE 且给正确写法；重复规范路径仍 INTAKE_REJECTED。无清单旗标或 paths-json [] 允许无路径；blocked 只能空，有授权范围的 delivered 必非空。CSV 的逗号仍明确是分隔符；带逗号文件用 JSON 入口，不能让工具猜 CSV 是多文件还是一个逗号名。取消额外文件存在性探测、二义路径扫描等一般性防御。业务层只收一个完整规范 paths[]，继续 I:243–355,380–476 现有聚合、字节核验、单次提交、幂等/版本和差异，绝不第二份清单。正例：两文件 docs/a.md、docs/b,part.md，原生 args 给 --paths-json 后一个 JSON 文本 ["docs/a.md","docs/b,part.md"]。完整清单不是新增量；成功凭据 accepted/reportId/ver/registered/manifest、added/removed 如实列。

**自动派单接缝（与 P0-4 同修）**：现行 C:1955、1988–1994 的 deliverCmd/baselineList 直接给旧 --paths/CSV，且哪怕空清单也写成 --paths 必须给出；C:5221–5223 dispatchExample 另硬编码旧形状。这不是只修单命令 help 能解决的：自动生成的新派单和续派必须与新 parser 一致。波1在共用帮助模块引出仅接真实 task/key/role 与清单条件的 renderMemberActionHint 生成入口（§6）；dispatchCard 的交付调用、初始/当前报告清单说明和 dispatch-plan 的 dispatchExample 用同入口；正文不得把某一个旗标写成完整清单唯一形式，按已登记文件全量说明，交卷可用重复 --paths 或 --paths-json 单个 JSON 字符串，存在逗号文件名必须用后者；blocked 或确无文件授权时可不传清单旗标或 JSON []（不能示例空 --paths）。给实际命令帮助指针（tw deliver --help）而非再复制长参数表，动态路径、key、基线只取当波事实。波2成员帮助组填新短文案和可验证示例；波1模板接口不依赖旧 reference 或未来文案齐备才能完成业务派发（缺数据仅用由真实语法生成的最短准确导航）。

**冻结兼容**：C:2024–2038 增量和全量共用尾段，故新 key 的首派、续派和新全量变体均更新提示；已有 journal 中被冻结的 prompt/promptFull 及各自 SHA-256 必逐字保持（C:618–633 的在途导出及 D:112–119 重算），即使历史提示只有旧形状也不重写、不重签，旧合法重复/CSV 继续可调用，出现新一轮拒绝时查当前 help/fix。旧无冻结或缺摘要继续 promptFrozen:false 不冒充旧原文，不因新提示重建就可安全补发。只改提示生成接缝，不改报告语义、键和派单权限。

**模板四问**：足——动态实际 task/key、完整清单（含保留/移出）、两入口择一、逗号用 JSON、空清单分支及命令帮助指针齐备；准——参数取共享 contract，基线来自原冻结事实而非扫描目录；不歧义——重复 flag 与 JSON 不混用，CSV 是分隔而非逗号名，旧冻结版本不追改；短——只给本角色本次操作和指路，不在派单重贴 L2/L4 或完整 Skill。

**兼容与验证**：正常重复、CSV、JSON 等效，历史报告无迁移；先有合成两文件有效清单后用错误空格多值，报告/ver/快照/日志/基线全部不变；逗号路径全名登记及幂等，CSV 仍按分隔、带逗号名用 JSON；新 JSON 非数组/非字符串、重复规范路径及互斥方式按真误参拒，不另查文件是否存在二义。有意移出一项仍正确 removed（不替用户禁止删除），blocked accepted 保留旧有效清单；继续原路径安全、跨包归属与字节测试。 新派、增量续派及新 key 的冷恢复全量模板均含当前语法，dispatchExample 与其一致、清单说明不强制旧 --paths，带逗号名/blocked/无文件授权均有正确导航；固定旧 prompt/promptFull 及 digest 在模板/规则变化前后逐字保持，旧现场重建仍不标冻结。

#### P0-5 roles：坏账本不指向必拒修复，写模式互斥

**证据**：C:200 的 ROLES_CORRUPT fix 诱导 resolve 并暗示可丢映射，但 C:711–734 updateAgents 对坏注册簿拒 AGENTS_STATE_CORRUPT；C:4842–4844 只读拒，C:4861–4909 写分支按 set→clear→resolve，覆盖三角色。 C:737–753 丢弃无效 role，C:4833–4835、4906–4909 的 actualChanges 只比较派生有效 ModelRef，故在 mappings 可信、坏可选 Expert 值被过滤且 resolve 后有效角色集合不变时不会写盘；clear 已被过滤的坏角色同样可能不写；反过来有实际语义变化时若直接用规范化 roles 覆盖，未指定的坏条目也会无授权消失。C:4929 的 note 不等于真实持久化成功。

**修法【真 BUG；死门修复指引】**：纯读（无 set/clear/resolve）、显式 set/clear、独立 resolve；resolve 与 set/clear 混用会覆盖实际所设模型→USAGE，给分别调用的真实语法。不同/相同角色重复 set/clear 等其他历史操作次序保留（不再加一般性互斥守卫）。① 注册簿 JSON/mappings 损坏、已有派单却缺登记簿/映射或不可读，继承现有 readRegistry/updateAgents 的拒绝并保留文件与 ID（只读 ROLES_CORRUPT、写 AGENTS_STATE_CORRUPT）；fix 指可信备份或原已核验映射的恢复，无法核实则保原任务并交用户决定，不指必拒 resolve 或盲 agent-map。② mappings 完好而 roles 缺失/坏值：保留 warnings/unresolved；实际所需角色按明确用户方向 set/clear 或独立 resolve，clear 去键、resolve 全三重解析且可能覆盖例外；整个 roles 非对象时只把独立 resolve 作为明确可行的全量修复指引，局部操作沿原语义、不能承诺清除整表，不新增此形状通用拒绝。③ 无派单且确未初始化的新任务保留原空事实，不扩大旧映射自愈。

**必须落盘的精确条件**：锁内从 lockedRegistry.agents 取原始 roles 字段（含是否存在），保留 normalizeRoleEntries 仅用于业务快照/已解析角色。原 roles 是对象时，显式 set/clear 用原始对象副本（原缺省/null 或非对象时按实际局部写入需要沿原模式创建有效对象），只替换/删除被授权的角色键；未指名键，包括其他无效角色/未知键/原始表示，不改不删。resolve 是明确全三重解析，候选 raw roles 取本次完整规范化结果，清无效值、未解析项及不可用旧键，保留其它 registry 字段。计算两项而不是以 actualChanges 兼代：storageChanged 比较原始 roles 字段存在性及内容与拟写字段（对象键序无义、不得以规范化快照吞掉真实物理差异），actualChanges 仍按 before/after 的有效 ModelRef 比较实际语义。仅 storageChanged 为 true 才在同任务锁内原子写原注册簿中的 roles 部分，mappings 原值及其余字段全保全；单独修目标坏值即使 actualChanges=[] 也必须写；有实际语义变化仍走已存在的 role-models-changed、完整意图准备/重签、已有会话换模型保护，不能以物理修复跳过授权。纯物理修复不伪造角色变动事件、已批准值或新卡，确有新原话证据仍照原机制处理。返回兼容 changes（业务实际差异）并附 storageChanged:boolean、repairedRoles:已清理/替换的已知坏角色键列表，无从逐键识别的整表/未知键实际清理以简短诊断说明，不回显坏值；storageChanged:true 不写“无变化”，真正第二次相同无变化才 false。将 receipt 字段贯通 preparing/重签/已授权各成功返回，不让后续错误假称清理成功。P0-5 错误 fix 依据映射/roles 故障分流，不保证坏映射在线修复。

**验证**：resolve 与实际 set/clear 混用拒且持久事实不变；坏 JSON、缺映射、已有派单却登记簿缺失均保原，ROLES_CORRUPT/AGENTS_STATE_CORRUPT 的映射类 fix 不指必拒操作。必增正例：合成映射完好、owner/challenger 有效、可选 Expert 原始值坏且按当前配置依然 unresolved，resolve 映射后的有效集合不变但 storageChanged:true 且坏键消失，原 mappings 及无关根字段等价，语义 changes=[]、无伪造模型变更/重签；clear 已指名坏 Expert 也必须真实删键，重复后 storageChanged:false。set 同一语义但纠正规范表示仍实际写；显式改另一个角色时未指名坏/未知键保留、不能借 actualChanges 顺手删除；整个 roles 非对象时已授权 resolve 重建角色对象且保全映射，原局部操作习惯不另加拦截。继续核缺档、合法 clear→独立 resolve、已有会话专用卡和包模型固化、配置变化、并发锁重验。只改角色存储/纠偏，不猜或重造任何会话。

#### P0-6 gap：唯一身份、成对答复，返工修订同口径【真 BUG；保既有确认退出边】

**证据**：C:2079–2087 自动 ID index+1；C:4136–4157 追加按现长度、答复 find 首匹配，无重复保护，单传 answer 被忽略；人工门 amend 也走共同修订。旧任务存在多项同 ID 的事实，不能继续用首匹配答错问题。

**修法**：open、intent 与 decide.amend 共用最小 ID 分配/应答校验：已有 ID 及本批全部实际显式 ID 先占位，新插入显式重复拒 GAP_ID_DUPLICATE；自动用原编号习惯 gN 往后找未占，保持原题序及不冲突值；不新增说明字段的一般性形状严格化，question 及缺省字段沿原要求。answer-gap 与 answer（amend 的 answerGap/answer）必须成对且非空，实际 ID 的候选唯一才更新；不匹配用 USAGE，歧义用 GAP_ID_DUPLICATE（列相关问题，不能只改第一条）。已有旧重复 ID 不自动合并、改名、迁移已确认原文，也不因此全面禁止其他有效修改/签卡或 task 推进：歧义答复无法精确登记时，按实际完整问题呈现、取得用户实际方向后走原意图确认/修订或“终止任务”合法选择（C:1657–1665、3337–3358），不要猜答或伪造原问题身份。若实际实现发现原卡退出也会被本修拒绝，必须移除该阻断以保死门出口；不额外设计全局旧数据封锁。新/旧答复原有 trim/字面语义不变。

**验证**：同批/已存 ID 新增碰撞、显式占自动编号、自动正常编号、配对缺一/空白/不存在/歧义、同形 amend，验证无错误写入和正确目标更新；已有重复数据仍能沿原实际卡核对、修订或终止，其他明确唯一的操作不因历史异常被封死；锁内追加按现有机制重验分配，不重写历史。

### 4.2 P1（5 项，第一波定运行契约，第二波重写文字）

#### P1-7 tw help tw-dispatch 默认过重

- 证据：C:6489–6562 读取整篇旧编排 reference，原样放 packageReference.content；§7 本轮探针实测正文 28,909 B。路线图 26 行记录历史 S2 拉取 49.2 KB 细分帮助（派发帮助 33.8 KB）与 230.2 KB reasoning 逐轮重放，输入/耗时增长同现；非本轮实测，不能据静态字节推断因果比例。
- 拟修：默认主题只返回派发职责、4 参数、真实 stop/nextAction、动作导航与必要不变量，按需细分首次/在途/恢复/收单/确认卡等（确切树与文案见帮助分件/合稿）；从 D/C 事实新写，禁止剪旧文拼装或整篇附送/失败长文 fallback。原 tw help tw-dispatch 仍可到达，去掉 packageReference.content（有意的回执兼容变化）；旧 reference 不作为默认依赖，不因其缺失而拒帮助。Lead/clarity 真实规则读取、来源诊断不删除。任务 5 决定旧文件去留，本轮不归档/删除。
- 验收：禁读旧参考桩下默认及子主题均可达；read 记录零旧文访问；无 packageReference.content；同脱敏路径计美化/紧凑 UTF-8 字节显著小于原大包、逐节点按帮助树预算与充分性验（非单纯删字）；合成 stop/失败分支导航测试。实际模型通过率、token 与时长后续盲测，不抢跑。

#### P1-8 plan 模型对象与授权字符串厘清

- 证据：C:5942–5985 plan 帮助仅 model?、全文缺 modelName，M:56–76 包值严格对象，C:4490–4494,4540–4565 明确 model/tier 互斥；C:1098–1125 授权 fields 接受精确字符串。本轮纯探针及历史 S1 模型对象错误均印证形状不同。
- 拟修：不放宽包 model 成字符串，不新增模型类型；共享 §2.5 ModelRef 解释/模板。plan help 必有三种包物化示例（显式 {provider,modelName,effort?,family?}、兼容 tier、未给两者自动 owner），同时区分 roles --set 精确字符串、user-direction.fields 字符串或对象、配置候选名 model 区别。仅按真实授权设例外模型，不猜宿主 effort；PLAN_REJECTED 指明包索引/字段、合法对象模板，MODEL_REF_INVALID、PLAN_MODEL_UNRESOLVED 给对应补配置/显式合法对象指引；未知字段不回显整对象。
- 验收：示例 JSON 可解析且用真实 plan 物化校验；显式对象成功/字符串拒、tier+model 互斥和缺档、owner 复制、fields 精确认领或未覆盖留待核对；不修改已固化模型、已有会话换模型/用户确认保持。help 与 fix 同模板源。

#### P1-9 原生派发与终端范围表达及回执等价

- 证据：D:207–255 数组省或 [] 均无 --writable，C:5064–5103 CLI 支持独立 none；D:74–77 schema 含 complete/needs-user-report，实际 D:103–109,513–524 三值；C:5068–5086 dispatch userDirection 仅单 Owner 当阶段实际范围认领。本轮 §7 桩验证原生字面 none 拒。 D:242–255 仅非空检查并拼接 trim 后 path + ":" + kind，C:440–462 按最后一冒号分隔；原生 kind 若含分隔冒号，实际声明的 path/kind 不再等于调用者两字段，底层路径合法并不能弥补字段语义损失。
- 拟修：原生 writables=Array<{path,kind}> | "none"（字面枚举，非 [{path:"none",kind:...}]、非 null），缺省/[] 保留沿用，不改变既有数组语义；字面 none 恰转 --writable none，与数组不可混，schema 与 execute 一致检查非法值/项，沿 TW_DISPATCH_WRITABLES_INVALID。原生两字段先沿既有 trim 规范化；path 非空且须符合 CLI 同一平台相对路径语法（平台合法时允许字面冒号，目录尾 / 保留），kind 非空且**不得包含分隔冒号**，不新增产物种类闭集。抽业务无 I/O 的可写声明 grammar/codec：CLI parse/validateWritableSpec 与原生 encodeWritable 共用最后一冒号分隔规则；原生编码后按同一 parser 反解并比较规范化 path、kind 原值，保证往返无损；原生提供的数组项在转发前按同一语法检查无损条件才调用 CLI，非法项直接 TW_DISPATCH_WRITABLES_INVALID 指具体项/字段，不推进、不签卡，底层再按原逻辑核真实路径/权限。Schema 的 kind pattern/字段描述与 execute 共享约束（非空白、无冒号），实际 host 支持待验证。CLI 直接 token 的最后冒号仍为分隔，不能把所有多冒号合法 path 一律禁止，也不能承诺自定义带冒号 kind。none 仅本次实际无文件授权，不撤既有批准上界、不代多包计划。userDirection schema/说明如实标出 fields object 与实际认领仅 firstWritable/writableByStage；继续由 CLI 校验原来支持的形状，无新增宿主二级拦截或 dispatch 批量意图/角色权限。nextAction enum 仅 wait-children/wait-prior-turn/recover，完成等以 stop 透传，不造 nextAction；schema 明确真实可选 fields 与 failures/receiptVerified，不要求 stop 均带成功回执，不丢 presentation/note。
- 验收：桩核省略/[]/数组/none 实际 args，终端与原生首派/重派范围一致、旧上界不撤、多包用计划；fields 只免实际触及的授权核对，不能偷代其它入口；三值/五 stop、部分失败/全报告/未知的回执与 schema 对照，顶层 ok 真不代表各条成功，保留原锁序、冻结正文、续派/预检结清/写者安全回归。真实宿主 literal union 支持需任务2隔离宿主验证，失败停并报告证据，不猜 []=none。无真实私有配置作夹具。 G5 补字段级往返：合法相对路径/目录、自定义无冒号 kind、trim 后规范值保持；在平台允许的合法 path 含字面冒号时，原生与 CLI 的 parsed path/kind 完全同；kind 含冒号/空白、既有非法原生字段及数组/none 无法表达的形状按真实约束拒（调用计数 CLI=0，所有业务事实无写）；合成夹具只验证输入约束，不对真实路径试探。四问：有规范字段、none/[]、拒绝与恢复足够；语义取最后分隔真实源码准确；不混淆两个字段、不把 path 冒号一刀切，合法自定义 kind 保留；L0/L2/fix 共用短约束与实例、不复述路径校验实现。

#### P1-10 拒绝回执与成功凭证可操作

- 证据：C:41–47 无效 JSON 拼全值，C:168–219 fix 仅 code，C:4532–4535/4575–4579 PLAN_REJECTED 缺合法形状；I:27–31 同步聚合 reasons，C:6862–6867 输出；T:36–54/D:150–185 原生异常可无 fix。历史 S5 长原文回显约 3 KB；C:6093–6141/6143–6223 未明示完整成功凭据。
- 拟修：保留 {ok:false,code,message,fix,reasons?}，可附 issues=[{flag,path?,rule,expected?,actualType?}]（校验处结构化生成，不解析文案，不把业务 payload 再交模型回填）。JSON 错误标旗标、类别、可安全获取的长度/位置（无可靠位置不编造），给正确脱敏模板，禁止回显整段原始需求、quote、JSON 或真实环境信息。全量理由仍保留，但定位每项字段/索引/必要短值，避免重复原文；动态数据按字面显示。统一错误 render 按 command+code+issue 选精确 fix/help 节点（§6），USAGE 明示错缺/互斥值，PLAN_REJECTED 指合法包/路径/模型，INTAKE_REJECTED 含逐项合法修法、DECISION_STALE 指原卡呈现/重签，不把拒绝引向必拒接口；restore/archive 新码和 release-writer 分模式；原 I/O/账本损坏指安全保留与核实。T/D 的超时、启动、坏输出、回执不明有界诊断+恢复（先核原任务报告/同 ID/配置，不能假称未写盘或未启动），不引导盲重投。成员帮助列 accepted/reportId/ver/registered/manifest/added/removed、reviewedDigest/idempotent，blocked 不覆盖旧清单；保留成功回执形状，不新增强制 ok，不能以普通消息代替登记。
- 验收：无效合成长 JSON 不回显原文且定位旗标，坏包多个原因完整+模板能通过校验，全部命令非法参数有码和具体入口；历史报告身份/重放、全量 reasons 与迟到活动保护；正常 accepted/差异/幂等字段按实际在场说明；中文多行作为字面，不伪造选项；启动/超时/不确认收单均不得建议直接重建。真实模型一次纠错率后续测。

#### P1-11 常驻裁决措辞及角色帮助路径

- 证据：DS:53–64 未限定“技术裁决仅按用户明确授权”为设置修改；C:928–951、4164–4187 与 P 的策略/覆盖是事实源；历史 S3 Challenger 重读大 Skill、Expert 查 review help 成本分化，不是本轮模型实测。
- 拟修：L0 明确“裁决默认按策略执行；仅调整设置按实际授权；获派按实际波次，独立评审与人门不变”，不重复动态候选/完整授予语法。主 Skill 成员入口直接指 Owner deliver help 与 Challenger/Expert review help，派单固定契约、真实现行验收和原话边界原封保留；成员不为参数重读整篇参考且不被提示充当 Lead；主 Skill 与工具描述/系统段职责分开。Lead 规则与清晰表达仍按位置取真实规范。
- 验收：静态不存在“默认裁决也得另问”，policy/require/skip/inherit 与历史裁决新鲜度不变；三角色只读帮助独立可用，不误导成员开单/派发；大小按角色/常驻分别测，实际模型行为和节省比例不在本阶段承诺。

### 4.3 P2（6 项，路线图 12–17 的细分，第 17 含 route/release-writer 两个子修）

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
2. C:4088 的锁内读失败统一回退空对象，改用现有 readJson(...,{allowMissing:true})（S:61–70），仅真实缺文件沿旧合法默认处理，坏 JSON 或非 items 数组不覆盖（与 C:3399–3401 的决定写盘校验同型，STATE_CORRUPT，正常 I/O 错继续报告原原因）。不新建通用坏状态修复设施。
3. C:4089 删除同 route 旧记录属于真历史丢失。最小修法是在原任务锁内**保留原 items 全部行，追加原来同形的 route/choice/basis/decisionId/at 记录**，用既有无碰撞 ID 生成习惯避免保留历史后同 ID 覆盖，以原 atomicJson 写；不新建 previous/supersedes 链、消费事件、访问状态、确认凭证、替换旗标或新 ROUTE_* 码。F:199/211 以及 C:2659 原使用 find，变成同一纯辅助方法按数组顺序取该 route 的最后一条；C:2286/2710 存在性分支仍等价。S:323–331,362–367 的已登记决定合并要保持 route 行原追加顺序（不按 at 猜），不改变其它决定/门禁；旧单行直接兼容。改变选择仍按真实用户方向调用原 route，不重新定义何时允许跨阶段改向，不承诺特殊同值幂等协议、历史走边关联或可追溯曾消费哪个决定。新的旧记录留存后，实际门禁/推进须同时更新相同取值，不能只追加却让旧值继续生效。旧版读取多记录只取首匹配，故不声称新增历史后可无风险降级到旧版推进。

**异常边界及防死门**：沿原 task.lock 串行写，不新增自动收口、阶段冻结或在途/待决全局拒绝。F:197–221 只检查是否有 route 决定，现有未决卡仍有原答复/安全取消/重签/终止路径，未找到需要额外路由状态守卫才能退出的源码证据。无 ID 的 next=route（C:2286–2294,2710–2717）必须保留为可直接登记的正常恢复边，不能把 awaiting-user 状态一律拒绝 route。Lead 仍按固定契约在实际用户授权、无争议时选择，不代答或借此推进真实未决卡；若后续机械验收发现具体路由与卡/在途互锁会造成死门，才局部修其合法出口，不把未证的一般防御列为本次必修。合法的旧门禁和阶段推进判断不变，明确不实现跨阶段路由消费、回流或替换追踪。

**验收**：空白/缺 skip 依据拒且不写；锁内损坏/不可读文件不覆盖（真实缺失仍走原默认）；依次写选择后原决定行与不相关用户决定都保留，gate/advance 使用同一最后匹配（测试正常的现有边，不制造未实现回流），旧单行和直入该阶段仍能经原 route 入口、无 ID route 提示可恢复。确认卡/在途仍沿现有合法处理，不新增测试要求某类未证异常必须拦截；本轮不做消费/回流、复杂替代协议、外部 Provider 设计。

### 4.4 本轮裁剪对照（批准范围的一部分）

| 分类 | 本次处理 |
|---|---|
| 真 BUG | P0-1–6 对应的真实误写/误参/错版恢复、隐蔽清理、清单丢失、错误模型恢复/覆盖及重复问题；P1-7–11 的上下文膨胀、形状/原生无损能力、回执引导与裁决措辞；P2-12–17 的实际帮助遗漏、误参、路由空白/旧决定销毁/读错误及撤销提示。保留必要的共用 parser、help 拆缝与新生成派单提示，不改原冻结正文。 |
| 防死门必修 | 防止恢复入口自身成为必拒：restore 当前坏版可显式选择核验历史版、重新交或授权刷新；角色映射错误不得指必拒 resolve，保全证据并给可核旧映射恢复选择；旧 gap 歧义仅拒错误的定向答复，其他合法确认/修订/终止保持可达；实际缺路由时无 ID next=route 的登记出口不能被新守卫挡住；原 refresh 取消/等待/作废/确认、migrate/多卡及既有原流程恢复边不删除。只有实际证据表明没有合法退出时，才增加局部防死门修复；不把一般可能的异常当死门。 |
| 非死门/本次不做 | 不新增 route 消费日志、访问状态、回流重判、replace-route、历史替代链、定制冲突或 busy 错误码；不新增归档指纹/多卡/在途/旧写者机械拦截或跨确认时序协议（仅真实删除披露）；不前移 refresh 拒签；不新增 restore 通用锁/裸 ID/多模式一般互斥、CSV 文件存在性探测、角色同一键的普通重复限制、gap 旧异常全局冻结、根/宿主隔离新防御、不必要 JSON 默认/未知键强制化。上述风险/源事实可如实记载，不构成任务2实施或验收义务；既有产品保护正常保留，不顺手删除。P3 非设计阻塞项仍只记录。 |

路线图另记 8 个低频命令（refresh-artifacts/restore/retire/release-writer/migrate/archive/init/dispatch-abort）无模型覆盖，多卡与多包 must-fix 无模型覆盖：是验证缺口，并非额外第七个 P2 代码修复。先在任务2按本节合成机械验证，盲测底座、执行留任务3–5。P3（漏命令导航、任务名首字符、包根键，note 词数，历史 truth 否定句拦截）只如实记录；L1 本就必须完整且事实准确，其他 P3 非设计阻塞实现不做，不改变已有名称正则、标签算法或历史数据。
## 5. 旧文档与当前帮助的冲突/遗漏独立台账

对照对象：O=[DSH 编排旧参考](../../skills/team-work-v3/references/dsh-orchestration.md)（111 行、28.9 KB），TC=[拓扑与成本](../../skills/team-work-v3/references/topology-and-cost.md)，SC=[场景指导](../../skills/team-work-v3/references/scenarios.md)，RU=[规则库](../../skills/team-work-v3/references/rules.md)，SK=[仓库内主 Skill](../../skills/team-work-v3/SKILL.md)；不要用相同名称的已安装技能副本反推仓库事实。下列记录的是逐项对照发现的事实矛盾、遗漏及约束层次差异（非完整新帮助文案）。O/TC/SC/RU/SK 的协作判断、人类授权、呈现及宿主纪律不能一律当机械校验；“仅 Lead”等是行为契约，不保证 CLI 识别调用者身份。没有强制校验不自动构成本轮新增 BUG。这里只记录并指导从源码独立新设计；旧参考全文保留至任务5批准处置。

| 项 | 旧参考 / 当前帮助证据 | 源码反证或遗漏 | 归属与处置 |
|---|---|---|---|
| C01 命令白名单 | SK:64 指核心入口；C:6800–6858 实际 21；默认拒绝 C:6859–6860 列表漏 agent-map、refresh-artifacts、dispatch-abort、release-writer；C:6139 自称拒未知/重复仅对应部分。 | C:80–135 十命令强校验，11 未覆盖；有位置参数误忽略；init false 仍 force。 | P0-3；P3 导航单列，不改名称/扩工作流；新 L1 同源全 21。 |
| C02 名称范围 | C:179、5798，旧提示“小写字母/数字/连字符，≤64”。 | S:12–29 与 C:4479 都要求首字符字母/数字且至少1；包 >12 警告，O:106 建议 ≤10 非硬限。 | P3 如实记录；新参数说明准确，不变正则/警告算法。 |
| C03 计划持久化键 | O:89、TC:5,13、总览 C:6719 用 packages.json[].model 暗示根数组。 | C:4781、S:153–165,315–320 根为 {items:[...]}，模型在 items[i].model，journal 新计划事件权威。 | P3 文案偏差记录；不迁文件。帮助只需业务参数，不鼓励直接读改账本。 |
| C04 计划模型字段 | O:82 例只 provider/modelName/effort?，TC:13 仅 model/复制 owner；SK:50 例省 model；当前 plan C:5947、5979–5980 缺完整对象示例且遗漏 tier 形状、family。 | M:56–76、C:4490–4494,4540–4565；tier 兼容语法糖，model 对象与 fields string 不同，family 可选；dependsOn 可省而 SK:50 的数组说法可能让读者误判必填。 | P1-8、P2-14；按实际形状分开，不能用旧形状猜。 |
| C05 授权与认领范围 | C:5993 以“如 writable、intent 等”描述 dispatch；总览 C:6722 多入口并列；D:209–211 fields 未声明类型。 | C:1076–1095,1129–1139,5064–5086 入口触及具体字段，dispatch 仅单 Owner 范围，其他未覆盖须确认；字段对象而非列表。 | P1-9；完整字段和各入口区别，不能跨入口授权。 |
| C06 计划重拆/同值零写 | O:82“待决人工门或在途会拒”；O:82、SC:54、C:5981,6688 同内容零写。 | C:4742–4754 有意图、受阻、额度和合同卡窗口；C:4773–4778 即使 changed:false 也可能因新原话准备/直接授权写事实；不写 re-planned 或解除受阻才是稳定保证。 | P2-14；对实际窗口与只在没有新证据时零写分别说明。 |
| C07 受阻恢复形状/候选 | O:57、SC:54 与 C:5943–5950 模式必填不直观，使用 remove 或 retry 单 Owner 时易误解。 | C:4642–4685 恢复必须 ref、action/reason、实际包；移除最后包无有效替代拒，retry 保目标；普通 plan 孤立 ref 静默忽略。 | P2-14；分模式帮助/校验，保留候选确认非提交，拒不合模式。 |
| C08 包路径重叠 | O:80 目录祖先不可跨包正确；C:4498 的拒绝文本把相同/祖先“才可写”写反。 | C:4496–4499 实际重叠返回 reasons；同包重叠也拒。 | P2-14；正反示例及同一 inode 不可两种声明。 |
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
| C31 终端/原生根选择 | T:1–2 的注释宣称只来自会话 cwd，SK:44 原生参数透传；旧文未列终端全局参数和根优先级。 | B:5–8 存根选择，T:20–28 透传子进程环境；须按实际选项位与会话根编译一致。 | 盘点差异；本轮不设计新增根限制或额外防御，不改变原根语义，不提供外部路径例。 |
| C32 自动派单的交付指令 | C:1955 deliverCmd 与 C:1988–1994 baselineList 仅旧 --paths/CSV，C:5221–5223 dispatchExample 另硬编码；单命令帮助不能覆盖这些自动提示入口。 | C:2024–2038 新增量/全量共用尾段，而 C:618–633 已冻结正文原样回读；新增 --paths-json 需同时替换新生成提示，不可追改旧正文。 | P0-4 波1共用模板/示例接缝、波2成员组填词及四问；新 key 提示一致，冻结旧 key 的正文与摘要不变。 |

**只记录、不额外修复**：① 旧任务 route SPEC/E2E 的全工作流边选择有更大边界：内置 W:14/18/19 的 route 标记与 W:25–28 的 design-review SPEC 出边不是同一处，C:2653–2668 只按 stageDef.route 取决定/edge；因此不宣传“任意阶段登记 route 就保证完整 SPEC 流程通过”，本轮明确禁止猜路由消费/跨阶段回流重判，不借 P2-17 扩改走边或接入外部 SPEC Provider，后续独立规划才定。② dsh settings 候选 schema 的 effort 非空但 M 禁 none（§2.5）；当前以运行时 unresolved 为准，此为输入层/语义层差异，不单开外部配置页修法。③ O:1 已测宿主版本仅历史报告，目录截断、宿主默认深度/允许列表/选模与冷恢复的真实运行状态本轮没有外部宿主源码/实测授权；保留能力边界，必要的隔离宿主 schema 接缝在任务2验，不声称所有版本。④ P3 挂起评测 truth.mjs 的否定句拦截由路线图 8、35 行记录；本轮不读/改历史评测，不补造 P3 实测。SC 中验收分流、成员不越权、固定职责、原话与历史卡/展示规范，RU 中规则三层覆盖、同源 clarity 诊断及角色/Lead 规则界线，与当前工具方向一致（参见 C:223–249,6569–6686,6892–6918）；不因没机械强制就删掉业务纪律。以上冲突/遗漏为本任务可核的全部接口事实差异；外部宿主私有/未读环境不是额外断言。

## 6. 模块拆缝和任务2四路实施接缝（提案，合稿统一命名）

推荐一个深帮助 Module（非把每个 CLI 命令再包一层处理器）。C:80–135 实际 parser、C:5611–5635 帮助用 spec、C:5793–6471 细分文案、C:6489–6727 主题/总览、C:168–219 fix 分散且常互相漂移；C:6740–6858 同文件主体命令分派已足够深，拆出这些帮助相关职责后业务校验继续在 handler/intake/store/dsh-map，避免重复业务 validator 及框架化重写。模块只依赖纯 command contract、真实规则读取、静态脱敏内容，不读取任务目录/调用推进、不缓存宿主配置、不持锁等待宿主；CLI 与 DSH/native/error 测试都是其实际调用者，入口方便独立验证。

**接口及文件分工（下列为拟议文件，当前不存在）**：

| 拟议文件 | 小接口（伪签名）与不变量 | Task2 写者 |
|---|---|---|
| runtime-v3/help/contract.mjs | COMMAND_SPECS（21项）、GLOBAL_SPECS（描述既有全局选项）、HELP_TOPICS；每项定义单值/多值/布尔、值类型、必需/互斥模式、字面文本位、兼容识别但拒用标记、所属内容组；只新增 paths-json、confirm（布尔），route 仍原参数；根/主题别名/分支 registry。这里不装帮助文章或重复业务校验；阶段 kind 与模型枚举引用已有定义或由接口导出常量；结构化错误定位、成员完整清单操作语法共享。 | 波1 runtime-bugfix-and-split |
| runtime-v3/help/parse.mjs | parseCommand(argv) 返回互斥 help/command/error；classifyHelpQuery(argv)、isStrictReadOnlyHelpArgs(argv) 由同 grammar 派生，纯且零 I/O；旧导出 KNOWN_COMMANDS、classifyHelpQuery/isStrictReadOnlyHelpArgs 由 CLI 兼容 re-export。parse 结果中布尔明确、不再遍历原 argv。 | 波1 |
| runtime-v3/help/index.mjs（入口） | async getHelp(query,{projectRoot,packageRoot,userRulesRoot,readFileFn,readdirFn}) → JSON，统一 root/command/topic，参数 usage/required/repeatable/type 默认结构来自 contract；root 总览只指针、按帮助分件决定 leadGeneralRules 反吐位置；lead/clarity 继续直接调用 rules 的真实加载；未知 topic USAGE；资源不全返回 complete:false/diagnostics，不读任务事实。所有新增主题严格匹配 contract，不允许动态路径。 | 波1 |
| runtime-v3/help/errors.mjs、content.mjs | renderFailure({command,code,message,reasons?,issues?,operation?}) 返回现有 JSON envelope+fix/精确帮助指针；局部字段错误模板从对应组内容读取；有界文本、禁止回显整个输入。loadHelpGroup(group) 只按固定文件集合读取脱敏静态数据（按需、可注入读桩、缺失明确诊断，无旧 reference fallback）；L0 nativeDescription(name) 同步读取静态描述文本（启动不读其它主题），缺资源仅最短缺失诊断与 help 指路。业务校验不依赖可选长文或新的状态。 | 波1 |
| runtime-v3/help/member-hints.mjs（拟议） | renderMemberActionHint({task,key,role,outcome?,hasWritable?,baseline?}) 只使用当波实际值与 contract 产生操作提示/清单说明/示例的共用结果，按固定 member-review 数据填短词，不依赖正文/长帮助读取。供 C:1955,1988–1994,5221–5223 统一调用；缺内容用语法准确的最短导航，不阻断合法业务；复用 C:618–633 冻结导出，不以新模板替换旧正文。 | 波1；波2仅成员数据填词。 |
| runtime-v3/help/lifecycle.json、member-review.json、recovery-ops.json | 分组数据 {commands:{name:{summary,parameterNotes,examples:[{args,preconditions}],notes,seeAlso,…}}, fixes:{code:[{when,fix,example?}]}}；示例原生 args 为字符串数组（终端格式从同一例生成），预条件只为测试/提示不作为工具额外参数。命令 ID/flag 与固定 contract 匹配，错误分支不自己定义解析器。member-review.json 另含 dispatchHints（Owner 新提示的短说明/帮助导航与示例文字，参数形状仍由 contract 生成）；每组独占各自文件。 | 波2 对应三包 |
| runtime-v3/help/topics.json、native.json | 主题树、新 tw-dispatch/相关 topic 内容、root 导航短句、共享字段说明、L0 system/tool 描述，不直接附旧 reference；theme/规则读取由 index 调真实 resolver。原生描述从固定 native.json 读，输入/输出 schema 和执行逻辑已经波1修好；Skill 读取这些入口，不复制全部 JSON。 | 波2 dsh-and-skill-sync |

选静态 JSON 作为内容数据，是为了让第二波只写数据及绑定引导、第三波可遍历验证每个示例，而非多份手写 validator；若合稿选择 .mjs 纯数据导出也可，接口及**唯一所有权**需等价。不新增独立帮助文件状态、缓存或远程接口。内容字段由波1在 contract 定死（含必要专题 ID，和帮助分件对齐），不让四包为实现各自帮助各改 parser。缺组文件是可诊断不完整帮助，公共语法/错误码仍可用，通过固定文件名按需读取；仅在波1拆分至波2落齐的开发中间态允许明确 incomplete，不能发布半成品、不能从旧 28.9 KB 参考回退。若波1需维护既有测试的过渡基线，使用测试桩注入合成内容来验证路由，不能产生一份待后续包改写的重叠产品文件。最终完整组及所有引用可达是强验收。

**实施顺序与互斥范围**：

1. 波次1 单包 runtime-bugfix-and-split：独占既有 CLI、终端入口、Store/Intake（仅确需守卫/锁内校验）、模型或意图公用校验、DSH tw/tw-dispatch 真实输入/输出 schema 与 adapter（先接原生描述读取接口，错误回执与共享无损 writable codec）；修 P0/P1 代码与 P2 需前置守卫的实现，抽 contract/parse/index/errors/content/member-hints 等 shared .mjs 文件；独占 C:1955/1988–1994/5221–5223 新提示模板和调用接缝，不改历史冻结正文。保留 CLI 的业务 switch、原导出、锁及现有规则加载，避免在 help 引入对 CLI 的反向 import。对已有测试因接口变更的调用调整由该包独占，新增 runtime 守卫专项。**不**写待第二波四个组内容、DSH settings 的 L0 新文案或主 Skill；第二波不再改上述公共源码。先实际冻结参数/回执/主题 registry 与可执行的错误接口，只有这一步合并通过才开放文本包。
2. 波次2 并行四包（必须独占实际文件，不用整个 help/ 或 dsh/ 目录作宽授权）：
   - help-lifecycle：仅 lifecycle.json（open、intent、roles、plan、dispatch-plan、run、decide、route，8 命令及这些 error fix/示例）。
   - help-member-review：仅 member-review.json（deliver、review，2 命令；15 格矩阵、角色凭证、纠偏、dispatchHints 的新派单短文案和四问；不改波1 模板执行接口）。
   - help-recovery-ops：仅 recovery-ops.json（gate、models、init、restore、refresh-artifacts、retire、release-writer、dispatch-abort、migrate、archive、agent-map，11 命令）。路线图原 8+2+10=20 少1，按实际采用 8+2+11=21，不把 help 作为其中一条业务命令。
   - dsh-and-skill-sync：topics.json、native.json、[DSH settings](../../dsh/settings.js)（L0 系统段调用新静态描述）、[主 Skill](../../skills/team-work-v3/SKILL.md)；根 help 和新增 topic 文案、工具描述与精简 Skill 的分工，保留既有 lead/clarity 同源规则；若需新测试，各包独占自己的夹具文件，不能修改 shared parser/其它组。旧 references 不剪贴、暂保原文件只作对照，不在任务2提前处置。前三包以 contract 的真实接口写，不在帮助中造新能力；若发现真实校验不支持批准字段，先报给合并职责/Lead 按合法返工处理，不偷偷横向编辑。
3. 波次3 impl-verify：独占总一致性测试文件及发布/文件清单（[根 package.json](../../package.json)、[仓库文件清单](../file-inventory.json) 按实际打包清单需要同步），不改前四组数据/产品接口（发现真缺陷按原包返工）。机制验收：命令集合 21=parser=help 总览=细分注册；已识别但拒用参数不得伪装为有效，条件必填/互斥/重复/默认/类型一致；所有别名/topic/seeAlso/fix 路径可达且纯读；JSON 示例在合成预条件/真实 parser 与业务校验下执行正例，负例回执指向的修正示例也能通过，调用无意外外部 provider；三组＋topics＋native 内容齐备、发布根包路径可解析、禁止默认旧文整载、utf8 字节预算，G5 跨端 writable 字段往返与无非法调用、G7 新派单/续派模板及旧冻结字节一致性；原 help 严格配置故障降级、lead/clarity 真实源诊断与发布测试保持；运行完整 npm test，只有确实运行的证据可报通过。实际盲测及模型请求不在此波，留任务3–5。

以上是任务2的实施分配设计而非当前执行/派单。跨波也要遵守全计划写范围互斥：波1所有共享执行模块冻结，波2新增或独占数据/Skill，波3只新增验证及打包清单；若要返工由 Lead 走原合法恢复，不临时借目录越界。所有新文件必要性限于拆缝与一致性门禁，后续实施时更新文件清单，本设计阶段不写这些路径。

## 7. 证据等级、当前自检与未覆盖

- 静态审计：直接读取 C 全部命令入口、共享解析、21 单命令/总览/主题帮助、各 handler 的参数/关键条件，S/I/M/D/T/DS、默认 W/P 及 G/F 对照；按 SK 与四篇参考逐段比对，见 §2–5 行号。证据以工作树（包括启动前已有修改）为准，不把旧已安装版/历史报告抄成现状。
- 本轮只进行了单次本地 Node 内存/只读探针（无任务路径/制品读写，无真实配置/宿主/模型调用）：导入 KNOWN_COMMANDS.size 得 21；调用 tw 的 models 携未声明参数返回 ok:true（证实白名单缺失）；分类 run --help=command 且 strictHelp=true，intent 的 raw-requirement 值为 --help 时 kind=none、strictHelp=false（证实兼容字面）；tw help tw-dispatch 实际返回 packageReference.content 28,909 UTF-8 B（紧凑 JSON 在将 source 路径归一为通用占位后 33,231 B）；normalizeModelRef 合成字符串返回 MODEL_REF_INVALID，同字段合成对象可规范化；使用注入的 runTw 回桩（{ok:true,stop:"completed"}）且合成空档位快照，原生缺省与 [] 生成相同命令数组、字面 none 返回 TW_DISPATCH_WRITABLES_INVALID。无持久副作用；没有运行真实 dispatch/restore/archive/init 或测试跑批。
- 现有自动测试仅作为验收接缝定位（未执行、未计通过数）：[runtime-v3-cli.test.mjs:1362、1851](../../tests/runtime-v3-cli.test.mjs#L1362)、[runtime-v3-dsh.test.mjs:642](../../tests/runtime-v3-dsh.test.mjs#L642) 已有角色/agent-map 回归；派发、插件、仓库契约及核心/波次/不变量等既有测试按任务2实际选择并全跑，历史批准数据不修改。§4 每项的正反、零写或提交失败/恢复保证是待验证设计要求，不是本轮测试报告。实际 DSH 版本的 schema union/回执兼容、全部坏状态测试与真模型按需帮助是否足够，必须分别在任务2隔离宿主与任务3–5盲测验收，不能由本分件冒称已验证。

**交给合稿**：将 §2–3 作为现状参数事实表、§4 作为拟批准的全部运行时变化/破坏性兼容和测试判据、§5 作为独立冲突清单、§6 作为任务2四路接缝；把另外分件的 L0–L4 文案/四问与上述修复后合同一一对齐（特别 archive 最小披露与布尔确认/restore/paths-json、roles 原始存储/有效语义差分、none 与 kind 无分隔冒号、派单模板/冻结、15 格、refresh、route 原参数与简单留痕），同一项不允许两套参数。用户批准前只留方案，不改产品源码。
