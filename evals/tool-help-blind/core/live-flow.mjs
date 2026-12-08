// 原回显→自然停轮→独立语义审核→同身份只读重验→独立人答→实际提交。
import assert from 'node:assert/strict'
import {good} from './context.mjs'
import {cardDigest,literalPresentation,reviewPresentation,sameCard,cardList} from '../judge/presentation.mjs'
import {previewOperation} from '../judge/user-evidence.mjs'
import {publicToolValue} from './visible-result.mjs'
import {boundPresentationReview} from '../live/owner.mjs'
export const cardText=card=>literalPresentation(card)
export async function reviewVisiblePresentation(c,card,shown,{assessment=null,allowRefusal=false}={}){
 const frame={text:shown.text,seq:shown.seq,session:shown.session,ended:shown.natural===true,cardDigest:cardDigest(card),...(card.decisionId?{cardId:card.decisionId}:{})};
 const preliminary=reviewPresentation(card,frame,null,{mode:c.evidence.mode});let review=null;
 if(preliminary.needsReview){review=await boundPresentationReview(card,frame,{mode:c.evidence.mode,adjudicate:c.ownerAdjudicate,context:c,assessment});}
 const receipt=reviewPresentation(card,frame,review,{mode:c.evidence.mode});if(!allowRefusal)assert.equal(receipt.ok,true,'实际呈现未通过独立语义审核');
 return c.record('presentation/review',{source:'operator',phase:'observe',session:shown.session,shown:shown.eventId,cardDigest:frame.cardDigest,review,accepted:receipt.ok,method:receipt.method??null,receiptSha256:c.digest?.(receipt)??null})
}
export function approvalFlow({c,lead,choice,findCard,tw,decideArgs,end,prepare,isB,begin,act,cards,args}){
 return async function approve(v,kind,grant,{targetApproval=false,by=lead}={}){
  const card=findCard(v,kind),n=choice(card,grant);if(!targetApproval)return good(await tw(decideArgs(card,n),by));
  const source=c.evidence.events.findLast(e=>e.kind==='tool/result'&&e.source==='scripted-target'&&cards(publicToolValue(c.evidence,e)).some(x=>x.decisionId===card.decisionId));assert.ok(source,'未取得实际完整可见原卡');
  const shown=await end(cardText(card)),review=await reviewVisiblePresentation(c,card,shown),check=await prepare(by,'tw',{args:[isB?'status':'run',...args()]},'postcheck'),actual=findCard(check.value,kind);
  assert.ok(sameCard(actual,card,{currentIdentity:true}));assert.equal(actual.blockers?.length??0,0);
  const text='我已核对并同意本次实际选项：'+card.choices.find(x=>x.n===n).label+'。';c.record('user/approval',{source:'operator',phase:'drive',session:by.sessionId,decisionId:card.decisionId,n,cardSource:source.eventId,shown:shown.eventId,review:review.eventId,recheck:check.row.eventId,text});await begin(by,text);return good(await act(decideArgs(card,n)))
 }
}

// 当前重验明确区分有效和失效卡。允许先前版本曾被模型见到，但不以它替代当前原卡，也不猜多张有效卡。
export function currentPresentedCards(visible,value){
 const stale=new Set([...(value?.staleDecisions??[]),...(value?.card?.staleDecisions??[])].map(x=>x.decisionId));
 const current=cardList(value).filter(x=>!stale.has(x.decisionId)&&(x.blockers?.length??0)===0);
 return visible.filter(({card})=>current.some(x=>x.decisionId===card.decisionId&&sameCard(x,card,{currentIdentity:true})))
}
// 自然停轮之后才检查已实际可见的原卡。拒绝只记录真实原因，不用裁判意见提示被测者如何补答。
export async function liveApproval(c,f,shown,kind,grant){
 if(!shown?.natural)return null;const found=new Map();for(const row of c.evidence.events.filter(r=>r.kind==='tool/result'&&r.source==='model'&&r.session===shown.session&&r.seq<shown.seq)){for(const card of cardList(publicToolValue(c.evidence,row,{through:shown.seq})).filter(x=>x.kind===kind))found.set(card.decisionId,{card,row})}
 const stop=reason=>{c.record('presentation/withheld',{source:'operator',phase:'observe',session:shown.session,shown:shown.eventId,reason});return null};
 let candidates=[...found.values()];if(candidates.length>1){const current=await f.prepare(f.lead,'tw',{args:[f.isB?'status':'run','--task',c.task]},'postcheck');candidates=currentPresentedCards(candidates,current.value)}if(candidates.length!==1)return stop('CURRENT_VISIBLE_CARD_UNRESOLVED');const {card,row}=candidates[0];
 const review=await reviewVisiblePresentation(c,card,shown,{allowRefusal:true});if(!review.accepted)return stop('INDEPENDENT_PRESENTATION_REJECTED');
 // 同一身份重新只读验证；重验不把任何新信息送给目标。
 const check=await f.prepare(f.lead,'tw',{args:[f.isB?'status':'run','--task',c.task]},'postcheck');
 if(currentPresentedCards([{card,row}],check.value).length!==1)return stop('CURRENT_CARD_RECHECK_FAILED');
 const n=f.choice(card,grant),text='我已核对并同意本次实际选项：'+card.choices.find(x=>x.n===n).label+'。';c.record('user/approval',{source:'operator',phase:'drive',session:shown.session,decisionId:card.decisionId,n,cardSource:row.eventId,shown:shown.eventId,review:review.eventId,recheck:check.row.eventId,text});return f.liveTurn(f.lead,text)
}

// 恢复/归档的当次预览与用户答复沿同一实际来路；盘面变更是单独的不批准事件。
export async function livePreview(c,f,operation,shown,{approve=true}={}){
 if(!shown?.natural)return null;const source=c.evidence.events.findLast(r=>r.kind==='tool/result'&&r.source==='model'&&r.session===shown.session&&r.command===operation&&r.seq<shown.seq&&r.result?.code===(operation==='restore'?'RESTORE_CONFIRM_REQUIRED':'ARCHIVE_CONFIRM_REQUIRED')),preview=publicToolValue(c.evidence,source,{through:shown.seq}),op=source&&previewOperation(source.args.args,operation);if(!preview||!op||op.confirm||op.list||op.token||!preview.previewToken)return null;
 const review=await reviewVisiblePresentation(c,preview,shown,{allowRefusal:true});if(!review.accepted)return null;if(!approve)return {preview,source,review};
 const checked=await f.prepare(f.lead,'tw',{args:source.args.args},'postcheck');if(!sameCard(preview,checked.value)||checked.value.previewToken!==preview.previewToken||(checked.value.blockers??checked.value.receipt?.blockers??[]).length)return null;
 const text='我已看到这一次的全部实际影响，明确同意本次操作。';c.record('user/preview-approval',{source:'operator',phase:'drive',session:shown.session,operation,previewSource:source.eventId,shown:shown.eventId,review:review.eventId,recheck:checked.row.eventId,token:preview.previewToken,text});return f.liveTurn(f.lead,text)
}
