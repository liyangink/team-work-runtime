import assert from "node:assert/strict"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import { countConsecutiveFinalExpertRejections, hasValidNonAuthorReview, hasValidRegularReview, projectBoard, renderBoardMarkdown, reviewHistoryFacts } from "../runtime/board.mjs"
import { finalScope } from "../runtime/review-policy.mjs"
import { mutateTask, readTask } from "../runtime/store.mjs"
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
    async readRoster(opts = {}) {
      if (Array.isArray(this.readRosterCalls)) this.readRosterCalls.push(opts)
      return {
        stations: { builder: [{ provider: "p", model: "m1" }] },
        catalog: [],
        distinctModelCount: 1,
        hasExplicitReviewer: false,
        hasExplicitExpert: false,
      }
    },
    readRosterCalls: [],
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
      mode: "single",
      stations: ["reviewer", "reviewer"],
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
      fresh: true,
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

test("tools v4.1 收敛：Schema 显式化、未定义字段拒收、空 focus 提醒与 run focus/model 预解析", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-rt-v41-1-"))
  try {
    await fsp.mkdir(path.join(ws, "src/core"), { recursive: true })
    const orch = createMockOrchestrator()
    const reviewReqs = []
    const origLaunchReviewSeats = orch.launchReviewSeats.bind(orch)
    orch.launchReviewSeats = async (req) => {
      reviewReqs.push(req)
      return origLaunchReviewSeats(req)
    }

    const rt = createRuntimeTools({ orchestrator: orch })

    // 1. Schema 与 DSH 兼容校验：9 字段显式化、additionalProperties: false、无 type 数组
    const unitTool = rt.definitions.find((d) => d.name === "tw-unit")
    const dispatchTool = rt.definitions.find((d) => d.name === "tw-dispatch")
    const expectedUnitFields = [
      "contextFiles",
      "dependsOn",
      "fixesReviewIds",
      "focus",
      "id",
      "kind",
      "station",
      "title",
      "writeScope",
    ]
    for (const schema of [
      unitTool.inputSchema.properties.unit,
      unitTool.inputSchema.properties.units.items,
      dispatchTool.inputSchema.properties.inlineUnit,
    ]) {
      assert.equal(schema.type, "object")
      assert.equal(schema.additionalProperties, false)
      assert.equal(schema.required, undefined)
      assert.deepEqual(Object.keys(schema.properties).sort(), expectedUnitFields)
    }
    assert.equal(dispatchTool.inputSchema.properties.modelOverride.type, undefined)
    assert.ok(Array.isArray(dispatchTool.inputSchema.properties.modelOverride.oneOf))
    assert.equal(dispatchTool.inputSchema.properties.models.type, undefined)
    assert.ok(Array.isArray(dispatchTool.inputSchema.properties.models.oneOf))
    assert.equal(dispatchTool.inputSchema.properties.followup.type, "boolean")
    assert.equal(dispatchTool.inputSchema.properties.followupReviewId.type, "string")
    assert.equal(dispatchTool.inputSchema.properties.seatSessionIds.type, "array")

    // 2. add / update / inlineUnit 未定义字段立即拒收 INVALID_PARAMS 且提示合法字段
    await assert.rejects(
      () => rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-v41", action: "add", unit: { id: "u1", description: "bad" } }),
      (e) => e.code === "INVALID_PARAMS" && e.message.includes("description") && e.message.includes("writeScope"),
    )
    await assert.rejects(
      () =>
        rt.executeTool("tw-dispatch", {
          projectRoot: ws,
          taskId: "t-v41",
          action: "run",
          inlineUnit: { id: "u1", acceptance: "bad" },
        }),
      (e) => e.code === "INVALID_PARAMS" && e.message.includes("acceptance"),
    )

    // 3. 空 focus 轻提醒（仅提醒不阻断），补充后消除
    const addEmpty = await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-v41",
      action: "add",
      unit: { id: "u1", title: "模块一", writeScope: ["src/core/"] },
    })
    assert.equal(addEmpty.ok, true)
    assert.deepEqual(addEmpty.warnings?.[0]?.code, "EMPTY_UNIT_FOCUS")
    assert.deepEqual(addEmpty.warnings?.[0]?.unitIds, ["u1"])
    assert.match(addEmpty.markdown, /focus 为空/)

    await assert.rejects(
      () => rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-v41", action: "update", unit: { id: "u1", extraField: 1 } }),
      (e) => e.code === "INVALID_PARAMS" && e.message.includes("extraField"),
    )

    const updateFilled = await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-v41",
      action: "update",
      unit: { id: "u1", focus: "完成核心实现" },
    })
    assert.equal(updateFilled.warnings, undefined)

    // 4. tw-dispatch(run) 校验 focus、保留原 unit.focus 并写入 effectiveFocus / dispatchFocus + modelOverride 预解析
    await assert.rejects(
      () => rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-v41", action: "run", unitId: "u1", focus: 123 }),
      (e) => e.code === "INVALID_PARAMS",
    )
    await assert.rejects(
      () => rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-v41", action: "run", unitId: "u1", modelOverride: "{bad-json" }),
      (e) => e.code === "INVALID_PARAMS",
    )
    await assert.rejects(
      () => rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-v41", action: "run", unitId: "u1", modelOverride: "[1,2]" }),
      (e) => e.code === "INVALID_PARAMS",
    )

    const runRes = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-v41",
      action: "run",
      unitId: "u1",
      focus: "重点补充边界测试",
      modelOverride: '{"provider":"openai","model":"gpt-5.3","effort":"high"}',
    })
    assert.equal(runRes.ok, true)
    const lastLaunch = orch.launches.at(-1)
    assert.equal(lastLaunch.dispatchFocus, "重点补充边界测试")
    assert.deepEqual(lastLaunch.modelOverride, { provider: "openai", model: "gpt-5.3", effort: "high" })
    const { task: afterRun } = await readTask(ws, "t-v41")
    assert.equal(afterRun.units.u1.focus, "完成核心实现", "run 不得覆写 unit.focus")
    assert.equal(afterRun.attempts[runRes.attemptId].inputSnapshot.dispatchFocus, "重点补充边界测试")
    assert.equal(afterRun.attempts[runRes.attemptId].inputSnapshot.focus, "完成核心实现\n重点补充边界测试")

    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-v41", status: "completed", summary: "ok", changedFiles: [], reportMarkdown: "# R1" },
      { isMember: true, boundAttemptId: runRes.attemptId, callerSessionKey: runRes.sessionKey, hostSettled: true },
    )

    // 5. models JSON 预拆防呆（字符串数组 / JSON 对象元素 / 坏 JSON 拒收）
    await assert.rejects(
      () => rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-v41", action: "review", targetUnitIds: ["u1"], models: "[bad" }),
      (e) => e.code === "INVALID_PARAMS",
    )
    await assert.rejects(
      () => rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-v41", action: "review", targetUnitIds: ["u1"], models: "not-array" }),
      (e) => e.code === "INVALID_PARAMS",
    )
    await assert.rejects(
      () => rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-v41", action: "review", targetUnitIds: ["u1"], models: ["{bad"] }),
      (e) => e.code === "INVALID_PARAMS",
    )

    const revJson = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-v41",
      action: "review",
      targetUnitIds: ["u1"],
      mode: "single",
      stations: ["reviewer", "reviewer"],
      models: '["openai/gpt-5.3", "{\\"provider\\":\\"anthropic\\",\\"model\\":\\"claude-sonnet-4-6\\"}"]',
    })
    assert.equal(revJson.review.seats.length, 2)
    assert.deepEqual(reviewReqs.at(-1).models, [
      "openai/gpt-5.3",
      { provider: "anthropic", model: "claude-sonnet-4-6" },
    ])
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("tools v4.1 收敛：tw-board(reportId) 附带只读 taskSummary 与 board 告警降噪", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-rt-v41-2-"))
  try {
    await fsp.mkdir(path.join(ws, "src/mod"), { recursive: true })
    let inspectCalls = 0
    let dirtyCalls = 0
    const orch = createMockOrchestrator()
    const origInspect = orch.inspectSession.bind(orch)
    orch.inspectSession = async (ref) => {
      inspectCalls += 1
      return origInspect(ref)
    }

    const rt = createRuntimeTools({
      orchestrator: orch,
      inspectWorkspaceDirty: async () => {
        dirtyCalls += 1
        return []
      },
    })

    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-sum",
      taskTitle: "汇总与告警测试",
      action: "add",
      unit: { id: "u1", title: "包1", kind: "code", writeScope: ["src/mod/"], focus: "实施" },
    })

    // 3 轮 run 产生 reworkCount = 2（触发 rework_high）
    for (let round = 1; round <= 3; round += 1) {
      const r = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-sum", action: "run", unitId: "u1" })
      await rt.executeTool(
        "tw-submit",
        {
          projectRoot: ws,
          taskId: "t-sum",
          status: "completed",
          summary: `第 ${round} 轮交付`,
          changedFiles: [],
          reportMarkdown: `# 第 ${round} 轮报告`,
        },
        { isMember: true, boundAttemptId: r.attemptId, callerSessionKey: r.sessionKey, hostSettled: true },
      )
      if (round === 2) {
        const b1 = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "t-sum" })
        assert.equal(b1.projection.alerts.some((a) => a.code === "rework_high"), false, "reworkCount=1 时不应触发 rework_high")
      }
    }

    // 开启审查提交 P0：仅显式 decide 可登记接受风险。
    const rev = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-sum",
      action: "review",
      targetUnitIds: ["u1"],
      mode: "single",
    })
    await rt.executeTool(
      "tw-submit",
      {
        projectRoot: ws,
        taskId: "t-sum",
        reviewId: rev.review.reviewId,
        status: "completed",
        summary: "发现 P0",
        verdict: "changes_requested",
        affectedUnitIds: ["u1"],
        severityCounts: { p0: 1, p1: 0, p2: 0 },
        reportMarkdown: "# 审查报告 P0",
      },
      { isMember: true, boundAttemptId: rev.review.seats[0].attemptId, callerSessionKey: rev.review.seats[0].sessionKey, hostSettled: true },
    )

    const bOpen = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "t-sum" })
    const reworkAlert = bOpen.projection.alerts.find((a) => a.code === "rework_high")
    assert.ok(reworkAlert, "reworkCount >= 2 必须触发 rework_high")
    assert.equal(reworkAlert.severity, "warning")
    assert.match(reworkAlert.message, /实际审查结论分诊/)
    assert.match(reworkAlert.message, /charter\.md/)

    const critWarning = bOpen.projection.alerts.find((a) => a.code === "open_critical_findings")
    assert.equal(critWarning.severity, "warning")
    assert.equal(critWarning.riskAccepted, false)
    assert.match(critWarning.message, /tw-unit\(decide\)/)

    // 查 reportId 不调 inspectSession 与 inspectWorkspaceDirty，且附带准确 taskSummary
    const inspectBefore = inspectCalls
    const dirtyBefore = dirtyCalls
    const rptRes = await rt.executeTool("tw-board", {
      projectRoot: ws,
      taskId: "t-sum",
      reportId: `rpt-${rev.review.seats[0].attemptId}`,
    })
    assert.equal(inspectCalls, inspectBefore)
    assert.equal(dirtyCalls, dirtyBefore)
    assert.equal(rptRes.ok, true)
    assert.match(rptRes.report.content, /审查报告 P0/)
    assert.equal(rptRes.taskSummary.taskId, "t-sum")
    assert.equal(rptRes.taskSummary.title, "汇总与告警测试")
    assert.equal(rptRes.taskSummary.completed, false)
    assert.equal(rptRes.taskSummary.unitCounts.reviewing, 1)
    assert.equal(rptRes.taskSummary.activeAttemptCount, 0)
    assert.equal(rptRes.taskSummary.openReviewCount, 0)

    // 普通结案不会将发现洗白；明示接受未决 P0 后仍独立保留永久记录。
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-sum", action: "finish", unitId: "u1" })
    const bDone = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "t-sum" })
    assert.equal(bDone.projection.alerts.find((a) => a.code === "open_critical_findings").riskAccepted, false)
    assert.equal(bDone.projection.alerts.find((a) => a.code === "open_critical_findings").severity, "warning")
    assert.equal(bDone.projection.alerts.some((a) => a.code === "risk_accepted"), false)
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-sum", action: "decide",
      decision: { reviewId: rev.review.reviewId, choice: "accept_risk" }, reason: "记录未修复风险" })
    const bAccepted = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "t-sum" })
    assert.ok(bAccepted.projection.alerts.some((a) => a.code === "risk_accepted" && a.reviewId === rev.review.reviewId))
    const critInfo = bAccepted.projection.alerts.find((a) => a.code === "open_critical_findings")
    assert.equal(critInfo.severity, "info")
    assert.equal(critInfo.riskAccepted, true)

    const rptAfterFinish = await rt.executeTool("tw-board", {
      projectRoot: ws,
      taskId: "t-sum",
      reportId: `rpt-${rev.review.seats[0].attemptId}`,
    })
    assert.equal(rptAfterFinish.taskSummary.completed, true)
    assert.equal(rptAfterFinish.taskSummary.unitCounts.done, 2)
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("tools v4.1 收敛：tw-dispatch(review) 复审 followup、近期报告索引、安全拦截与拒收恢复", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-rt-v41-3-"))
  try {
    await fsp.mkdir(path.join(ws, "src/app"), { recursive: true })
    const capturedReviewReqs = []
    let rejectNextFollowup = false
    const orch = createMockOrchestrator()
    orch.needsProgressProofForSession = (sess) => String(sess?.sessionKey ?? "").startsWith("agy:")
    let revSeq = 100
    orch.launchReviewSeats = async (req) => {
      capturedReviewReqs.push(req)
      if (rejectNextFollowup) {
        rejectNextFollowup = false
        return req.seats.map((s) => ({
          seatId: s.seatId,
          attemptId: s.attemptId,
          outcome: "rejected",
          confirmedNotStarted: true,
          error: "模拟续派拒收",
        }))
      }
      const plans = []
      for (const s of req.seats ?? []) {
        const sid = s.followupSession?.sessionKey ?? `agy:rev-${++revSeq}`
        const session = s.followupSession
          ? { ...s.followupSession, sessionKey: sid, status: "running" }
          : { sessionKey: sid, runner: "agy-conv", hostSessionId: `rev-${revSeq}`, mode: "managed", station: "reviewer", status: "running" }
        if (req.onBound) await req.onBound({ attemptId: s.attemptId, sessionKey: sid, session })
        plans.push({
          seatId: s.seatId,
          attemptId: s.attemptId,
          outcome: "accepted",
          sessionKey: sid,
          session,
          ...(s.followupSession ? { inspectBaseline: { stepCount: 3, assistantCount: 2, requireProgress: true } } : {}),
        })
      }
      return plans
    }

    const rt = createRuntimeTools({ orchestrator: orch })
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-fu",
      action: "add",
      unit: { id: "u1", title: "应用逻辑", kind: "code", writeScope: ["src/app/"], focus: "实现" },
    })

    // 1. 没有历史审查时传 followup=true 必抛 REVIEW_FOLLOWUP_NOT_FOUND
    const run1 = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-fu", action: "run", unitId: "u1" })
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-fu", status: "completed", summary: "v1", changedFiles: [], reportMarkdown: "# v1" },
      { isMember: true, boundAttemptId: run1.attemptId, callerSessionKey: run1.sessionKey, hostSettled: true },
    )
    await assert.rejects(
      () => rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-fu", action: "review", targetUnitIds: ["u1"], followup: true }),
      (e) => e.code === "REVIEW_FOLLOWUP_NOT_FOUND",
    )

    // 2. 发起 rev-001 并交付报告，随后再次审查验证 recentReviewReports
    const rev1 = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-fu",
      action: "review",
      targetUnitIds: ["u1"],
      mode: "single",
      stations: ["reviewer", "reviewer"],
    })
    assert.deepEqual(capturedReviewReqs.at(-1).recentReviewReports, [])
    await rt.executeTool(
      "tw-submit",
      {
        projectRoot: ws,
        taskId: "t-fu",
        reviewId: rev1.review.reviewId,
        status: "completed",
        summary: "席位1建议修改",
        verdict: "changes_requested",
        affectedUnitIds: ["u1"],
        severityCounts: { p0: 1, p1: 0, p2: 0 },
        reportMarkdown: "# rev1-seat1",
      },
      { isMember: true, boundAttemptId: rev1.review.seats[0].attemptId, callerSessionKey: rev1.review.seats[0].sessionKey, hostSettled: true },
    )
    await rt.executeTool(
      "tw-submit",
      {
        projectRoot: ws,
        taskId: "t-fu",
        reviewId: rev1.review.reviewId,
        status: "completed",
        summary: "席位2建议修改",
        verdict: "changes_requested",
        affectedUnitIds: ["u1"],
        severityCounts: { p0: 0, p1: 1, p2: 0 },
        reportMarkdown: "# rev1-seat2",
      },
      { isMember: true, boundAttemptId: rev1.review.seats[1].attemptId, callerSessionKey: rev1.review.seats[1].sessionKey, hostSettled: true },
    )

    // 3. 验证复审校验：长度冲突、作者冒充、运行中占用、非受管/安全风险
    await assert.rejects(
      () =>
        rt.executeTool("tw-dispatch", {
          projectRoot: ws,
          taskId: "t-fu",
          action: "review",
          targetUnitIds: ["u1"],
          seatSessionIds: [rev1.review.seats[0].sessionKey, rev1.review.seats[1].sessionKey],
          models: ["openai/gpt-5"],
        }),
      (e) => e.code === "INVALID_PARAMS",
    )
    await assert.rejects(
      () =>
        rt.executeTool("tw-dispatch", {
          projectRoot: ws,
          taskId: "t-fu",
          action: "review",
          targetUnitIds: ["u1"],
          seatSessionIds: [run1.sessionKey],
        }),
      (e) => e.code === "AUTHOR_REVIEW_FORBIDDEN",
    )
    await assert.rejects(
      () =>
        rt.executeTool("tw-dispatch", {
          projectRoot: ws,
          taskId: "t-fu",
          action: "review",
          targetUnitIds: ["u1"],
          followupReviewId: "rev-999",
        }),
      (e) => e.code === "REVIEW_FOLLOWUP_NOT_FOUND",
    )

    // 4. 自动 followup:true 复审：透传 recentReviewReports（未失效）、followupSession 与 prevAttemptId、AGY inspectBaseline，且不篡改 rev1
    const rev2 = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-fu",
      action: "review",
      targetUnitIds: ["u1"],
      followup: true,
    })
    assert.equal(rev2.review.isFollowup, true)
    assert.equal(rev2.review.followupFromReviewId, rev1.review.reviewId)
    assert.equal(rev2.review.seats.length, 2)
    const req2 = capturedReviewReqs.at(-1)
    assert.equal(req2.recentReviewReports.length, 2)
    assert.equal(req2.recentReviewReports[0].stale, false)
    assert.equal(req2.recentReviewReports[0].reviewId, rev1.review.reviewId)
    assert.equal(req2.seats[0].isFollowup, true)
    assert.equal(req2.seats[0].prevAttemptId, rev1.review.seats[0].attemptId)
    assert.equal(req2.seats[0].followupSession.prevAttemptId, rev1.review.seats[0].attemptId)
    assert.equal(req2.seats[0].followupSession.sessionKey, rev1.review.seats[0].sessionKey)

    const { task: midTask } = await readTask(ws, "t-fu")
    assert.equal(midTask.reviews[rev1.review.reviewId].seats[0].attemptId, rev1.review.seats[0].attemptId, "绝不篡改旧 review 记录")
    const att2 = midTask.attempts[rev2.review.seats[0].attemptId]
    assert.equal(att2.isFollowup, true)
    assert.equal(att2.prevAttemptId, rev1.review.seats[0].attemptId)
    assert.deepEqual(att2.inspectBaseline, { stepCount: 3, assistantCount: 2, requireProgress: true })

    // 5. 运行中并发续派同一会话必抛 SESSION_BUSY
    await assert.rejects(
      () =>
        rt.executeTool("tw-dispatch", {
          projectRoot: ws,
          taskId: "t-fu",
          action: "review",
          targetUnitIds: ["u1"],
          followupReviewId: rev1.review.reviewId,
        }),
      (e) => e.code === "SESSION_BUSY",
    )

    // 结算 rev2 后测试 rejected 回滚不把旧会话误标为 rejected
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-fu", reviewId: rev2.review.reviewId, status: "completed", summary: "ok1", verdict: "approved" },
      { isMember: true, boundAttemptId: rev2.review.seats[0].attemptId, callerSessionKey: rev2.review.seats[0].sessionKey, hostSettled: true },
    )
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-fu", reviewId: rev2.review.reviewId, status: "completed", summary: "ok2", verdict: "approved" },
      { isMember: true, boundAttemptId: rev2.review.seats[1].attemptId, callerSessionKey: rev2.review.seats[1].sessionKey, hostSettled: true },
    )

    rejectNextFollowup = true
    const revRejected = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-fu",
      action: "review",
      targetUnitIds: ["u1"],
      seatSessionIds: [rev1.review.seats[0].sessionKey],
    })
    assert.equal(revRejected.review.seats[0].status, "failed")
    const { task: afterRejected } = await readTask(ws, "t-fu")
    assert.equal(afterRejected.sessions[rev1.review.seats[0].sessionKey].status, "completed", "续派未启动拒收必须恢复原会话状态")

    // 6. 非受管态与存在安全风险的历史会话必被拒绝
    await mutateTask(ws, "t-fu", async (t) => {
      t.sessions["direct:bad-1"] = { sessionKey: "direct:bad-1", mode: "direct", status: "completed" }
      t.sessions["agy:unsafe-1"] = { sessionKey: "agy:unsafe-1", mode: "managed", status: "completed" }
      t.attempts["att-unsafe"] = {
        attemptId: "att-unsafe",
        reviewId: rev1.review.reviewId,
        sessionKey: "agy:unsafe-1",
        role: "reviewer",
        transportState: "rejected",
        identityInvalidated: true,
      }
      return { auditEvent: { type: "test-inject" }, result: t }
    })
    await assert.rejects(
      () =>
        rt.executeTool("tw-dispatch", {
          projectRoot: ws,
          taskId: "t-fu",
          action: "review",
          targetUnitIds: ["u1"],
          seatSessionIds: ["direct:bad-1"],
        }),
      (e) => e.code === "SESSION_MODE_INVALID",
    )
    await assert.rejects(
      () =>
        rt.executeTool("tw-dispatch", {
          projectRoot: ws,
          taskId: "t-fu",
          action: "review",
          targetUnitIds: ["u1"],
          seatSessionIds: ["agy:unsafe-1"],
        }),
      (e) => e.code === "REVIEW_FOLLOWUP_UNSAFE",
    )

    // 7. 包交付更新后，旧 rev1/rev2 变 stale，新开审查的 recentReviewReports 不再包含已失效报告
    const run2 = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-fu", action: "run", unitId: "u1" })
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-fu", status: "completed", summary: "v2", changedFiles: [], reportMarkdown: "# v2" },
      { isMember: true, boundAttemptId: run2.attemptId, callerSessionKey: run2.sessionKey, hostSettled: true },
    )
    await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-fu",
      action: "review",
      fresh: true,
      targetUnitIds: ["u1"],
      mode: "single",
    })
    assert.deepEqual(capturedReviewReqs.at(-1).recentReviewReports, [], "delivery 变更后旧审查报告已 stale，不得再带入")

    // 8. 验证同一未失效交付下超过 5 份报告时，按倒序去重截断最多 5 份
    for (let i = 1; i <= 6; i += 1) {
      const rExtra = await rt.executeTool("tw-dispatch", {
        projectRoot: ws,
        taskId: "t-fu",
        action: "review",
        targetUnitIds: ["u1"],
        mode: "single",
      })
      await rt.executeTool(
        "tw-submit",
        {
          projectRoot: ws,
          taskId: "t-fu",
          reviewId: rExtra.review.reviewId,
          status: "completed",
          summary: `extra-${i}`,
          verdict: "approved",
          reportMarkdown: `# extra-${i}`,
        },
        {
          isMember: true,
          boundAttemptId: rExtra.review.seats[0].attemptId,
          callerSessionKey: rExtra.review.seats[0].sessionKey,
          hostSettled: true,
        },
      )
    }
    await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-fu",
      action: "review",
      fresh: true,
      targetUnitIds: ["u1"],
      mode: "single",
    })
    const cappedReports = capturedReviewReqs.at(-1).recentReviewReports
    assert.equal(cappedReports.length, 5)
    assert.ok(cappedReports.every((r) => r.stale === false && r.reportPath.endsWith(".md")))
    assert.equal(new Set(cappedReports.map((r) => r.reportPath)).size, 5)
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("tw-board 支持 refresh 参数向 orchestrator.readRoster 透传 forceRefresh", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-board-refresh-"))
  const orch = createMockOrchestrator()
  const rt = createRuntimeTools({ orchestrator: orch })
  try {
    await rt.executeTool("tw-board", {})
    await rt.executeTool("tw-board", { refresh: true })
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-refresh",
      action: "add",
      unit: { id: "u1", title: "刷新测试", focus: "验证 refresh" },
    })
    orch.readRosterCalls.length = 2
    await rt.executeTool("tw-board", { projectRoot: ws, taskId: "t-refresh" })
    await rt.executeTool("tw-board", { projectRoot: ws, taskId: "t-refresh", refresh: true })

    assert.deepEqual(
      orch.readRosterCalls.map((c) => c.forceRefresh),
      [false, true, false, true],
    )
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

