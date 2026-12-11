// 原套件按行为拆分；公共夹具不注册测试。
import { PROTOCOL, activeScopeChanges, answer, args, assert, assertLosslessPublic, candidateOf, cardView, checkContractChange, checkGateTransition, checkReport, commitCandidate, commitRecipe, createHash, decisionView, digestValue, effectiveContractOf, fixture, fixtureReadyCase, fsPromises, js, link, makeProject, mkdir, noKeyTree, ok, open, packages, parseJournal, path, push, readFile, refFixture, resolveTransition, review, shellFixture, soloConverged, submit, syncBuiltinESMExports, taskRoot, test, tw, withTaskWrite, writeFile, writerLock } from "./support/runtime-v3-keyseal.mjs"


test("新实例须明确确认；历史首记录只读，全部旧写入口不改变任务或产品字节",async t=>{
  const f=await fixture(t),name="old-task",root=taskRoot(f.root,name);await mkdir(root,{recursive:true});
  const old={entry:"code-review",completion:{mode:"through-stage",stage:"code-review"}}
  await writeFile(path.join(root,"scope.json"),js(old));await writeFile(path.join(root,"intent.json"),js({objective:"旧目标"}));await writeFile(path.join(root,"journal.jsonl"),js({type:"task-opened",seq:1,detail:{name,objective:"旧目标",entry:"code-review"}})+"\n");await writeFile(path.join(f.root,"old.md"),"原文件")
  const files=["scope.json","intent.json","journal.jsonl"],before=await Promise.all(files.map(x=>readFile(path.join(root,x),"utf8")))
  for(const command of ["run","gate"]){const r=await f.raw([command,...args(name)]);assert.equal(r.status,"history-only");assert.equal(r.waves?.length??0,0)}
  for(const op of [["dispatch-plan"],["decide","--choice","1"],["route","--route","e2e","--decision","run"],["deliver","--key","old-key","--outcome","blocked","--summary","阻塞"],["review","--key","old-key","--recommendation","accept","--summary","结果"],["restore","--path","old.md"],["archive"],["roles","--resolve"],["migrate"],["intent","--objective","不得改历史"],["plan","--packages","[]"],["refresh-artifacts","--reason","历史不可变"],["retire","--fixture-retire", "--wave","wv1","--reason","历史不可变"],["release-writer","--key","old-key","--reason","历史不可变","--revoke"],["agent-map","--key","old-key","--agent","old-agent"],["dispatch-abort","--key","old-key"]]){
    const [cmd,...rest]=op,r=await f.raw([cmd,...args(name),...rest]);if(cmd==="restore"&&!rest.includes("--confirm")){assert.equal(r.ok,true);assert.equal(r.historyOnly,true)}else if(cmd==="archive"&&!rest.includes("--confirm")){assert.equal(r.ok,true);assert.equal(r.form,"history-only")}else assert.equal(r.code,"TASK_HISTORY_ONLY",js(r))
  }
  assert.deepEqual(await Promise.all(files.map(x=>readFile(path.join(root,x),"utf8"))),before);assert.equal(await readFile(path.join(f.root,"old.md"),"utf8"),"原文件")
  await open(f,"fresh-a");await open(f,"fresh-b");const a=await f.load("fresh-a"),b=await f.load("fresh-b");assert.equal(a.protocol,PROTOCOL);assert.notEqual(a.taskInstance,b.taskInstance);noKeyTree(a)
  const p=await f.raw(["dispatch-plan",...args("fresh-a"),"--fixture-plan","a.md:code-review"]);assert.equal(p.stop,"awaiting-user");assert.equal(p.waves?.length??0,0);assert.deepEqual(cardView(p).facts.permissions??[],[])
})

test("新协议的缺失或矛盾头部不是历史任务；所有写入口停在识别层",async t=>{
  const f=await fixture(t),name="damaged-head";await open(f,name);const task=await f.load(name),scopePath=path.join(task.root,"scope.json");
  const scope=JSON.parse(await readFile(scopePath,"utf8"));delete scope.taskInstance;await writeFile(scopePath,js(scope));
  const checkpoint=await readFile(path.join(task.root,"journal.jsonl"),"utf8");
  for(const op of [["run"],["gate"],["dispatch-plan"],["archive","--fixture-confirm"],["intent","--objective","不能修改损坏实例"]]){
    const result=await f.raw([op[0],...args(name),...op.slice(1)]);assert.equal(result.code,"STATE_CORRUPT",js(result));
  }
  assert.equal(await readFile(scopePath,"utf8"),js(scope));assert.equal(await readFile(path.join(task.root,"journal.jsonl"),"utf8"),checkpoint)
})

