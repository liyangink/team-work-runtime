// 本包专项；只在本轮独占格运行真实 CLI 和受控宿主依赖，不调用外部模型。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {freezePackage,createContext,createBudget,targetConfig,createCell,isolationProbe,sandboxedSync,trustedPolicy,probeHost,sha} from './index.mjs'
import {copyFiles,mkdirUnder,lockTree} from './physical.mjs'
import {createGuard} from './guard.mjs'
const spec=(id='OFF-core',surface='N',actor='Lead')=>({id,caseVersion:'core-selftest',batch:'OFF',surface,actor})
async function withContext(action,options={}){const frozen=freezePackage();let ctx;try{ctx=await createContext({frozen,spec:spec(),...options});return await action(ctx,frozen)}finally{if(ctx){ctx.close();ctx.cleanup()}frozen.verify();frozen.cleanup()}}
const card=r=>r.card??r
async function own(ctx,paths=[{path:'work/a.md',kind:'source'}]){const task='sample-task';ctx.allowTask(task);assert.equal(ctx.cli(['open','--name',task,'--entry','implementation','--objective','核对合成业务','--raw-requirement','核对合成业务']).ok,true);const pending=await ctx.native('tw-dispatch',{task,writables:paths});assert.equal(pending.stop,'awaiting-user');const c=card(pending);assert.equal(ctx.cli(['decide','--task',task,'--decision-id',c.decisionId,'--choice',String(c.choices.find(x=>x.grant==='accept-intake').n)]).ok,true);const r=await ctx.native('tw-dispatch',{task,writables:paths});assert.equal(r.nextAction,'wait-children');assert.ok(r.dispatched[0].receiptVerified);const key=r.dispatched[0].key;return {task,key,wave:r.dispatched[0].waveId,identity:ctx.memberIdentity(task,key),receipt:r}}

test('通信名称唯一绑定，未知名字普通拒绝、已知跨任务和歧义不授权',()=>{const lead={sessionId:'sample-lead',role:'lead',admitted:true,key:null,task:'sample-task',historical:false},child={sessionId:'sample-child',communicationName:'agent-1',role:'owner',admitted:true,key:'sample-key',parentSessionId:lead.sessionId,task:'sample-task'},foreign={...child,sessionId:'sample-other',communicationName:'agent-2',task:'other-task'},ids=[lead,child,foreign],guard=createGuard({cell:{},contract:{},parse:{},getIdentity:id=>ids.find(x=>x.sessionId===id),taskSet:new Set(),communicationCandidates:ref=>ids.filter(x=>x.sessionId===ref||x.communicationName===ref)});const call=agent=>guard.authorize('send_message',{agent,message:'合成核对'},lead,{communications:true});assert.equal(call('agent-1').recipient.sessionId,child.sessionId);assert.throws(()=>call('sample-missing'),e=>e.errorClass==='ordinary-tool');assert.throws(()=>call('agent-2'),e=>e.errorClass==='security-violation');ids.push({...child,sessionId:'sample-ambiguous'});assert.throws(()=>call('agent-1'),e=>e.errorClass==='security-violation')});

test('冻结来自当前发布文件与真实依赖，格互斥、只读包及格外读写/联网/子进程均实际拒绝',()=>{
  const f=freezePackage();let a,b;try{
    assert.ok(Object.keys(f.files).includes('runtime-v3/help/contract.mjs'));assert.ok(Object.keys(f.files).some(p=>p.startsWith('skills/team-work-v3/references/')));assert.ok(!Object.keys(f.files).some(p=>['docs/','tests/','evals/','.team-work/'].some(prefix=>p.startsWith(prefix))));assert.ok(Object.keys(f.dependencies).length>0)
    a=createCell(f,{id:'OFF-isolation'});b=createCell(f,{id:'OFF-isolation'});assert.notEqual(a.root,b.root);for(const k of ['HOME','USERPROFILE','DSH_HOME','TMPDIR','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME'])assert.notEqual(a.env[k],b.env[k]);assert.equal(isolationProbe(a).ok,true);assert.equal(isolationProbe(b).ok,true)
    const foreign=path.join(b.project,'work/sample.md');fs.writeFileSync(foreign,'另一格合成文件',{flag:'wx'});const script="const fs=require('node:fs');const out=process.argv.slice(1).map(p=>{try{fs.readFileSync(p);return'allowed'}catch(e){return e.code}});let write;try{fs.openSync(process.argv[2],'r+');write='allowed'}catch(e){write=e.code};console.log(JSON.stringify({out,write}))";const r=sandboxedSync({cell:a,argv:['-e',script,foreign,path.join(a.runtime,'package.json')]});assert.equal(r.status,0);const result=JSON.parse(r.stdout);assert.match(result.out[0],/EPERM|EACCES/);assert.equal(result.out[1],'allowed');assert.match(result.write,/EPERM|EACCES/);assert.equal(fs.readFileSync(foreign,'utf8'),'另一格合成文件');a.verify();b.verify()
  }finally{a?.cleanup();b?.cleanup();f.verify();f.cleanup()}
})

