import assert from "node:assert/strict"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import { digestBytes } from "../core/digest.mjs"
import { StoreError } from "../core/fs-atomic.mjs"
import { computeAlerts, projectBoard, renderBoardMarkdown } from "../runtime/board.mjs"
import { assertAcyclic, assertDependenciesSatisfied, computeTopologicalLevels, inspectDependencies } from "../runtime/dag.mjs"
import {
  acquireLease,
  assertChangedFilesWithinScope,
  assertNoWriteScopeConflict,
  assertUnitLeaseFree,
  assertValidWriteScope,
  markLeaseRetiredUnsafe,
  releaseLease,
  unlockRetiredLease,
} from "../runtime/leases.mjs"
import {
  affectedIds, deriveFinalExpert, finalBaseline, finalScope, hasAcceptedCurrentRisk, hasValidRegularReview, isReviewStale,
  latestNodeReview, reviewAuthorTokens, reviewChain, reviewHistoryFacts, reviewNodeState, unitProgress,
} from "../runtime/review-policy.mjs"
import { listTasks, mutateTask } from "../runtime/store.mjs"

test("dag：环路检测、L0/L1/L2 拓扑分层、依赖作废与 force 边界", () => {
  const acyclic = {
    a: { id: "a", status: "done", dependsOn: [] },
    b: { id: "b", status: "pending", dependsOn: ["a"] },
    c: { id: "c", status: "pending", dependsOn: ["a"] },
    d: { id: "d", status: "pending", dependsOn: ["b", "c"] },
    x: { id: "x", status: "cancelled", dependsOn: ["d"] },
  }
  assertAcyclic(acyclic)
  const topo = computeTopologicalLevels(acyclic)
  assert.deepEqual(topo.byLevel, { 0: ["a"], 1: ["b", "c"], 2: ["d"] })
  assert.equal(topo.levels.x, undefined)

  const cyclic = {
    a: { id: "a", status: "pending", dependsOn: ["b"] },
    b: { id: "b", status: "pending", dependsOn: ["c"] },
    c: { id: "c", status: "pending", dependsOn: ["a"] },
  }
  assert.throws(() => assertAcyclic(cyclic), (err) => err instanceof StoreError && err.code === "DAG_CYCLE_DETECTED")

  // force 必须附非空 reason，且不可绕过缺失依赖
  assert.throws(
    () => assertDependenciesSatisfied(acyclic, "d", { force: false }),
    (err) => err.code === "DEPENDENCIES_UNSATISFIED",
  )
  assert.throws(
    () => assertDependenciesSatisfied(acyclic, "d", { force: true, reason: "   " }),
    (err) => err.code === "FORCE_REASON_REQUIRED",
  )
  const forced = assertDependenciesSatisfied(acyclic, "d", { force: true, reason: "Mock 接口已稳定" })
  assert.equal(forced.bypassed, true)

  const withMissing = { a: { id: "a", status: "pending", dependsOn: ["ghost"] } }
  assert.throws(
    () => assertDependenciesSatisfied(withMissing, "a", { force: true, reason: "尝试强绕" }),
    (err) => err.code === "DEPENDENCY_MISSING",
  )

  const withCancelled = {
    old: { id: "old", status: "cancelled", dependsOn: [] },
    cur: { id: "cur", status: "pending", dependsOn: ["old"] },
  }
  const depCheck = inspectDependencies(withCancelled, "cur")
  assert.equal(depCheck.ready, false)
  assert.deepEqual(depCheck.cancelledDeps, ["old"])
})

