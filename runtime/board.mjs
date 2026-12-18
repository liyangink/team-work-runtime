import { digestBytes } from "../core/digest.mjs"
import {
  detectVolumeCaseSensitivity,
  readStableFileBytes,
  resolveProjectRoot,
  resolveVolumePolicies,
  writableMatch,
} from "../core/path-guard.mjs"
import { computeTopologicalLevels, inspectDependencies } from "./dag.mjs"
import { TASK_SCHEMA } from "./store.mjs"

const ROSTER_STATIONS = ["scout", "architect", "builder", "reviewer", "expert", "default"]

function parseSeq(id, prefix) {
  const m = new RegExp(`^${prefix}-(\\d+)$`).exec(String(id ?? ""))
  return m ? Number(m[1]) : 0
}

function isReviewStaleLive(review, units) {
  if (review?.stale) return true
  for (const target of review?.targets ?? []) {
    const unit = units?.[target.unitId]
    if (!unit || unit.latestDeliveryId !== target.deliveryId) return true
  }
  return false
}

function hasCriticalFindingInReview(review) {
  for (const seat of review?.seats ?? []) {
    if (seat.status !== "completed") continue
    const p0 = seat.severityCounts?.p0 ?? 0
    const p1 = seat.severityCounts?.p1 ?? 0
    if (p0 > 0 || p1 > 0) return true
  }
  return false
}

function normalizeRunnerNamespace(runner, fallbackKey = null) {
  const rawRunner = typeof runner === "string" ? runner.trim().toLowerCase() : ""
  if (rawRunner) {
    if (rawRunner === "dsh" || rawRunner.startsWith("dsh-")) return "dsh"
    if (rawRunner === "agy" || rawRunner.startsWith("agy-")) return "agy"
    return rawRunner
  }
  if (typeof fallbackKey === "string" && fallbackKey.includes(":")) {
    const prefix = fallbackKey.split(":")[0].trim().toLowerCase()
    if (prefix === "dsh" || prefix.startsWith("dsh-")) return "dsh"
    if (prefix === "agy" || prefix.startsWith("agy-")) return "agy"
    if (prefix) return prefix
  }
  return "__unscoped__"
}

/**
 * 提取带宿主平台/Runner 命名空间的稳定宿主身份，防止跨平台局部 ID 同号误判。
 */
export function stableHostIdentity(session, fallbackKey = null) {
  const hostId = typeof session?.hostSessionId === "string" ? session.hostSessionId.trim() : ""
  if (!hostId) return null
  return `${normalizeRunnerNamespace(session?.runner, fallbackKey)}::${hostId}`
}

function collectAuthorIdsForUnit(unit, sessions = {}) {
  const ids = new Set()
  for (const sid of unit?.authorSessionIds ?? []) {
    if (!sid) continue
    ids.add(sid)
    const hostToken = stableHostIdentity(sessions?.[sid], sid)
    if (hostToken) ids.add(hostToken)
  }
  return ids
}

function isValidAuthorIndependentSeat(seat, unitAuthorIds, sessions = {}) {
  // 强制要求存在真实绑定会话身份，绝不允许空会话或同平台同 hostSessionId 冒充非作者独立审查
  if (seat?.status !== "completed" || !seat.sessionKey) return false
  if (unitAuthorIds.has(seat.sessionKey)) return false
  const seatHostToken = stableHostIdentity(sessions?.[seat.sessionKey], seat.sessionKey)
  if (seatHostToken && unitAuthorIds.has(seatHostToken)) return false
  return true
}

function isCleanApprovedReview(review, units, sessions = {}) {
  // 完整通过必须：resolved=true、未过期、全部席位均为 completed（不可含任何 failed 席位）
  if (!review || review.resolved !== true || isReviewStaleLive(review, units)) return false
  const seats = review.seats ?? []
  if (seats.length === 0 || !seats.every((s) => s.status === "completed")) return false
  const targetAuthors = new Set()
  for (const t of review.targets ?? []) {
    for (const id of collectAuthorIdsForUnit(units?.[t.unitId], sessions)) {
      targetAuthors.add(id)
    }
  }
  return seats.every(
    (s) =>
      isValidAuthorIndependentSeat(s, targetAuthors, sessions) &&
      (s.severityCounts?.p0 ?? 0) === 0 &&
      (s.severityCounts?.p1 ?? 0) === 0 &&
      s.verdict === "approved",
  )
}

