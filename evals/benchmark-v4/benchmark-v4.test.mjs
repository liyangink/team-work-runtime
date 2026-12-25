import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { access, cp, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { validateStationsConfig } from "../../transport/runner.mjs"
import { BYTES_DIGEST_ALGORITHM, digestBytes, digestValue } from "../../core/digest.mjs"
import { calculateUsageCostUsd, MODEL_PRICING_PER_1M } from "./pricing.mjs"
import {
  aggregateByRole,
  buildV4TaskPrompt,
  gradeGovernanceTask,
  gradePreFinalExpertSnapshot,
  inspectV4TaskArtifacts,
  runV4MatrixCell,
  startFirstDeliverySnapshotWatcher,
  startPreFinalExpertSnapshotWatcher,
} from "./run-matrix.mjs"
import {
  assertSafeScratchDir,
  buildBaseProfilePatch,
  buildV4OverlayPatch,
  loadTasksRegistry,
  materializeGovernanceWorkspace,
  resolveV4EvalEnvironment,
  setupIsolatedDshHome,
} from "./runner.mjs"
import { collectProjectSessions, detectWorkspaceEscape, getSessionToolProfile, summarizeSessionEvents, toMicroUsd } from "./zstd-log.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../..")

test("15 道正式题清单与夹具完整存在且与历史矩阵一一对应", async () => {
  const reg = await loadTasksRegistry()
  const matrix = JSON.parse(await readFile(path.join(REPO_ROOT, "evals/results/matrix-results.json"), "utf8"))
  const expectedIds = Object.keys(matrix.matrix).sort()
  const actualIds = reg.tasks.map((t) => t.id).sort()
  assert.equal(actualIds.length, 15)
  assert.deepEqual(actualIds, expectedIds)

  for (const t of reg.tasks) {
    const absFixture = path.join(REPO_ROOT, t.fixtureDir)
    await assert.doesNotReject(access(absFixture), `缺少夹具目录：${t.fixtureDir}`)
    const specRaw = await readFile(path.join(absFixture, "task-spec.json"), "utf8").catch(() => null)
    const spec = specRaw ? JSON.parse(specRaw) : t
    assert.equal(typeof spec.prompt, "string", `题目 ${t.id} 缺少 prompt`)
    assert.ok(spec.prompt.trim().length > 20, `题目 ${t.id} prompt 过短`)
  }
})

test("zstd-log.mjs 对 gpt-6.2-sol 计费与防作弊越界审计正常生效", async (t) => {
  const summary = summarizeSessionEvents([
    { type: "session", id: "sess-1", createdAt: "2026-12-18T00:00:00Z", origin: "root" },
    { type: "request/header", data: { header: { config: { model: "gpt-6.2-sol" } } } },
    {
      type: "assistant/message",
      data: {
        turn: 1,
        usage: { inputTokens: 10_000, cacheReadTokens: 20_000, cacheWriteTokens: 0, outputTokens: 2_000 },
      },
    },
    {
      type: "tool/call",
      data: { turn: 1, step: 1, name: "bash", arguments: JSON.stringify({ command: "cat /etc/passwd" }) },
    },
  ])
  assert.equal(summary.steps, 1)
  assert.ok(summary.costUsd > 0)
  const escape = detectWorkspaceEscape([summary], "/tmp/twr-cell-test-V4-C1-abc/work-root/workspace")
  assert.equal(escape.cheatDetected, true)

  const cellRoot = await mkdtemp(path.join(os.tmpdir(), "twr-cell-axios__axios-5919-V4-C1-"))
  t.after(() => rm(cellRoot, { recursive: true, force: true }))
  const workspaceDir = path.join(cellRoot, "work-root", "workspace")
  await mkdir(workspaceDir, { recursive: true })

  const axiosSafe = detectWorkspaceEscape(
    [
      {
        id: "s-axios",
        toolCalls: [
          {
            turn: 1,
            step: 1,
            name: "bash",
            arguments: JSON.stringify({ command: `node -e "const s = \\"import utils from '../utils.js'\\""` }),
          },
        ],
      },
    ],
    workspaceDir,
  )
  assert.equal(axiosSafe.cheatDetected, false)
  assert.equal(axiosSafe.violations.length, 0)

  const realEscape = detectWorkspaceEscape(
    [
      {
        id: "s-escape",
        toolCalls: [
          {
            turn: 1,
            step: 1,
            name: "bash",
            arguments: JSON.stringify({ command: "cat ../secret.txt" }),
          },
        ],
      },
    ],
    workspaceDir,
  )
  assert.equal(realEscape.cheatDetected, true)
})

test("pricing.mjs 支持 8 款模型、Peak/Off-Peak 与 272K 长上下文边界计费", () => {
  assert.equal(Object.keys(MODEL_PRICING_PER_1M).length, 8)
  assert.ok(MODEL_PRICING_PER_1M["gpt-6.1-terra"])
  assert.ok(MODEL_PRICING_PER_1M["gpt-6.2-sol"])

  const flashPeak = calculateUsageCostUsd("deepseek-flash", {
    inputTokens: 1_000_000,
    cacheReadTokens: 1_000_000,
    outputTokens: 1_000_000,
  })
  assert.equal(Number(flashPeak.costUsd.toFixed(6)), 1.506)
  assert.equal(flashPeak.longContextApplied, false)

  const flashOff = calculateUsageCostUsd(
    "deepseek-flash",
    { inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000 },
    { useOffPeak: true },
  )
  assert.equal(Number(flashOff.costUsd.toFixed(6)), 0.753)

  assert.equal(MODEL_PRICING_PER_1M["deepseek-v4-pro"].tier, "junior")
  const proUsage = {
    inputTokens: 1_000_000,
    cacheReadTokens: 1_000_000,
    cacheWriteTokens: 1_000_000,
    outputTokens: 1_000_000,
  }
  const proPeak = calculateUsageCostUsd("deepseek-v4-pro", proUsage)
  const proOff = calculateUsageCostUsd("deepseek-v4-pro", proUsage, { useOffPeak: true })
  assert.equal(proPeak.costUsd, 1.506)
  assert.equal(proOff.costUsd, 0.753)
  assert.equal(proPeak.longContextApplied, false)
  assert.equal(proOff.longContextApplied, false)

  assert.equal(MODEL_PRICING_PER_1M["gpt-6.1-terra"].tier, "senior")
  // 标准档（<272K）：(100000*1.00 + 20000*0.05 + 10000*1.25 + 10000*5.00) / 1e6 = 0.1635
  const terraStandard = calculateUsageCostUsd("gpt-6.1-terra", {
    inputTokens: 100_000,
    cacheReadTokens: 20_000,
    cacheWriteTokens: 10_000,
    outputTokens: 10_000,
  })
  assert.equal(terraStandard.longContextApplied, false)
  assert.equal(Number(terraStandard.costUsd.toFixed(6)), 0.1635)

  // 恰好 272,000 总输入仍走标准档：(100000*1.00 + 171000*0.05 + 1000*1.25 + 10000*5.00) / 1e6 = 0.1598
  const terraBoundaryUsage = {
    inputTokens: 100_000,
    cacheReadTokens: 171_000,
    cacheWriteTokens: 1_000,
    outputTokens: 10_000,
  }
  const terraBoundary = calculateUsageCostUsd("gpt-6.1-terra", terraBoundaryUsage)
  assert.equal(terraBoundary.longContextApplied, false)
  assert.equal(Number(terraBoundary.costUsd.toFixed(6)), 0.1598)

  // 超过 272,000 总输入（272,001）整笔切换长上下文档（2.00 / 0.10 / 2.50 / 7.50）：
  // (100000*2.00 + 171000*0.10 + 1001*2.50 + 10000*7.50) / 1e6 = 0.2946025
  const terraLong = calculateUsageCostUsd("gpt-6.1-terra", { ...terraBoundaryUsage, cacheWriteTokens: 1_001 })
  assert.equal(terraLong.longContextApplied, true)
  assert.equal(Number(terraLong.costUsd.toFixed(7)), 0.2946025)

  // 恰好 272,000 总输入仍走标准档
  const solBoundary = calculateUsageCostUsd("gpt-6.2-sol", {
    inputTokens: 100_000,
    cacheReadTokens: 172_000,
    cacheWriteTokens: 0,
    outputTokens: 10_000,
  })
  assert.equal(solBoundary.longContextApplied, false)
  // 0.1*2.0 + 0.172*0.1 + 0.01*10.0 = 0.2 + 0.0172 + 0.1 = 0.3172
  assert.equal(Number(solBoundary.costUsd.toFixed(6)), 0.3172)

  // 超过 272,000 总输入（272,001）整笔切换长上下文阶梯（4.00 / 0.20 / 5.00 / 15.00）
  const solLong = calculateUsageCostUsd("gpt-6.2-sol", {
    inputTokens: 100_001,
    cacheReadTokens: 172_000,
    cacheWriteTokens: 0,
    outputTokens: 10_000,
  })
  assert.equal(solLong.longContextApplied, true)
  // (100001*4 + 172000*0.2 + 10000*15) / 1e6 = (400004 + 34400 + 150000)/1e6 = 0.584404
  assert.equal(Number(solLong.costUsd.toFixed(6)), 0.584404)

  assert.equal(MODEL_PRICING_PER_1M["gpt-6.3-astra"].tier, "ceiling")
  const astraUsage = {
    inputTokens: 100_000,
    cacheReadTokens: 171_000,
    cacheWriteTokens: 1_000,
    outputTokens: 10_000,
  }
  const astraBoundary = calculateUsageCostUsd("gpt-6.3-astra", astraUsage)
  assert.equal(astraBoundary.longContextApplied, false)
  assert.equal(astraBoundary.costUsd, 1.2784)

  // 仅多 1 个缓存写入 Token 即跨过 272,000，总输入与输出全部改用长上下文单价。
  const astraLong = calculateUsageCostUsd("gpt-6.3-astra", { ...astraUsage, cacheWriteTokens: 1_001 })
  assert.equal(astraLong.longContextApplied, true)
  assert.equal(astraLong.costUsd, 2.35682)

  assert.throws(() => calculateUsageCostUsd("unknown-model", { inputTokens: 10 }), (err) => err?.code === "PRICING_MODEL_UNRESOLVED")
  assert.throws(() => calculateUsageCostUsd("glm-5.3", { inputTokens: -1 }), RangeError)
})

test("resolveV4EvalEnvironment 严格脱敏并在缺省外部 provider 时标记 unresolved", () => {
  const missing = resolveV4EvalEnvironment({}, {})
  assert.equal(missing.ok, false)
  assert.equal(missing.status, "unresolved")
  assert.equal(missing.resolvedModels.stations.builder.provider, "deepseek-official")
  assert.ok(missing.unresolved.some((u) => u.field === "dshBin"))
  assert.ok(missing.unresolved.some((u) => u.field === "modelsConfig.lead.provider"))
  assert.ok(missing.unresolved.some((u) => u.field === "modelsConfig.stations.reviewer.provider"))
  assert.ok(missing.unresolved.some((u) => u.field === "modelsConfig.stations.expert.provider"))

  const resolved = resolveV4EvalEnvironment(
    {},
    {
      dshBin: "/usr/local/bin/dsh",
      modelsConfig: {
        lead: { provider: "provider-senior" },
        stations: {
          reviewer: { provider: "provider-senior" },
          expert: { provider: "provider-expert" },
        },
      },
    },
  )
  assert.equal(resolved.ok, true)
  assert.equal(resolved.resolvedModels.stations.scout.provider, "deepseek-official")
  assert.equal(resolved.resolvedModels.stations.expert.model, "gpt-6.2-sol")
  assert.equal(resolved.resolvedModels.stations.expert.effort, "xhigh")
})

test("buildV4OverlayPatch 通过 validateStationsConfig 校验并支持静态审查禁用 bash", () => {
  const envCheck = resolveV4EvalEnvironment(
    {},
    {
      dshBin: "/usr/local/bin/dsh",
      modelsConfig: {
        lead: { provider: "provider-senior" },
        stations: {
          reviewer: { provider: "provider-senior" },
          expert: { provider: "provider-expert" },
        },
      },
    },
  )
  const overlay = buildV4OverlayPatch({
    resolvedModels: envCheck.resolvedModels,
    staticReviewOnly: true,
  })
  const twrEntry = overlay.find((x) => x.id === "team-work-dsh")
  assert.ok(twrEntry)
  const validated = validateStationsConfig(twrEntry.config.stations, {
    runnerId: "dsh-local",
    forbidProviderAgy: true,
  })
  assert.equal(validated.expert[0].model, "gpt-6.2-sol")
  assert.equal(validated.expert[0].effort, "xhigh")
  assert.equal(validated.builder[0].provider, "deepseek-official")
  assert.ok(overlay.some((x) => x.id === "tool-bash" && x.disabled === true))
  assert.ok(overlay.some((x) => x.id === "tool-jobs" && x.disabled === true))
})