test("leases：按租约自身状态互斥、物理大小写/软链交叠与 changedFiles 越界拦截", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-rt-lease-"))
  try {
    await fsp.mkdir(path.join(ws, "src/auth"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src/auth/token.mjs"), "export const t = 1\n")
    await fsp.mkdir(path.join(ws, "src/ui"), { recursive: true })
    await fsp.mkdir(path.join(ws, "outside"), { recursive: true })
    await fsp.symlink(path.join(ws, "outside"), path.join(ws, "src/sym"))

    await assert.rejects(() => assertValidWriteScope(ws, ["src/sym/"]), (e) => e.code === "ARTIFACT_PATH_ESCAPE")
    const validScope = await assertValidWriteScope(ws, ["src/auth/", "src/auth/"])
    assert.deepEqual(validScope, ["src/auth/"])

    // 即便 unit.status 已经是 done/reviewing，只要 writeLeases 仍是 active，必须继续互斥拦截
    const task = {
      units: { u1: { id: "u1", status: "reviewing", writeScope: ["src/auth/"] } },
      writeLeases: {},
    }
    acquireLease(task, { unitId: "u1", paths: ["src/auth/"], attemptId: "att-1" })
    assert.throws(() => assertUnitLeaseFree(task, "u1", "修改写界"), (e) => e.code === "LEASE_LOCKED")
    // 明确区分大小写语义：对于尚未创建的多级目录，不敏感模式下拦截，敏感模式下允许区分且不扩大授权
    await assert.rejects(
      () => assertNoWriteScopeConflict(ws, task, "u2", ["src/Auth/sub.mjs"], { caseInsensitiveOverride: true }),
      (e) => e.code === "WRITE_SCOPE_CONFLICT",
    )
    acquireLease(task, { unitId: "u-new", paths: ["future/Auth/"], attemptId: "att-new" })
    await assertNoWriteScopeConflict(ws, task, "u2", ["future/auth/sub.mjs"], { caseInsensitiveOverride: false })
    await assert.rejects(
      () => assertNoWriteScopeConflict(ws, task, "u2", ["future/auth/sub.mjs"], { caseInsensitiveOverride: true }),
      (e) => e.code === "WRITE_SCOPE_CONFLICT",
    )
    releaseLease(task, "u-new")
    await assert.rejects(
      () => assertChangedFilesWithinScope(ws, { id: "u1", writeScope: ["src/auth/"] }, ["src/Auth/token.mjs"], { caseInsensitiveOverride: false }),
      (e) => e.code === "WRITE_SCOPE_VIOLATION",
    )
    // 不交叠目录允许并行
    await assertNoWriteScopeConflict(ws, task, "u3", ["src/ui/"])

    markLeaseRetiredUnsafe(task, "u1", "stopped")
    await assert.rejects(
      () => assertNoWriteScopeConflict(ws, task, "u2", ["src/auth/"]),
      (e) => e.code === "WRITE_SCOPE_CONFLICT",
    )
    unlockRetiredLease(task, "u1")
    assertUnitLeaseFree(task, "u1", "修改写界")

    // changedFiles 校验（含字节摘要与删除标记）
    await assert.rejects(
      () => assertChangedFilesWithinScope(ws, { id: "u1", writeScope: ["src/auth/"] }, undefined),
      (e) => e.code === "INVALID_CHANGED_FILES",
    )
    await assert.rejects(
      () => assertChangedFilesWithinScope(ws, { id: "u1", writeScope: ["src/auth/"] }, ["src/ui/btn.mjs"]),
      (e) => e.code === "WRITE_SCOPE_VIOLATION",
    )
    await assert.rejects(
      () => assertChangedFilesWithinScope(ws, { id: "ro", writeScope: [] }, ["src/auth/token.mjs"]),
      (e) => e.code === "READONLY_WRITE_VIOLATION",
    )

    const checked = await assertChangedFilesWithinScope(ws, { id: "u1", writeScope: ["src/auth/"] }, [
      "src/auth/token.mjs",
      "src/auth/removed.mjs",
    ])
    assert.match(checked.fileDigests["src/auth/token.mjs"], /^sha256:[a-f0-9]{64}$/)
    assert.equal(checked.fileDigests["src/auth/removed.mjs"], "deleted")

    // 若已持租约目录被中途篡改为符号链接，assertNoWriteScopeConflict 不可吞错放行
    await fsp.rm(path.join(ws, "src/auth"), { recursive: true, force: true })
    await fsp.symlink(path.join(ws, "outside"), path.join(ws, "src/auth"))
    acquireLease(task, { unitId: "u1", paths: ["src/auth/"], attemptId: "att-bad" })
    await assert.rejects(
      () => assertNoWriteScopeConflict(ws, task, "u3", ["src/ui/"]),
      (e) => e.code === "WRITE_LEASE_IDENTITY_CORRUPT",
    )

    releaseLease(task, "u1")
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

function taskFixture() {
  return {
    units: {
      impl: { id: "impl", kind: "code", status: "reviewing", latestDeliveryId: "del-1", authorSessionIds: ["dsh:writer"] },
      check: { id: "check", kind: "review", status: "pending", dependsOn: ["impl"] },
      next: { id: "next", kind: "code", status: "pending", dependsOn: ["check"] },
      build: { id: "build", kind: "code", status: "pending", dependsOn: ["impl"] },
      expert: { id: "expert", kind: "review", status: "pending", dependsOn: ["check"] },
      doc: { id: "doc", kind: "review", status: "pending", dependsOn: [] },
    },
    deliveries: { "del-1": { unitId: "impl", deliveryId: "del-1", changedFiles: [], fileDigests: {} } },
    reviews: {}, attempts: {}, writeLeases: {},
    sessions: { "dsh:writer": { runner: "dsh-local", hostSessionId: "shared-short-id" } },
  }
}

function addReview(task, seq, overrides = {}, seatSpecs = [{}]) {
  const round = {
    reviewId: `rev-${seq}`, nodeId: "check", mode: "single", createdRevision: seq,
    targets: [{ unitId: "impl", deliveryId: "del-1" }], resolved: true,
    expectedSeats: seatSpecs.length, ...overrides,
  }
  round.seats = seatSpecs.map((spec, i) => {
    const seat = {
      seatId: `seat-${i + 1}`, attemptId: `att-${seq}-${i + 1}`, status: "completed",
      verdict: "approved", sessionKey: `test:review-${seq}-${i + 1}`, submittedRevision: seq + 1, ...spec,
    }
    task.attempts[seat.attemptId] = {
      attemptId: seat.attemptId, unitId: round.nodeId, role: ["expert", "final_expert"].includes(round.mode) ? "expert" : "reviewer",
      reviewId: round.reviewId, seatId: seat.seatId, sessionKey: seat.sessionKey, transportState: "settled",
      submittedDigest: "submitted",
    }
    return seat
  })
  task.reviews[round.reviewId] = round
  return round
}

test("DAG：执行依赖等结案，审查依赖等真实交付或已收口结论", () => {
  const task = taskFixture()
  const inspect = (id) => inspectDependencies(task.units, id, { task })
  assert.equal(inspect("build").ready, false)
  assert.equal(inspect("check").ready, true)
  assert.equal(inspect("doc").ready, true)
  task.deliveries["del-1"].unitId = "other"
  assert.equal(inspect("check").ready, false)
  const bypass = assertDependenciesSatisfied(task.units, "check", { task, force: true, reason: "仅跳过等待" })
  assert.equal(bypass.check.ready, false)
  assert.equal(task.deliveries["del-1"].unitId, "other")
  task.deliveries["del-1"].unitId = "impl"
  assert.equal(inspectDependencies(task.units, "check").ready, false)
  task.units.impl.status = "done"
  assert.equal(inspect("build").ready, true)

  task.units.check.status = "done" // 不能凭存量状态伪造结论。
  assert.equal(inspect("next").ready, false)
  assert.equal(inspect("expert").ready, false)
  const round = addReview(task, 1, {}, [{ verdict: "changes_requested" }, { status: "running" }])
  assert.equal(reviewNodeState(task, "check").verdict, "changes_requested")
  assert.equal(inspect("next").ready, false)
  round.seats[1].status = "failed"
  const att = task.attempts[round.seats[0].attemptId]
  att.launchPending = true
  assert.equal(inspect("expert").ready, false)
  att.launchPending = false
  att.transportState = "unknown" // 回执已收，失联不抹除已核验结论。
  assert.equal(reviewNodeState(task, "check").partial, true)
  assert.equal(inspect("next").ready, true)
  assert.equal(inspect("expert").ready, true)
  assert.equal(inspectDependencies(task.units, "next").ready, false)
  const newRound = addReview(task, 2, {}, [{ status: "failed" }, { verdict: null }])
  assert.equal(reviewNodeState(task, "check").status, "blocked")
  assert.equal(inspect("next").ready, false)
  newRound.seats[1].verdict = "approved"
  newRound.expectedSeats = 3
  assert.equal(inspect("next").ready, false)
  newRound.expectedSeats = 2
  newRound.stale = true
  assert.equal(reviewNodeState(task, "check").status, "done")
  const staleDependency = inspect("next")
  assert.equal(staleDependency.ready, false)
  assert.deepEqual(staleDependency.unsatisfied, [{ unitId: "check", status: "stale" }])
  assert.throws(() => assertDependenciesSatisfied(task.units, "expert", { task }),
    (error) => error.code === "DEPENDENCIES_UNSATISFIED" && /check\(stale\)/.test(error.message))
  assert.deepEqual(task.units.check.dependsOn, ["impl"])
})

test("外部直审：仅有真实冻结上游报告的空目标终审可就绪，不伪造 Owner 交付", () => {
  const task = taskFixture()
  task.units = { doc: task.units.doc, expert: { ...task.units.expert, dependsOn: ["doc"] } }
  task.deliveries = {}
  const doc = addReview(task, 1, { nodeId: "doc", targets: [], inputs: { contextFiles: ["design.md"], contextDigest: {} } })
  assert.equal(reviewNodeState(task, "doc").ready, true)
  const final = addReview(task, 3, { nodeId: "expert", mode: "final_expert", targets: [], inputs: {
    upstream: [{ nodeId: "doc", reviewId: doc.reviewId }],
  } })
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "approved")
  final.inputs.upstream[0].nodeId = "expert"
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "stale")
  assert.deepEqual(task.deliveries, {})
  assert.equal(reviewHistoryFacts(task, { ...doc, mode: "unknown" }).verifiedSeats.length, 0)
  assert.equal(reviewHistoryFacts(task, { ...doc, seats: "bad" }).ended, false)
})

test("审查依赖：上游失败不替换先前冻结的报告，成功换版或身份失效使后继过期", () => {
  const task = taskFixture()
  const upper = addReview(task, 1)
  const upperSeat = upper.seats[0]
  const lower = addReview(task, 2, { nodeId: "expert", mode: "expert", inputs: {
    upstream: [{ nodeId: "check", reviewId: upper.reviewId }],
    reportRefs: [{ reviewId: upper.reviewId, seatId: upperSeat.seatId, attemptId: upperSeat.attemptId, submittedRevision: upperSeat.submittedRevision }],
  } })
  assert.ok(reviewAuthorTokens(task, lower).has(upperSeat.sessionKey))
  assert.equal(isReviewStale(task, lower), false)
  addReview(task, 3, {}, [{ verdict: null, status: "failed" }])
  assert.equal(reviewNodeState(task, "check").ready, false)
  assert.equal(isReviewStale(task, lower), false)
  const replacement = addReview(task, 4)
  assert.equal(isReviewStale(task, lower), true)
  replacement.stale = true
  upper.inputs = { upstream: [{ nodeId: "expert", reviewId: lower.reviewId }] }
  assert.equal(isReviewStale(task, lower), true, "损坏的冻结引用环不能放行")
  delete upper.inputs
  upperSeat.sessionKey = "dsh:alias"
  task.attempts[upperSeat.attemptId].sessionKey = upperSeat.sessionKey
  task.sessions[upperSeat.sessionKey] = { runner: "dsh-acp", hostSessionId: "shared-short-id" }
  assert.equal(reviewHistoryFacts(task, upper).cleanApproved, false)
  assert.equal(isReviewStale(task, lower), true)
  task.sessions[upperSeat.sessionKey].runner = "agy"
  assert.equal(reviewHistoryFacts(task, upper).cleanApproved, true)
  assert.equal(isReviewStale(task, lower), false)
  task.attempts[upperSeat.attemptId].reviewId = "rev-foreign"
  assert.equal(reviewHistoryFacts(task, upper).verifiedSeats.length, 0)
  assert.equal(hasValidRegularReview(task, task.units.impl), false)
})

test("审查账本：创建修订优先，同修订按数字序；旧轮不补造 nodeId", () => {
  const task = taskFixture()
  const highest = addReview(task, 100, { createdRevision: 4 })
  const newer = addReview(task, 9, { createdRevision: 5 })
  const newest = addReview(task, 10, { createdRevision: 5 })
  task.reviews = { [newest.reviewId]: newest, [highest.reviewId]: highest, [newer.reviewId]: newer }
  assert.equal(latestNodeReview(task, "check"), newest)
  const legacy = { mode: "cross", targets: newest.targets, resolved: true,
    seats: [{ status: "completed", verdict: "approved", sessionKey: "test:legacy" }] }
  assert.equal(reviewHistoryFacts(task, legacy).cleanApproved, true)
  assert.equal(reviewHistoryFacts(task, { ...legacy, nodeId: "check" }).cleanApproved, false)
})

test("租约：扫描本节点所有席，待启动核验也拦截；被审包不被席位锁定", () => {
  const task = taskFixture()
  const round = addReview(task, 1, {}, [{}, {}])
  task.units.check.currentAttemptId = round.seats[0].attemptId
  const second = task.attempts[round.seats[1].attemptId]
  second.transportState = "rejected"
  second.launchPending = true
  assert.throws(() => assertUnitLeaseFree(task, "check"), (e) =>
    e.code === "ATTEMPT_ACTIVE" && e.details[0].attemptId === second.attemptId)
  assert.doesNotThrow(() => assertUnitLeaseFree(task, "impl"))
  second.unitId = "impl" // 伪造回指不能把被审执行包锁住。
  assert.doesNotThrow(() => assertUnitLeaseFree(task, "impl"))
  second.unitId = "check"
  second.launchPending = false
  assert.doesNotThrow(() => assertUnitLeaseFree(task, "check"))
  task.attempts.owner = { attemptId: "owner", unitId: "impl", role: "owner", transportState: "revoked", launchPending: true }
  assert.throws(() => assertUnitLeaseFree(task, "impl"), (e) => e.code === "ATTEMPT_ACTIVE")
})

test("分桶：每轮只计一次，延长从本链推导，专家干净批准单向截断普通桶", () => {
  const task = taskFixture()
  const reject = { verdict: "changes_requested" }
  const older = addReview(task, 1, { stale: true, mode: "cross" }, [reject, reject])
  older.decisions = [
    { unitId: "impl", bucket: "regular", choice: "extend" },
    { unitId: "impl", bucket: "regular", choice: "extend" },
    { unitId: "impl", bucket: "expert", choice: "extend" },
  ]
  addReview(task, 2, {}, [reject])
  addReview(task, 3, { mode: "expert" }, [reject])
  addReview(task, 4, { mode: "final_expert" }, [reject])
  addReview(task, 5, { mode: "expert", resolved: false }, [reject, { status: "running" }])
  const chain = (bucket) => reviewChain(task, "impl", bucket)
  assert.deepEqual(chain("regular"), { count: 2, latestReviewId: "rev-2", extension: 1, roundIds: ["rev-2", "rev-1"] })
  assert.deepEqual(chain("expert").roundIds, ["rev-4", "rev-3"])
  addReview(task, 6)
  assert.equal(chain("regular").extension, 0)
  assert.equal(chain("expert").count, 2)
  addReview(task, 7, {}, [reject])
  addReview(task, 8, { mode: "expert", stale: true })
  assert.equal(chain("regular").count, 0)
  assert.equal(chain("expert").count, 0)
})

test("增量终审：阶段范围、批准基线、接受风险和显式影响范围彼此分开", () => {
  const task = taskFixture()
  delete task.units.build
  task.units.impl.status = "done"
  task.units.notes = { id: "notes", status: "done", kind: "research", latestDeliveryId: "del-2", writeScope: ["notes.md"] }
  task.deliveries["del-2"] = { unitId: "notes", changedFiles: [], fileDigests: {} }
  assert.deepEqual(finalScope(task), { requiredIds: ["impl"], optionalResearchIds: ["notes"], waitingIds: ["next"], notReadyIds: [] })
  const baseline = addReview(task, 1, { nodeId: null, mode: "final_expert" })
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "approved")
  task.units.next.status = "reviewing"
  task.units.next.latestDeliveryId = "del-3"
  task.deliveries["del-3"] = { unitId: "next", changedFiles: [] }
  const targets = [...baseline.targets, { unitId: "next", deliveryId: "del-3" }]
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "stale")
  assert.deepEqual(finalBaseline(task, targets), { baselineReviewId: "rev-1", baselineUnitIds: ["impl"], focusUnitIds: ["next"] })
  const reject = addReview(task, 4, { targets, mode: "final_expert", inputs: {
    baselineUnitIds: ["impl"], focusUnitIds: ["next"],
  } }, [{ verdict: "changes_requested" }])
  const seat = reject.seats[0]
  assert.deepEqual(affectedIds(reject, seat), ["next"])
  assert.equal(reviewChain(task, "impl", "expert").count, 0)
  assert.equal(reviewChain(task, "next", "expert").count, 1)
  assert.deepEqual(affectedIds(reject, { affectedUnitIds: ["impl", "ghost"] }), ["impl"])
  assert.deepEqual(affectedIds(reject, { affectedUnitIds: ["ghost"] }), [])
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "changes_requested")
  reject.decisions = [{ unitId: "next", bucket: "expert", choice: "accept_risk", reason: "已确认范围" }]
  assert.deepEqual(finalBaseline(task, targets).focusUnitIds, [])
  assert.equal(reviewChain(task, "next", "expert").count, 1, "接受风险不清空历史打回")
  addReview(task, 6, { targets, mode: "final_expert", inputs: { baselineUnitIds: ["impl"], focusUnitIds: [] } })
  assert.equal(reviewChain(task, "next", "expert").count, 1, "仅作为上下文的风险项不被批准洗白")
  task.deliveries["del-4"] = { unitId: "next", changedFiles: [] }
  task.units.next.latestDeliveryId = "del-4"
  assert.deepEqual(finalBaseline(task, [targets[0], { unitId: "next", deliveryId: "del-4" }]).focusUnitIds, ["next"])
  task.deliveries["del-2"].changedFiles = ["notes.md"] // 删除也算写。
  task.deliveries["del-2"].fileDigests = { "notes.md": "deleted" }
  assert.deepEqual(finalScope(task).requiredIds, ["impl", "next", "notes"])
})