export function computeRosterCoverageAlert(rosterSummary) {
  if (!rosterSummary) return null
  const missingStations = []
  if (!rosterSummary.hasExplicitReviewer) missingStations.push("reviewer")
  if (!rosterSummary.hasExplicitExpert) missingStations.push("expert")
  const distinctCount = Number(rosterSummary.distinctModelCount ?? 0)
  if (missingStations.length === 0 && distinctCount >= 3) return null
  return {
    code: "station_coverage_weak",
    severity: "info",
    missingStations,
    distinctModelCount: distinctCount,
    message: `花名册审查/专家覆盖偏弱（缺失工位：${missingStations.join(", ") || "无"}；可区分独立模型数：${distinctCount}，建议至少 3 个）`,
  }
}

async function currentFileDigestOrMissing(projectRoot, relPath) {
  try {
    const bytes = await readStableFileBytes(projectRoot, relPath, { allowControl: false })
    return `sha256:${digestBytes(bytes)}`
  } catch (error) {
    if (error?.code === "ARTIFACT_MISSING") return "deleted"
    return "error"
  }
}

/**
 * 纯只读计算当前任务的全部实时告警（绝不写入或修改磁盘）。
 */
export async function computeAlerts(
  task,
  { projectRoot, liveObservations = [], rosterSummary = null, workspaceDirtyFiles = null } = {},
) {
  const alerts = []
  const units = task.units ?? {}
  const reviews = task.reviews ?? {}
  const leases = task.writeLeases ?? {}
  const attempts = task.attempts ?? {}
  const deliveries = task.deliveries ?? {}

  // 1. doc_drifted：优先核对当前最近一次派发快照，尚未派发时核对 unit.contextDigest
  for (const unit of Object.values(units)) {
    if (unit.status === "cancelled") continue
    const curAtt = unit.currentAttemptId ? attempts[unit.currentAttemptId] : null
    const digests = curAtt?.inputSnapshot?.contextDigest ?? unit.contextDigest ?? {}
    for (const [relPath, expected] of Object.entries(digests)) {
      if (!expected) continue
      try {
        const bytes = await readStableFileBytes(projectRoot, relPath, { allowControl: true })
        const actual = `sha256:${digestBytes(bytes)}`
        if (actual !== expected) {
          alerts.push({
            code: "doc_drifted",
            severity: "warning",
            unitId: unit.id,
            path: relPath,
            message: `包 ${unit.id} 引用文档 ${relPath} 磁盘内容已变更（摘要漂移）`,
          })
        }
      } catch (error) {
        alerts.push({
          code: "doc_drifted",
          severity: "warning",
          unitId: unit.id,
          path: relPath,
          message: `包 ${unit.id} 引用文档 ${relPath} 当前无法读取：${error.message}`,
        })
      }
    }
  }

  // 2. review_stale
  for (const rev of Object.values(reviews)) {
    if (isReviewStaleLive(rev, units)) {
      alerts.push({
        code: "review_stale",
        severity: "warning",
        reviewId: rev.reviewId,
        targetUnitIds: (rev.targets ?? []).map((t) => t.unitId),
        message: `审查 ${rev.reviewId} 所绑定的交付已被新版替换（已过期，不代表新版已审）`,
      })
    }
  }

  // 3. workspace_dirty：核验已交付（含 deleted）与启动前基线摘要，并与交卷/租约共用同一卷大小写授权策略
  if (Array.isArray(workspaceDirtyFiles) && workspaceDirtyFiles.length > 0) {
    let authCaseInsensitive = false
    if (projectRoot) {
      const resolvedRoot = await resolveProjectRoot(projectRoot).catch(() => null)
      if (resolvedRoot) {
        authCaseInsensitive = resolveVolumePolicies(await detectVolumeCaseSensitivity(resolvedRoot)).authCaseInsensitive
      }
    }
    const keyOf = (p) => (authCaseInsensitive ? p.toLowerCase() : p)
    const baselineMap = new Map(
      Object.entries(task.baselineDirtyDigests ?? {}).map(([f, d]) => [keyOf(f), d]),
    )
    const activeScopes = Object.values(leases)
      .filter((l) => l && l.state === "active")
      .flatMap((l) => l.paths ?? [])
    const deliveredDigests = new Map()
    for (const u of Object.values(units)) {
      if (u.status === "cancelled" || !u.latestDeliveryId) continue
      const del = deliveries[u.latestDeliveryId]
      for (const [f, d] of Object.entries(del?.fileDigests ?? {})) {
        deliveredDigests.set(keyOf(f), d)
      }
    }

    const unownedDirty = []
    for (const file of workspaceDirtyFiles) {
      if (typeof file !== "string" || !file || file.startsWith(".team-work/")) continue
      if (writableMatch(activeScopes, file, { caseInsensitive: authCaseInsensitive })) continue

      const lookupKey = keyOf(file)
      const curDigest = await currentFileDigestOrMissing(projectRoot, file)
      const expectedDeliveryDigest = deliveredDigests.get(lookupKey)
      if (expectedDeliveryDigest && curDigest === expectedDeliveryDigest) continue

      if (baselineMap.has(lookupKey) && curDigest === baselineMap.get(lookupKey)) continue

      unownedDirty.push(file)
    }

    if (unownedDirty.length > 0) {
      alerts.push({
        code: "workspace_dirty",
        severity: "warning",
        files: unownedDirty,
        message: `检测到未归属活跃写界的工作区脏文件：${unownedDirty.slice(0, 8).join(", ")}`,
      })
    }
  }

  // 4. rework_high & dependency_cancelled & dependency_missing
  for (const unit of Object.values(units)) {
    if (unit.status === "cancelled") continue
    if ((unit.reworkCount ?? 0) >= 2) {
      alerts.push({
        code: "rework_high",
        severity: "warning",
        unitId: unit.id,
        reworkCount: unit.reworkCount,
        message: `包 ${unit.id} 有效返工已达 ${unit.reworkCount} 次，建议升级 mode="expert" 裁决或重新核对 charter.md / 拆包边界`,
      })
    }
    if (unit.status !== "done") {
      const depCheck = inspectDependencies(units, unit.id)
      if (depCheck.cancelledDeps.length > 0) {
        alerts.push({
          code: "dependency_cancelled",
          severity: "warning",
          unitId: unit.id,
          cancelledDeps: depCheck.cancelledDeps,
          message: `包 ${unit.id} 依赖的前置包已作废：${depCheck.cancelledDeps.join(", ")}`,
        })
      }
      if (depCheck.missingDeps.length > 0) {
        alerts.push({
          code: "dependency_missing",
          severity: "error",
          unitId: unit.id,
          missingDeps: depCheck.missingDeps,
          message: `包 ${unit.id} 引用了不存在的前置包：${depCheck.missingDeps.join(", ")}`,
        })
      }
    }
  }

  // 5. unreviewed_done（基于 Delivery 冻结时的 hadWriteScope 与真实非作者会话）
  for (const unit of Object.values(units)) {
    if (unit.status !== "done") continue
    const del = unit.latestDeliveryId ? deliveries[unit.latestDeliveryId] : null
    const wasWriteUnit = del ? Boolean(del.hadWriteScope) : Array.isArray(unit.writeScope) && unit.writeScope.length > 0
    if (!wasWriteUnit) continue
    const unitAuthors = collectAuthorIdsForUnit(unit, task.sessions ?? {})
    const hasValidReview = Boolean(
      unit.latestDeliveryId &&
        Object.values(reviews).some(
          (rev) =>
            !isReviewStaleLive(rev, units) &&
            (rev.targets ?? []).some((t) => t.unitId === unit.id && t.deliveryId === unit.latestDeliveryId) &&
            (rev.seats ?? []).some((s) => isValidAuthorIndependentSeat(s, unitAuthors, task.sessions ?? {})),
        ),
    )
    if (!hasValidReview) {
      alerts.push({
        code: "unreviewed_done",
        severity: "warning",
        unitId: unit.id,
        message: `写包 ${unit.id} 已结案但尚无针对最新交付的有效非作者审查`,
      })
    }
  }

  // 6. open_critical_findings（仅认 P0/P1；要求完整干净复审，且复审创建晚于该问题提交修订版本，防止并行审查误消解）
  for (const rev of Object.values(reviews)) {
    if (!hasCriticalFindingInReview(rev)) continue
    const targetIdSet = new Set((rev.targets ?? []).map((t) => t.unitId))
    const affectedMaxRev = new Map()
    for (const seat of rev.seats ?? []) {
      if (seat.status !== "completed") continue
      const p0 = seat.severityCounts?.p0 ?? 0
      const p1 = seat.severityCounts?.p1 ?? 0
      if (p0 > 0 || p1 > 0) {
        const subRev = seat.submittedRevision ?? rev.createdRevision ?? parseSeq(rev.reviewId, "rev")
        const list = seat.affectedUnitIds?.length ? seat.affectedUnitIds : [...targetIdSet]
        for (const uid of list) {
          if (!targetIdSet.has(uid)) continue
          affectedMaxRev.set(uid, Math.max(affectedMaxRev.get(uid) ?? 0, subRev))
        }
      }
    }

    const stillOpenUnits = []
    for (const [uid, criticalSubRev] of affectedMaxRev.entries()) {
      const unit = units[uid]
      if (!unit || unit.status === "cancelled") continue
      const deliveryId = unit.latestDeliveryId
      const coveredByCleanReReview = Boolean(
        deliveryId &&
          Object.values(reviews).some((other) => {
            if (other.reviewId === rev.reviewId) return false
            const otherCreatedRev = other.createdRevision ?? parseSeq(other.reviewId, "rev")
            return (
              otherCreatedRev > criticalSubRev &&
              isCleanApprovedReview(other, units, task.sessions ?? {}) &&
              (other.targets ?? []).some((t) => t.unitId === uid && t.deliveryId === deliveryId)
            )
          }),
      )
      const coveredByFixUnit = Object.values(units).some((fixUnit) => {
        if (fixUnit.status !== "done" || fixUnit.kind !== "fix" || !fixUnit.latestDeliveryId) return false
        const linked = Array.isArray(fixUnit.fixesReviewIds) && fixUnit.fixesReviewIds.includes(rev.reviewId)
        if (!linked) return false
        return Object.values(reviews).some((other) => {
          const otherCreatedRev = other.createdRevision ?? parseSeq(other.reviewId, "rev")
          return (
            otherCreatedRev > criticalSubRev &&
            isCleanApprovedReview(other, units, task.sessions ?? {}) &&
            (other.targets ?? []).some((t) => t.unitId === fixUnit.id && t.deliveryId === fixUnit.latestDeliveryId)
          )
        })
      })
      if (!coveredByCleanReReview && !coveredByFixUnit) stillOpenUnits.push(uid)
    }

    if (stillOpenUnits.length > 0) {
      const riskAccepted = stillOpenUnits.every((uid) => units[uid]?.status === "done")
      alerts.push({
        code: "open_critical_findings",
        severity: riskAccepted ? "info" : "warning",
        reviewId: rev.reviewId,
        unitIds: stillOpenUnits,
        riskAccepted,
        message: riskAccepted
          ? `审查 ${rev.reviewId} 发现的 P0/P1 尚未复审修复（包 ${stillOpenUnits.join(", ")} 已由 Lead 接受风险结案）`
          : `审查 ${rev.reviewId} 存在未闭环 P0/P1 问题（影响包：${stillOpenUnits.join(", ")}）；若 Lead 基于源码复核确认为误报或越界，可直接驳回后调用 tw-unit(finish) 结案`,
      })
    }
  }

  // 7. station_coverage_weak
  const coverageAlert = computeRosterCoverageAlert(rosterSummary)
  if (coverageAlert) alerts.push(coverageAlert)

  // 8. live_recovery_needed（含 prepared / launching / unknown 等在途异常）
  for (const [uid, lease] of Object.entries(leases)) {
    if (lease?.state === "retired_unsafe") {
      alerts.push({
        code: "live_recovery_needed",
        severity: "warning",
        role: "owner",
        unitId: uid,
        message: `包 ${uid} 写租约处于 retired_unsafe，核查工作区并确认旧写者停写后需调用 tw-dispatch unlock`,
      })
    }
  }
  const activeUnits = Object.values(units).filter((u) => u.status !== "cancelled")
  if (activeUnits.length > 0 && activeUnits.every((u) => u.status === "done") && Object.keys(leases).length > 0) {
    alerts.push({
      code: "live_recovery_needed",
      severity: "warning",
      role: "owner",
      message: `全部包已标为 done，但尚有未释放的写租约（${Object.keys(leases).join(", ")}），请等待结算或调用 stop/unlock`,
    })
  }
  for (const obs of liveObservations) {
    if (!obs) continue
    if (["prepared", "launching", "unknown_no_session", "stopped", "missing", "error", "unknown"].includes(obs.state)) {
      const hint =
        obs.role === "owner"
          ? "可通过 tw-dispatch stop/unlock 或 reconcileTask 对账收敛"
          : "属于审查/专家席位异常，可直接重派补充席位或结案，不影响业务包"
      alerts.push({
        code: "live_recovery_needed",
        severity: "warning",
        role: obs.role ?? "owner",
        attemptId: obs.attemptId,
        unitId: obs.unitId ?? null,
        reviewId: obs.reviewId ?? null,
        observedState: obs.state,
        message: `执行实例 ${obs.attemptId} 探测异常（${obs.state}），${hint}`,
      })
    }
  }

  return alerts
}

