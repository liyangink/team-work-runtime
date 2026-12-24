import { digestBytes } from "../core/digest.mjs"
import {
  detectVolumeCaseSensitivity,
  readStableFileBytes,
  resolveProjectRoot,
  resolveVolumePolicies,
  writableMatch,
} from "../core/path-guard.mjs"
import { computeTopologicalLevels, inspectDependencies } from "./dag.mjs"
import {
  affectedIds,
  collectAncestorIds,
  compareReviewNewestFirst,
  deliveryForUnit,
  deriveFinalExpert,
  finalScope,
  findInFlightOwner,
  hasValidNonAuthorReview,
  isReviewStale,
  isVerifiedSeatBinding,
  latestNodeReview,
  parseSeq,
  REVIEW_BUCKET_LIMITS,
  resolveUnitReviewGate,
  reviewApprovalCoversUnit,
  reviewAuthorTokens,
  reviewBucket,
  reviewHistoryFacts,
  reviewLoopSignals,
  reviewNodeState,
  unitProgress,
} from "./review-policy.mjs"
import { TASK_SCHEMA } from "./store.mjs"

// 保留原调用方的导入位置；判断本身全部来自共享规则。
export {
  compareReviewNewestFirst, findInFlightOwner, hasValidNonAuthorReview, hasValidRegularReview,
  isDeliveredUnitStatus, isInFlightState, parseSeq, reviewHistoryFacts, stableHostIdentity,
} from "./review-policy.mjs"

const ROSTER_STATIONS = ["scout", "architect", "builder", "reviewer", "expert", "default"]
const array = (value) => Array.isArray(value) ? value : []

function isCleanApprovedReview(task, review, targetAuthors = null) {
  // 历史批准可截断复验链，但消解当前发现仍要求批准未过期。
  return !isReviewStale(task, review) && reviewHistoryFacts(task, review, targetAuthors).cleanApproved
}

/** 仅保留旧的全局统计接口；门禁及提示按包分桶，不用这个汇总。 */
export function countConsecutiveFinalExpertRejections(task) {
  let count = 0
  const reviews = Object.values(task.reviews ?? {}).filter((r) => r?.mode === "final_expert").sort(compareReviewNewestFirst)
  for (const review of reviews) {
    const { verifiedSeats, cleanApproved, ended } = reviewHistoryFacts(task, review)
    if (cleanApproved) break
    if (ended && verifiedSeats.some((s) => s.verdict === "changes_requested")) count += 1
  }
  return count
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

/** 同一路径只认最后一次真实申报；旧 Owner 交付按全任务 del 序号兜底。 */
function collectDeliveredDigests(task, keyOf, caseInsensitive) {
  const writes = []
  for (const [id, delivery] of Object.entries(task.deliveries ?? {})) {
    const unit = task.units?.[delivery?.unitId]
    if (!unit || unit.kind === "review" || !deliveryForUnit(task, delivery.unitId, id)) continue
    writes.push({ revision: delivery.submittedRevision, sequence: parseSeq(id, "del"), id, digests: Object.entries(delivery.fileDigests ?? {}) })
  }
  for (const review of Object.values(task.reviews ?? {})) {
    const scope = array(review?.inputs?.writeScope)
    if (!review?.nodeId || !scope.length) continue
    const authors = reviewAuthorTokens(task, review)
    for (const seat of array(review.seats)) {
      if (!Number.isSafeInteger(seat?.submittedRevision) || seat.submittedRevision <= 0 ||
          !task.attempts?.[seat.attemptId]?.submittedDigest || !["completed", "failed"].includes(seat.status) ||
          !isVerifiedSeatBinding(task, review, seat, authors)) continue
      const digests = array(seat.changedFiles).filter((file) => typeof file === "string" &&
        writableMatch(scope, file, { caseInsensitive })).map((file) => [file, seat.fileDigests?.[file]])
      writes.push({ revision: seat.submittedRevision, sequence: 0, id: seat.attemptId, digests })
    }
  }
  writes.sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0) || a.sequence - b.sequence || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const result = new Map()
  for (const { digests } of writes) {
    for (const [file, digest] of digests) {
      if (digest === "deleted" || /^sha256:[a-f0-9]{64}$/.test(digest ?? "")) result.set(keyOf(file), digest)
    }
  }
  return result
}

