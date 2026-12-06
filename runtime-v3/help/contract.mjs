// 唯一命令语法源。required/requiredWhen 也描述由业务层核验的条件；
// 不把意图、授权、派单身份或历史 JSON 的业务校验提前到帮助层。
const value = (type = "string", extra = {}) => ({ arity: 1, repeatable: false, type, nonBlank:true, rule:"value-shape", ...extra })
const repeat = (type = "string", extra = {}) => value(type, { repeatable: true, ...extra })
const bool = (extra = {}) => ({ arity: 0, repeatable: false, type: "boolean", default: false, ...extra })
const required = (type = "string", extra = {}) => value(type, { required: true, ...extra })
const text = (extra = {}) => value("string", { literalHelp: true, ...extra })
const repeatedText = (extra = {}) => repeat("string", { literalHelp: true, ...extra })
const task = required("string", { shared: ["P-task"] })
const key = required("string", { shared: ["P-key"] })
const direction = value("JSON object", { shared: ["P-direction", "P-direction-keys", "P-direction-model"] })
const risk = value("enum", { enum: ["normal", "high", "critical"], shared: ["P-risk"] })
const replace = value("JSON object", { shared: ["P-replace", "P-slots"] })
const expert = value("enum", { enum: ["policy", "require", "skip"], shared: ["P-expert"] })
const expertStage = repeat("stage=setting", { shared: ["P-expert"] })
const access = value("JSON object", { description: "有限权限预设及精确单项；确认卡展示实际展开明细" })
const routeRequests = value("JSON array", { description: "按实际分叉指定允许的 run/skip 集合；[] 为撤回指定" })
const def = (group, flags, extra = {}) => ({ group, flags, surfaces:["cli","tw"], effect:"proposal", ...extra })
const lifecycle = (flags, extra) => def("lifecycle", flags, extra)
const member = (flags, extra) => def("member-review", flags, extra)
const ops = (flags, extra) => def("recovery-ops", flags, extra)

// 技术结论与交付形态的唯一判别表；兼容结构化报告也按此表核验。
export const FORM_RECOMMENDATION = Object.freeze({ready:"accept",revise:"rework",refer:"escalate"})
export const EXPERT_FORMS = Object.freeze({accept:["ready"],rework:["ready","revise"],"choose-option":["ready","revise","refer"],"need-more-evidence":["ready","revise","refer"],"escalate-to-user":["ready","revise","refer"]})
export function expertCombinationError(technical,recommendation){
  const form=Object.keys(FORM_RECOMMENDATION).find(f=>FORM_RECOMMENDATION[f]===recommendation)
  return EXPERT_FORMS[technical]?.includes(form)?null:"Expert 双结论矛盾：technical="+technical+" 时形态 form 只能为 "+(EXPERT_FORMS[technical]?.join("|")??"合法结论")+"。"
}

