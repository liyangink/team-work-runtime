// store.mjs — 任务目录 I/O（唯一写入通道；原子写 + 锁复用 §6.1 保留件）
import { mkdir, readFile, readdir, lstat } from "node:fs/promises"
import { createHash, randomUUID } from "node:crypto"
import path from "node:path"

import { atomicWrite, atomicJson, withOwnerLock } from "./persistence/transactions.mjs"
import { writableMatch } from "./domain/writable.mjs"
import { deliverBaselines, reportOrderComparator, isPackagePlanEvent } from "./waves.mjs"
import { digestValue } from "./domain/digests.mjs"
import { assertTaskSemantics, validIntentSemantics, normalizePackageDefinition } from "./domain/intent-contract.mjs"
import { applyPackageChanges } from "./domain/resource-edits.mjs"
import { invocation, observeWriteAttempt, observeWriteApplied } from "./domain/caller-context.mjs"
import { superseded } from "./domain/decision-choice.mjs"
import { INTAKE_VERSION, REF_VERSION, protectedIntake, requireWritableFormat } from "./domain/task-format.mjs"
import { PROTOCOL, protocolOf, packageLives } from "./domain/keyseal.mjs"
import { readStableArtifactBytes } from "./persistence/file-artifact-repository.mjs"
import { parseJournal, commitRecipe } from "./persistence/commit-recipe.mjs"
export { parseJournal }

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

export function validName(name) {
  return typeof name === "string" && NAME_RE.test(name)
}

export function controlRoot(projectRoot) {
  return path.join(projectRoot, ".team-work")
}

export function taskRoot(projectRoot, name) {
  if (!validName(name)) {
    const error = new Error(`任务名 ${JSON.stringify(name)} 不合法：小写字母/数字/连字符，≤64 字符`)
    error.code = "TASK_NAME_INVALID"
    throw error
  }
  return path.join(controlRoot(projectRoot), "tasks", name)
}

// 与宿主绑定共用同一 key 锁路径；以 UTF-8 摘要作文件名，避免 key 进入路径语法。
export function dispatchLockPath(projectRoot, name, dispatchKey) {
  if (typeof dispatchKey !== "string" || !dispatchKey) throw Object.assign(new Error("派单 key 必须是非空字符串。"), { code: "DISPATCH_KEY_INVALID" })
  const digest = createHash("sha256").update(dispatchKey, "utf8").digest("hex")
  return path.join(taskRoot(projectRoot, name), "locks", "dispatch-" + digest + ".lock")
}

// 确定性子会话 ID（与 dsh/tw-dispatch.js 共用同一推导源）。
export function deterministicSessionId(task, key) {
  const h = createHash("sha256").update(String(task) + "\u0000" + String(key), "utf8").digest("hex")
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-4" + h.slice(13, 16) + "-" + ["8", "9", "a", "b"][parseInt(h.slice(16, 17), 16) % 4] + h.slice(17, 20) + "-" + h.slice(20, 32)
}

export function archiveRoot(projectRoot, name) {
  if (!validName(name)) throw Object.assign(new Error(`任务名不合法：${name}`), { code: "TASK_NAME_INVALID" })
  return path.join(controlRoot(projectRoot), "archive", name)
}

async function readJson(file, { allowMissing = false } = {}) {
  try {
    return JSON.parse(await readFile(file, "utf8"))
  } catch (error) {
    if (error.code === "ENOENT" && allowMissing) return null
    if (error instanceof SyntaxError) {
      throw Object.assign(new Error(`文件损坏（非 JSON）：${file}`), { code: "STATE_CORRUPT" })
    }
    throw error
  }
}

export async function taskExists(projectRoot, name) {
  try {
    await readFile(path.join(taskRoot(projectRoot, name), "scope.json"), "utf8")
    return true
  } catch (error) {
    if (error.code === "ENOENT") return false
    throw error
  }
}

