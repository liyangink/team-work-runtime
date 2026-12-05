// 批准设计 §12 的零模型行为回归：使用真实命令、真实临时文件与冻结派单。
import assert from "node:assert/strict"
import test from "node:test"
import {readFile,writeFile,mkdir,rm,link} from "node:fs/promises"
import fsPromises from "node:fs/promises"
import {syncBuiltinESMExports} from "node:module"
import path from "node:path"
import {makeProject,autoCaller,caller,FIX_POLICY} from "./support/v3-fixtures.mjs"
import {fixtureTw as tw} from "./support/v3-fixtures.mjs"
import {loadTask,taskRoot} from "../runtime-v3/store.mjs"
import {projectKeys,authorize,actorRef,permissionItem,resourceRef,grantBatch,PROTOCOL} from "../runtime-v3/domain/keyseal.mjs"
import {authorityView} from "../runtime-v3/domain/access.mjs"
import {withHostInvocation} from "../runtime-v3/domain/caller-context.mjs"
import {twDispatchDefinition} from "../dsh/tw-dispatch.js"
import {stageProjection} from "../runtime-v3/domain/evidence.mjs"
import {activeScopeChanges} from "../runtime-v3/domain/check-scope.mjs"
import {parseJournal,commitRecipe} from "../runtime-v3/persistence/commit-recipe.mjs"
import {digestValue} from "../runtime-v3/domain/digests.mjs"
import {routeProjection,resolveTransition} from "../runtime-v3/domain/transition.mjs"

const ok=r=>{assert.notEqual(r.ok,false,JSON.stringify(r));assert.notEqual(r.accepted,false,JSON.stringify(r));return r}
const args=name=>["--task",name]
const js=JSON.stringify
const packages=(...ids)=>ids.map(id=>({id,writable:[id+".md:code-review"],dependsOn:[],done:["交付 "+id]}))
async function fixture(t,opts={}){
  const root=await makeProject(opts);t.after(()=>rm(root,{recursive:true,force:true}))
  return {root,call:autoCaller(root),raw:caller(root),load:async(name)=>{const w=JSON.parse(await readFile(path.join(root,"workflow/definitions/engineering.json"),"utf8")),p=JSON.parse(await readFile(path.join(root,"team-work/policies/default.json"),"utf8"));return loadTask(root,name,{workflow:w,policy:p})}}
}
async function open(f,name,extra=[]){return ok(await f.call(["open","--name",name,"--objective","合成目标","--entry","code-review","--expert-review","skip",...extra]))}
async function push(f,name,extra=[]){return ok(await f.call(["dispatch-plan",...args(name),...extra]))}
async function review(f,name,key,extra=[]){return ok(await f.raw(["review",...args(name),"--key",key,"--summary","独立核对","--recommendation","accept",...extra]))}
async function submit(f,name,wave,paths=[],checks=[],extra=[]){return await f.raw(["deliver",...args(name),"--key",wave.dispatchKey,"--outcome","delivered","--summary","合成交付",...(paths.length?["--paths-json",js(paths)]:[]),"--checks",js(checks),...extra])}
async function answer(f,name,card,n=1){return ok(await f.raw(["decide",...args(name),"--choice",String(n),"--decision-id",card.decisionId]))}
async function soloConverged(f,name,extra=[]){await open(f,name,extra);const p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"one");ok(await submit(f,name,p.waves[0],["a.md"]));const q=await push(f,name);await review(f,name,q.waves[0].dispatchKey);return {owner:p.waves[0],reviewer:q.waves[0],card:(await push(f,name)).card}}

test("新实例须明确确认；历史首记录只读，全部旧写入口不改变任务或产品字节",async t=>{
  const f=await fixture(t),name="old-task",root=taskRoot(f.root,name);await mkdir(root,{recursive:true});
  const old={entry:"code-review",completion:{mode:"through-stage",stage:"code-review"}}
  await writeFile(path.join(root,"scope.json"),js(old));await writeFile(path.join(root,"intent.json"),js({objective:"旧目标"}));await writeFile(path.join(root,"journal.jsonl"),js({type:"task-opened",seq:1,detail:{name,objective:"旧目标",entry:"code-review"}})+"\n");await writeFile(path.join(f.root,"old.md"),"原文件")
  const files=["scope.json","intent.json","journal.jsonl"],before=await Promise.all(files.map(x=>readFile(path.join(root,x),"utf8")))
  for(const command of ["run","gate"]){const r=await f.raw([command,...args(name)]);assert.equal(r.status,"history-only");assert.equal(r.waves.length,0)}
  for(const op of [["dispatch-plan"],["decide","--choice","1"],["route","--route","e2e","--decision","run"],["deliver","--key","old-key","--outcome","blocked","--summary","阻塞"],["review","--key","old-key","--recommendation","accept","--summary","结果"],["restore","--path","old.md"],["archive","--confirm"],["roles","--resolve"],["migrate"],["intent","--objective","不得改历史"],["plan","--packages","[]"],["refresh-artifacts","--reason","历史不可变"],["retire","--wave","wv1","--reason","历史不可变"],["release-writer","--key","old-key","--reason","历史不可变","--revoke"],["agent-map","--key","old-key","--agent","old-agent"],["dispatch-abort","--key","old-key"]]){
    const [cmd,...rest]=op,r=await f.raw([cmd,...args(name),...rest]);assert.equal(r.code,"TASK_HISTORY_ONLY",js(r))
  }
  assert.deepEqual(await Promise.all(files.map(x=>readFile(path.join(root,x),"utf8"))),before);assert.equal(await readFile(path.join(f.root,"old.md"),"utf8"),"原文件")
  await open(f,"fresh-a");await open(f,"fresh-b");const a=await f.load("fresh-a"),b=await f.load("fresh-b");assert.equal(a.protocol,PROTOCOL);assert.notEqual(a.taskInstance,b.taskInstance);assert.equal(projectKeys(authorityView(a)).length,0)
  const p=await f.raw(["dispatch-plan",...args("fresh-a"),"--fixture-plan","a.md:code-review"]);assert.equal(p.stop,"awaiting-user");assert.equal(p.waves.length,0);assert.ok(p.card.facts.permissions.length)
})

test("新协议的缺失或矛盾头部不是历史任务；所有写入口停在识别层",async t=>{
  const f=await fixture(t),name="damaged-head";await open(f,name);const task=await f.load(name),scopePath=path.join(task.root,"scope.json");
  const scope=JSON.parse(await readFile(scopePath,"utf8"));delete scope.taskInstance;await writeFile(scopePath,js(scope));
  const checkpoint=await readFile(path.join(task.root,"journal.jsonl"),"utf8");
  for(const op of [["run"],["gate"],["dispatch-plan"],["archive","--confirm"],["intent","--objective","不能修改损坏实例"]]){
    const result=await f.raw([op[0],...args(name),...op.slice(1)]);assert.equal(result.code,"STATE_CORRUPT",js(result));
  }
  assert.equal(await readFile(scopePath,"utf8"),js(scope));assert.equal(await readFile(path.join(task.root,"journal.jsonl"),"utf8"),checkpoint)
})

test("显式移出权不能由登记/换版权推出，原清单与日志不部分提交",async t=>{
  const f=await fixture(t),name="manifest";const spec={presets:[{name:"stage-work"},{name:"stage-progress"}],exclude:[{holder:"Owner",verb:"unlist",package:null,path:"a.md",kind:"code-review"}]};
  await open(f,name,["--access",js(spec)]);const p=await push(f,name,["--fixture-plan","a.md:code-review","--fixture-plan","b.md:code-review"]),w=p.waves[0];
  for(const p of ["a.md","b.md"])await writeFile(path.join(f.root,p),p);
  ok(await submit(f,name,w,["a.md","b.md"]));const before=await f.load(name);
  const rejected=await submit(f,name,w,["b.md"]);assert.equal(rejected.ok,false,js(rejected));assert.match(js(rejected),/AUTH_KEY_REQUIRED|权限/);
  const after=await f.load(name);assert.equal(after.journal.length,before.journal.length);assert.deepEqual(after.artifacts.items.map(x=>x.path).sort(),["a.md","b.md"]);
  const blocked=await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","移出争议"]);ok(blocked);assert.deepEqual((await f.load(name)).artifacts.items.map(x=>x.path).sort(),["a.md","b.md"])
})

test("默认 Human 亲签、评审不代签；终端不给代理身份，重复原答不重复签发",async t=>{
  const f=await fixture(t),name="human-sign";const {card}=await soloConverged(f,name);assert.equal(card.kind,"human-gate");assert.equal(card.defaultSigner,"Human");assert.equal((await f.load(name)).journal.filter(e=>e.type==="seal-issued").length,0);
  const delegated=await f.raw(["decide",...args(name),"--choice","1","--decision-id",card.decisionId,"--delegated"]);assert.equal(delegated.code,"SEAL_SIGNER_UNRESOLVED");
  const signed=await answer(f,name,card);assert.equal(signed.signedBy.role,"Human");const again=await answer(f,name,card);assert.equal(again.replay,true);assert.equal((await f.load(name)).journal.filter(e=>e.type==="seal-issued").length,1);assert.equal((await push(f,name)).stop,"completed")
})

test("可信调用上下文的明确非作者委派保存真实签发者与人授权来源",async t=>{
  const f=await fixture(t),name="delegated-sign",config=JSON.parse(process.env.TW_DSH_CONFIG),leadId="fixture-lead",reviewer="fixture-reviewer",owner="fixture-owner";
  const invoke=(sessionId,parentSession,argv)=>withHostInvocation({sessionId,parentSession,cwd:f.root},config,()=>tw(argv,{projectRoot:f.root}));const lead=argv=>invoke(leadId,null,argv),member=(id,argv)=>invoke(id,leadId,argv);
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Challenger",verb:"signSeal",gate:"scoped-final-code-review",bindingRef:reviewer,uses:1}]};
  ok(await lead(["open","--name",name,"--objective","o","--entry","code-review","--expert-review","skip","--raw-requirement","合成原话","--access",js(access)]));let p=ok(await lead(["dispatch-plan",...args(name),"--fixture-plan","a.md:code-review"]));ok(await lead(["decide",...args(name),"--choice","1","--decision-id",p.card.decisionId]));p=ok(await lead(["dispatch-plan",...args(name)]));let key=p.waves[0].dispatchKey;ok(await lead(["agent-map",...args(name),"--key",key,"--agent",owner]));await writeFile(path.join(f.root,"a.md"),"material");ok(await member(owner,["deliver",...args(name),"--key",key,"--outcome","delivered","--summary","s","--paths","a.md"]));
  p=ok(await lead(["dispatch-plan",...args(name)]));key=p.waves[0].dispatchKey;ok(await lead(["agent-map",...args(name),"--key",key,"--agent",reviewer]));ok(await member(reviewer,["review",...args(name),"--key",key,"--summary","s","--recommendation","accept"]));const card=(await lead(["dispatch-plan",...args(name)])).card;assert.equal(card.signers[0].bindingRef,reviewer);
  // 用实际 DSH 工具及其会话服务桩送原卡，既不创造新的评审波，也不自动签发。
  const session={header:{id:reviewer,parentSession:leadId,cwd:f.root}},events=[],sends=[]
  const services={sessions:{get:id=>id===reviewer?session:null,flush:async()=>true},sessionPersistence:{open:async()=>({inheritedEventCount:0,read:async()=>({events}),close:async()=>{}})},subagents:{sendMessage:async(parent,id,blocks)=>{assert.equal(id,reviewer);sends.push(blocks);events.push({type:"agent/inbox/spliced",data:{inserted:[{content:blocks}]}});return "fixture-seal-message"}}}
  const dispatcher=twDispatchDefinition({}, {configSnapshot:()=>config,getService:key=>services[key]})
  const exec={agent:{id:leadId,session:{header:{id:leadId,cwd:f.root}}}},beforeDelivery=await f.load(name)
  const delivered=await dispatcher.execute({task:name},exec);assert.equal(delivered.delegatedDecision?.status,"received",js(delivered));assert.equal(delivered.delegatedDecision.decisionId,card.decisionId);assert.equal(sends.length,1);assert.ok(sends[0][0].text.includes(card.decisionId));assert.equal((await f.load(name)).journal.length,beforeDelivery.journal.length)
  assert.equal((await dispatcher.execute({task:name},exec)).delegatedDecision.status,"received");assert.equal(sends.length,1)
  const selection=["decide",...args(name),"--choice","1","--decision-id",card.decisionId];const wrong=await member(owner,[...selection,"--delegated"]);assert.equal(wrong.ok,false);assert.equal((await member(reviewer,selection)).ok,false);
  const receipt=ok(await member(reviewer,[...selection,"--delegated"]));assert.equal(receipt.signedBy.bindingRef,reviewer);assert.equal(receipt.signedBy.role,"Challenger");const v=await f.load(name),seal=v.journal.find(e=>e.type==="seal-issued").detail;assert.equal(seal.source.kind,"delegatedChoice");assert.ok(seal.source.humanGrantRef&&seal.source.signingKeyRef);assert.equal(projectKeys(authorityView(v)).find(k=>k.keyId===seal.source.signingKeyRef).state,"spent");
  // 仅撤销委派不撤已经合法签过的封条；另行撤封才阻断本门。
  const revoke={...access,revoke:[seal.source.signingKeyRef]},confirmChange=async value=>{
    const card=ok(await lead(["intent",...args(name),"--access",js(value)]));assert.ok(card.choices.some(c=>c.grant==="accept-intake"),js(card.choices));
    ok(await lead(["decide",...args(name),"--decision-id",card.decisionId,"--choice",String(card.choices.find(c=>c.grant==="accept-intake").n)]));
  }
  await confirmChange(revoke);assert.equal((await lead(["gate",...args(name)])).passed,true);
  await confirmChange({...revoke,revokeSeals:[seal.sealId]});assert.equal((await lead(["gate",...args(name)])).passed,false);
  const newCard=(await lead(["dispatch-plan",...args(name)])).card;assert.equal(newCard.kind,"human-gate");assert.equal(newCard.signers.length,0);
  ok(await lead(["decide",...args(name),"--decision-id",newCard.decisionId,"--choice","1"]));assert.equal((await lead(["dispatch-plan",...args(name)])).stop,"completed")
})

for(const reverse of [false,true])test("独立恢复资源卡任意顺序提交（"+(reverse?"反序":"正序")+"），不改写旁包",async t=>{
  const f=await fixture(t),name="independent";await open(f,name);const plan=packages("a","b");ok(await f.call(["plan",...args(name),"--packages",js(plan)]));let p=await push(f,name);assert.equal(p.waves.length,2);
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","需要确认"]));
  const refs=(await f.raw(["run",...args(name)])).blockedPackages,cards=[];
  for(const ref of refs){const next=plan.map(x=>x.id===ref.package?{...x,done:["修订 "+x.id]}:x);const card=ok(await f.raw(["plan",...args(name),"--resolve-blocked",js({package:ref.package,action:"retry",reason:"用户方向"}),"--blocked-ref",ref.ref,"--packages",js(next)]));assert.equal(card.kind,"package-recovery");assert.equal(card.intakeCard,undefined);cards.push(card)}
  if(reverse)cards.reverse();for(const card of cards)await answer(f,name,card);const task=await f.load(name);assert.deepEqual(task.packages.map(x=>x.done[0]),["修订 a","修订 b"]);assert.equal(task.journal.filter(e=>e.type==="blocked-resolved").length,2);p=await push(f,name);assert.equal(p.waves.length,2)
})