export const COMMAND_SPECS = Object.freeze({
  open: lifecycle({ name: required(), objective: text({ required: true }), entry: value("stage", { default: "research", defaultMode: "workflow" }), risk: { ...risk, default: "normal" },
    "raw-requirement": text({ default: "" }), replace: { ...replace, default: {} }, gap: repeat("JSON object", { default: [], shared: ["P-gap"] }),
    "user-direction": direction, "expert-review": expert, "expert-stage": expertStage, "route-requests": routeRequests, access,
  }, { paired: true }),
  intent: lifecycle({ task, objective: text(), risk, "raw-requirement": text(), replace, "add-gap": repeat("JSON object", { shared: ["P-gap"] }),
    "answer-gap": text({ requiredWhen: "--answer", pairedWith: "answer", shared: ["P-answer"] }),
    answer: text({ requiredWhen: "--answer-gap", pairedWith: "answer-gap", shared: ["P-answer"] }),
    "user-direction": direction, "expert-review": expert, "expert-stage": expertStage, "route-requests": routeRequests, access,
    "check-scope-changes":value("JSON array"),
  }, { paired: true }),
  roles: lifecycle({ task, set: repeat("role=model", { shared: ["P-model"] }), clear: repeat("role", { enum: ["owner", "challenger", "expert"] }),
    resolve: bool({ forbiddenWith: ["set", "clear"] }), "user-direction": direction }),
  plan: lifecycle({ task, path: repeatedText({type:"path",forbiddenWith:["packages","no-files","resolve-blocked"]}), writable: repeat("path:kind",{forbiddenWith:["packages","no-files","resolve-blocked"],shared:["P-writable","P-kind"]}), "no-files":bool({forbiddenWith:["packages","resolve-blocked"]}), packages: value("JSON array", { shared: ["P-model", "P-writable", "P-kind"] }),
    "resolve-blocked": value("JSON object", { pairedWith: "blocked-ref" }), "blocked-ref": value("string", { pairedWith: "resolve-blocked", requiredWhen: "--resolve-blocked" }), "check-scope-changes":value("JSON array"), "user-direction": direction }),
  "dispatch-plan": lifecycle({ task, json: bool() },{surfaces:["cli","dispatch"],effect:"progress"}),
  status: lifecycle({ task },{positionals:["task"],effect:"read"}),
  decide: lifecycle({ task, choice: required("number"), "decision-id": value("string", { requiredWhen: "多卡或意图、刷新、包恢复/变更、轮限、route-choice" }), note: text(), delegated: bool({description:"实际受托者单独签发；终端无可核身份时拒绝"}),
    "user-direction": { ...direction, allowedWhen: "仅实际人工门返工可附 amend（可省）" } }),
  route: lifecycle({ task, route: required("enum", { enum: ["spec", "e2e"] }), decision: required("enum", { enum: ["run", "skip"] }), basis: text({ requiredWhen: "--decision skip", nonBlankWhen: { decision: "skip" } }), "user-direction": direction }),
  deliver: member({ task, key, outcome: required("enum", { enum: ["delivered", "blocked"] }), summary: text({ required: true }),
    path: repeatedText({type:"path",forbiddenWith:["paths","paths-json"]}),
    "pass-check": repeatedText({forbiddenWith:["checks","no-checks"]}), "fail-check": repeatedText({forbiddenWith:["checks","no-checks"]}), "not-run-check": repeatedText({forbiddenWith:["checks","no-checks"]}), "no-checks":bool({forbiddenWith:["checks"]}),
    paths: repeatedText({ type: "path (CSV, compatibility)",compatibility:true }),
    "paths-json": value("JSON string[]", { forbiddenWith: ["paths"],compatibility:true }),
    checks: value("JSON array", {compatibility:true}), "check-scope-evidence": value("JSON array"), unresolved: value("JSON array", { default: [] }) }),
  review: member({ task, key, recommendation: value("enum", { enum: ["accept", "rework", "escalate"],requiredWhen:"Challenger" }), summary: text({requiredWhen:"Challenger"}),
    technical: value("enum",{enum:Object.keys(EXPERT_FORMS),requiredWhen:"Expert",forbiddenWith:["recommendation","verdict"]}),
    form: value("enum",{enum:Object.keys(FORM_RECOMMENDATION),requiredWhen:"非 accept 技术结论",pairedWith:"technical"}),
    because: text({requiredWhen:"Expert",pairedWith:"technical"}),confidence:value("enum",{enum:["low","medium","high"],requiredWhen:"Expert",pairedWith:"technical"}),
    next: text({requiredWhen:"Expert",pairedWith:"technical"}),risk:repeatedText({pairedWith:"technical"}),
    findings: value("JSON array", { default: [] }), "check-scope-evidence": value("JSON array"), verdict: value("JSON object", {compatibility:true}) }),
  gate: lifecycle({ task },{positionals:["task"],effect:"read"}), models: ops({},{effect:"read"}), init: ops({ force: bool() }),
  restore: ops({ task, path: text({ required: true }), list: bool({forbiddenWith:["confirm","source","preview-token"],rule:"restore-mode"}), confirm:bool({pairedWith:'preview-token',rule:"preview-token"}), "preview-token":value('string',{pairedWith:'confirm',rule:"preview-token"}), source: value("reportId@ver", { requiredWhen: "显式选择历史版本" }) },{effect:"preview-or-write"}),
  "refresh-artifacts": ops({ task, package: value("string", { requiredWhen: "多包任务（单 Owner 禁传）" }), "paths-json": value("JSON string[]", { requiredWhen: "无有效基线", default: "已有基线完整清单" }), retake: value("原验收或Expert待决卡 decisionId", { forbiddenWith: ["paths-json"] }), evidence:value("JSON object",{pairedWith:"retake",forbiddenWith:["paths-json"]}), reason: text({ requiredWhen:"实际刷新请求",nonBlank:false }) }),
  retire: ops({ task, wave: required("waveId"), reason: text({ required: true }), "user-direction": direction }),
  "release-writer": ops({ task, key, reason: text({ requiredWhen:"实际核实或撤销",nonBlank:false }), quote: text({ requiredWhen: "未传 --revoke",nonBlank:false }), method: text({ default: "人工核实停写",nonBlank:false }), revoke: bool({ forbiddenWith: ["quote", "method"], businessCondition: true }) }),
  "dispatch-abort": ops({ task, key, code: value(), reason: text({ default: "创建前预检失败未启动" }) },{surfaces:["dispatch"],effect:"write"}),
  migrate: ops({ task }), archive: ops({ task, confirm: bool({pairedWith:'preview-token',rule:'preview-token'}), 'preview-token':value('string',{pairedWith:'confirm',rule:'preview-token'}) },{effect:'preview-or-write'}),
  "agent-map": ops({ task, key, agent: text({ required: true }), "model-hint": value("JSON object", { legacyRejected: true, rejection: "agent-map 不接受 --model-hint；角色/包模型走 tw roles / tw plan。" }) }),
})