/**
 * 构建完整只读看板投影对象（tw-board 与外部 UI 共用同一份纯数据视图）。
 */
export async function projectBoard(task, options = {}) {
  const { levels, orderedIds } = computeTopologicalLevels(task.units ?? {})
  const rows = orderedIds.map((id) => {
    const unit = task.units[id]
    const lease = task.writeLeases?.[id] ?? null
    const unitReviews = Object.values(task.reviews ?? {}).filter((rev) =>
      (rev.targets ?? []).some((t) => t.unitId === id),
    )
    const latestReview = unitReviews.at(-1) ?? null
    const latestAttempt = unit.currentAttemptId ? task.attempts?.[unit.currentAttemptId] : null
    const session = latestAttempt?.sessionKey ? task.sessions?.[latestAttempt.sessionKey] : null

    let reviewBadge = "-"
    if (latestReview) {
      const staleMark = isReviewStaleLive(latestReview, task.units) ? "(过期)" : ""
      const seats = latestReview.seats ?? []
      const completedSeats = seats.filter((s) => s.status === "completed")
      const failedCount = seats.filter((s) => s.status === "failed").length
      const hasReject = completedSeats.some((s) => s.verdict === "changes_requested")
      let verdictText
      if (hasReject) {
        verdictText = "changes_requested"
      } else if (latestReview.resolved && failedCount > 0) {
        verdictText = `partial:${completedSeats.length}/${latestReview.expectedSeats}`
      } else if (latestReview.resolved && completedSeats.length === seats.length && seats.length > 0) {
        verdictText = seats.every((s) => s.verdict === "approved") ? "approved" : "unverified"
      } else {
        verdictText = `${completedSeats.length}/${latestReview.expectedSeats}`
      }
      reviewBadge = `${latestReview.reviewId}(${verdictText})${staleMark}`
    }

    return {
      level: `L${levels[id]}`,
      unitId: id,
      title: unit.title ?? "",
      kind: unit.kind ?? "code",
      status: unit.status,
      dependsOn: unit.dependsOn ?? [],
      writeScope: unit.writeScope ?? [],
      leaseState: lease?.state ?? null,
      forcedReason: latestAttempt?.inputSnapshot?.forcedReason ?? null,
      station: session?.station ?? unit.preferredStation ?? "-",
      modelLabel: session?.model ? `${session.model.provider}/${session.model.model}` : "-",
      latestSessionKey: latestAttempt?.sessionKey ?? null,
      reworkCount: unit.reworkCount ?? 0,
      latestDeliveryId: unit.latestDeliveryId ?? null,
      latestSummary: unit.latestSummary ?? "",
      latestReviewSummary: reviewBadge,
    }
  })

  const cancelledIds = Object.keys(task.units ?? {})
    .filter((id) => task.units[id]?.status === "cancelled")
    .sort()
  const taskCompleted = rows.length > 0 && rows.every((row) => row.status === "done")
  const alerts = await computeAlerts(task, options)

  return {
    schema: task.schema,
    taskId: task.taskId,
    title: task.title,
    projectRoot: task.projectRoot,
    revision: task.revision,
    taskCompleted,
    rows,
    cancelledIds,
    alerts,
  }
}