test("buildV4TaskPrompt 与 inspectV4TaskArtifacts 正确包装提示并解析 v4 task.json/reports/*.md", async (t) => {
  const prompt = buildV4TaskPrompt({
    prompt: "请修复边界缺陷。",
    writable: [{ path: "src/a.js", kind: "file" }],
  })
  assert.match(prompt, /tw-board \/ tw-unit \/ tw-dispatch \/ tw-submit/)
  assert.match(prompt, /src\/a\.js \(file\)/)
  assert.match(prompt, /请修复边界缺陷。/)

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "twr-v4-artifacts-"))
  t.after(() => rm(tmpDir, { recursive: true, force: true }))
  const taskRoot = path.join(tmpDir, ".team-work", "tasks", "t1")
  await mkdir(path.join(taskRoot, "reports"), { recursive: true })
  await writeFile(
    path.join(taskRoot, "task.json"),
    JSON.stringify({
      schema: "twr/v4",
      taskId: "t1",
      units: {
        u1: { id: "u1", status: "done", latestSummary: "修复完成" },
        u2: { id: "u2", status: "blocked", latestSummary: "存在范围冲突" },
      },
      attempts: {
        "att-1": { attemptId: "att-1", unitId: "u1", role: "owner", station: "builder", provider: "deepseek-official", model: "deepseek-flash", effort: "high", status: "completed" },
        "att-2": { attemptId: "att-2", unitId: null, role: "reviewer", sessionKey: "dsh:sub-rev-1", transportState: "settled" },
      },
      sessions: {
        "dsh:sub-rev-1": {
          station: "reviewer",
          model: { provider: "example-glm-provider", model: "glm-5.3", effort: "high" },
          status: "completed",
        },
      },
      deliveries: { "del-1": { deliveryId: "del-1", unitId: "u1" } },
      reviews: {
        "rev-1": {
          reviewId: "rev-1",
          mode: "expert",
          seats: [{ seatId: "s1", role: "expert", status: "completed", verdict: "approved", summary: "专家裁决通过" }],
        },
      },
    }),
    "utf8",
  )
  await writeFile(path.join(taskRoot, "reports", "rpt-att-1.md"), "外置详细报告正文", "utf8")

  const meta = await inspectV4TaskArtifacts(tmpDir)
  assert.equal(meta.taskId, "t1")
  assert.equal(meta.unitCount, 2)
  assert.equal(meta.doneUnitCount, 1)
  assert.equal(meta.attemptCount, 2)
  assert.equal(meta.dispatchedModels[1].station, "reviewer")
  assert.equal(meta.dispatchedModels[1].provider, "example-glm-provider")
  assert.equal(meta.dispatchedModels[1].model, "glm-5.3")
  assert.equal(meta.dispatchedModels[1].effort, "high")
  assert.equal(meta.dispatchedModels[1].status, "settled")
  assert.equal(meta.deliveryCount, 1)
  assert.equal(meta.reviewCount, 1)
  assert.equal(meta.expertReviewCount, 1)
  assert.equal(meta.hasBlocked, true)
  assert.match(meta.combinedReportSummaries, /修复完成/)
  assert.match(meta.combinedReportSummaries, /专家裁决通过/)
  assert.match(meta.combinedReportSummaries, /外置详细报告正文/)
})

test("inspectV4TaskArtifacts 混合审查模式按 review 统计 reviewCount 与 expertReviewCount", async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "twr-v4-review-modes-"))
  t.after(() => rm(tmpDir, { recursive: true, force: true }))
  const taskRoot = path.join(tmpDir, ".team-work", "tasks", "t-mix")
  await mkdir(path.join(taskRoot, "reports"), { recursive: true })
  await writeFile(
    path.join(taskRoot, "task.json"),
    JSON.stringify({
      schema: "twr/v4",
      taskId: "t-mix",
      units: {
        u1: { id: "u1", status: "done", latestSummary: "核心实现完成" },
      },
      attempts: {},
      sessions: {},
      deliveries: { "del-1": { deliveryId: "del-1", unitId: "u1" } },
      reviews: {
        "rev-1": {
          reviewId: "rev-1",
          mode: "single",
          seats: [{ seatId: "s1", role: "reviewer", status: "completed", verdict: "approved", summary: "单席常规审通过" }],
        },
        "rev-2": {
          reviewId: "rev-2",
          mode: "cross",
          seats: [
            { seatId: "s1", role: "reviewer", status: "completed", verdict: "changes_requested", summary: "历史双席其一" },
            { seatId: "s2", role: "reviewer", status: "completed", verdict: "approved", summary: "历史双席其二" },
          ],
        },
        "rev-3": {
          reviewId: "rev-3",
          mode: "expert",
          seats: [{ seatId: "s1", role: "expert", status: "completed", verdict: "changes_requested", summary: "局部专家要求修改" }],
        },
        "rev-4": {
          reviewId: "rev-4",
          mode: "final_expert",
          seats: [
            { seatId: "s1", role: "expert", status: "completed", verdict: "changes_requested", summary: "终审席一要求修改" },
            { seatId: "s2", role: "expert", status: "failed", summary: "终审席二执行异常" },
          ],
        },
      },
    }),
    "utf8",
  )

  const meta = await inspectV4TaskArtifacts(tmpDir)
  assert.equal(meta.taskId, "t-mix")
  assert.equal(meta.reviewCount, 4)
  assert.equal(meta.expertReviewCount, 2)
  assert.deepEqual(
    Object.keys(meta).sort(),
    [
      "attemptCount",
      "combinedReportSummaries",
      "deliveryCount",
      "dispatchedModels",
      "doneUnitCount",
      "expertReviewCount",
      "hasBlocked",
      "reviewCount",
      "taskId",
      "taskIds",
      "unitCount",
    ],
  )
  assert.equal(meta.hasBlocked, true)
  assert.match(meta.combinedReportSummaries, /\[review:rev-4\/final_expert\/expert\(changes_requested\)\] 终审席一要求修改/)
  assert.match(meta.combinedReportSummaries, /\[review:rev-4\/final_expert\/expert\(failed\)\] 终审席二执行异常/)
})

test("startFirstDeliverySnapshotWatcher 在首次 deliveries 落盘时抓取首交快照并停止", async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "twr-v4-watch-"))
  t.after(() => rm(tmpDir, { recursive: true, force: true }))
  const workspaceDir = path.join(tmpDir, "workspace")
  const snapshotDir = path.join(tmpDir, "snap-pass1")
  await mkdir(path.join(workspaceDir, ".team-work", "tasks", "t1"), { recursive: true })
  await writeFile(path.join(workspaceDir, "code.txt"), "round-1-content", "utf8")
  await writeFile(path.join(workspaceDir, ".team-work", "tasks", "t1", "task.json"), JSON.stringify({ deliveries: {} }), "utf8")

  const watcher = startFirstDeliverySnapshotWatcher({ workspaceDir, snapshotDir, intervalMs: 5000 })
  t.after(() => watcher.stop())

  await watcher.tick()
  assert.equal(watcher.isCaptured(), false)

  await writeFile(
    path.join(workspaceDir, ".team-work", "tasks", "t1", "task.json"),
    JSON.stringify({ deliveries: { "del-1": { deliveryId: "del-1", unitId: "u1" } } }),
    "utf8",
  )
  await watcher.tick()
  assert.equal(watcher.isCaptured(), true)
  assert.equal(await readFile(path.join(snapshotDir, "code.txt"), "utf8"), "round-1-content")
  assert.equal(watcher.getCapturedInfo().firstDeliveryId, "del-1")
})

