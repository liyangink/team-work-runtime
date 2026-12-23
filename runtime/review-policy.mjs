// 审查账本的纯派生规则。历史结论、当前依赖就绪和写者停写是不同的事实。
const IN_FLIGHT_STATES = new Set(["prepared", "launching", "running", "unknown"])
const REGULAR_MODES = new Set(["single", "cross"])
const VERDICTS = new Set(["approved", "changes_requested"])
const array = (value) => Array.isArray(value) ? value : []
const nonEmpty = (value) => typeof value === "string" && Boolean(value.trim())

export function isInFlightState(state) {
  return IN_FLIGHT_STATES.has(state)
}

export function isDeliveredUnitStatus(status) {
  return status === "done" || status === "reviewing"
}

/** Owner 已撤权或失败但启动仍待回执，仍不能做全局终审。 */
export function findInFlightOwner(task) {
  return Object.values(task.attempts ?? {}).find((att) =>
    att?.role === "owner" && (isInFlightState(att.transportState) || att.launchPending === true))
}

/** 按创建修订号、数字序号及 ID 逆序，不依赖对象或席位返回顺序。 */
export function compareReviewNewestFirst(a, b) {
  const revisionDiff = (b.createdRevision ?? 0) - (a.createdRevision ?? 0)
  if (revisionDiff) return revisionDiff
  const aId = a.reviewId ?? ""
  const bId = b.reviewId ?? ""
  const sequenceDiff = Number(/\d+$/.exec(bId)?.[0] ?? 0) - Number(/\d+$/.exec(aId)?.[0] ?? 0)
  return sequenceDiff || (aId < bId ? 1 : aId > bId ? -1 : 0)
}

export function parseSeq(id, prefix) {
  const m = new RegExp(`^${prefix}-(\\d+)$`).exec(String(id ?? ""))
  return m ? Number(m[1]) : 0
}

function normalizeRunnerNamespace(runner, fallbackKey) {
  const name = (nonEmpty(runner) ? runner : fallbackKey?.includes(":") ? fallbackKey.split(":")[0] : "")
    .trim().toLowerCase()
  for (const platform of ["dsh", "agy"]) {
    if (name === platform || name.startsWith(`${platform}-`)) return platform
  }
  return name || "__unscoped__"
}

/** 同宿主的 Runner 别名共享身份；跨宿主的短 ID 不相等。 */
export function stableHostIdentity(session, fallbackKey = null) {
  if (!nonEmpty(session?.hostSessionId)) return null
  return `${normalizeRunnerNamespace(session.runner, typeof fallbackKey === "string" ? fallbackKey : null)}::${session.hostSessionId.trim()}`
}

export function reviewBucket(mode) {
  if (REGULAR_MODES.has(mode)) return "regular"
  if (mode === "expert" || mode === "final_expert") return "expert"
  return null
}

/** 收集指定根及其传递依赖；缺边和损坏的环不会造成无穷遍历。 */
export function collectAncestorIds(units, rootIds = []) {
  const ids = new Set()
  const pending = [...rootIds]
  while (pending.length) {
    const id = pending.pop()
    if (!nonEmpty(id) || ids.has(id)) continue
    ids.add(id)
    pending.push(...array(units?.[id]?.dependsOn))
  }
  return ids
}

/** 冻结祖先与当前祖先取并集；审查节点自己的原席不是自己的作者。 */
export function reviewAuthorTokens(task, review) {
  const targets = array(review?.targets).map((target) => target?.unitId)
  const roots = new Set(targets)
  const nodeId = review?.nodeId
  if (nodeId) {
    for (const id of array(task.units?.[nodeId]?.dependsOn)) roots.add(id)
    for (const id of array(review.inputs?.ancestorUnitIds)) roots.add(id)
    const upstream = array(review.inputs?.upstream)
    for (const ref of upstream) roots.add(ref?.nodeId)
    for (const ref of [...upstream, ...array(review.inputs?.reportRefs)]) {
      const source = task.reviews?.[ref?.reviewId]
      if (!source || source.nodeId === nodeId) continue
      roots.add(source.nodeId)
      for (const target of array(source.targets)) roots.add(target?.unitId)
      for (const id of array(source.inputs?.ancestorUnitIds)) roots.add(id)
    }
  }
  const ids = nodeId ? collectAncestorIds(task.units, roots) : roots
  ids.delete(nodeId)
  const tokens = new Set()
  const add = (key) => {
    if (!nonEmpty(key)) return
    tokens.add(key)
    const host = stableHostIdentity(task.sessions?.[key], key)
    if (host) tokens.add(host)
  }
  for (const id of ids) {
    for (const key of array(task.units?.[id]?.authorSessionIds)) add(key)
  }
  if (nodeId) {
    for (const source of Object.values(task.reviews ?? {})) {
      if (!source?.nodeId || !ids.has(source.nodeId)) continue
      for (const seat of array(source.seats)) {
        if (seat?.status === "completed") add(seat.sessionKey)
      }
    }
    // 旧语法糖轮没有节点，正式引用它的报告仍须排除实际报告作者。
    for (const ref of array(review.inputs?.reportRefs)) {
      const source = task.reviews?.[ref?.reviewId]
      if (!source || source.nodeId === nodeId) continue
      const seat = array(source.seats).find((s) => s?.seatId === ref.seatId &&
        (ref.attemptId == null || s.attemptId === ref.attemptId))
      if (seat?.status === "completed") add(seat.sessionKey)
    }
  }
  return tokens
}