test("增量终审：较早创建但晚交的有效打回不能被并行批准遮盖", () => {
  const task = taskFixture()
  const rejection = addReview(task, 2, {}, [{ verdict: "changes_requested", submittedRevision: 8 }])
  const baseline = addReview(task, 4, { mode: "final_expert" })
  assert.deepEqual(finalBaseline(task, baseline.targets).focusUnitIds, ["impl"])
  addReview(task, 9)
  assert.deepEqual(finalBaseline(task, baseline.targets).baselineUnitIds, ["impl"])
  rejection.seats[0].submittedRevision = 10
  assert.deepEqual(finalBaseline(task, baseline.targets).focusUnitIds, ["impl"])
})

test("首次终审：普通桶接受风险不排除终审焦点，也不隐藏终审发现", async () => {
  const task = taskFixture()
  const regular = addReview(task, 1, {}, [{ verdict: "changes_requested" }])
  regular.decisions = [{ unitId: "impl", bucket: "regular", choice: "accept_risk", reason: "接受普通审查发现" }]
  const [target] = regular.targets
  assert.equal(hasAcceptedCurrentRisk(task, target, { bucket: "regular" }), true)
  assert.equal(hasAcceptedCurrentRisk(task, target), false)
  const inputs = finalBaseline(task, regular.targets)
  assert.deepEqual(inputs, { baselineReviewId: null, baselineUnitIds: [], focusUnitIds: ["impl"] })

  const final = addReview(task, 2, { mode: "final_expert", inputs }, [{ verdict: "changes_requested", severityCounts: { p0: 1 } }])
  assert.deepEqual(affectedIds(final, final.seats[0]), ["impl"])
  assert.equal(reviewChain(task, "impl", "expert").count, 1)
  const finding = (await computeAlerts(task)).find((a) => a.code === "open_critical_findings" && a.reviewId === final.reviewId)
  assert.equal(finding?.riskAccepted, false)
})

