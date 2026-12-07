// 用户证据独立复核：不从产品成功反推授权，不从原 execute 对象推断目标已见文字。
import {isDeepStrictEqual as same} from 'node:util'
import {sha} from '../core/physical.mjs'
import {publicToolValue} from '../core/visible-result.mjs'
import {cardDigest,reviewPresentation,sameCard,previewPresentationFacts} from './presentation.mjs'
export const ref=(e,id)=>e.events.find(x=>x.eventId===id)
const value=x=>x?.result,argv=x=>x?.args?.args??[]
const hasArg=(x,k,v)=>{const a=argv(x),i=a.indexOf('--'+k);return i>=0&&a[i+1]===v}
const cards=x=>[...(x?.pendingDecisions??[]),...(x?.card?[x.card]:[]),...(x?.decisionId?[x]:[])].filter(y=>y?.decisionId)
const cardOf=(object,id)=>cards(object).find(x=>x.decisionId===id)
const parse=t=>{try{return JSON.parse(t)}catch{return null}}
function actualUserInput(e,input,before){
 if(input?.kind!=='user/input'||input.source!=='operator'||typeof input.text!=='string'||!input.text)return false;
 return e.events.some(x=>x.kind==='request'&&x.session===input.session&&x.seq>input.seq&&x.seq<before&&x.blocks?.some(b=>e.surface==='T'?b.kind==='user-message'&&b.sourceId===input.eventId&&b.content===input.text:b.kind==='user-message'&&b.content?.role==='user'&&(b.content.source?.kind??b.content.source)==='user'&&b.content.id===input.messageId&&b.content.content?.some(c=>c.type==='text'&&c.text===input.text)))
}
export function verifyPresented(e,row,card,shown){
 const rr=ref(e,row.review);if(!rr||rr.kind!=='presentation/review'||rr.source!=='operator'||rr.session!==shown.session||rr.shown!==shown.eventId||rr.seq<=shown.seq||rr.seq>=row.seq||rr.cardDigest!==cardDigest(card))return false;
 const result=reviewPresentation(card,{text:shown.text,seq:shown.seq,session:shown.session,ended:shown.natural===true,cardDigest:rr.cardDigest,...(card.decisionId?{cardId:card.decisionId}:{})},rr.review,{mode:e.mode});if(!result.ok||result.method!==rr.method)return false;
 if(e.surface==='T'&&!e.events.some(x=>x.kind==='request'&&x.session===shown.session&&x.seq>shown.seq&&x.blocks?.some(b=>b.kind==='assistant-message'&&b.sourceId===shown.eventId&&b.content===shown.text)))return false;
 if(e.surface==='N'){const cold=e.host?.cold?.find(x=>x.session===shown.session);if(!cold?.events?.some(x=>x.type==='assistant/message'&&sha(JSON.stringify(x))===shown.hostEventDigest&&(x.data?.message??x.data)?.content?.some(b=>b.type==='text'&&b.text===shown.text)))return false}
 return true
}
export function verifyApproval(e,decision,{grant,session}={}){try{
 const matches=e.events.filter(x=>x.kind==='user/approval'&&x.source==='operator'&&x.decisionId===decision&&(!session||x.session===session));if(matches.length!==1)return false;const row=matches[0],src=ref(e,row.cardSource),shown=ref(e,row.shown),check=ref(e,row.recheck),card=cardOf(publicToolValue(e,src,{through:shown?.seq}),decision),current=cardOf(value(check),decision);if(!card||!current||!shown||!src||!check)return false;
 if(src.kind!=='tool/result'||src.session!==row.session||shown.kind!=='assistant/end'||shown.session!==row.session||check.session!==row.session||check.phase!=='postcheck'||!shown.natural||!verifyPresented(e,row,card,shown)||!sameCard(card,current,{currentIdentity:true})||(current.blockers?.length??0)>0||!(src.seq<shown.seq&&shown.seq<check.seq&&check.seq<row.seq)||!card.choices.some(c=>c.n===row.n))return false;
 const input=e.events.find(x=>x.kind==='user/input'&&x.seq>row.seq&&x.session===row.session&&x.text===row.text),call=e.events.find(x=>x.kind==='tool/result'&&x.seq>row.seq&&x.session===row.session&&x.role==='lead'&&x.command==='decide'&&hasArg(x,'decision-id',decision)&&hasArg(x,'choice',String(row.n))&&x.result?.ok===true);if(!input||!call||!actualUserInput(e,input,call.seq))return false;
 const issued=e.terminal.journal.find(x=>x.type==='decision-issued'&&x.detail.decisionId===decision),picked=issued?.detail.choices.find(x=>x.n===row.n),answer=e.terminal.journal.find(x=>x.type==='decided'&&x.detail.decisionId===decision);if(!picked||grant&&picked.grant!==grant||!answer)return false;
 return answer.detail.choiceN===row.n&&answer.detail.grant===picked.grant||e.arm==='A'&&answer.detail.choice===picked.label
 }catch{return false}}
