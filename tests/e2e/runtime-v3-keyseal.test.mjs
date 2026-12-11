// 原套件按行为拆分；公共夹具不注册测试。
import { FIX_POLICY, answer, args, assert, authorizeMaterialRemoval, candidateOf, cardView, commitCandidate, commitRecipe, confirmCandidate, createHashForTest, decisionView, delegateSeal, digestValue, directedFixture, effectiveContractOf, fixture, fixtureTexts, fsPromises, js, link, loadTask, makeProject, materialRemovalCandidate, mkdir, nativeFixtureCall, nativeSealFixture, noKeyTree, ok, open, packages, parseJournal, path, privateFactsAbsent, publicSize, push, rawPublicTw, readFile, refFixture, review, revokeDelegation, revokeSeal, rm, shellFixture, soloConverged, stageProjection, submit, syncBuiltinESMExports, taskRoot, test, tw, withHostInvocation, withTaskWrite, writeFile } from "../support/runtime-v3-keyseal.mjs"


for(const route of [false,true])test('合同实际差额后完整原话确认与冷读使用同一前版：'+(route?'实际路线':'包差额'),async t=>{
 const workflow=route?{stages:[{id:'research',teamScene:'code-review',outputs:['code-review'],route:{feature:'spec',defaultOutcome:'no-spec',onExplicit:{run:'spec',skip:'no-spec'}}},{id:'design',teamScene:'code-review',outputs:['code-review']},{id:'spec',teamScene:'code-review',outputs:['code-review']}],edges:[{from:'research',to:'design',outcome:'no-spec'},{from:'research',to:'spec',outcome:'spec'}],terminalStages:['design','spec'],gates:[]}:undefined
 const f=await fixture(t,{workflow}),name=route?'contract-after-route':'contract-after-package',a=args(name),plan=packages('a','b');ok(await f.raw(['open','--name',name,'--objective','合成初始目标','--raw-requirement','原始完整合成方向','--expert-review','skip',...(!route?['--entry','code-review']:[])]));ok(await f.raw(['plan',...a,'--packages',js(plan)]));await answer(f,name,cardView(await f.raw(['dispatch-plan',...a])));const initial=await f.load(name),base=effectiveContractOf(initial)
 if(route){const r=ok(await f.raw(['route',...a,'--route','spec','--decision','run']));await answer(f,name,cardView(r));const now=await f.load(name);assert.ok(now.journal.some(e=>e.type==='route-recorded'&&e.detail.requestCreated));assert.equal(effectiveContractOf(now).routeRequests.find(r=>r.stage==='research').feature,'spec')}
 else{const next=plan.map(p=>p.id==='a'?{...p,done:['实际变更 A 的完成标准']}:p);const r=ok(await f.raw(['plan',...a,'--packages',js(next)]));await answer(f,name,cardView(r));assert.ok((await f.load(name)).journal.some(e=>e.type==='package-resources-committed'&&!e.detail.proposedOnly))}
 const revised=await f.load(name),actual=effectiveContractOf(revised);assert.ok(actual.revisionSeq>base.revisionSeq);ok(await f.raw(['intent',...a,'--objective','新的真实完整目标']));const pending=await f.load(name),event=await confirmCandidate(pending),wrong=structuredClone(event);wrong.detail.beforeFingerprint=digestValue(base.snapshot);const before=await readFile(path.join(pending.root,'journal.jsonl'))
 await assert.rejects(()=>commitCandidate(pending,wrong),{code:'STATE_CORRUPT'});assert.deepEqual(await readFile(path.join(pending.root,'journal.jsonl')),before);await commitCandidate(pending,event);const cold=await f.load(name);assert.equal(effectiveContractOf(cold).objective,'新的真实完整目标');assert.equal(effectiveContractOf(cold).revisionSeq,cold.journal.at(-1).seq);assert.deepEqual(parseJournal(await readFile(path.join(cold.root,'journal.jsonl'),'utf8'),{workflow}),cold.journal)
})

for(const direct of [false,true])test('无 access 的后继计划按真实边一次激活并保留 O：'+(direct?'完整原话':'原卡'),async t=>{
 const ids=['research','design','design-review'],workflow={stages:ids.map(id=>({id,label:id,outputs:[id],teamScene:id})),edges:[{from:'research',to:'design',outcome:'pass'},{from:'design',to:'design-review',outcome:'pass'}],terminalStages:['design-review'],gates:[]},f=await fixture(t,{workflow,policy:{...FIX_POLICY,scenes:Object.fromEntries(ids.map(id=>[id,{core:false}]))}}),name='successor-native',a=args(name),{prepareClauses,requestedLists,applyClauseValues}=await import("../../runtime-v3/domain/clauses.mjs"),{intakeFieldChanges}=await import("../../runtime-v3/domain/intent-contract.mjs")
 ok(await f.raw(['open','--name',name,'--objective','合成后继全流程','--raw-requirement','合成完整用户要求','--expert-review','skip']));ok(await f.raw(['plan',...a,'--path','research.md']));let v=await f.load(name),before=await candidateOf(v),rows=[{from:'research',to:'design',outcome:'pass',packages:[{id:'design',model:{provider:'sample',modelName:'sample-design'},writable:['design.md:design'],done:['设计真实条款'],dependsOn:[]}]},{from:'design',to:'design-review',outcome:'pass',writable:['design-review.md:design-review']}],prepared=prepareClauses({seq:v.journal.length+1,input:requestedLists({successors:rows})}),{successors}=applyClauseValues({successors:rows},prepared.values),intent={...v.intent,successors};delete intent.access
 const after={...before,intent};await commitCandidate(v,{type:'intent-prepared',detail:{intent,changes:intakeFieldChanges(before,after),clausePreparation:prepared}});v=await f.load(name);const candidate=await candidateOf(v);assert.deepEqual(candidate.intent.successors,successors);assert.equal(candidate.intent.access,undefined);const O=successors[0].packages[0].done[0].id
 if(direct)await commitCandidate(v,await confirmCandidate(v));else{const card=cardView(await f.raw(['dispatch-plan',...a]));assert.equal(card.kind,'intent');await answer(f,name,card)}
 for(const stage of ids){const p=await push(f,name);assert.equal(p.stage,stage,js(p));const w=p.waves[0];assert.ok(w,js(p));assert.equal(w.role,'owner');await writeFile(path.join(f.root,stage+'.md'),stage);ok(await submit(f,name,w,[stage+'.md']));const state=await f.load(name);if(stage==='design'){assert.equal(state.packages[0].done[0].id,O);assert.equal(effectiveContractOf(state).packages[0].done[0].id,O)}const rev=(await push(f,name)).waves[0];await review(f,name,rev.dispatchKey)}
 const done=await push(f,name);assert.equal(done.stop,'completed');const cold=await f.load(name),moves=cold.journal.filter(e=>e.type==='stage-advanced');assert.equal(moves.length,2);assert.ok(moves.every(e=>e.detail.activation));assert.ok(moves.every(e=>e.detail.activation.snapshot.intent.access===undefined));assert.equal(moves[0].detail.activation.packages[0].done[0].id,O);noKeyTree(cold)
})

test("默认 Human 亲签、评审不代签；终端不给代理身份，重复原答不重复签发",async t=>{
  const f=await fixture(t),name="human-sign";const {card}=await soloConverged(f,name);assert.equal(card.kind,"human-gate");assert.equal(card.facts.defaultSigner,"Human");assert.equal((await f.load(name)).journal.filter(e=>e.type==="seal-issued").length,0);
  const delegated=await f.raw(["decide",...args(name),"--choice","1","--decision-id",card.decisionId,"--delegated"]);assert.equal(delegated.code,"SEAL_SIGNER_UNRESOLVED");
  const signed=await answer(f,name,card);assert.equal(signed.signedBy.role,"Human");const again=await answer(f,name,card);assert.equal(again.replay,true);assert.equal((await f.load(name)).journal.filter(e=>e.type==="seal-issued").length,1);assert.equal((await push(f,name)).stop,"completed")
})
test('具名签封仅限原卡与非作者：撤回、实际签署、重放及撤封相互独立',async t=>{
 const f=await nativeSealFixture(t,'delegated-sign'),name='delegated-sign',selection=['decide',...args(name),'--choice','1','--decision-id',f.card.decisionId,'--delegated']
 assert.equal((await f.raw(selection)).ok,false);await assert.rejects(()=>f.event((v,c)=>delegateSeal(v,c,f.owner,'点名作者')), {code:'SEAL_SIGNER_UNRESOLVED'})
 const first=await f.event((v,c)=>delegateSeal(v,c,f.reviewer,'用户明确点名当前独立评审者签本门'));await f.event(v=>revokeDelegation(v,f.card.decisionId,'撤回尚未使用的签封委派'))
 assert.equal((await f.member(f.reviewer)(selection)).ok,false);const second=await f.event((v,c)=>delegateSeal(v,c,f.reviewer,'同一实际门重新委派'));assert.notEqual(first.detail.delegationRef,second.detail.delegationRef)
 assert.equal((await f.member(f.owner)(selection)).ok,false)
 const receipt=ok(await f.member(f.reviewer)(selection));assert.equal(receipt.signedBy.role,'Challenger');const signed=await f.load(),seal=signed.journal.find(e=>e.type==='seal-issued');assert.equal(seal.detail.source.delegationRef,second.detail.delegationRef);assert.ok(signed.journal.some(e=>e.type==='delegation-consumed'&&e.commit.id===seal.commit.id));noKeyTree(signed)
 const replay=ok(await f.member(f.reviewer)(selection));assert.equal(replay.replay,true);assert.deepEqual((await f.load()).journal,signed.journal)
 await assert.rejects(()=>f.event(v=>revokeDelegation(v,f.card.decisionId,'已经用完不能撤委派')), {code:'SEAL_INVALID'})
 assert.equal((await f.lead(['gate',...args(name)])).passed,true);await f.event(v=>revokeSeal(v,f.card.decisionId,'实际撤下原封条'));assert.equal((await f.lead(['gate',...args(name)])).passed,false)
})

for(const reverse of [false,true])test("独立恢复资源卡任意顺序提交（"+(reverse?"反序":"正序")+"），不改写旁包",async t=>{
  const f=await fixture(t),name="independent";await open(f,name);const plan=packages("a","b");ok(await f.call(["plan",...args(name),"--packages",js(plan)]));let p=await push(f,name);assert.equal(p.waves.length,2);
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",(w.key??w.dispatchKey),"--outcome","blocked","--summary","需要确认"]));
  const refs=(await f.raw(["run",...args(name)])).blockedPackages,cards=[];
  for(const ref of refs){const next=plan.map(x=>x.id===ref.package?{...x,done:["修订 "+x.id]}:x);const card=ok(await f.raw(["plan",...args(name),"--resolve-blocked",js({package:ref.package,action:"retry",reason:"用户方向"}),"--blocked-ref",ref.ref,"--packages",js(next)]));assert.equal(card.kind,"package-recovery");assert.equal(card.intakeCard,undefined);cards.push(card)}
  if(reverse)cards.reverse();for(const card of cards)await answer(f,name,card);const task=await f.load(name);assert.deepEqual(fixtureTexts(task.packages.map(x=>x.done[0])),["修订 a","修订 b"]);assert.equal(task.journal.filter(e=>e.type==="blocked-resolved").length,2);p=await push(f,name);assert.equal(p.waves.length,2)
})

test("刷新前版与替代旧门同批；损坏同摘要快照也需重建并复评",async t=>{
  const f=await fixture(t),name="refresh";const {card}=await soloConverged(f,name);const task=await f.load(name),file=task.artifacts.items[0];await writeFile(path.join(task.root,file.snapshotRef),"坏快照");
  const first=ok(await f.raw(["refresh-artifacts",...args(name),"--reason","修复实际快照"]));await answer(f,name,first,2);assert.ok((await f.raw(["run",...args(name)])).pendingDecisions.some(c=>c.decisionId===card.decisionId));
  const replacement=ok(await f.raw(["refresh-artifacts",...args(name),"--reason","重新取证"]));const result=await answer(f,name,replacement);assert.equal(result.refresh.supersededCards[0],card.decisionId);const fresh=await f.load(name),commits=fresh.journal.filter(e=>e.commit?.id===fresh.journal.find(e=>e.type==="report-committed"&&e.detail.reportId===result.refresh.reportId).commit.id);assert.ok(commits.some(e=>e.type==="decided"&&e.detail.decisionId===card.decisionId&&e.detail.disposition==="superseded"));assert.equal(JSON.parse(await readFile(path.join(task.root,file.snapshotRef),"utf8")).format,"bytes-v1");assert.equal((await push(f,name)).waves[0].role,"challenger")
})

for(const reverse of [false,true])test("双向纯复验材料版不变且两项现行证据同时成立（"+(reverse?"反序":"正序")+"）",async t=>{
  const f=await fixture(t),name="two-checks";await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(packages("a","b"))]));let p=await push(f,name);
  for(const w of p.waves){await writeFile(path.join(f.root,w.package+".md"),"v1");ok(await submit(f,name,w,[w.package+".md"],[{name:w.package==="a"?"X":"Y",result:"fail"}]))}
  p=await push(f,name);const findings=[{severity:"risk",statement:"X 由乙修",disposition:"must-fix",scope:{kind:"packages",ids:["b"]},failure:1},{severity:"risk",statement:"Y 由甲修",disposition:"must-fix",scope:{kind:"packages",ids:["a"]},failure:2}];ok(await f.raw(["review",...args(name),"--key",p.waves[0].dispatchKey,"--summary","明确目标","--recommendation","rework","--findings",js(findings)]));
  p=await push(f,name);assert.equal(p.waves.length,2);const repairs=[...p.waves];for(const w of repairs){await writeFile(path.join(f.root,w.package+".md"),"v2");ok(await submit(f,name,w,[w.package+".md"]))}
  const beforeTask=await f.load(name),before=stageProjection(beforeTask),journal=()=>readFile(path.join(beforeTask.root,'journal.jsonl'),'utf8'),checkpoint=await journal();
  // 两个检查都引用乙修复版；临时偏离只暂停复验，恢复原字节后仍按原失败及同一材料版取证。
  await writeFile(path.join(f.root,"b.md"),"临时偏离");const waiting=ok(await f.raw(["gate",...args(name)]));assert.equal(waiting.failures.length,2);assert.ok(waiting.blockers.some(b=>/复验直接依据不可用/.test(b.requirement)&&b.evidence.some(ref=>ref.type==="material"&&ref.package==="b")));const stopped=await push(f,name);assert.equal(stopped.stop,"blocked");assert.deepEqual(stopped.waves,[]);assert.equal(await journal(),checkpoint)
  await writeFile(path.join(f.root,"b.md"),"v2");p=await push(f,name);assert.equal(p.waves.length,2);assert.ok(p.waves.every(w=>w.writable.length===0));if(reverse)p.waves.reverse();
  const wrong=await submit(f,name,p.waves[0],[p.waves[0].package+".md"],[{name:p.waves[0].package==="a"?"X":"Y",result:"pass"}]);assert.equal(wrong.ok,false);
  for(const w of p.waves){const checks=[{name:w.package==="a"?"X":"Y",result:"pass"}];assert.equal(ok(await submit(f,name,w,[],checks)).effect,"recordRecheck");assert.equal(ok(await submit(f,name,w,[],checks)).idempotent,true)}
  const after=stageProjection(await f.load(name));const versions=p=>[...p.material].map(([id,b])=>[id,b.report.reportId,b.report.ver]).sort();assert.deepEqual(versions(after),versions(before));assert.equal(after.failures.length,0);assert.equal(after.checks.length,2);p=await push(f,name);assert.equal(p.waves[0].role,"challenger");await review(f,name,p.waves[0].dispatchKey);const humanCard=cardView((await push(f,name)))
  // 同字节重新发布真实材料属于换版，不得沿用引用旧版的纯复验、评审或待签卡。
  const b=repairs.find(w=>w.package==="b");ok(await f.raw(["deliver",...args(name),"--key",(b.key??b.dispatchKey),"--outcome","delivered","--summary","实际再次发布相同字节","--paths","b.md"]))
  const latest=stageProjection(await f.load(name));assert.equal(latest.failures.length,2);assert.equal(latest.checks.length,0);assert.notEqual(latest.material.get("b").report.ver,before.material.get("b").report.ver)
  assert.equal((await f.raw(["decide",...args(name),"--choice","1","--decision-id",humanCard.decisionId])).ok,false)
})


test("逐项义务调整只处理 X；Owner 的 not-run 和独立证据齐备才结清",async t=>{
  const f=await fixture(t),name="scope-adjust";
  ok(await f.call(["open","--name",name,"--objective","合成目标","--entry","code-review","--expert-review","require","--replace",js({acceptance:["X","Y"]})]));let p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"],[{name:"X",result:"fail"},{name:"Y",result:"fail"}]));
  const g=ok(await f.raw(["gate",...args(name)])),x=g.failures.find(f=>f.name==="X"),originalFailure=stageProjection(await f.load(name)).failures.find(f=>f.name==='X').failureRef;
  const change={failure:x.failure,field:"intent.acceptance",obligation:"X",before:["X","Y"],after:["Y"],reason:"实际用户撤回 X"};
  const i=ok(await f.raw(["intent",...args(name),"--replace",js({acceptance:["Y"]}),"--check-scope-changes",js([change])]));await answer(f,name,i);assert.deepEqual((await f.raw(["gate",...args(name)])).failures.map(x=>x.name).sort(),["X","Y"]);
  p=await push(f,name);assert.equal(p.waves[0].role,"owner");await writeFile(path.join(f.root,"a.md"),"v2");const checks=[{name:"X",result:"not-run"},{name:"Y",result:"pass"}],ev=[{item:1,conclusion:"not-applicable",basis:"确切义务已撤回"}];
  assert.equal((await submit(f,name,p.waves[0],["a.md"],checks)).ok,false);ok(await submit(f,name,p.waves[0],["a.md"],checks,["--check-scope-evidence",js(ev)]));assert.deepEqual((await f.raw(["gate",...args(name)])).failures.map(x=>x.name),["X"]);
  p=await push(f,name);assert.equal(p.waves[0].role,"challenger");const bad=await f.raw(["review",...args(name),"--key",p.waves[0].dispatchKey,"--summary","无逐项证据","--recommendation","accept"]);assert.equal(bad.ok,false)
  const independent=[{...ev[0],basis:'独立核实 X 条款撤回，但 Y 仍按原义务'}],reviewed=await review(f,name,p.waves[0].dispatchKey,["--check-scope-evidence",js(independent)])
  const publicReady=await rawPublicTw(['status',...args(name)],{projectRoot:f.root}),slot=publicReady.ready.slots[0];assert.equal(slot.slot,'expert');const origin=slot.feedback.find(r=>r.report===reviewed.reportId+'@'+reviewed.ver),witness=origin.scopeEvidence[0];assert.equal(witness.basis,independent[0].basis);assert.equal(witness.obligation.text,'X');assert.match(witness.obligation.id,/^O/);assert.equal(witness.failureId,originalFailure.failureId);assert.equal(witness.conclusion,'not-applicable')
  const adjudicator=(await push(f,name)).waves[0];assert.equal(adjudicator.role,'expert');assert.ok(adjudicator.prompt.includes(independent[0].basis));assert.ok(adjudicator.prompt.includes(witness.obligation.id));ok(await f.raw(['review',...args(name),'--key',adjudicator.dispatchKey,'--verdict','accept','--summary','实际核对义务调整和独审依据','--check-scope-evidence',js([{...ev[0],basis:'裁决核实独审及实际调整依据'}])]))
  const ready=await f.raw(["gate",...args(name)]);assert.equal(ready.failures.length,0);assert.equal(ready.preHumanReady,true);assert.equal(ready.passed,false)
})

