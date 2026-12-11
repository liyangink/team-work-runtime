// 原套件按行为拆分；公共夹具不注册测试。
import { FIX_POLICY, FIX_WORKFLOW, KEY_RE, PKGS2, assert, autoCaller, cardView, deliverContent, deriveTask, inflightBatch, loadTask, makeProject, openTask, packageLives, path, projectRounds, readFile, reviewAccept, rm, seedConvergedStage, stageProjection, supersededKeys, test, writeFile } from "./support/runtime-v3-waves-regression.mjs"


// —— F1/F8 波身份与命名 ——

test("F1/F8：派发 key 为 d<序号>-<hex>、同批共享 waveId、waveId 全任务递增、dispatched 落盘 waveId", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "wave-id")
  const d1 = await call(["dispatch-plan", "--task", "wave-id", "--json", "--fixture-plan", "R.md:code-review"])
  assert.match(d1.waves[0].dispatchKey, KEY_RE, "key 格式 d<序号>-<3字节hex>")
  assert.equal(d1.waves[0].waveId, "wv1")
  await deliverContent(call, root, "wave-id", d1.waves[0].dispatchKey, "R.md", "v1")
  const rv = await call(["dispatch-plan", "--task", "wave-id", "--json"])
  assert.equal(rv.waves[0].role, "challenger")
  assert.equal(rv.waves[0].waveId, "wv2", "下一波严格递增")
  assert.notEqual(rv.waves[0].dispatchKey, d1.waves[0].dispatchKey)
  await call(["review", "--task", "wave-id", "--key", rv.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const r2 = await call(["dispatch-plan", "--task", "wave-id", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(r2.waves[0].kind, "respond")
  assert.equal(r2.waves[0].waveId, "wv3")
  const task = await loadTask(root, "wave-id", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const details = task.journal.filter((e) => e.type === "dispatched").map((e) => e.detail)
  assert.deepEqual(details.map((d) => d.waveId), ["wv1", "wv2", "wv3"], "journal dispatched.detail 落盘 waveId（F1）")
  assert.ok(details.every((d) => KEY_RE.test(d.key)), "全部 key 均为 d 前缀")
  assert.equal(details[2].causeDecisionId, undefined, "普通 respond（非人工门）不带 causeDecisionId")
})

test("F1/F3：wait-inflight 卡与 dispatch-plan 输出补 waveId；run 只读在途卡带 waveId 字段", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "wave-out")
  await call(["dispatch-plan", "--task", "wave-out", "--json", "--fixture-plan", "R.md:code-review"])
  const w = await call(["dispatch-plan", "--task", "wave-out", "--json"])
  assert.equal(w.stop, "wait-inflight")
  assert.equal(cardView(w).waveId, "wv1", "wait-inflight 卡补 waveId（P4）")
  const plan = await call(["dispatch-plan", "--task", "wave-out", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(plan.stop, "wait-inflight")
  assert.equal(plan.inflight[0].key,w.inflight[0].key)
  const task = await loadTask(root, "wave-out", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const wavesOut = await (async () => {
    await deliverContent(call,root,"wave-out",w.inflight[0].key, "R.md", "v1")
    const p2 = await call(["dispatch-plan", "--task", "wave-out", "--json"])
    return p2.waves
  })()
  assert.ok(wavesOut.length > 0 && wavesOut.every((x) => /^wv\d+$/.test(x.waveId)), "dispatch-plan 波次输出补 waveId")
  assert.ok(task.journal.some((e) => e.type === "dispatched" && e.detail.waveId === "wv1"))
})

test("V3-E2E-01 重启：派发落盘后重新加载推导/重放原 key 不扩大波次", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "restart-t")
  await call(["dispatch-plan", "--task", "restart-t", "--json"])
  await call(["decide", "--task", "restart-t", "--choice", "2", "--note", "返工"])
  const first = await call(["dispatch-plan", "--task", "restart-t", "--json", "--fixture-plan", "R.md:code-review"])
  // 模拟进程崩溃重启：重新从磁盘加载任务，纯函数重推导
  const fresh = await loadTask(root, "restart-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const state = deriveTask(fresh)
  assert.equal(state.next.kind, "wait-inflight", "重启后从事实源重推导仍判在途（F3 守卫）")
  assert.equal(state.next.dispatchKey, first.waves[0].dispatchKey)
  const replay = await call(["dispatch-plan", "--task", "restart-t", "--json"])
  assert.equal(replay.stop, "wait-inflight")
  assert.equal(replay.inflight[0].key,first.waves[0].dispatchKey, "重放原 key 返回同一在途卡")
  const task = await loadTask(root, "restart-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.journal.filter((e) => e.type === "dispatched").length, 4, "首轮三角色 + 返工 respond 一条，重放不扩大波次")
})

test("门槛 2：多包部分交付后重复推进返回原在途卡、只等未交付包、不提前派 review、不重派已交付包", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "partial-t")
  await call(["plan", "--task", "partial-t", "--packages", PKGS2])
  const d1 = await call(["dispatch-plan", "--task", "partial-t", "--json"])
  assert.equal(d1.waves.length, 2, "一逻辑波一批：两包共享一个波")
  assert.equal(d1.waves[0].waveId, d1.waves[1].waveId)
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  await deliverContent(call, root, "partial-t", kS, "S.md", "store v1", "s1")
  const w1 = await call(["dispatch-plan", "--task", "partial-t", "--json"])
  assert.equal(w1.stop, "wait-inflight")
  assert.equal(cardView(w1).waveId, "wv1")
  assert.equal(w1.inflight.length, 1, "只等未交付包（组合评审等齐语义）")
  assert.equal(w1.inflight[0].package, "intake")
  assert.equal(w1.inflight?.[0]?.key??w1.dispatchKey,kI)
  const w2 = await call(["dispatch-plan", "--task", "partial-t", "--json"])
  assert.equal(w2.stop, "wait-inflight", "重复推进返回同一在途卡（幂等）")
  assert.equal(w2.inflight[0].key,kI)
  assert.equal(w2.inflight.length, 1)
  const mid = await loadTask(root, "partial-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(mid.journal.filter((e) => e.type === "dispatched").length, 2, "不重派已交付包、journal 不增长")
  assert.equal(mid.reports.some((r) => r.dispatchKey === kS), true, "已交付包报告保留")
  await deliverContent(call, root, "partial-t", kI, "I.md", "intake v1", "s2")
  const next = await call(["dispatch-plan", "--task", "partial-t", "--json"])
  assert.equal(next.waves[0].role, "challenger", "全部交付后才进入组合评审（不提前派 review）")
})

test("F4：replace-owner 后解析新成员（最新映射自然胜出）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "repl-t")
  const d1 = await call(["dispatch-plan", "--task", "repl-t", "--json", "--fixture-plan", "R.md:code-review"])
  await call(["agent-map", "--task", "repl-t", "--key", d1.waves[0].dispatchKey, "--agent", "child-A"])
  await deliverContent(call, root, "repl-t", d1.waves[0].dispatchKey, "R.md", "v1")
  const rv1 = await call(["dispatch-plan", "--task", "repl-t", "--json"])
  await call(["review", "--task", "repl-t", "--key", rv1.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl1 = await call(["dispatch-plan", "--task", "repl-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = pl1.waves[0]
  assert.equal(k2.expectedAgentId, "child-A")
  await call(["agent-map", "--task", "repl-t", "--key", k2.dispatchKey, "--agent", "child-B"])
  await deliverContent(call, root, "repl-t", k2.dispatchKey, "R.md", "v2")
  const rv2 = await call(["dispatch-plan", "--task", "repl-t", "--json"])
  await call(["review", "--task", "repl-t", "--key", rv2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "再修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"再修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl2 = await call(["dispatch-plan", "--task", "repl-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(pl2.waves[0].expectedAgentId, "child-B", "replace-owner 后新映射为最近合法映射")
})

test("F4：Challenger 复审 expectedAgentId 可解析（无包波按同角色回溯）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "chal-t")
  const d1 = await call(["dispatch-plan", "--task", "chal-t", "--json", "--fixture-plan", "R.md:code-review"])
  await deliverContent(call, root, "chal-t", d1.waves[0].dispatchKey, "R.md", "v1")
  const pl1 = await call(["dispatch-plan", "--task", "chal-t", "--json"])
  const c1 = pl1.waves[0]
  assert.equal(c1.role, "challenger")
  assert.equal(c1.continuation, false, "首次评审非续派")
  await call(["agent-map", "--task", "chal-t", "--key", c1.dispatchKey, "--agent", "child-C"])
  await call(["review", "--task", "chal-t", "--key", c1.dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl2 = await call(["dispatch-plan", "--task", "chal-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = pl2.waves[0]
  await deliverContent(call, root, "chal-t", k2.dispatchKey, "R.md", "v2")
  const pl3 = await call(["dispatch-plan", "--task", "chal-t", "--json"])
  const c2 = pl3.waves[0]
  assert.equal(c2.role, "challenger")
  assert.equal(c2.continuation, true)
  assert.equal(c2.expectedAgentId, "child-C", "复审（无包波）按同角色回溯原 Challenger")
})

test("F4：同名角色/包不跨阶段串线（stage-advanced 边界停止回溯）", async () => {
  const wf = { terminalStages: ["code-review"], gates: [], stages: [
    { id: "research", label: "调研", outputs: [], teamScene: "research" },
    { id: "code-review", label: "审查", outputs: ["code-review"], teamScene: "code-review" },
  ], edges: [{ from: "research", to: "code-review", outcome: "pass" }] }
  const pol = { maxAutonomousRounds: 3, costWeights: { junior: 1, senior: 10, expert: 50 }, scenes: { research: { core: false }, "code-review": { core: true } } }
  const root = await makeProject({ workflow: wf, policy: pol })
  const call = autoCaller(root)
  await openTask(root, "xstage-t", { entry: null }) // workflow 模式从 research 起
  const d0 = await call(["dispatch-plan", "--task", "xstage-t", "--json", "--fixture-plan", "none"])
  await call(["agent-map", "--task", "xstage-t", "--key", d0.waves[0].dispatchKey, "--agent", "child-R1"])
  await call(["deliver", "--task", "xstage-t", "--key", d0.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "调研完成"])
  const rv0 = await call(["dispatch-plan", "--task", "xstage-t", "--json"])
  await reviewAccept(call, "xstage-t", rv0.waves[0].dispatchKey)
  // run 只读化后 advance 中间卡消失：dispatch-plan 锁内 continue 直至下一阶段派发点
  const d1 = await call(["dispatch-plan", "--task", "xstage-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(d1.stop, null)
  assert.equal(d1.stage, "code-review", "research 门禁通过后锁内推进至 code-review 派发点（advance 中间卡消失）")
  await deliverContent(call, root, "xstage-t", d1.waves[0].dispatchKey, "R.md", "v1")
  const rv1 = await call(["dispatch-plan", "--task", "xstage-t", "--json"])
  await call(["review", "--task", "xstage-t", "--key", rv1.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl = await call(["dispatch-plan", "--task", "xstage-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(pl.waves[0].expectedAgentId,undefined,"跨阶段不得借上一阶段 ID")
  assert.equal(pl.waves[0].ledger.stage,"code-review")
})

// —— 台账复现 3：轮次分叉（V3-E2E-03）+ F2 唯一投影 ——

test("V3-E2E-03/F2：同轮重复报告投影轮不虚增；blocked 不入投影；superseded 波排除（新协议事实）", async t => {
  const root = await makeProject(), call = autoCaller(root), name = "round-projection"
  t.after(() => rm(root, { recursive: true, force: true }))
  const args = ["--task", name]
  const plan = [...JSON.parse(PKGS2), { id: "third", writable: ["T.md:code-review"], done: ["d"], dependsOn: [] }]
  const paths = { store: "S.md", intake: "I.md", third: "T.md" }
  const push = () => call(["dispatch-plan", ...args])
  const load = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  // 与实际波次机同源：仅取当前阶段的权威报告计算预算，不将报告版本数量当轮次。
  const rounds = task => Object.fromEntries(projectRounds({ journal: task.journal, reports: stageProjection(task).budgetReports }))
  await openTask(root, name)
  assert.equal((await call(["plan", ...args, "--packages", JSON.stringify(plan)])).ok, true)
  const first = await push()
  assert.equal(first.stop, null)
  assert.equal(first.waves.length, 3)
  for (const w of first.waves) assert.equal((await deliverContent(call, root, name, w.dispatchKey, paths[w.package], "初稿")).accepted, true)
  const review = (await push()).waves[0]
  assert.equal(review.role, "challenger")
  assert.equal((await call(["review", ...args, "--key", review.dispatchKey, "--recommendation", "rework", "--summary", "需要修订", "--findings", JSON.stringify([{ severity: "risk", statement: "核对各包", disposition: "must-fix", scope: { kind: "all-covered" } }])])).accepted, true)
  const second = await push()
  assert.deepEqual(second.waves.map(w => w.round), [2, 2, 2])
  const store = second.waves.find(w => w.package === "store"), intake = second.waves.find(w => w.package === "intake"), third = second.waves.find(w => w.package === "third")
  assert.equal((await deliverContent(call, root, name, store.dispatchKey, paths.store, "修订材料")).ver, 1)
  const revised = await deliverContent(call, root, name, store.dispatchKey, paths.store, "修订材料", "补足本轮报告")
  assert.equal(revised.accepted, true)
  assert.equal(revised.ver, 2)
  assert.equal((await call(["deliver", ...args, "--key", intake.dispatchKey, "--outcome", "blocked", "--summary", "本轮受阻"])).accepted, true)

  const task = await load(), projected = stageProjection(task)
  assert.equal(task.protocol, "lease/1")
  const versions = projected.reports.filter(r => r.dispatchKey === store.dispatchKey)
  const life = packageLives(task.journal, projected.stageEntrySeq).get("store").life
  assert.deepEqual(versions.map(r => [r.ver, r.round, r.stageEntrySeq, r.packageLife]), [[1, 2, projected.stageEntrySeq, life], [2, 2, projected.stageEntrySeq, life]])
  assert.ok(versions.every(r => task.journal.some(e => e.seq === r.commitSeq && e.type === "report-committed" && e.detail.ver === r.ver)))
  assert.equal(projected.material.get("store").report.ver, 2)
  assert.equal(projected.blocked.get("intake").dispatchKey, intake.dispatchKey)
  assert.equal(projected.material.get("intake").report.round, 1, "blocked 保留原材料")
  assert.deepEqual(rounds(task), { store: 2, intake: 1, third: 1 }, "同轮两版本不增轮，blocked 不入投影")
  assert.deepEqual(inflightBatch(task).open.map(d => d.key), [third.dispatchKey], "只等待真实尚未提交的包")

  const known=[store,...second.waves.filter(w=>w.dispatchKey!==store.dispatchKey&&w.dispatchKey!==third.dispatchKey)];const retired=await call(["retire",...args,"--wave",store.waveId,"--reason","本批还有未结派单，整波作废","--fixture-direction",JSON.stringify({quote:"已核查夹具原投递记录及尚未发送条目",fields:{retire:{wave:store.waveId,reason:"本批还有未结派单，整波作废",unmapped:[...known.map(w=>({key:w.dispatchKey,agent:"original-"+w.package,basis:"原夹具投递记录与本单收单地址一致"})),{key:third.dispatchKey,neverSent:true,basis:"原测试投递器未向第三包发送且无待送消息"}]}}})])
  assert.equal(retired.ok, true, JSON.stringify(retired))
  const after = await load(), afterProjection = stageProjection(after)
  assert.deepEqual(supersededKeys(after.journal), new Set(second.waves.map(w => w.dispatchKey)))
  assert.equal(after.reports.filter(r => r.dispatchKey === store.dispatchKey).length, 2, "已提交版本保留审计")
  assert.ok(!afterProjection.reports.some(r => second.waves.some(w => w.dispatchKey === r.dispatchKey)), "作废波排除于当前证据")
  assert.deepEqual(rounds(after), { store: 1, intake: 1, third: 1 }, "作废实际轮次回退到未作废交付")
  assert.equal(afterProjection.blocked.size, 0)
  assert.equal(inflightBatch(after), null, "所有旧波已结或作废")
})

// —— F7：报告版本 ver ——

test("F7：同 key 同 payload 幂等 ver 不变；变 payload ver+1；report-accepted 带 ver+payloadDigest；旧报告视为 ver 1", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "ver-t")
  const d = await call(["dispatch-plan", "--task", "ver-t", "--json", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "v1", "utf8")
  const dl1 = await call(["deliver", "--task", "ver-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const dl2 = await call(["deliver", "--task", "ver-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  assert.equal(dl1.ver, 1)
  assert.equal(dl2.idempotent, true)
  assert.equal(dl2.ver, 1, "同 key 同 payloadDigest → 幂等，ver 不变")
  const dl3 = await call(["deliver", "--task", "ver-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "改摘要", "--paths", "R.md"])
  assert.equal(dl3.ver, 2, "payload 变化 → ver+1（身份 = key+ver）")
  const task = await loadTask(root, "ver-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const rep = task.reports.filter((r) => r.dispatchKey === d.waves[0].dispatchKey).at(-1)
  assert.equal(rep.reportId, "deliver-" + d.waves[0].dispatchKey, "报告文件名跟随 d key（F8）")
  assert.equal(rep.ver, 2)
  assert.ok(rep.payloadDigest, "报告落盘带 payloadDigest（digest 链即时可审计）")
  assert.equal(rep.waveId, "wv1", "waveId 仅展示字段")
  const evts = task.journal.filter((e) => e.type === "report-committed" && e.detail.dispatchKey === d.waves[0].dispatchKey)
  assert.deepEqual(evts.map((e) => e.detail.ver), [1, 2], "journal report-committed 补 ver")
  assert.ok(evts.every((e) => typeof e.detail.payloadDigest === "string" && e.detail.payloadDigest.length > 0), "journal 事件带 payloadDigest")
  assert.equal(evts.length, 2, "幂等重交不追加第二条事件")
})

// —— F3：retire 作废恢复边 ——

test("F3 retire 幂等矩阵：缺 reason/未知波/已结波拒绝附指引；合法作废未结波；旧 key 交付被拒；重跑取新卡", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "ret-t")
  const d = await call(["dispatch-plan", "--task", "ret-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k1 = d.waves[0].dispatchKey
  const noReason = await call(["retire","--fixture-retire", "--task", "ret-t", "--wave", "wv1"])
  assert.equal(noReason.ok, false)
  assert.match(noReason.message, /--reason/)
  const unknown = await call(["retire","--fixture-retire", "--task", "ret-t", "--wave", "wv99", "--reason", "r"])
  assert.equal(unknown.code, "RETIRE_UNKNOWN_WAVE")
  assert.match(unknown.message, /当前未结波：wv1/, "未知波拒绝附当前未结波清单")
  await call(["agent-map", "--task", "ret-t", "--key", k1, "--agent", "child-R"])
  const ok = await call(["retire","--fixture-retire", "--task", "ret-t", "--wave", "wv1", "--reason", "派错了"])
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.supersededKeys, [k1])
  const idem = await call(["retire","--fixture-retire", "--task", "ret-t", "--wave", "wv1", "--reason", "again"])
  assert.equal(idem.idempotent, true, "重复 retire 幂等返回")
  assert.ok(idem.writerSafety ?? ok.writerSafety, "retire 回执带旧写者停写安全提示")
  const task = await loadTask(root, "ret-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const ev = task.journal.find((e) => e.type === "dispatch-superseded")
  assert.equal(ev.detail.waveId, "wv1")
  assert.equal(ev.detail.reason, "派错了")
  assert.equal(ev.detail.at, undefined, "dispatch-superseded detail 不含 at（事件顶层已有）")
  const agents = JSON.parse(await readFile(path.join(task.root, "agents.json"), "utf8"))
  assert.equal(agents.mappings[k1], "child-R", "retire 保留原 key→sessionId 映射（宿主对账锚，防重投旧会话）")
  const oldDeliver = await call(["deliver", "--task", "ret-t", "--key", k1, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  assert.equal(oldDeliver.ok, false)
  assert.equal(oldDeliver.code, "INTAKE_REJECTED")
  assert.match(oldDeliver.message, /已作废/, "superseded key 迟到交付被拒附指引")
  const blocked = await call(["dispatch-plan", "--task", "ret-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(blocked.stop, "blocked", "未核实停写前禁止同范围开新波")
  assert.equal(blocked.code, "WRITER_SAFETY_UNKNOWN")
  assert.equal((await call(["release-writer", "--task", "ret-t", "--key", k1, "--method", "核实停写", "--quote", "已停", "--reason", "放行"])).ok, true)
  const next = await call(["dispatch-plan", "--task", "ret-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(next.stop, null, "核实解除后重新派发新波")
  assert.notEqual(next.waves[0].dispatchKey, k1)
  assert.equal(next.waves[0].waveId, "wv2")
  // 已结波 retire 拒绝
  await deliverContent(call, root, "ret-t", next.waves[0].dispatchKey, "R.md", "v1")
  const settled = await call(["retire","--fixture-retire", "--task", "ret-t", "--wave", "wv2", "--reason", "x"])
  assert.equal(settled.code, "RETIRE_SETTLED_WAVE")
  assert.match(settled.message, /已全部交付/)
})

// —— B8：未迁移任务混合态 ——

// —— 五类鲁棒性（AGENTS 变更要求：损坏输入/非法流转/并发/恢复/幂等）——

test("损坏输入与重复决定：损坏 journal 抛错不静默；重复 decide 拒绝 DECISION_STALE", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "corrupt-t")
  const task = await loadTask(root, "corrupt-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  await writeFile(path.join(task.root, "journal.jsonl"), "{ 这不是 JSON\\n")
  const corruptCard = await call(["dispatch-plan", "--task", "corrupt-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(corruptCard.ok, false, "损坏 journal 显式拒绝：" + JSON.stringify(corruptCard).slice(0, 160))
  assert.ok([corruptCard.code, corruptCard.message ?? ""].some((v) => typeof v === "string" && (/STATE_CORRUPT|journal|JSON/.test(v))), "错误可定位（不静默吞掉）")
  const root2 = await makeProject()
  const { call: call2 } = await seedConvergedStage(root2, "dupdec-t")
  await call2(["dispatch-plan", "--task", "dupdec-t", "--json"])
  await call2(["decide", "--task", "dupdec-t", "--choice", "1"])
  const again = await call2(["decide", "--task", "dupdec-t", "--choice", "1"])
  assert.equal(again.ok, false)
  assert.equal(again.code, "DECISION_STALE", "重复 decide 拒绝（卡片已被消费）")
})

test("并发：retire×推进与重复交付 并发后状态一致（任务锁串行化，任意顺序均收敛）", async () => {
  // retire×run 并发
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "cc1-t")
  const d = await call(["dispatch-plan", "--task", "cc1-t", "--json", "--fixture-plan", "R.md:code-review"])
  await Promise.all([
    call(["retire","--fixture-retire", "--task", "cc1-t", "--wave", "wv1", "--reason", "并发作废"]),
    call(["dispatch-plan", "--task", "cc1-t", "--json", "--fixture-plan", "R.md:code-review"]),
  ])
  const t1 = await loadTask(root, "cc1-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(t1.journal.filter((e) => e.type === "dispatch-superseded").length, 1, "恰好一条作废事实（无论先 retire 还是先 run）")
  // 受控开单且从未登记映射时，retire 与推进并发均安全恢复，不指向旧 key。
  const after = await call(["dispatch-plan", "--task", "cc1-t", "--json", "--fixture-plan", "R.md:code-review"])
  const resumed=after.stop===null?after.waves[0].dispatchKey:after.inflight?.[0]?.key
  assert.ok(resumed && resumed !== d.waves[0].dispatchKey, "作废后推进不再指向旧 key（新卡或新卡在途）")
  const oldDeliver = await call(["deliver", "--task", "cc1-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  assert.equal(oldDeliver.ok, false, "旧 key 在任何顺序下都被拒")
  // 同一派单两次相同交付竞争只产生一个材料版本。
  const root2 = await makeProject(), call2 = autoCaller(root2)
  await openTask(root2, "cc2-t")
  const p = await call2(["dispatch-plan", "--task", "cc2-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root2, "R.md"), "v1", "utf8")
  const args = ["deliver", "--task", "cc2-t", "--key", p.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"]
  const submitted = await Promise.all([call2(args), call2(args)])
  assert.ok(submitted.every(r => r.accepted))
  assert.equal(submitted.filter(r => r.idempotent).length, 1)
  const t2 = await loadTask(root2, "cc2-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(t2.reports.filter(r => r.kind === "deliver").length, 1)
  assert.equal(t2.journal.filter(e => e.type === "report-committed").length, 1)
})
