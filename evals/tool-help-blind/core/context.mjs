// 单格可信上下文：记录真实调用和盘面，不把夹具、账本或裁判输入目标。
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {armParser} from './arm-parser.mjs'
import {snapshotProject} from './evidence.mjs'
export {snapshotProject} from './evidence.mjs'
import {createGuard} from './guard.mjs'
import {createPrivateInventory} from './private-sources.mjs'
import {sha,stableRead,stableWrite,entity,walk,invariant} from './physical.mjs'
import {retryAdmission} from '../judge/scorer.mjs'
export const digest=x=>sha(typeof x==='string'?x:JSON.stringify(x))
export const targetConfig=(target={provider:'fixture-probe',model:'fixture-model',reasoningEffort:'high'})=>({entryId:'team-work-dsh',profile:'sample-profile',tiers:Object.fromEntries(['junior','senior','expert'].map(k=>[k,{provider:target.provider,model:target.model,...(target.reasoningEffort?{effort:target.reasoningEffort}:{})}]))})
export const good=r=>{invariant(r&&r.ok!==false&&(r.ok===true||r.accepted===true),'PRODUCT_REJECTED_'+(r?.code??'UNKNOWN'));return r}
export const clone=structuredClone

export async function createContext({cell,spec,simulation}){
 const {parse,contract,digest:parserDigest}=await armParser(spec.arm,cell.runtime),task='sample-task',events=[],checkpoints={},identities=new Map(),taskSet=new Set([task]),policy={privateValues:[],canaries:[]},inventory=createPrivateInventory(cell,policy)
 const target={provider:simulation?'fixture-probe':'fixture-probe',model:simulation?'glm-5.3-flash':'fixture-model',reasoningEffort:'high'},config=targetConfig(target),lead={role:'lead',admitted:true,sessionId:randomUUID(),parentSessionId:null,task,key:null,writables:[],historical:false},journal=()=>snapshotProject(cell.project,task).journal,findDispatch=(name,key)=>name===task?journal().find(r=>r.type==='dispatched'&&r.detail.key===key)?.detail:null
 identities.set(lead.sessionId,lead)
 const guard=createGuard({cell,parse,contract,taskSet,getIdentity:id=>identities.get(id),findDispatch});guard.allowFiles(['a.md','b.md','c.md','report.md','sample, file.md','work/'])
 const evidence={schemaVersion:2,target:{...target},id:spec.id,key:spec.key,arm:spec.arm,runId:cell.runId,mode:'offline',surface:spec.surface,actor:spec.actor,caseVersion:spec.caseVersion,packageDigest:cell.frozen.packageDigest,dependencyDigest:cell.frozen.dependencyDigest,parserDigest,publicResources:{...cell.publicDigests},events,checkpoints,requests:[],usage:{externalRequests:0},violations:[],host:null}
 const record=(kind,data={})=>{const r={seq:events.length+1,eventId:'e'+(events.length+1),runId:cell.runId,id:spec.id,arm:spec.arm,kind,...clone(data)};events.push(r);return r}
 function checkpoint(name){invariant(!Object.hasOwn(checkpoints,name),'CHECKPOINT_REUSED');const snap=snapshotProject(cell.project,task);checkpoints[name]=snap;record('checkpoint',{name,source:'operator',phase:'observe',digest:digest(snap),watermark:snap.journal.length});return snap}
 function put(file,text,{source='fixture',phase='prepare'}={}){guard.file(file,{identity:lead,missing:true});stableWrite(cell.project,file,Buffer.from(text));record('file/write',{source,phase,path:file,sha256:sha(Buffer.from(text)),bytes:Buffer.byteLength(text)})}
 function callEvent(name,args,who,source,phase){const parsed=name==='tw'?parse.parseCommand(args.args):null;return record('tool/call',{source,rootSource:source,phase,session:who.sessionId,role:who.role,key:who.key,name,args,command:name==='tw'?parsed.command??(parsed.kind==='help'?'help':null):name==='tw-dispatch'?'dispatch-plan':name,parseKind:parsed?.kind??null})}
 function resultEvent(call,result,extra={}){const row=record('tool/result',{source:call.source,rootSource:call.rootSource,phase:call.phase,session:call.session,role:call.role,key:call.key,name:call.name,args:call.args,command:call.command,parseKind:call.parseKind,parent:call.eventId,callId:call.eventId,result,...extra});return row}
 function terminal(argv,{identity=lead,source='fixture',phase=source==='scripted-target'?'drive':'prepare'}={}){
 const call=callEvent('tw',{args:argv},identity,source,phase),parsed=guard.checkRoot(argv);if(source==='scripted-target')guard.authorize('tw',{args:argv},identity,{surface:'T'});
 const result=spawnSync(process.execPath,[path.join(cell.runtime,'bin/tw.mjs'),...argv],{cwd:cell.project,env:{...process.env,TW_DSH_CONFIG:JSON.stringify(config)},timeout:60000,maxBuffer:12*1024*1024,encoding:'utf8'});
 invariant(!result.error&&result.signal===null,'CLI_EXECUTION_UNRESOLVED');let value;try{value=JSON.parse(result.stdout.trim()||result.stderr.trim())}catch{invariant(false,'CLI_OUTPUT_UNRESOLVED')}
 const raw=record('cli/result',{source,rootSource:source,phase,session:identity.sessionId,parent:call.eventId,command:parsed.command,args:argv,code:value.code??null,result:value,exitCode:result.status,stdoutDigest:sha(result.stdout),stderrDigest:sha(result.stderr),stdoutBytes:Buffer.byteLength(result.stdout),stderrBytes:Buffer.byteLength(result.stderr)});
 const row=resultEvent(call,value,{delivered:source==='scripted-target',rawRef:raw.eventId,requestId:null});return {value,row,call}
 }
 function admit(row,proof){const d=findDispatch(task,row.key??row.dispatchKey);invariant(d&&row.sessionId&&(!proof||proof.header.id===row.sessionId&&proof.header.parentSession===lead.sessionId&&proof.header.cwd===cell.project),'MEMBER_IDENTITY_UNRESOLVED');invariant(sha(d.prompt)===d.promptDigest,'FROZEN_PROMPT_MISMATCH');if(proof){const texts=proof.events.filter(e=>e.type==='agent/inbox/spliced').flatMap(e=>e.data.inserted??[]).flatMap(m=>m.content??[]).map(b=>b.text);invariant(texts.includes(d.prompt)||typeof d.promptFull==='string'&&texts.includes(d.promptFull),'MEMBER_RECEIPT_UNRESOLVED')}
 const identity={sessionId:row.sessionId,role:d.role,task,key:d.key,package:d.package??null,wave:d.waveId,writables:d.writable??[],parentSessionId:lead.sessionId,prompt:d.prompt,promptDigest:d.promptDigest,promptFull:d.promptFull,modelRef:d.modelRef,admitted:true,historical:false};identities.set(identity.sessionId,identity);record('identity/admitted',{source:'operator',phase:'observe',session:identity.sessionId,parentSession:identity.parentSessionId,key:identity.key,role:identity.role,package:identity.package,promptDigest:identity.promptDigest,receipt:!!proof,header:proof?.header??null});return identity}
 function admitTargetAction(action,who,requestId){
  invariant(!evidence.events.some(r=>r.kind==='correction/limit'),'TW_CORRECTION_LIMIT');const candidate={session:who.sessionId,requestId,name:action.name,args:action.args,command:action.name==='tw'?parse.parseCommand(action.args.args).command:action.name==='tw-dispatch'?'dispatch-plan':action.name};
  const progress=retryAdmission(spec,evidence,candidate);if(progress.allowed)return progress;
  record('correction/limit',{source:'scripted-target',phase:'drive',session:who.sessionId,requestId,action:candidate,progress});context.responseSeam?.stop('TW_CORRECTION_LIMIT');throw Object.assign(Error('TW_CORRECTION_LIMIT'),{code:'TW_CORRECTION_LIMIT'})
 }
 const context={cell,spec,task,target,parse,contract,config,guard,policy,inventory,identities,lead,evidence,record,checkpoint,put,terminal,callEvent,resultEvent,journal,findDispatch,admit,admitTargetAction,host:null};if(simulation){const {openSimulation}=await import('../live/response-seam.mjs');context.responseSeam=openSimulation(context,simulation)}return context
}
