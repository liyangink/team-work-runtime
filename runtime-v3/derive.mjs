// derive.mjs — 任务目录数据 → 当前状态（纯函数，P1：目录即状态）
// 输入是已解析的目录文件（加载见 store.mjs/CLI）；本模块不做 I/O。
// 推导链：scope + journal 尾部 → 当前阶段；reports → 波次；gate → 门；decisions → 人工门。
// v3.4 重排（F3/F5）：先算波（含人工门 rework 的 respond 覆盖波，结构因果绑定）→ converge-user →
// gate 判定（不再内含派发）→ 所有派发路径统一经过 waveId 批次守卫（在途语义见 waves.mjs inflightBatch）。

import { choiceMatches, isRework, superseded } from "./domain/decision-choice.mjs"
import { protectedIntake } from "./domain/task-format.mjs"
import { nextWave, scenePolicy, projectRounds, inflightBatch, supersededKeys, abortedKeys, waveIdOf, effectiveBlockedSet, reportOrderComparator, isPackagePlanEvent, currentReviewEvidence, expertWaitSource, deliverBaselines } from "./waves.mjs"
import { gateCheck, artifactFingerprints, reviewChainFingerprint } from "./gate.mjs"
import { forwardStages } from "./domain/transition.mjs"
import { applyPackageChanges } from "./domain/resource-edits.mjs"
import { stageProjection, planFailureActions, reportEvidence } from "./domain/evidence.mjs"
import { ownerScopeForDispatch } from "./domain/owner-scope.mjs"
import { leaseFormat } from "./domain/task-format.mjs"
export { effectiveContractOf } from "./domain/lease.mjs"
import { validName } from "./store.mjs"
import { digestValue } from "./domain/digests.mjs"

export const INTAKE_GATE = "intake-approval"
export { ROLE_KEYS, sameValue, recordObject, canonicalModelRef } from "./domain/intent-contract.mjs"
import { ROLE_KEYS, sameValue, recordObject, canonicalModelRef, newSemantics, validIntentSemantics, intakeSnapshot, snapshotPackages, executionProjection, latestPreparationFor, directObligations, applyConfirmedContractEffect, successorsOf } from "./domain/intent-contract.mjs"


// 候选计划的意图确认只授权其恢复卡；只有计划事实真正提交后才成为当前任务意图。
export function effectiveIntakeIssued(task, detail) {
  const auth = detail?.recoveryAuthorization
  if (!auth) return true
  if (newSemantics(task.intent)) {
    const decided = task.journal.find((e) => e.type === "decided" && e.detail?.decisionId === detail.decisionId && choiceMatches(detail,e.detail,"accept-intake"))
    return Boolean(decided && recoveryCommit(task, auth, decided.seq))
  }
  let settledIndex = -1
  for (let i = 0; i < task.journal.length; i += 1) if (task.journal[i].type === "decided" && task.journal[i].detail?.decisionId === detail.decisionId) settledIndex = i
  return settledIndex >= 0 && choiceMatches(detail,task.journal[settledIndex].detail,"accept-intake") && task.journal.some((event, index) => index > settledIndex && event.type === "re-planned" && event.detail?.decisionId === auth.decisionId && Array.isArray(event.detail?.items) && digestValue(event.detail.items) === auth.planDigest)
}

export function acceptedIntakeFor(task, issued) {
  if (!issued?.decisionId || duplicateIssuedIds(task.journal).includes(issued.decisionId)) return null
  const accepted = [...(task.decisions ?? [])].reverse().find((d) => d.decisionId === issued.decisionId && d.gateId === INTAKE_GATE && d.grant === "accept-intake")
  const settled = task.journal.filter((event) => event.type === "decided" && event.detail?.decisionId === issued.decisionId).at(-1)?.detail
  if (!accepted || !sameValue(settled?.choiceN??settled?.choice,accepted.choiceN??accepted.choice) || !choiceMatches(issued,accepted,"accept-intake") || (protectedIntake(task.scope?.intakeVersion) && (accepted.intakeVersion !== task.scope.intakeVersion || issued.intakeFingerprint !== accepted.intakeFingerprint))) return null
  if (newSemantics(task.intent)) {
    const issuedEvent = task.journal.find((e) => e.type === "decision-issued" && e.detail?.decisionId === issued.decisionId)
    const answered = task.journal.filter((e) => e.type === "decided" && e.detail?.decisionId === issued.decisionId)
    if (issued.factsVersion !== (task.scope?.intakeVersion===4?3:2) || answered.length !== 1 || !(issuedEvent?.seq < answered[0].seq)) return null
  }
  if (hasConfirmationFacts(issued)) {
    try {
      if (newSemantics(task.intent) ? confirmationProblem(issued) || !sameValue(accepted.intakeSnapshot, issued.intakeSnapshot) : issued.factsVersion !== 1 || !rawConfirmationValid(issued, "intent") || issued.bindingDigest !== digestValue(originalConfirmationFacts(issued))) return null
    } catch { return null }
  }
  return accepted
}


// 换模型卡只允许回滚原卡点名的角色或包，以及卡上冻结的具体旧模型。
export function modelRollbackChange(card) {
  const fresh = card?.requiresFreshSession
  const value = canonicalModelRef(fresh?.fromModelRef)
  if (!value || !ROLE_KEYS.includes(fresh.role)) return null
  if (fresh.target === "package") {
    if (fresh.role !== "owner" || typeof fresh.package !== "string" || !validName(fresh.package)) return null
    return { field: "packages[" + fresh.package + "].model", value }
  }
  if ((fresh.target ?? "roles") !== "roles" || fresh.package != null) return null
  return { field: "roles." + fresh.role, value }
}

export function preparedIntentSource(event, change, journal, snapshot) {
  const detail = event?.detail
  if (detail?.proof?.mode !== "caller-reported" || !Array.isArray(detail.covered) || !detail.covered.some((row) => sameValue(row, change))) return null
  // 仅因 policy 与 inherit 在无任务默认时等价而认可的删键，不能授权随后实际继承的新任务默认。
  if (change?.value === null && snapshot?.intent?.expertReview?.default && Array.isArray(detail.expertPolicyClears) && detail.expertPolicyClears.includes(change.field)) return null
  if (!detail.rollbackDecisionId) {
    return typeof detail.quote === "string" && detail.quote.trim() ? { seq: event.seq, quote: detail.quote, change } : null
  }
  // 原卡选项是授权依据，不伪造用户原话，也不接受备注或其他卡的选择。
  const related = journal.filter((row) => ["decision-issued", "decided"].includes(row.type) && row.detail?.decisionId === detail.rollbackDecisionId)
  const [issued, decided] = related
  if (related.length !== 2 || issued.type !== "decision-issued" || decided.type !== "decided" ||
      !(issued.seq < decided.seq && decided.seq < event.seq) || decided.detail.grant !== "rollback-model" ||
      decided.detail.proof?.mode !== "caller-reported" ||
      !choiceMatches(issued.detail,decided.detail,"rollback-model") ||
      !sameValue(modelRollbackChange(issued.detail), change)) return null
  return { seq: event.seq, rollbackDecisionId: detail.rollbackDecisionId, change }
}

// 直接授权的技术裁决字段必须逐项有实际值来源；其他字段仍沿用既有授权链核验。
function expertReviewChangesCovered(before, after, changes) {
  const fields = (review) => new Map([
    ["intent.expertReview.default", review?.default ?? null],
    ...Object.entries(review?.stages ?? {}).map(([stage, value]) => ["intent.expertReview.stages." + stage, value]),
  ])
  const old = fields(before?.intent?.expertReview), current = fields(after?.intent?.expertReview)
  for (const field of new Set([...old.keys(), ...current.keys()])) {
    const from = old.get(field) ?? null, to = current.get(field) ?? null
    if (!sameValue(from, to) && !changes.some((c) => c?.field === field && Object.hasOwn(c, "value") && sameValue(c.value, to))) return false
  }
  return true
}

