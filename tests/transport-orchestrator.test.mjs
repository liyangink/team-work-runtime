import assert from "node:assert/strict"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { createRuntimeTools } from "../runtime/tools.mjs"
import { readTask } from "../runtime/store.mjs"
import { buildScoutSubagentHint, createOrchestrator, parseModelSpecifier } from "../transport/orchestrator.mjs"

function makeStubRunner({
  id,
  platform,
  stations = {},
  models = [],
  readError = null,
  onLaunch = null,
  onInspect = null,
  onCancel = null,
} = {}) {
  let seq = 0
  return {
    id,
    platform,
    async readStations(ctx) {
      if (readError) throw readError
      return { runner: id, platform, connected: true, profile: "test", stations, models }
    },
    async launch(req) {
      if (onLaunch) return onLaunch(req)
      const hostId = `${id}-${++seq}`
      const sessionKey = `${platform}:${hostId}`
      const session = { sessionKey, runner: id, platform, hostSessionId: hostId }
      await req.onBound?.(session)
      return { outcome: "accepted", sessionKey, session, model: req.model }
    },
    async inspect(ref) {
      if (onInspect) return onInspect(ref)
      return { state: "running" }
    },
    async cancel(ref) {
      if (onCancel) return onCancel(ref)
      return { state: "stopped", hostStopRequired: false }
    },
    close() {},
  }
}

test("重启接管：已有会话轮询不被覆盖，结算在途及唤醒后拒绝重复接管", async () => {
  const probes = []
  const wakes = []
  let settlements = 0
  let enterSettlement, releaseSettlement
  const entered = new Promise((resolve) => { enterSettlement = resolve })
  const release = new Promise((resolve) => { releaseSettlement = resolve })
  const orchestrator = createOrchestrator({
    runners: [makeStubRunner({ id: "agy-conv", platform: "agy", onInspect(ref) {
      probes.push(ref.sessionKey)
      return { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 0, assistantCount: 0 }
    } })],
    onWakeLead: (event) => wakes.push(event),
  })
  orchestrator.attachRuntime({ async settleAttempt() {
    settlements += 1
    enterSettlement()
    return release
  } })
  const original = { projectRoot: os.tmpdir(), taskId: "restart-task", attemptId: "att-001", sessionKey: "agy:member", role: "owner", unitId: "u1" }
  try {
    orchestrator.reattachManagedAttempt?.(original)
    orchestrator.reattachManagedAttempt?.(original)
    orchestrator.reattachManagedAttempt?.({ ...original, attemptId: "att-002" })
    const tick = orchestrator.tickPollers()
    await Promise.race([tick, entered])
    assert.deepEqual(probes, [original.sessionKey])
    assert.equal(settlements, 1)
    assert.deepEqual(wakes, [])
    orchestrator.reattachManagedAttempt(original)
    releaseSettlement({ settled: true, submitted: true })
    await tick
    orchestrator.reattachManagedAttempt(original)
    await orchestrator.tickPollers()
    assert.deepEqual(probes, [original.sessionKey])
    assert.deepEqual(wakes.map(({ event, attemptId }) => [event, attemptId]), [["twr-attempt-settled", original.attemptId]])
    assert.equal(Object.hasOwn(wakes[0], "reportPath"), false)
    orchestrator.close()
    assert.equal(orchestrator.reattachManagedAttempt({ ...original, attemptId: "att-003" }), false)
  } finally {
    releaseSettlement({ settled: true, submitted: true })
    orchestrator.close()
    await orchestrator.drain()
  }
})

test("orchestrator：花名册合并与离线降级、CORRUPT 硬报错、MODEL_UNRESOLVED 与多席异构选模", async () => {
  const dshOfflineErr = Object.assign(new Error("DSH 未启动"), { code: "DSH_OFFLINE" })
  const dshOffline = makeStubRunner({ id: "dsh-acp", platform: "dsh", readError: dshOfflineErr })
  const agyOnline = makeStubRunner({
    id: "agy-conv",
    platform: "agy",
    stations: {
      default: [{ provider: "agy", model: "gemini-2.5-flash", family: "gemini" }],
      reviewer: [
        { provider: "agy", model: "gemini-2.5-pro", family: "gemini" },
        { provider: "agy", model: "claude-sonnet-4", family: "claude" },
      ],
    },
    models: [{ provider: "agy", model: "gemini-2.5-pro", family: "gemini" }],
  })

  const orchOffline = createOrchestrator({ runners: [dshOffline, agyOnline] })
  const partialRoster = await orchOffline.readRoster()
  assert.equal(partialRoster.warnings.length, 1)
  assert.equal(partialRoster.hasExplicitReviewer, true)
  assert.equal(partialRoster.hasExplicitExpert, false)
  assert.equal(partialRoster.distinctModelCount, 2)

  // 配置损坏必须硬抛错绝不降级
  const corruptErr = Object.assign(new Error("stations 损坏"), { code: "DSH_CONFIG_CORRUPT" })
  const orchCorrupt = createOrchestrator({
    runners: [makeStubRunner({ id: "dsh-acp", platform: "dsh", readError: corruptErr }), agyOnline],
  })
  await assert.rejects(() => orchCorrupt.readRoster(), (e) => e.code === "DSH_CONFIG_CORRUPT")

  // 未配置 reviewer / expert 且不回落 default -> MODEL_UNRESOLVED；default 仅对 scout/architect/builder 回落
  await assert.rejects(
    () =>
      orchOffline.launchReviewSeats({
        projectRoot: "/tmp/p",
        taskId: "t1",
        reviewId: "rev-1",
        mode: "expert",
        seats: [{ seatId: "seat-1", attemptId: "att-1" }],
        targetUnits: [],
        targets: [],
        onBound: async () => {},
      }),
    (e) => e.code === "MODEL_UNRESOLVED",
  )

  // 多席审查选模：避开作者家族/模型，优先铺开不同 family
  const launchedModels = []
  const dshRich = makeStubRunner({
    id: "dsh-local",
    platform: "dsh",
    stations: {
      builder: [{ provider: "provider-a", model: "gpt-5-codex", family: "gpt" }],
      reviewer: [
        { provider: "provider-a", model: "gpt-5-codex", family: "gpt" },
        { provider: "provider-b", model: "claude-opus-4", family: "claude" },
      ],
    },
  })
  const agyRich = makeStubRunner({
    id: "agy-conv",
    platform: "agy",
    stations: {
      reviewer: [{ provider: "agy", model: "gemini-2.5-pro", family: "gemini" }],
    },
  })
  const orchMulti = createOrchestrator({
    runners: [
      { ...dshRich, async launch(req) { launchedModels.push(req.model); return dshRich.launch(req) } },
      { ...agyRich, async launch(req) { launchedModels.push(req.model); return agyRich.launch(req) } },
    ],
  })
  const seatsRes = await orchMulti.launchReviewSeats({
    projectRoot: "/tmp/p",
    taskId: "t1",
    reviewId: "rev-1",
    mode: "single",
    seats: [{ seatId: "seat-1", attemptId: "att-1" }, { seatId: "seat-2", attemptId: "att-2" }],
    targetUnits: [{ id: "u1", title: "u1", authorModels: ["provider-a/gpt-5-codex"] }],
    targets: [{ unitId: "u1", deliveryId: "del-1" }],
    onBound: async () => {},
  })
  assert.equal(seatsRes.length, 2)
  assert.deepEqual(
    launchedModels.map((m) => m.family).sort(),
    ["claude", "gemini"],
    "多席审查应避开作者 gpt-5-codex 并覆盖不同模型家族",
  )
})

test("single 选模按全部作者家族分档，同档先铺开模型键，缺席只轮转非作者模型", async () => {
  const sameFamily = { provider: "p", model: "mapped-review", family: "custom", effort: "high" }
  const nestedFamily = { provider: "p", model: "kit-review", family: "kit" }
  const alien = { provider: "p", model: "foreign-v1", family: "foreign", effort: "low" }
  const alienHigh = { ...alien, effort: "high" }
  const alienOther = { ...alien, model: "foreign-v2" }
  const author = { provider: "p", model: "owner-v1", family: "custom" }
  const runner = makeStubRunner({ id: "dsh-local", platform: "dsh", stations: {
    reviewer: [{ ...author, effort: "low" }, sameFamily, nestedFamily, alien, alienHigh, alienOther],
    architect: [author],
  }, models: [{ provider: "p", model: "catalog-owner", family: "foreign" }] })
  const orch = createOrchestrator({ runners: [runner], watchdogIntervalMs: 0 })
  const targets = [{ id: "u1", authorModels: ["p/owner-v1"] }, { id: "u2", authorModels: ["q/kit/submodel"] }]
  const launch = async (id, targetUnits, count) => {
    const seats = await orch.launchReviewSeats({
      projectRoot: os.tmpdir(), taskId: "t-ranked", reviewId: id, mode: "single", targetUnits,
      seats: Array.from({ length: count }, (_, idx) => ({ seatId: `seat-${idx}`, attemptId: `${id}-${idx}` })),
      onBound: async () => {},
    })
    assert.ok(seats.every((seat) => seat.outcome === "accepted"))
    return seats.map((seat) => seat.model)
  }
  try {
    assert.deepEqual(await launch("foreign", targets, 6), [alien, alienOther, alienHigh, sameFamily, nestedFamily, sameFamily])
    assert.deepEqual(await launch("same-family", [...targets, { id: "u3", authorModels: ["p/catalog-owner"] }], 1), [sameFamily])
  } finally {
    orch.close()
    await orch.drain()
  }
})

test("显式 models 与 modelOverride 保留 effort，复审续派拒绝与原档位不一致", async () => {
  const requests = new Map()
  const preset = { provider: "p", model: "review", effort: "high" }
  const runner = makeStubRunner({ id: "dsh-local", platform: "dsh", stations: { reviewer: [preset], builder: [preset] } })
  const orch = createOrchestrator({
    runners: [{ ...runner, launch(req) { requests.set(req.attemptId, req); return runner.launch(req) } }],
    watchdogIntervalMs: 0,
  })
  const common = { projectRoot: os.tmpdir(), taskId: "t-effort", onBound: async () => {} }
  try {
    const unit = { id: "u1", kind: "code", title: "测试包", writeScope: [] }
    for (const [idx, modelOverride] of ["p/review", { provider: "p", model: "review", effort: "low" }].entries()) {
      const result = await orch.launchOwner({ ...common, attemptId: `owner-${idx}`, unit, modelOverride })
      assert.equal(result.outcome, "accepted")
    }
    const review = {
      ...common, mode: "single", reviewId: "rev-1", targetUnits: [{ ...unit, authorModels: ["p/review"] }],
      seats: [{ seatId: "seat-1", attemptId: "review-1" }, { seatId: "seat-2", attemptId: "review-2" }],
    }
    const seats = await orch.launchReviewSeats({ ...review, models: [{ provider: "p", model: "review" }, "p/review@low"] })
    assert.deepEqual(seats.map((seat) => seat.outcome), ["accepted", "accepted"])
    const actual = ["owner-0", "owner-1", "review-1", "review-2"].map((id) => {
      const { model } = requests.get(id)
      return [model.model, model.effort, Object.hasOwn(model, "effort")]
    })
    assert.deepEqual(actual, [
      ["review", undefined, false], ["review", "low", true], ["review", undefined, false], ["review", "low", true],
    ])
    await assert.rejects(() => orch.launchReviewSeats({
      ...review, reviewId: "rev-2", models: ["p/review"],
      seats: [{ seatId: "seat-1", attemptId: "review-followup", followupSession: seats[1].session }],
    }), { code: "FOLLOWUP_MODEL_MISMATCH", confirmedNotStarted: true })
    assert.equal(requests.size, 4)
  } finally {
    orch.close()
    await orch.drain()
  }
})

