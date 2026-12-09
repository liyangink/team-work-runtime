import { COMMAND_SPECS, commandUsage } from "./contract.mjs"
import { loadHelpGroup } from "./content.mjs"

// 波次间缺内容时仍给本次真缺陷及现有危险操作的准确恢复指路。最终文案由各组 fixes 提供。
const safeUnknown = "先核原操作是否已提交及原会话/报告，保留已有事实；不能判定则暂停并请用户或维护者处理，不盲目重投。"
const WAIT_MEMBER_GUIDANCE = '立即向用户一句话简报并结束本轮，等待成员完成通知；禁止继续轮询 tw status、list_agents、用 send_message 催促或重复派发。同轮仅收单或无报告的 finished/settled/inactive 通知也直接输出最终答复并停轮，不再调用工具；有真实新报告才另轮核验。'
export function shortLiteral(value, limit = 160) {
  const s = typeof value === "string" ? value : value === null ? "null" : Array.isArray(value) ? "<array>" : typeof value === "object" ? "<object>" : String(value)
  return JSON.stringify(s.length > limit ? s.slice(0, limit) + "…" : s)
}
const fallback = {
  TASK_HISTORY_ONLY:"旧任务仅供查资料；核实旧写者停写，以不同名字 open 并真实重新授权，不复制卡或派单。",
  PROTOCOL_UNSUPPORTED:"保留原件，核对支持的协议版本；不得降级运行或手改标识。",
  CONTRACT_UNCONFIRMED:"核对本次完整实际候选及停写/前置；明确无信息差的人授用 --user-quote，其他使用实际原卡。成员范围争议交 blocked 保留原版。",
  READY_STALE:"核当前 ready/slots 后按真实已批准依据重新写一次 brief；旧 ref 或原已发波不补投。",
  AUTH_ACTOR_INVALID:"从本任务实际绑定的 Lead 或获派成员会话执行，不靠角色名或卡号冒名。",
  AUTH_RESOURCE_INVALID:"核对实际目标的任务、阶段、包生命期及完整地址；旧资源不可访问新对象。",
  AUTH_ITEM_INVALID:"核实际合法后继边、目标计划及完整写界；查 tw help intent，不建立通用授撤权。",
  AUTH_PATH_ALIAS:"核对真实文件与目录身份，按物理对象分配唯一写者；无法确认则使用隔离工作区。",
  SEAL_SIGNER_UNRESOLVED:"不代签；保留原卡供 Human 本人确认，或由 Human 明确委派可核身份的非作者再签。",
  TASK_FORMAT_READ_ONLY:"格式 2 或其他原格式只读；使用原受控版本收尾，或核实停写后另名开任务重新授权，不迁移旧号。",
  CHECK_SCOPE_INVALID:"核对实际失败及本次确切义务调整、派单项号和具体证据；未关闭的失败不可改写成 pass。",
  ROUTE_REQUIRED:"只处理本次显式指定的分叉；依法登记匹配的实际选择或撤回对应义务，不走默认边。",
  WORKFLOW_EDGE_INVALID:"核对图上的唯一 pass 或明确的 defaultOutcome/onExplicit，不按边顺序猜测。",
  TASK_EXISTS: "先用 tw status <实际名> 核状态；新工作用另一个合法任务名，不覆盖原任务。",
  TASK_NOT_FOUND: "核对当前项目及实际任务名；未读取到任务。",
  TASK_NAME_INVALID: "任务名用小写字母或数字开头，其后小写字母、数字或连字符，共 1–64 字符。",
  OPEN_INPUT_REQUIRED: "tw open --name <任务名> --objective <目标>，可选 --entry <阶段>。",
  ENTRY_UNKNOWN: "检查当前 workflow 声明的阶段后修正 --entry。",
  ARCHIVE_INCOMPLETE: "保留活动任务和归档，核对完整性与可信备份，由用户/维护者决定如何恢复，不能直接删除。",
  LOCK_UNAVAILABLE: "核原调用和并发写者是否结束；确定操作未提交且安全时再重试。",
  LOCK_CORRUPT: "保留事实，等内置锁恢复；持续异常由维护者核实，不随手删除锁。",
  ROLES_CORRUPT: "保留原 agents.json 与会话 ID，从可信备份或经核验的原映射恢复；不能用 roles --resolve 重建映射，无法核验时请用户决定。",
  AGENTS_STATE_CORRUPT: "保留账本与会话 ID，从可信备份或经核验的原映射恢复；不能用 roles --resolve 猜造映射。",
  RESTORE_BASELINE_UNAVAILABLE: "先 tw restore --task <任务> --path <文件> --list；核实际历史版本，由 Human 明确确认本次覆盖及停写；无快照又无候选且原验收请求不可恢复，按实际 H 用 refresh-artifacts --retake 准备原范围取证。不能猜恢复源。",
  RESTORE_SOURCE_INVALID: "用 tw restore --task <任务> --path <文件> --list，从 versions 选有效 reportId@ver；坏版不可选。",
  PREVIEW_STALE:"重新只读预览实际目标、字节/权限或归档清单，再由真实用户确认当前影响。",
  RESTORE_PENDING:"该任务暂停写入；维护者在实际停写与持锁条件下核对原批次和前后字节/权限，证据一致才移除 restore.pending。",
  RESTORE_ROLLED_BACK:"原盘已核验恢复；核本次失败原因后重新预览。",
  RETIRE_EVIDENCE_REQUIRED:"按缺项核对原投递记录；已发未交先登记真实映射，已交单只在本次退役补原映射；确未发由 Human 逐 key 给依据。",
  RESTORE_CONFIRM_REQUIRED:"完整呈现实际所选版本、现盘差异与覆盖风险；确认本次原话及停写齐备后才实际覆盖，现盘一致则停止。",
  ARCHIVE_CONFIRM_REQUIRED: "完整呈现实际预览，经真实用户同意后使用 --confirm --preview-token <刚取得的凭据> --user-quote <本次明确原话>；取消则不调用。",
  PLAN_REJECTED: '按原因修正 --packages 数组，例如 [{"id":"alpha","writable":["docs/a.md:design"],"done":["完成方案"],"model":{"provider":"sample-provider","modelName":"sample-model"},"dependsOn":[]}]。相同/祖先路径不能重复授权，model/tier 二选一；未决或在途先走原恢复出口。',
  MODEL_REF_INVALID: '使用 {"provider":"sample-provider","modelName":"sample-model"}，effort/family 可选非空；effort 不设时省略，禁止 none。',
  PLAN_MODEL_UNRESOLVED: "用 tw models 核实际所需档位；补配置或显式提供合法 ModelRef 对象；不猜模型。",
  DECISION_STALE: "核当前卡与实际展示记录，按原被答卡 ID 和原序号决定；失效按原入口重签或合法取消，不挪用旧答复。",
  GAP_ID_DUPLICATE: "新增 gap 使用唯一 id 或省略自动分配；遇历史歧义答复，先核完整问题及用户方向，走原修订或终止路径，不猜首项。",
  INTAKE_REJECTED: "逐项修正 reasons，保持真实派单 key 和原有效制品；身份/基线失鲜由 Lead 核对新波，授权争议以 blocked 空清单报告。",
  RELEASE_KEY_UNKNOWN: "核对已作废 Owner 的实际派单 key，不猜 key。",
  RELEASE_KEY_NOT_OWNER: "解除只适用于已作废 Owner；使用实际 Owner 派单。",
  RELEASE_KEY_NOT_RETIRED: "尚未作废；按实际未结波依法 retire 后再核实停写。",
  RELEASE_SESSION_UNRESOLVED: "保留原文件和 ID，从可信原映射恢复，不能猜停写。",
  RELEASE_SESSION_IN_USE: "原会话仍被未结派单使用，先合法结束/作废并实际核实。",
  RELEASE_SCOPE_UNKNOWN: "原冻结范围不可验证，保留原事实，核对授权范围及会话。",
  DISPATCH_ABORTED: "已安全结清的受控首派由 Lead 修配置重新推进，不用旧 key。",
  ABORT_NOT_ELIGIBLE: "不是已证未启动的受控首派，保留原会话，按合法在途恢复。",
  AGENT_MAP_CONFLICT: "保留原映射，核实际合法会话目标；不改 ID 绕过冲突。",
  ROLES_UNRESOLVED: "tw models 查缺档；映射可信时按明确用户方向 roles --set 或独立 --resolve。",
  PACKAGE_MODEL_UNRESOLVED: "核包级固化模型；按实际方向 plan 明确对象或合法复用 roles.owner。",
  REQUIRES_FRESH_SESSION: "按已有会话换模型专用卡的实际选项请用户决定，不手工换 ID。",
  RELEASE_EVIDENCE_INCOMPLETE: "真实核实后补非空 --quote 与 --reason，若给 --method 须非空。",
  INTAKE_RAW_REQUIRED: "用 tw intent --task <任务> --raw-requirement <实际原文> 补漏，无法核实先请用户。",
  INTAKE_ROLES_UNRESOLVED: "tw models 核缺档；登记簿可信方按用户方向 roles --resolve 或 roles --set，补实际所需角色。",
  INTAKE_UNCONFIRMED: "用原推进通道核当前完整确认卡，按真实用户答复与 ID 登记后再派发。",
  INTAKE_FINGERPRINT_STALE: "核当前合同与完整确认卡，原推进通道重签并请用户实际确认。",
  DISPATCH_INPUT_REQUIRED: "单 Owner 先在 tw plan 声明 --path <路径> 或 --writable <路径>:<kind>，明确空写界用 --no-files。",
  ATTEMPT_WRITER_SAFETY_UNKNOWN: "暂停重叠范围，依法作废且真实核实停写后才用 tw release-writer。",
  STATE_CORRUPT: "保留原任务和记录，从可信事实或备份核对恢复，证据不足不猜测重建。",
  TW_DSH_CONFIG_UNRESOLVED: '核当前配置快照；严格只读帮助如 {"args":["help","plan"]} 可降级，业务不猜配置。',
  TW_CWD_UNRESOLVED: "先确认正确项目的 DSH 会话工作目录。",
  TW_DISPATCH_CWD_UNRESOLVED: "先确认正确项目的 DSH 会话工作目录。",
  TW_DISPATCH_TASK_REQUIRED: "task 填 tw open 创建的实际任务名。",
}

