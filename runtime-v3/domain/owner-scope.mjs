// 单 Owner 的本轮写界与完整材料清单：同一权威日志投影供 plan、派单与锁内收单使用。
import { digestValue } from "./digests.mjs"
import { stageWritable, executionProjection } from "./intent-contract.mjs"
import { confirmedIntakeHistory, currentStageOf, stageEntrySeqOf } from "../derive.mjs"
import { packageLives } from "./keyseal.mjs"
import { deliverBaselines, ownerResponseFacts, ownerResponseCompletion } from "../waves.mjs"
import { parseWritableEntry } from "../help/contract.mjs"
import { comparableWritablePath, normalizeProjectPath, writableIncludes } from "./writable.mjs"

const same = (a,b) => digestValue(a??null) === digestValue(b??null)
export const baselineRef = report => report ? {reportId:report.reportId,ver:report.ver??1} : null
export const decodeRange = range => (range??[]).filter(s=>s!=="none").map(s=>{const w=parseWritableEntry(s);return {...w,path:comparableWritablePath(w.path)}})
export const encodeRange = entries => entries.length ? entries.map(w=>w.path+":"+w.artifactKind) : ["none"]
export const validRange = range => Array.isArray(range)&&range.length>0&&(same(range,["none"])||range.every(s=>{
  if(typeof s!=="string"||s.lastIndexOf(":")<=0)return false
  const w=parseWritableEntry(s)
  return w.path.trim()===w.path&&w.artifactKind.trim()===w.artifactKind&&Boolean(w.path.trim()&&w.artifactKind)&&normalizeProjectPath(w.path,{allowDirectory:true})!==null
}))
const includes = (range,other) => writableIncludes(decodeRange(range),decodeRange(other))
export function materialBaseline(view,pkg=null){
  const stage=currentStageOf(view.journal,view.scope),entry=stageEntrySeqOf(view.journal)
  return deliverBaselines({journal:view.journal,reports:view.reports.filter(r=>r.stage===stage&&r.stageEntrySeq===entry)}).get(pkg)?.report??null
}

// 匹配真实授权历史；未获准或被更新候选替换的准备不形成收单屏障。
export function ownerSelectionOf(view,history=confirmedIntakeHistory(view)){
  const stageEntrySeq=stageEntrySeqOf(view.journal),packageLife=packageLives(view.journal,stageEntrySeq).get(null)?.life
  if(!packageLife||view.packages?.length)return null
  let selected=null
  for(const e of view.journal){
    const s=e.type==="intent-prepared"&&e.detail.ownerSelection
    if(!s||s.stageEntrySeq!==stageEntrySeq||s.packageLife!==packageLife)continue
    if(!validRange(s.range)||!s.contractRef||!Number.isSafeInteger(s.contractRef.seq))throw Object.assign(new Error("本轮范围准备事实损坏，不能据此派发或接受新版材料。"),{code:"STATE_CORRUPT"})
    let activated
    if(s.contractRef.seq===e.seq){
      // 变更上界的准备仅在实际匹配完整快照获权时生效；中间实质候选已改，旧准备不能凭改回值复活。
      const invalidated=view.journal.find(x=>x.seq>e.seq&&x.type==="intent-prepared"&&(x.detail.changes?.length||x.detail.ownerSelection))
      activated=history.find(h=>h.seq>e.seq&&h.fingerprint===s.contractRef.fingerprint&&(!invalidated||h.seq<invalidated.seq))
      if(!activated)continue
    }else{
      activated=history.find(h=>h.seq===s.contractRef.seq&&h.fingerprint===s.contractRef.fingerprint)
      if(!activated||activated.seq>=e.seq)throw Object.assign(new Error("本轮范围缺可核验的批准来源。"),{code:"STATE_CORRUPT"})
    }
    selected={...s,ref:e.seq,activeSeq:Math.max(e.seq,activated.seq),snapshot:activated.snapshot}
  }
  if(!selected)return null
  const fact=soloResponseFacts(view),matches=d=>d.ownerSelectionRef===selected.ref&&d.effect==='publishMaterial'
  const completion=ownerResponseCompletion(fact,matches,selected.activeSeq-1)
  return {...selected,completed:completion.completed?.seq??null}
}

function soloResponseFacts(view){
  return ownerResponseFacts({journal:view.journal,reports:view.reports,ids:[null],stage:currentStageOf(view.journal,view.scope),stageEntrySeq:stageEntrySeqOf(view.journal)}).get(null)
}
// 旧无 ref 单及新默认单：未完成前取实际冻结 W，不按 E 或展示轮号猜范围。
function outstandingDefault(view,selection){
  const floor=selection?.completed??selection?.activeSeq??0
  const completion=ownerResponseCompletion(soloResponseFacts(view),d=>d.ownerSelectionRef===undefined&&d.effect!=='recordRecheck',floor)
  const last=completion.last
  if(!last||completion.completed)return null
  const range=Array.isArray(last.detail.writable)?encodeRange(last.detail.writable):null
  const sameBaseline=materialBaseline(view)?.dispatchKey===last.detail.key
  return {range,baseVersion:sameBaseline?baselineRef(materialBaseline(view)):last.detail.baseVersion,implicit:true}
}

export function ownerScopeState(view){
  const history=confirmedIntakeHistory(view),approved=history.at(-1),stage=currentStageOf(view.journal,view.scope)
  const upper=stageWritable(approved?.snapshot,view.scope.entry,stage),baseVersion=baselineRef(materialBaseline(view))
  const selection=ownerSelectionOf(view,history)
  const outstanding=selection&&!selection.completed?selection:outstandingDefault(view,selection)
  const ownBase=outstanding?.ref&&view.journal.some(e=>e.type==="dispatched"&&e.detail.key===materialBaseline(view)?.dispatchKey&&e.detail.ownerSelectionRef===outstanding.ref)
  const stale=outstanding&&(!validRange(outstanding.range)||!same(outstanding.baseVersion,baseVersion)&&!ownBase||!upper||!includes(upper,outstanding.range)||outstanding.snapshot&& !same(executionProjection(outstanding.snapshot,stage,view.workflow),executionProjection(approved?.snapshot,stage,view.workflow)))
  return {stage,approved,upper,baseVersion,selection,outstanding,stale:Boolean(stale)}
}

