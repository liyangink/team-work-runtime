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
  affectedIds, countInFlightReviews, deriveFinalExpert, finalBaseline, finalScope, hasAcceptedCurrentRisk, hasValidRegularReview, isReviewStale,
  resolveUnitReviewGate,
  latestNodeReview, REVIEW_BUCKET_LIMITS, reviewAuthorTokens, reviewChain, reviewHistoryFacts, reviewLoopSignals, reviewNodeState,
  reviewReportSourceSeats, unitProgress,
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

test("报告替换以当前裁决轮为根：保护自身引用但不忽略真实换轮及证据漂移", () => {
  const task = taskFixture()
  delete task.units.build
  const reportPath = "docs/review.md"
  const reportDigest = "sha256:fixture-original"
  const source = addReview(task, 1, {}, [{ reportPath, reportDigest }])
  const [seat] = source.seats
  const ref = { reviewId: source.reviewId, seatId: seat.seatId, attemptId: seat.attemptId,
    reportPath, reportDigest, submittedRevision: seat.submittedRevision }
  const adjudication = addReview(task, 4, { mode: "expert", inputs: { reportRefs: [ref] } })
  assert.equal(isReviewStale(task, adjudication), false)
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "approved")
  assert.deepEqual(reviewReportSourceSeats(task, source), [], "派发下一轮时旧普通来源已被裁决轮替换")

  for (const perturb of [
    (t) => { t.attempts[seat.attemptId].identityInvalidated = true },
    (t) => { t.reviews[source.reviewId].seats[0].reportDigest = "sha256:fixture-drift" },
    (t) => { t.reviews[source.reviewId].inputs = { upstream: [{ nodeId: "check", reviewId: adjudication.reviewId }] } },
    (t) => { t.reviews[adjudication.reviewId].seats[0].sessionKey = seat.sessionKey; t.attempts[adjudication.seats[0].attemptId].sessionKey = seat.sessionKey },
  ]) {
    const changed = structuredClone(task)
    perturb(changed)
    assert.equal(deriveFinalExpert(changed).finalExpertStatus, "none", perturb.toString())
  }

  const failed = addReview(task, 6, {}, [{ status: "failed" }])
  task.attempts[failed.seats[0].attemptId].transportState = "rejected"
  assert.equal(isReviewStale(task, adjudication), false)
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "approved")
  for (const specs of [[{}], [{}, { status: "failed" }]]) {
    const changed = structuredClone(task)
    const replacement = addReview(changed, 8, {}, specs)
    assert.equal(reviewHistoryFacts(changed, replacement).partial, specs.length === 2)
    assert.equal(isReviewStale(changed, changed.reviews[adjudication.reviewId]), true)
    assert.equal(deriveFinalExpert(changed).finalExpertStatus, "none")
    assert.equal(reviewReportSourceSeats(changed, replacement).length, 1)
  }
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

test("分桶：每轮只计一次，历史加轮无效，专家干净批准单向截断普通桶", () => {
  const task = taskFixture()
  const reject = { verdict: "changes_requested", severityCounts: { p0: 0, p1: 2 } }
  const older = addReview(task, 1, { stale: true, mode: "cross" }, [reject, reject, { ...reject, invalidatedReason: "已撤权" }])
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
  assert.deepEqual(REVIEW_BUCKET_LIMITS, { regular: 2, expert: 2 })
  assert.deepEqual(chain("regular"), { count: 2, latestReviewId: "rev-2", roundIds: ["rev-2", "rev-1"],
    trend: ["rev-1(0P0/4P1，按席位/轮次口径)", "rev-2(0P0/2P1)"] })
  assert.deepEqual(chain("expert").roundIds, ["rev-4", "rev-3"])
  addReview(task, 6)
  assert.deepEqual(chain("regular").trend, [])
  assert.equal(chain("expert").count, 2)
  addReview(task, 7, {}, [reject])
  addReview(task, 9, { mode: "expert", stale: true })
  assert.equal(chain("regular").count, 0)
  assert.equal(chain("expert").count, 0)
})

