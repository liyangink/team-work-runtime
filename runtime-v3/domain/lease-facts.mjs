// 格式 4 冷读只验证原租约和实际业务事实，不重放权限分配，也不从缓存修补。
import { digestValue, digestBytes } from './digests.mjs'
import { packageLives } from './keyseal.mjs'
import { acceptedContractEvent, resolveIssuedChoice, choiceSelection } from './decision-choice.mjs'
import { writableIncludes, normalizeProjectPath } from './writable.mjs'
import { applyConfirmedContractEffect, intakeFieldChanges } from './intent-contract.mjs'
const corrupt=message=>Object.assign(new Error(message),{code:'STATE_CORRUPT'})
const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
const text=v=>typeof v==='string'&&Boolean(v.trim())
const knownVerdicts=['accept','rework','choose-option','need-more-evidence','escalate-to-user']
const ensure=(ok,message)=>{if(!ok)throw corrupt(message)}
export function validateLeaseFacts(journal,workflow){
 const instance=journal[0].detail.taskInstance,dispatches=new Map(),versions=new Map(),delegations=new Map(),closed=new Set(),cards=new Map(),answers=new Set()
 let stage=journal[0].detail.entry,entry=1,contract=null,registry={mappings:{}},lastSeal=null
 for(const e of journal){const d=e.detail??{}
   if(e.type==='contract-confirmed'){
     const approval=d.approval
     let source=approval?.kind==='callerReported'&&text(approval.quote)
     if(approval?.kind==='humanChoice'){
       const card=cards.get(approval.selection?.decisionId),answer=journal.find(x=>x.type==='decided'&&x.seq<e.seq&&x.detail.decisionId===card?.decisionId),f=card?.requiresFreshSession
       const field=f?.target==='package'?'packages['+f.package+'].model':'roles.'+f?.role,choice=answer&&resolveIssuedChoice(card,answer.detail)
       source=Boolean(f&&choice&&answer.commit?.id===e.commit?.id&&choice.grant==='rollback-model'&&same(approval.selection,choiceSelection(card,choice))&&contract&&intakeFieldChanges(contract,d.snapshot).every(c=>c.field===field&&same(c.to,f.fromModelRef)))
     }
     ensure(source&&approval.candidateDigest===digestValue(d.snapshot)&&d.fingerprint===approval.candidateDigest&&d.beforeFingerprint===(contract?digestValue(contract):null)&&!(d.snapshot.intent.gaps??[]).some(g=>!text(g.answer)),'实际完整批准、前版或候选不一致。')
   }
   const snapshot=acceptedContractEvent(journal,e);if(snapshot)contract=snapshot
   if(e.type==='material-removal-authorized'){
     const base=versions.get(d.baseVersion?.reportId),life=packageLives(journal.slice(0,e.seq-1),entry).get(d.package)
     ensure(base&&base.ver===d.baseVersion.ver&&base.packageLife===d.packageLife&&life?.life===d.packageLife&&entry===d.stageEntrySeq&&base.payload.outcome==='delivered'&&base.effect==='publishMaterial'&&d.files.length&&d.files.every(f=>base.payload.paths.includes(f.path)&&base.files.some(b=>b.path===f.path&&b.digest===f.digest)&&same(f.baseVersion,d.baseVersion)),'实际移出不是当前冻结前版。')
     ensure(d.approval?.kind==='callerReported'&&text(d.approval.quote)&&same(d.approval.candidate,{stageEntrySeq:d.stageEntrySeq,package:d.package,packageLife:d.packageLife,baseVersion:d.baseVersion,files:d.files}),'材料移出缺本次完整候选人授。')
   }
   if(e.type==='stage-advanced'){
     ensure(d.from===stage&&d.stageEntrySeq===entry&&(!workflow||workflow.edges?.filter(x=>x.from===stage&&x.to===d.to&&x.outcome===d.outcome).length===1),'实际阶段边与原实例不一致。')
     if(d.activation){ensure(contract&&d.activation.from===stage&&d.activation.to===d.to&&d.activation.outcome===d.outcome&&same(d.activation.snapshot.packages,d.activation.packages),'后继实际激活不是获准边或完整计划。')}
     stage=d.to;entry=e.seq
   }
   contract=applyConfirmedContractEffect(contract,e)
   if(e.type==='decision-issued')cards.set(d.decisionId,d)
   if(e.type==='decided')answers.add(d.decisionId)
   if(e.type==='registry-committed')registry=d.registry
   if(e.type==='dispatched'){
     const l=d.lease,pkg=d.package??null,life=packageLives(journal.slice(0,e.seq-1),entry).get(pkg)
     ensure(contract&&l&&text(l.key)&&l.key===d.key&&!dispatches.has(d.key)&&l.taskInstance===instance&&l.stageEntrySeq===entry&&d.stageEntrySeq===entry&&d.stage===stage&&l.role===d.role&&l.packageId===pkg&&l.packageLife===d.packageLife&&l.round===d.round&&l.effect===d.effect&&['publishMaterial','recordRecheck','review'].includes(l.effect)&&same(l.writeNow,d.writable??[])&&same(l.baseVersion,d.baseVersion??null)&&same(l.requires,d.requires??[])&&Array.isArray(l.keepRefs)&&Array.isArray(l.allowedRemoveRefs)&&Array.isArray(l.checkCatalog)&&Array.isArray(l.contractRefs)&&same(l.deliveryRef.digest,d.promptDigest??l.deliveryRef.digest),'派单租约与实际冻结派单、合同或任务实例不一致。')
     ensure(l.role==='owner'?life?.life===l.packageLife&&l.effect!=='review':l.packageLife===null&&l.effect==='review'&&!l.writeNow.length,'租约包实例、角色和效果不一致。')
     ensure(l.effect!=='recordRecheck'||!l.writeNow.length,'纯复验租约不得持有写界。')
     ensure(!Object.hasOwn(d,'promptFull')&&!Object.hasOwn(d,'promptFullDigest')&&text(d.prompt)&&/^[a-f0-9]{64}$/.test(l.deliveryRef.digest)&&digestBytes(Buffer.from(d.prompt))===l.deliveryRef.digest,'冻结投递原件或摘要损坏。')
     ensure(l.keepRefs.every(f=>normalizeProjectPath(f.path)!==null&&text(f.kind)&&/^[a-f0-9]{64}$/.test(f.digest)&&same(f.baseVersion,l.baseVersion))&&l.allowedRemoveRefs.every(f=>l.keepRefs.some(k=>same(k,f))),'只读保留或精确移出引用损坏。')
     dispatches.set(d.key,{...d,seq:e.seq})
   }
   if(e.type==='report-committed'){
     const prev=versions.get(d.reportId),dispatch=dispatches.get(d.dispatchKey)
     ensure(text(d.reportId)&&d.ver===(prev?.ver??0)+1&&d.payloadDigest===digestValue(d.payload),'报告版本或载荷原件损坏。')
     if(dispatch){const l=dispatch.lease;ensure(d.stageEntrySeq===l.stageEntrySeq&&d.packageLife===l.packageLife&&d.role===l.role&&d.effect===l.effect&&same(d.package??null,l.packageId)&&d.reportId===(d.role==='owner'?'deliver-':'review-')+l.key&&same(d.requires,l.requires),'报告未绑定原租约。')}
     else ensure(d.dispatchKey===null&&d.origin==='user-authorized-lead-refresh','报告没有实际派单或获准刷新来源。')
     if(d.role==='expert')ensure(knownVerdicts.includes(d.payload.verdict)&&!Object.hasOwn(d.payload,'recommendation'),'格式 4 Expert 只保存一个 verdict。')
     if(d.role==='challenger')ensure(['accept','rework','escalate'].includes(d.payload.recommendation)&&d.payload.verdict===undefined,'Challenger 报告结论损坏。')
     if(d.role==='owner'&&(d.effect==='recordRecheck'||d.payload.outcome==='blocked'))ensure(Array.isArray(d.files)&&!d.files.length&&!d.payload.paths?.length,'纯复验或 blocked 不得登记材料。')
     versions.set(d.reportId,d)
   }
   if(e.type==='seal-delegated'){
     const card=cards.get(d.selection?.decisionId),authors=card?.sealClaims?.material.flatMap(m=>m.authorRefs??[]),role=d.signer?.role,session=d.signer?.bindingRef
     const bound=role==='Lead'?journal[0].detail.creation.leadSession===session:[...dispatches.values()].some(x=>x.stageEntrySeq===entry&&x.role===role?.toLowerCase()&&registry.mappings?.[x.key]===session)
     ensure(card?.kind==='human-gate'&&!answers.has(card.decisionId)&&d.taskInstance===instance&&d.stageEntrySeq===entry&&text(d.delegationRef)&&!delegations.has(d.delegationRef)&&!([...delegations.values()].some(x=>x.selection.decisionId===card.decisionId&&!closed.has(x.delegationRef)))&&same(card.sealClaims,d.claims)&&same(authors,d.authors)&&authors?.length&&authors.every(a=>a.proof==='host-bound'&&a.bindingRef!==session)&&['Lead','Challenger','Expert'].includes(role)&&bound&&d.signer.proof==='host-bound'&&d.signer.taskInstance===instance&&d.source.kind==='callerReported'&&text(d.source.quote)&&card.choices.some(c=>c.grant==='accept-stage'&&same(choiceSelection(card,c),d.selection)),'具名委派缺真实原卡、人授或独立绑定。')
     delegations.set(d.delegationRef,d)
   }
   if(e.type==='seal-issued'){
     ensure(d.schemaVersion==='lease/1'&&d.fingerprint===digestValue({purpose:d.purpose,subject:d.subject,material:d.material,requires:d.requires}),'验收封条原件损坏。')
     if(d.signedBy.role!=='Human'){
       const delegation=delegations.get(d.source.delegationRef)
       ensure(delegation&&!closed.has(delegation.delegationRef)&&same(delegation.signer,d.signedBy)&&same(delegation.selection,d.actualChoice)&&same(delegation.claims,{purpose:d.purpose,subject:d.subject,material:d.material,requires:d.requires})&&journal.slice(e.seq,e.commit.baseSeq+e.commit.count).some(x=>x.type==='delegation-consumed'&&x.detail.delegationRef===delegation.delegationRef&&x.detail.sealId===d.sealId),'封条缺本次实际独立委派及同批唯一消费。')
     }else ensure(d.source.kind==='humanChoice'&&!d.source.delegationRef,'Human 封条不能冒充委派。')
     lastSeal=e
   }
   if(['delegation-revoked','delegation-consumed'].includes(e.type)){
     ensure(delegations.has(d.delegationRef)&&!closed.has(d.delegationRef),'委派不存在或已经用完。')
     if(e.type==='delegation-consumed')ensure(lastSeal?.commit?.id===e.commit.id&&lastSeal.detail.sealId===d.sealId&&lastSeal.detail.source.delegationRef===d.delegationRef,'委派消费不属于同批实际封条。')
     else ensure(d.source?.kind==='callerReported'&&text(d.source.quote),'撤回委派须有本次原话。')
     closed.add(d.delegationRef)
   }
 }
}
