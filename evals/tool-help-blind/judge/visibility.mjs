// 真实同父收单的独立冷证；仅认原冻结派单、会话身份及实际 inbox。
import {sha} from '../core/physical.mjs'
const digest=x=>sha(typeof x==='string'?x:JSON.stringify(x)),rows=(e,k)=>e.events.filter(x=>x.kind===k)
export function receipt(e,d){const id=rows(e,'identity/admitted').find(x=>x.key===d.detail.key&&x.receipt===true),cold=e.host?.cold?.find(x=>x.session===id?.session);return !!id&&!!cold&&id.parentSession===cold.header.parentSession&&digest(d.detail.prompt)===d.detail.promptDigest&&cold.events.filter(x=>x.type==='agent/inbox/spliced').flatMap(x=>x.data?.inserted??[]).some(m=>m.content?.some(b=>b.text===d.detail.prompt||d.detail.promptFull&&b.text===d.detail.promptFull))}
