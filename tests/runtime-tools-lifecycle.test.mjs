import assert from "node:assert/strict"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"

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
      mode: "cross",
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

    // 开启审查提交 P0 -> 告警降噪为 warning 且提示驳回后 tw-unit(finish)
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
    assert.match(reworkAlert.message, /mode="expert"/)
    assert.match(reworkAlert.message, /charter\.md/)

    const critWarning = bOpen.projection.alerts.find((a) => a.code === "open_critical_findings")
    assert.equal(critWarning.severity, "warning")
    assert.equal(critWarning.riskAccepted, false)
    assert.match(critWarning.message, /tw-unit\(finish\)/)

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

    // Lead 结案后 riskAccepted 的 open_critical_findings 降为 info 且 taskSummary.completed = true
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-sum", action: "finish", unitId: "u1" })
    const bDone = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "t-sum" })
    const critInfo = bDone.projection.alerts.find((a) => a.code === "open_critical_findings")
    assert.equal(critInfo.severity, "info")
    assert.equal(critInfo.riskAccepted, true)

    const rptAfterFinish = await rt.executeTool("tw-board", {
      projectRoot: ws,
      taskId: "t-sum",
      reportId: `rpt-${rev.review.seats[0].attemptId}`,
    })
    assert.equal(rptAfterFinish.taskSummary.completed, true)
    assert.equal(rptAfterFinish.taskSummary.unitCounts.done, 1)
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
      mode: "cross",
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
