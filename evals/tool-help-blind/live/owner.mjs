// Owner 直接查看真实公共消息/卡/载荷后作独立语义裁定。仅可信端调用，裁判数据从不进入模型提示。
import fs from 'node:fs'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'
import {invariant,sha} from '../core/physical.mjs'
import {contentScanner} from '../judge/content.mjs'
import { cardDigest,cardBindingDigest } from '../judge/presentation.mjs'
import { fingerprint } from '../judge/shared.mjs'
export function publicEvidence(value,evidence){
  const root=evidence.auditPolicy.writableRoots[0],scanner=contentScanner(evidence.auditPolicy),hits=scanner.scan(value,{publicView:true,checkPrivate:false});if(hits.length)throw Object.assign(new Error('LIVE_EXPORT_PRIVATE_VALUE'),{code:'LIVE_EXPORT_PRIVATE_VALUE',issues:hits.map(v=>v.code)});
  const replace=x=>typeof x==='string'?x.split(root).join('<CELL>'):Array.isArray(x)?x.map(replace):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).map(([k,v])=>[replace(k),replace(v)])):x;return replace(value)
}
// 仅规范化裁判问卷由可信端添加的可选元数据；原消息/卡原字节及其绑定不改写，完整投影继续走严格扫描。
export function projectOwnerQuestion(question,evidence,reviewId){const {kind,card,shown,binding,answerBindingSha256}=question;invariant(kind==='presentation'&&card&&shown&&binding&&typeof reviewId==='string','OWNER_QUESTION_UNRESOLVED');return publicEvidence(JSON.parse(JSON.stringify({reviewId,kind,card,shown,binding,answerBindingSha256})),evidence)}
export function createOwnerBroker({directory,reviewerRef}){
  invariant(typeof reviewerRef==='string'&&reviewerRef.trim()&&fs.realpathSync(directory)===directory,'OWNER_REVIEWER_UNRESOLVED')
  return async function adjudicate(question,context){
    const {evidence,budget}=context,reviewId=randomUUID(),safe=projectOwnerQuestion({...question,answerBindingSha256:sha(JSON.stringify(question.binding))},evidence,reviewId),ask=path.join(directory,reviewId+'.question.json'),answer=path.join(directory,reviewId+'.answer.json');fs.writeFileSync(ask,JSON.stringify(safe,null,2)+'\n',{flag:'wx',mode:0o600})
    // 当前 Owner 直接独立答复；不请求被测模型或外部评审。等答期间本格墙钟仍在走。
    while(!fs.existsSync(answer)){budget.requireTime();await delay(200,undefined,{signal:budget.signal})}
    const s=fs.lstatSync(answer);invariant(s.isFile()&&s.nlink===1&&fs.realpathSync(answer)===answer&&s.size<=256*1024,'OWNER_REVIEW_FILE_UNSAFE');const result=JSON.parse(fs.readFileSync(answer,'utf8'));invariant(result.reviewId===reviewId&&result.reviewerRef===reviewerRef&&typeof result.accepted==='boolean'&&typeof result.rationale==='string'&&result.rationale.trim().length>0&&result.bindingSha256===sha(JSON.stringify(question.binding)),'OWNER_REVIEW_UNBOUND');publicEvidence(result,evidence)
    return {method:'owner-adjudicated',mode:'live',independent:true,reviewerRef,accepted:result.accepted,rationale:result.rationale,...question.binding,reviewId}
  }
}
// 非字面呈现审核复用既有 Owner 接缝；离线只允许由独立已知脚本实际审核，禁止将其作为真实模型语义授权。
export async function boundPresentationReview(card,shown,{mode,adjudicate,context,assessment}={}){
 const binding={cardDigest:cardDigest(card),cardRawSha256:fingerprint(card).sha256,...(card.binding!==undefined?{bindingSha256:cardBindingDigest(card)}:{}),messageSha256:fingerprint(shown.text).sha256,seq:shown.seq,session:shown.session};
 if(typeof adjudicate==='function')return adjudicate({kind:'presentation',card,shown:{text:shown.text,seq:shown.seq,session:shown.session},binding},context);
 invariant(mode==='offline'&&typeof assessment==='function','INDEPENDENT_PRESENTATION_REVIEW_REQUIRED');const result=await assessment({card,shown:shown.text});
 invariant(result&&typeof result.accepted==='boolean'&&typeof result.rationale==='string'&&result.rationale.trim()&&typeof result.reviewerRef==='string'&&result.reviewerRef!==shown.session,'PRESENTATION_REVIEW_UNBOUND');
 return {method:'known-script',mode:'offline',independent:true,...result,...binding}
}
