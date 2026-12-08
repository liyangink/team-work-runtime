import { cardView,decisionView,roleModel } from "./support/v3-fixtures.mjs"
// 死门专项：受控首派预检结清、作废写者解除及撤销、冻结会话重建与并发恢复。
import test from "node:test"
import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"

import { deterministicSessionId,loadTask } from "../runtime-v3/store.mjs"
import {commitRecipe} from "../runtime-v3/persistence/commit-recipe.mjs"
import { abortedKeys, releasedKeys } from "../runtime-v3/waves.mjs"
import { makeProject, autoCaller, openTask, seedDispatch, nativeFixtureCall,caller,FIX_WORKFLOW,FIX_POLICY } from "./support/v3-fixtures.mjs"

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

test("受控首派 dispatch-abort 结清且幂等，拒绝交卷/映射/retire，改模型直接重开", async () => {
  const f = await fixture("abort-first",{controlled:true})
  const d = wave(await f.dispatch(...writable)), k = d.dispatchKey
  const args = ["--code", "TW_SUB_MODEL_INVALID", "--reason", "模型预检失败"]
  assert.equal(ok(await f.abort(k, ...args)).idempotent, false)
  const replayed=await f.abort(k,...args);assert.equal(replayed.receipt.effect,"replayed");assert.equal(replayed.ok,true);assert.equal(replayed.idempotent,true);assert.equal(replayed.aborted,true)
  const events = (await f.journal()).filter((e) => e.type === "dispatch-aborted")
  assert.equal(events.length, 1)
  assert.deepEqual(events[0].detail, { key: k, waveId: d.waveId, code: "TW_SUB_MODEL_INVALID", reason: "模型预检失败" })
  assert.deepEqual((await f.registry()).mappings, {})
  assert.equal((await f.deliver(k)).ok, false)
  assert.equal((await f.map(k, "owner-example")).code, "DISPATCH_ABORTED")
  assert.equal((await f.retire(d)).code, "RETIRE_SETTLED_WAVE")
  assert.equal(abortedKeys(await f.journal()).has(k), true, "迟到拒收不能复活已结清派单")
  ok(await f.call("roles", "--set", "owner=fx-senior/fx-senior"))
  const next = wave(await f.dispatch(...writable))
  assert.equal(next.waveId, "wv2")
  assert.equal(next.modelRef.modelName, "fx-senior")
  assert.equal(next.writerSafety, undefined)
})

test("多包部分结清：先完成已交包的评审裁决，再仅补派未交包且不消耗轮次", async () => {
  const f = await fixture("abort-package",{controlled:true})
  ok(await f.call("plan", "--packages", JSON.stringify(["a", "b"].map((id) => ({ id, writable: [id + ".md:code-review"], done: ["完成 " + id], dependsOn: [] })))))
  const first = await f.dispatch()
  const a = first.waves.find((d) => d.package === "a"), b = first.waves.find((d) => d.package === "b")
  assert.equal(ok(await f.abort(a.dispatchKey)).aborted, true)
  assert.deepEqual((await f.dispatch()).inflight.map((d) => d.dispatchKey), [b.dispatchKey])
  await writeFile(path.join(f.root, "b.md"), "b-v1", "utf8")
  assert.equal((await f.deliver(b.dispatchKey, "b.md")).accepted, true)
  const c1 = wave(await f.dispatch())
  assert.equal(c1.role, "challenger")
  assert.equal(ok(await f.abort(c1.dispatchKey)).aborted, true)
  assert.equal((await f.review(c1.dispatchKey)).ok, false)
  const c2 = wave(await f.dispatch())
  assert.equal(c2.role, "challenger")
  assert.equal((await f.review(c2.dispatchKey)).accepted, true)
  const e = wave(await f.dispatch())
  assert.equal(e.role, "expert")
  assert.equal((await f.review(e.dispatchKey, "accept", "--verdict", verdict)).accepted, true)
  const next = await f.dispatch()
  assert.equal(next.waves.length, 1)
  assert.equal(next.waves[0].package, "a")
  assert.equal(next.waves[0].round, 1)
  assert.equal(next.waves[0].continuation, false)
})

