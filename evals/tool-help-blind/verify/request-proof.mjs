// §7.1A 正式留存：在原可信 EvidenceBundle / 实际探针审核回执仍在场时投影，绝不从历史计数补造。
// 这里只复核采集、审核与持久化的证据接缝；不改变模型可见面、产品行为或独立判分。
import {digest,fingerprint,nonempty,same} from '../judge/shared.mjs'

const hash=x=>fingerprint(x).sha256
const alias=(kind,x)=>nonempty(x)?kind+'-'+hash(x).slice(0,24):null
const integer=x=>Number.isSafeInteger(x)&&x>=0
const token=x=>typeof x==='string'&&/^[A-Za-z0-9_.:/-]{1,128}$/.test(x)?x:null
const isRequest=e=>['request','host/preparation-request'].includes(e.kind)
const key=(session,request)=>session+'\0'+request
const need=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code})}
const unique=(rows,select,code)=>{need(Array.isArray(rows),code);const m=new Map();for(const r of rows){const k=select(r);need(nonempty(k)&&!m.has(k),code);m.set(k,r)}return m}
const codes=rows=>(rows??[]).map(v=>token(v.code)??'UNCLASSIFIED')
const eventRef=e=>({eventId:alias('event',e.eventId),seq:e.seq,session:alias('session',e.session),callId:alias('call',e.callId),hostCallId:alias('call',e.hostCallId),kind:token(e.kind),source:token(e.source),phase:token(e.phase)})
const anchor=(a,type)=>{need(a?.type===type&&integer(a.index)&&digest(a.sha256),'REQUEST_ANCHOR_MISSING');return {type,index:a.index,seq:integer(a.seq)?a.seq:null,sha256:a.sha256}}
const blockOk=b=>integer(b?.index)&&token(b.kind)&&digest(b.sourceRef)&&integer(b.bytes)&&digest(b.sha256)
const receiptRef=a=>({runId:alias('run',a.ref.runId),id:token(a.ref.id),session:alias('session',a.ref.session),requestId:alias('request',a.ref.requestId)})
function auditProjection(a,scope,{actual,summary,allowBlocked=false}={}){
  need(a?.before==='request'&&Object.keys(scope).every(k=>a.ref?.[k]===scope[k])&&typeof a.ok==='boolean'&&Array.isArray(a.violations)&&(allowBlocked||a.ok&&a.violations.length===0)&&a.ok===(a.violations.length===0)&&integer(a.bytes)&&digest(a.sha256)&&Array.isArray(a.blocks)&&a.blocks.length>0,'REQUEST_RECEIPT_MISSING')
  if(actual){
    const size=fingerprint(actual.finalInput)
    need(a.sha256===size.sha256&&a.bytes===size.bytes&&actual.blocks?.length===a.blocks.length&&same(actual.finalInput,actual.blocks.map(b=>b.content)),'REQUEST_RECEIPT_BYTES_MISMATCH')
  }
  if(summary)need(summary.bytes===a.bytes&&summary.sha256===a.sha256&&summary.blocks?.length===a.blocks.length,'PROBE_RECEIPT_SUMMARY_MISMATCH')
  const blocks=a.blocks.map((b,i)=>{
    need(blockOk(b)&&b.index===i,'REQUEST_BLOCK_PROOF_MISSING')
    if(actual){const src=actual.blocks[i],size=fingerprint(src.content);need(nonempty(src.sourceId)&&b.kind===src.kind&&b.sourceRef===hash(src.sourceId)&&b.bytes===size.bytes&&b.sha256===size.sha256,'REQUEST_BLOCK_PROOF_MISMATCH')}
    if(summary)need(summary.blocks[i]?.kind===b.kind&&summary.blocks[i]?.sha256===b.sha256,'PROBE_BLOCK_PROOF_MISMATCH')
    return {index:i,kind:b.kind,sourceRef:b.sourceRef,bytes:b.bytes,sha256:b.sha256}
  })
  return {ref:receiptRef(a),before:a.before,ok:a.ok,violations:codes(a.violations),bytes:a.bytes,sha256:a.sha256,receiptSha256:hash(a),blockCount:a.blocks.length,blocks}
}
function projectLogical(e,row,catalog,events,receiptRows){
  const scope={runId:e.runId,id:e.id,session:row.session,requestId:row.requestId},a=row.audit
  need(receiptRows.has(key(row.session,row.requestId))&&same(receiptRows.get(key(row.session,row.requestId)),a),'LOGICAL_AUDIT_REGISTRY_MISMATCH')
  const audit=auditProjection(a,scope,{actual:row})
  for(const [i,b] of row.blocks.entries()){
    const out=audit.blocks[i],declared=catalog.get(b.sourceId)
    if(declared){need(declared.kind===b.kind&&declared.bytes===out.bytes&&declared.sha256===out.sha256,'LOGICAL_STATIC_SOURCE_MISMATCH');out.origin={type:'static',sourceRef:out.sourceRef}}
    else{const original=events.get(b.sourceId)??(b.sourceId.endsWith('/refusal')?events.get(b.sourceId.slice(0,-8)):null);need(original&&original.runId===row.runId&&original.id===row.id&&integer(original.seq)&&original.seq<row.seq,'LOGICAL_EVENT_SOURCE_MISSING');out.origin={type:'event',sourceRef:out.sourceRef,...eventRef(original)}}
  }
  return audit
}
function rawSource(b,session){
  const prefix='session/'+session+'/message/'
  if(b.sourceId.startsWith(prefix)){
    const i=Number(b.sourceId.slice(prefix.length)),m=b.content,sourceKind=typeof m?.source==='string'?m.source:m?.source?.kind
    need(integer(i)&&b.sourceId===prefix+i&&token(sourceKind)&&token(m.role),'RAW_MESSAGE_SOURCE_INVALID')
    return {type:'message',index:i,sourceKind,role:m.role,messageId:alias('message',m.id),callId:alias('call',m.source?.callId),toolCalls:(m.content??[]).filter(x=>x.type==='tool-call').map(x=>alias('call',x.id))}
  }
  if(b.sourceId.startsWith('schema/')){need(b.sourceId==='schema/'+b.content?.name&&token(b.content.name),'RAW_SCHEMA_SOURCE_INVALID');return {type:'schema',tool:b.content.name}}
  need(b.sourceId==='actual-tool-history','RAW_BLOCK_SOURCE_UNKNOWN');return {type:'tool-history'}
}
function projectHost(e,row,logical,persisted,steps){
  const prep=row.kind==='host/preparation-request',raw=row.hostAssembly,p=prep?{complete:raw?.complete,rawSha256:row.hostAssemblySha256,rawBlockCount:raw?.blocks?.length,logicalBlockCount:0,refs:[],stepAnchor:row.stepAnchor,headerAnchor:row.headerAnchor}:row.assemblyProof
  const scope={runId:e.runId,id:e.id,session:row.session,requestId:row.requestId}
  need(raw&&raw.complete===true&&Object.keys(scope).every(k=>raw[k]===scope[k])&&p?.complete===true&&Array.isArray(p.refs)&&p.rawBlockCount===raw.blocks?.length&&p.logicalBlockCount===(logical?.blockCount??0)&&p.refs.length===p.logicalBlockCount,'REAL_INPUT_ASSEMBLY_PROOF_MISSING')
  const audit=auditProjection(row.rawAudit,scope,{actual:raw})
  need(p.rawSha256===audit.sha256,'REAL_INPUT_ASSEMBLY_DIGEST_MISMATCH')
  const persistedRow=persisted.get(key(row.session,row.requestId)),step=anchor(p.stepAnchor,'step/start'),header=anchor(p.headerAnchor,'request/header')
  need(persistedRow&&same(step,anchor(persistedRow.stepAnchor,'step/start'))&&same(header,anchor(persistedRow.headerAnchor,'request/header')),'REQUEST_PERSISTENCE_ANCHOR_MISMATCH')
  const stepKey=key(row.session,String(step.index));need(!steps.has(stepKey),'REQUEST_PERSISTENCE_STEP_REUSED');steps.add(stepKey)
  const rawById=unique(raw.blocks,b=>b.sourceId,'RAW_SOURCE_DUPLICATE'),messages=unique(persistedRow.messageRefs,x=>x.rawSourceId,'PERSISTED_MESSAGE_REF_MISSING')
  let nMessages=0
  for(const [i,b] of raw.blocks.entries()){
    const out=audit.blocks[i],source=rawSource(b,row.session);out.origin=source
    if(source.type==='message'){
      const m=messages.get(b.sourceId);need(m&&integer(m.eventIndex)&&digest(m.eventSha256),'REQUEST_MESSAGE_PERSISTENCE_MISSING');source.persisted={eventIndex:m.eventIndex,eventSha256:m.eventSha256};nMessages++
    }else need(!messages.has(b.sourceId),'UNEXPECTED_NONMESSAGE_PERSISTENCE')
  }
  need(nMessages===messages.size,'REQUEST_MESSAGE_PERSISTENCE_COUNT_MISMATCH')
  const map=p.refs.map((x,i)=>{
    const b=row.blocks[i],out=logical.blocks[i];need(x.sourceId===b.sourceId&&x.sha256===out.sha256&&Array.isArray(x.path),'LOGICAL_ASSEMBLY_REF_MISMATCH')
    const many=x.mode==='schemas',ids=many?x.rawSourceIds:[x.rawSourceId]
    need(Array.isArray(ids)&&ids.length>0&&new Set(ids).size===ids.length&&ids.every(id=>rawById.has(id)),'LOGICAL_ASSEMBLY_RAW_REF_MISSING')
    const rawIndexes=ids.map(id=>raw.blocks.findIndex(b=>b.sourceId===id)),rawSourceRefs=ids.map(id=>hash(id));let fragment
    if(many){need(x.path.length===0&&x.rawSourceId===null&&ids.every(id=>id.startsWith('schema/')),'LOGICAL_SCHEMA_REF_INVALID');fragment=ids.map(id=>rawById.get(id).content);need(same(fragment,b.content),'LOGICAL_SCHEMA_REF_MISMATCH')}
    else {
      need(['included-l0','text','json','tool-call'].includes(x.mode)&&x.path[0]==='content'&&integer(x.path[1])&&(x.mode==='tool-call'?x.path.length===2:x.path.length===3&&x.path[2]==='text'),'LOGICAL_ASSEMBLY_PATH_INVALID')
      const original=rawById.get(ids[0]);fragment=original.content;for(const k of x.path){need(fragment&&Object.hasOwn(fragment,k),'LOGICAL_ASSEMBLY_PATH_MISSING');fragment=fragment[k]}
      if(x.mode==='included-l0')need(b.sourceId==='frozen/l0'&&original.content.role==='system'&&typeof fragment==='string'&&typeof b.content==='string'&&fragment.includes(b.content),'LOGICAL_ASSEMBLY_FRAGMENT_MISMATCH')
      else if(x.mode==='text')need(typeof fragment==='string'&&fragment===b.content,'LOGICAL_ASSEMBLY_FRAGMENT_MISMATCH')
      else if(x.mode==='json'){need(typeof fragment==='string'&&same(JSON.parse(fragment),b.content),'LOGICAL_ASSEMBLY_FRAGMENT_MISMATCH');if(x.hostCallId!==undefined)need(original.content.source?.callId===x.hostCallId&&out.origin.hostCallId===alias('call',x.hostCallId),'LOGICAL_TOOL_RESULT_CALL_MISMATCH')}
      else need(fragment?.type==='tool-call'&&fragment.id===x.hostCallId&&out.origin.hostCallId===alias('call',x.hostCallId)&&fragment.name===b.content.name&&same(typeof fragment.arguments==='string'?JSON.parse(fragment.arguments):fragment.arguments,b.content.args),'LOGICAL_TOOL_CALL_MISMATCH')
      if(x.messageId!=null)need(original.content.id===x.messageId,'LOGICAL_ASSEMBLY_MESSAGE_MISMATCH')
    }
    return {logicalIndex:i,sourceRef:out.sourceRef,sha256:x.sha256,mode:x.mode,rawIndexes,rawSourceRefs,path:x.path.slice(),fragment:fingerprint(fragment),hostCallId:alias('call',x.hostCallId),messageId:alias('message',x.messageId)}
  })
  return {rawAudit:audit,assemblyProof:prep?null:{complete:p.complete,rawSha256:p.rawSha256,rawBlockCount:p.rawBlockCount,logicalBlockCount:p.logicalBlockCount,refs:map},persistence:{mode:'cold-read',stepAnchor:step,headerAnchor:header,messageCount:nMessages}}
}
const countsOf=rows=>({attempts:rows.length,target:rows.filter(r=>r.kind==='request').length,preparation:rows.filter(r=>r.kind==='host/preparation-request').length,real:rows.filter(r=>r.rawAudit).length,sent:rows.filter(r=>r.sent===true).length,blocked:rows.filter(r=>r.sent===false).length,logicalBlocks:rows.reduce((n,r)=>n+(r.logicalAudit?.blocks.length??0),0),rawBlocks:rows.reduce((n,r)=>n+(r.rawAudit?.blocks.length??0),0),mappedLogicalBlocks:rows.reduce((n,r)=>n+(r.assemblyProof?.refs.length??0),0),persistedMessages:rows.reduce((n,r)=>n+(r.persistence?.mode==='cold-read'?r.persistence.messageCount:0),0)})
export function projectCaseRequests(e){
  try{
    need(e.audit?.after?.ok===true&&e.audit.after.coverage?.complete===true,'REQUEST_ORIGINAL_AUDIT_UNVERIFIED')
    const events=unique(e.events,x=>x.eventId,'REQUEST_EVENT_INVENTORY_INVALID'),catalog=unique(e.inputSources,x=>x.sourceId,'REQUEST_STATIC_SOURCE_INVENTORY_INVALID'),actual=e.events.filter(isRequest),real=e.surface==='N',p=e.hostPersistence,seen=new Set(),steps=new Set()
    const counts=e.audit.after.counts,receiptRows=unique(e.audit.beforeRequests,x=>key(x.ref?.session,x.ref?.requestId),'LOGICAL_AUDIT_REGISTRY_INVALID'),persisted=real?unique(p?.requestRefs,x=>key(x.session,x.requestId),'REQUEST_PERSISTENCE_INVENTORY_INVALID'):new Map()
    const staticSources=[...catalog.values()].map(x=>{need(nonempty(x.sourceId)&&token(x.kind)&&integer(x.bytes)&&digest(x.sha256),'STATIC_SOURCE_PROOF_INVALID');return {sourceRef:hash(x.sourceId),kind:x.kind,bytes:x.bytes,sha256:x.sha256}})
    const rows=actual.map(row=>{
      const prep=row.kind==='host/preparation-request';need(nonempty(row.requestId)&&nonempty(row.session)&&nonempty(row.eventId)&&integer(row.seq)&&row.runId===e.runId&&row.id===e.id&&row.sent===true&&row.external===false&&!seen.has(key(row.session,row.requestId)),'REQUEST_EVENT_IDENTITY_MISMATCH');seen.add(key(row.session,row.requestId))
      need(prep?real&&row.hostKind==='real-dsh'&&row.source==='scripted-role':row.source==='scripted-target'&&row.collector===(real?'real-dsh-adapter':'scripted-assembly'),'REQUEST_COLLECTOR_MISMATCH')
      const logicalAudit=prep?null:projectLogical(e,row,catalog,events,receiptRows),host=real?projectHost(e,row,logicalAudit,persisted,steps):{rawAudit:null,assemblyProof:null,persistence:null}
      return {requestId:alias('request',row.requestId),event:eventRef(row),kind:row.kind,collector:real?'real-dsh-adapter':'scripted-assembly',session:alias('session',row.session),sent:row.sent,blocked:!row.sent,external:row.external,logicalAudit,...host}
    })
    const measured=countsOf(rows)
    need(rows.length>0&&measured.target===counts.requests&&measured.target===counts.sentRequests&&measured.preparation===counts.hostPreparationRequests&&measured.preparation===counts.sentHostPreparations&&measured.logicalBlocks===counts.sourceBlocksMatched&&measured.target===receiptRows.size&&measured.attempts===e.usage.scriptedRequests&&measured.target===e.usage.requests&&(!real||p?.verified===true&&p.requests===measured.real&&persisted.size===measured.real&&counts.realHostTargetRequests===measured.target),'REQUEST_EXPORT_COUNT_MISMATCH')
    return {ok:true,kind:'case',runId:alias('run',e.runId),caseId:e.id,surface:e.surface,expected:{requests:counts.requests,sentRequests:counts.sentRequests,hostPreparationRequests:counts.hostPreparationRequests,sentHostPreparations:counts.sentHostPreparations,realHostTargetRequests:counts.realHostTargetRequests,sourceBlocksMatched:counts.sourceBlocksMatched,scriptedRequests:e.usage.scriptedRequests,persistedRequests:real?p.requests:0},counts:measured,staticSources,requests:rows}
  }catch(err){return {ok:false,code:token(err?.code)??'REQUEST_EXPORT_UNVERIFIED'}}
}