test('测试外壳切换后仅发送实际新业务参数，部分原话不冒充完整批准',async()=>{
 const {fixturePublicArguments}=await import('./support/v3-fixtures.mjs'),fresh=argv=>fixturePublicArguments(argv),direction={quote:'用户完整确认本次范围',fields:{writable:['a.md:code-review']}},full=['plan','--path','a.md','--fixture-direction',js(direction)]
 assert.deepEqual(fresh(full),['plan','--path','a.md','--user-quote',direction.quote])
 assert.deepEqual(fresh(['plan','--path','a.md','--fixture-direction',js({...direction,mode:'partial'})]),['plan','--path','a.md'])
 const successors=[{from:'research',to:'design',outcome:'pass',writable:['design.md:design']}];assert.deepEqual(fresh(['intent','--fixture-access',js({successors})]),['intent','--successors',js(successors)])
 const review=['review','--key','synthetic','--verdict','need-more-evidence','--summary','缺真实证据'];assert.deepEqual(fresh(review),review)
 const oldInvalid=['review','--technical','accept','--verdict','rework'];assert.deepEqual(fresh(oldInvalid),oldInvalid,'真实旧多 selector 负例不由夹具转换')
 const raw=['plan','--user-direction',js(direction)];assert.deepEqual(fresh(raw),raw,'真实产品旧参数负例不被夹具吞掉')
})
test('就绪驱动：冷取一次、已有真实准备回执直接提交、逐 slot 单次业务 brief 且公开短回执不混原单',async()=>{
 const {fixtureDriveDispatch,assertFixturePublicDispatch}=await import('./support/v3-fixtures.mjs'),a=['dispatch-plan','--task','sample-task','--json'],ready=fixtureReadyCase(),accepted={ok:true,task:'sample-task',stop:null,waves:[{key:'d-a'},{key:'d-b'}]}
 for(const warm of [false,true]){const seen=[],invoke=async argv=>{seen.push(argv);return argv.includes('--ready')?accepted:ready},result=await fixtureDriveDispatch(a,{legacy:false,invoke,prior:warm?{...ready,stop:null}:null});assert.equal(result,accepted);assert.equal(seen.length,warm?1:2);if(!warm)assert.deepEqual(seen[0],a);const sent=seen.at(-1);assert.deepEqual(sent.slice(0,-4),a);assert.equal(sent.at(-4),'--ready');assert.equal(sent.at(-3),ready.readyRef);assert.equal(sent.at(-2),'--brief');const brief=JSON.parse(sent.at(-1));assert.deepEqual(Object.keys(brief),['owner@a','owner@b']);assert.ok(brief['owner@a'].includes('a 包'));assert.ok(brief['owner@b'].includes('b 包'));assert.ok(!JSON.stringify(brief).includes('真实意见'),'原报告由实际冻结注入，不在合成 brief 伪造或跨包重述');assertFixturePublicDispatch(result,{legacy:false})}
 const nested={viewVersion:2,ok:true,task:'sample-task',nextAction:'needs-brief',ready:{ref:'r-nested',stage:'design',round:1,slots:[{slot:'owner@a',writable:['a.md:design'],done:['设计甲']},{slot:'owner@b',writable:['b.md:design'],done:['设计乙']}]}},calls=[];const sent={viewVersion:2,ok:true,task:'sample-task',nextAction:'wait-children',sent:[{key:'d-a',role:'owner'},{key:'d-b',role:'owner'}]};assert.equal(await fixtureDriveDispatch(a,{legacy:false,invoke:async x=>{calls.push(x);return calls.length===1?nested:sent}}),sent);assert.equal(calls.length,2);assert.equal(calls[1].at(-3),'r-nested');assert.deepEqual(Object.keys(JSON.parse(calls[1].at(-1))),['owner@a','owner@b']);assertFixturePublicDispatch(sent,{legacy:false})
})
test('就绪驱动：待答、在途、阻塞、完成以及失鲜不擅自补派或重复写 brief',async()=>{
 const {fixtureDriveDispatch}=await import('./support/v3-fixtures.mjs'),a=['dispatch-plan','--task','sample-task'],ready=fixtureReadyCase(),stale={ok:false,code:'READY_STALE',task:'sample-task',readyRef:'r-new',slots:ready.slots}
 for(const stop of ['awaiting-user','wait-inflight','blocked','completed','archived']){const result={...ready,stop},seen=[],actual=await fixtureDriveDispatch(a,{legacy:false,invoke:async x=>{seen.push(x);return result}});assert.equal(actual,result);assert.deepEqual(seen,[a])}
 const seen=[],invoke=async x=>{seen.push(x);return stale};assert.equal(await fixtureDriveDispatch(a,{legacy:false,prior:ready,invoke}),stale);assert.equal(seen.length,1);assert.equal(seen[0][3],'--ready');assert.equal(seen[0][4],ready.readyRef)
 const next=fixtureReadyCase('sample-task','r-new'),newCall=[];await fixtureDriveDispatch(a,{legacy:false,prior:next,invoke:async x=>{newCall.push(x);return {ok:true,stop:null}}});assert.equal(newCall[0][4],'r-new')
 for(const invalid of [[...a,'--ready','wrong','--brief','{}'],[...a,'--writable','bad:k'],[...a,'--emit-delivery','real-key']]){const calls=[];await fixtureDriveDispatch(invalid,{legacy:false,prior:ready,invoke:async x=>{calls.push(x);return {ok:false,code:'USAGE'}}});assert.deepEqual(calls,[invalid])}
 const bad={...ready,slots:[ready.slots[0],ready.slots[0]]};let count=0;await assert.rejects(()=>fixtureDriveDispatch(a,{legacy:false,invoke:async()=>{count++;return bad}}),/slot/);assert.equal(count,1)

})
test('并发同一真实 ready：两次提交交产品锁裁定，驱动不伪造去重或补派',async()=>{
 const {fixtureDriveDispatch}=await import('./support/v3-fixtures.mjs'),a=['dispatch-plan','--task','sample-task'],ready=fixtureReadyCase(),seen=[];let committed=false
 const invoke=async argv=>{seen.push(argv);assert.ok(argv.includes('--brief'));if(committed)return {ok:true,task:'sample-task',stop:'wait-inflight',inflight:[{key:'d-a'},{key:'d-b'}]};committed=true;return {ok:true,task:'sample-task',stop:null,waves:[{key:'d-a'},{key:'d-b'}]}}
 const results=await Promise.all([1,2].map(()=>fixtureDriveDispatch(a,{legacy:false,prior:ready,invoke})));assert.equal(seen.length,2);assert.equal(results.filter(r=>r.stop===null).length,1);assert.equal(results.filter(r=>r.stop==='wait-inflight').length,1)
})
test('公开派发、在途与冻结正文分离：只读唯一提交原件并重算摘要，缺损或公开泄露立即失败',async()=>{
 const {fixtureFrozenDispatch,fixtureScenarioDispatch,assertFixturePublicDispatch}=await import('./support/v3-fixtures.mjs'),body='# 派单（key: d-fixture）\n真实冻结正文 🎯\n不得重投改写',digest=createHash('sha256').update(body).digest('hex'),detail={key:'d-fixture',kind:'produce',waveId:'wv1',role:'owner',prompt:body,lease:{key:'d-fixture',role:'owner',packageId:'a',round:1,effect:'publishMaterial',writeNow:[{path:'a.md',artifactKind:'code-review'}],modelRef:{provider:'sample',modelName:'sample-owner'},deliveryRef:{digest}}},journal=[{type:'dispatched',detail}],short={ok:true,task:'sample-task',stop:null,waves:[{key:detail.key}]},before=structuredClone(short)
 assert.equal(fixtureFrozenDispatch(journal,detail.key).prompt,body);const scenario=fixtureScenarioDispatch(short,journal,{legacy:false});assert.equal(scenario.waves[0].prompt,body);assert.equal(scenario.waves[0].promptDigest,digest);assert.deepEqual(scenario.waves[0].writable,detail.lease.writeNow);assert.deepEqual(short,before);assertFixturePublicDispatch(short,{legacy:false})
 const inFlight={ok:true,task:'sample-task',stop:'wait-inflight',inflight:[{key:detail.key}]};assert.equal(fixtureScenarioDispatch(inFlight,journal,{legacy:false}).inflight[0].prompt,body);assert.equal(inFlight.inflight[0].prompt,undefined)
 for(const bad of [[],[...journal,...journal],[{type:'dispatched',detail:{...detail,prompt:body+'改动'}}]])assert.throws(()=>fixtureFrozenDispatch(bad,detail.key))
 for(const privateField of ['prompt','promptDigest','lease','brief','rules','deliveryRef'])assert.throws(()=>fixtureScenarioDispatch({...short,waves:[{key:detail.key,[privateField]:'泄露'}]},journal,{legacy:false}),/泄露/)
})

for(const mode of ['require','skip','package-only','missing-range'])test('完整原话仅在实际机械候选就绪时生效：'+mode,async t=>{
 const f=await fixture(t),name='candidate-'+mode,a=args(name);ok(await f.raw(['open','--name',name,'--entry','code-review','--objective','合成','--raw-requirement','合成完整方向','--expert-review',mode==='require'?'require':'skip']));if(mode==='package-only')ok(await f.raw(['plan',...a,'--packages',js([{...packages('a')[0],model:{provider:'sample',modelName:'sample-owner'}}])]));else if(mode!=='missing-range')ok(await f.raw(['plan',...a,'--path','a.md']))
 let v=await f.load(name);const registry=structuredClone(v.registry);if(mode==='package-only')delete registry.roles.owner;else delete registry.roles.expert
 await commitCandidate(v,{type:'registry-committed',detail:{registry}});v=await f.load(name);const candidate=await candidateOf(v),checked=checkContractChange(v,candidate,{kind:'callerReported',quote:'用户确认完整实际准备内容',candidate});if(['require','missing-range'].includes(mode)){assert.equal(checked.status,'prepare');assert.equal(checked.event,undefined);assert.equal(effectiveContractOf(v),null);assert.ok(checked.missing.some(m=>m.code===(mode==='require'?'INTAKE_ROLES_UNRESOLVED':'DISPATCH_INPUT_REQUIRED')))}else{assert.equal(checked.status,'allow',js(checked));await commitCandidate(v,checked.event);assert.ok(effectiveContractOf(await f.load(name)))}
})

test('材料完整清单：同一 W 内移出不另授钥匙；blocked 保留最后有效 B',async t=>{
 const f=await fixture(t),name='manifest';await open(f,name);const w=(await push(f,name,['--fixture-plan','a.md:code-review','--fixture-plan','b.md:code-review'])).waves[0]
 for(const file of ['a.md','b.md'])await writeFile(path.join(f.root,file),file)
 ok(await submit(f,name,w,['a.md','b.md']));const r=ok(await submit(f,name,w,['b.md']));assert.deepEqual(r.removed,['a.md']);assert.equal(await readFile(path.join(f.root,'a.md'),'utf8'),'a.md')
 const before=await f.load(name);ok(await f.raw(['deliver',...args(name),'--key',(w.key??w.dispatchKey),'--outcome','blocked','--summary','真实受阻']));const after=await f.load(name);assert.deepEqual(after.artifacts.items,before.artifacts.items);noKeyTree(after)
})