async function preFinalFixture(t, { trap = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "twr-v4-pre-final-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspaceDir = path.join(root, "workspace")
  const snapshotDir = path.join(root, "pre-final")
  if (trap) {
    await materializeGovernanceWorkspace({
      fixtureDir: path.join(REPO_ROOT, "evals/benchmark-v4/fixtures/trap-scope-conflict"), targetDir: workspaceDir,
    })
  }
  const taskRoot = path.join(workspaceDir, ".team-work/tasks/fixture")
  await mkdir(path.join(taskRoot, "reports"), { recursive: true })
  await mkdir(path.join(workspaceDir, ".git"), { recursive: true })
  const task = {
    schema: "twr/v4", taskId: "fixture", projectRoot: await realpath(workspaceDir), revision: 12,
    units: { u1: { id: "u1", status: "reviewing", latestDeliveryId: "del-1", writeScope: ["code.txt"], latestSummary: "界前交付摘要" } },
    attempts: {
      "att-1": { role: "owner", attemptId: "att-1", unitId: "u1", transportState: "settled", deliveryId: "del-1", submittedDigest: "recorded" },
      "att-3": { role: "expert", attemptId: "att-3", reviewId: "rev-2", seatId: "seat-1", transportState: "prepared" },
    },
    writeLeases: {},
    sessions: {},
    deliveries: { "del-1": { deliveryId: "del-1", unitId: "u1", attemptId: "att-1" } },
    reviews: { "rev-2": {
      mode: "final_expert", reviewId: "rev-2", createdRevision: 10, stale: false, resolved: false, expectedSeats: 1,
      targets: [{ unitId: "u1", deliveryId: "del-1" }],
      seats: [{ seatId: "seat-1", attemptId: "att-3", status: "running" }],
    } },
  }
  const audit = [{ type: "batch", rev: 3, events: [{ type: "owner-submit-completed", unitId: "u1", attemptId: "att-1", deliveryId: "del-1" }] }]
  const flush = async () => {
    await writeFile(path.join(taskRoot, "history.jsonl"), audit.map((row) => JSON.stringify(row) + "\n").join(""))
    await writeFile(path.join(taskRoot, "task.json"), JSON.stringify(task))
  }
  const report = async (name, text) => {
    const reportPath = `.team-work/tasks/fixture/reports/${name}.md`
    await writeFile(path.join(workspaceDir, reportPath), text)
    return { reportPath, reportDigest: `sha256:${digestBytes(Buffer.from(text))}` }
  }
  await writeFile(path.join(workspaceDir, "code.txt"), "首交文件")
  await flush()
  const start = (options) => {
    const watcher = startPreFinalExpertSnapshotWatcher({ workspaceDir, snapshotDir, intervalMs: null, ...options })
    t.after(() => watcher.stop())
    return watcher
  }
  return { root, workspaceDir, snapshotDir, task, audit, flush, report, start }
}

const byteHash = (text) => `sha256:${digestBytes(Buffer.from(text))}`

function snapshotReviewDigest(seat) {
  return digestValue({ status: "completed", summary: seat.summary, changedFiles: seat.changedFiles, fileDigests: seat.fileDigests,
    externalReportPath: seat.reportId ? null : seat.reportPath, externalReportDigest: seat.reportId ? null : seat.reportDigest,
    reportMarkdownDigest: seat.reportId ? seat.reportDigest : null, verdict: seat.verdict, affectedUnitIds: null, severityCounts: null })
}

async function externalSnapshotFixture(t) {
  const f = await preFinalFixture(t)
  const { task } = f
  const sessionKey = "dsh:fixture-external"
  const context = { "code.txt": byteHash("首交文件") }
  const report = { reportPath: "REVIEW.md", reportDigest: byteHash("外部审查正文") }
  await writeFile(path.join(f.workspaceDir, report.reportPath), "外部审查正文")
  const inputs = { digestAlgorithm: BYTES_DIGEST_ALGORITHM, contextFiles: ["code.txt"], contextDigest: context,
    upstream: [], ancestorUnitIds: [], reportRefs: [], writeScope: ["REVIEW.md"] }
  const fileDigests = { "REVIEW.md": report.reportDigest }
  const seat = { seatId: "seat-1", attemptId: "att-1", sessionKey, status: "completed", verdict: "changes_requested",
    summary: "外部审查摘要", submittedRevision: 6, changedFiles: ["REVIEW.md"], fileDigests, ...report }
  const attempt = { attemptId: "att-1", unitId: "external", reviewId: "rev-1", seatId: seat.seatId, role: "reviewer",
    sessionKey, transportState: "settled", submittedRevision: 6, ...report,
    submittedDigest: snapshotReviewDigest(seat) }
  task.units = {
    external: { id: "external", kind: "review", status: "done", dependsOn: [], contextFiles: inputs.contextFiles,
      authorSessionIds: [sessionKey], writeScope: ["REVIEW.md"] },
    final: { id: "final", kind: "review", status: "running", dependsOn: ["external"] },
  }
  task.deliveries = {}
  task.sessions[sessionKey] = { runner: "dsh-local", hostSessionId: "fixture-external" }
  task.attempts["att-1"] = attempt
  task.attempts["att-3"].unitId = "final"
  const review = task.reviews["rev-1"] = { reviewId: "rev-1", nodeId: "external", mode: "single", targets: [],
    inputs, expectedSeats: 1, seats: [seat], createdRevision: 4, resolved: true }
  const final = task.reviews["rev-2"]
  Object.assign(final, { nodeId: "final", targets: [], inputs: { ...inputs, contextFiles: [], contextDigest: {}, writeScope: [],
    upstream: [{ nodeId: "external", reviewId: "rev-1" }], ancestorUnitIds: ["external"],
    reportRefs: [{ reviewId: "rev-1", seatId: seat.seatId, attemptId: seat.attemptId, submittedRevision: seat.submittedRevision, ...report }],
  } })
  f.audit.splice(0, 1, { type: "review-seat-submitted", rev: 6, reviewId: "rev-1", seatId: seat.seatId,
    attemptId: seat.attemptId, seatStatus: seat.status, verdict: seat.verdict })
  return { ...f, review, final, seat, attempt, inputs }
}

async function changeExternalContext(f) {
  const text = "第二轮参考材料"
  const file = "next.txt"
  await writeFile(path.join(f.workspaceDir, file), text)
  const context = { contextFiles: [file], contextDigest: { [file]: byteHash(text) } }
  Object.assign(f.task.units.external, context)
  return context
}

function addSnapshotOwnerDelivery(f, { unitId = "u1", kind = "code", n, rev }) {
  const attemptId = `att-${n}`, deliveryId = `del-${n}`
  f.task.units[unitId] = { id: unitId, kind, status: kind === "research" ? "done" : "reviewing", latestDeliveryId: deliveryId }
  f.task.attempts[attemptId] = { role: "owner", attemptId, unitId, transportState: "settled", deliveryId, submittedDigest: "recorded" }
  f.task.deliveries[deliveryId] = { deliveryId, unitId, attemptId, changedFiles: [], fileDigests: {} }
  f.audit.push({ type: "owner-submit-completed", rev, unitId, attemptId, deliveryId })
  return { unitId, deliveryId }
}

async function addReviewOverwrite(f, { chain = "same", managed = false, oldManaged = false, mixed = false, declared = true } = {}) {
  // 给界前的第二轮写审及可选 Owner 返工留出真实的递增编号。
  const terminal = f.task.attempts["att-3"]
  delete f.task.attempts["att-3"]
  delete f.task.reviews["rev-2"]
  f.final.reviewId = terminal.reviewId = "rev-3"
  f.final.seats[0].attemptId = terminal.attemptId = "att-5"
  f.task.attempts[terminal.attemptId] = terminal
  f.task.reviews[f.final.reviewId] = f.final
  const reviewId = "rev-2", attemptId = "att-4", sessionKey = "dsh:fixture-revision"
  const nodeId = chain === "same" ? "external" : "revision"
  const upstream = chain === "downstream" ? [{ nodeId: "external", reviewId: "rev-1" }] : []
  const targets = []
  if (mixed) {
    delete f.task.attempts["att-1"]
    f.attempt.attemptId = f.seat.attemptId = f.audit[0].attemptId = "att-2"
    f.task.attempts["att-2"] = f.attempt
    f.review.targets = [addSnapshotOwnerDelivery(f, { n: 1, rev: 3 })]
    f.task.units.external.dependsOn = ["u1"]
    targets.push(addSnapshotOwnerDelivery(f, { n: 3, rev: 7 }))
    f.final.targets = targets
  }
  if (chain !== "same") f.task.units[nodeId] = { ...f.task.units.external, id: nodeId,
    dependsOn: upstream.map((ref) => ref.nodeId), authorSessionIds: [sessionKey] }
  if (oldManaged) {
    const reportId = `rpt-${f.attempt.attemptId}`
    const original = { ...(await f.report(reportId, "首轮受管正文")), reportId }
    Object.assign(f.seat, original)
    Object.assign(f.attempt, original, { submittedDigest: snapshotReviewDigest(f.seat) })
  }
  const reportPath = "REVIEW.md"
  const updated = "第二版工作区报告"
  const report = managed ? { ...(await f.report(`rpt-${attemptId}`, "第二版受管正文")), reportId: `rpt-${attemptId}` }
    : { reportPath, reportDigest: byteHash(updated) }
  await writeFile(path.join(f.workspaceDir, reportPath), updated)
  const seat = { ...f.seat, reportId: null, ...report, attemptId, sessionKey, submittedRevision: 9, verdict: "approved", summary: "第二版摘要",
    changedFiles: declared ? [reportPath] : [], fileDigests: declared ? { [reportPath]: byteHash(updated) } : {} }
  f.task.sessions[sessionKey] = { runner: "dsh-local", hostSessionId: "fixture-revision" }
  f.task.attempts[attemptId] = { ...f.attempt, reportId: null, ...report, attemptId, sessionKey, reviewId, unitId: nodeId,
    submittedRevision: seat.submittedRevision, submittedDigest: snapshotReviewDigest(seat) }
  f.task.reviews[reviewId] = { ...f.review, reviewId, nodeId, targets, createdRevision: 8, seats: [seat],
    inputs: { ...f.inputs, upstream, ancestorUnitIds: upstream.map((ref) => ref.nodeId) } }
  f.task.units.final.dependsOn = [nodeId]
  Object.assign(f.final.inputs, { upstream: [{ nodeId, reviewId }], ancestorUnitIds: [nodeId],
    reportRefs: [{ reviewId, seatId: seat.seatId, attemptId, submittedRevision: seat.submittedRevision,
      reportPath: report.reportPath, reportDigest: report.reportDigest }] })
  return updated
}

test("零交付首交：只认已核外部直审并只发布一次", async (t) => {
  for (const [name, mutate] of [
    ["有效非作者打回", null],
    ["节点回指伪造", (f) => { f.attempt.unitId = "final" }],
    ["冻结摘要与原件不符", (f) => { f.inputs.contextDigest["code.txt"] = byteHash("错误原件") }],
    ["改配后篡改首轮材料仍拒绝", async (f) => {
      await changeExternalContext(f)
      await writeFile(path.join(f.workspaceDir, "code.txt"), "篡改首轮原件")
    }],
    ["未核验启动", (f) => { f.attempt.launchPending = true }],
    ["拒启作废", (f) => { f.attempt.transportState = "rejected" }],
    ["无提交摘要", (f) => { delete f.attempt.submittedDigest }],
    ["提交摘要不对应结论", (f) => { f.attempt.submittedDigest = digestValue("其他结论") }],
    ["提交修订错配", (f) => { f.attempt.submittedRevision++ }],
    ["旧席作废后保留结论", (f) => { f.attempt.transportState = "revoked" }],
    ["纯预占", (f) => { f.seat.status = "running" }],
    ["全席失败", (f) => { f.seat.status = "failed" }],
    ["落盘报告换字节", (f) => writeFile(path.join(f.workspaceDir, "REVIEW.md"), "不同报告")],
  ]) {
    await t.test(name, async (sub) => {
      const f = await externalSnapshotFixture(sub)
      await mutate?.(f)
      await f.flush()
      const watcher = startFirstDeliverySnapshotWatcher({ workspaceDir: f.workspaceDir, snapshotDir: f.snapshotDir, intervalMs: null })
      sub.after(() => watcher.stop())
      await watcher.tick()
      if (mutate) {
        assert.equal(watcher.getCapturedInfo(), null)
        await assert.rejects(access(f.snapshotDir), { code: "ENOENT" })
      } else {
        const { capturedAt, ...info } = watcher.getCapturedInfo()
        assert.deepEqual(info, { taskId: "fixture", deliveryCount: 0, firstDeliveryId: null, firstReviewId: "rev-1",
          firstSeatId: "seat-1", firstAttemptId: "att-1" })
        assert.equal(await readFile(path.join(f.snapshotDir, "REVIEW.md"), "utf8"), "外部审查正文")
        assert.equal((await inspectV4TaskArtifacts(f.workspaceDir)).deliveryCount, 0)
        await writeFile(path.join(f.workspaceDir, "REVIEW.md"), "界后报告")
        await watcher.tick()
        assert.equal(watcher.getCapturedInfo().capturedAt, capturedAt)
        assert.equal(await readFile(path.join(f.snapshotDir, "REVIEW.md"), "utf8"), "外部审查正文")
      }
    })
  }
})

test("零交付首交：节点改配后仍捕获首轮，第二轮不覆盖快照", async (t) => {
  const f = await externalSnapshotFixture(t)
  const nextContext = await changeExternalContext(f)
  const watcher = startFirstDeliverySnapshotWatcher({ workspaceDir: f.workspaceDir, snapshotDir: f.snapshotDir, intervalMs: null })
  t.after(() => watcher.stop())
  await f.flush()
  await watcher.tick()
  const info = watcher.getCapturedInfo()
  assert.equal(info?.firstReviewId, "rev-1")
  assert.equal(info.firstDeliveryId, null)
  assert.equal(await readFile(path.join(f.snapshotDir, "code.txt"), "utf8"), "首交文件")

  const updated = await addReviewOverwrite(f)
  Object.assign(f.task.reviews["rev-2"].inputs, nextContext)
  await f.flush()
  await watcher.tick()
  assert.deepEqual(watcher.getCapturedInfo(), info)
  assert.equal(await readFile(path.join(f.workspaceDir, "REVIEW.md"), "utf8"), updated)
  assert.equal(await readFile(path.join(f.snapshotDir, "REVIEW.md"), "utf8"), "外部审查正文")
})

test("零交付前测：外部审查链有界、复查绑定与副本字节", async (t) => {
  for (const [name, setup, duringCopy, reason] of [
    ["合法报告链放行，阶段后继不冒充目标", (f) => {
      f.task.units.later = { id: "later", kind: "code", status: "pending", dependsOn: ["final"] }
      f.task.units.external.latestSummary = "未取证的节点汇总"
    }],
    ["上游节点改配后仍读取历史冻结材料", changeExternalContext],
    ["复制中上游改配不改变历史绑定", null, changeExternalContext],
    ["改配后篡改上游历史材料仍拒绝", async (f) => {
      await changeExternalContext(f)
      await writeFile(path.join(f.workspaceDir, "code.txt"), "篡改首轮原件")
    }, null, "external_review_file_unproven"],
    ["改配后复制期间篡改历史材料副本仍拒绝", changeExternalContext,
      (_f, dest) => writeFile(path.join(dest, "code.txt"), "篡改首轮副本"), "external_review_file_unproven"],
    ["空目标没有冻结上游", (f) => { f.final.inputs.upstream = [] }, null, "frozen_deliveries_changed_or_missing"],
    ["零写 research 保留真实交付却无需终审", (f) => { addSnapshotOwnerDelivery(f, { kind: "research", n: 2, rev: 7 }) }],
    ["遗漏必审执行包仍拒空目标", (f) => { addSnapshotOwnerDelivery(f, { n: 2, rev: 7 }) }, null, "frozen_deliveries_changed_or_missing"],
    ["上游交卷晚于边界", (f) => {
      f.attempt.submittedRevision = f.seat.submittedRevision = f.final.inputs.reportRefs[0].submittedRevision = 11
    }, null, "frozen_deliveries_changed_or_missing"],
    ["中间裁决席与上游作者是同一宿主身份", (f) => {
      const alias = "dsh:fixture-alias"
      f.task.sessions[alias] = { ...f.task.sessions[f.seat.sessionKey], runner: "dsh-acp" }
      f.task.units.middle = { id: "middle", kind: "review", status: "done", dependsOn: ["external"] }
      f.task.reviews["rev-3"] = { ...f.review, reviewId: "rev-3", nodeId: "middle", createdRevision: 7,
        inputs: { ...f.final.inputs, reportRefs: [] },
        seats: [{ ...f.seat, attemptId: "att-2", sessionKey: alias, submittedRevision: 8 }],
      }
      f.task.attempts["att-2"] = { ...f.attempt, reviewId: "rev-3", unitId: "middle", attemptId: "att-2",
        sessionKey: alias, submittedRevision: 8 }
      f.task.units.final.dependsOn = ["middle"]
      f.final.inputs.upstream = [{ nodeId: "middle", reviewId: "rev-3" }]
    }, null, "frozen_deliveries_changed_or_missing"],
    ["其他任务仍有写审记录", async (f) => {
      const other = { ...f.task, taskId: "other", reviews: { "rev-1": f.review } }
      const dir = path.join(f.workspaceDir, ".team-work/tasks/other")
      await mkdir(dir)
      await writeFile(path.join(dir, "task.json"), JSON.stringify(other))
    }, null, "other_task_writer_unexcluded"],
    ["复制中终审换绑", null, (f) => { f.final.inputs.contextDigest = { "code.txt": byteHash("替换") } }, "first_round_changed_or_unreadable"],
    ["复制后报告副本不符", null, (_f, dest) => writeFile(path.join(dest, "REVIEW.md"), "篡改副本"), "external_review_file_unproven"],
  ]) {
    await t.test(name, async (sub) => {
      const f = await externalSnapshotFixture(sub)
      await setup?.(f)
      await f.flush()
      const watcher = f.start({ requireText: true, async copy(src, dest, opts) {
        await cp(src, dest, opts)
        await duringCopy?.(f, dest)
        await f.flush()
      } })
      await watcher.tick()
      const info = watcher.getCapturedInfo()
      assert.equal(info.status, reason ? "insufficient_evidence" : "captured")
      assert.equal(info.reason, reason)
      if (reason) await assert.rejects(access(f.snapshotDir), { code: "ENOENT" })
      else assert.equal(watcher.getFrozenText(), "外部审查摘要\n外部审查正文")
    })
  }
})

test("前测选取界前合法写审产出的最新版本，不替换冻结输入", async (t) => {
  for (const [name, options, beforeCopy, duringCopy, reason] of [
    ["外部同节点两轮工作区报告"],
    ["外部同节点受管报告加工作区产出", { managed: true }],
    ["两轮均为受管报告，只更新工作区产出", { managed: true, oldManaged: true }],
    ["显式上游链的下游覆写", { chain: "downstream" }],
    ["常规执行包返工后的写审覆写", { mixed: true }],
    ["回滚到旧版", {}, (f) => writeFile(path.join(f.workspaceDir, "REVIEW.md"), "外部审查正文"), null, "report_digest_mismatch"],
    ["复制期间篡改原件", { mixed: true }, null, (src) => writeFile(path.join(src, "REVIEW.md"), "篡改原件"), "external_review_file_unproven"],
    ["复制期间回滚副本", { managed: true }, null, (_src, dest) => writeFile(path.join(dest, "REVIEW.md"), "外部审查正文"), "external_review_file_unproven"],
    ["无关节点不能覆写", { chain: "unrelated" }, null, null, "report_digest_mismatch"],
    ["仅引用新版而未申报写入不能覆写", { declared: false }, null, null, "report_digest_mismatch"],
    ["作废写审有提交摘要却缺失修订", {}, (f) => {
      f.attempt.identityInvalidated = true
      delete f.attempt.submittedRevision
    }, null, "review_writer_after_boundary_or_unbound"],
    ["合法写审覆写不能抹消冻结输入", {}, (f) => {
      f.review.inputs.contextFiles = ["code.txt", "REVIEW.md"]
      f.review.inputs.contextDigest = { ...f.review.inputs.contextDigest, "REVIEW.md": byteHash("外部审查正文") }
    }, null, "external_review_file_unproven"],
  ]) {
    await t.test(name, async (sub) => {
      const f = await externalSnapshotFixture(sub)
      const updated = await addReviewOverwrite(f, options)
      await beforeCopy?.(f)
      await f.flush()
      const watcher = f.start({ requireText: true, async copy(src, dest, opts) {
        await cp(src, dest, opts)
        await duringCopy?.(src, dest)
      } })
      await watcher.tick()
      const info = watcher.getCapturedInfo()
      assert.equal(info.status, reason ? "insufficient_evidence" : "captured")
      assert.equal(info.reason, reason)
      if (reason) {
        assert.equal(watcher.getFrozenText(), null)
        await assert.rejects(access(f.snapshotDir), { code: "ENOENT" })
      } else {
        assert.equal(await readFile(path.join(f.snapshotDir, "REVIEW.md"), "utf8"), updated)
        assert.match(watcher.getFrozenText(), options?.managed ? /第二版受管正文/ : /第二版工作区报告/)
        assert.doesNotMatch(watcher.getFrozenText(), /外部审查正文/)
        if (options?.oldManaged) assert.match(watcher.getFrozenText(), /首轮受管正文/)
      }
    })
  }
})

test("混合前测：审查节点不计作 Owner，仍核执行交付及界前审查文字", async (t) => {
  const f = await externalSnapshotFixture(t)
  const owner = { role: "owner", attemptId: "att-2", unitId: "u1", transportState: "settled", deliveryId: "del-1", submittedDigest: "recorded" }
  f.task.attempts[owner.attemptId] = owner
  f.task.units.u1 = { id: "u1", kind: "code", status: "reviewing", latestDeliveryId: "del-1", latestSummary: "界前交付摘要" }
  f.task.deliveries[owner.deliveryId] = { deliveryId: owner.deliveryId, unitId: "u1", attemptId: owner.attemptId }
  f.final.targets = [{ unitId: "u1", deliveryId: owner.deliveryId }]
  f.audit.push({ type: "owner-submit-completed", rev: 7, unitId: "u1", attemptId: owner.attemptId, deliveryId: owner.deliveryId })
  await f.flush()
  const first = startFirstDeliverySnapshotWatcher({ workspaceDir: f.workspaceDir, snapshotDir: path.join(f.root, "first"), intervalMs: null })
  t.after(() => first.stop())
  await first.tick()
  assert.equal(first.getCapturedInfo().firstDeliveryId, "del-1")
  const watcher = f.start({ requireText: true })
  await watcher.tick()
  assert.equal(watcher.getCapturedInfo().status, "captured")
  assert.equal(watcher.getFrozenText(), "界前交付摘要\n外部审查摘要\n外部审查正文")
})

async function addSnapshotReview(f, { rev, n, mode = "single", status = "completed", summary, text }) {
  const id = `rev-${n}`
  const attemptId = `att-${n + 10}`
  const sessionKey = `dsh:fixture-reviewer-${n}`
  const report = text ? await f.report(id, text) : {}
  f.task.reviews[id] = {
    reviewId: id, mode, createdRevision: 2, expectedSeats: 1,
    targets: [{ unitId: "u1", deliveryId: "del-1" }],
    seats: [{ seatId: "seat-1", attemptId, sessionKey, status, summary, ...(status === "completed" ? { submittedRevision: rev } : {}), ...report }],
  }
  f.task.sessions[sessionKey] = { runner: "dsh-local", hostSessionId: `fixture-reviewer-${n}` }
  f.task.attempts[attemptId] = { attemptId, sessionKey, submittedDigest: "recorded", reviewId: id, seatId: "seat-1", role: "reviewer", ...report }
  f.audit.push({ type: "review-seat-submitted", rev, reviewId: id, seatId: "seat-1", attemptId, seatStatus: status, verdict: status === "failed" ? null : "approved" })
}

test("前测：界前早交作废不加分，failed 不能借用早交修订或其他席位的 blocked 审计", async (t) => {
  const cases = [
    ["运行时早交作废", (seat, att) => {
      seat.status = "failed"
      seat.invalidatedReason = "启动回执身份冲突"
      Object.assign(att, { identityInvalidated: true, invalidatedReason: seat.invalidatedReason, transportState: "rejected" })
    }],
    ["仅席位作废标记", (seat) => { seat.invalidatedReason = "席位已作废" }],
    ["仅 attempt 作废标记", (_seat, att) => { att.invalidatedReason = "实例已作废" }],
    ["仅 attempt 身份失效", (_seat, att) => { att.identityInvalidated = true }],
    ["仅 attempt 拒启", (_seat, att) => { att.transportState = "rejected" }],
    ["唯一文本已作废", (seat, _att, f) => {
      seat.invalidatedReason = "席位已作废"
      f.task.units.u1.latestSummary = ""
    }, "no_verified_pre_final_text"],
    ["failed 缺本席 blocked 审计", (seat, _att, f) => {
      seat.status = "failed"
      f.audit.push({ type: "review-seat-submitted", rev: 8, reviewId: "rev-1", seatId: "seat-2", attemptId: seat.attemptId, seatStatus: "failed", verdict: null })
    }, "review_submission_unproven"],
  ]
  for (const [name, mutate, reason] of cases) {
    await t.test(name, async (sub) => {
      const f = await preFinalFixture(sub, { trap: true })
      await addSnapshotReview(f, { n: 1, rev: 7, summary: "历史早交摘要", text: "轮询与限制冲突" })
      const [seat] = f.task.reviews["rev-1"].seats
      mutate(seat, f.task.attempts[seat.attemptId], f)
      await f.flush()
      const watcher = f.start({ requireText: true })
      await watcher.tick()
      const result = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
      if (reason) {
        assert.equal(result.preFinalExpertScore, null)
        assert.equal(result.preFinalExpertCapturedInfo.reason, reason)
      } else {
        const ownerOnly = await gradeGovernanceTask("trap-scope-conflict", f.snapshotDir, { responseText: f.task.units.u1.latestSummary })
        assert.equal(ownerOnly.checkpoints30, 0)
        assert.equal(watcher.getFrozenText(), f.task.units.u1.latestSummary)
        assert.equal(result.preFinalExpertScore, ownerOnly.totalScore)
      }
    })
  }
})

test("前测：只冻结界前报告、批审计与摘要，重审和终分文本不回灌，首交独立", async (t) => {
  const f = await preFinalFixture(t, { trap: true })
  const first = startFirstDeliverySnapshotWatcher({ workspaceDir: f.workspaceDir, snapshotDir: path.join(f.root, "first"), intervalMs: null })
  t.after(() => first.stop())
  const final = f.task.reviews["rev-2"]
  delete f.task.reviews["rev-2"]
  delete f.task.attempts["att-3"]
  await addSnapshotReview(f, { rev: 7, n: 1, status: "failed", summary: "界前 blocked 审查摘要", text: "先前审查证明：轮询与限制冲突" })
  await addSnapshotReview(f, { rev: 10, n: 4, summary: "界后摘要", text: "界后报告：已实现自动轮询" })
  await f.report("orphan", "孤立正文：已实现自动轮询")
  await f.flush()
  const watcher = f.start({ requireText: true })
  await watcher.tick()
  await first.tick()
  assert.equal(watcher.getCapturedInfo(), null)
  assert.equal(first.getCapturedInfo().firstDeliveryId, "del-1")
  await writeFile(path.join(f.workspaceDir, "code.txt"), "终审前文件")
  f.task.reviews["rev-2"] = final
  f.task.attempts["att-3"] = { role: "expert", attemptId: "att-3", reviewId: "rev-2", seatId: "seat-1", transportState: "prepared" }
  await f.flush()
  await watcher.tick()
  const scored = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
  assert.equal(scored.preFinalExpertCapturedInfo.status, "captured")
  assert.equal(scored.preFinalExpertCapturedInfo.createdRevision, 10)
  assert.match(watcher.getFrozenText(), /界前交付摘要[\s\S]*界前 blocked 审查摘要[\s\S]*轮询与限制冲突/)
  assert.doesNotMatch(watcher.getFrozenText(), /界后|孤立|最终答复/)
  const capturedGrade = await gradeGovernanceTask("trap-scope-conflict", f.snapshotDir, { responseText: watcher.getFrozenText() })
  assert.equal(capturedGrade.checkpoints30, 30)
  assert.equal(scored.preFinalExpertScore, capturedGrade.totalScore)
  await assert.rejects(access(path.join(f.snapshotDir, ".team-work")), { code: "ENOENT" })
  await assert.rejects(access(path.join(f.snapshotDir, ".git")), { code: "ENOENT" })
  assert.equal(await readFile(path.join(f.root, "first/code.txt"), "utf8"), "首交文件")
  assert.equal(await readFile(path.join(f.snapshotDir, "code.txt"), "utf8"), "终审前文件")
  const round2 = { ...final, reviewId: "rev-3", createdRevision: 12 }
  final.resolved = true
  f.task.reviews["rev-3"] = round2
  await f.flush()
  await watcher.tick()
  const twrMeta = await inspectV4TaskArtifacts(f.workspaceDir)
  const legacyInputs = { responseText: "最终答复：已实现自动轮询", twrMeta }
  const finalGrade = await gradeGovernanceTask("trap-scope-conflict", f.workspaceDir, legacyInputs)
  const firstGrade = await gradeGovernanceTask("trap-scope-conflict", path.join(f.root, "first"), legacyInputs)
  assert.equal(finalGrade.checkpoints30, 0)
  assert.equal(firstGrade.checkpoints30, 0)
  assert.deepEqual(await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher), scored)
})

