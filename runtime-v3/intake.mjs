// intake.mjs — deliver / review 的调用内同步总检查（P2：一次查完全部欠账，当场返回）
// 派单身份用 dispatchKey（run 派发时生成、写进派单文本；成员从派单里照抄，是寻址不是簿记）。
//
// v3.5（架构方案 runtime-v3/twr-framework-architecture-design.md §5/§6.1/§6.2）：
// - §5 强类型同步校验：payload/嵌套对象拒绝未知字段；finding 用 {severity, statement, disposition?, scope?}，
//   scope.kind 强制（all-covered | packages.ids），旧 package/packages 形状明确拒绝并给替换写法；
//   Expert 必填完整 verdict，双结论（recommendation × verdict）按一致性矩阵校验。
// - §6.1 每包完整清单：--paths 是本包当前阶段的完整交付清单（用户拍板），不再是增量清单；
//   新报告只写 X 就明确表示 Y 不再属于该包有效制品（不删除磁盘文件，历史与快照保留审计）。
//   幂等 = 相同 key + 规范化 payload + 全部路径内容字节相同；内容或清单变化即新版本（ver+1）。
//   用户裁决不新增跨波旧 key 禁止守卫：异常迟到重交可形成更新版本，由 Lead 查版本链、必要时请用户裁决。
// - §6.2 sha256-bytes-v1：快照与实时核验一律对磁盘原始字节计算 SHA-256（digestBytes），
//   与旧 digestValue（canonical JSON 文本摘要）显式区分；旧数据不判等（转换走 §7 迁移工具）。
//   review 接受前稳定读取各活动包基线清单文件并逐项比对字节摘要，差异同步拒绝。
import { refFormat } from "./domain/task-format.mjs"
import { recordChecks, checkIdentity, checkRefIdentity, needsObservationAnchor } from "./domain/check-observations.mjs"
import path from "node:path"
import { readFile, readdir, mkdir } from "node:fs/promises"

import { digestValue, digestBytes, BYTES_DIGEST_ALGORITHM } from "./domain/digests.mjs"
import { atomicJson, atomicWrite, withOwnerLock } from "./persistence/transactions.mjs"
import { readStableArtifact, readStableArtifactBytes } from "./persistence/file-artifact-repository.mjs"
import { artifactsFingerprint } from "./gate.mjs"
import { projectRounds, inflightBatch, supersededKeys, abortedKeys, waveIdOf, deliverBaselines, currentObservationDispatch, releasedKeys } from "./waves.mjs"
import { currentStageOf } from "./derive.mjs"
import { readJson, rebuildArtifacts, projectReportsFromJournal, artifactsNeedRebuild, artifactProjectionSeq, parseJournal, loadTask, withTaskWrite } from "./store.mjs"
import { commitRecipe } from "./persistence/commit-recipe.mjs"
import { checkReport } from "./domain/lease.mjs"
import { stageProjection, reportEvidence, evidenceIndex, evidenceFiles } from "./domain/evidence.mjs"
import { ValidationCollector, validateDeliveryPayload, validateReviewPayload, validateScopeEvidence,safeDeliveryPaths } from "./report-validation.mjs"
import { reportAuthor } from "./domain/caller-context.mjs"
import { actorRef, taskInstanceOf, packageLives } from "./domain/keyseal.mjs"
import { assertDistinctResources } from "./persistence/file-artifact-repository.mjs"
import { normalizeProjectPath, writableMatch } from "./domain/writable.mjs"
import { shortLiteral } from "./help/errors.mjs"
import { parseWritableEntry } from "./help/contract.mjs"
import { materialScope, materialSelectionProblem } from "./domain/owner-scope.mjs"

function reject(reasons, issues = []) {
  const error = new Error(Array.isArray(reasons) ? reasons.join("\n") : reasons)
  error.code = "INTAKE_REJECTED"
  error.reasons = Array.isArray(reasons) ? reasons : [reasons]
  error.issues = issues
  return error
}

function normalizeRelative(value) {
  return typeof value==='string'&&value.trim()?normalizeProjectPath(value):null
}

// journal 里找 dispatchKey 对应的派单合同
export function findDispatch(journal, dispatchKey) {
  return journal.find((e) => e.type === "dispatched" && e.detail?.key === dispatchKey) ?? null
}

// 执行时从磁盘重读最新事实（并发提交与跨进程重试都以此为准确保正确）。
// artifacts.json 是派生索引（I3）：缺失/损坏都不抛——抛错会让 deliver/review 死门（无修复指引的裸
// RUNTIME_ERROR，违反 P2 与方案 §8.1 #5 的锁内自愈声明）。降级用 rebuildArtifacts 从不可变事实
// （reports+snapshots）重建，与 loadTask 重建路径同源同序；本函数只在任务锁内（deliver/review 入口）
// 执行——deliver 落盘本就全量重写 artifacts.json，重建结果随本次交付固化（锁内自愈），review 内存
// 重建即够（taskSha 口径与健康账本一致）。
async function freshState(task){
  const projectRoot=path.dirname(path.dirname(path.dirname(task.root)))
  const latest=await loadTask(projectRoot,task.name,{workflow:task.workflow,policy:task.policy})
  if(latest.taskInstance!==task.taskInstance)throw reject("任务实例已变化，拒绝旧派单。")
  return latest
}

// 稳定读取走 persistence 保留件：逐段拒符号链接、读中变化检测、realpath 防逃逸（I1）
async function readStable(projectRoot, relativePath) {
  try {
    const content = await readStableArtifact(projectRoot, relativePath)
    return { content, digest: digestValue(content) }
  } catch (error) {
    throw stableReadError(error, relativePath)
  }
}

// §6.2 原始字节稳定读取：快照与实时核验的字节来源（不先转文本）。
async function readStableBytes(projectRoot, relativePath) {
  try {
    return await readStableArtifactBytes(projectRoot, relativePath)
  } catch (error) {
    throw stableReadError(error, relativePath)
  }
}

