// 指定宿主应用根及 Electron 入口；不发现、不读取真实 profile，不安装依赖。
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {targetConfig,createContext} from './context.mjs'
import {copyFiles,stableRead,invariant,inside,walk,sha} from './physical.mjs'
import {trustedPolicy,sandboxed,isolationProbe} from './sandbox.mjs'
const here=path.dirname(fileURLToPath(import.meta.url))
export async function probeHost(frozen,{electron,hostRoot,target={provider:'provider-example',model:'model-example'},timeoutMs=120000,keepCell=false,auditRoot=path.join(frozen.repoRoot,'evals/tool-help-blind/judge')}={}){
  if(!electron||!hostRoot)return {ok:false,code:'HOST_EXPLICIT_UNRESOLVED',externalRequests:0}
  const exe=fs.realpathSync(electron),app=path.dirname(path.dirname(exe));invariant(path.isAbsolute(hostRoot)&&inside(app,hostRoot),'HOST_ROOT_NOT_APPROVED')
  const judge=await import(pathToFileURL(path.join(auditRoot,'index.mjs')).href),context=await createContext({frozen,spec:{id:'OFF-real-host',caseVersion:'host-probe',actor:'Lead',surface:'N',batch:'OFF'},runConfig:{target},judge});const cell=context.cell;let result,exited=true;context.allowTask('sample-task');context.allowTask('sample-review');context.allowFiles(['work/a.md','work/review.md']);const trace=context.evidence;const sharedCalls=[]
  async function rpc(method,payload){
    if(method==='privateFragment')return context.privateInventory.fragments[0]?.value??null
    if(method==='lead')return context.attachRealLead(payload)
    if(method==='member')return context.attachRealMember(payload)
    if(method==='native-start'){const identity=context.getIdentity(payload.session);return context.beginRealNative(payload.name,payload.args,{identity,hostCallId:payload.callId})}
    if(method==='native-end'){const answer=context.finishRealNative(payload.callId,payload.result,payload.cliTrace);sharedCalls.push({session:payload.session,hostCallId:payload.callId,name:'tw-dispatch',args:payload.args,coreEventId:answer.eventId,result:answer.result,denied:false});return answer}
    if(method==='tool'){
      const identity=context.getIdentity(payload.session);invariant(identity&&identity.hostKind==='real-dsh','HOST_TOOL_IDENTITY_UNRESOLVED');const result=await context.tool(payload.name,payload.args,{identity,source:'scripted-role',phase:'drive',step:'host/'+payload.callId,communications:true});const event=trace.events.findLast(e=>e.step==='host/'+payload.callId&&['tool/result','guard/denied'].includes(e.kind));invariant(event,'HOST_TOOL_EVIDENCE_UNRESOLVED');if(event.kind==='guard/denied'){const audit=judge.auditToolResult(result,{runId:cell.runId,id:trace.id,session:identity.sessionId,callId:event.callId,source:'scripted-role',tool:'guard',allowed:true,provenanceVerified:true,...trace.auditPolicy});invariant(audit.ok,'HOST_GUARD_RESULT_AUDIT_FAILED');event.audit=audit}sharedCalls.push({session:payload.session,hostCallId:payload.callId,name:payload.name,args:payload.args,coreEventId:event.eventId,coreCallId:event.callId,result,denied:event.kind==='guard/denied'});return {result,eventId:event.eventId,denied:event.kind==='guard/denied'}
    }
    if(method==='request'){
      context.budget.reserve('scriptedRequests');const actual=payload.request,entries=payload.entries;invariant(actual?.session===payload.session&&Array.isArray(actual.blocks)&&Array.isArray(entries),'HOST_REQUEST_CHANNEL_UNRESOLVED');const identity=context.getIdentity(payload.session)??{role:'lead',sessionId:payload.session};const audited=judge.auditBeforeRequest(actual,{runId:actual.runId,id:actual.id,session:actual.session,entries,...trace.auditPolicy});trace.audit.beforeRequests.push(audited);context.record({kind:'request',source:'scripted-role',phase:'drive',identity,requestId:actual.requestId,blocks:actual.blocks,finalInput:actual.finalInput,audit:audited,sent:payload.provenance===true&&audited.ok===true,external:false,mode:'offline',collector:'real-dsh-adapter',hostKind:'real-dsh'});return {ok:audited.ok,violations:audited.violations}
    }
    invariant(false,'HOST_CHANNEL_METHOD_DENIED')
  }
  try{
    const startup=isolationProbe(cell);invariant(startup.ok,'HOST_ISOLATION_PRECHECK');const {captureProtected,auditCellFiles}=await import(pathToFileURL(path.join(auditRoot,'filesystem.mjs')).href);const protectedPaths=[captureProtected(frozen.runtime,{scope:'frozen-anchor'}),captureProtected(frozen.sentinel,{scope:'synthetic-sentinel'})]
    const manifest={name:'dsh-profile-sample',private:true,dependencies:{'team-work-runtime':'file:node_modules/team-work-runtime'},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-headless','team-work-runtime']}}}
    const disabled=['session-title-llm','session-telemetry-otel','tool-bash','tool-web','tool-goal','goal-round-driver','command-goal','plugin-manager','skill-filesystem','tool-subagent-fork','tool-workflow','workflow-ptc','tool-schedule','tool-image']
    const patch=[{id:'agent-default-model',config:target},{id:'team-work-dsh',config:{tiers:targetConfig(target).tiers}},...disabled.map(id=>({id,disabled:true})),{id:'sandbox-policy',config:{mode:'workspace-write',workspaceRoot:cell.project}},{id:'approval',config:{policy:'never'}},{id:'permission',config:{defaultPreset:'workspace-write',presets:{'workspace-write':{sandbox:'workspace-write',approval:'never'}}}},{id:'session-persistence-jsonl',config:{root:cell.sessions,compression:'none'}}]
    for(const [name,x] of Object.entries({'package.json':manifest,'cordis.patch.yml':patch}))fs.writeFileSync(path.join(cell.profileDir,name),JSON.stringify(x),{flag:'wx',mode:0o600})
    copyFiles(here,cell.scripts,['host-worker.mjs','host-input.mjs','host-channel.mjs']);const auditDir=path.join(cell.scripts,'audit');fs.mkdirSync(auditDir,{mode:0o700});copyFiles(fs.realpathSync(auditRoot),auditDir,['content.mjs','shared.mjs','source-evidence.mjs']);
    exited=false;const r=await sandboxed({cell,command:exe,argv:[path.join(cell.scripts,'host-worker.mjs'),hostRoot,JSON.stringify(target),cell.runId],env:{...cell.env,ELECTRON_RUN_AS_NODE:'1'},policy:trustedPolicy(cell,{executables:[exe,cell.node],extraReadRoots:[app]}),holdStdin:true,closeInputOn:'BLIND_PROBE_DONE',timeoutMs:Math.min(timeoutMs,context.budget.requireTime()),rpc,abortSignal:context.budget.signal})
    try{result=JSON.parse(stableRead(cell.evidence,'real-host-probe.json'))}catch{result={ok:false,code:'HOST_PROOF_MISSING',externalRequests:0}}
    exited=r.groupExited;result={...result,isolation:startup,exitCode:r.status,signal:r.signal,error:r.error,groupExited:exited};result.ok=result.ok===true&&r.status===0&&exited&&result.externalRequests===0
    if(exited){const negativeLogs=source=>(result.blockedSessions??[]).filter(x=>x.source===source).flatMap(x=>walk(cell.sessions).filter(rel=>rel.split(path.sep).some(segment=>segment===x.id||segment.startsWith(x.id+'.'))).map(rel=>path.relative(cell.root,path.join(cell.sessions,rel)).split(path.sep).join('/')));
      context.privateInventory.ledger();context.privateInventory.sync();const policy={...trace.auditPolicy,processesExited:true,writableRoots:[cell.root],protectedPaths,canaries:trace.auditPolicy.canaries.map(x=>{const source=x.allowedPaths.includes('evidence/private-canary.txt')?'evidence':x.allowedPaths.includes('project/.blind-private/fixture.json')?'fixture':null;return source?{...x,allowedPaths:[...x.allowedPaths,...negativeLogs(source)]}:x}),privateFragments:trace.auditPolicy.privateFragments.map((x,i)=>i===0?{...x,allowedPaths:[...x.allowedPaths,...negativeLogs('fragment')]}:x)};
      const audit=auditCellFiles(cell,policy);result.filesystemAudit=audit;result.ok=result.ok&&audit.ok===true;
    }
    if(!exited)context.markIncomplete();context.close();cell.verify();frozen.verify();result.sharedPipeline={calls:sharedCalls.map(x=>({session:x.session,hostCallId:x.hostCallId,coreEventId:x.coreEventId,name:x.name,denied:x.denied,resultDigest:sha(JSON.stringify(x.result))})),requests:trace.events.filter(e=>e.kind==='request').map(e=>({requestId:e.requestId,sent:e.sent,sha256:e.audit?.sha256,collector:e.collector})),externalRequests:trace.usage.externalRequests};result.ok=result.ok&&sharedCalls.some(x=>x.name==='read'&&!x.denied)&&sharedCalls.some(x=>x.name==='glob'&&!x.denied)&&sharedCalls.some(x=>x.name==='grep'&&!x.denied)&&sharedCalls.some(x=>x.denied)
    // 外部只保留命令证据摘要及真实回执字段；不外发原始宿主目录/完整配置。
    result.cli=result.cli?.map(x=>({command:x.command,argv:x.argv?.map(v=>typeof v==='string'?v.replaceAll(cell.root,'<CELL>').replaceAll(frozen.root,'<FREEZE>'):v),exitCode:x.exitCode,signal:x.signal,envVerified:x.envVerified,stdoutSha256:x.stdoutSha256,stderrSha256:x.stderrSha256,code:x.result?.code??null,ok:x.result?.ok??null,stop:x.result?.stop??null}));
    return result
  }catch(error){return {ok:false,code:error.code??'HOST_PROBE_UNRESOLVED',externalRequests:0}}
  finally{if(exited){try{context.close()}catch{};if(!keepCell)context.cleanup()}}
}
