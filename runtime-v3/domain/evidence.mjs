import { acceptedContractEvent } from "./decision-choice.mjs"
// 阶段证据只读投影：材料、检查结论、独审、封条分层。失效来自直接依赖，不改写历史。
import { refFormat } from "./task-format.mjs"
import { checkIdentity, checkRefIdentity } from "./check-observations.mjs"
import { digestValue } from "./digests.mjs"
import { activeScopeChanges } from "./check-scope.mjs"
import { reportLifeIsCurrent, taskInstanceOf, PROTOCOL, packageLives } from "./keyseal.mjs"
import { applyPackageChanges } from "./resource-edits.mjs"
import { routeProjection } from "./transition.mjs"
import { deliverBaselines, supersededKeys, abortedKeys, projectRounds, effectiveBlockedSet, reportOrderComparator, ownerResponseFacts, ownerResponseCompletion, currentReviewEvidence } from "../waves.mjs"

const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
const seq=(r)=>r?.commitSeq??0
const stageEntry=(v)=>v.journal.findLast(e=>e.type==='stage-advanced'||e.type==='task-opened')?.seq??0
const stageId=(v)=>v.stageId??v.journal.findLast(e=>e.type==='stage-advanced')?.detail.to??v.scope?.entry
const idOf=(r)=>r.reportId+'@'+(r.ver??1)
const keyOf=(r)=>[r.stage,r.stageEntrySeq,r.package??null,r.packageLife??null].map(String).join('\0')
export const materialReport=(r)=>r.kind==='deliver'&&r.role==='owner'&&r.payload?.outcome==='delivered'&&r.effect!=='recordRecheck'
export function reportEvidence(view,r,type='material',check){
  return {taskInstance:taskInstanceOf(view),type,stage:r.stage,stageEntrySeq:r.stageEntrySeq??stageEntry(view),package:r.package??null,packageLife:r.packageLife??null,reportId:r.reportId,ver:r.ver??1,commitSeq:seq(r),...(type==='material'?{files:(r.files??[]).map(f=>({path:f.path,kind:f.kind,digest:f.digest,digestAlgorithm:f.digestAlgorithm}))}:{}),...(check!==undefined?(refFormat(view.journal)?{checkId:check,...(type==='failure'?{failureId:r.payload?.checks?.find(c=>c.checkId===check)?.failureId}: {})}:{check}): {})}
}
export const sealEvidence=(view,seal)=>({taskInstance:taskInstanceOf(view),type:'seal',sealId:seal.sealId,commitSeq:seal.issuedAtSeq,purpose:seal.purpose})
export const transitionEvidence=(view,event)=>({taskInstance:taskInstanceOf(view),type:'transition',commitSeq:event.seq,stage:event.detail.from,stageEntrySeq:event.detail.stageEntrySeq,to:event.detail.to,outcome:event.detail.outcome})

