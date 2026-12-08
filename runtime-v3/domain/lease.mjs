// 四个领域校验入口共用事实投影。锁、稳定读和宿主观察由调用方提供，不在这里另建授权账。
import { digestValue, digestBytes } from './digests.mjs'
import { leaseFormat, PROTOCOL, INTAKE_VERSION } from './task-format.mjs'
import { taskInstanceOf, packageLives } from './keyseal.mjs'
import { boundActor, nativeInvocation, invocation, reportAuthor } from './caller-context.mjs'
import { latestConfirmedIntake, executionContractOf, currentStageOf, stageEntrySeqOf, pendingDecisionsOf, deriveTask, inspectRoleReadiness } from '../derive.mjs'
import { stageWritable, intakeFieldChanges, validIntentSemantics, intakeSnapshot, canonicalModelRef, successorsOf } from './intent-contract.mjs'
import { validateSuccessors } from './successors.mjs'
import { validRange } from './owner-scope.mjs'
import { normalizeModelRef } from '../dsh-map.mjs'
import { ownerScopeForDispatch, materialScope, materialBaseline, baselineRef, decodeRange, materialSelectionProblem } from './owner-scope.mjs'
import { writableIncludes, writablePathsOverlap, normalizeProjectPath } from './writable.mjs'
import { inflightBatch, supersededKeys, abortedKeys, currentObservationDispatch, ownerResponseFacts, ownerResponseCompletion, deliverBaselines } from '../waves.mjs'
import { contractRequirements, frozenCheckCatalog, stageProjection, evidenceIndex, reviewRequirements } from './evidence.mjs'
import { writerLock } from './writer-lock.mjs'
import { resolveIssuedChoice, choiceSelection } from './decision-choice.mjs'

const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
const fail=(code,message)=>Object.assign(new Error(message),{code,effect:'not-applied'})
const stage=view=>currentStageOf(view.journal,view.scope)
const entry=view=>stageEntrySeqOf(view.journal)
const text=x=>typeof x==='string'&&Boolean(x.trim())
const reportRef=r=>r&&{reportId:r.reportId,ver:r.ver??1}
export const LEASE_EFFECTS=Object.freeze(['publishMaterial','recordRecheck','review'])
export const APPROVAL_SOURCES=Object.freeze(['humanChoice','callerReported','delegatedChoice'])
export const VERDICTS=Object.freeze(['accept','rework','choose-option','need-more-evidence','escalate-to-user'])
export const verdictOf=report=>typeof report?.payload?.verdict==='string'?report.payload.verdict:report?.payload?.verdict?.outcome

export function effectiveContractOf(view){
  const base=latestConfirmedIntake(view)
  if(!base?.snapshot)return null
  const {snapshot:s}=base,stageEntrySeq=entry(view),lives=packageLives(view.journal,stageEntrySeq)
  return {taskInstance:taskInstanceOf(view),stageEntrySeq,revisionSeq:base.seq,approvedBy:base.decisionId?{decisionId:base.decisionId,seq:base.seq}:{seq:base.seq},
    ...s.intent,scope:s.scope,roles:s.roles,stageWritable:stageWritable(s,view.scope.entry,stage(view))??null,
    packages:s.packages.map(p=>({ ...p,lifeSeq:lives.get(p.id)?.life,definitionSeq:lives.get(p.id)?.version })),
    successors:successorsOf(s.intent),snapshot:s}
}