function acceptedDecisions(review) {
  const bucket = reviewBucket(review?.mode)
  return array(review?.decisions).filter((decision) => bucket && decision?.choice === "accept_risk" &&
    decision.bucket === bucket && array(review.targets).some((target) => target?.unitId === decision.unitId))
}

function decisionAlerts(task) {
  return Object.values(task.reviews ?? {}).flatMap((review) => acceptedDecisions(review).map((decision) => ({
    code: "risk_accepted",
    severity: "info",
    reviewId: review.reviewId,
    unitId: decision.unitId,
    bucket: decision.bucket,
    reason: decision.reason,
    message: `包 ${decision.unitId} 明示接受审查 ${review.reviewId} 的风险（不是批准）：${decision.reason}`,
  })))
}

const PAUSE_EXIT = "保留当前已交卷的最佳交付，核实停写，汇报已完成成果、未决卡点及可选方案，结束本轮等待用户裁决"
const WAIT_FOR_REVIEW = "在途审查正在运行中，请等待在途审查收口后再分诊"

/** 看板、派发拒绝和暂停回执共享止损语义；暂停不会自动撤权。 */
export const REVIEW_PAUSE_MESSAGE = `已记录暂停；请${PAUSE_EXIT}`

/** 看板与派发拒绝共享分诊提示；动作顺序不是额外门禁。 */
export function formatReviewDecisionHint(unitId, latestReviewId, { canUpgrade = false, hardStopped = false } = {}) {
  return [
    hardStopped
      ? "专家额度已耗尽（返工 run 与再审均已硬停）：① 仅当确认同包无其他未决契约内真实阻塞、只剩契约外或可下沉项"
      : "先判断后选动作：① 契约内真实阻塞先修根因或换更简抽象；② 确认同包无其他未决契约内阻塞、仅剩契约外或可下沉项",
    `显式传单包 unitId 调用 tw-unit(action:"decide", unitId:"${unitId}", decision:{reviewId:"${latestReviewId}", choice:"accept_risk"}, reason:非空理由)`,
    `${hardStopped ? "② 仍存在契约内真实阻塞、契约边界或方向不明、或未能收敛" : "③ 契约边界或方向不明、连续打回无收敛趋势或继续投入希望不大"}，调用 tw-unit(action:"decide", unitId:"${unitId}", decision:{reviewId:"${latestReviewId}", choice:"pause"}, reason:非空理由)，${PAUSE_EXIT}`,
    canUpgrade && "普通审查也可升级 expert",
    "force 无效",
  ].filter(Boolean).join("；")
}

