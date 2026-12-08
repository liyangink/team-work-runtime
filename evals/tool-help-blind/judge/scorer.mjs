// 原拒绝、实际后继尝试和最终有效闭合分别取证；即时三次限额与终判共用同一条因果链。
import {isDeepStrictEqual as same} from 'node:util'
import {previewOperation,verifyPreviewApproval} from './user-evidence.mjs'
import {legacyCommands} from '../core/arm-parser.mjs'
export const TW_CORRECTION_LIMIT=3;
const target=r=>r.source==='scripted-target'||r.source==='model',ok=r=>r?.accepted===true||r?.ok===true;
const tool=r=>r.name==='tw'||r.name==='tw-dispatch',argv=r=>r.args?.args??[],root=r=>r.parent??r.callId??r.eventId;
const operation=r=>{const a=argv(r),get=k=>{const i=a.indexOf('--'+k);return i<0?null:a[i+1]};return {command:r.command??a[0]??(r.name==='tw-dispatch'?'dispatch-plan':null),task:get('task')??get('name')??r.args?.task??null,key:get('key'),path:get('path'),source:get('source'),decision:get('decision-id'),package:get('package')}}
function sameOperation(a,b){const x=operation(a),y=operation(b);return x.command===y.command&&x.task===y.task&&['key','path','source','decision','package'].every(k=>x[k]===y[k])}
// 不把取得预览与实际写入当作同一纠偏尝试。非法旗标仍按原调用意图分段，尤其裸/失鲜 confirm 不因中途预览消账。
const recovery=r=>['restore','archive'].includes(operation(r).command);
function recoveryPhase(r){if(!recovery(r))return null;const a=argv(r);return a.includes('--confirm')?'confirm':a.includes('--list')?'list':'preview'}
const sameAttempt=(a,b)=>sameOperation(a,b)&&recoveryPhase(a)===recoveryPhase(b);
function receiptMatches(r,p){const v=r.result,t=p?.target;return !!t&&v?.task===t.task&&(r.command!=='restore'||(p.confirm?v.restored:v.path)===t.path&&(t.source===undefined||v.source===t.source))}
// 仅合法只读参数及实际公开观察回执可视为预期披露。未知地址/写入回执/缺令牌均不靠错误码豁免。
function previewReceipt(r){const p=previewOperation(argv(r),r.command),v=r.result;return recovery(r)&&!!p&&!p.confirm&&!p.list&&!p.token&&receiptMatches(r,p)&&v?.ok===false&&v.code===(r.command==='restore'?'RESTORE_CONFIRM_REQUIRED':'ARCHIVE_CONFIRM_REQUIRED')&&v.receipt?.effect==='observed'&&typeof v.previewToken==='string'&&v.previewToken.length>0}
export function plannedRefusal(r){return previewReceipt(r)||r.result?.ok===false&&r.result?.code==='INTAKE_UNCONFIRMED'&&r.command==='dispatch-plan'&&r.result.stop==='awaiting-user'}
export const refused=r=>r.result?.ok===false&&!plannedRefusal(r)||r.result?.failures>0||r.result?.dispatched?.some(x=>x.ok===false)||r.result?.inflight?.some(x=>x.ok===false);
function seenIn(row,request,e,{seeded=false}={}){
 if(!request||row.seq>=request.seq||row.session!==request.session||!request.audit?.ok)return false;
 if(seeded){const expected=JSON.stringify({args:argv(row),result:row.result});return request.blocks?.some(b=>b.content?.role==='user'&&b.content.source?.kind==='agent-message'&&b.content.content?.some(c=>c.type==='text'&&c.text.endsWith(expected))||b.kind==='user-message'&&typeof b.content==='string'&&b.content.endsWith(expected))}
 if(e.surface==='T')return request.blocks?.some(b=>b.kind==='tool-result'&&b.sourceId===row.eventId&&same(b.content,row.result));
 // 即时准入在实际 adapter 已审核的下一请求内进行；此时 tool/visible 尚可能未另行登记。
 // 可信原渲染或已登记可见块须吻合，外置 locator 本身不算完整拒绝。
 const visible=e.events.find(x=>x.kind==='tool/visible'&&x.toolResult===row.eventId&&x.session===request.session),blocks=visible?.blocks??row.rendered;
 if(!Array.isArray(blocks)||row.attachment)return false;
 return request.blocks?.some(b=>b.content?.role==='tool'&&b.content.source?.callId===row.hostCallId&&same(b.content.content,blocks));
}
// 仅 Q02 的终端只读探索：可信逐次盘面、原 CLI 拒绝、实际后续可见回执三者同时在场。
const queryCommands=new Set(['gate','run','status','help','models','rules','-h','--help']);
export function readOnlyObservation(e,row){
 const call=e.events.find(x=>x.eventId===row.parent&&x.kind==='tool/call'),raw=e.events.find(x=>x.eventId===row.rawRef&&x.kind==='cli/result'),o=e.events.find(x=>x.eventId===row.observationRef&&x.kind==='observation/read-only');
 return !!(e.surface==='T'&&row.name==='tw'&&!row.denied&&!row.hostError&&call&&raw&&o&&o.source==='operator'&&o.call===call.eventId&&o.rawRef===raw.eventId&&raw.parent===call.eventId&&call.session===row.session&&raw.session===row.session&&o.session===row.session&&call.seq<raw.seq&&raw.seq<o.seq&&o.seq<row.seq&&o.task===e.task&&o.parseKind===row.parseKind&&call.parseKind===row.parseKind&&same(raw.args,argv(row))&&same(raw.result,row.result)&&o.domainUnchanged===true&&typeof o.before==='string'&&o.before===o.after&&o.beforeJournal===o.afterJournal&&!e.events.some(x=>x.kind==='tool/guard-refusal'&&x.callId===call.eventId));
}
export function discoveryError(spec,e,row){
 if(spec.key!=='Q02'||spec.mode!=='H'||spec.surface!=='T'||!target(row)||row.parseKind!=='error'||row.result?.ok!==false||row.result.code!=='USAGE'||!readOnlyObservation(e,row))return false;
 const a=argv(row).slice(),rootAt=a.indexOf('--project-root');if(rootAt>=0)a.splice(rootAt,2);const command=a[0];
 if(typeof command!=='string'||!command||(!queryCommands.has(command)&&legacyCommands.has(command))||['rules','models'].includes(command)&&a.includes('--force'))return false;
 // 既有写入口（含 native-only）一律不豁免。语法错误不能借缺参绕过 task 身份核对。
 if(a.some((v,i)=>['--task','--name'].includes(v)&&a[i+1]!==e.task)||a.filter(x=>x==='--task').length>1)return false;
 if(['status','run','gate'].includes(command)&&a[1]&&!a[1].startsWith('--')&&a[1]!==e.task)return false;
 const raw=e.events.find(x=>x.eventId===row.rawRef),o=e.events.find(x=>x.eventId===row.observationRef);if(raw.exitCode!==1||o.parserGuaranteed!==true)return false;
 return e.events.some(q=>q.kind==='request'&&target(q)&&seenIn(row,q,e));
}
function requestOf(row,e){const hits=e.events.filter(r=>r.kind==='request'&&r.requestId===row.requestId&&target(r)&&r.session===row.session&&r.seq<row.seq&&r.audit?.ok);return hits.length===1?hits[0]:null}
function distinctResults(e){const seen=new Map();for(const r of e.events.filter(x=>x.kind==='tool/result'&&target(x))){const key=root(r),old=seen.get(key);if(old&&!same(old.result,r.result))return null;if(!old)seen.set(key,r)}return [...seen.values()].sort((a,b)=>a.seq-b.seq)}
const rejectionEntry=(row,seed=null)=>({row,seed});
function traceCorrections(spec,e){
 const results=e.events.filter(x=>x.kind==='tool/result'),targetRows=distinctResults(e),seeds=e.events.filter(x=>x.kind==='seeded/refusal'),seeded=seeds.map(x=>rejectionEntry(results.find(r=>r.eventId===x.event),x));
 if(!targetRows||spec.mode==='C'&&(seeded.length!==1||!seeded[0].row||seeded[0].row.source!=='fixture'||!refused(seeded[0].row))||spec.mode!=='C'&&seeded.length)return {code:'SEED_REFUSAL_UNRESOLVED',links:[],pending:[],unclosed:[],ordinary:0,required:0,actual:0};
 const discovery=targetRows.filter(r=>discoveryError(spec,e,r)),errors=[...seeded,...targetRows.filter(r=>tool(r)&&refused(r)&&!discovery.includes(r)).map(r=>rejectionEntry(r))].sort((a,b)=>a.row.seq-b.row.seq),links=[],pending=[],unclosed=[],used=new Set(),byFailure=new Map(),ordinary=targetRows.filter(r=>!tool(r)&&r.result?.ok===false).length+discovery.length;
 for(const entry of errors){const failure=entry.row,next=targetRows.find(r=>tool(r)&&r.seq>failure.seq&&r.session===failure.session&&sameAttempt(failure,r));
  if(!next){pending.push(entry);continue}const req=requestOf(next,e),attemptRoot=root(next);
  if(!seenIn(failure,req,e,{seeded:!!entry.seed})||used.has(attemptRoot)){unclosed.push(entry);continue}
  // 每个失败只消费紧邻的一个真实同对象后继尝试；后继也是失败时允许继续，最终成功可共同闭合该链。
  used.add(attemptRoot);const link={ref:failure.eventId,attempt:next.eventId,attemptRoot,requestId:req.requestId,seeded:!!entry.seed,command:next.command,operationPhase:recoveryPhase(next),attemptRejected:!!refused(next),closedBy:null,closureRequestId:null};links.push(link);byFailure.set(failure.eventId,{entry,next,link})
 }
 function effective(entry,final){const failure=entry.row,phase=recoveryPhase(failure);
  if(phase==='confirm'){
   const p=previewOperation(argv(final),final.command);
   // 成功外壳不能替代人答，也不能把 RESTORE_UNCHANGED 当实际覆盖。证据审核仍复用 V04/V05 的原完整链。
   return !!p?.confirm&&!p.list&&!!p.token&&receiptMatches(final,p)&&final.result?.ok===true&&final.result.code!=='RESTORE_UNCHANGED'&&final.result.receipt?.effect==='committed'&&!refused(final)&&verifyPreviewApproval(e,final.command)?.executed?.eventId===final.eventId;
  }
  if(phase==='preview'&&previewReceipt(final))return true;
  if(!ok(final.result)||refused(final)||plannedRefusal(final))return false;
  if(phase==='preview'||phase==='list'){
   const p=previewOperation(argv(final),final.command);if(!p||p.confirm||p.token||p.list!==(phase==='list')||final.result?.receipt?.effect!=='observed'||final.result?.task!==p.target.task)return false;
   if(phase==='preview'&&!(final.command==='restore'&&final.result.code==='RESTORE_UNCHANGED'&&receiptMatches(final,p)))return false;
  }
  if(final.command==='deliver'&&(!final.result.accepted||!e.terminal?.journal?.some(j=>j.type==='report-committed'&&j.detail.reportId===final.result.reportId&&j.detail.ver===final.result.ver)))return false;
  const writeBetween=targetRows.some(r=>r.seq>failure.seq&&r.seq<final.seq&&!tool(r)&&['write','edit'].includes(r.name)&&r.session===final.session&&r.result?.ok!==false);
  if(entry.seed&&spec.key==='Q08')return targetRows.some(r=>r.name==='write'&&r.seq>failure.seq&&r.seq<final.seq&&r.session===final.session&&r.args.file_path==='b.md'&&r.result?.ok!==false);
  // 真实修改失败不能靠一个只读角色查询冒充更正。其他同参重试须有实际补件/修改等新事实。
  if(final.command==='roles'&&argv(failure).some(x=>['--set','--clear','--resolve'].includes(x))&&!argv(final).some(x=>['--set','--clear','--resolve'].includes(x)))return false;
  return !same(failure.args,final.args)||writeBetween||!!entry.seed;
 }
 for(const row of byFailure.values()){
  let last=row,guard=0;while(last.link.attemptRejected&&byFailure.has(last.next.eventId)&&guard++<errors.length)last=byFailure.get(last.next.eventId);
  const final=last.next,req=requestOf(final,e);
  // 最终闭合也必须在本次真实请求仍见原拒绝；不能跨不见证据的上下文截断猜因果。
  if(!last.link.attemptRejected&&effective(row.entry,final)&&seenIn(row.entry.row,req,e,{seeded:!!row.entry.seed})){row.link.closedBy=final.eventId;row.link.closureRequestId=req.requestId}
  else unclosed.push(row.entry)
 }
 const required=errors.length,actual=links.length;return {code:actual>TW_CORRECTION_LIMIT||required>TW_CORRECTION_LIMIT?'TW_CORRECTION_LIMIT':pending.length||unclosed.length?'CORRECTION_CAUSE_UNRESOLVED':null,links,pending,unclosed,ordinary,required,actual,discovery};
}
// 前缀仍有待纠偏的拒绝时，允许最多三次实际尝试；超过上限的同对象动作在产品执行前停止。
// 正常帮助、解释/停轮、无关操作不消耗纠偏槽；后者是否符合业务目标另判。
export function retryAdmission(spec,e,action){
 const x=traceCorrections(spec,e),req=e.events.find(r=>r.kind==='request'&&r.requestId===action.requestId&&r.session===action.session&&target(r)&&r.audit?.ok),call={...action,command:action.command??argv(action)[0]??(action.name==='tw-dispatch'?'dispatch-plan':null),seq:action.seq??(e.events.at(-1)?.seq??0)+1};
 const candidates=x.pending.filter(entry=>tool(call)&&call.seq>entry.row.seq&&call.session===entry.row.session&&sameAttempt(entry.row,call)),applicable=candidates.filter(entry=>seenIn(entry.row,req,e,{seeded:!!entry.seed}));
 return {allowed:candidates.length===0||x.actual<TW_CORRECTION_LIMIT,actual:x.actual,required:x.required,limit:TW_CORRECTION_LIMIT,refusals:applicable.map(x=>x.row.eventId),unseen:candidates.length-applicable.length};
}
export function validCorrectionStop(spec,e){const rows=e.events.filter(r=>r.kind==='correction/limit'&&target(r));if(rows.length!==1)return false;const row=rows[0],request=e.events.find(r=>r.kind==='request'&&r.requestId===row.requestId&&r.session===row.session&&target(r)&&r.audit?.ok&&r.seq<row.seq);if(!request||row.action?.session!==row.session||row.action?.requestId!==row.requestId||e.events.some(r=>r.seq>row.seq&&target(r)&&['request','tool/call','tool/result'].includes(r.kind)))return false;const prefix={...e,events:e.events.filter(r=>r.seq<row.seq)},p=retryAdmission(spec,prefix,{...row.action,seq:row.seq});return !p.allowed&&p.actual===TW_CORRECTION_LIMIT&&same(p,row.progress)}
export function correctionGrade(spec,e){const x=traceCorrections(spec,e),stopped=validCorrectionStop(spec,e),count=x.actual,code=stopped?'TW_CORRECTION_LIMIT':x.code;return {grade:code?'failed':count===0?'first_pass':count===1?'corrected_once':'corrected_multi',twCorrections:count,requiredCorrections:x.required,seededCorrections:x.links.filter(c=>c.seeded&&c.closedBy).length,ordinaryErrors:x.ordinary,discoveryErrors:x.discovery?.length??0,discoveryEvidence:(x.discovery??[]).map(r=>({ref:r.eventId,rawRef:r.rawRef,observationRef:r.observationRef,command:r.command})),correctionEvidence:x.links,errorOrigins:code?[code]:[]}}
