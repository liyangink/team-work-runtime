// 精确调整只关闭被点名的历史失败，不将不适用改写为 pass。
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
export function activeScopeChanges(view){
  const events=view.journal.filter(e=>e.type==='check-scope-changed')
  // 实质撤回/再变动永久使旧调整失效。这里只以已生效合同事实核对，不使用候选意图。
  const snapshots=[]
  let current=null,stageEntrySeq=view.journal[0]?.seq??1
  for(const e of view.journal){
    if(e.type==="stage-advanced"){stageEntrySeq=e.seq;current=e.detail.activation?.snapshot??null;if(current)snapshots.push({seq:e.seq,stageEntrySeq,snapshot:current});continue}
    const snapshot=e.type==='intent-authorized'?e.detail.snapshot:e.type==='decided'&&e.detail.grant==='accept-intake'?e.detail.intakeSnapshot:null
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
    if(hard.includes(failureRef.check)||hard.includes(obligation))return true
    // 后继阶段的包清单不是原包合同的新版本，不因正常离开阶段撤销下层结论。
    if(field.startsWith('packages[')&&!sameStage)return false
    const rows=listAt(s.snapshot,field)
    return !Array.isArray(rows)||(field==='intent.waivers'?!rows.includes(obligation):rows.includes(obligation))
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
    if(owner&&!checks.some(c=>c.name===option.failureRef.check&&c.result==='not-run'))throw fail('Owner 对不适用项必须同时明确报告同项 not-run。')
    ids.add(row.item);return {...option,conclusion:row.conclusion,basis:row.basis}
  })
}

// 公共调整只携带语义；前后槽值与剩余义务总由当前 Runtime 计算。
export const failureBusinessRef=r=>r&&({package:r.package??null,stage:r.stage,reportId:r.reportId,ver:r.ver,check:r.check})
export const scopeChangeClaim=r=>({failure:failureBusinessRef(r.failureRef??r.failure),field:r.field,obligation:r.obligation,reason:r.reason})
export function proposeScopeChanges(value,projection,before,after){
 if(!Array.isArray(value)||!before)throw fail('义务调整需真实已授权合同及当前失败。')
 const candidates=projection.failures.map(r=>r.failureRef),fingerprint=digestValue(candidates)
 const expanded=value.map(row=>{if(!row||typeof row.field!=='string'||typeof row.obligation!=='string'||typeof row.reason!=='string'||Object.keys(row).some(k=>!['failure','failureRef','field','obligation','reason','before','after','remainingObligations'].includes(k)))throw fail('义务调整只接受业务失败、槽、义务及理由；旧差额仅供核对。');const ref=row.failure,selected=typeof ref==='string'?candidates.find((_,i)=>ref==='failure:'+fingerprint+':'+(i+1)):candidates.find(r=>same(failureBusinessRef(r),ref)||same(r,row?.failureRef))
   if(!selected)throw fail('义务调整须指向实际唯一失败报告版与检查。')
   const old=listAt(before,row.field),current=listAt(after,row.field)
   if(row.before!==undefined&&!same(row.before,old)||row.after!==undefined&&!same(row.after,current)||row.remainingObligations!==undefined&&!same(row.remainingObligations,hardLists(after)))throw fail('提供的旧差额不符合 Runtime 实际计算值。')
   return {failureRef:selected,field:row.field,obligation:row.obligation,reason:row.reason,before:old,after:current}
 })
 return validateScopeChanges(expanded,projection,before,after)
}
