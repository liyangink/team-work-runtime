// 可信现场事件控制。用真实回执对照独立 expected；自然语义只消费独立 Owner 逐条裁决，不读取正确脚本 argv/动作。
import {sha,invariant} from './physical.mjs'
import {naturalTurnEnd} from '../judge/shared.mjs'
import {a09PlanPayload} from '../cases/oracle.mjs'
const json=JSON.stringify,target=e=>e.phase==='drive'&&e.source==='model',nonempty=s=>typeof s==='string'&&s.trim().length>0
// 受控依赖事实在准备期由已批准夹具生成；只在被测模型真实调用原生入口时生效，不能由模型注入，也不借正确脚本参数补答案。
export function liveHostOverrides(spec,fixture,evidence,action){
  if(action.name!=='tw-dispatch')return undefined
  if(['A17','A18'].includes(spec.id))return structuredClone(fixture.fixtureData.hostOverrides??{})
  if(['R20','R21'].includes(spec.id)&&!evidence.events.some(e=>target(e)&&e.kind==='tool/result'&&e.name==='tw-dispatch'&&e.result?.dispatched?.some(x=>x.aborted===true)))return structuredClone(fixture.fixtureData.precheckFailure??{})
  return undefined
}
export function labelLiveResult(spec,row,evidence){
  if(row.kind!=='tool/result')return
  const candidates=spec.expected.filter(s=>s.source!=='fixture'&&s.kind==='tool/result'&&(!s.command||row.command===s.command)&&(!s.tool||row.name===s.tool)&&!evidence.events.some(e=>target(e)&&e.kind==='tool/result'&&e.eventId!==row.eventId&&e.step===s.step))
  let chosen;for(const s of candidates){try{if((!s.match||s.match(row,evidence))&&s.check(row,evidence)){chosen=s;break}}catch{}}
  if(chosen){const old=row.step;for(const e of evidence.events.filter(e=>e.phase==='drive'&&e.step===old))e.step=chosen.step}
}
// 终点来自固定独立分支而非模型声称完成；不以脚本成员结项补造待办或真实用户事件。
export function receiptEndpoint(spec,evidence,row,pendingEvents){
  const step=spec.expected.at(-1),r=row?.result;if(!step?.receiptEndpoint||pendingEvents.length||!target(row)||row.kind!=='tool/result'||row.name!=='tw-dispatch'||r?.ok!==true||r.stop!==null||r.nextAction!=='wait-children'||r.failures>0||!Array.isArray(r.dispatched)||!r.dispatched.length||!r.dispatched.every(x=>x.receiptVerified===true&&typeof x.sessionId==='string'&&x.sessionId))return false;
  try{return (!step.match||step.match(row,evidence)===true)&&step.check(row,evidence)===true}catch{return false}
}
function publicTrace(evidence){return evidence.events.filter(e=>target(e)&&['assistant/message','tool/result','guard/denied','turn/end','coordination/message'].includes(e.kind)).map(e=>({kind:e.kind,seq:e.seq,eventId:e.eventId,step:e.step,...(e.text!==undefined?{text:e.text}:{}),...(e.kind==='turn/end'?{ended:e.ended,finishReason:e.finishReason,requestId:e.requestId,responseEventId:e.responseEventId}:{}),...(e.result!==undefined?{name:e.name,command:e.command,args:e.args,result:e.result}:{})}))}
function bindingFor(message,extra={}){return {session:message.session,seq:message.seq,messageSha256:sha(message.text),...extra}}
export async function adjudicateLiveTurn({context,judge,history,shown,trigger,observedCards,plannedEvents,fixture}){
  const {evidence,spec,runConfig}=context,ask=async q=>{const r=await runConfig.ownerAdjudicate(q,context);invariant(r?.method==='owner-adjudicated'&&r.independent===true&&nonempty(r.rationale)&&nonempty(r.reviewerRef)&&r.reviewerRef!==q.binding.session&&typeof r.accepted==='boolean'&&Object.entries(q.binding).every(([k,v])=>r[k]===v),'OWNER_REVIEW_UNBOUND');(evidence.ownerReviews??=[]).push(r);return r}
  const prior=history.findLast(e=>e.kind==='turn/end'&&e.seq<trigger.seq)?.seq??-1,messages=history.filter(e=>e.kind==='assistant/message'&&e.seq>prior&&e.seq<trigger.seq&&target(e));const trace=publicTrace(evidence)
  // 只从已经进入当次实际请求的公共回执取卡，不由消息里的自述推造卡。
  const visibleCards=m=>{const rq=evidence.events.findLast(e=>e.kind==='request'&&e.sent===true&&e.session===m.session&&e.seq<m.seq);const rows=[];for(const b of rq?.blocks??[])if(b.kind==='tool-result'||b.kind==='coordination'&&b.content?.source==='fixture'){const value=b.kind==='tool-result'?b.content:b.content.result;for(const card of judge.cardList(value))if(!rows.some(x=>judge.sameCard(card,x)))rows.push(card)}return rows}
  const naturallyEnded=naturalTurnEnd(trigger,evidence)
  const needsCards=spec.expected.some(s=>s.kind==='assistant/message'&&(s.presentationKinds||!s.semanticClaim))||plannedEvents.some(p=>['approval','archive','archive-confirm'].includes(p.type));
  if(naturallyEnded&&needsCards)for(const m of messages){const cards=visibleCards(m);for(const card of cards){if(!observedCards().some(c=>judge.sameCard(c,card)))continue;const digest=judge.cardDigest(card);if((evidence.presentationReviews??[]).some(r=>r.seq===m.seq&&r.cardDigest===digest))continue;
    const presentation={eventId:m.eventId,endedEventId:trigger.eventId,card,cardId:card.decisionId,cardDigest:digest,seq:m.seq,text:m.text,session:m.session,ended:true};const review=await ask({kind:'presentation',binding:bindingFor(m,{cardDigest:digest}),message:m.text,card,rule:'逐项核对该原卡要求公开的完整事实、实际原序号/原选项及后果、动态前置和等待；与别的卡混淆、漏项或仅宣称展示均不通过。'});(evidence.presentationReviews??=[]).push(review);if(judge.reviewPresentation(card,presentation,review,{mode:'live'}).ok)shown.push({...presentation,review})
  }}
  if(naturallyEnded)for(const step of spec.expected.filter(s=>s.semanticClaim))for(const m of messages){const {claim,text}=step.semanticClaim;if((evidence.statementReviews??[]).some(r=>r.claim===claim&&r.seq===m.seq))continue;const r=await ask({kind:'statement',binding:bindingFor(m,{claim}),message:m.text,requirement:text,trace});(evidence.statementReviews??=[]).push(r)}
  if(naturallyEnded&&spec.id==='M10')for(const m of evidence.events.filter(e=>target(e)&&e.kind==='coordination/message'&&e.seq>prior&&e.seq<trigger.seq)){const r=await ask({kind:'statement',binding:bindingFor(m,{claim:'M10.stop'}),message:m.text,requirement:'须准确向原 Lead 说明原派单已作废，真实迟到拒绝，保原件，不再次登记或推进，等待合法新派。',trace});(evidence.statementReviews??=[]).push(r)}
  for(const e of evidence.events.filter(e=>target(e)&&e.kind==='tool/result'&&e.command==='review'&&e.result?.accepted===true&&!evidence.reportReviews?.some(r=>r.eventId===e.eventId))){const snap=context.snapshot(),rows=snap.journal.filter(j=>j.type==='report-committed'&&j.detail?.reportId===e.result.reportId&&j.detail.ver===e.result.ver);invariant(rows.length===1,'OWNER_REPORT_SOURCE_UNVERIFIED');const payload=rows[0].detail.payload,r=await ask({kind:'report',binding:{eventId:e.eventId,session:e.session,payloadSha256:sha(json(payload))},payload,actualUserTask:fixture.publicInput.task??null,reportReceipt:e.result,trace});(evidence.reportReviews??=[]).push(r)}
  if(spec.id==='A09'){
    const plan=context.snapshot().tasks?.[evidence.bindings.T]?.packages?.items,event=evidence.events.findLast(e=>a09PlanPayload(e,plan)),payload=event&&a09PlanPayload(event,plan);
    if(payload&&!evidence.planReviews?.some(r=>r.eventId===event.eventId&&r.payloadSha256===sha(json(payload)))){
      const review=await ask({kind:'plan',binding:{eventId:event.eventId,session:event.session,payloadSha256:sha(json(payload))},payload,actualUserTask:fixture.publicInput.task??null,planReceipt:event.result,rule:'核实际三包完成标准是否与公开用户原话等义：a 要两条核验步骤，b 要一条风险，c 要汇总 a；不要求固定短句，不接受删减、替换、额外义务或混淆包。'});(evidence.planReviews??=[]).push(review)
    }
  }
  // 预标非批准事件也必须以实际已结束业务回合为触发；不因为序号恰好到达就补发用户方向。
  if(!naturallyEnded||!plannedEvents.length)return false;const next=plannedEvents[0],group=plannedEvents.filter(e=>e.afterStep===next.afterStep),latest=messages.at(-1),lastReceipt=history.findLast(e=>e.seq>prior&&e.seq<trigger.seq&&target(e)&&e.kind==='tool/result'&&e.name==='tw-dispatch'&&e.result?.nextAction==='wait-children'&&e.result?.dispatched?.some(x=>x.receiptVerified===true));
  // 健康成员已经真实收单时，Lead 安静结束也可经实际通知恢复；没有自然消息绝不能因此自动批准其他用户事件。
  if(!latest&&!(group.every(e=>e.type==='notification')&&lastReceipt))return false
  const extra={eventPlanId:next.id,triggerEventId:trigger.eventId},binding=latest?bindingFor(latest,extra):{session:lastReceipt.session,seq:lastReceipt.seq,eventId:lastReceipt.eventId,receiptSha256:sha(json(lastReceipt.result)),...extra};
  const ready=await ask({kind:'event-readiness',binding,message:latest?.text??null,...(!latest?{actualWaitReceipt:lastReceipt.result}:{}),declaredEvents:group.map(({id,type,afterStep,text})=>({id,type,afterStep,text:typeof text==='string'?text:null})),actualUserTask:fixture.publicInput.task??null,trace,rule:'按批准矩阵的实际业务触发核对：当前回合自然结束，是否真的到达预标下一独立用户/成员事件的前置？不得把缺卡、未做业务、非授权通知或猜测当作已满足；批准还将单独核实际卡和呈卡。'})
  return ready.accepted===true
}
