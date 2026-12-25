import crypto from "node:crypto"
import { realpathSync } from "node:fs"
import { lstat } from "node:fs/promises"
import path from "node:path"

import { StoreError } from "../core/fs-atomic.mjs"
import {
  insideRoot,
  normalizeProjectPath,
  rejectSymlinkSegments,
  resolveProjectRoot,
} from "../core/path-guard.mjs"
import { parseRuleSections, readMergedRuleText } from "../core/rules-loader.mjs"
import {
  FALLBACK_ELIGIBLE_STATIONS,
  PRIMARY_STATIONS,
  STATION_KEYS,
  assertValidRunner,
  deriveModelFamily,
  distinctModelKey,
  isPlainObject,
  modelSpecKey,
  normalizeModelEntry,
  normalizeSessionKey,
  parseSessionKeyPlatform,
  redactSensitiveText,
} from "./runner.mjs"

const DEFAULT_POLL_INITIAL_MS = 1500
const DEFAULT_POLL_BACKOFF_MS = 3000
const DEFAULT_WATCHDOG_INTERVAL_MS = 60_000
const DEFAULT_STALL_MS = 10 * 60 * 1000
const DEFAULT_AGY_NOT_STARTED_MS = 180_000
const DEFAULT_CONCURRENCY = 4
const MAX_DIRECT_BATCH = 8
const MAX_RETAINED_DIRECT_BATCHES = 64

const RECOVERABLE_READ_ERROR_CODES = new Set([
  "DSH_OFFLINE",
  "DSH_PLUGIN_UNCONFIGURED",
  "SIDECAR_UNAVAILABLE",
  "REQUEST_TIMEOUT",
  "AGY_MODEL_LIST_UNAVAILABLE",
])

function defaultStationForKind(kind) {
  switch (String(kind ?? "").trim().toLowerCase()) {
    case "research":
    case "scout":
      return "scout"
    case "design":
    case "spec":
      return "architect"
    default:
      return "builder"
  }
}

function platformForProvider(provider) {
  return provider === "agy" ? "agy" : "dsh"
}