export const GLOBAL_SPECS = Object.freeze({ "project-root": value("directory", { default: "TW_PROJECT_ROOT > cwd", shared: ["P-root"] }) })
// 多卡及资源相关确认必须按实际展示的 ID 答复；卡面、帮助和执行共用。
export const EXPLICIT_DECISION_KINDS=Object.freeze(['intent','artifact-refresh','package-recovery','package-edit','round-limit','route-choice'])
export function needsExplicitDecisionId(cards){return cards.length>1||cards.some(c=>EXPLICIT_DECISION_KINDS.includes(c.kind))}
export const COMMAND_ALIASES=Object.freeze({run:"status"})
export const canonicalCommand=command=>Object.hasOwn(COMMAND_ALIASES,command)?COMMAND_ALIASES[command]:command
export const KNOWN_COMMANDS = Object.freeze(new Set(Object.keys(COMMAND_SPECS)))
export const HELP_TOPICS = Object.freeze({
  "tw-dispatch": { kind: "topic", topic: "tw-dispatch" },
  lead: { kind: "topic", topic: "lead", point: "general" },
  "lead decision": { kind: "topic", topic: "lead", point: "decision" },
  "lead dispatch": { kind: "topic", topic: "lead", point: "dispatch" },
  "lead progress": { kind: "topic", topic: "lead", point: "progress" },
  "clarity public": { kind: "topic", topic: "clarity", subtopic: "public" },
  "clarity review": { kind: "topic", topic: "clarity", subtopic: "review" },
})
export const SHARED_KEYS = Object.freeze(["P-task", "P-key", "P-risk", "P-replace", "P-slots", "P-gap", "P-answer", "P-expert", "P-direction", "P-direction-keys", "P-direction-model", "P-model", "P-writable", "P-kind", "P-root", "P-exit"])
export const DISPATCH_NOTICE_KEYS = Object.freeze(["D-deliver-base-none", "D-deliver-base-kept", "D-deliver-base-empty", "D-deliver-call", "D-deliver-example"])
export const DISPATCH_TOPIC_KEYS = Object.freeze(["T-dispatch-1", "T-dispatch-2", "T-dispatch-out", ...Array.from({ length: 11 }, (_, i) => "T-dispatch-" + (i + 3))])
export const DECISION_TOPIC_KEYS = Object.freeze(Array.from({ length: 10 }, (_, i) => "K" + (i + 1)))

// 只负责编码字段，不替代 CLI 实际路径、权限、文件类型校验。
export const WRITABLE_PATH_PATTERN = "\\S"
export const WRITABLE_KIND_PATTERN = "^(?![\\s\\S]*:)[\\s\\S]*\\S[\\s\\S]*$"
export function parseWritableEntry(entry) {
  const sep = entry.lastIndexOf(":")
  return { path: entry.slice(0, sep), artifactKind: entry.slice(sep + 1) }
}

// 原生纯 JSON 的描述键；schema 仍在绑定层生成，文案组不定义类型。
export const NATIVE_PARAMETER_KEYS = Object.freeze({ system: [], tw: ["args"], "tw-dispatch": ["task", "note"] })
export function publicParameters(command) {
  const spec = COMMAND_SPECS[command]
  return Object.entries(spec.flags).filter(([, info]) => !info.legacyRejected && !info.internal).map(([name, { literalHelp, shared, pairedWith, nonBlankWhen, businessCondition, ...info }]) => ({ flag: "--" + name, required: false, ...info }))
}
export function commandUsage(command) {
  return "tw " + command + (COMMAND_SPECS[command].positionals?.length?" <任务名>（或 --task <任务名>）":"") + publicParameters(command).filter(info=>!(COMMAND_SPECS[command].positionals&&info.flag==="--task")).map((info) => {
    const item = info.flag + (info.arity ? " <" + (info.enum?.join("|") ?? info.type) + ">" : "") + (info.repeatable ? "..." : "")
    return " " + (info.required ? item : "[" + item + "]")
  }).join("")
}