// 三段式回执只消费处理器已知的结构化结果，不用 ok/stop 或中文说明推断提交。
export function attachReceipt(result,{command,surface='cli',effect:observedEffect}={}){
  if(!result||typeof result!=='object')return result
  const card=result.card??result,items=surface==='tw-dispatch'?(result.dispatched??result.inflight??[]):[]
  const blockers=[...(result.reasons??[]),...(result.issues??[]),...(result.blockers??[]),...(card!==result?card.blockers??[]:[]),...items.filter(i=>i.ok===false).map(i=>({key:i.key,code:i.code,message:i.message})),...(result.checks??[]).filter(c=>c.result!=='pass'),...(result.findings??[]).filter(f=>f.disposition==='must-fix'),...(result.unresolved??[]),...(result.blockedPackages??card.blockedPackages??[])]
  for(const pending of [...(result.pendingDecisions??card.pendingDecisions??[]),...(result.staleDecisions??card.staleDecisions??[])])if(pending.blockers?.length)blockers.push(...pending.blockers.map(b=>({decisionId:pending.decisionId,...b})))
  const rejected=result.ok===false||card.ok===false
  if(rejected&&!blockers.length&&!['RESTORE_CONFIRM_REQUIRED','ARCHIVE_CONFIRM_REQUIRED'].includes(result.code))blockers.push({code:result.code??card.code,message:result.message??card.message})
  const query=['status','gate'].includes(command),preview=['RESTORE_CONFIRM_REQUIRED','ARCHIVE_CONFIRM_REQUIRED'].includes(result.code)
  const activity=result.issues?.some(i=>['dispatch-retired','dispatch-aborted'].includes(i.rule))
  let effect=observedEffect??result.receipt?.effect??(preview||query&&!rejected?'observed':result.idempotent||result.replay?'replayed':result.accepted?'committed':'unknown')
  let kind='STOP',message='本次操作结束，不附带后续写入或推进授权。'
  if(query){message=rejected?'未取得可核验查询结果；本次停止。':'查询完成，无任务变更；本次停止'}
  else if(result.code==='RESTORE_PENDING'||blockers.some(b=>b?.code==='RESTORE_PENDING')){kind='RECOVER';message='该任务存在未解恢复记录；由维护者在停写及持锁条件下核原批次、前后字节和普通权限，不继续确认或派发。'}
  else if(preview){
    if(result.target?.status==='same')message='现盘已是所选原字节，无恢复需要；本次停止。'
    else if(blockers.some(b=>b.code==='WRITER_SAFETY_UNKNOWN'||b.code==='DECISION_PENDING')){kind='RECOVER';message='先核实重叠写者停写及当前资源卡冲突；本次不执行覆盖。'}
    else {kind='WAIT_USER';message='完整呈现本次预览及风险，尚未执行；用户明确同意后才用 --confirm --preview-token <本次预览凭据>。'}
  }else if(items.length){
    if(result.nextAction==='recover'){kind='RECOVER';message='核对实际逐项回执；保留已确认结果，不重投未知项。'}
    else {kind='WAIT_MEMBER';message=(result.nextAction==='wait-prior-turn'?'只等待已核实的旧轮活动及通知；部分条目本轮未送。':'已核本轮宿主收单；收单不等于成员活动、完成或通知可达。')+WAIT_MEMBER_GUIDANCE}
  }else if(result.stop==='completed'||result.stop==='archived'||result.status==='completed'||result.status==='archived'){message='任务已结束，本次停止。'}else if(effect==='unknown'||effect==='partial'){
    kind='RECOVER';message=safeUnknown
  }else if(rejected){
    if(activity&&effect==='committed'){blockers.push({code:'WRITER_ACTIVITY_RECORDED',message:'迟到活动已记录；没有接受新报告。'});kind='STOP';message='报告未收；由原 Lead 核对已记活动。'}
    else {kind='CORRECT';message=result.fix??card.fix??'纠正本次实际拒绝条件；保留原事实。'}
  }else if(result.stop==='awaiting-user'||card.status==='awaiting-user'){
    kind='WAIT_USER';message='保持静止，仅等待实际卡片答复或明确的必要用户输入。'
  }else if(result.stop==='wait-inflight'){
    kind='WAIT_MEMBER';message='原波在途，尚无完成事实。'+WAIT_MEMBER_GUIDANCE
  }else if(result.stop==='blocked'){
    kind='RECOVER';message=blockers.find(b=>typeof b==='object'&&b.recovery)?.recovery??'保留原事实，先核当前实际阻碍。'
  }else if(result.accepted){message=effect==='replayed'?'原报告已登记，本次为重放，成员停止。':'报告已登记，成员本次结束；登记不等于验收通过。'}
  else if(effect==='replayed')message='原结果重放；未换版或重复耗权。'
  return {...result,receipt:{effect,blockers,exit:{kind,message}}}
}

