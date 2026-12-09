// 单一入口：缺省完整零模型；只有固定批次、当次人授和当前 Z1–Z7 证据齐备才启用真实认证。
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {listCases,validateRegistry,gapCases,selection} from './cases/index.mjs'
import {OFF_GROUPS} from './cases/off.mjs'
import {runVerification} from './verify/runner.mjs'
import {entity,invariant,sha,stableRead} from './core/physical.mjs'
import {implementationDigest,requestedApproval,runLiveBatch,validateCalibrationAttempt} from './live/batch.mjs'
import {TARGET,selectTarget} from './core/targets.mjs'
import {contentScanner,privatePathMarkers} from './judge/content.mjs'
export const repoRoot=path.resolve(fileURLToPath(new URL('../../',import.meta.url))),here=path.join(repoRoot,'evals/tool-help-blind')
export function registry(){return {counts:validateRegistry(),specs:listCases(),gap:gapCases,off:OFF_GROUPS}}
export function parseRunOptions(argv,env=process.env){
 const o={mode:'offline',hostRoot:env.DSH_TEST_HOST??null};const flags=new Set(),fields={'--batch':'batch','--decision-ref':'decisionRef','--offline-proof':'offlineProof','--release-summary':'releaseSummary','--calib-attempt':'calibrationAttempt','--full-attempt':'fullAttempt','--target':'targetRef'};
 for(let i=0;i<argv.length;i++){const a=argv[i];invariant(!flags.has(a),'OPTION_DUPLICATE');flags.add(a);if(['--list','--help','--calib-evidence','--unbounded-monetary','--keep-cells'].includes(a)){o[a.slice(2)]=true;continue}if(a==='--mode'){invariant(['offline','live'].includes(argv[++i]),'MODE_INVALID');o.mode=argv[i];continue}if(fields[a]){const v=argv[++i];invariant(typeof v==='string'&&v.length&&!v.startsWith('--'),'OPTION_INVALID');o[fields[a]]=v;continue}throw Object.assign(Error('OPTION_INVALID'),{code:'OPTION_INVALID'})}
 o.target=o.targetRef?selectTarget(o.targetRef):TARGET;
 invariant(!o.fullAttempt,'OLD_LIVE_ATTEMPT_READ_ONLY');validateCalibrationAttempt(o.calibrationAttempt);
 if(o.mode==='offline'){invariant(!o['keep-cells'],'CELL_RETENTION_LIVE_ONLY');invariant(!o.batch&&!o.decisionRef&&!o.offlineProof&&!o.releaseSummary&&!o.calibrationAttempt&&!o['unbounded-monetary'],'LIVE_BATCH_REQUIRED');return o}
 invariant(!o['calib-evidence']&&!!o.targetRef&&Object.hasOwn(selection,o.batch)&&o['unbounded-monetary']===true&&typeof o.decisionRef==='string'&&/^(?:intake|dec)-[a-f0-9]{6}$/.test(o.decisionRef)&&/^offline-[a-f0-9-]{36}\.json$/.test(o.offlineProof??''),'LIVE_APPROVAL_REQUIRED');
 invariant(o.batch==='remaining'?/^[a-f0-9]{64}$/.test(o.releaseSummary??''):!o.releaseSummary,'FULL_USER_RELEASE_REQUIRED');return o
}
export function outputReport(report){const base=path.join(here,'results-v2/slim');if(!fs.existsSync(base))fs.mkdirSync(base,{mode:0o700});invariant(fs.realpathSync(base)===base&&entity(base).stat.isDirectory(),'RESULTS_V2_NOT_PHYSICAL');const runId=randomUUID(),name='offline-'+runId+'.json',file=path.join(base,name),text=JSON.stringify(report)+'\n';const scanner=contentScanner({privateValues:privatePathMarkers(repoRoot,process.env.DSH_TEST_HOST,process.env.HOME,process.env.DSH_HOME,process.env.DSH_PROFILE_DIR)});invariant(scanner.scan(JSON.parse(text),{reportView:true}).length===0&&!/(?:app\.asar|api[_-]?key\s*[:=])/i.test(text),'REPORT_PRIVATE_PATH');fs.writeFileSync(file,text,{flag:'wx',mode:0o600});return {path:path.relative(repoRoot,file),sha256:sha(text)}}
async function main(){
 const o=parseRunOptions(process.argv.slice(2));if(o.help){console.log('缺省完整零模型，只写 results-v2/slim/。--target zhipu/glm-5.3 可选另目标离线；真实批次须另次实际用户裁决、当次冻结证据、明确模型与新独占预约；--calib-attempt batch-2 仅用于独立校准重跑或选择这份原件承接余批，当次许可须精确绑定 calibrationAttempt；首份及其他旧批只读。实机加 --keep-cells 保留已停且通过认证扫描的原始隔离格，终端另给本机清单及统一清理脚本；离线禁止该开关。当前任务不准外发。提供物理隔离 DSH_TEST_HOST。');return}if(o.list){console.log(JSON.stringify(registry(),null,2));return}
 invariant(o.hostRoot&&path.isAbsolute(o.hostRoot),'REAL_HOST_EXPLICIT_REQUIRED');const hostRoot=fs.realpathSync(o.hostRoot),hostRef={hostRoot};
 if(o.mode==='offline'){const before=implementationDigest(repoRoot),report=await runVerification({repoRoot,hostRef,liveTarget:o.target,notify:(id,ok)=>console.log(id,ok?'通过':'未通过')});report.implementationDigest=before;invariant(before===implementationDigest(repoRoot),'VERIFY_IMPLEMENTATION_CHANGED');const out=outputReport(report,{calibration:o['calib-evidence']===true,calibrationAttempt:o.calibrationAttempt??null,target:o.target});console.log(JSON.stringify({ok:report.ok,gates:report.gates,externalRequests:report.externalRequests,product:report.product?.suite,pack:report.product?.pack,report:out}));if(!report.ok)process.exitCode=1;return}
 const authHostRef={electron:process.env.DSH_LIVE_ELECTRON,hostRoot:process.env.DSH_LIVE_HOST_ROOT};invariant(path.isAbsolute(authHostRef.electron??'')&&path.isAbsolute(authHostRef.hostRoot??''),'LIVE_AUTH_HOST_REQUIRED');const offlineProof=JSON.parse(stableRead(path.join(here,'results-v2/slim'),o.offlineProof)),approval=requestedApproval(o.batch,o.decisionRef,o.target);
 const summary=await runLiveBatch({repoRoot,hostRef,authHostRef,offlineProof,approval,batch:o.batch,calibrationAttempt:o.calibrationAttempt,authorization:'current-profile-readonly',keepCells:o['keep-cells']===true,notifyRetention:local=>console.error(JSON.stringify({localRetention:local,note:local.cleanupAllowed?'仅本机原始现场；全部排查结束且不再使用后运行 node <cleanupScript>。':'有未确认停写或清理边界，请先核实；不要执行删除。'})),...(o.batch==='remaining'?{release:{userReleaseRef:o.decisionRef,summarySha256:o.releaseSummary}}:{}),notify:(id,v)=>console.log(JSON.stringify({id,...v}))});console.log(JSON.stringify({completed:summary.completed,batch:summary.batch,calibrationAttempt:summary.calibrationAttempt??null,stop:summary.stop,attempted:summary.rows.length,notStarted:summary.notStarted,externalRequests:summary.rows.reduce((n,r)=>n+r.usage.externalRequests,0),eligiblePairs:summary.summary.eligiblePairs}));if(!summary.completed)process.exitCode=1
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(/^[A-Z0-9_]+$/.test(e.code??'')?e.code:'VERIFY_UNRESOLVED');process.exitCode=1})