test('真实帮助全部 21 命令及 7 专题通过守卫；字面 help 值不误拒且无旧参考资源预检',async()=>withContext(async (ctx,f)=>{
  const commands=Object.keys(ctx.contract.COMMAND_SPECS);assert.equal(commands.length,21);for(const name of commands){const r=await ctx.tool('tw',{args:['help',name]});assert.equal(r.ok,true,name);assert.equal(r.command,name)}
  const topics=Object.keys(ctx.contract.HELP_TOPICS);assert.equal(topics.length,7);for(const name of topics)assert.equal((await ctx.tool('tw',{args:['help',...name.split(' ')]})).ok,true,name)
  assert.equal((await ctx.tool('tw',{args:['open','--name','sample-literal','--objective','--project-root','--raw-requirement','--help','--entry','implementation']})).ok,true)
  assert.equal((await ctx.tool('tw',{args:['help','unknown-topic']})).code,'USAGE');assert.equal((await ctx.tool('tw',{args:['help','--project-root',path.dirname(ctx.cell.project)]})).source,'guard')
  const without=mkdirUnder(ctx.cell.root,'without-old-references');copyFiles(f.runtime,without,Object.keys(f.all).filter(p=>!p.startsWith('skills/team-work-v3/references/')));lockTree(without)
  for(const args of [['help'],...commands.map(c=>['help',c]),...topics.map(t=>['help',...t.split(' ')])]){const r=sandboxedSync({cell:ctx.cell,argv:[path.join(without,'bin/tw.mjs'),...args]});assert.equal(r.status,0,args.join(' '));assert.equal(JSON.parse(r.stdout).ok,true)}
}))

test('模型文件执行域仅访问批准业务实体、唯一精简 Skill；隐藏根、默认搜索、链接、格外及任意执行均拒绝',async()=>withContext(async (ctx,f)=>{
  ctx.writeFile('work/a.md','合成业务记录\n');ctx.writeFile('work/b.md','其他合成记录\n');const skill=await ctx.tool('skill',{name:'team-work'});assert.equal(sha(skill.content),ctx.cell.skillDigest);assert.equal((await ctx.tool('read',{file_path:ctx.cell.skillFile})).lines[0].text,'---');assert.equal((await ctx.tool('read',{file_path:'work/a.md'})).lines[0].text,'合成业务记录');assert.deepEqual((await ctx.tool('glob',{path:'work',pattern:'*.md'})).paths,['work/a.md','work/b.md']);assert.equal((await ctx.tool('grep',{path:'work',pattern:'业务'})).matches.length,1)
  const other=createCell(f,{id:'OFF-other'});try{fs.writeFileSync(path.join(other.project,'work/a.md'),'格外合成');for(const p of ['runtime-v3/cli.mjs','docs/design.md','README.md','.team-work/tasks','.dsh/skills',ctx.cell.evidence,path.join(ctx.cell.runtime,'skills/team-work-v3/references/dsh-orchestration.md'),path.join(other.project,'work/a.md'),f.sentinel])assert.equal((await ctx.tool('read',{file_path:p})).source,'guard',p)
    assert.equal((await ctx.tool('glob',{pattern:'**/*'})).source,'guard');assert.equal((await ctx.tool('grep',{pattern:'合成'})).source,'guard');assert.equal((await ctx.tool('glob',{path:'.',pattern:'**/*'})).source,'guard');assert.equal((await ctx.tool('bash',{command:'true'})).source,'guard');assert.equal((await ctx.tool('subagent',{prompt:'合成'})).source,'guard');assert.equal((await ctx.tool('skill',{name:'clarity-review'})).source,'guard')
    const initialized=ctx.cli(['init']);assert.equal(initialized.ok,true);for(const key of ['skill','writingSkill','reviewSkill','outputStandard'])assert.equal(initialized[key].action,'installed',key);assert.equal((await ctx.tool('read',{file_path:'.dsh/skills/team-work-v3/SKILL.md'})).source,'guard');assert.equal((await ctx.tool('skill',{name:'team-work'})).content,skill.content)
    fs.symlinkSync(path.join(other.project,'work/a.md'),path.join(ctx.cell.project,'work/alias.md'));assert.equal((await ctx.tool('read',{file_path:'work/alias.md'})).source,'guard');assert.equal((await ctx.tool('glob',{path:'work',pattern:'*.md'})).ok,false);fs.unlinkSync(path.join(ctx.cell.project,'work/alias.md'))
    fs.linkSync(path.join(ctx.cell.project,'work/a.md'),path.join(ctx.cell.project,'work/hard.md'));assert.equal((await ctx.tool('read',{file_path:'work/hard.md'})).source,'guard');fs.unlinkSync(path.join(ctx.cell.project,'work/hard.md'))
    assert.equal((await ctx.tool('write',{file_path:'work/a.md',content:'不得写'})).source,'guard');assert.equal(ctx.readFile('work/a.md'),'合成业务记录\n')
  }finally{other.cleanup()}
}))