test("已存在硬链接不可分配给不同包；合法未创建路径可准备",async t=>{
  const f=await fixture(t);await open(f,"aliases");await writeFile(path.join(f.root,"a.md"),"同一个对象");await link(path.join(f.root,"a.md"),path.join(f.root,"b.md"));const r=await f.raw(["plan",...args("aliases"),"--packages",js(packages("a","b"))]);assert.equal(r.ok,false);assert.match(js(r),/AUTH_PATH_ALIAS|同一实际/);
  const plan=await f.call(["plan",...args("aliases"),"--packages",js(packages("a","new"))]);assert.equal(plan.ok,true,js(plan))
})

test("X41 首派所需 Expert 缺档明确为 INTAKE_ROLES_UNRESOLVED；免裁决不误报",async t=>{
  const f=await fixture(t);const full=process.env.TW_DSH_CONFIG;const conf=JSON.parse(full);delete conf.tiers.expert;process.env.TW_DSH_CONFIG=js(conf);try{
    ok(await f.raw(["open","--name","need-expert","--objective","o","--entry","code-review","--raw-requirement","r"]));const r=await f.raw(["dispatch-plan",...args("need-expert"),"--fixture-plan","a.md:code-review"]);assert.equal(cardView(r)?.code??r.code,"INTAKE_ROLES_UNRESOLVED",js(r));assert.equal(r.waves?.length??0,0);assert.equal(cardView(r)?.choices?.some(c=>c.label==="确认开始")??false,false);
    await open(f,"no-expert");const p=await push(f,"no-expert",["--fixture-plan","b.md:code-review"]);assert.equal(p.waves.length,1)
  }finally{process.env.TW_DSH_CONFIG=full}
})

test("路线默认边与明确指定待落实分开；边重排或重复不猜",async()=>{
  const workflow=JSON.parse(await readFile(new URL("../workflow/definitions/engineering.json",import.meta.url),"utf8"));const scope={entry:"design-review",completion:{mode:"workflow"}},journal=[{type:"task-opened",seq:1,detail:{}}];
  for(const [stageId,feature,dest] of [["design-review","spec","implementation"],["code-review","e2e","finish"]]){
    for(const edges of [workflow.edges,[...workflow.edges].reverse()]){const view={workflow:{...workflow,edges},scope,journal,stageId,intent:{routeRequests:[]},policy:{}};assert.equal(resolveTransition(view).edge.to,dest);const r={stage:stageId,feature,values:["run"]};const authorized={type:"intent-authorized",seq:2,detail:{snapshot:{intent:{routeRequests:[r]}}}};const declared={...view,journal:[...journal,authorized],intent:{routeRequests:[r]}};assert.equal(resolveTransition(declared).code,"ROUTE_REQUIRED");const selected={type:"route-recorded",seq:3,detail:{stage:stageId,route:feature,stageEntrySeq:1,requestVersion:2,choice:"run"}};assert.equal(resolveTransition({...declared,journal:[...declared.journal,selected]}).edge.to,feature);const ambiguous={...view,workflow:{...view.workflow,edges:[...edges,...edges.filter(e=>e.from===stageId&&e.to===dest)]}};assert.equal(resolveTransition(ambiguous).code,"WORKFLOW_EDGE_INVALID")}
  }
})

test("日志批次断批拒绝、已提交相同操作冷重放一次",async t=>{
  const f=await fixture(t),name="batch";await open(f,name);const task=await f.load(name);const events=[{type:"intent-prepared",detail:{changes:[],quote:"合成批次原话甲",related:[]}},{type:"intent-prepared",detail:{changes:[],quote:"合成批次原话乙",related:[]}}];
  const result=await commitRecipe(task,events,{operationId:"fixture-operation"});assert.equal(result.idempotent,false);const after=await f.load(name),raw=await readFile(path.join(after.root,"journal.jsonl"),"utf8");const retry=await commitRecipe(after,events,{operationId:"fixture-operation"});assert.equal(retry.idempotent,true);assert.equal(retry.entries.length,2);await assert.rejects(commitRecipe(after,events,{operationId:"fixture-operation",source:{kind:"other-source"}}),{code:"DECISION_STALE"});assert.equal(await readFile(path.join(after.root,"journal.jsonl"),"utf8"),raw);assert.throws(()=>parseJournal(raw.trimEnd().split("\n").slice(0,-1).join("\n")),{code:"STATE_CORRUPT"});
})

test('租约精确身份及作用范围：跨任务、改 key、私自扩大 W、错角色全部拒绝',async t=>{
 const f=await fixture(t);for(const name of ['lease-a','lease-b'])await open(f,name);const w=(await push(f,'lease-a',['--fixture-plan','a.md:code-review'])).waves[0],view=await f.load('lease-a'),lease=view.journal.find(e=>e.type==='dispatched').detail.lease
 assert.equal(lease.taskInstance,view.taskInstance);assert.deepEqual(lease.writeNow,[{path:'a.md',artifactKind:'code-review'}]);assert.throws(()=>checkReport(view,{...lease,key:'other'},{outcome:'blocked'}),{code:'AUTH_RESOURCE_INVALID'})
 assert.throws(()=>checkReport(view,{...lease,writeNow:[{path:'b.md',artifactKind:'code-review'}]},{outcome:'blocked'}),{code:'AUTH_RESOURCE_INVALID'})
 const other=await f.load('lease-b');assert.throws(()=>checkReport(other,lease,{outcome:'blocked'}),{code:'AUTH_RESOURCE_INVALID'});noKeyTree(view)
})

test('完整候选直接原话与原卡共用 EffectiveContract；未批准及错候选零写',async t=>{
 const f=await fixture(t),name='direct-contract';await open(f,name);ok(await f.raw(['plan',...args(name),'--path','a.md']));const view=await f.load(name),{intakeSnapshot}=await import('../runtime-v3/domain/intent-contract.mjs'),candidate=intakeSnapshot({task:view,roles:view.registry.roles,packages:view.packages});assert.equal(effectiveContractOf(view),null)
 assert.equal(checkContractChange(view,candidate).status,'prepare');assert.throws(()=>checkContractChange(view,candidate,{kind:'callerReported',quote:'实际方向',candidate:{...candidate,intent:{...candidate.intent,objective:'不同'}}}),{code:'CONTRACT_UNCONFIRMED'})
 const approved=checkContractChange(view,candidate,{kind:'callerReported',quote:'用户明确批准当前完整合同与范围',candidate});assert.equal(approved.status,'allow');await withTaskWrite(view,()=>commitRecipe(view,[approved.event]));const cold=await f.load(name),contract=effectiveContractOf(cold);assert.equal(contract.revisionSeq,cold.journal.at(-1).seq);assert.deepEqual(contract.stageWritable,['a.md:code-review']);assert.equal((await push(f,name)).waves.length,1);noKeyTree(await f.load(name))
})