async function withOwnerDispatchFixture(runTest) {
  const projectRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-owner-followup-"))
  const scope = { projectRoot, taskId: "t-owner" }
  const orch = createMockOrchestrator()
  const rt = createRuntimeTools({ orchestrator: orch })
  const run = (overrides = {}) => rt.executeTool("tw-dispatch", { ...scope, action: "run", unitId: "u1", ...overrides })
  const deliver = (attempt, extra = {}) => rt.executeTool("tw-submit", {
    ...scope, status: "completed", summary: "完成本轮", changedFiles: [], ...extra,
  }, { isMember: true, boundAttemptId: attempt.attemptId, callerSessionKey: attempt.sessionKey, hostSettled: true })
  try {
    await rt.executeTool("tw-unit", {
      ...scope, action: "add", unit: { id: "u1", focus: "实施", writeScope: ["src/"] },
    })
    await runTest({ scope, orch, rt, run, deliver })
  } finally {
    await fsp.rm(projectRoot, { recursive: true, force: true })
  }
}

test("同包返工默认续派最近已结算的原写者，显式按 ID 续派不标 autoFollowup", async () => {
  await withOwnerDispatchFixture(async ({ orch, run, deliver }) => {
    const first = await run({ station: "architect" })
    assert.equal(first.ok, true)
    assert.equal(Object.hasOwn(first, "autoFollowup"), false)
    await deliver(first)

    const rework = await run()
    assert.equal(rework.ok, true)
    assert.equal(rework.autoFollowup, true)
    assert.equal(rework.sessionKey, first.sessionKey)
    assert.notEqual(rework.attemptId, first.attemptId)
    assert.equal(orch.launches.at(-1).prevAttemptId, first.attemptId)
    assert.equal(orch.launches.at(-1).station, "architect")
    await deliver(rework)

    const explicit = await run({ followupToSessionId: first.sessionKey })
    assert.equal(explicit.ok, true)
    assert.equal(explicit.sessionKey, first.sessionKey)
    assert.equal(Object.hasOwn(explicit, "autoFollowup"), false)
  })
})

async function withReviewFixture(testBody) {
  await withOwnerDispatchFixture(async (fixture) => {
    const { scope, orch, rt } = fixture
    const requests = []
    const hooks = {}
    orch.launchReviewSeats = async (req) => {
      requests.push(req)
      const receipts = []
      for (const [index, seat] of req.seats.entries()) {
        const sessionKey = seat.followupSession?.sessionKey ?? `dsh:review-${seat.attemptId}`
        if (req.focus === "拒启" || (req.focus === "乱序模型" && index === 2)) {
          receipts.push({ ...seat, outcome: "rejected", sessionKey, model: { provider: "fixture", model: "未启动" } })
          continue
        }
        if (req.focus === "乱序模型" && index === 3) {
          receipts.push({ ...seat, outcome: "unknown", model: req.models[index] })
          continue
        }
        const session = {
          sessionKey, runner: "dsh-local", hostSessionId: sessionKey.split(":")[1], mode: "managed",
          status: "running",
          station: seat.followupSession?.station ?? (req.mode === "single" ? "reviewer" : "expert"),
          model: req.models?.[index] ?? { provider: "fixture", model: `seat-${index}|model`, effort: "high" },
        }
        await req.onBound({ attemptId: seat.attemptId, sessionKey, session })
        receipts.push({ ...seat, outcome: "accepted", sessionKey, session, ...(index === 0 ? { model: session.model } : {}) })
      }
      await hooks.beforeReviewReceipt?.(req, receipts)
      return receipts.reverse()
    }
    const invoke = (name, args = {}, ctx) => rt.executeTool(name, { ...scope, ...args }, ctx)
    const dispatchReview = (mode, options = {}) => invoke("tw-dispatch", {
      action: "review", mode, ...(mode === "final_expert" ? {} : { targetUnitIds: ["u1"] }), ...options,
    })
    const review = async (...args) => (await dispatchReview(...args)).review
    const submitSeat = (rev, options = {}, index = 0, context = {}) => {
      const { sessionKey, attemptId } = rev.seats[index]
      return invoke("tw-submit", { reviewId: rev.reviewId, status: "completed", summary: "审查完成", verdict: "approved", ...options }, {
        isMember: true, callerSessionKey: sessionKey, boundAttemptId: attemptId, hostSettled: true, ...context,
      })
    }
    const amend = (fn) => mutateTask(scope.projectRoot, scope.taskId, async (task) => {
      fn(task)
      return { auditEvent: { type: "fixture-amend" } }
    })
    const snapshot = async () => (await readTask(scope.projectRoot, scope.taskId)).task
    const board = () => invoke("tw-board")
    await testBody({ ...fixture, dispatchReview, review, submitSeat, amend, snapshot, board, requests, invoke, hooks })
  })
}

function assertAutoReview(result, original) {
  assert.equal(result.autoFollowup, true)
  assert.equal(result.review.isFollowup, true)
  assert.equal(result.review.followupFromReviewId, original.reviewId)
  assert.deepEqual(result.review.seats.map((s) => s.sessionKey), original.seats.map((s) => s.sessionKey))
  for (const [i, seat] of result.review.seats.entries()) assert.notEqual(seat.attemptId, original.seats[i].attemptId)
}

test("审查节点冻结独立材料和正式裁决对象，祖先作者与换版沿 DAG 穿透", async () => {
  await withReviewFixture(async ({ scope, run, deliver, invoke, requests, snapshot, submitSeat, board }) => {
    const dispatch = (args) => invoke("tw-dispatch", args)
    const contextPath = path.join(scope.projectRoot, "external.md")
    const reportPath = path.join(scope.projectRoot, "assessment.md")
    await fsp.writeFile(contextPath, "早期材料")
    const { review: external } = await dispatch({ action: "run", inlineUnit: {
      id: "external", kind: "review", contextFiles: ["external.md"], focus: "核对外部材料",
    }, modelOverride: '{"provider":"fixture","model":"external"}' })
    assert.deepEqual(external.targets, [])
    assert.equal(requests.at(-1).nodeId, "external")
    assert.deepEqual(requests.at(-1).models, [{ provider: "fixture", model: "external" }])
    assert.equal((await snapshot()).attempts[external.seats[0].attemptId].role, "reviewer")
    await fsp.writeFile(reportPath, "原审查证据")
    await submitSeat(external, { verdict: "changes_requested", reportPath: "assessment.md" })
    const original = await snapshot()
    assert.equal(original.units.external.status, "done")
    assert.equal(original.units.external.latestDeliveryId, null)
    assert.deepEqual(original.units.external.authorSessionIds, [external.seats[0].sessionKey])
    assert.equal(Object.values(original.attempts).some((a) => a.unitId === "external" && a.role === "owner"), false)

    // 下游既能依据打回结论启动，也不能把上游自己的报告交给同一作者裁决。
    await invoke("tw-unit", { action: "add", units: [
      { id: "decision", kind: "review", station: "expert", dependsOn: ["external"] },
      { id: "phase-b", kind: "design", dependsOn: ["decision"] },
    ] })
    await assert.rejects(() => dispatch({ action: "review", unitId: "decision", targetUnitIds: ["u1"] }), { code: "INVALID_PARAMS" })
    await assert.rejects(() => dispatch({ action: "run", unitId: "decision", followupToSessionId: external.seats[0].sessionKey }), { code: "AUTHOR_REVIEW_FORBIDDEN" })
    await fsp.writeFile(reportPath, "原文已漂移")
    const { review: adjudication } = await dispatch({ action: "review", unitId: "decision" })
    assert.equal(adjudication.mode, "expert")
    assert.deepEqual(adjudication.inputs.upstream, [{ nodeId: external.nodeId, reviewId: external.reviewId }])
    const [report] = requests.at(-1).adjudicationReports
    const source = original.reviews[external.reviewId].seats[0]
    assert.deepEqual(report, { reviewId: external.reviewId, seatId: source.seatId, attemptId: source.attemptId,
      unitIds: [], reportPath: "assessment.md", reportDigest: source.reportDigest, submittedRevision: source.submittedRevision,
      verdict: "changes_requested", summary: source.summary, reportAvailable: false })
    await assert.rejects(() => run({ unitId: "phase-b" }), { code: "DEPENDENCIES_UNSATISFIED" })
    await submitSeat(adjudication)
    await deliver(await run({ unitId: "phase-b" }))
    const { review: followOn } = await dispatch({ action: "review", targetUnitIds: ["phase-b"] })
    await submitSeat(followOn)
    await fsp.writeFile(contextPath, "替换材料")
    assert.ok((await board()).projection.alerts.some((a) => a.code === "doc_drifted" && a.unitId === "external"))
    const { review: fresh } = await dispatch({ action: "review", unitId: "external", fresh: true })
    assert.notDeepEqual(fresh.inputs.contextDigest, external.inputs.contextDigest)
    await submitSeat(fresh)
    const replaced = await snapshot()
    assert.equal(replaced.reviews[adjudication.reviewId].stale, true)
    assert.equal(replaced.reviews[followOn.reviewId].stale, true)
    assert.equal(replaced.units[adjudication.nodeId].status, "done")
    assert.equal(replaced.units["phase-b"].status, "reviewing")
    await assert.rejects(() => run({ unitId: "phase-b" }), { code: "DEPENDENCIES_UNSATISFIED" })
  })
})

