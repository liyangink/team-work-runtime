// 按实际已审逻辑块逐次记账。来源身份、内容指纹及非重叠字节分项独立于费用；不导出原文本、绝对路径、密钥或真实会话 ID。
import {sha} from '../core/physical.mjs'
import {isDeepStrictEqual as same} from 'node:util'
import {decodeVisibleTool,reconstructedAttachment} from '../core/visible-result.mjs'
import {wireBody} from '../live/wire.mjs'
import {plannedRefusal,refused} from '../judge/scorer.mjs'
const serial=v=>typeof v==='string'?v:JSON.stringify(v),digest=x=>sha(serial(x)),alias=x=>typeof x==='string'?sha(x).slice(0,24):null,size=v=>Buffer.byteLength(serial(v));
const sourceKind=m=>typeof m?.source==='string'?m.source:m?.source?.kind;
const byId=(e,id)=>(e.events??[]).find(x=>x.eventId===id);
const rawMessage=x=>x?.data?.message??x?.data;
const target=r=>r.source==='scripted-target'||r.source==='model';
export const SOURCE_VERSION='logical-source-v1';
// 这些类别是逻辑输入字节桶，非服务 token 分类。一个实际块可有不相交分段，例如 L0 + 其余系统封套。
export const SOURCE_CATEGORIES=Object.freeze(['l0','system-other','runtime-context','schema','schema-history','skill-catalog','skill-content','dispatch-prompt','user-business','user-approval','on-demand-help','old-reference','public-rule','normal-card','refusal','seeded-refusal','business-tool','tool-call','assistant-text','coordination','attachment-locator','attachment-read','unresolved']);
function coldOrigin(e,r,b){
 const o=b.origin,session=e.host?.cold?.find(x=>x.session===r.session),event=session?.events?.[o?.coldIndex],m=b.content,raw=rawMessage(event),k=sourceKind(m);
 if(!o||!Number.isSafeInteger(o.coldIndex)||!event||o.hostKind!==k||digest(event)!==o.coldSha256||!same(raw?.content,m.content)||!same(raw?.source,m.source)||raw?.id&&m.id&&raw.id!==m.id)return null;
 return {sourceKey:digest([r.session,o.coldIndex,o.coldSha256]),kind:k,coldIndex:o.coldIndex,coldSha256:o.coldSha256,eventType:event.type}
}
const candidateCards=v=>[v,v?.card,v?.intakeCard,...(v?.pendingDecisions??[]),...(v?.staleDecisions??[])].some(c=>typeof c?.decisionId==='string'&&Array.isArray(c.choices))||typeof v?.stop==='string'&&['awaiting-user','blocked','wait-inflight','completed','archived'].includes(v.stop);
function actualTool(e,r,b,origin){
 const callId=e.surface==='N'?b.content?.source?.callId:null,rows=(e.events??[]).filter(x=>x.kind==='tool/result'&&x.session===r.session&&x.seq<r.seq&&(e.surface==='N'?x.hostCallId===callId:x.eventId===b.sourceId));if(rows.length!==1)return null;const row=rows[0],call=byId(e,row.parent);if(!call||call.kind!=='tool/call'||call.session!==r.session||call.seq>=row.seq||!same(call.args,row.args))return null;
 let value,visibleBytes=null,complete=true,spill=null;
 if(e.surface==='N'){
  if(!origin||!callId)return null;const blocks=b.content?.content,pr=decodeVisibleTool(row.name,blocks);
  const equalRaw=same(blocks,row.rendered)||pr.complete&&same(pr.value,row.result);spill=row.attachment??null;
  if(!equalRaw&&!(spill&&pr.value?.code==='VISIBLE_ATTACHMENT_REQUIRED'&&pr.value.attachment.file===spill.file))return null;
  value=pr.value;complete=pr.complete;visibleBytes=size(blocks.map(x=>x.text).join('\n'));
 }else{if(!same(b.content,row.result))return null;value=b.content;visibleBytes=size(value)}
 // 原 rawRef 在 native/CLI 与公开结果间只作引用，不另累计；一次真正入请求的可见块才是开销。
 let category,resource=null,attachment=null;
 if(row.name==='skill'){
  const full=value?.content,expected=e.publicResources?.['skills/team-work-v3/SKILL.md']??e.host?.skillDigest;
  if(complete&&typeof full==='string'&&expected&&digest(full)===expected)category='skill-content';else if(spill&&!complete)category='attachment-locator';else category='unresolved';
  resource={kind:'skill',name:'team-work',sha256:expected??null};
 }else if(row.name==='read'&&row.resource?.type==='public-resource'){
  const res=row.resource,rel=res.rel;if(typeof rel!=='string'||e.publicResources?.[rel]!==res.sha256)return null;
  const old=rel.startsWith('skills/team-work-v3/references/');if(old&&e.arm!=='A')return null;category=old?'old-reference':'public-rule';resource={kind:category,relative:rel,sha256:res.sha256};
 }else if(row.name==='read'&&row.resource?.type==='attachment'){
  const candidates=(e.events??[]).filter(x=>x.kind==='tool/result'&&x.session===r.session&&x.seq<row.seq&&x.attachment&&digest(x.attachment.file)===row.resource.pathRef);if(candidates.length!==1)return null;category='attachment-read';attachment={ref:candidates[0].eventId,sha256:candidates[0].attachment.sha256,fullBytes:candidates[0].attachment.bytes,sourceTool:candidates[0].name,sourceCommand:candidates[0].command??null,complete};
 }else if(spill&&!complete){category='attachment-locator';attachment={ref:row.eventId,sha256:spill.sha256,fullBytes:spill.bytes,complete:false};}
 else if(refused(row))category='refusal';
 else if(row.parseKind==='help'||row.command==='help')category='on-demand-help';
 else if(plannedRefusal(row)||candidateCards(value))category='normal-card';
 else category='business-tool';
 return {category,sourceKey:digest([r.session,row.eventId]),origin:{...origin,tool:row.name,command:row.command??null,callRef:call.eventId,resultRef:row.eventId,rawRef:row.rawRef??null,hostCall:alias(callId),operationDigest:digest(call.args),rawResultDigest:digest(row.result),visibleBytes,complete,resource,attachment}}
}
function dispatchOrigin(e,r,m,text){
 const identities=(e.events??[]).filter(x=>x.kind==='identity/admitted'&&x.session===r.session&&x.seq<r.seq&&x.receipt===true);const facts=(e.terminal?.journal??[]).filter(x=>x.type==='dispatched'&&identities.some(y=>y.key===x.detail?.key));
 const matches=facts.flatMap(x=>['prompt','promptFull'].filter(k=>typeof x.detail[k]==='string'&&x.detail[k]===text&&digest(text)===x.detail[k+'Digest']).map(k=>({row:x,key:k})));const match=matches.at(-1);if(!match)return null;
 if(sourceKind(m)==='agent-message'&&!identities.some(x=>x.parentSession===m.source.senderSessionId))return null;
 return {seq:match.row.seq,promptSha256:digest(text),dispatchKey:alias(match.row.detail.key),material:match.key}
}
function seededPart(e,r,text){
 for(const s of (e.events??[]).filter(x=>x.kind==='seeded/refusal'&&x.session===r.session&&x.seq<r.seq)){const row=byId(e,s.event);if(!row||row.seq>=s.seq||row.kind!=='tool/result'||row.source!=='fixture'||!refused(row))continue;const raw=JSON.stringify({args:row.args?.args??[],result:row.result}),start=text.indexOf(raw);if(start>=0&&text.indexOf(raw,start+raw.length)<0)return {row,start,raw}}
 return null
}
function one(category,key,content,origin){return {category,sourceRef:key,bytes:size(content),sha256:digest(content),origin}}
function classifyMessage(e,r,b,origin,key){
 const m=b.content,k=sourceKind(m),parts=m?.content,body=Array.isArray(parts)?parts.filter(x=>x.type==='text').map(x=>x.text).join('\n'):typeof m==='string'?m:null;
 // 封套/其他正文与内嵌段无重叠，JSON 转义按真实逻辑块编码计算。
 if(k==='system-prompt'&&e.surface==='N'){
  const l=b.origin?.l0,v=parts?.[l?.textIndex]?.text,s=typeof v==='string'?v.slice(l?.offset,l?.offset+l?.length):null;if(!l||!Number.isSafeInteger(l.offset)||!Number.isSafeInteger(l.length)||l.offset<0||l.length<1||s?.length!==l.length||digest(s)!==l.sha256||l.sha256!==e.host?.l0Digest)return null;
  const removed=structuredClone(m);removed.content[l.textIndex].text=v.slice(0,l.offset)+v.slice(l.offset+l.length);const encoded=JSON.stringify(s).slice(1,-1),pieces=[one('l0',digest([key,'l0']),encoded,{...origin,textSha256:l.sha256}),one('system-other',digest([key,'rest']),removed,origin)];return pieces.reduce((n,x)=>n+x.bytes,0)===size(m)?pieces:null
 }
 if(k==='runtime-context')return [one('runtime-context',key,m,origin)];if(k==='skill-catalog'||b.kind==='skill-catalog')return [one('skill-catalog',key,m,origin)];if(k==='system-prompt'||b.kind==='system'||b.kind==='l0')return [one(b.kind==='l0'?'l0':'system-other',key,m,origin)];
 if(k==='model'||b.kind==='assistant-message'||b.kind==='tool-call'){
  if(b.kind==='tool-call'||parts?.some(x=>x.type==='tool-call'))return [one('tool-call',key,m,{...origin,calls:(parts??[]).filter(x=>x.type==='tool-call').map(x=>alias(x.id))})];return [one('assistant-text',key,m,origin)]
 }
 if(k==='user'||k==='agent-message'||b.kind==='user-message'){
  const input=(e.events??[]).find(x=>x.kind==='user/input'&&x.seq<r.seq&&x.session===r.session&&(e.surface==='T'?x.eventId===b.sourceId&&x.text===m:x.messageId===m.id&&parts?.some(p=>p.type==='text'&&p.text===x.text)));
  for(const p of parts??[]){if(p.type!=='text')continue;const dispatch=dispatchOrigin(e,r,m,p.text);if(dispatch)return [one('dispatch-prompt',key,m,{...origin,dispatch})]}
  const approved=input&&e.events.find(x=>['user/approval','user/preview-approval'].includes(x.kind)&&x.session===r.session&&x.seq<input.seq&&x.text===input.text);
  if(e.surface==='T'&&!input)return null;const cat=approved?'user-approval':input||k==='user'?'user-business':'coordination',data={...origin,inputRef:input?.eventId??null,approvalRef:approved?.eventId??null};
  if(k==='agent-message'&&body?.includes('受 Human 明确委派的独立签封选择')){const send=e.events.find(x=>x.kind==='host/send'&&x.source==='production-dispatch'&&x.recipient===r.session&&x.row?.messageId===m.id);if(send)return [one('normal-card',key,m,{...origin,sendRef:send.eventId})]}
  const rawText=typeof m==='string'?m:null,locations=rawText!==null?[{i:null,text:rawText}]:parts?.flatMap((p,i)=>p.type==='text'?[{i,text:p.text}]:[])??[];
  for(const loc of locations){const seed=seededPart(e,r,loc.text);if(!seed)continue;const rest=loc.text.slice(0,seed.start)+loc.text.slice(seed.start+seed.raw.length),copy=rawText!==null?rest:structuredClone(m);if(rawText===null)copy.content[loc.i].text=rest;
   const encoded=rawText!==null?seed.raw:JSON.stringify(seed.raw).slice(1,-1),pieces=[one('seeded-refusal',digest([key,seed.row.eventId]),encoded,{...origin,resultRef:seed.row.eventId}),one(cat,digest([key,'rest']),copy,data)];return pieces.reduce((n,x)=>n+x.bytes,0)===size(m)?pieces:null
  }
  return [one(cat,key,m,data)]
 }
 return [one('coordination',key,m,origin)]
}
function projectBlock(e,r,b,i){
 const content=b.content,sourceId=typeof b.sourceId==='string'?b.sourceId:null,sourceRef=sourceId?digest(sourceId):null,audit=r.audit?.blocks?.[i],verified=!!r.audit?.ok&&audit?.sourceRef===sourceRef&&audit.kind===b.kind&&audit.sha256===digest(content)&&audit.bytes===size(content),origin=e.surface==='N'&&sourceId?.startsWith('session/')?coldOrigin(e,r,b):null;
 const key=origin?.sourceKey??(sourceId?digest([r.session,sourceRef]):null);let components=null;
 if(verified&&key){
  if(b.kind==='tool-schemas')components=[one(sourceId==='actual-tool-history'?'schema-history':'schema',key,content,{schema:sourceId?.startsWith('schema/')?content?.name??null:null})];
  else if(e.surface!=='N'||origin){if(b.kind==='tool-result'){const v=actualTool(e,r,b,origin);if(v)components=[one(v.category,v.sourceKey,content,v.origin)]}else components=classifyMessage(e,r,b,origin,key)}
 }
 const resolved=Array.isArray(components)&&components.every(x=>x.category!=='unresolved')&&components.reduce((n,x)=>n+x.bytes,0)===size(content);if(!components||!resolved)components=[one('unresolved',key??digest([r.eventId,i]),content,{reason:!verified?'AUDIT_SOURCE_UNRESOLVED':'ORIGIN_UNRESOLVED'})];
 const wireIncluded=e.surface==='N'?!!sourceId&&(sourceId.startsWith('session/')||sourceId.startsWith('schema/')):sourceId==='frozen/tool-definitions'||b.kind!=='tool-schemas';return {kind:b.kind,sourceId:sourceRef,bytes:size(content),sha256:digest(content),resolved,wireIncluded,components}
}
function wireProjection(e,r){try{const body=wireBody(r.blocks,{native:e.surface==='N',target:e.target??{model:'fixture-model',reasoningEffort:'high'}}),sha256=digest(body);return {bytes:size(body),sha256,verified:sha256===r.wireSha256}}catch{return {bytes:null,sha256:null,verified:false}}}
export function projectRequests(e){return (e.events??[]).filter(x=>x.kind==='request').map(x=>({wire:wireProjection(e,x),ref:x.eventId,requestId:alias(x.requestId),session:alias(x.session),source:x.source,phase:x.phase,auditProof:{ok:x.audit?.ok===true,rawSha256:x.audit?.sha256??null,blockDigest:x.audit?.blocks?digest(x.audit.blocks):null,blockCount:x.audit?.blocks?.length??null},external:x.external===true,sent:x.sent===true,simulatedSent:x.simulatedSent===true,rawSha256:x.rawSha256,wireSha256:x.wireSha256,responseSha256:x.responseSha256??null,usage:x.usage??null,finishReason:x.finishReason??null,blocks:x.blocks?.map((b,i)=>projectBlock(e,x,b,i))??[]}))}
// 唯一是同一实际来源身份及同一段字节，不是把两个不同事件中恰好相同的文本合并；逐请求重放按真实出现位置累加。
export function sourceLedger(requests,{basis='target-logical-assembled'}={}){
 const groups={},seenRequest=new Map(),replay=[];let complete=true;
 for(const q of requests){const signature=digest({blocks:q.blocks,session:q.session,wire:q.wire,source:q.source,sent:q.sent,simulatedSent:q.simulatedSent,external:q.external}),prev=seenRequest.get(q.requestId);if(prev){if(prev!==signature)complete=false;continue}if(!q.requestId)complete=false;seenRequest.set(q.requestId,signature);let requestBytes=0,wireLogicalBytes=0,byCategory={};
  for(const b of q.blocks??[]){if(!b.resolved||b.components.reduce((n,c)=>n+c.bytes,0)!==b.bytes)complete=false;requestBytes+=b.bytes;if(b.wireIncluded)wireLogicalBytes+=b.bytes;
   for(const c of b.components){const group=groups[c.category]??={occurrences:0,bytes:0,wireLogicalBytes:0,unique:new Map(),requests:new Set()};group.occurrences++;group.bytes+=c.bytes;if(b.wireIncluded)group.wireLogicalBytes+=c.bytes;group.requests.add(q.requestId);const k=digest([c.sourceRef,c.sha256]),old=group.unique.get(k);if(old!==undefined&&old!==c.bytes)complete=false;group.unique.set(k,c.bytes);const row=byCategory[c.category]??={occurrences:0,bytes:0};row.occurrences++;row.bytes+=c.bytes}
  }replay.push({ref:q.ref,requestId:q.requestId,bytes:requestBytes,wireLogicalBytes,wireBytes:q.wire?.bytes??null,wireVerified:q.wire?.verified===true,byCategory})
 }
 const buckets=Object.fromEntries(SOURCE_CATEGORIES.map(k=>{const g=groups[k]??{occurrences:0,bytes:0,unique:new Map(),requests:new Set()},uniqueBytes=[...g.unique.values()].reduce((a,b)=>a+b,0);return [k,{occurrences:g.occurrences,bytes:g.bytes,wireLogicalBytes:g.wireLogicalBytes??0,unique:g.unique.size,uniqueBytes,replayed:g.occurrences-g.unique.size,replayedBytes:g.bytes-uniqueBytes,requests:g.requests.size}]}));
 const total=replay.reduce((n,q)=>n+q.bytes,0);return {version:SOURCE_VERSION,basis,unit:'audited-logical-block-utf8-bytes',wireBytes:replay.every(q=>q.wireVerified)?replay.reduce((n,q)=>n+q.wireBytes,0):null,wireLogicalBytes:replay.reduce((n,q)=>n+q.wireLogicalBytes,0),complete:complete&&replay.every(q=>q.wireVerified)&&Object.values(buckets).reduce((n,x)=>n+x.bytes,0)===total&&buckets.unresolved.occurrences===0,requests:seenRequest.size,bytes:total,buckets,perRequest:replay,tokenEstimates:null}
}
export function requestMilestones(e,requests){
 const targetRequests=requests.filter(target),seq=id=>Number(id?.slice(1));
 function skillIn(q){const c=q.blocks.flatMap(b=>b.components),direct=c.find(x=>x.category==='skill-content');if(direct)return {resultRef:direct.origin.resultRef,via:'inline'};
  for(const loc of c.filter(x=>x.category==='attachment-locator'&&x.origin.resource?.kind==='skill')){const source=byId(e,loc.origin.resultRef),readRefs=c.filter(x=>x.category==='attachment-read'&&x.origin.attachment?.ref===source?.eventId).map(x=>x.origin.resultRef),full=source&&reconstructedAttachment(e,source,seq(q.ref));const expected=e.publicResources?.['skills/team-work-v3/SKILL.md'];if(full?.complete&&typeof full.value?.content==='string'&&digest(full.value.content)===expected&&readRefs.length&&e.events.filter(r=>r.kind==='tool/result'&&r.name==='read'&&r.seq>source.seq&&r.seq<seq(q.ref)&&r.args?.file_path===source.attachment.file).every(r=>readRefs.includes(r.eventId)))return {resultRef:source.eventId,via:'attachment',readRefs,contentSha256:expected}}
  return null
 }
 const firstSkill=targetRequests.find(q=>skillIn(q)),loaded=firstSkill&&skillIn(firstSkill);
 const business=(e.events??[]).find(x=>x.kind==='tool/call'&&target(x)&&['tw','tw-dispatch'].includes(x.name)&&x.parseKind!=='help'&&x.command!=='help'),result=business&&(e.events??[]).find(x=>x.kind==='tool/result'&&x.parent===business.eventId),beforeCall=business&&(result?.requestId?targetRequests.find(q=>q.requestId===alias(result.requestId)):targetRequests.findLast(q=>seq(q.ref)<business.seq));const end=(e.events??[]).findLast(x=>x.kind==='assistant/end'&&target(x)),stop=(e.events??[]).findLast(x=>x.kind==='correction/limit'&&target(x));
 const frame=q=>q?{ref:q.ref,requestId:q.requestId,bytes:q.blocks.reduce((n,b)=>n+b.bytes,0),wireBytes:q.wire?.bytes??null,skillLoaded:!!skillIn(q),sent:q.sent,simulatedSent:q.simulatedSent}:null;
 return {first:frame(targetRequests[0]),afterSkill:firstSkill?{...frame(firstSkill),...loaded}:null,skillState:firstSkill?'full-visible':targetRequests.some(q=>q.blocks.some(b=>b.components.some(c=>c.origin?.resource?.kind==='skill')))?'incomplete':'not-loaded',firstBusiness:business?{callRef:business.eventId,request:frame(beforeCall)}:null,endPoint:end?{ref:end.eventId,natural:end.natural===true,request:frame(targetRequests.find(q=>q.requestId===alias(end.requestId)))}:stop?{ref:stop.eventId,natural:false,request:frame(targetRequests.find(q=>q.requestId===alias(stop.requestId)))}:null,last:frame(targetRequests.at(-1)),wholeAttempt:{requests:new Set(targetRequests.map(q=>q.requestId)).size,bytes:sourceLedger(targetRequests).bytes}}
}