test("刷新前版与替代旧门同批；损坏同摘要快照也需重建并复评",async t=>{
  const f=await fixture(t),name="refresh";const {card}=await soloConverged(f,name);const task=await f.load(name),file=task.artifacts.items[0];await writeFile(path.join(task.root,file.snapshotRef),"坏快照");
  const first=ok(await f.raw(["refresh-artifacts",...args(name),"--reason","修复实际快照"]));await answer(f,name,first,2);assert.ok((await f.raw(["run",...args(name)])).pendingDecisions.some(c=>c.decisionId===card.decisionId));
  const replacement=ok(await f.raw(["refresh-artifacts",...args(name),"--reason","重新取证"]));const result=await answer(f,name,replacement);assert.equal(result.refresh.supersededCards[0],card.decisionId);const fresh=await f.load(name),commits=fresh.journal.filter(e=>e.commit?.id===fresh.journal.find(e=>e.type==="report-committed"&&e.detail.reportId===result.refresh.reportId).commit.id);assert.ok(commits.some(e=>e.type==="decided"&&e.detail.decisionId===card.decisionId&&e.detail.choice==="superseded"));assert.equal(JSON.parse(await readFile(path.join(task.root,file.snapshotRef),"utf8")).format,"bytes-v1");assert.equal((await push(f,name)).waves[0].role,"challenger")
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
  const after=stageProjection(await f.load(name));const versions=p=>[...p.material].map(([id,b])=>[id,b.report.reportId,b.report.ver]).sort();assert.deepEqual(versions(after),versions(before));assert.equal(after.failures.length,0);assert.equal(after.checks.length,2);p=await push(f,name);assert.equal(p.waves[0].role,"challenger");await review(f,name,p.waves[0].dispatchKey);const humanCard=(await push(f,name)).card
  // 同字节重新发布真实材料属于换版，不得沿用引用旧版的纯复验、评审或待签卡。
  const b=repairs.find(w=>w.package==="b");ok(await f.raw(["deliver",...args(name),"--key",b.dispatchKey,"--outcome","delivered","--summary","实际再次发布相同字节","--paths","b.md"]))
  const latest=stageProjection(await f.load(name));assert.equal(latest.failures.length,2);assert.equal(latest.checks.length,0);assert.notEqual(latest.material.get("b").report.ver,before.material.get("b").report.ver)
  assert.equal((await f.raw(["decide",...args(name),"--choice","1","--decision-id",humanCard.decisionId])).ok,false)
})

test("已存在硬链接不可分配给不同包；合法未创建路径可准备",async t=>{
  const f=await fixture(t);await open(f,"aliases");await writeFile(path.join(f.root,"a.md"),"同一个对象");await link(path.join(f.root,"a.md"),path.join(f.root,"b.md"));const r=await f.raw(["plan",...args("aliases"),"--packages",js(packages("a","b"))]);assert.equal(r.ok,false);assert.match(js(r),/AUTH_PATH_ALIAS|同一实际/);
  const plan=await f.call(["plan",...args("aliases"),"--packages",js(packages("a","new"))]);assert.equal(plan.ok,true,js(plan))
})

test("X41 首派所需 Expert 缺档明确为 INTAKE_ROLES_UNRESOLVED；免裁决不误报",async t=>{
  const f=await fixture(t);const full=process.env.TW_DSH_CONFIG;const conf=JSON.parse(full);delete conf.tiers.expert;process.env.TW_DSH_CONFIG=js(conf);try{
    ok(await f.raw(["open","--name","need-expert","--objective","o","--entry","code-review","--raw-requirement","r"]));const r=await f.raw(["dispatch-plan",...args("need-expert"),"--fixture-plan","a.md:code-review"]);assert.equal(r.card?.code??r.code,"INTAKE_ROLES_UNRESOLVED",js(r));assert.equal(r.waves?.length??0,0);assert.equal(r.card?.choices?.some(c=>c.grant==="accept-intake")??false,false);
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
  const f=await fixture(t),name="batch";await open(f,name);const task=await f.load(name);const events=[{type:"key-revoked",detail:{keyId:"fixture-none",source:{kind:"humanChoice",choiceRef:"fixture"}}},{type:"seal-revoked",detail:{sealId:"fixture-none",source:{kind:"humanChoice",choiceRef:"fixture"}}}];
  const result=await commitRecipe(task,events,{operationId:"fixture-operation"});assert.equal(result.idempotent,false);const after=await f.load(name),raw=await readFile(path.join(after.root,"journal.jsonl"),"utf8");const retry=await commitRecipe(after,events,{operationId:"fixture-operation"});assert.equal(retry.idempotent,true);assert.equal(retry.entries.length,2);await assert.rejects(commitRecipe(after,events,{operationId:"fixture-operation",source:{kind:"other-source"}}),{code:"DECISION_STALE"});assert.equal(await readFile(path.join(after.root,"journal.jsonl"),"utf8"),raw);assert.throws(()=>parseJournal(raw.trimEnd().split("\n").slice(0,-1).join("\n")),{code:"STATE_CORRUPT"});
})


test("逐项义务调整只处理 X；Owner 的 not-run 和独立证据齐备才结清",async t=>{
  const f=await fixture(t),name="scope-adjust";
  await open(f,name,["--replace",js({acceptance:["X","Y"]})]);let p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"],[{name:"X",result:"fail"},{name:"Y",result:"fail"}]));
  const g=ok(await f.raw(["gate",...args(name)])),x=g.failures.find(f=>f.name==="X");
  const change={failureRef:x.failureRef,field:"intent.acceptance",obligation:"X",before:["X","Y"],after:["Y"],reason:"实际用户撤回 X"};
  const i=ok(await f.raw(["intent",...args(name),"--replace",js({acceptance:["Y"]}),"--check-scope-changes",js([change])]));await answer(f,name,i);assert.deepEqual((await f.raw(["gate",...args(name)])).failures.map(x=>x.name).sort(),["X","Y"]);
  p=await push(f,name);assert.equal(p.waves[0].role,"owner");await writeFile(path.join(f.root,"a.md"),"v2");const checks=[{name:"X",result:"not-run"},{name:"Y",result:"pass"}],ev=[{item:1,conclusion:"not-applicable",basis:"确切义务已撤回"}];
  assert.equal((await submit(f,name,p.waves[0],["a.md"],checks)).ok,false);ok(await submit(f,name,p.waves[0],["a.md"],checks,["--check-scope-evidence",js(ev)]));assert.deepEqual((await f.raw(["gate",...args(name)])).failures.map(x=>x.name),["X"]);
  p=await push(f,name);assert.equal(p.waves[0].role,"challenger");const bad=await f.raw(["review",...args(name),"--key",p.waves[0].dispatchKey,"--summary","无逐项证据","--recommendation","accept"]);assert.equal(bad.ok,false);await review(f,name,p.waves[0].dispatchKey,["--check-scope-evidence",js(ev)]);const ready=await f.raw(["gate",...args(name)]);assert.equal(ready.failures.length,0);assert.equal(ready.preHumanReady,true);assert.equal(ready.passed,false)
})

test("两次后继条件项随真实边同批激活，设计正文进入独立封条",async t=>{
  const ids=["research","design","design-review"],workflow={stages:ids.map(id=>({id,label:id,outputs:[id],teamScene:id})),edges:[{from:"research",to:"design",outcome:"pass"},{from:"design",to:"design-review",outcome:"pass"}],terminalStages:["design-review"],gates:[{stage:"design-review",gateId:"design-approval",requirement:"required",artifactKind:"design"}]};
  const f=await fixture(t,{workflow,policy:{...FIX_POLICY,scenes:Object.fromEntries(ids.map(id=>[id,{core:false}]))}}),name="forward";
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],successors:[{from:"research",to:"design",outcome:"pass",writable:["design.md:design"]},{from:"design",to:"design-review",outcome:"pass",writable:["design-review.md:design-review"]}]};
  ok(await f.raw(["open","--name",name,"--objective","全流程","--raw-requirement","合成需求","--expert-review","skip","--access",js(access)]));let p=await push(f,name,["--fixture-plan","research.md:research"]);
  for(const stage of ids){assert.equal(p.stage,stage);assert.equal(p.stop,null);assert.equal(p.waves[0].role,"owner");await writeFile(path.join(f.root,stage+".md"),stage);ok(await submit(f,name,p.waves[0],[stage+".md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);p=await push(f,name)}
  assert.equal(p.card.kind,"human-gate");assert.ok(p.card.sealClaims.material.some(m=>m.path==="design.md"&&m.kind==="design"));const v=await f.load(name);for(const e of v.journal.filter(e=>e.type==="stage-advanced")){assert.ok(e.detail.activation);assert.ok(v.journal.some(x=>x.commit?.id===e.commit.id&&x.type==="grant-issued"))}
  // 下层材料字节暂偏离，不得在原上层字节和评审未变的情况下签封；恢复可信同版后原卡可用。
  await writeFile(path.join(f.root,"research.md"),"暂时偏离")
  const stale=await f.raw(["decide",...args(name),"--choice","1","--decision-id",p.card.decisionId]);assert.equal(stale.ok,false,js(stale))
  assert.equal((await f.raw(["gate",...args(name)])).preHumanReady,false)
  await writeFile(path.join(f.root,"research.md"),"research")
  await answer(f,name,p.card);assert.equal((await push(f,name)).stop,"completed")
})

test("有限钥匙按项消费和撤销，跨任务/不同动作或资源不能组合成许可",()=>{
  const id="11111111-1111-4111-8111-111111111111",other="22222222-2222-4222-8222-222222222222",view={journal:[{type:"task-opened",seq:1,detail:{protocol:PROTOCOL,taskInstance:id}}]};
  const human=actorRef(id,"Human","human"),lead=actorRef(id,"Lead","lead"),a=resourceRef(id,"package",["stage","a"],"1"),b=resourceRef(id,"package",["stage","b"],"1");
  const batch=grantBatch(view,{issuer:human,issuerProof:{kind:"humanChoice",choiceRef:"fixture"},batchId:"g",items:[{keyId:"a",holder:lead,item:permissionItem("dispatch",a,{}, {uses:2})},{keyId:"b",holder:lead,item:permissionItem("dispatch",b,{}, {uses:1})}]});view.journal.push({type:"grant-issued",seq:2,detail:batch});
  const ask=target=>authorize(view,{kind:"dispatch",actor:lead,target});assert.equal(ask(a).status,"allow");assert.equal(ask(b).status,"allow");assert.equal(ask({...a,taskInstance:other}).status,"blocked");assert.equal(authorize(view,{kind:"advance",actor:lead,target:a,gatePassed:true}).status,"needs-confirmation");
  view.journal.push({type:"key-used",seq:3,detail:{keys:["b"]}});assert.equal(ask(b).status,"needs-confirmation");assert.equal(ask(a).status,"allow");view.journal.push({type:"key-revoked",seq:4,detail:{keyId:"a"}});assert.equal(ask(a).status,"needs-confirmation");assert.equal(projectKeys(view).find(k=>k.keyId==="a").state,"revoked")
})

test("未删除包的失败跨合同调整保留，真正退出后同名新包不继承该失败",async t=>{
  const f=await fixture(t),name="package-life";await open(f,name);const plan=packages("a","b");ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const owners=(await push(f,name)).waves;
  for(const w of owners)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","需要用户核对","--checks",js([{name:w.package==="a"?"X":"Y",result:"fail"}])]))
  const failures=async()=> (await f.raw(["gate",...args(name)])).failures.map(x=>x.name).sort()
  assert.deepEqual(await failures(),["X","Y"]);
  const revised=plan.map(p=>p.id==="a"?{...p,done:["修订原完成条件"]}:p);ok(await f.call(["plan",...args(name),"--packages",js(revised)]));assert.deepEqual(await failures(),["X","Y"]);
  const ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a");const card=ok(await f.raw(["plan",...args(name),"--resolve-blocked",js({package:"a",action:"remove",reason:"用户明确退出该包"}),"--blocked-ref",ref.ref]));await answer(f,name,card);assert.deepEqual(await failures(),["Y"]);
  ok(await f.call(["plan",...args(name),"--packages",js(revised)]));assert.deepEqual(await failures(),["Y"]);
  assert.equal(stageProjection(await f.load(name)).blocked.has("a"),false)
  assert.equal(stageProjection(await f.load(name)).blocked.has("b"),true)
})

test("真实逐项直授与人答首卡签发同类权限记录，不索要 Runtime 内部标识",async t=>{
  const f=await fixture(t),name="direct-grant",quote="核对报告，并授权本阶段所列日常工作与正常完成的权限；三角色使用指定合成模型、只交 a.md。";
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[],exclude:[],revoke:[],revokeSeals:[],successors:[]};
  const direction=fields=>["--user-direction",js({quote,fields})];
  ok(await f.raw(["open","--name",name,"--entry","code-review","--objective","核对报告","--raw-requirement",quote,"--access",js(access),...direction({"intent.objective":"核对报告","scope.entry":"code-review","intent.access":access,"roles.owner":"fx-junior/fx-junior","roles.challenger":"fx-senior/fx-senior","roles.expert":"fx-expert/fx-expert"})]));
  const p=ok(await f.raw(["dispatch-plan",...args(name),"--fixture-plan","a.md:code-review",...direction({writable:["a.md:code-review"]})]));assert.equal(p.stop,null,js({stop:p.stop,missing:p.card?.facts?.missing}));assert.equal(p.waves.length,1);
  const task=await f.load(name),grant=task.journal.find(e=>e.type==='grant-issued');assert.equal(grant.detail.issuer.role,"Human");assert.equal(grant.detail.issuerProof.kind,"caller-reported");assert.ok(grant.detail.items.length>1);
  assert.equal(task.journal.some(e=>e.type==='decision-issued'&&e.detail.gateId==='intake-approval'),false)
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
  assert.equal(result.receipt.effect,fault==="report-view-before"?"partial":"unknown");assert.equal(result.receipt.exit.kind,"RECOVER");
  const cold=await f.load(name),applied=fault==="journal-after"||fault==="report-view-before";
  assert.equal(cold.reports.length,applied?1:0);assert.equal(cold.artifacts.items.length,applied?1:0);
  const retry=ok(await submit(f,name,w,["a.md"]));assert.equal(Boolean(retry.idempotent),applied);
  const after=await f.load(name);assert.equal(after.reports.length,1);assert.equal(after.artifacts.items.length,1);
  const committed=after.journal.filter(e=>e.type==="report-committed");assert.equal(committed.length,1);
  assert.ok(after.journal.some(e=>e.commit?.id===committed[0].commit.id&&e.type==="key-used"),"报告和用权必须在同一批")
})

// 低频写动作仍使用原有 CLI 入口，但其权限效果、来源和字节恢复必须有独立记录。
test("恢复只写原始字节、不换材料；只读清单和相同恢复重放零写",async t=>{
  const f=await fixture(t),name="restore-gate",{card}=await soloConverged(f,name),base=await f.load(name)
  const journal=()=>readFile(path.join(base.root,"journal.jsonl"),"utf8"),before=await journal(),restore=["restore","--confirm",...args(name),"--path","a.md"]
  const listed=ok(await f.raw([...restore.filter(x=>x!=="--confirm"),"--list"]));assert.equal(listed.versions.length,1);assert.ok(listed.versions[0].authority.missing.length);assert.equal(await journal(),before)
  await writeFile(path.join(f.root,"a.md"),"暂时偏离");assert.equal((await f.raw(["gate",...args(name)])).preHumanReady,false)
  assert.equal((await f.raw(restore)).code,"AUTH_KEY_REQUIRED");assert.equal(await journal(),before)
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"restore",path:"a.md",kind:"code-review",mode:"current",uses:1}]}
  const grantCard=ok(await f.raw(["intent",...args(name),"--access",js(access)]));await answer(f,name,grantCard)
  const authorized=ok(await f.raw([...restore.filter(x=>x!=="--confirm"),"--list"]));assert.equal(authorized.versions[0].authority.missing.length,0)
  ok(await f.raw(restore));const restored=await f.load(name),event=restored.journal.find(e=>e.type==="artifact-restored")
  assert.equal(await readFile(path.join(f.root,"a.md"),"utf8"),"one");assert.equal(event.detail.authorizedEffects[0].verb,"restore");assert.equal(event.detail.sourceRef.reportId,base.artifacts.items[0].reportRef)
  assert.deepEqual(restored.artifacts.items,base.artifacts.items);const key=projectKeys(authorityView(restored)).find(k=>k.item.verb==="restore");assert.equal(key.state,"spent");assert.equal(event.detail.source.keyUses[0].keyId,key.keyId)
  const after=await journal();ok(await f.raw(restore));assert.equal(await journal(),after)
  await writeFile(path.join(f.root,"a.md"),"再次偏离");assert.equal((await f.raw(restore)).code,"AUTH_KEY_REQUIRED");assert.equal(await journal(),after)
  await writeFile(path.join(f.root,"a.md"),"one");await answer(f,name,card);assert.equal((await push(f,name)).stop,"completed")
})