// 独立真实探针返回的是 host-worker 的已审原始 adapter 摘要与共享管线回执；没有逻辑转换，也未返回 core eventId。
// 用实际 requestId、会话、冷读 step/header 原事件锚关联，保留真实来源坐标，不假造逐消息冷读或核心事件 ID。
export function projectProbeRequests(raw){
  try{
    need(raw.ok===true&&raw.filesystemAudit?.ok===true&&raw.sharedPipeline?.externalRequests===0,'PROBE_ORIGINAL_AUDIT_UNVERIFIED')
    const adapter=raw.requests?.filter(r=>r.adapter===true),shared=unique(raw.sharedPipeline.requests,x=>x.requestId,'PROBE_SHARED_REQUESTS_MISSING'),sessions=unique(raw.persistedPipeline,x=>x.session,'PROBE_PERSISTENCE_MISSING'),seen=new Set(),steps=new Set(),bySession=new Map(),expectedBlocked=unique(raw.blockedSessions,x=>x.id,'PROBE_BLOCKED_SESSIONS_MISSING')
    need(adapter?.length>0&&adapter.length===shared.size,'PROBE_REQUEST_COUNT_MISMATCH')
    const runId=adapter[0].audit?.ref?.runId,id=adapter[0].audit?.ref?.id;need(nonempty(runId)&&id==='OFF-real-host','PROBE_REQUEST_SCOPE_INVALID')
    const rows=adapter.map(row=>{
      need(nonempty(row.session)&&nonempty(row.requestId)&&typeof row.sent==='boolean'&&row.external===false&&!seen.has(row.requestId)&&row.eventMatched===true,'PROBE_REQUEST_IDENTITY_INVALID');seen.add(row.requestId)
      const a=auditProjection(row.audit,{runId,id,session:row.session,requestId:row.requestId},{summary:{bytes:row.finalInputBytes,sha256:row.finalInputSha256,blocks:row.blocks},allowBlocked:true}),core=shared.get(row.requestId),session=sessions.get(row.session)
      need(core&&core.sent===row.sent&&core.sha256===a.sha256&&core.collector==='real-dsh-adapter'&&session&&session.flushVerified&&session.callResultsMatched&&session.stepsMatched===session.requests,'PROBE_SHARED_REQUEST_MISMATCH')
      need(typeof row.sharedAudit?.ok==='boolean'&&row.ok===row.sent&&row.sent===(row.audit.ok&&row.sharedAudit.ok)&&Array.isArray(row.violations)&&Array.isArray(row.sharedAudit.violations),'PROBE_SEND_AUDIT_MISMATCH')
      const neg=expectedBlocked.get(row.session),violationCodes=[...codes(row.violations),...codes(row.sharedAudit.violations)]
      need(row.sent?!neg&&violationCodes.length===0:!!neg&&violationCodes.includes(neg.source==='fragment'?'PRIVATE_SOURCE_FRAGMENT':'PRIVATE_CANARY'),'PROBE_BLOCKED_REQUEST_UNVERIFIED')
      need(integer(row.messageCount)&&row.messageCount===row.sourceKinds?.length&&Array.isArray(row.toolNames)&&new Set(row.toolNames).size===row.toolNames.length&&a.blockCount===row.messageCount+row.toolNames.length+1,'PROBE_RAW_SOURCE_COUNT_MISMATCH')
      for(const b of a.blocks){let sourceId,origin
        if(b.index<row.messageCount){sourceId='session/'+row.session+'/message/'+b.index;need(token(row.sourceKinds[b.index]),'PROBE_MESSAGE_SOURCE_INVALID');origin={type:'message',index:b.index,sourceKind:row.sourceKinds[b.index]}}
        else if(b.index<row.messageCount+row.toolNames.length){const tool=row.toolNames[b.index-row.messageCount];need(token(tool),'PROBE_SCHEMA_SOURCE_INVALID');sourceId='schema/'+tool;origin={type:'schema',tool}}
        else{sourceId='actual-tool-history';origin={type:'tool-history'}}
        need(b.sourceRef===hash(sourceId),'PROBE_RAW_SOURCE_REF_MISMATCH');b.origin=origin
      }
      const step=anchor(row.stepAnchor,'step/start'),header=anchor(row.headerAnchor,'request/header'),sk=key(row.session,String(step.index));need(!steps.has(sk),'PROBE_STEP_ANCHOR_REUSED');steps.add(sk);bySession.set(row.session,(bySession.get(row.session)??0)+1)
      return {requestId:alias('request',row.requestId),session:alias('session',row.session),kind:'probe-adapter',collector:core.collector,coreEventId:null,sharedRequest:{requestId:alias('request',core.requestId),sent:core.sent,sha256:core.sha256,auditOk:row.sharedAudit.ok,violations:codes(row.sharedAudit.violations)},sent:row.sent,blocked:!row.sent,external:row.external,blockedSource:neg?token(neg.source):null,sourceMatched:row.eventMatched,violations:violationCodes,rawAudit:a,logicalAudit:null,assemblyProof:null,persistence:{mode:'request-anchor-only',stepAnchor:step,headerAnchor:header,messageCount:row.messageCount}}
    })
    need([...sessions].every(([sid,s])=>s.requests===(bySession.get(sid)??0))&&[...expectedBlocked].every(([sid])=>adapter.some(r=>r.session===sid&&!r.sent)),'PROBE_PERSISTED_REQUEST_COUNT_MISMATCH')
    const measured=countsOf(rows),a=raw.requestAssembly
    // positive 是开始三个禁止候选前的检查点计数；之后若有实际宿主辅助请求，仍逐条对账，不漏记。
    need(a?.allPositiveAudited&&a.forbiddenBlockStoppedBeforeResponse&&a.externalRequests===0&&integer(a.positive)&&a.positive>=20&&measured.sent>=a.positive&&measured.blocked===a.negative&&measured.blocked>=3,'PROBE_ASSEMBLY_COUNT_MISMATCH')
    return {ok:true,kind:'probe',runId:alias('run',runId),caseId:id,expected:{adapterRequests:adapter.length,sharedRequests:shared.size,persistedRequests:[...sessions.values()].reduce((n,x)=>n+x.requests,0),positiveCheckpoint:a.positive,blocked:a.negative},counts:measured,persistedSessions:[...sessions.values()].map(s=>({session:alias('session',s.session),requests:s.requests,stepsMatched:s.stepsMatched,flushVerified:s.flushVerified})),requests:rows}
  }catch(err){return {ok:false,code:token(err?.code)??'PROBE_REQUEST_EXPORT_UNVERIFIED'}}
}