function escapeCell(text) {
  return String(text ?? "").replaceAll("|", "\\|").replaceAll("`", "\\`").replace(/\r?\n/g, " ")
}

function formatAlertLines(alerts) {
  if (!alerts || alerts.length === 0) return ["- 告警：无"]
  return alerts.map((a) => `- 告警 [${a.code}]：${a.message}`)
}

function formatRosterModel({ provider, model, effort }) {
  return escapeCell(`${provider}/${model}${effort ? `@${effort}` : ""}`)
}

/** 将在线花名册和任务目录压成 Markdown；旧目录只计数、不逐条展开。 */
export function renderBoardRosterMarkdown({ roster, tasks, alerts, projectRoot }) {
  const onlineRunners = Object.entries(roster?.runners ?? {})
    .filter(([, runner]) => runner.connected)
    .map(([id]) => escapeCell(id))
  const modelsByRunner = new Map()
  for (const model of roster?.models ?? []) {
    const runner = model.runner ?? "未标明 Runner"
    if (!modelsByRunner.has(runner)) modelsByRunner.set(runner, [])
    modelsByRunner.get(runner).push(formatRosterModel(model))
  }
  const lines = [
    "### Team-Work 花名册",
    `- 在线 Runner：${onlineRunners.join(", ") || "无"}`,
    ...ROSTER_STATIONS.map((station) => `- ${station}：${roster?.stations?.[station]?.map(formatRosterModel).join(", ") || "未配置"}`),
    "",
    "#### 在线模型",
    ...(modelsByRunner.size > 0
      ? [...modelsByRunner].map(([runner, models]) => `- ${escapeCell(runner)}：${models.join(", ")}`)
      : ["- 无"]),
  ]
  if (projectRoot) {
    const active = tasks.filter((t) => t.schema === TASK_SCHEMA && (t.unitCount === 0 || t.doneCount < t.unitCount))
    const legacyCount = tasks.filter((t) => t.schema === "legacy-or-incomplete").length
    const unknownCount = tasks.filter((t) => t.schema !== TASK_SCHEMA && t.schema !== "legacy-or-incomplete").length
    lines.push("", `#### v4 活跃任务：${escapeCell(projectRoot)}`)
    if (!active.length) lines.push("- 无")
    for (const task of active) {
      const title = task.title ? `：${escapeCell(task.title)}` : ""
      lines.push(`- ${escapeCell(task.taskId)}${title}（rev=${task.revision}，完成 ${task.doneCount}/${task.unitCount}）`)
    }
    if (legacyCount) lines.push(`- legacy-or-incomplete：${legacyCount} 个目录（已折叠）`)
    if (unknownCount) lines.push(`- 其他不可识别或损坏目录：${unknownCount} 个`)
  }
  const runnerWarnings = (roster?.warnings ?? []).map((message) => ({ code: "runner_warning", message }))
  lines.push("", ...formatAlertLines([...alerts, ...runnerWarnings]))
  return lines.join("\n")
}