/** 交付必须属于指定执行包；只允许旧记录省略冗余的 deliveryId。 */
export function deliveryForUnit(task, unitId, deliveryId) {
  if (!nonEmpty(unitId) || !nonEmpty(deliveryId)) return null
  const delivery = task?.deliveries?.[deliveryId]
  return delivery?.unitId === unitId && (delivery.deliveryId === undefined || delivery.deliveryId === deliveryId)
    ? delivery : null
}

function hasValidTargets(task, review) {
  if (!Array.isArray(review.targets)) return false
  if (!review.targets.length) return Boolean(review.nodeId)
  const ids = new Set()
  for (const target of review.targets) {
    if (!target || ids.has(target.unitId) || !task.units?.[target.unitId] || task.units[target.unitId].kind === "review" ||
        !deliveryForUnit(task, target.unitId, target.deliveryId)) return false
    ids.add(target.unitId)
  }
  return true
}

/** 身份与席绑定可分别用于结论核验，以及已申报写入的摘要核验。 */
export function isVerifiedSeatBinding(task, review, seat, authors) {
  const bucket = reviewBucket(review?.mode)
  if (!bucket || !nonEmpty(seat?.sessionKey) || seat.invalidatedReason || authors.has(seat.sessionKey)) return false
  const host = stableHostIdentity(task.sessions?.[seat.sessionKey], seat.sessionKey)
  if (host && authors.has(host)) return false
  const att = task.attempts?.[seat.attemptId]
  if (att?.identityInvalidated || att?.transportState === "rejected" || att?.launchPending === true) return false
  const role = bucket === "regular" ? "reviewer" : "expert"
  if (review.nodeId) {
    return task.units?.[review.nodeId]?.kind === "review" && nonEmpty(review.reviewId) &&
      nonEmpty(seat.seatId) && nonEmpty(seat.attemptId) && att?.unitId === review.nodeId &&
      (att.attemptId === undefined || att.attemptId === seat.attemptId) &&
      att.role === role && att.reviewId === review.reviewId && att.seatId === seat.seatId && att.sessionKey === seat.sessionKey
  }
  return !att || (
    (att.attemptId == null || att.attemptId === seat.attemptId) &&
    (att.unitId == null) &&
    (att.role == null || att.role === role) &&
    (att.reviewId == null || att.reviewId === review.reviewId) &&
    (att.seatId == null || att.seatId === seat.seatId) &&
    (att.sessionKey == null || att.sessionKey === seat.sessionKey)
  )
}

function seatsAreConsistent(review, seats) {
  const seatIds = new Set()
  const attemptIds = new Set()
  const sessionKeys = new Set()
  return seats.length > 0 && seats.every((seat) => {
    if (!seat || !["running", "completed", "failed"].includes(seat.status)) return false
    if (review.nodeId && (!nonEmpty(seat.seatId) || !nonEmpty(seat.attemptId))) return false
    for (const [value, seen] of [[seat.seatId, seatIds], [seat.attemptId, attemptIds], [seat.sessionKey, sessionKeys]]) {
      if (value == null) continue // 旧轮可能省略席标识，失败或待启动席可能尚未绑定会话。
      if (seen.has(value)) return false
      seen.add(value)
    }
    return true
  })
}

