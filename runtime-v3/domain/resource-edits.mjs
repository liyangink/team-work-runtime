import { acceptedContractEvent } from "./decision-choice.mjs"
// 卡冻结的是实际资源的前版与完整新值；不保存一份会覆盖旁包的候选整表。
import { digestValue } from "./digests.mjs"
import { packageLives, taskInstanceOf, stageResource, resourceRef, resourcesOverlap } from "./keyseal.mjs"
import { parseWritableEntry } from "../help/contract.mjs"
import { comparableWritablePath } from "./writable.mjs"
import { normalizePackageDefinition } from "./intent-contract.mjs"
const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
const fail=(message,code='DECISION_STALE')=>Object.assign(new Error(message),{code})
const stageEntry=(v)=>v.journal.findLast(e=>e.type==='stage-advanced'||e.type==='task-opened')?.seq??1
const topology=items=>(items??[]).map(p=>({id:p.id,dependsOn:p.dependsOn??[]}))
export function packageChanges(view,next){
  const before=(view.packages??[]).map(normalizePackageDefinition),after=(next??[]).map(normalizePackageDefinition),lives=packageLives(view.journal,stageEntry(view))
  const old=new Map(before.map(p=>[p.id,p])),current=new Map(after.map(p=>[p.id,p])),changes=[]
  for(const id of new Set([...old.keys(),...current.keys()])){
    const previous=old.get(id)??null,value=current.get(id)??null
    if(!same(previous,value))changes.push({id,life:lives.get(id)?.life??null,version:lives.get(id)?.version??null,before:previous,after:value})
  }
  const oldTopology=topology(before),newTopology=topology(after)
  return {changes,...(!same(oldTopology,newTopology)?{topology:{before:oldTopology,after:newTopology}}:{})}
}
export function applyPackageChanges(items,delta){
  const rows=new Map((items??[]).map(normalizePackageDefinition).map(p=>[p.id,p]))
  if(delta.topology&&!same(topology(items),delta.topology.before))throw fail('共享成员顺序或依赖拓扑已变化。')
  for(const change of delta.changes){
    if(!same(rows.get(change.id)??null,normalizePackageDefinition(change.before)))throw fail('资源包 '+change.id+' 已变化，不能套用旧候选。')
    if(change.after===null)rows.delete(change.id);else rows.set(change.id,normalizePackageDefinition(change.after))
  }
  const order=delta.topology?delta.topology.after.map(p=>p.id):[...rows.keys()]
  if(order.length!==rows.size||new Set(order).size!==rows.size||order.some(id=>!rows.has(id)))throw fail('包拓扑与资源清单不一致。')
  return order.map(id=>rows.get(id))
}
export function checkPackageChanges(view,delta){
  const lives=packageLives(view.journal,stageEntry(view))
  for(const c of delta.changes){const l=lives.get(c.id);if((l?.life??null)!==c.life||(l?.version??null)!==c.version)throw fail('包 '+c.id+' 的生命期或版本已变化。')}
  return applyPackageChanges(view.packages,delta)
}
export function globalEpoch(view){
  let last=null,seq=1
  for(const e of view.journal){const snapshot=acceptedContractEvent(view.journal,e);if(!snapshot)continue
    const {objective,constraints,acceptance,waivers,exclusions,scope}=snapshot.intent
    const current={objective,constraints,acceptance,waivers,exclusions,scope,entry:snapshot.scope?.entry,completion:snapshot.scope?.completion}
    if(!same(last,current)){last=current;seq=e.seq}
  }
  return seq
}
const packageAddress=(view,id)=>resourceRef(taskInstanceOf(view),'package',[String(stageEntry(view)),id??'(solo)'],String(stageEntry(view)))
const baselineAddress=(view,id)=>resourceRef(taskInstanceOf(view),'baseline',[String(stageEntry(view)),id??'(solo)'],String(stageEntry(view)))
const pathAddress=(view,p)=>resourceRef(taskInstanceOf(view),comparableWritablePath(p).endsWith('/')?'tree':'file',[p],String(stageEntry(view)))
const lineage=(l)=>({life:l?.life??null,version:l?.version??null})
const baselineVersion=(r)=>r?{reportId:r.reportId,ver:r.ver??1,commitSeq:r.commitSeq,packageLife:r.packageLife??null}:null
function readBinding(view,projection,pkg,ids){
  const lives=packageLives(view.journal,stageEntry(view)),packages=[...new Set(ids)]
  return {taskInstance:taskInstanceOf(view),stageEntrySeq:stageEntry(view),globalEpoch:globalEpoch(view),packageLife:lives.get(pkg)?.life??null,packageVersion:lives.get(pkg)?.version??null,
    versions:packages.map(id=>({package:id,...lineage(lives.get(id)),baseline:baselineVersion(projection?.material.get(id)?.report)}))}
}
// 只读依赖地址包括将被换界的包及其实际直接依赖、当前完整基线；并不锁整个 DAG。
export function recoveryBinding(view,pkg,delta,blocked,projection,requires=[]){
  const ids=new Set(blocked?[pkg]:[]),reads=[],writes=blocked?[resourceRef(taskInstanceOf(view),'blocked',[blocked.reportId,String(blocked.ver??1)],String(stageEntry(view)))]:[]
  const dependencies=(id)=>view.packages?.find(p=>p.id===id)?.dependsOn??[]
  if(blocked)for(const id of dependencies(pkg))ids.add(id)
  for(const c of delta.changes){ids.add(c.id);writes.push(packageAddress(view,c.id));for(const id of [...(c.before?.dependsOn??[]),...(c.after?.dependsOn??[])])ids.add(id);for(const p of [...(c.before?.writable??[]),...(c.after?.writable??[])])writes.push(pathAddress(view,parseWritableEntry(p).path))}
  if(delta.topology){const address=resourceRef(taskInstanceOf(view),'topology',[String(stageEntry(view))],String(stageEntry(view)));reads.push(address);writes.push(address);for(const id of new Set([...delta.topology.before,...delta.topology.after].flatMap(p=>[p.id,...p.dependsOn])))ids.add(id)}
  for(const id of ids)reads.push(packageAddress(view,id),baselineAddress(view,id))
  return {...readBinding(view,projection,pkg,ids),reads,writes,requires}
}
export function refreshBinding(view,pkg,files,previous,projection,requires=[]){
  const ids=[pkg,...(view.packages?.find(p=>p.id===pkg)?.dependsOn??[])]
  return {...readBinding(view,projection,pkg,ids),reads:ids.flatMap(id=>[packageAddress(view,id),baselineAddress(view,id)]),writes:[baselineAddress(view,pkg),...[...files,...(previous?.files??[])].map(f=>pathAddress(view,f.path))],requires}
}
export function bindingCurrent(view,binding,pkg,projection){
  const target=packageLives(view.journal,stageEntry(view)).get(pkg)
  if(binding?.taskInstance!==taskInstanceOf(view)||binding.stageEntrySeq!==stageEntry(view)||binding.globalEpoch!==globalEpoch(view)||binding.packageLife!==(target?.life??null)||binding.packageVersion!==(target?.version??null)||!Array.isArray(binding.versions)||!Array.isArray(binding.requires))return false
  const lives=packageLives(view.journal,stageEntry(view))
  return binding.versions.every(row=>same(lineage(lives.get(row.package)),{life:row.life,version:row.version})&&same(baselineVersion(projection?.material.get(row.package)?.report),row.baseline))&&binding.requires.every(ref=>projection?.evidence.valid(ref))
}
export function replacementAddress(view,id){return resourceRef(taskInstanceOf(view),'gate',[String(stageEntry(view)),id],String(stageEntry(view)))}
export function withReplacement(view,binding,id){return id?{...binding,writes:[...binding.writes,replacementAddress(view,id)]}:binding}
export function cardConflict(binding,pending){
  for(const card of pending){const other=card.detail?.resourceBinding;if(!other)continue
    if(binding.writes.some(a=>[...other.reads,...other.writes].some(b=>resourcesOverlap(a,b)))||other.writes.some(a=>binding.reads.some(b=>resourcesOverlap(a,b))))return card.detail.decisionId
  }
  return null
}

// 冻结预览只把本次实际新包 life 替成占位；已有包及撤权身份保持原值。准备与冷读共用。
export function packageGrantPreviewValue(journal,entry,delta,effects){
  const lives=packageLives(journal,entry),freshLives=new Set(delta.changes.filter(c=>c.before===null&&c.after!==null).map(c=>lives.get(c.id)?.life).filter(Boolean))
  const proposedRow=row=>{
    const item=row.item,resource=item.resource,life=String(resource.life),fresh=[...freshLives].some(id=>life===entry+':'+id)
    const subjects=item.scope.subjects?.map(s=>freshLives.has(s.ownerLife)&&s.stageEntrySeq===entry?{...s,ownerLife:'new-in-this-commit'}:s)
    return {...row,item:{...item,resource:fresh?{...resource,life:entry+':new-in-this-commit'}:resource,scope:{...item.scope,...(subjects?{subjects}:{})}}}
  }
  const ordered=values=>[...values].sort((a,b)=>digestValue(a).localeCompare(digestValue(b)))
  return {add:ordered(effects.add.map(proposedRow)),remove:ordered(effects.remove),revoke:ordered(effects.revoke),revokeSeals:ordered(effects.revokeSeals)}
}
