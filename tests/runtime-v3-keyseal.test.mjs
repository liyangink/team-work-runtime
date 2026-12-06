import {fixtureTexts} from './support/v3-fixtures.mjs'
import { cardView,decisionView,roleModel } from "./support/v3-fixtures.mjs"
// 批准设计 §12 的零模型行为回归：使用真实命令、真实临时文件与冻结派单。
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import test from "node:test"
import {readFile,writeFile,mkdir,rm,link} from "node:fs/promises"
import fsPromises from "node:fs/promises"
import {syncBuiltinESMExports} from "node:module"
import path from "node:path"
import {makeProject,autoCaller,caller,FIX_POLICY,nativeFixtureCall} from "./support/v3-fixtures.mjs"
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
async function soloConverged(f,name,extra=[]){await open(f,name,extra);const p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"one");ok(await submit(f,name,p.waves[0],["a.md"]));const q=await push(f,name);await review(f,name,q.waves[0].dispatchKey);return {owner:p.waves[0],reviewer:q.waves[0],card:cardView((await push(f,name)))}}

test("新实例须明确确认；历史首记录只读，全部旧写入口不改变任务或产品字节",async t=>{
  const f=await fixture(t),name="old-task",root=taskRoot(f.root,name);await mkdir(root,{recursive:true});
  const old={entry:"code-review",completion:{mode:"through-stage",stage:"code-review"}}
  await writeFile(path.join(root,"scope.json"),js(old));await writeFile(path.join(root,"intent.json"),js({objective:"旧目标"}));await writeFile(path.join(root,"journal.jsonl"),js({type:"task-opened",seq:1,detail:{name,objective:"旧目标",entry:"code-review"}})+"\n");await writeFile(path.join(f.root,"old.md"),"原文件")
  const files=["scope.json","intent.json","journal.jsonl"],before=await Promise.all(files.map(x=>readFile(path.join(root,x),"utf8")))
  for(const command of ["run","gate"]){const r=await f.raw([command,...args(name)]);assert.equal(r.status,"history-only");assert.equal(r.waves?.length??0,0)}
  for(const op of [["dispatch-plan"],["decide","--choice","1"],["route","--route","e2e","--decision","run"],["deliver","--key","old-key","--outcome","blocked","--summary","阻塞"],["review","--key","old-key","--recommendation","accept","--summary","结果"],["restore","--path","old.md"],["archive","--fixture-confirm"],["roles","--resolve"],["migrate"],["intent","--objective","不得改历史"],["plan","--packages","[]"],["refresh-artifacts","--reason","历史不可变"],["retire","--fixture-retire", "--wave","wv1","--reason","历史不可变"],["release-writer","--key","old-key","--reason","历史不可变","--revoke"],["agent-map","--key","old-key","--agent","old-agent"],["dispatch-abort","--key","old-key"]]){
    const [cmd,...rest]=op,r=await f.raw([cmd,...args(name),...rest]);assert.equal(r.code,"TASK_HISTORY_ONLY",js(r))
  }
  assert.deepEqual(await Promise.all(files.map(x=>readFile(path.join(root,x),"utf8"))),before);assert.equal(await readFile(path.join(f.root,"old.md"),"utf8"),"原文件")
  await open(f,"fresh-a");await open(f,"fresh-b");const a=await f.load("fresh-a"),b=await f.load("fresh-b");assert.equal(a.protocol,PROTOCOL);assert.notEqual(a.taskInstance,b.taskInstance);assert.equal(projectKeys(authorityView(a)).length,0)
  const p=await f.raw(["dispatch-plan",...args("fresh-a"),"--fixture-plan","a.md:code-review"]);assert.equal(p.stop,"awaiting-user");assert.equal(p.waves?.length??0,0);assert.ok(cardView(p).facts.permissions.length)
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
  const f=await fixture(t),name="human-sign";const {card}=await soloConverged(f,name);assert.equal(card.kind,"human-gate");assert.equal(card.facts.defaultSigner,"Human");assert.equal((await f.load(name)).journal.filter(e=>e.type==="seal-issued").length,0);
  const delegated=await f.raw(["decide",...args(name),"--choice","1","--decision-id",card.decisionId,"--delegated"]);assert.equal(delegated.code,"SEAL_SIGNER_UNRESOLVED");
  const signed=await answer(f,name,card);assert.equal(signed.signedBy.role,"Human");const again=await answer(f,name,card);assert.equal(again.replay,true);assert.equal((await f.load(name)).journal.filter(e=>e.type==="seal-issued").length,1);assert.equal((await push(f,name)).stop,"completed")
})

test("可信调用上下文的明确非作者委派保存真实签发者与人授权来源",async t=>{
  const f=await fixture(t),name="delegated-sign",config=JSON.parse(process.env.TW_DSH_CONFIG),leadId="fixture-lead",reviewer="fixture-reviewer",owner="fixture-owner";
  const invoke=(sessionId,parentSession,argv)=>withHostInvocation({sessionId,parentSession,cwd:f.root},config,()=>tw(argv,{projectRoot:f.root}));const lead=argv=>["dispatch-plan","agent-map"].includes(argv[0])?f.raw(argv):invoke(leadId,null,argv),member=(id,argv)=>invoke(id,leadId,argv);
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Challenger",verb:"signSeal",gate:"scoped-final-code-review",bindingRef:reviewer,uses:1}]};
  ok(await lead(["open","--name",name,"--objective","o","--entry","code-review","--expert-review","skip","--raw-requirement","合成原话","--access",js(access)]));let p=ok(await lead(["dispatch-plan",...args(name),"--fixture-plan","a.md:code-review"]));ok(await lead(["decide",...args(name),"--choice","1","--decision-id",cardView(p).decisionId]));p=ok(await lead(["dispatch-plan",...args(name)]));let key=p.waves[0].dispatchKey;ok(await lead(["agent-map",...args(name),"--key",key,"--agent",owner]));await writeFile(path.join(f.root,"a.md"),"material");ok(await member(owner,["deliver",...args(name),"--key",key,"--outcome","delivered","--summary","s","--paths","a.md"]));
  p=ok(await lead(["dispatch-plan",...args(name)]));key=p.waves[0].dispatchKey;ok(await lead(["agent-map",...args(name),"--key",key,"--agent",reviewer]));ok(await member(reviewer,["review",...args(name),"--key",key,"--summary","s","--recommendation","accept"]));const card=cardView((await lead(["dispatch-plan",...args(name)])));assert.equal(card.signers[0].sessionId,reviewer);
  // 用实际 DSH 工具及其会话服务桩送原卡，既不创造新的评审波，也不自动签发。
  const session={header:{id:reviewer,parentSession:leadId,cwd:f.root}},events=[],sends=[]
  const services={sessions:{get:id=>id===reviewer?session:null,flush:async()=>true},sessionPersistence:{open:async()=>({inheritedEventCount:0,read:async()=>({events}),close:async()=>{}})},subagents:{sendMessage:async(parent,id,blocks)=>{assert.equal(id,reviewer);sends.push(blocks);events.push({type:"agent/inbox/spliced",data:{inserted:[{content:blocks}]}});return "fixture-seal-message"}}}
  const dispatcher=twDispatchDefinition({}, {configSnapshot:()=>config,getService:key=>services[key]})
  const exec={agent:{id:leadId,session:{header:{id:leadId,cwd:f.root}}}},beforeDelivery=await f.load(name)
  const delivered=await dispatcher.execute({task:name},exec);assert.equal(delivered.delegatedDecision?.status,"received",js(delivered));assert.equal(delivered.delegatedDecision.decisionId,card.decisionId);assert.equal(sends.length,1);assert.ok(sends[0][0].text.includes(card.decisionId));assert.equal((await f.load(name)).journal.length,beforeDelivery.journal.length)
  assert.equal((await dispatcher.execute({task:name},exec)).delegatedDecision.status,"received");assert.equal(sends.length,1)
  const selection=["decide",...args(name),"--choice","1","--decision-id",card.decisionId];const wrong=await member(owner,[...selection,"--delegated"]);assert.equal(wrong.ok,false);assert.equal((await member(reviewer,selection)).ok,false);
  const receipt=ok(await member(reviewer,[...selection,"--delegated"]));assert.equal(receipt.signedBy.sessionId,reviewer);assert.equal(receipt.signedBy.role,"Challenger");const v=await f.load(name),seal=v.journal.find(e=>e.type==="seal-issued").detail;assert.equal(seal.source.kind,"delegatedChoice");assert.ok(seal.source.humanGrantRef&&seal.source.signingKeyRef);assert.equal(projectKeys(authorityView(v)).find(k=>k.keyId===seal.source.signingKeyRef).state,"spent");
  // 仅撤销委派不撤已经合法签过的封条；另行撤封才阻断本门。
  const revoke={...access,revoke:[seal.source.signingKeyRef]},confirmChange=async value=>{
    const card=ok(await lead(["intent",...args(name),"--access",js(value)]));assert.ok(card.choices.some(c=>c.label==="确认开始"),js(card.choices));
    ok(await lead(["decide",...args(name),"--decision-id",card.decisionId,"--choice",String(card.choices.find(c=>c.label==="确认开始").n)]));
  }
  await confirmChange(revoke);assert.equal((await lead(["gate",...args(name)])).passed,true);
  await confirmChange({...revoke,revokeSeals:[seal.sealId]});assert.equal((await lead(["gate",...args(name)])).passed,false);
  const newCard=cardView((await lead(["dispatch-plan",...args(name)])));assert.equal(newCard.kind,"human-gate");assert.equal(newCard.signers.length,0);
  ok(await lead(["decide",...args(name),"--decision-id",newCard.decisionId,"--choice","1"]));assert.equal((await lead(["dispatch-plan",...args(name)])).stop,"completed")
})