for(const directSource of [false,true])test("两次后继条件项随真实边同批激活，设计正文进入独立封条（"+(directSource?"原话":"确认卡")+"）",async t=>{
  const ids=["research","design","design-review"],workflow={stages:ids.map(id=>({id,label:id,outputs:[id],teamScene:id})),edges:[{from:"research",to:"design",outcome:"pass"},{from:"design",to:"design-review",outcome:"pass"}],terminalStages:["design-review"],gates:[{stage:"design-review",gateId:"design-approval",requirement:"required",artifactKind:"design"}]};
  const f=await fixture(t,{workflow,policy:{...FIX_POLICY,scenes:Object.fromEntries(ids.map(id=>[id,{core:false}]))}}),name="forward";
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],successors:[{from:"research",to:"design",outcome:"pass",packages:[{id:"design",model:{provider:"sample-provider",modelName:"sample-senior"},writable:["design.md:design"],done:["交付批准条件"],dependsOn:[]}],access:{presets:[{name:'stage-work'},{name:'stage-progress'}]}},{from:"design",to:"design-review",outcome:"pass",writable:["design-review.md:design-review"]}]};
  ok(await f.raw(["open","--name",name,"--objective","全流程","--raw-requirement","合成需求","--expert-review","skip",...(!directSource?["--fixture-access",js(access)]:[])]));
  let p
  if(directSource){
    ok(await f.raw(['plan',...args(name),'--path','research.md']));await answer(f,name,decisionView(ok(await f.raw(['dispatch-plan',...args(name)])),'intent'))
    const claim=structuredClone(access);claim.successors[0].packages[0].done=[{at:1}]
    const result=ok(await f.raw(['intent',...args(name),'--fixture-access',js(access),'--fixture-direction',js({quote:'用户明确授予两个后继条件的完整值及有限授权',fields:{'intent.access':claim}})]));assert.equal(result.contractConfirmed,true,js(result));p=await push(f,name)
  }else p=await push(f,name,["--fixture-plan","research.md:research"]);
  for(const stage of ids){assert.equal(p.stage,stage);assert.equal(p.stop,null);assert.equal(p.waves[0].role,"owner");await writeFile(path.join(f.root,stage+".md"),stage);ok(await submit(f,name,p.waves[0],[stage+".md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);p=await push(f,name)}
  assert.equal(cardView(p).kind,"human-gate");assert.ok(cardView(p).sealClaims.material.some(m=>m.path==="design.md"&&m.kind==="design"));const v=await f.load(name);for(const e of v.journal.filter(e=>e.type==="stage-advanced")){assert.ok(e.detail.activation);noKeyTree(v)}
  const declared=v.intent.successors[0].packages[0].done[0],activated=v.journal.find(e=>e.type==="stage-advanced"&&e.detail.to==="design");assert.match(declared.id,directSource?/^O\d+\.\d+$/:/^O1\.\d+$/);assert.deepEqual(activated.detail.activation.packages[0].done,[declared]);assert.equal(activated.detail.activation.source.selection?.grant??activated.detail.activation.source.kind,directSource?'callerReported':'accept-intake')
  const raw=await readFile(path.join(v.root,'journal.jsonl'),'utf8');assert.deepEqual(parseJournal(raw,{workflow}),v.journal);const d=v.journal.find(e=>e.type==='dispatched'&&e.detail.stage==='design');assert.equal(d.detail.lease.packageLife,activated.seq);assert.equal(d.detail.lease.stageEntrySeq,activated.seq)
  const {validateClauseFacts}=await import("../../runtime-v3/domain/clauses.mjs");assert.doesNotThrow(()=>validateClauseFacts(v.journal))
  for(const mismatch of [e=>{delete e.detail.activation},e=>{e.detail.activation.outcome='其他边'},e=>{delete e.detail.activation.source}]){const bad=structuredClone(v.journal);mismatch(bad.find(e=>e.seq===activated.seq));assert.throws(()=>validateClauseFacts(bad),{code:'STATE_CORRUPT'})}
  // 下层材料字节暂偏离，不得在原上层字节和评审未变的情况下签封；恢复可信同版后原卡可用。
  await writeFile(path.join(f.root,"research.md"),"暂时偏离")
  const stale=await f.raw(["decide",...args(name),"--choice","1","--decision-id",cardView(p).decisionId]);assert.equal(stale.ok,false,js(stale))
  assert.equal((await f.raw(["gate",...args(name)])).preHumanReady,false)
  await writeFile(path.join(f.root,"research.md"),"research")
  await answer(f,name,cardView(p));assert.equal((await push(f,name)).stop,"completed")
})

test("未删除包的失败跨合同调整保留，真正退出后同名新包不继承该失败",async t=>{
  const f=await fixture(t),name="package-life";await open(f,name);const plan=packages("a","b");ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const owners=(await push(f,name)).waves;
  for(const w of owners)ok(await f.raw(["deliver",...args(name),"--key",(w.key??w.dispatchKey),"--outcome","blocked","--summary","需要用户核对","--checks",js([{name:w.package==="a"?"X":"Y",result:"fail"}])]))
  const failures=async()=> (await f.raw(["gate",...args(name)])).failures.map(x=>x.name).sort()
  assert.deepEqual(await failures(),["X","Y"]);
  const revised=plan.map(p=>p.id==="a"?{...p,done:["修订原完成条件"]}:p);ok(await f.call(["plan",...args(name),"--packages",js(revised)]));assert.deepEqual(await failures(),["X","Y"]);
  const ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a");const card=ok(await f.raw(["plan",...args(name),"--resolve-blocked",js({package:"a",action:"remove",reason:"用户明确退出该包"}),"--blocked-ref",ref.ref]));await answer(f,name,card);assert.deepEqual(await failures(),["Y"]);
  ok(await f.call(["plan",...args(name),"--packages",js(revised)]));assert.deepEqual(await failures(),["Y"]);
  assert.equal(stageProjection(await f.load(name)).blocked.has("a"),false)
  assert.equal(stageProjection(await f.load(name)).blocked.has("b"),true)
})

// 在真实原子写的文件替换边界注入一次 I/O 中断，再从日志冷读。不是物理掉电测试；不新增生产旁路。
for(const fault of ["snapshot-before","journal-before","journal-after","report-view-before"])test("收单中断后冷读只见零生效或整批一次："+fault,async t=>{
  const f=await fixture(t),name="cut";await open(f,name);const w=(await push(f,name,["--fixture-plan","a.md:code-review"])).waves[0];await writeFile(path.join(f.root,"a.md"),"已核字节");
  const baseline=await f.load(name),original=fsPromises.rename;let injected=false;
  fsPromises.rename=async(from,to)=>{
    const rel=path.relative(baseline.root,to),target=fault.startsWith("snapshot")?rel.startsWith("snapshots/"):fault.startsWith("journal")?rel==="journal.jsonl":rel.startsWith("reports/");
    if(target&&!injected){injected=true;if(fault==="journal-after")await original(from,to);throw Object.assign(new Error("合成 I/O 中断"),{code:"EIO"})}
    return original(from,to)
  };syncBuiltinESMExports();
  let result;try{result=await submit(f,name,w,["a.md"])}finally{fsPromises.rename=original;syncBuiltinESMExports()}
  assert.equal(injected,true,"必须命中实际指定的替换边界");assert.equal(result.ok,false,js(result));
  assert.equal(result.receipt.effect,fault==="report-view-before"?"partial":"unknown");assert.equal(result.receipt.disposition,"RECOVER");
  const cold=await f.load(name),applied=fault==="journal-after"||fault==="report-view-before";
  assert.equal(cold.reports.length,applied?1:0);assert.equal(cold.artifacts.items.length,applied?1:0);
  const retry=ok(await submit(f,name,w,["a.md"]));assert.equal(Boolean(retry.idempotent),applied);
  const after=await f.load(name);assert.equal(after.reports.length,1);assert.equal(after.artifacts.items.length,1);
  const committed=after.journal.filter(e=>e.type==="report-committed");assert.equal(committed.length,1);
  noKeyTree(after);assert.equal(committed[0].detail.dispatchKey,(w.key??w.dispatchKey))
})

for(const reverse of [false,true])test("一包恢复与旁包刷新可交换确认且保留各自完整效果："+(reverse?"反序":"正序"),async t=>{
  const f=await fixture(t),name="mixed-cards",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const waves=(await push(f,name)).waves
  const a=waves.find(w=>w.package==="a"),b=waves.find(w=>w.package==="b");await writeFile(path.join(f.root,"a.md"),"a1");ok(await submit(f,name,a,["a.md"]));ok(await f.raw(["deliver",...args(name),"--key",(b.key??b.dispatchKey),"--outcome","blocked","--summary","需明确重试"]))
  const pending=await push(f,name);if(pending.waves?.length){assert.equal(pending.waves[0].role,"challenger");await review(f,name,pending.waves[0].dispatchKey);await push(f,name)}
  const status=await f.raw(["run",...args(name)]),ref=status.blockedPackages.find(x=>x.package==="b")
  const revised=plan.map(p=>p.id==="b"?{...p,done:["修订 b"]}:p)
  const recovery=ok(await f.raw(["plan",...args(name),"--resolve-blocked",js({package:"b",action:"retry",reason:"核对新义务"}),"--blocked-ref",ref.ref,"--packages",js(revised)]))
  await writeFile(path.join(f.root,"a.md"),"a2")
  const refresh=ok(await f.raw(["refresh-artifacts",...args(name),"--package","a","--reason","确认旁包新字节"]))
  assert.notEqual(recovery.decisionId,refresh.decisionId);assert.equal(refresh.pendingDecisions.length,2)
  for(const card of reverse?[refresh,recovery]:[recovery,refresh])await answer(f,name,card)
  const state=await f.load(name),proj=stageProjection(state);assert.equal(fixtureTexts(state.packages.find(x=>x.id==="b").done[0]),"修订 b");assert.equal(proj.blocked.has("b"),false)
  assert.equal(proj.material.get("a").report.origin,"user-authorized-lead-refresh");assert.equal(state.journal.filter(e=>e.type==="blocked-resolved").length,1)
})


test("撤下层封条会沿实际走边和报告依据失效；上层原字节及报告版均未变化",async t=>{
  const stages=["research","design"],workflow={stages:stages.map(id=>({id,label:id,outputs:[id],teamScene:id})),edges:[{from:"research",to:"design",outcome:"pass"}],terminalStages:["design"],gates:[{stage:"research",gateId:"research-approval",requirement:"required",artifactKind:"research"},{stage:"design",gateId:"design-approval",requirement:"required",artifactKind:"design"}]}
  const f=await fixture(t,{workflow,policy:{...FIX_POLICY,scenes:{research:{core:false},design:{core:false}}}}),name="lower-seal"
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],successors:[{from:"research",to:"design",outcome:"pass",writable:["design.md:design"]}]}
  ok(await f.raw(["open","--name",name,"--objective","两阶段明确工作","--raw-requirement","合成需求","--expert-review","skip","--fixture-access",js(access)]))
  let p=await push(f,name,["--fixture-plan","research.md:research"]);await writeFile(path.join(f.root,"research.md"),"research");ok(await submit(f,name,p.waves[0],["research.md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);const lowerCard=cardView((await push(f,name)))
  const lower=await answer(f,name,lowerCard);const upper=await push(f,name);assert.equal(upper.stage,"design");await writeFile(path.join(f.root,"design.md"),"design");ok(await submit(f,name,upper.waves[0],["design.md"],[{name:"X",result:"pass"}]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);const upperCard=cardView((await push(f,name)))
  const before=await f.load(name),initial=stageProjection(before);assert.ok(initial.checks.some(r=>r.checkId===before.reports.find(row=>row.payload?.checks?.some(c=>c.description==="X"))?.payload.checks.find(c=>c.description==="X").checkId));assert.ok(upperCard.sealClaims.prerequisites.some(r=>r.type==='transition'))
  await withTaskWrite(before,()=>commitRecipe(before,[revokeSeal(before,lowerCard.decisionId,'用户明确撤回原下层验收封条')]))
  const after=await f.load(name),current=stageProjection(after);assert.ok(current.inputs.some(ref=>!current.evidence.valid(ref)));assert.ok(!current.checks.some(r=>r.check==="X"));assert.equal(current.material.get(null).report.reportId,initial.material.get(null).report.reportId);assert.equal(await readFile(path.join(f.root,"design.md"),"utf8"),"design")
  assert.equal((await f.raw(["gate",...args(name)])).preHumanReady,false);assert.equal((await f.raw(["decide",...args(name),"--choice","1","--decision-id",upperCard.decisionId])).ok,false)
})

for(const afterRename of [false,true])test("恢复卡日志替换中断："+(afterRename?"整批已生效":"零生效"),async t=>{
  const f=await fixture(t),name="recovery-cut",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",(w.key??w.dispatchKey),"--outcome","blocked","--summary","合成受阻"]))
  const refs=(await f.raw(["run",...args(name)])).blockedPackages,ref=refs.find(x=>x.package==="a"),revised=plan.map(x=>x.id==="a"?{...x,done:["修改 a"]}:x)
  const card=ok(await f.raw(["plan",...args(name),"--resolve-blocked",js({package:"a",action:"retry",reason:"实际新方向"}),"--blocked-ref",ref.ref,"--packages",js(revised)])),task=await f.load(name)
  const rename=fsPromises.rename;let hit=false
  fsPromises.rename=async(from,to)=>{if(!hit&&to===path.join(task.root,"journal.jsonl")){hit=true;if(afterRename)await rename(from,to);throw Object.assign(Error("合成恢复中断"),{code:"EIO"})}return rename(from,to)};syncBuiltinESMExports()
  try{assert.equal((await f.raw(["decide",...args(name),"--choice","1","--decision-id",card.decisionId])).ok,false)}finally{fsPromises.rename=rename;syncBuiltinESMExports()}
  assert.equal(hit,true);const cold=await f.load(name);assert.equal(stageProjection(cold).blocked.has("a"),!afterRename);assert.equal(stageProjection(cold).blocked.has("b"),true);assert.equal(fixtureTexts(cold.packages.find(x=>x.id==="a").done[0]),afterRename?"修改 a":"交付 a")
  const replay=await answer(f,name,card);assert.equal(Boolean(replay.replay),afterRename);const final=await f.load(name),resolution=final.journal.find(e=>e.type==="blocked-resolved")
  assert.equal(final.journal.filter(e=>e.type==="blocked-resolved").length,1);assert.ok(final.journal.some(e=>e.type==="package-resources-committed"&&e.commit.id===resolution.commit.id));assert.ok(final.journal.some(e=>e.type==="decided"&&e.commit.id===resolution.commit.id))
})


test("包级换模回滚只登记该包资源，冷读生效并可按原模型续派",async t=>{
  const f=await fixture(t),name="rollback-resource",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));let p=await push(f,name)
  for(const w of p.waves){ok(await f.raw(["agent-map",...args(name),"--key",(w.key??w.dispatchKey),"--agent","fixture-"+w.package]));await writeFile(path.join(f.root,w.package+".md"),w.package);ok(await submit(f,name,w,[w.package+".md"]))}
  p=await push(f,name);ok(await f.raw(["review",...args(name),"--key",p.waves[0].dispatchKey,"--summary","仅 a 返工","--recommendation","rework","--findings",js([{severity:"risk",statement:"a 尚需修订",disposition:"must-fix",scope:{kind:"packages",ids:["a"]}}])]))
  const base=await f.load(name),oldModel=base.packages[0].model;const changed=plan.map(x=>x.id==="a"?{...x,model:{provider:"fixture-other",modelName:"other"}}:x)
  ok(await f.call(["plan",...args(name),"--packages",js(changed)]));const fresh=cardView((await push(f,name)));assert.equal(fresh.requiresFreshSession.package,"a");await answer(f,name,fresh,3)
  const cold=await f.load(name),rollback=cold.journal.find(e=>e.type==="package-resources-committed"&&e.detail.decisionId===fresh.decisionId)
  assert.deepEqual(rollback.detail.delta.changes.map(x=>x.id),["a"]);assert.deepEqual(cold.packages[0].model,oldModel);assert.deepEqual(cold.packages[1],base.packages[1]);assert.ok(cold.journal.some(e=>e.type==="decided"&&e.commit.id===rollback.commit.id));await rm(path.join(cold.root,"packages.json"));assert.deepEqual((await f.load(name)).packages,cold.packages)
  p=await push(f,name);assert.equal(p.waves.length,1);assert.deepEqual(p.waves[0].modelRef,oldModel)
})

test("已登记文件的恢复不能与在途写者并行，归档不会把未验收标为成功",async t=>{
  const f=await fixture(t),name="restore-live";await open(f,name);let p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"]));p=await push(f,name)
  ok(await f.raw(["review",...args(name),"--key",p.waves[0].dispatchKey,"--summary","需修订","--recommendation","rework","--findings",js([{severity:"risk",statement:"需修订",disposition:"must-fix",scope:{kind:"all-covered"}}])]))
  p=await push(f,name);assert.equal(p.waves[0].role,"owner");await writeFile(path.join(f.root,"a.md"),"成员实际新字节");const base=await f.load(name)
  assert.equal((await f.raw(["restore","--fixture-confirm",...args(name),"--path","a.md"])).code,"WRITER_SAFETY_UNKNOWN");assert.equal(await readFile(path.join(f.root,"a.md"),"utf8"),"成员实际新字节");assert.equal((await f.load(name)).journal.length,base.journal.length)
  const preview=await f.raw(["archive",...args(name)]);assert.equal(preview.form,"partial");assert.equal((await f.raw(["archive",...args(name),"--fixture-confirm"])).code,"WRITER_SAFETY_UNKNOWN")
})


for(const reverse of [false,true])test("普通包资源变更分别冻结完整新值，答复顺序不改变业务结果："+(reverse?"反序":"正序"),async t=>{
  const f=await fixture(t),name="plan-resource",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const first=await push(f,name)
  for(const w of first.waves)ok(await f.raw(["deliver",...args(name),"--key",(w.key??w.dispatchKey),"--outcome","blocked","--summary","待合同 clarification"]))
  const cards=[];for(const id of ["a","b"]){const proposal=plan.map(p=>p.id===id?{...p,done:["新义务 "+id]}:p),card=ok(await f.raw(["plan",...args(name),"--packages",js(proposal)]));assert.equal(card.kind,"package-edit");cards.push(card)}
  const before=await f.load(name);assert.deepEqual(fixtureTexts(before.packages.map(p=>p.done[0])),["交付 a","交付 b"])
  for(const card of reverse?[...cards].reverse():cards)await answer(f,name,card)
  const after=await f.load(name);assert.deepEqual(fixtureTexts(after.packages.map(p=>p.done[0])),["新义务 a","新义务 b"]);assert.equal(stageProjection(after).blocked.size,2)
  const events=after.journal.filter(e=>e.type==="package-resources-committed"&&!e.detail.proposedOnly);assert.equal(events.length,2);assert.ok(events.every(e=>e.detail.delta.changes.length===1&&!e.detail.delta.topology))
})

test("DAG 上游同字节刷新后先补实际下游，再派独审；旁包材料版不变",async t=>{
  const f=await fixture(t),name="dag-refresh",plan=packages("a","b","c");plan[1].dependsOn=["a"];await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));let p=await push(f,name)
  for(let i=0;i<8&&p.stop!=="awaiting-user";i++){
    for(const w of p.waves){if(w.role==="owner"){await writeFile(path.join(f.root,w.package+".md"),w.package);ok(await submit(f,name,w,[w.package+".md"]))}else await review(f,name,(w.key??w.dispatchKey))}p=await push(f,name)
  }
  assert.equal(cardView(p).kind,"human-gate");const before=stageProjection(await f.load(name)),c=before.material.get("c").report
  const refresh=ok(await f.raw(["refresh-artifacts",...args(name),"--package","a","--reason","实际合法同字节发布新版"]));await answer(f,name,refresh)
  const stale=stageProjection(await f.load(name));assert.ok(stale.invalidMaterials.has("b"));assert.ok(stale.validMaterials.has("c"));p=await push(f,name)
  assert.equal(p.waves.length,1,js(p));assert.equal(p.waves[0].package,"b");assert.equal(p.waves[0].role,"owner");ok(await submit(f,name,p.waves[0],["b.md"]))
  p=await push(f,name);assert.equal(p.waves[0].role,"challenger");await review(f,name,p.waves[0].dispatchKey);p=await push(f,name);assert.equal(cardView(p).kind,"human-gate")
  const current=stageProjection(await f.load(name));assert.equal(current.material.get("c").report.reportId,c.reportId);assert.equal(current.invalidMaterials.size,0);await answer(f,name,cardView(p));assert.equal((await push(f,name)).stop,"completed")
})