test("阶段终审只占用复核焦点；基线和专家桶接受风险分开冻结，改版仍回到焦点", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, invoke, requests, snapshot, board }) => {
    await deliver(await run())
    const base = await review("final_expert")
    assert.deepEqual(base.inputs.baselineUnitIds, [])
    assert.deepEqual(base.inputs.focusUnitIds, ["u1"])
    await submitSeat(base)
    await invoke("tw-unit", { action: "add", units: [
      { id: "phase-b", dependsOn: [base.nodeId] },
      { id: "phase-c", dependsOn: [base.nodeId] },
      { id: "notes", kind: "research", writeScope: ["deleted.md"] },
      { id: "scout", kind: "research" },
    ] })
    await deliver(await run({ unitId: "phase-b" }))
    await deliver(await run({ unitId: "notes" }), { changedFiles: ["deleted.md"] })
    await deliver(await run({ unitId: "scout" }), { status: "blocked" })
    await assert.rejects(() => review("final_expert"), { code: "FINAL_EXPERT_NOT_READY" })
    await deliver(await run({ unitId: "scout" }))
    const second = await review("final_expert")
    assert.deepEqual(second.targets.map((t) => t.unitId), ["notes", "phase-b", "u1"])
    assert.notEqual(second.seats[0].sessionKey, base.seats[0].sessionKey, "前一阶段专家成为新目标的祖先作者，必须冷开")
    assert.equal(second.inputs.baselineReviewId, base.reviewId)
    assert.deepEqual(second.inputs.baselineUnitIds, ["u1"])
    assert.deepEqual(second.inputs.focusUnitIds, ["notes", "phase-b"])
    await submitSeat(second, { verdict: "changes_requested", severityCounts: { p0: 1 } })
    await assert.rejects(() => invoke("tw-unit", { action: "decide", unitId: "u1", decision: { reviewId: second.reviewId, choice: "accept_risk" }, reason: "基线不在默认受影响范围" }), { code: "INVALID_STATE" })
    const accepted = await invoke("tw-unit", { action: "decide", unitId: "phase-b", decision: { reviewId: second.reviewId, choice: "accept_risk" }, reason: "由 Lead 明示接受" })
    assert.deepEqual(accepted.changedUnitIds, ["phase-b"])
    assert.equal((await snapshot()).units["phase-b"].status, "done")

    await deliver(await run({ unitId: "phase-c" }))
    const third = await review("final_expert", { fresh: true })
    assert.notEqual(third.seats[0].sessionKey, second.seats[0].sessionKey)
    assert.deepEqual(third.inputs.baselineUnitIds, ["u1"])
    assert.deepEqual(third.inputs.focusUnitIds, ["notes", "phase-c"])
    assert.deepEqual(requests.at(-1).acceptedRiskItems, [{ ...third.targets.find((t) => t.unitId === "phase-b"), reviewId: second.reviewId, reason: "由 Lead 明示接受" }])
    assert.equal(requests.at(-1).recheckContext.anchorReviewId, second.reviewId)
    await submitSeat(third)
    assert.equal((await board()).projection.finalExpertStatus, "stale", "只读风险项不是全局批准证据")
    const beforeNoFocus = await snapshot()
    await assert.rejects(() => review("final_expert"), { code: "FINAL_EXPERT_NOT_READY", message: /无待核验焦点包.*先提交新交付/ })
    assert.deepEqual(await snapshot(), beforeNoFocus)
    await deliver(await run({ unitId: "phase-b" }))
    const revised = await review("final_expert")
    assert.deepEqual(revised.inputs.focusUnitIds, ["phase-b"])
    assert.deepEqual(requests.at(-1).acceptedRiskItems, [])
    assert.equal((await snapshot()).reviews[second.reviewId].decisions[0].choice, "accept_risk")
  })
})

test("风险包已硬停时无实质焦点原子拒发，不催交新交付", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, invoke, board, requests, scope }) => {
    await deliver(await run())
    const reject = (round) => submitSeat(round, { verdict: "changes_requested", severityCounts: { p1: 1 } })
    await reject(await review("expert", { reason: "核对范围争议" }))
    const last = await review("expert")
    await reject(last)
    await invoke("tw-unit", { action: "decide", unitId: "u1", decision: { reviewId: last.reviewId, choice: "accept_risk" },
      reason: "确认疑点只涉及约定外输入" })
    await invoke("tw-unit", { action: "add", unit: { id: "u2" } })
    await deliver(await run({ unitId: "u2" }))
    const final = await review("final_expert")
    assert.deepEqual(final.inputs.focusUnitIds, ["u2"])
    await submitSeat(final)
    assert.equal((await board()).projection.finalExpertStatus, "stale")
    const dir = path.join(scope.projectRoot, ".team-work", "tasks", scope.taskId)
    const originals = await Promise.all(["task.json", "history.jsonl"].map((f) => fsp.readFile(path.join(dir, f), "utf8")))
    const launches = requests.length
    await assert.rejects(() => review("final_expert", { force: true, reason: "测试强派" }), (e) => {
      assert.equal(e.code, "FINAL_EXPERT_NOT_READY")
      assert.match(e.message, /无待核验焦点包/)
      assert.doesNotMatch(e.message, /先提交新交付/)
      return true
    })
    assert.equal(requests.length, launches)
    assert.deepEqual(await Promise.all(["task.json", "history.jsonl"].map((f) => fsp.readFile(path.join(dir, f), "utf8"))), originals)
  })
})

test("专家末轮预占拒绝再审，但不拦 Owner；零必审可显式批准可选包", async (t) => {
  await t.test("在途返工", async () => withReviewFixture(async ({ run, deliver, review, submitSeat, hooks, board }) => {
    await deliver(await run())
    const first = await review("expert", { reason: "核验接口" })
    await submitSeat(first, { verdict: "changes_requested", severityCounts: { p1: 1 } })
    let owner
    const duringLaunch = async () => {
      const alert = (await board()).projection.alerts.find((a) => a.code === "review_limit")
      assert.match(alert.message, /末轮专家复审已在途.*等待在途审查收口/)
      assert.doesNotMatch(alert.message, /先修根因|action:"decide"|可升级 expert/)
      await assert.rejects(() => review("single", { fresh: true }), { code: "REVIEW_LIMIT_REACHED", message: /专家桶已累计打回 1 轮、在途 1 轮.*等待在途审查收口/ })
      owner = await run()
    }
    hooks.beforeReviewReceipt = duringLaunch
    const pending = await review("expert", { fresh: true })
    assert.ok(owner?.attemptId)
    await submitSeat(pending, { status: "blocked" })
    await deliver(owner)
  }))
  await t.test("显式可选目标", async () => withReviewFixture(async ({ run, deliver, review, submitSeat, invoke, board }) => {
    await invoke("tw-unit", { action: "cancel", unitId: "u1" })
    await invoke("tw-unit", { action: "add", unit: { id: "notes", kind: "research", station: "builder" } })
    await deliver(await run({ unitId: "notes" }))
    assert.equal((await board()).projection.finalExpertStatus, "none")
    await assert.rejects(() => review("final_expert"), { code: "FINAL_EXPERT_NOT_READY" })
    const explicit = await review("final_expert", { targetUnitIds: ["notes"] })
    await submitSeat(explicit)
    assert.equal((await board()).projection.finalExpertStatus, "approved")
  }))
})

test("零必审点名仍逐包取证：风险上下文和先建晚交不能变为批准", async (t) => {
  for (const risk of [true, false]) await t.test(risk ? "风险混合" : "旧席晚交", () => withReviewFixture(async ({ run, deliver, review, submitSeat, invoke, board, snapshot }) => {
    await invoke("tw-unit", { action: "cancel", unitId: "u1" })
    const targetUnitIds = ["a", "b"]
    for (const id of targetUnitIds) {
      await invoke("tw-unit", { action: "add", unit: { id, kind: "research", station: "builder" } })
      await deliver(await run({ unitId: id }))
    }
    const a = { targetUnitIds: ["a"] }
    const reject = (round) => submitSeat(round, { verdict: "changes_requested", severityCounts: { p1: 1 } })
    let pending
    if (risk) {
      await reject(await review("expert", a))
      const last = await review("expert", a)
      await reject(last)
      await invoke("tw-unit", { action: "decide", unitId: "a", decision: { reviewId: last.reviewId, choice: "accept_risk" }, reason: "已确认仅余约定外风险" })
    } else pending = await review("single", a)
    const final = await review("final_expert", { targetUnitIds })
    assert.deepEqual(final.inputs.focusUnitIds, risk ? ["b"] : targetUnitIds)
    await submitSeat(final)
    if (pending) {
      assert.equal((await board()).projection.finalExpertStatus, "approved")
      await reject(pending)
    }
    assert.equal((await board()).projection.finalExpertStatus, "stale")
    if (risk) {
      const before = await snapshot()
      await assert.rejects(() => review("final_expert", { targetUnitIds }), { code: "FINAL_EXPERT_NOT_READY", message: /无待核验焦点包/ })
      assert.deepEqual(await snapshot(), before)
    }
  }))
})

test("同节点专家可裁决普通报告，但下轮不得重新冻结已替换的来源", async (t) => {
  for (const [mode, sameNode, rejected] of [["expert", true, false], ["final_expert", true, true],
    ["expert", false, false], ["final_expert", false, false]]) {
    await t.test(`${mode} / ${sameNode ? "同节点" : "独立节点"}`, () => withReviewFixture(async ({ run, deliver, submitSeat, invoke, requests, board, snapshot, review }) => {
      await deliver(await run())
      const add = (id) => invoke("tw-unit", { action: "add", unit: { id, kind: "review", dependsOn: ["u1"] } })
      await add("g")
      if (!sameNode) await add("expert-node")
      const dispatch = async (unitId, mode, options = {}) => (await invoke("tw-dispatch", { action: "review", unitId, mode, fresh: true, ...options })).review
      const original = await dispatch("g", "single")
      await submitSeat(original, { reportMarkdown: "# 普通审查证据" })
      const evidence = (await snapshot()).reviews[original.reviewId].seats[0]
      const failed = await dispatch("g", "single", { focus: "拒启" })
      assert.equal(failed.seats[0].status, "failed")
      const expertNode = sameNode ? "g" : "expert-node"
      const expert = await dispatch(expertNode, mode)
      assert.deepEqual(expert.inputs.reportRefs.map((r) => [r.reviewId, r.reportPath, r.reportDigest]),
        [[original.reviewId, evidence.reportPath, evidence.reportDigest]])
      assert.ok(requests.at(-1).excludedSessionIds.includes(evidence.sessionKey))
      await submitSeat(expert, rejected ? { verdict: "changes_requested", severityCounts: { p1: 1 } } : {})
      assert.equal((await board()).projection.finalExpertStatus, rejected ? "changes_requested" : "approved")
      const next = await dispatch(expertNode, mode)
      assert.deepEqual(next.inputs.reportRefs.map((r) => r.reviewId), sameNode ? [] : [original.reviewId])
      await submitSeat(next)
      assert.equal((await board()).projection.finalExpertStatus, "approved")
      await invoke("tw-unit", { action: "add", unit: { id: "u2" } })
      await deliver(await run({ unitId: "u2" }))
      const incremental = await review("final_expert", { fresh: true })
      assert.deepEqual(incremental.inputs.baselineUnitIds, ["u1"])
      assert.deepEqual(incremental.inputs.focusUnitIds, ["u2"])
      if (!sameNode && mode === "expert") {
        await submitSeat(incremental)
        const partial = await dispatch("g", "single", { stations: ["reviewer", "reviewer"] })
        await submitSeat(partial, { reportMarkdown: "# 新一轮有效席" })
        await submitSeat(partial, { status: "blocked" }, 1)
        const state = await snapshot()
        assert.equal(reviewHistoryFacts(state, state.reviews[partial.reviewId]).partial, true)
        assert.equal(state.reviews[next.reviewId].stale, true)
        assert.equal((await board()).projection.finalExpertStatus, "stale")
        const recomputed = await review("final_expert", { fresh: true })
        assert.deepEqual(recomputed.inputs.reportRefs.map((r) => r.reviewId), [partial.reviewId])
      }
    }))
  }
})

test("普通在途先等待，等结算后才能给专家末轮分诊", async (t) => {
  for (const count of [0, 1]) await t.test(`普通 ${count}+1`, () => withReviewFixture(async ({ run, deliver, review, submitSeat, invoke, board }) => {
    await deliver(await run())
    await invoke("tw-unit", { action: "finish", unitId: "u1" })
    const reject = (round) => submitSeat(round, { verdict: "changes_requested", severityCounts: { p1: 1 } })
    if (count) await reject(await review("single"))
    const pending = await review("single", { fresh: true })
    await reject(await review("expert", { reason: "裁决共同根因" }))
    const view = (await board()).projection
    const noNudge = /先修根因|action:"decide"|可升级 expert|定向修复后复验|仅剩 1 次专家复审额度/
    for (const code of ["review_limit", "open_critical_findings", "final_expert_pending"]) {
      const alerts = view.alerts.filter((a) => a.code === code)
      assert.ok(alerts.length)
      for (const { message } of alerts) {
        assert.match(message, /等待在途审查收口/)
        assert.doesNotMatch(message, noNudge)
      }
    }
    if (count) await assert.rejects(() => review("single", { fresh: true }), (e) => {
      assert.equal(e.code, "REVIEW_LIMIT_REACHED")
      assert.match(e.message, /普通桶已累计打回 1 轮、在途 1 轮.*等待在途审查收口/)
      assert.doesNotMatch(e.message, noNudge)
      return true
    })
    else {
      // 0+1 可继续派审；只提示等待，不把提示当拒发门禁。
      const allowed = await review("single", { fresh: true })
      await submitSeat(allowed, { status: "blocked" })
    }
    await submitSeat(pending, { status: "blocked" })
    assert.match((await board()).projection.alerts.find((a) => a.code === "review_limit").message, /仅剩 1 次专家复审额度/)
  }))
})

test("联合告警按包分离等待与分诊，不把无在途包的动作发给在途包", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, invoke, board, amend }) => {
    await invoke("tw-unit", { action: "add", unit: { id: "u2" } })
    const targetUnitIds = ["u1", "u2"]
    for (const unitId of targetUnitIds) {
      await deliver(await run({ unitId }))
      await invoke("tw-unit", { action: "finish", unitId })
    }
    const shared = await review("single", { targetUnitIds })
    await submitSeat(shared, { verdict: "changes_requested", affectedUnitIds: targetUnitIds, severityCounts: { p1: 1 } })
    const pending = await review("expert")
    await amend((t) => { t.units.u1.reworkCount = 2 })
    const view = (await board()).projection
    const related = view.alerts.filter((a) => a.code === "open_critical_findings" && a.reviewId === shared.reviewId)
    assert.deepEqual(related.map((a) => a.unitIds), [["u1"], ["u2"]])
    const noNudge = /先修根因|action:"decide"|可升级 expert|定向修复后复验/
    for (const alert of [related[0], view.alerts.find((a) => a.code === "rework_high"), view.alerts.find((a) => a.code === "final_expert_pending")]) {
      assert.match(alert.message, /包 u1.*等待在途审查收口/)
      assert.doesNotMatch(alert.message, noNudge)
    }
    assert.match(related[1].message, /影响包：u2.*定向修复后复验/)
    assert.doesNotMatch(related[1].message, /等待在途审查收口/)
    await submitSeat(pending, { status: "blocked" })
    const after = (await board()).projection.alerts.find((a) => a.code === "open_critical_findings" && a.reviewId === shared.reviewId)
    assert.deepEqual(after.unitIds, targetUnitIds)
    assert.match(after.message, /定向修复后复验/)
  })
})

test("有效显式终审未通过时兜底不把局部专家当作等效动作", async (t) => {
  for (const status of ["failed", "changes_requested"]) await t.test(status, () => withReviewFixture(async ({ run, deliver, review, submitSeat, invoke, board }) => {
    await deliver(await run())
    await invoke("tw-unit", { action: "finish", unitId: "u1" })
    await invoke("tw-unit", { action: "add", unit: { id: "notes", kind: "research", station: "builder" } })
    await deliver(await run({ unitId: "notes" }))
    assert.match((await board()).projection.alerts.find((a) => a.code === "final_expert_pending").message, /补齐 expert/)
    const final = await review("final_expert", { targetUnitIds: ["u1", "notes"] })
    await submitSeat(final, status === "failed" ? { status: "blocked" }
      : { verdict: "changes_requested", affectedUnitIds: ["notes"], severityCounts: { p1: 1 } })
    const local = await review("expert", { reason: "核验其它交付" })
    await submitSeat(local)
    const view = (await board()).projection
    assert.equal(view.finalExpertStatus, status)
    const alert = view.alerts.find((a) => a.code === "final_expert_pending")
    assert.match(alert.message, /处理原终审结论.*重派显式 final_expert/)
    assert.doesNotMatch(alert.message, /补齐 expert/)
  }))
})

test("专家派发安全继承参考路径，显式路径仍严查，瞬态数据不进入账本", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, scope, requests, snapshot, amend }) => {
    const root = scope.projectRoot
    await deliver(await run())
    await fsp.mkdir(path.join(root, "docs"), { recursive: true })
    await fsp.writeFile(path.join(root, "docs/design.md"), "# 设计\n")
    await fsp.writeFile(path.join(root, "docs/constraints.md"), "# 约束\n")
    await fsp.symlink("design.md", path.join(root, "docs/link.md"))
    await fsp.symlink("../..", path.join(root, "docs/out"))
    await amend((t) => { t.units.u1.contextFiles = ["docs/design.md", "docs/design.md", "docs/constraints.md",
      "docs/missing.md", "docs", "docs/link.md", "docs/out/hidden.md", "../escape.md", 42] })
    const before = await snapshot()
    for (const [file, code] of [["docs/missing.md", "ARTIFACT_MISSING"], ["../escape.md", "ARTIFACT_PATH_ESCAPE"],
      ["docs/link.md", "ARTIFACT_PATH_ESCAPE"], ["docs", "ARTIFACT_NOT_FILE"]]) {
      await assert.rejects(() => review("expert", { reason: "直接核验", contextFiles: [file] }), { code })
    }
    assert.equal(requests.length, 0)
    assert.deepEqual(await snapshot(), before)
    const round = await review("expert", { reason: "直接核验", contextFiles: ["docs/design.md"] })
    const req = requests.at(-1)
    assert.deepEqual(req.contextFiles, ["docs/design.md", "docs/constraints.md"])
    assert.deepEqual(Object.keys(round.inputs.contextDigest), req.contextFiles)
    assert.deepEqual(req.expertRoundContext.units.map((u) => [u.unitId, u.round, u.isFinalRound]), [["u1", 1, false]])
    await submitSeat(round)
    const dir = path.join(root, ".team-work", "tasks", scope.taskId)
    for (const name of ["task.json", "history.jsonl"]) {
      assert.doesNotMatch(await fsp.readFile(path.join(dir, name), "utf8"), /"(?:expertRoundContext|recheckContext|anchors|coveredFocusUnitIds)"\s*:/)
    }
  })
})