function requireLead(view){
  if(nativeInvocation()&&boundActor(view)?.role!=='Lead')throw fail('AUTH_ACTOR_INVALID','当前会话不是本任务原 Lead。')
}
function requireActive(view){if(!leaseFormat(view.journal))throw fail('TASK_HISTORY_ONLY','历史任务不可执行。')}
function approvalFor(view,candidate,approval){
  if(!approval)return null
  if(approval.kind==='callerReported'){
    if(!text(approval.quote)||!same(approval.candidate,candidate))throw fail('CONTRACT_UNCONFIRMED','用户原话只绑定本次完整候选。')
    return approval
  }
  if(approval.kind==='humanChoice'){
    const issued=view.journal.find(e=>e.type==='decision-issued'&&e.detail.decisionId===approval.selection?.decisionId)
    if(!issued||view.journal.some(e=>e.type==='decided'&&e.detail.decisionId===issued.detail.decisionId))throw fail('DECISION_STALE','原卡不存在或已结清。')
    const picked=issued.detail.choices.find(c=>same(choiceSelection(issued.detail,c),approval.selection))
    if(!picked||!same(approval.candidate,candidate)||issued.detail.intakeSnapshot&&!same(issued.detail.intakeSnapshot,candidate))throw fail('DECISION_STALE','原选择或冻结候选不一致。')
    return approval
  }
  throw fail('AUTH_ACTOR_INVALID','受托签封不能授权合同或恢复。')
}
// 机械准备判据同时服务原卡和完整原话；传入实际准备候选，不使用早期的已准角色快照。
export function inspectContractReadiness(view,candidate){
  const missing=[],add=(code,message,details={})=>missing.push({code,message,...details})
  if(!candidate?.intent?.rawRequirement?.trim())add('INTAKE_RAW_REQUIRED','缺完整用户原始需求。')
  if((candidate.intent.gaps??[]).some(g=>!text(g.answer)))add('INTAKE_GAPS_OPEN','存在未答问题。')
  const proposed={...view,intent:candidate.intent,packages:candidate.packages,scope:{...view.scope,...candidate.scope,firstWritable:candidate.firstWritable,writableByStage:candidate.writableByStage}}
  const roles=inspectRoleReadiness(proposed,{roles:candidate.roles,purpose:'intake'})
  if(!roles.ready)add(roles.code,'必要模型尚未解析：'+roles.missingRoles.join('、'),{missingRoles:roles.missingRoles})
  if(candidate.packages.length){
    for(const p of candidate.packages){
      if(!text(p.id)||!validRange(p.writable)||!p.done?.length||!Array.isArray(p.dependsOn))add('DISPATCH_INPUT_REQUIRED','包实际范围或完成标准不完整：'+p.id)
      try{normalizeModelRef(p.model,'包 '+p.id)}catch{add('INTAKE_ROLES_UNRESOLVED','包模型未解析：'+p.id)}
    }
  }else if(!validRange(stageWritable(candidate,view.scope.entry,stage(view))))add('DISPATCH_INPUT_REQUIRED','单 Owner 尚未准备实际阶段写界（明确无文件也须登记）。')
  validateSuccessors(proposed,candidate,{legacy:candidate.intent.successors===undefined})
  return {ready:missing.length===0,missing,reason:missing.map(m=>m.message).join('；')}
}

// 本次实际正常化候选（不是可配置动作/资源表达式）；没有人授时只准备。
export function checkContractChange(view,candidate,approval=null,{affected=null,special=false}={}){
  requireActive(view);requireLead(view)
  if(!candidate||typeof candidate!=='object')throw fail('USAGE','需要实际规范化候选。')
  const base=effectiveContractOf(view),source=approvalFor(view,candidate,approval)
  if(!special){
    const open=pendingDecisionsOf(view).open.filter(c=>c.detail.decisionId!==source?.selection?.decisionId)
    if(source?.kind==='callerReported'&&open.some(c=>!['intent'].includes(c.detail.kind)))throw fail('DECISION_STALE','存在尚待答的相关方向；不能以另一段原话替代原卡。')
    if(!validIntentSemantics(candidate.intent,1,INTAKE_VERSION)||!Array.isArray(candidate.packages)||!candidate.roles||!candidate.scope)throw fail('USAGE','合同候选不完整。')
    const actual=intakeSnapshot({task:view,roles:view.registry?.roles??candidate.roles,packages:view.packages})
    if(!same(candidate,actual))throw fail('DECISION_STALE','候选不是当前实际准备的完整合同。')
    const readiness=inspectContractReadiness(view,candidate)
    if(!readiness.ready)return {status:'prepare',candidate,reason:readiness.reason,missing:readiness.missing}
  }
  const difference=special?candidate:intakeFieldChanges(base?.snapshot??null,candidate)
  if(!source)return {status:'prepare',candidate,difference}
  if(!special&&source.kind==='callerReported'&&base&&same(base.snapshot,candidate)&&executionContractOf(view).contractReady)return {status:'allow',candidate,difference,approval:source,beforeRevision:base.revisionSeq,idempotent:true}
  if(affected!==null&&writerLock(view,affected).required)throw fail('WRITER_SAFETY_UNKNOWN','受影响范围仍有未结或未停止的旧写者。')
  return {status:'allow',candidate,difference,approval:source,beforeRevision:base?.revisionSeq??null,
    ...(!special&&source.kind==='callerReported'?{event:{type:'contract-confirmed',detail:{snapshot:candidate,fingerprint:digestValue(candidate),beforeFingerprint:base?digestValue(base.snapshot):null,approval:{kind:'callerReported',quote:source.quote,candidateDigest:digestValue(candidate)}}}}:{})}
}