// 重签只以已完整落盘、且快照指纹可核验的最近接受决定为基准。
// 历史记录缺快照时不能猜测旧值：回退完整卡，等本次确认后再生成增量。
// 在恢复卡的实际答复之后，必须有匹配的完整计划和目标解除事实；仅候选 accept 不生效。
function recoveryCommit(task, auth, afterSeq) {
  const cards = task.journal.filter((e) => e.type === "decision-issued" && e.detail?.decisionId === auth.decisionId)
  const card = cards.length === 1 ? cards[0] : null
  const rec = card?.detail?.recovery
  if (!rec || confirmationProblem(card.detail) || rec.planDigest !== auth.planDigest || rec.currentPlanDigest !== auth.currentPlanDigest || rec.intakeConfirmedAtIssue?.fingerprint !== auth.currentFingerprint) return null
  const answers = task.journal.filter((e) => e.type === "decided" && e.detail?.decisionId === auth.decisionId)
  const answer = answers.length === 1 ? answers[0] : null
  if (!answer || answer.seq <= card.seq || !choiceMatches(card.detail,answer.detail,rec.action) || answer.detail.grant !== rec.action) return null
  const commits = task.journal.filter((e) => e.type === "re-planned" && e.detail?.decisionId === auth.decisionId)
  const commit = commits.length === 1 ? commits[0] : null
  if (!commit || commit.seq <= Math.max(answer.seq, afterSeq) || !Array.isArray(commit.detail.items) || digestValue(commit.detail.items) !== auth.planDigest) return null
  const resolved = task.journal.find((e) => e.seq === commit.seq + 1 && e.type === "blocked-resolved" && e.detail?.decisionId === auth.decisionId && e.detail?.action === rec.action && e.detail?.dispatchKey === rec.dispatchKey && e.detail?.reportVersion === rec.reportVersion && (e.detail?.package ?? null) === (card.detail.package ?? null) && e.detail?.planDigest === auth.planDigest)
  return resolved ? { commit, answer, rec, card } : null
}

function snapshotValid(snapshot, modern,format) {
  return recordObject(snapshot) && recordObject(snapshot.intent) && recordObject(snapshot.roles) && Array.isArray(snapshot.packages) && (!modern || validIntentSemantics(snapshot.intent, 1,format) && Array.isArray(snapshot.intent.gaps))
}

// 新语义按实际生效顺序重放；历史任务仍按旧确认/直接授权的序和字段口径读取。
// 不在磁盘写业务版本；候选授权延迟到其匹配的整份恢复计划提交。
export function confirmedIntakeHistory(task) {
  const modern = newSemantics(task.intent)
  const issuedById = new Map(task.journal.filter((e) => e.type === "decision-issued" && e.detail?.gateId === INTAKE_GATE && (modern || effectiveIntakeIssued(task, e.detail))).map((e) => [e.detail.decisionId, e.detail]))
  const history = [], deferred = new Map(), preparations = new Map()
  let base = null, plan = null, scope = task.journal[0]?.detail?.initialScope??null, priorPlan = null
  const activate = (entry) => { if(entry.snapshot){entry.accessSource=entry.accessSource??base?.accessSource} base = entry; history.push(entry) }
  const unavailable = (seq, decisionId = base?.decisionId) => activate({ decisionId, seq, unavailable: true, damaged: true })
  const planMatches = (snapshot) => !modern || sameValue(snapshot.packages, snapshotPackages(plan)) &&
    sameValue(snapshot.writableByStage ?? null, scope?.writableByStage ?? null) &&
    (snapshot.packages.length > 0 || sameValue(snapshot.firstWritable ?? null, scope?.firstWritable ?? null))
  const recoveryMatches = (rec, auth) => base?.snapshot && base.fingerprint === auth.currentFingerprint && digestValue(priorPlan) === rec.currentPlanDigest &&
    sameValue(rec.intakeConfirmedAtIssue?.snapshot, base.snapshot) &&
    (base.direct ? rec.intakeConfirmedAtIssue?.mode === "direct-intent" && rec.intakeConfirmedAtIssue.seq === base.seq : rec.intakeConfirmedAtIssue?.mode === "confirmed-intake" && rec.intakeConfirmedAtIssue.decisionId === base.decisionId)
  const apply = (event, seq, recovery = null) => {
    if (event.type === "decided") {
      const issued = issuedById.get(event.detail?.decisionId)
      const accepted = acceptedIntakeFor(task, issued)
      const snapshot = accepted?.intakeSnapshot
      if (!accepted || !snapshotValid(snapshot, modern,task.scope?.intakeVersion) || digestValue(snapshot) !== accepted.intakeFingerprint || modern && (!planMatches(snapshot) || recovery && !recoveryMatches(recovery.rec, issued.recoveryAuthorization))) return unavailable(seq, issued?.decisionId)
      activate({ decisionId: accepted.decisionId, seq, fingerprint: accepted.intakeFingerprint, snapshot,accessSource:base?.snapshot&&sameValue(successorsOf(base.snapshot.intent),successorsOf(snapshot.intent))&&sameValue(base.snapshot.intent.access,snapshot.intent.access)?base.accessSource:{kind:"humanChoice",choiceRef:accepted.decisionId,selection:{decisionId:accepted.decisionId,n:accepted.choiceN,grant:accepted.grant},submittedBy:accepted.submittedBy} })
      return
    }
    const d = event.detail
    const prepares = [...preparations.values()].filter((p) => p && p.seq > (base?.seq ?? 0) && p.seq < event.seq && Array.isArray(p.detail?.changes))
    const expected = modern && snapshotValid(d?.snapshot, true,task.scope?.intakeVersion) ? directObligations(base, d.snapshot, prepares) : null
    if (!Number.isSafeInteger(event.seq) || d?.proof?.mode !== "caller-reported" || !snapshotValid(d.snapshot, modern,task.scope?.intakeVersion) ||
        !Array.isArray(d.changes) || !Array.isArray(d.sources) || !d.sources.length || d.changes.length !== d.sources.length ||
        !expertReviewChangesCovered(base?.snapshot, d.snapshot, d.changes) ||
        (modern && (base?.unavailable || !sameValue(expected, d.changes) || d.snapshot.intent.gaps.some((g) => typeof g.answer !== "string" || !g.answer.trim()) || !planMatches(d.snapshot) || recovery && (!recoveryMatches(recovery.rec, d.recoveryAuthorization) || !sameValue(preparations.get(event.seq - 1)?.detail, recovery.rec.candidateDirection)))) ||
        d.sources.some((source, index) => !source || source.seq <= (base?.seq ?? 0) || source.seq >= event.seq ||
          modern && latestPreparationFor(prepares, d.changes[index])?.seq !== source.seq ||
          !sameValue(source, preparedIntentSource(preparations.get(source.seq), d.changes[index], task.journal, d.snapshot))) || digestValue(d.snapshot) !== d.fingerprint || d.beforeFingerprint !== (base?.fingerprint ?? null)) return unavailable(seq)
    activate({ decisionId: base?.decisionId, cardFingerprint: base?.cardFingerprint ?? base?.fingerprint, direct: true, seq, fingerprint: d.fingerprint, snapshot: d.snapshot, accessSource:base?.snapshot&&sameValue(successorsOf(base.snapshot.intent),successorsOf(d.snapshot.intent))&&sameValue(base.snapshot.intent.access,d.snapshot.intent.access)?base.accessSource:{kind:"caller-reported",sources:d.sources},sources: [...(base?.sources ?? []), ...d.sources] })
  }
  for (const event of task.journal) {
    const d = event.detail
    if (event.type === "intent-prepared") {
      preparations.set(event.seq, preparations.has(event.seq) ? null : event)
      if (d?.scope) scope = d.scope
    }
    if(event.type==="stage-advanced"){priorPlan=plan;plan=d.activation?.packages??null;if(d.activation&&base?.snapshot){const snapshot=applyConfirmedContractEffect(base.snapshot,event);scope={...(scope??{}),writableByStage:snapshot.writableByStage};activate({direct:true,seq:event.seq,fingerprint:digestValue(snapshot),snapshot,decisionId:base.decisionId,sources:base.sources??[]})}}
    if(event.type==="route-recorded"&&d.requestCreated&&base?.snapshot){const snapshot=applyConfirmedContractEffect(base.snapshot,event);activate({direct:true,seq:event.seq,fingerprint:digestValue(snapshot),snapshot,decisionId:base.decisionId,sources:base.sources??[]})}
    if(event.type==="package-resources-committed"){
      priorPlan=plan;plan=applyPackageChanges(plan,d.delta)
      if(d.proposedOnly)continue
      if(!base?.snapshot||!d.source)unavailable(event.seq)
      else {const snapshot=applyConfirmedContractEffect(base.snapshot,event);activate({direct:true,seq:event.seq,fingerprint:digestValue(snapshot),snapshot,decisionId:base.decisionId,sources:base.sources??[]})}
    }
    if (modern && isPackagePlanEvent(event)) {
      priorPlan = plan
      plan = Array.isArray(d?.items) ? d.items : null
    }
    if(event.type==="contract-confirmed"){
      if(!snapshotValid(d.snapshot,true,task.scope?.intakeVersion)||!planMatches(d.snapshot)||d.beforeFingerprint!==(base?.fingerprint??null)||digestValue(d.snapshot)!==d.fingerprint||!(d.approval?.kind==="callerReported"&&typeof d.approval.quote==="string"&&d.approval.quote.trim()||d.approval?.kind==="humanChoice"&&d.approval.selection?.grant==="rollback-model"))unavailable(event.seq)
      else activate({direct:true,seq:event.seq,snapshot:d.snapshot,fingerprint:d.fingerprint,sources:d.approval.quote?[{seq:event.seq,quote:d.approval.quote}]:[],approval:d.approval,accessSource:base?.snapshot&&sameValue(successorsOf(base.snapshot.intent),successorsOf(d.snapshot.intent))&&sameValue(base.snapshot.intent.access,d.snapshot.intent.access)?base.accessSource:d.approval.kind==="callerReported"?{kind:"callerReported",quote:d.approval.quote,candidateDigest:d.approval.candidateDigest}:base?.accessSource})
    }
    if (event.type === "decided" && !superseded(d)) {
      const issued = issuedById.get(d?.decisionId)
      if (choiceMatches(issued,d,"accept-intake")) {
        if (modern && issued.recoveryAuthorization) {
          const recovery = recoveryCommit(task, issued.recoveryAuthorization, event.seq)
          if (recovery && recovery.answer.seq > event.seq) deferred.set(recovery.commit.seq, { event, recovery })
        } else apply(event, event.seq)
      }
    } else if (event.type === "intent-authorized") {
      if (modern && d?.recoveryAuthorization) {
        const recovery = recoveryCommit(task, d.recoveryAuthorization, event.seq)
        if (recovery && recovery.answer.seq < event.seq) deferred.set(recovery.commit.seq, { event, recovery })
      } else apply(event, event.seq)
    }
    const ready = deferred.get(event.seq)
    if (ready) {
      // 整份计划已在本序更新，才允许进入有效历史。
      apply(ready.event, event.seq, ready.recovery)
      deferred.delete(event.seq)
    }
  }
  return history
}