// L4 when.rule 的冻结目录；标签来自实际发射点，不是新业务拒绝码。
export const REASON_TAGS = Object.freeze([
  "abort-input",
  "agent-map-input",
  "boolean-value",
  "contract-inflight",
  "contract-ownership",
  "contract-writer",
  "decide-amend",
  "decision-artifacts",
  "decision-choice",
  "decision-contract-stale",
  "decision-corrupt",
  "decision-escalation-legacy",
  "decision-human-stale",
  "decision-id",
  "decision-intake-stale",
  "decision-model-stale",
  "decision-prerequisite",
  "decision-round-stale",
  "decision-stale",
  "delivery-file",
  "delivery-paths",
  "delivery-scope",
  "delivery-shape",
  "direction-amend",
  "direction-fields",
  "direction-key",
  "direction-quote",
  "direction-shape",
  "dispatch-aborted",
  "dispatch-key",
  "dispatch-retired",
  "duplicate-flag",
  "expert-inflight",
  "expert-review",
  "expert-stage",
  "expert-unprotected",
  "gap-answer-ambiguous",
  "gap-answer-pair",
  "gap-answer-unknown",
  "gap-duplicate",
  "gap-shape",
  "help-slot",
  "json-shape",
  "json-syntax",
  "legacy-flag",
  "missing-value",
  "model-ref",
  "paths-mode",
  "plan-dependency",
  "plan-inflight",
  "plan-model",
  "plan-overlap",
  "plan-pending",
  "plan-recovery-candidate",
  "plan-recovery-mode",
  "plan-recovery-package",
  "plan-recovery-ref",
  "plan-recovery-shape",
  "plan-shape",
  "plan-writable",
  "positional-token",
  "recovery-authorization-stale",
  "recovery-candidate",
  "recovery-choice",
  "recovery-plan-stale",
  "recovery-report-stale",
  "refresh-authorization",
  "refresh-authorization-stale",
  "refresh-baseline-stale",
  "refresh-choice",
  "refresh-file",
  "refresh-file-stale",
  "refresh-inflight",
  "refresh-package",
  "refresh-paths",
  "refresh-plan-stale",
  "refresh-reason",
  "refresh-stale",
  "release-key",
  "release-method",
  "release-mode",
  "release-quote",
  "release-reason",
  "replace-duplicate",
  "replace-shape",
  "restore-baseline",
  "restore-path",
  "restore-source",
  "retire-reason",
  "retire-wave",
  "review-accept",
  "review-baseline",
  "review-bytes",
  "review-combination",
  "review-plan",
  "review-rework",
  "review-scope",
  "review-shape",
  "review-verdict",
  "risk",
  "roles-assignment",
  "roles-mode",
  "route-basis",
  "route-value",
  "unknown-command",
  "unknown-flag",
  "unknown-help"
])

// 两原生容器用同一声明生成 schema，并在 execute 重验（schema 不是身份凭据）。
export const NATIVE_CONTRACTS=Object.freeze({tw:{args:{type:'array',items:{type:'string'},required:true}},'tw-dispatch':{task:{type:'string',required:true},note:{type:'string'}}})
export function nativeParameters(name,descriptions={}){const slots=NATIVE_CONTRACTS[name];return {type:'object',additionalProperties:false,properties:Object.fromEntries(Object.entries(slots).map(([k,{required,...schema}])=>[k,{...schema,...(descriptions[k]?{description:descriptions[k]}:{})}])),required:Object.keys(slots).filter(k=>slots[k].required)}}
export function nativeInputIssues(name,input){const spec=NATIVE_CONTRACTS[name],issues=[];if(!input||typeof input!=='object'||Array.isArray(input))return [{rule:'json-shape',at:'$',message:'原生参数须为对象。'}];for(const k of Object.keys(input))if(!Object.hasOwn(spec,k))issues.push({rule:'unknown-flag',at:k,message:'不支持额外参数。'});for(const [k,slot] of Object.entries(spec)){const v=input[k];if(v===undefined&&!slot.required)continue;if(slot.type==='array'?(!Array.isArray(v)||!v.length||v.some(x=>typeof x!=='string')):(typeof v!=='string'||!v.trim()))issues.push({rule:'json-shape',at:k,expected:slot.type==='array'?'非空字符串数组':'非空字符串',message:'原生参数类型或空值不合法。'})}return issues}
export const FINDING_SPEC=Object.freeze({severity:['info','risk','blocker'],fields:['severity','statement','disposition','scope','failure'],disposition:['must-fix','context'],scopeKinds:['all-covered','packages'],failure:'本派单冻结的失败项号（从1起）'})