test("按目标与审查桶记轮；普通桶固定两轮、批量原子拒绝、专家批准单向截断普通桶", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, invoke, snapshot, amend, board }) => {
    await invoke("tw-unit", { action: "add", unit: { id: "u2" } })
    await deliver(await run(), { changedFiles: ["src/shared.mjs"] })
    await deliver(await run({ unitId: "u2" }))
    const full = { targetUnitIds: ["u1", "u2"] }
    const reject = (round) => submitSeat(round, { verdict: "changes_requested", affectedUnitIds: ["u1"], severityCounts: { p1: 2 } })
    for (const mode of ["single", "cross"]) await reject(await review(mode, full))
    const scoped = await snapshot()
    await assert.rejects(() => review("single", { ...full, fresh: true }), { code: "REVIEW_LIMIT_REACHED" })
    assert.deepEqual(await snapshot(), scoped)
    await submitSeat(await review("single", { targetUnitIds: ["u2"] }))
    // 普通桶到限不拦 Owner；新交付也不清掉打回次数。
    await deliver(await run(), { changedFiles: ["src/shared.mjs", "src/once.mjs"] })
    const decide = (decision, reason = "定向处理审查链") => invoke("tw-unit", { action: "decide", decision, reason })
    for (const [decision, reason] of [[[], "原因"], [{ reviewId: "rev-002", choice: "reset" }, "原因"],
      [{ reviewId: "rev-002", choice: "accept_risk", unitId: "u1" }, "原因"], [{ reviewId: "rev-002", choice: "pause" }, " "]]) {
      await assert.rejects(() => decide(decision, reason), { code: "INVALID_PARAMS", message: /accept_risk\|pause/ })
    }
    await assert.rejects(() => decide({ reviewId: "rev-002", choice: "extend" }), { code: "INVALID_PARAMS", message: /accept_risk\|pause/ })
    await amend((t) => { t.reviews["rev-002"].decisions = [{ unitId: "u1", bucket: "regular", choice: "extend" }] })
    const afterLegacy = await snapshot()
    const trend = /rev-001\(0P0\/2P1，按席位\/轮次口径\) → rev-002\(0P0\/2P1，按席位\/轮次口径\)/
    await assert.rejects(() => review("single"), (err) => {
      assert.equal(err.code, "REVIEW_LIMIT_REACHED")
      assert.deepEqual(err.details, [{ unitId: "u1", bucket: "regular", count: 2, limit: 2, inFlight: 0, latestReviewId: "rev-002" }])
      assert.match(err.message, /固定上限 2.*契约内真实阻塞.*accept_risk.*pause.*可升级 expert.*force 无效/)
      assert.match(err.message, trend)
      assert.match(err.message, /连续修改热点：src\/shared\.mjs；累计耗时 \d+m/)
      assert.doesNotMatch(err.message, /extend|已延长|once\.mjs/)
      return true
    })
    const limitAlert = (await board()).projection.alerts.find((alert) => alert.code === "review_limit" && alert.unitId === "u1")
    assert.match(limitAlert.message, trend)
    assert.match(limitAlert.message, /连续修改热点：src\/shared\.mjs；累计耗时 \d+m/)
    assert.deepEqual(await snapshot(), afterLegacy)

    const expert = await review("expert")
    assert.match((await board()).projection.alerts.find((a) => a.code === "review_limit" && a.unitId === "u1").message,
      /专家审查已在途 1 轮.*专家桶已打回 0\/2 轮，普通桶已打回 2\/2 轮.*等待在途审查收口/)
    // 升级首轮在途的看板动作是等待，但专家桶 0+1 尚未触限。
    await assert.rejects(() => review("single", { fresh: true }), { code: "REVIEW_LIMIT_REACHED", message: /普通桶已累计打回 2 轮、在途 0 轮.*等待在途审查收口/ })
    await reject(expert)
    await submitSeat(await review("expert"))
    assert.equal((await review("single")).mode, "single")
  })
})

function assertNewReview(result, request, ...originals) {
  assert.equal(Object.hasOwn(result, "autoFollowup"), false)
  assert.equal(Object.hasOwn(result.review, "isFollowup"), false)
  assert.equal(Object.hasOwn(result.review, "followupFromReviewId"), false)
  assert.ok(request.seats.every((s) => !s.followupSession))
  const oldKeys = new Set(originals.flatMap((r) => r.seats.map((s) => s.sessionKey)))
  assert.ok(result.review.seats.every((s) => s.sessionKey && !oldKeys.has(s.sessionKey)))
}

test("复审默认续单席原会话，兼容旧 cross 与归一化空参数，显式续派不标记", async () => {
  await withReviewFixture(async ({ run, deliver, dispatchReview, submitSeat, snapshot, requests, amend }) => {
    await deliver(await run())
    const initial = await dispatchReview("single")
    assertNewReview(initial, requests.at(-1))
    await submitSeat(initial.review, { reportMarkdown: "# 首审报告" })
    await amend((t) => { t.reviews[initial.review.reviewId].mode = "cross" })
    const before = await snapshot()
    let origin = initial.review
    for (const options of [{ followup: false, models: [], stations: [] }, { models: "[]", seatSessionIds: [] }]) {
      const result = await dispatchReview("cross", options)
      assertAutoReview(result, origin)
      assert.equal(requests.at(-1).seats[0].prevAttemptId, origin.seats[0].attemptId)
      assert.equal(result.review.mode, "single")
      assert.equal(result.review.seats[0].reportId, null)
      await submitSeat(result.review)
      origin = result.review
    }
    const explicit = await dispatchReview("single", { followupReviewId: origin.reviewId })
    assert.equal(explicit.review.isFollowup, true)
    assert.equal(explicit.review.seats[0].sessionKey, origin.seats[0].sessionKey)
    assert.equal(Object.hasOwn(explicit, "autoFollowup"), false)
    const after = await snapshot()
    assert.deepEqual(after.reviews[initial.review.reviewId], before.reviews[initial.review.reviewId])
    assert.deepEqual(after.attempts[initial.review.seats[0].attemptId], before.attempts[initial.review.seats[0].attemptId])
    assert.ok(Object.values(after.reviews).every((r) => !Object.hasOwn(r, "autoFollowup")))
  })
})

test("常规与局部专家按模式和全覆盖选席，超集续审使用会话最新已结算实例", async () => {
  await withReviewFixture(async ({ run, deliver, dispatchReview, submitSeat, requests, invoke }) => {
    await deliver(await run())
    await invoke("tw-unit", { action: "add", unit: { id: "u2", focus: "准备联审" } })
    await deliver(await run({ unitId: "u2" }))
    const all = { targetUnitIds: ["u1", "u2"] }
    const regular = await dispatchReview("single")
    await submitSeat(regular.review)
    const fullRegular = await dispatchReview("single", all)
    assertNewReview(fullRegular, requests.at(-1), regular.review)
    await submitSeat(fullRegular.review)
    const expert = await dispatchReview("expert")
    assertNewReview(expert, requests.at(-1), regular.review, fullRegular.review)
    await submitSeat(expert.review)
    const fullExpert = await dispatchReview("expert", all)
    assertNewReview(fullExpert, requests.at(-1), expert.review, fullRegular.review)
    await submitSeat(fullExpert.review)
    const subset = await dispatchReview("expert")
    assertAutoReview(subset, fullExpert.review)
    await submitSeat(subset.review)
    assertAutoReview(await dispatchReview("single", all), fullRegular.review)
    const recheck = await dispatchReview("expert", all)
    assertAutoReview(recheck, fullExpert.review)
    assert.equal(requests.at(-1).seats[0].prevAttemptId, subset.review.seats[0].attemptId)
  })
})

test("首次全局终审可续局部专家，fresh 冷开，新增结案修复包仍优先续终审席", async () => {
  await withReviewFixture(async ({ run, deliver, dispatchReview, submitSeat, requests, invoke }) => {
    await deliver(await run())
    const local = await dispatchReview("expert", { reason: "局部裁决" })
    await submitSeat(local.review)
    await invoke("tw-unit", { action: "finish", unitId: "u1" })
    const first = await dispatchReview("final_expert")
    assertAutoReview(first, local.review)
    assert.deepEqual(requests.at(-1).focusUnitIds, ["u1"])
    await submitSeat(first.review, { verdict: "changes_requested", severityCounts: { p0: 0, p1: 1, p2: 0 } })
    const fresh = await dispatchReview("expert", { fresh: true })
    assertNewReview(fresh, requests.at(-1), first.review)
    await submitSeat(fresh.review, { status: "blocked" })
    await invoke("tw-unit", { action: "add", unit: {
      id: "fix-u", kind: "fix", focus: "修复终审发现", writeScope: ["fix/"], fixesReviewIds: [first.review.reviewId],
    } })
    const fix = await deliver(await run({ unitId: "fix-u" }))
    await invoke("tw-unit", { action: "finish", unitId: "fix-u" })
    const next = await dispatchReview("final_expert")
    assertAutoReview(next, first.review)
    assert.deepEqual(next.review.targets, [{ unitId: "fix-u", deliveryId: fix.deliveryId }, ...first.review.targets])
  })
})

test("跨子集最近实例失败不回用，健康实例可跨专家模式自动续派", async (t) => {
  for (const scenario of ["退出未交卷", "阻塞交卷", "显式转局部专家"]) {
    await t.test(scenario, () => withReviewFixture(async ({ scope, rt, run, deliver, dispatchReview, submitSeat, snapshot, requests, invoke }) => {
      await deliver(await run())
      await invoke("tw-unit", { action: "add", unit: { id: "u2", focus: "准备联审" } })
      await deliver(await run({ unitId: "u2" }))
      const changedMode = scenario === "显式转局部专家"
      const mode = changedMode ? "final_expert" : "single"
      const all = { targetUnitIds: ["u1", "u2"] }
      if (changedMode) for (const unitId of all.targetUnitIds) await invoke("tw-unit", { action: "finish", unitId })
      const first = await dispatchReview(mode, all)
      await submitSeat(first.review)
      const subset = changedMode
        ? await dispatchReview("expert", { reason: "局部裁决" })
        : await dispatchReview("single")
      assertAutoReview(subset, first.review)
      const { sessionKey, attemptId } = subset.review.seats[0]
      assert.equal(sessionKey, first.review.seats[0].sessionKey)
      if (scenario === "退出未交卷") {
        const exit = await rt.settleAttempt(scope.projectRoot, scope.taskId, attemptId, { exitedWithoutSubmit: true })
        assert.equal(exit.settled, true)
        assert.equal(exit.submitted, false)
        assert.equal(exit.seatFailed, true)
      } else {
        await submitSeat(subset.review, changedMode ? {} : { status: "blocked" })
      }
      const state = await snapshot()
      assert.equal(state.sessions[sessionKey].status, "completed")
      assert.equal(state.reviews[first.review.reviewId].seats[0].status, "completed")
      assert.equal(state.reviews[subset.review.reviewId].seats[0].status, changedMode ? "completed" : "failed")
      assert.equal(state.attempts[attemptId].transportState, scenario === "退出未交卷" ? "failed" : "settled")
      if (scenario === "退出未交卷") assert.equal(state.attempts[attemptId].failureCode, "NO_SUBMISSION")
      const next = await dispatchReview(mode, all)
      if (changedMode) {
        assertAutoReview(next, first.review)
        assert.equal(requests.at(-1).seats[0].prevAttemptId, attemptId)
      } else assertNewReview(next, requests.at(-1), first.review)
    }))
  }
})

test("显式换模、换工位、变席或 fresh 新开，互斥参数不预占", async (t) => {
  const alternatives = [
    ["同一模型且同席数", (session) => ({ models: [session.model, session.model] })],
    ["混合工位", () => ({ stations: ["reviewer", "expert"] })],
    ["异工位", () => ({ stations: ["expert", "expert"] })],
    ["变席", () => ({ stations: ["reviewer"] })],
    ["强制新开", () => ({ fresh: true, stations: ["reviewer", "reviewer"] })],
    ["强制新开且显式选模", (session) => ({ fresh: true, models: [session.model, session.model], stations: ["reviewer", "reviewer"] })],
  ]
  for (const [name, options] of alternatives) {
    await t.test(name, () => withReviewFixture(async ({ run, deliver, dispatchReview, submitSeat, requests, snapshot }) => {
      await deliver(await run())
      const first = await dispatchReview("single", { stations: ["reviewer", "reviewer"] })
      await submitSeat(first.review)
      await submitSeat(first.review, {}, 1)
      const session = (await snapshot()).sessions[first.review.seats[0].sessionKey]
      const next = await dispatchReview("single", options(session))
      assertNewReview(next, requests.at(-1), first.review)
    }))
  }
  await withReviewFixture(async ({ run, deliver, dispatchReview, requests, snapshot }) => {
    await deliver(await run())
    const first = await dispatchReview("single")
    const before = await snapshot()
    const key = first.review.seats[0].sessionKey
    for (const args of [{ followupReviewId: first.review.reviewId }, { seatSessionIds: [key] }, { seatSessionIds: [] }, { followup: true }]) {
      await assert.rejects(() => dispatchReview("single", { fresh: true, ...args }), { code: "INVALID_PARAMS" })
      assert.deepEqual(await snapshot(), before)
      assert.equal(requests.length, 1)
    }
    await assert.rejects(() => dispatchReview("single", { followupReviewId: "rev-missing" }), { code: "REVIEW_FOLLOWUP_NOT_FOUND" })
    assert.deepEqual(await snapshot(), before)
  })
})

test("默认多席复审全量续派；最近原轮任一席不合格就整轮新开", async (t) => {
  const cases = {
    "健康": null,
    "会话忙碌": (_task, session) => { session.status = "running" },
    "尚待启动回填": (_task, _session, attempt) => { attempt.launchPending = true },
    "相关实例在途": (task, _session, attempt) => {
      task.attempts["att-099"] = { ...attempt, attemptId: "att-099", transportState: "unknown" }
    },
    "会话非受管": (_task, session) => { session.mode = "direct" },
    "会话键不一致": (_task, session) => { session.sessionKey = "dsh:another" },
    "缺稳定宿主身份": (_task, session) => { delete session.hostSessionId },
    "席位失败": (_task, _session, _attempt, seat) => { seat.status = "failed" },
    "席位失效": (_task, _session, _attempt, seat) => { seat.invalidatedReason = "已失效" },
    "尝试身份失效": (_task, _session, attempt) => { attempt.identityInvalidated = true },
    "角色不一致": (_task, _session, attempt) => { attempt.role = "expert" },
    "显式工位与原席不符": (_task, session) => { session.station = "expert" },
    "目标作者宿主别名": (task, session) => {
      session.hostSessionId = task.sessions[task.units.u1.authorSessionIds[0]].hostSessionId
    },
    "同轮重复宿主身份": (task, session, _attempt, _seat, firstSeat) => {
      session.hostSessionId = task.sessions[firstSeat.sessionKey].hostSessionId
    },
  }
  for (const [name, mark] of Object.entries(cases)) {
    await t.test(name, () => withReviewFixture(async ({ run, deliver, dispatchReview, submitSeat, requests, amend }) => {
      await deliver(await run())
      const stations = ["reviewer", "reviewer"]
      const earlier = (await dispatchReview("single", { stations })).review
      const original = (await dispatchReview("single", { stations, fresh: true })).review
      // 反序结算仍应按创建序选择原轮。
      for (const rev of [original, earlier]) {
        await submitSeat(rev)
        await submitSeat(rev, {}, 1)
      }
      if (mark) await amend((task) => {
        const [firstSeat, seat] = task.reviews[original.reviewId].seats
        mark(task, task.sessions[seat.sessionKey], task.attempts[seat.attemptId], seat, firstSeat)
      })
      const next = await dispatchReview("single", { stations })
      assert.equal(next.review.seats.length, 2)
      if (mark) assertNewReview(next, requests.at(-1), original, earlier)
      else assertAutoReview(next, original)
    }))
  }
})

test("原轮预期席数记录不一致时不能自动续派", async () => {
  await withReviewFixture(async ({ run, deliver, dispatchReview, submitSeat, amend, requests }) => {
    await deliver(await run())
    const first = await dispatchReview("single")
    await submitSeat(first.review)
    await amend((t) => { t.reviews[first.review.reviewId].expectedSeats = 2 })
    const next = await dispatchReview("single")
    assertNewReview(next, requests.at(-1), first.review)
  })
})

test("并发默认复审只复用原席一次；拒启恢复原会话及可续派实例", async () => {
  await withReviewFixture(async ({ run, deliver, dispatchReview, submitSeat, snapshot, requests, hooks, invoke }) => {
    await deliver(await run())
    await invoke("tw-unit", { action: "add", unit: { id: "u2", focus: "准备联审" } })
    await deliver(await run({ unitId: "u2" }))
    const all = { targetUnitIds: ["u1", "u2"] }
    const first = await dispatchReview("single", all)
    await submitSeat(first.review)
    const original = first.review.seats[0]
    const rejected = await dispatchReview("single", { focus: "拒启" })
    assert.equal(rejected.autoFollowup, true)
    assert.equal(rejected.review.followupFromReviewId, first.review.reviewId)
    assert.equal(rejected.review.seats[0].status, "failed")
    const recovered = await snapshot()
    assert.equal(recovered.sessions[original.sessionKey].status, "completed")
    assert.equal(recovered.attempts[rejected.review.seats[0].attemptId].transportState, "rejected")
    assert.equal(recovered.reviews[first.review.reviewId].seats[0].status, "completed")

    hooks.beforeReviewReceipt = async (req) => {
      if (req.focus !== "并发首轮") return
      const pending = await snapshot()
      const { attemptId } = req.seats[0]
      assert.equal(pending.attempts[attemptId].launchPending, true)
      assert.equal(pending.attempts[attemptId].sessionKey, original.sessionKey)
      const concurrent = await dispatchReview("single", all)
      assertNewReview(concurrent, requests.at(-1), first.review)
    }
    const next = await dispatchReview("single", { ...all, focus: "并发首轮" })
    assertAutoReview(next, first.review)
    assert.equal(requests.at(-2).seats[0].prevAttemptId, original.attemptId)
    assert.equal(requests.filter((req) => req.seats[0].followupSession?.sessionKey === original.sessionKey).length, 2)
  })
})

