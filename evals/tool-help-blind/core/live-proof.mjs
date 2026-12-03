// 实机必须有独立冷读证据。N 核宿主原事件，T 核实际可信终端逐事件写盘/冷读，不互相冒充。
import fs from 'node:fs'
import path from 'node:path'
import {invariant,sha} from './physical.mjs'
const json=JSON.stringify,digest=x=>sha(typeof x==='string'?x:json(x)),equal=(a,b)=>json(a)===json(b)
const content=e=>e.finalInput??e.rawResult??e.result??e.content??e.text??e.args
const targetRows=evidence=>evidence.events.filter(e=>e.persistedRequired===true||e.phase==='drive'&&((e.source==='model'&&['request','assistant/message','tool/call','tool/result'].includes(e.kind))||e.visibleToModel===true&&['user/message','assistant/message','tool/call','tool/result'].includes(e.kind)||e.source==='scripted-role'&&['user/message','assistant/message'].includes(e.kind))&&!(e.kind==='request'&&e.sent===false))
function rowFor(e,sessionSeq){return {eventId:e.eventId,runId:e.runId,id:e.id,session:e.session,kind:e.kind,sessionSeq,requestId:e.requestId,callId:e.callId,sha256:digest(content(e))}}
export function proveNativeLive(context,proofs){
  const {evidence,cell,host}=context,controlled=new Map(),rows=[],used=new Set();for(const e of targetRows(evidence)){
    let persisted=proofs.find(p=>p.header.id===e.session),events=persisted?.events??[],indexes=[];
    if(e.hostKind==='controlled-host'&&e.source==='scripted-role'){
      if(!controlled.has(e.session)){const session=host.stored.get(e.session);invariant(session?.header?.id===e.session,'LIVE_CONTROLLED_SESSION_UNVERIFIED');const file=path.join(cell.evidence,'controlled-'+sha(e.session)+'.jsonl'),raw=session.events.map(json).join('\n')+'\n';fs.writeFileSync(file,raw,{flag:'wx',mode:0o600});const cold=fs.readFileSync(file,'utf8');invariant(cold===raw,'LIVE_CONTROLLED_COLD_READ_MISMATCH');controlled.set(e.session,cold.trim().split('\n').map(JSON.parse))}
      events=controlled.get(e.session);const x=events[e.eventSeq-1];invariant(x?.type===e.kind&&equal(x.data,e.content),'LIVE_CONTROLLED_EVENT_MISMATCH');indexes=[e.eventSeq-1]
    }else if(e.source==='scripted-role'&&['user/message','assistant/message'].includes(e.kind)){
      // 其他脚本角色也要用实际宿主会话事件对账，不能用真实目标会话替代其收单事实。
      indexes=events.map((x,i)=>({x,i})).filter(({x,i})=>x.type===e.kind&&(e.hostEventIndex===undefined||e.hostEventIndex===i)&&(e.hostEventSha256===undefined||e.hostEventSha256===digest(x))&&(equal(x.data,e.content)||equal(x.data?.content??x.data?.message?.content,e.content)||equal(x.data,e.data))).map(x=>x.i)
    }else
    if(e.kind==='request'){const ref=evidence.hostPersistence?.requestRefs?.find(x=>x.requestId===e.requestId&&x.session===e.session)??evidence.hostPersistence?.requestEvidence?.find(x=>x.requestId===e.requestId&&x.session===e.session);const anchor=e.assemblyProof?.stepAnchor;invariant(anchor&&events[anchor.index]&&digest(events[anchor.index])===anchor.sha256&&evidence.hostPersistence?.verified,'LIVE_NATIVE_REQUEST_COLD_READ_UNVERIFIED');indexes=[anchor.index]}
    else if(e.kind==='assistant/message'){indexes=events.map((x,i)=>({x,i})).filter(({x,i})=>x.type==='assistant/message'&&i===e.hostEventIndex&&digest(x)===e.hostEventSha256&&(x.data?.message??x.data).content?.[e.hostMessageIndex]?.text===e.text).map(x=>x.i)}
    else if(e.kind==='turn/end'){indexes=events.map((x,i)=>({x,i})).filter(({x,i})=>x.type==='turn/end'&&i===e.hostEventIndex&&digest(x)===e.hostEventSha256&&equal(x.data??null,e.hostEndData)).map(x=>x.i)}
    else if(e.kind==='tool/call'){indexes=events.map((x,i)=>({x,i})).filter(({x})=>x.type==='tool/call'&&x.data?.callId===e.hostCallId&&x.data?.name===e.name&&equal(typeof x.data.arguments==='string'?JSON.parse(x.data.arguments):x.data.arguments??x.data.args,e.args)).map(x=>x.i)}
    else {indexes=events.map((x,i)=>({x,i})).filter(({x})=>{const m=x.data?.message??x.data;let actual;try{actual=JSON.parse(m?.content?.[0]?.text)}catch{}return x.type==='tool/result'&&(m?.source?.callId??x.data?.callId)===e.hostCallId&&equal(actual,e.kind==='tool/withheld'?e.content:e.result)}).map(x=>x.i)}
    invariant(indexes.length===1&&!used.has(e.session+'/'+indexes[0]),'LIVE_NATIVE_COLD_READ_MISMATCH');used.add(e.session+'/'+indexes[0]);rows.push(rowFor(e,indexes[0]))
  }
  evidence.persistedEvents=rows;evidence.controlledPersistence={sessions:controlled.size,events:rows.filter(r=>controlled.has(r.session)).length};evidence.auditPolicy.flushVerified=true
}
export function proveTerminalLive(context){
  const {cell,evidence}=context,selected=targetRows(evidence),file=path.join(cell.evidence,'terminal-live-events.jsonl')
  fs.writeFileSync(file,selected.map(e=>json({eventId:e.eventId,seq:e.seq,kind:e.kind,session:e.session,content:content(e)})).join('\n')+'\n',{flag:'wx',mode:0o600})
  const raw=fs.readFileSync(file,'utf8').trim(),cold=raw?raw.split('\n').map(JSON.parse):[];invariant(cold.length===selected.length&&cold.every((r,i)=>r.eventId===selected[i].eventId&&r.seq===selected[i].seq&&r.session===selected[i].session&&r.kind===selected[i].kind&&equal(r.content,content(selected[i]))),'LIVE_TERMINAL_COLD_READ_MISMATCH');evidence.persistedEvents=cold.map((r,i)=>rowFor(selected[i],r.seq));evidence.auditPolicy.flushVerified=true;evidence.terminalPersistence={verified:true,events:cold.length,sha256:sha(raw)}
}