test("dispatch-abort 拒绝未知、终端、已映射、已有报告、作废、续派和人工门返工 key", async () => {
  const f = await fixture("abort-guard",{controlled:true})
  assert.equal((await f.abort("missing-key")).code, "ABORT_KEY_UNKNOWN")
  const term = wave(await f.terminal(...writable))
  assert.equal((await f.abort(term.dispatchKey)).code, "ABORT_NOT_ELIGIBLE")
  assert.equal((await f.call("retire","--wave",term.waveId,"--reason","未核原收单")).code,"RETIRE_EVIDENCE_REQUIRED")
  ok(await f.map(term.dispatchKey,"external-original"));ok(await f.retire(term))
  assert.equal((await f.abort(term.dispatchKey)).code, "DISPATCH_SUPERSEDED")
  assert.equal((await f.dispatch()).code, "WRITER_SAFETY_UNKNOWN", "终端零映射不能推断未投递")

  const m = await fixture("abort-mapped",{controlled:true})
  const d = wave(await m.dispatch(...writable))
  ok(await m.map(d.dispatchKey,d.ledger.deterministicTargetId))
  assert.equal((await m.abort(d.dispatchKey)).code, "ABORT_KEY_MAPPED")
  await writeFile(path.join(m.root, "R.md"), "v1", "utf8")
  assert.equal((await m.deliver(d.dispatchKey)).accepted, true)
  assert.equal((await m.abort(d.dispatchKey)).code, "ABORT_KEY_REPORTED")

  const r = await reworkFixture("abort-continuation")
  const response = wave(await r.dispatch())
  assert.equal(response.continuation, true)
  assert.equal((await r.abort(response.dispatchKey)).code, "ABORT_NOT_ELIGIBLE")
  const h = await fixture("abort-human-bound",{controlled:true})
  const initial = wave(await h.dispatch(...writable))
  ok(await h.map(initial.dispatchKey,initial.ledger.deterministicTargetId))
  await writeFile(path.join(h.root, "R.md"), "v1", "utf8")
  assert.equal((await h.deliver(initial.dispatchKey)).accepted, true)
  assert.equal((await h.review(wave(await h.dispatch()).dispatchKey)).accepted, true)
  assert.equal((await h.review(wave(await h.dispatch()).dispatchKey, "accept", "--verdict", verdict)).accepted, true)
  const card = cardView((await h.dispatch()))
  assert.equal(card.kind, "human-gate")
  ok(await h.call("decide", "--decision-id", card.decisionId, "--choice", "2"))
  const human = wave(await h.dispatch())
  assert.equal((await h.journal()).find(e => e.type === "dispatched" && e.detail.key === human.dispatchKey).detail.causeDecisionId, card.decisionId)
  assert.equal((await h.abort(human.dispatchKey)).code, "ABORT_NOT_ELIGIBLE")
  assert.equal(abortedKeys(await h.journal()).size, 0)
})

test("损坏 abort 批次不结清且保持现场；恢复可信日志后可作废受控未投递波", async () => {
  const f = await fixture("undelivered",{controlled:true})
  const d = wave(await f.dispatch(...writable)), k = d.dispatchKey
  const original = await readFile(f.journalPath, "utf8")
  await appendEvent(f, "dispatch-aborted", { key: k, reason: " " })
  const corrupt = await readFile(f.journalPath, "utf8")
  assert.equal((await f.dispatch()).code, "STATE_CORRUPT")
  assert.equal((await f.retire(d)).code, "STATE_CORRUPT")
  assert.equal(await readFile(f.journalPath, "utf8"), corrupt)
  await writeFile(f.journalPath, original)
  assert.equal((await f.dispatch()).stop, "wait-inflight")
  // 无映射不再是未创建证明；恢复可信批次后，用真实创建前预检结清才可重开。
  assert.equal(ok(await f.abort(k,"--code","TW_SUB_MODEL_INVALID","--reason","合成投递器的模型预检从未创建")).aborted,true)
  assert.equal(wave(await f.dispatch()).waveId,"wv2")
})

