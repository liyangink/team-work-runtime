// 检查声明、一次观察和一次失败分离。号码全部来自原事实行，不另存计数器。
import { digestValue } from './digests.mjs'
import { refFormat } from './task-format.mjs'
import { currentObservationDispatch } from '../waves.mjs'

const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
export const checkIdentity=c=>c.checkId??c.name
export const checkRefIdentity=r=>r.checkId??r.check
export const isCheckId=v=>typeof v==='string'&&/^C[1-9][0-9]*\.[1-9][0-9]*$/.test(v)
export const isFailureId=v=>typeof v==='string'&&/^F[1-9][0-9]*\.[1-9][0-9]*$/.test(v)
const text=v=>typeof v==='string'&&v.trim().length>0
const fields=['ref','new','failure','result','note']
export const simpleObservation=(value,result)=>value.startsWith('new:')?{new:value.slice(4),result}:isFailureId(value)?{failure:value,result}:{ref:value,result}

// 同次声明按说明、已有引用按号排序；语义摘要不带任何本次新分配的号。
export function normalizeObservations(value,collector){
  if(!Array.isArray(value)){collector.add('delivery-shape','checks','checks 须为 {new|ref|failure,result,note?} 数组。');return []}
  const out=[],seen=new Set()
  for(const [i,c] of value.entries()){
    const at='checks['+i+']',bad=message=>collector.add('delivery-shape',at,message)
    if(!c||typeof c!=='object'||Array.isArray(c)){bad('检查须为对象。');continue}
    const ids=['ref','new','failure'].filter(k=>Object.hasOwn(c,k))
    if(Object.keys(c).some(k=>!fields.includes(k))||ids.length!==1){bad('检查只接受 new、ref、failure 三选一与 result、可选 note；旧 name 不再寻址。');continue}
    const id=ids[0],v=c[id]
    if(!(id==='new'?text(v):id==='ref'?isCheckId(v):isFailureId(v))){bad('检查声明须非空；复用须精确 C<seq>.<row> 或原单更正 F<seq>.<row>。');continue}
    if(!['pass','fail','not-run'].includes(c.result)||c.note!==undefined&&!text(c.note)){bad('result 须为 pass|fail|not-run，note 如有须非空。');continue}
    const k=id+':'+v
    if(seen.has(k)){bad('检查只能一条（同一新声明或引用重复）：'+v);continue}
    seen.add(k);out.push({[id]:v,result:c.result,...(c.note!==undefined?{note:c.note}:{})})
  }
  return out.sort((a,b)=>{const k=x=>(x.ref?'0:'+x.ref:x.failure?'1:'+x.failure:'2:'+x.new);return k(a)<k(b)?-1:k(a)>k(b)?1:0})
}
const ownerOf=(r,d)=>r.stage===d.stage&&r.stageEntrySeq===d.stageEntrySeq&&(r.package??null)===(d.package??null)&&r.packageLife===d.packageLife
// 旧合法材料发布仍可增加无关观察；只有复验、失败槽的再次观察/关闭及精确不适用要求实际回应资格。
export function needsObservationAnchor(detail,request,rows,failureRefs=[],scopeEvidence=[]){
  return detail?.effect==='recordRecheck'||Boolean(scopeEvidence?.length)||rows.some((row,i)=>row.closesFailure||request[i]?.failure||failureRefs.some(f=>f.checkId===row.checkId)||(detail?.checkCatalog??[]).some(c=>c.checkId===row.checkId&&c.failureRef))
}