test("兜圈信号：只统计同包相邻交付，热点最多三个，非法或未来创建时间不显示", () => {
  const task = taskFixture()
  task.createdAt = "2025-01-01T00:00:00.000Z"
  const now = Date.parse(task.createdAt) + 42 * 60_000
  task.deliveries = {
    "del-10": { unitId: "impl", changedFiles: ["a", "b", "c", "d", "split"] },
    "del-3": { unitId: "build", changedFiles: ["foreign", "split"] },
    "del-2": { unitId: "impl", changedFiles: ["a", "b", "c", "d"] },
    "del-1": { unitId: "impl", changedFiles: ["a", "split", "split", "foreign"] },
  }
  assert.deepEqual(reviewLoopSignals(task, "impl", now), { hotFiles: ["a", "b", "c"], elapsedMinutes: 42 })
  assert.deepEqual(reviewLoopSignals(task, "build", now), { hotFiles: [], elapsedMinutes: 42 })
  assert.equal(reviewLoopSignals(task, "impl", Date.parse(task.createdAt) - 1).elapsedMinutes, null)
  task.createdAt = "无效时间"
  delete task.deliveries["del-2"]
  task.deliveries["del-10"].changedFiles = ["isolated"]
  assert.deepEqual(reviewLoopSignals(task, "impl", now), { hotFiles: [], elapsedMinutes: null })
})

test("审查门禁逐包唯一：真实预占、正式在途与打回结算分开计量", async () => {
  for (const ordinaryCount of [0, 1, 2]) {
    const task = taskFixture()
    delete task.units.build
    task.units.impl.status = "done"
    const rejected = { verdict: "changes_requested", severityCounts: { p1: 1 } }
    for (let i = 1; i <= ordinaryCount; i++) addReview(task, i, {}, [rejected])
    const pending = (seq) => {
      const round = addReview(task, seq, { nodeId: "expert", mode: "expert", resolved: false }, [{ status: "running" }])
      const att = task.attempts[round.seats[0].attemptId]
      Object.assign(att, { launchPending: true, transportState: "prepared" })
      return { round, att }
    }
    const assertWaiting = async (count, inFlight) => {
      const gate = resolveUnitReviewGate(task, "impl")
      assert.deepEqual([gate.kind, gate.expertChain.count, gate.expertInFlight, gate.regularChain.count],
        ["wait", count, inFlight, ordinaryCount])
      const alerts = (await computeAlerts(task)).filter((a) => ["review_limit", "rework_high", "open_critical_findings", "final_expert_pending"].includes(a.code))
      assert.ok(alerts.length >= 2)
      if (!count) assert.match(alerts.find((a) => a.code === "review_limit").message,
        new RegExp(`专家审查已在途 ${inFlight} 轮.*普通桶已打回 ${ordinaryCount}/2 轮`))
      for (const alert of alerts) {
        assert.match(alert.message, /等待在途审查收口/)
        assert.doesNotMatch(alert.message, /先修根因|action:"decide"|可升级 expert|定向修复后复验/)
      }
    }
    const first = pending(4)
    assert.equal(countInFlightReviews(task, "impl", "expert"), 1)
    if (ordinaryCount === 2) await assertWaiting(0, 1)
    const last = pending(6)
    await assertWaiting(0, 2)
    Object.assign(first.att, { launchPending: false, transportState: "settled" })
    Object.assign(first.round.seats[0], rejected, { status: "completed" })
    first.round.resolved = true
    await assertWaiting(1, 1)
    Object.assign(last.att, { launchPending: false, transportState: "running" })
    await assertWaiting(1, 1)
    last.att.role = "reviewer"
    assert.equal(countInFlightReviews(task, "impl", "expert"), 0, "错误角色不是有效预占")
    assert.equal(resolveUnitReviewGate(task, "impl").kind, "expert_last_chance")
    last.att.role = "expert"
    Object.assign(last.round.seats[0], rejected, { status: "completed" })
    last.round.resolved = true
    last.att.transportState = "settled"
    assert.equal(resolveUnitReviewGate(task, "impl").kind, "expert_hard_stopped")
    last.round.seats[0].verdict = "approved"
    last.round.seats[0].severityCounts = {}
    assert.equal(resolveUnitReviewGate(task, "impl").kind, "none")
  }
})