/** 有效结论不等于整轮结束；干净批准必须完整收口且全席通过。 */
export function reviewHistoryFacts(task, review, authors = null) {
  const seats = array(review?.seats)
  if (!reviewBucket(review?.mode) || !hasValidTargets(task, review) || !seatsAreConsistent(review, seats)) {
    return { verifiedSeats: [], cleanApproved: false, ended: false, partial: false }
  }
  authors ??= reviewAuthorTokens(task, review)
  const verifiedSeats = seats.filter((seat) => seat.status === "completed" && VERDICTS.has(seat.verdict) &&
    isVerifiedSeatBinding(task, review, seat, authors))
  const ended = review.resolved === true && (review.expectedSeats === seats.length || (!review.nodeId && review.expectedSeats === undefined)) &&
    seats.every((seat) => seat.status !== "running" && task.attempts?.[seat.attemptId]?.launchPending !== true)
  const cleanApproved = ended && verifiedSeats.length === seats.length && verifiedSeats.every((seat) =>
    seat.verdict === "approved" && (seat.severityCounts?.p0 ?? 0) === 0 && (seat.severityCounts?.p1 ?? 0) === 0)
  const partial = ended && verifiedSeats.length > 0 && verifiedSeats.length < seats.length
  return { verifiedSeats, cleanApproved, ended, partial }
}

const newestReviews = (task) => Object.values(task.reviews ?? {}).filter(Boolean).sort(compareReviewNewestFirst)

/** 冻结制品、报告及上游版本任一失效都使该轮过期；启动失败不替换旧报告。 */
export function isReviewStale(task, review) {
  const visiting = new Set()
  const memo = new Map()
  function stale(round) {
    if (!round || visiting.has(round)) return true
    if (memo.has(round)) return memo.get(round)
    visiting.add(round)
    const result = Boolean(round.stale) || !hasValidTargets(task, round) || round.targets.some((target) => {
      const unit = task.units[target.unitId]
      return unit.status === "cancelled" || unit.latestDeliveryId !== target.deliveryId
    }) || upstreamIsStale(round)
    visiting.delete(round)
    memo.set(round, result)
    return result
  }
  function usable(round) {
    if (!round) return false
    const { ended, verifiedSeats } = reviewHistoryFacts(task, round)
    return ended && verifiedSeats.length > 0 && !stale(round)
  }
  function replaced(source) {
    return source.nodeId && (task.units?.[source.nodeId]?.status === "cancelled" ||
      Object.values(task.reviews ?? {}).some((other) => other?.nodeId === source.nodeId &&
        !visiting.has(other) && compareReviewNewestFirst(other, source) < 0 && usable(other)))
  }
  function upstreamIsStale(round) {
    const { upstream, reportRefs } = round.inputs ?? {}
    if ((upstream !== undefined && !Array.isArray(upstream)) || (reportRefs !== undefined && !Array.isArray(reportRefs))) return true
    return array(upstream).some((ref) => {
      const source = task.reviews?.[ref?.reviewId]
      return !source || !nonEmpty(ref.nodeId) || source.nodeId !== ref.nodeId || !usable(source) || replaced(source)
    }) || array(reportRefs).some((ref) => {
      const source = task.reviews?.[ref?.reviewId]
      if (!source || stale(source) || replaced(source)) return true
      return !reviewHistoryFacts(task, source).verifiedSeats.some((seat) => seat.seatId === ref.seatId &&
        ["attemptId", "reportPath", "reportDigest", "submittedRevision"].every((key) =>
          (ref[key] ?? null) === (seat[key] ?? null)))
    })
  }
  return stale(review)
}

/** 非作者退回也是有效审查证据，但不是批准。 */
export function hasValidNonAuthorReview(task, unit, { modes = null } = {}) {
  if (!unit?.latestDeliveryId) return false
  return Object.values(task.reviews ?? {}).some((review) => review && (modes === null || modes.has(review.mode)) &&
    array(review.targets).some((target) => target?.unitId === unit.id && target.deliveryId === unit.latestDeliveryId) &&
    !isReviewStale(task, review) && reviewHistoryFacts(task, review).verifiedSeats.length > 0)
}

export function hasValidRegularReview(task, unit) {
  return hasValidNonAuthorReview(task, unit, { modes: REGULAR_MODES })
}

export function latestNodeReview(task, nodeId) {
  return newestReviews(task).find((review) => review.nodeId === nodeId && nodeId) ?? null
}

export function reviewRoundPending(task, review) {
  return array(review.seats).some((seat) => seat?.status === "running" || task.attempts?.[seat?.attemptId]?.launchPending === true)
}