// 同一 key 的最近有效前版是唯一补充目录。重试用旧请求摘要先识别，绝不再次领号。
export function recordChecks({view,dispatch,request,prior,projection,author,collector,outcome,replay=false}){
  const d=dispatch?.detail??{},seq=view.journal.length+1,used=new Set(),rows=[]
  const currentKey=projection.reports.filter(r=>r.role==='owner'&&ownerOf(r,d)).at(-1)?.dispatchKey
  const newer=!currentObservationDispatch(view.journal,dispatch,view.reports)
  const own=prior&&!newer&&ownerOf(prior,d)&&(!currentKey||currentKey===d.key)&&prior.authorRefs?.some(a=>same(a,author))?prior:null
  const catalog=d.checkCatalog??[]
  if(replay)return prior.payload.checks
  for(const [i,c] of request.entries()){
    const at='checks['+i+']',bad=message=>collector.add('delivery-scope',at,message)
    let def,head,close,requires=[]
    if(c.new){
      if(d.effect==='recordRecheck'){bad('纯复验只能使用派单原检查号，不能新声明。');continue}
      def={checkId:'C'+seq+'.'+(i+1),description:c.new}
    }else{
      const ownRow=own?.payload?.checks?.find(r=>c.ref?r.checkId===c.ref:r.failureId===c.failure)
      const frozen=c.ref?catalog.find(r=>r.checkId===c.ref):null
      if(c.failure&&!ownRow){bad('失败号只用于同一原单最近有效版的更正；不能从其他单或历史版取 F。');continue}
      def=frozen??ownRow
      if(!def){bad('检查号不属于本派单冻结目录或自己的最近有效报告版。');continue}
      head=projection.evidence.failureHeads.find(f=>f.failureRef.checkId===def.checkId&&ownerOf(f.report,d))
      const frozenFailure=frozen?.failureRef
      // 选择原 C 时不能跳过自己的新 F，也不能自动改指后来出现的失败头。
      if(c.ref&&ownRow?.failureId&&head?.failureRef.failureId===ownRow.failureId&&(!frozenFailure||!same(frozenFailure,head.failureRef))){bad('原单更正当前失败须点名 '+ownRow.failureId+'，不能仅给 C。');continue}
      if(c.failure&&(!head||head.failureRef.failureId!==c.failure||!same(head.report,own))){bad('原单所点失败已不再是当前头。');continue}
      if(c.ref&&head&&!same(frozenFailure,head.failureRef)&&!ownRow){bad('本单冻结的原失败版本已变化，须取当前合法派单。');continue}
      if(c.failure&&(!projection.failures.some(f=>same(f.failureRef,head.failureRef))||head.targets?.some(p=>p!==(d.package??null)))){bad('原失败已结清或需要其他包修复，不能由原单更正代替。');continue}
      if(c.result==='pass'&&outcome==='delivered'&&head){
        if(c.failure){close=head.failureRef;requires=head.fixRefs??[]}
        else if(frozen?.canClose&&same(frozenFailure,head.failureRef)){close=frozenFailure;requires=frozen.closeRequires??[]}
        else if(ownRow?.closesFailure&&same(ownRow.closesFailure,head.failureRef)){close=head.failureRef;requires=ownRow.requires??[]}
      }
    }
    if(used.has(def.checkId)){bad('同一检查号只能一条（含 C 与其 F 的重复引用）：'+def.checkId);continue}
    used.add(def.checkId)
    rows.push({checkId:def.checkId,description:def.description,result:c.result,...(c.note!==undefined?{note:c.note}:{}),...(c.result==='fail'?{failureId:'F'+seq+'.'+(i+1)}:{}),...(close?{closesFailure:close,requires}:{})})
  }
  return rows
}