test("多包中已交卷的零映射 key 作废后仍需核实停写，不误判未投递", async () => {
  const f = await fixture("partial-retire")
  ok(await f.call("plan", "--packages", JSON.stringify(["a", "b"].map((id) => ({ id, writable: [id + ".md:code-review"], done: [id], dependsOn: [] })))))
  const first = await f.dispatch(), a = first.waves.find((d) => d.package === "a"), b = first.waves.find((d) => d.package === "b")
  await writeFile(path.join(f.root, "a.md"), "v1", "utf8")
  assert.equal((await f.deliver(a.dispatchKey, "a.md")).accepted, true)
  const retired=ok(await f.call("retire","--wave",a.waveId,"--reason","实际停止","--fixture-direction",JSON.stringify({quote:"原投递器核实甲已交、乙从未发出",fields:{retire:{wave:a.waveId,reason:"实际停止",unmapped:[{key:a.dispatchKey,agent:"actual-a",basis:"本地投递夹具中的原接收者"},{key:b.dispatchKey,neverSent:true,basis:"本地投递夹具未向乙发消息"}]}}})))
  assert.deepEqual(retired.writerSafety.conflicts.map((it) => it.dispatchKey), [a.dispatchKey])
  assert.deepEqual(retired.writerSafety.undelivered.map((it) => it.dispatchKey), [b.dispatchKey])
  assert.equal((await f.dispatch()).code, "WRITER_SAFETY_UNKNOWN")
})

test("release-writer 验证矩阵与事件形状：必须作废 Owner、核实理由/原话，幂等并可撤销/重验", async () => {
  const f = await fixture("release-check")
  const d = wave(await f.dispatch("--fixture-plan", "docs/:code-review")), k = d.dispatchKey
  assert.equal((await f.release("missing-key")).code, "RELEASE_KEY_UNKNOWN")
  assert.equal((await f.release(k)).code, "RELEASE_KEY_NOT_RETIRED")
  ok(await f.map(k, "old-session"))
  ok(await f.retire(d))
  const blocked = await f.dispatch("--fixture-plan", "docs/a.md:code-review")
  assert.equal(blocked.code, "WRITER_SAFETY_UNKNOWN")
  assert.equal((await f.journal()).filter((e) => e.type === "dispatched").length, 1, "先拦截，不开死波")
  const base = ["--key", k]
  for (const args of [["--reason", "r"], ["--quote", "q"], ["--reason", " ", "--quote", "q"], ["--reason", "r", "--quote", " "], ["--reason", "r", "--quote", "q", "--method", " "]]) {
    assert.equal((await f.call("release-writer", ...base, ...args)).code, "RELEASE_EVIDENCE_INCOMPLETE", JSON.stringify(args))
  }
  for (const args of [["--revoke", "--reason", "r", "--method", "m"], ["--revoke", "--reason", "r", "--quote", "q"], ["--revoke", "false", "--reason", "r"]]) {
    assert.equal((await f.call("release-writer", ...base, ...args)).code, "USAGE", JSON.stringify(args))
  }
  assert.equal((await f.call("release-writer", ...base, "--revoke")).code, "RELEASE_EVIDENCE_INCOMPLETE")
  const rel = ok(await f.release(k))
  assert.equal(rel.idempotent, false)
  assert.equal(rel.sessionId, "old-session")
  const record = (await f.journal()).findLast((e) => e.type === "writer-released").detail
  const { authorizedEffects, source, ...facts } = record
  assert.deepEqual(facts, { key: k, waveId: d.waveId, sessionId: "old-session", scope: [{ path: "docs/", artifactKind: "code-review" }], method: "人工核实停写", quote: "已核实停写", reason: "放行", callerReported: true })
  assert.equal(source.kind, "caller-reported")
  assert.equal(source.quote, facts.quote)
  assert.equal(source.claim.sessionId, facts.sessionId)
  assert.deepEqual(source.claim.scope, facts.scope)
  assert.deepEqual(authorizedEffects??[],[]);assert.ok((await f.journal()).every(e=>!['grant-issued','grant-derived','key-used'].includes(e.type)))
  assert.equal(ok(await f.release(k, "--method", "人工核实停写")).idempotent, true)
  assert.equal((await f.journal()).filter((e) => e.type === "writer-released").length, 1)
  assert.equal((await f.projection()).byKey.has(k), true)
  assert.equal(ok(await f.revoke(k)).idempotent, false)
  assert.equal(ok(await f.revoke(k)).idempotent, true)
  assert.equal((await f.projection()).byKey.has(k), false)
  assert.equal((await f.dispatch()).code, "WRITER_SAFETY_UNKNOWN")
  assert.equal(ok(await f.release(k, "--method", "再次核实")).idempotent, false)
  assert.equal(wave(await f.dispatch()).role, "owner")

  const r = await reworkFixture("release-role")
  assert.equal((await r.release(r.review.dispatchKey)).code, "RELEASE_KEY_NOT_OWNER")
})