// intent 初始字段只扩内容、不新增文件（方案 §7.3 骨架断言）：rawRequirement 保留用户原文，
// scope/acceptance/gaps 承载范围、验收与待对齐问题；缺省字段按空处理（旧文件缺字段同样按空）。
export async function initTask({ projectRoot, name, objective, entry, completion, workflowDigest, stages, risk, intent = {}, intakeVersion = INTAKE_VERSION, semanticsVersion = 1 }) {
  const root = taskRoot(projectRoot, name)
  if(intakeVersion!==INTAKE_VERSION||semanticsVersion!==1)throw Object.assign(new Error("不建立旧协议或旧语义任务；历史资料只读，新任务须以 lease/1 完整授权开始。"),{code:"PROTOCOL_UNSUPPORTED"})
  const initialIntent = {
    rawRequirement: typeof intent.rawRequirement === "string" ? intent.rawRequirement : "", objective,
    constraints: Array.isArray(intent.constraints) ? intent.constraints : [], exclusions: Array.isArray(intent.exclusions) ? intent.exclusions : [],
    scope: intent.scope && typeof intent.scope === "object" && !Array.isArray(intent.scope) ? intent.scope : {},
    acceptance: Array.isArray(intent.acceptance) ? intent.acceptance : [], gaps: Array.isArray(intent.gaps) ? intent.gaps : [], revisions: [], risk: risk ?? "normal",
    ...(intent.expertReview ? { expertReview: intent.expertReview } : {}),
    ...(intent.successors !== undefined ? { successors: intent.successors } : intent.access !== undefined ? { access: intent.access } : {successors:[]}),
    routeRequests: intent.routeRequests ?? [],
  }
  if (semanticsVersion === 1) {
    initialIntent.semanticsVersion = 1
    initialIntent.waivers = intent.waivers ?? []
    initialIntent.scope = { ...initialIntent.scope, notes: initialIntent.scope.notes ?? [] }
    if (intakeVersion !== INTAKE_VERSION || !validIntentSemantics(initialIntent, 1,intakeVersion)) throw Object.assign(new Error("新任务需要完整有效的语义列表与意图确认保护。"), { code: "USAGE" })
  } else if (semanticsVersion !== null) throw Object.assign(new Error("未知意图语义版本。"), { code: "USAGE" })
  if (protectedIntake(intakeVersion)) {
    await mkdir(path.dirname(root), { recursive: true })
    try {
      await mkdir(root)
    } catch (error) {
      if (error.code !== "EEXIST") throw error
      const scope = await readJson(path.join(root, "scope.json"), { allowMissing: true })
      if (!scope) throw incompleteTask(name)
      if (protectedIntake(scope.intakeVersion)) await checkInitialFacts(root, name)
      const exists = new Error(`任务 ${name} 已存在。换一个名字，或用 run 继续它。`)
      exists.code = "TASK_EXISTS"
      throw exists
    }
  } else if (await taskExists(projectRoot, name)) {
    const error = new Error(`任务 ${name} 已存在。换一个名字，或用 run 继续它。`)
    error.code = "TASK_EXISTS"
    throw error
  }
  observeWriteAttempt() // 已创建任务骨架；只有首开事实及必要视图都在场才证明成功。
  const at = new Date().toISOString()
  const taskInstance = randomUUID()
  const initialScope = { entry, completion, stages, workflowDigest, createdAt: at, protocol: PROTOCOL, taskInstance, intakeVersion }
  // 项目版本标记（E2E-19）：首次初始化写入；已存在则不动（含 v1 遗留内容）
  await mkdir(controlRoot(projectRoot), { recursive: true })
  const marker = path.join(controlRoot(projectRoot), "project.json")
  if (!await readJson(marker, { allowMissing: true })) {
    await atomicJson(marker, { runtimeMajor: 3, schema: "v3", createdAt: at })
  }
  // 目录骨架只创建运行时实际使用的目录：决定在单文件 decisions.json、门禁判定不落盘（charter §5），
  // 早期 per-file 设计遗留的 decisions/、gates/ 空目录不再创建（2026-09 清理；存量任务目录里的空目录无害，归档时随目录删除）。
  await mkdir(path.join(root, "reports"), { recursive: true })
  await mkdir(path.join(root, "snapshots"), { recursive: true })
  await mkdir(path.join(root, "locks"), { recursive: true })
  await Promise.all([
    atomicJson(path.join(root, "intent.json"), initialIntent),
    atomicJson(path.join(root, "scope.json"), initialScope),
    atomicJson(path.join(root, "artifacts.json"), { items: [] }),
    atomicWrite(path.join(root, "journal.jsonl"), `${JSON.stringify({ seq: 1, at, type: "task-opened", detail: { name, objective, entry, protocol: PROTOCOL, taskInstance, creation: { at, mode: "open", ...(invocation()?.caller?{leadSession:invocation().caller.sessionId,leadParent:invocation().caller.parentSession??null}:{}) }, initialScope, initialIntent, semanticsVersion } })}\n`),
  ])
  observeWriteApplied()
  return { root, at, taskInstance }
}

function incompleteTask(name) {
  return Object.assign(new Error(`任务 ${name} 的初始化可能仍在进行或已中断：先核实原调用结束；若已成功按实际状态继续，若中断或事实不全请保留原目录，并用新名字重新提供原文和计划。`), { code: "TASK_INIT_INCOMPLETE" })
}

async function checkInitialFacts(root, name) {
  const intent = await readJson(path.join(root, "intent.json"), { allowMissing: true })
  let journal
  try { journal = await readFile(path.join(root, "journal.jsonl"), "utf8") } catch (error) {
    if (error.code !== "ENOENT") throw error
    throw incompleteTask(name)
  }
  if (!intent || !journal.trim()) throw incompleteTask(name)
}

async function readPackagePlan(root, strict) {
  let raw
  try { raw = await readFile(path.join(root, "packages.json"), "utf8") } catch (error) {
    if (error.code === "ENOENT") return null
    throw error
  }
  let plan
  try { plan = JSON.parse(raw) } catch {
    throw Object.assign(new Error("包计划损坏（非 JSON）：请检查并恢复 packages.json。"), { code: "STATE_CORRUPT" })
  }
  if (strict && (!plan || !Array.isArray(plan.items))) {
    throw Object.assign(new Error("包计划损坏：packages.json 的 items 必须是数组；请检查并恢复计划。"), { code: "STATE_CORRUPT" })
  }
  return plan
}