export function renderFailure({ command, code = "RUNTIME_ERROR", message, reasons, issues, operation, effect, surface = "cli", ...fields }, options) {
  // 来自 CLI 的透传修法不被平台覆盖；否则按实际结构化分支查本组，再查公用组。
  const group = Object.hasOwn(COMMAND_SPECS, command) ? COMMAND_SPECS[command].group : null
  const groups = [...new Set([group, surface === "cli" ? "topics" : "native", ...(surface === "cli" ? [] : ["topics"])].filter(Boolean))]
  const data = groups.map((g) => loadHelpGroup(g, options).data).filter(Boolean)
  const entries = data.flatMap((d,index)=>[...(d.fixes[code]??[]),...(['deliver','review'].includes(command)&&code==='INTAKE_REJECTED'?(d.fixes.USAGE??[]):[])].map(entry=>({...entry,groupIndex:index,data:d})))
  const normalizedIssues = issues?.map((issue) => {
    const info = group && issue.flag?.startsWith("--") ? COMMAND_SPECS[command].flags[issue.flag.slice(2)] : null
    return info && !issue.expected && ["json-syntax", "json-shape"].includes(issue.rule) ? { ...issue, expected: info.type } : issue
  })
  const tags = normalizedIssues?.length ? normalizedIssues : [{}]
  const picked = tags.map(({ rule }) => {
    const facts = { command, code, rule, operation, surface }
    return entries.filter((entry) => Object.entries(entry.when).every(([k, v]) => facts[k] === v)).sort((a, b) => Object.keys(b.when).length - Object.keys(a.when).length || a.groupIndex - b.groupIndex)[0]
  }).filter(Boolean)
  const precise=picked.filter(entry=>Object.hasOwn(entry.when,"rule"));const fixes=[...new Set((precise.length?precise:picked).map(entry=>entry.fix))]
  let fix = fields.fix ?? (fixes.length ? fixes.join("\n") : (code === "RELEASE_EVIDENCE_INCOMPLETE" && operation === "revoke" ? "撤销用 --revoke 与非空 --reason；禁止 --quote/--method。" : fallback[code]))
  if (!fix) fix = code === "USAGE" && group ? commandUsage(command) + "；查 tw " + command + " --help。" : code === "USAGE" ? "查 tw help 的已登记命令和主题。" : safeUnknown + (group ? " 查 tw " + command + " --help。" : "")
  if(["status","gate"].includes(command)&&["TASK_NOT_FOUND","RUNTIME_ERROR"].includes(code))fix="核对任务名称及项目根；未读取到可信状态，查询结束。"
  if(['deliver','review'].includes(command)&&code==='AUTH_RESOURCE_INVALID')fix='本次报告需要当前实际许可；成员不自行扩大权限。若无法依原合同交付，Owner 以 blocked 空清单保留旧版；评审者报告实际阻碍，请原 Lead 核 Human 的许可与合法重派。'
  // 评审恢复指引由各具体结构化标签选出；静态修法与帮助共源。
  if(command==='review'&&normalizedIssues?.some(i=>i.rule==='review-bytes'||i.rule==='review-baseline')&&!fixes.length)fix='记录实际材料或派单基线不符；评审者可只读查看 restore 预览/版本。只有获权者经实际确认才能覆盖或刷新，重新独立评审。'
  const selectedExample = ["status","gate"].includes(command)||command==='review'&&normalizedIssues?.some(i=>i.rule==='review-bytes'||i.rule==='review-baseline')?null:picked.find((entry) => entry.example)
  const example = typeof selectedExample?.example === "string" ? Object.values(selectedExample.data.commands ?? {}).flatMap((d) => d.examples).find((e) => e.id === selectedExample.example) : selectedExample?.example
  return attachReceipt({ ...fields, ok: false, code, message: String(message ?? "本次操作未能确认成功"), ...(reasons !== undefined ? { reasons } : {}), ...(normalizedIssues?.length ? { issues: normalizedIssues } : {}), ...(operation ? { operation } : {}), fix, ...(example ? { example } : {}) },{command,surface,effect})
}