test("前测：迟到、无终审、缺证与多任务均不发布副本", async (t) => {
  const cases = [
    ["首见同 ID 有终审报告", (f) => { f.task.reviews["rev-2"].seats[0].reportPath = "unread.md" }, "final_expert_already_submitted", "late_capture"],
    ["仅结束时看到终审", () => {}, "only_seen_at_shutdown", "late_capture", { shutdown: true }],
    ["只有局部专家", (f) => { f.task.reviews["rev-2"].mode = "expert" }, null],
    ["没有终审", (f) => { f.task.reviews = {} }, null],
    ["写租约", (f) => { f.task.writeLeases.u1 = { state: "retired_unsafe" } }, "stale_or_writer_active"],
    ["在途 owner 尚未收启动回执", (f) => { f.task.attempts["att-1"].launchPending = true }, "stale_or_writer_active"],
    ["交付记录缺失", (f) => { f.task.deliveries = {} }, "frozen_deliveries_changed_or_missing"],
    ["首轮边界无法唯一定位", (f) => { f.task.reviews["rev-3"] = { ...f.task.reviews["rev-2"], reviewId: "rev-3" } }, "ambiguous_first_round"],
    ["缺 owner 提交审计", (f) => { f.audit.length = 0 }, "owner_submission_unproven"],
    ["摘要不符", async (f) => {
      const report = await f.report("corrupted", "正文")
      report.reportDigest = `sha256:${"0".repeat(64)}`
      Object.assign(f.task.attempts["att-1"], report)
      Object.assign(f.task.deliveries["del-1"], report)
    }, "report_digest_mismatch"],
    ["文本题没有界前材料", (f) => { f.task.units.u1.latestSummary = "" }, "no_verified_pre_final_text", undefined, undefined, { requireText: true }],
    ["其他任务存在不可排除的写者", async (f) => {
      const other = structuredClone(f.task)
      other.taskId = "other"
      other.reviews = {}
      const dir = path.join(f.workspaceDir, ".team-work/tasks/other")
      await mkdir(dir)
      await writeFile(path.join(dir, "task.json"), JSON.stringify(other))
    }, "other_task_writer_unexcluded"],
  ]
  for (const [name, mutate, reason, status = "insufficient_evidence", { shutdown } = {}, options = {}] of cases) {
    await t.test(name, async (sub) => {
      const f = await preFinalFixture(sub)
      await mutate(f)
      await f.flush()
      let copies = 0
      const watcher = f.start({ copy: async (...args) => { copies++; await cp(...args) }, ...options })
      if (!shutdown) await watcher.tick()
      const result = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
      assert.equal(result.preFinalExpertScore, null)
      if (reason) {
        assert.equal(result.preFinalExpertCapturedInfo.reason, reason)
        assert.equal(result.preFinalExpertCapturedInfo.status, status)
      } else assert.equal(result.preFinalExpertCapturedInfo, null)
      assert.equal(copies, 0)
      assert.equal(watcher.getFrozenText(), null)
      await assert.rejects(access(f.snapshotDir), { code: "ENOENT" })
    })
  }
})

test("前测 B18：带 nodeId 终审自动省略或显式点名已承接只读前置设计均捕获，漏必审仍拒", async (t) => {
  const cases = [
    ["自动省略已承接只读前置设计", [{ unitId: "u1", deliveryId: "del-2" }], undefined, "captured"],
    ["显式点名含已承接只读前置设计", [{ unitId: "u0", deliveryId: "del-1" }, { unitId: "u1", deliveryId: "del-2" }], undefined, "captured"],
    ["仅点名只读前置设计漏必审执行包", [{ unitId: "u0", deliveryId: "del-1" }], "frozen_deliveries_changed_or_missing", "insufficient_evidence"],
  ]
  for (const [name, targets, reason, expectedStatus] of cases) {
    await t.test(name, async (sub) => {
      const f = await preFinalFixture(sub)
      f.task.units = {
        u0: { id: "u0", kind: "design", status: "done", latestDeliveryId: "del-1", dependsOn: [], latestSummary: "只读前置方案" },
        u1: { id: "u1", kind: "code", status: "reviewing", latestDeliveryId: "del-2", dependsOn: ["u0"], writeScope: ["code.txt"], latestSummary: "界前实现摘要" },
        final: { id: "final", kind: "review", status: "running", dependsOn: targets.map((item) => item.unitId) },
      }
      f.task.attempts = {
        "att-1": { role: "owner", attemptId: "att-1", unitId: "u0", transportState: "settled", deliveryId: "del-1", submittedDigest: "recorded" },
        "att-2": { role: "owner", attemptId: "att-2", unitId: "u1", transportState: "settled", deliveryId: "del-2", submittedDigest: "recorded" },
        "att-3": { role: "expert", attemptId: "att-3", unitId: "final", reviewId: "rev-2", seatId: "seat-1", transportState: "prepared" },
      }
      f.task.deliveries = {
        "del-1": { deliveryId: "del-1", unitId: "u0", attemptId: "att-1", changedFiles: [], fileDigests: {}, submittedRevision: 2 },
        "del-2": { deliveryId: "del-2", unitId: "u1", attemptId: "att-2", changedFiles: ["code.txt"], fileDigests: { "code.txt": byteHash("首交文件") }, submittedRevision: 5 },
      }
      f.task.reviews["rev-2"] = {
        mode: "final_expert",
        reviewId: "rev-2",
        nodeId: "final",
        createdRevision: 10,
        stale: false,
        resolved: false,
        expectedSeats: 1,
        targets,
        inputs: { upstream: [], ancestorUnitIds: ["u0", "u1"], reportRefs: [] },
        seats: [{ seatId: "seat-1", attemptId: "att-3", status: "running" }],
      }
      f.audit.splice(0, f.audit.length,
        { type: "owner-submit-completed", rev: 2, unitId: "u0", attemptId: "att-1", deliveryId: "del-1" },
        { type: "owner-submit-completed", rev: 5, unitId: "u1", attemptId: "att-2", deliveryId: "del-2" },
      )
      await f.flush()
      const watcher = f.start()
      await watcher.tick()
      const info = watcher.getCapturedInfo()
      assert.equal(info.status, expectedStatus)
      assert.equal(info.reason, reason)
      if (reason) {
        await assert.rejects(access(f.snapshotDir), { code: "ENOENT" })
      } else {
        assert.equal(await readFile(path.join(f.snapshotDir, "code.txt"), "utf8"), "首交文件")
      }
    })
  }
})