async function loadDefinitionsWith(projectRoot) {
  const workflow = JSON.parse(await readFile(path.join(projectRoot, "workflow", "definitions", "engineering.json"), "utf8"))
  const policy = JSON.parse(await readFile(path.join(projectRoot, "team-work", "policies", "default.json"), "utf8"))
  return { workflow, policy }
}

// 仓库内运行时定义文件相对项目根定位（安装布局：.team-work 同级）
export async function loadDefinitions(projectRoot) {
  try {
    return await loadDefinitionsWith(projectRoot)
  } catch {
    const here = path.dirname(new URL(import.meta.url).pathname)
    const workflow = JSON.parse(await readFile(path.join(here, "../workflow/definitions/engineering.json"), "utf8"))
    const policy = JSON.parse(await readFile(path.join(here, "../team-work/policies/default.json"), "utf8"))
    return { workflow, policy }
  }
}

// 协议识别只读；必须在任何任务锁、索引修复或宿主投递之前进行。
export async function inspectTaskProtocol(projectRoot, name, {workflow}={}) {
  const root=taskRoot(projectRoot,name)
  const scope=await readJson(path.join(root,"scope.json"),{allowMissing:true})
  let raw
  try{raw=await readFile(path.join(root,"journal.jsonl"),"utf8")}catch(error){if(error.code!=="ENOENT")throw error; if(scope?.protocol||scope?.taskInstance)throw incompleteTask(name)}
  if(!scope){
    // 已有日志但标识缓存缺失，不把损坏的实例误认作不存在或历史旧版。
    if(raw!==undefined)throw Object.assign(new Error("任务 scope 缺失，保留完整日志并从可信备份核对任务标识。"),{code:"STATE_CORRUPT"})
    return null
  }
  // 当前格式的活动事实在进入任何投影前完成后继权限展开核验；历史档不需要新定义。
  if(scope.protocol===PROTOCOL&&scope.intakeVersion===INTAKE_VERSION&&!workflow)({workflow}=await loadDefinitions(projectRoot))
  const journal=raw===undefined?[]:parseJournal(raw,{workflow})
  const protocol=protocolOf(scope,journal[0])
  return {...protocol,scope,root,journal,workflow}
}

// 格式 2 的权威批次仍按原版本核对；只呈现历史事实，不构造可执行的门/卡或权限。
export async function readFormat2History(header,name){
  const task=await loadKeyseal(header,name,undefined,undefined)
  const journal=header.journal
  return {ok:true,task:name,protocol:header.protocol,intakeVersion:header.intakeVersion,status:'format-read-only',stop:'blocked',objective:task.intent.objective,
    scope:task.scope,acceptance:task.intent.acceptance,constraints:task.intent.constraints,waivers:task.intent.waivers,exclusions:task.intent.exclusions,packages:task.packages??[],artifacts:task.artifacts.items,
    reports:task.reports,history:journal.filter(e=>['task-opened','dispatched','decision-issued','decided','seal-issued','stage-advanced','task-completed'].includes(e.type)),
    note:'历史格式仅查；核实原写者停写后另名恢复或封存。'}
}

// 不执行旧波次机，也不把旧文件的批准或派单带入新协议。
export async function readTaskHistory(projectRoot,name,header) {
  if(header.protocol==='keyseal/1')return readFormat2History(header,name)
  const missing=[]
  const read=async(file)=>{try{return await readJson(path.join(header.root,file),{allowMissing:true})}catch{missing.push(file);return null}}
  const intent=await read('intent.json'),artifacts=await read('artifacts.json'),decisions=await read('decisions.json')
  const reports=[]
  for(const file of await readdir(path.join(header.root,'reports')).catch(()=>[]))if(file.endsWith('.json')){const r=await read('reports/'+file);if(r)reports.push(r)}
  return {ok:true,task:name,status:'history-only',stop:'blocked',waves:[],protocol:'history-only',objective:intent?.objective??header.journal[0]?.detail?.objective??null,
    artifacts:artifacts?.items??[],reports,decisions:decisions?.items??[],missing,history:header.journal.filter(e=>['task-opened','stage-advanced','task-completed','decision-issued','decided','report-committed','blocked-resolved'].includes(e.type)),
    note:'旧任务只读资料，不是可执行门或授权来源。核实旧写者停写后，另开不同名称的新任务并重新授权。'}
}

function projectRegistry(journal) {
  return journal.findLast(e=>e.type==='registry-committed')?.detail?.registry??{roles:{},mappings:{}}
}