/** 拒发统计按实际拦截桶展示，动作每包只取一次。 */
export function formatReviewLimitHint(task, unitId, gate, { rejectedBucket } = {}) {
  const { kind, expertChain, regularChain, expertInFlight, regularInFlight } = gate
  const wait = kind === "wait"
  const hardStopped = kind === "expert_hard_stopped"
  const lastChance = kind === "expert_last_chance"
  const bucket = rejectedBucket ?? (kind === "regular_hard_stopped" || (wait && !expertInFlight) ? "regular" : "expert")
  const { count, latestReviewId, trend } = bucket === "regular" ? regularChain : expertChain
  const limit = REVIEW_BUCKET_LIMITS[bucket]
  const inFlight = bucket === "regular" ? regularInFlight : expertInFlight
  const reservation = rejectedBucket ? `、在途 ${inFlight} 轮` : ""
  const { hotFiles, elapsedMinutes } = reviewLoopSignals(task, unitId, Date.now())
  let headline = `包 ${unitId} 的${bucket === "regular" ? "普通" : "专家"}桶已累计打回 ${count} 轮${reservation}，固定上限 ${limit}（最新打回：${latestReviewId ?? "无"}）`
  if (!rejectedBucket && lastChance) {
    headline = `包 ${unitId} 专家审查已累计打回 1/2 轮（仅剩 1 次专家复审额度）`
  } else if (!rejectedBucket && wait) {
    headline = expertInFlight
      ? expertChain.count === 1
        ? `包 ${unitId} 专家审查已累计打回 1/2 轮（末轮专家复审已在途 ${expertInFlight} 轮）`
        : `包 ${unitId} 关联专家审查已在途 ${expertInFlight} 轮（专家桶已打回 ${expertChain.count}/2 轮，普通桶已打回 ${regularChain.count}/2 轮）`
      : `包 ${unitId} 关联普通审查已在途 ${regularInFlight} 轮（普通桶已打回 ${regularChain.count}/2 轮，专家桶已打回 ${expertChain.count}/2 轮）`
    if (expertInFlight && regularInFlight) headline += `，普通审查另有 ${regularInFlight} 轮在途`
  }
  const decisionReviewId = lastChance || hardStopped ? expertChain.latestReviewId : latestReviewId
  return [
    headline,
    trend.length > 0 && `打回趋势：${trend.join(" → ")}`,
    hotFiles.length > 0 && `连续修改热点：${hotFiles.join("、")}`,
    elapsedMinutes !== null && `累计耗时 ${elapsedMinutes}m`,
    lastChance && "请按共同根因一次修透，或按专家建议选 accept_risk / pause",
    wait ? WAIT_FOR_REVIEW : decisionReviewId && formatReviewDecisionHint(unitId, decisionReviewId,
      { canUpgrade: kind === "regular_hard_stopped", hardStopped }),
  ].filter(Boolean).join("；")
}

/**
 * 纯只读计算当前任务的全部实时告警（绝不写入或修改磁盘）。
 */