// 派单前确定 E/W/B；这里冻结的引用只用于本次业务，绝不产生可派生的权利。
export function checkDispatchLease(view,readyWave,delivery){
  requireActive(view);requireLead(view)
  const contract=effectiveContractOf(view),execution=executionContractOf(view)
  if(!contract||!execution.contractReady)throw fail('INTAKE_UNCONFIRMED','当前合同未获准。')
  const d=delivery,owner=d?.role==='owner',pkg=d?.package??null,stageEntrySeq=entry(view)
  const life=owner?packageLives(view.journal,stageEntrySeq).get(pkg):null
  if(!d||!text(d.key)||view.journal.some(e=>e.type==='dispatched'&&e.detail.key===d.key)||d.stage!==stage(view)||!['owner','challenger','expert'].includes(d.role)||owner&&!life||!Number.isSafeInteger(d.round)||d.round<1)throw fail('AUTH_RESOURCE_INVALID','派单身份、阶段、角色或包实例不合法。')
  if(!readyWave||(readyWave.role!==d.role||owner&&!(readyWave.owners??[{package:null,round:readyWave.round}]).some(x=>(x.package??null)===pkg&&x.round===d.round)||!owner&&readyWave.round!==d.round))throw fail('DISPATCH_NOT_READY','投递目标不是该就绪波。')
  const effect=d.effect??(owner?'publishMaterial':'review')
  if(!LEASE_EFFECTS.includes(effect)||owner===(effect==='review'))throw fail('AUTH_RESOURCE_INVALID','派单角色与报告效果不匹配。')
  const selection=owner?ownerScopeForDispatch(view,{...d,effect}):{writeNow:[]}
  const W=d.writable??d.writeNow??[]
  if(selection.problem||!Array.isArray(W)||!writableIncludes(selection.writeNow,W)||!owner&&W.length||effect==='recordRecheck'&&W.length)throw fail('DISPATCH_INPUT_REQUIRED',selection.problem??'实际写界超出获准本轮范围。')
  const inflight=inflightBatch(view)
  if(inflight&&inflight.waveId!==d.waveId)throw fail('DISPATCH_NOT_READY','另一实际波仍在途。')
  if(owner&&writerLock(view,W).required)throw fail('WRITER_SAFETY_UNKNOWN','存在重叠的在途或未核停写旧写者。')
  const sameWave=view.journal.filter(e=>e.type==='dispatched'&&e.detail.waveId===d.waveId)
  if(sameWave.some(e=>e.detail.role!=='owner'||!owner||e.detail.package===pkg||(e.detail.writable??[]).some(a=>W.some(b=>writablePathsOverlap(a.path,b.path)))))throw fail('DISPATCH_NOT_READY','同波角色、包或写界冲突。')
  const base=owner?materialBaseline(view,pkg):null,baseVersion=baselineRef(base)
  const {keepRefs,allowedRemoveRefs}=owner?materialScope(view,{...d,package:pkg,packageLife:life.life,baseVersion,writable:W,effect}):{keepRefs:[],allowedRemoveRefs:[]}
  // 重新核对冻结正文所用的同一投影；不接受投递器另行声明保留/移出或改指前版。
  if(d.baseVersion!==undefined&&!same(d.baseVersion,baseVersion)||d.keepRefs!==undefined&&!same(d.keepRefs,keepRefs)||d.allowedRemoveRefs!==undefined&&!same(d.allowedRemoveRefs,allowedRemoveRefs))throw fail('CONTRACT_UNCONFIRMED','投递保留/移出引用或前版不是实际获准 B。')
  const requires=d.requires??[],checkRequires=owner?contractRequirements(view,[pkg]):[]
  const checkCatalog=owner?(d.checkCatalog??frozenCheckCatalog(view,{...d,package:pkg})):[]
  const deliveryRef=d.deliveryRef??{digest:d.promptDigest??(text(d.prompt)?digestBytes(Buffer.from(d.prompt)):null)}
  if(!deliveryRef.digest||typeof d.prompt==='string'&&digestBytes(Buffer.from(d.prompt))!==deliveryRef.digest)throw fail('DISPATCH_NOT_READY','正式派单缺唯一可核验冻结正文。')
  const modelRef=d.modelRef??(owner?contract.packages.find(p=>p.id===pkg)?.model:null)??contract.roles[d.role]
  return {key:d.key,taskInstance:contract.taskInstance,stageEntrySeq,packageId:pkg,packageLife:life?.life??null,round:d.round,role:d.role,effect,
    contractRefs:checkRequires,writeNow:W,baseVersion,keepRefs,allowedRemoveRefs,requires,checkCatalog,
    failureOptions:d.failureOptions??[],checkScopeOptions:d.checkScopeOptions??[],reviewBaseline:d.reviewBaseline??[],feedbackRefs:d.feedbackRefs??[],
    ...(d.recheck?{recheck:d.recheck}:{}),...(d.retakeFor?{retakeFor:d.retakeFor,evidence:d.evidence??null}:{}),...(d.repairFor?{repairFor:d.repairFor}:{}),...(d.causeDecisionId?{causeDecisionId:d.causeDecisionId}:{}),
    modelRef,continuationTarget:d.expectedAgentId??d.deterministicTargetId??null,originSurface:d.originSurface??'Terminal',deliveryRef}
}