// 只重放已生效合同；独立包分别记录其实际义务版，模型映射和纯权限撤回不使已有技术结论失效。
// 同字面值撤回再授也会得到新序号，不依靠摘要相等复活历史证明。
function contractIndex(view){
  const versions=new Map(),entryByStage=new Map(),packageRows=new Map()
  let entry=view.journal[0]?.seq??1,stage=view.scope?.entry,snapshot=null
  const commit=(slot,value,seq)=>{
    const digest=digestValue(value??null),old=versions.get(slot)
    if(!old||old.digest!==digest) versions.set(slot,{digest,seq,value})
  }
  function record(seq,{global=true}={}){
    const i=snapshot?.intent,s=snapshot?.scope
    if(!i)return
    if(global)commit('global',{objective:i.objective,acceptance:i.acceptance,constraints:i.constraints,waivers:i.waivers,exclusions:i.exclusions,scope:i.scope,completion:s?.completion},seq)
    const required=s?.stageOutputs?.[stage]??(stage===s?.entry?s.outputs:view.workflow?.stages?.find(x=>x.id===stage)?.outputs??[])
    commit('stage:'+entry,{stage,outputs:required,expert:i.expertReview?.stages?.[stage]??i.expertReview?.default??'policy'},seq)
    const previous=packageRows.get(entry)??new Set(),rows=snapshot.packages?.length?snapshot.packages:[{id:null,done:[],dependsOn:[],writable:entry===1?snapshot.firstWritable:snapshot.writableByStage?.[stage]}]
    const ids=new Set(rows.map(r=>r.id))
    for(const id of previous)if(!ids.has(id))commit('package:'+entry+':'+String(id),null,seq)
    for(const r of rows)commit('package:'+entry+':'+String(r.id),{done:r.done,writable:r.writable,dependsOn:r.dependsOn},seq)
    packageRows.set(entry,ids)
  }
  entryByStage.set(stage,entry)
  for(const e of view.journal){
    if(e.type==='stage-advanced'){
      entry=e.seq;stage=e.detail.to;entryByStage.set(stage,entry)
      snapshot=e.detail.activation?.snapshot??null
      if(snapshot)record(e.seq,{global:false})
      continue
    }
    const candidate=acceptedContractEvent(view.journal,e)
    if(candidate){snapshot=candidate;record(e.seq)}
    else if(e.type==='package-resources-committed'&&!e.detail.proposedOnly&&snapshot){snapshot={...snapshot,packages:applyPackageChanges(snapshot.packages??[],e.detail.delta)};record(e.seq,{global:false})}
  }
  const ref=slot=>{const row=versions.get(slot);return row&&row.value!==null?{taskInstance:taskInstanceOf(view),type:'contract',slot,commitSeq:row.seq,digest:row.digest}:null}
  return {ref,entryByStage,packageRows}
}
export function contractRequirements(view,packages){
  if(view.journal[0]?.detail?.protocol!==PROTOCOL)return []
  const index=contractIndex(view),entry=stageEntry(view),ids=packages??[...(index.packageRows.get(entry)??[])],slots=['global','stage:'+entry,...ids.map(id=>'package:'+entry+':'+String(id))]
  return slots.map(index.ref).filter(Boolean)
}
export function routeEvidence(view,transition){
  const r=transition?.route
  if(!r||!['selected','unspecified'].includes(r.state))return null
  return {taskInstance:taskInstanceOf(view),type:'route',stage:transition.stage,stageEntrySeq:r.stageEntrySeq,feature:r.feature,requestVersion:r.version,commitSeq:r.selectionSeq??r.version,outcome:r.outcome,selection:r.decision??null}
}
const checkSlot=(r,name)=>keyOf(r)+'\0'+name