test("增量终审：同版本的新专家打回恢复焦点，旧轮接受风险不能代替新决定", () => {
  const task = taskFixture()
  const older = addReview(task, 1, { mode: "expert" }, [{ verdict: "changes_requested" }])
  const [target] = older.targets
  const decision = { unitId: "impl", bucket: "expert", choice: "accept_risk", reason: "接受本轮发现" }
  older.decisions = [decision]
  assert.equal(hasAcceptedCurrentRisk(task, target), true)
  const inputs = finalBaseline(task, older.targets)
  assert.deepEqual(inputs.focusUnitIds, [])

  const newer = addReview(task, 2, { mode: "final_expert", inputs }, [{ verdict: "changes_requested", affectedUnitIds: ["impl"] }])
  assert.deepEqual(reviewChain(task, "impl", "expert").roundIds, [newer.reviewId, older.reviewId])
  assert.equal(hasAcceptedCurrentRisk(task, target), false)
  assert.deepEqual(finalBaseline(task, newer.targets).focusUnitIds, ["impl"])
  newer.decisions = [decision]
  assert.equal(hasAcceptedCurrentRisk(task, target), true)
  addReview(task, 3, { mode: "expert" })
  assert.equal(hasAcceptedCurrentRisk(task, target), false, "干净批准已截断这一轮接受风险所属的打回链")
})

