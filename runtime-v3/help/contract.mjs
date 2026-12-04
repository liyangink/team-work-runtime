// 唯一命令语法源。required/requiredWhen 也描述由业务层核验的条件；
// 不把意图、授权、派单身份或历史 JSON 的业务校验提前到帮助层。
const value = (type = "string", extra = {}) => ({ arity: 1, repeatable: false, type, ...extra })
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
const legacyOpen = { legacyRejected: true, rejection: "新任务的列表只用 --replace JSON 完整初始化；不接受旧 --constraint/--exclusion/--acceptance/--scope-note。" }
const legacyIntent = { historicalOnly: true }
const def = (group, flags, extra = {}) => ({ group, flags, ...extra })
const lifecycle = (flags, extra) => def("lifecycle", flags, extra)
const member = (flags, extra) => def("member-review", flags, extra)
const ops = (flags, extra) => def("recovery-ops", flags, extra)

export const COMMAND_SPECS = Object.freeze({
  open: lifecycle({ name: required(), objective: text({ required: true }), entry: value("stage", { default: "research", defaultMode: "workflow" }), risk: { ...risk, default: "normal" },
    "raw-requirement": text({ default: "" }), replace: { ...replace, default: {} }, gap: repeat("JSON object", { default: [], shared: ["P-gap"] }),
    "user-direction": direction, "expert-review": expert, "expert-stage": expertStage, "route-requests": routeRequests, access,
    constraint: repeatedText(legacyOpen), exclusion: repeatedText(legacyOpen), acceptance: repeatedText(legacyOpen), "scope-note": repeatedText(legacyOpen),
  }, { paired: true }),
  intent: lifecycle({ task, objective: text(), risk, "raw-requirement": text(), replace, "add-gap": repeat("JSON object", { shared: ["P-gap"] }),
    "answer-gap": text({ requiredWhen: "--answer", pairedWith: "answer", shared: ["P-answer"] }),
    answer: text({ requiredWhen: "--answer-gap", pairedWith: "answer-gap", shared: ["P-answer"] }),
    "user-direction": direction, "expert-review": expert, "expert-stage": expertStage, "route-requests": routeRequests, access,
    "check-scope-changes":value("JSON array"),
    "add-constraint": repeatedText(legacyIntent), "add-exclusion": repeatedText(legacyIntent), acceptance: repeatedText(legacyIntent), "scope-note": repeatedText(legacyIntent),
  }, { paired: true }),
  roles: lifecycle({ task, set: repeat("role=model", { shared: ["P-model"] }), clear: repeat("role", { enum: ["owner", "challenger", "expert"] }),
    resolve: bool({ forbiddenWith: ["set", "clear"] }), "user-direction": direction }),
  plan: lifecycle({ task, packages: value("JSON array", { requiredWhen: "不使用 --resolve-blocked", shared: ["P-model", "P-writable", "P-kind"] }),
    "resolve-blocked": value("JSON object", { pairedWith: "blocked-ref" }), "blocked-ref": value("string", { pairedWith: "resolve-blocked", requiredWhen: "--resolve-blocked" }), "check-scope-changes":value("JSON array"), "user-direction": direction }),
  "dispatch-plan": lifecycle({ task, writable: repeat("path:kind | none", { requiredWhen: "单 Owner 首派未准备或批准范围", shared: ["P-writable", "P-kind"] }),
    json: bool(), "user-direction": direction, "managed-by": value("string", { internal: true }) }),
  run: lifecycle({ task, writable: repeat("path:kind", { legacyRejected: true, rejection: "run 已只读，不接受 --writable；推进请用 tw-dispatch 或 tw dispatch-plan。" }) }),
  decide: lifecycle({ task, choice: required("number"), "decision-id": value("string", { requiredWhen: "多卡或 intent/artifact-refresh/package-recovery/round-limit" }), note: text(), delegated: bool({description:"实际受托者单独签发；终端无可核身份时拒绝"}),
    "user-direction": { ...direction, allowedWhen: "仅实际人工门返工可附 amend（可省）" } }),
  route: lifecycle({ task, route: required("enum", { enum: ["spec", "e2e"] }), decision: required("enum", { enum: ["run", "skip"] }), basis: text({ requiredWhen: "--decision skip", nonBlankWhen: { decision: "skip" } }), "user-direction": direction }),
  deliver: member({ task, key, outcome: required("enum", { enum: ["delivered", "blocked"] }), summary: text({ required: true }),
    paths: repeatedText({ type: "path (CSV)", default: [], requiredWhen: "delivered 且有可写范围时，paths 或 paths-json 择一" }),
    "paths-json": value("JSON string[]", { forbiddenWith: ["paths"], requiredWhen: "delivered 含逗号文件名" }),
    checks: value("JSON array", { default: [] }), "check-scope-evidence": value("JSON array"), unresolved: value("JSON array", { default: [] }) }),
  review: member({ task, key, recommendation: required("enum", { enum: ["accept", "rework", "escalate"] }), summary: text({ required: true }),
    findings: value("JSON array", { default: [] }), "check-scope-evidence": value("JSON array"), verdict: value("JSON object", { requiredWhen: "Expert 派单" }) }),
  gate: ops({ task }), models: ops({}), init: ops({ force: bool() }),
  restore: ops({ task, path: text({ required: true }), list: bool(), source: value("reportId@ver", { requiredWhen: "显式选择历史版本（list 优先）" }) }),
  "refresh-artifacts": ops({ task, package: value("string", { requiredWhen: "多包任务（单 Owner 禁传）" }), "paths-json": value("JSON string[]", { requiredWhen: "无有效基线", default: "已有基线完整清单" }), retake: value("原验收卡 decisionId", { forbiddenWith: ["paths-json"] }), reason: text({ required: true }) }),
  retire: ops({ task, wave: required("waveId"), reason: text({ required: true }), "user-direction": direction }),
  "release-writer": ops({ task, key, reason: text({ required: true }), quote: text({ requiredWhen: "未传 --revoke" }), method: text({ default: "人工核实停写" }), revoke: bool({ forbiddenWith: ["quote", "method"], businessCondition: true }) }),
  "dispatch-abort": ops({ task, key, code: value(), reason: text({ default: "创建前预检失败未启动" }) }),
  migrate: ops({ task }), archive: ops({ task, confirm: bool() }),
  "agent-map": ops({ task, key, agent: text({ required: true }), "model-hint": value("JSON object", { legacyRejected: true, rejection: "agent-map 不接受 --model-hint；角色/包模型走 tw roles / tw plan。" }) }),
})