async function loadKeyseal(header,name,workflow,policy) {
  const {root,journal,taskInstance}=header
  const head=journal[0].detail
  if(!head.initialIntent||!head.initialScope||head.initialScope.taskInstance!==taskInstance)throw Object.assign(new Error('新协议初始合同缺失；核对原日志。'),{code:'STATE_CORRUPT'})
  let scope=head.initialScope,intent=head.initialIntent,packages=null
  for(const e of journal){
    if(e.type==='route-recorded'&&e.detail.requestCreated)intent={...intent,routeRequests:[...(intent.routeRequests??[]).filter(x=>x.stage!==e.detail.stage),e.detail.requestCreated]}
    if(e.type==='intent-prepared'){
      if(e.detail?.intent)intent=e.detail.intent
      if(e.detail?.scope)scope={...scope,...e.detail.scope,protocol:header.protocol,taskInstance}
    }
    if(e.type==="stage-advanced"){packages=e.detail.activation?.packages?.length?e.detail.activation.packages.map(normalizePackageDefinition):null;if(e.detail.activation?.writable)scope={...scope,writableByStage:{...scope.writableByStage,[e.detail.to]:e.detail.activation.writable}}}
    if(e.type==="package-resources-committed"){packages=applyPackageChanges(packages,e.detail.delta);if(e.detail.scopeChanges?.length)intent={...intent,checkScopeChanges:[...(intent.checkScopeChanges??[]),...e.detail.scopeChanges]}}
    else if(isPackagePlanEvent(e)&&Array.isArray(e.detail?.items))packages=e.detail.items.map(normalizePackageDefinition)
  }
  assertTaskSemantics(intent,journal)
  const reports=projectReportsFromJournal([],journal).sort(reportOrderComparator(journal))
  const decisions=journal.filter(e=>e.type==='decided'&&e.detail?.decisionId&&!superseded(e.detail)).map(e=>({...e.detail,gateId:e.detail.gateId??null,at:e.at}))
  for(const e of journal)if(e.type==='route-recorded')decisions.push({...e.detail,at:e.at})
  const rebuilt=await rebuildArtifacts(root,reports,journal)
  return {root,name,protocol:header.protocol,taskInstance,scope,intent,packages,journal,reports,decisions,registry:projectRegistry(journal),workflow,policy,artifacts:{items:rebuilt.items,journalSeq:artifactProjectionSeq(journal)},...(rebuilt.degraded.length?{artifactsDegraded:rebuilt.degraded}: {})}
}

