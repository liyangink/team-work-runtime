// 权限集在合同确认处展开成有限的具体地址；派单只从已存在的成员权限项缩限出实际报告钥匙。
import { randomUUID } from "node:crypto"
import { actorRef, resourceRef, stageResource, fileResource, reportResource, resourceContains, permissionItem, grantBatch, authorize, projectKeys, packageLives, taskInstanceOf, sameResource, itemScopeKey, PROTOCOL } from "./keyseal.mjs"
import { digestValue } from "./digests.mjs"
import { parseWritableEntry } from "../help/contract.mjs"
import { comparableWritablePath, normalizeProjectPath, writableIncludes, writableMatch } from "./writable.mjs"
import { routeDefinitionProblem } from "./transition.mjs"
import { contractRequirements } from "./evidence.mjs"
import { materialScope, materialBaseline, ownerScopeForDispatch } from "./owner-scope.mjs"
import { normalizeModelRef } from "../dsh-map.mjs"

const fail=(code,message)=>Object.assign(new Error(message),{code})
const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
const stage=(v)=>v.journal.findLast(e=>e.type==="stage-advanced")?.detail.to??v.scope.entry
const entry=(v)=>v.journal.findLast(e=>e.type==="task-opened"||e.type==="stage-advanced")?.seq??1
const pkgName=(id)=>id??"(solo)"
export const DEFAULT_ACCESS=Object.freeze({presets:[{name:"stage-work"},{name:"stage-progress"}],items:[],exclude:[]})
export const human=(view)=>actorRef(taskInstanceOf(view),"Human","human","caller-reported")
export const lead=(view)=>actorRef(taskInstanceOf(view),"Lead",view.journal[0]?.detail?.creation?.leadSession??"lead","caller-reported")
const memberRole=(r)=>r[0].toUpperCase()+r.slice(1)
const reportSlot=(view,role,pkg)=>stageResource(view,"report",[role,pkgName(pkg)],role==="owner"?pkg:undefined)
const baselineSlot=(view,pkg)=>stageResource(view,"baseline",[pkgName(pkg)],pkg)
const ownerSlot=(pkg)=>"owner:"+pkgName(pkg)
const decls=(view,snapshot,pkg)=>{
  const selected=snapshot.packages?.find(p=>p.id===pkg)
  const range=selected?.writable??(stage(view)===view.scope.entry?snapshot.firstWritable:snapshot.writableByStage?.[stage(view)])??[]
  return range.filter(x=>x!=="none").map(x=>{const w=parseWritableEntry(x);return {...w,path:comparableWritablePath(w.path)}})
}
function slotHolder(view,role,pkg){return role==="Lead"?lead(view):actorRef(taskInstanceOf(view),role,role==="Owner"?ownerSlot(pkg):role.toLowerCase()+":slot")}
export function normalizeAccess(spec){
  if(spec===undefined)return structuredClone(DEFAULT_ACCESS)
  if(!spec||typeof spec!=="object"||Array.isArray(spec)||Object.keys(spec).some(k=>!["presets","items","exclude","revoke","revokeSeals","successors"].includes(k)))throw fail("USAGE","--access 只接受 {presets,items,exclude,revoke,revokeSeals}。")
  const {presets=[],items=[],exclude=[],revoke=[],revokeSeals=[],successors=[]}=spec
  if([presets,items,exclude,revoke,revokeSeals,successors].some(r=>!Array.isArray(r)))throw fail("USAGE","权限集各字段均为数组。")
  for(const p of presets)if(!p||typeof p!=="object"||!['stage-work','stage-progress'].includes(p.name)||Object.keys(p).some(k=>!['name','package','uses'].includes(k))||p.uses!==undefined&&(!Number.isSafeInteger(p.uses)||p.uses<1))throw fail("USAGE","未知权限预设或次数；可用 stage-work / stage-progress，支持限定 package 和 uses。")
  for(const row of [...items,...exclude])if(!row||typeof row!=="object"||Array.isArray(row)||!['Lead','Owner','Challenger','Expert'].includes(row.holder)||typeof row.verb!=="string"||Object.keys(row).some(k=>!['holder','verb','package','role','path','kind','outcome','gate','uses','until','bindingRef','effects','fromDigest','toDigest','baselineVersion','choices','blockedRef','action','field','before','after','source','mode','sessionId','form','decisionId','subjects','purpose'].includes(k)))throw fail("USAGE","权限单项须指定 holder、verb 及该动作实际地址；不接受任意选择表达式。")
  if([...revoke,...revokeSeals].some(v=>typeof v!=="string"||!v.trim()))throw fail("USAGE","撤回须点名实际钥匙或封条 ID。")
  return {presets,items,exclude,revoke,revokeSeals,successors}
}
function edgesOf(view,snapshot){
  const here=stage(view),def=view.workflow.stages.find(s=>s.id===here)
  if(view.scope.completion?.mode==='through-stage'&&view.scope.completion.stage===here||(view.workflow.terminalStages??[]).includes(here))return ['complete']
  const problem=routeDefinitionProblem(def.route)
  if(problem)throw fail('WORKFLOW_EDGE_INVALID',problem)
  const r=snapshot.intent.routeRequests?.find(x=>x.stage===here)
  return def.route?(r?r.values.map(v=>def.route.onExplicit[v]):[def.route.defaultOutcome]):['pass']
}
function permissionDrafts(view,snapshot){
  const ids=snapshot.packages?.length?snapshot.packages.map(p=>p.id):[null]
  const candidates=[]
  for(const pkg of ids){
    candidates.push({holder:"Lead",verb:"dispatch",package:pkg},{holder:"Owner",verb:"submit",package:pkg},{holder:"Owner",verb:"publishVersion",package:pkg},...['mapAgent','abort','retire'].map(verb=>({holder:"Lead",verb,package:pkg,role:"owner"})))
    for(const w of decls(view,snapshot,pkg))for(const verb of ['register','unlist'])candidates.push({holder:'Owner',verb,package:pkg,path:w.path,kind:w.artifactKind})
  }
  for(const role of ["challenger","expert"])candidates.push({holder:"Lead",verb:"arrangeReview",role},{holder:memberRole(role),verb:"submit",role},...["mapAgent","abort","retire"].map(verb=>({holder:"Lead",verb,role})))
  for(const outcome of new Set(edgesOf(view,snapshot)))candidates.push({holder:'Lead',verb:'advance',outcome})
  return candidates
}
const selector=(row)=>{const {uses,until,bindingRef,...rest}=row;return typeof rest.path==='string'?{...rest,path:comparableWritablePath(rest.path)}:rest}
// 委派冻结实际合同的物理标的上界；包生命期和阶段实例由 Runtime 填写。
function signingBounds(view,snapshot,gate,requested){
  const lives=packageLives(view.journal,entry(view),true),ids=snapshot.packages?.length?snapshot.packages.map(p=>p.id):[null]
  const bounds=ids.flatMap(pkg=>decls(view,snapshot,pkg).map(w=>({path:w.path,kind:w.artifactKind,package:pkg,ownerLife:lives.get(pkg)?.life??null,stageEntrySeq:entry(view)})))
  const kind=view.workflow.gates?.find(g=>g.gateId===gate)?.artifactKind
  if(kind)for(const r of view.reports??[])if(r.stageEntrySeq!==entry(view)&&r.effect==='publishMaterial'&&r.payload?.outcome==='delivered')for(const f of r.files??[])if(f.kind===kind)bounds.push({path:f.path,kind:f.kind,package:r.package??null,ownerLife:r.packageLife,stageEntrySeq:r.stageEntrySeq})
  if(requested===undefined)return bounds
  if(!Array.isArray(requested)||!requested.length)throw fail('AUTH_ITEM_INVALID','签封标的必须给出具体路径、kind 与包。')
  return requested.map(row=>{
    const path=normalizeProjectPath(row?.path,{allowDirectory:true})
    const allowed=path!==null&&bounds.find(b=>b.kind===row.kind&&b.package===(row.package??null)&&(row.stageEntrySeq===undefined||row.stageEntrySeq===b.stageEntrySeq)&&writableMatch([b],path))
    if(!allowed)throw fail('AUTH_ITEM_INVALID','签封标的超出当前实际合同。')
    return {...allowed,path}
  })
}
export function signingScope(claims){return {purpose:claims.purpose,subjects:claims.material.map(m=>({path:m.path,kind:m.kind,package:m.package??null,ownerLife:m.ownerLife??null,stageEntrySeq:m.stageEntrySeq}))}}
function specificRow(view,snapshot,draft){
  const {holder,verb,package:pkg=null,role,kind,path:declaredPath,outcome,gate,bindingRef,uses=null,until='resource-end',effects,fromDigest,toDigest,baselineVersion,choices,blockedRef,action,field,before,after,source,mode,sessionId,form,decisionId,subjects,purpose}=draft
  const path=typeof declaredPath==='string'?comparableWritablePath(declaredPath):declaredPath
  const ids=snapshot.packages?.length?snapshot.packages.map(p=>p.id):[null]
  let resource
  if(verb==='dispatch'&&holder==='Lead'&&ids.includes(pkg))resource=stageResource(view,'package',[pkgName(pkg)],pkg)
  else if(verb==='arrangeReview'&&holder==='Lead'&&['challenger','expert'].includes(role))resource=reportSlot(view,role,null)
  else if(verb==='submit'&&holder==='Owner'&&ids.includes(pkg))resource=reportSlot(view,'owner',pkg)
  else if(verb==='submit'&&['Challenger','Expert'].includes(holder)&&role===holder.toLowerCase())resource=reportSlot(view,role,null)
  else if(verb==='publishVersion'&&['Owner','Lead'].includes(holder)&&ids.includes(pkg))resource=baselineSlot(view,pkg)
  else if(['register','unlist'].includes(verb)&&['Owner','Lead'].includes(holder)&&ids.includes(pkg)&&typeof path==='string'&&typeof kind==='string'&&writableIncludes(decls(view,snapshot,pkg),[{path,artifactKind:kind}]))resource=fileResource(view,pkg,path,kind)
  else if(["mapAgent","abort","retire"].includes(verb)&&holder==="Lead"&&["owner","challenger","expert"].includes(role)&&(role!=="owner"||ids.includes(pkg)))resource=stageResource(view,"session",[role,pkgName(pkg)],role==="owner"?pkg:undefined)
  else if(verb==="recordRoute"&&holder==="Lead"&&view.workflow.stages.find(s=>s.id===stage(view))?.route?.feature)resource=stageResource(view,"route",[view.workflow.stages.find(s=>s.id===stage(view)).route.feature])
  else if(verb==='advance'&&holder==='Lead'&&edgesOf(view,snapshot).includes(outcome))resource=stageResource(view,'edge',[outcome])
  else if(verb==='refresh'&&holder==='Lead'&&ids.includes(pkg))resource=baselineSlot(view,pkg)
  else if(verb==='restore'&&holder==='Lead'&&typeof path==='string'&&!path.endsWith('/')&&typeof kind==='string'&&(ids.some(id=>writableIncludes(decls(view,snapshot,id),[{path,artifactKind:kind}]))||(view.reports??[]).some(r=>r.files?.some(f=>f.path===path&&f.kind===kind))))resource=restoreTarget(view,path,kind)
  else if(verb==='recover'&&holder==='Lead'&&ids.includes(pkg)&&typeof blockedRef==='string'&&['retry','remove'].includes(action)){
    const report=(view.reports??[]).find(r=>r.stage===stage(view)&&r.stageEntrySeq===entry(view)&&(r.package??null)===pkg&&r.payload?.outcome==='blocked'&&r.dispatchKey+'#v'+r.ver===blockedRef)
    if(!report)throw fail('AUTH_ITEM_INVALID','恢复钥匙须指向本包实际 blocked 版本。')
    resource=stageResource(view,'blocked',[report.dispatchKey,String(report.ver)],pkg)
  }
  else if(verb==='changeContract'&&holder==='Lead'&&Array.isArray(field)&&field.length&&field.every(s=>typeof s==='string'&&s.trim())&&after!==undefined)resource=stageResource(view,'contract',field)
  else if(verb==='archive'&&holder==='Lead'&&['partial','completed'].includes(form))resource=stageResource(view,'task',['archive',view.name??view.journal[0].detail.name])
  else if(verb==='releaseWriter'&&holder==='Lead'&&typeof sessionId==='string'&&sessionId)resource=resourceRef(taskInstanceOf(view),'session',['retired-writer',sessionId],'task')
  else if(verb==='signSeal'&&['Lead','Challenger','Expert'].includes(holder)&&typeof bindingRef==='string'&&bindingRef&&typeof gate==='string'&&gate&&((view.workflow.gates??[]).some(g=>g.stage===stage(view)&&g.gateId===gate)||view.scope.completion?.stage===stage(view)&&gate==='scoped-final-'+stage(view)))resource=stageResource(view,'gate',[gate])
  else throw fail('AUTH_ITEM_INVALID','权限项未指向当前实际合同内的受支持资源：'+JSON.stringify(draft))
  const scope={}
  if(verb==='advance'){
    const from=stage(view),matches=(view.workflow.edges??[]).filter(e=>e.from===from&&e.outcome===outcome)
    if(outcome==='complete')scope.edge={from,to:null,outcome}
    else {if(matches.length!==1||!view.workflow.stages.some(s=>s.id===matches[0].to))throw fail('WORKFLOW_EDGE_INVALID','权限项对应的合法边不唯一，不能冻结走边权。');scope.edge={from,to:matches[0].to,outcome}}
  }
  if(effects!==undefined){if(verb!=='register'||!Array.isArray(effects)||!effects.length||effects.some(x=>!['add','replace','keep'].includes(x)))throw fail('AUTH_ITEM_INVALID','登记值界只能列 add/replace/keep。');scope.effect=effects}
  for(const [field,value] of Object.entries({fromDigest,toDigest,baselineVersion}))if(value!==undefined){if(!['register','unlist','publishVersion','refresh','restore'].includes(verb))throw fail('AUTH_ITEM_INVALID','前后版值界只用于材料登记和基线操作。');scope[field]=value}
  if(verb==='signSeal'){if(purpose!==undefined&&purpose!=='stage-acceptance')throw fail('AUTH_ITEM_INVALID','当前签封钥匙仅用于阶段验收。');scope.purpose='stage-acceptance';scope.subjects=signingBounds(view,snapshot,gate,subjects)}
  if(verb==='restore'){scope.mode=mode??'current';if(!['current','history'].includes(scope.mode)||scope.mode==='history'&&typeof source!=='string')throw fail('AUTH_ITEM_INVALID','历史恢复授权须点名实际 reportId@ver。');if(source!==undefined)scope.source=source}
  if(verb==='recover')scope.action=action
  if(verb==='changeContract'){scope.after=after;if(before!==undefined)scope.before=before}
  if(verb==='archive')scope.form=form
  if(choices!==undefined){if(verb!=='recordRoute'||!Array.isArray(choices)||!choices.length||choices.some(v=>!['run','skip'].includes(v)))throw fail('AUTH_ITEM_INVALID','选路钥匙只能限定 run/skip。');scope.choice=choices}
  return {holder:verb==='signSeal'?actorRef(taskInstanceOf(view),holder,bindingRef):slotHolder(view,holder,pkg),item:permissionItem(verb,resource,scope,{uses,until})}
}
// 首次激活只冻结本阶段起始权限；后续实际合同变化以已生效的阶段权限为准。
const rulesOf=spec=>({presets:spec.presets,items:spec.items,exclude:spec.exclude})
export function effectiveAccessSpec(view,snapshot){
  const requested=normalizeAccess(snapshot.intent.access)
  const previous=view.journal.findLast(e=>e.type==='access-set'&&e.detail.stageEntrySeq===entry(view))?.detail
  const activation=view.journal.findLast(e=>e.type==='stage-advanced')?.detail.activation
  const rules=previous&&same(rulesOf(requested),previous.contractRules)?previous.rules:!previous&&activation?rulesOf(normalizeAccess(activation.access)):rulesOf(requested)
  return {...requested,...rules,contractRules:rulesOf(requested)}
}
export function expandAccess(view,snapshot){
  view={...view,proposedResources:true}
  const spec=effectiveAccessSpec(view,snapshot),all=permissionDrafts(view,snapshot),expanded=[]
  for(const p of spec.presets){
    const candidates=all.filter(row=>(p.name==='stage-progress'?row.verb==='advance':row.verb!=='advance')&&(p.package===undefined||row.package===p.package))
    if(!candidates.length)throw fail('AUTH_ITEM_INVALID','预设未指向实际资源。')
    for(const row of candidates)expanded.push({...row,...(p.uses!==undefined?{uses:p.uses}:{})})
  }
  for(const row of spec.items)expanded.push(row)
  const unique=new Map(),signingSlots=new Map()
  for(const row of expanded){
    if(spec.exclude.some(x=>same(selector(x),selector(row))))continue
    const past=view.journal.findLast(e=>e.type==='access-set'&&e.detail.stageEntrySeq===entry(view))?.detail
    // 已有明确委派的标的上界不自动扩大；已退出的包资源不赋权给同名新实例。
    const explicit=past?.rules?.items.some(old=>same(old,row)),frozen=row.verb==='signSeal'&&explicit?past.items.find(x=>x.item.verb==='signSeal'&&x.holder.role===row.holder&&x.holder.bindingRef===row.bindingRef&&x.item.resource.address.at(-1)===row.gate):null
    const ids=snapshot.packages?.length?snapshot.packages.map(p=>p.id):[null]
    if(explicit&&row.package!==undefined&&!ids.includes(row.package))continue
    const draft=frozen??specificRow(view,snapshot,row),identity={holder:draft.holder,verb:draft.item.verb,resource:draft.item.resource},id=digestValue({...identity,scope:draft.item.scope})
    // 已有委派按受托者及门冻结一份真实标的，继续维持该约束；不能因普通值界排重改变而使冻结来源变得不唯一。
    if(row.verb==='signSeal'){
      const slot=digestValue(identity),prior=signingSlots.get(slot)
      if(prior!==undefined&&prior!==id)throw fail('AUTH_ITEM_INVALID','同一受托者和验收门须有唯一可核验的冻结签封标的上界。')
      signingSlots.set(slot,id)
    }
    if(unique.has(id)&&!same(unique.get(id),draft))throw fail('AUTH_ITEM_INVALID','同一动作、资源及值界的授权上界冲突；请明确实际次数和期限。')
    unique.set(id,draft)
  }
  return [...unique.values()]
}
export function restoreTarget(view,path,kind){return resourceRef(taskInstanceOf(view),"file",[path,kind,"restore-target"],String(entry(view)))}
export function authorityView(view){
  const currentEntry=entry(view), currentStage=stage(view),lives=packageLives(view.journal,currentEntry)
  const resourceCurrent=(r)=>{
    if(r.taskInstance!==taskInstanceOf(view))return false
    // 恢复对象是项目文件本身，不是已移出的历史包。只允许实际选定快照的恢复适配器构建此地址。
    if(r.type==="file"&&r.life===String(currentEntry)&&r.address[2]==="restore-target")return true
    if(r.type==="session"&&r.life==="task"&&r.address[0]==="retired-writer")return true
    const parts=String(r.life).split(':');if(parts[0]!==String(currentEntry))return false
    if(parts.length===2&&!Array.from(lives.values()).some(x=>String(x.life)===parts[1]))return false
    if(['file','tree'].includes(r.type)){
      const pkg=r.address[2]==='null'?null:r.address[2]
      if(String(lives.get(pkg)?.life)!==parts[1])return false
    }else {
      if(r.type!=="task"&&r.address[0]!==currentStage)return false
      if(parts.length===2&&["package","baseline","report","session"].includes(r.type)){const at=["report","session"].includes(r.type)?2:1,id=r.address[at]==="(solo)"?null:r.address[at];if(String(lives.get(id)?.life)!==parts[1])return false}
    }
    return true
  }
  return {...view,resourceCurrent}
}
// 授权集变更的唯一效果选择器。准备卡、锁内重验及实际日志使用相同增撤集合。
export function grantEffects(view,rows,spec){
  const keys=projectKeys(authorityView(view)),previous=view.journal.findLast(e=>e.type==='access-set'&&e.detail?.stageEntrySeq===entry(view))?.detail?.items??[]
  const add=rows.filter(row=>!previous.some(old=>same(old,row))),remove=previous.filter(row=>!rows.some(current=>same(current,row)))
  const revoke=keys.filter(key=>key.state!=='revoked'&&(!key.parentKeyRef&&remove.some(r=>same(r,{holder:key.holder,item:key.item}))||spec?.revoke?.includes(key.keyId)))
    .map(({keyId,batchId,holder,item,parentKeyRef})=>({keyId,batchId,holder,item,...(parentKeyRef?{parentKeyRef}:{})}))
  for(const id of spec?.revoke??[])if(!keys.some(k=>k.keyId===id))throw fail('AUTH_ITEM_INVALID','撤权引用不属于本任务或不存在。')
  const revokeSeals=[]
  for(const id of spec?.revokeSeals??[]){if(!view.journal.some(e=>e.type==='seal-issued'&&e.detail.sealId===id))throw fail('SEAL_INVALID','撤封引用不存在。');if(!view.journal.some(e=>e.type==='seal-revoked'&&e.detail.sealId===id))revokeSeals.push(id)}
  return {previous,add,remove,revoke,revokeSeals}
}
export function grantEvents(view,rows,source,spec,effects=grantEffects(view,rows,spec)){
  const {previous,add:additions,revoke,revokeSeals}=effects
  const events=[...revoke.map(key=>({type:'key-revoked',detail:{keyId:key.keyId,source}})),...revokeSeals.map(sealId=>({type:'seal-revoked',detail:{sealId,source}}))]
  if(additions.length){
    const batch=grantBatch(view,{issuer:human(view),issuerProof:source,batchId:randomUUID(),items:additions.map(r=>({...r,keyId:randomUUID()}))})
    events.push({type:'grant-issued',detail:batch})
  }
  if(!view.journal.some(e=>e.type==="access-set"&&e.detail.stageEntrySeq===entry(view))||!same(rows,previous)||events.length||!same(view.journal.findLast(e=>e.type==='access-set'&&e.detail.stageEntrySeq===entry(view))?.detail.contractRules,spec.contractRules))events.push({type:'access-set',detail:{stageEntrySeq:entry(view),items:rows,source,rules:rulesOf(spec),contractRules:spec.contractRules}})
  return events
}
export function requireAuthorized(view,op){
  const auth=authorize(authorityView(view),op)
  if(auth.status!=='allow')throw Object.assign(fail(auth.code,auth.reason),{missingKeys:auth.missing})
  return auth
}
export function keyUseEvents(auth,operationRef){
  // 同一把钥匙在一个具体效果中只记录一个使用引用；不同操作顺序消费共享父预算。
  return auth.keyUses.map(use=>({type:'key-used',detail:{keys:use.parentChain,operationRef,verb:use.verb,resource:use.resource}}))
}
// 预检和实际派单从同一具体职责/报告槽取资源；尚未发布的材料不会在这里虚构增换移出效果。
function dispatchOperations(view,detail){
  const pkg=detail.package??null,role=detail.role,owner=role==='owner',roleName=memberRole(role)
  const target=owner?stageResource(view,'package',[pkgName(pkg)],pkg):reportSlot(view,role,null)
  return [
    {op:{kind:owner?'dispatch':'arrangeReview',actor:lead(view),target},item:{holder:'Lead',verb:owner?'dispatch':'arrangeReview',...(owner?{package:pkg}:{role})}},
    {op:{kind:'submitBlocked',actor:slotHolder(view,roleName,pkg),report:reportSlot(view,role,pkg)},item:{holder:roleName,verb:'submit',...(owner?{package:pkg}:{role})}},
  ]
}
// 定向补证的已知登记前置：保留项核精确旧摘要，点名变更只核实际已知的 add/replace 前值。
// 未来内容未知，不预扣次数、不猜 toDigest；只绑定该未来摘要的父项在此不能证明可用。
function evidencePublishOperation(view,detail){
  if(!detail.retakeFor||!detail.evidence||detail.effect!=="publishMaterial")return null
  const pkg=detail.package??null,prior=materialBaseline(view,pkg),selection=ownerScopeForDispatch(view,detail)
  if(selection.problem)return null
  const changed=detail.evidence.paths.map(path=>({path,kind:selection.writeNow.find(w=>w.path===path)?.artifactKind}))
  if(changed.some(f=>!f.kind))return null
  const files=[...(prior?.files??[]).filter(f=>!changed.some(c=>c.path===f.path)),...changed]
  const replacement=materialReplacement(view,pkg,files,prior)
  for(const f of changed){const scope=replacement.scopes[itemScopeKey('register',fileResource(view,pkg,f.path,f.kind))];delete scope.toDigest;scope.effect=(prior?.files??[]).some(old=>old.path===f.path&&old.kind===f.kind)?'replace':'add'}
  return {kind:'publishMaterial',actor:slotHolder(view,'Owner',pkg),report:reportSlot(view,'owner',pkg),...replacement}
}
function evidenceGrantSuggestions(pkg,missing){return missing.map(row=>{
  const item={holder:'Owner',verb:row.verb,package:pkg},scope=row.scope??{}
  if(['register','unlist'].includes(row.verb)){item.path=row.resource.address[0];item.kind=row.resource.address[1]}
  if(scope.effect)item.effects=[scope.effect]
  for(const k of ['fromDigest','toDigest','baselineVersion'])if(Object.hasOwn(scope,k))item[k]=scope[k]
  return item
})}
// ActionPlan 仅在真实业务动作就绪时核同一权限规则；检查门本身不依赖推进钥匙。
export function actionAuthorization(view,next,gate){
  let operations=[]
  if(['advance','complete'].includes(next.kind)&&gate?.passed&&gate.transition?.outcome){
    operations=[{op:advanceOperation(view,gate.transition,true),item:{holder:'Lead',verb:'advance',outcome:gate.transition.outcome}}]
  }else if(next.kind==='dispatch'&&['produce','respond','review','verdict'].includes(next.wave?.kind)){
    const wave=next.wave,details=wave.role==='owner'?(wave.owners??[{package:null}]).map(o=>({...o,role:'owner'})):[{role:wave.role}]
    operations=details.flatMap(d=>{const ops=dispatchOperations(view,d),publish=evidencePublishOperation(view,d);return publish?[...ops,{op:publish,evidencePackage:d.package??null}]:ops})
  }else return null
  const checks=[],missingKeys=[],suggestedItems=[]
  let simulated=view,blocked=null
  for(const {op,item,evidencePackage} of operations){
    const result=authorize(authorityView(simulated),op)
    checks.push({kind:op.kind,actor:op.actor,status:result.status,requested:result.requested??[],keyUses:result.keyUses??[]})
    if(result.status==='blocked'){blocked??=result;continue}
    if(result.status!=='allow'){
      missingKeys.push(...(result.missing??[]).map(k=>({...k,holder:op.actor.role})))
      const suggested=item?[item]:evidenceGrantSuggestions(evidencePackage,result.missing??[])
      for(const draft of suggested)if(!suggestedItems.some(x=>same(x,draft)))suggestedItems.push(draft)
    }
    // 预览同批 Lead 的实际消费；报告父项到真实收单时才消费，不在准备时预扣。
    if(result.status==='allow'&&!['submitBlocked','publishMaterial'].includes(op.kind))simulated={...simulated,journal:[...simulated.journal,...keyUseEvents(result,'action-preview').map((e,i)=>({...e,seq:simulated.journal.length+i+1}))]}
  }
  if(blocked)return {status:'blocked',code:blocked.code,reason:blocked.reason,checks,missingKeys,suggestedItems}
  return {status:missingKeys.length?'needs-confirmation':'allow',...(missingKeys.length?{code:'AUTH_KEY_REQUIRED',reason:'当前实际动作缺有效钥匙；请 Human 明确补授对应资源。'}:{}),checks,missingKeys,suggestedItems}
}
export function authorizeDispatch(view,detail){
  const pkg=detail.package??null,role=detail.role,[operation,reportPermission]=dispatchOperations(view,detail)
  const permitted=requireAuthorized(view,operation.op)
  requireAuthorized(view,reportPermission.op)
  const evidenceOperation=evidencePublishOperation(view,detail)
  if(evidenceOperation)requireAuthorized(view,evidenceOperation)
  const keys=projectKeys(authorityView(view)),sourceHolder=slotHolder(view,memberRole(role),pkg)
  const childHolder=actorRef(taskInstanceOf(view),memberRole(role),detail.key)
  const rows=[]
  const slot=reportSlot(view,role,pkg),actual={...slot,address:[...slot.address,detail.key]}
  const requested=[{verb:'submit',resource:actual,parentResource:slot}]
  if(role==='owner'&&detail.effect!=='recordRecheck'){
    requested.push({verb:'publishVersion',resource:baselineSlot(view,pkg)})
    for(const w of detail.writable??[])for(const verb of ['register','unlist'])requested.push({verb,resource:fileResource(view,pkg,w.path,w.artifactKind)})
  }
  for(const row of requested){
    // 取实际派单与每个独立父权限的交集；目录派单不能吞掉已单独授权的子文件。
    for(const parent of keys.filter(k=>!k.parentKeyRef&&k.state==='active'&&same(k.holder,sourceHolder)&&k.item.verb===row.verb)){
      const narrowed=resourceContains(parent.item.resource,row.parentResource??row.resource)?row.resource:!row.parentResource&&resourceContains(row.resource,parent.item.resource)?parent.item.resource:null
      if(!narrowed||rows.some(r=>r.parentKeyRef===parent.keyId&&sameResource(r.item.resource,narrowed)))continue
      rows.push({keyId:randomUUID(),holder:childHolder,item:{...parent.item,resource:narrowed},parentKeyRef:parent.keyId})
    }
  }
  if(role==='owner'&&detail.effect!=='recordRecheck'){
    const {baseVersion,keepCandidates}=materialScope(view,detail)
    for(const f of keepCandidates){
      const resource=fileResource(view,pkg,f.path,f.kind)
      const equalBound=(scope,field,value)=>!Object.hasOwn(scope,field)||same(scope[field],value)
      for(const parent of keys.filter(k=>!k.parentKeyRef&&k.state==='active'&&same(k.holder,sourceHolder))){
        const {verb,scope}=parent.item
        if(verb==='register'&&resourceContains(parent.item.resource,resource)&&(!scope.effect||scope.effect==='keep'||Array.isArray(scope.effect)&&scope.effect.includes('keep'))&&equalBound(scope,'fromDigest',f.digest)&&equalBound(scope,'toDigest',f.digest)&&equalBound(scope,'baselineVersion',baseVersion)){
          const effect=scope.effect==='keep'?'keep':['keep']
          rows.push({keyId:randomUUID(),holder:childHolder,item:{...parent.item,resource,scope:{...scope,effect,fromDigest:f.digest,toDigest:f.digest}},parentKeyRef:parent.keyId})
        }
        // W 外移出必须是针对此旧文件、实际 B 及摘要的独立精确父项，宽目录/默认 unlist 不扩散。
        if(verb==='unlist'&&sameResource(parent.item.resource,resource)&&same(scope.baselineVersion,baseVersion)&&scope.fromDigest===f.digest){
          rows.push({keyId:randomUUID(),holder:childHolder,item:{...parent.item,resource},parentKeyRef:parent.keyId})
        }
      }
    }
  }
  if(!rows.some(k=>k.item.verb==='submit'))throw fail('AUTH_KEY_REQUIRED','实际派单没有有效的成员报告权限，先由 Human 补权。')
  const sessionSlot=stageResource(view,'session',[role,pkgName(pkg)],role==='owner'?pkg:undefined),sessionResource={...sessionSlot,address:[...sessionSlot.address,detail.key]}
  for(const verb of ['mapAgent','abort','retire']){
    const parent=keys.find(k=>!k.parentKeyRef&&k.state==='active'&&same(k.holder,lead(view))&&k.item.verb===verb&&resourceContains(k.item.resource,sessionSlot))
    if(parent)rows.push({keyId:randomUUID(),holder:lead(view),item:{...parent.item,resource:sessionResource},parentKeyRef:parent.keyId})
  }
  const dispatch={...detail,...(role==="owner"?{checkRequires:contractRequirements(view,[pkg])}:{}),sessionResource,stageEntrySeq:entry(view),packageLife:role==='owner'?packageLives(view.journal,entry(view)).get(pkg)?.life:null,reportResource:actual,effect:detail.effect??(role==='owner'?'publishMaterial':'review'),grantRefs:rows.map(k=>k.keyId)}
  return {detail:dispatch,events:[...keyUseEvents(permitted,detail.key),{type:'grant-derived',detail:{protocol:PROTOCOL,batchId:randomUUID(),issuer:lead(view),items:rows,issueSeq:view.journal.length+2+permitted.keyUses.length}}]}
}
export function reportOperation(view,dispatch,files,previousReport,outcome){
  const d=dispatch.detail,pkg=d.package??null
  const actor=actorRef(taskInstanceOf(view),memberRole(d.role),d.key)
  if(d.stageEntrySeq!==entry(view)||d.stage!==stage(view)||d.role==='owner'&&d.packageLife!==packageLives(view.journal,entry(view)).get(pkg)?.life)throw fail('AUTH_RESOURCE_INVALID','派单所属阶段或包实例已结束。')
  const report=d.reportResource
  if(outcome==='blocked')return {kind:'submitBlocked',actor,report}
  if(d.role!=='owner')return {kind:'review',actor,report}
  if(d.effect==='recordRecheck')return {kind:'recordRecheck',actor,report}
  return {kind:'publishMaterial',actor,report,...materialReplacement(view,pkg,files,previousReport)}
}
export function materialReplacement(view,pkg,files,previousReport){
  const previous=previousReport?.files??[]
  const baseline=baselineSlot(view,pkg),entries=files.map(f=>fileResource(view,pkg,f.path,f.kind)),exiting=previous.filter(f=>!files.some(c=>c.path===f.path&&c.kind===f.kind)),removed=exiting.map(f=>fileResource(view,pkg,f.path,f.kind)),scopes={}
  // 前版与完整清单使用同一次 StageProjection，不按最近报告盲选（复验、作废和已结束包均非基线）。
  const baselineVersion=previousReport?{reportId:previousReport.reportId,ver:previousReport.ver}:null
  scopes[itemScopeKey('publishVersion',baseline)]={baselineVersion}
  for(const [i,f] of files.entries()){const old=previous.find(x=>x.path===f.path&&x.kind===f.kind);scopes[itemScopeKey('register',entries[i])]={effect:!old?'add':old.digest===f.digest?'keep':'replace',fromDigest:old?.digest??null,toDigest:f.digest,baselineVersion}}
  for(const [i,f] of exiting.entries())scopes[itemScopeKey('unlist',removed[i])]={fromDigest:f.digest,baselineVersion}
  scopes[itemScopeKey('refresh',baseline)]={baselineVersion}
  return {baseline,entries,removed,scopes}
}
export function advanceOperation(view,transition,passed){return {kind:'advance',actor:lead(view),target:stageResource(view,'edge',[transition.outcome]),gatePassed:passed,scope:{edge:{from:stage(view),to:transition.edge?.to??null,outcome:transition.outcome}}}}