export const GLOBAL_SPECS = Object.freeze({ "project-root": value("directory", { default: "TW_PROJECT_ROOT > cwd", shared: ["P-root"] }) })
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
export function encodeWritableSpec(item) {
  const invalid = (field, expected) => { throw Object.assign(new Error("可写声明 " + field + " 需要" + expected), { field, expected }) }
  if (!item || typeof item !== "object" || typeof item.path !== "string" || !item.path.trim()) invalid("path", "非空字符串")
  if (typeof item.kind !== "string" || !new RegExp(WRITABLE_KIND_PATTERN).test(item.kind)) invalid("kind", "非空且不含冒号的字符串")
  const path = item.path.trim(), kind = item.kind.trim()
  const token = path + ":" + kind
  const decoded = parseWritableEntry(token)
  if (decoded.path !== path || decoded.artifactKind !== kind) invalid("kind", "可无损编码的产物类型")
  return token
}

// 原生纯 JSON 的描述键；schema 仍在绑定层生成，文案组不定义类型。
export const NATIVE_PARAMETER_KEYS = Object.freeze({ system: [], tw: ["args"], "tw-dispatch": ["task", "note", "writables", "writables[].path", "writables[].kind", "userDirection", "userDirection.quote", "userDirection.fields"] })
export function publicParameters(command) {
  const spec = COMMAND_SPECS[command]
  return Object.entries(spec.flags).filter(([, info]) => !info.legacyRejected && !info.internal).map(([name, { literalHelp, shared, pairedWith, nonBlankWhen, businessCondition, ...info }]) => ({ flag: "--" + name, required: false, ...info }))
}
export function commandUsage(command) {
  return "tw " + command + publicParameters(command).map((info) => {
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
  "dispatch-writable",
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
  "replace-version",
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
  "unknown-help",
  "writables-field",
  "writables-shape"
])