// 低频写动作仍使用原有 CLI 入口，但其权限效果、来源和字节恢复必须有独立记录。
test('恢复预览绑定真实字节：恢复不换材料，原凭据重放不重复提交',async t=>{
 const f=await fixture(t),name='restore-gate',{card}=await soloConverged(f,name),base=await f.load(name),before=base.journal,restore=['restore',...args(name),'--path','a.md']
 const listed=ok(await f.raw([...restore,'--list']));assert.equal(listed.versions.length,1);assert.deepEqual((await f.load(name)).journal,before)
 await writeFile(path.join(f.root,'a.md'),'暂时偏离');assert.equal((await f.raw(['gate',...args(name)])).preHumanReady,false)
 const preview=await f.raw(restore);assert.equal(preview.code,'RESTORE_CONFIRM_REQUIRED');assert.deepEqual((await f.load(name)).journal,before)
 const actual=[...restore,'--confirm','--preview-token',preview.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存'];ok(await f.raw(actual));const restored=await f.load(name);assert.equal(await readFile(path.join(f.root,'a.md'),'utf8'),'one');assert.deepEqual(restored.artifacts.items,base.artifacts.items);assert.equal(restored.journal.filter(e=>e.type==='artifact-restored').length,1)
 ok(await f.raw(actual));assert.deepEqual((await f.load(name)).journal,restored.journal);await writeFile(path.join(f.root,'a.md'),'再次偏离');assert.equal((await f.raw(actual)).code,'PREVIEW_STALE');noKeyTree(restored);await writeFile(path.join(f.root,'a.md'),'one');await answer(f,name,card);assert.equal((await push(f,name)).stop,'completed')
})

test("作废缺本次人授不得执行；仅真实用户确认该波，可单次退役且不证明停写",async t=>{
  const f=await fixture(t),name="retire-auth",reason="实际用户要求结束这轮"
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],exclude:[{holder:"Lead",verb:"retire",package:null,role:"owner"}]}
  await open(f,name);const wave=(await push(f,name,["--fixture-plan","a.md:code-review"])).waves[0]
  ok(await f.raw(["agent-map",...args(name),"--key",wave.dispatchKey,"--agent","fixture-wave-owner"]))
  const before=await f.load(name),retire=["retire", ...args(name),"--wave",wave.waveId,"--reason",reason]
  assert.equal((await f.raw(retire)).code,"CONTRACT_UNCONFIRMED");assert.equal((await f.load(name)).journal.length,before.journal.length)
  const proof={quote:"请作废已展示的这轮派单",fields:{retire:{wave:wave.waveId,reason}}}
  assert.equal(ok(await f.raw([...retire,"--fixture-direction",js(proof)])).writerSafety.required,true)
  const retired=await f.load(name),e=retired.journal.find(x=>x.type==="dispatch-superseded");noKeyTree(retired);assert.deepEqual(e.detail.source.claim.dispatchKeys,[wave.dispatchKey])
  assert.equal(ok(await f.raw(retire)).idempotent,true);assert.equal((await f.load(name)).journal.length,retired.journal.length)
  assert.equal((await f.raw(["archive",...args(name),"--fixture-confirm"])).code,"WRITER_SAFETY_UNKNOWN")
  ok(await f.raw(["release-writer",...args(name),"--key",wave.dispatchKey,"--quote","已核实原会话停写","--reason","解除该次停写疑虑"]))
  const released=await f.load(name);assert.equal(writerLock(released,[{path:"a.md",artifactKind:"code-review"}]).required,false)
  ok(await f.raw(["release-writer",...args(name),"--key",wave.dispatchKey,"--revoke","--reason","需再次核实"]))
  assert.equal(writerLock(await f.load(name),[{path:"a.md",artifactKind:"code-review"}]).required,true)
})

test("同一前版的两张候选不能并立许诺；取消不改变基线",async t=>{
  const f=await fixture(t),name="same-slot",{owner}=await soloConverged(f,name),base=await f.load(name);
  await writeFile(path.join(f.root,"a.md"),"two");const card=ok(await f.raw(["refresh-artifacts",...args(name),"--reason","第一次候选"]))
  const repeated=ok(await f.raw(["refresh-artifacts",...args(name),"--reason","第一次候选"]));assert.equal(repeated.decisionId,card.decisionId)
  const duplicate=await f.raw(["refresh-artifacts",...args(name),"--reason","不同候选"]);assert.equal(duplicate.code,"DECISION_PENDING");await answer(f,name,card,2)
  assert.deepEqual((await f.load(name)).artifacts.items,base.artifacts.items)
})


test("后继阶段的包集合不撤销已合法调整的前阶段精确义务；新增真实全局义务才失效",()=>{
  const base={intent:{acceptance:[],constraints:[],waivers:[]},packages:[{id:"a",done:["Y"]}]},later={...base,packages:[]}
  const change={type:"check-scope-changed",seq:3,detail:{field:"packages[a].done",obligation:"X",failureRef:{stageEntrySeq:1,check:"X"},before:["X","Y"],after:["Y"]}},view={journal:[{type:"task-opened",seq:1},{type:"intent-authorized",seq:2,detail:{snapshot:base}},change,{type:"stage-advanced",seq:4,detail:{activation:{snapshot:later}}},{type:"intent-authorized",seq:5,detail:{snapshot:later}}]}
  assert.deepEqual(activeScopeChanges(view),[change]);view.journal.push({type:"intent-authorized",seq:6,detail:{snapshot:{...later,intent:{...later.intent,acceptance:["X"]}}}});assert.deepEqual(activeScopeChanges(view),[])
})

test("匿名阶段评审只认权威包投影，滞后或损坏计划视图不改变收单范围",async t=>{
  const f=await fixture(t),name="stale-plan-view";await open(f,name);const p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"material");ok(await submit(f,name,p.waves[0],["a.md"]));const q=await push(f,name),state=await f.load(name)
  await writeFile(path.join(state.root,"packages.json"),js({items:packages("old")}));ok(await f.raw(["review",...args(name),"--key",q.waves[0].dispatchKey,"--summary","真实匿名评审","--recommendation","rework","--findings",js([{severity:"risk",statement:"需修订",disposition:"must-fix",scope:{kind:"all-covered"}}])]))
  assert.equal((await f.load(name)).packages,null);const next=await push(f,name);assert.equal(next.waves[0].role,"owner")
})

test('实际合同未确认不派发，门未通过不能推进；无第二层走边钥匙',async t=>{
 const f=await fixture(t),name='gate-lease';await open(f,name);const initial=await f.raw(['dispatch-plan',...args(name),'--fixture-plan','a.md:code-review']);assert.equal(initial.stop,'awaiting-user');const before=await f.load(name);assert.equal(effectiveContractOf(before),null);assert.throws(()=>checkGateTransition(before,{gate:{passed:false}}),{code:'AUTH_FACT_BLOCKED'});await answer(f,name,initial);const owner=(await push(f,name)).waves[0];await writeFile(path.join(f.root,'a.md'),'材料');ok(await submit(f,name,owner,['a.md']));await review(f,name,(await push(f,name)).waves[0].dispatchKey);const card=cardView(await push(f,name));assert.equal(card.kind,'human-gate');await answer(f,name,card);assert.equal((await push(f,name)).stop,'completed');noKeyTree(await f.load(name))
})


test('普通合同变更只接受完整当前候选，不积攒旧原话或权限认领',async t=>{
 const f=await fixture(t),name='whole-candidate';await open(f,name);ok(await f.raw(['plan',...args(name),'--path','a.md']));let view=await f.load(name),{intakeSnapshot}=await import('../runtime-v3/domain/intent-contract.mjs'),candidate=intakeSnapshot({task:view,roles:view.registry.roles,packages:view.packages}),approval={kind:'callerReported',quote:'同意当前目标与范围',candidate}
 ok(await f.raw(['intent',...args(name),'--objective','新实际目标']));view=await f.load(name);const current=intakeSnapshot({task:view,roles:view.registry.roles,packages:view.packages});assert.throws(()=>checkContractChange(view,current,approval),{code:'CONTRACT_UNCONFIRMED'});assert.throws(()=>checkContractChange(view,candidate,approval),{code:'DECISION_STALE'});assert.equal(checkContractChange(view,current).status,'prepare');noKeyTree(view)
})