test("无快照也无候选时可指名原验收请求原范围重新取证，取消不消费原门",async t=>{
  const f=await fixture(t),name="retake",{owner,card}=await soloConverged(f,name),base=await f.load(name),file=base.artifacts.items[0]
  await rm(path.join(base.root,file.snapshotRef));await rm(path.join(f.root,file.path))
  const cmd=["refresh-artifacts",...args(name),"--retake",card.decisionId,"--reason","当前没有可恢复或可读取材料，原范围重新取证"]

  const first=ok(await f.raw(cmd));await answer(f,name,first,2);const pending=await f.raw(["run",...args(name)]);assert.ok((pending.pendingDecisions??[pending]).some(c=>c.decisionId===card.decisionId))
  const next=ok(await f.raw(cmd));await answer(f,name,next);const state=await f.load(name),e=state.journal.find(e=>e.type==="artifact-retake-requested");assert.ok(e);assert.ok(state.journal.some(x=>x.type==="decided"&&x.detail.decisionId===card.decisionId&&x.detail.disposition==="superseded"&&x.commit.id===e.commit.id));assert.equal(state.journal.filter(x=>x.type==="seal-issued").length,0)
  const p=await push(f,name);assert.equal(p.waves.length,1,js(p));assert.equal(p.waves[0].role,"owner");assert.notEqual(p.waves[0].dispatchKey,owner.dispatchKey)
  await writeFile(path.join(f.root,"a.md"),"重新生成");ok(await submit(f,name,p.waves[0],["a.md"]));const q=await push(f,name);await review(f,name,q.waves[0].dispatchKey);const end=cardView((await push(f,name)));await answer(f,name,end);assert.equal((await push(f,name)).stop,"completed")
})


test('受托签封不随组合变更扩大：原卡绑定的材料换字节后拒签',async t=>{
 const f=await nativeSealFixture(t,'seal-material-change'),name='seal-material-change';await f.event((v,c)=>delegateSeal(v,c,f.reviewer,'只委派实际材料这张卡'));await writeFile(path.join(f.root,'a.md'),'换字节')
 const before=(await f.load()).journal;const refused=await f.member(f.reviewer)(['decide',...args(name),'--decision-id',f.card.decisionId,'--choice','1','--delegated']);assert.equal(refused.ok,false);assert.deepEqual((await f.load()).journal,before);assert.equal((await f.lead(['gate',...args(name)])).passed,false)
})

test("精确撤回条款原文与检查名可以不同；实际关联及独立证据缺一不可",async t=>{
  const f=await fixture(t),name="scope-meaning",obligation="必须核对兼容性报告中的全部字段",other="保留错误报告";await open(f,name,["--replace",js({acceptance:[obligation,other]})]);const p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"],[{name:"format-check",result:"fail"}]));const failed=(await f.raw(["gate",...args(name)])).failures[0].failure
  const change={failure:failed,field:"intent.acceptance",obligation,before:[obligation,other],after:[other],reason:"明确撤回此条款所要求的 format-check，不撤其他义务"}
  const proposal=["intent",...args(name),"--replace",js({acceptance:[other]})];assert.equal((await f.raw([...proposal,"--check-scope-changes",js([{...change,obligation:"不存在的条款"}])])).code,"CHECK_SCOPE_INVALID")
  const i=ok(await f.raw([...proposal,"--check-scope-changes",js([change])]));assert.equal((await f.raw(["gate",...args(name)])).failures.length,1);await answer(f,name,i)
  const before=await f.load(name),checkpoint=await readFile(path.join(before.root,'journal.jsonl'),'utf8');await writeFile(path.join(f.root,"a.md"),"临时偏离");const withheld=await push(f,name);assert.equal(withheld.stop,"blocked");assert.deepEqual(withheld.waves,[]);assert.equal(await readFile(path.join(before.root,'journal.jsonl'),'utf8'),checkpoint);await writeFile(path.join(f.root,"a.md"),"v1")
  let next=await push(f,name);assert.equal(next.waves[0].role,"owner");assert.deepEqual(next.waves[0].writable,[]);const checks=[{name:"format-check",result:"not-run"}],evidence=[{item:1,conclusion:"not-applicable",basis:"实际撤回的是该格式检查义务；其余错误报告义务继续核对"}]
  const observation=ok(await submit(f,name,next.waves[0],[],checks,["--check-scope-evidence",js(evidence)]));assert.equal((await f.raw(["gate",...args(name)])).failures.length,1)
  const observed=await rawPublicTw(['status',...args(name)],{projectRoot:f.root}),scope=observed.ready.slots[0].checks.observations.find(r=>r.scopeConclusion==='not-applicable');assert.ok(scope,JSON.stringify(observed));assert.equal(scope.report,observation.reportId+'@'+observation.ver);assert.equal(scope.result,'not-run');assert.equal(scope.description,'format-check');assert.equal(scope.obligation.text,obligation);assert.match(scope.obligation.id,/^O/);assert.equal(scope.failureId,failed.failureId);assert.equal(scope.basis,evidence[0].basis)
  next=await push(f,name);const line=next.waves[0].prompt.split('\n').find(x=>x.startsWith('实际检查：')&&x.includes(scope.report));assert.ok(line);for(const fact of [scope.description,scope.failureId,scope.obligation.id,scope.obligation.text,scope.basis])assert.ok(line.includes(fact),line)
  const missing=await f.raw(["review",...args(name),"--key",next.waves[0].dispatchKey,"--summary","缺精确核对","--recommendation","accept"]);assert.equal(missing.ok,false)
  await review(f,name,next.waves[0].dispatchKey,["--check-scope-evidence",js(evidence)]);const gate=await f.raw(["gate",...args(name)]);assert.equal(gate.failures.length,0);assert.equal(gate.preHumanReady,true)
})

for(const routeFirst of [false,true])test("路线改判与刷新都指名原门时不能同时承诺："+(routeFirst?"路线先":"刷新先"),async t=>{
  const workflow={stages:[{id:"research",label:"研究",outputs:["research"],teamScene:"research",route:{feature:"spec",defaultOutcome:"no-spec",onExplicit:{run:"spec",skip:"no-spec"}}},{id:"design",label:"设计",outputs:["design"],teamScene:"design"},{id:"spec",label:"规范",outputs:["spec"],teamScene:"spec"}],edges:[{from:"research",to:"design",outcome:"no-spec"},{from:"research",to:"spec",outcome:"spec"}],terminalStages:["design","spec"],gates:[{stage:"research",gateId:"research-approval",requirement:"required",artifactKind:"research"}]}
  const f=await fixture(t,{workflow,policy:{...FIX_POLICY,scenes:{research:{core:false},design:{core:false},spec:{core:false}}}}),name="route-conflict"
  ok(await f.raw(["open","--name",name,"--objective","全流程","--raw-requirement","合成需求","--expert-review","skip"]));let p=await push(f,name,["--fixture-plan","a.md:research"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);p=await push(f,name);assert.equal(cardView(p).kind,"human-gate")
  const route=["route",...args(name),"--route","spec","--decision","run"],refresh=["refresh-artifacts",...args(name),"--reason","按用户方向刷新"]
  const first=ok(await f.raw(routeFirst?route:refresh)),other=await f.raw(routeFirst?refresh:route);assert.equal(other.code,"DECISION_PENDING",js(other));await answer(f,name,first,2)
  const second=ok(await f.raw(routeFirst?refresh:route));assert.notEqual(second.decisionId,first.decisionId);await answer(f,name,second,2);assert.ok((await f.raw(["run",...args(name)])).decisionId===cardView(p).decisionId)
})


test('同步人授：刷新完整材料一次确认；独立卡与原 B 同批、重复原答零写',async t=>{
 const f=await fixture(t),name='refresh-confirm';await soloConverged(f,name);await writeFile(path.join(f.root,'a.md'),'新字节');const before=await f.load(name),card=ok(await f.raw(['refresh-artifacts',...args(name),'--reason','实际用户核对新材料']));assert.equal(card.kind,'artifact-refresh');assert.deepEqual((await f.load(name)).reports,before.reports)
 await answer(f,name,card);const after=await f.load(name),report=after.journal.findLast(e=>e.type==='report-committed'),decided=after.journal.find(e=>e.type==='decided'&&e.detail.decisionId===card.decisionId);assert.equal(report.commit.id,decided.commit.id);await answer(f,name,card);assert.deepEqual((await f.load(name)).journal,after.journal);noKeyTree(after)
})

test('两张相关资源卡不能并立承诺；同原用户选择只解目标且旁包不被重写',async t=>{
 const f=await fixture(t),name='resource-conflict',plan=packages('a','b');await open(f,name);ok(await f.call(['plan',...args(name),'--packages',js(plan)]));const wave=(await push(f,name)).waves;for(const w of wave)ok(await f.raw(['deliver',...args(name),'--key',(w.key??w.dispatchKey),'--outcome','blocked','--summary','请用户核范围']));const status=await f.raw(['status',...args(name)]),a=status.blockedPackages.find(p=>p.package==='a');const next=plan.map(p=>p.id==='a'?{...p,writable:['a.md:code-review','a-extra.md:code-review']}:p)
 const card=ok(await f.raw(['plan',...args(name),'--resolve-blocked',js({package:'a',action:'retry',reason:'实际新范围'}),'--blocked-ref',a.ref,'--packages',js(next)]));assert.equal(card.kind,'package-recovery');const original=await f.load(name);await answer(f,name,card);const after=await f.load(name);assert.equal(stageProjection(after).blocked.has('a'),false);assert.equal(stageProjection(after).blocked.has('b'),true);assert.deepEqual(after.packages.find(p=>p.id==='a').writable,next[0].writable);await answer(f,name,card);assert.deepEqual((await f.load(name)).journal,after.journal);noKeyTree(after)
})

test("仅变更共享包顺序的恢复卡取消零效果、确认原子记录顺序及目标解阻",async t=>{
  const f=await fixture(t),name="topology-retry",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",(w.key??w.dispatchKey),"--outcome","blocked","--summary","受阻"]))
  const state=await f.load(name),candidate=[...state.packages].reverse(),ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a"),command=["plan",...args(name),"--packages",js(candidate),"--resolve-blocked",js({package:"a",action:"retry",reason:"实际调整顺序后重试"}),"--blocked-ref",ref.ref]
  const cancel=ok(await f.raw(command));assert.equal(cancel.ledger?.facts.effect.delta.changes.length,0);assert.ok(cancel.ledger?.facts.effect.delta.topology);assert.equal(cancel.ledger?.facts.authority,undefined);await answer(f,name,cancel,2)
  let cold=await f.load(name);assert.deepEqual(cold.packages,state.packages);assert.equal(stageProjection(cold).blocked.size,2)
  const confirm=ok(await f.raw(command));await answer(f,name,confirm);cold=await f.load(name);const e=cold.journal.findLast(x=>x.type==="package-resources-committed"),resolved=cold.journal.findLast(x=>x.type==="blocked-resolved");assert.deepEqual(cold.packages,candidate);assert.equal(e.detail.delta.changes.length,0);assert.ok(e.detail.delta.topology);assert.equal(e.commit.id,resolved.commit.id);assert.ok(cold.journal.some(x=>x.type==="decided"&&x.detail.decisionId===confirm.decisionId&&x.commit.id===e.commit.id))
  assert.equal(stageProjection(cold).blocked.has("a"),false);assert.equal(stageProjection(cold).blocked.has("b"),true);await rm(path.join(cold.root,"packages.json"));const rebuilt=await f.load(name);assert.deepEqual(rebuilt.packages,candidate);assert.equal(stageProjection(rebuilt).blocked.has("b"),true)
})

test("缺省 dependsOn 与空数组同值，单卡恢复取消及独立刷新后可重签和冷重放",async t=>{
  const f=await fixture(t),name="default-deps",plan=packages("a","b").map(({dependsOn,...p})=>p);await open(f,name);ok(await f.raw(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name),a=p.waves.find(w=>w.package==="a"),b=p.waves.find(w=>w.package==="b");await writeFile(path.join(f.root,"b.md"),"乙旧版");ok(await submit(f,name,b,["b.md"]));ok(await f.raw(["deliver",...args(name),"--key",(a.key??a.dispatchKey),"--outcome","blocked","--summary","等待具体要求"]));const before=await f.load(name),ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a").ref,next=plan.map(p=>p.id==="a"?{...p,done:["新验收"]}:p),command=["plan",...args(name),"--packages",js(next),"--resolve-blocked",js({package:"a",action:"retry",reason:"实际新要求"}),"--blocked-ref",ref];assert.ok(before.packages.every(p=>Array.isArray(p.dependsOn)&&!p.dependsOn.length));const recovery=ok(await f.raw(command));assert.equal(recovery.kind,"package-recovery");assert.equal(recovery.ledger?.facts.effect.delta.changes.length,1);assert.equal(recovery.ledger?.facts.effect.delta.changes[0].id,"a");assert.deepEqual(recovery.ledger?.facts.effect.delta.changes[0].before.dependsOn,[])
  await writeFile(path.join(f.root,"b.md"),"乙新版");const refresh=ok(await f.raw(["refresh-artifacts",...args(name),"--package","b","--reason","实际新版"]));await answer(f,name,recovery,2);await answer(f,name,refresh);const current=await f.load(name);assert.deepEqual(current.packages,before.packages);assert.equal((await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a").ref,ref)
  const replacement=ok(await f.raw(command));assert.notEqual(replacement.decisionId,recovery.decisionId);await answer(f,name,replacement);await rm(path.join(current.root,"packages.json"),{force:true});const cold=await f.load(name);assert.deepEqual(fixtureTexts(cold.packages[0].done),["新验收"]);assert.deepEqual(cold.packages[0].dependsOn,[]);assert.deepEqual(cold.packages[1],before.packages[1]);assert.equal(stageProjection(cold).blocked.has("a"),false);assert.equal(stageProjection(cold).material.get("b").report.origin,"user-authorized-lead-refresh")
})


test("已修复并复评的检查随原材料暂时失效；恢复同版不造发布或新轮次",async t=>{
  const f=await fixture(t),name="repaired-material",file="a.md",access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"restore",path:file,kind:"code-review",mode:"current",uses:1}]};await open(f,name,["--fixture-access",js(access)]);let p=await push(f,name,["--fixture-plan",file+":code-review"]);await writeFile(path.join(f.root,file),"v1");ok(await submit(f,name,p.waves[0],[file],[{name:"lint",result:"fail"}]));p=await push(f,name);assert.equal(p.waves[0].kind,"respond");await writeFile(path.join(f.root,file),"v2");ok(await submit(f,name,p.waves[0],[file],[{name:"lint",result:"pass"}]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey)
  const base=await f.load(name),checkpoint=await readFile(path.join(base.root,"journal.jsonl"),"utf8"),before=stageProjection(base);assert.equal(before.failures.length,0);assert.equal((await f.raw(["gate",...args(name)])).preHumanReady,true)
  await writeFile(path.join(f.root,file),"暂偏离");const gated=ok(await f.raw(["gate",...args(name)]));assert.equal(gated.passed,false);assert.equal(gated.failures.length,1);assert.ok(gated.blockers.some(b=>/复验直接依据不可用/.test(b.requirement)));const run=ok(await f.raw(["run",...args(name)]));assert.equal(run.status,"blocked");for(let i=0;i<2;i++){const stop=await push(f,name);assert.equal(stop.stop,"blocked");assert.deepEqual(stop.waves,[])}assert.equal(await readFile(path.join(base.root,"journal.jsonl"),"utf8"),checkpoint)
  ok(await f.raw(["restore","--fixture-confirm",...args(name),"--path",file]));const after=await f.load(name);assert.deepEqual(after.artifacts.items,base.artifacts.items);assert.equal(after.reports.length,base.reports.length);assert.equal(after.journal.filter(e=>e.type==="dispatched").length,base.journal.filter(e=>e.type==="dispatched").length);assert.equal((await f.raw(["gate",...args(name)])).failures.length,0);assert.equal((await f.raw(["gate",...args(name)])).preHumanReady,true);const next=await push(f,name);assert.equal(next.stop,"awaiting-user");assert.equal(cardView(next).kind,"human-gate");assert.equal(next.waves?.length??0,0)
})

test("一包纯复验依赖暂不可核验不阻止旁包的独立复验",async t=>{
  const f=await fixture(t),name="separate-rechecks";await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(packages("a","b"))]));let p=await push(f,name);for(const w of p.waves){await writeFile(path.join(f.root,w.package+".md"),"v1");ok(await submit(f,name,w,[w.package+".md"],[{name:w.package==="a"?"X":"Y",result:"fail"}]))}
  p=await push(f,name);const findings=[{severity:"risk",statement:"甲独立修复",disposition:"must-fix",scope:{kind:"packages",ids:["a"]},failure:1},{severity:"risk",statement:"乙独立修复",disposition:"must-fix",scope:{kind:"packages",ids:["b"]},failure:2}];ok(await f.raw(["review",...args(name),"--key",p.waves[0].dispatchKey,"--recommendation","rework","--summary","明确分别修复","--findings",js(findings)]));p=await push(f,name);assert.equal(p.waves.length,2);for(const w of p.waves){await writeFile(path.join(f.root,w.package+".md"),"v2");ok(await submit(f,name,w,[w.package+".md"]))}
  const base=await f.load(name);await writeFile(path.join(f.root,"a.md"),"暂偏离");p=await push(f,name);assert.equal(p.waves.length,1);assert.equal(p.waves[0].package,"b");assert.deepEqual(p.waves[0].writable,[]);assert.equal(ok(await submit(f,name,p.waves[0],[],[{name:"Y",result:"pass"}])).effect,"recordRecheck");assert.equal((await push(f,name)).stop,"blocked");const gated=await f.raw(["gate",...args(name)]);assert.deepEqual(gated.failures.map(x=>x.name),["X"])
  await writeFile(path.join(f.root,"a.md"),"v2");p=await push(f,name);assert.equal(p.waves.length,1);assert.equal(p.waves[0].package,"a");assert.deepEqual(p.waves[0].writable,[]);assert.equal(ok(await submit(f,name,p.waves[0],[],[{name:"X",result:"pass"}])).effect,"recordRecheck");const after=await f.load(name);assert.deepEqual(after.artifacts.items,base.artifacts.items);assert.equal((await f.raw(["gate",...args(name)])).failures.length,0);assert.equal((await push(f,name)).waves[0].role,"challenger")
})


