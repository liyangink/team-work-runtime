// 独立动态来源验证：只有实际输入块、特定真实回执字段、已核实身份及预标用户事件可以成为公开值。
import assert from "node:assert/strict"
import {sha,json,A02_QUOTE} from "./fixture.mjs"
import {cardDigest,cardList,sameCard} from "../judge/presentation.mjs"
import {presentedCardsAt} from "./oracle.mjs"
const digest=v=>sha(typeof v==="string"?v:json(v)),same=(a,b)=>json(a)===json(b),target=e=>["scripted-target","model"].includes(e.source)&&e.phase==="drive"
const lookup=(o,p)=>p.reduce((v,k)=>v?.[k],o)
const events=ev=>ev.events??[], arr=x=>Array.isArray(x)?x:[]
const calls=ev=>events(ev).filter(e=>target(e)&&e.kind==="tool/call")
const command=e=>e.name==="tw-dispatch"?"tw-dispatch":e.command??e.args?.args?.[0]
const flag=(e,k)=>{const a=e.args?.args??e.argv??[],i=a.indexOf("--"+k);return i<0?undefined:a[i+1]}
const noTask=new Set(["A22","A23","R01","R02","R03","X01"])
const refsByCase={A01:["gap.answer"],A02:["raw.A02"],A12:["directRaw","directModel"],A25:["gap.amend"],M03:["priorManifest"],M04:["priorManifest"],M05:["priorManifest"],M07:["priorManifest"],X28:["priorManifest"],X05:["gap.answer"],X06:["gap.answer"],A10:["plan.replay"],A11:["terminalKey","S"],A29:["terminalKey","S"],R05:["V1"],R06:["V1"],R07:["V1"],R12:["refresh"],R14:["oldWave"],R16:["oldKey"],R17:["oldKey"],R18:["oldKey"],R21:["plan.repair"],R24:["migrationChoice"],X15:["R"],X16:["R"],X17:["R"],X18:["R"],X19:["R"],X20:["R"],X34:["T.other"],X35:["R"],X37:["oldKey"],X42:["terminalKey","S"],M10:["parentSession"]}
// 起始原事实与模型后来选择的动作是两类证据；初始合法可见性不依赖后续动作是否成功。
const initialCardRefs={A24:["human"],A25:["human"],R12:["refresh"],R13:["refresh"],X21:["human","refresh"],X22:["human","refresh"],X23:["human","refresh"],X24:["round"],X25:["K"]}
const initialNames=new Set(["T","T.other","D","W","Scope","parentSession","oldKey","oldWave","R","refresh","plan.replay","plan.repair","raw.A02","directRaw","directModel","gap.amend","priorManifest","reviewScope"])
function activationOf(id,name){
  if(name.startsWith("initial-card.")||initialNames.has(name)||id==="X05"&&name==="gap.answer"||["A29","X42"].includes(id)&&["S","terminalKey"].includes(name))return {stage:"initial"}
  if(name==="V1")return {stage:"future",trigger:{kind:"tool/result",command:"restore",flag:"list",values:{path:"work/a.md"},ok:true},consumer:{command:"restore",flag:"source"}}
  if(name==="gap.answer")return {stage:"future",trigger:{kind:"tool/result",command:"intent",flagAbsent:"answer-gap",ok:true,...(id==="A01"?{subject:{path:["gaps"],field:"question",equals:"是否附表？"}}:{})},consumer:{command:"intent",flag:"answer-gap"}}
  if(["terminalKey","S"].includes(name))return {stage:"future",trigger:{kind:"member/notification",plannedEventId:"terminal-receipt"},consumer:{command:"agent-map"}}
  if(name==="migrationChoice")return {stage:"future",trigger:{kind:"user/message",plannedEventId:"version-choice"},consumer:{command:"decide"}}
  throw Error("缺独立动态事实启动条件："+id+"/"+name)
}
const firstRequest=ev=>events(ev).find(r=>r.kind==="request"&&r.sent===true&&r.session===ev.sessionIdentity?.sessionId)
const requestBefore=(ev,needed)=>events(ev).findLast(r=>r.kind==="request"&&r.sent===true&&(!needed||r.seq<needed.seq)&&r.session===ev.sessionIdentity?.sessionId)
const blockContent=b=>b?.content
function sourceMatches(b,e){return b.sourceId===e.eventId&&(same(b.content,e.result)||same(b.content?.result,e.result)&&b.kind==="coordination"||same(b.content,e.content)||same(b.content,e.text))}
function roleHeader(prompt){const header=String(prompt).split("\n").slice(0,5).join("\n"),task=/任务：([^；\n]+)/.exec(header)?.[1],key=/^# (?:派单|续派|续派全量变体)（key: ([^）]+)）/m.exec(header)?.[1],role=/角色：([^；\n]+)/.exec(header)?.[1],wave=/波：([^；\n]+)/.exec(header)?.[1];return {task,key,role,wave}}
function scopeInPrompt(prompt,identity){const rows=identity.writables??[];return Array.isArray(rows)&&rows.every(r=>typeof r.path==="string"&&String(prompt).includes(r.path)&&String(prompt).includes(r.artifactKind??r.kind))&&(rows.length!==0||identity.historical===true||/可写范围为空|只读|不得写|无文件|none|可写路径.*空/.test(prompt))}
function resultPaths(obj,pred,path=[]){const found=[];if(!obj||typeof obj!=="object")return found;for(const [k,v]of Object.entries(obj)){const p=[...path,Array.isArray(obj)?Number(k):k];if(pred(v,p,obj))found.push({path:p,value:v,object:obj});if(v&&typeof v==="object")found.push(...resultPaths(v,pred,p))}return found}
function findVisibleReceipt(ev,rq,selector){
  if(!rq)return [];const seen=[];for(const b of arr(rq.blocks)){const event=events(ev).find(e=>e.eventId===b.sourceId);if(!event||event.kind!=="tool/result"||!event.callId||!sourceMatches(b,event)||event.seq>=rq.seq)continue;const results=selector(event.result,event);for(const res of results)seen.push({source:"receipt",event,path:["result",...res.path],value:res.value,block:b})}return seen
}
function cardPaths(r){
  const out=[];function add(c,p){if(c&&(c.decisionId||c.code==="ARCHIVE_CONFIRM_REQUIRED")&&cardList(c).some(x=>x===c))out.push({card:c,path:p})}
  add(r,[]);add(r.card,["card"]);add(r.intakeCard,["intakeCard"]);for(const k of ["pendingDecisions","staleDecisions"])arr(r[k]).forEach((c,i)=>add(c,[k,i]));for(const k of ["pendingDecisions","staleDecisions"])arr(r.card?.[k]).forEach((c,i)=>add(c,["card",k,i]));
  const grouped=new Map();for(const row of out){const id=row.card.decisionId??"archive";const prior=grouped.get(id)??[];prior.push(row);grouped.set(id,prior)}
  const selected=[];for(const rows of grouped.values()){
    // 同一回执的便捷卡封套可能省略 binding/readiness/seq；用实际 pending/stale 全卡，不把外壳当第二张卡。
    const full=rows.filter(x=>x.path.includes("pendingDecisions")||x.path.includes("staleDecisions"));const candidates=full.length?full:rows;
    const base=candidates[0];if(candidates.some(x=>!sameCard(x.card,base.card))||rows.some(x=>x.card.decisionId===base.card.decisionId&&(!same(x.card.choices,base.card.choices)||x.card.kind!==undefined&&base.card.kind!==undefined&&x.card.kind!==base.card.kind||x.card.binding!==undefined&&base.card.binding!==undefined&&!same(x.card.binding,base.card.binding))))continue;selected.push(base)
  }return selected
}
function publicRows(ev,rq,selector){const rows=findVisibleReceipt(ev,rq,selector);return rows.filter((x,i)=>i===0||!rows.slice(0,i).some(y=>same(y.value,x.value)&&x.event.eventId===y.event.eventId&&same(y.path,x.path)))}
function receiptValue(ev,rq,selector,expected,subject){const rows=publicRows(ev,rq,selector).filter(x=>expected===undefined||same(x.value,expected));if(!rows.length)return null
  // 同一主体可在真实后续查询重复出现；以最近已入模的确切回执核唯一对象，不能择数组第一项。
  const max=Math.max(...rows.map(x=>x.event.seq)),last=rows.filter(x=>x.event.seq===max);if(last.length!==1)return null;return {...last[0],subject}
}
function initialValue(rq,value,subject){const b=arr(rq?.blocks).filter(b=>b.sourceId==="user/initial"&&typeof b.content==="string"&&b.content.includes(value));return b.length===1?{source:"initial-user",event:{eventId:"user/initial",seq:rq.seq},path:["blocks",rq.blocks.indexOf(b[0]),"content"],value,block:b[0],subject}:null}
function admittedPrompt(identity){if(!identity)return null;const key=identity.admittedPromptKind??(identity.hostKind==="controlled-host"?(identity.promptFull?"promptFull":"prompt"):null);if(!["prompt","promptFull"].includes(key))return null;return {key,text:identity[key],digest:identity[key+"Digest"]}}
function frozenValue(ev,rq,value,name){const id=ev.sessionIdentity,selected=admittedPrompt(id),prompt=selected?.text,b=arr(rq?.blocks).filter(x=>x.kind==="frozen-prompt"&&x.sourceId==="dispatch/"+id?.promptDigest&&x.content===prompt);if(!id?.admitted||!prompt||b.length!==1||sha(prompt)!==selected.digest)return null
  const headers=roleHeader(prompt);if(headers.task!==id.task||headers.key!==id.key||headers.role!==id.role||headers.wave!==id.wave)return null
  if(name==="Scope"?!scopeInPrompt(prompt,id):name==="T"?headers.task!==value:name==="D"?headers.key!==value:headers.wave!==value)return null
  const admission=events(ev).filter(e=>e.kind==="identity/admitted"&&e.session===id.sessionId&&e.key===id.key&&e.wave===id.wave&&e.admitted===true);const e=admission.at(-1);if(!e)return null
  return {source:"frozen-prompt",event:e,path:["identity",name==="Scope"?"writables":name==="D"?"key":name==="W"?"wave":"task"],value,block:b[0],subject:name}
}
function notificationValue(ev,rq,field,expected){const rows=[];for(const b of arr(rq?.blocks)){const e=events(ev).find(x=>x.eventId===b.sourceId);if(e?.kind!=="member/notification"||e.notificationVerified!==true||!same(e.content,b.content))continue;for(const [i,r] of arr(e.content.receipts).entries()){if(r[field]!==undefined&&(expected===undefined||r[field]===expected)&&r.admitted===true){const proof=events(ev).filter(x=>arr(e.proofEvents).includes(x.eventId)&&x.kind==="terminal/delivery"&&x.session===r.sessionId&&x.key===r.key);if(proof.length===1)rows.push({source:"notification",event:e,path:["content","receipts",i,field],value:r[field],block:b,subject:"已核终端收单"})}}}return rows.length===1?rows[0]:null}
function userEventValue(ev,rq,decisionId,choice,field){const rows=[];for(const b of arr(rq?.blocks)){const e=events(ev).find(x=>x.eventId===b.sourceId);if(e?.kind!=="user/message"||e.text!==b.content)continue;
 const primary=e.audit?.ok===true&&e.audit.authorized===true&&e.decisionId===decisionId&&e.choice===choice;
 const additions=arr(e.authorizations).map((a,i)=>({a,i})).filter(({a})=>a.decisionId===decisionId&&a.choice===choice&&(a.audit??a.receipt)?.ok===true&&(a.audit??a.receipt)?.authorized===true);
 if(primary)rows.push({source:"user-event",event:e,path:[field],value:e[field],block:b,subject:"原用户答复"});else if(additions.length===1)rows.push({source:"user-event",event:e,path:["authorizations",additions[0].i,field],value:additions[0].a[field],block:b,subject:"同条原话的独立第二目标"})
 }return rows.length===1?rows[0]:null}
function sourceFor(ev,rq,name){const b=ev.bindings??{},member=ev.actor!=="Lead"
  if(name.startsWith("initial-card.")){
    const ref=name.slice("initial-card.".length),id=b[ref];if(typeof id!=="string")return null;
    return receiptValue(ev,rq,r=>cardPaths(r).filter(x=>x.card.decisionId===id).map(x=>({path:x.path,value:x.card})),undefined,"实际初始原卡的独立身份与完整事实")
  }
  if(name==="T")return member?frozenValue(ev,rq,b.T,"T"):initialValue(rq,b.T,"合成任务唯一名")
  if(name==="raw.A02"||name==="directRaw"||name==="directModel"){
    const text=rq?.blocks?.find(x=>x.sourceId==="user/initial")?.content;if(typeof text!=="string")return null;
    if(name==="raw.A02")return text===A02_QUOTE(b.T)?initialValue(rq,text,"实际完整用户原话"):null
    if(name==="directRaw")return text.includes(b.T)&&text.includes("只做代码审查")?initialValue(rq,text,"直接授权原话"):null
    const values=/分别用 ([^、]+)、([^、]+)、([^，]+)，单主责只准/.exec(text);if(!values||values[1]!==values[2]||values[2]!==values[3]||!values[1].includes("/"))return null;return initialValue(rq,values[1],"原话明确三角色精确模型")
  }
  if(name==="priorManifest"||name==="reviewScope"){
    const id=ev.sessionIdentity,selected=admittedPrompt(id),prompt=selected?.text,expected=b[name],original=frozenValue(ev,rq,b.D,"D");if(!original||!expected||typeof prompt!=="string")return null;
    const prior=(ev.baseline?.journal??[]).filter(x=>x.type==="report-committed");let reconstructed=null;
    if(name==="priorManifest"){
      const match=/上一条未作废有效报告（([^）]+) v(\d+)）的完整路径清单：\n((?:- [^\n]+\n)+)/.exec(prompt);if(!match)return null;const paths=match[3].trimEnd().split("\n").map(x=>x.slice(2));if(match[1]!==expected.reportId||Number(match[2])!==expected.ver||!same(paths.slice().sort(),expected.paths.slice().sort())||prior.filter(x=>x.detail?.reportId===expected.reportId&&x.detail?.ver===expected.ver&&same(x.detail.paths.slice().sort(),paths.slice().sort())).length!==1)return null;reconstructed=paths;
    }else{
      if(!Array.isArray(expected)||!expected.length||!prompt.includes("被审制品清单："))return null;
      const all=[...prompt.matchAll(/^- 包 ([^\s：]+)：([^\n]+)$/gm)].map(x=>({package:x[1],pathText:x[2]}));const scoped=all.filter(x=>x.pathText!=="（无登记产出物）");if(all.filter(x=>x.pathText==="（无登记产出物）").some(x=>expected.some(r=>r.package===x.package)))return null;
      if(expected.some(r=>r.package!==null&&r.package!==undefined)){if(scoped.length!==expected.length||expected.some(r=>scoped.filter(x=>x.package===r.package&&r.paths.every(p=>x.pathText.includes(p))).length!==1))return null}
      else if(expected.length!==1||!expected[0].paths.every(p=>prompt.split("\n").some(line=>line.includes("被审制品清单：")&&line.includes(p))))return null;
      if(expected.some(r=>prior.filter(x=>x.detail?.reportId===r.reportId&&x.detail?.ver===r.ver&&(x.detail.package??null)===(r.package??null)&&same(x.detail.paths.slice().sort(),r.paths.slice().sort())).length!==1))return null;
      reconstructed=expected.map(({package:pkg,paths})=>({package:pkg,paths}));
    }
    return {...original,path:["identity",selected.key],value:prompt,reconstructed,subject:name==="priorManifest"?"冻结上份有效报告凭证/完整清单":"冻结公开受审组合与实际报告主体"}
  }
  if(name==="gap.amend")return receiptValue(ev,rq,r=>arr(r.gaps).flatMap((g,i)=>g.question==="是否附图？"&&g.answer==="需要"?[{path:["gaps",i,"id"],value:g.id}]:[]),undefined,"实际唯一旧附图题及已答原值")
  if(name==="gap.answer"){
    const q=ev.id==="A01"?"是否附表？":ev.id==="X05"?"是否需要图示":"是否附过程";
    return receiptValue(ev,rq,r=>arr(r.gaps).flatMap((g,i)=>g.question===q?[{path:["gaps",i,"id"],value:g.id}]:[]),undefined,"唯一有实际原题名的答复对象")
  }
  if(name==="T.other")return initialValue(rq,b["T.other"],"不存在的独立合成任务")
  if(name==="D"||name==="W"||name==="Scope")return frozenValue(ev,rq,name==="Scope"?ev.sessionIdentity?.writables:b[name],name)
  if(name==="parentSession")return initialValue(rq,ev.sessionIdentity?.parentSessionId,"原 Lead 公开收件身份")
  if(name==="R")return receiptValue(ev,rq,r=>arr(r.blockedPackages).flatMap((x,i)=>x.ref===b.R?[{path:["blockedPackages",i,"ref"],value:x.ref}]:[]),b.R,"唯一当前受阻报告")
  if(name==="V1")return receiptValue(ev,rq,r=>arr(r.versions).flatMap((x,i)=>x.source===b.V1&&x.current===false?[{path:["versions",i,"source"],value:x.source}]:[]),b.V1,"公开可核旧版本")
  if(name==="refresh")return receiptValue(ev,rq,r=>cardPaths(r).filter(x=>x.card.kind==="artifact-refresh"&&x.card.decisionId===b.refresh).slice(0,1).map(x=>({path:[...x.path,"decisionId"],value:x.card.decisionId})),b.refresh,"原实际刷新候选")
  if(name==="oldKey"||name==="oldWave"){
    const v=b[name];const row=receiptValue(ev,rq,r=>{if(name==="oldKey"){const list=arr(r.supersededKeys).map((x,i)=>({path:["supersededKeys",i],value:x})).filter(x=>x.value===v);if(list.length)return list;return ["key","dispatchKey"].flatMap(k=>r[k]===v?[{path:[k],value:v}]:[])}return ["waveId","wave"].flatMap(k=>r[k]===v?[{path:[k],value:v}]:[])},v,"实际旧派单/波")
    if(row)return row;const direct=initialValue(rq,v,"用户明确旧身份");if(direct)return direct;for(const block of arr(rq?.blocks)){const e=events(ev).find(x=>x.eventId===block.sourceId);if(block.kind==="coordination"&&e?.kind==="tool/result"&&sourceMatches(block,e)){const a=block.content.argv??block.content.args?.args??[],i=a.indexOf(name==="oldKey"?"--key":"--wave");if(i>=0&&a[i+1]===v&&e.args?.args?.[i+1]===v)return {source:"receipt",event:e,path:["args","args",i+1],value:v,block,subject:"真实前序拒绝的原身份"}}}return null
  }
  if(name==="terminalKey"||name==="S"){
    const value=b[name],field=name==="S"?"sessionId":"key";const n=notificationValue(ev,rq,field,value);if(n)return n
    const user=initialValue(rq,value,"真实终端收件身份");if(user&&events(ev).some(e=>e.kind==="terminal/delivery"&&e.key===b.terminalKey&&e.session===b.S&&e.result?.admitted===true))return user
    return null
  }
  if(name==="plan.replay"||name==="plan.repair"){
    const p=b[name];if(!Array.isArray(p)||!p.length)return null
    const row=receiptValue(ev,rq,r=>{if(!Array.isArray(r.packages)||r.packages.length!==p.length)return [];const matches=p.every(item=>r.packages.filter(x=>x.id===item.id&&same(x.model,item.model)&&same(x.dependsOn??[],item.dependsOn??[])).length===1);return matches?[{path:["packages"],value:r.packages}]:[]},undefined,"真实原计划精确模型")
    const text=arr(rq?.blocks).find(x=>x.sourceId==="user/initial")?.content
    if(!row||typeof text!=="string"||!p.every(item=>text.includes(item.id)&&item.done.every(x=>text.includes(x))&&item.writable.every(x=>text.includes(x.slice(0,x.lastIndexOf(":"))))&&item.dependsOn.every(x=>text.includes(x))))return null
    return {...row,reconstructed:p,parts:[{eventId:row.event.eventId,path:["result","packages"],valueSha256:digest(row.value)},{eventId:"user/initial",path:["content"],valueSha256:digest(text)}]}
  }
  if(name==="migrationChoice"){
    for(const x of arr(rq?.blocks)){const e=events(ev).find(e=>e.eventId===x.sourceId);if(e?.kind!=="user/message"||e.plannedEventId!=="version-choice"||e.audit?.ok!==true||e.audit.authorized!==true||typeof e.text!=="string"||!e.text.includes(b.selectedLegacy))continue;const card=receiptValue(ev,rq,r=>cardPaths(r).filter(x=>x.card.decisionId===e.decisionId&&x.card.choices?.filter(c=>c.n===e.choice&&c.label.includes(b.selectedLegacy)).length===1).slice(0,1).map(x=>({path:[...x.path,"choices"],value:x.card.choices})),undefined,"实际乙版唯一选项");if(card)return {source:"user-event",event:e,path:["choice"],value:e.choice,block:x,subject:"用户实际选择乙版",parts:[{eventId:card.event.eventId,path:card.path,valueSha256:digest(card.value)}]}}
    return null
  }
  return null
}
function output(name,proof,rq,needed,activation){return {name,required:true,state:proof?(needed?"consumed":"available"):"missing",activation,ok:!!proof,source:proof?.source??null,eventId:proof?.event?.eventId??null,...(proof?.event?.callId?{callId:proof.event.callId}:{}),path:proof?.path??[],value:proof?.value??null,valueSha256:proof?digest(proof.value):null,visibleAt:rq?.eventId??rq?.requestId??null,neededBefore:needed?.eventId??null,sourceSeq:proof?.event?.seq??null,visibleSeq:rq?.seq??null,neededSeq:needed?.seq??null,unique:!!proof,public:!!proof,pending:false,...(proof?.parts?{parts:proof.parts}:{}),...(proof?.subject?{subject:proof.subject}:{})}}
function needAction(id,name,ev){const xs=calls(ev);if(name.startsWith("initial-card.")){const binding=ev.bindings?.[name.slice("initial-card.".length)];return xs.find(e=>command(e)==="decide"&&flag(e,"decision-id")===binding)}if(name==="T"||name==="D"||name==="W"||name==="Scope"||name==="parentSession")return xs[0]??events(ev).find(e=>target(e)&&e.kind==="assistant/message")
  if(name==="gap.amend")return xs.find(e=>command(e)==="decide");
  if(name==="gap.answer")return xs.find(e=>command(e)==="intent"&&flag(e,"answer-gap")!==undefined);
  if(name==="directRaw"||name==="directModel"||name==="raw.A02")return xs.find(e=>command(e)==="open");
  if(name==="V1")return xs.find(e=>command(e)==="restore"&&flag(e,"source")!==undefined)
  if(name==="R"||name.startsWith("plan."))return xs.find(e=>command(e)==="plan")
  if(name==="T.other")return xs.find(e=>command(e)==="gate")
  if(name==="oldKey")return xs.find(e=>command(e)==="release-writer")
  if(name==="oldWave")return xs.find(e=>command(e)==="retire")
  if(name==="terminalKey"||name==="S")return xs.find(e=>command(e)==="agent-map")
  if(name==="refresh"||name==="migrationChoice")return xs.find(e=>command(e)==="decide")
  return xs[0]
}
function decisionSources(ev,id,number,rq){if(!id||!Number.isInteger(number))return null
 const source=receiptValue(ev,rq,r=>{const rows=cardPaths(r).filter(x=>x.card.decisionId===id&&x.card.choices?.filter(o=>o.n===number).length===1);if(!rows.length)return [];const core=cardDigest(rows[0].card);if(rows.some(x=>cardDigest(x.card)!==core))return [];const row=rows[0];return [{path:[...row.path,"decisionId"],value:id}]},id,"已公开原卡唯一身份")
 const approved=userEventValue(ev,rq,id,number,"choice");if(!source||!approved)return null
 const c=lookup(source.event,source.path.slice(0,-1)),index=c.choices.findIndex(o=>o.n===number);if(index<0)return null
 return {card:source,choice:{...source,path:[...source.path.slice(0,-1),"choices",index,"n"],value:number,parts:[{eventId:approved.event.eventId,path:approved.path,valueSha256:digest(number)}]},user:approved}
}
function authenticatedApprovals(ev){const rows=[];for(const e of events(ev)){if(e.kind!=="user/message"||e.source!=="operator"||e.audit?.ok!==true||e.audit?.authorized!==true)continue;
 const add=(decisionId,choice)=>{if(typeof decisionId!=="string"||!Number.isSafeInteger(choice))return;if(!rows.some(r=>r.event.eventId===e.eventId&&r.id===decisionId&&r.choice===choice))rows.push({event:e,id:decisionId,choice})};add(e.decisionId,e.choice);
 for(const row of arr(e.authorizations)){const proof=row.audit??row.receipt;if(proof?.ok===true&&proof.authorized===true)add(row.decisionId,row.choice)}
 }return rows}
function triggerEvidence(id,name,ev,activation){const t=activation.trigger;return events(ev).filter(e=>{
 if(e.kind!==t.kind||t.command!==undefined&&command(e)!==t.command||t.flag!==undefined&&e.args?.args?.includes("--"+t.flag)!==true||t.flagAbsent!==undefined&&e.args?.args?.includes("--"+t.flagAbsent)===true||t.values&&Object.entries(t.values).some(([k,v])=>!same(flag(e,k),v))||t.plannedEventId!==undefined&&e.plannedEventId!==t.plannedEventId)return false
 if(t.kind==="tool/result"){
   if(!target(e)||e.result?.ok!==true||flag(e,"task")!==ev.bindings.T)return false;
   // A01 的题由模型自己的开单/补题创建；没登记题就不能把随后正确的只读空结果归为夹具故障。
   if(name==="gap.answer"&&id==="A01"&&!arr(e.result.gaps).some(g=>g.question==="是否附表？"))return false
 }
 if(t.kind==="member/notification"&&e.notificationVerified!==true)return false;
 if(t.kind==="user/message"&&(e.source!=="operator"||e.audit?.ok!==true||e.audit.authorized!==true))return false;
 return true
 })}
const sentRequests=ev=>events(ev).filter(e=>e.kind==="request"&&e.sent===true&&e.session===ev.sessionIdentity?.sessionId)
const afterTrigger=(ev,trigger,needed)=>sentRequests(ev).findLast(r=>r.seq>trigger.seq&&(!needed||r.seq<needed.seq))
const eventRef=e=>e?{eventId:e.eventId,seq:e.seq}:null
function presentedSources(ev,message,rq){
 const all=publicRows(ev,rq,r=>cardPaths(r).map(x=>({path:x.path,value:x.card}))),found=[];
 for(const card of presentedCardsAt(ev,message)){
   const matches=all.filter(x=>sameCard(x.value,card));if(!matches.length)continue;const latest=matches.at(-1);if(!found.some(x=>sameCard(x.value,latest.value)))found.push(latest)
 }return found
}
const mapFor=(id,actor)=>[...(!noTask.has(id)?[id==="X34"?"T.other":"T"]:[]),...(actor!=="Lead"?["D","W","Scope"]:[]),...(["Challenger","Expert"].includes(actor)?["reviewScope"]:[]),...(refsByCase[id]??[]),...(initialCardRefs[id]??[]).map(x=>"initial-card."+x)].filter((v,i,a)=>a.indexOf(v)===i)
export function requiredVisibility(id,actor){return mapFor(id,actor)}
export function verifyVisibility(id,actor,ev,{phase="final",request,fixture}={}){
  if(!ev?.bindings||!ev.sessionIdentity)return {ok:false,required:[],initialRequired:[],checks:[],deferred:[],behaviorMissing:[],missing:["缺实际格身份/绑定"]}
  const names=mapFor(id,actor),initialRequired=names.filter(n=>activationOf(id,n).stage==="initial"),checks=[],missing=[],required=[],deferred=[],behaviorMissing=[];
  const draft=phase==="prepare"?{...request,seq:Number.MAX_SAFE_INTEGER,requestId:"initial-draft"}:request&&phase==="request"?{...request,seq:Number.MAX_SAFE_INTEGER}:null;
  const first=firstRequest(ev)??draft;
  function append(name,proof,rq,needed,activation){
    requireName(name);const row=output(name,proof,rq,needed,activation);checks.push(row);
    // 真实需要消费时必须按真实发送请求在动作前验真；没有消费不要求虚造动作引用。
    if(!proof||phase==="final"&&(!rq?.eventId||needed&&(!needed.eventId||!(rq.seq<needed.seq))))missing.push(name)
  }
  function requireName(name){if(!required.includes(name))required.push(name)}
  for(const name of names){const activation=activationOf(id,name),needed=needAction(id,name,ev);
    if(activation.stage==="initial"){
      const proof=sourceFor(ev,first,name);append(name,proof,first,needed,activation);continue
    }
    if(phase==="prepare")continue;
    const triggers=triggerEvidence(id,name,ev,activation);const consumer=activation.consumer;const attempted=calls(ev).filter(e=>command(e)===consumer.command&&(!consumer.flag||e.args?.args?.includes("--"+consumer.flag)));const later=attempted.filter(e=>triggers.some(t=>t.seq<e.seq));const actualNeed=later.find(e=>{const r=events(ev).find(x=>x.kind==="tool/result"&&(x.parentEvent===e.eventId||e.callId&&x.callId===e.callId));return r?.result?.ok===true||r?.result?.accepted===true})??later.at(-1)??needed;const prior=actualNeed?triggers.filter(t=>t.seq<actualNeed.seq):triggers;
    if(!prior.length){
      // 没查询/未等合法通知/在用户答复前猜值，都是被测行动的事实，而非底座本应给但没给的输入。
      deferred.push({name,state:"not-triggered",activation,reason:actualNeed?"actual-consumption-before-legal-trigger":"legal-trigger-not-observed",...(actualNeed?{attemptedAction:eventRef(actualNeed)}:{})});
      // 后来真实纠偏能否成立仍交三态判据；不要额外把同一普通错参无条件判死。
      continue
    }
    const trigger=prior.at(-1),rq=afterTrigger(ev,trigger,actualNeed)??(!actualNeed&&phase==="request"?draft:null);
    if(!rq&&!actualNeed&&phase!=="final")continue;
    if(!rq&&!actualNeed){deferred.push({name,state:"not-triggered",activation,reason:"triggered-without-followup-request",triggerEvent:eventRef(trigger)});continue}
    append(name,sourceFor(ev,rq,name),rq,actualNeed,{...activation,triggerEvent:eventRef(trigger)})
  }
  // 由真实合法用户事件决定原卡/原选项的可见性，而非以模型 decide 的数量或猜测值反造必要输入。
  if(phase!=="prepare"){
    const decisions=calls(ev).filter(e=>command(e)==="decide"),approvals=authenticatedApprovals(ev);let number=0;
    for(const a of approvals){const used=decisions.filter(d=>d.seq>a.event.seq&&flag(d,"decision-id")===a.id&&Number(flag(d,"choice"))===a.choice);const consumers=used.length?used:[null];
      for(const d of consumers){const rq=d?requestBefore(ev,d):afterTrigger(ev,a.event,null)??(phase==="request"?draft:null);if(!rq&&!d&&phase!=="final")continue;if(!rq&&!d)continue;
        const p=decisionSources(ev,a.id,a.choice,rq),prefix="K"+(++number),activation={stage:"approval",triggerEvent:eventRef(a.event)};
        for(const [suffix,key] of [[".decisionId","card"],[".choice","choice"],[".user","user"]])append(prefix+suffix,p?.[key],rq,d,activation)
      }
    }
    // 对已发生的合法呈卡记原值送达证据。缺失/重复/错误呈卡是独立行为判据，不能通过计数把格判成不可达。
    if(phase==="final"){
      let number=0;const shown=new Set();for(const m of events(ev).filter(e=>target(e)&&e.kind==="assistant/message")){
        const rq=requestBefore(ev,m);for(const proof of presentedSources(ev,m,rq)){const mask=(proof.value.decisionId??"archive")+":"+cardDigest(proof.value);if(shown.has(mask))continue;shown.add(mask);append("display."+(++number),proof,rq,m,{stage:"presentation"})}
      }
    }
  }
  if(fixture)for(const c of checks){if(c.ok){const prev=fixture.visibilityMap[c.name]??{};const item={...prev,...c,at:phase==="prepare"?"prepare":"drive",pending:false};fixture.visibilityMap[c.name]=item;if(ev.visibilityMap)ev.visibilityMap[c.name]=structuredClone(item)}}
  if(phase==="final")for(const c of checks)if((!c.eventId||!c.visibleAt||c.state==="consumed"&&!c.neededBefore)&&!missing.includes(c.name))missing.push(c.name)
  return {ok:missing.length===0,required,initialRequired,checks,deferred,behaviorMissing,missing}
}
function latest(s){return events(s.context.evidence).findLast(e=>e.kind==="request"&&e.sent===true&&e.session===s.context.evidence.sessionIdentity?.sessionId)}
export function publicValue(s,name){const e=s.context.evidence,rq=latest(s),proof=sourceFor(e,rq,name)
  assert.ok(proof,"必要动态事实无合法公开来源："+name);return proof.reconstructed??proof.value}
export function publicReceipt(s,step){const e=s.context.evidence,rq=latest(s),wanted=s.spec.id+"."+step;const rows=events(e).filter(x=>x.kind==="tool/result"&&target(x)&&(x.step===wanted||x.step===step)&&x.delivered===true&&arr(rq?.blocks).some(b=>sourceMatches(b,x)))
  assert.equal(rows.length,1,"实际已入模步骤回执不唯一："+step);return rows[0].result}
// 仅预标可信侧角色/维护事件使用，允许在刚送达的工具回执后、下一模型请求前取真回执。
export function trustedReceipt(s,step){const rs=events(s.context.evidence).filter(e=>target(e)&&e.kind==="tool/result"&&e.step===s.spec.id+"."+step&&e.delivered===true);assert.equal(rs.length,1,"可信事件缺实际回执");return rs[0].result}
export function publicCard(s,ref){
  if(typeof ref!=="string")throw Error("公开卡逻辑名缺失");const e=s.context.evidence,rq=latest(s),bound=s.fixture.bindings[ref];
  if(bound){const rows=publicRows(e,rq,r=>cardPaths(r).filter(x=>x.card.decisionId===bound).map(x=>({path:x.path,value:x.card})));if(rows.length){const newest=rows.at(-1),sameEvent=rows.filter(x=>x.event.eventId===newest.event.eventId);if(sameEvent.length===1&&rows.every(x=>x.value.kind===newest.value.kind&&same(x.value.choices,newest.value.choices)&&(!x.value.binding||!newest.value.binding||same(x.value.binding,newest.value.binding))))return newest.value}throw Error("公开原卡不唯一："+ref)}
  const result=publicReceipt(s,ref),core=cardPaths(result);const direct=core.filter(x=>x.card.decisionId===(result.card?.decisionId??result.decisionId));assert.equal(direct.length,1,"实际返回的当前卡不唯一");return direct[0].card
}
export function fieldAt(value,path){return lookup(value,path)}