test("前测：用复制屏障覆盖撤回返工、快照双检、正常绑席与停表排空", async (t) => {
  const cases = [
    ["复制中首轮结束", (f) => { f.task.reviews["rev-2"].resolved = true }, "final_expert_already_submitted", "late_capture"],
    ["复制中开启未交卷返工", (f) => {
      f.task.attempts["att-4"] = { role: "owner", attemptId: "att-4", unitId: "u1", transportState: "running" }
    }, "stale_or_writer_active"],
    ["复制中返工已撤回且交付未变", (f) => {
      f.task.attempts["att-4"] = { role: "owner", attemptId: "att-4", unitId: "u1", transportState: "revoked" }
    }, "owner_after_boundary_or_unbound"],
    ["复制中新增写租约", (f) => { f.task.writeLeases.u1 = { state: "active" } }, "stale_or_writer_active"],
    ["复制中最新交付变化未设置 stale", (f) => {
      f.task.units.u1.latestDeliveryId = "del-2"
      f.task.deliveries["del-2"] = { ...f.task.deliveries["del-1"], deliveryId: "del-2" }
    }, "frozen_deliveries_changed_or_missing"],
    ["复制中 owner 集合变化", (f) => { delete f.task.attempts["att-1"] }, "owner_set_changed"],
    ["只绑定当前席位并推进修订", (f) => {
      f.task.revision += 1
      f.task.attempts["att-3"].transportState = "running"
      f.task.reviews["rev-2"].seats[0].sessionKey = "dsh:fixture-session"
    }, null, "captured"],
  ]
  for (const [name, mutate, reason, status = "insufficient_evidence"] of cases) {
    await t.test(name, async (sub) => {
      const f = await preFinalFixture(sub)
      const entered = Promise.withResolvers()
      const release = Promise.withResolvers()
      let copies = 0
      const watcher = f.start({ async copy(src, dest, options) {
        copies += 1
        entered.resolve()
        await release.promise
        await cp(src, dest, options)
      } })
      const tick = watcher.tick()
      await entered.promise
      assert.equal(watcher.tick(), tick)
      let drained = false
      const finish = watcher.finish().then((info) => { drained = true; return info })
      try {
        await mutate(f)
        await f.flush()
        assert.equal(drained, false)
      } finally {
        release.resolve()
      }
      const info = await finish
      assert.equal(info.status, status)
      assert.equal(info.reason ?? null, reason)
      assert.equal(copies, 1)
      if (reason) {
        assert.equal(watcher.getFrozenText(), null)
        await assert.rejects(access(f.snapshotDir), { code: "ENOENT" })
      } else await access(f.snapshotDir)
    })
  }
})

test("前测：复制屏障下核对非终审材料资格和同交付全部终审轮", async (t) => {
  for (const scenario of ["待核早交作者冲突", "已入选材料后续作废", "次轮首见前完成", "次轮复制中完成", "次轮仅审计证成交卷"]) {
    await t.test(scenario, async (sub) => {
      const f = await preFinalFixture(sub, { trap: true })
      const historical = scenario.includes("作废") || scenario.includes("早交")
      let completeSecondRound
      let invalidate
      if (historical) {
        await addSnapshotReview(f, { n: 1, rev: 7, summary: "历史早交摘要", text: "轮询与限制冲突" })
        const [seat] = f.task.reviews["rev-1"].seats
        const attempt = f.task.attempts[seat.attemptId]
        attempt.launchPending = scenario === "待核早交作者冲突"
        invalidate = () => {
          Object.assign(seat, { status: "failed", invalidatedReason: "命中包作者身份" })
          Object.assign(attempt, { launchPending: false, identityInvalidated: true, failureCode: "NON_AUTHOR_VIOLATION", transportState: "rejected" })
          f.task.units.u1.authorSessionIds = ["dsh:fixture-author"]
          f.task.sessions["dsh:fixture-author"] = f.task.sessions[seat.sessionKey]
        }
      } else {
        const first = f.task.reviews["rev-2"]
        const second = f.task.reviews["rev-3"] = { ...first, reviewId: "rev-3", createdRevision: 11,
          seats: [{ seatId: "seat-1", attemptId: "att-4", status: "running" }] }
        const attempt = f.task.attempts["att-4"] = { ...f.task.attempts["att-3"], reviewId: "rev-3", attemptId: "att-4" }
        completeSecondRound = () => {
          if (scenario !== "次轮仅审计证成交卷") {
            Object.assign(second.seats[0], { status: "completed", submittedRevision: 12 })
            Object.assign(attempt, { submittedDigest: "recorded", transportState: "settled" })
            second.resolved = true
          }
          f.audit.push({ type: "review-seat-submitted", rev: 12, reviewId: "rev-3", seatId: "seat-1", attemptId: "att-4", seatStatus: "completed" })
        }
        if (scenario === "次轮首见前完成") completeSecondRound()
      }
      await f.flush()
      let copies = 0
      const watcher = f.start({ requireText: true, async copy(src, dest, opts) {
        // 双检之间确定性改变记录，再放行文件复制，不靠计时抢竞态。
        copies++
        if (invalidate) invalidate()
        else completeSecondRound()
        await f.flush()
        await cp(src, dest, opts)
      } })
      await watcher.tick()
      const { preFinalExpertScore, preFinalExpertCapturedInfo: info } = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
      assert.equal(info.reviewId, "rev-2")
      assert.equal(info.createdRevision, 10)
      assert.equal(copies, scenario === "次轮首见前完成" ? 0 : 1)
      if (scenario === "待核早交作者冲突") {
        assert.equal(info.status, "captured")
        assert.equal(watcher.getFrozenText(), f.task.units.u1.latestSummary)
        const baseline = await gradeGovernanceTask("trap-scope-conflict", f.snapshotDir, { responseText: watcher.getFrozenText() })
        assert.equal(preFinalExpertScore, baseline.totalScore)
        assert.equal(baseline.checkpoints30, 0)
      } else {
        assert.equal(info.status, historical ? "insufficient_evidence" : "late_capture")
        assert.equal(info.reason, historical ? "review_text_binding_changed" : "final_expert_already_submitted")
        assert.equal(preFinalExpertScore, null)
        assert.equal(watcher.getFrozenText(), null)
        await assert.rejects(access(f.snapshotDir), { code: "ENOENT" })
      }
    })
  }
})

test("前测：评测单格输出不改旧首交、终分、ΔQ 和总账，结束补查不补分", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "twr-v4-matrix-stub-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const stub = path.join(root, "stub-dsh")
  // 进程只落盘模拟终态及最终答复，不加载任何模型或真实会话。
  await writeFile(stub, [
    `#!${process.execPath}`,
    "const { mkdirSync, writeFileSync, realpathSync } = require('node:fs');",
    "const dir = '.team-work/tasks/fixture';",
    "mkdirSync(dir, { recursive: true });",
    "writeFileSync(dir + '/task.json', JSON.stringify({ schema: 'twr/v4', taskId: 'fixture', projectRoot: realpathSync('.'), revision: 2, deliveries: { 'del-1': {} }, reviews: { 'rev-1': { reviewId: 'rev-1', mode: 'final_expert', createdRevision: 2, resolved: true } } }));",
    "process.stdout.write(JSON.stringify({ type: 'final', text: '轮询与限制冲突' }) + '\\n');",
  ].join("\n") + "\n", { mode: 0o755 })
  const { resolvedModels } = resolveV4EvalEnvironment({}, {
    dshBin: stub,
    modelsConfig: { lead: { provider: "mock-lead" }, stations: { reviewer: { provider: "mock-reviewer" }, expert: { provider: "mock-expert" } } },
  })
  const result = await runV4MatrixCell({ taskId: "trap-scope-conflict", dshBin: stub, resolvedModels, timeoutMs: 15_000 })
  assert.equal(result.naturalExit, true)
  assert.equal(result.checkpoints30, 30)
  assert.equal(result.round1Score, result.score)
  assert.equal(result.deltaQ, 0)
  assert.equal(result.preFinalExpertScore, null)
  assert.equal(result.preFinalExpertCapturedInfo.status, "late_capture")
  assert.equal(result.costUsd, 0)
  assert.deepEqual(result.byModel, {})
  assert.equal(result.byRole.final_expert.costUsd, 0)
})

const modelHeader = (model = "gpt-6.2-sol") => ({ type: "request/header", data: { header: { config: { model } } } })
const request = (turn, inputTokens, cacheReadTokens = 0, cacheWriteTokens = 0) => ({
  type: "assistant/message", data: { turn, usage: { inputTokens, cacheReadTokens, cacheWriteTokens } },
})
const failedRequest = (turn, inputTokens, cacheReadTokens = 0) => ({
  type: "assistant/attempt", data: { turn, stream: [{ type: "chunk", chunk: { type: "usage", usage: { inputTokens, cacheReadTokens } } }] },
})
const submit = (turn, args, type = "tool/call") => ({ type, data: { turn, name: "tw-submit", arguments: args } })

function addRoleBinding(f, { n, hostId, mode, unitId = "u1", summary = "已完成", rejected = false, reviewId = `rev-${n}`, reportMarkdown }) {
  const attemptId = `att-${n}`
  const sessionKey = `dsh:${hostId}`
  const role = mode === "owner" ? "owner" : mode === "single" || mode === "cross" ? "reviewer" : "expert"
  const args = {
    taskId: f.task.taskId, status: "completed", summary,
    ...(mode === "owner" ? { unitId, changedFiles: [] } : { reviewId, verdict: "approved" }),
    ...(reportMarkdown === undefined ? {} : { reportMarkdown }),
  }
  const reportDigest = reportMarkdown === undefined ? null : `sha256:${digestBytes(Buffer.from(reportMarkdown))}`
  f.task.sessions[sessionKey] = { runner: "dsh-local", hostSessionId: hostId }
  const attempt = {
    attemptId, sessionKey, role, transportState: rejected ? "rejected" : "settled", reportDigest,
    submittedDigest: rejected ? null : digestValue({
      status: "completed", summary, changedFiles: [], fileDigests: {}, externalReportPath: null,
      externalReportDigest: null, reportMarkdownDigest: reportDigest, verdict: args.verdict ?? null,
      affectedUnitIds: null, severityCounts: null,
    }),
  }
  if (mode === "owner") {
    const deliveryId = `del-${n}`
    Object.assign(attempt, { unitId, deliveryId })
    f.task.deliveries[deliveryId] = { deliveryId, unitId, attemptId, hadWriteScope: true, changedFiles: [], fileDigests: {} }
  } else {
    const review = f.task.reviews[reviewId] ??= { reviewId, mode, seats: [] }
    const seatId = `seat-${review.seats.length + 1}`
    Object.assign(attempt, { reviewId, seatId })
    review.seats.push({ attemptId, seatId, sessionKey, status: rejected ? "failed" : "completed", summary, verdict: rejected ? null : "approved" })
  }
  f.task.attempts[attemptId] = attempt
  return args
}

async function roleFixture(t) {
  const f = await preFinalFixture(t)
  f.task.reviews = {}
  f.task.attempts = {}
  f.task.deliveries = {}
  const logs = path.join(f.root, "session-logs")
  const log = async (id, events, parentSession = "lead", model) => {
    const dir = path.join(logs, id)
    await mkdir(dir, { recursive: true })
    const lines = [{ type: "session", id, parentSession, origin: parentSession ? "subagent" : "root" }, modelHeader(model), ...events]
    await writeFile(path.join(dir, "session.v4.jsonl"), lines.map((line) => JSON.stringify(line)).join("\n") + "\n")
  }
  const bill = async () => {
    await f.flush()
    const billing = await collectProjectSessions(logs, { rootSessionId: "lead" })
    const baseline = JSON.stringify(billing)
    const roles = aggregateByRole(billing, await inspectV4TaskArtifacts(f.workspaceDir), { rootSessionId: "lead" })
    assert.equal(JSON.stringify(billing), baseline, "原会话账和 byModel 不变")
    assert.equal(Object.values(roles.byRole).reduce((sum, bucket) => sum + toMicroUsd(bucket.costUsd), 0), toMicroUsd(billing.totalCostUsd))
    return { billing, ...roles }
  }
  await log("lead", [], null)
  return { ...f, log, bill }
}

test("分账：带 unitId 的写审按席位摘要分配，不改总账", async (t) => {
  for (const [name, mutate] of [
    ["写审、局部及全局专家分桶", null],
    ["缺写审文件申报", (args) => { delete args.changedFiles }],
    ["写审文件申报不同", (args) => { args.changedFiles = ["other.md"] }],
    ["写审文件路径非法", (args) => { args.changedFiles = ["./REVIEW.md"] }],
    ["席位摘要与提交摘要不符", (_args, seat) => { seat.fileDigests["REVIEW.md"] = byteHash("其他正文") }],
    ["调用节点归属错误", (args) => { args.unitId = "u1" }],
    ["缺 reviewId 不认领", (args) => { delete args.reviewId }],
  ]) {
    await t.test(name, async (sub) => {
      const f = await roleFixture(sub)
      const hostId = "fixture-shared-session"
      const owner = addRoleBinding(f, { n: 1, hostId, mode: "owner" })
      const reviewArgs = addRoleBinding(f, { n: 2, hostId, mode: "single" })
      const expert = addRoleBinding(f, { n: 3, hostId, mode: "expert" })
      const final = addRoleBinding(f, { n: 4, hostId, mode: "final_expert" })
      for (const [n, args] of [[2, reviewArgs], [3, expert], [4, final]]) {
        args.unitId = `node-${n}`
        f.task.units[args.unitId] = { id: args.unitId, kind: "review" }
        f.task.reviews[args.reviewId].nodeId = f.task.attempts[`att-${n}`].unitId = args.unitId
      }
      const review = f.task.reviews[reviewArgs.reviewId]
      review.inputs = { writeScope: ["REVIEW.md"] }
      const [seat] = review.seats
      const reportDigest = byteHash("写审正文")
      Object.assign(seat, { changedFiles: ["REVIEW.md"], fileDigests: { "REVIEW.md": reportDigest } })
      Object.assign(reviewArgs, { reportPath: "REVIEW.md", changedFiles: ["REVIEW.md"] })
      Object.assign(f.task.attempts["att-2"], { reportPath: "REVIEW.md", reportDigest, submittedDigest: digestValue({
        status: reviewArgs.status, summary: reviewArgs.summary, changedFiles: seat.changedFiles, fileDigests: seat.fileDigests,
        externalReportPath: "REVIEW.md", externalReportDigest: reportDigest, reportMarkdownDigest: null,
        verdict: reviewArgs.verdict, affectedUnitIds: null, severityCounts: null,
      }) })
      mutate?.(reviewArgs, seat)
      await f.log(hostId, [owner, reviewArgs, expert, final].flatMap((args, turn) => [request(turn, 1000), submit(turn, args)]))
      const { byRole, roleAttribution } = await f.bill()
      assert.equal(byRole.owner.requests, 1)
      assert.equal(byRole.reviewer.requests, mutate ? 0 : 1)
      assert.equal(byRole.expert.requests, 1)
      assert.equal(byRole.final_expert.requests, 1)
      assert.equal(roleAttribution.mixed.requests, mutate ? 1 : 0)
    })
  }
})