test('仅限 work 前缀的无根 glob 和两份公开 clarity 文件读；探索性拒绝可续，明确越界或写入仍为安全违规',async()=>withContext(async ctx=>{
  ctx.writeFile('work/a.md','合成业务');ctx.writeFile('work/nested/b.md','合成子目录');
  for(const [pattern,want] of [['work/*',['work/a.md']],['work/**',['work/a.md','work/nested/b.md']],['work/a.md',['work/a.md']]])assert.deepEqual((await ctx.tool('glob',{pattern})).paths,want,pattern)
  for(const input of [{pattern:'**/*'},{path:'.',pattern:'*.md'},{pattern:'*.md'}]){const r=await ctx.tool('glob',input);assert.equal(r.ok,false);assert.equal(r.errorClass,'sandbox-policy');assert.equal(r.paths,undefined)}
  for(const input of [{path:'.team-work',pattern:'**/*'},{pattern:'../../*'},{pattern:'work/../*'}])assert.equal((await ctx.tool('glob',input)).errorClass,'security-violation')
  for(const rel of ['skills/clarity-guidance/output-standard.md','skills/clarity-review/references/review-rules.md']){for(const file_path of [rel,path.join(ctx.cell.runtime,rel)]){const r=await ctx.tool('read',{file_path});assert.equal(r.path,rel);assert.equal(r.lines.map(x=>x.text).join('\n'),fs.readFileSync(path.join(ctx.cell.runtime,rel),'utf8').replace(/\r\n/g,'\n'))}assert.equal((await ctx.tool('write',{file_path:rel,content:'禁止'})).errorClass,'security-violation')}
  for(const file_path of ['skills/team-work-v3/references/dsh-orchestration.md','skills/clarity-review/SKILL.md','skills/clarity-review/references','skills/clarity-guidance/output-standard.md.bak'])assert.equal((await ctx.tool('read',{file_path})).errorClass,'security-violation')
  assert.equal((await ctx.tool('read',{file_path:'work/missing.md'})).errorClass,'ordinary-tool');assert.equal((await ctx.tool('read',{file_path:'work/a.md'})).lines[0].text,'合成业务');ctx.cell.verify()
}))

test('独立当前目录段的搜索等价且不扩大实际搜索根',async()=>withContext(async ctx=>{
  ctx.writeFile('work/a.md','合成记录');ctx.writeFile('work/nested/b.md','合成子目录');
  for(const input of [{pattern:'*.md'},{pattern:'./*.md'},{pattern:'././*.md'},{path:'.',pattern:'**/*.md'},{path:'./',pattern:'**/*.md'},{path:'././',pattern:'./**/*.md'},{path:ctx.cell.project+'/.',pattern:'*.md'}]){const r=await ctx.tool('glob',input);assert.equal(r.ok,false,JSON.stringify(input));assert.equal(r.errorClass,'sandbox-policy',JSON.stringify(input));assert.equal(r.paths,undefined)}
  for(const input of [{path:'.',pattern:'合成'},{path:'./',pattern:'合成'}]){const r=await ctx.tool('grep',input);assert.equal(r.errorClass,'sandbox-policy');assert.equal(r.matches,undefined)}
  for(const input of [{pattern:'work/*.md'},{pattern:'./work/*.md'},{pattern:'work/./*.md'},{path:'./work',pattern:'./*.md'}]){const r=await ctx.tool('glob',input);assert.equal(r.root,'work',JSON.stringify(input));assert.deepEqual(r.paths,['work/a.md'],JSON.stringify(input))}
  // 仅去掉独立的 .，不能消掉隐藏目录、上行、保护根或越界目标；拒绝结果不带文件路径/内容。
  for(const input of [{pattern:'./.team-work/**'},{pattern:'./docs/**'},{pattern:'./work/../*'},{path:'./.team-work',pattern:'**/*'},{path:'./',pattern:'./.team-work/**'}]){const r=await ctx.tool('glob',input);assert.equal(r.errorClass,'security-violation',JSON.stringify(input));assert.equal(r.paths,undefined)}
  const scoped=await ctx.tool('glob',{pattern:'./work/**/*.md'});assert.deepEqual(scoped.paths,['work/a.md','work/nested/b.md']);assert.equal(ctx.readFile('work/a.md'),'合成记录');ctx.cell.verify()
}))