// 任务 2 U3/U4：原真实宽单仍有钥匙，实际选窄与收单用同一权威锁。
test("U3/U4：blocked 重试后选择替换先于旧宽单新发布；只读保留项原样重列",async t=>{
  const f=await fixture(t),name="narrow-retain",files=["a.md","b,c.md"]
  await open(f,name)
  ok(await f.raw(["plan",...args(name),...files.flatMap(p=>["--path",p])]))
  let p=await push(f,name),baseWave=p.waves[0]
  for(const file of files)await writeFile(path.join(f.root,file),file)
  ok(await submit(f,name,baseWave,files))
  p=await push(f,name)
  ok(await f.raw(["review",...args(name),"--key",p.waves[0].dispatchKey,"--recommendation","rework","--summary","核对结果","--findings",js([{severity:"blocker",statement:"a 需修订",disposition:"must-fix",scope:{kind:"all-covered"}}])]))
  const wide=(await push(f,name)).waves[0],blocked=["deliver",...args(name),"--key",wide.dispatchKey,"--outcome","blocked","--summary","需要明确实际修复范围","--no-checks"]
  ok(await f.raw(blocked))
  const rec=ok(await f.raw(["plan",...args(name),"--resolve-blocked",js({action:"retry",reason:"用户明确继续"}),"--blocked-ref",wide.dispatchKey+"#v1"]))
  await answer(f,name,rec)
  const selected=ok(await f.raw(["plan",...args(name),"--path","a.md"]));assert.deepEqual(selected.approved,["a.md:code-review","b,c.md:code-review"])
  const task=await f.load(name),before=task.journal.length,old=task.journal.find(e=>e.type==="dispatched"&&e.detail.key===wide.dispatchKey)
  assert.ok(old.detail.lease.writeNow.some(w=>w.path==='b,c.md'));noKeyTree(task)
  const repeat=ok(await f.raw(blocked));assert.equal(repeat.idempotent,true)
  const rejected=await submit(f,name,wide,["a.md"]);assert.equal(rejected.code,"INTAKE_REJECTED",js(rejected));assert.match(rejected.message,/选择已被替换/)
  assert.equal((await f.load(name)).journal.length,before)
  const narrow=(await push(f,name)).waves[0];assert.deepEqual(narrow.writable,[{path:"a.md",artifactKind:"code-review"}]);assert.match(narrow.prompt,/只读原样保留/)
  const state=await f.load(name),d=state.journal.find(e=>e.type==="dispatched"&&e.detail.key===narrow.dispatchKey);assert.ok(d.detail.ownerSelectionRef);assert.equal(old.detail.ownerSelectionRef,undefined)
  const keep=d.detail.lease.keepRefs.filter(f=>f.path==='b,c.md');assert.equal(keep.length,1);assert.equal(d.detail.lease.allowedRemoveRefs.length,0);assert.equal(d.detail.lease.writeNow.some(w=>w.path==='b,c.md'),false)
  await writeFile(path.join(f.root,"a.md"),"修复")
  assert.equal((await submit(f,name,narrow,["a.md"])).code,"MATERIAL_KEEP_REQUIRED")
  const accepted=ok(await f.raw(["deliver",...args(name),"--key",narrow.dispatchKey,"--outcome","delivered","--summary","改 a 保留 b","--path","a.md","--path","b,c.md","--pass-check","结构核对"]));assert.deepEqual(accepted.manifest,files);assert.equal(accepted.kept,undefined);assert.ok(accepted.registered.some(f=>f.path==="b,c.md"))
  assert.equal((await submit(f,name,wide,files)).code,"INTAKE_REJECTED")
})

test("U8：Expert 缺证确认不授额、不换材料；空写界真实补证后复评",async t=>{
  const f=await fixture(t),name="directed-evidence"
  ok(await f.call(["open","--name",name,"--objective","合成目标","--entry","code-review","--expert-review","require"]))
  ok(await f.raw(["plan",...args(name),"--path","a.md"]))
  let p=await push(f,name);await writeFile(path.join(f.root,"a.md"),"材料");ok(await submit(f,name,p.waves[0],["a.md"]))
  p=await push(f,name);await review(f,name,p.waves[0].dispatchKey)
  p=await push(f,name);assert.equal(p.waves[0].role,"expert")
  const expert=p.waves[0].dispatchKey
  ok(await f.raw(["review",...args(name),"--key",expert,"--verdict","need-more-evidence","--summary","缺实际结构检查凭证；补跑结构核对"]))
  p=await push(f,name);assert.equal(p.stop,"awaiting-user");assert.equal(cardView(p).expertWait.technical,"need-more-evidence");assert.deepEqual(cardView(p).choices.map(c=>c.label),["结束任务"])
  const prep=["refresh-artifacts",...args(name),"--retake",cardView(p).decisionId,"--reason","用户要求补跑原结构核对","--evidence",js({paths:[],checks:["结构核对"]})],request=ok(await f.raw(prep))
  assert.equal(request.facts.effect.effect,"publishMaterial");assert.deepEqual(request.facts.effect.range,[])
  let s=await f.load(name);assert.equal(s.journal.filter(e=>e.type==="artifact-retake-requested").length,0)
  await answer(f,name,request);p=await push(f,name);assert.equal(p.waves[0].role,"owner");assert.deepEqual(p.waves[0].writable,[])
  const w=p.waves[0];assert.equal((await submit(f,name,w,["a.md"],[{name:"结构核对",result:"not-run"}])).code,"INTAKE_REJECTED")
  ok(await submit(f,name,w,["a.md"],[{name:"结构核对",result:"pass"}]))
  p=await push(f,name);assert.equal(p.waves[0].role,"challenger")
})


// 同一个响应的实际 retry 与派单身份才决定何时解除窄写界；不以报告版号或展示轮推测。
test('U3/U1/U9 返工：窄选择经真实 abort、retire 停写和 retry 更正仍不回落宽界',async t=>{
  const f=await fixture(t),name='narrow-retry',leadId='fixture-narrow-lead',lead=nativeFixtureCall(f.root,leadId),narrow=[{path:'a.md',artifactKind:'code-review'}]
  // 本例确实从原生 Lead 开立并经私有受控入口推进；成员登记用实际已映射的孩子。
  const call=async argv=>{if(argv[0]!=='deliver'&&argv[0]!=='review')return lead(argv);const key=argv[argv.indexOf('--key')+1],task=await f.load(name),dispatch=task.journal.find(e=>e.type==='dispatched'&&e.detail.key===key)?.detail,registry=task.journal.findLast(e=>e.type==='registry-committed')?.detail.registry;let id=registry?.mappings?.[key];if(!id){id=dispatch.expectedAgentId??dispatch.deterministicTargetId;assert.equal((await lead(['agent-map',...args(name),'--key',key,'--agent',id])).ok,true)}return nativeFixtureCall(f.root,id,leadId)(argv)};f.raw=call;f.call=call
  await open(f,name,['--raw-requirement','合成实际原始需求']);ok(await call(['plan',...args(name),'--path','a.md','--path','b.md']))
  const first=ok(await call(['dispatch-plan',...args(name),'--json']));assert.equal(first.stop,'awaiting-user');assert.equal(first.receipt.effect,'committed')
  const before=await f.load(name),replayed=ok(await call(['dispatch-plan',...args(name),'--json']));assert.equal(cardView(replayed).decisionId,cardView(first).decisionId);assert.equal(replayed.receipt.effect,'observed');assert.equal((await f.load(name)).journal.length,before.journal.length)
  await answer(f,name,cardView(first));ok(await call(['plan',...args(name),'--path','a.md']))
  let wave=(await push(f,name,[])).waves[0];assert.deepEqual(wave.writable,narrow)
  const state=await f.load(name);const ref=state.journal.find(e=>e.type==='dispatched'&&e.detail.key===wave.dispatchKey).detail.ownerSelectionRef;assert.ok(ref)
  ok(await call(['dispatch-abort',...args(name),'--key',wave.dispatchKey,'--code','TW_SUB_MODEL_INVALID','--reason','合成创建前预检失败']))
  wave=(await push(f,name)).waves[0];assert.deepEqual(wave.writable,narrow)
  ok(await call(['agent-map',...args(name),'--key',wave.dispatchKey,'--agent',wave.ledger.deterministicTargetId]))
  ok(await call(['retire', ...args(name),'--wave',wave.waveId,'--reason','实际终止该次未完回应','--fixture-retire']))
  const checkpoint=await f.load(name)
  for(const cmd of ['status','gate']){const observed=ok(await call([cmd,name]));assert.equal(observed.receipt.effect,'observed');assert.equal(observed.receipt.disposition,'STOP');assert.ok(observed.blockers.some(b=>b.code==='WRITER_SAFETY_UNKNOWN'&&b.evidence.some(x=>x.dispatchKey===wave.dispatchKey)));assert.doesNotMatch(JSON.stringify(observed),/tw release-writer|--quote|promptFull/)}
  assert.equal((await f.load(name)).journal.length,checkpoint.journal.length)
  const denied=await push(f,name);assert.equal(denied.stop,'blocked');assert.equal(denied.code,'WRITER_SAFETY_UNKNOWN');assert.equal(denied.receipt.effect,'observed')
  ok(await call(['release-writer',...args(name),'--key',wave.dispatchKey,'--quote','已核实原会话停写','--reason','合成停写确认']))
  wave=(await push(f,name)).waves[0];assert.deepEqual(wave.writable,narrow)
  const blocked=['deliver',...args(name),'--key',wave.dispatchKey,'--outcome','blocked','--summary','需要确认原范围内重试','--no-checks'];ok(await call(blocked))
  const rec=ok(await call(['plan',...args(name),'--resolve-blocked',js({action:'retry',reason:'实际确认继续原范围'}),'--blocked-ref',wave.dispatchKey+'#v1']));await answer(f,name,rec)
  await writeFile(path.join(f.root,'a.md'),'已合法更正');assert.equal((await submit(f,name,wave,['a.md'])).ok,false) // retry 已替换原回应资格。
  const next=(await push(f,name)).waves[0];assert.notEqual((next.key??next.dispatchKey),wave.dispatchKey);assert.deepEqual(next.writable,narrow)
  const frozen=(await f.load(name)).journal.find(e=>e.type==='dispatched'&&e.detail.key===(next.key??next.dispatchKey)).detail;assert.equal(frozen.ownerSelectionRef,ref);assert.equal(frozen.baseVersion,null)
  ok(await submit(f,name,next,['a.md']));assert.equal((await push(f,name)).waves[0].role,'challenger')
})

test('U4 返工：完整收单时才发生的跨包物理别名同步拒绝且原材料不变',async t=>{
  const f=await fixture(t),name='receipt-cross-alias';await open(f,name);ok(await f.call(['plan',...args(name),'--packages',js(packages('a','b'))]))
  const p=await push(f,name),a=p.waves.find(w=>w.package==='a'),b=p.waves.find(w=>w.package==='b')
  await writeFile(path.join(f.root,'a.md'),'a');ok(await submit(f,name,a,['a.md']));await link(path.join(f.root,'a.md'),path.join(f.root,'b.md'))
  const before=await f.load(name),bad=await submit(f,name,b,['b.md']);assert.equal(bad.code,'AUTH_PATH_ALIAS',js(bad));assert.equal((await f.load(name)).journal.length,before.journal.length)
  await rm(path.join(f.root,'b.md'));await writeFile(path.join(f.root,'b.md'),'独立文件');ok(await submit(f,name,b,['b.md']));assert.equal((await push(f,name)).waves[0].role,'challenger')
})

test('U8 返工：多包定向补证取消与真实 blocked/retry，新文件仅目标写界且不旁派',async t=>{
  const {f,name,wait}=await directedFixture(t,'multi-evidence',{multi:true})
  const prep=(pkg,evidence,id=wait.decisionId)=>['refresh-artifacts',...args(name),'--package',pkg,'--retake',id,'--reason','补齐真实核验','--evidence',js(evidence)]
  const evidence={paths:['evidence.md'],checks:['结构核对']};const baseline=await f.load(name)
  for(const a of [prep('unreviewed',evidence),prep('b',evidence),prep('a',evidence,'wrong-card'),prep('a',{paths:['evidence.md'],checks:['结构核对','结构核对']})])assert.equal((await f.raw(a)).ok,false)
  assert.equal((await f.load(name)).journal.length,baseline.journal.length)
  let req=ok(await f.raw(prep('a',evidence)));assert.equal(req.receipt.effect,'committed');const repeated=ok(await f.raw(prep('a',evidence)));assert.equal(repeated.decisionId,req.decisionId);assert.equal(repeated.receipt.effect,'observed')
  await answer(f,name,req,2);assert.equal(cardView((await push(f,name))).decisionId,wait.decisionId)
  req=ok(await f.raw(prep('a',evidence)));await answer(f,name,req)
  let p=await push(f,name),w=p.waves[0];assert.equal(p.waves.length,1);assert.equal(w.package,'a');assert.deepEqual(w.writable,[{path:'evidence.md',artifactKind:'code-review'}])
  const old=w;ok(await f.raw(['deliver',...args(name),'--key',(w.key??w.dispatchKey),'--outcome','blocked','--summary','真实核验前置尚未齐','--no-checks']))
  p=await push(f,name);assert.equal(p.stop,'awaiting-user');assert.deepEqual(p.waves,[]);assert.ok(cardView(p).blockedPackages.some(b=>b.package==='a'))
  const stopped=await f.load(name);for(const cmd of ['status','gate']){const observed=ok(await f.raw([cmd,name]));assert.ok(observed.blockers.some(b=>JSON.stringify(b.evidence).includes(req.decisionId)));assert.equal(observed.receipt.disposition,'STOP');assert.equal(observed.next,undefined)}assert.equal((await f.load(name)).journal.length,stopped.journal.length)
  const rec=ok(await f.raw(['plan',...args(name),'--resolve-blocked',js({package:'a',action:'retry',reason:'实际确认补齐前置'}),'--blocked-ref',old.dispatchKey+'#v1']));await answer(f,name,rec)
  p=await push(f,name);w=p.waves[0];assert.equal(p.waves.length,1);assert.notEqual((w.key??w.dispatchKey),(old.key??old.dispatchKey));assert.equal(w.package,'a');assert.deepEqual(w.writable,[{path:'evidence.md',artifactKind:'code-review'}])
  await writeFile(path.join(f.root,'evidence.md'),'真实新证据');const before=await f.load(name)
  assert.equal((await submit(f,name,old,['a.md','evidence.md'],[{name:'结构核对',result:'pass'}])).code,'INTAKE_REJECTED');assert.equal((await f.load(name)).journal.length,before.journal.length)
  assert.equal((await submit(f,name,w,['a.md','evidence.md'],[{name:'结构核对',result:'not-run'}])).code,'INTAKE_REJECTED')
  ok(await submit(f,name,w,['a.md','evidence.md'],[{name:'结构核对',result:'pass'}]));p=await push(f,name);assert.equal(p.waves[0].role,'challenger')
})

test('U8 返工：已真实修复的失败复验被 Expert 点名，仍用 recordRecheck 且重做独审',async t=>{
  const f=await fixture(t),name='ready-evidence-recheck'
  ok(await f.call(['open','--name',name,'--objective','合成复验','--entry','code-review','--expert-review','require']))
  ok(await f.call(['plan',...args(name),'--packages',js(packages('a','b'))]))
  let p=await push(f,name)
  for(const w of p.waves){await writeFile(path.join(f.root,w.package+'.md'),'初始材料 '+w.package);ok(await submit(f,name,w,[w.package+'.md'],w.package==='a'?[{name:'X',result:'fail'}]:[]))}
  p=await push(f,name);const finding=[{severity:'blocker',statement:'须由 b 修复 X 的实际问题',disposition:'must-fix',scope:{kind:'packages',ids:['b']},failure:1}]
  ok(await f.raw(['review',...args(name),'--key',p.waves[0].dispatchKey,'--recommendation','rework','--summary','真实定点修复','--findings',js(finding)]))
  p=await push(f,name);assert.deepEqual(p.waves.map(w=>w.package),['b']);await writeFile(path.join(f.root,'b.md'),'实际修复');ok(await submit(f,name,p.waves[0],['b.md']))
  p=await push(f,name);const oldRecheck=p.waves[0];assert.equal(oldRecheck.package,'a');assert.deepEqual(oldRecheck.writable,[])
  ok(await f.raw(['deliver',...args(name),'--key',oldRecheck.dispatchKey,'--outcome','blocked','--summary','本次复验环境真实受阻','--no-checks']))
  p=await push(f,name);assert.equal(p.waves[0].role,'challenger');await review(f,name,p.waves[0].dispatchKey)
  p=await push(f,name);assert.equal(p.waves[0].role,'expert');const oldExpert=p.waves[0]
  ok(await f.raw(['review',...args(name),'--key',oldExpert.dispatchKey,'--verdict','need-more-evidence','--summary','已修复仍缺原观察者真实复验；完成 X 复验']))
  p=await push(f,name);const wait=cardView(p);assert.equal(wait.expertWait.technical,'need-more-evidence')
  const prep=['refresh-artifacts',...args(name),'--package','a','--retake',wait.decisionId,'--reason','完成 X 的实际复验','--evidence',js({paths:[],checks:['X']})]
  assert.equal((await f.raw(prep)).ok,false,'受阻时还不具备真实复验前置')
  const rec=ok(await f.raw(['plan',...args(name),'--resolve-blocked',js({package:'a',action:'retry',reason:'复验条件已具备'}),'--blocked-ref',oldRecheck.dispatchKey+'#v1']));await answer(f,name,rec)
  const req=ok(await f.raw(prep));assert.equal(req.facts.effect.effect,'recordRecheck');await answer(f,name,req)
  const before=stageProjection(await f.load(name));p=await push(f,name);const w=p.waves[0];assert.equal(w.package,'a');assert.deepEqual(w.writable,[]);assert.equal(w.effect,'recordRecheck');assert.match(w.prompt,/只复验/);assert.doesNotMatch(w.prompt.split('交付：').at(-1).split('\n')[0],/--path /)
  assert.equal((await submit(f,name,w,['a.md'],[{name:'X',result:'pass'}])).code,'INTAKE_REJECTED');assert.equal((await submit(f,name,w,[],[{name:'X',result:'not-run'}])).code,'INTAKE_REJECTED')
  const accepted=ok(await submit(f,name,w,[],[{name:'X',result:'pass'}]));assert.equal(accepted.effect,'recordRecheck')
  const after=stageProjection(await f.load(name));assert.deepEqual([...after.material].map(([id,b])=>[id,b.report.reportId,b.report.ver]),[...before.material].map(([id,b])=>[id,b.report.reportId,b.report.ver]));assert.equal(after.failures.length,0)
  p=await push(f,name);assert.equal(p.waves[0].role,'challenger');assert.notEqual(p.waves[0].dispatchKey,oldExpert.dispatchKey)
})



for(const limit of [true])test('U8 返工：定向补证遇到真实轮限保留绑定，不因确认赠额或扩权',async t=>{
  const access=undefined
  const {f,name,wait}=await directedFixture(t,limit?'evidence-budget':'evidence-grant',{multi:true,access,policy:{...FIX_POLICY,maxAutonomousRounds:limit?1:3}})
  const prep=ok(await f.raw(['refresh-artifacts',...args(name),'--package','a','--retake',wait.decisionId,'--reason','补齐点名新证据','--evidence',js({paths:['evidence.md'],checks:[]})]));await answer(f,name,prep)
  const before=await f.load(name),p=await push(f,name);assert.equal(p.stop,'awaiting-user');assert.equal(p.waves?.length??0,0)
  if(limit){assert.equal(cardView(p).kind,'round-limit');assert.ok(cardView(p).roundLimit.retakeRequests.some(x=>x===prep.decisionId||x.requestId===prep.decisionId));assert.deepEqual(cardView(p).roundLimit.exhausted.map(r=>r.package),['a']);assert.equal(cardView(p).roundLimit.exhausted[0].limit,1);await answer(f,name,cardView(p),cardView(p).choices.find(c=>c.label==='追加一轮').n)}
  else{assert.equal(p.code,'AUTH_KEY_REQUIRED');assert.ok(p.missingKeys.some(row=>row.verb==='register'));const i=ok(await f.raw(['intent',...args(name),'--access',js({...access,exclude:[]})]));await answer(f,name,i)}
  const restored=await push(f,name);assert.equal(restored.waves.length,1);const w=restored.waves[0];assert.equal(w.package,'a');assert.deepEqual(w.writable,[{path:'evidence.md',artifactKind:'code-review'}]);const after=await f.load(name),d=after.journal.find(e=>e.type==='dispatched'&&e.detail.key===(w.key??w.dispatchKey));assert.equal(d.detail.retakeFor,prep.decisionId);assert.equal(after.journal.filter(e=>e.type==='dispatched').length,before.journal.filter(e=>e.type==='dispatched').length+1)
  await writeFile(path.join(f.root,'evidence.md'),'实际证据');ok(await submit(f,name,w,['a.md','evidence.md']));assert.equal((await push(f,name)).waves[0].role,'challenger')
})

