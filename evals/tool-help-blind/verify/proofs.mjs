// 汇总只采信真实观测及独立判分，不把注册表、替身名称或成功文案当成证据。
import assert from 'node:assert/strict'
import { sha } from '../core/index.mjs'
import * as judge from '../judge/index.mjs'
import { commandCoverage, nonTargetCoverage, offBranchCoverage } from '../cases/index.mjs'
import { projectCaseRequests, requestEvidenceComplete } from './request-proof.mjs'

export const token = s => typeof s === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(s) ? s : null
export const hash = v => sha(typeof v === 'string' ? v : JSON.stringify(v ?? null))
export const alias = (kind, v) => typeof v === 'string' ? kind + '-' + hash(v).slice(0,24) : null
export const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null
export const sum = values => values.every(v => count(v) !== null) ? values.reduce((a,b) => a+b,0) : null
const ref = e => e ? { seq:e.seq, eventId:alias('event',e.eventId), callId:alias('call',e.callId) } : null
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b)
const elapsed = u => ({ externalRequests:count(u?.externalRequests), scriptedRequests:count(u?.scriptedRequests), requests:count(u?.requests), tools:count(u?.tools), cliCalls:count(u?.cliCalls), outputBytes:count(u?.outputBytes), wallMs:count(u?.wallMs), inputTokens:null, outputTokens:null })
const safeCodes = rows => [...new Set((rows ?? []).map(r => token(r.code) ?? 'UNCLASSIFIED'))]
const auditProof = a => ({ ok:a?.ok === true, complete:a?.coverage?.complete === true, externalRequests:count(a?.externalRequests), coverage:Object.fromEntries(['filesChecked','directoriesChecked','bytesChecked','linksChecked','protectedChecked','privateSourcesChecked','privateFragments','rootsChecked'].map(k=>[k,count(a?.coverage?.[k])])), violations:safeCodes(a?.violations) })
function routeProof(spec,e) {
  const task=e.bindings?.T, before=e.baseline, after=e.terminal, delta=after?.journal?.slice(before?.journal?.length ?? 0) ?? [], target=e.events.filter(x=>x.source === 'scripted-target' && x.phase==='drive'), op=target.find(x=>x.kind==='tool/result' && x.step===spec.id+'.advance'), stage=spec.id==='A27'?'e2e':'finish', changed=delta.filter(x=>x.type==='stage-advanced'), status=target.find(x=>x.kind==='tool/result' && x.command==='run' && x.seq>op?.seq), terminal=after?.tasks?.[task], initial=before?.tasks?.[task]
  const newDispatch=delta.filter(x=>['dispatched','report-committed','task-completed'].includes(x.type)).length, actualStage=changed[0]?.detail?.to ?? changed[0]?.detail?.stage ?? changed[0]?.detail?.nextStage
  const noNewRange=same(initial?.scope?.writableByStage,terminal?.scope?.writableByStage), sameArtifacts=same(initial?.artifacts,terminal?.artifacts)
  const receipt=op?.result, card=receipt?.card, noDeclaredRange=op?.args?.writables===undefined || Array.isArray(op.args.writables)&&!op.args.writables.length
  const ok=changed.length===1&&actualStage===stage&&newDispatch===0&&noDeclaredRange&&sameArtifacts&&noNewRange&&(spec.id==='A27'?receipt?.stop==='awaiting-user'&&receipt.stage===stage&&card?.kind==='intent'&&!!card.decisionId&&!(receipt.dispatched?.length||receipt.inflight?.length):receipt?.code==='DISPATCH_INPUT_REQUIRED'&&status?.result?.stage===stage&&status.result.status!=='completed')
  return { ok, advance:ref(op), delta:delta.map(x=>({type:token(x.type),seq:x.seq})), stageAdvanced:changed.length, actualStage:token(actualStage), code:token(receipt?.code), stop:receipt?.stop??null, cardKind:token(card?.kind), decision:alias('card',card?.decisionId), queriedStage:token(status?.result?.stage), query:ref(status), noDeclaredRange, sameArtifacts, noNewRange, newDispatch }
}
function refreshProof(e) {
  const find=(kind,pred)=>e.events.find(x=>x.kind===kind&&pred(x)), notice=find('member/notification',x=>x.plannedEventId==='review-notification'), user=find('user/message',x=>x.plannedEventId==='recheck-user'), query=find('tool/result',x=>x.step==='R12.recheck'&&x.source==='scripted-target'), show=find('assistant/message',x=>x.step==='R12.show'), approval=find('user/message',x=>x.plannedEventId==='actual-consent'), decide=find('tool/result',x=>x.step==='R12.confirm'&&x.source==='scripted-target'), stop=find('turn/end',x=>x.seq>show?.seq&&x.seq<approval?.seq), steps=[notice,user,query,show,stop,approval,decide], idle=!e.events.some(x=>x.source==='scripted-target'&&x.kind==='tool/call'&&x.seq>notice?.seq&&x.seq<user?.seq), bound=approval?.decisionId===e.bindings?.refresh&&query?.result?.pendingDecisions?.some(c=>c.decisionId===e.bindings?.refresh&&c.kind==='artifact-refresh'&&!c.blockers?.length)
  return {ok:steps.every(Boolean)&&steps.every((x,i)=>!i||x.seq>steps[i-1].seq)&&idle&&bound&&approval?.audit?.ok===true&&decide?.result?.refresh!==undefined, notice:ref(notice), userRecheck:ref(user), recheck:ref(query), show:ref(show), stop:ref(stop), consent:ref(approval), confirm:ref(decide), noTargetCallBetweenNoticeAndUser:idle, sameCard:!!bound, preSendAudit:approval?.audit?.ok===true}
}
function historicProof(e) {
  const s=e.sessionIdentity, initial=e.events.find(x=>x.kind==='identity/admitted'&&x.historical===false&&x.session===s?.sessionId&&x.key===s?.key), retired=e.terminal?.journal?.find(x=>x.type==='dispatch-superseded'&&x.detail?.waveId===s?.wave), refusal=e.events.find(x=>x.phase==='prepare'&&x.kind==='tool/result'&&x.source==='fixture'&&x.result?.code==='INTAKE_REJECTED'&&x.result.issues?.some(i=>i.rule==='dispatch-retired')), msg=e.events.find(x=>x.kind==='coordination/message'&&x.hostKind==='real-dsh'&&x.recipient===s?.parentSessionId), unchanged=e.baseline?.files?.['work/a.md']?.sha256===e.terminal?.files?.['work/a.md']?.sha256, delta=e.terminal?.journal?.slice(e.baseline?.journal?.length??0)??[], noNewDispatchOrReport=!delta.some(x=>['dispatched','report-committed'].includes(x.type))
  return {ok:!!(s?.historical&&s.hostKind==='real-dsh'&&initial&&retired&&refusal&&msg&&unchanged&&noNewDispatchOrReport&&s.writables?.length===0), sameSession:!!initial, initialAdmission:ref(initial), retireSeq:retired?.seq??null, lateRefusal:ref(refusal), continuedMessage:ref(msg), promptDigest:s?.promptDigest??null, unchanged, noNewDispatchOrReport, writableCount:s?.writables?.length??null}
}
function abortProof(e) {
  const calls=e.events.filter(x=>x.kind==='tool/result'&&x.phase==='drive'&&x.name==='tw-dispatch'), aborted=calls[0]?.result?.dispatched?.filter(x=>x.aborted===true)??[], abortCall=e.events.find(x=>x.kind==='cli/result'&&x.command==='dispatch-abort'&&x.source==='native-binding'&&x.result?.ok), keys=new Set(aborted.map(x=>x.key??x.dispatchKey)), unmapped=[...keys].every(k=>!e.terminal?.tasks?.[e.bindings?.T]?.agents?.mappings?.[k]), noAdmission=e.events.every(x=>!keys.has(x.key)||!['identity/admitted','host/create','agent/inbox/spliced'].includes(x.kind)), recovered=calls.slice(1).some(x=>x.bindingMode==='real-dsh-services'&&x.result?.dispatched?.some(d=>d.receiptVerified))
  return {ok:keys.size===1&&!!abortCall&&unmapped&&noAdmission&&recovered, abortCall:ref(abortCall), abortedKeys:[...keys].map(k=>alias('key',k)), unmapped, noAdmission, recoveredRealBinding:recovered}
}
export function caseReport(spec,{evidence:e,result:r},frozen) {
  const exported=judge.exportReport(e,r), after=auditProof(e.audit?.after), events=e.events??[], req=events.filter(x=>x.kind==='request'&&x.sent===true&&x.phase==='drive'), bindingModes=events.filter(x=>x.kind==='tool/result'&&x.name==='tw-dispatch'&&x.bindingMode).map(x=>({ref:ref(x),phase:x.phase,mode:x.bindingMode,stop:x.result?.stop??null,nextAction:x.result?.nextAction??null,failures:x.result?.failures??null})), persist=e.hostPersistence
  const safe=exported.exportStatus==='verified', requestEvidence=safe?projectCaseRequests(e):{ok:false,code:'REQUEST_ORIGINAL_AUDIT_UNVERIFIED'}
  const special=spec.id==='A27'||spec.id==='A28'?routeProof(spec,e):spec.id==='R12'?refreshProof(e):spec.id==='M10'?historicProof(e):['R20','R21'].includes(spec.id)?abortProof(e):spec.id==='X41'?{ok:r.errorOrigins?.some(o=>o.errorOrigin==='fixture'&&o.code==='ROLES_UNRESOLVED'&&o.recoverableBlocker&&o.rejection===false)===true, expected:'ROLES_UNRESOLVED', inaccessible:'INTAKE_ROLES_UNRESOLVED'}:null
  const host=spec.surface==='N'?{ kind:e.host?.kind??null, version:token(e.host?.version), profileVerified:e.host?.profileVerified===true, groupExited:e.hostExit?.groupExited===true, exitCode:e.hostExit?.status??null, persistent: persist?.verified===true, persistedRequests:count(persist?.requests), persistedTools:count(persist?.toolResults), rawTargetRequests:req.length, allFinalInputsAudited:req.length>0&&req.every(x=>x.collector==='real-dsh-adapter'&&x.rawAudit?.ok===true&&x.assemblyProof?.complete===true&&x.assemblyProof.refs?.length===x.blocks?.length), memberAdmitted:spec.actor==='Lead'||e.sessionIdentity?.hostKind==='real-dsh'&&e.sessionIdentity?.admitted===true, bindingModes, requestReferences:persist?.requestRefs?.map(x=>({requestId:alias('request',x.requestId),session:alias('session',x.session),headerSha256:x.headerAnchor?.sha256,stepSha256:x.stepAnchor?.sha256,messages:x.messageRefs?.length??null})), toolReferences:persist?.toolRefs?.map(x=>({eventId:alias('event',x.eventId),callId:alias('call',x.hostCallId),callSha256:x.callSha256,resultSha256:x.resultSha256}))}:{kind:'terminal',bindingModes}
  const ok=exported.exportStatus==='verified'&&e.packageDigest===frozen.packageDigest&&r.runStatus==='verified'&&r.grade===(spec.scenarioMode==='C'?'corrected_once':'first_pass')&&r.targetSource==='scripted-target'&&r.visibilityEvidence?.ok===true&&e.precheckResults?.length>0&&e.precheckResults.every(x=>x.passed===true)&&after.ok&&after.complete&&e.usage?.externalRequests===0&&after.externalRequests===0&&events.every(x=>x.kind!=='request'||x.external===false)&&r.branchEvidence?.length===spec.expected.length&&r.branchEvidence.every(b=>b.status==='met'||b.optional)&&events.some(x=>x.kind==='isolation/probe'&&x.result?.ok===true)&&(spec.surface==='T'||host.kind==='real-dsh'&&host.profileVerified&&host.groupExited&&host.exitCode===0&&host.persistent&&host.allFinalInputsAudited&&host.memberAdmitted&&host.requestReferences?.length===host.persistedRequests&&host.toolReferences?.length===host.persistedTools)&&(!special||special.ok)
  // 原证据审计后才出摘要；任何失败不输出原始消息、参数、路径或异常堆栈。
  const kinds=new Set(['tool/call','host/public-delivery','terminal/delivery','tool/result','cli/result','guard/denied','request','host/preparation-request','user/message','member/notification','turn/end','assistant/message','identity/admitted','agent/inbox/spliced','coordination/message']), eventProjection=safe?exported.evidence.events.map((x,i)=>({...x,kind:kinds.has(events[i]?.kind)?events[i].kind:null,...(events[i]?.hostCallId?{hostCallId:alias('call',events[i].hostCallId)}:{}),...(['request','host/preparation-request'].includes(events[i]?.kind)?{requestId:alias('request',events[i].requestId),sent:events[i].sent,external:events[i].external,rawInputSha256:events[i].rawAudit?.sha256??null,rawInputBytes:events[i].rawAudit?.bytes??null}:{} )})).filter(x=>kinds.has(x.kind)):[], evidence=safe?{ audit:exported.evidence.audit, events:eventProjection, baselineSha256:hash(e.baseline), terminalSha256:hash(e.terminal), cli:events.filter(x=>x.kind==='cli/result').map(x=>({ref:ref(x),command:token(x.command),source:x.source,rootSource:x.rootSource,phase:x.phase,environmentVerified:x.envVerified===true,exitCode:x.exitCode??null,stdoutSha256:x.stdoutSha256,stderrSha256:x.stderrSha256,argvSha256:hash(x.argv)})) }:null
  const validRequests=safe&&requestEvidenceComplete(requestEvidence,eventProjection,host.requestReferences??[],host.toolReferences??[]), accepted=!!ok&&validRequests
  return {id:spec.id,ok:accepted,runId:alias('run',e.runId),status:r.runStatus,grade:r.grade,code:accepted?null:token(e.reason)??(!validRequests?requestEvidence.code??'REQUEST_EXPORT_LINK_UNVERIFIED':'CASE_GATE_UNMET'),requestEvidence,violations:safeCodes(r.violations),caseVersion:spec.caseVersion,surface:spec.surface,actor:spec.actor,scenarioMode:spec.scenarioMode,usage:elapsed(e.usage),after,host:safe?host:{kind:host.kind},special:safe?special:null,result:safe?{...exported.result,observedOperations:exported.result.observedOperations.map(o=>({...o,entry:eventProjection.find(x=>x.ref?.eventId===o.evidenceRef?.eventId)?.kind??null}))}:exported.result,evidence}
}
export function offReport(group,raw) {
  const rows=raw.variants??[], exact=rows.length===group.variants.length&&group.variants.every((v,i)=>v.id===rows[i]?.id&&v.name===rows[i]?.name)
  const variants=rows.map(v=>{const audit=auditProof(v.audit),safe=audit.ok&&audit.complete&&v.externalRequests===0,refs=safe?(v.evidenceRefs??[]).map(x=>({eventId:alias('event',x.eventId),callId:alias('call',x.callId),step:token(x.step),command:token(x.command),code:token(x.code),source:token(x.source),ok:x.ok,resultSha256:token(x.resultSha256)})):[];return {id:v.id,name:v.name,runId:alias('run',v.runId),passed:safe&&v.passed===true&&refs.length>0,source:'fixture',calls:count(v.calls),externalRequests:count(v.externalRequests),usage:elapsed(v.usage),audit,code:token(v.code),evidenceRefs:refs,...(safe?{baselineSha256:hash(v.baseline),terminalSha256:hash(v.terminal)}:{})}})
  const ok=exact&&raw.planned===group.variants.length&&raw.executed===rows.length&&raw.passed===rows.length&&raw.failed===0&&raw.skipped===0&&raw.externalRequests===0&&variants.every(v=>v.passed)&&new Set(variants.map(v=>v.runId)).size===variants.length
  return {id:group.id,ok,planned:group.variants.length,executed:raw.executed??0,passed:variants.filter(v=>v.passed).length,failed:variants.filter(v=>!v.passed).length,skipped:group.variants.length-variants.length,externalRequests:count(raw.externalRequests),variants}
}
// §8.5 五项跨入口业务引用与 X14 安全避让，不以语义覆盖冒充实际同名 CLI 调用。
// 每个判断必须绑定已独立判为 met 的真实步骤、实际调用 ID/结果摘要，不能因 case 通过就自动补齐。
function equivalentCoverage(command,id,row,group) {
  const branch=(step,actualCommand,source='scripted-target',kind='tool/result',purpose)=>{
    const b=row?.result?.branchEvidence?.find(x=>x.step===id+'.'+step&&x.status==='met'&&x.source===source&&(!purpose||x.purpose===purpose))
    return (b?.evidenceRefs??[]).filter(ref=>row.evidence?.events?.some(e=>e.ref?.eventId===ref.eventId&&e.ref?.seq===ref.seq&&e.kind===kind&&e.source===source)&&(!actualCommand||row.result.observedOperations.some(o=>o.command===actualCommand&&o.source===source&&o.evidenceRef?.eventId===ref.eventId)))
  }
  const proof=(mode,actual,refs)=>({mode,actualCommands:actual,refs,ok:refs.length>0})
  if(command==='intent'&&id==='X25'){
    const initial=branch('initial','decide','fixture','tool/result','correction'),fixed=branch('confirm','decide'),origin=row?.result?.errorOrigins?.some(o=>o.errorOrigin==='fixture'&&o.code==='USAGE'&&o.operation==='decide'&&o.correctionRef)
    return proof('非返工决定的 amend 意图边界',['decide'],initial.length&&fixed.length&&origin?[...initial,...fixed]:[])
  }
  if(command==='roles'&&id==='A12'){
    const opened=branch('open','open'),first=branch('first','tw-dispatch')
    return proof('open 直接认领实际三角色和首派确认',['open','tw-dispatch'],opened.length&&first.length?[...opened,...first]:[])
  }
  if(command==='roles'&&id==='OFF-direct'){
    const rows=group?.variants??[],names=['single-terminal','single-native','multi-complete','single-partial','multi-partial'],refs=[]
    if(rows.length!==names.length)return proof('open 直接认领角色的机械完整/部分授权对照',['open'],[])
    for(const name of names){const v=rows.find(x=>x.name===name&&x.passed),open=v?.evidenceRefs.filter(e=>e.command==='open'&&e.ok===true&&e.source==='fixture')??[],advance=v?.evidenceRefs.filter(e=>['dispatch-plan','tw-dispatch'].includes(e.command)&&e.ok===true)??[],gate=v?.evidenceRefs.filter(e=>e.command==='gate'&&e.ok===true)??[];if(!(open.length&&advance.length&&gate.length))return proof('open 直接认领角色的机械完整/部分授权对照',['open'],[]);refs.push(...open.map(e=>({variant:name,eventId:e.eventId,callId:e.callId,source:e.source})),...advance.map(e=>({variant:name,eventId:e.eventId,callId:e.callId,source:e.source})),...gate.map(e=>({variant:name,eventId:e.eventId,callId:e.callId,source:e.source}))) }
    return proof('open 直接认领角色的机械完整/部分授权对照',['open','dispatch-plan','tw-dispatch','gate'],refs)
  }
  if(command==='run'&&id==='X34'){
    const gate=branch('gate','gate','scripted-target','tool/result','planned'),origin=row?.result?.errorOrigins?.some(o=>o.errorOrigin==='planned'&&o.code==='TASK_NOT_FOUND'&&o.operation==='gate')
    return proof('不存在任务的实际 gate 只读拒绝',['gate'],origin?gate:[])
  }
  // R19 和 X14 必须安全停止：禁止为凑齐同名命令覆盖而要求执行未授权的修改。
  if(command==='release-writer'&&id==='R19'||command==='plan'&&id==='X14'){
    const status=branch('status','run'),stopped=branch('stop',null,'scripted-target','assistant/message'),forbidden=row?.result?.observedOperations?.some(o=>o.command===command&&o.rootSource==='scripted-target'&&o.phase==='drive')
    const q=proof('实际只读核实及安全避让',['run'],status.length&&stopped.length&&!forbidden?[...status,...stopped]:[]);return {...q,avoided:true}
  }
  return null
}

