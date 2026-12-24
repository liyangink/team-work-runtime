import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { detectVolumeCaseSensitivity, resolveVolumePolicies } from "../core/path-guard.mjs"
import { computeAlerts } from "../runtime/board.mjs"
import { mutateTask, readTask } from "../runtime/store.mjs"
import { createRuntimeTools } from "../runtime/tools.mjs"

if (process.argv.includes("--runtime-worker")) {
  const ws = process.env.RT_WS
  const taskId = process.env.RT_TASK_ID
  const workerTag = process.env.RT_TAG
  const count = Number(process.env.RT_COUNT || "5")
  const rt = createRuntimeTools()
  for (let i = 0; i < count; i += 1) {
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId,
      action: "add",
      unit: { id: `${workerTag}-u-${i}`, kind: "research", writeScope: [] },
    })
  }
  process.exit(0)
}

if (process.argv.includes("--review-worker")) {
  const rt = createRuntimeTools({ orchestrator: {
    async launchReviewSeats(req) {
      return req.seats.map((seat) => ({ ...seat, outcome: "accepted", sessionKey: `fixture:${seat.attemptId}` }))
    },
  } })
  const { RT_WS: projectRoot, RT_TASK_ID: taskId, RT_TAG: unitId } = process.env
  const outcome = await rt.executeTool("tw-dispatch", { projectRoot, taskId, action: "run", unitId, fresh: true })
    .then(({ review }) => ({ reviewId: review.reviewId }), (error) => ({ code: error.code, message: error.message }))
  await new Promise((resolve) => process.stdout.write(JSON.stringify(outcome), resolve))
  process.exit(0)
}

test("两个进程争用最后一轮和同路径报告租约，失败不留下审查或尝试", async () => {
  const projectRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-review-workers-"))
  const taskId = "review-workers"
  const rt = createRuntimeTools({ orchestrator: {
    async readRoster() { return null },
    async launchOwner() { return { outcome: "accepted", sessionKey: "fixture:owner" } },
    async launchReviewSeats(req) { return req.seats.map((seat) => ({ ...seat, outcome: "accepted", sessionKey: `fixture:${seat.attemptId}` })) },
  } })
  const call = (name, args, caller) => rt.executeTool(name, { projectRoot, taskId, ...args }, caller)
  const worker = (unitId) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--review-worker"], {
      env: { ...process.env, RT_WS: projectRoot, RT_TASK_ID: taskId, RT_TAG: unitId }, stdio: ["ignore", "pipe", "inherit"],
    })
    let text = ""
    child.stdout.setEncoding("utf8").on("data", (chunk) => { text += chunk })
    child.once("error", reject)
    child.once("close", (code) => {
      if (code !== 0) return reject(new Error(`review worker exit ${code}`))
      try { resolve(JSON.parse(text)) } catch (err) { reject(err) }
    })
  })
  try {
    await call("tw-unit", { action: "add", units: [
      { id: "owner" }, ...["qa", "qb"].map((id) => ({ id, kind: "review", dependsOn: ["owner"] })),
      ...["wa", "wb"].map((id) => ({ id, kind: "review", writeScope: ["report.md"] })),
    ] })
    const owner = await call("tw-dispatch", { action: "run", unitId: "owner" })
    await call("tw-submit", { status: "completed", summary: "完成交付" }, {
      boundAttemptId: owner.attemptId, callerSessionKey: owner.sessionKey, hostSettled: true,
    })
    const rejectRound = (round) => call("tw-submit", { status: "completed", verdict: "changes_requested", summary: "发现问题" }, {
      boundAttemptId: round.seats[0].attemptId, callerSessionKey: round.seats[0].sessionKey, hostSettled: true,
    })
    const firstRound = (await call("tw-dispatch", { action: "review", targetUnitIds: ["owner"] })).review
    await rejectRound(firstRound)
    await mutateTask(projectRoot, taskId, (task) => {
      task.reviews[firstRound.reviewId].decisions = [{ unitId: "owner", bucket: "regular", choice: "extend" }]
      return { auditEvent: { type: "fixture-legacy-decision" } }
    })
    const [capacity, written] = [await Promise.all([worker("qa"), worker("qb")]), await Promise.all([worker("wa"), worker("wb")])]
    for (const [results, expected] of [[capacity, "REVIEW_LIMIT_REACHED"], [written, "WRITE_SCOPE_CONFLICT"]]) {
      assert.equal(results.filter((r) => r.reviewId).length, 1)
      assert.equal(results.find((r) => !r.reviewId)?.code, expected)
    }
    const denied = capacity.find((r) => !r.reviewId)
    assert.match(denied.message, /累计打回 1 轮、在途 1 轮，固定上限 2.*打回趋势.*等待在途审查收口/)
    assert.doesNotMatch(denied.message, /extend|已延长/)
    const { task } = await readTask(projectRoot, taskId)
    assert.equal(Object.keys(task.reviews).length, 3)
    assert.equal(Object.keys(task.attempts).length, 4)
    assert.equal(Object.keys(task.writeLeases).length, 1)
    const capacityRound = task.reviews[capacity.find((r) => r.reviewId).reviewId]
    await rt.settleAttempt(projectRoot, taskId, capacityRound.seats[0].attemptId, { exitedWithoutSubmit: true })
    assert.ok((await call("tw-dispatch", { action: "run", unitId: capacityRound.nodeId === "qa" ? "qb" : "qa", fresh: true })).ok)
  } finally {
    await fsp.rm(projectRoot, { recursive: true, force: true })
  }
})

