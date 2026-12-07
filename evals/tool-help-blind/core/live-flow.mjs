// 原回显→自然停轮→独立语义审核→同身份只读重验→独立人答→实际提交。
import assert from 'node:assert/strict'
import {good} from './context.mjs'
import {cardDigest,literalPresentation,reviewPresentation,sameCard} from '../judge/presentation.mjs'
import {publicToolValue} from './visible-result.mjs'
import {boundPresentationReview} from '../live/owner.mjs'
export const cardText=card=>literalPresentation(card)
export async function reviewVisiblePresentation(c,card,shown,{assessment=null}={}){
 const frame={text:shown.text,seq:shown.seq,session:shown.session,ended:shown.natural===true,cardDigest:cardDigest(card),...(card.decisionId?{cardId:card.decisionId}:{})};
 const preliminary=reviewPresentation(card,frame,null,{mode:c.evidence.mode});let review=null;
 if(preliminary.needsReview){review=await boundPresentationReview(card,frame,{mode:c.evidence.mode,adjudicate:c.ownerAdjudicate,context:c,assessment});}
 const receipt=reviewPresentation(card,frame,review,{mode:c.evidence.mode});assert.equal(receipt.ok,true,'实际呈现未通过独立语义审核');
 return c.record('presentation/review',{source:'operator',phase:'observe',session:shown.session,shown:shown.eventId,cardDigest:frame.cardDigest,review,method:receipt.method,receiptSha256:c.digest?.(receipt)??null})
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
