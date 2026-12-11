import {fixtureTexts,rawPublicTw} from "./v3-fixtures.mjs"
import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// 批准设计 §12 的零模型行为回归：使用真实命令、真实临时文件与冻结派单。
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import test from "node:test"
import {readFile,writeFile,mkdir,rm,link} from "node:fs/promises"
import fsPromises from "node:fs/promises"
import {syncBuiltinESMExports} from "node:module"
import path from "node:path"
import {makeProject,autoCaller,caller,FIX_POLICY,nativeFixtureCall} from "./v3-fixtures.mjs"
import {fixtureTw as tw} from "./v3-fixtures.mjs"
import {loadTask,taskRoot} from "../../runtime-v3/store.mjs"
import {actorRef,resourceRef,PROTOCOL} from "../../runtime-v3/domain/keyseal.mjs"
import {withHostInvocation} from "../../runtime-v3/domain/caller-context.mjs"
import {twDispatchDefinition} from "../../dsh/tw-dispatch.js"
import {stageProjection} from "../../runtime-v3/domain/evidence.mjs"
import {activeScopeChanges} from "../../runtime-v3/domain/check-scope.mjs"
import {parseJournal,commitRecipe} from "../../runtime-v3/persistence/commit-recipe.mjs"
import {digestValue} from "../../runtime-v3/domain/digests.mjs"
import {routeProjection,resolveTransition} from "../../runtime-v3/domain/transition.mjs"

import {effectiveContractOf, checkContractChange, checkDispatchLease, checkReport, checkGateTransition, delegateSeal, revokeDelegation, revokeSeal, materialRemovalCandidate, authorizeMaterialRemoval} from "../../runtime-v3/domain/lease.mjs"
import {writerLock} from "../../runtime-v3/domain/writer-lock.mjs"
import {withTaskWrite} from "../../runtime-v3/store.mjs"
import {validateLeaseFacts} from "../../runtime-v3/domain/lease-facts.mjs"
const retiredAuthorityEvents=new Set(['grant-issued','grant-derived','access-set','key-used','key-revoked'])
function noKeyTree(task){assert.ok(task.journal.every(e=>!retiredAuthorityEvents.has(e.type)), 'lease/1 不写任何父子权限或消费事件')}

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

// 合成公开回执只是接口契约测试，不声称尚未施工的 P3 产品已通过。
const fixtureReadyCase=(task='sample-task',ref='r-current')=>({ok:true,task,stop:'needs-brief',readyRef:ref,slots:[{slot:'owner@a',role:'owner',package:'a',feedback:[{report:'review-1@2',summary:'只属于甲的真实意见'}]},{slot:'owner@b',role:'owner',package:'b',feedback:[{report:'review-2@1',summary:'只属于乙的真实意见'}]}]})

// 新的完整候选接口直接用于领域回归；命令细节由下一包外壳独立接线。
async function candidateOf(view){const {intakeSnapshot}=await import("../../runtime-v3/domain/intent-contract.mjs");return intakeSnapshot({task:view,roles:view.registry.roles,packages:view.packages})}
async function confirmCandidate(view){const candidate=await candidateOf(view),result=checkContractChange(view,candidate,{kind:'callerReported',quote:'用户明确批准本次完整实际候选',candidate});assert.equal(result.status,'allow',js(result));return result.event}
async function commitCandidate(view,event){return withTaskWrite(view,()=>commitRecipe(view,[event]))}

async function nativeSealFixture(t,name){
 const f=await fixture(t),leadId='fixture-lead',lead=nativeFixtureCall(f.root,leadId),member=id=>nativeFixtureCall(f.root,id,leadId)
 ok(await lead(['open','--name',name,'--objective','合成','--entry','code-review','--expert-review','skip','--raw-requirement','实际合成用户方向']))
 const step=()=>lead(['dispatch-plan',...args(name)]),first=await lead(['dispatch-plan',...args(name),'--fixture-plan','a.md:code-review']);ok(await lead(['decide',...args(name),'--decision-id',first.decisionId,'--choice','1']))
 const ow=(await step()).waves[0],owner=ow.ledger.deterministicTargetId;ok(await lead(['agent-map',...args(name),'--key',ow.dispatchKey,'--agent',owner]));await writeFile(path.join(f.root,'a.md'),'材料');ok(await member(owner)(['deliver',...args(name),'--key',ow.dispatchKey,'--outcome','delivered','--summary','实际交付','--paths','a.md']))
 const rw=(await step()).waves[0],reviewer=rw.ledger.deterministicTargetId;ok(await lead(['agent-map',...args(name),'--key',rw.dispatchKey,'--agent',reviewer]));ok(await member(reviewer)(['review',...args(name),'--key',rw.dispatchKey,'--summary','独立核对真实材料','--recommendation','accept']))
 const card=cardView(await step()),load=()=>f.load(name),context=fn=>withHostInvocation({sessionId:leadId,parentSession:null,cwd:f.root},JSON.parse(process.env.TW_DSH_CONFIG),fn)
 const event=async builder=>context(async()=>{const task=await load();return withTaskWrite(task,async()=>{const current=await load(),e=builder(current,current.journal.find(x=>x.type==='decision-issued'&&x.detail.decisionId===card.decisionId).detail);await commitRecipe(current,[e]);return e})})
 return {...f,lead,member,owner,reviewer,card,load,event,step}
}