export function prepareOwnerScope(view,requested,direction){
  const state=ownerScopeState(view),{upper,approved,outstanding,stale}=state
  if(!validRange(requested))throw Object.assign(new Error("plan 需要合法项目路径及类型，或明确无文件。"),{code:"DISPATCH_INPUT_REQUIRED"})
  if(outstanding&&(!validRange(outstanding.range)||!includes(outstanding.range,requested))&&!direction?.quote?.trim())throw Object.assign(new Error("未完成材料回应的实际范围不能扩大；须由 Human 明确确认完整新范围，附 --user-quote。"),{code:"CONTRACT_UNCONFIRMED"})
  const covered=upper&&includes(upper,requested)
  const used=view.journal.some(e=>e.type==="dispatched"&&e.detail.role==="owner"&&e.detail.stageEntrySeq===stageEntrySeqOf(view.journal))
  const candidate=covered?upper:upper&&used?[...new Set([...upper,...requested].filter(s=>s!=="none"))]:requested
  const changed=Boolean(stale||outstanding&&!same(outstanding.range,requested)||!same(candidate,requested))
  return {...state,requested,candidate,needsSelection:changed&&!(outstanding&&!stale&&same(outstanding.range,requested)),source:direction?.quote?{kind:"callerReported",quote:direction.quote}:undefined}
}

export function ownerScopeForDispatch(view,owner={}){
  if(owner.effect==="recordRecheck")return {range:["none"],writeNow:[]}
  const request=owner.retakeFor&&view.journal.find(e=>e.type==="artifact-retake-requested"&&e.detail.requestId===owner.retakeFor)?.detail
  const narrow=request?.purpose==="expert-evidence"?encodeRange(request.range):null
  if(view.packages?.length){
    const upper=view.packages.find(p=>p.id===owner.package)?.writable
    if(narrow&&!includes(upper,narrow))return {problem:"已确认补证范围已不属于当前包。"}
    const range=narrow??upper
    return {range,writeNow:decodeRange(range)}
  }
  const state=ownerScopeState(view)
  if(!validRange(state.upper)||state.stale)return {problem:"当前材料回应缺可核验的本轮选择或已失鲜；需要实际阶段产出类型对应的重新授权选择，不能回落到较宽范围。",...state}
  const upper=state.outstanding?.range??state.upper
  if(narrow&&!includes(upper,narrow))return {problem:"实际补证范围超出尚未完成的本轮选择。"}
  const range=narrow??upper
  return {range,writeNow:decodeRange(range),...(state.outstanding?.ref?{ownerSelectionRef:state.outstanding.ref}:{})}
}

// 新版发布资格与准备使用同一选择身份；已接受的精确幂等回执在本守卫之前处理。
export function materialSelectionProblem(view,dispatch){
  const d=dispatch.detail,entry=stageEntrySeqOf(view.journal)
  if(d.package!=null||d.stageEntrySeq!==entry||d.packageLife!==packageLives(view.journal,entry).get(null)?.life)return null
  const state=ownerScopeState(view),s=state.selection
  if(!s)return null
  if(d.ownerSelectionRef===s.ref){
    if(!s.completed&&state.stale)return "本轮范围选择已失鲜；重备实际范围并使用当前合法新派单。"
    return null
  }
  if(s.completed&&dispatch.seq>s.completed&&d.ownerSelectionRef===undefined)return null
  return "实际范围选择已被替换；旧派单不得发布新版材料，请使用当前合法新派单。"
}

// 锁内的 B/W 同源投影：只读保留与可选择移出共享当前精确前版、包生命期和实际人授。
// keepRefs 仍包括可原样保留的移出项；requiredKeepRefs 才是本轮不得漏列的义务。
export function materialScope(view,detail){
  const pkg=detail.package??null,entry=stageEntrySeqOf(view.journal),stage=detail.stage??currentStageOf(view.journal,view.scope)
  const life=detail.packageLife??packageLives(view.journal,entry).get(pkg)?.life
  const writeNow=detail.writable??[],baseVersion=Object.hasOwn(detail,"baseVersion")?detail.baseVersion:baselineRef(materialBaseline(view,pkg))
  const base=baseVersion&&view.reports.find(r=>same(baselineRef(r),baseVersion)&&r.stage===stage&&r.stageEntrySeq===entry&&(r.package??null)===pkg&&r.packageLife===life)
  const outside=f=>!writableIncludes(writeNow,[{path:f.path,artifactKind:f.kind}])
  const keepRefs=(base?.files??[]).filter(outside).map(f=>({...f,baseVersion}))
  const removals=detail.effect==='recordRecheck'?[]:view.journal.filter(e=>e.type==='material-removal-authorized'&&e.detail.stageEntrySeq===entry&&e.detail.packageLife===life&&(e.detail.package??null)===pkg&&same(e.detail.baseVersion,baseVersion)).flatMap(e=>e.detail.files)
  const allowedRemoveRefs=keepRefs.filter(f=>removals.some(r=>same(r,f)))
  const requiredKeepRefs=keepRefs.filter(f=>!allowedRemoveRefs.some(r=>same(r,f)))
  return {writeNow,baseVersion,keepRefs,allowedRemoveRefs,requiredKeepRefs}
}
