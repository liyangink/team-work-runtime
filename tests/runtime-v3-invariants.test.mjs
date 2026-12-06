import { cardView,decisionView,roleModel } from "./support/v3-fixtures.mjs"
// v3 不变量与台账编码/消解测试（合并版，使用共享夹具）
// 覆盖：I1 路径安全、I2 名字寻址、I3 重建、I4 目录推导、I6 不信声称、I9 路由、I10 无半态
// 台账：E2E-01/02/05/09/10/15/16/19/20
import test from "node:test"
import assert from "assert/strict"
import { writeFile, rm, readFile, mkdir } from "node:fs/promises"
import path from "node:path"

import { fixtureTw as tw } from "./support/v3-fixtures.mjs"
import { initTask, loadTask } from "../runtime-v3/store.mjs"
import { registerDelivery } from "../runtime-v3/intake.mjs"
import { deriveTask, authorizedExpertReview, executionContractOf } from "../runtime-v3/derive.mjs"
import { artifactFingerprints, reviewChainFingerprint } from "../runtime-v3/gate.mjs"
import { makeProject, autoCaller, caller, openTask, seedDispatch, seedConvergedStage, asLegacySemantics, FIX_WORKFLOW, FIX_POLICY } from "./support/v3-fixtures.mjs"

test("I2：名字寻址——重名拒绝并提示、未知任务拒绝并给修复方向（不猜测）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "dup-t")
  const dup = await call(["open", "--name", "dup-t", "--objective", "x", "--entry", "code-review"])
  assert.equal(dup.ok, false)
  assert.equal(dup.code, "TASK_EXISTS")
  assert.match(dup.fix, /不同合法 name|status/)
  const missing = await call(["run", "--task", "never-opened"])
  assert.equal(missing.ok, false)
  assert.equal(missing.code, "TASK_NOT_FOUND")
})

