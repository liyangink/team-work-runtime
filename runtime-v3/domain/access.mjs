// 权限集在合同确认处展开成有限的具体地址；派单只从已存在的成员权限项缩限出实际报告钥匙。
import { clauseList } from "./clauses.mjs"
import { refFormat } from "./task-format.mjs"
import { frozenCheckCatalog } from "./evidence.mjs"
import { randomUUID } from "node:crypto"
import { actorRef, resourceRef, stageResource, fileResource, reportResource, resourceContains, permissionItem, grantBatch, authorize, projectKeys, packageLives, taskInstanceOf, sameResource, itemScopeKey, PROTOCOL } from "./keyseal.mjs"
import { digestValue } from "./digests.mjs"
import { parseWritableEntry } from "../help/contract.mjs"
import { comparableWritablePath, normalizeProjectPath, writableIncludes, writableMatch , validWritableSpec, writablePathsOverlap } from "./writable.mjs"
import { routeDefinitionProblem } from "./transition.mjs"
import { contractRequirements } from "./evidence.mjs"
import { materialScope, materialBaseline, ownerScopeForDispatch } from "./owner-scope.mjs"
import { normalizeModelRef } from "../dsh-map.mjs"
import { projectReportsFromJournal } from "../store.mjs"
import { reportOrderComparator } from "../waves.mjs"

