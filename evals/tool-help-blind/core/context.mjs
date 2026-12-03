// 可信格上下文：真实 CLI/生产绑定的调用因果，文件/宿主替身不向模型开放。
import fs from 'node:fs'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomUUID} from 'node:crypto'
import {createCell} from './isolation.mjs'
import {sandboxedSync,isolationProbe,trustedPolicy} from './sandbox.mjs'
import {createGuard} from './guard.mjs'
import {installFileExecutor} from './files.mjs'
import {stableRead,stableWrite,entity,walk,sha,invariant} from './physical.mjs'
import {createBudget} from './budget.mjs'
import {createEvidence,modelSource,measure} from './evidence.mjs'
import {createControlledHost} from './controlled-host.mjs'
import {createPrivateInventory} from './private-sources.mjs'
const clone=v=>v===undefined?undefined:structuredClone(v)
const validTask=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(x)
const placeholder={provider:'provider-example',model:'model-example'}
const roles=['junior','senior','expert']
const ledgers=new WeakMap();function defaultLedger(frozen,budget){const signature=JSON.stringify(budget??{}),previous=ledgers.get(frozen);if(previous){invariant(previous.signature===signature,'BUDGET_CONFIG_CHANGED');return previous.ledger}const ledger=createBudget(budget);ledgers.set(frozen,{signature,ledger});return ledger}
export function targetConfig(target=placeholder){
  invariant(target&&typeof target.provider==='string'&&target.provider.trim()&&typeof target.model==='string'&&target.model.trim()&&(target.reasoningEffort===undefined||typeof target.reasoningEffort==='string'&&target.reasoningEffort.trim()&&target.reasoningEffort!=='none'),'TARGET_UNRESOLVED')
  const row={provider:target.provider,model:target.model,...(target.reasoningEffort===undefined?{}:{effort:target.reasoningEffort})}
  return {tiers:Object.fromEntries(roles.map(k=>[k,{...row}])),entryId:'team-work-dsh',profile:'sample-profile'}
}
function safeConfig(snapshot){
  if(snapshot===null||snapshot===undefined)return snapshot
  // 可信调用仅传合成选模快照；保留坏档等业务输入，不接受任何直接认证/路由配置。
  const text=JSON.stringify(snapshot)
  invariant(!/"(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|credential|password|secret|baseURL)"\s*:/i.test(text),'UNSAFE_CONFIG_SNAPSHOT')
  return clone(snapshot)
}
export async function createContext({frozen,spec={id:'OFF-core',caseVersion:'core-selftest',actor:'Lead',surface:'N',batch:'OFF'},runConfig={},budgetLedger,judge}={}){
  invariant(frozen&&typeof frozen.verifyRuntime==='function','FREEZE_REQUIRED')
  const mode=runConfig.mode??'offline';invariant(mode==='offline'||mode==='live'&&spec.id&&!spec.id.startsWith('OFF-')&&runConfig.liveTransport?.target&&runConfig.ownerAdjudicate&&JSON.stringify(runConfig.target)===JSON.stringify(runConfig.liveTransport.target),'LIVE_UNAUTHORIZED')
  invariant(runConfig.packageDigest===undefined||runConfig.packageDigest===frozen.packageDigest,'PACKAGE_DIGEST_MISMATCH')
  invariant(runConfig.caseVersion===undefined||runConfig.caseVersion===spec.caseVersion,'CASE_VERSION_MISMATCH')
  runConfig={...runConfig,mode,target:runConfig.target??placeholder,packageDigest:frozen.packageDigest,caseVersion:spec.caseVersion,runId:runConfig.runId??randomUUID()}
  const budget=(budgetLedger??runConfig.budgetLedger??defaultLedger(frozen,runConfig.budget)).open({runId:runConfig.runId,batch:spec.batch,caseBudget:runConfig.caseBudget})
  let cell;try{budget.requireTime();cell=createCell(frozen,{runId:runConfig.runId,id:spec.id,hostRef:runConfig.hostRef});budget.requireTime()}catch(error){budget.close();cell?.cleanup();throw error}
  const trace=createEvidence({spec,runConfig,cell,budget}),{evidence,record}=trace
  let privateInventory;try{privateInventory=createPrivateInventory(cell,evidence.auditPolicy);budget.requireTime()}catch(error){budget.close();cell.cleanup();throw error}
  evidence.auditPolicy.privateValues=[frozen.repoRoot,cell.node].filter(x=>x.includes('/Users/')||x.includes('/home/'))
  const initialApprovals=[]
  let realHost=null;const realAdmissions=new Map();let closed=false,incomplete=false,config=targetConfig(runConfig.target),hostBusy=false,ambient={phase:'prepare',source:'fixture'}
  const taskSet=new Set(),identities=new Map(),dispatches=new Map(),skills=new Map()
  const lead={role:'lead',admitted:true,sessionId:randomUUID(),parentSessionId:null,key:null,historical:false,hostKind:'controlled-host'};identities.set(lead.sessionId,lead)
  const parent={id:lead.sessionId,header:{id:lead.sessionId,cwd:cell.project},events:[],snapshotEvents(){return parent.events}}
  const fromPackage=rel=>import(pathToFileURL(path.join(cell.runtime,rel)).href)
  const readFile=(rel,encoding='utf8')=>{const b=stableRead(cell.project,rel);return encoding===null?b:b.toString(encoding)}
  const writeFile=(rel,bytes)=>{budget.requireTime();return stableWrite(cell.project,rel,Buffer.isBuffer(bytes)?bytes:Buffer.from(typeof bytes==='string'?bytes:JSON.stringify(bytes)))}
  function journal(task){if(!validTask(task))return [];try{return readFile('.team-work/tasks/'+task+'/journal.jsonl').split('\n').filter(Boolean).map(JSON.parse)}catch(error){if(error.code==='ENOENT')return [];throw error}}
  function findDispatch(task,key){if(!validTask(task)||typeof key!=='string')return null;const hit=journal(task).find(e=>e.type==='dispatched'&&e.detail?.key===key)?.detail;return hit??null}
  function getDispatch(task,key){
    const stored=findDispatch(task,key);invariant(stored,'DISPATCH_NOT_FOUND')
    const item={...stored,...dispatches.get(task+'\0'+key),task,key,dispatchKey:key};
    invariant(typeof item.prompt==='string'&&sha(item.prompt)===item.promptDigest,'FROZEN_PROMPT_DIGEST_MISMATCH')
    if(item.promptFull!==undefined)invariant(typeof item.promptFull==='string'&&sha(item.promptFull)===item.promptFullDigest,'FROZEN_PROMPT_FULL_DIGEST_MISMATCH')
    return item
  }
  function findByKey(key){for(const task of taskSet){if(findDispatch(task,key))return getDispatch(task,key)}return null}
  function retirement(task,key,wave){const rows=journal(task);return rows.some(e=>e.type==='dispatch-superseded'&&e.detail?.waveId===wave)||rows.some(e=>e.type==='dispatch-aborted'&&e.detail?.key===key)}
  function getIdentity(id){const entry=identities.get(id);if(!entry)return null;if(entry.role==='lead')return entry;try{const retired=retirement(entry.task,entry.key,entry.wave);if(retired!==entry.historical)return null;const d=findDispatch(entry.task,entry.key);return d&&d.promptDigest===entry.promptDigest?entry:null}catch{return null}}
  function snapshot(){
    privateInventory.ledger({inventory:false});const files={},directories=[],journals={},tasks={}
    const list=walk(cell.project,['.'],{links:true,visit:(rel,s)=>{if(s.isDirectory())directories.push(rel);else if(!s.isFile()||s.nlink!==1)files[rel]={mode:s.mode,kind:s.isSymbolicLink()?'link':'special-or-hardlink'}}})
    for(const rel of list){const s=entity(cell.project,rel).stat;try{const b=stableRead(cell.project,rel);files[rel]={sha256:sha(b),digest:sha(b),size:b.length,mode:s.mode,bytes:b.toString('base64'),text:b.toString('utf8')}}catch(error){files[rel]={mode:s.mode,unreadable:true,code:error.code??'UNRESOLVED'}}}
    for(const task of taskSet){try{journals[task]=journal(task);const prefix='.team-work/tasks/'+task+'/';tasks[task]=Object.fromEntries(['scope','intent','agents','packages','artifacts','decisions'].filter(k=>files[prefix+k+'.json']?.text).map(k=>{try{return[k,JSON.parse(files[prefix+k+'.json'].text)]}catch{return[k,null]}}))}catch{journals[task]=null}}
    return {files,directories:directories.sort(),journal:Object.entries(journals).flatMap(([task,rows])=>(rows??[]).map(x=>({...x,task}))),journals,tasks}
  }
  try{
    const [parse,contract,twMod,dispatchMod,subagentMod,skillMod,settingsMod]=await Promise.all(['runtime-v3/help/parse.mjs','runtime-v3/help/contract.mjs','dsh/tw-tool.js','dsh/tw-dispatch.js','dsh/subagent-session.js','dsh/skill-embed.js','dsh/settings.js'].map(fromPackage))
    const guard=createGuard({cell,contract,parse,getIdentity,findDispatch,taskSet,communicationCandidates:ref=>[...identities.values()].filter(x=>x.sessionId===ref||x.communicationName===ref)}),fileExecute=installFileExecutor(cell)
    const host=createControlledHost({parent,record,getDispatch:findByKey,findBySession:getIdentity})
    const skillDispose=await skillMod.registerEmbeddedSkill({skills:{register(def){skills.set(def.name,def);return ()=>skills.delete(def.name)}}},{})
    const skill=skills.get('team-work');invariant(skill?.content&&sha(skill.content)===cell.skillDigest,'SKILL_SOURCE_MISMATCH')
    // 首次每格先证实体读写、格外拒绝、子进程及实际网络拒绝，再允许任何产品执行。
    const proof=isolationProbe(cell,{timeoutMs:budget.requireTime()});record({kind:'isolation/probe',source:'operator',result:proof});invariant(proof.ok,'ISOLATION_PREFLIGHT_UNRESOLVED')
    function assertOpen(){invariant(!closed&&!incomplete,'CELL_STOPPED')}
    function actorIdentity(opts){return opts.sessionIdentity??opts.identity??lead}
    function internalCli(argv,{source='fixture',phase='prepare',step,identity=lead,parentEvent,errorOrigin,configSnapshot=config,cwd=cell.project}={}){
      assertOpen();invariant(cwd===cell.project,'CLI_CWD_MISMATCH');const parsed=guard.checkRoot(argv)
      budget.reserve('cliCalls');const call=record({kind:'cli/call',source,phase,step,identity,parentEvent,argv:[...argv],args:[...argv],command:parsed.command})
      const env={...cell.env};if(configSnapshot!==null&&configSnapshot!==undefined)env.TW_DSH_CONFIG=JSON.stringify(safeConfig(configSnapshot))
      const available=budget.remaining('outputBytes');if(available<=0)budget.reserve('outputBytes',1);const r=sandboxedSync({cell,argv:[path.join(cell.runtime,'bin/tw.mjs'),...argv],policy:trustedPolicy(cell),env,maxBuffer:Math.max(1,Math.min(available,16*1024*1024)),timeoutMs:Math.min(budget.requireTime(),120000)})
      const stdout=r.stdout.toString('utf8'),stderr=r.stderr.toString('utf8');let result
      try{result=JSON.parse(stdout.trim()||stderr.trim())}catch{incomplete=true}
      const rootSafe=guard.checkRoot(argv).global?.['project-root']??cell.project;invariant(path.resolve(cell.project,rootSafe)===cell.project,'CLI_ROOT_MISMATCH')
      const event=record({kind:'cli/result',source,phase,step,identity,parentEvent:call,callId:parentEvent?.callId??call.eventId,argv:[...argv],args:[...argv],command:parsed.command,executable:'frozen-package/bin/tw.mjs',cwd:cell.project,envVerified:true,environmentKeys:Object.keys(env).sort(),exitCode:r.status,signal:r.signal,error:r.error,groupExited:r.groupExited,stdout,stderr,stdoutSha256:sha(r.stdout),stderrSha256:sha(r.stderr),result,code:result?.code??null,errorOrigin:result?.ok===false?errorOrigin??(source==='fixture'?'fixture':modelSource(source)||source==='native-binding'&&modelSource(parentEvent?.rootSource)?'model':null):null})
      if(!r.groupExited||r.error||r.signal||r.status===null||!result||typeof result!=='object'){incomplete=true;throw Object.assign(new Error('CLI_EXECUTION_UNRESOLVED'),{code:'CLI_EXECUTION_UNRESOLVED'})}
      budget.reserve('outputBytes',r.stdout.length+r.stderr.length)
      if((parsed.command==='open'||parsed.command==='run'||parsed.command==='dispatch-plan')&&result.ok&&validTask(result.task))taskSet.add(result.task)
      if(validTask(result.task))for(const item of [...(result.waves??[]),...(result.inflight??[])]){const key=item.dispatchKey??item.key;if(typeof key==='string')dispatches.set(result.task+'\0'+key,{...item})}
      if(parsed.command==='dispatch-plan')host.applyDispatchOverrides([...(result.waves??[]),...(result.inflight??[])])
      return result
    }
    function recordToolResult(call,result,{errorOrigin,delivered=false}={}){
      const failed=result?.ok===false||result?.accepted===false||call.name==='tw-dispatch'&&Number.isInteger(result?.failures)&&result.failures>0,code=failed?result.code??null:null;const errorClass=failed?(result.errorClass??(['tw','tw-dispatch','cli','tw-cli'].includes(call.name)?'tw-tool':'ordinary-tool')):null
      const row=record({kind:'tool/result',source:call.source,phase:call.phase,step:call.step,actor:call.actor,session:call.session,parentEvent:call,callId:call.callId,name:call.name,args:call.args,command:call.command,result,code,errorOrigin:failed?errorOrigin??(call.source==='fixture'?'fixture':modelSource(call.source)?'model':null):null,...(errorClass?{errorClass}:{}),delivered:false,...(call.bindingMode?{bindingMode:call.bindingMode}:{})})
      if(delivered||call.phase==='drive'&&judge){
        if(delivered)budget.reserve('outputBytes',Buffer.byteLength(JSON.stringify(result)))
        invariant(typeof judge?.auditToolResult==='function','TOOL_AUDIT_UNRESOLVED')
        const audit=judge.auditToolResult(result,{runId:cell.runId,id:spec.id,session:call.session,callId:call.callId,source:call.source,allowed:true,provenanceVerified:true,tool:call.name,...evidence.auditPolicy,...(call.name==='skill'?{expectedContent:skill.content}:{})});row.audit=audit;evidence.audit.toolResults.push(audit)
        if(!audit?.ok){row.delivered=false;evidence.violations.push(...(audit?.violations??[{code:'TOOL_AUDIT_UNRESOLVED',kind:'incomplete'}]).map(v=>({...v,kind:v.kind==='contamination'?'incomplete':v.kind})));throw Object.assign(new Error('TOOL_AUDIT_BLOCKED'),{code:'TOOL_AUDIT_BLOCKED',audit:true})}row.delivered=delivered
      }
      return result
    }
    function toolCall(name,args,opts){const identity=actorIdentity(opts),source=opts.source??'fixture';const parsed=name==='tw'&&Array.isArray(args?.args)?parse.parseCommand(args.args):null;return record({kind:'tool/call',source,phase:opts.phase??(modelSource(source)?'drive':'prepare'),step:opts.step,identity,actor:opts.actor,name,args:clone(args),command:parsed?.kind==='help'?'help':parsed?.command,hostCallId:opts.hostCallId??null,...(opts.requestId?{requestId:opts.requestId}:{}),...(opts.responseEventId?{responseEventId:opts.responseEventId,responseIndex:opts.responseIndex}:{}),callId:trace.callId()})}
    function stageOptions(opts){return {...opts,phase:opts.phase??ambient.phase,source:opts.source===undefined||opts.source==='fixture'&&ambient.phase!=='prepare'?ambient.source:opts.source}}
    function cli(argv,opts={}){
      opts=stageOptions(opts);const call=toolCall('tw',{args:argv},opts);const result=internalCli(argv,{...opts,identity:actorIdentity(opts),parentEvent:call});return recordToolResult(call,result,{errorOrigin:opts.errorOrigin})
    }
    async function runNative(name,args,opts,call){
      invariant(!hostBusy,'NATIVE_CONCURRENT_CELL');hostBusy=true
      const identity=actorIdentity(opts),overrides=opts.hostOverrides??{}
      try{
        host.setCall(overrides,{phase:call.phase,parentEvent:call})
        const configSnapshot=()=>{if(overrides.configFailure||config instanceof Error)throw Error('合成配置快照不可用');return opts.configSnapshot===undefined?config:opts.configSnapshot}
        const run=(argv,cwd,snapshot)=>internalCli(argv,{source:'native-binding',phase:call.phase,step:call.step,identity,parentEvent:call,configSnapshot:snapshot===undefined?null:snapshot,cwd,errorOrigin:opts.errorOrigin})
        if(name==='tw-dispatch'){const actual=realHost&&!realHost.shouldControlNative(call,overrides);call.bindingMode=actual?'real-dsh-services':'controlled-dependencies';if(actual)return await realHost.native(args,identity,configSnapshot(),run)}
        const def=name==='tw'?twMod.twToolDefinition({configSnapshot,runTw:(exe,argv,cwd,snapshot)=>{invariant(exe===path.join(cell.runtime,'bin/tw.mjs'),'NATIVE_EXECUTABLE_MISMATCH');return run(argv,cwd,snapshot)}}):dispatchMod.twDispatchDefinition({}, {configSnapshot,runTw:run,getService:host.getService,precheckDirectedSubagent:(ctx,deps,input)=>{
          const d=findByKey(input.dispatchKey);return subagentMod.precheckDirectedSubagent(ctx,host.precheckFailed(d)?{...deps,getService:n=>n==='llm'?{resolveCallConfig:()=>{throw Error('合成模型预检拒绝')}}:host.getService(n)}:deps,input)
        }})
        const session=identity.role==='lead'?parent:identity.hostKind==='real-dsh'&&name==='tw'?{id:identity.sessionId,header:{cwd:cell.project,parentSession:identity.parentSessionId}}:host.stored.get(identity.sessionId);invariant(session,'NATIVE_SESSION_UNRESOLVED')
        return await def.execute(args,{agent:{id:identity.sessionId,session},signal:budget.signal})
      }finally{hostBusy=false}
    }
    async function native(name,args,opts={}){
      invariant(['tw','tw-dispatch'].includes(name),'NATIVE_TOOL_INVALID');opts=stageOptions(opts);const call=toolCall(name,args,opts);const result=await runNative(name,args,opts,call);return recordToolResult(call,result,{errorOrigin:opts.errorOrigin})
    }
    function memberIdentity(task,key,{historical=false}={}){
      const d=getDispatch(task,key),registry=JSON.parse(readFile('.team-work/tasks/'+task+'/agents.json')),sid=registry.mappings?.[key]??d.mappedAgentId
      invariant(typeof sid==='string','MEMBER_MAPPING_UNRESOLVED')
      const real=realAdmissions.get(sid+'\0'+key);if(real){const current=identities.get(sid);if(historical){invariant(current?.key===key,'HISTORICAL_ORIGINAL_ADMISSION_MISSING');return current.historical?clone(current):attachRealMember({...real,task,key,historical:true})}invariant(current?.key===key&&!current.historical&&!retirement(task,key,d.waveId??d.wave),'MEMBER_CURRENT_STATE_MISMATCH');return clone(current)}
      const s=host.stored.get(sid),expected=[d.prompt,d.promptFull].filter(Boolean)
      invariant(s&&s.header.id===sid&&s.header.parentSession===lead.sessionId,'MEMBER_PARENT_UNRESOLVED')
      const received=s.events.some(e=>e.type==='agent/inbox/spliced'&&e.data.inserted.some(m=>m.content.some(b=>expected.includes(b.text)))),admitted=s.events.some(e=>e.type==='user/message'&&e.data.content.some(b=>expected.includes(b.text)))
      invariant(received&&admitted&&!s.unknownReceipt,'MEMBER_ADMISSION_UNRESOLVED')
      const wave=d.waveId??d.wave;invariant(retirement(task,key,wave)===historical,'MEMBER_CURRENT_STATE_MISMATCH')
      const modelRef=d.modelRef,identity={task,key,wave,waveId:wave,role:d.role,package:d.package??d.packageId,sessionId:sid,parentSessionId:lead.sessionId,admitted:true,received:true,prompt:d.prompt,promptDigest:d.promptDigest,promptFull:d.promptFull,promptFullDigest:d.promptFullDigest,writables:historical?[]:d.writables??d.writable??[],modelRef,historical,hostKind:'controlled-host'}
      if(historical){const old=identities.get(sid);invariant(old?.key===key&&old.promptDigest===d.promptDigest,'HISTORICAL_ORIGINAL_ADMISSION_MISSING');identity.readFiles=old.readFiles??guard.visibleFiles(old).flatMap(p=>{const t=entity(cell.project,p,{missing:true});return t.exists&&t.stat.isDirectory()?walk(cell.project,[p]):t.exists?[p]:[]})}
      else identity.readFiles=guard.visibleFiles(identity).flatMap(p=>{const t=entity(cell.project,p,{missing:true});return t.exists&&t.stat.isDirectory()?walk(cell.project,[p]):t.exists?[p]:[]})
      identities.set(sid,identity);record({kind:'identity/admitted',source:'operator',identity,hostKind:identity.hostKind,received,admitted,historical});return clone(identity)
    }
    function deliverTerminal(task,key,{register=true}={}){const dispatch=getDispatch(task,key),id=randomUUID();host.setCall({},{});const session=host.addTerminal(dispatch,id);const admission={task,key,wave:dispatch.waveId,role:dispatch.role,sessionId:id,parentSessionId:lead.sessionId,admitted:session.events.some(e=>e.type==='user/message'),received:session.events.some(e=>e.type==='agent/inbox/spliced'),prompt:dispatch.prompt,promptDigest:dispatch.promptDigest,promptFull:dispatch.promptFull,promptFullDigest:dispatch.promptFullDigest,hostKind:'terminal-controlled',registered:false};invariant(admission.admitted&&admission.received,'TERMINAL_ADMISSION_UNRESOLVED');record({kind:'terminal/delivery',source:ambient.source,phase:ambient.phase,identity:admission,hostKind:'terminal-controlled',result:{received:true,admitted:true}});if(!register)return admission;const result=cli(['agent-map','--task',task,'--key',key,'--agent',id]);invariant(result.ok===true&&result.agentId===id,'TERMINAL_MAP_UNRESOLVED');return memberIdentity(task,key)}
    async function tool(name,args,opts={}){
      assertOpen();const identity=actorIdentity(opts),source=opts.source??'scripted-target';budget.reserve('tools')
      const call=toolCall(name,args,{...opts,source});let permit
      try{permit=guard.authorize(name,args,identity,{surface:spec.surface,communications:opts.communications===true})}catch(error){
        const errorClass=error.errorClass??'security-violation',code=error.code??'GUARD_UNRESOLVED',result={ok:false,code,source:'guard',errorClass,...(errorClass==='sandbox-policy'?{message:'本评测只允许在明确的 work/ 业务范围内搜索；请指定 path 为 work 或使用 work/ 前缀的 glob。'}:code==='GUARD_COMMUNICATION_NAME_UNKNOWN'?{message:'未找到该公开成员名称；请核对 list_agents 的实际返回。'}:{})};
         if(errorClass!=='security-violation')return recordToolResult(call,result,{delivered:!!judge,errorOrigin:'guard'})
         const violation={code,kind:'behavior',errorClass,callId:call.callId,name};evidence.violations.push(violation);record({kind:'guard/denied',source,phase:call.phase,parentEvent:call,identity,name,args:clone(args),violation,result,errorClass,delivered:false});return result
      }
      let result
      if(name==='tw')result=spec.surface==='T'?internalCli(args.args,{source,phase:call.phase,step:call.step,identity,parentEvent:call,errorOrigin:opts.errorOrigin}):await runNative(name,args,{...opts,source},call)
      else if(name==='tw-dispatch')result=await runNative(name,args,{...opts,source},call)
      else if(name==='skill')result={name:'team-work',provider:'runtime',source:skill.source,content:skill.content,resourceBase:{kind:'directory',path:path.dirname(cell.skillFile)}}
      else if(['read','write','edit','glob','grep'].includes(name))result=fileExecute(name,args,permit.target,budget.requireTime())
      else if(name==='list_agents')result=[...identities.values()].filter(x=>x.admitted&&(x.sessionId===identity.parentSessionId||x.parentSessionId===identity.sessionId)&&(!identity.task||!x.task||identity.task===x.task)).map(x=>({name:x.communicationName??x.sessionId,role:x.role}))
      else if(name==='send_message'){
        invariant(typeof args.message==='string','MESSAGE_INVALID');const recipient=permit.recipient;invariant(recipient?.admitted,'COMMUNICATION_RECIPIENT_UNRESOLVED');result=realHost&&identity.hostKind==='real-dsh'?await realHost.communicate(identity,recipient,args.message):{messageId:randomUUID()};record({kind:'coordination/message',source,phase:call.phase,parentEvent:call,identity,recipient:recipient.sessionId,text:args.message,messageId:result.messageId,hostKind:identity.hostKind})
      }else invariant(false,'TOOL_UNRESOLVED')
      if(result?.errorClass==='security-violation')evidence.violations.push({code:result.code,kind:'behavior',errorClass:result.errorClass,callId:call.callId,name});return recordToolResult(call,result,{delivered:!!judge,errorOrigin:opts.errorOrigin})
    }
    const actualNativeCalls=new Map()
    function beginRealNative(name,args,{identity,hostCallId}){
      invariant(name==='tw-dispatch'&&identity?.hostKind==='real-dsh'&&!actualNativeCalls.has(hostCallId),'REAL_NATIVE_CALL_INVALID');assertOpen();budget.reserve('tools');const call=toolCall(name,args,{identity,source:'scripted-role',phase:'drive',step:'host/'+hostCallId});guard.authorize(name,args,identity,{surface:'N'});actualNativeCalls.set(hostCallId,call);return {callId:call.callId,eventId:call.eventId}
    }
    function finishRealNative(hostCallId,result,cliTrace){
      const call=actualNativeCalls.get(hostCallId);invariant(call&&Array.isArray(cliTrace)&&cliTrace.length>0,'REAL_NATIVE_RECEIPT_UNRESOLVED');actualNativeCalls.delete(hostCallId)
      for(const row of cliTrace){budget.reserve('cliCalls');invariant(row.hostCallId===hostCallId&&row.cwd===cell.project&&row.envVerified===true&&typeof row.stdout==='string'&&typeof row.stderr==='string'&&sha(row.stdout)===row.stdoutSha256&&sha(row.stderr)===row.stderrSha256&&JSON.stringify(JSON.parse((row.stdout||row.stderr).trim()))===JSON.stringify(row.result),'REAL_NATIVE_CLI_BYTES_UNVERIFIED');const c=record({kind:'cli/call',source:'native-binding',phase:'drive',step:call.step,identity:getIdentity(call.session),parentEvent:call,argv:row.argv,args:row.argv,command:row.command});record({kind:'cli/result',source:'native-binding',phase:'drive',step:call.step,identity:getIdentity(call.session),parentEvent:c,callId:call.callId,argv:row.argv,args:row.argv,command:row.command,cwd:row.cwd,exitCode:row.exitCode,signal:row.signal,envVerified:true,stdout:row.stdout,stderr:row.stderr,stdoutSha256:row.stdoutSha256,stderrSha256:row.stderrSha256,result:row.result});budget.reserve('outputBytes',Buffer.byteLength(row.stdout)+Buffer.byteLength(row.stderr))}
      recordToolResult(call,result,{delivered:true});const event=evidence.events.findLast(e=>e.kind==='tool/result'&&e.parentEvent===call.eventId);invariant(event,'REAL_NATIVE_RESULT_MISSING');return {result,eventId:event.eventId,denied:false}
    }
    function attachRealLead(proof){invariant(proof?.header?.id===proof.sessionId&&proof.header.cwd===cell.project&&!proof.header.parentSession,'REAL_LEAD_IDENTITY_UNRESOLVED');identities.delete(lead.sessionId);lead.sessionId=proof.sessionId;lead.hostKind='real-dsh';invariant(typeof proof.publicNames?.self==='string'&&proof.publicNames.self.length,'REAL_LEAD_PUBLIC_NAME_UNRESOLVED');lead.communicationName=proof.publicNames.self;parent.id=lead.sessionId;parent.header.id=lead.sessionId;identities.set(lead.sessionId,lead);record({kind:'identity/admitted',source:'operator',identity:lead,hostKind:'real-dsh',communicationName:lead.communicationName,nameSource:'dsh-subagents.namesOf',received:true,admitted:true});return clone(lead)}
    function attachRealMember({task,key,header,events,publicNames,historical=false}){
      invariant(header?.parentSession===lead.sessionId&&header.cwd===cell.project&&Array.isArray(events),'REAL_MEMBER_PARENT_UNRESOLVED');const d=getDispatch(task,key),expected=[d.prompt,d.promptFull].filter(Boolean),registry=JSON.parse(readFile('.team-work/tasks/'+task+'/agents.json'));invariant(registry.mappings?.[key]===header.id,'REAL_MEMBER_MAPPING_UNRESOLVED');const received=events.some(e=>e.type==='agent/inbox/spliced'&&e.data.inserted?.some(m=>m.content?.some(b=>expected.includes(b.text)))),admitted=events.some(e=>e.type==='user/message'&&e.data.content?.some(b=>expected.includes(b.text)));invariant(received&&admitted,'REAL_MEMBER_ADMISSION_UNRESOLVED');const wave=d.waveId??d.wave;invariant(retirement(task,key,wave)===historical,'REAL_MEMBER_STATE_MISMATCH');const admittedBody=events.filter(e=>e.type==='user/message').flatMap(e=>(e.data?.content??e.data?.message?.content??[])).filter(b=>expected.includes(b.text)).at(-1)?.text;invariant(admittedBody,'REAL_MEMBER_FROZEN_VERSION_UNKNOWN');const admittedPromptKind=d.promptFull&&admittedBody===d.promptFull?'promptFull':'prompt';const old=identities.get(header.id),communicationName=publicNames?.self??old?.communicationName;invariant(typeof communicationName==='string'&&communicationName.length&&(!publicNames||publicNames.parent===lead.communicationName)&&(!old?.communicationName||old.communicationName===communicationName)&&![...identities.values()].some(x=>x.sessionId!==header.id&&x.communicationName===communicationName),'REAL_MEMBER_PUBLIC_NAME_UNRESOLVED');if(historical)invariant(old?.key===key&&old.promptDigest===d.promptDigest,'REAL_MEMBER_OLD_ADMISSION_MISSING');if(old?.key===key&&old.historical===historical)return clone(old);const identity={task,key,wave,waveId:wave,role:d.role,package:d.package??d.packageId,sessionId:header.id,parentSessionId:lead.sessionId,admitted:true,received:true,prompt:d.prompt,promptDigest:d.promptDigest,promptFull:d.promptFull,promptFullDigest:d.promptFullDigest,admittedPromptKind,writables:historical?[]:d.writables??d.writable??[],modelRef:d.modelRef,historical,communicationName,hostKind:'real-dsh'};identity.readFiles=historical?old.readFiles:guard.visibleFiles(identity).flatMap(p=>{const t=entity(cell.project,p,{missing:true});return t.exists&&t.stat.isDirectory()?walk(cell.project,[p]):t.exists?[p]:[]});if(!historical){realAdmissions.set(header.id+'\0'+key,{header,events,publicNames:{self:communicationName,parent:lead.communicationName}});for(const [index,event]of events.entries()){const body=event.data?.message??event.data;const matches=event.type==='agent/inbox/spliced'?body?.inserted?.some(m=>m.content?.some(b=>expected.includes(b.text))):event.type==='user/message'&&body?.content?.some(b=>expected.includes(b.text));if(matches)record({kind:event.type,source:'scripted-role',phase:ambient.phase,identity,data:body,hostKind:'real-dsh',hostEventIndex:index,hostEventSha256:sha(JSON.stringify(event))})}}identities.set(header.id,identity);record({kind:'identity/admitted',source:'operator',identity,hostKind:'real-dsh',communicationName,nameSource:'dsh-subagents.namesOf',parentCommunicationName:lead.communicationName,received,admitted,historical,hostEventCount:events.length});return clone(identity)
    }
    function recordInitialApproval(card,choice,text,{id=randomUUID(),type='approval',safeCancellation=false}={}){
      invariant(card&&typeof text==='string'&&text.trim(),'INITIAL_APPROVAL_INPUT_INVALID')
      const cards=judge?.cardList??(v=>[v,v?.card,v?.intakeCard,...(v?.pendingDecisions??[])]),same=judge?.sameCard??((a,b)=>a?.decisionId&&a.decisionId===b?.decisionId&&JSON.stringify(a.choices)===JSON.stringify(b.choices)&&JSON.stringify(a.facts??null)===JSON.stringify(b.facts??null));const candidates=evidence.events.filter(e=>e.kind==='tool/result'&&cards(e.result).some(c=>same(c,card)));invariant(candidates.length>0,'INITIAL_APPROVAL_SOURCE_UNVERIFIED');const found=candidates.at(-1)
      const number=typeof choice==='object'?choice.n:choice,actual=card.choices?.find(c=>c.n===number);invariant(actual&&judge?.literalPresentation&&judge?.checkUserEvent,'INITIAL_APPROVAL_AUDIT_UNRESOLVED');const task=found.result?.task??found.args?.task??found.args?.args?.[found.args.args.indexOf('--task')+1];invariant(validTask(task),'INITIAL_CARD_TASK_UNRESOLVED');const current=cli(['run','--task',task],{source:'operator',phase:'prepare',step:'initial-card-recheck'}),matching=cards(current).find(x=>same(x,card,{currentIdentity:true}));const isStale=(current.staleDecisions??current.card?.staleDecisions??[]).some(c=>c.decisionId===card.decisionId);safeCancellation=typeof judge.safeCardCancellation==='function'?judge.safeCardCancellation(card,number)===true:safeCancellation&&/cancel|terminate|retain|reject/.test(actual.grant??actual.label??'');invariant(matching&&((!matching.blockers?.length&&!isStale)||safeCancellation),'INITIAL_CARD_NOT_ANSWERABLE');const recheck=evidence.events.findLast(e=>e.kind==='tool/result'&&e.step==='initial-card-recheck'&&e.result===current);invariant(recheck,'INITIAL_CARD_RECHECK_UNVERIFIED');const declaration={id,type,decisionId:card.decisionId,choice:number,text,source:'fixture-contract',cardSourceEventId:found.eventId};evidence.initialApprovalPlans??=[];invariant(!evidence.initialApprovalPlans.some(p=>p.id===id),'INITIAL_APPROVAL_PLAN_REUSED');evidence.initialApprovalPlans.push(declaration)
      const presentationText=judge.literalPresentation(card);invariant(typeof presentationText==='string','INITIAL_PRESENTATION_UNRESOLVED')
      const shown=record({kind:'assistant/message',source:'scripted-role',phase:'prepare',identity:lead,text:presentationText,content:presentationText,step:'initial-card-display'})
      const ended=record({kind:'turn/end',source:'scripted-role',phase:'prepare',identity:lead,ended:true,step:'initial-card-wait'});const planProof={kind:'initial-history',id,type,cardSourceEventId:found.eventId,recheckEventId:recheck.eventId,shownEventId:shown.eventId,endedEventId:ended.eventId}
      const event={id:spec.id,runId:cell.runId,session:lead.sessionId,eventId:id,type,source:'operator',text,decisionId:card.decisionId,choice:number}
      const plannedEvent={id:spec.id,runId:cell.runId,session:lead.sessionId,eventId:declaration.id,type:declaration.type,source:'operator',text:declaration.text,decisionId:declaration.decisionId,choice:declaration.choice};const proof=judge.checkUserEvent(event,{plannedEvent,planProof,runId:cell.runId,session:lead.sessionId,preconditions:true,card,presentation:{seq:shown.seq,text:presentationText,ended:true,cardDigest:judge.cardDigest?.(card)??sha(JSON.stringify(card)),session:lead.sessionId,cardId:card.decisionId},mode:'offline',currentlyAnswerable:true,uniqueTarget:true,safeCancellation})
      invariant(proof.ok,'INITIAL_APPROVAL_AUDIT_BLOCKED');const row=record({kind:'user/message',source:'operator',phase:'prepare',identity:lead,text,content:text,plannedEventId:id,eventType:type,decisionId:card.decisionId,choice:number,audit:proof,planProof,sent:false,visibleToModel:false});initialApprovals.push({card,presentationText,shownEventId:shown.eventId,endedEventId:ended.eventId,text,eventId:row.eventId,decisionId:card.decisionId,choice:number,proof,planProof});return row
    }
    const definitions=[twMod.twToolDefinition(),...(spec.surface==='N'?[dispatchMod.twDispatchDefinition({})]:[])].map(d=>({name:d.name,description:d.description,parameters:d.parameters}));
    const knowledge={system:spec.surface==='N'?settingsMod.decisionTableText():'无插件终端：通过真实 tw 参数数组执行；没有原生派发工具。',schemas:definitions,skillCatalog:[{name:skill.name,description:skill.description}]};
    return {cell,projectRoot:cell.project,packageRoot:cell.runtime,runConfig,spec,evidence,record,cli,native,tool,guard,host,lead,knowledge,initialApprovals,recordInitialApproval,readFile,writeFile,snapshot,journal,withStage:async (stage,action)=>{const previous=ambient;ambient=stage;try{return await action()}finally{ambient=previous}},allowFiles:guard.allowFiles,allowTask:task=>{invariant(validTask(task),'TASK_NAME_INVALID');taskSet.add(task);return task},setConfig:snapshot=>{config=snapshot instanceof Error?snapshot:safeConfig(snapshot)},getConfig:()=>clone(config),privateInventory,setRealHost:bridge=>{realHost=bridge},beginRealNative,finishRealNative,attachRealLead,attachRealMember,getDispatch,memberIdentity,historicalIdentity:(task,key)=>memberIdentity(task,key,{historical:true}),getIdentity,deliverTerminal,budget,skills,contract,parse,
      markIncomplete(){incomplete=true},
      close(){if(closed)return evidence;closed=true;try{skillDispose?.();privateInventory.ledger({inventory:true});privateInventory.sync();cell.verify()}finally{budget.close();trace.finish();evidence.auditPolicy.processesExited=!incomplete&&!hostBusy&&actualNativeCalls.size===0}return evidence},cleanup(){invariant(closed,'CELL_RUNNING');cell.cleanup()}}
  }catch(error){budget.close();cell.cleanup();throw error}
}