test("退役缺钥匙不得执行；仅真实用户精确认领该波，可单次退役且不证明停写",async t=>{
  const f=await fixture(t),name="retire-auth",reason="实际用户要求结束这轮"
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],exclude:[{holder:"Lead",verb:"retire",package:null,role:"owner"}]}
  await open(f,name,["--access",js(access)]);const wave=(await push(f,name,["--fixture-plan","a.md:code-review"])).waves[0]
  ok(await f.raw(["agent-map",...args(name),"--key",wave.dispatchKey,"--agent","fixture-wave-owner"]))
  const before=await f.load(name),retire=["retire",...args(name),"--wave",wave.waveId,"--reason",reason]
  assert.equal((await f.raw(retire)).code,"AUTH_KEY_REQUIRED");assert.equal((await f.load(name)).journal.length,before.journal.length)
  const proof={quote:"请作废已展示的这轮派单",fields:{retire:{wave:wave.waveId,reason}}}
  assert.equal(ok(await f.raw([...retire,"--user-direction",js(proof)])).writerSafety.required,true)
  const retired=await f.load(name),e=retired.journal.find(x=>x.type==="dispatch-superseded");assert.equal(e.detail.authorizedEffects[0].verb,"retire");assert.deepEqual(e.detail.source.claim.dispatchKeys,[wave.dispatchKey])
  assert.equal(ok(await f.raw(retire)).idempotent,true);assert.equal((await f.load(name)).journal.length,retired.journal.length)
  assert.equal((await f.raw(["archive",...args(name),"--confirm"])).code,"WRITER_SAFETY_UNKNOWN")
  ok(await f.raw(["release-writer",...args(name),"--key",wave.dispatchKey,"--quote","已核实原会话停写","--reason","解除该次停写疑虑"]))
  const released=await f.load(name);assert.equal(released.journal.find(x=>x.type==="writer-released").detail.authorizedEffects[0].verb,"releaseWriter")
  ok(await f.raw(["release-writer",...args(name),"--key",wave.dispatchKey,"--revoke","--reason","需再次核实"]))
  assert.equal((await f.load(name)).journal.findLast(x=>x.type==="writer-release-revoked").detail.authorizedEffects[0].verb,"revokeWriterRelease")
})

for(const reverse of [false,true])test("一包恢复与旁包刷新可交换确认且保留各自完整效果："+(reverse?"反序":"正序"),async t=>{
  const f=await fixture(t),name="mixed-cards",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const waves=(await push(f,name)).waves
  const a=waves.find(w=>w.package==="a"),b=waves.find(w=>w.package==="b");await writeFile(path.join(f.root,"a.md"),"a1");ok(await submit(f,name,a,["a.md"]));ok(await f.raw(["deliver",...args(name),"--key",b.dispatchKey,"--outcome","blocked","--summary","需明确重试"]))
  const pending=await push(f,name);if(pending.waves?.length){assert.equal(pending.waves[0].role,"challenger");await review(f,name,pending.waves[0].dispatchKey);await push(f,name)}
  const status=await f.raw(["run",...args(name)]),ref=status.blockedPackages.find(x=>x.package==="b")
  const revised=plan.map(p=>p.id==="b"?{...p,done:["修订 b"]}:p)
  const recovery=ok(await f.raw(["plan",...args(name),"--resolve-blocked",js({package:"b",action:"retry",reason:"核对新义务"}),"--blocked-ref",ref.ref,"--packages",js(revised)]))
  await writeFile(path.join(f.root,"a.md"),"a2")
  const refresh=ok(await f.raw(["refresh-artifacts",...args(name),"--package","a","--reason","确认旁包新字节"]))
  assert.notEqual(recovery.decisionId,refresh.decisionId);assert.equal(refresh.pendingDecisions.length,2)
  for(const card of reverse?[refresh,recovery]:[recovery,refresh])await answer(f,name,card)
  const state=await f.load(name),proj=stageProjection(state);assert.equal(state.packages.find(x=>x.id==="b").done[0],"修订 b");assert.equal(proj.blocked.has("b"),false)
  assert.equal(proj.material.get("a").report.origin,"user-authorized-lead-refresh");assert.equal(state.journal.filter(e=>e.type==="blocked-resolved").length,1)
})

test("同一前版的两张候选不能并立许诺；取消不改变基线",async t=>{
  const f=await fixture(t),name="same-slot",{owner}=await soloConverged(f,name),base=await f.load(name);
  await writeFile(path.join(f.root,"a.md"),"two");const card=ok(await f.raw(["refresh-artifacts",...args(name),"--reason","第一次候选"]))
  const repeated=ok(await f.raw(["refresh-artifacts",...args(name),"--reason","第一次候选"]));assert.equal(repeated.decisionId,card.decisionId)
  const duplicate=await f.raw(["refresh-artifacts",...args(name),"--reason","不同候选"]);assert.equal(duplicate.code,"DECISION_PENDING");await answer(f,name,card,2)
  assert.deepEqual((await f.load(name)).artifacts.items,base.artifacts.items)
})


test("撤下层封条会沿实际走边和报告依据失效；上层原字节及报告版均未变化",async t=>{
  const stages=["research","design"],workflow={stages:stages.map(id=>({id,label:id,outputs:[id],teamScene:id})),edges:[{from:"research",to:"design",outcome:"pass"}],terminalStages:["design"],gates:[{stage:"research",gateId:"research-approval",requirement:"required",artifactKind:"research"},{stage:"design",gateId:"design-approval",requirement:"required",artifactKind:"design"}]}
  const f=await fixture(t,{workflow,policy:{...FIX_POLICY,scenes:{research:{core:false},design:{core:false}}}}),name="lower-seal"
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],successors:[{from:"research",to:"design",outcome:"pass",writable:["design.md:design"]}]}
  ok(await f.raw(["open","--name",name,"--objective","两阶段明确工作","--raw-requirement","合成需求","--expert-review","skip","--access",js(access)]))
  let p=await push(f,name,["--fixture-plan","research.md:research"]);await writeFile(path.join(f.root,"research.md"),"research");ok(await submit(f,name,p.waves[0],["research.md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);const lowerCard=(await push(f,name)).card
  const lower=await answer(f,name,lowerCard);const upper=await push(f,name);assert.equal(upper.stage,"design");await writeFile(path.join(f.root,"design.md"),"design");ok(await submit(f,name,upper.waves[0],["design.md"],[{name:"X",result:"pass"}]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);const upperCard=(await push(f,name)).card
  const before=await f.load(name),initial=stageProjection(before);assert.ok(initial.checks.some(r=>r.check==="X"));assert.ok(upperCard.sealClaims.requires.some(r=>r.type==="transition"))
  const revoke=ok(await f.raw(["intent",...args(name),"--access",js({...access,revokeSeals:[lower.sealId]})]));await answer(f,name,revoke)
  const after=await f.load(name),current=stageProjection(after);assert.ok(current.inputs.some(ref=>!current.evidence.valid(ref)));assert.ok(!current.checks.some(r=>r.check==="X"));assert.equal(current.material.get(null).report.reportId,initial.material.get(null).report.reportId);assert.equal(await readFile(path.join(f.root,"design.md"),"utf8"),"design")
  assert.equal((await f.raw(["gate",...args(name)])).preHumanReady,false);assert.equal((await f.raw(["decide",...args(name),"--choice","1","--decision-id",upperCard.decisionId])).ok,false)
})

for(const afterRename of [false,true])test("恢复卡日志替换中断："+(afterRename?"整批已生效":"零生效"),async t=>{
  const f=await fixture(t),name="recovery-cut",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","合成受阻"]))
  const refs=(await f.raw(["run",...args(name)])).blockedPackages,ref=refs.find(x=>x.package==="a"),revised=plan.map(x=>x.id==="a"?{...x,done:["修改 a"]}:x)
  const card=ok(await f.raw(["plan",...args(name),"--resolve-blocked",js({package:"a",action:"retry",reason:"实际新方向"}),"--blocked-ref",ref.ref,"--packages",js(revised)])),task=await f.load(name)
  const rename=fsPromises.rename;let hit=false
  fsPromises.rename=async(from,to)=>{if(!hit&&to===path.join(task.root,"journal.jsonl")){hit=true;if(afterRename)await rename(from,to);throw Object.assign(Error("合成恢复中断"),{code:"EIO"})}return rename(from,to)};syncBuiltinESMExports()
  try{assert.equal((await f.raw(["decide",...args(name),"--choice","1","--decision-id",card.decisionId])).ok,false)}finally{fsPromises.rename=rename;syncBuiltinESMExports()}
  assert.equal(hit,true);const cold=await f.load(name);assert.equal(stageProjection(cold).blocked.has("a"),!afterRename);assert.equal(stageProjection(cold).blocked.has("b"),true);assert.equal(cold.packages.find(x=>x.id==="a").done[0],afterRename?"修改 a":"交付 a")
  const replay=await answer(f,name,card);assert.equal(Boolean(replay.replay),afterRename);const final=await f.load(name),resolution=final.journal.find(e=>e.type==="blocked-resolved")
  assert.equal(final.journal.filter(e=>e.type==="blocked-resolved").length,1);assert.ok(final.journal.some(e=>e.type==="package-resources-committed"&&e.commit.id===resolution.commit.id));assert.ok(final.journal.some(e=>e.type==="decided"&&e.commit.id===resolution.commit.id))
})


test("包级换模回滚只登记该包资源，冷读生效并可按原模型续派",async t=>{
  const f=await fixture(t),name="rollback-resource",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));let p=await push(f,name)
  for(const w of p.waves){ok(await f.raw(["agent-map",...args(name),"--key",w.dispatchKey,"--agent","fixture-"+w.package]));await writeFile(path.join(f.root,w.package+".md"),w.package);ok(await submit(f,name,w,[w.package+".md"]))}
  p=await push(f,name);ok(await f.raw(["review",...args(name),"--key",p.waves[0].dispatchKey,"--summary","仅 a 返工","--recommendation","rework","--findings",js([{severity:"risk",statement:"a 尚需修订",disposition:"must-fix",scope:{kind:"packages",ids:["a"]}}])]))
  const base=await f.load(name),oldModel=base.packages[0].model;const changed=plan.map(x=>x.id==="a"?{...x,model:{provider:"fixture-other",modelName:"other"}}:x)
  ok(await f.call(["plan",...args(name),"--packages",js(changed)]));const fresh=(await push(f,name)).card;assert.equal(fresh.requiresFreshSession.package,"a");await answer(f,name,fresh,3)
  const cold=await f.load(name),rollback=cold.journal.find(e=>e.type==="package-resources-committed"&&e.detail.decisionId===fresh.decisionId)
  assert.deepEqual(rollback.detail.delta.changes.map(x=>x.id),["a"]);assert.deepEqual(cold.packages[0].model,oldModel);assert.deepEqual(cold.packages[1],base.packages[1]);assert.ok(cold.journal.some(e=>e.type==="decided"&&e.commit.id===rollback.commit.id));await rm(path.join(cold.root,"packages.json"));assert.deepEqual((await f.load(name)).packages,cold.packages)
  p=await push(f,name);assert.equal(p.waves.length,1);assert.deepEqual(p.waves[0].modelRef,oldModel)
})

test("已登记文件的恢复不能与在途写者并行，归档不会把未验收标为成功",async t=>{
  const f=await fixture(t),name="restore-live";await open(f,name);let p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"]));p=await push(f,name)
  ok(await f.raw(["review",...args(name),"--key",p.waves[0].dispatchKey,"--summary","需修订","--recommendation","rework","--findings",js([{severity:"risk",statement:"需修订",disposition:"must-fix",scope:{kind:"all-covered"}}])]))
  p=await push(f,name);assert.equal(p.waves[0].role,"owner");await writeFile(path.join(f.root,"a.md"),"成员实际新字节");const base=await f.load(name)
  assert.equal((await f.raw(["restore","--confirm",...args(name),"--path","a.md"])).code,"WRITER_SAFETY_UNKNOWN");assert.equal(await readFile(path.join(f.root,"a.md"),"utf8"),"成员实际新字节");assert.equal((await f.load(name)).journal.length,base.journal.length)
  const preview=await f.raw(["archive",...args(name)]);assert.equal(preview.form,"partial");assert.equal((await f.raw(["archive",...args(name),"--confirm"])).code,"WRITER_SAFETY_UNKNOWN")
})


test("后继阶段的包集合不撤销已合法调整的前阶段精确义务；新增真实全局义务才失效",()=>{
  const base={intent:{acceptance:[],constraints:[],waivers:[]},packages:[{id:"a",done:["Y"]}]},later={...base,packages:[]}
  const change={type:"check-scope-changed",seq:3,detail:{field:"packages[a].done",obligation:"X",failureRef:{stageEntrySeq:1,check:"X"},before:["X","Y"],after:["Y"]}},view={journal:[{type:"task-opened",seq:1},{type:"intent-authorized",seq:2,detail:{snapshot:base}},change,{type:"stage-advanced",seq:4,detail:{activation:{snapshot:later}}},{type:"intent-authorized",seq:5,detail:{snapshot:later}}]}
  assert.deepEqual(activeScopeChanges(view),[change]);view.journal.push({type:"intent-authorized",seq:6,detail:{snapshot:{...later,intent:{...later.intent,acceptance:["X"]}}}});assert.deepEqual(activeScopeChanges(view),[])
})


for(const reverse of [false,true])test("普通包资源变更分别冻结完整新值，答复顺序不改变业务结果："+(reverse?"反序":"正序"),async t=>{
  const f=await fixture(t),name="plan-resource",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const first=await push(f,name)
  for(const w of first.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","待合同 clarification"]))
  const cards=[];for(const id of ["a","b"]){const proposal=plan.map(p=>p.id===id?{...p,done:["新义务 "+id]}:p),card=ok(await f.raw(["plan",...args(name),"--packages",js(proposal)]));assert.equal(card.kind,"package-edit");cards.push(card)}
  const before=await f.load(name);assert.deepEqual(before.packages.map(p=>p.done[0]),["交付 a","交付 b"])
  for(const card of reverse?[...cards].reverse():cards)await answer(f,name,card)
  const after=await f.load(name);assert.deepEqual(after.packages.map(p=>p.done[0]),["新义务 a","新义务 b"]);assert.equal(stageProjection(after).blocked.size,2)
  const events=after.journal.filter(e=>e.type==="package-resources-committed"&&!e.detail.proposedOnly);assert.equal(events.length,2);assert.ok(events.every(e=>e.detail.delta.changes.length===1&&!e.detail.delta.topology))
})

test("DAG 上游同字节刷新后先补实际下游，再派独审；旁包材料版不变",async t=>{
  const f=await fixture(t),name="dag-refresh",plan=packages("a","b","c");plan[1].dependsOn=["a"];await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));let p=await push(f,name)
  for(let i=0;i<8&&p.stop!=="awaiting-user";i++){
    for(const w of p.waves){if(w.role==="owner"){await writeFile(path.join(f.root,w.package+".md"),w.package);ok(await submit(f,name,w,[w.package+".md"]))}else await review(f,name,w.dispatchKey)}p=await push(f,name)
  }
  assert.equal(p.card.kind,"human-gate");const before=stageProjection(await f.load(name)),c=before.material.get("c").report
  const refresh=ok(await f.raw(["refresh-artifacts",...args(name),"--package","a","--reason","实际合法同字节发布新版"]));await answer(f,name,refresh)
  const stale=stageProjection(await f.load(name));assert.ok(stale.invalidMaterials.has("b"));assert.ok(stale.validMaterials.has("c"));p=await push(f,name)
  assert.equal(p.waves.length,1,js(p));assert.equal(p.waves[0].package,"b");assert.equal(p.waves[0].role,"owner");ok(await submit(f,name,p.waves[0],["b.md"]))
  p=await push(f,name);assert.equal(p.waves[0].role,"challenger");await review(f,name,p.waves[0].dispatchKey);p=await push(f,name);assert.equal(p.card.kind,"human-gate")
  const current=stageProjection(await f.load(name));assert.equal(current.material.get("c").report.reportId,c.reportId);assert.equal(current.invalidMaterials.size,0);await answer(f,name,p.card);assert.equal((await push(f,name)).stop,"completed")
})