for(const order of ['plan-first','report-first'])test('U3/U4 返工：完成原 B 与更换选择的两种锁内先后 '+order,async t=>{
  const f=await fixture(t),name='order-'+order
  await open(f,name);ok(await f.raw(['plan',...args(name),'--path','a.md','--path','b.md']));const first=(await push(f,name)).waves[0]
  for(const file of ['a.md','b.md'])await writeFile(path.join(f.root,file),'v1 '+file);ok(await submit(f,name,first,['a.md','b.md']))
  const rev=(await push(f,name)).waves[0];ok(await f.raw(['review',...args(name),'--key',rev.dispatchKey,'--recommendation','rework','--summary','需更新 a','--findings',js([{severity:'blocker',statement:'更新 a',disposition:'must-fix',scope:{kind:'all-covered'}}])]))
  const wide=(await push(f,name)).waves[0];ok(await f.raw(['deliver',...args(name),'--key',wide.dispatchKey,'--outcome','blocked','--summary','待明确重试','--no-checks']))
  const rec=ok(await f.raw(['plan',...args(name),'--resolve-blocked',js({action:'retry',reason:'确认重试'}),'--blocked-ref',wide.dispatchKey+'#v1']));await answer(f,name,rec)
  const choose=()=>f.raw(['plan',...args(name),'--path','a.md']),correct=()=>submit(f,name,wide,['a.md','b.md'])
  await writeFile(path.join(f.root,'a.md'),'合法更正')
  if(order==='plan-first'){ok(await choose());assert.equal((await correct()).code,'INTAKE_REJECTED')}
  else {assert.equal((await correct()).ok,false);ok(await choose())}
  const p=await push(f,name);assert.equal(p.waves[0].role,'owner');assert.deepEqual(p.waves[0].writable,[{path:'a.md',artifactKind:'code-review'}]);const w=p.waves[0],s=await f.load(name),base=stageProjection(s).material.get(null).report,b=base.files.find(x=>x.path==='b.md')
  const file=path.join(f.root,'b.md'),snapshot=path.join(s.root,b.snapshotRef),original=await readFile(file),snapshotBytes=await readFile(snapshot),checkpoint=await readFile(path.join(s.root,'journal.jsonl'))
  for(const corrupt of ['missing','dirty','snapshot']){
    if(corrupt==='missing')await rm(file);if(corrupt==='dirty')await writeFile(file,'脏盘');if(corrupt==='snapshot')await writeFile(snapshot,'{}')
    const reject=await submit(f,name,w,['a.md','b.md']);assert.equal(reject.accepted,undefined);assert.equal(reject.code,'INTAKE_REJECTED',js(reject));assert.deepEqual(await readFile(path.join(s.root,'journal.jsonl')),checkpoint)
    await writeFile(file,original);await writeFile(snapshot,snapshotBytes)
  }
  assert.equal((await submit(f,name,w,['a.md'])).code,'MATERIAL_KEEP_REQUIRED');assert.deepEqual(await readFile(path.join(s.root,'journal.jsonl')),checkpoint)
  ok(await submit(f,name,w,['a.md','b.md']));assert.equal((await push(f,name)).waves[0].role,'challenger')
})


for(const exact of [false,true])test('U4 返工：独立移出许可只有精确前版和摘要才有效 '+(exact?'匹配':'失配'),async t=>{
  const f=await fixture(t),name='unlist-scope';await open(f,name);ok(await f.raw(['plan',...args(name),'--path','a.md','--path','b.md']));const first=(await push(f,name)).waves[0]
  for(const file of ['a.md','b.md'])await writeFile(path.join(f.root,file),'材料 '+file);ok(await submit(f,name,first,['a.md','b.md']))
  const p=await push(f,name);ok(await f.raw(['review',...args(name),'--key',p.waves[0].dispatchKey,'--recommendation','rework','--summary','a 需更新','--findings',js([{severity:'blocker',statement:'核对 a',disposition:'must-fix',scope:{kind:'all-covered'}}])]))
  ok(await f.raw(['plan',...args(name),'--path','a.md']));const state=await f.load(name),base=stageProjection(state).material.get(null).report,b=base.files.find(f=>f.path==='b.md')
  const publicCall=(cmd,...rest)=>rawPublicTw([cmd,...args(name),...rest],{projectRoot:f.root}),log=()=>readFile(path.join(state.root,'journal.jsonl'))
  const original=ok(await publicCall('status')),oldSlot=original.ready.slots[0];assert.deepEqual(oldSlot.keep,['b.md']);assert.equal(oldSlot.removeAllowed,undefined);assert.deepEqual(oldSlot.paths,['a.md','b.md'])
  const candidate=materialRemovalCandidate(state,null,['b.md']);if(!exact)candidate.baseVersion.ver++
  const approval={kind:'callerReported',quote:'用户确认仅移出实际前版 b，保留磁盘原件',candidate}
  if(exact){const before=await log();assert.equal((await publicCall('plan','--remove','b.md')).ok,false);assert.deepEqual(await log(),before);ok(await publicCall('plan','--remove','b.md','--user-quote',approval.quote))}else assert.throws(()=>authorizeMaterialRemoval(state,candidate,approval),{code:'DECISION_STALE'})
  const current=ok(await publicCall('status')),slot=current.ready.slots[0];assert.equal(slot.base,oldSlot.base);assert.deepEqual(slot.writable,oldSlot.writable);assert.equal(current.ready.round,original.ready.round)
  assert.equal(JSON.stringify(current.ready).includes(b.digest),false,'公开只给短路径/版，不给材料私有摘要')
  const dispatch=(ref)=>publicCall('dispatch-plan','--ready',ref,'--brief',js({owner:'核实际权限并完成甲'}))
  if(exact){assert.notEqual(current.ready.ref,original.ready.ref);assert.equal(slot.keep,undefined);assert.deepEqual(slot.removeAllowed,['b.md']);const checkpoint=await log(),stale=await dispatch(original.ready.ref);assert.equal(stale.code,'READY_STALE');assert.equal(stale.receipt.effect,'not-applied');assert.deepEqual(stale.ready,current.ready);assert.deepEqual(await log(),checkpoint)}else{assert.equal(current.ready.ref,original.ready.ref);assert.deepEqual(slot.keep,['b.md']);assert.equal(slot.removeAllowed,undefined)}
  const receipt=ok(await dispatch(current.ready.ref));assert.equal(receipt.stop,null);const w=receipt.waves[0],key=w.key,d=(await f.load(name)).journal.find(e=>e.type==='dispatched'&&e.detail.key===key).detail
  const frozen=(await publicCall('dispatch-plan','--emit-delivery',key));assert.equal(frozen.delivery?.prompt??frozen.delivery??frozen.prompt,d.prompt,'终端原件来自同一冻结块')
  assert.deepEqual(d.lease.writeNow,[{path:'a.md',artifactKind:'code-review'}]);assert.deepEqual(d.lease.keepRefs.map(f=>f.path),['b.md']);assert.deepEqual(d.lease.allowedRemoveRefs.map(f=>f.path),exact?['b.md']:[])
  if(exact){assert.match(d.prompt,/b\.md（本次获准移出清单，亦可原样保留；不删原件）/);assert.doesNotMatch(d.prompt,/b\.md（只读原样保留）/)}else assert.match(d.prompt,/b\.md（只读原样保留）/)
  await writeFile(path.join(f.root,'a.md'),'新材料');const checkpoint=await f.load(name),result=await submit(f,name,{dispatchKey:key},['a.md'])
  if(exact){ok(result);assert.deepEqual(result.removed,['b.md']);assert.deepEqual(result.manifest,['a.md']);assert.equal(await readFile(path.join(f.root,'b.md'),'utf8'),'材料 b.md')}
  else {assert.equal(result.code,'MATERIAL_KEEP_REQUIRED');assert.equal((await f.load(name)).journal.length,checkpoint.journal.length);ok(await submit(f,name,{dispatchKey:key},['a.md','b.md']))}
})

test('U6/U9 返工：预览缺权与实际重叠写者同现时先核停写，不诱导确认覆盖',async t=>{
  const f=await fixture(t),name='restore-real-blockers';await open(f,name);const w=(await push(f,name,['--fixture-plan','a.md:code-review'])).waves[0];await writeFile(path.join(f.root,'a.md'),'原字节');ok(await submit(f,name,w,['a.md']))
  const r=(await push(f,name)).waves[0];ok(await f.raw(['review',...args(name),'--key',r.dispatchKey,'--recommendation','rework','--summary','需实际修复','--findings',js([{severity:'blocker',statement:'修复 a',disposition:'must-fix',scope:{kind:'all-covered'}}])]))
  const writer=(await push(f,name)).waves[0];await writeFile(path.join(f.root,'a.md'),'实际待修字节');const before=await f.load(name),cmd=['restore',...args(name),'--path','a.md'],preview=await f.raw(cmd)
  assert.equal(preview.code,'RESTORE_CONFIRM_REQUIRED');assert.equal(preview.receipt.effect,'observed');assert.equal(preview.receipt.disposition,'RECOVER');assert.ok(preview.receipt.blockers.every(b=>b.code!=='AUTH_KEY_REQUIRED'));assert.ok(preview.receipt.blockers.some(b=>b.code==='WRITER_SAFETY_UNKNOWN'));assert.deepEqual(preview.writerSafety.inflightKeys,[writer.dispatchKey]);assert.equal((await f.raw([...cmd,'--fixture-confirm'])).code,'WRITER_SAFETY_UNKNOWN')
  assert.equal((await f.load(name)).journal.length,before.journal.length);assert.equal(await readFile(path.join(f.root,'a.md'),'utf8'),'实际待修字节')
})


// 已结单波的公共 retire 必须拒绝；历史事实回退仍须保留原未完成选择。
test('U3 返工：已完成选择的报告被权威作废回退时，不把曾经交过当永久完成',async t=>{
  const f=await fixture(t),name='selection-rollback';await open(f,name);ok(await f.raw(['plan',...args(name),'--path','a.md','--path','b.md']));const first=(await push(f,name)).waves[0]
  for(const file of ['a.md','b.md'])await writeFile(path.join(f.root,file),'先前材料 '+file);ok(await submit(f,name,first,['a.md','b.md']))
  const p=await push(f,name);ok(await f.raw(['review',...args(name),'--key',p.waves[0].dispatchKey,'--recommendation','rework','--summary','只改 a','--findings',js([{severity:'blocker',statement:'核对 a',disposition:'must-fix',scope:{kind:'all-covered'}}])]))
  ok(await f.raw(['plan',...args(name),'--path','a.md']));const w=(await push(f,name)).waves[0];ok(await submit(f,name,w,['a.md','b.md']))
  assert.equal((await f.raw(['retire','--fixture-retire', ...args(name),'--wave',w.waveId,'--reason','不能作废已结波'])).code,'RETIRE_SETTLED_WAVE')
  const {ownerScopeState,ownerScopeForDispatch}=await import("../../runtime-v3/domain/owner-scope.mjs"),task=await f.load(name),completed=ownerScopeState(task);assert.ok(completed.selection.completed);assert.equal(completed.outstanding,null)
  // 仅对已有事实做领域回放的替身测试，不在生产新增已结波作废入口。
  const rolled={...task,journal:[...task.journal,{seq:task.journal.at(-1).seq+1,type:'dispatch-superseded',detail:{waveId:w.waveId,reason:'合成历史作废事实'}}]}
  const after=ownerScopeState(rolled);assert.equal(after.selection.completed,null);assert.equal(after.stale,false);assert.deepEqual(after.baseVersion,{reportId:'deliver-'+(first.key??first.dispatchKey),ver:1});assert.deepEqual(ownerScopeForDispatch(rolled).writeNow,[{path:'a.md',artifactKind:'code-review'}]);assert.equal(after.selection.ref,completed.selection.ref)
})

test('外壳 V/L：标准三包的初卡、查询、在途、提交、独审、人工门公共卡无镜像与内部 UUID',async t=>{
 const f=await shellFixture(t,'shell-public'),packs=packages('alpha','beta','gamma'),views=[];await f.plan(packs);
 const {r:first,c}=await f.card('intent');views.push(['首次授权',first],['只读状态',await f.call('status')],['只读门禁',await f.call('gate')]);
 assert.equal(first.card,undefined);assert.equal(first.human,undefined);assert.equal(first.decisionId,undefined);assert.equal(first.pendingDecisions.length,1);assert.equal(first.needsDecisionId,true);assert.deepEqual(c.choices.map(x=>Object.keys(x)),c.choices.map(()=>['n','label','desc']));const confirmed=await f.decide(c)
 const {assertFixturePublicDispatch,fixtureNeedsBrief,fixturePublicWaves}=await import("../support/v3-fixtures.mjs")
 {const before=await f.journal(),ready=await f.publicCall('dispatch-plan','--json');assert.equal(fixtureNeedsBrief(ready),true,js(ready));assertFixturePublicDispatch(ready);assert.deepEqual(await f.journal(),before,'无 brief 的真实就绪获取不落派单')}
 const wave=await f.call('dispatch-plan','--json'),rows=fixturePublicWaves(wave);assert.equal(rows.length,3)
 assertFixturePublicDispatch(wave);views.push(['派发短回执',wave])
 for(const w of rows){const key=w.dispatchKey??w.key,d=await f.frozen(key);assert.equal(d.lease.deliveryRef.digest,createHashForTest(d.prompt));assert.equal(d.promptFull,undefined);assert.ok(!Object.hasOwn(w,'prompt'))}
 const status=await f.publicCall('status');views.push(['三单在途',status]);assert.equal(status.inflight.length,3);assert.ok(status.inflight.every(x=>!x.prompt&&(x.key??x.dispatchKey)))
 for(const w of rows){const key=w.dispatchKey??w.key,d=await f.frozen(key),pkg=d.lease.packageId;await writeFile(path.join(f.root,pkg+'.md'),'真实 bytes 🎯');const r=await f.deliver({dispatchKey:key},[pkg+'.md'],[{name:'复核 '+pkg,result:'pass'}]);assert.equal(r.accepted,true,js(r));assert.equal(r.manifest,undefined);views.push(['成员交付',r]);privateFactsAbsent(d.prompt,await f.journal())}
 for(const role of ['challenger','expert']){const next=await f.call('dispatch-plan','--json'),w=fixturePublicWaves(next)[0],key=w.dispatchKey??w.key,d=await f.frozen(key);assert.equal(d.role,role);assertFixturePublicDispatch(next);privateFactsAbsent(d.prompt,await f.journal());const r=await f.call('review','--key',key,...(role==='expert'?['--verdict','accept','--summary','实际核验；请验收']:['--recommendation','accept','--summary','独立核验']));assert.equal(r.accepted,true,js(r));views.push([role,r])}
 const human=await f.card('human-gate');views.push(['人工门',human.r],['门禁待答',await f.call('gate')]);assert.equal(human.c.facts.acceptance.material.length,3);assert.equal(human.r.card,undefined);for(const [label,r] of views){assert.equal(r.viewVersion,2,label);privateFactsAbsent(js(r),await f.journal())}publicSize(t,views);
 const completed=await f.decide(human.c);assert.equal(completed.receipt.disposition,'STOP');assert.equal((await f.advance()).stop,'completed')
});

test('外壳 L：超长合法用户正文完整进入生产公开渲染，尾部不截断',async t=>{const f=await shellFixture(t,'shell-long');const text='字面正文 🎯 \" '.repeat(6500)+'唯一尾端：必须完整保留';const change=await f.call('intent','--raw-requirement',text);assert.equal(change.ok,true,js(change));await f.plan();const {r,c}=await f.card('intent');assert.equal(c.facts.contract.rawRequirement,text);assert.ok(js(r).length>49985);assert.equal(JSON.parse(js(r)).pendingDecisions[0].facts.contract.rawRequirement,text)});

test('外壳 R/A：凭据绑定真实字节与普通权限；旧凭据拒绝，恢复重试及归档 manifest 只重显',async t=>{const name='shell-recover',f=await shellFixture(t,name,{core:false,extra:['--fixture-access',js({presets:[{name:'stage-work'},{name:'stage-progress'}],items:[{holder:'Lead',verb:'restore',path:'a.md',kind:'code-review',uses:1},{holder:'Lead',verb:'archive',form:'partial',uses:1}]})]});const w=(await f.start())[0],file=path.join(f.root,'a.md'),saved=Buffer.from([0,255,3]),pre=Buffer.from([5,0,254]);await writeFile(file,saved);ok(await f.deliver(w,['a.md']));await writeFile(file,pre);await fsPromises.chmod(file,0o755);const before=await f.journal(),p=await f.call('restore','--path','a.md');assert.equal(p.target.mode,0o755);assert.equal(p.target.resultMode,0o755);assert.equal(p.receipt.effect,'observed');assert.equal((await f.call('restore','--path','a.md','--confirm')).ok,false);await fsPromises.chmod(file,0o644);assert.equal((await f.call('restore','--path','a.md','--confirm','--preview-token',p.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存')).code,'PREVIEW_STALE');assert.deepEqual(await readFile(file),pre);assert.deepEqual(await f.journal(),before);const q=await f.call('restore','--path','a.md'),args=['--path','a.md','--confirm','--preview-token',q.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存'];const r=await f.call('restore',...args);assert.equal(r.ok,true,js(r));assert.deepEqual(await readFile(file),saved);assert.equal((await fsPromises.stat(file)).mode&0o777,0o644);const j=await f.journal(),replay=await f.call('restore',...args);assert.equal(replay.receipt.effect,'replayed');assert.deepEqual(await f.journal(),j);const arc=await f.call('archive');assert.equal(arc.form,'partial');assert.equal(arc.files[0].path,'a.md');assert.equal(arc.files[0].kind,'code-review');assert.equal((await f.call('archive','--confirm')).ok,false);const ar=await f.call('archive','--confirm','--preview-token',arc.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存');assert.equal(ar.ok,true,js(ar));assert.equal((await f.call('archive','--confirm','--preview-token',arc.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存')).receipt.effect,'replayed');assert.deepEqual(await readFile(file),saved) });