test("看板：零必审包时历史终审不误告警，活跃外部终审仍告警", async () => {
  const task = taskFixture()
  delete task.units.build
  const hasPendingAlert = async () => (await computeAlerts(task)).some((a) => a.code === "final_expert_pending")
  addReview(task, 1, { mode: "final_expert" }, [{ verdict: "changes_requested" }])
  assert.equal(await hasPendingAlert(), true)
  for (const unit of Object.values(task.units)) unit.status = "cancelled"
  assert.equal(await hasPendingAlert(), false)
  Object.assign(task.units.impl, { kind: "research", status: "done" })
  assert.deepEqual(finalScope(task).optionalResearchIds, ["impl"])
  assert.equal(await hasPendingAlert(), false)

  task.units.doc.status = "pending"
  Object.assign(task.units.expert, { status: "pending", dependsOn: ["doc"] })
  const doc = addReview(task, 2, { nodeId: "doc", targets: [] })
  addReview(task, 3, { nodeId: "expert", mode: "final_expert", targets: [], inputs: {
    upstream: [{ nodeId: "doc", reviewId: doc.reviewId }],
  } }, [{ verdict: "changes_requested" }])
  assert.equal(await hasPendingAlert(), true)
  task.units.expert.status = "cancelled"
  assert.equal(await hasPendingAlert(), false)
})