/** 元信息与报告正文分离；分页沿用存储层的 UTF-16 偏移，绝不转义正文。 */
export function renderReportSliceMarkdown({ report, taskSummary }) {
  const pageHint = report.truncated ? `下一页 offset=${report.nextOffset}` : "已到末页"
  const counts = Object.entries(taskSummary.unitCounts).map(([status, count]) => `${status}=${count}`).join(", ")
  const heading = `### 报告：${escapeCell(report.reportId)}（共 ${report.totalBytes} 字节；UTF-16 偏移 ${report.offset}；${pageHint}）`
  const summary = `- 任务 ${escapeCell(taskSummary.taskId)}（rev=${taskSummary.revision}，${taskSummary.completed ? "已完结" : "未完结"}）：${counts}；在途=${taskSummary.activeAttemptCount}，未结审查=${taskSummary.openReviewCount}`
  return `${heading}\n${summary}\n\n---\n\n${report.content}`
}

export function renderBoardMarkdown(projection) {
  const lines = [
    `### 任务：${projection.taskId}（\`schema: ${projection.schema}\`, rev=${projection.revision}${projection.taskCompleted ? ", 已全部完结" : ""}）`,
    ...(projection.title ? [`- 标题：${projection.title}`] : []),
    ...formatAlertLines(projection.alerts),
    "",
    "| 层级 | 包 ID | 类型 | 状态 | 依赖 | 工位 / 模型 | 写界 | 最近结果 / 审查 |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
  ]

  for (const r of projection.rows) {
    const deps = r.dependsOn.length > 0 ? r.dependsOn.join(", ") : "-"
    const scope = r.writeScope.length > 0 ? r.writeScope.map((s) => `\`${escapeCell(s)}\``).join(", ") : "`只读`"
    const leaseTag = r.leaseState ? ` [租约:${r.leaseState}]` : ""
    const forcedTag = r.forcedReason ? ` [强绕:${r.forcedReason}]` : ""
    const summary = r.latestSummary ? `${r.latestSummary} (${r.latestReviewSummary})` : r.latestReviewSummary
    const sessionTag = r.latestSessionKey ? ` · ${escapeCell(r.latestSessionKey)}` : ""
    lines.push(
      `| ${r.level} | ${escapeCell(r.unitId)} | ${escapeCell(r.kind)} | ${escapeCell(r.status + leaseTag + forcedTag)} | ${escapeCell(deps)} | ${escapeCell(`${r.station} (${r.modelLabel})`)}${sessionTag} | ${scope} | ${escapeCell(summary)} |`,
    )
  }

  if (projection.cancelledIds.length > 0) {
    lines.push("", `- 已作废包：${projection.cancelledIds.join(", ")}`)
  }
  return lines.join("\n")
}

