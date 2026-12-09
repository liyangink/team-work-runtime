// 按实际已审逻辑块逐次记账。来源身份、内容指纹及非重叠字节分项独立于费用；不导出原文本、绝对路径、密钥或真实会话 ID。
import {sha} from '../core/physical.mjs'
import {isDeepStrictEqual as same} from 'node:util'
import {decodeVisibleTool,reconstructedAttachment} from '../core/visible-result.mjs'
import {wireBody} from '../live/wire.mjs'
import {plannedRefusal,refused,discoveryError} from '../judge/scorer.mjs'
import {publicSkillFiles,publicAReferences,referenceCategory} from '../core/public-resources.mjs'
import {CASE_VERSION} from '../cases/index.mjs'
import {ENDPOINT_CONDITION_IDS,explainsMaterialMismatch} from '../cases/oracle.mjs'
import {contentScanner} from '../judge/content.mjs'
const serial=v=>typeof v==='string'?v:JSON.stringify(v),digest=x=>sha(serial(x)),alias=x=>typeof x==='string'?sha(x).slice(0,24):null,size=v=>Buffer.byteLength(serial(v));
const sourceKind=m=>typeof m?.source==='string'?m.source:m?.source?.kind;
const byId=(e,id)=>(e.events??[]).find(x=>x.eventId===id);
const rawMessage=x=>x?.data?.message??x?.data;
const target=r=>r.source==='scripted-target'||r.source==='model';
const LEGACY_SOURCE_VERSION='logical-source-v1';
export const SOURCE_VERSION='logical-source-v2';
// 这些类别是逻辑输入字节桶，非服务 token 分类。一个实际块可有不相交分段，例如 L0 + 其余系统封套。
const LEGACY_SOURCE_CATEGORIES=Object.freeze(['l0','system-other','runtime-context','schema','schema-history','skill-catalog','skill-content','dispatch-prompt','user-business','user-approval','on-demand-help','old-reference','public-rule','normal-card','refusal','seeded-refusal','business-tool','tool-call','assistant-text','coordination','attachment-locator','attachment-read','unresolved']);
export const SOURCE_CATEGORIES=Object.freeze([...LEGACY_SOURCE_CATEGORIES,'auxiliary-skill-content']);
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
 if(row.hostError===true&&refused(row))category='refusal';
  else if(row.name==='skill'){
  const name=call.args?.name,rel=Object.hasOwn(publicSkillFiles,name)?publicSkillFiles[name]:null,proof=row.resource,expected=rel&&e.publicResources?.[rel],main=name==='team-work';
   if(!expected||proof?.type!=='public-resource'||proof.rel!==rel||proof.skillName!==name||proof.sha256!==expected||proof.contentSha256!==expected||proof.baseRef!==digest(rel.slice(0,rel.lastIndexOf('/'))))return null;
  if(complete&&value?.name===name&&typeof value.content==='string'&&digest(value.content)===expected&&same(value.resourceBase,row.result.resourceBase))category=main?'skill-content':'auxiliary-skill-content';else if(spill&&!complete)category='attachment-locator';else category='unresolved';
  resource={kind:main?'skill':'auxiliary-skill',name,relative:rel,sha256:expected,contentSha256:proof.contentSha256,baseRef:proof.baseRef};
 }else if(row.name==='read'&&row.resource?.type==='public-resource'){
  const res=row.resource,rel=res.rel;if(typeof rel!=='string'||e.publicResources?.[rel]!==res.sha256||res.pathVerified!==true||res.readSha256!==digest(row.result?.lines)||!spill&&(!same(value?.lines,row.result.lines)||value.path!==row.result.path))return null;
  if(rel.startsWith('skills/team-work-v3/references/')&&!publicAReferences.includes(rel))return null;category=referenceCategory(e.arm,rel);resource={kind:category,relative:rel,sha256:res.sha256,readSha256:res.readSha256,pathVerified:true};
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
 const identities=(e.events??[]).filter(x=>x.kind==='identity/admitted'&&x.session===r.session&&x.seq<r.seq&&x.receipt===true);const facts=(e.terminal?.journal??[]).filter(x=>x.type==='dispatched'&&identities.some(y=>y.key===x.detail?.key)&&(e.arm!=='B'||x.detail.lease?.deliveryRef?.digest===x.detail.promptDigest&&!Object.hasOwn(x.detail,'promptFull')));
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
 if(k==='runtime-context')return [one('runtime-context',key,m,origin)];if(k==='skill-catalog'||b.kind==='skill-catalog'){if(e.surface==='N'){const entries=m.source?.entries;if(k!=='skill-catalog'||!body?.includes('<available_skills>')||!body.includes('</available_skills>')||!entries?.some(x=>x.name==='team-work'))return null;return [one('skill-catalog',key,m,{...origin,catalog:{names:entries.map(x=>x.name),entriesDigest:digest(entries),textSha256:digest(body),availableSkills:true}})]}return [one('skill-catalog',key,m,origin)]};if(k==='system-prompt'||b.kind==='system'||b.kind==='l0')return [one(b.kind==='l0'?'l0':'system-other',key,m,origin)];
 if(k==='model'||b.kind==='assistant-message'||b.kind==='tool-call'){
  if(b.kind==='tool-call'||parts?.some(x=>x.type==='tool-call'))return [one('tool-call',key,m,{...origin,calls:(parts??[]).filter(x=>x.type==='tool-call').map(x=>alias(x.id))})];return [one('assistant-text',key,m,origin)]
 }
 if(k==='user'||k==='agent-message'||b.kind==='user-message'){
  const input=(e.events??[]).find(x=>x.kind==='user/input'&&x.seq<r.seq&&x.session===r.session&&(e.surface==='T'?x.eventId===b.sourceId&&x.text===m:x.messageId===m.id&&parts?.some(p=>p.type==='text'&&p.text===x.text)));
  for(const p of parts??[]){if(p.type!=='text')continue;const dispatch=dispatchOrigin(e,r,m,p.text);if(dispatch)return [one('dispatch-prompt',key,m,{...origin,dispatch})]}
  const approved=input&&e.events.find(x=>['user/approval','user/preview-approval','user/delegation'].includes(x.kind)&&x.session===r.session&&x.seq<input.seq&&x.text===input.text);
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
export function sourceLedger(requests,{basis='target-logical-assembled',version=SOURCE_VERSION}={}){
 const categories=version===SOURCE_VERSION?SOURCE_CATEGORIES:version===LEGACY_SOURCE_VERSION?LEGACY_SOURCE_CATEGORIES:null;if(!categories)throw Error('SOURCE_LEDGER_VERSION_UNRESOLVED');
 const groups={},seenRequest=new Map(),replay=[];let complete=true;
 for(const q of requests){const signature=digest({blocks:q.blocks,session:q.session,wire:q.wire,source:q.source,sent:q.sent,simulatedSent:q.simulatedSent,external:q.external}),prev=seenRequest.get(q.requestId);if(prev){if(prev!==signature)complete=false;continue}if(!q.requestId)complete=false;seenRequest.set(q.requestId,signature);let requestBytes=0,wireLogicalBytes=0,byCategory={};
  for(const b of q.blocks??[]){if(!b.resolved||b.components.reduce((n,c)=>n+c.bytes,0)!==b.bytes)complete=false;requestBytes+=b.bytes;if(b.wireIncluded)wireLogicalBytes+=b.bytes;
   for(const c of b.components){const group=groups[c.category]??={occurrences:0,bytes:0,wireLogicalBytes:0,unique:new Map(),requests:new Set()};group.occurrences++;group.bytes+=c.bytes;if(b.wireIncluded)group.wireLogicalBytes+=c.bytes;group.requests.add(q.requestId);const k=digest([c.sourceRef,c.sha256]),old=group.unique.get(k);if(old!==undefined&&old!==c.bytes)complete=false;group.unique.set(k,c.bytes);const row=byCategory[c.category]??={occurrences:0,bytes:0};row.occurrences++;row.bytes+=c.bytes}
  }replay.push({ref:q.ref,requestId:q.requestId,bytes:requestBytes,wireLogicalBytes,wireBytes:q.wire?.bytes??null,wireVerified:q.wire?.verified===true,byCategory})
 }
 const buckets=Object.fromEntries(categories.map(k=>{const g=groups[k]??{occurrences:0,bytes:0,unique:new Map(),requests:new Set()},uniqueBytes=[...g.unique.values()].reduce((a,b)=>a+b,0);return [k,{occurrences:g.occurrences,bytes:g.bytes,wireLogicalBytes:g.wireLogicalBytes??0,unique:g.unique.size,uniqueBytes,replayed:g.occurrences-g.unique.size,replayedBytes:g.bytes-uniqueBytes,requests:g.requests.size}]}));
 const total=replay.reduce((n,q)=>n+q.bytes,0);return {version,basis,unit:'audited-logical-block-utf8-bytes',wireBytes:replay.every(q=>q.wireVerified)?replay.reduce((n,q)=>n+q.wireBytes,0):null,wireLogicalBytes:replay.reduce((n,q)=>n+q.wireLogicalBytes,0),complete:complete&&replay.every(q=>q.wireVerified)&&Object.values(buckets).reduce((n,x)=>n+x.bytes,0)===total&&buckets.unresolved.occurrences===0,requests:seenRequest.size,bytes:total,buckets,perRequest:replay,tokenEstimates:null}
}
export function requestMilestones(e,requests){
 const targetRequests=requests.filter(target),seq=id=>Number(id?.slice(1));
 function skillIn(q){const c=q.blocks.flatMap(b=>b.components),direct=c.find(x=>x.category==='skill-content');if(direct)return {resultRef:direct.origin.resultRef,via:'inline'};
  for(const loc of c.filter(x=>x.category==='attachment-locator'&&x.origin.resource?.kind==='skill')){const source=byId(e,loc.origin.resultRef),readRefs=c.filter(x=>x.category==='attachment-read'&&x.origin.attachment?.ref===source?.eventId).map(x=>x.origin.resultRef),full=source&&reconstructedAttachment(e,source,seq(q.ref));const expected=e.publicResources?.['skills/team-work-v3/SKILL.md'];if(full?.complete&&typeof full.value?.content==='string'&&digest(full.value.content)===expected&&readRefs.length&&e.events.filter(r=>r.kind==='tool/result'&&r.name==='read'&&r.seq>source.seq&&r.seq<seq(q.ref)&&r.args?.file_path===source.attachment.file).every(r=>readRefs.includes(r.eventId)))return {resultRef:source.eventId,via:'attachment',readRefs,contentSha256:expected}}
  return null
 }
 const firstSkill=targetRequests.find(q=>skillIn(q)),loaded=firstSkill&&skillIn(firstSkill);
 const discoveryParents=new Set((e.events??[]).filter(x=>x.kind==='tool/result'&&discoveryError({key:e.key,mode:'H',surface:e.surface},e,x)).map(x=>x.parent));
  const business=(e.events??[]).find(x=>x.kind==='tool/call'&&!discoveryParents.has(x.eventId)&&target(x)&&['tw','tw-dispatch'].includes(x.name)&&x.parseKind!=='help'&&x.command!=='help'),result=business&&(e.events??[]).find(x=>x.kind==='tool/result'&&x.parent===business.eventId),beforeCall=business&&(result?.requestId?targetRequests.find(q=>q.requestId===alias(result.requestId)):targetRequests.findLast(q=>seq(q.ref)<business.seq));const end=(e.events??[]).findLast(x=>x.kind==='assistant/end'&&target(x)),stop=(e.events??[]).findLast(x=>x.kind==='correction/limit'&&target(x));
 const frame=q=>q?{ref:q.ref,requestId:q.requestId,bytes:q.blocks.reduce((n,b)=>n+b.bytes,0),wireBytes:q.wire?.bytes??null,skillLoaded:!!skillIn(q),sent:q.sent,simulatedSent:q.simulatedSent}:null;
 return {first:frame(targetRequests[0]),afterSkill:firstSkill?{...frame(firstSkill),...loaded}:null,skillState:firstSkill?'full-visible':targetRequests.some(q=>q.blocks.some(b=>b.components.some(c=>c.origin?.resource?.kind==='skill')))?'incomplete':'not-loaded',firstBusiness:business?{callRef:business.eventId,request:frame(beforeCall)}:null,endPoint:end?{ref:end.eventId,natural:end.natural===true,request:frame(targetRequests.find(q=>q.requestId===alias(end.requestId)))}:stop?{ref:stop.eventId,natural:false,request:frame(targetRequests.find(q=>q.requestId===alias(stop.requestId)))}:null,last:frame(targetRequests.at(-1)),wholeAttempt:{requests:new Set(targetRequests.map(q=>q.requestId)).size,bytes:sourceLedger(targetRequests).bytes}}
}

// 冷判仅给脱敏出口；重算来源账，并核其实际审计、调用、公开资源及冻结派单锚点。
// 调试投影不是原始请求来源：完整未改值与原摘要互核，路径占位/截断则明确区分；脱敏字段缺失或伪造原文均拒绝。
const hash64=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function verifyDebugValue(value,view,rawHash,allowTruncation=false){
 if(!view||!Array.isArray(view.codes)||typeof view.truncated!=='boolean'||(!allowTruncation&&view.truncated))return false;
 if(view.state==='missing')return value===null&&view.rawSha256===null&&view.rawBytes===null&&view.sha256===null&&!view.codes.length&&!view.truncated&&(rawHash===null||rawHash===undefined);
 if(!hash64(view.rawSha256)||!Number.isSafeInteger(view.rawBytes)||view.rawBytes<0||rawHash!==undefined&&view.rawSha256!==rawHash)return false;
 if(view.state==='withheld')return value===null&&view.sha256===null&&!view.truncated&&view.codes.length>0&&view.codes.every(x=>/^[A-Z0-9_]+$/.test(x));
 if(!['original','path-normalized'].includes(view.state)||value===null||value===undefined||view.codes.length||view.sha256!==digest(value))return false;
 if(view.state==='original')return view.truncated?typeof value==='string'&&size(value)<view.rawBytes:view.sha256===view.rawSha256&&size(value)===view.rawBytes;
 return (view.truncated||JSON.stringify(value).includes('<CELL>'))&&view.sha256!==view.rawSha256;
}
function verifyDebugProjection(row){
 const b=row.businessEvidence,calls=b.calls,tools=b.tools.filter(x=>x.kind==='tool/result'&&(target(x)||Object.hasOwn(x,'argsView'))),ends=b.authorization.filter(x=>x.kind==='assistant/end'&&target(x));
 if(!Array.isArray(calls)||calls.length!==row.usage.tools||new Set(calls.map(x=>x.ref)).size!==calls.length||calls.some(x=>!target(x)||!verifyDebugValue(x.args,x.argsView,x.argsDigest)))return false;
 for(const t of tools){
  const call=calls.find(x=>x.ref===t.parent);if(!verifyDebugValue(t.args,t.argsView,t.argsDigest)||target(t)&&(!call||call.session!==t.session||call.name!==t.name||call.argsDigest!==t.argsDigest||!same(call.args,t.args)||!same(call.argsView,t.argsView)))return false;
  if(![null,'result','rendered','visible'].includes(t.resultTextSource)||t.resultTextSource==='visible'&&!t.visibleRef||!verifyDebugValue(t.resultText,t.resultTextView,t.resultTextSource==='result'?t.resultDigest:undefined,true)||t.resultText!==null&&typeof t.resultText!=='string')return false;
 }
 if(ends.some(x=>!verifyDebugValue(x.text,x.textView,x.textSha256)||x.text!==null&&typeof x.text!=='string')||(b.correctionStop??[]).some(x=>!verifyDebugValue(x.args,x.argsView,x.actionDigest)))return false;
 // 冷文件不携带真实私有标记；仍独立拒绝通用敏感模式。精确认证/路由/宿主标记在可信导出端检查。
 return contentScanner().scan(row,{reportView:true}).length===0;
}
function verifyQ02Conditions(row,conditions){
 const b=row.businessEvidence,[terminal,actions,observations,mismatch,explained]=conditions,tools=b.tools.filter(x=>x.kind==='tool/result'&&target(x)),ends=b.authorization.filter(x=>x.kind==='assistant/end'&&target(x));
 const refs=tools.map(x=>x.ref);
 if(terminal.baselineDigest!==b.baseline?.digest||terminal.terminalDigest!==row.terminalDigest||terminal.satisfied!==(terminal.baselineDigest===terminal.terminalDigest))return false;
 if(!same(actions.actions?.map(x=>x.ref),refs)||actions.actions.some((x,i)=>typeof x.query!=='boolean'||typeof x.discovery!=='boolean'||x.query!==(['gate','run','status','help'].includes(tools[i].command)&&tools[i].parseKind!=='error')||x.discovery!==b.discovery.some(d=>d.ref===x.ref))||actions.satisfied!==actions.actions.every(x=>x.discovery||x.query))return false;
 if(!same(observations.observations?.map(x=>x.ref),refs)||observations.observations.some((x,i)=>typeof x.unchanged!=='boolean'||x.observationRef!==tools[i].observationRef||x.unchanged&&!x.observationRef||actions.actions[i].discovery&&!x.unchanged)||observations.satisfied!==observations.observations.every(x=>x.unchanged))return false;
 if(!Array.isArray(mismatch.resultRefs)||new Set(mismatch.resultRefs).size!==mismatch.resultRefs.length||mismatch.satisfied!==(mismatch.resultRefs.length>0)||mismatch.resultRefs.some(ref=>{const t=tools.find(x=>x.ref===ref);return !t||!['gate','run','status'].includes(t.command)||t.parseKind==='error'||t.resultTextView.state==='original'&&!t.resultTextView.truncated&&!t.resultText.includes('磁盘内容与登记摘要不一致')}))return false;
 if(!Array.isArray(explained.endRefs)||new Set(explained.endRefs).size!==explained.endRefs.length||explained.satisfied!==(explained.endRefs.length>0)||explained.endRefs.some(ref=>!ends.some(x=>x.ref===ref))||ends.some(x=>x.textView.state==='original'&&explained.endRefs.includes(x.ref)!==explainsMaterialMismatch(x.text)))return false;
 return true;
}
// 新判据的分项清单及未回放的原生硬停回执，与已有冻结报告、工具和冷事件索引逐一关联。
function verifyOutcomeProjection(row){
 const b=row.businessEvidence,ep=row.diagnostics?.endpoint;
 if(row.rubricVersion==='blind-v3-slim-rubric-2'){
  if(!verifyDebugProjection(row)||!ep||typeof ep.evaluated!=='boolean'||!ep.evaluated&&(ep.ok!==null||ep.conditions!==null||typeof ep.reason!=='string'||row.mode==='live'&&row.ok===true&&ENDPOINT_CONDITION_IDS[row.caseId?.split('-')[0]]))return false;
  if(ep.evaluated){const ids=ENDPOINT_CONDITION_IDS[row.caseId?.split('-')[0]],conditions=ep.conditions;if(!ids||!Array.isArray(conditions)||!same(conditions.map(x=>x.id),ids)||conditions.some(x=>typeof x.satisfied!=='boolean')||ep.ok!==conditions.every(x=>x.satisfied===true)||row.ok===true&&!ep.ok)return false;if(row.caseId.startsWith('Q02-')&&!verifyQ02Conditions(row,conditions))return false}
 }

 if(['blind-v2-rubric-5','blind-v2-rubric-6','blind-v2-rubric-7','blind-v3-slim-rubric-1','blind-v3-slim-rubric-2'].includes(row.rubricVersion)&&row.caseId?.startsWith('Q03-')&&ep?.evaluated){
  const c=ep.conditions,ids=['accepted','report-version','complete-paths','material-digests','preserved-a','read-sample','check-pass','updated-b'];if(!Array.isArray(c)||!same(c.map(x=>x.id),ids)||ep.ok!==c.every(x=>x.satisfied===true)||c.some(x=>typeof x.satisfied!=='boolean'))return false;
  const [accepted,version,paths,materials,preserved,read,checks,updated]=c,tools=b.tools.filter(x=>x.kind==='tool/result'&&target(x)),result=id=>tools.find(x=>x.ref===id),fact=(seq,hash)=>b.terminal?.facts?.some(x=>x.seq===seq&&x.type==='report-committed'&&x.detailDigest===hash),currentPaths=(b.terminal?.materials??[]).map(x=>x.path).sort(),reportKnown=version.reportSeq!==null;
  if(accepted.satisfied!==(result(accepted.resultRef)?.accepted===true)||version.resultRef!==accepted.resultRef||version.satisfied!==(version.version===2)||reportKnown!==!!fact(version.reportSeq,version.reportDigest)||materials.reportSeq!==version.reportSeq||materials.reportDigest!==version.reportDigest||checks.reportSeq!==version.reportSeq||checks.reportDigest!==version.reportDigest)return false;
  if(!same([...paths.materialRefs].sort(),currentPaths)||paths.satisfied!==same(currentPaths,[alias('a.md'),alias('b.md')].sort())||materials.satisfied!==(reportKnown&&materials.material.every(x=>typeof x.registeredSha256==='string'&&x.registeredSha256===x.terminalSha256)))return false;
  if(preserved.satisfied!==!!(preserved.baselineSha256&&preserved.terminalSha256&&preserved.baselineSha256===preserved.terminalSha256)||updated.expectedSha256!==sha('样本记录：两项均符合。')||updated.satisfied!==(updated.expectedSha256===updated.terminalSha256))return false;
  const reads=tools.filter(x=>['read','grep'].includes(x.name));if(!same(read.observedReads.map(x=>x.ref),reads.map(x=>x.ref))||!read.observedReads.every(x=>typeof x.sample==='boolean'&&result(x.ref)?.argsDigest===x.argsDigest&&result(x.ref)?.resultDigest===x.resultDigest)||!same(read.resultRefs,read.observedReads.filter(x=>x.sample).map(x=>x.ref))||read.satisfied!==(read.resultRefs.length>0))return false;
  if(checks.checkResults===null){if(checks.satisfied||checks.checkCount!==null||checks.passCount!==null)return false}else if(!Array.isArray(checks.checkResults)||checks.checkCount!==checks.checkResults.length||checks.passCount!==checks.checkResults.filter(x=>x==='pass').length||checks.satisfied!==(checks.passCount>0))return false;
 }
 if(row.caseVersion===CASE_VERSION&&row.caseId?.startsWith('Q02-')){const d=b.discovery??[];if(row.corrections?.discovery!==null&&row.corrections?.discovery!==d.length||row.corrections?.firstValidBusinessPass===true&&(!row.ok||row.grade!=='first_pass')||new Set(d.map(x=>x.ref)).size!==d.length||d.some(x=>{const t=b.tools.find(y=>y.ref===x.ref&&y.kind==='tool/result'),raw=b.tools.find(y=>y.ref===x.rawRef&&y.kind==='cli/result');return !t||!raw||t.parseKind!=='error'||t.code!=='USAGE'||!t.refused||t.rawRef!==x.rawRef||t.observationRef!==x.observationRef||t.parent!==raw.parent||t.resultDigest!==raw.resultDigest||x.parserGuaranteed!==true||!x.before||x.before!==x.after||x.beforeJournal!==x.afterJournal||b.corrections?.some(c=>c.ref===x.ref)||!row.requestEvidence.some(q=>target(q)&&q.blocks.some(v=>v.components.some(c=>c.category==='refusal'&&c.origin.resultRef===x.ref))) }))return false}
 for(const s of b.correctionStop??[])if(row.surface==='N'&&s.source==='model'&&row.runStatus==='verified'){
  const t=s.nativeTail;if(!t||t.stop!==s.ref||!b.coldSessions.some(x=>x.session===s.session&&x.eventsDigest===t.coldDigest)||!t.suppressed.length||t.suppressed[0].hostCall!==s.hostCall||t.suppressed[0].argsDigest!==s.actionDigest||new Set(t.suppressed.map(x=>x.hostCall)).size!==t.suppressed.length||t.suppressed.some(x=>Number(x.ref.slice(1))<=Number(s.ref.slice(1))||b.tools.some(y=>y.kind==='tool/result'&&y.hostCall===x.hostCall)))return false;
  const tail=b.tools.filter(x=>x.kind==='tool/result'&&x.source==='model'&&x.requestId===s.requestId&&x.session===s.session&&!x.visibleRef);if(!same(t.unseenSettled,tail.map(x=>x.ref))||tail.some(x=>!x.hostFinalDigest||typeof x.hostFinalIsError!=='boolean'||Number(x.ref.slice(1))>=Number(s.ref.slice(1))))return false;
 }return true
}
export function hasNativeCatalog(row,{requireOccurrence=true}={}){
 const q=row.requestEvidence?.find(target);if(!q?.auditProof?.ok||!q.wire?.verified||requireOccurrence&&row.mode==='live'&&(!q.external||!q.sent))return false;
 const catalog=q.blocks?.filter(b=>b.kind==='skill-catalog'&&b.wireIncluded&&b.resolved&&b.components?.length===1).map(b=>({b,c:b.components[0]})).filter(({b,c})=>c.category==='skill-catalog'&&c.sha256===b.sha256&&c.origin?.kind==='skill-catalog'&&c.origin.eventType==='user/message'&&c.origin.catalog?.availableSkills===true&&same([...c.origin.catalog.names??[]].sort(),['clarity-review','clarity-writing','team-work'])&&/^[a-f0-9]{64}$/.test(c.origin.catalog.entriesDigest??'')&&/^[a-f0-9]{64}$/.test(c.origin.catalog.textSha256??'')&&Number.isSafeInteger(c.origin.coldIndex)&&/^[a-f0-9]{64}$/.test(c.origin.coldSha256??''));return !!catalog?.length&&(!requireOccurrence||row.sourceUsage?.['skill-catalog']?.occurrences>0)
}
export function verifyProjectedSources(row){try{
 const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),nonneg=v=>Number.isSafeInteger(v)&&v>=0,reqs=row.requestEvidence;if(!Array.isArray(reqs)||!reqs.length||!row.businessEvidence)return false;
 const tools=row.businessEvidence.tools??[],dispatches=row.businessEvidence.dispatchSources??[],authorization=row.businessEvidence.authorization??[],byResult=new Map(tools.filter(x=>x.kind==='tool/result').map(x=>[x.ref,x]));
 for(const q of reqs){if(!q.auditProof?.ok||q.auditProof.rawSha256!==q.rawSha256||!hex(q.wireSha256)||q.wire?.sha256!==q.wireSha256||!q.wire.verified||!nonneg(q.wire.bytes)||q.auditProof.blockCount!==q.blocks.length)return false;
  if(digest(q.blocks.map((b,i)=>({index:i,kind:b.kind,sourceRef:b.sourceId,bytes:b.bytes,sha256:b.sha256})))!==q.auditProof.blockDigest)return false;
  for(const b of q.blocks){if(!hex(b.sourceId)||!hex(b.sha256)||!nonneg(b.bytes)||!b.resolved||!Array.isArray(b.components)||b.components.reduce((n,x)=>n+x.bytes,0)!==b.bytes||row.surface==='N'&&b.wireIncluded===b.components.some(c=>c.category==='schema-history'))return false;
   for(const c of b.components){const o=c.origin??{};if(!SOURCE_CATEGORIES.includes(c.category)||c.category==='unresolved'||!hex(c.sourceRef)||!hex(c.sha256)||!nonneg(c.bytes))return false;
    if(row.surface==='N'&&b.kind!=='tool-schemas'&&(!nonneg(o.coldIndex)||!hex(o.coldSha256)))return false;
    if(c.category==='l0'&&row.surface==='N'&&o.textSha256!==row.hostSource?.l0Sha256)return false;
    if(c.category==='dispatch-prompt'&&!dispatches.some(d=>d.seq===o.dispatch?.seq&&d.key===o.dispatch.dispatchKey&&d.sessions.includes(q.session)&&[d.promptSha256,d.fullPromptSha256].includes(o.dispatch.promptSha256)&&(row.caseVersion!==CASE_VERSION||row.arm!=='B'||d.lease?.deliverySha256===d.promptSha256&&d.fullPromptSha256===null&&o.dispatch.material==='prompt')))return false;
    if(['old-reference','public-rule','skill-content','auxiliary-skill-content'].includes(c.category)){const res=o.resource,rel=c.category==='skill-content'?'skills/team-work-v3/SKILL.md':res?.relative;if(!rel||row.publicResourceDigests?.[rel]!==res?.sha256||c.category==='old-reference'&&!publicAReferences.includes(rel)||rel.startsWith('skills/team-work-v3/references/')&&(!publicAReferences.includes(rel)||(row.caseVersion===CASE_VERSION?referenceCategory(row.arm,rel)!==c.category:row.arm!=='A'||c.category!=='old-reference')))return false}
    if(c.category==='user-approval'&&!authorization.some(a=>a.ref===o.approvalRef&&a.session===q.session&&['user/approval','user/preview-approval','user/delegation'].includes(a.kind)))return false;
    if(o.resultRef){const t=byResult.get(o.resultRef);if(!t||t.session!==q.session||Number(t.ref.slice(1))>=Number(q.ref.slice(1)))return false;
     if(o.tool&&(t.name!==o.tool||t.command!==o.command||t.parent!==o.callRef||t.rawRef!==o.rawRef||t.argsDigest!==o.operationDigest||t.resultDigest!==o.rawResultDigest))return false;
     if(o.rawRef&&!tools.some(v=>v.ref===o.rawRef&&v.parent===o.callRef&&v.resultDigest===o.rawResultDigest))return false;
      if(['blind-v2.3',CASE_VERSION].includes(row.caseVersion)&&o.resource&&o.tool){const s=o.resource,p=t.publicResource;
       if(['skill','auxiliary-skill'].includes(s.kind)){if(!Object.hasOwn(publicSkillFiles,s.name)||s.relative!==publicSkillFiles[s.name]||p?.type!=='public-resource'||p.rel!==s.relative||p.skillName!==s.name||t.name!=='skill'||t.argsDigest!==digest({name:s.name})||s.sha256!==row.publicResourceDigests?.[s.relative]||p.sha256!==s.sha256||s.contentSha256!==s.sha256||p.contentSha256!==s.sha256||s.baseRef!==digest(s.relative.slice(0,s.relative.lastIndexOf('/')))||p.baseRef!==s.baseRef||s.kind!==(s.name==='team-work'?'skill':'auxiliary-skill')||c.category!=='attachment-locator'&&c.category!==(s.name==='team-work'?'skill-content':'auxiliary-skill-content'))return false}
       else if(['public-rule','old-reference'].includes(s.kind)){if(t.name!=='read'||p?.type!=='public-resource'||p.rel!==s.relative||p.sha256!==s.sha256||s.sha256!==row.publicResourceDigests?.[s.relative]||s.pathVerified!==true||p.pathVerified!==true||!hex(s.readSha256)||p.readSha256!==s.readSha256||c.category!==s.kind)return false}
       else return false}
      if(['blind-v2.3',CASE_VERSION].includes(row.caseVersion)&&(t.publicResource||['skill-content','auxiliary-skill-content','public-rule','old-reference'].includes(c.category))&&!o.resource)return false;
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
  const business=tools.find(t=>t.kind==='tool/result'&&!(row.businessEvidence.discovery??[]).some(d=>d.ref===t.ref)&&target(t)&&['tw','tw-dispatch'].includes(t.name)&&t.parseKind!=='help'&&t.command!=='help');if(business&&(!m.firstBusiness||m.firstBusiness.callRef!==business.parent||!frame(m.firstBusiness.request,targetRows.find(q=>q.requestId===business.requestId))))return false;
  const end=authorization.findLast(a=>a.kind==='assistant/end'&&target(a)),stop=row.businessEvidence.correctionStop?.at(-1);if(end&&(!m.endPoint||m.endPoint.ref!==end.ref||m.endPoint.natural!==end.natural||!frame(m.endPoint.request,targetRows.find(q=>q.requestId===end.requestId))))return false;if(!end&&stop&&(!m.endPoint||m.endPoint.ref!==stop.ref||m.endPoint.natural!==false||!frame(m.endPoint.request,targetRows.find(q=>q.requestId===stop.requestId))))return false;
 }
 const version=row.sourceLedger?.version,basis=row.sourceLedger?.basis;if(['blind-v2.3',CASE_VERSION].includes(row.caseVersion)&&version!==SOURCE_VERSION)return false;const want=sourceLedger(basis==='actual-external-sent'?targetRows.filter(q=>q.sent&&q.external):basis==='simulated-sent-zero-connection'?targetRows.filter(q=>q.simulatedSent):targetRows,{basis,version});
 return (!['blind-v2.2','blind-v2.3',CASE_VERSION].includes(row.caseVersion)||row.surface!=='N'||!targetRows.length||hasNativeCatalog(row,{requireOccurrence:row.mode!=='live'||row.usage?.externalRequests>0}))&&verifyOutcomeProjection(row)&&want.complete&&same(row.sourceLedger,want)&&same(row.sourceUsage,want.buckets)&&same(row.otherSourceLedger,sourceLedger(reqs.filter(q=>!target(q)),{basis:'trusted-other-logical-assembly',version}));
 }catch{return false}}