test("增量终审：阶段范围、批准基线、接受风险和显式影响范围彼此分开", () => {
  const task = taskFixture()
  delete task.units.build
  task.units.impl.status = "done"
  task.units.notes = { id: "notes", status: "done", kind: "research", latestDeliveryId: "del-2", writeScope: ["notes.md"] }
  task.deliveries["del-2"] = { unitId: "notes", changedFiles: [], fileDigests: {} }
  assert.deepEqual(finalScope(task), {
    requiredIds: ["impl"],
    optionalIds: ["notes"],
    optionalResearchIds: ["notes"],
    optionalDesignIds: [],
    waitingIds: ["next"],
    notReadyIds: [],
  })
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
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "stale")
  task.deliveries["del-4"] = { unitId: "next", changedFiles: [] }
  task.units.next.latestDeliveryId = "del-4"
  assert.deepEqual(finalBaseline(task, [targets[0], { unitId: "next", deliveryId: "del-4" }]).focusUnitIds, ["next"])
  task.deliveries["del-2"].changedFiles = ["notes.md"] // 删除也算写。
  task.deliveries["del-2"].fileDigests = { "notes.md": "deleted" }
  assert.deepEqual(finalScope(task).requiredIds, ["impl", "next", "notes"])
})

test("增量终审：较早创建但晚交的有效打回不能被并行批准遮盖", () => {
  const task = taskFixture()
  delete task.units.build
  Object.assign(task.units.next, { status: "reviewing", latestDeliveryId: "del-3", dependsOn: [] })
  task.deliveries["del-3"] = { unitId: "next", submittedRevision: 3 }
  const nextTarget = { unitId: "next", deliveryId: "del-3" }
  const implTarget = { unitId: "impl", deliveryId: "del-1" }
  const rejection = addReview(task, 2, {}, [{ verdict: "changes_requested", submittedRevision: 8 }])
  const targets = [implTarget, nextTarget]
  const baseline = addReview(task, 4, { mode: "final_expert", targets, inputs: { baselineUnitIds: [], focusUnitIds: ["impl"] } })
  assert.deepEqual(finalBaseline(task, targets).focusUnitIds, ["impl", "next"])
  assert.equal(reviewChain(task, "impl", "regular").count, 1)
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "stale")
  addReview(task, 9)
  assert.deepEqual(finalBaseline(task, targets), { baselineReviewId: baseline.reviewId, baselineUnitIds: ["impl"], focusUnitIds: ["next"] })
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "stale", "对照包尚无批准")
  addReview(task, 11, { mode: "expert", targets: [nextTarget] })
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "approved")
  assert.deepEqual(finalBaseline(task, targets), { baselineReviewId: null, baselineUnitIds: [], focusUnitIds: ["impl", "next"] })
  rejection.seats[0].submittedRevision = 12
  assert.deepEqual(finalBaseline(task, targets).focusUnitIds, ["impl"])
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "stale")
})

test("早建晚交专家打回不会被并行批准截断，已替换的引用不能消解争议", () => {
  const task = taskFixture()
  delete task.units.build
  const early = addReview(task, 2, { mode: "expert" }, [{ verdict: "changes_requested", submittedRevision: 8 }])
  addReview(task, 4, { nodeId: "expert", mode: "expert" })
  assert.deepEqual(reviewChain(task, "impl", "expert").roundIds, [early.reviewId])
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "none")
  const ordinary = addReview(task, 6)
  const later = addReview(task, 9, { nodeId: "expert", mode: "expert", inputs: {
    upstream: [{ nodeId: "check", reviewId: ordinary.reviewId }],
  } })
  assert.equal(deriveFinalExpert(task).finalExpertReviewId, later.reviewId)
  addReview(task, 12, {}, [{ status: "failed" }, {}])
  assert.equal(isReviewStale(task, later), true)
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "none")
  addReview(task, 15, { nodeId: "expert", mode: "expert" })
  assert.equal(deriveFinalExpert(task).finalExpertStatus, "approved")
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
  addReview(task, 4, { mode: "expert" })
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