export function evidenceIndex(view){
  const {journal}=view,instance=taskInstanceOf(view),currentStage=stageId(view),currentEntry=stageEntry(view)
  const excluded=new Set([...supersededKeys(journal),...abortedKeys(journal)])
  const lifeCurrent=reportLifeIsCurrent(journal),reports=view.reports.filter(r=>!excluded.has(r.dispatchKey)&&lifeCurrent(r))
  const sorted=[...reports].sort(reportOrderComparator(journal)),byVersion=new Map(sorted.map(r=>[idOf(r),r])),materials=new Map(),reviewSlots=new Map(),checks=new Map(),failures=new Map()
  for(const r of sorted){
    if(materialReport(r))materials.set(keyOf(r),r)
    if(r.kind==='review')reviewSlots.set(r.stage+'\0'+r.stageEntrySeq+'\0'+r.role,r)
    if(r.role!=='owner'||r.kind!=='deliver')continue
    for(const c of r.payload?.checks??[]){
      if(c.result==='fail'){failures.set(checkSlot(r,checkIdentity(c)),{report:r,check:c});checks.set(checkSlot(r,checkIdentity(c)),{report:r,check:c})}
      else if(['pass','not-run'].includes(c.result)&&r.payload.outcome==='delivered')checks.set(checkSlot(r,checkIdentity(c)),{report:r,check:c})
    }
  }
  const scopeChanges=activeScopeChanges(view),contracts=contractIndex(view)
  const scopeRef=e=>({taskInstance:instance,type:"scope-change",commitSeq:e.seq,changeId:e.detail.changeId})
  const seals=journal.filter(e=>e.type==='seal-issued').map(e=>e.detail)
  const revoked=new Set(journal.filter(e=>e.type==='seal-revoked').map(e=>e.detail.sealId))
  const memo=new Map(),visiting=new Set()
  // 签名的授权寿命只在签发时核对；此处核冻结来源与同批实际选择，之后撤委派并不撤已经签过的封条。
  function sealSourceValid(seal){
    const issued=journal.find(e=>e.type==='seal-issued'&&e.seq===seal.issuedAtSeq&&e.detail.sealId===seal.sealId)
    const choice=journal.find(e=>e.type==='decided'&&e.detail.decisionId===seal.source?.choiceRef&&e.commit?.id===issued?.commit?.id&&e.seq<issued?.seq)
    if(!issued?.commit||!choice||choice.detail.sealId!==seal.sealId||!(refFormat(journal)?same({decisionId:choice.detail.decisionId,n:choice.detail.choiceN,grant:choice.detail.grant},seal.actualChoice):choice.detail.choice===seal.actualChoice)||!same(choice.detail.signedBy,seal.signedBy)||!same(choice.detail.submittedBy,seal.source.submittedBy)||seal.signedBy?.taskInstance!==instance)return false
    if(seal.signedBy.role==='Human')return seal.source.kind==='humanChoice'&&!seal.source.signingKeyRef&&!seal.source.humanGrantRef
    if(seal.source.kind!=='delegatedChoice'||seal.signedBy.proof!=='host-bound')return false
    if(journal[0]?.detail.protocol===PROTOCOL){
      const source=journal.find(e=>e.type==='seal-delegated'&&e.seq<issued.seq&&e.detail.delegationRef===seal.source.delegationRef)
      return Boolean(source&&same(source.detail.signer,seal.signedBy)&&same(source.detail.selection,seal.actualChoice)&&same(source.detail.claims,{purpose:seal.purpose,subject:seal.subject,material:seal.material,requires:seal.requires})&&!journal.some(e=>e.seq>source.seq&&e.seq<issued.seq&&['delegation-revoked','delegation-consumed'].includes(e.type)&&e.detail.delegationRef===source.detail.delegationRef)&&journal.some(e=>e.type==='delegation-consumed'&&e.commit?.id===issued.commit.id&&e.detail.delegationRef===source.detail.delegationRef&&e.detail.sealId===seal.sealId))
    }
    const source=journal.find(e=>e.type==='grant-issued'&&e.seq<issued.seq&&e.detail.batchId===seal.source.humanGrantRef&&e.detail.issuer?.role==='Human'&&e.detail.items?.some(k=>k.keyId===seal.source.signingKeyRef&&k.item?.verb==='signSeal'&&k.holder?.role===seal.signedBy.role&&k.holder.bindingRef===seal.signedBy.bindingRef))
    return Boolean(source&&journal.some(e=>e.type==='key-used'&&e.commit?.id===issued.commit.id&&e.detail.operationRef===seal.sealId&&e.detail.keys?.includes(seal.source.signingKeyRef)))
  }
  const invalidPaths=new Set((view.artifactVerification?.mismatches??[]).map(x=>x.path))
  const unreadable=Boolean(view.artifactVerification&&!view.artifactVerification.ok&&(!invalidPaths.size||invalidPaths.has(null)))
  const bytesValid=r=>!unreadable&&!(r.files??[]).some(f=>invalidPaths.has(f.path))
  function valid(ref){
    if(!ref||ref.taskInstance!==instance||!Number.isSafeInteger(ref.commitSeq)||ref.commitSeq<1)return false
    const key=digestValue(ref);if(memo.has(key))return memo.get(key);if(visiting.has(key))return false
    visiting.add(key)
    const inputs=(requires,at)=>Array.isArray(requires)&&requires.every(x=>x.commitSeq<at&&valid(x))
    let ok=false
    if(ref.type==='contract'){
      const current=contracts.ref(ref.slot),parts=ref.slot?.split(':')??[]
      ok=same(ref,current)&&(ref.slot==='global'||[...contracts.entryByStage.values()].includes(Number(parts[1])))
    }
    else if(ref.type==='route'){
      const route=routeProjection({...view,stageId:ref.stage,entrySeq:ref.stageEntrySeq})
      if(contracts.entryByStage.get(ref.stage)===ref.stageEntrySeq)ok=same(ref,routeEvidence(view,{stage:ref.stage,route}))
    }
    else if(ref.type==='scope-change')ok=scopeChanges.some(e=>e.seq===ref.commitSeq&&e.detail.changeId===ref.changeId)
    else if(ref.type==='seal'){
      const s=seals.find(s=>s.sealId===ref.sealId&&s.issuedAtSeq===ref.commitSeq&&s.purpose===ref.purpose)
      if(s&&!revoked.has(s.sealId)&&!seals.some(x=>x.supersedes===s.sealId)&&s.schemaVersion===PROTOCOL&&sealSourceValid(s)&&s.fingerprint===digestValue({purpose:s.purpose,subject:s.subject,material:s.material,requires:s.requires}))ok=inputs(s.requires,s.issuedAtSeq)
    }else if(ref.type==='transition'){
      const e=journal.find(e=>e.type==='stage-advanced'&&e.seq===ref.commitSeq&&e.detail.from===ref.stage)
      if(e&&same(ref,transitionEvidence(view,e)))ok=inputs(e.detail.requires,e.seq)
    }else{
      const r=byVersion.get(ref.reportId+'@'+ref.ver)
      if(r&&seq(r)===ref.commitSeq&&r.stage===ref.stage&&r.stageEntrySeq===ref.stageEntrySeq&&r.packageLife===ref.packageLife){
        if(ref.type==='material')ok=materials.get(keyOf(r))===r&&same(ref,reportEvidence(view,r))&&bytesValid(r)&&inputs(r.requires,seq(r))
        if(ref.type==='review')ok=r.kind==='review'&&same(ref,reportEvidence(view,r,'review'))&&reviewSlots.get(r.stage+'\0'+r.stageEntrySeq+'\0'+r.role)===r&&inputs(r.requires,seq(r))
        if(ref.type==='scope-owner')ok=r.role==='owner'&&r.payload?.outcome==='delivered'&&r.checkScopeEvidence?.some(e=>same(e.changeRef,ref.changeRef))&&inputs(r.requires,seq(r))&&inputs(r.checkRequires,seq(r))&&(!materialReport(r)||materials.get(keyOf(r))===r&&bytesValid(r))
        if(ref.type==='check'){
          const current=checks.get(checkSlot(r,checkRefIdentity(ref))),base=materials.get(keyOf(r))
          const failure=failures.get(checkSlot(r,checkRefIdentity(ref)))
          const closeValid=!refFormat(journal)||!failure&&!current?.check.closesFailure||failure&&same(current?.check.closesFailure,reportEvidence(view,failure.report,'failure',checkIdentity(failure.check)))&&seq(failure.report)<seq(r)&&inputs(current.check.requires,seq(r))
          ok=closeValid&&current?.report===r&&same(ref,reportEvidence(view,r,'check',checkRefIdentity(ref)))&&current.check.result==='pass'&&r.payload?.outcome==='delivered'&&inputs(r.requires,seq(r))&&inputs(r.checkRequires,seq(r))&&(!materialReport(r)||base===r&&bytesValid(r))
        }
      }
    }
    visiting.delete(key);memo.set(key,Boolean(ok));return Boolean(ok)
  }
  const currentMaterial=[...materials.values()].filter(r=>r.stage===currentStage&&r.stageEntrySeq===currentEntry)
  const currentChecks=[...checks.values()].filter(({report,check})=>report.stage===currentStage&&report.stageEntrySeq===currentEntry&&check.result==='pass').map(({report,check})=>reportEvidence(view,report,'check',checkIdentity(check))).filter(valid)
  const openFailures=[],failureHeads=[],scopePending=[],scopeOwnerRefs=[],scopeClosed=[]
  for(const [slot,f] of failures){
    if(f.report.stage!==currentStage||f.report.stageEntrySeq!==currentEntry)continue
    const c=checks.get(slot)
    const failure={failureRef:reportEvidence(view,f.report,'failure',checkIdentity(f.check)),package:f.report.package??null,name:f.check.description??f.check.name,reportId:f.report.reportId,report:f.report}
    if(refFormat(journal))Object.assign(failure,failureRepairBasis(view,sorted,materials,failure))
    failureHeads.push(failure)
    if(c?.check.result==='pass'&&seq(c.report)>seq(f.report)&&valid(reportEvidence(view,c.report,'check',checkIdentity(c.check))))continue
    const change=scopeChanges.findLast(e=>same(e.detail.failureRef,failure.failureRef))
    if(change){
      const changeRef=scopeRef(change),owner=sorted.findLast(r=>r.role==='owner'&&r.package===failure.package&&seq(r)>change.seq&&r.checkScopeEvidence?.some(x=>same(x.changeRef,changeRef)))
      const ownerRef=owner?{...reportEvidence(view,owner,'scope-owner'),changeRef}:null
      if(ownerRef&&valid(ownerRef)){
        scopeOwnerRefs.push(ownerRef)
        const challenger=sorted.findLast(r=>r.kind==='review'&&r.role==='challenger'&&seq(r)>seq(owner)&&r.checkScopeEvidence?.some(x=>same(x.changeRef,changeRef)&&same(x.ownerRef,ownerRef)))
        const challengerRef=challenger?reportEvidence(view,challenger,'review'):null
        const def=view.workflow?.stages?.find(s=>s.id===currentStage),setting=view.intent?.expertReview?.stages?.[currentStage]??view.intent?.expertReview?.default,core=setting==='require'||setting!=='skip'&&Boolean(view.policy?.scenes?.[def?.teamScene]?.core)
        const expert=sorted.findLast(r=>r.kind==='review'&&r.role==='expert'&&seq(r)>seq(challenger)&&r.checkScopeEvidence?.some(x=>same(x.changeRef,changeRef)&&same(x.ownerRef,ownerRef)))
        if(challengerRef&&valid(challengerRef)&&challenger.payload?.recommendation==='accept'&&(!core||(typeof expert?.payload?.verdict==='string'?expert.payload.verdict:expert?.payload?.verdict?.outcome)==='accept'&&valid(reportEvidence(view,expert,'review')))){
          scopeClosed.push({failureRef:failure.failureRef,changeRef,ownerRef,challengerRef,...(core?{expertRef:reportEvidence(view,expert,'review')}:{})});continue
        }
        scopePending.push({...failure,changeRef,ownerRef,status:challengerRef&&valid(challengerRef)?'expert':'review'})
      }else scopePending.push({...failure,changeRef,status:'owner'})
    }
    openFailures.push(failure)
  }
  // 查询报告版本时，也区分仍在当前槽内的诚实 fail/not-run 与已经被新观察替代的历史。
  const observationCurrent=(report,check)=>checks.get(checkSlot(report,checkIdentity(check)))?.report===report&&
    (check.result==='pass'?valid(reportEvidence(view,report,'check',checkIdentity(check))):[...(report.requires??[]),...(report.checkRequires??[])].every(valid))
  return {valid,reports:sorted,materials,currentMaterial,currentChecks,failures:openFailures,failureHeads,seals,byVersion,scopePending,scopeOwnerRefs,scopeClosed,observationCurrent}
}