/** 只以最新一轮派生状态；过期不回滚 done，也不回退找更旧的轮放行。 */
export function reviewNodeState(task, nodeId) {
  const unit = task.units?.[nodeId]
  const review = latestNodeReview(task, nodeId)
  const { verifiedSeats, cleanApproved, ended, partial } = reviewHistoryFacts(task, review)
  const validCount = verifiedSeats.length
  const expectedSeats = review?.expectedSeats ?? array(review?.seats).length
  const stale = review ? isReviewStale(task, review) : false
  const verdict = verifiedSeats.some((seat) => seat.verdict === "changes_requested") ? "changes_requested"
    : cleanApproved ? "approved" : null
  const status = unit?.status === "cancelled" ? "cancelled" : !unit || !review ? "pending"
    : reviewRoundPending(task, review) || review.resolved === false ? "running"
      : ended && validCount > 0 ? "done" : "blocked"
  return { review, status, ready: status === "done" && ended && validCount > 0 && !stale, stale, partial, verdict, validCount, expectedSeats }
}

/** 看板、任务目录和工具回执共用完成态；空任务不算完成。 */
export function unitProgress(task) {
  const units = Object.entries(task.units ?? {}).filter(([, unit]) => unit)
  const unitCounts = { total: units.length, pending: 0, running: 0, reviewing: 0, done: 0, blocked: 0, cancelled: 0 }
  const statusById = Object.fromEntries(units.map(([id, unit]) =>
    [id, unit.kind === "review" ? reviewNodeState(task, id).status : unit.status]))
  for (const status of Object.values(statusById)) {
    if (status !== "total" && Object.hasOwn(unitCounts, status)) unitCounts[status] += 1
  }
  const activeCount = unitCounts.total - unitCounts.cancelled
  const doneCount = unitCounts.done
  return { statusById, unitCounts, activeCount, doneCount, completed: activeCount > 0 && activeCount === doneCount }
}

/** 省略或空范围按本轮焦点回退；显式越界范围不能回退为全部。 */
export function affectedIds(review, seat) {
  const targets = new Set(array(review?.targets).map((target) => target?.unitId).filter(nonEmpty))
  const explicit = seat?.affectedUnitIds
  if (explicit !== undefined && !Array.isArray(explicit)) return []
  const ids = explicit?.length ? explicit
    : Array.isArray(review?.inputs?.baselineUnitIds) ? array(review.inputs.focusUnitIds) : targets
  return [...new Set([...ids].filter((id) => targets.has(id)))]
}

/** 只冻结作上下文的已接受风险项，不因整轮干净批准而被视作逐包复核。 */
export function reviewApprovalCoversUnit(review, unitId) {
  if (!array(review?.targets).some((target) => target?.unitId === unitId)) return false
  const { baselineUnitIds, focusUnitIds } = review.inputs ?? {}
  return !Array.isArray(baselineUnitIds) || !Array.isArray(focusUnitIds) ||
    baselineUnitIds.includes(unitId) || focusUnitIds.includes(unitId)
}

/** 逐包逐桶从已结束轮派生打回数；每轮至多一个有效延长，无额外票据。 */
export function reviewChain(task, unitId, bucket) {
  const roundIds = []
  let extension = 0
  for (const review of newestReviews(task)) {
    const actual = reviewBucket(review.mode)
    if (!actual || (actual !== bucket && !(bucket === "regular" && actual === "expert"))) continue
    if (!array(review.targets).some((target) => target?.unitId === unitId)) continue
    const { verifiedSeats, cleanApproved, ended } = reviewHistoryFacts(task, review)
    if (cleanApproved && reviewApprovalCoversUnit(review, unitId)) break
    if (!ended || actual !== bucket || !verifiedSeats.some((seat) =>
      seat.verdict === "changes_requested" && affectedIds(review, seat).includes(unitId))) continue
    roundIds.push(review.reviewId)
    if (array(review.decisions).some((d) => d?.unitId === unitId && d.bucket === bucket && d.choice === "extend")) extension += 1
  }
  return { count: roundIds.length, latestReviewId: roundIds[0] ?? null, extension, roundIds }
}