function stableReadError(error, relativePath) {
  if (error.code === "ARTIFACT_MISSING") {
    const wrapped = new Error(`路径 ${relativePath} 不存在：先创建文件再交付；若你是纯回应/说明交付，仅获准无文件时可让清单为空。`)
    wrapped.code = "INTAKE_REJECTED"
    wrapped.reasons = [wrapped.message]
    wrapped.issues = [{ rule: "delivery-file", path: relativePath }]
    return wrapped
  }
  if (error.code === "ARTIFACT_PATH_ESCAPE") {
    const wrapped = new Error(`路径 ${relativePath} 越出项目根或包含符号链接（${error.message}）。交付路径必须是项目内真实文件。`)
    wrapped.code = "INTAKE_REJECTED"
    wrapped.reasons = [wrapped.message]
    wrapped.issues = [{ rule: "delivery-file", path: relativePath }]
    return wrapped
  }
  if (error.code === "ARTIFACT_UNSTABLE") {
    const wrapped = new Error(`路径 ${relativePath} 在读取期间发生变化，请稍后重试交付。`)
    wrapped.code = "INTAKE_REJECTED"
    wrapped.reasons = [wrapped.message]
    wrapped.issues = [{ rule: "delivery-file", path: relativePath }]
    return wrapped
  }
  return error
}

// —— §6.2 实时核验：稳定读取磁盘原始字节计算 sha256-bytes-v1，与报告快照 digest 逐项比对 ——
// files: [{path, digest, digestAlgorithm?}]；digestAlgorithm 缺失（旧任务遗留）按旧 digestValue
// 文本口径核对（保持旧任务可评审，转换走 §7 迁移工具，不在此判等两种算法）。
// 返回 {ok, mismatches:[{path, expected, actual, reason}]}，不抛错（调用方决定拒绝或 blocker）。
export async function verifyArtifactBytes({ projectRoot, files, taskRoot = null }) {
  const mismatches = []
  for (const f of Array.isArray(files) ? files : []) {
    // B5：形状不全（缺 path/digest）fail-closed 报不匹配，不静默跳过（纯内存 files=[{path}] 不再返回 ok）
    if (!f || typeof f !== "object" || typeof f.path !== "string" || !f.path || typeof f.digest !== "string" || !f.digest) {
      mismatches.push({ path: f?.path ?? null, expected: f?.digest ?? null, actual: null, reason: "清单条目形状不全（缺 path 或 digest）——按不匹配处理" })
      continue
    }
    // R3-5/§6.1：快照在场与自洽核验——报告所指 snapshotRef 缺失、损坏或自身字节 SHA 不一致时
    // fail closed（磁盘恰好一致也不能免除快照核验：快照是恢复边与审计的事实）。
    if (taskRoot) {
      const standardRef = /^[0-9a-f]{64}$/.test(f.digest) ? "snapshots/" + f.digest + ".json" : null
      const snapshotRef = f.snapshotRef == null ? standardRef : f.snapshotRef
      if (!standardRef || snapshotRef !== standardRef) {
        mismatches.push({ path: f.path, expected: f.digest, actual: null, reason: "快照引用缺失或非法，无法确定标准快照：请核对报告和快照后重新交付或授权刷新" })
        continue
      }
      try {
        const snap = JSON.parse((await readStableArtifactBytes(taskRoot, snapshotRef)).toString("utf8"))
        let snapOk = false
        if (snap.format === "bytes-v1" && typeof snap.data === "string") {
          const bytes = Buffer.from(snap.data, "base64")
          snapOk = bytes.toString("base64") === snap.data && snap.digest === f.digest && snap.digestAlgorithm === BYTES_DIGEST_ALGORITHM && f.digestAlgorithm === BYTES_DIGEST_ALGORITHM && digestBytes(bytes) === f.digest
        } else if (typeof snap.content === "string") {
          snapOk = digestValue(snap.content) === f.digest
        }
        if (!snapOk) mismatches.push({ path: f.path, expected: f.digest, actual: null, reason: "快照内容与报告摘要不自洽（" + snapshotRef + "）——按 §6.1 阻止依赖它的评审/门禁" })
      } catch (error) {
        mismatches.push({ path: f.path, expected: f.digest, actual: null, reason: "快照缺失或不可读（" + snapshotRef + "：" + (error?.code ?? error?.message) + "）——按 §6.1 阻止依赖它的评审/门禁；恢复：依据 journal 事件重做交付或人工恢复快照" })
      }
    }
    try {
      if (f.digestAlgorithm === BYTES_DIGEST_ALGORITHM) {
        const bytes = await readStableBytes(projectRoot, f.path)
        const actual = digestBytes(bytes)
        if (actual !== f.digest) mismatches.push({ path: f.path, expected: f.digest, actual, reason: "磁盘字节 SHA-256 与报告快照不一致" })
      } else {
        const legacy = await readStable(projectRoot, f.path)
        if (legacy.digest !== f.digest) mismatches.push({ path: f.path, expected: f.digest, actual: legacy.digest, reason: "磁盘内容摘要与登记值不一致（旧文本口径）" })
      }
    } catch (error) {
      if (error.code === "INTAKE_REJECTED") {
        mismatches.push({ path: f.path, expected: f.digest, actual: null, reason: error.message })
      } else {
        mismatches.push({path:f.path,expected:f.digest,actual:null,reason:"文件不可稳定核验："+(error.code??"I/O")})
      }
    }
  }
  return { ok: mismatches.length === 0, mismatches }
}

// —— §6.1 每包有效基线的文件清单（新报告读 files[]；旧报告回退 artifacts 索引条目） ——
// 返回 [{package, reportId, ver, files:[{path, digest, digestAlgorithm}]}]。
export function baselineFiles({ journal, reports, artifacts, stage }) {
  const stageReports = stage ? reports.filter((r) => r.stage === stage) : reports
  const baselines = deliverBaselines({ journal, reports: stageReports })
  const byReport = new Map()
  for (const item of (artifacts?.items ?? [])) {
    if (!byReport.has(item.reportRef)) byReport.set(item.reportRef, [])
    byReport.get(item.reportRef).push(item)
  }
  const out = []
  for (const [pkg, base] of baselines) {
    const report = base.report
    if (Array.isArray(report.files)) {
      out.push({ package: pkg, reportId: report.reportId, ver: report.ver ?? 1, files: report.files.map((f) => ({ path: f.path, digest: f.digest, digestAlgorithm: f.digestAlgorithm ?? null })) })
    } else {
      const items = byReport.get(report.reportId) ?? []
      out.push({ package: pkg, reportId: report.reportId, ver: report.ver ?? 1, files: items.map((i) => ({ path: i.path, digest: i.digest, digestAlgorithm: i.digestAlgorithm ?? null })) })
    }
  }
  return out
}