// R3-1：journal 事件流投影报告（锁内 freshState 与 loadTask 共用同一合并口径）——
// report-committed 事件是报告版本事实的权威；文件报告只作事件缺字段（旧 report-accepted 时代）的补充。
export function projectReportsFromJournal(fileReports, journal) {
  if([PROTOCOL,"keyseal/1"].includes(journal[0]?.detail?.protocol)){
    const reports=[],versions=new Set()
    const dispatches=new Map(journal.filter(e=>e.type==="dispatched").map(e=>[e.detail.key,e.detail]))
    for(const e of journal){if(e.type!=="report-committed")continue;const d=e.detail,key=d?.reportId+"@"+d?.ver,dispatch=dispatches.get(d?.dispatchKey)
      if(!d?.reportId||!Number.isSafeInteger(d.ver)||d.ver<1||versions.has(key)||!Number.isSafeInteger(d.stageEntrySeq)||!Array.isArray(d.requires)||!d.payload||!d.role||!d.effect||d.dispatchKey&&!dispatch||(!d.dispatchKey&&d.origin!=="user-authorized-lead-refresh"))throw Object.assign(new Error("权威报告形状或身份不可核验；不从外部视图补全。"),{code:"STATE_CORRUPT"})
      if(dispatch&&(dispatch.role!==d.role||dispatch.stage!==d.stage||dispatch.stageEntrySeq!==d.stageEntrySeq||dispatch.packageLife!==d.packageLife||dispatch.effect!==d.effect))throw Object.assign(new Error("权威报告与实际派单的阶段、包或效果不一致。"),{code:"STATE_CORRUPT"})
      if(!Array.isArray(d.authorRefs)||!d.authorRefs.length||d.authorRefs.some(a=>a.taskInstance!==journal[0].detail.taskInstance)||d.payloadDigest!==digestValue(d.payload)||dispatch&&digestValue(d.requires)!==digestValue(dispatch.requires)||dispatch&&d.role==="owner"&&(!Array.isArray(d.checkRequires)||digestValue(d.checkRequires)!==digestValue(dispatch.checkRequires)))throw Object.assign(new Error("报告的实际作者、载荷或直接依据与冻结派单不一致。"),{code:"STATE_CORRUPT"})
      versions.add(key)
      const files=d.kind==="deliver"?d.files:null;if(d.kind==="deliver"&&(!Array.isArray(files)||files.some(f=>typeof f.path!=="string"||!f.path||typeof(f.kind??d.kinds?.[f.path])!=="string"||!/^[0-9a-f]{64}$/.test(f.digest??"")||f.digestAlgorithm!=="sha256-bytes-v1")))throw Object.assign(new Error("权威材料清单损坏。"),{code:"STATE_CORRUPT"})
      reports.push({...d,commitSeq:e.seq,at:e.at,...(files?{files:files.map(f=>({...f,kind:f.kind??d.kinds?.[f.path],snapshotRef:f.snapshotRef??"snapshots/"+f.digest+".json"}))}:{})})
    }
    return reports
  }
  const fileByVer = new Map()
  for (const r of fileReports) {
    if (!r?.reportId) continue
    const key = r.reportId + "\u0000" + (r.ver ?? 1)
    fileByVer.set(key, r)
  }
  const eventReports = new Map() // reportId|ver → 事件构造报告
  const eventDigests = new Map()
  for (const e of journal) {
    if (e.type !== "report-committed" || !e.detail?.reportId) continue
    const d = e.detail
    const ver = d.ver ?? 1
    const versionKey = d.reportId + "\u0000" + ver
    if (eventReports.has(versionKey)) {
      if (eventDigests.get(versionKey) !== digestValue(d)) throw Object.assign(new Error("同一报告版本存在冲突的 journal 事实：" + d.reportId + "#v" + ver + "，请核对并恢复账本。"), { code: "STATE_CORRUPT" })
      continue
    }
    eventDigests.set(versionKey, digestValue(d))
    const dispatch = d.dispatchKey == null ? null : journal.find((event) => event.type === "dispatched" && event.detail?.key === d.dispatchKey)?.detail
    const ev = {
      reportId: d.reportId,
      ...(d.dispatchKey != null ? { dispatchKey: d.dispatchKey } : {}),
      role: d.role ?? (d.kind === "review" ? "challenger" : "owner"),
      kind: d.kind ?? "deliver",
      ...((d.round ?? dispatch?.round) != null ? { round: d.round ?? dispatch.round } : {}),
      ...(d.stage != null ? { stage: d.stage } : {}),
      ...(d.package !== undefined ? { package: d.package } : {}),
      ver,
      ...(d.origin ? { origin: d.origin } : {}),
      ...(Array.isArray(d.files) ? { files: d.files.map((f) => ({ ...f, ...(f.kind || d.kinds?.[f.path] ? { kind: f.kind ?? d.kinds[f.path] } : {}), snapshotRef: f.snapshotRef ?? ("snapshots/" + f.digest + ".json") })) } : {}),
      ...(d.payload ? { payload: d.payload } : (Array.isArray(d.paths) ? { payload: { paths: d.paths, ...(d.outcome ? { outcome: d.outcome } : {}) } } : {})),
      ...(d.payloadDigest ? { payloadDigest: d.payloadDigest } : {}),
      ...(d.recommendation !== undefined ? { recommendation: d.recommendation } : {}),
      ...(Array.isArray(d.reviewedPackages) ? { reviewedPackages: d.reviewedPackages } : {}),
      ...(d.taskSha ? { taskSha: d.taskSha } : {}),
      ...(d.reviewedBaseline ? { reviewedBaseline: d.reviewedBaseline } : {}),
      ...(d.author ? { author: d.author } : {}),
      ...(d.decisionId ? { decisionId: d.decisionId } : {}),
      ...(d.replacedReport ? { replacedReport: d.replacedReport } : {}),
      ...(d.effect ? { effect: d.effect } : {}),
      ...(d.requires ? { requires: d.requires } : {}),
      ...(d.stageEntrySeq !== undefined ? { stageEntrySeq: d.stageEntrySeq } : {}),
      ...(d.packageLife !== undefined ? { packageLife: d.packageLife } : {}),
      ...(d.authorRefs ? { authorRefs: d.authorRefs } : {}),
      ...(d.checkScopeEvidence ? { checkScopeEvidence: d.checkScopeEvidence } : {}),
      ...(d.recheck ? { recheck: d.recheck } : {}),
      ...(d.failureTargets ? { failureTargets:d.failureTargets }:{}),
      commitSeq: e.seq,
      at: e.at ?? null,
    }
    eventReports.set(versionKey, ev)
  }
  // 同 key 覆盖旧报告文件时，新提交事件携带被覆盖的旧 delivered 事实；其顺序仍以原 report-accepted 为锚。
  const preservedLegacy = new Map()
  for (const e of journal) {
    const d = e.detail
    const prior = d?.legacyPriorReport
    if (e.type !== "report-committed" || !prior || prior.reportId !== d.reportId || prior.dispatchKey !== d.dispatchKey
      || prior.role !== "owner" || prior.kind !== "deliver" || prior.payload?.outcome !== "delivered" || (prior.ver ?? 1) >= (d.ver ?? 1)) continue
    const key = prior.reportId + "\u0000" + (prior.ver ?? 1)
    if (eventReports.has(key)) continue // 已有同版本新协议事实时仍以原提交事件为权威
    if (preservedLegacy.has(key) && digestValue(preservedLegacy.get(key)) !== digestValue(prior)) {
      throw Object.assign(new Error("同一旧报告版本存在冲突的保留事实：" + prior.reportId + "#v" + (prior.ver ?? 1) + "，请核对并恢复账本。"), { code: "STATE_CORRUPT" })
    }
    preservedLegacy.set(key, prior)
  }
  for (const [key, prior] of preservedLegacy) eventReports.set(key, { ...prior, ver: prior.ver ?? 1 })
  const merged = []
  const seenFileReports = new Set()
  for (const ev of eventReports.values()) {
    const fileSameVer = fileByVer.get(ev.reportId + "\u0000" + ev.ver)
    if (fileSameVer) seenFileReports.add(fileSameVer)
    // 文件仅补事件没有的辅助字段；事件明确提交的任何字段始终优先，尤其完整清单和 payload。
    merged.push({ ...(fileSameVer ?? {}), ...ev })
  }
  for (const r of fileReports) {
    if (!r?.reportId || seenFileReports.has(r)) continue
    if (eventReports.has(r.reportId + "\u0000" + (r.ver ?? 1))) continue
    merged.push(r)
  }
  // §7.3/B12：protocol-migrated 事件叠加新算法 files（不改写报告文件）
  for (const e of journal) {
    if (e.type !== "protocol-migrated" || !e.detail?.reportId || !Array.isArray(e.detail.files)) continue
    const target = merged.find((r) => r?.reportId === e.detail.reportId)
    if (target && !Array.isArray(target.files)) {
      target.files = e.detail.files.map((f) => ({ ...f, snapshotRef: f.snapshotRef ?? ("snapshots/" + f.digest + ".json") }))
      target.protocolMigrated = { algorithm: e.detail.algorithm ?? "sha256-bytes-v1", previousAlgorithm: e.detail.previousAlgorithm ?? "legacy-digest-value", at: e.at ?? null }
    }
  }
  return merged
}

