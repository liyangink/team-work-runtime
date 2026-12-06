import { acceptedContractEvent } from "./decision-choice.mjs"
// 精确调整只关闭被点名的历史失败，不将不适用改写为 pass。
import { clauseText, isClauseId } from "./clauses.mjs"
import { checkIdentity, checkRefIdentity, isFailureId } from "./check-observations.mjs"
import { digestValue } from "./digests.mjs"
import { applyPackageChanges } from "./resource-edits.mjs"
const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
const fail=message=>Object.assign(new Error(message),{code:'CHECK_SCOPE_INVALID',effect:'not-applied'})
function listAt(snapshot,field){
  if(['intent.acceptance','intent.constraints','intent.waivers'].includes(field))return snapshot.intent[field.split('.')[1]]??[]
  const m=field.match(/^packages\[([^\]]+)\]\.done$/);return m?snapshot.packages.find(p=>p.id===m[1])?.done??null:null
}
const hardLists=(snapshot)=>[...(snapshot.intent.acceptance??[]),...(snapshot.intent.constraints??[]),...(snapshot.packages??[]).flatMap(p=>p.done??[])]
export function validateScopeChanges(value,projection,before,after){
  if(!Array.isArray(value)||!before)throw fail('义务调整须在已授权合同中明确列出真实未结失败及实际差异。')
  if(value.some(r=>r?.failureRef?.failureId))return bindScopeChanges(value,projection,before,after,{frozen:true})
  const seen=new Set()
  return value.map(row=>{
    const {failureRef,field,obligation,reason}=row??{}
    const failure=projection.failures.find(f=>same(f.failureRef,failureRef))
    if(!failure||typeof field!=='string'||typeof obligation!=='string'||!obligation.trim()||typeof reason!=='string'||!reason.trim()||seen.has(digestValue(failureRef)))throw fail('每项调整须指向真实未结失败、确切义务槽及非空理由。')
    const packageField=field.match(/^packages\[([^\]]+)\]\.done$/)
    if(packageField&&packageField[1]!==failure.package)throw fail('包级义务只能调整实际失败观察包的对应条目；不能通过修改旁包清账。')
    const old=listAt(before,field),current=listAt(after,field)
    if(!Array.isArray(old)||!Array.isArray(current)||same(old,current)||!same(row.before,old)||!same(row.after,current))throw fail('义务调整必须与本次实际完整槽值差异一致。')
    if(field==='intent.waivers'){
      if(old.includes(obligation)||!current.includes(obligation)||hardLists(after).includes(failure.name)||hardLists(after).includes(obligation))throw fail('已有豁免、仍有效的必达条款或空泛变动不能结账；须为原非必达检查新增精确豁免。')
    }else{
      if(!old.includes(obligation)||current.includes(obligation)||hardLists(after).includes(obligation)||hardLists(after).includes(failure.name))throw fail('原确切必做条目未被合法撤回，或仍有有效上位义务。')
    }
    // 真实 Human 认领条款与失败的关联；机器核对实际槽和版本，不按名称猜自然语言。
    // 把其余仍有效的硬义务一同交原观察者和独立复核；未经逐项取证不能关闭失败。
    seen.add(digestValue(failureRef));return {failureRef,field,obligation,before:old,after:current,reason,remainingObligations:hardLists(after)}
  })
}
// F 选择真实未结版；O 选择原硬槽退出条目，newWaiver 只解释为本次实际新增位置。
export function bindScopeChanges(value,projection,before,after,{frozen=false}={}){
 if(!Array.isArray(value)||!before||!after)throw fail('义务调整需要已授权合同和完整本次差额。')
 const seen=new Set(),hard=hardLists(after),fields=['intent.acceptance','intent.constraints',...(before.packages??[]).map(p=>'packages['+p.id+'].done')]
 return value.map(row=>{
   const input=frozen?scopeChangeClaim(row):row
   if(!input||Object.keys(input).some(k=>!['failure','withdraw','newWaiver','reason'].includes(k))||!isFailureId(input.failure)||typeof input.reason!=='string'||!input.reason.trim()||seen.has(input.failure)||Number(Object.hasOwn(input,'withdraw'))+Number(Object.hasOwn(input,'newWaiver'))!==1)throw fail('调整只收唯一失败 F、withdraw:O 或 newWaiver:本次新增位置，及真实理由。')
   const failure=projection.failures.find(f=>f.failureRef.failureId===input.failure);if(!failure)throw fail('原失败版已变化或并非真实未结失败。')
   let field,obligation,old,current
   if(input.withdraw!==undefined){
     field=fields.find(f=>listAt(before,f)?.some(c=>c.id===input.withdraw))
     if(!field||!isClauseId(input.withdraw))throw fail('撤回号必须属于现行硬条款。')
     if(field.startsWith('packages[')&&field!=='packages['+failure.package+'].done')throw fail('不能从旁包条款结账。')
     old=listAt(before,field);current=listAt(after,field);obligation=old.find(c=>c.id===input.withdraw)
     if(!Array.isArray(current)||current.some(c=>c.id===obligation.id))throw fail('撤回条款必须在本次真实退出。')
   }else{
     field='intent.waivers';old=listAt(before,field);current=listAt(after,field)
     if(!Number.isSafeInteger(input.newWaiver)||input.newWaiver<1||!(obligation=current?.[input.newWaiver-1])||old.some(c=>c.id===obligation.id||c.text===obligation.text))throw fail('newWaiver 须指向本次完整 waivers 中真正新增的非必达项。')
   }
   if(hard.some(c=>clauseText(c)===failure.name||clauseText(c)===obligation.text))throw fail('原失败或被调整条款仍有同文有效硬义务；换号不能洗白。')
   seen.add(input.failure)
   const result={failureRef:failure.failureRef,field,obligation,before:old,after:current,reason:input.reason,failureDescription:failure.name,remainingObligations:hard,...(input.newWaiver!==undefined?{newWaiver:input.newWaiver}:{})}
   if(frozen&&!same(row,result))throw fail('原调整完整前后值、失败版或剩余义务已变化。')
   return result
 })
}
// 局部 newWaiver 序只在产生它的请求有效；重试必须保有原实际条款和完整相关后值。
export function scopeChangesRetained(changes,request,projection,after){
  return Array.isArray(changes)&&Array.isArray(request)&&same(changes.map(scopeChangeClaim),request)&&changes.every(c=>
    projection.evidence.failureHeads.some(f=>same(f.failureRef,c.failureRef))&&
    (after.intent.checkScopeChanges??[]).some(x=>same(x,c))&&same(listAt(after,c.field),c.after)&&same(hardLists(after),c.remainingObligations)&&
    (c.newWaiver===undefined?!listAt(after,c.field)?.some(r=>r.id===c.obligation.id):same(listAt(after,c.field)?.[c.newWaiver-1],c.obligation)))
}
export function activeScopeChanges(view){
  const events=view.journal.filter(e=>e.type==='check-scope-changed')
  // 实质撤回/再变动永久使旧调整失效。这里只以已生效合同事实核对，不使用候选意图。
  const snapshots=[]
  let current=null,stageEntrySeq=view.journal[0]?.seq??1
  for(const e of view.journal){
    if(e.type==="stage-advanced"){stageEntrySeq=e.seq;current=e.detail.activation?.snapshot??null;if(current)snapshots.push({seq:e.seq,stageEntrySeq,snapshot:current});continue}
    const snapshot=acceptedContractEvent(view.journal,e)
    if(snapshot&&!e.detail.recoveryAuthorization)current=snapshot
    else if(e.type==='package-resources-committed'&&!e.detail.proposedOnly&&current)current={...current,packages:applyPackageChanges(current.packages,e.detail.delta)}
    else continue
    snapshots.push({seq:e.seq,stageEntrySeq,snapshot:current})
  }
  // 逐项看实际义务是否重新生效；不因同槽中无关条目改序就消除已确认的精确撤回。
  return events.filter(e=>!snapshots.some(s=>{
    if(s.seq<=e.seq)return false
    const {field,obligation,failureRef}=e.detail,sameStage=s.stageEntrySeq===failureRef.stageEntrySeq
    const hard=sameStage?hardLists(s.snapshot):[...(s.snapshot.intent.acceptance??[]),...(s.snapshot.intent.constraints??[])]
    if(failureRef.failureId?hard.some(c=>clauseText(c)===e.detail.failureDescription||clauseText(c)===obligation.text):hard.includes(failureRef.check)||hard.includes(obligation))return true
    // 后继阶段的包清单不是原包合同的新版本，不因正常离开阶段撤销下层结论。
    if(field.startsWith('packages[')&&!sameStage)return false
    const rows=listAt(s.snapshot,field)
    return !Array.isArray(rows)||(field==='intent.waivers'?!rows.some(r=>same(r,obligation)):rows.some(r=>same(r,obligation)))
  }))
}
export function checkScopeRows(payload,dispatch,{owner=false,checks=[]}={}){
  const options=dispatch.detail.checkScopeOptions??[]
  if(payload===undefined){if(!options.length)return [];return []}
  if(!Array.isArray(payload))throw fail('--check-scope-evidence 必须为 [{item,conclusion:"not-applicable",basis}] 数组。')
  const ids=new Set()
  return payload.map(row=>{
    if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(k=>!['item','conclusion','basis'].includes(k))||!Number.isSafeInteger(row.item)||row.item<1||row.item>options.length||ids.has(row.item)||row.conclusion!=='not-applicable'||typeof row.basis!=='string'||!row.basis.trim())throw fail('复核证据必须对应本派单项号、not-applicable 与具体依据，不能重复或自报全局引用。')
    const option=options[row.item-1]
    if(owner&&!checks.some(c=>checkIdentity(c)===checkRefIdentity(option.failureRef)&&c.result==='not-run'))throw fail('Owner 对不适用项必须同时明确报告同项 not-run。')
    ids.add(row.item);return {...option,conclusion:row.conclusion,basis:row.basis}
  })
}