/** 全局自动选择不把审查节点、阶段后继或确认未写文件的调研当必审。 */
export function finalScope(task) {
  const { units = {} } = task
  const requiredIds = [], optionalResearchIds = [], waitingIds = [], notReadyIds = []
  for (const [id, unit] of Object.entries(units)) {
    if (!unit || unit.kind === "review" || unit.status === "cancelled") continue
    const delivery = deliveryForUnit(task, id, unit.latestDeliveryId)
    if (isDeliveredUnitStatus(unit.status) && unit.kind === "research" && delivery &&
        Array.isArray(delivery.changedFiles) && !delivery.changedFiles.length && !Object.keys(delivery.fileDigests ?? {}).length) {
      optionalResearchIds.push(id)
      continue
    }
    if (!unit.latestDeliveryId && !isDeliveredUnitStatus(unit.status) &&
        [...collectAncestorIds(units, array(unit.dependsOn))].some((ancestor) => units[ancestor]?.kind === "review")) {
      waitingIds.push(id)
      continue
    }
    requiredIds.push(id)
    if (!delivery || !isDeliveredUnitStatus(unit.status)) notReadyIds.push(id)
  }
  return { requiredIds, optionalResearchIds, waitingIds, notReadyIds }
}

/** 只有同桶最新有效打回的当前版本已明示接受风险，才排除出重复派审焦点。 */
export function hasAcceptedCurrentRisk(task, target, { bucket = "expert" } = {}) {
  if (!target || task.units?.[target.unitId]?.latestDeliveryId !== target.deliveryId ||
      !deliveryForUnit(task, target.unitId, target.deliveryId)) return false
  const { latestReviewId } = reviewChain(task, target.unitId, bucket)
  if (!latestReviewId) return false
  const round = task.reviews?.[latestReviewId]
  return array(round?.targets).some((t) => t?.unitId === target.unitId && t.deliveryId === target.deliveryId) &&
    array(round?.decisions).some((d) => d?.unitId === target.unitId && d.bucket === bucket && d.choice === "accept_risk")
}

/** 全量目标继续冻结，未改版且无更新争议的历史批准才进入批准基线。 */
export function finalBaseline(task, targets) {
  const history = newestReviews(task).map((review) => ({ review, ...reviewHistoryFacts(task, review) }))
  const baseline = history.find(({ review, cleanApproved }) => review.mode === "final_expert" && cleanApproved)?.review
  const revision = (review) => review.createdRevision ?? parseSeq(review.reviewId, "rev")
  const baselineUnitIds = [], focusUnitIds = []
  for (const target of targets) {
    if (hasAcceptedCurrentRisk(task, target, { bucket: "expert" })) continue
    const unchanged = baseline && reviewApprovalCoversUnit(baseline, target.unitId) &&
      baseline.targets.some((t) => t.unitId === target.unitId && t.deliveryId === target.deliveryId)
    const disputed = unchanged && history.some(({ review, verifiedSeats }) => {
      const bucket = reviewBucket(review.mode)
      return verifiedSeats.some((seat) => {
        if (seat.verdict !== "changes_requested" || !affectedIds(review, seat).includes(target.unitId)) return false
        const submitted = seat.submittedRevision ?? revision(review)
        // 并行席的晚到发现，不能被其提交之前就已准备的批准掩盖。
        if (submitted < revision(baseline) && compareReviewNewestFirst(review, baseline) >= 0) return false
        return !history.some(({ review: later, cleanApproved }) => cleanApproved && revision(later) > submitted &&
          (reviewBucket(later.mode) === bucket || bucket === "regular") && reviewApprovalCoversUnit(later, target.unitId))
      })
    })
    if (unchanged && !disputed) baselineUnitIds.push(target.unitId)
    else focusUnitIds.push(target.unitId)
  }
  return { baselineReviewId: baseline?.reviewId ?? null, baselineUnitIds, focusUnitIds }
}

/** 当前终审覆盖与当年是否干净批准是两种事实；允许显式带入可选调研。 */
export function deriveFinalExpert(task) {
  const review = newestReviews(task).find((r) => r.mode === "final_expert")
  if (!review) return { finalExpertStatus: "none", finalExpertReviewId: null }
  const result = (status) => ({ finalExpertStatus: status, finalExpertReviewId: review.reviewId })
  const { requiredIds, optionalResearchIds, notReadyIds } = finalScope(task)
  const ids = new Set(array(review.targets).map((target) => target?.unitId))
  const allowed = new Set([...requiredIds, ...optionalResearchIds])
  const external = review.nodeId && array(review.inputs?.upstream).length > 0
  if (isReviewStale(task, review) || notReadyIds.length || requiredIds.some((id) => !ids.has(id)) ||
      [...ids].some((id) => !allowed.has(id)) || (!ids.size && !external)) return result("stale")
  if (reviewRoundPending(task, review)) return result("running")
  const { verifiedSeats, cleanApproved } = reviewHistoryFacts(task, review)
  if (verifiedSeats.some((seat) => seat.verdict === "changes_requested")) return result("changes_requested")
  return result(cleanApproved ? "approved" : "failed")
}