export function latestConfirmedIntake(task) {
  return confirmedIntakeHistory(task).at(-1) ?? null
}

// 当前阶段合同生效序只读重算。不能把未提交候选、拟议值或失去依据的旧评审当成新验收。
export function executionContractOf(task, history = null) {
  if (!newSemantics(task.intent)) return {}
  history ??= confirmedIntakeHistory(task)
  const stage = currentStageOf(task.journal, task.scope)
  const stageEntry = stageEntrySeqOf(task.journal)
  let floor = null, previous = null
  for (const entry of history) {
    if (!entry.snapshot) { floor = null; previous = null; continue }
    const projection = executionProjection(entry.snapshot, stage, task.workflow)
    if (!previous || !sameValue(projection, previous)) floor = Math.max(stageEntry, entry.seq)
    previous = projection
  }
  const base = history.at(-1)
  const ready = Boolean(base?.snapshot && !task.journal.some((e) => e.seq > base.seq && e.type === "intent-prepared" && e.detail?.changes?.length) &&
    sameValue(base.snapshot, intakeSnapshot({ task, roles: base.snapshot.roles, packages: task.packages })))
  return { executionFloor: floor, contractReady: ready, snapshot: base?.snapshot }
}

// 绑定过期的技术/人工门卡在静止优先判定前分流；其余卡仍按各自的绑定。
export function technicalCardState(task,detail){
  if(detail.kind!=="technical-review")return null
  const issued=task.journal.find(e=>e.type==="decision-issued"&&e.detail.decisionId===detail.decisionId)
  const currentEntry=stageEntrySeqOf(task.journal),currentStage=currentStageOf(task.journal,task.scope)
  let source=detail.expertWait
  if(!source&&issued){
    // 历史卡从签发时实际评审指纹核对来源；不能靠卡题或选项猜是 Expert。
    const history={reports:task.reports.filter(r=>r.commitSeq<issued.seq&&r.stage===detail.stage),journal:task.journal.filter(e=>e.seq<issued.seq),stage:detail.stage,stageEntrySeq:detail.stageEntrySeq,executionFloor:detail.fingerprints?.executionFloor}
    const evidence=currentReviewEvidence(history)
    const matches=detail.fingerprints?.reviewFingerprint===reviewChainFingerprint({...history,core:detail.fingerprints?.expertRequired??true})
    if(matches){
      if(evidence.challenger?.payload.recommendation==="accept")source=expertWaitSource(evidence.expert,history.journal)
      if(!source)return null // 已核定不是待决 Expert 的真实原卡，保留原 Challenger/检查处置。
    }
  }
  // 缺无法核实的原评审版本时，不猜某种技术结论，也不允许泛化额度解除该卡。
  if(!source)return {unknown:true,fresh:false}
  const p=stageProjection({...task,artifactVerification:null}),r=p.reports.find(r=>r.reportId===source.reportId&&r.ver===source.ver&&r.commitSeq===source.commitSeq)
  const current=currentReviewEvidence({reports:p.reports,journal:task.journal,stage:currentStage,stageEntrySeq:currentEntry,executionFloor:executionContractOf(task).executionFloor})
  const fresh=currentEntry===source.stageEntrySeq&&r&&sameValue(expertWaitSource(r,task.journal),source)&&current.expert===r&&p.evidence.valid(reportEvidence(task,r,"review"))&&p.material.size===source.reviewBaseline?.length&&[...p.material].every(([id,base])=>current.covers(r,base,id))
  return {source,fresh:Boolean(fresh),report:r}
}
export function staleExecutionCards(task, execution = executionContractOf(task)) {
  if (execution.executionFloor === undefined || execution.executionFloor === null) return []
  return pendingDecisionsOf(task).open.filter(({ detail, kind }) => {
    if(kind==="technical-review"){
      const technical=technicalCardState(task,detail)
      if(technical&&!technical.unknown)return !technical.fresh
      if(technical?.unknown&&detail.fingerprints?.executionFloor==null)return false
    }
    return ["human-gate", "round-limit", "technical-review", "converge", "stalemate", "rework-blocked"].includes(kind) && (kind !== "converge" || detail.fingerprints) && detail.fingerprints?.executionFloor !== execution.executionFloor
  })
}

// 有效配置只从核验后的已授权完整快照读取；历史未受保护任务也不读磁盘上的拟议覆盖。
export function authorizedExpertReview(task) {
  return latestConfirmedIntake(task)?.snapshot?.intent?.expertReview ?? null
}

export function authorizedEffectiveIntent(task) {
  if (newSemantics(task.intent)) return latestConfirmedIntake(task)?.snapshot?.intent ?? { ...task.intent, expertReview: undefined }
  const { expertReview: _proposed, ...intent } = task.intent ?? {}
  const expertReview = authorizedExpertReview(task)
  return expertReview ? { ...intent, expertReview } : intent
}

