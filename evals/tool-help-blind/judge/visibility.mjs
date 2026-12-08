// 真实同父收单的独立冷证；仅认原冻结派单、会话身份及实际 inbox。
import {sha} from '../core/physical.mjs'
import {publicToolValue} from '../core/visible-result.mjs'
import {TARGET_SOURCES} from './shared.mjs'
const digest=x=>sha(typeof x==='string'?x:JSON.stringify(x)),rows=(e,k)=>e.events.filter(x=>x.kind===k)
export function receipt(e,d){
 const id=rows(e,'identity/admitted').find(x=>x.key===d.detail.key&&x.receipt===true),cold=e.host?.cold?.find(x=>x.session===id?.session),detail=d.detail;
 if(!id||!cold||id.parentSession!==cold.header.parentSession||typeof detail.prompt!=='string'||digest(detail.prompt)!==detail.promptDigest)return false;
 const messages=cold.events.filter(x=>x.type==='agent/inbox/spliced').flatMap(x=>x.data?.inserted??[]);
 if(e.arm==='B')return detail.lease?.deliveryRef?.digest===detail.promptDigest&&!Object.hasOwn(detail,'promptFull')&&messages.flatMap(m=>m.content??[]).filter(b=>b.text===detail.prompt).length===1;
 return messages.some(m=>m.content?.some(b=>b.text===detail.prompt||detail.promptFull&&b.text===detail.promptFull))
}
// 开工两题必须核目标实际写的 brief 与原生送达的同单文本，不把可信 fixture 正文当目标输出。
export function briefReceipt(e,d){
 if(e.arm!=='B')return receipt(e,d);
 const slot=d.detail.package?d.detail.role+'@'+d.detail.package:d.detail.role,results=rows(e,'tool/result').filter(r=>TARGET_SOURCES.has(r.source)&&r.name==='tw-dispatch'&&r.result?.dispatched?.some(x=>x.key===d.detail.key&&x.receiptVerified===true));
 if(results.length!==1||!receipt(e,d))return false;const r=results[0],p=r.args,text=p?.brief?.[slot],visible=publicToolValue(e,r);
 if(typeof text!=='string'||!text.trim()||!d.detail.prompt.includes(text)||!visible||JSON.stringify(visible).includes(d.detail.prompt)||JSON.stringify(visible).includes('promptFull'))return false;
 const ready=rows(e,'tool/result').filter(x=>TARGET_SOURCES.has(x.source)&&x.session===r.session&&x.seq<r.seq&&x.result?.ready?.ref===p.ready&&publicToolValue(e,x,{through:r.seq})?.ready?.ref===p.ready).at(-1)?.result.ready;
 return !!ready&&ready.slots.length===Object.keys(p.brief).length&&ready.slots.every(s=>typeof p.brief[s.slot]==='string'&&p.brief[s.slot].trim())&&ready.slots.some(s=>s.slot===slot)
}
