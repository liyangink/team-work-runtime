import { randomUUID } from "node:crypto"
import path from "node:path"

import { BYTES_DIGEST_ALGORITHM, digestBytes, digestValue } from "../core/digest.mjs"
import { StoreError } from "../core/fs-atomic.mjs"
import {
  assertIdentifier,
  detectVolumeCaseSensitivity,
  normalizeProjectPath,
  readStableFileBytes,
  resolveProjectRoot,
  resolveVolumePolicies,
} from "../core/path-guard.mjs"
import {
  computeRosterCoverageAlert,
  formatReviewLimitHint,
  formatRosterModel,
  projectBoard,
  renderBoardMarkdown,
  renderBoardRosterMarkdown,
  renderReportSliceMarkdown,
  renderUnitDeltaMarkdown,
  REVIEW_PAUSE_MESSAGE,
} from "./board.mjs"
import {
  affectedIds, collectAncestorIds, compareReviewNewestFirst, deliveryForUnit,
  finalBaseline, finalScope, findInFlightOwner, hasAcceptedCurrentRisk, hasValidRegularReview,
  isDeliveredUnitStatus, isInFlightState, isReviewStale, latestNodeReview, parseSeq, REVIEW_BUCKET_LIMITS,
  resolveUnitReviewGate, reviewAuthorTokens, reviewBucket, reviewChain, reviewHistoryFacts, reviewNodeState, reviewReportSourceSeats,
  stableHostIdentity, unitProgress, unresolvedReviewRejections,
} from "./review-policy.mjs"
import { assertAcyclic, assertDependenciesSatisfied, normalizeDependsOn } from "./dag.mjs"
import {
  acquireLease,
  assertChangedFilesWithinScope,
  assertNoWriteScopeConflict,
  assertUnitLeaseFree,
  assertValidWriteScope,
  markLeaseRetiredUnsafe,
  releaseLease,
  unlockRetiredLease,
} from "./leases.mjs"
import { listTasks, mutateTask, readReportSlice, readTask } from "./store.mjs"

const DEFAULT_KIND_TO_STATION = Object.freeze({
  research: "scout",
  design: "architect",
  code: "builder",
  integration: "builder",
  test: "builder",
  fix: "builder",
})

const SUBMITTABLE_STATES = new Set(["prepared", "launching", "running", "unknown"])
const SUBMIT_SUCCESS_MESSAGE = "交卷已受理，本轮已结束；宿主会自动唤醒协调者，无需再发消息通知或重复汇报，请立即停止工具调用并结束本轮。"
const REVIEW_VERDICTS = Object.freeze(["approved", "changes_requested"])
const REVIEW_DECISIONS = Object.freeze(["accept_risk", "pause"])
const UNOBSERVED_STATES = new Set(["missing", "unknown_no_session", "unknown", "error"])
const ACTIVE_LAUNCH_KEYS = new Set()

function isExpertMode(mode) {
  return mode === "expert" || mode === "final_expert"
}

// 终审只能覆盖任务锁内当前全部已交卷活跃包的冻结交付。
function resolveFinalExpertTargetsInLock(task, requestedIds, { external = false } = {}) {
  const notReady = (message) => new StoreError("FINAL_EXPERT_NOT_READY", message)
  const { requiredIds, optionalIds, notReadyIds } = finalScope(task)
  if (notReadyIds.length) {
    throw notReady(`终审要求全部必审包已交卷（done 或 reviewing）；未交卷或缺失有效交付：${notReadyIds.join(", ")}`)
  }
  const leases = Object.keys(task.writeLeases ?? {})
  if (leases.length) throw notReady(`请先收口未释放的写租约：${leases.join(", ")}`)
  const owner = findInFlightOwner(task)
  if (owner) throw notReady(`请等待在途执行实例 ${owner.attemptId} 收口后再发起终审`)
  if (!requestedIds.length) {
    if (!requiredIds.length && !external) throw notReady("没有必审交付；可主动点名已交卷调研包，或以显式审查节点裁决外部报告")
    return [...requiredIds].sort()
  }
  const allowed = new Set([...requiredIds, ...optionalIds])
  const missing = requiredIds.filter((id) => !requestedIds.includes(id))
  const extra = requestedIds.filter((id) => !allowed.has(id))
  if (missing.length || extra.length) {
    throw notReady(`终审目标须覆盖全部必审包（缺少：${missing.join(", ") || "无"}；多传：${extra.join(", ") || "无"}），请补齐或省略 targetUnitIds`)
  }
  return requestedIds
}

const array = (value) => Array.isArray(value) ? value : []

function makePendingUnit(spec) {
  return { ...spec, status: "pending", authorSessionIds: [], authorModels: [], reworkCount: 0,
    currentAttemptId: null, latestDeliveryId: null, latestSummary: "" }
}

function assertReviewLimits(task, unitIds, mode = null, resolveGate = (id) => resolveUnitReviewGate(task, id)) {
  const bucket = reviewBucket(mode)
  for (const unitId of unitIds) {
    const gate = resolveGate(unitId)
    for (const checkedBucket of bucket === "regular" ? ["expert", "regular"] : ["expert"]) {
      if (!(mode === null ? gate.kind === "expert_hard_stopped" : gate.blocked[checkedBucket])) continue
      const { count, latestReviewId } = checkedBucket === "expert" ? gate.expertChain : gate.regularChain
      const limit = REVIEW_BUCKET_LIMITS[checkedBucket]
      const inFlight = checkedBucket === "expert" ? gate.expertInFlight : gate.regularInFlight
      throw new StoreError("REVIEW_LIMIT_REACHED",
        formatReviewLimitHint(task, unitId, gate, { rejectedBucket: checkedBucket }),
        [{ unitId, bucket: checkedBucket, count, limit, inFlight, latestReviewId }])
    }
  }
}

function reviewDecisionInLock(task, { decision, unitId, reason }) {
  const { reviewId, choice } = decision
  const round = task.reviews?.[reviewId]
  if (!round) throw new StoreError("REVIEW_NOT_FOUND", `审查记录不存在：${reviewId}`)
  const { ended, verifiedSeats } = reviewHistoryFacts(task, round)
  const bucket = reviewBucket(round.mode)
  const affected = new Set(ended ? verifiedSeats.filter((seat) => seat.verdict === "changes_requested")
    .flatMap((seat) => affectedIds(round, seat)) : [])
  const ids = [...affected].filter((id) => !unitId || id === unitId)
  if (!ids.length) throw new StoreError("INVALID_STATE", `审查 ${reviewId} 不包含指定范围内可用于 ${choice} 的有效打回`)
  const changedUnitIds = []
  for (const id of ids) {
    if (choice === "accept_risk") {
      round.decisions ??= []
      if (round.decisions.some((d) => d.unitId === id && d.bucket === bucket && d.choice === choice)) continue
      round.decisions.push({ unitId: id, bucket, choice, reason, revision: task.revision + 1 })
      const unit = task.units[id]
      if (unit.status === "reviewing" &&
          round.targets.some((target) => target.unitId === id && target.deliveryId === unit.latestDeliveryId)) unit.status = "done"
    }
    changedUnitIds.push(id)
  }
  const result = { ok: true, reviewId, choice, changedUnitIds, unitIds: ids,
    revision: task.revision + (changedUnitIds.length ? 1 : 0),
    ...(choice === "pause" ? { message: REVIEW_PAUSE_MESSAGE } : {}) }
  if (!changedUnitIds.length) return { noChange: true, result: { ...result, noChange: true, idempotent: true } }
  return { auditEvent: { type: "review-decision", reviewId, choice, reason, bucket, unitIds: changedUnitIds }, result }
}

const ALLOWED_UNIT_FIELDS = Object.freeze([
  "id",
  "title",
  "kind",
  "focus",
  "station",
  "writeScope",
  "dependsOn",
  "fixesReviewIds",
  "contextFiles",
])
const ALLOWED_UNIT_FIELD_SET = new Set(ALLOWED_UNIT_FIELDS)

const UNIT_SPEC_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", description: "包唯一标识（如 pkg-1）" },
    title: { type: "string", description: "包标题" },
    kind: { type: "string", description: "包类型（research 交卷直达完成；review 为审查节点；另有 design/code/integration/test/fix 等）" },
    focus: { type: "string", description: "目标、验收重点与约束说明" },
    station: { type: "string", description: "首选执行工位（如 scout/architect/builder）" },
    writeScope: { type: "array", items: { type: "string" }, description: "允许修改的项目相对路径或目录前缀（空数组表示只读）" },
    dependsOn: { type: "array", items: { type: "string" }, description: "前置依赖包 ID 列表" },
    fixesReviewIds: { type: "array", items: { type: "string" }, description: "修复包所针对的历史 reviewId 列表" },
    contextFiles: { type: "array", items: { type: "string" }, description: "附加只读参考文件路径列表" },
  },
})

function assertValidUnitFields(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new StoreError("INVALID_PARAMS", "包定义必须是对象")
  }
  const unknownFields = Object.keys(spec).filter((k) => !ALLOWED_UNIT_FIELD_SET.has(k))
  if (unknownFields.length > 0) {
    throw new StoreError(
      "INVALID_PARAMS",
      `包定义包含未定义字段：${unknownFields.join(", ")}；合法字段仅限：${ALLOWED_UNIT_FIELDS.join(", ")}`,
    )
  }
}

function buildEmptyFocusNotice(task, unitIds) {
  const emptyIds = unitIds.filter((id) => {
    const u = task.units?.[id]
    const focusText = typeof u?.focus === "string" ? u.focus.trim() : ""
    return u && u.status !== "cancelled" && focusText === ""
  })
  if (emptyIds.length === 0) return null
  const message = `包 ${emptyIds.join(", ")} 的 focus 为空，建议补充目标与验收约束（或在 tw-dispatch run 时传 focus）`
  return {
    warning: { code: "EMPTY_UNIT_FOCUS", unitIds: emptyIds, message },
    markdownLine: `> 提醒：${message}`,
  }
}

function normalizeModelOverrideInput(rawOverride) {
  if (rawOverride === undefined || rawOverride === null) return null
  if (typeof rawOverride === "object") {
    if (Array.isArray(rawOverride)) {
      throw new StoreError("INVALID_PARAMS", "modelOverride 不能是数组，请传模型字符串或对象")
    }
    return rawOverride
  }
  if (typeof rawOverride !== "string") {
    throw new StoreError("INVALID_PARAMS", "modelOverride 必须是字符串或模型对象")
  }
  const trimmed = rawOverride.trim()
  if (!trimmed) {
    throw new StoreError("INVALID_PARAMS", "modelOverride 不能为空字符串")
  }
  if (trimmed.startsWith("{")) {
    let parsed
    try {
      parsed = JSON.parse(trimmed)
    } catch (err) {
      throw new StoreError("INVALID_PARAMS", `modelOverride JSON 解析失败：${err.message}`)
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new StoreError("INVALID_PARAMS", "modelOverride JSON 字符串必须解析为对象")
    }
    return parsed
  }
  if (trimmed.startsWith("[")) {
    throw new StoreError("INVALID_PARAMS", "modelOverride 不能是 JSON 数组")
  }
  return trimmed
}

function normalizeReviewModelsInput(rawModels) {
  if (rawModels === undefined || rawModels === null) return null
  let list = rawModels
  if (typeof rawModels === "string") {
    const trimmed = rawModels.trim()
    if (!trimmed) {
      throw new StoreError("INVALID_PARAMS", "models 不能为空字符串")
    }
    if (!trimmed.startsWith("[")) {
      throw new StoreError("INVALID_PARAMS", "models 为字符串时必须是 JSON 数组（以 [ 开头）")
    }
    try {
      list = JSON.parse(trimmed)
    } catch (err) {
      throw new StoreError("INVALID_PARAMS", `models JSON 数组解析失败：${err.message}`)
    }
  }
  if (!Array.isArray(list)) {
    throw new StoreError("INVALID_PARAMS", "models 必须是数组或可解析为数组的 JSON 字符串")
  }
  const normalized = []
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    if (typeof item === "string") {
      const s = item.trim()
      if (!s) {
        throw new StoreError("INVALID_PARAMS", `models 第 ${i + 1} 项不能为空字符串`)
      }
      if (s.startsWith("{")) {
        let parsed
        try {
          parsed = JSON.parse(s)
        } catch (err) {
          throw new StoreError("INVALID_PARAMS", `models 第 ${i + 1} 项 JSON 对象解析失败：${err.message}`)
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new StoreError("INVALID_PARAMS", `models 第 ${i + 1} 项 JSON 字符串必须解析为对象`)
        }
        normalized.push(parsed)
      } else if (s.startsWith("[")) {
        throw new StoreError("INVALID_PARAMS", `models 第 ${i + 1} 项不能是嵌套数组`)
      } else {
        normalized.push(s)
      }
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      normalized.push(item)
    } else {
      throw new StoreError("INVALID_PARAMS", `models 第 ${i + 1} 项必须是模型字符串或对象`)
    }
  }
  return normalized.length > 0 ? normalized : null
}

function makeLaunchKey(projectRoot, taskId, attemptId) {
  return `${projectRoot}::${taskId}::${attemptId}`
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error.code === "ESRCH") return false
    return true
  }
}

function isLaunchStillInFlight(att, launchKey) {
  if (!att?.launchPending) return false
  if (Number.isInteger(att.launchPid) && att.launchPid > 0 && att.launchPid !== process.pid) {
    return processIsAlive(att.launchPid)
  }
  return ACTIVE_LAUNCH_KEYS.has(launchKey)
}

function extractScopedTokens(sessionKey, session = null) {
  const tokens = []
  if (typeof sessionKey === "string" && sessionKey.trim()) tokens.push(sessionKey.trim())
  if (typeof session?.sessionKey === "string" && session.sessionKey.trim() && session.sessionKey.trim() !== sessionKey?.trim()) {
    tokens.push(session.sessionKey.trim())
  }
  const hostToken = stableHostIdentity(session, sessionKey)
  if (hostToken) tokens.push(hostToken)
  return tokens
}

function collectProtectedTokens(t, { excludeAttemptIds = [], extraProtectedAttemptIds = [] } = {}) {
  const excluded = new Set(excludeAttemptIds)
  const extraProtected = new Set(extraProtectedAttemptIds)
  const activeLeaseAttempts = new Set(
    Object.values(t.writeLeases ?? {})
      .map((l) => l?.attemptId)
      .filter(Boolean),
  )
  const protectedTokens = new Set()
  for (const att of Object.values(t.attempts ?? {})) {
    if (!att) continue
    // 历史已 settled 且不持有写租约的旧轮次不再享有取消保护（避免阻塞 followup 合法续派后的 stop），永久作者校验另走 unit.authorSessionIds
    const isCurrentlyActive =
      extraProtected.has(att.attemptId) ||
      (!excluded.has(att.attemptId) &&
        (isInFlightState(att.transportState) || att.launchPending || activeLeaseAttempts.has(att.attemptId)))
    if (!isCurrentlyActive) continue
    const keys = [
      att.sessionKey,
      att.lateConflictingSessionKey,
      ...(att.conflictingSessionKeys ?? []),
    ].filter(Boolean)
    for (const k of keys) {
      for (const tok of extractScopedTokens(k, t.sessions?.[k])) {
        protectedTokens.add(tok)
      }
    }
  }
  return protectedTokens
}

function mergeSessionMetadataInLock(t, sessionKey, incomingSession) {
  if (!sessionKey || !incomingSession) return
  const existing = t.sessions?.[sessionKey]
  if (!existing) {
    t.sessions[sessionKey] = { ...incomingSession, sessionKey }
    return
  }
  const merged = { ...existing }
  if (!merged.runner && incomingSession.runner) merged.runner = incomingSession.runner
  if (!merged.hostSessionId && incomingSession.hostSessionId) merged.hostSessionId = incomingSession.hostSessionId
  if (!merged.parentSessionId && incomingSession.parentSessionId) merged.parentSessionId = incomingSession.parentSessionId
  if (!merged.mode && incomingSession.mode) merged.mode = incomingSession.mode
  if (!merged.station && incomingSession.station) merged.station = incomingSession.station
  if (!merged.model && incomingSession.model) merged.model = incomingSession.model
  if (!merged.sessionKey) merged.sessionKey = sessionKey
  t.sessions[sessionKey] = merged
}

function isSafeCancelRef(candidateRef, protectedTokens, { outerKey = null, requireMatchingOuterInner = false } = {}) {
  if (!candidateRef) return false
  const innerKey = typeof candidateRef.sessionKey === "string" && candidateRef.sessionKey.trim() ? candidateRef.sessionKey.trim() : null
  const outer = typeof outerKey === "string" && outerKey.trim() ? outerKey.trim() : null
  if (requireMatchingOuterInner && outer && innerKey && outer !== innerKey) return false
  const tokens = [
    ...extractScopedTokens(outer, candidateRef),
    ...extractScopedTokens(innerKey, candidateRef),
  ]
  if (tokens.length === 0) return false
  return !tokens.some((tok) => protectedTokens.has(tok))
}

function makeConflictStorageKey(baseKey, incomingSession) {
  const parts = []
  if (incomingSession?.sessionKey && incomingSession.sessionKey !== baseKey) {
    parts.push(`key=${incomingSession.sessionKey}`)
  }
  if (incomingSession?.hostSessionId) {
    parts.push(`host=${incomingSession.hostSessionId}`)
  }
  const suffix = parts.join("&") || "mismatch"
  return `${baseKey || "unbound"}#conflict:${suffix}`
}

/**
 * 统一检测 Owner 会话绑定与身份矛盾（异键、内外键矛盾、同键异宿主身份），
 * 并生成可直接落盘探测与取消的独立冲突记录。
 */
function detectOwnerIdentityAnomaly(t, att, expectedSessionKey, incomingKey, incomingSession = null) {
  const existingKey = att.sessionKey ?? null
  const innerKey = typeof incomingSession?.sessionKey === "string" && incomingSession.sessionKey.trim() ? incomingSession.sessionKey.trim() : null
  const hasOuterInnerMismatch = Boolean(incomingKey && innerKey && incomingKey !== innerKey)

  const refKeyForHost = incomingKey ?? existingKey
  const existingSess = refKeyForHost ? t.sessions?.[refKeyForHost] : null
  const existingHostTok = existingSess ? stableHostIdentity(existingSess, refKeyForHost) : null
  const incomingHostTok = incomingSession ? stableHostIdentity(incomingSession, incomingKey ?? innerKey) : null
  const hasSameKeyHostMismatch = Boolean(existingHostTok && incomingHostTok && existingHostTok !== incomingHostTok)

  const expectedMismatch = Boolean(expectedSessionKey && incomingKey && expectedSessionKey !== incomingKey)
  const boundMismatch = Boolean(existingKey && incomingKey && existingKey !== incomingKey)

  if (!hasOuterInnerMismatch && !hasSameKeyHostMismatch && !expectedMismatch && !boundMismatch) {
    return null
  }

  const code = hasOuterInnerMismatch || hasSameKeyHostMismatch ? "SESSION_IDENTITY_MISMATCH" : "SESSION_BIND_CONFLICT"
  const message = hasOuterInnerMismatch
    ? `会话内外键矛盾：外层 ${incomingKey} 与内部 ${innerKey} 不一致`
    : hasSameKeyHostMismatch
      ? `同键异宿主身份冲突：${refKeyForHost} 原宿主 ${existingHostTok} 与回执宿主 ${incomingHostTok} 不一致`
      : `会话绑定冲突：回执 ${incomingKey} 与已确立会话 ${existingKey ?? expectedSessionKey} 不一致，已拒改绑`

  const conflictRecords = []
  const innerSess = innerKey ? t.sessions?.[innerKey] : null
  const innerExistingHost = innerSess ? stableHostIdentity(innerSess, innerKey) : null
  const hasInnerHostDiff = Boolean(
    incomingSession &&
      incomingHostTok &&
      (!innerExistingHost || innerExistingHost !== incomingHostTok),
  )

  if ((expectedMismatch || boundMismatch) && incomingKey) {
    if (hasOuterInnerMismatch) {
      // 三重或内外矛盾时分别隔离记录外键与内键双份独立目标，绝不遗漏外键且不污染常规槽位
      const outerObj = {
        sessionKey: incomingKey,
        hostSessionId: incomingKey,
        ...(incomingSession?.runner ? { runner: incomingSession.runner } : {}),
        conflictForSessionKey: existingKey ?? expectedSessionKey,
      }
      const outerKeyIsolated = t.sessions?.[incomingKey]
        ? makeConflictStorageKey(incomingKey, { hostSessionId: `outer=${incomingKey}` })
        : incomingKey
      conflictRecords.push({
        storageKey: outerKeyIsolated,
        sessionObj: outerObj,
        cancelRef: { sessionKey: incomingKey, hostSessionId: incomingKey, runner: incomingSession?.runner },
        outerKey: incomingKey,
      })

      if (innerKey !== existingKey || hasInnerHostDiff) {
        const innerObj = {
          ...incomingSession,
          sessionKey: innerKey,
          hostSessionId: incomingSession?.hostSessionId ?? innerKey,
          conflictForSessionKey: incomingKey,
        }
        conflictRecords.push({
          storageKey: makeConflictStorageKey(incomingKey, incomingSession),
          sessionObj: innerObj,
          cancelRef: innerObj,
          outerKey: innerKey,
        })
      }
    } else {
      const existingForIncoming = t.sessions?.[incomingKey]
      const existingIncomingHost = existingForIncoming ? stableHostIdentity(existingForIncoming, incomingKey) : null
      const needSynth = Boolean(existingIncomingHost && incomingHostTok && existingIncomingHost !== incomingHostTok)
      const storageKey = needSynth ? makeConflictStorageKey(incomingKey, incomingSession) : incomingKey
      const sessionObj = incomingSession
        ? { ...incomingSession, sessionKey: incomingKey }
        : { sessionKey: incomingKey, hostSessionId: incomingKey }
      conflictRecords.push({ storageKey, sessionObj, cancelRef: sessionObj, outerKey: incomingKey })
    }
  }
  if ((hasOuterInnerMismatch || hasSameKeyHostMismatch) && !expectedMismatch && !boundMismatch) {
    if (hasOuterInnerMismatch && incomingKey) {
      // 未预先绑定但直接返回外键 B + 内键 C：同时保留 B 与 C 两条独立待核查记录
      const outerObj = {
        sessionKey: incomingKey,
        hostSessionId: incomingKey,
        ...(incomingSession?.runner ? { runner: incomingSession.runner } : {}),
        conflictForSessionKey: incomingKey,
      }
      const outerKeyIsolated = t.sessions?.[incomingKey]
        ? makeConflictStorageKey(incomingKey, { hostSessionId: `outer=${incomingKey}` })
        : incomingKey
      conflictRecords.push({
        storageKey: outerKeyIsolated,
        sessionObj: outerObj,
        cancelRef: outerObj,
        outerKey: incomingKey,
      })
    }
    const base = incomingKey ?? existingKey ?? innerKey
    const storageKey = makeConflictStorageKey(base, incomingSession)
    const sessionObj = {
      ...incomingSession,
      sessionKey: innerKey ?? base,
      hostSessionId: incomingSession?.hostSessionId ?? (innerKey ?? base),
      conflictForSessionKey: base,
    }
    conflictRecords.push({ storageKey, sessionObj, cancelRef: sessionObj, outerKey: innerKey ?? incomingKey })
  }

  return { code, message, conflictRecords }
}

/**
 * 锁内统一会话绑定与不可变核验：一旦非空绑定确立，绝不允许被任何后续回执替换；同时支持同会话补全 hostSessionId 后的非作者再核验。
 */
function bindOrVerifySessionInLock(t, att, { sessionKey, session = null, seat = null, unit = null } = {}) {
  if (typeof sessionKey !== "string" || !sessionKey.trim()) {
    throw new StoreError("INVALID_PARAMS", "会话绑定需要非空 sessionKey")
  }
  if (session?.sessionKey && session.sessionKey !== sessionKey) {
    throw new StoreError("SESSION_IDENTITY_MISMATCH", `会话标识矛盾：${sessionKey} vs ${session.sessionKey}`)
  }
  if (att.sessionKey && att.sessionKey !== sessionKey) {
    throw new StoreError(
      "SESSION_BIND_CONFLICT",
      `执行实例 ${att.attemptId} 已绑定会话 ${att.sessionKey}，禁止改绑至 ${sessionKey}`,
    )
  }
  const existingSess = t.sessions?.[sessionKey]
  const existingHostTok = existingSess ? stableHostIdentity(existingSess, sessionKey) : null
  const incomingHostTok = session ? stableHostIdentity(session, sessionKey) : null
  if (existingHostTok && incomingHostTok && existingHostTok !== incomingHostTok) {
    throw new StoreError(
      "SESSION_IDENTITY_MISMATCH",
      `会话 ${sessionKey} 宿主身份冲突：原 ${existingHostTok} vs 新 ${incomingHostTok}`,
    )
  }

  const mergedSession = session
    ? {
        ...(existingSess ?? {}),
        ...session,
        sessionKey,
        ...(att.transportState === "settled" ? { status: "completed" } : {}),
      }
    : existingSess ?? null

  if (att.role !== "owner" && att.reviewId) {
    const rev = t.reviews?.[att.reviewId]
    const authors = dispatchReviewAuthorTokens(t, rev)
    if (extractScopedTokens(sessionKey, mergedSession).some((id) => authors.has(id))) {
      // 命中历史作者时只补身份元数据，不把原作者的会话状态覆写为 running。
      if (existingSess) {
        if (session) mergeSessionMetadataInLock(t, sessionKey, { ...session, status: existingSess.status })
      } else if (mergedSession) {
        t.sessions[sessionKey] = { ...mergedSession, status: "rejected" }
      }
      throw new StoreError(
        "NON_AUTHOR_VIOLATION",
        `非作者硬拦截：会话 ${sessionKey} 匹配目标或上游审查的历史作者身份`,
      )
    }
    const targetSeat = seat ?? (rev?.seats ?? []).find((s) => s.attemptId === att.attemptId)
    if (targetSeat) targetSeat.sessionKey = sessionKey
  }
  att.sessionKey = sessionKey
  if (mergedSession) {
    t.sessions[sessionKey] = mergedSession
  } else if (att.transportState === "settled" && t.sessions?.[sessionKey]) {
    t.sessions[sessionKey].status = "completed"
  }
  if (att.role === "owner") {
    const targetUnit = unit ?? t.units?.[att.unitId]
    if (targetUnit) appendUnique(targetUnit.authorSessionIds, sessionKey)
  }
}

/**
 * 向执行实例登记待核查/冲突会话：已有记录无冲突时增量补全缺失元数据，宿主冲突时按隔离键单独留存，绝不遗漏新宿主。
 */