// 后继范围是首次沿具体边进入的完整值，不是任意后续阶段的通配权限。
export function validateSuccessors(view,snapshot){
  const rows=normalizeAccess(snapshot.intent.access).successors??[],seen=new Set()
  for(const row of rows){
    if(!row||typeof row!=='object'||!view.workflow.edges?.some(e=>e.from===row.from&&e.to===row.to&&e.outcome===row.outcome)||seen.has(row.to)||view.scope.completion?.mode==='through-stage')throw fail('AUTH_ITEM_INVALID','后继授权必须指向全流程中真实唯一的前向边及目标首次进入。')
    seen.add(row.to)
    const packs=row.packages
    if(packs!==undefined){
      if(!Array.isArray(packs)||!packs.length||row.writable!==undefined||packs.some(p=>!p.id||!p.model||!Array.isArray(p.writable)||!p.writable.length||!Array.isArray(p.done)||!p.done.length||!Array.isArray(p.dependsOn)))throw fail('AUTH_ITEM_INVALID','后继多包须冻结完整包、模型、写界、完成条件及依赖。')
      for(const p of packs)normalizeModelRef(p.model)
    }else if(!Array.isArray(row.writable)||!row.writable.length||row.writable.some(w=>typeof w!=='string'||w!=='none'&&w.lastIndexOf(':')<=0))throw fail('AUTH_ITEM_INVALID','后继单包须有该阶段实际可写清单或明确 none。')
    if(row.access!==undefined&&normalizeAccess(row.access).successors?.length)throw fail('AUTH_ITEM_INVALID','后继权限不嵌套再次授权；各边应在同一批准集分别声明。')
  }
  return rows
}
export function successorActivation(view,transition,snapshot,source){
  const candidate=validateSuccessors(view,snapshot).find(r=>r.from===transition.stage&&r.to===transition.edge.to&&r.outcome===transition.outcome)
  if(!candidate||view.journal.some(e=>e.type==='stage-advanced'&&e.detail.to===candidate.to)||view.scope.entry===candidate.to)return null
  return {source,from:candidate.from,to:candidate.to,outcome:candidate.outcome,access:candidate.access??structuredClone(DEFAULT_ACCESS),packages:candidate.packages??[],writable:candidate.writable??null,snapshot:{...snapshot,packages:candidate.packages??[],...(!candidate.packages?{writableByStage:{...snapshot.writableByStage,[candidate.to]:candidate.writable}}:{})}}
}
