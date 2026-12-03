// v3 不变量与台账编码/消解测试（合并版，使用共享夹具）
// 覆盖：I1 路径安全、I2 名字寻址、I3 重建、I4 目录推导、I6 不信声称、I9 路由、I10 无半态
// 台账：E2E-01/02/05/09/10/15/16/19/20
import test from "node:test"
import assert from "assert/strict"
import { writeFile, rm, readFile, mkdir } from "node:fs/promises"
import path from "node:path"

import { tw } from "../runtime-v3/cli.mjs"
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
  assert.match(dup.fix, /换一个任务名|run/)
  const missing = await call(["run", "--task", "never-opened"])
  assert.equal(missing.ok, false)
  assert.equal(missing.code, "TASK_NOT_FOUND")
})

test("I4：门禁判定是任务目录的纯函数——两次加载推导一致，快照不变", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "pure-t")
  const d = await call(["dispatch-plan", "--task", "pure-t", "--writable", "R.md:code-review"])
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
  const first = (await call(["dispatch-plan", "--task", name, "--writable", "R.md:code-review"])).card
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
  await call(["route", "--task", name, "--route", "e2e", "--decision", "skip", "--basis", "无端到端路径"])
  const old = (await advance()).card
  assert.equal(old.kind, "human-gate")
  let task = await state()
  const issuedOld = task.journal.find((e) => e.type === "decision-issued" && e.detail.decisionId === old.decisionId)
  const expectedSkip = reviewChainFingerprint({ reports: task.reports, journal: task.journal, core: false })
  assert.equal(issuedOld.detail.fingerprints.expertRequired, false)
  assert.equal(issuedOld.detail.fingerprints.reviewFingerprint, expectedSkip)
  // 历史卡不含 expertRequired；在当前有效要求仍等于策略时按旧格式兼容。
  delete issuedOld.detail.fingerprints.expertRequired
  const journalFile = path.join(task.root, "journal.jsonl")
  await writeFile(journalFile, task.journal.map((e) => JSON.stringify(e)).join("\n") + "\n")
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
  assert.equal(hasExpertBlocker(switched), true, "已授权要求后 gate 回退与波次都需要 Expert")
  const stale = await run()
  assert.ok((stale.staleDecisions ?? []).some((c) => c.decisionId === old.decisionId) || stale.stale && stale.decisionId === old.decisionId, "run 立即标旧卡失效")
  assert.equal((await choose(old)).code, "DECISION_STALE", "旧人工门不能批准")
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
  const fresh = next.card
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
  const renewed = (await advance()).card
  assert.equal(renewed.kind, "human-gate")
  assert.notEqual(renewed.decisionId, fresh.decisionId)
  assert.equal((await choose(renewed)).ok, true)
  assert.equal((await advance()).stop, "completed")
})