test("I4：门禁判定是任务目录的纯函数——两次加载推导一致，快照不变", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "pure-t")
  const d = await call(["dispatch-plan", "--task", "pure-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "内容", "utf8")
  await call(["deliver", "--task", "pure-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const first = await loadTask(root, "pure-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const state1 = deriveTask(first)
  const second = await loadTask(root, "pure-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const state2 = deriveTask(second)
  assert.deepEqual(state1, state2)
  assert.equal(state1.stage, "code-review")
})

test("§3 五处同源指纹：未授权拟议隔离，跳过→要求作废旧人工门，先裁决再签并按同一指纹验收", async (t) => {
  const policy = { ...FIX_POLICY, scenes: { "code-review": { core: false } } }
  const root = await makeProject({ policy })
  t.after(() => rm(root, { recursive: true, force: true }))
  const name = "expert-fingerprints"
  const call = caller(root)
  const state = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy })
  const advance = () => call(["dispatch-plan", "--task", name])
  const choose = (card, choice = "1") => call(["decide", "--task", name, "--choice", choice, "--decision-id", card.decisionId])
  const gate = () => call(["gate", "--task", name])
  const run = () => call(["run", "--task", name])
  const hasExpertBlocker = (g) => g.blockers.some((b) => /Expert.*裁决/.test(b.requirement))
  await openTask(root, name, { extra: ["--expert-review", "skip"] })
  const first = cardView((await call(["dispatch-plan", "--task", name, "--fixture-plan", "R.md:code-review"])))
  assert.deepEqual(first.facts.contract.expertReview, { default: "跳过裁决", stages: [] })
  assert.equal(first.facts.contract.roles[2].state, "未启用")
  assert.match(first.facts.contract.roles[2].source, /拟按任务设置跳过/)
  assert.equal((await choose(first)).ok, true)
  const owner = (await advance()).waves[0]
  assert.equal((await gate()).blockers.some((b) => /非作者评审/.test(b.requirement)), true, "gate 回退路径仍需 Challenger")
  assert.equal(hasExpertBlocker(await gate()), false, "gate 回退只读已授权跳过")
  await writeFile(path.join(root, "R.md"), "实际交付", "utf8")
  assert.equal((await call(["deliver", "--task", name, "--key", owner.dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", "R.md"])).accepted, true)
  const challenger = (await advance()).waves[0]
  assert.equal(challenger.role, "challenger")
  assert.equal((await call(["review", "--task", name, "--key", challenger.dispatchKey, "--recommendation", "accept", "--summary", "评审通过"])).accepted, true)
  // 未指定路线的 through-stage 不需要额外 skip。
  const old = cardView((await advance()))
  assert.equal(old.kind, "human-gate")
  let task = await state()
  const issuedOld = task.journal.find((e) => e.type === "decision-issued" && e.detail.decisionId === old.decisionId)
  const expectedSkip = reviewChainFingerprint({ reports: task.reports, journal: task.journal, core: false })
  assert.equal(issuedOld.detail.fingerprints.expertRequired, false)
  assert.equal(issuedOld.detail.fingerprints.reviewFingerprint, expectedSkip)
  const journalFile = path.join(task.root, "journal.jsonl")
  const proposed = await call(["intent", "--task", name, "--expert-review", "require"])
  assert.equal(proposed.kind, "intent")
  assert.equal(proposed.facts.contract.roles[2].state, "启用", "签发事实是拟议状态")
  assert.match(proposed.facts.contract.roles[2].source, /拟按任务设置要求裁决/)
  assert.deepEqual(authorizedExpertReview(await state()), { default: "skip" }, "尚未批准不改变运行期配置")
  assert.equal(hasExpertBlocker(await gate()), false)
  const pendingBefore = await readFile(journalFile, "utf8")
  const stillPending = await run()
  assert.ok(stillPending.pendingDecisions.some((c) => c.decisionId === old.decisionId), "旧人工门在未授权时尚未失效")
  assert.equal((await advance()).stop, "awaiting-user")
  assert.equal(await readFile(journalFile, "utf8"), pendingBefore, "读取与静止不作废或推进")
  assert.equal((await choose(proposed)).ok, true)
  assert.deepEqual(authorizedExpertReview(await state()), { default: "require" })
  const switched = await gate()
  assert.equal(hasExpertBlocker(switched),true,JSON.stringify(switched))
  const stale = await run()
  assert.ok((stale.staleDecisions ?? []).some((c) => c.decisionId === old.decisionId) || stale.stale && stale.decisionId === old.decisionId, "run 立即标旧卡失效")
  assert.equal((await choose(old)).code, "DECISION_STALE", "旧人工门不能批准")
  const freshReview = (await advance()).waves[0]
  assert.equal(freshReview.role, "challenger", "实质合同变化后对当前义务重新独立评审")
  assert.equal((await call(["review", "--task", name, "--key", freshReview.dispatchKey, "--recommendation", "accept", "--summary", "按新合同核验材料"])).accepted, true)
  const verdict = (await advance()).waves[0]
  assert.equal(verdict.role, "expert", "重签前重推导并派发裁决")
  const inflight = await readFile(journalFile, "utf8")
  const refused = await call(["intent", "--task", name, "--expert-review", "skip"])
  assert.equal(refused.code, "USAGE", "在途 Expert 不允许改变裁决设置")
  assert.equal(await readFile(journalFile, "utf8"), inflight)
  const verdictArgs = ["review", "--task", name, "--key", verdict.dispatchKey, "--recommendation", "accept", "--summary", "裁决接受", "--verdict", JSON.stringify({ outcome: "accept", rationale: "证据充分", confidence: "high", recommendedAction: "用户验收" })]
  assert.equal((await call(verdictArgs)).accepted, true)
  const next = await advance()
  assert.equal(next.stop, "awaiting-user")
  const fresh = cardView(next)
  assert.notEqual(fresh.decisionId, old.decisionId)
  task = await state()
  const fp = reviewChainFingerprint({ reports: task.reports, journal: task.journal, core: true })
  assert.notEqual(fp, expectedSkip, "真正裁决加入评审链")
  const artifactFp = artifactFingerprints(task.artifacts.items, task.packages)
  const signed = task.journal.find((e) => e.type === "decision-issued" && e.detail.decisionId === fresh.decisionId).detail
  assert.deepEqual(signed.fingerprints, { reviewFingerprint: fp, artifactFingerprint: artifactFp, expertRequired: true, executionFloor: executionContractOf(task).executionFloor })
  assert.equal(hasExpertBlocker(await gate()), false)
  assert.equal((await run()).decisionId, fresh.decisionId)
  assert.equal((await choose(fresh)).ok, true)
  const accepted = (await state()).decisions.find((d) => d.decisionId === fresh.decisionId)
  assert.equal(accepted.reviewFingerprint, fp)
  assert.deepEqual(accepted.artifactFingerprint, artifactFp)
  assert.equal(accepted.expertRequired, true)
  assert.equal((await gate()).passed, true, "gateCheck 与签发/读取/答复共同认可同一链")
  // 在完成前重交 Expert 裁决版本，批准须失效，防止旧技术裁决复活。
  assert.equal((await call(verdictArgs.map((v) => v === "裁决接受" ? "修订裁决证据" : v))).accepted, true)
  assert.equal((await gate()).passed, false)
  const renewed = cardView((await advance()))
  assert.equal(renewed.kind, "human-gate")
  assert.notEqual(renewed.decisionId, fresh.decisionId)
  assert.equal((await choose(renewed)).ok, true)
  assert.equal((await advance()).stop, "completed")
})

test("历史 Expert 设置和人工门只读，不进入新任务裁决链", async (t) => {
  const root = await makeProject()
  t.after(() => rm(root, { recursive: true, force: true }))
  const name = "legacy-expert", call = caller(root)
  await openTask(root, name)
  await asLegacySemantics(root, name)
  const taskRoot = path.join(root, ".team-work", "tasks", name)
  const intentFile = path.join(taskRoot, "intent.json"), journalFile = path.join(taskRoot, "journal.jsonl")
  const before = await readFile(journalFile, "utf8")
  const intent = await readFile(intentFile, "utf8")
  assert.equal((await call(["run", "--task", name])).status, "history-only")
  assert.equal((await call(["gate", "--task", name])).status, "history-only")
  for (const cmd of [
    ["intent", "--expert-review", "skip"],
    ["dispatch-plan"],
    ["decide", "--decision-id", "old-gate", "--choice", "2", "--user-direction", JSON.stringify({ quote: "跳过裁决", fields: { "intent.expertReview.default": "skip" }, amend: { expertReview: "skip" } })],
  ]) assert.equal((await call([cmd[0], "--task", name, ...cmd.slice(1)])).code, "TASK_HISTORY_ONLY")
  assert.equal(await readFile(journalFile, "utf8"), before)
  assert.equal(await readFile(intentFile, "utf8"), intent)
})

test("I1：deliver 路径逃逸与绝对路径拒绝", async () => {
  const root = await makeProject()
  await initTask({ projectRoot: root, name: "esc-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
  const task = await seedDispatch(root, "esc-t", { key: "k1", kind: "produce", role: "owner", round: 1, writable: [{ path: "OK.md", artifactKind: "code-review" }] })
  await assert.rejects(registerDelivery({ projectRoot: root, task, dispatchKey: "k1", payload: { outcome: "delivered", summary: "s", paths: ["../outside.md"] } }), (e) => e.code === "INTAKE_REJECTED" && /路径不合法/.test(e.message))
  await assert.rejects(registerDelivery({ projectRoot: root, task, dispatchKey: "k1", payload: { outcome: "delivered", summary: "s", paths: ["/etc/passwd"] } }), (e) => e.code === "INTAKE_REJECTED")
})

test("I6 契约：deliver 不接受自评 recommendation（作者不自审）", async () => {
  const root = await makeProject()
  await initTask({ projectRoot: root, name: "norec-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
  const task = await seedDispatch(root, "norec-t", { key: "k2", kind: "produce", role: "owner", round: 1, writable: [{ path: "OK.md", artifactKind: "code-review" }] })
  await writeFile(path.join(root, "OK.md"), "内容", "utf8")
  // 新契约 §5 强类型：deliver payload 拒绝未知字段——自评 recommendation 在接口层同步拒绝（作者不自审前移）
  await assert.rejects(
    registerDelivery({ projectRoot: root, task, dispatchKey: "k2", payload: { outcome: "delivered", summary: "s", paths: ["OK.md"], recommendation: "accept" } }),
    (e) => e.code === "INTAKE_REJECTED" && /recommendation/.test(e.message),
  )
  const after = await loadTask(root, "norec-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(after.reports.find((rep) => rep.dispatchKey === "k2"), undefined, "拒绝不落报告")
})

test("I3：artifacts.json 删除后从 reports+snapshots 自动重建", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "rebuild-t")
  const d = await call(["dispatch-plan", "--task", "rebuild-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "内容 v1", "utf8")
  await call(["deliver", "--task", "rebuild-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const task = await loadTask(root, "rebuild-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  await rm(path.join(task.root, "artifacts.json"))
  const rebuilt = await loadTask(root, "rebuild-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(rebuilt.artifacts.items.length, 1)
  assert.equal(rebuilt.artifacts.items[0].path, "R.md")
})

// ── 返工终版 §二·E：损坏账本重建等价（三源拼接，重建不得改变门禁事实） ──────────────

test("E 等价矩阵：多轮 ver 同 path / 跨 key 重交 / 同 digest 重交——重建与损坏前登记逐字段等价；kind 目录继承；派生视图可重建", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "eq-t")
  const writable = [{ path: "docs/", artifactKind: "doc" }]
  const key1 = "deq-k1"
  await seedDispatch(root, "eq-t", { key: key1, kind: "produce", role: "owner", round: 1, package: null, continuation: false, writable })
  await mkdir(path.join(root, "docs"), { recursive: true })

  // 组 1：同 key 多轮 ver（原地修订 v1 → v2，F7 ver+1 覆盖单文件）
  await writeFile(path.join(root, "docs", "A.md"), "A v1", "utf8")
  await call(["deliver", "--task", "eq-t", "--key", key1, "--outcome", "delivered", "--summary", "v1", "--paths", "docs/A.md"])
  await writeFile(path.join(root, "docs", "A.md"), "A v2 修订", "utf8")
  await call(["deliver", "--task", "eq-t", "--key", key1, "--outcome", "delivered", "--summary", "v2", "--paths", "docs/A.md"])

  // 组 2：跨 key 重交同 path（重派后新 key 交付新内容 + 新增路径）
  const key2 = "deq-k2"
  await seedDispatch(root, "eq-t", { key: key2, kind: "respond", role: "owner", round: 2, package: null, continuation: true, writable, waveId: "wv1", causeDecisionId: "dec-x" })
  await writeFile(path.join(root, "docs", "A.md"), "A v3 跨key", "utf8")
  await writeFile(path.join(root, "docs", "B.md"), "B 同digest", "utf8")
  await call(["deliver", "--task", "eq-t", "--key", key2, "--outcome", "delivered", "--summary", "v3", "--paths", "docs/A.md,docs/B.md"])

  // 组 3：同 digest 重交（新 key 以完整清单重交，B2 与 B 内容相同；未列入路径将被完整清单语义移出）
  const key3 = "deq-k3"
  await seedDispatch(root, "eq-t", { key: key3, kind: "respond", role: "owner", round: 3, package: null, continuation: true, writable, waveId: "wv2", causeDecisionId: "dec-y" })
  await writeFile(path.join(root, "docs", "B2.md"), "B 同digest", "utf8")
  await call(["deliver", "--task", "eq-t", "--key", key3, "--outcome", "delivered", "--summary", "同内容", "--paths", "docs/A.md,docs/B.md,docs/B2.md"])

  const before = await loadTask(root, "eq-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const registered = JSON.parse(JSON.stringify(before.artifacts.items))
  assert.equal(registered.length, 3)
  assert.ok(registered.every((it) => it.kind === "doc"), "kind 目录继承（docs/ 条目下路径继承 doc，不退化 misc）")
  assert.equal(registered.find((it) => it.path === "docs/A.md").reportRef, "deliver-" + key3, "每路径取最新报告（跨 key 完整清单重交后指向最新 key）")
  const itemB = registered.find((it) => it.path === "docs/B.md")
  const itemB2 = registered.find((it) => it.path === "docs/B2.md")
  assert.equal(itemB.digest, itemB2.digest, "同 digest 事实保留（两路径各自登记）")

  // 损坏 → 三源重建：与损坏前逐字段等价（重建不改变门禁事实）
  const af = path.join(before.root, "artifacts.json")
  await writeFile(af, "{torn", "utf8")
  const after = await loadTask(root, "eq-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(await readFile(af, "utf8"), "{torn", "冷读只从权威事实重建，无需修写派生视图")
  const norm = (items) => items.map(({ package: p, ...rest }) => rest)
  assert.deepEqual(norm(after.artifacts.items), norm(registered), "重建与损坏前登记逐字段等价（package null 与省略同义）")
  assert.deepEqual(after.artifactsDegraded ?? [], [], "结构完好时无降级项")

  // 新契约：重建以 journal report-committed 事实为权威——无事实支撑的孤立/损坏报告文件不产出登记事实
  const brokenReport = path.join(before.root, "reports", "deliver-broken.json")
  await writeFile(brokenReport, JSON.stringify({ reportId: "deliver-broken", kind: "deliver", stage: "code-review", payload: {} }), "utf8")
  await writeFile(af, "{torn2", "utf8")
  const degraded = await loadTask(root, "eq-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(degraded.artifacts.items.find((it) => it.reportRef === "deliver-broken"), undefined, "孤立报告不进登记")
  assert.deepEqual(degraded.artifacts.items.map(({ package: p, ...rest }) => rest), registered.map(({ package: p, ...rest }) => rest), "损坏报告不产出错误事实（items 不变）")
})

test("agent-map 合法空账本正常登记（不假成功、不误报损坏）；agents.json 空映射数组合法", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "emptymap-t")
  const d = await call(["dispatch-plan", "--task", "emptymap-t", "--fixture-plan", "R.md:code-review"])
  const task = await loadTask(root, "emptymap-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  // 合法空账本（mappings 空对象）是正常态：登记成功、无 registryRebuilt 假成功/误报
  await writeFile(path.join(task.root, "agents.json"), JSON.stringify({ mappings: {} }), "utf8")
  const mapped = await call(["agent-map", "--task", "emptymap-t", "--key", d.waves[0].dispatchKey, "--agent", "child-x1"])
  assert.equal(mapped.ok, true)
  assert.equal(mapped.registryRebuilt, undefined, "合法空账本不是损坏重建")
  // runtime 投影：owner 波在途 + 登记事实 → run 的 wait-inflight 卡带 registered=true + mappedAgentId
  const runCard = await call(["run", "--task", "emptymap-t"])
  assert.ok(runCard.inflight?.length);assert.equal(runCard.next,undefined)
  const entry = runCard.inflight.find((it) => it.key === d.waves[0].dispatchKey)
  assert.equal(entry.registered, true)
  assert.equal(entry.mappedAgentId, "child-x1")
})

test("I9：未指定 E2E 不主动阻塞；显式指定后才要求落实路线", async () => {
  const workflow = { ...FIX_WORKFLOW, terminalStages: ["finish"], stages: [
    { id: "research", label: "审查", outputs: ["code-review"], teamScene: "code-review", route: { feature: "e2e", defaultOutcome: "skip-e2e", onExplicit: { run: "run-e2e", skip: "skip-e2e" } } },
    { id: "e2e", label: "端到端", outputs: ["e2e-result"], teamScene: "e2e" },
    { id: "finish", label: "结束", outputs: [], teamScene: "finish" },
  ], edges: [{ from: "research", to: "e2e", outcome: "run-e2e" }, { from: "research", to: "finish", outcome: "skip-e2e" }, { from: "e2e", to: "finish", outcome: "pass" }] }
  const root = await makeProject({ workflow }), call = autoCaller(root)
  await openTask(root, "route-t", { entry: null })
  const owner = (await call(["dispatch-plan", "--task", "route-t", "--fixture-plan", "R.md:code-review"])).waves[0]
  assert.ok(owner.dispatchKey)
  assert.ok(!(await call(["gate", "--task", "route-t"])).blockers.some(b => b.route === "e2e"))
  const bad = await call(["route", "--task", "route-t", "--route", "e2e", "--decision", "skip"])
  assert.equal(bad.ok, false, "显式 skip 仍须依据")
})

test("E2E-01：人工门签发后 journal 零状态事件（静止）", async () => {
  const root = await makeProject()
  const { call, task } = await seedConvergedStage(root, "still-t")
  const plan = await call(["dispatch-plan", "--task", "still-t"])
  assert.equal(plan.stop, "awaiting-user", JSON.stringify(plan))
  assert.ok(cardView(plan).decisionId, "决定卡由 dispatch-plan 推进时首签")
  const card = await call(["run", "--task", "still-t"])
  assert.equal(card.status, "awaiting-user", JSON.stringify(card))
  const jf = path.join(task.root, "journal.jsonl")
  const before = (await readFile(jf, "utf8")).trim().split("\n")
  await caller(root)(["intent", "--task", "still-t", "--replace", JSON.stringify({ constraints: ["静止期补充"] })])
  const afterLines = (await readFile(jf, "utf8")).trim().split("\n")
  const added = afterLines.slice(before.length).map((l) => JSON.parse(l).type)
  assert.ok(added.includes("decision-issued"), "intent 修改签发新意图卡")
  assert.ok(added.every((t) => t === "intent-prepared" || t === "decision-issued"), "静止期只允许候选意图和卡片签发事件，不写 dispatched/report/decided 状态事件：" + added.join(","))
  const again = await call(["run", "--task", "still-t"])
  // 新契约 §6.2.2：人工门卡与新意图卡并存——多卡列表按 ID 答复，不设队首
  const pendingIds = (again.pendingDecisions ?? []).map((d) => d.decisionId)
  assert.ok(pendingIds.includes(card.decisionId), "原人工门卡仍在待决列表可按其 ID 答复：" + JSON.stringify(pendingIds))
  assert.equal(again.needsDecisionId, true)
})

test("E2E-02：用户约束与排除项进入派单文本", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "con-t")
  await call(["intent", "--task", "con-t", "--replace", JSON.stringify({ constraints: ["重点看认证"], exclusions: ["不看样式"] })])
  const d = await call(["dispatch-plan", "--task", "con-t", "--fixture-plan", "R.md:code-review"])
  assert.equal(d.stop, null)
  assert.match(d.waves[0].prompt, /重点看认证/)
  assert.match(d.waves[0].prompt, /不看样式/)
})

test("E2E-20：intent 任何时候可修订（固化死局非法）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "intent-t")
  const r = await call(["intent", "--task", "intent-t", "--objective", "目标升级", "--replace", JSON.stringify({ constraints: ["含性能"] })])
  assert.equal(r.ok, true)
  assert.equal((await call(["intent", "--task", "intent-t", "--replace", JSON.stringify({ constraints: ["含性能", "再补"] })])).ok, true)
})

test("E2E-15 契约：open 无 mode/create-resume 分支参数（仓库真实 workflow 兜底）", async () => {
  const root = await makeProject({ workflow: null, policy: null })
  const call = autoCaller(root)
  assert.equal((await call(["open", "--name", "mode-t", "--objective", "o"])).ok, true)
  assert.equal((await call(["run", "--task", "ghost"])).code, "TASK_NOT_FOUND")
})

test("E2E-19：v1 遗留 .team-work 上显式 open 自愈且旧文件原样", async () => {
  const root = await makeProject()
  await mkdir(path.join(root, ".team-work"), { recursive: true })
  await writeFile(path.join(root, ".team-work", "config.yaml"), "legacy: true\n")
  await writeFile(path.join(root, ".team-work", "task.json"), "{}")
  const call = autoCaller(root)
  const r = await call(["open", "--name", "on-legacy", "--objective", "o", "--entry", "code-review"])
  assert.equal(r.ok, true)
  assert.match(await readFile(path.join(root, ".team-work", "config.yaml"), "utf8"), /legacy: true/)
})

test("I10：deliver 部分失败零半态", async () => {
  const root = await makeProject()
  await initTask({ projectRoot: root, name: "half-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
  const task = await seedDispatch(root, "half-t", { key: "k9", kind: "produce", role: "owner", round: 1, writable: [{ path: "A.md", artifactKind: "code-review" }, { path: "B.md", artifactKind: "code-review" }] })
  await writeFile(path.join(root, "A.md"), "有", "utf8")
  await assert.rejects(registerDelivery({ projectRoot: root, task, dispatchKey: "k9", payload: { outcome: "delivered", summary: "s", paths: ["A.md", "B.md"] } }))
  const after = await loadTask(root, "half-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(after.reports.length, 0)
  assert.equal(after.artifacts.items.length, 0)
})

test("人工门 rework → 回 Owner 回应波次（回归：该分支曾静默丢失）", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "hgw-t")
  const plan = await call(["dispatch-plan", "--task", "hgw-t"])
  assert.equal(plan.stop, "awaiting-user", JSON.stringify(plan))
  assert.ok(cardView(plan).decisionId)
  const card = await call(["run", "--task", "hgw-t"])
  assert.equal(card.status, "awaiting-user")
  const rework = await call(["decide", "--task", "hgw-t", "--choice", "2", "--note", "请按 Expert 保留意见修订"])
  assert.equal(rework.choice, "rework")
  const next = await call(["dispatch-plan", "--task", "hgw-t", "--fixture-plan", "R.md:code-review"])
  assert.equal(next.stop, null)
  assert.ok(next.waves.length > 0)
  assert.equal(next.waves[0].kind, "respond")
  assert.match(next.waves[0].prompt, /用户决定：返工/)
  assert.match(next.waves[0].prompt, /请按 Expert 保留意见修订/)
})

test("I8：tw restore 从最后注册快照恢复被污染制品", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "restore-t", { extra: ["--access", JSON.stringify({ presets: [{ name: "stage-work" }, { name: "stage-progress" }], items: [{ holder: "Lead", verb: "restore", path: "R.md", kind: "code-review", mode: "current" }] })] })
  const d = await call(["dispatch-plan", "--task", "restore-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "正确内容", "utf8")
  await call(["deliver", "--task", "restore-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  await writeFile(path.join(root, "R.md"), "被篡改", "utf8")
  const r = await call(["restore","--fixture-confirm", "--task", "restore-t", "--path", "R.md"])
  assert.equal(r.ok, true)
  assert.equal(r.restored, "R.md")
  assert.equal(await readFile(path.join(root, "R.md"), "utf8"), "正确内容")
  const miss = await call(["restore","--fixture-confirm", "--task", "restore-t", "--path", "OTHER.md"])
  assert.equal(miss.ok, false)
  assert.equal(miss.code, "RESTORE_BASELINE_UNAVAILABLE")
  assert.match(miss.fix, /--list/, "未知路径拒绝并给历史查询指引")
})

// ── §8 修订 v3（Expert 裁决返工）：run 零写 / 锁内自愈 / 损坏账本无死门 ──────────────

test("run/gate 零写：artifacts.json 损坏时只读重建呈现、文件字节不动；dispatch 同源推进（I3 + run 只读承诺）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "ro-t")
  const d = await call(["dispatch-plan", "--task", "ro-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "内容", "utf8")
  await call(["deliver", "--task", "ro-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const task = await loadTask(root, "ro-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const af = path.join(task.root, "artifacts.json")
  const corrupt = "{broken json"
  await writeFile(af, corrupt, "utf8")
  // 只读命令：内存重建照常呈现（状态卡/门禁可用），但绝不写回（锁外写回正是旧缺陷——与锁内写者竞态覆盖）
  const card = await call(["run", "--task", "ro-t"])
  assert.equal(card.ok, true)
  assert.equal(await readFile(af, "utf8"), corrupt, "run 零写：损坏字节原样")
  const g = await call(["gate", "--task", "ro-t"])
  assert.equal(g.ok, true)
  assert.equal(await readFile(af, "utf8"), corrupt, "gate 零写：损坏字节原样")
  // dispatch 推进以同一权威事实派独审；缓存是否已刷新不作为业务事实。
  const plan = await call(["dispatch-plan", "--task", "ro-t"])
  assert.equal(plan.stop, null)
  assert.equal(plan.waves[0].role, "challenger")
  assert.deepEqual((await loadTask(root, "ro-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })).artifacts.items, task.artifacts.items)
})

test("agents.json 派生视图损坏不改变已提交的角色或会话映射", async () => {
  const root = await makeProject()
  const call = autoCaller(root), name = "mapfix-t"
  await openTask(root, name)
  const d = await call(["dispatch-plan", "--task", name, "--fixture-plan", "R.md:code-review"])
  const key = d.waves[0].dispatchKey
  assert.equal((await call(["agent-map", "--task", name, "--key", key, "--agent", "child-x"])).ok, true)
  const task = await loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const file = path.join(task.root, "agents.json")
  await writeFile(file, "{corrupt", "utf8")
  const run = await call(["run", "--task", name])
  assert.equal(run.inflight.find(it => it.key === key).mappedAgentId, "child-x")
  assert.equal(await readFile(file, "utf8"), "{corrupt", "只读投影不修盘")
  const plan = await call(["dispatch-plan", "--task", name])
  assert.equal(plan.stop, "wait-inflight")
  assert.equal(plan.inflight.find(it => it.key === key).mappedAgentId, "child-x")
  assert.deepEqual((await loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })).journal, task.journal, "不能借损坏视图改绑定")
})

test("retire 遇损坏账本不挡死：作废成功并重建账本（retire 是兜底恢复工具）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "retc-t")
  const d = await call(["dispatch-plan", "--task", "retc-t", "--fixture-plan", "R.md:code-review"])
  const task = await loadTask(root, "retc-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal((await call(["agent-map","--task","retc-t","--key",d.waves[0].dispatchKey,"--agent","original-retc-owner"])).ok,true)
  await writeFile(path.join(task.root,"agents.json"),"{corrupt","utf8")
  const r=await call(["retire","--task","retc-t", "--wave", d.waves[0].waveId, "--reason", "作废场景"])
  assert.equal(r.ok, true, "损坏账本不挡 retire（兜底恢复工具）")
  assert.ok(r.writerSafety?.required, "新契约：作废回执带旧写者停写安全提示（映射状态未知）")
  // 新契约：retire 不猜测重建损坏账本（保留原字节），由人工核对后恢复
  assert.equal(await readFile(path.join(task.root, "agents.json"), "utf8"), "{corrupt", "不猜写损坏账本")
})

test("E2E-07 v3：respond 派单注入返工原因（意见随派单到达 Owner）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "rework-ctx")
  const d1 = await call(["dispatch-plan", "--task", "rework-ctx", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "v1", "utf8")
  await call(["deliver", "--task", "rework-ctx", "--key", d1.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const d2 = await call(["dispatch-plan", "--task", "rework-ctx"])
  await call(["review", "--task", "rework-ctx", "--key", d2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "覆盖不足", "--findings", '[{"severity":"risk","statement":"并发场景未分析","disposition":"must-fix","scope":{"kind":"all-covered"}}]'])
  // 夹具为非核心场景：challenger rework 直接派 respond（findings 意见随派单到达 Owner）
  const d3 = await call(["dispatch-plan", "--task", "rework-ctx", "--fixture-plan", "R.md:code-review"])
  assert.equal(d3.stop, null, JSON.stringify(d3).slice(0, 200))
  assert.match(d3.waves[0].prompt, /本轮返工\/回应原因/)
  assert.match(d3.waves[0].prompt, /并发场景未分析/)
  assert.match(d3.waves[0].prompt, /Challenger 意见（rework）/)
})

test("E2E-07b v3：单包 review 与 verdict 派单内嵌被审制品清单、Owner 交付摘要与 Challenger 评审结论", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "verdict-ctx")
  const d1 = await call(["dispatch-plan", "--task", "verdict-ctx", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "v1", "utf8")
  await call(["deliver", "--task", "verdict-ctx", "--key", d1.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "完成 calc 审查", "--paths", "R.md"])
  const d2 = await call(["dispatch-plan", "--task", "verdict-ctx"])
  assert.equal(d2.waves[0].role, "challenger")
  assert.match(d2.waves[0].prompt, /被审制品清单：（当前阶段登记产出物：R\.md）/)
  assert.match(d2.waves[0].prompt, /本阶段交付：完成 calc 审查（产出：R\.md）/)
  await call(["review", "--task", "verdict-ctx", "--key", d2.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "独立复现通过，无阻塞问题"])
  const d3 = await call(["dispatch-plan", "--task", "verdict-ctx"])
  assert.equal(d3.waves[0].role, "expert")
  assert.equal(d3.waves[0].kind, "verdict")
  assert.match(d3.waves[0].prompt, /被审制品清单：（当前阶段登记产出物：R\.md）/)
  assert.match(d3.waves[0].prompt, /本阶段交付：完成 calc 审查（产出：R\.md）/)
  assert.match(d3.waves[0].prompt, /Challenger 评审结论（accept）/)
  assert.match(d3.waves[0].prompt, /独立复现通过，无阻塞问题/)
  assert.match(d3.waves[0].prompt, /无待裁决分歧/)
})

test("作废未结包波后实际重新派发，组合评审只看到新材料与当轮摘要", async () => {
  const root = await makeProject()
  const call = autoCaller(root), name = "retired-evidence"
  const load = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  await openTask(root, name)
  assert.equal((await call(["plan", "--task", name, "--packages", JSON.stringify([
    { id: "p1", writable: ["OLD.md:code-review", "NEW.md:code-review"], done: ["完成审查"] },
    { id: "p2", writable: ["B.md:code-review"], done: ["完成审查"] },
  ])])).ok, true)
  const plan = await call(["dispatch-plan", "--task", name])
  assert.equal(plan.waves.length, 2)
  for (const w of plan.waves) {
    assert.equal((await call(["agent-map", "--task", name, "--key", w.dispatchKey, "--agent", "fixture-old-" + w.package])).ok, true)
  }
  const owner = plan.waves.find(w => w.package === "p1")
  await writeFile(path.join(root, "OLD.md"), "待作废材料")
  const old = await call(["deliver", "--task", name, "--key", owner.dispatchKey, "--outcome", "delivered", "--summary", "旧作废交付", "--paths", "OLD.md"])
  assert.equal(old.accepted, true)
  const retired = await call(["retire","--fixture-retire", "--task", name, "--wave", owner.waveId, "--reason", "重新取证"])
  assert.equal(retired.ok, true, JSON.stringify(retired))
  const task = await load()
  assert.deepEqual(task.artifacts.items, [], "作废波的材料不进入当前清单")
  assert.ok(task.reports.some(r => r.reportId === old.reportId), "报告原文仍在历史")
  assert.equal((await call(["dispatch-plan", "--task", name])).stop, "blocked", "未经停写核验不续派")
  // 合成 CLI 夹具没有外部写进程；按真实旧派单逐个登记已核实停写，不凭 retire 放行。
  for (const w of plan.waves) {
    const released = await call(["release-writer", "--task", name, "--key", w.dispatchKey, "--method", "测试夹具核实旧写入已结束", "--quote", "旧写者已停止", "--reason", "原范围重新取证"])
    assert.equal(released.ok, true, JSON.stringify(released))
  }
  const fresh = await call(["dispatch-plan", "--task", name])
  assert.equal(fresh.waves.length, 2)
  assert.ok(fresh.waves.every(w => w.role === "owner" && !plan.waves.some(oldWave => oldWave.dispatchKey === w.dispatchKey)))
  const entries = { p1: { file: "NEW.md", summary: "甲新有效交付" }, p2: { file: "B.md", summary: "乙新有效交付" } }
  for (const w of fresh.waves) {
    const { file, summary } = entries[w.package]
    await writeFile(path.join(root, file), summary)
    assert.equal((await call(["deliver", "--task", name, "--key", w.dispatchKey, "--outcome", "delivered", "--summary", summary, "--paths", file])).accepted, true)
  }
  const current = await load()
  assert.deepEqual(current.artifacts.items.map(i => i.path).sort(), ["B.md", "NEW.md"])
  assert.ok(current.reports.some(r => r.reportId === old.reportId && r.payload.summary === "旧作废交付"))
  const reviewer = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(reviewer.role, "challenger")
  for (const body of [reviewer.prompt, ...(reviewer.continuation ? [reviewer.ledger.promptFull] : [])]) {
    assert.equal(typeof body, "string", "续派须同时校验冷恢复全文")
    const list = body.split("被审制品清单：")[1]?.split("## 本轮被审交付")[0]
    assert.ok(list, "实际复评派单须列当前被审制品")
    assert.match(list, /包 p1：NEW\.md/)
    assert.match(list, /包 p2：B\.md/)
    assert.doesNotMatch(list, /OLD\.md/, "原范围仍允许旧路径，但旧作废材料不是本轮被审制品")
    assert.match(body, /包「p1」：甲新有效交付（产出：NEW\.md）/)
    assert.match(body, /包「p2」：乙新有效交付（产出：B\.md）/)
    assert.doesNotMatch(body, /旧作废交付/)
  }
  assert.equal((await call(["review", "--task", name, "--key", reviewer.dispatchKey, "--recommendation", "accept", "--summary", "独立复核新材料组合"])).accepted, true)
})

test("合法移出包的登记后再移包，当前组合复评不携带已退出包的旧摘要", async () => {
  const root = await makeProject(), call = autoCaller(root), raw = caller(root), name = "removed-review-context"
  const load = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const packages = [
    { id: "p1", writable: ["A.md:code-review"], done: ["完成甲包"] },
    { id: "p2", writable: ["B.md:code-review"], done: ["完成乙包"] },
  ]
  const plan = (items) => raw(["plan", "--task", name, "--packages", JSON.stringify(items)])
  const choose = (card) => raw(["decide", "--task", name, "--decision-id", card.decisionId, "--choice", "1"])
  await openTask(root, name)
  assert.equal((await plan(packages)).ok, true)
  const owners = (await call(["dispatch-plan", "--task", name])).waves
  assert.equal(owners.length, 2)
  const oldIds = {}
  const entries = { p1: { file: "A.md", summary: "甲仍有效交付" }, p2: { file: "B.md", summary: "乙随后退出的交付" } }
  for (const w of owners) {
    const { file, summary } = entries[w.package]
    await writeFile(path.join(root, file), summary)
    const receipt = await call(["deliver", "--task", name, "--key", w.dispatchKey, "--outcome", "delivered", "--summary", summary, "--paths", file])
    assert.equal(receipt.accepted, true)
    oldIds[w.package] = receipt.reportId
  }
  const firstReview = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(firstReview.role, "challenger")
  assert.match(firstReview.prompt, /乙随后退出的交付/)
  assert.equal((await call(["review", "--task", name, "--key", firstReview.dispatchKey, "--recommendation", "accept", "--summary", "接受原两包组合"])).accepted, true)

  const refused = await plan([packages[0]])
  assert.equal(refused.code, "PLAN_REJECTED", "仍有有效材料时不能直接移包")
  assert.deepEqual((await load()).packages.map(p => p.id), ["p1", "p2"])
  const empty = await raw(["refresh-artifacts", "--task", name, "--package", "p2", "--paths-json", "[]", "--reason", "用户明确移出乙全部登记"])
  assert.equal(empty.kind, "artifact-refresh", JSON.stringify(empty).slice(0, 500))
  assert.equal((await choose(empty)).ok, true)
  assert.deepEqual((await load()).artifacts.items.map(i => i.path), ["A.md"])
  const removal = await plan([packages[0]])
  assert.equal(removal.kind, "package-edit", JSON.stringify(removal).slice(0, 500))
  assert.equal((await choose(removal)).ok, true)
  const current = await load()
  assert.deepEqual(current.packages.map(p => p.id), ["p1"])
  assert.deepEqual(current.artifacts.items.map(i => [i.package, i.path]), [["p1", "A.md"]])
  assert.ok(current.reports.some(r => r.reportId === oldIds.p2 && r.payload.summary === entries.p2.summary), "退出不抹去历史交付原文")
  assert.equal(await readFile(path.join(root, "B.md"), "utf8"), entries.p2.summary, "移出登记不删项目文件")
  const reviewer = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(reviewer.role, "challenger", "变更后的实际组合需新的独立评审")
  assert.notEqual(reviewer.dispatchKey, firstReview.dispatchKey)
  for (const body of [reviewer.prompt, ...(reviewer.continuation ? [reviewer.ledger.promptFull] : [])]) {
    assert.equal(typeof body, "string", "续派须同时校验冷恢复全文")
    const list = body.split("被审制品清单：")[1]?.split("## 本轮被审交付")[0]
    assert.ok(list)
    assert.match(list, /包 p1：A\.md/)
    assert.doesNotMatch(list, /包 p2|B\.md/)
    assert.match(body, /包「p1」：甲仍有效交付（产出：A\.md）/)
    assert.doesNotMatch(body, /乙随后退出的交付|用户明确移出乙全部登记/, "历史 Owner 或刷新摘要都不能混入新评审")
  }
  assert.equal((await call(["review", "--task", name, "--key", reviewer.dispatchKey, "--recommendation", "accept", "--summary", "独立复核现行甲包组合"])).accepted, true)
})