test("无快照也无候选时可指名原验收请求原范围重新取证，取消不消费原门",async t=>{
  const f=await fixture(t),name="retake",{owner,card}=await soloConverged(f,name),base=await f.load(name),file=base.artifacts.items[0]
  await rm(path.join(base.root,file.snapshotRef));await rm(path.join(f.root,file.path))
  const cmd=["refresh-artifacts",...args(name),"--retake",card.decisionId,"--reason","当前没有可恢复或可读取材料，原范围重新取证"]

  const first=ok(await f.raw(cmd));await answer(f,name,first,2);const pending=await f.raw(["run",...args(name)]);assert.ok((pending.pendingDecisions??[pending]).some(c=>c.decisionId===card.decisionId))
  const next=ok(await f.raw(cmd));await answer(f,name,next);const state=await f.load(name),e=state.journal.find(e=>e.type==="artifact-retake-requested");assert.ok(e);assert.ok(state.journal.some(x=>x.type==="decided"&&x.detail.decisionId===card.decisionId&&x.detail.choice==="superseded"&&x.commit.id===e.commit.id));assert.equal(state.journal.filter(x=>x.type==="seal-issued").length,0)
  const p=await push(f,name);assert.equal(p.waves.length,1,js(p));assert.equal(p.waves[0].role,"owner");assert.notEqual(p.waves[0].dispatchKey,owner.dispatchKey)
  await writeFile(path.join(f.root,"a.md"),"重新生成");ok(await submit(f,name,p.waves[0],["a.md"]));const q=await push(f,name);await review(f,name,q.waves[0].dispatchKey);const end=(await push(f,name)).card;await answer(f,name,end);assert.equal((await push(f,name)).stop,"completed")
})

test("匿名阶段评审只认权威包投影，滞后或损坏计划视图不改变收单范围",async t=>{
  const f=await fixture(t),name="stale-plan-view";await open(f,name);const p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"material");ok(await submit(f,name,p.waves[0],["a.md"]));const q=await push(f,name),state=await f.load(name)
  await writeFile(path.join(state.root,"packages.json"),js({items:packages("old")}));ok(await f.raw(["review",...args(name),"--key",q.waves[0].dispatchKey,"--summary","真实匿名评审","--recommendation","rework","--findings",js([{severity:"risk",statement:"需修订",disposition:"must-fix",scope:{kind:"all-covered"}}])]))
  assert.equal((await f.load(name)).packages,null);const next=await push(f,name);assert.equal(next.waves[0].role,"owner")
})


test("后继首次权限随后按 Human 重新确认的阶段项增删，保持无关键身份和消费",async t=>{
  const ids=["research","design"],workflow={stages:ids.map(id=>({id,label:id,outputs:[id],teamScene:id})),edges:[{from:"research",to:"design",outcome:"pass"}],terminalStages:["design"],gates:[]}
  const f=await fixture(t,{workflow,policy:{...FIX_POLICY,scenes:{research:{core:false},design:{core:false}}}}),name="successor-permissions"
  const successor={from:"research",to:"design",outcome:"pass",writable:["design.md:design"],access:{presets:[{name:"stage-work"}],items:[]}}
  const spec={presets:[{name:"stage-work"},{name:"stage-progress"}],successors:[successor]}
  ok(await f.raw(["open","--name",name,"--objective","两阶段任务","--raw-requirement","真实合成需求","--expert-review","skip","--access",js(spec)]));let p=await push(f,name,["--fixture-plan","research.md:research"]);await writeFile(path.join(f.root,"research.md"),"research");ok(await submit(f,name,p.waves[0],["research.md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);p=await push(f,name);assert.equal(p.stage,"design");await writeFile(path.join(f.root,"design.md"),"design");ok(await submit(f,name,p.waves[0],["design.md"]))
  const initial=await f.load(name),keys0=projectKeys(authorityView(initial)),entry=initial.journal.findLast(e=>e.type==="stage-advanced").seq,keep=keys0.find(k=>k.state==="active"&&k.item.verb==="retire"&&k.item.resource.life.startsWith(String(entry))),remove=keys0.find(k=>k.state==="active"&&k.item.verb==="dispatch")
  assert.ok(keep&&remove);assert.ok(!keys0.some(k=>k.state==="active"&&k.item.verb==="advance"))
  const update={...spec,exclude:[{holder:"Lead",verb:"dispatch",package:null}],items:[{holder:"Lead",verb:"restore",path:"design.md",kind:"design",uses:1}]}
  const i=ok(await f.raw(["intent",...args(name),"--access",js(update)]));await answer(f,name,i)
  const after=await f.load(name),keys=projectKeys(authorityView(after));assert.equal(keys.find(k=>k.keyId===keep.keyId).state,"active");assert.equal(keys.find(k=>k.keyId===remove.keyId).state,"revoked");const restore=keys.find(k=>k.state==="active"&&k.item.verb==="restore");assert.ok(restore);assert.ok(keys.some(k=>k.state==="active"&&k.item.verb==="advance"))
  const revoke=ok(await f.raw(["intent",...args(name),"--access",js({...update,revoke:[restore.keyId]})]));await answer(f,name,revoke);assert.equal(projectKeys(authorityView(await f.load(name))).find(k=>k.keyId===restore.keyId).state,"revoked")
})

test("签封委派不随新增包自动扩大；实际 Human 仍可签新组合",async t=>{
  const f=await fixture(t),name="delegate-bounds",config=JSON.parse(process.env.TW_DSH_CONFIG),leadId="fixture-lead",reviewer="fixture-reviewer";
  const call=(id,argv)=>withHostInvocation({sessionId:id,parentSession:id===leadId?null:leadId,cwd:f.root},config,()=>tw(argv,{projectRoot:f.root})),lead=argv=>call(leadId,argv),step=async()=>ok(await lead(["dispatch-plan",...args(name)])),respond=async(card,n=1)=>ok(await lead(["decide",...args(name),"--decision-id",card.decisionId,"--choice",String(n)]))
  const sign={holder:"Challenger",verb:"signSeal",gate:"scoped-final-code-review",bindingRef:reviewer,uses:1},access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[sign]};const requested=packages("a")
  ok(await lead(["open","--name",name,"--objective","o","--entry","code-review","--expert-review","skip","--raw-requirement","合成原话","--access",js(access)]));ok(await lead(["plan",...args(name),"--packages",js(requested)]));await respond((await step()).card);let p=await step()
  const fulfill=async wave=>{const id=wave.role==="owner"?"fixture-owner-"+wave.package:reviewer;ok(await lead(["agent-map",...args(name),"--key",wave.dispatchKey,"--agent",id]));if(wave.role==="owner"){await writeFile(path.join(f.root,wave.package+".md"),wave.package);ok(await call(id,["deliver",...args(name),"--key",wave.dispatchKey,"--outcome","delivered","--summary","s","--paths",wave.package+".md"]))}else ok(await call(id,["review",...args(name),"--key",wave.dispatchKey,"--summary","s","--recommendation","accept"]))}
  await fulfill(p.waves[0]);await fulfill((await step()).waves[0]);const h=(await step()).card;assert.equal(h.signers.length,1);const original=h.signers[0].keyId
  const edit=ok(await lead(["plan",...args(name),"--packages",js(packages("a","b"))]));await respond(edit)
  for(let i=0;i<5;i++){p=await step();if(p.card?.kind==="human-gate")break;for(const w of p.waves)await fulfill(w)}
  assert.equal(p.card.kind,"human-gate");assert.equal(p.card.signers.length,0);assert.ok(p.card.sealClaims.material.some(m=>m.package==="b"));const k=projectKeys(authorityView(await f.load(name))).find(k=>k.keyId===original);assert.equal(k.state,"active");assert.ok(k.item.scope.subjects.every(s=>s.package==="a"))
  const denied=await call(reviewer,["decide",...args(name),"--decision-id",p.card.decisionId,"--choice","1","--delegated"]);assert.equal(denied.code,"SEAL_SIGNER_UNRESOLVED");await respond(p.card);assert.equal((await step()).stop,"completed")
})


test("精确撤回条款原文与检查名可以不同；实际关联及独立证据缺一不可",async t=>{
  const f=await fixture(t),name="scope-meaning",obligation="必须核对兼容性报告中的全部字段",other="保留错误报告";await open(f,name,["--replace",js({acceptance:[obligation,other]})]);const p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"],[{name:"format-check",result:"fail"}]));const failed=(await f.raw(["gate",...args(name)])).failures[0].failureRef
  const change={failureRef:failed,field:"intent.acceptance",obligation,before:[obligation,other],after:[other],reason:"明确撤回此条款所要求的 format-check，不撤其他义务"}
  const proposal=["intent",...args(name),"--replace",js({acceptance:[other]})];assert.equal((await f.raw([...proposal,"--check-scope-changes",js([{...change,obligation:"不存在的条款"}])])).code,"CHECK_SCOPE_INVALID")
  const i=ok(await f.raw([...proposal,"--check-scope-changes",js([change])]));assert.equal((await f.raw(["gate",...args(name)])).failures.length,1);await answer(f,name,i)
  const before=await f.load(name),checkpoint=await readFile(path.join(before.root,'journal.jsonl'),'utf8');await writeFile(path.join(f.root,"a.md"),"临时偏离");const withheld=await push(f,name);assert.equal(withheld.stop,"blocked");assert.deepEqual(withheld.waves,[]);assert.equal(await readFile(path.join(before.root,'journal.jsonl'),'utf8'),checkpoint);await writeFile(path.join(f.root,"a.md"),"v1")
  let next=await push(f,name);assert.equal(next.waves[0].role,"owner");assert.deepEqual(next.waves[0].writable,[]);const checks=[{name:"format-check",result:"not-run"}],evidence=[{item:1,conclusion:"not-applicable",basis:"实际撤回的是该格式检查义务；其余错误报告义务继续核对"}]
  ok(await submit(f,name,next.waves[0],[],checks,["--check-scope-evidence",js(evidence)]));assert.equal((await f.raw(["gate",...args(name)])).failures.length,1)
  next=await push(f,name);const missing=await f.raw(["review",...args(name),"--key",next.waves[0].dispatchKey,"--summary","缺精确核对","--recommendation","accept"]);assert.equal(missing.ok,false)
  await review(f,name,next.waves[0].dispatchKey,["--check-scope-evidence",js(evidence)]);const gate=await f.raw(["gate",...args(name)]);assert.equal(gate.failures.length,0);assert.equal(gate.preHumanReady,true)
})

for(const routeFirst of [false,true])test("路线改判与刷新都指名原门时不能同时承诺："+(routeFirst?"路线先":"刷新先"),async t=>{
  const workflow={stages:[{id:"research",label:"研究",outputs:["research"],teamScene:"research",route:{feature:"spec",defaultOutcome:"no-spec",onExplicit:{run:"spec",skip:"no-spec"}}},{id:"design",label:"设计",outputs:["design"],teamScene:"design"},{id:"spec",label:"规范",outputs:["spec"],teamScene:"spec"}],edges:[{from:"research",to:"design",outcome:"no-spec"},{from:"research",to:"spec",outcome:"spec"}],terminalStages:["design","spec"],gates:[{stage:"research",gateId:"research-approval",requirement:"required",artifactKind:"research"}]}
  const f=await fixture(t,{workflow,policy:{...FIX_POLICY,scenes:{research:{core:false},design:{core:false},spec:{core:false}}}}),name="route-conflict"
  ok(await f.raw(["open","--name",name,"--objective","全流程","--raw-requirement","合成需求","--expert-review","skip"]));let p=await push(f,name,["--fixture-plan","a.md:research"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);p=await push(f,name);assert.equal(p.card.kind,"human-gate")
  const route=["route",...args(name),"--route","spec","--decision","run"],refresh=["refresh-artifacts",...args(name),"--reason","按用户方向刷新"]
  const first=ok(await f.raw(routeFirst?route:refresh)),other=await f.raw(routeFirst?refresh:route);assert.equal(other.code,"DECISION_PENDING",js(other));await answer(f,name,first,2)
  const second=ok(await f.raw(routeFirst?refresh:route));assert.notEqual(second.decisionId,first.decisionId);await answer(f,name,second,2);assert.ok((await f.raw(["run",...args(name)])).decisionId===p.card.decisionId)
})


test("明确实授刷新项及材料效果可直行，有限项只消费一次且不造答卡事实",async t=>{
  const f=await fixture(t),name="refresh-keys",access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"refresh",uses:1},{holder:"Lead",verb:"publishVersion",uses:1},{holder:"Lead",verb:"register",path:"a.md",kind:"code-review",effects:["replace"],uses:1}]}
  await open(f,name,["--access",js(access)]);const p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"]));await writeFile(path.join(f.root,"a.md"),"v2")
  const before=await f.load(name),cmd=["refresh-artifacts",...args(name),"--reason","获授本次材料替换"],result=ok(await f.raw(cmd));assert.ok(result.reportId||result.refresh?.reportId,js(result));const after=await f.load(name),ev=after.journal.findLast(e=>e.type==="report-committed")
  assert.equal(ev.detail.source.kind,"permission");assert.equal(ev.detail.authorizedEffects.length,3);assert.equal(after.journal.filter(x=>x.type==="decided").length,before.journal.filter(x=>x.type==="decided").length)
  const used=after.journal.filter(x=>x.type==="key-used"&&x.commit.id===ev.commit.id);assert.equal(used.length,3);assert.ok(used.every(u=>projectKeys(authorityView(after)).find(k=>k.keyId===u.detail.keys[0]).state==="spent"))
  await writeFile(path.join(f.root,"a.md"),"v3");const card=ok(await f.raw(cmd));assert.equal(card.kind,"artifact-refresh");assert.ok(card.facts.authority.missing.length);await answer(f,name,card,2)
})

test("明确授予实际 blocked 报告的解阻项可直行，其他包不解阻",async t=>{
  const f=await fixture(t),name="recover-keys",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","合成受阻"]))
  const a=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a"),access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"recover",package:"a",blockedRef:a.ref,action:"retry",uses:1}]};const i=ok(await f.raw(["intent",...args(name),"--access",js(access)]));await answer(f,name,i)
  const before=await f.load(name),r=ok(await f.raw(["plan",...args(name),"--resolve-blocked",js({package:"a",action:"retry",reason:"完成已授权原范围恢复"}),"--blocked-ref",a.ref]));assert.equal(r.action,"retry");const after=await f.load(name),event=after.journal.findLast(e=>e.type==="blocked-resolved")
  assert.equal(event.detail.source.kind,"permission");assert.equal(after.journal.filter(x=>x.type==="decided").length,before.journal.filter(x=>x.type==="decided").length);assert.equal(stageProjection(after).blocked.has("a"),false);assert.equal(stageProjection(after).blocked.has("b"),true);assert.equal(projectKeys(authorityView(after)).find(k=>k.item.verb==="recover").state,"spent")
})


