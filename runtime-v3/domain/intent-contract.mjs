// 意图合同的值语义：新旧模式、完整快照、逐项认领与当前阶段实质投影。
// 不读取文件，也不判断自由文本授权；CLI 准备与已提交事实回读共用这些比较。
import { clauseList, clauseInputList } from "./clauses.mjs"
import { INTAKE_VERSION, REF_VERSION, protectedIntake } from "./task-format.mjs"
import { digestValue } from "./digests.mjs"
import { applyPackageChanges } from "./resource-edits.mjs"

// 正常合同只使用后继业务字段；旧输入/历史仅作读兼容，不能与另一份新字段并存而取其一。
export function successorsOf(intent={}) {
  const rows=intent.successors??intent.access?.successors??[]
  if(!Array.isArray(rows)||intent.successors!==undefined&&intent.access?.successors!==undefined&&!sameValue(intent.successors,intent.access.successors))throw Object.assign(new Error("后继范围不是唯一明确的业务候选。"),{code:"USAGE"})
  return rows
}

// 生效合同的实际业务差额只有这一处解释；投影、冷读与条款核对共用。不处理拟议值。
export function applyConfirmedContractEffect(snapshot,event){
  const d=event.detail
  if(!snapshot)return snapshot
  if(event.type==="stage-advanced"&&d.activation)return d.activation.snapshot
  if(event.type==="route-recorded"&&d.requestCreated)return {...snapshot,intent:{...snapshot.intent,routeRequests:[...(snapshot.intent.routeRequests??[]).filter(x=>x.stage!==d.stage),d.requestCreated]}}
  if(event.type==="package-resources-committed"&&!d.proposedOnly){
    const packages=snapshotPackages(applyPackageChanges(snapshot.packages,d.delta))
    const next={...snapshot,packages,intent:{...snapshot.intent,...(d.scopeChanges?.length?{checkScopeChanges:[...(snapshot.intent.checkScopeChanges??[]),...d.scopeChanges]}:{})}}
    if(packages.length&&snapshot.intent.successors===undefined)delete next.firstWritable
    return next
  }
  return snapshot
}

export const ROLE_KEYS = ["owner", "challenger", "expert"]


export const sameValue = (a, b) => a === undefined || b === undefined ? a === b : digestValue(a) === digestValue(b)
export const recordObject = (value) => value && typeof value === "object" && !Array.isArray(value)


export function canonicalModelRef(ref) {
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) return null
  if (typeof ref.provider !== "string" || !ref.provider.trim() || typeof ref.modelName !== "string" || !ref.modelName.trim()) return null
  return {
    provider: ref.provider,
    modelName: ref.modelName,
    ...(ref.effort !== undefined ? { effort: ref.effort } : {}),
    ...(ref.family !== undefined ? { family: ref.family } : {}),
  }
}
export const REPLACE_FIELDS = { acceptance: "intent.acceptance", constraints: "intent.constraints", waivers: "intent.waivers", exclusions: "intent.exclusions", scopeNotes: "intent.scope.notes" }
export const validTextList = (value) => Array.isArray(value) && value.every((v) => typeof v === "string" && v.trim()) && new Set(value).size === value.length
export const newSemantics = (intent) => intent?.semanticsVersion === 1

// 模式显式标记，不能因损坏/缺字段而退回旧义。
export function validIntentSemantics(intent, version,format=2) {
  if (!recordObject(intent)) return false
  if (version === undefined) return !Object.hasOwn(intent, "semanticsVersion") && !Object.hasOwn(intent, "waivers")
  return version === 1 && intent.semanticsVersion === 1 && [intent.acceptance, intent.constraints, intent.waivers, intent.exclusions, intent.scope?.notes].every(format>=3?clauseList:validTextList)
}

export function assertTaskSemantics(intent, journal) {
  const version = journal.find((e) => e.type === "task-opened")?.detail?.semanticsVersion
  const format=journal[0]?.detail?.initialScope?.intakeVersion
  const snapshots = journal.flatMap((e) => [e.detail?.intent, e.detail?.snapshot?.intent, e.detail?.intakeSnapshot?.intent].filter((v) => v != null))
  if (!validIntentSemantics(intent, version,format) || snapshots.some((v) => !validIntentSemantics(v, version,format))) {
    throw Object.assign(new Error("意图语义版本或列表事实缺失、不一致或未知；保留原任务，核对首开、快照与备份后恢复，不按旧口径猜测。"), { code: "STATE_CORRUPT" })
  }
}

export function validateReplace(value,{canonical=false,format=INTAKE_VERSION}={}) {
  if (!recordObject(value) || Object.entries(value).some(([key, list]) => !Object.hasOwn(REPLACE_FIELDS, key) || !(format>=3?(canonical?clauseList(list):clauseInputList(list)):validTextList(list)))) {
    throw Object.assign(new Error("--replace 需要 JSON 对象，仅接受 acceptance/constraints/waivers/exclusions/scopeNotes 的完整有序条款数组（新文字或 ref/redeclare）；缺省不改，[] 清空，不接受重复条目。"), { code: "USAGE", issues: [{ flag: "--replace", rule: "replace-shape" }] })
  }
  return value
}