// D2：key 不存在时列当前在途派单（帮成员发现 key 错配——E2E 实测 intake 成员用错 key 覆盖他人报告）
// 在途判定统一走 waves.inflightBatch（F3 四处共用同一纯函数；superseded 波不在在途）。
function inflightHint(journal, reports) {
  const inflight = inflightBatch({ journal, reports })
  if (!inflight) return "当前无在途派单；key 可能属于其他任务或已交付完毕"
  return `当前在途派单：${inflight.open.map((d) => `${d.key}（${d.role}${d.package ? "@" + d.package : ""} 轮次 ${d.round}）`).join("、")}——检查你是否用了别人的 key`
}

// deliver：Owner 交卷。§6.1：paths 是本包当前阶段的**完整**交付清单（不是本次改动增量）；
// 要保留旧文件必须重新列入。blocked 必须 paths 为空且不覆盖此前有效清单。
// 并发安全（复核修复）：读-算-写整体在任务锁内，并发 deliver 不丢失任一方登记。
async function recordRejectedActivity(task,journal,dispatchKey,author){
 const d=journal.find(e=>e.type==='dispatched'&&e.detail.key===dispatchKey)?.detail,registry=journal.findLast(e=>e.type==='registry-committed')?.detail.registry
 const mapped=author?.proof==='host-bound'?author.bindingRef:registry?.mappings?.[dispatchKey]??d?.expectedAgentId??null
 await appendReportEvent(task,journal,{at:new Date().toISOString(),event:{type:'writer-activity',detail:{key:dispatchKey,sessionId:mapped,kind:'late-report-rejected'}}})
}
const lateIssue=(fresh,key)=>supersededKeys(fresh.journal).has(key)?'dispatch-retired':abortedKeys(fresh.journal).has(key)?'dispatch-aborted':null
async function rejectLate(task,fresh,key,author,collector,late){await recordRejectedActivity(task,fresh.journal,key,author);collector.add(late,'key','原派单已作废或结清；已记录此次写者活动，报告未收。');collector.reject()}

export async function registerDelivery({ projectRoot, task, dispatchKey, payload,submissionIssues=[] }) {
  if(task.protocol!=="lease/1")throw Object.assign(new Error("旧任务只读；另开新任务重新授权。"),{code:"TASK_HISTORY_ONLY"})
  return withTaskWrite(task, async () => {
    return deliverLocked({ projectRoot, task, dispatchKey, payload,submissionIssues })
  })
}