// 具体 W 外移出独立于日常登记，只对当前包 B 的确切文件与字节有效。
export function materialRemovalCandidate(view,pkg,paths){
  requireActive(view);requireLead(view)
  const base=materialBaseline(view,pkg),stageEntrySeq=entry(view),life=packageLives(view.journal,stageEntrySeq).get(pkg)
  if(!base||!life||!Array.isArray(paths)||!paths.length||new Set(paths).size!==paths.length)throw fail('AUTH_RESOURCE_INVALID','须点本包当前基线的唯一材料路径。')
  const baseVersion=baselineRef(base),files=paths.map(p=>{const f=base.files.find(x=>x.path===p);if(!f)throw fail('AUTH_RESOURCE_INVALID','所点路径不属于当前基线。');return {...f,baseVersion}})
  return {stageEntrySeq,package:pkg,packageLife:life.life,baseVersion,files}
}
export function authorizeMaterialRemoval(view,candidate,approval){
  const actual=materialRemovalCandidate(view,candidate.package,candidate.files.map(f=>f.path))
  if(!same(actual,candidate))throw fail('DECISION_STALE','待移出 B 的报告版或字节已变化。')
  const checked=checkContractChange(view,actual,approval,{special:true,affected:actual.files.map(f=>({path:f.path,artifactKind:f.kind}))})
  if(checked.status!=='allow')return checked
  return {type:'material-removal-authorized',detail:{...actual,approval:checked.approval}}
}