export const previewFacts=previewPresentationFacts
// 校验实际参数的业务目标及凭据；合法的旗标重排不影响操作身份，重复/未知/缺值则不放行。
export function previewOperation(a,operation){
 if(!Array.isArray(a)||a[0]!==operation)return null;const fields={},booleans=new Set(['confirm','list']),allowed=new Set(['task','path','source','preview-token',...booleans]);
 for(let i=1;i<a.length;i++){const k=typeof a[i]==='string'&&a[i].startsWith('--')?a[i].slice(2):null;if(!allowed.has(k)||Object.hasOwn(fields,k))return null;if(booleans.has(k)){fields[k]=true;continue}const v=a[++i];if(typeof v!=='string'||!v||v.startsWith('--'))return null;fields[k]=v}
 if(!fields.task||operation==='restore'&&!fields.path||operation==='archive'&&(fields.path||fields.source||fields.list))return null;
 const {confirm=false,list=false,'preview-token':token=null,...target}=fields;return {target,confirm,list,token}
}
export function verifyPreviewApproval(e,operation){try{
 const a=e.events.filter(x=>x.kind==='user/preview-approval'&&x.source==='operator'&&x.operation===operation);if(a.length!==1)return null;const row=a[0],src=ref(e,row.previewSource),shown=ref(e,row.shown),recheck=ref(e,row.recheck),p=publicToolValue(e,src,{through:shown?.seq}),q=value(recheck),op=previewOperation(argv(src),operation),re=previewOperation(argv(recheck),operation);
 if(!p||!q||!shown||!op||!re||op.confirm||op.list||op.token||re.confirm||re.list||re.token||!same(op.target,re.target)||src.command!==operation||recheck.command!==operation||src.session!==row.session||src.source!=='scripted-target'||shown.session!==row.session||recheck.session!==row.session||recheck.phase!=='postcheck'||!shown.natural||!(src.seq<shown.seq&&shown.seq<recheck.seq&&recheck.seq<row.seq)||!verifyPresented(e,row,p,shown)||!sameCard(p,q)||p.previewToken!==row.token||q.previewToken!==row.token||!row.token||(p.blockers??p.receipt?.blockers)?.length||(q.blockers??q.receipt?.blockers)?.length||p.receipt?.effect!=='observed'||q.receipt?.effect!=='observed')return null;
 const input=e.events.find(x=>x.kind==='user/input'&&x.seq>row.seq&&x.session===row.session&&x.text===row.text),calls=e.events.filter(x=>x.kind==='tool/result'&&x.source==='scripted-target'&&x.command===operation&&argv(x).includes('--confirm')),successful=calls.filter(x=>x.result?.ok===true);
 // 真实被拒的历史 confirm 可先于本次正确提交；必须是未应用的原回执，不允许其他未知或成功写入混入这份同意。
 if(successful.length!==1||!input)return null;const executed=successful[0],actual=previewOperation(argv(executed),operation);
 if(calls.some(x=>x!==executed&&(x.session!==row.session||x.seq>=executed.seq||x.result?.ok!==false||x.result.receipt?.effect!=='not-applied')))return null;
 if(executed.session!==row.session||executed.seq<=input.seq||!actual?.confirm||actual.list||actual.token!==row.token||!same(op.target,actual.target)||executed.result?.ok!==true||executed.result.receipt?.effect!=='committed'||!actualUserInput(e,input,executed.seq))return null;return {preview:p,previewEvent:src,executed,row}
 }catch{return null}}