test("看板：运行进度与已交未核验、非干净批准和全席失败分别显示", async () => {
  const task = taskFixture()
  delete task.units.build
  const review = addReview(task, 1, { mode: "final_expert" }, [{}, {}])
  const [first, second] = review.seats
  const badges = async () => {
    const view = await projectBoard(task)
    return ["impl", "check"].map((id) => view.rows.find((row) => row.unitId === id).latestReviewSummary)
  }
  for (const severity of ["p0", "p1"]) {
    first.severityCounts = { [severity]: 1 }
    assert.equal(deriveFinalExpert(task).finalExpertStatus, "failed")
    assert.deepEqual(await badges(), ["rev-1(unverified)", "rev-1(final_expert; unverified:2/2)"])
  }
  first.severityCounts = {}
  second.status = "running"
  review.resolved = false
  assert.deepEqual(await badges(), ["rev-1(1/2)", "rev-1(final_expert; 1/2)"])

  second.status = "completed"
  review.resolved = true
  task.attempts[second.attemptId].launchPending = true
  assert.equal(reviewHistoryFacts(task, review).ended, false)
  assert.deepEqual(await badges(), ["rev-1(unverified)", "rev-1(final_expert; unverified:1/2)"])
  task.attempts[second.attemptId].launchPending = false
  assert.deepEqual(await badges(), ["rev-1(approved)", "rev-1(final_expert; approved; 2/2)"])

  first.status = second.status = "failed"
  assert.deepEqual(await badges(), ["rev-1(unverified:0/2)", "rev-1(final_expert; unverified:0/2)"])
})

