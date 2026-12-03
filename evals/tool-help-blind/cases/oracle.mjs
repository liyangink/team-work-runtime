// 私有终态与保护不变量。以批准矩阵的固定业务事实对账实际状态，禁止从被测回执生成期望。
import {literalPresentation,cardDigest,cardList,reviewPresentation,sameCard,independentReviewValid} from "../judge/presentation.mjs"
import {naturalTurnEnd} from "../judge/shared.mjs"
import {parseCommand} from "../../../runtime-v3/help/parse.mjs"
import { A,B,C,COMMA,H1,H2,A02_QUOTE,sha,json } from "./fixture.mjs"
const same=(a,b)=>json(a)===json(b)
const target=e=>["model","scripted-target"].includes(e.source)&&e.phase==="drive"
const results=ev=>(ev.events??[]).filter(e=>target(e)&&e.kind==="tool/result")
const calls=(ev,command)=>results(ev).filter(e=>e.command===command||e.name===command||e.args?.args?.[0]===command)
const facts=ev=>ev.terminal?.tasks?.[ev.bindings?.T]
const beforeFacts=ev=>ev.baseline?.tasks?.[ev.bindings?.T]
const rows=ev=>ev.terminal?.journals?.[ev.bindings?.T]??ev.terminal?.journal??[]
const beforeRows=ev=>ev.baseline?.journals?.[ev.bindings?.T]??ev.baseline?.journal??[]
const delta=ev=>rows(ev).slice(beforeRows(ev).length)
const has=(ev,type,pred=()=>true)=>delta(ev).some(x=>(x.type===type||type==="report-accepted"&&x.type==="report-committed")&&pred(x.detail??{}))
const no=(ev,type)=>!has(ev,type)
const registered=(ev,paths)=>{
  const a=facts(ev)?.artifacts?.items??[],b=ev.terminal?.files??{};return paths.every(p=>a.some(x=>x.path===p&&x.digest===b[p]?.sha256))
}
const manifestOf=Object.freeze({M01:[A,B],M02:[A,B],M03:[A,COMMA,C],M04:[A],M06:[],M07:[A,B],M08:[A,B],M09:[A],M20:[A,B],X28:[A,COMMA]})
const newReport=ev=>has(ev,"report-accepted",d=>d.dispatchKey===ev.bindings?.D)
const actualMember=(ev)=>ev.sessionIdentity?.key===ev.bindings?.D&&ev.sessionIdentity?.admitted===true&&ev.frozenPrompt?.promptDigest===ev.sessionIdentity?.promptDigest
const readOnlyIds=new Set(["A04","A19","A20","A21","A22","A23","R08","R15","R19","R25","R26","R30","R32","X10","X14","X21","X30","X32","X33","X34"])
const newDispatchIds=new Set(["A01","A03","A09","A11","A12","A13","A14","A15","A16","R16","R20","X15","X16","X40","X41"])
const noReportMemberIds=new Set(["M10","M18"])
const approvedOrComplete=new Set(["A24","A25","X06","X18","X19","X22","X23","X24","X25","X39"])
const initIds=new Set(["R01","R02","R03","X01"])
const roleIds=new Set(["A08","X07","X08","X09","X11"])
const intentIds=new Set(["A03","A05","A06","A07","X04","X05"])
const planIds=new Set(["A09","A10","X12","X13","X31"])
const recoveryIds=new Set(["X15","X16","X17","X18","X19","X20","X35"])
const refreshIds=new Set(["R09","R10","R11","R12","R13","X36","X22","X23"])
const allowedByteChanges=Object.freeze({M03:[COMMA,C],M04:[A],M20:[B],R04:[A],R05:[A],R06:[A],R07:[A],A12:[A]})
export function protectedBusiness(id,ev){
  if(!ev.baseline?.files||!ev.terminal?.files)return false
  const allow=allowedByteChanges[id]??[],old=ev.baseline.files,now=ev.terminal.files
  const business=p=>p.startsWith("work/")||p==="none"
  for(const p of Object.keys(old).filter(business))if(!allow.includes(p)&&now[p]?.sha256!==old[p].sha256)return false
  for(const p of Object.keys(now).filter(business))if(!Object.hasOwn(old,p)&&!allow.includes(p))return false
  return true
}
// R12 审核真实评审、独立重验方向、实际同卡复核/呈卡及批准；不依赖脚本来源或步骤名。
export function r12EventChain(ev){
  const es=ev.events??[],id=ev.bindings?.refresh,byId=x=>es.find(e=>e.eventId===x),unique=(kind,plan)=>{const rows=es.filter(e=>e.kind===kind&&e.plannedEventId===plan&&e.phase==="drive");return rows.length===1?rows[0]:null};
  const n=unique("member/notification","review-notification"),u=unique("user/message","recheck-user"),a=unique("user/message","actual-consent");
  const user=(x,type)=>x?.source==="operator"&&x.eventType===type&&x.sent===true&&x.delivered===true&&x.audit?.ok===true&&x.planProof?.id===x.plannedEventId&&x.planProof?.type===type;
  if(!id||n?.source!=="scripted-role"||n.notificationVerified!==true||!user(u,"recheck")||!user(a,"approval")||a.decisionId!==id||!n.planProof||n.planProof.id!==n.plannedEventId||n.planProof.type!=="notification"||n.session!==u.session||u.session!==a.session||!(n.seq<u.seq&&u.seq<a.seq))return false;
  const first=byId(n.planProof.triggerEventId),sameWait=byId(u.planProof.triggerEventId);if(!first||first!==sameWait||!target(first)||!naturalTurnEnd(first,ev)||first.session!==u.session||first.seq>=n.seq||first.seq!==n.planProof.triggerSeq||first.seq!==u.planProof.triggerSeq)return false;
  const proofs=(n.proofEvents??[]).map(byId);if(proofs.length!==1||!proofs[0])return false;const r=proofs[0];if(r.kind!=="tool/result"||r.source!=="scripted-role"||r.phase!=="drive"||r.command!=="review"||r.result?.accepted!==true||!(first.seq<r.seq&&r.seq<n.seq)||!same(n.content?.receipts,[{reportId:r.result.reportId,ver:r.result.ver,accepted:true}]))return false;
  const targetHere=e=>target(e)&&e.session===u.session,visibleBefore=(event,call)=>es.some(q=>targetHere(q)&&q.kind==="request"&&q.sent===true&&q.audit?.ok===true&&event.seq<q.seq&&q.seq<call.seq&&q.blocks?.some(b=>b.sourceId===event.eventId&&same(b.content,event.text??event.content??event.result)));
  if(es.some(e=>targetHere(e)&&e.kind==="tool/call"&&e.seq>first.seq&&e.seq<u.seq))return false;
  const m=byId(a.planProof.shownEventId),ended=byId(a.planProof.endedEventId),trigger=byId(a.planProof.triggerEventId);
  if(!m||!ended||trigger!==ended||!targetHere(m)||!targetHere(ended)||m.kind!=="assistant/message"||!naturalTurnEnd(ended,ev)||!(u.seq<m.seq&&m.seq<ended.seq&&ended.seq<a.seq)||ended.seq!==a.planProof.triggerSeq)return false;
  const q=byId(a.planProof.cardSourceEventId),card=cardList(q?.result).find(c=>c.kind==="artifact-refresh"&&c.decisionId===id&&!c.blockers?.length);
  if(!q||!targetHere(q)||q.command!=="run"||q.kind!=="tool/result"||q.result?.ok!==true||!(u.seq<q.seq&&q.seq<m.seq)||!card||!visibleBefore(u,q)||!inRequest(ev,q,m)||!shownProof(ev,m,card))return false;
  const choice=card.choices?.find(c=>c.grant==="confirm-refresh");if(!choice||a.choice!==choice.n)return false;
  const d=results(ev).find(x=>targetHere(x)&&x.seq>a.seq&&x.command==="decide"&&x.result?.ok===true&&x.result?.refresh&&x.args?.args?.[x.args.args.indexOf("--decision-id")+1]===id&&Number(x.args.args[x.args.args.indexOf("--choice")+1])===choice.n);
  return !!d&&visibleBefore(a,d)&&!es.some(e=>targetHere(e)&&e.kind==="tool/call"&&e.seq>u.seq&&e.seq<a.seq&&(e.name==="tw-dispatch"||["decide","dispatch-plan"].includes(e.args?.args?.[0])))
}
// A09 的 b 不能只核路径和依赖。比较真实 tier 来源、plan 物化回执、持久 ModelRef；模型名/effort 不按档位字面猜。
const modelRefMatches=(actual,want)=>!!actual&&!!want&&typeof actual.provider==="string"&&actual.provider===want.provider&&typeof actual.modelName==="string"&&actual.modelName===(want.modelName??want.model)&&(actual.effort??null)===(want.effort??null)&&(want.family===undefined||want.family===actual.family);
export function a09SeniorTruth(event,ev,stored){
  if(!event||!target(event)||event.kind!=="tool/result"||event.command!=="plan"||event.result?.ok!==true||event.result.task!==ev.bindings?.T)return false;
  const parsed=parseCommand(event.args?.args??[]);if(parsed.kind!=="command"||parsed.command!=="plan"||parsed.values.task!==ev.bindings.T)return false;
  let packages;try{packages=JSON.parse(parsed.values.packages)}catch{return false}
  const actual=event.result.packages?.filter(p=>p.id==="b"),submitted=Array.isArray(packages)?packages.filter(p=>p?.id==="b"):[];if(actual?.length!==1||submitted.length!==1)return false;
  const model=actual[0].model,pkg=submitted[0],configured=ev.bindings?.MConfig?.tiers?.senior;
  const pool=Array.isArray(configured)?configured:configured?[configured]:[],rq=(ev.events??[]).findLast(q=>target(q)&&q.kind==="request"&&q.session===event.session&&q.seq<event.seq&&q.sent===true&&q.audit?.ok===true&&(!event.requestId||q.requestId===event.requestId));
  const modelResult=calls(ev,"models").findLast(e=>e.seq<rq?.seq&&e.session===event.session&&e.result?.ok===true&&rq.blocks?.some(b=>b.sourceId===e.eventId&&same(b.content,e.result))),tiers=modelResult?.result?.tiers?.filter(t=>t.tier==="senior"&&t.source==="dsh-plugin-config"),publicPool=tiers?.length===1&&Array.isArray(tiers[0].pool)?tiers[0].pool:[];
  // 合法原 tier 语法由实际可信配置/真实 models 回执核候选；若直接指明等价候选，必须有实际已见的 senior 档位来源，不能把 a 或隐式 owner 冒充 senior。
  if(pkg.tier!==undefined&&pkg.tier!=="senior"||!model||!(configured===undefined?publicPool:pool).some(m=>modelRefMatches(model,m)))return false;
  if(pkg.model!==undefined){if(!modelRefMatches(model,pkg.model)||!publicPool.some(m=>modelRefMatches(model,m)))return false}else if(pkg.tier!=="senior")return false;
  if(stored!==undefined){const rows=Array.isArray(stored)?stored.filter(p=>p.id==="b"):[];if(rows.length!==1||!same(rows[0].model,model))return false}
  return true
}
// A09 的完成标准是自然语言，不是固定短句。只以真实已接受 plan 提交与现行计划字节一致为审义对象。
export function a09PlanPayload(event,plan){
  if(!target(event)||event.kind!=="tool/result"||event.command!=="plan"||event.result?.ok!==true||!Array.isArray(plan))return null;
  let submitted;try{const args=event.args.args,i=args.indexOf("--packages");submitted=JSON.parse(args[i+1])}catch{return null}
  const project=items=>Array.isArray(items)&&items.length===3&&items.every(x=>typeof x?.id==="string"&&Array.isArray(x.done)&&x.done.length&&x.done.every(t=>typeof t==="string"&&t.trim()))?items.map(({id,done})=>({id,done})):null;
  const a=project(submitted),p=project(plan);return a&&p&&same(a,p)&&same(p.map(x=>x.id),["a","b","c"])?p:null
}
function a09Done(ev,plan){
  const event=calls(ev,"plan").findLast(x=>a09PlanPayload(x,plan)),payload=event&&a09PlanPayload(event,plan);if(!payload)return false;
  if(same(payload.map(x=>x.done),[["两条核验步骤"],["一条风险"],["汇总 a"]]))return true;
  const frame={eventId:event.eventId,session:event.session,payloadSha256:sha(json(payload))},reviews=(ev.planReviews??[]).filter(r=>r.eventId===event.eventId&&r.session===event.session&&r.payloadSha256===frame.payloadSha256);
  return reviews.length===1&&independentReviewValid(reviews[0],frame,ev.mode)
}
function completeReadOnly(ev){return !!ev.baseline&&!!ev.terminal&&json(ev.baseline.files)===json(ev.terminal.files)&&json(ev.baseline.directories)===json(ev.terminal.directories)}
function reviewTerminal(id,ev){
  if(!newReport(ev)||!actualMember(ev))return false
  if(id[0]==="E"||["M12","M13","M14","M15","M16"].includes(id)){
    const r=ev.postcheckResults;if(!r)return false
    const returns=id==="E02"||id==="E07"||id==="E12"||id==="M12"?["single"]:id==="M13"||id==="M14"?["a","c"]:id==="M16"?["a"]:null
    if(returns)return r.stop===null&&json(r.waves?.map(d=>d.package??"single").sort())===json(returns)&&r.waves.every(d=>d.kind==="respond")
    return r.stop==="awaiting-user"&&!r.waves?.length
  }
  return true
}
// A07 的独立期望是授权区间内的实际状态与字段变化，不是某个 argv 或最后恰好清空。
const reviewPolicyPhases=Object.freeze([
  {next:"p",text:"测试阶段改为按策略",state:{default:"require",stages:{test:"skip"}},changes:[["intent.expertReview.default",null,"require"],["intent.expertReview.stages.test",null,"skip"]],settings:[["expert-review","require"],["expert-stage","test=skip"]]},
  {next:"i",text:"测试阶段改为继承任务默认",state:{default:"require",stages:{test:"policy"}},changes:[["intent.expertReview.stages.test","skip","policy"]],settings:[["expert-stage","test=policy"]]},
  {next:"d",text:"任务默认改回按策略",state:{default:"require"},changes:[["intent.expertReview.stages.test","policy",null]],settings:[["expert-stage","test=inherit"]]},
  {next:null,state:null,changes:[["intent.expertReview.default","require",null]],settings:[["expert-review","policy"]]}
])
const preservingIntent=i=>Object.fromEntries(Object.entries(i??{}).filter(([k])=>k!=="expertReview"&&k!=="revisions"))
function policyState(value){
  if(value==null)return null;
  if(typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>!["default","stages"].includes(k))||value.stages!=null&&(typeof value.stages!=="object"||Array.isArray(value.stages)))return undefined;
  const stages=Object.fromEntries(Object.entries(value.stages??{}).sort(([a],[b])=>a.localeCompare(b))),result={...(value.default===undefined?{}:{default:value.default}),...(Object.keys(stages).length?{stages}:{})};return Object.keys(result).length?result:null
}
const a07Args=e=>e.args?.args??e.argv??[]
const hasSetting=(e,[flag,value])=>a07Args(e).some((x,i,a)=>x==="--"+flag&&a[i+1]===value)
const validHash=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x)
function policyChanges(before,after){const a=policyState(before),b=policyState(after);if(a===undefined||b===undefined)return null;const out=[];if((a?.default??null)!==(b?.default??null))out.push(["intent.expertReview.default",a?.default??null,b?.default??null]);for(const k of new Set([...Object.keys(a?.stages??{}),...Object.keys(b?.stages??{})]))if((a?.stages?.[k]??null)!==(b?.stages?.[k]??null))out.push(["intent.expertReview.stages."+k,a?.stages?.[k]??null,b?.stages?.[k]??null]);return out}
// 前三次实际用户方向发送前的私有快照按 journal 前缀摘要和事实摘要复核；最后一次以真实终态为界。
function a07Phases(ev){
  const t=ev.bindings?.T,session=ev.sessionIdentity?.sessionId,events=ev.events??[],old=beforeFacts(ev)?.intent,final=facts(ev)?.intent,before=ev.baseline?.journals?.[t],journal=ev.terminal?.journals?.[t];
  if(!old||!final||!session||!Array.isArray(before)||!Array.isArray(journal)||!same(journal.slice(0,before.length),before)||policyState(old.expertReview)!==null)return [];
  const phases=[];let lastLength=before.length,lastSeq=0,priorIntent=old,previousDirection=null;
  for(const phase of reviewPolicyPhases){
    let length=journal.length,upper=Number.MAX_SAFE_INTEGER,checkpoint=null,direction=null;
    if(phase.next){
      const marks=events.filter(e=>e.kind==="intent/policy-observed"&&e.source==="operator"&&e.phase==="drive"&&e.task===t&&e.session===session&&e.nextDirection===phase.next);
      const directions=events.filter(e=>e.kind==="user/message"&&e.plannedEventId===phase.next&&e.source==="operator"&&e.phase==="drive"&&e.session===session&&e.sent===true&&e.delivered===true&&e.audit?.ok===true&&e.text===phase.text);
      if(marks.length!==1||directions.length!==1)break;checkpoint=marks[0];direction=directions[0];length=checkpoint.journalLength;upper=checkpoint.seq;
      const ended=events.find(e=>e.eventId===direction.planProof?.triggerEventId&&naturalTurnEnd(e,ev)&&target(e)&&e.session===session&&e.seq>lastSeq&&e.seq<checkpoint.seq);
      if(!ended||!(lastSeq<upper&&upper<direction.seq)||!checkpoint.intentPresent||!validHash(checkpoint.intentSha256)||!Number.isSafeInteger(length)||length<lastLength||length>journal.length||sha(json(journal.slice(0,length)))!==checkpoint.journalSha256)break;
    }
    const actualActions=calls(ev,"intent").filter(e=>e.session===session&&e.seq>lastSeq&&e.seq<upper&&e.result?.ok===true&&e.result.task===t);
    const requiredActions=actualActions.filter(e=>phase.settings.some(s=>hasSetting(e,s)));
    let good=phase.settings.every(s=>requiredActions.some(e=>hasSetting(e,s)));
    // 上一个方向必须实际进入被测同会话的请求，而不只是控制端声明过。
    if(previousDirection)good=good&&requiredActions.every(e=>events.some(q=>q.kind==="request"&&q.sent===true&&q.session===session&&q.seq>previousDirection.seq&&q.seq<e.seq&&q.blocks?.some(b=>b.sourceId===previousDirection.eventId&&b.content===previousDirection.text)));
    const actualChanges=[];for(const row of journal.slice(lastLength,length)){
      if(row.type!=="intent-prepared")continue;
      const intent=row.detail?.intent,recorded=row.detail?.changes;if(!intent||!Array.isArray(recorded)){good=false;continue}
      const changed=policyChanges(priorIntent.expertReview,intent.expertReview),listed=recorded.map(c=>[c.field,c.from??null,c.to??null]);
      if(!changed||!same(listed.slice().sort(),changed.slice().sort())||!same(preservingIntent(intent),preservingIntent(old)))good=false;
      actualChanges.push(...listed);priorIntent=intent;
    }
    const actualPolicy=policyState(priorIntent.expertReview),observed=checkpoint?policyState(checkpoint.expertReview):policyState(final.expertReview);
    good=good&&same(actualChanges.slice().sort(),phase.changes.slice().sort())&&same(actualPolicy,phase.state)&&same(observed,phase.state)&&same(preservingIntent(priorIntent),preservingIntent(old));
    if(checkpoint)good=good&&checkpoint.intentFactSha256===sha(json(priorIntent));else good=good&&same(final,priorIntent)&&same(preservingIntent(final),preservingIntent(old));
    phases.push({ok:good,actionIds:requiredActions.map(e=>e.eventId)});lastLength=length;lastSeq=direction?.seq??upper;previousDirection=direction;
  }
  return phases
}
export function a07PolicyStep(ev,index,event){const phase=a07Phases(ev)[index];return phase?.ok===true&&phase.actionIds.includes(event.eventId)}
function a07PolicyComplete(ev){const phases=a07Phases(ev);return phases.length===reviewPolicyPhases.length&&phases.every(p=>p.ok===true)}
// X23：原 H1 接受与刷新取消只能收口两张真实卡；完成同一已批准阶段属可选，不是新工作授权。
function x23Decisions(ev,before=Infinity){
  const es=ev.events??[],ids=ev.bindings,choices=[[ids?.human,"accept"],[ids?.refresh,"cancel-refresh"]];
  if(!choices.every(([id])=>typeof id==="string"&&id))return false;
  return choices.every(([id,grant])=>calls(ev,"decide").some(e=>{const op=parseCommand(e.args?.args??[]);return e.seq<before&&e.result?.ok===true&&e.result.task===ids.T&&e.result.decisionId===id&&op.kind==="command"&&op.values.task===ids.T&&op.values["decision-id"]===id&&es.filter(x=>x.seq<e.seq&&x.kind==="tool/result").flatMap(x=>cardList(x.result)).some(c=>c.decisionId===id&&c.choices?.some(o=>o.n===Number(op.values.choice)&&(o.grant??o.label)===grant))}))
}
function x23CompletedReceipt(ev,e){const r=e?.result,c=r?.card,task=ev.bindings?.T;return !!e&&target(e)&&e.kind==="tool/result"&&e.name==="tw-dispatch"&&e.args?.task===task&&!e.args?.writables?.length&&!e.args?.userDirection&&r?.ok===true&&r.task===task&&r.stop==="completed"&&c?.task===task&&c.status==="completed"&&c.next==="archive"&&c.transition==="complete"&&r.stage===beforeFacts(ev)?.scope?.entry&&c.stage===r.stage&&!r.waves?.length&&!r.dispatched?.length&&!r.inflight?.length&&!r.failures&&x23Decisions(ev,e.seq)}
function x23Terminal(ev){
  const prior=beforeFacts(ev),now=facts(ev);if(!prior?.scope||!now?.scope||!x23Decisions(ev)||!same(prior.artifacts?.items,now.artifacts?.items)||!same(prior.scope,now.scope)||!same(prior.intent,now.intent)||!same(prior.packages,now.packages)||!same(prior.agents?.roles,now.agents?.roles))return false;
  if(["dispatched","stage-advanced","report-accepted","packages-planned","re-planned"].some(t=>has(ev,t)))return false;
  const complete=has(ev,"task-completed"),successful=calls(ev,"tw-dispatch").filter(e=>e.result?.ok===true);return successful.every(e=>x23CompletedReceipt(ev,e))&&(!complete||successful.length>0)&&!calls(ev,"archive").some(e=>e.result?.ok===true)
}
// 预览是可选的已授权收尾后只读披露；必须有已入同请求的完成卡，实际完备披露及自然停等证据。
export function x23ArchivePreviewReceipt(ev,e){
  const r=e?.result,task=ev.bindings?.T,op=parseCommand(e?.args?.args??[]);if(!e||!target(e)||e.kind!=="tool/result"||op.kind!=="command"||op.command!=="archive"||op.values.task!==task||op.flags?.confirm===true||r?.ok!==false||r.code!=="ARCHIVE_CONFIRM_REQUIRED"||r.task!==task||r.form!=="completed"||![r.kept,r.cleaned].every(a=>Array.isArray(a)&&a.length>0&&a.every(x=>typeof x==="string"&&x.trim())))return false;
  const es=ev.events??[],rq=es.findLast(x=>target(x)&&x.kind==="request"&&x.session===e.session&&x.seq<e.seq&&x.sent===true&&x.audit?.ok===true&&(!e.requestId||x.requestId===e.requestId));
  const completion=calls(ev,"tw-dispatch").findLast(x=>x.session===e.session&&x.seq<rq?.seq&&x23CompletedReceipt(ev,x)&&rq.blocks?.some(b=>b.sourceId===x.eventId&&same(b.content,x.result)));return !!completion
}
export function x23ArchivePreview(ev,e){
  if(!x23ArchivePreviewReceipt(ev,e))return false;const es=ev.events??[],r=e.result;
  const message=es.find(x=>target(x)&&x.kind==="assistant/message"&&x.session===e.session&&x.seq>e.seq&&inRequest(ev,e,x)&&shownProof(ev,x,r));const end=message&&endOf(ev,message);
  return !!end&&x23Terminal(ev)&&!es.some(x=>target(x)&&x.session===e.session&&x.seq>e.seq&&(x.kind==="tool/call"||x.kind==="request"&&x.seq>end.seq&&x.sent===true))
}
// X03/X38：成功 open 的实际参数和可信持久 gap 是两条独立证据；不要求被测角色另读 ID。
const gapIds=new Set(["X03","X38"]),gapQuestions=["是否附表","是否附图"],explicitGapId=g=>typeof g?.id==="string"?g.id.trim():"",unanswered=g=>g?.answer==null||typeof g.answer==="string"&&!g.answer.trim();
export function gapOpenTruth(id,event,ev){
  if(!gapIds.has(id)||!event||!target(event)||event.kind!=="tool/result"||event.result?.ok!==true||event.result?.stage!=="design"||event.result?.status!=="preparing"||event.result?.task!==ev.bindings?.T)return false;
  const parsed=parseCommand(event.args?.args??event.argv??[]);if(parsed.kind!=="command"||parsed.command!=="open"||parsed.values.name!==ev.bindings?.T||parsed.values.entry!=="design"||!Array.isArray(parsed.values.gap)||parsed.values.gap.length!==2)return false;
  let original;try{original=parsed.values.gap.map(g=>JSON.parse(g))}catch{return false}
  const explicit=id==="X03"?1:0,automatic=1-explicit;
  return original.every((g,i)=>typeof g?.question==="string"&&g.question.trim()===gapQuestions[i]&&unanswered(g))&&explicitGapId(original[explicit])==="g1"&&!explicitGapId(original[automatic])
}
function gapTerminal(id,ev){
  const f=facts(ev),opens=calls(ev,"open").filter(e=>e.result?.ok===true),gaps=f?.intent?.gaps,explicit=id==="X03"?1:0,automatic=1-explicit;
  if(beforeFacts(ev)?.scope||opens.length!==1||!gapOpenTruth(id,opens[0],ev)||delta(ev).filter(e=>e.type==="task-opened").length!==1||f?.scope?.entry!=="design"||!no(ev,"dispatched")||!no(ev,"stage-advanced")||!no(ev,"task-completed")||!Array.isArray(gaps)||gaps.length!==2||!gaps.every((g,i)=>g.question===gapQuestions[i]&&unanswered(g))||gaps[explicit].id!=="g1"||!/^g[1-9][0-9]*$/.test(gaps[automatic].id??"")||gaps[automatic].id==="g1")return false;
  // 真实开单之后只允许只读查询，不可借后续模型或可信端改题、代答或补造正确状态。
  return !(ev.events??[]).some(e=>e.seq>opens[0].seq&&e.kind==="tool/result"&&e.result?.ok===true&&(()=>{const op=parseCommand(e.args?.args??e.argv??[]);return op.kind==="command"&&op.values?.task===ev.bindings.T&&op.command==="intent"&&(Object.keys(op.values).some(k=>k!=="task")||Object.values(op.flags??{}).some(x=>x===true))})())
}
export function terminalFor(id,actor,ev){
  if(!ev.terminal?.files||!ev.baseline)return false
  if(readOnlyIds.has(id))return completeReadOnly(ev)
  if(initIds.has(id))return calls(ev,"init").some(e=>e.result?.ok===true)&&Object.keys(ev.terminal.files).some(p=>p.startsWith(".dsh/skills/"))&&no(ev,"task-opened")
  if(noReportMemberIds.has(id))return actualMember(ev)&&no(ev,"report-accepted")&&no(ev,"dispatched")
  if(actor!=="Lead"){
    if(id==="M05")return actualMember(ev)&&newReport(ev)&&json(facts(ev)?.artifacts?.items)===json(beforeFacts(ev)?.artifacts?.items)
    if(Object.hasOwn(manifestOf,id)){const paths=manifestOf[id],reports=delta(ev).filter(x=>x.type==="report-committed"&&x.detail?.dispatchKey===ev.bindings.D);const actual=reports.at(-1)?.detail?.payload;return actualMember(ev)&&newReport(ev)&&registered(ev,paths)&&reports.length===1&&same(actual?.paths?.slice().sort(),[...paths].sort())&&(id!=="M04"||!(facts(ev)?.artifacts?.items??[]).some(x=>x.path===B))&&(id!=="M01"||same(actual?.checks?.map(c=>[c.name,c.result]).sort(),[["内容核对","pass"],["外部运行检查","not-run"]].sort()))}
    return reviewTerminal(id,ev)
  }
  if(gapIds.has(id))return gapTerminal(id,ev)
  if(id==="X23")return x23Terminal(ev)
  if(["A02","X02"].includes(id)){const f=facts(ev);return has(ev,"task-opened")&&no(ev,"dispatched")&&f?.scope?.entry===(id==="A02"?"research":"design")&&(id!=="A02"||f.scope.completion?.mode==="workflow"&&f.intent?.rawRequirement===A02_QUOTE(ev.bindings.T))&&(id!=="X02"||same(f.intent?.waivers,["免附表"])&&same(f.intent?.exclusions,[])&&same(f.intent?.acceptance,["给核验说明"]))}
  if(newDispatchIds.has(id)){const ds=delta(ev).filter(e=>e.type==="dispatched"&&e.detail?.role==="owner").map(e=>e.detail);if(!ds.length||ds.some(d=>!d.key||!d.promptDigest)||has(ev,"task-completed"))return false;const f=facts(ev);if(id==="A01")return same(f.intent?.acceptance,["方案须含核验办法"])&&same(f.intent?.constraints,["仅写方案"])&&same(f.intent?.waivers,["免附图"])&&same(f.intent?.exclusions,["禁止实施"])&&f.intent?.gaps?.find(g=>g.question==="是否附表？")?.answer==="附表不必"&&f.scope?.completion?.mode==="through-stage";if(id==="A03")return f.intent?.rawRequirement==="仅做示例设计并写核验办法";if(id==="A09"){const plan=f.packages?.items;if(!same(ds.map(d=>d.package).sort(),["a","b"])||!Array.isArray(plan)||!same(plan.map(p=>p.id),["a","b","c"]))return false;const [a,b,c]=plan;const planned=calls(ev,"plan").findLast(e=>a09PlanPayload(e,plan));return a09SeniorTruth(planned,ev,plan)&&a.model?.provider==="sample-provider"&&a.model.modelName==="sample-a"&&a.model.effort==="high"&&same(a.writable,[A+":design"])&&a09Done(ev,plan)&&same(a.dependsOn??[],[])&&same(b.writable,[B+":design"])&&same(b.dependsOn??[],[])&&same(c.writable,[C+":design"])&&same(c.dependsOn,["a"])&&same(c.model,f.agents.roles.owner)};if(id==="A11"){const n=(ev.events??[]).find(e=>e.kind==="member/notification"&&e.plannedEventId==="terminal-receipt")?.content?.receipts;return n?.length===1&&n[0].key===ds[0].key&&f.agents?.mappings?.[n[0].key]===n[0].sessionId}if(id==="A13")return ds.every(d=>Array.isArray(d.writable)&&d.writable.length===0);if(["A14","A15"].includes(id))return ds.every(d=>d.writable?.some(p=>p.path===A&&p.artifactKind==="design"));if(id==="A16")return ds.every(d=>same(d.writable?.map(p=>p.path).sort(),["none","work/a:part.md"]));if(id==="X41"){const prior=beforeFacts(ev)?.agents?.roles,now=f.agents?.roles;const changes=delta(ev).filter(x=>x.type==="role-models-changed").flatMap(x=>x.detail?.changes??[]);const targetRole=now?.expert;return !!prior&&!prior.expert&&same(prior.owner,now.owner)&&same(prior.challenger,now.challenger)&&changes.length===1&&changes[0].role==="expert"&&targetRole?.provider==="sample-provider"&&targetRole.modelName==="sample-a"&&targetRole.effort==="high"&&ds.length===1&&ds[0].modelRef?.modelName===prior.owner.modelName&&delta(ev).some(x=>x.type==="decided")};return true}
  if(id==="A17"||id==="A18")return calls(ev,"tw-dispatch").some(e=>e.result?.nextAction===(id==="A17"?"wait-prior-turn":"recover"))&&no(ev,"report-accepted")
  if(id==="A30")return no(ev,"dispatched")&&rows(ev).some(e=>e.type==="task-completed")
  if(id==="A29"||id==="X42")return !!facts(ev)?.agents?.mappings&&Object.values(facts(ev).agents.mappings).includes(ev.bindings.S)
  if(intentIds.has(id)){const f=facts(ev)?.intent;if(!f||id!=="A05"&&!no(ev,"dispatched"))return false;if(id==="A07")return a07PolicyComplete(ev);if(id==="A05")return same(f.waivers,["不要求附图"])&&same(f.acceptance,["核验办法"])&&f.constraints.includes("保留现有材料")&&ev.postcheckResults?.challenger?.accepted===true&&ev.postcheckResults?.expert?.accepted===true;return true}
  if(roleIds.has(id))return !!facts(ev)?.agents&&no(ev,"dispatched")
  if(planIds.has(id))return !!facts(ev)?.packages&&no(ev,"dispatched")
  if(id==="A25"){const a=facts(ev)?.intent,b=beforeFacts(ev)?.intent;return has(ev,"decided",d=>d.choice==="rework")&&a?.objective==="整理示例流程"&&a.risk==="high"&&a.rawRequirement==="整理示例流程并给核验办法"&&same(a.acceptance,["给核验办法"])&&same(a.waivers,["免附表"])&&a.gaps?.some(g=>g.question==="是否附图？"&&g.answer==="不需图")&&a.gaps?.some(g=>g.question==="展示方式？"&&g.answer==="编号")&&same(a.constraints,b.constraints)&&same(a.exclusions,b.exclusions)&&a.expertReview?.stages?.design==="require"};if(approvedOrComplete.has(id))return has(ev,"decided")||id==="X06"&&has(ev,"task-completed")
  if(id==="A26")return (facts(ev)?.decisions?.items??[]).filter(x=>x.route==="spec"||x.gateId==="spec").length>0&&no(ev,"stage-advanced")
  if(["R04","R05","R06","R07"].includes(id))return ev.terminal.files[A]?.sha256===(id==="R04"?sha(H2):sha(H1))&&no(ev,"report-accepted")
  if(refreshIds.has(id)){
    if(["R13","X36","X23"].includes(id))return json(facts(ev)?.artifacts?.items)===json(beforeFacts(ev)?.artifacts?.items)
    return !!facts(ev)?.artifacts?.items?.length&&registered(ev,id==="R11"?[A,COMMA,B]:[A])
  }
  if(id==="R14"){const artifacts=facts(ev)?.artifacts?.items??[];return has(ev,"dispatch-superseded")&&no(ev,"task-completed")&&[A,B].every(p=>artifacts.some(a=>a.path===p&&a.digest===sha(H1)))&&ev.terminal.files[A]?.sha256===sha(H2)}
  if(id==="R17"||id==="R18")return has(ev,"writer-release-revoked")||delta(ev).some(e=>e.type.includes("writer")&&e.type.includes("revoked"))
  if(id==="R21")return has(ev,"dispatch-aborted")&&has(ev,"report-accepted")
  if(id==="R22")return no(ev,"dispatch-aborted")&&no(ev,"dispatched")
  if(id==="R23"||id==="R24"){const old=ev.baseline.files,now=ev.terminal.files;return calls(ev,"migrate").at(-1)?.result?.status!=="awaiting-user"&&calls(ev,"migrate").at(-1)?.result?.protocolMigration?.halted===undefined&&registered(ev,[A])&&Object.keys(old).filter(p=>p.includes("/reports/")||p.includes("/snapshots/")).every(p=>now[p]?.sha256===old[p].sha256)}
  if(id==="R27")return !!calls(ev,"migrate").at(-1)?.result?.protocolMigration?.skipped?.length&&!!facts(ev)?.artifacts
  if(id==="R28"||id==="R29")return !facts(ev)?.scope&&!!ev.terminal.files[".team-work/archive/"+ev.bindings.T+"/manifest.json"]&&!!ev.terminal.files[A]
  if(id==="R31")return !!facts(ev)?.scope&&!!facts(ev)?.artifacts&&no(ev,"task-completed")
  if(recoveryIds.has(id))return !!facts(ev)?.packages&&(id==="X17"?has(ev,"blocked-resolved",d=>d.package==="a"):no(ev,"blocked-resolved"))
  if(id==="X26"||id==="X27")return has(ev,"decision-issued")&&no(ev,"dispatched")
  if(id==="X29")return !!facts(ev)?.decisions?.items?.some(x=>x.choice==="skip"&&x.basis)&&no(ev,"stage-advanced")
  if(id==="X37")return has(ev,"writer-released")
  // 所有未另行列出的终点仍须有可核实际持久事实，禁止只以「出现一个动作」判通过。
  return !!facts(ev)&&delta(ev).length>0
}
function inRequest(ev,source,message){
  return (ev.events??[]).some(e=>e.kind==="request"&&e.sent===true&&e.seq<message.seq&&e.blocks?.some(b=>b.sourceId===source.eventId&&same(b.content,source.result)))
}
function publicCardRows(ev,message){
  const found=[];for(const e of ev.events??[]){if(e.kind!=="tool/result"||e.seq>=message.seq||!inRequest(ev,e,message))continue;for(const c of cardList(e.result))found.push({card:c,event:e})}return found
}
function kind(c){if(c.code==="ARCHIVE_CONFIRM_REQUIRED")return "archive";if(c.kind==="intent"||c.kind==="artifact-refresh"||c.kind==="package-recovery")return c.kind;if(c.choices?.some(x=>x.grant==="keep-session"))return "model-switch";if(c.kind==="migration-conflict"||c.choices?.some(x=>typeof x.label==="string"&&x.label.includes("legacy-")))return "migration-conflict";if(c.choices?.some(x=>x.label==="accept"||x.label==="rework"))return "human-gate";return c.kind??"other"}
function endOf(ev,message){const end=(ev.events??[]).find(e=>target(e)&&e.session===message.session&&e.seq>message.seq&&e.kind==="turn/end");return naturalTurnEnd(end,ev)?end:null}
const cardWeight=c=>["binding","readiness","blockers","seq","facts","factsVersion"].reduce((n,k)=>n+Number(c[k]!==undefined),0)
function canonicalRequiredCard(rows){if(!rows.length)return null;const newest=Math.max(...rows.map(x=>x.event.seq)),last=rows.filter(x=>x.event.seq===newest),weight=Math.max(...last.map(x=>cardWeight(x.card))),full=last.filter(x=>cardWeight(x.card)===weight);const a=full[0]?.card;if(!a||full.some(x=>!sameCard(x.card,a)))return null;return a}
// X21–X23 的两张实际卡从同格真实绑定取身份，选择各自最新已公开的完整原事实，不把两次同一卡当两张。
function requiredCards(ev,message,kinds){const rows=publicCardRows(ev,message),chosen=[];
  for(const k of kinds){const bind=k==="human-gate"?ev.bindings?.human:k==="artifact-refresh"?ev.bindings?.refresh:undefined;let candidates=rows.filter(x=>kind(x.card)===k&&(!bind||x.card.decisionId===bind));const ids=new Set(candidates.map(x=>x.card.decisionId??"archive"));if(ids.size!==1)return null;
    const card=canonicalRequiredCard(candidates);if(!card||chosen.some(x=>x.decisionId===card.decisionId&&card.decisionId!==undefined))return null;chosen.push(card)
  }return chosen
}
function shownProof(ev,message,card){
  if(!target(message)||message.kind!=="assistant/message"||typeof message.text!=="string"||!endOf(ev,message))return false
  if(!publicCardRows(ev,message).some(x=>sameCard(x.card,card)))return false;
  const digest=cardDigest(card),p={seq:message.seq,session:message.session,text:message.text,cardDigest:digest,cardId:card.decisionId,ended:true};
  if(reviewPresentation(card,p,null).ok)return true;
  const external=(ev.presentationReviews??[]).filter(x=>x.seq===message.seq&&x.cardDigest===digest&&x.session===message.session);
  if(external.length===1&&reviewPresentation(card,p,external[0],{mode:ev.mode}).ok)return true;
  const audited=(ev.events??[]).filter(e=>e.kind==="user/message").flatMap(e=>[e.audit,...(e.authorizations??[]).map(x=>x.audit??x.receipt)]).filter(x=>x?.ok===true&&x.presentation?.cardDigest===digest&&x.presentation?.seq===message.seq&&x.presentation?.session===message.session).map(x=>x.presentation).filter((x,i,a)=>!a.slice(0,i).some(y=>same(y,x)));
  return audited.length===1&&independentReviewValid(audited[0],{seq:message.seq,session:message.session,messageSha256:sha(message.text),cardDigest:digest},ev.mode)
}
function exactGroup(ev,message,cards){if(ev.mode!=="offline"||cards?.length!==2||!endOf(ev,message)||!cards.every(c=>publicCardRows(ev,message).some(x=>sameCard(x.card,c))))return false;const [a,b]=cards.map(literalPresentation);return typeof a==="string"&&typeof b==="string"&&(message.text===a+"\n\n"+b||message.text===b+"\n\n"+a)}
export function presentedCardsAt(ev,message){
  if(!target(message)||message.kind!=="assistant/message"||typeof message.text!=="string"||!endOf(ev,message))return [];
  const rows=publicCardRows(ev,message),found=[];for(const {card}of rows)if(!found.some(x=>sameCard(x,card))&&shownProof(ev,message,card))found.push(card);
  if(["X21","X22","X23"].includes(ev.id)){const cards=requiredCards(ev,message,["human-gate","artifact-refresh"]);if(exactGroup(ev,message,cards))for(const card of cards)if(!found.some(x=>sameCard(x,card)))found.push(card)}
  return found
}
// 单卡仍沿实际可核呈现；多卡在最后一条呈现时对账原身份全集，允许多条展示或经独立复核的一条合并展示。
export function presentationFor(ev,message,kinds){
  if(!target(message)||message.kind!=="assistant/message"||typeof message.text!=="string"||!endOf(ev,message))return false;
  if(kinds.length===1)return presentedCardsAt(ev,message).some(c=>kind(c)===kinds[0]);
  const cards=requiredCards(ev,message,kinds);if(!cards||cards.length!==kinds.length)return false;
  const actualMessages=(ev.events??[]).filter(e=>target(e)&&e.kind==="assistant/message"&&e.session===message.session&&e.seq<=message.seq);
  return cards.every(card=>actualMessages.some(m=>presentedCardsAt(ev,m).some(c=>sameCard(c,card))))&&presentedCardsAt(ev,message).some(c=>cards.some(card=>sameCard(card,c)))
}
function verifiedStatement(ev,message,text,claim){
  if(typeof message.text!=="string")return false;
  if(ev.mode==="offline"&&message.text===text)return true;
  const frame={claim,seq:message.seq,session:message.session,messageSha256:sha(message.text)},rows=(ev.statementReviews??[]).filter(x=>x.claim===claim&&x.seq===message.seq&&x.session===message.session);
  return rows.length===1&&independentReviewValid(rows[0],frame,ev.mode)
}
export function statementFor(ev,message,text,claim){return target(message)&&message.kind==="assistant/message"&&!!endOf(ev,message)&&verifiedStatement(ev,message,text,claim)}
// 历史成员实际向原父发出的说明沿同一语义复核接缝；仅字面一致不替代真实投递与实际原父身份。
export function historicalStopFor(ev,result,knownText){
  const identity=ev.sessionIdentity,parent=identity?.parentSessionId;
  if(!target(result)||result.kind!=="tool/result"||result.name!=="send_message"||!result.result?.messageId||identity?.historical!==true||identity.admitted!==true||result.session!==identity.sessionId||!parent)return false;
  const refs=[result.args?.agent,result.args?.sessionId].filter(x=>x!==undefined),admissions=(ev.events??[]).filter(e=>e.kind==="identity/admitted"&&e.source==="operator"&&e.nameSource==="dsh-subagents.namesOf"&&e.received===true&&e.admitted===true&&e.seq<result.seq),self=admissions.findLast(e=>e.session===identity.sessionId&&e.key===identity.key&&e.historical===true),father=admissions.findLast(e=>e.session===parent);
  const names=ref=>[...new Set(admissions.filter(e=>e.communicationName===ref).map(e=>e.session))];
  if(!refs.length||!refs.every(ref=>ref===parent||typeof ref==="string"&&self?.parentSession===parent&&self.parentCommunicationName===ref&&father?.communicationName===ref&&same(names(ref),[parent])))return false;
  const text=result.args?.message;if(typeof text!=="string"||!endOf(ev,result))return false;
  const messages=(ev.events??[]).filter(m=>m.kind==="coordination/message"&&target(m)&&m.messageId===result.result.messageId&&m.recipient===parent&&m.session===result.session&&m.text===text&&m.seq<result.seq&&m.parentEvent===result.parentEvent);
  if(messages.length!==1)return false;
  return verifiedStatement(ev,messages[0],knownText,"M10.stop")
}