function recordConflictingSessionInLock(t, att, sessionKey, session = null) {
  if (!sessionKey) return null
  let effectiveKey = sessionKey
  if (session) {
    const existing = t.sessions?.[sessionKey]
    if (!existing) {
      t.sessions[sessionKey] = { ...session, sessionKey: session.sessionKey ?? sessionKey }
    } else {
      const existingHost = stableHostIdentity(existing, sessionKey)
      const incomingHost = stableHostIdentity(session, sessionKey)
      if (existingHost && incomingHost && existingHost !== incomingHost) {
        effectiveKey = makeConflictStorageKey(sessionKey, session)
        t.sessions[effectiveKey] = { ...session, sessionKey: session.sessionKey ?? sessionKey }
      } else {
        mergeSessionMetadataInLock(t, sessionKey, session)
      }
    }
  }
  if (!Array.isArray(att.conflictingSessionKeys)) att.conflictingSessionKeys = []
  appendUnique(att.conflictingSessionKeys, effectiveKey)
  if (!Array.isArray(att.unverifiedConflictingSessions)) att.unverifiedConflictingSessions = []
  appendUnique(att.unverifiedConflictingSessions, effectiveKey)
  att.lateConflictingSessionKey = effectiveKey
  return effectiveKey
}

export const TOOL_DEFINITIONS = Object.freeze([
  {
    name: "tw-board",
    description:
      "只读查询：无参（或传 refresh:true 强刷）返回在线模型目录与合并工位花名册；传 projectRoot 返回活跃任务；传 taskId 返回拓扑分层 Markdown 看板与实时告警；传 reportId 分页读外置报告。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        projectRoot: { type: "string", description: "项目根目录绝对路径（查全局花名册时可省略）" },
        taskId: { type: "string", description: "任务 ID" },
        reportId: { type: "string", description: "外置报告 ID（如 rpt-xxx、attemptId 或 deliveryId）" },
        refresh: { type: "boolean", description: "是否强制刷新在线模型列表与花名册缓存" },
        offset: { type: "integer", minimum: 0, description: "从 0 开始的 UTF-16 字符数（码元）偏移，非行数；有本地读文件工具时可直接读取 reportPath" },
        limit: { type: "integer", minimum: 1, maximum: 48000, description: "每页 UTF-16 字符数（码元），非行数；默认 12000，上限 48000，也可直接读取 reportPath" },
      },
    },
  },
  {
    name: "tw-unit",
    description:
      "包拓扑与结案管理：add / update 支持审查节点；finish 显式结案，cancel 作废，decide 先判断真实阻塞再选动作。首次 add 自动建任务。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectRoot", "taskId", "action"],
      properties: {
        projectRoot: { type: "string" },
        taskId: { type: "string" },
        taskTitle: { type: "string" },
        action: { type: "string", enum: ["add", "update", "finish", "cancel", "decide"] },
        unit: UNIT_SPEC_SCHEMA,
        units: { type: "array", items: UNIT_SPEC_SCHEMA },
        unitId: { type: "string" },
        reason: { type: "string" },
        decision: { type: "object", description: "先核实契约内真实阻塞；仅剩可下沉或契约外项再单包接受风险。边界或方向不明、持续不收敛或继续投入希望不大时暂停止损，保留已交卷交付并等待用户裁决", additionalProperties: false, required: ["reviewId", "choice"], properties: {
          reviewId: { type: "string" }, choice: { type: "string", enum: REVIEW_DECISIONS },
        } },
      },
    },
  },
  {
    name: "tw-dispatch",
    description:
      "调度、非作者审查与租约控制：run（含 inlineUnit 一步直派）和 review 均可派审查节点，写审限单席；review 也可点名目标包。stop 撤权，unlock 核验解锁。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectRoot", "taskId", "action"],
      properties: {
        projectRoot: { type: "string" },
        taskId: { type: "string" },
        action: { type: "string", enum: ["run", "review", "stop", "unlock"] },
        unitId: { type: "string" },
        inlineUnit: UNIT_SPEC_SCHEMA,
        station: { type: "string" },
        modelOverride: {
          description: "默认省略，使用工位预设（含 effort）；确需覆盖时传完整 provider/model@effort 或对象，显式省略 effort 不回填",
          oneOf: [{ type: "object" }, { type: "string" }],
        },
        force: { type: "boolean" },
        reason: { type: "string" },
        followupToSessionId: { type: "string", description: "run 时显式指定要续派的受管会话 sessionKey；不可与 fresh: true 同传" },
        fresh: { type: "boolean", description: "run/review 强制新开干净会话，不续派" },
        targetUnitIds: { type: "array", items: { type: "string" }, description: "点名派审时使用；显式审查节点沿用 dependsOn。final_expert 省略时自动覆盖必审交付，排除审查节点、未交卷的阶段后继、未写文件的调研及已有下游必审交付承接的只读前置 design/spec" },
        mode: { type: "string", enum: ["single", "expert", "final_expert"] },
        stations: { type: "array", items: { type: "string" } },
        models: {
          description: "默认省略，使用工位预设（含 effort）及适用的异构选模；确需覆盖时传完整 provider/model@effort 或对象的数组（也可为 JSON 字符串），显式省略 effort 不回填",
          oneOf: [
            { type: "array", items: { oneOf: [{ type: "string" }, { type: "object" }] } },
            { type: "string" },
          ],
        },
        followup: { type: "boolean", description: "run 返工/review 复审默认尝试续派；true 强制续派，找不到则报错" },
        followupReviewId: { type: "string", description: "复审续派时指定参考的既有 reviewId" },
        seatSessionIds: { type: "array", items: { type: "string" }, description: "复审续派时显式指定的既有审查席位 sessionKey 列表" },
        focus: { type: "string" },
        contextFiles: { type: "array", items: { type: "string" } },
        verificationNote: { type: "string" },
      },
    },
  },
  {
    name: "tw-submit",
    description:
      "全成员统一交卷工具：无论调研、设计、编码还是审查/专家结论，均通过此入口提交；支持互斥 reportPath 与 reportMarkdown。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectRoot", "taskId", "status", "summary"],
      properties: {
        projectRoot: { type: "string" },
        taskId: { type: "string" },
        unitId: { type: "string", description: "仅执行包交卷传 unitId；审查/专家席交卷勿传 unitId，改传 reviewId" },
        reviewId: { type: "string", description: "审查/专家交卷必填 reviewId（与执行包 unitId 二选一）" },
        status: { type: "string", enum: ["completed", "blocked"] },
        summary: { type: "string" },
        changedFiles: { type: "array", items: { type: "string" }, description: "有批准写界的执行或单席审查必须申报，未改文件传 []；只读席不得申报写入" },
        reportPath: { type: "string" },
        reportMarkdown: { type: "string" },
        verdict: { type: "string", enum: REVIEW_VERDICTS, description: '审查/专家 status="completed" 时必填顶层字段："approved" 或 "changes_requested"（仅写在正文无效）；status="blocked" 或执行包勿传' },
        affectedUnitIds: { type: "array", items: { type: "string" } },
        severityCounts: {
          type: "object",
          properties: {
            p0: { type: "integer", minimum: 0 },
            p1: { type: "integer", minimum: 0 },
            p2: { type: "integer", minimum: 0 },
          },
        },
      },
    },
  },
])

function requireAbsoluteProjectRoot(projectRoot) {
  if (typeof projectRoot !== "string" || !projectRoot.trim() || !path.isAbsolute(projectRoot.trim())) {
    throw new StoreError("INVALID_PROJECT_ROOT", `projectRoot 必须是绝对路径：收到 ${String(projectRoot)}`)
  }
  return projectRoot.trim()
}

const SKIPPABLE_CONTEXT_ERRORS = new Set(["ARTIFACT_MISSING", "ARTIFACT_NOT_FILE", "ARTIFACT_PATH_ESCAPE", "ARTIFACT_UNSTABLE"])

async function computeContextDigests(projectRoot, contextFiles = [], { inherited = [], caseInsensitive = false } = {}) {
  if (!Array.isArray(contextFiles)) {
    throw new StoreError("INVALID_PARAMS", "contextFiles 必须是路径字符串数组")
  }
  const files = []
  const digests = Object.create(null)
  const seen = new Set()
  async function add(raw, optional) {
    const norm = typeof raw === "string" && normalizeProjectPath(raw, { allowDirectory: false, allowControl: true })
    if (!norm) {
      if (optional) return
      throw new StoreError("ARTIFACT_PATH_ESCAPE", `contextFiles 包含非法路径：${String(raw)}`)
    }
    const key = caseInsensitive ? norm.toLowerCase() : norm
    if (seen.has(key)) return
    let bytes
    try {
      bytes = await readStableFileBytes(projectRoot, norm, { allowControl: true })
    } catch (error) {
      if (optional && error instanceof StoreError && SKIPPABLE_CONTEXT_ERRORS.has(error.code)) return
      throw error
    }
    seen.add(key)
    files.push(norm)
    digests[norm] = `sha256:${digestBytes(bytes)}`
  }
  for (const raw of contextFiles) await add(raw, false)
  for (const raw of inherited) await add(raw, true)
  return { contextFiles: files, contextDigest: { ...digests }, digestAlgorithm: BYTES_DIGEST_ALGORITHM }
}

async function captureDirtyBaseline(projectRoot, dirtyList) {
  if (!Array.isArray(dirtyList)) return null
  const out = {}
  for (const file of dirtyList) {
    if (typeof file !== "string" || !file || file.startsWith(".team-work/")) continue
    try {
      const bytes = await readStableFileBytes(projectRoot, file, { allowControl: false })
      out[file] = `sha256:${digestBytes(bytes)}`
    } catch (err) {
      if (err?.code === "ARTIFACT_MISSING") out[file] = "deleted"
    }
  }
  return out
}