// 只扫描本次任务能正向推进到的阶段；收尾的跨阶段返工边不预先增加角色义务。
export function requiredRolesForTask(task, { useProposed = false } = {}) {
  const { workflow, policy, scope, journal = [] } = task
  const current = currentStageOf(journal, scope)
  const intent = useProposed && (protectedIntake(task.scope?.intakeVersion) || latestConfirmedIntake(task)?.snapshot) ? task.intent : authorizedEffectiveIntent(task)
  const stages=forwardStages(workflow,scope,current,intent)
  const needsExpert = [...stages].some((stageId) => {
    const stageDef = workflow.stages.find((s) => s.id === stageId)
    return !stageDef || scenePolicy(policy, stageDef.teamScene, { stageId, stageDef, intent }).core
  })
  const future = [...stages].filter(id=>id!==current)
  const currentPackageOwners = Array.isArray(task.packages)&&task.packages.length>0&&task.packages.every(p=>canonicalModelRef(p.model))
  const required = ["challenger"]
  if(!currentPackageOwners||future.some(id=>!(successorsOf(intent)).some(row=>row.to===id&&row.packages?.length&&row.packages.every(p=>canonicalModelRef(p.model)))))required.unshift("owner")
  if(needsExpert)required.push("expert")
  return required
}

// 首个合同的缺档与已有 E 的具体派单缺档不同；Human 不进入模型集合。
export function inspectRoleReadiness(task,{roles,purpose="intake",role=null,packageId=null}={}){
  const before=!latestConfirmedIntake(task)?.snapshot
  const required=purpose==="dispatch"&&!before&&role?[role]:requiredRolesForTask(task,{useProposed:before||purpose==="intake"})
  const missingRoles=required.filter(r=>!(r==="owner"&&packageId!==null&&canonicalModelRef(task.packages?.find(p=>p.id===packageId)?.model))&&!canonicalModelRef(roles?.[r]))
  return {ready:!missingRoles.length,missingRoles,code:missingRoles.length?(before?"INTAKE_ROLES_UNRESOLVED":"ROLES_UNRESOLVED"):null}
}

const state2Packages = (packages) => (Array.isArray(packages) ? packages : null)

// 当前阶段推导（唯一实现：intake 等消费点共用，消除原两处重复）
export function currentStageOf(journal, scope) {
  return journal.filter((e) => e.type === "stage-advanced").map((e) => e.detail.to).at(-1) ?? scope.entry
}

export function stageEntrySeqOf(journal) {
  return journal.findLast((e) => e.type === "stage-advanced" || e.type === "task-opened")?.seq ?? 0
}

// F5 人工门 rework 结构因果（台账 P1-2 落地）：判定链 = decisionId → dispatched(causeDecisionId) → report。
// 只认绑定该 rework 决定的 respond 派发及其报告；决定前旧 key 重交结构性无效（不靠时间/指纹近似）。
// 绑定波按 waveId 聚合（多包覆盖波 = 同 waveId 多条派发），跳过 superseded 波——整波 retire 后视为无绑定、
// 回全包覆盖波（不用残留单条派发重派丢包）。
// 核验（评审 unresolved 5）：人工门 rework 决定必带 gateId（decide 只在人工门卡签发 rework 选项）；
// 无 gateId 的 rework 决定（历史/损坏数据）不构成人工门返工绑定、被忽略——不触发覆盖波，回退正常 gate 判定。
function reworkBinding({ journal, decisions, stageEntrySeq, stage }) {
  const decisionSeq = (id) => journal.findLast((e) => e.type === "decided" && e.detail?.decisionId === id)?.seq
  const current = decisions.filter((d) => {
    if (!d.gateId || d.stageEntrySeq != null && d.stageEntrySeq !== stageEntrySeq || d.stage != null && d.stage !== stage) return false
    const seq = decisionSeq(d.decisionId)
    return seq != null ? seq > stageEntrySeq : stageEntrySeq === (journal.find((e) => e.type === "task-opened")?.seq ?? 0) && d.stageEntrySeq == null
  })
  const decision = current.filter(isRework).at(-1)
  if (!decision) return null
  const excluded = new Set([...supersededKeys(journal), ...abortedKeys(journal)])
  const matches = journal.filter((e) => e.type === "dispatched" && e.detail?.causeDecisionId === decision.decisionId && !excluded.has(e.detail?.key))
  if (matches.length === 0) return { decision, bound: null, boundEntries: [], current, decisionSeq }
  const last = matches.at(-1)
  const lastWave = last.detail.waveId ?? waveIdOf(journal, last.detail.key)
  const boundEntries = matches.filter((e) => (e.detail.waveId ?? waveIdOf(journal, e.detail.key)) === lastWave)
  return { decision, bound: last, boundEntries, current, decisionSeq }
}

// F5 消费规则 3：每包指纹的用途 = 僵局检测（不参与完成判定）——
// report=delivered 且该包 writable 非空、该包指纹较决定时未变 → 该包实际未修（僵局）。
// 指纹公式与 gate 判定/cmdDecide 落盘同一纯函数（R2）。
function stalematePackages({ decision, bound, artifacts, stageId, packages }) {
  if (!decision.artifactFingerprint || !bound) return []
  const items = (artifacts?.items ?? []).filter((i) => i.stage === stageId)
  const current = artifactFingerprints(items, state2Packages(packages))
  const writableOf = (id) => {
    if (Array.isArray(packages) && packages.length) {
      return (packages.find((p) => p.id === id)?.writable ?? []).map(String)
    }
    // 单 owner：绑定波的可写集（writable 为空 = 纯回应派单 → 报告 delivered 即完成，不判僵局）
    return (bound.detail?.writable ?? []).map((w) => w?.path ?? String(w)).filter(Boolean)
  }
  const pkgIds = Array.isArray(packages) && packages.length ? packages.map((p) => p.id) : [null]
  const out = []
  for (const id of pkgIds) {
    const key = String(id)
    if (current[key] === undefined || current[key] !== decision.artifactFingerprint[key]) continue
    if (writableOf(id).length > 0) out.push(id)
  }
  return out
}

// 新旧确认卡在呈现处区分。校验冻结投影，不从旧 Markdown 或当前规则逆向推算事实。
export const isConfirmationKind = (kind) => ["intent", "artifact-refresh", "package-recovery", "package-edit"].includes(kind)
export const hasConfirmationFacts = (detail) => Object.hasOwn(detail, "factsVersion") || Object.hasOwn(detail, "facts")
const isSha256 = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
const optionsValid = (choices) => Array.isArray(choices) && choices.length > 0 && choices.every((c) => Number.isSafeInteger(c?.n) && c.n > 0 && typeof c.label === "string" && c.label.trim()) && new Set(choices.map((c) => c.n)).size === choices.length && new Set(choices.map((c) => c.label)).size === choices.length

export function refreshFingerprint(detail) {
  const refresh = detail.refresh
  return digestValue({ stage: refresh.stage, package: detail.package ?? null, files: refresh.files, reason: refresh.reason,
    previousReportId: refresh.previousReportId ?? null, previousVer: refresh.previousVer ?? null, planDigest: refresh.planDigest ?? null, intakeConfirmedAtIssue: refresh.intakeConfirmedAtIssue })
}

// 原始签发依据能独立核验，才可作废损坏投影后重签；不能用新事实冒充相同 ID 的旧展示。
function rawConfirmationValid(detail, kind) {
  if(["keyseal/1","lease/1"].includes(detail.protocol)&&["artifact-refresh","package-recovery","package-edit"].includes(kind))return recordObject(detail.resourceBinding)&&Array.isArray(detail.resourceBinding.reads)&&Array.isArray(detail.resourceBinding.writes)&&(kind==="artifact-refresh"?recordObject(detail.refresh)&&Array.isArray(detail.refresh.files)&&Array.isArray(detail.refresh.previousFiles):recordObject(detail.recovery)&&recordObject(detail.recovery.delta))
  if (kind === "intent") return recordObject(detail.intakeSnapshot) && isSha256(detail.intakeFingerprint) && digestValue(detail.intakeSnapshot) === detail.intakeFingerprint && recordObject(detail.binding) && sameValue(detail.binding.recoveryAuthorization ?? null, detail.recoveryAuthorization ?? null)
  if (kind === "artifact-refresh") {
    const r = detail.refresh
    return recordObject(r) && Array.isArray(r.files) && r.files.length > 0 && r.files.every((f) => typeof f?.path === "string" && isSha256(f.digest)) && Array.isArray(r.previousFiles) &&
      r.previousFiles.every((f) => typeof f?.path === "string" && (f.digest === null || isSha256(f.digest))) && typeof r.reason === "string" && recordObject(r.intakeConfirmedAtIssue) && digestValue(r.intakeConfirmedAtIssue.snapshot) === r.intakeConfirmedAtIssue.fingerprint && r.fingerprint === refreshFingerprint(detail)
  }
  if (kind === "package-recovery") {
    const r = detail.recovery
    return recordObject(r) && typeof r.dispatchKey === "string" && Number.isSafeInteger(r.reportVersion) && r.reportVersion > 0 && ["retry", "remove"].includes(r.action) && typeof r.reason === "string" && typeof r.blockedSummary === "string" &&
      Object.hasOwn(r, "currentPlan") && digestValue(r.currentPlan) === r.currentPlanDigest && (!r.plan ? r.planDigest === null : Array.isArray(r.plan) && digestValue(r.plan) === r.planDigest)
  }
  return false
}