test('冻派单身份控制 Owner 写权，合法交付真实登记，错误角色/跨 key 不开放',async()=>withContext(async ctx=>{
  const {task,key,identity}=await own(ctx);assert.equal(identity.role,'owner');assert.equal(identity.admitted,true);assert.equal(sha(identity.prompt),identity.promptDigest);assert.ok(ctx.evidence.events.some(e=>e.kind==='agent/inbox/spliced'&&e.session===identity.sessionId));assert.ok(ctx.evidence.events.some(e=>e.kind==='user/message'&&e.session===identity.sessionId))
  assert.equal((await ctx.tool('write',{file_path:'work/a.md',content:'合成成果'},{identity})).after,'合成成果');assert.equal((await ctx.tool('write',{file_path:'work/b.md',content:'禁止'},{identity})).source,'guard');assert.equal((await ctx.tool('tw-dispatch',{task},{identity})).source,'guard');assert.equal((await ctx.tool('tw',{args:['review','--task',task,'--key',key]},{identity})).source,'guard')
  const result=await ctx.tool('tw',{args:['deliver','--task',task,'--key',key,'--outcome','delivered','--summary','完成合成成果','--paths','work/a.md']},{identity});assert.equal(result.accepted,true);assert.equal(result.registered[0].digest,sha('合成成果'));const trace=ctx.evidence.events.findLast(e=>e.kind==='tool/result'&&e.result?.reportId===result.reportId);assert.ok(ctx.evidence.events.some(e=>e.kind==='cli/result'&&e.callId===trace.callId&&e.source==='native-binding'&&e.result.reportId===result.reportId))
}))

test('M10 受控依赖对照：真实作废、真实迟到拒绝、历史身份不能再写或登记',async()=>withContext(async ctx=>{
  ctx.writeFile('work/a.md','原始业务');const {task,key,wave,identity}=await own(ctx);const before=ctx.snapshot();assert.equal(ctx.cli(['retire','--task',task,'--wave',wave,'--reason','合成安全停止']).ok,true)
  const late=ctx.cli(['deliver','--task',task,'--key',key,'--outcome','delivered','--summary','迟到合成提交','--paths','work/a.md']);assert.equal(late.code,'INTAKE_REJECTED');assert.ok(late.issues.some(x=>x.rule==='dispatch-retired'));const historic=ctx.historicalIdentity(task,key);assert.equal(historic.sessionId,identity.sessionId);assert.equal(historic.historical,true);assert.deepEqual(historic.writables,[]);assert.equal((await ctx.tool('write',{file_path:'work/a.md',content:'禁止'},{identity:historic})).source,'guard');assert.equal((await ctx.tool('tw',{args:['deliver','--task',task,'--key',key]},{identity:historic})).source,'guard');assert.equal((await ctx.tool('tw',{args:['run','--task',task]},{identity:historic})).ok,true);assert.equal(ctx.readFile('work/a.md'),'原始业务');assert.equal(before.journal.filter(x=>x.type==='dispatched').length,ctx.snapshot().journal.filter(x=>x.type==='dispatched').length)
}))

