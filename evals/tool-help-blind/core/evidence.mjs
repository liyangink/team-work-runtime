import {randomUUID} from 'node:crypto'
import {sha,invariant} from './physical.mjs'
const role=x=>typeof x==='string'?x.charAt(0).toUpperCase()+x.slice(1).toLowerCase():null
export const modelSource=s=>s==='model'||s==='scripted-target'
export const measure=x=>({bytes:Buffer.byteLength(typeof x==='string'?x:JSON.stringify(x)),sha256:sha(typeof x==='string'?x:JSON.stringify(x))})
const sources=new Set(['model','scripted-target','native-binding','fixture','scripted-role','operator'])
export function createEvidence({spec,runConfig,cell,budget}){
  const evidence={id:spec.id,runId:cell.runId,caseVersion:spec.caseVersion,packageDigest:cell.frozen.packageDigest,dependencyDigest:cell.frozen.dependencyDigest,actor:spec.actor,surface:spec.surface,size:spec.size,scenarioMode:spec.scenarioMode,mode:runConfig.mode??'offline',runStatus:'not_started',precheckResults:[],visibilityMap:null,baseline:null,sessionIdentity:null,frozenPrompt:null,constructionEvidence:[],events:[],usage:{},audit:{beforeRequests:[],toolResults:[],userEvents:[]},violations:[],terminal:null,auditPolicy:{processesExited:false,writableRoots:[cell.root],privateValues:[],canaries:[],protectedPaths:[]}}
  const byId=new Map();let seq=0
  function record(row){
    const parent=typeof row.parentEvent==='object'?row.parentEvent:byId.get(row.parentEvent??row.parentEventId)
    const source=row.source??'operator';invariant(sources.has(source),'EVIDENCE_SOURCE_INVALID')
    invariant(!row.parentEvent||parent,'EVIDENCE_PARENT_MISSING')
    const identity=row.identity??{},eventId=cell.runId+':'+(++seq),session=row.session??row.sessionId??identity.sessionId??parent?.session??null
    const event={...row,eventId,seq,id:spec.id,runId:cell.runId,step:row.step??parent?.step??null,actor:role(row.actor??identity.role??parent?.actor??spec.actor),session,sessionId:session,parentSession:row.parentSession??identity.parentSessionId??parent?.parentSession??null,key:row.key??identity.key??parent?.key??null,wave:row.wave??identity.wave??parent?.wave??null,phase:row.phase??parent?.phase??(modelSource(source)?'drive':'prepare'),source,rootSource:parent?.rootSource??source,parentEvent:parent?.eventId??null,parentEventId:parent?.eventId??null,kind:row.kind??row.type,type:row.kind??row.type,name:row.name??row.tool,tool:row.name??row.tool,callId:row.callId??parent?.callId??null,at:new Date().toISOString()}
    if(parent){for(const k of ['requestId','responseEventId','responseIndex','hostCallId'])if(event[k]===undefined&&parent[k]!==undefined)event[k]=parent[k]}delete event.identity;invariant(typeof event.kind==='string','EVIDENCE_KIND_MISSING');evidence.events.push(event);byId.set(eventId,event);return event
  }
  return {evidence,record,callId:()=>randomUUID(),finish(){const usage=budget.usage();evidence.usage={...usage,scriptedRequestAttempts:usage.scriptedRequests,requests:evidence.events.filter(e=>e.kind==='request'&&e.sent===true).length,externalRequests:usage.externalModelRequests};if(evidence.mode==='live'){const sent=(evidence.liveRequests??[]).filter(r=>r.sent);evidence.usage.requestAttempts=usage.externalModelRequests;evidence.usage.externalRequests=sent.length;for(const k of ['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','reasoningTokens'])evidence.usage[k]=sent.length&&sent.every(r=>Number.isSafeInteger(r.usage?.[k]))?sent.reduce((n,r)=>n+r.usage[k],0):null}return evidence}}
}
