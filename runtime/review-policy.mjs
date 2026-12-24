// 审查账本的纯派生规则。历史结论、当前依赖就绪和写者停写是不同的事实。
const IN_FLIGHT_STATES = new Set(["prepared", "launching", "running", "unknown"])
const REGULAR_MODES = new Set(["single", "cross"])
export const REVIEW_BUCKET_LIMITS = Object.freeze({ regular: 2, expert: 2 })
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
    // 无节点旧轮与本节点转专家的正式报告，都排除被引用席的实际作者。
    for (const ref of array(review.inputs?.reportRefs)) {
      const source = task.reviews?.[ref?.reviewId]
      if (!source || source === review) continue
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
  return reviewStaleness(task).stale(review)
}

/** 冻结报告和引用校验共用来源资格：需收口、存在有效席且未过期或被替换。 */
export function reviewReportSourceSeats(task, review) {
  return reviewStaleness(task).sourceSeats(review)
}

function reviewStaleness(task) {
  const visiting = new Set()
  function withRound(round, inspect) {
    if (!round || visiting.has(round)) return true
    visiting.add(round)
    try {
      return inspect(round)
    } finally {
      visiting.delete(round)
    }
  }
  function stale(round) {
    return withRound(round, (current) => Boolean(current.stale) || !hasValidTargets(task, current) || current.targets.some((target) => {
      const unit = task.units[target.unitId]
      return unit.status === "cancelled" || unit.latestDeliveryId !== target.deliveryId
    }) || invalidReferences(current))
  }
  function settledSeats(round) {
    const { ended, verifiedSeats } = reviewHistoryFacts(task, round)
    return ended && verifiedSeats.length && !stale(round) ? verifiedSeats : []
  }
  function replaced(source) {
    // 访问栈上的裁决轮不能证明自己已替换来源；其他同节点轮仍需真实核验。
    return source.nodeId && (task.units?.[source.nodeId]?.status === "cancelled" ||
      Object.values(task.reviews ?? {}).some((other) => other?.nodeId === source.nodeId &&
        !visiting.has(other) && compareReviewNewestFirst(other, source) < 0 && settledSeats(other).length > 0))
  }
  function sourceSeats(source) {
    const seats = settledSeats(source)
    return seats.length && !replaced(source) ? seats : []
  }
  function invalidReferences(round) {
    const { upstream, reportRefs } = round.inputs ?? {}
    if ((upstream !== undefined && !Array.isArray(upstream)) || (reportRefs !== undefined && !Array.isArray(reportRefs))) return true
    // 同一访问栈中多个席可共用来源校验；进入别的访问路径时不复用此结果。
    const sources = new Map()
    const seatsOf = (source) => {
      if (!sources.has(source)) sources.set(source, sourceSeats(source))
      return sources.get(source)
    }
    return array(upstream).some((ref) => {
      const source = task.reviews?.[ref?.reviewId]
      return !source || !nonEmpty(ref.nodeId) || source.nodeId !== ref.nodeId || seatsOf(source).length === 0
    }) || array(reportRefs).some((ref) => {
      const source = task.reviews?.[ref?.reviewId]
      return !seatsOf(source).some((seat) => seat.seatId === ref.seatId &&
        ["attemptId", "reportPath", "reportDigest", "submittedRevision"].every((key) =>
          (ref[key] ?? null) === (seat[key] ?? null)))
    })
  }
  // 整轮与逐包入口都先把当前轮放入访问栈；结果取决于路径，不能跨路径复用。
  return { stale, sourceSeats, upstreamIsStale: (round) => withRound(round, invalidReferences) }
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

/** 只统计实际焦点中有匹配在途席的轮次；旧版交付上的预占仍占用轮额。 */
export function countInFlightReviews(task, unitId, bucket, { currentOnly = false } = {}) {
  const role = bucket === "expert" ? "expert" : "reviewer"
  return Object.values(task.reviews ?? {}).filter((round) => {
    if (!round || reviewBucket(round.mode) !== bucket) return false
    const target = array(round.targets).find((t) => t?.unitId === unitId)
    if (!target || !deliveryForUnit(task, unitId, target.deliveryId) || !reviewRoundPending(task, round) ||
        (currentOnly && task.units?.[unitId]?.latestDeliveryId !== target.deliveryId) ||
        (Array.isArray(round.inputs?.focusUnitIds) && !round.inputs.focusUnitIds.includes(unitId))) return false
    return array(round.seats).some((seat) => {
      const att = task.attempts?.[seat?.attemptId]
      return att && att.reviewId === round.reviewId && att.role === role && att.seatId === seat.seatId &&
        (att.unitId ?? null) === (round.nodeId ?? null) &&
        (att.launchPending === true || (seat.status === "running" && isInFlightState(att.transportState)))
    })
  }).length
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

const positiveInt = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0)
const reviewRevision = (review) => positiveInt(review.createdRevision) || parseSeq(review.reviewId, "rev")
const seatRevision = (review, seat) => positiveInt(seat.submittedRevision) || reviewRevision(review)
const reviewHistory = (task) => newestReviews(task).map((review) => ({ review, ...reviewHistoryFacts(task, review) }))

/** 以批准创建水位截断旧打回；早建晚交的席位仍保留。 */
export function unresolvedReviewRejections(task, unitId, bucket, { endedOnly = true, history = reviewHistory(task) } = {}) {
  let cutoffRev = 0
  for (const { review, cleanApproved } of history) {
    const actual = reviewBucket(review.mode)
    if ((actual === bucket || (bucket === "regular" && actual === "expert")) &&
        cleanApproved && reviewApprovalCoversUnit(review, unitId)) cutoffRev = Math.max(cutoffRev, reviewRevision(review))
  }
  const rounds = []
  for (const { review, verifiedSeats, ended } of history) {
    const actual = reviewBucket(review.mode)
    if (actual !== bucket || (endedOnly && !ended)) continue
    const rejectedSeats = verifiedSeats.filter((seat) => seat.verdict === "changes_requested")
    const relevantSeats = rejectedSeats.filter((seat) =>
      seatRevision(review, seat) >= cutoffRev && affectedIds(review, seat).includes(unitId))
    if (relevantSeats.length) rounds.push({ review, rejectedSeats, relevantSeats,
      maxSubmitted: Math.max(...relevantSeats.map((seat) => seatRevision(review, seat))) })
  }
  return rounds
}

/** 逐包逐桶从已结束轮派生打回数和时间正序趋势，不读取历史加轮决定。 */
export function reviewChain(task, unitId, bucket) {
  const roundIds = [], trend = []
  for (const { review, rejectedSeats, relevantSeats } of unresolvedReviewRejections(task, unitId, bucket)) {
    roundIds.push(review.reviewId)
    const sum = (key) => relevantSeats.reduce((total, seat) => total + positiveInt(seat.severityCounts?.[key]), 0)
    const scope = review.targets.length > 1 || rejectedSeats.length > 1 ? "，按席位/轮次口径" : ""
    trend.push(`${review.reviewId}(${sum("p0")}P0/${sum("p1")}P1${scope})`)
  }
  return { count: roundIds.length, latestReviewId: roundIds[0] ?? null, roundIds, trend: trend.reverse() }
}

/** 看板和触限错误共享唯一动作；预占不等于实际打回。 */
export function resolveUnitReviewGate(task, unitId) {
  const expertChain = reviewChain(task, unitId, "expert")
  const regularChain = reviewChain(task, unitId, "regular")
  const expertInFlight = countInFlightReviews(task, unitId, "expert")
  const regularInFlight = countInFlightReviews(task, unitId, "regular")
  const { expert, regular } = REVIEW_BUCKET_LIMITS
  const kind = expertChain.count >= expert ? "expert_hard_stopped"
    : expertInFlight || regularInFlight ? "wait"
    : expertChain.count === expert - 1 ? "expert_last_chance"
    : regularChain.count >= regular ? "regular_hard_stopped"
    : "none"
  const blocked = { expert: expertChain.count + expertInFlight >= expert, regular: regularChain.count + regularInFlight >= regular }
  const expertRound = { unitId, round: expertChain.count + 1, limit: expert, isFinalRound: expertChain.count === expert - 1,
    escalatedFromRegular: regularChain.count >= regular, expertInFlight, regularInFlight }
  return { kind, expertChain, regularChain, expertInFlight, regularInFlight, blocked, expertRound }
}

/** 热点只认同包相邻交付中的连续修改；耗时用调用方给定的时刻，均不落账。 */
export function reviewLoopSignals(task, unitId, now) {
  const deliveries = Object.entries(task.deliveries ?? {}).filter(([id]) => deliveryForUnit(task, unitId, id))
    .sort(([aId, a], [bId, b]) => parseSeq(aId, "del") - parseSeq(bId, "del") ||
      positiveInt(a.submittedRevision) - positiveInt(b.submittedRevision))
  const peaks = new Map()
  let previous = new Map()
  for (const [, delivery] of deliveries) {
    const current = new Map()
    for (const file of new Set(array(delivery.changedFiles).filter(nonEmpty))) {
      const streak = (previous.get(file) ?? 0) + 1
      current.set(file, streak)
      if (streak >= 2) peaks.set(file, Math.max(streak, peaks.get(file) ?? 0))
    }
    previous = current
  }
  const hotFiles = [...peaks].sort(([a, aCount], [b, bCount]) => bCount - aCount || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, 3).map(([file]) => file)
  const elapsed = now - (nonEmpty(task.createdAt) ? Date.parse(task.createdAt) : NaN)
  const elapsedMinutes = Number.isFinite(elapsed) && elapsed >= 0 ? Math.floor(elapsed / 60_000) : null
  return { hotFiles, elapsedMinutes }
}

/** 单次确证空交付：必须显式申报空 changedFiles 且 fileDigests 为普通空对象（非缺失、null 或数组）。 */
function isConfirmedEmptyDelivery(delivery) {
  return Boolean(delivery) &&
    Array.isArray(delivery.changedFiles) &&
    delivery.changedFiles.length === 0 &&
    Boolean(delivery.fileDigests) &&
    typeof delivery.fileDigests === "object" &&
    !Array.isArray(delivery.fileDigests) &&
    Object.keys(delivery.fileDigests).length === 0
}

/** 仅当 design/spec 包已交卷、历次交付均确证无写且不存在有写授权（或写界未知）的已提交阻塞轮时返回 true。 */
function isConfirmedReadonlyDesignUnit(task, id, unit, latestDelivery) {
  if ((unit.kind !== "design" && unit.kind !== "spec") || !isDeliveredUnitStatus(unit.status) || !isConfirmedEmptyDelivery(latestDelivery)) {
    return false
  }
  for (const [deliveryId, delivery] of Object.entries(task.deliveries ?? {})) {
    if (delivery?.unitId !== id) continue
    if (!deliveryForUnit(task, id, deliveryId) || !isConfirmedEmptyDelivery(delivery)) return false
  }
  for (const att of Object.values(task.attempts ?? {})) {
    if (att?.unitId !== id || att.role !== "owner" || nonEmpty(att.deliveryId)) continue
    if (!nonEmpty(att.submittedDigest) && !nonEmpty(att.blockedReason)) continue
    const scope = att.inputSnapshot?.writeScope
    if (!Array.isArray(scope) || scope.length > 0) return false
  }
  return true
}

/** 收集活跃传递祖先：可穿透活跃 review 节点，遇已取消或缺失节点即停止穿透。 */
function collectActiveAncestorIds(units, rootIds = []) {
  const ids = new Set()
  const pending = [...rootIds]
  while (pending.length) {
    const id = pending.pop()
    if (!nonEmpty(id) || ids.has(id)) continue
    const node = units?.[id]
    if (!node || node.status === "cancelled") continue
    ids.add(id)
    pending.push(...array(node.dependsOn))
  }
  return ids
}

/** 基于已有 submittedRevision 与全任务 del 序号判定下游当前交付是否严格晚于前置设计现版。 */
function isDeliveredAfter(laterId, laterDelivery, earlierId, earlierDelivery) {
  const laterRev = positiveInt(laterDelivery?.submittedRevision)
  const earlierRev = positiveInt(earlierDelivery?.submittedRevision)
  const laterSeq = parseSeq(laterId, "del")
  const earlierSeq = parseSeq(earlierId, "del")
  if (laterRev > 0 && earlierRev > 0) {
    if (laterRev !== earlierRev) {
      if (laterRev < earlierRev) return false
      return !(laterSeq > 0 && earlierSeq > 0 && laterSeq <= earlierSeq)
    }
    return laterSeq > 0 && earlierSeq > 0 && laterSeq > earlierSeq
  }
  return laterSeq > 0 && earlierSeq > 0 && laterSeq > earlierSeq
}

/** 全局自动选择不把审查节点、阶段后继、未写文件的调研或已有更晚下游必审交付承接的只读前置设计当必审。 */
export function finalScope(task) {
  const { units = {} } = task
  const requiredIds = [], optionalResearchIds = [], optionalDesignIds = [], waitingIds = [], notReadyIds = []
  const candidates = []
  const substantiveDelivered = []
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
    const isReadonlyDesign = isConfirmedReadonlyDesignUnit(task, id, unit, delivery)
    candidates.push({ id, unit, delivery, isReadonlyDesign })
    if (!isReadonlyDesign && delivery && isDeliveredUnitStatus(unit.status)) {
      substantiveDelivered.push({
        id,
        deliveryId: unit.latestDeliveryId,
        delivery,
        ancestors: collectActiveAncestorIds(units, array(unit.dependsOn)),
      })
    }
  }
  for (const { id, unit, delivery, isReadonlyDesign } of candidates) {
    if (isReadonlyDesign && substantiveDelivered.some((downstream) =>
      downstream.ancestors.has(id) && isDeliveredAfter(downstream.deliveryId, downstream.delivery, unit.latestDeliveryId, delivery))) {
      optionalDesignIds.push(id)
      continue
    }
    requiredIds.push(id)
    if (!delivery || !isDeliveredUnitStatus(unit.status)) notReadyIds.push(id)
  }
  return {
    requiredIds,
    optionalIds: [...optionalResearchIds, ...optionalDesignIds],
    optionalResearchIds,
    optionalDesignIds,
    waitingIds,
    notReadyIds,
  }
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

function activeAncestorsPrecedeApproval(task, round, target, unitDelivery) {
  const ancestors = collectActiveAncestorIds(task.units, array(task.units[target.unitId].dependsOn))
  ancestors.delete(target.unitId)
  const frozen = positiveInt(round.createdRevision)
  for (const id of ancestors) {
    const node = task.units[id]
    if (node.kind === "review") {
      const state = reviewNodeState(task, id)
      if (!state.ready || (frozen && (reviewRevision(state.review) >= frozen ||
          reviewHistoryFacts(task, state.review).verifiedSeats.some((seat) => seatRevision(state.review, seat) >= frozen)))) return false
      continue
    }
    const delivery = deliveryForUnit(task, id, node.latestDeliveryId)
    if (!delivery || !isDeliveredUnitStatus(node.status)) return false
    const submitted = positiveInt(delivery.submittedRevision)
    if (frozen && submitted) {
      if (frozen <= submitted) return false
    } else {
      const bound = round.targets.find((item) => item.unitId === id)
      if (bound ? bound.deliveryId !== node.latestDeliveryId
        : !isDeliveredAfter(target.deliveryId, unitDelivery, node.latestDeliveryId, delivery)) return false
    }
  }
  return true
}

/** 基础资格只核对本轮及其依赖，不扫描跨轮争议。 */
function isEligibleApprovalEvidence(task, round, target, { allowedBuckets, facts }) {
  const unit = task.units?.[target.unitId]
  const delivery = deliveryForUnit(task, target.unitId, target.deliveryId)
  if (!allowedBuckets.has(reviewBucket(round.mode)) || !unit || !isDeliveredUnitStatus(unit.status) ||
      unit.latestDeliveryId !== target.deliveryId || !delivery || !facts.cleanApproved ||
      !round.targets.some((item) => item.unitId === target.unitId && item.deliveryId === target.deliveryId) ||
      !reviewApprovalCoversUnit(round, target.unitId) || reviewStaleness(task).upstreamIsStale(round)) return false
  // 只有可证实的兄弟目标漂移才允许逐包拆开整轮过期标记。
  if (round.stale && !round.targets.some((other) => {
    if (other.unitId === target.unitId) return false
    const sibling = task.units[other.unitId]
    return sibling.status === "cancelled" || sibling.latestDeliveryId !== other.deliveryId ||
      !activeAncestorsPrecedeApproval(task, round, other, deliveryForUnit(task, other.unitId, other.deliveryId))
  })) return false
  return activeAncestorsPrecedeApproval(task, round, target, delivery)
}

const EXPERT_APPROVAL = new Set(["expert"])
const ANY_APPROVAL = new Set(["regular", "expert"])

function findValidExpertApprovalForTarget(task, target, history) {
  const eligible = (facts, allowedBuckets) => isEligibleApprovalEvidence(task, facts.review, target, { allowedBuckets, facts })
  const app = history.find((facts) => eligible(facts, EXPERT_APPROVAL))?.review
  if (!app) return null
  for (const { review, verifiedSeats } of history) {
    for (const seat of verifiedSeats) {
      if (seat.verdict !== "changes_requested" || !affectedIds(review, seat).includes(target.unitId)) continue
      const submitted = seatRevision(review, seat)
      if (submitted < reviewRevision(app) && compareReviewNewestFirst(review, app) >= 0) continue
      const buckets = reviewBucket(review.mode) === "expert" ? EXPERT_APPROVAL : ANY_APPROVAL
      if (!history.some((later) => reviewRevision(later.review) > submitted && eligible(later, buckets))) return null
    }
  }
  return app
}

/** 全量冻结目标，但风险项不进基线或焦点；全获批时显式复核全部目标。 */
export function finalBaseline(task, targets) {
  const history = reviewHistory(task)
  let baseline = null
  const baselineUnitIds = [], focusUnitIds = []
  for (const target of targets) {
    if (hasAcceptedCurrentRisk(task, target, { bucket: "expert" })) continue
    const approval = findValidExpertApprovalForTarget(task, target, history)
    if (approval) {
      baselineUnitIds.push(target.unitId)
      if (!baseline || compareReviewNewestFirst(approval, baseline) < 0) baseline = approval
    } else focusUnitIds.push(target.unitId)
  }
  if (targets.length && baselineUnitIds.length === targets.length) {
    return { baselineReviewId: null, baselineUnitIds: [], focusUnitIds: targets.map((t) => t.unitId) }
  }
  return { baselineReviewId: baseline?.reviewId ?? null, baselineUnitIds, focusUnitIds }
}

/** 当前终审覆盖与当年是否干净批准是两种事实；允许显式带入可选无写调研或已承接只读前置设计。 */
export function deriveFinalExpert(task) {
  const history = reviewHistory(task)
  const explicit = history.find(({ review }) => review.mode === "final_expert")
  const result = (status, review = explicit?.review) => ({ finalExpertStatus: status, finalExpertReviewId: review?.reviewId ?? null })
  const { requiredIds, optionalIds, notReadyIds } = finalScope(task)
  let explicitApproval = false
  let proofIds = requiredIds
  if (explicit) {
    const { review, verifiedSeats, cleanApproved } = explicit
    const ids = new Set(array(review.targets).map((target) => target?.unitId))
    const allowed = new Set([...requiredIds, ...optionalIds])
    const external = review.nodeId && array(review.inputs?.upstream).some((ref) =>
      task.reviews?.[ref?.reviewId]?.targets?.length === 0)
    if (!isReviewStale(task, review) && !notReadyIds.length && requiredIds.every((id) => ids.has(id)) &&
        [...ids].every((id) => allowed.has(id)) && (ids.size || external)) {
      if (reviewRoundPending(task, review)) return result("running")
      if (verifiedSeats.some((seat) => seat.verdict === "changes_requested")) return result("changes_requested")
      if (!cleanApproved) return result("failed")
      if (!ids.size) return result("approved") // 合法外部空目标没有执行包可证明。
      if (!requiredIds.length) proofIds = [...ids]
      explicitApproval = true
    }
  }
  if (!notReadyIds.length && proofIds.length) {
    const proofs = proofIds.map((unitId) => findValidExpertApprovalForTarget(task,
      { unitId, deliveryId: task.units[unitId].latestDeliveryId }, history))
    if (proofs.every(Boolean)) return explicitApproval ? result("approved") : result("approved", proofs.sort(compareReviewNewestFirst)[0])
  }
  return result(explicit ? "stale" : "none")
}
