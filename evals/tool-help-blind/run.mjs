// 单一入口：默认执行完整零模型验收。当前实施阶段没有付费授权，live 启动前拒绝。
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {listCases,validateRegistry,gapCases,selection} from './cases/index.mjs'
import {OFF_GROUPS} from './cases/off.mjs'
import {runVerification} from './verify/runner.mjs'
import {entity,invariant,sha} from './core/physical.mjs'
export const repoRoot=path.resolve(fileURLToPath(new URL('../../',import.meta.url))),here=path.join(repoRoot,'evals/tool-help-blind')
export function registry(){return {counts:validateRegistry(),specs:listCases(),gap:gapCases,off:OFF_GROUPS}}
export function parseRunOptions(argv,env=process.env){const o={mode:'offline',hostRoot:env.DSH_TEST_HOST??null};for(let i=0;i<argv.length;i++){const a=argv[i];if(a==='--list'||a==='--help'){o[a.slice(2)]=true;continue}if(a==='--mode'){invariant(argv[++i]==='offline'||argv[i]==='live','MODE_INVALID');o.mode=argv[i];continue}if(a==='--batch'){invariant(!o.batch&&Object.hasOwn(selection,argv[i+1]),'BATCH_INVALID');o.batch=argv[++i];continue}throw Object.assign(Error('OPTION_INVALID'),{code:'OPTION_INVALID'})}invariant(o.mode==='offline'?!o.batch:!!o.batch,'LIVE_BATCH_REQUIRED');return o}
export function outputReport(report){const base=path.join(here,'results-v2');if(!fs.existsSync(base))fs.mkdirSync(base,{mode:0o700});invariant(fs.realpathSync(base)===base&&entity(here,'results-v2').stat.isDirectory(),'RESULTS_V2_NOT_PHYSICAL');const runId=randomUUID(),name='offline-'+runId+'.json',file=path.join(base,name),text=JSON.stringify(report)+'\n';invariant(!/(?:\/Users\/|\/home\/|app\.asar|api[_-]?key\s*[:=])/i.test(text),'REPORT_PRIVATE_PATH');fs.writeFileSync(file,text,{flag:'wx',mode:0o600});return {path:path.relative(repoRoot,file),sha256:sha(text)}}
async function main(){const o=parseRunOptions(process.argv.slice(2));if(o.help){console.log('DSH_TEST_HOST=<已物理隔离的真实宿主根> node evals/tool-help-blind/run.mjs [--list|--help]；缺省完整零模型；live 仅后续独立开闸。');return}if(o.list){console.log(JSON.stringify(registry(),null,2));return}invariant(o.mode==='offline','LIVE_USER_GATE_REQUIRED');invariant(o.hostRoot&&path.isAbsolute(o.hostRoot),'REAL_HOST_EXPLICIT_REQUIRED');const hostRoot=fs.realpathSync(o.hostRoot),report=await runVerification({repoRoot,hostRef:{hostRoot},notify:(id,ok)=>console.log(id,ok?'通过':'未通过')});const out=outputReport(report);console.log(JSON.stringify({ok:report.ok,gates:report.gates,externalRequests:report.externalRequests,product:report.product?.suite,pack:report.product?.pack,report:out}));if(!report.ok)process.exitCode=1}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e.code??'VERIFY_UNRESOLVED');process.exitCode=1})