// 入参允许省略无依赖；只有这一种缺省形状等价，非空依赖、次序及其他包字段保持完整比较。
export function normalizePackageDefinition(pkg) {
  return recordObject(pkg) && pkg.dependsOn === undefined ? { ...pkg, dependsOn: [] } : pkg
}

export function snapshotPackages(packages) {
  return (Array.isArray(packages) ? packages : []).map(normalizePackageDefinition).map((p) => ({
    id: p.id, model: canonicalModelRef(p.model),
    writable: Array.isArray(p.writable) ? p.writable.map(String) : [],
    done: Array.isArray(p.done) ? p.done.map(v=>typeof v==="string"?v:{...v}) : [],
    dependsOn: Array.isArray(p.dependsOn) ? p.dependsOn.map(String) : [],
  }))
}

export function intakeSnapshot({ task, roles, packages, includeExpert = protectedIntake(task.scope?.intakeVersion) }) {
  const intent = task.intent ?? {}
  const scope = intent.scope && typeof intent.scope === "object" && !Array.isArray(intent.scope) ? intent.scope : {}
  return {
    ...(protectedIntake(task.scope?.intakeVersion) ? {
      scope: {
        entry: task.scope.entry,
        completion: task.scope.completion,
        outputs: (task.workflow?.stages?.find((stage) => stage.id === task.scope.entry)?.outputs ?? []).map(String),
        // 全流程内实际阶段产出也属于机械合同；签全表，比较时只取当前适用阶段。
        ...(newSemantics(intent) && task.scope.completion?.mode === "workflow" ? { stageOutputs: Object.fromEntries((task.workflow?.stages ?? []).map((stage) => [stage.id, (stage.outputs ?? []).map(String)])) } : {}),
      },
      ...((intent.successors!==undefined||!(Array.isArray(packages) && packages.length)) ? { firstWritable: task.scope.firstWritable ?? null } : {}),
    } : (task.scope?.firstWritable ? { firstWritable: task.scope.firstWritable } : {})),
    ...(task.scope?.writableByStage ? { writableByStage: task.scope.writableByStage } : {}),
    intent: {
      objective: String(intent.objective ?? ""),
      constraints: Array.isArray(intent.constraints) ? intent.constraints.map(v=>typeof v==="string"?v:{...v}) : [],
      exclusions: Array.isArray(intent.exclusions) ? intent.exclusions.map(v=>typeof v==="string"?v:{...v}) : [],
      rawRequirement: String(intent.rawRequirement ?? ""),
      scope,
      acceptance: Array.isArray(intent.acceptance) ? intent.acceptance.map(v=>typeof v==="string"?v:{...v}) : [],
      gaps: Array.isArray(intent.gaps) ? intent.gaps.map((gap) => ({ ...gap })) : [],
      risk: String(intent.risk ?? "normal"),
      ...(newSemantics(intent) ? { semanticsVersion: 1, waivers: intent.waivers } : {}),
      ...(intent.expertReview && includeExpert ? { expertReview: intent.expertReview } : {}),
      ...(intent.successors!==undefined?{successors:successorsOf(intent)}:intent.access!==undefined?{access:intent.access}:{}), routeRequests:intent.routeRequests??[],...(intent.checkScopeChanges?{checkScopeChanges:intent.checkScopeChanges}:{}),
    },
    roles: Object.fromEntries(ROLE_KEYS.map((role) => [role, canonicalModelRef(roles?.[role])])),
    packages: snapshotPackages(packages),
  }
}

export function intakeBusinessFields(snapshot) {
  const fields = new Map()
  if (!snapshot) return fields
  const put = (field, value) => { if (value !== undefined && value !== null) fields.set(field, value) }
  const intent = snapshot.intent
  for (const key of ["objective", "rawRequirement", "constraints", "exclusions", "acceptance", "waivers", "gaps", "successors", "access", "routeRequests", "checkScopeChanges"]) put("intent." + key, intent[key])
  put("intent.risk", intent.risk)
  put("intent.expertReview.default", intent.expertReview?.default)
  for (const [stage, value] of Object.entries(intent.expertReview?.stages ?? {})) put("intent.expertReview.stages." + stage, value)
  for (const [key, value] of Object.entries(intent.scope ?? {})) {
    if (!["entry", "outputs"].includes(key) || !sameValue(value, snapshot.scope?.[key])) put("intent.scope." + key, value)
  }
  put("scope.entry", snapshot.scope?.entry)
  put("scope.completion", snapshot.scope?.completion)
  put("scope.outputs", snapshot.scope?.outputs)
  for (const [stage, outputs] of Object.entries(snapshot.scope?.stageOutputs ?? {})) put("scope.stageOutputs." + stage, outputs)
  put("firstWritable", snapshot.firstWritable)
  for (const [stage, scope] of Object.entries(snapshot.writableByStage ?? {})) put("writableByStage." + stage, scope)
  for (const role of ROLE_KEYS) put("roles." + role, snapshot.roles?.[role])
  put("packages.$order", snapshot.packages.map((pkg) => pkg.id))
  for (const pkg of snapshot.packages) for (const key of ["model", "writable", "done", "dependsOn"]) put("packages[" + pkg.id + "]." + key, pkg[key])
  return fields
}

