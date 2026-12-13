import assert from "node:assert/strict"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import { createRuntimeTools } from "../runtime/tools.mjs"

function createMockOrchestrator() {
  let seq = 0
  let nextOwnerReceipt = null
  let nextInspect = { state: "stopped" }
  let nextCancel = { state: "stopped", hostStopRequired: false }
  const launches = []

  return {
    launches,
    setNextOwnerReceipt(fnOrObj) {
      nextOwnerReceipt = fnOrObj
    },
    setNextInspect(obs) {
      nextInspect = obs
    },
    setNextCancel(rec) {
      nextCancel = rec
    },
    async readRoster() {
      return {
        stations: { builder: [{ provider: "p", model: "m1" }] },
        catalog: [],
        distinctModelCount: 1,
        hasExplicitReviewer: false,
        hasExplicitExpert: false,
      }
    },
    async inspectSession(ref) {
      if (typeof nextInspect === "function") return nextInspect(ref)
      return nextInspect
    },
    async cancelSession() {
      return nextCancel
    },
    async launchOwner(req) {
      launches.push(req)
      if (typeof nextOwnerReceipt === "function") return nextOwnerReceipt(req)
      if (nextOwnerReceipt) return nextOwnerReceipt
      const sid = req.followupSession?.sessionKey ?? `dsh:sess-${++seq}`
      const session = { sessionKey: sid, runner: "dsh-local", hostSessionId: sid.split(":")[1], mode: "managed", station: req.station, status: "running" }
      if (req.onBound) await req.onBound({ sessionKey: sid, session })
      return {
        outcome: "accepted",
        sessionKey: sid,
        model: { provider: "mock-p", model: "mock-builder" },
        session,
      }
    },
    async launchReviewSeats(req) {
      const seats = req.seats ?? [{ seatId: "seat-1" }]
      const plans = []
      for (const s of seats) {
        const sid = `agy:rev-${++seq}`
        if (req.excludedSessionIds.includes(sid)) throw new Error("作者冲突")
        const session = { sessionKey: sid, runner: "agy-conv", hostSessionId: `rev-${seq}`, mode: "managed", station: "reviewer", status: "running" }
        if (req.onBound) await req.onBound({ attemptId: s.attemptId, sessionKey: sid, session })
        plans.push({
          seatId: s.seatId,
          attemptId: s.attemptId,
          outcome: "accepted",
          sessionKey: sid,
          session,
        })
      }
      return plans
    },
  }
}

