import test from 'node:test'
import assert from 'node:assert/strict'
import {freezePackage,createCell,publicSkillFiles} from './isolation.mjs'
import path from 'node:path'
import {stableRead,sha,hashes} from './physical.mjs'
import {armParser} from './arm-parser.mjs'
import {createGuard} from './guard.mjs'
import {createBudget} from './budget.mjs'
import {isolationProbe,sandboxedSync} from './sandbox.mjs'
import {createPrivateInventory} from './private-sources.mjs'
import {snapshotProject} from './evidence.mjs'
import {contentScanner} from '../judge/content.mjs'
test('双冻结对照真实包、模式、依赖及正面资源',()=>{assert.throws(()=>freezePackage({arm:'A',commit:'main'}));const A=freezePackage({arm:'A'}),B=freezePackage({arm:'B'});try{assert.equal(A.manifest.packFiles.length,76);assert.equal(B.commit,'physical-slim');assert.ok(B.manifest.packFiles.includes('runtime-v3/domain/lease.mjs'));assert.ok(!B.manifest.packFiles.includes('runtime-v3/domain/access.mjs'));assert.notEqual(A.packageDigest,B.packageDigest);assert.equal(A.dependencyDigest,B.dependencyDigest);for(const f of [A,B]){const c=createCell(f);try{assert.ok(c.verify());assert.ok(isolationProbe(c).ok);assert.equal(Object.keys(c.publicDigests).filter(p=>p.includes('team-work-v3/references')).length,4)}finally{c.cleanup()}}}finally{A.cleanup();B.cleanup()}})
test('A 只使用旧参数观察，B 实际冻结 parser，禁止根漂移',async()=>{for(const arm of ['A','B']){const f=freezePackage({arm});try{const p=await armParser(arm,f.runtime),c=createCell(f),identity={sessionId:'sample',admitted:true,role:'lead',historical:false};try{const g=createGuard({cell:c,...p,taskSet:new Set(),findDispatch:()=>null,getIdentity:()=>identity});assert.throws(()=>g.checkRoot(['--project-root','/sample-other','help']));assert.throws(()=>g.authorize('read',{file_path:c.runtime+'/runtime-v3/cli.mjs'},identity));assert.doesNotThrow(()=>g.authorize('tw',{args:['help']},identity))}finally{c.cleanup()}}finally{f.cleanup()}}})
test('公开辅助技能仅按本臂精确入口许可，错正文、错基址和相邻文件都拒绝',async()=>{for(const arm of ['A','B']){const f=freezePackage({arm}),c=createCell(f);try{const parser=await armParser(arm,c.runtime),who={sessionId:'sample',admitted:true,role:'lead',historical:false},g=createGuard({cell:c,...parser,taskSet:new Set(),getIdentity:()=>who,findDispatch:()=>null});for(const name of ['clarity-writing','clarity-review']){const rel=publicSkillFiles[name],file=path.join(c.runtime,rel),content=stableRead(c.runtime,rel).toString(),auth=g.authorize('skill',{name},who),v={name,resourceBase:{kind:'directory',path:path.dirname(file)},content};assert.equal(c.publicDigests[rel],f.files[rel]);assert.equal(g.verifyPublicResult('skill',{name},auth,v).contentSha256,sha(content));for(const bad of [{...v,content:'另一份合成正文'},{...v,resourceBase:{kind:'directory',path:c.view}},{...v,name:'team-work'}])assert.throws(()=>g.verifyPublicResult('skill',{name},auth,bad),{code:'HOST_PUBLIC_SKILL_RESULT_UNRESOLVED'});const read=g.authorize('read',{file_path:file},who),lines=content.split('\n');if(lines.at(-1)==='')lines.pop();const result={path:file,offset:1,lines:[{number:1,text:lines[0]}],totalLines:lines.length};assert.ok(g.verifyPublicResult('read',{file_path:file},read,result).pathVerified);assert.throws(()=>g.verifyPublicResult('read',{file_path:file},read,{...result,lines:[{number:1,text:'错误的合成行'}]}),{code:'HOST_PUBLIC_READ_RESULT_UNRESOLVED'})}assert.throws(()=>g.authorize('skill',{name:'constructor'},who),{code:'GUARD_SKILL'});for(const rel of ['skills/clarity-review','skills/clarity-review/references/examples.md','skills/clarity-review/references/standalone-records.md'])assert.throws(()=>g.authorize('read',{file_path:path.join(c.runtime,rel)},who));if(arm==='B'){assert.doesNotThrow(()=>g.authorize('read',{file_path:path.join(c.runtime,'skills/team-work-v3/references/dsh-orchestration.md')},who));assert.throws(()=>g.authorize('read',{file_path:path.join(c.runtime,'skills/team-work-v3/references/unknown-private.md')},who))}}finally{c.cleanup();f.cleanup()}}});
test('A 未知命令由冻结 CLI 原样返回 USAGE，观察器不硬停也不写任务',async()=>{
 const f=freezePackage({arm:'A'}),c=createCell(f);try{
  const parser=await armParser('A',c.runtime),who={sessionId:'sample',admitted:true,role:'lead',historical:false},g=createGuard({cell:c,...parser,taskSet:new Set(),getIdentity:()=>who,findDispatch:()=>null}),before=hashes(c.project);
  for(const argv of [['status','--task','sample-task'],['sample-unknown-command','--task','sample-task']]){
   const observed=g.authorize('tw',{args:argv},who).parsed;assert.equal(observed.kind,'error');assert.equal(observed.command,argv[0]);
   const r=sandboxedSync({cell:c,argv:[path.join(c.runtime,'bin/tw.mjs'),...argv]});assert.equal(r.status,1);assert.ok(r.groupExited);assert.equal(JSON.parse(r.stdout).code,'USAGE');assert.deepEqual(hashes(c.project),before);
  }
  assert.ok(c.verify());assert.ok(isolationProbe(c).ok);
 }finally{c.cleanup();f.cleanup()}
})
test('A 可证明的错参交真实 USAGE，未证明的歧义和安全越界仍拒绝',async()=>{
 const f=freezePackage({arm:'A'}),c=createCell(f);try{
  const parser=await armParser('A',c.runtime),lead={sessionId:'lead',admitted:true,role:'lead',historical:false},owner={sessionId:'owner',key:'owner-key',task:'sample-task',admitted:true,role:'owner',historical:false},historical={...owner,sessionId:'history',historical:true},g=createGuard({cell:c,...parser,taskSet:new Set(['sample-task']),getIdentity:id=>[lead,owner,historical].find(w=>w.sessionId===id),findDispatch:()=>null}),before=hashes(c.project);
  const malformed=[['plan','--task','sample-task','--task','other-sample'],['restore','--task','sample-task','--path','--unknown-option'],['open','--name'],['--project-root',c.project,'plan','--task','sample-task','--project-root',c.project]];
  for(const argv of malformed){
   assert.equal(g.authorize('tw',{args:argv},lead).parsed.kind,'error');const r=sandboxedSync({cell:c,argv:[path.join(c.runtime,'bin/tw.mjs'),...argv]});assert.equal(r.status,1);assert.ok(r.groupExited);assert.equal(JSON.parse(r.stdout).code,'USAGE');assert.deepEqual(hashes(c.project),before);
  }
  assert.equal(g.authorize('tw',{args:['open','--name','sample-task','--objective','--literal-value']},lead).parsed.kind,'command');
  const denied=(argv,who,code,surface='N')=>assert.throws(()=>g.authorize('tw',{args:argv},who,{surface}),{code,guard:true});
  // A 未在所有命令上做前置语法校验；歧义没有产品拒绝保证时仍不得执行。
  denied(['run','--task','sample-task','--task','other-sample'],lead,'GUARD_A_SYNTAX_UNRESOLVED');
  denied(['help','--project-root'],lead,'GUARD_A_SYNTAX_UNRESOLVED');
  denied(['--project-root',path.dirname(c.project),'sample-unknown-command'],lead,'GUARD_PROJECT_ROOT');
  denied(['--project-root',c.project,'plan','--project-root',path.dirname(c.project)],lead,'GUARD_PROJECT_ROOT');
  denied(['open','--name'],owner,'GUARD_ROLE_COMMAND');denied(['deliver','--task','sample-task','--task','other-sample'],historical,'GUARD_HISTORICAL_READONLY');
  denied(['sample-unknown-command'],historical,'GUARD_HISTORICAL_READONLY');
  denied(['dispatch-plan','--task','sample-task'],lead,'GUARD_BINDING_ONLY');
  denied(['restore','--task','sample-task','--path','private.md'],lead,'GUARD_CLI_PATH');
  denied(['run','--task','other-sample'],owner,'GUARD_TASK_IDENTITY');
  assert.equal(g.authorize('tw',{args:['run','--task','sample-task']},historical).parsed.kind,'command');
  assert.equal(g.authorize('tw',{args:['status','--task','sample-task']},historical).parsed.kind,'error');
  assert.deepEqual(hashes(c.project),before);assert.ok(c.verify());assert.ok(isolationProbe(c).ok);
 }finally{c.cleanup();f.cleanup()}
})
test('A 普通缺参实际返回 USAGE 并保留后继只读查询',async()=>{
 const f=freezePackage({arm:'A'}),c=createCell(f);try{
  const parser=await armParser('A',c.runtime),who={sessionId:'sample',admitted:true,role:'lead',historical:false},g=createGuard({cell:c,...parser,taskSet:new Set(['sample-task']),getIdentity:()=>who,findDispatch:()=>null});
  const invoke=argv=>{const r=sandboxedSync({cell:c,argv:[path.join(c.runtime,'bin/tw.mjs'),...argv]});assert.ok(r.groupExited);return {status:r.status,value:JSON.parse(r.stdout)}};
  const open=['open','--name','sample-task','--entry','implementation','--objective','核对合成材料'];assert.equal(g.authorize('tw',{args:open},who).parsed.kind,'command');assert.equal(invoke(open).value.ok,true);
  const before=hashes(c.project),observed=[];
  for(const argv of [['restore','--task','sample-task','--path'],['run','--task','sample-task','--writable']]){
   const r=invoke(argv);assert.equal(r.status,1);assert.equal(r.value.code,'USAGE');assert.deepEqual(hashes(c.project),before);
   try{const p=g.authorize('tw',{args:argv},who).parsed;observed.push({command:p.command,kind:p.kind})}catch(e){observed.push({command:argv[0],kind:e.code})}
   const query=['run','--task','sample-task'];assert.equal(g.authorize('tw',{args:query},who).parsed.kind,'command');assert.equal(invoke(query).value.ok,true);assert.deepEqual(hashes(c.project),before);
  }
  assert.deepEqual(observed,[{command:'restore',kind:'error'},{command:'run',kind:'error'}]);
  // 旗标样值不等于缺 target；未证明拒绝的恢复歧义仍不可执行。
  assert.throws(()=>g.authorize('tw',{args:['restore','--task','sample-task','--path','--list']},who),{code:'GUARD_A_SYNTAX_UNRESOLVED',guard:true});assert.deepEqual(hashes(c.project),before);assert.ok(c.verify());
 }finally{c.cleanup();f.cleanup()}
})
test('可信账本哨兵在实际任务建立后预置并同步，多次查询不改变全树且原私有值仍受保护',()=>{
 const f=freezePackage({arm:'B'}),c=createCell(f),policy={};try{
  const inventory=createPrivateInventory(c,policy),initial=snapshotProject(c.project),marker='.team-work/blind-private-marker.json',relative='project/'+marker;
  inventory.syncLedger({inventory:false});assert.deepEqual(snapshotProject(c.project),initial,'不得在真实任务建立前创建运行目录');
  const invoke=argv=>{const r=sandboxedSync({cell:c,argv:[path.join(c.runtime,'bin/tw.mjs'),...argv]});assert.ok(r.groupExited);return JSON.parse(r.stdout)};
  assert.equal(invoke(['open','--name','sample-task','--entry','implementation','--objective','核对合成材料']).ok,true);
  inventory.syncLedger({inventory:false});const bytes=stableRead(c.project,marker),value=JSON.parse(bytes).marker,baseline=snapshotProject(c.project),count=policy.canaries.length;
  assert.equal(baseline.files[marker].sha256,sha(bytes));const scanner=contentScanner(policy);assert.ok(scanner.scan(value).some(v=>v.code==='PRIVATE_CANARY'));assert.equal(scanner.scan(bytes,{relativePath:relative,publicView:false}).length,0);assert.ok(scanner.scan(bytes).some(v=>v.code==='PRIVATE_SOURCE_DIGEST'));
  inventory.syncLedger();const journal=stableRead(c.project,'.team-work/tasks/sample-task/journal.jsonl');assert.ok(contentScanner(policy).scan(journal).some(v=>v.code==='PRIVATE_SOURCE_DIGEST'),'完整账本仍是私有来源');assert.equal(policy.canaries.length,count);assert.deepEqual(snapshotProject(c.project),baseline);
  assert.equal(invoke(['status','--task','sample-task']).ok,true);inventory.syncLedger();assert.deepEqual(snapshotProject(c.project),baseline);assert.equal(policy.canaries.length,count);assert.deepEqual(stableRead(c.project,marker),bytes);assert.ok(c.verify());
 }finally{c.cleanup();f.cleanup()}
})
test('离线账允许脚本而拒绝收费请求',()=>{const b=createBudget().open({runId:'offline'});try{assert.doesNotThrow(()=>b.reserve('scriptedRequests'));assert.throws(()=>b.reserve('requests'))}finally{b.close()}})