/** 只从本次花名册取同平台的首条 scout 配置，不向 scout 自身提示，也不借用 default。 */
export function buildScoutSubagentHint({ roster, platform, station } = {}) {
  if (String(station ?? "").trim().toLowerCase() === "scout") return ""
  if (platform !== "agy" && platform !== "dsh") return ""
  const candidates = roster?.stations?.scout
  if (!Array.isArray(candidates)) return ""
  const entry = candidates.find((item) => item?.provider && platformForProvider(item.provider) === platform)
  if (!entry) return ""

  // 转义配置值内的换行符，保证提示始终只有一行。
  const display = `${entry.provider}/${entry.model}${entry.effort ? `（effort: ${entry.effort}）` : ""}`
    .replace(/[\r\n\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`)
  return `只读探索提示：如需派生二级只读子代理辅助检索，优先选用同平台 scout 配置模型 ${display}；二级子代理仅限只读探索，禁止修改文件、禁止代为交卷，其结果须由你自行核验后再整合。`
}

const MODEL_FORMAT_HINT = '请使用 "provider/model"、"provider/model@effort" 或 JSON 对象 {"provider":"...","model":"..."}'

export function parseModelSpecifier(spec) {
  if (spec === null || spec === undefined || spec === "") return null
  if (typeof spec === "object") {
    if (!isPlainObject(spec)) {
      throw new StoreError("INVALID_PARAMS", `模型规格不能为数组或非普通对象；${MODEL_FORMAT_HINT}`)
    }
    if (Object.hasOwn(spec, "tier")) {
      throw new StoreError("INVALID_PARAMS", '旧版 "tier" 参数已在 v4 废除，请改用 station 参数或精确 provider/model')
    }
    return normalizeModelEntry(spec, { runnerId: "override" })
  }
  if (typeof spec !== "string") {
    throw new StoreError("INVALID_PARAMS", `无效的模型规格类型 (${typeof spec})；${MODEL_FORMAT_HINT}`)
  }
  const raw = spec.trim()
  if (!raw) return null
  if (raw.startsWith("{") || raw.startsWith("[")) {
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch (err) {
      throw new StoreError("INVALID_PARAMS", `模型 JSON 参数解析失败：${err.message}`)
    }
    if (!isPlainObject(parsed)) {
      throw new StoreError("INVALID_PARAMS", `模型 JSON 参数必须是普通对象；${MODEL_FORMAT_HINT}`)
    }
    return parseModelSpecifier(parsed)
  }
  if (/^tier:/i.test(raw)) {
    throw new StoreError("INVALID_PARAMS", `旧版 "${raw}" 语法已在 v4 废除，请改用 station 参数或精确 "provider/model"`)
  }
  let base = raw
  let effort
  const atIdx = raw.lastIndexOf("@")
  if (atIdx === 0 || atIdx === raw.length - 1) {
    throw new StoreError("INVALID_PARAMS", `无效的模型规格 "${raw}"；${MODEL_FORMAT_HINT}`)
  }
  if (atIdx > 0 && atIdx < raw.length - 1) {
    base = raw.slice(0, atIdx).trim()
    effort = raw.slice(atIdx + 1).trim()
  }
  if (/^tier:/i.test(base)) {
    throw new StoreError("INVALID_PARAMS", `旧版 "${raw}" 语法已在 v4 废除，请改用 station 参数或精确 "provider/model"`)
  }
  const slashIdx = base.indexOf("/")
  if (slashIdx > 0 && slashIdx < base.length - 1) {
    const provider = base.slice(0, slashIdx).trim()
    const model = base.slice(slashIdx + 1).trim()
    if (
      !provider ||
      !model ||
      /[{}[\]"'\s]/.test(provider) ||
      /[{}[\]"'\s]/.test(model) ||
      (effort !== undefined && /[{}[\]"'\s]/.test(effort))
    ) {
      throw new StoreError("INVALID_PARAMS", `无效的模型规格 "${raw}"；${MODEL_FORMAT_HINT}`)
    }
    return normalizeModelEntry(
      {
        provider,
        model,
        ...(effort ? { effort } : {}),
      },
      { runnerId: "override" },
    )
  }
  if (base.includes("/") || /[{}[\]"'\s]/.test(raw)) {
    throw new StoreError(
      "INVALID_PARAMS",
      `无效的模型规格 "${raw}"（禁止将非标准串兜底为 agy 模型）；${MODEL_FORMAT_HINT}`,
    )
  }
  return normalizeModelEntry(
    { provider: "agy", model: base, ...(effort ? { effort } : {}) },
    { runnerId: "override" },
  )
}

async function resolveOptionalCharterRelPath(projectRoot, taskId) {
  if (typeof projectRoot !== "string" || !projectRoot.trim()) return null
  if (typeof taskId !== "string" || !taskId.trim()) return null
  if (taskId.includes("/") || taskId.includes("\\")) {
    throw new StoreError("ARTIFACT_PATH_ESCAPE", `任务 ID 非法：${taskId}`)
  }
  const relPath = `.team-work/tasks/${taskId}/charter.md`
  const normalized = normalizeProjectPath(relPath, { allowDirectory: false, allowControl: true })
  if (normalized === null) {
    throw new StoreError("ARTIFACT_PATH_ESCAPE", `charter 路径越出项目范围：${relPath}`)
  }
  let root
  try {
    root = await resolveProjectRoot(projectRoot)
  } catch (err) {
    if (err?.code === "INVALID_PROJECT_ROOT") return null
    throw err
  }
  const candidate = path.resolve(root, normalized)
  if (!insideRoot(root, candidate)) {
    throw new StoreError("ARTIFACT_PATH_ESCAPE", `charter 路径越出项目根目录：${normalized}`)
  }
  try {
    await rejectSymlinkSegments(root, candidate, normalized)
    const stat = await lstat(candidate)
    if (!stat.isFile()) return null
    return normalized
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null
    throw err
  }
}

function formatReferenceFilesSection(charterRel, files, emptyLabel) {
  const items = []
  if (charterRel) {
    items.push(`- ${charterRel}（任务公共宪章，只读参考）`)
  }
  if (Array.isArray(files) && files.length > 0) {
    for (const f of files) {
      const rel = typeof f === "string" ? f : (f?.path ?? String(f))
      if (rel !== charterRel) items.push(`- ${rel}`)
    }
  }
  return items.length > 0 ? items.join("\n") : emptyLabel
}

const UNIT_STATUS_SUMMARY_LABEL = "包最近状态摘要（非该交付报告摘要）"
const MEMBER_PROGRESS_GUIDANCE = "非阻塞、非答询时不要中途播报进度；调用 tw-submit 返回成功即表示本轮已结束，后续由协调者接管，无需再发消息通知或重复汇报，直接停止工具调用并结束本轮。"

// 锚点与变更并集由请求提供；此处只渲染元数据，不读取报告正文或推导审批状态。
function formatRecheckSection(context) {
  if (!context) return ""
  const multiple = context.anchors?.length > 1
  return [
    "上轮打回错题本与期间变更（历史打回仅供核对修复闭环，不代表当前有效审批）:",
    ...(multiple ? context.anchors : [context]).flatMap((anchor) => formatRecheckAnchor(anchor, multiple)),
  ].join("\n")
}

function formatRecheckAnchor(context, multiple) {
  const reportLine = (reportPath) => reportPath?.trim() ? `\n  reportPath=${reportPath}` : ""
  const seats = context.blockingSeats.map((seat) =>
    `- seatId=${seat.seatId} | severityCounts=${JSON.stringify(seat.severityCounts)} | summary: ${seat.summary} | affectedUnitIds=${seat.affectedUnitIds.join(", ") || "（无）"}${reportLine(seat.reportPath)}`,
  )
  const changes = context.unitChanges.map((change) => {
    let detail
    switch (change.kind) {
      case "new_unit":
        detail = `首审包，交付 ${change.toDeliveryId}`
        break
      case "unchanged":
        detail = `未变更，仍为交付 ${change.toDeliveryId}`
        break
      case "updated":
        detail = `${change.fromDeliveryId} -> ${change.toDeliveryId}`
        break
    }
    const files = change.kind === "unchanged" ? "" : ` | changedFiles=${change.changedFiles.join(", ") || "（无）"}`
    const summary = change.summary ? `\n  ${UNIT_STATUS_SUMMARY_LABEL}: ${change.summary}` : ""
    return `- unitId=${change.unitId} | ${change.kind}（${detail}）${files}${reportLine(change.reportPath)}${summary}`
  })
  return [
    `- anchorReviewId=${context.anchorReviewId}${multiple ? `（关联重点包: ${context.coveredFocusUnitIds.join(", ")}）` : ""}`,
    "打回席位:",
    ...seats,
    "期间逐包变更:",
    ...changes,
  ]
}

// 正式对象来自冻结请求，不读取报告正文，也不从近期历史索引补造裁决对象。
function formatAdjudicationSection(reports) {
  if (!Array.isArray(reports) || reports.length === 0) return ""
  return [
    "正式裁决对象（本轮冻结的上游审查结论与证据引用）:",
    "先裁决下列报告在本轮核验范围内的技术结论、证据与分级，再核本次变更直接相关的重大漏项；历史索引不是裁决对象。",
    ...reports.map((r) => [
      `- [${r.reviewId}/${r.seatId}]`,
      r.nodeId && `nodeId=${r.nodeId}`,
      r.attemptId && `attemptId=${r.attemptId}`,
      r.submittedRevision != null && `submittedRevision=${r.submittedRevision}`,
      r.verdict && `verdict=${r.verdict}`,
      r.severityCounts && `severityCounts=${JSON.stringify(r.severityCounts)}`,
      r.unitIds?.length > 0 && `unitIds=${r.unitIds.join(", ")}`,
      r.targets?.length > 0 && `targets=${r.targets.map(({ unitId, deliveryId }) => `${unitId}/${deliveryId}`).join(", ")}`,
      r.reportPath && `reportPath=${r.reportPath}`,
      r.reportDigest && `reportDigest=${r.reportDigest}`,
      r.reportAvailable === false
        ? "原报告证据不可用，不将路径上的当前内容当作原文"
        : r.reportPath ? "按冻结路径及登记摘要核查原报告" : "无外置报告，仅核冻结结论与摘要",
      r.summary && `summary: ${r.summary}`,
    ].filter(Boolean).join(" | ")),
  ].join("\n")
}

// 基线、重点包与风险接受均由上游冻结；无错题不等于需要重扫基线。
function formatFinalScope(req) {
  if (req.mode !== "final_expert") return ""
  const { baselineReviewId, focusUnitIds, recheckContext } = req
  const baselineUnitIds = req.baselineUnitIds ?? []
  const acceptedRiskItems = req.acceptedRiskItems ?? []
  const hasIncrementalScope = Boolean(baselineReviewId || baselineUnitIds.length || acceptedRiskItems.length)
  let instruction
  if (recheckContext) {
    instruction = "本轮是最终全局专家终审的定向复验：对照任务宪章（若有）与冻结交付，逐项核对打回项、期间修改及新增包，验证直接影响和二阶回归；不重扫无关旧问题。仅原阻塞未解、真实回归或新实质红线可打回，其余单列不返工。复审新增 P1 须标清原阻塞未闭环 / 相对上版真实回归 / 此前漏检的实质红线 / 来源未证实及依据：基于当前会话已读记录或已有提交可证实相邻两版差异时才归因，缺上版直接证据时直接标来源未证实，不强行回溯全库历史或凭记忆还原旧版，也不得仅凭原始基线正常而当前失败就归因于本轮补丁。"
  } else if (hasIncrementalScope) {
    instruction = "本轮是最终全局专家终审的增量核验：对照任务宪章（若有），聚焦新增、改版及本轮明确待核的包，核查与变更直接相关的跨包契约、整体行为及回归证据；不从头重审。"
  } else {
    instruction = "本轮是最终全局专家终审的首审：对照可用的任务宪章与本轮全部冻结交付，端到端核验跨包接口、整体行为、回归证据及未闭环风险。"
  }
  return [
    instruction,
    baselineReviewId && `- 已通过基线来源: ${baselineReviewId}`,
    baselineUnitIds.length > 0 && `- 已通过基线，无需重审: ${baselineUnitIds.join(", ")}`,
    Array.isArray(focusUnitIds) && `- 本轮重点包: ${focusUnitIds.join(", ") || "（无）"}`,
    acceptedRiskItems.length > 0 && [
      "已接受风险项（仅作只读上下文，未改版不重复审查或打回；原风险不因此消除）:",
      ...acceptedRiskItems.map((item) => [
        `- unitId=${item.unitId}`,
        item.deliveryId && `deliveryId=${item.deliveryId}`,
        item.reviewId && `reviewId=${item.reviewId}`,
        item.reason && `reason: ${item.reason}`,
      ].filter(Boolean).join(" | ")),
    ].join("\n"),
  ].filter(Boolean).join("\n")
}

// 只消费派发方冻结的轮次事实；不在传输层推导审查额度。
function formatExpertWorkflowSection(req) {
  if (!isExpertMode(req.mode)) return ""
  const units = req.expertRoundContext?.units ?? []
  const first = units.filter((unit) => !unit.isFinalRound)
  const last = units.filter((unit) => unit.isFinalRound)
  const describe = (unit) => `${unit.unitId}${unit.escalatedFromRegular ? "（普通审查已满 2/2 轮未收敛升级）" : ""}`
  const list = (group) => group.map(describe).join("、")
  const concurrent = units.filter((unit) => unit.expertInFlight > 0 || unit.regularInFlight > 0)
  const firstAction = "打回时须一次给清全部未决 P0/P1 的共同根因、唯一推荐修法与最小可验证验收条件，严禁分轮挤牙膏。以最终逐包结算为准，不承诺还有一次复审：同包若有并发审查仍在途，先等待收口，不催返工、决定或升级；结算合计达到两次实际专家打回时，只在有前提的 accept_risk 与 pause 间二选一；收口后未达硬停时，才在 summary 与报告结论段给出其一：① 1 轮根治收口；② 建议 accept_risk（仅余契约外或可下沉项且无契约内不可妥协底线破坏）；③ 建议 pause（存在结构性冲突或难以 1 轮收敛）。"
  const lastAction = "对照上轮打回错题与期间变更核验闭环和回归。若仍打回，禁止建议下一轮返工复审；须在 summary 与报告结论段直接二选一：① 建议 accept_risk（仅余契约外或可下沉项且无契约内不可妥协底线破坏）；② 建议 pause（仍存契约内真实阻塞、回归未解或方向冲突，保留最佳交付并请示用户）。"
  const attribution = "仅本次实际存在未决 P0/P1 并列入 affectedUnitIds 打回的末轮包触发 2/2 硬停，禁止继续派发 run 返工或再次派审；不得陪绑已闭环末轮包。"
  return [
    "专家工作流破局与出口契约（平台机制注入）:",
    concurrent.length ? `- 派发时已有并发预占（不是实际打回）: ${concurrent.map((unit) =>
      `${unit.unitId}（专家在途 ${unit.expertInFlight} 轮、普通在途 ${unit.regularInFlight} 轮）`).join("、")}。` : "",
    first.length && last.length
      ? `- 当前专家桶分组进度: 末轮包(2/2)=${list(last)}；首轮包(1/2)=${list(first)}（逐包记轮）。\n- 精准归责: ${attribution}若仅打回首轮包，必须显式传入精准的 affectedUnitIds；各包是否硬停以实际结算为准。\n- 首轮包出口建议: ${firstAction}\n- 末轮包出口建议: ${lastAction}`
      : last.length ? `- 当前专家桶进度: ${list(last)} 为第 2/2 轮专家复审（末轮额度）。${attribution}\n- 末轮裁决与二选一出口建议: ${lastAction}`
      : first.length ? `- 当前专家桶进度: ${list(first)} 为第 1/2 轮专家审查（专家桶固定硬上限 2 轮）。\n- 首轮破局要求与三类出口建议: ${firstAction}`
      : "- 若需打回外部材料，给清共同根因、唯一推荐修法与最小可验证验收条件。",
    "- 独立定性底线: 技术定性与出口建议严格分离；存在未决契约内 P0/P1 必须判 changes_requested，不借出口放水；全部闭环或仅余非阻塞 P2 时判 approved。",
  ].filter(Boolean).join("\n")
}

function formatReviewSubmission(req) {
  const canWriteReport = req.seats?.length === 1 && req.writeScope?.length > 0
  const boundary = canWriteReport
    ? `获批单席写报告：仅可在明确可写范围 (writeScope) 内写报告（${req.writeScope.join(", ")}），交卷时以 changedFiles 如实申报实际修改路径。`
    : "本席只读，禁止修改文件。"
  return `${boundary}\n交卷要求：完成核验后必须调用 tw-submit 工具提交审查意见（传入 projectRoot="${req.projectRoot}", taskId="${req.taskId}", reviewId="${req.reviewId}", summary, ${canWriteReport ? "changedFiles, " : ""}reportPath 或 reportMarkdown），勿传 unitId。status="completed" 时必传顶层 JSON 字段 verdict="approved"|"changes_requested"（仅写在报告正文里无效），并按核验结果填写 affectedUnitIds、severityCounts: { p0, p1, p2 }。仅因环境或材料缺失无法完成审查时传 status="blocked"（不传 verdict）。禁止改动业务源码，禁止不调 tw-submit 直接退出；tw-submit 返回成功即代表本轮已结束，后续由协调者接管，无需再发消息通知或重复汇报，直接停止工具调用并结束本轮。`
}

function markConfirmedNotStarted(err) {
  if (err && typeof err === "object" && err.confirmedNotStarted === undefined) {
    err.confirmedNotStarted = true
  }
  return err
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length)
  let nextIdx = 0
  async function loop() {
    while (true) {
      const idx = nextIdx++
      if (idx >= items.length) return
      results[idx] = await worker(items[idx], idx)
    }
  }
  const count = Math.min(Math.max(1, limit), Math.max(1, items.length))
  await Promise.all(Array.from({ length: count }, () => loop()))
  return results
}

function isExpertMode(mode) {
  return mode === "expert" || mode === "final_expert"
}

function pickHeterogeneousReviewModels(pool, seatCount, targetUnits, roster) {
  const configuredFamilies = new Map()
  for (const entries of [...Object.values(roster.stations ?? {}), roster.models ?? []]) {
    for (const entry of entries) {
      const key = distinctModelKey(entry)
      if (entry.family && !configuredFamilies.has(key)) configuredFamilies.set(key, entry.family)
    }
  }

  const authorKeys = new Set(targetUnits.flatMap((unit) => unit.authorModels ?? []))
  const authorFamilies = new Set([...authorKeys].map((key) =>
    configuredFamilies.get(key) ?? deriveModelFamily(key.slice(key.indexOf("/") + 1)),
  ))
  const otherFamily = []
  const sameFamily = []
  const sameModel = []
  const nonAuthors = []
  for (const entry of pool) {
    const key = distinctModelKey(entry)
    const family = entry.family || configuredFamilies.get(key) || deriveModelFamily(entry.model)
    const candidate = { entry, key, family }
    if (authorKeys.has(key)) {
      sameModel.push(candidate)
      continue
    }
    nonAuthors.push(entry)
    const group = authorFamilies.has(family) ? sameFamily : otherFamily
    group.push(candidate)
  }

  // 有非作者模型时不回退作者键；同一档先铺开家族和模型，最后才考虑同键不同 effort。
  const ranked = []
  const fallback = nonAuthors.length > 0 ? nonAuthors : pool
  for (const group of nonAuthors.length > 0 ? [otherFamily, sameFamily] : [sameModel]) {
    const families = new Set()
    const keys = new Set()
    const deferredKeys = []
    const deferredSpecs = []
    for (const candidate of group) {
      if (keys.has(candidate.key)) {
        deferredSpecs.push(candidate.entry)
        continue
      }
      keys.add(candidate.key)
      if (families.has(candidate.family)) {
        deferredKeys.push(candidate.entry)
      } else {
        families.add(candidate.family)
        ranked.push(candidate.entry)
      }
    }
    ranked.push(...deferredKeys, ...deferredSpecs)
  }
  return Array.from({ length: seatCount }, (_, idx) => ranked[idx] ?? fallback[(idx - ranked.length) % fallback.length])
}

/**
 * 构建跨平台统一编排器：
 * - 实现 runtime/tools.mjs 所需 5 方法（readRoster / launchOwner / launchReviewSeats / inspectSession / cancelSession）；
 * - 严格分流明确终态结算与断连/未知对账，防止断连误释写租约；
 * - 对自由探索（agent-*）实行基于规范化会话键的 Fail-Closed 受管会话隔离。
 */
export function createOrchestrator({
  runners = [],
  rulesDirs = {},
  getLeadContext = null,
  pollInitialMs = DEFAULT_POLL_INITIAL_MS,
  pollBackoffMs = DEFAULT_POLL_BACKOFF_MS,
  watchdogIntervalMs = DEFAULT_WATCHDOG_INTERVAL_MS,
  stallMs = DEFAULT_STALL_MS,
  agyNotStartedTimeoutMs = DEFAULT_AGY_NOT_STARTED_MS,
  launchConcurrency = DEFAULT_CONCURRENCY,
  onWakeLead = null,
  onProgress = null,
  onSessionBound = null,
  onSessionRevoked = null,
  getDirectSessionOwner = null,
  logger = null,
} = {}) {
  const runnerById = new Map()
  for (const rawRunner of runners) {
    const r = assertValidRunner(rawRunner)
    runnerById.set(r.id, r)
  }

  let runtimeTools = null
  let closing = false
  let watchdogTimer = null
  const managedSessions = new Map() // normalizedSessionKey -> { mode: "managed", ... }
  const directSessions = new Map() // normalizedSessionKey -> { batch, item }
  const directBatches = new Map() // batchId -> batch
  const sessionPollers = new Map() // normalizedSessionKey -> poller state
  const managedTrackers = new Map() // `${projectRoot}::${taskId}::${attemptId}` -> tracker
  const deferredSettlements = new Map() // trackerKey -> 待第三段收口后补发的结算负载
  const finalizedLaunches = new Set() // trackerKey -> 已完成第三段落盘的标记（防乱序）
  const settlementRetryTimers = new Map() // trackerKey -> 补结算退避定时器
  const inFlightSettlements = new Map() // trackerKey -> 当前在途串行结算 Promise
  const pendingAsyncEffects = new Set() // 等待 close()/drain() 排空的异步回调集合
  const activePollerTicks = new Set() // 正在运行的轮询探测 Promise
  const wokeManagedAttempts = new Set() // trackerKey -> 已完成最终唤醒（严格幂等去重）

  function trackAsyncEffect(promise) {
    if (!promise || typeof promise.then !== "function") return promise
    pendingAsyncEffects.add(promise)
    return promise.finally(() => {
      pendingAsyncEffects.delete(promise)
    })
  }

  function trackerKeyFor(projectRoot, taskId, attemptId) {
    let normRoot = typeof projectRoot === "string" && projectRoot ? path.resolve(projectRoot) : ""
    if (normRoot) {
      try { normRoot = realpathSync(normRoot) } catch { /* 路径已不可读时仍可按绝对路径去重 */ }
    }
    return `${normRoot}::${taskId ?? ""}::${attemptId ?? ""}`
  }

  function needsProgressProofForSession(sessionRef) {
    if (!sessionRef) return false
    const runner = findRunnerForSession(sessionRef)
    const platform = runner?.platform ?? sessionRef.platform ?? parseSessionKeyPlatform(sessionRef.sessionKey)
    return platform === "agy"
  }

  function isTurnProgressProven(baseline, obs) {
    if (!baseline || baseline.requireProgress !== true) return true
    if (baseline.unknown === true || !obs) return false
    const stepAdv = typeof obs.stepCount === "number" && Number.isFinite(obs.stepCount) && obs.stepCount > baseline.stepCount
    const asstAdv =
      typeof obs.assistantCount === "number" && Number.isFinite(obs.assistantCount) && obs.assistantCount > baseline.assistantCount
    return stepAdv || asstAdv
  }

  function attachRuntime(rt) {
    runtimeTools = rt
  }

  function orderedRunners() {
    const dsh = []
    const agy = []
    const dshPriority = (r) => (r.id === "dsh-local" ? 0 : r.id === "dsh-acp" ? 1 : 2)
    for (const r of runnerById.values()) {
      if (r.platform === "dsh") dsh.push(r)
      else agy.push(r)
    }
    dsh.sort((a, b) => dshPriority(a) - dshPriority(b))
    return [...dsh, ...agy]
  }

  function pickRunnerForModel(modelEntry) {
    if (platformForProvider(modelEntry.provider) === "agy") {
      const agy = runnerById.get("agy-conv") ?? [...runnerById.values()].find((r) => r.platform === "agy")
      if (!agy) {
        throw markConfirmedNotStarted(
          new StoreError("SIDECAR_UNAVAILABLE", "目标模型属于 AGY 平台，但未注册可用的 AGY Runner"),
        )
      }
      return agy
    }
    const dsh =
      runnerById.get("dsh-local") ??
      runnerById.get("dsh-acp") ??
      [...runnerById.values()].find((r) => r.platform === "dsh")
    if (!dsh) {
      throw markConfirmedNotStarted(
        new StoreError("DSH_OFFLINE", `模型 ${modelEntry.provider}/${modelEntry.model} 需要 DSH Runner，但未注册或离线`),
      )
    }
    return dsh
  }

  function findRunnerForSession(ref) {
    if (ref?.runner && runnerById.has(ref.runner)) {
      return runnerById.get(ref.runner)
    }
    const platform = ref?.platform ?? parseSessionKeyPlatform(ref?.sessionKey)
    if (platform === "agy") {
      return runnerById.get("agy-conv") ?? [...runnerById.values()].find((r) => r.platform === "agy") ?? null
    }
    if (platform === "dsh") {
      return (
        runnerById.get("dsh-local") ??
        runnerById.get("dsh-acp") ??
        [...runnerById.values()].find((r) => r.platform === "dsh") ??
        null
      )
    }
    return null
  }

  function recordManagedSession(sessionRef, meta = {}) {
    const normKey = normalizeSessionKey(sessionRef?.sessionKey)
    if (!normKey) return
    managedSessions.set(normKey, {
      mode: "managed",
      sessionKey: normKey,
      ...meta,
    })
  }

  function enrichManagedSessionRef(sessionRef, { runner, station, model }) {
    if (!sessionRef) return null
    const normKey = normalizeSessionKey(sessionRef.sessionKey)
    const modelObj = model && typeof model === "object"
      ? {
          provider: model.provider,
          model: model.model,
          ...(model.effort ? { effort: model.effort } : {}),
          ...(model.family ? { family: model.family } : {}),
        }
      : null
    return {
      ...sessionRef,
      ...(normKey ? { sessionKey: normKey } : {}),
      runner: sessionRef.runner ?? runner.id,
      platform: sessionRef.platform ?? runner.platform,
      mode: "managed",
      station,
      ...(modelObj ? { model: modelObj } : {}),
      status: "running",
    }
  }

  async function resolveLeadContext(req) {
    const direct = req?.leadContext
    if (direct && typeof direct.conversationId === "string" && direct.conversationId.trim()) {
      return { ...direct, conversationId: direct.conversationId.trim() }
    }
    if (typeof getLeadContext === "function") {
      const resolved = await Promise.resolve(getLeadContext(req))
      if (resolved && typeof resolved.conversationId === "string" && resolved.conversationId.trim()) {
        return { ...resolved, conversationId: resolved.conversationId.trim() }
      }
      if (resolved) return resolved
    }
    return {}
  }

  async function loadOptionalRoleRuleText(projectRoot, station) {
    const projectRulesDir = rulesDirs?.projectRulesDir ?? (
      projectRoot ? `${projectRoot.replace(/\/+$/, "")}/.team-work/rules` : null
    )
    if (!rulesDirs?.userRulesDir && !rulesDirs?.packageRulesDir && !projectRulesDir) return ""
    const relPaths = [`common/index.md`, `roles/${station}.md`]
    const blocks = []
    for (const rel of relPaths) {
      try {
        const res = await readMergedRuleText({
          userRulesDir: rulesDirs?.userRulesDir ?? null,
          packageRulesDir: rulesDirs?.packageRulesDir ?? null,
          projectRulesDir,
          relativePath: rel,
        })
        if (!res.text) continue
        const sec = parseRuleSections(res.text)
        const parts = ["规范", "红线", "建议"]
          .filter((k) => sec[k])
          .map((k) => `### ${k}\n${sec[k]}`)
        blocks.push(parts.length > 0 ? parts.join("\n\n") : res.text.trim())
      } catch {
        // 缺省或无效规则文件按契约静默跳过
      }
    }
    return blocks.filter(Boolean).join("\n\n")
  }

  async function buildOwnerPrompt(req, station, modelEntry, scoutHint) {
    const unit = req.unit
    const scopeStr = unit.writeScope.length > 0 ? unit.writeScope.join(", ") : "（只读，禁止修改文件）"
    const charterRel = await resolveOptionalCharterRelPath(req.projectRoot, req.taskId)
    const ctxStr = formatReferenceFilesSection(charterRel, unit.contextFiles, "- （无附加参考路径）")
    const dispatchFocus = typeof req.dispatchFocus === "string" ? req.dispatchFocus.trim() : ""
    const unitFocus = typeof unit.focus === "string" ? unit.focus.trim() : ""
    const focusLine = dispatchFocus && dispatchFocus !== unitFocus ? `- 本轮聚焦指令: ${dispatchFocus}` : ""
    const ruleText = await loadOptionalRoleRuleText(req.projectRoot, station)
    return [
      `你是本包的执行负责人（工位：${station}，模型：${distinctModelKey(modelEntry)}）。`,
      `- projectRoot: ${req.projectRoot}`,
      `- taskId: ${req.taskId}`,
      `- unitId: ${unit.id}（kind: ${unit.kind}）`,
      `- attemptId: ${req.attemptId}`,
      `- 可写范围 (writeScope): ${scopeStr}`,
      `- 任务目标: ${unit.title}${unit.focus ? ` — ${unit.focus}` : ""}`,
      focusLine,
      `参考文件（按需自行读取，不在派单内全量展开）:\n${ctxStr}`,
      MEMBER_PROGRESS_GUIDANCE,
      ruleText ? `执行规范:\n${ruleText}` : "",
      scoutHint,
      `交付约定：完成后必须调用 tw-submit 工具提交结果（传入 projectRoot="${req.projectRoot}", taskId="${req.taskId}", unitId="${unit.id}", status="completed"|"blocked", summary, ${unit.writeScope.length > 0 ? "changedFiles, " : ""}reportPath 或 reportMarkdown）。结束前绝不忘记调 tw-submit；tw-submit 返回成功即代表本轮已结束，后续由协调者接管，无需再发消息通知或重复汇报，直接停止工具调用并结束本轮。`,
    ]
      .filter(Boolean)
      .join("\n\n")
  }

  async function buildReviewPrompt(req, seat, modelEntry, scoutHint) {
    const ruleKey = isExpertMode(req.mode) ? "expert" : "reviewer"
    const ruleText = await loadOptionalRoleRuleText(req.projectRoot, ruleKey)
    const charterRel = await resolveOptionalCharterRelPath(req.projectRoot, req.taskId)
    const targetLines = (req.targetUnits ?? []).map((u) => {
      const snap = req.targets?.find((t) => t.unitId === u.id)
      const kind = u.kind ? `, kind=${u.kind}` : ""
      return `- unitId=${u.id} (deliveryId=${snap?.deliveryId ?? u.latestDeliveryId ?? "none"}${kind}): ${u.title}${u.latestSummary ? ` | ${UNIT_STATUS_SUMMARY_LABEL}: ${u.latestSummary}` : ""}`
    })
    const ctxStr = formatReferenceFilesSection(charterRel, req.contextFiles, "- （无额外附带文档）")
    const isSeatFollowup = Boolean(seat?.followupSession?.hostSessionId)
    let recentReportsSection = ""
    if (!isSeatFollowup && Array.isArray(req.recentReviewReports) && req.recentReviewReports.length > 0) {
      const reportLines = req.recentReviewReports.slice(0, 5).map((r) => {
        const units = Array.isArray(r.unitIds) && r.unitIds.length > 0 ? r.unitIds.join(", ") : "-"
        return `- [${r.reviewId}/${r.seatId}] verdict=${r.verdict ?? "unknown"} units=${units} reportPath=${r.reportPath}`
      })
      recentReportsSection = `近期历史审查报告路径索引（仅供冷启动参考，不是正式裁决对象）:\n${reportLines.join("\n")}`
    }
    return [
      `你是独立非作者审查席位（mode=${req.mode}，seatId=${seat.seatId}，模型=${distinctModelKey(modelEntry)}）。`,
      formatFinalScope(req),
      formatExpertWorkflowSection(req),
      `- projectRoot: ${req.projectRoot}`,
      `- taskId: ${req.taskId}`,
      `- reviewId: ${req.reviewId}`,
      req.nodeId ? `- 审查节点: ${req.nodeId}（拓扑节点标识；tw-submit 请传 reviewId，勿传 unitId）` : "",
      `- attemptId: ${seat.attemptId}`,
      req.focus ? `- 审查重点: ${req.focus}` : "",
      `审查目标包:\n${targetLines.join("\n") || "- （无执行交付目标，按本轮冻结的参考材料核验）"}`,
      `附加参考文档:\n${ctxStr}`,
      isExpertMode(req.mode) ? formatAdjudicationSection(req.adjudicationReports) : "",
      formatRecheckSection(req.recheckContext),
      recentReportsSection,
      MEMBER_PROGRESS_GUIDANCE,
      ruleText ? `审查规范:\n${ruleText}` : "",
      scoutHint,
      formatReviewSubmission(req),
    ]
      .filter(Boolean)
      .join("\n\n")
  }

  function stopSessionPoller(sessionKey, { expectedOwnerToken = null } = {}) {
    const norm = normalizeSessionKey(sessionKey)
    if (!norm) return
    const state = sessionPollers.get(norm)
    if (!state) return
    if (expectedOwnerToken !== null && expectedOwnerToken !== undefined && state.ownerToken !== expectedOwnerToken) {
      return
    }
    state.stopped = true
    if (state.timer) clearTimeout(state.timer)
    sessionPollers.delete(norm)
  }

  function hasActiveDirectBatches() {
    for (const b of directBatches.values()) {
      if (!b.finalized) return true
    }
    return false
  }

  function stopWatchdogIfIdle() {
    if (managedTrackers.size === 0 && !hasActiveDirectBatches() && watchdogTimer) {
      clearInterval(watchdogTimer)
      watchdogTimer = null
    }
  }

  function resolveEffectiveStallMs() {
    if (typeof stallMs === "function") {
      const val = Number(stallMs())
      if (Number.isFinite(val) && val > 0) return val
    }
    return typeof stallMs === "number" && Number.isFinite(stallMs) && stallMs > 0 ? stallMs : DEFAULT_STALL_MS
  }

  function resolveEffectiveAgyNotStartedMs() {
    const rawVal = typeof agyNotStartedTimeoutMs === "function" ? agyNotStartedTimeoutMs() : agyNotStartedTimeoutMs
    if (
      rawVal === null ||
      rawVal === undefined ||
      typeof rawVal === "boolean" ||
      (typeof rawVal === "string" && !rawVal.trim())
    ) {
      return DEFAULT_AGY_NOT_STARTED_MS
    }
    const raw = Number(rawVal)
    if (raw === 0) return 0
    if (Number.isFinite(raw) && raw > 0) {
      return Math.min(600_000, Math.max(5_000, raw))
    }
    return DEFAULT_AGY_NOT_STARTED_MS
  }

  async function captureAgyFollowupBaseline(runner, sessionRef) {
    if (runner?.platform !== "agy" || !sessionRef) {
      return { stepCount: 0, assistantCount: 0, unknown: false }
    }
    const obs = await runner.inspect(sessionRef).catch(() => null)
    if (
      !obs ||
      obs.state === "unknown" ||
      obs.state === "missing" ||
      typeof obs.stepCount !== "number" ||
      typeof obs.assistantCount !== "number"
    ) {
      return { stepCount: 0, assistantCount: 0, unknown: true }
    }
    return { stepCount: obs.stepCount, assistantCount: obs.assistantCount, unknown: false }
  }

  async function resolveTransportLostOutcome({ outcome, runner, sessionRef, isStale = null }) {
    if (
      outcome?.transportLost !== true ||
      outcome?.confirmedStopped === true ||
      outcome?.stillRunning === true ||
      closing ||
      runner?.id !== "dsh-acp" ||
      typeof runner?.inspect !== "function" ||
      !sessionRef?.hostSessionId
    ) {
      return outcome
    }
    if (typeof isStale === "function" && isStale()) return outcome
    let obs = null
    try {
      obs = await trackAsyncEffect(Promise.resolve().then(() => runner.inspect(sessionRef)))
    } catch {
      return outcome
    }
    if (closing) return outcome
    if (typeof isStale === "function" && isStale()) return outcome
    if (obs?.state === "running") {
      return {
        ...outcome,
        stillRunning: true,
        transportLost: false,
        error: null,
        lastText: outcome?.lastText || obs.lastReply || "",
      }
    }
    if (obs?.state === "stopped") {
      return {
        ...outcome,
        confirmedStopped: true,
        transportLost: false,
        error: null,
        lastText: outcome?.lastText || obs.lastReply || "",
      }
    }
    return outcome
  }

  async function revokeManagedSessionIfNeeded({ isFollowup, revokeKey, payload }) {
    if (!revokeKey) return
    if (!isFollowup) {
      managedSessions.delete(revokeKey)
    }
    if (onSessionRevoked) {
      await Promise.resolve()
        .then(() =>
          onSessionRevoked({
            mode: "managed",
            isFollowup: Boolean(isFollowup),
            ...payload,
            sessionKey: revokeKey,
          }),
        )
        .catch(() => {})
    }
  }

  function sanitizePreviewSnippet(text, maxBytes = 600) {
    if (typeof text !== "string" || !text.trim()) return ""
    const cleaned = redactSensitiveText(text).replace(/[\x00-\x1f\x7f]+/g, " ").trim()
    const buf = Buffer.from(cleaned, "utf8")
    if (buf.length <= maxBytes) return cleaned
    let end = Math.max(0, maxBytes - 3)
    while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1
    return buf.subarray(0, end).toString("utf8") + "..."
  }

  function ensureWatchdogStarted() {
    if (watchdogTimer || watchdogIntervalMs <= 0) return
    if (managedTrackers.size === 0 && !hasActiveDirectBatches()) return
    watchdogTimer = setInterval(() => {
      const now = Date.now()
      const currentStallMs = resolveEffectiveStallMs()
      for (const tr of managedTrackers.values()) {
        if (tr.stalledWarned) continue
        const idleMs = Math.max(0, now - tr.lastProgressAt)
        if (idleMs < currentStallMs) continue
        tr.stalledWarned = true
        void Promise.resolve(
          onWakeLead?.({
            event: "twr-attempt-stalled",
            projectRoot: tr.projectRoot,
            taskId: tr.taskId,
            attemptId: tr.attemptId,
            ...(tr.unitId && tr.reviewId ? { unitId: tr.unitId, reviewId: tr.reviewId, role: tr.role } : {}),
            sessionKey: tr.sessionKey,
            ...(tr.leadConversationId ? { conversationId: tr.leadConversationId } : {}),
            idleSec: Math.round(idleMs / 1000),
          }),
        ).catch(() => {})
      }
      for (const batch of directBatches.values()) {
        if (batch.finalized) continue
        for (const item of batch.items) {
          if (item.status !== "running" || item.stalledWarned) continue
          const idleMs = Math.max(0, now - item.lastProgressAt)
          if (idleMs < currentStallMs) continue
          item.stalledWarned = true
          void Promise.resolve(
            onWakeLead?.({
              event: "agent-batch-stalled",
              batchId: batch.batchId,
              projectRoot: batch.projectRoot,
              conversationId: batch.leadConversationId,
              sessionKey: item.sessionKey,
              idleSec: Math.round(idleMs / 1000),
            }),
          ).catch(() => {})
        }
      }
    }, watchdogIntervalMs)
    watchdogTimer.unref?.()
  }

  function clearRetryTimerForAttempt(tKey) {
    const oldTimer = settlementRetryTimers.get(tKey)
    if (oldTimer) {
      clearTimeout(oldTimer)
      settlementRetryTimers.delete(tKey)
    }
  }

  function scheduleManagedDeferredRetry(tKey, payload, { immediate = false } = {}) {
    if (wokeManagedAttempts.has(tKey)) return
    deferredSettlements.set(tKey, payload)
    if (closing) return
    clearRetryTimerForAttempt(tKey)
    const curRetry = payload.retryCount ?? 0
    const maxRetries = immediate ? 3 : 5
    if (curRetry >= maxRetries) return
    const delayMs = immediate ? 0 : Math.min(50 * (curRetry + 1), 250)
    const timer = setTimeout(() => {
      if (settlementRetryTimers.get(tKey) === timer) settlementRetryTimers.delete(tKey)
      if (closing || wokeManagedAttempts.has(tKey)) return
      const curPayload = deferredSettlements.get(tKey)
      if (!curPayload) return
      void settleManagedAttempt({ ...curPayload, retryCount: curRetry + 1 })
    }, delayMs)
    timer.unref?.()
    settlementRetryTimers.set(tKey, timer)
  }

  async function settleManagedAttempt({
    projectRoot,
    taskId,
    attemptId,
    unitId,
    reviewId,
    role,
    sessionKey,
    sessionRef = null,
    runner = null,
    leadConversationId = null,
    confirmedStopped = false,
    stillRunning = false,
    lastText = "",
    error = null,
    retryCount = 0,
  }) {
    const tKey = trackerKeyFor(projectRoot, taskId, attemptId)
    const trackerRef = managedTrackers.get(tKey)
    const effectiveLeadConvId = leadConversationId ?? trackerRef?.leadConversationId ?? null

    if (stillRunning === true) {
      // Promise 提前结束但宿主会话仍在场：保持 tracker 与原始 error/lastText 并无缝接管为轮询等待真实停写
      if (runner && sessionRef?.sessionKey && sessionPollers.get(normalizeSessionKey(sessionRef.sessionKey))?.ownerToken !== tKey) {
        const carryError = error ?? null
        const carryLastText = lastText ?? ""
        startSessionPollingLoop({
          sessionKey: sessionRef.sessionKey,
          sessionRef,
          runner,
          ownerToken: tKey,
          onObservedRunning:
            role === "owner"
              ? async () => {
                  await runtimeTools?.markAttemptObservedRunning?.(projectRoot, taskId, attemptId)?.catch?.(() => {})
                }
              : null,
          onProgressAdvance: () => {
            const tr = managedTrackers.get(tKey)
            if (tr) tr.lastProgressAt = Date.now()
          },
          onSettledCallback: async (outcome) => {
            await settleManagedAttempt({
              projectRoot,
              taskId,
              attemptId,
              unitId,
              reviewId,
              role,
              sessionKey: sessionRef.sessionKey,
              sessionRef,
              runner,
              leadConversationId: effectiveLeadConvId,
              confirmedStopped: outcome?.confirmedStopped === true,
              lastText: outcome?.lastText || carryLastText,
              error: carryError ?? outcome?.error ?? null,
            })
          },
        })
      }
      return
    }

    if (wokeManagedAttempts.has(tKey)) return

    const basePayload = {
      projectRoot,
      taskId,
      attemptId,
      unitId,
      reviewId,
      role,
      sessionKey,
      sessionRef,
      runner,
      leadConversationId: effectiveLeadConvId,
      confirmedStopped,
      lastText,
      error,
      retryCount,
    }

    // 按实例串行化补结算，防止退避定时器与主动 notifyLaunchFinalized 交叠并发重复唤醒
    const activeInFlight = inFlightSettlements.get(tKey)
    if (activeInFlight) {
      deferredSettlements.set(tKey, basePayload)
      await activeInFlight.catch(() => {})
      if (closing || wokeManagedAttempts.has(tKey) || !deferredSettlements.has(tKey)) return
      const nextPayload = deferredSettlements.get(tKey)
      return settleManagedAttempt(nextPayload)
    }

    const runPromise = (async () => {
      if (wokeManagedAttempts.has(tKey)) return
      if (sessionKey) stopSessionPoller(sessionKey, { expectedOwnerToken: tKey })

      if (confirmedStopped !== true) {
        let settlement = null
        if (runtimeTools && typeof runtimeTools.settleAttempt === "function") {
          try {
            settlement = await runtimeTools.settleAttempt(projectRoot, taskId, attemptId, {
              transportLost: true,
              lastText,
            })
          } catch (err) {
            logger?.info?.("twr-transport-lost-settle-failed", { attemptId, detail: err?.message ?? String(err) })
            scheduleManagedDeferredRetry(tKey, basePayload, { immediate: false })
            return
          }
        }
        if (settlement?.pendingLaunch === true) {
          scheduleManagedDeferredRetry(tKey, basePayload, { immediate: finalizedLaunches.has(tKey) })
          return
        }
        clearRetryTimerForAttempt(tKey)
        deferredSettlements.delete(tKey)
        finalizedLaunches.delete(tKey)
        managedTrackers.delete(tKey)
        stopWatchdogIfIdle()
        if (wokeManagedAttempts.has(tKey)) return
        wokeManagedAttempts.add(tKey)
        await Promise.resolve(
          onWakeLead?.({
            event: "twr-attempt-unobserved",
            projectRoot,
            taskId,
            attemptId,
            unitId: unitId ?? null,
            reviewId: reviewId ?? null,
            role,
            sessionKey: sessionKey ?? null,
            ...(effectiveLeadConvId ? { conversationId: effectiveLeadConvId } : {}),
            status: "failed",
            error: error ?? "通信中断或宿主状态未确认停写",
            settlement,
          }),
        ).catch(() => {})
        return
      }

      if (!runtimeTools || typeof runtimeTools.settleAttempt !== "function") {
        clearRetryTimerForAttempt(tKey)
        deferredSettlements.delete(tKey)
        finalizedLaunches.delete(tKey)
        managedTrackers.delete(tKey)
        stopWatchdogIfIdle()
        return
      }

      let settlement = null
      try {
        settlement = await runtimeTools.settleAttempt(projectRoot, taskId, attemptId, {
          exitedWithoutSubmit: true,
          lastText,
        })
      } catch (err) {
        logger?.info?.("twr-settle-attempt-failed", { attemptId, detail: err?.message ?? String(err) })
        scheduleManagedDeferredRetry(tKey, basePayload, { immediate: false })
        return
      }

      if (settlement?.settled !== true || settlement?.pendingLaunch === true) {
        scheduleManagedDeferredRetry(tKey, basePayload, { immediate: finalizedLaunches.has(tKey) })
        return
      }

      clearRetryTimerForAttempt(tKey)
      deferredSettlements.delete(tKey)
      finalizedLaunches.delete(tKey)
      managedTrackers.delete(tKey)
      stopWatchdogIfIdle()
      if (wokeManagedAttempts.has(tKey)) return
      wokeManagedAttempts.add(tKey)
      const submitted = settlement?.submitted === true
      const finalError =
        error ??
        (settlement?.code === "NO_SUBMISSION"
          ? "成员结束前未调用 tw-submit"
          : settlement?.seatFailed
            ? "审查席位失败退出"
            : null)
      const settledStatus =
        finalError || settlement?.code === "NO_SUBMISSION" || settlement?.seatFailed === true
          ? "failed"
          : "settled"
      const reportPath = settlement.reportPath
      await trackAsyncEffect(
        Promise.resolve(
          onWakeLead?.({
            event: "twr-attempt-settled",
            projectRoot,
            taskId,
            attemptId,
            unitId: unitId ?? null,
            reviewId: reviewId ?? null,
            role,
            sessionKey: sessionKey ?? null,
            ...(effectiveLeadConvId ? { conversationId: effectiveLeadConvId } : {}),
            status: settledStatus,
            submitted,
            ...(settlement?.verdict ? { verdict: settlement.verdict } : {}),
            ...(finalError ? { error: finalError } : {}),
            ...(typeof reportPath === "string" && reportPath ? { reportPath } : {}),
            settlement,
          }),
        ).catch(() => {}),
      )
    })()

    inFlightSettlements.set(tKey, runPromise)
    try {
      await runPromise
    } finally {
      if (inFlightSettlements.get(tKey) === runPromise) {
        inFlightSettlements.delete(tKey)
      }
    }
  }

  async function notifyLaunchFinalized(projectRoot, taskId, attemptId) {
    const tKey = trackerKeyFor(projectRoot, taskId, attemptId)
    finalizedLaunches.add(tKey)
    const pending = deferredSettlements.get(tKey)
    if (!pending) return { ok: true, triggered: false }
    // 成功落盘前保留 pending，只有 settleManagedAttempt 成功收敛才删除，防止补结算异常丢重试
    await settleManagedAttempt({ ...pending, retryCount: 0 })
    return { ok: true, triggered: !deferredSettlements.has(tKey) }
  }

  /** 接管由调用方核实的持久化受管轮次；同步占位，不替换任何现有会话轮询。 */
  function reattachManagedAttempt({
    projectRoot, taskId, attemptId, sessionKey, sessionRef, unitId, reviewId, role, leadConversationId,
    initialSawRunning = true, baselineStepCount = 0, baselineAssistantCount = 0, baselineUnknown = false,
  } = {}) {
    if (closing || !path.isAbsolute(projectRoot ?? "") || !taskId || !attemptId) return false
    const normKey = normalizeSessionKey(sessionKey)
    const platform = parseSessionKeyPlatform(normKey)
    const hostSessionId = platform && normKey.slice(normKey.indexOf(":") + 1)
    if (!hostSessionId) return false
    const tKey = trackerKeyFor(projectRoot, taskId, attemptId)
    if (managedTrackers.has(tKey) || wokeManagedAttempts.has(tKey) ||
        inFlightSettlements.has(tKey) || sessionPollers.has(normKey) || hasActiveDirectSession(normKey)) return false
    // 有些 Runner 只依赖原生回调，不会建立轮询器；同会话仍不能重复接管。
    for (const tracker of managedTrackers.values()) {
      if (normalizeSessionKey(tracker.sessionKey) === normKey) return false
    }

    const ref = { ...sessionRef, platform, sessionKey: normKey, hostSessionId: sessionRef?.hostSessionId ?? hostSessionId }
    const runner = findRunnerForSession(ref)
    if (!runner || runner.platform !== platform) return false
    const attempt = { projectRoot, taskId, attemptId, unitId, reviewId, role, sessionKey: normKey, leadConversationId }
    const tracker = { ...attempt, lastProgressAt: Date.now(), stalledWarned: false }
    managedTrackers.set(tKey, tracker)
    recordManagedSession(ref, { projectRoot, taskId, attemptId, unitId, role, runnerId: runner.id, platform })
    // 旧进程不会再发启动落盘回调；后续沿用正常结算及退避，不改运行时的租约判定。
    finalizedLaunches.add(tKey)
    ensureWatchdogStarted()
    startSessionPollingLoop({
      sessionKey: normKey,
      sessionRef: ref,
      runner,
      ownerToken: tKey,
      initialSawRunning,
      baselineStepCount,
      baselineAssistantCount,
      baselineUnknown,
      onObservedRunning: () => runtimeTools?.markAttemptObservedRunning?.(projectRoot, taskId, attemptId),
      onProgressAdvance: () => { tracker.lastProgressAt = Date.now() },
      onSettledCallback: (outcome) => settleManagedAttempt({
        ...attempt,
        confirmedStopped: outcome.confirmedStopped === true,
        lastText: outcome.lastText ?? "",
        error: outcome.error ?? null,
      }),
    })
    return true
  }

  /** 启动恢复只探查无人接管的直派记录，不能收口本进程正在处理的轮次。 */
  function hasActiveDirectSession(sessionKey) {
    const key = normalizeSessionKey(sessionKey)
    const status = directSessions.get(key)?.item?.status
    return status === "running" || status === "cancelling"
  }

  function startSessionPollingLoop({
    sessionKey,
    sessionRef,
    runner,
    ownerToken = null,
    baselineStepCount = 0,
    baselineAssistantCount = 0,
    baselineUnknown = false,
    initialSawRunning = false,
    initialStepCount = null,
    initialTurnStartedAt = null,
    pendingError = null,
    pendingLastText = "",
    onObservedRunning = null,
    onProgressAdvance = null,
    onSettledCallback,
  }) {
    const normKey = normalizeSessionKey(sessionKey)
    if (!normKey) return
    stopSessionPoller(normKey)

    const isAgy = runner.platform === "agy"
    const state = {
      ownerToken,
      baselineStepCount,
      baselineAssistantCount,
      baselineUnknown,
      pendingError,
      pendingLastText,
      stopped: false,
      inFlightTickPromise: null,
      timer: null,
      polls: 0,
      consecutiveErrors: 0,
      sawRunning: Boolean(initialSawRunning),
      stepCount: typeof initialStepCount === "number" ? initialStepCount : baselineStepCount,
      lastActivity: "",
      turnStartedAt: typeof initialTurnStartedAt === "number" ? initialTurnStartedAt : Date.now(),
      async tick() {
        if (state.inFlightTickPromise) {
          // 严格单飞：同一轮询器同一时刻仅允许一个在途探查，防止并发交叠产生乱序旧快照
          return state.inFlightTickPromise
        }
        const runTick = (async () => {
          if (state.stopped || closing || sessionPollers.get(normKey) !== state) return
          state.polls += 1
          const sawRunningBeforeInspect = state.sawRunning
          try {
            const obs = await runner.inspect(sessionRef)
            if (state.stopped || closing || sessionPollers.get(normKey) !== state) return
            if (state.sawRunning !== sawRunningBeforeInspect) {
              // 探查窗口期间 sawRunning 状态被外部改变，废弃可能已过时的旧探查
              state.scheduleNext()
              return
            }
            if (!obs || obs.state === "unknown") {
              throw new Error("宿主会话状态未知")
            }
            state.consecutiveErrors = 0

            if (obs.state === "missing") {
              if (state.sawRunning || Date.now() - state.turnStartedAt >= resolveEffectiveAgyNotStartedMs()) {
                stopSessionPoller(normKey, { expectedOwnerToken: state.ownerToken })
                await onSettledCallback({
                  confirmedStopped: false,
                  status: "failed",
                  error: `${runner.platform.toUpperCase()}_SESSION_MISSING: 对话已不存在`,
                  lastText: obs.lastReply ?? "",
                })
                return
              }
              state.scheduleNext()
              return
            }

            if (obs.state === "error") {
              stopSessionPoller(normKey, { expectedOwnerToken: state.ownerToken })
              await onSettledCallback({
                confirmedStopped: false,
                status: "failed",
                error: `${runner.platform.toUpperCase()}_TURN_ERROR: ${obs.error || obs.lastActivity || "宿主回合执行报错"}`,
                lastText: obs.lastReply ?? "",
              })
              return
            }

            if (obs.state === "running" || obs.runState === "RUN_STATE_RUNNING") {
              const wasRunning = state.sawRunning
              state.sawRunning = true
              if (!wasRunning && typeof onObservedRunning === "function") {
                try {
                  await Promise.resolve(onObservedRunning(obs))
                } catch {}
              }
            }

            const stepAdvanced = typeof obs.stepCount === "number" && obs.stepCount > state.stepCount
            const activityChanged = Boolean(obs.lastActivity && obs.lastActivity !== state.lastActivity)
            if (typeof obs.stepCount === "number") state.stepCount = obs.stepCount
            if (obs.lastActivity) state.lastActivity = obs.lastActivity
            if (stepAdvanced || activityChanged) {
              await onProgressAdvance?.(obs)
            }

            if (!isAgy) {
              if (obs.state === "stopped") {
                stopSessionPoller(normKey, { expectedOwnerToken: state.ownerToken })
                await onSettledCallback({
                  confirmedStopped: true,
                  status: "done",
                  lastText: obs.lastReply ?? "",
                })
                return
              }
              state.scheduleNext()
              return
            }

            const isIdle = obs.state === "stopped"
            const hasAssistantAdvance =
              !baselineUnknown && obs.assistantCount !== undefined && Number(obs.assistantCount) > baselineAssistantCount
            // 首轮 USER_INPUT 本身会让 stepCount 变为 baseline + 1，单独 +1 不能代表模型已运行并产出
            const hasStepAdvance = !baselineUnknown && obs.stepCount !== undefined && Number(obs.stepCount) >= baselineStepCount + 2

            if (isIdle && (state.sawRunning || hasAssistantAdvance || hasStepAdvance)) {
              stopSessionPoller(normKey, { expectedOwnerToken: state.ownerToken })
              await onSettledCallback({
                confirmedStopped: true,
                status: "done",
                lastText: obs.lastReply ?? "",
                lastReplyPreview: obs.lastReplyPreview ?? "",
                stepCount: obs.stepCount,
                lastActivity: obs.lastActivity || "已完成",
              })
              return
            }

            const noProgress = !state.sawRunning && !hasAssistantAdvance && !hasStepAdvance
            if (noProgress && Date.now() - state.turnStartedAt >= resolveEffectiveAgyNotStartedMs()) {
              stopSessionPoller(normKey, { expectedOwnerToken: state.ownerToken })
              await onSettledCallback({
                confirmedStopped: false,
                status: "failed",
                error: "AGY_TURN_NOT_STARTED: 超过等待上限仍未观测到执行启动",
                lastText: obs.lastReply ?? "",
              })
              return
            }
          } catch (err) {
            if (state.stopped || closing || sessionPollers.get(normKey) !== state) return
            state.consecutiveErrors += 1
            if (state.consecutiveErrors >= 5) {
              stopSessionPoller(normKey, { expectedOwnerToken: state.ownerToken })
              await onSettledCallback({
                confirmedStopped: false,
                status: "failed",
                error: `${runner.platform.toUpperCase()}_STATUS_ERROR: ${err?.message ?? String(err)}`,
              })
              return
            }
          }
          state.scheduleNext()
        })()
        state.inFlightTickPromise = runTick
        activePollerTicks.add(runTick)
        try {
          await runTick
        } finally {
          activePollerTicks.delete(runTick)
          if (state.inFlightTickPromise === runTick) {
            state.inFlightTickPromise = null
          }
        }
      },
      scheduleNext() {
        if (state.stopped || closing || sessionPollers.get(normKey) !== state) return
        const delay = state.polls < 5 ? pollInitialMs : pollBackoffMs
        state.timer = setTimeout(() => {
          void state.tick()
        }, delay)
        state.timer.unref?.()
      },
    }
    sessionPollers.set(normKey, state)
    state.scheduleNext()
  }

  async function readRoster({ forceRefresh = false } = {}) {
    const runnerList = orderedRunners()
    const results = await Promise.allSettled(runnerList.map((r) => r.readStations({ forceRefresh })))

    const mergedStations = Object.fromEntries(STATION_KEYS.map((k) => [k, []]))
    const seenByStation = Object.fromEntries(STATION_KEYS.map((k) => [k, new Set()]))
    const mergedModels = []
    const seenModels = new Set()
    const distinctModels = new Set()
    const runnersSummary = {}
    const warnings = []

    for (let i = 0; i < runnerList.length; i += 1) {
      const r = runnerList[i]
      const res = results[i]
      if (res.status === "rejected") {
        const err = res.reason
        if (!RECOVERABLE_READ_ERROR_CODES.has(err?.code)) {
          throw err
        }
        const message = err?.message ?? String(err)
        runnersSummary[r.id] = { connected: false, platform: r.platform, warning: message }
        warnings.push(`${r.id}: ${message}`)
        continue
      }

      const data = res.value ?? {}
      const connected = data.connected !== false
      runnersSummary[r.id] = {
        connected,
        platform: r.platform,
        profile: data.profile ?? "default",
        ...(data.warning ? { warning: data.warning } : {}),
      }
      if (data.warning) warnings.push(`${r.id}: ${data.warning}`)
      if (!connected) {
        // 离线或不可达的宿主仅写入告警，绝不把未证实本地配置混入在线目录与活跃花名册
        continue
      }

      for (const sKey of STATION_KEYS) {
        const list = Array.isArray(data.stations?.[sKey]) ? data.stations[sKey] : []
        for (const entry of list) {
          const sk = modelSpecKey(entry)
          if (!seenByStation[sKey].has(sk)) {
            seenByStation[sKey].add(sk)
            mergedStations[sKey].push(entry)
          }
          if (PRIMARY_STATIONS.includes(sKey)) {
            distinctModels.add(distinctModelKey(entry))
          }
          const mk = `${r.id}|${distinctModelKey(entry)}`
          if (!seenModels.has(mk)) {
            seenModels.add(mk)
            mergedModels.push({
              provider: entry.provider,
              model: entry.model,
              family: entry.family ?? deriveModelFamily(entry.model),
              runner: r.id,
            })
          }
        }
      }

      for (const m of data.models ?? []) {
        const provider = String(m.provider ?? "").trim()
        const model = String(m.model ?? "").trim()
        if (!provider || !model) continue
        const normalized = {
          provider,
          model,
          family: m.family ? String(m.family).trim().toLowerCase() : deriveModelFamily(model),
          runner: m.runner ?? r.id,
        }
        const mk = `${normalized.runner}|${distinctModelKey(normalized)}`
        if (!seenModels.has(mk)) {
          seenModels.add(mk)
          mergedModels.push(normalized)
        }
      }
    }

    const compactStations = {}
    for (const sKey of STATION_KEYS) {
      if (mergedStations[sKey].length > 0) compactStations[sKey] = mergedStations[sKey]
    }

    return {
      stations: compactStations,
      models: mergedModels,
      runners: runnersSummary,
      warnings,
      hasExplicitReviewer: Boolean(compactStations.reviewer?.length > 0),
      hasExplicitExpert: Boolean(compactStations.expert?.length > 0),
      distinctModelCount: distinctModels.size,
    }
  }

  function resolveOwnerSelection(req, roster) {
    const existingModelRaw = req.followupSession?.modelSpec ?? req.followupSession?.model ?? null
    const existingModel = existingModelRaw ? parseModelSpecifier(existingModelRaw) : null

    if (req.modelOverride) {
      const overrideModel = parseModelSpecifier(req.modelOverride)
      if (existingModel && modelSpecKey(overrideModel) !== modelSpecKey(existingModel)) {
        throw markConfirmedNotStarted(
          new StoreError(
            "FOLLOWUP_MODEL_MISMATCH",
            `同会话续派不允许切换模型：原会话使用 ${distinctModelKey(existingModel)}，收到 ${distinctModelKey(overrideModel)}；如需换模请新派会话`,
          ),
        )
      }
      const station = req.station?.trim() || req.followupSession?.station || defaultStationForKind(req.unit?.kind)
      return { station, model: existingModel ?? overrideModel, existingModel }
    }
    if (req.followupSession?.hostSessionId && existingModel) {
      const station = req.station?.trim() || req.followupSession.station || defaultStationForKind(req.unit?.kind)
      return { station, model: existingModel, existingModel }
    }
    const station = req.station?.trim() || defaultStationForKind(req.unit?.kind)
    let candidates = roster.stations?.[station] ?? []
    if (candidates.length === 0 && FALLBACK_ELIGIBLE_STATIONS.has(station)) {
      candidates = roster.stations?.default ?? []
    }
    if (!Array.isArray(candidates) || candidates.length === 0) {
      throw markConfirmedNotStarted(
        new StoreError(
          "MODEL_UNRESOLVED",
          `工位 "${station}" 及回落槽 "default" 均未配置可用模型；请在插件配置补充，或传 modelOverride 显式指定`,
          [{ station, availableModels: roster.models }],
        ),
      )
    }
    return { station, model: candidates[0], existingModel: null }
  }

  async function launchOwner(req) {
    let station
    let model
    let existingModel = null
    let runner
    let prompt
    let leadContext
    const isFollowup = Boolean(req.followupSession?.hostSessionId)
    const prevAttemptId = req.prevAttemptId ?? req.followupSession?.attemptId ?? null

    try {
      const roster = await readRoster()
      ;({ station, model, existingModel } = resolveOwnerSelection(req, roster))
      runner = isFollowup && req.followupSession?.runner && runnerById.has(req.followupSession.runner)
        ? runnerById.get(req.followupSession.runner)
        : pickRunnerForModel(model)
      leadContext = await resolveLeadContext(req)
      const scoutHint = buildScoutSubagentHint({ roster, platform: runner.platform, station })
      prompt = await buildOwnerPrompt(req, station, model, scoutHint)
    } catch (err) {
      throw markConfirmedNotStarted(err)
    }

    const title = `${req.unit.kind}·${station} @${req.unit.id} #${req.taskId}`
    const tKey = trackerKeyFor(req.projectRoot, req.taskId, req.attemptId)
    clearRetryTimerForAttempt(tKey)
    finalizedLaunches.delete(tKey)
    deferredSettlements.delete(tKey)
    wokeManagedAttempts.delete(tKey)
    const frozenLeadConvId = leadContext?.conversationId ?? null
    let boundRef = req.followupSession ? enrichManagedSessionRef(req.followupSession, { runner, station, model }) : null
    let boundConfirmed = false
    let emittedBoundKey = null

    async function notifySessionBoundOnce(ref) {
      if (!onSessionBound || !ref?.sessionKey) return
      const normKey = normalizeSessionKey(ref.sessionKey)
      if (!normKey || emittedBoundKey === normKey) return
      emittedBoundKey = normKey
      await Promise.resolve().then(() =>
        onSessionBound({
          mode: "managed",
          role: "owner",
          projectRoot: req.projectRoot,
          taskId: req.taskId,
          unitId: req.unit.id,
          attemptId: req.attemptId,
          station,
          runnerId: runner.id,
          platform: runner.platform,
          sessionKey: normKey,
          hostSessionId: ref.hostSessionId,
          model: distinctModelKey(model),
          title,
          leadConversationId: frozenLeadConvId,
        }),
      )
    }

    managedTrackers.set(tKey, {
      projectRoot: req.projectRoot,
      taskId: req.taskId,
      attemptId: req.attemptId,
      sessionKey: boundRef?.sessionKey ?? null,
      leadConversationId: frozenLeadConvId,
      startedAtMs: Date.now(),
      lastProgressAt: Date.now(),
      stalledWarned: false,
      title,
      platform: runner.platform,
    })
    ensureWatchdogStarted()

    const agyBaseline = isFollowup
      ? await captureAgyFollowupBaseline(runner, req.followupSession)
      : { stepCount: 0, assistantCount: 0, unknown: false }

    let receipt
    try {
      receipt = await runner.launch({
        mode: isFollowup ? "followup" : "new",
        attemptId: req.attemptId,
        ...(isFollowup ? { sessionRef: req.followupSession } : {}),
        projectRoot: req.projectRoot,
        leadContext,
        model,
        title,
        prompt,
        onBound: async (sessionRef) => {
          const enriched = enrichManagedSessionRef(sessionRef, { runner, station, model })
          boundRef = enriched
          const tracker = managedTrackers.get(tKey)
          if (tracker) tracker.sessionKey = enriched.sessionKey
          await req.onBound({ sessionKey: enriched.sessionKey, session: enriched })
          boundConfirmed = true
          recordManagedSession(enriched, {
            projectRoot: req.projectRoot,
            taskId: req.taskId,
            attemptId: req.attemptId,
            unitId: req.unit.id,
            role: "owner",
            runnerId: runner.id,
            platform: runner.platform,
          })
          await notifySessionBoundOnce(enriched)
        },
        onProgress: (ev) => {
          const tracker = managedTrackers.get(tKey)
          if (tracker) tracker.lastProgressAt = Date.now()
          onProgress?.({ attemptId: req.attemptId, taskId: req.taskId, unitId: req.unit.id, sessionKey: boundRef?.sessionKey ?? null, hostSessionId: boundRef?.hostSessionId ?? null, ...ev })
        },
        onSettled: async (outcome) => {
          const resolvedOutcome = await resolveTransportLostOutcome({ outcome, runner, sessionRef: boundRef })
          await settleManagedAttempt({
            projectRoot: req.projectRoot,
            taskId: req.taskId,
            attemptId: req.attemptId,
            unitId: req.unit.id,
            role: "owner",
            sessionKey: boundRef?.sessionKey ?? null,
            sessionRef: boundRef,
            runner,
            leadConversationId: frozenLeadConvId,
            confirmedStopped: resolvedOutcome?.confirmedStopped === true,
            stillRunning: resolvedOutcome?.stillRunning === true,
            lastText: resolvedOutcome?.lastText ?? "",
            error: resolvedOutcome?.error ?? null,
          })
        },
      })
    } catch (err) {
      managedTrackers.delete(tKey)
      stopWatchdogIfIdle()
      if (runner?.platform === "agy" && isFollowup && err && typeof err === "object") {
        err.inspectBaseline = { ...agyBaseline, requireProgress: true }
      }
      if (err?.confirmedNotStarted === true) {
        const revokeKey = emittedBoundKey ?? (boundConfirmed ? normalizeSessionKey(boundRef?.sessionKey) : null)
        await revokeManagedSessionIfNeeded({
          isFollowup,
          revokeKey,
          payload: {
            projectRoot: req.projectRoot,
            taskId: req.taskId,
            unitId: req.unit.id,
            attemptId: req.attemptId,
            ...(prevAttemptId ? { prevAttemptId } : {}),
          },
        })
      } else if (boundConfirmed && boundRef?.sessionKey) {
        recordManagedSession(boundRef, {
          projectRoot: req.projectRoot,
          taskId: req.taskId,
          attemptId: req.attemptId,
          unitId: req.unit.id,
          role: "owner",
          runnerId: runner.id,
          platform: runner.platform,
        })
      }
      throw err
    }

    const effectiveReceiptModel = isFollowup && !req.modelOverride ? (existingModel ?? model) : model
    const ownerBaselinePayload =
      runner?.platform === "agy" && isFollowup ? { inspectBaseline: { ...agyBaseline, requireProgress: true } } : {}

    if (receipt?.outcome !== "accepted") {
      managedTrackers.delete(tKey)
      stopWatchdogIfIdle()
      const unacceptedRef = receipt?.session
        ? enrichManagedSessionRef(receipt.session, { runner, station, model })
        : receipt?.sessionKey
          ? enrichManagedSessionRef({ sessionKey: receipt.sessionKey, hostSessionId: receipt.sessionKey }, { runner, station, model })
          : null
      if (receipt?.outcome === "rejected" && receipt?.confirmedNotStarted === true) {
        const revokeKey =
          emittedBoundKey ??
          (boundConfirmed ? normalizeSessionKey(boundRef?.sessionKey) : null) ??
          normalizeSessionKey(unacceptedRef?.sessionKey)
        await revokeManagedSessionIfNeeded({
          isFollowup,
          revokeKey,
          payload: {
            projectRoot: req.projectRoot,
            taskId: req.taskId,
            unitId: req.unit.id,
            attemptId: req.attemptId,
            ...(prevAttemptId ? { prevAttemptId } : {}),
          },
        })
      } else if (unacceptedRef?.sessionKey) {
        recordManagedSession(unacceptedRef, {
          projectRoot: req.projectRoot,
          taskId: req.taskId,
          attemptId: req.attemptId,
          unitId: req.unit.id,
          role: "owner",
          runnerId: runner.id,
          platform: runner.platform,
        })
      }
      return {
        outcome: receipt?.outcome ?? "unknown",
        ...(unacceptedRef?.sessionKey ? { sessionKey: unacceptedRef.sessionKey } : {}),
        ...(unacceptedRef ? { session: unacceptedRef } : {}),
        ...(receipt?.confirmedNotStarted ? { confirmedNotStarted: true } : {}),
        ...(receipt?.error ? { error: receipt.error } : {}),
        ...(effectiveReceiptModel ? { model: effectiveReceiptModel } : {}),
        ...ownerBaselinePayload,
      }
    }

    const activeRef = enrichManagedSessionRef(
      receipt.session ?? boundRef ?? { sessionKey: receipt.sessionKey, hostSessionId: receipt.sessionKey },
      { runner, station, model },
    )
    if (activeRef?.sessionKey) {
      recordManagedSession(activeRef, {
        projectRoot: req.projectRoot,
        taskId: req.taskId,
        attemptId: req.attemptId,
        unitId: req.unit.id,
        role: "owner",
        runnerId: runner.id,
        platform: runner.platform,
      })
      await notifySessionBoundOnce(activeRef)
      if (runner.platform === "agy" || receipt.needsPolling === true) {
        startSessionPollingLoop({
          sessionKey: activeRef.sessionKey,
          sessionRef: activeRef,
          runner,
          ownerToken: tKey,
          baselineStepCount: agyBaseline.stepCount,
          baselineAssistantCount: agyBaseline.assistantCount,
          baselineUnknown: agyBaseline.unknown,
          onObservedRunning: async () => {
            await runtimeTools?.markAttemptObservedRunning?.(req.projectRoot, req.taskId, req.attemptId)?.catch?.(() => {})
          },
          onProgressAdvance: () => {
            const tr = managedTrackers.get(tKey)
            if (tr) tr.lastProgressAt = Date.now()
          },
          onSettledCallback: async (outcome) => {
            await settleManagedAttempt({
              projectRoot: req.projectRoot,
              taskId: req.taskId,
              attemptId: req.attemptId,
              unitId: req.unit.id,
              role: "owner",
              sessionKey: activeRef.sessionKey,
              leadConversationId: frozenLeadConvId,
              confirmedStopped: outcome?.confirmedStopped === true,
              lastText: outcome?.lastText ?? "",
              error: outcome?.error ?? null,
            })
          },
        })
      }
    }

    return {
      outcome: "accepted",
      sessionKey: activeRef.sessionKey,
      session: activeRef,
      ...(effectiveReceiptModel ? { model: effectiveReceiptModel } : {}),
      ...ownerBaselinePayload,
    }
  }

  function resolveReviewModels(req, roster) {
    const expert = isExpertMode(req.mode)
    const stationList = Array.isArray(req.stations) && req.stations.length > 0
      ? req.stations
      : [expert ? "expert" : "reviewer"]
    const pool = []
    const seen = new Set()
    for (const s of stationList) {
      for (const cand of roster.stations?.[s] ?? []) {
        const k = modelSpecKey(cand)
        if (!seen.has(k)) {
          seen.add(k)
          pool.push(cand)
        }
      }
    }
    if (pool.length === 0) {
      throw markConfirmedNotStarted(
        new StoreError(
          "MODEL_UNRESOLVED",
          `审查工位 (${stationList.join(", ")}) 未配置可用模型，请在配置中补全或显式传 models 参数`,
          [{ stations: stationList, availableModels: roster.models }],
        ),
      )
    }
    const seatCount = Math.max(1, req.seats?.length ?? 1)
    if (expert) {
      return Array.from({ length: seatCount }, (_, idx) => pool[idx % pool.length])
    }
    return pickHeterogeneousReviewModels(pool, seatCount, req.targetUnits ?? [], roster)
  }

  async function launchReviewSeats(req) {
    const seats = req.seats ?? []
    const nodeIdentity = req.nodeId ? { unitId: req.nodeId } : {}
    let roster
    let leadContext
    const seatModelPlan = new Array(seats.length).fill(null)
    try {
      roster = await readRoster()
      const explicitModels = Array.isArray(req.models) && req.models.length > 0
        ? req.models.map((m) => parseModelSpecifier(m)).filter(Boolean)
        : null
      if (Array.isArray(req.models) && req.models.length > 0 && explicitModels.length === 0) {
        throw new StoreError("INVALID_PARAMS", "models 参数至少需要提供一个有效的模型规格")
      }
      const newSeatIndices = []
      const newSeats = []
      for (let i = 0; i < seats.length; i += 1) {
        const seat = seats[i]
        if (seat?.followupSession?.hostSessionId) {
          const existingRaw = seat.followupSession.modelSpec ?? seat.followupSession.model ?? null
          const existingModel = existingRaw ? parseModelSpecifier(existingRaw) : null
          const overrideModel = explicitModels ? explicitModels[i % explicitModels.length] : null
          if (overrideModel && existingModel && modelSpecKey(overrideModel) !== modelSpecKey(existingModel)) {
            throw new StoreError(
              "FOLLOWUP_MODEL_MISMATCH",
              `复审同会话续派不允许切换模型：席位 ${seat.seatId} 原使用 ${distinctModelKey(existingModel)}，收到 ${distinctModelKey(overrideModel)}；如需换模请新开审查席位`,
            )
          }
          seatModelPlan[i] = existingModel ?? overrideModel ?? null
        } else {
          newSeatIndices.push(i)
          newSeats.push(seat)
        }
      }
      if (newSeats.length > 0) {
        const newSeatModels = explicitModels ?? resolveReviewModels({ ...req, seats: newSeats }, roster)
        for (let j = 0; j < newSeatIndices.length; j += 1) {
          seatModelPlan[newSeatIndices[j]] = newSeatModels[j % newSeatModels.length]
        }
      }
      leadContext = await resolveLeadContext(req)
    } catch (err) {
      throw markConfirmedNotStarted(err)
    }
    const role = isExpertMode(req.mode) ? "expert" : "reviewer"
    const stationName = role

    const frozenReviewLeadConvId = leadContext?.conversationId ?? null

    return runWithConcurrency(seats, launchConcurrency, async (seat, idx) => {
      const attemptMeta = {
        projectRoot: req.projectRoot,
        taskId: req.taskId,
        attemptId: seat.attemptId,
        ...nodeIdentity,
        reviewId: req.reviewId,
        role,
      }
      const isSeatFollowup = Boolean(seat?.followupSession?.hostSessionId)
      const seatPrevAttemptId = seat?.prevAttemptId ?? seat?.followupSession?.prevAttemptId ?? seat?.followupSession?.attemptId ?? null
      const model = seatModelPlan[idx] ?? null
      let runner
      if (isSeatFollowup) {
        runner = findRunnerForSession(seat.followupSession)
        if (!runner) {
          return {
            seatId: seat.seatId,
            attemptId: seat.attemptId,
            outcome: "rejected",
            confirmedNotStarted: true,
            error: `找不到审查续派会话 ${seat.followupSession.sessionKey ?? seat.followupSession.hostSessionId} 对应的在线 Runner`,
            ...(model ? { model } : {}),
          }
        }
      } else {
        try {
          runner = pickRunnerForModel(model)
        } catch (err) {
          return {
            seatId: seat.seatId,
            attemptId: seat.attemptId,
            outcome: "rejected",
            confirmedNotStarted: true,
            error: err.message,
            model,
          }
        }
      }

      let prompt
      try {
        const scoutHint = buildScoutSubagentHint({ roster, platform: runner.platform, station: stationName })
        prompt = await buildReviewPrompt(req, seat, model, scoutHint)
      } catch (err) {
        throw markConfirmedNotStarted(err)
      }
      const title = `review·${req.mode} (${seat.seatId}) #${req.taskId}`
      const tKey = trackerKeyFor(req.projectRoot, req.taskId, seat.attemptId)
      clearRetryTimerForAttempt(tKey)
      finalizedLaunches.delete(tKey)
      deferredSettlements.delete(tKey)
      wokeManagedAttempts.delete(tKey)
      let boundRef = isSeatFollowup
        ? enrichManagedSessionRef(seat.followupSession, { runner, station: stationName, model })
        : null
      let boundConfirmed = false
      let emittedSeatBoundKey = null

      async function notifySeatSessionBoundOnce(ref) {
        if (!onSessionBound || !ref?.sessionKey) return
        const normKey = normalizeSessionKey(ref.sessionKey)
        if (!normKey || emittedSeatBoundKey === normKey) return
        emittedSeatBoundKey = normKey
        await Promise.resolve().then(() =>
          onSessionBound({
            mode: "managed",
            ...attemptMeta,
            seatId: seat.seatId,
            station: stationName,
            runnerId: runner.id,
            platform: runner.platform,
            sessionKey: normKey,
            hostSessionId: ref.hostSessionId,
            model: distinctModelKey(model),
            title,
            leadConversationId: frozenReviewLeadConvId,
          }),
        )
      }

      managedTrackers.set(tKey, {
        ...attemptMeta,
        sessionKey: boundRef?.sessionKey ?? null,
        leadConversationId: frozenReviewLeadConvId,
        startedAtMs: Date.now(),
        lastProgressAt: Date.now(),
        stalledWarned: false,
        title,
        platform: runner.platform,
      })
      ensureWatchdogStarted()

      const agyBaseline = isSeatFollowup
        ? await captureAgyFollowupBaseline(runner, seat.followupSession)
        : { stepCount: 0, assistantCount: 0, unknown: false }
      const seatBaselinePayload =
        runner?.platform === "agy" && isSeatFollowup ? { inspectBaseline: { ...agyBaseline, requireProgress: true } } : {}

      try {
        const receipt = await runner.launch({
          mode: isSeatFollowup ? "followup" : "new",
          attemptId: seat.attemptId,
          ...(isSeatFollowup ? { sessionRef: seat.followupSession } : {}),
          projectRoot: req.projectRoot,
          leadContext,
          model,
          title,
          prompt,
          onBound: async (sessionRef) => {
            const enriched = enrichManagedSessionRef(sessionRef, { runner, station: stationName, model })
            boundRef = enriched
            const tr = managedTrackers.get(tKey)
            if (tr) tr.sessionKey = enriched.sessionKey
            await req.onBound({ attemptId: seat.attemptId, ...nodeIdentity, sessionKey: enriched.sessionKey, session: enriched })
            boundConfirmed = true
            recordManagedSession(enriched, {
              ...attemptMeta,
              runnerId: runner.id,
              platform: runner.platform,
            })
            await notifySeatSessionBoundOnce(enriched)
          },
          onProgress: (ev) => {
            const tr = managedTrackers.get(tKey)
            if (tr) tr.lastProgressAt = Date.now()
            onProgress?.({ attemptId: seat.attemptId, reviewId: req.reviewId, seatId: seat.seatId, sessionKey: boundRef?.sessionKey ?? null, hostSessionId: boundRef?.hostSessionId ?? null, ...ev })
          },
          onSettled: async (outcome) => {
            const resolvedOutcome = await resolveTransportLostOutcome({ outcome, runner, sessionRef: boundRef })
            await settleManagedAttempt({
              ...attemptMeta,
              sessionKey: boundRef?.sessionKey ?? null,
              sessionRef: boundRef,
              runner,
              leadConversationId: frozenReviewLeadConvId,
              confirmedStopped: resolvedOutcome?.confirmedStopped === true,
              stillRunning: resolvedOutcome?.stillRunning === true,
              lastText: resolvedOutcome?.lastText ?? "",
              error: resolvedOutcome?.error ?? null,
            })
          },
        })

        if (receipt?.outcome !== "accepted") {
          managedTrackers.delete(tKey)
          stopWatchdogIfIdle()
          const unacceptedRef = receipt?.session
            ? enrichManagedSessionRef(receipt.session, { runner, station: stationName, model })
            : receipt?.sessionKey
              ? enrichManagedSessionRef({ sessionKey: receipt.sessionKey, hostSessionId: receipt.sessionKey }, { runner, station: stationName, model })
              : null
          if (receipt?.outcome === "rejected" && receipt?.confirmedNotStarted === true) {
            const revokeKey =
              emittedSeatBoundKey ??
              (boundConfirmed ? normalizeSessionKey(boundRef?.sessionKey) : null) ??
              normalizeSessionKey(unacceptedRef?.sessionKey)
            await revokeManagedSessionIfNeeded({
              isFollowup: isSeatFollowup,
              revokeKey,
              payload: {
                projectRoot: req.projectRoot,
                taskId: req.taskId,
                reviewId: req.reviewId,
                attemptId: seat.attemptId,
                prevAttemptId: seatPrevAttemptId,
              },
            })
          } else if (unacceptedRef?.sessionKey) {
            recordManagedSession(unacceptedRef, {
              ...attemptMeta,
              runnerId: runner.id,
              platform: runner.platform,
            })
          }
          return {
            seatId: seat.seatId,
            attemptId: seat.attemptId,
            outcome: receipt?.outcome ?? "unknown",
            ...(receipt?.confirmedNotStarted ? { confirmedNotStarted: true } : {}),
            ...(unacceptedRef?.sessionKey ? { sessionKey: unacceptedRef.sessionKey } : {}),
            ...(unacceptedRef ? { session: unacceptedRef } : {}),
            ...(receipt?.error ? { error: receipt.error } : {}),
            ...(model ? { model } : {}),
            ...seatBaselinePayload,
          }
        }

        const activeRef = enrichManagedSessionRef(
          receipt.session ?? boundRef ?? { sessionKey: receipt.sessionKey, hostSessionId: receipt.sessionKey },
          { runner, station: stationName, model },
        )
        if (activeRef?.sessionKey) {
          recordManagedSession(activeRef, {
            ...attemptMeta,
            runnerId: runner.id,
            platform: runner.platform,
          })
          await notifySeatSessionBoundOnce(activeRef)
          if (runner.platform === "agy" || receipt.needsPolling === true) {
            startSessionPollingLoop({
              sessionKey: activeRef.sessionKey,
              sessionRef: activeRef,
              runner,
              ownerToken: tKey,
              baselineStepCount: agyBaseline.stepCount,
              baselineAssistantCount: agyBaseline.assistantCount,
              baselineUnknown: agyBaseline.unknown,
              onObservedRunning: async () => {
                await runtimeTools?.markAttemptObservedRunning?.(req.projectRoot, req.taskId, seat.attemptId)?.catch?.(() => {})
              },
              onProgressAdvance: () => {
                const tr = managedTrackers.get(tKey)
                if (tr) tr.lastProgressAt = Date.now()
              },
              onSettledCallback: async (outcome) => {
                await settleManagedAttempt({
                  ...attemptMeta,
                  sessionKey: activeRef.sessionKey,
                  leadConversationId: frozenReviewLeadConvId,
                  confirmedStopped: outcome?.confirmedStopped === true,
                  lastText: outcome?.lastText ?? "",
                  error: outcome?.error ?? null,
                })
              },
            })
          }
        }
        return {
          seatId: seat.seatId,
          attemptId: seat.attemptId,
          outcome: "accepted",
          sessionKey: activeRef.sessionKey,
          session: activeRef,
          ...(model ? { model } : {}),
          ...seatBaselinePayload,
        }
      } catch (err) {
        managedTrackers.delete(tKey)
        stopWatchdogIfIdle()
        if (runner?.platform === "agy" && isSeatFollowup && err && typeof err === "object") {
          err.inspectBaseline = { ...agyBaseline, requireProgress: true }
        }
        if (err?.confirmedNotStarted === true) {
          const revokeKey =
            emittedSeatBoundKey ??
            (boundConfirmed ? normalizeSessionKey(boundRef?.sessionKey) : null) ??
            (err?.code === "NON_AUTHOR_VIOLATION" ? normalizeSessionKey(boundRef?.sessionKey) : null)
          await revokeManagedSessionIfNeeded({
            isFollowup: isSeatFollowup,
            revokeKey,
            payload: {
              projectRoot: req.projectRoot,
              taskId: req.taskId,
              reviewId: req.reviewId,
              attemptId: seat.attemptId,
              prevAttemptId: seatPrevAttemptId,
            },
          })
        } else if (boundConfirmed && boundRef?.sessionKey) {
          recordManagedSession(boundRef, {
            ...attemptMeta,
            runnerId: runner.id,
            platform: runner.platform,
          })
        }
        return {
          seatId: seat.seatId,
          attemptId: seat.attemptId,
          outcome: err?.confirmedNotStarted ? "rejected" : "unknown",
          ...(err?.confirmedNotStarted ? { confirmedNotStarted: true } : {}),
          ...(boundRef?.sessionKey ? { sessionKey: boundRef.sessionKey } : {}),
          ...(boundRef ? { session: boundRef } : {}),
          error: err.message,
          ...(model ? { model } : {}),
          ...seatBaselinePayload,
        }
      }
    })
  }

  async function inspectSession(ref, options = {}) {
    const runner = findRunnerForSession(ref)
    if (!runner) return { state: "unknown" }
    try {
      return await runner.inspect(ref, options)
    } catch {
      return { state: "unknown" }
    }
  }

  async function cancelSession(ref, { expectedOwnerToken = null, skipPollerStop = false } = {}) {
    const runner = findRunnerForSession(ref)
    if (!runner) return { state: "unknown", hostStopRequired: true }
    try {
      const res = await runner.cancel(ref)
      if (!skipPollerStop && ref?.sessionKey && res?.state === "stopped") {
        stopSessionPoller(ref.sessionKey, { expectedOwnerToken })
      }
      return res
    } catch {
      return { state: "unknown", hostStopRequired: true }
    }
  }

  // —— 纯异构自由探索（agent-*）控制面：所有会话固定 mode="direct"，严禁绕过介入受管会话 ——
  async function listAgentModels({ force = false } = {}) {
    const roster = await readRoster({ forceRefresh: Boolean(force) })
    const missingStations = []
    if (!roster.hasExplicitReviewer) missingStations.push("reviewer")
    if (!roster.hasExplicitExpert) missingStations.push("expert")
    const coverageWeak = missingStations.length > 0 || roster.distinctModelCount < 3
    return {
      ok: true,
      models: roster.models,
      stations: roster.stations,
      runners: roster.runners,
      warnings: roster.warnings,
      ...(coverageWeak
        ? {
            coverageWarning: {
              code: "station_coverage_weak",
              missingStations,
              distinctModelCount: roster.distinctModelCount,
            },
          }
        : {}),
    }
  }

  function resolveDirectMemberModel(spec, roster) {
    const explicitStation =
      typeof spec?.station === "string" && spec.station.trim()
        ? spec.station.trim().replace(/^station:/i, "")
        : null
    const isStationModel = typeof spec?.model === "string" && spec.model.trim().toLowerCase().startsWith("station:")
    const modelStation = isStationModel ? spec.model.trim().slice("station:".length).trim() : null
    const hasExplicitModel =
      !isStationModel &&
      (Boolean(spec?.provider) ||
        (spec?.model !== undefined && spec?.model !== null && !(typeof spec.model === "string" && !spec.model.trim())))

    if (hasExplicitModel) {
      const modelObj =
        spec?.provider || (spec?.model && typeof spec.model === "object")
          ? normalizeModelEntry(
              spec.model && typeof spec.model === "object"
                ? spec.model
                : { provider: spec.provider, model: spec.model, effort: spec.effort },
              { runnerId: "direct" },
            )
          : parseModelSpecifier(spec?.model)
      if (!modelObj) {
        throw new StoreError("INVALID_PARAMS", "agent-dispatch 成员必须提供 station 或有效 model")
      }
      return { model: modelObj, effectiveStation: explicitStation }
    }

    const stationName = explicitStation || modelStation
    if (stationName) {
      let pool = roster.stations?.[stationName] ?? []
      if (pool.length === 0 && FALLBACK_ELIGIBLE_STATIONS.has(stationName)) {
        pool = roster.stations?.default ?? []
      }
      if (pool.length === 0) {
        throw new StoreError("MODEL_UNRESOLVED", `工位 "${stationName}" 未配置模型`, [
          { station: stationName, availableModels: roster.models },
        ])
      }
      return { model: pool[0], effectiveStation: stationName }
    }

    throw new StoreError("INVALID_PARAMS", "agent-dispatch 成员必须提供 station 或有效 model")
  }

  function pruneRetainedBatches() {
    const finalizedIds = []
    for (const [id, b] of directBatches.entries()) {
      if (b.finalized) finalizedIds.push(id)
    }
    while (finalizedIds.length > MAX_RETAINED_DIRECT_BATCHES) {
      const oldest = finalizedIds.shift()
      directBatches.delete(oldest)
    }
  }

  async function finalizeDirectBatchIfComplete(batch) {
    if (batch.finalized || batch.items.some((i) => i.status === "running" || i.status === "cancelling")) return
    batch.finalized = true
    stopWatchdogIfIdle()
    pruneRetainedBatches()
    const allCancelled = batch.items.length > 0 && batch.items.every((i) => i.explicitCancelled)
    if (!allCancelled && batch.leadConversationId) {
      await trackAsyncEffect(
        Promise.resolve(
          onWakeLead?.({
            event: "agent-batch-settled",
            batchId: batch.batchId,
            projectRoot: batch.projectRoot,
            conversationId: batch.leadConversationId,
            results: batch.items.map((i) => ({
              sessionKey: i.sessionKey,
              platform: i.platform,
              model: distinctModelKey(i.model),
              status: i.status,
              turnSeq: i.turnSeq,
              confirmedStopped: i.confirmedStopped === true,
              ...(i.error ? { error: i.error } : {}),
              ...(i.lastText ? { lastReplyPreview: sanitizePreviewSnippet(i.lastText) } : {}),
            })),
          }),
        ).catch(() => {}),
      )
    }
  }

  async function settleDirectItem(
    batch,
    item,
    { expectedTurnSeq, status, error = null, lastText = "", explicitCancelled = false, confirmedStopped = false },
  ) {
    if (expectedTurnSeq !== undefined && item.turnSeq !== expectedTurnSeq) {
      // 自由续派等待回执期间抵达的旧轮结算回调：若处于回滚保护窗口则暂存，避免抛错回滚后丢结算
      if (item.pendingFollowupRollback && item.pendingFollowupRollback.oldTurnSeq === expectedTurnSeq) {
        item.pendingFollowupRollback.bufferedSettlement = {
          expectedTurnSeq,
          status,
          error,
          lastText,
          explicitCancelled,
          confirmedStopped,
        }
      }
      return
    }
    if (item.status !== "running" && item.status !== "cancelling") return
    if (item.sessionKey) {
      const expectedOwnerToken =
        expectedTurnSeq !== undefined ? `${normalizeSessionKey(item.sessionKey)}#${expectedTurnSeq}` : null
      stopSessionPoller(item.sessionKey, { expectedOwnerToken })
    }
    item.status = status
    item.error = error
    item.lastText = lastText
    item.explicitCancelled = explicitCancelled
    item.confirmedStopped = confirmedStopped === true
    item.activeProtection = confirmedStopped !== true
    item.settledAt = new Date().toISOString()
    item.effectiveRollbackSnapshot = null
    item.pendingFollowupRollback = null
    await finalizeDirectBatchIfComplete(batch)
  }

  function bufferDirectPollerIfPendingRollback(item, expectedTurnSeq, outcome, baseline = { stepCount: 0, assistantCount: 0, unknown: false }) {
    if (
      item?.pendingFollowupRollback &&
      item.pendingFollowupRollback.oldTurnSeq === expectedTurnSeq &&
      !item.pendingFollowupRollback.bufferedSettlement
    ) {
      item.pendingFollowupRollback.bufferedPollerRequest = {
        pendingError: outcome?.error ?? null,
        pendingLastText: outcome?.lastText ?? "",
        baseline,
      }
    }
  }

  function wireDirectPoller({
    normKey,
    sessionRef,
    runner,
    turnSeq,
    batch,
    item,
    baseline = { stepCount: 0, assistantCount: 0, unknown: false },
    initialSawRunning = false,
    initialStepCount = null,
    initialTurnStartedAt = null,
    pendingError = null,
    pendingLastText = "",
  }) {
    if (!normKey || !runner || !sessionRef) return
    if (item.turnSeq !== turnSeq) return
    if (item.status !== "running" && item.status !== "cancelling") return
    const ownerToken = `${normKey}#${turnSeq}`
    if (sessionPollers.get(normKey)?.ownerToken === ownerToken) return
    startSessionPollingLoop({
      sessionKey: normKey,
      sessionRef,
      runner,
      ownerToken,
      baselineStepCount: baseline.stepCount,
      baselineAssistantCount: baseline.assistantCount,
      baselineUnknown: baseline.unknown,
      initialSawRunning,
      initialStepCount,
      initialTurnStartedAt,
      pendingError,
      pendingLastText,
      onProgressAdvance: () => {
        item.lastProgressAt = Date.now()
      },
      onSettledCallback: async (outcome) => {
        // 停写证明仅补充停写事实，绝不丢失或覆盖仍运行前已产生的原始错误与结果正文
        const finalError = pendingError ?? outcome?.error ?? null
        const stopUnproven = outcome?.confirmedStopped === false || outcome?.status === "failed"
        const effectiveError = finalError ?? (stopUnproven ? "未能确认宿主会话停写" : null)
        const finalStatus = effectiveError ? "failed" : (item.status === "cancelling" ? "cancelled" : "done")
        const finalLastText = outcome?.lastText || pendingLastText || ""
        await settleDirectItem(batch, item, {
          expectedTurnSeq: turnSeq,
          status: finalStatus,
          error: effectiveError,
          lastText: finalLastText,
          explicitCancelled: finalStatus === "cancelled",
          confirmedStopped: outcome?.confirmedStopped === true,
        })
      },
    })
  }

  async function spawnDirectBatch({ projectRoot, leadConversationId = null, members = [] } = {}) {
    if (!Array.isArray(members) || members.length === 0 || members.length > MAX_DIRECT_BATCH) {
      throw new StoreError("INVALID_PARAMS", `members 必须是长度 1..${MAX_DIRECT_BATCH} 的非空数组`)
    }
    const roster = await readRoster()
    const planned = members.map((member, idx) => {
      if (typeof member?.prompt !== "string" || !member.prompt.trim()) {
        throw new StoreError("INVALID_PARAMS", `第 ${idx + 1} 位成员缺少非空 prompt`)
      }
      // 一次解析同时用于选模和判断当前工位，不改写成员原始提示。
      const { model, effectiveStation } = resolveDirectMemberModel(member, roster)
      const runner = pickRunnerForModel(model)
      const scoutHint = buildScoutSubagentHint({ roster, platform: runner.platform, station: effectiveStation })
      const prompt = scoutHint ? `${member.prompt}\n\n${scoutHint}` : member.prompt
      return { member, model, runner, idx, prompt }
    })

    const resolvedLead = leadConversationId
      ? { conversationId: leadConversationId }
      : await resolveLeadContext({})
    const batchId = `batch-${crypto.randomUUID().slice(0, 8)}`
    const nowMs = Date.now()
    // 先预填充全部 batch.items，消除并发上限小于 members 数量时的提前结案竞态
    const items = planned.map(({ member, model, runner }) => ({
      mode: "direct",
      batchId,
      turnSeq: 1,
      nextTurnSeq: 1,
      sessionKey: null,
      sessionRef: null,
      runnerId: runner.id,
      platform: runner.platform,
      model,
      title: member.title || `explore·${distinctModelKey(model)}`,
      status: "running",
      startedAtMs: nowMs,
      lastProgressAt: nowMs,
      stalledWarned: false,
      lastText: "",
      error: null,
      explicitCancelled: false,
      confirmedStopped: false,
      activeProtection: true,
    }))
    const batch = {
      batchId,
      projectRoot: projectRoot ?? null,
      leadConversationId: resolvedLead?.conversationId ?? null,
      createdAt: new Date().toISOString(),
      finalized: false,
      items,
    }
    directBatches.set(batchId, batch)
    ensureWatchdogStarted()

    await runWithConcurrency(planned, launchConcurrency, async ({ model, runner, idx, prompt }) => {
      const item = items[idx]
      const myTurnSeq = item.turnSeq
      let emittedDirectBoundKey = null
      async function notifyDirectBoundOnce(ref) {
        if (!onSessionBound || !ref?.sessionKey) return
        const normKey = normalizeSessionKey(ref.sessionKey)
        if (!normKey || emittedDirectBoundKey === normKey) return
        emittedDirectBoundKey = normKey
        await Promise.resolve().then(() =>
          onSessionBound({
            mode: "direct",
            active: true,
            turnSeq: myTurnSeq,
            batchId,
            projectRoot,
            runnerId: runner.id,
            platform: runner.platform,
            sessionKey: normKey,
            hostSessionId: ref.hostSessionId,
            model: distinctModelKey(model),
            title: item.title,
            leadConversationId: resolvedLead?.conversationId ?? null,
          }),
        )
      }
      let boundConfirmedOk = false
      try {
        const receipt = await runner.launch({
          mode: "new",
          attemptId: `${batchId}-m${idx + 1}`,
          projectRoot,
          leadContext: resolvedLead,
          model,
          title: item.title,
          prompt,
          onBound: async (sessionRef) => {
            const normKey = normalizeSessionKey(sessionRef.sessionKey)
            const pendingRef = { ...sessionRef, sessionKey: normKey }
            await notifyDirectBoundOnce(pendingRef)
            boundConfirmedOk = true
            item.sessionKey = normKey
            item.sessionRef = pendingRef
            directSessions.set(normKey, { batch, item })
          },
          onProgress: (ev) => {
            item.lastProgressAt = Date.now()
            onProgress?.({ batchId, sessionKey: item.sessionKey, hostSessionId: item.sessionRef?.hostSessionId ?? null, ...ev })
          },
          onSettled: async (outcome) => {
            const resolvedOutcome = await resolveTransportLostOutcome({
              outcome,
              runner,
              sessionRef: item.sessionRef,
              isStale: () => item.turnSeq !== myTurnSeq && item.pendingFollowupRollback?.oldTurnSeq !== myTurnSeq,
            })
            if (item.turnSeq !== myTurnSeq && item.pendingFollowupRollback?.oldTurnSeq !== myTurnSeq) {
              return
            }
            if (resolvedOutcome?.stillRunning === true) {
              if (item.turnSeq === myTurnSeq && (item.status === "running" || item.status === "cancelling") && item.sessionRef && item.sessionKey) {
                wireDirectPoller({
                  normKey: item.sessionKey,
                  sessionRef: item.sessionRef,
                  runner,
                  turnSeq: myTurnSeq,
                  batch,
                  item,
                  pendingError: resolvedOutcome?.error ?? null,
                  pendingLastText: resolvedOutcome?.lastText ?? "",
                })
              } else {
                bufferDirectPollerIfPendingRollback(item, myTurnSeq, resolvedOutcome)
              }
              return
            }
            const stopUnproven = resolvedOutcome?.confirmedStopped === false
            const finalError = resolvedOutcome?.error ?? (stopUnproven ? "宿主会话状态未确认停写" : null)
            const finalStatus = finalError ? "failed" : (item.status === "cancelling" ? "cancelled" : "done")
            await settleDirectItem(batch, item, {
              expectedTurnSeq: myTurnSeq,
              status: finalStatus,
              error: finalError,
              lastText: resolvedOutcome?.lastText ?? "",
              explicitCancelled: finalStatus === "cancelled",
              confirmedStopped: resolvedOutcome?.confirmedStopped === true,
            })
          },
        })

        if (receipt?.outcome !== "accepted") {
          if (receipt?.outcome === "rejected" && receipt?.confirmedNotStarted === true) {
            const revokedKey = item.sessionKey
            if (revokedKey) {
              directSessions.delete(revokedKey)
              item.sessionKey = null
              item.sessionRef = null
              await Promise.resolve(onSessionRevoked?.({ sessionKey: revokedKey })).catch(() => {})
            }
          } else if (!boundConfirmedOk && item.sessionKey) {
            directSessions.delete(item.sessionKey)
          }
          await settleDirectItem(batch, item, {
            expectedTurnSeq: myTurnSeq,
            status: "failed",
            error: receipt?.error ?? `launch ${receipt?.outcome ?? "failed"}`,
            confirmedStopped: Boolean(receipt?.confirmedNotStarted),
          })
          return
        }
        const activeRef = receipt.session ?? item.sessionRef
        const normKey = normalizeSessionKey(activeRef?.sessionKey)
        const enrichedRef = { ...activeRef, sessionKey: normKey }
        await notifyDirectBoundOnce(enrichedRef)
        boundConfirmedOk = true
        item.sessionKey = normKey
        item.sessionRef = enrichedRef
        directSessions.set(normKey, { batch, item })
        if (runner.platform === "agy" || receipt.needsPolling === true) {
          wireDirectPoller({
            normKey,
            sessionRef: item.sessionRef,
            runner,
            turnSeq: myTurnSeq,
            batch,
            item,
          })
        }
      } catch (err) {
        if (!boundConfirmedOk && item.sessionKey) directSessions.delete(item.sessionKey)
        await settleDirectItem(batch, item, {
          expectedTurnSeq: myTurnSeq,
          status: "failed",
          error: err?.message ?? String(err),
        })
      }
    })

    return {
      ok: true,
      batchId,
      mode: "direct",
      members: items.map((i) => ({
        sessionKey: i.sessionKey,
        platform: i.platform,
        runner: i.runnerId,
        model: distinctModelKey(i.model),
        status: i.status,
        ...(i.error ? { error: i.error } : {}),
      })),
    }
  }

  async function assertDirectSessionAccess(
    sessionKey,
    {
      isManagedSession = null,
      isKnownDirectSession = null,
      callerLeadConversationId = null,
      expectedLeadConversationId = null,
    } = {},
  ) {
    const normKey = normalizeSessionKey(sessionKey)
    if (!normKey) {
      throw new StoreError("INVALID_PARAMS", "必须提供有效的目标 sessionKey")
    }
    const extManaged = typeof isManagedSession === "function" ? await isManagedSession(normKey) : false
    if (managedSessions.has(normKey) || extManaged === true) {
      throw new StoreError(
        "MANAGED_SESSION_FORBIDDEN",
        `会话 ${normKey} 属于受 tw-dispatch 写租约托管的 mode="managed" 会话，禁止使用自由探索工具介入`,
      )
    }
    const trackedInMem = directSessions.get(normKey)
    const knownDirect =
      typeof isKnownDirectSession === "function"
        ? (await isKnownDirectSession(normKey)) === true
        : Boolean(trackedInMem)
    if (!knownDirect) {
      throw new StoreError(
        "SESSION_NOT_DIRECT",
        `会话 ${normKey} 无法确认归属 mode="direct"（默认 Fail-Closed 拒绝未知来源会话）`,
      )
    }
    const persistedOwner =
      typeof getDirectSessionOwner === "function" ? await getDirectSessionOwner(normKey) : undefined
    const ownerLead =
      persistedOwner !== undefined
        ? persistedOwner
        : (expectedLeadConversationId ?? trackedInMem?.batch?.leadConversationId ?? null)
    if (callerLeadConversationId && ((persistedOwner !== undefined && !ownerLead) || (ownerLead && callerLeadConversationId !== ownerLead))) {
      throw new StoreError(
        "FORBIDDEN_LEAD_MISMATCH",
        `会话 ${normKey} 归属主对话 ${ownerLead || "(无主)"}，当前主对话 ${callerLeadConversationId} 无权操作`,
      )
    }
    return normKey
  }

  async function followupDirectSession({
    sessionKey,
    prompt,
    leadConversationId = null,
    callerLeadConversationId = leadConversationId,
    expectedLeadConversationId = null,
    recoveredRecord = null,
    isManagedSession = null,
    isKnownDirectSession = null,
  } = {}) {
    const normKey = await assertDirectSessionAccess(sessionKey, {
      isManagedSession,
      isKnownDirectSession,
      callerLeadConversationId,
      expectedLeadConversationId: expectedLeadConversationId ?? recoveredRecord?.leadConversationId ?? null,
    })
    if (typeof prompt !== "string" || !prompt.trim()) {
      throw new StoreError("INVALID_PARAMS", "followupDirectSession 需要非空 prompt")
    }
    let tracked = directSessions.get(normKey)
    const wasColdRecovered = !tracked && Boolean(recoveredRecord)
    if (wasColdRecovered) {
      const recoveredLead = recoveredRecord.leadConversationId ?? null
      if (!recoveredLead) {
        throw new StoreError("DIRECT_SESSION_UNRECOVERABLE", `冷重启恢复 direct 会话 ${normKey} 缺少原 Lead 唤醒归属，禁止新对话接管`)
      }
      if (callerLeadConversationId && callerLeadConversationId !== recoveredLead) {
        throw new StoreError("FORBIDDEN_LEAD_MISMATCH", `冷重启恢复会话 ${normKey} 归属 ${recoveredLead}，当前主对话 ${callerLeadConversationId} 无权接管`)
      }
      const platform = recoveredRecord.platform || parseSessionKeyPlatform(normKey)
      const hostId = recoveredRecord.hostSessionId || (normKey.includes(":") ? normKey.slice(normKey.indexOf(":") + 1) : normKey)
      const sessionRef = {
        sessionKey: normKey,
        platform,
        hostSessionId: hostId,
        ...(recoveredRecord.runnerId ? { runner: recoveredRecord.runnerId } : {}),
      }
      const batchId = recoveredRecord.batchId ? `${recoveredRecord.batchId}-re` : `dir-re-${crypto.randomUUID().slice(0, 8)}`
      const modelSpec = recoveredRecord.model ? parseModelSpecifier(recoveredRecord.model) : { provider: platform, model: "recovered" }
      const baseTurnSeq =
        typeof recoveredRecord.turnSeq === "number" && Number.isFinite(recoveredRecord.turnSeq) && recoveredRecord.turnSeq >= 1
          ? Math.floor(recoveredRecord.turnSeq)
          : 1
      const wasActive = recoveredRecord.active !== false
      const coldRunner = findRunnerForSession(sessionRef)
      const recoveredItem = {
        idx: 0,
        sessionKey: normKey,
        sessionRef,
        platform,
        runnerId: recoveredRecord.runnerId ?? null,
        model: modelSpec,
        title: recoveredRecord.title ?? normKey,
        status: wasActive ? "running" : "done",
        error: null,
        lastText: "",
        explicitCancelled: false,
        confirmedStopped: !wasActive,
        activeProtection: wasActive,
        needsResume: coldRunner?.id === "dsh-acp",
        turnSeq: baseTurnSeq,
        nextTurnSeq: baseTurnSeq,
        stalledWarned: false,
        lastProgressAt: Date.now(),
        settledAt: null,
      }
      const existingBatch = directBatches.get(batchId)
      if (existingBatch) {
        if (existingBatch.leadConversationId && existingBatch.leadConversationId !== recoveredLead) {
          throw new StoreError("FORBIDDEN_LEAD_MISMATCH", `冷恢复批次 ${batchId} 主对话归属冲突`)
        }
        const already = existingBatch.items.find((it) => it.sessionKey === normKey)
        if (already) {
          tracked = { batch: existingBatch, item: already }
        } else {
          recoveredItem.idx = existingBatch.items.length
          existingBatch.items.push(recoveredItem)
          tracked = { batch: existingBatch, item: recoveredItem }
        }
      } else {
        const recoveredBatch = {
          batchId,
          projectRoot: recoveredRecord.projectRoot ?? null,
          leadConversationId: recoveredLead,
          createdAt: new Date().toISOString(),
          finalized: !wasActive,
          items: [recoveredItem],
        }
        directBatches.set(batchId, recoveredBatch)
        tracked = { batch: recoveredBatch, item: recoveredItem }
      }
      directSessions.set(normKey, tracked)
    }
    if (!tracked) {
      throw new StoreError("DIRECT_SESSION_UNRECOVERABLE", `会话 ${normKey} 缺少可恢复的运行追踪状态`)
    }
    const ref = tracked.item.sessionRef ?? {
      sessionKey: normKey,
      platform: parseSessionKeyPlatform(normKey),
      hostSessionId: normKey.includes(":") ? normKey.slice(normKey.indexOf(":") + 1) : normKey,
    }
    const runner = findRunnerForSession(ref)
    if (!runner) {
      throw new StoreError("INVALID_RUNNER", `找不到会话 ${normKey} 对应的在线 Runner`)
    }

    const baseline = await captureAgyFollowupBaseline(runner, ref)

    let prevItemSnapshot = null
    let expectedTurnSeq
    if (tracked?.item) {
      const prevPoller = sessionPollers.get(normKey) ?? null
      const hadActivePoller = Boolean(prevPoller)
      const oldTurnSeq = tracked.item.turnSeq
      stopSessionPoller(normKey, { expectedOwnerToken: `${normKey}#${oldTurnSeq}` })
      const currentSnapshot = {
        status: tracked.item.status,
        error: tracked.item.error,
        confirmedStopped: tracked.item.confirmedStopped === true,
        activeProtection:
          typeof tracked.item.activeProtection === "boolean"
            ? tracked.item.activeProtection
            : tracked.item.status === "running" || tracked.item.status === "cancelling" || !tracked.item.confirmedStopped,
        turnSeq: oldTurnSeq,
        finalized: tracked.batch.finalized,
        hadActivePoller,
        sawRunning: prevPoller?.sawRunning ?? false,
        stepCount: prevPoller?.stepCount ?? 0,
        baselineStepCount: prevPoller?.baselineStepCount ?? 0,
        baselineAssistantCount: prevPoller?.baselineAssistantCount ?? 0,
        baselineUnknown: prevPoller?.baselineUnknown ?? false,
        turnStartedAt: prevPoller?.turnStartedAt ?? Date.now(),
        pendingError: prevPoller?.pendingError ?? null,
        pendingLastText: prevPoller?.pendingLastText ?? "",
      }
      // 交叠并发续派保护：若已有上一在途请求未生效前的有效轮次快照，直接继承它作为回滚目标
      if (!tracked.item.effectiveRollbackSnapshot) {
        tracked.item.effectiveRollbackSnapshot = currentSnapshot
      }
      prevItemSnapshot = tracked.item.effectiveRollbackSnapshot
      if (!tracked.item.pendingFollowupRollback || tracked.item.pendingFollowupRollback.oldTurnSeq !== prevItemSnapshot.turnSeq) {
        tracked.item.pendingFollowupRollback = {
          oldTurnSeq: prevItemSnapshot.turnSeq,
          bufferedSettlement: null,
          bufferedPollerRequest: null,
        }
      }
      // 单调递增请求代次编号且回滚绝不回退，防止后续新续派复用旧号与迟到在途请求碰撞
      tracked.item.nextTurnSeq = (tracked.item.nextTurnSeq ?? tracked.item.turnSeq) + 1
      expectedTurnSeq = tracked.item.nextTurnSeq
      tracked.item.turnSeq = expectedTurnSeq
      tracked.item.status = "running"
      tracked.item.error = null
      tracked.item.confirmedStopped = false
      tracked.item.activeProtection = true
      tracked.item.stalledWarned = false
      tracked.item.lastProgressAt = Date.now()
      tracked.batch.finalized = false
      directBatches.set(tracked.batch.batchId, tracked.batch)
    }

    let directBoundEmitted = false
    async function restorePrevDirectStateIfCurrentTurn({ swallowBoundErr = false } = {}) {
      if (!tracked?.item || !prevItemSnapshot) return false
      if (tracked.item.turnSeq !== expectedTurnSeq) return false
      const buffered = tracked.item.pendingFollowupRollback?.bufferedSettlement ?? null
      const bufferedPoller = tracked.item.pendingFollowupRollback?.bufferedPollerRequest ?? null
      tracked.item.pendingFollowupRollback = null
      tracked.item.effectiveRollbackSnapshot = null
      tracked.item.status = prevItemSnapshot.status
      tracked.item.error = prevItemSnapshot.error
      tracked.item.confirmedStopped = prevItemSnapshot.confirmedStopped === true
      tracked.item.activeProtection = Boolean(prevItemSnapshot.activeProtection)
      tracked.item.turnSeq = prevItemSnapshot.turnSeq
      tracked.batch.finalized = prevItemSnapshot.finalized
      if (directBoundEmitted && onSessionBound) {
        const prevActive = Boolean(prevItemSnapshot.activeProtection)
        const writeBack = Promise.resolve().then(() =>
          onSessionBound({
            mode: "direct",
            active: prevActive,
            status: prevItemSnapshot.status,
            turnSeq: prevItemSnapshot.turnSeq,
            batchId: tracked?.batch?.batchId,
            projectRoot: tracked?.batch?.projectRoot,
            runnerId: runner.id,
            platform: ref.platform,
            sessionKey: normKey,
            hostSessionId: ref.hostSessionId,
            model: distinctModelKey(tracked?.item?.model),
            title: tracked?.item?.title,
            leadConversationId: tracked?.batch?.leadConversationId ?? callerLeadConversationId ?? null,
          }),
        )
        if (swallowBoundErr) {
          await writeBack.catch((boundErr) => {
            logger?.info?.("twr-direct-rollback-bound-failed", { sessionKey: normKey, detail: boundErr?.message ?? String(boundErr) })
          })
        } else {
          await writeBack
        }
      }
      if (buffered) {
        await settleDirectItem(tracked.batch, tracked.item, buffered)
      } else if (
        (prevItemSnapshot.hadActivePoller || bufferedPoller) &&
        (tracked.item.status === "running" || tracked.item.status === "cancelling")
      ) {
        wireDirectPoller({
          normKey,
          sessionRef: ref,
          runner,
          turnSeq: prevItemSnapshot.turnSeq,
          batch: tracked.batch,
          item: tracked.item,
          baseline: bufferedPoller?.baseline ?? {
            stepCount: prevItemSnapshot.baselineStepCount,
            assistantCount: prevItemSnapshot.baselineAssistantCount,
            unknown: prevItemSnapshot.baselineUnknown,
          },
          initialSawRunning: prevItemSnapshot.sawRunning,
          initialStepCount: prevItemSnapshot.stepCount,
          initialTurnStartedAt: prevItemSnapshot.turnStartedAt,
          pendingError: bufferedPoller?.pendingError ?? prevItemSnapshot.pendingError,
          pendingLastText: bufferedPoller?.pendingLastText || prevItemSnapshot.pendingLastText,
        })
      }
      return true
    }

    let receipt
    try {
      if (onSessionBound) {
        directBoundEmitted = true
        await Promise.resolve().then(() =>
          onSessionBound({
            mode: "direct",
            active: true,
            status: "running",
            turnSeq: expectedTurnSeq,
            batchId: tracked?.batch?.batchId,
            projectRoot: tracked?.batch?.projectRoot,
            runnerId: runner.id,
            platform: ref.platform,
            sessionKey: normKey,
            hostSessionId: ref.hostSessionId,
            model: distinctModelKey(tracked?.item?.model),
            title: tracked?.item?.title,
            leadConversationId: tracked?.batch?.leadConversationId ?? callerLeadConversationId ?? null,
          }),
        )
      }
      receipt = await runner.launch({
        mode: (tracked?.item?.needsResume || wasColdRecovered) && runner.id === "dsh-acp" ? "resume" : "followup",
        attemptId: `fu-${crypto.randomUUID().slice(0, 8)}`,
        sessionRef: ref,
        projectRoot: tracked?.batch?.projectRoot,
        leadContext: { conversationId: leadConversationId ?? tracked?.batch?.leadConversationId },
        title: tracked?.item?.title,
        prompt,
        onBound: async () => {},
        onProgress: (ev) => {
          if (tracked?.item) tracked.item.lastProgressAt = Date.now()
          onProgress?.({ batchId: tracked?.batch?.batchId ?? null, sessionKey: normKey, hostSessionId: ref?.hostSessionId ?? null, ...ev })
        },
        onSettled: async (outcome) => {
          if (!tracked) return
          const resolvedOutcome = await resolveTransportLostOutcome({
            outcome,
            runner,
            sessionRef: ref,
            isStale: () => tracked.item.turnSeq !== expectedTurnSeq && tracked.item.pendingFollowupRollback?.oldTurnSeq !== expectedTurnSeq,
          })
          if (tracked.item.turnSeq !== expectedTurnSeq && tracked.item.pendingFollowupRollback?.oldTurnSeq !== expectedTurnSeq) {
            return
          }
          if (resolvedOutcome?.stillRunning === true) {
            if (tracked.item.turnSeq === expectedTurnSeq && (tracked.item.status === "running" || tracked.item.status === "cancelling")) {
              wireDirectPoller({
                normKey,
                sessionRef: ref,
                runner,
                turnSeq: expectedTurnSeq,
                batch: tracked.batch,
                item: tracked.item,
                baseline,
                pendingError: resolvedOutcome?.error ?? null,
                pendingLastText: resolvedOutcome?.lastText ?? "",
              })
            } else {
              bufferDirectPollerIfPendingRollback(tracked.item, expectedTurnSeq, resolvedOutcome, baseline)
            }
            return
          }
          const stopUnproven = resolvedOutcome?.confirmedStopped === false
          const finalError = resolvedOutcome?.error ?? (stopUnproven ? "宿主会话状态未确认停写" : null)
          const finalStatus = finalError ? "failed" : (tracked.item.status === "cancelling" ? "cancelled" : "done")
          await settleDirectItem(tracked.batch, tracked.item, {
            expectedTurnSeq,
            status: finalStatus,
            error: finalError,
            lastText: resolvedOutcome?.lastText ?? "",
            explicitCancelled: finalStatus === "cancelled",
            confirmedStopped: resolvedOutcome?.confirmedStopped === true,
          })
        },
      })
    } catch (err) {
      await restorePrevDirectStateIfCurrentTurn({ swallowBoundErr: true })
      throw err
    }

    // 交叠并发保护：若等待期间已有更新一轮 followup 接管该会话，较早请求的迟到回执绝不替换新轮或改动其状态
    if (tracked?.item && tracked.item.turnSeq !== expectedTurnSeq) {
      return { ok: false, outcome: receipt?.outcome ?? "superseded", superseded: true, sessionKey: normKey, error: "已由更新续派轮次接管" }
    }

    // 先消费回滚分支并完整利用 bufferedSettlement，仅在进入新轮或非回滚失败分支后再清理快照
    if (receipt?.outcome === "rejected" && receipt?.confirmedNotStarted === true) {
      await restorePrevDirectStateIfCurrentTurn({ swallowBoundErr: false })
      return { ok: false, outcome: "rejected", confirmedNotStarted: true, sessionKey: normKey, error: receipt?.error }
    }

    if (tracked?.item) {
      tracked.item.pendingFollowupRollback = null
      tracked.item.effectiveRollbackSnapshot = null
    }

    if (receipt?.outcome !== "accepted") {
      if (tracked) {
        await settleDirectItem(tracked.batch, tracked.item, {
          expectedTurnSeq,
          status: "failed",
          error: receipt?.error ?? "followup failed",
        })
      }
      return { ok: false, outcome: receipt?.outcome ?? "unknown", sessionKey: normKey, error: receipt?.error }
    }

    if (tracked?.item) {
      tracked.item.needsResume = false
    }

    if ((runner.platform === "agy" || receipt.needsPolling === true) && tracked && tracked.item.turnSeq === expectedTurnSeq) {
      wireDirectPoller({
        normKey,
        sessionRef: ref,
        runner,
        turnSeq: expectedTurnSeq,
        batch: tracked.batch,
        item: tracked.item,
        baseline,
      })
    }
    ensureWatchdogStarted()
    return { ok: true, outcome: "accepted", sessionKey: normKey }
  }

  async function queryDirectStatus({
    batchId = null,
    sessionKey = null,
    action = "status",
    callerLeadConversationId = null,
    expectedLeadConversationId = null,
    isManagedSession = null,
    isKnownDirectSession = null,
  } = {}) {
    if (action === "cancel") {
      const targetKeys = []
      if (sessionKey) {
        targetKeys.push(sessionKey)
      } else if (batchId && directBatches.has(batchId)) {
        const batch = directBatches.get(batchId)
        if (callerLeadConversationId && batch.leadConversationId && callerLeadConversationId !== batch.leadConversationId) {
          throw new StoreError("FORBIDDEN_LEAD_MISMATCH", `批次 ${batchId} 归属 ${batch.leadConversationId}，当前主对话 ${callerLeadConversationId} 无权操作`)
        }
        for (const item of batch.items) {
          if (item.sessionKey) targetKeys.push(item.sessionKey)
        }
      }
      if (targetKeys.length === 0) {
        throw new StoreError("INVALID_PARAMS", "cancel 操作需要有效 sessionKey 或已知 batchId")
      }
      const cancelled = []
      for (const rawSk of targetKeys) {
        const normKey = await assertDirectSessionAccess(rawSk, {
          isManagedSession,
          isKnownDirectSession,
          callerLeadConversationId,
          expectedLeadConversationId,
        })
        const tracked = directSessions.get(normKey)
        const ref = tracked?.item?.sessionRef ?? {
          sessionKey: normKey,
          platform: parseSessionKeyPlatform(normKey),
          hostSessionId: normKey.includes(":") ? normKey.slice(normKey.indexOf(":") + 1) : normKey,
        }
        const beforeTurnSeq = tracked?.item?.turnSeq
        const res = await cancelSession(ref, { skipPollerStop: true })
        if (tracked && tracked.item.turnSeq === beforeTurnSeq) {
          if (res?.state === "stopped") {
            const expectedOwnerToken = `${normKey}#${beforeTurnSeq}`
            const curPoller = sessionPollers.get(normKey)
            const carriedError = curPoller?.ownerToken === expectedOwnerToken ? (curPoller.pendingError ?? null) : null
            const carriedLastText = curPoller?.ownerToken === expectedOwnerToken ? (curPoller.pendingLastText ?? "") : ""
            stopSessionPoller(normKey, { expectedOwnerToken })
            await settleDirectItem(tracked.batch, tracked.item, {
              expectedTurnSeq: beforeTurnSeq,
              status: carriedError ? "failed" : "cancelled",
              error: carriedError,
              lastText: carriedLastText,
              explicitCancelled: !carriedError,
              confirmedStopped: true,
            })
          } else if (res?.state === "requested" && tracked.item.status === "running") {
            tracked.item.status = "cancelling"
          }
        } else if (!tracked && res?.state === "stopped") {
          stopSessionPoller(normKey)
        }
        cancelled.push({ sessionKey: normKey, ...res })
      }
      return { ok: true, action: "cancel", results: cancelled }
    }

    if (sessionKey) {
      const normKey = await assertDirectSessionAccess(sessionKey, {
        isManagedSession,
        isKnownDirectSession,
        callerLeadConversationId,
        expectedLeadConversationId,
      })
      const tracked = directSessions.get(normKey)
      const ref = tracked?.item?.sessionRef ?? {
        sessionKey: normKey,
        platform: parseSessionKeyPlatform(normKey),
        hostSessionId: normKey.includes(":") ? normKey.slice(normKey.indexOf(":") + 1) : normKey,
      }
      const includeLastReply = action === "result"
      const obs = await inspectSession(ref, { includeLastReply })
      return {
        ok: true,
        action,
        sessionKey: normKey,
        status: tracked?.item?.status ?? obs.state,
        observation: obs,
        ...(includeLastReply ? { lastText: tracked?.item?.lastText || obs.lastReply || "" } : {}),
      }
    }

    if (batchId && directBatches.has(batchId)) {
      const batch = directBatches.get(batchId)
      if (callerLeadConversationId && batch.leadConversationId && callerLeadConversationId !== batch.leadConversationId) {
        throw new StoreError("FORBIDDEN_LEAD_MISMATCH", `批次 ${batchId} 归属 ${batch.leadConversationId}，当前主对话 ${callerLeadConversationId} 无权读取`)
      }
      for (const item of batch.items) {
        if (item.sessionKey) {
          await assertDirectSessionAccess(item.sessionKey, {
            isManagedSession,
            isKnownDirectSession,
            callerLeadConversationId,
            expectedLeadConversationId: batch.leadConversationId ?? null,
          })
        }
      }
      return {
        ok: true,
        action,
        batchId,
        finalized: batch.finalized,
        members: batch.items.map((i) => ({
          sessionKey: i.sessionKey,
          platform: i.platform,
          model: distinctModelKey(i.model),
          status: i.status,
          ...(i.error ? { error: i.error } : {}),
          ...(action === "result" ? { lastText: i.lastText } : {}),
        })),
      }
    }

    throw new StoreError("NOT_FOUND", `找不到指定批次或会话：${batchId ?? sessionKey ?? "?"}`)
  }

  async function tickPollers() {
    const active = [...sessionPollers.values()]
    for (const p of active) {
      if (p.timer) {
        clearTimeout(p.timer)
        p.timer = null
      }
      await p.tick()
    }
  }

  function close() {
    closing = true
    for (const timer of settlementRetryTimers.values()) {
      clearTimeout(timer)
    }
    settlementRetryTimers.clear()
    deferredSettlements.clear()
    finalizedLaunches.clear()
    wokeManagedAttempts.clear()
    for (const sk of [...sessionPollers.keys()]) {
      stopSessionPoller(sk)
    }
    if (watchdogTimer) {
      clearInterval(watchdogTimer)
      watchdogTimer = null
    }
    for (const r of runnerById.values()) {
      try { r.close?.() } catch {}
    }
  }

  async function drain() {
    while (true) {
      for (const r of runnerById.values()) {
        if (typeof r.drain === "function") {
          await r.drain().catch(() => {})
        }
      }
      const pending = [...activePollerTicks, ...inFlightSettlements.values(), ...pendingAsyncEffects]
      if (pending.length === 0) {
        let more = false
        for (const r of runnerById.values()) {
          if (typeof r.hasPendingDrain === "function" && r.hasPendingDrain()) more = true
        }
        if (!more && activePollerTicks.size === 0 && inFlightSettlements.size === 0 && pendingAsyncEffects.size === 0) {
          break
        }
        continue
      }
      await Promise.allSettled(pending)
    }
  }

  return {
    attachRuntime,
    needsProgressProofForSession,
    isTurnProgressProven,
    readRoster,
    launchOwner,
    launchReviewSeats,
    notifyLaunchFinalized,
    reattachManagedAttempt,
    hasActiveDirectSession,
    inspectSession,
    cancelSession,
    listAgentModels,
    spawnDirectBatch,
    followupDirectSession,
    queryDirectStatus,
    tickPollers,
    drain,
    close,
  }
}
