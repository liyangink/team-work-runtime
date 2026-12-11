// 原套件按行为拆分；公共夹具不注册测试。
import { assert, cardView, changeJournal, deterministicSessionId, fixture, ok, path, readFile, releasedKeys, reworkFixture, seedDispatch, seedHistoricalAlias, test, verdict, wave, writable, writeFile } from "../support/runtime-v3-dead-gate.mjs"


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