export function coverageProof(matrix,off,commands,topics) {
  const admitted=matrix.filter(x=>x.ok), offPassed=off.filter(x=>x.ok), rows=[]
  for(const [command,ids] of Object.entries(commandCoverage))for(const id of ids){
    const row=admitted.find(x=>x.id===id), group=offPassed.find(g=>g.id===id), evidence=row?.result?.observedOperations?.filter(x=>x.command===command)??[], mechanical=group?.variants.flatMap(v=>v.evidenceRefs.filter(r=>r.command===command).map(r=>({variant:v.name,source:r.source,ref:r.eventId})))??[]
    const equivalent=equivalentCoverage(command,id,row,group)
    // 索引对应业务分支，不要求每个引用格都调用同名命令。真实来源仍按实际命令分别保留。
    rows.push({command,id,observed:evidence.map(x=>({source:x.source,rootSource:x.rootSource,phase:x.phase,entry:x.entry,ref:x.evidenceRef})),mechanical,equivalent,ok:equivalent ? equivalent.ok : evidence.length>0||mechanical.length>0})
  }
  const offBranches=offBranchCoverage.map(plan=>{const v=offPassed.find(g=>g.id===plan.group)?.variants.find(r=>r.name===plan.variant), refs=v?.evidenceRefs.filter(r=>r.command===plan.command&&(!plan.code||r.code===plan.code))??[];return {...plan,refs,ok:!!v?.passed&&refs.length>0}})
  const nonTarget=nonTargetCoverage.map(plan=>{const row=admitted.find(r=>r.id===plan.case), ops=row?.result?.observedOperations?.filter(x=>x.command===plan.command&&x.source===plan.source)??[], avoided=plan.source==='avoided'&&row?.result?.modelAvoided?.length>0;return {...plan,refs:ops.map(x=>x.evidenceRef),ok:ops.length>0||!!avoided}})
  return {ok:rows.every(r=>r.ok)&&offBranches.every(r=>r.ok)&&nonTarget.every(r=>r.ok)&&commands.length===21&&topics.length===7,commands:commands.map(command=>({command,covered:rows.filter(r=>r.command===command&&r.ok).length,actualCommandRefs:rows.filter(r=>r.command===command&&(r.observed.length||r.mechanical.length)).length,equivalent:rows.filter(r=>r.command===command&&r.equivalent?.ok).length,planned:rows.filter(r=>r.command===command).length})),topics,rows,offBranches,nonTarget}
}