test("合同钥匙的完整有序数组必须逐值相等，精确匹配按实际有限项消费",async t=>{
  const f=await fixture(t),name="ordered-scope",initial=packages("a","b");initial[0].writable.push("a-extra.md:code-review");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(initial)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","合成受阻"]))
  const view=await f.load(name),before=view.packages[0],after={...before,writable:[...before.writable].reverse()}
  const spec={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"changeContract",field:["package","a"],before,after,uses:1},{holder:"Lead",verb:"changeContract",field:["writable","a"],before:before.writable,after:after.writable,uses:1}]};const c=ok(await f.raw(["intent",...args(name),"--access",js(spec)]));await answer(f,name,c)
  const wrong={...after,writable:[...after.writable,"a-third.md:code-review"]},negative=ok(await f.raw(["plan",...args(name),"--packages",js([wrong,view.packages[1]])]));assert.equal(negative.kind,"package-edit");assert.ok(negative.facts.authority.missing.some(k=>k.verb==="changeContract"&&k.resource.address.at(-2)==="writable"));await answer(f,name,negative,2)
  const ready=await f.load(name),decisions=ready.journal.filter(e=>e.type==="decided").length,result=ok(await f.raw(["plan",...args(name),"--packages",js([after,view.packages[1]])]));assert.equal(result.changed,true);assert.notEqual(result.kind,"package-edit")
  const committed=await f.load(name),e=committed.journal.findLast(x=>x.type==="package-resources-committed"),used=committed.journal.filter(x=>x.type==="key-used"&&x.commit.id===e.commit.id)
  assert.deepEqual(committed.packages[0].writable,after.writable);assert.equal(committed.journal.filter(e=>e.type==="decided").length,decisions);assert.equal(used.length,2);assert.ok(projectKeys(authorityView(committed)).filter(k=>k.item.verb==="changeContract").every(k=>k.state==="spent"));assert.equal(stageProjection(committed).blocked.size,2)
})

for(const verb of ["dispatch","submit"])test("派波欠权的 run/gate/dispatch 计划一致且不造派单："+verb,async t=>{
  const f=await fixture(t),name="wave-authority",spec={presets:[{name:"stage-work"},{name:"stage-progress"}],exclude:[{holder:verb==="dispatch"?"Lead":"Owner",verb,package:null}]}
  await open(f,name,["--access",js(spec)]);const denied=await push(f,name,["--fixture-plan","a.md:code-review"]);assert.equal(denied.stop,"awaiting-user");assert.equal(denied.code,"AUTH_KEY_REQUIRED");assert.equal(denied.waves.length,0);assert.equal(denied.actionPlan.action,"dispatch")
  const before=await f.load(name),run=await f.raw(["run",...args(name)]),gate=await f.raw(["gate",...args(name)]);assert.equal(run.actionPlan,undefined);assert.equal(gate.actionPlan,undefined);assert.deepEqual(run.missingKeys,denied.missingKeys);assert.deepEqual(gate.missingKeys,denied.missingKeys);assert.ok(run.missingKeys.some(k=>k.verb===verb));assert.equal(before.journal.filter(e=>e.type==="dispatched").length,0)
  assert.equal((await f.load(name)).journal.length,before.journal.length);const nextSpec={...spec,exclude:[],items:[]},card=ok(await f.raw(["intent",...args(name),"--access",js(nextSpec)]));await answer(f,name,card);const resumed=await push(f,name);assert.equal(resumed.waves.length,1);assert.equal(resumed.stop,null)
})

for(const terminal of [false,true])test("签封已就绪但缺推进钥匙时不冒进，补权不重签封条："+(terminal?"完成":"走边"),async t=>{
  const workflow=terminal?undefined:{stages:[{id:"research",label:"研究",outputs:["research"],teamScene:"research"},{id:"design",label:"设计",outputs:["design"],teamScene:"design"}],edges:[{from:"research",to:"design",outcome:"pass"}],terminalStages:["design"],gates:[{stage:"research",gateId:"research-approval",requirement:"required",artifactKind:"research"}]}
  const f=await fixture(t,workflow?{workflow,policy:{...FIX_POLICY,scenes:{research:{core:false},design:{core:false}}}}:{}),name="edge-authority",spec={presets:[{name:"stage-work"}],...(terminal?{}:{successors:[{from:"research",to:"design",outcome:"pass",writable:["design.md:design"]}]})}
  let card;if(terminal){card=(await soloConverged(f,name,["--access",js(spec)])).card}else{
    ok(await f.raw(["open","--name",name,"--objective","两阶段","--raw-requirement","合成原话","--expert-review","skip","--access",js(spec)]));let p=await push(f,name,["--fixture-plan","a.md:research"]);await writeFile(path.join(f.root,"a.md"),"a");ok(await submit(f,name,p.waves[0],["a.md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);card=(await push(f,name)).card
  }
  const signed=await answer(f,name,card),before=await f.load(name),gate=ok(await f.raw(["gate",...args(name)])),run=ok(await f.raw(["run",...args(name)])),dispatch=await push(f,name)
  assert.equal(gate.passed,true);assert.equal(gate.preHumanReady,true);assert.equal(gate.seal.sealId,signed.sealId);assert.equal(run.next,undefined);assert.equal(run.receipt.exit.kind,"STOP");assert.equal(dispatch.stop,"awaiting-user");assert.equal(gate.actionPlan,undefined);assert.deepEqual(gate.missingKeys,run.missingKeys);assert.deepEqual(dispatch.missingKeys,run.missingKeys);assert.equal(dispatch.actionPlan.action,terminal?"complete":"advance");assert.equal(dispatch.missingKeys[0].verb,"advance");assert.equal((await f.load(name)).journal.length,before.journal.length)
  const grant={...spec,items:[{holder:"Lead",verb:"advance",outcome:terminal?"complete":"pass",uses:1}]},i=ok(await f.raw(["intent",...args(name),"--access",js(grant)]));await answer(f,name,i);const allowed=await f.raw(["gate",...args(name)]);assert.equal(allowed.passed,true);assert.equal(allowed.seal.sealId,signed.sealId);assert.equal(allowed.authorization.status,"allow")
  const resumed=await push(f,name);if(terminal)assert.equal(resumed.stop,"completed");else assert.equal(resumed.stage,"design");const after=await f.load(name),transition=after.journal.find(e=>e.type===(terminal?"task-completed":"stage-advanced"));assert.ok(transition);assert.ok(after.journal.some(e=>e.type==="key-used"&&e.detail.verb==="advance"&&e.commit.id===transition.commit.id));assert.equal(after.journal.filter(e=>e.type==="seal-issued").length,1)
})


for(const recovery of [false,true])for(const relevant of [false,true])test("两类包卡冻结实际权限增撤；"+(recovery?"恢复":"普通编辑")+"／"+(relevant?"相关变化拒绝":"旁包变化不影响"),async t=>{
  const f=await fixture(t),name="grant-effect-card",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","等待修订范围"]))
  const ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a"),candidate=plan.map(x=>x.id==="a"?{...x,writable:[...x.writable,"a-extra.md:code-review"]}:x)
  const command=["plan",...args(name),"--packages",js(candidate),...(recovery?["--resolve-blocked",js({package:"a",action:"retry",reason:"实际候选范围"}),"--blocked-ref",ref.ref]:[])]
  const card=ok(await f.raw(command));assert.equal(card.kind,recovery?"package-recovery":"package-edit");const preview=card.facts.authority.grantChanges;assert.equal(preview.add.length,2);assert.ok(preview.add.every(x=>x.item.resource.address[0]==="a-extra.md"));assert.equal(preview.revoke.length,0)
  const spec={presets:[{name:"stage-work"},{name:"stage-progress"}],exclude:[{holder:"Owner",verb:"unlist",package:relevant?"a":"b",path:relevant?"a-extra.md":"b.md",kind:"code-review"}]};const i=ok(await f.raw(["intent",...args(name),"--access",js(spec)]));await answer(f,name,i)
  const before=await f.load(name),check=await f.raw(["run",...args(name)]),listed=[...(check.pendingDecisions??[]),...(check.staleDecisions??[])].find(x=>x.decisionId===card.decisionId)
  if(relevant){assert.ok(listed?.blockers.some(b=>b.code==="STALE_GRANT_EFFECTS"),js(check));const denied=await f.raw(["decide",...args(name),"--decision-id",card.decisionId,"--choice","1"]);assert.equal(denied.code,"DECISION_STALE");assert.equal((await f.load(name)).journal.length,before.journal.length);await answer(f,name,card,2);assert.deepEqual((await f.load(name)).packages,before.packages);const replacement=ok(await f.raw(command));assert.equal(replacement.facts.authority.grantChanges.add.length,1);await answer(f,name,replacement)}else{assert.ok(!listed?.blockers.some(b=>b.code==="STALE_GRANT_EFFECTS"));await answer(f,name,card)}
  const committed=await f.load(name),e=committed.journal.findLast(x=>x.type==="package-resources-committed"),actual=committed.journal.filter(x=>x.type==="grant-issued"&&x.commit?.id===e.commit.id).flatMap(x=>x.detail.items)
  assert.ok(committed.packages[0].writable.includes("a-extra.md:code-review"));assert.equal(actual.length,relevant?1:2);assert.ok(actual.every(x=>x.item.resource.address[0]==="a-extra.md"));assert.equal(stageProjection(committed).blocked.has("a"),!recovery);assert.equal(stageProjection(committed).blocked.has("b"),true)
})

test("仅变更共享包顺序的恢复卡取消零效果、确认原子记录顺序及目标解阻",async t=>{
  const f=await fixture(t),name="topology-retry",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","受阻"]))
  const state=await f.load(name),candidate=[...state.packages].reverse(),ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a"),command=["plan",...args(name),"--packages",js(candidate),"--resolve-blocked",js({package:"a",action:"retry",reason:"实际调整顺序后重试"}),"--blocked-ref",ref.ref]
  const cancel=ok(await f.raw(command));assert.equal(cancel.facts.effect.delta.changes.length,0);assert.ok(cancel.facts.effect.delta.topology);assert.deepEqual(cancel.facts.authority.grantChanges.add,[]);await answer(f,name,cancel,2)
  let cold=await f.load(name);assert.deepEqual(cold.packages,state.packages);assert.equal(stageProjection(cold).blocked.size,2)
  const confirm=ok(await f.raw(command));await answer(f,name,confirm);cold=await f.load(name);const e=cold.journal.findLast(x=>x.type==="package-resources-committed"),resolved=cold.journal.findLast(x=>x.type==="blocked-resolved");assert.deepEqual(cold.packages,candidate);assert.equal(e.detail.delta.changes.length,0);assert.ok(e.detail.delta.topology);assert.equal(e.commit.id,resolved.commit.id);assert.ok(cold.journal.some(x=>x.type==="decided"&&x.detail.decisionId===confirm.decisionId&&x.commit.id===e.commit.id))
  assert.equal(stageProjection(cold).blocked.has("a"),false);assert.equal(stageProjection(cold).blocked.has("b"),true);await rm(path.join(cold.root,"packages.json"));const rebuilt=await f.load(name);assert.deepEqual(rebuilt.packages,candidate);assert.equal(stageProjection(rebuilt).blocked.has("b"),true)
})


test("恢复缩限卡冻结被撤销的具体钥匙及父来源；已先撤销一项后原卡失效",async t=>{
  const f=await fixture(t),name="revoke-preview",plan=packages("a","b");plan[0].writable.push("a-extra.md:code-review");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","待缩限重试"]))
  const ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a"),candidate=plan.map(x=>x.id==="a"?{...x,writable:["a.md:code-review"]}:x),cmd=["plan",...args(name),"--packages",js(candidate),"--resolve-blocked",js({package:"a",action:"retry",reason:"缩限后重试"}),"--blocked-ref",ref.ref]
  const card=ok(await f.raw(cmd)),preview=card.facts.authority.grantChanges;assert.equal(preview.remove.length,2);assert.equal(preview.revoke.length,2);assert.ok(preview.revoke.every(k=>k.batchId&&k.keyId&&k.item.resource.address[0]==="a-extra.md"))
  const [first,second]=preview.revoke,access={presets:[{name:"stage-work"},{name:"stage-progress"}],revoke:[first.keyId]},grant=ok(await f.raw(["intent",...args(name),"--access",js(access)]));await answer(f,name,grant)
  const state=await f.load(name),denied=await f.raw(["decide",...args(name),"--decision-id",card.decisionId,"--choice","1"]);assert.equal(denied.code,"DECISION_STALE");assert.equal((await f.load(name)).journal.length,state.journal.length);await answer(f,name,card,2)
  const replacement=ok(await f.raw(cmd));assert.equal(replacement.facts.authority.grantChanges.revoke.length,1);assert.equal(replacement.facts.authority.grantChanges.revoke[0].keyId,second.keyId);await answer(f,name,replacement)
  const cold=await f.load(name),effect=cold.journal.findLast(e=>e.type==="package-resources-committed");assert.deepEqual(cold.packages[0].writable,["a.md:code-review"]);assert.ok(cold.journal.some(e=>e.type==="key-revoked"&&e.detail.keyId===second.keyId&&e.commit.id===effect.commit.id));assert.equal(cold.journal.filter(e=>e.type==="key-revoked"&&e.detail.keyId===first.keyId).length,1)
})

test("直接人授包含新增权限的完整实际效果才免卡；不能只认领写界变化",async t=>{
  const f=await fixture(t),name="direct-grant-effects",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","等待授权"]))
  const candidate=plan.map(x=>x.id==="a"?{...x,writable:[...x.writable,"a-extra.md:code-review"]}:x),command=["plan",...args(name),"--packages",js(candidate)],old=await f.load(name),after={...old.packages[0],writable:candidate[0].writable},claim={changes:[{id:"a",after}],topology:null,scopeChanges:[]}
  const incomplete={quote:"同意改包范围",fields:{packageEdit:claim}},card=ok(await f.raw([...command,"--user-direction",js(incomplete)]));assert.equal(card.kind,"package-edit");assert.equal(card.facts.authority.grantChanges.add.length,2);await answer(f,name,card,2)
  const full={quote:"明确同意扩大写界及所示两项实际权限",fields:{packageEdit:{...claim,grantChanges:card.facts.authority.grantChanges}}},before=await f.load(name),result=ok(await f.raw([...command,"--user-direction",js(full)]));assert.equal(result.changed,true);assert.notEqual(result.kind,"package-edit");const committed=await f.load(name);assert.equal(committed.journal.filter(e=>e.type==="decided").length,before.journal.filter(e=>e.type==="decided").length);assert.equal(committed.journal.findLast(e=>e.type==="package-resources-committed").detail.source.kind,"caller-reported")
})


test("同一文件的不同恢复值界分别授予和消费，同值界冲突拒绝",async t=>{
  const f=await fixture(t),name="version-keys",file="a.md";await open(f,name);const wave=(await push(f,name,["--fixture-plan",file+":code-review"])).waves[0],sources=[]
  for(const value of ["第一版","第二版","第三版"]){await writeFile(path.join(f.root,file),value);const r=ok(await submit(f,name,wave,[file]));sources.push(r.reportId+"@"+r.ver)}
  const base={holder:"Lead",verb:"restore",path:file,kind:"code-review",uses:1},current={...base,mode:"current"},history={...base,mode:"history",source:sources[0]},access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[current,history]},intent=spec=>f.raw(["intent",...args(name),"--access",js(spec)]),journal=()=>f.load(name).then(v=>v.journal)
  const before=await journal(),conflict=await intent({...access,items:[...access.items,{...history,uses:2}]});assert.equal(conflict.code,"AUTH_ITEM_INVALID");assert.ok((await journal()).slice(before.length).every(e=>e.type==="intent-prepared"),"非法候选不授予或消费任何钥匙")
  const card=ok(await intent({...access,items:[...access.items,history]}));await answer(f,name,card);const keys=()=>f.load(name).then(v=>projectKeys(authorityView(v)).filter(k=>k.item.verb==="restore")),initial=await keys();assert.equal(initial.length,2);assert.equal(new Set(initial.map(k=>k.keyId)).size,2)
  const restore=["restore","--confirm",...args(name),"--path",file];await writeFile(path.join(f.root,file),"待恢复");const original=await journal(),denied=await f.raw([...restore,"--source",sources[1]]);assert.equal(denied.code,"AUTH_KEY_REQUIRED");assert.deepEqual(await journal(),original);assert.equal(await readFile(path.join(f.root,file),"utf8"),"待恢复")
  ok(await f.raw([...restore,"--source",sources[0]]));assert.equal(await readFile(path.join(f.root,file),"utf8"),"第一版");assert.equal((await keys()).find(k=>k.item.scope.mode==="history").state,"spent");assert.equal((await keys()).find(k=>k.item.scope.mode==="current").state,"active")
  ok(await f.raw(restore));assert.equal(await readFile(path.join(f.root,file),"utf8"),"第三版");assert.ok((await keys()).every(k=>k.state==="spent"));const after=await f.load(name);assert.equal(after.journal.filter(e=>e.type==="artifact-restored").length,2);const baseline=stageProjection(after).material.get(null).report;assert.equal(baseline.reportId+"@"+baseline.ver,sources[2]);assert.equal((await f.raw([...restore,"--source",sources[0]])).code,"AUTH_KEY_REQUIRED")
})


// 真实原生文件系统：POSIX 的反斜杠不是目录分隔符，冒号不是盘符语法。
test("原生文件名从准备、授权到收单和当前恢复始终使用同一地址",async t=>{
  const f=await fixture(t),name="native-files",files=path.sep==="\\"?["docs/a.md","literal.md","other.md"]:["docs/a.md","docs\\a.md","C:relative.md"],plan=packages("a","b","c").map((p,i)=>({...p,writable:[(i===0?"docs/":files[i])+":code-review"]}));await open(f,name)
  ok(await f.raw(["plan",...args(name),"--packages",js(plan)]));const prepared=ok(await f.raw(["dispatch-plan",...args(name)]));assert.equal(prepared.stop,"awaiting-user");await answer(f,name,prepared.card);const {waves}=await push(f,name);assert.equal(waves.length,3);await mkdir(path.join(f.root,"docs"),{recursive:true})
  for(const [i,id] of ["a","b","c"].entries()){const file=files[i];await writeFile(path.join(f.root,file),id);ok(await submit(f,name,waves.find(w=>w.package===id),[file]))}
  const loaded=await f.load(name);assert.deepEqual(loaded.artifacts.items.map(x=>x.path).sort(),[...files].sort());const rows=projectKeys(authorityView(loaded)).filter(k=>k.item.verb==="register"&&k.item.resource.address[2]==="b");assert.ok(rows.some(k=>k.item.resource.address[0]===files[1]));
  const spec={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"restore",path:files[1],kind:"code-review",mode:"current",uses:1}]};const card=ok(await f.raw(["intent",...args(name),"--access",js(spec)]));await answer(f,name,card);await writeFile(path.join(f.root,files[1]),"偏离");ok(await f.raw(["restore","--confirm",...args(name),"--path",files[1]]));assert.equal(await readFile(path.join(f.root,files[0]),"utf8"),"a");assert.equal(await readFile(path.join(f.root,files[1]),"utf8"),"b");assert.equal(await readFile(path.join(f.root,files[2]),"utf8"),"c")
})