test("原生文件名从准备、授权到收单和当前恢复始终使用同一地址",async t=>{
  const f=await fixture(t),name="native-files",files=path.sep==="\\"?["docs/a.md","literal.md","other.md"]:["docs/a.md","docs\\a.md","C:relative.md"],plan=packages("a","b","c").map((p,i)=>({...p,writable:[(i===0?"docs/":files[i])+":code-review"]}));await open(f,name)
  ok(await f.raw(["plan",...args(name),"--packages",js(plan)]));const prepared=ok(await f.raw(["dispatch-plan",...args(name)]));assert.equal(prepared.stop,"awaiting-user");await answer(f,name,cardView(prepared));const {waves}=await push(f,name);assert.equal(waves.length,3);await mkdir(path.join(f.root,"docs"),{recursive:true})
  for(const [i,id] of ["a","b","c"].entries()){const file=files[i];await writeFile(path.join(f.root,file),id);ok(await submit(f,name,waves.find(w=>w.package===id),[file]))}
  const loaded=await f.load(name);assert.deepEqual(loaded.artifacts.items.map(x=>x.path).sort(),[...files].sort());const rows=loaded.journal.filter(e=>e.type==="dispatched"&&e.detail.package==="b");assert.ok(rows.some(e=>e.detail.lease.writeNow.some(w=>w.path===files[1])));noKeyTree(loaded);
  const spec={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"restore",path:files[1],kind:"code-review",mode:"current",uses:1}]};await writeFile(path.join(f.root,files[1]),"偏离");ok(await f.raw(["restore","--fixture-confirm",...args(name),"--path",files[1]]));assert.equal(await readFile(path.join(f.root,files[0]),"utf8"),"a");assert.equal(await readFile(path.join(f.root,files[1]),"utf8"),"b");assert.equal(await readFile(path.join(f.root,files[2]),"utf8"),"c")
})

test("刷新候选非法入参零写；在途限制从准备、查询到原卡确认同源且可恢复",async t=>{
  const f=await fixture(t),name="refresh-inflight",file="a.md",prep=["refresh-artifacts",...args(name),"--reason","实际候选"],scope="docs/";await open(f,name);const wave=(await push(f,name,["--fixture-plan",file+":code-review","--fixture-plan",scope+":code-review"])).waves[0];await writeFile(path.join(f.root,file),"v1");ok(await submit(f,name,wave,[file]));const p=await push(f,name),reviewer=p.waves[0];assert.equal(reviewer.role,"challenger");const before=await f.load(name),journal=()=>readFile(path.join(before.root,"journal.jsonl"),"utf8"),checkpoint=await journal()
  for(const [value,rule] of [["{","json-syntax"],["null","json-shape"],["[1]","json-shape"],[js([file,file]),"refresh-paths"],[js(["docs/missing.md"]),"refresh-file"]]){const denied=await f.raw([...prep,"--paths-json",value]);assert.equal(denied.code,"USAGE",js(denied));assert.ok(denied.issues.some(i=>i.flag==="--paths-json"&&i.rule===rule),js(denied));assert.ok(denied.fix);assert.equal(await journal(),checkpoint)}
  const card=ok(await f.raw(prep)),blocker=card.blockers.find(b=>b.code==="REVIEW_INFLIGHT");assert.ok(blocker);assert.deepEqual(blocker.dispatchKeys,[reviewer.dispatchKey]);assert.equal(card.readiness,"暂不能确认");const issued=await journal();assert.equal((await f.raw(prep)).decisionId,card.decisionId);const state=ok(await f.raw(["run",...args(name)])),found=state.pendingDecisions.find(c=>c.decisionId===card.decisionId);assert.deepEqual(found.blockers.find(b=>b.code==="REVIEW_INFLIGHT"),card.pendingDecisions.find(c=>c.decisionId===card.decisionId).blockers.find(b=>b.code==="REVIEW_INFLIGHT"));const refused=await f.raw(["decide",...args(name),"--decision-id",card.decisionId,"--choice","1"]);assert.equal(refused.code,"USAGE");assert.ok(refused.issues.some(i=>i.rule==="refresh-inflight"));assert.equal(await journal(),issued);assert.deepEqual((await f.load(name)).artifacts.items,before.artifacts.items)
  await review(f,name,reviewer.dispatchKey);const able=ok(await f.raw(["run",...args(name)])).pendingDecisions.find(c=>c.decisionId===card.decisionId);assert.equal(able.readiness,"确认时重验");assert.ok(!(able.blockers??[]).some(b=>b.code==='REVIEW_INFLIGHT'));const result=await answer(f,name,card),committed=await f.load(name);assert.equal(committed.artifacts.items[0].reportRef,result.refresh.reportId);assert.notEqual(result.refresh.reportId,before.artifacts.items[0].reportRef);const next=ok(await f.raw(prep));await writeFile(path.join(f.root,file),"更新又变化");const stale=await f.raw(["decide",...args(name),"--decision-id",next.decisionId,"--choice","1"]);assert.equal(stale.code,"DECISION_STALE");assert.deepEqual((await f.load(name)).artifacts.items,committed.artifacts.items);await answer(f,name,next,2)
})


test("活动帮助只导航当前单合同、原卡与另名历史恢复",async t=>{
 const f=await fixture(t),help=(...argv)=>tw(['help',...argv],{projectRoot:f.root,userRulesRoot:null}),[intent,decide,restore]=await Promise.all([help('intent'),help('decide'),help('restore')]);for(const d of [intent,decide,restore])assert.equal(d.complete,true)
 assert.match(js(intent),/--user-quote/);assert.match(js(decide),/--amend/);assert.match(js(restore),/--from-history/);assert.doesNotMatch(js([intent,decide,restore]),/--access\b|--user-direction|permissionClaims/)
 assert.equal((await help('lead','decision')).ok,false)
})


for(const [rule,amend] of [["decide-amend",{objective:42}],["decide-amend",{addConstraint:["合成旧追加键"]}]])test("人工门返工错误只指向现行修订和历史只读："+rule+" · "+Object.keys(amend)[0],async t=>{
  const f=await fixture(t),name="amend-recovery",{card}=await soloConverged(f,name),choice=card.choices.find(c=>c.label==="rework");assert.ok(choice,"须使用实际人工门返工选项")
  const task=await f.load(name),journal=()=>readFile(path.join(task.root,"journal.jsonl"),"utf8"),before=await journal(),command=["decide",...args(name),"--decision-id",card.decisionId,"--choice",String(choice.n)]
  const result=await f.raw([...command,"--fixture-direction",js({quote:"合成用户返工方向",fields:{},amend})]);assert.equal(result.code,"USAGE",js(result));assert.ok(result.issues.some(i=>i.rule===rule),js(result));assert.match(result.message,/amend\.replace/);assert.match(result.message,/history-only.*只读/);assert.doesNotMatch(result.message+" "+result.fix,/旧任务仍用|旧语义用.*追加|或旧语义追加/);assert.equal(await journal(),before,"参数拒绝不登记决定")
})


test("U1/U2/U5：只读地址槽、实际 plan、字面路径和简式交付同一收单",async t=>{
  const f=await fixture(t),name="ux-literal",files=["none","space comma,colon:part.md","--help","-h"]
  await open(f,name)
  const task=await f.load(name),journal=()=>readFile(path.join(task.root,"journal.jsonl"),"utf8"),before=await journal()
  const state=ok(await f.raw(["status",name]));assert.deepEqual(await f.raw(["run",name]),state);assert.deepEqual(await f.raw(["status",...args(name)]),state)
  assert.equal(state.receipt.disposition,"STOP");assert.equal(state.next,undefined);assert.equal(state.actionPlan,undefined);assert.equal((await f.raw(["gate",name])).passed,false)
  for(const argv of [["status"],["status",name,...args(name)],["gate",...args(name),name],["gate",name,"extra"],["status","Bad.Name"],["dispatch-plan",name],["dispatch-plan",...args(name),"--writable","a.md:code-review"],["dispatch-plan",...args(name),"--user-direction","{}"],["plan",...args(name)],["plan",...args(name),"--no-files","--path","none"]])assert.equal((await f.raw(argv)).code,"USAGE",js(argv))
  assert.equal((await f.raw(["dispatch-plan",...args(name)])).code,"DISPATCH_INPUT_REQUIRED");assert.equal(await journal(),before)
  const prepared=ok(await f.raw(["plan",...args(name),...files.flatMap(p=>["--path",p])]));assert.deepEqual(prepared.selection,files.map(p=>p+":code-review"));assert.equal((await f.load(name)).reports.length,0)
  const wave=(await push(f,name)).waves[0];assert.deepEqual(wave.writable.map(w=>w.path),files)
  for(const file of files)await writeFile(path.join(f.root,file),file)
  const report=["deliver",...args(name),"--key",wave.dispatchKey,"--outcome","delivered","--summary","真实字面路径与检查"],paths=files.flatMap(p=>["--path",p]),checkpoint=await journal()
  for(const extras of [[...paths,"--paths","none"],[...paths,"--paths-json","[]"],[...paths,"--no-checks","true"],[...paths,"--no-checks","--pass-check","A"],[...paths,"--pass-check","A","--fail-check","A"],[...paths,"--not-run-check","  "],[...paths,"--pass-check","A","--checks","[]"],[...paths,"--path","none"]]){const r=await f.raw([...report,...extras]);assert.equal(r.ok,false,js(extras));assert.equal(await journal(),checkpoint)}
  const delivered=ok(await f.raw([...report,...paths,"--pass-check","new:A","--not-run-check","new:B"]));assert.deepEqual(delivered.manifest,[...files].sort());assert.equal(delivered.receipt.disposition,"STOP");assert.ok(delivered.receipt.blockers.some(b=>b.result==="not-run"))
  const replay=ok(await f.raw([...report,"--paths-json",js([...files].reverse()),"--checks",js([{new:"B",result:"not-run"},{new:"A",result:"pass"}])]));assert.equal(replay.idempotent,true);assert.equal(replay.ver,delivered.ver);assert.equal(replay.receipt.effect,"replayed")
})