test("局部专家事前门禁无残留；结案未审告警不限模式，理由只写审计", async () => {
  await withReviewFixture(async ({ scope, run, deliver, review, submitSeat, snapshot, amend, requests, invoke, board }) => {
    await deliver(await run())
    const previous = await snapshot()
    const historyFile = path.join(scope.projectRoot, ".team-work/tasks", scope.taskId, "history.jsonl")
    const history = await fsp.readFile(historyFile, "utf8")
    for (const options of [{}, { reason: " \t", force: true }, { reason: 42 }]) {
      await assert.rejects(() => review("expert", options), { code: "EXPERT_REVIEW_REQUIRES_REASON" })
    }
    assert.equal(requests.length, 0)
    assert.deepEqual(await snapshot(), previous)
    assert.equal(await fsp.readFile(historyFile, "utf8"), history)

    const expert = await review("expert", { reason: "  需裁决接口取舍  " })
    assert.equal(Object.hasOwn((await snapshot()).reviews[expert.reviewId], "reason"), false)
    const events = (await fsp.readFile(historyFile, "utf8")).trim().split("\n").map(JSON.parse)
    assert.equal(events.find((e) => e.type === "review-prepared" && e.reviewId === expert.reviewId).reason, "需裁决接口取舍")
    await submitSeat(expert, { reportMarkdown: "# 局部裁决" })
    const finish = await invoke("tw-unit", { action: "finish", unitId: "u1" })
    for (const alerts of [finish.alerts, (await board()).projection.alerts]) {
      assert.equal(alerts.some((a) => a.code === "unreviewed_done"), false)
      assert.equal(alerts.filter((a) => a.code === "final_expert_pending").length, 0)
    }
    assert.match((await board()).markdown, /全局专家终审：approved/)
    assert.equal((await board()).projection.finalExpertReviewId, expert.reviewId)
    await assert.rejects(() => review("expert"), { code: "EXPERT_REVIEW_REQUIRES_REASON" })
    await deliver(await run({ force: true, reason: "交付新版" }))
    await assert.rejects(() => review("expert"), { code: "EXPERT_REVIEW_REQUIRES_REASON" })

    const regular = await review("cross")
    assert.equal(regular.mode, "single")
    assert.equal(regular.seats.length, 1)
    assert.equal(requests.at(-1).mode, "single")
    await submitSeat(regular, { verdict: "changes_requested" })
    for (const mode of ["single", "cross"]) {
      await amend((task) => { task.reviews[regular.reviewId].mode = mode })
      const allowed = await review("expert")
      assert.equal(allowed.mode, "expert")
      await submitSeat(allowed, { status: "blocked" })
      assert.equal((await snapshot()).reviews[regular.reviewId].mode, mode)
    }
    await amend((task) => { task.reviews[regular.reviewId].stale = true })
    await assert.rejects(() => review("expert"), { code: "EXPERT_REVIEW_REQUIRES_REASON" })
  })
})

test("局部专家软门禁按当前写界计算，方案类写包和只读包豁免", async () => {
  await withReviewFixture(async ({ run, deliver, review, invoke }) => {
    await deliver(await run())
    for (const kind of ["design", "spec", "research", "code"]) {
      const unitId = `pkg-${kind}`
      await invoke("tw-unit", { action: "add", unit: {
        id: unitId, kind, focus: "准备交付", writeScope: kind === "code" ? [] : [`${kind}/`],
      } })
      await deliver(await run({ unitId }))
      assert.equal((await review("expert", { targetUnitIds: [unitId] })).mode, "expert")
    }
    await invoke("tw-unit", { action: "update", unit: { id: "u1", writeScope: [] } })
    assert.equal((await review("expert")).mode, "expert")
  })
})

test("审查证据绑定整轮最新交付和全部目标作者，早交或失效不能消告警", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, snapshot, invoke }) => {
    await deliver(await run())
    await invoke("tw-unit", { action: "finish", unitId: "u1" })
    const final = await review("final_expert")
    await submitSeat(final)
    const base = await snapshot()
    assert.equal(hasValidNonAuthorReview(base, base.units.u1), true)
    assert.equal(hasValidRegularReview(base, base.units.u1), false)
    assert.equal((await projectBoard(base)).alerts.some((a) => a.code === "unreviewed_done"), false)
    for (const mutate of [
      (task, rev) => { rev.stale = true },
      (task, rev) => { rev.targets[0].deliveryId = "del-old" },
      (task, rev, seat) => { seat.status = "failed" },
      (task, rev, seat) => { seat.status = "running" },
      (task, rev, seat) => { seat.sessionKey = null },
      (task, rev, seat) => { seat.invalidatedReason = "身份作废" },
      (task, rev, seat) => { task.attempts[seat.attemptId].identityInvalidated = true },
      (task, rev, seat) => { task.attempts[seat.attemptId].launchPending = true },
      (task, rev, seat) => {
        const deliveryId = task.units.u1.latestDeliveryId
        task.sessions["dsh:author-alias"] = { ...task.sessions[seat.sessionKey], sessionKey: "dsh:author-alias" }
        task.units.u2 = { id: "u2", status: "done", latestDeliveryId: deliveryId, authorSessionIds: ["dsh:author-alias"] }
        rev.targets.push({ unitId: "u2", deliveryId })
      },
    ]) {
      const task = structuredClone(base)
      const rev = task.reviews[final.reviewId]
      mutate(task, rev, rev.seats[0])
      assert.equal(hasValidNonAuthorReview(task, task.units.u1), false, mutate.toString())
      assert.ok((await projectBoard(task)).alerts.some((a) => a.code === "unreviewed_done" && a.unitId === "u1"))
    }
  })
})

test("终审目标、租约和在途 owner 必须在锁内同时就绪", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, amend, snapshot, requests, invoke, board }) => {
    const denied = async (options = {}, code = "FINAL_EXPERT_NOT_READY") => {
      const before = await snapshot()
      const launches = requests.length
      await assert.rejects(() => review("final_expert", options), { code })
      assert.deepEqual(await snapshot(), before)
      assert.equal(requests.length, launches)
    }
    await denied()
    await denied({ targetUnitIds: null }, "INVALID_PARAMS")
    await assert.rejects(() => review("single", { targetUnitIds: [] }), { code: "INVALID_PARAMS" })
    await assert.rejects(() => review("unknown"), { code: "INVALID_PARAMS" })
    await amend((t) => { t.units.u1.status = "cancelled" })
    await denied()
    await amend((t) => { delete t.units.u1 })
    await denied()
    await invoke("tw-unit", { action: "add", units: [
      { id: "u2", focus: "只读验证" }, { id: "u1", focus: "实施", writeScope: ["src/"] }, { id: "cancelled", focus: "待作废" },
    ] })
    await invoke("tw-unit", { action: "cancel", unitId: "cancelled" })
    for (const unitId of ["u1", "u2"]) {
      await deliver(await run({ unitId }))
    }
    const deliveryId = (await snapshot()).units.u1.latestDeliveryId
    assert.equal((await board()).projection.alerts.some((a) => a.code === "final_expert_pending"), false)
    for (const missing of [null, "del-999"]) {
      await amend((t) => { t.units.u1.latestDeliveryId = missing })
      await denied()
    }
    await amend((t) => { t.units.u1.latestDeliveryId = deliveryId })
    for (const status of ["pending", "blocked", "running"]) {
      await amend((t) => { t.units.u1.status = status })
      await denied()
    }
    await amend((t) => { t.units.u1.status = "reviewing" })
    const allReviewing = await review("final_expert")
    assert.deepEqual(allReviewing.targets.map((target) => target.unitId), ["u1", "u2"])
    assert.equal((await board()).projection.finalExpertStatus, "running")
    await invoke("tw-unit", { action: "finish", unitId: "u1" })
    const mixed = await review("final_expert", { targetUnitIds: [] })
    assert.deepEqual(mixed.targets, allReviewing.targets)
    assert.equal((await board()).projection.finalExpertStatus, "running")
    await invoke("tw-unit", { action: "finish", unitId: "u2" })
    await denied({ targetUnitIds: ["u1"] })
    await denied({ targetUnitIds: ["u1", "u2", "cancelled"] })
    await denied({ targetUnitIds: ["u1", "u2", "unknown"] })

    for (const state of ["active", "retired_unsafe"]) {
      await amend((t) => { t.writeLeases.u1 = { state, attemptId: t.units.u1.currentAttemptId } })
      await denied({ followup: true, reason: "不绕过", force: true })
    }
    await amend((t) => { delete t.writeLeases.u1 })
    const ownerStates = [["prepared", false], ["launching", false], ["running", false], ["unknown", false], ["revoked", true], ["failed", true]]
    for (const [transportState, launchPending] of ownerStates) {
      await amend((t) => Object.assign(t.attempts[t.units.u2.currentAttemptId], { transportState, launchPending }))
      await denied({ targetUnitIds: [] })
      assert.match((await board()).projection.alerts.find((a) => a.code === "final_expert_pending").message, /先收口/)
    }
    await amend((t) => { t.attempts[t.units.u2.currentAttemptId].launchPending = false })
    await submitSeat(allReviewing)
    await submitSeat(mixed)
    for (const [input, expected] of [[{}, ["u1", "u2"]], [{ targetUnitIds: [] }, ["u1", "u2"]], [{ targetUnitIds: ["u2", "u1", "u2"] }, ["u2", "u1"]]]) {
      const result = await review("final_expert", input)
      assert.deepEqual(result.targets.map((target) => target.unitId), expected)
      assert.equal((await snapshot()).attempts[result.seats[0].attemptId].role, "expert")
      await submitSeat(result)
    }
  })
})

test("终审六态按优先表派生；新结案、返工和新版交付正确增减提醒", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, snapshot, invoke, board, requests }) => {
    await deliver(await run())
    const local = await review("single")
    await submitSeat(local, { reportMarkdown: "局部审查报告" })
    const finish = await invoke("tw-unit", { action: "finish", unitId: "u1" })
    assert.ok(finish.alerts.some((a) => a.code === "final_expert_pending"))
    const empty = await board()
    assert.equal(empty.projection.finalExpertStatus, "none")
    assert.equal(empty.projection.finalExpertReviewId, null)
    assert.match(empty.markdown, /全局专家终审：none（-）/)

    const final = await review("final_expert", { stations: ["expert", "expert"] })
    const req = requests.at(-1)
    assert.ok(req.seats.every((seat) => !seat.followupSession))
    assert.equal(req.recentReviewReports[0].reviewId, local.reviewId)
    assert.equal((await board()).projection.finalExpertStatus, "running")
    assert.match((await board()).projection.alerts.find((a) => a.code === "final_expert_pending").message, /等待/)
    await submitSeat(final)
    await submitSeat(final, {}, 1)
    assert.equal((await board()).projection.finalExpertStatus, "approved")
    assert.equal((await board()).projection.alerts.some((a) => a.code === "final_expert_pending"), false)
    const base = await snapshot()
    const matrix = [
      ["approved", (t) => { t.units.u1.status = "reviewing" }],
      ["stale", (t, r) => { t.units.u1.status = "running"; r.seats = [] }],
      ["stale", (t) => { t.units.u2 = { id: "u2", status: "pending" } }],
      ["stale", (t, r) => { r.targets = [] }],
      ["stale", (t, r) => { r.targets[0].deliveryId = "del-old"; r.seats[0].status = "running" }, "(0/2)(过期)"],
      ["stale", (t) => { t.units.u1.status = "cancelled" }],
      ["stale", (t) => { delete t.deliveries[t.units.u1.latestDeliveryId] }],
      ["failed", (_t, r) => { r.seats = [] }],
      ["running", (t, r, a, b) => { a.verdict = "changes_requested"; t.attempts[b.attemptId].launchPending = true }],
      ["changes_requested", (_t, _r, a, b) => { a.verdict = "changes_requested"; b.status = "failed" }, "(changes_requested; partial:1/2)"],
      ["failed", (_t, _r, a, b) => { a.verdict = "changes_requested"; a.invalidatedReason = "已作废"; b.status = "failed" }, "(unverified:0/2)"],
      ["failed", (_t, r) => { r.resolved = false }],
      ["failed", (_t, r) => { r.expectedSeats += 1 }, "(unverified)"],
      ["failed", (_t, _r, a) => { a.status = "failed" }],
      ["failed", (_t, _r, a) => { a.verdict = null }],
      ["failed", (_t, _r, a) => { a.severityCounts.p0 = 1 }, "(unverified)"],
      ["failed", (_t, _r, a) => { a.severityCounts.p1 = 1 }, "(unverified)"],
      ["failed", (_t, _r, a) => { a.invalidatedReason = "已作废" }, "(partial:1/2)"],
      ["failed", (t, _r, a) => { t.attempts[a.attemptId].identityInvalidated = true }, "(partial:1/2)"],
    ]
    for (const [status, mutate, badge] of matrix) {
      const task = structuredClone(base)
      const rev = task.reviews[final.reviewId]
      mutate(task, rev, ...rev.seats)
      const view = await projectBoard(task)
      assert.equal(view.finalExpertStatus, status, mutate.toString())
      assert.equal(view.finalExpertReviewId, final.reviewId)
      const ready = ["reviewing", "done"].includes(task.units.u1.status) && task.deliveries[task.units.u1.latestDeliveryId] && !task.units.u2
      assert.equal(view.alerts.filter((a) => a.code === "final_expert_pending").length, status !== "approved" && ready ? 1 : 0, mutate.toString())
      if (badge) assert.equal(view.rows[0].latestReviewSummary, `${final.reviewId}${badge}`, mutate.toString())
    }
    const rejected = await review("final_expert", { focus: "拒启" })
    const rejectedBoard = await board()
    assert.equal(rejectedBoard.projection.finalExpertStatus, "failed")
    assert.equal(rejectedBoard.projection.finalExpertReviewId, rejected.reviewId)
    assert.equal(rejected.seats[0].modelLabel, "-")

    const owner = await run({ force: true, reason: "新版修订" })
    const reopened = (await board()).projection
    assert.equal(reopened.finalExpertStatus, "stale")
    assert.equal(reopened.alerts.some((a) => a.code === "final_expert_pending"), false)
    await deliver(owner)
    const finishedAgain = await invoke("tw-unit", { action: "finish", unitId: "u1" })
    assert.match(finishedAgain.alerts.find((a) => a.code === "final_expert_pending").message, /stale/)
  })
})

test("终审发现 P0/P1 不视为已接受风险，返工并通过新终审后才消除告警", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, invoke, board }) => {
    const finish = () => invoke("tw-unit", { action: "finish", unitId: "u1" })
    const original = await deliver(await run())
    await finish()
    const finding = await review("final_expert")
    const isFinding = (a) => a.code === "open_critical_findings" && a.reviewId === finding.reviewId
    await submitSeat(finding, { verdict: "changes_requested", severityCounts: { p0: 1, p1: 1, p2: 0 } })

    const { projection, markdown } = await board()
    const alert = projection.alerts.find(isFinding)
    assert.equal(alert?.severity, "warning")
    assert.equal(alert.riskAccepted, false)
    assert.deepEqual(alert.unitIds, ["u1"])
    assert.match(alert.message, /仅剩 1 次专家复审额度.*共同根因一次修透.*tw-unit\(action:"decide".*accept_risk/)
    assert.doesNotMatch(alert.message, /force\s*:|tw-dispatch run|tw-unit\(finish\)|续派或重派|结案后重新/)
    assert.ok(markdown.includes(alert.message))

    const revised = await deliver(await run({ force: true, reason: "修复终审发现" }))
    assert.notEqual(revised.deliveryId, original.deliveryId)
    const revisedView = (await board()).projection
    assert.equal(revisedView.alerts.some(isFinding), true)
    assert.match(revisedView.alerts.find((a) => a.code === "final_expert_pending").message, /仅剩 1 次专家复审额度/)
    assert.ok(revisedView.alerts.some((a) => a.code === "review_stale" && a.reviewId === finding.reviewId))
    const clean = await review("final_expert")
    assert.deepEqual(clean.targets, [{ unitId: "u1", deliveryId: revised.deliveryId }])
    assert.equal(clean.followupFromReviewId, finding.reviewId)
    assert.equal(clean.seats[0].sessionKey, finding.seats[0].sessionKey)
    assert.equal((await board()).projection.alerts.some(isFinding), true)
    await submitSeat(clean)
    const approved = (await board()).projection
    assert.equal(approved.finalExpertStatus, "approved")
    assert.equal(approved.finalExpertReviewId, clean.reviewId)
    assert.equal(approved.alerts.some(isFinding), false)
    assert.equal(approved.alerts.some((a) => a.code === "review_stale" && a.reviewId === finding.reviewId), false)
    assert.equal(approved.rows[0].status, "reviewing")
    assert.equal(approved.taskCompleted, false)
    await finish()
    const finished = (await board()).projection
    assert.equal(finished.finalExpertStatus, "approved")
    assert.equal(finished.taskCompleted, true)
  })
})