test("release-writer 无真实会话不核准；损坏派单/撤销批次拒写，可信日志恢复后才能正常操作", async () => {
  const unknown = await fixture("release-unknown")
  const terminal = wave(await unknown.terminal(...writable))
  assert.equal((await unknown.call("retire","--wave",terminal.waveId,"--reason","未核原收单")).code,"RETIRE_EVIDENCE_REQUIRED")
  assert.equal((await unknown.call("retire","--wave",terminal.waveId,"--reason","确认未发","--fixture-direction",JSON.stringify({quote:"原投递器确认从未发送",fields:{retire:{wave:terminal.waveId,reason:"确认未发",unmapped:[{key:terminal.dispatchKey,neverSent:true,basis:"原投递记录无任何调用且未进入投递队列"}]}}}))).ok,true)
  assert.equal((await unknown.release(terminal.dispatchKey)).code,"RELEASE_SESSION_UNRESOLVED")
  // 单改映射视图不能取得真实会话绑定。
  await writeFile(unknown.registryPath, JSON.stringify({ mappings: { [terminal.dispatchKey]: "cache-only" } }))
  assert.equal((await unknown.release(terminal.dispatchKey)).code, "RELEASE_SESSION_UNRESOLVED")

  const f = await fixture("release-corrupt"), d = wave(await f.dispatch(...writable)), k = d.dispatchKey
  ok(await f.map(k, "old-session")); ok(await f.retire(d))
  const original = await readFile(f.journalPath, "utf8")
  for (const bad of [undefined, null, "R.md:code-review", ["../R.md:code-review"], [{ path: "R.md", artifactKind: "" }]]) {
    await writeFile(f.journalPath, original)
    await changeJournal(f, events => { events.find(e => e.type === "dispatched" && e.detail.key === k).detail.writable = bad })
    const corrupt = await readFile(f.journalPath, "utf8")
    assert.equal((await f.release(k)).code, "STATE_CORRUPT", JSON.stringify(bad))
    assert.equal(await readFile(f.journalPath, "utf8"), corrupt)
  }
  await writeFile(f.journalPath, original)
  ok(await f.release(k))
  const valid = await readFile(f.journalPath, "utf8")
  await appendEvent(f, "writer-release-revoked", {})
  const damaged = await readFile(f.journalPath, "utf8")
  assert.equal((await f.dispatch()).code, "STATE_CORRUPT")
  assert.equal((await f.release(k)).code, "STATE_CORRUPT")
  assert.equal(await readFile(f.journalPath, "utf8"), damaged)
  await writeFile(f.journalPath, valid)
  assert.equal(ok(await f.release(k)).idempotent, true)
  assert.equal(wave(await f.dispatch()).role, "owner")
})