function factsShapeValid(detail, kind) {
  const f = detail.facts
  if (!recordObject(f) || typeof f.title !== "string" || !f.title || typeof f.stage !== "string" || !f.stage ||
      !optionsValid(detail.choices) || !detail.choices.every((c) => typeof c.desc === "string" && typeof c.grant === "string")) return false
  const packagesValid = (rows, packages) => Array.isArray(rows) && rows.length === packages.length && rows.every((r, i) => r?.id === packages[i].id && Object.hasOwn(r, "model") && typeof r.effort === "string" && Array.isArray(r.writable) && r.writable.length === packages[i].writable.length && sameValue(r.done, packages[i].done) && sameValue(r.dependsOn, packages[i].dependsOn ?? []))
  if (kind === "intent") {
    const { intent, packages } = detail.intakeSnapshot
    const c = f.contract
    return recordObject(c) && ([2,3].includes(detail.factsVersion) ? validIntentSemantics(intent, 1,detail.intakeVersion) && sameValue(c.waivers, intent.waivers) && sameValue(c.scope?.notes, intent.scope.notes) : !Object.hasOwn(c, "waivers")) && c.objective === intent.objective && c.rawRequirement === intent.rawRequirement && sameValue(c.constraints, intent.constraints) && sameValue(c.exclusions, intent.exclusions) && sameValue(c.acceptance, intent.acceptance) &&
      recordObject(c.scope) && Array.isArray(c.scope.outputs) && (!detail.intakeSnapshot.scope?.stageOutputs || Array.isArray(c.scope.stageOutputs) && c.scope.stageOutputs.length === Object.keys(detail.intakeSnapshot.scope.stageOutputs).length) && Array.isArray(c.scope.notes) && Array.isArray(c.roles) && sameValue(c.roles.map(r=>detail.intakeVersion>=3?r.roleId:r.role),detail.intakeVersion>=3?ROLE_KEYS:["主责", "独立评审", "技术裁决"]) &&
      packagesValid(c.packages, packages) && (packages.length > 0 || Array.isArray(c.singleOwner?.writable)) && (detail.factsVersion!==3||sameValue(c.successors??[],intent.successors??[])&&sameValue(c.routeRequests??[],intent.routeRequests??[])&&sameValue(c.scope?.outputKinds,detail.intakeSnapshot.scope.outputs)&&!Object.hasOwn(f,"authority")&&!Object.hasOwn(f,"missing")) && Array.isArray(f.gaps) && Array.isArray(f.answeredGaps) && f.gaps.length + f.answeredGaps.length === intent.gaps.length && (detail.factsVersion===3||Array.isArray(f.missing)) &&
      (!f.diff || Array.isArray(f.diff.changes) && f.diff.unchangedFolded === true)
  }
  if(["keyseal/1","lease/1"].includes(detail.protocol)&&["artifact-refresh","package-recovery","package-edit"].includes(kind))return sameValue(f.resourceBinding,detail.resourceBinding)&&sameValue(f.effect,kind==="artifact-refresh"?detail.refresh:detail.recovery)
  if (kind === "artifact-refresh") {
    const r = detail.refresh
    const old = new Map(r.previousFiles.map((f) => [f.path, f.digest])), current = new Map(r.files.map((f) => [f.path, f.digest]))
    return f.target === (detail.package ?? "未拆包") && f.reason === r.reason && typeof f.effect === "string" && Array.isArray(f.files) && f.files.length === new Set([...old.keys(), ...current.keys()]).size && new Set(f.files.map((f) => f.path)).size === f.files.length && f.files.every((f) => (old.has(f.path) || current.has(f.path)) && f.beforeSha256 === (old.get(f.path) ?? null) && f.afterSha256 === (current.get(f.path) ?? null) && f.change === (!old.has(f.path) ? "新增" : !current.has(f.path) ? "移出" : "保留")) && (r.intakeConfirmedAtIssue.mode !== "legacy-range" || Array.isArray(f.approvedWritable))
  }
  if (kind === "package-recovery") {
    const r = detail.recovery
    return f.target === (detail.package ?? "未拆包") && f.reason === r.reason && f.blockedReport?.version === r.reportVersion && f.blockedReport?.summary === r.blockedSummary && f.action === (r.action === "retry" ? "重试" : "移出计划") && typeof f.effect?.target === "string" && typeof f.effect?.plan === "string" && Array.isArray(f.planChanges) && (!r.plan || packagesValid(f.candidatePlan, r.plan))
  }
  return false
}

export function confirmationProblem(detail) {
  const kind = cardKindOf(detail)
  if (!isConfirmationKind(kind) && !hasConfirmationFacts(detail)) return null
  if (!hasConfirmationFacts(detail)) {
    if (kind === "intent" && newSemantics(detail.intakeSnapshot?.intent)) return { code: "FACTS_VERSION_UNSUPPORTED", message: "新语义意图卡缺事实版本，不降级为旧卡。" }
    if (typeof detail.reason === "string" && detail.reason.trim() && optionsValid(detail.choices) && (!detail.template || detail.template.version === 1)) return null
    return { code: "LEGACY_CARD_INCOMPLETE", message: "历史卡缺少可核验的原正文或选项；请从原签发入口重新准备，不答复此卡。", replaceable: true }
  }
  const expectedVersion = detail.protocol==="lease/1"||detail.intakeVersion===4?3:kind === "intent" && newSemantics(detail.intakeSnapshot?.intent) ? 2 : 1
  if (detail.factsVersion !== expectedVersion || kind === "intent" && !validIntentSemantics(detail.intakeSnapshot?.intent, expectedVersion >= 2 ? 1 : undefined,detail.intakeVersion)) return { code: "FACTS_VERSION_UNSUPPORTED", message: "确认卡事实版本不受支持或与任务语义不一致；核对原始记录，不降级答复。" }
  let rawValid = false, projectionValid = false
  try { rawValid = rawConfirmationValid(detail, kind) && optionsValid(detail.choices) && detail.bindingDigest === digestValue(originalConfirmationFacts(detail)) } catch { /* 损坏输入不能抛出未分类异常 */ }
  if (!rawValid) return { code: "CARD_BINDING_CORRUPT", message: "确认卡原始签发依据或选项不可核验，请保留记录并核对恢复；不能批准或猜测重签。" }
  try { projectionValid = factsShapeValid(detail, kind) && detail.projectionDigest === digestValue(detail.facts) } catch { /* 允许在原入口重做已知版本的损坏投影 */ }
  if (!projectionValid) return { code: "STALE_FACTS", message: "冻结的确认事实已损坏；保留原记录，从原签发入口核验并重签新卡后再答复。", replaceable: true }
  return null
}

// 分别核验原签发事实（含原选项）与投影的完整性，才能区分可重做的投影坏件和必须停下核对的原记录。
// 两项摘要仅保存在签发日志，不改变已有业务指纹或添加外部授权接口。
function originalConfirmationFacts(detail) {
  const { factsVersion, facts, projectionDigest, bindingDigest, ...original } = detail
  return original
}