test("历史未受保护任务拒绝 Expert 覆盖（含磁盘拟议值与人工门 amend），按旧策略执行", async (t) => {
  const root = await makeProject()
  t.after(() => rm(root, { recursive: true, force: true }))
  const name = "legacy-expert"
  const call = caller(root)
  await openTask(root, name)
  // 存量分包任务已经有计划但未采用意图保护；不引入首派范围登记产生的新确认。
  assert.equal((await call(["plan", "--task", name, "--packages", JSON.stringify([{ id: "check", writable: ["R.md:code-review"], done: ["报告"], dependsOn: [] }])])).ok, true)
  const { asLegacyTask } = await import("./support/v3-fixtures.mjs")
  await asLegacyTask(root, name)
  const state = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const task = await state()
  const intentFile = path.join(task.root, "intent.json")
  const journalFile = path.join(task.root, "journal.jsonl")
  const intent = JSON.parse(await readFile(intentFile, "utf8"))
  await writeFile(intentFile, JSON.stringify({ ...intent, expertReview: { default: "skip" } }))
  const before = await readFile(journalFile, "utf8")
  assert.equal(authorizedExpertReview(await state()), null)
  assert.equal((await call(["intent", "--task", name, "--expert-review", "skip"])).code, "USAGE")
  assert.equal(await readFile(journalFile, "utf8"), before)
  const advance = () => call(["dispatch-plan", "--task", name])
  const dispatched = await advance()
  assert.equal(dispatched.stop, null, JSON.stringify(dispatched))
  const owner = dispatched.waves[0]
  await writeFile(path.join(root, "R.md"), "报告")
  await call(["deliver", "--task", name, "--key", owner.dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", "R.md"])
  const challenger = (await advance()).waves[0]
  await call(["review", "--task", name, "--key", challenger.dispatchKey, "--recommendation", "accept", "--summary", "接受"])
  const expert = (await advance()).waves[0]
  assert.equal(expert.role, "expert", "磁盘上的未保护跳过设置无效")
  await call(["review", "--task", name, "--key", expert.dispatchKey, "--recommendation", "accept", "--summary", "接受", "--verdict", JSON.stringify({ outcome: "accept", rationale: "r", recommendedAction: "a", confidence: "high" })])
  await call(["route", "--task", name, "--route", "e2e", "--decision", "skip", "--basis", "无跨系统路径"])
  const gate = (await advance()).card
  const prior = await readFile(journalFile, "utf8")
  const refused = await call(["decide", "--task", name, "--decision-id", gate.decisionId, "--choice", "2", "--user-direction", JSON.stringify({ quote: "跳过裁决", fields: { "intent.expertReview.default": "skip" }, amend: { expertReview: "skip" } })])
  assert.equal(refused.code, "USAGE")
  assert.equal(await readFile(journalFile, "utf8"), prior, "失败 amend 不消费人工门")
})

test("I1：deliver 路径逃逸与绝对路径拒绝", async () => {
  const root = await makeProject()
  await initTask({ semanticsVersion: null, intakeVersion: null, projectRoot: root, name: "esc-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
  const task = await seedDispatch(root, "esc-t", { key: "k1", kind: "produce", role: "owner", round: 1, writable: [{ path: "OK.md", artifactKind: "code-review" }] })
  await assert.rejects(registerDelivery({ projectRoot: root, task, dispatchKey: "k1", payload: { outcome: "delivered", summary: "s", paths: ["../outside.md"] } }), (e) => e.code === "INTAKE_REJECTED" && /路径不合法/.test(e.message))
  await assert.rejects(registerDelivery({ projectRoot: root, task, dispatchKey: "k1", payload: { outcome: "delivered", summary: "s", paths: ["/etc/passwd"] } }), (e) => e.code === "INTAKE_REJECTED")
})

test("I6 契约：deliver 不接受自评 recommendation（作者不自审）", async () => {
  const root = await makeProject()
  await initTask({ semanticsVersion: null, intakeVersion: null, projectRoot: root, name: "norec-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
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
  const d = await call(["dispatch-plan", "--task", "rebuild-t", "--writable", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "内容 v1", "utf8")
  await call(["deliver", "--task", "rebuild-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const task = await loadTask(root, "rebuild-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  await rm(path.join(task.root, "artifacts.json"))
  const rebuilt = await loadTask(root, "rebuild-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(rebuilt.artifacts.items.length, 1)
  assert.equal(rebuilt.artifacts.items[0].path, "R.md")
})

// ── 返工终版 §二·E：损坏账本重建等价（三源拼接，重建不得改变门禁事实） ──────────────

test("E 等价矩阵：多轮 ver 同 path / 跨 key 重交 / 同 digest 重交——重建与损坏前登记逐字段等价；kind 目录继承；degraded 可测", async () => {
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
  assert.ok(after.artifactsRebuilt, "损坏降级重建路径")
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
  const d = await call(["dispatch-plan", "--task", "emptymap-t", "--writable", "R.md:code-review"])
  const task = await loadTask(root, "emptymap-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  // 合法空账本（mappings 空对象）是正常态：登记成功、无 registryRebuilt 假成功/误报
  await writeFile(path.join(task.root, "agents.json"), JSON.stringify({ mappings: {} }), "utf8")
  const mapped = await call(["agent-map", "--task", "emptymap-t", "--key", d.waves[0].dispatchKey, "--agent", "child-x1"])
  assert.equal(mapped.ok, true)
  assert.equal(mapped.registryRebuilt, undefined, "合法空账本不是损坏重建")
  // runtime 投影：owner 波在途 + 登记事实 → run 的 wait-inflight 卡带 registered=true + mappedAgentId
  const runCard = await call(["run", "--task", "emptymap-t"])
  assert.equal(runCard.transition, "wait-inflight")
  const entry = runCard.inflight.find((it) => it.key === d.waves[0].dispatchKey)
  assert.equal(entry.registered, true)
  assert.equal(entry.mappedAgentId, "child-x1")
})

test("I9：E2E 路由门——未判定阻塞带恢复边；skip 必须给依据", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "route-t")
  const g1 = await call(["gate", "--task", "route-t"])
  assert.ok(g1.blockers.some((b) => b.route === "e2e"))
  const bad = await call(["route", "--task", "route-t", "--route", "e2e", "--decision", "skip"])
  assert.equal(bad.ok, false)
  await call(["route", "--task", "route-t", "--route", "e2e", "--decision", "skip", "--basis", "纯静态改动"])
  const g2 = await call(["gate", "--task", "route-t"])
  assert.ok(!g2.blockers.some((b) => b.route === "e2e"))
})

test("E2E-01：人工门签发后 journal 零状态事件（静止）", async () => {
  const root = await makeProject()
  const { call, task } = await seedConvergedStage(root, "still-t")
  const plan = await call(["dispatch-plan", "--task", "still-t"])
  assert.equal(plan.stop, "awaiting-user", JSON.stringify(plan))
  assert.ok(plan.card.decisionId, "决定卡由 dispatch-plan 推进时首签")
  const card = await call(["run", "--task", "still-t"])
  assert.equal(card.status, "awaiting-user", JSON.stringify(card))
  const jf = path.join(task.root, "journal.jsonl")
  const before = (await readFile(jf, "utf8")).trim().split("\n")
  await caller(root)(["intent", "--task", "still-t", "--add-constraint", "静止期补充"])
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
  const d = await call(["dispatch-plan", "--task", "con-t", "--writable", "R.md:code-review"])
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
  await initTask({ semanticsVersion: null, intakeVersion: null, projectRoot: root, name: "half-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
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
  assert.ok(plan.card.decisionId)
  const card = await call(["run", "--task", "hgw-t"])
  assert.equal(card.status, "awaiting-user")
  const rework = await call(["decide", "--task", "hgw-t", "--choice", "2", "--note", "请按 Expert 保留意见修订"])
  assert.equal(rework.choice, "rework")
  const next = await call(["dispatch-plan", "--task", "hgw-t", "--writable", "R.md:code-review"])
  assert.equal(next.stop, null)
  assert.ok(next.waves.length > 0)
  assert.equal(next.waves[0].kind, "respond")
  assert.match(next.waves[0].prompt, /用户决定：返工/)
  assert.match(next.waves[0].prompt, /请按 Expert 保留意见修订/)
})

test("I8：tw restore 从最后注册快照恢复被污染制品", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "restore-t")
  const d = await call(["dispatch-plan", "--task", "restore-t", "--writable", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "正确内容", "utf8")
  await call(["deliver", "--task", "restore-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  await writeFile(path.join(root, "R.md"), "被篡改", "utf8")
  const r = await call(["restore", "--task", "restore-t", "--path", "R.md"])
  assert.equal(r.ok, true)
  assert.equal(r.restored, "R.md")
  assert.equal(await readFile(path.join(root, "R.md"), "utf8"), "正确内容")
  const miss = await call(["restore", "--task", "restore-t", "--path", "OTHER.md"])
  assert.equal(miss.ok, false)
  assert.equal(miss.code, "RESTORE_BASELINE_UNAVAILABLE")
  assert.match(miss.fix, /--list/, "未知路径拒绝并给历史查询指引")
})

// ── §8 修订 v3（Expert 裁决返工）：run 零写 / 锁内自愈 / 损坏账本无死门 ──────────────

test("run/gate 零写：artifacts.json 损坏时只读重建呈现、文件字节不动；dispatch 推进锁内自愈写回（I3 + run 只读承诺）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "ro-t")
  const d = await call(["dispatch-plan", "--task", "ro-t", "--writable", "R.md:code-review"])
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
  // dispatch 通道（锁内写者）推进时自愈固化
  const plan = await call(["dispatch-plan", "--task", "ro-t"])
  assert.equal(plan.stop, null)
  const fixed = JSON.parse(await readFile(af, "utf8"))
  assert.equal(fixed.items.length, 1, "锁内自愈写回（repair）")
  assert.equal(fixed.items[0].path, "R.md")
})

test("agent-map 遇损坏账本拒绝静默重建：返回 AGENTS_STATE_CORRUPT 与修复指引，人工恢复后登记可用", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "mapfix-t")
  const d = await call(["dispatch-plan", "--task", "mapfix-t", "--writable", "R.md:code-review"])
  const task = await loadTask(root, "mapfix-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  await writeFile(path.join(task.root, "agents.json"), "{corrupt", "utf8")
  // 新契约：损坏账本不得猜测重建（防伪造映射），同步拒绝并给恢复指引
  const r = await call(["agent-map", "--task", "mapfix-t", "--key", d.waves[0].dispatchKey, "--agent", "child-x"])
  assert.equal(r.ok, false)
  assert.equal(r.code, "AGENTS_STATE_CORRUPT")
  assert.match(r.message ?? r.fix ?? "", /agents\.json|恢复|核对/)
  // 人工恢复为合法空账本后：登记照常，投影恢复
  await writeFile(path.join(task.root, "agents.json"), JSON.stringify({ mappings: {} }), "utf8")
  const r2 = await call(["agent-map", "--task", "mapfix-t", "--key", d.waves[0].dispatchKey, "--agent", "child-x"])
  assert.equal(r2.ok, true)
  const plan = await call(["dispatch-plan", "--task", "mapfix-t"])
  assert.equal(plan.stop, "wait-inflight")
  assert.equal(plan.inflight[0].registered, true)
  assert.equal(plan.inflight[0].mappedAgentId, "child-x")
})

test("dispatch-plan 遇损坏 agents.json 降级推进：不抛错、warnings 在场（I5：推进通道不得死门）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "planc-t")
  const task = await loadTask(root, "planc-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  await writeFile(path.join(task.root, "agents.json"), "{corrupt", "utf8")
  const plan = await call(["dispatch-plan", "--task", "planc-t", "--writable", "R.md:code-review"])
  assert.equal(plan.stop, "blocked", "账本损坏时推进 fail-closed（不猜映射），给修复指引")
  assert.ok(plan.card?.blockers?.some((b) => /agents\.json|账本/.test(b.requirement ?? b.message ?? "")), "损坏指引在场")
})

test("retire 遇损坏账本不挡死：作废成功并重建账本（retire 是兜底恢复工具）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "retc-t")
  const d = await call(["dispatch-plan", "--task", "retc-t", "--writable", "R.md:code-review"])
  const task = await loadTask(root, "retc-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  await writeFile(path.join(task.root, "agents.json"), "{corrupt", "utf8")
  const r = await call(["retire", "--task", "retc-t", "--wave", d.waves[0].waveId, "--reason", "作废场景"])
  assert.equal(r.ok, true, "损坏账本不挡 retire（兜底恢复工具）")
  assert.ok(r.writerSafety?.required, "新契约：作废回执带旧写者停写安全提示（映射状态未知）")
  // 新契约：retire 不猜测重建损坏账本（保留原字节），由人工核对后恢复
  assert.equal(await readFile(path.join(task.root, "agents.json"), "utf8"), "{corrupt", "不猜写损坏账本")
})

test("E2E-07 v3：respond 派单注入返工原因（意见随派单到达 Owner）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "rework-ctx")
  const d1 = await call(["dispatch-plan", "--task", "rework-ctx", "--writable", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "v1", "utf8")
  await call(["deliver", "--task", "rework-ctx", "--key", d1.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const d2 = await call(["dispatch-plan", "--task", "rework-ctx"])
  await call(["review", "--task", "rework-ctx", "--key", d2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "覆盖不足", "--findings", '[{"severity":"risk","statement":"并发场景未分析","disposition":"must-fix","scope":{"kind":"all-covered"}}]'])
  // 夹具为非核心场景：challenger rework 直接派 respond（findings 意见随派单到达 Owner）
  const d3 = await call(["dispatch-plan", "--task", "rework-ctx", "--writable", "R.md:code-review"])
  assert.equal(d3.stop, null, JSON.stringify(d3).slice(0, 200))
  assert.match(d3.waves[0].prompt, /本轮返工\/回应原因/)
  assert.match(d3.waves[0].prompt, /并发场景未分析/)
  assert.match(d3.waves[0].prompt, /Challenger 意见（rework）/)
})

test("E2E-07b v3：单包 review 与 verdict 派单内嵌被审制品清单、Owner 交付摘要与 Challenger 评审结论", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "verdict-ctx")
  const d1 = await call(["dispatch-plan", "--task", "verdict-ctx", "--writable", "R.md:code-review"])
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

test("E2E-07c v3：NLART 过滤已 retire 作废波次的产物，且 reviewVerdictContext 非 accept 空 findings 不输出已接受文案", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "verdict-edge")
  // 旧协议允许重拆移除已有交付包；新语义的安全归属拒绝在意图合同专项另有覆盖。
  await asLegacySemantics(root, "verdict-edge")
  await call(["plan", "--task", "verdict-edge", "--packages", JSON.stringify([
    { id: "p1", writable: ["OLD.md:code-review", "NEW.md:code-review"], done: ["完成审查"] },
    { id: "p2", writable: ["P2.md:code-review"], done: ["完成审查"] }
  ])])
  const d1 = await call(["dispatch-plan", "--task", "verdict-edge"])
  const p1Wave = d1.waves.find((w) => w.package === "p1")
  const p2Wave = d1.waves.find((w) => w.package === "p2")
  await call(["agent-map", "--task", "verdict-edge", "--key", p1Wave.dispatchKey, "--agent", "child-p1-old"])
  await call(["agent-map", "--task", "verdict-edge", "--key", p2Wave.dispatchKey, "--agent", "child-p2-old"])
  await writeFile(path.join(root, "OLD.md"), "old", "utf8")
  await call(["deliver", "--task", "verdict-edge", "--key", p1Wave.dispatchKey, "--outcome", "delivered", "--summary", "旧作废交付", "--paths", "OLD.md"])
  // p2 尚未交付，此时 wv1 未结波，合法执行 retire 作废 wv1（含 p1 的 OLD.md 交付）
  const r = await call(["retire", "--task", "verdict-edge", "--wave", p1Wave.waveId, "--reason", "更换产出路径"])
  assert.equal(r.ok, true)
  const blk = await call(["dispatch-plan", "--task", "verdict-edge", "--json"])
  assert.equal(blk.stop, "blocked")
  assert.equal((await call(["release-writer", "--task", "verdict-edge", "--key", p1Wave.dispatchKey, "--method", "核实已停止", "--quote", "已停", "--reason", "放行"])).ok, true)
  assert.equal((await call(["release-writer", "--task", "verdict-edge", "--key", p2Wave.dispatchKey, "--method", "核实已停止", "--quote", "已停", "--reason", "放行"])).ok, true)

  const d2 = await call(["dispatch-plan", "--task", "verdict-edge"])
  await writeFile(path.join(root, "NEW.md"), "new", "utf8")
  await writeFile(path.join(root, "P2.md"), "p2", "utf8")
  const p1New = d2.waves.find((w) => w.package === "p1")
  const p2New = d2.waves.find((w) => w.package === "p2")
  await call(["deliver", "--task", "verdict-edge", "--key", p1New.dispatchKey, "--outcome", "delivered", "--summary", "新有效交付", "--paths", "NEW.md"])
  await call(["deliver", "--task", "verdict-edge", "--key", p2New.dispatchKey, "--outcome", "delivered", "--summary", "包2有效交付", "--paths", "P2.md"])

  const d3 = await call(["dispatch-plan", "--task", "verdict-edge"])
  assert.equal(d3.waves[0].role, "challenger")
  assert.match(d3.waves[0].prompt, /NEW\.md/)
  assert.doesNotMatch(d3.waves[0].prompt.split("被审制品清单：")[1].split("## 本轮被审")[0], /OLD\.md/, "已 retire 波次的产物不得出现在被审制品清单（仍可作为计划范围）")
  assert.doesNotMatch(d3.waves[0].prompt, /旧作废交付/)

  // 验证 Challenger 给出 rework（无 findings）后，re-plan 移除 p2 包时，后续评审不再显示已移除包 p2 的旧摘要
  await call(["review", "--task", "verdict-edge", "--key", d3.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需缩减为单包 p1", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需缩减为单包 p1\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const replan = await call(["plan", "--task", "verdict-edge", "--packages", JSON.stringify([
    { id: "p1", writable: ["NEW.md:code-review"], done: ["完成审查"] }
  ])])
  assert.equal(replan.ok, true, JSON.stringify(replan).slice(0, 200))
  const d4 = await call(["dispatch-plan", "--task", "verdict-edge"])
  await call(["deliver", "--task", "verdict-edge", "--key", d4.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "包1重拆后交付", "--paths", "NEW.md"])
  const d5 = await call(["dispatch-plan", "--task", "verdict-edge"])
  assert.equal(d5.waves[0].role, "challenger")
  assert.match(d5.waves[0].prompt, /包1重拆后交付/)
  assert.doesNotMatch(d5.waves[0].prompt, /包2有效交付/, "re-plan 已移除的包摘要不得残留在新评审上下文中")
})