// 只有改变有效清单的提交、迁移与作废事件使索引过期；评审和 blocked 不改变清单。
export function artifactProjectionSeq(journal) {
  return Math.max(0, ...journal.filter((e) => {
    if (e.type === "report-committed") {
      if (e.detail?.kind === "review" || e.detail?.effect === "recordRecheck") return false
      if (e.detail?.kind === "deliver" && e.detail?.outcome === "blocked") return false
      return true
    }
    return e.type === "protocol-migrated" || e.type === "dispatch-superseded"
  }).map((e) => e.seq ?? 0))
}

export function artifactsNeedRebuild(artifacts, journal) {
  if (!Array.isArray(artifacts?.items)) return true
  const lastSeq = Math.max(0, ...journal.map((e) => e.seq ?? 0))
  const seq = artifacts.journalSeq
  if (seq != null && (!Number.isSafeInteger(seq) || seq < 0 || seq > lastSeq)) return true
  return (seq ?? 0) < artifactProjectionSeq(journal)
}

export async function loadTask(projectRoot,name,{workflow,policy}={}) {
  const header=await inspectTaskProtocol(projectRoot,name,{workflow})
  if(!header)throw Object.assign(new Error("任务不存在；核对实际任务名或另开新任务。"),{code:"TASK_NOT_FOUND"})
  if(header.mode!==PROTOCOL)throw Object.assign(new Error("旧任务只供查阅历史；由 status/gate 查询，另开新任务重新授权。"),{code:header.intakeVersion?"TASK_FORMAT_READ_ONLY":"TASK_HISTORY_ONLY"})
  requireWritableFormat(header.intakeVersion)
  return loadKeyseal(header,name,header.workflow,policy)
}