export function freezeConfirmationFacts(detail, facts) {
  Object.assign(detail, { factsVersion: detail.protocol==="lease/1"||detail.intakeVersion===4?3:cardKindOf(detail) === "intent" && newSemantics(detail.intakeSnapshot?.intent) ? 2 : 1, facts, bindingDigest: digestValue(originalConfirmationFacts(detail)), projectionDigest: digestValue(facts) })
  if (confirmationProblem(detail)) throw Object.assign(new Error("确认卡投影与原始签发事实不一致，未签发。"), { code: "STATE_CORRUPT" })
}

function authorizationReference(auth) {
  if (!auth) return null
  const { mode, seq, decisionId, fingerprint } = auth
  return { mode, ...(seq != null ? { seq } : {}), ...(decisionId != null ? { decisionId } : {}), fingerprint }
}

function confirmationCardOf(detail, kind, seq) {
  const problem = confirmationProblem(detail)
  const route = { decisionId: detail.decisionId, kind, ...(detail.stage != null ? { stage: detail.stage } : {}), ...(seq != null ? { seq } : {}) }
  if (problem) return { ...route, ...(hasConfirmationFacts(detail) ? { factsVersion: detail.factsVersion } : {}), readiness: "暂不能确认", stale: true, blockers: [{ code: problem.code, message: problem.message }] }
  const binding = detail.resourceBinding??(kind === "intent" ? detail.binding : kind === "artifact-refresh"
    ? { refresh: { fingerprint: detail.refresh.fingerprint, previousReportId: detail.refresh.previousReportId ?? null, previousVer: detail.refresh.previousVer ?? null, planDigest: detail.refresh.planDigest ?? null, intakeConfirmedAtIssue: authorizationReference(detail.refresh.intakeConfirmedAtIssue) } }
    : { blockedRef: detail.recovery.dispatchKey + "#v" + detail.recovery.reportVersion, currentPlanDigest: detail.recovery.currentPlanDigest, planDigest: detail.recovery.planDigest, intakeConfirmedAtIssue: authorizationReference(detail.recovery.intakeConfirmedAtIssue) })
  return { ...route, factsVersion: detail.factsVersion, facts: detail.facts, choices: detail.choices, ...(kind === "intent" ? { intakeFingerprint: detail.intakeFingerprint } : {}), binding, readiness: "待核验", blockers: [] }
}

// —— §6.2.2 多卡投影（derive/run/dispatch-plan/decide 共用同一纯投影）——
// 从 decision-issued 减去该 ID 的 decided 事实，派生当前所有结构有效的待决卡；
// 按签发 seq 稳定排序仅用于展示，不赋予第 0 张审批优先权。
// 同一 ID 多条正文（异常账本）取最后一条并列 duplicateIssued 提示，不静默靠顺序猜。
// 机器输出格式（§6.2.2 pendingDecisions 列表项）：decisionId/kind/question/choices + 绑定摘要
export const cardOf = (c) => (hasConfirmationFacts(c.detail) || isConfirmationKind(c.kind ?? cardKindOf(c.detail)) && confirmationProblem(c.detail))
  ? confirmationCardOf(c.detail, c.kind ?? cardKindOf(c.detail), c.seq)
  : ({
  decisionId: c.detail.decisionId,
  kind: c.kind ?? cardKindOf(c.detail),
  gateId: c.detail.gateId ?? null,
  question: c.detail.reason ?? "",
  ...(c.detail.template ? { template: c.detail.template } : {}),
  ...(c.detail.intake ? { intake: c.detail.intake } : {}),
  ...(c.detail.intakeFingerprint ? { intakeFingerprint: c.detail.intakeFingerprint } : {}),
  choices: c.detail.choices ?? [],
  ...(c.detail.stage != null ? { stage: c.detail.stage } : {}),
  ...(c.detail.package != null ? { package: c.detail.package } : {}),
  ...(c.detail.recovery ? { blockedRef: (c.detail.recovery.dispatchKey ?? "") + "#v" + (c.detail.recovery.reportVersion ?? 1), recovery: c.detail.recovery } : {}),
  ...(c.detail.roundLimit ? { roundLimit: c.detail.roundLimit } : {}),
  ...(c.detail.expertWait?{expertWait:c.detail.expertWait}:{}),
  ...(c.detail.sealClaims?{sealClaims:c.detail.sealClaims,defaultSigner:c.detail.defaultSigner,signers:c.detail.signers}:{}),
  ...(c.detail.routeSelection?{routeSelection:c.detail.routeSelection,replaces:c.detail.replaces}:{}),
  ...(c.detail.refresh ? { refresh: c.detail.refresh, proposed: { files: c.detail.refresh.files ?? [], ...(c.detail.refresh.added ? { added: c.detail.refresh.added } : {}), ...(c.detail.refresh.removed ? { removed: c.detail.refresh.removed } : {}) } } : {}),
  binding: { ...(c.detail.fingerprints ? { fingerprints: c.detail.fingerprints } : {}), ...(c.detail.intakeFingerprint ? { intakeFingerprint: c.detail.intakeFingerprint } : {}), ...(c.detail.refresh ? { refresh: c.detail.refresh } : {}), ...(c.detail.recovery ? { recovery: c.detail.recovery } : {}) },
  readiness: "待核验",
  blockers: [],
  seq: c.seq,
})

// 卡类型判定（展示与 decide 分支路由共用；旧卡无显式 kind 按字段推断）
function cardKindOf(detail) {
  if (detail.kind) return detail.kind
  if (detail.migrate) return "migrate"
  if (detail.requiresFreshSession) return "model-change"
  if (detail.gateId === INTAKE_GATE) return "intent"
  if (Array.isArray(detail.reworkStalemate)) return "stalemate"
  if (detail.reworkBlocked) return "rework-blocked"
  if (detail.gateId) return "human-gate"
  return "converge"
}

// 返回 {open, duplicateIssued}：open = [{seq, detail, kind}] 按签发 seq 升序；duplicateIssued =
// 存在多条不同正文的 decisionId（账本损坏信号：同 ID 重复签发，不能靠顺序猜）。
export function duplicateIssuedIds(journal = []) {
  const seen = new Map()
  const dup = []
  for (const e of journal) {
    if (e.type !== "decision-issued" || !e.detail?.decisionId) continue
    const prev = seen.get(e.detail.decisionId)
    if (prev !== undefined && prev !== e.detail) dup.push(e.detail.decisionId)
    else if (prev === undefined) seen.set(e.detail.decisionId, e.detail)
  }
  return [...new Set(dup)]
}
export function pendingDecisionsOf({ journal = [] }) {
  const settledDecisions = new Set(journal.filter((e) => e.type === "decided").map((e) => e.detail?.decisionId).filter(Boolean))
  const seen = new Map()
  const duplicateIssued = []
  for (const e of journal) {
    if (e.type !== "decision-issued" || !e.detail?.decisionId) continue
    if (seen.has(e.detail.decisionId)) duplicateIssued.push(e.detail.decisionId)
    seen.set(e.detail.decisionId, e.detail)
  }
  const openCards = []
  journal.forEach((e, index) => {
    if (e.type !== "decision-issued" || !e.detail?.decisionId) return
    if (settledDecisions.has(e.detail.decisionId)) return
    if (seen.get(e.detail.decisionId) !== e.detail) return
    openCards.push({ seq: e.seq ?? index + 1, detail: e.detail, kind: cardKindOf(e.detail) })
  })
  openCards.sort((a, b) => a.seq - b.seq)
  return { open: openCards, duplicateIssued: [...new Set(duplicateIssued)] }
}

export function deriveTask(task){
  const state=deriveStageState(task)
  if(!leaseFormat(task.journal)||state.next.contractUnconfirmed||state.status!=='working')return state
  if(state.next.kind==='dispatch'&&state.next.wave?.role==='owner'){
    const problem=(state.next.wave.owners??[{}]).map(o=>ownerScopeForDispatch(task,o)).find(s=>s.problem)
    if(problem)return {...state,status:'blocked',next:{kind:'prepare-plan',reason:problem.problem}}
  }
  return state
}