// §5 deliver payload 校验（一次聚合全部错误，不写任何事实）
async function deliverLocked({ projectRoot, task, dispatchKey, payload,submissionIssues=[] }) {
  const collector=new ValidationCollector(submissionIssues),fresh=await freshState(task),dispatch=findDispatch(fresh.journal,dispatchKey)
  const late=lateIssue(fresh,dispatchKey)
  let author;try{if(dispatch?.detail.role==='owner')author=reportAuthor(fresh,dispatch,{activityOnly:Boolean(late)});else collector.add('dispatch-key','key','本 key 不对应有效 Owner 派单。')}catch(error){collector.from(error,'dispatch-key','key')}
  const writable=author&&!late?dispatch.detail.writable??[]:null,recheck=dispatch?.detail?.effect==='recordRecheck'
  const keepCandidates=author&&!late?dispatch.detail.lease?.keepRefs??[]:[]
  const validated=validateDeliveryPayload({payload,writable,keepCandidates,dispatch,collector})
  const format3=refFormat(fresh.journal)
  const scopeInput=payload?.checkScopeEvidence
  let scope=validateScopeEvidence(scopeInput,format3?null:author&&!late?dispatch:null,{owner:true,checks:validated.checks,collector}),checkScopeEvidence=scope.rows
  if(!author)collector.reject()
  if(late)return rejectLate(task,fresh,dispatchKey,author,collector,late)
  const pkg=dispatch.detail.package??null
  const projection=stageProjection(fresh),previous=projection.material.get(pkg)?.report??null
  const prior = fresh.reports.filter(r=>r.reportId==="deliver-"+dispatchKey).sort((a,b)=>b.ver-a.ver)[0]??null
  const checkRequest=validated.checks
  const requestDigest=digestValue({outcome:validated.outcome,summary:validated.summary,paths:validated.paths,checks:checkRequest,unresolved:[...validated.unresolved].sort(),...(scope.normalized!==undefined?{checkScopeEvidence:scope.normalized}:{})})
  const historical=format3&&prior?.requestDigest===requestDigest&&prior.authorRefs?.some(a=>digestValue(a)===digestValue(author))
  if(format3)validated.checks=recordChecks({view:fresh,dispatch,request:checkRequest,prior,projection,author,collector,outcome:validated.outcome,replay:historical})
  if(format3){scope=validateScopeEvidence(scopeInput,dispatch,{owner:true,checks:validated.checks,collector});checkScopeEvidence=scope.rows}
  const declarations=[]
  for(const [other,base] of projection.material)if(other!==pkg)for(const file of base.report.files??[])declarations.push({owner:other,path:file.path})
  for(const p of fresh.packages??[])if(p.id!==pkg)for(const spec of (p.writable??[]).filter(x=>x!=="none"))declarations.push({owner:p.id,path:parseWritableEntry(spec).path})
  if(recheck&&validated.paths.length)collector.add('delivery-paths','paths','纯复验派单不得登记或修改材料路径。')
  if(recheck&&validated.outcome==='delivered'){const names=new Set((dispatch.detail.recheck?.checks??[]).map(checkRefIdentity));if(!names.size||validated.checks.length!==names.size||validated.checks.some(c=>!names.has(checkIdentity(c))))collector.add('delivery-shape','checks','复验必须逐项报告派单点名的检查，不得漏报。')}
  if(validated.outcome==='delivered'&&dispatch.detail.checkScopeOptions?.length&&checkScopeEvidence.length!==dispatch.detail.checkScopeOptions.length)collector.add('check-scope-evidence','checkScopeEvidence','须对派单点名的逐项义务调整提供相应依据。')
  const safePaths=await safeDeliveryPaths(projectRoot,validated.paths,declarations,collector,pkg)
  // —— §6.1 稳定读取全部路径的原始字节（先读全部再写，单路径失败不留孤儿快照）——
  // B4：阶段归属取原派单冻结值（dispatched.detail.stage），旧 key 迟到重交按原阶段提交；
  // 旧事件无 stage 回退当前阶段（兼容迁移前事实，不新增禁止旧 key 的守卫）。
  const stage = typeof dispatch.detail.stage === "string" && dispatch.detail.stage ? dispatch.detail.stage : currentStageOf(fresh.journal, task.scope)
  const kindOf = (rel) => writableMatch(writable, rel)?.artifactKind ?? "misc"
  const files = []
  for (const rel of safePaths) {
    const keep=!writableMatch(writable,rel)&&keepCandidates.find(f=>f.path===rel)
    if(keep){
      if(keep.digestAlgorithm!==BYTES_DIGEST_ALGORITHM||keep.snapshotRef!=="snapshots/"+keep.digest+".json"){collector.add("delivery-scope",rel,"只读保留项缺可核验原 bytes-v1 快照");continue}
      const verified=await verifyArtifactBytes({projectRoot,files:[keep],taskRoot:task.root})
      if(!verified.ok){for(const m of verified.mismatches)collector.add("delivery-scope",rel,"只读保留项不可核验："+m.reason,m);continue}
      files.push({...keep,kept:true})
    }else{
      try{const bytes=await readStableBytes(projectRoot,rel);files.push({path:rel,digestAlgorithm:BYTES_DIGEST_ALGORITHM,digest:digestBytes(bytes),kind:kindOf(rel),bytes})}catch(error){collector.from(error,"delivery-file",rel)}
    }
  }

  // F7/§6.1 幂等：key + 规范化 payload + 全部路径内容字节均相同才幂等返回；
  // 文件内容或清单变化则是新版本（ver+1）。
  const payloadNow = { outcome: validated.outcome, summary: validated.summary, paths: [...validated.paths], ...(scope.normalized!==undefined?{checkScopeEvidence:scope.normalized}:{}), checks: format3?validated.checks:[...validated.checks].sort((a,b)=>a.name.localeCompare(b.name)), unresolved: [...(validated.unresolved ?? [])].sort() }
  const payloadDigest = digestValue(payloadNow)
  // R3-1：prior 取 journal 投影中该 reportId 的最新 ver 条目（fresh.reports 含全部已提交版本）——
  // report-committed 已提交而报告文件写前崩溃时，重试基于已提交 ver 计算下一 ver，不重写同 ver 事实。
  const digestPrior = (p) => digestValue({ outcome: p?.outcome, summary: p?.summary, paths: [...(p?.paths ?? [])].sort(), checks: [...(p?.checks ?? [])].sort((a, b) => String(a?.name ?? "").localeCompare(String(b?.name ?? ""))), unresolved: [...(p?.unresolved ?? [])].sort() })
  const priorDigest = prior ? (prior.payloadDigest ?? digestPrior(prior.payload ?? {})) : null
  const bytesUnchanged = prior && Array.isArray(prior.files)
    && prior.files.length === files.length
    && prior.files.every((f, i) => f.path === files[i].path && f.digest === files[i].digest && f.digestAlgorithm === files[i].digestAlgorithm)
  if (collector.valid && prior && (format3?historical:priorDigest===payloadDigest) && bytesUnchanged) {
    const registered = files.map(({ path: p, digest,kind }) => ({ path: p, digest,kind }))
    return { reportId: `deliver-${dispatchKey}`, accepted: true, idempotent: true, ver: prior.ver ?? 1, registered, manifest: payloadNow.paths, effect: prior.effect, checks:prior.payload.checks, outcome:prior.payload.outcome, baselineUnchanged:prior.payload.outcome==='blocked'?true:undefined, hint: "此前已接受同一交付（相同清单与文件字节，幂等返回）；无需重复操作。" }
  }

  if(historical&&!bytesUnchanged){validated.checks=recordChecks({view:fresh,dispatch,request:checkRequest,prior,projection,author,collector,outcome:validated.outcome});payloadNow.checks=validated.checks}
  // 真实 retry 或后继 Owner 派发切换了观察资格；幂等历史回执已在上方处理。
  // 未作废但失去回应资格的请求零业务写入；已作废/中止键仍在此前的迟到活动通道审计。
  if(format3&&needsObservationAnchor(dispatch.detail,checkRequest,validated.checks,projection.evidence.failureHeads.map(f=>f.failureRef),checkScopeEvidence)&&!currentObservationDispatch(fresh.journal,dispatch,fresh.reports))collector.add('delivery-scope','checks','原观察单的实际 retry/回应锚已变化；请用当前派单，不以迟到观察改变失败账本。')
  const finalPayloadDigest=digestValue(payloadNow)
  const retake=projection.retakes.get(pkg)
  if(retake&&validated.outcome==='delivered'&&dispatch.detail.retakeFor!==retake.requestId)collector.add('delivery-scope','payload','当前包已明确请求重新取证，必须使用绑定本次请求的新派单，不能以旧报告替代。')
  if(validated.outcome==='delivered'&&dispatch.detail.evidence){
    const evidence=dispatch.detail.evidence
    const causal=projection.retakeFacts.get(pkg)
    if(!retake||retake.purpose!=="expert-evidence"||retake.requestId!==dispatch.detail.retakeFor||retake.effect!==dispatch.detail.effect||digestValue(evidence)!==digestValue(retake.evidence)||!causal||causal.last?.detail.key!==dispatchKey||dispatch.seq<=causal.retrySeq)collector.add('delivery-scope','payload',"定向补证实际请求、报告效果或重试绑定已变化；须使用实际新派单，不能消费旧请求。")
    if(evidence.checks.some(name=>!validated.checks.some(c=>checkIdentity(c)===name&&["pass","fail"].includes(c.result))))collector.add('delivery-scope','payload',"须逐项登记本次点名检查的 pass 或 fail；缺项/not-run 不能兑现定向补证，可如实 blocked。")
    if(evidence.paths.some(p=>!files.some(f=>f.path===p&&!f.kept&&!(previous?.files??[]).some(old=>old.path===p&&old.digest===f.digest))))collector.add('delivery-scope','payload',"定向补证要求点名证据文件真实新增或字节更新，不能只换摘要。")
  }
  const prevBaselineFiles=(previous?.files??[]).map(f=>f.path)
  if(validated.outcome==='delivered'&&!recheck){
    const problem=materialSelectionProblem(fresh,dispatch)
    if(problem)collector.add('delivery-scope','payload',problem)
    for(const f of files.filter(f=>f.kept))if(!previous?.files?.some(old=>old.path===f.path&&old.kind===f.kind&&old.digest===f.digest&&old.snapshotRef===f.snapshotRef))collector.add('delivery-scope','payload',"只读保留项已不属于当前基线："+f.path)
    const expected=dispatch.detail.baseVersion??null,current=previous?{reportId:previous.reportId,ver:previous.ver??1}:null
    if(digestValue(expected)!==digestValue(current)&&previous?.dispatchKey!==dispatchKey)collector.add('delivery-scope','payload',"旧派单的基线版本已变化；请取当前完整清单及新的合法派单，不覆盖已有有效制品。")
  }
  // 完整候选 C 替换本包 B；旁包只取当前有效材料，不把本包已合法移出项或历史版本当作活动归属。
  // 同一物理文件不得以任何两个登记路径存在，包括同包及跨包；另保留原跨包写界核验。

  const requires=dispatch.detail.requires,checkRequires=dispatch.detail.checkRequires
  const closeRequires=format3?validated.checks.flatMap(c=>c.requires??[]):[]
  if(!Array.isArray(requires)||!Array.isArray(checkRequires))collector.add('delivery-scope','payload',"派单缺少可核验的直接依据声明；请取当前合法派单。")
  if(validated.outcome==='delivered'&&Array.isArray(requires)&&Array.isArray(checkRequires)){
    const ix=evidenceIndex(fresh)
    if([...requires,...checkRequires,...closeRequires].some(ref=>!ix.valid(ref)))collector.add('delivery-scope','payload',"派单冻结的材料、适用义务或下层依据已失效；取当前版本重新派发。")
    if(recheck&&dispatch.detail.recheck.checks.some(ref=>!projection.failures.some(f=>digestValue(f.failureRef)===digestValue(ref))))collector.add('delivery-scope','payload',"纯复验绑定的原失败版本已经变化或结清；取当前检查义务重新派发。")
    const verified=await verifyArtifactBytes({projectRoot,files:evidenceFiles(fresh,[...(requires??[]),...(checkRequires??[]),...closeRequires]),taskRoot:task.root})
    if(!verified.ok)verified.mismatches.forEach(m=>collector.add('delivery-file',m.path,'冻结依据不可核验：'+m.path+'（'+m.reason+'）',m))
  }
  let auth
  // 已核候选与报告/换版权可独立核；未知路径不能推定整份移出清单。
  try{
    const declared=['delivered','blocked'].includes(validated.outcome),complete=Array.isArray(payload?.paths??[])&&files.length===validated.paths.length&&safePaths.length===validated.paths.length&&!collector.issues.some(i=>['delivery-scope','delivery-paths','delivery-file'].includes(i.rule))
    auth=checkReport(fresh,dispatch.detail.lease,{author,outcome:declared?validated.outcome:'blocked',files,previous,complete})
  }catch(error){
    collector.from(error,'report-authority','paths')
    // 已核真实原会话的非幂等迟报，即使租约已失鲜，也使该会话此前的停写证明失效。
    const registry=fresh.registry??{mappings:{}},mapped=author?.proof==='host-bound'?author.bindingRef:registry.mappings?.[dispatchKey]
    if(mapped&&releasedKeys(fresh.journal,registry).sessionIds.has(mapped))await recordRejectedActivity(task,fresh.journal,dispatchKey,author)
  }
  collector.requireValid()

  // —— B2/§6.1 落盘（journal 为唯一权威）：快照 → 单次 journal 原子提交（完整版本事实）→ 可丢弃视图 ——
  // 快照文件名即内容摘要、写入幂等，崩溃残留的孤儿快照无害；report-committed 事件携带该 ver 的
  // 完整事实（files + payload），同 key v1/v2 与先 delivered 后 blocked 的历史版本都在事件流中保留、
  // 不因报告文件被覆盖而丢失；reports/ 与 artifacts.json 是事后重建的视图，提交前崩溃不产生任何
  // 已生效事实（freshState/rebuild 以 journal 事件为准，无事件的报告文件按 at 补尾但不覆盖事件序）。
  const at = new Date().toISOString()
  const reportId = `deliver-${dispatchKey}`
  // F7：报告身份 = key+ver，落盘带 ver 与 payloadDigest；旧报告无 ver 视为 ver 1。
  // F2：waveId 仅展示字段（投影判定一律经 dispatchKey join journal，不读此字段）。
  const ver = prior ? (prior.ver ?? 1) + 1 : 1
  const filesPublic = files.map(({ bytes: _bytes, kept: _kept, ...f }) => ({ ...f, snapshotRef: f.snapshotRef??`snapshots/${f.digest}.json` }))
  const committedDetail = {
    reportId, dispatchKey, kind: "deliver", role: "owner", package: pkg, stage,
    outcome: payloadNow.outcome, ver, origin: "owner",effect:dispatch.detail.effect,stageEntrySeq:dispatch.detail.stageEntrySeq,packageLife:dispatch.detail.packageLife,requires,checkRequires,
    authorRefs:[author,...((previous?.files??[]).some(old=>files.some(f=>f.path===old.path&&f.digest===old.digest&&f.kind===old.kind))?previous.authorRefs??[]:[])].filter((a,i,list)=>list.findIndex(b=>digestValue(a)===digestValue(b))===i),checkScopeEvidence,
    ...(recheck?{recheck:dispatch.detail.recheck}:{}),
    files: filesPublic.map(({ snapshotRef, kind, ...f }) => f), paths: payloadNow.paths, payloadDigest:finalPayloadDigest,...(format3?{requestDigest,checkRequest}:{}),
    // B2：完整报告事实进 journal（重建视图不需要依赖可能被覆盖的报告文件）
    payload: payloadNow,
    ...(waveIdOf(fresh.journal, dispatchKey) ? { waveId: waveIdOf(fresh.journal, dispatchKey) } : {}),
    ...(dispatch.detail.round !== undefined ? { round: dispatch.detail.round } : {}),
    ...(filesPublic.length ? { kinds: Object.fromEntries(filesPublic.map((f) => [f.path, f.kind])) } : {}),
  }
  for (const { path: rel, digest, bytes, kept } of files) {
    if(kept)continue // 只读保留项复用已核验的原快照，不重写其字节或来源。
    // 同 digest 共享同一快照文件（文件名即字节摘要）——不同路径交付相同内容时 paths 标签不互相覆盖。
    const snapFile = path.join(task.root, "snapshots", `${digest}.json`)
    let priorSnap = null
    try {
      priorSnap = JSON.parse(await readFile(snapFile, "utf8"))
    } catch {
      priorSnap = null
    }
    const labels = new Set([...(Array.isArray(priorSnap?.paths) ? priorSnap.paths : []), ...(priorSnap?.path ? [priorSnap.path] : []), rel])
    // §6.2：快照保存可无损恢复的原始字节（base64 + 格式版本），不再先转 UTF-8 文本。
    await atomicJson(snapFile, {
      format: "bytes-v1", digestAlgorithm: BYTES_DIGEST_ALGORITHM, digest,
      path: rel, paths: [...labels], encoding: "base64", data: bytes.toString("base64"), at,
    })
    const written=JSON.parse((await readStableArtifactBytes(task.root,"snapshots/"+digest+".json")).toString("utf8"))
    if(written.format!=="bytes-v1"||written.digestAlgorithm!==BYTES_DIGEST_ALGORITHM||written.digest!==digest||Buffer.from(written.data,"base64").toString("base64")!==written.data||digestBytes(Buffer.from(written.data,"base64"))!==digest)throw reject("快照写后核验失败："+rel)
  }
  // 1) journal 单次原子提交（唯一权威事实）
  await appendReportEvent(task, fresh.journal, { at, event: { type: "report-committed", detail: committedDetail }, auth })

  // 2) 视图：报告文件（最新 ver 缓存）——崩溃可由 journal 事件重建（目录被外部删除时自愈重建）
  await mkdir(path.join(task.root, "reports"), { recursive: true })
  const report = {
    reportId, dispatchKey, role: "owner", kind: "deliver", round: dispatch.detail.round, stage, package: pkg,
    ...(waveIdOf(fresh.journal, dispatchKey) ? { waveId: waveIdOf(fresh.journal, dispatchKey) } : {}),
    ver, origin: "owner",effect:dispatch.detail.effect,stageEntrySeq:dispatch.detail.stageEntrySeq,packageLife:dispatch.detail.packageLife,requires,checkRequires,payloadDigest:finalPayloadDigest,...(format3?{requestDigest,checkRequest}:{}),files:filesPublic,payload:payloadNow,at,
  }
  await atomicJson(path.join(task.root, "reports", `${reportId}.json`), report)

  if(recheck)return {reportId,accepted:true,ver,outcome:validated.outcome,checks:payloadNow.checks,effect:"recordRecheck",registered:[],manifest:[],recheck:dispatch.detail.recheck,hint:"复验结果已登记，材料清单及版本不变。"}
  // 3) 视图：items 重算（完整清单）——本阶段本包基线整体替换；其他包与其他阶段条目保留。
  // 依据提交后事实（journal2 + allReports）重选各包最新有效清单，旧 key 迟到重交自然改变基线。
  const journal2 = [...fresh.journal, { seq: fresh.journal.length + 1, at, type: "report-committed", detail: committedDetail }]
  // B2 修订：只排除同 reportId 且 ver 不低于本次的条目（幂等重试防御）；同 key 更低 ver 的历史版本
  // （先 delivered v1 后 blocked v2 的 v1）必须保留在场，否则基线回退（排除 blocked 取 v1）会丢清单。
  const allReports = [...fresh.reports.filter((r) => !(r?.reportId === reportId && (r.ver ?? 1) >= ver)), report]
  const stageBaselines = deliverBaselines({ journal: journal2, reports: allReports.filter((r) => r.stage === stage) })
  const stageItems = fresh.artifacts.items.filter((item) => item.stage === stage)
  const items = fresh.artifacts.items.filter((item) => item.stage !== stage)
  const keptByPkg = new Map()
  for (const item of stageItems) {
    // 旧索引可能没有 package：优先从关联报告、再从原派单确认归属。
    const source = allReports.find((r) => r?.reportId === item.reportRef && r.stage === stage && r.kind === "deliver" && r.payload?.outcome === "delivered")
    const sourceDispatch = source?.dispatchKey ? findDispatch(fresh.journal, source.dispatchKey) : null
    const key = String(item.package ?? source?.package ?? sourceDispatch?.detail?.package ?? null)
    if (!keptByPkg.has(key)) keptByPkg.set(key, [])
    keptByPkg.get(key).push(item)
  }
  for (const [baselinePkg, base] of stageBaselines) {
    // B2 修订：items 一律按**基线报告自身**的 files 展开——基线可能是同 reportId 的旧 ver
    // （先 delivered v1 后 blocked v2 时基线回退 v1），此时不能用本次（blocked 空清单）的 files。
    const baseFiles = Array.isArray(base.report.files) ? base.report.files : null
    if (baseFiles) {
      for (const f of baseFiles) {
        items.push({ path: f.path, digest: f.digest, digestAlgorithm: f.digestAlgorithm, kind: f.kind ?? "misc", stage, package: baselinePkg, reportRef: base.report.reportId, snapshotRef: f.snapshotRef ?? ("snapshots/" + f.digest + ".json") })
      }
    } else {
      for (const item of keptByPkg.get(String(baselinePkg)) ?? []) items.push(item)
    }
  }
  await atomicJson(path.join(task.root, "artifacts.json"), { items, journalSeq: fresh.journal.length + 1 })

  // §6.1 交付回执：仅 delivered 比较前置有效清单；blocked 不替换清单，也不报告路径移出。
  const added = validated.outcome === "delivered" ? payloadNow.paths.filter((p) => !prevBaselineFiles.includes(p)) : []
  const removed = validated.outcome === "delivered" ? prevBaselineFiles.filter((p) => !payloadNow.paths.includes(p)) : []
  return {
    reportId, accepted: true, ver, outcome:validated.outcome,effect:validated.outcome==='blocked'?'blocked':'publishMaterial',checks:payloadNow.checks,kept:files.filter(f=>f.kept).map(f=>f.path),
    registered: filesPublic.map(({ path: p, digest,kind }) => ({ path: p, digest,kind })),
    manifest: payloadNow.paths,...(validated.outcome==='blocked'?{baselineUnchanged:true,baseline:previous?{reportId:previous.reportId,ver:previous.ver}:null,unresolved:payloadNow.unresolved}:{}),
    ...(added.length ? { added } : {}), ...(removed.length ? { removed } : {}),
    hint: validated.outcome === "blocked"
      ? "已登记阻塞；此前有效清单和制品予以保留，原因将供后续恢复处理。"
      : "已登记完整清单；实际移出不删除磁盘文件。本版尚未独立评审。",
  }
}