test("U6：恢复预览无写不耗权，精确 preimage 值界与原字节确认",async t=>{
  const f=await fixture(t),name="restore-preview",bytes=Buffer.from([0xff,0,0x80,42]),dirty=Buffer.from([1,2,3])
  const {digestBytes}=await import("../runtime-v3/domain/digests.mjs"),access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"restore",path:"a.md",kind:"code-review",mode:"current",fromDigest:digestBytes(dirty),toDigest:digestBytes(bytes),uses:1}]}
  await open(f,name,["--fixture-access",js(access)]);ok(await f.raw(["plan",...args(name),"--path","a.md"]));const w=(await push(f,name)).waves[0]
  await writeFile(path.join(f.root,"a.md"),bytes);ok(await submit(f,name,w,["a.md"]));await writeFile(path.join(f.root,"a.md"),dirty)
  const task=await f.load(name),journal=()=>readFile(path.join(task.root,"journal.jsonl"),"utf8"),checkpoint=await journal(),restore=["restore",...args(name),"--path","a.md"]
  const p=await f.raw(restore);assert.equal(p.code,"RESTORE_CONFIRM_REQUIRED");assert.equal(p.receipt.effect,"observed");assert.equal(p.target.status,"different");assert.equal(p.target.size,dirty.length);assert.equal(p.size,bytes.length);assert.equal(p.authority,undefined)
  assert.equal(await journal(),checkpoint);assert.deepEqual(await readFile(path.join(f.root,"a.md")),dirty)
  for(const extra of [["--list","--confirm"],["--confirm","false"],["--confirm","--confirm"]])assert.equal((await f.raw([...restore,...extra])).code,"USAGE")
  await writeFile(path.join(f.root,"a.md"),"不同前像");assert.equal((await f.raw([...restore,"--source",p.source,"--confirm","--preview-token",p.previewToken,"--user-quote","本次明确确认覆盖或封存及停写"])).code,"PREVIEW_STALE");assert.equal(await journal(),checkpoint)
  await writeFile(path.join(f.root,"a.md"),dirty);const actualPreview=await f.raw([...restore,"--source",p.source]);ok(await f.raw([...restore,"--source",p.source,"--confirm","--preview-token",actualPreview.previewToken,"--user-quote","本次明确确认覆盖或封存及停写"]));assert.deepEqual(await readFile(path.join(f.root,"a.md")),bytes)
  const done=await journal();assert.equal((await f.raw(restore)).target.status,'same');assert.equal((await f.raw([...restore,'--source',p.source,'--confirm','--preview-token',actualPreview.previewToken,'--user-quote','实际确认覆盖或封存和停写'])).receipt.effect,'replayed');assert.equal(await journal(),done)
})

test("U10：全部旧意图参数和 amend 旧键均按未知拒绝，无业务事实提交",async t=>{
  const f=await fixture(t),name="retired-slots",{card}=await soloConverged(f,name),task=await f.load(name),journal=()=>readFile(path.join(task.root,"journal.jsonl"),"utf8"),before=await journal()
  for(const flag of ["constraint","exclusion","acceptance","scope-note"]){const r=await f.raw(["open","--name","unused-task","--objective","合成需求","--"+flag,"旧值"]);assert.equal(r.code,"USAGE");assert.ok(r.issues.some(i=>i.rule==="unknown-flag"))}
  for(const flag of ["add-constraint","add-exclusion","acceptance","scope-note"]){const r=await f.raw(["intent",...args(name),"--replace","{}","--"+flag,"旧值"]);assert.equal(r.code,"USAGE");assert.ok(r.issues.some(i=>i.rule==="unknown-flag"))}
  const choice=card.choices.find(c=>c.label==="rework");assert.ok(choice)
  for(const field of ["addConstraint","addExclusion","acceptance","scopeNotes","addConstraints","addExclusions"])for(const value of [[],["旧值"]]){const r=await f.raw(["decide",...args(name),"--decision-id",card.decisionId,"--choice",String(choice.n),"--fixture-direction",js({quote:"合成方向",fields:{},amend:{replace:{constraints:[]},[field]:value}})]);assert.equal(r.code,"USAGE",js(r));assert.ok(r.issues.some(i=>i.rule==="decide-amend"))}
  assert.equal(await journal(),before)
})

test('外壳 P0-1：公开 JSON 仅省缺省键，保留 null、空集及原文，坏事实不静默变值',async()=>{
  const {publicJson,project}=await import('../runtime-v3/shell/public-view.mjs')
  const raw='真实原话 🎯，含双引号和换行 '+String.fromCharCode(34,10,92)+'完整尾部'
  const input={viewVersion:1,ok:true,rawRequirement:raw,scope:{notes:[],completion:null,missing:undefined},pendingDecisions:[{decisionId:'dec-json-fixture',facts:{contract:{access:{presets:[],items:undefined,exclude:[],successors:undefined}}}}]}
  const actual=project(input)
  assert.deepEqual(actual,{viewVersion:1,ok:true,rawRequirement:raw,scope:{notes:[],completion:null},pendingDecisions:[{decisionId:'dec-json-fixture',facts:{contract:{access:{presets:[],exclude:[]}}}}]})
  assertLosslessPublic(actual,'已投影视图')
  const cycle={};cycle.self=cycle
  for(const value of [[undefined],Array(1),{value:NaN},{value:Infinity},{value:-0},{value:1n},new Date(0),cycle])assert.throws(()=>publicJson(value),{code:'STATE_CORRUPT'})
});

test('外壳 I：同一报告同时列齐越界、两个合法缺失文件、重复检查和坏证据，零材料提交',async t=>{const f=await shellFixture(t,'shell-issues');const w=(await f.start([{id:'a',writable:['a.md:code-review','b.md:code-review'],done:['完成']}]))[0],before=await f.journal();const r=await f.call('deliver','--key',(w.key??w.dispatchKey),'--outcome','delivered','--summary','合成','--path','../outside.md','--path','a.md','--path','b.md','--pass-check','x','--not-run-check','x','--check-scope-evidence',js([{item:1,basis:''},{item:2,basis:42,conclusion:'pass'}]));assert.equal(r.ok,false);const text=js(r.issues);for(const expected of ['outside.md','a.md','b.md','检查只能一条','checkScopeEvidence[0]','checkScopeEvidence[1]'])assert.ok(text.includes(expected),expected+' '+text);assert.equal(r.receipt.effect,'not-applied');assert.deepEqual(await f.journal(),before);assert.equal((await fsPromises.readdir(path.join(taskRoot(f.root,'shell-issues'),'snapshots'))).length,0)});