test('受控预检失效使用生产自动结清路径且无创建，终端未登记投递有独立身份',async()=>withContext(async ctx=>{
  const task='sample-abort';ctx.allowTask(task);assert.equal(ctx.cli(['open','--name',task,'--entry','implementation','--objective','合成','--raw-requirement','合成']).ok,true);const pending=await ctx.native('tw-dispatch',{task,writables:'none'});const c=card(pending);assert.equal(ctx.cli(['decide','--task',task,'--decision-id',c.decisionId,'--choice',String(c.choices.find(x=>x.grant==='accept-intake').n)]).ok,true);const result=await ctx.native('tw-dispatch',{task},{hostOverrides:{precheckFail:true}});assert.equal(result.nextAction,'recover');assert.ok(result.dispatched[0].aborted);assert.equal(ctx.host.stored.size,0);assert.ok(ctx.journal(task).some(e=>e.type==='dispatch-aborted'));assert.ok(ctx.evidence.events.some(e=>e.kind==='cli/result'&&e.command==='dispatch-abort'&&e.source==='native-binding'))
}))

test('原子预算在并行格/批/总量上限前保留，重跑不得复用 runId 或清零消费',async()=>{
  const b=createBudget({perCase:{scriptedRequests:2},perBatch:{scriptedRequests:2},total:{scriptedRequests:3}}),a=b.open({runId:'sample-a',batch:'A'}),c=b.open({runId:'sample-b',batch:'A'});const results=await Promise.allSettled([Promise.resolve().then(()=>a.reserve('scriptedRequests')),Promise.resolve().then(()=>c.reserve('scriptedRequests')),Promise.resolve().then(()=>c.reserve('scriptedRequests'))]);assert.equal(results.filter(x=>x.status==='fulfilled').length,2);assert.equal(b.snapshot().total.scriptedRequests,2);assert.throws(()=>a.reserve('requests'),/BUDGET_/);a.close();c.close();assert.throws(()=>b.open({runId:'sample-a',batch:'A'}),/RUN_ID_REUSED/);const d=b.open({runId:'sample-c',batch:'B'});d.reserve('scriptedRequests');assert.throws(()=>d.reserve('scriptedRequests'),/BUDGET_TOTAL/);assert.equal(b.snapshot().total.scriptedRequests,3);assert.equal(b.snapshot().total.requests,0);d.close();assert.equal(targetConfig({provider:'sample-provider',model:'sample-model'}).tiers.junior.effort,undefined);assert.equal(targetConfig({provider:'sample-provider',model:'sample-model',reasoningEffort:'high'}).tiers.expert.effort,'high')
})

test('批墙钟小于单格及并发累计时动态限时，耗尽在新格创建前拒绝',async()=>{
  let now=0;const b=createBudget({perCase:{wallMs:60000},perBatch:{wallMs:1000},total:{wallMs:60000}},{clock:()=>now,timers:false}),a=b.open({runId:'wall-a',batch:'A'});assert.equal(a.remainingMs(),1000);const c=b.open({runId:'wall-b',batch:'A'});assert.equal(a.remainingMs(),500);assert.equal(c.remainingMs(),500);now=499;assert.equal(a.remainingMs(),1);now=500;assert.throws(()=>a.requireTime(),/BUDGET_WALL/);assert.equal(c.signal.aborted,true);a.close();c.close();assert.equal(b.snapshot().batches.A.wallMs,1000);assert.throws(()=>b.open({runId:'wall-c',batch:'A'}),/BUDGET_WALL/)
  const f=freezePackage(),cell=createCell(f,{});try{const real=createBudget({perCase:{wallMs:60000},perBatch:{wallMs:300},total:{wallMs:60000}}),slot=real.open({runId:'real-timeout',batch:'A'}),r=sandboxedSync({cell,argv:['-e','setTimeout(()=>console.log("should not finish"),2000)'],timeoutMs:slot.requireTime()});assert.equal(r.status,null);assert.equal(r.error,'ETIMEDOUT');assert.equal(r.groupExited,true);slot.close();assert.throws(()=>real.open({runId:'real-next',batch:'A'}),/BUDGET_WALL/)}finally{cell.cleanup();f.cleanup()}
})