export async function computeAlerts(
  task,
  { projectRoot = task.projectRoot, liveObservations = [], rosterSummary = null, workspaceDirtyFiles = null } = {},
) {
  const alerts = decisionAlerts(task)
  const units = task.units ?? {}
  const reviews = task.reviews ?? {}
  const leases = task.writeLeases ?? {}
  const attempts = task.attempts ?? {}
  const deliveries = task.deliveries ?? {}
  const { completed, statusById } = unitProgress(task)
  const scope = finalScope(task)
  const staleNodes = new Map()

  // 1. doc_drifted：优先核对当前最近一次派发快照，尚未派发时核对 unit.contextDigest
  for (const unit of Object.values(units)) {
    if (unit.status === "cancelled") continue
    const curAtt = unit.currentAttemptId ? attempts[unit.currentAttemptId] : null
    const review = unit.kind === "review" ? latestNodeReview(task, unit.id) : null
    const digests = review?.inputs?.contextDigest ?? curAtt?.inputSnapshot?.contextDigest ?? unit.contextDigest ?? {}
    if (review && isReviewStale(task, review)) {
      staleNodes.set(unit.id, review.reviewId)
      alerts.push({
        code: "upstream_stale", severity: "warning", unitId: unit.id, reviewId: review.reviewId,
        message: `审查节点 ${unit.id} 的轮次 ${review.reviewId} 已过期；保留原状态和结论，不能作为就绪的依赖`,
      })
    }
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
            ...(review ? { reviewId: review.reviewId } : {}),
            path: relPath,
            message: `包 ${unit.id} 引用文档 ${relPath} 磁盘内容已变更（摘要漂移）`,
          })
        }
      } catch (error) {
        alerts.push({
          code: "doc_drifted",
          severity: "warning",
          unitId: unit.id,
          ...(review ? { reviewId: review.reviewId } : {}),
          path: relPath,
          message: `包 ${unit.id} 引用文档 ${relPath} 当前无法读取：${error.message}`,
        })
      }
    }
  }
  for (const unit of Object.values(units)) {
    if (unit.kind === "review" || !["running", "reviewing", "done"].includes(unit.status)) continue
    for (const id of collectAncestorIds(units, array(unit.dependsOn))) {
      const reviewId = staleNodes.get(id)
      if (!reviewId) continue
      alerts.push({
        code: "upstream_stale", severity: "warning", unitId: unit.id, upstreamUnitId: id, reviewId,
        message: `包 ${unit.id} 的上游审查节点 ${id}（${reviewId}）已过期；不回滚已开始的执行`,
      })
    }
  }

  // 2. review_stale
  for (const rev of Object.values(reviews)) {
    if (rev && isReviewStale(task, rev)) {
      const targets = array(rev.targets)
      if (targets.every((target) => {
        const unit = units[target?.unitId]
        return unit && (unit.status === "cancelled" || hasValidNonAuthorReview(task, unit))
      })) continue
      alerts.push({
        code: "review_stale",
        severity: "warning",
        reviewId: rev.reviewId,
        targetUnitIds: targets.map((t) => t?.unitId).filter(Boolean),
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
    const deliveredDigests = collectDeliveredDigests(task, keyOf, authCaseInsensitive)

    const unownedDirty = []
    for (const file of workspaceDirtyFiles) {
      if (typeof file !== "string" || !file || file.startsWith(".team-work/")) continue
      if (writableMatch(activeScopes, file, { caseInsensitive: authCaseInsensitive })) continue

      const lookupKey = keyOf(file)
      const curDigest = await currentFileDigestOrMissing(projectRoot, file)
      const expectedDeliveryDigest = deliveredDigests.get(lookupKey)
      if (expectedDeliveryDigest && curDigest === expectedDeliveryDigest) continue

      if (!expectedDeliveryDigest && baselineMap.has(lookupKey) && curDigest === baselineMap.get(lookupKey)) continue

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
  const reviewActions = new Map()
  for (const unit of Object.values(units)) {
    if (unit.status === "cancelled") continue
    const gate = unit.kind === "review" ? null : resolveUnitReviewGate(task, unit.id)
    const limitHint = gate && gate.kind !== "none" ? formatReviewLimitHint(task, unit.id, gate) : null
    if (limitHint) {
      reviewActions.set(unit.id, { kind: gate.kind, hint: limitHint })
    }
    if ((unit.reworkCount ?? 0) >= 2) {
      alerts.push({
        code: "rework_high",
        severity: "warning",
        unitId: unit.id,
        reworkCount: unit.reworkCount,
        message: `包 ${unit.id} 有效返工已达 ${unit.reworkCount} 次；${limitHint ??
          "建议结合实际审查结论分诊，或重新核对 charter.md / 拆包边界"}`,
      })
    } else if (limitHint) {
      // 无返工、无 P0/P1 或尚未做全局终审时也应看见分桶门禁。
      alerts.push({ code: "review_limit", severity: "warning", unitId: unit.id, message: limitHint })
    }
    if (statusById[unit.id] !== "done") {
      const depCheck = inspectDependencies(units, unit.id, { task })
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
    if (unit.status !== "done" || unit.kind === "review" || unit.kind === "research") continue
    const del = unit.latestDeliveryId ? deliveries[unit.latestDeliveryId] : null
    const wasWriteUnit = del ? Boolean(del.hadWriteScope) : Array.isArray(unit.writeScope) && unit.writeScope.length > 0
    if (!wasWriteUnit) continue
    if (!hasValidNonAuthorReview(task, unit)) {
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
    const affectedMaxRev = new Map()
    for (const seat of reviewHistoryFacts(task, rev).verifiedSeats) {
      const p0 = seat.severityCounts?.p0 ?? 0
      const p1 = seat.severityCounts?.p1 ?? 0
      if (p0 > 0 || p1 > 0) {
        const subRev = seat.submittedRevision ?? rev.createdRevision ?? parseSeq(rev.reviewId, "rev")
        for (const uid of affectedIds(rev, seat)) {
          affectedMaxRev.set(uid, Math.max(affectedMaxRev.get(uid) ?? 0, subRev))
        }
      }
    }

    const stillOpenUnits = []
    for (const [uid, criticalSubRev] of affectedMaxRev.entries()) {
      const unit = units[uid]
      if (!unit || unit.status === "cancelled") continue
      const followupUnits = [unit, ...Object.values(units).filter((fix) => fix.status === "done" &&
        fix.kind === "fix" && array(fix.fixesReviewIds).includes(rev.reviewId))]
      const resolved = Object.values(reviews).some((other) => other && other.reviewId !== rev.reviewId &&
        (other.createdRevision ?? parseSeq(other.reviewId, "rev")) > criticalSubRev &&
        array(other.targets).some((target) => target && followupUnits.some((u) =>
          target.unitId === u.id && target.deliveryId === u.latestDeliveryId && reviewApprovalCoversUnit(other, u.id))) &&
        isCleanApprovedReview(task, other))
      if (!resolved) stillOpenUnits.push(uid)
    }

    const acceptedIds = new Set(acceptedDecisions(rev).map((decision) => decision.unitId))
    const groups = new Map()
    for (const id of stillOpenUnits) {
      const group = acceptedIds.has(id) ? "risk_accepted" : reviewActions.get(id)?.kind ?? "none"
      if (!groups.has(group)) groups.set(group, [])
      groups.get(group).push(id)
    }
    for (const [group, unitIds] of groups) {
      const riskAccepted = group === "risk_accepted"
      const hint = unitIds.map((id) => reviewActions.get(id)?.hint).filter(Boolean).join("；")
      const affected = unitIds.join(", ")
      alerts.push({
        code: "open_critical_findings",
        severity: riskAccepted ? "info" : "warning",
        reviewId: rev.reviewId,
        unitIds,
        riskAccepted,
        message: riskAccepted
          ? `审查 ${rev.reviewId} 发现的 P0/P1 尚未修复（包 ${affected} 已明示接受风险）`
          : `审查 ${rev.reviewId} 存在未闭环 P0/P1 问题（影响包：${affected}）；${hint || "可定向修复后复验，或用 tw-unit(decide) 明示接受风险"}`,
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
        role: attempts[lease.attemptId]?.role ?? "owner",
        unitId: uid,
        message: `包 ${uid} 写租约处于 retired_unsafe，核查工作区并确认旧写者停写后需调用 tw-dispatch unlock`,
      })
    }
  }
  const { finalExpertStatus, finalExpertReviewId } = deriveFinalExpert(task)
  const latestFinal = finalExpertReviewId ? reviews[finalExpertReviewId] : null
  const finalNode = latestFinal?.nodeId ? units[latestFinal.nodeId] : null
  const activeExternalFinal = finalNode?.kind === "review" && finalNode.status !== "cancelled" &&
    array(latestFinal.inputs?.upstream).length > 0
  if (finalExpertStatus !== "approved" && !scope.notReadyIds.length && (scope.requiredIds.length > 0 || activeExternalFinal)) {
    if (finalExpertReviewId || scope.requiredIds.every((id) => statusById[id] === "done")) {
      const taskWait = Object.keys(leases).length > 0 || findInFlightOwner(task)
        ? "请先收口未释放写租约或在途执行实例"
        : finalExpertStatus === "running" ? "请等待本轮终审收口" : ""
      const unitHints = scope.requiredIds.map((id) => reviewActions.get(id)).filter((action) => action &&
        (!taskWait || action.kind === "wait" || action.kind === "expert_hard_stopped")).map((action) => action.hint)
      const fallback = ["failed", "changes_requested"].includes(finalExpertStatus)
        ? "请处理原终审结论，必要时重派显式 final_expert"
        : activeExternalFinal && !scope.requiredIds.length ? "请处理外部材料的已有终审结论"
          : "请处理已有结论，或对未获批必审包补齐 expert / 发起覆盖当前必审范围的 final_expert"
      const hint = [taskWait, ...unitHints].filter(Boolean).join("；") || fallback
      alerts.push({
        code: "final_expert_pending",
        severity: "warning",
        ...(finalExpertReviewId ? { reviewId: finalExpertReviewId } : {}),
        message: `全局专家终审 ${finalExpertStatus}${finalExpertReviewId ? `（${finalExpertReviewId}）` : ""}，${hint}`,
      })
    }
  }
  if (completed && Object.keys(leases).length > 0) {
    alerts.push({
      code: "live_recovery_needed",
      severity: "warning",
      message: `全部包已标为 done，但尚有未释放的写租约（${Object.keys(leases).join(", ")}），请等待结算或调用 stop/unlock`,
    })
  }
  for (const obs of liveObservations) {
    if (!obs) continue
    if (["prepared", "launching", "unknown_no_session", "stopped", "missing", "error", "unknown"].includes(obs.state)) {
      const hint =
        obs.role === "owner" || Object.values(leases).some((lease) => lease?.attemptId === obs.attemptId)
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

function reviewBadge(task, review, nodeState = null) {
  if (!review) return "-"
  const { verifiedSeats, cleanApproved, partial } = reviewHistoryFacts(task, review)
  const seats = array(review.seats)
  const progress = `${verifiedSeats.length}/${review.expectedSeats ?? seats.length}`
  const rejected = verifiedSeats.some((seat) => seat.verdict === "changes_requested")
  const parts = []
  if (nodeState) parts.push(review.mode)
  if (rejected) parts.push("changes_requested")
  if (cleanApproved) parts.push("approved")
  if (partial) parts.push(`partial:${progress}`)
  else if (rejected || cleanApproved) {
    if (nodeState) parts.push(progress)
  } else if (seats.some((seat) => seat?.status === "running")) {
    parts.push(progress)
  } else {
    // 早交待核不等于还有席位在跑，不能用纯进度掩盖结论未通过核验。
    const showProgress = nodeState || (!verifiedSeats.length && seats.some((seat) => seat?.status === "failed"))
    parts.push(showProgress ? `unverified:${progress}` : "unverified")
  }
  const stale = (nodeState?.stale ?? isReviewStale(task, review)) ? "(过期)" : ""
  return `${review.reviewId}(${parts.join("; ")})${stale}`
}

function reviewNodeRow(task, unit, state) {
  const { review, verdict, partial, stale, ready, validCount, expectedSeats } = state
  const seats = array(review?.seats).filter(Boolean).map((seat) => {
    const session = task.sessions?.[seat.sessionKey]
    return {
      seatId: seat.seatId,
      status: seat.status,
      sessionKey: seat.sessionKey ?? null,
      station: session?.station ?? unit.preferredStation ?? "-",
      modelLabel: formatRosterModel(session?.model),
    }
  })
  return {
    reviewId: review?.reviewId ?? null, reviewMode: review?.mode ?? null,
    verdict, partial, stale, ready, validCount, expectedSeats, reviewSeats: seats,
  }
}

/**
 * 构建完整只读看板投影对象（tw-board 与外部 UI 共用同一份纯数据视图）。
 */
export async function projectBoard(task, options = {}) {
  const { levels, orderedIds } = computeTopologicalLevels(task.units ?? {})
  const { statusById, completed: taskCompleted } = unitProgress(task)
  const rows = orderedIds.map((id) => {
    const unit = task.units[id]
    const lease = task.writeLeases?.[id] ?? null
    const nodeState = unit.kind === "review" ? reviewNodeState(task, id) : null
    const latestReview = nodeState ? nodeState.review : Object.values(task.reviews ?? {}).filter((rev) =>
      array(rev?.targets).some((t) => t?.unitId === id)).sort(compareReviewNewestFirst)[0] ?? null
    const attemptId = nodeState ? array(latestReview?.seats).find((seat) => seat?.attemptId === unit.currentAttemptId)?.attemptId ??
      array(latestReview?.seats).find((seat) => seat?.sessionKey)?.attemptId : unit.currentAttemptId
    const latestAttempt = task.attempts?.[attemptId]
    const session = latestAttempt?.sessionKey ? task.sessions?.[latestAttempt.sessionKey] : null

    return {
      level: `L${levels[id]}`,
      unitId: id,
      title: unit.title ?? "",
      kind: unit.kind ?? "code",
      status: statusById[id],
      dependsOn: unit.dependsOn ?? [],
      writeScope: unit.writeScope ?? [],
      leaseState: lease?.state ?? null,
      forcedReason: latestAttempt?.inputSnapshot?.forcedReason ?? null,
      station: session?.station ?? unit.preferredStation ?? "-",
      modelLabel: formatRosterModel(session?.model),
      latestSessionKey: latestAttempt?.sessionKey ?? null,
      reworkCount: unit.reworkCount ?? 0,
      latestDeliveryId: unit.latestDeliveryId ?? null,
      latestReportPath: task.deliveries?.[unit.latestDeliveryId]?.reportPath || null,
      latestSummary: unit.latestSummary ?? "",
      latestReviewSummary: reviewBadge(task, latestReview, nodeState),
      latestReviewReportPaths: [...new Set(array(latestReview?.seats).map((s) => s?.reportPath).filter((p) => typeof p === "string" && p.trim()))],
      ...(nodeState ? reviewNodeRow(task, unit, nodeState) : {}),
    }
  })

  const cancelledIds = Object.keys(task.units ?? {})
    .filter((id) => task.units[id]?.status === "cancelled")
    .sort()
  const alerts = await computeAlerts(task, options)

  return {
    schema: task.schema,
    taskId: task.taskId,
    title: task.title,
    projectRoot: task.projectRoot,
    revision: task.revision,
    taskCompleted,
    ...deriveFinalExpert(task),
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

/** 原样格式化模型标签；由 Markdown 渲染边界负责转义。 */
export function formatRosterModel(spec) {
  if (typeof spec === "string") return spec.trim() ? spec : "-"
  const { provider, model, effort } = spec ?? {}
  if (typeof provider !== "string" || !provider.trim() || typeof model !== "string" || !model.trim()) return "-"
  return `${provider}/${model}${effort ? `@${effort}` : ""}`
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
    modelsByRunner.get(runner).push(escapeCell(formatRosterModel(model)))
  }
  const lines = [
    "### Team-Work 花名册",
    `- 在线 Runner：${onlineRunners.join(", ") || "无"}`,
    ...ROSTER_STATIONS.map((station) => `- ${station}：${roster?.stations?.[station]?.map((model) => escapeCell(formatRosterModel(model))).join(", ") || "未配置"}`),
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
  const heading = `### 报告：${escapeCell(report.reportId)}（共 ${report.totalChars} 个 UTF-16 字符、${report.totalBytes} 字节；UTF-16 偏移 ${report.offset}；${pageHint}）`
  const summary = `- 任务 ${escapeCell(taskSummary.taskId)}（rev=${taskSummary.revision}，${taskSummary.completed ? "已完结" : "未完结"}）：${counts}；在途=${taskSummary.activeAttemptCount}，未结审查=${taskSummary.openReviewCount}`
  const limitHint = report.truncated && report.limit < 2000
    ? `\n- limit 按 UTF-16 字符数计，非行数；建议省略或调大，也可直接读取 ${escapeCell(report.path)}`
    : ""
  return `${heading}\n${summary}${limitHint}\n\n---\n\n${report.content}`
}

export function renderBoardMarkdown(projection) {
  const lines = [
    `### 任务：${projection.taskId}（\`schema: ${projection.schema}\`, rev=${projection.revision}${projection.taskCompleted ? ", 已全部完结" : ""}）`,
    ...(projection.title ? [`- 标题：${projection.title}`] : []),
    `- 全局专家终审：${projection.finalExpertStatus}（${escapeCell(projection.finalExpertReviewId ?? "-")}）`,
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
    const summary = [
      r.latestSummary ? `${r.latestSummary} (${r.latestReviewSummary})` : r.latestReviewSummary,
      ...(r.latestReportPath ? [`交付报告：${r.latestReportPath}`] : []),
      ...(r.latestReviewReportPaths?.length ? [`审查报告：${r.latestReviewReportPaths.join(", ")}`] : []),
    ].join("；")
    const stations = r.reviewSeats?.length
      ? r.reviewSeats.map((seat) => `${seat.station} (${seat.modelLabel})${seat.sessionKey ? ` · ${seat.sessionKey}` : ""}`).join("；")
      : `${r.station} (${r.modelLabel})${r.latestSessionKey ? ` · ${r.latestSessionKey}` : ""}`
    lines.push(
      `| ${r.level} | ${escapeCell(r.unitId)} | ${escapeCell(r.kind)} | ${escapeCell(r.status + leaseTag + forcedTag)} | ${escapeCell(deps)} | ${escapeCell(stations)} | ${scope} | ${escapeCell(summary)} |`,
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