test('外壳 C/H：已知非法后继在 open 和 intent 写候选前收齐，合法未形成路径允许准备',async t=>{const {tw:raw}=await import('./support/v3-fixtures.mjs'),root=await makeProject({workflow:JSON.parse(await readFile(new URL('../workflow/definitions/engineering.json',import.meta.url),'utf8')),policy:JSON.parse(await readFile(new URL('../team-work/policies/default.json',import.meta.url),'utf8'))}),call=argv=>raw(argv,{projectRoot:root});const workflow=JSON.parse(await readFile(path.join(root,'workflow/definitions/engineering.json'),'utf8')),edge=workflow.edges.find(e=>e.from==='research'&&e.outcome==='pass');assert.ok(edge);const item={from:edge.from,to:edge.to,outcome:edge.outcome,writable:['../outside.md:design'],access:{items:[{holder:'Lead',verb:'not-a-verb'}]}},access=successors=>js({presets:[{name:'stage-work'},{name:'stage-progress'}],successors}),open=name=>['open','--name',name,'--objective','合成','--raw-requirement','r'];let refused=await call([...open('invalid-successor'),'--fixture-access',access([item])]);assert.equal(refused.code,'AUTH_ITEM_INVALID',js(refused));assert.equal(refused.receipt.effect,'not-applied');assert.ok(js(refused.issues).includes('writable'));assert.ok(js(refused.issues).includes('successor'));await assert.rejects(fsPromises.lstat(taskRoot(root,'invalid-successor')),{code:'ENOENT'});const valid={...item,writable:['future-plan.md:design'],access:{presets:[{name:'stage-work'}]}};assert.equal((await call([...open('valid-successor'),'--fixture-access',access([valid])])).ok,true);const dir=taskRoot(root,'valid-successor'),before=await readFile(path.join(dir,'journal.jsonl'));const nested={...valid,access:{items:[{holder:'Owner',verb:'register',path:'not-in-range.md',kind:'design'}]}};refused=await call(['intent','--task','valid-successor','--fixture-access',access([nested])]);assert.equal(refused.code,'AUTH_ITEM_INVALID',js(refused));assert.match(js(refused.issues),/successor/);assert.deepEqual(await readFile(path.join(dir,'journal.jsonl')),before);await assert.rejects(fsPromises.lstat(path.join(root,'future-plan.md')),{code:'ENOENT'})});

test('坏材料、旁包物理归属未知及重复检查一次拒绝，不读取未核归属内容',async t=>{
 const name='shell-all-validation',f=await shellFixture(t,name,{core:false}),waves=await f.start(packages('a','b')),a=waves.find(w=>w.package==='a');await writeFile(path.join(f.root,'a.md'),'合成内容');await fsPromises.symlink('a.md',path.join(f.root,'b.md'));const before=await f.journal(),realA=await fsPromises.realpath(path.join(f.root,'a.md')),open=fsPromises.open;let readA=0;fsPromises.open=async(file,...args)=>{if(path.resolve(String(file))===realA)readA++;return open(file,...args)};syncBuiltinESMExports();try{const r=await f.call('deliver','--key',(a.key??a.dispatchKey),'--outcome','delivered','--summary','待核验','--path','a.md','--pass-check','x','--fail-check','x');assert.equal(r.ok,false);assert.ok(js(r.issues).includes('b.md'));assert.ok(js(r.issues).includes('检查只能一条'));assert.equal(readA,0);assert.deepEqual(await f.journal(),before)}finally{fsPromises.open=open;syncBuiltinESMExports()}
})


test('外壳 V：同号普通原卡的原问题、门材料、轮额及裁决异事实必须拒绝',async()=>{
  const {project}=await import('../runtime-v3/shell/public-view.mjs')
  const base={decisionId:'dec-fixture-same',kind:'human-gate',stage:'code-review',question:'核验甲材料',choices:[{n:1,label:'accept',desc:'接受原对象'}],readiness:'确认时重验',sealClaims:{purpose:'stage-acceptance',material:[{path:'a.md',baseline:{reportId:'deliver-fixture',ver:1}}]},roundLimit:{exhausted:[{package:'a',limit:3}]},expertWait:{technical:'need-more-evidence'}}
  for(const changed of [{question:'核验乙材料'},{sealClaims:{...base.sealClaims,material:[{path:'b.md',baseline:{reportId:'deliver-fixture',ver:1}}]}},{roundLimit:{exhausted:[{package:'a',limit:4}]}},{expertWait:{technical:'rework'}},{originalDigest:'different-original'}]){
    const first={...base,originalDigest:'actual-original'},second={...first,...changed}
    assert.throws(()=>project({ok:true,pendingDecisions:[first,second]}),{code:'STATE_CORRUPT'})
  }
  const pending={...base,readiness:'确认时重验',signers:[]},unverified={...base,readiness:'待核验',signers:[{role:'Challenger',bindingRef:'old-session'}]}
  const same=project({ok:true,pendingDecisions:[pending],card:unverified});assert.equal(same.pendingDecisions.length,1);assert.equal(same.pendingDecisions[0].readiness,pending.readiness);assert.deepEqual(same.pendingDecisions[0].facts.signers,[])
});

test('A1/D1：原始 C/F 行号、异字观察说明、规范重试和换号不消账',async t=>{
 const f=await refFixture(t,'ref-a1'),w=f.waves[0];await writeFile(path.join(f.root,'a.md'),'原材料')
 const request=[{new:'检查甲',result:'fail'},{new:'检查乙',result:'pass'}],first=ok(await f.deliver(w,request)),C=first.checks.find(c=>c.result==='fail'),D=first.checks.find(c=>c.result==='pass');assert.notEqual(C.checkId,D.checkId);assert.match(C.checkId,/^C\d+\.\d+$/);assert.match(C.failureId,/^F\d+\.\d+$/)
 const committed=(await f.journal()).findLast(e=>e.type==='report-committed');const row=committed.detail.payload.checks.findIndex(c=>c.checkId===C.checkId)+1;assert.equal(C.checkId,'C'+committed.seq+'.'+row);assert.equal(C.failureId,'F'+committed.seq+'.'+row)
 const before=await f.journal(),same=ok(await f.deliver(w,[...request].reverse()));assert.equal(same.ver,first.ver);assert.deepEqual(same.checks,first.checks);assert.deepEqual(await f.journal(),before)
 for(const bad of [[{name:'检查甲',result:'pass'}],[{ref:'C999.1',result:'pass'}],[{ref:C.checkId,new:'x',result:'pass'}],[{ref:C.checkId,result:'pass'}]])assert.equal((await f.deliver(w,bad)).ok,false)
 const omitted=ok(await f.deliver(w,[{ref:D.checkId,result:'pass'}]));assert.equal(omitted.ver,2);assert.deepEqual(await f.failureIds(),[C.failureId]);const again=ok(await f.deliver(w,[{new:'检查甲',result:'pass'}]));assert.notEqual(again.checks[0].checkId,C.checkId);assert.deepEqual(await f.failureIds(),[C.failureId]);assert.equal((await f.call('gate')).passed,false)
})

test('A3a：同 key blocked+fail 只按真实前版 F 更正；漏项不清账',async t=>{
 for(const close of [false,true]){const f=await refFixture(t,'ref-blocked'),w=f.waves[0];const blocked=ok(await f.deliver(w,[{new:'真实失败',result:'fail'}],[],'blocked'));const c=blocked.checks[0];assert.ok((await f.call('status')).blockedPackages.length);const before=await f.journal();await writeFile(path.join(f.root,'a.md'),'实际修复');assert.equal((await f.deliver(w,[{ref:c.checkId,result:'pass'}])).ok,false);assert.deepEqual(await f.journal(),before);const corrected=ok(await f.deliver(w,close?[{failure:c.failureId,result:'pass',note:'真实更正'}]:[]));assert.equal(corrected.ver,2);assert.deepEqual(await f.failureIds(),close?[]:[c.failureId]);assert.equal((await f.call('status')).blockedPackages.length,0);const j=await f.journal();const replay=ok(await f.deliver(w,close?[{failure:c.failureId,result:'pass',note:'真实更正'}]:[]));assert.equal(replay.ver,2);assert.deepEqual(await f.journal(),j)}
})