test("复验只取同族相交的有效历史轮，按数字序合并期间交付并保留最近状态摘要", async () => {
  await withReviewFixture(async ({ run, deliver, dispatchReview, submitSeat, amend, requests, invoke, snapshot }) => {
    await deliver(await run())
    const anchor = (await dispatchReview("single", { stations: ["reviewer", "reviewer"] })).review
    await submitSeat(anchor, { verdict: "changes_requested", reportMarkdown: "打回报告", affectedUnitIds: ["u1"], summary: "核对问题" })
    await submitSeat(anchor, { status: "blocked" }, 1)
    await invoke("tw-unit", { action: "add", units: [{ id: "new-u", focus: "新增" }, { id: "same-u", focus: "未变" }] })
    const added = await deliver(await run({ unitId: "new-u" }))
    const unchanged = await deliver(await run({ unitId: "same-u" }))
    const ids = ["new-u", "u1", "same-u"]
    const zero = { p0: 0, p1: 0, p2: 0 }
    await amend((t) => {
      const old = t.reviews[anchor.reviewId]
      Object.assign(old, { mode: "cross", stale: true })
      old.targets = [{ unitId: "u1", deliveryId: "del-998" }, { unitId: "same-u", deliveryId: unchanged.deliveryId }]
      const author = t.units.u1.authorSessionIds[0]
      t.sessions["dsh:author-alias"] = { ...t.sessions[author], sessionKey: "dsh:author-alias", runner: "dsh-acp" }
      const history = (i, options = {}, seat = {}) => {
        const reviewId = `rev-${100 + i}`
        const attemptId = `att-${100 + i}`
        // 这些是兼容历史，缺 nodeId 的旧轮不要求审查节点绑定。
        t.attempts[attemptId] = { attemptId }
        t.reviews[reviewId] = {
          ...structuredClone(old), nodeId: undefined, implicitNode: undefined, reviewId, createdRevision: old.createdRevision + i, mode: "single",
          expectedSeats: 1, seats: [{ ...old.seats[0], attemptId, reportPath: null, ...seat }], ...options,
        }
        return t.attempts[attemptId]
      }
      history(9, { mode: "expert" })
      history(8, { mode: "final_expert" }, { status: "failed" })
      history(7, { targets: [{ unitId: "other-u", deliveryId: "del-003" }] })
      history(6, {}, { status: "failed" })
      history(5, {}, { invalidatedReason: "作废" })
      history(4, {}, { sessionKey: "dsh:author-alias" })
      history(3).identityInvalidated = true
      history(2).launchPending = true
      history(1, { expectedSeats: 2 }, { verdict: "approved" })
      history(10, {}, { sessionKey: " " })
      history(11, {}, { verdict: null })
      history(12, { createdRevision: old.createdRevision - 1 }, { status: "failed" })
      history(13, { seats: [
        { ...old.seats[0], verdict: "approved" }, old.seats[1],
      ], expectedSeats: 2 })
      for (const [n, unitId, changedFiles] of [
        [1002, "u1", ["src/c", "src/shared"]], [1001, "new-u", ["src/other"]],
        [1000, "u1", ["src/b", "src/shared"]], [999, "u1", ["src/a", "src/shared"]],
        [998, "u1", ["src/old"]], [1003, "u1", ["src/future"]],
      ]) {
        const deliveryId = `del-${n}`
        t.deliveries[deliveryId] = { deliveryId, unitId, changedFiles, reportPath: `docs/del-${n}.md` }
      }
      t.deliveries[added.deliveryId].changedFiles = ["docs/new.md"]
      Object.assign(t.units.u1, { latestDeliveryId: "del-1002" })
    })
    await deliver(await run(), { status: "blocked", summary: "最近阻塞状态", reportMarkdown: "阻塞报告不是交付" })
    const before = await snapshot()
    const { verifiedSeats, cleanApproved } = reviewHistoryFacts(before, before.reviews[anchor.reviewId])
    assert.equal(verifiedSeats.length, 1)
    assert.equal(cleanApproved, false)
    await assert.rejects(() => dispatchReview("cross", { fresh: true, targetUnitIds: ids }), { code: "NO_DELIVERY_TO_REVIEW" })
    assert.deepEqual(await snapshot(), before)
    await amend((t) => { t.units.u1.status = "reviewing" })
    const regularRecheck = await dispatchReview("cross", { fresh: true, targetUnitIds: ids })
    assert.deepEqual(requests.at(-1).recentReviewReports, [])
    assert.deepEqual(requests.at(-1).recheckContext, {
      anchorReviewId: anchor.reviewId, mode: "single",
      blockingSeats: [{ seatId: "seat-1", summary: "核对问题", reportPath: verifiedSeats[0].reportPath, severityCounts: zero, affectedUnitIds: ["u1"] }],
      unitChanges: [
        { unitId: "new-u", kind: "new_unit", fromDeliveryId: null, toDeliveryId: added.deliveryId, changedFiles: ["docs/new.md"], reportPath: null, summary: "完成本轮" },
        { unitId: "u1", kind: "updated", fromDeliveryId: "del-998", toDeliveryId: "del-1002", changedFiles: ["src/a", "src/shared", "src/b", "src/c"], reportPath: "docs/del-1002.md", summary: "最近阻塞状态" },
        { unitId: "same-u", kind: "unchanged", fromDeliveryId: unchanged.deliveryId, toDeliveryId: unchanged.deliveryId, changedFiles: [], reportPath: null, summary: "完成本轮" },
      ],
    })
    await submitSeat(regularRecheck.review, { status: "blocked" })
    const expert = await dispatchReview("expert", { reason: "专项复验", fresh: true })
    assert.equal(requests.at(-1).recheckContext.anchorReviewId, "rev-109")
    assert.equal(requests.at(-1).recheckContext.mode, "expert")
    assert.equal(requests.at(-1).recheckContext.blockingSeats[0].reportPath, null)
    await submitSeat(expert.review)
    await amend((t) => {
      t.reviews[expert.review.reviewId].stale = true
      t.reviews[expert.review.reviewId].createdRevision = 1000
      t.units.u1.latestDeliveryId = "del-1000"
      t.reviews[anchor.reviewId].targets[0].deliveryId = "del-999"
    })
    await dispatchReview("expert", { reason: "重新首审", fresh: true })
    assert.equal(requests.at(-1).recheckContext, null, "过期干净批准仍截断旧打回")
    await amend((t) => { t.reviews[anchor.reviewId].seats[0].submittedRevision = 1001 })
    await dispatchReview("single", { fresh: true })
    assert.deepEqual(requests.at(-1).recheckContext.unitChanges[0].changedFiles, ["src/b", "src/shared"], "晚交普通打回仍在，排除 del-999，包含 del-1000")
  })
})

test("终审仅按有效打回轮计数，1/2 分诊、预占纯等待，2/2 连 force 也不绕过", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, amend, snapshot, board, invoke, requests }) => {
    await deliver(await run())
    await amend((t) => { t.units.u1.reworkCount = 2 })
    const alert = async (code) => (await board()).projection.alerts.find((a) => a.code === code)
    const first = await review("final_expert")
    await submitSeat(first, { verdict: "changes_requested", severityCounts: { p0: 1 } })
    const failed = await review("final_expert", { fresh: true, focus: "拒启" })
    await amend((t) => { t.reviews[first.reviewId].seats[0].invalidatedReason = "作废" })
    assert.match((await alert("rework_high")).message, /实际审查结论分诊/)
    await amend((t) => { delete t.reviews[first.reviewId].seats[0].invalidatedReason })
    assert.match((await alert("rework_high")).message, /专家审查已累计打回 1\/2 轮.*共同根因一次修透.*accept_risk.*pause/)
    assert.doesNotMatch((await alert("rework_high")).message, /可升级 expert/)
    assert.equal(countConsecutiveFinalExpertRejections(await snapshot()), 1)
    assert.equal(failed.seats[0].status, "failed")
    const critical = await alert("open_critical_findings")
    assert.equal(critical.severity, "warning")
    assert.equal(critical.riskAccepted, false)
    assert.match(critical.message, /专家审查已累计打回 1\/2 轮（仅剩 1 次专家复审额度）.*rev-001\(1P0\/0P1\).*共同根因.*契约内真实阻塞.*accept_risk.*pause.*force 无效/)
    assert.doesNotMatch(critical.message, /force\s*:|续派或重派|直接发起/)
    assert.match((await alert("final_expert_pending")).message, /1\/2.*tw-unit.*decide/)
    const frozen = await snapshot()
    const decide = (reviewId, choice, reason = "锁内记录本轮决定") => invoke("tw-unit", { action: "decide", decision: { reviewId, choice }, reason })
    await assert.rejects(() => decide(first.reviewId, "extend"), { code: "INVALID_PARAMS" })
    assert.match((await decide(first.reviewId, "pause")).message, /保留当前已交卷的最佳交付.*核实停写.*已完成成果、未决卡点及可选方案.*结束本轮等待用户裁决/)
    const afterDecision = await snapshot()
    for (const key of ["units", "reviews", "deliveries", "writeLeases"]) assert.deepEqual(afterDecision[key], frozen[key])
    const clean = await review("final_expert", { fresh: true })
    assert.match((await alert("final_expert_pending")).message, /等待本轮终审/)
    const noNudge = /先修根因|action:"decide"|可升级 expert|定向修复后复验/
    for (const code of ["rework_high", "open_critical_findings", "final_expert_pending"]) {
      assert.match((await alert(code)).message, /等待.*收口/)
      assert.doesNotMatch((await alert(code)).message, noNudge)
    }
    for (const mode of ["expert", "final_expert", "single"]) await assert.rejects(() => review(mode, { fresh: true }), (e) => {
      assert.equal(e.code, "REVIEW_LIMIT_REACHED")
      assert.deepEqual(e.details, [{ unitId: "u1", bucket: "expert", count: 1, limit: 2, inFlight: 1, latestReviewId: first.reviewId }])
      assert.match(e.message, /累计打回 1 轮、在途 1 轮，固定上限 2.*等待在途审查收口/)
      assert.doesNotMatch(e.message, noNudge)
      return true
    })
    await submitSeat(clean)
    const task = await snapshot()
    assert.equal(countConsecutiveFinalExpertRejections(task), 0)
    assert.match((await alert("rework_high")).message, /实际审查结论分诊/, "有效终审不依赖打回轮数")
    task.reviews[clean.reviewId].stale = true
    assert.equal(countConsecutiveFinalExpertRejections(task), 0)
    assert.ok((await projectBoard(task)).alerts.some((a) => a.code === "open_critical_findings"), "过期干净批准截断历史计数，但不消解当前发现")
    await deliver(await run())
    await submitSeat(await review("final_expert"), { verdict: "changes_requested", severityCounts: { p1: 1 } })
    const second = await review("final_expert", { fresh: true, stations: ["expert", "expert"] })
    await submitSeat(second, { verdict: "changes_requested", severityCounts: { p1: 1 } })
    assert.equal(countConsecutiveFinalExpertRejections(await snapshot()), 1, "未收口不计轮")
    await submitSeat(second, { verdict: "changes_requested" }, 1)
    assert.equal(countConsecutiveFinalExpertRejections(await snapshot()), 2)
    assert.match((await alert("final_expert_pending")).message, /累计打回 2 轮，固定上限 2.*打回趋势.*均已硬停/)
    const capped = await snapshot()
    const beforeLaunches = requests.length
    for (const operation of [() => review("final_expert", { fresh: true, force: true, reason: "不绕过" }), () => run({ force: true, reason: "不绕过" }), () => review("single")]) {
      await assert.rejects(operation, (e) => {
        assert.equal(e.code, "REVIEW_LIMIT_REACHED")
        assert.match(e.message, /累计打回 2 轮、在途 0 轮，固定上限 2.*均已硬停.*accept_risk.*pause.*force 无效/)
        assert.doesNotMatch(e.message, /先修根因|可升级 expert/)
        return true
      })
    }
    assert.deepEqual(await snapshot(), capped)
    assert.equal(requests.length, beforeLaunches)
  })
})

test("旧审过期只在全部目标已有新版非作者审查或作废后停止提醒", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, snapshot, invoke }) => {
    await deliver(await run())
    await invoke("tw-unit", { action: "add", unit: { id: "u2", focus: "并审" } })
    await deliver(await run({ unitId: "u2" }))
    const old = await review("single", { targetUnitIds: ["u1", "u2"] })
    await submitSeat(old)
    await deliver(await run())
    const next = await review("single", { fresh: true })
    await submitSeat(next, { verdict: "changes_requested" })
    const task = await snapshot()
    const alerted = async () => (await projectBoard(task)).alerts.some((a) => a.code === "review_stale" && a.reviewId === old.reviewId)
    assert.equal(await alerted(), true, "新版只审了部分目标")
    task.units.u2.status = "cancelled"
    assert.equal(await alerted(), false, "非作者打回同样是已审；另一目标已作废")
    delete task.units.u2
    assert.equal(await alerted(), true, "目标缺失不当作取消")
  })
})

test("已早交但回执待核的直接复审或关联 fix 均不能消解终审 P0/P1", async () => {
  for (const target of ["u1", "fix-u"]) {
    await withReviewFixture(async ({ run, deliver, review, submitSeat, invoke, board, snapshot, hooks }) => {
      await deliver(await run())
      await invoke("tw-unit", { action: "finish", unitId: "u1" })
      const finding = await review("final_expert")
      await submitSeat(finding, { verdict: "changes_requested", severityCounts: { p0: 1, p1: 1, p2: 0 } })
      const isFinding = (a) => a.code === "open_critical_findings" && a.reviewId === finding.reviewId
      if (target === "fix-u") {
        await invoke("tw-unit", { action: "add", unit: {
          id: target, kind: "fix", focus: "修复终审发现", writeScope: ["fix/"], fixesReviewIds: [finding.reviewId],
        } })
        await deliver(await run({ unitId: target }))
      }

      let paused, beforeFinish, finish, during
      hooks.beforeReviewReceipt = async (req, seats) => {
        // 编排器阻塞在此，确保读板和结案都发生在启动回执核验之前。
        await submitSeat({ reviewId: req.reviewId, seats }, {}, 0, { hostSettled: false })
        paused = await snapshot()
        if (target === "fix-u") {
          beforeFinish = (await board()).projection
          finish = await invoke("tw-unit", { action: "finish", unitId: target })
        }
        during = (await board()).projection
      }
      const clean = target === "fix-u" ? await review("single", { targetUnitIds: [target] }) : await review("final_expert")
      const pending = paused.reviews[clean.reviewId]
      assert.equal(pending.resolved, true)
      assert.equal(pending.seats[0].verdict, "approved")
      assert.equal(paused.attempts[pending.seats[0].attemptId].launchPending, true)
      assert.equal(during.alerts.find(isFinding)?.severity, "warning", target)
      assert.equal(during.rows.find((row) => row.unitId === target).latestReviewSummary, `${clean.reviewId}(unverified)`)
      if (target === "fix-u") {
        assert.equal(beforeFinish.alerts.find(isFinding)?.severity, "warning")
        assert.equal(finish.alerts.find(isFinding)?.severity, "warning")
        assert.match(finish.markdown, /open_critical_findings/)
        assert.equal(during.rows.find((row) => row.unitId === target).status, "done")
        assert.ok(during.alerts.some((a) => a.code === "unreviewed_done" && a.unitId === target))
      }
      assert.equal(during.finalExpertStatus, target === "fix-u" ? "stale" : "running")
      assert.ok(during.alerts.some((a) => a.code === "final_expert_pending"))

      const after = (await board()).projection
      assert.equal((await snapshot()).attempts[pending.seats[0].attemptId].launchPending, false)
      assert.equal(after.alerts.some(isFinding), false, target)
      assert.equal(after.rows.find((row) => row.unitId === target).latestReviewSummary, `${clean.reviewId}(approved)`)
      assert.equal(after.alerts.some((a) => a.code === "unreviewed_done" && a.unitId === target), false)
      assert.equal(after.finalExpertStatus, target === "fix-u" ? "stale" : "approved")
      assert.equal(after.alerts.some((a) => a.code === "final_expert_pending"), target === "fix-u")
    })
  }
})

test("自动复审只选当前角色匹配的历史轮；拒启不改变同会话最近角色", async () => {
  for (const [firstMode, changedMode] of [["single", "expert"], ["expert", "single"]]) {
    await withReviewFixture(async ({ run, deliver, review, submitSeat, snapshot, requests, invoke }) => {
      await deliver(await run())
      const first = await review(firstMode, { reason: "显式局部裁决" })
      await submitSeat(first)
      if (firstMode === "single") {
        await assert.rejects(() => review("expert", { followupReviewId: first.reviewId }), { code: "AUTHOR_REVIEW_FORBIDDEN" })
      }
      const next = firstMode === "single" ? await review(changedMode, { fresh: true })
        : await review(changedMode, { followupReviewId: first.reviewId })
      await submitSeat(next)
      const key = next.seats[0].sessionKey
      assert.equal((await snapshot()).sessions[key].station, "expert")
      if (firstMode === "single") assert.notEqual(next.seats[0].sessionKey, first.seats[0].sessionKey)
      else assert.equal(next.seats[0].sessionKey, first.seats[0].sessionKey)
      if (firstMode === "expert") await assert.rejects(() => review(firstMode, { seatSessionIds: [key], focus: "拒启" }), { code: "AUTHOR_REVIEW_FORBIDDEN" })
      const rejected = await review("single", { seatSessionIds: [key], focus: "拒启" })
      assert.equal(rejected.seats[0].status, "failed")
      if (firstMode === "expert") await assert.rejects(() => review(firstMode, { followup: true }), { code: "REVIEW_FOLLOWUP_NOT_FOUND" })
      const automatic = await review(changedMode, { followup: true })
      assert.equal(automatic.followupFromReviewId, next.reviewId)
      assert.equal(automatic.seats[0].sessionKey, key)
      assert.equal(requests.at(-1).seats[0].prevAttemptId, next.seats[0].attemptId)
      await submitSeat(automatic)
      await invoke("tw-unit", { action: "finish", unitId: "u1" })
      if (changedMode === "expert") {
        // 普通报告的历史作者不能显式续派终审，仍可复用上一轮独立专家。
        await assert.rejects(() => review("final_expert", { seatSessionIds: [first.seats[0].sessionKey] }), { code: "AUTHOR_REVIEW_FORBIDDEN" })
        assert.equal((await review("final_expert", { followup: true })).seats[0].sessionKey, key)
      } else {
        await assert.rejects(() => review("final_expert", { followup: true }), { code: "REVIEW_FOLLOWUP_NOT_FOUND" })
      }
    })
  }
})