// 收单身份、回应锚、材料完整变更统一核验；路径、稳定字节、C/F/O 和所有 issue 由 intake 总检聚合。
export function checkReport(view,lease,submitted){
  requireActive(view)
  const original=view.journal.find(e=>e.type==='dispatched'&&e.detail.key===lease?.key)
  if(!original||!same(original.detail.lease,lease))throw fail('AUTH_RESOURCE_INVALID','无法核验本次租约原件。')
  const d=original.detail,pkg=lease.packageId,owner=lease.role==='owner'
  if(lease.stageEntrySeq!==entry(view)||d.stage!==stage(view)||owner&&lease.packageLife!==packageLives(view.journal,entry(view)).get(pkg)?.life||supersededKeys(view.journal).has(lease.key)||abortedKeys(view.journal).has(lease.key))throw fail('AUTH_RESOURCE_INVALID','派单已作废、结清或实例已结束。')
  const actual=reportAuthor(view,original)
  if(submitted.author&&!same(actual,submitted.author))throw fail('AUTH_ACTOR_INVALID','提交者不是原租约实际会话。')
  let current=true
  if(owner&&lease.effect==='publishMaterial'){
    // 纯复验不夺走当前材料回应槽；真实新材料派单或 retry 才替换它，检查资格另按冻结 C/F 锚判断。
    const facts=ownerResponseFacts({journal:view.journal,reports:view.reports,ids:[pkg],stage:d.stage,stageEntrySeq:entry(view)}).get(pkg)
    const slot=ownerResponseCompletion(facts,x=>x.effect!=='recordRecheck');current=slot.last?.seq===original.seq&&original.seq>slot.retrySeq
  }else if(owner)current=currentObservationDispatch(view.journal,original,view.reports)
  else current=!view.journal.some(e=>e.type==='dispatched'&&e.seq>original.seq&&e.detail.role===lease.role&&e.detail.stageEntrySeq===lease.stageEntrySeq&&!supersededKeys(view.journal).has(e.detail.key)&&!abortedKeys(view.journal).has(e.detail.key))
  if(!current)throw fail('INTAKE_REJECTED','本单回应资格已被实际新派单或恢复取代。')
  if(owner&&submitted.outcome==='delivered'){
    const files=submitted.files??[],previous=submitted.previous??materialBaseline(view,pkg)
    if(lease.effect==='recordRecheck'&&files.length)throw fail('RECHECK_ONLY','纯复验不得发布材料。')
    if(lease.effect==='publishMaterial'){
      const problem=materialSelectionProblem(view,original);if(problem)throw fail('AUTH_RESOURCE_INVALID',problem)
      if(!same(lease.baseVersion,baselineRef(previous))&&previous?.dispatchKey!==lease.key)throw fail('AUTH_RESOURCE_INVALID','冻结材料版本已被替换。')
      const w=f=>writableIncludes(lease.writeNow,[{path:f.path,artifactKind:f.kind}])
      for(const f of files)if(!w(f)&&!lease.keepRefs.some(k=>k.path===f.path&&k.kind===f.kind&&k.digest===f.digest))throw fail('AUTH_RESOURCE_INVALID','路径不是本次可写或原样保留：'+f.path)
      if(submitted.complete!==false)for(const old of previous?.files??[])if(!w(old)&&!files.some(f=>f.path===old.path&&f.kind===old.kind&&f.digest===old.digest)&&!lease.allowedRemoveRefs.some(k=>k.path===old.path&&k.kind===old.kind&&k.digest===old.digest&&same(k.baseVersion,baselineRef(previous))))throw fail('MATERIAL_KEEP_REQUIRED','只读保留项不得遗漏或改版：'+old.path)
    }
  }
  return {status:'allow',lease,author:actual}
}

// 门与选择的共同边界；全部签前技术条件仍由 gateCheck 同步计算。
export function checkGateTransition(view,transitionOrDecision){
  requireActive(view)
  const {gate,card,selection,signer,claims}=transitionOrDecision
  if(!selection){requireLead(view);if(!gate?.passed||!gate.transition?.outcome)throw fail('AUTH_FACT_BLOCKED','当前技术门与必要封条未通过。');return {status:'allow',transition:gate.transition}}
  if(!card||!effectiveContractOf(view)||!executionContractOf(view).contractReady||!pendingDecisionsOf(view).open.some(e=>same(e.detail,card))||!same(card.sealClaims,claims)||!gate?.preHumanReady||!gate.sealClaims||!same(gate.sealClaims,claims)||!card.choices.some(c=>c.grant==='accept-stage'&&same(choiceSelection(card,c),selection))||view.journal.some(e=>e.type==='decided'&&e.detail.decisionId===card.decisionId))throw fail('DECISION_STALE','原验收卡、签前条件或选择已经变化。')
  if(signer?.role==='Human'){requireLead(view);return {status:'allow'}}
  const delegation=activeDelegation(view,card.decisionId)
  const actual=boundActor(view)
  if(!delegation||!same(delegation.selection,selection)||!same(delegation.signer,signer)||!same(delegation.claims,claims)||!same(actual,signer)||delegation.authors.some(a=>a.bindingRef===actual?.bindingRef||a.proof!=='host-bound'))throw fail('SEAL_SIGNER_UNRESOLVED','无当前具名独立签封委派。')
  return {status:'allow',delegation}
}