test("tools 闭环：严格会话防伪、部分失败/并行审查先后、基线变化与已删产物", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-rt-tools-"))
  try {
    await fsp.mkdir(path.join(ws, "docs"), { recursive: true })
    await fsp.mkdir(path.join(ws, "src/auth"), { recursive: true })
    await fsp.writeFile(path.join(ws, "docs/design.md"), "# 初始方案\n", "utf8")
    await fsp.writeFile(path.join(ws, "src/auth/impl.mjs"), "export const v = 1\n", "utf8")
    await fsp.writeFile(path.join(ws, "dirty-other.txt"), "unowned-v1\n", "utf8")

    const orch = createMockOrchestrator()
    const extraDirty = []
    const rt = createRuntimeTools({
      orchestrator: orch,
      inspectWorkspaceDirty: async () => ["src/auth/impl.mjs", "dirty-other.txt", ...extraDirty],
    })

    // 0. 公开 Schema 不包含 boundAttemptId；missing callerSessionKey 必拒
    const submitSchema = rt.definitions.find((d) => d.name === "tw-submit").inputSchema
    assert.equal(Object.hasOwn(submitSchema.properties, "boundAttemptId"), false)
    await assert.rejects(
      () => rt.executeTool("tw-board", { projectRoot: ws, reportId: "rpt-1" }),
      (e) => e.code === "INVALID_PARAMS",
    )

    // 1. 成员严禁调 tw-unit / tw-dispatch；非数组 dependsOn 必拒
    await assert.rejects(
      () => rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t1", action: "add", unit: { id: "u1" } }, { isMember: true }),
      (e) => e.code === "FORBIDDEN_FOR_MEMBER",
    )
    await assert.rejects(
      () => rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t1", action: "add", unit: { id: "u1", dependsOn: "bad" } }),
      (e) => e.code === "INVALID_PARAMS",
    )

    // 2. inlineUnit 起跑，缺失 callerSessionKey 必拒；合法会话交卷并结案
    const designRun = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "auth-task",
      action: "run",
      inlineUnit: { id: "design-u", kind: "design", writeScope: [], focus: "输出架构方案" },
    })
    await assert.rejects(
      () =>
        rt.executeTool(
          "tw-submit",
          { projectRoot: ws, taskId: "auth-task", status: "completed", summary: "缺少会话身份" },
          { isMember: true, boundAttemptId: designRun.attemptId },
        ),
      (e) => e.code === "MISSING_CALLER_SESSION",
    )
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "auth-task", status: "completed", summary: "方案已写盘", reportPath: "docs/design.md" },
      { isMember: true, boundAttemptId: designRun.attemptId, callerSessionKey: designRun.sessionKey, hostSettled: true },
    )
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "auth-task", action: "finish", unitId: "design-u" })

    // 3. 写包交卷后未结算前租约持续保护；基线脏文件未变不报警，基线文件被再次改写则报警，已删文件不误报
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "auth-task",
      action: "add",
      units: [
        { id: "impl-u", kind: "code", writeScope: ["src/auth/"], dependsOn: ["design-u"], contextFiles: ["docs/design.md"] },
      ],
    })
    const implRun = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "auth-task", action: "run", unitId: "impl-u" })
    extraDirty.push("src/auth/removed.mjs") // 假定该路径将被合法申报删除
    await rt.executeTool(
      "tw-submit",
      {
        projectRoot: ws,
        taskId: "auth-task",
        status: "completed",
        summary: "完成实现 v1",
        changedFiles: ["src/auth/impl.mjs", "src/auth/removed.mjs"],
        reportMarkdown: "# 实现报告 v1",
      },
      { isMember: true, boundAttemptId: implRun.attemptId, callerSessionKey: implRun.sessionKey, hostSettled: false },
    )
    let boardDirty = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "auth-task" })
    assert.equal(boardDirty.projection.alerts.some((a) => a.code === "workspace_dirty"), false, "合法删除与未改基线均不应误报")

    // 修改启动前基线文件 -> 应当立即检出变化并报警
    await fsp.writeFile(path.join(ws, "dirty-other.txt"), "modified-later\n", "utf8")
    boardDirty = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "auth-task" })
    assert.deepEqual(boardDirty.projection.alerts.find((a) => a.code === "workspace_dirty")?.files, ["dirty-other.txt"])

    await rt.settleAttempt(ws, "auth-task", implRun.attemptId)

    // 4. 并行双审查顺序验证 + 部分失败不消解旧 P0
    // 先并行开 rev-001 和 rev-002；rev-002 先通过 approved，随后 rev-001 才报 P0 -> rev-002 创建早于 rev-001 问题提交，绝不可消解 P0！
    const rev1 = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "auth-task",
      action: "review",
      targetUnitIds: ["impl-u"],
      mode: "single",
    })
    const rev2 = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "auth-task",
      action: "review",
      targetUnitIds: ["impl-u"],
      mode: "single",
    })
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "auth-task", reviewId: rev2.review.reviewId, status: "completed", summary: "先行通过", verdict: "approved" },
      { isMember: true, boundAttemptId: rev2.review.seats[0].attemptId, callerSessionKey: rev2.review.seats[0].sessionKey, hostSettled: true },
    )
    await rt.executeTool(
      "tw-submit",
      {
        projectRoot: ws,
        taskId: "auth-task",
        reviewId: rev1.review.reviewId,
        status: "completed",
        summary: "随后检出严重漏洞",
        verdict: "changes_requested",
        affectedUnitIds: ["impl-u"],
        severityCounts: { p0: 1, p1: 0, p2: 0 },
      },
      { isMember: true, boundAttemptId: rev1.review.seats[0].attemptId, callerSessionKey: rev1.review.seats[0].sessionKey, hostSettled: true },
    )
    const bParallel = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "auth-task" })
    assert.ok(
      bParallel.projection.alerts.some((a) => a.code === "open_critical_findings"),
      "并行较早建单先通过的审查绝不能消解较晚提交的 P0",
    )

    // 再发一次交叉复审 rev-003，一席通过、另一席失败 (partial:1/2) -> 仍绝不消解 P0！
    const rev3 = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "auth-task",
      action: "review",
      targetUnitIds: ["impl-u"],
      mode: "cross",
    })
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "auth-task", reviewId: rev3.review.reviewId, status: "completed", summary: "席1过", verdict: "approved" },
      { isMember: true, boundAttemptId: rev3.review.seats[0].attemptId, callerSessionKey: rev3.review.seats[0].sessionKey, hostSettled: true },
    )
    await rt.settleAttempt(ws, "auth-task", rev3.review.seats[1].attemptId, { exitedWithoutSubmit: true })
    const bPartial = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "auth-task" })
    assert.ok(bPartial.projection.alerts.some((a) => a.code === "open_critical_findings"), "部分失败复审绝不可消解 P0")
    assert.match(bPartial.projection.rows.find((r) => r.unitId === "impl-u").latestReviewSummary, /partial:1\/2/)

    // 只有后续新建的完整通过复审 rev-004 才真正消解 P0
    const rev4 = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "auth-task",
      action: "review",
      targetUnitIds: ["impl-u"],
      mode: "single",
    })
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "auth-task", reviewId: rev4.review.reviewId, status: "completed", summary: "完整复审通过", verdict: "approved" },
      { isMember: true, boundAttemptId: rev4.review.seats[0].attemptId, callerSessionKey: rev4.review.seats[0].sessionKey, hostSettled: true },
    )
    const bResolved = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "auth-task" })
    assert.equal(bResolved.projection.alerts.some((a) => a.code === "open_critical_findings"), false)
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("tools 异常恢复：撤权后同参重交拒收 retired_unsafe、missing 失联不自动释锁", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-rt-rec-"))
  try {
    await fsp.mkdir(path.join(ws, "src/mod"), { recursive: true })
    const orch = createMockOrchestrator()
    const rt = createRuntimeTools({ orchestrator: orch })

    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-rec",
      action: "add",
      unit: { id: "u1", kind: "code", writeScope: ["src/mod/"] },
    })

    // 1. 交卷后未结算 -> stop 置 revoked + retired_unsafe -> 同载荷带 hostSettled=true 重复交卷必被 ATTEMPT_REVOKED 拒收，不可越过 unlock
    const r1 = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-rec", action: "run", unitId: "u1" })
    const payload = { projectRoot: ws, taskId: "t-rec", status: "completed", summary: "v1 ok", changedFiles: [] }
    await rt.executeTool("tw-submit", payload, {
      isMember: true,
      boundAttemptId: r1.attemptId,
      callerSessionKey: r1.sessionKey,
      hostSettled: false,
    })
    await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-rec", action: "stop", unitId: "u1", reason: "停跑复核" })

    await assert.rejects(
      () =>
        rt.executeTool("tw-submit", payload, {
          isMember: true,
          boundAttemptId: r1.attemptId,
          callerSessionKey: r1.sessionKey,
          hostSettled: true,
        }),
      (e) => e.code === "ATTEMPT_REVOKED",
    )
    const afterRevoke = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "t-rec" })
    assert.equal(afterRevoke.projection.rows[0].leaseState, "retired_unsafe", "撤权后重复交卷绝不能清除 retired_unsafe 租约")
    await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-rec", action: "unlock", unitId: "u1", verificationNote: "核实" })

    // 2. 交卷未结算但 inspect 返回 missing（无法观察停写）-> reconcileTask 绝不可自动释放租约，须置 retired_unsafe
    const r2 = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-rec", action: "run", unitId: "u1" })
    await rt.executeTool("tw-submit", payload, {
      isMember: true,
      boundAttemptId: r2.attemptId,
      callerSessionKey: r2.sessionKey,
      hostSettled: false,
    })
    orch.setNextInspect({ state: "missing" })
    await rt.reconcileTask(ws, "t-rec")
    const afterMissing = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "t-rec" })
    assert.equal(afterMissing.projection.rows[0].leaseState, "retired_unsafe", "失联不可视作确认停写，必须转 retired_unsafe")

    await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-rec", action: "unlock", unitId: "u1", verificationNote: "人工停写" })

    // 3. 只有明确确认 inspect="stopped" 且已交卷时，reconcileTask 才安全释锁
    const r3 = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-rec", action: "run", unitId: "u1" })
    await rt.executeTool("tw-submit", payload, {
      isMember: true,
      boundAttemptId: r3.attemptId,
      callerSessionKey: r3.sessionKey,
      hostSettled: false,
    })
    orch.setNextInspect({ state: "stopped" })
    await rt.reconcileTask(ws, "t-rec")
    const afterStopped = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "t-rec" })
    assert.equal(afterStopped.projection.rows[0].leaseState, null)
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})
