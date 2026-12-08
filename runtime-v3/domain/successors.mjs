// 后继阶段的有限业务计划；不代表权限项、次数或可派生资源。
import { clauseList } from './clauses.mjs'
import { successorsOf, snapshotPackages } from './intent-contract.mjs'
import { digestValue } from './digests.mjs'
import { normalizeModelRef } from '../dsh-map.mjs'
import { validWritableSpec, writablePathsOverlap } from './writable.mjs'
const fail=(message,issues)=>Object.assign(new Error(message),{code:'AUTH_ITEM_INVALID',issues,effect:'not-applied'})
const object=v=>v&&typeof v==='object'&&!Array.isArray(v),nonBlank=v=>typeof v==='string'&&Boolean(v.trim())
const pathOf=w=>w.slice(0,w.lastIndexOf(':'))
function successorRanges(row,issues,at){
 const packs=row.packages;if(packs!==undefined&&(!Array.isArray(packs)||!packs.length||row.writable!==undefined)){issues.push({rule:'successor',at,message:'后继多包须给完整非空计划，不能再填单包写界。'});return false}
 const declarations=packs??[{id:null,writable:row.writable}],paths=[];let valid=true
 for(const [i,p] of declarations.entries()){const here=at+(packs?'.packages['+i+']':'.writable'),bad=message=>{issues.push({rule:'successor',at:here,message});valid=false}
  if(packs&&(!object(p)||Object.keys(p).some(k=>!['id','model','writable','done','dependsOn'].includes(k))||!nonBlank(p.id)||!p.model||!Array.isArray(p.done)||!p.done.length||!(p.done.every(nonBlank)||clauseList(p.done))||!Array.isArray(p.dependsOn)||!p.dependsOn.every(nonBlank))){bad('后继包须有唯一名称、完整模型、完成条件和依赖。');continue}
  if(!Array.isArray(p.writable)||!p.writable.length||p.writable.some(w=>w!=='none'&&!validWritableSpec(w))||p.writable.includes('none')&&p.writable.length!==1){bad('后继写界须为合法路径:kind 或唯一 none。');continue}
  if(packs)try{normalizeModelRef(p.model)}catch(e){bad(e.message)}
  for(const w of p.writable.filter(w=>w!=='none')){const rel=pathOf(w);for(const prev of paths)if(writablePathsOverlap(rel,prev.path))bad('后继写界重复或重叠：'+prev.path+' 与 '+rel);paths.push({path:rel})}
 }
 if(packs&&valid){const ids=new Set(packs.map(p=>p.id));if(ids.size!==packs.length||packs.some(p=>new Set(p.dependsOn).size!==p.dependsOn.length||p.dependsOn.some(d=>!ids.has(d)||d===p.id))){issues.push({rule:'successor',at,message:'后继包依赖必须点名唯一实际旁包。'});return false}const done=new Set();while(done.size<packs.length){const ready=packs.filter(p=>!done.has(p.id)&&p.dependsOn.every(d=>done.has(d)));if(!ready.length){issues.push({rule:'successor',at,message:'后继包依赖成环。'});return false}ready.forEach(p=>done.add(p.id))}}
 return valid
}


export function validateSuccessors(view,snapshot,{legacy=false}={}){
 const intent=snapshot.intent,rows=successorsOf(intent),seen=new Set(),issues=[]
 for(const [i,row] of rows.entries()){
   const at='successors['+i+']',edges=view.workflow.edges??[],keys=['from','to','outcome','packages','writable',...(legacy?['access']:[])]
   if(!object(row)||Object.keys(row).some(k=>!keys.includes(k))||row.from===row.to||edges.filter(e=>e.from===row.from&&e.to===row.to&&e.outcome===row.outcome).length!==1||!view.workflow.stages.some(s=>s.id===row.to)||seen.has(row.to)||view.scope.completion?.mode==='through-stage'){issues.push({rule:'successor',at,message:'后继须为实际唯一前向边与目标首次进入。'});if(object(row))successorRanges(row,issues,at);continue}
   seen.add(row.to);successorRanges(row,issues,at)
 }
 if(issues.length)throw fail(issues.map(x=>x.at+'：'+x.message).join('；'),issues)
 return rows
}
export function successorActivationValue(snapshot,source,candidate){
 // 旧壳/历史保留原冻结形状；新版只激活实际业务计划。
 if(snapshot.intent.successors===undefined)return {source,from:candidate.from,to:candidate.to,outcome:candidate.outcome,packages:candidate.packages??[],writable:candidate.writable??null,snapshot:{...snapshot,packages:candidate.packages??[],...(!candidate.packages?{writableByStage:{...snapshot.writableByStage,[candidate.to]:candidate.writable}}:{})}}
 const packages=snapshotPackages(candidate.packages),next={...snapshot,packages}
 if(!packages.length)next.writableByStage={...snapshot.writableByStage,[candidate.to]:candidate.writable}
 return {source,from:candidate.from,to:candidate.to,outcome:candidate.outcome,packages,writable:candidate.writable??null,snapshot:next}
}
export function successorActivation(view,transition,snapshot,source){
 const row=validateSuccessors(view,snapshot,{legacy:snapshot.intent.successors===undefined}).find(r=>r.from===transition.stage&&r.to===transition.edge.to&&r.outcome===transition.outcome)
 return !row||view.journal.some(e=>e.type==='stage-advanced'&&e.detail.to===row.to)||view.scope.entry===row.to?null:successorActivationValue(snapshot,source,row)
}