test("解除须有完整凭证、匹配的范围与归属，并以可核实的日志序号登记", async () => {
  const f = await fixture("release-facts")
  const d = wave(await f.dispatch(...writable)), k = d.dispatchKey
  ok(await f.map(k, "old-session"))
  ok(await f.retire(d))
  ok(await f.release(k))
  const journal = await f.journal(), registry = await f.registry()
  assert.equal(releasedKeys(journal, registry).byKey.has(k), true)
  const broken = (mutate) => {
    const events = structuredClone(journal)
    const release = events.findLast((e) => e.type === "writer-released")
    mutate(release, events)
    assert.equal(releasedKeys(events, registry).byKey.has(k), false)
  }
  for (const field of ["sessionId", "waveId", "method", "quote", "reason", "callerReported"]) {
    broken((e) => { delete e.detail[field] })
  }
  for (const [field, value] of [["method", " "], ["quote", ""], ["reason", 1], ["callerReported", "true"], ["callerReported", false], ["sessionId", "other-session"], ["waveId", "wv99"]]) {
    broken((e) => { e.detail[field] = value })
  }
  for (const seq of [undefined, null, 0, -1, "3", 1.5, journal.length - 1, journal.length + 1]) {
    broken((e) => { e.seq = seq })
  }
  // 即使损坏的派单与解除范围字面相同，也不能把非法路径当作有效授权。
  for (const scope of [["..\\R.md:code-review"], [{ path: "docs/..\\R.md", artifactKind: "code-review" }]]) {
    broken((release, events) => {
      events.find((e) => e.type === "dispatched" && e.detail.key === k).detail.writable = scope
      release.detail.scope = scope
    })
  }
  const original = await readFile(f.journalPath, "utf8")
  await changeJournal(f, (events) => { delete events.findLast((e) => e.type === "writer-released").detail.quote })
  const damaged = await readFile(f.journalPath, "utf8")
  assert.equal((await f.dispatch()).code, "STATE_CORRUPT")
  assert.equal((await f.release(k)).code, "STATE_CORRUPT", "不重放或用新凭证掩盖损坏日志")
  assert.equal(await readFile(f.journalPath, "utf8"), damaged)
  await writeFile(f.journalPath, original)
  assert.equal((await f.projection()).byKey.has(k), true)
})

test("真实撤销只失效对应旧会话，另包保持解除，再核实恢复；损坏的权威批次不能提交", async () => {
  const f = await fixture("release-sequence")
  ok(await f.call("plan", "--packages", JSON.stringify(["a", "b"].map((id) => ({ id, writable: [id + ".md:code-review"], done: [id], dependsOn: [] })))))
  const first = await f.dispatch()
  const a = first.waves.find((d) => d.package === "a"), b = first.waves.find((d) => d.package === "b")
  ok(await f.map(a.dispatchKey, "session-a"))
  ok(await f.map(b.dispatchKey, "session-b"))
  ok(await f.retire(a))
  ok(await f.release(a.dispatchKey))
  ok(await f.release(b.dispatchKey))
  const journal = await f.journal(), registry = await f.registry()
  assert.equal(releasedKeys(journal, registry).byKey.size, 2)
  for (const type of ["writer-release-revoked", "writer-activity"]) {
    for (const seq of [undefined, null, "8", -1, 1.5, journal.length, journal.length + 2, journal.length + 1]) {
      // 已知 key 但无法确定 sessionId，按 key 局部失效；序号错误也不能绕过。
      const record = { seq, type, detail: { key: a.dispatchKey, sessionId: null } }
      const projection = releasedKeys([...journal, record], registry)
      assert.equal(projection.byKey.has(a.dispatchKey), false, type + " " + String(seq))
      assert.equal(projection.byKey.has(b.dispatchKey), true)
      const unknown = releasedKeys([...journal, { ...record, detail: { key: "", sessionId: 42 } }], registry)
      assert.equal(unknown.byKey.size, 0, "归属未知保守失效全部此前解除")
    }
  }
  // 缺序的权威日志不执行；恢复可信原件后通过真实撤销验证局部失效。
  const valid = await readFile(f.journalPath, "utf8")
  await changeJournal(f, events => events.push({ type: "writer-release-revoked", detail: { key: a.dispatchKey, sessionId: "session-a" } }))
  assert.equal((await f.dispatch()).code, "STATE_CORRUPT")
  assert.equal((await f.release(a.dispatchKey)).code, "STATE_CORRUPT")
  await writeFile(f.journalPath, valid)
  assert.equal(ok(await f.revoke(a.dispatchKey)).idempotent, false)
  assert.equal((await f.dispatch()).code, "WRITER_SAFETY_UNKNOWN")
  assert.equal((await f.projection()).byKey.has(b.dispatchKey), true)
  assert.equal(ok(await f.release(a.dispatchKey)).idempotent, false)
  assert.equal((await f.projection()).byKey.size, 2)
  const next = await f.dispatch()
  assert.equal(next.stop, null, JSON.stringify(next))
  assert.equal(next.waves.length, 2)
})

