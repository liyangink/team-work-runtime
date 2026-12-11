// 原套件按行为拆分；公共夹具不注册测试。
import { abortedKeys, appendEvent, assert, cardView, changeJournal, deterministicSessionId, fixture, ok, path, readFile, releasedKeys, reworkFixture, seedHistoricalAlias, test, verdict, wave, writable, writeFile } from "./support/runtime-v3-dead-gate.mjs"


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