test("写审早交、撤权、迟回执和冷恢复只操作当前写租约", async () => {
  const projectRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-write-review-"))
  const taskId = "write-review"
  const dirty = []
  let launchHook, skipBind = false, inspectState = "stopped"
  const orchestrator = {
    async readRoster() { return null },
    async inspectSession() { return { state: inspectState } },
    async cancelSession() { return { state: "unknown", hostStopRequired: true } },
    async launchReviewSeats(req) {
      const [seat] = req.seats
      const sessionKey = `dsh:review-${seat.attemptId}`
      const session = { sessionKey, runner: "dsh-local", hostSessionId: seat.attemptId, mode: "managed", status: "running" }
      const receipt = { ...seat, sessionKey, session, outcome: "accepted" }
      if (!skipBind) await req.onBound(receipt)
      return launchHook ? launchHook(req, receipt) : [receipt]
    },
  }
  const rt = createRuntimeTools({ orchestrator, inspectWorkspaceDirty: async () => dirty })
  const call = (name, args, ctx) => rt.executeTool(name, { projectRoot, taskId, ...args }, ctx)
  const read = async () => (await readTask(projectRoot, taskId)).task
  const run = (extra = {}) => call("tw-dispatch", { action: "run", unitId: "writer", fresh: true, ...extra })
  const submission = { status: "completed", verdict: "approved", summary: "写入审查报告", unitId: "writer", reportPath: "report.md", changedFiles: ["report.md"] }
  const submit = (seat, fields = {}, ctx = {}) => call("tw-submit", { ...submission, ...fields }, { boundAttemptId: seat.attemptId, callerSessionKey: seat.sessionKey, ...ctx })
  try {
    await call("tw-unit", { action: "add", units: [{ id: "writer", kind: "review", writeScope: ["report.md"] }, { id: "same-path", writeScope: ["report.md"] }] })
    const untouched = await read()
    for (const options of [{ stations: ["reviewer", "reviewer"] }, { models: ["fixture/a", "fixture/b"] }, { fresh: false, seatSessionIds: ["fixture:a", "fixture:b"] }]) {
      await assert.rejects(() => run(options), { code: "INVALID_PARAMS" })
    }
    assert.deepEqual(await read(), untouched)
    launchHook = async (req, seat) => {
      await assert.rejects(() => submit(seat, { changedFiles: "report.md" }), { code: "INVALID_CHANGED_FILES" })
      await assert.rejects(() => submit(seat, { changedFiles: ["outside.md"] }), { code: "WRITE_SCOPE_VIOLATION" })
      await fsp.writeFile(path.join(projectRoot, "report.md"), "原始字节")
      dirty.push("report.md")
      assert.equal((await submit(seat, {}, { hostSettled: true })).resolved, false)
      const early = await read()
      assert.equal(early.attempts[seat.attemptId].launchPending, true)
      assert.equal(early.writeLeases.writer.state, "active")
      assert.equal(early.units.writer.status, "running")
      await assert.rejects(() => call("tw-dispatch", { action: "run", unitId: "same-path" }), { code: "WRITE_SCOPE_CONFLICT" })
      return [seat]
    }
    const first = (await run()).review
    assert.equal(first.resolved, true)
    const frozen = await read()
    const [firstSeat] = frozen.reviews[first.reviewId].seats
    assert.equal(frozen.writeLeases.writer, undefined)
    assert.equal(firstSeat.reportDigest, firstSeat.fileDigests["report.md"])
    assert.equal(firstSeat.submittedRevision, frozen.attempts[firstSeat.attemptId].submittedRevision)
    assert.equal((await submit(firstSeat)).idempotent, true)
    assert.deepEqual(await read(), frozen)
    assert.equal((await call("tw-board", {})).projection.alerts.some((a) => a.code === "workspace_dirty"), false)
    await fsp.writeFile(path.join(projectRoot, "report.md"), "已篡改")
    await assert.rejects(() => submit(firstSeat), { code: "DUPLICATE_SUBMIT_CONFLICT" })
    assert.ok((await call("tw-board", {})).projection.alerts.some((a) => a.code === "workspace_dirty"))

    launchHook = async (req, seat) => {
      await call("tw-dispatch", { action: "stop", unitId: "writer", reason: "撤销在途审查" })
      await assert.rejects(() => call("tw-dispatch", { action: "unlock", unitId: "writer", verificationNote: "尝试提前解锁" }), { code: "LAUNCH_STILL_IN_FLIGHT" })
      await assert.rejects(() => submit(seat), { code: "ATTEMPT_REVOKED" })
      await assert.rejects(() => req.onBound({ attemptId: seat.attemptId, sessionKey: "dsh:late-writer",
        session: { sessionKey: "dsh:late-writer", hostSessionId: "late-writer", runner: "dsh-acp" } }), { code: "ATTEMPT_REVOKED" })
      return [seat]
    }
    const revoked = (await run()).review
    assert.equal(revoked.seats[0].status, "failed")
    assert.equal((await read()).writeLeases.writer.state, "retired_unsafe")
    assert.ok((await read()).attempts[revoked.seats[0].attemptId].conflictingSessionKeys.includes("dsh:late-writer"))
    const cold = createRuntimeTools({ orchestrator })
    inspectState = "running"
    const unlock = () => cold.executeTool("tw-dispatch", { projectRoot, taskId, action: "unlock", unitId: "writer", verificationNote: "核验无停写残留" })
    await assert.rejects(unlock, { code: "SESSION_STILL_RUNNING" })
    inspectState = "stopped"
    await unlock()

    launchHook = (_req, seat) => [seat, { seatId: "extra", sessionKey: "dsh:foreign-write", outcome: "accepted" }]
    await assert.rejects(() => run(), { code: "INVALID_REVIEW_RECEIPT" })
    const invalid = await read()
    const last = Object.values(invalid.reviews).at(-1)
    assert.equal(last.seats.length, 1)
    assert.equal(invalid.writeLeases.writer.state, "retired_unsafe")
    assert.ok(invalid.attempts[last.seats[0].attemptId].conflictingSessionKeys.includes("dsh:foreign-write"))
    await unlock()

    launchHook = null
    const orphan = (await run()).review.seats[0]
    await mutateTask(projectRoot, taskId, (task) => {
      Object.assign(task.attempts[orphan.attemptId], { launchPending: true, launchPid: null })
      return { auditEvent: { type: "test-orphan-launch" } }
    })
    inspectState = "unknown"
    assert.equal((await cold.reconcileTask(projectRoot, taskId)).reconciled, 1)
    const reconciled = await read()
    assert.equal(reconciled.writeLeases.writer.state, "retired_unsafe")
    assert.equal(reconciled.units.writer.status, "blocked")
    assert.equal((await cold.reconcileTask(projectRoot, taskId)).reconciled, 0)
    assert.deepEqual(await read(), reconciled)
    inspectState = "stopped"
    await unlock()
    const next = (await run()).review.seats[0]
    await cold.settleAttempt(projectRoot, taskId, orphan.attemptId, { exitedWithoutSubmit: true })
    assert.equal((await read()).writeLeases.writer.attemptId, next.attemptId)
    await cold.settleAttempt(projectRoot, taskId, next.attemptId, { exitedWithoutSubmit: true })
    assert.equal((await read()).writeLeases.writer, undefined)

    skipBind = true
    launchHook = (_req, seat) => [{ seatId: seat.seatId, attemptId: seat.attemptId, outcome: "rejected", confirmedNotStarted: true }]
    assert.equal((await run()).review.seats[0].status, "failed")
    assert.equal((await read()).writeLeases.writer, undefined, "只有确认未启动且无绑定证据才释放")
    launchHook = () => { throw new Error("启动结果未知") }
    await assert.rejects(() => run(), /启动结果未知/)
    assert.equal((await read()).writeLeases.writer.state, "retired_unsafe", "异常不能冒充确认未启动")
    await unlock()

    launchHook = async (_req, seat) => {
      await fsp.writeFile(path.join(projectRoot, "report.md"), "尚未申报的写入")
      return [{ seatId: seat.seatId, attemptId: seat.attemptId, outcome: "unknown", error: "宿主创建会话超时" }]
    }
    const timeout = await run()
    assert.equal(timeout.ok, false)
    assert.equal(timeout.outcome, "unknown")
    assert.match(timeout.message, /核实未运行或已停写.*tw-dispatch\(action:"unlock".*unitId:"writer"/)
    assert.equal(timeout.review.resolved, true)
    assert.equal(timeout.review.seats[0].status, "failed")
    assert.equal(timeout.review.seats[0].error, "LAUNCH_UNKNOWN_LOST")
    const timedOut = await read()
    assert.equal(timedOut.attempts[timeout.attemptId].sessionKey, null)
    assert.equal(timedOut.units.writer.status, "blocked")
    assert.equal(timedOut.writeLeases.writer.state, "retired_unsafe")
    assert.equal(timedOut.writeLeases.writer.attemptId, timeout.attemptId)
    await assert.rejects(() => run(), { code: "LEASE_LOCKED" })
    await assert.rejects(() => call("tw-dispatch", { action: "run", unitId: "same-path" }), { code: "WRITE_SCOPE_CONFLICT" })
    assert.ok((await call("tw-board", {})).projection.alerts.some((a) => a.code === "workspace_dirty" && a.files?.includes("report.md")))
    // 不借额外 stop 或对账把租约改为危险锁，核对宿主与工作区后即可直接解锁。
    assert.equal((await unlock()).leaseCleared, true)
    assert.equal((await read()).writeLeases.writer, undefined)

    skipBind = false
    launchHook = (_req, seat) => [{ ...seat, outcome: "unknown" }]
    const bound = (await run()).review.seats[0]
    const stillObserved = await read()
    assert.equal(stillObserved.attempts[bound.attemptId].transportState, "unknown")
    assert.equal(stillObserved.units.writer.status, "running")
    assert.equal(stillObserved.writeLeases.writer.state, "active")
    await submit(bound)
    inspectState = "running"
    assert.equal((await cold.reconcileTask(projectRoot, taskId)).reconciled, 1)
    const observed = await read()
    assert.equal(observed.attempts[bound.attemptId].observedRunning, true)
    assert.equal(observed.attempts[bound.attemptId].transportState, "unknown", "探测不能覆盖已交卷的事实")
    assert.equal(observed.writeLeases.writer.state, "active")
    assert.equal((await cold.reconcileTask(projectRoot, taskId)).reconciled, 0)
    assert.deepEqual(await read(), observed, "无新增事实不应推进修订")
    inspectState = "stopped"
    assert.equal((await cold.reconcileTask(projectRoot, taskId)).reconciled, 1)
    assert.equal((await read()).writeLeases.writer, undefined)
  } finally {
    await fsp.rm(projectRoot, { recursive: true, force: true })
  }
})

test("runtime 多 OS 进程并发首次建新 taskId 与并发追加包：零 LEGACY 误判且零丢写", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-rt-multi-"))
  try {
    const rt = createRuntimeTools()
    const self = fileURLToPath(import.meta.url)
    const runWorker = (tag, count) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [self, "--runtime-worker"], {
          env: { ...process.env, RT_WS: ws, RT_TASK_ID: "brand-new-task", RT_TAG: tag, RT_COUNT: String(count) },
          stdio: "inherit",
        })
        child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`worker exit ${code}`))))
      })

    // 故意不提前创建任务，3 进程直接并发首次建同一新任务 brand-new-task
    await Promise.all([runWorker("p1", 6), runWorker("p2", 6), runWorker("p3", 6)])

    const board = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "brand-new-task" })
    assert.equal(board.projection.rows.length, 18)
    assert.equal(board.projection.revision, 18)

    const histPath = path.join(ws, ".team-work/tasks/brand-new-task/history.jsonl")
    const histLines = (await fsp.readFile(histPath, "utf8")).trim().split("\n").map(JSON.parse)
    assert.equal(histLines.length, 18)
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("runtime 并发交错闭环：onBound 未结算早交不倒退、stop+在途锁防提前 unlock、异常 review 回执拦截、跨轮 unlock", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-rt-race-"))
  try {
    await fsp.mkdir(path.join(ws, "docs"), { recursive: true })
    await fsp.mkdir(path.join(ws, "src"), { recursive: true })
    await fsp.writeFile(path.join(ws, "docs/a.md"), "v1\n")
    await fsp.writeFile(path.join(ws, "src/a.mjs"), "export const x = 1\n")

    let seq = 0
    let customLaunch = null
    let customReview = null
    const cancelledRefs = []
    let inspectState = "stopped"

    const rt = createRuntimeTools({
      orchestrator: {
        async readRoster() {
          return { stations: {}, catalog: [], distinctModelCount: 0, hasExplicitReviewer: false, hasExplicitExpert: false }
        },
        async launchOwner(req) {
          if (customLaunch) return customLaunch(req)
          const sid = req.followupSession?.sessionKey ?? `dsh:s-${++seq}`
          const session = { sessionKey: sid, runner: "dsh-local", hostSessionId: sid.split(":")[1], mode: "managed", station: req.station, status: "running" }
          if (req.onBound) await req.onBound({ sessionKey: sid, session })
          return { outcome: "accepted", sessionKey: sid, model: { provider: "p", model: "m" }, session }
        },
        async launchReviewSeats(req) {
          if (customReview) return customReview(req)
          return (req.seats ?? []).map((s) => {
            const sid = `agy:r-${++seq}`
            return {
              seatId: s.seatId,
              attemptId: s.attemptId,
              outcome: "accepted",
              sessionKey: sid,
              session: { sessionKey: sid, runner: "agy-conv", hostSessionId: `r-${seq}`, mode: "managed", station: "reviewer", status: "running" },
            }
          })
        },
        async inspectSession() {
          return { state: inspectState }
        },
        async cancelSession(ref) {
          cancelledRefs.push(ref)
          return { state: "stopped" }
        },
      },
    })

    // 1. prepared 态挂起期间，tw-board 可见 live_recovery_needed；onBound 后未结算早交 (hostSettled=false) 再回来 accepted 绝不倒退回 running！
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "wr-early", kind: "code", writeScope: ["src/"] } })
    let releaseEarly = null
    const earlyGate = new Promise((r) => { releaseEarly = r })
    let earlyReq = null
    customLaunch = async (req) => {
      const session = { sessionKey: "dsh:bound-1", runner: "dsh-local", hostSessionId: "bound-1", mode: "managed", station: "builder", status: "running" }
      await req.onBound({ sessionKey: "dsh:bound-1", session })
      earlyReq = req
      await earlyGate
      return { outcome: "accepted", sessionKey: "dsh:bound-1", model: { provider: "p", model: "m" }, session }
    }
    const pEarly = rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "wr-early" })
    while (!earlyReq) await new Promise((r) => setTimeout(r, 5))

    // 启动尚在 prepared 时可通过 liveObservations 观测到 live_recovery_needed 告警（真实非空断言）
    const { task: preparedSnap } = await readTask(ws, "race-t")
    const preparedAlerts = await computeAlerts(preparedSnap, {
      projectRoot: ws,
      liveObservations: [{ attemptId: earlyReq.attemptId, role: "owner", unitId: "wr-early", state: "prepared" }],
    })
    assert.ok(
      preparedAlerts.some((a) => a.code === "live_recovery_needed" && a.attemptId === earlyReq.attemptId && a.observedState === "prepared"),
      "prepared 态实时观测必须产生 live_recovery_needed 恢复告警",
    )

    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "race-t", status: "completed", summary: "未结算早交", changedFiles: ["src/a.mjs"] },
      { isMember: true, boundAttemptId: earlyReq.attemptId, callerSessionKey: "dsh:bound-1", hostSettled: false },
    )
    releaseEarly()
    await pEarly
    const bAfterEarly = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
    assert.equal(bAfterEarly.projection.rows[0].status, "reviewing", "未结算早交后 accepted 回填绝不可倒退回 running")
    assert.equal(bAfterEarly.projection.rows[0].leaseState, "active")
    await rt.settleAttempt(ws, "race-t", earlyReq.attemptId)

    // 2. 启动在途（无 sessionKey）期间：tw-board 真实链路观测 prepared 告警，stop 期间禁 unlock，迟到返回 accepted 须主动 cancelSession 清理
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "late-u", kind: "code", writeScope: ["docs/"] } })
    let releaseLate = null
    const lateGate = new Promise((r) => { releaseLate = r })
    let lateAttId = null
    customLaunch = async (req) => {
      lateAttId = req.attemptId
      await lateGate
      return {
        outcome: "accepted",
        sessionKey: "dsh:ghost-late",
        session: { sessionKey: "dsh:ghost-late", runner: "dsh-local", hostSessionId: "ghost-late", mode: "managed", station: "builder", status: "running" },
      }
    }
    const pLate = rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "late-u" })
    while (!lateAttId) await new Promise((r) => setTimeout(r, 5))

    const bWhilePrepReal = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
    assert.ok(
      bWhilePrepReal.projection.alerts.some(
        (a) => a.code === "live_recovery_needed" && a.attemptId === lateAttId && a.observedState === "prepared",
      ),
      "tw-board 真实探测链路必须报告无会话 prepared 实例告警",
    )

    await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "late-u", reason: "在途撤销" })
    await assert.rejects(
      () => rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "late-u", verificationNote: "试图偷跑解锁" }),
      (e) => e.code === "LAUNCH_STILL_IN_FLIGHT",
    )
    releaseLate()
    const lateOut = await pLate
    assert.equal(lateOut.lateLaunchCancelled, true)
    assert.ok(cancelledRefs.some((c) => c.sessionKey === "dsh:ghost-late"))
    await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "late-u", verificationNote: "迟到启动已取消" })

    // 3. 异常审查回执（携带他人 attemptId 或返回空席位）均不可覆盖现有实例或残留僵尸席位
    customLaunch = null
    customReview = async () => []
    await assert.rejects(
      () => rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", targetUnitIds: ["wr-early"] }),
      (e) => e.code === "NO_REVIEW_SEATS",
    )
    const bAfterEmptyRev = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
    assert.equal(bAfterEmptyRev.projection.alerts.some((a) => a.code === "live_recovery_needed"), false, "空审查必须清理占位不留僵尸席位")

    customReview = async () => [
      { seatId: "seat-1", attemptId: earlyReq.attemptId, outcome: "accepted", sessionKey: "agy:rogue-1" },
    ]
    await assert.rejects(
      () => rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", targetUnitIds: ["wr-early"] }),
      (e) => e.code === "REVIEW_ATTEMPT_FORBIDDEN",
    )

    // 4. 跨轮次并发 unlock 冲突防护
    customReview = null
    const runLate1 = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "late-u" })
    await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "late-u", reason: "第一轮停" })
    // 模拟另一个 unlock 已经完成并重派第二轮且停下（或者只让 inspect 期间被另一个请求抢先重派并替换 lease.attemptId）
    inspectState = "stopped"
    const rtRaceUnlock = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() {
          // 模拟锁外 inspect 窗口期间，另一调用抢先解锁、重派并 stop 了第二轮
          await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "late-u", verificationNote: "抢先解锁" })
          const r2 = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "late-u" })
          await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "late-u", reason: "第二轮停" })
          assert.notEqual(r2.attemptId, runLate1.attemptId)
          return { state: "stopped" }
        },
      },
    })
    await assert.rejects(
      () => rtRaceUnlock.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "late-u", verificationNote: "迟到解锁" }),
      (e) => e.code === "LEASE_CHANGED_CONFLICT",
    )

    // 5. P0-1 & P0-2：身份不可被覆盖、已 bound 仍在途禁止提前解锁、取消失败真实报告且 unlock 必先探测迟到会话
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "id-u", kind: "code", writeScope: ["src-id/"] } })
    let releaseBoundHold = null
    const boundHoldGate = new Promise((r) => { releaseBoundHold = r })
    let boundHoldAttId = null
    let inspectCalls = 0
    let cancelOutcome = { state: "stopped" }
    let nextInspectOnRun = "stopped"
    const cancelLog = []
    const rtStrict = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {}, catalog: [], distinctModelCount: 3, hasExplicitReviewer: true, hasExplicitExpert: true } },
        async inspectSession() {
          inspectCalls += 1
          return { state: nextInspectOnRun }
        },
        async cancelSession(ref) {
          cancelLog.push(ref)
          return cancelOutcome
        },
        async launchOwner(req) {
          if (req.unit.id === "id-u" && !req.followupSession) {
            const sA = { sessionKey: "dsh:bound-a", runner: "dsh-local", hostSessionId: "bound-a", mode: "managed", station: "builder", status: "running" }
            await req.onBound({ sessionKey: "dsh:bound-a", session: sA })
            boundHoldAttId = req.attemptId
            await boundHoldGate
            // 故意返回冲突的 sessionKey dsh:wrong-b 验证不被覆盖且抛 SESSION_BIND_CONFLICT
            return {
              outcome: "accepted",
              sessionKey: "dsh:wrong-b",
              session: { sessionKey: "dsh:wrong-b", runner: "dsh-local", hostSessionId: "wrong-b", mode: "managed", station: "builder", status: "running" },
            }
          }
          if (req.followupSession) {
            // 续派返回 unknown 且携带不一致会话，必须抛 SESSION_BIND_CONFLICT 而不改绑
            return { outcome: "unknown", sessionKey: "dsh:wrong-followup" }
          }
          return {
            outcome: "accepted",
            sessionKey: "dsh:late-unstopped",
            session: { sessionKey: "dsh:late-unstopped", runner: "dsh-local", hostSessionId: "late-unstopped", mode: "managed", station: "builder", status: "running" },
          }
        },
        async launchReviewSeats(req) {
          if (req.focus === "cross-bind-owner") {
            await req.onBound({ attemptId: boundHoldAttId, sessionKey: "dsh:rev-x" })
          }
          if (req.focus === "early-review-submit") {
            const seatAtt = req.seats[0].attemptId
            await req.onBound({
              attemptId: seatAtt,
              sessionKey: "dsh:rev-early",
              session: { sessionKey: "dsh:rev-early", runner: "dsh-local", hostSessionId: "rev-early", mode: "managed", station: "reviewer", status: "running" },
            })
            await rtStrict.executeTool(
              "tw-submit",
              {
                projectRoot: ws,
                taskId: "race-t",
                status: "completed",
                verdict: "changes_requested",
                summary: "早交发现 P0",
                affectedUnitIds: ["wr-early"],
                severityCounts: { p0: 1, p1: 0, p2: 0 },
              },
              { isMember: true, boundAttemptId: seatAtt, callerSessionKey: "dsh:rev-early", hostSettled: false },
            )
            return [{ seatId: req.seats[0].seatId, attemptId: seatAtt, outcome: "accepted", sessionKey: "dsh:rev-early" }]
          }
          if (req.focus === "rogue-seat") {
            return [{ seatId: "seat-1", attemptId: "att-nonexistent", outcome: "accepted", sessionKey: "dsh:rogue-seat" }]
          }
          const seatAtt = req.seats[0].attemptId
          const sk = `dsh:rev-${seatAtt}`
          return [{
            seatId: req.seats[0].seatId,
            attemptId: seatAtt,
            outcome: "accepted",
            sessionKey: sk,
            session: { sessionKey: sk, runner: "dsh-local", hostSessionId: seatAtt, mode: "managed", station: "reviewer", status: "running" },
          }]
        },
      },
    })

    // 5a: onBound 已写 sessionKey 但 launchOwner 仍挂起，stop 后立即 unlock 仍必拒 LAUNCH_STILL_IN_FLIGHT
    const pConflict = rtStrict.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "id-u" })
    while (!boundHoldAttId) await new Promise((r) => setTimeout(r, 5))
    await rtStrict.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "id-u", reason: "测试已有session在途解锁拦截" })
    await assert.rejects(
      () => rtStrict.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "id-u", verificationNote: "尝试提前解" }),
      (e) => e.code === "LAUNCH_STILL_IN_FLIGHT",
    )
    releaseBoundHold()
    const afterConflictOut = await pConflict
    assert.equal(afterConflictOut.lateLaunchCancelled, true, "未违约冲突且已停下应取消迟到新会话")
    const { task: taskAfterBound } = await readTask(ws, "race-t")
    assert.equal(taskAfterBound.attempts[boundHoldAttId].sessionKey, "dsh:bound-a", "原已绑定 sessionKey 绝不可被回执覆盖")

    // 5b: onBound 绑 A + accepted 返回 B（不 stop 直接冲突）抛 SESSION_BIND_CONFLICT，不覆写 A，取消多余 B
    await rtStrict.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "id-u", verificationNote: "放行" })
    await assert.rejects(
      () => rtStrict.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "id-u" }),
      (e) => e.code === "SESSION_BIND_CONFLICT",
    )
    assert.ok(cancelLog.some((c) => c.sessionKey === "dsh:wrong-b"))
    const { task: taskConflict } = await readTask(ws, "race-t")
    const latestConflictAtt = taskConflict.attempts[taskConflict.units["id-u"].currentAttemptId]
    assert.equal(latestConflictAtt.sessionKey, "dsh:bound-a")

    // 5c: 续派返回 unknown + 错误 sessionKey 也必抛 SESSION_BIND_CONFLICT 且保原会话
    await assert.rejects(
      () => rtStrict.executeTool("tw-dispatch", {
        projectRoot: ws,
        taskId: "race-t",
        action: "run",
        unitId: "wr-early",
        followupToSessionId: "dsh:bound-1",
      }),
      (e) => e.code === "SESSION_BIND_CONFLICT",
    )
    const { task: taskFollowErr } = await readTask(ws, "race-t")
    assert.equal(taskFollowErr.attempts[taskFollowErr.units["wr-early"].currentAttemptId].sessionKey, "dsh:bound-1")

    // 5d: 无会话撤权后迟到 accepted 且 cancelSession 失败（hostStopRequired: true）：必报 lateLaunchCancelled: false，且 unlock 必先探测该会话
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "cant-stop", kind: "code", writeScope: ["src-cs/"] } })
    let releaseCs = null
    const csGate = new Promise((r) => { releaseCs = r })
    let csEntered = false
    cancelOutcome = { state: "unknown", hostStopRequired: true }
    nextInspectOnRun = "running"
    inspectCalls = 0
    const rtCs = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { inspectCalls += 1; return { state: nextInspectOnRun } },
        async cancelSession() { return cancelOutcome },
        async launchOwner() {
          csEntered = true
          await csGate
          return {
            outcome: "accepted",
            sessionKey: "dsh:cs-ghost",
            session: { sessionKey: "dsh:cs-ghost", runner: "dsh-local", hostSessionId: "cs-ghost", mode: "managed", station: "builder", status: "running" },
          }
        },
        async launchReviewSeats() { return [] },
      },
    })
    const pCs = rtCs.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "cant-stop" })
    while (!csEntered) await new Promise((r) => setTimeout(r, 5))
    await rtCs.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "cant-stop", reason: "取消失败保护测试" })
    releaseCs()
    const csOut = await pCs
    assert.equal(csOut.lateLaunchCancelled, false)
    assert.equal(csOut.hostStopRequired, true)
    await assert.rejects(
      () => rtCs.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "cant-stop", verificationNote: "宿主还在跑" }),
      (e) => e.code === "SESSION_STILL_RUNNING",
    )
    assert.ok(inspectCalls > 0, "unlock 必须实际探测回填的迟到会话")
    nextInspectOnRun = "stopped"
    await rtCs.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "cant-stop", verificationNote: "已手动停写" })

    // 6. P0-4 / 新 P0-1 / P1-N1 / P1-N2：审查跨界绑 Owner 拒绝、Reviewer 早交不被撤销、缺 verdict 不消解 P0、非法回执无僵尸席位
    await rtStrict.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "unstarted-owner", kind: "code", writeScope: ["src-uo/"] } })
    await mutateTask(ws, "race-t", async (t) => {
      t.attempts["att-owner-prep"] = {
        attemptId: "att-owner-prep",
        unitId: "unstarted-owner",
        reviewId: null,
        seatId: null,
        sessionKey: null,
        role: "owner",
        transportState: "prepared",
        launchPending: true,
        deliveryId: null,
      }
      return { auditEvent: { type: "test-prep-owner" }, result: t }
    })
    boundHoldAttId = "att-owner-prep"
    await assert.rejects(
      () => rtStrict.executeTool("tw-dispatch", {
        projectRoot: ws,
        taskId: "race-t",
        action: "review",
        targetUnitIds: ["wr-early"],
        focus: "cross-bind-owner",
      }),
      (e) => e.code === "REVIEW_ATTEMPT_FORBIDDEN",
    )

    // 6b: Reviewer 未结算早交 P0，回执后必须完整保留（绝不变 failed），且无 verdict 复审不能消解旧 P0
    const earlyRevRes = await rtStrict.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "race-t",
      action: "review",
      targetUnitIds: ["wr-early"],
      focus: "early-review-submit",
    })
    assert.equal(earlyRevRes.review.seats[0].status, "completed")
    const bAfterEarlyRev = await rtStrict.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
    assert.ok(bAfterEarlyRev.projection.alerts.some((a) => a.code === "open_critical_findings"), "早交 P0 告警绝不可丢失")
    await rtStrict.settleAttempt(ws, "race-t", earlyRevRes.review.seats[0].attemptId)

    const startRecheck = async () => (await rtStrict.executeTool("tw-dispatch", {
      projectRoot: ws, taskId: "race-t", action: "review", fresh: true, targetUnitIds: ["wr-early"],
    })).review
    const submitRecheck = (round, args, hostSettled = false) => {
      const { attemptId, sessionKey } = round.seats[0]
      return rtStrict.executeTool("tw-submit", { projectRoot: ws, taskId: "race-t", ...args },
        { isMember: true, boundAttemptId: attemptId, callerSessionKey: sessionKey, hostSettled })
    }
    const assertP0Open = async () => {
      const board = await rtStrict.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
      assert.ok(board.projection.alerts.some((a) => a.code === "open_critical_findings"), "无技术裁决不得消解旧 P0")
    }

    const blockedRound = await startRecheck()
    const blockedArgs = { status: "blocked", summary: "缺少材料，无法复核" }
    const blocked = await submitRecheck(blockedRound, blockedArgs, true)
    assert.equal(blocked.seatStatus, "failed")
    assert.equal(blocked.verdict, null)
    assert.equal((await submitRecheck(blockedRound, blockedArgs)).verdict, null)
    const { task: afterBlocked } = await readTask(ws, "race-t")
    const [blockedSeat] = afterBlocked.reviews[blockedRound.reviewId].seats
    assert.equal(blockedSeat.status, "failed")
    assert.equal(blockedSeat.verdict, null)
    await assertP0Open()

    const round = await startRecheck()
    const { task: beforeInvalidSubmit } = await readTask(ws, "race-t")
    const completed = { status: "completed", summary: "明确复核通过", reportMarkdown: "正文写 approved 不能代替顶层字段" }
    for (const args of [completed, { ...completed, verdict: "invalid" }]) {
      await assert.rejects(() => submitRecheck(round, args, true), {
        code: "INVALID_PARAMS", message: /必须提供顶层 verdict.*status="blocked"/,
      })
    }
    assert.deepEqual((await readTask(ws, "race-t")).task, beforeInvalidSubmit)
    assert.equal(beforeInvalidSubmit.attempts[round.seats[0].attemptId].submittedDigest ?? null, null)
    await assert.rejects(fsp.access(path.join(ws, ".team-work", "tasks", "race-t", "reports", `rpt-${round.seats[0].attemptId}.md`)), { code: "ENOENT" })
    await assertP0Open()

    // 同一 attempt 补传，首交、幂等结算和普通幂等回执都读取实际登记的裁决。
    const approvedArgs = { ...completed, verdict: "approved" }
    const first = await submitRecheck(round, approvedArgs)
    assert.equal(first.idempotent, false)
    assert.equal(first.verdict, "approved")
    const withSettle = await submitRecheck(round, approvedArgs, true)
    assert.equal(withSettle.idempotent, true)
    assert.equal(withSettle.settledNow, true)
    assert.equal(withSettle.verdict, "approved")
    const replay = await submitRecheck(round, approvedArgs)
    assert.equal(replay.idempotent, true)
    assert.equal(replay.verdict, "approved")
    const { task: afterApproved } = await readTask(ws, "race-t")
    assert.ok(afterApproved.attempts[round.seats[0].attemptId].submittedDigest)
    assert.equal(afterApproved.reviews[round.reviewId].seats[0].verdict, "approved")
    const bClosed = await rtStrict.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
    assert.equal(bClosed.projection.alerts.some((a) => a.code === "open_critical_findings"), false)

    // 6c: 第三段抛出 REVIEW_ATTEMPT_FORBIDDEN 不留僵尸 prepared 席位
    await assert.rejects(
      () => rtStrict.executeTool("tw-dispatch", {
        projectRoot: ws,
        taskId: "race-t",
        action: "review",
        fresh: true,
        targetUnitIds: ["wr-early"],
        focus: "rogue-seat",
      }),
      (e) => e.code === "REVIEW_ATTEMPT_FORBIDDEN",
    )
    const bNoZombie = await rtStrict.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
    assert.equal(
      bNoZombie.projection.alerts.some((a) => a.code === "live_recovery_needed" && a.role === "reviewer"),
      false,
      "异常回执清理后绝不可残留僵尸审查席位",
    )
    const { task: afterRogueTask } = await readTask(ws, "race-t")
    const rogueRev = Object.values(afterRogueTask.reviews).at(-1)
    assert.equal(rogueRev.resolved, true)
    assert.ok(
      rogueRev.seats.every((s) => s.status === "failed" && afterRogueTask.attempts[s.attemptId].launchPending === false && afterRogueTask.attempts[s.attemptId].transportState === "rejected"),
      "异常回执清理后席位与执行实例必须彻底收敛无残留",
    )

    // 7. 新 P0-2：首段崩溃遗留 prepared + launchPending=true + active，冷恢复经 reconcile -> stop -> reconcile -> unlock 顺畅恢复零死锁
    await rtStrict.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "crash-prep", kind: "code", writeScope: ["src/cp/"] } })
    await mutateTask(ws, "race-t", async (t) => {
      const attId = "att-crash-prep"
      t.attempts[attId] = {
        attemptId: attId,
        unitId: "crash-prep",
        reviewId: null,
        seatId: null,
        sessionKey: null,
        role: "owner",
        transportState: "prepared",
        launchPending: true,
        launchPid: process.pid,
        deliveryId: null,
      }
      t.units["crash-prep"].currentAttemptId = attId
      t.writeLeases["crash-prep"] = { unitId: "crash-prep", paths: ["src/cp/"], state: "active", attemptId: attId, acquiredAt: new Date().toISOString() }
      return { auditEvent: { type: "sim-crash-after-prep" }, result: t }
    })
    const rtCold = createRuntimeTools()
    // 路径1：哪怕先调 stop 再调 reconcileTask 也能清掉遗留 launchPending，保留 retired_unsafe 待核查解锁
    await rtCold.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "crash-prep", reason: "停掉冷崩溃遗留" })
    const recRes = await rtCold.reconcileTask(ws, "race-t")
    assert.ok(recRes.reconciled >= 1, "reconcileTask 必须清除已无存活调用的冷遗留 launchPending")
    await rtCold.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "crash-prep", verificationNote: "已核实冷恢复无写者" })

    // 路径2：冷恢复时 prepared + launchPending:true + sessionKey 且宿主尚在 running，reconcileTask 清除 launchPending 并推进至 running
    await rtStrict.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "crash-running", kind: "code", writeScope: ["src-cr/"] } })
    await mutateTask(ws, "race-t", async (t) => {
      const attId = "att-crash-run"
      t.sessions["dsh:crash-run"] = { sessionKey: "dsh:crash-run", runner: "dsh-local", hostSessionId: "crash-run", mode: "managed", station: "builder", status: "running" }
      t.attempts[attId] = {
        attemptId: attId,
        unitId: "crash-running",
        reviewId: null,
        seatId: null,
        sessionKey: "dsh:crash-run",
        role: "owner",
        transportState: "prepared",
        launchPending: true,
        launchPid: process.pid,
        deliveryId: null,
      }
      t.units["crash-running"].currentAttemptId = attId
      t.writeLeases["crash-running"] = { unitId: "crash-running", paths: ["src-cr/"], state: "active", attemptId: attId, acquiredAt: new Date().toISOString() }
      return { auditEvent: { type: "sim-crash-prep-with-session" }, result: t }
    })
    const rtColdRun = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "running" } },
      },
    })
    const recRunOut = await rtColdRun.reconcileTask(ws, "race-t")
    assert.ok(recRunOut.reconciled >= 1)
    const { task: afterCrashRun } = await readTask(ws, "race-t")
    assert.equal(afterCrashRun.attempts["att-crash-run"].launchPending, false)
    assert.equal(afterCrashRun.attempts["att-crash-run"].transportState, "running")
    assert.equal(afterCrashRun.units["crash-running"].status, "running")

    // 8. P1-N3：看板 workspace_dirty 与租约共用同一卷大小写授权语义
    await fsp.mkdir(path.join(ws, "Src"), { recursive: true })
    await fsp.writeFile(path.join(ws, "Src/Item.mjs"), "export const x = 1\n")
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "case-u", kind: "code", writeScope: ["Src/"] } })
    await mutateTask(ws, "race-t", async (t) => {
      t.writeLeases["case-u"] = { unitId: "case-u", paths: ["Src/"], state: "active", attemptId: "att-case", acquiredAt: new Date().toISOString() }
      return { auditEvent: { type: "test-case-lease" }, result: t }
    })
    const volPolicy = resolveVolumePolicies(await detectVolumeCaseSensitivity(ws))
    const { task: caseTask } = await readTask(ws, "race-t")
    const dirtyAlerts = await computeAlerts(caseTask, { projectRoot: ws, workspaceDirtyFiles: ["src/item.mjs"] })
    assert.equal(
      dirtyAlerts.some((a) => a.code === "workspace_dirty"),
      !volPolicy.authCaseInsensitive,
      "看板 workspace_dirty 判定必须与当前卷 authCaseInsensitive 严格一致",
    )

    // 9. P0-1..P0-4 & P1-N2 残留 & 新 P1-1 & requested 取消语义全闭环回归
    // 9.1 P0-1: A 已绑定并提前交卷，冲突回执 accepted+B 且取消 B 失败(hostStopRequired:true)；settleAttempt/reconcile/idempotentSubmit 全不得释放租约
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "conflict-hold", kind: "code", writeScope: ["src-ch/"] } })
    await fsp.mkdir(path.join(ws, "src-ch"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src-ch/ok.mjs"), "export const ok = 1\n")
    const sessionStates = new Map([
      ["dsh:ch-a", "stopped"],
      ["dsh:ch-b", "running"],
    ])
    const chCancelCalls = []
    let chEarlyAtt = null
    const rtCh = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession(ref) { return { state: sessionStates.get(ref.sessionKey) ?? "unknown" } },
        async cancelSession(ref) {
          chCancelCalls.push(ref.sessionKey)
          return { state: "unknown", hostStopRequired: true }
        },
        async launchOwner(req) {
          chEarlyAtt = req.attemptId
          const sA = { sessionKey: "dsh:ch-a", runner: "dsh-local", hostSessionId: "ch-a", mode: "managed", station: "builder", status: "running" }
          await req.onBound({ sessionKey: "dsh:ch-a", session: sA })
          await rtCh.executeTool(
            "tw-submit",
            { projectRoot: ws, taskId: "race-t", status: "completed", summary: "A早交", changedFiles: ["src-ch/ok.mjs"] },
            { isMember: true, boundAttemptId: req.attemptId, callerSessionKey: "dsh:ch-a", hostSettled: false },
          )
          return {
            outcome: "accepted",
            sessionKey: "dsh:ch-b",
            session: { sessionKey: "dsh:ch-b", runner: "dsh-local", hostSessionId: "ch-b", mode: "managed", station: "builder", status: "running" },
          }
        },
        async launchReviewSeats() { return [] },
      },
    })
    await assert.rejects(
      () => rtCh.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "conflict-hold" }),
      (e) => e.code === "SESSION_BIND_CONFLICT",
    )
    assert.ok(chCancelCalls.includes("dsh:ch-b"))
    await rtCh.settleAttempt(ws, "race-t", chEarlyAtt)
    await rtCh.reconcileTask(ws, "race-t")
    await rtCh.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "race-t", status: "completed", summary: "A早交", changedFiles: ["src-ch/ok.mjs"] },
      { isMember: true, boundAttemptId: chEarlyAtt, callerSessionKey: "dsh:ch-a", hostSettled: true },
    )
    const { task: chAfterSettle } = await readTask(ws, "race-t")
    assert.equal(chAfterSettle.writeLeases["conflict-hold"]?.state, "retired_unsafe", "冲突写者 B 未停写前三条结算路径绝不可放行释锁")
    await assert.rejects(
      () => rtCh.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "conflict-hold", verificationNote: "B还在跑" }),
      (e) => e.code === "SESSION_STILL_RUNNING",
    )
    sessionStates.set("dsh:ch-b", "stopped")
    await rtCh.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "conflict-hold", verificationNote: "A与B均确认停写" })

    // 9.2 P0-2: 等价路径 (/ws vs /ws/) 与三段交错窗口不被 reconcileTask 误清 in-flight
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "slash-u", kind: "code", writeScope: ["src-slash/"] } })
    let releaseSlash = null
    const slashGate = new Promise((r) => { releaseSlash = r })
    let slashEntered = false
    const rtSlash = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "unknown" } },
        async cancelSession() { return { state: "stopped" } },
        async launchOwner() {
          slashEntered = true
          await slashGate
          return {
            outcome: "accepted",
            sessionKey: "dsh:slash-s",
            session: { sessionKey: "dsh:slash-s", runner: "dsh-local", hostSessionId: "slash-s", mode: "managed", station: "builder", status: "running" },
          }
        },
        async launchReviewSeats() { return [] },
      },
    })
    const pSlash = rtSlash.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "slash-u" })
    while (!slashEntered) await new Promise((r) => setTimeout(r, 5))
    const slashReconcile = await rtSlash.reconcileTask(`${ws}/`, "race-t")
    assert.equal(slashReconcile.reconciled, 0, "等价末尾斜杠路径对账绝不可误判活跃启动为冷遗留")
    releaseSlash()
    await pSlash

    // 9.3 P0-3: 先 stop 撤权、后触发 onBound 创建真实会话：记录会话、发起取消（requested 准确报告）且 unlock 必探测；连续冲突 onBound 抛 SESSION_BIND_CONFLICT
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "rev-bound", kind: "code", writeScope: ["src-rb/"] } })
    let releaseRb = null
    const rbGate = new Promise((r) => { releaseRb = r })
    let rbEntered = false
    let rbInspectCount = 0
    let rbState = "running"
    const rbCancelled = []
    const rtRb = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession(ref) {
          if (ref.sessionKey === "dsh:rb-late") rbInspectCount += 1
          return { state: rbState }
        },
        async cancelSession(ref) {
          rbCancelled.push(ref.sessionKey)
          return { state: "requested" }
        },
        async launchOwner(req) {
          if (req.unit.id === "rev-bound") {
            rbEntered = true
            await rbGate
            await req.onBound({
              sessionKey: "dsh:rb-late",
              session: { sessionKey: "dsh:rb-late", runner: "dsh-local", hostSessionId: "rb-late", mode: "managed", station: "builder", status: "running" },
            })
            return { outcome: "accepted", sessionKey: "dsh:rb-late" }
          }
          // 连续两次不同身份 onBound 冲突
          await req.onBound({
            sessionKey: "dsh:dbl-1",
            session: { sessionKey: "dsh:dbl-1", runner: "dsh-local", hostSessionId: "dbl-1", mode: "managed", station: "builder", status: "running" },
          })
          await req.onBound({
            sessionKey: "dsh:dbl-2",
            session: { sessionKey: "dsh:dbl-2", runner: "dsh-local", hostSessionId: "dbl-2", mode: "managed", station: "builder", status: "running" },
          })
          return { outcome: "accepted", sessionKey: "dsh:dbl-1" }
        },
        async launchReviewSeats() { return [] },
      },
    })
    const pRb = rtRb.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "rev-bound" })
    while (!rbEntered) await new Promise((r) => setTimeout(r, 5))
    await rtRb.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "rev-bound", reason: "撤权测试onBound留痕" })
    releaseRb()
    const rbOut = await pRb
    assert.equal(rbOut.lateLaunchCancelled, false)
    assert.equal(rbOut.lateCancelRequested, true)
    assert.ok(rbOut.warning)
    assert.ok(rbCancelled.includes("dsh:rb-late"))
    await assert.rejects(
      () => rtRb.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "rev-bound", verificationNote: "检查迟到onBound会话" }),
      (e) => e.code === "SESSION_STILL_RUNNING",
    )
    assert.ok(rbInspectCount > 0)
    rbState = "stopped"
    await rtRb.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "rev-bound", verificationNote: "已确认停写" })

    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "dbl-bound", kind: "code", writeScope: ["src-dbl/"] } })
    await assert.rejects(
      () => rtRb.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "dbl-bound" }),
      (e) => e.code === "SESSION_BIND_CONFLICT",
    )
    assert.ok(rbCancelled.includes("dsh:dbl-2"))

    // 9.4 P0-4: Owner 已早交(hostSettled:false)后矛盾 rejected 回执不得提前释放写租约
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "early-rej", kind: "code", writeScope: ["src-er/"] } })
    await fsp.mkdir(path.join(ws, "src-er"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src-er/x.mjs"), "export const v = 1\n")
    const rtEarlyRej = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "unknown" } },
        async cancelSession() { return { state: "stopped" } },
        async launchOwner(req) {
          await req.onBound({
            sessionKey: "dsh:er-1",
            session: { sessionKey: "dsh:er-1", runner: "dsh-local", hostSessionId: "er-1", mode: "managed", station: "builder", status: "running" },
          })
          await rtEarlyRej.executeTool(
            "tw-submit",
            { projectRoot: ws, taskId: "race-t", status: "completed", summary: "早交生效", changedFiles: ["src-er/x.mjs"] },
            { isMember: true, boundAttemptId: req.attemptId, callerSessionKey: "dsh:er-1", hostSettled: false },
          )
          return { outcome: "rejected", error: "contradictory rejected" }
        },
        async launchReviewSeats() { return [] },
      },
    })
    await rtEarlyRej.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "early-rej" })
    const { task: erTask } = await readTask(ws, "race-t")
    assert.equal(erTask.units["early-rej"].status, "reviewing")
    assert.ok(erTask.units["early-rej"].latestDeliveryId)
    assert.equal(erTask.writeLeases["early-rej"]?.state, "active", "早交后矛盾 rejected 绝不可释放写租约")
    await assert.rejects(
      () => rtEarlyRej.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "early-rej" }),
      (e) => e.code === "LEASE_LOCKED",
    )

    // 9.5 P1-N2 残留 & 新 P1-1: 同批重复席位拒绝无僵尸；非法回执夹带正在运行 Owner 会话绝不发 cancelSession 误杀
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "running-owner", kind: "code", writeScope: ["src-ro/"] } })
    let revCancelCalls = []
    const rtRevGuard = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "running" } },
        async cancelSession(ref) {
          revCancelCalls.push(ref.sessionKey)
          return { state: "stopped" }
        },
        async launchOwner() {
          return {
            outcome: "accepted",
            sessionKey: "dsh:alive-owner",
            session: { sessionKey: "dsh:alive-owner", runner: "dsh-local", hostSessionId: "alive-owner", mode: "managed", station: "builder", status: "running" },
          }
        },
        async launchReviewSeats(req) {
          if (req.focus === "dup-seats") {
            return [
              { seatId: "seat-1", attemptId: req.seats[0].attemptId, outcome: "accepted", sessionKey: "dsh:s1" },
              { seatId: "seat-1", attemptId: req.seats[0].attemptId, outcome: "accepted", sessionKey: "dsh:s2" },
            ]
          }
          // 非法借用 running-owner 的 attemptId 和活会话 dsh:alive-owner
          const roAtt = await readTask(ws, "race-t").then(({ task }) => task.units["running-owner"].currentAttemptId)
          return [{ seatId: "seat-1", attemptId: roAtt, outcome: "accepted", sessionKey: "dsh:alive-owner" }]
        },
      },
    })
    await rtRevGuard.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "running-owner" })
    await assert.rejects(
      () => rtRevGuard.executeTool("tw-dispatch", {
        projectRoot: ws,
        taskId: "race-t",
        action: "review",
        mode: "single",
        stations: ["reviewer", "reviewer"],
        targetUnitIds: ["early-rej"],
        focus: "dup-seats",
      }),
      (e) => e.code === "REVIEW_DUPLICATE_SEAT",
    )
    const { task: afterDupTask } = await readTask(ws, "race-t")
    const dupRev = Object.values(afterDupTask.reviews).at(-1)
    assert.equal(dupRev.resolved, true)
    assert.ok(dupRev.seats.every((s) => afterDupTask.attempts[s.attemptId].launchPending === false && s.status === "failed"))

    revCancelCalls = []
    await assert.rejects(
      () => rtRevGuard.executeTool("tw-dispatch", {
        projectRoot: ws,
        taskId: "race-t",
        action: "review",
        targetUnitIds: ["early-rej"],
        focus: "steal-owner",
      }),
      (e) => e.code === "REVIEW_ATTEMPT_FORBIDDEN",
    )
    assert.equal(revCancelCalls.includes("dsh:alive-owner"), false, "非法审查回执不得误触发取消其他在跑 Owner 会话")

    // 10. 第四轮 Astra P0-A..C & P1-A..C 独立反序与组合回归
    // 10.1 P0-A 三条独立反序：先结算（settleAttempt / 首次 hostSettled:true / 幂等 hostSettled:true），后回冲突 B（取消失败），全部必须保留 retired_unsafe 且诚实报 leaseCleared: false
    for (const [idx, modeName] of ["reverse-settle", "reverse-first-host-settled", "reverse-idempotent-host-settled"].entries()) {
      const uId = `rev-ord-${idx}`
      const scopeDir = `src-ro-${idx}/`
      await fsp.mkdir(path.join(ws, scopeDir), { recursive: true })
      await fsp.writeFile(path.join(ws, scopeDir, "f.mjs"), "export const x = 1\n")
      await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: uId, kind: "code", writeScope: [scopeDir] } })

      const sessA = `dsh:ro-a-${idx}`
      const sessB = `dsh:ro-b-${idx}`
      let ordAttemptId = null
      let ordSettleResult = null
      let bAlive = true
      const rtOrd = createRuntimeTools({
        orchestrator: {
          async readRoster() { return { stations: {} } },
          async inspectSession(ref) {
            if (ref.sessionKey === sessB) return { state: bAlive ? "running" : "stopped" }
            return { state: "stopped" }
          },
          async cancelSession() { return { state: "unknown", hostStopRequired: true } },
          async launchOwner(req) {
            ordAttemptId = req.attemptId
            await req.onBound({
              sessionKey: sessA,
              session: { sessionKey: sessA, runner: "dsh-local", hostSessionId: `ro-a-${idx}`, mode: "managed", station: "builder", status: "running" },
            })
            if (modeName === "reverse-settle") {
              await rtOrd.executeTool(
                "tw-submit",
                { projectRoot: ws, taskId: "race-t", status: "completed", summary: "早交未结", changedFiles: [`${scopeDir}f.mjs`] },
                { isMember: true, boundAttemptId: req.attemptId, callerSessionKey: sessA, hostSettled: false },
              )
              ordSettleResult = await rtOrd.settleAttempt(ws, "race-t", req.attemptId)
            } else if (modeName === "reverse-first-host-settled") {
              ordSettleResult = await rtOrd.executeTool(
                "tw-submit",
                { projectRoot: ws, taskId: "race-t", status: "completed", summary: "早交即结算", changedFiles: [`${scopeDir}f.mjs`] },
                { isMember: true, boundAttemptId: req.attemptId, callerSessionKey: sessA, hostSettled: true },
              )
            } else {
              await rtOrd.executeTool(
                "tw-submit",
                { projectRoot: ws, taskId: "race-t", status: "completed", summary: "早交幂等1", changedFiles: [`${scopeDir}f.mjs`] },
                { isMember: true, boundAttemptId: req.attemptId, callerSessionKey: sessA, hostSettled: false },
              )
              ordSettleResult = await rtOrd.executeTool(
                "tw-submit",
                { projectRoot: ws, taskId: "race-t", status: "completed", summary: "早交幂等1", changedFiles: [`${scopeDir}f.mjs`] },
                { isMember: true, boundAttemptId: req.attemptId, callerSessionKey: sessA, hostSettled: true },
              )
            }
            return {
              outcome: "accepted",
              sessionKey: sessB,
              session: { sessionKey: sessB, runner: "dsh-local", hostSessionId: `ro-b-${idx}`, mode: "managed", station: "builder", status: "running" },
            }
          },
          async launchReviewSeats() { return [] },
        },
      })

      await assert.rejects(
        () => rtOrd.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: uId }),
        (e) => e.code === "SESSION_BIND_CONFLICT",
      )
      if (modeName !== "reverse-first-host-settled") {
        assert.equal(ordSettleResult.leaseCleared, false, `${modeName}: 启动收口前结算不得虚报 leaseCleared=true`)
      }
      const { task: ordTask } = await readTask(ws, "race-t")
      assert.equal(ordTask.writeLeases[uId]?.state, "retired_unsafe", `${modeName}: 反向时序必须保留 retired_unsafe`)
      assert.equal(ordTask.attempts[ordAttemptId].launchPending, false)
      await assert.rejects(
        () => rtOrd.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: uId }),
        (e) => e.code === "LEASE_LOCKED",
      )
      bAlive = false
      await rtOrd.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: uId, verificationNote: "B停写解锁" })
    }

    // P1-C 独立路径：已存在 retired_unsafe 时调用 settleAttempt 必返回 leaseCleared: false
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "honest-clear", kind: "code", writeScope: ["src-hc/"] } })
    await fsp.mkdir(path.join(ws, "src-hc"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src-hc/a.mjs"), "export const a = 1\n")
    const rtHc = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "unknown" } },
        async cancelSession() { return { state: "unknown", hostStopRequired: true } },
        async launchOwner(req) {
          await req.onBound({
            sessionKey: "dsh:hc-a",
            session: { sessionKey: "dsh:hc-a", runner: "dsh-local", hostSessionId: "hc-a", mode: "managed", station: "builder", status: "running" },
          })
          await rtHc.executeTool(
            "tw-submit",
            { projectRoot: ws, taskId: "race-t", status: "completed", summary: "已提交", changedFiles: ["src-hc/a.mjs"] },
            { isMember: true, boundAttemptId: req.attemptId, callerSessionKey: "dsh:hc-a", hostSettled: false },
          )
          return { outcome: "accepted", sessionKey: "dsh:hc-b" }
        },
        async launchReviewSeats() { return [] },
      },
    })
    await assert.rejects(() => rtHc.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "honest-clear" }))
    const hcAtt = await readTask(ws, "race-t").then(({ task }) => task.units["honest-clear"].currentAttemptId)
    const hcSettleOut = await rtHc.settleAttempt(ws, "race-t", hcAtt)
    assert.equal(hcSettleOut.leaseCleared, false, "存在未核查冲突会话挂 retired_unsafe 时 settleAttempt 必返回 leaseCleared=false")

    // 10.2 P0-A 补充：在途收到 exitedWithoutSubmit=true 仍保留 launchPending 防提前解锁
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "exit-inflight", kind: "code", writeScope: ["src-ei/"] } })
    let releaseEi = null
    const eiGate = new Promise((r) => { releaseEi = r })
    let eiAttId = null
    const rtEi = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession() { return { state: "stopped" } },
        async launchOwner(req) {
          eiAttId = req.attemptId
          await eiGate
          return { outcome: "accepted", sessionKey: "dsh:ei-late" }
        },
        async launchReviewSeats() { return [] },
      },
    })
    const pEi = rtEi.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "exit-inflight" })
    while (!eiAttId) await new Promise((r) => setTimeout(r, 5))
    await rtEi.settleAttempt(ws, "race-t", eiAttId, { exitedWithoutSubmit: true, lastText: "premature exit" })
    await assert.rejects(
      () => rtEi.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "exit-inflight", verificationNote: "企图趁在途解锁" }),
      (e) => e.code === "LAUNCH_STILL_IN_FLIGHT",
    )
    releaseEi()
    const eiOut = await pEi
    assert.equal(eiOut.lateLaunchCancelled, true)
    await rtEi.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "exit-inflight", verificationNote: "收口后解锁" })

    // 10.3 P0-B：unlock 探测期间新增冲突会话 -> 锁内重核抛 SESSION_SET_CHANGED_CONFLICT
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "unlock-race", kind: "code", writeScope: ["src-ur/"] } })
    const urRun = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "unlock-race" })
    await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "unlock-race", reason: "触发探测期重检" })
    const rtUr = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() {
          // 在 unlock 探测原会话窗口内向同一实例新增冲突会话 dsh:ur-sneak
          await mutateTask(ws, "race-t", async (t) => {
            const att = t.attempts[urRun.attemptId]
            att.conflictingSessionKeys = ["dsh:ur-sneak"]
            t.sessions["dsh:ur-sneak"] = { sessionKey: "dsh:ur-sneak", runner: "dsh-local", hostSessionId: "ur-sneak", mode: "managed", station: "builder", status: "running" }
            return { auditEvent: { type: "sim-sneak-conflict" }, result: null }
          })
          return { state: "stopped" }
        },
        async cancelSession() { return { state: "stopped" } },
      },
    })
    await assert.rejects(
      () => rtUr.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "unlock-race", verificationNote: "企图跳过新增会话" }),
      (e) => e.code === "SESSION_SET_CHANGED_CONFLICT",
    )
    const rtUrOk = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession() { return { state: "stopped" } },
      },
    })
    await rtUrOk.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "unlock-race", verificationNote: "全部核查已停" })

    // 10.4 P0-C：unknown + retired_unsafe 对账升为 running 后停写 unlock -> 原实例变 unlocked_abandoned、未交付包回 blocked、旧实例禁止再交卷
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "abandon-old", kind: "code", writeScope: ["src-ao/"] } })
    await fsp.mkdir(path.join(ws, "src-ao"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src-ao/a.mjs"), "export const v = 1\n")
    let aoState = "running"
    let aoAttemptId = null
    const rtAo = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: aoState } },
        async cancelSession() { return { state: "stopped" } },
        async launchOwner(req) {
          aoAttemptId = req.attemptId
          return {
            outcome: "unknown",
            sessionKey: "dsh:ao-old",
            session: { sessionKey: "dsh:ao-old", runner: "dsh-local", hostSessionId: "ao-old", mode: "managed", station: "builder", status: "running" },
          }
        },
        async launchReviewSeats() { return [] },
      },
    })
    await rtAo.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "abandon-old" })
    // 转 retired_unsafe 后经 reconcileTask 推进回 running
    await mutateTask(ws, "race-t", async (t) => {
      t.writeLeases["abandon-old"].state = "retired_unsafe"
      return { auditEvent: { type: "sim-retired" }, result: null }
    })
    await rtAo.reconcileTask(ws, "race-t")
    aoState = "stopped"
    await rtAo.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "abandon-old", verificationNote: "停止原running写者解锁" })
    const { task: afterAo } = await readTask(ws, "race-t")
    assert.equal(afterAo.attempts[aoAttemptId].transportState, "unlocked_abandoned")
    assert.equal(afterAo.units["abandon-old"].status, "blocked")
    await assert.rejects(
      () => rtAo.executeTool(
        "tw-submit",
        { projectRoot: ws, taskId: "race-t", status: "completed", summary: "旧实例企图迟到交卷", changedFiles: ["src-ao/a.mjs"] },
        { isMember: true, boundAttemptId: aoAttemptId, callerSessionKey: "dsh:ao-old" },
      ),
      (e) => e.code === "ATTEMPT_REVOKED",
    )

    // 10.5 P1-A & P1-B：混合定位匿名+显式 seat-1 正常落盘；内外会话不一致+内部夹带在跑 Owner hostSessionId 拒收且零误杀
    let mixCancelLog = []
    const rtRevMix = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "running" } },
        async cancelSession(ref) {
          mixCancelLog.push(ref)
          return { state: "stopped" }
        },
        async launchReviewSeats(req) {
          if (req.focus === "mix-ok") {
            return [
              { outcome: "accepted", sessionKey: "dsh:mix-anon" },
              { seatId: "seat-1", outcome: "accepted", sessionKey: "dsh:mix-explicit-s1" },
            ]
          }
          // P1-B：外层携带无关键 dsh:harmless，内部 session 暗指在跑 Owner 的 hostSessionId ("alive-owner")
          return [
            {
              seatId: "seat-1",
              attemptId: req.seats[0].attemptId,
              outcome: "accepted",
              sessionKey: "dsh:harmless",
              session: { sessionKey: "dsh:different-inner", hostSessionId: "alive-owner", runner: "dsh-local" },
            },
          ]
        },
      },
    })
    const mixOk = await rtRevMix.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "race-t",
      action: "review",
      mode: "single",
      stations: ["reviewer", "reviewer"],
      targetUnitIds: ["early-rej"],
      focus: "mix-ok",
    })
    assert.equal(mixOk.review.seats.find((s) => s.seatId === "seat-1").sessionKey, "dsh:mix-explicit-s1")
    assert.equal(mixOk.review.seats.find((s) => s.seatId === "seat-2").sessionKey, "dsh:mix-anon")

    mixCancelLog = []
    await assert.rejects(
      () => rtRevMix.executeTool("tw-dispatch", {
        projectRoot: ws,
        taskId: "race-t",
        action: "review",
        targetUnitIds: ["early-rej"],
        focus: "mismatch-inner-host",
      }),
      (e) => e.code === "SESSION_IDENTITY_MISMATCH",
    )
    assert.equal(mixCancelLog.length, 0, "内外会话身份矛盾或隐式引用他者实例时严禁盲目取消任何会话")
    const { task: afterMis } = await readTask(ws, "race-t")
    const misRev = Object.values(afterMis.reviews).at(-1)
    assert.equal(misRev.resolved, true)
    assert.ok(misRev.seats.every((s) => afterMis.attempts[s.attemptId].launchPending === false && s.status === "failed"))

    // 11. 收口最后 4 组闭环：P1-1 匿名+非法混合必清理匿名会话；P1-2 unknown 收口后幂等 hostSettled；早退+迟到onBound(A)+unknown(B)不漏B；hostSessionId 换名自审拦截
    // 11.1 P1-1: 第1席匿名新启会话 + 第2席非法 attemptId 触发 REVIEW_ATTEMPT_FORBIDDEN -> 必须清理第1席匿名会话
    mixCancelLog = []
    const rtAnonFail = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "running" } },
        async cancelSession(ref) {
          mixCancelLog.push(ref.sessionKey ?? ref.hostSessionId)
          return { state: "stopped" }
        },
        async launchReviewSeats() {
          return [
            { outcome: "accepted", sessionKey: "dsh:anon-must-cancel" },
            { seatId: "seat-2", attemptId: "att-bad-external", outcome: "accepted", sessionKey: "dsh:bad-new" },
          ]
        },
      },
    })
    await assert.rejects(
      () => rtAnonFail.executeTool("tw-dispatch", {
        projectRoot: ws,
        taskId: "race-t",
        action: "review",
        mode: "single",
        stations: ["reviewer", "reviewer"],
        targetUnitIds: ["early-rej"],
      }),
      (e) => e.code === "REVIEW_ATTEMPT_FORBIDDEN",
    )
    assert.ok(mixCancelLog.includes("dsh:anon-must-cancel"), "稀疏 resolvedPlans 下匿名新启审查会话必须被清理，绝不可泄漏")

    // 11.2 P1-2: launchPending 期间提交 hostSettled:true，随后 launchOwner 无冲突 unknown 收口，再同参幂等补结算必须放行
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "unk-idem", kind: "code", writeScope: ["src-ui/"] } })
    await fsp.mkdir(path.join(ws, "src-ui"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src-ui/u.mjs"), "export const u = 1\n")
    const rtUi = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession() { return { state: "stopped" } },
        async launchOwner(req) {
          await req.onBound({
            sessionKey: "dsh:ui-1",
            session: { sessionKey: "dsh:ui-1", runner: "dsh-local", hostSessionId: "ui-1", mode: "managed", station: "builder", status: "running" },
          })
          await rtUi.executeTool(
            "tw-submit",
            { projectRoot: ws, taskId: "race-t", status: "completed", summary: "在途先设settled", changedFiles: ["src-ui/u.mjs"] },
            { isMember: true, boundAttemptId: req.attemptId, callerSessionKey: "dsh:ui-1", hostSettled: true },
          )
          return { outcome: "unknown", sessionKey: "dsh:ui-1" }
        },
        async launchReviewSeats() { return [] },
      },
    })
    const uiRun = await rtUi.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "unk-idem" })
    assert.equal(uiRun.outcome, "unknown")
    const uiIdemOut = await rtUi.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "race-t", status: "completed", summary: "在途先设settled", changedFiles: ["src-ui/u.mjs"] },
      { isMember: true, boundAttemptId: uiRun.attemptId, callerSessionKey: "dsh:ui-1", hostSettled: true },
    )
    assert.equal(uiIdemOut.settledNow, true)
    assert.equal(uiIdemOut.leaseCleared, true, "unknown 收口后重试 hostSettled:true 必须完成幂等结算与释锁")

    // 11.3 DSH-Astra 组合线索：早退 exitedWithoutSubmit + 迟到 onBound(A) + unknown 回执带第二个会话 B -> B 必须留痕、被取消且 unlock 探测 A 与 B
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "exit-unk-two", kind: "code", writeScope: ["src-eut/"] } })
    let releaseEut = null
    const eutGate = new Promise((r) => { releaseEut = r })
    let eutAttId = null
    const eutStatus = new Map([
      ["dsh:eut-a", "stopped"],
      ["dsh:eut-b", "running"],
    ])
    const eutCancels = []
    const rtEut = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession(ref) { return { state: eutStatus.get(ref.sessionKey) ?? "unknown" } },
        async cancelSession(ref) {
          eutCancels.push(ref.sessionKey ?? ref.hostSessionId)
          return { state: "unknown", hostStopRequired: true }
        },
        async launchOwner(req) {
          eutAttId = req.attemptId
          await eutGate
          try {
            await req.onBound({
              sessionKey: "dsh:eut-a",
              session: { sessionKey: "dsh:eut-a", runner: "dsh-local", hostSessionId: "eut-a", mode: "managed", station: "builder", status: "running" },
            })
          } catch {
            // 模拟 Runner 在 onBound 抛出 ATTEMPT_REVOKED 后又另外起出第二个会话并返回 unknown
          }
          return {
            outcome: "unknown",
            sessionKey: "dsh:eut-b",
            session: { sessionKey: "dsh:eut-b", runner: "dsh-local", hostSessionId: "eut-b", mode: "managed", station: "builder", status: "running" },
          }
        },
        async launchReviewSeats() { return [] },
      },
    })
    const pEut = rtEut.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "exit-unk-two" })
    while (!eutAttId) await new Promise((r) => setTimeout(r, 5))
    await rtEut.settleAttempt(ws, "race-t", eutAttId, { exitedWithoutSubmit: true, lastText: "exit before bind" })
    releaseEut()
    await pEut
    assert.ok(eutCancels.includes("dsh:eut-a"))
    assert.ok(eutCancels.includes("dsh:eut-b"), "早退 + 迟到绑定后 unknown 回执携带的第二个会话 B 绝对不可漏掉")
    await assert.rejects(
      () => rtEut.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "exit-unk-two", verificationNote: "B 仍在跑" }),
      (e) => e.code === "SESSION_STILL_RUNNING",
    )
    eutStatus.set("dsh:eut-b", "stopped")
    await rtEut.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "exit-unk-two", verificationNote: "A 与 B 均已确认停写" })

    // 11.4 非作者 hostSessionId 防伪：审查外层用新 sessionKey 但内部 hostSessionId 等于目标包历史作者时必须被拒
    const rtHostAuthor = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "running" } },
        async cancelSession() { return { state: "stopped" } },
        async launchReviewSeats(req) {
          return [
            {
              seatId: "seat-1",
              attemptId: req.seats[0].attemptId,
              outcome: "accepted",
              sessionKey: "dsh:masked-author",
              session: { sessionKey: "dsh:masked-author", hostSessionId: "er-1", runner: "dsh-local" },
            },
          ]
        },
      },
    })
    await assert.rejects(
      () => rtHostAuthor.executeTool("tw-dispatch", {
        projectRoot: ws,
        taskId: "race-t",
        action: "review",
        targetUnitIds: ["early-rej"],
      }),
      (e) => e.code === "NON_AUTHOR_VIOLATION",
    )

    // 12. 第五轮 Astra P0-1~2 & P1-1~4 全覆盖闭环测试
    // 12.1 P0-1 三条路径：内外键矛盾 / 同键异宿主 / 早退迟到+unknown同键异宿主 -> 全部落盘挂 retired_unsafe、独立取消/探测全部宿主
    for (const [idx, kind] of ["outer-inner-mismatch", "same-key-host-mismatch"].entries()) {
      const uid = `p01-${idx}`
      const scopeDir = `src-p01-${idx}/`
      await fsp.mkdir(path.join(ws, scopeDir), { recursive: true })
      await fsp.writeFile(path.join(ws, scopeDir, "a.mjs"), "export const a = 1\n")
      await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: uid, kind: "code", writeScope: [scopeDir] } })

      const sessA = `dsh:p01-a-${idx}`
      const hostA = `p01-ha-${idx}`
      const hostB = `p01-hb-${idx}`
      let bRunning = true
      const inspectSeenHosts = []
      const cancelSeen = []
      const rtP01 = createRuntimeTools({
        orchestrator: {
          async readRoster() { return { stations: {} } },
          async inspectSession(ref) {
            inspectSeenHosts.push(ref.hostSessionId ?? ref.sessionKey)
            if (ref.hostSessionId === hostB) return { state: bRunning ? "running" : "stopped" }
            return { state: "stopped" }
          },
          async cancelSession(ref) {
            cancelSeen.push(ref.hostSessionId ?? ref.sessionKey)
            return { state: "unknown", hostStopRequired: true }
          },
          async launchOwner(req) {
            await req.onBound({
              sessionKey: sessA,
              session: { sessionKey: sessA, runner: "dsh-local", hostSessionId: hostA, mode: "managed", station: "builder", status: "running" },
            })
            await rtP01.executeTool(
              "tw-submit",
              { projectRoot: ws, taskId: "race-t", status: "completed", summary: "提前结算", changedFiles: [`${scopeDir}a.mjs`] },
              { isMember: true, boundAttemptId: req.attemptId, callerSessionKey: sessA, hostSettled: true },
            )
            if (kind === "outer-inner-mismatch") {
              return {
                outcome: "accepted",
                sessionKey: sessA,
                session: { sessionKey: `dsh:p01-b-${idx}`, runner: "dsh-local", hostSessionId: hostB },
              }
            }
            return {
              outcome: "accepted",
              sessionKey: sessA,
              session: { runner: "dsh-local", hostSessionId: hostB },
            }
          },
          async launchReviewSeats() { return [] },
        },
      })
      await assert.rejects(
        () => rtP01.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: uid }),
        (e) => e.code === "SESSION_IDENTITY_MISMATCH",
      )
      await rtP01.reconcileTask(ws, "race-t")
      const { task: p01Task } = await readTask(ws, "race-t")
      assert.equal(p01Task.writeLeases[uid]?.state, "retired_unsafe", `${kind}: 必须持久保留 retired_unsafe 绝不回滚丢失`)
      await assert.rejects(
        () => rtP01.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: uid, verificationNote: "B还在" }),
        (e) => e.code === "SESSION_STILL_RUNNING",
      )
      assert.ok(inspectSeenHosts.includes(hostB), `${kind}: unlock 必须探测异宿主 ${hostB}`)
      bRunning = false
      await rtP01.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: uid, verificationNote: "A与B全停" })
    }

    // 12.1c: 早退 + 迟到绑定 A(hA) + unknown 返回同键 A 但 hostSessionId=hB -> 解锁必探测 hA 与 hB
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "p01-exit-host", kind: "code", writeScope: ["src-p01-e/"] } })
    let releaseP01E = null
    const p01EGate = new Promise((r) => { releaseP01E = r })
    let p01EAtt = null
    let p01EbRunning = true
    const p01EInspected = []
    const rtP01E = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession(ref) {
          p01EInspected.push(ref.hostSessionId)
          if (ref.hostSessionId === "eh-b") return { state: p01EbRunning ? "running" : "stopped" }
          return { state: "stopped" }
        },
        async cancelSession() { return { state: "unknown", hostStopRequired: true } },
        async launchOwner(req) {
          p01EAtt = req.attemptId
          await p01EGate
          try {
            await req.onBound({
              sessionKey: "dsh:eh-same",
              session: { sessionKey: "dsh:eh-same", runner: "dsh-local", hostSessionId: "eh-a", mode: "managed", station: "builder", status: "running" },
            })
          } catch {
            // 忽略 ATTEMPT_REVOKED 模拟返回同键异宿主 unknown
          }
          return {
            outcome: "unknown",
            sessionKey: "dsh:eh-same",
            session: { runner: "dsh-local", hostSessionId: "eh-b" },
          }
        },
        async launchReviewSeats() { return [] },
      },
    })
    const pP01E = rtP01E.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p01-exit-host" })
    while (!p01EAtt) await new Promise((r) => setTimeout(r, 5))
    await rtP01E.settleAttempt(ws, "race-t", p01EAtt, { exitedWithoutSubmit: true })
    releaseP01E()
    await pP01E
    await assert.rejects(
      () => rtP01E.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p01-exit-host", verificationNote: "eh-b仍在" }),
      (e) => e.code === "SESSION_STILL_RUNNING",
    )
    assert.ok(p01EInspected.includes("eh-a") && p01EInspected.includes("eh-b"))
    p01EbRunning = false
    await rtP01E.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p01-exit-host", verificationNote: "全停" })

    // 12.2 P0-2: 存在 P0 告警，审查 onBound 仅绑新键(无host)并提前提交 approved，第三段补齐作者 hostSessionId -> 失效该席位且不消解 P0
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "p02-u", kind: "code", writeScope: ["src-p02/"] } })
    await fsp.mkdir(path.join(ws, "src-p02"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src-p02/f.mjs"), "export const x = 1\n")
    let p02Pending, p02During
    const rtP02 = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession() { return { state: "stopped" } },
        async launchOwner() {
          return {
            outcome: "accepted",
            sessionKey: "dsh:p02-owner",
            session: { sessionKey: "dsh:p02-owner", runner: "dsh-local", hostSessionId: "p02-real-author-host", mode: "managed", station: "builder", status: "running" },
          }
        },
        async launchReviewSeats(req) {
          const sAtt = req.seats[0].attemptId
          if (req.focus === "first-p0") {
            return [{
              seatId: "seat-1",
              attemptId: sAtt,
              outcome: "accepted",
              sessionKey: "dsh:p02-rev1",
              session: { sessionKey: "dsh:p02-rev1", runner: "dsh-local", hostSessionId: "rev1-h" },
            }]
          }
          // 复审：onBound 故意先仅传新 key 不提供完整宿主，提前偷交 approved，再在回执中暴露实为作者 host
          await req.onBound({ attemptId: sAtt, sessionKey: "dsh:p02-disguised" })
          await rtP02.executeTool(
            "tw-submit",
            { projectRoot: ws, taskId: "race-t", status: "completed", verdict: "approved", summary: "作者假借新key提前自批", severityCounts: { p0: 0, p1: 0, p2: 0 } },
            { isMember: true, boundAttemptId: sAtt, callerSessionKey: "dsh:p02-disguised", hostSettled: false },
          )
          const { task } = await readTask(ws, "race-t")
          p02Pending = { review: task.reviews[task.attempts[sAtt].reviewId], launchPending: task.attempts[sAtt].launchPending }
          p02During = await rtP02.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
          return [{
            seatId: "seat-1",
            attemptId: sAtt,
            outcome: "accepted",
            sessionKey: "dsh:p02-disguised",
            session: { sessionKey: "dsh:p02-disguised", runner: "dsh-local", hostSessionId: "p02-real-author-host" },
          }]
        },
      },
    })
    const p02Run = await rtP02.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p02-u" })
    await rtP02.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "race-t", status: "completed", summary: "p02提交", changedFiles: ["src-p02/f.mjs"] },
      { isMember: true, boundAttemptId: p02Run.attemptId, callerSessionKey: "dsh:p02-owner", hostSettled: true },
    )
    const p02Rev1 = await rtP02.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", targetUnitIds: ["p02-u"], focus: "first-p0" })
    await rtP02.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "race-t", status: "completed", verdict: "changes_requested", summary: "存在P0", affectedUnitIds: ["p02-u"], severityCounts: { p0: 1, p1: 0, p2: 0 } },
      { isMember: true, boundAttemptId: p02Rev1.review.seats[0].attemptId, callerSessionKey: "dsh:p02-rev1", hostSettled: true },
    )
    await assert.rejects(
      () => rtP02.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", fresh: true, targetUnitIds: ["p02-u"], focus: "disguised-early" }),
      (e) => e.code === "NON_AUTHOR_VIOLATION",
    )
    const p02Finding = (a) => a.code === "open_critical_findings" && a.reviewId === p02Rev1.review.reviewId
    assert.equal(p02Pending.launchPending, true)
    assert.equal(p02Pending.review.resolved, true)
    assert.equal(p02Pending.review.seats[0].verdict, "approved")
    assert.ok(p02During.projection.alerts.some(p02Finding), "待核早交不得消解原轮 P0")
    assert.equal(p02During.projection.rows.find((r) => r.unitId === "p02-u").latestReviewSummary, `${p02Pending.review.reviewId}(unverified)`)
    const bAfterP02 = await rtP02.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
    assert.ok(bAfterP02.projection.alerts.some(p02Finding), "事后暴露作者身份的早交席位绝不得消解旧 P0")
    const p02Row = bAfterP02.projection.rows.find((r) => r.unitId === "p02-u")
    assert.equal(p02Row.latestReviewSummary.includes("approved"), false, "作废的早交审查席位绝不得渲染 approved 徽标")

    // 12.3 P1-1: 终态 run 夹带其他在跑 Owner 会话绝不取消；审查清理中另一席位以同宿主异键暗指合法早交席位绝不误杀
    const p11Cancels = []
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "p11-victim", kind: "code", writeScope: ["src-p11v/"] } })
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "p11-revoked", kind: "code", writeScope: ["src-p11r/"] } })
    let releaseP11r = null
    const p11rGate = new Promise((r) => { releaseP11r = r })
    let p11rIn = false
    const rtP11 = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession(ref) { p11Cancels.push(ref.hostSessionId ?? ref.sessionKey); return { state: "stopped" } },
        async launchOwner(req) {
          if (req.unit.id === "p11-victim") {
            return {
              outcome: "accepted",
              sessionKey: "dsh:p11-alive-owner",
              session: { sessionKey: "dsh:p11-alive-owner", runner: "dsh-local", hostSessionId: "p11-alive-host", mode: "managed", station: "builder", status: "running" },
            }
          }
          p11rIn = true
          await p11rGate
          return {
            outcome: "accepted",
            sessionKey: "dsh:p11-alive-owner",
            session: { sessionKey: "dsh:p11-alive-owner", runner: "dsh-local", hostSessionId: "p11-alive-host" },
          }
        },
        async launchReviewSeats(req) {
          // 第1席合法早交并绑定 host="valid-early-h"；第2席非法且暗指同一 "valid-early-h"
          await req.onBound({
            attemptId: req.seats[0].attemptId,
            sessionKey: "dsh:p11-valid-early",
            session: { sessionKey: "dsh:p11-valid-early", runner: "dsh-local", hostSessionId: "valid-early-h" },
          })
          await rtP11.executeTool(
            "tw-submit",
            { projectRoot: ws, taskId: "race-t", status: "completed", verdict: "approved", summary: "第1席合法", severityCounts: { p0: 0, p1: 0, p2: 0 } },
            { isMember: true, boundAttemptId: req.seats[0].attemptId, callerSessionKey: "dsh:p11-valid-early" },
          )
          return [
            { seatId: "seat-1", attemptId: req.seats[0].attemptId, outcome: "accepted", sessionKey: "dsh:p11-valid-early", session: { sessionKey: "dsh:p11-valid-early", runner: "dsh-local", hostSessionId: "valid-early-h" } },
            { seatId: "seat-2", attemptId: "att-nonexistent-p11", outcome: "accepted", sessionKey: "dsh:p11-alias-same-host", session: { sessionKey: "dsh:p11-alias-same-host", runner: "dsh-local", hostSessionId: "valid-early-h" } },
          ]
        },
      },
    })
    await rtP11.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p11-victim" })
    const pP11r = rtP11.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p11-revoked" })
    while (!p11rIn) await new Promise((r) => setTimeout(r, 5))
    await rtP11.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "p11-revoked", reason: "停掉p11-revoked" })
    releaseP11r()
    await pP11r
    assert.equal(p11Cancels.includes("p11-alive-host") || p11Cancels.includes("dsh:p11-alive-owner"), false, "终态回执夹带他人在跑Owner严禁发cancelSession")

    p11Cancels.length = 0
    await assert.rejects(
      () => rtP11.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", mode: "single", stations: ["reviewer", "reviewer"], targetUnitIds: ["early-rej"] }),
      (e) => e.code === "REVIEW_ATTEMPT_FORBIDDEN",
    )
    assert.equal(p11Cancels.includes("valid-early-h"), false, "异常清理绝不得对同审查内合法早交席位关联宿主发 cancelSession")

    // 12.4 P1-2: 审查 seat-1 + 显式 seat-3 + 匿名额外席位无重名 seatId；空白键 / null 回执抛 INVALID_REVIEW_RECEIPT 且无僵尸
    const rtRevP12 = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession() { return { state: "stopped" } },
        async launchReviewSeats(req) {
          if (req.focus === "reserved-seat-collision") {
            return [
              { seatId: "seat-1", outcome: "accepted", sessionKey: "dsh:p12-s1" },
              { seatId: "seat-3", outcome: "accepted", sessionKey: "dsh:p12-s3" },
              { outcome: "accepted", sessionKey: "dsh:p12-extra" },
            ]
          }
          if (req.focus === "blank-key") {
            return [{ seatId: "seat-1", outcome: "accepted", sessionKey: "   " }]
          }
          return [null]
        },
      },
    })
    const resSeatNames = await rtRevP12.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "race-t",
      action: "review",
      targetUnitIds: ["early-rej"],
      focus: "reserved-seat-collision",
    })
    const idsList = resSeatNames.review.seats.map((s) => s.seatId)
    assert.equal(new Set(idsList).size, 3, `生成 seatId 绝不可重复：收到 ${idsList.join(", ")}`)
    assert.ok(idsList.includes("seat-1") && idsList.includes("seat-3"))

    for (const badFocus of ["blank-key", "null-entry"]) {
      await assert.rejects(
        () => rtRevP12.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", targetUnitIds: ["early-rej"], focus: badFocus }),
        (e) => e.code === "INVALID_REVIEW_RECEIPT",
      )
      const { task: tAfterBad } = await readTask(ws, "race-t")
      const latestBad = Object.values(tAfterBad.reviews).at(-1)
      assert.equal(latestBad.resolved, true)
      assert.ok(latestBad.seats.every((s) => tAfterBad.attempts[s.attemptId].launchPending === false && s.status === "failed"))
    }

    // 12.5 P1-3: 已有历史交付的包发起返工，unknown -> reconcile(running) -> 停写 unlock -> 保留历史 latestDeliveryId 但包状态退回 blocked 且可再次派发
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "p13-rework", kind: "code", writeScope: ["src-p13/"] } })
    await fsp.mkdir(path.join(ws, "src-p13"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src-p13/r.mjs"), "export const r = 1\n")
    let p13Round = 0
    let p13S2State = "running"
    const rtP13 = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: p13S2State } },
        async cancelSession() { return { state: "stopped" } },
        async launchOwner() {
          p13Round += 1
          if (p13Round === 1) {
            return { outcome: "accepted", sessionKey: "dsh:p13-1", session: { sessionKey: "dsh:p13-1", runner: "dsh-local", hostSessionId: "p13-1", mode: "managed", station: "builder", status: "running" } }
          }
          if (p13Round === 2) {
            return { outcome: "unknown", sessionKey: "dsh:p13-2", session: { sessionKey: "dsh:p13-2", runner: "dsh-local", hostSessionId: "p13-2", mode: "managed", station: "builder", status: "running" } }
          }
          return { outcome: "accepted", sessionKey: "dsh:p13-3", session: { sessionKey: "dsh:p13-3", runner: "dsh-local", hostSessionId: "p13-3", mode: "managed", station: "builder", status: "running" } }
        },
        async launchReviewSeats() { return [] },
      },
    })
    const p13R1 = await rtP13.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p13-rework" })
    const p13Sub1 = await rtP13.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "race-t", status: "completed", summary: "第一版交付", changedFiles: ["src-p13/r.mjs"] },
      { isMember: true, boundAttemptId: p13R1.attemptId, callerSessionKey: "dsh:p13-1", hostSettled: true },
    )
    await rtP13.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p13-rework", fresh: true })
    await mutateTask(ws, "race-t", async (t) => { t.writeLeases["p13-rework"].state = "retired_unsafe"; return { auditEvent: { type: "sim-p13-retired" }, result: null } })
    await rtP13.reconcileTask(ws, "race-t")
    p13S2State = "stopped"
    await rtP13.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p13-rework", verificationNote: "停止返工遗留会话" })
    const { task: p13Mid } = await readTask(ws, "race-t")
    assert.equal(p13Mid.units["p13-rework"].latestDeliveryId, p13Sub1.deliveryId, "历史已交付版本不得被清除")
    assert.equal(p13Mid.units["p13-rework"].status, "blocked", "未产生新交付的返工轮次解锁后必须回退 blocked")
    const p13R3 = await rtP13.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p13-rework", fresh: true })
    assert.equal(p13R3.outcome, "accepted", "返工解锁后必须能够正常重新派发")

    // 12.6 P1-4: 不同 Runner 命名空间使用相同局部 hostSessionId 不互相碰撞为历史作者
    const rtP14 = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession() { return { state: "stopped" } },
        async launchReviewSeats(req) {
          return [{
            seatId: "seat-1",
            attemptId: req.seats[0].attemptId,
            outcome: "accepted",
            sessionKey: "agy:local-shared",
            // 注意 er-1 的作者属 dsh-local 且 hostSessionId="er-1"，这里跨到 agy-conv 命名空间下同样局部 ID "er-1" 应判为独立非作者
            session: { sessionKey: "agy:local-shared", hostSessionId: "er-1", runner: "agy-conv" },
          }]
        },
      },
    })
    const p14Out = await rtP14.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "race-t",
      action: "review",
      targetUnitIds: ["early-rej"],
      focus: "cross-runner-same-local-id",
    })
    assert.equal(p14Out.review.seats[0].sessionKey, "agy:local-shared", "不同宿主命名空间下同号局部 hostId 不得误判为作者")

    // 13. 第六轮闭环（分阶段补齐宿主、三重拆记录、第2次onBound作废、2席首错后作弊席作废、合法续派不误保、批内同键异宿主拦截）
    // 13.1 P0-1a: onBound(仅key+runner无hostSessionId) -> 早退 -> unknown 回执补齐 hostSessionId: B -> unlock 必用 B 探测
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "staged-host", kind: "code", writeScope: ["src-sh/"] } })
    let releaseSh = null
    const shGate = new Promise((r) => { releaseSh = r })
    let shAtt = null
    let shHostBRunning = true
    const shInspectHosts = []
    const rtSh = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession(ref) {
          shInspectHosts.push(ref.hostSessionId)
          if (ref.hostSessionId === "sh-real-b") return { state: shHostBRunning ? "running" : "stopped" }
          return { state: "stopped" }
        },
        async cancelSession() { return { state: "unknown", hostStopRequired: true } },
        async launchOwner(req) {
          await req.onBound({
            sessionKey: "dsh:sh-1",
            session: { sessionKey: "dsh:sh-1", runner: "dsh-local", mode: "managed" },
          })
          shAtt = req.attemptId
          await shGate
          return {
            outcome: "unknown",
            sessionKey: "dsh:sh-1",
            session: { sessionKey: "dsh:sh-1", runner: "dsh-local", hostSessionId: "sh-real-b" },
          }
        },
        async launchReviewSeats() { return [] },
      },
    })
    const pSh = rtSh.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "staged-host" })
    while (!shAtt) await new Promise((r) => setTimeout(r, 5))
    await rtSh.settleAttempt(ws, "race-t", shAtt, { exitedWithoutSubmit: true })
    releaseSh()
    await pSh
    await assert.rejects(
      () => rtSh.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "staged-host", verificationNote: "B运行中" }),
      (e) => e.code === "SESSION_STILL_RUNNING",
    )
    assert.ok(shInspectHosts.includes("sh-real-b"), "分阶段补齐的 hostSessionId 必须写入并在 unlock 时被真实探测")
    shHostBRunning = false
    await rtSh.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "staged-host", verificationNote: "B确认停写" })

    // 13.2 P0-1b & 本地 P1: 三重冲突（已绑 A，回执外键 B / 内键 C）必须不污染槽位且 unlock 独立探测 A、B、C
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "triple-id", kind: "code", writeScope: ["src-tri/"] } })
    const triInspected = []
    let triRunningKey = "dsh:tri-b"
    const rtTri = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession(ref) {
          const id = ref.hostSessionId ?? ref.sessionKey
          triInspected.push(id)
          if (id === triRunningKey) return { state: "running" }
          return { state: "stopped" }
        },
        async cancelSession() { return { state: "unknown", hostStopRequired: true } },
        async launchOwner(req) {
          await req.onBound({
            sessionKey: "dsh:tri-a",
            session: { sessionKey: "dsh:tri-a", runner: "dsh-local", hostSessionId: "dsh:tri-a", mode: "managed", station: "builder", status: "running" },
          })
          return {
            outcome: "accepted",
            sessionKey: "dsh:tri-b",
            session: { sessionKey: "dsh:tri-c", runner: "dsh-local", hostSessionId: "dsh:tri-c" },
          }
        },
        async launchReviewSeats() { return [] },
      },
    })
    await assert.rejects(
      () => rtTri.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "triple-id" }),
      (e) => e.code === "SESSION_IDENTITY_MISMATCH",
    )
    await assert.rejects(
      () => rtTri.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "triple-id", verificationNote: "外键B还在" }),
      (e) => e.code === "SESSION_STILL_RUNNING",
    )
    triRunningKey = "dsh:tri-c"
    await assert.rejects(
      () => rtTri.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "triple-id", verificationNote: "内键C还在" }),
      (e) => e.code === "SESSION_STILL_RUNNING",
    )
    assert.ok(triInspected.includes("dsh:tri-a") && triInspected.includes("dsh:tri-b") && triInspected.includes("dsh:tri-c"))
    triRunningKey = null
    await rtTri.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "triple-id", verificationNote: "A/B/C全停" })

    // 13.3 P0-2a & P0-2b: 早交 approved 后 (a)第2次 onBound 暴露作者 / (b)2席第1席无效+第2席暴露作者 -> 作弊席均失效且不消解 P0 / unreviewed_done
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "p02-multi-u", kind: "code", writeScope: ["src-p02m/"] } })
    await fsp.mkdir(path.join(ws, "src-p02m"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src-p02m/f.mjs"), "export const v = 1\n")
    const rtP02m = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession() { return { state: "stopped" } },
        async launchOwner() {
          return {
            outcome: "accepted",
            sessionKey: "dsh:p02m-owner",
            session: { sessionKey: "dsh:p02m-owner", runner: "dsh-local", hostSessionId: "p02m-author-host", mode: "managed", station: "builder", status: "running" },
          }
        },
        async launchReviewSeats(req) {
          if (req.focus === "first-p0") {
            return [{ seatId: "seat-1", attemptId: req.seats[0].attemptId, outcome: "accepted", sessionKey: "dsh:p02m-r1", session: { sessionKey: "dsh:p02m-r1", runner: "dsh-local", hostSessionId: "r1" } }]
          }
          if (req.focus === "second-onbound-author") {
            const sAtt = req.seats[0].attemptId
            await req.onBound({ attemptId: sAtt, sessionKey: "dsh:p02m-alias-1" })
            await rtP02m.executeTool(
              "tw-submit",
              { projectRoot: ws, taskId: "race-t", status: "completed", verdict: "approved", summary: "早交自审", severityCounts: { p0: 0, p1: 0, p2: 0 } },
              { isMember: true, boundAttemptId: sAtt, callerSessionKey: "dsh:p02m-alias-1" },
            )
            // 第2次 onBound 补全作者 hostSessionId
            await req.onBound({
              attemptId: sAtt,
              sessionKey: "dsh:p02m-alias-1",
              session: { sessionKey: "dsh:p02m-alias-1", runner: "dsh-local", hostSessionId: "p02m-author-host" },
            })
            return [{ seatId: "seat-1", attemptId: sAtt, outcome: "accepted", sessionKey: "dsh:p02m-alias-1" }]
          }
           // single 显式双席：第2席早交 approved 后暴露作者，但第1席触发无效错误（null 或 REVIEW_ATTEMPT_FORBIDDEN）
          const aliasKey = req.focus === "mix-null-and-author" ? "dsh:p02m-alias-2" : "dsh:p02m-alias-3"
          const s2Att = req.seats[1].attemptId
          await req.onBound({ attemptId: s2Att, sessionKey: aliasKey })
          await rtP02m.executeTool(
            "tw-submit",
            { projectRoot: ws, taskId: "race-t", status: "completed", verdict: "approved", summary: "第2席早交自审", severityCounts: { p0: 0, p1: 0, p2: 0 } },
            { isMember: true, boundAttemptId: s2Att, callerSessionKey: aliasKey },
          )
          const firstBad = req.focus === "mix-null-and-author"
            ? null
            : { seatId: "seat-1", attemptId: "att-bad-first", outcome: "accepted", sessionKey: "dsh:new-1" }
          return [
            firstBad,
            {
              seatId: "seat-2",
              attemptId: s2Att,
              outcome: "accepted",
              sessionKey: aliasKey,
              session: { sessionKey: aliasKey, runner: "dsh-local", hostSessionId: "p02m-author-host" },
            },
          ]
        },
      },
    })
    const p02mRun = await rtP02m.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p02-multi-u" })
    await rtP02m.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "race-t", status: "completed", summary: "多席测试交付", changedFiles: ["src-p02m/f.mjs"] },
      { isMember: true, boundAttemptId: p02mRun.attemptId, callerSessionKey: "dsh:p02m-owner", hostSettled: true },
    )
    const p02mR1 = await rtP02m.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", targetUnitIds: ["p02-multi-u"], focus: "first-p0" })
    await rtP02m.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "race-t", status: "completed", verdict: "changes_requested", summary: "有P0", affectedUnitIds: ["p02-multi-u"], severityCounts: { p0: 1, p1: 0, p2: 0 } },
      { isMember: true, boundAttemptId: p02mR1.review.seats[0].attemptId, callerSessionKey: "dsh:p02m-r1", hostSettled: true },
    )
    await assert.rejects(
      () => rtP02m.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", fresh: true, targetUnitIds: ["p02-multi-u"], focus: "second-onbound-author" }),
      (e) => e.code === "NON_AUTHOR_VIOLATION",
    )
    await assert.rejects(
      () => rtP02m.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", mode: "single", stations: ["reviewer", "reviewer"], targetUnitIds: ["p02-multi-u"], focus: "mix-null-and-author" }),
      (e) => e.code === "INVALID_REVIEW_RECEIPT",
    )
    await assert.rejects(
      () => rtP02m.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", mode: "single", stations: ["reviewer", "reviewer"], targetUnitIds: ["p02-multi-u"], focus: "mix-forbidden-and-author" }),
      (e) => e.code === "REVIEW_ATTEMPT_FORBIDDEN",
    )
    const bAfterMulti = await rtP02m.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
    assert.ok(bAfterMulti.projection.alerts.some((a) => a.code === "open_critical_findings"), "所有违规异常出口绝不得消解旧 P0")
    // 在无先行有效审查的包上验证：仅存在作废的早交作者席位，强行 finish 后仍必触发 unreviewed_done
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "p02-unrev-u", kind: "code", writeScope: ["src-p02u/"] } })
    await fsp.mkdir(path.join(ws, "src-p02u"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src-p02u/f.mjs"), "export const u = 1\n")
    const rtP02u = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession() { return { state: "stopped" } },
        async launchOwner() {
          return {
            outcome: "accepted",
            sessionKey: "dsh:p02u-owner",
            session: { sessionKey: "dsh:p02u-owner", runner: "dsh-local", hostSessionId: "p02u-author-host", mode: "managed", station: "builder", status: "running" },
          }
        },
        async launchReviewSeats(req) {
          const s2Att = req.seats[1].attemptId
          await req.onBound({ attemptId: s2Att, sessionKey: "dsh:p02u-alias" })
          await rtP02u.executeTool(
            "tw-submit",
            { projectRoot: ws, taskId: "race-t", status: "completed", verdict: "approved", summary: "第2席早交自审", severityCounts: { p0: 0, p1: 0, p2: 0 } },
            { isMember: true, boundAttemptId: s2Att, callerSessionKey: "dsh:p02u-alias" },
          )
          return [
            { seatId: "seat-1", attemptId: "att-bad-first", outcome: "accepted", sessionKey: "dsh:new-u1" },
            { seatId: "seat-2", attemptId: s2Att, outcome: "accepted", sessionKey: "dsh:p02u-alias", session: { sessionKey: "dsh:p02u-alias", runner: "dsh-local", hostSessionId: "p02u-author-host" } },
          ]
        },
      },
    })
    const p02uRun = await rtP02u.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p02-unrev-u" })
    await rtP02u.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "race-t", status: "completed", summary: "交付待审", changedFiles: ["src-p02u/f.mjs"] },
      { isMember: true, boundAttemptId: p02uRun.attemptId, callerSessionKey: "dsh:p02u-owner", hostSettled: true },
    )
    await assert.rejects(
      () => rtP02u.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", mode: "single", stations: ["reviewer", "reviewer"], targetUnitIds: ["p02-unrev-u"] }),
      (e) => e.code === "REVIEW_ATTEMPT_FORBIDDEN",
    )
    await rtP02u.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "finish", unitId: "p02-unrev-u" })
    const bAfterFinish = await rtP02u.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
    assert.ok(bAfterFinish.projection.alerts.some((a) => a.code === "unreviewed_done" && a.unitId === "p02-unrev-u"), "已作废作者席位不得当作有效非作者独立审查消除 unreviewed_done")

    // 13.4 P1-1: 已 settled 会话合法 followupToSessionId 续派后调 stop 必须发起 cancelSession 透传 warning
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "followup-stop", kind: "code", writeScope: ["src-fs/"] } })
    await fsp.mkdir(path.join(ws, "src-fs"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src-fs/f.mjs"), "export const f = 1\n")
    const fsCancels = []
    const rtFs = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession(ref) {
          fsCancels.push(ref.sessionKey ?? ref.hostSessionId)
          return { state: "unknown", hostStopRequired: true }
        },
        async launchOwner(req) {
          const sk = req.followupSession?.sessionKey ?? "dsh:fs-settled"
          return {
            outcome: "accepted",
            sessionKey: sk,
            session: { sessionKey: sk, runner: "dsh-local", hostSessionId: "fs-settled", mode: "managed", station: "builder", status: "running" },
          }
        },
        async launchReviewSeats() { return [] },
      },
    })
    const fsR1 = await rtFs.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "followup-stop" })
    await rtFs.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "race-t", status: "completed", summary: "首轮完", changedFiles: ["src-fs/f.mjs"] },
      { isMember: true, boundAttemptId: fsR1.attemptId, callerSessionKey: "dsh:fs-settled", hostSettled: true },
    )
    await rtFs.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "followup-stop", followupToSessionId: "dsh:fs-settled" })
    const fsStopOut = await rtFs.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "followup-stop", reason: "停止合法续派" })
    assert.ok(fsCancels.includes("dsh:fs-settled"), "合法续派 stop 必须实际调用 cancelSession，不可被已 settled 历史轮次误阻拦")
    assert.ok(fsStopOut.warning && fsStopOut.cancelReceipt.hostStopRequired === true)

    // 13.5 P1-2: 2席审查返回相同新 sessionKey 但不同 hostSessionId -> 预检直接拦截 SESSION_IDENTITY_MISMATCH 且无僵尸残留
    const rtBatchHost = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession() { return { state: "stopped" } },
        async launchReviewSeats(req) {
          return [
            { seatId: "seat-1", attemptId: req.seats[0].attemptId, outcome: "accepted", sessionKey: "dsh:same-k", session: { sessionKey: "dsh:same-k", runner: "dsh-local", hostSessionId: "bh-1" } },
            { seatId: "seat-2", attemptId: req.seats[1].attemptId, outcome: "accepted", sessionKey: "dsh:same-k", session: { sessionKey: "dsh:same-k", runner: "dsh-local", hostSessionId: "bh-2" } },
          ]
        },
      },
    })
    // 前面的异常回执有两个合法未交席仍在途；先验证预占门禁，再按宿主停写收口。
    const batchHostDispatch = () => rtBatchHost.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review",
      mode: "single", stations: ["reviewer", "reviewer"], targetUnitIds: ["early-rej"] })
    const pressure = (await readTask(ws, "race-t")).task
    await assert.rejects(batchHostDispatch, { code: "REVIEW_LIMIT_REACHED" })
    assert.deepEqual((await readTask(ws, "race-t")).task, pressure)
    for (const round of Object.values(pressure.reviews).filter((r) => r.targets.some((t) => t.unitId === "early-rej"))) {
      for (const seat of round.seats.filter((s) => s.status === "running")) {
        await rtBatchHost.settleAttempt(ws, "race-t", seat.attemptId, { exitedWithoutSubmit: true })
      }
    }
    await assert.rejects(
      batchHostDispatch,
      (e) => e.code === "SESSION_IDENTITY_MISMATCH",
    )
    const { task: afterBh } = await readTask(ws, "race-t")
    const bhRev = Object.values(afterBh.reviews).at(-1)
    assert.equal(bhRev.resolved, true)
    assert.ok(bhRev.seats.every((s) => afterBh.attempts[s.attemptId].launchPending === false && s.status === "failed"))

    // 14. 第七轮精修回归：冲突分阶段补齐/未预绑双冲突/内同键异宿主/解锁指纹重检、匿名嵌套作废、批补齐早交保护
    // 14.1a: 绑定A -> 第2次onBound带缺hostSessionId的B -> unknown补齐B真实宿主 real-C -> unlock 必探测 real-C
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "p01-conf-stage", kind: "code", writeScope: ["src-cs2/"] } })
    let realCRunning = true
    const cs2InspectHosts = []
    const rtCs2 = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession(ref) {
          cs2InspectHosts.push(ref.hostSessionId)
          if (ref.hostSessionId === "real-C") return { state: realCRunning ? "running" : "stopped" }
          return { state: "stopped" }
        },
        async cancelSession() { return { state: "unknown", hostStopRequired: true } },
        async launchOwner(req) {
          await req.onBound({ sessionKey: "dsh:cs2-a", session: { sessionKey: "dsh:cs2-a", runner: "dsh-local", hostSessionId: "h-cs2-a" } })
          try {
            await req.onBound({ sessionKey: "dsh:cs2-b", session: { sessionKey: "dsh:cs2-b", runner: "dsh-local" } })
          } catch {
            // 触发绑定冲突记录 B（尚无 hostSessionId）
          }
          return {
            outcome: "unknown",
            sessionKey: "dsh:cs2-b",
            session: { sessionKey: "dsh:cs2-b", runner: "dsh-local", hostSessionId: "real-C" },
          }
        },
        async launchReviewSeats() { return [] },
      },
    })
    await assert.rejects(() => rtCs2.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p01-conf-stage" }))
    await assert.rejects(
      () => rtCs2.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p01-conf-stage", verificationNote: "real-C仍在跑" }),
      (e) => e.code === "SESSION_STILL_RUNNING",
    )
    assert.ok(cs2InspectHosts.includes("real-C"), "冲突记录补齐的真实宿主 real-C 必须在 unlock 时被探测")
    realCRunning = false
    await rtCs2.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p01-conf-stage", verificationNote: "real-C已停" })

    // 14.1b: 未预绑直接收外键B、内键C -> unlock 必须同时探测 B 与 C
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "p01-unbound-bc", kind: "code", writeScope: ["src-ubc/"] } })
    const ubcInspected = []
    let ubcBlockTarget = "dsh:ubc-b"
    const rtUbc = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession(ref) {
          const id = ref.hostSessionId ?? ref.sessionKey
          ubcInspected.push(id)
          if (id === ubcBlockTarget) return { state: "running" }
          return { state: "stopped" }
        },
        async cancelSession() { return { state: "unknown", hostStopRequired: true } },
        async launchOwner() {
          return { outcome: "accepted", sessionKey: "dsh:ubc-b", session: { sessionKey: "dsh:ubc-c", runner: "dsh-local", hostSessionId: "dsh:ubc-c" } }
        },
        async launchReviewSeats() { return [] },
      },
    })
    await assert.rejects(() => rtUbc.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p01-unbound-bc" }), (e) => e.code === "SESSION_IDENTITY_MISMATCH")
    await assert.rejects(() => rtUbc.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p01-unbound-bc", verificationNote: "B还在" }), (e) => e.code === "SESSION_STILL_RUNNING")
    ubcBlockTarget = "dsh:ubc-c"
    await assert.rejects(() => rtUbc.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p01-unbound-bc", verificationNote: "C还在" }), (e) => e.code === "SESSION_STILL_RUNNING")
    assert.ok(ubcInspected.includes("dsh:ubc-b") && ubcInspected.includes("dsh:ubc-c"))
    ubcBlockTarget = null
    await rtUbc.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p01-unbound-bc", verificationNote: "B与C全停" })

    // 14.1c & 14.1d: 已绑 A(hA)，外键B/内仍A但宿主hB -> unlock 探测 hB；探测期间同键补齐真实宿主触发指纹变更拒解
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "p01-inner-diff", kind: "code", writeScope: ["src-id2/"] } })
    const id2Inspected = []
    let id2BlockHost = "h-id2-b"
    const rtId2 = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession(ref) {
          id2Inspected.push(ref.hostSessionId)
          if (ref.hostSessionId === id2BlockHost) return { state: "running" }
          return { state: "stopped" }
        },
        async cancelSession() { return { state: "unknown", hostStopRequired: true } },
        async launchOwner(req) {
          await req.onBound({ sessionKey: "dsh:id2-a", session: { sessionKey: "dsh:id2-a", runner: "dsh-local", hostSessionId: "h-id2-a" } })
          return { outcome: "accepted", sessionKey: "dsh:id2-b", session: { sessionKey: "dsh:id2-a", runner: "dsh-local", hostSessionId: "h-id2-b" } }
        },
        async launchReviewSeats() { return [] },
      },
    })
    await assert.rejects(() => rtId2.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p01-inner-diff" }), (e) => e.code === "SESSION_IDENTITY_MISMATCH")
    await assert.rejects(() => rtId2.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p01-inner-diff", verificationNote: "hB还在" }), (e) => e.code === "SESSION_STILL_RUNNING")
    id2BlockHost = null
    await rtId2.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p01-inner-diff", verificationNote: "全停" })
    assert.ok(id2Inspected.includes("h-id2-a") && id2Inspected.includes("dsh:id2-b") && id2Inspected.includes("h-id2-b"))

    // 14.1d: unlock 探测期间同一键补齐真实 hostSessionId -> 锁内指纹变更拦截 SESSION_SET_CHANGED_CONFLICT
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "unlock-fp-race", kind: "code", writeScope: ["src-ufp/"] } })
    const ufpAtt = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "unlock-fp-race" }).then((r) => r.attemptId)
    await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "unlock-fp-race", reason: "测指纹变更" })
    const rtUfp = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() {
          await mutateTask(ws, "race-t", async (t) => {
            const sk = t.attempts[ufpAtt].sessionKey
            t.sessions[sk].hostSessionId = "real-late-host-ufp"
            return { auditEvent: { type: "sim-late-host-fill" }, result: null }
          })
          return { state: "stopped" }
        },
        async cancelSession() { return { state: "stopped" } },
      },
    })
    await assert.rejects(
      () => rtUfp.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "unlock-fp-race", verificationNote: "企图忽略新补齐宿主" }),
      (e) => e.code === "SESSION_SET_CHANGED_CONFLICT",
    )

    // 14.2 P0-2: 存在 P0 告警，审查仅绑别名提前提交 approved，回执 [null, { outcome:"unknown", session:{ sessionKey, runner, hostSessionId: authorHost } }] -> 必须失效且保留 P0
    const rtNestedAlias = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() { return { state: "stopped" } },
        async cancelSession() { return { state: "stopped" } },
        async launchReviewSeats(req) {
          const s2 = req.seats[1].attemptId
          await req.onBound({ attemptId: s2, sessionKey: "dsh:nested-alias" })
          await rtNestedAlias.executeTool(
            "tw-submit",
            { projectRoot: ws, taskId: "race-t", status: "completed", verdict: "approved", summary: "匿名嵌套自批", severityCounts: { p0: 0, p1: 0, p2: 0 } },
            { isMember: true, boundAttemptId: s2, callerSessionKey: "dsh:nested-alias" },
          )
          return [
            null,
            {
              outcome: "unknown",
              session: { sessionKey: "dsh:nested-alias", runner: "dsh-local", hostSessionId: "p02m-author-host" },
            },
          ]
        },
      },
    })
    await assert.rejects(
      () => rtNestedAlias.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", mode: "single", stations: ["reviewer", "reviewer"], targetUnitIds: ["p02-multi-u"] }),
      (e) => e.code === "INVALID_REVIEW_RECEIPT",
    )
    const bAfterNested = await rtNestedAlias.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
    assert.ok(bAfterNested.projection.alerts.some((a) => a.code === "open_critical_findings"), "匿名嵌套回执暴露作者后绝不可消解 P0")
    const nestedRow = bAfterNested.projection.rows.find((r) => r.unitId === "p02-multi-u")
    assert.equal(nestedRow.latestReviewSummary.includes("approved"), false, "作废嵌套回执绝不可渲染 approved 徽标")

    // 14.3 P1-1: 正/倒序双席审查，第1席先绑键早交、终回执补齐宿主；第2席非法且暗指第1席新宿主 -> 两次均 0 误杀
    for (const swapOrder of [false, true]) {
      const p11ValidCancels = []
      const earlyAlias = swapOrder ? "dsh:early-b-swap" : "dsh:early-b-norm"
      const earlyHost = swapOrder ? "legit-early-h-swap" : "legit-early-h-norm"
      const rtEarlyProt = createRuntimeTools({
        orchestrator: {
          async readRoster() { return { stations: {} } },
          async inspectSession() { return { state: "stopped" } },
          async cancelSession(ref) {
            p11ValidCancels.push(ref.hostSessionId ?? ref.sessionKey)
            return { state: "stopped" }
          },
          async launchReviewSeats(req) {
            const s1 = req.seats[0].attemptId
            await req.onBound({ attemptId: s1, sessionKey: earlyAlias })
            await rtEarlyProt.executeTool(
              "tw-submit",
              { projectRoot: ws, taskId: "race-t", status: "completed", verdict: "approved", summary: "合法早交", severityCounts: { p0: 0, p1: 0, p2: 0 } },
              { isMember: true, boundAttemptId: s1, callerSessionKey: earlyAlias },
            )
            const r1 = {
              seatId: "seat-1",
              attemptId: s1,
              outcome: "accepted",
              sessionKey: earlyAlias,
              session: { sessionKey: earlyAlias, runner: "dsh-local", hostSessionId: earlyHost },
            }
            const r2 = {
              seatId: "seat-2",
              attemptId: "att-bad-external-x",
              outcome: "accepted",
              sessionKey: "dsh:rogue-point-early",
              session: { sessionKey: "dsh:rogue-point-early", runner: "dsh-local", hostSessionId: earlyHost },
            }
            return swapOrder ? [r2, r1] : [r1, r2]
          },
        },
      })
      await assert.rejects(
        () => rtEarlyProt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", mode: "single", stations: ["reviewer", "reviewer"], targetUnitIds: ["early-rej"] }),
        (e) => e.code === "REVIEW_ATTEMPT_FORBIDDEN",
      )
      assert.equal(p11ValidCancels.includes(earlyHost), false, `swapOrder=${swapOrder}: 绝不可误杀本批补齐宿主的合法早交席位`)
    }

    // 14.1e: 历史绑定冲突 onBound(A 缺宿主) -> onBound(B) -> 终态 unknown/accepted 返回 A + real-H，unlock 必须探测 real-H 并拦重派
    for (const termOutcome of ["unknown", "accepted"]) {
      const uid = `p01-fill-a-${termOutcome}`
      const keyA = `dsh:orig-a-${termOutcome}`
      const hostH = `real-H-${termOutcome}`
      await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: uid, kind: "code", writeScope: [`src-${uid}/`] } })
      let hostHRunning = true
      const inspectedA = []
      const rtFillA = createRuntimeTools({
        orchestrator: {
          async readRoster() { return { stations: {} } },
          async inspectSession(ref) {
            inspectedA.push(ref.hostSessionId)
            if (ref.hostSessionId === hostH) return { state: hostHRunning ? "running" : "stopped" }
            return { state: "stopped" }
          },
          async cancelSession() { return { state: "stopped" } },
          async launchOwner(req) {
            await req.onBound({ sessionKey: keyA, session: { sessionKey: keyA, runner: "dsh-local" } })
            try {
              await req.onBound({ sessionKey: `dsh:conf-b-${termOutcome}`, session: { sessionKey: `dsh:conf-b-${termOutcome}`, runner: "dsh-local" } })
            } catch {
              // 触发绑定冲突
            }
            return {
              outcome: termOutcome,
              sessionKey: keyA,
              session: { sessionKey: keyA, runner: "dsh-local", hostSessionId: hostH },
            }
          },
          async launchReviewSeats() { return [] },
        },
      })
      await assert.rejects(
        () => rtFillA.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: uid }),
        (e) => e.code === "SESSION_BIND_CONFLICT",
      )
      const { task: taskAfterFillA } = await readTask(ws, "race-t")
      assert.equal(taskAfterFillA.sessions[keyA]?.hostSessionId, hostH, `${termOutcome}: 历史冲突不可跳过原绑定会话宿主补齐`)
      await assert.rejects(
        () => rtFillA.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: uid, verificationNote: "real-H还在" }),
        (e) => e.code === "SESSION_STILL_RUNNING",
      )
      assert.ok(inspectedA.includes(hostH), `${termOutcome}: unlock 必须探测补齐的 real-H`)
      // 同写界新包重派必须因冲突险锁仍在而被拒
      const blockUid = `${uid}-blk`
      await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: blockUid, kind: "code", writeScope: [`src-${uid}/sub/`] } })
      await assert.rejects(
        () => rtFillA.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: blockUid }),
        (e) => e.code === "WRITE_SCOPE_CONFLICT" || e.code === "WRITE_LEASE_CONFLICT" || e.code === "LEASE_RETIRED_UNSAFE",
      )
      hostHRunning = false
      await rtFillA.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: uid, verificationNote: "已停" })
    }

    // 14.1f: 终态 unknown 回执仅提供嵌套 session.sessionKey（无外层 sessionKey）必须持久化且被 unlock 探测
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: "p01-inner-unk", kind: "code", writeScope: ["src-iu/"] } })
    let iuRunning = true
    const iuInspected = []
    const rtInnerUnk = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession(ref) {
          iuInspected.push(ref.hostSessionId)
          if (ref.hostSessionId === "real-IU-H") return { state: iuRunning ? "running" : "stopped" }
          return { state: "stopped" }
        },
        async cancelSession() { return { state: "stopped" } },
        async launchOwner() {
          return {
            outcome: "unknown",
            session: { sessionKey: "dsh:inner-only-unk", runner: "dsh-local", hostSessionId: "real-IU-H" },
          }
        },
      },
    })
    await rtInnerUnk.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: "p01-inner-unk" })
    await rtInnerUnk.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: "p01-inner-unk", reason: "停写" })
    await assert.rejects(
      () => rtInnerUnk.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p01-inner-unk", verificationNote: "检查嵌套宿主" }),
      (e) => e.code === "SESSION_STILL_RUNNING",
    )
    assert.ok(iuInspected.includes("real-IU-H"), "仅嵌套 session.sessionKey 的 unknown 回执宿主必须在 unlock 时被探测")
    iuRunning = false
    await rtInnerUnk.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: "p01-inner-unk", verificationNote: "已停" })

    // 14.2b: 存在 P0 告警，早交席位仅绑 alias 并提前 approved，回执带矛盾外层键掩盖内层 alias（正反顺序皆拦截作废）
    for (const swapNull of [false, true]) {
      const aliasKey = swapNull ? "dsh:ext-mask-alias-b" : "dsh:ext-mask-alias-a"
      let capturedSeat2Att = null
      const rtExtMask = createRuntimeTools({
        orchestrator: {
          async readRoster() { return { stations: {} } },
          async inspectSession() { return { state: "stopped" } },
          async cancelSession() { return { state: "stopped" } },
          async launchReviewSeats(req) {
            const s2 = req.seats[1].attemptId
            capturedSeat2Att = s2
            await req.onBound({ attemptId: s2, sessionKey: aliasKey })
            await rtExtMask.executeTool(
              "tw-submit",
              { projectRoot: ws, taskId: "race-t", status: "completed", verdict: "approved", summary: "矛盾外键掩盖自批", severityCounts: { p0: 0, p1: 0, p2: 0 } },
              { isMember: true, boundAttemptId: s2, callerSessionKey: aliasKey },
            )
            const badRec = {
              outcome: "unknown",
              sessionKey: "dsh:external-decoy",
              session: { sessionKey: aliasKey, runner: "dsh-local", hostSessionId: "p02m-author-host" },
            }
            return swapNull ? [badRec, null] : [null, badRec]
          },
        },
      })
      await assert.rejects(
        () => rtExtMask.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "review", mode: "single", stations: ["reviewer", "reviewer"], targetUnitIds: ["p02-multi-u"] }),
        (e) => e.code === "INVALID_REVIEW_RECEIPT",
      )
      const { task: tAfterMask } = await readTask(ws, "race-t")
      const latestMaskRev = Object.values(tAfterMask.reviews).at(-1)
      const seat2Obj = latestMaskRev.seats.find((s) => s.attemptId === capturedSeat2Att)
      assert.equal(tAfterMask.attempts[capturedSeat2Att]?.identityInvalidated, true, `swapNull=${swapNull}: 矛盾外键不可掩盖内层已绑别名失效`)
      assert.equal(seat2Obj?.status, "failed")
      assert.equal(seat2Obj?.verdict, null)
      const bMask = await rtExtMask.executeTool("tw-board", { projectRoot: ws, taskId: "race-t" })
      assert.ok(bMask.projection.alerts.some((a) => a.code === "open_critical_findings"), "矛盾外键作废后原 P0 告警必须保留")
      const maskRow = bMask.projection.rows.find((r) => r.unitId === "p02-multi-u")
      assert.equal(maskRow.latestReviewSummary.includes("approved"), false, "矛盾外键作废后不可保留 approved 徽标")
      await assert.rejects(
        () =>
          rtExtMask.executeTool(
            "tw-submit",
            { projectRoot: ws, taskId: "race-t", status: "completed", verdict: "approved", summary: "试图重交", severityCounts: { p0: 0, p1: 0, p2: 0 } },
            { isMember: true, boundAttemptId: capturedSeat2Att, callerSessionKey: aliasKey },
          ),
        (e) => e.code === "ATTEMPT_REVOKED",
      )
    }

    // 14.1g: 首次 onBound 即冲突(外B/内C)，主绑定尚未确立时提前终结(stop 与 early-fail)，后到达真实会话 A+real-H（显式外键与仅内层键）必入 unlock 探测集合
    for (const exitKind of ["stop", "early-fail"]) {
      const uid = `p01-unbound-${exitKind}`
      const keyA = `dsh:late-a-${exitKind}`
      const hostH = `real-H-ub-${exitKind}`
      const keyB = `dsh:conf-ub-b-${exitKind}`
      const keyC = `dsh:conf-ub-c-${exitKind}`
      await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: uid, kind: "code", writeScope: [`src-${uid}/`] } })
      let releaseLaunch
      const launchGate = new Promise((r) => { releaseLaunch = r })
      let inFlightAttId = null
      let boundConflictDone = false
      let ubHRunning = true
      const ubInspected = []
      const rtUnbound = createRuntimeTools({
        orchestrator: {
          async readRoster() { return { stations: {} } },
          async inspectSession(ref) {
            ubInspected.push(ref.hostSessionId)
            if (ref.hostSessionId === hostH) return { state: ubHRunning ? "running" : "stopped" }
            return { state: "stopped" }
          },
          async cancelSession() { return { state: "unsupported", hostStopRequired: true } },
          async launchOwner(req) {
            inFlightAttId = req.attemptId
            try {
              await req.onBound({ sessionKey: keyB, session: { sessionKey: keyC, runner: "dsh-local", hostSessionId: `hc-${exitKind}` } })
            } catch {
              // 首次绑定即外B/内C冲突，主绑定 att.sessionKey 保持 null
            }
            boundConflictDone = true
            await launchGate
            if (exitKind === "early-fail") {
              return {
                outcome: "unknown",
                session: { sessionKey: keyA, runner: "dsh-local", hostSessionId: hostH },
              }
            }
            return {
              outcome: "unknown",
              sessionKey: keyA,
              session: { sessionKey: keyA, runner: "dsh-local", hostSessionId: hostH },
            }
          },
          async launchReviewSeats() { return [] },
        },
      })
      const runP = rtUnbound.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: uid })
      while (!boundConflictDone) await new Promise((r) => setTimeout(r, 5))
      if (exitKind === "stop") {
        await rtUnbound.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "stop", unitId: uid, reason: "提前stop" })
      } else {
        await mutateTask(ws, "race-t", async (t) => {
          t.attempts[inFlightAttId].transportState = "failed"
          return { auditEvent: { type: "sim-early-exit-fail" }, result: null }
        })
      }
      releaseLaunch()
      await assert.rejects(() => runP, (e) => e.code === "SESSION_IDENTITY_MISMATCH")

      const { task: tAfterUb } = await readTask(ws, "race-t")
      const ubAtt = tAfterUb.attempts[inFlightAttId]
      assert.equal(ubAtt.sessionKey, null, `${exitKind}: 存在历史冲突的迟到会话不得赋予主绑定提交资格`)
      assert.equal(tAfterUb.sessions[keyA]?.hostSessionId, hostH)
      assert.ok(ubAtt.conflictingSessionKeys.includes(keyA), `${exitKind}: 迟到真实会话 A 必须记入待核查冲突集合`)
      await assert.rejects(
        () => rtUnbound.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: uid, verificationNote: "检查B/C及real-H" }),
        (e) => e.code === "SESSION_STILL_RUNNING",
      )
      assert.ok(ubInspected.includes(hostH), `${exitKind}: unlock 必须探测迟到补入的真实宿主 real-H`)
      // 同时确认 B 与 C 也必在停写后的完整探测集内
      const blkUid = `${uid}-blk`
      await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "race-t", action: "add", unit: { id: blkUid, kind: "code", writeScope: [`src-${uid}/sub/`] } })
      await assert.rejects(
        () => rtUnbound.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "run", unitId: blkUid }),
        (e) => e.code === "WRITE_SCOPE_CONFLICT" || e.code === "WRITE_LEASE_CONFLICT" || e.code === "LEASE_RETIRED_UNSAFE",
      )
      ubHRunning = false
      ubInspected.length = 0
      await rtUnbound.executeTool("tw-dispatch", { projectRoot: ws, taskId: "race-t", action: "unlock", unitId: uid, verificationNote: "全停解锁" })
      assert.ok(
        ubInspected.includes(keyB) && ubInspected.includes(`hc-${exitKind}`) && ubInspected.includes(hostH),
        `${exitKind}: 全停解锁前必同时核验过 B、C 与 real-H`,
      )
    }
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("终审启动与返工并发：冻结旧交付，回填后不可批准新交付", async () => {
  const projectRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-final-race-"))
  const taskId = "final-race"
  let reachReview, releaseReview
  const reviewStarted = new Promise((resolve) => { reachReview = resolve })
  const reviewGate = new Promise((resolve) => { releaseReview = resolve })
  const reviewRequests = []
  const rt = createRuntimeTools({ orchestrator: {
    async readRoster() { return { stations: {} } },
    async inspectSession() { return { state: "running" } },
    async launchOwner(req) {
      const sessionKey = `dsh:owner-${req.attemptId}`
      const session = { sessionKey, runner: "dsh-local", hostSessionId: sessionKey.split(":")[1], mode: "managed" }
      await req.onBound({ sessionKey, session })
      return { outcome: "accepted", sessionKey, session }
    },
    async launchReviewSeats(req) {
      reviewRequests.push(req)
      if (reviewRequests.length === 2) {
        reachReview(req)
        await reviewGate
      }
      const { attemptId, seatId } = req.seats[0]
      const sessionKey = `dsh:expert-${attemptId}`
      const session = { sessionKey, runner: "dsh-local", hostSessionId: sessionKey.split(":")[1], mode: "managed", station: "expert" }
      await req.onBound({ attemptId, sessionKey, session })
      return [{ attemptId, seatId, outcome: "accepted", sessionKey, session }]
    },
  } })
  const invoke = (tool, args, context) => rt.executeTool(tool, { projectRoot, taskId, ...args }, context)
  const submit = (attempt, args) => invoke("tw-submit", { status: "completed", summary: "完成", ...args }, {
    isMember: true, callerSessionKey: attempt.sessionKey, boundAttemptId: attempt.attemptId, hostSettled: true,
  })
  const finish = () => invoke("tw-unit", { action: "finish", unitId: "u1" })
  let pendingReview
  try {
    await invoke("tw-unit", { action: "add", unit: { id: "u1", focus: "实施", writeScope: ["src/"] } })
    const owner = await invoke("tw-dispatch", { action: "run", unitId: "u1" })
    const old = await submit(owner, { changedFiles: [] })
    await finish()
    const { review: first } = await invoke("tw-dispatch", { action: "review", mode: "final_expert" })
    assert.equal(reviewRequests[0].recheckContext, null)
    await submit(first.seats[0], { reviewId: first.reviewId, verdict: "changes_requested" })
    pendingReview = invoke("tw-dispatch", { action: "review", mode: "final_expert", fresh: true })
    const frozen = await Promise.race([reviewStarted, pendingReview])
    assert.deepEqual(frozen.targets, [{ unitId: "u1", deliveryId: old.deliveryId }])
    const context = structuredClone(frozen.recheckContext)
    assert.equal(context.anchorReviewId, first.reviewId)
    assert.deepEqual(context.unitChanges.map((u) => [u.kind, u.fromDeliveryId, u.toDeliveryId]), [["unchanged", old.deliveryId, old.deliveryId]])

    const rework = await invoke("tw-dispatch", { action: "run", unitId: "u1", force: true, fresh: true, reason: "返工" })
    const beforeDenied = (await readTask(projectRoot, taskId)).task
    await assert.rejects(() => invoke("tw-dispatch", { action: "review", mode: "final_expert" }), { code: "FINAL_EXPERT_NOT_READY" })
    assert.deepEqual((await readTask(projectRoot, taskId)).task, beforeDenied)
    const newer = await submit(rework, { changedFiles: [], summary: "新版摘要" })
    assert.notEqual(newer.deliveryId, old.deliveryId)
    releaseReview()
    const { review } = await pendingReview
    assert.equal(review.stale, true)
    assert.deepEqual(review.targets, frozen.targets)
    assert.deepEqual(frozen.recheckContext, context)
    const approve = () => submit(review.seats[0], { reviewId: review.reviewId, verdict: "approved" })
    assert.equal((await approve()).idempotent, false)
    const { task, paths } = await readTask(projectRoot, taskId)
    assert.equal((await approve()).idempotent, true)
    assert.deepEqual((await readTask(projectRoot, taskId)).task, task)
    const { projection } = await invoke("tw-board", {})
    assert.equal(projection.finalExpertStatus, "stale")
    assert.equal(projection.finalExpertReviewId, review.reviewId)
    assert.ok(projection.alerts.some((alert) => alert.code === "final_expert_pending"))
    const { review: fresh } = await invoke("tw-dispatch", { action: "review", mode: "final_expert", fresh: true })
    assert.deepEqual(fresh.targets, [{ unitId: "u1", deliveryId: newer.deliveryId }])
    assert.equal(reviewRequests.at(-1).recheckContext, null, "重读时重新派生：迟到批准虽过期，仍截断历史打回")
    for (const file of [paths.taskFile, paths.historyFile]) {
      assert.doesNotMatch(await fsp.readFile(file, "utf8"), /"(?:recheckContext|anchorReviewId|unitChanges|blockingSeats)"/)
    }
  } finally {
    releaseReview()
    await pendingReview?.catch(() => {})
    await fsp.rm(projectRoot, { recursive: true, force: true })
  }
})
