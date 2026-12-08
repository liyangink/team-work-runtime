// 写者互斥来自同一日志及原映射；作废报告资格不等于物理停写。
import { supersededKeys, abortedKeys, releasedKeys, inflightBatch, waveIdOf } from '../waves.mjs'
import { controlledDispatch } from './caller-context.mjs'
import { comparableWritablePath, writablePathsOverlap, validWritableSpec } from './writable.mjs'
import { parseWritableEntry } from '../help/contract.mjs'
export function writerLock(view, targetWritable=null, {registry=view.registry, restrictKeys=null, includeInflight=true}={}) {
  registry??=view.journal.findLast(e=>e.type==='registry-committed')?.detail.registry??{mappings:{}}
  const aborted=abortedKeys(view.journal),retired=restrictKeys??new Set([...supersededKeys(view.journal),...aborted]),released=releasedKeys(view.journal,registry)
  const active=new Set(includeInflight?(inflightBatch(view)?.open??[]).map(d=>d.key):[])
  const pathsOf=entries=>Array.isArray(entries)&&entries.every(w=>typeof w==='string'?validWritableSpec(w):w&&validWritableSpec(w.path+':kind'))?entries.map(w=>comparableWritablePath(typeof w==='string'?parseWritableEntry(w).path:w.path)):null
  const target=targetWritable===null?null:pathsOf(targetWritable),conflicts=[],releasedList=[],undelivered=[]
  for(const e of view.journal){
    const d=e.detail
    if(e.type!=='dispatched'||d.role!=='owner'||!retired.has(d.key)&&!active.has(d.key))continue
    const wid=d.waveId??waveIdOf(view.journal,d.key),activity=view.journal.some(x=>x.type==='report-committed'&&x.detail.dispatchKey===d.key||x.type==='writer-activity'&&x.detail.key===d.key)
    const unmapped=!registry.corrupt&&!registry.mappings?.[d.key]
    const neverSent=view.journal.findLast(x=>x.type==='dispatch-superseded'&&x.detail.waveId===wid)?.detail.writerEvidence?.some(r=>r.key===d.key&&r.neverSent===true)
    if(!active.has(d.key)&&!activity&&unmapped&&(neverSent||aborted.has(d.key))){undelivered.push({waveId:wid,dispatchKey:d.key});continue}
    const previous=pathsOf(d.lease?.writeNow??d.writable)
    if(previous?.length===0||target?.length===0)continue
    const overlaps=previous&&target?previous.flatMap(oldPath=>target.filter(newPath=>writablePathsOverlap(oldPath,newPath)).map(newPath=>({previous:oldPath,current:newPath}))):[]
    if(previous&&target&&!overlaps.length)continue
    const rel=released.byKey.get(d.key)
    if(rel&&!active.has(d.key)){releasedList.push({waveId:wid,dispatchKey:d.key,sessionId:rel.sessionId,method:rel.method,quote:rel.quote,reason:rel.reason});continue}
    const sessionId=registry.mappings?.[d.key]??d.expectedAgentId??(controlledDispatch(d)?d.deterministicTargetId:null)??null
    conflicts.push({waveId:wid,dispatchKey:d.key,sessionId,mappingStatus:registry.corrupt?'unavailable':sessionId?'registered':'unresolved',writable:d.lease?.writeNow??d.writable??null,overlaps})
  }
  return {status:conflicts.length?'unknown':'not-required',required:conflicts.length>0,conflicts,...(releasedList.length?{released:releasedList}:{}),...(undelivered.length?{undelivered}:{}),...(conflicts.length?{recovery:'核实原会话停写或撤权后登记 release-writer；不以作废或映射缺失证明停写。'}:{})}
}