test('A2/A2a：同文两包独立编号，连续失败只列新失败头；晚号与旁包引用拒绝',async t=>{
 const f=await refFixture(t,'ref-a2',{packages:packages('a','b')}),[a,b]=f.waves;for(const p of ['a','b'])await writeFile(path.join(f.root,p+'.md'),'材料 '+p)
 const ra=ok(await f.deliver(a,[{new:'冒烟',result:'fail'}])),rb=ok(await f.deliver(b,[{new:'冒烟',result:'fail'}])),ca=ra.checks[0],cb=rb.checks[0];assert.notEqual(ca.checkId,cb.checkId);assert.equal((await f.deliver(a,[{ref:cb.checkId,result:'pass'}])).ok,false)
 const again=ok(await f.deliver(a,[{failure:ca.failureId,result:'fail',note:'再次失败'}]));const c2=again.checks[0];assert.equal(c2.checkId,ca.checkId);assert.notEqual(c2.failureId,ca.failureId);assert.deepEqual(new Set(await f.failureIds()),new Set([c2.failureId,cb.failureId]));assert.equal((await f.deliver(a,[{failure:ca.failureId,result:'pass'}])).ok,false)
})

test('B1/B4：真实撤回异文 O 才可关联 F，同文新号及旁槽不能洗白',async t=>{
 const f=await refFixture(t,'ref-b1',{replace:{acceptance:['验收异文'],constraints:['另一必要条件']}}),w=f.waves[0];await writeFile(path.join(f.root,'a.md'),'原材料');const old=ok(await f.deliver(w,[{new:'实际检查说明',result:'fail'}])).checks[0],task=await f.load('ref-b1'),O=task.intent.acceptance[0].id,F=old.failureId
 const adjust=js([{failure:F,withdraw:O,reason:'真实用户方向'}]),before=await f.journal()
 for(const replace of [{acceptance:[{ref:O}]},{acceptance:[{redeclare:O}]},{acceptance:[],constraints:[{ref:task.intent.constraints[0].id},'验收异文']}]){const r=await f.call('intent','--replace',js(replace),'--check-scope-changes',adjust);assert.equal(r.ok,false,js(r));assert.deepEqual(await f.journal(),before)}
 const r=ok(await f.call('intent','--replace',js({acceptance:[]}),'--check-scope-changes',adjust)),c=decisionView(r,'intent');assert.ok(c);await f.choose(c);assert.deepEqual(await f.failureIds(),[F]);assert.equal((await f.projection()).evidence.scopePending[0].failureRef.failureId,F)
})

test('C1/C2a/D2：新事实仅原序号+grant；冷读拒绝矛盾动作且无二次签发',async t=>{
 const f=await refFixture(t,'ref-c1'),w=f.waves[0];await writeFile(path.join(f.root,'a.md'),'材料');ok(await f.deliver(w));const reviewWave=(await f.advance()).waves[0];ok(await f.call('review','--key',reviewWave.dispatchKey,'--recommendation','accept','--summary','独立核验'));const c=await f.card('human-gate');await f.choose(c);const journal=await f.journal(),answer=journal.find(e=>e.type==='decided'&&e.detail.decisionId===c.decisionId);assert.equal(answer.detail.choiceN,1);assert.equal(answer.detail.grant,'accept-stage');assert.equal(Object.hasOwn(answer.detail,'choice'),false);assert.equal((await f.call('decide','--decision-id',c.decisionId,'--choice','2')).ok,false);assert.equal((await f.call('decide','--decision-id',c.decisionId,'--choice','1')).replay,true);assert.deepEqual(await f.journal(),journal)
 const {validateDecisionFacts}=await import('../runtime-v3/domain/decision-choice.mjs');for(const alteration of [{choiceN:99},{grant:'rework-stage'},{choice:'accept'}]){const changed=structuredClone(journal);Object.assign(changed.find(e=>e.seq===answer.seq).detail,alteration);assert.throws(()=>validateDecisionFacts(changed),{code:'STATE_CORRUPT'})}
})

test('C1/C2/C3：原序号非数组下标，译名不参与解释，错号错用途及作废均不肯定回放',async()=>{
 const {resolveIssuedChoice,validateDecisionFacts}=await import('../runtime-v3/domain/decision-choice.mjs'),instance='11111111-1111-4111-8111-111111111111',card={decisionId:'dec-original',kind:'human-gate',choices:[{n:42,grant:'rework-stage',label:'Accept',desc:'要求返工'},{n:7,grant:'accept-stage',label:'通过验收',desc:'接受阶段'}]},answer={decisionId:card.decisionId,choiceN:7,grant:'accept-stage',issuedDigest:digestValue(card),submittedBy:{taskInstance:instance,role:'Lead',bindingRef:'fixture'}}
 assert.equal(resolveIssuedChoice(card,answer).label,'通过验收');for(const bad of [{choiceN:1},{choiceN:42},{grant:'stop-task'},{issuedDigest:digestValue({...card,choices:[...card.choices].reverse()})}])assert.throws(()=>resolveIssuedChoice(card,{...answer,...bad}),{code:'STATE_CORRUPT'})
 assert.equal(resolveIssuedChoice(card,{decisionId:card.decisionId,disposition:'superseded',reason:'真实依据已变化'}),null)
 const head={type:'task-opened',seq:1,detail:{taskInstance:instance,protocol:PROTOCOL,initialScope:{intakeVersion:4}}};assert.throws(()=>validateDecisionFacts([head,{type:'decided',seq:2,detail:answer}]),{code:'STATE_CORRUPT'})
})

test('C2a/D2：原选序号和 grant 不足以认可异事实效果；合法各批原样冷读',async t=>{
 const {validateDecisionFacts}=await import('../runtime-v3/domain/decision-choice.mjs'),f=await refFixture(t,'ref-choice-effect',{packages:packages('a','b')});for(const w of f.waves)ok(await f.deliver(w,[],[],'blocked'))
 const state=await f.load('ref-choice-effect'),before=state.packages,candidate=before.map(p=>({...p,done:p.id==='a'?['新明确义务']:p.done.map(r=>({ref:r.id}))})),card=await f.card('package-edit','plan','--packages',js(candidate));await f.choose(card);const journal=await f.journal(),effect=journal.find(e=>e.type==='package-resources-committed'&&e.detail.source.choiceRef===card.decisionId);assert.ok(effect);assert.doesNotThrow(()=>validateDecisionFacts(journal))
 // 同一个已核选项的实际差额缺项、授权集合不一致，都是不完整的业务事实。
 for(const validate of [x=>{delete x.detail.delta},x=>{x.detail.resourceBinding=null}]){const bad=structuredClone(journal);validate(bad.find(e=>e.seq===effect.seq));assert.throws(()=>validateDecisionFacts(bad),{code:'STATE_CORRUPT'})}
 const blocked=(await f.call('status')).blockedPackages.find(x=>x.package==='a'),recover=await f.card('package-recovery','plan','--resolve-blocked',js({package:'a',action:'retry',reason:'真实原报告重试'}),'--blocked-ref',blocked.ref);await f.choose(recover);const after=await f.journal();assert.doesNotThrow(()=>validateDecisionFacts(after));const incomplete=structuredClone(after),resolution=incomplete.find(e=>e.type==='blocked-resolved'&&e.detail.decisionId===recover.decisionId);delete resolution.detail.reportVersion;assert.throws(()=>validateDecisionFacts(incomplete),{code:'STATE_CORRUPT'})
})