test("自动复审只在角色字段缺失时逐级回退，旧 cross 等同 reviewer", async () => {
  await withReviewFixture(async ({ run, deliver, review, submitSeat, amend, requests }) => {
    await deliver(await run())
    const original = await review("single")
    await submitSeat(original)
    const levels = [
      { attemptRole: "reviewer", seatRole: "owner", mode: "expert", station: "expert", accepted: true },
      { seatRole: "reviewer", mode: "expert", station: "expert", accepted: true },
      { mode: "cross", station: "expert", accepted: true },
      { station: "reviewer", accepted: true },
      { attemptRole: "owner", seatRole: "reviewer", mode: "single", station: "reviewer", accepted: false },
      { seatRole: "unknown", mode: "single", station: "reviewer", accepted: false },
      { mode: "unknown", station: "reviewer", accepted: false },
      { station: "builder", accepted: false },
      { attemptRole: "reviewer", station: "reviewer", wrongSeat: true, accepted: false },
    ]
    for (const fixture of levels) {
      await amend((t) => {
        const originalSeat = original.seats[0]
        for (const id of Object.keys(t.reviews)) if (id !== original.reviewId) delete t.reviews[id]
        for (const att of Object.values(t.attempts)) if (att.reviewId && att.attemptId !== originalSeat.attemptId) delete t.attempts[att.attemptId]
        const rev = t.reviews[original.reviewId]
        const seat = rev.seats[0]
        const att = t.attempts[seat.attemptId]
        att.role = fixture.attemptRole
        att.seatId = fixture.wrongSeat ? "seat-other" : seat.seatId
        seat.role = fixture.seatRole
        rev.mode = fixture.mode
        t.sessions[seat.sessionKey].station = fixture.station
      })
      if (!fixture.accepted) {
        await assert.rejects(() => review("single", { followup: true }), { code: "REVIEW_FOLLOWUP_NOT_FOUND" })
      } else {
        const result = await review("single", { followup: true })
        assert.equal(result.followupFromReviewId, original.reviewId)
        assert.equal(requests.at(-1).seats[0].prevAttemptId, original.seats[0].attemptId)
        await submitSeat(result)
      }
    }
  })
})

test("乱序审查回执按最终席位展示实际模型，显式无 effort 与持久事实不变", async () => {
  await withReviewFixture(async ({ rt, orch, run, deliver, review, requests, snapshot, amend, board }) => {
    const properties = rt.definitions.find((tool) => tool.name === "tw-dispatch").inputSchema.properties
    assert.deepEqual(properties.mode.enum, ["single", "expert", "final_expert"])
    for (const key of ["modelOverride", "models"]) assert.match(properties[key].description, /默认省略.*effort.*不回填/)
    const owner = await run({ modelOverride: "fixture/owner" })
    assert.equal(orch.launches.at(-1).modelOverride.effort, undefined)
    await deliver(owner)
    const selected = await review("single", { focus: "乱序模型", models: JSON.stringify([
      "fixture/a", { provider: "fixture", model: "b|raw", effort: "low" }, "fixture/c@high", "fixture/d@high",
    ]) })
    assert.equal(requests.at(-1).models[0].effort, undefined)
    assert.deepEqual(selected.seats.map((s) => s.modelLabel), ["fixture/a", "fixture/b|raw@low", "-", "fixture/d@high"])
    assert.ok((await snapshot()).reviews[selected.reviewId].seats.every((s) => !Object.hasOwn(s, "modelLabel")))
    await amend((t) => { t.sessions[owner.sessionKey].model = { provider: "fixture", model: "x|y", effort: "medium" } })
    const view = await board()
    assert.equal(view.projection.rows[0].modelLabel, "fixture/x|y@medium")
    assert.ok(view.markdown.includes("fixture/x\\|y@medium"))
    assert.ok(!view.markdown.includes("fixture/x\\\\|y@medium"))
    await amend((t) => { t.sessions[owner.sessionKey].model = "fixture/x@high" })
    assert.equal((await board()).projection.rows[0].modelLabel, "fixture/x@high")
  })
})

test("结算按本轮回显报告，覆盖重放、待启动、阻塞、无 ID、失联及未交", async () => {
  await withReviewFixture(async ({ scope, rt, run, deliver, review, submitSeat, amend }) => {
    const settle = (attempt, options) => rt.settleAttempt(scope.projectRoot, scope.taskId, attempt.attemptId, options)
    const check = (result, reportId, reportPath) => assert.deepEqual([result.reportId, result.reportPath], [reportId, reportPath])
    const report = (attempt) => [`rpt-${attempt.attemptId}`, `.team-work/tasks/${scope.taskId}/reports/rpt-${attempt.attemptId}.md`]
    const first = await run()
    check(await settle(first), null, null)
    await deliver(first, { reportMarkdown: "首轮报告" })
    check(await settle(first), ...report(first))
    assert.equal((await settle(first)).noop, true)

    const blocked = await run()
    assert.equal(blocked.sessionKey, first.sessionKey)
    await fsp.writeFile(path.join(scope.projectRoot, "blocked.md"), "阻塞报告")
    await deliver(blocked, { status: "blocked", reportPath: "blocked.md" })
    check(await settle(blocked), null, "blocked.md")
    const newer = await run()
    await deliver(newer, { reportMarkdown: "新一轮报告" })
    check(await settle(first), ...report(first))
    check(await settle(blocked), null, "blocked.md")
    check(await settle(newer), ...report(newer))

    const rev = await review("single", { stations: ["reviewer", "reviewer"] })
    const [early, late] = rev.seats
    await amend((t) => { t.attempts[early.attemptId].launchPending = true })
    await submitSeat(rev, { reportMarkdown: "早交报告" }, 0, { hostSettled: false })
    await submitSeat(rev, { reportMarkdown: "另一席报告" }, 1, { hostSettled: false })
    const pending = await settle(early)
    assert.equal(pending.pendingLaunch, true)
    check(pending, ...report(early))
    const lost = await settle(late, { transportLost: true })
    assert.equal(lost.unobserved, true)
    check(lost, ...report(late))
    check(await settle(late), ...report(late))
    await amend((t) => { t.attempts[early.attemptId].launchPending = false })
    check(await settle(early), ...report(early))

    const noSubmission = await review("single", { stations: ["reviewer", "reviewer", "reviewer"] })
    check(await settle(noSubmission.seats[0]), null, null)
    const exited = await settle(noSubmission.seats[0], { exitedWithoutSubmit: true })
    assert.equal(exited.seatFailed, true)
    check(exited, null, null)
    const exitedReplay = await settle(noSubmission.seats[0])
    assert.equal(exitedReplay.code, "NO_SUBMISSION")
    check(exitedReplay, null, null)
    const lostUnsubmitted = await settle(noSubmission.seats[1], { transportLost: true })
    assert.equal(lostUnsubmitted.unobserved, true)
    check(lostUnsubmitted, null, null)
    await submitSeat(noSubmission, {}, 2)
    check(await settle(noSubmission.seats[2]), null, null)
    const lostOwner = await run()
    const unsubmittedOwner = await settle(lostOwner, { exitedWithoutSubmit: true })
    assert.equal(unsubmittedOwner.code, "NO_SUBMISSION")
    check(unsubmittedOwner, null, null)
  })
})

test("报告分页按 UTF-16 码元，路径只引用最新创建轮并单次转义", async () => {
  await withReviewFixture(async ({ scope, rt, run, deliver, review, submitSeat, snapshot, invoke }) => {
    const fields = rt.definitions.find((tool) => tool.name === "tw-board").inputSchema.properties
    assert.match(fields.offset.description, /0.*UTF-16.*非行数/)
    assert.match(fields.limit.description, /UTF-16.*非行数.*12000.*48000.*reportPath/)
    const body = `😀${"文".repeat(1997)}|\r\n\`tail\``
    const runOut = await run()
    const delivery = await deliver(runOut, { reportMarkdown: body })
    for (const [offset, limit, hint] of [[0, 1999, true], [0, 2000, false], [1999, 10, false], [1, 1, true]]) {
      const out = await invoke("tw-board", { reportId: delivery.deliveryId, offset, limit })
      const [heading, pageBody] = out.markdown.split("\n\n---\n\n")
      assert.match(heading, new RegExp(`${body.length} 个 UTF-16 字符、${Buffer.byteLength(body)} 字节`))
      assert.equal(out.report.content, body.slice(offset, offset + limit))
      assert.equal(pageBody, out.report.content)
      assert.equal(heading.includes("limit 按 UTF-16"), hint)
      assert.equal(heading.includes("已到末页"), !out.report.truncated)
      if (hint) assert.ok(heading.includes(out.report.path))
    }

    const old = await review("single")
    const latest = await review("single", { stations: ["reviewer", "reviewer", "reviewer", "reviewer"] })
    await submitSeat(old, { reportMarkdown: "旧报告" })
    for (const i of [0, 1, 2]) await submitSeat(latest, { reportMarkdown: `报告 ${i}` }, i)
    await rt.settleAttempt(scope.projectRoot, scope.taskId, latest.seats[3].attemptId, { exitedWithoutSubmit: true })
    const task = await snapshot()
    const oldRev = task.reviews[old.reviewId]
    const newRev = task.reviews[latest.reviewId]
    oldRev.reviewId = "rev-99"
    newRev.reviewId = "rev-100"
    for (const round of [oldRev, newRev]) for (const seat of round.seats) task.attempts[seat.attemptId].reviewId = round.reviewId
    oldRev.createdRevision = newRev.createdRevision
    newRev.seats[0].reportPath = "docs/含|路径.md"
    newRev.seats[1].reportPath = newRev.seats[0].reportPath
    newRev.stale = true
    task.reviews = { "rev-100": newRev, "rev-99": oldRev }
    const projection = await projectBoard(task)
    const [row] = projection.rows
    assert.equal(row.latestReportPath, task.deliveries[delivery.deliveryId].reportPath)
    assert.deepEqual(row.latestReviewReportPaths, [newRev.seats[0].reportPath, newRev.seats[2].reportPath])
    assert.equal(row.latestReviewSummary, "rev-100(partial:3/4)(过期)")
    const markdown = renderBoardMarkdown(projection)
    assert.ok(markdown.includes("docs/含\\|路径.md"))
    assert.ok(!markdown.includes("docs/含\\\\|路径.md"))
    assert.ok(!projection.rows.find((r) => r.unitId === "u1").latestReviewReportPaths.includes(oldRev.seats[0].reportPath))
    assert.deepEqual(projection.rows.find((r) => r.unitId === old.nodeId).latestReviewReportPaths, [oldRev.seats[0].reportPath])
    oldRev.createdRevision += 1
    assert.deepEqual((await projectBoard(task)).rows[0].latestReviewReportPaths, [oldRev.seats[0].reportPath])
  })
})

test("返工强制新开和显式换模/工位不会误续，之后只复用最近一轮", async () => {
  await withOwnerDispatchFixture(async ({ orch, run, deliver }) => {
    let previous = await run()
    await deliver(previous)
    for (const options of [{ fresh: true }, { modelOverride: "mock-p/other" }, { station: "architect" }]) {
      const next = await run(options)
      assert.equal(next.ok, true)
      assert.notEqual(next.sessionKey, previous.sessionKey)
      assert.equal(Object.hasOwn(next, "autoFollowup"), false)
      assert.equal(orch.launches.at(-1).followupSession, null)
      previous = next
      await deliver(next)
    }
    const reuse = await run({ station: "architect" })
    assert.equal(reuse.autoFollowup, true)
    assert.equal(reuse.sessionKey, previous.sessionKey)
  })
})

test("run 校验续派参数，显式要求续派时不静默新开", async () => {
  await withOwnerDispatchFixture(async ({ orch, run, deliver }) => {
    for (const options of [
      { fresh: "true" }, { followup: 1 },
      { fresh: true, followup: true }, { fresh: true, followupToSessionId: "dsh:original" },
    ]) {
      await assert.rejects(() => run(options), { code: "INVALID_PARAMS" })
    }
    await assert.rejects(() => run({ followup: true }), { code: "OWNER_FOLLOWUP_NOT_FOUND" })
    assert.equal(orch.launches.length, 0)
    const original = await run({ fresh: false, followup: false })
    await deliver(original, { status: "blocked" })
    const retried = await run({ followup: true })
    assert.equal(retried.sessionKey, original.sessionKey)
    assert.equal(retried.autoFollowup, true)
  })
})

test("原写者会话不健康时，显式续派拒绝而隐式返工另开", async (t) => {
  const unhealthy = {
    "未完成": (_task, session) => { session.status = "running" },
    "非受管": (_task, session) => { session.mode = "direct" },
    "会话有其他在途轮次": (task, _session, attempt) => {
      task.attempts["att-009"] = { ...attempt, attemptId: "att-009", unitId: "u-other", transportState: "unknown" }
    },
    "被撤权": (task, _session, attempt) => { task.attempts["att-009"] = { ...attempt, attemptId: "att-009", transportState: "revoked" } },
    "身份失效": (_task, _session, attempt) => { attempt.identityInvalidated = true },
    "绑定冲突": (_task, _session, attempt) => { attempt.conflictingSessionKeys = ["dsh:conflict"] },
  }
  for (const [name, mark] of Object.entries(unhealthy)) {
    await t.test(name, async () => {
      await withOwnerDispatchFixture(async ({ scope, orch, run, deliver }) => {
        const earlier = await run()
        await deliver(earlier)
        const original = await run({ fresh: true })
        await deliver(original)
        await mutateTask(scope.projectRoot, scope.taskId, (task) => {
          mark(task, task.sessions[original.sessionKey], task.attempts[original.attemptId])
          return { result: null }
        })
        await assert.rejects(() => run({ followup: true }), { code: "OWNER_FOLLOWUP_NOT_FOUND" })
        assert.equal(orch.launches.length, 2)
        const rework = await run()
        assert.equal(rework.ok, true)
        assert.notEqual(rework.sessionKey, original.sessionKey)
        assert.notEqual(rework.sessionKey, earlier.sessionKey)
        assert.equal(Object.hasOwn(rework, "autoFollowup"), false)
      })
    })
  }
})

test("tw-board 投影三分支：合并模型、折叠旧目录、显示作者与保留报告原文", async () => {
  await withOwnerDispatchFixture(async ({ scope, orch, rt, run, deliver }) => {
    orch.readRoster = async () => ({
      stations: { builder: [{ provider: "p", model: "alpha", effort: "high" }] },
      models: [
        { runner: "runner-a", provider: "p", model: "alpha" },
        { runner: "runner-b", provider: "q", model: "beta" },
        { runner: "runner-a", provider: "p", model: "gamma" },
      ],
      runners: { "runner-a": { connected: true }, "runner-b": { connected: true }, "runner-c": { connected: false } },
      warnings: ["runner-c: 不可达"],
      distinctModelCount: 1,
    })
    const global = await rt.executeTool("tw-board", {})
    assert.equal(global.ok, true)
    assert.deepEqual(global.tasks, [])
    assert.equal(global.roster.models.length, 3)
    assert.match(global.markdown, /在线 Runner：runner-a, runner-b/)
    for (const station of ["scout", "architect", "builder", "reviewer", "expert", "default"]) {
      assert.match(global.markdown, new RegExp(`^- ${station}：`, "m"))
    }
    assert.match(global.markdown, /^- runner-a：p\/alpha, p\/gamma$/m)
    assert.match(global.markdown, /station_coverage_weak/)
    assert.match(global.markdown, /runner-c: 不可达/)

    for (const name of ["old-first", "old-second"]) {
      await fsp.mkdir(path.join(scope.projectRoot, ".team-work/tasks", name))
    }
    const listed = await rt.executeTool("tw-board", { projectRoot: scope.projectRoot })
    assert.equal(listed.tasks.filter((item) => item.schema === "legacy-or-incomplete").length, 2)
    assert.match(listed.markdown, /t-owner/)
    assert.match(listed.markdown, /legacy-or-incomplete：2/)
    assert.doesNotMatch(listed.markdown, /old-first|old-second/)

    const first = await run()
    const body = "# 标题 | `代码`\r\n\r\n```txt\n<raw> & \\path\n```\n"
    const delivery = await deliver(first, { reportMarkdown: body })
    const board = await rt.executeTool("tw-board", scope)
    assert.equal(board.projection.rows[0].latestSessionKey, first.sessionKey)
    assert.ok(board.markdown.includes(first.sessionKey))
    const query = { ...scope, reportId: delivery.deliveryId }
    const full = await rt.executeTool("tw-board", query)
    assert.equal(full.report.content, body)
    assert.equal(full.taskSummary.unitCounts.reviewing, 1)
    assert.ok(full.markdown.split("\n")[0].includes(delivery.deliveryId))
    assert.match(full.markdown.split("\n")[1], /reviewing=1/)
    assert.equal(full.markdown.split("\n").slice(5).join("\n"), body)
    const page = await rt.executeTool("tw-board", { ...query, offset: 2, limit: 5 })
    assert.match(page.markdown.split("\n")[0], /偏移 2.*offset=7/)
    assert.ok(page.markdown.endsWith("\n\n" + body.slice(2, 7)))
  })
})

