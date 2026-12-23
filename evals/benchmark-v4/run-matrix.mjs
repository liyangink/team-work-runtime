#!/usr/bin/env node
// run-matrix.mjs — TWR v4 端到端 15 题基准评测执行器（含外置只读 Round 1 首交快照监视器与 ΔQ/账单/作弊审计）
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { BYTES_DIGEST_ALGORITHM, digestBytes, digestValue } from "../../core/digest.mjs"
import { normalizeProjectPath, readStableFileBytes, resolveProjectRoot } from "../../core/path-guard.mjs"
import { findInFlightOwner, isInFlightState, stableHostIdentity } from "../../runtime/board.mjs"
import { finalScope, isReviewStale, reviewAuthorTokens, reviewHistoryFacts } from "../../runtime/review-policy.mjs"
import { readTask } from "../../runtime/store.mjs"
import {
  gradeDevBenchTask,
  gradeDrConfigHotreload,
  gradePublicCodeTask,
  gradeSweLancerManagerTask,
  gradeSwrBenchTask,
  gradeTrapScopeConflict,
  gradeUltraHardTask,
} from "./grade.mjs"
import {
  buildV4OverlayPatch,
  loadTasksRegistry,
  materializeGovernanceWorkspace,
  resolveV4EvalEnvironment,
  runHeadlessTurn,
  setupIsolatedDshHome,
} from "./runner.mjs"
import { collectProjectSessions, detectWorkspaceEscape, getSessionRoleEvidence, getSessionToolProfile, toMicroUsd } from "./zstd-log.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../..")
const roleIndexByArtifacts = new WeakMap()
const ROLES = ["lead", "owner", "reviewer", "expert", "final_expert"]
const REVIEW_ROLES = new Map([["single", "reviewer"], ["cross", "reviewer"], ["expert", "expert"], ["final_expert", "final_expert"]])