// 仅绑定当前派单声明的输入。跨阶段边是已发生的通过事实，不能把旧批准的 true 当作依据。
export function stageInputs(view,index=evidenceIndex(view)){
  const currentStage=stageId(view),def=view.workflow?.stages?.find(s=>s.id===currentStage),kinds=new Set(def?.requiredInputs??[])
  const rows=[...index.materials.values()].filter(r=>r.stage!==currentStage&&(r.files??[]).some(f=>kinds.has(f.kind))).map(r=>reportEvidence(view,r))
  const incoming=view.journal.findLast(e=>e.type==='stage-advanced'&&e.detail.to===currentStage)
  if(incoming)rows.push(transitionEvidence(view,incoming))
  return rows
}
export function stageProjection(view){
  const evidence=evidenceIndex(view),stage=stageId(view),entry=stageEntry(view),reports=evidence.reports.filter(r=>r.stage===stage&&(r.stageEntrySeq===undefined||r.stageEntrySeq===entry))
  const material=deliverBaselines({journal:view.journal,reports})
  const blocked=effectiveBlockedSet({journal:view.journal,reports,packages:view.packages})
  const structural=view.artifactVerification?evidenceIndex({...view,artifactVerification:null}):evidence
  const invalidMaterials=new Map(),validMaterials=new Set(),retakes=new Map(),retakeFacts=new Map()
  for(const [pkg,b] of material){
    const ref=reportEvidence(view,b.report),invalid=(b.report.requires??[]).filter(r=>!structural.valid(r))
    if(invalid.length)invalidMaterials.set(pkg,invalid)
    if(evidence.valid(ref))validMaterials.add(pkg)
  }
  const lives=packageLives(view.journal,entry),responses=ownerResponseFacts({journal:view.journal,reports:view.reports,ids:[...lives.keys()],stage,stageEntrySeq:entry})
  for(const e of view.journal)if(e.type==='artifact-retake-requested'&&e.detail.stageEntrySeq===entry){
    const request=e.detail,pkg=request.package??null,l=lives.get(pkg)
    if(!l||l.life!==request.packageLife)continue
    const expert=request.purpose==='expert-evidence'
    const matches=d=>d.retakeFor===request.requestId&&(expert?d.effect===request.effect&&same(d.evidence,request.evidence):d.effect==='publishMaterial')
    const causal=ownerResponseCompletion(responses.get(pkg),matches,e.seq)
    // 最后一个绑定真实回应必须是 retry 之后的非作废 delivered。已有有效完成是事实，不因自身换版再判失鲜。
    if(causal.completed){retakes.delete(pkg);retakeFacts.delete(pkg);continue}
    if(expert){
      // 已确认请求自身的 blocked 检查记录不能把它所需的原专家结论判成无关失鲜。
      // 只隔离本请求的实际报告，其他包/材料/义务换版仍由原 evidenceIndex 严格核验。
      const ownKeys=new Set(responses.get(pkg).dispatches.filter(d=>matches(d.detail)).map(d=>d.detail.key))
      const trigger=ownKeys.size?evidenceIndex({...view,artifactVerification:null,reports:view.reports.filter(r=>!ownKeys.has(r.dispatchKey))}):structural
      const base=material.get(pkg)?.report
      if(!base||!same(reportEvidence(view,base),request.baseline)||!trigger.valid(request.expertRef)||!(request.contractRefs??[]).every(ref=>trigger.valid(ref)))continue
    }else validMaterials.delete(pkg)
    retakes.set(pkg,request);retakeFacts.set(pkg,causal)
  }
  return {stage,stageEntrySeq:entry,reports,invalidMaterials,validMaterials,retakes,retakeFacts,budgetReports:view.reports.filter(r=>r.stage===stage&&r.stageEntrySeq===entry),material,blocked,checks:evidence.currentChecks,failures:evidence.failures,evidence,inputs:stageInputs(view,evidence)}
}
// 精确原报告读取的当前性以业务有效投影为准，不以「历史版本仍存在」冒充当前。
export function reportIsCurrent(view,report,p=stageProjection(view),{executionFloor}={}){
  const ix=p.evidence
  if(!report||ix.byVersion.get(idOf(report))!==report||view.reports.some(r=>r.reportId===report.reportId&&(r.ver??1)>(report.ver??1)))return false
  const active=report.stage===p.stage&&report.stageEntrySeq===p.stageEntrySeq,pkg=report.package??null
  if(report.payload?.outcome==='blocked')return active&&p.blocked.get(pkg)===report
  if(materialReport(report))return ix.valid(reportEvidence(view,report))&&(!active||p.validMaterials.has(pkg))
  if(report.kind==='review')return ix.valid(reportEvidence(view,report,'review'))&&(!active||executionFloor===undefined||currentReviewEvidence({reports:p.reports,journal:view.journal,stage:p.stage,stageEntrySeq:p.stageEntrySeq,executionFloor})[report.role]===report)
  if(report.effect==='recordRecheck')return (report.payload?.checks??[]).some(c=>ix.observationCurrent(report,c))||
    (report.checkScopeEvidence??[]).some(e=>ix.valid({...reportEvidence(view,report,'scope-owner'),changeRef:e.changeRef}))
  return false
}
export function reviewRequirements(view,role,p=stageProjection(view)){
  const refs=[...p.material.values()].map(b=>reportEvidence(view,b.report)).concat(p.checks,p.inputs,p.evidence.scopeOwnerRefs,contractRequirements(view))
  if(role==='expert'){
    const review=p.reports.findLast(r=>r.kind==='review'&&r.role==='challenger')
    if(review)refs.push(reportEvidence(view,review,'review'))
  }
  return refs
}
export function evidenceFiles(view,refs,{currentOnly=false}={}){
  const index=evidenceIndex(view),seen=new Set(),files=new Map()
  const visit=ref=>{
    if(!ref)return;const key=digestValue(ref);if(seen.has(key))return;seen.add(key)
    if(ref.type==='material'){
      const r=index.byVersion.get(ref.reportId+'@'+ref.ver)
      if(currentOnly&&(!r||index.materials.get(keyOf(r))!==r))return
      for(const f of ref.files??[])files.set(f.path+'\0'+f.digest,f)
      for(const below of r?.requires??[])visit(below)
    }else if(ref.type==='seal'){const s=index.seals.find(s=>s.sealId===ref.sealId);for(const below of s?.requires??[])visit(below)}
    else if(ref.type==='transition'){const e=view.journal.find(e=>e.seq===ref.commitSeq);for(const below of e?.detail?.requires??[])visit(below)}
    else{const r=index.byVersion.get(ref.reportId+'@'+ref.ver);for(const below of [...(r?.requires??[]),...(ref.type==='check'?[...(r?.checkRequires??[]),...(r?.payload?.checks?.find(c=>checkIdentity(c)===checkRefIdentity(ref))?.requires??[])]:[])])visit(below);if(ref.type==='check'&&r&&materialReport(r))visit(reportEvidence(view,r))}
  }
  for(const ref of refs??[])visit(ref)
  return [...files.values()]
}

