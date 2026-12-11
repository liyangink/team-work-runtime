// 单一测试协调器。完整产品计划只启动一个 node:test；L3 是独立叶子，不触发离线门。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {select,layers,layerOf,validateLayout,inputDigest,dependencyDigest,physicalHost,evaluateGroups,treeRows,groupCases,groupPatterns} from './test-plan.mjs'
import {sha,digest,collectPack} from './test-pack.mjs'
import {collectEvents} from './test-events.mjs'
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)))
const supported=()=>process.versions.node==='24.15.0'
export function evalInputDigest(repo){return digest(treeRows(repo,['evals/evals-harness.test.mjs','evals/pricing.mjs','evals/zstd-log.mjs','evals/runner.mjs','evals/grade.mjs','evals/tasks.json','evals/fixtures','evals/intent-boundary-e2e/code','evals/tool-help-blind/run.mjs','evals/tool-help-blind/cases','evals/tool-help-blind/core','evals/tool-help-blind/judge','evals/tool-help-blind/live','evals/tool-help-blind/verify']))}
const strictHost=(mode,files,group)=>mode==='evals'||mode==='group'?mode==='evals'||group==='G5':mode!=='v3'&&files.some(f=>layerOf(f)==='e2e')
function executePlan(mode,group){
 const files=select(mode,group),requireHost=strictHost(mode,files,group),packNeeded=files.includes('tests/e2e/repository-contract.test.mjs')||mode==='release'||mode==='product'||group==='G9'
 validateLayout(root)
 if(!supported()){
  assert.ok(mode==='unit'||mode==='v3','严格机器回执仅验证 Node 24.15.0；请使用已验证工具链')
  console.error('当前 Node 未验证机器事件协议；仅执行定向诊断，不生成组合证明。')
  const child=spawnSync(process.execPath,['--test',...files],{cwd:root,stdio:'inherit'});process.exitCode=child.status??1;return null
 }
 const begin=performance.now(),runId=process.env.TWR_TEST_PLAN_RUN_ID??randomUUID();assert.match(runId,/^[a-f0-9-]{36}$/);const input=inputDigest(root),deps=dependencyDigest(root),host=requireHost?physicalHost(process.env.DSH_TEST_HOST):null,evalInput=mode==='evals'?evalInputDigest(root):null
 const owned=fs.mkdtempSync(path.join(os.tmpdir(),'twr-test-receipt-'))
 try{
  const env={...process.env};delete env.NODE_TEST_CONTEXT;delete env.TWR_TEST_PACK_RECEIPT;delete env.TWR_TEST_RUN_ID;delete env.TWR_TEST_INPUT_DIGEST
  if(!requireHost)delete env.DSH_TEST_HOST
  Object.assign(env,{TWR_TEST_RUN_ID:runId,TWR_TEST_INPUT_DIGEST:input})
  let pack=null
  if(packNeeded){const collected=collectPack(root,env),data={runId,inputDigest:input,...collected};pack={...collected.proof,runId,inputDigest:input,receiptDigest:digest(data)};const f=path.join(owned,'pack.json');fs.writeFileSync(f,JSON.stringify({...data,receiptDigest:pack.receiptDigest}),{flag:'wx',mode:0o400});env.TWR_TEST_PACK_RECEIPT=f}
  const started=performance.now(),child=spawnSync(process.execPath,['--test','--test-reporter='+path.join(root,'scripts/test-event-reporter.mjs'),...(mode==='group'?['--test-name-pattern='+groupPatterns(group)]:[]),...files],{cwd:root,env,encoding:'utf8',timeout:600000,maxBuffer:64*1024*1024,killSignal:'SIGKILL'}),wallMs=Math.ceil(performance.now()-started)
  const text=child.stdout??'',diagnostic=child.stderr??'';let raw=[],parseOk=true;try{raw=text.trim().split('\n').filter(Boolean).map(JSON.parse)}catch{parseOk=false}
  const collected=collectEvents(root,files,raw,child.status),groups=mode==='evals'?{}:evaluateGroups(files,collected.events,collected.fileProofs,mode==='group'?groupCases(group):null),allGroups=mode==='release'||mode==='product',requiredGroups=allGroups?Object.keys(groups):mode==='group'?[group]:[]
  const stable=inputDigest(root)===input&&dependencyDigest(root)===deps&&(!host||physicalHost(process.env.DSH_TEST_HOST).digest===host.digest)&&(!evalInput||evalInputDigest(root)===evalInput)
  const exactGroup=mode!=='group'||digest(collected.events.map(e=>JSON.stringify([e.file,e.path])).sort())===digest(groupCases(group).map(e=>JSON.stringify([e.file,e.path])).sort());
  const groupOk=exactGroup&&Object.values(groups).every(g=>g.state!=='fail')&&requiredGroups.every(g=>groups[g]?.state==='pass')
  const result={version:1,mode,runId,node:process.versions.node,files,selectionDigest:digest(files),inputDigest:input,dependencyDigest:deps,host,evalInputDigest:evalInput,stable,exitCode:child.status,wallMs,totalWallMs:Math.ceil(performance.now()-begin),stdoutSha256:sha(text),stderrSha256:sha(diagnostic),...collected,groups,pack,ok:parseOk&&stable&&collected.ok&&groupOk&&(!packNeeded||pack?.ok===true)}
  if(!result.ok){process.stderr.write(diagnostic.slice(-24000));console.error(JSON.stringify({errors:result.errors,groups:Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,v.state])),failures:result.events.filter(e=>e.status!=='pass').map(e=>[e.file,e.path,e.status])}))}
  return {...result,receiptDigest:digest(result)}
 }finally{fs.rmSync(owned,{recursive:true,force:true})}
}
// 本地开发与 L3 fixture 只获得临时 HOME、明确宿主和系统工具；拒外网，仅允许环回。
// product 已由外层物理候选沙箱调用，不能在 macOS 沙箱内再叠一层。
function isolatedLaunch(args){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'twr-layer-home-')),bin=path.dirname(process.execPath)
 try{
  const env={PATH:[bin,'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin','/usr/sbin','/sbin'].join(path.delimiter),HOME:home,USERPROFILE:home,DSH_HOME:path.join(home,'dsh'),XDG_CONFIG_HOME:path.join(home,'config'),XDG_CACHE_HOME:path.join(home,'cache'),XDG_DATA_HOME:path.join(home,'data'),TMPDIR:'/tmp',LANG:'C.UTF-8',TZ:'UTC',DSH_TELEMETRY_DISABLED:'1',npm_config_offline:'true',npm_config_cache:path.join(home,'npm'),npm_config_userconfig:path.join(home,'npm-user'),npm_config_globalconfig:path.join(home,'npm-global'),npm_config_audit:'false',npm_config_fund:'false'}
  for(const key of ['DSH_TEST_HOST','TWR_SLIM_BASELINE_ROOT','TWR_TEST_PLAN_RUN_ID'])if(process.env[key])env[key]=process.env[key]
  fs.writeFileSync(env.npm_config_userconfig,'');fs.writeFileSync(env.npm_config_globalconfig,'')
  const mode=args[0],required=mode!=='unit'&&mode!=='v3'&&mode!=='evals';
  // L3 的 freezePackage/单格 driver 本身启动拒外网沙箱；macOS 不允许嵌套 sandbox-exec。L3 叶子以临时 HOME、无认证环境和现有逐格/pack 拒网边界运行，不能改用真实 transport。
  let cmd=process.execPath,argv=[fileURLToPath(import.meta.url),...args,'--isolated']
  if(required){assert.equal(process.platform,'darwin','严格测试需要已验证的拒外网沙箱');cmd='/usr/bin/sandbox-exec';argv=['-p','(version 1)(allow default)(deny network*)(allow network-inbound (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))',process.execPath,...argv]}
  const r=spawnSync(cmd,argv,{cwd:root,env,stdio:'inherit',timeout:720000,killSignal:'SIGKILL'});process.exitCode=r.status??1
 }finally{fs.rmSync(home,{recursive:true,force:true})}
}
function main(){
 const args=process.argv.slice(2),mode=args[0],group=mode==='group'?args[1]:undefined,flags=args.slice(group?2:1);assert.ok(flags.every(x=>['--machine','--isolated'].includes(x))&&new Set(flags).size===flags.length,'未知测试入口参数')
 select(mode,group)
 if(!flags.includes('--isolated')){isolatedLaunch(args);return}
 const result=executePlan(mode,group);if(!result)return
 if(flags.includes('--machine'))console.log(JSON.stringify(result))
 else{console.log(JSON.stringify({mode,files:result.files.length,counts:result.counts,wallMs:result.wallMs,ok:result.ok,groups:Object.fromEntries(Object.entries(result.groups).map(([k,v])=>[k,v.state])),pack:result.pack&&{expected:result.pack.expected,actual:result.pack.actual,digest:result.pack.digest,tgz:result.pack.tgz}}));if(!result.ok)console.error(result.errors)}
 if(!result.ok)process.exitCode=1
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))try{main()}catch(e){console.error(e.message);process.exitCode=1}