test("同会话的两个派单别名共享撤销状态，重复撤销幂等且再次核实不吞掉新撤销", async () => {
  const f = await fixture("release-revoke-order")
  ok(await f.call("plan", "--packages", JSON.stringify(["a", "b"].map((id) => ({ id, writable: [id + ".md:code-review"], done: [id], dependsOn: [] })))))
  const first = await f.dispatch()
  const a = first.waves.find((d) => d.package === "a"), b = first.waves.find((d) => d.package === "b")
  const sessionId = "shared-session"
  // 模拟历史同会话的两个派单别名。
  ok(await f.map(a.dispatchKey, sessionId))
  await seedHistoricalAlias(f,b.dispatchKey,sessionId)
  ok(await f.retire(a))
  ok(await f.release(a.dispatchKey))
  ok(await f.release(b.dispatchKey))
  ok(await f.revoke(a.dispatchKey))
  assert.equal((await f.projection()).byKey.size, 0)
  assert.equal((await f.dispatch()).code, "WRITER_SAFETY_UNKNOWN")
  ok(await f.release(a.dispatchKey))
  ok(await f.release(b.dispatchKey))
  assert.equal((await f.projection()).byKey.size, 2)
  const before = await f.journal()
  assert.equal(ok(await f.revoke(a.dispatchKey)).idempotent, false, "旧损坏序号不应吞掉最新撤销")
  const after = await f.journal()
  assert.equal(after.length, before.length + 1)
  assert.equal(after.at(-1).type, "writer-release-revoked")
  assert.equal(after.at(-1).detail.sessionId, sessionId)
  assert.equal((await f.projection()).byKey.size, 0)
  assert.equal((await f.dispatch()).code, "WRITER_SAFETY_UNKNOWN")
  assert.equal(ok(await f.revoke(b.dispatchKey)).idempotent, true, "同会话的别名已撤销")
  assert.equal((await f.journal()).length, after.length)

  // 仅 a 再核实，按 b 撤销仍须使同会话的 a 失效。
  ok(await f.release(a.dispatchKey))
  assert.equal((await f.projection()).byKey.has(b.dispatchKey), false)
  assert.equal(ok(await f.revoke(b.dispatchKey)).idempotent, false)
  assert.equal((await f.projection()).byKey.size, 0)
  const settled = await f.journal()
  assert.equal(ok(await f.revoke(a.dispatchKey)).idempotent, true)
  assert.equal((await f.journal()).length, settled.length)
})