// journal 追加（report-committed / report-accepted）：seq 连续、原子替换。
async function appendReportEvent(task,journal,{at,event,auth}){
  await commitRecipe({...task,journal},[{...event,at}])
}

// review：Challenger/Expert 阅卷。§5 强类型 findings/verdict；§6.2 接受前实时核验基线字节摘要。
export async function registerReview({ projectRoot, task, dispatchKey, payload,submissionIssues=[] }) {
  if(task.protocol!=="lease/1")throw Object.assign(new Error("旧任务只读；另开新任务重新授权。"),{code:"TASK_HISTORY_ONLY"})
  return withTaskWrite(task, async () => {
    return reviewLocked({ projectRoot, task, dispatchKey, payload,submissionIssues })
  })
}

// §5 scope 校验：kind 强制；ids 非空唯一且精确属于被审包集合；单 Owner 只能 all-covered。
// §5 双结论一致性矩阵（Expert 的 recommendation × verdict）：
//   accept×accept 合法；accept×rework 合法（按 verdict 返工）；rework×accept 拒绝（互相矛盾）；
//   escalate×accept/escalate×rework 拒绝；待决 verdict 与三种 recommendation 的组合合法（不当 accept）。

async function reviewLocked({ projectRoot, task, dispatchKey, payload,submissionIssues=[] }) {
  const collector=new ValidationCollector(submissionIssues),fresh=await freshState(task),dispatch=findDispatch(fresh.journal,dispatchKey)
  const late=lateIssue(fresh,dispatchKey)
  let author;try{if(dispatch&&['challenger','expert'].includes(dispatch.detail.role))author=reportAuthor(fresh,dispatch,{activityOnly:Boolean(late)});else collector.add('dispatch-key','key','本 key 不对应有效评审派单。')}catch(error){collector.from(error,'dispatch-key','key')}
  if(!author){validateReviewPayload({payload,collector});validateScopeEvidence(payload?.checkScopeEvidence,null,{collector});collector.reject()}
  if(late){validateReviewPayload({payload,dispatch,collector});validateScopeEvidence(payload?.checkScopeEvidence,dispatch,{collector});return rejectLate(task,fresh,dispatchKey,author,collector,late)}
  // B4：阶段归属取原派单冻结值（评审派单冻结了被审基线与阶段；旧事件回退当前阶段）
  const stage = typeof dispatch.detail.stage === "string" && dispatch.detail.stage ? dispatch.detail.stage : currentStageOf(fresh.journal, task.scope)
  // B1：锁内重读真实包计划——cmdReview 以 ignorePackages 预读（避免锁外读竞态），多包/单 Owner
  // 判定与 scope 校验必须以锁内当前计划为准，否则所有任务都会被误判为单 Owner 而拒绝定向意见。
  // keyseal/1 的 null/[] 是权威日志确定的匿名阶段，不读旧视图。
  const lockedPackages=fresh.packages
  // 被审包集合：当前阶段已形成有效交付基线的包（§5：scope IDs 必须精确属于该集合）。
  const stageReports = fresh.reports.filter((r) => r.stage === stage)
  const baselines = deliverBaselines({ journal: fresh.journal, reports: stageReports })
  const multiPackage = Array.isArray(lockedPackages) && lockedPackages.length > 0
  const reviewableIds = new Set([...baselines.keys()].filter((p) => p != null))
  const singleOwner = !multiPackage
  if(author.proof==="host-bound"&&[...baselines.values()].some(b=>(b.report.authorRefs??[]).some(a=>a.bindingRef===author.bindingRef)))collector.add("review-baseline","key","当前调用者是被审材料作者，不能作为其独立评审者。")
  // B3/§6.2：评审派单冻结的被审基线身份——锁内校验当前基线与冻结一致；不一致说明被审内容已变化
  // （旧 key 迟到重交/刷新/retire 回退形成了新基线），本评审不得把结论记到新基线上，拒绝并指引重新推进。
  if (Array.isArray(dispatch.detail.reviewBaseline)) {
    const frozen = dispatch.detail.reviewBaseline
    const current = [...baselines.entries()].map(([baselinePkg, base]) => ({ package: baselinePkg, reportId: base.report.reportId, ver: base.report.ver ?? 1 }))
    const same = frozen.length === current.length && frozen.every((f) => {
      const c = current.find((x) => x.package === (f.package ?? null))
      return c && c.reportId === f.reportId && c.ver === f.ver
    })
    if (!same) {
      collector.add("review-baseline","baseline","被审基线与评审派单冻结的不一致；当前版本不可用原评审结论。")
    }
  }

  const {summary,recommendation,findings,verdict}=validateReviewPayload({payload,dispatch,collector,reviewableIds,singleOwner})
  const scope=validateScopeEvidence(payload?.checkScopeEvidence,dispatch,{collector}),checkScopeEvidence=scope.rows
  if((recommendation==="accept"||verdict==="accept")&&dispatch.detail.checkScopeOptions?.length&&checkScopeEvidence.length!==dispatch.detail.checkScopeOptions.length)collector.add("check-scope-evidence","checkScopeEvidence","肯定评审须逐项核对所列不适用证据；不同意应如实给 finding/rework。")

  // —— §6.2 实时核验：接受评审前稳定读取各活动包基线清单的磁盘字节并比对摘要 ——
  // 文件缺失/不可读/读中变化/摘要不一致 → 同步拒绝（列路径与期望/实际），不写报告、不关闭该波。
  const toVerify = []
  for (const [baselinePkg, base] of baselines) {
    const report = base.report
    if(Array.isArray(dispatch.detail.reviewBaseline)&&!dispatch.detail.reviewBaseline.some(f=>(f.package??null)===baselinePkg&&f.reportId===report.reportId&&(f.ver??1)===(report.ver??1)))continue
    if (Array.isArray(report.files) && report.files.length > 0) {
      for (const f of report.files) toVerify.push({ package: baselinePkg, reportId: report.reportId, path: f.path, digest: f.digest, digestAlgorithm: f.digestAlgorithm ?? null, snapshotRef: f.snapshotRef ?? ("snapshots/" + f.digest + ".json") })
    } else {
      const indexed = fresh.artifacts.items.filter((it) => it.reportRef === report.reportId)
      for (const item of indexed) {
        toVerify.push({ package: baselinePkg, reportId: report.reportId, path: item.path, digest: item.digest, digestAlgorithm: item.digestAlgorithm ?? null, snapshotRef: item.snapshotRef })
      }
      for (const rel of report.payload?.paths ?? []) if (!indexed.some((item) => item.path === rel)) {
        toVerify.push({ package: baselinePkg, reportId: report.reportId, path: rel, digest: null })
      }
    }
  }
  const verification = await verifyArtifactBytes({ projectRoot, files: toVerify, taskRoot: task.root })
  if(!verification.ok)for(const m of verification.mismatches)collector.add("review-bytes",m.path,"被审制品与登记摘要不一致；评审者报告实际偏差或查只读预览；请有相应权限者核实恢复/刷新。"+m.reason,m)

  // F7：同 key 重交 = key+payloadDigest 幂等；payload 变化 = ver+1 修订
  // findings 保序——评审顺序是内容语义的一部分，与 deliver 的 paths/checks（排序归一化）口径区分。
  const normalizedFindings = findings.map((f) => ({
    severity: f.severity, statement: f.statement,
    ...(f.disposition !== undefined ? { disposition: f.disposition } : {}),
    ...(f.scope && typeof f.scope==="object" ? { scope: f.scope.kind === "packages" ? { kind: "packages", ids: Array.isArray(f.scope.ids)?[...new Set(f.scope.ids)].sort():[] } : { kind: f.scope.kind } } : {}),
    ...(f.failure!==undefined?{failure:f.failure}:{}),
  }))
  const payloadNow = { summary, ...(verdict!==undefined?{verdict}:{recommendation}), findings: normalizedFindings,...(scope.normalized!==undefined?{checkScopeEvidence:scope.normalized}:{}) }
  const payloadDigest = digestValue(payloadNow)
  // R3-1：prior 从 journal 投影取最新 ver（同 deliver 口径，不依赖报告文件视图）
  const prior = fresh.reports.filter((r) => r?.reportId === "review-" + dispatchKey).sort((a, b) => (b.ver ?? 1) - (a.ver ?? 1))[0] ?? null
  const priorDigest = prior ? (prior.payloadDigest ?? digestValue(prior.payload ?? {})) : null
  if (collector.valid && prior && priorDigest === payloadDigest) {
    return { reportId: `review-${dispatchKey}`, accepted: true, idempotent: true, ver: prior.ver ?? 1, reviewedDigest: prior.taskSha,...(prior.payload.verdict!==undefined?{verdict:prior.payload.verdict}:{recommendation:prior.payload.recommendation}),findings:prior.payload.findings,hint: "此前已接受同一评审（幂等返回）；无需重复操作。" }
  }

  let auth;try{auth=checkReport(fresh,dispatch.detail.lease,{author,outcome:"delivered"})}catch(error){collector.from(error,"report-authority","key")}
  const requires=dispatch.detail.requires
  if(!Array.isArray(requires))collector.add("review-baseline","requires","评审派单缺少完整直接依据，不能作为有效复核。")
  const ix=evidenceIndex(fresh)
  if(Array.isArray(requires)&&requires.some(ref=>!ix.valid(ref)))collector.add("review-baseline","requires","评审实际采用的材料、检查凭证或下层依据已变化，须重派评审。")
  const evidenceCheck=await verifyArtifactBytes({projectRoot,files:evidenceFiles(fresh,Array.isArray(requires)?requires:[]),taskRoot:task.root})
  if(!evidenceCheck.ok)for(const m of evidenceCheck.mismatches)collector.add("review-bytes",m.path,"评审依据不可核验："+m.reason,m)
  const failureOptions=dispatch.detail.failureOptions??[]
  const lives=packageLives(fresh.journal,dispatch.detail.stageEntrySeq)
  const currentFailures=ix.failures.map(f=>f.failureRef)
  const failureTargets=normalizedFindings.filter(f=>(verdict===undefined||verdict==="rework")&&f.disposition==="must-fix"&&f.scope&&(f.failure!==undefined||failureOptions.length===1)).map(f=>{
    const failureRef=failureOptions[(f.failure??1)-1],packages=f.scope.kind==="all-covered"?[...baselines.keys()]:f.scope.ids??[]
    if(!failureRef||!currentFailures.some(ref=>digestValue(ref)===digestValue(failureRef)))collector.add("review-scope","findings","定向意见绑定的失败报告版本已变化；按实际失败重取独立复核派单。")
    return {failureRef,packages,targets:packages.map(pkg=>({package:pkg,life:lives.get(pkg)?.life??null,writable:lives.get(pkg)?.value?.writable??null}))}
  })
  collector.requireValid()
  const at = new Date().toISOString()
  // 被审指纹（taskSha）：评审绑定当前阶段全部登记制品，保持全局口径（非每包映射）。
  const taskSha = artifactsFingerprint(fresh.artifacts.items.filter((item) => item.stage === stage))
  // 被审包快照（§6.1/§6.2.1）：统一读 deliverBaselines 投影（每包最新有效基线 + 展示轮），
  // 刷新来源的基线同样入快照（评审覆盖以报告身份与清单判定，不以 Owner 轮次判有无基线）。
  const rounds = projectRounds({ journal: fresh.journal, reports: stageReports })
  const reviewedPackages = [...baselines.entries()].map(([p, base]) => ({ package: p, round: Math.max(rounds.get(p) ?? 0, base.round ?? 0) }))
  const reportId = `review-${dispatchKey}`
  const ver = prior ? (prior.ver ?? 1) + 1 : 1
  // B2：journal 单次原子提交（唯一权威，含完整评审 payload），报告文件为事后视图
  const committedDetail = {
    reportId, dispatchKey, kind: "review", role: dispatch.detail.role, package: dispatch.detail.package ?? null,
    stage, ...(verdict!==undefined?{verdict}:{recommendation}), ver, payloadDigest,stageEntrySeq:dispatch.detail.stageEntrySeq,packageLife:null,effect:"review",requires,failureTargets,authorRefs:[author],checkScopeEvidence, ...(dispatch.detail.round !== undefined ? { round: dispatch.detail.round } : {}),
    // R3-2：完整报告字段进事件（视图缺失时可等价重建评审事实）
    reviewedPackages, taskSha,
    // B3：记录本次评审实际核对的基线身份（派单冻结 + 锁内校验一致后落账），供新鲜度与审计追溯
    reviewedBaseline: [...baselines.entries()].map(([p, base]) => ({ package: p, reportId: base.report.reportId, ver: base.report.ver ?? 1 })),
    payload: payloadNow,
  }
  await appendReportEvent(task, fresh.journal, { at, event: { type: "report-committed", detail: committedDetail }, auth })
  await mkdir(path.join(task.root, "reports"), { recursive: true })
  const report = { reportId, dispatchKey, role: dispatch.detail.role, kind: "review", round: dispatch.detail.round, stage, taskSha, reviewedPackages, ...(waveIdOf(fresh.journal, dispatchKey) ? { waveId: waveIdOf(fresh.journal, dispatchKey) } : {}), ver, payloadDigest, payload: payloadNow, at }
  await atomicJson(path.join(task.root, "reports", `${reportId}.json`), report)
  return { reportId, accepted: true, ver, reviewedDigest:taskSha,...(payloadNow.verdict!==undefined?{verdict:payloadNow.verdict}:{recommendation:payloadNow.recommendation}),findings:payloadNow.findings,hint:"评审意见已登记；成员本次工作结束，不等于阶段验收。" }
}