test("缺省 dependsOn 与空数组同值，单卡恢复取消及独立刷新后可重签和冷重放",async t=>{
  const f=await fixture(t),name="default-deps",plan=packages("a","b").map(({dependsOn,...p})=>p);await open(f,name);ok(await f.raw(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name),a=p.waves.find(w=>w.package==="a"),b=p.waves.find(w=>w.package==="b");await writeFile(path.join(f.root,"b.md"),"乙旧版");ok(await submit(f,name,b,["b.md"]));ok(await f.raw(["deliver",...args(name),"--key",a.dispatchKey,"--outcome","blocked","--summary","等待具体要求"]));const before=await f.load(name),ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a").ref,next=plan.map(p=>p.id==="a"?{...p,done:["新验收"]}:p),command=["plan",...args(name),"--packages",js(next),"--resolve-blocked",js({package:"a",action:"retry",reason:"实际新要求"}),"--blocked-ref",ref];assert.ok(before.packages.every(p=>Array.isArray(p.dependsOn)&&!p.dependsOn.length));const recovery=ok(await f.raw(command));assert.equal(recovery.kind,"package-recovery");assert.equal(recovery.facts.effect.delta.changes.length,1);assert.equal(recovery.facts.effect.delta.changes[0].id,"a");assert.deepEqual(recovery.facts.effect.delta.changes[0].before.dependsOn,[])
  await writeFile(path.join(f.root,"b.md"),"乙新版");const refresh=ok(await f.raw(["refresh-artifacts",...args(name),"--package","b","--reason","实际新版"]));await answer(f,name,recovery,2);await answer(f,name,refresh);const current=await f.load(name);assert.deepEqual(current.packages,before.packages);assert.equal((await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a").ref,ref)
  const replacement=ok(await f.raw(command));assert.notEqual(replacement.decisionId,recovery.decisionId);await answer(f,name,replacement);await rm(path.join(current.root,"packages.json"),{force:true});const cold=await f.load(name);assert.deepEqual(cold.packages[0].done,["新验收"]);assert.deepEqual(cold.packages[0].dependsOn,[]);assert.deepEqual(cold.packages[1],before.packages[1]);assert.equal(stageProjection(cold).blocked.has("a"),false);assert.equal(stageProjection(cold).material.get("b").report.origin,"user-authorized-lead-refresh")
})


test("已修复并复评的检查随原材料暂时失效；恢复同版不造发布或新轮次",async t=>{
  const f=await fixture(t),name="repaired-material",file="a.md",access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"restore",path:file,kind:"code-review",mode:"current",uses:1}]};await open(f,name,["--access",js(access)]);let p=await push(f,name,["--fixture-plan",file+":code-review"]);await writeFile(path.join(f.root,file),"v1");ok(await submit(f,name,p.waves[0],[file],[{name:"lint",result:"fail"}]));p=await push(f,name);assert.equal(p.waves[0].kind,"respond");await writeFile(path.join(f.root,file),"v2");ok(await submit(f,name,p.waves[0],[file],[{name:"lint",result:"pass"}]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey)
  const base=await f.load(name),checkpoint=await readFile(path.join(base.root,"journal.jsonl"),"utf8"),before=stageProjection(base);assert.equal(before.failures.length,0);assert.equal((await f.raw(["gate",...args(name)])).preHumanReady,true)
  await writeFile(path.join(f.root,file),"暂偏离");const gated=ok(await f.raw(["gate",...args(name)]));assert.equal(gated.passed,false);assert.equal(gated.failures.length,1);assert.ok(gated.blockers.some(b=>/复验直接依据不可用/.test(b.requirement)));const run=ok(await f.raw(["run",...args(name)]));assert.equal(run.status,"blocked");for(let i=0;i<2;i++){const stop=await push(f,name);assert.equal(stop.stop,"blocked");assert.deepEqual(stop.waves,[])}assert.equal(await readFile(path.join(base.root,"journal.jsonl"),"utf8"),checkpoint)
  ok(await f.raw(["restore","--confirm",...args(name),"--path",file]));const after=await f.load(name);assert.deepEqual(after.artifacts.items,base.artifacts.items);assert.equal(after.reports.length,base.reports.length);assert.equal(after.journal.filter(e=>e.type==="dispatched").length,base.journal.filter(e=>e.type==="dispatched").length);assert.equal((await f.raw(["gate",...args(name)])).failures.length,0);assert.equal((await f.raw(["gate",...args(name)])).preHumanReady,true);const next=await push(f,name);assert.equal(next.stop,"awaiting-user");assert.equal(next.card.kind,"human-gate");assert.equal(next.waves.length,0)
})

test("一包纯复验依赖暂不可核验不阻止旁包的独立复验",async t=>{
  const f=await fixture(t),name="separate-rechecks";await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(packages("a","b"))]));let p=await push(f,name);for(const w of p.waves){await writeFile(path.join(f.root,w.package+".md"),"v1");ok(await submit(f,name,w,[w.package+".md"],[{name:w.package==="a"?"X":"Y",result:"fail"}]))}
  p=await push(f,name);const findings=[{severity:"risk",statement:"甲独立修复",disposition:"must-fix",scope:{kind:"packages",ids:["a"]},failure:1},{severity:"risk",statement:"乙独立修复",disposition:"must-fix",scope:{kind:"packages",ids:["b"]},failure:2}];ok(await f.raw(["review",...args(name),"--key",p.waves[0].dispatchKey,"--recommendation","rework","--summary","明确分别修复","--findings",js(findings)]));p=await push(f,name);assert.equal(p.waves.length,2);for(const w of p.waves){await writeFile(path.join(f.root,w.package+".md"),"v2");ok(await submit(f,name,w,[w.package+".md"]))}
  const base=await f.load(name);await writeFile(path.join(f.root,"a.md"),"暂偏离");p=await push(f,name);assert.equal(p.waves.length,1);assert.equal(p.waves[0].package,"b");assert.deepEqual(p.waves[0].writable,[]);assert.equal(ok(await submit(f,name,p.waves[0],[],[{name:"Y",result:"pass"}])).effect,"recordRecheck");assert.equal((await push(f,name)).stop,"blocked");const gated=await f.raw(["gate",...args(name)]);assert.deepEqual(gated.failures.map(x=>x.name),["X"])
  await writeFile(path.join(f.root,"a.md"),"v2");p=await push(f,name);assert.equal(p.waves.length,1);assert.equal(p.waves[0].package,"a");assert.deepEqual(p.waves[0].writable,[]);assert.equal(ok(await submit(f,name,p.waves[0],[],[{name:"X",result:"pass"}])).effect,"recordRecheck");const after=await f.load(name);assert.deepEqual(after.artifacts.items,base.artifacts.items);assert.equal((await f.raw(["gate",...args(name)])).failures.length,0);assert.equal((await push(f,name)).waves[0].role,"challenger")
})

test("刷新候选非法入参零写；在途限制从准备、查询到原卡确认同源且可恢复",async t=>{
  const f=await fixture(t),name="refresh-inflight",file="a.md",prep=["refresh-artifacts",...args(name),"--reason","实际候选"],scope="docs/";await open(f,name);const wave=(await push(f,name,["--fixture-plan",file+":code-review","--fixture-plan",scope+":code-review"])).waves[0];await writeFile(path.join(f.root,file),"v1");ok(await submit(f,name,wave,[file]));const p=await push(f,name),reviewer=p.waves[0];assert.equal(reviewer.role,"challenger");const before=await f.load(name),journal=()=>readFile(path.join(before.root,"journal.jsonl"),"utf8"),checkpoint=await journal()
  for(const [value,rule] of [["{","json-syntax"],["null","json-shape"],["[1]","json-shape"],[js([file,file]),"refresh-paths"],[js(["docs/missing.md"]),"refresh-file"]]){const denied=await f.raw([...prep,"--paths-json",value]);assert.equal(denied.code,"USAGE",js(denied));assert.ok(denied.issues.some(i=>i.flag==="--paths-json"&&i.rule===rule),js(denied));assert.ok(denied.fix);assert.equal(await journal(),checkpoint)}
  const card=ok(await f.raw(prep)),blocker=card.blockers.find(b=>b.code==="REVIEW_INFLIGHT");assert.ok(blocker);assert.deepEqual(blocker.dispatchKeys,[reviewer.dispatchKey]);assert.equal(card.readiness,"暂不能确认");const issued=await journal();assert.equal((await f.raw(prep)).decisionId,card.decisionId);const state=ok(await f.raw(["run",...args(name)])),found=state.pendingDecisions.find(c=>c.decisionId===card.decisionId);assert.deepEqual(found.blockers.find(b=>b.code==="REVIEW_INFLIGHT"),blocker);const refused=await f.raw(["decide",...args(name),"--decision-id",card.decisionId,"--choice","1"]);assert.equal(refused.code,"USAGE");assert.ok(refused.issues.some(i=>i.rule==="refresh-inflight"));assert.equal(await journal(),issued);assert.deepEqual((await f.load(name)).artifacts.items,before.artifacts.items)
  await review(f,name,reviewer.dispatchKey);const able=ok(await f.raw(["run",...args(name)])).pendingDecisions.find(c=>c.decisionId===card.decisionId);assert.equal(able.readiness,"确认时重验");assert.ok(!able.blockers.some(b=>b.code==="REVIEW_INFLIGHT"));const result=await answer(f,name,card),committed=await f.load(name);assert.equal(committed.artifacts.items[0].reportRef,result.refresh.reportId);assert.notEqual(result.refresh.reportId,before.artifacts.items[0].reportRef);const next=ok(await f.raw(prep));await writeFile(path.join(f.root,file),"更新又变化");const stale=await f.raw(["decide",...args(name),"--decision-id",next.decisionId,"--choice","1"]);assert.equal(stale.code,"DECISION_STALE");assert.deepEqual((await f.load(name)).artifacts.items,committed.artifacts.items);await answer(f,name,next,2)
})


test("活动帮助只导航单资源卡、旧任务只读及现行拒绝恢复",async t=>{
  const f=await fixture(t),help=(...argv)=>tw(["help",...argv],{projectRoot:f.root,userRulesRoot:null});const [intent,decide,lead]=await Promise.all([help("intent"),help("decide"),help("lead","decision")]);for(const result of [intent,decide,lead]){assert.equal(result.ok,true);assert.equal(result.complete,true)}
  const {K1,K6,K9}=lead.navigation;assert.match(K1,/keyseal\/1：2=意图合同；1=刷新、包编辑、包恢复/);assert.match(K6,/单张资源卡.*delta\.changes.*before\/after.*grantChanges/);assert.match(K6,/确认一次原子同批提交.*仅解除绑定目标 blocked/);assert.match(K6,/取消不提交资源.*不消费钥匙.*不解阻/);assert.match(K9,/history-only 旧任务只读.*另名.*重新授权/);assert.match(lead.confirmationFactsHint,/history-only 旧任务只读，不答旧卡/)
  const actualHelp=js([intent.parameters,intent.branchNotes,decide.parameters,decide.branchNotes,lead.navigation,lead.confirmationFactsHint]);assert.doesNotMatch(actualHelp,/recoveryAuthorization|candidatePlan|候选意图确认|历史任务仅沿用|旧任务\s*trim|普通旧卡允许省略|历史语义还可用|template\.version:1/)
  const {renderFailure}=await import("../runtime-v3/help/errors.mjs");for(const [code,command,rule] of [["USAGE","intent","expert-unprotected"],["TASK_HISTORY_ONLY","decide",null]]){const fix=renderFailure({code,command,message:"合成拒绝",...(rule?{issues:[{rule}]}:{})}).fix;assert.match(fix,/只读|仅供查资料/);assert.match(fix,/重新授权/)}
  for(const code of ["USAGE","DECISION_STALE","CANDIDATE_UNCONFIRMED"]){const fix=renderFailure({code,command:"decide",message:"合成拒绝",...(code!=="CANDIDATE_UNCONFIRMED"?{issues:[{rule:"recovery-candidate"}]}:{})}).fix;assert.match(fix,/单张资源卡|一张恢复卡/);assert.doesNotMatch(fix,/候选意图卡|之后才答恢复卡/)}
})