for(const reverse of [false,true])test("独立恢复资源卡任意顺序提交（"+(reverse?"反序":"正序")+"），不改写旁包",async t=>{
  const f=await fixture(t),name="independent";await open(f,name);const plan=packages("a","b");ok(await f.call(["plan",...args(name),"--packages",js(plan)]));let p=await push(f,name);assert.equal(p.waves.length,2);
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","需要确认"]));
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


test("逐项义务调整只处理 X；Owner 的 not-run 和独立证据齐备才结清",async t=>{
  const f=await fixture(t),name="scope-adjust";
  await open(f,name,["--replace",js({acceptance:["X","Y"]})]);let p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"],[{name:"X",result:"fail"},{name:"Y",result:"fail"}]));
  const g=ok(await f.raw(["gate",...args(name)])),x=g.failures.find(f=>f.name==="X");
  const change={failure:x.failure,field:"intent.acceptance",obligation:"X",before:["X","Y"],after:["Y"],reason:"实际用户撤回 X"};
  const i=ok(await f.raw(["intent",...args(name),"--replace",js({acceptance:["Y"]}),"--check-scope-changes",js([change])]));await answer(f,name,i);assert.deepEqual((await f.raw(["gate",...args(name)])).failures.map(x=>x.name).sort(),["X","Y"]);
  p=await push(f,name);assert.equal(p.waves[0].role,"owner");await writeFile(path.join(f.root,"a.md"),"v2");const checks=[{name:"X",result:"not-run"},{name:"Y",result:"pass"}],ev=[{item:1,conclusion:"not-applicable",basis:"确切义务已撤回"}];
  assert.equal((await submit(f,name,p.waves[0],["a.md"],checks)).ok,false);ok(await submit(f,name,p.waves[0],["a.md"],checks,["--check-scope-evidence",js(ev)]));assert.deepEqual((await f.raw(["gate",...args(name)])).failures.map(x=>x.name),["X"]);
  p=await push(f,name);assert.equal(p.waves[0].role,"challenger");const bad=await f.raw(["review",...args(name),"--key",p.waves[0].dispatchKey,"--summary","无逐项证据","--recommendation","accept"]);assert.equal(bad.ok,false);await review(f,name,p.waves[0].dispatchKey,["--check-scope-evidence",js(ev)]);const ready=await f.raw(["gate",...args(name)]);assert.equal(ready.failures.length,0);assert.equal(ready.preHumanReady,true);assert.equal(ready.passed,false)
})

for(const directSource of [false,true])test("两次后继条件项随真实边同批激活，设计正文进入独立封条（"+(directSource?"原话":"确认卡")+"）",async t=>{
  const ids=["research","design","design-review"],workflow={stages:ids.map(id=>({id,label:id,outputs:[id],teamScene:id})),edges:[{from:"research",to:"design",outcome:"pass"},{from:"design",to:"design-review",outcome:"pass"}],terminalStages:["design-review"],gates:[{stage:"design-review",gateId:"design-approval",requirement:"required",artifactKind:"design"}]};
  const f=await fixture(t,{workflow,policy:{...FIX_POLICY,scenes:Object.fromEntries(ids.map(id=>[id,{core:false}]))}}),name="forward";
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],successors:[{from:"research",to:"design",outcome:"pass",packages:[{id:"design",model:{provider:"sample-provider",modelName:"sample-senior"},writable:["design.md:design"],done:["交付批准条件"],dependsOn:[]}],access:{presets:[{name:'stage-work'},{name:'stage-progress'}],items:[{holder:'Lead',verb:'changeContract',field:['intent.objective'],before:'全流程',after:'仍按原范围研究',uses:1}],exclude:[{holder:'Owner',verb:'unlist',package:'design',path:'design.md',kind:'design'}]}},{from:"design",to:"design-review",outcome:"pass",writable:["design-review.md:design-review"]}]};
  ok(await f.raw(["open","--name",name,"--objective","全流程","--raw-requirement","合成需求","--expert-review","skip",...(!directSource?["--access",js(access)]:[])]));
  let p
  if(directSource){
    ok(await f.raw(['plan',...args(name),'--path','research.md']));await answer(f,name,decisionView(ok(await f.raw(['dispatch-plan',...args(name)])),'intent'))
    const claim=structuredClone(access);claim.successors[0].packages[0].done=[{at:1}]
    const result=ok(await f.raw(['intent',...args(name),'--access',js(access),'--user-direction',js({quote:'用户明确授予两个后继条件的完整值及有限授权',fields:{'intent.access':claim}})]));assert.equal(result.authorization?.mode,'caller-reported',js(result));p=await push(f,name)
  }else p=await push(f,name,["--fixture-plan","research.md:research"]);
  for(const stage of ids){assert.equal(p.stage,stage);assert.equal(p.stop,null);assert.equal(p.waves[0].role,"owner");await writeFile(path.join(f.root,stage+".md"),stage);ok(await submit(f,name,p.waves[0],[stage+".md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);p=await push(f,name)}
  assert.equal(cardView(p).kind,"human-gate");assert.ok(cardView(p).sealClaims.material.some(m=>m.path==="design.md"&&m.kind==="design"));const v=await f.load(name);for(const e of v.journal.filter(e=>e.type==="stage-advanced")){assert.ok(e.detail.activation);assert.ok(v.journal.some(x=>x.commit?.id===e.commit.id&&x.type==="grant-issued"))}
  const declared=v.intent.access.successors[0].packages[0].done[0],activated=v.journal.find(e=>e.type==="stage-advanced"&&e.detail.to==="design");assert.match(declared.id,directSource?/^O\d+\.\d+$/:/^O1\.\d+$/);assert.deepEqual(activated.detail.activation.packages[0].done,[declared]);assert.equal(activated.detail.activation.source.selection?.grant??activated.detail.activation.source.kind,directSource?'caller-reported':'accept-intake')
  const {validateSuccessorGrantFacts}=await import('../runtime-v3/domain/access.mjs'),actual=v.journal.filter(e=>e.commit?.id===activated.commit.id),grant=actual.find(e=>e.type==='grant-issued'),accessSet=actual.find(e=>e.type==='access-set'),items=grant.detail.items.map(({holder,item})=>({holder,item}))
  assert.deepEqual(items,accessSet.detail.items);assert.deepEqual(grant.detail.issuerProof,activated.detail.activation.source)
  const finite=items.find(r=>r.item.verb==='changeContract').item;assert.equal(finite.validity.uses,1);assert.equal(finite.scope.before,'全流程');assert.equal(finite.scope.after,'仍按原范围研究');assert.equal(finite.resource.life,String(activated.seq))
  assert.ok(items.some(r=>r.item.verb==='dispatch'&&r.item.resource.life===activated.seq+':'+activated.seq&&r.item.resource.address.includes('design')));assert.ok(!items.some(r=>r.item.verb==='unlist'&&r.holder.role==='Owner'))
  assert.doesNotThrow(()=>validateSuccessorGrantFacts(v.journal,workflow));const raw=await readFile(path.join(v.root,'journal.jsonl'),'utf8');assert.deepEqual(parseJournal(raw,{workflow}),v.journal);assert.throws(()=>parseJournal(raw),{code:'STATE_CORRUPT'})
  // 仅在内存中检验缺项、形状及完整值一致性，不写任务日志、不运行异常状态投影。
  for(const field of ['items','issuerProof']){const incomplete=structuredClone(v.journal);delete incomplete.find(e=>e.seq===grant.seq).detail[field];assert.throws(()=>validateSuccessorGrantFacts(incomplete,workflow),{code:'STATE_CORRUPT'})}
  for(const field of ['items','rules','source','stageEntrySeq']){const incomplete=structuredClone(v.journal);delete incomplete.find(e=>e.seq===accessSet.seq).detail[field];assert.throws(()=>validateSuccessorGrantFacts(incomplete,workflow),{code:'STATE_CORRUPT'})}
  const missingValidity=structuredClone(v.journal);delete missingValidity.find(e=>e.seq===grant.seq).detail.items.find(x=>x.item.verb==='changeContract').item.validity;assert.throws(()=>validateSuccessorGrantFacts(missingValidity,workflow),{code:'STATE_CORRUPT'})
  const incompleteResource=structuredClone(v.journal);delete incompleteResource.find(e=>e.seq===grant.seq).detail.items.find(x=>x.item.verb==='dispatch').item.resource.life;assert.throws(()=>validateSuccessorGrantFacts(incompleteResource,workflow),{code:'STATE_CORRUPT'})
  const {validateClauseFacts}=await import('../runtime-v3/domain/clauses.mjs');assert.doesNotThrow(()=>validateClauseFacts(v.journal))
  for(const mismatch of [e=>{delete e.detail.activation},e=>{e.detail.activation.outcome='其他边'},e=>{delete e.detail.activation.source}]){const bad=structuredClone(v.journal);mismatch(bad.find(e=>e.seq===activated.seq));assert.throws(()=>validateClauseFacts(bad),{code:'STATE_CORRUPT'})}
  // 下层材料字节暂偏离，不得在原上层字节和评审未变的情况下签封；恢复可信同版后原卡可用。
  await writeFile(path.join(f.root,"research.md"),"暂时偏离")
  const stale=await f.raw(["decide",...args(name),"--choice","1","--decision-id",cardView(p).decisionId]);assert.equal(stale.ok,false,js(stale))
  assert.equal((await f.raw(["gate",...args(name)])).preHumanReady,false)
  await writeFile(path.join(f.root,"research.md"),"research")
  await answer(f,name,cardView(p));assert.equal((await push(f,name)).stop,"completed")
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
  const p=ok(await f.raw(["dispatch-plan",...args(name),"--fixture-plan","a.md:code-review",...direction({writable:["a.md:code-review"]})]));assert.equal(p.stop,null,js({stop:p.stop,missing:cardView(p)?.facts?.missing}));assert.equal(p.waves.length,1);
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
  assert.equal(result.receipt.effect,fault==="report-view-before"?"partial":"unknown");assert.equal(result.receipt.disposition,"RECOVER");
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
  const journal=()=>readFile(path.join(base.root,"journal.jsonl"),"utf8"),before=await journal(),restore=["restore","--fixture-confirm",...args(name),"--path","a.md"]
  const listed=ok(await f.raw([...restore.filter(x=>x!=="--fixture-confirm"),"--list"]));assert.equal(listed.versions.length,1);assert.ok(listed.versions[0].authority.required.filter(x=>x.change==="missing").length);assert.equal(await journal(),before)
  await writeFile(path.join(f.root,"a.md"),"暂时偏离");assert.equal((await f.raw(["gate",...args(name)])).preHumanReady,false)
  assert.equal((await f.raw(restore)).code,"AUTH_KEY_REQUIRED");assert.equal(await journal(),before)
  const access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"restore",path:"a.md",kind:"code-review",mode:"current",uses:1}]}
  const grantCard=ok(await f.raw(["intent",...args(name),"--access",js(access)]));await answer(f,name,grantCard)
  const authorized=ok(await f.raw([...restore.filter(x=>x!=="--fixture-confirm"),"--list"]));assert.equal(authorized.versions[0].authority.required.filter(r=>r.change==="missing").length,0)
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
  const before=await f.load(name),retire=["retire", ...args(name),"--wave",wave.waveId,"--reason",reason]
  assert.equal((await f.raw(retire.filter(v=>v!=="--fixture-retire"))).code,"AUTH_KEY_REQUIRED");assert.equal((await f.load(name)).journal.length,before.journal.length)
  const proof={quote:"请作废已展示的这轮派单",fields:{retire:{wave:wave.waveId,reason}}}
  assert.equal(ok(await f.raw([...retire,"--user-direction",js(proof)])).writerSafety.required,true)
  const retired=await f.load(name),e=retired.journal.find(x=>x.type==="dispatch-superseded");assert.equal(e.detail.authorizedEffects[0].verb,"retire");assert.deepEqual(e.detail.source.claim.dispatchKeys,[wave.dispatchKey])
  assert.equal(ok(await f.raw(retire)).idempotent,true);assert.equal((await f.load(name)).journal.length,retired.journal.length)
  assert.equal((await f.raw(["archive",...args(name),"--fixture-confirm"])).code,"WRITER_SAFETY_UNKNOWN")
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
  const state=await f.load(name),proj=stageProjection(state);assert.equal(fixtureTexts(state.packages.find(x=>x.id==="b").done[0]),"修订 b");assert.equal(proj.blocked.has("b"),false)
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
  let p=await push(f,name,["--fixture-plan","research.md:research"]);await writeFile(path.join(f.root,"research.md"),"research");ok(await submit(f,name,p.waves[0],["research.md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);const lowerCard=cardView((await push(f,name)))
  const lower=await answer(f,name,lowerCard);const upper=await push(f,name);assert.equal(upper.stage,"design");await writeFile(path.join(f.root,"design.md"),"design");ok(await submit(f,name,upper.waves[0],["design.md"],[{name:"X",result:"pass"}]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);const upperCard=cardView((await push(f,name)))
  const before=await f.load(name),initial=stageProjection(before);assert.ok(initial.checks.some(r=>r.checkId===before.reports.find(row=>row.payload?.checks?.some(c=>c.description==="X"))?.payload.checks.find(c=>c.description==="X").checkId));assert.ok(upperCard.sealClaims.prerequisites.some(r=>r.type==='transition'))
  const revoke=ok(await f.raw(["intent",...args(name),"--access",js({...access,revokeSeals:[before.journal.find(e=>e.type==='seal-issued'&&e.detail.subject.gateOrRequest===lowerCard.gateId).detail.sealId]})]));await answer(f,name,revoke)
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
  assert.equal(hit,true);const cold=await f.load(name);assert.equal(stageProjection(cold).blocked.has("a"),!afterRename);assert.equal(stageProjection(cold).blocked.has("b"),true);assert.equal(fixtureTexts(cold.packages.find(x=>x.id==="a").done[0]),afterRename?"修改 a":"交付 a")
  const replay=await answer(f,name,card);assert.equal(Boolean(replay.replay),afterRename);const final=await f.load(name),resolution=final.journal.find(e=>e.type==="blocked-resolved")
  assert.equal(final.journal.filter(e=>e.type==="blocked-resolved").length,1);assert.ok(final.journal.some(e=>e.type==="package-resources-committed"&&e.commit.id===resolution.commit.id));assert.ok(final.journal.some(e=>e.type==="decided"&&e.commit.id===resolution.commit.id))
})


test("包级换模回滚只登记该包资源，冷读生效并可按原模型续派",async t=>{
  const f=await fixture(t),name="rollback-resource",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));let p=await push(f,name)
  for(const w of p.waves){ok(await f.raw(["agent-map",...args(name),"--key",w.dispatchKey,"--agent","fixture-"+w.package]));await writeFile(path.join(f.root,w.package+".md"),w.package);ok(await submit(f,name,w,[w.package+".md"]))}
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


test("后继阶段的包集合不撤销已合法调整的前阶段精确义务；新增真实全局义务才失效",()=>{
  const base={intent:{acceptance:[],constraints:[],waivers:[]},packages:[{id:"a",done:["Y"]}]},later={...base,packages:[]}
  const change={type:"check-scope-changed",seq:3,detail:{field:"packages[a].done",obligation:"X",failureRef:{stageEntrySeq:1,check:"X"},before:["X","Y"],after:["Y"]}},view={journal:[{type:"task-opened",seq:1},{type:"intent-authorized",seq:2,detail:{snapshot:base}},change,{type:"stage-advanced",seq:4,detail:{activation:{snapshot:later}}},{type:"intent-authorized",seq:5,detail:{snapshot:later}}]}
  assert.deepEqual(activeScopeChanges(view),[change]);view.journal.push({type:"intent-authorized",seq:6,detail:{snapshot:{...later,intent:{...later.intent,acceptance:["X"]}}}});assert.deepEqual(activeScopeChanges(view),[])
})


for(const reverse of [false,true])test("普通包资源变更分别冻结完整新值，答复顺序不改变业务结果："+(reverse?"反序":"正序"),async t=>{
  const f=await fixture(t),name="plan-resource",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const first=await push(f,name)
  for(const w of first.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","待合同 clarification"]))
  const cards=[];for(const id of ["a","b"]){const proposal=plan.map(p=>p.id===id?{...p,done:["新义务 "+id]}:p),card=ok(await f.raw(["plan",...args(name),"--packages",js(proposal)]));assert.equal(card.kind,"package-edit");cards.push(card)}
  const before=await f.load(name);assert.deepEqual(fixtureTexts(before.packages.map(p=>p.done[0])),["交付 a","交付 b"])
  for(const card of reverse?[...cards].reverse():cards)await answer(f,name,card)
  const after=await f.load(name);assert.deepEqual(fixtureTexts(after.packages.map(p=>p.done[0])),["新义务 a","新义务 b"]);assert.equal(stageProjection(after).blocked.size,2)
  const events=after.journal.filter(e=>e.type==="package-resources-committed"&&!e.detail.proposedOnly);assert.equal(events.length,2);assert.ok(events.every(e=>e.detail.delta.changes.length===1&&!e.detail.delta.topology))
})

test("DAG 上游同字节刷新后先补实际下游，再派独审；旁包材料版不变",async t=>{
  const f=await fixture(t),name="dag-refresh",plan=packages("a","b","c");plan[1].dependsOn=["a"];await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));let p=await push(f,name)
  for(let i=0;i<8&&p.stop!=="awaiting-user";i++){
    for(const w of p.waves){if(w.role==="owner"){await writeFile(path.join(f.root,w.package+".md"),w.package);ok(await submit(f,name,w,[w.package+".md"]))}else await review(f,name,w.dispatchKey)}p=await push(f,name)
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
  const call=(id,argv)=>withHostInvocation({sessionId:id,parentSession:id===leadId?null:leadId,cwd:f.root},config,()=>tw(argv,{projectRoot:f.root})),lead=argv=>["dispatch-plan","agent-map"].includes(argv[0])?f.raw(argv):call(leadId,argv),step=async()=>ok(await lead(["dispatch-plan",...args(name)])),respond=async(card,n=1)=>ok(await lead(["decide",...args(name),"--decision-id",card.decisionId,"--choice",String(n)]))
  const sign={holder:"Challenger",verb:"signSeal",gate:"scoped-final-code-review",bindingRef:reviewer,uses:1},access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[sign]};const requested=packages("a")
  ok(await lead(["open","--name",name,"--objective","o","--entry","code-review","--expert-review","skip","--raw-requirement","合成原话","--access",js(access)]));ok(await lead(["plan",...args(name),"--packages",js(requested)]));await respond(cardView((await step())));let p=await step()
  const fulfill=async wave=>{const id=wave.role==="owner"?"fixture-owner-"+wave.package:reviewer;ok(await lead(["agent-map",...args(name),"--key",wave.dispatchKey,"--agent",id]));if(wave.role==="owner"){await writeFile(path.join(f.root,wave.package+".md"),wave.package);ok(await call(id,["deliver",...args(name),"--key",wave.dispatchKey,"--outcome","delivered","--summary","s","--paths",wave.package+".md"]))}else ok(await call(id,["review",...args(name),"--key",wave.dispatchKey,"--summary","s","--recommendation","accept"]))}
  await fulfill(p.waves[0]);await fulfill((await step()).waves[0]);const h=cardView((await step()));assert.equal(h.signers.length,1);const original=projectKeys(authorityView(await f.load(name))).find(k=>k.item.verb==="signSeal"&&k.holder.bindingRef===reviewer).keyId
  const edit=ok(await lead(["plan",...args(name),"--packages",js(packages("a","b"))]));await respond(edit)
  for(let i=0;i<5;i++){p=await step();if(cardView(p)?.kind==="human-gate")break;for(const w of p.waves)await fulfill(w)}
  assert.equal(cardView(p).kind,"human-gate");assert.equal(cardView(p).signers.length,0);assert.ok(cardView(p).sealClaims.material.some(m=>m.package==="b"));const k=projectKeys(authorityView(await f.load(name))).find(k=>k.keyId===original);assert.equal(k.state,"active");assert.ok(k.item.scope.subjects.every(s=>s.package==="a"))
  const denied=await call(reviewer,["decide",...args(name),"--decision-id",cardView(p).decisionId,"--choice","1","--delegated"]);assert.equal(denied.code,"SEAL_SIGNER_UNRESOLVED");await respond(cardView(p));assert.equal((await step()).stop,"completed")
})


test("精确撤回条款原文与检查名可以不同；实际关联及独立证据缺一不可",async t=>{
  const f=await fixture(t),name="scope-meaning",obligation="必须核对兼容性报告中的全部字段",other="保留错误报告";await open(f,name,["--replace",js({acceptance:[obligation,other]})]);const p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"],[{name:"format-check",result:"fail"}]));const failed=(await f.raw(["gate",...args(name)])).failures[0].failure
  const change={failure:failed,field:"intent.acceptance",obligation,before:[obligation,other],after:[other],reason:"明确撤回此条款所要求的 format-check，不撤其他义务"}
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
  ok(await f.raw(["open","--name",name,"--objective","全流程","--raw-requirement","合成需求","--expert-review","skip"]));let p=await push(f,name,["--fixture-plan","a.md:research"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);p=await push(f,name);assert.equal(cardView(p).kind,"human-gate")
  const route=["route",...args(name),"--route","spec","--decision","run"],refresh=["refresh-artifacts",...args(name),"--reason","按用户方向刷新"]
  const first=ok(await f.raw(routeFirst?route:refresh)),other=await f.raw(routeFirst?refresh:route);assert.equal(other.code,"DECISION_PENDING",js(other));await answer(f,name,first,2)
  const second=ok(await f.raw(routeFirst?refresh:route));assert.notEqual(second.decisionId,first.decisionId);await answer(f,name,second,2);assert.ok((await f.raw(["run",...args(name)])).decisionId===cardView(p).decisionId)
})


test("明确实授刷新项及材料效果可直行，有限项只消费一次且不造答卡事实",async t=>{
  const f=await fixture(t),name="refresh-keys",access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"refresh",uses:1},{holder:"Lead",verb:"publishVersion",uses:1},{holder:"Lead",verb:"register",path:"a.md",kind:"code-review",effects:["replace"],uses:1}]}
  await open(f,name,["--access",js(access)]);const p=await push(f,name,["--fixture-plan","a.md:code-review"]);await writeFile(path.join(f.root,"a.md"),"v1");ok(await submit(f,name,p.waves[0],["a.md"]));await writeFile(path.join(f.root,"a.md"),"v2")
  const before=await f.load(name),cmd=["refresh-artifacts",...args(name),"--reason","获授本次材料替换"],result=ok(await f.raw(cmd));assert.ok(result.reportId||result.refresh?.reportId,js(result));const after=await f.load(name),ev=after.journal.findLast(e=>e.type==="report-committed")
  assert.equal(ev.detail.source.kind,"permission");assert.equal(ev.detail.authorizedEffects.length,3);assert.equal(after.journal.filter(x=>x.type==="decided").length,before.journal.filter(x=>x.type==="decided").length)
  const used=after.journal.filter(x=>x.type==="key-used"&&x.commit.id===ev.commit.id);assert.equal(used.length,3);assert.ok(used.every(u=>projectKeys(authorityView(after)).find(k=>k.keyId===u.detail.keys[0]).state==="spent"))
  await writeFile(path.join(f.root,"a.md"),"v3");const card=ok(await f.raw(cmd));assert.equal(card.kind,"artifact-refresh");assert.ok(card.facts.authority.required.filter(x=>x.change==="missing").length);await answer(f,name,card,2)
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
  const wrong={...after,writable:[...after.writable,"a-third.md:code-review"]},negative=ok(await f.raw(["plan",...args(name),"--packages",js([wrong,view.packages[1]])]));assert.equal(negative.kind,"package-edit");assert.ok(negative.facts.authority.required.filter(x=>x.change==="missing").some(k=>k.verb==='changeContract'&&k.targets.some(target=>target.subject?.includes('writable'))));await answer(f,name,negative,2)
  const ready=await f.load(name),decisions=ready.journal.filter(e=>e.type==="decided").length,result=ok(await f.raw(["plan",...args(name),"--packages",js([after,view.packages[1]])]));assert.equal(result.changed,true);assert.notEqual(result.kind,"package-edit")
  const committed=await f.load(name),e=committed.journal.findLast(x=>x.type==="package-resources-committed"),used=committed.journal.filter(x=>x.type==="key-used"&&x.commit.id===e.commit.id)
  assert.deepEqual(committed.packages[0].writable,after.writable);assert.equal(committed.journal.filter(e=>e.type==="decided").length,decisions);assert.equal(used.length,2);assert.ok(projectKeys(authorityView(committed)).filter(k=>k.item.verb==="changeContract").every(k=>k.state==="spent"));assert.equal(stageProjection(committed).blocked.size,2)
})

for(const verb of ["dispatch","submit"])test("派波欠权的 run/gate/dispatch 计划一致且不造派单："+verb,async t=>{
  const f=await fixture(t),name="wave-authority",spec={presets:[{name:"stage-work"},{name:"stage-progress"}],exclude:[{holder:verb==="dispatch"?"Lead":"Owner",verb,package:null}]}
  await open(f,name,["--access",js(spec)]);const denied=await push(f,name,["--fixture-plan","a.md:code-review"]);assert.equal(denied.stop,"awaiting-user");assert.equal(denied.code,"AUTH_KEY_REQUIRED");assert.equal(denied.waves?.length??0,0);assert.equal(denied.requestedAction.action,"dispatch")
  const before=await f.load(name),run=await f.raw(["run",...args(name)]),gate=await f.raw(["gate",...args(name)]);assert.equal(run.actionPlan,undefined);assert.equal(gate.actionPlan,undefined);assert.deepEqual(run.missingKeys,denied.missingKeys);assert.deepEqual(gate.missingKeys,denied.missingKeys);assert.ok(run.missingKeys.some(k=>k.verb===verb));assert.equal(before.journal.filter(e=>e.type==="dispatched").length,0)
  assert.equal((await f.load(name)).journal.length,before.journal.length);const nextSpec={...spec,exclude:[],items:[]},card=ok(await f.raw(["intent",...args(name),"--access",js(nextSpec)]));await answer(f,name,card);const resumed=await push(f,name);assert.equal(resumed.waves.length,1);assert.equal(resumed.stop,null)
})

for(const terminal of [false,true])test("签封已就绪但缺推进钥匙时不冒进，补权不重签封条："+(terminal?"完成":"走边"),async t=>{
  const workflow=terminal?undefined:{stages:[{id:"research",label:"研究",outputs:["research"],teamScene:"research"},{id:"design",label:"设计",outputs:["design"],teamScene:"design"}],edges:[{from:"research",to:"design",outcome:"pass"}],terminalStages:["design"],gates:[{stage:"research",gateId:"research-approval",requirement:"required",artifactKind:"research"}]}
  const f=await fixture(t,workflow?{workflow,policy:{...FIX_POLICY,scenes:{research:{core:false},design:{core:false}}}}:{}),name="edge-authority",spec={presets:[{name:"stage-work"}],...(terminal?{}:{successors:[{from:"research",to:"design",outcome:"pass",writable:["design.md:design"]}]})}
  let card;if(terminal){card=(await soloConverged(f,name,['--access',js(spec)])).card}else{
    ok(await f.raw(["open","--name",name,"--objective","两阶段","--raw-requirement","合成原话","--expert-review","skip","--access",js(spec)]));let p=await push(f,name,["--fixture-plan","a.md:research"]);await writeFile(path.join(f.root,"a.md"),"a");ok(await submit(f,name,p.waves[0],["a.md"]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey);card=cardView((await push(f,name)))
  }
  const signed=await answer(f,name,card),before=await f.load(name),gate=ok(await f.raw(["gate",...args(name)])),run=ok(await f.raw(["run",...args(name)])),dispatch=await push(f,name)
  assert.equal(gate.passed,true);assert.equal(gate.preHumanReady,true);assert.equal(gate.sealRecord?.sealId,before.journal.findLast(e=>e.type==="seal-issued")?.detail.sealId);assert.equal(run.next,undefined);assert.equal(run.receipt.disposition,"STOP");assert.equal(dispatch.stop,"awaiting-user");assert.equal(gate.actionPlan,undefined);assert.deepEqual(gate.missingKeys,run.missingKeys);assert.deepEqual(dispatch.missingKeys,run.missingKeys);assert.equal(dispatch.requestedAction.action,terminal?"complete":"advance");assert.equal(dispatch.missingKeys[0].verb,"advance");assert.equal((await f.load(name)).journal.length,before.journal.length)
  const grant={...spec,items:[{holder:"Lead",verb:"advance",outcome:terminal?"complete":"pass",uses:1}]},i=ok(await f.raw(["intent",...args(name),"--access",js(grant)]));await answer(f,name,i);const allowed=await f.raw(["gate",...args(name)]);assert.equal(allowed.passed,true);assert.equal(allowed.sealRecord?.sealId,before.journal.findLast(e=>e.type==="seal-issued")?.detail.sealId);assert.equal(allowed.authorization.status,"allow")
  const resumed=await push(f,name);if(terminal)assert.equal(resumed.stop,"completed");else assert.equal(resumed.stage,"design");const after=await f.load(name),transition=after.journal.find(e=>e.type===(terminal?"task-completed":"stage-advanced"));assert.ok(transition);assert.ok(after.journal.some(e=>e.type==="key-used"&&e.detail.verb==="advance"&&e.commit.id===transition.commit.id));assert.equal(after.journal.filter(e=>e.type==="seal-issued").length,1)
})


for(const recovery of [false,true])for(const relevant of [false,true])test("两类包卡冻结实际权限增撤；"+(recovery?"恢复":"普通编辑")+"／"+(relevant?"相关变化拒绝":"旁包变化不影响"),async t=>{
  const f=await fixture(t),name="grant-effect-card",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","等待修订范围"]))
  const ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a"),candidate=plan.map(x=>x.id==="a"?{...x,writable:[...x.writable,"a-extra.md:code-review"]}:x)
  const command=["plan",...args(name),"--packages",js(candidate),...(recovery?["--resolve-blocked",js({package:"a",action:"retry",reason:"实际候选范围"}),"--blocked-ref",ref.ref]:[])]
  const card=ok(await f.raw(command));assert.equal(card.kind,recovery?"package-recovery":"package-edit");const preview=card.ledger?.facts.authority.grantChanges;assert.equal(preview.add.length,2);assert.ok(preview.add.every(x=>x.item.resource.address[0]==="a-extra.md"));assert.equal(preview.revoke.length,0)
  const spec={presets:[{name:"stage-work"},{name:"stage-progress"}],exclude:[{holder:"Owner",verb:"unlist",package:relevant?"a":"b",path:relevant?"a-extra.md":"b.md",kind:"code-review"}]};const i=ok(await f.raw(["intent",...args(name),"--access",js(spec)]));await answer(f,name,i)
  const before=await f.load(name),check=await f.raw(["run",...args(name)]),listed=[...(check.pendingDecisions??[]),...(check.staleDecisions??[])].find(x=>x.decisionId===card.decisionId)
  if(relevant){assert.ok(listed?.blockers?.some(b=>b.code==="STALE_GRANT_EFFECTS"),js(check));const denied=await f.raw(["decide",...args(name),"--decision-id",card.decisionId,"--choice","1"]);assert.equal(denied.code,"DECISION_STALE");assert.equal((await f.load(name)).journal.length,before.journal.length);await answer(f,name,card,2);assert.deepEqual((await f.load(name)).packages,before.packages);const replacement=ok(await f.raw(command));assert.equal(replacement.ledger?.facts.authority.grantChanges.add.length,1);await answer(f,name,replacement)}else{assert.ok(!listed?.blockers?.some(b=>b.code==="STALE_GRANT_EFFECTS"));await answer(f,name,card)}
  const committed=await f.load(name),e=committed.journal.findLast(x=>x.type==="package-resources-committed"),actual=committed.journal.filter(x=>x.type==="grant-issued"&&x.commit?.id===e.commit.id).flatMap(x=>x.detail.items)
  assert.ok(committed.packages[0].writable.includes("a-extra.md:code-review"));assert.equal(actual.length,relevant?1:2);assert.ok(actual.every(x=>x.item.resource.address[0]==="a-extra.md"));assert.equal(stageProjection(committed).blocked.has("a"),!recovery);assert.equal(stageProjection(committed).blocked.has("b"),true)
})

test("仅变更共享包顺序的恢复卡取消零效果、确认原子记录顺序及目标解阻",async t=>{
  const f=await fixture(t),name="topology-retry",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","受阻"]))
  const state=await f.load(name),candidate=[...state.packages].reverse(),ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a"),command=["plan",...args(name),"--packages",js(candidate),"--resolve-blocked",js({package:"a",action:"retry",reason:"实际调整顺序后重试"}),"--blocked-ref",ref.ref]
  const cancel=ok(await f.raw(command));assert.equal(cancel.ledger?.facts.effect.delta.changes.length,0);assert.ok(cancel.ledger?.facts.effect.delta.topology);assert.deepEqual(cancel.ledger?.facts.authority.grantChanges.add,[]);await answer(f,name,cancel,2)
  let cold=await f.load(name);assert.deepEqual(cold.packages,state.packages);assert.equal(stageProjection(cold).blocked.size,2)
  const confirm=ok(await f.raw(command));await answer(f,name,confirm);cold=await f.load(name);const e=cold.journal.findLast(x=>x.type==="package-resources-committed"),resolved=cold.journal.findLast(x=>x.type==="blocked-resolved");assert.deepEqual(cold.packages,candidate);assert.equal(e.detail.delta.changes.length,0);assert.ok(e.detail.delta.topology);assert.equal(e.commit.id,resolved.commit.id);assert.ok(cold.journal.some(x=>x.type==="decided"&&x.detail.decisionId===confirm.decisionId&&x.commit.id===e.commit.id))
  assert.equal(stageProjection(cold).blocked.has("a"),false);assert.equal(stageProjection(cold).blocked.has("b"),true);await rm(path.join(cold.root,"packages.json"));const rebuilt=await f.load(name);assert.deepEqual(rebuilt.packages,candidate);assert.equal(stageProjection(rebuilt).blocked.has("b"),true)
})


test("恢复缩限卡冻结被撤销的具体钥匙及父来源；已先撤销一项后原卡失效",async t=>{
  const f=await fixture(t),name="revoke-preview",plan=packages("a","b");plan[0].writable.push("a-extra.md:code-review");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","待缩限重试"]))
  const ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a"),candidate=plan.map(x=>x.id==="a"?{...x,writable:["a.md:code-review"]}:x),cmd=["plan",...args(name),"--packages",js(candidate),"--resolve-blocked",js({package:"a",action:"retry",reason:"缩限后重试"}),"--blocked-ref",ref.ref]
  const card=ok(await f.raw(cmd)),preview=card.ledger?.facts.authority.grantChanges;assert.equal(preview.remove.length,2);assert.equal(preview.revoke.length,2);assert.ok(preview.revoke.every(k=>k.batchId&&k.keyId&&k.item.resource.address[0]==="a-extra.md"))
  const [first,second]=preview.revoke,access={presets:[{name:"stage-work"},{name:"stage-progress"}],revoke:[first.keyId]},grant=ok(await f.raw(["intent",...args(name),"--access",js(access)]));await answer(f,name,grant)
  const state=await f.load(name),denied=await f.raw(["decide",...args(name),"--decision-id",card.decisionId,"--choice","1"]);assert.equal(denied.code,"DECISION_STALE");assert.equal((await f.load(name)).journal.length,state.journal.length);await answer(f,name,card,2)
  const replacement=ok(await f.raw(cmd));assert.equal(replacement.ledger?.facts.authority.grantChanges.revoke.length,1);assert.equal(replacement.ledger?.facts.authority.grantChanges.revoke[0].keyId,second.keyId);await answer(f,name,replacement)
  const cold=await f.load(name),effect=cold.journal.findLast(e=>e.type==="package-resources-committed");assert.deepEqual(cold.packages[0].writable,["a.md:code-review"]);assert.ok(cold.journal.some(e=>e.type==="key-revoked"&&e.detail.keyId===second.keyId&&e.commit.id===effect.commit.id));assert.equal(cold.journal.filter(e=>e.type==="key-revoked"&&e.detail.keyId===first.keyId).length,1)
})

test("直接人授包含新增权限的完整实际效果才免卡；不能只认领写界变化",async t=>{
  const f=await fixture(t),name="direct-grant-effects",plan=packages("a","b");await open(f,name);ok(await f.call(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name)
  for(const w of p.waves)ok(await f.raw(["deliver",...args(name),"--key",w.dispatchKey,"--outcome","blocked","--summary","等待授权"]))
  const candidate=plan.map(x=>x.id==="a"?{...x,writable:[...x.writable,"a-extra.md:code-review"]}:x),command=["plan",...args(name),"--packages",js(candidate)],old=await f.load(name),after={...old.packages[0],writable:candidate[0].writable},claim={changes:[{id:"a",after}],topology:null,scopeChanges:[]}
  const incomplete={quote:"同意改包范围",fields:{packageEdit:claim}},card=ok(await f.raw([...command,"--user-direction",js(incomplete)]));assert.equal(card.kind,"package-edit");assert.equal(card.ledger?.facts.authority.grantChanges.add.length,2);await answer(f,name,card,2)
  const full={quote:"明确同意扩大写界及所示两项实际权限",fields:{"packages[a].writable":candidate.find(p=>p.id==="a").writable,permissionClaims:card.facts.authority.permissionClaims}},before=await f.load(name),result=ok(await f.raw([...command,"--user-direction",js(full)]));assert.equal(result.changed,true);assert.notEqual(result.kind,"package-edit");const committed=await f.load(name);assert.equal(committed.journal.filter(e=>e.type==="decided").length,before.journal.filter(e=>e.type==="decided").length);assert.equal(committed.journal.findLast(e=>e.type==="package-resources-committed").detail.source.kind,"caller-reported")
})


test("同一文件的不同恢复值界分别授予和消费，同值界冲突拒绝",async t=>{
  const f=await fixture(t),name="version-keys",file="a.md";await open(f,name);const wave=(await push(f,name,["--fixture-plan",file+":code-review"])).waves[0],sources=[]
  for(const value of ["第一版","第二版","第三版"]){await writeFile(path.join(f.root,file),value);const r=ok(await submit(f,name,wave,[file]));sources.push(r.reportId+"@"+r.ver)}
  const base={holder:"Lead",verb:"restore",path:file,kind:"code-review",uses:1},current={...base,mode:"current"},history={...base,mode:"history",source:sources[0]},access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[current,history]},intent=spec=>f.raw(["intent",...args(name),"--access",js(spec)]),journal=()=>f.load(name).then(v=>v.journal)
  const before=await journal(),conflict=await intent({...access,items:[...access.items,{...history,uses:2}]});assert.equal(conflict.code,"AUTH_ITEM_INVALID");assert.ok((await journal()).slice(before.length).every(e=>e.type==="intent-prepared"),"非法候选不授予或消费任何钥匙")
  const card=ok(await intent({...access,items:[...access.items,history]}));await answer(f,name,card);const keys=()=>f.load(name).then(v=>projectKeys(authorityView(v)).filter(k=>k.item.verb==="restore")),initial=await keys();assert.equal(initial.length,2);assert.equal(new Set(initial.map(k=>k.keyId)).size,2)
  const restore=["restore","--fixture-confirm",...args(name),"--path",file];await writeFile(path.join(f.root,file),"待恢复");const original=await journal(),denied=await f.raw([...restore,"--source",sources[1]]);assert.equal(denied.code,"AUTH_KEY_REQUIRED");assert.deepEqual(await journal(),original);assert.equal(await readFile(path.join(f.root,file),"utf8"),"待恢复")
  ok(await f.raw([...restore,"--source",sources[0]]));assert.equal(await readFile(path.join(f.root,file),"utf8"),"第一版");assert.equal((await keys()).find(k=>k.item.scope.mode==="history").state,"spent");assert.equal((await keys()).find(k=>k.item.scope.mode==="current").state,"active")
  ok(await f.raw(restore));assert.equal(await readFile(path.join(f.root,file),"utf8"),"第三版");assert.ok((await keys()).every(k=>k.state==="spent"));const after=await f.load(name);assert.equal(after.journal.filter(e=>e.type==="artifact-restored").length,2);const baseline=stageProjection(after).material.get(null).report;assert.equal(baseline.reportId+"@"+baseline.ver,sources[2]);assert.equal((await f.raw([...restore,"--source",sources[0]])).code,"AUTH_KEY_REQUIRED")
})


// 真实原生文件系统：POSIX 的反斜杠不是目录分隔符，冒号不是盘符语法。
test("原生文件名从准备、授权到收单和当前恢复始终使用同一地址",async t=>{
  const f=await fixture(t),name="native-files",files=path.sep==="\\"?["docs/a.md","literal.md","other.md"]:["docs/a.md","docs\\a.md","C:relative.md"],plan=packages("a","b","c").map((p,i)=>({...p,writable:[(i===0?"docs/":files[i])+":code-review"]}));await open(f,name)
  ok(await f.raw(["plan",...args(name),"--packages",js(plan)]));const prepared=ok(await f.raw(["dispatch-plan",...args(name)]));assert.equal(prepared.stop,"awaiting-user");await answer(f,name,cardView(prepared));const {waves}=await push(f,name);assert.equal(waves.length,3);await mkdir(path.join(f.root,"docs"),{recursive:true})
  for(const [i,id] of ["a","b","c"].entries()){const file=files[i];await writeFile(path.join(f.root,file),id);ok(await submit(f,name,waves.find(w=>w.package===id),[file]))}
  const loaded=await f.load(name);assert.deepEqual(loaded.artifacts.items.map(x=>x.path).sort(),[...files].sort());const rows=projectKeys(authorityView(loaded)).filter(k=>k.item.verb==="register"&&k.item.resource.address[2]==="b");assert.ok(rows.some(k=>k.item.resource.address[0]===files[1]));
  const spec={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"restore",path:files[1],kind:"code-review",mode:"current",uses:1}]};const card=ok(await f.raw(["intent",...args(name),"--access",js(spec)]));await answer(f,name,card);await writeFile(path.join(f.root,files[1]),"偏离");ok(await f.raw(["restore","--fixture-confirm",...args(name),"--path",files[1]]));assert.equal(await readFile(path.join(f.root,files[0]),"utf8"),"a");assert.equal(await readFile(path.join(f.root,files[1]),"utf8"),"b");assert.equal(await readFile(path.join(f.root,files[2]),"utf8"),"c")
})

test("缺省 dependsOn 与空数组同值，单卡恢复取消及独立刷新后可重签和冷重放",async t=>{
  const f=await fixture(t),name="default-deps",plan=packages("a","b").map(({dependsOn,...p})=>p);await open(f,name);ok(await f.raw(["plan",...args(name),"--packages",js(plan)]));const p=await push(f,name),a=p.waves.find(w=>w.package==="a"),b=p.waves.find(w=>w.package==="b");await writeFile(path.join(f.root,"b.md"),"乙旧版");ok(await submit(f,name,b,["b.md"]));ok(await f.raw(["deliver",...args(name),"--key",a.dispatchKey,"--outcome","blocked","--summary","等待具体要求"]));const before=await f.load(name),ref=(await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a").ref,next=plan.map(p=>p.id==="a"?{...p,done:["新验收"]}:p),command=["plan",...args(name),"--packages",js(next),"--resolve-blocked",js({package:"a",action:"retry",reason:"实际新要求"}),"--blocked-ref",ref];assert.ok(before.packages.every(p=>Array.isArray(p.dependsOn)&&!p.dependsOn.length));const recovery=ok(await f.raw(command));assert.equal(recovery.kind,"package-recovery");assert.equal(recovery.ledger?.facts.effect.delta.changes.length,1);assert.equal(recovery.ledger?.facts.effect.delta.changes[0].id,"a");assert.deepEqual(recovery.ledger?.facts.effect.delta.changes[0].before.dependsOn,[])
  await writeFile(path.join(f.root,"b.md"),"乙新版");const refresh=ok(await f.raw(["refresh-artifacts",...args(name),"--package","b","--reason","实际新版"]));await answer(f,name,recovery,2);await answer(f,name,refresh);const current=await f.load(name);assert.deepEqual(current.packages,before.packages);assert.equal((await f.raw(["run",...args(name)])).blockedPackages.find(x=>x.package==="a").ref,ref)
  const replacement=ok(await f.raw(command));assert.notEqual(replacement.decisionId,recovery.decisionId);await answer(f,name,replacement);await rm(path.join(current.root,"packages.json"),{force:true});const cold=await f.load(name);assert.deepEqual(fixtureTexts(cold.packages[0].done),["新验收"]);assert.deepEqual(cold.packages[0].dependsOn,[]);assert.deepEqual(cold.packages[1],before.packages[1]);assert.equal(stageProjection(cold).blocked.has("a"),false);assert.equal(stageProjection(cold).material.get("b").report.origin,"user-authorized-lead-refresh")
})


test("已修复并复评的检查随原材料暂时失效；恢复同版不造发布或新轮次",async t=>{
  const f=await fixture(t),name="repaired-material",file="a.md",access={presets:[{name:"stage-work"},{name:"stage-progress"}],items:[{holder:"Lead",verb:"restore",path:file,kind:"code-review",mode:"current",uses:1}]};await open(f,name,["--access",js(access)]);let p=await push(f,name,["--fixture-plan",file+":code-review"]);await writeFile(path.join(f.root,file),"v1");ok(await submit(f,name,p.waves[0],[file],[{name:"lint",result:"fail"}]));p=await push(f,name);assert.equal(p.waves[0].kind,"respond");await writeFile(path.join(f.root,file),"v2");ok(await submit(f,name,p.waves[0],[file],[{name:"lint",result:"pass"}]));p=await push(f,name);await review(f,name,p.waves[0].dispatchKey)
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

test("刷新候选非法入参零写；在途限制从准备、查询到原卡确认同源且可恢复",async t=>{
  const f=await fixture(t),name="refresh-inflight",file="a.md",prep=["refresh-artifacts",...args(name),"--reason","实际候选"],scope="docs/";await open(f,name);const wave=(await push(f,name,["--fixture-plan",file+":code-review","--fixture-plan",scope+":code-review"])).waves[0];await writeFile(path.join(f.root,file),"v1");ok(await submit(f,name,wave,[file]));const p=await push(f,name),reviewer=p.waves[0];assert.equal(reviewer.role,"challenger");const before=await f.load(name),journal=()=>readFile(path.join(before.root,"journal.jsonl"),"utf8"),checkpoint=await journal()
  for(const [value,rule] of [["{","json-syntax"],["null","json-shape"],["[1]","json-shape"],[js([file,file]),"refresh-paths"],[js(["docs/missing.md"]),"refresh-file"]]){const denied=await f.raw([...prep,"--paths-json",value]);assert.equal(denied.code,"USAGE",js(denied));assert.ok(denied.issues.some(i=>i.flag==="--paths-json"&&i.rule===rule),js(denied));assert.ok(denied.fix);assert.equal(await journal(),checkpoint)}
  const card=ok(await f.raw(prep)),blocker=card.blockers.find(b=>b.code==="REVIEW_INFLIGHT");assert.ok(blocker);assert.deepEqual(blocker.dispatchKeys,[reviewer.dispatchKey]);assert.equal(card.readiness,"暂不能确认");const issued=await journal();assert.equal((await f.raw(prep)).decisionId,card.decisionId);const state=ok(await f.raw(["run",...args(name)])),found=state.pendingDecisions.find(c=>c.decisionId===card.decisionId);assert.deepEqual(found.blockers.find(b=>b.code==="REVIEW_INFLIGHT"),card.pendingDecisions.find(c=>c.decisionId===card.decisionId).blockers.find(b=>b.code==="REVIEW_INFLIGHT"));const refused=await f.raw(["decide",...args(name),"--decision-id",card.decisionId,"--choice","1"]);assert.equal(refused.code,"USAGE");assert.ok(refused.issues.some(i=>i.rule==="refresh-inflight"));assert.equal(await journal(),issued);assert.deepEqual((await f.load(name)).artifacts.items,before.artifacts.items)
  await review(f,name,reviewer.dispatchKey);const able=ok(await f.raw(["run",...args(name)])).pendingDecisions.find(c=>c.decisionId===card.decisionId);assert.equal(able.readiness,"确认时重验");assert.ok(!(able.blockers??[]).some(b=>b.code==='REVIEW_INFLIGHT'));const result=await answer(f,name,card),committed=await f.load(name);assert.equal(committed.artifacts.items[0].reportRef,result.refresh.reportId);assert.notEqual(result.refresh.reportId,before.artifacts.items[0].reportRef);const next=ok(await f.raw(prep));await writeFile(path.join(f.root,file),"更新又变化");const stale=await f.raw(["decide",...args(name),"--decision-id",next.decisionId,"--choice","1"]);assert.equal(stale.code,"DECISION_STALE");assert.deepEqual((await f.load(name)).artifacts.items,committed.artifacts.items);await answer(f,name,next,2)
})


test("活动帮助只导航单资源卡、旧任务只读及现行拒绝恢复",async t=>{
  const f=await fixture(t),help=(...argv)=>tw(["help",...argv],{projectRoot:f.root,userRulesRoot:null});const [intent,decide,lead]=await Promise.all([help("intent"),help("decide"),help("lead","decision")]);for(const result of [intent,decide,lead]){assert.equal(result.ok,true);assert.equal(result.complete,true)}
  const {K1,K6,K9}=lead.navigation;assert.match(K1,/keyseal\/1：2=意图合同；1=刷新、包编辑、包恢复/);assert.match(K6,/单张资源卡.*effect\.planChanges.*before\/after.*order.*scopeChanges.*authority/);assert.doesNotMatch(K6,/delta\.changes|grantChanges/);assert.match(K6,/确认一次原子同批提交.*仅解除绑定目标 blocked/);assert.match(K6,/取消不提交资源.*不消费钥匙.*不解阻/);assert.match(K9,/history-only 旧任务只读.*另名.*重新授权/);assert.match(lead.confirmationFactsHint,/history-only.*旧任务.*只读/)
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
  p=await push(f,name);assert.equal(p.stop,"awaiting-user");assert.equal(cardView(p).expertWait.technical,"need-more-evidence");assert.deepEqual(cardView(p).choices.map(c=>c.label),["结束任务"])
  const prep=["refresh-artifacts",...args(name),"--retake",cardView(p).decisionId,"--reason","用户要求补跑原结构核对","--evidence",js({paths:[],checks:["结构核对"]})],request=ok(await f.raw(prep))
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
  await open(f,name,["--access",js(access)]);ok(await f.raw(["plan",...args(name),"--path","a.md"]));const w=(await push(f,name)).waves[0]
  await writeFile(path.join(f.root,"a.md"),bytes);ok(await submit(f,name,w,["a.md"]));await writeFile(path.join(f.root,"a.md"),dirty)
  const task=await f.load(name),journal=()=>readFile(path.join(task.root,"journal.jsonl"),"utf8"),checkpoint=await journal(),restore=["restore",...args(name),"--path","a.md"]
  const p=await f.raw(restore);assert.equal(p.code,"RESTORE_CONFIRM_REQUIRED");assert.equal(p.receipt.effect,"observed");assert.equal(p.target.status,"different");assert.equal(p.target.digest,digestBytes(dirty));assert.equal(p.target.size,dirty.length);assert.equal(p.digest,digestBytes(bytes));assert.equal(p.size,bytes.length);assert.equal(p.authority.required.filter(r=>r.change==="missing").length,0)
  assert.equal(await journal(),checkpoint);assert.deepEqual(await readFile(path.join(f.root,"a.md")),dirty)
  for(const extra of [["--list","--confirm"],["--confirm","false"],["--confirm","--confirm"]])assert.equal((await f.raw([...restore,...extra])).code,"USAGE")
  await writeFile(path.join(f.root,"a.md"),"不同前像");assert.equal((await f.raw([...restore,"--source",p.source,"--fixture-confirm"])).code,"AUTH_KEY_REQUIRED");assert.equal(await journal(),checkpoint)
  await writeFile(path.join(f.root,"a.md"),dirty);const actualPreview=await f.raw([...restore,"--source",p.source]);ok(await f.raw([...restore,"--source",p.source,"--confirm","--preview-token",actualPreview.previewToken]));assert.deepEqual(await readFile(path.join(f.root,"a.md")),bytes)
  const done=await journal();assert.equal((await f.raw(restore)).target.status,'same');assert.equal((await f.raw([...restore,'--source',p.source,'--confirm','--preview-token',actualPreview.previewToken])).receipt.effect,'replayed');assert.equal(await journal(),done)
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
  ok(await call(['retire', ...args(name),'--wave',wave.waveId,'--reason','实际终止该次未完回应']))
  const checkpoint=await f.load(name)
  for(const cmd of ['status','gate']){const observed=ok(await call([cmd,name]));assert.equal(observed.receipt.effect,'observed');assert.equal(observed.receipt.disposition,'STOP');assert.ok(observed.blockers.some(b=>b.code==='WRITER_SAFETY_UNKNOWN'&&b.evidence.some(x=>x.dispatchKey===wave.dispatchKey)));assert.doesNotMatch(JSON.stringify(observed),/tw release-writer|--quote|promptFull/)}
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
  const p=await push(f,name);assert.equal(p.stop,'awaiting-user');assert.ok(cardView(p).expertWait);return {f,name,wait:cardView(p),waves,expert}
}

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
  const old=w;ok(await f.raw(['deliver',...args(name),'--key',w.dispatchKey,'--outcome','blocked','--summary','真实核验前置尚未齐','--no-checks']))
  p=await push(f,name);assert.equal(p.stop,'awaiting-user');assert.deepEqual(p.waves,[]);assert.ok(cardView(p).blockedPackages.some(b=>b.package==='a'))
  const stopped=await f.load(name);for(const cmd of ['status','gate']){const observed=ok(await f.raw([cmd,name]));assert.ok(observed.blockers.some(b=>JSON.stringify(b.evidence).includes(req.decisionId)));assert.equal(observed.receipt.disposition,'STOP');assert.equal(observed.next,undefined)}assert.equal((await f.load(name)).journal.length,stopped.journal.length)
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
  p=await push(f,name);const wait=cardView(p);assert.equal(wait.expertWait.technical,'need-more-evidence')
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
  const before=await f.load(name),p=await push(f,name);assert.equal(p.stop,'awaiting-user');assert.equal(p.waves?.length??0,0)
  if(limit){assert.equal(cardView(p).kind,'round-limit');assert.ok(cardView(p).roundLimit.retakeRequests.some(x=>x===prep.decisionId||x.requestId===prep.decisionId));assert.deepEqual(cardView(p).roundLimit.exhausted.map(r=>r.package),['a']);assert.equal(cardView(p).roundLimit.exhausted[0].limit,1);await answer(f,name,cardView(p),cardView(p).choices.find(c=>c.label==='追加一轮').n)}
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
  assert.equal(preview.code,'RESTORE_CONFIRM_REQUIRED');assert.equal(preview.receipt.effect,'observed');assert.equal(preview.receipt.disposition,'RECOVER');assert.ok(preview.receipt.blockers.some(b=>b.code==='AUTH_KEY_REQUIRED'));assert.ok(preview.receipt.blockers.some(b=>b.code==='WRITER_SAFETY_UNKNOWN'));assert.deepEqual(preview.writerSafety.inflightKeys,[writer.dispatchKey]);assert.equal((await f.raw([...cmd,'--fixture-confirm'])).code,'WRITER_SAFETY_UNKNOWN')
  assert.equal((await f.load(name)).journal.length,before.journal.length);assert.equal(await readFile(path.join(f.root,'a.md'),'utf8'),'实际待修字节')
})


// 已结单波的公共 retire 必须拒绝；历史事实回退仍须保留原未完成选择。
test('U3 返工：已完成选择的报告被权威作废回退时，不把曾经交过当永久完成',async t=>{
  const f=await fixture(t),name='selection-rollback';await open(f,name);ok(await f.raw(['plan',...args(name),'--path','a.md','--path','b.md']));const first=(await push(f,name)).waves[0]
  for(const file of ['a.md','b.md'])await writeFile(path.join(f.root,file),'先前材料 '+file);ok(await submit(f,name,first,['a.md','b.md']))
  const p=await push(f,name);ok(await f.raw(['review',...args(name),'--key',p.waves[0].dispatchKey,'--recommendation','rework','--summary','只改 a','--findings',js([{severity:'blocker',statement:'核对 a',disposition:'must-fix',scope:{kind:'all-covered'}}])]))
  ok(await f.raw(['plan',...args(name),'--path','a.md']));const w=(await push(f,name)).waves[0];ok(await submit(f,name,w,['a.md','b.md']))
  assert.equal((await f.raw(['retire','--fixture-retire', ...args(name),'--wave',w.waveId,'--reason','不能作废已结波'])).code,'RETIRE_SETTLED_WAVE')
  const {ownerScopeState,ownerScopeForDispatch}=await import('../runtime-v3/domain/owner-scope.mjs'),task=await f.load(name),completed=ownerScopeState(task);assert.ok(completed.selection.completed);assert.equal(completed.outstanding,null)
  // 仅对已有事实做领域回放的替身测试，不在生产新增已结波作废入口。
  const rolled={...task,journal:[...task.journal,{seq:task.journal.at(-1).seq+1,type:'dispatch-superseded',detail:{waveId:w.waveId,reason:'合成历史作废事实'}}]}
  const after=ownerScopeState(rolled);assert.equal(after.selection.completed,null);assert.equal(after.stale,false);assert.deepEqual(after.baseVersion,{reportId:'deliver-'+first.dispatchKey,ver:1});assert.deepEqual(ownerScopeForDispatch(rolled).writeNow,[{path:'a.md',artifactKind:'code-review'}]);assert.equal(after.selection.ref,completed.selection.ref)
})


// 直接检查对象，不能先 stringify 再掩盖 undefined 自有键。
function assertLosslessPublic(value,label){
  function walk(v,p){if(v&&typeof v==='object')for(const key of Object.keys(v)){assert.notEqual(v[key],undefined,label+' '+p+'.'+key+' 不应有 undefined 自有键');walk(v[key],p+'.'+key)}}
  walk(value,'$');assert.deepEqual(JSON.parse(JSON.stringify(value)),value,label+' 必须无损往返');return value
}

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

// 外壳重构验收只用公共调用，区别于上面刻意核权威原件的领域回归。
async function shellFixture(t,name,{extra=[],core=true,project}={}){
 const root=project??await makeProject();const {tw:publicTw}=await import('../runtime-v3/cli.mjs');const {fixtureRefArguments}=await import("./support/v3-fixtures.mjs");const call=async(cmd,...rest)=>assertLosslessPublic(await publicTw(await fixtureRefArguments([cmd,...(['open','models'].includes(cmd)?[]:['--task',name]),...rest],{projectRoot:root}),{projectRoot:root}),cmd);
 const journal=async()=>JSON.parse('['+(await readFile(path.join(taskRoot(root,name),'journal.jsonl'),'utf8')).trim().split('\n').join(',')+']');
 const open=await call('open','--name',name,'--objective','合成任务 🎯：逐项核验','--entry','code-review','--raw-requirement','真实合成要求，保留字面 \" 与 🎯。',...(core?[]:['--expert-review','skip']),...extra);assert.equal(open.ok,true,js(open));
 const card=async(kind,cmd='dispatch-plan',...params)=>{const r=await call(cmd,...params),c=r.pendingDecisions?.find(x=>x.kind===kind);assert.ok(c,js(r));return {r,c}};
 const decide=async c=>{const result=await call('decide','--decision-id',c.decisionId,'--choice','1');assert.equal(result.ok,true,js(result));return result};
 const plan=async(packs=null)=>{const r=await call('plan',...(packs?['--packages',js(packs)]:['--path','a.md']));assert.equal(r.ok,true,js(r));return r};
 const start=async(packs=null)=>{await plan(packs);await decide((await card('intent')).c);const r=await call('dispatch-plan','--json');assert.ok(r.waves?.length,js(r));return r.waves};
 const deliver=async(w,paths=[],checks=[],outcome='delivered')=>call('deliver','--key',w.dispatchKey,'--summary','本次实际交付','--outcome',outcome,'--paths-json',js(paths),'--checks',js(checks));
 return {root,call,journal,card,decide,plan,start,deliver};
}
function publicSize(t,views){const actual=views.map(([label,r])=>{assertLosslessPublic(r,label);const text=js(r),utf16=text.length,utf8=Buffer.byteLength(text,'utf8');if(utf16>12288||utf8>12288)t.diagnostic(js(r.pendingDecisions?.map(c=>({kind:c.kind,bytes:Buffer.byteLength(js(c)),facts:Object.fromEntries(Object.entries(c.facts).map(([k,v])=>[k,Buffer.byteLength(js(v)??"","utf8")])),missing:c.facts.missing?.map(m=>m.label),changes:c.facts.diff?.changes?.map(m=>m.label)}))));assert.ok(utf16<=12288&&utf8<=12288,label+' UTF16='+utf16+' UTF8='+utf8);return {label,utf16,utf8}});t.diagnostic(js(actual));return actual}
function privateFactsAbsent(text,journal){for(const e of journal){for(const id of [e.detail?.taskInstance,e.detail?.changeId,e.detail?.batchId,e.detail?.sealId,...(e.detail?.items??[]).flatMap(k=>[k.keyId,k.parentKeyRef])])if(typeof id==='string'&&/^[a-f0-9]{8}-/.test(id))assert.ok(!text.includes(id),'不应出现私有标识 '+e.type)}for(const key of ['taskInstance','intakeSnapshot','resourceBinding','grantRefs','changeId','authorRefs','parentKeyRef','humanGrantRef','signingKeyRef'])assert.ok(!text.includes('"'+key+'"'),'不可暴露 '+key)}

test('外壳 V/L：标准三包的初卡、查询、在途、提交、独审、人工门公共卡无镜像与内部 UUID',async t=>{
 const f=await shellFixture(t,'shell-public'),packs=packages('alpha','beta','gamma'),views=[];await f.plan(packs);
 const {r:first,c}=await f.card('intent');views.push(['首次授权',first],['只读状态',await f.call('status')],['只读门禁',await f.call('gate')]);
 assert.equal(first.card,undefined);assert.equal(first.human,undefined);assert.equal(first.decisionId,undefined);assert.equal(first.pendingDecisions.length,1);assert.equal(first.needsDecisionId,true);assert.deepEqual(c.choices.map(x=>Object.keys(x)),c.choices.map(()=>['n','label','desc']));await f.decide(c);
 const wave=await f.call('dispatch-plan','--json');assert.equal(wave.waves.length,3);for(const w of wave.waves){assert.equal(w.briefVersion,1);assert.equal(w.promptFull,undefined);assert.equal(w.promptDigest,createHashForTest(w.prompt))}
 const status=await f.call('status');views.push(['三单在途',status]);assert.equal(status.inflight.length,3);assert.ok(status.inflight.every(x=>!x.prompt&&x.key));for(const w of wave.waves){await writeFile(path.join(f.root,w.package+'.md'),'真实 bytes 🎯');const r=await f.deliver(w,[w.package+'.md'],[{name:'复核 '+w.package,result:'pass'}]);assert.equal(r.accepted,true,js(r));assert.equal(r.manifest,undefined);views.push(['成员交付',r]);privateFactsAbsent(w.prompt,await f.journal())}
 for(const role of ['challenger','expert']){const next=await f.call('dispatch-plan','--json'),w=next.waves[0];assert.equal(w.role,role);privateFactsAbsent(w.prompt,await f.journal());const r=await f.call('review','--key',w.dispatchKey,...(role==='expert'?['--technical','accept','--because','实际核验','--confidence','high','--next','请验收']:['--recommendation','accept','--summary','独立核验']));assert.equal(r.accepted,true,js(r));views.push([role,r])}
 const human=await f.card('human-gate');views.push(['人工门',human.r],['门禁待答',await f.call('gate')]);assert.equal(human.c.facts.acceptance.material.length,3);assert.equal(human.r.card,undefined);for(const [label,r] of views){assert.equal(r.viewVersion,1,label);privateFactsAbsent(js(r),await f.journal())}publicSize(t,views);
 const completed=await f.decide(human.c);assert.equal(completed.receipt.disposition,'STOP');assert.equal((await f.call('dispatch-plan')).stop,'completed')
});
function createHashForTest(text){return createHash("sha256").update(text).digest("hex")}

test('外壳 L：超长合法用户正文完整进入生产公开渲染，尾部不截断',async t=>{const f=await shellFixture(t,'shell-long');const text='字面正文 🎯 \" '.repeat(6500)+'唯一尾端：必须完整保留';const change=await f.call('intent','--raw-requirement',text);assert.equal(change.ok,true,js(change));await f.plan();const {r,c}=await f.card('intent');assert.equal(c.facts.contract.rawRequirement,text);assert.ok(js(r).length>49985);assert.equal(JSON.parse(js(r)).pendingDecisions[0].facts.contract.rawRequirement,text)});

test('外壳 I：同一报告同时列齐越界、两个合法缺失文件、重复检查和坏证据，零材料提交',async t=>{const f=await shellFixture(t,'shell-issues');const w=(await f.start([{id:'a',writable:['a.md:code-review','b.md:code-review'],done:['完成']}]))[0],before=await f.journal();const r=await f.call('deliver','--key',w.dispatchKey,'--outcome','delivered','--summary','合成','--path','../outside.md','--path','a.md','--path','b.md','--pass-check','x','--not-run-check','x','--check-scope-evidence',js([{item:1,basis:''},{item:2,basis:42,conclusion:'pass'}]));assert.equal(r.ok,false);const text=js(r.issues);for(const expected of ['outside.md','a.md','b.md','检查只能一条','checkScopeEvidence[0]','checkScopeEvidence[1]'])assert.ok(text.includes(expected),expected+' '+text);assert.equal(r.receipt.effect,'not-applied');assert.deepEqual(await f.journal(),before);assert.equal((await fsPromises.readdir(path.join(taskRoot(f.root,'shell-issues'),'snapshots'))).length,0)});

test('外壳 R/A：凭据绑定真实字节与普通权限；旧凭据拒绝，恢复重试及归档 manifest 只重显',async t=>{const name='shell-recover',f=await shellFixture(t,name,{core:false,extra:['--access',js({presets:[{name:'stage-work'},{name:'stage-progress'}],items:[{holder:'Lead',verb:'restore',path:'a.md',kind:'code-review',uses:1},{holder:'Lead',verb:'archive',form:'partial',uses:1}]})]});const w=(await f.start())[0],file=path.join(f.root,'a.md'),saved=Buffer.from([0,255,3]),pre=Buffer.from([5,0,254]);await writeFile(file,saved);ok(await f.deliver(w,['a.md']));await writeFile(file,pre);await fsPromises.chmod(file,0o755);const before=await f.journal(),p=await f.call('restore','--path','a.md');assert.equal(p.target.mode,0o755);assert.equal(p.target.resultMode,0o755);assert.equal(p.receipt.effect,'observed');assert.equal((await f.call('restore','--path','a.md','--confirm')).ok,false);await fsPromises.chmod(file,0o644);assert.equal((await f.call('restore','--path','a.md','--confirm','--preview-token',p.previewToken)).code,'PREVIEW_STALE');assert.deepEqual(await readFile(file),pre);assert.deepEqual(await f.journal(),before);const q=await f.call('restore','--path','a.md'),args=['--path','a.md','--confirm','--preview-token',q.previewToken];const r=await f.call('restore',...args);assert.equal(r.ok,true,js(r));assert.deepEqual(await readFile(file),saved);assert.equal((await fsPromises.stat(file)).mode&0o777,0o644);const j=await f.journal(),replay=await f.call('restore',...args);assert.equal(replay.receipt.effect,'replayed');assert.deepEqual(await f.journal(),j);const arc=await f.call('archive');assert.equal(arc.form,'partial');assert.equal(arc.files[0].path,'a.md');assert.equal(arc.files[0].kind,'code-review');assert.equal((await f.call('archive','--confirm')).ok,false);const ar=await f.call('archive','--confirm','--preview-token',arc.previewToken);assert.equal(ar.ok,true,js(ar));assert.equal((await f.call('archive','--confirm','--preview-token',arc.previewToken)).receipt.effect,'replayed');assert.deepEqual(await readFile(file),saved) });

test('外壳 R：权威日志未提交自动回退，回退失败仅留一个任务暂停，其他任务仍可写',async t=>{const name='shell-rollback',f=await shellFixture(t,name,{core:false,extra:['--access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'restore',path:'a.md',kind:'code-review'}]})]});const w=(await f.start())[0],file=path.join(f.root,'a.md'),journal=path.join(taskRoot(f.root,name),'journal.jsonl'),marker=path.join(taskRoot(f.root,name),'restore.pending'),original=Buffer.from([0,252,2]),pre=Buffer.from([5,0,254]);await writeFile(file,original);ok(await f.deliver(w,['a.md']));await writeFile(file,pre);await fsPromises.chmod(file,0o755);let p=await f.call('restore','--path','a.md'),before=await f.journal();const rename=fsPromises.rename;const realFile=await fsPromises.realpath(file);let failRollback=false,product=0;fsPromises.rename=async(src,dst,...rest)=>{if(dst===journal)throw Object.assign(Error('合成日志故障'),{code:'EIO'});if(dst===realFile&&++product>1&&failRollback)throw Object.assign(Error('合成回退故障'),{code:'EIO'});return rename(src,dst,...rest)};syncBuiltinESMExports();try{let r=await f.call('restore','--path','a.md','--confirm','--preview-token',p.previewToken);assert.equal(r.code,'RESTORE_ROLLED_BACK',js(r));assert.equal(r.receipt.effect,'not-applied');assert.deepEqual(await readFile(file),pre);assert.equal((await fsPromises.stat(file)).mode&0o777,0o755);await assert.rejects(fsPromises.lstat(marker),{code:'ENOENT'});assert.deepEqual(await f.journal(),before);p=await f.call('restore','--path','a.md');failRollback=true;product=0;r=await f.call('restore','--path','a.md','--confirm','--preview-token',p.previewToken);assert.equal(r.code,'RESTORE_PENDING',js(r));assert.equal(r.receipt.effect,'unknown');await fsPromises.lstat(marker)}finally{fsPromises.rename=rename;syncBuiltinESMExports()}const raw=await readFile(marker);for(const [cmd,...args] of [['roles','--set','owner=fx/other'],['intent','--objective','不同'],['dispatch-plan'],['archive','--confirm','--preview-token','pv1-'+'0'.repeat(64)]])assert.equal((await f.call(cmd,...args)).code,'RESTORE_PENDING',cmd);assert.deepEqual(await readFile(marker),raw);assert.ok((await f.call('status')).receipt.blockers.some(b=>b.code==='RESTORE_PENDING'));const {tw:publicTw}=await import('../runtime-v3/cli.mjs');assert.equal((await publicTw(['open','--name','another','--objective','独立任务','--entry','code-review','--raw-requirement','r'],{projectRoot:f.root})).ok,true)});

// 未发证词与补映射不能拿报告作者或“没有 ACK”代替真实原投递事实。
test('外壳 W：终端零接收者开波，部分已交单在退役时补原映射，逐单未发证明只排除该写者',async t=>{const name='shell-retire',f=await shellFixture(t,name,{core:false}),w=await f.start(packages('a','b'));await writeFile(path.join(f.root,'a.md'),'原材料');ok(await f.deliver(w[0],['a.md']));const before=await f.journal(),wave=w[0].waveId,A=w[0].dispatchKey,B=w[1].dispatchKey,retire=(rows)=>f.call('retire','--wave',wave,'--reason','原计划停止',...(rows?['--user-direction',js({quote:'Human 核实甲原接收者与乙实际未发送，终止该波',fields:{retire:{wave,reason:'原计划停止',unmapped:rows}}})]:[]));const denied=await retire();assert.equal(denied.code,'RETIRE_EVIDENCE_REQUIRED',js(denied));assert.deepEqual(await f.journal(),before);const a={key:A,agent:'original-session-a',basis:'原投递器自身保存的完整冻结正文与唯一地址对账一致'},b={key:B,neverSent:true,basis:'原投递器核对这单从未转发且没有待送项'};assert.equal((await retire([a,{...b,basis:'没有 ACK'}])).ok,false);assert.deepEqual(await f.journal(),before);assert.equal((await retire([{key:A,neverSent:true,basis:'错误认领'},b])).ok,false);const r=await retire([a,b]);assert.equal(r.ok,true,js(r));assert.ok(r.writerSafety.conflicts.some(x=>x.dispatchKey===A&&x.sessionId===a.agent));assert.ok(r.writerSafety.undelivered.some(x=>x.dispatchKey===B));const after=await f.journal(),last=after.findLast(e=>e.type==='dispatch-superseded');assert.ok(after.some(e=>e.type==='registry-committed'&&e.commit.id===last.commit.id&&e.detail.registry.mappings[A]===a.agent));assert.equal(after.filter(e=>e.type==='report-committed').length,before.filter(e=>e.type==='report-committed').length);const late=await f.deliver(w[1],[],[],'blocked');assert.equal(late.ok,false);assert.ok((await f.journal()).some(e=>e.type==='writer-activity'&&e.detail.key===B));const replay=await retire();assert.ok(replay.writerSafety.conflicts.some(x=>x.dispatchKey===B)) });


test('外壳 V/L/C：标准三包刷新与包变更同存，失效分列且权限差额按实际 register/unlist 认领',async t=>{const f=await shellFixture(t,'shell-multicard',{core:false}),plan=packages('a','b','c'),waves=await f.start(plan),views=[];for(const w of waves){await writeFile(path.join(f.root,w.package+'.md'),'合成 '+w.package);ok(await f.deliver(w,[w.package+'.md']))}await writeFile(path.join(f.root,'a.md'),'真实变化');const refresh=await f.card('artifact-refresh','refresh-artifacts','--package','a','--reason','原材料更新需重审');views.push(['刷新',refresh.r]);const next=structuredClone(plan);next[1].writable.push('b-extra.md:code-review');const edit=await f.card('package-edit','plan','--packages',js(next));views.push(['刷新与包变更同存',edit.r]);assert.equal(edit.r.pendingDecisions.length,2);assert.equal(new Set(edit.r.pendingDecisions.map(c=>c.decisionId)).size,2);const claims=edit.c.facts.authority.permissionClaims;assert.ok(claims.some(row=>row.op==='add'&&row.verb==='register'));assert.ok(claims.some(row=>row.op==='add'&&row.verb==='unlist'));const before=await f.journal();const cancel=await f.call('decide','--decision-id',edit.c.decisionId,'--choice','2');assert.equal(cancel.ok,true,js(cancel));const partial={quote:'用户明确同意增加 b-extra 文件的实际写界但仅认领登记',fields:{'packages[b].writable':next[1].writable,permissionClaims:claims.filter(c=>!(c.op==='add'&&c.verb==='unlist'))}};const limited=await f.card('package-edit','plan','--packages',js(next),'--user-direction',js(partial));assert.ok(limited.c);assert.equal((await f.journal()).filter(e=>e.type==='package-resources-committed').length,before.filter(e=>e.type==='package-resources-committed').length);await f.call('decide','--decision-id',limited.c.decisionId,'--choice','2');const full=await f.call('plan','--packages',js(next),'--user-direction',js({quote:'用户明确准许增加 b-extra 文件的实际写界与登记、移出两项权限',fields:{'packages[b].writable':next[1].writable,permissionClaims:claims}}));assert.equal(full.ok,true,js(full));assert.ok(!full.pendingDecisions?.some(c=>c.kind==='package-edit'),js(full));await writeFile(path.join(f.root,'a.md'),'又变化');const state=await f.call('status');assert.ok(state.staleDecisions?.some(c=>c.decisionId===refresh.c.decisionId),js(state));views.push(['失效卡',state]);for(const [label,r] of views)privateFactsAbsent(js(r),await f.journal());publicSize(t,views)});


test('外壳 V：具名受托权限按实际持有人和完整值界区分，等价项保留目标集合',async t=>{const {permissionSummary}=await import('../runtime-v3/shell/public-view.mjs');const {actorRef,resourceRef,permissionItem}=await import('../runtime-v3/domain/keyseal.mjs'),instance='00000000-0000-4000-8000-000000000001';const row=(session,gate,uses=1)=>({holder:actorRef(instance,'Challenger',session),item:permissionItem('signSeal',resourceRef(instance,'gate',['code-review',gate],1),{}, {uses})});const grouped=permissionSummary([row('actual-a','gate-a'),row('actual-b','gate-a'),row('actual-a','gate-b'),row('actual-a','gate-a',2)]);assert.equal(grouped.length,3);assert.equal(grouped.find(r=>r.holder.sessionId==='actual-a'&&r.uses===1).targets.length,2);assert.ok(grouped.some(r=>r.holder.sessionId==='actual-b'));assert.ok(grouped.some(r=>r.holder.sessionId==='actual-a'&&r.uses===2));assert.ok(!js(grouped).includes(instance));const f=await shellFixture(t,'shell-signers',{extra:['--access',js({presets:[{name:'stage-work'},{name:'stage-progress'}],items:['actual-a','actual-b'].map(bindingRef=>({holder:'Challenger',verb:'signSeal',bindingRef,gate:'scoped-final-code-review',uses:1}))})]});await f.plan(packages('a','b','c'));const {r,c}=await f.card('intent');const signers=c.facts.permissions.filter(row=>row.verb==='signSeal');assert.deepEqual(signers.map(r=>r.holder.sessionId).sort(),['actual-a','actual-b']);publicSize(t,[['具名受托权益卡',r]])});

test('外壳 C/H：已知非法后继在 open 和 intent 写候选前收齐，合法未形成路径允许准备',async t=>{const {tw:raw}=await import('../runtime-v3/cli.mjs'),root=await makeProject({workflow:JSON.parse(await readFile(new URL('../workflow/definitions/engineering.json',import.meta.url),'utf8')),policy:JSON.parse(await readFile(new URL('../team-work/policies/default.json',import.meta.url),'utf8'))}),call=argv=>raw(argv,{projectRoot:root});const workflow=JSON.parse(await readFile(path.join(root,'workflow/definitions/engineering.json'),'utf8')),edge=workflow.edges.find(e=>e.from==='research'&&e.outcome==='pass');assert.ok(edge);const item={from:edge.from,to:edge.to,outcome:edge.outcome,writable:['../outside.md:design'],access:{items:[{holder:'Lead',verb:'not-a-verb'}]}},access=successors=>js({presets:[{name:'stage-work'},{name:'stage-progress'}],successors}),open=name=>['open','--name',name,'--objective','合成','--raw-requirement','r'];let refused=await call([...open('invalid-successor'),'--access',access([item])]);assert.equal(refused.code,'AUTH_ITEM_INVALID',js(refused));assert.equal(refused.receipt.effect,'not-applied');assert.ok(js(refused.issues).includes('writable'));assert.ok(js(refused.issues).includes('verb'));await assert.rejects(fsPromises.lstat(taskRoot(root,'invalid-successor')),{code:'ENOENT'});const valid={...item,writable:['future-plan.md:design'],access:{presets:[{name:'stage-work'}],items:[{holder:'Owner',verb:'register',path:'future-plan.md',kind:'design'}]}};assert.equal((await call([...open('valid-successor'),'--access',access([valid])])).ok,true);const dir=taskRoot(root,'valid-successor'),before=await readFile(path.join(dir,'journal.jsonl'));const nested={...valid,access:{items:[{holder:'Owner',verb:'register',path:'not-in-range.md',kind:'design'}]}};refused=await call(['intent','--task','valid-successor','--access',access([nested])]);assert.equal(refused.code,'AUTH_ITEM_INVALID',js(refused));assert.match(js(refused.issues),/写界不包含/);assert.deepEqual(await readFile(path.join(dir,'journal.jsonl')),before);await assert.rejects(fsPromises.lstat(path.join(root,'future-plan.md')),{code:'ENOENT'})});

test('外壳 I：坏材料、未知旁包物理归属、重复义务与独立报告权限一次拒绝，不读取未核归属内容',async t=>{const name='shell-all-validation',f=await shellFixture(t,name,{core:false}),waves=await f.start(packages('a','b')),a=waves.find(w=>w.package==='a');await writeFile(path.join(f.root,'a.md'),'合成内容');await fsPromises.symlink('a.md',path.join(f.root,'b.md'));const {loadTask}=await import('../runtime-v3/store.mjs'),{FIX_WORKFLOW,FIX_POLICY}=await import('./support/v3-fixtures.mjs'),task=await loadTask(f.root,name,{workflow:FIX_WORKFLOW,policy:FIX_POLICY});const grant=projectKeys(authorityView(task)).find(k=>k.holder.bindingRef===a.dispatchKey&&k.item.verb==='submit');assert.ok(grant);await commitRecipe(task,[{type:'key-revoked',detail:{keyId:grant.keyId,source:{kind:'caller-reported',quote:'合成测试中 Human 明确撤销该报告权限'}}}]);const before=await f.journal(),realA=await fsPromises.realpath(path.join(f.root,'a.md')),open=fsPromises.open;let readA=0;fsPromises.open=async(file,...args)=>{if(path.resolve(String(file))===realA||path.resolve(String(file))===path.join(f.root,'a.md'))readA++;return open(file,...args)};syncBuiltinESMExports();try{const r=await f.call('deliver','--key',a.dispatchKey,'--outcome','delivered','--summary','真实','--path','a.md','--path','../outside','--pass-check','x','--fail-check','x','--check-scope-evidence',js([{item:999,basis:''}]));assert.equal(r.ok,false,js(r));for(const needle of ['b.md','outside','checkScopeEvidence','AUTH_KEY_REQUIRED'])assert.ok(js(r.issues).includes(needle),needle+js(r));assert.ok(r.issues.some(i=>i.rule==='report-authority'));assert.equal(readA,0);assert.equal(r.receipt.effect,'not-applied');assert.deepEqual(await f.journal(),before)}finally{fsPromises.open=open;syncBuiltinESMExports()}});

test('外壳 A：归档父目录换位使旧凭据失效；原授权已提交未发布可以同凭据续用且只耗一次权',async t=>{const name='shell-archive-identity',f=await shellFixture(t,name,{core:false,extra:['--access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'archive',form:'partial',uses:1}]})]}),w=(await f.start())[0];await writeFile(path.join(f.root,'a.md'),'材料');ok(await f.deliver(w,['a.md']));const parent=path.join(f.root,'.team-work/archive'),old=parent+'-old';await mkdir(parent);const p=await f.call('archive'),before=await f.journal();await fsPromises.rename(parent,old);await mkdir(parent);assert.equal((await f.call('archive','--confirm','--preview-token',p.previewToken)).code,'PREVIEW_STALE');assert.deepEqual(await f.journal(),before);const q=await f.call('archive'),dest=path.join(await fsPromises.realpath(parent),name),rename=fsPromises.rename;fsPromises.rename=async(src,dst,...rest)=>{if(dst===dest)throw Object.assign(Error('合成发布故障'),{code:'EIO'});return rename(src,dst,...rest)};syncBuiltinESMExports();try{const failed=await f.call('archive','--confirm','--preview-token',q.previewToken);assert.equal(failed.ok,false);assert.ok(['partial','unknown'].includes(failed.receipt.effect));assert.ok((await f.journal()).some(e=>e.type==='archive-authorized'))}finally{fsPromises.rename=rename;syncBuiltinESMExports()}const committed=await f.journal(),r=await f.call('archive','--confirm','--preview-token',q.previewToken);assert.equal(r.ok,true,js(r));const log=(await readFile(path.join(parent,name,'journal-summary.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);assert.equal(log.filter(e=>e.type==='archive-authorized').length,1);assert.equal(log.filter(e=>e.type==='key-used'&&e.detail.operationRef===committed.find(e=>e.type==='archive-authorized').detail.source.choiceRef).length,1);assert.equal(await readFile(path.join(parent,name,'artifacts/a.md'),'utf8'),'材料')});

test('外壳 R：Missing 前像新建普通 0600，已证同批落定后的异常不倒回或二次耗权',async t=>{const name='shell-missing-and-commit',f=await shellFixture(t,name,{core:false,extra:['--access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'restore',path:'a.md',kind:'code-review',uses:1}]})]}),w=(await f.start())[0],file=path.join(f.root,'a.md'),journal=path.join(taskRoot(f.root,name),'journal.jsonl'),bytes=Buffer.from([0,252,255]);await writeFile(file,bytes);ok(await f.deliver(w,['a.md']));await rm(file);const p=await f.call('restore','--path','a.md');assert.equal(p.target.status,'missing');assert.equal(p.target.resultMode,0o600);const rename=fsPromises.rename;let once=false;fsPromises.rename=async(src,dst,...rest)=>{const r=await rename(src,dst,...rest);if(dst===journal&&!once){once=true;throw Object.assign(Error('日志已 rename 后合成错误'),{code:'EIO'})}return r};syncBuiltinESMExports();try{const r=await f.call('restore','--path','a.md','--confirm','--preview-token',p.previewToken);assert.equal(r.ok,true,js(r));assert.equal(r.receipt.effect,'committed')}finally{fsPromises.rename=rename;syncBuiltinESMExports()}assert.deepEqual(await readFile(file),bytes);assert.equal((await fsPromises.stat(file)).mode&0o777,0o600);const j=await f.journal();assert.equal(j.filter(e=>e.type==='artifact-restored').length,1);assert.equal((await f.call('restore','--path','a.md','--confirm','--preview-token',p.previewToken)).receipt.effect,'replayed');assert.deepEqual(await f.journal(),j)});


test('外壳 W：原合法绑定会话跨阶段迟报只记活动并失效解除，陌生或错父来路零写',async t=>{
 const name='late-stage-shell',workflow={entry:'research',terminalStages:['test'],gates:[],stages:[{id:'research',label:'实施',teamScene:'code-review',outputs:['source']},{id:'test',label:'测试',teamScene:'code-review',outputs:['source']}],edges:[{from:'research',to:'test',outcome:'pass'}]},root=await makeProject({workflow}),config=JSON.parse(process.env.TW_DSH_CONFIG),parent='original-lead',owner='original-owner';const {tw:raw,executeDispatchCommand}=await import('../runtime-v3/cli.mjs'),{withDispatchInvocation}=await import('../runtime-v3/domain/caller-context.mjs');const term=argv=>raw(argv,{projectRoot:root}),native=(id,parentSession,argv)=>withHostInvocation({sessionId:id,parentSession,cwd:root},config,()=>raw(argv,{projectRoot:root})),lead=argv=>native(parent,null,argv),a=['--task',name],j=async()=>JSON.parse('['+(await readFile(path.join(taskRoot(root,name),'journal.jsonl'),'utf8')).trim().split('\n').join(',')+']');
 const opened=await lead(['open','--name',name,'--objective','跨阶段实际工作','--raw-requirement','合成真实要求','--expert-review','skip','--access',js({presets:[{name:'stage-work'},{name:'stage-progress'}],successors:[{from:'research',to:'test',outcome:'pass',writable:['same.md:source']}]})]);assert.equal(opened.ok,true,js(opened));assert.equal((await lead(['plan',...a,'--path','same.md'])).ok,true);let p=await term(['dispatch-plan',...a]);assert.ok(p.pendingDecisions[0]);assert.equal((await lead(['decide',...a,'--decision-id',p.pendingDecisions[0].decisionId,'--choice','1'])).ok,true);p=await term(['dispatch-plan',...a]);const old=p.waves[0].dispatchKey,oldWave=p.waves[0].waveId;assert.equal((await term(['agent-map',...a,'--key',old,'--agent',owner])).ok,true);assert.equal((await lead(['retire',...a,'--wave',oldWave,'--reason','原会话停止'])).ok,true);assert.equal((await lead(['release-writer',...a,'--key',old,'--quote','已核实该原会话实际停写','--reason','允许原范围下一波'])).ok,true);
 p=await term(['dispatch-plan',...a]);const current=p.waves[0].dispatchKey;await writeFile(path.join(root,'same.md'),'实际材料');assert.equal((await term(['deliver',...a,'--key',current,'--outcome','delivered','--summary','完成','--path','same.md'])).ok,true);p=await term(['dispatch-plan',...a]);const c=p.waves[0].dispatchKey;assert.equal((await term(['review',...a,'--key',c,'--recommendation','accept','--summary','独立核验'])).ok,true);p=await term(['dispatch-plan',...a]);assert.equal(p.stage,'test',js(p));let before=await j(),submission=['deliver',...a,'--key',old,'--outcome','blocked','--summary','迟到活动'];for(const [id,pid] of [[owner,'wrong-parent'],['stranger',parent]]){assert.equal((await native(id,pid,submission)).code,'AUTH_ACTOR_INVALID');assert.deepEqual(await j(),before)}const r=await native(owner,parent,submission);assert.equal(r.ok,false);assert.equal(r.receipt.effect,'committed',js(r));assert.equal(r.receipt.disposition,'STOP');const after=await j();assert.equal(after.length,before.length+1);assert.equal(after.at(-1).type,'writer-activity');assert.equal(after.at(-1).detail.sessionId,owner);const state=await term(['status',...a]);assert.ok(state.inflight?.some(row=>row.writerSafety?.conflicts?.some(x=>x.dispatchKey===old))||state.writerSafety?.conflicts?.some(x=>x.dispatchKey===old),js(state));assert.equal(after.filter(e=>e.type==='report-committed').length,before.filter(e=>e.type==='report-committed').length)
});

test('外壳 A：发布完成后清理异常保留两边，冷重试不猜删除或二次消费',async t=>{const name='shell-archive-both',f=await shellFixture(t,name,{core:false,extra:['--access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'archive',form:'partial',uses:1}]})]}),w=(await f.start())[0];await writeFile(path.join(f.root,'a.md'),'材料');ok(await f.deliver(w,['a.md']));const p=await f.call('archive'),active=taskRoot(f.root,name),remove=fsPromises.rm;fsPromises.rm=async(target,...args)=>{if(path.resolve(String(target))===path.resolve(active))throw Object.assign(Error('合成清理中断'),{code:'EIO'});return remove(target,...args)};syncBuiltinESMExports();try{const r=await f.call('archive','--confirm','--preview-token',p.previewToken);assert.equal(r.ok,false);assert.ok(['partial','unknown'].includes(r.receipt.effect),js(r));}finally{fsPromises.rm=remove;syncBuiltinESMExports()};const before=await f.journal();assert.equal((await f.call('archive','--confirm','--preview-token',p.previewToken)).code,'ARCHIVE_INCOMPLETE');assert.deepEqual(await f.journal(),before);assert.equal(await readFile(path.join(f.root,'.team-work/archive',name,'artifacts/a.md'),'utf8'),'材料');assert.equal(await readFile(path.join(f.root,'a.md'),'utf8'),'材料')});

test('外壳 R：真实独立进程替换后退出，冷读单任务暂停，预览不给继续确认出口',async t=>{const name='shell-crash',f=await shellFixture(t,name,{core:false,extra:['--access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'restore',path:'a.md',kind:'code-review'}]})]}),w=(await f.start())[0],file=path.join(f.root,'a.md');await writeFile(file,Buffer.from([1,0,255]));ok(await f.deliver(w,['a.md']));await writeFile(file,Buffer.from([2,0,254]));await fsPromises.chmod(file,0o755);const p=await f.call('restore','--path','a.md'),realFile=await fsPromises.realpath(file),cli=new URL('../runtime-v3/cli.mjs',import.meta.url).href,{spawnSync}=await import('node:child_process');const source='import fs from "node:fs/promises";import {syncBuiltinESMExports} from "node:module";import {tw} from '+js(cli)+';const original=fs.rename;fs.rename=async(s,d,...a)=>{const r=await original(s,d,...a);if(d==='+js(realFile)+')process.exit(77);return r};syncBuiltinESMExports();await tw('+js(['restore','--task',name,'--path','a.md','--confirm','--preview-token',p.previewToken])+',{projectRoot:'+js(f.root)+'})';const child=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',env:{...process.env}});assert.equal(child.status,77,child.stdout+child.stderr);const marker=path.join(taskRoot(f.root,name),'restore.pending'),saved=await readFile(marker),q=await f.call('status');assert.ok(q.receipt.blockers.some(b=>b.code==='RESTORE_PENDING'));const preview=await f.call('restore','--path','a.md');assert.equal(preview.receipt.disposition,'RECOVER',js(preview));assert.equal((await f.call('dispatch-plan')).code,'RESTORE_PENDING');assert.deepEqual(await readFile(marker),saved);assert.equal((await fsPromises.readdir(taskRoot(f.root,name))).filter(f=>f==='restore.pending').length,1) });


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
  views.push(['三包恢复',recovery.r]);assert.equal(recovery.c.facts.effect.action,'retry');assert.ok(recovery.c.facts.authority.permissionClaims.some(x=>x.verb==='register'))
  privateFactsAbsent(js(recovery.r),await f.journal())
  const e=await shellFixture(t,'shell-expert-wait')
  for(const w of await e.start(plan)){await writeFile(path.join(e.root,w.package+'.md'),'合成产物');ok(await e.deliver(w,[w.package+'.md']))}
  let w=(await e.call('dispatch-plan')).waves[0]
  ok(await e.call('review','--key',w.dispatchKey,'--recommendation','accept','--summary','非作者已核验'))
  w=(await e.call('dispatch-plan')).waves[0]
  ok(await e.call('review','--key',w.dispatchKey,'--technical','need-more-evidence','--form','ready','--because','缺少实际检查依据','--confidence','high','--next','补齐指定检查'))
  const wait=await e.card('technical-review');views.push(['Expert 待决',wait.r]);privateFactsAbsent(js(wait.r),await e.journal())
  const retake=await e.call('refresh-artifacts','--package','a','--retake',wait.c.decisionId,'--evidence',js({paths:['a.md'],checks:['结构检查']}),'--reason','用户要求补齐点名证据')
  assert.equal(retake.ok,true,js(retake));views.push(['重新取证',retake]);privateFactsAbsent(js(retake),await e.journal());publicSize(t,views)
});

test('外壳 V/L：标准三包轮额、义务调整及原会话换模',async t=>{
  const {FIX_POLICY}=await import('./support/v3-fixtures.mjs'),plan=packages('a','b','c'),views=[]
  const root=await makeProject({policy:{...FIX_POLICY,maxAutonomousRounds:1}})
  const f=await shellFixture(t,'shell-round-card',{project:root,core:false,extra:['--replace',js({acceptance:['必须核对结构','保持制品可读']})]})
  for(const w of await f.start(plan)){
    await writeFile(path.join(f.root,w.package+'.md'),'合成产物');ok(await f.deliver(w,[w.package+'.md'],w.package==='a'?[{name:'结构检查',result:'fail'}]:[]))
  }
  const failure=(await f.call('gate')).failures.find(x=>x.name==='结构检查').failure
  const c=(await f.call('dispatch-plan')).waves[0];ok(await f.call('review','--key',c.dispatchKey,'--recommendation','rework','--summary','结构须修正','--findings',js([{severity:'risk',statement:'结构须修正',disposition:'must-fix',scope:{kind:'packages',ids:['a']},failure:1}])))
  const limit=await f.card('round-limit');views.push(['轮次上限',limit.r]);assert.deepEqual(limit.c.facts.roundLimit.exhausted.map(x=>x.package),['a']);privateFactsAbsent(js(limit.r),await f.journal())
  const change={failure,field:'intent.acceptance',obligation:'必须核对结构',reason:'明确撤回此实际义务'}
  const adjustment=await f.card('intent','intent','--replace',js({acceptance:['保持制品可读']}),'--check-scope-changes',js([change]));views.push(['义务调整',adjustment.r]);privateFactsAbsent(js(adjustment.r),await f.journal())
  const m=await shellFixture(t,'shell-model-card',{core:false})
  for(const w of await m.start(plan)){
    ok(await m.call('agent-map','--key',w.dispatchKey,'--agent','original-'+w.package));await writeFile(path.join(m.root,w.package+'.md'),'合成产物');ok(await m.deliver(w,[w.package+'.md']))
  }
  const review=(await m.call('dispatch-plan')).waves[0];ok(await m.call('review','--key',review.dispatchKey,'--recommendation','rework','--summary','甲需修订','--findings',js([{severity:'risk',statement:'甲需修订',disposition:'must-fix',scope:{kind:'packages',ids:['a']}}])))
  const models=await m.card('package-edit','plan','--packages',js(plan.map(p=>p.id==='a'?{...p,model:{provider:'fx-senior',modelName:'fx-senior'}}:p)));views.push(['再授权',models.r]);await m.decide(models.c)
  const fresh=await m.card('model-change');views.push(['换模',fresh.r]);assert.equal(fresh.c.facts.modelChange.sessionId,'original-a');assert.ok(fresh.c.facts.modelChange.fromModelRef);privateFactsAbsent(js(fresh.r),await m.journal());publicSize(t,views)
});


test('外壳 V/L：标准三包的实际路线选择及只读门禁',async t=>{
  const {tw:raw}=await import('../runtime-v3/cli.mjs')
  const name='shell-route-card',kind='code-review',workflow={stages:[{id:'research',teamScene:'code-review',outputs:[kind],route:{feature:'e2e',defaultOutcome:'skip-e2e',onExplicit:{run:'run-e2e',skip:'skip-e2e'}}},{id:'e2e',teamScene:'code-review',outputs:[kind]},{id:'finish',teamScene:'code-review',outputs:[kind]}],edges:[{from:'research',to:'e2e',outcome:'run-e2e'},{from:'research',to:'finish',outcome:'skip-e2e'}],terminalStages:['finish','e2e'],gates:[]}
  const root=await makeProject({workflow}),call=(cmd,...params)=>raw([cmd,...(cmd==='open'?[]:['--task',name]),...params],{projectRoot:root})
  const p=await call('open','--name',name,'--objective','核对实际分叉','--raw-requirement','明确需要核对适用性','--expert-review','skip','--route-requests',js([{stage:'research',feature:'e2e',values:['skip']}]))
  assert.equal(p.ok,true,js(p));ok(await call('plan','--packages',js(packages('a','b','c'))));const init=await call('dispatch-plan');ok(await call('decide','--decision-id',init.pendingDecisions[0].decisionId,'--choice','1'))
  const owners=(await call('dispatch-plan')).waves;assert.equal(owners.length,3)
  for(const w of owners){await writeFile(path.join(root,w.package+'.md'),'合成产物');ok(await call('deliver','--key',w.dispatchKey,'--outcome','delivered','--summary','真实登记','--path',w.package+'.md'))}
  const review=(await call('dispatch-plan')).waves[0];ok(await call('review','--key',review.dispatchKey,'--recommendation','accept','--summary','实际独立核验'))
  const waiting=await call('dispatch-plan');assert.equal(waiting.stop,'awaiting-user');assert.equal(waiting.route,'e2e')
  const choice=await call('route','--route','e2e','--decision','skip','--basis','已核 a.md 中的实际适用性说明')
  const card=choice.pendingDecisions.find(c=>c.kind==='route-choice');assert.ok(card,js(choice));assert.equal(card.facts.routeSelection.choice,'skip');assert.equal(card.facts.routeSelection.basis,'已核 a.md 中的实际适用性说明');assert.equal(choice.needsDecisionId,true)
  const gate=await call('gate');assert.equal(gate.receipt.disposition,'STOP');assert.equal(gate.next,undefined);const j=(await readFile(path.join(taskRoot(root,name),'journal.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);for(const v of [waiting,choice,gate])privateFactsAbsent(js(v),j);publicSize(t,[['路线受阻',waiting],['路线确认',choice],['含路线卡门禁',gate]])
});

test('外壳 A：发布后目录已不是原暂存对象时不得删除活动根',async t=>{
  const name='shell-archive-stage-changed',f=await shellFixture(t,name,{core:false,extra:['--access',js({presets:[{name:'stage-work'}],items:[{holder:'Lead',verb:'archive',form:'partial',uses:1}]})]})
  const w=(await f.start())[0];await writeFile(path.join(f.root,'a.md'),'真实材料');ok(await f.deliver(w,['a.md']))
  const parent=path.join(f.root,'.team-work/archive');await mkdir(parent);const dest=path.join(await fsPromises.realpath(parent),name),original=dest+'-original',rename=fsPromises.rename,p=await f.call('archive')
  fsPromises.rename=async(src,dst,...args)=>{const result=await rename(src,dst,...args);if(dst===dest){await rename(dest,original);await mkdir(dest)}return result};syncBuiltinESMExports()
  try{const r=await f.call('archive','--confirm','--preview-token',p.previewToken);assert.equal(r.code,'ARCHIVE_VERIFY_FAILED');assert.equal(r.receipt.effect,'partial');assert.equal((await f.journal()).filter(e=>e.type==='archive-authorized').length,1);assert.equal(await readFile(path.join(original,'artifacts/a.md'),'utf8'),'真实材料')}finally{fsPromises.rename=rename;syncBuiltinESMExports()}
  assert.equal(await readFile(path.join(f.root,'a.md'),'utf8'),'真实材料')
});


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

for(const core of [true,false])test('外壳 V/L：真实三包人工门的冻结登记、检查及'+(core?'独审和裁决':'仅独审')+'业务事实',async t=>{
  const name=core?'shell-seal-review-core':'shell-seal-review-skip',f=await shellFixture(t,name,{core}),owners=await f.start(packages('a','b','c')),ownerReceipts=[]
  for(const w of owners){await writeFile(path.join(f.root,w.package+'.md'),'原材料 '+w.package);ownerReceipts.push(ok(await f.deliver(w,[w.package+'.md'],[{name:'检查 '+w.package,result:'pass'}])))}
  let w=(await f.call('dispatch-plan')).waves[0];assert.equal(w.role,'challenger');const challenger=ok(await f.call('review','--key',w.dispatchKey,'--summary','原非作者独审结论 🎯','--recommendation','accept'))
  let expert;if(core){w=(await f.call('dispatch-plan')).waves[0];assert.equal(w.role,'expert');expert=ok(await f.call('review','--key',w.dispatchKey,'--technical','accept','--because','真实技术裁决依据','--confidence','high','--next','同意验收'))}
  const {r,c}=await f.card('human-gate'),facts=c.facts.acceptance;assert.deepEqual(facts.deliveries.map(d=>[d.reportId,d.ver,d.role,d.summary,d.outcome]),ownerReceipts.map(r=>[r.reportId,r.ver,'owner','本次实际交付','delivered']));assert.equal(facts.material.length,3);assert.deepEqual(facts.checks.map(x=>x.result),['pass','pass','pass'])
  assert.deepEqual(facts.reviews.map(r=>[r.role,r.reportId,r.ver,r.recommendation]),[['challenger',challenger.reportId,challenger.ver,'accept'],...(core?[['expert',expert.reportId,expert.ver,'accept']]:[])]);assert.equal(facts.reviews[0].summary,'原非作者独审结论 🎯');if(core)assert.deepEqual(facts.reviews[1].verdict,{outcome:'accept',rationale:'真实技术裁决依据',confidence:'high',recommendedAction:'同意验收'})
  const status=await f.call('status'),gate=await f.call('gate'),again=await f.call('dispatch-plan');for(const v of [status,gate,again])assert.deepEqual(v.pendingDecisions.find(x=>x.decisionId===c.decisionId).facts.acceptance,facts)
  const j=await f.journal();for(const v of [r,status,gate,again])privateFactsAbsent(js(v),j);publicSize(t,[['初签验收',r],['状态验收',status],['门禁验收',gate],['重复推进验收',again]])
});

// §7 格式 3 矩阵：直接消费实际号与原序号，不经过存量夹具的文本简写。
async function refFixture(t,name,{replace={},packages:plan=null,expert='skip',extra=[]}={}){
 const f=await fixture(t),{tw:raw}=await import('../runtime-v3/cli.mjs'),call=(cmd,...rest)=>raw([cmd,'--task',name,...rest],{projectRoot:f.root}),journal=()=>f.load(name).then(x=>x.journal)
 ok(await raw(['open','--name',name,'--objective','标号矩阵','--entry','code-review','--raw-requirement','合成授权基线','--expert-review',expert,'--replace',js(replace),...extra],{projectRoot:f.root}))
 ok(plan?await call('plan','--packages',js(plan)):await call('plan','--path','a.md'))
 async function card(kind,cmd='dispatch-plan',...rest){const result=ok(await call(cmd,...rest)),c=decisionView(result,kind);assert.ok(c,js(result));return c}
 async function choose(c,n=1){return ok(await call('decide','--decision-id',c.decisionId,'--choice',String(n)))}
 async function advance(){const r=ok(await call('dispatch-plan'));return r}
 await choose(await card('intent'))
 const waves=(await advance()).waves
 const deliver=(w,checks=[],paths=[(w.package??'a')+'.md'],outcome='delivered',summary='真实观察')=>call('deliver','--key',w.dispatchKey,'--outcome',outcome,'--summary',summary,'--paths-json',js(paths),'--checks',js(checks))
 const projection=async()=>stageProjection(await f.load(name)),failureIds=async()=>((await projection()).failures.map(x=>x.failureRef.failureId))
 return {...f,call,journal,card,choose,advance,waves,deliver,projection,failureIds}
}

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

test('B3/B4/D1a：条款保留、同文重建、原请求重试、取消后新声明均有稳定而不同的 O',async t=>{
 const plan=packages('a','b'),f=await refFixture(t,'ref-b3',{packages:plan});for(const w of f.waves)ok(await f.deliver(w,[],[],'blocked'))
 const task=await f.load('ref-b3'),a=task.packages.find(p=>p.id==='a'),b=task.packages.find(p=>p.id==='b'),old=a.done[0].id
 const candidate=task.packages.map(p=>({...p,done:p.id==='a'?[{redeclare:old}]:p.done.map(r=>({ref:r.id}))})),args=['--packages',js(candidate)]
 const c=await f.card('package-edit','plan',...args),newId=c.facts.effect.planChanges.find(x=>x.id==='a').after.done[0].id,before=await f.journal();assert.notEqual(newId,old);assert.equal((await f.card('package-edit','plan',...args)).decisionId,c.decisionId);assert.deepEqual(await f.journal(),before)
 await f.choose(c,2);const d=await f.card('package-edit','plan',...args);const nextId=d.facts.effect.planChanges.find(x=>x.id==='a').after.done[0].id;assert.notEqual(nextId,newId);await f.choose(d);const after=await f.load('ref-b3');assert.equal(after.packages.find(p=>p.id==='a').done[0].id,nextId);assert.equal(after.packages.find(p=>p.id==='b').done[0].id,b.done[0].id)
})

test('C1/C2a/D2：新事实仅原序号+grant；冷读拒绝矛盾动作且无二次签发',async t=>{
 const f=await refFixture(t,'ref-c1'),w=f.waves[0];await writeFile(path.join(f.root,'a.md'),'材料');ok(await f.deliver(w));const reviewWave=(await f.advance()).waves[0];ok(await f.call('review','--key',reviewWave.dispatchKey,'--recommendation','accept','--summary','独立核验'));const c=await f.card('human-gate');await f.choose(c);const journal=await f.journal(),answer=journal.find(e=>e.type==='decided'&&e.detail.decisionId===c.decisionId);assert.equal(answer.detail.choiceN,1);assert.equal(answer.detail.grant,'accept-stage');assert.equal(Object.hasOwn(answer.detail,'choice'),false);assert.equal((await f.call('decide','--decision-id',c.decisionId,'--choice','2')).ok,false);assert.equal((await f.call('decide','--decision-id',c.decisionId,'--choice','1')).replay,true);assert.deepEqual(await f.journal(),journal)
 const {validateDecisionFacts}=await import('../runtime-v3/domain/decision-choice.mjs');for(const alteration of [{choiceN:99},{grant:'rework-stage'},{choice:'accept'}]){const changed=structuredClone(journal);Object.assign(changed.find(e=>e.seq===answer.seq).detail,alteration);assert.throws(()=>validateDecisionFacts(changed),{code:'STATE_CORRUPT'})}
})

test('D2：固定 73da470 格式 2 的原派单、报告、选择与封条只读，不能消费旧卡',async t=>{
 const f=await fixture(t),{format2HistoryFixture}=await import('./support/v3-fixtures.mjs'),{dir,journal}=await format2HistoryFixture(f.root),name='format2-history',file=path.join(dir,'journal.jsonl'),before=await readFile(file)
 const status=await f.raw(['status','--task',name]);assert.equal(status.status,'format-read-only',js(status));assert.equal(status.intakeVersion,2);assert.ok(status.reports.some(r=>r.checks?.some(c=>c.name==='冒烟')));assert.ok(status.history.some(e=>e.type==='seal-issued'));assert.ok(status.history.some(e=>e.type==='decided'&&e.detail.choice==='accept'))
 const decided=journal.findLast(e=>e.type==='decided');for(const args of [['dispatch-plan'],['deliver','--key','old','--outcome','blocked','--summary','旧单'],['decide','--decision-id',decided.detail.decisionId,'--choice','1'],['plan','--path','a.md'],['archive']])assert.equal((await f.raw([args[0],'--task',name,...args.slice(1)])).code,'TASK_FORMAT_READ_ONLY')
 assert.deepEqual(await readFile(file),before)
})

test('D1a：首计划同请求、意图整槽新声明与已确认恢复的连续原件均零写重试',async t=>{
 const f=await fixture(t),name='ref-preparation-retry',{tw:raw}=await import('../runtime-v3/cli.mjs'),call=(cmd,...rest)=>raw([cmd,'--task',name,...rest],{projectRoot:f.root}),journal=()=>f.load(name).then(t=>t.journal),plan=packages('a','b'),req=['--packages',js(plan)]
 ok(await raw(['open','--name',name,'--entry','code-review','--objective','合成','--raw-requirement','合成原文','--expert-review','skip'],{projectRoot:f.root}));ok(await call('plan',...req));let before=await journal();assert.equal(ok(await call('plan',...req)).changed,false);assert.deepEqual(await journal(),before)
 const c=decisionView(ok(await call('dispatch-plan')),'intent');ok(await call('decide','--decision-id',c.decisionId,'--choice','1'));const w=ok(await call('dispatch-plan')).waves[0];ok(await call('deliver','--key',w.dispatchKey,'--outcome','blocked','--summary','实际受阻'));const other=(await f.load(name)).journal.find(e=>e.type==='dispatched'&&e.detail.package==='b').detail;ok(await call('deliver','--key',other.key,'--outcome','blocked','--summary','旁包受阻'))
 const blocked=(await call('status')).blockedPackages.find(x=>x.package==='a'),current=(await f.load(name)).packages,candidate=current.map(p=>({...p,done:p.id==='a'?['新增义务']:p.done.map(d=>({ref:d.id}))})),recover=['--resolve-blocked',js({package:'a',action:'retry',reason:'用户方向'}),'--blocked-ref',blocked.ref,'--packages',js(candidate)]
 const first=decisionView(ok(await call('plan',...recover)),'package-recovery');before=await journal();assert.equal(decisionView(ok(await call('plan',...recover)),'package-recovery').decisionId,first.decisionId);assert.deepEqual(await journal(),before);ok(await call('decide','--decision-id',first.decisionId,'--choice','1'));before=await journal();assert.equal(ok(await call('plan',...recover)).replay,true);assert.deepEqual(await journal(),before);assert.equal((await call('status')).blockedPackages.find(x=>x.package==='b').package,'b')
})

test('B3：同次声明路线条款只按 O 和局部 at 绑定，错误槽及同文重建不能撤路线',async t=>{
 const workflow=JSON.parse(await readFile(new URL('../workflow/definitions/engineering.json',import.meta.url),'utf8')),policy={...FIX_POLICY,scenes:Object.fromEntries(workflow.stages.map(x=>[x.teamScene,{core:false}]))}
 const f=await fixture(t,{workflow,policy}),name='ref-route',{tw:raw}=await import('../runtime-v3/cli.mjs'),call=(cmd,...rest)=>raw([cmd,'--task',name,...rest],{projectRoot:f.root}),route=[{stage:'code-review',feature:'e2e',values:['run'],clauseRef:{field:'intent.acceptance',at:1}}]
 // 只有实际 workflow 有对应分叉才允许准备；使用仓库定义的完整工程图，不猜旧标签。
 ok(await raw(['open','--name',name,'--objective','路线核验','--raw-requirement','合成用户方向','--replace',js({acceptance:['执行实际验证'],scopeNotes:['背景']}),'--route-requests',js(route)],{projectRoot:f.root}));const task=await f.load(name),O=task.intent.acceptance[0].id;assert.equal(task.intent.routeRequests[0].clauseRef,O);const before=task.journal
 for(const request of [[{...route[0],clauseRef:task.intent.scope.notes[0].id}],[{...route[0],clauseRef:'O999.1'}]]){assert.equal((await call('intent','--route-requests',js(request))).ok,false);assert.deepEqual((await f.load(name)).journal,before)}
 assert.equal((await call('intent','--replace',js({acceptance:[{redeclare:O}]}),'--route-requests','[]')).code,'ROUTE_OBLIGATION_REQUIRED');assert.deepEqual((await f.load(name)).journal,before)
})

test('C1/C2/C3：原序号非数组下标，译名不参与解释，错号错用途及作废均不肯定回放',async()=>{
 const {resolveIssuedChoice,validateDecisionFacts}=await import('../runtime-v3/domain/decision-choice.mjs'),instance='11111111-1111-4111-8111-111111111111',card={decisionId:'dec-original',kind:'human-gate',choices:[{n:42,grant:'rework-stage',label:'Accept',desc:'要求返工'},{n:7,grant:'accept-stage',label:'通过验收',desc:'接受阶段'}]},answer={decisionId:card.decisionId,choiceN:7,grant:'accept-stage',issuedDigest:digestValue(card),submittedBy:{taskInstance:instance,role:'Lead',bindingRef:'fixture'}}
 assert.equal(resolveIssuedChoice(card,answer).label,'通过验收');for(const bad of [{choiceN:1},{choiceN:42},{grant:'stop-task'},{issuedDigest:digestValue({...card,choices:[...card.choices].reverse()})}])assert.throws(()=>resolveIssuedChoice(card,{...answer,...bad}),{code:'STATE_CORRUPT'})
 assert.equal(resolveIssuedChoice(card,{decisionId:card.decisionId,disposition:'superseded',reason:'真实依据已变化'}),null)
 const head={type:'task-opened',seq:1,detail:{taskInstance:instance,protocol:PROTOCOL,initialScope:{intakeVersion:3}}};assert.throws(()=>validateDecisionFacts([head,{type:'decided',seq:2,detail:answer}]),{code:'STATE_CORRUPT'})
})


// 返工 A3a/A4：同一真实失败在纯复验 blocked 后换锚，拒绝所有迟到观察；合法新单与旧回执分离。
for(const lateFirst of [true,false])test('A3a/A4：实际 retry 后旧复验不改变当前失败（'+(lateFirst?'迟到先':'当前先')+'）',async t=>{
 const f=await refFixture(t,'ref-recheck-retry',{packages:packages('a','b')}),[a,b]=f.waves
 for(const w of [a,b])await writeFile(path.join(f.root,w.package+'.md'),'v1')
 const failed=ok(await f.deliver(a,[{new:'实际检查',result:'fail'}])).checks[0];ok(await f.deliver(b));let p=await f.advance();const reviewer=p.waves[0]
 ok(await f.call('review','--key',reviewer.dispatchKey,'--summary','B 定向修复','--recommendation','rework','--findings',js([{severity:'risk',statement:'修复原失败',disposition:'must-fix',scope:{kind:'packages',ids:['b']},failure:1}])));p=await f.advance();assert.equal(p.waves.length,1);assert.equal(p.waves[0].package,'b');await writeFile(path.join(f.root,'b.md'),'v2');ok(await f.deliver(p.waves[0]));p=await f.advance();const old=p.waves[0];assert.equal(old.package,'a');assert.deepEqual(old.writable,[])
 const blocked=ok(await f.deliver(old,[],[],'blocked','缺复验依据'));const rec=await f.card('package-recovery','plan','--resolve-blocked',js({package:'a',action:'retry',reason:'真实用户重试'}),'--blocked-ref',old.dispatchKey+'#v'+blocked.ver);await f.choose(rec)
 const observations=[{ref:failed.checkId,result:'pass'}],prior=await f.journal(),oldReplay=ok(await f.deliver(old,[],[],'blocked','缺复验依据'));assert.equal(oldReplay.idempotent,true);assert.deepEqual(await f.journal(),prior)
 const rejectLate=async()=>{const checkpoint=await f.journal(),failureIds=await f.failureIds(),bad=await f.deliver(old,observations,[]);assert.equal(bad.ok,false,js(bad));assert.deepEqual(await f.failureIds(),failureIds);assert.deepEqual(await f.journal(),checkpoint)}
 // retry 已生效而尚未派新单也不得由原单结账。
 await rejectLate();p=await f.advance();const current=p.waves[0];assert.notEqual(current.dispatchKey,old.dispatchKey);assert.deepEqual(current.writable,[])
 if(lateFirst)await rejectLate();const pass=ok(await f.deliver(current,observations,[]));assert.equal(pass.effect,'recordRecheck');assert.deepEqual(await f.failureIds(),[]);if(!lateFirst)await rejectLate()
 const cold=await f.projection();assert.equal(cold.material.get('a').report.ver,1);assert.equal(cold.material.get('b').report.dispatchKey!==b.dispatchKey,true);assert.equal(cold.checks.length,1);assert.equal(cold.evidence.valid(cold.checks[0]),true)
})

for(const mode of ['human','direct','keys'])test('D1a：真实包 O 调整的 '+mode+' 生效后同请求零写、补原话不改号',async t=>{
 const plan=[{id:'a',writable:['a.md:code-review'],done:['必须核验原条款','保留另一义务'],dependsOn:[]}],f=await refFixture(t,'ref-adjust-replay',{packages:plan}),w=f.waves[0];await writeFile(path.join(f.root,'a.md'),'真实材料');const failed=ok(await f.deliver(w,[{new:'原检查',result:'fail'}])).checks[0]
 const task=await f.load('ref-adjust-replay'),original=task.packages[0],without={...original,done:[original.done[1]]},requestPlan=[{...without,done:[{ref:without.done[0].id}]}],changes=[{failure:failed.failureId,withdraw:original.done[0].id,reason:'确已撤回原条款'}],params=['--packages',js(requestPlan),'--check-scope-changes',js(changes)]
 if(mode==='keys'){
   const spec={presets:[{name:'stage-work'},{name:'stage-progress'}],items:[{holder:'Lead',verb:'changeContract',field:['package','a'],before:original,after:without,uses:1},{holder:'Lead',verb:'changeContract',field:['check-scope','deliver-'+w.dispatchKey,'1',failed.checkId],before:original.done,after:without.done,uses:1}]}
   await f.choose(await f.card('intent','intent','--access',js(spec)))
 }
 const direction={quote:'用户确切撤掉原条款，保留另一条并关联原失败',fields:{'packages[a].done':[{ref:without.done[0].id}],'intent.checkScopeChanges':changes}}
 const first=ok(await f.call('plan',...params,...(mode==='direct'?['--user-direction',js(direction)]:[])))
 if(mode==='human'){const card=decisionView(first,'package-edit');assert.ok(card);const pending=await f.journal();assert.equal(decisionView(ok(await f.call('plan',...params)),'package-edit').decisionId,card.decisionId);assert.deepEqual(await f.journal(),pending);await f.choose(card)}else assert.notEqual(first.kind,'package-edit',js(first))
 const after=await f.journal();assert.equal(ok(await f.call('plan',...params)).replay,true);assert.deepEqual(await f.journal(),after)
 const quote={quote:'补充真实原话：保留第二项',fields:{'packages[a].done':[{ref:without.done[0].id}]}};const related=ok(await f.call('plan',...params,'--user-direction',js(quote)));assert.equal(related.replay,true);const withQuote=await f.journal();assert.ok(withQuote.some(e=>e.type==='intent-prepared'&&e.detail.quote===quote.quote));assert.deepEqual((await f.load('ref-adjust-replay')).packages[0].done,without.done);assert.equal(withQuote.filter(e=>e.type==='package-resources-committed').length,after.filter(e=>e.type==='package-resources-committed').length)
 // 实际资源换版后，同一旧整槽请求不能再次撤原 O。
 const next=[{...without,done:[{redeclare:without.done[0].id}]}],p=ok(await f.call('plan','--packages',js(next))),card=decisionView(p,'package-edit');if(card)await f.choose(card);assert.equal((await f.call('plan',...params)).ok,false)
})

for(const direct of [false,true])test('D1a：路线与条件后继 access 的意图准备原样重试（'+(direct?'原话直授':'确认卡')+'）',async t=>{
 const workflow=JSON.parse(await readFile(new URL('../workflow/definitions/engineering.json',import.meta.url),'utf8')),policy={...FIX_POLICY,scenes:Object.fromEntries(workflow.stages.map(x=>[x.teamScene,{core:false}]))},f=await fixture(t,{workflow,policy}),name='ref-intent-replay',{tw:raw}=await import('../runtime-v3/cli.mjs'),call=(cmd,...rest)=>raw([cmd,'--task',name,...rest],{projectRoot:f.root}),journal=()=>f.load(name).then(t=>t.journal)
 ok(await raw(['open','--name',name,'--objective','真实任务','--raw-requirement','合成原话'],{projectRoot:f.root}));ok(await call('plan','--path','r.md'));let c=decisionView(ok(await call('dispatch-plan')),'intent');ok(await call('decide','--decision-id',c.decisionId,'--choice','1'))
 const route=[{stage:'code-review',feature:'e2e',values:['run'],clauseRef:{field:'intent.acceptance',at:1}}],access={presets:[{name:'stage-work'},{name:'stage-progress'}],items:[],exclude:[],successors:[{from:'research',to:'design',outcome:'pass',packages:[{id:'design',model:{provider:'sample-provider',modelName:'sample-senior'},writable:['design.md:design'],done:['真实后继任务'],dependsOn:[]}]}]},replace={acceptance:['实际联调验证']},request=['--replace',js(replace),'--route-requests',js(route),'--access',js(access)],claimed=structuredClone(access);claimed.successors[0].packages[0].done=[{at:1}]
 const direction={quote:'明确实授此验收、路线及完整后继条件',fields:{'intent.acceptance':[{at:1}],'intent.routeRequests':route,'intent.access':claimed}}
 const prepared=ok(await call('intent',...request,...(direct?['--user-direction',js(direction)]:[]))),before=await journal()
 const retry=ok(await call('intent',...request,...(direct?['--user-direction',js(direction)]:[])));assert.deepEqual(await journal(),before)
 if(!direct){c=decisionView(prepared,'intent');assert.ok(c);assert.equal(decisionView(retry,'intent').decisionId,c.decisionId);ok(await call('decide','--decision-id',c.decisionId,'--choice','1'))}else assert.equal(prepared.authorization?.mode,'caller-reported',js(prepared))
 const accepted=await journal(),state=await f.load(name),O=state.intent.acceptance[0].id,successor=state.intent.access.successors[0].packages[0].done[0].id;ok(await call('intent',...request));assert.deepEqual(await journal(),accepted);assert.equal((await f.load(name)).intent.acceptance[0].id,O);assert.equal((await f.load(name)).intent.access.successors[0].packages[0].done[0].id,successor)
 const note={quote:'补充真实验收依据',fields:{'intent.acceptance':[{ref:O}]}};ok(await call('intent',...request,'--user-direction',js(note)));const updated=await journal();assert.ok(updated.some(e=>e.type==='intent-prepared'&&e.detail.quote===note.quote));assert.equal((await f.load(name)).intent.acceptance[0].id,O)
})

// B4/B5/D2：基于合法真实事件的纯冷读反例，不写运行任务，不构造新授权。
test('B4/D2：取消候选号与已退出 O 不能从历史变成新计划',async t=>{
 const {validateClauseFacts}=await import('../runtime-v3/domain/clauses.mjs'),f=await refFixture(t,'ref-cancel-life',{packages:packages('a','b')});for(const w of f.waves)ok(await f.deliver(w,[],[],'blocked'))
 const state=await f.load('ref-cancel-life'),original=state.packages[0].done[0],keep=p=>({...p,done:p.done.map(r=>({ref:r.id}))}),candidate=state.packages.map(p=>p.id==='a'?{...p,done:[{redeclare:original.id}]}:keep(p)),card=await f.card('package-edit','plan','--packages',js(candidate));const pending=(await f.journal()).find(e=>e.type==='decision-issued'&&e.detail.decisionId===card.decisionId),reserved=pending.detail.recovery.delta.changes[0].after.done[0];await f.choose(card,2)
 const current=await f.journal();assert.doesNotThrow(()=>validateClauseFacts(current));const invalid=current.concat({type:'re-planned',seq:current.length+1,detail:{items:[{...state.packages[0],done:[reserved]},state.packages[1]]}});assert.throws(()=>validateClauseFacts(invalid),{code:'STATE_CORRUPT'})
 // 真正撤出、同名新包用新声明。原号仅历史，不能在新 life 套用。
 const blocked=(await f.call('status')).blockedPackages.find(x=>x.package==='a'),remove=await f.card('package-recovery','plan','--resolve-blocked',js({package:'a',action:'remove',reason:'明确退出现有包'}),'--blocked-ref',blocked.ref,'--packages',js([keep(state.packages[1])]));await f.choose(remove)
 const after=await f.journal(),forbidden=after.concat({type:'re-planned',seq:after.length+1,detail:{items:state.packages}});assert.throws(()=>validateClauseFacts(forbidden),{code:'STATE_CORRUPT'});assert.equal((await f.call('plan','--packages',js(state.packages.map(keep)))).ok,false)
})

test('C2a/D2：原选序号和 grant 不足以认可异事实效果；合法各批原样冷读',async t=>{
 const {validateDecisionFacts}=await import('../runtime-v3/domain/decision-choice.mjs'),f=await refFixture(t,'ref-choice-effect',{packages:packages('a','b')});for(const w of f.waves)ok(await f.deliver(w,[],[],'blocked'))
 const state=await f.load('ref-choice-effect'),before=state.packages,candidate=before.map(p=>({...p,done:p.id==='a'?['新明确义务']:p.done.map(r=>({ref:r.id}))})),card=await f.card('package-edit','plan','--packages',js(candidate));await f.choose(card);const journal=await f.journal(),effect=journal.find(e=>e.type==='package-resources-committed'&&e.detail.source.choiceRef===card.decisionId);assert.ok(effect);assert.doesNotThrow(()=>validateDecisionFacts(journal))
 // 同一个已核选项的实际差额缺项、授权集合不一致，都是不完整的业务事实。
 for(const validate of [x=>{delete x.detail.delta},x=>{x.detail.authorizedEffects=[]},x=>{x.detail.resourceBinding=null}]){const bad=structuredClone(journal);validate(bad.find(e=>e.seq===effect.seq));assert.throws(()=>validateDecisionFacts(bad),{code:'STATE_CORRUPT'})}
 const blocked=(await f.call('status')).blockedPackages.find(x=>x.package==='a'),recover=await f.card('package-recovery','plan','--resolve-blocked',js({package:'a',action:'retry',reason:'真实原报告重试'}),'--blocked-ref',blocked.ref);await f.choose(recover);const after=await f.journal();assert.doesNotThrow(()=>validateDecisionFacts(after));const incomplete=structuredClone(after),resolution=incomplete.find(e=>e.type==='blocked-resolved'&&e.detail.decisionId===recover.decisionId);delete resolution.detail.reportVersion;assert.throws(()=>validateDecisionFacts(incomplete),{code:'STATE_CORRUPT'})
})

test('D2：73da470 的在途及未决人工门仍有原检查、材料、评审及原选项且只读',async t=>{
 const {format2HistoryFixture}=await import('./support/v3-fixtures.mjs'),f=await fixture(t);const old=await format2HistoryFixture(f.root),original=old.journal.find(e=>e.type==='decision-issued'&&e.detail.kind==='human-gate'),last=old.journal.find(e=>e.type==='dispatched'&&e.detail.role==='owner'),file=path.join(old.dir,'journal.jsonl');assert.ok(original?.detail.sealClaims)
 for(const cutoff of [last.seq+last.commit.count-last.commit.index-1,original.seq+original.commit.count-original.commit.index-1]){
   await format2HistoryFixture(f.root,cutoff);const bytes=await readFile(file),status=ok(await f.raw(['status','--task','format2-history']));assert.equal(status.status,'format-read-only');assert.equal(status.pendingDecisions,undefined);assert.ok(status.history.some(e=>e.type==='dispatched'&&e.detail.key===last.detail.key))
   if(cutoff>=original.seq){const card=status.history.find(e=>e.seq===original.seq).detail,expected=original.detail.sealClaims;assert.equal(card.historyOnly,true);assert.deepEqual(card.choices,original.detail.choices);assert.deepEqual(card.facts.acceptance.material.map(r=>[r.path,r.digest]),expected.material.map(m=>[m.path,m.bytesDigest]));assert.equal(card.facts.acceptance.directEvidence.length,expected.requires.length);assert.ok(card.facts.acceptance.checks.some(c=>c.check==='冒烟'&&c.result==='pass'));assert.ok(card.facts.acceptance.reviews.length)}
   assert.equal((await f.raw(['decide','--task','format2-history','--decision-id',original.detail.decisionId,'--choice','1'])).code,'TASK_FORMAT_READ_ONLY');assert.deepEqual(await readFile(file),bytes)
 }
})


for(const mode of ['card','direct','keys'])test('D1a：恢复规范请求与真实补充来源连续重放（'+mode+'）',async t=>{
  const name='recovery-normalized',f=await refFixture(t,name,{packages:packages('a')}),w=f.waves[0]
  ok(await f.deliver(w,[],[],'blocked','原版受阻'))
  const blocked=(await f.call('status')).blockedPackages[0],original=(await f.load(name)).packages[0],rec={package:'a',action:'retry',reason:'确认原版重试'}
  if(mode==='keys'){
    const access={presets:[{name:'stage-work'},{name:'stage-progress'}],items:[{holder:'Lead',verb:'recover',package:'a',blockedRef:blocked.ref,action:'retry',uses:1}]}
    await f.choose(await f.card('intent','intent','--access',js(access)))
  }
  const candidate={...original,done:mode==='keys'?original.done.map(d=>({ref:d.id})):['补充明确义务']},withoutDependency={...candidate};delete withoutDependency.dependsOn
  const request=(p,extra=[])=>f.call('plan','--resolve-blocked',js(rec),'--blocked-ref',blocked.ref,'--packages',js([p]),...extra)
  const direction={quote:'明确授权按原报告重试并认领本次义务',fields:{recoverBlocked:{...rec,blockedRef:blocked.ref},'packages[a].done':[{at:1}]}}
  const prepare=ok(await request(withoutDependency,mode==='direct'?['--user-direction',js(direction)]:[]));let decisionId
  if(mode==='card'){
    const card=decisionView(prepare,'package-recovery');assert.ok(card,js(prepare));decisionId=card.decisionId
    const before=await f.journal();assert.equal(decisionView(ok(await request(candidate)),'package-recovery').decisionId,decisionId);assert.deepEqual(await f.journal(),before)
    const quote={quote:'用户补充：本次增加的完成条件要保留',fields:{'packages[a].done':[{at:1}]}}
    assert.equal(decisionView(ok(await request(candidate,['--user-direction',js(quote)])),'package-recovery').decisionId,decisionId)
    const pending=await f.journal();assert.ok(pending.some(e=>e.type==='intent-prepared'&&e.detail.quote===quote.quote));ok(await request(withoutDependency,['--user-direction',js(quote)]));assert.deepEqual(await f.journal(),pending)
    await f.choose(card)
  }else{assert.notEqual(prepare.kind,'package-recovery',js(prepare));assert.equal(prepare.decisionId,null);decisionId=prepare.decisionId}
  const accepted=await f.journal(),done=(await f.load(name)).packages[0].done,repeated=ok(await request(candidate,mode==='direct'?['--user-direction',js(direction)]:[]))
  assert.equal(repeated.replay,true,js(repeated));if(decisionId)assert.equal(repeated.decisionId,decisionId);assert.deepEqual(await f.journal(),accepted)
  const supplement={quote:'用户再说明：明确保留当前完成条件',fields:{'packages[a].done':[{ref:done[0].id}]}},result=ok(await request(candidate,['--user-direction',js(supplement)]));assert.equal(result.replay,true)
  const recorded=await f.journal();assert.ok(recorded.some(e=>e.type==='intent-prepared'&&e.detail.quote===supplement.quote));assert.equal(recorded.filter(e=>e.type==='blocked-resolved').length,accepted.filter(e=>e.type==='blocked-resolved').length);assert.equal(recorded.filter(e=>e.type==='key-used').length,accepted.filter(e=>e.type==='key-used').length);assert.deepEqual((await f.load(name)).packages[0].done,done)
  ok(await request(withoutDependency,['--user-direction',js(supplement)]));assert.deepEqual(await f.journal(),recorded)
  const next=(await f.advance()).waves[0];assert.notEqual(next.dispatchKey,w.dispatchKey);ok(await f.deliver(next,[],[],'blocked','实际新受阻'))
  const later=await f.journal(),newBlocked=(await f.call('status')).blockedPackages[0];assert.notEqual(newBlocked.ref,blocked.ref);assert.equal((await request(candidate)).ok,false);assert.deepEqual(await f.journal(),later);assert.equal((await f.call('status')).blockedPackages[0].ref,newBlocked.ref)
})

for(const direct of [false,true])test('B1/D1a：同一局部位置的实际新豁免不得被原调整吞掉（'+(direct?'直授':'确认')+'）',async t=>{
  const name='waiver-rebinding',f=await refFixture(t,name,{replace:{acceptance:['独立必达条件']}}),w=f.waves[0];await writeFile(path.join(f.root,'a.md'),'材料')
  const failure=ok(await f.deliver(w,[{new:'非本轮必要检查',result:'fail'}])).checks[0],adjustments=[{failure:failure.failureId,newWaiver:1,reason:'该检查超出本轮必要范围'}]
  const request=(waivers,quote)=>f.call('intent','--replace',js({waivers}),'--check-scope-changes',js(adjustments),...(quote?['--user-direction',js(quote)]:[]))
  const direction=quote=>({quote,fields:{'intent.waivers':[{at:1}],'intent.checkScopeChanges':adjustments}})
  const approve=async (result)=>{if(direct)assert.equal(result.authorization?.mode,'caller-reported',js(result));else await f.choose(decisionView(result,'intent'))}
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