// 每一失败的实际修复责任与版本只按原定向意见解释，取号和复验共用，不从说明猜测。
function failureRepairBasis(view,reports,materials,failure){
  const lives=packageLives(view.journal,stageEntry(view)),review=reports.findLast(r=>r.kind==='review'&&r.failureTargets?.some(t=>same(t.failureRef,failure.failureRef)))
  const directive=review?.failureTargets.find(t=>same(t.failureRef,failure.failureRef))
  const targets=directive&&directive.targets?.length===directive.packages.length&&directive.targets.every(t=>t.life===lives.get(t.package)?.life&&same(t.writable,lives.get(t.package)?.value?.writable??null))?directive.packages:!view.packages?.length?[null]:null
  const anchor=review?seq(review):seq(failure.report),fixRefs=[]
  for(const pkg of targets??[]){const current=[...materials.values()].find(r=>r.stage===failure.report.stage&&r.stageEntrySeq===failure.report.stageEntrySeq&&r.package===pkg),d=view.journal.find(e=>e.type==='dispatched'&&e.detail.key===current?.dispatchKey)?.detail
    if(current&&seq(current)>anchor&&(d?.repairFor?.some(ref=>same(ref,failure.failureRef))||pkg===failure.package&&current.payload.checks?.some(c=>same(c.closesFailure,failure.failureRef))))fixRefs.push(reportEvidence(view,current))}
  return {targets,fixRefs}
}
export function frozenCheckCatalog(view,detail,projection=stageProjection(view)){
  const pkg=detail.package??null,life=packageLives(view.journal,projection.stageEntrySeq).get(pkg)?.life,defs=new Map(),own=r=>r.stageEntrySeq===projection.stageEntrySeq&&r.packageLife===life&&(r.package??null)===pkg
  for(const r of projection.reports.filter(r=>r.role==='owner'&&own(r)))for(const c of r.payload?.checks??[])defs.set(c.checkId,{checkId:c.checkId,description:c.description})
  for(const e of view.journal)if(e.type==='artifact-retake-requested'&&own(e.detail)&&e.detail.requestId===detail.retakeFor)for(const c of e.detail.checkDefinitions??[])defs.set(c.checkId,{...c})
  const required=new Set((detail.recheck?.checks??[]).map(r=>r.checkId))
  for(const x of projection.evidence.failureHeads.filter(f=>own(f.report))){
    const row=defs.get(x.failureRef.checkId);if(!row)continue
    row.failureRef=x.failureRef
    const directed=(detail.repairFor??[]).some(ref=>same(ref,x.failureRef)),recheck=required.has(row.checkId)
    // 发布自身的真实修复版无需把被替换的自身旧材料当依赖；跨包修复必须逐个绑定其当前版本。
    const targets=x.targets??(directed?[pkg]:[]),others=targets.filter(p=>p!==pkg),refs=x.fixRefs.filter(r=>r.package!==pkg)
    const ready=targets.length>0&&others.every(p=>refs.some(r=>r.package===p))&&(directed||!targets.includes(pkg)||x.fixRefs.some(r=>r.package===pkg))
    row.canClose=recheck||ready
    row.closeRequires=recheck?[]:refs
    row.required=recheck||undefined
  }
  for(const row of defs.values())if(detail.evidence?.checks?.includes(row.checkId))row.required=true
  return [...defs.values()].filter(r=>!detail.recheck||required.has(r.checkId)).map(r=>Object.fromEntries(Object.entries(r).filter(([,v])=>v!==undefined)))
}