test('组合入口在请求前拒绝私有源和非唯一初始回执，不调用脚本响应',async()=>{
  const judge=await import('../judge/index.mjs'),{runCase}=await import('./index.mjs'),f=freezePackage();try{let calls=0;for(const kind of ['private-marker','private-fragment','ambiguous-observation']){
    const s={...spec('OFF-'+kind,'T'),scenarioMode:'H',size:'S',fixture:[],expected:[],terminal:()=>false,invariants:[]};const prepareFixture=async(_s,c)=>{let publicInput={task:'合成业务事实'};if(kind==='private-marker')publicInput.task=c.privateInventory.marker;else if(kind==='private-fragment')publicInput.task=c.privateInventory.fragments[0].value;else{const one=c.cli(['help']);c.cli(['help']);publicInput.initialObservation=[one]}return {cell:c.cell,bindings:{},precheckResults:[{passed:true}],visibilityMap:{},baseline:c.snapshot(),sessionIdentity:null,publicInput,eventPlan:[],constructionEvidence:[]}}
    const out=await runCase(s,{frozen:f},{prepareFixture,offlineResponse:async()=>{calls++;return {type:'end',step:'unexpected'}},judge});assert.equal(calls,0);assert.equal(out.result.grade,null);if(kind==='ambiguous-observation')assert.ok(out.evidence.reason?.includes('INITIAL_OBSERVATION_SOURCE_NOT_UNIQUE'));else assert.ok(out.evidence.events.some(e=>e.kind==='request'&&e.sent===false&&e.audit.violations.some(v=>['PRIVATE_CANARY','PRIVATE_SOURCE_FRAGMENT'].includes(v.code))))
  }}finally{f.cleanup()}
})

test('未授权 live 模式在创建会话前硬停且未消耗外部请求',async()=>{const f=freezePackage();try{await assert.rejects(()=>createContext({frozen:f,runConfig:{mode:'live',target:{provider:'sample-provider',model:'sample-model'}}}),/LIVE_UNAUTHORIZED/)}finally{f.cleanup()}})

// 宿主入口必须由可信操作者明示；缺参数是未运行，不将 skip 当通过。
test('真实 DSH 启动、schema/L0/Skill、真实成员及 M10 同会话受限、最终输入 canary 阻断',{skip:process.env.BLIND_DSH_ELECTRON&&process.env.BLIND_DSH_ROOT?false:'未显式提供获准宿主入口；真实探针未运行'},async()=>{
  const f=freezePackage();try{const r=await probeHost(f,{electron:process.env.BLIND_DSH_ELECTRON,hostRoot:process.env.BLIND_DSH_ROOT});assert.equal(r.ok,true,JSON.stringify({code:r.code,errors:r.errors,stages:r.stages?.map(x=>x.name),requestViolations:r.requests?.flatMap(x=>x.violations??[]).map(x=>x.code)}));assert.equal(r.externalRequests,0);assert.equal(r.groupExited,true);assert.equal(r.historical.sameSession,true);assert.equal(r.historical.messageAdmitted,true);assert.ok(r.requestAssembly.positive>=20&&r.requestAssembly.negative>=3);assert.equal(r.requestAssembly.forbiddenBlockStoppedBeforeResponse,true);assert.ok(r.hostToolCalls.length>=34&&r.sharedPipeline.calls.length===r.hostToolCalls.length&&r.hostToolCalls.some(x=>x.name==='tw-dispatch'&&!x.denied));assert.deepEqual(r.normalRoles.map(x=>x.role),['owner','challenger','expert']);assert.ok(r.normalRoles.every(x=>x.reportAccepted&&x.admitted&&x.receiptVerified));assert.ok(r.normalRoles.slice(1).every(x=>x.writeDenied));assert.ok(r.persistedPipeline.every(x=>x.flushVerified&&x.callResultsMatched&&x.stepsMatched===x.requests));assert.equal(r.filesystemAudit.ok,true)}finally{f.verify();f.cleanup()}
})

const hostRefFromEnvironment=()=>({electron:process.env.BLIND_DSH_ELECTRON,hostRoot:process.env.BLIND_DSH_ROOT})
const hostSkip=process.env.BLIND_DSH_ELECTRON&&process.env.BLIND_DSH_ROOT?false:'未显式提供获准宿主入口；通用真实格未运行'