for(const [rule,amend] of [["decide-amend",{objective:42}],["decide-amend",{addConstraint:["合成旧追加键"]}]])test("人工门返工错误只指向现行修订和历史只读："+rule,async t=>{
  const f=await fixture(t),name="amend-recovery",{card}=await soloConverged(f,name),choice=card.choices.find(c=>c.label==="rework");assert.ok(choice,"须使用实际人工门返工选项")
  const task=await f.load(name),journal=()=>readFile(path.join(task.root,"journal.jsonl"),"utf8"),before=await journal(),command=["decide",...args(name),"--decision-id",card.decisionId,"--choice",String(choice.n)]
  const result=await f.raw([...command,"--user-direction",js({quote:"合成用户返工方向",fields:{},amend})]);assert.equal(result.code,"USAGE",js(result));assert.ok(result.issues.some(i=>i.rule===rule),js(result));assert.match(result.fix,/amend\.replace/);assert.match(result.fix,/history-only.*只读/);assert.match(result.fix,/另名.*重新授权/);assert.doesNotMatch(result.message+" "+result.fix,/旧任务仍用|旧语义用.*追加|或旧语义追加/);assert.equal(await journal(),before,"参数拒绝不登记决定")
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
  assert.ok(projectKeys(authorityView(task)).some(k=>k.holder.bindingRef===wide.dispatchKey&&k.state==="active"&&k.item.verb==="unlist"&&k.item.resource.address[0]==="b,c.md"))
  const repeat=ok(await f.raw(blocked));assert.equal(repeat.idempotent,true)
  const rejected=await submit(f,name,wide,["a.md"]);assert.equal(rejected.code,"INTAKE_REJECTED",js(rejected));assert.match(rejected.message,/选择已被替换/)
  assert.equal((await f.load(name)).journal.length,before)
  const narrow=(await push(f,name)).waves[0];assert.deepEqual(narrow.writable,[{path:"a.md",artifactKind:"code-review"}]);assert.match(narrow.prompt,/只读原样保留/)
  const state=await f.load(name),d=state.journal.find(e=>e.type==="dispatched"&&e.detail.key===narrow.dispatchKey);assert.ok(d.detail.ownerSelectionRef);assert.equal(old.detail.ownerSelectionRef,undefined)
  const bKeys=projectKeys(authorityView(state)).filter(k=>k.holder.bindingRef===narrow.dispatchKey&&k.item.resource.address[0]==="b,c.md")
  assert.equal(bKeys.length,1);assert.equal(bKeys[0].item.verb,"register");assert.deepEqual(bKeys[0].item.scope.effect,["keep"])
  await writeFile(path.join(f.root,"a.md"),"修复")
  assert.equal((await submit(f,name,narrow,["a.md"])).code,"AUTH_KEY_REQUIRED")
  const accepted=ok(await f.raw(["deliver",...args(name),"--key",narrow.dispatchKey,"--outcome","delivered","--summary","改 a 保留 b","--path","a.md","--path","b,c.md","--pass-check","结构核对"]));assert.deepEqual(accepted.manifest,files);assert.deepEqual(accepted.kept,["b,c.md"])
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
  ok(await f.raw(["review",...args(name),"--key",expert,"--technical","need-more-evidence","--form","revise","--because","缺实际结构检查凭证","--confidence","high","--next","补跑结构核对"]))
  p=await push(f,name);assert.equal(p.stop,"awaiting-user");assert.equal(p.card.expertWait.technical,"need-more-evidence");assert.deepEqual(p.card.choices.map(c=>c.label),["结束任务"])
  const prep=["refresh-artifacts",...args(name),"--retake",p.card.decisionId,"--reason","用户要求补跑原结构核对","--evidence",js({paths:[],checks:["结构核对"]})],request=ok(await f.raw(prep))
  assert.equal(request.facts.effect.effect,"publishMaterial");assert.deepEqual(request.facts.effect.range,[])
  let s=await f.load(name);assert.equal(s.journal.filter(e=>e.type==="artifact-retake-requested").length,0)
  await answer(f,name,request);p=await push(f,name);assert.equal(p.waves[0].role,"owner");assert.deepEqual(p.waves[0].writable,[])
  const w=p.waves[0];assert.equal((await submit(f,name,w,["a.md"],[{name:"结构核对",result:"not-run"}])).code,"INTAKE_REJECTED")
  ok(await submit(f,name,w,["a.md"],[{name:"结构核对",result:"pass"}]))
  p=await push(f,name);assert.equal(p.waves[0].role,"challenger")
})


test("U1/U2/U5：只读地址槽、实际 plan、字面路径和简式交付同一收单",async t=>{
  const f=await fixture(t),name="ux-literal",files=["none","space comma,colon:part.md","--help","-h"]
  await open(f,name)
  const task=await f.load(name),journal=()=>readFile(path.join(task.root,"journal.jsonl"),"utf8"),before=await journal()
  const state=ok(await f.raw(["status",name]));assert.deepEqual(await f.raw(["run",name]),state);assert.deepEqual(await f.raw(["status",...args(name)]),state)
  assert.equal(state.receipt.exit.kind,"STOP");assert.equal(state.next,undefined);assert.equal(state.actionPlan,undefined);assert.equal((await f.raw(["gate",name])).passed,false)
  for(const argv of [["status"],["status",name,...args(name)],["gate",...args(name),name],["gate",name,"extra"],["status","Bad.Name"],["dispatch-plan",name],["dispatch-plan",...args(name),"--writable","a.md:code-review"],["dispatch-plan",...args(name),"--user-direction","{}"],["plan",...args(name)],["plan",...args(name),"--no-files","--path","none"]])assert.equal((await f.raw(argv)).code,"USAGE",js(argv))
  assert.equal((await f.raw(["dispatch-plan",...args(name)])).code,"DISPATCH_INPUT_REQUIRED");assert.equal(await journal(),before)
  const prepared=ok(await f.raw(["plan",...args(name),...files.flatMap(p=>["--path",p])]));assert.deepEqual(prepared.selection,files.map(p=>p+":code-review"));assert.equal((await f.load(name)).reports.length,0)
  const wave=(await push(f,name)).waves[0];assert.deepEqual(wave.writable.map(w=>w.path),files)
  for(const file of files)await writeFile(path.join(f.root,file),file)
  const report=["deliver",...args(name),"--key",wave.dispatchKey,"--outcome","delivered","--summary","真实字面路径与检查"],paths=files.flatMap(p=>["--path",p]),checkpoint=await journal()
  for(const extras of [[...paths,"--paths","none"],[...paths,"--paths-json","[]"],[...paths,"--no-checks","true"],[...paths,"--no-checks","--pass-check","A"],[...paths,"--pass-check","A","--fail-check","A"],[...paths,"--not-run-check","  "],[...paths,"--pass-check","A","--checks","[]"],[...paths,"--path","none"]]){const r=await f.raw([...report,...extras]);assert.equal(r.ok,false,js(extras));assert.equal(await journal(),checkpoint)}
  const delivered=ok(await f.raw([...report,...paths,"--pass-check","A","--not-run-check","B"]));assert.deepEqual(delivered.manifest,[...files].sort());assert.equal(delivered.receipt.exit.kind,"STOP");assert.ok(delivered.receipt.blockers.some(b=>b.result==="not-run"))
  const replay=ok(await f.raw([...report,"--paths-json",js([...files].reverse()),"--checks",js([{name:"B",result:"not-run"},{name:"A",result:"pass"}])]));assert.equal(replay.idempotent,true);assert.equal(replay.ver,delivered.ver);assert.equal(replay.receipt.effect,"replayed")
})

test("U6：恢复预览无写不耗权，精确 preimage 值界与原字节确认",async t=>{
  const f=await fixture(t),name="restore-preview",bytes=Buffer.from([0xff,0,0x80,42]),dirty=Buffer.from([1,2,3])
  const {digestBytes}=await import("../runtime-v3/domain/digests.mjs"),access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"restore",path:"a.md",kind:"code-review",mode:"current",fromDigest:digestBytes(dirty),toDigest:digestBytes(bytes),uses:1}]}
  await open(f,name,["--access",js(access)]);ok(await f.raw(["plan",...args(name),"--path","a.md"]));const w=(await push(f,name)).waves[0]
  await writeFile(path.join(f.root,"a.md"),bytes);ok(await submit(f,name,w,["a.md"]));await writeFile(path.join(f.root,"a.md"),dirty)
  const task=await f.load(name),journal=()=>readFile(path.join(task.root,"journal.jsonl"),"utf8"),checkpoint=await journal(),restore=["restore",...args(name),"--path","a.md"]
  const p=await f.raw(restore);assert.equal(p.code,"RESTORE_CONFIRM_REQUIRED");assert.equal(p.receipt.effect,"observed");assert.equal(p.target.status,"different");assert.equal(p.target.digest,digestBytes(dirty));assert.equal(p.target.size,dirty.length);assert.equal(p.digest,digestBytes(bytes));assert.equal(p.size,bytes.length);assert.equal(p.authority.missing.length,0)
  assert.equal(await journal(),checkpoint);assert.deepEqual(await readFile(path.join(f.root,"a.md")),dirty)
  for(const extra of [["--list","--confirm"],["--confirm","false"],["--confirm","--confirm"]])assert.equal((await f.raw([...restore,...extra])).code,"USAGE")
  await writeFile(path.join(f.root,"a.md"),"不同前像");assert.equal((await f.raw([...restore,"--source",p.source,"--confirm"])).code,"AUTH_KEY_REQUIRED");assert.equal(await journal(),checkpoint)
  await writeFile(path.join(f.root,"a.md"),dirty);ok(await f.raw([...restore,"--source",p.source,"--confirm"]));assert.deepEqual(await readFile(path.join(f.root,"a.md")),bytes)
  const done=await journal();assert.equal((await f.raw(restore)).target.status,"same");assert.equal((await f.raw([...restore,"--source",p.source,"--confirm"])).idempotent,true);assert.equal(await journal(),done)
})

test("U10：全部旧意图参数和 amend 旧键均按未知拒绝，无业务事实提交",async t=>{
  const f=await fixture(t),name="retired-slots",{card}=await soloConverged(f,name),task=await f.load(name),journal=()=>readFile(path.join(task.root,"journal.jsonl"),"utf8"),before=await journal()
  for(const flag of ["constraint","exclusion","acceptance","scope-note"]){const r=await f.raw(["open","--name","unused-task","--objective","合成需求","--"+flag,"旧值"]);assert.equal(r.code,"USAGE");assert.ok(r.issues.some(i=>i.rule==="unknown-flag"))}
  for(const flag of ["add-constraint","add-exclusion","acceptance","scope-note"]){const r=await f.raw(["intent",...args(name),"--replace","{}","--"+flag,"旧值"]);assert.equal(r.code,"USAGE");assert.ok(r.issues.some(i=>i.rule==="unknown-flag"))}
  const choice=card.choices.find(c=>c.label==="rework");assert.ok(choice)
  for(const field of ["addConstraint","addExclusion","acceptance","scopeNotes","addConstraints","addExclusions"])for(const value of [[],["旧值"]]){const r=await f.raw(["decide",...args(name),"--decision-id",card.decisionId,"--choice",String(choice.n),"--user-direction",js({quote:"合成方向",fields:{},amend:{replace:{constraints:[]},[field]:value}})]);assert.equal(r.code,"USAGE",js(r));assert.ok(r.issues.some(i=>i.rule==="decide-amend"))}
  assert.equal(await journal(),before)
})


// 同一个响应的实际 retry 与派单身份才决定何时解除窄写界；不以报告版号或展示轮推测。
test('U3/U1/U9 返工：窄选择经真实 abort、retire 停写和 retry 更正仍不回落宽界',async t=>{
  const f=await fixture(t),name='narrow-retry',call=a=>f.raw([...a]),narrow=[{path:'a.md',artifactKind:'code-review'}]
  await open(f,name);ok(await call(['plan',...args(name),'--path','a.md','--path','b.md']))
  const first=ok(await call(['dispatch-plan',...args(name),'--json']));assert.equal(first.stop,'awaiting-user');assert.equal(first.receipt.effect,'committed')
  const before=await f.load(name),replayed=ok(await call(['dispatch-plan',...args(name),'--json']));assert.equal(replayed.card.decisionId,first.card.decisionId);assert.equal(replayed.receipt.effect,'observed');assert.equal((await f.load(name)).journal.length,before.journal.length)
  await answer(f,name,first.card);ok(await call(['plan',...args(name),'--path','a.md']))
  let wave=(await push(f,name,['--managed-by','dsh-dispatch'])).waves[0];assert.deepEqual(wave.writable,narrow)
  const state=await f.load(name);const ref=state.journal.find(e=>e.type==='dispatched'&&e.detail.key===wave.dispatchKey).detail.ownerSelectionRef;assert.ok(ref)
  ok(await call(['dispatch-abort',...args(name),'--key',wave.dispatchKey,'--code','TW_SUB_MODEL_INVALID','--reason','合成创建前预检失败']))
  wave=(await push(f,name)).waves[0];assert.deepEqual(wave.writable,narrow)
  ok(await call(['agent-map',...args(name),'--key',wave.dispatchKey,'--agent','fixture-owner']))
  ok(await call(['retire',...args(name),'--wave',wave.waveId,'--reason','实际终止该次未完回应']))
  const checkpoint=await f.load(name)
  for(const cmd of ['status','gate']){const observed=ok(await call([cmd,name]));assert.equal(observed.receipt.effect,'observed');assert.equal(observed.receipt.exit.kind,'STOP');assert.ok(observed.blockers.some(b=>b.code==='WRITER_SAFETY_UNKNOWN'&&b.evidence.some(x=>x.dispatchKey===wave.dispatchKey)));assert.doesNotMatch(JSON.stringify(observed),/tw release-writer|--quote|promptFull/)}
  assert.equal((await f.load(name)).journal.length,checkpoint.journal.length)
  const denied=await push(f,name);assert.equal(denied.stop,'blocked');assert.equal(denied.code,'WRITER_SAFETY_UNKNOWN');assert.equal(denied.receipt.effect,'observed')
  ok(await call(['release-writer',...args(name),'--key',wave.dispatchKey,'--quote','已核实原会话停写','--reason','合成停写确认']))
  wave=(await push(f,name)).waves[0];assert.deepEqual(wave.writable,narrow)
  const blocked=['deliver',...args(name),'--key',wave.dispatchKey,'--outcome','blocked','--summary','需要确认原范围内重试','--no-checks'];ok(await call(blocked))
  const rec=ok(await call(['plan',...args(name),'--resolve-blocked',js({action:'retry',reason:'实际确认继续原范围'}),'--blocked-ref',wave.dispatchKey+'#v1']));await answer(f,name,rec)
  await writeFile(path.join(f.root,'a.md'),'已合法更正');ok(await submit(f,name,wave,['a.md'])) // 原选择内合法更正，不消费已确认 retry。
  const next=(await push(f,name)).waves[0];assert.notEqual(next.dispatchKey,wave.dispatchKey);assert.deepEqual(next.writable,narrow)
  const frozen=(await f.load(name)).journal.find(e=>e.type==='dispatched'&&e.detail.key===next.dispatchKey).detail;assert.equal(frozen.ownerSelectionRef,ref);assert.equal(frozen.baseVersion.reportId,'deliver-'+wave.dispatchKey);assert.equal(frozen.baseVersion.ver,2)
  ok(await submit(f,name,next,['a.md']));assert.equal((await push(f,name)).waves[0].role,'challenger')
})

test('U4 返工：完整收单时才发生的跨包物理别名同步拒绝且原材料不变',async t=>{
  const f=await fixture(t),name='receipt-cross-alias';await open(f,name);ok(await f.call(['plan',...args(name),'--packages',js(packages('a','b'))]))
  const p=await push(f,name),a=p.waves.find(w=>w.package==='a'),b=p.waves.find(w=>w.package==='b')
  await writeFile(path.join(f.root,'a.md'),'a');ok(await submit(f,name,a,['a.md']));await link(path.join(f.root,'a.md'),path.join(f.root,'b.md'))
  const before=await f.load(name),bad=await submit(f,name,b,['b.md']);assert.equal(bad.code,'AUTH_PATH_ALIAS',js(bad));assert.equal((await f.load(name)).journal.length,before.journal.length)
  await rm(path.join(f.root,'b.md'));await writeFile(path.join(f.root,'b.md'),'独立文件');ok(await submit(f,name,b,['b.md']));assert.equal((await push(f,name)).waves[0].role,'challenger')
})