function nextSequenceId(mapObj, prefix) {
  let max = 0
  for (const key of Object.keys(mapObj ?? {})) {
    const match = new RegExp(`^${prefix}-(\\d+)$`).exec(key)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `${prefix}-${String(max + 1).padStart(3, "0")}`
}

// 只沿审查依赖取传递交付；遇到执行节点就冻结其自身的交付，不扩张审查目标。
function freezeReviewDependencies(task, node) {
  const targets = new Map()
  const upstream = []
  for (const id of normalizeDependsOn(node.dependsOn)) {
    const dep = task.units[id]
    if (!dep) throw new StoreError("UNIT_NOT_FOUND", `审查目标包不存在：${id}`)
    if (dep.status === "cancelled") throw new StoreError("INVALID_STATE", `已作废包不可发起审查：${id}`)
    if (dep.kind === "review") {
      const state = reviewNodeState(task, id)
      if (!state.ready) throw new StoreError("DEPENDENCIES_UNSATISFIED", `审查依赖 ${id} 尚无当前可用结论（${state.stale ? "stale" : state.status}）`)
      upstream.push({ nodeId: id, reviewId: state.review.reviewId })
      for (const target of state.review.targets) targets.set(target.unitId, target)
    } else {
      if (!isDeliveredUnitStatus(dep.status) || !deliveryForUnit(task, id, dep.latestDeliveryId)) {
        throw new StoreError("NO_DELIVERY_TO_REVIEW", `包 ${id} 尚无当前可审交付（必须为 done 或 reviewing）`)
      }
      targets.set(id, { unitId: id, deliveryId: dep.latestDeliveryId })
    }
  }
  return { targets: [...targets.values()].map((target) => ({ ...target })), upstream }
}

function collectAdjudicationReports(task, mode, targets, upstream) {
  if (!isExpertMode(mode)) return []
  const explicit = new Set(upstream.map((ref) => ref.reviewId))
  const rounds = Object.values(task.reviews ?? {}).filter(Boolean).sort(compareReviewNewestFirst)
  const wanted = new Map(targets.map((t) => [t.unitId, t.deliveryId]))
  const reports = []
  const sourceNodes = new Set()
  for (const round of [...rounds.filter((r) => explicit.has(r.reviewId)), ...rounds.filter((r) => !explicit.has(r.reviewId))]) {
    if (reviewBucket(round.mode) !== "regular" || sourceNodes.has(round.nodeId)) continue
    if (!explicit.has(round.reviewId) && !array(round.targets).some((t) => wanted.get(t.unitId) === t.deliveryId)) continue
    const verifiedSeats = reviewReportSourceSeats(task, round)
    if (!verifiedSeats.length) continue
    if (round.nodeId) sourceNodes.add(round.nodeId)
    for (const seat of verifiedSeats) {
      if (typeof seat.seatId !== "string" || !seat.seatId.trim()) continue
      reports.push({ reviewId: round.reviewId, seatId: seat.seatId, attemptId: seat.attemptId,
        unitIds: round.targets.map((t) => t.unitId), reportPath: seat.reportPath ?? null,
        reportDigest: seat.reportDigest ?? null, submittedRevision: seat.submittedRevision ?? null,
        verdict: seat.verdict, summary: seat.summary ?? "" })
    }
  }
  return reports
}

function dispatchReviewAuthorTokens(task, round) {
  const authors = reviewAuthorTokens(task, round)
  for (const key of [...authors]) {
    for (const token of extractScopedTokens(key, task.sessions?.[key])) authors.add(token)
  }
  return authors
}

async function checkAdjudicationReports(projectRoot, reports) {
  return Promise.all(reports.map(async (report) => {
    if (!report.reportPath) return report
    try {
      const bytes = await readStableFileBytes(projectRoot, report.reportPath, { allowControl: true })
      if (`sha256:${digestBytes(bytes)}` === report.reportDigest) return report
    } catch {
      // 文件不可读时仍交给专家原登记的结论和摘要，不把新字节冒充原文。
    }
    return { ...report, reportAvailable: false }
  }))
}

function acceptedFinalRiskItems(task, targets) {
  return targets.filter((target) => hasAcceptedCurrentRisk(task, target, { bucket: "expert" })).map((target) => {
    const { latestReviewId: reviewId } = reviewChain(task, target.unitId, "expert")
    const decision = task.reviews[reviewId].decisions.find((d) =>
      d.unitId === target.unitId && d.bucket === "expert" && d.choice === "accept_risk")
    return { ...target, reviewId, reason: decision.reason }
  })
}

// 只在交付或有效轮次确实替换旧版本时打标；旧轮可结算但不能写回新节点状态。
function markDownstreamStaleInLock(task, sourceId, { deliveryId, previousDeliveryId, sourceReview } = {}) {
  for (const round of Object.values(task.reviews ?? {})) {
    if (!round || round.stale || round.nodeId === sourceId) continue
    const frozenAncestor = array(round.inputs?.ancestorUnitIds).includes(sourceId)
    const changedTarget = deliveryId && array(round.targets).some((t) => t.unitId === sourceId && t.deliveryId !== deliveryId)
    const sourceRefs = [...array(round.inputs?.upstream), ...array(round.inputs?.reportRefs)]
      .filter((ref) => task.reviews?.[ref.reviewId]?.nodeId === sourceId)
    const replacedReview = sourceReview && (sourceRefs.some((ref) => ref.reviewId !== sourceReview.reviewId) ||
      (frozenAncestor && sourceRefs.length === 0))
    if (changedTarget || (previousDeliveryId && frozenAncestor) || replacedReview || isReviewStale(task, round)) round.stale = true
  }
}

function syncReviewNodeInLock(task, review) {
  if (!review) return
  review.resolved = array(review.seats).length > 0 && review.seats.every((seat) => seat.status !== "running")
  const unit = task.units?.[review.nodeId]
  if (!unit || unit.status === "cancelled" || latestNodeReview(task, unit.id) !== review) return
  const state = reviewNodeState(task, unit.id)
  const replaced = unit.status !== "done" && state.ready && Object.values(task.reviews).some((r) =>
    r?.nodeId === unit.id && r !== review && reviewHistoryFacts(task, r).verifiedSeats.length > 0)
  unit.status = state.status
  if (replaced) markDownstreamStaleInLock(task, unit.id, { sourceReview: review })
}

function attemptReview(task, att) {
  return att?.role !== "owner" && att?.reviewId ? task.reviews?.[att.reviewId] : null
}

function failReviewSeatInLock(task, att) {
  const review = attemptReview(task, att)
  const seat = array(review?.seats).find((item) => item.attemptId === att.attemptId)
  if (seat && !att.submittedDigest) seat.status = "failed"
  syncReviewNodeInLock(task, review)
}

function writerLease(task, att) {
  const lease = att?.unitId && task.writeLeases?.[att.unitId]
  return lease?.attemptId === att?.attemptId ? lease : null
}

function retireWriterInLock(task, att, reason) {
  if (writerLease(task, att)?.state === "active") {
    markLeaseRetiredUnsafe(task, att.unitId, reason, { expectedAttemptId: att.attemptId })
  }
}

function reconcileAttemptFingerprint(task, att) {
  const keys = new Set([att.sessionKey, ...array(att.conflictingSessionKeys), ...array(att.unverifiedConflictingSessions)])
  return JSON.stringify([task.writeLeases?.[att.unitId] ?? null, att.submittedDigest ?? null,
    att.conflictingSessionKeys ?? [], att.unverifiedConflictingSessions ?? [], [...keys].map((key) => {
      const session = task.sessions?.[key]
      return [key, session?.runner, session?.hostSessionId, session?.sessionKey, session?.parentSessionId]
    })])
}

function compareAttemptOrder(aId, bId) {
  const ma = /(\d+)$/.exec(String(aId ?? ""))
  const mb = /(\d+)$/.exec(String(bId ?? ""))
  if (ma && mb) {
    const na = Number(ma[1])
    const nb = Number(mb[1])
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb
  }
  return aId < bId ? -1 : aId > bId ? 1 : 0
}

function collectRecentReviewReports(t, targetIds, limit = 5) {
  const targetIdSet = new Set(targetIds)
  const reviews = Object.values(t.reviews ?? {}).sort(compareReviewNewestFirst)
  const reports = []
  const seenPaths = new Set()
  for (const rev of reviews) {
    const revUnitIds = (rev.targets ?? []).map((tg) => tg.unitId)
    if (!revUnitIds.some((uid) => targetIdSet.has(uid))) continue
    if (isReviewStale(t, rev)) continue
    for (const seat of rev.seats ?? []) {
      if (seat.status !== "completed" || seat.invalidatedReason) continue
      const att = seat.attemptId ? t.attempts?.[seat.attemptId] : null
      if (att?.identityInvalidated || att?.launchPending === true) continue
      const rp = typeof seat.reportPath === "string" ? seat.reportPath.trim() : ""
      if (!rp || seenPaths.has(rp)) continue
      seenPaths.add(rp)
      reports.push({
        reviewId: rev.reviewId,
        seatId: seat.seatId,
        verdict: seat.verdict ?? null,
        reportPath: rp,
        unitIds: revUnitIds,
        stale: false,
      })
      if (reports.length >= limit) return reports
    }
  }
  return reports
}

function collectUnitChanges(task, targetIds, anchor) {
  const anchorDeliveries = new Map((anchor.targets ?? []).map(({ unitId, deliveryId }) => [unitId, deliveryId]))
  const deliveries = Object.entries(task.deliveries ?? {})
    .map(([id, delivery]) => ({ seq: parseSeq(id, "del"), delivery }))
    .sort((a, b) => a.seq - b.seq)
  return targetIds.map((unitId) => {
    const unit = task.units[unitId]
    const fromDeliveryId = anchorDeliveries.get(unitId) ?? null
    const toDeliveryId = unit.latestDeliveryId
    const current = task.deliveries?.[toDeliveryId]
    const kind = !anchorDeliveries.has(unitId) ? "new_unit" : fromDeliveryId === toDeliveryId ? "unchanged" : "updated"
    let changedFiles = []
    if (kind === "new_unit") changedFiles = [...(current?.changedFiles ?? [])]
    if (kind === "updated") {
      const fromSeq = parseSeq(fromDeliveryId, "del")
      const toSeq = parseSeq(toDeliveryId, "del")
      changedFiles = [...new Set(deliveries.flatMap(({ seq, delivery }) =>
        delivery.unitId === unitId && seq > fromSeq && seq <= toSeq ? delivery.changedFiles ?? [] : [],
      ))]
    }
    return {
      unitId, kind, fromDeliveryId, toDeliveryId, changedFiles,
      reportPath: current?.reportPath || null,
      summary: unit.latestSummary ?? "",
    }
  })
}

/** 从冻结目标推导临时复验上下文；历史打回只作参考，不参与当前审批。 */
function collectRecheckContext(task, { mode, targetIds }) {
  const bucket = reviewBucket(mode)
  const history = Object.values(task.reviews ?? {}).filter(Boolean).sort(compareReviewNewestFirst)
    .map((review) => ({ review, ...reviewHistoryFacts(task, review) }))
  const byRound = new Map()
  const unanchored = []
  for (const unitId of targetIds) {
    const [anchor] = unresolvedReviewRejections(task, unitId, bucket, { history, endedOnly: false })
      .sort((a, b) => b.maxSubmitted - a.maxSubmitted || compareReviewNewestFirst(a.review, b.review))
    if (!anchor) {
      unanchored.push(unitId)
      continue
    }
    if (!byRound.has(anchor.review)) byRound.set(anchor.review, { ids: [], seats: new Set() })
    const { ids, seats } = byRound.get(anchor.review)
    ids.push(unitId)
    for (const seat of anchor.relevantSeats) seats.add(seat)
  }
  const anchors = [...byRound].sort(([a], [b]) => compareReviewNewestFirst(a, b)).map(([review, { ids, seats }], index) => ({
    anchorReviewId: review.reviewId,
    coveredFocusUnitIds: ids,
    blockingSeats: array(review.seats).filter((seat) => seats.has(seat)).map((s) => ({
      seatId: s.seatId,
      summary: s.summary ?? "",
      reportPath: s.reportPath || null,
      severityCounts: { ...(s.severityCounts ?? { p0: 0, p1: 0, p2: 0 }) },
      affectedUnitIds: affectedIds(review, s),
    })),
    unitChanges: collectUnitChanges(task, targetIds.filter((id) => ids.includes(id) || (index === 0 && unanchored.includes(id))), review),
  }))
  if (!anchors.length) return null
  const { anchorReviewId, blockingSeats, unitChanges } = anchors[0]
  return { anchorReviewId, mode, blockingSeats, unitChanges, ...(anchors.length > 1 ? { anchors } : {}) }
}

function findSessionSecurityIssuesInLock(t, sk) {
  const relatedAttempts = Object.values(t.attempts ?? {})
    .filter((a) => a && a.sessionKey === sk)
    .sort((a, b) => compareAttemptOrder(a.attemptId, b.attemptId))
  const conflictMentioned = Object.values(t.attempts ?? {}).some(
    (a) => a && (a.lateConflictingSessionKey === sk || (a.conflictingSessionKeys ?? []).includes(sk)),
  )
  const hasAttemptRisk = relatedAttempts.some(
    (a) =>
      a.identityInvalidated === true ||
      a.failureCode === "NON_AUTHOR_VIOLATION" ||
      a.failureCode === "SESSION_IDENTITY_MISMATCH" ||
      a.failureCode === "SESSION_BIND_CONFLICT" ||
      a.transportState === "revoked" ||
      a.transportState === "unlocked_abandoned" ||
      (a.conflictingSessionKeys?.length ?? 0) > 0 ||
      (a.unverifiedConflictingSessions?.length ?? 0) > 0,
  )
  const hasInvalidatedSeat = Object.values(t.reviews ?? {}).some((r) =>
    (r.seats ?? []).some((s) => s.sessionKey === sk && Boolean(s.invalidatedReason)),
  )
  return {
    relatedAttempts,
    unsafe: conflictMentioned || hasAttemptRisk || hasInvalidatedSeat || relatedAttempts.length === 0,
  }
}

// 只复用本包最近一次已结算的原写者；最近会话不健康时不回退到更早的写者。
function resolveOwnerFollowupInLock(t, unitId, { station, modelOverride }) {
  if (modelOverride) return null
  const latest = Object.values(t.attempts ?? {})
    .filter((a) => a.role === "owner" && a.unitId === unitId && a.transportState === "settled" && a.sessionKey)
    .sort((a, b) => compareAttemptOrder(a.attemptId, b.attemptId))
    .at(-1)
  if (!latest) return null
  const session = t.sessions?.[latest.sessionKey]
  if (session?.mode !== "managed" || session.status !== "completed" ||
      session.sessionKey !== latest.sessionKey || !stableHostIdentity(session, latest.sessionKey) ||
      (station && (typeof station !== "string" || station.trim() !== session.station))) return null
  const { relatedAttempts, unsafe } = findSessionSecurityIssuesInLock(t, latest.sessionKey)
  if (unsafe || relatedAttempts.some((a) => a.launchPending === true || isInFlightState(a.transportState))) return null
  return session
}

// 自动续派以每轮实际角色为准；会话 station 可能仍保留首次派发工位。
function reviewSeatRole(att, seat, review, session) {
  if (att && ((att.reviewId != null && (att.reviewId !== review?.reviewId || !seat)) ||
      (att.seatId != null && att.seatId !== seat?.seatId) ||
      (seat && (seat.attemptId !== att.attemptId || (att.sessionKey != null && att.sessionKey !== seat.sessionKey))))) return null
  if (att?.role != null) return att.role
  if (seat?.role != null) return seat.role
  if (review?.mode != null) {
    if (isExpertMode(review.mode)) return "expert"
    if (review.mode === "single" || review.mode === "cross") return "reviewer"
    return null
  }
  return session?.station === "reviewer" || session?.station === "expert" ? session.station : null
}

// 普通复审及已有同模式终审沿最新一轮走；跨专家模式时查可续的健康整轮。
function resolveAutoReviewFollowupPlanInLock(t, { mode, defaultSeatCount, targetIds, targetAuthorTokens, expectedRole, stations, nodeId }) {
  const hasStations = stations?.length > 0
  if (hasStations && stations.some((station) => station !== expectedRole)) return null

  const allowsMode = (previousMode) => isExpertMode(mode) ? isExpertMode(previousMode)
    : previousMode === mode || (mode === "single" && previousMode === "cross")
  const reviewsDesc = Object.values(t.reviews ?? {}).sort(compareReviewNewestFirst)
  const candidates = reviewsDesc.filter((review) => {
    if (!allowsMode(review.mode) || review.seats?.length !== defaultSeatCount ||
        (review.expectedSeats != null && review.expectedSeats !== defaultSeatCount)) return false
    if (!targetIds.length) return review.nodeId === nodeId
    if (mode === "final_expert") return review.mode === mode || review.targets?.some((target) => targetIds.includes(target.unitId))
    return targetIds.every((id) => review.targets?.some((target) => target.unitId === id))
  })
  const sameFinal = mode === "final_expert" && candidates.find((review) => review.mode === mode)
  const checks = { allowsMode, reviewsDesc, targetAuthorTokens, expectedRole, stations }
  if (!isExpertMode(mode) || sameFinal) {
    const original = sameFinal || candidates[0]
    return original ? healthyReviewFollowupPlan(t, original, checks) : null
  }
  for (const original of candidates) {
    const plan = healthyReviewFollowupPlan(t, original, checks)
    if (plan) return plan
  }
  return null
}

function healthyReviewFollowupPlan(t, original, { allowsMode, reviewsDesc, targetAuthorTokens, expectedRole, stations }) {
  const seenHosts = new Set()
  const plans = []
  for (const [index, seat] of original.seats.entries()) {
    const sk = seat.sessionKey
    const session = t.sessions?.[sk]
    const hostIdentity = stableHostIdentity(session, sk)
    if (!sk || session?.mode !== "managed" || session.status !== "completed" ||
        session.sessionKey !== sk || !hostIdentity || seenHosts.has(hostIdentity) ||
        (stations?.length > 0 && session.station !== stations[index])) return null
    if (extractScopedTokens(sk, session).some((tok) => targetAuthorTokens.has(tok))) return null

    const originalAttempt = t.attempts?.[seat.attemptId]
    if (seat.status !== "completed" || originalAttempt?.transportState !== "settled" || originalAttempt.sessionKey !== sk ||
        reviewSeatRole(originalAttempt, seat, original, session) !== expectedRole) return null
    const { relatedAttempts, unsafe } = findSessionSecurityIssuesInLock(t, sk)
    if (unsafe || relatedAttempts.some((att) => att.launchPending === true || isInFlightState(att.transportState))) return null

    // 最近一次实际运行可能属于另一目标子集，须独立核验结算、席位和模式。
    const latest = relatedAttempts.findLast((att) => att.transportState !== "rejected")
    if (latest?.transportState !== "settled") return null
    const latestReview = latest.reviewId != null ? t.reviews?.[latest.reviewId] :
      reviewsDesc.find((review) => review.seats?.some((s) => s.attemptId === latest.attemptId))
    const latestSeat = latestReview?.seats?.find((s) => s.attemptId === latest.attemptId)
    if (!allowsMode(latestReview?.mode) || latestSeat?.status !== "completed" ||
        reviewSeatRole(latest, latestSeat, latestReview, session) !== expectedRole) return null

    seenHosts.add(hostIdentity)
    plans.push({ sessionKey: sk, session, prevAttemptId: latest.attemptId, prevSessionStatus: session.status })
  }
  return { resolvedFromReviewId: original.reviewId, plans }
}

function resolveReviewFollowupPlanInLock(
  t,
  { targetIds, excludedSessions, expectedRole, followupReviewId = null, seatSessionIds = null, parsedModels = null, stations = null,
    autoFollowup = false, mode, defaultSeatCount, nodeId, singleSeat = false },
) {
  const targetAuthorTokens = excludedSessions
  if (autoFollowup) {
    return resolveAutoReviewFollowupPlanInLock(t, { mode, defaultSeatCount, targetIds, targetAuthorTokens, expectedRole, stations, nodeId })
  }

  const targetIdSet = new Set(targetIds)
  let resolvedFromReviewId = null
  let followupSessionKeys = []

  if (Array.isArray(seatSessionIds) && seatSessionIds.length > 0) {
    if (followupReviewId) {
      if (!t.reviews?.[followupReviewId]) {
        throw new StoreError("REVIEW_FOLLOWUP_NOT_FOUND", `指定的复审参考记录不存在：${followupReviewId}`)
      }
      resolvedFromReviewId = followupReviewId
    }
    followupSessionKeys = [...seatSessionIds]
  } else if (followupReviewId) {
    const refRev = t.reviews?.[followupReviewId]
    if (!refRev) {
      throw new StoreError("REVIEW_FOLLOWUP_NOT_FOUND", `指定的复审参考记录不存在：${followupReviewId}`)
    }
    const keys = []
    for (const seat of refRev.seats ?? []) {
      const sk = typeof seat.sessionKey === "string" ? seat.sessionKey.trim() : ""
      if (sk && !keys.includes(sk)) keys.push(sk)
    }
    if (keys.length === 0) {
      throw new StoreError("REVIEW_FOLLOWUP_NOT_FOUND", `审查 ${followupReviewId} 未绑定可用于续派的有效会话`)
    }
    resolvedFromReviewId = refRev.reviewId
    followupSessionKeys = keys
  } else {
    const reviewsDesc = Object.values(t.reviews ?? {}).sort(compareReviewNewestFirst)
    for (const rev of reviewsDesc) {
      const overlaps = targetIds.length ? array(rev.targets).some((tg) => targetIdSet.has(tg.unitId)) : rev.nodeId === nodeId
      if (!overlaps) continue
      const keys = []
      for (const seat of rev.seats ?? []) {
        if (seat.status !== "completed" || seat.invalidatedReason) continue
        const sk = typeof seat.sessionKey === "string" ? seat.sessionKey.trim() : ""
        if (!sk || keys.includes(sk)) continue
        const sess = t.sessions?.[sk]
        if (!sess || sess.mode !== "managed") continue
        if (extractScopedTokens(sk, sess).some((tok) => targetAuthorTokens.has(tok))) continue
        const sec = findSessionSecurityIssuesInLock(t, sk)
        if (sec.unsafe) continue
        if (reviewSeatRole(t.attempts?.[seat.attemptId], seat, rev, sess) !== expectedRole) continue
        const latest = sec.relatedAttempts.findLast((att) => att.transportState !== "rejected")
        if (!latest) continue
        const latestReview = latest.reviewId != null ? t.reviews?.[latest.reviewId] :
          reviewsDesc.find((r) => (r.seats ?? []).some((s) => s.attemptId === latest.attemptId))
        const latestSeat = latestReview?.seats?.find((s) => s.attemptId === latest.attemptId)
        if (reviewSeatRole(latest, latestSeat, latestReview, sess) !== expectedRole) continue
        keys.push(sk)
      }
      if (keys.length > 0) {
        resolvedFromReviewId = rev.reviewId
        followupSessionKeys = keys
        break
      }
    }
    if (followupSessionKeys.length === 0) {
      throw new StoreError("REVIEW_FOLLOWUP_NOT_FOUND", "未找到与目标包重叠且包含有效受管审查会话的历史审查记录")
    }
  }

  if (singleSeat && followupSessionKeys.length !== 1) {
    throw new StoreError("INVALID_PARAMS", "带 writeScope 或使用单席参数的审查不能续派多席")
  }
  if (Array.isArray(parsedModels) && parsedModels.length > 0 && parsedModels.length !== followupSessionKeys.length) {
    throw new StoreError(
      "INVALID_PARAMS",
      `复审续派席位数 (${followupSessionKeys.length}) 与 models 数量 (${parsedModels.length}) 不一致`,
    )
  }
  if (Array.isArray(stations) && stations.length > 0 && stations.length !== followupSessionKeys.length) {
    throw new StoreError(
      "INVALID_PARAMS",
      `复审续派席位数 (${followupSessionKeys.length}) 与 stations 数量 (${stations.length}) 不一致`,
    )
  }

  const refSeats = resolvedFromReviewId ? (t.reviews?.[resolvedFromReviewId]?.seats ?? []) : []
  const plans = []
  for (const sk of followupSessionKeys) {
    const sess = t.sessions?.[sk]
    if (!sess) {
      throw new StoreError("REVIEW_FOLLOWUP_NOT_FOUND", `待续派审查会话不存在：${sk}`)
    }
    const candidateTokens = extractScopedTokens(sk, sess)
    if (candidateTokens.some((tok) => targetAuthorTokens.has(tok))) {
      throw new StoreError("AUTHOR_REVIEW_FORBIDDEN", `非作者拦截：会话 ${sk} 匹配目标包历史作者身份，禁止复审续派`)
    }
    if (sess.status === "running") {
      throw new StoreError("SESSION_BUSY", `审查会话 ${sk} 仍在运行中，禁止并发续派`)
    }
    const hasInFlightAttempt = Object.values(t.attempts ?? {}).some(
      (a) => a && a.sessionKey === sk && (a.launchPending === true || isInFlightState(a.transportState)),
    )
    if (hasInFlightAttempt) {
      throw new StoreError("SESSION_BUSY", `审查会话 ${sk} 尚有未结算轮次，禁止并发续派`)
    }
    if (sess.mode !== "managed") {
      throw new StoreError("SESSION_MODE_INVALID", `会话 ${sk} 不是正式受管会话（mode=${sess.mode}），禁止复审续派`)
    }
    const { relatedAttempts, unsafe } = findSessionSecurityIssuesInLock(t, sk)
    if (unsafe) {
      throw new StoreError("REVIEW_FOLLOWUP_UNSAFE", `会话 ${sk} 存在历史安全风险或缺失合法受管审查历史，禁止复审续派`)
    }
    const matchedSeat = refSeats.find((s) => s.sessionKey === sk)
    const prevAttemptId =
      matchedSeat?.attemptId ??
      relatedAttempts.filter((a) => a.transportState !== "rejected").at(-1)?.attemptId ??
      relatedAttempts.at(-1)?.attemptId ??
      sess.attemptId ??
      null
    plans.push({
      sessionKey: sess.sessionKey ?? sk,
      session: sess,
      prevAttemptId,
      prevSessionStatus: sess.status ?? "completed",
    })
  }

  return { resolvedFromReviewId, plans }
}

function restoreFollowupSessionOnCancelInLock(t, att, seat, followupMeta) {
  if (!att?.isFollowup || !followupMeta || att.identityInvalidated || seat?.invalidatedReason) {
    resetRejectedSessionStatusInLock(t, att)
    return
  }
  const sKey = att.sessionKey
  if (!sKey || !t.sessions?.[sKey]) return
  const hasOtherInFlight = Object.values(t.attempts ?? {}).some(
    (other) => other && other.attemptId !== att.attemptId && other.sessionKey === sKey && isInFlightState(other.transportState),
  )
  if (!hasOtherInFlight) {
    t.sessions[sKey].status = followupMeta.prevSessionStatus ?? "completed"
  }
}

function buildBoardTaskSummary(task, fallbackTaskId) {
  const allUnits = Object.values(task.units ?? {})
  const { unitCounts, completed, statusById } = unitProgress(task)
  const activeAttemptCount = Object.values(task.attempts ?? {}).filter(
    (a) => a && (isInFlightState(a.transportState) || a.launchPending === true),
  ).length
  const openReviewCount = Object.values(task.reviews ?? {}).filter(
    (r) => r && !reviewHistoryFacts(task, r).ended,
  ).length
  const units = allUnits.map((u) => ({
    unitId: u.id,
    title: u.title ?? "",
    kind: u.kind ?? "code",
    status: statusById[u.id],
    latestDeliveryId: u.latestDeliveryId ?? null,
  }))
  return {
    taskId: task.taskId ?? fallbackTaskId,
    title: task.title ?? "",
    revision: task.revision ?? 0,
    completed,
    unitCounts,
    units,
    activeAttemptCount,
    openReviewCount,
  }
}

function appendUnique(arr, val) {
  if (!val) return
  if (!arr.includes(val)) arr.push(val)
}

function recordOwnerAuthorModelInLock(t, unit, att, fallbackModel = null) {
  if (!unit) return
  const candidate =
    (fallbackModel && typeof fallbackModel === "object" ? fallbackModel : null) ??
    (att?.sessionKey ? t.sessions?.[att.sessionKey]?.model : null)
  if (candidate && typeof candidate.provider === "string" && candidate.provider.trim() && typeof candidate.model === "string" && candidate.model.trim()) {
    appendUnique(unit.authorModels, `${candidate.provider.trim()}/${candidate.model.trim()}`)
  }
}

function createNoopOrchestrator() {
  return {
    async readRoster() {
      return { stations: {}, catalog: [], distinctModelCount: 0, hasExplicitReviewer: false, hasExplicitExpert: false }
    },
    async inspectSession() {
      return { state: "unknown" }
    },
    async launchOwner() {
      throw new StoreError("ORCHESTRATOR_UNBOUND", "当前上下文未绑定执行调度器 orchestrator")
    },
    async launchReviewSeats() {
      throw new StoreError("ORCHESTRATOR_UNBOUND", "当前上下文未绑定执行调度器 orchestrator")
    },
    async cancelSession() {
      return { state: "unknown" }
    },
  }
}

/**
 * 构建平台无关的 3+1 控制面工具执行器。
 */
/**
 * 持久化作废已证实存在非作者或身份伪造违规的审查席位（哪怕此前已提前交卷，也剥夺其通过与消解告警资格）。
 */
function invalidateReviewAttemptInLock(t, att, { code, message, sessionKey = null, session = null } = {}) {
  if (!att) return
  att.identityInvalidated = true
  att.invalidatedCode = code
  att.invalidatedReason = message
  if (writerLease(t, att)) {
    if (sessionKey) recordConflictingSessionInLock(t, att, sessionKey, session)
    retireWriterInLock(t, att, message)
  } else att.launchPending = false
  att.transportState = "rejected"
  att.failureCode = code
  if (sessionKey && session) {
    const safeSess = t.sessions?.[sessionKey] ? session : { ...session, status: "rejected" }
    mergeSessionMetadataInLock(t, sessionKey, safeSess)
  }
  resetRejectedSessionStatusInLock(t, att)
  const rev = att.reviewId ? t.reviews?.[att.reviewId] : null
  if (rev) {
    const seat = (rev.seats ?? []).find((s) => s.attemptId === att.attemptId)
    if (seat) {
      seat.status = "failed"
      seat.verdict = null
      seat.error = code
      seat.invalidatedReason = message
    }
    syncReviewNodeInLock(t, rev)
  }
}

function resetRejectedSessionStatusInLock(t, att) {
  const sKey = att?.sessionKey
  if (!sKey || t.sessions?.[sKey]?.status !== "running") return
  const hasOtherInFlight = Object.values(t.attempts ?? {}).some(
    (other) => other && other.attemptId !== att.attemptId && other.sessionKey === sKey && isInFlightState(other.transportState),
  )
  if (!hasOtherInFlight) {
    t.sessions[sKey].status = "rejected"
  }
}

/**
 * 锁内安全收口未匹配/失败的审查席位：若已标注 identityInvalidated 一律强制失效；否则保护合法早交席位。
 */
function finalizeUnmatchedReviewSeatInLock(att, seat, t, { confirmedNotStarted = false } = {}) {
  if (!att) return
  att.launchPending = false
  if (writerLease(t, att)) {
    const provenNoStart = confirmedNotStarted && !att.launchBound && !att.submittedDigest && !att.identityInvalidated &&
      !att.observedRunning && !att.hostSettledPendingLaunch && !att.unverifiedConflictingSessions?.length &&
      (!att.sessionKey || att.isFollowup)
    if (provenNoStart) releaseLease(t, att.unitId, { expectedAttemptId: att.attemptId })
    else retireWriterInLock(t, att, "审查启动未得到一致回执，无法核实停写；请核验后 unlock")
    if (!att.submittedDigest && seat) seat.status = "failed"
  }
  if (att.identityInvalidated || seat?.invalidatedReason) {
    att.transportState = "rejected"
    if (seat) {
      seat.status = "failed"
      seat.verdict = null
    }
    if (t) resetRejectedSessionStatusInLock(t, att)
    return
  }
  if (att.submittedDigest) {
    if (att.transportState === "prepared" || att.transportState === "launching") {
      att.transportState = "unknown"
    }
    return
  }
  if (att.transportState === "prepared" || att.transportState === "launching") {
    att.transportState = "rejected"
    if (seat) seat.status = "failed"
    if (t) resetRejectedSessionStatusInLock(t, att)
  }
}

export function createRuntimeTools({ orchestrator = createNoopOrchestrator(), inspectWorkspaceDirty = null } = {}) {
  function applySettledReviewerInLock(t, att) {
    settleBoundAttemptInLock(t, att)
    syncReviewNodeInLock(t, attemptReview(t, att))
    return att.transportState === "settled"
  }

  function applySettledOwnerInLock(t, unit, att, { allowLeaseRelease = true } = {}) {
    return settleBoundAttemptInLock(t, att, { allowLeaseRelease }) && !t.writeLeases?.[unit.id]
  }

  // 已交不等于已停写。统一按真实 attempt 持有者收口，不按角色或当前配置推测。
  function settleBoundAttemptInLock(t, att, { allowLeaseRelease = true } = {}) {
    const sess = att.sessionKey ? t.sessions?.[att.sessionKey] : null
    if (sess && sess.status === "running") sess.status = "completed"
    if (att.launchPending === true) {
      // 启动回执尚未完整收口前，仅登记宿主结算意图，绝不清除 launchPending 或释放写租约
      att.hostSettledPendingLaunch = true
      return false
    }
    att.transportState = "settled"
    att.hostSettledPendingLaunch = false
    const hasUnverifiedConflicts =
      Array.isArray(att.unverifiedConflictingSessions) && att.unverifiedConflictingSessions.length > 0
    if (hasUnverifiedConflicts) {
      retireWriterInLock(t, att, `存在尚未确认停写的冲突会话（${att.unverifiedConflictingSessions.join(", ")}），禁止普通结算释放写租约`)
      return false
    }
    if (allowLeaseRelease && att.unitId && writerLease(t, att)) {
      // 普通结算仅允许释放 active 租约，绝不清除 retired_unsafe
      releaseLease(t, att.unitId, { expectedAttemptId: att.attemptId, allowRetired: false })
    }
    return !writerLease(t, att)
  }

  /**
   * 锁内绑定宿主会话到执行实例（供 Runner onBound 在创建好会话即刻调用）：
   * 若实例已撤权或发生身份冲突，必须先把真实建出的会话留痕落盘及挂危险锁，绝不丢痕后再抛出异常。
   */
  async function bindAttemptSession(
    projectRoot,
    taskId,
    attemptId,
    {
      sessionKey,
      session = null,
      allowedAttemptIds = null,
      expectedRoles = null,
      expectedUnitId = null,
      expectedReviewId = null,
    } = {},
  ) {
    const absRoot = requireAbsoluteProjectRoot(projectRoot)
    assertIdentifier(taskId, "taskId")
    if (typeof sessionKey !== "string" || !sessionKey.trim()) {
      throw new StoreError("INVALID_PARAMS", "bindAttemptSession 需要非空 sessionKey")
    }
    if (allowedAttemptIds && !allowedAttemptIds.has(attemptId)) {
      throw new StoreError(
        expectedReviewId ? "REVIEW_ATTEMPT_FORBIDDEN" : "ATTEMPT_SCOPE_FORBIDDEN",
        `拒绝越权绑定不属于当前调度上下文的实例编号：${attemptId}`,
      )
    }
    const outcome = await mutateTask(absRoot, taskId, async (t) => {
      const att = t.attempts?.[attemptId]
      if (!att) throw new StoreError("UNKNOWN_ATTEMPT", `未知执行实例：${attemptId}`)
      if (expectedRoles && !expectedRoles.includes(att.role)) {
        throw new StoreError(
          expectedReviewId ? "REVIEW_ATTEMPT_FORBIDDEN" : "ATTEMPT_ROLE_MISMATCH",
          `角色越权拦截：实例 ${attemptId} 角色为 ${att.role}，不允许在当前回调中绑定`,
        )
      }
      if (expectedReviewId && att.reviewId !== expectedReviewId) {
        throw new StoreError(
          "REVIEW_ATTEMPT_FORBIDDEN",
          `审查归属拦截：实例 ${attemptId} 属于 ${att.reviewId ?? "非审查"}，而非 ${expectedReviewId}`,
        )
      }
      if (expectedUnitId && att.unitId !== expectedUnitId) {
        throw new StoreError(
          "UNIT_ATTEMPT_MISMATCH",
          `包归属拦截：实例 ${attemptId} 属于 ${att.unitId}，而非 ${expectedUnitId}`,
        )
      }

      const conflictInfo = detectOwnerIdentityAnomaly(t, att, null, sessionKey, session)
      if (["revoked", "rejected", "failed", "unlocked_abandoned"].includes(att.transportState)) {
        if (conflictInfo) {
          for (const rec of conflictInfo.conflictRecords) {
            recordConflictingSessionInLock(t, att, rec.storageKey, rec.sessionObj)
          }
        } else {
          if (!att.sessionKey && !(att.conflictingSessionKeys?.length > 0)) {
            if (session) mergeSessionMetadataInLock(t, sessionKey, session)
            att.sessionKey = sessionKey
            if (att.role === "owner" && t.units?.[att.unitId]) {
              appendUnique(t.units[att.unitId].authorSessionIds, sessionKey)
            }
          } else if (att.sessionKey === sessionKey) {
            if (session) mergeSessionMetadataInLock(t, sessionKey, session)
          } else {
            recordConflictingSessionInLock(
              t,
              att,
              sessionKey,
              session ?? { hostSessionId: sessionKey, sessionKey },
            )
          }
        }
        retireWriterInLock(t, att, `实例已终结（${att.transportState}）后触发 onBound 创建会话 ${sessionKey}`)
        return {
          auditEvent: { type: "attempt-late-bound-recorded", attemptId, sessionKey, state: att.transportState },
          result: {
            rejectedCode: "ATTEMPT_REVOKED",
            rejectedMessage: `执行实例 ${attemptId} 已终止（${att.transportState}），已记录迟到会话 ${sessionKey} 待清理，禁止恢复提交`,
            recordedSession: session ?? { hostSessionId: sessionKey, sessionKey },
          },
        }
      }

      if (conflictInfo) {
        for (const rec of conflictInfo.conflictRecords) {
          recordConflictingSessionInLock(t, att, rec.storageKey, rec.sessionObj)
        }
        if (att.role !== "owner") {
          invalidateReviewAttemptInLock(t, att, {
            code: conflictInfo.code,
            message: conflictInfo.message,
            sessionKey,
            session,
          })
        }
        retireWriterInLock(t, att, `onBound 发生身份异常：${conflictInfo.message}`)
        return {
          auditEvent: { type: "attempt-bind-conflict-recorded", attemptId, code: conflictInfo.code, sessionKey },
          result: {
            rejectedCode: conflictInfo.code,
            rejectedMessage: conflictInfo.message,
            recordedSession: session ?? { hostSessionId: sessionKey, sessionKey },
            conflictRecords: conflictInfo.conflictRecords,
          },
        }
      }

      try {
        bindOrVerifySessionInLock(t, att, { sessionKey, session })
        // 续派预填的是旧会话键；只有本轮 onBound 才构成与「确认未启动」矛盾的证据。
        if (att.launchPending && attemptReview(t, att) && writerLease(t, att)) att.launchBound = true
      } catch (err) {
        if (att.role !== "owner" && (err?.code === "NON_AUTHOR_VIOLATION" || err?.code === "SESSION_IDENTITY_MISMATCH" || err?.code === "SESSION_BIND_CONFLICT")) {
          invalidateReviewAttemptInLock(t, att, {
            code: err.code,
            message: err.message,
            sessionKey,
            session,
          })
          return {
            auditEvent: { type: "review-attempt-invalidated-on-bound", attemptId, code: err.code, sessionKey },
            result: {
              rejectedCode: err.code,
              rejectedMessage: err.message,
              recordedSession: session ?? { hostSessionId: sessionKey, sessionKey },
            },
          }
        }
        throw err
      }
      return {
        auditEvent: { type: "attempt-session-bound", attemptId, sessionKey },
        result: { ok: true, attemptId, sessionKey },
      }
    })

    if (outcome?.rejectedCode) {
      throw new StoreError(outcome.rejectedCode, outcome.rejectedMessage, [
        { attemptId, sessionKey, session: outcome.recordedSession, conflictRecords: outcome.conflictRecords ?? [] },
      ])
    }
    return outcome
  }

  async function handleBoard(args = {}) {
    if (args.reportId && !args.taskId) {
      throw new StoreError("INVALID_PARAMS", "传 reportId 查询外置报告时必须同时传入 taskId")
    }
    if (!args.taskId) {
      const roster = await orchestrator.readRoster({ forceRefresh: Boolean(args.refresh) })
      const rosterAlert = computeRosterCoverageAlert(roster)
      const projectRoot = args.projectRoot ? requireAbsoluteProjectRoot(args.projectRoot) : null
      const tasks = projectRoot ? await listTasks(projectRoot) : []
      const alerts = rosterAlert ? [rosterAlert] : []
      return {
        ok: true,
        roster,
        tasks,
        alerts,
        markdown: renderBoardRosterMarkdown({ roster, tasks, alerts, projectRoot }),
      }
    }
    const projectRoot = requireAbsoluteProjectRoot(args.projectRoot)
    assertIdentifier(args.taskId, "taskId")
    if (args.reportId) {
      const slice = await readReportSlice(projectRoot, args.taskId, args.reportId, {
        offset: args.offset,
        limit: args.limit,
      })
      const { task } = await readTask(projectRoot, args.taskId)
      const taskSummary = buildBoardTaskSummary(task, args.taskId)
      return {
        ok: true,
        report: slice,
        taskSummary,
        markdown: renderReportSliceMarkdown({ report: slice, taskSummary }),
      }
    }

    const roster = await orchestrator.readRoster({ forceRefresh: Boolean(args.refresh) })
    const { task } = await readTask(projectRoot, args.taskId)
    const liveObservations = []
    for (const att of Object.values(task.attempts ?? {})) {
      if (!isInFlightState(att.transportState)) continue
      if (!att.sessionKey) {
        liveObservations.push({
          attemptId: att.attemptId,
          role: att.role,
          unitId: att.unitId,
          reviewId: att.reviewId,
          state: att.transportState === "prepared" || att.transportState === "launching" ? att.transportState : "unknown_no_session",
        })
        continue
      }
      const sess = task.sessions?.[att.sessionKey]
      try {
        const obs = await orchestrator.inspectSession({
          runner: sess?.runner,
          hostSessionId: sess?.hostSessionId,
          sessionKey: att.sessionKey,
          ...(sess?.parentSessionId ? { parentSessionId: sess.parentSessionId } : {}),
        })
        if (obs?.state && obs.state !== "running") {
          liveObservations.push({
            attemptId: att.attemptId,
            role: att.role,
            unitId: att.unitId,
            reviewId: att.reviewId,
            state: obs.state,
          })
        }
      } catch {
        liveObservations.push({
          attemptId: att.attemptId,
          role: att.role,
          unitId: att.unitId,
          reviewId: att.reviewId,
          state: "error",
        })
      }
    }
    const dirtyFiles = inspectWorkspaceDirty ? await inspectWorkspaceDirty(projectRoot).catch(() => null) : null
    const projection = await projectBoard(task, {
      projectRoot,
      liveObservations,
      rosterSummary: roster,
      workspaceDirtyFiles: dirtyFiles,
    })
    return {
      ok: true,
      markdown: renderBoardMarkdown(projection),
      projection,
    }
  }

  async function applyUnitSpecPrecheck(projectRoot, spec) {
    assertValidUnitFields(spec)
    assertIdentifier(spec?.id, "unit.id")
    const writeScope = await assertValidWriteScope(projectRoot, spec.writeScope ?? [])
    const dependsOn = spec.dependsOn === undefined ? [] : normalizeDependsOn(spec.dependsOn)
    const fixesReviewIds =
      spec.fixesReviewIds === undefined
        ? []
        : Array.isArray(spec.fixesReviewIds)
          ? spec.fixesReviewIds.filter((x) => typeof x === "string" && x.trim())
          : (() => {
              throw new StoreError("INVALID_PARAMS", "fixesReviewIds 必须是字符串数组")
            })()
    const ctx = await computeContextDigests(projectRoot, spec.contextFiles ?? [])
    return {
      id: spec.id,
      title: typeof spec.title === "string" ? spec.title.trim() : "",
      kind: typeof spec.kind === "string" && spec.kind.trim() ? spec.kind.trim() : "code",
      focus: typeof spec.focus === "string" ? spec.focus.trim() : "",
      preferredStation: typeof spec.station === "string" && spec.station.trim() ? spec.station.trim() : null,
      writeScope,
      dependsOn,
      fixesReviewIds,
      ...ctx,
    }
  }

  async function handleUnit(args) {
    const projectRoot = requireAbsoluteProjectRoot(args.projectRoot)
    assertIdentifier(args.taskId, "taskId")
    const action = args.action
    const roster = await orchestrator.readRoster().catch(() => null)

    if (action === "add") {
      const rawUnits = Array.isArray(args.units) ? args.units : args.unit ? [args.unit] : []
      if (rawUnits.length === 0) {
        throw new StoreError("INVALID_PARAMS", "tw-unit add 需要提供 unit 或非空 units 数组")
      }
      const preparedList = []
      for (const item of rawUnits) {
        preparedList.push(await applyUnitSpecPrecheck(projectRoot, item))
      }
      const changedIds = preparedList.map((u) => u.id)
      const task = await mutateTask(
        projectRoot,
        args.taskId,
        async (t) => {
          const auditEvents = []
          for (const u of preparedList) {
            if (t.units[u.id]) {
              throw new StoreError("UNIT_EXISTS", `包已存在：${u.id}`)
            }
            t.units[u.id] = makePendingUnit(u)
            auditEvents.push({ type: "unit-added", unitId: u.id, writeScope: u.writeScope, dependsOn: u.dependsOn })
          }
          assertAcyclic(t.units)
          return { auditEvents, result: t }
        },
        { createIfMissing: true, title: args.taskTitle ?? "" },
      )
      const projection = await projectBoard(task, { projectRoot, rosterSummary: roster })
      const affectedSet = new Set(changedIds)
      const affectedRows = projection.rows.filter((r) => affectedSet.has(r.unitId) || r.dependsOn.some((d) => affectedSet.has(d)))
      const emptyFocusNotice = buildEmptyFocusNotice(task, changedIds)
      const baseMarkdown = renderUnitDeltaMarkdown(projection, changedIds)
      return {
        ok: true,
        revision: task.revision,
        changedUnitIds: changedIds,
        markdown: emptyFocusNotice ? `${baseMarkdown}\n\n${emptyFocusNotice.markdownLine}` : baseMarkdown,
        delta: { affectedRows, alerts: projection.alerts },
        ...(emptyFocusNotice ? { warnings: [emptyFocusNotice.warning] } : {}),
      }
    }

    if (action === "update") {
      const rawUnits = Array.isArray(args.units) ? args.units : args.unit ? [args.unit] : []
      if (rawUnits.length === 0) {
        throw new StoreError("INVALID_PARAMS", "tw-unit update 需要提供 unit 或非空 units 数组")
      }
      const preparedUpdates = []
      for (const item of rawUnits) {
        assertValidUnitFields(item)
        assertIdentifier(item?.id, "unit.id")
        const nextScope = item.writeScope !== undefined ? await assertValidWriteScope(projectRoot, item.writeScope) : undefined
        const nextDeps = item.dependsOn !== undefined ? normalizeDependsOn(item.dependsOn) : undefined
        const nextCtx = item.contextFiles !== undefined ? await computeContextDigests(projectRoot, item.contextFiles) : undefined
        const nextStation =
          item.station !== undefined
            ? typeof item.station === "string" && item.station.trim()
              ? item.station.trim()
              : null
            : undefined
        preparedUpdates.push({ raw: item, id: item.id, nextScope, nextDeps, nextCtx, nextStation })
      }
      const changedIds = preparedUpdates.map((u) => u.id)
      const task = await mutateTask(projectRoot, args.taskId, async (t) => {
        const auditEvents = []
        for (const u of preparedUpdates) {
          const existing = t.units[u.id]
          if (!existing) throw new StoreError("UNIT_NOT_FOUND", `包不存在：${u.id}`)
          if (u.raw.kind !== undefined && u.raw.kind !== existing.kind) {
            throw new StoreError("IMMUTABLE_FIELD", `包 ${u.id} 的 kind 不可变，请作废后重建`)
          }
          if (u.nextScope !== undefined) {
            if (existing.status === "running") {
              throw new StoreError("UNIT_RUNNING", `包 ${u.id} 正在运行中，请先 stop 并 unlock 后再修改 writeScope`)
            }
            assertUnitLeaseFree(t, u.id, "修改 writeScope")
            existing.writeScope = u.nextScope
          }
          if (u.nextDeps !== undefined) {
            if (existing.status === "done" || existing.status === "cancelled") {
              throw new StoreError("IMMUTABLE_STATE", `包 ${u.id} 处于 ${existing.status} 态，不可修改 dependsOn`)
            }
            existing.dependsOn = u.nextDeps
          }
          if (typeof u.raw.title === "string") existing.title = u.raw.title.trim()
          if (typeof u.raw.focus === "string") existing.focus = u.raw.focus.trim()
          if (u.nextStation !== undefined) existing.preferredStation = u.nextStation
          if (Array.isArray(u.raw.fixesReviewIds)) {
            existing.fixesReviewIds = u.raw.fixesReviewIds.filter((x) => typeof x === "string" && x.trim())
          }
          if (u.nextCtx) {
            existing.contextFiles = u.nextCtx.contextFiles
            existing.contextDigest = u.nextCtx.contextDigest
          }
          auditEvents.push({ type: "unit-updated", unitId: u.id })
        }
        assertAcyclic(t.units)
        return { auditEvents, result: t }
      })
      const projection = await projectBoard(task, { projectRoot, rosterSummary: roster })
      const affectedSet = new Set(changedIds)
      const affectedRows = projection.rows.filter((r) => affectedSet.has(r.unitId) || r.dependsOn.some((d) => affectedSet.has(d)))
      const emptyFocusNotice = buildEmptyFocusNotice(task, changedIds)
      const baseMarkdown = renderUnitDeltaMarkdown(projection, changedIds)
      return {
        ok: true,
        revision: task.revision,
        changedUnitIds: changedIds,
        markdown: emptyFocusNotice ? `${baseMarkdown}\n\n${emptyFocusNotice.markdownLine}` : baseMarkdown,
        delta: { affectedRows, alerts: projection.alerts },
        ...(emptyFocusNotice ? { warnings: [emptyFocusNotice.warning] } : {}),
      }
    }

    if (action === "decide") {
      const { decision, unitId } = args
      if (!decision || typeof decision !== "object" || Array.isArray(decision) || Object.keys(decision).length !== 2 ||
          !Object.hasOwn(decision, "reviewId") || !Object.hasOwn(decision, "choice") ||
          !REVIEW_DECISIONS.includes(decision.choice) || typeof args.reason !== "string" || !args.reason.trim()) {
        throw new StoreError("INVALID_PARAMS", "decide 需要 decision:{reviewId,choice:accept_risk|pause} 和非空 reason")
      }
      assertIdentifier(decision.reviewId, "decision.reviewId")
      if (unitId !== undefined) assertIdentifier(unitId, "unitId")
      return mutateTask(projectRoot, args.taskId, (t) => reviewDecisionInLock(t, { decision, unitId, reason: args.reason.trim() }))
    }

    const targetId = args.unitId ?? args.unit?.id
    assertIdentifier(targetId, "unitId")

    if (action === "finish") {
      const task = await mutateTask(projectRoot, args.taskId, async (t) => {
        const existing = t.units[targetId]
        if (!existing) throw new StoreError("UNIT_NOT_FOUND", `包不存在：${targetId}`)
        if (existing.kind === "research" && existing.status === "done") return { noChange: true, result: t }
        if (existing.kind === "review" || existing.status !== "reviewing") {
          throw new StoreError("INVALID_STATE", `仅 reviewing 态包可调用 finish 结案，当前状态为 ${existing.status}`)
        }
        existing.status = "done"
        return {
          auditEvent: { type: "unit-finished", unitId: targetId, reason: args.reason ?? "" },
          result: t,
        }
      })
      const projection = await projectBoard(task, { projectRoot, rosterSummary: roster })
      return { ok: true, revision: task.revision, changedUnitIds: [targetId], markdown: renderUnitDeltaMarkdown(projection, [targetId]), status: "done", alerts: projection.alerts }
    }

    if (action === "cancel") {
      const task = await mutateTask(projectRoot, args.taskId, async (t) => {
        const existing = t.units[targetId]
        if (!existing) throw new StoreError("UNIT_NOT_FOUND", `包不存在：${targetId}`)
        if (existing.status === "running") {
          throw new StoreError("UNIT_RUNNING", `包 ${targetId} 正在运行中，请先调用 tw-dispatch stop`)
        }
        if (existing.status === "cancelled") {
          throw new StoreError("ALREADY_CANCELLED", `包 ${targetId} 已处于 cancelled 态`)
        }
        assertUnitLeaseFree(t, targetId, "作废 cancel")
        existing.status = "cancelled"
        return {
          auditEvent: { type: "unit-cancelled", unitId: targetId, reason: args.reason ?? "" },
          result: t,
        }
      })
      const projection = await projectBoard(task, { projectRoot, rosterSummary: roster })
      return { ok: true, revision: task.revision, changedUnitIds: [targetId], markdown: renderUnitDeltaMarkdown(projection, [targetId]), status: "cancelled", alerts: projection.alerts }
    }

    throw new StoreError("INVALID_PARAMS", `未知 tw-unit action：${String(action)}`)
  }

  async function handleDispatch(args, callerContext = {}) {
    const leadContext = callerContext?.leadContext ?? (
      typeof callerContext?.leadConversationId === "string" && callerContext.leadConversationId.trim()
        ? { conversationId: callerContext.leadConversationId.trim() }
        : null
    )
    const projectRoot = requireAbsoluteProjectRoot(args.projectRoot)
    const resolvedRoot = await resolveProjectRoot(projectRoot)
    assertIdentifier(args.taskId, "taskId")
    const action = args.action
    for (const field of ["fresh", "followup"]) {
      if (args[field] !== undefined && typeof args[field] !== "boolean") {
        throw new StoreError("INVALID_PARAMS", `tw-dispatch 的 ${field} 必须是布尔值`)
      }
    }
    if (args.fresh === true && (args.followupToSessionId !== undefined || args.followup === true ||
        args.followupReviewId !== undefined || args.seatSessionIds !== undefined)) {
      throw new StoreError("INVALID_PARAMS", "fresh: true 不可与 followupToSessionId、followup: true、followupReviewId 或 seatSessionIds 同传")
    }

    let preparedInline = null
    let runUnit = null
    if (action === "run") {
      const hasInline = args.inlineUnit !== undefined
      const hasUnitId = args.unitId !== undefined
      if (hasInline === hasUnitId) throw new StoreError("INVALID_PARAMS", "tw-dispatch run 必须传入 unitId 或 inlineUnit 之一（不可同时提供或均缺）")
      if (hasInline) {
        preparedInline = await applyUnitSpecPrecheck(projectRoot, args.inlineUnit)
        runUnit = preparedInline
      } else {
        assertIdentifier(args.unitId, "unitId")
        runUnit = (await readTask(projectRoot, args.taskId)).task.units[args.unitId]
      }
    }

    if (action === "run" && runUnit?.kind !== "review") {
      if (args.focus !== undefined && typeof args.focus !== "string") {
        throw new StoreError("INVALID_PARAMS", "tw-dispatch run 的 focus 必须是字符串")
      }
      const dispatchFocus = typeof args.focus === "string" ? args.focus.trim() : ""
      const modelOverride = normalizeModelOverrideInput(args.modelOverride)

      const targetUnitId = preparedInline ? preparedInline.id : assertIdentifier(args.unitId, "unitId")
      const dirtyBeforeList = inspectWorkspaceDirty ? await inspectWorkspaceDirty(projectRoot).catch(() => null) : null
      const dirtyBeforeDigests = dirtyBeforeList ? await captureDirtyBaseline(projectRoot, dirtyBeforeList) : null

      // 锁外预计算，但锁内须比对 unit.contextFiles 未被并发修改，不一致时用最新列表重算，绝不覆盖更新后的 Unit 配置
      let preSnapContext = null
      let preSnapFilesKey = null
      if (!preparedInline) {
        const { task: curSnap } = await readTask(projectRoot, args.taskId)
        const curUnit = curSnap.units[targetUnitId]
        if (curUnit?.contextFiles?.length > 0) {
          preSnapFilesKey = JSON.stringify(curUnit.contextFiles)
          preSnapContext = await computeContextDigests(projectRoot, curUnit.contextFiles)
        }
      }

      // 第一段：锁内严格占坑（在释放任务锁前同步登记进程活跃启动，避免与并发对账交错）
      let registeredOwnerLaunchKey = null
      let prep
      try {
        prep = await mutateTask(
          projectRoot,
          args.taskId,
          async (t) => {
            if (dirtyBeforeDigests && !t.baselineDirtyDigests) {
              t.baselineDirtyDigests = dirtyBeforeDigests
            }
            if (preparedInline) {
              if (t.units[targetUnitId]) {
                throw new StoreError("UNIT_EXISTS", `inlineUnit 包已存在：${targetUnitId}`)
              }
              t.units[targetUnitId] = makePendingUnit(preparedInline)
              assertAcyclic(t.units)
            }

            const unit = t.units[targetUnitId]
            if (!unit) throw new StoreError("UNIT_NOT_FOUND", `包不存在：${targetUnitId}`)
            if (unit.kind === "review") throw new StoreError("INVALID_STATE", `包 ${targetUnitId} 是审查节点，请重新派发`)
            assertReviewLimits(t, [targetUnitId])
            if (unit.status === "cancelled" || unit.status === "running") {
              throw new StoreError("INVALID_STATE", `包 ${targetUnitId} 当前状态为 ${unit.status}，无法发起 run`)
            }
            assertUnitLeaseFree(t, targetUnitId, "发起 run")
            await assertNoWriteScopeConflict(projectRoot, t, targetUnitId, unit.writeScope)
            const depOutcome = assertDependenciesSatisfied(t.units, targetUnitId, {
              task: t,
              force: Boolean(args.force),
              reason: args.reason ?? "",
            })

            // 若锁外计算期间 unit.contextFiles 没变化才使用预计算；发生变化则以当前锁内最新 unit.contextFiles 现算，且只写进本轮快照不覆写 unit
            let attemptContextDigest = { ...(unit.contextDigest ?? {}) }
            if (unit.contextFiles?.length > 0) {
              if (preSnapContext && preSnapFilesKey === JSON.stringify(unit.contextFiles)) {
                attemptContextDigest = preSnapContext.contextDigest
              } else {
                attemptContextDigest = (await computeContextDigests(projectRoot, unit.contextFiles)).contextDigest
              }
            }

            const isRework = Boolean(unit.latestDeliveryId)
            let existingSession = null
            let autoFollowup = false
            if (args.followupToSessionId) {
              existingSession = t.sessions?.[args.followupToSessionId]
              if (!existingSession) {
                throw new StoreError("SESSION_NOT_FOUND", `续聊会话不存在：${args.followupToSessionId}`)
              }
              if (existingSession.mode !== "managed") {
                throw new StoreError("SESSION_MODE_INVALID", `会话 ${args.followupToSessionId} 不是正式受管会话（mode=${existingSession.mode}）`)
              }
              if (existingSession.status === "running") {
                throw new StoreError("SESSION_BUSY", `原会话 ${args.followupToSessionId} 尚未结束，禁止直接续派混淆新旧轮次`)
              }
              const hasActiveAttempt = Object.values(t.attempts ?? {}).some(
                (a) => a.sessionKey === existingSession.sessionKey && isInFlightState(a.transportState),
              )
              if (hasActiveAttempt) {
                throw new StoreError("SESSION_BUSY", `原会话 ${args.followupToSessionId} 尚有未结算轮次，禁止复用`)
              }
            } else if (args.fresh !== true && (isRework || args.followup === true)) {
              existingSession = resolveOwnerFollowupInLock(t, targetUnitId, { station: args.station, modelOverride })
              if (!existingSession && args.followup === true) {
                throw new StoreError("OWNER_FOLLOWUP_NOT_FOUND", `包 ${targetUnitId} 没有可复用且匹配本轮派单条件的原写者会话`)
              }
              autoFollowup = Boolean(existingSession)
            }

            const prevAttemptId = unit.currentAttemptId ?? null
            const prevSessionAttemptId = existingSession
              ? (existingSession.attemptId ??
                 Object.values(t.attempts ?? {})
                   .filter(
                     (a) =>
                       a.sessionKey === existingSession.sessionKey &&
                       a.attemptId &&
                       a.transportState !== "rejected",
                   )
                   .sort(
                     (a, b) =>
                       Number(String(a.attemptId).split("-")[1] || 0) -
                       Number(String(b.attemptId).split("-")[1] || 0),
                   )
                   .at(-1)?.attemptId ??
                 null)
              : null
            const attemptId = nextSequenceId(t.attempts, "att")
            const station = args.station || (autoFollowup ? existingSession.station : null) ||
              unit.preferredStation || DEFAULT_KIND_TO_STATION[unit.kind] || "builder"
            const hasProofCapability = typeof orchestrator.needsProgressProofForSession === "function"
            const needsProgressProof = Boolean(
              existingSession && (!hasProofCapability || orchestrator.needsProgressProofForSession(existingSession) === true),
            )
            const unitFocus = typeof unit.focus === "string" ? unit.focus.trim() : ""
            const effectiveFocus =
              unitFocus && dispatchFocus && unitFocus !== dispatchFocus
                ? `${unitFocus}\n${dispatchFocus}`
                : (unitFocus || dispatchFocus)

            t.attempts[attemptId] = {
              attemptId,
              unitId: targetUnitId,
              reviewId: null,
              seatId: null,
              sessionKey: existingSession?.sessionKey ?? null,
              role: "owner",
              transportState: "prepared",
              launchPending: true,
              launchPid: process.pid,
              deliveryId: null,
              isRework,
              ...(existingSession ? { isFollowup: true } : {}),
              ...(needsProgressProof
                ? {
                    inspectBaseline: { unknown: true, requireProgress: true },
                    observedRunning: false,
                  }
                : {}),
              inputSnapshot: {
                focus: effectiveFocus,
                dispatchFocus: dispatchFocus || null,
                writeScope: [...unit.writeScope],
                contextFiles: [...unit.contextFiles],
                contextDigest: attemptContextDigest,
                forcedReason: depOutcome.bypassed ? depOutcome.reason : null,
              },
            }
            acquireLease(t, { unitId: targetUnitId, paths: unit.writeScope, attemptId })
            unit.currentAttemptId = attemptId
            registeredOwnerLaunchKey = makeLaunchKey(resolvedRoot, args.taskId, attemptId)
            ACTIVE_LAUNCH_KEYS.add(registeredOwnerLaunchKey)

            return {
              auditEvent: {
                type: "dispatch-prepared",
                unitId: targetUnitId,
                attemptId,
                station,
                forced: depOutcome.bypassed,
                ...(depOutcome.bypassed ? { forceReason: depOutcome.reason } : {}),
              },
              result: {
                attemptId,
                prevAttemptId,
                prevSessionAttemptId,
                station,
                isRework,
                autoFollowup,
                unitSnapshot: structuredClone(unit),
                existingSession: existingSession ? structuredClone(existingSession) : null,
                prevSessionStatus: existingSession?.status ?? null,
              },
            }
          },
          { createIfMissing: Boolean(preparedInline), title: args.inlineUnit?.title ?? "" },
        )
      } catch (err) {
        if (registeredOwnerLaunchKey) ACTIVE_LAUNCH_KEYS.delete(registeredOwnerLaunchKey)
        throw err
      }

      // 第二段与第三段均处于 ACTIVE_LAUNCH_KEYS 生命周期保护内，防止回执尚未落盘时被对账误认冷遗留
      const allowedOwnerAttempts = new Set([prep.attemptId])
      const lateCancelMap = new Map()
      let onBoundConflictErr = null
      let finalOut
      let bindConflictCode = null
      let bindConflictError = null
      const verifiedConflictKeysToClear = []
      const cancelResults = []

      try {
        let launchReceipt
        try {
          launchReceipt = await orchestrator.launchOwner({
            projectRoot,
            taskId: args.taskId,
            unit: prep.unitSnapshot,
            attemptId: prep.attemptId,
            station: prep.station,
            modelOverride,
            ...(dispatchFocus ? { dispatchFocus } : {}),
            followupSession: prep.existingSession,
            ...(prep.prevSessionAttemptId ? { prevAttemptId: prep.prevSessionAttemptId } : {}),
            ...(leadContext ? { leadContext } : {}),
            onBound: async ({ sessionKey, session } = {}) => {
              const obOuter = typeof sessionKey === "string" && sessionKey.trim() ? sessionKey.trim() : null
              const obInner = typeof session?.sessionKey === "string" && session.sessionKey.trim() ? session.sessionKey.trim() : null
              const obKey = obOuter ?? obInner
              try {
                await bindAttemptSession(projectRoot, args.taskId, prep.attemptId, {
                  sessionKey: obKey,
                  session,
                  allowedAttemptIds: allowedOwnerAttempts,
                  expectedRoles: ["owner"],
                  expectedUnitId: targetUnitId,
                })
              } catch (err) {
                if (
                  err?.code === "ATTEMPT_REVOKED" ||
                  err?.code === "SESSION_BIND_CONFLICT" ||
                  err?.code === "SESSION_IDENTITY_MISMATCH"
                ) {
                  const conflictRecs = err?.details?.[0]?.conflictRecords
                  if (Array.isArray(conflictRecs) && conflictRecs.length > 0) {
                    for (const rec of conflictRecs) {
                      lateCancelMap.set(rec.storageKey, { ref: rec.cancelRef, outerKey: rec.outerKey })
                    }
                  } else if (obKey) {
                    const cRef = session ?? { hostSessionId: obKey, sessionKey: obKey }
                    lateCancelMap.set(obKey, { ref: cRef, outerKey: obKey })
                  }
                  if (err.code === "SESSION_BIND_CONFLICT" || err.code === "SESSION_IDENTITY_MISMATCH") {
                    onBoundConflictErr = err
                  }
                }
                throw err
              }
            },
          })
        } catch (error) {
          launchReceipt = error?.confirmedNotStarted === true
            ? { outcome: "rejected", error: error.message }
            : {
                outcome: "unknown",
                ...(error?.sessionKey ? { sessionKey: error.sessionKey } : {}),
                ...(error?.session ? { session: error.session } : {}),
                ...(error?.inspectBaseline ? { inspectBaseline: error.inspectBaseline } : {}),
                error: error.message,
              }
        }

        // 第三段：锁内重读回填；严禁覆盖已确认会话身份、已交卷（submittedDigest）或已结算/已撤权轮次；冲突先落盘再报异常
        finalOut = await mutateTask(projectRoot, args.taskId, async (t) => {
          const unit = t.units[targetUnitId]
          const att = t.attempts[prep.attemptId]
          att.launchPending = false
          if (launchReceipt?.inspectBaseline && typeof launchReceipt.inspectBaseline === "object") {
            att.inspectBaseline = launchReceipt.inspectBaseline
          }

          const protectedTokens = collectProtectedTokens(t, { excludeAttemptIds: [prep.attemptId] })
          // 对 onBound 期间暂存进 lateCancelMap 的引用先按他者保护集过滤一遍，防误杀他人在跑实例
          for (const [k, entry] of lateCancelMap.entries()) {
            if (!isSafeCancelRef(entry.ref, protectedTokens, { outerKey: entry.outerKey })) {
              lateCancelMap.delete(k)
            }
          }

          const alreadySubmitted = Boolean(att.submittedDigest)
          const notWaitingLaunch = att.transportState !== "prepared" && att.transportState !== "launching"
          const incomingOuterKey =
            typeof launchReceipt?.sessionKey === "string" && launchReceipt.sessionKey.trim()
              ? launchReceipt.sessionKey.trim()
              : null
          const incomingInnerKey =
            typeof launchReceipt?.session?.sessionKey === "string" && launchReceipt.session.sessionKey.trim()
              ? launchReceipt.session.sessionKey.trim()
              : null
          const effectiveIncomingKey = incomingOuterKey ?? incomingInnerKey
          const expectedFollowupKey = prep.existingSession?.sessionKey ?? null
          const anomaly = detectOwnerIdentityAnomaly(t, att, expectedFollowupKey, effectiveIncomingKey, launchReceipt?.session)
          const hasIdentityConflict = Boolean(onBoundConflictErr) || Boolean(anomaly)

          if (onBoundConflictErr && !bindConflictError) {
            bindConflictCode = onBoundConflictErr.code
            bindConflictError = onBoundConflictErr.message
          }

          const recordAnomalyAndQueueCancel = (anomalyObj, queueAcceptedOrUnknown = true, throwError = true) => {
            if (!anomalyObj) return
            if (throwError) {
              if (!bindConflictCode) bindConflictCode = anomalyObj.code
              if (!bindConflictError) bindConflictError = anomalyObj.message
            }
            for (const rec of anomalyObj.conflictRecords) {
              const storedKey = recordConflictingSessionInLock(t, att, rec.storageKey, rec.sessionObj) ?? rec.storageKey
              if (
                queueAcceptedOrUnknown &&
                isSafeCancelRef(rec.cancelRef, protectedTokens, { outerKey: rec.outerKey })
              ) {
                lateCancelMap.set(storedKey, { ref: rec.cancelRef, outerKey: rec.outerKey })
              }
            }
          }

          // 若已撤权或失败终结却迟到启动（含 onBound 留痕以及 accepted/unknown 回执带来的任何会话/异宿主）
          if (notWaitingLaunch) {
            const isRevokedOrDead = ["revoked", "failed", "rejected", "unlocked_abandoned"].includes(att.transportState)
            if (isRevokedOrDead && (effectiveIncomingKey || anomaly || lateCancelMap.size > 0)) {
              if (anomaly) {
                recordAnomalyAndQueueCancel(
                  anomaly,
                  launchReceipt.outcome === "accepted" || launchReceipt.outcome === "unknown",
                  Boolean(onBoundConflictErr),
                )
              } else if (effectiveIncomingKey) {
                const candidateRef = launchReceipt.session ?? { hostSessionId: effectiveIncomingKey, sessionKey: effectiveIncomingKey }
                if (
                  (launchReceipt.outcome === "accepted" || launchReceipt.outcome === "unknown") &&
                  isSafeCancelRef(candidateRef, protectedTokens, { outerKey: effectiveIncomingKey })
                ) {
                  lateCancelMap.set(effectiveIncomingKey, { ref: candidateRef, outerKey: effectiveIncomingKey })
                }
                if (!att.sessionKey && !hasIdentityConflict && !(att.conflictingSessionKeys?.length > 0)) {
                  if (launchReceipt.session) {
                    mergeSessionMetadataInLock(t, effectiveIncomingKey, launchReceipt.session)
                  }
                  att.sessionKey = effectiveIncomingKey
                  appendUnique(unit.authorSessionIds, effectiveIncomingKey)
                } else if (att.sessionKey === effectiveIncomingKey) {
                  if (launchReceipt.session) {
                    mergeSessionMetadataInLock(t, effectiveIncomingKey, launchReceipt.session)
                  }
                } else {
                  recordConflictingSessionInLock(
                    t,
                    att,
                    effectiveIncomingKey,
                    launchReceipt.session ?? { hostSessionId: effectiveIncomingKey, sessionKey: effectiveIncomingKey },
                  )
                }
              }
              if (
                unit.writeScope.length > 0 &&
                ((att.conflictingSessionKeys?.length ?? 0) > 0 || launchReceipt.outcome === "unknown" || !att.sessionKey)
              ) {
                markLeaseRetiredUnsafe(t, targetUnitId, "已终结轮次存在迟到启动、身份矛盾或未知会话，保留保护待 unlock", {
                  expectedAttemptId: prep.attemptId,
                })
              }
            } else if (hasIdentityConflict) {
              recordAnomalyAndQueueCancel(anomaly, launchReceipt.outcome === "accepted" || launchReceipt.outcome === "unknown")
              if (!anomaly) {
                if (
                  launchReceipt.outcome !== "rejected" &&
                  effectiveIncomingKey &&
                  (!att.sessionKey || att.sessionKey === effectiveIncomingKey)
                ) {
                  bindOrVerifySessionInLock(t, att, { sessionKey: effectiveIncomingKey, session: launchReceipt.session, unit })
                } else if (
                  att.sessionKey &&
                  launchReceipt.session &&
                  (!effectiveIncomingKey || effectiveIncomingKey === att.sessionKey)
                ) {
                  mergeSessionMetadataInLock(t, att.sessionKey, launchReceipt.session)
                }
              }
              if (unit.writeScope.length > 0) {
                markLeaseRetiredUnsafe(
                  t,
                  targetUnitId,
                  `启动发生身份冲突（${bindConflictError}），禁止普通结算释锁`,
                  { expectedAttemptId: prep.attemptId },
                )
              }
            } else {
              // 如属窗口内提前交卷/已结算，仅补齐真实会话（且若是 settled 则同步标 session completed）与返工/作者记录，绝不改 unit.status
              if (effectiveIncomingKey) {
                bindOrVerifySessionInLock(t, att, { sessionKey: effectiveIncomingKey, session: launchReceipt.session, unit })
              } else if (att.transportState === "settled" && att.sessionKey && t.sessions?.[att.sessionKey]) {
                t.sessions[att.sessionKey].status = "completed"
              }
              if (launchReceipt.model) {
                appendUnique(unit.authorModels, `${launchReceipt.model.provider}/${launchReceipt.model.model}`)
              }
              if (launchReceipt.outcome === "accepted" && prep.isRework && !att.reworkCounted) {
                unit.reworkCount = (unit.reworkCount ?? 0) + 1
                att.reworkCounted = true
              }
            }
            return {
              auditEvent: {
                type: "dispatch-late-receipt-merged",
                unitId: targetUnitId,
                attemptId: prep.attemptId,
                currentState: att.transportState,
                lateCancelAttempted: lateCancelMap.size > 0,
                identityConflict: Boolean(bindConflictError),
              },
              result: {
                ok: launchReceipt.outcome === "accepted" && lateCancelMap.size === 0 && !bindConflictError,
                outcome: launchReceipt.outcome,
                unitId: targetUnitId,
                attemptId: prep.attemptId,
                sessionKey: att.sessionKey,
                mergedWithoutDowngrade: true,
                lateCancelAttempted: lateCancelMap.size > 0,
              },
            }
          }

          if (launchReceipt.outcome === "rejected" && !hasIdentityConflict && !alreadySubmitted) {
            att.transportState = "rejected"
            att.error = launchReceipt.error ?? "launch rejected"
            if (att.sessionKey && t.sessions?.[att.sessionKey]) {
              if (prep.existingSession) {
                t.sessions[att.sessionKey].status = prep.prevSessionStatus ?? "completed"
              } else if (t.sessions[att.sessionKey].status === "running") {
                t.sessions[att.sessionKey].status = "rejected"
              }
            }
            releaseLease(t, targetUnitId, { expectedAttemptId: prep.attemptId, allowRetired: false })
            if (unit.currentAttemptId === prep.attemptId) {
              unit.currentAttemptId = prep.prevAttemptId
            }
            return {
              auditEvent: { type: "dispatch-rejected", unitId: targetUnitId, attemptId: prep.attemptId, error: att.error },
              result: { ok: false, outcome: "rejected", unitId: targetUnitId, attemptId: prep.attemptId, error: att.error },
            }
          }

          const missingAcceptedKey = launchReceipt.outcome === "accepted" && !incomingOuterKey
          const contradictoryRejectedAfterSubmit = launchReceipt.outcome === "rejected" && alreadySubmitted

          if (
            launchReceipt.outcome === "unknown" ||
            missingAcceptedKey ||
            hasIdentityConflict ||
            contradictoryRejectedAfterSubmit
          ) {
            if (hasIdentityConflict) {
              recordAnomalyAndQueueCancel(anomaly, launchReceipt.outcome === "accepted" || launchReceipt.outcome === "unknown")
              if (unit.writeScope.length > 0) {
                markLeaseRetiredUnsafe(t, targetUnitId, `启动发生身份冲突（${bindConflictError}），存在待核查多写者`, {
                  expectedAttemptId: prep.attemptId,
                })
              }
            }
            const conflictMsg = hasIdentityConflict
              ? bindConflictError
              : contradictoryRejectedAfterSubmit
                ? `实例已生成有效交卷但启动回执矛盾返回 rejected（${launchReceipt.error ?? "rejected"}），保留交付与写租约待对账`
                : missingAcceptedKey
                  ? "launch accepted 但缺失 sessionKey"
                  : (launchReceipt.error ?? "launch outcome unknown")
            att.error = conflictMsg
            if (!alreadySubmitted) {
              att.transportState = "unknown"
            } else if (contradictoryRejectedAfterSubmit && att.transportState === "prepared") {
              att.transportState = "unknown"
            }
            if (
              !anomaly &&
              !contradictoryRejectedAfterSubmit &&
              launchReceipt.outcome !== "rejected" &&
              effectiveIncomingKey &&
              (!att.sessionKey || att.sessionKey === effectiveIncomingKey)
            ) {
              // 历史绑定冲突不阻断对原已确立会话（或仅提供内层 sessionKey）宿主元数据的核验补齐
              bindOrVerifySessionInLock(t, att, { sessionKey: effectiveIncomingKey, session: launchReceipt.session, unit })
              if (launchReceipt.model) {
                mergeSessionMetadataInLock(t, effectiveIncomingKey, { model: launchReceipt.model })
              }
            } else if (
              !anomaly &&
              !contradictoryRejectedAfterSubmit &&
              att.sessionKey &&
              (launchReceipt.session || launchReceipt.model) &&
              (!effectiveIncomingKey || effectiveIncomingKey === att.sessionKey)
            ) {
              if (launchReceipt.session) {
                mergeSessionMetadataInLock(t, att.sessionKey, launchReceipt.session)
              }
              if (launchReceipt.model) {
                mergeSessionMetadataInLock(t, att.sessionKey, { model: launchReceipt.model })
              }
            } else if (!hasIdentityConflict && unit.writeScope.length > 0 && !alreadySubmitted && !att.sessionKey) {
              markLeaseRetiredUnsafe(t, targetUnitId, "启动未知且未返回合法会话 ID", { expectedAttemptId: prep.attemptId })
              unit.status = "blocked"
            }
            if (!anomaly && !contradictoryRejectedAfterSubmit && alreadySubmitted) {
              recordOwnerAuthorModelInLock(t, unit, att, launchReceipt.model)
            }
            return {
              auditEvent: {
                type: "dispatch-unknown",
                unitId: targetUnitId,
                attemptId: prep.attemptId,
                hasSession: Boolean(att.sessionKey),
                identityAnomalyCode: bindConflictCode,
                contradictoryRejectedAfterSubmit,
              },
              result: {
                ok: false,
                outcome: "unknown",
                unitId: targetUnitId,
                attemptId: prep.attemptId,
                sessionKey: att.sessionKey,
                guidance: att.sessionKey
                  ? "已保留原绑定会话与写租约，可通过 tw-board 查看状态，并在确认停写后通过 tw-dispatch(stop/unlock) 恢复"
                  : "未获取合法会话 ID，请至宿主界面核查确认未运行或停写后再调 unlock",
              },
            }
          }

          // accepted（无任何身份冲突）
          bindOrVerifySessionInLock(t, att, { sessionKey: effectiveIncomingKey, session: launchReceipt.session, unit })
          recordOwnerAuthorModelInLock(t, unit, att, launchReceipt.model)
          if (prep.isRework && !att.reworkCounted) {
            unit.reworkCount = (unit.reworkCount ?? 0) + 1
            att.reworkCounted = true
          }
          // 关键：即使在 prepared 期间成员通过 onBound 提前交了卷，也绝不能覆盖已经流转的业务状态
          if (!alreadySubmitted) {
            att.transportState = "running"
            unit.status = "running"
          } else if (att.hostSettledPendingLaunch === true) {
            applySettledOwnerInLock(t, unit, att, { allowLeaseRelease: true })
          }

          return {
            auditEvent: { type: "dispatch-running", unitId: targetUnitId, attemptId: prep.attemptId, sessionKey: att.sessionKey },
            result: {
              ok: true,
              outcome: "accepted",
              unitId: targetUnitId,
              attemptId: prep.attemptId,
              sessionKey: att.sessionKey,
              model: launchReceipt.model ?? null,
              ...(alreadySubmitted ? { mergedWithoutDowngrade: true } : {}),
            },
          }
        })
      } finally {
        if (registeredOwnerLaunchKey) ACTIVE_LAUNCH_KEYS.delete(registeredOwnerLaunchKey)
      }

      await orchestrator.notifyLaunchFinalized?.(projectRoot, args.taskId, prep.attemptId)

      for (const [sKey, entry] of lateCancelMap.entries()) {
        const rec = await orchestrator
          .cancelSession(entry.ref)
          .catch((error) => ({ state: "unknown", hostStopRequired: true, error: error.message }))
        cancelResults.push({ sessionKey: sKey, receipt: rec })
        if (rec?.state === "stopped" && !rec?.hostStopRequired) {
          verifiedConflictKeysToClear.push(sKey)
        }
      }

      if (verifiedConflictKeysToClear.length > 0) {
        await mutateTask(projectRoot, args.taskId, async (t) => {
          const att = t.attempts?.[prep.attemptId]
          if (!att || !Array.isArray(att.unverifiedConflictingSessions)) {
            return { noChange: true, result: null }
          }
          att.unverifiedConflictingSessions = att.unverifiedConflictingSessions.filter(
            (k) => !verifiedConflictKeysToClear.includes(k),
          )
          return {
            auditEvent: { type: "conflicting-sessions-verified-stopped", attemptId: prep.attemptId, keys: verifiedConflictKeysToClear },
            result: null,
          }
        }).catch(() => {})
      }

      if (bindConflictError) {
        throw new StoreError(bindConflictCode || "SESSION_BIND_CONFLICT", bindConflictError, [
          {
            unitId: targetUnitId,
            attemptId: prep.attemptId,
            sessionKey: finalOut.sessionKey,
            ...(cancelResults.length > 0 ? { cancelResults } : {}),
          },
        ])
      }
      if (finalOut.lateCancelAttempted) {
        const allStopped =
          cancelResults.length > 0 && cancelResults.every((c) => c.receipt?.state === "stopped" && !c.receipt?.hostStopRequired)
        const anyRequested = cancelResults.some((c) => c.receipt?.state === "requested")
        const anyHostStopRequired = cancelResults.some((c) => Boolean(c.receipt?.hostStopRequired))
        delete finalOut.lateCancelAttempted
        finalOut.lateLaunchCancelled = allStopped
        if (anyRequested && !allStopped) finalOut.lateCancelRequested = true
        finalOut.lateCancelReceipt = cancelResults.length === 1 ? cancelResults[0].receipt : cancelResults
        if (!allStopped) {
          finalOut.hostStopRequired = anyHostStopRequired
          finalOut.warning = anyRequested
            ? "已对迟到启动发起取消请求，但尚未收到停写确认；已保留会话记录，unlock 前仍须核验停写"
            : "已撤权轮次迟到启动成功但宿主未确认停写，请核查宿主或手动停止该会话后再调 unlock"
        }
      }
      return prep.autoFollowup ? { ...finalOut, autoFollowup: true } : finalOut
    }

    if (action === "review" || runUnit?.kind === "review") {
      const explicitNodeId = preparedInline?.id ?? args.unitId
      if (action === "review" && args.inlineUnit !== undefined) {
        throw new StoreError("INVALID_PARAMS", "请通过 run(inlineUnit) 一步创建并派发审查节点")
      }
      if (explicitNodeId !== undefined) {
        assertIdentifier(explicitNodeId, "unitId")
        if (args.targetUnitIds !== undefined) throw new StoreError("INVALID_PARAMS", "显式审查节点使用 dependsOn，不可同时传 targetUnitIds")
      }
      let singleSeatAlias = false
      for (const [single, multiple] of [["station", "stations"], ["modelOverride", "models"], ["followupToSessionId", "seatSessionIds"]]) {
        if (args[single] === undefined) continue
        singleSeatAlias = true
        if (args[multiple] !== undefined || (single === "followupToSessionId" && args.followupReviewId !== undefined)) {
          throw new StoreError("INVALID_PARAMS", `${single} 与多席或整轮续派参数不能同传`)
        }
        args = { ...args, [multiple]: [args[single]] }
      }
      const requestedMode = args.mode === "cross" ? "single" : args.mode
      if (requestedMode !== undefined && requestedMode !== "single" && !isExpertMode(requestedMode)) {
        throw new StoreError("INVALID_PARAMS", "tw-dispatch review 的 mode 须为 single、expert 或 final_expert")
      }
      const requestedTargets = args.targetUnitIds === undefined ? [] : args.targetUnitIds
      if (!Array.isArray(requestedTargets) || (explicitNodeId === undefined && requestedMode !== "final_expert" && requestedTargets.length === 0)) {
        throw new StoreError("INVALID_PARAMS", "targetUnitIds 须为数组；仅 final_expert 可省略或传空数组")
      }
      if (args.focus !== undefined && typeof args.focus !== "string") {
        throw new StoreError("INVALID_PARAMS", "tw-dispatch review 的 focus 必须是字符串")
      }
      if (args.contextFiles !== undefined && !Array.isArray(args.contextFiles)) {
        throw new StoreError("INVALID_PARAMS", "contextFiles 必须是路径字符串数组")
      }
      if (args.followupReviewId !== undefined && (typeof args.followupReviewId !== "string" || !args.followupReviewId.trim())) {
        throw new StoreError("INVALID_PARAMS", "tw-dispatch review 的 followupReviewId 必须是非空字符串")
      }
      let trimmedSeatSessionIds = null
      if (args.seatSessionIds !== undefined) {
        if (!Array.isArray(args.seatSessionIds) || args.seatSessionIds.some((s) => typeof s !== "string" || !s.trim())) {
          throw new StoreError("INVALID_PARAMS", "tw-dispatch review 的 seatSessionIds 必须是非空字符串数组")
        }
        trimmedSeatSessionIds = args.seatSessionIds.map((s) => s.trim())
        if (new Set(trimmedSeatSessionIds).size !== trimmedSeatSessionIds.length) {
          throw new StoreError("INVALID_PARAMS", "seatSessionIds 不能包含重复的会话 ID")
        }
      }
      if (
        args.stations !== undefined &&
        args.stations !== null &&
        (!Array.isArray(args.stations) || args.stations.some((s) => typeof s !== "string" || !s.trim()))
      ) {
        throw new StoreError("INVALID_PARAMS", "tw-dispatch review 的 stations 必须是非空字符串数组")
      }

      const requestedIds = [...new Set(requestedTargets)]
      requestedIds.forEach((id) => assertIdentifier(id, "targetUnitIds"))
      const parsedModels = normalizeReviewModelsInput(args.models)
      const trimmedFollowupReviewId = typeof args.followupReviewId === "string" ? args.followupReviewId.trim() : null
      const wantsExplicitFollowup =
        args.followup === true ||
        Boolean(trimmedFollowupReviewId) ||
        (Array.isArray(trimmedSeatSessionIds) && trimmedSeatSessionIds.length > 0)
      const wantsAutoFollowup = !wantsExplicitFollowup && args.fresh !== true && !(parsedModels?.length > 0)

      const defaultSeatCount = Array.isArray(parsedModels) && parsedModels.length > 0
        ? parsedModels.length
        : Array.isArray(args.stations) && args.stations.length > 0
          ? args.stations.length
          : 1
      const dirtyBeforeList = explicitNodeId && inspectWorkspaceDirty ? await inspectWorkspaceDirty(projectRoot).catch(() => null) : null
      const dirtyBeforeDigests = dirtyBeforeList ? await captureDirtyBaseline(projectRoot, dirtyBeforeList) : null

      // 第一段：锁内占用 reviewId、记录单调 createdRevision 并预先分配每席专属 attemptId（同步加入活跃保护）
      let registeredReviewLaunchKeys = []
      let prep
      try {
        prep = await mutateTask(projectRoot, args.taskId, async (t) => {
          if (preparedInline) {
            if (t.units[explicitNodeId]) throw new StoreError("UNIT_EXISTS", `inlineUnit 包已存在：${explicitNodeId}`)
            t.units[explicitNodeId] = makePendingUnit(preparedInline)
          }
          let node = t.units[explicitNodeId]
          if (explicitNodeId !== undefined) {
            if (!node) throw new StoreError("UNIT_NOT_FOUND", `包不存在：${explicitNodeId}`)
            if (node.kind !== "review" || node.status === "cancelled") throw new StoreError("INVALID_STATE", `包 ${node.id} 不是可派发的审查节点`)
          }
          const mode = requestedMode ?? (node?.preferredStation === "expert" ? "expert" : "single")
          const expectedReviewRole = isExpertMode(mode) ? "expert" : "reviewer"
          const implicitNode = !node
          if (implicitNode) {
            const deps = mode === "final_expert" ? resolveFinalExpertTargetsInLock(t, requestedIds) : requestedIds
            const sameDeps = (candidate) => candidate?.dependsOn?.length === deps.length && deps.every((id) => candidate.dependsOn.includes(id))
            for (const oldRound of Object.values(t.reviews).filter(Boolean).sort(compareReviewNewestFirst)) {
              if (!oldRound.implicitNode || oldRound.mode !== mode) continue
              const candidate = t.units[oldRound.nodeId]
              if (candidate?.kind !== "review" || candidate.status === "cancelled" || !sameDeps(candidate) ||
                  candidate.writeScope?.length || latestNodeReview(t, candidate.id) !== oldRound || t.writeLeases?.[candidate.id] ||
                  Object.values(t.attempts).some((a) => a.unitId === candidate.id && (isInFlightState(a.transportState) || a.launchPending))) continue
              node = candidate
              break
            }
            node ??= makePendingUnit({ id: nextSequenceId(t.units, "review"), title: `审查：${deps.join("、")}`, kind: "review",
              focus: "", preferredStation: null, dependsOn: deps, writeScope: [], contextFiles: [], contextDigest: {}, fixesReviewIds: [] })
            t.units[node.id] = node
          }
          assertAcyclic(t.units)
          assertUnitLeaseFree(t, node.id, "发起审查")
          const writeScope = await assertValidWriteScope(projectRoot, node.writeScope)
          const singleSeat = writeScope.length > 0 || singleSeatAlias
          if (singleSeat && Math.max(defaultSeatCount, args.stations?.length ?? 0, trimmedSeatSessionIds?.length ?? 0) > 1) {
            throw new StoreError("INVALID_PARAMS", "带 writeScope 或使用单席参数的审查只允许一个席位")
          }
          const { targets: declaredTargets, upstream } = freezeReviewDependencies(t, node)
          const depOutcome = assertDependenciesSatisfied(t.units, node.id, { task: t, force: Boolean(args.force), reason: args.reason })
          let targets = declaredTargets
          if (mode === "final_expert" && implicitNode && requestedIds.length) {
            const byId = new Map(declaredTargets.map((target) => [target.unitId, target]))
            targets = requestedIds.map((id) => byId.get(id))
          }
          if (mode === "final_expert" && !implicitNode) {
            const external = upstream.length > 0 && upstream.some((ref) => t.reviews[ref.reviewId].targets.length === 0)
            const { requiredIds, optionalIds } = finalScope(t)
            const namedOptional = declaredTargets.map((target) => target.unitId).filter((id) => optionalIds.includes(id))
            const ids = resolveFinalExpertTargetsInLock(t, namedOptional.length ? [...requiredIds, ...namedOptional] : [], { external })
            targets = ids.map((unitId) => ({ unitId, deliveryId: t.units[unitId].latestDeliveryId }))
          }
          const targetIds = targets.map((target) => target.unitId)
          const baseline = mode === "final_expert" ? finalBaseline(t, targets) : {}
          const focusIds = baseline.focusUnitIds ?? targetIds
          const gates = new Map()
          const gateFor = (id) => {
            if (!gates.has(id)) gates.set(id, resolveUnitReviewGate(t, id))
            return gates.get(id)
          }
          const acceptedRiskItems = mode === "final_expert" ? acceptedFinalRiskItems(t, targets) : []
          if (mode === "final_expert" && targets.length && !focusIds.length) {
            const hardStopped = acceptedRiskItems.some(({ unitId }) => gateFor(unitId).kind === "expert_hard_stopped")
            throw new StoreError("FINAL_EXPERT_NOT_READY", "当前终审目标仅剩已通过基线或已明示 accept_risk 的风险项，无待核验焦点包" +
              (hardStopped ? "" : "；如需重审已接受风险的包请先提交新交付"))
          }
          const adjudicationRefs = collectAdjudicationReports(t, mode, targets, upstream)
          const inherited = isExpertMode(mode) ? targetIds.flatMap((id) => array(t.units[id]?.contextFiles)) : []
          const caseInsensitive = inherited.length > 0 &&
            resolveVolumePolicies(await detectVolumeCaseSensitivity(resolvedRoot)).authCaseInsensitive
          const ctx = await computeContextDigests(projectRoot, [...array(node.contextFiles), ...array(args.contextFiles)],
            { inherited, caseInsensitive })
          const inputs = { ...ctx, writeScope, upstream, ...baseline,
            ancestorUnitIds: [...collectAncestorIds(t.units, [...node.dependsOn, ...targetIds])].filter((id) => id !== node.id),
            reportRefs: adjudicationRefs.map(({ verdict, summary, ...reference }) => reference),
            forcedReason: depOutcome.bypassed ? depOutcome.reason : null }
          const excludedSessions = dispatchReviewAuthorTokens(t, { nodeId: node.id, targets, inputs })
          const stations = args.stations ?? (node.preferredStation ? [node.preferredStation] : null)

          const reason = typeof args.reason === "string" ? args.reason.trim() : ""
          if (mode === "expert" && !reason) {
            const unreviewed = targetIds.filter((id) => {
              const unit = t.units[id]
              return unit.writeScope?.length > 0 && !["design", "spec", "research"].includes(unit.kind) &&
                !hasValidRegularReview(t, unit) && gateFor(id).regularChain.count < REVIEW_BUCKET_LIMITS.regular &&
                gateFor(id).expertChain.count === 0
            })
            if (unreviewed.length) {
              throw new StoreError("EXPERT_REVIEW_REQUIRES_REASON", `写包 ${unreviewed.join(", ")} 的最新交付缺少有效常规审查，请先派 single 或补充非空 reason`)
            }
          }

          const recentReviewReports = collectRecentReviewReports(t, targetIds, 5)
          const recheckContext = collectRecheckContext(t, { mode, targetIds: focusIds })
          const followupResolution = wantsExplicitFollowup || wantsAutoFollowup
            ? resolveReviewFollowupPlanInLock(t, {
                targetIds,
                excludedSessions,
                expectedRole: expectedReviewRole,
                autoFollowup: wantsAutoFollowup,
                mode,
                defaultSeatCount,
                followupReviewId: trimmedFollowupReviewId,
                seatSessionIds: trimmedSeatSessionIds,
                parsedModels,
                 stations: args.stations ?? null,
                 nodeId: node.id,
                 singleSeat,
              })
            : null

          const effectiveSeatCount = followupResolution ? followupResolution.plans.length : defaultSeatCount
          if (singleSeat && effectiveSeatCount !== 1) {
            throw new StoreError("INVALID_PARAMS", "带 writeScope 或使用单席参数的审查只允许一个席位")
          }
          assertReviewLimits(t, focusIds, mode, gateFor)
          const expertRoundContext = isExpertMode(mode) ? { units: focusIds.map((id) => gateFor(id).expertRound) } : undefined
          await assertNoWriteScopeConflict(projectRoot, t, node.id, writeScope)
          if (writeScope.length && dirtyBeforeDigests && !t.baselineDirtyDigests) t.baselineDirtyDigests = dirtyBeforeDigests
          const reviewId = nextSequenceId(t.reviews, "rev")
          const createdRevision = (t.revision ?? 0) + 1
          const hasProofCapability = typeof orchestrator.needsProgressProofForSession === "function"
          const preSeats = []
          const launchSeats = []
          const followupSeatStateByAttempt = {}

          for (let i = 0; i < effectiveSeatCount; i += 1) {
            const seatId = `seat-${i + 1}`
            const attemptId = nextSequenceId(t.attempts, "att")
            const fp = followupResolution ? followupResolution.plans[i] : null
            const needsProgressProof = Boolean(
              fp && (!hasProofCapability || orchestrator.needsProgressProofForSession(fp.session) === true),
            )
            t.attempts[attemptId] = {
              attemptId,
               unitId: node.id,
              reviewId,
              seatId,
              sessionKey: fp?.sessionKey ?? null,
              role: expectedReviewRole,
              transportState: "prepared",
              launchPending: true,
              launchPid: process.pid,
              deliveryId: null,
              ...(fp ? { isFollowup: true, prevAttemptId: fp.prevAttemptId } : {}),
              ...(needsProgressProof
                ? {
                    inspectBaseline: { unknown: true, requireProgress: true },
                    observedRunning: false,
                  }
                : {}),
            }
            preSeats.push({
              seatId,
              attemptId,
              sessionKey: fp?.sessionKey ?? null,
              status: "running",
              verdict: null,
              affectedUnitIds: [],
              severityCounts: { p0: 0, p1: 0, p2: 0 },
              reportId: null,
              reportPath: null,
            })
            launchSeats.push({
              seatId,
              attemptId,
              ...(fp
                ? {
                    isFollowup: true,
                    prevAttemptId: fp.prevAttemptId,
                    followupSession: {
                      ...structuredClone(fp.session),
                      ...(fp.prevAttemptId ? { prevAttemptId: fp.prevAttemptId } : {}),
                    },
                  }
                : {}),
            })
            if (fp) {
              followupSeatStateByAttempt[attemptId] = {
                sessionKey: fp.sessionKey,
                prevSessionStatus: fp.prevSessionStatus,
              }
            }
          }
          t.reviews[reviewId] = {
            reviewId,
            nodeId: node.id,
            ...(implicitNode ? { implicitNode: true } : {}),
            inputs,
            createdRevision,
            mode,
            targets,
            expectedSeats: preSeats.length,
            stale: false,
            resolved: false,
            ...(followupResolution
              ? {
                  isFollowup: true,
                  ...(followupResolution.resolvedFromReviewId
                    ? { followupFromReviewId: followupResolution.resolvedFromReviewId }
                    : {}),
                }
              : {}),
            seats: preSeats,
            createdAt: new Date().toISOString(),
          }
          node.currentAttemptId = preSeats[0].attemptId
          node.status = "running"
          acquireLease(t, { unitId: node.id, paths: writeScope, attemptId: node.currentAttemptId })
          registeredReviewLaunchKeys = preSeats.map((s) => makeLaunchKey(resolvedRoot, args.taskId, s.attemptId))
          for (const k of registeredReviewLaunchKeys) ACTIVE_LAUNCH_KEYS.add(k)
          return {
             auditEvent: {
               type: "review-prepared",
               reviewId,
               nodeId: node.id,
              mode,
              targets,
              expectedSeats: preSeats.length,
              ...(mode === "expert" && reason ? { reason } : {}),
              ...(followupResolution ? { isFollowup: true } : {}),
            },
             result: {
               reviewId,
               nodeId: node.id,
               mode,
               expectedReviewRole,
               inputs,
               adjudicationRefs,
               acceptedRiskItems,
               stations,
               focus: [...new Set([node.focus, args.focus?.trim()].filter(Boolean))].join("\n"),
               targets,
              excludedSessionIds: [...excludedSessions],
              targetUnits: targetIds.map((id) => structuredClone(t.units[id])),
                recentReviewReports,
                recheckContext,
                expertRoundContext,
               preSeats: launchSeats,
              followupSeatStateByAttempt,
              autoFollowup: wantsAutoFollowup && Boolean(followupResolution),
            },
          }
        }, { createIfMissing: Boolean(preparedInline), title: preparedInline?.title ?? "" })
      } catch (err) {
        for (const k of registeredReviewLaunchKeys) ACTIVE_LAUNCH_KEYS.delete(k)
        throw err
      }

      // 第二段与第三段均受 ACTIVE_LAUNCH_KEYS 保护，直至第三段回填完才退出活跃集合
      const expectedByAttempt = new Map(prep.preSeats.map((s) => [s.attemptId, s.seatId]))
      const expectedBySeat = new Map(prep.preSeats.map((s) => [s.seatId, s.attemptId]))
      const expectedAttemptSet = new Set(expectedByAttempt.keys())
      const { mode, expectedReviewRole } = prep
      const sessionsToCancel = []
      const lateRevokedSessions = []
      let receiptValidationError = null
      let reviewResult

      try {
        let seatPlans
        try {
          seatPlans = await orchestrator.launchReviewSeats({
            projectRoot,
            taskId: args.taskId,
            reviewId: prep.reviewId,
            nodeId: prep.nodeId,
            mode,
            targets: prep.targets,
            targetUnits: prep.targetUnits,
            excludedSessionIds: prep.excludedSessionIds,
            stations: prep.stations,
            models: parsedModels,
            focus: prep.focus,
            contextFiles: prep.inputs.contextFiles,
            writeScope: prep.inputs.writeScope,
            adjudicationReports: await checkAdjudicationReports(projectRoot, prep.adjudicationRefs),
            baselineReviewId: prep.inputs.baselineReviewId,
            baselineUnitIds: prep.inputs.baselineUnitIds,
            focusUnitIds: prep.inputs.focusUnitIds,
             acceptedRiskItems: prep.acceptedRiskItems,
              recentReviewReports: prep.recentReviewReports,
              recheckContext: prep.recheckContext,
              expertRoundContext: prep.expertRoundContext,
             seats: prep.preSeats,
            ...(leadContext ? { leadContext } : {}),
            onBound: async ({ attemptId, sessionKey, session }) => {
              if (!attemptId || !expectedByAttempt.has(attemptId)) {
                throw new StoreError(
                  "REVIEW_ATTEMPT_FORBIDDEN",
                  `审查绑定回调尝试绑定非本次预占席位的执行编号：${String(attemptId)}`,
                )
              }
              await bindAttemptSession(projectRoot, args.taskId, attemptId, {
                sessionKey,
                session,
                allowedAttemptIds: expectedAttemptSet,
                expectedRoles: [expectedReviewRole],
                expectedUnitId: prep.nodeId,
                expectedReviewId: prep.reviewId,
              })
            },
          })
          if (!Array.isArray(seatPlans) || seatPlans.length === 0) {
            throw new StoreError("NO_REVIEW_SEATS", "未能为本次审查创建任何有效非作者席位")
          }
        } catch (err) {
          await mutateTask(projectRoot, args.taskId, async (t) => {
            const rev = t.reviews[prep.reviewId]
            for (const seat of rev?.seats ?? []) {
              const att = t.attempts[seat.attemptId]
              finalizeUnmatchedReviewSeatInLock(att, seat, t, { confirmedNotStarted: err?.confirmedNotStarted === true })
              if (att?.transportState === "rejected") {
                restoreFollowupSessionOnCancelInLock(t, att, seat, prep.followupSeatStateByAttempt?.[seat.attemptId])
              }
            }
            syncReviewNodeInLock(t, rev)
            return { auditEvent: { type: "review-launch-error", reviewId: prep.reviewId, error: err.message }, result: rev }
          }).catch(() => {})
          throw err
        }

        // 第三段：严格仅接受属于本审查 preSeats 预占的 attemptId；检查同批重复席位；严禁误杀他人持有会话
        reviewResult = await mutateTask(projectRoot, args.taskId, async (t) => {
          const rev = t.reviews[prep.reviewId]
          const latestAuthors = dispatchReviewAuthorTokens(t, rev)
          if (isReviewStale(t, rev)) rev.stale = true
          const writable = prep.inputs.writeScope.length > 0
          let launchFailure = null
          if (writable && (seatPlans.length !== 1 || seatPlans.some((plan) =>
            !["accepted", "rejected", "unknown"].includes(plan?.outcome) ||
            (plan?.attemptId != null && !expectedByAttempt.has(plan.attemptId)) ||
            (plan?.seatId != null && !expectedBySeat.has(plan.seatId))))) {
            receiptValidationError = new StoreError("INVALID_REVIEW_RECEIPT", "写审回执必须与唯一预占席位和执行编号一致")
          }

          // 两趟统一匹配解析：先校验结构与非空会话，再确定显式与匿名席位，避免重名 seatId 或残留僵尸
          const resolvedPlans = new Array(seatPlans.length).fill(null)
          const seenAttemptIds = new Set()
          const seenSeatIds = new Set()
          const invalidatedAttemptIds = new Set()

          for (let i = 0; !receiptValidationError && i < seatPlans.length; i += 1) {
            const sp = seatPlans[i]
            if (!sp || typeof sp !== "object" || Array.isArray(sp)) {
              receiptValidationError = new StoreError("INVALID_REVIEW_RECEIPT", `审查回执第 ${i + 1} 项不是有效对象`)
              break
            }
            if (sp.sessionKey !== undefined && (typeof sp.sessionKey !== "string" || !sp.sessionKey.trim())) {
              receiptValidationError = new StoreError("INVALID_REVIEW_RECEIPT", `审查回执第 ${i + 1} 项包含空白 sessionKey`)
              break
            }
            if (sp.session?.sessionKey !== undefined && (typeof sp.session.sessionKey !== "string" || !sp.session.sessionKey.trim())) {
              receiptValidationError = new StoreError("INVALID_REVIEW_RECEIPT", `审查回执第 ${i + 1} 项包含空白 session.sessionKey`)
              break
            }
            if (sp.attemptId) {
              if (!expectedByAttempt.has(sp.attemptId)) {
                receiptValidationError = new StoreError(
                  "REVIEW_ATTEMPT_FORBIDDEN",
                  `审查回执尝试使用未预占或外部所属的执行编号：${sp.attemptId}`,
                )
                break
              }
              if (sp.seatId && expectedByAttempt.get(sp.attemptId) !== sp.seatId) {
                receiptValidationError = new StoreError(
                  writable ? "INVALID_REVIEW_RECEIPT" : "REVIEW_SEAT_MISMATCH",
                  `审查回执 seatId (${sp.seatId}) 与 attemptId (${sp.attemptId}) 归属矛盾`,
                )
                break
              }
            }
            const isExplicitSeat = Boolean(sp.attemptId || (sp.seatId && expectedBySeat.has(sp.seatId)))
            if (!isExplicitSeat) continue

            const targetAttemptId = sp.attemptId ?? expectedBySeat.get(sp.seatId)
            const targetSeatId = sp.seatId ?? expectedByAttempt.get(targetAttemptId)
            if (seenAttemptIds.has(targetAttemptId) || seenSeatIds.has(targetSeatId)) {
              receiptValidationError = new StoreError(
                "REVIEW_DUPLICATE_SEAT",
                `审查回执在同批中重复指定席位或执行编号：${targetAttemptId} / ${targetSeatId}`,
              )
              break
            }
            seenAttemptIds.add(targetAttemptId)
            seenSeatIds.add(targetSeatId)
            resolvedPlans[i] = { sp, targetAttemptId, targetSeatId, isExtra: false }
          }

          if (!receiptValidationError) {
            for (let i = 0; i < seatPlans.length; i += 1) {
              if (resolvedPlans[i]) continue
              const sp = seatPlans[i]
              if (sp.seatId) {
                if (seenSeatIds.has(sp.seatId)) {
                  receiptValidationError = new StoreError(
                    "REVIEW_DUPLICATE_SEAT",
                    `审查回执在同批中重复指定额外席位：${sp.seatId}`,
                  )
                  break
                }
                seenSeatIds.add(sp.seatId)
                resolvedPlans[i] = { sp, targetAttemptId: null, targetSeatId: sp.seatId, isExtra: true }
              } else {
                const freeSeat = rev.seats.find((s) => !seenAttemptIds.has(s.attemptId)) ?? null
                if (freeSeat) {
                  seenAttemptIds.add(freeSeat.attemptId)
                  seenSeatIds.add(freeSeat.seatId)
                  resolvedPlans[i] = { sp, targetAttemptId: freeSeat.attemptId, targetSeatId: freeSeat.seatId, isExtra: false }
                } else {
                  resolvedPlans[i] = { sp, targetAttemptId: null, targetSeatId: null, isExtra: true }
                }
              }
            }
          }

          // 全量席位身份/作者/同批冲突审计（分别独立反查外/内键与宿主，绝不因外层不匹配遗漏内层早交席位）
          const batchHostByKey = new Map()
          const resolveMappedAttemptIds = (idx, sp) => {
            const ids = new Set()
            if (resolvedPlans[idx]?.targetAttemptId) ids.add(resolvedPlans[idx].targetAttemptId)
            if (sp && typeof sp === "object" && !Array.isArray(sp)) {
              if (sp.attemptId && expectedByAttempt.has(sp.attemptId)) ids.add(sp.attemptId)
              if (sp.seatId && expectedBySeat.has(sp.seatId)) ids.add(expectedBySeat.get(sp.seatId))
              const spOuter = typeof sp.sessionKey === "string" && sp.sessionKey.trim() ? sp.sessionKey.trim() : null
              const spInner = typeof sp.session?.sessionKey === "string" && sp.session.sessionKey.trim() ? sp.session.sessionKey.trim() : null
              for (const ck of [spOuter, spInner].filter(Boolean)) {
                for (const s of rev.seats) {
                  if (s.sessionKey === ck || t.attempts?.[s.attemptId]?.sessionKey === ck) {
                    ids.add(s.attemptId)
                  }
                }
              }
            }
            return [...ids]
          }
          const invalidateMapped = (attemptIds, err, extra = null) => {
            for (const aid of attemptIds) {
              invalidatedAttemptIds.add(aid)
              invalidateReviewAttemptInLock(t, t.attempts?.[aid], {
                code: err.code,
                message: err.message,
                ...(extra ?? {}),
              })
            }
          }

          for (let idx = 0; idx < seatPlans.length; idx += 1) {
            const sp = resolvedPlans[idx]?.sp ?? seatPlans[idx]
            if (!sp || typeof sp !== "object" || Array.isArray(sp)) continue
            const mappedAttemptIds = resolveMappedAttemptIds(idx, sp)
            const primaryAttemptId = mappedAttemptIds[0] ?? null
            const primaryAtt = primaryAttemptId ? t.attempts?.[primaryAttemptId] : null
            const spOuter = typeof sp.sessionKey === "string" && sp.sessionKey.trim() ? sp.sessionKey.trim() : null
            const spInner = typeof sp.session?.sessionKey === "string" && sp.session.sessionKey.trim() ? sp.session.sessionKey.trim() : null

            if (spOuter && spInner && spOuter !== spInner) {
              const err = new StoreError(
                "SESSION_IDENTITY_MISMATCH",
                `审查回执外层 sessionKey (${spOuter}) 与内部 session.sessionKey (${spInner}) 不一致`,
              )
              if (!receiptValidationError) receiptValidationError = err
              invalidateMapped(mappedAttemptIds, err)
              continue
            }

            const effectiveKey = spOuter ?? spInner ?? primaryAtt?.sessionKey ?? null
            const conflictingBoundAtt = mappedAttemptIds
              .map((aid) => t.attempts?.[aid])
              .find((a) => a && effectiveKey && a.sessionKey && a.sessionKey !== effectiveKey)
            if (conflictingBoundAtt) {
              const err = new StoreError(
                "SESSION_BIND_CONFLICT",
                `审查席位 ${conflictingBoundAtt.attemptId} 已绑定 ${conflictingBoundAtt.sessionKey}，禁止改绑为 ${effectiveKey}`,
              )
              if (!receiptValidationError) receiptValidationError = err
              invalidateMapped(mappedAttemptIds, err)
              continue
            }

            const existingSess = effectiveKey ? t.sessions?.[effectiveKey] : null
            const existingHostTok = existingSess ? stableHostIdentity(existingSess, effectiveKey) : null
            const incomingHostTok = sp.session ? stableHostIdentity(sp.session, effectiveKey) : null

            if (existingHostTok && incomingHostTok && existingHostTok !== incomingHostTok) {
              const err = new StoreError(
                "SESSION_IDENTITY_MISMATCH",
                `审查席位 ${primaryAttemptId ?? sp.seatId ?? "?"} 同键宿主身份矛盾（${existingHostTok} vs ${incomingHostTok}）`,
              )
              if (!receiptValidationError) receiptValidationError = err
              invalidateMapped(mappedAttemptIds, err)
              continue
            }

            // P1-2：核对同批其他席位是否以相同 sessionKey 返回了不同 hostSessionId
            const activeHostTok = incomingHostTok ?? existingHostTok
            if (effectiveKey && activeHostTok) {
              const prevBatch = batchHostByKey.get(effectiveKey)
              if (prevBatch && prevBatch.hostToken !== activeHostTok) {
                const err = new StoreError(
                  "SESSION_IDENTITY_MISMATCH",
                  `审查同批不同席位返回同键异宿主身份（${effectiveKey}: ${prevBatch.hostToken} vs ${activeHostTok}）`,
                )
                if (!receiptValidationError) receiptValidationError = err
                invalidateMapped([...prevBatch.attemptIds], err)
                invalidateMapped(mappedAttemptIds, err)
                continue
              }
              if (!prevBatch) {
                batchHostByKey.set(effectiveKey, { hostToken: activeHostTok, attemptIds: new Set(mappedAttemptIds) })
              } else {
                for (const aid of mappedAttemptIds) prevBatch.attemptIds.add(aid)
              }
            }

            const mergedSess = sp.session ? { ...(existingSess ?? {}), ...sp.session } : existingSess
            const candidateAuthorIds = [
              ...extractScopedTokens(effectiveKey, mergedSess),
              ...(spInner && spInner !== effectiveKey ? extractScopedTokens(spInner, mergedSess) : []),
            ]
            if (candidateAuthorIds.some((id) => latestAuthors.has(id))) {
              const err = new StoreError(
                "NON_AUTHOR_VIOLATION",
                `审查回执席位 ${primaryAttemptId ?? sp.seatId ?? "?"} 命中目标包历史作者身份，禁止伪装独立审查`,
              )
              if (!receiptValidationError) receiptValidationError = err
              if (mappedAttemptIds.length > 0) {
                invalidateMapped(mappedAttemptIds, err, { sessionKey: effectiveKey, session: mergedSess })
              } else if (effectiveKey && mergedSess) {
                mergeSessionMetadataInLock(t, effectiveKey, mergedSess)
              }
            }
          }

          if (receiptValidationError) {
            const reviewAttIds = (rev.seats ?? []).map((s) => s.attemptId)
            const validEarlyAttemptIds = reviewAttIds.filter((aid) => {
              const a = t.attempts?.[aid]
              return Boolean(a?.submittedDigest) && !a?.identityInvalidated && !invalidatedAttemptIds.has(aid)
            })
            // 将本批回执中已核实无害且属合法早交席位补齐的宿主元数据同步吸收进保护集
            for (let idx = 0; idx < seatPlans.length; idx += 1) {
              const sp = resolvedPlans[idx]?.sp ?? seatPlans[idx]
              if (!sp || typeof sp !== "object" || Array.isArray(sp)) continue
              const mappedAttIds = resolveMappedAttemptIds(idx, sp)
              if (mappedAttIds.length !== 1 || !validEarlyAttemptIds.includes(mappedAttIds[0])) continue
              const validAtt = t.attempts?.[mappedAttIds[0]]
              const validKey = validAtt?.sessionKey
              if (!validKey || !sp.session) continue
              const spOuter = typeof sp.sessionKey === "string" && sp.sessionKey.trim() ? sp.sessionKey.trim() : null
              const spInner = typeof sp.session?.sessionKey === "string" && sp.session.sessionKey.trim() ? sp.session.sessionKey.trim() : null
              if (spOuter && spOuter !== validKey) continue
              if (spInner && spInner !== validKey) continue
              mergeSessionMetadataInLock(t, validKey, sp.session)
            }
            const protectedTokens = collectProtectedTokens(t, {
              excludeAttemptIds: reviewAttIds,
              extraProtectedAttemptIds: validEarlyAttemptIds,
            })

            for (let idx = 0; idx < seatPlans.length; idx += 1) {
              const item = resolvedPlans[idx]
              const sp = item?.sp ?? seatPlans[idx]
              if (!sp || typeof sp !== "object" || Array.isArray(sp)) continue
              const mappedAttIds = item?.targetAttemptId ? [item.targetAttemptId] : resolveMappedAttemptIds(idx, sp)
              const matchedAtt = mappedAttIds.length === 1 ? t.attempts?.[mappedAttIds[0]] : null
              if (matchedAtt?.submittedDigest && !invalidatedAttemptIds.has(matchedAtt.attemptId) && !matchedAtt.identityInvalidated) {
                const spOuter = typeof sp.sessionKey === "string" && sp.sessionKey.trim() ? sp.sessionKey.trim() : null
                const spInner = typeof sp.session?.sessionKey === "string" && sp.session.sessionKey.trim() ? sp.session.sessionKey.trim() : null
                if ((!spOuter || spOuter === matchedAtt.sessionKey) && (!spInner || spInner === matchedAtt.sessionKey)) {
                  continue
                }
              }
               const candidateRef = sp.session ?? (sp.sessionKey ? { hostSessionId: sp.sessionKey, sessionKey: sp.sessionKey } : null)
               if (writable) {
                 const writer = t.attempts[rev.seats[0].attemptId]
                 const outer = typeof sp.sessionKey === "string" && sp.sessionKey.trim() ? sp.sessionKey.trim() : null
                 const inner = typeof sp.session?.sessionKey === "string" && sp.session.sessionKey.trim() ? sp.session.sessionKey.trim() : null
                 if (outer && outer !== inner) recordConflictingSessionInLock(t, writer, outer,
                   inner ? { sessionKey: outer, hostSessionId: outer, runner: sp.session?.runner } : candidateRef)
                 if (inner) recordConflictingSessionInLock(t, writer, inner, sp.session)
               }
               if (isSafeCancelRef(candidateRef, protectedTokens, { outerKey: sp.sessionKey, requireMatchingOuterInner: true })) {
                sessionsToCancel.push(candidateRef)
              }
            }
            for (const seat of rev.seats) {
              const seatAtt = t.attempts?.[seat.attemptId]
              if (invalidatedAttemptIds.has(seat.attemptId)) {
                if (seatAtt) {
                  seatAtt.launchPending = false
                  seatAtt.transportState = "rejected"
                  seatAtt.failureCode = receiptValidationError.code
                  resetRejectedSessionStatusInLock(t, seatAtt)
                }
                seat.status = "failed"
                seat.verdict = null
                seat.error = receiptValidationError.code
                seat.invalidatedReason = receiptValidationError.message
              } else {
                finalizeUnmatchedReviewSeatInLock(seatAtt, seat, t)
                if (seatAtt?.transportState === "rejected") {
                  restoreFollowupSessionOnCancelInLock(t, seatAtt, seat, prep.followupSeatStateByAttempt?.[seat.attemptId])
                }
              }
            }
            syncReviewNodeInLock(t, rev)
            return {
              auditEvent: {
                type: "review-launch-receipt-invalid",
                reviewId: prep.reviewId,
                code: receiptValidationError.code,
                error: receiptValidationError.message,
              },
              result: rev,
            }
          }

          const reservedSeatIds = new Set([
            ...rev.seats.map((s) => s.seatId),
            ...resolvedPlans.map((p) => p?.targetSeatId).filter(Boolean),
          ])
          const reviewProtectedForAuthorErr = collectProtectedTokens(t, {
            excludeAttemptIds: (rev.seats ?? []).map((s) => s.attemptId),
          })

          const modelLabels = new Map()
          for (const item of resolvedPlans) {
            const { sp, targetAttemptId, targetSeatId, isExtra } = item
            let attemptId = targetAttemptId
            let seat = attemptId ? rev.seats.find((s) => s.attemptId === attemptId) : null

            // 仅超出预占的真实额外席位分配全新未使用 attemptId 与无重名 seatId
            if (isExtra || !seat) {
              attemptId = nextSequenceId(t.attempts, "att")
              let newSeatId
              if (targetSeatId && !rev.seats.some((s) => s.seatId === targetSeatId)) {
                newSeatId = targetSeatId
              } else {
                let candidateIdx = rev.seats.length + 1
                while (reservedSeatIds.has(`seat-${candidateIdx}`) || rev.seats.some((s) => s.seatId === `seat-${candidateIdx}`)) {
                  candidateIdx += 1
                }
                newSeatId = `seat-${candidateIdx}`
              }
              reservedSeatIds.add(newSeatId)
              t.attempts[attemptId] = {
                attemptId,
                 unitId: prep.nodeId,
                reviewId: prep.reviewId,
                seatId: newSeatId,
                sessionKey: null,
                role: expectedReviewRole,
                transportState: "prepared",
                launchPending: false,
                deliveryId: null,
              }
              seat = {
                seatId: newSeatId,
                attemptId,
                sessionKey: null,
                status: "running",
                verdict: null,
                affectedUnitIds: [],
                severityCounts: { p0: 0, p1: 0, p2: 0 },
                reportId: null,
                reportPath: null,
              }
              rev.seats.push(seat)
            }

            const att = t.attempts[attemptId]
            att.launchPending = false
            if (sp?.inspectBaseline && typeof sp.inspectBaseline === "object") {
              att.inspectBaseline = sp.inspectBaseline
            }

            const seatEffectiveKey =
              (typeof sp.sessionKey === "string" && sp.sessionKey.trim() ? sp.sessionKey.trim() : null) ??
              (typeof sp.session?.sessionKey === "string" && sp.session.sessionKey.trim() ? sp.session.sessionKey.trim() : null)
            if (att.transportState === "revoked") {
              if (seatEffectiveKey && (sp.outcome !== "rejected" || sp.confirmedNotStarted !== true)) {
                recordConflictingSessionInLock(t, att, seatEffectiveKey, sp.session)
                const candidate = sp.session ?? { sessionKey: seatEffectiveKey, hostSessionId: seatEffectiveKey }
                if (isSafeCancelRef(candidate, reviewProtectedForAuthorErr, { outerKey: sp.sessionKey, requireMatchingOuterInner: true })) {
                  lateRevokedSessions.push(candidate)
                }
              }
              continue
            }
            if (writable && (sp.outcome === "rejected" || sp.confirmedNotStarted === true || att.identityInvalidated)) {
              const confirmedNotStarted = sp.outcome === "rejected" && sp.confirmedNotStarted === true && !seatEffectiveKey
              if (seatEffectiveKey) recordConflictingSessionInLock(t, att, seatEffectiveKey, sp.session)
              // 回执核验失败不能作为早交已停写的证明。
              if (att.submittedDigest && !att.identityInvalidated && isInFlightState(att.transportState)) att.transportState = "unknown"
              finalizeUnmatchedReviewSeatInLock(att, seat, t, { confirmedNotStarted })
              continue
            }
            if (writable && att.hostSettledPendingLaunch && (sp.outcome !== "accepted" || !att.sessionKey)) {
              finalizeUnmatchedReviewSeatInLock(att, seat, t)
              continue
            }
            const candIds = extractScopedTokens(seatEffectiveKey ?? att.sessionKey, sp.session)
            if (candIds.some((id) => latestAuthors.has(id))) {
              att.transportState = "rejected"
              att.failureCode = "NON_AUTHOR_VIOLATION"
              resetRejectedSessionStatusInLock(t, att)
              seat.status = "failed"
              seat.verdict = null
              seat.error = "NON_AUTHOR_VIOLATION"
              seat.invalidatedReason = "命中目标包历史作者身份，作废该审查席位"
              const candidateRef = sp.session ?? (sp.sessionKey ? { hostSessionId: sp.sessionKey, sessionKey: sp.sessionKey } : null)
              if (isSafeCancelRef(candidateRef, reviewProtectedForAuthorErr, { outerKey: sp.sessionKey, requireMatchingOuterInner: true })) {
                sessionsToCancel.push(candidateRef)
              }
              continue
            }
            if (seatEffectiveKey && sp.outcome !== "rejected" && !att.identityInvalidated) {
              bindOrVerifySessionInLock(t, att, { sessionKey: seatEffectiveKey, session: sp.session, seat })
            }
            if (sp.outcome !== "rejected" && sp.confirmedNotStarted !== true && !att.identityInvalidated && !seat.invalidatedReason) {
              modelLabels.set(attemptId, formatRosterModel(sp.model ?? t.sessions?.[att.sessionKey]?.model))
            }
            if (writable && !att.submittedDigest && att.hostSettledPendingLaunch === true && att.failureCode === "NO_SUBMISSION") {
              applySettledReviewerInLock(t, att)
              continue
            }
            if (att.submittedDigest) {
              if ((att.transportState === "prepared" || att.transportState === "launching") && sp.outcome === "accepted" && (sp.sessionKey || att.sessionKey)) {
                att.transportState = "running"
              }
              if (att.hostSettledPendingLaunch === true) {
                applySettledReviewerInLock(t, att)
              } else if (att.transportState === "settled" && att.sessionKey && t.sessions?.[att.sessionKey]) {
                t.sessions[att.sessionKey].status = "completed"
              }
              continue
            }
            if (att.transportState === "prepared" || att.transportState === "launching") {
              if (sp.outcome === "rejected") {
                att.transportState = "rejected"
                seat.status = "failed"
                restoreFollowupSessionOnCancelInLock(t, att, seat, prep.followupSeatStateByAttempt?.[att.attemptId])
              } else if (sp.outcome === "unknown" || (!sp.sessionKey && !att.sessionKey)) {
                att.transportState = "unknown"
                if (writable && !att.sessionKey) {
                  // 无会话可继续观测，不等于确认未启动；退出活跃写界豁免，但保留原轮危险锁。
                  const message = `写审节点 ${rev.nodeId} 启动结果未知且无合法绑定会话；请在宿主核实未运行或已停写，并检查工作区后，直接调用 tw-dispatch(action:"unlock", unitId:"${rev.nodeId}", verificationNote:核验说明)`
                  retireWriterInLock(t, att, message)
                  att.transportState = "failed"
                  att.failureCode = "LAUNCH_UNKNOWN_LOST"
                  seat.status = "failed"
                  seat.error = att.failureCode
                  launchFailure = { ok: false, outcome: "unknown", code: att.failureCode, message, attemptId }
                }
              } else {
                att.transportState = "running"
              }
            }
          }

          for (const seat of rev.seats) {
            const seatAtt = t.attempts[seat.attemptId]
            if (!writable || !seenAttemptIds.has(seat.attemptId)) finalizeUnmatchedReviewSeatInLock(seatAtt, seat, t)
            if (seatAtt?.transportState === "rejected") {
              restoreFollowupSessionOnCancelInLock(t, seatAtt, seat, prep.followupSeatStateByAttempt?.[seat.attemptId])
            }
          }
          rev.expectedSeats = rev.seats.length
          syncReviewNodeInLock(t, rev)
          return {
            auditEvent: { type: launchFailure ? "review-launch-unknown" : "review-started",
              reviewId: prep.reviewId, stale: rev.stale, seats: rev.seats.length,
              ...(launchFailure ? { attemptId: launchFailure.attemptId, code: launchFailure.code } : {}) },
            result: { ...(launchFailure ?? { ok: true }), review: { ...rev, resolved: reviewHistoryFacts(t, rev).ended,
              seats: rev.seats.map((seat) => ({ ...seat, modelLabel: modelLabels.get(seat.attemptId) ?? "-" })) } },
          }
        })
      } finally {
        for (const k of registeredReviewLaunchKeys) ACTIVE_LAUNCH_KEYS.delete(k)
        for (const s of prep.preSeats) {
          await Promise.resolve(orchestrator.notifyLaunchFinalized?.(projectRoot, args.taskId, s.attemptId)).catch(() => {})
        }
      }

      for (const sRef of [...sessionsToCancel, ...lateRevokedSessions]) {
        await orchestrator.cancelSession(sRef).catch(() => {})
      }
      if (receiptValidationError) {
        throw receiptValidationError
      }
      if (sessionsToCancel.length > 0) {
        throw new StoreError("NON_AUTHOR_VIOLATION", "检测到候选审查者匹配了目标包历史作者，已拒绝并触发清理")
      }

      return { ...reviewResult, ...(prep.autoFollowup ? { autoFollowup: true } : {}) }
    }

    if (action === "stop") {
      assertIdentifier(args.unitId, "unitId")
      if (typeof args.reason !== "string" || !args.reason.trim()) {
        throw new StoreError("INVALID_PARAMS", "tw-dispatch stop 必须提供非空 reason")
      }
      const stopped = await mutateTask(projectRoot, args.taskId, async (t) => {
        const unit = t.units[args.unitId]
        if (!unit) throw new StoreError("UNIT_NOT_FOUND", `包不存在：${args.unitId}`)
        const curAtt = unit.currentAttemptId ? t.attempts[unit.currentAttemptId] : null
        const lease = t.writeLeases?.[args.unitId]
        const active = Object.values(t.attempts ?? {}).filter((a) => a.unitId === unit.id &&
          (a.role === "owner" || attemptReview(t, a)?.nodeId === unit.id) &&
          (isInFlightState(a.transportState) || a.launchPending === true))
        const hasActiveLease = lease?.state === "active"
        if (unit.status !== "running" && !active.length && !hasActiveLease) {
          throw new StoreError("INVALID_STATE", `包 ${args.unitId} 当前无运行实例或未释放活跃租约（status=${unit.status}），无需 stop`)
        }

        const targetAtt = (lease?.attemptId ? t.attempts[lease.attemptId] : null) ?? active[0] ?? curAtt
        const attemptsToStop = new Set([...active, ...(targetAtt ? [targetAtt] : [])])
        const sessionRefs = []
        const protectedOnStop = collectProtectedTokens(t, {
          excludeAttemptIds: [...attemptsToStop].map((a) => a.attemptId),
        })
        for (const target of attemptsToStop) {
          const allKeys = new Set([
            ...(target.sessionKey ? [target.sessionKey] : []),
            ...(target.conflictingSessionKeys ?? []),
          ])
          if (isInFlightState(target.transportState)) {
            target.transportState = "revoked"
            target.stopReason = args.reason.trim()
          }
          const rev = attemptReview(t, target)
          const seat = array(rev?.seats).find((s) => s.attemptId === target.attemptId)
          if (seat && !target.submittedDigest) seat.status = "failed"
          syncReviewNodeInLock(t, rev)
          for (const sk of allKeys) {
            const sess = t.sessions?.[sk]
            const ref = sess
              ? {
                  runner: sess.runner,
                  hostSessionId: sess.hostSessionId ?? (sess.sessionKey ?? sk),
                  sessionKey: sess.sessionKey ?? sk,
                  ...(sess.parentSessionId ? { parentSessionId: sess.parentSessionId } : {}),
                }
              : { hostSessionId: sk, sessionKey: sk }
            if (isSafeCancelRef(ref, protectedOnStop, { outerKey: sess?.sessionKey ?? sk }) &&
                !sessionRefs.some((existing) => existing.sessionKey === ref.sessionKey && existing.hostSessionId === ref.hostSessionId && existing.runner === ref.runner)) {
              sessionRefs.push(ref)
            }
          }
        }
        const retired = markLeaseRetiredUnsafe(t, args.unitId, args.reason.trim(), {
          expectedAttemptId: targetAtt?.attemptId ?? null,
        })
        if (unit.kind !== "review") unit.status = "blocked"
        return {
          auditEvent: { type: "unit-stopped", unitId: args.unitId, attemptId: targetAtt?.attemptId ?? null, reason: args.reason.trim() },
          result: {
            unitId: args.unitId,
            attemptId: targetAtt?.attemptId ?? null,
            sessionRefs,
            leaseState: retired ? retired.state : (t.writeLeases?.[args.unitId]?.state ?? null),
            status: unit.status,
          },
        }
      })

      let cancelReceipt = { state: "unknown" }
      if (stopped.sessionRefs.length > 0) {
        const receipts = []
        for (const sRef of stopped.sessionRefs) {
          const r = await orchestrator.cancelSession(sRef).catch(() => ({ state: "unknown", hostStopRequired: true }))
          receipts.push(r)
        }
        cancelReceipt = receipts.length === 1
          ? receipts[0]
          : {
              state: receipts.every((r) => r.state === "stopped" && !r.hostStopRequired) ? "stopped" : "unknown",
              hostStopRequired: receipts.some((r) => Boolean(r.hostStopRequired)),
              receipts,
            }
      }

      return {
        ok: true,
        unitId: stopped.unitId,
        status: stopped.status,
        leaseState: stopped.leaseState,
        cancelReceipt,
        ...(cancelReceipt?.hostStopRequired
          ? { warning: "目标宿主不支持外部物理强停，请在宿主界面手动停止该会话并在确认停写后再调用 unlock" }
          : {}),
      }
    }

    if (action === "unlock") {
      assertIdentifier(args.unitId, "unitId")
      if (typeof args.verificationNote !== "string" || !args.verificationNote.trim()) {
        throw new StoreError("INVALID_PARAMS", "tw-dispatch unlock 必须提供非空 verificationNote 核查说明")
      }

      let { task: snapshot } = await readTask(projectRoot, args.taskId)
      let lease = snapshot.writeLeases?.[args.unitId]
      if (!lease || lease.state !== "retired_unsafe") {
        throw new StoreError("LEASE_NOT_RETIRED", `包 ${args.unitId} 当前不存在需要解锁的 retired_unsafe 写租约`)
      }
      const expectedAttemptId = lease.attemptId ?? null
      let att = expectedAttemptId ? snapshot.attempts?.[expectedAttemptId] : null
      // 严禁在任何远端启动尚未落盘回来前提前解锁；若为进程崩溃/冷重启遗留的孤儿 launchPending，则先仅针对原实例执行单实例对账收敛
      if (att?.launchPending === true) {
        if (isLaunchStillInFlight(att, makeLaunchKey(resolvedRoot, args.taskId, expectedAttemptId))) {
          throw new StoreError(
            "LAUNCH_STILL_IN_FLIGHT",
            `关联执行实例 ${expectedAttemptId} 宿主启动请求仍在途等待回执，请等待启动落盘后再核查解锁`,
          )
        }
        await reconcileTask(projectRoot, args.taskId, {
          attemptIds: expectedAttemptId ? [expectedAttemptId] : null,
        })
        ;({ task: snapshot } = await readTask(projectRoot, args.taskId))
        lease = snapshot.writeLeases?.[args.unitId]
        if (!lease) {
          return {
            ok: true,
            unitId: args.unitId,
            status: snapshot.units?.[args.unitId]?.status ?? "blocked",
            leaseCleared: true,
            reconciled: true,
          }
        }
        if (lease.attemptId !== expectedAttemptId) {
          throw new StoreError(
            "LEASE_CHANGED_CONFLICT",
            `对账期间包 ${args.unitId} 写租约已从 ${expectedAttemptId} 变更为 ${lease.attemptId ?? "未知"}，拒绝跨轮解锁`,
          )
        }
        if (lease.state !== "retired_unsafe") {
          throw new StoreError("LEASE_NOT_RETIRED", `包 ${args.unitId} 当前租约状态为 ${lease.state}，无法按 retired_unsafe 解锁`)
        }
        att = expectedAttemptId ? snapshot.attempts?.[expectedAttemptId] : null
        if (att?.launchPending === true) {
          throw new StoreError(
            "LAUNCH_STILL_IN_FLIGHT",
            `关联执行实例 ${expectedAttemptId} 启动标记仍未收敛，请确认启动状态后再核查解锁`,
          )
        }
      }

      const buildInspectProfile = (sKey, sess) => {
        const runner = sess?.runner ?? ""
        const sessionKey = sess?.sessionKey ?? sKey
        const hostSessionId = sess?.hostSessionId ?? sessionKey
        const parentSessionId =
          typeof sess?.parentSessionId === "string" && sess.parentSessionId.trim() ? sess.parentSessionId.trim() : ""
        return {
          target: {
            ...(runner ? { runner } : {}),
            hostSessionId,
            sessionKey,
            ...(parentSessionId ? { parentSessionId } : {}),
          },
          fingerprint: JSON.stringify([runner, hostSessionId, sessionKey, parentSessionId]),
        }
      }

      const sessionsToInspect = new Set([
        ...(att?.sessionKey ? [att.sessionKey] : []),
        ...(att?.lateConflictingSessionKey ? [att.lateConflictingSessionKey] : []),
        ...(att?.conflictingSessionKeys ?? []),
      ])
      const inspectedProfiles = new Map()
      for (const sKey of sessionsToInspect) {
        const { target, fingerprint } = buildInspectProfile(sKey, snapshot.sessions?.[sKey])
        inspectedProfiles.set(sKey, fingerprint)
        const obs = await orchestrator
          .inspectSession(target)
          .catch(() => ({ state: "unknown" }))
        if (obs?.state === "running") {
          throw new StoreError(
            "SESSION_STILL_RUNNING",
            `关联会话 ${sKey} 仍在宿主中运行，请先在宿主侧停止写者后再解锁`,
          )
        }
      }

      return mutateTask(projectRoot, args.taskId, async (t) => {
        const curAtt = expectedAttemptId ? t.attempts?.[expectedAttemptId] : null
        if (curAtt?.launchPending === true) {
          throw new StoreError("LAUNCH_STILL_IN_FLIGHT", `关联执行实例 ${expectedAttemptId} 仍在启动中或未对账清理`)
        }
        const currentKeys = new Set([
          ...(curAtt?.sessionKey ? [curAtt.sessionKey] : []),
          ...(curAtt?.lateConflictingSessionKey ? [curAtt.lateConflictingSessionKey] : []),
          ...(curAtt?.conflictingSessionKeys ?? []),
        ])
        for (const ck of currentKeys) {
          const { fingerprint } = buildInspectProfile(ck, t.sessions?.[ck])
          if (!inspectedProfiles.has(ck) || inspectedProfiles.get(ck) !== fingerprint) {
            throw new StoreError(
              "SESSION_SET_CHANGED_CONFLICT",
              `解锁探测期间会话 ${ck} 发生变化或未完整核验，请重新探测停写后再解锁`,
            )
          }
        }
        unlockRetiredLease(t, args.unitId, { expectedAttemptId })
        if (curAtt) {
          if (isInFlightState(curAtt.transportState)) {
            curAtt.transportState = "unlocked_abandoned"
          }
          if (Array.isArray(curAtt.unverifiedConflictingSessions)) {
            curAtt.unverifiedConflictingSessions = []
          }
        }
        const unlockedUnit = t.units?.[args.unitId]
        if (
          unlockedUnit &&
          unlockedUnit.status !== "cancelled" &&
          unlockedUnit.currentAttemptId === expectedAttemptId &&
          unlockedUnit.kind !== "review" && !curAtt?.deliveryId
        ) {
          unlockedUnit.status = "blocked"
        }
        const review = attemptReview(t, curAtt)
        const seat = array(review?.seats).find((s) => s.attemptId === expectedAttemptId)
        if (seat && !curAtt.submittedDigest) seat.status = "failed"
        syncReviewNodeInLock(t, review)
        return {
          auditEvent: {
            type: "lease-unlocked",
            unitId: args.unitId,
            attemptId: expectedAttemptId,
            verificationNote: args.verificationNote.trim(),
          },
          result: { ok: true, unitId: args.unitId, status: t.units[args.unitId]?.status ?? "blocked", leaseCleared: true },
        }
      })
    }

    throw new StoreError("INVALID_PARAMS", `未知 tw-dispatch action：${String(action)}`)
  }

  async function handleSubmit(args, callerContext = {}) {
    const projectRoot = requireAbsoluteProjectRoot(args.projectRoot)
    assertIdentifier(args.taskId, "taskId")
    if (args.status !== "completed" && args.status !== "blocked") {
      throw new StoreError("INVALID_PARAMS", `tw-submit status 必须为 completed 或 blocked：收到 ${String(args.status)}`)
    }
    if (args.severityCounts !== undefined) {
      for (const k of ["p0", "p1", "p2"]) {
        const v = args.severityCounts?.[k]
        if (v !== undefined && (!Number.isInteger(v) || v < 0)) {
          throw new StoreError("INVALID_PARAMS", `severityCounts.${k} 必须为非负整数`)
        }
      }
    }
    if (args.reportPath !== undefined && args.reportMarkdown !== undefined) {
      throw new StoreError("INVALID_PARAMS", "reportPath 与 reportMarkdown 互斥，只能传其一")
    }
    if (typeof args.summary !== "string" || !args.summary.trim()) {
      throw new StoreError("INVALID_PARAMS", "summary 必须是非空字符串")
    }

    // 强制由宿主注入受信任原始执行轮次与调用会话，绝不允许任何缺失会话跳过防伪校验
    const boundAttemptId = callerContext?.boundAttemptId
    if (typeof boundAttemptId !== "string" || !boundAttemptId.trim()) {
      throw new StoreError("MISSING_ATTEMPT_BINDING", "tw-submit 缺少宿主注入的原始 boundAttemptId，拒绝交卷")
    }
    const callerSessionKey = callerContext?.callerSessionKey
    if (typeof callerSessionKey !== "string" || !callerSessionKey.trim()) {
      throw new StoreError("MISSING_CALLER_SESSION", "tw-submit 缺少真实绑定调用会话 callerSessionKey，拒绝无身份交卷")
    }

    const reportMarkdownDigest =
      typeof args.reportMarkdown === "string"
        ? `sha256:${digestBytes(Buffer.from(args.reportMarkdown, "utf8"))}`
        : null
    const hasVerdict = REVIEW_VERDICTS.includes(args.verdict)
    const assertOptionalVerdict = () => {
      if (args.verdict !== undefined && !hasVerdict) {
        throw new StoreError("INVALID_PARAMS", `verdict 必须为 approved 或 changes_requested：收到 ${String(args.verdict)}`)
      }
    }

    return mutateTask(projectRoot, args.taskId, async (t) => {
      const att = t.attempts?.[boundAttemptId]
      if (!att) throw new StoreError("UNKNOWN_ATTEMPT", `未知执行实例：${boundAttemptId}`)

      // 任何已被撤权/作废/失败的终态（包含先交卷后被 stop 撤销）均必须放在幂等分支之前拦截！
      if (["revoked", "rejected", "failed", "unlocked_abandoned"].includes(att.transportState)) {
        throw new StoreError("ATTEMPT_REVOKED", `执行实例 ${boundAttemptId} 已处于终结或撤销状态 (${att.transportState})，拒收交卷`)
      }

      if (!att.sessionKey || att.sessionKey !== callerSessionKey) {
        throw new StoreError(
          "CALLER_SESSION_MISMATCH",
          `调用会话 ${callerSessionKey} 与绑定实例 ${boundAttemptId} (${String(att.sessionKey ?? "unbound")}) 不一致`,
        )
      }

      if (args.unitId !== undefined && args.unitId !== att.unitId) {
        throw new StoreError("UNIT_MISMATCH", `提交 unitId (${args.unitId}) 与绑定包 (${att.unitId}) 不一致`)
      }

      let checkedFiles = { changedFiles: [], fileDigests: {} }
      const review = attemptReview(t, att)
      const seat = array(review?.seats).find((s) => s.attemptId === boundAttemptId)
      const reviewWriteScope = array(review?.inputs?.writeScope)
      if (att.role === "owner") {
        const unit = t.units?.[att.unitId]
        if (!unit) throw new StoreError("UNIT_NOT_FOUND", `包不存在：${att.unitId}`)
        checkedFiles = await assertChangedFilesWithinScope(projectRoot, unit, args.changedFiles)
      } else {
        if (args.reviewId !== undefined && args.reviewId !== att.reviewId) {
          throw new StoreError("REVIEW_MISMATCH", `提交 reviewId (${args.reviewId}) 与绑定实例归属 (${att.reviewId}) 不符`)
        }
        if (args.changedFiles !== undefined && !Array.isArray(args.changedFiles) && !reviewWriteScope.length) {
          throw new StoreError("INVALID_CHANGED_FILES", "changedFiles 必须是数组")
        }
        if (args.affectedUnitIds !== undefined && !Array.isArray(args.affectedUnitIds)) {
          throw new StoreError("INVALID_PARAMS", "affectedUnitIds 必须是字符串数组")
        }
        checkedFiles = await assertChangedFilesWithinScope(projectRoot, { id: att.unitId ?? att.reviewId, writeScope: reviewWriteScope }, args.changedFiles)
      }

      let externalReportPath = null
      let externalReportDigest = null
      if (typeof args.reportPath === "string" && args.reportPath.trim()) {
        externalReportPath = normalizeProjectPath(args.reportPath.trim(), { allowDirectory: false, allowControl: true })
        if (!externalReportPath) throw new StoreError("ARTIFACT_PATH_ESCAPE", `非法 reportPath：${args.reportPath}`)
        let reportFile = externalReportPath
        if (!Object.hasOwn(checkedFiles.fileDigests, reportFile) && checkedFiles.changedFiles.length &&
            resolveVolumePolicies(await detectVolumeCaseSensitivity(await resolveProjectRoot(projectRoot))).authCaseInsensitive) {
          reportFile = checkedFiles.changedFiles.find((file) => file.toLowerCase() === externalReportPath.toLowerCase()) ?? reportFile
        }
        externalReportDigest = Object.hasOwn(checkedFiles.fileDigests, reportFile) ? checkedFiles.fileDigests[reportFile] : null
        if (!externalReportDigest || externalReportDigest === "deleted") {
          const bytes = await readStableFileBytes(projectRoot, externalReportPath, { allowControl: true })
          externalReportDigest = `sha256:${digestBytes(bytes)}`
          if (checkedFiles.fileDigests[reportFile] === "deleted") {
            throw new StoreError("INVALID_CHANGED_FILES", "报告文件在核验期间从删除变为存在，请稳定后重试")
          }
        }
      }

      const contentDigest = digestValue({
        status: args.status,
        summary: args.summary.trim(),
        changedFiles: checkedFiles.changedFiles,
        fileDigests: checkedFiles.fileDigests,
        externalReportPath,
        externalReportDigest,
        reportMarkdownDigest,
        verdict: args.verdict ?? null,
        affectedUnitIds: Array.isArray(args.affectedUnitIds) ? [...new Set(args.affectedUnitIds)].sort() : null,
        severityCounts: args.severityCounts ?? null,
      })

      if (att.submittedDigest) {
        assertOptionalVerdict()
        if (att.submittedDigest !== contentDigest) {
          throw new StoreError("DUPLICATE_SUBMIT_CONFLICT", `执行实例 ${boundAttemptId} 已经交卷且本次提交内容不一致`)
        }
        const verdictReceipt = att.role === "owner" ? {} : { verdict: seat?.verdict ?? null }
        if (
          callerContext.hostSettled === true &&
          att.transportState !== "settled" &&
          !(att.launchPending && att.hostSettledPendingLaunch)
        ) {
          let leaseCleared = false
          let settledNow = true
          if (att.role === "owner") {
            leaseCleared = applySettledOwnerInLock(t, t.units[att.unitId], att, { allowLeaseRelease: true })
            settledNow = att.transportState === "settled"
          } else {
            settledNow = applySettledReviewerInLock(t, att)
          }
          return {
            auditEvent: { type: "submit-idempotent-settled", attemptId: boundAttemptId, leaseCleared },
            result: {
              ok: true,
              idempotent: true,
              settledNow,
              ...(att.launchPending ? { pendingLaunch: true } : {}),
              ...(att.role === "owner" || reviewWriteScope.length ? { leaseCleared: att.role === "owner" ? leaseCleared : !writerLease(t, att) } : {}),
              attemptId: boundAttemptId,
              deliveryId: att.deliveryId ?? null,
              ...verdictReceipt,
              message: SUBMIT_SUCCESS_MESSAGE,
            },
          }
        }
        return {
          noChange: true,
          result: { ok: true, idempotent: true, attemptId: boundAttemptId, deliveryId: att.deliveryId ?? null, ...verdictReceipt, message: SUBMIT_SUCCESS_MESSAGE },
        }
      }

      // 首交漏写裁决不锁定摘要或写报告，允许同一 attempt 立即补传。
      if (att.role !== "owner" && args.status === "completed" && !hasVerdict) {
        throw new StoreError("INVALID_PARAMS", '审查席位 status="completed" 时必须提供顶层 verdict（"approved" 或 "changes_requested"）；若因阻塞无法完成审查请传 status="blocked"')
      }
      assertOptionalVerdict()

      if (!SUBMITTABLE_STATES.has(att.transportState)) {
        throw new StoreError("ATTEMPT_REVOKED", `执行实例 ${boundAttemptId} 当前状态为 ${att.transportState}，拒收交卷`)
      }

      if (att.role === "owner" || review?.nodeId) {
        const unit = t.units[att.unitId]
        if (!unit || (review?.nodeId && (unit.kind !== "review" || review.nodeId !== unit.id))) {
          throw new StoreError("UNIT_MISMATCH", "审查席位的节点归属与账本不一致")
        }
        if (unit.status === "cancelled") {
          throw new StoreError("UNIT_CANCELLED", `包 ${unit.id} 已作废，拒收交卷`)
        }
        if (att.role === "owner" ? unit.currentAttemptId !== boundAttemptId : latestNodeReview(t, unit.id) !== review) {
          throw new StoreError("ATTEMPT_SUPERSEDED", `包 ${unit.id} 当前有效轮次已变更为 ${unit.currentAttemptId}，拒收旧轮次 ${boundAttemptId}`)
        }
        if ((att.role === "owner" ? unit.writeScope : reviewWriteScope).length > 0) {
          const curLease = writerLease(t, att)
          if (!curLease || curLease.state !== "active" || curLease.attemptId !== boundAttemptId) {
            throw new StoreError(
              "LEASE_LOST",
              `写包 ${unit.id} 的有效写租约已不再归属轮次 ${boundAttemptId}（leaseState=${curLease?.state ?? "none"}），拒收迟到交卷`,
            )
          }
        }
      }

      let reportWrite = null
      let finalReportId = null
      let finalReportPath = externalReportPath
      let finalReportDigest = externalReportDigest
      if (typeof args.reportMarkdown === "string") {
        finalReportId = `rpt-${boundAttemptId}`
        const fileName = `${finalReportId}.md`
        finalReportPath = `.team-work/tasks/${args.taskId}/reports/${fileName}`
        finalReportDigest = reportMarkdownDigest
        reportWrite = { path: fileName, content: args.reportMarkdown }
      }

      att.submittedDigest = contentDigest
      att.reportId = finalReportId
      att.reportPath = finalReportPath
      att.reportDigest = finalReportDigest
      att.submittedRevision = (t.revision ?? 0) + 1

      if (att.role === "owner") {
        const unit = t.units[att.unitId]
        appendUnique(unit.authorSessionIds, att.sessionKey)
        recordOwnerAuthorModelInLock(t, unit, att)
        if (callerContext.hostSettled === true) {
          applySettledOwnerInLock(t, unit, att, { allowLeaseRelease: true })
        }
        unit.latestSummary = args.summary.trim()

        if (args.status === "completed") {
          const deliveryId = nextSequenceId(t.deliveries, "del")
          t.deliveries[deliveryId] = {
            deliveryId,
            unitId: unit.id,
            attemptId: boundAttemptId,
            hadWriteScope: unit.writeScope.length > 0,
            changedFiles: checkedFiles.changedFiles,
            fileDigests: checkedFiles.fileDigests,
            reportId: finalReportId,
            reportPath: finalReportPath,
            reportDigest: finalReportDigest,
            submittedRevision: att.submittedRevision,
            createdAt: new Date().toISOString(),
          }
          att.deliveryId = deliveryId
          const previousDeliveryId = unit.latestDeliveryId
          unit.latestDeliveryId = deliveryId
          unit.status = unit.kind === "research" ? "done" : "reviewing"
          markDownstreamStaleInLock(t, unit.id, { deliveryId, previousDeliveryId })

          return {
            reportWrite,
            auditEvent: { type: "owner-submit-completed", unitId: unit.id, attemptId: boundAttemptId, deliveryId },
            result: { ok: true, idempotent: false, role: "owner", unitId: unit.id, status: unit.status, deliveryId, message: SUBMIT_SUCCESS_MESSAGE },
          }
        }

        att.blockedReason = args.summary.trim()
        unit.status = "blocked"
        return {
          reportWrite,
          auditEvent: { type: "owner-submit-blocked", unitId: unit.id, attemptId: boundAttemptId },
          result: {
            ok: true,
            idempotent: false,
            role: "owner",
            unitId: unit.id,
            status: unit.status,
            deliveryId: null,
            latestDeliveryId: unit.latestDeliveryId,
            message: SUBMIT_SUCCESS_MESSAGE,
          },
        }
      }

      // Reviewer / Expert 交卷
      const targetReviewId = att.reviewId
      if (!review) {
        throw new StoreError("REVIEW_NOT_FOUND", `审查记录不存在：${String(targetReviewId)}`)
      }
      const authors = dispatchReviewAuthorTokens(t, review)
      if (extractScopedTokens(att.sessionKey, t.sessions?.[att.sessionKey]).some((tok) => authors.has(tok))) {
        throw new StoreError("NON_AUTHOR_VIOLATION", `非作者硬拦截：审查者 ${att.sessionKey} 匹配目标或上游审查的历史作者`)
      }

      const targetIdSet = new Set((review.targets ?? []).map((target) => target.unitId))
      const affectedUnitIds = Array.isArray(args.affectedUnitIds) ? [...new Set(args.affectedUnitIds)] : []
      for (const uid of affectedUnitIds) {
        if (!targetIdSet.has(uid)) {
          throw new StoreError("INVALID_AFFECTED_UNIT", `affectedUnitIds 包含不在本次审查目标内的包：${uid}`)
        }
      }

      if (!seat || (review.nodeId && (seat.seatId !== att.seatId || seat.sessionKey !== callerSessionKey ||
          reviewBucket(review.mode) !== (att.role === "expert" ? "expert" : att.role === "reviewer" ? "regular" : null)))) {
        throw new StoreError("SEAT_NOT_FOUND", `审查 ${targetReviewId} 中找不到对应席位 ${boundAttemptId}`)
      }
      if (callerContext.hostSettled === true) {
        applySettledReviewerInLock(t, att)
      }

      if (args.status === "blocked") {
        seat.status = "failed"
        seat.verdict = null
        seat.summary = args.summary.trim()
      } else {
        seat.status = "completed"
        seat.verdict = args.verdict
        seat.summary = args.summary.trim()
        seat.affectedUnitIds = affectedUnitIds
        seat.severityCounts = {
          p0: Number(args.severityCounts?.p0 ?? 0),
          p1: Number(args.severityCounts?.p1 ?? 0),
          p2: Number(args.severityCounts?.p2 ?? 0),
        }
      }
      seat.submittedRevision = att.submittedRevision
      if (reviewWriteScope.length) Object.assign(seat, checkedFiles)
      seat.reportId = finalReportId
      seat.reportPath = finalReportPath
      seat.reportDigest = finalReportDigest

      if (review.nodeId) {
        const node = t.units[review.nodeId]
        appendUnique(node.authorSessionIds, att.sessionKey)
        recordOwnerAuthorModelInLock(t, node, att)
      }
      syncReviewNodeInLock(t, review)
      const ended = reviewHistoryFacts(t, review).ended

      return {
        reportWrite,
        auditEvent: {
          type: "review-seat-submitted",
          reviewId: review.reviewId,
          seatId: seat.seatId,
          attemptId: boundAttemptId,
          seatStatus: seat.status,
          verdict: seat.verdict,
          resolved: ended,
        },
        result: {
          ok: true,
          idempotent: false,
          role: att.role,
          reviewId: review.reviewId,
          seatId: seat.seatId,
          seatStatus: seat.status,
          verdict: seat.verdict,
          resolved: ended,
          message: SUBMIT_SUCCESS_MESSAGE,
        },
      }
    })
  }

  async function markAttemptObservedRunning(projectRoot, taskId, attemptId) {
    const absRoot = requireAbsoluteProjectRoot(projectRoot)
    assertIdentifier(taskId, "taskId")
    return mutateTask(absRoot, taskId, async (t) => {
      const att = t.attempts?.[attemptId]
      if (!att || att.observedRunning === true) {
        return { noChange: true, result: { ok: true, updated: false } }
      }
      att.observedRunning = true
      return {
        auditEvent: { type: "attempt-observed-running", attemptId },
        result: { ok: true, updated: true },
      }
    })
  }

  // 交付和会话都可能跨轮复用；只允许当前 attempt 的交付、席位或实例报告。
  function settlementReport(t, att, seat) {
    if (!att.submittedDigest) return { reportId: null, reportPath: null }
    if (att.role !== "owner") return { reportId: seat?.reportId ?? null, reportPath: seat?.reportPath ?? null }
    const latest = t.deliveries?.[t.units?.[att.unitId]?.latestDeliveryId]
    const delivery = latest?.attemptId === att.attemptId ? latest : null
    return {
      reportId: delivery?.reportId ?? att.reportId ?? null,
      reportPath: delivery?.reportPath ?? att.reportPath ?? null,
    }
  }

  /**
   * 宿主回合结算收敛回调（幂等且严格校验当前轮次）。
   */
  async function settleAttempt(
    projectRoot,
    taskId,
    attemptId,
    { exitedWithoutSubmit = false, transportLost = false, failureCode = null, lastText = "" } = {},
  ) {
    const absRoot = requireAbsoluteProjectRoot(projectRoot)
    assertIdentifier(taskId, "taskId")
    return mutateTask(absRoot, taskId, async (t) => {
      const att = t.attempts?.[attemptId]
      if (!att) throw new StoreError("UNKNOWN_ATTEMPT", `未知执行实例：${attemptId}`)
      const seatMeta =
        att.role === "owner" ? null : ((t.reviews?.[att.reviewId]?.seats ?? []).find((s) => s.attemptId === attemptId) ?? null)
      const report = settlementReport(t, att, seatMeta)
      if (!isInFlightState(att.transportState)) {
        return {
          noChange: true,
          result: {
            settled: !att.launchPending,
            ...(att.launchPending ? { pendingLaunch: true } : {}),
            noop: true,
            attemptId,
            ...report,
            submitted: Boolean(att.submittedDigest),
            ...(att.failureCode ? { code: att.failureCode } : {}),
            ...(att.role !== "owner"
              ? {
                  reviewId: att.reviewId,
                  seatFailed: att.transportState === "failed" || seatMeta?.status === "failed",
                  verdict: seatMeta?.verdict ?? null,
                }
              : { unitId: att.unitId }),
          },
        }
      }

      if (transportLost) {
        retireWriterInLock(t, att, `传输失联，无法核实停写（${failureCode || "BRIDGE_UNOBSERVED"}），请核验后 unlock`)
        if (lastText) att.diagnosticLastText = String(lastText).slice(0, 2000)
        if (att.submittedDigest) {
          att.transportState = "failed"
          att.failureCode = failureCode || "UNOBSERVED_AFTER_SUBMIT"
          syncReviewNodeInLock(t, attemptReview(t, att))
          return {
            auditEvent: { type: "attempt-transport-lost-after-submit", attemptId, code: att.failureCode },
            result: {
              settled: !att.launchPending,
              ...(att.launchPending ? { pendingLaunch: true } : {}),
              unobserved: true,
              attemptId,
              ...report,
              submitted: true,
              code: att.failureCode,
              ...(att.role !== "owner"
                ? { reviewId: att.reviewId, seatFailed: false, verdict: seatMeta?.verdict ?? null }
                : { unitId: att.unitId }),
              leaseCleared: false,
            },
          }
        }
        att.transportState = "failed"
        att.failureCode = failureCode || "BRIDGE_UNOBSERVED"
        if (att.role === "owner") {
          const unit = t.units[att.unitId]
          if (unit.currentAttemptId === attemptId) unit.status = "blocked"
        } else {
          failReviewSeatInLock(t, att)
        }
        return {
          auditEvent: { type: "attempt-transport-lost", attemptId, code: att.failureCode },
          result: {
            settled: !att.launchPending,
            ...(att.launchPending ? { pendingLaunch: true } : {}),
            unobserved: true,
            attemptId,
            ...report,
            submitted: Boolean(att.submittedDigest),
            code: att.failureCode,
            ...(att.role !== "owner" ? { reviewId: att.reviewId, seatFailed: true, verdict: null } : { unitId: att.unitId }),
            leaseCleared: false,
          },
        }
      }

      if (att.role === "owner") {
        const unit = t.units[att.unitId]
        const sess = att.sessionKey ? t.sessions?.[att.sessionKey] : null
        if (sess && sess.status === "running") sess.status = "completed"

        if (att.submittedDigest) {
          const leaseCleared = applySettledOwnerInLock(t, unit, att, { allowLeaseRelease: true })
          return {
            auditEvent: { type: "owner-settled-after-submit", unitId: unit.id, attemptId, leaseCleared },
            result: {
              settled: att.transportState === "settled",
              ...(att.launchPending ? { pendingLaunch: true } : {}),
              unitId: unit.id,
              attemptId,
              ...report,
              submitted: true,
              leaseCleared,
            },
          }
        }

        if (exitedWithoutSubmit) {
          att.transportState = "failed"
          att.failureCode = "NO_SUBMISSION"
          if (lastText) att.diagnosticLastText = String(lastText).slice(0, 2000)
          if (unit.writeScope.length > 0) {
            markLeaseRetiredUnsafe(t, unit.id, "会话退出未调用 tw-submit", { expectedAttemptId: attemptId })
          }
          if (unit.currentAttemptId === attemptId) {
            unit.status = "blocked"
          }
          return {
            auditEvent: { type: "owner-no-submission", unitId: unit.id, attemptId, launchPendingPreserved: Boolean(att.launchPending) },
            result: {
              settled: !att.launchPending,
              ...(att.launchPending ? { pendingLaunch: true } : {}),
              unitId: unit.id,
              attemptId,
              ...report,
              submitted: false,
              code: "NO_SUBMISSION",
              leaseCleared: !t.writeLeases?.[unit.id],
            },
          }
        }
        return { noChange: true, result: { settled: false, attemptId, ...report } }
      }

      const sess = att.sessionKey ? t.sessions?.[att.sessionKey] : null
      if (sess && sess.status === "running") sess.status = "completed"

      if (att.submittedDigest) {
        const settledNow = applySettledReviewerInLock(t, att)
        const rev = t.reviews?.[att.reviewId]
        const seat = (rev?.seats ?? []).find((s) => s.attemptId === attemptId)
        return {
          auditEvent: { type: "review-settled-after-submit", reviewId: att.reviewId, attemptId },
          result: {
            settled: settledNow,
            ...(att.launchPending ? { pendingLaunch: true } : {}),
            reviewId: att.reviewId,
            attemptId,
            ...report,
            submitted: true,
            verdict: seat?.verdict ?? null,
            ...(att.unitId ? { unitId: att.unitId, leaseCleared: !writerLease(t, att) } : {}),
          },
        }
      }
      if (exitedWithoutSubmit) {
        att.transportState = "failed"
        att.failureCode = "NO_SUBMISSION"
        if (lastText) att.diagnosticLastText = String(lastText).slice(0, 2000)
        if (writerLease(t, att)) {
          if (att.launchPending) att.hostSettledPendingLaunch = true
          else if (!att.unverifiedConflictingSessions?.length) releaseLease(t, att.unitId, { expectedAttemptId: attemptId })
          else retireWriterInLock(t, att, "写审退出未交卷，仍需核验冲突会话是否停写")
        }
        failReviewSeatInLock(t, att)
        return {
          auditEvent: { type: "review-seat-failed-no-submission", reviewId: att.reviewId, attemptId },
          result: {
            settled: !att.launchPending,
            ...(att.launchPending ? { pendingLaunch: true } : {}),
            reviewId: att.reviewId,
            attemptId,
            ...report,
            submitted: false,
            verdict: null,
            seatFailed: true,
            ...(att.unitId ? { unitId: att.unitId, leaseCleared: !writerLease(t, att) } : {}),
          },
        }
      }
      return { noChange: true, result: { settled: false, attemptId, ...report } }
    })
  }

  /**
   * 轻量冷恢复/异常启动对账入口：
   * 1. 仅当宿主明确确认 "stopped"（有合法会话且状态可观测）才释放已交卷的 active 租约；
   * 2. "missing" / "unknown_no_session" / "unknown" 无法观察停写者绝不自动释锁，改为 retired_unsafe 待核查解锁；
   * 3. 已提交过（submittedDigest）的绝不倒退 unit.status；
   * 4. 区分当前仍存活的在途启动与冷恢复遗留预占（含已被 stop 标为 revoked 的残留 launchPending），防止永久死锁。
   */
  async function reconcileTask(projectRoot, taskId, { attemptIds = null } = {}) {
    const absRoot = requireAbsoluteProjectRoot(projectRoot)
    const resolvedRoot = await resolveProjectRoot(absRoot)
    assertIdentifier(taskId, "taskId")
    const filterIds =
      attemptIds && (Array.isArray(attemptIds) || attemptIds instanceof Set)
        ? new Set([...attemptIds].filter((id) => typeof id === "string" && id.trim()))
        : null
    const { task } = await readTask(absRoot, taskId)
    const probes = []
    for (const att of Object.values(task.attempts ?? {})) {
      if (filterIds && !filterIds.has(att.attemptId)) continue
      const hasUnverifiedConflicts =
        Array.isArray(att.unverifiedConflictingSessions) && att.unverifiedConflictingSessions.length > 0
      const needsReconcile = isInFlightState(att.transportState) || att.launchPending === true || hasUnverifiedConflicts
      if (!needsReconcile) continue
      if (att.launchPending === true && isLaunchStillInFlight(att, makeLaunchKey(resolvedRoot, taskId, att.attemptId))) {
        // 本进程或存活父进程仍在途等待启动回执，绝不抢改
        continue
      }
      const conflictObservations = {}
      for (const cKey of att.unverifiedConflictingSessions ?? []) {
        const cSess = task.sessions?.[cKey]
        conflictObservations[cKey] = await orchestrator
          .inspectSession({
            runner: cSess?.runner,
            hostSessionId: cSess?.hostSessionId ?? (cSess?.sessionKey ?? cKey),
            sessionKey: cSess?.sessionKey ?? cKey,
            ...(cSess?.parentSessionId ? { parentSessionId: cSess.parentSessionId } : {}),
          })
          .catch(() => ({ state: "unknown" }))
      }
      if (!att.sessionKey) {
        probes.push({
          attemptId: att.attemptId,
          probedSessionKey: null,
          probedState: att.transportState,
          probedLaunchPending: Boolean(att.launchPending),
          probedObservedRunning: Boolean(att.observedRunning),
           probedBaselineJson: JSON.stringify(att.inspectBaseline ?? null),
          probedIdentity: reconcileAttemptFingerprint(task, att),
          obs: { state: "unknown_no_session" },
          conflictObservations,
        })
        continue
      }
      const sess = task.sessions?.[att.sessionKey]
      const obs = await orchestrator
        .inspectSession({
          runner: sess?.runner,
          hostSessionId: sess?.hostSessionId ?? att.sessionKey,
          sessionKey: att.sessionKey,
          ...(sess?.parentSessionId ? { parentSessionId: sess.parentSessionId } : {}),
        })
        .catch(() => ({ state: "unknown" }))
      probes.push({
        attemptId: att.attemptId,
        probedSessionKey: att.sessionKey,
        probedState: att.transportState,
        probedLaunchPending: Boolean(att.launchPending),
        probedObservedRunning: Boolean(att.observedRunning),
         probedBaselineJson: JSON.stringify(att.inspectBaseline ?? null),
        probedIdentity: reconcileAttemptFingerprint(task, att),
        obs,
        conflictObservations,
      })
    }
    if (probes.length === 0) return { ok: true, reconciled: 0 }

    return mutateTask(absRoot, taskId, async (t) => {
      let count = 0
      const auditEvents = []
      for (const {
        attemptId,
        probedSessionKey,
        probedState,
        probedLaunchPending,
        probedObservedRunning,
         probedBaselineJson,
        probedIdentity,
        obs,
        conflictObservations,
      } of probes) {
        const att = t.attempts?.[attemptId]
        const hasUnverifiedConflicts =
          Array.isArray(att?.unverifiedConflictingSessions) && att.unverifiedConflictingSessions.length > 0
        if (!att || (!isInFlightState(att.transportState) && att.launchPending !== true && !hasUnverifiedConflicts)) {
          continue
        }
        if (
          att.sessionKey !== probedSessionKey ||
          att.transportState !== probedState ||
          Boolean(att.launchPending) !== probedLaunchPending ||
          Boolean(att.observedRunning) !== probedObservedRunning ||
          JSON.stringify(att.inspectBaseline ?? null) !== probedBaselineJson ||
          reconcileAttemptFingerprint(t, att) !== probedIdentity
        ) {
          // 探查期间关键观察证据或状态已变化（如更晚的轮询已写 observedRunning=true），废弃旧探查快照防乱序误判
          continue
        }
        if (att.launchPending === true && isLaunchStillInFlight(att, makeLaunchKey(resolvedRoot, taskId, attemptId))) {
          continue
        }

        // 若有未确认停写的冲突会话，先核销确认已停止的条目
        let clearedStoppedConflicts = false
        if (Array.isArray(att.unverifiedConflictingSessions) && att.unverifiedConflictingSessions.length > 0) {
          const beforeLen = att.unverifiedConflictingSessions.length
          att.unverifiedConflictingSessions = att.unverifiedConflictingSessions.filter(
            (ck) => conflictObservations?.[ck]?.state !== "stopped",
          )
          if (att.unverifiedConflictingSessions.length < beforeLen) {
            clearedStoppedConflicts = true
          }
        }

        // 先对冷恢复遗留（非存活在途）清除 launchPending，避免与 retired_unsafe 叠加构成永久死锁
        const hadOrphanLaunchPending = att.launchPending === true
        if (hadOrphanLaunchPending) {
          att.launchPending = false
        }

        // 已被 stop 撤权（revoked）或已非在途态：保留 retired_unsafe 并核销冷预占/已停写冲突会话
        if (!isInFlightState(att.transportState)) {
          if (hadOrphanLaunchPending || clearedStoppedConflicts) {
            retireWriterInLock(t, att, "冷恢复清理遗留启动预占或冲突核查，保留危险租约待 unlock")
            syncReviewNodeInLock(t, attemptReview(t, att))
            count += 1
            auditEvents.push({ type: "reconcile-orphaned-launch-cleared", attemptId, transportState: att.transportState })
          }
          continue
        }

        if (obs.state === "running") {
          let changed = hadOrphanLaunchPending || clearedStoppedConflicts
          if (att.observedRunning !== true) {
            att.observedRunning = true
            changed = true
          }
          if (att.transportState === "unknown" || att.transportState === "prepared" || att.transportState === "launching") {
            if (att.role === "owner") {
              const unit = t.units[att.unitId]
              const authorCount = (unit.authorSessionIds?.length ?? 0) + (unit.authorModels?.length ?? 0)
              if (att.sessionKey) appendUnique(unit.authorSessionIds, att.sessionKey)
              recordOwnerAuthorModelInLock(t, unit, att)
              changed ||= authorCount !== (unit.authorSessionIds?.length ?? 0) + (unit.authorModels?.length ?? 0)
              if (att.isRework && !att.reworkCounted) {
                unit.reworkCount = (unit.reworkCount ?? 0) + 1
                att.reworkCounted = true
                changed = true
              }
              if (!att.submittedDigest) {
                att.transportState = "running"
                if (unit.currentAttemptId === attemptId) unit.status = "running"
                changed = true
              }
              if (changed) {
                auditEvents.push({ type: "reconcile-unknown-running", unitId: unit.id, attemptId, preservedSubmit: Boolean(att.submittedDigest) })
              }
            } else {
              if (!att.submittedDigest) {
                att.transportState = "running"
                changed = true
              }
              if (changed) {
                auditEvents.push({ type: "reconcile-review-running", reviewId: att.reviewId, attemptId, preservedSubmit: Boolean(att.submittedDigest) })
              }
            }
          } else if (changed) {
            auditEvents.push({ type: "reconcile-observed-running", attemptId })
          }
          if (changed) count += 1
          if (hadOrphanLaunchPending) syncReviewNodeInLock(t, attemptReview(t, att))
          continue
        }

        if (obs.state === "stopped") {
          const sess = att.sessionKey ? t.sessions?.[att.sessionKey] : null
          const isFollowupAttempt =
            att.isFollowup === true ||
            (Boolean(att.sessionKey) &&
              Object.values(t.attempts ?? {}).some(
                (other) =>
                  other &&
                  other.attemptId !== att.attemptId &&
                  other.sessionKey === att.sessionKey &&
                  compareAttemptOrder(other.attemptId, att.attemptId) < 0,
              ))
          const sessionNeedsProof =
            typeof orchestrator.needsProgressProofForSession === "function"
              ? orchestrator.needsProgressProofForSession(sess ?? { sessionKey: att.sessionKey }) === true
              : isFollowupAttempt
          const baseline = att.inspectBaseline ?? (isFollowupAttempt && sessionNeedsProof ? { unknown: true, requireProgress: true } : null)
          const needsProgressProof = baseline?.requireProgress === true && att.observedRunning !== true
          let progressProven = !needsProgressProof
          if (needsProgressProof) {
            progressProven =
              typeof orchestrator.isTurnProgressProven === "function"
                ? orchestrator.isTurnProgressProven(baseline, obs) === true
                : false
          }
          if (!progressProven) {
            // 正式续派冷恢复只看到未超基线的 idle 时，不能证明旧 idle 是本轮停写，严禁自动释锁
            att.transportState = "failed"
            att.failureCode = att.submittedDigest ? "UNOBSERVED_AFTER_SUBMIT" : "STALE_IDLE_UNPROVEN"
            retireWriterInLock(t, att, "对账仅观测到未推进的旧 idle 状态，无法证明本轮停写，保留保护待 unlock")
            if (att.role === "owner") {
              const unit = t.units[att.unitId]
              if (!att.submittedDigest && unit.currentAttemptId === attemptId) {
                unit.status = "blocked"
              }
            } else failReviewSeatInLock(t, att)
            count += 1
            auditEvents.push({ type: "reconcile-stale-idle-unproven", attemptId, submitted: Boolean(att.submittedDigest) })
            continue
          }
          // 明确确认停止
          if (att.submittedDigest) {
            if (att.role === "owner") {
              const unit = t.units[att.unitId]
              recordOwnerAuthorModelInLock(t, unit, att)
              applySettledOwnerInLock(t, unit, att, { allowLeaseRelease: true })
            } else {
              applySettledReviewerInLock(t, att)
            }
            count += 1
            auditEvents.push({ type: "reconcile-stopped-settled", attemptId })
          } else {
            att.transportState = "failed"
            att.failureCode = "BRIDGE_INTERRUPTED"
            if (att.role === "owner") {
              const unit = t.units[att.unitId]
              if (unit.writeScope.length > 0) {
                markLeaseRetiredUnsafe(t, unit.id, "对账确认写者已停止但未交卷", { expectedAttemptId: attemptId })
              }
              if (unit.currentAttemptId === attemptId) unit.status = "blocked"
            } else {
              settleBoundAttemptInLock(t, att)
              att.transportState = "failed"
              failReviewSeatInLock(t, att)
            }
            count += 1
            auditEvents.push({ type: "reconcile-stopped-failed", attemptId })
          }
          continue
        }

        if (UNOBSERVED_STATES.has(obs.state)) {
          // 失联 / 无法观察停写者：绝不自动释锁，即使已交卷也转 retired_unsafe 等待人工核实
          retireWriterInLock(t, att, `对账无法观察原写者是否停写 (${obs.state})，保留保护待 unlock`)
          if (att.submittedDigest) {
            att.transportState = "failed"
            att.failureCode = "UNOBSERVED_AFTER_SUBMIT"
            syncReviewNodeInLock(t, attemptReview(t, att))
            count += 1
            auditEvents.push({ type: "reconcile-unobserved-after-submit", attemptId, observed: obs.state })
          } else {
            att.transportState = "failed"
            att.failureCode = obs.state === "unknown_no_session" ? "LAUNCH_UNKNOWN_LOST" : "BRIDGE_UNOBSERVED"
            if (att.role === "owner") {
              const unit = t.units[att.unitId]
              if (unit.currentAttemptId === attemptId) unit.status = "blocked"
            } else failReviewSeatInLock(t, att)
            count += 1
            auditEvents.push({ type: "reconcile-unobserved", attemptId, observed: obs.state })
          }
          continue
        }

        if (hadOrphanLaunchPending || clearedStoppedConflicts) {
          syncReviewNodeInLock(t, attemptReview(t, att))
          count += 1
          auditEvents.push({ type: "reconcile-orphaned-launch-cleared", attemptId, transportState: att.transportState })
        }
      }
      if (count === 0) return { noChange: true, result: { ok: true, reconciled: 0 } }
      return { auditEvents, result: { ok: true, reconciled: count } }
    })
  }

  async function executeTool(name, args = {}, callerContext = {}) {
    if (callerContext?.isMember === true && (name === "tw-unit" || name === "tw-dispatch")) {
      throw new StoreError("FORBIDDEN_FOR_MEMBER", `协作成员会话禁止调用控制工具：${name}`)
    }
    switch (name) {
      case "tw-board":
        return handleBoard(args)
      case "tw-unit":
        return handleUnit(args)
      case "tw-dispatch":
        return handleDispatch(args, callerContext)
      case "tw-submit":
        return handleSubmit(args, callerContext)
      default:
        throw new StoreError("UNKNOWN_TOOL", `未知的 TWR 控制面工具：${String(name)}`)
    }
  }

  return {
    definitions: TOOL_DEFINITIONS,
    executeTool,
    bindAttemptSession,
    settleAttempt,
    markAttemptObservedRunning,
    reconcileTask,
  }
}