test("零映射冻结 expectedAgentId 可解除，released_rebuilt 只能使用新会话，未创建重建 key 可再次作废", async () => {
  const f = await reworkFixture("release-continuation")
  const d = wave(await f.dispatch()), k = d.dispatchKey
  assert.equal(d.expectedAgentId,(await f.registry()).mappings[f.owner.dispatchKey])
  assert.equal((await f.registry()).mappings[k], undefined)
  ok(await f.retire(d))
  assert.equal((await f.dispatch()).code, "WRITER_SAFETY_UNKNOWN")
  assert.equal(ok(await f.release(k)).sessionId,d.expectedAgentId)
  const next = wave(await f.dispatch())
  assert.equal(next.replacesSessionId,d.expectedAgentId)
  assert.equal(next.rebuildsFreshSession, true)
  assert.equal((await f.map(next.dispatchKey, "challenger-example")).code, "AGENT_MAP_CONFLICT")
  assert.equal((await f.map(next.dispatchKey,d.expectedAgentId)).ok,false)
  ok(await f.retire(next))
  assert.equal((await f.dispatch()).code,'WRITER_SAFETY_UNKNOWN','未知重建收单不能从无映射推断停写')
  ok(await f.release(next.dispatchKey))
  const rebuilt = wave(await f.dispatch())
  assert.equal(rebuilt.rebuildsFreshSession, true)
  ok(await f.map(rebuilt.dispatchKey, deterministicSessionId(f.name, rebuilt.dispatchKey)))
})

test("实际冻结目标登记后可解除，原会话迟到拒收按日志序失效", async () => {
  const f = await fixture("release-deterministic",{controlled:true})
  const d = wave(await f.dispatch(...writable)), k = d.dispatchKey
  ok(await f.map(k,deterministicSessionId(f.name,k)));ok(await f.retire(d))
  // 有真实原会话绑定的迟到活动，使解除证据失效。
  assert.equal((await f.deliver(k)).ok, false)
  assert.equal((await f.dispatch()).code, "WRITER_SAFETY_UNKNOWN")
  const id = deterministicSessionId(f.name, k)
  assert.equal((await f.journal()).find((e) => e.type === "dispatched").detail.deterministicTargetId, id)
  assert.equal(ok(await f.release(k)).sessionId, id)
  assert.equal((await f.projection()).byKey.has(k), true)
  assert.equal((await f.deliver(k)).ok, false)
  assert.equal((await f.journal()).at(-1).type, "writer-activity")
  assert.equal((await f.projection()).byKey.has(k), false)
  assert.equal((await f.dispatch()).code, "WRITER_SAFETY_UNKNOWN")
  assert.equal(ok(await f.release(k)).idempotent, false)
  assert.equal(wave(await f.dispatch()).role, "owner")
})

test("同会话合法新报告使解除失效；无变化的幂等重交不增加活动事实", async () => {
  const f = await reworkFixture("release-alias")
  const r=wave(await f.dispatch());ok(await f.map(r.dispatchKey,r.expectedAgentId));ok(await f.retire(r));ok(await f.release(r.dispatchKey))
  assert.equal((await f.deliver(f.owner.dispatchKey)).idempotent, true)
  assert.equal((await f.projection()).byKey.has(r.dispatchKey), true)
  await writeFile(path.join(f.root, "R.md"), "v2", "utf8")
  assert.equal((await f.deliver(f.owner.dispatchKey, "R.md", "重新修订")).ok, false)
  assert.equal((await f.projection()).byKey.has(r.dispatchKey), false)
})

test("解除会话仍有未结映射或冻结期望会话复用时拒绝", async () => {
  for (const mapped of [true, false]) {
    const f = await fixture(mapped ? "release-in-use-map" : "release-in-use-frozen")
    const d = wave(await f.dispatch(...writable)), k = d.dispatchKey
    ok(await f.map(k, "shared-session"))
    ok(await f.retire(d))
    await seedDispatch(f.root, f.name, { key: "alias-key", waveId: "wv2", stage: "code-review", kind: "review", role: "challenger", round: 1, continuation: !mapped, writable: [], ...(mapped ? {} : { expectedAgentId: "shared-session" }) })
    if(mapped)await seedHistoricalAlias(f,"alias-key","shared-session")
    assert.equal((await f.release(k)).code, "RELEASE_SESSION_IN_USE")
  }
})