test("端到端闭环（orchestrator + 真实 runtime/tools）：运行->提交->onSettled释锁->联审->结案，及 AGY 超时/未交退出保护", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-v4-orch-e2e-"))
  const wakes = []
  let nextAgyOutcome = "accepted"
  let agyObs = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 0, assistantCount: 0 }
  let dshOnSettledHook = null
  let dshHostStopped = false
  const dshLaunches = []
  let expertConfigured = true

  const dshRunner = {
    id: "dsh-acp",
    platform: "dsh",
    async readStations() {
      return {
        runner: "dsh-acp",
        platform: "dsh",
        connected: true,
        profile: "test",
        stations: {
          builder: [{ provider: "provider-a", model: "gpt-5-codex", family: "gpt" }],
          reviewer: [{ provider: "provider-a", model: "gpt-5-review", family: "gpt" }],
          ...(expertConfigured ? { expert: [{ provider: "provider-b", model: "expert-test", effort: "high" }] } : {}),
        },
        models: [{ provider: "provider-a", model: "gpt-5-codex" }],
      }
    },
    async launch(req) {
      dshOnSettledHook = req.onSettled
      dshLaunches.push(req)
      const hostSessionId = req.sessionRef?.hostSessionId ?? `dsh-h-${req.attemptId}`
      const sessionKey = `dsh:${hostSessionId}`
      const session = { sessionKey, runner: "dsh-acp", platform: "dsh", hostSessionId }
      await req.onBound(session)
      return { outcome: "accepted", sessionKey, session, model: req.model }
    },
    async inspect() {
      return { state: dshHostStopped ? "stopped" : "running" }
    },
    async cancel() {
      dshHostStopped = true
      return { state: "stopped", hostStopRequired: false }
    },
    close() {},
  }

  const agyRunner = {
    id: "agy-conv",
    platform: "agy",
    async readStations() {
      return {
        runner: "agy-conv",
        platform: "agy",
        connected: true,
        profile: "agy-local",
        stations: {
          scout: [{ provider: "agy", model: "gemini-2.5-flash", family: "gemini" }],
          reviewer: [{ provider: "agy", model: "claude-sonnet-4", family: "claude" }],
        },
        models: [{ provider: "agy", model: "gemini-2.5-flash" }],
      }
    },
    async launch(req) {
      if (nextAgyOutcome === "create_unknown") {
        return { outcome: "unknown", error: "AGY_CREATE_UNKNOWN" }
      }
      const hostSessionId = `agy-h-${req.attemptId}`
      const sessionKey = `agy:${hostSessionId}`
      const session = { sessionKey, runner: "agy-conv", platform: "agy", hostSessionId }
      await req.onBound(session)
      return { outcome: "accepted", sessionKey, session, model: req.model }
    },
    async inspect() {
      return agyObs
    },
    async cancel() {
      return { state: "unsupported", hostStopRequired: true }
    },
    close() {},
  }

  const orchestrator = createOrchestrator({
    runners: [dshRunner, agyRunner],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    watchdogIntervalMs: 0,
    onWakeLead: (ev) => wakes.push(ev),
  })
  const runtimeTools = createRuntimeTools({ orchestrator })
  orchestrator.attachRuntime(runtimeTools)

  try {
    // 1. 建编码包并通过 DSH 跑通 run -> tw-submit -> onSettled 释锁
    await runtimeTools.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "e2e-task",
      action: "add",
      unit: { id: "impl-1", kind: "code", title: "核心实现", writeScope: ["src/core.mjs"] },
    })
    await fsp.mkdir(path.join(ws, "src"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src/core.mjs"), "export const v = 1\n", "utf8")

    const runRes = await runtimeTools.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "e2e-task",
      action: "run",
      unitId: "impl-1",
    })
    assert.equal(runRes.outcome, "accepted")

    await runtimeTools.executeTool(
      "tw-submit",
      {
        projectRoot: ws,
        taskId: "e2e-task",
        unitId: "impl-1",
        status: "completed",
        summary: "核心实现完毕",
        changedFiles: ["src/core.mjs"],
        reportMarkdown: "# 完成说明\n已实现。\n",
      },
      { isMember: true, boundAttemptId: runRes.attemptId, callerSessionKey: runRes.sessionKey },
    )
    // 此时尚未 onSettled，租约仍 active
    let tSnap = (await readTask(ws, "e2e-task")).task
    assert.equal(tSnap.writeLeases["impl-1"].state, "active")

    // 宿主结束回合（明确 confirmedStopped: true）触发 onSettled -> 自动调用 runtimeTools.settleAttempt 并释锁 + 唤醒 Lead
    await dshOnSettledHook({ confirmedStopped: true, stopReason: "end_turn", lastText: "已交卷" })
    tSnap = (await readTask(ws, "e2e-task")).task
    assert.equal(tSnap.writeLeases["impl-1"], undefined)
    const stoppedWakes = wakes.filter((w) => w.event === "twr-attempt-settled" && w.attemptId === runRes.attemptId)
    assert.equal(stoppedWakes.length, 1)
    const reportPath = tSnap.deliveries[tSnap.units["impl-1"].latestDeliveryId].reportPath
    assert.ok(reportPath)
    assert.equal(stoppedWakes[0].reportPath, reportPath)
    assert.equal(stoppedWakes[0].settlement.reportPath, reportPath)

    // 2. 常规审查显式双席 -> 双席通过 -> finish 结案
    const revRes = await runtimeTools.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "e2e-task",
      action: "review",
      mode: "single",
      stations: ["reviewer", "reviewer"],
      targetUnitIds: ["impl-1"],
    })
    assert.equal(revRes.review.seats.length, 2)
    for (const seat of revRes.review.seats) {
      await runtimeTools.executeTool(
        "tw-submit",
        {
          projectRoot: ws,
          taskId: "e2e-task",
          reviewId: revRes.review.reviewId,
          status: "completed",
          verdict: "approved",
          affectedUnitIds: [],
          severityCounts: { p0: 0, p1: 0, p2: 0 },
          summary: `${seat.seatId} 通过`,
        },
        { isMember: true, boundAttemptId: seat.attemptId, callerSessionKey: seat.sessionKey },
      )
    }
    const reviewRequest = { projectRoot: ws, taskId: "e2e-task", action: "review" }
    const localExpert = await runtimeTools.executeTool("tw-dispatch", { ...reviewRequest, mode: "expert", targetUnitIds: ["impl-1"] })
    const localSeat = localExpert.review.seats[0]
    await runtimeTools.executeTool("tw-submit", {
      projectRoot: ws, taskId: "e2e-task", reviewId: localExpert.review.reviewId,
      status: "completed", verdict: "approved", summary: "局部裁决通过", reportMarkdown: "仅外置的专家报告正文",
    }, { isMember: true, boundAttemptId: localSeat.attemptId, callerSessionKey: localSeat.sessionKey })
    await dshOnSettledHook({ confirmedStopped: true })
    const finRes = await runtimeTools.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "e2e-task",
      action: "finish",
      unitId: "impl-1",
    })
    assert.equal(finRes.status, "done")

    const expertRules = path.join(ws, ".team-work", "rules", "roles")
    await fsp.mkdir(expertRules, { recursive: true })
    await fsp.writeFile(path.join(expertRules, "expert.md"), "## 规范\n专家工位标记\n")
    await fsp.writeFile(path.join(expertRules, "reviewer.md"), "## 规范\n常规审查工位标记\n")
    await fsp.writeFile(path.join(ws, ".team-work", "tasks", "e2e-task", "charter.md"), "# 测试宪章\n")
    const cold = await runtimeTools.executeTool("tw-dispatch", { ...reviewRequest, mode: "final_expert", fresh: true })
    const coldSeat = cold.review.seats[0]
    const coldLaunch = dshLaunches.at(-1)
    assert.equal(coldLaunch.mode, "new")
    assert.notEqual(coldSeat.sessionKey, localSeat.sessionKey)
    assert.equal(coldSeat.modelLabel, "provider-b/expert-test@high")
    assert.match(coldLaunch.prompt, /最终全局专家终审.*端到端.*跨包接口/)
    assert.match(coldLaunch.prompt, /专家工位标记/)
    assert.match(coldLaunch.prompt, /专家工作流破局与出口契约.*\n.*第 1\/2 轮[\s\S]*唯一推荐修法[\s\S]*accept_risk[\s\S]*pause/)
    assert.match(coldLaunch.prompt, /e2e-task\/charter\.md/)
    assert.match(coldLaunch.prompt, /unitId=impl-1 \(deliveryId=del-/)
    assert.match(coldLaunch.prompt, /近期历史审查报告路径索引[\s\S]*reportPath=/)
    assert.doesNotMatch(coldLaunch.prompt, /常规审查工位标记|仅外置的专家报告正文/)
    const snap = (await readTask(ws, "e2e-task")).task
    assert.equal(snap.attempts[coldSeat.attemptId].role, "expert")
    assert.equal(snap.sessions[coldSeat.sessionKey].station, "expert")
    assert.ok(coldLaunch.prompt.includes(snap.reviews[localExpert.review.reviewId].seats[0].reportPath))

    const continued = await runtimeTools.executeTool("tw-dispatch", {
      ...reviewRequest, mode: "final_expert", followupReviewId: localExpert.review.reviewId,
    })
    assert.equal(continued.review.seats[0].sessionKey, localSeat.sessionKey)
    assert.equal(dshLaunches.at(-1).mode, "followup")
    assert.match(dshLaunches.at(-1).prompt, /最终全局专家终审/)
    assert.doesNotMatch(dshLaunches.at(-1).prompt, /近期历史审查报告路径索引/)

    // 3. AGY 创建超时 AGY_CREATE_UNKNOWN -> 自动 blocked + retired_unsafe，防盲重投
    nextAgyOutcome = "create_unknown"
    await runtimeTools.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "e2e-task",
      action: "add",
      unit: { id: "agy-unk-u", kind: "code", title: "AGY写包", station: "scout", writeScope: ["src/unk.mjs"] },
    })
    const unkRun = await runtimeTools.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "e2e-task",
      action: "run",
      unitId: "agy-unk-u",
    })
    assert.equal(unkRun.outcome, "unknown")
    tSnap = (await readTask(ws, "e2e-task")).task
    assert.equal(tSnap.units["agy-unk-u"].status, "blocked")
    assert.equal(tSnap.writeLeases["agy-unk-u"].state, "retired_unsafe")

    // 4. AGY 会话跑完退出却未调 tw-submit -> 轮询 tickPollers 触发 NO_SUBMISSION 与 retired_unsafe
    nextAgyOutcome = "accepted"
    agyObs = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 1, assistantCount: 0 }
    await runtimeTools.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "e2e-task",
      action: "add",
      unit: { id: "agy-nosub-u", kind: "code", title: "AGY未交", station: "scout", writeScope: ["src/nosub.mjs"] },
    })
    const nosubRun = await runtimeTools.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "e2e-task",
      action: "run",
      unitId: "agy-nosub-u",
    })
    assert.equal(nosubRun.outcome, "accepted")
    await orchestrator.tickPollers() // 采样 sawRunning = true
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 3, assistantCount: 1, lastReply: "忘了提交" }
    await orchestrator.tickPollers() // 完成停机未交 -> 自动 settleAttempt(exitedWithoutSubmit: true)

    tSnap = (await readTask(ws, "e2e-task")).task
    assert.equal(tSnap.units["agy-nosub-u"].status, "blocked")
    assert.equal(tSnap.attempts[nosubRun.attemptId].failureCode, "NO_SUBMISSION")
    assert.equal(tSnap.writeLeases["agy-nosub-u"].state, "retired_unsafe")
    const unsubmittedWakes = wakes.filter((w) => w.event === "twr-attempt-settled" && w.attemptId === nosubRun.attemptId)
    assert.equal(unsubmittedWakes.length, 1)
    assert.equal(Object.hasOwn(unsubmittedWakes[0], "reportPath"), false)

    // 5. 恢复缺专家工位的配置，验证覆盖告警及自由探索与受管会话隔离
    expertConfigured = false
    const modelCatalog = await orchestrator.listAgentModels()
    assert.equal(modelCatalog.ok, true)
    assert.equal(modelCatalog.coverageWarning?.code, "station_coverage_weak")

    // 严禁 agent-dispatch(followup/cancel) 介入 mode="managed" 会话
    await assert.rejects(
      () => orchestrator.followupDirectSession({ sessionKey: nosubRun.sessionKey, prompt: "偷写文件" }),
      (e) => e.code === "MANAGED_SESSION_FORBIDDEN",
    )
    await assert.rejects(
      () => orchestrator.queryDirectStatus({ sessionKey: nosubRun.sessionKey, action: "cancel" }),
      (e) => e.code === "MANAGED_SESSION_FORBIDDEN",
    )

    // 合法 mode="direct" 批次拉起、续派、查状态与结束唤醒
    const directBatch = await orchestrator.spawnDirectBatch({
      projectRoot: ws,
      leadConversationId: "lead-main",
      members: [{ station: "station:scout", prompt: "只读调研文件结构" }],
    })
    assert.equal(directBatch.mode, "direct")
    assert.equal(directBatch.members.length, 1)
    const directKey = directBatch.members[0].sessionKey
    const fuDirect = await orchestrator.followupDirectSession({ sessionKey: directKey, prompt: "补充调研测试" })
    assert.equal(fuDirect.ok, true)
    const stDirect = await orchestrator.queryDirectStatus({ batchId: directBatch.batchId, action: "status" })
    assert.equal(stDirect.members[0].sessionKey, directKey)
  } finally {
    orchestrator.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("加固回归：断连绝不误释租约、Fail-Closed 隔离、离线不混入与 MODEL_UNRESOLVED 零险锁", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-v4-orch-hard-"))
  const wakes = []
  let dshOnSettled = null
  let dshInspectedState = "running"

  const dshStub = {
    id: "dsh-acp",
    platform: "dsh",
    async readStations() {
      return {
        runner: "dsh-acp",
        platform: "dsh",
        connected: true,
        profile: "test",
        stations: { builder: [{ provider: "provider-a", model: "gpt-5", family: "gpt" }] },
        models: [{ provider: "provider-a", model: "gpt-5" }],
      }
    },
    async launch(req) {
      dshOnSettled = req.onSettled
      const sid = `s-${req.attemptId}`
      const sessionKey = `dsh:${sid}`
      const session = { sessionKey, runner: "dsh-acp", platform: "dsh", hostSessionId: sid }
      await req.onBound(session)
      return { outcome: "accepted", sessionKey, session, model: req.model }
    },
    async inspect() { return { state: dshInspectedState } },
    async cancel() { return { state: "unknown", hostStopRequired: true } },
    close() {},
  }
  const agyOfflineStub = {
    id: "agy-conv",
    platform: "agy",
    async readStations() {
      return {
        runner: "agy-conv",
        platform: "agy",
        connected: false,
        profile: "agy-local",
        stations: { expert: [{ provider: "agy", model: "offline-should-not-leak" }] },
        models: [],
        warning: "Sidecar offline",
      }
    },
    async launch() { return { outcome: "rejected", confirmedNotStarted: true, error: "offline" } },
    async inspect() { return { state: "unknown" } },
    async cancel() { return { state: "unsupported", hostStopRequired: true } },
  }

  const orch = createOrchestrator({ runners: [dshStub, agyOfflineStub], onWakeLead: (e) => wakes.push(e) })
  const rt = createRuntimeTools({ orchestrator: orch })
  orch.attachRuntime(rt)

  try {
    // 1. 离线 AGY 绝不可把本地配置混入在线目录或花名册
    const roster = await orch.readRoster()
    assert.equal(roster.hasExplicitExpert, false)
    assert.equal(roster.models.some((m) => m.model === "offline-should-not-leak"), false)
    assert.ok(roster.warnings.some((w) => w.includes("Sidecar offline")))

    // 2. MODEL_UNRESOLVED（启动前选模失败）绝不误判为 unknown + retired_unsafe
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "hard-t",
      action: "add",
      unit: { id: "u-no-model", kind: "code", title: "无模型", station: "architect", writeScope: ["src/a.mjs"] },
    })
    const noModelRes = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "hard-t", action: "run", unitId: "u-no-model" })
    assert.equal(noModelRes.ok, false)
    assert.equal(noModelRes.outcome, "rejected")
    assert.ok(String(noModelRes.error ?? "").includes("未配置可用模型"))
    let snap = (await readTask(ws, "hard-t")).task
    assert.equal(snap.writeLeases["u-no-model"], undefined)
    assert.equal(snap.units["u-no-model"].status, "pending")

    // 3. P0-01：交卷后 ACP 传输断开（confirmedStopped: false）-> 绝不触发 settleAttempt 释锁
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "hard-t",
      action: "add",
      unit: { id: "u-eof", kind: "code", title: "断连保护", writeScope: ["src/eof.mjs"] },
    })
    await fsp.mkdir(path.join(ws, "src"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src/eof.mjs"), "export const eof = 1\n", "utf8")
    const runEof = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "hard-t", action: "run", unitId: "u-eof" })
    await rt.executeTool(
      "tw-submit",
      {
        projectRoot: ws,
        taskId: "hard-t",
        unitId: "u-eof",
        status: "completed",
        summary: "已交卷但马上断线",
        changedFiles: ["src/eof.mjs"],
      },
      { isMember: true, boundAttemptId: runEof.attemptId, callerSessionKey: runEof.sessionKey },
    )
    // 模拟断连时 inspect 仍未停（unknown），此时 onSettled 带 confirmedStopped: false
    dshInspectedState = "unknown"
    await dshOnSettled({ confirmedStopped: false, transportLost: true, stopReason: "error", error: "EOF" })
    snap = (await readTask(ws, "hard-t")).task
    assert.equal(snap.writeLeases["u-eof"].state, "retired_unsafe", "断连未证实停写不可释锁，必须转 retired_unsafe 保护")
    assert.ok(wakes.some((w) => w.event === "twr-attempt-unobserved" && w.attemptId === runEof.attemptId))

    // 4. P0-03：大小写变体 & 未知会话（冷启）均不可绕过自由探索拦截
    const upperManaged = runEof.sessionKey.replace(/^dsh:/, "DSH:")
    await assert.rejects(
      () => orch.followupDirectSession({ sessionKey: upperManaged, prompt: "绕过隔离" }),
      (e) => e.code === "MANAGED_SESSION_FORBIDDEN",
    )
    await assert.rejects(
      () => orch.queryDirectStatus({ sessionKey: upperManaged, action: "cancel" }),
      (e) => e.code === "MANAGED_SESSION_FORBIDDEN",
    )
    await assert.rejects(
      () => orch.followupDirectSession({ sessionKey: "dsh:unknown-cold-id", prompt: "未知键" }),
      (e) => e.code === "SESSION_NOT_DIRECT",
    )
    await assert.rejects(
      () => orch.queryDirectStatus({ sessionKey: "dsh:unknown-cold-id", action: "cancel" }),
      (e) => e.code === "SESSION_NOT_DIRECT",
    )
  } finally {
    orch.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("跨包闭环：leadContext 透传至 AgyConvRunner、正确 Prompt 契约、managed 正式续派与 DshLocal 轮询收敛", async () => {
  const { EventEmitter } = await import("node:events")
  const { createSidecarRpcClient } = await import("../transport/runners/sidecar-client.mjs")
  const { AgyConvRunner } = await import("../transport/runners/agy-conv.mjs")
  const { DshLocalRunner } = await import("../transport/runners/dsh-local.mjs")

  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-v4-real-wire-"))
  await fsp.mkdir(path.join(ws, "docs"), { recursive: true })
  await fsp.writeFile(path.join(ws, "docs/design.md"), "# Design\n", "utf8")
  await fsp.mkdir(path.join(ws, "src"), { recursive: true })
  await fsp.writeFile(path.join(ws, "src/w.mjs"), "export const w = 1\n", "utf8")

  const capturedPrompts = []
  let createLeadId = null
  let agyStatus = { exists: true, runState: "RUN_STATE_RUNNING", stepCount: 1, assistantCount: 0 }
  const sidecarClient = createSidecarRpcClient({
    socketPath: "/tmp/real-wire.sock",
    connectFn: async () => {
      const sock = new EventEmitter()
      sock.destroyed = false
      sock.destroy = () => { sock.destroyed = true }
      sock.write = (line) => {
        const msg = JSON.parse(line.trim())
        if (msg.method === "agy/list_models") {
          sock.emit("data", JSON.stringify({ reqId: msg.reqId, ok: true, result: { models: ["gemini-2.5-pro"] } }) + "\n")
        } else if (msg.method === "agy/create_session") {
          createLeadId = msg.params.leadConversationId
          if (typeof msg.params?.prompt === "string") capturedPrompts.push(msg.params.prompt)
          sock.emit("data", JSON.stringify({ reqId: msg.reqId, ok: true, result: { sessionId: `agy-real-${capturedPrompts.length + 1}` } }) + "\n")
        } else if (msg.method === "agy/send_turn") {
          capturedPrompts.push(msg.params.prompt)
          sock.emit("data", JSON.stringify({ reqId: msg.reqId, ok: true, result: { sessionId: msg.params.sessionId } }) + "\n")
        } else if (msg.method === "agy/session_status") {
          sock.emit("data", JSON.stringify({ reqId: msg.reqId, ok: true, result: agyStatus }) + "\n")
        }
        return true
      }
      return sock
    },
  })

  const agyRunner = new AgyConvRunner({
    sidecarClient,
    readStationsFileFn: async () => ({
      stations: {
        architect: [{ provider: "agy", model: "gemini-2.5-pro" }],
        reviewer: [{ provider: "agy", model: "gemini-2.5-pro" }],
      },
    }),
  })

  const localSess = new Map()
  let localSeq = 0
  let localCancelCount = 0
  const localRunner = new DshLocalRunner({
    idGenerator: () => `loc-${++localSeq}`,
    getHostContext: () => ({
      parentSessionId: "lead-local",
      parentAgent: { id: "lead-local" },
      readProfileStations: async () => ({
        profile: "desktop",
        stations: {
          builder: [{ provider: "provider-a", model: "gpt-5-codex" }],
          scout: [{ provider: "provider-a", model: "gpt-5-mini" }],
        },
      }),
      sessions: {
        get: (id) => localSess.get(id) ?? null,
        flush: async () => true,
      },
      sessionPersistence: {
        stat: async (id) => (localSess.has(id) ? { header: localSess.get(id).header } : undefined),
      },
      llm: { resolveCallConfig: async (t) => t },
      subagents: {
        resolveMaxDepth: () => 2,
        getProvider: () => ({ name: "spawn", continuable: true }),
        startActivation: async (payload) => {
          localSess.set(payload.childId, { header: { id: payload.childId, parentSession: "lead-local" }, active: true })
          return { childId: payload.childId, messageId: `m-${payload.childId}` }
        },
        sendMessage: async () => "m-fu",
        cancel: async () => { localCancelCount += 1; return { state: "unsupported", hostStopRequired: true } },
      },
    }),
  })

  const directWakes = []
  const orch = createOrchestrator({
    runners: [localRunner, agyRunner],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    watchdogIntervalMs: 0,
    onWakeLead: (e) => directWakes.push(e),
  })
  const rt = createRuntimeTools({ orchestrator: orch })
  orch.attachRuntime(rt)

  try {
    // 1. P0-04 & P0-1：真实 runtimeTools + callerContext.leadConversationId 驱动 AGY architect（且 contextFiles 渲染完整路径）
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "wire-t",
      action: "add",
      unit: { id: "arch-1", kind: "design", title: "设计方案", writeScope: [], contextFiles: ["docs/design.md"] },
    })
    const agyRun = await rt.executeTool(
      "tw-dispatch",
      { projectRoot: ws, taskId: "wire-t", action: "run", unitId: "arch-1" },
      { leadConversationId: "conv-lead-real-1" },
    )
    assert.equal(agyRun.outcome, "accepted")
    assert.equal(createLeadId, "conv-lead-real-1")
    const expectedProgressGuidance =
      "非阻塞、非答询时不要中途播报进度；调用 tw-submit 返回成功即表示本轮已结束，后续由协调者接管，无需再发消息通知或重复汇报，直接停止工具调用并结束本轮。"
    assert.ok(capturedPrompts[0].includes("docs/design.md"))
    assert.ok(capturedPrompts[0].includes(`${expectedProgressGuidance}\n\n交付约定：完成后必须调用 tw-submit`))
    assert.match(capturedPrompts[0], /结束前绝不忘记调 tw-submit；tw-submit 返回成功即代表本轮已结束，后续由协调者接管，无需再发消息通知或重复汇报，直接停止工具调用并结束本轮。/)
    assert.equal(capturedPrompts[0].includes("undefined"), false)

    // P1-05：AGY 观察 sawRunning=true 后回到 idle（即使 stepCount=1 未涨），仍正确收敛结算
    await orch.tickPollers()
    agyStatus = { exists: true, runState: "RUN_STATE_IDLE", stepCount: 1, assistantCount: 0 }
    await orch.tickPollers()
    let snap = (await readTask(ws, "wire-t")).task
    assert.equal(snap.units["arch-1"].status, "blocked", "未交卷停机必须转 blocked NO_SUBMISSION")
    assert.equal(snap.sessions[agyRun.sessionKey].mode, "managed")

    // P1-02：正式 followupToSessionId 续派，校验 mode="managed" 放行且复用原模型、不写错新模型到 authorModels
    const agyFu = await rt.executeTool(
      "tw-dispatch",
      { projectRoot: ws, taskId: "wire-t", action: "run", unitId: "arch-1", followupToSessionId: agyRun.sessionKey },
      { leadConversationId: "conv-lead-real-1" },
    )
    assert.equal(agyFu.outcome, "accepted")
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "wire-t", unitId: "arch-1", status: "completed", summary: "设计完毕" },
      { isMember: true, boundAttemptId: agyFu.attemptId, callerSessionKey: agyFu.sessionKey },
    )
    await orch.tickPollers()
    agyStatus = { exists: true, runState: "RUN_STATE_IDLE", stepCount: 2, assistantCount: 1 }
    await orch.tickPollers()
    snap = (await readTask(ws, "wire-t")).task
    assert.equal(snap.units["arch-1"].status, "reviewing")
    assert.deepEqual(snap.units["arch-1"].authorModels, ["agy/gemini-2.5-pro"], "正式续派必须保持原会话模型入 authorModels")
    // tw-board 渲染不能出现 undefined/undefined
    const boardCheck = await rt.executeTool("tw-board", { projectRoot: ws, taskId: "wire-t" })
    assert.equal(boardCheck.markdown.includes("undefined/undefined"), false)

    // P1-02 禁止续派传不同 modelOverride；P1-13 rejected 时恢复原 sessions.status 防卡 SESSION_BUSY
    const fuMismatchRes = await rt.executeTool(
      "tw-dispatch",
      { projectRoot: ws, taskId: "wire-t", action: "run", unitId: "arch-1", followupToSessionId: agyRun.sessionKey, modelOverride: "agy/claude-opus-4" },
      { leadConversationId: "conv-lead-real-1" },
    )
    assert.equal(fuMismatchRes.outcome, "rejected")
    snap = (await readTask(ws, "wire-t")).task
    assert.equal(snap.sessions[agyRun.sessionKey].status, "completed", "正式续派前置拒绝不得使会话滞留 running")

    // P0-2 & P0-04：review 提示词只给 approved/changes_requested，members 按 changes_requested 可成功交卷
    const revRes = await rt.executeTool(
      "tw-dispatch",
      { projectRoot: ws, taskId: "wire-t", action: "review", mode: "single", targetUnitIds: ["arch-1"] },
      { leadConversationId: "conv-lead-real-1" },
    )
    assert.ok(capturedPrompts.at(-1).includes("changes_requested"))
    assert.match(capturedPrompts.at(-1), /非阻塞、非答询时不要中途播报进度；调用 tw-submit 返回成功即表示本轮已结束[\s\S]*交卷要求：完成核验后必须调用 tw-submit[\s\S]*tw-submit 返回成功即代表本轮已结束，后续由协调者接管，无需再发消息通知或重复汇报，直接停止工具调用并结束本轮。/)
    assert.equal(capturedPrompts.at(-1).includes('verdict="approved"|"rework"'), false)
    const revSeat = revRes.review.seats[0]
    await rt.executeTool(
      "tw-submit",
      {
        projectRoot: ws,
        taskId: "wire-t",
        reviewId: revRes.review.reviewId,
        status: "completed",
        verdict: "changes_requested",
        affectedUnitIds: ["arch-1"],
        severityCounts: { p0: 0, p1: 1, p2: 0 },
        summary: "请补充边界说明",
      },
      { isMember: true, boundAttemptId: revSeat.attemptId, callerSessionKey: revSeat.sessionKey },
    )

    // P0-05：无主动推送 Promise 的 DshLocalRunner 经 needsPolling -> tickPollers 在停写时自动结算释锁
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "wire-t",
      action: "add",
      unit: { id: "loc-1", kind: "code", title: "本地写包", writeScope: ["src/w.mjs"] },
    })
    const locRun = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "wire-t", action: "run", unitId: "loc-1" })
    assert.equal(locRun.outcome, "accepted")
    await rt.executeTool(
      "tw-submit",
      {
        projectRoot: ws,
        taskId: "wire-t",
        unitId: "loc-1",
        status: "completed",
        summary: "本地完成",
        changedFiles: ["src/w.mjs"],
      },
      { isMember: true, boundAttemptId: locRun.attemptId, callerSessionKey: locRun.sessionKey },
    )
    localSess.get("loc-1").active = false
    await orch.tickPollers()
    snap = (await readTask(ws, "wire-t")).task
    assert.equal(snap.writeLeases["loc-1"], undefined, "DshLocalRunner 经统一轮询停写后必释写租约")

    // P1-08 & P1-09：并发度=1 早拒批不提前 finalize；unsupported 取消不假标 cancelled
    const batchOrch = createOrchestrator({
      runners: [localRunner, agyRunner],
      launchConcurrency: 1,
      watchdogIntervalMs: 0,
      onWakeLead: (e) => directWakes.push(e),
    })
    const rejectFirstOrch = createOrchestrator({
      runners: [
        {
          id: "dsh-local",
          platform: "dsh",
          async readStations() {
            return {
              runner: "dsh-local",
              platform: "dsh",
              connected: true,
              profile: "p",
              stations: { scout: [{ provider: "provider-a", model: "m1", family: "gpt" }] },
              models: [],
            }
          },
          async launch(req) {
            if (req.prompt === "fail-1") return { outcome: "rejected", confirmedNotStarted: true, error: "fail1" }
            const ref = { sessionKey: "dsh:ok-2", runner: "dsh-local", platform: "dsh", hostSessionId: "ok-2" }
            await req.onBound(ref)
            return { outcome: "accepted", sessionKey: "dsh:ok-2", session: ref, model: req.model }
          },
          async inspect() { return { state: "running" } },
          async cancel() { return { state: "unsupported", hostStopRequired: true } },
        },
      ],
      launchConcurrency: 1,
      watchdogIntervalMs: 0,
      onWakeLead: (e) => directWakes.push(e),
    })
    directWakes.length = 0
    const b2 = await rejectFirstOrch.spawnDirectBatch({
      projectRoot: ws,
      leadConversationId: "lead-b",
      members: [
        { station: "scout", prompt: "fail-1" },
        { station: "scout", prompt: "run-2" },
      ],
    })
    const stB2 = await rejectFirstOrch.queryDirectStatus({ batchId: b2.batchId })
    assert.equal(stB2.finalized, false, "第2名仍在 running，绝不可因第1名提前失败而早结案")
    assert.equal(directWakes.some((w) => w.event === "agent-batch-settled"), false)
    // unsupported 取消不可假标 cancelled
    const cancelB2 = await rejectFirstOrch.queryDirectStatus({ sessionKey: "dsh:ok-2", action: "cancel" })
    assert.equal(cancelB2.results[0].hostStopRequired, true)
    const stAfterUnsupportedCancel = await rejectFirstOrch.queryDirectStatus({ sessionKey: "dsh:ok-2" })
    assert.equal(stAfterUnsupportedCancel.status, "running")
    rejectFirstOrch.close()
    batchOrch.close()
  } finally {
    orch.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("二轮闭环反例：pendingLaunch 结算重试、Promise 仍在场转轮询、transportLost 保护、自由续派回滚及 cancelling 非终态", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-v4-edge2-"))
  const wakes = []
  let launchGateResolve
  let launchEnteredResolve
  const launchEntered = new Promise((r) => { launchEnteredResolve = r })
  let sessActive = true
  let locInstSeq = 0
  let rejNextFollowup = false
  let agyDirectObs = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 1, assistantCount: 0 }

  const dshRunner = {
    id: "dsh-local",
    platform: "dsh",
    async readStations() {
      return {
        runner: "dsh-local",
        platform: "dsh",
        connected: true,
        profile: "p",
        stations: { builder: [{ provider: "p", model: "m-b", family: "gpt" }], scout: [{ provider: "p", model: "m-s", family: "gpt" }] },
        models: [],
      }
    },
    async launch(req) {
      if (req.mode === "followup") {
        if (rejNextFollowup) throw new Error("followup boom")
        if (req.prompt === "fast-fu") {
          return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model, needsPolling: true }
        }
        return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model }
      }
      const hid = `loc-p2-${++locInstSeq}`
      const sessionKey = `dsh:${hid}`
      const ref = { sessionKey, runner: "dsh-local", platform: "dsh", hostSessionId: hid }
      await req.onBound(ref)
      if (req.prompt.includes("early-pending")) {
        setTimeout(() => void req.onSettled({ confirmedStopped: true, lastText: "早退未交" }), 1)
        const gate = new Promise((r) => { launchGateResolve = r })
        launchEnteredResolve?.()
        await gate
        return { outcome: "accepted", sessionKey, session: ref, model: req.model }
      }
      if (req.prompt.includes("still-running")) {
        setTimeout(() => void req.onSettled({ confirmedStopped: false, stillRunning: true, lastText: "Promise 先解" }), 5)
        return { outcome: "accepted", sessionKey, session: ref, model: req.model }
      }
      return { outcome: "accepted", sessionKey, session: ref, model: req.model }
    },
    async inspect() { return { state: sessActive ? "running" : "stopped" } },
    async cancel() { return { state: "requested", hostStopRequired: false } },
  }

  const agyControlled = {
    id: "agy-conv",
    platform: "agy",
    async readStations() {
      return {
        runner: "agy-conv",
        platform: "agy",
        connected: true,
        profile: "agy",
        stations: { architect: [{ provider: "agy", model: "gemini-2.5-pro", family: "gemini" }] },
        models: [],
      }
    },
    async launch(req) {
      const ref = { sessionKey: `agy:${req.attemptId}`, runner: "agy-conv", platform: "agy", hostSessionId: req.attemptId }
      await req.onBound(ref)
      return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
    },
    async inspect() { return agyDirectObs },
    async cancel() { return { state: "unsupported", hostStopRequired: true } },
  }

  const orch = createOrchestrator({
    runners: [dshRunner, agyControlled],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    agyNotStartedTimeoutMs: 0,
    watchdogIntervalMs: 0,
    onWakeLead: (e) => wakes.push(e),
  })
  const rt = createRuntimeTools({ orchestrator: orch })
  orch.attachRuntime(rt)

  try {
    // 1. P1-06: pendingLaunch 早退重试补算并最终向 Lead 发送 twr-attempt-settled
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "e2",
      action: "add",
      unit: { id: "u-pend", kind: "code", title: "early-pending 竞态", writeScope: ["src/ep.mjs"] },
    })
    const runPendP = rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "e2", action: "run", unitId: "u-pend" })
    await launchEntered
    await new Promise((r) => setTimeout(r, 25))
    launchGateResolve()
    const runPendRes = await runPendP
    await new Promise((r) => setTimeout(r, 60))
    const snapPend = (await readTask(ws, "e2")).task
    assert.equal(snapPend.attempts[runPendRes.attemptId].transportState, "failed")
    assert.equal(snapPend.writeLeases["u-pend"].state, "retired_unsafe")
    assert.ok(wakes.some((w) => w.event === "twr-attempt-settled" && w.attemptId === runPendRes.attemptId))

    // 2. P0-01 DshLocal Promise 早解但仍在场 -> 转轮询直到真正停写才释锁
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "e2",
      action: "add",
      unit: { id: "u-sr", kind: "code", title: "still-running 轮询", writeScope: ["src/sr.mjs"] },
    })
    await fsp.mkdir(path.join(ws, "src"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src/sr.mjs"), "export const x = 1\n", "utf8")
    sessActive = true
    const runSr = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "e2", action: "run", unitId: "u-sr" })
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "e2", unitId: "u-sr", status: "completed", summary: "ok", changedFiles: ["src/sr.mjs"] },
      { isMember: true, boundAttemptId: runSr.attemptId, callerSessionKey: runSr.sessionKey },
    )
    await new Promise((r) => setTimeout(r, 20))
    assert.equal((await readTask(ws, "e2")).task.writeLeases["u-sr"].state, "active")
    sessActive = false
    await orch.tickPollers()
    assert.equal((await readTask(ws, "e2")).task.writeLeases["u-sr"], undefined)

    // 3. P1-05：AGY noProgressTimeout 走 transportLost=true，即使宿主是 stopped(旧 idle) 也保留 retired_unsafe
    agyDirectObs = { state: "stopped", stepCount: 0, assistantCount: 0 }
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "e2",
      action: "add",
      unit: { id: "u-agy-np", kind: "design", title: "AGY无进展超时", writeScope: ["src/ag.mjs"] },
    })
    const runAgyNp = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "e2", action: "run", unitId: "u-agy-np" })
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "e2", unitId: "u-agy-np", status: "completed", summary: "submitted", changedFiles: [] },
      { isMember: true, boundAttemptId: runAgyNp.attemptId, callerSessionKey: runAgyNp.sessionKey },
    )
    await orch.tickPollers()
    assert.equal((await readTask(ws, "e2")).task.writeLeases["u-agy-np"].state, "retired_unsafe")

    // 4. P1-08 & P1-09：unsupported 取消不关轮询后续仍可结束；requested 置 cancelling 不当成终态；followup 抛错恢复 turnSeq
    agyDirectObs = { state: "running", stepCount: 1, assistantCount: 0 }
    const agyDirect = await orch.spawnDirectBatch({
      projectRoot: ws,
      leadConversationId: "lead-e2",
      members: [{ station: "architect", prompt: "explore1" }],
    })
    const agyDirectKey = agyDirect.members[0].sessionKey
    wakes.length = 0
    await orch.queryDirectStatus({ sessionKey: agyDirectKey, action: "cancel" }) // unsupported -> 轮询仍存
    await orch.tickPollers() // sawRunning = true
    agyDirectObs = { state: "stopped", stepCount: 2, assistantCount: 1, lastReply: "继续跑完" }
    await orch.tickPollers() // 应能正常结束并唤醒 Lead
    assert.ok(wakes.some((w) => w.event === "agent-batch-settled" && w.batchId === agyDirect.batchId))
    assert.equal((await orch.queryDirectStatus({ batchId: agyDirect.batchId, action: "result" })).members[0].lastText, "继续跑完")

    // requested 取消置 cancelling 不可提前 finalized
    const reqDirect = await orch.spawnDirectBatch({
      projectRoot: ws,
      leadConversationId: "lead-e2",
      members: [{ station: "scout", prompt: "req-cancel" }],
    })
    const reqKey = reqDirect.members[0].sessionKey
    await orch.queryDirectStatus({ sessionKey: reqKey, action: "cancel" })
    const stReq = await orch.queryDirectStatus({ batchId: reqDirect.batchId })
    assert.equal(stReq.finalized, false, "requested 取消后 cancelling 状态绝不可提前标 finalized")
    assert.equal(stReq.members[0].status, "cancelling")

    // followup 抛错恢复 turnSeq 与状态
    rejNextFollowup = true
    const dshDirect = await orch.spawnDirectBatch({
      projectRoot: ws,
      leadConversationId: "lead-e2",
      members: [{ station: "scout", prompt: "dir-fu" }],
    })
    const dirKey = dshDirect.members[0].sessionKey
    await assert.rejects(() => orch.followupDirectSession({ sessionKey: dirKey, prompt: "fail fu" }))
    rejNextFollowup = false
    const okFu = await orch.followupDirectSession({ sessionKey: dirKey, prompt: "ok fu" })
    assert.equal(okFu.ok, true)
  } finally {
    orch.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("三轮清零反例：AGY 续派冷恢复旧 idle 保护、跨包 authorModels 保留、慢启动通知、审查拒审释放、自由探索三联", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-v4-edge3-"))
  await fsp.mkdir(path.join(ws, "src"), { recursive: true })
  await fsp.writeFile(path.join(ws, "src/a.mjs"), "export const a = 1\n", "utf8")
  await fsp.writeFile(path.join(ws, "src/b.mjs"), "export const b = 2\n", "utf8")
  await fsp.writeFile(path.join(ws, "src/c.mjs"), "export const c = 3\n", "utf8")

  const wakes = []
  let agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 5, assistantCount: 3 }
  let slowGateResolve = null
  let slowEnteredResolve = null
  const slowEntered = new Promise((r) => { slowEnteredResolve = r })
  let slowSeq = 0
  let rejectSeatOnBound = false
  let dshActive = true
  let dshCancelReply = { state: "requested", hostStopRequired: false }
  let failNextFollowup = false
  let agySeq = 0
  const reviewAuthorModelsSaw = []

  const agyRunner = {
    id: "agy-conv",
    platform: "agy",
    async readStations() {
      return {
        runner: "agy-conv",
        platform: "agy",
        connected: true,
        profile: "agy",
        stations: { architect: [{ provider: "agy", model: "gemini-2.5-pro", family: "gemini" }] },
        models: [],
      }
    },
    async launch(req) {
      const hid = req.mode === "followup" ? req.sessionRef.hostSessionId : `agy-s-${++agySeq}`
      const sessionKey = `agy:${hid}`
      const ref = { sessionKey, runner: "agy-conv", platform: "agy", hostSessionId: hid }
      await req.onBound(ref)
      return { outcome: "accepted", sessionKey, session: ref, model: req.model }
    },
    async inspect() { return agyObs },
    async cancel() { return { state: "unsupported", hostStopRequired: true } },
  }

  const dshRunner = {
    id: "dsh-local",
    platform: "dsh",
    async readStations() {
      return {
        runner: "dsh-local",
        platform: "dsh",
        connected: true,
        profile: "dsh",
        stations: {
          builder: [{ provider: "provider-a", model: "coder-1", family: "codex" }],
          scout: [{ provider: "provider-a", model: "coder-1", family: "codex" }],
          reviewer: [
            { provider: "provider-a", model: "coder-1", family: "codex" },
            { provider: "provider-b", model: "claude-x", family: "claude" },
          ],
        },
        models: [],
      }
    },
    async launch(req) {
      if (req.mode === "followup") {
        if (failNextFollowup) throw new Error("followup transport err")
        if (req.prompt.includes("still-fu")) {
          setTimeout(() => void req.onSettled({ confirmedStopped: false, stillRunning: true }), 5)
        }
        if (req.prompt === "fast-fu") {
          return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model, needsPolling: true }
        }
        return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model }
      }
      if (req.title?.startsWith("review·")) {
        const hid = `rev-h-${++slowSeq}`
        const ref = { sessionKey: `dsh:${hid}`, runner: "dsh-local", platform: "dsh", hostSessionId: hid }
        await req.onBound(ref)
        if (rejectSeatOnBound) {
          return { outcome: "rejected", confirmedNotStarted: true, error: "post-bound reject" }
        }
        return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
      }
      const hid = `dsh-h-${++slowSeq}`
      const ref = { sessionKey: `dsh:${hid}`, runner: "dsh-local", platform: "dsh", hostSessionId: hid }
      await req.onBound(ref)
      if (req.prompt.includes("slow-450")) {
        setTimeout(() => void req.onSettled({ confirmedStopped: true, lastText: "慢启动早退" }), 1)
        const gate = new Promise((r) => { slowGateResolve = r })
        slowEnteredResolve?.()
        await gate
        return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
      }
      if (req.prompt.includes("still-dir")) {
        setTimeout(() => void req.onSettled({ confirmedStopped: false, stillRunning: true }), 5)
      }
      return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
    },
    async inspect() { return { state: dshActive ? "running" : "stopped" } },
    async cancel() { return dshCancelReply },
  }

  const orch1 = createOrchestrator({
    runners: [agyRunner, dshRunner],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    agyNotStartedTimeoutMs: 0,
    watchdogIntervalMs: 0,
    onWakeLead: (e) => wakes.push(e),
  })
  const rt1 = createRuntimeTools({ orchestrator: orch1 })
  orch1.attachRuntime(rt1)

  const orch2 = createOrchestrator({
    runners: [agyRunner, dshRunner],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    agyNotStartedTimeoutMs: 0,
    watchdogIntervalMs: 0,
  })
  const rt2 = createRuntimeTools({ orchestrator: orch2 })
  orch2.attachRuntime(rt2)

  try {
    // 1. P0-01.3：AGY 续派冷恢复旧 idle 保护
    await rt1.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-agy",
      action: "add",
      unit: { id: "u-init", kind: "design", title: "初轮设计", writeScope: ["src/a.mjs"] },
    })
    const runInit = await rt1.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-agy", action: "run", unitId: "u-init" })
    await rt1.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-agy", unitId: "u-init", status: "completed", summary: "v1", changedFiles: ["src/a.mjs"] },
      { isMember: true, boundAttemptId: runInit.attemptId, callerSessionKey: runInit.sessionKey },
    )
    agyObs = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 6, assistantCount: 3 }
    await orch1.tickPollers()
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 7, assistantCount: 4 }
    await orch1.tickPollers()

    // 续派到 u-fu，不推进且从未观测到 running -> 进程切换后用 rt2.reconcileTask 对账
    await rt1.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-agy",
      action: "add",
      unit: { id: "u-fu", kind: "design", title: "续派设计", writeScope: ["src/b.mjs"] },
    })
    const runFu = await rt1.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-agy",
      action: "run",
      unitId: "u-fu",
      followupToSessionId: runInit.sessionKey,
    })
    await rt1.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-agy", unitId: "u-fu", status: "completed", summary: "v2", changedFiles: ["src/b.mjs"] },
      { isMember: true, boundAttemptId: runFu.attemptId, callerSessionKey: runFu.sessionKey },
    )
    // 仅旧 idle（stepCount=7, assistantCount=4, 未观测 running）-> reconcileTask 绝不可释锁
    await rt2.reconcileTask(ws, "t-agy")
    let agySnap = (await readTask(ws, "t-agy")).task
    assert.equal(agySnap.writeLeases["u-fu"].state, "retired_unsafe", "未超基线旧 idle 冷对账绝不自动释锁")
    assert.equal(agySnap.attempts[runFu.attemptId].failureCode, "UNOBSERVED_AFTER_SUBMIT")

    // 若新轮确实推进了 stepCount > baseline，reconcileTask 可正常确认停写释锁
    await rt1.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-agy",
      action: "add",
      unit: { id: "u-init2", kind: "design", title: "初轮设计2", writeScope: ["src/a.mjs"] },
    })
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 6, assistantCount: 3 }
    const runInit2 = await rt1.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-agy", action: "run", unitId: "u-init2" })
    await rt1.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-agy", unitId: "u-init2", status: "completed", summary: "v1b", changedFiles: ["src/a.mjs"] },
      { isMember: true, boundAttemptId: runInit2.attemptId, callerSessionKey: runInit2.sessionKey },
    )
    agyObs = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 6, assistantCount: 3 }
    await orch1.tickPollers()
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 7, assistantCount: 4 }
    await orch1.tickPollers()

    await rt1.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-agy",
      action: "add",
      unit: { id: "u-fu2", kind: "design", title: "续派设计2", writeScope: ["src/c.mjs"] },
    })
    const runFu2 = await rt1.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-agy",
      action: "run",
      unitId: "u-fu2",
      followupToSessionId: runInit2.sessionKey,
    })
    await rt1.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-agy", unitId: "u-fu2", status: "completed", summary: "v3", changedFiles: ["src/c.mjs"] },
      { isMember: true, boundAttemptId: runFu2.attemptId, callerSessionKey: runFu2.sessionKey },
    )
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 9, assistantCount: 5 }
    await rt2.reconcileTask(ws, "t-agy")
    agySnap = (await readTask(ws, "t-agy")).task
    assert.equal(agySnap.writeLeases["u-fu2"], undefined, "stepCount 推进超基线且停写应正常释锁")

    // 2. P1-02：跨包复用原会话不传 modelOverride 必须保留 authorModels
    await rt1.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-dsh",
      action: "add",
      unit: { id: "u-d1", kind: "code", title: "包1", writeScope: ["src/a.mjs"] },
    })
    const rD1 = await rt1.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-dsh", action: "run", unitId: "u-d1" })
    await rt1.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-dsh", unitId: "u-d1", status: "completed", summary: "d1", changedFiles: ["src/a.mjs"] },
      { isMember: true, boundAttemptId: rD1.attemptId, callerSessionKey: rD1.sessionKey },
    )
    await rt1.settleAttempt(ws, "t-dsh", rD1.attemptId, { exitedWithoutSubmit: false })

    await rt1.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-dsh",
      action: "add",
      unit: { id: "u-d2", kind: "code", title: "复用同会话", writeScope: ["src/b.mjs"] },
    })
    const rD2 = await rt1.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-dsh",
      action: "run",
      unitId: "u-d2",
      followupToSessionId: rD1.sessionKey,
    })
    await rt1.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-dsh", unitId: "u-d2", status: "completed", summary: "d2", changedFiles: ["src/b.mjs"] },
      { isMember: true, boundAttemptId: rD2.attemptId, callerSessionKey: rD2.sessionKey },
    )
    await rt1.settleAttempt(ws, "t-dsh", rD2.attemptId, { exitedWithoutSubmit: false })
    const dshSnap = (await readTask(ws, "t-dsh")).task
    assert.deepEqual(dshSnap.units["u-d2"].authorModels, ["provider-a/coder-1"])

    // P1-13：审查席位 rejected 不滞留 SESSION_BUSY
    rejectSeatOnBound = true
    await rt1.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-dsh",
      action: "review",
      targetUnitIds: ["u-d2"],
      mode: "single",
    })
    const afterRejSnap = (await readTask(ws, "t-dsh")).task
    const rejectedKey = Object.values(afterRejSnap.attempts).find((a) => a.reviewId && a.transportState === "rejected")?.sessionKey
    assert.ok(rejectedKey)
    assert.equal(afterRejSnap.sessions[rejectedKey].status, "rejected")
    rejectSeatOnBound = false

    // 双席常规审查应凭 u-d2.authorModels 优先选出异构模型 provider-b/claude-x
    const multiRev = await rt1.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-dsh",
      action: "review",
      targetUnitIds: ["u-d2"],
      mode: "single",
      stations: ["reviewer", "reviewer"],
    })
    assert.equal(multiRev.review.seats.length, 2)
    const reviewSnap = (await readTask(ws, "t-dsh")).task
    const firstSeatModel = reviewSnap.sessions[multiRev.review.seats[0].sessionKey].model
    assert.equal(`${firstSeatModel.provider}/${firstSeatModel.model}`, "provider-b/claude-x")

    // 3. P1-06：>400ms 慢启动交接经 notifyLaunchFinalized 100% 触发一次 twr-attempt-settled
    await rt1.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-slow",
      action: "add",
      unit: { id: "u-s1", kind: "code", title: "slow-450", writeScope: ["src/c.mjs"] },
    })
    wakes.length = 0
    const slowP = rt1.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-slow", action: "run", unitId: "u-s1" })
    await slowEntered
    await new Promise((r) => setTimeout(r, 420))
    slowGateResolve()
    const slowRes = await slowP
    assert.equal(wakes.filter((w) => w.event === "twr-attempt-settled" && w.attemptId === slowRes.attemptId).length, 1)

    // 4. P1-08 / P1-09 / P1-15：自由探索 stillRunning 转轮询、回滚不丢旧回调与进度、迟到 requested 不倒退 done
    dshActive = true
    const dirSr = await orch1.spawnDirectBatch({
      projectRoot: ws,
      leadConversationId: "lead-3",
      members: [{ station: "scout", prompt: "still-dir" }],
    })
    const dirKey = dirSr.members[0].sessionKey
    await new Promise((r) => setTimeout(r, 20))
    assert.equal((await orch1.queryDirectStatus({ sessionKey: dirKey })).status, "running")
    dshActive = false
    await orch1.tickPollers()
    assert.equal((await orch1.queryDirectStatus({ sessionKey: dirKey })).status, "done")
    // 对已终态 done 发起 requested 取消，绝不可倒退为 cancelling
    dshCancelReply = { state: "requested", hostStopRequired: false }
    await orch1.queryDirectStatus({ sessionKey: dirKey, action: "cancel" })
    assert.equal((await orch1.queryDirectStatus({ sessionKey: dirKey })).status, "done")

    // stillRunning 续派 + 启动仍在等待期间抛出并保留进度，以及挂起时旧回调到达随回滚补结算
    dshActive = true
    await orch1.followupDirectSession({ sessionKey: dirKey, prompt: "still-fu" })
    await new Promise((r) => setTimeout(r, 20))
    await orch1.tickPollers() // poller 推进一次并保留运行状态
    failNextFollowup = true
    await assert.rejects(() => orch1.followupDirectSession({ sessionKey: dirKey, prompt: "boom-fu" }))
    failNextFollowup = false
    assert.equal((await orch1.queryDirectStatus({ sessionKey: dirKey })).status, "running")
    dshActive = false
    await orch1.tickPollers()
    assert.equal((await orch1.queryDirectStatus({ sessionKey: dirKey })).status, "done")

    // 5. 自由探索补遗三联：
    // (a) 等待 followup launch 期间旧轮回调抵达并随后 launch 抛错回滚 -> 旧回调补结算且置 done
    // (b) AGY 轮询已观测 sawRunning 后 followup 抛错回滚 -> 保留 sawRunning，随后停写可直接结案
    // (c) 并发切到新轮时，旧 cancel 延迟返回 stopped 绝不误停新轮 poller
    let fuGateResolve = null
    let fuGateEnteredResolve = null
    let oldTurnSettledTrigger = null
    let fuDelayMode = null
    let slowCancelGateResolve = null
    let slowCancelEnteredResolve = null
    const fuGateOrch = createOrchestrator({
      runners: [
        {
          id: "agy-conv",
          platform: "agy",
          async readStations() {
            return {
              runner: "agy-conv",
              platform: "agy",
              connected: true,
              profile: "agy",
              stations: { architect: [{ provider: "agy", model: "gemini-2.5-pro", family: "gemini" }] },
              models: [],
            }
          },
          async launch(req) {
            if (req.mode === "followup") {
              if (fuDelayMode === "reject-after-old-settle") {
                const g = new Promise((r) => { fuGateResolve = r })
                fuGateEnteredResolve?.()
                await g
                throw new Error("fu fail after old settle")
              }
              if (fuDelayMode === "reject-keep-progress") {
                throw new Error("fu fail keep progress")
              }
              oldTurnSettledTrigger = () => req.onSettled({ confirmedStopped: true, lastText: "旧回调补结算" })
              if (req.prompt === "fast-fu") {
          return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model, needsPolling: true }
        }
        return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model }
            }
            const ref = { sessionKey: "agy:rb-1", runner: "agy-conv", platform: "agy", hostSessionId: "rb-1" }
            await req.onBound(ref)
            oldTurnSettledTrigger = () => req.onSettled({ confirmedStopped: true, lastText: "旧回调补结算" })
            return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
          },
          async inspect() { return agyObs },
          async cancel() {
            const g = new Promise((r) => { slowCancelGateResolve = r })
            slowCancelEnteredResolve?.()
            await g
            return { state: "stopped", hostStopRequired: false }
          },
        },
      ],
      pollInitialMs: 60_000,
      pollBackoffMs: 60_000,
      agyNotStartedTimeoutMs: 0,
      watchdogIntervalMs: 0,
    })
    try {
      agyObs = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 1, assistantCount: 0 }
      const bRb = await fuGateOrch.spawnDirectBatch({
        projectRoot: ws,
        leadConversationId: "lead-rb",
        members: [{ station: "architect", prompt: "rb-start" }],
      })
      const rbKey = bRb.members[0].sessionKey
      // 先令 poller 观察到 running (sawRunning=true)
      await fuGateOrch.tickPollers()
      fuDelayMode = "reject-keep-progress"
      await assert.rejects(() => fuGateOrch.followupDirectSession({ sessionKey: rbKey, prompt: "fail-1" }))
      // 保留 sawRunning 后直接变为 stopped（计数未变）仍可结案
      agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 1, assistantCount: 0, lastReply: "保留进度结案" }
      await fuGateOrch.tickPollers()
      assert.equal((await fuGateOrch.queryDirectStatus({ sessionKey: rbKey })).status, "done")

      // 再续一轮并用异步门挂起第二次 followup，期间触发 oldTurnSettledTrigger，随后 reject -> 补结算
      agyObs = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 2, assistantCount: 1 }
      fuDelayMode = null
      await fuGateOrch.followupDirectSession({ sessionKey: rbKey, prompt: "ok-2" })
      const fuGateEntered = new Promise((r) => { fuGateEnteredResolve = r })
      fuDelayMode = "reject-after-old-settle"
      const fuPendingP = fuGateOrch.followupDirectSession({ sessionKey: rbKey, prompt: "fail-after-settle" })
      await fuGateEntered
      await oldTurnSettledTrigger()
      fuGateResolve()
      await assert.rejects(() => fuPendingP)
      assert.equal((await fuGateOrch.queryDirectStatus({ sessionKey: rbKey })).status, "done")
      assert.equal((await fuGateOrch.queryDirectStatus({ sessionKey: rbKey, action: "result" })).lastText, "旧回调补结算")

      // 并发切到新轮时，旧 cancel 延迟返回 stopped 绝不误停新轮 poller
      agyObs = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 3, assistantCount: 1 }
      fuDelayMode = null
      await fuGateOrch.followupDirectSession({ sessionKey: rbKey, prompt: "turn-cancel-race" })
      const slowCancelEntered = new Promise((r) => { slowCancelEnteredResolve = r })
      const slowCancelP = fuGateOrch.queryDirectStatus({ sessionKey: rbKey, action: "cancel" })
      await slowCancelEntered
      // 在 cancel 未返回期间，新一轮续派启动新轮 poller
      await fuGateOrch.followupDirectSession({ sessionKey: rbKey, prompt: "new-turn-after-cancel" })
      slowCancelGateResolve()
      await slowCancelP
      // 新轮 poller 仍活着：看到 running 后再 stopped 照样结案
      await fuGateOrch.tickPollers()
      agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 4, assistantCount: 2, lastReply: "新轮未被误停" }
      await fuGateOrch.tickPollers()
      assert.equal((await fuGateOrch.queryDirectStatus({ sessionKey: rbKey })).status, "done")
      assert.equal((await fuGateOrch.queryDirectStatus({ sessionKey: rbKey, action: "result" })).lastText, "新轮未被误停")
    } finally {
      fuGateOrch.close()
    }
  } finally {
    orch1.close()
    orch2.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("终极清零反例：交叠对账禁释新锁、缺基线保守恢复、unknown补记authorModels、双向乱序与失败重试、拒绝/交叠续派、cancelling接管与原作者防污染", async () => {
  const { mutateTask } = await import("../runtime/store.mjs")
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-v4-edge4-"))
  await fsp.mkdir(path.join(ws, "src"), { recursive: true })
  await fsp.writeFile(path.join(ws, "src/f1.mjs"), "export const f1 = 1\n", "utf8")
  await fsp.writeFile(path.join(ws, "src/f2.mjs"), "export const f2 = 2\n", "utf8")

  const wakes = []
  let agySeq = 0
  let agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 5, assistantCount: 3 }
  let inspectGateResolve = null
  let inspectEnteredResolve = null
  let blockNextAgyInspect = false
  let nextAgyLaunchUnknown = false
  let nextDshAction = "accept"
  let overlapGateResolve = null
  let overlapEnteredResolve = null
  let dshLocalSeq = 0
  let dshObsState = "running"

  const agyRunner = {
    id: "agy-conv",
    platform: "agy",
    async readStations() {
      return {
        runner: "agy-conv",
        platform: "agy",
        connected: true,
        profile: "agy",
        stations: { architect: [{ provider: "agy", model: "gemini-2.5-pro", family: "gemini" }] },
        models: [],
      }
    },
    async launch(req) {
      const hid = req.mode === "followup" ? req.sessionRef.hostSessionId : `agy-z-${++agySeq}`
      const ref = { sessionKey: `agy:${hid}`, runner: "agy-conv", platform: "agy", hostSessionId: hid }
      await req.onBound(ref)
      if (nextAgyLaunchUnknown) {
        nextAgyLaunchUnknown = false
        return { outcome: "unknown", sessionKey: ref.sessionKey, session: ref, model: req.model, error: "send timeout" }
      }
      return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
    },
    async inspect() {
      if (blockNextAgyInspect) {
        blockNextAgyInspect = false
        const g = new Promise((r) => { inspectGateResolve = r })
        inspectEnteredResolve?.()
        await g
        // 延迟返回较早观察到的旧 idle
        return { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 5, assistantCount: 3 }
      }
      return agyObs
    },
    async cancel() { return { state: "unsupported", hostStopRequired: true } },
  }

  const dshRunner = {
    id: "dsh-local",
    platform: "dsh",
    async readStations() {
      return {
        runner: "dsh-local",
        platform: "dsh",
        connected: true,
        profile: "dsh",
        stations: {
          builder: [{ provider: "provider-a", model: "coder-1", family: "codex" }],
          scout: [{ provider: "provider-a", model: "coder-1", family: "codex" }],
          reviewer: [{ provider: "provider-b", model: "claude-x", family: "claude" }],
        },
        models: [],
      }
    },
    async launch(req) {
      if (req.mode === "followup") {
        if (nextDshAction === "reject-not-started") {
          nextDshAction = "accept"
          return { outcome: "rejected", confirmedNotStarted: true, error: "confirmed rejected" }
        }
        if (nextDshAction === "overlap-slow") {
          nextDshAction = "accept"
          const g = new Promise((r) => { overlapGateResolve = r })
          overlapEnteredResolve?.()
          await g
          if (req.prompt === "fast-fu") {
          return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model, needsPolling: true }
        }
        return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model }
        }
        if (req.prompt === "fast-fu") {
          return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model, needsPolling: true }
        }
        return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model }
      }
      if (req.prompt.includes("cancel-still-running")) {
        const ref = { sessionKey: `dsh:sr-c-${++dshLocalSeq}`, runner: "dsh-local", platform: "dsh", hostSessionId: `sr-c-${dshLocalSeq}` }
        await req.onBound(ref)
        setTimeout(() => void req.onSettled({ confirmedStopped: false, stillRunning: true, lastText: "还在跑" }), 10)
        return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
      }
      if (req.prompt.includes("fail-still-running")) {
        const ref = { sessionKey: `dsh:sr-err-${++dshLocalSeq}`, runner: "dsh-local", platform: "dsh", hostSessionId: `sr-err-${dshLocalSeq}` }
        await req.onBound(ref)
        setTimeout(() => void req.onSettled({ confirmedStopped: false, stillRunning: true, error: "orig exec err" }), 10)
        return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
      }
      if (req.prompt.includes("resolve-unknown")) {
        const ref = { sessionKey: `dsh:unk-${++dshLocalSeq}`, runner: "dsh-local", platform: "dsh", hostSessionId: `unk-${dshLocalSeq}` }
        await req.onBound(ref)
        setTimeout(() => void req.onSettled({ confirmedStopped: false, transportLost: true, error: "状态未知", lastText: "x" }), 5)
        return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
      }
      const ref = { sessionKey: `dsh:n-${++dshLocalSeq}`, runner: "dsh-local", platform: "dsh", hostSessionId: `n-${dshLocalSeq}` }
      await req.onBound(ref)
      return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
    },
    async inspect() { return { state: dshObsState, ...(dshObsState === "stopped" ? { lastReply: "快B已停" } : {}) } },
    async cancel() { return { state: "requested", hostStopRequired: false } },
  }

  const orch = createOrchestrator({
    runners: [agyRunner, dshRunner],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    agyNotStartedTimeoutMs: 0,
    watchdogIntervalMs: 0,
    onWakeLead: (e) => wakes.push(e),
  })
  const rt = createRuntimeTools({ orchestrator: orch })
  orch.attachRuntime(rt)

  try {
    // 1. P0-01.3: 交叠对账旧 idle 迟于新 running 返回绝不误释新锁 + 缺基线保守处理
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-race",
      action: "add",
      unit: { id: "u1", kind: "design", title: "基轮", writeScope: ["src/f1.mjs"] },
    })
    const r1 = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-race", action: "run", unitId: "u1" })
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-race", unitId: "u1", status: "completed", summary: "ok1", changedFiles: ["src/f1.mjs"] },
      { isMember: true, boundAttemptId: r1.attemptId, callerSessionKey: r1.sessionKey },
    )
    agyObs = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 6, assistantCount: 3 }
    await orch.tickPollers()
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 6, assistantCount: 3 }
    await orch.tickPollers()

    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-race",
      action: "add",
      unit: { id: "u2", kind: "design", title: "交叠竞态包", writeScope: ["src/f2.mjs"] },
    })
    const r2 = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-race",
      action: "run",
      unitId: "u2",
      followupToSessionId: r1.sessionKey,
    })
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-race", unitId: "u2", status: "completed", summary: "ok2", changedFiles: ["src/f2.mjs"] },
      { isMember: true, boundAttemptId: r2.attemptId, callerSessionKey: r2.sessionKey },
    )

    // 对账 A 发出探查拿到旧 idle 但延迟返回；期间观察到 running 并持久化 observedRunning=true
    const inspectEntered = new Promise((r) => { inspectEnteredResolve = r })
    blockNextAgyInspect = true
    const recAP = rt.reconcileTask(ws, "t-race")
    await inspectEntered
    agyObs = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 7, assistantCount: 3 }
    await rt.reconcileTask(ws, "t-race")
    inspectGateResolve()
    await recAP
    const raceSnap = (await readTask(ws, "t-race")).task
    assert.equal(raceSnap.writeLeases["u2"].state, "active", "迟到旧 idle 快照必被丢弃，绝不可误释仍在跑的新写锁")

    // 抹去 u2.att 的 inspectBaseline 与 observedRunning 模拟旧版缺失基线记录，调 reconcileTask 保守入 retired_unsafe
    await mutateTask(ws, "t-race", async (t) => {
      delete t.attempts[r2.attemptId].inspectBaseline
      t.attempts[r2.attemptId].observedRunning = false
      delete t.attempts[r2.attemptId].isFollowup
      return { result: null }
    })
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 6, assistantCount: 3 }
    await rt.reconcileTask(ws, "t-race")
    assert.equal((await readTask(ws, "t-race")).task.writeLeases["u2"].state, "retired_unsafe")

    // 2. P1-02: unknown 启动后经交卷与对账恢复补记 authorModels；P1-13: 审查匹配作者不污染 completed 状态
    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-unk",
      action: "add",
      unit: { id: "uu1", kind: "design", title: "base", writeScope: ["src/f1.mjs"] },
    })
    const ru1 = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-unk", action: "run", unitId: "uu1" })
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-unk", unitId: "uu1", status: "completed", summary: "s1", changedFiles: ["src/f1.mjs"] },
      { isMember: true, boundAttemptId: ru1.attemptId, callerSessionKey: ru1.sessionKey },
    )
    agyObs = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 6, assistantCount: 3 }
    await orch.tickPollers()
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 7, assistantCount: 4 }
    await orch.tickPollers()

    await rt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-unk",
      action: "add",
      unit: { id: "uu2", kind: "design", title: "unknown followup", writeScope: ["src/f2.mjs"] },
    })
    nextAgyLaunchUnknown = true
    const ru2 = await rt.executeTool("tw-dispatch", {
      projectRoot: ws,
      taskId: "t-unk",
      action: "run",
      unitId: "uu2",
      followupToSessionId: ru1.sessionKey,
    })
    assert.equal(ru2.outcome, "unknown")
    await rt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-unk", unitId: "uu2", status: "completed", summary: "s2", changedFiles: ["src/f2.mjs"] },
      { isMember: true, boundAttemptId: ru2.attemptId, callerSessionKey: ru2.sessionKey },
    )
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 9, assistantCount: 5 }
    await rt.reconcileTask(ws, "t-unk")
    const unkSnap = (await readTask(ws, "t-unk")).task
    assert.deepEqual(unkSnap.units["uu2"].authorModels, ["agy/gemini-2.5-pro"])

    // P1-13: 审查强绑已结束的作者会话触发 NON_AUTHOR_VIOLATION，绝不覆写原 completed 会话状态为 running
    const revAttId = "att-probe-auth"
    await mutateTask(ws, "t-unk", async (t) => {
      t.reviews["rev-test"] = {
        reviewId: "rev-test",
        mode: "single",
        targets: [{ unitId: "uu2", deliveryId: t.units["uu2"].latestDeliveryId }],
        seats: [{ seatId: "seat-1", attemptId: revAttId, status: "running" }],
      }
      t.attempts[revAttId] = {
        attemptId: revAttId,
        unitId: null,
        reviewId: "rev-test",
        seatId: "seat-1",
        role: "reviewer",
        transportState: "prepared",
        launchPending: true,
      }
      return { result: null }
    })
    await assert.rejects(
      () =>
        rt.bindAttemptSession(ws, "t-unk", revAttId, {
          sessionKey: ru1.sessionKey,
          session: {
            sessionKey: ru1.sessionKey,
            runner: "agy-conv",
            platform: "agy",
            hostSessionId: ru1.sessionKey.slice("agy:".length),
            status: "running",
          },
        }),
      { code: "NON_AUTHOR_VIOLATION" },
    )
    assert.equal((await readTask(ws, "t-unk")).task.sessions[ru1.sessionKey].status, "completed")

    // P1-13 补验：审查已绑定第一席位后第二席位/回执异常抛出，已绑定席位状态恢复 rejected 绝不残余 running
    const errRevOrch = createOrchestrator({
      runners: [
        {
          id: "dsh-local",
          platform: "dsh",
          async readStations() {
            return {
              runner: "dsh-local",
              platform: "dsh",
              connected: true,
              profile: "d",
              stations: {
                builder: [{ provider: "p", model: "m" }],
                reviewer: [{ provider: "p", model: "m" }],
              },
              models: [],
            }
          },
          async launch(req) {
            if (req.title?.startsWith("review·")) {
              const ref = { sessionKey: "dsh:rev-partial-1", runner: "dsh-local", platform: "dsh", hostSessionId: "rev-partial-1" }
              await req.onBound(ref)
              throw new Error("boom after bind")
            }
            const oRef = { sessionKey: "dsh:err-owner-1", runner: "dsh-local", platform: "dsh", hostSessionId: "err-owner-1" }
            await req.onBound(oRef)
            return { outcome: "accepted", sessionKey: oRef.sessionKey, session: oRef, model: req.model }
          },
          async inspect() { return { state: "unknown" } },
          async cancel() { return { state: "unknown", hostStopRequired: true } },
        },
      ],
      pollInitialMs: 60_000,
      watchdogIntervalMs: 0,
    })
    const errRevRt = createRuntimeTools({ orchestrator: { ...errRevOrch, launchReviewSeats: async (r) => {
      await errRevOrch.launchReviewSeats(r)
      return [] // 空回执触发 NO_REVIEW_SEATS 进 catch
    } } })
    errRevOrch.attachRuntime(errRevRt)
    await errRevRt.executeTool("tw-unit", {
      projectRoot: ws,
      taskId: "t-rev-err",
      action: "add",
      unit: { id: "ur1", kind: "code", title: "rev-err", writeScope: ["src/f1.mjs"] },
    })
    const ruErr = await errRevRt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-rev-err", action: "run", unitId: "ur1" })
    await errRevRt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-rev-err", unitId: "ur1", status: "completed", summary: "ok", changedFiles: ["src/f1.mjs"] },
      { isMember: true, boundAttemptId: ruErr.attemptId, callerSessionKey: ruErr.sessionKey },
    )
    await errRevRt.settleAttempt(ws, "t-rev-err", ruErr.attemptId, { exitedWithoutSubmit: false })
    await assert.rejects(
      () => errRevRt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-rev-err", action: "review", targetUnitIds: ["ur1"], mode: "single" }),
      { code: "NO_REVIEW_SEATS" },
    )
    assert.equal((await readTask(ws, "t-rev-err")).task.sessions["dsh:rev-partial-1"].status, "rejected")
    errRevOrch.close()

    // 3. P1-06: notifyLaunchFinalized 先于 register 到来（乱序）+ settleAttempt 首次抛错自动退避补结算
    const wakesFl = []
    let flSettleCount = 0
    const flCustomOrch = createOrchestrator({
      runners: [
        {
          id: "dsh-local",
          platform: "dsh",
          async readStations() {
            return { runner: "dsh-local", platform: "dsh", connected: true, profile: "d", stations: { builder: [{ provider: "p", model: "m" }] }, models: [] }
          },
          async launch(req) {
            const ref = { sessionKey: "dsh:fl-s1", runner: "dsh-local", platform: "dsh", hostSessionId: "fl-s1" }
            await req.onBound(ref)
            // 先调用 notifyLaunchFinalized，延迟触发 onSettled
            await flCustomOrch.notifyLaunchFinalized(ws, "t-fl2", req.attemptId)
            setTimeout(() => void req.onSettled({ confirmedStopped: true, lastText: "late" }), 10)
            return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
          },
          async inspect() { return { state: "stopped" } },
          async cancel() { return { state: "stopped", hostStopRequired: false } },
        },
      ],
      pollInitialMs: 60_000,
      watchdogIntervalMs: 0,
      onWakeLead: (e) => wakesFl.push(e),
    })
    flCustomOrch.attachRuntime({
      async settleAttempt(pr, tid, aid) {
        flSettleCount += 1
        if (flSettleCount === 1) return { settled: false, pendingLaunch: true }
        if (flSettleCount === 2) throw new Error("transient settle error")
        return { settled: true, attemptId: aid }
      },
    })
    await flCustomOrch.launchOwner({
      projectRoot: ws,
      taskId: "t-fl2",
      attemptId: "att-fl-2",
      unit: { id: "u-fl2", kind: "code", title: "fl2", writeScope: [], contextFiles: [] },
      onBound: async () => {},
    })
    await new Promise((r) => setTimeout(r, 150))
    assert.equal(wakesFl.filter((w) => w.event === "twr-attempt-settled" && w.attemptId === "att-fl-2").length, 1)
    flCustomOrch.close()

    // 4. P1-08 (rejected 回执 + 交叠续派隔离)、P1-09 (cancelling 接管 stillRunning)、P1-15 (unknown / err 保留)
    dshObsState = "running"
    const bMix = await orch.spawnDirectBatch({
      projectRoot: ws,
      leadConversationId: "lead-mix",
      members: [
        { station: "scout", prompt: "cancel-still-running" },
        { station: "scout", prompt: "fail-still-running" },
        { station: "scout", prompt: "resolve-unknown" },
      ],
    })
    const kCancel = bMix.members[0].sessionKey
    const kFail = bMix.members[1].sessionKey
    const kUnk = bMix.members[2].sessionKey

    // 对 m0 发起 cancel(requested -> cancelling)，然后才到 stillRunning
    await orch.queryDirectStatus({ sessionKey: kCancel, action: "cancel" })
    assert.equal((await orch.queryDirectStatus({ sessionKey: kCancel })).status, "cancelling")
    await new Promise((r) => setTimeout(r, 30))

    // 对 m1 / m0 发起停写通知 -> tickPollers：m0 应从 cancelling 结算成 cancelled，m1 必须保留原错误成 failed，m2 已 failed
    assert.equal((await orch.queryDirectStatus({ sessionKey: kUnk })).status, "failed")
    dshObsState = "stopped"
    await orch.tickPollers()
    assert.equal((await orch.queryDirectStatus({ sessionKey: kCancel })).status, "cancelled")
    assert.equal((await orch.queryDirectStatus({ sessionKey: kFail })).status, "failed")
    assert.equal((await orch.queryDirectStatus({ batchId: bMix.batchId, action: "result" })).members[1].error, "orig exec err")

    // m0 rejected(confirmedNotStarted=true) 绝不把正在跑的旧轮标成 failed；交叠续派不互换 poller
    dshObsState = "running"
    const bFu = await orch.spawnDirectBatch({
      projectRoot: ws,
      leadConversationId: "lead-fu-mix",
      members: [{ station: "scout", prompt: "plain-run" }],
    })
    const kFu = bFu.members[0].sessionKey
    nextDshAction = "reject-not-started"
    const rejFu = await orch.followupDirectSession({ sessionKey: kFu, prompt: "will-reject" })
    assert.equal(rejFu.outcome, "rejected")
    assert.equal((await orch.queryDirectStatus({ sessionKey: kFu })).status, "running")

    const ovEntered = new Promise((r) => { overlapEnteredResolve = r })
    nextDshAction = "overlap-slow"
    const slowFuP = orch.followupDirectSession({ sessionKey: kFu, prompt: "slow-fu" })
    await ovEntered
    const fastFuRes = await orch.followupDirectSession({ sessionKey: kFu, prompt: "fast-fu" })
    assert.equal(fastFuRes.ok, true)
    overlapGateResolve()
    const slowFuRes = await slowFuP
    assert.equal(slowFuRes.superseded, true)
    // 验证慢 A 被顶替后，快 B（新轮）正常停写并最终产出结果 done 与 lastText
    dshObsState = "stopped"
    await orch.tickPollers()
    assert.equal((await orch.queryDirectStatus({ sessionKey: kFu })).status, "done")
    assert.equal((await orch.queryDirectStatus({ sessionKey: kFu, action: "result" })).lastText, "快B已停")
  } finally {
    orch.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("收口反例：att-999跨att-1000、热轮询单飞、仅sessionKey不污染作者、退避与主动补结算并发去重、拒执保留旧回调与交叠回滚、取消保留执行错", async () => {
  const { mutateTask } = await import("../runtime/store.mjs")
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-v4-edge5-"))
  await fsp.mkdir(path.join(ws, "src"), { recursive: true })
  await fsp.writeFile(path.join(ws, "src/x.mjs"), "export const x = 1\n", "utf8")

  // 1. P0-01① & ②: att-999 跨 att-1000 缺基线恢复 + 同一热轮询并发 tickPollers() 单飞防旧 idle 误释锁
  let agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 2, assistantCount: 1 }
  let concurrentInspectCount = 0
  let releaseFirstInspect = null
  let firstInspectEnteredResolve = null
  let holdFirstInspect = false
  let agySessCounter = 0

  const hotRaceOrch = createOrchestrator({
    runners: [
      {
        id: "agy-conv",
        platform: "agy",
        async readStations() {
          return { runner: "agy-conv", platform: "agy", connected: true, profile: "agy", stations: { architect: [{ provider: "agy", model: "gemini-2.5-pro", family: "gemini" }] }, models: [] }
        },
        async launch(req) {
          const hid = req.mode === "followup" ? req.sessionRef.hostSessionId : `agy-hr-${++agySessCounter}`
          const ref = { sessionKey: `agy:${hid}`, runner: "agy-conv", platform: "agy", hostSessionId: hid }
          await req.onBound(ref)
          return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
        },
        async inspect() {
          concurrentInspectCount += 1
          if (holdFirstInspect) {
            holdFirstInspect = false
            const g = new Promise((r) => { releaseFirstInspect = r })
            firstInspectEnteredResolve?.()
            await g
            return { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 2, assistantCount: 1 }
          }
          return agyObs
        },
        async cancel() { return { state: "unsupported", hostStopRequired: true } },
      },
    ],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    agyNotStartedTimeoutMs: 60_000,
    watchdogIntervalMs: 0,
  })
  const hotRt = createRuntimeTools({ orchestrator: hotRaceOrch })
  hotRaceOrch.attachRuntime(hotRt)

  try {
    await hotRt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-hr", action: "add", unit: { id: "u-hr", kind: "design", title: "热并发基轮", writeScope: ["src/x.mjs"] } })
    const rHr = await hotRt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-hr", action: "run", unitId: "u-hr" })
    await hotRt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-hr", unitId: "u-hr", status: "completed", summary: "ok", changedFiles: ["src/x.mjs"] },
      { isMember: true, boundAttemptId: rHr.attemptId, callerSessionKey: rHr.sessionKey },
    )
    await hotRaceOrch.tickPollers() // 基轮 stopped (2/1) 停写释锁

    // 续派到 u-hr2 (baseline=2/1)，并发调用两次 tickPollers：严格单飞，仅发起 1 次 inspect，挂起旧 idle (2/1) 返回后绝不释锁
    await hotRt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-hr", action: "add", unit: { id: "u-hr2", kind: "design", title: "热并发续派", writeScope: ["src/x.mjs"] } })
    const rHr2 = await hotRt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-hr", action: "run", unitId: "u-hr2", followupToSessionId: rHr.sessionKey })
    await hotRt.executeTool(
      "tw-submit",
      { projectRoot: ws, taskId: "t-hr", unitId: "u-hr2", status: "completed", summary: "ok2", changedFiles: ["src/x.mjs"] },
      { isMember: true, boundAttemptId: rHr2.attemptId, callerSessionKey: rHr2.sessionKey },
    )
    concurrentInspectCount = 0
    holdFirstInspect = true
    const entered = new Promise((r) => { firstInspectEnteredResolve = r })
    const p1 = hotRaceOrch.tickPollers()
    await entered
    const p2 = hotRaceOrch.tickPollers()
    assert.equal(concurrentInspectCount, 1, "同一热轮询并发调用必复用单飞，严禁并行发第二次 inspect")
    releaseFirstInspect()
    await Promise.all([p1, p2])
    assert.equal((await readTask(ws, "t-hr")).task.writeLeases["u-hr2"].state, "active")

    // att-999 -> att-1000 缺基线跨三位序号冷恢复（绑定完全独立新会话，t.attempts 仅含 att-999 与 att-1000，无 att-001 干扰）
    const crossDigitKey = "agy:agy-cross-digit-only"
    await mutateTask(ws, "t-hr", async (t) => {
      t.sessions[crossDigitKey] = {
        sessionKey: crossDigitKey,
        runner: "agy-conv",
        platform: "agy",
        hostSessionId: "agy-cross-digit-only",
        mode: "managed",
        status: "running",
      }
      t.units["u-1000"] = {
        id: "u-1000",
        kind: "design",
        title: "跨越三位序号",
        writeScope: ["src/x.mjs"],
        contextFiles: [],
        dependsOn: [],
        status: "reviewing",
        authorSessionIds: [crossDigitKey],
        authorModels: [],
        currentAttemptId: "att-1000",
      }
      t.attempts["att-999"] = {
        attemptId: "att-999",
        unitId: "u-hr",
        sessionKey: crossDigitKey,
        role: "owner",
        transportState: "settled",
      }
      t.attempts["att-1000"] = {
        attemptId: "att-1000",
        unitId: "u-1000",
        sessionKey: crossDigitKey,
        role: "owner",
        transportState: "running",
        launchPending: false,
        submittedDigest: "dig-1000",
      }
      t.writeLeases["u-1000"] = { unitId: "u-1000", attemptId: "att-1000", paths: ["src/x.mjs"], state: "active" }
      return { result: null }
    })
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 2, assistantCount: 1 }
    // 即使在缺失 needsProgressProofForSession 的降级 orchestrator 下对账，已识别的历史续派仍必须保守保锁绝不误释
    const legacyNoProofRt = createRuntimeTools({
      orchestrator: {
        async inspectSession() {
          return { state: "stopped", stepCount: 2, assistantCount: 1 }
        },
      },
    })
    await legacyNoProofRt.reconcileTask(ws, "t-hr")
    assert.equal((await readTask(ws, "t-hr")).task.writeLeases["u-1000"].state, "retired_unsafe", "缺失能力接口或 att-999->att-1000 绝不可误释锁")

    // P1-13: 仅传已有作者 sessionKey（不传 session）触发 NON_AUTHOR_VIOLATION，绝不改写原作者 completed 状态
    await mutateTask(ws, "t-hr", async (t) => {
      t.sessions[rHr.sessionKey].status = "completed"
      t.reviews["rev-only-key"] = {
        reviewId: "rev-only-key",
        mode: "single",
        targets: [{ unitId: "u-hr", deliveryId: null }],
        seats: [{ seatId: "seat-1", attemptId: "att-rk", status: "running" }],
      }
      t.attempts["att-rk"] = {
        attemptId: "att-rk",
        unitId: null,
        reviewId: "rev-only-key",
        seatId: "seat-1",
        role: "reviewer",
        transportState: "prepared",
        launchPending: true,
      }
      return { result: null }
    })
    await assert.rejects(() => hotRt.bindAttemptSession(ws, "t-hr", "att-rk", { sessionKey: rHr.sessionKey }), { code: "NON_AUTHOR_VIOLATION" })
    assert.equal((await readTask(ws, "t-hr")).task.sessions[rHr.sessionKey].status, "completed")
  } finally {
    hotRaceOrch.close()
  }

  // 2. P1-06: 并发补结算（退避 50ms 与 notifyLaunchFinalized 85ms 交叠）严格串行且仅唤醒 1 次
  const dupWakes = []
  let sCall = 0
  const dupOrch = createOrchestrator({
    runners: [
      {
        id: "dsh-local",
        platform: "dsh",
        async readStations() {
          return { runner: "dsh-local", platform: "dsh", connected: true, profile: "d", stations: { builder: [{ provider: "p", model: "m" }] }, models: [] }
        },
        async launch(req) {
          const ref = { sessionKey: "dsh:dup-1", runner: "dsh-local", platform: "dsh", hostSessionId: "dup-1" }
          await req.onBound(ref)
          setTimeout(() => void req.onSettled({ confirmedStopped: true, lastText: "done" }), 5)
          return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
        },
        async inspect() { return { state: "stopped" } },
        async cancel() { return { state: "stopped", hostStopRequired: false } },
      },
    ],
    pollInitialMs: 60_000,
    watchdogIntervalMs: 0,
    onWakeLead: (e) => dupWakes.push(e),
  })
  dupOrch.attachRuntime({
    async settleAttempt(pr, tid, aid) {
      sCall += 1
      if (sCall === 1) throw new Error("first transient err")
      if (sCall === 2) {
        await new Promise((r) => setTimeout(r, 85))
        return { settled: true, attemptId: aid }
      }
      return { settled: true, attemptId: aid }
    },
  })
  try {
    await dupOrch.launchOwner({
      projectRoot: ws,
      taskId: "t-dup",
      attemptId: "att-dup-1",
      unit: { id: "u-dup", kind: "code", title: "dup", writeScope: [], contextFiles: [] },
      onBound: async () => {},
    })
    await new Promise((r) => setTimeout(r, 20)) // 第1次抛错并已预约 50ms 退避定时器
    const pActive = dupOrch.notifyLaunchFinalized(ws, "t-dup", "att-dup-1") // 主动补结算进入 85ms 耗时，期间 50ms 退避触发并交叠
    await pActive
    await new Promise((r) => setTimeout(r, 60))
    assert.equal(dupWakes.filter((w) => w.event === "twr-attempt-settled").length, 1, "并发退避与主动补结算严禁重复唤醒")
  } finally {
    dupOrch.close()
  }

  // 3. P1-08 & P1-15: 拒绝回执先消费 bufferedSettlement；交叠续派(慢A+拒执B)恢复轮1 poller；确认取消 stopped 保留 stillRunning 原错
  let runnerMode = "normal"
  let fuOldCb = null
  let fuSlowGateResolve = null
  let fuSlowEnteredResolve = null
  let mixInspect = { state: "running", runState: "RUN_STATE_RUNNING", stepCount: 1, assistantCount: 0 }
  let agyMixCount = 0

  const edgeOrch = createOrchestrator({
    runners: [
      {
        id: "agy-conv",
        platform: "agy",
        async readStations() {
          return { runner: "agy-conv", platform: "agy", connected: true, profile: "a", stations: { architect: [{ provider: "agy", model: "gemini-2.5-pro", family: "gemini" }] }, models: [] }
        },
        async launch(req) {
          if (req.mode === "followup") {
            if (runnerMode === "reject-after-old-cb") {
              await fuOldCb?.()
              return { outcome: "rejected", confirmedNotStarted: true, error: "confirmed rej" }
            }
            if (runnerMode === "slow-a") {
              const g = new Promise((r) => { fuSlowGateResolve = r })
              fuSlowEnteredResolve?.()
              await g
              if (req.prompt === "fast-fu") {
          return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model, needsPolling: true }
        }
        return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model }
            }
            if (runnerMode === "reject-b") {
              return { outcome: "rejected", confirmedNotStarted: true, error: "b rejected" }
            }
            if (req.prompt === "fast-fu") {
          return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model, needsPolling: true }
        }
        return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model }
          }
          const hid = `edge-agy-${++agyMixCount}`
          const ref = { sessionKey: `agy:${hid}`, runner: "agy-conv", platform: "agy", hostSessionId: hid }
          await req.onBound(ref)
          fuOldCb = () => req.onSettled({ confirmedStopped: true, lastText: "拒执窗口保住旧回调" })
          return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
        },
        async inspect() { return mixInspect },
        async cancel() { return { state: "unsupported", hostStopRequired: true } },
      },
      {
        id: "dsh-local",
        platform: "dsh",
        async readStations() {
          return { runner: "dsh-local", platform: "d", connected: true, profile: "d", stations: { scout: [{ provider: "p", model: "m", family: "gpt" }] }, models: [] }
        },
        async launch(req) {
          const ref = { sessionKey: "dsh:cancel-err-1", runner: "dsh-local", platform: "dsh", hostSessionId: "cancel-err-1" }
          await req.onBound(ref)
          setTimeout(() => void req.onSettled({ confirmedStopped: false, stillRunning: true, error: "exec boom" }), 5)
          return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
        },
        async inspect() { return { state: "running" } },
        async cancel() { return { state: "stopped", hostStopRequired: false } },
      },
    ],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    agyNotStartedTimeoutMs: 0,
    watchdogIntervalMs: 0,
  })

  try {
    // 3a. 确认取消 stopped 时保留 stillRunning 原错（绝不清空成 cancelled）
    const bCe = await edgeOrch.spawnDirectBatch({ projectRoot: ws, leadConversationId: "lead-ce", members: [{ station: "scout", prompt: "err-sr" }] })
    const kCe = bCe.members[0].sessionKey
    await new Promise((r) => setTimeout(r, 20))
    await edgeOrch.queryDirectStatus({ sessionKey: kCe, action: "cancel" })
    const ceRes = await edgeOrch.queryDirectStatus({ batchId: bCe.batchId, action: "result" })
    assert.equal(ceRes.members[0].status, "failed")
    assert.equal(ceRes.members[0].error, "exec boom")

    // 3b. 交叠续派(慢A + 拒执B)恢复轮1 poller；随后拒绝窗口抵达旧回调消费 bufferedSettlement
    const b1 = await edgeOrch.spawnDirectBatch({ projectRoot: ws, leadConversationId: "lead-ov", members: [{ station: "architect", prompt: "turn1" }] })
    const k1 = b1.members[0].sessionKey
    await edgeOrch.tickPollers() // 轮1 poller 记录 sawRunning=true
    runnerMode = "slow-a"
    const slowEnt = new Promise((r) => { fuSlowEnteredResolve = r })
    const slowP = edgeOrch.followupDirectSession({ sessionKey: k1, prompt: "slow-a" })
    await slowEnt
    runnerMode = "reject-b"
    const rejB = await edgeOrch.followupDirectSession({ sessionKey: k1, prompt: "rej-b" })
    assert.equal(rejB.outcome, "rejected")
    fuSlowGateResolve()
    const resSlowA = await slowP
    assert.equal(resSlowA.superseded, true)
    // 轮1 poller 仍活着且带 sawRunning=true，宿主 idle 后能正常结案
    mixInspect = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 2, assistantCount: 1, lastReply: "轮1恢复结案" }
    await edgeOrch.tickPollers()
    assert.equal((await edgeOrch.queryDirectStatus({ sessionKey: k1 })).status, "done")
    assert.equal((await edgeOrch.queryDirectStatus({ sessionKey: k1, action: "result" })).lastText, "轮1恢复结案")

    // 3c. 新建会话并在 rejected(confirmedNotStarted) 等待期间触发旧轮回调 -> 必消费 bufferedSettlement
    const b2 = await edgeOrch.spawnDirectBatch({ projectRoot: ws, leadConversationId: "lead-buf", members: [{ station: "architect", prompt: "turn1-buf" }] })
    const k2 = b2.members[0].sessionKey
    runnerMode = "reject-after-old-cb"
    const rejBuf = await edgeOrch.followupDirectSession({ sessionKey: k2, prompt: "rej-buf" })
    assert.equal(rejBuf.outcome, "rejected")
    assert.equal((await edgeOrch.queryDirectStatus({ sessionKey: k2 })).status, "done")
    assert.equal((await edgeOrch.queryDirectStatus({ sessionKey: k2, action: "result" })).lastText, "拒执窗口保住旧回调")

    // 3d. P1-08① & ②: 回滚后单调递增不复用旧轮号(轮1->慢A(2)->拒B(3)回1->C(4)) + 回滚窗口首次 stillRunning 接管不丢失
    let fuSeqCbs = new Map()
    let slowAGate2 = null
    let slowAEntered2 = null
    let srMode2 = "normal"
    let srObs2 = "running"
    let srSeq = 0
    const seqGuardOrch = createOrchestrator({
      runners: [
        {
          id: "dsh-local",
          platform: "dsh",
          async readStations() {
            return { runner: "dsh-local", platform: "d", connected: true, profile: "d", stations: { scout: [{ provider: "p", model: "m", family: "gpt" }] }, models: [] }
          },
          async launch(req) {
            if (req.mode === "followup") {
              if (req.prompt === "slow-a2") {
                fuSeqCbs.set("a", req.onSettled)
                const g = new Promise((r) => { slowAGate2 = r })
                slowAEntered2?.()
                await g
                return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model }
              }
              if (req.prompt === "rej-b2") {
                if (srMode2 === "trigger-sr-in-rollback") {
                  await fuSeqCbs.get("turn1")?.({ confirmedStopped: false, stillRunning: true, lastText: "窗口首次sr" })
                }
                return { outcome: "rejected", confirmedNotStarted: true, error: "b2 rejected" }
              }
              fuSeqCbs.set(req.prompt, req.onSettled)
              return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model }
            }
            const hid = `sg-${++srSeq}`
            const ref = { sessionKey: `dsh:${hid}`, runner: "dsh-local", platform: "dsh", hostSessionId: hid }
            await req.onBound(ref)
            fuSeqCbs.set("turn1", req.onSettled)
            return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
          },
          async inspect() { return { state: srObs2, lastReply: srObs2 === "stopped" ? "恢复轮询终结" : "" } },
          async cancel() { return { state: "requested", hostStopRequired: false } },
        },
      ],
      pollInitialMs: 60_000,
      pollBackoffMs: 60_000,
      watchdogIntervalMs: 0,
    })
    try {
      // ① 单调编号不重用：轮1 -> 慢A(2) -> 拒B(3)回1 -> C(4)；然后让 A 的回调完成，绝不可覆写 C
      const bSg1 = await seqGuardOrch.spawnDirectBatch({ projectRoot: ws, leadConversationId: "lead-sg1", members: [{ station: "scout", prompt: "init" }] })
      const kSg1 = bSg1.members[0].sessionKey
      const entA2 = new Promise((r) => { slowAEntered2 = r })
      const pA2 = seqGuardOrch.followupDirectSession({ sessionKey: kSg1, prompt: "slow-a2" })
      await entA2
      await seqGuardOrch.followupDirectSession({ sessionKey: kSg1, prompt: "rej-b2" }) // 回滚到 1，nextTurnSeq 保持 3
      const resC = await seqGuardOrch.followupDirectSession({ sessionKey: kSg1, prompt: "turn-c" }) // 拿到 4，不复用 2
      assert.equal(resC.ok, true)
      slowAGate2()
      const outA2 = await pA2
      assert.equal(outA2.superseded, true)
      await fuSeqCbs.get("a")({ confirmedStopped: true, lastText: "旧A试图污染C" })
      assert.equal((await seqGuardOrch.queryDirectStatus({ sessionKey: kSg1 })).status, "running", "旧A回调绝不可重用轮号结案或污染C")
      await fuSeqCbs.get("turn-c")({ confirmedStopped: true, lastText: "真正C的结果" })
      assert.equal((await seqGuardOrch.queryDirectStatus({ sessionKey: kSg1, action: "result" })).lastText, "真正C的结果")

      // ② 回滚窗口首次 stillRunning 不丢失：轮1无 poller 时续派并拒执，窗口期间旧轮1首次发 stillRunning:true -> 回滚自动挂 poller 直到停写结案
      srMode2 = "trigger-sr-in-rollback"
      srObs2 = "running"
      const bSg2 = await seqGuardOrch.spawnDirectBatch({ projectRoot: ws, leadConversationId: "lead-sg2", members: [{ station: "scout", prompt: "init2" }] })
      const kSg2 = bSg2.members[0].sessionKey
      const rejSr = await seqGuardOrch.followupDirectSession({ sessionKey: kSg2, prompt: "rej-b2" })
      assert.equal(rejSr.outcome, "rejected")
      assert.equal((await seqGuardOrch.queryDirectStatus({ sessionKey: kSg2 })).status, "running")
      srObs2 = "stopped"
      await seqGuardOrch.tickPollers()
      assert.equal((await seqGuardOrch.queryDirectStatus({ sessionKey: kSg2 })).status, "done")
      assert.equal((await seqGuardOrch.queryDirectStatus({ sessionKey: kSg2, action: "result" })).lastText, "恢复轮询终结")
    } finally {
      seqGuardOrch.close()
    }
  } finally {
    edgeOrch.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("v4.1 收敛：parseModelSpecifier JSON 对象串优先解析与非法字符禁兜底 agy", () => {
  assert.equal(parseModelSpecifier(null), null)
  assert.equal(parseModelSpecifier("   "), null)

  assert.deepEqual(parseModelSpecifier("openai/gpt-5.4@high"), {
    provider: "openai",
    model: "gpt-5.4",
    family: "gpt",
    effort: "high",
  })
  assert.deepEqual(parseModelSpecifier("claude-opus-4-6"), {
    provider: "agy",
    model: "claude-opus-4-6",
    family: "claude",
  })

  // JSON 对象串优先解析（即使 model 内含 @ 也不被 @ 切分破坏）
  assert.deepEqual(parseModelSpecifier('  {"provider":"openai","model":"gpt-5@preview","effort":"medium"}  '), {
    provider: "openai",
    model: "gpt-5@preview",
    family: "gpt",
    effort: "medium",
  })
  assert.deepEqual(parseModelSpecifier({ provider: "anthropic", model: "claude-sonnet-4", effort: "low" }), {
    provider: "anthropic",
    model: "claude-sonnet-4",
    family: "claude",
    effort: "low",
  })

  // 拒绝旧版 tier 与非法 JSON / 数组 / 标量 / 含空白引号括号的非法串
  assert.throws(() => parseModelSpecifier({ tier: "high", provider: "openai", model: "gpt-5" }), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier('{"tier":"high","provider":"openai","model":"gpt-5"}'), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier("tier:high"), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier("{invalid json"), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier('["openai/gpt-5"]'), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier('{"a":1}'), (e) => e.code === "CONFIG_CORRUPT")
  assert.throws(() => parseModelSpecifier(["openai/gpt-5"]), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier("claude opus"), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier("foo'bar"), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier('foo"bar'), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier("foo]bar"), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier("openai/gpt 5"), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier("openai/gpt-5@"), (e) => e.code === "INVALID_PARAMS")
  assert.throws(() => parseModelSpecifier("/gpt-5"), (e) => e.code === "INVALID_PARAMS")
})

function expectedScoutHint(modelLabel) {
  return `只读探索提示：如需派生二级只读子代理辅助检索，优先选用同平台 scout 配置模型 ${modelLabel}；二级子代理仅限只读探索，禁止修改文件、禁止代为交卷，其结果须由你自行核验后再整合。`
}

test("scout 提示：只使用同平台首条配置，且不回落、无工具名、单行", () => {
  const agy = { provider: "agy", model: "flash-test" }
  const dsh = { provider: "provider-a", model: "fast-test", effort: "low" }
  const roster = { stations: { scout: [undefined, {}, agy, dsh, { ...agy, model: "later-agy" }, { ...dsh, model: "later-dsh" }] } }
  for (const [platform, label] of [["agy", "agy/flash-test"], ["dsh", "provider-a/fast-test（effort: low）"]]) {
    const hint = buildScoutSubagentHint({ roster, platform, station: "builder" })
    assert.equal(hint, expectedScoutHint(label))
    assert.doesNotMatch(hint, /[\r\n\u2028\u2029]|invoke_subagent|subagent(?:_fork)?|agent-dispatch/)
    for (const station of ["scout", " ScOuT "]) {
      assert.equal(buildScoutSubagentHint({ roster, platform, station }), "")
    }
  }

  assert.equal(buildScoutSubagentHint(), "")
  assert.equal(buildScoutSubagentHint({ roster, platform: "other", station: "builder" }), "")
  for (const scout of [undefined, [], dsh, [agy]]) {
    assert.equal(buildScoutSubagentHint({
      roster: { stations: { scout, default: [dsh] } }, platform: "dsh",
    }), "", "DSH 不得回落 default 或借用 AGY 配置")
  }
  assert.equal(buildScoutSubagentHint({ roster: { stations: { scout: [dsh] } }, platform: "agy" }), "")
  assert.equal(buildScoutSubagentHint({
    roster: { stations: { scout: [{ ...dsh, model: "fast\ntest" }] } }, platform: "dsh",
  }), expectedScoutHint("provider-a/fast\\u000atest（effort: low）"))
})

test("scout 提示：Owner、审查席和直派复用各自花名册，直派不改写原始请求", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-scout-hint-"))
  const launches = new Map()
  const rosterReads = { dsh: 0, agy: 0 }
  const runners = [
    makeStubRunner({ id: "dsh-local", platform: "dsh", stations: {
      scout: [{ provider: "provider-a", model: "fast-test", effort: "low" }],
      builder: [{ provider: "provider-a", model: "build-test" }],
    } }),
    makeStubRunner({ id: "agy-conv", platform: "agy", stations: {
      scout: [{ provider: "agy", model: "flash-test" }],
    } }),
  ].map((runner) => ({
    ...runner,
    readStations(ctx) {
      rosterReads[runner.platform] += 1
      return runner.readStations(ctx)
    },
    launch(req) {
      launches.set(req.attemptId, { platform: runner.platform, model: req.model, prompt: req.prompt })
      return runner.launch(req)
    },
  }))
  const orch = createOrchestrator({ runners, watchdogIntervalMs: 0 })
  const dshHint = expectedScoutHint("provider-a/fast-test（effort: low）")
  const agyHint = expectedScoutHint("agy/flash-test")
  try {
    const common = { projectRoot: ws, taskId: "t-scout", onBound: async () => {} }
    const rulesRoot = path.join(ws, ".team-work", "rules", "common")
    await fsp.mkdir(rulesRoot, { recursive: true })
    await fsp.writeFile(path.join(rulesRoot, "index.md"), "## 规范\n使用测试规则\n")

    const unit = { id: "u1", kind: "code", title: "测试包", writeScope: ["src/a.mjs"] }
    await orch.launchOwner({ ...common, unit, attemptId: "att-owner" })
    assert.deepEqual(rosterReads, { dsh: 1, agy: 1 })
    const ownerPrompt = launches.get("att-owner").prompt
    const progressGuidance =
      "非阻塞、非答询时不要中途播报进度；调用 tw-submit 返回成功即表示本轮已结束，后续由协调者接管，无需再发消息通知或重复汇报，直接停止工具调用并结束本轮。"
    assert.deepEqual(ownerPrompt.split("\n\n").filter((p) => p.startsWith("只读探索提示：")), [dshHint])
    assert.ok(ownerPrompt.includes(`${progressGuidance}\n\n执行规范:\n### 规范\n使用测试规则\n\n${dshHint}\n\n交付约定：`))
    assert.match(ownerPrompt, /tw-submit 返回成功即代表本轮已结束，后续由协调者接管，无需再发消息通知或重复汇报，直接停止工具调用并结束本轮。/)

    await orch.launchOwner({
      ...common, unit: { ...unit, kind: "research", writeScope: [] }, attemptId: "att-scout",
    })
    assert.doesNotMatch(launches.get("att-scout").prompt, /只读探索提示：/)

    const seats = await orch.launchReviewSeats({
      ...common, reviewId: "rev-1", mode: "single", models: ["provider-b/review-test", "agy/review-other"],
      seats: [{ seatId: "seat-1", attemptId: "att-r1" }, { seatId: "seat-2", attemptId: "att-r2" }],
      targetUnits: [unit],
    })
    assert.deepEqual(rosterReads, { dsh: 3, agy: 3 })
    assert.deepEqual(seats.map((seat) => seat.outcome), ["accepted", "accepted"])
    for (const [id, platform, hint] of [["att-r1", "dsh", dshHint], ["att-r2", "agy", agyHint]]) {
      const launch = launches.get(id)
      assert.equal(launch.platform, platform)
      assert.deepEqual(launch.prompt.split("\n\n").filter((p) => p.startsWith("只读探索提示：")), [hint])
      assert.ok(launch.prompt.includes(`${progressGuidance}\n\n审查规范:\n### 规范\n使用测试规则\n\n${hint}\n\n本席只读，禁止修改文件。\n交卷要求：`))
      assert.match(launch.prompt, /禁止不调 tw-submit 直接退出；tw-submit 返回成功即代表本轮已结束，后续由协调者接管，无需再发消息通知或重复汇报，直接停止工具调用并结束本轮。/)
    }

    const members = Object.freeze([
      { model: "agy/direct-test", prompt: " 原始 AGY 提示\n" },
      { model: "provider-a/direct-test", prompt: "原始 DSH 提示" },
      { station: "scout", prompt: "scout 原文" },
      { station: " Station:scout ", model: "agy/direct-test", prompt: "精确模型覆盖且保留 scout 工位" },
      { station: "builder", model: "agy/direct-test", prompt: "精确模型覆盖且保留 builder 工位" },
      { model: " Station: scout ", prompt: "模型串工位" },
      { station: "builder", model: "station:scout", prompt: "显式 builder 优先" },
    ].map(Object.freeze))
    const batch = await orch.spawnDirectBatch({ projectRoot: ws, members })
    assert.equal(batch.ok, true)
    assert.deepEqual(rosterReads, { dsh: 4, agy: 4 })
    const hints = [agyHint, dshHint, "", "", agyHint, "", dshHint]
    const expectedSelection = [
      ["agy", "direct-test"],
      ["dsh", "direct-test"],
      ["dsh", "fast-test"],
      ["agy", "direct-test"],
      ["agy", "direct-test"],
      ["dsh", "fast-test"],
      ["dsh", "build-test"],
    ]
    for (const [i, member] of members.entries()) {
      const hint = hints[i]
      const launch = launches.get(`${batch.batchId}-m${i + 1}`)
      assert.equal(launch.prompt, hint ? `${member.prompt}\n\n${hint}` : member.prompt)
      assert.equal(launch.platform, expectedSelection[i][0])
      assert.equal(launch.model?.model, expectedSelection[i][1])
    }
    await assert.rejects(
      () => orch.spawnDirectBatch({ projectRoot: ws, members: [{ station: "builder", model: "bad model", prompt: "坏模型不得静默回落" }] }),
      (err) => err?.code === "INVALID_PARAMS",
    )
  } finally {
    orch.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("v4.1 收敛：dispatchFocus 注入、charter.md 双端只读引用、缺失/目录/逃逸及近期审查报告索引", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-v41-charter-"))
  const prompts = []
  const runner = makeStubRunner({
    id: "dsh-local",
    platform: "dsh",
    stations: {
      builder: [{ provider: "provider-a", model: "gpt-5-codex", family: "gpt" }],
      reviewer: [{ provider: "provider-b", model: "claude-opus-4", family: "claude" }],
    },
    onLaunch: async (req) => {
      prompts.push({ title: req.title, prompt: req.prompt })
      const hid = `ch-${prompts.length}`
      const ref = { sessionKey: `dsh:${hid}`, runner: "dsh-local", platform: "dsh", hostSessionId: hid }
      await req.onBound(ref)
      return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
    },
  })
  const orch = createOrchestrator({ runners: [runner], watchdogIntervalMs: 0 })

  try {
    // 1. charter.md 缺失时正常启动，不包含 charter.md
    await orch.launchOwner({
      projectRoot: ws,
      taskId: "t-ch",
      attemptId: "att-1",
      unit: { id: "u1", kind: "code", title: "编码包", focus: "默认目标", writeScope: ["src/a.mjs"], contextFiles: ["README.md"] },
      dispatchFocus: "只修边界校验",
      onBound: async () => {},
    })
    assert.equal(prompts[0].prompt.includes("charter.md"), false)
    assert.ok(prompts[0].prompt.includes("- 本轮聚焦指令: 只修边界校验"))

    // 2. charter.md 为目录（非普通文件）时静默忽略
    await fsp.mkdir(path.join(ws, ".team-work", "tasks", "t-ch", "charter.md"), { recursive: true })
    await orch.launchOwner({
      projectRoot: ws,
      taskId: "t-ch",
      attemptId: "att-2",
      unit: { id: "u1", kind: "code", title: "编码包", focus: "同焦点", writeScope: ["src/a.mjs"] },
      dispatchFocus: "同焦点",
      onBound: async () => {},
    })
    assert.equal(prompts[1].prompt.includes("charter.md"), false)
    assert.equal(prompts[1].prompt.includes("本轮聚焦指令"), false, "dispatchFocus 与 unit.focus 一致时不重复追加")

    // 3. charter.md 为普通文件时，Owner 与新开 Review 开头都注入只读路径，绝不展开正文；新开 Review 附近期报告索引，续派不附
    await fsp.rm(path.join(ws, ".team-work", "tasks", "t-ch", "charter.md"), { recursive: true, force: true })
    await fsp.writeFile(
      path.join(ws, ".team-work", "tasks", "t-ch", "charter.md"),
      "SECRET_CHARTER_BODY_DO_NOT_INLINE",
      "utf8",
    )
    await orch.launchOwner({
      projectRoot: ws,
      taskId: "t-ch",
      attemptId: "att-3",
      unit: { id: "u1", kind: "code", title: "编码包", focus: "F", writeScope: ["src/a.mjs"], contextFiles: ["src/ref.mjs"] },
      onBound: async () => {},
    })
    const ownerIdxCharter = prompts[2].prompt.indexOf("- .team-work/tasks/t-ch/charter.md")
    const ownerIdxRef = prompts[2].prompt.indexOf("- src/ref.mjs")
    assert.ok(ownerIdxCharter > 0 && ownerIdxRef > ownerIdxCharter, "charter.md 应插在参考文件段开头")
    assert.equal(prompts[2].prompt.includes("SECRET_CHARTER_BODY_DO_NOT_INLINE"), false, "绝不展开 charter.md 全文")

    await orch.launchReviewSeats({
      projectRoot: ws,
      taskId: "t-ch",
      reviewId: "rev-1",
      mode: "single",
      targets: [{ unitId: "u1", deliveryId: "del-1" }],
      targetUnits: [{ id: "u1", title: "编码包" }],
      contextFiles: ["docs/design.md"],
      recentReviewReports: [
        { reviewId: "rev-0", seatId: "seat-1", verdict: "changes_requested", reportPath: ".team-work/tasks/t-ch/reports/rpt-att-0.md", unitIds: ["u1"] },
      ],
      seats: [
        { seatId: "seat-1", attemptId: "att-r1" },
        {
          seatId: "seat-2",
          attemptId: "att-r2",
          followupSession: {
            sessionKey: "dsh:old-r2",
            hostSessionId: "old-r2",
            runner: "dsh-local",
            platform: "dsh",
            model: "provider-b/claude-opus-4",
          },
        },
      ],
      onBound: async () => {},
    })
    const newSeatPrompt = prompts.find((p) => p.title.includes("seat-1")).prompt
    const fuSeatPrompt = prompts.find((p) => p.title.includes("seat-2")).prompt
    assert.ok(newSeatPrompt.indexOf("- .team-work/tasks/t-ch/charter.md") < newSeatPrompt.indexOf("- docs/design.md"))
    assert.equal(newSeatPrompt.includes("SECRET_CHARTER_BODY_DO_NOT_INLINE"), false)
    assert.ok(newSeatPrompt.includes("rpt-att-0.md") && newSeatPrompt.includes("changes_requested"))
    assert.ok(fuSeatPrompt.includes("- .team-work/tasks/t-ch/charter.md"))
    assert.equal(fuSeatPrompt.includes("近期历史审查报告路径索引"), false, "复审续派席位不附历史审查报告索引")

    // 4. 符号链接逃逸拦截：双端均抛 ARTIFACT_PATH_ESCAPE 且不启动 Runner
    const launchCountBeforeEscape = prompts.length
    const outsideFile = path.join(ws, "outside.md")
    await fsp.writeFile(outsideFile, "outside", "utf8")
    await fsp.rm(path.join(ws, ".team-work", "tasks", "t-ch", "charter.md"))
    await fsp.symlink(outsideFile, path.join(ws, ".team-work", "tasks", "t-ch", "charter.md"))

    await assert.rejects(
      () =>
        orch.launchOwner({
          projectRoot: ws,
          taskId: "t-ch",
          attemptId: "att-esc-1",
          unit: { id: "u1", kind: "code", title: "逃逸", writeScope: ["src/a.mjs"] },
          onBound: async () => {},
        }),
      (e) => e.code === "ARTIFACT_PATH_ESCAPE" && e.confirmedNotStarted === true,
    )
    await assert.rejects(
      () =>
        orch.launchReviewSeats({
          projectRoot: ws,
          taskId: "t-ch",
          reviewId: "rev-esc",
          mode: "single",
          targets: [{ unitId: "u1", deliveryId: "del-1" }],
          targetUnits: [{ id: "u1", title: "逃逸" }],
          seats: [{ seatId: "seat-1", attemptId: "att-esc-2" }],
          onBound: async () => {},
        }),
      (e) => e.code === "ARTIFACT_PATH_ESCAPE" && e.confirmedNotStarted === true,
    )
    assert.equal(prompts.length, launchCountBeforeEscape)
  } finally {
    orch.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("终审复验只下发定向指令，错题本区分冻结交付、包摘要和外置报告", async (t) => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-review-prompt-"))
  t.after(() => fsp.rm(ws, { recursive: true, force: true }))
  const reportDir = "reports"
  const reviewReport = `${reportDir}/review.md`
  const deliveryReport = `${reportDir}/delivery.md`
  await fsp.mkdir(path.join(ws, reportDir))
  await fsp.writeFile(path.join(ws, reviewReport), "REVIEW_REPORT_BODY_NOT_INLINE")
  await fsp.writeFile(path.join(ws, deliveryReport), "DELIVERY_REPORT_BODY_NOT_INLINE")
  const launches = []
  const runner = makeStubRunner({
    id: "dsh-local",
    platform: "dsh",
    stations: { expert: [{ provider: "test-provider", model: "expert-test" }] },
    async onLaunch(req) {
      launches.push(req)
      const session = { sessionKey: "dsh:review-test", hostSessionId: "review-test", runner: "dsh-local", platform: "dsh" }
      await req.onBound(session)
      return { outcome: "accepted", sessionKey: session.sessionKey, session, model: req.model }
    },
  })
  const orch = createOrchestrator({ runners: [runner], watchdogIntervalMs: 0 })
  t.after(() => orch.close())

  const latestSummary = "返工尝试阻塞，沿用最近一次交卷"
  const [seat] = await orch.launchReviewSeats({
    projectRoot: ws, taskId: "t-recheck", reviewId: "rev-2", mode: "final_expert",
    seats: [{ seatId: "seat-1", attemptId: "att-7" }],
    targets: [
      { unitId: "u-edit", deliveryId: "del-8" },
      { unitId: "u-keep", deliveryId: "del-2" },
      { unitId: "u-new", deliveryId: "del-9" },
    ],
    targetUnits: [
      { id: "u-edit", title: "修复包", latestDeliveryId: "del-10", latestSummary },
      { id: "u-keep", title: "未变更包" },
      { id: "u-new", title: "新增包" },
    ],
    recheckContext: {
      anchorReviewId: "rev-1", mode: "final_expert",
      blockingSeats: [
        { seatId: "seat-3", severityCounts: { p0: 1, p1: 2, p2: 3 }, summary: "跨包错误", affectedUnitIds: ["u-edit", "u-keep"], reportPath: reviewReport },
        { seatId: "seat-4", severityCounts: { p0: 0, p1: 1, p2: 0 }, summary: "缺路径席位", affectedUnitIds: ["u-edit"], reportPath: null },
        { seatId: "seat-5", severityCounts: { p0: 0, p1: 1, p2: 0 }, summary: "空路径席位", affectedUnitIds: ["u-edit"], reportPath: " " },
      ],
      unitChanges: [
        { unitId: "u-edit", kind: "updated", fromDeliveryId: "del-1", toDeliveryId: "del-8", changedFiles: ["src/earlier.mjs", "src/latest.mjs"], reportPath: deliveryReport, summary: latestSummary },
        { unitId: "u-keep", kind: "unchanged", fromDeliveryId: "del-2", toDeliveryId: "del-2", changedFiles: [], reportPath: "" },
        { unitId: "u-new", kind: "new_unit", fromDeliveryId: null, toDeliveryId: "del-9", changedFiles: ["src/new.mjs"] },
      ],
    },
    onBound: async () => {},
  })
  assert.equal(seat.outcome, "accepted")
  assert.equal(launches.length, 1)
  const { prompt } = launches[0]
  assert.match(prompt, /逐项核对打回项、期间修改及新增包，验证直接影响和二阶回归；不重扫无关旧问题/)
  assert.match(prompt, /仅原阻塞未解、真实回归或新实质红线可打回，其余单列不返工/)
  assert.match(prompt, /复审新增 P1 须标清原阻塞未闭环 \/ 相对上版真实回归 \/ 此前漏检的实质红线 \/ 来源未证实及依据：基于当前会话已读记录或已有提交可证实相邻两版差异时才归因，缺上版直接证据时直接标来源未证实，不强行回溯全库历史或凭记忆还原旧版/)
  assert.match(prompt, /不得仅凭原始基线正常而当前失败就归因于本轮补丁/)
  assert.doesNotMatch(prompt, /端到端核验跨包接口|全部已交卷包的冻结交付|全部已结案包/)
  assert.match(prompt, /独立非作者审查席位/)
  assert.match(prompt, /必须调用 tw-submit.*禁止改动业务源码/)
  assert.match(prompt, /unitId=u-edit \(deliveryId=del-8\): 修复包 \| 包最近状态摘要（非该交付报告摘要）: 返工尝试阻塞/)
  assert.match(prompt, /unitId=u-keep \(deliveryId=del-2\)/)
  assert.match(prompt, /unitId=u-new \(deliveryId=del-9\)/)
  const [section] = prompt.split("\n\n").filter((block) => block.startsWith("上轮打回错题本与期间变更"))
  assert.match(section, /^上轮打回错题本与期间变更（历史打回仅供核对修复闭环，不代表当前有效审批）:/)
  assert.match(section, /anchorReviewId=rev-1/)
  assert.match(section, /seatId=seat-3.*severityCounts=.*p0.*1.*p1.*2.*p2.*3.*summary: 跨包错误.*affectedUnitIds=u-edit, u-keep/)
  assert.match(section, /seatId=seat-4.*缺路径席位/)
  assert.match(section, /seatId=seat-5.*空路径席位/)
  assert.match(section, /unitId=u-edit.*updated.*del-1 -> del-8.*changedFiles=src\/earlier.mjs, src\/latest.mjs/)
  assert.match(section, /unitId=u-keep.*unchanged.*未变更/)
  assert.match(section, /unitId=u-new.*new_unit.*首审包.*del-9.*changedFiles=src\/new.mjs/)
  assert.match(section, /reportPath=reports\/delivery\.md\n\s+包最近状态摘要（非该交付报告摘要）: 返工尝试阻塞/)
  assert.deepEqual([...section.matchAll(/reportPath=([^\n]*)/g)].map((match) => match[1]), [reviewReport, deliveryReport])
  assert.doesNotMatch(prompt, /REVIEW_REPORT_BODY_NOT_INLINE|DELIVERY_REPORT_BODY_NOT_INLINE/)
})

test("专家只裁冻结的正式对象，基线和已接受风险不因无错题而重审", async (t) => {
  const launches = []
  const runner = makeStubRunner({
    id: "dsh-local", platform: "dsh",
    stations: { expert: [{ provider: "test-provider", model: "expert-test" }] },
  })
  const orch = createOrchestrator({
    runners: [{ ...runner, launch(req) { launches.push(req); return runner.launch(req) } }],
    watchdogIntervalMs: 0,
  })
  t.after(() => orch.close())
  const frozen = {
    projectRoot: os.tmpdir(), taskId: "t-adjudication", mode: "final_expert",
    targets: [
      { unitId: "u-old", deliveryId: "del-1" },
      { unitId: "u-risk", deliveryId: "del-2" },
      { unitId: "u-new", deliveryId: "del-3" },
    ],
    targetUnits: [
      { id: "u-old", title: "已通过包" }, { id: "u-risk", title: "带风险包" }, { id: "u-new", title: "新增包" },
    ],
    adjudicationReports: [
      {
        reviewId: "rev-formal", seatId: "seat-1", attemptId: "att-upstream", submittedRevision: 8,
        verdict: "changes_requested", severityCounts: { p0: 0, p1: 1, p2: 0 }, summary: "正式技术结论",
        unitIds: ["u-new"], targets: [{ unitId: "u-new", deliveryId: "del-3" }],
        reportPath: "reports/formal.md", reportDigest: "frozen-digest", reportAvailable: false,
        reportMarkdown: "DO_NOT_INLINE_FORMAL_BODY",
      },
      { reviewId: "rev-no-path", seatId: "seat-2", verdict: "approved", summary: "只有登记结论" },
    ],
    recentReviewReports: Array.from({ length: 6 }, (_, idx) => ({
      reviewId: `rev-history-${idx + 1}`, seatId: "seat-1", reportPath: `reports/history-${idx + 1}.md`,
    })),
    baselineReviewId: "rev-baseline", baselineUnitIds: ["u-old"], focusUnitIds: ["u-new"],
    acceptedRiskItems: [{ unitId: "u-risk", deliveryId: "del-2", reviewId: "rev-risk", reason: "已接受的恢复成本" }],
    onBound: async () => {},
  }
  const launch = async (reviewId, extra, followupSession) => {
    const [result] = await orch.launchReviewSeats({
      ...frozen, ...extra, reviewId,
      seats: [{ seatId: "seat-1", attemptId: `att-${reviewId}`, followupSession }],
    })
    assert.equal(result.outcome, "accepted")
    return result.session
  }
  const first = await launch("rev-incremental")
  const { prompt: cold } = launches.at(-1)
  assert.match(cold, /增量核验.*聚焦新增、改版/)
  assert.match(cold, /已通过基线来源: rev-baseline\n- 已通过基线，无需重审: u-old\n- 本轮重点包: u-new/)
  assert.match(cold, /已接受风险项（仅作只读上下文，未改版不重复审查或打回[^\n]*\n- unitId=u-risk .*deliveryId=del-2 .*reviewId=rev-risk .*已接受的恢复成本/)
  assert.match(cold, /unitId=u-risk \(deliveryId=del-2\)/)
  assert.doesNotMatch(cold, /端到端核验跨包接口|本轮全部冻结交付|DO_NOT_INLINE_FORMAL_BODY|history-6\.md/)
  const formal = cold.split("\n\n").find((block) => block.startsWith("正式裁决对象"))
  assert.match(formal, /先裁决.*技术结论、证据与分级，再核.*重大漏项/)
  assert.match(formal, /\[rev-formal\/seat-1\].*attemptId=att-upstream.*submittedRevision=8.*verdict=changes_requested.*severityCounts=.*"p1":1.*targets=u-new\/del-3.*reportPath=reports\/formal\.md.*reportDigest=frozen-digest.*原报告证据不可用.*正式技术结论/)
  assert.match(formal, /\[rev-no-path\/seat-2\].*verdict=approved.*无外置报告.*只有登记结论/)
  assert.doesNotMatch(formal, /rev-history-|reportPath=undefined/)
  const index = cold.split("\n\n").find((block) => block.startsWith("近期历史审查报告路径索引"))
  assert.equal([...index.matchAll(/reportPath=/g)].length, 5)
  assert.doesNotMatch(index, /rev-formal|rev-no-path/)

  await launch("rev-recheck", {
    recheckContext: { anchorReviewId: "rev-incremental", blockingSeats: [], unitChanges: [] },
  }, first)
  const { prompt: continued, mode } = launches.at(-1)
  assert.equal(mode, "followup")
  assert.match(continued, /定向复验.*逐项核对打回项/)
  assert.match(continued, /anchorReviewId=rev-incremental/)
  assert.match(continued, /已通过基线，无需重审: u-old/)
  assert.match(continued, /已接受风险项（仅作只读上下文/)
  assert.ok(continued.includes(formal))
  assert.doesNotMatch(continued, /近期历史审查报告路径索引|端到端核验跨包接口|本轮全部冻结交付|增量核验/)

  await launch("rev-local", { mode: "expert", baselineReviewId: null, baselineUnitIds: [], acceptedRiskItems: [] })
  const { prompt: local } = launches.at(-1)
  assert.ok(local.includes(formal))
  assert.doesNotMatch(local, /最终全局专家终审/)

  await launch("rev-risk-only", { baselineReviewId: null, baselineUnitIds: [], acceptedRiskItems: frozen.acceptedRiskItems })
  const { prompt: riskOnly } = launches.at(-1)
  assert.match(riskOnly, /增量核验[\s\S]*已接受风险项（仅作只读上下文/)
  assert.doesNotMatch(riskOnly, /端到端核验跨包接口|已通过基线来源/)
})

test("审查节点单席报告写界及绑定、原生回调和轮询唤醒保留节点身份", async (t) => {
  const launches = new Map()
  const bindings = []
  const wakes = []
  const runner = makeStubRunner({
    id: "dsh-local", platform: "dsh",
    stations: {
      expert: [{ provider: "test-provider", model: "expert-test" }],
      reviewer: [{ provider: "test-provider", model: "reviewer-test" }],
    },
    onInspect: () => ({ state: "stopped" }),
  })
  const orch = createOrchestrator({
    runners: [{ ...runner, async launch(req) {
      launches.set(req.attemptId, req)
      return { ...await runner.launch(req), needsPolling: req.attemptId === "poll" }
    } }],
    watchdogIntervalMs: 0, onSessionBound: (event) => bindings.push(event), onWakeLead: (event) => wakes.push(event),
  })
  orch.attachRuntime({ settleAttempt: async () => ({ settled: true, submitted: true }) })
  t.after(async () => { orch.close(); await orch.drain() })
  const bound = []
  const launch = (req) => orch.launchReviewSeats({
    projectRoot: os.tmpdir(), taskId: "t-node", mode: "expert", onBound: (event) => bound.push(event), ...req,
  })
  const seats = (id) => [{ seatId: "seat-1", attemptId: id }]
  const [writer] = await launch({ reviewId: "rev-write", nodeId: "review-write", writeScope: ["reports/REVIEW.md"], seats: seats("native") })
  const [reader] = await launch({ reviewId: "rev-read", nodeId: "review-read", writeScope: [], seats: seats("poll"), mode: "single" })
  const [legacy] = await launch({ reviewId: "rev-legacy", seats: seats("legacy") })
  assert.deepEqual([writer.outcome, reader.outcome, legacy.outcome], ["accepted", "accepted", "accepted"])
  assert.match(launches.get("native").prompt, /^- 审查节点: review-write（拓扑节点标识；tw-submit 请传 reviewId，勿传 unitId）$/m)
  assert.doesNotMatch(launches.get("native").prompt, /^- unitId: review-write/m)
  assert.match(launches.get("native").prompt, /获批单席写报告：仅可在明确可写范围 \(writeScope\) 内写报告（reports\/REVIEW\.md），交卷时以 changedFiles 如实申报/)
  assert.match(launches.get("native").prompt, /必须调用 tw-submit.*reviewId="rev-write".*summary, changedFiles, reportPath 或 reportMarkdown.*禁止改动业务源码/)
  assert.match(launches.get("native").prompt, /勿传 unitId。status="completed" 时必传顶层 JSON 字段 verdict="approved"\|"changes_requested"（仅写在报告正文里无效）.*缺失无法完成审查时传 status="blocked"（不传 verdict）/)
  for (const id of ["poll", "legacy"]) {
    assert.match(launches.get(id).prompt, /本席只读，禁止修改文件/)
    assert.doesNotMatch(launches.get(id).prompt, /获批单席写报告|changedFiles|reports\/REVIEW\.md/)
  }
  assert.doesNotMatch(launches.get("legacy").prompt, /审查节点/)
  assert.deepEqual(bound.map(({ attemptId, unitId }) => [attemptId, unitId]), [
    ["native", "review-write"], ["poll", "review-read"], ["legacy", undefined],
  ])
  const identities = [
    ["native", "review-write", "rev-write", "expert"],
    ["poll", "review-read", "rev-read", "reviewer"],
    ["legacy", undefined, "rev-legacy", "expert"],
  ]
  const identity = ({ attemptId, unitId, reviewId, role }) => [attemptId, unitId, reviewId, role]
  assert.deepEqual(bindings.map(identity), identities)
  assert.deepEqual(bindings.map(({ seatId }) => seatId), ["seat-1", "seat-1", "seat-1"])
  await launches.get("native").onSettled({ confirmedStopped: true })
  await orch.tickPollers()
  await launches.get("legacy").onSettled({ confirmedStopped: false })
  assert.deepEqual(wakes.map(identity), [...identities.slice(0, 2), ["legacy", null, "rev-legacy", "expert"]])
  assert.deepEqual(wakes.map(({ event }) => event), ["twr-attempt-settled", "twr-attempt-settled", "twr-attempt-unobserved"])
})

test("三种审查模式：复验错题本随锚点注入，近期报告索引仅随新席注入", async (t) => {
  for (const mode of ["single", "expert", "final_expert"]) {
    for (const anchored of [false, true]) {
      await t.test(`${mode} / ${anchored ? "有锚点" : "无锚点"}`, async (scenario) => {
        const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-review-matrix-"))
        const launched = []
        const roleModel = mode === "single" ? "review-test" : "expert-test"
        const runner = makeStubRunner({
          id: "dsh-local",
          platform: "dsh",
          stations: {
            builder: [{ provider: "test-provider", model: "build-test" }],
            architect: [{ provider: "test-provider", model: "architect-test" }],
            reviewer: [{ provider: "test-provider", model: "review-test" }],
            expert: [{ provider: "test-provider", model: "expert-test" }],
          },
          async onLaunch(req) {
            launched.push(req)
            const hostSessionId = req.sessionRef?.hostSessionId ?? `stub-${req.attemptId}`
            const session = { sessionKey: `dsh:${hostSessionId}`, hostSessionId, runner: "dsh-local", platform: "dsh" }
            await req.onBound(session)
            return { outcome: "accepted", sessionKey: session.sessionKey, session, model: req.model }
          },
        })
        const orch = createOrchestrator({
          runners: [runner], watchdogIntervalMs: 0,
          rulesDirs: { packageRulesDir: fileURLToPath(new URL("../rules/", import.meta.url)) },
        })
        scenario.after(async () => {
          orch.close()
          await fsp.rm(ws, { recursive: true, force: true })
        })
        const runtime = createRuntimeTools({ orchestrator: orch })
        orch.attachRuntime(runtime)
        const invoke = (name, args, ctx) => runtime.executeTool(name, { projectRoot: ws, taskId: "t-matrix", ...args }, ctx)
        const member = ({ attemptId, sessionKey }) => ({ isMember: true, boundAttemptId: attemptId, callerSessionKey: sessionKey })
        const dispatch = (options = {}) => invoke("tw-dispatch", {
          action: "review", mode, targetUnitIds: ["u1"], ...(mode === "expert" ? { reason: "测试局部裁决" } : {}), ...options,
        })
         const kind = mode === "single" && !anchored ? "design" : "code"
         await invoke("tw-unit", { action: "add", unit: { id: "u1", kind, title: "矩阵测试包", writeScope: ["source.mjs"] } })
        const owner = await invoke("tw-dispatch", { action: "run", unitId: "u1" })
        const ownerPrompt = launched.at(-1).prompt
        const expectedProgressGuidance =
          "非阻塞、非答询时不要中途播报进度；调用 tw-submit 返回成功即表示本轮已结束，后续由协调者接管，无需再发消息通知或重复汇报，直接停止工具调用并结束本轮。"
        assert.match(ownerPrompt, /非阻塞、非答询时不要中途播报进度；调用 tw-submit 返回成功即表示本轮已结束[\s\S]*执行规范:[\s\S]*交付约定：完成后必须调用 tw-submit[\s\S]*直接停止工具调用并结束本轮。/)
        assert.equal(ownerPrompt.split(expectedProgressGuidance).length, 2)
         await invoke("tw-submit", { unitId: "u1", status: "completed", changedFiles: [], summary: "交付状态标记" }, member(owner))
         await launched.at(-1).onSettled({ confirmedStopped: true })

         const escalated = mode === "expert" && !anchored
         if (escalated) for (let i = 0; i < 2; i++) {
           const { review } = await dispatch({ mode: "single", fresh: true })
           await invoke("tw-submit", { reviewId: review.reviewId, status: "completed", verdict: "changes_requested",
             severityCounts: { p1: 1 }, summary: "普通审查尚未收敛" }, member(review.seats[0]))
           await launched.at(-1).onSettled({ confirmedStopped: true })
         }
         const { review: previous } = await dispatch(escalated ? { reason: undefined } : {})
         const previousSeat = previous.seats[0]
         if (escalated) assert.match(launched.at(-1).prompt, /普通审查已满 2\/2 轮未收敛升级.*第 1\/2 轮[\s\S]*唯一推荐修法[\s\S]*最小可验证验收条件/)
         if (kind === "design") {
           assert.match(launched.at(-1).prompt, /评审前置 `design` 方案时聚焦需求必达项、单向门决策与模块接缝/)
           assert.doesNotMatch(launched.at(-1).prompt, /专家工作流破局与出口契约/)
         }
        if (mode === "final_expert") {
          assert.match(launched.at(-1).prompt, /最终全局专家终审的首审.*本轮全部冻结交付，端到端核验跨包接口/)
        }
        await invoke("tw-submit", {
          reviewId: previous.reviewId, status: "completed",
          verdict: anchored ? "changes_requested" : "approved",
          severityCounts: { p0: 0, p1: anchored ? 1 : 0, p2: 0 },
          affectedUnitIds: anchored ? ["u1"] : [],
          summary: anchored ? "上轮阻塞标记" : "上轮批准标记",
          reportMarkdown: "MATRIX_HISTORY_REPORT_BODY_NOT_INLINE",
        }, member(previousSeat))
         await launched.at(-1).onSettled({ confirmedStopped: true })

         const incremental = mode === "final_expert" && !anchored
         if (incremental) {
           await invoke("tw-unit", { action: "add", unit: { id: "u2", kind: "code", title: "增量包" } })
           const additional = await invoke("tw-dispatch", { action: "run", unitId: "u2" })
           await invoke("tw-submit", { unitId: "u2", status: "completed", summary: "增量交付" }, member(additional))
           await launched.at(-1).onSettled({ confirmedStopped: true })
         }

         // 先试 fresh：此时原席已交卷且可续派，不能靠原席忙碌得到新会话。
        for (const [label, options, isFollowup] of [
          ["fresh 强制新开", { fresh: true }, false],
          ["显式模型新开", { models: [`test-provider/${roleModel}`] }, false],
          ["原席续派", { followupReviewId: previous.reviewId }, true],
        ]) {
          await scenario.test(label, async () => {
            const before = launched.length
             const { review } = await dispatch(incremental ? { ...options, targetUnitIds: ["u1", "u2"] } : options)
            assert.equal(launched.length, before + 1)
            const { prompt, mode: launchMode, onSettled } = launched.at(-1)
            // 本轮只采集提示，不产生技术结论；先交卷结算，既释放在途预占，也保留原锚点或基线。
            await invoke("tw-submit", {
              reviewId: review.reviewId, status: "blocked", summary: "提示词采集完成，未准备本轮复核材料",
            }, member(review.seats[0]))
            await onSettled({ confirmedStopped: true })
            assert.equal(launchMode, isFollowup ? "followup" : "new")
            assert.equal(review.seats[0].sessionKey === previousSeat.sessionKey, isFollowup)
            assert.equal(prompt.includes("近期历史审查报告路径索引"), !isFollowup)
            assert.equal(prompt.includes("上轮打回错题本与期间变更"), anchored)
            assert.equal(prompt.includes(`anchorReviewId=${previous.reviewId}`), anchored)
            assert.equal(prompt.includes("上轮阻塞标记"), anchored)
             assert.match(prompt, new RegExp(`审查目标包:\n- unitId=u1 \\(deliveryId=[^,]+, kind=${kind}\\): 矩阵测试包`))
            assert.match(prompt, /包最近状态摘要（非该交付报告摘要）: 交付状态标记/)
            assert.match(prompt, /非阻塞、非答询时不要中途播报进度；调用 tw-submit 返回成功即表示本轮已结束[\s\S]*审查规范:[\s\S]*交卷要求：完成核验后必须调用 tw-submit[\s\S]*直接停止工具调用并结束本轮。/)
            assert.equal(prompt.split(expectedProgressGuidance).length, 2)
            assert.doesNotMatch(prompt, /MATRIX_HISTORY_REPORT_BODY_NOT_INLINE|全部已结案包/)
            assert.doesNotMatch(prompt, /端到端核验跨包接口/)
            assert.equal(prompt.includes("最终全局专家终审的增量核验"), mode === "final_expert" && !anchored)
             assert.equal(prompt.includes("逐项核对打回项、期间修改及新增包"), mode === "final_expert" && anchored)
             assert.equal(prompt.includes("专家工作流破局与出口契约"), mode !== "single")
             if (mode !== "single") assert.match(prompt, anchored ? /第 2\/2 轮.*硬停/ : /第 1\/2 轮/)
            if (mode === "final_expert") {
              assert.match(prompt, /审查规范:[\s\S]*先裁正式对象，再核重大漏项[\s\S]*不因没有错题本而重扫[\s\S]*触发概率 × 实际影响 × 可恢复性 × 修复成本/)
              if (!anchored) {
                 assert.ok(prompt.includes(`已通过基线来源: ${previous.reviewId}\n- 已通过基线，无需重审: u1`))
                 assert.match(prompt, /本轮重点包: u2/)
                assert.doesNotMatch(prompt, /^正式裁决对象/m, "近期索引不能填补空缺的正式裁决对象")
              } else assert.doesNotMatch(prompt, /从零独立核验/)
            }
          })
        }
      })
    }
  }
})

test("联合专家走真实渲染：独立锚点冷开和续派都保留，首末混合按包打回", async (t) => {
  for (const bothAnchored of [true, false]) await t.test(bothAnchored ? "双末轮双锚点" : "首末轮混合", async (scenario) => {
    const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-expert-joint-"))
    const launched = []
    const runner = makeStubRunner({
      id: "dsh-local", platform: "dsh",
      stations: {
        builder: [{ provider: "fixture", model: "build-fixture" }],
        expert: [{ provider: "fixture", model: "expert-fixture" }],
      },
      async onLaunch(req) {
        launched.push(req)
        const hostSessionId = req.sessionRef?.hostSessionId ?? `stub-${req.attemptId}`
        const session = { sessionKey: `dsh:${hostSessionId}`, hostSessionId, runner: "dsh-local", platform: "dsh" }
        await req.onBound(session)
        return { outcome: "accepted", sessionKey: session.sessionKey, session, model: req.model }
      },
    })
    const orch = createOrchestrator({ runners: [runner], watchdogIntervalMs: 0,
      rulesDirs: { packageRulesDir: fileURLToPath(new URL("../rules/", import.meta.url)) } })
    const runtime = createRuntimeTools({ orchestrator: orch })
    orch.attachRuntime(runtime)
    scenario.after(async () => { orch.close(); await fsp.rm(ws, { recursive: true, force: true }) })
    const taskId = "joint-expert"
    const invoke = (name, args, ctx) => runtime.executeTool(name, { projectRoot: ws, taskId, ...args }, ctx)
    const member = ({ attemptId, sessionKey }) => ({ isMember: true, boundAttemptId: attemptId, callerSessionKey: sessionKey })
    const settle = () => launched.at(-1).onSettled({ confirmedStopped: true })
    const run = (unitId) => invoke("tw-dispatch", { action: "run", unitId })
    const rel = `.team-work/tasks/${taskId}/charter.md`
    await invoke("tw-unit", { action: "add", unit: { id: "a", writeScope: ["a.mjs"] } })
    await fsp.writeFile(path.join(ws, rel), "# 测试任务宪章\n")
    await invoke("tw-unit", { action: "add", unit: { id: "b", writeScope: ["b.mjs"], contextFiles: [rel] } })
    const deliver = async (unitId, text) => {
      const owner = await run(unitId)
      await fsp.writeFile(path.join(ws, `${unitId}.mjs`), text)
      await invoke("tw-submit", { unitId, status: "completed", changedFiles: [`${unitId}.mjs`], summary: `交付 ${unitId}` }, member(owner))
      await settle()
    }
    const submit = async (review, args) => {
      await invoke("tw-submit", { reviewId: review.reviewId, status: "completed", ...args }, member(review.seats[0]))
      await settle()
    }
    const anchors = []
    for (const unitId of ["a", "b"]) {
      await deliver(unitId, "// 首版\n")
      if (unitId === "b" && !bothAnchored) break
      const { review } = await invoke("tw-dispatch", { action: "review", mode: "expert", targetUnitIds: [unitId], reason: "核验边界" })
      await submit(review, { verdict: "changes_requested", severityCounts: { p1: 1 }, affectedUnitIds: [unitId],
        summary: `打回 ${unitId}`, reportMarkdown: `# 报告 ${unitId}` })
      const { task } = await readTask(ws, taskId)
      anchors.push({ unitId, reviewId: review.reviewId, reportPath: task.reviews[review.reviewId].seats[0].reportPath })
      await deliver(unitId, "// 修订\n")
    }
    if (bothAnchored) {
      for (const fresh of [false, true]) {
        const { review } = await invoke("tw-dispatch", { action: "review", mode: "final_expert", fresh })
        const { prompt, mode } = launched.at(-1)
        assert.equal(mode, fresh ? "new" : "followup")
        if (!fresh) assert.equal(review.followupFromReviewId, anchors[1].reviewId)
        assert.equal(prompt.split(rel).length, 2, "宪章与继承参考文件同路径仅写一次")
        assert.match(prompt, /第 2\/2 轮专家复审.*硬停/)
        for (const { unitId, reviewId, reportPath } of anchors) {
          assert.ok(prompt.includes(`anchorReviewId=${reviewId}（关联重点包: ${unitId}）`))
          assert.ok(prompt.includes(`summary: 打回 ${unitId}`))
          assert.ok(prompt.includes(`reportPath=${reportPath}`))
          assert.match(prompt, new RegExp(`unitId=${unitId} \\| updated.*changedFiles=${unitId}\\.mjs`))
        }
        await submit(review, { status: "blocked", summary: "仅核验提示词" })
      }
      for (const name of ["task.json", "history.jsonl"]) {
        assert.doesNotMatch(await fsp.readFile(path.join(ws, ".team-work/tasks", taskId, name), "utf8"),
          /"(?:expertRoundContext|anchors|coveredFocusUnitIds|recheckContext)"\s*:/)
      }
    } else {
      const { review } = await invoke("tw-dispatch", { action: "review", mode: "final_expert" })
      const { prompt } = launched.at(-1)
      assert.match(prompt, /末轮包\(2\/2\)=a；首轮包\(1\/2\)=b/)
      assert.match(prompt, /列入 affectedUnitIds 打回的末轮包触发 2\/2 硬停.*不得陪绑/)
      assert.match(prompt, /首轮包出口建议:.*唯一推荐修法.*①.*②.*③/)
      assert.match(prompt, /末轮包出口建议:.*禁止建议下一轮返工复审.*accept_risk.*pause/)
      await submit(review, { verdict: "changes_requested", severityCounts: { p1: 1 }, affectedUnitIds: ["b"], summary: "仅 b 仍需修订" })
      const view = (await invoke("tw-board", {})).projection
      for (const unitId of ["a", "b"]) assert.match(view.alerts.find((a) => a.code === "review_limit" && a.unitId === unitId).message, /1\/2 轮/)
      assert.ok((await run("a")).attemptId, "未被本轮打回的末轮包仍可派实施")
    }
  })
})

test("并发专家提示按最终结算分诊，双向交卷顺序不预支下一轮额度", async (t) => {
  for (const [order, fail] of [[[0, 1], false], [[1, 0], false], [[1, 0], true]]) {
    await t.test(`${order.join(" 后 ")} / ${fail ? "一席技术失败" : "两席实际打回"}`, async (scenario) => {
      const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-expert-concurrent-"))
      const launches = []
      const runner = makeStubRunner({ id: "dsh-local", platform: "dsh",
        stations: {
          builder: [{ provider: "fixture", model: "build-fixture" }],
          expert: [{ provider: "fixture", model: "expert-fixture" }],
        },
        async onLaunch(req) {
          launches.push(req)
          const hostSessionId = `stub-${req.attemptId}`
          const session = { sessionKey: `dsh:${hostSessionId}`, hostSessionId, runner: "dsh-local", platform: "dsh" }
          await req.onBound(session)
          return { outcome: "accepted", sessionKey: session.sessionKey, session, model: req.model }
        },
      })
      const orch = createOrchestrator({ runners: [runner], watchdogIntervalMs: 0,
        rulesDirs: { packageRulesDir: fileURLToPath(new URL("../rules/", import.meta.url)) } })
      const runtime = createRuntimeTools({ orchestrator: orch })
      orch.attachRuntime(runtime)
      scenario.after(async () => { orch.close(); await fsp.rm(ws, { recursive: true, force: true }) })
      const invoke = (name, args, ctx) => runtime.executeTool(name, { projectRoot: ws, taskId: "expert-concurrent", ...args }, ctx)
      const member = ({ attemptId, sessionKey }) => ({ isMember: true, boundAttemptId: attemptId, callerSessionKey: sessionKey })
      await invoke("tw-unit", { action: "add", unit: { id: "a" } })
      const owner = await invoke("tw-dispatch", { action: "run", unitId: "a" })
      await invoke("tw-submit", { unitId: "a", status: "completed", summary: "交付待审" }, member(owner))
      await launches[0].onSettled({ confirmedStopped: true })
      await invoke("tw-unit", { action: "finish", unitId: "a" })
      const dispatch = (mode) => invoke("tw-dispatch", { action: "review", mode, targetUnitIds: ["a"], fresh: true })
      const rounds = [(await dispatch("expert")).review, (await dispatch("final_expert")).review]
      const reviewLaunches = launches.slice(1)
      for (const [index, { prompt }] of reviewLaunches.entries()) {
        assert.match(prompt, /第 1\/2 轮专家审查/)
        assert.equal(prompt.includes("派发时已有并发预占（不是实际打回）: a（专家在途 1 轮、普通在途 0 轮）"), index === 1)
        assert.match(prompt, /以最终逐包结算为准，不承诺还有一次复审.*并发审查仍在途，先等待收口.*两次实际专家打回时，只在有前提的 accept_risk 与 pause 间二选一/)
        assert.match(prompt, /收口后未达硬停时，才.*① 1 轮根治收口[\s\S]*审查规范:[\s\S]*交卷要求/)
        assert.doesNotMatch(prompt, /末轮额度|仍剩 1 次专家复审额度|本轮打回后可直接返工/)
      }
      const waits = async (count, inFlight) => {
        const view = (await invoke("tw-board", {})).projection
        const noNudge = /先修根因|action:"decide"|可升级 expert|定向修复后复验|仅剩 1 次专家复审额度/
        for (const code of ["review_limit", "final_expert_pending", ...(count ? ["open_critical_findings"] : [])]) {
          const alert = view.alerts.find((a) => a.code === code)
          assert.match(alert.message, /等待在途审查收口/)
          assert.doesNotMatch(alert.message, noNudge)
        }
        for (const mode of ["expert", "final_expert", "single"]) await assert.rejects(() => dispatch(mode), (e) => {
          assert.equal(e.code, "REVIEW_LIMIT_REACHED")
          assert.match(e.message, new RegExp(`已累计打回 ${count} 轮、在途 ${inFlight} 轮.*等待在途审查收口`))
          assert.doesNotMatch(e.message, noNudge)
          return true
        })
      }
      await waits(0, 2)
      for (const [pos, index] of order.entries()) {
        const review = rounds[index]
        await invoke("tw-submit", { reviewId: review.reviewId, summary: "并发轮结论", ...(pos === 1 && fail
          ? { status: "blocked" } : { status: "completed", verdict: "changes_requested", severityCounts: { p1: 1 } }) }, member(review.seats[0]))
        await reviewLaunches[index].onSettled({ confirmedStopped: true })
        if (pos === 0) await waits(1, 1)
      }
      const board = (await invoke("tw-board", {})).projection
      const limit = board.alerts.find((a) => a.code === "review_limit")
      if (fail) {
        assert.match(limit.message, /仅剩 1 次专家复审额度/)
        assert.doesNotMatch(limit.message, /均已硬停/)
        assert.ok((await dispatch("expert")).review.reviewId)
      } else {
        assert.match(limit.message, /已累计打回 2 轮.*均已硬停.*accept_risk.*pause/)
        assert.doesNotMatch(limit.message, /先修根因|可升级 expert/)
        await assert.rejects(() => dispatch("expert"), { code: "REVIEW_LIMIT_REACHED", message: /均已硬停/ })
        await assert.rejects(() => invoke("tw-dispatch", { action: "run", unitId: "a" }), { code: "REVIEW_LIMIT_REACHED" })
      }
    })
  }
})

test("v4.1 收敛：launchReviewSeats 复审续派、AGY 基线对齐、single 不跨槽选模与 isFollowup:true 回滚铁律", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-v41-revfu-"))
  const revokedEvents = []
  const settledEvents = []
  const launchedReqs = []
  let agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 10, assistantCount: 4 }
  let dshLaunchBehavior = "accept"

  // AGY reviewer 故意留空以验证续派不依赖该槽；DSH builder 有别家模型以验证 single 不跨槽借模
  const agyRunner = {
    id: "agy-conv",
    platform: "agy",
    async readStations() {
      return { runner: "agy-conv", platform: "agy", connected: true, profile: "agy", stations: {}, models: [] }
    },
    async launch(req) {
      launchedReqs.push({ runner: "agy-conv", mode: req.mode, sessionRef: req.sessionRef })
      await req.onBound(req.sessionRef)
      return { outcome: "accepted", sessionKey: req.sessionRef.sessionKey, session: req.sessionRef, model: req.model }
    },
    async inspect() { return agyObs },
    async cancel() { return { state: "unsupported", hostStopRequired: true } },
  }
  const dshRunner = {
    id: "dsh-local",
    platform: "dsh",
    async readStations() {
      return {
        runner: "dsh-local",
        platform: "dsh",
        connected: true,
        profile: "dsh",
        stations: {
          builder: [{ provider: "provider-a", model: "gpt-5", family: "gpt" }],
          reviewer: [{ provider: "provider-b", model: "claude-opus-4", family: "claude" }],
        },
        models: [],
      }
    },
    async launch(req) {
      launchedReqs.push({ runner: "dsh-local", mode: req.mode, sessionRef: req.sessionRef })
      if (dshLaunchBehavior === "reject") {
        await req.onBound(req.sessionRef)
        return { outcome: "rejected", confirmedNotStarted: true, session: req.sessionRef, error: "busy" }
      }
      if (dshLaunchBehavior === "throw-non-author") {
        await req.onBound(req.sessionRef)
        const err = new Error("non author")
        err.code = "NON_AUTHOR_VIOLATION"
        err.confirmedNotStarted = true
        throw err
      }
      const hid = req.sessionRef?.hostSessionId ?? "new-dsh-r"
      const ref = req.sessionRef ?? { sessionKey: `dsh:${hid}`, runner: "dsh-local", platform: "dsh", hostSessionId: hid }
      await req.onBound(ref)
      return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
    },
    async inspect() { return { state: "stopped" } },
    async cancel() { return { state: "requested", hostStopRequired: false } },
  }

  const orch = createOrchestrator({
    runners: [agyRunner, dshRunner],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    agyNotStartedTimeoutMs: 60_000,
    watchdogIntervalMs: 0,
    onWakeLead: (ev) => settledEvents.push(ev),
    onSessionRevoked: (ev) => revokedEvents.push(ev),
  })

  try {
    // 1. single 模式仅使用 reviewer 池，不跨槽借用 builder 的 gpt-5
    const singleSeats = await orch.launchReviewSeats({
      projectRoot: ws,
      taskId: "t-rf",
      reviewId: "rev-single",
      mode: "single",
      targets: [{ unitId: "u1", deliveryId: "del-1" }],
      targetUnits: [{ id: "u1", title: "u1", authorModels: ["provider-b/claude-opus-4"] }],
      seats: [{ seatId: "seat-1", attemptId: "att-c1" }, { seatId: "seat-2", attemptId: "att-c2" }],
      onBound: async () => {},
    })
    assert.deepEqual(
      singleSeats.map((s) => `${s.model.provider}/${s.model.model}`),
      ["provider-b/claude-opus-4", "provider-b/claude-opus-4"],
      "single 模式即使同模也不得跨槽借用 builder 模型",
    )

    // 2. AGY 复审续派采集基线并在回执透传 inspectBaseline，旧 idle 不误结算，推进后才结算
    orch.attachRuntime({
      async markAttemptObservedRunning() { return { ok: true } },
      async settleAttempt() { return { settled: true, submitted: true, verdict: "approved" } },
    })
    const fuPlans = await orch.launchReviewSeats({
      projectRoot: ws,
      taskId: "t-rf",
      reviewId: "rev-fu-agy",
      mode: "single",
      targets: [{ unitId: "u1", deliveryId: "del-1" }],
      targetUnits: [{ id: "u1", title: "u1" }],
      seats: [
        {
          seatId: "seat-1",
          attemptId: "att-ra2",
          prevAttemptId: "att-ra1",
          followupSession: {
            sessionKey: "agy:rev-agy-1",
            hostSessionId: "rev-agy-1",
            runner: "agy-conv",
            platform: "agy",
            modelSpec: "agy/gemini-2.5-pro",
          },
        },
      ],
      onBound: async () => {},
    })
    assert.equal(fuPlans[0].outcome, "accepted")
    assert.equal(launchedReqs.at(-1).mode, "followup")
    assert.deepEqual(fuPlans[0].inspectBaseline, { stepCount: 10, assistantCount: 4, unknown: false, requireProgress: true })

    // 尚未推进（旧 idle）：tickPollers 不得误判停止
    await orch.tickPollers()
    assert.equal(settledEvents.length, 0)
    // 计数推进后再到 idle，应正常触发结算唤醒
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 11, assistantCount: 5 }
    await orch.tickPollers()
    await orch.drain()
    assert.equal(settledEvents.length, 1)
    assert.equal(settledEvents[0].event, "twr-attempt-settled")

    // 3. 复审续派被拒与抛 NON_AUTHOR_VIOLATION 回滚铁律：必须传 isFollowup: true 与 prevAttemptId
    dshLaunchBehavior = "reject"
    const rejSeat = await orch.launchReviewSeats({
      projectRoot: ws,
      taskId: "t-rf",
      reviewId: "rev-fu-rej",
      mode: "single",
      targets: [{ unitId: "u1", deliveryId: "del-1" }],
      targetUnits: [{ id: "u1", title: "u1" }],
      seats: [
        {
          seatId: "seat-1",
          attemptId: "att-rd2",
          prevAttemptId: "att-rd1",
          followupSession: {
            sessionKey: "dsh:rev-dsh-1",
            hostSessionId: "rev-dsh-1",
            runner: "dsh-local",
            platform: "dsh",
            model: "provider-b/claude-opus-4",
          },
        },
      ],
      onBound: async () => {},
    })
    assert.equal(rejSeat[0].outcome, "rejected")
    assert.equal(rejSeat[0].confirmedNotStarted, true)
    assert.equal(revokedEvents.at(-1).isFollowup, true)
    assert.equal(revokedEvents.at(-1).prevAttemptId, "att-rd1")

    dshLaunchBehavior = "throw-non-author"
    const errSeat = await orch.launchReviewSeats({
      projectRoot: ws,
      taskId: "t-rf",
      reviewId: "rev-fu-err",
      mode: "single",
      targets: [{ unitId: "u1", deliveryId: "del-1" }],
      targetUnits: [{ id: "u1", title: "u1" }],
      seats: [
        {
          seatId: "seat-1",
          attemptId: "att-rd3",
          prevAttemptId: "att-rd1",
          followupSession: {
            sessionKey: "dsh:rev-dsh-1",
            hostSessionId: "rev-dsh-1",
            runner: "dsh-local",
            platform: "dsh",
            model: "provider-b/claude-opus-4",
          },
        },
      ],
      onBound: async () => {},
    })
    assert.equal(errSeat[0].outcome, "rejected")
    assert.equal(revokedEvents.at(-1).isFollowup, true)
    assert.equal(revokedEvents.at(-1).prevAttemptId, "att-rd1")

    // 4. 续派找不到匹配 runner 时返回 confirmedNotStarted: true 拒绝；显式换模抛 FOLLOWUP_MODEL_MISMATCH
    dshLaunchBehavior = "accept"
    const missRunnerRes = await orch.launchReviewSeats({
      projectRoot: ws,
      taskId: "t-rf",
      reviewId: "rev-miss-runner",
      mode: "single",
      targets: [{ unitId: "u1", deliveryId: "del-1" }],
      targetUnits: [{ id: "u1", title: "u1" }],
      seats: [
        {
          seatId: "seat-1",
          attemptId: "att-miss",
          followupSession: {
            sessionKey: "unknownplat:x1",
            hostSessionId: "x1",
            platform: "unknownplat",
            model: "p/m",
          },
        },
      ],
      onBound: async () => {},
    })
    assert.equal(missRunnerRes[0].outcome, "rejected")
    assert.equal(missRunnerRes[0].confirmedNotStarted, true)

    await assert.rejects(
      () =>
        orch.launchReviewSeats({
          projectRoot: ws,
          taskId: "t-rf",
          reviewId: "rev-mismatch",
          mode: "single",
          models: ["provider-a/gpt-5"],
          targets: [{ unitId: "u1", deliveryId: "del-1" }],
          targetUnits: [{ id: "u1", title: "u1" }],
          seats: [
            {
              seatId: "seat-1",
              attemptId: "att-mm",
              followupSession: {
                sessionKey: "dsh:rev-dsh-1",
                hostSessionId: "rev-dsh-1",
                runner: "dsh-local",
                platform: "dsh",
                model: "provider-b/claude-opus-4",
              },
            },
          ],
          onBound: async () => {},
        }),
      (e) => e.code === "FOLLOWUP_MODEL_MISMATCH",
    )
  } finally {
    orch.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("v4.1 收敛：dsh-acp 断连转原生探测（running/stopped/unknown、不波及 dsh-local、direct turnSeq 竞态）", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-v41-acp-probe-"))
  const wakes = []
  let acpSeq = 0
  let acpInspectReply = { state: "unknown" }
  let acpInspectGate = null
  let localInspectCalls = 0
  const acpSettledTriggers = new Map()
  const localSettledTriggers = new Map()

  const dshAcpStub = {
    id: "dsh-acp",
    platform: "dsh",
    async readStations() {
      return {
        runner: "dsh-acp",
        platform: "dsh",
        connected: true,
        profile: "acp",
        stations: { builder: [{ provider: "provider-a", model: "gpt-5", family: "gpt" }] },
        models: [],
      }
    },
    async launch(req) {
      const hid = req.sessionRef?.hostSessionId ?? `acp-${++acpSeq}`
      const ref = { sessionKey: `dsh:${hid}`, runner: "dsh-acp", platform: "dsh", hostSessionId: hid }
      await req.onBound(ref)
      acpSettledTriggers.set(req.prompt.includes("turn2") ? "turn2" : hid, req.onSettled)
      return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
    },
    async inspect(ref) {
      if (acpInspectGate) {
        await acpInspectGate()
      }
      return typeof acpInspectReply === "function" ? acpInspectReply(ref) : acpInspectReply
    },
    async cancel() { return { state: "requested", hostStopRequired: false } },
  }

  const dshLocalStub = {
    id: "dsh-local",
    platform: "dsh",
    async readStations() {
      return {
        runner: "dsh-local",
        platform: "dsh",
        connected: true,
        profile: "local",
        stations: { scout: [{ provider: "provider-l", model: "local-m", family: "gpt" }] },
        models: [],
      }
    },
    async launch(req) {
      const ref = { sessionKey: "dsh:loc-1", runner: "dsh-local", platform: "dsh", hostSessionId: "loc-1" }
      await req.onBound(ref)
      localSettledTriggers.set("loc", req.onSettled)
      return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
    },
    async inspect() {
      localInspectCalls += 1
      return { state: "stopped" }
    },
    async cancel() { return { state: "requested", hostStopRequired: false } },
  }

  // 1. dsh-local 触发 transportLost 时绝不调用 inspect()
  const localOnlyOrch = createOrchestrator({
    runners: [dshLocalStub],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    watchdogIntervalMs: 0,
  })
  try {
    const bLocal = await localOnlyOrch.spawnDirectBatch({ projectRoot: ws, leadConversationId: "lead-loc", members: [{ station: "scout", prompt: "loc-lost" }] })
    await localSettledTriggers.get("loc")({ confirmedStopped: false, transportLost: true, error: "local lost" })
    assert.equal(localInspectCalls, 0, "dsh-local 绝不能走 dsh-acp 的断连探测")
    assert.equal((await localOnlyOrch.queryDirectStatus({ batchId: bLocal.batchId })).members[0].status, "failed")
  } finally {
    localOnlyOrch.close()
  }

  const orch = createOrchestrator({
    runners: [dshAcpStub],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    watchdogIntervalMs: 0,
    onWakeLead: (e) => wakes.push(e),
  })
  const rt = createRuntimeTools({ orchestrator: orch })
  orch.attachRuntime(rt)

  try {
    // 2. dsh-acp 托管态：stopped 转 confirmedStopped:true 正常结案；running 转轮询；unknown 保持 unobserved
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-acp", action: "add", unit: { id: "u-stop", kind: "code", title: "已停", writeScope: ["src/s.mjs"] } })
    const rStop = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-acp", action: "run", unitId: "u-stop" })
    await rt.executeTool("tw-submit", { projectRoot: ws, taskId: "t-acp", unitId: "u-stop", status: "completed", summary: "ok", changedFiles: ["src/s.mjs"] }, { isMember: true, boundAttemptId: rStop.attemptId, callerSessionKey: rStop.sessionKey })
    acpInspectReply = { state: "stopped", lastReply: "已停回复" }
    await acpSettledTriggers.get("acp-1")({ confirmedStopped: false, transportLost: true, error: "socket eof" })
    await orch.drain()
    assert.equal(wakes.at(-1).event, "twr-attempt-settled")

    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-acp", action: "add", unit: { id: "u-run", kind: "code", title: "在跑", writeScope: ["src/r.mjs"] } })
    const rRun = await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-acp", action: "run", unitId: "u-run" })
    await rt.executeTool("tw-submit", { projectRoot: ws, taskId: "t-acp", unitId: "u-run", status: "completed", summary: "ok", changedFiles: ["src/r.mjs"] }, { isMember: true, boundAttemptId: rRun.attemptId, callerSessionKey: rRun.sessionKey })
    acpInspectReply = { state: "running" }
    const wakesBeforeRun = wakes.length
    await acpSettledTriggers.get("acp-2")({ confirmedStopped: false, transportLost: true, error: "socket eof" })
    assert.equal(wakes.length, wakesBeforeRun, "running 分支转轮询，不提前告警")
    acpInspectReply = { state: "stopped", lastReply: "轮询结束" }
    await orch.tickPollers()
    await orch.drain()
    assert.equal(wakes.at(-1).event, "twr-attempt-settled")
    assert.equal(wakes.at(-1).status, "settled")
    assert.equal(wakes.at(-1).error, undefined)

    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-acp", action: "add", unit: { id: "u-unk", kind: "code", title: "未知", writeScope: ["src/u.mjs"] } })
    await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-acp", action: "run", unitId: "u-unk" })
    acpInspectReply = { state: "missing" }
    await acpSettledTriggers.get("acp-3")({ confirmedStopped: false, transportLost: true, error: "socket eof" })
    await orch.drain()
    assert.equal(wakes.at(-1).event, "twr-attempt-unobserved")

    // 3. direct 模式：stopped 转 done + lastReply；异步 inspect 期间切到新轮 turn2 绝不破坏新轮状态
    acpInspectReply = { state: "stopped", lastReply: "direct 停写正文" }
    const bDir1 = await orch.spawnDirectBatch({ projectRoot: ws, leadConversationId: "lead-d1", members: [{ station: "builder", prompt: "dir-1" }] })
    await acpSettledTriggers.get("acp-4")({ confirmedStopped: false, transportLost: true, error: "eof" })
    assert.equal((await orch.queryDirectStatus({ sessionKey: bDir1.members[0].sessionKey })).status, "done")
    assert.equal((await orch.queryDirectStatus({ sessionKey: bDir1.members[0].sessionKey, action: "result" })).lastText, "direct 停写正文")

    const bRace = await orch.spawnDirectBatch({ projectRoot: ws, leadConversationId: "lead-d2", members: [{ station: "builder", prompt: "dir-race" }] })
    const raceKey = bRace.members[0].sessionKey
    let releaseInspect
    let inspectEnteredResolve
    const inspectEntered = new Promise((r) => { inspectEnteredResolve = r })
    acpInspectGate = () => new Promise((r) => {
      inspectEnteredResolve()
      releaseInspect = r
    })
    acpInspectReply = { state: "stopped", lastReply: "旧轮过期结果" }
    const staleLostP = acpSettledTriggers.get("acp-5")({ confirmedStopped: false, transportLost: true, error: "eof" })
    await inspectEntered
    // 在旧轮 inspect 飞行期间，切到新轮 turn2
    acpInspectGate = null
    await orch.followupDirectSession({ sessionKey: raceKey, prompt: "turn2" })
    releaseInspect()
    await staleLostP
    assert.equal((await orch.queryDirectStatus({ sessionKey: raceKey })).status, "running", "旧轮迟到探测绝不可将新轮 turn2 覆写为 done")
    acpInspectReply = { state: "stopped", lastReply: "followup 断连探测恢复结果" }
    await acpSettledTriggers.get("turn2")({ confirmedStopped: false, transportLost: true, error: "eof" })
    assert.equal((await orch.queryDirectStatus({ sessionKey: raceKey })).status, "done")
    assert.equal((await orch.queryDirectStatus({ sessionKey: raceKey, action: "result" })).lastText, "followup 断连探测恢复结果")

    // direct 模式 dsh-acp 断连：running -> 轮询 -> stopped 应正常 done 且 error 为 null
    const bDirRun = await orch.spawnDirectBatch({ projectRoot: ws, leadConversationId: "lead-d3", members: [{ station: "builder", prompt: "dir-run-stop" }] })
    const dirRunKey = bDirRun.members[0].sessionKey
    acpInspectReply = { state: "running" }
    await acpSettledTriggers.get("acp-6")({ confirmedStopped: false, transportLost: true, error: "socket reset" })
    assert.equal((await orch.queryDirectStatus({ sessionKey: dirRunKey })).status, "running")
    acpInspectReply = { state: "stopped", lastReply: "direct 断连轮询完结" }
    await orch.tickPollers()
    const dirRunBatch = await orch.queryDirectStatus({ batchId: bDirRun.batchId, action: "result" })
    assert.equal(dirRunBatch.members[0].status, "done")
    assert.equal(dirRunBatch.members[0].error, undefined)
    assert.equal(dirRunBatch.members[0].lastText, "direct 断连轮询完结")
  } finally {
    orch.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("v4.1 收敛：agy-conv 动态/钳位超时与 error 态轮询快速退出", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-v41-agy-err-"))
  const wakes = []
  let dynamicTimeoutMs = 999_999
  let agyObs = { state: "error", error: "model quota exceeded" }
  const agyRunner = {
    id: "agy-conv",
    platform: "agy",
    async readStations() {
      return {
        runner: "agy-conv",
        platform: "agy",
        connected: true,
        profile: "agy",
        stations: { architect: [{ provider: "agy", model: "gemini-2.5-pro", family: "gemini" }] },
        models: [],
      }
    },
    async launch(req) {
      const ref = { sessionKey: "agy:err-1", runner: "agy-conv", platform: "agy", hostSessionId: "err-1" }
      await req.onBound(ref)
      return { outcome: "accepted", sessionKey: ref.sessionKey, session: ref, model: req.model }
    },
    async inspect() { return agyObs },
    async cancel() { return { state: "unsupported", hostStopRequired: true } },
  }

  const orch = createOrchestrator({
    runners: [agyRunner],
    pollInitialMs: 60_000,
    pollBackoffMs: 60_000,
    agyNotStartedTimeoutMs: () => dynamicTimeoutMs,
    watchdogIntervalMs: 0,
    onWakeLead: (e) => wakes.push(e),
  })
  const rt = createRuntimeTools({ orchestrator: orch })
  orch.attachRuntime(rt)

  try {
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-ae", action: "add", unit: { id: "u1", kind: "design", title: "err", writeScope: ["src/a.mjs"] } })
    await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-ae", action: "run", unitId: "u1" })
    // 单次 tickPollers 遇到 state:"error" 应立即快速退出并触发 unobserved（无需等 5 次连续错或超时）
    await orch.tickPollers()
    await orch.drain()
    assert.equal(wakes.length, 1)
    assert.equal(wakes[0].event, "twr-attempt-unobserved")
    assert.match(wakes[0].error, /AGY_TURN_ERROR.*quota exceeded/)

    // 验证动态 agyNotStartedTimeoutMs 对小值钳位（100ms -> 5000ms，不立即超时），以及 null / "" 回落 180_000 不瞬时超时
    for (const val of [100, null, ""]) {
      dynamicTimeoutMs = val
      agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 0, assistantCount: 0 }
      const uid = val === 100 ? "u2" : val === null ? "u3" : "u4"
      await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-ae", action: "add", unit: { id: uid, kind: "design", title: `guard-${String(val)}`, writeScope: [`src/${uid}.mjs`] } })
      await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-ae", action: "run", unitId: uid })
      const wakesBeforeGuard = wakes.length
      await orch.tickPollers()
      assert.equal(wakes.length, wakesBeforeGuard, `agyNotStartedTimeoutMs=${JSON.stringify(val)} 绝不可退化为 0ms 瞬时超时`)
    }

    // 验证 AGY 新建会话仅因 USER_INPUT 使 stepCount=1（assistantCount=0 且未见 sawRunning）停留 IDLE 时，绝不误判为已完成结案
    dynamicTimeoutMs = 180_000
    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 1, assistantCount: 0 }
    await rt.executeTool("tw-unit", { projectRoot: ws, taskId: "t-ae", action: "add", unit: { id: "u-step1", kind: "design", title: "step1-idle", writeScope: ["src/step1.mjs"] } })
    await rt.executeTool("tw-dispatch", { projectRoot: ws, taskId: "t-ae", action: "run", unitId: "u-step1" })
    const wakesBeforeStep1 = wakes.length
    await orch.tickPollers()
    assert.equal(wakes.length, wakesBeforeStep1, "仅 USER_INPUT 的 stepCount=1 + IDLE 不得提前误判未交卷结案")

    agyObs = { state: "stopped", runState: "RUN_STATE_IDLE", stepCount: 2, assistantCount: 1, lastReply: "实际完成但忘交卷" }
    await orch.tickPollers()
    await orch.drain()
    assert.equal(wakes.length, wakesBeforeStep1 + 1)
    assert.equal(wakes[wakesBeforeStep1].event, "twr-attempt-settled")
  } finally {
    orch.close()
    await fsp.rm(ws, { recursive: true, force: true })
  }
})