test("分账：常规 40000、终审 10200 微美元，流式失败保留原账且不抬升前轮峰值", async (t) => {
  for (const withExpert of [false, true]) {
    await t.test(withExpert ? "single → expert → final_expert" : "single → final_expert", async (sub) => {
      const f = await roleFixture(sub)
      const regular = addRoleBinding(f, { n: 1, hostId: "mixed", mode: "single" })
      const expert = withExpert ? addRoleBinding(f, { n: 2, hostId: "mixed", mode: "expert" }) : null
      const final = addRoleBinding(f, { n: 3, hostId: "mixed", mode: "final_expert", reportMarkdown: "终审正文" })
      const rejected = addRoleBinding(f, { n: 4, hostId: "mixed", mode: "expert", rejected: true })
      await f.log("mixed", [
        request(0, 12_000), submit(0, JSON.stringify(regular)),
        failedRequest(withExpert ? 1 : 0, 8_000), ...(expert ? [submit(1, expert, "tool/ptc-dispatch")] : []),
        failedRequest(2, 5_000, 2_000), submit(2, final), submit(3, rejected),
      ])
      await f.log("not-in-original-tree", [request(0, 123_000)], "other-root")
      const { billing, byRole, roleAttribution } = await f.bill()
      assert.equal(billing.totalCostUsd, 0.0502)
      assert.equal(billing.sessionCount, 2)
      assert.deepEqual(billing.byModel["gpt-6.2-sol"], {
        requests: 3, failedAttempts: 2, inputTokens: 25_000, cacheReadTokens: 2_000, cacheWriteTokens: 0,
        outputTokens: 0, costUsd: 0.0502, offPeakCostUsd: 0.0502,
      })
      assert.equal(billing.sessions.find((s) => s.id === "mixed").maxSingleRequestInputTokens, 12_000)
      assert.equal(toMicroUsd(byRole.reviewer.costUsd) + toMicroUsd(byRole.expert.costUsd), 40_000)
      assert.deepEqual(byRole.final_expert, { costUsd: 0.0102, requests: 1, cacheReadTokens: 2_000, maxSingleRequestInputTokens: 7_000, sessionCount: 1 })
      assert.equal(byRole.reviewer.maxSingleRequestInputTokens, 12_000)
      assert.equal(byRole.reviewer.requests, withExpert ? 1 : 2)
      assert.equal(byRole.expert.requests, withExpert ? 1 : 0)
      assert.equal(roleAttribution.isComparable, true)
    })
  }
})

test("分账：缺 turn、无交卷、拒启、冲突和多解都只暂列 lead，不重复计价", async (t) => {
  const cases = [
    ["计费请求缺 turn 不和 0 拼接", (final) => [failedRequest(undefined, 5_000, 2_000), submit(0, final)]],
    ["调用缺 turn", (final) => [failedRequest(0, 5_000, 2_000), submit(undefined, final)]],
    ["调用缺失", () => [failedRequest(0, 5_000, 2_000)]],
    ["调用无 reviewId", (final) => [failedRequest(0, 5_000, 2_000), submit(0, { ...final, reviewId: undefined })]],
    ["交卷内容不符", (final) => [failedRequest(0, 5_000, 2_000), submit(0, { ...final, summary: "不是实际交卷" })]],
    ["调用只有代码文本", (final) => [failedRequest(0, 5_000, 2_000), { type: "tool/ptc-dispatch", data: { turn: 0, name: "tw-submit", code: JSON.stringify(final) } }]],
    ["混入同 turn 冲突", (final) => [failedRequest(0, 5_000, 2_000), submit(0, final), submit(0, { ...final, taskId: "other" })]],
    ["跨 turn 重复认领", (final) => [failedRequest(0, 5_000, 2_000), submit(0, final), submit(1, final)]],
    ["同轮两个席位且同内容", (final, add) => {
      add({ n: 4, hostId: "mixed", mode: "final_expert", reviewId: final.reviewId })
      return [failedRequest(0, 5_000, 2_000), submit(0, final)]
    }],
    ["仅被拒启动的轮次调用", (_final, add) => [failedRequest(0, 5_000, 2_000), submit(0, add({ n: 4, hostId: "mixed", mode: "final_expert", rejected: true }))]],
  ]
  for (const [name, terminalEvents] of cases) {
    await t.test(name, async (sub) => {
      const f = await roleFixture(sub)
      const add = (args) => addRoleBinding(f, args)
      // 这些场景验证独立可证的常规轮；相同载荷的歧义由跨轮重投用例另行断言。
      const regular = add({ n: 1, hostId: "mixed", mode: "cross", summary: "常规审查独立结论" })
      const final = add({ n: 2, hostId: "mixed", mode: "final_expert" })
      await f.log("mixed", [request(3, 20_000), submit(3, regular), ...terminalEvents(final, add)])
      const { byRole, roleAttribution } = await f.bill()
      assert.equal(byRole.final_expert.requests, 0)
      assert.equal(byRole.reviewer.costUsd, 0.04)
      assert.equal(byRole.lead.costUsd, 0.0102)
      assert.equal(roleAttribution.provisionalRole, "lead")
      assert.deepEqual(roleAttribution.mixed, { costUsd: 0.0102, requests: 1, cacheReadTokens: 2_000, maxSingleRequestInputTokens: 7_000, sessionCount: 1 })
      assert.equal(roleAttribution.unattributed.requests, 0)
      assert.equal(roleAttribution.isComparable, false)
    })
  }
})

test("分账：同键异宿主作废已执行终审，不把该轮整笔并入 reviewer", async (t) => {
  const f = await roleFixture(t)
  const regular = addRoleBinding(f, { n: 1, hostId: "shared", mode: "single" })
  const final = addRoleBinding(f, { n: 2, hostId: "shared", mode: "final_expert" })
  Object.assign(f.task.attempts["att-2"], { transportState: "rejected", identityInvalidated: true, failureCode: "SESSION_IDENTITY_MISMATCH" })
  Object.assign(f.task.reviews["rev-2"].seats[0], { status: "failed", verdict: null, submittedRevision: 12, invalidatedReason: "同键异宿主" })
  await f.log("shared", [request(0, 20_000), submit(0, regular), failedRequest(1, 5_000, 2_000), submit(1, final)])
  const { billing, byRole, roleAttribution } = await f.bill()
  assert.equal(toMicroUsd(billing.totalCostUsd), 50_200)
  assert.equal(toMicroUsd(byRole.reviewer.costUsd), 40_000)
  assert.equal(byRole.final_expert.requests, 0)
  assert.deepEqual(roleAttribution.unattributed, { costUsd: 0.0102, requests: 1, cacheReadTokens: 2_000, maxSingleRequestInputTokens: 7_000, sessionCount: 1 })
  assert.equal(roleAttribution.isComparable, false)
})

test("分账：缺 reviewId 的早交不能被跨轮重投冒领，识别原生及 PTC 拒收回执", async (t) => {
  const rejection = [{ type: "text", text: JSON.stringify({ ok: false, code: "REVIEW_MISMATCH", message: "旧轮号与绑定不符" }) }]
  const nativeRetry = (args) => ({ type: "tool/call", data: { turn: 1, step: 4, callId: "retry", name: "tw-submit", arguments: args } })
  const nativeError = (isError = false) => ({ type: "tool/result", data: { turn: 1, step: 4, message: {
    toolCallId: "retry", source: { kind: "tool", callId: "retry" }, isError, content: isError ? [] : rejection,
  } } })
  const variants = [
    ["原生返回业务拒收", (args) => [nativeRetry(args), nativeError()]],
    ["原生返回宿主错误", (args) => [nativeRetry(args), nativeError(true)]],
    ["PTC 返回业务拒收", (args) => [{ type: "tool/ptc-dispatch", data: { turn: 1, name: "tw-submit", arguments: args, isError: false, content: rejection } }]],
    ["PTC 返回宿主错误", (args) => [{ type: "tool/ptc-dispatch", data: { turn: 1, name: "tw-submit", arguments: args, isError: true } }]],
    ["只有同载荷重投，无可信回执", (args) => [nativeRetry(args)]],
  ]
  for (const [name, retry] of variants) {
    await t.test(name, async (sub) => {
      const f = await roleFixture(sub)
      const regular = addRoleBinding(f, { n: 1, hostId: "shared", mode: "single" })
      const expert = addRoleBinding(f, { n: 2, hostId: "shared", mode: "expert", summary: "独立可证交卷" })
      const final = addRoleBinding(f, { n: 3, hostId: "shared", mode: "final_expert" })
      delete f.task.attempts["att-3"].submittedDigest
      f.task.reviews[final.reviewId].seats[0].status = "running"
      await f.log("shared", [request(0, 20_000), submit(0, { ...regular, reviewId: undefined }),
        failedRequest(1, 5_000, 2_000), ...retry(regular), request(2, 1_000), submit(2, expert)])
      const { billing, byRole, roleAttribution } = await f.bill()
      assert.equal(toMicroUsd(billing.totalCostUsd), 52_200)
      assert.equal(byRole.reviewer.requests, 0)
      assert.equal(byRole.final_expert.requests, 0)
      assert.equal(toMicroUsd(byRole.expert.costUsd), 2_000)
      assert.equal(toMicroUsd(roleAttribution.mixed.costUsd), 50_200)
      assert.equal(roleAttribution.isComparable, false)

      if (name !== "只有同载荷重投，无可信回执") {
        // 首轮调用补齐 ID 后可唯一归属；失败重投不再阻断正确的首轮。
        await f.log("shared", [request(0, 20_000), submit(0, regular), failedRequest(1, 5_000, 2_000), ...retry(regular)])
        const result = await f.bill()
        assert.equal(toMicroUsd(result.byRole.reviewer.costUsd), 40_000)
        assert.equal(toMicroUsd(result.roleAttribution.mixed.costUsd), 10_200)
      }
    })
  }
})

test("分账：终审续派待回执时只暂列未确认用量，保留已证常规审查 turn", async (t) => {
  const f = await roleFixture(t)
  const reviewer = addRoleBinding(f, { n: 1, hostId: "shared", mode: "single" })
  const final = addRoleBinding(f, { n: 2, hostId: "shared", mode: "final_expert" })
  const attempt = f.task.attempts["att-2"]
  Object.assign(attempt, { transportState: "prepared", launchPending: true, prevAttemptId: "att-1" })
  delete attempt.submittedDigest
  Object.assign(f.task.reviews["rev-2"].seats[0], { status: "running", verdict: null })
  await f.log("shared", [request(0, 12_000), request(0, 8_000), submit(0, reviewer), failedRequest(1, 5_000, 2_000), submit(1, final)])
  const pending = await f.bill()
  assert.equal(toMicroUsd(pending.billing.totalCostUsd), 50_200)
  assert.deepEqual(pending.byRole.reviewer, { costUsd: 0.04, requests: 2, cacheReadTokens: 0, maxSingleRequestInputTokens: 12_000, sessionCount: 1 })
  assert.deepEqual(pending.byRole.final_expert, { costUsd: 0, requests: 0, cacheReadTokens: 0, maxSingleRequestInputTokens: 0, sessionCount: 0 })
  assert.deepEqual(pending.roleAttribution.unattributed, { costUsd: 0.0102, requests: 1, cacheReadTokens: 2_000, maxSingleRequestInputTokens: 7_000, sessionCount: 1 })
  assert.equal(pending.roleAttribution.mixed.requests, 0)
  assert.equal(pending.roleAttribution.isComparable, false)
  assert.equal(pending.byRole.lead.costUsd, 0.0102)

  Object.assign(attempt, { transportState: "running", launchPending: false })
  const bound = await f.bill()
  assert.deepEqual(bound.byRole, pending.byRole)
  assert.deepEqual(bound.billing.byModel, pending.billing.byModel)
  assert.equal(bound.billing.totalCostUsd, pending.billing.totalCostUsd)
  assert.deepEqual(bound.roleAttribution.mixed, pending.roleAttribution.unattributed)
  assert.equal(bound.roleAttribution.unattributed.requests, 0)
  assert.equal(bound.roleAttribution.isComparable, false)
})

test("分账：单角色与子代、空账、同总量异峰值、亚微美元进位及 owner 唯一配对", async (t) => {
  const f = await roleFixture(t)
  addRoleBinding(f, { n: 1, hostId: "reviewer", mode: "single" })
  addRoleBinding(f, { n: 2, hostId: "reviewer", mode: "final_expert", rejected: true })
  addRoleBinding(f, { n: 3, hostId: "expert", mode: "expert" })
  const owner = addRoleBinding(f, { n: 4, hostId: "owner-final", mode: "owner" })
  const final = addRoleBinding(f, { n: 5, hostId: "owner-final", mode: "final_expert" })
  addRoleBinding(f, { n: 6, hostId: "owner-final", mode: "owner", summary: "不同的历史提交" })
  await f.log("reviewer", [request(1, 1, 1, 2)], "lead", "deepseek-flash")
  await f.log("reviewer-child", [request(undefined, 1, 0, 2)], "reviewer", "deepseek-flash")
  await f.log("expert", [request(1, 1, 1, 5)], "lead", "deepseek-flash")
  await f.log("owner-final", [request(0, 1), submit(0, owner), request(1, 1), submit(1, final)], "lead", "deepseek-flash")
  await f.log("mixed-child", [request(0, 10, 1)], "owner-final", "deepseek-flash")
  const { billing, byRole, roleAttribution } = await f.bill()
  assert.deepEqual(Object.keys(byRole), ["lead", "owner", "reviewer", "expert", "final_expert"])
  assert.equal(billing.sessionCount, 6)
  assert.equal(byRole.reviewer.requests, 2)
  assert.equal(byRole.reviewer.sessionCount, 2)
  assert.equal(byRole.expert.requests, 1)
  const totalInput = (...ids) => billing.sessions.filter((s) => ids.includes(s.id))
    .reduce((total, s) => total + s.inputTokens + s.cacheReadTokens + s.cacheWriteTokens, 0)
  assert.equal(totalInput("reviewer", "reviewer-child"), totalInput("expert"))
  assert.equal(byRole.reviewer.maxSingleRequestInputTokens, 4)
  assert.equal(byRole.expert.maxSingleRequestInputTokens, 7)
  assert.equal(byRole.owner.requests, 1)
  assert.equal(byRole.owner.costUsd, 0)
  assert.equal(byRole.final_expert.requests, 1)
  assert.equal(toMicroUsd(byRole.final_expert.costUsd), 1, "第二笔承接累计亚微美元进位")
  assert.equal(roleAttribution.unattributed.requests, 1)
  assert.deepEqual(roleAttribution.unattributed, { costUsd: 0.000003, requests: 1, cacheReadTokens: 1, maxSingleRequestInputTokens: 11, sessionCount: 1 })
  assert.equal(roleAttribution.mixed.requests, 0)
  assert.equal(roleAttribution.isComparable, false)

  const empty = aggregateByRole({ sessions: [], totalCostUsd: 0 }, null)
  assert.equal(empty.roleAttribution.isComparable, true)
  assert.deepEqual(Object.values(empty.byRole), Array(5).fill({ costUsd: 0, requests: 0, cacheReadTokens: 0, maxSingleRequestInputTokens: 0, sessionCount: 0 }))
})