async function directedFixture(t,name,{multi=false,access,policy=FIX_POLICY}={}){
  const f=await fixture(t,{policy}),extra=access?['--access',js(access)]:[]
  ok(await f.call(['open','--name',name,'--objective','合成实际补证','--entry','code-review','--expert-review','require',...extra]))
  if(multi){ok(await f.call(['plan',...args(name),'--packages',js([{id:'a',writable:['a.md:code-review','evidence.md:code-review'],done:['材料及补证'],dependsOn:[]},...packages('b')])]))}
  else ok(await f.raw(['plan',...args(name),'--path','a.md','--path','evidence.md']))
  const waves=(await push(f,name)).waves
  for(const w of waves){const file=(w.package??'a')+'.md';await writeFile(path.join(f.root,file),'原材料 '+file);ok(await submit(f,name,w,[file]))}
  const chal=(await push(f,name)).waves[0];await review(f,name,chal.dispatchKey)
  const expert=(await push(f,name)).waves[0];ok(await f.raw(['review',...args(name),'--key',expert.dispatchKey,'--technical','need-more-evidence','--form','ready','--because','尚缺实际核验','--confidence','high','--next','点名证据或核对项补齐']))
  const p=await push(f,name);assert.equal(p.stop,'awaiting-user');assert.ok(p.card.expertWait);return {f,name,wait:p.card,waves,expert}
}

test('U8 返工：多包定向补证取消与真实 blocked/retry，新文件仅目标写界且不旁派',async t=>{
  const {f,name,wait}=await directedFixture(t,'multi-evidence',{multi:true})
  const prep=(pkg,evidence,id=wait.decisionId)=>['refresh-artifacts',...args(name),'--package',pkg,'--retake',id,'--reason','补齐真实核验','--evidence',js(evidence)]
  const evidence={paths:['evidence.md'],checks:['结构核对']};const baseline=await f.load(name)
  for(const a of [prep('unreviewed',evidence),prep('b',evidence),prep('a',evidence,'wrong-card'),prep('a',{paths:['evidence.md'],checks:['结构核对','结构核对']})])assert.equal((await f.raw(a)).ok,false)
  assert.equal((await f.load(name)).journal.length,baseline.journal.length)
  let req=ok(await f.raw(prep('a',evidence)));assert.equal(req.receipt.effect,'committed');const repeated=ok(await f.raw(prep('a',evidence)));assert.equal(repeated.decisionId,req.decisionId);assert.equal(repeated.receipt.effect,'observed')
  await answer(f,name,req,2);assert.equal((await push(f,name)).card.decisionId,wait.decisionId)
  req=ok(await f.raw(prep('a',evidence)));await answer(f,name,req)
  let p=await push(f,name),w=p.waves[0];assert.equal(p.waves.length,1);assert.equal(w.package,'a');assert.deepEqual(w.writable,[{path:'evidence.md',artifactKind:'code-review'}])
  const old=w;ok(await f.raw(['deliver',...args(name),'--key',w.dispatchKey,'--outcome','blocked','--summary','真实核验前置尚未齐','--no-checks']))
  p=await push(f,name);assert.equal(p.stop,'awaiting-user');assert.deepEqual(p.waves,[]);assert.ok(p.card.blockedPackages.some(b=>b.package==='a'))
  const stopped=await f.load(name);for(const cmd of ['status','gate']){const observed=ok(await f.raw([cmd,name]));assert.ok(observed.blockers.some(b=>JSON.stringify(b.evidence).includes(req.decisionId)));assert.equal(observed.receipt.exit.kind,'STOP');assert.equal(observed.next,undefined)}assert.equal((await f.load(name)).journal.length,stopped.journal.length)
  const rec=ok(await f.raw(['plan',...args(name),'--resolve-blocked',js({package:'a',action:'retry',reason:'实际确认补齐前置'}),'--blocked-ref',old.dispatchKey+'#v1']));await answer(f,name,rec)
  p=await push(f,name);w=p.waves[0];assert.equal(p.waves.length,1);assert.notEqual(w.dispatchKey,old.dispatchKey);assert.equal(w.package,'a');assert.deepEqual(w.writable,[{path:'evidence.md',artifactKind:'code-review'}])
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
  ok(await f.raw(['review',...args(name),'--key',oldExpert.dispatchKey,'--technical','need-more-evidence','--form','ready','--because','已修复仍缺原观察者真实复验','--confidence','high','--next','完成 X 复验']))
  p=await push(f,name);const wait=p.card;assert.equal(wait.expertWait.technical,'need-more-evidence')
  const prep=['refresh-artifacts',...args(name),'--package','a','--retake',wait.decisionId,'--reason','完成 X 的实际复验','--evidence',js({paths:[],checks:['X']})]
  assert.equal((await f.raw(prep)).ok,false,'受阻时还不具备真实复验前置')
  const rec=ok(await f.raw(['plan',...args(name),'--resolve-blocked',js({package:'a',action:'retry',reason:'复验条件已具备'}),'--blocked-ref',oldRecheck.dispatchKey+'#v1']));await answer(f,name,rec)
  const req=ok(await f.raw(prep));assert.equal(req.facts.effect.effect,'recordRecheck');await answer(f,name,req)
  const before=stageProjection(await f.load(name));p=await push(f,name);const w=p.waves[0];assert.equal(w.package,'a');assert.deepEqual(w.writable,[])
  assert.equal((await submit(f,name,w,['a.md'],[{name:'X',result:'pass'}])).code,'INTAKE_REJECTED');assert.equal((await submit(f,name,w,[],[{name:'X',result:'not-run'}])).code,'INTAKE_REJECTED')
  const accepted=ok(await submit(f,name,w,[],[{name:'X',result:'pass'}]));assert.equal(accepted.effect,'recordRecheck')
  const after=stageProjection(await f.load(name));assert.deepEqual([...after.material].map(([id,b])=>[id,b.report.reportId,b.report.ver]),[...before.material].map(([id,b])=>[id,b.report.reportId,b.report.ver]));assert.equal(after.failures.length,0)
  p=await push(f,name);assert.equal(p.waves[0].role,'challenger');assert.notEqual(p.waves[0].dispatchKey,oldExpert.dispatchKey)
})



for(const limit of [false,true])test('U8 返工：定向补证遇到真实'+(limit?'轮限':'缺权')+'保留绑定，不因确认赠额或扩权',async t=>{
  const access={presets:[{name:'stage-work'},{name:'stage-progress'}],exclude:limit?[]:[{holder:'Owner',verb:'register',package:'a',path:'evidence.md',kind:'code-review'}]}
  const {f,name,wait}=await directedFixture(t,limit?'evidence-budget':'evidence-grant',{multi:true,access,policy:{...FIX_POLICY,maxAutonomousRounds:limit?1:3}})
  const prep=ok(await f.raw(['refresh-artifacts',...args(name),'--package','a','--retake',wait.decisionId,'--reason','补齐点名新证据','--evidence',js({paths:['evidence.md'],checks:[]})]));await answer(f,name,prep)
  const before=await f.load(name),p=await push(f,name);assert.equal(p.stop,'awaiting-user');assert.equal(p.waves.length,0)
  if(limit){assert.equal(p.card.kind,'round-limit');assert.deepEqual(p.card.roundLimit.retakeRequests,[prep.decisionId]);assert.deepEqual(p.card.roundLimit.exhausted.map(r=>r.package),['a']);assert.equal(p.card.roundLimit.exhausted[0].limit,1);await answer(f,name,p.card,p.card.choices.find(c=>c.grant==='extra-round').n)}
  else{assert.equal(p.code,'AUTH_KEY_REQUIRED');assert.ok(p.missingKeys.some(row=>row.verb==='register'));const i=ok(await f.raw(['intent',...args(name),'--access',js({...access,exclude:[]})]));await answer(f,name,i)}
  const restored=await push(f,name);assert.equal(restored.waves.length,1);const w=restored.waves[0];assert.equal(w.package,'a');assert.deepEqual(w.writable,[{path:'evidence.md',artifactKind:'code-review'}]);const after=await f.load(name),d=after.journal.find(e=>e.type==='dispatched'&&e.detail.key===w.dispatchKey);assert.equal(d.detail.retakeFor,prep.decisionId);assert.equal(after.journal.filter(e=>e.type==='dispatched').length,before.journal.filter(e=>e.type==='dispatched').length+1)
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
  else {ok(await correct());ok(await choose())}
  const p=await push(f,name);assert.equal(p.waves[0].role,'owner');assert.deepEqual(p.waves[0].writable,[{path:'a.md',artifactKind:'code-review'}]);const w=p.waves[0],s=await f.load(name),base=stageProjection(s).material.get(null).report,b=base.files.find(x=>x.path==='b.md')
  const file=path.join(f.root,'b.md'),snapshot=path.join(s.root,b.snapshotRef),original=await readFile(file),snapshotBytes=await readFile(snapshot),checkpoint=await readFile(path.join(s.root,'journal.jsonl'))
  for(const corrupt of ['missing','dirty','snapshot']){
    if(corrupt==='missing')await rm(file);if(corrupt==='dirty')await writeFile(file,'脏盘');if(corrupt==='snapshot')await writeFile(snapshot,'{}')
    const reject=await submit(f,name,w,['a.md','b.md']);assert.equal(reject.accepted,undefined);assert.equal(reject.code,'INTAKE_REJECTED',js(reject));assert.deepEqual(await readFile(path.join(s.root,'journal.jsonl')),checkpoint)
    await writeFile(file,original);await writeFile(snapshot,snapshotBytes)
  }
  assert.equal((await submit(f,name,w,['a.md'])).code,'AUTH_KEY_REQUIRED');assert.deepEqual(await readFile(path.join(s.root,'journal.jsonl')),checkpoint)
  ok(await submit(f,name,w,['a.md','b.md']));assert.equal((await push(f,name)).waves[0].role,'challenger')
})


for(const exact of [false,true])test('U4 返工：独立移出许可只有精确前版和摘要才有效 '+(exact?'匹配':'失配'),async t=>{
  const f=await fixture(t),name='unlist-scope';await open(f,name);ok(await f.raw(['plan',...args(name),'--path','a.md','--path','b.md']));const first=(await push(f,name)).waves[0]
  for(const file of ['a.md','b.md'])await writeFile(path.join(f.root,file),'材料 '+file);ok(await submit(f,name,first,['a.md','b.md']))
  const p=await push(f,name);ok(await f.raw(['review',...args(name),'--key',p.waves[0].dispatchKey,'--recommendation','rework','--summary','a 需更新','--findings',js([{severity:'blocker',statement:'核对 a',disposition:'must-fix',scope:{kind:'all-covered'}}])]))
  ok(await f.raw(['plan',...args(name),'--path','a.md']));const state=await f.load(name),base=stageProjection(state).material.get(null).report,b=base.files.find(f=>f.path==='b.md')
  const grant={presets:[{name:'stage-work'},{name:'stage-progress'}],items:[{holder:'Owner',verb:'unlist',path:'b.md',kind:b.kind,fromDigest:b.digest,baselineVersion:{reportId:base.reportId,ver:exact?base.ver:base.ver+1},uses:1}]}
  const i=ok(await f.raw(['intent',...args(name),'--access',js(grant)]));await answer(f,name,i);const w=(await push(f,name)).waves[0]
  assert.deepEqual(w.writable,[{path:'a.md',artifactKind:'code-review'}]);await writeFile(path.join(f.root,'a.md'),'新材料');const checkpoint=await f.load(name),result=await submit(f,name,w,['a.md'])
  if(exact){ok(result);assert.deepEqual(result.removed,['b.md']);assert.deepEqual(result.manifest,['a.md']);assert.equal(await readFile(path.join(f.root,'b.md'),'utf8'),'材料 b.md')}
  else {assert.equal(result.code,'AUTH_KEY_REQUIRED');assert.equal((await f.load(name)).journal.length,checkpoint.journal.length);ok(await submit(f,name,w,['a.md','b.md']))}
})

test('U6/U9 返工：预览缺权与实际重叠写者同现时先核停写，不诱导确认覆盖',async t=>{
  const f=await fixture(t),name='restore-real-blockers';await open(f,name);const w=(await push(f,name,['--fixture-plan','a.md:code-review'])).waves[0];await writeFile(path.join(f.root,'a.md'),'原字节');ok(await submit(f,name,w,['a.md']))
  const r=(await push(f,name)).waves[0];ok(await f.raw(['review',...args(name),'--key',r.dispatchKey,'--recommendation','rework','--summary','需实际修复','--findings',js([{severity:'blocker',statement:'修复 a',disposition:'must-fix',scope:{kind:'all-covered'}}])]))
  const writer=(await push(f,name)).waves[0];await writeFile(path.join(f.root,'a.md'),'实际待修字节');const before=await f.load(name),cmd=['restore',...args(name),'--path','a.md'],preview=await f.raw(cmd)
  assert.equal(preview.code,'RESTORE_CONFIRM_REQUIRED');assert.equal(preview.receipt.effect,'observed');assert.equal(preview.receipt.exit.kind,'RECOVER');assert.ok(preview.receipt.blockers.some(b=>b.code==='AUTH_KEY_REQUIRED'));assert.ok(preview.receipt.blockers.some(b=>b.code==='WRITER_SAFETY_UNKNOWN'));assert.deepEqual(preview.writerSafety.inflightKeys,[writer.dispatchKey]);assert.equal((await f.raw([...cmd,'--confirm'])).code,'WRITER_SAFETY_UNKNOWN')
  assert.equal((await f.load(name)).journal.length,before.journal.length);assert.equal(await readFile(path.join(f.root,'a.md'),'utf8'),'实际待修字节')
})


// 已结单波的公共 retire 必须拒绝；历史事实回退仍须保留原未完成选择。
test('U3 返工：已完成选择的报告被权威作废回退时，不把曾经交过当永久完成',async t=>{
  const f=await fixture(t),name='selection-rollback';await open(f,name);ok(await f.raw(['plan',...args(name),'--path','a.md','--path','b.md']));const first=(await push(f,name)).waves[0]
  for(const file of ['a.md','b.md'])await writeFile(path.join(f.root,file),'先前材料 '+file);ok(await submit(f,name,first,['a.md','b.md']))
  const p=await push(f,name);ok(await f.raw(['review',...args(name),'--key',p.waves[0].dispatchKey,'--recommendation','rework','--summary','只改 a','--findings',js([{severity:'blocker',statement:'核对 a',disposition:'must-fix',scope:{kind:'all-covered'}}])]))
  ok(await f.raw(['plan',...args(name),'--path','a.md']));const w=(await push(f,name)).waves[0];ok(await submit(f,name,w,['a.md','b.md']))
  assert.equal((await f.raw(['retire',...args(name),'--wave',w.waveId,'--reason','不能作废已结波'])).code,'RETIRE_SETTLED_WAVE')
  const {ownerScopeState,ownerScopeForDispatch}=await import('../runtime-v3/domain/owner-scope.mjs'),task=await f.load(name),completed=ownerScopeState(task);assert.ok(completed.selection.completed);assert.equal(completed.outstanding,null)
  // 仅对已有事实做领域回放的替身测试，不在生产新增已结波作废入口。
  const rolled={...task,journal:[...task.journal,{seq:task.journal.at(-1).seq+1,type:'dispatch-superseded',detail:{waveId:w.waveId,reason:'合成历史作废事实'}}]}
  const after=ownerScopeState(rolled);assert.equal(after.selection.completed,null);assert.equal(after.stale,false);assert.deepEqual(after.baseVersion,{reportId:'deliver-'+first.dispatchKey,ver:1});assert.deepEqual(ownerScopeForDispatch(rolled).writeNow,[{path:'a.md',artifactKind:'code-review'}]);assert.equal(after.selection.ref,completed.selection.ref)
})