export function intakeFieldChanges(before, after) {
  const previous = intakeBusinessFields(before), current = intakeBusinessFields(after)
  return [...new Set([...previous.keys(), ...current.keys()])].flatMap((field) => {
    const from = previous.get(field), to = current.get(field)
    return sameValue(from, to) ? [] : [{ field, from: from ?? null, to: to ?? null }]
  })
}

export function intentObligations(before, after) {
  return intakeFieldChanges(before, after).flatMap(({ field, from, to }) => {
    if (!before && (["scope.completion", "scope.outputs"].includes(field) || field.startsWith("scope.stageOutputs.") || field === "intent.risk" && to === "normal")) return [] // 入口机械决定产出/结束方式。
    if (!Array.isArray(to)) {
      if (field === "firstWritable" && after.packages.length) return [] // 有包时单 Owner 上界不适用。
      // 删包由显式的 package ID 集合授权；既不逐项授权已不存在的可写，也不把它算成增加。
      if (field.startsWith("packages[") && !after.packages.some((pkg) => field.startsWith("packages[" + pkg.id + "]."))) return []
      return [{ field, value: to }]
    }
    const old = Array.isArray(from) ? from : []
    if (field === "packages.$order") return !old.length && !to.length ? [] : [{ field, value: to }]
    if (old.some((item) => !to.some((entry) => sameValue(entry, item))) ||
        !sameValue(old, to.filter((item) => old.some((entry) => sameValue(entry, item))))) return [{ field, value: to }]
    return to.filter((item) => !old.some((entry) => sameValue(entry, item))).map((item) => ({ field, item }))
  })
}

// 同一字段/条目被后续修改或重新认领时，旧来源不能凭值碰巧改回而复活。
export function latestPreparationFor(prepares, item) {
  return prepares.findLast((e) => (Array.isArray(e.detail.covered) && e.detail.covered.some((row) => sameValue(row, item))) || e.detail.changes.some((c) => {
    if (c?.field !== item.field) return false
    if (!Object.hasOwn(item, "item")) return true
    return [c.from, c.to].filter(Array.isArray).filter((list) => list.some((entry) => sameValue(entry, item.item))).length === 1
  }))
}

// 改回也必须有本次来源。新模式逐字段判断（含同时变更其他槽的情况），旧模式保留原口径。
export function directObligations(base, snapshot, prepares) {
  const obligations = intentObligations(base?.snapshot, snapshot)
  if (!base?.snapshot || !prepares.some((e) => e.detail.changes.length)) return obligations
  if (!newSemantics(snapshot.intent) && (obligations.length || base.fingerprint !== digestValue(snapshot))) return obligations
  const current = intakeBusinessFields(snapshot), previous = intakeBusinessFields(base.snapshot)
  const last = new Map(prepares.flatMap((e) => e.detail.changes.map((change) => [change.field, change])))
  for (const c of last.values()) {
    const value = current.get(c.field) ?? null
    if (sameValue(value, c.to) && sameValue(value, previous.get(c.field) ?? null)) obligations.push({ field: c.field, value })
  }
  return obligations
}

export function stageWritable(snapshot, entry, stage) {
  return stage === entry ? snapshot?.firstWritable : snapshot?.writableByStage?.[stage]
}

// 只取当前阶段执行义务；包集合按 ID 比较，内部有序列表原值保留。
// 角色模型、来源、技术裁决设置等由其原授权及门禁单独保护，不以此替代完整指纹。
export function executionProjection(snapshot, stage, workflow) {
  if (!snapshot) return null
  const { intent, scope, packages } = snapshot
  return {
    objective: intent.objective, constraints: intent.constraints, acceptance: intent.acceptance, waivers: intent.waivers,
    exclusions: intent.exclusions, notes: intent.scope?.notes, routeRequests:intent.routeRequests??[],
    declaredEntry: intent.scope?.entry, declaredOutputs: intent.scope?.outputs,
    entry: scope?.entry, completion: scope?.completion,
    outputs: scope?.stageOutputs?.[stage] ?? (stage === scope?.entry ? scope.outputs : workflow?.stages?.find((s) => s.id === stage)?.outputs ?? []),
    ...(packages.length ? { packages: packages.map(({ id, done, writable, dependsOn }) => ({ id, done, writable, dependsOn })).sort((a, b) => a.id.localeCompare(b.id)) }
      : { writable: stageWritable(snapshot, scope?.entry, stage) ?? null }),
  }
}