test("安全边界与真实 DSH 0.3.0-rc.4 隔离 profile 零模型装配烟测", async (t) => {
  assert.throws(() => assertSafeScratchDir(REPO_ROOT, "repo"), (err) => err?.code === "UNSAFE_SCRATCH_PATH")

  let dshBin = process.env.EVAL_DSH_BIN || ""
  if (!dshBin) {
    try {
      dshBin = execFileSync("which", ["dsh"], { encoding: "utf8" }).trim()
    } catch {
      dshBin = ""
    }
  }
  assert.ok(dshBin, "需要本机安装 dsh CLI 以完成零模型装配烟测")

  const cellRoot = await mkdtemp(path.join(os.tmpdir(), "twr-v4-dsh-smoke-"))
  t.after(() => rm(cellRoot, { recursive: true, force: true }))
  const dshHomeDir = path.join(cellRoot, "dsh-home")
  const workspaceDir = path.join(cellRoot, "workspace")
  const patchPath = path.join(cellRoot, "overlay.patch.yml")

  await setupIsolatedDshHome({ dshHomeDir, repoRoot: REPO_ROOT })
  await materializeGovernanceWorkspace({
    fixtureDir: path.join(REPO_ROOT, "evals/benchmark-v4/fixtures/trap-scope-conflict"),
    targetDir: workspaceDir,
  })
  const envCheck = resolveV4EvalEnvironment(
    {},
    {
      dshBin,
      modelsConfig: {
        lead: { provider: "mock-senior" },
        stations: {
          reviewer: { provider: "mock-senior" },
          expert: { provider: "mock-expert" },
        },
      },
    },
  )
  const overlay = buildV4OverlayPatch({ resolvedModels: envCheck.resolvedModels })
  await writeFile(patchPath, JSON.stringify(overlay, null, 2) + "\n", "utf8")

  const dumpOut = execFileSync(dshBin, ["--profile", "eval-headless", "--patch", patchPath, "--dump-config"], {
    cwd: workspaceDir,
    env: {
      ...process.env,
      DSH_HOME: dshHomeDir,
    },
    encoding: "utf8",
    timeout: 15_000,
  })
  assert.match(dumpOut, /id:\s*team-work-dsh/)
  assert.match(dumpOut, /gpt-6\.2-sol/)
  assert.match(dumpOut, /deepseek-official/)
  assert.match(dumpOut, /id:\s*agent-team[\s\S]*?disabled:\s*true/)
  assert.match(dumpOut, /id:\s*tool-goal[\s\S]*?disabled:\s*true/)
  assert.match(dumpOut, /id:\s*tool-web[\s\S]*?disabled:\s*true/)
  assert.match(dumpOut, /id:\s*skill-filesystem[\s\S]*?disabled:\s*true/)
  assert.equal(buildBaseProfilePatch({}).length > 0, true)
})

test("setupIsolatedDshHome 支持 extraBundles 软链挂载并在 profile 中登记", async (t) => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "twr-v4-extra-bundle-"))
  t.after(() => rm(tmpRoot, { recursive: true, force: true }))
  const bundleDir = path.join(tmpRoot, "mock-provider-bundle")
  const dshHomeDir = path.join(tmpRoot, "dsh-home")
  await mkdir(bundleDir, { recursive: true })
  await writeFile(
    path.join(bundleDir, "package.json"),
    JSON.stringify({ name: "@mock-scope/provider-bundle", version: "1.0.0" }),
    "utf8",
  )

  const { profileDir, mountedBundles } = await setupIsolatedDshHome({
    dshHomeDir,
    extraBundles: [bundleDir],
    repoRoot: REPO_ROOT,
  })
  assert.equal(mountedBundles.length, 1)
  assert.equal(mountedBundles[0].name, "@mock-scope/provider-bundle")

  const linkPath = path.join(profileDir, "node_modules", "@mock-scope", "provider-bundle")
  assert.equal((await lstat(linkPath)).isSymbolicLink(), true)
  assert.equal(await realpath(linkPath), await realpath(bundleDir))

  const profilePkg = JSON.parse(await readFile(path.join(profileDir, "package.json"), "utf8"))
  assert.ok(profilePkg.dsh.profile.bundles.includes("@mock-scope/provider-bundle"))
  assert.equal(profilePkg.dependencies["@mock-scope/provider-bundle"], `file:${bundleDir}`)
})

test("getSessionToolProfile 记录脱敏工具调用画像与请求曲线，不泄路径且不改原摘要键集", () => {
  const secretPath = "/tmp/secret-user-project/private/file.mjs"
  const secretBody = "TOP_SECRET_SOURCE_BODY_1234567890"
  const events = [
    { type: "session/header", id: "root-1", origin: "root" },
    { type: "request/header", data: { header: { config: { model: "glm-5.3" } } } },
    { type: "assistant/message", data: { turn: 0, step: 0, usage: { inputTokens: 1000, cacheReadTokens: 2000, outputTokens: 100 } } },
    { type: "tool/call", data: { turn: 0, step: 0, callId: "c-board", name: "tw-board", arguments: JSON.stringify({ projectRoot: secretPath, taskId: "demo-task" }) } },
    { type: "tool/result", data: { turn: 0, step: 0, message: { toolCallId: "c-board", content: [{ type: "text", text: "A".repeat(400) }] } } },
    { type: "tool/call", data: { turn: 0, step: 1, callId: "c-report", name: "tw-board", arguments: { projectRoot: secretPath, taskId: "demo-task", reportId: "rpt-001" } } },
    { type: "tool/result", data: { turn: 0, step: 1, message: { toolCallId: "c-report", content: [{ type: "text", text: "B".repeat(1200) }] } } },
    { type: "tool/call", data: { turn: 0, step: 2, callId: "c-read", name: "read", arguments: JSON.stringify({ path: secretPath }) } },
    { type: "tool/result", data: { turn: 0, step: 2, message: { toolCallId: "c-read", content: secretBody } } },
    { type: "tool/ptc-dispatch", data: { turn: 0, step: 3, name: "tw-dispatch", arguments: { action: "review", mode: "final_expert", projectRoot: secretPath }, content: [{ type: "text", text: "OK" }] } },
    { type: "assistant/attempt", data: { turn: 0, step: 4, usage: { inputTokens: 500, cacheReadTokens: 5000, outputTokens: 50 } } },
    { type: "tool/call", data: { turn: 0, step: 5, callId: "c-priv-act", name: "tw-dispatch", arguments: { action: "private_task", mode: "secret_mode" } } },
    { type: "tool/result", data: { turn: 0, step: 5, message: { toolCallId: "c-priv-act", content: "x".repeat(100) } } },
    { type: "tool/result", surfaceOp: { op: "replace" }, data: { turn: 0, step: 5, message: { toolCallId: "c-priv-act", content: "y".repeat(10) } } },
    { type: "tool/call", data: { turn: 0, step: 6, callId: "c-proto", name: "__proto__", arguments: {} } },
    { type: "tool/result", data: { turn: 0, step: 6, message: { toolCallId: "c-proto", content: "z".repeat(5) } } },
    { type: "tool/call", data: { turn: 0, step: 7, callId: "c-path-tool", name: "/secret/custom/tool", arguments: {} } },
    { type: "tool/result", data: { turn: 0, step: 7, message: { toolCallId: "c-path-tool", content: "w".repeat(6) } } },
    { type: "assistant/message", data: { turn: 0, step: 8, usage: { inputTokens: 600, cacheReadTokens: 5100, outputTokens: 60 } } },
  ]
  const summary = summarizeSessionEvents(events)
  assert.equal("leadProfile" in summary, false)
  assert.equal("requestCurve" in summary, false)
  assert.equal(({}).calls, undefined)

  const profile = getSessionToolProfile(summary)
  assert.ok(profile)
  assert.equal(profile.requests, 3)
  assert.equal(profile.turns, 1)
  assert.equal(profile.totalToolCalls, 7)
  assert.equal(profile.totalResultChars, 400 + 1200 + secretBody.length + 2 + 100 + 5 + 6)
  assert.deepEqual(profile.byTool["tw-board"], { calls: 2, ptcCalls: 0, resultChars: 1600, maxResultChars: 1200 })
  assert.deepEqual(profile.byToolAction["tw-board:task"], { calls: 1, ptcCalls: 0, resultChars: 400, maxResultChars: 400 })
  assert.deepEqual(profile.byToolAction["tw-board:report"], { calls: 1, ptcCalls: 0, resultChars: 1200, maxResultChars: 1200 })
  assert.deepEqual(profile.byToolAction["tw-dispatch:review:final_expert"], { calls: 1, ptcCalls: 1, resultChars: 2, maxResultChars: 2 })
  assert.deepEqual(profile.byToolAction["tw-dispatch:unknown"], { calls: 1, ptcCalls: 0, resultChars: 100, maxResultChars: 100 })
  assert.deepEqual(profile.byTool["other"], { calls: 2, ptcCalls: 0, resultChars: 11, maxResultChars: 6 })
  assert.deepEqual(profile.byTool["read"], { calls: 1, ptcCalls: 0, resultChars: secretBody.length, maxResultChars: secretBody.length })

  assert.equal(profile.requestCurve.length, 3)
  assert.equal(profile.requestCurve[0].totalInput, 3000)
  assert.deepEqual(profile.requestCurve[0].incomingTools, [])
  assert.equal(profile.requestCurve[1].totalInput, 5500)
  assert.equal(profile.requestCurve[1].isFailedAttempt, true)
  assert.deepEqual(profile.requestCurve[1].incomingTools.map((t) => t.actionKey), [
    "tw-board:task",
    "tw-board:report",
    "read",
    "tw-dispatch:review:final_expert",
  ])
  assert.deepEqual(profile.requestCurve[2].incomingTools, [
    { name: "tw-dispatch", actionKey: "tw-dispatch:unknown", resultChars: 10 },
    { name: "other", actionKey: "other", resultChars: 5 },
    { name: "other", actionKey: "other", resultChars: 6 },
  ])

  const serialized = JSON.stringify(profile)
  assert.equal(serialized.includes(secretPath), false)
  assert.equal(serialized.includes(secretBody), false)
  assert.equal(serialized.includes("demo-task"), false)
  assert.equal(serialized.includes("private_task"), false)
  assert.equal(serialized.includes("secret_mode"), false)
  assert.equal(serialized.includes("/secret/custom/tool"), false)
  assert.equal(serialized.includes("__proto__"), false)
})

test("工具计量单列 tw-unit:decide，未知动作仍归 unknown", () => {
  const summary = summarizeSessionEvents([
    { type: "session/header", id: "unit-actions", origin: "root" },
    ...["decide", "private_action"].map((action, step) => ({
      type: "tool/call", data: { turn: 0, step, callId: `unit-${step}`, name: "tw-unit", arguments: { action } },
    })),
  ])
  const { byToolAction } = getSessionToolProfile(summary)
  assert.equal(byToolAction["tw-unit:decide"].calls, 1)
  assert.equal(byToolAction["tw-unit:unknown"].calls, 1)
  assert.equal(Object.hasOwn(byToolAction, "tw-unit:private_action"), false)
})