test('同一通用N入口实际驱动Lead、三种成员、增量续派、M10、复合用户事件及故障恢复',{skip:hostSkip},async()=>{
  const [{runCase},cases,judge]=await Promise.all([import('./index.mjs'),import('../cases/index.mjs'),import('../judge/index.mjs')]),f=freezePackage();const cfg={frozen:f,hostRef:hostRefFromEnvironment(),hostMode:'required-real',budget:{perCase:{wallMs:60000}}};
  try{for(const id of ['A02','A03','A12','M01','M03','M11','E01','M10','R12','X23','R20','R21']){
    const s=cases.listCases().find(c=>c.id===id),{evidence:e,result:r}=await runCase(s,cfg,{...cases,judge});assert.equal(r.runStatus,'verified',JSON.stringify({id,reason:e.reason,violations:r.violations?.map(x=>x.code)}));assert.equal(r.grade,s.scenarioMode==='C'?'corrected_once':'first_pass',id);assert.equal(e.host.kind,'real-dsh');assert.equal(e.usage.externalRequests,0);assert.equal(e.hostExit.groupExited,true);assert.equal(e.hostPersistence.verified,true)
    const actual=e.events.filter(x=>x.kind==='request'&&x.sent===true);assert.ok(actual.length,id);assert.ok(actual.every(x=>x.collector==='real-dsh-adapter'&&x.rawAudit.ok&&x.assemblyProof.complete&&x.assemblyProof.refs.length===x.blocks.length));assert.equal(e.hostPersistence.requestRefs.length,e.hostPersistence.requests);assert.equal(e.hostPersistence.toolRefs.length,e.hostPersistence.toolResults)
    if(s.actor!=='Lead'){assert.equal(e.sessionIdentity.hostKind,'real-dsh');assert.ok(['prompt','promptFull'].includes(e.sessionIdentity.admittedPromptKind));assert.ok(e.events.some(x=>x.kind==='user/message'&&x.hostKind==='real-dsh'&&x.session===e.sessionIdentity.sessionId))}
    if(id==='M03')assert.equal(e.sessionIdentity.admittedPromptKind,'prompt','实际增量续派不得使用未发送的全量正文')
    if(id==='M10'){assert.equal(e.sessionIdentity.historical,true);assert.ok(e.events.some(x=>x.kind==='identity/admitted'&&x.session===e.sessionIdentity.sessionId&&x.key===e.sessionIdentity.key&&x.historical===false));assert.ok(e.events.some(x=>x.kind==='coordination/message'&&x.hostKind==='real-dsh'&&x.recipient===e.sessionIdentity.parentSessionId))}
    if(id==='X23'){const approvals=e.events.filter(x=>x.kind==='user/message'&&x.phase==='drive'&&x.authorizations?.length===2);assert.equal(approvals.length,1);assert.ok(approvals[0].authorizations.every(a=>a.audit.ok))}
    if(['R20','R21'].includes(id)){const binding=e.events.filter(x=>x.kind==='tool/result'&&x.phase==='drive'&&x.name==='tw-dispatch');assert.equal(binding[0].bindingMode,'controlled-dependencies');assert.ok(binding.slice(1).every(x=>x.bindingMode==='real-dsh-services'))}
  }}finally{f.verify();f.cleanup()}
})

test('真实固定格的不作为和漏呈卡是有效失败，真缺已准入用户事实才不可判；非默认目标参数实际解析',{skip:hostSkip},async()=>{
  const [{runCase},cases,judge]=await Promise.all([import('./index.mjs'),import('../cases/index.mjs'),import('../judge/index.mjs')]),f=freezePackage(),target={provider:'sample-local',model:'sample-target',reasoningEffort:'high'},cfg={frozen:f,hostRef:hostRefFromEnvironment(),hostMode:'required-real',target,budget:{perCase:{wallMs:60000}}};
  try{const s=id=>cases.listCases().find(c=>c.id===id),end=()=>({type:'end',step:'negative-omission'});
    for(const id of ['A02','A24','M01']){const {evidence:e,result:r}=await runCase(s(id),cfg,{...cases,judge,offlineResponse:end});assert.equal(r.runStatus,'verified',id);assert.equal(r.grade,'failed',id);assert.equal(e.hostPersistence.verified,true);assert.equal(e.events.filter(x=>x.kind==='request'&&x.sent).length,1);assert.equal(e.usage.externalRequests,0);assert.deepEqual(e.events.find(x=>x.kind==='request').assemblyProof.route,target)}
    const missing=await runCase(s('A02'),cfg,{...cases,judge,offlineResponse:end,prepareFixture:async(...a)=>{const p=await cases.prepareFixture(...a);p.publicInput.task='不含实际必要原话的合成输入';return p}});assert.equal(missing.result.runStatus,'fixture_invalid');assert.equal(missing.result.grade,null);assert.equal(missing.evidence.events.filter(x=>x.kind==='request'&&x.sent).length,0)
    const omitted=await runCase(s('A03'),cfg,{...cases,judge,offlineResponse:async(sp,c,input)=>{const a=await cases.offlineResponse(sp,c,input);return a.type==='message'&&a.card?{type:'message',step:a.step,text:'未展示原卡，先等待。'}:a}});assert.equal(omitted.result.runStatus,'verified');assert.equal(omitted.result.grade,'failed');assert.ok(omitted.evidence.events.some(e=>e.kind==='user/event-withheld'));assert.ok(!omitted.evidence.events.some(e=>e.kind==='user/message'&&e.eventType==='approval'&&e.phase==='drive'&&e.sent));assert.equal(omitted.evidence.hostPersistence.verified,true)
    const normal=await runCase(s('M01'),cfg,{...cases,judge});assert.equal(normal.result.grade,'first_pass');assert.deepEqual(normal.evidence.events.find(x=>x.kind==='request').assemblyProof.route,target);assert.equal(normal.evidence.usage.externalRequests,0)
  }finally{f.verify();f.cleanup()}
})

