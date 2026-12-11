import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// 死门专项：受控首派预检结清、作废写者解除及撤销、冻结会话重建与并发恢复。
import test from "node:test"
import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"

import { deterministicSessionId,loadTask } from "../../runtime-v3/store.mjs"
import {commitRecipe} from "../../runtime-v3/persistence/commit-recipe.mjs"
import { abortedKeys, releasedKeys } from "../../runtime-v3/waves.mjs"
import { makeProject, autoCaller, openTask, seedDispatch, nativeFixtureCall,caller,FIX_WORKFLOW,FIX_POLICY } from "./v3-fixtures.mjs"

const writable = ["--fixture-plan", "R.md:code-review"]
const findings = JSON.stringify([{ severity: "risk", statement: "需修订", disposition: "must-fix", scope: { kind: "all-covered" } }])
const verdict = "accept"
const ok = (result) => { assert.equal(result.ok, true, JSON.stringify(result)); return result }
const wave = (result) => { assert.equal(result.stop, null, JSON.stringify(result)); assert.ok(result.waves?.length); return result.waves[0] }

async function fixture(name,{controlled=false}={}){
 const root=await makeProject(),leadId='fixture-lead-'+name,native=controlled?nativeFixtureCall(root,leadId):caller(root),terminalCall=caller(root),base=args=>[args[0],'--task',name,...args.slice(1)]
 const opened=await native(['open','--name',name,'--objective','合成','--entry','code-review','--raw-requirement','测试需求']);ok(opened)
 const directory=path.join(root,'.team-work/tasks',name),journalPath=path.join(directory,'journal.jsonl'),registryPath=path.join(directory,'agents.json')
 const journal=async()=>(await readFile(journalPath,'utf8')).trim().split('\n').map(JSON.parse),registry=async()=>JSON.parse(await readFile(registryPath,'utf8')),dFor=async key=>(await journal()).find(e=>e.type==='dispatched'&&e.detail.key===key)?.detail
 const actual=async(command,...args)=>native(base([command,...args]))
 const advance=async(port,args)=>{let result=await port(base(['dispatch-plan','--json',...args])),card=decisionView(result,'intent');if(card?.choices.some(c=>c.label==='确认开始')){ok(await actual('decide','--choice','1','--decision-id',card.decisionId));result=await port(base(['dispatch-plan','--json',...args]))}return result}
 const map=async(key,agent)=>{const d=await dFor(key);const bound=d?.originSurface==='NativeBound';return (bound?native:terminalCall)(base(['agent-map','--key',key,'--agent',agent]))}
 const report=async(command,key,args)=>{const d=await dFor(key),reg=await registry();let id=reg.mappings[key];if(!id&&d?.originSurface==='NativeBound'&&!abortedKeys(await journal()).has(key)){const target=d.expectedAgentId??d.deterministicTargetId;if(target){const m=await map(key,target);if(m.ok)id=m.agentId}}if(!id||!controlled)return terminalCall(base([command,'--key',key,...args]));return controlled?nativeFixtureCall(root,id,leadId)(base([command,'--key',key,...args])):terminalCall(base([command,'--key',key,...args]))}
 const retire=async d=>{const row=await dFor(d.dispatchKey),args=['retire','--wave',d.waveId,'--reason','作废旧波','--fixture-retire'];if(row?.originSurface==='Terminal')return actual(...args);return actual(...args)}
 return {root,name,call:actual,journal,registry,journalPath,registryPath,dispatch:(...args)=>advance(controlled?native:terminalCall,args),terminal:(...args)=>advance(terminalCall,args),abort:(key,...args)=>actual('dispatch-abort','--key',key,...args),map,retire,release:(key,...args)=>actual('release-writer','--key',key,'--quote','已核实停写','--reason','放行',...args),revoke:key=>actual('release-writer','--key',key,'--revoke','--reason','发现旧活动'),deliver:(key,file='R.md',summary='完成')=>report('deliver',key,['--outcome','delivered','--summary',summary,'--paths',file]),review:(key,recommendation='accept',...args)=>report('review',key,[...(!args.includes('--verdict')?['--recommendation',recommendation]:[]),'--summary','已核对，按实际结论继续',...args]),projection:async()=>releasedKeys(await journal(),await registry())}
}

async function reworkFixture(name, { terminal = false } = {}) {
  const f = await fixture(name,{controlled:!terminal&&["abort-continuation","release-continuation","cache-managed"].includes(name)})
  const dispatch = terminal ? f.terminal : f.dispatch
  const owner = wave(await dispatch(...writable))
  ok(await f.map(owner.dispatchKey,owner.hostControlled?owner.ledger.deterministicTargetId:'owner-example'))
  await writeFile(path.join(f.root, "R.md"), "v1", "utf8")
  assert.equal((await f.deliver(owner.dispatchKey)).accepted, true)
  const review = wave(await dispatch())
  ok(await f.map(review.dispatchKey,review.hostControlled?review.ledger.deterministicTargetId:'challenger-example'))
  assert.equal((await f.review(review.dispatchKey, "rework", "--findings", findings)).accepted, true)
  return { ...f, owner, review, next: dispatch }
}

async function seedHistoricalAlias(f,key,sessionId){const task=await loadTask(f.root,f.name,{workflow:FIX_WORKFLOW,policy:FIX_POLICY}),registry=await f.registry();const updated={...registry,mappings:{...registry.mappings,[key]:sessionId}};await commitRecipe(task,[{type:'registry-committed',detail:{registry:updated}}]);await writeFile(f.registryPath,JSON.stringify(updated),'utf8')}
async function changeJournal(f, mutate) {
  const events = await f.journal()
  mutate(events)
  await writeFile(f.journalPath, events.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8")
}

// 损坏/别名测试显式构造日志事实，不将测试桩冒充宿主活动。
async function appendEvent(f, type, detail) {
  await changeJournal(f, (events) => events.push({ seq: events.at(-1).seq + 1, at: events.at(-1).at, type, detail }))
}

export { FIX_POLICY, FIX_WORKFLOW, abortedKeys, appendEvent, assert, autoCaller, caller, cardView, changeJournal, commitRecipe, decisionView, deterministicSessionId, findings, fixture, loadTask, makeProject, nativeFixtureCall, ok, openTask, path, readFile, releasedKeys, reworkFixture, roleModel, seedDispatch, seedHistoricalAlias, test, verdict, wave, writable, writeFile }
