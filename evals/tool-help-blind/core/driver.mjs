// 唯一隔离驱动：每格在实体沙箱子进程执行；宿主退出后才由外层冷取终态。
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {createCell} from './isolation.mjs'
import {sandboxed,trustedPolicy,isolationProbe} from './sandbox.mjs'
import {copyFiles,stableRead,walk,sha,invariant,inside} from './physical.mjs'
import {snapshotProject,digest} from './context.mjs'
import {verifyCellTree} from './files.mjs'
import {hostConfig} from './host-probe.mjs'
import {auditBeforeRequest,contentScanner,privatePathMarkers} from '../judge/content.mjs'
import {bindReportPolicy} from '../judge/report.mjs'
import {createOwnerBroker} from '../live/owner.mjs'
import {limits} from '../cases/index.mjs'
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url))),json=JSON.stringify
const scripts=Object.freeze(["core/physical.mjs","core/public-resources.mjs","core/context.mjs","core/evidence.mjs","core/guard.mjs","core/private-sources.mjs","core/arm-parser.mjs","core/case-host.mjs","core/case-host-worker.mjs","core/host-worker.mjs","core/host-channel.mjs","core/host-input.mjs","core/visible-result.mjs","core/live-flow.mjs","cases/index.mjs","cases/recipes.mjs","cases/fixture.mjs","cases/main-cases.mjs","cases/member-cases.mjs","cases/recovery-cases.mjs","cases/correction-cases.mjs","cases/visibility.mjs","cases/program.mjs","cases/expectations.mjs","judge/content.mjs","judge/shared.mjs","judge/source-evidence.mjs","judge/presentation.mjs","judge/scorer.mjs","judge/user-evidence.mjs","live/owner.mjs","live/response-seam.mjs","core/budget.mjs","core/targets.mjs","live/wire.mjs"])
// 原始现场只保留在原格所在的隔离根；失败格也必须先证明进程已停且实际认证/路由标记未落盘。
// 此处不套公开报告的绝对路径规则：本地原会话本来就含其合成工作区绝对路径。
function retentionAudit(cell,privateValues){
 try{const scanner=contentScanner({privateValues}),codes=new Set(scanner.configErrors.map(x=>x.code));
  const scan=(value,relativePath)=>{for(const x of scanner.scan(value,{relativePath,publicView:false,checkGeneric:false}))codes.add(x.code)};
  const files=walk(cell.root,['.'],{visit:rel=>scan(rel)});for(const rel of files)scan(stableRead(cell.root,rel),rel);
  return {ok:codes.size===0,codes:[...codes]}
 }catch{return {ok:false,codes:['CELL_RETENTION_AUDIT_UNRESOLVED']}}
}
export async function runCase(spec,{frozen,hostRef,keepCells=false,runId=randomUUID(),probe=null,simulation=null,live=null}={}){
 invariant(spec.arm===frozen.arm,'CASE_ARM_MISMATCH');invariant(spec.surface!=='N'||hostRef?.hostRoot,'REAL_HOST_EXPLICIT_REQUIRED')
 invariant(!live||!simulation&&!probe,'LIVE_DRIVER_MODE_CONFLICT');invariant(typeof keepCells==='boolean'&&(!keepCells||!!live),'CELL_RETENTION_LIVE_ONLY');const cell=createCell(frozen,{runId,id:spec.id,hostRef}),started=performance.now(),ret={id:spec.id,runId,arm:spec.arm,caseVersion:spec.caseVersion,usage:{externalRequests:0},runStatus:'infra_incomplete'};let exited=false,launched=false,outer=null,seam=null,budget=null,attempt=null,worker=null,evidence=null;const requests=new Map();
 const privateValues=[...(live?.transport.privateValues??[]),...privatePathMarkers(frozen.repoRoot,frozen.root,hostRef?.hostRoot,hostRef?.hostRoot?path.resolve(hostRef.hostRoot,'../..'):null,cell.node,process.env.HOME,process.env.DSH_HOME,process.env.DSH_PROFILE_DIR)];
 const outcome=(evidence,ok)=>(attempt={evidence:bindReportPolicy(evidence,{cellRoot:cell.root,privateValues}),ok});
 try{
  if(live){budget=live.budget;budget.requireTime();outer={id:spec.id,arm:spec.arm,runId,mode:'live',packageDigest:frozen.packageDigest,sessionIdentity:null,auditPolicy:{writableRoots:[cell.root],privateValues:[...live.transport.privateValues,...privatePathMarkers(frozen.repoRoot,hostRef.hostRoot)]}};seam=await live.transport.open({budget,evidence:outer});}
  const probeResult=isolationProbe(cell);invariant(probeResult.ok,'ISOLATION_PREFLIGHT_FAILED');copyFiles(root,cell.scripts,scripts)
  if(spec.surface==='N')for(const [name,v] of Object.entries(hostConfig(cell,{simulation,attachmentProbe:probe==='attachment',liveTarget:live?.transport.target??null})))fs.writeFileSync(path.join(cell.profileDir,name),json(v),{flag:'wx',mode:0o600})
  const config={spec,probe,simulation,liveTarget:live?.transport.target??null,hostRoot:hostRef?.hostRoot??null,cell:Object.fromEntries(['root','project','profileDir','dshHome','runtime','view','publicDigests','skillDigest','skillFile','env','runId','id'].map(k=>[k,cell[k]])),frozen:{arm:frozen.arm,commit:frozen.commit,packageDigest:frozen.packageDigest,dependencyDigest:frozen.dependencyDigest,files:frozen.files}};config.cell.frozen=config.frozen
  const extraReadRoots=hostRef?[path.resolve(hostRef.hostRoot,'../..')]:[],simRoot=simulation?fs.realpathSync(simulation.directory):null;invariant(!simRoot||simulation.approval?.mode==='simulation'&&simulation.approval.decisionRef==='synthetic-zero-connection','SIMULATION_ROOT_UNRESOLVED');const policy=trustedPolicy(cell,{extraReadRoots:[...extraReadRoots,...(simRoot?[simRoot]:[])]})+(simRoot?'(allow file-write* (subpath '+json(simRoot)+'))':'')+'(deny file-write* (subpath '+json(cell.view)+'))(deny file-write* (subpath '+json(cell.scripts)+'))'
  const adjudicate=live?createOwnerBroker({directory:live.reviewDirectory,reviewerRef:live.reviewerRef}):null;
  // 只允许固定方法；不将认证或裁判材料挂入子进程文件/环境。绑定同一实际目标会话，外层再核 wire。
  const rpc=live?async(method,payload)=>{
   if(method==='finish')return true;
   if(method==='stop'){seam.stop(/^[A-Z0-9_]+$/.test(payload.reason)?payload.reason:'LIVE_WORKER_STOP');return true}
   budget.requireTime();
   if(method==='adjudicate')return adjudicate(payload,{evidence:outer,budget});
   if(method==='chargeTool'){invariant(outer.sessionIdentity?.sessionId===payload.session,'LIVE_TOOL_SESSION_MISMATCH');budget.reserve('tools');return seam.chargeTool(payload.session)}
   invariant(method==='respond','LIVE_RPC_METHOD_DENIED');const {actual,approved,identity,requestRow}=payload;
   invariant(identity?.admitted&&identity.role===spec.actor.toLowerCase()&&identity.sessionId===actual.session&&actual.runId===runId&&actual.id===spec.id&&requestRow.source==='model'&&requestRow.requestId===actual.requestId&&!requests.has(actual.requestId)&&(!outer.sessionIdentity||outer.sessionIdentity.sessionId===identity.sessionId),'LIVE_TARGET_SESSION_MISMATCH');
   outer.sessionIdentity??=identity;const audit=auditBeforeRequest(actual,{runId,id:spec.id,session:identity.sessionId,entries:approved,...outer.auditPolicy});if(!audit.ok)outer.logicalAuditRefusals=[...(outer.logicalAuditRefusals??[]),{requestRef:sha(actual.requestId),codes:[...new Set(audit.violations.map(v=>v.code))]}];invariant(audit.ok&&audit.sha256===requestRow.rawSha256,'LIVE_LOGICAL_AUDIT_BLOCKED');requests.set(actual.requestId,requestRow);
   const response=await seam.respond(payload);return {response,row:{sent:requestRow.sent,external:requestRow.external,usage:requestRow.usage,responseSha256:requestRow.responseSha256,finishReason:requestRow.finishReason}};
  }:undefined;
  launched=true;const result=await sandboxed({cell,rpc,abortSignal:budget?.signal,argv:[path.join(cell.scripts,'core/case-host-worker.mjs'),json(config)],policy,holdStdin:spec.surface==='N',closeInputOn:'BLIND_V2_DONE',timeoutMs:budget?budget.requireTime():probe?180000:limits[spec.size].minutes*60000,maxBuffer:8*1024*1024});exited=result.groupExited;worker={exitCode:result.status,signal:result.signal,error:result.error,groupExited:exited,stdoutSha256:sha(result.stdout),stderrSha256:sha(result.stderr)};
  try{evidence=JSON.parse(stableRead(cell.root,'evidence/run.json'))}catch{throw Object.assign(Error('WORKER_EVIDENCE_MISSING: '+(result.error??result.status??result.signal??'unknown')), {code:'WORKER_EVIDENCE_MISSING'})}
  if(live){await seam.close();seam=null;for(const row of evidence.events.filter(r=>r.kind==='request'&&r.source==='model')){const booked=requests.get(row.requestId);if(booked){invariant(row.wireSha256===booked.wireSha256&&row.session===booked.session,'LIVE_REQUEST_MIRROR_MISMATCH');Object.assign(row,{sent:booked.sent,external:booked.external,...(booked.usage?{usage:booked.usage}:{}),...(booked.responseSha256?{responseSha256:booked.responseSha256,finishReason:booked.finishReason}:{})})}}evidence.accounting=outer.accounting;evidence.accountingMode='live';evidence.egress=outer.egress??null;evidence.responseLedger=outer.responseLedger;evidence.logicalAuditRefusals=outer.logicalAuditRefusals??[];evidence.usage.externalRequests=[...requests.values()].filter(q=>q.sent&&q.external).length}
  evidence.worker=worker;evidence.isolation=probeResult;evidence.frozenStable=cell.verify();evidence.terminal=snapshotProject(cell.project,evidence.task??'sample-task');
  evidence.fullAudit=verifyCellTree({cell,frozen,hostRef,root,scripts,privateValues:live?.transport.privateValues??[]})
  evidence.sealed={events:evidence.events.length,traceDigest:digest(evidence.events),terminalDigest:digest(evidence.terminal)};evidence.usage.wallMs=Math.ceil(performance.now()-started)
  if(!exited||result.status!==0||evidence.error||!evidence.frozenStable||!evidence.fullAudit.ok){evidence.runStatus='infra_incomplete';if(!evidence.error)evidence.error=!evidence.fullAudit.ok?'CELL_TREE_AUDIT_FAILED':'WORKER_EXIT_UNRESOLVED'}else evidence.runStatus='verified';return outcome(evidence,evidence.runStatus==='verified')
  }catch(err){if(seam){try{seam.stop(err.code??'CASE_UNRESOLVED');await seam.close()}catch{};seam=null}return outcome({...ret,mode:live?'live':'offline',target:live?.transport.target??null,usage:{externalRequests:[...requests.values()].filter(r=>r.sent&&r.external).length,wallMs:Math.ceil(performance.now()-started)},...(outer?{accounting:outer.accounting,egress:outer.egress??null,responseLedger:outer.responseLedger,logicalAuditRefusals:outer.logicalAuditRefusals??[],accountingMode:'live'}:{}),error:err.code??'CASE_UNRESOLVED',detail:evidence?.detail,closeDetail:evidence?.closeDetail,worker:worker??{groupExited:exited}},false)}
 finally{
  if(seam)await seam.close();
  if(exited||!launched){
   if(keepCells&&attempt){const audit=retentionAudit(cell,live.transport.privateValues??[]);if(audit.ok)attempt.retention={status:'retained',root:cell.root,caseId:spec.id,runId};
    else{cell.cleanup();attempt.retention={status:'discarded',caseId:spec.id,runId,codes:audit.codes};attempt.ok=false;attempt.evidence.runStatus='infra_incomplete';attempt.evidence.error??='CELL_RETENTION_AUDIT_FAILED'}
   }else cell.cleanup()
  }else if(keepCells&&attempt)attempt.retention={status:'unresolved',root:cell.root,caseId:spec.id,runId};
 }
}