// 用定向意见因果恢复失败：只在实际修复发布以后，派原观察者纯复验；修复来源保留为历史，不要求旧失败永远当前。
export function planFailureActions(view,projection){
  const {failures,reports,material,evidence,blocked}=projection
  const rechecks=new Map(),repairs=new Map(),waitingRechecks=new Map(),unresolved=[]
  // 纯复验只引用已经存在、当前可核验的直接依据。材料暂时偏离时欠账仍在，但不能以新的空写界派单消耗轮次。
  function planRecheck(pkg,failure,refs){
    const required=[...refs,...projection.inputs].filter((ref,i,all)=>all.findIndex(x=>same(x,ref))===i)
    const unavailable=[...required,...contractRequirements(view,[pkg])].filter(ref=>!evidence.valid(ref)||ref.type==='material'&&ref.stageEntrySeq===projection.stageEntrySeq&&!projection.validMaterials.has(ref.package))
    if(unavailable.length){const row=waitingRechecks.get(pkg)??[];for(const ref of unavailable)if(!row.some(x=>same(x,ref)))row.push(ref);waitingRechecks.set(pkg,row);return}
    const row=rechecks.get(pkg)??{checks:[],requires:[]}
    row.checks.push(failure.failureRef)
    for(const ref of required)if(!row.requires.some(x=>same(x,ref)))row.requires.push(ref)
    rechecks.set(pkg,row)
  }
  const scopeReview=evidence.scopePending.some(x=>x.status==="review"),scopeExpert=evidence.scopePending.some(x=>x.status==="expert")
  for(const failure of failures){
    const scope=evidence.scopePending.find(x=>same(x.failureRef,failure.failureRef))
    if(scope){
      if(scope.status==='owner'&&!blocked.has(failure.package)){
        const own=material.get(failure.package)?.report
        if(own)planRecheck(failure.package,failure,[reportEvidence(view,own),scope.changeRef])
      }
      continue
    }
    const lives=packageLives(view.journal,projection.stageEntrySeq)
    const review=reports.findLast(r=>r.kind==='review'&&Array.isArray(r.failureTargets)&&r.failureTargets.some(t=>same(t.failureRef,failure.failureRef)))
    const directive=review?.failureTargets.find(t=>same(t.failureRef,failure.failureRef))
    // 定向意见是历史来源，真实修复换版不能使意见本身失效。但包被移出重加或写界变化须重新定向。
    let targets=directive&&directive.targets?.length===directive.packages.length&&directive.targets.every(t=>t.life===lives.get(t.package)?.life&&same(t.writable,lives.get(t.package)?.value?.writable??null))?directive.packages:null
    if(!targets&&(!view.packages?.length))targets=[null]
    if(!targets){unresolved.push(failure);continue}
    const anchor=review?seq(review):seq(failure.report),targetRefs=[]
    for(const pkg of targets){
      const base=material.get(pkg)?.report
      const dispatch=view.journal.find(e=>e.type==='dispatched'&&e.detail?.key===base?.dispatchKey)
      if(base&&seq(base)>anchor&&dispatch?.detail?.repairFor?.some(r=>same(r,failure.failureRef))){targetRefs.push(reportEvidence(view,base));continue}
      if(!blocked.has(pkg)){const rs=repairs.get(pkg)??[];rs.push(failure.failureRef);repairs.set(pkg,rs)}
    }
    if(targetRefs.length!==targets.length)continue
    if(blocked.has(failure.package))continue
    const own=material.get(failure.package)?.report
    if(!own)continue
    planRecheck(failure.package,failure,[reportEvidence(view,own),...targetRefs])
  }
  // 同包复验冻结本次所需的全部检查及逐项义务依据。部分依据不可用就等齐，旁包及真正修复不受影响。
  for(const pkg of waitingRechecks.keys())rechecks.delete(pkg)
  return {repairs,rechecks,waitingRechecks,unresolved,scopeReview,scopeExpert}
}