test("finalScope：只读前置 design/spec 历次无写且由更晚下游实质交付承接才入可选，覆盖 B01-B17", () => {
  const emptyDelivery = (unitId, deliveryId, submittedRevision, extra = {}) => ({
    unitId,
    deliveryId,
    changedFiles: [],
    fileDigests: {},
    ...(submittedRevision === undefined ? {} : { submittedRevision }),
    ...extra,
  })
  const makeTask = (units, deliveries) => ({ units, deliveries, reviews: {}, attempts: {}, writeLeases: {}, sessions: {} })

  // B01：纯设计单包，绝不排空 requiredIds
  const b01 = makeTask(
    { u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] } },
    { "del-1": emptyDelivery("u1", "del-1", 2) },
  )
  assert.deepEqual(finalScope(b01), {
    requiredIds: ["u1"], optionalIds: [], optionalResearchIds: [], optionalDesignIds: [], waitingIds: [], notReadyIds: [],
  })

  // B02：纯设计串并联，无实质必审下游承接，两包均必审
  const b02 = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] },
      u2: { id: "u2", kind: "spec", status: "done", latestDeliveryId: "del-2", dependsOn: ["u1"] },
    },
    { "del-1": emptyDelivery("u1", "del-1", 2), "del-2": emptyDelivery("u2", "del-2", 4) },
  )
  assert.deepEqual(finalScope(b02).requiredIds, ["u1", "u2"])
  assert.deepEqual(finalScope(b02).optionalDesignIds, [])

  // B03：只读设计 + 无写调研，无写调研不构成必审承接
  const b03 = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] },
      u2: { id: "u2", kind: "research", status: "done", latestDeliveryId: "del-2", dependsOn: ["u1"] },
    },
    { "del-1": emptyDelivery("u1", "del-1", 2), "del-2": emptyDelivery("u2", "del-2", 4) },
  )
  assert.deepEqual(finalScope(b03), {
    requiredIds: ["u1"], optionalIds: ["u2"], optionalResearchIds: ["u2"], optionalDesignIds: [], waitingIds: [], notReadyIds: [],
  })

  // B04：现版写或删文件的设计包始终必审
  for (const mutation of [
    { changedFiles: ["DESIGN.md"], fileDigests: { "DESIGN.md": "sha256:abc" } },
    { changedFiles: ["a.md"], fileDigests: { "a.md": "deleted" } },
    { changedFiles: [], fileDigests: { "a.md": "deleted" } },
  ]) {
    const b04 = makeTask(
      {
        u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] },
        u2: { id: "u2", kind: "code", status: "done", latestDeliveryId: "del-2", dependsOn: ["u1"] },
      },
      { "del-1": emptyDelivery("u1", "del-1", 2, mutation), "del-2": emptyDelivery("u2", "del-2", 5) },
    )
    assert.deepEqual(finalScope(b04).requiredIds, ["u1", "u2"])
    assert.deepEqual(finalScope(b04).optionalDesignIds, [])
  }

  // B05：先写后空交，保留历史写入证据不抹除；损坏归属的历史交付亦 Fail-Closed 必审
  const b05 = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-2", dependsOn: [] },
      u2: { id: "u2", kind: "code", status: "done", latestDeliveryId: "del-3", dependsOn: ["u1"] },
    },
    {
      "del-1": { unitId: "u1", deliveryId: "del-1", changedFiles: ["docs/DESIGN.md"], fileDigests: { "docs/DESIGN.md": "sha256:111" }, submittedRevision: 2 },
      "del-2": emptyDelivery("u1", "del-2", 4),
      "del-3": emptyDelivery("u2", "del-3", 6),
    },
  )
  assert.deepEqual(finalScope(b05).requiredIds, ["u1", "u2"])
  assert.deepEqual(finalScope(b05).optionalDesignIds, [])
  b05.deliveries["del-1"] = { unitId: "u1", deliveryId: "del-corrupt", changedFiles: [], fileDigests: {}, submittedRevision: 2 }
  assert.deepEqual(finalScope(b05).requiredIds, ["u1", "u2"])
  assert.deepEqual(finalScope(b05).optionalDesignIds, [])

  // B06：fileDigests 缺失/null/数组时设计包保留必审，既有 research 兼容保持不变
  for (const badDigests of [undefined, null, []]) {
    const d1 = { unitId: "u1", deliveryId: "del-1", changedFiles: [], submittedRevision: 2 }
    if (badDigests !== undefined) d1.fileDigests = badDigests
    const b06 = makeTask(
      {
        u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] },
        u2: { id: "u2", kind: "code", status: "done", latestDeliveryId: "del-2", dependsOn: ["u1"] },
        r1: { id: "r1", kind: "research", status: "done", latestDeliveryId: "del-3", dependsOn: [] },
      },
      {
        "del-1": d1,
        "del-2": emptyDelivery("u2", "del-2", 5),
        "del-3": { unitId: "r1", deliveryId: "del-3", changedFiles: [], submittedRevision: 6 },
      },
    )
    assert.deepEqual(finalScope(b06).requiredIds, ["u1", "u2"])
    assert.deepEqual(finalScope(b06).optionalResearchIds, ["r1"])
    assert.deepEqual(finalScope(b06).optionalDesignIds, [])
    assert.deepEqual(finalScope(b06).optionalIds, ["r1"])
  }

  // B07：只读草稿 -> 写文件设计包，后者属更晚实质必审交付有效承接前者
  const b07 = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] },
      u2: { id: "u2", kind: "spec", status: "done", latestDeliveryId: "del-2", dependsOn: ["u1"] },
    },
    {
      "del-1": emptyDelivery("u1", "del-1", 2),
      "del-2": { unitId: "u2", deliveryId: "del-2", changedFiles: ["DECISION.json"], fileDigests: { "DECISION.json": "sha256:222" }, submittedRevision: 5 },
    },
  )
  assert.deepEqual(finalScope(b07), {
    requiredIds: ["u2"], optionalIds: ["u1"], optionalResearchIds: [], optionalDesignIds: ["u1"], waitingIds: [], notReadyIds: [],
  })

  // B08 & B09 & B10 & B11：跨审查节点承接、显式点名旧批准保持、D1->I2->approved->D3->I4 完整闭环
  const flow = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] },
      rev1: { id: "rev1", kind: "review", status: "done", dependsOn: ["u1"] },
      u2: { id: "u2", kind: "code", status: "done", latestDeliveryId: "del-2", dependsOn: ["rev1"] },
      finalNode: { id: "finalNode", kind: "review", status: "pending", dependsOn: ["u2"] },
    },
    {
      "del-1": emptyDelivery("u1", "del-1", 2),
      "del-2": emptyDelivery("u2", "del-2", 6),
    },
  )
  assert.deepEqual(finalScope(flow), {
    requiredIds: ["u2"], optionalIds: ["u1"], optionalResearchIds: [], optionalDesignIds: ["u1"], waitingIds: [], notReadyIds: [],
  })
  // B09：显式带入可选 u1 与必审 u2 的终审干净批准后，deriveFinalExpert 保持 approved
  const addPrerequisite = () => addReview(flow, 3, { nodeId: "rev1", targets: [{ unitId: "u1", deliveryId: "del-1" }] })
  const pre = addPrerequisite()
  addReview(flow, 1, {
    nodeId: "finalNode",
    mode: "final_expert",
    createdRevision: 7,
    targets: [{ unitId: "u1", deliveryId: "del-1" }, { unitId: "u2", deliveryId: "del-2" }],
  })
  assert.equal(deriveFinalExpert(flow).finalExpertStatus, "approved")
  pre.seats[0].submittedRevision = 7
  assert.equal(deriveFinalExpert(flow).finalExpertStatus, "stale", "前置席必须在终审冻结前提交")

  // B10：仅有 u2(I2) 的终审干净批准后，u1 重开交只读无写 D3(rev 9)，u2 仍停在 I2(rev 6)
  flow.reviews = {}
  flow.attempts = {}
  addPrerequisite()
  addReview(flow, 1, {
    nodeId: "finalNode",
    mode: "final_expert",
    createdRevision: 7,
    targets: [{ unitId: "u2", deliveryId: "del-2" }],
  })
  assert.equal(deriveFinalExpert(flow).finalExpertStatus, "approved")
  flow.deliveries["del-3"] = emptyDelivery("u1", "del-3", 9)
  flow.units.u1.latestDeliveryId = "del-3"
  assert.deepEqual(finalScope(flow), {
    requiredIds: ["u1", "u2"], optionalIds: [], optionalResearchIds: [], optionalDesignIds: [], waitingIds: [], notReadyIds: [],
  })
  assert.equal(deriveFinalExpert(flow).finalExpertStatus, "stale")
  assert.deepEqual(finalBaseline(flow, [{ unitId: "u1", deliveryId: "del-3" }, { unitId: "u2", deliveryId: "del-2" }]), {
    baselineReviewId: null,
    baselineUnitIds: [],
    focusUnitIds: ["u1", "u2"],
  })

  // B11：随后下游交出 I4(del-4, rev 12 > rev 9)，u1 重新退居可选，新焦点为 u2
  flow.deliveries["del-4"] = emptyDelivery("u2", "del-4", 12)
  flow.units.u2.latestDeliveryId = "del-4"
  assert.deepEqual(finalScope(flow), {
    requiredIds: ["u2"], optionalIds: ["u1"], optionalResearchIds: [], optionalDesignIds: ["u1"], waitingIds: [], notReadyIds: [],
  })
  assert.deepEqual(finalBaseline(flow, [{ unitId: "u2", deliveryId: "del-4" }]), {
    baselineReviewId: null,
    baselineUnitIds: [],
    focusUnitIds: ["u2"],
  })
  addReview(flow, 10, { nodeId: "rev1", targets: [{ unitId: "u1", deliveryId: "del-3" }] })
  addReview(flow, 15, { nodeId: "finalNode", mode: "expert", targets: [{ unitId: "u2", deliveryId: "del-4" }] })
  assert.deepEqual(deriveFinalExpert(flow), { finalExpertStatus: "approved", finalExpertReviewId: "rev-15" })

  // B12：强制下游先交、设计后交；以及修订号与序号反向矛盾均保留必审；同修订号按序号判承接
  const b12 = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-2", dependsOn: [] },
      u2: { id: "u2", kind: "code", status: "done", latestDeliveryId: "del-1", dependsOn: ["u1"] },
    },
    { "del-1": emptyDelivery("u2", "del-1", 3), "del-2": emptyDelivery("u1", "del-2", 6) },
  )
  assert.deepEqual(finalScope(b12).requiredIds, ["u1", "u2"])
  assert.deepEqual(finalScope(b12).optionalDesignIds, [])
  b12.deliveries["del-1"].submittedRevision = 9 // 修订号大但 del-1 <= del-2，顺序矛盾 Fail-Closed
  assert.deepEqual(finalScope(b12).requiredIds, ["u1", "u2"])
  b12.units.u1.latestDeliveryId = "del-1"
  b12.units.u2.latestDeliveryId = "del-2"
  b12.deliveries = { "del-1": emptyDelivery("u1", "del-1", 5), "del-2": emptyDelivery("u2", "del-2", 5) }
  assert.deepEqual(finalScope(b12).optionalDesignIds, ["u1"])

  // B13：顺序证据不可考（非标 ID 且无 submittedRevision），Fail-Closed 保留必审
  const b13 = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "custom-a", dependsOn: [] },
      u2: { id: "u2", kind: "code", status: "done", latestDeliveryId: "custom-b", dependsOn: ["u1"] },
    },
    { "custom-a": emptyDelivery("u1", "custom-a", undefined), "custom-b": emptyDelivery("u2", "custom-b", undefined) },
  )
  assert.deepEqual(finalScope(b13).requiredIds, ["u1", "u2"])
  assert.deepEqual(finalScope(b13).optionalDesignIds, [])

  // B14：阶段后继尚在 waitingIds 时，u1 仍为必审；后继交卷后转可选
  const b14 = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] },
      rev1: { id: "rev1", kind: "review", status: "done", dependsOn: ["u1"] },
      u2: { id: "u2", kind: "code", status: "pending", latestDeliveryId: null, dependsOn: ["rev1"] },
    },
    { "del-1": emptyDelivery("u1", "del-1", 2) },
  )
  assert.deepEqual(finalScope(b14), {
    requiredIds: ["u1"], optionalIds: [], optionalResearchIds: [], optionalDesignIds: [], waitingIds: ["u2"], notReadyIds: [],
  })
  b14.units.u2.status = "reviewing"
  b14.units.u2.latestDeliveryId = "del-2"
  b14.deliveries["del-2"] = emptyDelivery("u2", "del-2", 6)
  assert.deepEqual(finalScope(b14), {
    requiredIds: ["u2"], optionalIds: ["u1"], optionalResearchIds: [], optionalDesignIds: ["u1"], waitingIds: [], notReadyIds: [],
  })

  // B15：前置或下游未交卷
  for (const status of ["pending", "running", "blocked"]) {
    const b15a = makeTask(
      {
        u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] },
        u2: { id: "u2", kind: "code", status, latestDeliveryId: null, dependsOn: ["u1"] },
      },
      { "del-1": emptyDelivery("u1", "del-1", 2) },
    )
    assert.deepEqual(finalScope(b15a).requiredIds, ["u1", "u2"])
    assert.deepEqual(finalScope(b15a).notReadyIds, ["u2"])
  }
  const b15b = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "blocked", latestDeliveryId: null, dependsOn: [] },
      u2: { id: "u2", kind: "code", status: "done", latestDeliveryId: "del-1", dependsOn: ["u1"] },
    },
    { "del-1": emptyDelivery("u2", "del-1", 4) },
  )
  assert.deepEqual(finalScope(b15b).requiredIds, ["u1", "u2"])
  assert.deepEqual(finalScope(b15b).notReadyIds, ["u1"])

  // B16：取消边界（下游取消或桥接取消，已取消节点不传递承接）
  const b16a = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] },
      u2: { id: "u2", kind: "code", status: "cancelled", latestDeliveryId: "del-2", dependsOn: ["u1"] },
    },
    { "del-1": emptyDelivery("u1", "del-1", 2), "del-2": emptyDelivery("u2", "del-2", 5) },
  )
  assert.deepEqual(finalScope(b16a).requiredIds, ["u1"])
  assert.deepEqual(finalScope(b16a).optionalDesignIds, [])

  const b16b = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] },
      mid: { id: "mid", kind: "review", status: "cancelled", dependsOn: ["u1"] },
      u3: { id: "u3", kind: "code", status: "done", latestDeliveryId: "del-2", dependsOn: ["mid"] },
    },
    { "del-1": emptyDelivery("u1", "del-1", 2), "del-2": emptyDelivery("u3", "del-2", 5) },
  )
  assert.deepEqual(finalScope(b16b).requiredIds, ["u1", "u3"])
  assert.deepEqual(finalScope(b16b).optionalDesignIds, [])

  // B17：多下游混合与终端独立设计
  const b17 = makeTask(
    {
      u1: { id: "u1", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [] },
      u2: { id: "u2", kind: "code", status: "done", latestDeliveryId: "del-2", dependsOn: ["u1"] },
      u3: { id: "u3", kind: "code", status: "pending", latestDeliveryId: null, dependsOn: ["u1"] },
      u4: { id: "u4", kind: "design", status: "done", latestDeliveryId: "del-3", dependsOn: ["u2"] },
    },
    {
      "del-1": emptyDelivery("u1", "del-1", 2),
      "del-2": emptyDelivery("u2", "del-2", 5),
      "del-3": emptyDelivery("u4", "del-3", 8),
    },
  )
  assert.deepEqual(finalScope(b17), {
    requiredIds: ["u2", "u3", "u4"],
    optionalIds: ["u1"],
    optionalResearchIds: [],
    optionalDesignIds: ["u1"],
    waitingIds: [],
    notReadyIds: ["u3"],
  })
})