const fail=(code,message)=>Object.assign(new Error(message),{code,effect:"not-applied"})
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
// 权限请求静态契约：允许的动作、持有人及各层业务字段由帮助和准入共同使用。
const roleHolders=['Lead','Owner','Challenger','Expert']
const verbSpec=(holders,fields)=>({holders,fields:fields.split(' ').filter(Boolean)})
export const ACCESS_SPEC=Object.freeze({keys:['presets','items','exclude','revoke','revokeSeals','successors'],successorKeys:['from','to','outcome','packages','writable','access'],verbs:{dispatch:verbSpec(['Lead'],'package'),arrangeReview:verbSpec(['Lead'],'role'),submit:verbSpec(roleHolders.slice(1),'package role'),publishVersion:verbSpec(['Owner','Lead'],'package baselineVersion fromDigest toDigest'),register:verbSpec(['Owner','Lead'],'package path kind effects fromDigest toDigest baselineVersion'),unlist:verbSpec(['Owner','Lead'],'package path kind fromDigest toDigest baselineVersion'),mapAgent:verbSpec(['Lead'],'package role'),abort:verbSpec(['Lead'],'package role'),retire:verbSpec(['Lead'],'package role'),recordRoute:verbSpec(['Lead'],'choices'),advance:verbSpec(['Lead'],'outcome'),refresh:verbSpec(['Lead'],'package fromDigest toDigest baselineVersion'),restore:verbSpec(['Lead'],'path kind mode source fromDigest toDigest baselineVersion'),recover:verbSpec(['Lead'],'package blockedRef action'),changeContract:verbSpec(['Lead'],'field before after'),archive:verbSpec(['Lead'],'form'),releaseWriter:verbSpec(['Lead'],'sessionId'),signSeal:verbSpec(['Lead','Challenger','Expert'],'bindingRef gate subjects purpose')}})
const nonBlank=v=>typeof v==='string'&&v.trim().length>0
const object=v=>v&&typeof v==='object'&&!Array.isArray(v)
const positive=v=>Number.isSafeInteger(v)&&v>0
const choices=(v,allowed)=>Array.isArray(v)&&v.length>0&&new Set(v).size===v.length&&v.every(x=>allowed.includes(x))
function rowProblems(row,at,{exclude=false}={}){
  const out=[],add=(field,message)=>out.push({rule:'access-item',at:at+(field?'.'+field:''),message})
  if(!object(row)){add('','权限项须为对象。');return out}
  const spec=ACCESS_SPEC.verbs[row.verb]
  if(!spec||!spec.holders.includes(row.holder))add('verb','未知动作或持有人不适用。')
  for(const key of Object.keys(row))if(!['holder','verb','uses','until',...(spec?.fields??[])].includes(key))add(key,'此动作不接受该字段。')
  if(row.package!==undefined&&row.package!==null&&!nonBlank(row.package))add('package','包名须为非空字面名称或 null。')
  if(row.uses!==undefined&&row.uses!==null&&!positive(row.uses))add('uses','次数须为正整数或 null。')
  if(row.until!==undefined&&row.until!=='resource-end'&&!positive(row.until))add('until','期限须为 resource-end 或正整数。')
  for(const key of ['role','kind','gate','bindingRef','source','sessionId','blockedRef'])if(row[key]!==undefined&&!nonBlank(row[key]))add(key,'须为非空字符串。')
  for(const key of ['fromDigest','toDigest'])if(row[key]!==undefined&&row[key]!==null&&!/^[a-f0-9]{64}$/.test(row[key]))add(key,'须为实际 SHA-256 或 null。')
  if(row.baselineVersion!==undefined&&row.baselineVersion!==null&&(!object(row.baselineVersion)||!nonBlank(row.baselineVersion.reportId)||!positive(row.baselineVersion.ver)||Object.keys(row.baselineVersion).some(k=>!['reportId','ver'].includes(k))))add('baselineVersion','须为实际 {reportId,ver} 或 null。')
  if(row.path!==undefined&&normalizeProjectPath(row.path,{allowDirectory:row.verb!=='restore'})===null)add('path','须为合法项目内文件或允许的目录路径。')
  if(!exclude){
    if(['register','unlist','restore'].includes(row.verb)&&(!nonBlank(row.path)||!nonBlank(row.kind)))add('path','此动作需真实 path 与 kind。')
    if(['mapAgent','abort','retire'].includes(row.verb)&&!['owner','challenger','expert'].includes(row.role)||row.verb==='arrangeReview'&&!['challenger','expert'].includes(row.role)||row.verb==='submit'&&row.holder!=='Owner'&&row.role!==row.holder?.toLowerCase())add('role','角色与动作不匹配。')
    if(row.verb==='recover'&&(!nonBlank(row.blockedRef)||!['retry','remove'].includes(row.action)))add('blockedRef','恢复需实际 blocked 版本及 retry/remove。')
    if(row.verb==='archive'&&!['partial','completed'].includes(row.form))add('form','归档形态须为 partial/completed。')
    if(row.verb==='advance'&&!nonBlank(row.outcome))add('outcome','须点名实际前向边。')
    if(row.verb==='changeContract'&&(!Array.isArray(row.field)||!row.field.length||!row.field.every(nonBlank)||!Object.hasOwn(row,'after')))add('field','须点名合同槽和实际新值。')
    if(row.verb==='releaseWriter'&&!nonBlank(row.sessionId))add('sessionId','须点名实际旧写者会话。')
    if(row.verb==='signSeal'&&(!nonBlank(row.bindingRef)||!nonBlank(row.gate)))add('gate','签封需真实受托者会话及验收门。')
  }
  if(row.effects!==undefined&&!choices(row.effects,['add','replace','keep']))add('effects','登记值界只接受 add/replace/keep 唯一集合。')
  if(row.choices!==undefined&&!choices(row.choices,['run','skip']))add('choices','选路值界只接受 run/skip 唯一集合。')
  if(row.mode!==undefined&&!['current','history'].includes(row.mode)||row.mode==='history'&&!/^[^@\s]+@[1-9][0-9]*$/.test(row.source??''))add('mode','恢复模式及历史 reportId@ver 不合法。')
  if(row.purpose!==undefined&&row.purpose!=='stage-acceptance')add('purpose','当前委派只用于阶段验收。')
  if(row.subjects!==undefined&&(!Array.isArray(row.subjects)||!row.subjects.length||row.subjects.some(x=>!object(x)||normalizeProjectPath(x.path,{allowDirectory:true})===null||!nonBlank(x.kind)||Object.keys(x).some(k=>!['path','kind','package','stageEntrySeq'].includes(k)))))add('subjects','须列实际标的路径、kind 与包。')
  return out
}
const accessError=issues=>Object.assign(fail('AUTH_ITEM_INVALID',issues.map(x=>x.at+'：'+x.message).join('；')),{issues})
export function normalizeAccess(spec){
  if(spec===undefined)return structuredClone(DEFAULT_ACCESS)
  if(!object(spec))throw accessError([{rule:'access-item',at:'access',message:'权限集须为对象。'}])
  const issues=[];for(const k of Object.keys(spec))if(!ACCESS_SPEC.keys.includes(k))issues.push({rule:'access-item',at:'access.'+k,message:'未知权限集字段。'})
  const {presets=[],items=[],exclude=[],revoke=[],revokeSeals=[],successors=[]}=spec
  for(const key of ACCESS_SPEC.keys)if(spec[key]!==undefined&&!Array.isArray(spec[key]))issues.push({rule:'access-item',at:'access.'+key,message:'须为数组。'})
  if(Array.isArray(presets))for(const [i,p] of presets.entries())if(!object(p)||!['stage-work','stage-progress'].includes(p.name)||Object.keys(p).some(k=>!['name','package','uses'].includes(k))||p.uses!==undefined&&!positive(p.uses)||p.package!==undefined&&p.package!==null&&!nonBlank(p.package))issues.push({rule:'access-item',at:'access.presets['+i+']',message:'未知预设、包名或次数。'})
  if(Array.isArray(items))for(const [i,row] of items.entries())issues.push(...rowProblems(row,'access.items['+i+']'))
  if(Array.isArray(exclude))for(const [i,row] of exclude.entries())issues.push(...rowProblems(row,'access.exclude['+i+']',{exclude:true}))
  for(const key of ['revoke','revokeSeals'])if(Array.isArray(spec[key])&&spec[key].some(v=>!nonBlank(v)))issues.push({rule:'access-item',at:'access.'+key,message:'须指向实际原权源或封条。'})
  if(Array.isArray(items)){for(let i=0;i<items.length;i++)for(let j=0;j<i;j++){const {uses:u,until:t,...left}=items[i]??{}, {uses:v,until:w,...right}=items[j]??{};if(same(left,right)&&(!same(u??null,v??null)||!same(t??'resource-end',w??'resource-end')))issues.push({rule:'access-item',at:'access.items['+i+']',message:'同一具体项次数或期限互相矛盾。'})}}
  if(issues.length)throw accessError(issues)
  return {presets,items,exclude,revoke,revokeSeals,successors}
}
export function validateAccessRequest(view,snapshot,{prepared=false}={}){
  const spec=normalizeAccess(snapshot.intent.access),issues=[],here=stage(view),edges=edgesOf(view,snapshot),ids=snapshot.packages?.length?snapshot.packages.map(p=>p.id):[null]
  for(const group of ['items','exclude','presets'])for(const [i,row] of spec[group].entries()){const at='access.'+group+'['+i+']',add=message=>issues.push({rule:'access-item',at,message})
    if(prepared&&row.package!==undefined&&!ids.includes(row.package))add('包不在本次实际计划。')
    if(row.verb==='advance'&&!edges.includes(row.outcome))add('所点后继不是本阶段合法边。')
    if(row.verb==='recordRoute'&&!view.workflow.stages.find(s=>s.id===here)?.route?.feature)add('当前阶段无实际路线分叉。')
    if(row.verb==='signSeal'&&!view.workflow.gates?.some(g=>g.stage===here&&g.gateId===row.gate)&&!(view.scope.completion?.stage===here&&row.gate==='scoped-final-'+here))add('所点人工门不属于当前阶段。')
  }
  if((spec.revoke??[]).length&&!view.journal.some(e=>['grant-issued','grant-derived'].includes(e.type)))issues.push({rule:'access-item',at:'access.revoke',message:'尚无实际钥匙可撤回。'})
  if((spec.revokeSeals??[]).length&&!view.journal.some(e=>e.type==='seal-issued'))issues.push({rule:'access-item',at:'access.revokeSeals',message:'尚无实际封条可撤回。'})
  try{validateSuccessors(view,snapshot)}catch(error){issues.push(...(error.issues??[{rule:'access-item',at:'access.successors',message:error.message}]))}
  if(!issues.length&&prepared)try{const candidate={...view,proposedResources:true};const rows=expandAccess(candidate,snapshot);grantEffects(candidate,rows,effectiveAccessSpec(candidate,snapshot))}catch(error){issues.push({rule:'access-item',at:'access.items',message:error.message})}
  if(issues.length)throw accessError(issues)
  return spec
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
  spec=resolveAccessSelections(view,spec??{})
  const keys=projectKeys(authorityView(view)),previous=view.journal.findLast(e=>e.type==='access-set'&&e.detail?.stageEntrySeq===entry(view))?.detail?.items??[]
  const add=rows.filter(row=>!previous.some(old=>same(old,row))),remove=previous.filter(row=>!rows.some(current=>same(current,row)))
  const revoke=keys.filter(key=>key.state!=='revoked'&&(!key.parentKeyRef&&remove.some(r=>same(r,{holder:key.holder,item:key.item}))||spec?.revoke?.includes(key.keyId)))
    .map(({keyId,batchId,holder,item,parentKeyRef})=>({keyId,batchId,holder,item,...(parentKeyRef?{parentKeyRef}:{})}))
  for(const id of spec?.revoke??[])if(!keys.some(k=>k.keyId===id))throw fail('AUTH_ITEM_INVALID','撤权引用不属于本任务或不存在。')
  const revokeSeals=[]
  for(const id of spec?.revokeSeals??[]){if(!view.journal.some(e=>e.type==='seal-issued'&&e.detail.sealId===id))throw fail('SEAL_INVALID','撤封引用不存在。');if(!view.journal.some(e=>e.type==='seal-revoked'&&e.detail.sealId===id))revokeSeals.push(id)}
  return {previous,add,remove,revoke,revokeSeals}
}
// 先确定完整业务效果，再在实际写批次时生成随机权源身份；冷读不分配任何身份。
function grantEventPlan(view,rows,source,spec,effects){
  const {previous,add:additions,revoke,revokeSeals}=effects
  const revocations=[...revoke.map(key=>({type:'key-revoked',detail:{keyId:key.keyId,source}})),...revokeSeals.map(sealId=>({type:'seal-revoked',detail:{sealId,source}}))]
  const previousSet=view.journal.findLast(e=>e.type==='access-set'&&e.detail.stageEntrySeq===entry(view))
  const accessSet=!previousSet||!same(rows,previous)||revocations.length||additions.length||!same(previousSet.detail.contractRules,spec.contractRules)
    ?{type:'access-set',detail:{stageEntrySeq:entry(view),items:rows,source,rules:rulesOf(spec),contractRules:spec.contractRules}}:null
  return {revocations,additions,accessSet}
}
export function grantEvents(view,rows,source,spec,effects=grantEffects(view,rows,spec)){
  const {revocations,additions,accessSet}=grantEventPlan(view,rows,source,spec,effects)
  const events=[...revocations]
  if(additions.length){
    const batch=grantBatch(view,{issuer:human(view),issuerProof:source,batchId:randomUUID(),items:additions.map(r=>({...r,keyId:randomUUID()}))})
    events.push({type:'grant-issued',detail:batch})
  }
  if(accessSet)events.push(accessSet)
  return events
}
// 条件激活在实际进入的前缀上展开，复用普通合同的权限展开、差额和完整值界。
function successorGrantInputs(view,activation){
  const actual={...view,packages:activation.packages},snapshot=activation.snapshot
  const spec=effectiveAccessSpec(actual,snapshot),rows=expandAccess(actual,snapshot),effects=grantEffects(actual,rows,spec)
  return {view:actual,rows,spec,effects,source:activation.source}
}
export function successorGrantEvents(view,activation){
  const {view:actual,rows,spec,effects,source}=successorGrantInputs(view,activation)
  return grantEvents(actual,rows,source,spec,effects)
}
// 实际边/原获准条件由条款与决定校验先确认；这里只核该边的完整发权效果。
// 使用当次日志前缀的报告、真实进入序和包 life，不读当前缓存、不因后来消费/撤回重算原授予。
export function validateSuccessorGrantFacts(journal,workflow){
  if(!refFormat(journal))return
  const corrupt=message=>fail('STATE_CORRUPT',message),grantTypes=new Set(['grant-issued','grant-derived','key-revoked','seal-revoked','access-set'])
  for(const e of journal){
    const a=e.detail?.activation
    if(e.type!=='stage-advanced'||!a)continue
    if(!workflow)throw corrupt('后继权限原件核验需要实际工作流定义。')
    const prefix=journal.slice(0,e.seq),batch=journal.slice(e.commit.baseSeq,e.commit.baseSeq+e.commit.count)
    if(!workflow.edges?.some(edge=>same({from:edge.from,to:edge.to,outcome:edge.outcome},{from:a.from,to:a.to,outcome:a.outcome})))throw corrupt('后继条件的实际边不属于工作流。')
    try{
      const inputs=successorGrantInputs({journal:prefix,scope:a.snapshot.scope,workflow,name:journal[0].detail.name,reports:projectReportsFromJournal([],prefix).sort(reportOrderComparator(prefix))},a)
      const {view,rows,source,spec,effects}=inputs,{revocations,additions,accessSet}=grantEventPlan(view,rows,source,spec,effects)
      const actual=batch.filter(x=>grantTypes.has(x.type)),expected=[...revocations]
      if(additions.length){
        const issued=actual[revocations.length]?.detail
        if(!issued||!Array.isArray(issued.items)||issued.items.length!==additions.length)throw corrupt('后继实际发权项不完整。')
        // 仅复用实际发权记录自己的身份，其他字段全部由原获准条件和实际进入重算。
        const former=new Set(prefix.filter(x=>['grant-issued','grant-derived'].includes(x.type)).flatMap(x=>x.detail.items.map(k=>k.keyId)))
        if(issued.items.some(k=>former.has(k.keyId)))throw corrupt('后继权源身份与此前权源重复。')
        const detail=grantBatch(view,{issuer:human(view),issuerProof:source,batchId:issued.batchId,items:additions.map((r,i)=>({...r,keyId:issued.items[i].keyId}))})
        expected.push({type:'grant-issued',detail})
      }
      if(accessSet)expected.push(accessSet)
      if(actual.some(x=>x.seq<=e.seq)||!same(actual.map(({type,detail})=>({type,detail})),expected))throw corrupt('后继实际授权集、权源、值界、期限或增撤效果与原条件不一致。')
    }catch(error){if(error.code==='STATE_CORRUPT')throw error;throw corrupt('后继实际发权不能按原条件完整核验：'+error.message)}
  }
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
  const dispatch={...detail,...(role==="owner"?{checkRequires:contractRequirements(view,[pkg]),...(refFormat(view.journal)?{checkCatalog:detail.checkCatalog??frozenCheckCatalog(view,detail)}:{})}:{}),sessionResource,stageEntrySeq:entry(view),packageLife:role==='owner'?packageLives(view.journal,entry(view)).get(pkg)?.life:null,reportResource:actual,effect:detail.effect??(role==='owner'?'publishMaterial':'review'),grantRefs:rows.map(k=>k.keyId)}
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
// 与现阶段授权共用动作/写界谓词。后继还没有 ResourceRef，不构造假实例。
function successorKnownProblems(view,row,spec){
 const issues=[],stageId=row.to,stageDef=view.workflow.stages.find(s=>s.id===stageId),ids=row.packages?.map(p=>p.id)??[null],range=p=>(row.packages?.find(x=>x.id===p)?.writable??row.writable??[]).filter(w=>w!=='none').map(parseWritableEntry)
 const outcomes=(view.workflow.terminalStages??[]).includes(stageId)?["complete"]:(view.workflow.edges??[]).filter(e=>e.from===stageId).map(e=>e.outcome)
 for(const group of ['presets','items','exclude'])for(const [i,item] of spec[group].entries()){const add=m=>issues.push({rule:'access-item',at:'access.successor.'+group+'['+i+']',message:m}),pid=item.package??null
   if(item.package!==undefined&&!ids.includes(item.package))add('目标阶段计划并无所点包。')
   if(['dispatch','publishVersion','refresh','register','unlist','recover'].includes(item.verb)&&!ids.includes(pid))add('目标阶段须点名实际包。')
   if(item.verb==='advance'&&item.outcome!==undefined&&!outcomes.includes(item.outcome))add('目标阶段无所点合法边。')
   if(item.verb==='recordRoute'&&!stageDef?.route?.feature)add('目标阶段无路线分叉。')
   if(['register','unlist'].includes(item.verb)&&item.path&&item.kind&&!writableIncludes(range(pid),[{path:item.path,artifactKind:item.kind}]))add('目标阶段写界不包含所点路径及制品种类。')
   if(item.verb==='signSeal'&&item.gate&&!view.workflow.gates?.some(g=>g.stage===stageId&&g.gateId===item.gate))add('目标阶段无所点人工门。')
 }
 if((spec.revoke??[]).length||(spec.revokeSeals??[]).length)issues.push({rule:'access-item',at:'access.successor.revoke',message:'后继未形成实际权源或封条，不能预撤回。'})
 return issues
}
function successorRanges(row,issues,at){
 const packs=row.packages;if(packs!==undefined&&(!Array.isArray(packs)||!packs.length||row.writable!==undefined)){issues.push({rule:'access-item',at,message:'后继多包须给完整非空计划，不能再填单包写界。'});return false}
 const declarations=packs??[{id:null,writable:row.writable}],paths=[];let valid=true
 for(const [i,p] of declarations.entries()){const here=at+(packs?'.packages['+i+']':'.writable'),bad=message=>{issues.push({rule:'access-item',at:here,message});valid=false}
  if(packs&&(!object(p)||Object.keys(p).some(k=>!['id','model','writable','done','dependsOn'].includes(k))||!nonBlank(p.id)||!p.model||!Array.isArray(p.done)||!p.done.length||!(p.done.every(nonBlank)||clauseList(p.done))||!Array.isArray(p.dependsOn)||!p.dependsOn.every(nonBlank))){bad('后继包须有唯一名称、完整模型、完成条件和依赖。');continue}
  if(!Array.isArray(p.writable)||!p.writable.length||p.writable.some(w=>w!=='none'&&!validWritableSpec(w))||p.writable.includes('none')&&p.writable.length!==1){bad('后继写界须为合法路径:kind 或唯一 none。');continue}
  if(packs)try{normalizeModelRef(p.model)}catch(e){bad(e.message)}
  for(const w of p.writable.filter(w=>w!=='none')){const rel=parseWritableEntry(w).path;for(const prev of paths)if(writablePathsOverlap(rel,prev.path))bad('后继写界重复或重叠：'+prev.path+' 与 '+rel);paths.push({path:rel})}
 }
 if(packs&&valid){const ids=new Set(packs.map(p=>p.id));if(ids.size!==packs.length||packs.some(p=>new Set(p.dependsOn).size!==p.dependsOn.length||p.dependsOn.some(d=>!ids.has(d)||d===p.id))){issues.push({rule:'access-item',at,message:'后继包依赖必须点名唯一实际旁包。'});return false}const done=new Set();while(done.size<packs.length){const ready=packs.filter(p=>!done.has(p.id)&&p.dependsOn.every(d=>done.has(d)));if(!ready.length){issues.push({rule:'access-item',at,message:'后继包依赖成环。'});return false}ready.forEach(p=>done.add(p.id))}}
 return valid
}
export function validateSuccessors(view,snapshot){
 const rows=normalizeAccess(snapshot.intent.access).successors??[],seen=new Set(),issues=[]
 for(const [i,row] of rows.entries()){const at='access.successors['+i+']',edges=view.workflow.edges??[]
  if(!object(row)||Object.keys(row).some(k=>!ACCESS_SPEC.successorKeys.includes(k))||edges.filter(e=>e.from===row.from&&e.to===row.to&&e.outcome===row.outcome).length!==1||!view.workflow.stages.some(s=>s.id===row.to)||seen.has(row.to)||view.scope.completion?.mode==='through-stage'){issues.push({rule:'access-item',at,message:'后继授权必须指向全流程中真实唯一的前向边及目标首次进入。'});continue}
  seen.add(row.to);const rangesValid=successorRanges(row,issues,at)
  try{const spec=normalizeAccess(row.access);if(spec.successors?.length)issues.push({rule:'access-item',at:at+'.access.successors',message:'后继权限不嵌套再次授权。'});if(rangesValid)issues.push(...successorKnownProblems(view,row,spec).map(x=>({...x,at:at+'.access'+x.at.slice('access.successor'.length)})))}catch(error){issues.push(...(error.issues??[{rule:'access-item',at:at+'.access',message:error.message}]).map(x=>({...x,at:x.at.startsWith('access.')?at+'.'+x.at:x.at})))}
 }
 if(issues.length)throw accessError(issues)
 return rows
}
// 实际推进与冷读比较同一份条件激活值；调用者先核真实边与首次进入。
export function successorActivationValue(snapshot,source,candidate){
  return {source,from:candidate.from,to:candidate.to,outcome:candidate.outcome,access:candidate.access??structuredClone(DEFAULT_ACCESS),packages:candidate.packages??[],writable:candidate.writable??null,snapshot:{...snapshot,packages:candidate.packages??[],...(!candidate.packages?{writableByStage:{...snapshot.writableByStage,[candidate.to]:candidate.writable}}:{})}}
}
export function successorActivation(view,transition,snapshot,source){
  const candidate=validateSuccessors(view,snapshot).find(r=>r.from===transition.stage&&r.to===transition.edge.to&&r.outcome===transition.outcome)
  if(!candidate||view.journal.some(e=>e.type==='stage-advanced'&&e.detail.to===candidate.to)||view.scope.entry===candidate.to)return null
  return successorActivationValue(snapshot,source,candidate)
}

const publicActor=h=>({role:h.role,...(h.proof==='host-bound'||h.role!=='Owner'&&!h.bindingRef.endsWith(':slot')&&h.bindingRef!=='lead'?{sessionId:h.bindingRef}:{})})
const targetOf=r=>({type:r.type,address:[...r.address],life:r.life})
const boundsOf=s=>{const {task,subjects,...rest}=s??{};return {...rest,...(subjects?{subjects:subjects.map(v=>({path:v.path,kind:v.kind,package:v.package??null,stageInstance:v.stageEntrySeq,packageInstance:v.ownerLife}))}:{})}}
const validityOf=v=>({start:v.start,until:v.until,uses:v.uses,invalidIf:(v.invalidIf??[]).map(x=>({target:targetOf(x.resource),version:x.version}))})
const claimRow=(op,row)=>({op,holder:publicActor(row.holder),verb:row.item.verb,target:targetOf(row.item.resource),bounds:boundsOf(row.item.scope),validity:validityOf(row.item.validity)})
function revokedCandidates(view){return projectKeys(authorityView(view)).filter(k=>k.state!=='revoked')}
function sealCandidates(view){const revoked=new Set(view.journal.filter(e=>e.type==='seal-revoked').map(e=>e.detail.sealId));return view.journal.filter(e=>e.type==='seal-issued'&&!revoked.has(e.detail.sealId)).map(e=>e.detail)}
const candidateChoice=(type,digest,i)=>type+':'+digest+':'+(i+1)
function selectedRef(type,selection,candidates,field){if(typeof selection!=='string')throw fail('AUTH_ITEM_INVALID','须点实际原权源。');if(!selection.startsWith(type+':'))return selection;const fingerprint=digestValue(candidates);const i=candidates.findIndex((_,i)=>candidateChoice(type,fingerprint,i)===selection);if(i<0)throw fail('AUTH_ITEM_INVALID','所选原权源版本已变化或不存在；重新取实际候选。');return candidates[i][field]}
export function resolveAccessSelections(view,spec){try{return {...spec,revoke:(spec.revoke??[]).map(s=>selectedRef('revoke',s,revokedCandidates(view),'keyId')),revokeSeals:(spec.revokeSeals??[]).map(s=>selectedRef('revokeSeal',s,sealCandidates(view),'sealId'))}}catch(error){error.card={permissionCandidates:currentPermissionClaims(view).filter(r=>(spec.revoke??[]).length&&r.op==='revoke'||(spec.revokeSeals??[]).length&&r.op==='revokeSeal')};throw error}}
export function currentPermissionClaims(view){const keys=revokedCandidates(view),seals=sealCandidates(view),keyDigest=digestValue(keys),sealDigest=digestValue(seals);return [...keys.map((k,i)=>({...claimRow('revoke',k),selection:candidateChoice('revoke',keyDigest,i),remaining:k.remaining??null,source:{issued:k.issueSeq??view.journal.find(e=>['grant-issued','grant-derived'].includes(e.type)&&e.detail.items?.some(r=>r.keyId===k.keyId))?.seq,delegated:Boolean(k.parentKeyRef)}})),...seals.map((seal,i)=>({op:'revokeSeal',selection:candidateChoice('revokeSeal',sealDigest,i),gate:seal.subject.gateOrRequest,signedBy:publicActor(seal.signedBy),material:seal.material.map(m=>({path:m.path,kind:m.kind,package:m.package,reportId:m.baseline.reportId,ver:m.baseline.ver,bytesDigest:m.bytesDigest}))}))]}
export function permissionClaimRows(view,grants){
 const all=currentPermissionClaims(view),keys=revokedCandidates(view),seals=sealCandidates(view),out=[]
 for(const op of ['add','remove'])for(const row of grants[op]??[])out.push(claimRow(op,row))
 for(const row of grants.revoke??[]){const i=keys.findIndex(x=>x.keyId===row.keyId);if(i>=0)out.push(all[i])}
 for(const id of grants.revokeSeals??[]){const i=seals.findIndex(s=>s.sealId===id);if(i>=0)out.push(all[keys.length+i])}
 return out
}
export function matchPermissionClaims(expected,claims){
 if(!expected.length)return claims===undefined||Array.isArray(claims)&&!claims.length
 if(!Array.isArray(claims)||claims.length!==expected.length)return false
 const pool=[...expected];for(const value of claims){const i=pool.findIndex(row=>same(value,row)||row.selection&&same(value,{op:row.op,selection:row.selection}));if(i<0)return false;pool.splice(i,1)}return !pool.length
}