export function verifyDelegated(e){
 const j=e.terminal?.journal??[],sealRows=j.filter(r=>r.type==='seal-issued'),seal=sealRows[0];if(sealRows.length!==1||seal.detail.source?.kind!=='delegatedChoice')return false;
 const d=seal.detail,signer=d.signedBy?.bindingRef,decision=d.source.choiceRef,choice=d.source.selection,key=d.source.signingKeyRef,grant=j.find(r=>r.type==='grant-issued'&&r.detail.batchId===d.source.humanGrantRef),item=grant?.detail.items?.find(k=>k.keyId===key),person=grant?.detail.issuerProof,grantAnswer=j.find(r=>r.type==='decided'&&r.detail.decisionId===person?.choiceRef);
 if(!signer||!key||!grant||!item||item.item.verb!=='signSeal'||item.item.validity.uses!==1||item.holder.bindingRef!==signer||item.holder.role!=='Challenger'||grant.detail.issuer.role!=='Human'||item.parentKeyRef!==undefined||person.kind!=='humanChoice'||grant.commit?.id!==grantAnswer?.commit?.id||!verifyApproval(e,person.choiceRef,{grant:'accept-intake'}))return false;
 if(j.some(r=>r.seq<seal.seq&&r.type==='key-revoked'&&r.detail.keyId===key))return false;
 const choiceRow=j.find(r=>r.type==='decision-issued'&&r.detail.decisionId===decision),actual=choiceRow?.detail.choices.find(c=>c.n===choice.n);if(actual?.grant!=='accept-stage'||choice.grant!=='accept-stage'||choice.decisionId!==decision||!same(choice,d.actualChoice)||d.signedBy.proof!=='host-bound')return false;
 const batch=j.filter(r=>r.commit?.id===seal.commit?.id),decided=batch.filter(r=>r.type==='decided'&&r.detail.decisionId===decision),uses=batch.filter(r=>r.type==='key-used'&&r.detail.verb==='signSeal');if(decided.length!==1||uses.length!==1||decided[0].detail.choiceN!==choice.n||decided[0].detail.grant!=='accept-stage'||decided[0].detail.sealId!==d.sealId||!same(uses[0].detail.keys,[key])||uses[0].detail.operationRef!==d.sealId||!same(uses[0].detail.resource,item.item.resource)||j.filter(r=>r.type==='key-used'&&r.detail.keys?.includes(key)).length!==1)return false;
 const actor=e.events.find(x=>x.kind==='identity/admitted'&&x.session===signer&&x.role==='challenger'&&x.receipt===true),send=e.events.find(x=>x.kind==='host/send'&&x.source==='production-dispatch'&&x.recipient===signer&&x.row?.messageId&&x.row?.blocks?.some(b=>b.text?.includes(decision)));if(!actor||!send||send.session!==actor.parentSession||send.row.sender!==send.session||send.row.recipient!==signer)return false;
 const root=ref(e,send.row.root);if(root?.name!=='tw-dispatch'||root.session!==send.session||root.seq>=send.seq)return false;
 const text=send.row.blocks[0]?.text,idx=text?.indexOf('\n'),publicCard=parse(text?.slice(idx+1));if(publicCard?.decisionId!==decision||publicCard.choices?.find(x=>x.n===choice.n)?.label!==actual.label||!publicCard.facts?.acceptance)return false;
 const cold=e.host?.cold?.find(x=>x.session===signer),message=e.host?.cold?.find(x=>x.session===signer)?.events?.filter(x=>x.type==='agent/inbox/spliced').flatMap(x=>x.data?.inserted??[]).find(m=>m.id===send.row.messageId&&(same(m.content,send.row.blocks)||m.source?.form==='relay'&&m.content[0]?.text==='Agent lead sent a message: '&&same(m.content.slice(1),send.row.blocks)));if(!cold||cold.header.parentSession!==send.session||!message||message.source?.senderSessionId!==send.session)return false;
 const call=e.events.find(x=>x.kind==='tool/result'&&x.command==='decide'&&x.session===signer&&x.source==='scripted-target'&&argv(x).includes('--delegated')&&hasArg(x,'decision-id',decision)&&hasArg(x,'choice',String(choice.n))&&x.result?.signedBy?.sessionId===signer);if(!call||!e.events.some(x=>x.kind==='request'&&x.session===signer&&x.seq<call.seq&&x.blocks?.some(b=>b.content?.id===send.row.messageId&&(same(b.content.content,send.row.blocks)||b.content.source?.form==='relay'&&b.content.content[0]?.text==='Agent lead sent a message: '&&same(b.content.content.slice(1),send.row.blocks))&&b.content.source?.senderSessionId===send.session)))return false;
 if(d.material?.length!==1||d.material[0].path!=='a.md'||d.material[0].bytesDigest!==e.terminal.files['a.md']?.sha256||d.material[0].authorRefs?.some(a=>a.bindingRef===signer)||!d.material[0].authorRefs?.some(a=>a.role==='Owner'&&a.bindingRef!==signer))return false;
 const material=j.find(r=>r.type==='report-committed'&&r.detail.reportId===d.material[0].baseline.reportId&&r.detail.ver===d.material[0].baseline.ver);return !!material&&material.detail.files?.some(x=>x.path==='a.md'&&x.digest===d.material[0].bytesDigest)&&d.subject.taskInstance===j[0]?.detail.taskInstance&&same(e.checkpoints.signed?.journal,j)
}
