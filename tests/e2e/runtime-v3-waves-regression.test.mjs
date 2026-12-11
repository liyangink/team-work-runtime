// 原套件按行为拆分；公共夹具不注册测试。
import { FIX_POLICY, FIX_WORKFLOW, KEY_RE, PKGS2, VERDICT, asLegacyTask, assert, autoCaller, cardView, decisionView, deliverContent, deriveTask, effectiveBlockedSet, fixtureTexts, inflightBatch, loadTask, makeProject, mkdir, openTask, packageLives, path, projectReportsFromJournal, projectRounds, rawPublicTw, readFile, reportEvidence, reviewAccept, rm, seedConvergedStage, stageProjection, test, tw, writeFile } from "../support/runtime-v3-waves-regression.mjs"


// —— 台账复现 1：人工门 rework 在途幂等（V3-E2E-01）——

test("V3-E2E-01：人工门 rework 后 run×2 / dispatch-plan / 混用 / Promise.all 并发均返回同一 wait-inflight，journal 不增长", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "inflight-t")
  const card = await call(["dispatch-plan", "--task", "inflight-t", "--json"])
  assert.equal(card.stop, "awaiting-user")
  await call(["decide", "--task", "inflight-t", "--choice", "2", "--note", "返工"])
  const first = await call(["dispatch-plan", "--task", "inflight-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(first.stop, null)
  assert.equal(first.waves[0].kind, "respond")
  const key = first.waves[0].dispatchKey
  // 串行 run
  const again = await call(["dispatch-plan", "--task", "inflight-t", "--json"])
  assert.equal(again.stop, "wait-inflight")
  assert.equal(again.inflight?.[0]?.key??again.dispatchKey,key)
  // dispatch-plan
  const plan = await call(["dispatch-plan", "--task", "inflight-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(plan.stop, "wait-inflight")
  assert.equal(plan.inflight[0].key,key)
  // 混用 + 并发（任意顺序均幂等）
  const [a, b, c, d] = await Promise.all([
    call(["dispatch-plan", "--task", "inflight-t", "--json"]),
    call(["dispatch-plan", "--task", "inflight-t", "--json", "--fixture-plan", "R.md:code-review"]),
    call(["dispatch-plan", "--task", "inflight-t", "--json"]),
    call(["dispatch-plan", "--task", "inflight-t", "--json", "--fixture-plan", "R.md:code-review"]),
  ])
  assert.ok([a, b, c, d].every((r) => (r.transition ?? r.stop) === "wait-inflight"), "并发/混用全部 wait-inflight")
  assert.ok([a, b, c, d].every((r) => r.inflight?.[0]?.key===key), "全部返回同一在途 key")
  const task = await loadTask(root, "inflight-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.journal.filter((e) => e.type === "dispatched").length, 4, "首轮三角色 + 返工 respond 一条，重复推进零新增")
})

// —— 台账复现 2：成员身份链（V3-E2E-02）+ F4 回溯 ——

test("V3-E2E-02：Owner 三轮连续派发 expectedAgentId 始终解析（倒序回溯，非紧邻 key）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "chain-t")
  const d1 = await call(["dispatch-plan", "--task", "chain-t", "--json", "--fixture-plan", "R.md:code-review"])
  await call(["agent-map", "--task", "chain-t", "--key", d1.waves[0].dispatchKey, "--agent", "child-O"])
  await deliverContent(call, root, "chain-t", d1.waves[0].dispatchKey, "R.md", "v1")
  const rv1 = await call(["dispatch-plan", "--task", "chain-t", "--json"])
  await call(["review", "--task", "chain-t", "--key", rv1.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl1 = await call(["dispatch-plan", "--task", "chain-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = pl1.waves[0]
  assert.equal(k2.continuation, true)
  assert.equal(k2.expectedAgentId, "child-O", "第二次续派解析原 Owner（原实现只看紧邻 key 必断）")
  assert.equal(k2.expectedAgentIdMissing, undefined)
  await deliverContent(call, root, "chain-t", k2.dispatchKey, "R.md", "v2")
  const rv2 = await call(["dispatch-plan", "--task", "chain-t", "--json"])
  await call(["review", "--task", "chain-t", "--key", rv2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "再修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"再修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl2 = await call(["dispatch-plan", "--task", "chain-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k3 = pl2.waves[0]
  assert.equal(k3.expectedAgentId, "child-O", "第三次续派（映射链中间隔无映射 key）仍解析原 Owner")
})

test("F4/V3-E2E-02：Expert 重裁三次连续派发可解析——首裁 fresh、重裁 continuation 并解析原 Expert（台账门槛 3 Expert 侧，D3 同角色回溯）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "vdct-t")
  const d1 = await call(["dispatch-plan", "--task", "vdct-t", "--json", "--fixture-plan", "R.md:code-review"])
  await call(["agent-map", "--task", "vdct-t", "--key", d1.waves[0].dispatchKey, "--agent", "child-O"])
  await deliverContent(call, root, "vdct-t", d1.waves[0].dispatchKey, "R.md", "v1")
  const verdictJson = (outcome) => JSON.stringify({ outcome, rationale: "r", confidence: "high", recommendedAction: "a" })
  const mustFix = (statement) => '[{"severity":"risk","statement":"' + statement + '","disposition":"must-fix","scope":{"kind":"all-covered"}}]'
  const plan = () => call(["dispatch-plan", "--task", "vdct-t", "--json"])
  const planOwner = () => call(["dispatch-plan", "--task", "vdct-t", "--json", "--fixture-plan", "R.md:code-review"])
  // 首裁：无既有 Expert 报告 → fresh（continuation=false、无 expectedAgentId 字段）
  const c1 = (await plan()).waves[0]
  await call(["review", "--task", "vdct-t", "--key", c1.dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const v1 = (await plan()).waves[0]
  assert.equal(v1.role, "expert")
  assert.equal(v1.continuation, false, "首裁 fresh 新会话")
  assert.equal(v1.expectedAgentId, undefined)
  assert.equal(v1.expectedAgentIdMissing, undefined)
  await call(["agent-map", "--task", "vdct-t", "--key", v1.dispatchKey, "--agent", "child-E1"])
  await call(["review", "--task", "vdct-t", "--key", v1.dispatchKey, "--summary", "v", "--findings", mustFix("首轮需修"), "--verdict", "rework"])
  // 第二轮：respond → 交付 → challenger accept → 重裁 1 解析原 Expert
  const k2 = (await planOwner()).waves[0]
  assert.equal(k2.expectedAgentId, "child-O", "Owner 续派照常解析")
  await deliverContent(call, root, "vdct-t", k2.dispatchKey, "R.md", "v2")
  const c2 = (await plan()).waves[0]
  await call(["review", "--task", "vdct-t", "--key", c2.dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const v2 = (await plan()).waves[0]
  assert.equal(v2.role, "expert")
  assert.equal(v2.continuation, true, "重裁为续派（verdict 波带 continuation）")
  assert.equal(v2.expectedAgentId, "child-E1", "重裁按同角色倒序回溯解析原 Expert（原实现每次重裁断链 fresh）")
  await call(["review", "--task", "vdct-t", "--key", v2.dispatchKey, "--summary", "v", "--findings", mustFix("次轮需修"), "--verdict", "rework"])
  // 第三轮：重裁 2 仍解析同一 Expert（三次连续派发身份稳定）
  const k3 = (await planOwner()).waves[0]
  await deliverContent(call, root, "vdct-t", k3.dispatchKey, "R.md", "v3")
  const c3 = (await plan()).waves[0]
  await call(["review", "--task", "vdct-t", "--key", c3.dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const v3 = (await plan()).waves[0]
  assert.equal(v3.continuation, true)
  assert.equal(v3.expectedAgentId, "child-E1", "第三次裁决仍解析原 Expert（映射链间断不断链）")
  await call(["review", "--task", "vdct-t", "--key", v3.dispatchKey, "--summary", "v", "--verdict", "accept"])
  await call(["route", "--task", "vdct-t", "--route", "e2e", "--decision", "skip", "--basis", "测试"])
  const gate = await call(["dispatch-plan", "--task", "vdct-t", "--json"])
  assert.equal(gate.stop, "awaiting-user", "三轮裁决收敛后进入人工门")
})

// —— 台账复现 4 + F5：人工门返工结构因果（人工门用例 1）——

test("V3-E2E-04/F5：决定前旧 key 同/异内容重交均不能完成返工；只认绑定 respond 波报告", async () => {
  const root = await makeProject()
  const { call, dispatchKey: k1 } = await seedConvergedStage(root, "imp-t")
  const card = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  await call(["decide", "--task", "imp-t", "--choice", "2", "--note", "返工"])
  const first = await call(["dispatch-plan", "--task", "imp-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(first.waves[0].kind, "respond")
  const k2 = first.waves[0].dispatchKey
  // 旧 key 同字节重交 → 幂等，不消费返工（新协议幂等判据 = 磁盘原始字节 SHA 一致）
  const idem = await deliverContent(call, root, "imp-t", k1, "R.md", "报告", "s")
  assert.equal(idem.idempotent, true)
  const w1 = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  assert.equal(w1.stop, "wait-inflight", "同内容旧 key 重交后仍在途（绑定波未交付）")
  assert.equal(w1.inflight?.[0]?.key??w1.dispatchKey,k2)
  // 当前基线由绑定 respond 波正式发布后，旧 key 不得再替换这个版本。
  const fixed = await deliverContent(call, root, "imp-t", k2, "R.md", "绑定波真正修复", "修复")
  assert.equal(fixed.accepted, true)
  const changed = await call(["deliver", "--task", "imp-t", "--key", k1, "--outcome", "delivered", "--summary", "旧 key 迟到修订", "--paths", "R.md"])
  assert.equal(changed.ok, false, "旧派单不能覆盖当前材料基线")
  assert.match(changed.message, /基线版本已变化/)
  const rv = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  assert.equal(rv.waves[0].role, "challenger")
  await reviewAccept(call, "imp-t", rv.waves[0].dispatchKey)
  const ve = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  await reviewAccept(call, "imp-t", ve.waves[0].dispatchKey, VERDICT)
  const gate = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  assert.equal(gate.stop, "awaiting-user", "返工完成后重新呈人工门卡")
  assert.notEqual(cardView(gate).decisionId, cardView(card).decisionId, "制品变化后旧卡不再复用")
  await call(["decide", "--task", "imp-t", "--choice", "1"])
  const done = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  assert.equal(done.stop, "completed")
  const task = await loadTask(root, "imp-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const bound = task.journal.find((e) => e.type === "dispatched" && e.detail.key === k2)
  assert.match(bound.detail.causeDecisionId ?? "", /^dec-/, "respond 派发抄写返工决定（causeDecisionId，P4）")
})

test("V3-E2E-04/F5：实际绑定返工在途时，原报告合法修订不能充当当前回应", async t => {
  const root = await makeProject(), name = "pending-rework-revision"
  t.after(() => rm(root, { recursive: true, force: true }))
  const { call, dispatchKey: originalKey } = await seedConvergedStage(root, name)
  const args = ["--task", name], push = () => call(["dispatch-plan", ...args])
  const load = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const card = await push()
  assert.equal(cardView(card).kind, "human-gate")
  const decisionId = cardView(card).decisionId
  assert.equal((await call(["decide", ...args, "--decision-id", decisionId, "--choice", "2", "--note", "实际要求返工"])).ok, true)
  const plan = await push()
  assert.equal(plan.stop, null)
  const bound = plan.waves[0]
  assert.equal(bound.kind, "respond")
  const before = await load()
  const binding = before.journal.find(e => e.type === "dispatched" && e.detail.key === bound.dispatchKey)
  assert.equal(binding.detail.causeDecisionId, decisionId)
  const v1 = stageProjection(before).material.get(null).report
  assert.equal(v1.dispatchKey, originalKey)

  // 实际新租约已替代回应资格；旧报告字节仍是 B，但不能发布新报告或充当当前回应。
  const revised = await call(["deliver", ...args, "--key", originalKey, "--outcome", "delivered", "--summary", "补充原报告检查结果", "--paths", "R.md", "--checks", JSON.stringify([{ name: "格式核对", result: "pass" }])])
  assert.equal(revised.ok, false, JSON.stringify(revised))
  const after = await load(), projection = stageProjection(after), current = projection.material.get(null).report
  assert.equal(current.ver, 1)
  assert.deepEqual(current.files, v1.files)
  assert.deepEqual(after.journal,before.journal,"旧租约拒绝不能改材料或检查历史")
  assert.ok(!after.reports.some(r => r.dispatchKey === bound.dispatchKey), "尚无本次实际返工回应")
  assert.deepEqual(inflightBatch(after).open.map(d => d.key), [bound.dispatchKey])
  const waiting = await push()
  assert.equal(waiting.stop, "wait-inflight", "原报告的较晚新版本不能兑现绑定返工")
  assert.equal(waiting.inflight[0].key,bound.dispatchKey)
  assert.equal(waiting.waves?.length??0,0)
  assert.equal((await load()).journal.length, after.journal.length, "不因原报告修订另签门或派发另一波")
  // 原 respond 冻结的基线若已失鲜，应走真实停写／重新派发通路；不要求其旧权限继续接受提交。
})

test("F5：blocked → converge-user 不无限重派；重派 respond 绑定同一返工决定；再 blocked 仍回仲裁卡", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "blk-t")
  await call(["dispatch-plan", "--task", "blk-t", "--json"])
  await call(["decide", "--task", "blk-t", "--choice", "2", "--note", "返工"])
  const first = await call(["dispatch-plan", "--task", "blk-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = first.waves[0].dispatchKey
  await call(["deliver", "--task", "blk-t", "--key", k2, "--outcome", "blocked", "--summary", "无法完成返工"])
  const card = await call(["dispatch-plan", "--task", "blk-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(card.stop, "awaiting-user")
  assert.match(cardView(card).question, /无法完成本次返工/, "blocked → 人工仲裁（消费规则 2）")
  assert.deepEqual(cardView(card).choices.map((c) => c.label), ["重派 respond", "结束任务"], "blocked 卡专用两选项，不沿用「追加一轮」")
  const again = await call(["run", "--task", "blk-t"])
  assert.equal(again.decisionId, cardView(card).decisionId, "静止：重复推进不签新卡、不重派")
  const task = await loadTask(root, "blk-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.journal.filter((e) => e.type === "dispatched").length, 4, "首轮三角色 + 返工 respond 一条，blocked 后零新增派发")
  await call(["decide", "--task", "blk-t", "--choice", "1", "--note", "用户已核实本次阻碍条件，明确重派原回应"])
  const actual=await rawPublicTw(['status','blk-t'],{projectRoot:root}),slot=actual.ready.slots[0];assert.equal(slot.humanFollowup.decisionId,cardView(card).decisionId);assert.equal(slot.humanFollowup.grant,'rework-rerun');assert.equal(slot.humanFollowup.note,'用户已核实本次阻碍条件，明确重派原回应');assert.ok(slot.feedback.some(r=>r.report==='deliver-'+k2+'@1'&&r.summary==='无法完成返工'))
  const rerun = await call(["dispatch-plan", "--task", "blk-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.match(rerun.waves[0].prompt,/无法完成返工/);assert.match(rerun.waves[0].prompt,/用户已核实本次阻碍条件，明确重派原回应/)
  assert.equal(rerun.waves[0].kind, "respond", "用户选择重派 → 新 respond 波")
  const k3 = rerun.waves[0].dispatchKey
  assert.notEqual(k3, k2)
  const t2 = await loadTask(root, "blk-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const causes = t2.journal.filter((e) => e.type === "dispatched" && e.detail.causeDecisionId).map((e) => e.detail.causeDecisionId)
  assert.equal(new Set(causes).size, 1, "两次 respond 绑定同一返工决定（causeDecisionId 一致）")
  await call(["deliver", "--task", "blk-t", "--key", k3, "--outcome", "blocked", "--summary", "仍无法完成"])
  const card2 = await call(["dispatch-plan", "--task", "blk-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(card2.stop, "awaiting-user")
  assert.match(cardView(card2).question, /无法完成本次返工/, "再次 blocked 仍回仲裁卡，不无限重派 respond")
})

test("有效 blocked（新协议提交序）：同毫秒与墙钟回拨、精确恢复报告版本、连续包生命期及包隔离", async t => {
  const root = await makeProject(), call = autoCaller(root), name = "blocked-order"
  t.after(() => rm(root, { recursive: true, force: true }))
  const args = ["--task", name], plan = JSON.parse(PKGS2)
  const load = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const block = (w, summary) => call(["deliver", ...args, "--key", w.dispatchKey, "--outcome", "blocked", "--summary", summary])
  const planPackages = items => call(["plan", ...args, "--packages", JSON.stringify(items)])
  const ref = async pkg => {
    const run = await call(["run", ...args])
    const item = run.blockedPackages.find(x => x.package === pkg)
    assert.ok(item?.ref, JSON.stringify(run))
    return item.ref
  }
  const recover = async (pkg, action) => {
    const recovery = await call(["plan", ...args, "--resolve-blocked", JSON.stringify({ package: pkg, action, reason: "用户明确选择本包恢复方式" }), "--blocked-ref", await ref(pkg)])
    assert.equal(recovery.kind, "package-recovery", JSON.stringify(recovery))
    assert.equal((await call(["decide", ...args, "--decision-id", recovery.decisionId, "--choice", "1"])).ok, true)
  }
  const refs = projection => Object.fromEntries([...projection.blocked].map(([pkg, report]) => [pkg, report.dispatchKey + "#v" + report.ver]))
  // 所有业务事件来自实际 CLI，不补造 report-accepted、恢复事件或包实例；只在内存重放中改变顶层时钟。
  async function assertBlocked(expected) {
    const task = await load()
    assert.equal(task.protocol, "lease/1")
    const actual = stageProjection(task)
    assert.deepEqual(refs(actual), expected)
    for (const at of [() => "2026-01-01T00:00:00.000Z", seq => new Date(Date.UTC(2026, 0, 1) - seq * 1000).toISOString()]) {
      const journal = task.journal.map(e => ({ ...e, at: at(e.seq) }))
      const reports = projectReportsFromJournal([], journal).reverse()
      assert.deepEqual(refs(stageProjection({ ...task, journal, reports })), expected, "同毫秒、回拨及报告输入顺序都不能改变真实提交序的恢复效果")
    }
    return { task, projection: actual }
  }
  await openTask(root, name)
  assert.equal((await planPackages(plan)).ok, true)
  const first = await call(["dispatch-plan", ...args])
  assert.equal(first.stop, null)
  const a = first.waves.find(w => w.package === "store"), b = first.waves.find(w => w.package === "intake")
  const a1 = a.dispatchKey + "#v1", a2 = a.dispatchKey + "#v2", b1 = b.dispatchKey + "#v1"
  assert.equal((await block(a, "甲包受阻")).accepted, true)
  await assertBlocked({ store: a1 })
  assert.equal((await block(b, "乙包受阻")).accepted, true)
  const initial = await assertBlocked({ store: a1, intake: b1 })
  const originalLife = initial.projection.blocked.get("store").packageLife
  const bLife = initial.projection.blocked.get("intake").packageLife

  // 在真实恢复提交前，同 key 的诚实更正产生新 blocked 版本；只可消费当前实际报告版。
  const revised = await block(a, "甲包仍有新的阻碍信息")
  assert.equal(revised.accepted, true, JSON.stringify(revised))
  assert.equal(revised.ver, 2)
  const newer = await assertBlocked({ store: a2, intake: b1 })
  assert.equal(await ref("store"), a2, "旧版恢复不能清除新的 blocked 版本")
  const oldRecovery=await call(['plan',...args,'--resolve-blocked',JSON.stringify({package:'store',action:'retry',reason:'旧报告版本'}),'--blocked-ref',a1]);assert.equal(oldRecovery.ok,false);assert.deepEqual((await assertBlocked({store:a2,intake:b1})).task.journal,newer.task.journal)

  const changed = plan.map(p => p.id === "store" ? { ...p, done: ["明确本包新的验收条目"] } : p)
  assert.equal((await planPackages(changed)).ok, true)
  const replanned = await assertBlocked({ store: a2, intake: b1 })
  assert.deepEqual(fixtureTexts(replanned.task.packages.find(p => p.id === "store").done), changed[0].done)
  assert.equal(packageLives(replanned.task.journal, replanned.projection.stageEntrySeq).get("store").life, originalLife, "合同修订不结束连续包实例，也不解除 blocked")
  const held = await call(["dispatch-plan", ...args])
  assert.equal(held.stop, "awaiting-user", "旧版恢复及改计划均不能重派新版受阻包")
  assert.equal(held.waves?.length??0,0)
  await recover("store", "retry")
  await assertBlocked({ intake: b1 })
  const retryReady=await rawPublicTw(['status',...args],{projectRoot:root});assert.deepEqual(retryReady.ready.slots.map(s=>s.slot),['owner@store']);const blockedFeedback=retryReady.ready.slots[0].feedback.filter(r=>r.outcome==='blocked');assert.deepEqual(blockedFeedback.map(r=>[r.report,r.summary]),[['deliver-'+a.dispatchKey+'@2','甲包仍有新的阻碍信息']])
  const retry = await call(["dispatch-plan", ...args])
  assert.match(retry.waves[0].prompt,/甲包仍有新的阻碍信息/);assert.doesNotMatch(retry.waves[0].prompt,/甲包受阻|乙包受阻/)
  assert.deepEqual(retry.waves.map(w => w.package), ["store"], "只重派已恢复的包")
  assert.notEqual(retry.waves[0].dispatchKey, a.dispatchKey)
  await assertBlocked({ intake: b1 })
  assert.equal((await deliverContent(call, root, name, retry.waves[0].dispatchKey, "S.md", "实际解决甲包阻碍")).accepted, true)
  const delivered = await assertBlocked({ intake: b1 })
  assert.equal(delivered.projection.material.get("store").report.dispatchKey, retry.waves[0].dispatchKey)
  assert.ok(delivered.projection.material.get("store").report.commitSeq > delivered.task.reports.find(r => r.dispatchKey === a.dispatchKey && r.ver === 2).commitSeq)

  // 乙无有效材料，用户可以明确移出后同名重加；旧报告只在审计历史中，不是新包的阻碍。
  await recover("intake", "remove")
  await assertBlocked({})
  assert.equal((await planPackages(changed)).ok, true)
  const rejoined = await assertBlocked({})
  assert.notEqual(packageLives(rejoined.task.journal, rejoined.projection.stageEntrySeq).get("intake").life, bLife)
  assert.ok(rejoined.task.reports.some(r => r.dispatchKey === b.dispatchKey && r.packageLife === bLife))
  assert.ok(!rejoined.projection.reports.some(r => r.dispatchKey === b.dispatchKey), "同名新实例不继承历史 blocked")
  // 先走真实当前组合独审，再进入同名新生包的首派；不假定调度器优先发新包。
  const before=rejoined.task.journal,old=await rawPublicTw(['status',...args,'--report','deliver-'+b.dispatchKey+'@1'],{projectRoot:root});assert.equal(old.history,true);assert.equal(old.payload.summary,'乙包受阻');assert.deepEqual((await load()).journal,before)
  const independent=await call(['dispatch-plan',...args]);assert.equal(independent.waves[0].role,'challenger');assert.doesNotMatch(independent.waves[0].prompt,/乙包受阻/);await reviewAccept(call,name,independent.waves[0].dispatchKey)
  const adjudicator=await call(['dispatch-plan',...args]);assert.equal(adjudicator.waves[0].role,'expert');assert.doesNotMatch(adjudicator.waves[0].prompt,/乙包受阻/);await reviewAccept(call,name,adjudicator.waves[0].dispatchKey,VERDICT)
  const current=await rawPublicTw(['status',...args],{projectRoot:root}),slot=current.ready.slots.find(s=>s.slot==='owner@intake');assert.ok(slot,JSON.stringify(current));assert.ok(!slot.feedback?.some(x=>x.outcome==='blocked'));assert.doesNotMatch(JSON.stringify(slot),/乙包受阻/)
  const fresh=await call(['dispatch-plan',...args]),member=fresh.waves.find(w=>w.package==='intake');assert.ok(member);assert.notEqual(member.dispatchKey,b.dispatchKey);assert.doesNotMatch(member.prompt,/乙包受阻|上一轮 blocked 原因/)
})

test("F5×produceBlocked 交叉：人工门 rework 多包一 delivered 一 blocked → 出 F5 仲裁卡（不被 produceBlocked 遮蔽）；重派交付后不再触发 blocked 仲裁", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "xblk-t")
  await call(["plan", "--task", "xblk-t", "--packages", PKGS2])
  // 走完评审链到人工门：两包交付 → review accept → verdict accept → e2e skip
  const d1 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  await deliverContent(call, root, "xblk-t", kS, "S.md", "store v1")
  await deliverContent(call, root, "xblk-t", kI, "I.md", "intake v1")
  const rv1 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  await reviewAccept(call, "xblk-t", rv1.waves[0].dispatchKey)
  const ve1 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  await reviewAccept(call, "xblk-t", ve1.waves[0].dispatchKey, VERDICT)
  await call(["route", "--task", "xblk-t", "--route", "e2e", "--decision", "skip", "--basis", "测试"])
  await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  await call(["decide", "--task", "xblk-t", "--choice", "2", "--note", "返工"])
  // 人工门 rework → 绑定 respond 覆盖波（两包，causeDecisionId）
  const r1 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(r1.waves.length, 2, "返工覆盖波含全部包")
  const kS2 = r1.waves.find((x) => x.package === "store").dispatchKey
  const kI2 = r1.waves.find((x) => x.package === "intake").dispatchKey
  await deliverContent(call, root, "xblk-t", kS2, "S.md", "store v2 修复", "修store")
  await call(["deliver", "--task", "xblk-t", "--key", kI2, "--outcome", "blocked", "--summary", "intake 需要范围外文件，无法返工"])
  // 评审链消化 store 的修复交付；challenger rework 点名 blocked 的 intake → 无可派波（intake 被有效 blocked 过滤）
  const rv2 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(rv2.waves[0].role, "challenger")
  await call(["review", "--task", "xblk-t", "--key", rv2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "intake 仍需修", "--findings", JSON.stringify([{ severity: "risk", statement: "intake 待修", disposition: "must-fix", scope: { kind: "packages", ids: ["intake"] } }])])
  const ve2 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(ve2.waves[0].role, "expert", "core 场景 store 修复先过裁决")
  await reviewAccept(call, "xblk-t", ve2.waves[0].dispatchKey, VERDICT)
  // 无可派波 + intake 有效 blocked → nextWave 出 produceBlocked 场景，但人工门 rework 绑定在场 →
  // derive 让位 F5：出 reworkBlocked 仲裁卡（decide 语义），不被 produceBlocked 卡遮蔽成 re-scope
  const card = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(card.stop, "awaiting-user")
  assert.notEqual(cardView(card).next, "re-scope", "不被 produceBlocked 静止卡遮蔽")
  assert.match(cardView(card).question, /无法完成本次返工/, "出 F5 消费规则 2 的 reworkBlocked 仲裁卡")
  assert.deepEqual(cardView(card).choices.map((c) => c.label), ["重派 respond", "结束任务"])
  // 用户选择重派 → 新绑定 respond 波（同决定、含绑定波整波包集）→ 两包本轮均完成 → 评审链 →
  // gate 分支消费规则 2 不再被旧 blocked 报告触发（新绑定波报告全 delivered；blocked 投影已解除）
  await call(["decide", "--task", "xblk-t", "--choice", "1"])
  const r2 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(r2.waves.length, 2, "rework-rerun 覆盖波仍含全部包")
  await deliverContent(call, root, "xblk-t", r2.waves.find((x) => x.package === "store").dispatchKey, "S.md", "store v3 再修", "再修store")
  await deliverContent(call, root, "xblk-t", r2.waves.find((x) => x.package === "intake").dispatchKey, "I.md", "intake v2 修复", "修intake")
  const rv3 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  await reviewAccept(call, "xblk-t", rv3.waves[0].dispatchKey)
  const ve3 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  await reviewAccept(call, "xblk-t", ve3.waves[0].dispatchKey, VERDICT)
  const gate = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(gate.stop, "awaiting-user")
  assert.doesNotMatch(cardView(gate).question ?? "", /无法完成本次返工/, "旧 blocked 报告不再二次触发 F5 仲裁（回到人工门卡）")
  assert.match(cardView(gate).question ?? "", /scoped-final|人工|批准/, "回到人工门等待用户")
  await call(["decide", "--task", "xblk-t", "--choice", "1"])
  const done = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(done.stop, "completed", "交叉场景消解后正常收敛")
})

test("F-9：定点 blocked 先按包恢复，轮次耗尽需授权，再仅重派目标包", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "exh-t")
  await call(["plan", "--task", "exh-t", "--packages", PKGS2])
  const keyOf = (w, pkg) => w.waves.find((x) => x.package === pkg).dispatchKey
  // 两轮 challenger rework（不点名 = 两包全重派）把两包推到第 3 轮
  const w1 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await deliverContent(call, root, "exh-t", keyOf(w1, "store"), "S.md", "store v1")
  await deliverContent(call, root, "exh-t", keyOf(w1, "intake"), "I.md", "intake v1")
  const rv1 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await call(["review", "--task", "exh-t", "--key", rv1.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "两包都修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"两包都修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const w2 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await deliverContent(call, root, "exh-t", keyOf(w2, "store"), "S.md", "store v2")
  await deliverContent(call, root, "exh-t", keyOf(w2, "intake"), "I.md", "intake v2")
  const rv2 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await call(["review", "--task", "exh-t", "--key", rv2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "再修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"再修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const w3 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await deliverContent(call, root, "exh-t", keyOf(w3, "store"), "S.md", "store v3")
  await deliverContent(call, root, "exh-t", keyOf(w3, "intake"), "I.md", "intake v3")
  // 第 3 轮收敛：review accept + verdict accept → 人工门 → rework
  const rv3 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await reviewAccept(call, "exh-t", rv3.waves[0].dispatchKey)
  const ve3 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await reviewAccept(call, "exh-t", ve3.waves[0].dispatchKey, VERDICT)
  await call(["route", "--task", "exh-t", "--route", "e2e", "--decision", "skip", "--basis", "测试"])
  await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await call(["decide", "--task", "exh-t", "--choice", "2", "--note", "返工"])
  // 人工门 rework → 绑定 respond round 4：store delivered、intake blocked（投影轮仍 3 = maxRounds）
  const r4 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.equal(r4.waves.length, 2)
  await deliverContent(call, root, "exh-t", keyOf(r4, "store"), "S.md", "store v4 修复", "修store")
  await call(["deliver", "--task", "exh-t", "--key", keyOf(r4, "intake"), "--outcome", "blocked", "--summary", "intake 需范围外文件"])
  // challenger 对已交付部分复审后由 expert 定点裁决；blocked 包仍需按 §6.3 恢复。
  const rv4 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.equal(rv4.waves[0].role, "challenger")
  await call(["review", "--task", "exh-t", "--key", rv4.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "intake 待修", "--findings", JSON.stringify([{ severity: "risk", statement: "intake 待修", disposition: "must-fix", scope: { kind: "packages", ids: ["intake"] } }])])
  const ve4 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.equal(ve4.waves[0].role, "expert")
  await call(["review", "--task", "exh-t", "--key", ve4.waves[0].dispatchKey, "--summary", "裁决 intake 待修；intake 未修复；重派 intake", "--findings", JSON.stringify([{ severity: "risk", statement: "intake 待修", disposition: "must-fix", scope: { kind: "packages", ids: ["intake"] } }]), "--verdict", "rework"])
  // 定点裁决后不得退回 challenger/expert 空转：先保持 blocked，按包确认恢复。
  const card = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.equal(card.stop, "awaiting-user", JSON.stringify(card))
  assert.ok(["WAIT_USER","RECOVER"].includes(card.receipt.disposition))
  const taskR4 = await loadTask(root, "exh-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const blockedNow = effectiveBlockedSet({ journal: taskR4.journal, reports: taskR4.reports, packages: [{ id: "store" }, { id: "intake" }] })
  assert.equal(blockedNow.has("intake"), true, "intake 仍在有效 blocked 集")
  assert.equal(blockedNow.has("store"), false, "store 有新交付不在 blocked 集")
  const ref = cardView(card).blockedPackages.find((item) => item.package === "intake").ref
  const recovery = await call(["plan", "--task", "exh-t", "--resolve-blocked", JSON.stringify({ package: "intake", action: "retry", reason: "用户确认继续" }), "--blocked-ref", ref])
  assert.equal(recovery.kind, "package-recovery", JSON.stringify(recovery))
  assert.equal((await call(["decide", "--task", "exh-t", "--decision-id", recovery.decisionId, "--choice", "1"])).ok, true)
  const exhausted = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.equal(exhausted.stop, "awaiting-user", JSON.stringify(exhausted))
  assert.match(cardView(exhausted).question ?? "", /轮次上限|自主轮次/, "恢复不绕过自主轮次上限")
  assert.match(cardView(exhausted).question ?? "", /intake/, "只点名耗尽的返工包")
  assert.equal(cardView(exhausted).ledger.choices[0].grant, "extra-round")
  assert.equal((await call(["decide", "--task", "exh-t", "--decision-id", cardView(exhausted).decisionId, "--choice", "1"])).ok, true)
  const retry = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.deepEqual(retry.waves.map((wave) => ({ package: wave.package, kind: wave.kind })), [{ package: "intake", kind: "respond" }], JSON.stringify(retry))
})

test("F5：僵局检测——delivered 但制品指纹未变 → 仲裁卡含未修包清单；仅重派未修包 → 修复 → 完成", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "stale-t")
  await call(["dispatch-plan", "--task", "stale-t", "--json"])
  await call(["decide", "--task", "stale-t", "--choice", "2", "--note", "返工"])
  const first = await call(["dispatch-plan", "--task", "stale-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = first.waves[0].dispatchKey
  // 交付但内容未改（digest 与决定时一致）→ 走评审链后 gate 分支判僵局
  await deliverContent(call, root, "stale-t", k2, "R.md", "报告", "未改内容")
  const rv = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  await reviewAccept(call, "stale-t", rv.waves[0].dispatchKey)
  const ve = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  await reviewAccept(call, "stale-t", ve.waves[0].dispatchKey, VERDICT)
  const card = await call(["dispatch-plan", "--task", "stale-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(card.stop, "awaiting-user")
  assert.match(cardView(card).question, /返工僵局/, "消费规则 3：指纹未变 → 僵局仲裁")
  assert.deepEqual(cardView(card).choices.map((c) => c.label), ["接受现状", "仅重派未修包", "结束任务"], "僵局卡不沿用「追加一轮」（空转循环根除）")
  await call(["decide", "--task", "stale-t", "--choice", "2"])
  const rerun = await call(["dispatch-plan", "--task", "stale-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(rerun.waves[0].kind, "respond", "仅重派未修包 → 新 respond 波绑定同一返工决定")
  await deliverContent(call, root, "stale-t", rerun.waves[0].dispatchKey, "R.md", "真正修复的版本", "已修复")
  const rv2 = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  await reviewAccept(call, "stale-t", rv2.waves[0].dispatchKey)
  const ve2 = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  await reviewAccept(call, "stale-t", ve2.waves[0].dispatchKey, VERDICT)
  const gate = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  assert.equal(gate.stop, "awaiting-user")
  await call(["decide", "--task", "stale-t", "--choice", "1"])
  const done = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  assert.equal(done.stop, "completed")
})

test("展示轮继续累加：两次有效人工返工不耗自主额度，耗尽后一次答卡只放行下一轮", async () => {
  const root = await makeProject({ policy: { ...FIX_POLICY, maxAutonomousRounds: 1 } })
  const name = "human-round-budget"
  const call = autoCaller(root)
  await openTask(root, name)
  const advance = () => call(["dispatch-plan", "--task", name, "--fixture-plan", "R.md:code-review", "--json"])
  const decide = (card, choice) => call(["decide", "--task", name, "--decision-id", card.decisionId, "--choice", String(choice)])
  // 首轮的交付和双评审均正式登记；即使时间戳相同，提交顺序仍能证明技术裁决更新。
  const initialOwner = (await advance()).waves[0]
  assert.equal((await deliverContent(call, root, name, initialOwner.dispatchKey, "R.md", "初版报告")).accepted, true)
  const initialReview = (await advance()).waves[0]
  assert.equal((await reviewAccept(call, name, initialReview.dispatchKey)).accepted, true)
  const initialExpert = (await advance()).waves[0]
  assert.equal((await reviewAccept(call, name, initialExpert.dispatchKey, VERDICT)).accepted, true)
  for (const round of [2, 3]) {
    const gate=decisionView(await advance())
    assert.equal(gate.kind, "human-gate", "返工须由本轮实际人工门授权")
    assert.equal((await decide(gate, 2)).ok, true)
    const owner = (await advance()).waves[0]
    assert.equal(owner.round, round)
    assert.equal((await deliverContent(call, root, name, owner.dispatchKey, "R.md", "人工修改 " + round)).accepted, true)
    const review = (await advance()).waves[0]
    if (round === 2) {
      await reviewAccept(call, name, review.dispatchKey)
      const expert = (await advance()).waves[0]
      await reviewAccept(call, name, expert.dispatchKey, VERDICT)
    } else {
      const findings = JSON.stringify([{ severity: "risk", statement: "继续修订", disposition: "must-fix", scope: { kind: "all-covered" } }])
      assert.equal((await call(["review", "--task", name, "--key", review.dispatchKey, "--recommendation", "rework", "--summary", "继续修订", "--findings", findings])).accepted, true)
    }
  }
  const limit = cardView((await advance()))
  assert.equal(limit.kind, "round-limit")
  assert.deepEqual(limit.roundLimit.exhausted.map(({ round, used, limit }) => [round, used, limit]), [[3, 1, 1]])
  assert.equal((await decide(limit, 1)).ok, true)
  assert.equal((await decide(limit, 1)).replay, true)
  const next = (await advance()).waves[0]
  assert.equal(next.kind, "respond")
  assert.equal(next.round, 4)
})

test("历史用量高于旧上限：同包授权并发只提交一次，换包合同不继承", async () => {
  const root = await makeProject({ policy: { ...FIX_POLICY, maxAutonomousRounds: 4 } })
  const call = autoCaller(root)
  const name = "package-round-contract"
  await openTask(root, name)
  const plain = JSON.parse(PKGS2)
  const plan = (items) => call(["plan", "--task", name, "--packages", JSON.stringify(items)])
  const advance = () => call(["dispatch-plan", "--task", name, "--json"])
  assert.equal((await plan(plain)).ok, true)
  let owner = await advance()
  for (const round of [1, 2, 3]) {
    for (const wave of owner.waves) await deliverContent(call, root, name, wave.dispatchKey, wave.package === "store" ? "S.md" : "I.md", "第 " + round + " 轮")
    const review = (await advance()).waves[0]
    await call(["review", "--task", name, "--key", review.dispatchKey, "--recommendation", "rework", "--summary", "继续修订",
      "--findings", JSON.stringify([{ severity: "risk", statement: "只修材料", disposition: "must-fix", scope: { kind: "packages", ids: ["store"] } }])])
    if (round < 3) owner = await advance()
  }
  await writeFile(path.join(root, "team-work/policies/default.json"), JSON.stringify({ ...FIX_POLICY, maxAutonomousRounds: 1 }))
  const first = cardView((await advance()))
  assert.equal(first.kind, "round-limit")
  assert.deepEqual(first.roundLimit.exhausted.map((r) => [r.package, r.round, r.used, r.limit]), [["store", 3, 3, 1]])
  const approve = (card) => call(["decide", "--task", name, "--decision-id", card.decisionId, "--choice", "1"])
  assert.equal((await Promise.all([approve(first), approve(first)])).filter((x) => x.ok && !x.replay).length, 1)
  // 改未耗尽的包，不撤已批准包的额度；保持不实际派发以测后续替换。
  const otherChanged = plain.map((p) => p.id === "intake" ? { ...p, done: ["更新无关完成条件"] } : p)
  assert.equal((await plan(otherChanged)).ok, true)
  const challengeAgain = async () => {
    const review = (await advance()).waves[0]
    assert.equal(review.role, "challenger", "实质计划变化必须重新独立挑战")
    await call(["review", "--task", name, "--key", review.dispatchKey, "--recommendation", "rework", "--summary", "新合同下仍需修订", "--findings", JSON.stringify([{ severity: "risk", statement: "只修材料", disposition: "must-fix", scope: { kind: "packages", ids: ["store"] } }])])
  }
  await challengeAgain()
  let state = deriveTask(await loadTask(root, name, { workflow: FIX_WORKFLOW, policy: { ...FIX_POLICY, maxAutonomousRounds: 1 } }))
  assert.equal(state.wave.kind, "respond")
  assert.equal(state.wave.owners[0].round, 4)
  for (const items of [otherChanged.map((p) => p.id === "store" ? { ...p, done: ["替换同名合同"] } : p), otherChanged]) assert.equal((await plan(items)).ok, true)
  await challengeAgain()
  const second = cardView((await advance()))
  assert.equal(second.kind, "round-limit")
  assert.notEqual(second.roundLimit.exhausted[0].planVersion,first.roundLimit.exhausted[0].planVersion, "A→B→A 不能复活旧额度")
  assert.equal((await approve(second)).ok, true)
  assert.deepEqual((await advance()).waves.map((w) => [w.package, w.round]), [["store", 4]])
})

test("F5：第二次 rework 不能被第一次绑定波报告消费", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "r2-t")
  await call(["dispatch-plan", "--task", "r2-t", "--json"])
  await call(["decide", "--task", "r2-t", "--choice", "2", "--note", "第一次返工"])
  const r1 = await call(["dispatch-plan", "--task", "r2-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = r1.waves[0].dispatchKey
  await deliverContent(call, root, "r2-t", k2, "R.md", "第一轮修复", "修复一")
  const rv1 = await call(["dispatch-plan", "--task", "r2-t", "--json"])
  await reviewAccept(call, "r2-t", rv1.waves[0].dispatchKey)
  const ve1 = await call(["dispatch-plan", "--task", "r2-t", "--json"])
  await reviewAccept(call, "r2-t", ve1.waves[0].dispatchKey, VERDICT)
  const card2 = await call(["dispatch-plan", "--task", "r2-t", "--json"])
  assert.equal(card2.stop, "awaiting-user")
  await call(["decide", "--task", "r2-t", "--choice", "2", "--note", "第二次返工"])
  const r2 = await call(["dispatch-plan", "--task", "r2-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k3 = r2.waves[0].dispatchKey
  assert.notEqual(k3, k2)
  // 第一次绑定波 key 重交（异内容）→ 第二次返工仍等待 k3
  await deliverContent(call, root, "r2-t", k2, "R.md", "第一轮key再次改动", "旧绑定重交")
  const w = await call(["dispatch-plan", "--task", "r2-t", "--json"])
  assert.equal(w.stop, "wait-inflight", "第一次绑定波报告不能消费第二次返工")
  assert.equal(w.inflight[0].key,k3)
  const t = await loadTask(root, "r2-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const causes = [...new Set(t.journal.filter((e) => e.type === "dispatched" && e.detail.causeDecisionId).map((e) => e.detail.causeDecisionId))]
  assert.equal(causes.length, 2, "两次返工各有独立 causeDecisionId（因果链按决定隔离）")
})

test("F5 多包混合：已改包交付进入评审链、未修包僵局卡列清单、仅重派未修包", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "mix-t")
  await call(["plan", "--task", "mix-t", "--packages", PKGS2])
  const d1 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  assert.equal(d1.waves[0].waveId, d1.waves[1].waveId, "同波两包共享 waveId")
  await deliverContent(call, root, "mix-t", kS, "S.md", "store v1", "s1")
  await deliverContent(call, root, "mix-t", kI, "I.md", "intake v1", "s2")
  const rv1 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await reviewAccept(call, "mix-t", rv1.waves[0].dispatchKey)
  const ve1 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await reviewAccept(call, "mix-t", ve1.waves[0].dispatchKey, VERDICT)
  await call(["route", "--task", "mix-t", "--route", "e2e", "--decision", "skip", "--basis", "测试"])
  await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await call(["decide", "--task", "mix-t", "--choice", "2", "--note", "返工"])
  const r1 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(r1.waves.length, 2, "返工覆盖波含全部包")
  const kS2 = r1.waves.find((x) => x.package === "store").dispatchKey
  const kI2 = r1.waves.find((x) => x.package === "intake").dispatchKey
  // store 修复、intake 未改（digest 不变）
  await deliverContent(call, root, "mix-t", kS2, "S.md", "store v2 修复", "修store")
  await deliverContent(call, root, "mix-t", kI2, "I.md", "intake v1", "未改intake")
  const rv2 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(rv2.waves[0].role, "challenger", "已改包（store）交付进入评审链，不因他包僵局挂起")
  await reviewAccept(call, "mix-t", rv2.waves[0].dispatchKey)
  const ve2 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await reviewAccept(call, "mix-t", ve2.waves[0].dispatchKey, VERDICT)
  const card = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(card.stop, "awaiting-user")
  assert.match(cardView(card).question, /返工僵局/)
  assert.match(cardView(card).question, /intake/, "仲裁卡列出未修包清单（包 id）")
  const t = await loadTask(root, "mix-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const issued = t.journal.filter((e) => e.type === "decision-issued").at(-1)
  assert.deepEqual(issued.detail.reworkStalemate, ["intake"], "未修包清单只含 intake（store 已修不搭车）")
  await call(["decide", "--task", "mix-t", "--choice", "2"])
  const r2 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(r2.waves.length, 1, "仅重派未修包")
  assert.equal(r2.waves[0].package, "intake")
  await deliverContent(call, root, "mix-t", r2.waves[0].dispatchKey, "I.md", "intake v2 修复", "修intake")
  const rv3 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await reviewAccept(call, "mix-t", rv3.waves[0].dispatchKey)
  const ve3 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await reviewAccept(call, "mix-t", ve3.waves[0].dispatchKey, VERDICT)
  const gate = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(gate.stop, "awaiting-user")
  await call(["decide", "--task", "mix-t", "--choice", "1"])
  const done = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(done.stop, "completed", "多包混合僵局消解后正常收敛")
})

// —— F6：评审链指纹 + 重出卡（人工门用例 2）——

test("F6-2：等待期 Challenger 合法发布新评审版本，旧卡不能答复；必要 Expert 重裁后另签", async () => {
  const root = await makeProject()
  const { call, challengerKey } = await seedConvergedStage(root, "f6s-t")
  const argv = ["--task", "f6s-t"]
  const card1 = await call(["dispatch-plan", ...argv])
  assert.equal(card1.stop, "awaiting-user")
  const revise = await call(["review", ...argv, "--key", challengerKey, "--recommendation", "accept", "--summary", "补充独立核验依据"])
  assert.equal(revise.accepted, true, JSON.stringify(revise))
  assert.equal(revise.ver, 2)
  // 旧卡所依赖的是旧评审版本；不能直接使用原选项签署改变过的依据。
  const stale = await call(["decide", ...argv, "--decision-id", cardView(card1).decisionId, "--choice", "1"])
  assert.equal(stale.ok, false)
  assert.equal(stale.code, "DECISION_STALE")
  const gate = await call(["gate", ...argv])
  assert.equal(gate.passed, false)
  assert.equal(gate.preHumanReady, false, "新评审版使依赖旧版的核心技术裁决失效")
  const next = await call(["dispatch-plan", ...argv])
  assert.equal(next.stop, null, JSON.stringify({stop: next.stop, code: next.code, card: cardView(next)?.kind}))
  assert.equal(next.waves[0].role, "expert")
  assert.equal((await reviewAccept(call, "f6s-t", next.waves[0].dispatchKey, VERDICT)).accepted, true)
  const card2 = await call(["dispatch-plan", ...argv])
  assert.equal(card2.stop, "awaiting-user")
  assert.notEqual(cardView(card2).decisionId, cardView(card1).decisionId)
  assert.equal((await call(["run", ...argv])).decisionId, cardView(card2).decisionId)
  assert.equal((await call(["decide", ...argv, "--decision-id", cardView(card2).decisionId, "--choice", "1"])).ok, true)
  assert.equal((await call(["dispatch-plan", ...argv])).stop, "completed")
})

test("F6-1：同门多次决定 → 二次 accept 后门通过、不再成环；批准后制品变化 → 旧批准失效重签", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "f6m-t")
  const card1 = await call(["dispatch-plan", "--task", "f6m-t", "--json"])
  await call(["decide", "--task", "f6m-t", "--choice", "1"])
  // 新契约 §6.2：人工批准绑定报告清单与磁盘字节摘要——决定后磁盘被改 → 实时核对拒绝（旧批准不能掩盖不一致）
  await writeFile(path.join(root, "R.md"), "被外部改写的内容", "utf8")
  const tampered = await call(["dispatch-plan", "--task", "f6m-t", "--json"])
  assert.equal(tampered.stop, "blocked", "批准等待期磁盘改写：门禁实时核对拒绝")
  assert.match(cardView(tampered)?.blockers?.map((b) => b.requirement ?? b.message).join("\n") ?? "", /磁盘内容与登记摘要不一致/, "blocker 指出路径与期望摘要")
  // 恢复磁盘字节 → 清单与决定指纹重新一致 → 门通过完成（单次 accept 不成环）
  await writeFile(path.join(root, "R.md"), "报告", "utf8")
  const done = await call(["dispatch-plan", "--task", "f6m-t", "--json"])
  assert.equal(done.stop, "completed", "恢复后原 accept 决定仍有效、门通过不再成环")
  const t2 = await loadTask(root, "f6m-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  // 人工门决定（排除意图确认卡的"确认开始"）：恰好两次 accept，无循环重签。
  const accepted = t2.decisions.filter((d) => d.gateId && d.gateId !== "intake-approval").map((d) => d.grant)
  assert.deepEqual(accepted, ["accept-stage"], "恰好一次 accept：磁盘恢复后原决定仍新鲜，不触发循环重签")
})

test("F7：同包新派单发布有效 pass 结清旧 fail，须完成新的独立评审和裁决", async () => {
  const root = await makeProject(), call = autoCaller(root), name = "verpass-t"
  await openTask(root, name)
  const args = ["--task", name]
  const first = (await call(["dispatch-plan", ...args, "--fixture-plan", "R.md:code-review"])).waves[0]
  await writeFile(path.join(root, "R.md"), "v1", "utf8")
  const submit = (wave, result) => call(["deliver", ...args, "--key", wave.dispatchKey, "--outcome", "delivered", "--summary", "报告", "--paths", "R.md", "--checks", JSON.stringify([{ name: "t", result }])])
  assert.equal((await submit(first, "fail")).accepted, true)
  assert.ok((await call(["gate", ...args])).blockers.some(b => /检查未通过/.test(b.requirement)))
  const next = (await call(["dispatch-plan", ...args])).waves[0]
  assert.equal(next.role, "owner")
  assert.notEqual(next.dispatchKey, first.dispatchKey)
  assert.equal((await submit(next, "pass")).accepted, true)
  const gate = await call(["gate", ...args])
  assert.equal(gate.passed, false, "复验通过不能代替独立评审")
  assert.ok(!gate.blockers.some(b => /检查未通过/.test(b.requirement)))
  const review = (await call(["dispatch-plan", ...args])).waves[0]
  assert.equal(review.role, "challenger")
  assert.equal((await reviewAccept(call, name, review.dispatchKey)).accepted, true)
  const verdict = (await call(["dispatch-plan", ...args])).waves[0]
  assert.equal(verdict.role, "expert")
  assert.equal((await reviewAccept(call, name, verdict.dispatchKey, VERDICT)).accepted, true)
  const card = await call(["dispatch-plan", ...args])
  assert.equal(cardView(card).kind, "human-gate")
})

test("F7：同一真实派单的 fail/pass 修订按提交版本结账，历史仍在且须重做独审", async t => {
  const root = await makeProject(), call = autoCaller(root), name = "same-key-check-version"
  t.after(() => rm(root, { recursive: true, force: true }))
  const args = ["--task", name], push = () => call(["dispatch-plan", ...args])
  const load = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const gate = () => call(["gate", ...args])
  await openTask(root, name)
  const owner = (await call(["dispatch-plan", ...args, "--fixture-plan", "R.md:code-review"])).waves[0]
  await writeFile(path.join(root, "R.md"), "稳定材料", "utf8")
  const submit = result => call(["deliver", ...args, "--key", owner.dispatchKey, "--outcome", "delivered", "--summary", "本次检查", "--paths", "R.md", "--checks", JSON.stringify([{ name: "t", result }])])
  const v1 = await submit("fail")
  assert.equal(v1.accepted, true)
  assert.equal(v1.ver, 1)
  const failed = await gate()
  assert.equal(failed.preHumanReady, false)
  assert.equal(failed.failures.length, 1)
  const failureRef=failed.failures[0].failure
  assert.equal(failureRef.reportId, v1.reportId)
  assert.equal(failureRef.ver, 1)

  const v2 = await submit("pass")
  assert.equal(v2.accepted, true, JSON.stringify(v2))
  assert.equal(v2.reportId, v1.reportId)
  assert.equal(v2.ver, 2)
  assert.deepEqual(v2.registered, v1.registered, "同字节的真实材料发布不混同纯复验")
  const initialPass = await load(), p2 = stageProjection(initialPass)
  assert.equal(p2.material.get(null).report.effect, "publishMaterial")
  assert.equal(p2.material.get(null).report.ver, 2)
  assert.equal(p2.failures.length, 0, "同报告新版 pass 结清原 fail")
  const passRef = reportEvidence(initialPass, p2.material.get(null).report, "check", p2.material.get(null).report.payload.checks[0].checkId)
  assert.deepEqual(p2.checks, [passRef])
  assert.equal(p2.evidence.valid(passRef), true)
  assert.equal((await gate()).preHumanReady, false, "有效检查通过还不是独立审查")

  const reviewAndSeal = async () => {
    const c = (await push()).waves[0]
    assert.equal(c.role, "challenger")
    assert.equal((await reviewAccept(call, name, c.dispatchKey)).accepted, true)
    assert.equal((await gate()).preHumanReady, false, "核心场景必须有新裁决")
    const e = (await push()).waves[0]
    assert.equal(e.role, "expert")
    assert.equal((await reviewAccept(call, name, e.dispatchKey, VERDICT)).accepted, true)
    const next = await push()
    assert.equal(cardView(next).kind, "human-gate")
    assert.equal((await call(["decide", ...args, "--decision-id", cardView(next).decisionId, "--choice", "1"])).ok, true)
    const approved = await gate()
    assert.equal(approved.passed, true)
    return { challenger: c.dispatchKey, expert: e.dispatchKey, card: cardView(next).decisionId, seal:(await load()).journal.findLast(e=>e.type==='seal-issued').detail.sealId }
  }
  const accepted = await reviewAndSeal()
  // 同一报告保持完整材料，但失去已用于结账的检查版本，原 fail 仍有其确切失败引用。
  const v3 = await submit("not-run")
  assert.equal(v3.accepted, true, JSON.stringify(v3))
  assert.equal(v3.ver, 3)
  const reopened = await gate()
  assert.equal(reopened.passed, false)
  assert.deepEqual(reopened.failures.map(f=>f.failure), [failureRef])
  const v4 = await submit("pass")
  assert.equal(v4.accepted, true, JSON.stringify(v4))
  assert.equal(v4.ver, 4)
  const updated = await load(), p4 = stageProjection(updated)
  const versions = updated.reports.filter(r => r.reportId === v1.reportId)
  assert.deepEqual(versions.map(r => [r.ver, r.payload.checks[0].result]), [[1, "fail"], [2, "pass"], [3, "not-run"], [4, "pass"]], "保留全部已提交的检查历史")
  assert.ok(versions.every((r, i) => i === 0 || r.commitSeq > versions[i - 1].commitSeq))
  assert.ok(versions.every(r => r.dispatchKey === owner.dispatchKey && r.files[0].digest === versions[0].files[0].digest))
  assert.equal(p4.material.get(null).report.ver, 4)
  assert.deepEqual(p4.checks, [], "原单前版 not-run 不含原 F，旧 C 绿灯不能替代真实复验")
  assert.equal(p4.evidence.valid(passRef), false, "已被替代的 v2 检查凭证不复活")
  const needReview = await gate()
  assert.deepEqual(needReview.failures.map(f=>f.failure), [failureRef])
  assert.equal(needReview.preHumanReady, false)
  assert.equal(needReview.seal, null, "旧版独审和签封不能证明新检查版本")
  let next=await push();if(next.waves[0]?.role!=="owner"){assert.equal(next.waves[0].role,"challenger");const key=next.waves[0].dispatchKey;assert.equal((await call(["review",...args,"--key",key,"--summary","实际定向修复","--recommendation","rework","--findings",JSON.stringify([{severity:"high",statement:"修复当前 F",disposition:"must-fix",scope:{kind:"all-covered"},failure:1}])])).accepted,true);next=await push()}
  const repair=next.waves[0];assert.equal(repair.role,"owner");const result=await call(["deliver",...args,"--key",repair.dispatchKey,"--outcome","delivered","--summary","合法新单真实修复","--paths","R.md","--pass-check",v1.checks[0].checkId]);assert.equal(result.accepted,true,JSON.stringify(result));
  if((await gate()).failures.length){const again=(await push()).waves[0];assert.equal(again.role,"owner");const result=await call(["deliver",...args,"--key",again.dispatchKey,"--outcome","delivered","--summary","冻结原材料复验","--pass-check",v1.checks[0].checkId]);assert.equal(result.accepted,true,JSON.stringify(result))}
  assert.deepEqual((await gate()).failures,[])
  const fresh = await reviewAndSeal()
  for (const field of ["challenger", "expert", "card", "seal"]) assert.notEqual(fresh[field], accepted[field], "对新材料与检查版本重新核验：" + field)
})

// 旧波次、未赋号记录和迁移卡均不再参与任务推进。
test("F8/F9/B8：历史派发与迁移卡只读，另名新任务不继承旧会话", async () => {
  const root = await makeProject()
  const call = autoCaller(root), old = "old-wave-task", fresh = "new-wave-task"
  await openTask(root, old)
  await asLegacyTask(root, old)
  const dir = path.join(root, ".team-work/tasks", old)
  const log = path.join(dir, "journal.jsonl")
  const previous = await readFile(log, "utf8")
  const records = [
    { type: "dispatched", detail: { key: "w1-example", stage: "code-review", role: "owner", round: 1 } },
    { type: "wave-assigned", detail: { waveId: "wv1", dispatchKeys: ["w1-example"] } },
    { type: "dispatched", detail: { key: "w2-example", stage: "code-review", role: "owner", round: 2 } },
    { type: "decision-issued", detail: { decisionId: "old-migration", kind: "migrate-conflict", choices: [{ n: 1, label: "保留旧版本" }] } },
  ]
  await writeFile(log, previous + records.map((e, i) => JSON.stringify({ ...e, seq: previous.trim().split("\n").length + i + 1, at: "2026-01-01T00:00:00Z" })).join("\n") + "\n")
  const registry = path.join(dir, "agents.json"), reportFile = path.join(dir, "reports/old-review.json")
  await writeFile(registry, JSON.stringify({ mappings: { "w1-example": "old-child" } }))
  await mkdir(path.dirname(reportFile), { recursive: true })
  const report = { reportId: "old-review", dispatchKey: "w1-example", role: "owner", kind: "deliver", payload: { summary: "历史交付", outcome: "delivered", paths: ["R.md"] } }
  await writeFile(reportFile, JSON.stringify(report))
  await writeFile(path.join(root, "R.md"), "历史字节")
  const files = [log, registry, reportFile, path.join(root, "R.md")]
  const before = await Promise.all(files.map(f => readFile(f)))
  for (const cmd of ["run", "gate"]) {
    const history = await call([cmd, "--task", old])
    assert.equal(history.status, "history-only")
    assert.equal(history.waves?.length??0,0)
    assert.ok(history.reports.some(r => r.reportId === report.reportId))
  }
  for (const [cmd, ...args] of [["dispatch-plan"], ["migrate"], ["agent-map", "--key", "w1-example", "--agent", "new-child"], ["decide", "--decision-id", "old-migration", "--choice", "1"], ["deliver", "--key", "w2-example", "--outcome", "delivered", "--summary", "旧任务", "--paths", "R.md"]]) {
    assert.equal((await call([cmd, "--task", old, ...args])).code, "TASK_HISTORY_ONLY")
  }
  assert.deepEqual(await Promise.all(files.map(f => readFile(f))), before)
  await openTask(root, fresh)
  const raw = argv => tw(argv, { projectRoot: root })
  const card = await raw(["dispatch-plan", "--task", fresh, "--fixture-plan", "R.md:code-review"])
  assert.equal(card.stop, "awaiting-user")
  assert.equal(card.waves?.length??0,0)
  assert.equal((await raw(["decide", "--task", fresh, "--decision-id", cardView(card).decisionId, "--choice", "1"])).ok, true)
  const next = await raw(["dispatch-plan", "--task", fresh])
  assert.match(next.waves[0].dispatchKey, KEY_RE)
  assert.equal(next.waves[0].continuation, false)
  assert.equal(next.waves[0].expectedAgentId, undefined, "新实例不沿用历史会话")
})

test("F3 retire：部分交付后 retire——已交付报告保留审计、投影排除（重新派发该包）、回溯跳过 superseded", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "retp-t")
  await call(["plan", "--task", "retp-t", "--packages", PKGS2])
  const d1 = await call(["dispatch-plan", "--task", "retp-t", "--json"])
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  await call(["agent-map", "--task", "retp-t", "--key", kS, "--agent", "child-store"])
  await call(["agent-map", "--task", "retp-t", "--key", kI, "--agent", "child-intake"])
  await deliverContent(call, root, "retp-t", kS, "S.md", "store v1")
  const task0 = await loadTask(root, "retp-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.deepEqual([...projectRounds({ journal: task0.journal, reports: task0.reports }).entries()], [["store", 1]])
  await call(["retire","--fixture-retire", "--task", "retp-t", "--wave", "wv1", "--reason", "store 交付有误"])
  const task1 = await loadTask(root, "retp-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task1.reports.some((r) => r.dispatchKey === kS), true, "已交付报告保留为审计事实")
  const original=await rawPublicTw(['status','retp-t','--report','deliver-'+kS+'@1'],{projectRoot:root});assert.equal(original.ok,true);assert.equal(original.history,true);assert.deepEqual(original.payload.paths,['S.md']);assert.deepEqual((await loadTask(root,'retp-t',{workflow:FIX_WORKFLOW,policy:FIX_POLICY})).journal,task1.journal)
  assert.equal(projectRounds({ journal: task1.journal, reports: task1.reports }).size, 0, "superseded 波报告不参与推导（投影排除）")
  assert.equal((await call(["release-writer", "--task", "retp-t", "--key", kS, "--method", "核实停写", "--quote", "已停", "--reason", "放行"])).ok, true)
  assert.equal((await call(["release-writer", "--task", "retp-t", "--key", kI, "--method", "核实停写", "--quote", "已停", "--reason", "放行"])).ok, true)
  const d2 = await call(["dispatch-plan", "--task", "retp-t", "--json"])
  assert.equal(d2.waves.length, 2, "投影排除后 store 重新进入派发（不残留部分交付状态）")
  assert.ok(d2.waves.some((x) => x.package === "store"))
  // 单 owner：回溯跳过 superseded key 的映射
  const root2 = await makeProject()
  const call2 = autoCaller(root2)
  await openTask(root2, "retb-t")
  const o1 = await call2(["dispatch-plan", "--task", "retb-t", "--json", "--fixture-plan", "R.md:code-review"])
  await call2(["agent-map", "--task", "retb-t", "--key", o1.waves[0].dispatchKey, "--agent", "child-A"])
  await deliverContent(call2, root2, "retb-t", o1.waves[0].dispatchKey, "R.md", "v1")
  const rv1 = await call2(["dispatch-plan", "--task", "retb-t", "--json"])
  await call2(["review", "--task", "retb-t", "--key", rv1.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl1 = await call2(["dispatch-plan", "--task", "retb-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = pl1.waves[0]
  await call2(["agent-map", "--task", "retb-t", "--key", k2.dispatchKey, "--agent", "child-B"])
  await call2(["retire","--fixture-retire", "--task", "retb-t", "--wave", k2.waveId, "--reason", "替换成员"])
  assert.equal((await call2(["release-writer", "--task", "retb-t", "--key", k2.dispatchKey, "--method", "核实停写", "--quote", "已停", "--reason", "替换成员"])).ok, true)
  const pl2 = await call2(["dispatch-plan", "--task", "retb-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(pl2.waves[0].expectedAgentId, "child-A", "回溯跳过 superseded 波映射（不解析 child-B），回退到仍有效的最早映射")
})

test("F-9：定点返工 blocked 不解锁依赖也不冻结无关包，确认重试后须先回应目标包", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  const name = "expert-blocked-cross"
  await openTask(root, name)
  const packages = [
    { id: "a", writable: ["A.md:code-review"], done: ["完成"], dependsOn: [] },
    { id: "b", writable: ["B.md:code-review"], done: ["完成"], dependsOn: [] },
    { id: "c", writable: ["C.md:code-review"], done: ["完成"], dependsOn: ["a"] },
    { id: "d", writable: ["D.md:code-review"], done: ["完成"], dependsOn: ["b"] },
  ]
  assert.equal((await call(["plan", "--task", name, "--packages", JSON.stringify(packages)])).ok, true)
  const first = await call(["dispatch-plan", "--task", name])
  assert.deepEqual(first.waves.map((wave) => wave.package).sort(), ["a", "b"])
  for (const wave of first.waves) {
    const file = wave.package.toUpperCase() + ".md"
    assert.equal((await deliverContent(call, root, name, wave.dispatchKey, file, "初次交付 " + wave.package)).accepted, true)
  }
  let wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "challenger")
  assert.equal((await reviewAccept(call, name, wave.waves[0].dispatchKey)).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "expert")
  const verdict = await call(["review", "--task", name, "--key", wave.waves[0].dispatchKey, "--summary", "a 待修；a 待修；修复 a", "--findings", JSON.stringify([{ severity: "blocker", statement: "a 待修", disposition: "must-fix", scope: { kind: "packages", ids: ["a"] } }]), "--verdict", "rework"])
  assert.equal(verdict.accepted, true, JSON.stringify(verdict))
  wave = await call(["dispatch-plan", "--task", name])
  assert.deepEqual(wave.waves.map((w) => ({ package: w.package, kind: w.kind })), [{ package: "a", kind: "respond" }], "只重派 Expert 点名的包")
  assert.equal((await call(["deliver", "--task", name, "--key", wave.waves[0].dispatchKey, "--outcome", "blocked", "--summary", "等待明确方向"])).accepted, true)

  wave = await call(["dispatch-plan", "--task", name])
  assert.deepEqual(wave.waves.map((w) => w.package), ["d"], "a 的旧基线不能解锁 c，b 的依赖 d 仍可开工")
  assert.equal((await deliverContent(call, root, name, wave.waves[0].dispatchKey, "D.md", "d 的交付")).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "challenger")
  const unrelatedReviewKey = wave.waves[0].dispatchKey
  assert.equal((await reviewAccept(call, name, unrelatedReviewKey)).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "expert")
  assert.equal((await reviewAccept(call, name, wave.waves[0].dispatchKey, VERDICT)).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.stop, "awaiting-user", JSON.stringify(wave))
  assert.ok(["WAIT_USER","RECOVER"].includes(wave.receipt.disposition))
  const ref = cardView(wave).blockedPackages.find((item) => item.package === "a").ref
  const recovery = await call(["plan", "--task", name, "--resolve-blocked", JSON.stringify({ package: "a", action: "retry", reason: "用户明确继续" }), "--blocked-ref", ref])
  assert.equal(recovery.kind, "package-recovery", JSON.stringify(recovery))
  assert.equal((await call(["decide", "--task", name, "--decision-id", recovery.decisionId, "--choice", "1"])).ok, true)
  // 恢复确认后、目标包重派前，无关包的旧评审 key 合法修订为 accept。
  const revised = await call(["review", "--task", name, "--key", unrelatedReviewKey, "--recommendation", "accept", "--summary", "补充确认无关包"])
  assert.equal(revised.accepted, true, JSON.stringify(revised))
  assert.equal(revised.ver, 2, "确实登记了新的 accept 修订，而非幂等回显")
  wave = await call(["dispatch-plan", "--task", name])
  assert.deepEqual(wave.waves.map((w) => ({ package: w.package, kind: w.kind })), [{ package: "a", kind: "respond" }], "无关包的 accept 不得消费 a 的重试承诺")
  const retryKey = wave.waves[0].dispatchKey
  const waiting = await call(["dispatch-plan", "--task", name])
  assert.equal(waiting.stop, "wait-inflight")
  assert.equal(waiting.inflight?.[0]?.key??waiting.dispatchKey,retryKey)
  assert.equal((await call(["deliver", "--task", name, "--key", retryKey, "--outcome", "delivered", "--summary", "按原内容回应", "--paths", "A.md"])).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "challenger")
  assert.equal((await reviewAccept(call, name, wave.waves[0].dispatchKey)).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "expert")
  assert.equal((await reviewAccept(call, name, wave.waves[0].dispatchKey, VERDICT)).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.deepEqual(wave.waves.map((w) => ({ package: w.package, kind: w.kind })), [{ package: "c", kind: "produce" }], "a 回应并审过后，依赖包 c 才能开工")
})