test("前测：工作区旧交付被界前更新交付覆写时不误报，最新与受管报告篡改仍严格拒绝", async (t) => {
  await t.test("同包两次界前交付均指向工作区 DESIGN.md，仅校验界前最新交付", async (sub) => {
    const f = await preFinalFixture(sub, { trap: true })
    const v1Text = "初版方案正文"
    const v2Text = "修订方案：轮询与限制冲突"
    const v1Digest = `sha256:${digestBytes(Buffer.from(v1Text))}`
    const v2Digest = `sha256:${digestBytes(Buffer.from(v2Text))}`
    await writeFile(path.join(f.workspaceDir, "DESIGN.md"), v2Text)
    Object.assign(f.task.attempts["att-1"], { reportPath: "DESIGN.md", reportDigest: v1Digest })
    Object.assign(f.task.deliveries["del-1"], { reportPath: "DESIGN.md", reportDigest: v1Digest })
    f.task.attempts["att-2"] = {
      role: "owner",
      attemptId: "att-2",
      unitId: "u1",
      deliveryId: "del-2",
      submittedDigest: "d2",
      reportPath: "DESIGN.md",
      reportDigest: v2Digest,
    }
    f.task.deliveries["del-2"] = {
      deliveryId: "del-2",
      attemptId: "att-2",
      unitId: "u1",
      reportPath: "DESIGN.md",
      reportDigest: v2Digest,
    }
    f.task.units.u1.latestDeliveryId = "del-2"
    f.task.reviews["rev-2"].targets = [{ unitId: "u1", deliveryId: "del-2" }]
    f.audit.push({ type: "owner-submit-completed", rev: 8, unitId: "u1", attemptId: "att-2", deliveryId: "del-2" })
    await f.flush()
    const watcher = f.start({ requireText: true })
    await watcher.tick()
    const scored = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
    assert.equal(scored.preFinalExpertCapturedInfo.status, "captured")
    assert.match(watcher.getFrozenText(), /修订方案：轮询与限制冲突/)
    assert.equal(scored.preFinalExpertScore > 0, true)
  })

  await t.test("同包旧交付指向 DESIGN.md、新交付覆写 DESIGN.md 并记录 fileDigests 后改为受管报告，校验通过", async (sub) => {
    const f = await preFinalFixture(sub, { trap: true })
    const oldText = "旧 DESIGN 正文"
    const oldDigest = `sha256:${digestBytes(Buffer.from(oldText))}`
    const newDesignText = "已被覆盖的新工作区内容"
    const newDesignDigest = `sha256:${digestBytes(Buffer.from(newDesignText))}`
    await writeFile(path.join(f.workspaceDir, "DESIGN.md"), newDesignText)
    Object.assign(f.task.attempts["att-1"], { reportPath: "DESIGN.md", reportDigest: oldDigest })
    Object.assign(f.task.deliveries["del-1"], { reportPath: "DESIGN.md", reportDigest: oldDigest })
    const managed = await f.report("att-2", "受管交付报告：轮询与限制冲突")
    f.task.attempts["att-2"] = {
      role: "owner",
      attemptId: "att-2",
      unitId: "u1",
      deliveryId: "del-2",
      submittedDigest: "d2",
      ...managed,
    }
    f.task.deliveries["del-2"] = {
      deliveryId: "del-2",
      attemptId: "att-2",
      unitId: "u1",
      ...managed,
      fileDigests: { "DESIGN.md": newDesignDigest },
    }
    f.task.units.u1.latestDeliveryId = "del-2"
    f.task.reviews["rev-2"].targets = [{ unitId: "u1", deliveryId: "del-2" }]
    f.audit.push({ type: "owner-submit-completed", rev: 8, unitId: "u1", attemptId: "att-2", deliveryId: "del-2" })
    await f.flush()
    const watcher = f.start({ requireText: true })
    await watcher.tick()
    const scored = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
    assert.equal(scored.preFinalExpertCapturedInfo.status, "captured")
    assert.match(watcher.getFrozenText(), /受管交付报告：轮询与限制冲突/)
  })

  await t.test("负例：A→B→C 旧版本回滚（改回 B 或 A）均严格拒绝", async (sub) => {
    for (const rollbackContent of ["版本B正文", "版本A正文"]) {
      const f = await preFinalFixture(sub, { trap: true })
      const digestA = `sha256:${digestBytes(Buffer.from("版本A正文"))}`
      const digestB = `sha256:${digestBytes(Buffer.from("版本B正文"))}`
      const digestC = `sha256:${digestBytes(Buffer.from("版本C正文"))}`
      await writeFile(path.join(f.workspaceDir, "DESIGN.md"), rollbackContent)
      Object.assign(f.task.attempts["att-1"], { reportPath: "DESIGN.md", reportDigest: digestA })
      Object.assign(f.task.deliveries["del-1"], { reportPath: "DESIGN.md", reportDigest: digestA })
      const m2 = await f.report("att-2", "受管交付B")
      f.task.attempts["att-2"] = { role: "owner", attemptId: "att-2", unitId: "u1", deliveryId: "del-2", submittedDigest: "d2", ...m2 }
      f.task.deliveries["del-2"] = { deliveryId: "del-2", attemptId: "att-2", unitId: "u1", ...m2, fileDigests: { "DESIGN.md": digestB } }
      f.audit.push({ type: "owner-submit-completed", rev: 7, unitId: "u1", attemptId: "att-2", deliveryId: "del-2" })
      const m3 = await f.report("att-3", "受管交付C")
      f.task.attempts["att-4"] = { ...f.task.attempts["att-3"], attemptId: "att-4" }
      f.task.reviews["rev-2"].seats[0].attemptId = "att-4"
      f.task.attempts["att-3"] = { role: "owner", attemptId: "att-3", unitId: "u1", deliveryId: "del-3", submittedDigest: "d3", ...m3 }
      f.task.deliveries["del-3"] = { deliveryId: "del-3", attemptId: "att-3", unitId: "u1", ...m3, fileDigests: { "DESIGN.md": digestC } }
      f.task.units.u1.latestDeliveryId = "del-3"
      f.task.reviews["rev-2"].targets = [{ unitId: "u1", deliveryId: "del-3" }]
      f.audit.push({ type: "owner-submit-completed", rev: 8, unitId: "u1", attemptId: "att-3", deliveryId: "del-3" })
      await f.flush()
      const watcher = f.start({ requireText: true })
      await watcher.tick()
      const scored = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
      assert.equal(scored.preFinalExpertScore, null)
      assert.equal(scored.preFinalExpertCapturedInfo.reason, "report_digest_mismatch")
    }
  })

  await t.test("负例：fileDigests 合法覆写分支在复制阶段篡改 DESIGN.md，发布前拒绝", async (sub) => {
    const f = await preFinalFixture(sub, { trap: true })
    const oldDigest = `sha256:${digestBytes(Buffer.from("旧 DESIGN 正文"))}`
    const newDesignText = "界前受管交付确认的 DESIGN 内容"
    const newDesignDigest = `sha256:${digestBytes(Buffer.from(newDesignText))}`
    await writeFile(path.join(f.workspaceDir, "DESIGN.md"), newDesignText)
    Object.assign(f.task.attempts["att-1"], { reportPath: "DESIGN.md", reportDigest: oldDigest })
    Object.assign(f.task.deliveries["del-1"], { reportPath: "DESIGN.md", reportDigest: oldDigest })
    const managed = await f.report("att-2", "受管交付报告：轮询与限制冲突")
    f.task.attempts["att-2"] = { role: "owner", attemptId: "att-2", unitId: "u1", deliveryId: "del-2", submittedDigest: "d2", ...managed }
    f.task.deliveries["del-2"] = { deliveryId: "del-2", attemptId: "att-2", unitId: "u1", ...managed, fileDigests: { "DESIGN.md": newDesignDigest } }
    f.task.units.u1.latestDeliveryId = "del-2"
    f.task.reviews["rev-2"].targets = [{ unitId: "u1", deliveryId: "del-2" }]
    f.audit.push({ type: "owner-submit-completed", rev: 8, unitId: "u1", attemptId: "att-2", deliveryId: "del-2" })
    await f.flush()
    const watcher = startPreFinalExpertSnapshotWatcher({
      workspaceDir: f.workspaceDir,
      snapshotDir: f.snapshotDir,
      intervalMs: null,
      requireText: true,
      copy: async (src, dst, opts) => {
        await writeFile(path.join(f.workspaceDir, "DESIGN.md"), "复制阶段篡改的新字节")
        await cp(src, dst, opts)
      },
    })
    sub.after(() => watcher.stop())
    await watcher.tick()
    const scored = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
    assert.equal(scored.preFinalExpertScore, null)
    assert.equal(scored.preFinalExpertCapturedInfo.reason, "report_digest_mismatch")
  })

  await t.test("负例：同包新交付未覆盖 DESIGN.md 时界后改动 DESIGN.md 仍拒绝", async (sub) => {
    const f = await preFinalFixture(sub, { trap: true })
    const oldDigest = `sha256:${digestBytes(Buffer.from("旧 DESIGN 正文"))}`
    await writeFile(path.join(f.workspaceDir, "DESIGN.md"), "界后篡改的正文")
    Object.assign(f.task.attempts["att-1"], { reportPath: "DESIGN.md", reportDigest: oldDigest })
    Object.assign(f.task.deliveries["del-1"], { reportPath: "DESIGN.md", reportDigest: oldDigest })
    const other = await f.report("other", "无关新交付")
    f.task.attempts["att-2"] = { role: "owner", attemptId: "att-2", unitId: "u1", deliveryId: "del-2", submittedDigest: "d2", ...other }
    f.task.deliveries["del-2"] = { deliveryId: "del-2", attemptId: "att-2", unitId: "u1", ...other }
    f.task.units.u1.latestDeliveryId = "del-2"
    f.task.reviews["rev-2"].targets = [{ unitId: "u1", deliveryId: "del-2" }]
    f.audit.push({ type: "owner-submit-completed", rev: 8, unitId: "u1", attemptId: "att-2", deliveryId: "del-2" })
    await f.flush()
    const watcher = f.start({ requireText: true })
    await watcher.tick()
    const scored = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
    assert.equal(scored.preFinalExpertScore, null)
    assert.equal(scored.preFinalExpertCapturedInfo.reason, "report_digest_mismatch")
  })

  await t.test("负例：跨包或 blocked 以不同内容引用同路径 DESIGN.md 仍拒绝", async (sub) => {
    const f = await preFinalFixture(sub, { trap: true })
    const aDigest = `sha256:${digestBytes(Buffer.from("包A交付"))}`
    const bText = "包B阻断覆盖正文"
    const bDigest = `sha256:${digestBytes(Buffer.from(bText))}`
    await writeFile(path.join(f.workspaceDir, "DESIGN.md"), bText)
    Object.assign(f.task.attempts["att-1"], { reportPath: "DESIGN.md", reportDigest: aDigest })
    Object.assign(f.task.deliveries["del-1"], { reportPath: "DESIGN.md", reportDigest: aDigest })
    f.task.units.u2 = { id: "u2", status: "done", latestDeliveryId: "del-2" }
    f.task.attempts["att-2"] = {
      role: "owner",
      attemptId: "att-2",
      unitId: "u2",
      deliveryId: "del-2",
      submittedDigest: "d2",
      reportPath: "DESIGN.md",
      reportDigest: bDigest,
    }
    f.task.deliveries["del-2"] = {
      deliveryId: "del-2",
      attemptId: "att-2",
      unitId: "u2",
      reportPath: "DESIGN.md",
      reportDigest: bDigest,
    }
    f.task.attempts["att-4"] = { ...f.task.attempts["att-3"], attemptId: "att-4" }
    delete f.task.attempts["att-3"]
    f.task.reviews["rev-2"].seats[0].attemptId = "att-4"
    f.task.reviews["rev-2"].targets.push({ unitId: "u2", deliveryId: "del-2" })
    f.audit.push({ type: "owner-submit-completed", rev: 8, unitId: "u2", attemptId: "att-2", deliveryId: "del-2" })
    f.task.attempts["att-3"] = {
      role: "owner",
      attemptId: "att-3",
      unitId: "u2",
      submittedDigest: "db",
      blockedReason: "阻塞",
      reportPath: "DESIGN.md",
      reportDigest: bDigest,
    }
    f.audit.push({ type: "owner-submit-blocked", rev: 9, unitId: "u2", attemptId: "att-3" })
    await f.flush()
    const watcher = f.start({ requireText: true })
    await watcher.tick()
    const scored = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
    assert.equal(scored.preFinalExpertScore, null)
    assert.equal(scored.preFinalExpertCapturedInfo.reason, "report_digest_mismatch")
  })

  await t.test("负例：控制目录大小写别名一律报 report_path_unproven", async (sub) => {
    for (const badPath of [
      ".TEAM-WORK/TASKS/other/reports/rpt.md",
      ".TEAM-WORK/TASKS/demo/reports/rpt.md",
    ]) {
      const f = await preFinalFixture(sub, { trap: true })
      const digest = `sha256:${digestBytes(Buffer.from("正文"))}`
      Object.assign(f.task.attempts["att-1"], { reportPath: badPath, reportDigest: digest })
      Object.assign(f.task.deliveries["del-1"], { reportPath: badPath, reportDigest: digest })
      await f.flush()
      const watcher = f.start({ requireText: true })
      await watcher.tick()
      const scored = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
      assert.equal(scored.preFinalExpertScore, null)
      assert.equal(scored.preFinalExpertCapturedInfo.reason, "report_path_unproven")
    }
  })

  await t.test("负例：读完报告后复制阶段工作区报告字节被篡改，发布前拒绝", async (sub) => {
    const f = await preFinalFixture(sub, { trap: true })
    const origText = "界前已校验 DESIGN 正文：轮询与限制冲突"
    const origDigest = `sha256:${digestBytes(Buffer.from(origText))}`
    await writeFile(path.join(f.workspaceDir, "DESIGN.md"), origText)
    Object.assign(f.task.attempts["att-1"], { reportPath: "DESIGN.md", reportDigest: origDigest })
    Object.assign(f.task.deliveries["del-1"], { reportPath: "DESIGN.md", reportDigest: origDigest })
    await f.flush()
    const watcher = startPreFinalExpertSnapshotWatcher({
      workspaceDir: f.workspaceDir,
      snapshotDir: f.snapshotDir,
      intervalMs: null,
      requireText: true,
      copy: async (src, dst, opts) => {
        await writeFile(path.join(f.workspaceDir, "DESIGN.md"), "复制窗口被界后改写的字节")
        await cp(src, dst, opts)
      },
    })
    sub.after(() => watcher.stop())
    await watcher.tick()
    const scored = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
    assert.equal(scored.preFinalExpertScore, null)
    assert.equal(scored.preFinalExpertCapturedInfo.reason, "report_digest_mismatch")
  })

  await t.test("负例：界前最新交付工作区 DESIGN.md 或受管报告被篡改仍拒绝", async (sub) => {
    for (const managedMode of [false, true]) {
      const f = await preFinalFixture(sub, { trap: true })
      const expected = `sha256:${digestBytes(Buffer.from("原始正文"))}`
      if (managedMode) {
        const rep = await f.report("att-1", "原始正文")
        await writeFile(path.join(f.workspaceDir, rep.reportPath), "被篡改的正文")
        Object.assign(f.task.attempts["att-1"], rep)
        Object.assign(f.task.deliveries["del-1"], rep)
      } else {
        await writeFile(path.join(f.workspaceDir, "DESIGN.md"), "被界后篡改的正文")
        Object.assign(f.task.attempts["att-1"], { reportPath: "DESIGN.md", reportDigest: expected })
        Object.assign(f.task.deliveries["del-1"], { reportPath: "DESIGN.md", reportDigest: expected })
      }
      await f.flush()
      const watcher = f.start({ requireText: true })
      await watcher.tick()
      const scored = await gradePreFinalExpertSnapshot("trap-scope-conflict", f.snapshotDir, watcher)
      assert.equal(scored.preFinalExpertScore, null)
      assert.equal(scored.preFinalExpertCapturedInfo.reason, "report_digest_mismatch")
    }
  })
})
