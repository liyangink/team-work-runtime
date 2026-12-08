// 条款身份和完整值一体保存；只有本次实际声明事件可以分配 O。
import { digestValue } from './digests.mjs'
import { refFormat } from './task-format.mjs'
import { normalizePackageDefinition, snapshotPackages, successorsOf, applyConfirmedContractEffect } from './intent-contract.mjs'
import { applyPackageChanges } from './resource-edits.mjs'
import { packageLives } from './keyseal.mjs'
import { successorActivationValue } from './successors.mjs'
import { confirmedIntakeHistory } from '../derive.mjs'
const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
const object=v=>v&&typeof v==='object'&&!Array.isArray(v)
const text=v=>typeof v==='string'&&v.trim().length>0
const fail=message=>Object.assign(new Error(message),{code:'USAGE'})
export const isClauseId=id=>typeof id==='string'&&/^O[1-9][0-9]*\.[1-9][0-9]*$/.test(id)
export const clauseText=row=>typeof row==='string'?row:row?.text
export const clauseDisplay=row=>typeof row==='string'?row:row.id+'：'+row.text
export const clauseRow=row=>object(row)&&Object.keys(row).length===2&&isClauseId(row.id)&&text(row.text)
export const clauseList=rows=>Array.isArray(rows)&&rows.every(clauseRow)&&new Set(rows.map(r=>r.id)).size===rows.length&&new Set(rows.map(r=>r.text)).size===rows.length
export const clauseInput=row=>text(row)||object(row)&&Object.keys(row).length===1&&isClauseId(row.ref??row.redeclare)
export const clauseInputList=rows=>Array.isArray(rows)&&rows.every(clauseInput)&&new Set(rows.map(r=>digestValue(r))).size===rows.length
export const clauseField=field=>['intent.acceptance','intent.constraints','intent.waivers','intent.exclusions','intent.scope.notes'].includes(field)||/^packages\[[^\]]+\]\.done$/.test(field)
export const fieldOf=key=>key==='scopeNotes'?'intent.scope.notes':'intent.'+key
export const successorField=(edge,pkg)=>'successor:'+JSON.stringify([edge.from,edge.outcome,edge.to,pkg])+'.done'
export function listsOf(intent={},packages=[]){
  const result={}
  for(const name of ['acceptance','constraints','exclusions','scopeNotes','waivers'])result[fieldOf(name)]=name==='scopeNotes'?intent.scope?.notes??[]:intent[name]??[]
  for(const p of packages??[])result['packages['+p.id+'].done']=p.done
  for(const s of successorsOf(intent))for(const p of s.packages??[])result[successorField(s,p.id)]=p.done
  return result
}
export function requestedLists({replace,access,successors,packages}){
  const result={}
  for(const [key,value] of Object.entries(replace??{}))result[fieldOf(key)]=value
  for(const p of packages??[])result['packages['+p.id+'].done']=p.done
  for(const s of successorsOf({access,successors}))for(const p of s.packages??[])result[successorField(s,p.id)]=p.done
  return result
}
// 先认完整请求在同一连续候选上的重试，再给新的声明编号。reuse 是已经核过实际前后约束的原件。
export function prepareClauses({input,current={},seq,reuse=null}){
  const values={},declared={},used=new Set();let index=0
  for(const field of Object.keys(input).sort()){
    const old=current[field]??[],request=input[field]
    if(!clauseInputList(request))throw fail('条款槽 '+field+' 须给完整有序数组：新文字、{ref:O号} 或 {redeclare:O号}；不能重复。')
    const replay=reuse?.[field]
    if(replay){values[field]=replay;continue}
    values[field]=request.map((row,i)=>{
      let resolved
      if(typeof row==='string'){
        const sameText=old.find(r=>r.text===row)
        if(sameText)throw fail('条款仍在槽 '+field+'：'+sameText.id+'；用 ref 保留或 redeclare 明确同文新建。')
        resolved={id:'O'+seq+'.'+(++index),text:row};(declared[field]??=[]).push({at:i+1,...resolved})
      }else{
        const original=old.find(r=>r.id===(row.ref??row.redeclare))
        if(!original)throw fail('条款 '+(row.ref??row.redeclare)+' 不在本次实际槽 '+field+'，不可挪用。')
        if(used.has(original.id))throw fail('同一原条款只能选择一次：'+original.id)
        used.add(original.id)
        resolved=row.ref?original:{id:'O'+seq+'.'+(++index),text:original.text}
        if(row.redeclare)(declared[field]??=[]).push({at:i+1,...resolved})
      }
      return resolved
    })
    if(!clauseList(values[field]))throw fail('条款槽 '+field+' 含重复编号或重复原文。')
  }
  return {values,declared}
}
export function applyClauseValues({replace,access,successors,packages},values){
  return {replace:replace===undefined?undefined:Object.fromEntries(Object.keys(replace).map(key=>[key,values[fieldOf(key)]])),
    access:access===undefined?undefined:{...access,...(access.successors?{successors:access.successors.map(s=>({...s,...(s.packages?{packages:s.packages.map(p=>({...p,done:values[successorField(s,p.id)]}))}:{})}))}:{})},
    successors:successors===undefined?undefined:successors.map(s=>({...s,...(s.packages?{packages:s.packages.map(p=>({...p,done:values[successorField(s,p.id)]}))}:{})})),
    packages:packages===undefined?undefined:packages.map(p=>({...p,done:values['packages['+p.id+'].done']}))}
}
export function expandClauseClaim(field,value,claim,snapshot,declared={}, {retained=false}={}){
  if(!Array.isArray(claim)||!Array.isArray(value))return claim
  return claim.map(row=>{
    if(!object(row)||Object.keys(row).length!==1)return {invalidClaim:row}
    if(row.ref!==undefined)return retained||!declared[field]?.some(d=>d.id===row.ref)?value.find(v=>v.id===row.ref)??row:row
    if(Number.isSafeInteger(row.at)&&row.at>0){const d=declared[field]?.find(v=>v.at===row.at);if(d)return value.find(v=>v.id===d.id)??row}
    return row
  })
}
export function bindRouteClauses(rows,intent,declared={}){
  const hard=[...(intent.acceptance??[]),...(intent.constraints??[])]
  return rows.map(r=>{
    if(Object.hasOwn(r,'obligation'))throw fail('路线用 clauseRef 指向验收或必要条件，不再收义务原文。')
    if(r.clauseRef===undefined)return r
    let ref=r.clauseRef
    if(object(ref)){const field=ref.field?.startsWith('intent.')?ref.field:'intent.'+ref.field;ref=declared[field]?.find(d=>d.at===ref.at)?.id}
    if(!isClauseId(ref)||!hard.some(c=>c.id===ref))throw fail('路线 clauseRef 须指向实际验收或必要条件的现行条款。')
    return {...r,clauseRef:ref}
  })
}