test("新账本冻结的续派身份来自权威日志；映射视图损坏不能使错映变有效", async () => {
  for (const terminal of [true, false]) {
    const f = await reworkFixture(terminal ? "cache-terminal" : "cache-managed", { terminal })
    const normal = wave(await f.next()), key = normal.dispatchKey
    const original=(await f.registry()).mappings[f.owner.dispatchKey];assert.equal(normal.expectedAgentId,original);assert.equal((await f.call("run")).inflight[0].sessionId,original)
    const registry = await f.registry()
    const damaged = JSON.stringify({ ...registry, mappings: { ...registry.mappings, [key]: "challenger-example" } })
    await writeFile(f.registryPath, damaged)
    assert.equal((await f.map(key, "challenger-example")).code, "AGENT_MAP_CONFLICT")
    assert.equal(await readFile(f.registryPath, "utf8"), damaged, "拒绝不把缓存中的错误映射登记为事实")
    const fresh = terminal ? "fresh-terminal-session" : deterministicSessionId(f.name, key)
    assert.equal(ok(await f.map(key, fresh)).idempotent, false)
    assert.equal(ok(await f.map(key, fresh)).idempotent, true)
  }
})

test("普通续派和 session-reset 重建均禁止跨角色错映已有会话", async () => {
  const f = await reworkFixture("continuation-map", { terminal: true })
  const normal = wave(await f.terminal())
  assert.equal(normal.expectedAgentId, "owner-example")
  assert.equal((await f.map(normal.dispatchKey, "challenger-example")).code, "AGENT_MAP_CONFLICT")
  // 新任务完成换模型确认后，重建也不得借用 Challenger 的旧 ID。
  const r = await reworkFixture("reset-map", { terminal: true })
  ok(await r.call("roles", "--set", "owner=fx-senior/fx-senior"))
  const card = await r.terminal()
  assert.equal(cardView(card).code, "REQUIRES_FRESH_SESSION")
  ok(await r.call("decide", "--choice", "2", "--decision-id", cardView(card).decisionId))
  const reset = wave(await r.terminal())
  assert.equal(reset.sessionReset, true)
  assert.equal((await r.map(reset.dispatchKey, "challenger-example")).code, "AGENT_MAP_CONFLICT")
  assert.equal((await r.map(reset.dispatchKey, "owner-example")).code, "AGENT_MAP_CONFLICT")
  ok(await r.map(reset.dispatchKey, "new-session"))
})

test("终端 wait-inflight 在解除撤销后阻断未登记补派与映射；重新核实可恢复原 key", async () => {
  const f = await fixture("terminal-inflight")
  const d = wave(await f.terminal(...writable)), k = d.dispatchKey
  ok(await f.map(k, "old-session"))
  ok(await f.retire(d))
  ok(await f.release(k))
  const next = wave(await f.terminal())
  ok(await f.revoke(k))
  assert.equal((await f.terminal()).code, "WRITER_SAFETY_UNKNOWN")
  assert.equal((await f.map(next.dispatchKey, "new-session")).code, "ATTEMPT_WRITER_SAFETY_UNKNOWN")
  ok(await f.release(k))
  assert.equal((await f.terminal()).inflight[0].key, next.dispatchKey)
  assert.ok(["RELEASE_SESSION_IN_USE","AGENT_MAP_CONFLICT"].includes((await f.map(next.dispatchKey,"old-session")).code))
  ok(await f.map(next.dispatchKey, "new-session"))
})

test("abort 与 retire 并发：同一单包波恰有一个终态，随后可安全重开", async () => {
  const f = await fixture("abort-race",{controlled:true})
  const d = wave(await f.dispatch(...writable)), k = d.dispatchKey
  const [a, r] = await Promise.all([f.abort(k), f.retire(d)])
  assert.notEqual(a.ok, r.ok, JSON.stringify([a, r]))
  assert.equal(a.ok ? r.code : a.code, a.ok ? "RETIRE_SETTLED_WAVE" : "DISPATCH_SUPERSEDED")
  const events = (await f.journal()).filter((e) => ["dispatch-aborted", "dispatch-superseded"].includes(e.type))
  assert.equal(events.length, 1)
  assert.equal(wave(await f.dispatch()).waveId, "wv2")
})