// E（返工终版 §二·E）：损坏 artifacts.json 的重建与正常登记等价——三源拼接：
//   源1 journal 的 report-accepted 事件序（全序：seq 单调，跨进程重试也保序）；
//   源2 reports 文件事实（stage/package/payload.paths——报告不可变；journal 缺事件的报告按 at
//        稳定序补尾：报告是 P1 事实源，不因 journal 事件缺失而丢弃）；
//   源3 snapshots（每路径按 at 取最新——快照文件名即 digest）。
// 等价性修复（对旧实现）：每路径取「最新涉及报告」的完整事实（digest/kind/stage/reportRef）——
// 旧首见胜出会让同路径多报告（原地修订 ver+1、跨 key 重交、同 digest 重交）只恢复首见版本、
// 字段随 readdir 顺序漂移，重建改变门禁事实；kind 精确推导 = 报告 dispatchKey → journal
// dispatched 的 writable → writableMatch（含目录继承，与 intake 正常登记 kindOf 同口径——
// 旧实现按 path 精确匹配查不到目录条目下的路径，kind 退化 misc）。
// 保守降级可测定义：结构校验失败（缺 reportId/dispatchKey/payload.paths/stage、快照缺失、
// 快照损坏非 JSON）跳过该报告/路径（损坏快照按缺失处理）并列入 degraded——不产出错误事实、
// 重建不抛错（run/gate/deliver/review 全链无死门，用户终裁①）；superseded 波已交付的登记不排除
//（与正常登记一致：retire 保留审计事实、不清 artifacts）。
// E（返工终版 §二·E）+ §6.1 完整清单语义：损坏 artifacts.json 的重建与正常登记等价——
//   每包（按 stage×package 分组）取 journal 提交序最新一条未作废 delivered 报告，其清单**整体**即
//   该包有效路径集；不再从老报告继承个别路径，也不建立逐路径跨版本来源状态。
//   新报告读 files[]（sha256-bytes-v1，快照 = snapshots/<bytesDigest>.json 的 base64 载荷）；
//   旧报告回退 payload.paths × 快照标签索引（快照兼容 bytes-v1 与旧 content 两种格式，按 at 取最新）。
// 保守降级可测定义：结构校验失败（缺 reportId/dispatchKey/payload.paths/stage、快照缺失、
//   快照损坏非 JSON）跳过该报告/路径（损坏快照按缺失处理）并列入 degraded——不产出错误事实、
//   重建不抛错（run/gate/deliver/review 全链无死门）；superseded 波已交付的登记自然排除
//   （基线选择统一走 deliverBaselines 的排除口径）。
export async function rebuildArtifacts(root, reports, journal = []) {
  // 新协议的完整材料清单是日志事实，不能被视图或未引用快照改变。
  // 在门/收单使用时才稳定读取实际需要的版本，冷读无需遍历全库快照。
  if([PROTOCOL,"keyseal/1"].includes(journal[0]?.detail.protocol)){
    const stages=new Map();let current=journal[0].detail.entry,first=0
    for(let i=1;i<=journal.length;i++)if(i===journal.length||journal[i].type==='stage-advanced'){
      const prefix=journal.slice(0,i),stageEntry=journal[first].seq
      stages.set(current,{stageEntry,lives:packageLives(prefix,stageEntry)})
      if(i<journal.length){first=i;current=journal[i].detail.to}
    }
    const eligible=reports.filter(r=>{const life=stages.get(r.stage);return life&&r.stageEntrySeq===life.stageEntry&&r.packageLife===life.lives.get(r.package??null)?.life})
    const items=[]
    for(const {report} of deliverBaselines({journal,reports:eligible,groupedByStage:true}).values()){
      if(!Array.isArray(report.files))throw Object.assign(new Error('权威材料报告缺完整清单；保留原日志核对备份。'),{code:'STATE_CORRUPT'})
      for(const f of report.files)items.push({path:f.path,digest:f.digest,digestAlgorithm:f.digestAlgorithm,kind:f.kind,stage:report.stage,...(report.package!=null?{package:report.package}:{}),reportRef:report.reportId,snapshotRef:f.snapshotRef??'snapshots/'+f.digest+'.json'})
    }
    return {items,degraded:[]}
  }
  const degraded = []
  const snapshotsDir = path.join(root, "snapshots")
  const snapByPath = new Map()
  for (const entry of await readdir(snapshotsDir).catch(() => [])) {
    if (!entry.endsWith(".json")) continue
    let snap = null
    try {
      snap = await readJson(path.join(snapshotsDir, entry))
    } catch (error) {
      // 快照损坏容错（用户终裁①）：损坏快照按缺失处理，重建不抛 STATE_CORRUPT；
      // 文件级 degraded 给足提示，对应路径经下方「快照缺失」路径级 degraded 自然列出。
      degraded.push({
        file: "snapshots/" + entry,
        reason: "快照不可读（" + String(error?.message ?? error) + "）。处置建议：该快照按缺失处理——可依据 journal 的 report-committed/report-accepted/dispatched 事件与对应报告 payload 定位内容来源后重跑重做并重新交付，或人工修复/移除该损坏文件后重新触发重建；由 Lead 自主决策",
      })
      continue
    }
    // 同 digest 多路径共享快照：按 paths 全集标签索引（旧格式单 path 字段兼容）。
    // 新旧格式都带 digest（文件名即摘要）；at 用于同标签多快照时取最新（快照-报告时间校验）。
    const labels = [...new Set([...(Array.isArray(snap.paths) ? snap.paths : []), ...(snap.path ? [snap.path] : [])])]
    for (const label of labels) {
      const prev = snapByPath.get(label)
      if (!prev || (snap.at ?? "") > (prev.at ?? "")) snapByPath.set(label, snap)
    }
  }
  const writableByKey = new Map()
  for (const e of journal) {
    if (e.type === "dispatched" && Array.isArray(e.detail?.writable)) writableByKey.set(e.detail.key, e.detail.writable)
  }
  // §6.1：每包基线整体展开（groupedByStage：跨阶段条目保留，item.stage 来自基线报告）。
  const baselines = deliverBaselines({ journal, reports, groupedByStage: true })
  const items = []
  for (const [, base] of baselines) {
    const report = base.report
    // R3-2：Lead 刷新报告 dispatchKey=null 合法（origin=user-authorized-lead-refresh）——不得因缺
    // dispatchKey 被 degraded 跳过（否则刷新提交后索引缺失即丢失全部有效产物）。
    const hasIdentity = typeof report.reportId === "string" && report.reportId
      && (typeof report.dispatchKey === "string" && report.dispatchKey || report.origin === "user-authorized-lead-refresh")
    if (!report || !hasIdentity || typeof report.stage !== "string") {
      degraded.push({ reportId: report?.reportId ?? null, reason: "结构校验失败（缺 reportId/身份/stage），该报告已跳过" })
      continue
    }
    const pkg = report.package ?? null
    const writable = writableByKey.get(report.dispatchKey) ?? []
    const entries = Array.isArray(report.files)
      ? report.files.map((f) => ({ path: f.path, digest: f.digest, digestAlgorithm: f.digestAlgorithm ?? null, kind: f.kind ?? null, fromFiles: true }))
      : (Array.isArray(report.payload?.paths) ? report.payload.paths.map((p) => ({ path: String(p), digest: null, digestAlgorithm: null, kind: null, fromFiles: false })) : null)
    if (!entries) {
      degraded.push({ reportId: report.reportId, reason: "结构校验失败（缺 files/payload.paths），该报告已跳过" })
      continue
    }
    for (const entry of entries) {
      let digest = entry.digest
      let algorithm = entry.digestAlgorithm
      const snap = snapByPath.get(entry.path)
      if (!snap) {
        degraded.push({ path: entry.path, reportRef: report.reportId, reason: "快照缺失（snapshots/ 无该路径记录），须恢复或重新交付" })
        // 新报告的摘要是日志事实：即使快照缺失也保留路径，令实时核验明确阻断，不能过滤后过门。
        if (digest == null) continue
      }
      if (digest == null) digest = snap.digest ?? null
      if (digest == null) {
        degraded.push({ path: entry.path, reportRef: report.reportId, reason: "快照缺少 digest 字段，该路径已跳过" })
        continue
      }
      // 快照-报告时间校验：snapByPath 按 at 取最新，若最新交付的快照损坏/丢失，索引会静默回退
      // 旧快照——产出 {digest: 旧版本, reportRef: 新报告} 的混搭错误事实，按缺失降级跳过。
      if (!entry.fromFiles && (snap.at ?? "") < (report.at ?? "")) {
        degraded.push({
          path: entry.path,
          reportRef: report.reportId,
          reason: "快照版本落后于最新交付（最新快照缺失或损坏，索引回退到旧版本 " + String(snap.at) + "）：按缺失降级跳过，不产出旧 digest 混搭。处置建议：依据 journal 事件与报告 payload 定位最新内容来源后重跑重做并重新交付，或人工恢复该路径最新快照后重新触发重建；由 Lead 自主决策",
        })
        continue
      }
      items.push({
        path: entry.path,
        digest,
        ...(algorithm ? { digestAlgorithm: algorithm } : {}),
        kind: entry.kind ?? writableMatch(writable, entry.path)?.artifactKind ?? "misc",
        stage: report.stage,
        ...(pkg != null ? { package: pkg } : {}),
        reportRef: report.reportId,
        snapshotRef: "snapshots/" + digest + ".json",
      })
    }
  }
  return { items, degraded }
}