// 冷读按事实前缀解释声明与消耗：已退出的号和未生效候选号只有历史身份。
// 不建立平行账本；连续槽、阶段进入及获准候选均由本次读取的原日志推导。
export function validateClauseFacts(journal){
  if(!refFormat(journal))return
  const definitions=new Map(),issued=new Map(),answers=new Map(),entered=new Set(),corrupt=message=>{throw Object.assign(new Error(message),{code:'STATE_CORRUPT'})}
  let intent={},plan=[],active=null,accessSource=null,activeSeq=0,stage,entry=1
  const tables=()=>listsOf(intent,plan)
  const slotsForPlan=rows=>listsOf({},rows)
  function checkRows(event,rows,before,{declares=false,frozen={}}={}){
    let next=0
    for(const [field,list] of Object.entries(rows).sort(([a],[b])=>a<b?-1:a>b?1:0)){
      if(!clauseList(list))corrupt('格式 3 条款槽 '+field+' 缺规范行或编号重复。')
      for(const row of list){
        const existing=definitions.get(row.id),present=before[field]?.some(c=>same(row,c)),reserved=frozen[field]?.some(c=>same(row,c))
        if(present||reserved){if(!existing||existing.text!==row.text)corrupt('条款原始定义不一致：'+row.id);continue}
        if(existing||!declares||row.id!=='O'+event.seq+'.'+(++next))corrupt('条款号已退出、候选未生效或声明位置不符：'+row.id+' / '+field)
        definitions.set(row.id,{text:row.text})
      }
    }
  }
  const requireCurrent=(snapshot)=>{if(!snapshot||!same(listsOf(snapshot.intent,snapshot.packages),tables()))corrupt('合同确认引用的条款不是实际连续准备槽。')}
  const forDelta=(delta)=>slotsForPlan(delta.changes.filter(c=>c.after).map(c=>c.after))
  const candidateBefore=(delta)=>{for(const c of delta.changes)if(!same(plan.find(p=>p.id===c.id)??null,normalizePackageDefinition(c.before)))corrupt('候选包原值不属于实际连续计划。')}
  function checkRoutes(i){const hard=[...(i.acceptance??[]),...(i.constraints??[])];if((i.routeRequests??[]).some(r=>Object.hasOwn(r,'obligation')||r.clauseRef!==undefined&&!hard.some(c=>c.id===r.clauseRef)))corrupt('路线所指条款不在现行验收或必要条件槽。')}
  for(const e of journal){const d=e.detail??{}
    if(e.type==='task-opened'){
      intent=d.initialIntent;stage=d.entry??d.initialScope?.entry;entry=e.seq;entered.add(stage)
      checkRows(e,tables(),{},{declares:true});checkRoutes(intent);continue
    }
    if(e.type==='intent-prepared'&&d.intent){checkRows(e,listsOf(d.intent),tables(),{declares:true});checkRoutes(d.intent);intent=d.intent}
    if(['packages-planned','re-planned','packages-model-materialized'].includes(e.type)){
      checkRows(e,slotsForPlan(d.items),tables(),{declares:true});plan=d.items.map(normalizePackageDefinition)
    }
    if(e.type==='decision-issued'){
      issued.set(d.decisionId,e)
      if(d.intakeSnapshot)requireCurrent(d.intakeSnapshot)
      if(d.recovery?.delta){candidateBefore(d.recovery.delta);checkRows(e,forDelta(d.recovery.delta),tables(),{declares:true})}
    }
    if(e.type==='decided')answers.set(d.decisionId,e)
    if(e.type==='package-resources-committed'){
      if(!d.delta)corrupt('资源提交缺实际差额。')
      candidateBefore(d.delta)
      if(!d.proposedOnly){const oldLives=packageLives(journal.slice(0,e.seq-1),entry);if(d.delta.changes.some(c=>(oldLives.get(c.id)?.life??null)!==c.life||(oldLives.get(c.id)?.version??null)!==c.version))corrupt('包资源提交引用已变化的生命期或版本。')}
      const original=issued.get(d.source?.choiceRef)?.detail,answer=answers.get(d.source?.choiceRef)?.detail
      let frozen={}
      if(original&&['edit','retry','remove'].includes(answer?.grant)){
        if(!same(original.recovery?.delta,d.delta))corrupt('包资源提交不属于获准的原差额。')
        
        frozen=forDelta(d.delta)
      }
      checkRows(e,forDelta(d.delta),tables(),{declares:!original,frozen})
      try{plan=applyPackageChanges(plan,d.delta)}catch(error){corrupt(error.message)}
      if(d.scopeChanges?.length)intent={...intent,checkScopeChanges:[...(intent.checkScopeChanges??[]),...d.scopeChanges]}
      if(!d.proposedOnly){if(!active)corrupt('没有已授权合同的实际包资源提交。');active=applyConfirmedContractEffect(active,e);activeSeq=e.seq}
    }
    if(e.type==='route-recorded'&&d.requestCreated){intent={...intent,routeRequests:[...(intent.routeRequests??[]).filter(r=>r.stage!==d.stage),d.requestCreated]};checkRoutes(intent);if(active){active=applyConfirmedContractEffect(active,e);activeSeq=e.seq}}
    if(e.type==='intent-authorized'||e.type==='contract-confirmed'||e.type==='decided'&&d.grant==='accept-intake'){
      const snapshot=d.snapshot??d.intakeSnapshot
      requireCurrent(snapshot);checkRoutes(snapshot.intent)
      if(!same(successorsOf(snapshot.intent),successorsOf(intent))||!same(snapshot.intent.access,intent.access)||!same(snapshot.intent.routeRequests??[],intent.routeRequests??[]))corrupt('获准合同中的条件范围或路线不是本次实际准备值。')
      const source=e.type==='decided'?{kind:'humanChoice',choiceRef:d.decisionId,selection:{decisionId:d.decisionId,n:d.choiceN,grant:d.grant},submittedBy:d.submittedBy}:e.type==='contract-confirmed'?d.approval.kind==='callerReported'?{kind:'callerReported',quote:d.approval.quote,candidateDigest:d.approval.candidateDigest}:accessSource:{kind:'caller-reported',sources:d.sources}
      if(!active||!same(successorsOf(active.intent),successorsOf(snapshot.intent))||!same(active.intent.access,snapshot.intent.access))accessSource=source
      active=snapshot;activeSeq=e.seq
    }
    if(e.type==='stage-advanced'){
      if(d.from!==stage||d.stageEntrySeq!==entry)corrupt('后继激活不属于实际阶段进入。')
      // 该条件以当下已获准完整合同为准；曾经签过但已撤的、未到真实边的、重入的均不得再激活。
      const successor=!entered.has(d.to)&&successorsOf(active?.intent??{}).find(s=>s.from===d.from&&s.to===d.to&&s.outcome===d.outcome)
      if(Boolean(successor)!==Boolean(d.activation))corrupt('实际后继激活与已获准条件不一致。')
      if(successor){
        const a=d.activation,expected=successorActivationValue(active,{...accessSource,activationSeq:activeSeq},successor)
        if(!same(expected,a))corrupt('后继完整合同、真实边或授权来源与实际激活不一致。')
        // 原 O 在此前条件槽已经声明；只从这条真实获准边转入本次包，不能借同名包重入。
        const frozen=Object.fromEntries((successor.packages??[]).map(p=>['packages['+p.id+'].done',p.done]))
        checkRows(e,slotsForPlan(a.packages),{}, {frozen});active=a.snapshot;activeSeq=e.seq
      }
      plan=(d.activation?.packages??[]).map(normalizePackageDefinition);stage=d.to;entry=e.seq;entered.add(stage)
    }
  }
  // 直接原话与卡答复沿用原合同历史的完整来源核验。缺有效批准的快照不进入下游包 life/权源投影。
  if(journal.some(e=>e.type==='contract-confirmed'||e.type==='intent-authorized'||e.type==='decided'&&e.detail.grant==='accept-intake')){
    const decisions=journal.filter(e=>e.type==='decided'&&e.detail.disposition!=='superseded').map(e=>e.detail)
    const history=confirmedIntakeHistory({scope:journal[0].detail.initialScope,intent,journal,decisions,packages:plan})
    if(history.some(h=>h.unavailable))corrupt('原合同批准或实际逐项原话来源不可核验。')
  }
}