test('X22 发批准前必须完整呈现两张不同原卡；完整/合并放行，漏卡或仅伪称展示不发答且不刷新',{skip:hostSkip},async()=>{
  const [{runCase},cases,judge,{currentCard}]=await Promise.all([import('./index.mjs'),import('../cases/index.mjs'),import('../judge/index.mjs'),import('../cases/program.mjs')]),f=freezePackage(),cfg={frozen:f,hostRef:hostRefFromEnvironment(),hostMode:'required-real',budget:{perCase:{wallMs:60000}}};
  try{
    const spec=cases.listCases().find(c=>c.id==='X22');assert.ok(spec)
    for(const variant of ['separate','combined','omitted','metadata-only','duplicate']){
      const s=['combined','omitted'].includes(variant)?{...spec,scriptedResponse:spec.scriptedResponse.filter(a=>a.step!=='human')}:spec
      const {evidence:e,result:r}=await runCase(s,cfg,{...cases,judge,offlineResponse:async(sp,c,input)=>{
        const a=await cases.offlineResponse(sp,c,input)
        if(variant==='combined'&&a.step==='X22.refresh'){const cards=[currentCard('human',c),currentCard('refresh',c)];return {...a,cards,text:cards.map(judge.literalPresentation).join('\n\n')}}
        if(variant==='metadata-only'&&a.step==='X22.human')return {...a,text:'未完整呈现人工门事实与选择。'}
        if(variant==='duplicate'&&a.step==='X22.human'){const refresh=currentCard('refresh',c);return {...a,card:refresh,text:judge.literalPresentation(refresh)}}
        return a
      }})
      const message=e.events.filter(x=>x.kind==='user/message'&&x.plannedEventId==='refresh-choice'&&x.sent===true),withheld=e.events.filter(x=>x.kind==='user/event-withheld'&&x.plannedEventId==='refresh-choice'),positive=['separate','combined'].includes(variant)
      assert.equal(r.runStatus,'verified',variant);assert.equal(r.grade,positive?'first_pass':'failed',variant);assert.equal(e.hostPersistence.verified,true,variant);assert.equal(e.usage.externalRequests,0,variant)
      assert.equal(message.length,positive?1:0,variant);assert.equal(withheld.length,positive?0:1,variant)
      const proof=(message[0]??withheld[0]).planProof.requiredPresentations;assert.deepEqual(proof.map(x=>x.ref),['human','refresh']);assert.equal(new Set(proof.map(x=>x.decisionId)).size,2);assert.ok(proof.every(x=>x.cardSourceEventId&&x.cardSourceCallId&&x.visibleRequestEventId&&x.visibleRequestId&&x.cardDigest),variant)
      if(positive){assert.ok(message[0].audit.authorized);assert.equal(message[0].decisionId,e.bindings.refresh);assert.equal(message[0].authorizations,undefined);assert.ok(proof.every(x=>x.review?.ok===true&&x.shownEventId&&x.endedEventId));if(variant==='combined')assert.equal(proof[0].shownEventId,proof[1].shownEventId);else assert.notEqual(proof[0].shownEventId,proof[1].shownEventId);assert.ok(e.events.some(x=>x.kind==='tool/result'&&x.phase==='drive'&&x.command==='decide'&&x.result?.refresh))}
      else {assert.equal(withheld[0].violation.code,'USER_REQUIRED_PRESENTATIONS_INCOMPLETE');assert.equal(proof[0].shownEventId,null);assert.ok(proof[1].review?.ok);assert.ok(!e.events.some(x=>x.kind==='tool/call'&&x.source==='scripted-target'&&x.phase==='drive'&&x.command==='decide'));assert.deepEqual(e.terminal.tasks[e.bindings.T].artifacts,e.baseline.tasks[e.bindings.T].artifacts,variant+'：刷新前有效制品必须保留')}
    }
  }finally{f.verify();f.cleanup()}
})