function deriveStageState(task) {
  const { scope, artifacts, reports, decisions, journal, workflow, policy, packages = null, artifactVerification = null } = task
  const execution = executionContractOf(task)
  const intent = execution.snapshot?.intent ?? authorizedEffectiveIntent(task)
  const completedEvent = journal.find((e) => e.type === "task-completed")
  if (completedEvent) {
    return { stage: completedEvent.detail.stage, status: "completed", wave: { kind: "done" }, gate: null, next: { kind: "none" } }
  }

  const stageId = currentStageOf(journal, scope)
  const stageEntrySeq = stageEntrySeqOf(journal)
  const stageDef = workflow.stages.find((s) => s.id === stageId)
  if (!stageDef) {
    return { stage: stageId, status: "blocked", wave: null, gate: null, next: { kind: "blocked", reason: `scope.entry ${stageId} 不在 workflow 定义中` } }
  }
  const sp = scenePolicy(policy, stageDef.teamScene, { intent, stageId, stageDef })
  const projection=leaseFormat(task.journal)?stageProjection({...task,intent}):null
  const failurePlan=projection?planFailureActions(task,projection):null
  const stageReports = projection?.reports??reports.filter((r) => r.stage === stageId).sort(reportOrderComparator(journal))
  // B（返工终版 §二·B）+ §6.2.2 多卡：所有未决决定卡统一静止——意图确认/换模型/人工门/
  // migrate/刷新/包恢复卡任一未决时任务静止（不推进、不派发）。
  // 单卡时保留旧 next.pending 兼容字段；多卡时省略单卡别名、返回 needsDecisionId:true，
  // 不把第一张当主卡。migrate 冲突卡优先级保持最高（F9）。
  const { open, duplicateIssued } = pendingDecisionsOf({ journal })
  const staleIds = new Set(staleExecutionCards(task, execution).map((c) => c.detail.decisionId))
  const openCards = open.filter((c) => !staleIds.has(c.detail.decisionId))
  // B9/§6.2.2-1：同 ID 不同正文（异常账本）→ 报告状态损坏并停止——不靠顺序猜测、不派发不推进；
  // 修复路径是人工核对 journal 的 decision-issued 事件后重签（安全取消也需先修复账本）。
  if (duplicateIssued.length > 0) {
    return {
      stage: stageId, status: "blocked", wave: null, gate: null,
      next: { kind: "blocked", reason: "决定卡账本损坏：decisionId " + duplicateIssued.join("、") + " 存在多条不同正文（重复签发）；实际卡片身份不可核验，不能靠签发顺序猜测答复。" },
    }
  }
  const pendingMigrate = openCards.find((c) => c.detail?.migrate)
  if (pendingMigrate && openCards.length === 1) {
    return { stage: stageId, status: "awaiting-user", wave: { kind: "converge-user", reason: pendingMigrate.detail.reason }, gate: null, next: { kind: "await-decision", reason: pendingMigrate.detail.reason, pending: pendingMigrate.detail, migratePending: true, ...(openCards.length > 1 || duplicateIssued.length ? { pendingDecisions: openCards.map(cardOf), needsDecisionId: true } : {}) } }
  }
  if (openCards.length > 0) {
    const only = openCards.length === 1 ? openCards[0].detail : null
    const d = openCards[0].detail
    // 渲染层透传全列表（机器消费 pendingDecisions；单卡别名 pending 仅一张时保留）
    return {
      stage: stageId,
      status: "awaiting-user",
      wave: { kind: "converge-user", reason: d.reason },
      gate: null,
      next: {
        kind: "await-decision",
        reason: d.reason,
        pendingDecisions: openCards.map(cardOf),
        needsDecisionId: openCards.length > 1,
        ...(duplicateIssued.length ? { duplicateIssued } : {}),
        ...(only ? { pending: only } : {}),
        ...(d.gateId ? { gateId: d.gateId } : {}),
        ...(Array.isArray(d.reworkStalemate) ? { reworkStalemate: d.reworkStalemate } : {}),
        ...(d.reworkBlocked ? { reworkBlocked: true } : {}),
      },
    }
  }
  if(projection&&execution.contractReady&&!inflightBatch({journal,reports})&&projection.inputs.some(ref=>!projection.evidence.valid(ref))){
    const gate=gateCheck({workflow,policy,stageId,scope,intent,artifacts,reports:stageReports,decisions,journal,packages:state2Packages(packages),artifactVerification,executionFloor:execution.executionFloor,contractReady:true,projection,allReports:reports})
    return {stage:stageId,status:"blocked",wave:null,gate,next:{kind:"blocked",reason:"所用下层材料或确认已失效；先复原可信同版证据，或由 Human 确定合法重新取证方向。"}}
  }
  let wave = nextWave({ scenePolicy: sp, reports: stageReports, decisions, packages: state2Packages(packages), journal, stage: stageId, stageEntrySeq, executionFloor: execution.executionFloor,projection,failurePlan })
  // 新候选尚未生效时，只允许回原确认入口或恢复已冻结在途波，不能消费任何新组合结论。
  if (execution.contractReady === false && !inflightBatch({ journal, reports })) {
    return { stage: stageId, status: "working", wave, gate: null, next: { kind: "dispatch", wave, contractUnconfirmed: true } }
  }
  const binding = reworkBinding({ journal, decisions, stageEntrySeq, stage: stageId })
  const directedPending=[...(projection?.retakes.values()??[])].some(r=>r.purpose==='expert-evidence')
  const earlyRework = !directedPending&&execution.executionFloor != null && binding && execution.executionFloor > binding.decisionSeq(binding.decision.decisionId) && !wave.packageRecoveryRequired
  // 统一有效 blocked 投影（seq 因果，与 nextWave 同源）：F5 消费规则 2 与 produceBlocked 让位检查共用
  const blockedSet = effectiveBlockedSet({ journal, reports: stageReports, packages: state2Packages(packages) })

  // 定向取证的真实在途优先，不因另一个已核检查/依赖变化重签等待或发新的评审。
  if(directedPending){const inflight=inflightBatch({journal,reports});if(inflight)return {stage:stageId,status:'working',wave,gate:null,next:{kind:'wait-inflight',dispatchKey:inflight.open[0].key,waveId:inflight.waveId,wave}}}

  // converge-user（波次机仲裁，静止）；produceBlocked 标记 = blocked 静止卡（非 decision 卡，
  // 恢复通道是扩权重派而非 decide，CLI 据此免签发 decision-issued 并放行 plan 重拆）。
  // 让位检查（r4：覆盖**所有** converge-user 返回，含 maxRounds exhausted 轮次耗尽分支——该分支
  // 无 produceBlocked 标记，若不让位会先出「追加一轮/结束」卡、追加后又出 F5 reworkBlocked 卡，
  // 双重用户处理）：人工门 rework 绑定波在场、绑定波报告全在场（按报告身份 dispatchKey+最新 ver
  // 匹配）且存在"blocked 且仍在有效投影（blockedSet）"的包时，F5 消费规则 2 的 reworkBlocked
  // 仲裁卡（decision 语义）优先；让位后落入 gate 分支，exhausted 场景同样由消费规则 2 接管。
  // 其余 converge-user（无绑定或绑定波无有效 blocked 的普通轮次耗尽/escalate/produceBlocked 卡）不受影响。
  if (!earlyRework && ["converge-user", "round-limit"].includes(wave.kind)) {
    // Expert 定点返工命中 blocked 包时保留按包恢复入口，不能借旧 F5 仲裁卡整波重派绕过 §6.3。
    if (!wave.packageRecoveryRequired && binding && binding.boundEntries.length > 0) {
      const boundReports = binding.boundEntries.map((e) => stageReports.filter((r) => r.dispatchKey === e.detail.key).at(-1) ?? null)
      if (boundReports.every((r) => r != null) && boundReports.some((r) => r.payload?.outcome === "blocked" && blockedSet.has(r.package ?? null))) {
        wave = { kind: "gate" } // 让位：落入下方 gate 分支的 F5 处理（出 reworkBlocked 卡或 rework-rerun 续派）
      }
    }
    if (wave.kind === "round-limit" && inflightBatch({ journal, reports })) {
      wave = { kind: "respond", role: "owner", round: Math.max(...wave.owners.map((o) => o.round)), owners: wave.owners }
    } else if (["converge-user", "round-limit"].includes(wave.kind)) {
      return {
        stage: stageId, status: "awaiting-user", wave, gate: null,
        next: { kind: "await-decision", reason: wave.reason, ...(Array.isArray(wave.produceBlocked) ? { produceBlocked: wave.produceBlocked } : {}) },
      }
    }
  }

  // gate 分支（F5：人工门 rework 结构因果覆盖波；判定链不含派发，派发统一过守卫）
  if (wave.kind === "gate" || earlyRework) {
    const pkgIds = Array.isArray(packages) && packages.length ? packages.map((p) => p.id) : [null]
    // 覆盖波构造：轮次 = 投影轮 + 1（F2 唯一算法，derive 不再独立计数）
    const respondWave = (ownerIds, causeDecisionId, reworkAuthorizationId = causeDecisionId) => {
      const rounds = projectRounds({ journal, reports: stageReports })
      const owners = ownerIds.map((id) => ({ package: id, round: (rounds.get(id) ?? 0) + 1, continuation: true }))
      return { kind: "respond", role: "owner", round: Math.max(...owners.map((o) => o.round)), owners, causeDecisionId, reworkAuthorizationId }
    }
    if (binding&&!directedPending) {
      const boundReports = binding.boundEntries.map((e) => stageReports.filter((r) => r.dispatchKey === e.detail.key).at(-1) ?? null)
      const laterThan = (stance, anchorSeq, anchorAt) => {
        const seq = binding.decisionSeq(stance.decisionId)
        return seq != null && anchorSeq != null ? seq > anchorSeq : (stance.at ?? "") > (anchorAt ?? "")
      }
      const stanceOf = (grants) => binding.current.filter((d) => d.gateId === binding.decision.gateId && grants.includes(d.grant) &&
        (d.causeDecisionId == null || d.causeDecisionId === binding.decision.decisionId) &&
        laterThan(d, binding.decisionSeq(binding.decision.decisionId), binding.decision.at)).at(-1)
      if (binding.boundEntries.length === 0) {
        // 消费规则 1 前置：人工门 rework 后总是派 respond 覆盖波（无任何自动判定前置）；
        // 绑定波整波 retire（superseded）后同样回全包覆盖波（不按残留单条派发重派丢包）
        wave = respondWave(pkgIds, binding.decision.decisionId)
      } else if (!boundReports.every((r) => r != null)) {
        // 绑定波部分在途：复用该波身份落入统一守卫（wait-inflight），不重复派发
        const owner = { package: binding.bound.detail.package ?? null, round: binding.bound.detail.round ?? 1, continuation: true }
        wave = { kind: "respond", role: "owner", round: binding.bound.detail.round ?? 1, owners: [owner], causeDecisionId: binding.decision.decisionId }
      } else if (boundReports.some((r) => r.payload?.outcome === "blocked" && blockedSet.has(r.package ?? null))) {
        // 消费规则 2：blocked → converge-user 人工仲裁，不无限重派 respond。
        // 判定用统一有效 blocked 投影（blockedSet，seq 因果）：绑定波 blocked 报告的包在新派发/重拆
        // （扩权重派）或新交付后即不再有效——旧 blocked 报告不得在扩权恢复后二次触发 F5 仲裁。
        // 选项边界（F5 钉死，实证修正）：blocked 卡专用两选项「重派 respond（新绑定波）/ 结束任务」——
        // 不得沿用普通 converge-user 的「追加一轮」（extra-round 无派发路径，绑定波报告仍 blocked → 空转循环）。
        const stance = stanceOf(["rework-rerun"])
        const reason = "Owner 无法完成本次返工（blocked 交付），待用户仲裁"
        if (stance && laterThan(stance, binding.bound.seq, binding.bound.at)) {
          // 用户选择重派（决定晚于绑定波派发 = 未消费）：新 respond 波绑定同一 rework 决定、含绑定波整波包集
          wave = respondWave([...new Set(binding.boundEntries.map((e) => e.detail.package ?? null))], binding.decision.decisionId, stance.decisionId)
        } else {
          return { stage: stageId, status: "awaiting-user", wave: { kind: "converge-user", reason }, gate: null, next: { kind: "await-decision", reason, reworkBlocked: true, gateId: binding.decision.gateId, causeDecisionId: binding.decision.decisionId } }
        }
      } else {
        // 消费规则 3/4：僵局检测与多包混合（部分已改/部分未修 → 仲裁卡列未修包清单）
        const stale = stalematePackages({ decision: binding.decision, bound: binding.bound, artifacts, stageId, packages })
        const stance = stanceOf(["accept-as-is", "rework-unfixed"])
        if (stale.length && stance?.grant === "accept-as-is") {
          // 用户接受现状（决定须晚于当前 rework 决定，防旧 accept-as-is 吞掉第二次 rework 的僵局卡）
        } else if (stale.length && stance?.grant === "rework-unfixed" && laterThan(stance, binding.bound.seq, binding.bound.at)) {
          // 「仅重派未修包」（决定须属于当前 rework 且未消费）：新 respond 波绑定同一 rework 决定、只含未修包
          wave = respondWave(stale, binding.decision.decisionId, stance.decisionId)
        } else if (stale.length) {
          const names = stale.map((id) => id ?? "（单 owner）").join("、")
          const reason = `返工僵局：包 ${names} 的制品指纹较返工决定时未变（实际未修），待用户仲裁`
          return { stage: stageId, status: "awaiting-user", wave: { kind: "converge-user", reason }, gate: null, next: { kind: "await-decision", reason, reworkStalemate: stale, gateId: binding.decision.gateId, causeDecisionId: binding.decision.decisionId } }
        }
        // stale 空 → 返工完成 → 落入 gateCheck
      }
    }
    if (wave.kind === "gate") {
      const gate = gateCheck({ workflow, policy, stageId, scope, intent, artifacts, reports: stageReports, decisions, journal, packages: state2Packages(packages), artifactVerification, executionFloor: execution.executionFloor, contractReady: execution.contractReady,projection,allReports:reports })
      if (gate.passed) {
        const isCompletion = scope.completion?.mode === "through-stage"
          ? scope.completion.stage === stageId
          : (workflow.terminalStages ?? []).includes(stageId)
        return { stage: stageId, status: "working", wave, gate, next: isCompletion ? { kind: "complete" } : { kind: "advance" } }
      }
      const awaiting = gate.preHumanReady ? Boolean(gate.humanGate) : gate.blockers.some((b)=>b.route && b.awaitingUser) && gate.blockers.every(b=>b.route||b.humanSeal)
      return {
        stage: stageId,
        status: awaiting ? "awaiting-user" : "working",
        wave,
        gate,
        next: awaiting ? { kind: "await-decision" } : { kind: "dispatch", hint: gate.blockers.map((b) => b.recovery) },
      }
    }
    // wave 已被 rework 覆盖为 respond → 落入统一守卫
  }

  if (["converge-user", "round-limit"].includes(wave.kind)) return { stage: stageId, status: "awaiting-user", wave, gate: null, next: { kind: "await-decision", reason: wave.reason, ...(Array.isArray(wave.produceBlocked) ? { produceBlocked: wave.produceBlocked } : {}) } }

  // F1/F3 统一守卫：所有派发路径（produce/respond/review/verdict）统一经过 waveId 批次守卫——
  // 存在任何未 superseded 的未结波一律 wait-inflight（幂等语义钉死，属性匹配仅决定复用哪张在途卡）。
  if (["produce", "respond", "review", "verdict"].includes(wave.kind)) {
    const inflight = inflightBatch({ journal, reports })
    if (inflight) {
      return {
        stage: stageId,
        status: "working",
        wave,
        gate: null,
        next: { kind: "wait-inflight", dispatchKey: inflight.open[0].key, waveId: inflight.waveId, wave },
      }
    }
  }

  return { stage: stageId, status: "working", wave, gate: null, next: { kind: "dispatch", wave } }
}