// 冷判仅给脱敏出口；重算来源账，并核其实际审计、调用、公开资源及冻结派单锚点。
export function verifyProjectedSources(row){try{
 const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),nonneg=v=>Number.isSafeInteger(v)&&v>=0,reqs=row.requestEvidence;if(!Array.isArray(reqs)||!reqs.length||!row.businessEvidence)return false;
 const tools=row.businessEvidence.tools??[],dispatches=row.businessEvidence.dispatchSources??[],authorization=row.businessEvidence.authorization??[],byResult=new Map(tools.filter(x=>x.kind==='tool/result').map(x=>[x.ref,x]));
 for(const q of reqs){if(!q.auditProof?.ok||q.auditProof.rawSha256!==q.rawSha256||!hex(q.wireSha256)||q.wire?.sha256!==q.wireSha256||!q.wire.verified||!nonneg(q.wire.bytes)||q.auditProof.blockCount!==q.blocks.length)return false;
  if(digest(q.blocks.map((b,i)=>({index:i,kind:b.kind,sourceRef:b.sourceId,bytes:b.bytes,sha256:b.sha256})))!==q.auditProof.blockDigest)return false;
  for(const b of q.blocks){if(!hex(b.sourceId)||!hex(b.sha256)||!nonneg(b.bytes)||!b.resolved||!Array.isArray(b.components)||b.components.reduce((n,x)=>n+x.bytes,0)!==b.bytes||row.surface==='N'&&b.wireIncluded===b.components.some(c=>c.category==='schema-history'))return false;
   for(const c of b.components){const o=c.origin??{};if(!SOURCE_CATEGORIES.includes(c.category)||c.category==='unresolved'||!hex(c.sourceRef)||!hex(c.sha256)||!nonneg(c.bytes))return false;
    if(row.surface==='N'&&b.kind!=='tool-schemas'&&(!nonneg(o.coldIndex)||!hex(o.coldSha256)))return false;
    if(c.category==='l0'&&row.surface==='N'&&o.textSha256!==row.hostSource?.l0Sha256)return false;
    if(c.category==='dispatch-prompt'&&!dispatches.some(d=>d.seq===o.dispatch?.seq&&d.key===o.dispatch.dispatchKey&&d.sessions.includes(q.session)&&[d.promptSha256,d.fullPromptSha256].includes(o.dispatch.promptSha256)))return false;
    if(['old-reference','public-rule','skill-content'].includes(c.category)){const res=o.resource,rel=c.category==='skill-content'?'skills/team-work-v3/SKILL.md':res?.relative;if(!rel||row.publicResourceDigests?.[rel]!==res?.sha256||c.category==='old-reference'&&(row.arm!=='A'||!rel.startsWith('skills/team-work-v3/references/')))return false}
    if(c.category==='user-approval'&&!authorization.some(a=>a.ref===o.approvalRef&&a.session===q.session&&['user/approval','user/preview-approval'].includes(a.kind)))return false;
    if(o.resultRef){const t=byResult.get(o.resultRef);if(!t||t.session!==q.session||Number(t.ref.slice(1))>=Number(q.ref.slice(1)))return false;
     if(o.tool&&(t.name!==o.tool||t.command!==o.command||t.parent!==o.callRef||t.rawRef!==o.rawRef||t.argsDigest!==o.operationDigest||t.resultDigest!==o.rawResultDigest))return false;
     if(o.rawRef&&!tools.some(v=>v.ref===o.rawRef&&v.parent===o.callRef&&v.resultDigest===o.rawResultDigest))return false;
     if(c.category==='refusal'&&!t.refused||c.category==='on-demand-help'&&t.parseKind!=='help'&&t.command!=='help'||c.category==='normal-card'&&t.refused)return false;
     if(o.tool&&t.refused&&!['refusal','attachment-locator','attachment-read'].includes(c.category))return false;
    }else if(b.kind==='tool-result')return false;
   }
  }
 }
 const targetRows=reqs.filter(target),m=row.milestones,inline=q=>q?.blocks?.flatMap(b=>b.components).find(c=>c.category==='skill-content'),frame=(f,q)=>!!f&&!!q&&f.ref===q.ref&&f.requestId===q.requestId&&f.bytes===q.blocks.reduce((n,b)=>n+b.bytes,0)&&f.wireBytes===q.wire.bytes&&f.sent===q.sent&&f.simulatedSent===q.simulatedSent;
 if(targetRows.length){if(!m||!frame(m.first,targetRows[0])||!frame(m.last,targetRows.at(-1))||m.wholeAttempt?.requests!==new Set(targetRows.map(q=>q.requestId)).size||m.wholeAttempt?.bytes!==sourceLedger(targetRows).bytes)return false;
  const firstInline=targetRows.find(inline);if(firstInline){if(m.skillState!=='full-visible'||!frame(m.afterSkill,firstInline)||m.afterSkill.via!=='inline'||m.afterSkill.resultRef!==inline(firstInline).origin.resultRef||!m.afterSkill.skillLoaded)return false}
  else if(m.afterSkill){const q=targetRows.find(q=>q.ref===m.afterSkill.ref),components=q?.blocks.flatMap(b=>b.components)??[],src=components.find(c=>c.category==='attachment-locator'&&c.origin?.resultRef===m.afterSkill.resultRef&&c.origin?.resource?.kind==='skill'),reads=components.filter(c=>c.category==='attachment-read'&&c.origin?.attachment?.ref===m.afterSkill.resultRef).map(c=>c.origin.resultRef);if(!frame(m.afterSkill,q)||m.afterSkill.via!=='attachment'||!src||!m.afterSkill.skillLoaded||m.skillState!=='full-visible'||m.afterSkill.contentSha256!==row.publicResourceDigests?.['skills/team-work-v3/SKILL.md']||!reads.length||!same(new Set(reads),new Set(m.afterSkill.readRefs)))return false}
  else if(m.skillState!==(targetRows.some(q=>q.blocks.some(b=>b.components.some(c=>c.origin?.resource?.kind==='skill')))?'incomplete':'not-loaded'))return false;
  if(m.first.skillLoaded!==(!!inline(targetRows[0])||m.afterSkill?.ref===m.first.ref))return false;
  const business=tools.find(t=>t.kind==='tool/result'&&target(t)&&['tw','tw-dispatch'].includes(t.name)&&t.parseKind!=='help'&&t.command!=='help');if(business&&(!m.firstBusiness||m.firstBusiness.callRef!==business.parent||!frame(m.firstBusiness.request,targetRows.find(q=>q.requestId===business.requestId))))return false;
  const end=authorization.findLast(a=>a.kind==='assistant/end'&&target(a)),stop=row.businessEvidence.correctionStop?.at(-1);if(end&&(!m.endPoint||m.endPoint.ref!==end.ref||m.endPoint.natural!==end.natural||!frame(m.endPoint.request,targetRows.find(q=>q.requestId===end.requestId))))return false;if(!end&&stop&&(!m.endPoint||m.endPoint.ref!==stop.ref||m.endPoint.natural!==false||!frame(m.endPoint.request,targetRows.find(q=>q.requestId===stop.requestId))))return false;
 }
 const basis=row.sourceLedger?.basis,want=sourceLedger(basis==='actual-external-sent'?targetRows.filter(q=>q.sent&&q.external):basis==='simulated-sent-zero-connection'?targetRows.filter(q=>q.simulatedSent):targetRows,{basis});
 return want.complete&&same(row.sourceLedger,want)&&same(row.sourceUsage,want.buckets)&&same(row.otherSourceLedger,sourceLedger(reqs.filter(q=>!target(q)),{basis:'trusted-other-logical-assembly'}));
 }catch{return false}}