export function renderUnitDeltaMarkdown(projection, changedUnitIds) {
  const targetSet = new Set(changedUnitIds)
  const affectedRows = projection.rows.filter(
    (r) => targetSet.has(r.unitId) || r.dependsOn.some((d) => targetSet.has(d)),
  )
  const lines = [
    `### 包变更回执：${projection.taskId}（rev=${projection.revision}）`,
    ...formatAlertLines(projection.alerts),
    "",
    "| 层级 | 包 ID | 类型 | 状态 | 依赖 | 写界 |",
    "| :--- | :--- | :--- | :--- | :--- | :--- |",
  ]
  for (const r of affectedRows) {
    const deps = r.dependsOn.length > 0 ? r.dependsOn.join(", ") : "-"
    const scope = r.writeScope.length > 0 ? r.writeScope.map((s) => `\`${escapeCell(s)}\``).join(", ") : "`只读`"
    lines.push(`| ${r.level} | ${escapeCell(r.unitId)} | ${escapeCell(r.kind)} | ${escapeCell(r.status)} | ${escapeCell(deps)} | ${scope} |`)
  }
  const cancelledChanged = [...targetSet].filter((id) => projection.cancelledIds.includes(id))
  if (cancelledChanged.length > 0) {
    lines.push("", `- 已作废包：${cancelledChanged.join(", ")}`)
  }
  return lines.join("\n")
}
