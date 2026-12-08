// 原卡是选择的唯一来源；新事实只用原序号及明确动作，不用显示文案寻址。
import { digestValue } from './digests.mjs'
import { refFormat, leaseFormat } from './task-format.mjs'
import { packageGrantPreviewValue } from './resource-edits.mjs'
const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
const invalid=message=>Object.assign(new Error(message),{code:'STATE_CORRUPT'})
export const superseded=d=>d?.disposition==='superseded'||d?.choice==='superseded'
export const choiceSelection=(card,picked)=>({decisionId:card.decisionId,n:picked.n,grant:picked.grant})
const actions={
 intent:['accept-intake','revise-intake','stop-task'],
 'human-gate':['accept-stage','rework-stage'],
 'round-limit':['extra-round','stop-task'],
 'technical-review':['stop-task'],converge:['extra-round','stop-task'],
 stalemate:['accept-as-is','rework-unfixed','stop-task'],'rework-blocked':['rework-rerun','stop-task'],
 'artifact-refresh':['confirm-refresh','confirm-retake','cancel-refresh'],
 'package-edit':['edit','cancel'],'package-recovery':['retry','remove','cancel'],
 'route-choice':['record-route','cancel'],'fresh-session':['keep-session','retire-and-recreate','rollback-model'],
}
function cardActions(card){return card.requiresFreshSession?actions['fresh-session']:card.kind==='technical-review'&&!card.expertWait?actions.converge:actions[card.kind]}
export function assertIssuedChoices(card){
 const allowed=cardActions(card),options=card.choices
 if(!card.decisionId||!allowed||!Array.isArray(options)||!options.length||options.some(c=>!Number.isSafeInteger(c.n)||c.n<1||typeof c.label!=='string'||!c.label.trim()||typeof c.desc!=='string'||!c.desc.trim()||!allowed.includes(c.grant))||new Set(options.map(c=>c.n)).size!==options.length||new Set(options.map(c=>c.label)).size!==options.length||new Set(options.map(c=>c.grant)).size!==options.length)throw invalid('原卡选项、用途或动作不可核验。')
 if(card.kind==='package-recovery'&&options.some(c=>c.grant!=='cancel'&&c.grant!==card.recovery?.action))throw invalid('恢复卡动作与冻结目标不一致。')
 if(card.kind==='artifact-refresh'&&options.some(c=>c.grant!=='cancel-refresh'&&c.grant!==(card.refresh?.retake?'confirm-retake':'confirm-refresh')))throw invalid('刷新卡动作与冻结效果不一致。')
 if(card.kind==='intent'&&card.intakeFingerprint!==digestValue(card.intakeSnapshot))throw invalid('原意图卡快照与指纹不一致。')
}
export function resolveIssuedChoice(card,answer){
 if(!card||card.decisionId!==answer?.decisionId)throw invalid('答复找不到唯一原卡。')
 assertIssuedChoices(card)
 if(answer.disposition==='superseded'){
   if(answer.choiceN!==undefined||answer.grant!==undefined||answer.choice!==undefined||typeof answer.reason!=='string'||!answer.reason.trim())throw invalid('系统作废不是用户选择。')
   return null
 }
 if(card.factsVersion!==undefined){const {factsVersion,facts,projectionDigest,bindingDigest,...original}=card;if(projectionDigest!==digestValue(facts)||bindingDigest!==digestValue(original))throw invalid("原卡事实或原件指纹损坏。")}
 const option=card.choices.find(c=>c.n===answer.choiceN)
 if(!option||option.grant!==answer.grant||Object.hasOwn(answer,'choice')||answer.issuedDigest!==digestValue(card))throw invalid('答复原序号、动作或原件指纹不一致。')
 if(answer.grant==='accept-intake'&&(!same(answer.intakeSnapshot,card.intakeSnapshot)||answer.intakeFingerprint!==card.intakeFingerprint||answer.intakeVersion!==card.intakeVersion))throw invalid('意图答复的真实获准快照与原选择不一致。')
 if(answer.grant==='extra-round'&&card.kind==='round-limit'&&!same(answer.roundLimit,card.roundLimit))throw invalid('额度答复缺少原卡真实耗尽集合。')
 return option
}
// 旧纯函数夹具仍可读取旧事实；格式 3 的事实在进入任何投影前统一核对，不走文案分支。
export function choiceMatches(card,answer,grant){
 if(!card||!answer||superseded(answer))return false
 if(answer.choiceN!==undefined)return card.choices?.some(c=>c.n===answer.choiceN&&c.grant===answer.grant&&(!grant||grant===c.grant))??false
 return card.choices?.some(c=>c.label===answer.choice&&(!grant||c.grant===grant))??false
}
export function acceptedContractEvent(journal,event){
 if(event.type==='contract-confirmed'||!leaseFormat(journal)&&event.type==='intent-authorized')return event.detail.snapshot
 if(event.type!=='decided'||event.detail.grant!=='accept-intake')return null
 if(refFormat(journal)){const issued=journal.filter(e=>e.type==='decision-issued'&&e.seq<event.seq&&e.detail.decisionId===event.detail.decisionId);if(issued.length!==1||resolveIssuedChoice(issued[0].detail,event.detail)?.grant!=='accept-intake')throw invalid("合同生效缺真实意图批准。") }
 return event.detail.intakeSnapshot
}
export const isRework=d=>d?.grant==='rework-stage'||d?.choice==='rework'
// 原选择的实际副作用与原件逐值绑定，不能只检查 grant 名称。此检查在提交和冷读共用。
function effectMatches(event,card,answer,batch,{legacy=false}={}){
  const d=event.detail,rec=card.recovery,refresh=card.refresh,choice=answer.grant
  const ensure=(ok,message)=>{if(!ok)throw invalid(message)}
  const historicalAuthority=()=>legacy?same(d.authorizedEffects,card.authority?.requested)&&same(answer.authorizedEffects??card.authority?.requested,card.authority?.requested):true
  if(event.type==='package-resources-committed'){
    if(choice==='rollback-model'){
      const f=card.requiresFreshSession,rows=d.delta?.changes
      ensure(f?.target==='package'&&d.proposedOnly===true&&rows?.length===1&&rows[0].id===f.package&&!d.delta.topology&&same(rows[0].before?.model,f.toModelRef)&&same(rows[0].after,{...rows[0].before,model:f.fromModelRef}), '回滚包效果不属于原换模型卡。')
    }else ensure(rec&&same(d.delta,rec.delta)&&same(d.scopeChanges??[],rec.scopeChanges??[])&&same(d.resourceBinding,card.resourceBinding)&&(!legacy||same(d.grantChanges,card.authority?.grantChanges))&&historicalAuthority(),'已确认包资源的完整差额、义务调整或权限与原卡不一致。')
  }
  if(event.type==='blocked-resolved')ensure(rec&&same(d.package??null,card.package??null)&&d.dispatchKey===rec.dispatchKey&&d.reportVersion===rec.reportVersion&&d.action===choice&&choice===rec.action&&d.decisionId===card.decisionId&&same(d.resourceBinding,card.resourceBinding)&&same(d.recoveryRequest,card.recoveryRequest),'实际解除的 blocked 目标、报告版或规范请求读集不是原卡。')
  if(event.type==='report-committed'){
    const files=(d.files??[]).map(({snapshotRef,...f})=>f)
    ensure(refresh&&!refresh.retake&&d.reportId===answer.refresh?.reportId&&d.decisionId===card.decisionId&&d.package===(card.package??null)&&d.stage===card.stage&&d.stageEntrySeq===card.resourceBinding?.stageEntrySeq&&d.packageLife===card.resourceBinding?.packageLife&&d.origin==='user-authorized-lead-refresh'&&d.effect==='publishMaterial'&&d.dispatchKey===null&&d.ver===1&&same(files,refresh.files)&&same(d.payload?.paths,refresh.files.map(f=>f.path))&&same(d.payload?.checks,[])&&historicalAuthority(),'实际刷新材料、包、版本或确切权限不属于原卡。')
  }
  if(event.type==='artifact-retake-requested'){
    ensure(refresh?.retake&&d.requestId===card.decisionId&&d.package===(card.package??null)&&d.stage===card.stage&&d.stageEntrySeq===card.resourceBinding?.stageEntrySeq&&d.packageLife===card.resourceBinding?.packageLife&&d.replaces===refresh.replaces&&same(d.range,refresh.range)&&d.baseline?.reportId===refresh.previousReportId&&d.baseline?.ver===refresh.previousVer&&same(d.baseline?.files,(refresh.previousFiles??[]).map(({path,kind,digest,digestAlgorithm})=>({path,kind,digest,digestAlgorithm})))&&historicalAuthority(),'实际重新取证目标或材料不属于原卡。')
    for(const k of ['purpose','expertWait','expertRef','contractRefs','effect','recheck'])ensure(same(d[k],refresh[k]),'定向补证冻结依据与实际效果不一致：'+k)
    if(refresh.evidence){let row=0;const defs=[],checks=refresh.evidence.checks.map(c=>{if(c.ref)return c.ref;const checkId='C'+event.seq+'.'+(++row);defs.push({checkId,description:c.new});return checkId});ensure(same(d.checkDefinitions,defs)&&same(d.evidence,{paths:refresh.evidence.paths,checks}),'重新取证的检查号或路径不是原请求。')}
    else ensure(!d.evidence&&!d.checkDefinitions,'普通重新取证不能增加其他观察义务。')
  }
  if(event.type==='seal-issued')ensure(choice==='accept-stage'&&same(card.sealClaims,{purpose:d.purpose,subject:d.subject,material:d.material,requires:d.requires})&&same(d.actualChoice,{decisionId:answer.decisionId,n:answer.choiceN,grant:answer.grant})&&same(d.signedBy,answer.signedBy)&&d.sealId===answer.sealId&&d.issuedAtSeq===event.seq,'封条所签原材料、依据、选择或签发者不一致。')
  if(event.type==='check-scope-changed'){
    const proposed=choice==='accept-intake'?card.intakeSnapshot?.intent?.checkScopeChanges:rec?.scopeChanges
    ensure(proposed?.some(c=>same(c,d.change))&&Object.entries(d.change??{}).every(([k,v])=>same(d[k],v)),'实际义务调整不是原获准条款与失败版。')
  }
}
// 同一真实选项的新增/撤销钥匙必须是原完整值界，不仅是同名动作。原事件排序不用于猜权限。
function validateChoiceGrants(journal,batch,answer,card){
  const own=e=>e.detail.source?.choiceRef===answer.detail.decisionId||e.detail.issuerProof?.choiceRef===answer.detail.decisionId
  const entry=journal.slice(0,answer.seq).findLast(e=>e.type==='task-opened'||e.type==='stage-advanced')?.seq,grant=answer.detail.grant
  const before=journal.slice(0,answer.seq-1).findLast(e=>e.type==='access-set'&&e.detail.stageEntrySeq===entry)?.detail.items??[],access=batch.filter(e=>e.type==='access-set'&&own(e))
  if(access.length>1)throw invalid('原答复不能提交多个授权集。')
  const after=access[0]?.detail.items??before,add=after.filter(r=>!before.some(x=>same(x,r))),remove=before.filter(r=>!after.some(x=>same(x,r)))
  const issued=batch.filter(e=>e.type==='grant-issued'&&own(e)).flatMap(e=>e.detail.items.map(({holder,item})=>({holder,item})))
  const order=rows=>rows.map(digestValue).sort()
  if(!same(order(issued),order(add)))throw invalid('实际发权明细不等于本次授权集的新增值。')
  const revoked=batch.filter(e=>e.type==='key-revoked'&&own(e)).map(e=>e.detail.keyId),seals=batch.filter(e=>e.type==='seal-revoked'&&own(e)).map(e=>e.detail.sealId)
  if(grant==='accept-intake'){
    if(!same(after,card.grantItems))throw invalid('实际权限集不等于原意图卡冻结的完整权项。')
    const spec=card.intakeSnapshot?.intent.access??{},prefix=journal.slice(0,answer.seq-1),previouslyRevoked=new Set(prefix.filter(e=>e.type==='key-revoked').map(e=>e.detail.keyId)),former=prefix.filter(e=>e.type==='grant-issued'||e.type==='grant-derived').flatMap(e=>e.detail.items??[])
    const expected=former.filter(k=>!previouslyRevoked.has(k.keyId)&&(!k.parentKeyRef&&remove.some(r=>same(r,{holder:k.holder,item:k.item}))||(spec.revoke??[]).includes(k.keyId))).map(k=>k.keyId)
    const previousSeals=new Set(prefix.filter(e=>e.type==='seal-revoked').map(e=>e.detail.sealId));if(!same([...revoked].sort(),expected.sort())||!same([...seals].sort(),(spec.revokeSeals??[]).filter(id=>!previousSeals.has(id)).sort()))throw invalid('实际权源或封条撤回不等于获准差额。')
  }else if(['edit','retry','remove'].includes(grant)){
    const expected=card.authority?.grantChanges,delta=card.recovery?.delta
    if(!expected||!delta)throw invalid('资源选择缺实际权限差额。')
    const prefix=journal.slice(0,answer.seq-1),rows=prefix.filter(e=>e.type==='grant-issued'||e.type==='grant-derived').flatMap(e=>(e.detail.items??[]).map(k=>({...k,batchId:e.detail.batchId}))),revokes=revoked.map(id=>rows.find(k=>k.keyId===id))
    if(revokes.some(k=>!k))throw invalid('实际撤权不是原权源。')
    const malformed=batch.find(e=>e.type==='package-resources-committed'&&(!e.detail.delta||!Array.isArray(e.detail.delta.changes)))
    if(malformed)throw invalid('包资源的实际授权批次缺规范差额。')
    const normalized=packageGrantPreviewValue(journal.slice(0,batch.at(-1).seq),entry,delta,{add,remove,revoke:revokes,revokeSeals:seals})
    if(!same(normalized,expected))throw invalid('包资源实际增撤钥匙的值界、次数或原来源与原卡不一致。')
  }
}
const effectSources={'grant-issued':['accept-intake','edit','retry','remove'],'access-set':['accept-intake','edit','retry','remove'],'key-revoked':['accept-intake','edit','retry','remove'],'seal-revoked':['accept-intake','edit','retry','remove'],'package-resources-committed':['edit','retry','remove','rollback-model'],'blocked-resolved':['retry','remove'],'check-scope-changed':['accept-intake','edit','retry','remove'],'report-committed':['confirm-refresh'],'seal-issued':['accept-stage'],'artifact-retake-requested':['confirm-retake'],'stage-advanced':['accept-intake']}
export function validateDecisionFacts(journal){
 if(!refFormat(journal))return
 const issued=new Map(),answers=new Map(),instance=journal[0].detail.taskInstance
 const inBatch=(a,b)=>a?.commit?.id&&a.commit.id===b?.commit?.id
 const related=(e,id)=>{const c=issued.get(id),a=answers.get(id);if(!c||!a||a.seq>=e.seq||!inBatch(a,e)||superseded(a.detail))throw invalid('实际效果缺同批先前原卡答复。');return {card:c.detail,answer:a.detail}}
 for(const e of journal){const d=e.detail??{}
   if(leaseFormat(journal)&&["authorizedEffects","grantItems","grantChanges"].some(k=>Object.hasOwn(d,k)))throw invalid("lease/1 不接受退役权限效果。")
   if(e.type==='decision-issued'){
     assertIssuedChoices(d)
     if(issued.has(d.decisionId))throw invalid('同一决定 ID 重复签发；不能猜测原件。')
     issued.set(d.decisionId,e)
   }
   if(e.type==='decided'){
     if(answers.has(d.decisionId))throw invalid('同一决定已答复或已作废。')
     const card=issued.get(d.decisionId)?.detail,pick=resolveIssuedChoice(card,d)
     if(pick&&(!d.submittedBy||d.submittedBy.taskInstance!==instance))throw invalid('答复缺真实任务内提交者。')
     if(pick&&card.requiresFreshSession){const f=card.requiresFreshSession;if(d.sessionId!==f.sessionId||d.role!==f.role||d.grant==='keep-session'&&(!same(d.keptModelRef,f.fromModelRef)||d.rolesDigest!==f.rolesDigest)||d.grant==='rollback-model'&&(!same(d.restoredModelRef,f.fromModelRef)||d.target!==(f.target??'roles')))throw invalid('换模型答复不是原会话及模型。')}
     if(pick&&d.grant==='rework-unfixed'&&!same(d.packages,card.reworkStalemate))throw invalid('返工范围不是原僵局卡冻结的范围。')
     if(pick&&d.grant==='extra-round'&&card.kind==='round-limit'&&(!card.roundLimit?.exhausted?.length||card.roundLimit.exhausted.some(r=>!r.instance)))throw invalid('额度选择缺真实耗尽项。')
     answers.set(d.decisionId,e)
   }
   const batch=journal.slice(e.commit?.baseSeq??e.seq-1,(e.commit?.baseSeq??e.seq-1)+(e.commit?.count??1))
   for(const source of [d.source,d.issuerProof,d.activation?.source])if(source&&['humanChoice','delegatedChoice'].includes(source.kind)&&(issued.has(source.choiceRef)||effectSources[e.type])){
     const original=issued.get(source.choiceRef),answered=answers.get(source.choiceRef),answer=answered?.detail
     if(!answer||superseded(answer)||!original||!same(source.selection,choiceSelection(original.detail,resolveIssuedChoice(original.detail,answer)))||effectSources[e.type]&&!effectSources[e.type].includes(answer.grant)||source.submittedBy&&!same(source.submittedBy,answer.submittedBy))throw invalid('实际效果的授权来源不是原卡已核选择。')
     const activation=batch.find(x=>x.type==='stage-advanced'&&same(x.detail.activation?.source,source))
     if(e.type!=='decided'&&!inBatch(answered,e)&&!activation)throw invalid('原选择不能脱离其提交批次产生再次效果。')
     effectMatches(e,original.detail,answer,batch,{legacy:!leaseFormat(journal)})
   }
   if(e.type==='route-recorded'&&d.proof?.mode==='human-choice'){
     const {card,answer}=related(e,d.proof.decisionId),target=card.routeSelection,expected={...target,requestVersion:target?.requestCreated?e.seq:target?.requestVersion,proof:{mode:'human-choice',decisionId:card.decisionId}}
     if(answer.grant!=='record-route'||!same(d,expected))throw invalid('实际路线记录不是原卡选择的边、版本或依据。')
   }
   if(e.type==='session-reset'&&d.decisionId){const {card,answer}=related(e,d.decisionId),f=card.requiresFreshSession;if(answer.grant!=='retire-and-recreate'||d.role!==f?.role||d.package!==(f.package??null)||!same(d.fromModelRef,f.fromModelRef)||!same(d.toModelRef,f.toModelRef))throw invalid('实际会话重开不是原冻结目标。')}
   if(e.type==='role-models-changed')for(const c of d.changes??[])if(c.decisionId){const {card,answer}=related(e,c.decisionId),f=card.requiresFreshSession;if(answer.grant!=='rollback-model'||f.target==='package'||c.role!==f.role||!same(c.from,f.toModelRef)||!same(c.to,f.fromModelRef))throw invalid('实际角色回滚不是原冻结目标。')}
   if(e.type==='task-completed'&&d.by==='user'&&!batch.some(x=>x.type==='decided'&&answers.get(x.detail.decisionId)===x&&x.detail.grant==='stop-task'&&x.seq<e.seq))throw invalid('部分结束缺原卡真实结束动作。')
   if(e.type==='seal-issued'){const {card,answer}=related(e,d.actualChoice?.decisionId);effectMatches(e,card,answer,batch,{legacy:!leaseFormat(journal)})}
   // 反向验证原答复必须同批带齐它的业务事实；取消/作废绝不构造效果。
   if(e.type==='decided'&&!superseded(d)){
     const card=issued.get(d.decisionId).detail,bySource=x=>x.detail.source?.choiceRef===d.decisionId||x.detail.decisionId===d.decisionId||x.detail.proof?.decisionId===d.decisionId
     const need=(type,p=bySource)=>{if(batch.filter(x=>x.seq>e.seq&&x.type===type&&p(x)).length!==1)throw invalid('原选择缺唯一同批实际效果：'+d.grant+' / '+type)}
     if(!leaseFormat(journal)&&['accept-intake','edit','retry','remove'].includes(d.grant))validateChoiceGrants(journal,batch,e,card)
     if(d.grant==='accept-stage')need('seal-issued',x=>x.detail.actualChoice?.decisionId===d.decisionId)
     if(d.grant==='edit'||['retry','remove'].includes(d.grant)&&((card.recovery?.delta?.changes??[]).length||card.recovery?.delta?.topology||card.recovery?.scopeChanges?.length))need('package-resources-committed')
     if(['retry','remove'].includes(d.grant))need('blocked-resolved')
     if(d.grant==='confirm-refresh')need('report-committed')
     if(d.grant==='confirm-retake')need('artifact-retake-requested')
     if(d.grant==='record-route')need('route-recorded')
     if(d.grant==='retire-and-recreate')need('session-reset')
     if(d.grant==='rollback-model')need(card.requiresFreshSession?.target==='package'?'package-resources-committed':'role-models-changed',x=>bySource(x)||x.detail.changes?.some(c=>c.decisionId===d.decisionId))
     if(d.grant==='stop-task')need('task-completed',x=>x.detail.by==='user'&&x.detail.form==='partial')
   }
 }
}