export function activeDelegation(view,decisionId){
  const record=view.journal.findLast(e=>e.type==='seal-delegated'&&e.detail.selection.decisionId===decisionId)
  if(!record||view.journal.some(e=>e.type==='decided'&&e.detail.decisionId===decisionId||e.seq>record.seq&&['delegation-revoked','delegation-consumed'].includes(e.type)&&e.detail.delegationRef===record.detail.delegationRef))return null
  return record.detail
}
// 具名委派只针对已签发、仍待答的真实验收卡。不得终端自证独立性。
export function delegateSeal(view,card,sessionId,quote){
  requireActive(view);requireLead(view)
  if(!text(quote)||card?.kind!=='human-gate'||!card.sealClaims||activeDelegation(view,card.decisionId)||!pendingDecisionsOf(view).open.some(e=>same(e.detail,card)))throw fail('SEAL_INVALID','委派须绑定当前原验收卡及本次真实人授。')
  const lead=view.journal[0].detail.creation.leadSession,registry=view.journal.findLast(e=>e.type==='registry-committed')?.detail.registry
  const dispatch=view.journal.findLast(e=>e.type==='dispatched'&&e.detail.stageEntrySeq===entry(view)&&registry?.mappings?.[e.detail.key]===sessionId)
  const role=sessionId===lead?'Lead':dispatch?.detail.role==='challenger'?'Challenger':dispatch?.detail.role==='expert'?'Expert':null
  const authors=card.sealClaims.material.flatMap(m=>m.authorRefs??[])
  if(!role||!authors.length||authors.some(a=>a.proof!=='host-bound'||a.bindingRef===sessionId))throw fail('SEAL_SIGNER_UNRESOLVED','无法证明受托人与全部作者独立。')
  const picks=card.choices.filter(c=>c.grant==='accept-stage');if(picks.length!==1)throw fail('SEAL_INVALID','原验收通过选择不唯一。')
  return {type:'seal-delegated',detail:{delegationRef:'delegation-'+(view.journal.length+1),taskInstance:taskInstanceOf(view),stageEntrySeq:entry(view),selection:choiceSelection(card,picks[0]),claims:card.sealClaims,authors,signer:{taskInstance:taskInstanceOf(view),role,bindingRef:sessionId,proof:'host-bound',...(role!=='Lead'?{dispatchKey:dispatch.detail.key}:{})},source:{kind:'callerReported',quote}}}
}
export function revokeDelegation(view,decisionId,quote){requireActive(view);requireLead(view);const d=activeDelegation(view,decisionId);if(!d||!text(quote))throw fail('SEAL_INVALID','没有当前未用委派或真实撤回原话。');return {type:'delegation-revoked',detail:{delegationRef:d.delegationRef,source:{kind:'callerReported',quote}}}}
export function revokeSeal(view,decisionId,quote){requireActive(view);requireLead(view);const rows=view.journal.filter(e=>e.type==='seal-issued'&&e.detail.actualChoice?.decisionId===decisionId&&!view.journal.some(r=>r.type==='seal-revoked'&&r.detail.sealId===e.detail.sealId));if(rows.length!==1||!text(quote))throw fail('SEAL_INVALID','原门有效封条不唯一或缺真实原话。');return {type:'seal-revoked',detail:{sealId:rows[0].detail.sealId,source:{kind:'callerReported',quote}}}}