// decisions 用单文件数组存储（决定数量少，避免目录遍历）；deliver/review 报告仍是每文件一条。
export async function appendDecision(projectRoot, name, decision) {
  const root = taskRoot(projectRoot, name)
  const file = path.join(root, "decisions.json")
  const initial=await inspectTaskProtocol(projectRoot,name)
  if(initial?.mode!==PROTOCOL)throw Object.assign(new Error("旧任务只读。"),{code:"TASK_HISTORY_ONLY"})
  return withOwnerLock(path.join(root, "locks", "task.lock"), async () => {
    const header=await inspectTaskProtocol(projectRoot,name)
    if(header?.mode!==PROTOCOL)throw Object.assign(new Error("旧任务只读。"),{code:"TASK_HISTORY_ONLY"})
    const task={root,journal:header.journal,workflow:header.workflow}
    await commitRecipe(task,[{type:"decided",detail:decision}])
    const items=task.journal.filter(e=>e.type==="decided").map(e=>e.detail)
    await atomicJson(file,{items})
    return items.length
  })
}

export async function listDecisions(projectRoot, name) {
  const header=await inspectTaskProtocol(projectRoot,name)
  if(header?.mode===PROTOCOL||header?.protocol==='keyseal/1')return header.journal.filter(e=>e.type==="decided"&&!superseded(e.detail)).map(e=>e.detail)
  const current=await readJson(path.join(taskRoot(projectRoot,name),"decisions.json"),{allowMissing:true})
  return current?.items??[]
}

// 单任务唯一未解恢复标记：任何写入（含私有投递放行）都在原任务锁内检查固定位置。
export async function restorePause(task){
 const file=path.join(task.root,'restore.pending');try{await lstat(file)}catch(error){if(error.code==='ENOENT')return null;return {code:'RESTORE_PENDING',message:'恢复定位记录不可读取，任务暂停写入。'}}
 try{const row=JSON.parse(await readStableArtifactBytes(task.root,'restore.pending'));return {code:'RESTORE_PENDING',path:typeof row.path==='string'?row.path:undefined,message:'任务有未解恢复；维护者须在停写和持锁条件下核对原批次、前后字节及普通权限。'}}catch{return {code:'RESTORE_PENDING',message:'恢复定位记录损坏或无法核验，任务暂停写入。'}}
}
export async function withTaskWrite(task,action){requireWritableFormat(task.scope?.intakeVersion);return withOwnerLock(path.join(task.root,'locks','task.lock'),async()=>{const pending=await restorePause(task);if(pending)throw Object.assign(new Error(pending.message),{code:pending.code,card:{path:pending.path}});return action()})}
export { atomicWrite, atomicJson, withOwnerLock, readJson }
