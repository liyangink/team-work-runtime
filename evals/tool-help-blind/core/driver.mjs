// 唯一零模型驱动：每格在实体沙箱子进程执行；宿主退出后才由外层冷取终态。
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
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url))),json=JSON.stringify
const scripts=Object.freeze(["core/physical.mjs","core/context.mjs","core/evidence.mjs","core/guard.mjs","core/private-sources.mjs","core/arm-parser.mjs","core/case-host.mjs","core/case-host-worker.mjs","core/host-worker.mjs","core/host-channel.mjs","core/host-input.mjs","core/visible-result.mjs","core/live-flow.mjs","cases/index.mjs","cases/recipes.mjs","cases/fixture.mjs","cases/main-cases.mjs","cases/member-cases.mjs","cases/recovery-cases.mjs","cases/correction-cases.mjs","cases/visibility.mjs","cases/program.mjs","cases/expectations.mjs","judge/content.mjs","judge/shared.mjs","judge/source-evidence.mjs","judge/presentation.mjs","judge/scorer.mjs","judge/user-evidence.mjs","live/owner.mjs","live/response-seam.mjs","core/budget.mjs","live/wire.mjs"])
export async function runCase(spec,{frozen,hostRef,keepCells=false,runId=randomUUID(),probe=null,simulation=null}={}){
 invariant(spec.arm===frozen.arm,'CASE_ARM_MISMATCH');invariant(spec.surface!=='N'||hostRef?.hostRoot,'REAL_HOST_EXPLICIT_REQUIRED')
 const cell=createCell(frozen,{runId,id:spec.id,hostRef}),started=performance.now(),ret={id:spec.id,runId,arm:spec.arm,caseVersion:spec.caseVersion,usage:{externalRequests:0},runStatus:'infra_incomplete'};let exited=false,launched=false
 try{
  const probeResult=isolationProbe(cell);invariant(probeResult.ok,'ISOLATION_PREFLIGHT_FAILED');copyFiles(root,cell.scripts,scripts)
  if(spec.surface==='N')for(const [name,v] of Object.entries(hostConfig(cell,{simulation:!!simulation,attachmentProbe:probe==='attachment'})))fs.writeFileSync(path.join(cell.profileDir,name),json(v),{flag:'wx',mode:0o600})
  const config={spec,probe,simulation,hostRoot:hostRef?.hostRoot??null,cell:Object.fromEntries(['root','project','profileDir','dshHome','runtime','view','publicDigests','skillDigest','skillFile','env','runId','id'].map(k=>[k,cell[k]])),frozen:{arm:frozen.arm,commit:frozen.commit,packageDigest:frozen.packageDigest,dependencyDigest:frozen.dependencyDigest,files:frozen.files}};config.cell.frozen=config.frozen
  const extraReadRoots=hostRef?[path.resolve(hostRef.hostRoot,'../..')]:[],simRoot=simulation?fs.realpathSync(simulation.directory):null;invariant(!simRoot||simulation.approval?.mode==='simulation'&&simulation.approval.decisionRef==='synthetic-zero-connection','SIMULATION_ROOT_UNRESOLVED');const policy=trustedPolicy(cell,{extraReadRoots:[...extraReadRoots,...(simRoot?[simRoot]:[])]})+(simRoot?'(allow file-write* (subpath '+json(simRoot)+'))':'')+'(deny file-write* (subpath '+json(cell.view)+'))(deny file-write* (subpath '+json(cell.scripts)+'))'
  launched=true;const result=await sandboxed({cell,argv:[path.join(cell.scripts,'core/case-host-worker.mjs'),json(config)],policy,holdStdin:spec.surface==='N',closeInputOn:'BLIND_V2_DONE',timeoutMs:probe?180000:(spec.size==='L'?720000:240000),maxBuffer:8*1024*1024});exited=result.groupExited
  let evidence;try{evidence=JSON.parse(stableRead(cell.root,'evidence/run.json'))}catch{throw Object.assign(Error('WORKER_EVIDENCE_MISSING: '+(result.error??result.status??result.signal??'unknown')), {code:'WORKER_EVIDENCE_MISSING'})}
  evidence.worker={exitCode:result.status,signal:result.signal,error:result.error,groupExited:exited,stdoutSha256:sha(result.stdout),stderrSha256:sha(result.stderr)};evidence.isolation=probeResult;evidence.frozenStable=cell.verify();evidence.terminal=snapshotProject(cell.project);
  evidence.fullAudit=verifyCellTree({cell,frozen,hostRef,root,scripts})
  evidence.sealed={events:evidence.events.length,traceDigest:digest(evidence.events),terminalDigest:digest(evidence.terminal)};evidence.usage.wallMs=Math.ceil(performance.now()-started)
  if(!exited||result.status!==0||evidence.error||!evidence.frozenStable||!evidence.fullAudit.ok){evidence.runStatus='infra_incomplete';if(!evidence.error)evidence.error='WORKER_EXIT_UNRESOLVED'}else evidence.runStatus='verified';return {evidence,ok:evidence.runStatus==='verified'}
 }catch(err){return {ok:false,evidence:{...ret,error:err.code??'CASE_UNRESOLVED',detail:String(err.message).slice(0,200),worker:{groupExited:exited}}}}
 finally{if((exited||!launched)&&!keepCells)cell.cleanup()}
}