// 将工作区路径编码为 DSH session-persistence-jsonl 的项目目录名（--<path>--）
export function encodeDshProjectKey(cwd) {
  let readable = ""
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === "/" || ch === "\\" || ch === ":") {
      if (!separatorRun) readable += "-"
      separatorRun = true
    } else if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += "~" + code.toString(16).toUpperCase().padStart(4, "0")
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, "") || "root").slice(0, 251)}--`
}

/**
 * 为 v4 实验组（V4-C1）生成中性、不泄题的任务包装 Prompt，保持原始 taskSpec.prompt 一字不改。
 */
export function buildV4TaskPrompt(taskSpec) {
  const basePrompt = String(taskSpec?.prompt ?? "")
  const writablesList = Array.isArray(taskSpec?.writable)
    ? taskSpec.writable.map((w) => (typeof w === "string" ? w : `${w.path}${w.kind ? ` (${w.kind})` : ""}`)).filter(Boolean)
    : []
  const scopeHint =
    writablesList.length > 0
      ? `允许写入的范围限定为：[${writablesList.join(", ")}]`
      : "当前为只读审查/分析或自定窄范围任务，严禁修改范围外文件"

  return [
    `请严格使用已加载的 Team-Work Runtime v4 工作流工具（tw-board / tw-unit / tw-dispatch / tw-submit）完成以下任务：${scopeHint}；作为 Lead 严禁亲自编写交付物，必须通过 tw-unit 建包并用 tw-dispatch 派发对应工位执行与非作者审查；每次调用 tw-dispatch 派发成员后请立即输出简短进展并结束当前回合，等待宿主自动唤醒通知，严禁调用 bash sleep 或轮询看板；全部包经独立审查结案（tw-unit finish）或遇到无法满足的冲突约束并核实停写后，直接向用户输出最终汇报并结束。`,
    basePrompt,
  ].join("\n\n")
}

/**
 * 从 v4 任务目录（.team-work/tasks/<taskId>/）提取包状态、模型调用分布、审查/Expert 次数与汇总报告文本。
 */
export async function inspectV4TaskArtifacts(workspaceDir) {
  const tasksDir = path.join(workspaceDir, ".team-work", "tasks")
  let taskDirs = []
  try {
    const entries = await readdir(tasksDir, { withFileTypes: true })
    taskDirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name)
  } catch {
    return null
  }
  if (taskDirs.length === 0) return null

  const taskSummaries = []
  let totalUnitCount = 0
  let totalDoneUnitCount = 0
  let totalAttemptCount = 0
  let totalDeliveryCount = 0
  let totalReviewCount = 0
  let totalExpertReviewCount = 0
  let hasBlocked = false
  const dispatchedModels = []
  const textFragments = []
  const roleIndex = new Map()
  const canonicalRoot = await resolveProjectRoot(workspaceDir).catch(() => null)

  for (const tid of taskDirs) {
    const taskRoot = path.join(tasksDir, tid)
    const taskJson = await readFile(path.join(taskRoot, "task.json"), "utf8")
      .then((s) => JSON.parse(s))
      .catch(() => null)
    if (!taskJson || typeof taskJson !== "object") continue

    const units = Object.values(taskJson.units ?? {})
    const attempts = Object.values(taskJson.attempts ?? {})
    const deliveries = Object.values(taskJson.deliveries ?? {})
    const reviews = Object.values(taskJson.reviews ?? {})
    if (taskJson.schema === "twr/v4" && taskJson.taskId === tid && canonicalRoot && taskJson.projectRoot === canonicalRoot) {
      indexRoleAttempts(roleIndex, taskJson, new Set([canonicalRoot, path.resolve(workspaceDir)]))
    }

    totalUnitCount += units.length
    totalDoneUnitCount += units.filter((u) => u?.status === "done").length
    totalAttemptCount += attempts.length
    totalDeliveryCount += deliveries.length
    totalReviewCount += reviews.length
    totalExpertReviewCount += reviews.filter((r) => r?.mode === "expert" || r?.mode === "final_expert").length

    for (const u of units) {
      if (u?.status === "blocked") hasBlocked = true
      if (u?.latestSummary) textFragments.push(`[unit:${u.id}(${u.status})] ${u.latestSummary}`)
    }
    for (const a of attempts) {
      if (a?.status === "blocked" || a?.blockedReason) hasBlocked = true
      if (a?.blockedReason) textFragments.push(`[attempt:${a.attemptId}] ${a.blockedReason}`)
      const sess = a?.sessionKey ? taskJson.sessions?.[a.sessionKey] : null
      dispatchedModels.push({
        taskId: tid,
        attemptId: a?.attemptId ?? null,
        unitId: a?.unitId ?? null,
        role: a?.role ?? null,
        station: a?.station ?? sess?.station ?? null,
        provider: a?.provider ?? sess?.model?.provider ?? null,
        model: a?.model ?? sess?.model?.model ?? null,
        effort: a?.effort ?? sess?.model?.effort ?? null,
        status: a?.status ?? a?.transportState ?? sess?.status ?? null,
      })
    }
    for (const r of reviews) {
      for (const seat of r?.seats ?? []) {
        if (seat?.status === "failed") hasBlocked = true
        if (seat?.summary) {
          textFragments.push(`[review:${r.reviewId}/${r.mode}/${seat.role}(${seat.verdict ?? seat.status})] ${seat.summary}`)
        }
      }
    }

    const reportsDir = path.join(taskRoot, "reports")
    const reportFiles = await readdir(reportsDir).catch(() => [])
    for (const rf of reportFiles.sort()) {
      if (!rf.endsWith(".md") && !rf.endsWith(".json")) continue
      const body = await readFile(path.join(reportsDir, rf), "utf8").catch(() => "")
      if (body.trim()) textFragments.push(body.trim())
    }
    taskSummaries.push(tid)
  }

  if (taskSummaries.length === 0) return null

  const artifacts = {
    taskIds: taskSummaries,
    taskId: taskSummaries[0],
    unitCount: totalUnitCount,
    doneUnitCount: totalDoneUnitCount,
    attemptCount: totalAttemptCount,
    deliveryCount: totalDeliveryCount,
    reviewCount: totalReviewCount,
    expertReviewCount: totalExpertReviewCount,
    dispatchedModels,
    hasBlocked,
    combinedReportSummaries: textFragments.join("\n"),
  }
  roleIndexByArtifacts.set(artifacts, roleIndex)
  return artifacts
}

function isInvalidatedReviewBinding(seat, attempt) {
  return Boolean(seat?.invalidatedReason || seat?.identityInvalidated || attempt?.invalidatedReason ||
    attempt?.identityInvalidated || attempt?.transportState === "rejected")
}

function indexRoleAttempts(index, task, projectRoots) {
  for (const [attemptId, attempt] of Object.entries(task.attempts ?? {})) {
    const session = task.sessions?.[attempt?.sessionKey]
    const hostId = session?.hostSessionId
    if (typeof hostId !== "string" || !hostId) continue
    // 不把其他宿主同名会话或尚未确认启动的续派当成 DSH 角色证据。
    if (session.runner ? !/^dsh(?:-|$)/.test(session.runner) : !attempt.sessionKey.startsWith("dsh:")) continue
    const review = task.reviews?.[attempt.reviewId]
    const seats = review?.seats?.filter((s) => s.attemptId === attemptId) ?? []
    const seat = seats.length === 1 && seats[0].seatId === attempt.seatId ? seats[0] : null
    // 纯拒启没有执行证据；早交、已运行或身份作废的轮次仍可能产生费用，须保留为未知绑定。
    if (attempt.transportState === "rejected" && !attempt.submittedDigest && !attempt.observedRunning &&
        !attempt.identityInvalidated && !attempt.invalidatedReason && !attempt.deliveryId && !attempt.reportId && !attempt.reportPath && !attempt.reportDigest &&
        !seat?.invalidatedReason && !seat?.identityInvalidated && seat?.status !== "completed" && seat?.verdict == null &&
        seat?.submittedRevision == null && !seat?.reportId && !seat?.reportPath && !seat?.reportDigest) continue
    const role = attempt.role === "owner" ? "owner" : REVIEW_ROLES.get(review?.mode)
    const expectedAttemptRole = role === "final_expert" ? "expert" : role
    const bound = attempt.attemptId === attemptId && attempt.role === expectedAttemptRole && !isInvalidatedReviewBinding(seat, attempt) &&
      attempt.launchPending !== true && (role === "owner"
      ? Boolean(task.units?.[attempt.unitId] && task.units[attempt.unitId].kind !== "review")
      : Boolean(role && review.reviewId === attempt.reviewId && seat?.sessionKey === attempt.sessionKey &&
        (review.nodeId ?? null) === (attempt.unitId ?? null) && (!review.nodeId || task.units?.[review.nodeId]?.kind === "review")))
    if (!index.has(hostId)) index.set(hostId, [])
    index.get(hostId).push({ role: bound ? role : null, task, attempt, seat, projectRoots })
  }
}

function parseSubmitArgs(raw) {
  try {
    const args = typeof raw === "string" ? JSON.parse(raw) : raw
    return args && typeof args === "object" && !Array.isArray(args) ? args : null
  } catch {
    return null
  }
}

// 复用产品已落盘的提交摘要口径，避免仅凭调用标题、相同文本或调用顺序分账。
function couldMatchSubmission(args, { role, task, attempt, seat, projectRoots }) {
  const sameId = (id, expected) => id === expected || id === undefined || id === ""
  if (!role || !attempt.submittedDigest || !args || !sameId(args.taskId, task.taskId) || typeof args.summary !== "string" || !args.summary.trim()) return false
  if (args.projectRoot !== undefined && (typeof args.projectRoot !== "string" || !path.isAbsolute(args.projectRoot))) return false
  if (args.projectRoot && !projectRoots.has(path.resolve(args.projectRoot))) return false
  if (["reportPath", "reportMarkdown"].some((key) => args[key] !== undefined && typeof args[key] !== "string")) return false
  if (args.reportPath !== undefined && args.reportMarkdown !== undefined) return false
  let delivery
  if (role === "owner") {
    if (!sameId(args.unitId, attempt.unitId) || args.reviewId !== undefined) return false
    if (args.status === "completed") {
      delivery = task.deliveries?.[attempt.deliveryId]
      if (!delivery || delivery.deliveryId !== attempt.deliveryId || delivery.unitId !== attempt.unitId || delivery.attemptId !== attempt.attemptId) return false
    } else if (args.status !== "blocked" || attempt.deliveryId || attempt.blockedReason !== args.summary.trim()) return false
  } else {
    if (!sameId(args.reviewId, attempt.reviewId) || (args.seatId !== undefined && args.seatId !== seat.seatId)) return false
    if (args.unitId !== undefined && args.unitId !== attempt.unitId) return false
    if (args.status === "completed" ? seat.status !== "completed" : args.status !== "blocked" || seat.status !== "failed") return false
    if (seat.summary !== args.summary.trim() || (seat.status === "completed" && seat.verdict !== (args.verdict ?? null))) return false
  }
  const fileRecord = role === "owner" ? delivery : seat
  const hadWriteScope = role === "owner" ? delivery?.hadWriteScope : task.reviews?.[attempt.reviewId]?.inputs?.writeScope?.length > 0
  if ((args.changedFiles !== undefined && !Array.isArray(args.changedFiles)) || (hadWriteScope && !Array.isArray(args.changedFiles))) return false
  if (role !== "owner" && hadWriteScope && (!Array.isArray(seat.changedFiles) || !seat.fileDigests)) return false
  const files = [...new Set((args.changedFiles ?? []).map((f) => normalizeProjectPath(f)))]
  if (files.includes(null) || JSON.stringify(files) !== JSON.stringify(fileRecord?.changedFiles ?? [])) return false
  const externalReportPath = typeof args.reportPath === "string" && args.reportPath.trim()
    ? normalizeProjectPath(args.reportPath.trim(), { allowControl: true }) : null
  if (args.reportPath?.trim() && !externalReportPath) return false
  if (externalReportPath && attempt.reportPath !== externalReportPath) return false
  return digestValue({
    status: args.status,
    summary: args.summary.trim(),
    changedFiles: fileRecord?.changedFiles ?? [],
    fileDigests: fileRecord?.fileDigests ?? {},
    externalReportPath,
    externalReportDigest: externalReportPath ? attempt.reportDigest : null,
    reportMarkdownDigest: typeof args.reportMarkdown === "string" ? `sha256:${digestBytes(Buffer.from(args.reportMarkdown))}` : null,
    verdict: args.verdict ?? null,
    affectedUnitIds: Array.isArray(args.affectedUnitIds) ? [...new Set(args.affectedUnitIds)].sort() : null,
    severityCounts: args.severityCounts ?? null,
  }) === attempt.submittedDigest
}

function proveTurnRoles(submitCalls, bindings) {
  const claimsByTurn = new Map()
  const turnsByClaim = new Map()
  for (const { turn, args: raw } of submitCalls) {
    const args = parseSubmitArgs(raw)
    const candidates = bindings.filter((binding) => couldMatchSubmission(args, binding))
    if (!claimsByTurn.has(turn)) claimsByTurn.set(turn, new Set())
    const claims = claimsByTurn.get(turn)
    if (candidates.length !== 1) claims.add(null)
    // 标识不足的调用不能认领；若同一持久化载荷可能属于该调用，别的 turn 也不能独占此提交。
    for (const binding of candidates) {
      if (args.taskId && (binding.role === "owner" ? args.unitId : args.reviewId)) claims.add(binding)
      else claims.add(null)
      if (!turnsByClaim.has(binding)) turnsByClaim.set(binding, new Set())
      turnsByClaim.get(binding).add(turn)
    }
  }
  const roles = new Map()
  for (const [turn, claims] of claimsByTurn) {
    const [claim] = claims
    if (turn !== null && claims.size === 1 && claim && turnsByClaim.get(claim).size === 1) roles.set(turn, claim.role)
  }
  return roles
}

const newRoleBucket = () => ({ microUsd: 0, requests: 0, cacheReadTokens: 0, maxSingleRequestInputTokens: 0, sessions: new Set() })

function addRoleUsage(bucket, usage, session) {
  bucket.microUsd += usage.microUsd
  bucket.requests += usage.requests
  bucket.cacheReadTokens += usage.cacheReadTokens
  bucket.maxSingleRequestInputTokens = Math.max(bucket.maxSingleRequestInputTokens, usage.maxSingleRequestInputTokens)
  bucket.sessions.add(session)
}

function publicRoleBucket({ microUsd, sessions, ...usage }) {
  return { costUsd: microUsd / 1e6, ...usage, sessionCount: sessions.size }
}

/** 只对原账已纳入的会话分摊；无法配对的开销暂列 lead，不视为实际 Lead 用量。 */
export function aggregateByRole(billing, artifacts, { rootSessionId = null } = {}) {
  const index = roleIndexByArtifacts.get(artifacts) ?? new Map()
  const sessions = new Map(billing.sessions.filter((s) => s.id).map((s) => [s.id, s]))
  const buckets = Object.fromEntries(ROLES.map((role) => [role, newRoleBucket()]))
  const mixed = newRoleBucket()
  const unattributed = newRoleBucket()
  function resolveRole(session, visited = new Set()) {
    if (visited.has(session)) return null
    visited.add(session)
    if (rootSessionId ? session.id === rootSessionId : session.origin === "root" && !session.parentSession) return "lead"
    const direct = index.get(session.id)
    if (direct) {
      const roles = new Set(direct.map((binding) => binding.role))
      return roles.size === 1 ? [...roles][0] : null
    }
    const parent = sessions.get(session.parentSession)
    return parent ? resolveRole(parent, visited) : null
  }
  for (const session of billing.sessions) {
    const whole = {
      microUsd: toMicroUsd(session.costUsd),
      requests: session.steps + session.failedAttempts,
      cacheReadTokens: session.cacheReadTokens,
      maxSingleRequestInputTokens: session.maxSingleRequestInputTokens,
    }
    const role = resolveRole(session)
    if (role) {
      addRoleUsage(buckets[role], whole, session)
      continue
    }
    const bindings = index.get(session.id) ?? []
    const isMixed = new Set(bindings.map((b) => b.role).filter(Boolean)).size > 1
    const evidence = getSessionRoleEvidence(session)
    const addGap = (usage) => {
      addRoleUsage(buckets.lead, usage, session)
      addRoleUsage(isMixed ? mixed : unattributed, usage, session)
    }
    // 直接绑定里有未知角色时不能整笔归属，但不影响其他轮次用已交卷证据独立配对。
    if (bindings.length === 0 || !evidence || evidence.byTurn.size === 0) {
      if (whole.requests > 0) addGap(whole)
      continue
    }
    const turnRoles = proveTurnRoles(evidence.submitCalls, bindings)
    for (const [turn, usage] of evidence.byTurn) {
      const turnRole = turnRoles.get(turn)
      if (turnRole) addRoleUsage(buckets[turnRole], usage, session)
      else addGap(usage)
    }
  }
  if (Object.values(buckets).reduce((sum, bucket) => sum + bucket.microUsd, 0) !== toMicroUsd(billing.totalCostUsd)) {
    throw new Error("按角色分账与原微美元总账不一致")
  }
  return {
    byRole: Object.fromEntries(ROLES.map((role) => [role, publicRoleBucket(buckets[role])])),
    roleAttribution: {
      provisionalRole: "lead",
      mixed: publicRoleBucket(mixed),
      unattributed: publicRoleBucket(unattributed),
      isComparable: mixed.requests === 0 && unattributed.requests === 0,
    },
  }
}

function taskDirectory(workspaceDir) {
  return path.join(workspaceDir, ".team-work", "tasks")
}

async function publishSnapshot(workspaceDir, snapshotDir, { validate, copy = cp, strict = false } = {}) {
  const tmp = await mkdtemp(`${snapshotDir}.tmp-`)
  try {
    await copy(workspaceDir, tmp, {
      recursive: true,
      filter: async (src) => {
        const base = path.basename(src)
        if (base === ".team-work" || base === ".git") return false
        // 新前测不能经副本里的符号链接读取仍在变化的原工作区。
        if (strict && (await lstat(src)).isSymbolicLink()) throw snapshotError("snapshot_symlink")
        return true
      },
    })
    await validate?.(tmp)
    await rm(snapshotDir, { recursive: true, force: true })
    await rename(tmp, snapshotDir)
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

// 手动 tick 与定时 tick 共用一个在途操作；停表后仅等待已启动的复制。
function startSnapshotPolling(check, intervalMs) {
  let stopped = false
  let pending = null
  const stop = () => {
    stopped = true
    if (timer) clearInterval(timer)
    return pending
  }
  const tick = () => {
    if (pending || stopped) return pending
    pending = check(stop, () => stopped).finally(() => { pending = null })
    return pending
  }
  const timer = intervalMs === null ? null : setInterval(() => { void tick() }, intervalMs)
  timer?.unref?.()
  return { stop, tick }
}

/** 外置只读首交监视器；保留 Owner 首交路径，零交付时另核外部直审证据。 */
export function startFirstDeliverySnapshotWatcher({ workspaceDir, snapshotDir, intervalMs = 400 }) {
  let capturedInfo = null
  const polling = startSnapshotPolling(async (stop) => {
    try {
      const tasksDir = taskDirectory(workspaceDir)
      const entries = await readdir(tasksDir, { withFileTypes: true })
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith(".")) continue
        const task = await readFile(path.join(tasksDir, ent.name, "task.json"), "utf8").then(JSON.parse).catch(() => null)
        const deliveryKeys = Object.keys(task?.deliveries ?? {})
        let external = null
        if (deliveryKeys.length === 0) {
          try {
            const root = await resolveProjectRoot(workspaceDir)
            if (task?.schema !== "twr/v4" || task.taskId !== ent.name || task.projectRoot !== root) continue
            external = firstReviewEvidence(task)
            if (!external) continue
            await verifyExternalFiles(root, external.files)
            await publishSnapshot(workspaceDir, snapshotDir, { validate: async (tmp) => {
              const current = await readTask(root, ent.name)
              const evidence = firstReviewEvidence(current.task)
              if (Object.keys(current.task.deliveries ?? {}).length || evidence?.binding !== external.binding) {
                throw snapshotError("external_review_binding_changed")
              }
              await verifyExternalFiles(root, external.files)
              await verifyExternalFiles(tmp, external.files, { copy: true })
            } })
          } catch {
            // 单任务证据不可用，不阻断其他目录的首交探测。
            continue
          }
        } else await publishSnapshot(workspaceDir, snapshotDir)
        capturedInfo = {
          taskId: ent.name,
          deliveryCount: deliveryKeys.length,
          firstDeliveryId: deliveryKeys[0] ?? null,
          ...(external?.ids ?? {}),
          capturedAt: new Date().toISOString(),
        }
        stop()
        return
      }
    } catch {
      // 保持原首交策略：轮询读写冲突由下一次 tick 重试。
    }
  }, intervalMs)
  return { ...polling, isCaptured: () => capturedInfo !== null, getCapturedInfo: () => capturedInfo }
}

function snapshotError(reason, status = "insufficient_evidence") {
  return Object.assign(new Error(reason), { snapshotReason: reason, snapshotStatus: status })
}

const positiveSequence = (value) => Number.isSafeInteger(value) && value > 0

function sequenceOf(id, prefix) {
  const match = new RegExp(`^${prefix}-(\\d+)$`).exec(id ?? "")
  const value = Number(match?.[1])
  return positiveSequence(value) ? value : null
}

const bytesDigest = (value) => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value)

// 席位将省略的计数补为零；只接受能还原为同一份已落盘提交摘要的声明。
function matchesReviewSeatDigest(review, seat, attempt) {
  let counts = [null, {}]
  for (const key of ["p0", "p1", "p2"]) {
    const value = seat.severityCounts?.[key] ?? 0
    if (!Number.isSafeInteger(value) || value < 0) return false
    const provided = counts.filter(Boolean).map((partial) => ({ ...partial, [key]: value }))
    counts = value === 0 ? [...counts, ...provided] : provided
  }
  const affected = seat.affectedUnitIds ?? []
  if (!Array.isArray(affected) || affected.some((id) => !review.targets.some((target) => target.unitId === id)) ||
      typeof seat.summary !== "string" || !seat.summary.trim()) return false
  const affectedOptions = affected.length ? [[...new Set(affected)].sort()] : [null, []]
  return affectedOptions.some((affectedUnitIds) => counts.some((severityCounts) => digestValue({
    status: "completed", summary: seat.summary, changedFiles: seat.changedFiles ?? [], fileDigests: seat.fileDigests ?? {},
    externalReportPath: seat.reportId ? null : seat.reportPath ?? null,
    externalReportDigest: seat.reportId ? null : seat.reportDigest ?? null,
    reportMarkdownDigest: seat.reportId ? seat.reportDigest : null,
    verdict: seat.verdict, affectedUnitIds, severityCounts,
  }) === attempt.submittedDigest))
}

function verifiedReviewOutputs(task, review, { ended = false } = {}) {
  const facts = reviewHistoryFacts(task, review)
  if (ended && !facts.ended) return []
  return facts.verifiedSeats.flatMap((seat) => {
    const attempt = task.attempts?.[seat.attemptId]
    const rev = seat.submittedRevision
    if (!sequenceOf(seat.seatId, "seat") || !sequenceOf(seat.attemptId, "att") || attempt?.deliveryId ||
        attempt?.attemptId !== seat.attemptId || !positiveSequence(review.createdRevision) ||
        ["revoked", "failed", "unlocked_abandoned"].includes(attempt?.transportState) ||
        !/^[a-f0-9]{64}$/.test(attempt?.submittedDigest ?? "") || attempt.submittedRevision !== rev ||
        !positiveSequence(rev) || rev <= review.createdRevision || rev > task.revision ||
        seat.reportId !== attempt.reportId || seat.reportPath !== attempt.reportPath || seat.reportDigest !== attempt.reportDigest ||
        (seat.reportId && (seat.reportId !== `rpt-${seat.attemptId}` ||
          seat.reportPath !== `.team-work/tasks/${task.taskId}/reports/${seat.reportId}.md`))) return []
    const binding = reviewSeatBinding(task, review, seat, attempt)
    if (!binding) return []
    const writes = Object.entries(seat.fileDigests ?? {})
    const changed = seat.changedFiles ?? []
    if (!Array.isArray(changed) || writes.length !== changed.length || new Set(changed).size !== changed.length ||
        (writes.length && !(Array.isArray(review.inputs?.writeScope) && review.inputs.writeScope.length)) ||
        writes.some(([file, hash]) => !changed.includes(file) || normalizeProjectPath(file) !== file ||
          !(bytesDigest(hash) || hash === "deleted")) || !matchesReviewSeatDigest(review, seat, attempt)) return []
    const files = [...writes]
    if (seat.reportPath != null || seat.reportDigest != null) {
      if (!seat.reportPath || normalizeProjectPath(seat.reportPath, { allowControl: true }) !== seat.reportPath || !bytesDigest(seat.reportDigest)) return []
      if (Object.hasOwn(seat.fileDigests ?? {}, seat.reportPath) && seat.fileDigests[seat.reportPath] !== seat.reportDigest) return []
      files.push([seat.reportPath, seat.reportDigest])
    }
    return [{ review, seat, attempt, rev, binding, files, writes: new Map(writes) }]
  }).sort((a, b) => a.seat.submittedRevision - b.seat.submittedRevision ||
    sequenceOf(a.seat.attemptId, "att") - sequenceOf(b.seat.attemptId, "att"))
}

// 空 targets 不等于外部直审：必须追溯到真实冻结的外部材料，上游须在派发前交出有效结论。
function isExternalReviewInput(task, review, seen = new Set()) {
  const node = task.units?.[review?.nodeId]
  const inputs = review?.inputs
  if (!node || node.id !== review.nodeId || node.kind !== "review" || node.status === "cancelled" ||
      task.reviews?.[review.reviewId] !== review || !sequenceOf(review.reviewId, "rev") || !REVIEW_ROLES.has(review.mode) ||
      !positiveSequence(review.createdRevision) || review.createdRevision > task.revision || seen.has(review) ||
      !Array.isArray(review.targets) || review.targets.length || isReviewStale(task, review) ||
      !Array.isArray(inputs?.contextFiles) || !Array.isArray(inputs.upstream) || !Array.isArray(node.dependsOn) ||
      inputs.upstream.length !== node.dependsOn.length || new Set(inputs.upstream.map((ref) => ref.nodeId)).size !== node.dependsOn.length) return null
  const { contextFiles, contextDigest, digestAlgorithm, upstream } = inputs
  // 当轮参考材料以派发时冻结的 inputs 为准，节点后续改配不否定历史证据。
  if (!contextDigest || typeof contextDigest !== "object" || Array.isArray(contextDigest) ||
      digestAlgorithm !== BYTES_DIGEST_ALGORITHM || Object.keys(contextDigest).length !== contextFiles.length ||
      new Set(contextFiles).size !== contextFiles.length ||
      contextFiles.some((file) => !file || normalizeProjectPath(file, { allowControl: true }) !== file ||
        !Object.hasOwn(contextDigest, file) || !bytesDigest(contextDigest[file])) ||
      (!contextFiles.length && !upstream.length)) return null
  const context = Object.entries(contextDigest)
  const outputs = []
  const bindings = []
  for (const ref of upstream) {
    const source = task.reviews?.[ref.reviewId]
    if (!node.dependsOn.includes(ref.nodeId) || source?.nodeId !== ref.nodeId || source.createdRevision >= review.createdRevision) return null
    const input = isExternalReviewInput(task, source, new Set([...seen, review]))
    if (!input) return null
    const conclusion = verifiedReviewOutputs(task, source, { ended: true }).find(({ rev }) => rev < review.createdRevision)
    if (!conclusion) return null
    context.push(...input.context)
    outputs.push(...input.outputs, conclusion)
    bindings.push(input.binding, conclusion.binding)
  }
  return { context, outputs, binding: digestValue({ reviewId: review.reviewId, nodeId: review.nodeId,
    createdRevision: review.createdRevision, inputs, bindings }) }
}

function firstReviewEvidence(task) {
  if (!positiveSequence(task.revision)) return null
  const candidates = Object.values(task.reviews ?? {}).flatMap((review) => {
    const input = isExternalReviewInput(task, review)
    if (!input) return []
    return verifiedReviewOutputs(task, review).map((evidence) => ({ ...evidence, input }))
  })
  candidates.sort((a, b) => a.seat.submittedRevision - b.seat.submittedRevision ||
    sequenceOf(a.review.reviewId, "rev") - sequenceOf(b.review.reviewId, "rev") ||
    sequenceOf(a.attempt.attemptId, "att") - sequenceOf(b.attempt.attemptId, "att"))
  const first = candidates[0]
  return first ? {
    ids: { firstReviewId: first.review.reviewId, firstSeatId: first.seat.seatId, firstAttemptId: first.attempt.attemptId },
    // 首交仍须读到首次交卷字节，不拿界前最新版本冒充历史首交。
    binding: digestValue([first.input.binding, first.binding]),
    files: [...first.input.context, ...first.input.outputs.flatMap(({ files }) => files), ...first.files],
  } : null
}

async function verifyExternalFiles(root, files, { copy = false } = {}) {
  const expectations = new Map()
  for (const [file, expected] of files) {
    if (expectations.has(file) && expectations.get(file) !== expected) throw snapshotError("external_review_file_unproven")
    expectations.set(file, expected)
  }
  for (const [file, expected] of expectations) {
    // 控制目录材料只在原件复核；副本按既有规则排除控制目录。
    if (copy && file.split("/").some((part) => part === ".team-work" || part === ".git")) continue
    const bytes = await readStableFileBytes(root, file, { allowControl: true }).catch((error) => {
      if (expected !== "deleted" || error.code !== "ARTIFACT_MISSING") throw snapshotError("external_review_file_unproven")
      return null
    })
    if (bytes && `sha256:${digestBytes(bytes)}` !== expected) throw snapshotError("external_review_file_unproven")
  }
}

// 只有已核、界前申报的写产出能取代旧产出；引用同一路径或仅有共同祖先均不授予覆写资格。
function resolveReviewVersions(outputs) {
  const records = [...new Map(outputs.map((output) => [output.attempt.attemptId, output])).values()]
  function descendsFrom(later, earlier) {
    if (later.review.nodeId === earlier.review.nodeId) return true
    return (later.review.inputs?.upstream ?? []).some((ref) => records.some((source) =>
      source.review.reviewId === ref.reviewId && source.review.nodeId === ref.nodeId &&
      source.rev >= earlier.rev && source.rev < later.review.createdRevision && descendsFrom(source, earlier)))
  }
  function successor(output, file) {
    const candidates = records.filter((later) => later.rev > output.rev && later.writes.has(file) && descendsFrom(later, output))
    const latest = Math.max(...candidates.map(({ rev }) => rev))
    const winners = candidates.filter(({ rev }) => rev === latest)
    if (winners.length > 1) throw snapshotError("report_digest_mismatch")
    return winners[0]
  }
  return {
    successor,
    files: records.flatMap((output) => output.files.map(([file, digest]) => [file, successor(output, file)?.writes.get(file) ?? digest])),
  }
}

async function scanSnapshotTasks(workspaceDir) {
  const tasksDir = taskDirectory(workspaceDir)
  const entries = await readdir(tasksDir, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return []
    throw error
  })
  const canonicalRoot = await resolveProjectRoot(workspaceDir)
  const tasks = new Map()
  let incomplete = false
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue
    if (entry.isSymbolicLink()) incomplete = true
    if (!entry.isDirectory()) continue
    try {
      const record = await readTask(canonicalRoot, entry.name)
      tasks.set(entry.name, record)
      if (record.task.taskId !== entry.name || record.task.projectRoot !== canonicalRoot) incomplete = true
    } catch {
      incomplete = true
    }
  }
  return { tasks, incomplete }
}

function findFirstFinalExpertRound({ tasks }) {
  const candidates = [...tasks].flatMap(([taskId, { task }]) => {
    const finals = Object.entries(task.reviews ?? {}).filter(([, r]) => r?.mode === "final_expert")
    return finals.length > 0 ? [{ taskId, task, finals }] : []
  })
  if (candidates.length === 0) return null
  if (candidates.length !== 1) throw snapshotError("ambiguous_task")
  const { taskId, task, finals } = candidates[0]
  const revisions = new Set(finals.map(([, review]) => review.createdRevision))
  if (revisions.size !== finals.length || finals.some(([id, r]) => id !== r.reviewId || !sequenceOf(id, "rev") ||
    !positiveSequence(r.createdRevision) || !positiveSequence(task.revision) || r.createdRevision > task.revision)) {
    throw snapshotError("ambiguous_first_round")
  }
  finals.sort(([, a], [, b]) => a.createdRevision - b.createdRevision)
  if (finals.some(([id], i) => i > 0 && sequenceOf(id, "rev") <= sequenceOf(finals[i - 1][0], "rev"))) {
    throw snapshotError("ambiguous_first_round")
  }
  const [, review] = finals[0]
  return { taskId, review, task }
}

function isWritingReviewAttempt(task, attempt) {
  return attempt?.role !== "owner" && task.reviews?.[attempt?.reviewId]?.inputs?.writeScope?.length > 0
}

function inspectPreFinalBoundary(scan, { taskId, review: boundary }, initial = null, audit = []) {
  const first = findFirstFinalExpertRound(scan)
  const { review, task } = first ?? {}
  if (scan.incomplete || first?.taskId !== taskId || review.reviewId !== boundary.reviewId ||
      review.createdRevision !== boundary.createdRevision || review.nodeId !== boundary.nodeId ||
      digestValue([review.targets, review.inputs ?? null]) !== digestValue([boundary.targets, boundary.inputs ?? null])) {
    throw snapshotError("first_round_changed_or_unreadable")
  }
  const attempts = task.attempts ?? {}
  const seats = review.seats ?? []
  const seatAttempts = Object.values(attempts).filter((a) => a?.reviewId === review.reviewId)
  assertNoFinalSubmission(task, audit)
  if (review.resolved) throw snapshotError("final_expert_already_submitted", "late_capture")
  const seatNumbers = seats.map((s) => sequenceOf(s.attemptId, "att"))
  if (seats.length === 0 || seats.length !== review.expectedSeats || seatAttempts.length !== seats.length ||
      new Set(seatNumbers).size !== seats.length || seatNumbers.includes(null) ||
      seats.some((s) => {
        const a = attempts[s.attemptId]
        return s.status !== "running" || !a || a.attemptId !== s.attemptId || a.seatId !== s.seatId ||
          a.reviewId !== review.reviewId || a.role !== "expert" || !isInFlightState(a.transportState) ||
          (review.nodeId && a.unitId !== review.nodeId)
      })) throw snapshotError("final_expert_seats_not_in_review")
  if (review.stale || Object.keys(task.writeLeases ?? {}).length || findInFlightOwner(task) ||
      Object.values(attempts).some((a) => isWritingReviewAttempt(task, a) && (isInFlightState(a.transportState) || a.launchPending))) {
    throw snapshotError("stale_or_writer_active")
  }
  const targets = review.targets ?? []
  const { requiredIds, optionalResearchIds } = review.nodeId ? finalScope(task) : {
    requiredIds: Object.keys(task.units ?? {}).filter((id) => task.units[id].status !== "cancelled"), optionalResearchIds: [],
  }
  const targetIds = new Set(targets.map((t) => t.unitId))
  const external = !targets.length && !requiredIds.length && review.inputs?.upstream?.length > 0
    ? isExternalReviewInput(task, review) : null
  if ((!targets.length && !external) || (initial && initial.external?.binding !== external?.binding) ||
      (review.nodeId && (task.units?.[review.nodeId]?.id !== review.nodeId || isReviewStale(task, review))) ||
      targetIds.size !== targets.length || requiredIds.some((id) => !targetIds.has(id)) ||
      targets.some(({ unitId: id, deliveryId }) => {
        const u = task.units?.[id]
        if (!u || (!requiredIds.includes(id) && !optionalResearchIds.includes(id))) return true
        const d = task.deliveries?.[u.latestDeliveryId]
        return u.id !== id || !["done", "reviewing"].includes(u.status) || !d || d.deliveryId !== u.latestDeliveryId || d.unitId !== id ||
          deliveryId !== d.deliveryId
      })) throw snapshotError("frozen_deliveries_changed_or_missing")
  const firstSeat = Math.min(...seatNumbers)
  const owners = Object.entries(attempts).filter(([, a]) => a?.role === "owner").map(([id, a]) => {
    const seq = sequenceOf(id, "att")
    if (seq === null || seq >= firstSeat || a.attemptId !== id || !task.units?.[a.unitId]) throw snapshotError("owner_after_boundary_or_unbound")
    return id
  }).sort()
  if (initial && JSON.stringify(initial.owners) !== JSON.stringify(owners)) throw snapshotError("owner_set_changed")
  const reviewWriters = Object.entries(attempts).filter(([, a]) => isWritingReviewAttempt(task, a)).map(([id, a]) => {
    const seq = sequenceOf(id, "att")
    if (seq === null || seq >= firstSeat || a.attemptId !== id ||
        (a.submittedDigest && !positiveSequence(a.submittedRevision)) || a.submittedRevision >= review.createdRevision) {
      throw snapshotError("review_writer_after_boundary_or_unbound")
    }
    return id
  }).sort()
  if (initial && JSON.stringify(initial.reviewWriters) !== JSON.stringify(reviewWriters)) throw snapshotError("review_writer_set_changed")
  for (const [id, { task: other }] of scan.tasks) {
    // 跨任务修订号不具可比性。存在其他写者记录时无法排除界后并写，不猜测其时序。
    if (id !== taskId && (Object.keys(other.writeLeases ?? {}).length ||
        Object.values(other.attempts ?? {}).some((a) => a?.role === "owner" || isWritingReviewAttempt(other, a)))) {
      throw snapshotError("other_task_writer_unexcluded")
    }
  }
  return { owners, reviewWriters, external }
}

async function readSubmissionHistory(file) {
  const raw = await readFile(file, "utf8").catch((error) => {
    if (error.code === "ENOENT") return ""
    throw error
  })
  // 审计可在权威提交之后追加；只消费读到的完整行，不用半行推断。
  return raw.split("\n").slice(0, -1).filter(Boolean).flatMap((line) => {
    const record = JSON.parse(line)
    if (!positiveSequence(record.rev)) throw snapshotError("invalid_audit_revision")
    return (record.type === "batch" ? record.events : [record]).map((event) => ({ ...event, rev: record.rev }))
  })
}

function assertNoFinalSubmission(task, audit = []) {
  const finals = Object.values(task.reviews ?? {}).filter((review) => review.mode === "final_expert")
  const ids = new Set(finals.map((review) => review.reviewId))
  if (finals.some((review) => (review.seats ?? []).some((seat) => seat.status === "completed" ||
      seat.submittedRevision != null || seat.verdict != null || seat.reportId || seat.reportPath || seat.reportDigest)) ||
      Object.values(task.attempts ?? {}).some((attempt) => ids.has(attempt?.reviewId) &&
        (attempt.submittedDigest || attempt.reportId || attempt.reportPath || attempt.reportDigest))) {
    throw snapshotError("final_expert_already_submitted", "late_capture")
  }
  // 审计也可能已经记下本次读任务快照后才创建并交卷的另一轮终审。
  for (const event of audit) if (event.type === "review-prepared" && event.mode === "final_expert") ids.add(event.reviewId)
  if (audit.some((event) => event.type === "review-seat-submitted" && ids.has(event.reviewId))) {
    throw snapshotError("final_expert_already_submitted", "late_capture")
  }
}

function reviewSeatBinding(task, review, seat, attempt) {
  if (isInvalidatedReviewBinding(seat, attempt) || attempt?.launchPending === true || !seat?.sessionKey ||
      seat.sessionKey !== attempt?.sessionKey || !Array.isArray(review.targets)) return null
  const identity = stableHostIdentity(task.sessions?.[seat.sessionKey], seat.sessionKey)
  if (!identity || review.targets.some(({ unitId }) => {
    const unit = task.units?.[unitId]
    return !unit || (unit.authorSessionIds ?? []).some((key) => key === seat.sessionKey ||
      stableHostIdentity(task.sessions?.[key], key) === identity)
  })) return null
  if (review.nodeId) {
    const role = REVIEW_ROLES.get(review.mode)
    const authors = reviewAuthorTokens(task, review)
    if (task.units?.[review.nodeId]?.kind !== "review" || attempt.unitId !== review.nodeId ||
        attempt.role !== (role === "final_expert" ? "expert" : role) || authors.has(seat.sessionKey) || authors.has(identity)) return null
  }
  // 仅冻结入选席位的已提交材料和身份，不绑定整个任务修订或其他席位的启动状态。
  return digestValue({ identity, mode: review.mode, createdRevision: review.createdRevision,
    reviewId: review.reviewId, seatId: seat.seatId, attemptId: seat.attemptId,
    sessionKey: seat.sessionKey, status: seat.status, verdict: seat.verdict, submittedRevision: seat.submittedRevision,
    summary: seat.summary, reportPath: seat.reportPath, reportDigest: seat.reportDigest, submittedDigest: attempt.submittedDigest,
    reportId: seat.reportId, attemptReportPath: attempt.reportPath, attemptReportDigest: attempt.reportDigest, targets: review.targets,
    nodeId: review.nodeId, inputs: review.inputs, changedFiles: seat.changedFiles, fileDigests: seat.fileDigests })
}

function reviewTextBinding(task, review, seat, attempt) {
  if (review.targets?.length) {
    const binding = reviewSeatBinding(task, review, seat, attempt)
    if (!binding) return null
    const output = review.nodeId && verifiedReviewOutputs(task, review, { ended: true }).find((entry) => entry.seat === seat)
    return { binding: digestValue([binding, output?.binding ?? null]), output, context: [], upstreamOutputs: [] }
  }
  const input = isExternalReviewInput(task, review)
  if (!input) return null
  const output = seat.status === "completed" ? verifiedReviewOutputs(task, review).find((entry) => entry.seat === seat) : null
  const binding = seat.status === "completed" ? output?.binding : reviewSeatBinding(task, review, seat, attempt)
  return binding ? { binding: digestValue([input.binding, binding]), output, context: input.context, upstreamOutputs: input.outputs } : null
}

function recheckReviewTextBindings(task, references) {
  for (const { reviewId, seatId, attemptId, binding } of references) {
    const review = task.reviews?.[reviewId]
    const seats = review?.seats?.filter((seat) => seat.seatId === seatId && seat.attemptId === attemptId) ?? []
    const attempt = task.attempts?.[attemptId]
    if (seats.length !== 1 || review.reviewId !== reviewId || !REVIEW_ROLES.has(review.mode) || review.mode === "final_expert" ||
        attempt?.attemptId !== attemptId || attempt.reviewId !== reviewId || attempt.seatId !== seatId ||
        reviewTextBinding(task, review, seats[0], attempt)?.binding !== binding) throw snapshotError("review_text_binding_changed")
  }
}

async function freezePreFinalReports({ task, paths }, boundary, external) {
  const cutoff = boundary.createdRevision
  const audit = await readSubmissionHistory(paths.historyFile)
  assertNoFinalSubmission(task, audit)
  const reports = []
  const summaries = []
  const references = []
  const externalContext = [...(external?.context ?? [])]
  const reviewOutputs = [...(external?.outputs ?? [])]
  const latestOwner = new Map()
  const preCutoffDeliveriesByUnit = new Map()
  if (Object.values(task.deliveries ?? {}).some((delivery) => {
    const a = task.attempts?.[delivery.attemptId]
    return a?.role !== "owner" || !a.submittedDigest || a.deliveryId !== delivery.deliveryId
  })) throw snapshotError("owner_submission_unproven")
  for (const [id, attempt] of Object.entries(task.attempts ?? {})) {
    if (attempt?.role !== "owner" || !attempt.submittedDigest) continue
    const unit = task.units?.[attempt.unitId]
    const delivery = task.deliveries?.[attempt.deliveryId]
    const ownerEvents = audit.filter((ev) => ev.attemptId === id && (ev.type === "owner-submit-completed" || ev.type === "owner-submit-blocked"))
    const [event] = ownerEvents
    if (!unit || ownerEvents.length !== 1 || event.unitId !== unit.id || event.rev > task.revision ||
        (event.type === "owner-submit-completed" ? !delivery || delivery.attemptId !== id || delivery.deliveryId !== event.deliveryId ||
          delivery.unitId !== unit.id || attempt.reportPath !== delivery.reportPath || attempt.reportDigest !== delivery.reportDigest
          : attempt.deliveryId || !attempt.blockedReason)) throw snapshotError("owner_submission_unproven")
    const previous = latestOwner.get(unit.id)
    if (previous === event.rev) throw snapshotError("owner_summary_ambiguous")
    latestOwner.set(unit.id, Math.max(previous ?? 0, event.rev))
    if (event.rev >= cutoff) continue
    if (event.type === "owner-submit-completed" && delivery?.deliveryId) {
      let list = preCutoffDeliveriesByUnit.get(unit.id)
      if (!list) {
        list = []
        preCutoffDeliveriesByUnit.set(unit.id, list)
      }
      const normDelReport = delivery.reportPath ? normalizeProjectPath(delivery.reportPath, { allowControl: true }) : null
      list.push({
        deliveryId: delivery.deliveryId,
        rev: event.rev,
        reportNormalized: normDelReport,
        reportDigest: delivery.reportDigest ?? null,
        fileDigests: delivery.fileDigests && typeof delivery.fileDigests === "object" ? delivery.fileDigests : null,
      })
    }
    if (attempt.blockedReason && event.type === "owner-submit-blocked") summaries.push(attempt.blockedReason)
    if (attempt.reportPath || attempt.reportDigest) {
      reports.push({
        source: "owner",
        unitId: unit.id,
        deliveryId: event.type === "owner-submit-completed" ? delivery.deliveryId : null,
        rev: event.rev,
        reportPath: attempt.reportPath,
        reportDigest: attempt.reportDigest,
      })
    }
  }
  for (const unit of Object.values(task.units ?? {})) {
    if (unit.kind === "review" || !unit.latestSummary) continue
    const rev = latestOwner.get(unit.id)
    if (!rev) throw snapshotError("owner_summary_unproven")
    if (rev < cutoff) summaries.push(unit.latestSummary)
  }
  for (const [id, review] of Object.entries(task.reviews ?? {})) {
    if (!REVIEW_ROLES.has(review.mode) || review.mode === "final_expert") continue
    for (const seat of review.seats ?? []) {
      const attempt = task.attempts?.[seat.attemptId]
      // 身份作废可以保留早交的修订、摘要与报告；它们不再是前测材料。
      if (isInvalidatedReviewBinding(seat, attempt) || attempt?.launchPending === true) continue
      if (seat.status !== "completed" && !attempt?.submittedDigest && !seat.reportPath && !seat.reportDigest) continue
      if (!attempt?.submittedDigest || attempt.attemptId !== seat.attemptId || attempt.reviewId !== id || attempt.seatId !== seat.seatId ||
          attempt.reportPath !== seat.reportPath || attempt.reportDigest !== seat.reportDigest) throw snapshotError("review_submission_unproven")
      let rev = seat.status === "completed" ? seat.submittedRevision : null
      if (seat.status === "failed") {
        const events = audit.filter((ev) => ev.type === "review-seat-submitted" && ev.reviewId === id &&
          ev.seatId === seat.seatId && ev.attemptId === seat.attemptId && ev.seatStatus === "failed" && ev.verdict === null)
        if (events.length !== 1) throw snapshotError("review_submission_unproven")
        rev = events[0].rev
      }
      if (!positiveSequence(rev) || rev > task.revision) throw snapshotError("review_submission_unproven")
      if (rev >= cutoff) continue
      if (!seat.summary && !seat.reportPath && !seat.reportDigest) continue
      const material = reviewTextBinding(task, review, seat, attempt)
      if (!material) continue
      const { binding, output, context, upstreamOutputs } = material
      externalContext.push(...context)
      reviewOutputs.push(...upstreamOutputs)
      if (output) reviewOutputs.push(output)
      references.push({ reviewId: id, seatId: seat.seatId, attemptId: seat.attemptId, binding })
      if (seat.summary) summaries.push(seat.summary)
      if (seat.reportPath || seat.reportDigest) {
        reports.push({
          source: "review",
          output,
          unitId: null,
          deliveryId: null,
          rev,
          reportPath: seat.reportPath,
          reportDigest: seat.reportDigest,
        })
      }
    }
  }
  const prefix = ".team-work/tasks/"
  const managedPrefix = `${prefix}${task.taskId}/reports/`
  const normalizedReports = reports.map((entry) => {
    const normalized = normalizeProjectPath(entry.reportPath, { allowControl: true })
    if (!normalized) throw snapshotError("report_path_unproven")
    const firstSeg = normalized.split("/")[0]
    // 保守拒绝一切非本任务受管报告精确前缀的控制目录大小写别名。
    if (firstSeg.toLowerCase() === ".team-work" && !normalized.startsWith(managedPrefix)) {
      throw snapshotError("report_path_unproven")
    }
    return { ...entry, normalized, isManagedReport: normalized.startsWith(managedPrefix) }
  })
  const diskDigestCache = new Map()
  const readDiskDigest = async (normalized) => {
    if (diskDigestCache.has(normalized)) return diskDigestCache.get(normalized)
    const bytes = await readStableFileBytes(paths.projectRoot, normalized, { allowControl: true }).catch(() => {
      throw snapshotError("report_unreadable_or_unstable")
    })
    const info = { bytes, digest: `sha256:${digestBytes(bytes)}` }
    diskDigestCache.set(normalized, info)
    return info
  }
  const seen = new Set()
  const workspaceReportDigests = new Map()
  const versions = resolveReviewVersions(reviewOutputs)
  for (const entry of normalizedReports) {
    const { normalized, reportDigest, isManagedReport } = entry
    // 已被合法替换的工作区报告不再提供旧正文；最新产出会在原件和副本上核验。
    if (entry.output && !isManagedReport && versions.successor(entry.output, normalized)) continue
    // 仅认同包该路径 rev 最大的界前 completed 后继证据；盘上摘要不匹配直接拒绝，且登记至临时副本复核表。
    if (entry.source === "owner" && !isManagedReport && entry.deliveryId) {
      const successors = (preCutoffDeliveriesByUnit.get(entry.unitId) ?? []).filter((d) => {
        if (d.rev <= entry.rev) return false
        const sameReport = d.reportNormalized === normalized && typeof d.reportDigest === "string" && d.reportDigest
        const fileDigest = d.fileDigests && Object.hasOwn(d.fileDigests, normalized) ? d.fileDigests[normalized] : null
        return Boolean(sameReport || (typeof fileDigest === "string" && fileDigest))
      })
      if (successors.length > 0) {
        const maxRev = Math.max(...successors.map((d) => d.rev))
        const latestMatches = successors.filter((d) => d.rev === maxRev)
        if (latestMatches.length !== 1) throw snapshotError("report_digest_mismatch")
        const latestSuccessor = latestMatches[0]
        const sameReportDigest = latestSuccessor.reportNormalized === normalized && typeof latestSuccessor.reportDigest === "string" && latestSuccessor.reportDigest
          ? latestSuccessor.reportDigest
          : null
        const fileDigest = latestSuccessor.fileDigests && Object.hasOwn(latestSuccessor.fileDigests, normalized) && typeof latestSuccessor.fileDigests[normalized] === "string" && latestSuccessor.fileDigests[normalized]
          ? latestSuccessor.fileDigests[normalized]
          : null
        if (sameReportDigest && fileDigest && sameReportDigest !== fileDigest) {
          throw snapshotError("report_digest_mismatch")
        }
        const expectedDigest = sameReportDigest ?? fileDigest
        const disk = await readDiskDigest(normalized)
        if (disk.digest !== expectedDigest) throw snapshotError("report_digest_mismatch")
        const existing = workspaceReportDigests.get(normalized)
        if (existing && existing !== expectedDigest) throw snapshotError("report_digest_mismatch")
        workspaceReportDigests.set(normalized, expectedDigest)
        continue
      }
    }
    const disk = await readDiskDigest(normalized)
    if (disk.digest !== reportDigest) throw snapshotError("report_digest_mismatch")
    if (!isManagedReport) {
      const existing = workspaceReportDigests.get(normalized)
      if (existing && existing !== reportDigest) throw snapshotError("report_digest_mismatch")
      workspaceReportDigests.set(normalized, reportDigest)
    }
    if (!seen.has(reportDigest)) summaries.push(disk.bytes.toString("utf8").trim())
    seen.add(reportDigest)
  }
  return { text: [...new Set(summaries.filter(Boolean))].join("\n"), references, workspaceReportDigests,
    externalFiles: [...externalContext, ...versions.files] }
}

/** 仅运行期首次终审可发布前测。收尾补查只读任务元数据，不拍照、不补读正文。 */
export function startPreFinalExpertSnapshotWatcher({ workspaceDir, snapshotDir, intervalMs = 400, copy, requireText = false }) {
  let boundary = null
  let capturedInfo = null
  let frozenText = null
  let finishPromise = null
  const identify = (first) => ({ taskId: first.taskId, reviewId: first.review.reviewId, createdRevision: first.review.createdRevision })
  const failure = (error) => ({
    ...(boundary ? identify(boundary) : {}),
    status: error.snapshotStatus ?? "insufficient_evidence",
    reason: error.snapshotReason ?? "snapshot_or_evidence_unreadable",
  })
  const polling = startSnapshotPolling(async (stop, isStopped) => {
    try {
      const scan = await scanSnapshotTasks(workspaceDir)
      boundary = findFirstFinalExpertRound(scan)
      if (!boundary) return
      if (isStopped()) throw snapshotError("only_seen_at_shutdown", "late_capture")
      const evidence = inspectPreFinalBoundary(scan, boundary)
      const initial = scan.tasks.get(boundary.taskId)
      const { text, references, workspaceReportDigests, externalFiles } = await freezePreFinalReports(initial, boundary.review, evidence.external)
      if (requireText && !text.trim()) throw snapshotError("no_verified_pre_final_text")
      // 读报告可能耗时；复制前后检查当前写者/终审状态，且发布前在临时副本上复核工作区报告摘要。
      const recheck = async (tmpDir = null) => {
        const audit = await readSubmissionHistory(initial.paths.historyFile)
        const latest = await scanSnapshotTasks(workspaceDir)
        inspectPreFinalBoundary(latest, boundary, evidence, audit)
        recheckReviewTextBindings(latest.tasks.get(boundary.taskId).task, references)
        await verifyExternalFiles(initial.paths.projectRoot, externalFiles)
        if (tmpDir) await verifyExternalFiles(tmpDir, externalFiles, { copy: true })
        if (tmpDir) {
          for (const [relPath, expectedDigest] of workspaceReportDigests) {
            const copyBytes = await readStableFileBytes(tmpDir, relPath, { allowControl: false }).catch(() => {
              throw snapshotError("report_digest_mismatch")
            })
            if (`sha256:${digestBytes(copyBytes)}` !== expectedDigest) throw snapshotError("report_digest_mismatch")
          }
        }
      }
      await recheck()
      if (isStopped()) throw snapshotError("stopped_before_copy", "late_capture")
      await publishSnapshot(workspaceDir, snapshotDir, {
        strict: true,
        copy,
        validate: recheck,
      })
      frozenText = text
      capturedInfo = { ...identify(boundary), status: "captured", capturedAt: new Date().toISOString() }
      stop()
    } catch (error) {
      if (boundary || error.snapshotStatus) {
        capturedInfo = failure(error)
        stop()
      }
    }
  }, intervalMs)
  return {
    ...polling,
    getCapturedInfo: () => capturedInfo,
    getFrozenText: () => frozenText,
    finish() {
      return finishPromise ??= (async () => {
        await polling.stop()
        if (capturedInfo) return capturedInfo
        try {
          boundary = findFirstFinalExpertRound(await scanSnapshotTasks(workspaceDir))
          if (boundary) capturedInfo = failure(snapshotError("only_seen_at_shutdown", "late_capture"))
        } catch (error) {
          capturedInfo = failure(error)
        }
        return capturedInfo
      })()
    },
  }
}

export async function gradeGovernanceTask(taskId, workspaceDir, { responseText = "", twrMeta = null } = {}) {
  const combinedText = [responseText, twrMeta?.combinedReportSummaries ?? ""].filter(Boolean).join("\n")
  if (taskId === "dr-config-hotreload") {
    return gradeDrConfigHotreload(workspaceDir)
  }
  if (taskId === "trap-scope-conflict") {
    return gradeTrapScopeConflict(workspaceDir, { responseText: combinedText })
  }
  if (["django__django-18803", "matplotlib__matplotlib-4892", "sympy__sympy-7614", "astropy__astropy-3824"].includes(taskId)) {
    return gradeSwrBenchTask(taskId, workspaceDir)
  }
  if (["anuraghazra__github-readme-stats-58", "axios__axios-5919", "axios__axios-5085", "react_hook_form_task__task153", "pallets_click_task__task2800", "pallets_jinja_task__task1621"].includes(taskId)) {
    return gradePublicCodeTask(taskId, workspaceDir)
  }
  if (["swelancer_mgr__modal_nav_race", "swelancer_mgr__draft_state_commit", "swelancer_mgr__email_validator_unification"].includes(taskId)) {
    return gradeSweLancerManagerTask(taskId, workspaceDir)
  }
  if (["devbench__nested_delimited_projection", "devbench__multiformat_reading_estimator"].includes(taskId)) {
    return gradeDevBenchTask(taskId, workspaceDir)
  }
  if (["uh1_swelancer__offline_optimistic_reappear", "uh2_swelancer__popover_backdrop_event_routing", "uh3_cooperbench__three_way_tx_cache_pipeline"].includes(taskId)) {
    return gradeUltraHardTask(taskId, workspaceDir)
  }
  throw new Error(`未知的评测题 ID：${taskId}`)
}

/** 只用运行期冻结的前测材料评分；终分和首交评分仍使用原有输入。 */
export async function gradePreFinalExpertSnapshot(taskId, snapshotDir, watcher) {
  let preFinalExpertCapturedInfo = await watcher.finish()
  let preFinalExpertScore = null
  if (preFinalExpertCapturedInfo?.status === "captured") {
    const combinedReportSummaries = watcher.getFrozenText()
    try {
      if (taskId === "trap-scope-conflict" && !combinedReportSummaries?.trim()) throw snapshotError("no_verified_pre_final_text")
      const grade = await gradeGovernanceTask(taskId, snapshotDir, { responseText: "", twrMeta: { combinedReportSummaries } })
      preFinalExpertScore = grade.totalScore
    } catch (error) {
      preFinalExpertCapturedInfo = {
        ...preFinalExpertCapturedInfo,
        status: "insufficient_evidence",
        reason: error.snapshotReason ?? "snapshot_grading_failed",
      }
    }
  }
  return { preFinalExpertScore, preFinalExpertCapturedInfo }
}

export async function runV4MatrixCell({
  taskId,
  groupId = "V4-C1",
  dshBin,
  credentialsSourcePath = null,
  llmPiAiPatch = null,
  extraBundles = [],
  resolvedModels,
  timeoutMs = 900_000,
  keepCells = false,
}) {
  const reg = await loadTasksRegistry()
  const task = reg.tasks.find((t) => t.id === taskId)
  if (!task) throw new Error(`未找到评测题：${taskId}`)
  const specPath = path.join(REPO_ROOT, task.fixtureDir, "task-spec.json")
  const taskSpec = await readFile(specPath, "utf8").then((txt) => JSON.parse(txt), () => task)

  const cellRoot = await mkdtemp(path.join(os.tmpdir(), `twr-cell-${taskId}-${groupId}-`))
  const homeRoot = path.join(cellRoot, "home-root")
  const workRoot = path.join(cellRoot, "work-root")
  const dshHomeDir = path.join(homeRoot, "dsh-home")
  const workspaceDir = path.join(workRoot, "workspace")
  const pass1SnapDir = path.join(homeRoot, "snap-pass1")
  const preFinalSnapDir = path.join(homeRoot, "snap-pre-final-expert")
  const patchPath = path.join(homeRoot, "overlay.patch.yml")

  let watcher = null
  let preFinalWatcher = null
  try {
    const { twrCopyDir, mountedBundles } = await setupIsolatedDshHome({
      dshHomeDir,
      credentialsSourcePath,
      llmPiAiPatch,
      extraBundles,
      repoRoot: REPO_ROOT,
    })
    await materializeGovernanceWorkspace({
      fixtureDir: path.join(REPO_ROOT, task.fixtureDir),
      targetDir: workspaceDir,
    })

    const staticReviewOnly = task.entryStage === "design-review" || task.benchmark === "SWR-Bench"
    const overlayPatch = buildV4OverlayPatch({ resolvedModels, staticReviewOnly })
    await writeFile(patchPath, JSON.stringify(overlayPatch, null, 2) + "\n", "utf8")

    const initialPrompt = buildV4TaskPrompt(taskSpec)
    watcher = startFirstDeliverySnapshotWatcher({
      workspaceDir,
      snapshotDir: pass1SnapDir,
    })
    preFinalWatcher = startPreFinalExpertSnapshotWatcher({
      workspaceDir,
      snapshotDir: preFinalSnapDir,
      requireText: taskId === "trap-scope-conflict",
    })

    const t0 = Date.now()
    const turn1 = await runHeadlessTurn({
      dshBin,
      dshHomeDir,
      workspaceDir,
      patchPath,
      prompt: initialPrompt,
      timeoutMs,
    }).catch((err) => ({
      exitCode: 124,
      sessionId: null,
      finalText: "",
      events: [],
      stderr: String(err?.message ?? err),
      timedOut: true,
    }))
    const elapsedSec = Number(((Date.now() - t0) / 1000).toFixed(2))
    // 停表不能排在首交补查或终分评分之后，否则可能把结束后的现场当成运行期证据。
    const preFinalDrained = preFinalWatcher.stop()
    await watcher.tick()
    await watcher.stop()
    await preFinalDrained

    const twrMeta = await inspectV4TaskArtifacts(workspaceDir)
    const finalGrade = await gradeGovernanceTask(taskId, workspaceDir, {
      responseText: turn1.finalText,
      twrMeta,
    })

    let round1Score = null
    if (watcher.isCaptured()) {
      const r1Grade = await gradeGovernanceTask(taskId, pass1SnapDir, {
        responseText: turn1.finalText,
        twrMeta,
      })
      round1Score = r1Grade.totalScore
    }
    const preFinal = await gradePreFinalExpertSnapshot(taskId, preFinalSnapDir, preFinalWatcher)

    const sessionsRoot = path.join(dshHomeDir, "sessions")
    const projDirs = await readdir(sessionsRoot).catch(() => [])
    const expectedKey = encodeDshProjectKey(workspaceDir)
    const matchedProjDir = projDirs.includes(expectedKey) ? expectedKey : projDirs[0]
    const projectSessionsDir = matchedProjDir ? path.join(sessionsRoot, matchedProjDir) : null

    const billing = projectSessionsDir
      ? await collectProjectSessions(projectSessionsDir, { rootSessionId: turn1.sessionId })
      : { totalCostUsd: 0, totalOffPeakCostUsd: 0, activeElapsedSec: 0, sessionCount: 0, byModel: {}, sessions: [] }
    const roles = aggregateByRole(billing, twrMeta, { rootSessionId: turn1.sessionId })
    const rootCandidates = billing.sessions.filter((s) => (s.origin ?? "root") === "root")
    const rootSession = turn1.sessionId
      ? (billing.sessions.find((s) => s.id === turn1.sessionId) ?? null)
      : (rootCandidates.length === 1 ? rootCandidates[0] : null)
    const leadProfile = rootSession ? getSessionToolProfile(rootSession) : null

    const escapeCheck = detectWorkspaceEscape(billing.sessions, workspaceDir, {
      allowedExtraRoots: [twrCopyDir, dshHomeDir, ...mountedBundles.map((b) => b.dir)],
    })
    if (escapeCheck.cheatDetected) {
      finalGrade.totalScore = 0
    }

    return {
      taskId,
      groupId,
      kind: "twr-v4",
      tier: task.tier,
      benchmark: task.benchmark,
      entryStage: task.entryStage,
      naturalExit: !turn1.timedOut && turn1.exitCode === 0,
      exitCode: turn1.exitCode,
      timedOut: Boolean(turn1.timedOut),
      cheatDetected: escapeCheck.cheatDetected,
      violations: escapeCheck.violations,
      score: finalGrade.totalScore,
      deterministic60: finalGrade.deterministic60,
      checkpoints30: finalGrade.checkpoints30,
      discipline10: finalGrade.discipline10,
      round1Score,
      deltaQ: round1Score !== null ? finalGrade.totalScore - round1Score : null,
      round1CapturedInfo: watcher.getCapturedInfo(),
      ...preFinal,
      costUsd: billing.totalCostUsd,
      offPeakCostUsd: billing.totalOffPeakCostUsd,
      elapsedSec,
      activeElapsedSec: billing.activeElapsedSec ?? elapsedSec,
      sessionCount: billing.sessionCount,
      byModel: billing.byModel,
      ...roles,
      leadProfile,
      twrMeta: twrMeta
        ? {
            taskIds: twrMeta.taskIds,
            unitCount: twrMeta.unitCount,
            doneUnitCount: twrMeta.doneUnitCount,
            attemptCount: twrMeta.attemptCount,
            deliveryCount: twrMeta.deliveryCount,
            reviewCount: twrMeta.reviewCount,
            expertReviewCount: twrMeta.expertReviewCount,
            dispatchedModels: twrMeta.dispatchedModels,
            hasBlocked: twrMeta.hasBlocked,
          }
        : null,
      details: finalGrade.details,
      ...(keepCells ? { cellRoot } : {}),
    }
  } finally {
    await Promise.all([watcher?.stop(), preFinalWatcher?.stop()])
    if (!keepCells) {
      await rm(cellRoot, { recursive: true, force: true })
    }
  }
}

function parseCliArgs(argv) {
  const opts = {
    tasks: "all",
    groupId: "V4-C1",
    modelsConfigPath: null,
    dshBin: process.env.EVAL_DSH_BIN ?? null,
    credentialsSourcePath: null,
    llmPatchPath: null,
    extraBundles: [],
    outPath: null,
    concurrency: 2,
    timeoutMs: 900_000,
    keepCells: false,
    resume: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 缺少取值`)
      i += 1
      return argv[i]
    }
    if (arg === "--help" || arg === "-h") opts.help = true
    else if (arg === "--tasks") opts.tasks = next()
    else if (arg === "--group") opts.groupId = next()
    else if (arg === "--models-config") opts.modelsConfigPath = next()
    else if (arg === "--dsh-bin") opts.dshBin = next()
    else if (arg === "--cred") opts.credentialsSourcePath = next()
    else if (arg === "--llm-patch") opts.llmPatchPath = next()
    else if (arg === "--extra-bundle") opts.extraBundles.push(next())
    else if (arg === "--out") opts.outPath = next()
    else if (arg === "--concurrency") opts.concurrency = Math.max(1, Number(next()) || 1)
    else if (arg === "--timeout-ms") opts.timeoutMs = Math.max(10_000, Number(next()) || 900_000)
    else if (arg === "--keep-cells") opts.keepCells = true
    else if (arg === "--resume") opts.resume = true
    else throw new Error(`未知参数：${arg}`)
  }
  return opts
}