test('外壳 R：权威日志未提交自动回退，回退失败仅留一个任务暂停，其他任务仍可写',async t=>{const name='shell-rollback',f=await shellFixture(t,name,{core:false,extra:['--fixture-access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'restore',path:'a.md',kind:'code-review'}]})]});const w=(await f.start())[0],file=path.join(f.root,'a.md'),journal=path.join(taskRoot(f.root,name),'journal.jsonl'),marker=path.join(taskRoot(f.root,name),'restore.pending'),original=Buffer.from([0,252,2]),pre=Buffer.from([5,0,254]);await writeFile(file,original);ok(await f.deliver(w,['a.md']));await writeFile(file,pre);await fsPromises.chmod(file,0o755);let p=await f.call('restore','--path','a.md'),before=await f.journal();const rename=fsPromises.rename;const realFile=await fsPromises.realpath(file);let failRollback=false,product=0;fsPromises.rename=async(src,dst,...rest)=>{if(dst===journal)throw Object.assign(Error('合成日志故障'),{code:'EIO'});if(dst===realFile&&++product>1&&failRollback)throw Object.assign(Error('合成回退故障'),{code:'EIO'});return rename(src,dst,...rest)};syncBuiltinESMExports();try{let r=await f.call('restore','--path','a.md','--confirm','--preview-token',p.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存');assert.equal(r.code,'RESTORE_ROLLED_BACK',js(r));assert.equal(r.receipt.effect,'not-applied');assert.deepEqual(await readFile(file),pre);assert.equal((await fsPromises.stat(file)).mode&0o777,0o755);await assert.rejects(fsPromises.lstat(marker),{code:'ENOENT'});assert.deepEqual(await f.journal(),before);p=await f.call('restore','--path','a.md');failRollback=true;product=0;r=await f.call('restore','--path','a.md','--confirm','--preview-token',p.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存');assert.equal(r.code,'RESTORE_PENDING',js(r));assert.equal(r.receipt.effect,'unknown');await fsPromises.lstat(marker)}finally{fsPromises.rename=rename;syncBuiltinESMExports()}const raw=await readFile(marker);for(const [cmd,...args] of [['roles','--set','owner=fx/other'],['intent','--objective','不同'],['dispatch-plan'],['archive','--confirm','--preview-token','pv1-'+'0'.repeat(64)]])assert.equal((await f.call(cmd,...args)).code,'RESTORE_PENDING',cmd);assert.deepEqual(await readFile(marker),raw);assert.ok((await f.call('status')).receipt.blockers.some(b=>b.code==='RESTORE_PENDING'));const {tw:publicTw}=await import("../support/v3-fixtures.mjs");assert.equal((await publicTw(['open','--name','another','--objective','独立任务','--entry','code-review','--raw-requirement','r'],{projectRoot:f.root})).ok,true)});

// 未发证词与补映射不能拿报告作者或“没有 ACK”代替真实原投递事实。
test('外壳 W：终端零接收者开波，部分已交单在退役时补原映射，逐单未发证明只排除该写者',async t=>{const name='shell-retire',f=await shellFixture(t,name,{core:false}),w=await f.start(packages('a','b'));await writeFile(path.join(f.root,'a.md'),'原材料');ok(await f.deliver(w[0],['a.md']));const before=await f.journal(),wave=w[0].waveId,A=w[0].dispatchKey,B=w[1].dispatchKey,retire=(rows)=>f.call('retire','--wave',wave,'--reason','原计划停止',...(rows?['--fixture-direction',js({quote:'Human 核实甲原接收者与乙实际未发送，终止该波',fields:{retire:{wave,reason:'原计划停止',unmapped:rows}}})]:[]));const denied=await retire();assert.equal(denied.code,'RETIRE_EVIDENCE_REQUIRED',js(denied));assert.deepEqual(await f.journal(),before);const a={key:A,agent:'original-session-a',basis:'原投递器自身保存的完整冻结正文与唯一地址对账一致'},b={key:B,neverSent:true,basis:'原投递器核对这单从未转发且没有待送项'};assert.equal((await retire([a,{...b,basis:'没有 ACK'}])).ok,false);assert.deepEqual(await f.journal(),before);assert.equal((await retire([{key:A,neverSent:true,basis:'错误认领'},b])).ok,false);const r=await retire([a,b]);assert.equal(r.ok,true,js(r));assert.ok(r.writerSafety.conflicts.some(x=>x.dispatchKey===A&&x.sessionId===a.agent));assert.ok(r.writerSafety.undelivered.some(x=>x.dispatchKey===B));const after=await f.journal(),last=after.findLast(e=>e.type==='dispatch-superseded');assert.ok(after.some(e=>e.type==='registry-committed'&&e.commit.id===last.commit.id&&e.detail.registry.mappings[A]===a.agent));assert.equal(after.filter(e=>e.type==='report-committed').length,before.filter(e=>e.type==='report-committed').length);const late=await f.deliver(w[1],[],[],'blocked');assert.equal(late.ok,false);assert.ok((await f.journal()).some(e=>e.type==='writer-activity'&&e.detail.key===B));const replay=await retire();assert.ok(replay.writerSafety.conflicts.some(x=>x.dispatchKey===B)) });


test('两张卡分列并只消费选中包的实际差额；旁包刷新仍独立待决',async t=>{
 const f=await shellFixture(t,'shell-multicard',{core:false}),plan=packages('a','b','c'),waves=await f.start(plan);for(const w of waves){await writeFile(path.join(f.root,w.package+'.md'),'合成 '+w.package);ok(await f.deliver(w,[w.package+'.md']))}
 await writeFile(path.join(f.root,'a.md'),'真实变化');const refresh=await f.card('artifact-refresh','refresh-artifacts','--package','a','--reason','原材料更新需重审');const next=structuredClone(plan);next[1].writable.push('b-extra.md:code-review');const edit=await f.card('package-edit','plan','--packages',js(next));assert.equal(edit.r.pendingDecisions.length,2)
 await f.decide(edit.c);let task=await loadTask(f.root,'shell-multicard');assert.deepEqual(task.packages.find(p=>p.id==='b').writable,next[1].writable);assert.equal((await f.call('status')).pendingDecisions.filter(c=>c.decisionId===refresh.c.decisionId).length,1);await f.decide(refresh.c);task=await loadTask(f.root,'shell-multicard');assert.equal(stageProjection(task).material.get('a').report.origin,'user-authorized-lead-refresh');noKeyTree(task)
})


test('具名委派不得从角色或自报会话推断，原卡没有可签者仍保留 Human',async t=>{
 const f=await nativeSealFixture(t,'named-only');await assert.rejects(()=>f.event((v,c)=>delegateSeal(v,c,'unbound-session','用户报告未绑定会话')),{code:'SEAL_SIGNER_UNRESOLVED'});const e=await f.event((v,c)=>delegateSeal(v,c,f.reviewer,'用户明确要求该绑定的独立会话签本卡'));assert.equal(e.detail.signer.bindingRef,f.reviewer);assert.equal(e.detail.selection.n,1);assert.ok(e.detail.authors.every(a=>a.bindingRef!==f.reviewer));assert.equal((await f.load()).journal.filter(x=>x.type==='seal-issued').length,0)
})

test('外壳 A：归档父目录换位使旧凭据失效；原授权已提交未发布可以同凭据续用且只耗一次权',async t=>{const name='shell-archive-identity',f=await shellFixture(t,name,{core:false,extra:['--fixture-access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'archive',form:'partial',uses:1}]})]}),w=(await f.start())[0];await writeFile(path.join(f.root,'a.md'),'材料');ok(await f.deliver(w,['a.md']));const parent=path.join(f.root,'.team-work/archive'),old=parent+'-old';await mkdir(parent);const p=await f.call('archive'),before=await f.journal();await fsPromises.rename(parent,old);await mkdir(parent);assert.equal((await f.call('archive','--confirm','--preview-token',p.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存')).code,'PREVIEW_STALE');assert.deepEqual(await f.journal(),before);const q=await f.call('archive'),dest=path.join(await fsPromises.realpath(parent),name),rename=fsPromises.rename;fsPromises.rename=async(src,dst,...rest)=>{if(dst===dest)throw Object.assign(Error('合成发布故障'),{code:'EIO'});return rename(src,dst,...rest)};syncBuiltinESMExports();try{const failed=await f.call('archive','--confirm','--preview-token',q.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存');assert.equal(failed.ok,false);assert.ok(['partial','unknown'].includes(failed.receipt.effect));assert.ok((await f.journal()).some(e=>e.type==='archive-authorized'))}finally{fsPromises.rename=rename;syncBuiltinESMExports()}const committed=await f.journal(),r=await f.call('archive','--confirm','--preview-token',q.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存');assert.equal(r.ok,true,js(r));const log=(await readFile(path.join(parent,name,'journal-summary.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);assert.equal(log.filter(e=>e.type==='archive-authorized').length,1);assert.equal(log.filter(e=>e.type==='key-used').length,0);assert.equal(await readFile(path.join(parent,name,'artifacts/a.md'),'utf8'),'材料')});

test('外壳 R：Missing 前像新建普通 0600，已证同批落定后的异常不倒回或二次耗权',async t=>{const name='shell-missing-and-commit',f=await shellFixture(t,name,{core:false,extra:['--fixture-access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'restore',path:'a.md',kind:'code-review',uses:1}]})]}),w=(await f.start())[0],file=path.join(f.root,'a.md'),journal=path.join(taskRoot(f.root,name),'journal.jsonl'),bytes=Buffer.from([0,252,255]);await writeFile(file,bytes);ok(await f.deliver(w,['a.md']));await rm(file);const p=await f.call('restore','--path','a.md');assert.equal(p.target.status,'missing');assert.equal(p.target.resultMode,0o600);const rename=fsPromises.rename;let once=false;fsPromises.rename=async(src,dst,...rest)=>{const r=await rename(src,dst,...rest);if(dst===journal&&!once){once=true;throw Object.assign(Error('日志已 rename 后合成错误'),{code:'EIO'})}return r};syncBuiltinESMExports();try{const r=await f.call('restore','--path','a.md','--confirm','--preview-token',p.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存');assert.equal(r.ok,true,js(r));assert.equal(r.receipt.effect,'committed')}finally{fsPromises.rename=rename;syncBuiltinESMExports()}assert.deepEqual(await readFile(file),bytes);assert.equal((await fsPromises.stat(file)).mode&0o777,0o600);const j=await f.journal();assert.equal(j.filter(e=>e.type==='artifact-restored').length,1);assert.equal((await f.call('restore','--path','a.md','--confirm','--preview-token',p.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存')).receipt.effect,'replayed');assert.deepEqual(await f.journal(),j)});


test('外壳 W：原合法绑定会话跨阶段迟报只记活动并失效解除，陌生或错父来路零写',async t=>{
 const name='late-stage-shell',workflow={entry:'research',terminalStages:['test'],gates:[],stages:[{id:'research',label:'实施',teamScene:'code-review',outputs:['source']},{id:'test',label:'测试',teamScene:'code-review',outputs:['source']}],edges:[{from:'research',to:'test',outcome:'pass'}]},root=await makeProject({workflow}),config=JSON.parse(process.env.TW_DSH_CONFIG),parent='original-lead',owner='original-owner';const {tw:raw,executeDispatchCommand}=await import("../support/v3-fixtures.mjs"),{withDispatchInvocation}=await import("../../runtime-v3/domain/caller-context.mjs");const term=argv=>raw(argv,{projectRoot:root}),native=(id,parentSession,argv)=>withHostInvocation({sessionId:id,parentSession,cwd:root},config,()=>raw(argv,{projectRoot:root})),lead=argv=>native(parent,null,argv),a=['--task',name],j=async()=>JSON.parse('['+(await readFile(path.join(taskRoot(root,name),'journal.jsonl'),'utf8')).trim().split('\n').join(',')+']');
 const opened=await lead(['open','--name',name,'--objective','跨阶段实际工作','--raw-requirement','合成真实要求','--expert-review','skip','--fixture-access',js({presets:[{name:'stage-work'},{name:'stage-progress'}],successors:[{from:'research',to:'test',outcome:'pass',writable:['same.md:source']}]})]);assert.equal(opened.ok,true,js(opened));assert.equal((await lead(['plan',...a,'--path','same.md'])).ok,true);let p=await term(['dispatch-plan',...a]);assert.ok(p.pendingDecisions[0]);assert.equal((await lead(['decide',...a,'--decision-id',p.pendingDecisions[0].decisionId,'--choice','1'])).ok,true);p=await term(['dispatch-plan',...a]);const old=p.waves[0].key,oldWave=p.waves[0].waveId;assert.equal((await term(['agent-map',...a,'--key',old,'--agent',owner])).ok,true);assert.equal((await lead(['retire',...a,'--wave',oldWave,'--reason','原会话停止','--fixture-direction',js({quote:'用户确认退役已停止原会话',fields:{retire:{wave:oldWave,reason:'原会话停止',unmapped:[]}}})])).ok,true);assert.equal((await lead(['release-writer',...a,'--key',old,'--quote','已核实该原会话实际停写','--reason','允许原范围下一波'])).ok,true);
 p=await term(['dispatch-plan',...a]);const current=p.waves[0].key;await writeFile(path.join(root,'same.md'),'实际材料');assert.equal((await term(['deliver',...a,'--key',current,'--outcome','delivered','--summary','完成','--path','same.md'])).ok,true);p=await term(['dispatch-plan',...a]);const c=p.waves[0].key;assert.equal((await term(['review',...a,'--key',c,'--recommendation','accept','--summary','独立核验'])).ok,true);p=await term(['dispatch-plan',...a]);assert.equal(p.stage,'test',js(p));let before=await j(),submission=['deliver',...a,'--key',old,'--outcome','blocked','--summary','迟到活动'];for(const [id,pid] of [[owner,'wrong-parent'],['stranger',parent]]){assert.equal((await native(id,pid,submission)).code,'AUTH_ACTOR_INVALID');assert.deepEqual(await j(),before)}const r=await native(owner,parent,submission);assert.equal(r.ok,false);assert.equal(r.receipt.effect,'committed',js(r));assert.equal(r.receipt.disposition,'STOP');const after=await j();assert.equal(after.length,before.length+1);assert.equal(after.at(-1).type,'writer-activity');assert.equal(after.at(-1).detail.sessionId,owner);const state=await term(['status',...a]);assert.ok(state.inflight?.some(row=>row.writerSafety?.conflicts?.some(x=>x.dispatchKey===old))||state.writerSafety?.conflicts?.some(x=>x.dispatchKey===old),js(state));assert.equal(after.filter(e=>e.type==='report-committed').length,before.filter(e=>e.type==='report-committed').length)
});

test('外壳 A：发布完成后清理异常保留两边，冷重试不猜删除或二次消费',async t=>{const name='shell-archive-both',f=await shellFixture(t,name,{core:false,extra:['--fixture-access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'archive',form:'partial',uses:1}]})]}),w=(await f.start())[0];await writeFile(path.join(f.root,'a.md'),'材料');ok(await f.deliver(w,['a.md']));const p=await f.call('archive'),active=taskRoot(f.root,name),remove=fsPromises.rm;fsPromises.rm=async(target,...args)=>{if(path.resolve(String(target))===path.resolve(active))throw Object.assign(Error('合成清理中断'),{code:'EIO'});return remove(target,...args)};syncBuiltinESMExports();try{const r=await f.call('archive','--confirm','--preview-token',p.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存');assert.equal(r.ok,false);assert.ok(['partial','unknown'].includes(r.receipt.effect),js(r));}finally{fsPromises.rm=remove;syncBuiltinESMExports()};const before=await f.journal();assert.equal((await f.call('archive','--confirm','--preview-token',p.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存')).code,'ARCHIVE_INCOMPLETE');assert.deepEqual(await f.journal(),before);assert.equal(await readFile(path.join(f.root,'.team-work/archive',name,'artifacts/a.md'),'utf8'),'材料');assert.equal(await readFile(path.join(f.root,'a.md'),'utf8'),'材料')});

test('外壳 R：真实独立进程替换后退出，冷读单任务暂停，预览不给继续确认出口',async t=>{const name='shell-crash',f=await shellFixture(t,name,{core:false,extra:['--fixture-access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'restore',path:'a.md',kind:'code-review'}]})]}),w=(await f.start())[0],file=path.join(f.root,'a.md');await writeFile(file,Buffer.from([1,0,255]));ok(await f.deliver(w,['a.md']));await writeFile(file,Buffer.from([2,0,254]));await fsPromises.chmod(file,0o755);const p=await f.call('restore','--path','a.md'),realFile=await fsPromises.realpath(file),cli=new URL("../../runtime-v3/cli.mjs",import.meta.url).href,{spawnSync}=await import('node:child_process');const source='import fs from "node:fs/promises";import {syncBuiltinESMExports} from "node:module";import {tw} from '+js(cli)+';const original=fs.rename;fs.rename=async(s,d,...a)=>{const r=await original(s,d,...a);if(d==='+js(realFile)+')process.exit(77);return r};syncBuiltinESMExports();await tw('+js(['restore','--task',name,'--path','a.md','--confirm','--preview-token',p.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存'])+',{projectRoot:'+js(f.root)+'})';const child=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',env:{...process.env}});assert.equal(child.status,77,child.stdout+child.stderr);const marker=path.join(taskRoot(f.root,name),'restore.pending'),saved=await readFile(marker),q=await f.call('status');assert.ok(q.receipt.blockers.some(b=>b.code==='RESTORE_PENDING'));const preview=await f.call('restore','--path','a.md');assert.equal(preview.receipt.disposition,'RECOVER',js(preview));assert.equal((await f.call('dispatch-plan')).code,'RESTORE_PENDING');assert.deepEqual(await readFile(marker),saved);assert.equal((await fsPromises.readdir(taskRoot(f.root,name))).filter(f=>f==='restore.pending').length,1) });


// 补全批准 V/L 卡种矩阵，全部经真实公共推进口签发；不向产品注入假卡。
test('外壳 V/L：标准三包阻塞恢复、Expert 待决、重新取证卡',async t=>{
  const plan=packages('a','b','c'), views=[]
  const f=await shellFixture(t,'shell-blocked-card')
  const owners=await f.start(plan)
  for(const w of owners){
    if(w.package==='a')ok(await f.deliver(w,[],[],'blocked'))
    else{await writeFile(path.join(f.root,w.package+'.md'),'合成产物');ok(await f.deliver(w,[w.package+'.md']))}
  }
  const blocked=(await f.call('status')).blockedPackages.find(p=>p.package==='a')
  const changed=plan.map(p=>p.id==='a'?{...p,writable:[...p.writable,'a-extra.md:code-review']}:p)
  const recovery=await f.card('package-recovery','plan','--packages',js(changed),'--resolve-blocked',js({package:'a',action:'retry',reason:'用户明确补充范围'}),'--blocked-ref',blocked.ref)
  views.push(['三包恢复',recovery.r]);assert.equal(recovery.c.facts.effect.action,'retry');assert.equal(recovery.c.facts.authority,undefined)
  privateFactsAbsent(js(recovery.r),await f.journal())
  const e=await shellFixture(t,'shell-expert-wait')
  for(const w of await e.start(plan)){await writeFile(path.join(e.root,w.package+'.md'),'合成产物');ok(await e.deliver(w,[w.package+'.md']))}
  let w=(await e.advance()).waves[0]
  ok(await e.call('review','--key',(w.key??w.dispatchKey),'--recommendation','accept','--summary','非作者已核验'))
  w=(await e.advance()).waves[0]
  ok(await e.call('review','--key',(w.key??w.dispatchKey),'--verdict','need-more-evidence','--summary','缺少实际检查依据；补齐指定检查'))
  const wait=await e.card('technical-review');views.push(['Expert 待决',wait.r]);privateFactsAbsent(js(wait.r),await e.journal())
  const retake=await e.call('refresh-artifacts','--package','a','--retake',wait.c.decisionId,'--evidence',js({paths:['a.md'],checks:['结构检查']}),'--reason','用户要求补齐点名证据')
  assert.equal(retake.ok,true,js(retake));views.push(['重新取证',retake]);privateFactsAbsent(js(retake),await e.journal());publicSize(t,views)
});

test('外壳 V/L：标准三包轮额、义务调整及原会话换模',async t=>{
  const {FIX_POLICY}=await import("../support/v3-fixtures.mjs"),plan=packages('a','b','c'),views=[]
  const root=await makeProject({policy:{...FIX_POLICY,maxAutonomousRounds:1}})
  const f=await shellFixture(t,'shell-round-card',{project:root,core:false,extra:['--replace',js({acceptance:['必须核对结构','保持制品可读']})]})
  for(const w of await f.start(plan)){
    await writeFile(path.join(f.root,w.package+'.md'),'合成产物');ok(await f.deliver(w,[w.package+'.md'],w.package==='a'?[{name:'结构检查',result:'fail'}]:[]))
  }
  const failure=(await f.call('gate')).failures.find(x=>x.name==='结构检查').failure
  const c=(await f.advance()).waves[0];ok(await f.call('review','--key',(c.key??c.dispatchKey),'--recommendation','rework','--summary','结构须修正','--findings',js([{severity:'risk',statement:'结构须修正',disposition:'must-fix',scope:{kind:'packages',ids:['a']},failure:1}])))
  const limit=await f.card('round-limit');views.push(['轮次上限',limit.r]);assert.deepEqual(limit.c.facts.roundLimit.exhausted.map(x=>x.package),['a']);privateFactsAbsent(js(limit.r),await f.journal())
  const change={failure,field:'intent.acceptance',obligation:'必须核对结构',reason:'明确撤回此实际义务'}
  const adjustment=await f.card('intent','intent','--replace',js({acceptance:['保持制品可读']}),'--check-scope-changes',js([change]));views.push(['义务调整',adjustment.r]);privateFactsAbsent(js(adjustment.r),await f.journal())
  const m=await shellFixture(t,'shell-model-card',{core:false})
  for(const w of await m.start(plan)){
    ok(await m.call('agent-map','--key',(w.key??w.dispatchKey),'--agent','original-'+w.package));await writeFile(path.join(m.root,w.package+'.md'),'合成产物');ok(await m.deliver(w,[w.package+'.md']))
  }
  const review=(await m.advance()).waves[0];ok(await m.call('review','--key',(review.key??review.dispatchKey),'--recommendation','rework','--summary','甲需修订','--findings',js([{severity:'risk',statement:'甲需修订',disposition:'must-fix',scope:{kind:'packages',ids:['a']}}])))
  const models=await m.card('package-edit','plan','--packages',js(plan.map(p=>p.id==='a'?{...p,model:{provider:'fx-senior',modelName:'fx-senior'}}:p)));views.push(['再授权',models.r]);await m.decide(models.c)
  const fresh=await m.card('model-change');views.push(['换模',fresh.r]);assert.equal(fresh.c.facts.modelChange.sessionId,'original-a');assert.ok(fresh.c.facts.modelChange.fromModelRef);privateFactsAbsent(js(fresh.r),await m.journal());publicSize(t,views)
});


test('外壳 V/L：标准三包的实际路线选择及只读门禁',async t=>{
  const {tw:raw}=await import("../support/v3-fixtures.mjs")
  const name='shell-route-card',kind='code-review',workflow={stages:[{id:'research',teamScene:'code-review',outputs:[kind],route:{feature:'e2e',defaultOutcome:'skip-e2e',onExplicit:{run:'run-e2e',skip:'skip-e2e'}}},{id:'e2e',teamScene:'code-review',outputs:[kind]},{id:'finish',teamScene:'code-review',outputs:[kind]}],edges:[{from:'research',to:'e2e',outcome:'run-e2e'},{from:'research',to:'finish',outcome:'skip-e2e'}],terminalStages:['finish','e2e'],gates:[]}
  const root=await makeProject({workflow}),call=(cmd,...params)=>raw([cmd,...(cmd==='open'?[]:['--task',name]),...params],{projectRoot:root})
  const p=await call('open','--name',name,'--objective','核对实际分叉','--raw-requirement','明确需要核对适用性','--expert-review','skip','--route-requests',js([{stage:'research',feature:'e2e',values:['skip']}]))
  assert.equal(p.ok,true,js(p));ok(await call('plan','--packages',js(packages('a','b','c'))));const init=await call('dispatch-plan');ok(await call('decide','--decision-id',init.pendingDecisions[0].decisionId,'--choice','1'))
  const owners=(await call('dispatch-plan')).waves;assert.equal(owners.length,3)
  for(const w of owners){await writeFile(path.join(root,w.package+'.md'),'合成产物');ok(await call('deliver','--key',(w.key??w.dispatchKey),'--outcome','delivered','--summary','真实登记','--path',w.package+'.md'))}
  const review=(await call('dispatch-plan')).waves[0];ok(await call('review','--key',(review.key??review.dispatchKey),'--recommendation','accept','--summary','实际独立核验'))
  const waiting=await call('dispatch-plan');assert.equal(waiting.stop,'awaiting-user');assert.equal(waiting.route,'e2e')
  const choice=await call('route','--route','e2e','--decision','skip','--basis','已核 a.md 中的实际适用性说明')
  const card=choice.pendingDecisions.find(c=>c.kind==='route-choice');assert.ok(card,js(choice));assert.equal(card.facts.routeSelection.choice,'skip');assert.equal(card.facts.routeSelection.basis,'已核 a.md 中的实际适用性说明');assert.equal(choice.needsDecisionId,true)
  const gate=await call('gate');assert.equal(gate.receipt.disposition,'STOP');assert.equal(gate.next,undefined);const j=(await readFile(path.join(taskRoot(root,name),'journal.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);for(const v of [waiting,choice,gate])privateFactsAbsent(js(v),j);publicSize(t,[['路线受阻',waiting],['路线确认',choice],['含路线卡门禁',gate]])
});

test('外壳 A：发布后目录已不是原暂存对象时不得删除活动根',async t=>{
  const name='shell-archive-stage-changed',f=await shellFixture(t,name,{core:false,extra:['--fixture-access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'archive',form:'partial',uses:1}]})]})
  const w=(await f.start())[0];await writeFile(path.join(f.root,'a.md'),'真实材料');ok(await f.deliver(w,['a.md']))
  const parent=path.join(f.root,'.team-work/archive');await mkdir(parent);const dest=path.join(await fsPromises.realpath(parent),name),original=dest+'-original',rename=fsPromises.rename,p=await f.call('archive')
  fsPromises.rename=async(src,dst,...args)=>{const result=await rename(src,dst,...args);if(dst===dest){await rename(dest,original);await mkdir(dest)}return result};syncBuiltinESMExports()
  try{const r=await f.call('archive','--confirm','--preview-token',p.previewToken,'--user-quote','合成 Human 核实本次预览及停写，明确确认实际恢复或封存');assert.equal(r.code,'ARCHIVE_VERIFY_FAILED');assert.equal(r.receipt.effect,'partial');assert.equal((await f.journal()).filter(e=>e.type==='archive-authorized').length,1);assert.equal(await readFile(path.join(original,'artifacts/a.md'),'utf8'),'真实材料')}finally{fsPromises.rename=rename;syncBuiltinESMExports()}
  assert.equal(await readFile(path.join(f.root,'a.md'),'utf8'),'真实材料')
});

for(const core of [true,false])test('外壳 V/L：真实三包人工门的冻结登记、检查及'+(core?'独审和裁决':'仅独审')+'业务事实',async t=>{
  const name=core?'shell-seal-review-core':'shell-seal-review-skip',f=await shellFixture(t,name,{core}),owners=await f.start(packages('a','b','c')),ownerReceipts=[]
  for(const w of owners){await writeFile(path.join(f.root,w.package+'.md'),'原材料 '+w.package);ownerReceipts.push(ok(await f.deliver(w,[w.package+'.md'],[{name:'检查 '+w.package,result:'pass'}])))}
  let w=(await f.advance()).waves[0];assert.equal(w.role,'challenger');const challenger=ok(await f.call('review','--key',(w.key??w.dispatchKey),'--summary','原非作者独审结论 🎯','--recommendation','accept'))
  let expert;if(core){w=(await f.advance()).waves[0];assert.equal(w.role,'expert');expert=ok(await f.call('review','--key',(w.key??w.dispatchKey),'--verdict','accept','--summary','真实技术裁决依据；同意验收'))}
  const {r,c}=await f.card('human-gate'),facts=c.facts.acceptance;assert.deepEqual(facts.deliveries.map(d=>[d.reportId,d.ver,d.role,d.summary,d.outcome]),ownerReceipts.map(r=>[r.reportId,r.ver,'owner','本次实际交付','delivered']));assert.equal(facts.material.length,3);assert.deepEqual(facts.checks.map(x=>x.result),['pass','pass','pass'])
  assert.deepEqual(facts.reviews.map(r=>[r.role,r.reportId,r.ver]),[['challenger',challenger.reportId,challenger.ver],...(core?[['expert',expert.reportId,expert.ver]]:[])]);assert.equal(facts.reviews[0].summary,'原非作者独审结论 🎯');if(core){const stored=(await f.journal()).find(e=>e.type==='report-committed'&&e.detail.reportId===expert.reportId).detail.payload;assert.equal(stored.verdict,'accept');assert.equal(stored.recommendation,undefined)}
  const status=await f.call('status'),gate=await f.call('gate'),again=await f.call('dispatch-plan');for(const v of [status,gate,again])assert.deepEqual(v.pendingDecisions.find(x=>x.decisionId===c.decisionId).facts.acceptance,facts)
  const j=await f.journal();for(const v of [r,status,gate,again])privateFactsAbsent(js(v),j);publicSize(t,[['初签验收',r],['状态验收',status],['门禁验收',gate],['重复推进验收',again]])
});

test('B3/B4/D1a：条款保留、同文重建、原请求重试、取消后新声明均有稳定而不同的 O',async t=>{
 const plan=packages('a','b'),f=await refFixture(t,'ref-b3',{packages:plan});for(const w of f.waves)ok(await f.deliver(w,[],[],'blocked'))
 const task=await f.load('ref-b3'),a=task.packages.find(p=>p.id==='a'),b=task.packages.find(p=>p.id==='b'),old=a.done[0].id
 const candidate=task.packages.map(p=>({...p,done:p.id==='a'?[{redeclare:old}]:p.done.map(r=>({ref:r.id}))})),args=['--packages',js(candidate)]
 const c=await f.card('package-edit','plan',...args),newId=c.facts.effect.planChanges.find(x=>x.id==='a').after.done[0].id,before=await f.journal();assert.notEqual(newId,old);assert.equal((await f.card('package-edit','plan',...args)).decisionId,c.decisionId);assert.deepEqual(await f.journal(),before)
 await f.choose(c,2);const d=await f.card('package-edit','plan',...args);const nextId=d.facts.effect.planChanges.find(x=>x.id==='a').after.done[0].id;assert.notEqual(nextId,newId);await f.choose(d);const after=await f.load('ref-b3');assert.equal(after.packages.find(p=>p.id==='a').done[0].id,nextId);assert.equal(after.packages.find(p=>p.id==='b').done[0].id,b.done[0].id)
})

test('格式3历史原件只读；可信快照另名恢复、明确停写后原字节封存',async t=>{
  const f=await fixture(t),{format3HistoryFixture}=await import("../support/v3-fixtures.mjs"),old='format3-history',fresh='recovered-v4',{dir,files}=await format3HistoryFixture(f.root)
  const {historySnapshots,previewHistoryRestore,restoreFromHistory,previewHistoryArchive,archiveHistory}=await import("../../runtime-v3/recovery-operations.mjs")
  const original=async()=>Object.fromEntries(await Promise.all(Object.keys(files).map(async rel=>[rel,(await readFile(path.join(dir,rel))).toString('base64')])))
  for(const cmd of ['status','gate']){const status=ok(await f.raw([cmd,'--task',old]));assert.equal(status.status,'format-read-only');assert.equal(status.intakeVersion,3);assert.ok(status.history.some(e=>e.type==='seal-issued'));assert.ok(status.reports.some(r=>(r.checks??r.payload?.checks??[]).some(c=>c.checkId?.startsWith('C')||c.ref?.startsWith('C'))))}
  for(const [cmd,...rest] of [['dispatch-plan'],['decide','--choice','1'],['deliver','--key','prior','--outcome','blocked','--summary','旧单'],['review','--key','prior','--recommendation','accept','--summary','旧单'],['intent','--objective','不写原档'],['plan','--path','a.md'],['refresh-artifacts','--reason','旧档'],['restore','--path','a.md','--confirm','--preview-token','pv1-'+'0'.repeat(64)],['archive','--confirm','--preview-token','pv1-'+'0'.repeat(64)],['release-writer','--key','previous','--reason','旧档','--quote','确认停写'],['agent-map','--key','prior','--agent','sample']]){const answer=await f.raw([cmd,'--task',old,...rest]);assert.equal(answer.code,cmd==='archive'?'CONTRACT_UNCONFIRMED':'TASK_HISTORY_ONLY',cmd+' '+js(answer))}
  assert.deepEqual(await original(),files);const choices=await historySnapshots(f.root,old,'a.md');assert.equal(choices.rows.length,1);const source=choices.rows[0].source,bytes=Buffer.from([0,252,255,10]);assert.deepEqual(choices.rows[0].bytes,bytes)
  await open(f,fresh);ok(await f.raw(['plan','--task',fresh,'--path','a.md']));await answer(f,fresh,cardView(await f.raw(['dispatch-plan','--task',fresh])));await writeFile(path.join(f.root,'a.md'),'偏离')
  const params={projectRoot:f.root,taskName:fresh,historyTask:old,target:'a.md',source},preview=await previewHistoryRestore(params);const before=await f.load(fresh);assert.equal(before.reports.length,0);await assert.rejects(()=>restoreFromHistory({...params,token:preview.previewToken,quote:''}),{code:'CONTRACT_UNCONFIRMED'})
  await writeFile(path.join(f.root,'a.md'),'预览后真实变化');await assert.rejects(()=>restoreFromHistory({...params,token:preview.previewToken,quote:'核实原写者停写并恢复'}),{code:'PREVIEW_STALE'})
  const p=await previewHistoryRestore(params);await restoreFromHistory({...params,token:p.previewToken,quote:'用户确认旧会话停写并将实际历史文件恢复为新任务输入'});assert.deepEqual(await readFile(path.join(f.root,'a.md')),bytes);const after=await f.load(fresh);assert.equal(after.reports.length,0);assert.equal(after.decisions.filter(d=>d.sealId).length,0);assert.notEqual(after.taskInstance,choices.header.taskInstance);assert.deepEqual(await original(),files)
  const archive=await previewHistoryArchive(f.root,old);await assert.rejects(()=>archiveHistory(f.root,old,{token:archive.previewToken,quote:''}),{code:'CONTRACT_UNCONFIRMED'});const result=await archiveHistory(f.root,old,{token:archive.previewToken,quote:'用户核实原会话均已停写，同意原字节封存'});assert.equal(result.archived,true);assert.equal(result.form,'history-only');await assert.rejects(fsPromises.lstat(dir),{code:'ENOENT'});for(const [rel,data] of Object.entries(files))assert.equal((await readFile(path.join(archive.impact.destination,rel))).toString('base64'),data)
})

test('D2：固定 73da470 格式 2 的原派单、报告、选择与封条只读，不能消费旧卡',async t=>{
 const f=await fixture(t),{format2HistoryFixture}=await import("../support/v3-fixtures.mjs"),{dir,journal}=await format2HistoryFixture(f.root),name='format2-history',file=path.join(dir,'journal.jsonl'),before=await readFile(file)
 const status=await f.raw(['status','--task',name]);assert.equal(status.status,'format-read-only',js(status));assert.equal(status.intakeVersion,2);assert.ok(status.reports.some(r=>r.checks?.some(c=>c.name==='冒烟')));assert.ok(status.history.some(e=>e.type==='seal-issued'));assert.ok(status.history.some(e=>e.type==='decided'&&e.detail.choice==='accept'))
 const decided=journal.findLast(e=>e.type==='decided');for(const args of [['dispatch-plan'],['deliver','--key','old','--outcome','blocked','--summary','旧单'],['decide','--decision-id',decided.detail.decisionId,'--choice','1'],['plan','--path','a.md']])assert.equal((await f.raw([args[0],'--task',name,...args.slice(1)])).code,'TASK_HISTORY_ONLY');assert.equal((await f.raw(['archive','--task',name])).form,'history-only')
 assert.deepEqual(await readFile(file),before)
})

test('D1a：首计划同请求、意图整槽新声明与已确认恢复的连续原件均零写重试',async t=>{
 const f=await fixture(t),name='ref-preparation-retry',{tw:raw}=await import("../support/v3-fixtures.mjs"),call=(cmd,...rest)=>raw([cmd,'--task',name,...rest],{projectRoot:f.root}),journal=()=>f.load(name).then(t=>t.journal),plan=packages('a','b'),req=['--packages',js(plan)]
 ok(await raw(['open','--name',name,'--entry','code-review','--objective','合成','--raw-requirement','合成原文','--expert-review','skip'],{projectRoot:f.root}));ok(await call('plan',...req));let before=await journal();assert.equal(ok(await call('plan',...req)).changed,false);assert.deepEqual(await journal(),before)
 const c=decisionView(ok(await call('dispatch-plan')),'intent');ok(await call('decide','--decision-id',c.decisionId,'--choice','1'));const w=ok(await call('dispatch-plan')).waves[0];ok(await call('deliver','--key',(w.key??w.dispatchKey),'--outcome','blocked','--summary','实际受阻'));const other=(await f.load(name)).journal.find(e=>e.type==='dispatched'&&e.detail.package==='b').detail;ok(await call('deliver','--key',other.key,'--outcome','blocked','--summary','旁包受阻'))
 const blocked=(await call('status')).blockedPackages.find(x=>x.package==='a'),current=(await f.load(name)).packages,candidate=current.map(p=>({...p,done:p.id==='a'?['新增义务']:p.done.map(d=>({ref:d.id}))})),recover=['--resolve-blocked',js({package:'a',action:'retry',reason:'用户方向'}),'--blocked-ref',blocked.ref,'--packages',js(candidate)]
 const first=decisionView(ok(await call('plan',...recover)),'package-recovery');before=await journal();assert.equal(decisionView(ok(await call('plan',...recover)),'package-recovery').decisionId,first.decisionId);assert.deepEqual(await journal(),before);ok(await call('decide','--decision-id',first.decisionId,'--choice','1'));before=await journal();assert.equal(ok(await call('plan',...recover)).replay,true);assert.deepEqual(await journal(),before);assert.equal((await call('status')).blockedPackages.find(x=>x.package==='b').package,'b')
})

test('B3：同次声明路线条款只按 O 和局部 at 绑定，错误槽及同文重建不能撤路线',async t=>{
 const workflow=JSON.parse(await readFile(new URL("../../workflow/definitions/engineering.json",import.meta.url),'utf8')),policy={...FIX_POLICY,scenes:Object.fromEntries(workflow.stages.map(x=>[x.teamScene,{core:false}]))}
 const f=await fixture(t,{workflow,policy}),name='ref-route',{tw:raw}=await import("../support/v3-fixtures.mjs"),call=(cmd,...rest)=>raw([cmd,'--task',name,...rest],{projectRoot:f.root}),route=[{stage:'code-review',feature:'e2e',values:['run'],clauseRef:{field:'intent.acceptance',at:1}}]
 // 只有实际 workflow 有对应分叉才允许准备；使用仓库定义的完整工程图，不猜旧标签。
 ok(await raw(['open','--name',name,'--objective','路线核验','--raw-requirement','合成用户方向','--replace',js({acceptance:['执行实际验证'],scopeNotes:['背景']}),'--route-requests',js(route)],{projectRoot:f.root}));const task=await f.load(name),O=task.intent.acceptance[0].id;assert.equal(task.intent.routeRequests[0].clauseRef,O);const before=task.journal
 for(const request of [[{...route[0],clauseRef:task.intent.scope.notes[0].id}],[{...route[0],clauseRef:'O999.1'}]]){assert.equal((await call('intent','--route-requests',js(request))).ok,false);assert.deepEqual((await f.load(name)).journal,before)}
 assert.equal((await call('intent','--replace',js({acceptance:[{redeclare:O}]}),'--route-requests','[]')).code,'ROUTE_OBLIGATION_REQUIRED');assert.deepEqual((await f.load(name)).journal,before)
})


// 返工 A3a/A4：同一真实失败在纯复验 blocked 后换锚，拒绝所有迟到观察；合法新单与旧回执分离。
for(const lateFirst of [true,false])test('A3a/A4：实际 retry 后旧复验不改变当前失败（'+(lateFirst?'迟到先':'当前先')+'）',async t=>{
 const f=await refFixture(t,'ref-recheck-retry',{packages:packages('a','b')}),[a,b]=f.waves
 for(const w of [a,b])await writeFile(path.join(f.root,w.package+'.md'),'v1')
 const failed=ok(await f.deliver(a,[{new:'实际检查',result:'fail'}])).checks[0];ok(await f.deliver(b));let p=await f.advance();const reviewer=p.waves[0]
 ok(await f.call('review','--key',reviewer.dispatchKey,'--summary','B 定向修复','--recommendation','rework','--findings',js([{severity:'risk',statement:'修复原失败',disposition:'must-fix',scope:{kind:'packages',ids:['b']},failure:1}])));p=await f.advance();assert.equal(p.waves.length,1);assert.equal(p.waves[0].package,'b');await writeFile(path.join(f.root,'b.md'),'v2');ok(await f.deliver(p.waves[0]));p=await f.advance();const old=p.waves[0];assert.equal(old.package,'a');assert.deepEqual((await f.load('ref-recheck-retry')).journal.find(e=>e.type==='dispatched'&&e.detail.key===old.dispatchKey).detail.lease.writeNow,[])
 const blocked=ok(await f.deliver(old,[],[],'blocked','缺复验依据'));const rec=await f.card('package-recovery','plan','--resolve-blocked',js({package:'a',action:'retry',reason:'真实用户重试'}),'--blocked-ref',old.dispatchKey+'#v'+blocked.ver);await f.choose(rec)
 const observations=[{ref:failed.checkId,result:'pass'}],prior=await f.journal(),oldReplay=ok(await f.deliver(old,[],[],'blocked','缺复验依据'));assert.equal(oldReplay.idempotent,true);assert.deepEqual(await f.journal(),prior)
 const rejectLate=async()=>{const checkpoint=await f.journal(),failureIds=await f.failureIds(),bad=await f.deliver(old,observations,[]);assert.equal(bad.ok,false,js(bad));assert.deepEqual(await f.failureIds(),failureIds);assert.deepEqual(await f.journal(),checkpoint)}
 // retry 已生效而尚未派新单也不得由原单结账。
 await rejectLate();p=await f.advance();const current=p.waves[0];assert.notEqual((current.key??current.dispatchKey),(old.key??old.dispatchKey));assert.deepEqual((await f.journal()).find(e=>e.type==="dispatched"&&e.detail.key===current.key).detail.lease.writeNow,[])
 if(lateFirst)await rejectLate();const pass=ok(await f.deliver(current,observations,[]));assert.equal(pass.effect,'recordRecheck');assert.deepEqual(await f.failureIds(),[]);if(!lateFirst)await rejectLate()
 const cold=await f.projection();assert.equal(cold.material.get('a').report.ver,1);assert.equal(cold.material.get('b').report.dispatchKey!==(b.key??b.dispatchKey),true);assert.equal(cold.checks.length,1);assert.equal(cold.evidence.valid(cold.checks[0]),true)
})

for(const mode of ['human','direct'])test('D1a：真实包 O 调整的 '+mode+' 生效后同请求零写、补原话不改号',async t=>{
 const plan=[{id:'a',writable:['a.md:code-review'],done:['必须核验原条款','保留另一义务'],dependsOn:[]}],f=await refFixture(t,'ref-adjust-replay',{packages:plan}),w=f.waves[0];await writeFile(path.join(f.root,'a.md'),'真实材料');const failed=ok(await f.deliver(w,[{new:'原检查',result:'fail'}])).checks[0]
 const task=await f.load('ref-adjust-replay'),original=task.packages[0],without={...original,done:[original.done[1]]},requestPlan=[{...without,done:[{ref:without.done[0].id}]}],changes=[{failure:failed.failureId,withdraw:original.done[0].id,reason:'确已撤回原条款'}],params=['--packages',js(requestPlan),'--check-scope-changes',js(changes)]
 if(mode==='keys'){
   const spec={presets:[{name:'stage-work'},{name:'stage-progress'}],items:[{holder:'Lead',verb:'changeContract',field:['package','a'],before:original,after:without,uses:1},{holder:'Lead',verb:'changeContract',field:['check-scope','deliver-'+(w.key??w.dispatchKey),'1',failed.checkId],before:original.done,after:without.done,uses:1}]}
   await f.choose(await f.card('intent','intent','--fixture-access',js(spec)))
 }
 const direction={quote:'用户确切撤掉原条款，保留另一条并关联原失败',fields:{'packages[a].done':[{ref:without.done[0].id}],'intent.checkScopeChanges':changes}}
 const first=ok(await f.call('plan',...params,...(mode==='direct'?['--fixture-direction',js(direction)]:[])))
 if(mode==='human'){const card=decisionView(first,'package-edit');assert.ok(card);const pending=await f.journal();assert.equal(decisionView(ok(await f.call('plan',...params)),'package-edit').decisionId,card.decisionId);assert.deepEqual(await f.journal(),pending);await f.choose(card)}else assert.notEqual(first.kind,'package-edit',js(first))
 const after=await f.journal();assert.equal(ok(await f.call('plan',...params)).replay,true);assert.deepEqual(await f.journal(),after)
 const quote={quote:'补充真实原话：保留第二项',fields:{'packages[a].done':[{ref:without.done[0].id}]}};const related=ok(await f.call('plan',...params,'--fixture-direction',js(quote)));assert.equal(related.replay,true);const withQuote=await f.journal();assert.ok(withQuote.some(e=>e.type==='intent-prepared'&&e.detail.quote===quote.quote));assert.deepEqual((await f.load('ref-adjust-replay')).packages[0].done,without.done);assert.equal(withQuote.filter(e=>e.type==='package-resources-committed').length,after.filter(e=>e.type==='package-resources-committed').length)
 // 实际资源换版后，同一旧整槽请求不能再次撤原 O。
 const next=[{...without,done:[{redeclare:without.done[0].id}]}],p=ok(await f.call('plan','--packages',js(next))),card=decisionView(p,'package-edit');if(card)await f.choose(card);assert.equal((await f.call('plan',...params)).ok,false)
})

for(const direct of [false,true])test('D1a：路线与条件后继 access 的意图准备原样重试（'+(direct?'原话直授':'确认卡')+'）',async t=>{
 const workflow=JSON.parse(await readFile(new URL("../../workflow/definitions/engineering.json",import.meta.url),'utf8')),policy={...FIX_POLICY,scenes:Object.fromEntries(workflow.stages.map(x=>[x.teamScene,{core:false}]))},f=await fixture(t,{workflow,policy}),name='ref-intent-replay',{tw:raw}=await import("../support/v3-fixtures.mjs"),call=(cmd,...rest)=>raw([cmd,'--task',name,...rest],{projectRoot:f.root}),journal=()=>f.load(name).then(t=>t.journal)
 ok(await raw(['open','--name',name,'--objective','真实任务','--raw-requirement','合成原话'],{projectRoot:f.root}));ok(await call('plan','--path','r.md'));let c=decisionView(ok(await call('dispatch-plan')),'intent');ok(await call('decide','--decision-id',c.decisionId,'--choice','1'))
 const route=[{stage:'code-review',feature:'e2e',values:['run'],clauseRef:{field:'intent.acceptance',at:1}}],access={presets:[{name:'stage-work'},{name:'stage-progress'}],items:[],exclude:[],successors:[{from:'research',to:'design',outcome:'pass',packages:[{id:'design',model:{provider:'sample-provider',modelName:'sample-senior'},writable:['design.md:design'],done:['真实后继任务'],dependsOn:[]}]}]},replace={acceptance:['实际联调验证']},request=['--replace',js(replace),'--route-requests',js(route),'--fixture-access',js(access)],claimed=structuredClone(access);claimed.successors[0].packages[0].done=[{at:1}]
 const direction={quote:'明确实授此验收、路线及完整后继条件',fields:{'intent.acceptance':[{at:1}],'intent.routeRequests':route,'intent.access':claimed}}
 const prepared=ok(await call('intent',...request,...(direct?['--fixture-direction',js(direction)]:[]))),before=await journal()
 const retry=ok(await call('intent',...request,...(direct?['--fixture-direction',js(direction)]:[])));assert.deepEqual(await journal(),before)
 if(!direct){c=decisionView(prepared,'intent');assert.ok(c);assert.equal(decisionView(retry,'intent').decisionId,c.decisionId);ok(await call('decide','--decision-id',c.decisionId,'--choice','1'))}else assert.equal(prepared.contractConfirmed,true,js(prepared))
 const accepted=await journal(),state=await f.load(name),O=state.intent.acceptance[0].id,successor=state.intent.successors[0].packages[0].done[0].id;ok(await call('intent',...request));assert.deepEqual(await journal(),accepted);assert.equal((await f.load(name)).intent.acceptance[0].id,O);assert.equal((await f.load(name)).intent.successors[0].packages[0].done[0].id,successor)
 const note={quote:'补充真实验收依据',fields:{'intent.acceptance':[{ref:O}]}};ok(await call('intent',...request,'--fixture-direction',js(note)));const updated=await journal();assert.ok(updated.some(e=>e.type==='intent-prepared'&&e.detail.quote===note.quote));assert.equal((await f.load(name)).intent.acceptance[0].id,O)
})

// B4/B5/D2：基于合法真实事件的纯冷读反例，不写运行任务，不构造新授权。
test('B4/D2：取消候选号与已退出 O 不能从历史变成新计划',async t=>{
 const {validateClauseFacts}=await import("../../runtime-v3/domain/clauses.mjs"),f=await refFixture(t,'ref-cancel-life',{packages:packages('a','b')});for(const w of f.waves)ok(await f.deliver(w,[],[],'blocked'))
 const state=await f.load('ref-cancel-life'),original=state.packages[0].done[0],keep=p=>({...p,done:p.done.map(r=>({ref:r.id}))}),candidate=state.packages.map(p=>p.id==='a'?{...p,done:[{redeclare:original.id}]}:keep(p)),card=await f.card('package-edit','plan','--packages',js(candidate));const pending=(await f.journal()).find(e=>e.type==='decision-issued'&&e.detail.decisionId===card.decisionId),reserved=pending.detail.recovery.delta.changes[0].after.done[0];await f.choose(card,2)
 const current=await f.journal();assert.doesNotThrow(()=>validateClauseFacts(current));const invalid=current.concat({type:'re-planned',seq:current.length+1,detail:{items:[{...state.packages[0],done:[reserved]},state.packages[1]]}});assert.throws(()=>validateClauseFacts(invalid),{code:'STATE_CORRUPT'})
 // 真正撤出、同名新包用新声明。原号仅历史，不能在新 life 套用。
 const blocked=(await f.call('status')).blockedPackages.find(x=>x.package==='a'),remove=await f.card('package-recovery','plan','--resolve-blocked',js({package:'a',action:'remove',reason:'明确退出现有包'}),'--blocked-ref',blocked.ref,'--packages',js([keep(state.packages[1])]));await f.choose(remove)
 const after=await f.journal(),forbidden=after.concat({type:'re-planned',seq:after.length+1,detail:{items:state.packages}});assert.throws(()=>validateClauseFacts(forbidden),{code:'STATE_CORRUPT'});assert.equal((await f.call('plan','--packages',js(state.packages.map(keep)))).ok,false)
})

test('D2：73da470 的在途及未决人工门仍有原检查、材料、评审及原选项且只读',async t=>{
 const {format2HistoryFixture}=await import("../support/v3-fixtures.mjs"),f=await fixture(t);const old=await format2HistoryFixture(f.root),original=old.journal.find(e=>e.type==='decision-issued'&&e.detail.kind==='human-gate'),last=old.journal.find(e=>e.type==='dispatched'&&e.detail.role==='owner'),file=path.join(old.dir,'journal.jsonl');assert.ok(original?.detail.sealClaims)
 for(const cutoff of [last.seq+last.commit.count-last.commit.index-1,original.seq+original.commit.count-original.commit.index-1]){
   await format2HistoryFixture(f.root,cutoff);const bytes=await readFile(file),status=ok(await f.raw(['status','--task','format2-history']));assert.equal(status.status,'format-read-only');assert.equal(status.pendingDecisions,undefined);assert.ok(status.history.some(e=>e.type==='dispatched'&&e.detail.key===last.detail.key))
   if(cutoff>=original.seq){const card=status.history.find(e=>e.seq===original.seq).detail,expected=original.detail.sealClaims;assert.equal(card.historyOnly,true);assert.deepEqual(card.choices,original.detail.choices);assert.deepEqual(card.facts.acceptance.material.map(r=>[r.path,r.digest]),expected.material.map(m=>[m.path,m.bytesDigest]));assert.equal(card.facts.acceptance.directEvidence.length,expected.requires.length);assert.ok(card.facts.acceptance.checks.some(c=>c.check==='冒烟'&&c.result==='pass'));assert.ok(card.facts.acceptance.reviews.length)}
   assert.equal((await f.raw(['decide','--task','format2-history','--decision-id',original.detail.decisionId,'--choice','1'])).code,'TASK_HISTORY_ONLY');assert.deepEqual(await readFile(file),bytes)
 }
})


for(const mode of ['card','direct'])test('D1a：恢复规范请求与真实补充来源连续重放（'+mode+'）',async t=>{
  const name='recovery-normalized',f=await refFixture(t,name,{packages:packages('a')}),w=f.waves[0]
  ok(await f.deliver(w,[],[],'blocked','原版受阻'))
  const blocked=(await f.call('status')).blockedPackages[0],original=(await f.load(name)).packages[0],rec={package:'a',action:'retry',reason:'确认原版重试'}
  if(mode==='keys'){
    const access={presets:[{name:'stage-work'},{name:'stage-progress'}],items:[{holder:'Lead',verb:'recover',package:'a',blockedRef:blocked.ref,action:'retry',uses:1}]}
    await f.choose(await f.card('intent','intent','--fixture-access',js(access)))
  }
  const candidate={...original,done:mode==='keys'?original.done.map(d=>({ref:d.id})):['补充明确义务']},withoutDependency={...candidate};delete withoutDependency.dependsOn
  const request=(p,extra=[])=>f.call('plan','--resolve-blocked',js(rec),'--blocked-ref',blocked.ref,'--packages',js([p]),...extra)
  const direction={quote:'明确授权按原报告重试并认领本次义务',fields:{recoverBlocked:{...rec,blockedRef:blocked.ref},'packages[a].done':[{at:1}]}}
  const prepare=ok(await request(withoutDependency,mode==='direct'?['--fixture-direction',js(direction)]:[]));let decisionId
  if(mode==='card'){
    const card=decisionView(prepare,'package-recovery');assert.ok(card,js(prepare));decisionId=card.decisionId
    const before=await f.journal();assert.equal(decisionView(ok(await request(candidate)),'package-recovery').decisionId,decisionId);assert.deepEqual(await f.journal(),before)
    const quote={quote:'用户补充：本次增加的完成条件要保留',fields:{'packages[a].done':[{at:1}]}}
    assert.equal(decisionView(ok(await request(candidate,['--fixture-direction',js(quote)])),'package-recovery').decisionId,decisionId)
    const pending=await f.journal();assert.ok(pending.some(e=>e.type==='intent-prepared'&&e.detail.quote===quote.quote));ok(await request(withoutDependency,['--fixture-direction',js(quote)]));assert.deepEqual(await f.journal(),pending)
    await f.choose(card)
  }else{assert.notEqual(prepare.kind,'package-recovery',js(prepare));assert.equal(prepare.decisionId,null);decisionId=prepare.decisionId}
  const accepted=await f.journal(),done=(await f.load(name)).packages[0].done,repeated=ok(await request(candidate,mode==='direct'?['--fixture-direction',js(direction)]:[]))
  assert.equal(repeated.replay,true,js(repeated));if(decisionId)assert.equal(repeated.decisionId,decisionId);assert.deepEqual(await f.journal(),accepted)
  const supplement={quote:'用户再说明：明确保留当前完成条件',fields:{'packages[a].done':[{ref:done[0].id}]}},result=ok(await request(candidate,['--fixture-direction',js(supplement)]));assert.equal(result.replay,true)
  const recorded=await f.journal();assert.ok(recorded.some(e=>e.type==='intent-prepared'&&e.detail.quote===supplement.quote));assert.equal(recorded.filter(e=>e.type==='blocked-resolved').length,accepted.filter(e=>e.type==='blocked-resolved').length);assert.equal(recorded.filter(e=>e.type==='key-used').length,accepted.filter(e=>e.type==='key-used').length);assert.deepEqual((await f.load(name)).packages[0].done,done)
  ok(await request(withoutDependency,['--fixture-direction',js(supplement)]));assert.deepEqual(await f.journal(),recorded)
  const next=(await f.advance()).waves[0];assert.notEqual((next.key??next.dispatchKey),(w.key??w.dispatchKey));ok(await f.deliver(next,[],[],'blocked','实际新受阻'))
  const later=await f.journal(),newBlocked=(await f.call('status')).blockedPackages[0];assert.notEqual(newBlocked.ref,blocked.ref);assert.equal((await request(candidate)).ok,false);assert.deepEqual(await f.journal(),later);assert.equal((await f.call('status')).blockedPackages[0].ref,newBlocked.ref)
})

for(const direct of [false,true])test('B1/D1a：同一局部位置的实际新豁免不得被原调整吞掉（'+(direct?'直授':'确认')+'）',async t=>{
  const name='waiver-rebinding',f=await refFixture(t,name,{replace:{acceptance:['独立必达条件']}}),w=f.waves[0];await writeFile(path.join(f.root,'a.md'),'材料')
  const failure=ok(await f.deliver(w,[{new:'非本轮必要检查',result:'fail'}])).checks[0],adjustments=[{failure:failure.failureId,newWaiver:1,reason:'该检查超出本轮必要范围'}]
  const request=(waivers,quote)=>f.call('intent','--replace',js({waivers}),'--check-scope-changes',js(adjustments),...(quote?['--fixture-direction',js(quote)]:[]))
  const direction=quote=>({quote,fields:{'intent.waivers':[{at:1}],'intent.checkScopeChanges':adjustments}})
  const approve=async (result)=>{if(direct)assert.equal(result.contractConfirmed,true,js(result));else await f.choose(decisionView(result,'intent'))}
  const firstText=['本轮免除原非必要检查'],firstQuote=direct?direction('用户授予第一份明确豁免'):null,first=ok(await request(firstText,firstQuote)),prepared=await f.journal()
  const repeat=ok(await request(firstText,firstQuote));if(!direct)assert.equal(decisionView(repeat,'intent').decisionId,decisionView(first,'intent').decisionId);assert.deepEqual(await f.journal(),prepared)
  await approve(first);const before=await f.journal(),old=(await f.load(name)).intent.waivers[0];assert.equal((await f.projection()).evidence.scopePending[0].failureRef.failureId,failure.failureId)
  ok(await request(firstText,firstQuote));assert.deepEqual(await f.journal(),before)
  assert.equal((await request([{ref:old.id}])).code,'CHECK_SCOPE_INVALID');assert.deepEqual(await f.journal(),before)
  const newText=['替换为针对本次检查的另一明确豁免'],newQuote=direct?direction('用户撤销旧豁免并明确授予新豁免'):null
  const second=ok(await request(newText,newQuote)),secondPrepared=await f.journal();ok(await request(newText,newQuote));assert.deepEqual(await f.journal(),secondPrepared);await approve(second)
  const task=await f.load(name),current=task.intent.waivers[0],changes=task.journal.filter(e=>e.type==='check-scope-changed');assert.notEqual(current.id,old.id);assert.equal(changes.length,2);assert.deepEqual(changes.at(-1).detail.obligation,current);assert.equal(changes.at(-1).detail.failureRef.failureId,failure.failureId)
  const pending=(await f.projection()).evidence.scopePending;assert.equal(pending.length,1);assert.equal(pending[0].failureRef.failureId,failure.failureId)
  const accepted=await f.journal();ok(await request(newText,newQuote));assert.deepEqual(await f.journal(),accepted)
})