// 验收签发与门禁重验共用同一份声明；签名不参与自身的签前判断。
export function gateSealClaims(view,gateId,transition,expertRequired,projection=stageProjection(view)){
  const refs=reviewRequirements(view,expertRequired?'expert':'challenger',projection)
  const routeRef=routeEvidence(view,transition);if(routeRef)refs.push(routeRef)
  const challenger=projection.reports.findLast(r=>r.kind==='review'&&r.role==='challenger')
  const expert=expertRequired?projection.reports.findLast(r=>r.kind==='review'&&r.role==='expert'):null
  for(const r of [challenger,expert].filter(Boolean)){const ref=reportEvidence(view,r,'review');if(!refs.some(x=>same(x,ref)))refs.push(ref)}
  const targetKind=(view.workflow.gates??[]).find(g=>g.gateId===gateId)?.artifactKind
  const material=[...projection.material.values()].map(b=>b.report)
  if(targetKind)for(const r of projection.evidence.materials.values())if((r.files??[]).some(f=>f.kind===targetKind)&&!material.includes(r)){material.push(r);refs.push(reportEvidence(view,r))}
  const subjects=material.flatMap(r=>(r.files??[]).map(f=>({path:f.path,kind:f.kind,ownerLife:r.packageLife??null,stageEntrySeq:r.stageEntrySeq,package:r.package??null,authorRefs:r.authorRefs??[],digestAlgorithm:f.digestAlgorithm,bytesDigest:f.digest,baseline:{reportId:r.reportId,ver:r.ver??1,commitSeq:seq(r)}})))
  return {purpose:'stage-acceptance',subject:{taskInstance:taskInstanceOf(view),stageEntry:projection.stageEntrySeq,gateOrRequest:gateId,stage:projection.stage,resourceRefs:subjects.map(x=>({path:x.path,kind:x.kind,ownerLife:x.ownerLife,package:x.package,stageEntrySeq:x.stageEntrySeq})),transition,executionFloor:view.executionFloor??null},material:subjects,requires:refs}
}
export function currentSeal(view,claims,projection=stageProjection(view)){
  const expected=digestValue(claims)
  return projection.evidence.seals.findLast(seal=>seal.fingerprint===expected&&seal.purpose===claims.purpose&&projection.evidence.valid(sealEvidence(view,seal)))??null
}