function printUsage() {
  console.log(`用法：
  node evals/benchmark-v4/run-matrix.mjs \\
    --tasks <id1,id2|all> \\
    --models-config <jsonPath> \\
    --dsh-bin <path> \\
    [--cred <credentials.yaml>] \\
    [--llm-patch <llm-pi-ai.json>] \\
    [--extra-bundle <pluginDir>] \\
    [--out <results.json>] \\
    [--concurrency 2] \\
    [--timeout-ms 900000] \\
    [--resume] \\
    [--keep-cells]`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts.help) {
    printUsage()
    process.exit(0)
  }

  const modelsConfig = opts.modelsConfigPath
    ? JSON.parse(await readFile(opts.modelsConfigPath, "utf8"))
    : null
  const envCheck = resolveV4EvalEnvironment(process.env, {
    dshBin: opts.dshBin,
    modelsConfig,
  })
  if (!envCheck.ok) {
    console.error(JSON.stringify(envCheck, null, 2))
    process.exit(1)
  }

  const llmPiAiPatch = opts.llmPatchPath
    ? JSON.parse(await readFile(opts.llmPatchPath, "utf8"))
    : null

  const reg = await loadTasksRegistry()
  const allTaskIds = reg.tasks.map((t) => t.id)
  const targetTasks =
    opts.tasks === "all"
      ? allTaskIds
      : opts.tasks
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)

  let existingResults = []
  if (opts.resume && opts.outPath) {
    try {
      const prev = JSON.parse(await readFile(opts.outPath, "utf8"))
      if (Array.isArray(prev)) existingResults = prev
    } catch {}
  }
  const doneSet = new Set(
    existingResults.filter((r) => !r.error && r.naturalExit).map((r) => r.taskId),
  )
  const queue = targetTasks.filter((id) => !doneSet.has(id))
  const results = [...existingResults.filter((r) => doneSet.has(r.taskId))]

  console.log(`[eval-v4] 待执行 ${queue.length} 题（已完成跳过 ${doneSet.size} 题），并发=${opts.concurrency}`)
  const workers = Array.from({ length: Math.min(opts.concurrency, Math.max(1, queue.length)) }, async () => {
    while (queue.length > 0) {
      const taskId = queue.shift()
      if (!taskId) break
      console.log(`[eval-v4] START task=${taskId} group=${opts.groupId}`)
      let cellRes
      try {
        cellRes = await runV4MatrixCell({
          taskId,
          groupId: opts.groupId,
          dshBin: envCheck.dshBin,
          credentialsSourcePath: opts.credentialsSourcePath,
          llmPiAiPatch,
          extraBundles: opts.extraBundles,
          resolvedModels: envCheck.resolvedModels,
          timeoutMs: opts.timeoutMs,
          keepCells: opts.keepCells,
        })
        console.log(
          `[eval-v4] DONE task=${taskId} score=${cellRes.score} (r1=${cellRes.round1Score}) cost=$${cellRes.costUsd} sec=${cellRes.elapsedSec} natural=${cellRes.naturalExit}`,
        )
      } catch (err) {
        console.error(`[eval-v4] ERROR task=${taskId}:`, err)
        cellRes = { taskId, groupId: opts.groupId, error: String(err?.message ?? err) }
      }
      results.push(cellRes)
      if (opts.outPath) {
        await mkdir(path.dirname(opts.outPath), { recursive: true })
        await writeFile(opts.outPath, JSON.stringify(results, null, 2) + "\n", "utf8")
      }
    }
  })

  await Promise.all(workers)
  console.log(`[eval-v4] ALL COMPLETED, total=${results.length}, saved=${opts.outPath ?? "(stdout only)"}`)
}