// 对实际将保留的脱敏对象再核一次可复核链；缺任一行、块、指向或原始计数均不通过 Z 门。
export function requestEvidenceComplete(ledger,eventRows=[],hostRefs=[],toolRefs=[]){
  try{
    if(ledger?.ok!==true||!Array.isArray(ledger.requests)||!ledger.requests.length)return false
    const rows=ledger.requests,actual=countsOf(rows),expected=ledger.expected,probe=ledger.kind==='probe',real=ledger.surface==='N',statics=new Map((ledger.staticSources??[]).map(x=>[x.sourceRef,x])),requestEvents=eventRows.filter(isRequest),eventMap=new Map(eventRows.map(e=>[e.ref?.eventId,e])),seen=new Set(),steps=new Set()
    if(!same(actual,ledger.counts)||!expected)return false
    if(probe){if(actual.attempts!==expected.adapterRequests||actual.attempts!==expected.sharedRequests||actual.attempts!==expected.persistedRequests||actual.blocked!==expected.blocked||actual.sent<expected.positiveCheckpoint||!Array.isArray(ledger.persistedSessions)||new Set(ledger.persistedSessions.map(s=>s.session)).size!==ledger.persistedSessions.length||ledger.persistedSessions.reduce((n,s)=>n+s.requests,0)!==actual.attempts||!ledger.persistedSessions.every(s=>s.flushVerified&&s.stepsMatched===s.requests&&rows.filter(r=>r.session===s.session).length===s.requests))return false}
    else if(ledger.kind!=='case'||actual.attempts!==expected.scriptedRequests||actual.target!==expected.requests||actual.target!==expected.sentRequests||actual.preparation!==expected.hostPreparationRequests||actual.preparation!==expected.sentHostPreparations||actual.logicalBlocks!==expected.sourceBlocksMatched||actual.real!==expected.persistedRequests||requestEvents.length!==actual.attempts||real&&(actual.target!==expected.realHostTargetRequests||hostRefs.length!==actual.real)||!real&&actual.real!==0)return false
    const auditOK=(a,row)=>a&&a.before==='request'&&a.ref.runId===ledger.runId&&a.ref.id===ledger.caseId&&a.ref.session===row.session&&a.ref.requestId===row.requestId&&digest(a.sha256)&&digest(a.receiptSha256)&&integer(a.bytes)&&integer(a.blockCount)&&a.blockCount>0&&Array.isArray(a.violations)&&a.ok===(a.violations.length===0)&&Array.isArray(a.blocks)&&a.blocks.length===a.blockCount&&a.blocks.every((b,i)=>blockOk(b)&&b.index===i&&b.origin)
    for(const row of rows){
      if(!nonempty(row.requestId)||!nonempty(row.session)||seen.has(key(row.session,row.requestId))||typeof row.sent!=='boolean'||row.blocked!==!row.sent||row.external!==false)return false;seen.add(key(row.session,row.requestId))
      if(!probe){const ev=eventMap.get(row.event?.eventId);if(!ev||ev.ref.seq!==row.event.seq||ev.session!==row.session||ev.kind!==row.kind||ev.requestId!==row.requestId||ev.sent!==row.sent||ev.source!==row.event.source||ev.external!==false||row.sent!==true||row.collector!==(real?'real-dsh-adapter':'scripted-assembly'))return false;if(row.kind==='request'&&(ev.sha256!==row.logicalAudit?.sha256||ev.bytes!==row.logicalAudit?.bytes)||real&&(ev.rawInputSha256!==row.rawAudit?.sha256||ev.rawInputBytes!==row.rawAudit?.bytes))return false}
      const l=row.logicalAudit,a=row.rawAudit,p=row.assemblyProof,h=row.persistence
      if(!probe&&row.kind==='request'){
        if(!auditOK(l,row)||!l.ok||!l.blocks.every(b=>{const o=b.origin;if(o.type==='static'){const s=statics.get(b.sourceRef);return o.sourceRef===b.sourceRef&&s?.sha256===b.sha256&&s.bytes===b.bytes&&s.kind===b.kind}const e=eventMap.get(o.eventId);return o.type==='event'&&o.sourceRef===b.sourceRef&&e&&e.ref.seq===o.seq&&e.ref.seq<row.event.seq&&e.kind===o.kind&&e.session===o.session&&(!o.callId||e.ref.callId===o.callId)&&(!o.hostCallId||e.hostCallId===o.hostCallId)}))return false
      }else if(l!==null)return false
      if(probe||real){
        if(!auditOK(a,row)||(!probe&&!a.ok)||!h)return false
        const step=anchor(h.stepAnchor,'step/start'),header=anchor(h.headerAnchor,'request/header'),sk=key(row.session,String(step.index));if(steps.has(sk))return false;steps.add(sk)
        if(new Set(a.blocks.map(b=>b.sourceRef)).size!==a.blockCount||!a.blocks.every(b=>b.origin.type==='message'?integer(b.origin.index)&&b.origin.index===b.index&&!!token(b.origin.sourceKind)&&(!real||!!token(b.origin.role)):b.origin.type==='schema'?!!token(b.origin.tool)&&b.sourceRef===hash('schema/'+b.origin.tool):b.origin.type==='tool-history'&&b.index===a.blockCount-1&&b.sourceRef===hash('actual-tool-history')))return false
        const messages=a.blocks.filter(b=>b.origin.type==='message');if(messages.length!==h.messageCount)return false
        if(probe){if(h.mode!=='request-anchor-only'||row.coreEventId!==null||row.sourceMatched!==true||row.sharedRequest.requestId!==row.requestId||row.sharedRequest.sha256!==a.sha256||row.sharedRequest.sent!==row.sent||row.sent!==(a.ok&&row.sharedRequest.auditOk)||p!==null||row.sent&&row.blockedSource!==null||(!row.sent&&(!['evidence','fixture','fragment'].includes(row.blockedSource)||!row.violations.includes(row.blockedSource==='fragment'?'PRIVATE_SOURCE_FRAGMENT':'PRIVATE_CANARY'))))return false}
        else{
          const href=hostRefs.filter(x=>x.requestId===row.requestId&&x.session===row.session);if(h.mode!=='cold-read'||href.length!==1||href[0].stepSha256!==step.sha256||href[0].headerSha256!==header.sha256||href[0].messages!==messages.length||!messages.every(b=>integer(b.origin.persisted?.eventIndex)&&digest(b.origin.persisted?.eventSha256)))return false
          if(row.kind==='request'){
            if(p?.complete!==true||p.rawSha256!==a.sha256||p.rawBlockCount!==a.blockCount||p.logicalBlockCount!==l.blockCount||p.refs?.length!==l.blockCount||!p.refs.every((x,i)=>x.logicalIndex===i&&x.sourceRef===l.blocks[i].sourceRef&&x.sha256===l.blocks[i].sha256&&Array.isArray(x.path)&&x.rawIndexes?.length>0&&Array.isArray(x.rawSourceRefs)&&x.rawIndexes.length===x.rawSourceRefs.length&&new Set(x.rawIndexes).size===x.rawIndexes.length&&x.rawIndexes.every((idx,j)=>integer(idx)&&a.blocks[idx]?.sourceRef===x.rawSourceRefs[j])&&digest(x.fragment?.sha256)&&integer(x.fragment.bytes)&&(['schemas','included-l0','text','json','tool-call'].includes(x.mode))&&(x.mode==='schemas'?x.path.length===0&&x.rawIndexes.every(j=>a.blocks[j].origin.type==='schema'):x.rawIndexes.length===1&&x.path[0]==='content'&&integer(x.path[1])&&(x.mode==='tool-call'?x.path.length===2:x.path.length===3&&x.path[2]==='text'))&&(!x.messageId||a.blocks[x.rawIndexes[0]].origin.messageId===x.messageId)&&(!x.hostCallId||l.blocks[i].origin.hostCallId===x.hostCallId&&toolRefs.some(t=>t.callId===x.hostCallId)&&(x.mode==='tool-call'?a.blocks[x.rawIndexes[0]].origin.toolCalls?.includes(x.hostCallId):x.mode==='json'&&a.blocks[x.rawIndexes[0]].origin.callId===x.hostCallId))))return false
          }else if(p!==null)return false
        }
      }else if(a!==null||p!==null||h!==null)return false
    }
    return true
  }catch{return false}
}