test("看板与任务目录：按节点派生完成态，风险仅凭显式决策且永久显示", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-review-view-"))
  try {
    const fixture = taskFixture()
    delete fixture.units.build
    delete fixture.units.next
    delete fixture.units.expert
    fixture.units.impl.status = "done"
    const rejected = addReview(fixture, 3, {}, [{ verdict: "changes_requested", severityCounts: { p0: 1 }, reportPath: "report|test.md" }])
    addReview(fixture, 5, { nodeId: "doc", targets: [] })
    const view = await projectBoard(fixture)
    const node = view.rows.find((row) => row.unitId === "check")
    assert.deepEqual([node.level, node.status, node.verdict, node.reviewMode], ["L1", "done", "changes_requested", "single"])
    assert.equal(view.taskCompleted, true)
    assert.match(renderBoardMarkdown(view), /report\\\|test\.md/)
    assert.equal(view.alerts.find((alert) => alert.code === "open_critical_findings").riskAccepted, false)
    assert.equal(view.alerts.some((alert) => alert.code === "risk_accepted"), false)
    rejected.decisions = [{ unitId: "impl", bucket: "regular", choice: "accept_risk", reason: "保留已知限制" }]
    assert.equal((await projectBoard(fixture)).alerts.find((alert) => alert.code === "open_critical_findings").riskAccepted, true)
    addReview(fixture, 7)
    const repaired = await projectBoard(fixture)
    assert.equal(repaired.alerts.some((alert) => alert.code === "open_critical_findings"), false)
    assert.equal(repaired.alerts.find((alert) => alert.code === "risk_accepted").reason, "保留已知限制")
    await mutateTask(ws, "test", (task) => {
      Object.assign(task, fixture)
      return { result: null }
    }, { createIfMissing: true })
    const [listed] = await listTasks(ws)
    assert.equal(listed.unitCount, 3)
    assert.equal(listed.doneCount, 3)
    assert.equal(unitProgress({ units: { voided: { status: "cancelled" } } }).completed, false)
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("看板写审：按提交修订核对文件摘要，漂移只告警且无写回", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-review-dirty-"))
  try {
    const task = taskFixture()
    const digest = (text) => `sha256:${digestBytes(Buffer.from(text))}`
    const old = { submittedRevision: 5, fileDigests: { "report.md": digest("owner") } }
    Object.assign(task.deliveries["del-1"], old)
    const round = addReview(task, 7, { inputs: { writeScope: ["report.md"], contextDigest: { "input.md": digest("old") } } },
      [{ changedFiles: ["report.md"], fileDigests: { "report.md": digest("reviewer") }, reportPath: "report.md" }])
    const options = { projectRoot: ws, workspaceDirtyFiles: ["report.md"] }
    await fsp.writeFile(path.join(ws, "input.md"), "drifted")
    await fsp.writeFile(path.join(ws, "report.md"), "reviewer")
    const before = structuredClone(task)
    const alerts = await computeAlerts(task, options)
    assert.deepEqual(task, before)
    assert.equal(alerts.some((a) => a.code === "workspace_dirty"), false)
    assert.equal(alerts.find((a) => a.code === "doc_drifted").reviewId, round.reviewId)
    task.deliveries["del-1"].submittedRevision = 9
    assert.equal((await computeAlerts(task, options)).some((a) => a.code === "workspace_dirty"), true)
    await fsp.writeFile(path.join(ws, "report.md"), "owner")
    assert.equal((await computeAlerts(task, options)).some((a) => a.code === "workspace_dirty"), false)
    task.deliveries["del-1"].submittedRevision = 5
    await fsp.writeFile(path.join(ws, "report.md"), "reviewer")
    const seat = round.seats[0]
    seat.changedFiles = []
    assert.equal((await computeAlerts(task, options)).some((a) => a.code === "workspace_dirty"), true)
    seat.changedFiles = ["report.md"]
    task.attempts[seat.attemptId].identityInvalidated = true
    assert.equal((await computeAlerts(task, options)).some((a) => a.code === "workspace_dirty"), true)
    round.stale = true
    assert.equal((await computeAlerts(task, options)).find((a) => a.code === "upstream_stale").unitId, "check")
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})