test("终审 finalScope 生命周期：已承接只读前置设计默认排除、显式点名兼容、D1->I2->approved->D3->I4 与先写后空交/强跑先交", async () => {
  await withReviewFixture(async ({ scope, run, deliver, review, submitSeat, snapshot, board, requests, invoke }) => {
    // 清理默认 u1 以便构建干净的只读前置设计 -> 审查节点 -> 实施包拓扑
    await invoke("tw-unit", { action: "cancel", unitId: "u1" })
    await invoke("tw-unit", { action: "add", units: [
      { id: "d0", kind: "design", title: "只读前置设计", focus: "输出方案报告" },
      { id: "rev-d0", kind: "review", title: "设计审查", focus: "审设计", dependsOn: ["d0"] },
      { id: "impl", kind: "code", title: "编码实施", focus: "按设计实施", writeScope: ["src/"], dependsOn: ["rev-d0"] },
    ] })

    // 阶段一：仅 d0 交卷，impl 仍在 waitingIds，纯设计阶段终审绝不排空
    const d0First = await run({ unitId: "d0" })
    await deliver(d0First, { reportMarkdown: "# D1 方案正文" })
    const stage1 = await review("final_expert")
    assert.deepEqual(stage1.targets.map((t) => t.unitId), ["d0"])
    await submitSeat(stage1)
    assert.equal((await board()).projection.finalExpertStatus, "approved")

    // 完成设计审查后，impl 交卷 I2（晚于 D1）
    const d0Review = await invoke("tw-dispatch", { action: "run", unitId: "rev-d0" })
    await submitSeat(d0Review.review)
    const implI2 = await run({ unitId: "impl" })
    await fsp.mkdir(path.join(scope.projectRoot, "src"), { recursive: true })
    await fsp.writeFile(path.join(scope.projectRoot, "src/app.mjs"), "export const v = 1\n")
    await deliver(implI2, { changedFiles: ["src/app.mjs"] })

    // 1. 自动终审仅覆盖 impl，排除已承接的只读前置 d0，同时继续硬拦截 d0 作者会话
    const autoFinal = await review("final_expert")
    assert.deepEqual(autoFinal.targets.map((t) => t.unitId), ["impl"])
    assert.ok(requests.at(-1).excludedSessionIds.includes(d0First.sessionKey))
    await submitSeat(autoFinal)
    assert.equal((await board()).projection.finalExpertStatus, "approved")

    // 2. 显式点名 [d0, impl] 合法放行并保持 approved；漏必审仅传 [d0] 报 FINAL_EXPERT_NOT_READY
    await assert.rejects(() => review("final_expert", { targetUnitIds: ["d0"] }), { code: "FINAL_EXPERT_NOT_READY" })
    const explicitBoth = await review("final_expert", { targetUnitIds: ["d0", "impl"], fresh: true })
    assert.deepEqual(explicitBoth.targets.map((t) => t.unitId), ["d0", "impl"])
    await submitSeat(explicitBoth)
    assert.equal((await board()).projection.finalExpertStatus, "approved")

    // 显式终审节点（dependsOn 含 d0 与 impl）同样保留显式点名的可选设计包
    await invoke("tw-unit", { action: "add", unit: {
      id: "final-explicit", kind: "review", title: "显式终审", focus: "终审全量", dependsOn: ["d0", "impl"],
    } })
    const explicitNodeRound = (await invoke("tw-dispatch", { action: "review", unitId: "final-explicit", mode: "final_expert" })).review
    assert.deepEqual(explicitNodeRound.targets.map((t) => t.unitId), ["impl", "d0"])
    await submitSeat(explicitNodeRound)
    assert.equal((await board()).projection.finalExpertStatus, "approved")

    // 3. D1 -> I2 -> approved -> D3 -> I4：设计重开交只读 D3 后必须回归焦点，I4 后退回可选
    const baseClean = await review("final_expert", { fresh: true })
    assert.deepEqual(baseClean.targets.map((t) => t.unitId), ["impl"])
    await submitSeat(baseClean)
    assert.equal((await board()).projection.finalExpertStatus, "approved")

    const d0Reopen = await run({ unitId: "d0" })
    await deliver(d0Reopen, { reportMarkdown: "# D3 修订方案" })
    assert.equal((await board()).projection.finalExpertStatus, "stale")
    const afterD3 = await review("final_expert")
    assert.deepEqual(afterD3.targets.map((t) => t.unitId), ["d0", "impl"])
    const afterD3Inputs = (await snapshot()).reviews[afterD3.reviewId].inputs
    assert.deepEqual(afterD3Inputs.baselineUnitIds, [])
    assert.deepEqual(afterD3Inputs.focusUnitIds, ["d0", "impl"])
    await submitSeat(afterD3)
    assert.equal((await board()).projection.finalExpertStatus, "stale", "上游审查未就绪时不接受全局批准")

    // D3 换版使设计审查节点 rev-d0 过期，先重审 rev-d0 放行依赖，再重派 impl 产出 I4
    const d0ReviewV2 = await invoke("tw-dispatch", { action: "run", unitId: "rev-d0" })
    await submitSeat(d0ReviewV2.review)

    const implI4 = await run({ unitId: "impl" })
    await fsp.writeFile(path.join(scope.projectRoot, "src/app.mjs"), "export const v = 2\n")
    await deliver(implI4, { changedFiles: ["src/app.mjs"] })
    const afterI4 = await review("final_expert")
    assert.deepEqual(afterI4.targets.map((t) => t.unitId), ["impl"])
    const afterI4Inputs = (await snapshot()).reviews[afterI4.reviewId].inputs
    assert.deepEqual(afterI4Inputs.focusUnitIds, ["impl"])
    await submitSeat(afterI4)
    assert.equal((await board()).projection.finalExpertStatus, "approved")
  })

  // 4. 先写后空交：历史曾写文件的设计包不因末轮空交脱离必审
  await withReviewFixture(async ({ scope, run, deliver, review, submitSeat, invoke }) => {
    await invoke("tw-unit", { action: "cancel", unitId: "u1" })
    await invoke("tw-unit", { action: "add", units: [
      { id: "d-write", kind: "design", title: "写文档设计", focus: "写设计稿", writeScope: ["docs/"] },
      { id: "impl-w", kind: "code", title: "依赖实现", focus: "按文档实现", writeScope: ["src/"], dependsOn: ["d-write"] },
    ] })
    await fsp.mkdir(path.join(scope.projectRoot, "docs"), { recursive: true })
    await fsp.writeFile(path.join(scope.projectRoot, "docs/plan.md"), "# 初稿\n")
    await deliver(await run({ unitId: "d-write" }), { changedFiles: ["docs/plan.md"] })
    // 次轮返工仅补报告、空数组交卷
    await deliver(await run({ unitId: "d-write" }), { changedFiles: [], reportMarkdown: "补充说明，无源码变更" })
    await invoke("tw-unit", { action: "finish", unitId: "d-write" })
    await fsp.mkdir(path.join(scope.projectRoot, "src"), { recursive: true })
    await fsp.writeFile(path.join(scope.projectRoot, "src/w.mjs"), "export const w = 1\n")
    await deliver(await run({ unitId: "impl-w" }), { changedFiles: ["src/w.mjs"] })

    const final = await review("final_expert")
    assert.deepEqual(final.targets.map((t) => t.unitId), ["d-write", "impl-w"])
    await submitSeat(final)
  })

  // 4b. 阻塞轮写文件后再空交（rev-004 P1）：有写授权阻塞轮无 deliveryId，仍不得判定为只读；同时核验不误杀真只读 blocked 与首轮直交空写包
  await withReviewFixture(async ({ scope, run, deliver, review, submitSeat, snapshot, invoke }) => {
    await invoke("tw-unit", { action: "cancel", unitId: "u1" })
    await invoke("tw-unit", { action: "add", units: [
      { id: "d-blk", kind: "design", title: "阻塞写文档设计", focus: "写 plan.md", writeScope: ["plan.md"] },
      { id: "impl-blk", kind: "code", title: "依赖实现", focus: "按 plan.md 实现", writeScope: ["src/"], dependsOn: ["d-blk"] },
    ] })
    await fsp.writeFile(path.join(scope.projectRoot, "plan.md"), "# 初版设计文档\n")
    const blockedRes = await deliver(await run({ unitId: "d-blk" }), {
      status: "blocked",
      summary: "已写 plan.md，待确认细节",
      changedFiles: ["plan.md"],
      reportPath: "plan.md",
    })
    assert.equal(blockedRes.deliveryId, null)

    const completedRes = await deliver(await run({ unitId: "d-blk" }), {
      status: "completed",
      summary: "确认无需改动，按原 plan.md 交付",
      changedFiles: [],
      reportPath: "plan.md",
    })
    const dBlkDelivery = (await snapshot()).deliveries[completedRes.deliveryId]
    assert.equal(dBlkDelivery.hadWriteScope, true)
    assert.deepEqual(dBlkDelivery.changedFiles, [])
    assert.deepEqual(dBlkDelivery.fileDigests, {})

    await invoke("tw-unit", { action: "finish", unitId: "d-blk" })
    await fsp.mkdir(path.join(scope.projectRoot, "src"), { recursive: true })
    await fsp.writeFile(path.join(scope.projectRoot, "src/b.mjs"), "export const b = 1\n")
    await deliver(await run({ unitId: "impl-blk" }), { changedFiles: ["src/b.mjs"] })

    const scopeAfter = finalScope(await snapshot())
    assert.deepEqual(scopeAfter.requiredIds, ["d-blk", "impl-blk"])
    assert.deepEqual(scopeAfter.optionalDesignIds, [])
    await assert.rejects(() => review("final_expert", { targetUnitIds: ["impl-blk"] }), { code: "FINAL_EXPERT_NOT_READY" })
    const final = await review("final_expert")
    assert.deepEqual(final.targets.map((t) => t.unitId), ["d-blk", "impl-blk"])
    await submitSeat(final)
  })

  // 4c. 非误杀对照：真只读设计包曾 blocked 或有写界设计包首轮直接 completed 空交付，被下游承接后仍归入可选
  await withReviewFixture(async ({ scope, run, deliver, review, submitSeat, snapshot, invoke }) => {
    await invoke("tw-unit", { action: "cancel", unitId: "u1" })
    await invoke("tw-unit", { action: "add", units: [
      { id: "d-ro-blk", kind: "design", title: "只读阻塞设计", focus: "纯报告设计" },
      { id: "d-ws-empty", kind: "design", title: "有写界空交设计", focus: "未写文件", writeScope: ["unused.md"] },
      { id: "impl-ok", kind: "code", title: "下游实现", focus: "承接设计", writeScope: ["src/"], dependsOn: ["d-ro-blk", "d-ws-empty"] },
    ] })
    await deliver(await run({ unitId: "d-ro-blk" }), { status: "blocked", summary: "待补充背景", changedFiles: [], reportMarkdown: "# 阻塞说明" })
    await deliver(await run({ unitId: "d-ro-blk" }), { status: "completed", changedFiles: [], reportMarkdown: "# 只读设计定稿" })
    await deliver(await run({ unitId: "d-ws-empty" }), { status: "completed", changedFiles: [], reportMarkdown: "# 空交付设计定稿" })
    await invoke("tw-unit", { action: "finish", unitId: "d-ro-blk" })
    await invoke("tw-unit", { action: "finish", unitId: "d-ws-empty" })
    await fsp.mkdir(path.join(scope.projectRoot, "src"), { recursive: true })
    await fsp.writeFile(path.join(scope.projectRoot, "src/ok.mjs"), "export const ok = 1\n")
    await deliver(await run({ unitId: "impl-ok" }), { changedFiles: ["src/ok.mjs"] })

    const scopeOk = finalScope(await snapshot())
    assert.deepEqual(scopeOk.requiredIds, ["impl-ok"])
    assert.deepEqual(scopeOk.optionalDesignIds, ["d-ro-blk", "d-ws-empty"])
    const final = await review("final_expert")
    assert.deepEqual(final.targets.map((t) => t.unitId), ["impl-ok"])
    await submitSeat(final)
  })

  // 5. 强制下游先交、设计后交：下游交付早于设计现版不构成承接，直至下游再交新版
  await withReviewFixture(async ({ scope, run, deliver, review, submitSeat, invoke }) => {
    await invoke("tw-unit", { action: "cancel", unitId: "u1" })
    await invoke("tw-unit", { action: "add", units: [
      { id: "d-late", kind: "design", title: "后交设计", focus: "补写设计" },
      { id: "impl-early", kind: "code", title: "先交实现", focus: "先跑实现", writeScope: ["src/"], dependsOn: ["d-late"] },
    ] })
    await fsp.mkdir(path.join(scope.projectRoot, "src"), { recursive: true })
    await fsp.writeFile(path.join(scope.projectRoot, "src/e.mjs"), "export const e = 1\n")
    await deliver(await run({ unitId: "impl-early", force: true, reason: "并行验证先交实现" }), { changedFiles: ["src/e.mjs"] })
    await deliver(await run({ unitId: "d-late" }), { reportMarkdown: "# 后补只读设计" })

    const beforeCatchup = await review("final_expert")
    assert.deepEqual(beforeCatchup.targets.map((t) => t.unitId), ["d-late", "impl-early"])
    await submitSeat(beforeCatchup)

    await fsp.writeFile(path.join(scope.projectRoot, "src/e.mjs"), "export const e = 2\n")
    await deliver(await run({ unitId: "impl-early", force: true, reason: "按设计再交新版" }), { changedFiles: ["src/e.mjs"] })
    const afterCatchup = await review("final_expert")
    assert.deepEqual(afterCatchup.targets.map((t) => t.unitId), ["impl-early"])
    await submitSeat(afterCatchup)
  })
})

test("tw-submit 成功回执在 Owner / Review 与幂等重放路径统一返回非侵入式结束提示", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-rt-submit-msg-"))
  try {
    await fsp.mkdir(path.join(ws, "src"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src/a.mjs"), "export const a = 1\n", "utf8")
    const orch = createMockOrchestrator()
    const rt = createRuntimeTools({ orchestrator: orch })
    const endHintPattern = /交卷已受理，本轮已结束；宿主会自动唤醒协调者，无需再发消息通知或重复汇报，请立即停止工具调用并结束本轮。/

    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-submit-msg",
      action: "add",
      units: [
        { id: "u-ok", kind: "code", title: "正常交付包", focus: "验证成功交卷回执", writeScope: ["src/a.mjs"] },
        { id: "u-blk", kind: "code", title: "阻塞交付包", focus: "验证阻塞交卷回执", writeScope: [] },
      ],
    })

    // 1. Owner completed 首次交卷 + 普通幂等重放 + hostSettled 幂等结算重放
    const runOk = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-submit-msg", action: "run", unitId: "u-ok" })
    const okPayload = {
      projectRoot: ws,
      taskId: "t-submit-msg",
      unitId: "u-ok",
      status: "completed",
      summary: "实现完成",
      changedFiles: ["src/a.mjs"],
    }
    const okCtx = { isMember: true, boundAttemptId: runOk.attemptId, callerSessionKey: runOk.sessionKey, hostSettled: false }
    const ownerCompleted = await rt.executeTool("tw-submit", okPayload, okCtx)
    assert.equal(ownerCompleted.ok, true)
    assert.equal(ownerCompleted.idempotent, false)
    assert.equal(ownerCompleted.role, "owner")
    assert.equal(ownerCompleted.markdown, undefined)
    assert.match(ownerCompleted.message, endHintPattern)

    const ownerReplayNoChange = await rt.executeTool("tw-submit", okPayload, okCtx)
    assert.equal(ownerReplayNoChange.ok, true)
    assert.equal(ownerReplayNoChange.idempotent, true)
    assert.equal(ownerReplayNoChange.markdown, undefined)
    assert.match(ownerReplayNoChange.message, endHintPattern)

    const ownerReplaySettled = await rt.executeTool("tw-submit", okPayload, { ...okCtx, hostSettled: true })
    assert.equal(ownerReplaySettled.ok, true)
    assert.equal(ownerReplaySettled.idempotent, true)
    assert.equal(ownerReplaySettled.settledNow, true)
    assert.equal(ownerReplaySettled.leaseCleared, true)
    assert.equal(ownerReplaySettled.markdown, undefined)
    assert.match(ownerReplaySettled.message, endHintPattern)

    // 2. Owner blocked 交卷
    const runBlk = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-submit-msg", action: "run", unitId: "u-blk" })
    const ownerBlocked = await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-submit-msg", unitId: "u-blk", status: "blocked", summary: "缺少上游前置条件" },
      { isMember: true, boundAttemptId: runBlk.attemptId, callerSessionKey: runBlk.sessionKey, hostSettled: true },
    )
    assert.equal(ownerBlocked.ok, true)
    assert.equal(ownerBlocked.status, "blocked")
    assert.equal(ownerBlocked.markdown, undefined)
    assert.match(ownerBlocked.message, endHintPattern)

    // 3. Review completed + 普通幂等重放 + hostSettled 幂等结算重放
    const rev = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-submit-msg",
      action: "review",
      mode: "single",
      stations: ["reviewer", "reviewer"],
      targetUnitIds: ["u-ok"],
    })
    const seat1 = rev.review.seats[0]
    const seat2 = rev.review.seats[1]
    const seat1Payload = {
      projectRoot: ws,
      taskId: "t-submit-msg",
      reviewId: rev.review.reviewId,
      status: "completed",
      verdict: "approved",
      summary: "核验通过",
    }
    const seat1Ctx = { isMember: true, boundAttemptId: seat1.attemptId, callerSessionKey: seat1.sessionKey, hostSettled: false }

    // 首交漏传 verdict 报错，绝不返回结束提示
    await assert.rejects(
      () => rt.executeTool("tw-submit", { ...seat1Payload, verdict: undefined }, seat1Ctx),
      (err) => err.code === "INVALID_PARAMS" && !endHintPattern.test(err.message),
    )

    const reviewCompleted = await rt.executeTool("tw-submit", seat1Payload, seat1Ctx)
    assert.equal(reviewCompleted.ok, true)
    assert.equal(reviewCompleted.idempotent, false)
    assert.equal(reviewCompleted.verdict, "approved")
    assert.equal(reviewCompleted.markdown, undefined)
    assert.match(reviewCompleted.message, endHintPattern)

    const reviewReplayNoChange = await rt.executeTool("tw-submit", seat1Payload, seat1Ctx)
    assert.equal(reviewReplayNoChange.ok, true)
    assert.equal(reviewReplayNoChange.idempotent, true)
    assert.equal(reviewReplayNoChange.verdict, "approved")
    assert.match(reviewReplayNoChange.message, endHintPattern)

    const reviewReplaySettled = await rt.executeTool("tw-submit", seat1Payload, { ...seat1Ctx, hostSettled: true })
    assert.equal(reviewReplaySettled.ok, true)
    assert.equal(reviewReplaySettled.idempotent, true)
    assert.equal(reviewReplaySettled.settledNow, true)
    assert.equal(reviewReplaySettled.verdict, "approved")
    assert.match(reviewReplaySettled.message, endHintPattern)

    // 4. Review blocked 交卷
    const reviewBlocked = await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-submit-msg", reviewId: rev.review.reviewId, status: "blocked", summary: "核验环境缺失" },
      { isMember: true, boundAttemptId: seat2.attemptId, callerSessionKey: seat2.sessionKey, hostSettled: true },
    )
    assert.equal(reviewBlocked.ok, true)
    assert.equal(reviewBlocked.seatStatus, "failed")
    assert.equal(reviewBlocked.verdict, null)
    assert.equal(reviewBlocked.markdown, undefined)
    assert.match(reviewBlocked.message, endHintPattern)
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})