// 公共调整只携带语义；前后槽值与剩余义务总由当前 Runtime 计算。
export const failureBusinessRef=r=>r&&({package:r.package??null,stage:r.stage,reportId:r.reportId,ver:r.ver,...(r.failureId?{checkId:r.checkId,failureId:r.failureId}:{check:r.check})})
export const scopeChangeClaim=r=>r.failureRef?.failureId?{failure:r.failureRef.failureId,...(r.newWaiver!==undefined?{newWaiver:r.newWaiver}:{withdraw:r.obligation.id}),reason:r.reason}:({failure:failureBusinessRef(r.failureRef??r.failure),field:r.field,obligation:r.obligation,reason:r.reason})
export function proposeScopeChanges(value,projection,before,after){
 if(!Array.isArray(value)||!before)throw fail('义务调整需真实已授权合同及当前失败。')
 if(value.some(r=>typeof r?.failure==="string"&&isFailureId(r.failure))||projection.failures.some(r=>r.failureRef.failureId))return bindScopeChanges(value,projection,before,after)
 const candidates=projection.failures.map(r=>r.failureRef),fingerprint=digestValue(candidates)
 const expanded=value.map(row=>{if(!row||typeof row.field!=='string'||typeof row.obligation!=='string'||typeof row.reason!=='string'||Object.keys(row).some(k=>!['failure','failureRef','field','obligation','reason','before','after','remainingObligations'].includes(k)))throw fail('义务调整只接受业务失败、槽、义务及理由；旧差额仅供核对。');const ref=row.failure,selected=typeof ref==='string'?candidates.find((_,i)=>ref==='failure:'+fingerprint+':'+(i+1)):candidates.find(r=>same(failureBusinessRef(r),ref)||same(r,row?.failureRef))
   if(!selected)throw fail('义务调整须指向实际唯一失败报告版与检查。')
   const old=listAt(before,row.field),current=listAt(after,row.field)
   if(row.before!==undefined&&!same(row.before,old)||row.after!==undefined&&!same(row.after,current)||row.remainingObligations!==undefined&&!same(row.remainingObligations,hardLists(after)))throw fail('提供的旧差额不符合 Runtime 实际计算值。')
   return {failureRef:selected,field:row.field,obligation:row.obligation,reason:row.reason,before:old,after:current}
 })
 return validateScopeChanges(expanded,projection,before,after)
}