async function directedFixture(t,name,{multi=false,access,policy=FIX_POLICY}={}){
  const f=await fixture(t,{policy}),extra=access?['--fixture-access',js(access)]:[]
  ok(await f.call(['open','--name',name,'--objective','合成实际补证','--entry','code-review','--expert-review','require',...extra]))
  if(multi){ok(await f.call(['plan',...args(name),'--packages',js([{id:'a',writable:['a.md:code-review','evidence.md:code-review'],done:['材料及补证'],dependsOn:[]},...packages('b')])]))}
  else ok(await f.raw(['plan',...args(name),'--path','a.md','--path','evidence.md']))
  const waves=(await push(f,name)).waves
  for(const w of waves){const file=(w.package??'a')+'.md';await writeFile(path.join(f.root,file),'原材料 '+file);ok(await submit(f,name,w,[file]))}
  const chal=(await push(f,name)).waves[0];await review(f,name,chal.dispatchKey)
  const expert=(await push(f,name)).waves[0];ok(await f.raw(['review',...args(name),'--key',expert.dispatchKey,'--verdict','need-more-evidence','--summary','尚缺实际核验；点名证据或核对项补齐']))
  const p=await push(f,name);assert.equal(p.stop,'awaiting-user');assert.ok(cardView(p).expertWait);return {f,name,wait:cardView(p),waves,expert}
}


// 直接检查对象，不能先 stringify 再掩盖 undefined 自有键。
function assertLosslessPublic(value,label){
  function walk(v,p){if(v&&typeof v==='object')for(const key of Object.keys(v)){assert.notEqual(v[key],undefined,label+' '+p+'.'+key+' 不应有 undefined 自有键');walk(v[key],p+'.'+key)}}
  walk(value,'$');assert.deepEqual(JSON.parse(JSON.stringify(value)),value,label+' 必须无损往返');return value
}

// 外壳重构验收只用公共调用，区别于上面刻意核权威原件的领域回归。
async function shellFixture(t,name,{extra=[],core=true,project}={}){
 const root=project??await makeProject(),{tw:scenarioTw,rawPublicTw,fixtureRefArguments,fixtureFrozenDispatch,fixtureScenarioDispatch,fixturePublicWaves}=await import("./v3-fixtures.mjs"),fixtureReadyByTask=new Map()
 const argsFor=(cmd,rest)=>fixtureRefArguments([cmd,...(['open','models'].includes(cmd)?[]:['--task',name]),...rest],{projectRoot:root})
 const call=async(cmd,...rest)=>{const receipt=assertLosslessPublic(await scenarioTw(await argsFor(cmd,rest),{projectRoot:root,fixtureReadyByTask}),cmd);return receipt}
 const publicCall=async(cmd,...rest)=>assertLosslessPublic(await rawPublicTw(await argsFor(cmd,rest),{projectRoot:root}),cmd)
 const journal=async()=>JSON.parse('['+(await readFile(path.join(taskRoot(root,name),'journal.jsonl'),'utf8')).trim().split('\n').join(',')+']');
 const open=await call('open','--name',name,'--objective','合成任务 🎯：逐项核验','--entry','code-review','--raw-requirement','真实合成要求，保留字面 \" 与 🎯。',...(core?[]:['--expert-review','skip']),...extra);assert.equal(open.ok,true,js(open));
 const card=async(kind,cmd='dispatch-plan',...params)=>{const r=await call(cmd,...params),c=r.pendingDecisions?.find(x=>x.kind===kind);assert.ok(c,js(r));return {r,c}};
 const decide=async c=>{const result=await call('decide','--decision-id',c.decisionId,'--choice','1');assert.equal(result.ok,true,js(result));return result};
 const plan=async(packs=null)=>{const r=await call('plan',...(packs?['--packages',js(packs)]:['--path','a.md']));assert.equal(r.ok,true,js(r));return r};
 const advance=async(...rest)=>{const r=await call('dispatch-plan',...rest);return fixtureScenarioDispatch(r,await journal())};
 const start=async(packs=null)=>{await plan(packs);await decide((await card('intent')).c);const r=await advance('--json');assert.ok(r.waves?.length,js(r));return r.waves};
 const deliver=async(w,paths=[],checks=[],outcome='delivered')=>call('deliver','--key',w.dispatchKey??w.key,'--summary','本次实际交付','--outcome',outcome,'--paths-json',js(paths),'--checks',js(checks));
 const frozen=async key=>fixtureFrozenDispatch(await journal(),key)
 return {root,call,publicCall,advance,journal,card,decide,plan,start,deliver,frozen};
}
function publicSize(t,views){const actual=views.map(([label,r])=>{assertLosslessPublic(r,label);const text=js(r),utf16=text.length,utf8=Buffer.byteLength(text,'utf8');if(utf16>12288||utf8>12288)t.diagnostic(js(r.pendingDecisions?.map(c=>({kind:c.kind,bytes:Buffer.byteLength(js(c)),facts:Object.fromEntries(Object.entries(c.facts).map(([k,v])=>[k,Buffer.byteLength(js(v)??"","utf8")])),missing:c.facts.missing?.map(m=>m.label),changes:c.facts.diff?.changes?.map(m=>m.label)}))));assert.ok(utf16<=12288&&utf8<=12288,label+' UTF16='+utf16+' UTF8='+utf8);return {label,utf16,utf8}});t.diagnostic(js(actual));return actual}
function privateFactsAbsent(text,journal){for(const e of journal){for(const id of [e.detail?.taskInstance,e.detail?.changeId,e.detail?.batchId,e.detail?.sealId,...(e.detail?.items??[]).flatMap(k=>[k.keyId,k.parentKeyRef])])if(typeof id==='string'&&/^[a-f0-9]{8}-/.test(id))assert.ok(!text.includes(id),'不应出现私有标识 '+e.type)}for(const key of ['taskInstance','intakeSnapshot','resourceBinding','grantRefs','changeId','authorRefs','parentKeyRef','humanGrantRef','signingKeyRef'])assert.ok(!text.includes('"'+key+'"'),'不可暴露 '+key)}
function createHashForTest(text){return createHash("sha256").update(text).digest("hex")}