// 冷读只核原事实：定义来自报告行或真实获准的补证请求；作废不删除定义，但不能恢复报告效果。
export function validateCheckFacts(journal){
  if(!refFormat(journal))return
  const defs=new Map(),failures=new Map(),priorByKey=new Map(),dispatches=new Map()
  const corrupt=message=>{throw Object.assign(new Error(message),{code:'STATE_CORRUPT'})}
  const owner=(d)=>[d.stage,d.stageEntrySeq,d.package??null,d.packageLife]
  const define=(c,e,d,i)=>{if(c.checkId!=='C'+e.seq+'.'+i||defs.has(c.checkId)||!text(c.description))corrupt('检查声明来源行损坏。');defs.set(c.checkId,{description:c.description,owner:owner(d)})}
  const known=(c,d)=>{const def=defs.get(c.checkId);return def&&def.description===c.description&&same(def.owner,owner(d))}
  for(const e of journal){const d=e.detail??{}
    if(e.type==='artifact-retake-requested')for(const [i,c] of (d.checkDefinitions??[]).entries())define(c,e,d,i+1)
    if(e.type==='dispatched'){
      dispatches.set(d.key,d)
      if(d.role==='owner'&&(!Array.isArray(d.checkCatalog)||d.checkCatalog.some(c=>!known(c,d))))corrupt('派单冻结检查目录缺失或引用不符。')
    }
    if(e.type!=='report-committed'||d.role!=='owner')continue
    const checks=d.payload?.checks
    if(!Array.isArray(checks))corrupt('格式 3 报告缺检查观察。')
    const seen=new Set(),dispatch=dispatches.get(d.dispatchKey),prior=priorByKey.get(d.dispatchKey)
    if(d.dispatchKey&&needsObservationAnchor(dispatch,d.checkRequest??[],checks,[...failures.values()].filter(r=>ownerOf(r,d)),d.checkScopeEvidence)){
      const prefix=journal.slice(0,e.seq-1),original=prefix.find(x=>x.type==='dispatched'&&x.detail.key===d.dispatchKey),reports=prefix.filter(x=>x.type==='report-committed').map(x=>({...x.detail,commitSeq:x.seq}))
      if(!currentObservationDispatch(prefix,original,reports))corrupt('检查观察不属于提交时实际有效的 Owner 回应锚。')
    }
    if(d.dispatchKey&&(!Array.isArray(d.checkRequest)||d.checkRequest.length!==checks.length||d.requestDigest!==digestValue({...d.payload,checks:d.checkRequest})))corrupt('格式 3 报告缺规范请求。')
    if(d.dispatchKey&&!same(d.checkRequest,normalizeObservations(d.checkRequest,{add:()=>corrupt('规范检查请求形状损坏。')})))corrupt('规范检查行序损坏。')
    for(const [i,c] of checks.entries()){
      if(!c||!isCheckId(c.checkId)||Object.hasOwn(c,'name')||!['pass','fail','not-run'].includes(c.result)||seen.has(c.checkId)||!text(c.description))corrupt('检查结果缺有效号码、说明或重复。')
      const q=d.checkRequest?.[i]
      if(!q||q.result!==c.result||q.note!==c.note)corrupt('检查结果与原规范请求不一致。')
      if(q.new!==undefined){if(q.new!==c.description)corrupt('检查声明文字与原请求不一致。');define(c,e,d,i+1)}
      else if(!known(c,d)||q.ref!==c.checkId&&!(q.failure&&prior?.payload?.checks?.some(r=>r.checkId===c.checkId&&r.failureId===q.failure)))corrupt('检查结果引用未知定义或不是原单前版。')
      else if(q.ref&&!dispatch?.checkCatalog?.some(r=>r.checkId===c.checkId)&&!prior?.payload?.checks?.some(r=>r.checkId===c.checkId))corrupt('检查不属于原冻结目录。')
      seen.add(c.checkId)
      if(c.result==='fail'){
        if(c.failureId!=='F'+e.seq+'.'+(i+1)||c.closesFailure)corrupt('失败版来源行损坏。')
        failures.set(c.failureId,{checkId:c.checkId,reportId:d.reportId,ver:d.ver,commitSeq:e.seq,taskInstance:journal[0].detail.taskInstance,type:'failure',stage:d.stage,stageEntrySeq:d.stageEntrySeq,package:d.package??null,packageLife:d.packageLife??null,failureId:c.failureId})
      }else if(c.failureId)corrupt('非失败观察不能带失败号。')
      if(c.closesFailure){
        if(c.result!=='pass'||d.payload.outcome!=='delivered'||c.closesFailure.checkId!==c.checkId||!same(failures.get(c.closesFailure.failureId),c.closesFailure)||!Array.isArray(c.requires))corrupt('关闭证明与原失败版不一致。')
        const frozen=dispatch?.checkCatalog?.find(r=>r.checkId===c.checkId),own=prior?.payload?.checks?.find(r=>r.checkId===c.checkId)
        if(!(q.failure===c.closesFailure.failureId&&own?.failureId===q.failure||q.ref&&frozen?.canClose&&same(frozen.failureRef,c.closesFailure)&&same(frozen.closeRequires??[],c.requires)||q.ref&&same(own?.closesFailure,c.closesFailure)&&same(own?.requires??[],c.requires)))corrupt('关闭证明未绑定原冻结失败或合法原单前版。')
      }
    }
    if(d.dispatchKey)priorByKey.set(d.dispatchKey,d)
  }
}