// §7 格式 3 矩阵：直接消费实际号与原序号，不经过存量夹具的文本简写。
async function refFixture(t,name,{replace={},packages:plan=null,expert='skip',extra=[]}={}){
 const f=await fixture(t),{tw:raw}=await import("./v3-fixtures.mjs"),call=(cmd,...rest)=>raw([cmd,'--task',name,...rest],{projectRoot:f.root}),journal=()=>f.load(name).then(x=>x.journal)
 ok(await raw(['open','--name',name,'--objective','标号矩阵','--entry','code-review','--raw-requirement','合成授权基线','--expert-review',expert,'--replace',js(replace),...extra],{projectRoot:f.root}))
 ok(plan?await call('plan','--packages',js(plan)):await call('plan','--path','a.md'))
 async function card(kind,cmd='dispatch-plan',...rest){const result=ok(await call(cmd,...rest)),c=decisionView(result,kind);assert.ok(c,js(result));return c}
 async function choose(c,n=1){return ok(await call('decide','--decision-id',c.decisionId,'--choice',String(n)))}
 async function advance(){const r=ok(await call('dispatch-plan'));return {...r,waves:r.waves?.map(w=>({...w,dispatchKey:w.key??w.dispatchKey}))}}
 await choose(await card('intent'))
 const waves=(await advance()).waves
 const deliver=(w,checks=[],paths=[(w.package??'a')+'.md'],outcome='delivered',summary='真实观察')=>call('deliver','--key',(w.key??w.dispatchKey),'--outcome',outcome,'--summary',summary,'--paths-json',js(paths),'--checks',js(checks))
 const projection=async()=>stageProjection(await f.load(name)),failureIds=async()=>((await projection()).failures.map(x=>x.failureRef.failureId))
 return {...f,call,journal,card,choose,advance,waves,deliver,projection,failureIds}
}

export { FIX_POLICY, PROTOCOL, activeScopeChanges, actorRef, answer, args, assert, assertLosslessPublic, authorizeMaterialRemoval, autoCaller, caller, candidateOf, cardView, checkContractChange, checkDispatchLease, checkGateTransition, checkReport, commitCandidate, commitRecipe, confirmCandidate, createHash, createHashForTest, decisionView, delegateSeal, digestValue, directedFixture, effectiveContractOf, fixture, fixtureReadyCase, fixtureTexts, fsPromises, js, link, loadTask, makeProject, materialRemovalCandidate, mkdir, nativeFixtureCall, nativeSealFixture, noKeyTree, ok, open, packages, parseJournal, path, privateFactsAbsent, publicSize, push, rawPublicTw, readFile, refFixture, resolveTransition, resourceRef, retiredAuthorityEvents, review, revokeDelegation, revokeSeal, rm, roleModel, routeProjection, shellFixture, soloConverged, stageProjection, submit, syncBuiltinESMExports, taskRoot, test, tw, twDispatchDefinition, validateLeaseFacts, withHostInvocation, withTaskWrite, writeFile, writerLock }
