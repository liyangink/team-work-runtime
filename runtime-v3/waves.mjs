// waves.mjs — policy 场景 → 波次推进（纯函数）
// 波次 = 一次派单单元（v3.2 波组化）：多包任务按 DAG 分层并行派发、按包计轮、
// 组合评审（consolidation）、findings 包归属选择性重派、聚合裁决新鲜度。
// 单 owner 任务（无 packages）= 匿名单包 [null]，行为与 v3.1 一致。
// 报告形状：{reportId, role, kind, round, payload, at, package?}——
// deliver 的 package 由 runtime 从派发事件写入（成员不填，P4）；review 的 findings[].package 为模型语义（F3）。
// v3.4 波身份与恢复（docs/wave-identity-recovery-plan.md）：
// 波有实体身份 waveId（wv1/wv2/…，F1）；轮次无实体、唯一算法 = 每包 max(已交付报告 round)（F2）；
// 在途 = 存在未 superseded 的未结波（F1/F3 守卫，波与波永远串行）；superseded 波在投影/在途/回溯统一排除（F3）。

import path from "node:path"
import { choiceMatches, isRework, superseded } from "./domain/decision-choice.mjs"
import { applyPackageChanges } from "./domain/resource-edits.mjs"
import { packageLives, reportLifeIsCurrent } from "./domain/keyseal.mjs"
import { digestValue, digestBytes } from "./domain/digests.mjs"

// 场景策略：场景级 ownerTier/challengerTier 优先，缺省回退 policy.roles 兜底段。
// E3：选模链不保留任何字面量默认档——场景与 roles 都没给即 null（调用方标 unresolved 并给修复指引），
// 避免 skill 之外的隐含默认值与伪报档位溯源。档位只用于 open 期一次性解析与展示，
// 派发期直接读 roles/packages 里已固化的 ModelRef。
// 用户授权的阶段覆盖优先于任务默认；显式 policy 只读阶段原策略，不继承任务开关。
export function resolveExpertRequired({ policy, stageDef, stageId = stageDef?.id, intent }) {
  const policyCore = Boolean(policy?.scenes?.[stageDef?.teamScene]?.core)
  const review = intent?.expertReview
  const setting = review?.stages?.[stageId]
  if (setting === "policy") return policyCore
  if (setting === "require" || setting === "skip") return setting === "require"
  if (review?.default === "require" || review?.default === "skip") return review.default === "require"
  return policyCore
}

export function scenePolicy(policy, sceneId, { intent, stageId = sceneId, stageDef = { teamScene: sceneId } } = {}) {
  const scene = policy?.scenes?.[sceneId]
  if (!scene) {
    const error = new Error(`team policy 没有场景 ${sceneId}`)
    error.code = "SCENE_UNKNOWN"
    throw error
  }
  const roleTiers = policy?.roles ?? {}
  return {
    ownerTier: scene.ownerTier ?? roleTiers.owner ?? null,
    challengerTier: scene.challengerTier ?? roleTiers.challenger ?? null,
    expertTier: roleTiers.expert ?? null,
    core: resolveExpertRequired({ policy, stageDef, stageId, intent }),
    policyCore: Boolean(scene.core),
    maxRounds: policy.maxAutonomousRounds ?? 3,
  }
}

function lastOf(reports, predicate, compare) {
  return reports.filter(predicate).sort(compare).at(-1) ?? null
}

function findingsPackages(review) {
  return (review?.payload?.findings ?? []).map((f) => f.package).filter((p) => p != null)
}

// —— §5 返工目标投影：must-fix finding 的 scope 并集 ——
// all-covered 任一条即覆盖本次被审全体；packages.ids 精确点名；context/info 不扩大范围。
// 旧形状回退（legacy 报告兼容读取，新提交已被 intake 拒绝）：无 disposition/scope 的 finding
// 按旧口径处理——有 package 视为点名，无 package 视为全组（与旧 findingsPackages 语义等价）。
export function reworkScopePackages(review) {
  const findings = review?.payload?.findings ?? []
  let all = false
  const ids = new Set()
  const legacy = !findings.some((f) => f && typeof f === "object" && (f.disposition != null || f.scope != null))
  for (const f of findings) {
    if (!f || typeof f !== "object") continue
    if (legacy) {
      if (f.package != null) ids.add(f.package)
      else all = true
      continue
    }
    if (f.disposition !== "must-fix") continue
    const scope = f.scope
    if (scope && typeof scope === "object" && !Array.isArray(scope)) {
      if (scope.kind === "all-covered") all = true
      else if (scope.kind === "packages" && Array.isArray(scope.ids)) for (const id of scope.ids) ids.add(id)
    } else if (f.package != null) {
      ids.add(f.package)
    }
  }
  return { all, ids }
}

// 报告的 journal 提交序；缺事件 → -1。
// B3：同 reportId 多次提交（v1/v2 覆盖）时取**最后**一条 report 事件——报告文件只存最新 ver，
// 新鲜度与基线先后判定必须锚定当前 ver 的提交序（首个事件会让 v2 交付被误判已被旧评审覆盖）。
function journalSeqOf(journal, report) {
  if (!report?.reportId) return -1
  let exact = -1
  let any = -1
  for (const e of journal) {
    if ((e.type === "report-accepted" || e.type === "report-committed") && e.detail?.reportId === report.reportId) {
      any = Math.max(any, e.seq ?? -1)
      if ((e.detail.ver ?? 1) === (report.ver ?? 1)) exact = Math.max(exact, e.seq ?? -1)
    }
  }
  return exact >= 0 ? exact : any
}

// 报告全序比较器（§2.2 统一口径）：journal seq（report-accepted/report-committed 事件）第一全序、
// at 次级破平（同毫秒不可靠）、ver 再破平。store/gate/derive 各消费点共用同一口径，不再各比各的。
// R3-3：seq 锚按 (reportId, ver) 匹配事件——跨 key 交错时（d1/v1 → d2/v1 → d1/v2），旧 ver 的锚
// 不能被同 reportId 更高 ver 的事件顶替（否则旧清单被错误复活为"最新"）；报告无 ver 匹配任意事件
// 时回退该 reportId 的最大 seq（防御）。
export function reportOrderComparator(journal = []) {
  const seqOf = new Map() // reportId|ver → seq
  const maxSeqOf = new Map() // reportId → max seq
  for (const e of journal) {
    if ((e.type === "report-accepted" || e.type === "report-committed") && e.detail?.reportId) {
      seqOf.set(e.detail.reportId + "\u0000" + (e.detail.ver ?? 1), e.seq ?? -1)
      maxSeqOf.set(e.detail.reportId, Math.max(maxSeqOf.get(e.detail.reportId) ?? -1, e.seq ?? -1))
    }
  }
  return (a, b) => {
    const sa = seqOf.get(a?.reportId + "\u0000" + (a?.ver ?? 1)) ?? maxSeqOf.get(a?.reportId) ?? -1
    const sb = seqOf.get(b?.reportId + "\u0000" + (b?.ver ?? 1)) ?? maxSeqOf.get(b?.reportId) ?? -1
    if (sa !== sb) return sa > sb ? 1 : -1
    if ((a?.at ?? "") !== (b?.at ?? "")) return (a?.at ?? "") > (b?.at ?? "") ? 1 : -1
    return (a?.ver ?? 1) - (b?.ver ?? 1)
  }
}

// —— F1/F9 波身份解析 ——
// 派发 → waveId：dispatched.detail.waveId 直接事实优先；wave-assigned join（F9 迁移追加式，不改写既有行）；
// 两者皆无 → null（退化语义 B8：每条派发按 key 各自成波，列为迁移验收「迁移前后状态等价」的一部分）。
export function waveIdOf(journal, dispatchKey) {
  const dispatch = journal.find((e) => e.type === "dispatched" && e.detail?.key === dispatchKey)
  if (dispatch?.detail?.waveId) return dispatch.detail.waveId
  const assigned = journal.find((e) => e.type === "wave-assigned" && (e.detail?.dispatchKeys ?? []).includes(dispatchKey))
  return assigned?.detail?.waveId ?? null
}

// 已作废波（dispatch-superseded {waveId, reason}，F3 只增恢复边）→ 其派发 key 集合（含 wave-assigned join 解析）。
// 投影/快照/依赖/耗尽/回溯/在途统一以此为排除源。
export function supersededKeys(journal) {
  const superseded = new Set(journal.filter((e) => e.type === "dispatch-superseded" && e.detail?.waveId).map((e) => e.detail.waveId))
  if (superseded.size === 0) return new Set()
  const keys = new Set()
  for (const e of journal) {
    if (e.type !== "dispatched" || !e.detail?.key) continue
    const wid = e.detail.waveId ?? waveIdOf(journal, e.detail.key)
    if (wid && superseded.has(wid)) keys.add(e.detail.key)
  }
  return keys
}

// 创建前校验失败自动结清的派单 key 集合（dispatch-aborted {key, reason}）。
// 仅对受控首派（非续派、非人工门返工）且无后续交付/活动生效。
export function abortedKeys(journal = []) {
  const dispatches = new Map()
  const reportedBefore = new Set()
  const keys = new Set()
  for (const e of journal) {
    if (!e || typeof e !== "object") continue
    if (e.type === "dispatched" && typeof e.detail?.key === "string") {
      dispatches.set(e.detail.key, e.detail)
    } else if ((e.type === "report-committed" || e.type === "report-accepted") && typeof e.detail?.dispatchKey === "string") {
      reportedBefore.add(e.detail.dispatchKey)
    } else if (e.type === "dispatch-aborted") {
      const d = e.detail
      if (!d || typeof d !== "object" || Array.isArray(d)) continue
      if (typeof d.key !== "string" || !d.key || typeof d.reason !== "string" || !d.reason.trim()) continue
      const dispatch = dispatches.get(d.key)
      if (!dispatch || dispatch.managedBy !== "dsh-dispatch" || dispatch.continuation || dispatch.causeDecisionId) continue
      if (reportedBefore.has(d.key)) continue
      keys.add(d.key)
    }
  }
  return keys
}

function validScopeEntry(rel, artifactKind) {
  if (typeof rel !== "string" || typeof artifactKind !== "string") return false
  if (!rel.trim() || rel.trim() !== rel || !artifactKind.trim() || artifactKind.trim() !== artifactKind || path.isAbsolute(rel)) return false
  if (path.sep === "\\" && path.win32.parse(rel).root) return false
  const segments = rel.split(/[\\/]/)
  return segments.every((part, index) => part !== "." && part !== ".." && (part !== "" || index === segments.length - 1))
}

export function normalizedComparableScope(entries) {
  if (!Array.isArray(entries)) return null
  const out = []
  const norm = (rel) => (path.sep === "\\" ? rel.replaceAll("\\", "/") : rel)
  for (const entry of entries) {
    if (typeof entry === "string") {
      const sep = entry.lastIndexOf(":")
      if (sep <= 0 || sep === entry.length - 1) return null
      const rel = entry.slice(0, sep)
      const kind = entry.slice(sep + 1)
      if (!validScopeEntry(rel, kind)) return null
      out.push({ path: norm(rel), artifactKind: kind })
    } else if (entry && typeof entry === "object" && !Array.isArray(entry) && typeof entry.path === "string" && typeof entry.artifactKind === "string") {
      if (!validScopeEntry(entry.path, entry.artifactKind)) return null
      out.push({ path: norm(entry.path), artifactKind: entry.artifactKind })
    } else {
      return null
    }
  }
  return out
}

// 某会话身份（sessionId）关联的派单 key（映射匹配或零映射冻结身份）。
export function sessionKeysFor(journal = [], registry = null, sessionId, primaryKey = null) {
  const relatedKeys = new Set()
  if (typeof primaryKey === "string" && primaryKey) relatedKeys.add(primaryKey)
  if (!sessionId || typeof sessionId !== "string") return relatedKeys
  const mappings = registry && !registry.corrupt && registry.mappings && typeof registry.mappings === "object" ? registry.mappings : {}
  for (const [k, v] of Object.entries(mappings)) {
    if (v === sessionId) relatedKeys.add(k)
  }
  for (const e of journal) {
    if (e?.type !== "dispatched" || typeof e.detail?.key !== "string") continue
    const d = e.detail
    if (mappings[d.key]) continue
    if (d.expectedAgentId === sessionId || (d.managedBy === "dsh-dispatch" && (!d.continuation || d.rebuildsFreshSession) && d.deterministicTargetId === sessionId)) {
      relatedKeys.add(d.key)
    }
  }
  return relatedKeys
}

// 当前有效的作废写者人工核实解除投影（writer-released）：
// 解除须为完整可信的正向凭证；撤销、迟到活动等否定事实即使序号或归属损坏也不能被忽略。
export function releasedKeys(journal = [], registry = null) {
  const byKey = new Map()
  const sessionIds = new Set()
  const nonempty = (value) => typeof value === "string" && Boolean(value.trim())
  const identity = (value) => nonempty(value) && value === value.trim()
  const record = (value) => value && typeof value === "object" && !Array.isArray(value)
  if (!registry || registry.corrupt || !record(registry.mappings) || Object.values(registry.mappings).some((id) => !identity(id))) {
    return { byKey, sessionIds }
  }
  // 两个 journal 写入口都以已解析的行数 + 1 分配 seq。正向解除必须吻合原始行序；
  // 否定事实的 seq 损坏时以物理位置作保守屏障，后续实际重新核实仍可恢复，而非永久死门。
  const seqVerified = (e, index) => Number.isSafeInteger(e?.seq) && e.seq === index + 1
  const dispatches = new Map()
  const latestByKey = new Map()
  const knownSessions = new Set(Object.values(registry.mappings))
  for (const [index, e] of journal.entries()) {
    if (e?.type === "dispatched" && identity(e.detail?.key)) {
      const d = e.detail
      dispatches.set(d.key, d)
      if (identity(d.expectedAgentId)) knownSessions.add(d.expectedAgentId)
      if (d.managedBy === "dsh-dispatch" && (!d.continuation || d.rebuildsFreshSession) && identity(d.deterministicTargetId)) knownSessions.add(d.deterministicTargetId)
    }
    // 即使凭证其余字段损坏，也保留为该 key 的最新记录，不能退回更早的解除。
    if (e?.type === "writer-released" && identity(e.detail?.key)) latestByKey.set(e.detail.key, { rel: e, index })
  }
  const retired = supersededKeys(journal)
  for (const [key, { rel, index: releaseIndex }] of latestByKey) {
    if (!retired.has(key)) continue
    const dispatch = dispatches.get(key)
    if (!dispatch || dispatch.role !== "owner") continue
    const d = rel.detail
    if (!seqVerified(rel, releaseIndex) || !record(d) || !identity(d.sessionId) || !nonempty(d.method) || !nonempty(d.quote) || !nonempty(d.reason) || d.callerReported !== true) continue
    const sessionId = d.sessionId
    const waveId = waveIdOf(journal, key)
    const expectedSessionId = registry.mappings[key] ?? dispatch.expectedAgentId ?? (dispatch.managedBy === "dsh-dispatch" && (!dispatch.continuation || dispatch.rebuildsFreshSession) ? dispatch.deterministicTargetId : null)
    if (expectedSessionId !== sessionId || d.waveId !== waveId) continue
    const expectedScope = normalizedComparableScope(dispatch.writable)
    const actualScope = normalizedComparableScope(d.scope)
    if (!expectedScope || !actualScope || digestValue(expectedScope) !== digestValue(actualScope)) continue
    const relatedKeys = sessionKeysFor(journal, registry, sessionId, key)
    const invalidated = journal.some((e, index) => {
      if (!e || (seqVerified(e, index) ? e.seq <= rel.seq : index <= releaseIndex)) return false
      const ed = record(e.detail) ? e.detail : {}
      if (e.type === "writer-release-revoked" || e.type === "writer-activity" || (e.type === "writer-released" && !dispatches.has(ed.key))) {
        // 能按 key 或会话归属时仅失效关联解除；两个锚都不可核对时，保守失效此前所有解除。
        const keyKnown = identity(ed.key) && dispatches.has(ed.key)
        const sessionKnown = identity(ed.sessionId) && knownSessions.has(ed.sessionId)
        return (!keyKnown && !sessionKnown) || ed.sessionId === sessionId || (keyKnown && relatedKeys.has(ed.key))
      }
      if (e.type === "report-committed" || e.type === "report-accepted") {
        return typeof ed.dispatchKey === "string" && relatedKeys.has(ed.dispatchKey)
      }
      return false
    })
    if (invalidated) continue
    byKey.set(key, {
      key,
      waveId,
      sessionId,
      method: d.method,
      quote: d.quote,
      reason: d.reason,
      seq: rel.seq,
      at: rel.at ?? null,
    })
    sessionIds.add(sessionId)
  }
  return { byKey, sessionIds }
}

// 波分组（journal 序）：{waveId|null, keys[]}[]；无 waveId 事实按 key 各自成波（退化语义）。
// wave-assigned join 解析（F9 迁移追加式事实，与 waveIdOf 同源）：迁移赋号的派发必须按其波分组，
// 否则 retire/在途卡等消费点对迁移波一律判「未知波」（retire 恢复边死门）。
export function waveGroups(journal) {
  const assigned = new Map() // 预建 join 索引：dispatchKey → waveId（O(n)，避免逐条 waveIdOf 的 O(n²)）
  for (const e of journal) {
    if (e.type === "wave-assigned" && e.detail?.waveId && Array.isArray(e.detail?.dispatchKeys)) {
      for (const k of e.detail.dispatchKeys) if (!assigned.has(k)) assigned.set(k, e.detail.waveId)
    }
  }
  const groups = []
  const index = new Map()
  for (const e of journal) {
    if (e.type !== "dispatched" || !e.detail?.key) continue
    const wid = e.detail.waveId ?? assigned.get(e.detail.key) ?? null
    const groupKey = wid ?? `key:${e.detail.key}`
    let group = index.get(groupKey)
    if (!group) {
      group = { waveId: wid, keys: [] }
      index.set(groupKey, group)
      groups.push(group)
    }
    group.keys.push(e.detail.key)
  }
  return groups
}

// —— F2 轮次唯一投影 ——
// 投影输入集钉死：kind=deliver 且 outcome=delivered 且非 superseded 波；blocked 报告不入投影；
// 旧报告无 waveId 回退按 dispatchKey 独立条目（与 max 口径等价，防御性）。
// 唯一权威源：每包 max(已交付报告 round 字段)，round 由派发事件抄写（P4，成员不填）；
// 报告上的 waveId 仅作展示字段，投影判定一律经 dispatchKey join journal 解析（杜绝新旧双源分叉）。
// 去重由 max 天然完成，不另设 waveId 去重步骤；同 key 多 ver 取最大 ver 唯一化（F7 防御）。
// —— §6.1 每包完整清单基线（用户拍板：paths 是完整交付清单，不是增量） ——
// 每包有效基线 = 该包按 journal 提交序（report-accepted/report-committed 全序锚）选择的
// 最新一条未作废且 outcome=delivered 的报告；同 key 多 ver 由报告文件唯一性（当前 ver 覆盖）收敛，
// 缺 journal 事件的报告按 at 稳定序补尾（P1：报告是事实源，不因事件缺失丢弃）。
// lead-refresh 来源报告（origin=user-authorized-lead-refresh）同样入选——形成待评审基线，
// 但不推高 Owner 投影轮（§6.2.1：不充当 Owner 新一轮派单、不消耗自主轮次）。
// 返回 Map<pkg, {report, seq, round}>：round 为展示轮（refresh 报告继承包内非 refresh 最大轮，无则 0）。
export function deliverBaselines({ journal = [], reports = [], groupedByStage = false }) {
  const excluded = new Set([...supersededKeys(journal), ...abortedKeys(journal)])
  const later = reportOrderComparator(journal)
  const latest = new Map()
  const lifeCurrent=reportLifeIsCurrent(journal)
  for (const r of reports) {
    if (r.role !== "owner" || r.kind !== "deliver" || !lifeCurrent(r)) continue
    if (r.payload?.outcome !== "delivered" || r.effect === "recordRecheck") continue
    if (r.dispatchKey != null && excluded.has(r.dispatchKey)) continue
    const key = groupedByStage ? `${r.stage ?? ""}\u0000${r.package ?? null}` : (r.package ?? null)
    const prev = latest.get(key)
    if (!prev || later(r, prev) > 0) latest.set(key, r)
  }
  const seqOf = new Map()
  for (const e of journal) {
    if ((e.type === "report-accepted" || e.type === "report-committed") && e.detail?.reportId) {
      seqOf.set(e.detail.reportId + "\u0000" + (e.detail.ver ?? 1), e.seq ?? 0)
    }
  }
  const out = new Map()
  for (const [key, report] of latest) {
    out.set(key, { report, seq: seqOf.get(report.reportId + "\u0000" + (report.ver ?? 1)) ?? 0, round: report.round ?? 0, stage: report.stage ?? null, package: report.package ?? null })
  }
  return out
}

// 旧导出兼容：有效 delivered 报告集合 = 各包基线报告（每包一条）。
export function effectiveDelivers({ journal = [], reports = [] }) {
  return [...deliverBaselines({ journal, reports }).values()].map((b) => b.report)
}

// 每包投影轮（唯一算法）：Map<pkg, round>；produce/respond 轮次 = 投影轮 + 1（该包最大派发 round + 1）。
// §6.2.1：lead-refresh 报告不推高投影轮（refresh 报告 round 继承自包内非 refresh 报告的最大轮）。
export function projectRounds({ journal = [], reports = [] }) {
  const rounds = new Map()
  const baselines = deliverBaselines({ journal, reports })
  // 先扫全部 delivered 报告取包内非 refresh 最大轮（superseded/blocked 排除口径与 baselines 一致）
  const excluded = new Set([...supersededKeys(journal), ...abortedKeys(journal)])
  for (const r of reports) {
    if (r.role !== "owner" || r.kind !== "deliver") continue
    if (r.payload?.outcome !== "delivered") continue
    if (r.dispatchKey != null && excluded.has(r.dispatchKey)) continue
    if (r.origin === "user-authorized-lead-refresh") continue
    const pkg = r.package ?? null
    const round = r.round ?? 1
    if (!rounds.has(pkg) || round > rounds.get(pkg)) rounds.set(pkg, round)
  }
  // 无非 refresh 报告但有 refresh 基线的包：轮 0（已形成待评审基线、未消耗 Owner 轮次）
  for (const pkg of baselines.keys()) if (!rounds.has(pkg)) rounds.set(pkg, 0)
  return rounds
}

// —— 有效 blocked（seq 因果，导出纯函数：nextWave 静止卡判定与 derive 的 F5 消费规则 2 共用）——
// 语义：blocked 只对"当前范围承诺"有效。锚 = 该包最新 owner 报告（blocked）所属派发的 journal seq；
// 锚之后出现同包 owner 派发（Lead 扩权重派）或任意重拆（packages-planned/re-planned）= 新范围承诺
// 已在场，旧 blocked 降级为派单卡上下文（cli 重派时内嵌原因），不再静止。
// 因果用 journal seq 全序（与 reviewChainFingerprint 同口径：report-accepted seq 第一全序、at 次级破平、
// ver 再破平），不用墙钟 at 比较——同毫秒误判、时钟回拨误静止。
// 报告全序也用于"最新 owner 报告"选取（旧实现 at 比较同样受墙钟影响）。
// 返回 Map<pkg, 报告>（键即有效 blocked 包集合，值为该包最新 blocked 报告，供静止卡文案与 F5 判定）。
export function effectiveBlockedSet({ journal = [], reports = [], packages = null }) {
  const ids = Array.isArray(packages) ? packages.map((p) => p.id) : [null]
  // 单次扫描建索引：报告 seq / 派发 seq / 每包 blocked-resolved 事件（§6.3 按包恢复）
  const dispatchSeq = new Map()
  const resolved = []
  for (const e of journal) {
    if (e.type === "dispatched" && e.detail?.key) dispatchSeq.set(e.detail.key, e.seq ?? -1)
    else if (e.type === "blocked-resolved") resolved.push(e)
  }
  // 与有效交付基线共用 (reportId, ver) 提交序，不能按 reportId 混淆不同版本。
  const compareReports = reportOrderComparator(journal)
  const blockedExcluded = new Set([...supersededKeys(journal), ...abortedKeys(journal)])
  const lastOfPkg = new Map(),lifeCurrent=reportLifeIsCurrent(journal)
  for (const r of reports) {
    if (r.role !== "owner" || r.kind !== "deliver" || r.origin === "user-authorized-lead-refresh" || !lifeCurrent(r)) continue
    // R3-4/§6.1：整波作废的报告不参与 blocked 投影——部分交付波（A blocked、B 未交）retire 后，
    // A 的 blocked 报告随波忽略（回到上一条未作废 delivered 基线），nextWave 正常重派 A 而非漏派。
    if (r.dispatchKey != null && blockedExcluded.has(r.dispatchKey)) continue
    const pkg = r.package ?? null
    const prev = lastOfPkg.get(pkg)
    if (!prev || compareReports(r, prev) > 0) lastOfPkg.set(pkg, r)
  }
  const out = new Map()
  for (const id of ids) {
    const r = lastOfPkg.get(id)
    if (r?.payload?.outcome !== "blocked") continue
    // 锚找不到（旧形状无 dispatchKey / journal 缺派发事件）→ -1。
    const anchor = r.dispatchKey != null ? (dispatchSeq.get(r.dispatchKey) ?? -1) : -1
    // §6.3（F-N3）：计划变更（重拆）与新派发都不再自动解除 blocked——被恢复的包必须由
    // 已获用户明确方向的 Lead 显式选择：package-recovery 卡经用户确认后写 blocked-resolved 事件。
    // 事件必须晚于 blocked 报告锚，且绑定的 dispatchKey/报告版本与当前 blocked 报告匹配
    // （旧恢复事件不得解除新 blocked 版本；重放不消费新版本）。
    const reportVersion = r.ver ?? 1
    const resolvedBy = resolved.some((e) => (e.seq ?? -1) > anchor
      && (e.detail?.package ?? null) === id
      && e.detail?.dispatchKey === r.dispatchKey
      && (e.detail?.reportVersion ?? 1) === reportVersion)
    if (resolvedBy) continue
    out.set(id, r)
  }
  return out
}

// 真实 retry 与实际回应的共享因果。保留引起恢复的原 blocked 版本，不能用同 key 后来的更正代替新派单。
// 返回实际当前阶段/包实例的派发（含作废，以免回落旧范围）、每单当前有效回应及精确恢复锚。
export function ownerResponseFacts({journal,reports,ids,stage,stageEntrySeq}) {
  const modern=journal[0]?.detail?.protocol==='lease/1'
  const active=new Set(ids),excluded=new Set([...supersededKeys(journal),...abortedKeys(journal)])
  const entry=stageEntrySeq??journal.findLast(e=>e.type==='stage-advanced'||e.type==='task-opened')?.seq
  const lives=modern?packageLives(journal,entry):null,byPkg=new Map(ids.map(pkg=>[pkg,{dispatches:[],responses:new Map(),recoveries:[]}]))
  const dispatches=new Map(),commits=new Map()
  const ref=r=>r.reportId+'@'+(r.ver??1),pkgOf=d=>d.package??null
  for(const e of journal){
    if(e.type==='dispatched'&&e.detail?.role==='owner'){
      const d=e.detail,pkg=pkgOf(d)
      if(!active.has(pkg)||modern&&(d.stageEntrySeq!==entry||d.packageLife!==lives.get(pkg)?.life||stage!==undefined&&d.stage!==stage))continue
      dispatches.set(d.key,e);byPkg.get(pkg).dispatches.push(e)
    }
    if((e.type==='report-committed'||e.type==='report-accepted')&&e.detail?.reportId)commits.set(ref(e.detail),e.seq??-1)
  }
  const history=new Map()
  for(const report of reports){
    const d=dispatches.get(report.dispatchKey),pkg=pkgOf(report),seq=commits.get(ref(report))??-1
    if(!d||pkgOf(d.detail)!==pkg||report.role!=='owner'||report.kind!=='deliver'||!['delivered','blocked'].includes(report.payload?.outcome)||seq<=(d.seq??-1)||modern&&(report.stageEntrySeq!==entry||report.packageLife!==d.detail.packageLife||report.stage!==d.detail.stage||report.commitSeq!==seq))continue
    history.set(ref(report),{report,dispatch:d,seq})
    if(excluded.has(report.dispatchKey))continue
    const responses=byPkg.get(pkg).responses,last=responses.get(report.dispatchKey)
    if(!last||last.seq<seq)responses.set(report.dispatchKey,{report,dispatch:d,seq})
  }
  for(const e of journal){
    if(e.type!=='blocked-resolved'||e.detail?.action!=='retry')continue
    const pkg=pkgOf(e.detail),d=dispatches.get(e.detail.dispatchKey)
    if(!d||pkgOf(d.detail)!==pkg||excluded.has(e.detail.dispatchKey))continue
    const source=[...history.values()].find(r=>r.dispatch===d&&(r.report.ver??1)===(e.detail.reportVersion??1)&&r.seq<e.seq&&(!modern||r.report.payload.outcome==='blocked'))
    if(!source)continue
    byPkg.get(pkg).recoveries.push({seq:e.seq,dispatch:d,source:source.report})
  }
  return byPkg
}

// 只看指定回应的真实派发；已有回应若作废、blocked 或仍未兑现 retry，不作为完成证明。
// 即使此前同一选择已提交过，最新尚未完成的材料单也不能靠较早报告恢复较宽范围。
export function ownerResponseCompletion(facts,matches,after=0){
  const relevant=facts.dispatches.filter(d=>d.seq>after&&matches(d.detail)),last=relevant.at(-1)
  const retrySeq=Math.max(after,...facts.recoveries.filter(r=>r.seq>after&&matches(r.dispatch.detail)).map(r=>r.seq))
  const response=last&&facts.responses.get(last.detail.key)
  return {last,response,retrySeq,completed:response&&last.seq>retrySeq&&response.report.payload.outcome==='delivered'&&response.report.effect===last.detail.effect?response:null}
}

// 检查观察的写资格与 retry 的实际回应共用此锚。只判断提交当时的前缀，
// 已合法提交的旧观察仍留在后续失败历史里，不因后来正常派发而被删除。
export function currentObservationDispatch(journal,dispatch,reports){
  if(!dispatch?.detail)return false
  const d=dispatch.detail,pkg=d.package??null,entry=journal.findLast(e=>e.type==='stage-advanced'||e.type==='task-opened')?.seq
  if(d.stageEntrySeq!==entry||supersededKeys(journal).has(d.key)||abortedKeys(journal).has(d.key))return false
  const facts=ownerResponseFacts({journal,reports,ids:[pkg],stage:d.stage,stageEntrySeq:entry}).get(pkg)
  const {last,retrySeq}=ownerResponseCompletion(facts,()=>true)
  return last?.seq===dispatch.seq&&dispatch.seq>retrySeq
}

// 波选择与派单反馈共用实际尚未兑现的恢复锚；同名新实例和作废报告已在 ownerResponseFacts 排除。
export function pendingRecoverySource(facts){
  const retry=facts?.recoveries.at(-1)
  return retry&&![...facts.responses.values()].some(r=>r.dispatch.seq>retry.seq)?retry:null
}
function pendingRecoveryRetries({journal,reports,ids,stage,stageEntrySeq}) {
  const facts=ownerResponseFacts({journal,reports,ids,stage,stageEntrySeq})
  return new Set([...facts].filter(([,f])=>pendingRecoverySource(f)).map(([pkg])=>pkg))
}

// —— F1/F3 在途批次（唯一实现；derive / cli 在途重建 / intake 提示 / plan 重拆四处共用）——
// 波与波永远串行（F1 模型基线）：存在任何未 superseded 的未结波 → 该波在途（wait-inflight）。
// 未结波 = 同 waveId 的派发集合中至少一条尚无报告（settled = 报告的 dispatchKey 集合）；
// 多包部分交付只等未交付包（open，组合评审等齐语义）。
// 无 waveId 退化：每条派发按 key 各自成波，与现状「尾部连续批次」判定等价（B8）。
// 返回 journal 序最早未结波 {waveId|null, entries, open}；全部已结 → null。
export function inflightBatch({ journal = [], reports = [] }) {
  const settled = new Set(reports.map((r) => r.dispatchKey))
  const excluded = new Set([...supersededKeys(journal), ...abortedKeys(journal)])
  for (const group of waveGroups(journal)) {
    const openKeys = group.keys.filter((k) => !settled.has(k) && !excluded.has(k))
    if (openKeys.length === 0) continue
    const entries = journal.filter((e) => e.type === "dispatched" && group.keys.includes(e.detail?.key)).map((e) => e.detail)
    return { waveId: group.waveId, entries, open: entries.filter((d) => openKeys.includes(d.key)) }
  }
  return null
}

// 只认完整合同；仅记包名的旧事件会切断可证明的连续性。
export const isPackagePlanEvent = (event) => ["packages-planned", "re-planned", "packages-model-materialized"].includes(event.type)

export function packageInstancesOf(journal, packages, stageEntrySeq) {
  if(journal[0]?.detail?.protocol==="lease/1")return new Map([...packageLives(journal,stageEntrySeq)].map(([id,row])=>[id,{stageEntrySeq,package:id,planStartSeq:row.version}]))
  const contract = (p) => digestValue({ model: p.model ?? null, writable: p.writable, done: p.done, dependsOn: p.dependsOn ?? [] })
  const ids = packages?.length ? packages.map((p) => p.id) : [null]
  let plan=[]
  let current = new Map([[null, { planStartSeq: journal.find((e) => e.type === "task-opened")?.seq ?? 0, fingerprint: null }]])
  for (const event of journal) {
    if (!isPackagePlanEvent(event)&&event.type!=="package-resources-committed") continue
    const items = event.type==="package-resources-committed"?applyPackageChanges(plan,event.detail.delta):event.detail?.items
    if(Array.isArray(items))plan=items
    if (!Array.isArray(items) || !Number.isSafeInteger(event.seq) || event.seq < 1 ||
        items.some((p) => !p || typeof p.id !== "string" || !Array.isArray(p.writable) || !Array.isArray(p.done)) ||
        new Set(items.map((p) => p.id)).size !== items.length) { current = new Map(); continue }
    const contracts = items.length ? items.map((p) => [p.id, contract(p)]) : [[null, null]]
    current = new Map(contracts.map(([id, fingerprint]) => {
      const previous = current.get(id)
      return [id, previous?.fingerprint === fingerprint ? previous : { planStartSeq: event.seq, fingerprint }]
    }))
  }
  return new Map(ids.flatMap((id) => {
    const entry = current.get(id)
    const expected = id == null ? null : contract(packages.find((p) => p.id === id))
    return entry?.fingerprint === expected ? [[id, { stageEntrySeq, package: id, planStartSeq: entry.planStartSeq }]] : []
  }))
}

// 人工返工抵扣只取卡片、决定、派发、有效交付能按提交序闭合的因果链。
function humanReworkRounds({ journal, reports, decisions, stage, stageEntrySeq, rounds }) {
  const issued = new Map(), committed = new Map(), dispatches = new Map(), commits = new Map()
  const putUnique = (map, key, event) => map.set(key, map.has(key) ? null : event)
  for (const event of journal) {
    const d = event.detail ?? {}
    if (event.type === "decision-issued") putUnique(issued, d.decisionId, event)
    if (event.type === "decided") putUnique(committed, d.decisionId, event)
    if (event.type === "dispatched") putUnique(dispatches, d.key, event)
    if (["report-accepted", "report-committed"].includes(event.type)) putUnique(commits, d.reportId + "\u0000" + (d.ver ?? 1), event)
  }
  const authorization = (decision) => {
    const card = issued.get(decision.decisionId), answer = committed.get(decision.decisionId)
    if (!card || !answer || !decision.gateId || !(card.seq > stageEntrySeq && answer.seq > card.seq) ||
        (card.detail.stage != null && card.detail.stage !== stage) || (decision.stageEntrySeq != null && decision.stageEntrySeq !== stageEntrySeq) ||
        card.detail.gateId !== decision.gateId || (answer.detail.choiceN??answer.detail.choice)!==(decision.choiceN??decision.choice) || !choiceMatches(card.detail,decision)) return null
    return { card, answer, decision }
  }
  const valid = new Map()
  for (const d of decisions) {
    if (!isRework(d) && !["rework-rerun", "rework-unfixed"].includes(d.grant)) continue
    const auth = authorization(d)
    if (auth) putUnique(valid, d.decisionId, auth)
  }
  const excluded = new Set([...supersededKeys(journal), ...abortedKeys(journal)])
  const credited = new Map()
  const consumed = new Map()
  for (const r of [...reports].sort(reportOrderComparator(journal))) {
    const pkg = r.package ?? null
    if (r.role !== "owner" || r.kind !== "deliver" || r.payload?.outcome !== "delivered" ||
        r.origin === "user-authorized-lead-refresh" || excluded.has(r.dispatchKey) ||
        !Number.isSafeInteger(r.round) || r.round < 1 || r.round > (rounds.get(pkg) ?? 0)) continue
    const dispatch = dispatches.get(r.dispatchKey), report = commits.get(r.reportId + "\u0000" + (r.ver ?? 1))
    const d = dispatch?.detail
    if (!d || !(report?.seq > dispatch.seq) || d.kind !== "respond" || d.role !== "owner" ||
        d.round !== r.round || (d.package ?? null) !== pkg || (d.stage != null && d.stage !== stage)) continue
    const origin = valid.get(d.causeDecisionId)
    if (!origin || !isRework(origin.decision) || !(dispatch.seq > origin.answer.seq)) continue
    const earlier = [...dispatches.values()].filter((e) => e && !excluded.has(e.detail.key) && e.seq < dispatch.seq &&
      e.detail.causeDecisionId === d.causeDecisionId && (e.detail.package ?? null) === pkg).sort((a, b) => b.seq - a.seq)[0]
    const followups = [...valid.values()].filter((a) => a && a.decision.decisionId !== d.causeDecisionId &&
      a.decision.gateId === origin.decision.gateId && (a.card.detail.causeDecisionId ?? d.causeDecisionId) === d.causeDecisionId &&
      a.card.seq > (earlier?.seq ?? origin.answer.seq) && a.answer.seq < dispatch.seq &&
      (a.decision.grant !== "rework-unfixed" || a.decision.packages?.includes(pkg) || a.card.detail.reworkStalemate?.includes(String(pkg))))
    const auth = d.reworkAuthorizationId != null
      ? (d.reworkAuthorizationId === d.causeDecisionId && !earlier ? origin : followups.find((a) => a.decision.decisionId === d.reworkAuthorizationId))
      : (earlier ? (followups.length === 1 ? followups[0] : null) : (followups.length === 0 ? origin : null))
    if (!auth) continue
    if (!credited.has(pkg)) { credited.set(pkg, new Set()); consumed.set(pkg, new Set()) }
    if (consumed.get(pkg).has(auth.decision.decisionId) || credited.get(pkg).has(r.round)) continue
    consumed.get(pkg).add(auth.decision.decisionId)
    credited.get(pkg).add(r.round)
  }
  return credited
}

function roundLimits({ journal, decisions, reports, packages, stage, stageEntrySeq, rounds, maxRounds }) {
  const instances = packageInstancesOf(journal, packages, stageEntrySeq)
  const credits = humanReworkRounds({ journal, reports, decisions, stage, stageEntrySeq, rounds })
  const legacy = new Set(decisions.filter((d) => d.grant === "extra-round" && !d.kind && !d.roundLimit && d.decisionId &&
    !journal.some((e) => e.detail?.decisionId === d.decisionId && (e.detail?.roundLimit != null || e.detail?.kind != null || e.type === "decided" && superseded(e.detail)))).map((d) => d.decisionId))
  const floors = new Map()
  const issued = new Map()
  const counted = new Set()
  for (const event of journal) {
    const d = event.detail ?? {}
    if (event.type === "decision-issued") issued.set(d.decisionId, issued.has(d.decisionId) ? null : event)
    if (event.type !== "decided" || d.kind !== "round-limit" || d.grant !== "extra-round" || counted.has(d.decisionId)) continue
    counted.add(d.decisionId)
    const card = issued.get(d.decisionId)
    const binding = d.roundLimit
    if (!card || !(card.seq < event.seq) || binding?.stage !== stage || binding?.stageEntrySeq !== stageEntrySeq ||
        !choiceMatches(card.detail,d,"extra-round") ||
        (card.detail.kind === "round-limit" && digestValue(card.detail.roundLimit) !== digestValue(binding)) || !Array.isArray(binding.exhausted)) continue
    for (const row of binding.exhausted) {
      const instance = instances.get(row?.package)
      if (!instance || digestValue(instance) !== digestValue(row.instance) ||
          !Number.isSafeInteger(row.used) || !Number.isSafeInteger(row.limit) || row.used < row.limit ||
          !Number.isSafeInteger(Math.max(row.limit, row.used) + 1)) continue
      const lowerBound = Math.max(row.limit, row.used) + 1
      floors.set(row.package, Math.max(floors.get(row.package) ?? 0, lowerBound))
    }
  }
  return (pkg) => ({ package: pkg, instance: instances.get(pkg) ?? null, round: rounds.get(pkg) ?? 0,
    used: (rounds.get(pkg) ?? 0) - (credits.get(pkg)?.size ?? 0), limit: Math.max(maxRounds + legacy.size, floors.get(pkg) ?? 0) })
}

// 当前评审证据选择：新语义以派发而非报告新提交时间锚定执行合同。
// 同一选择供波次、门禁、人工门摘要和裁决派单消费；旧任务保留原报告选择。
export function currentReviewEvidence({ reports = [], journal = [], stage = null, stageEntrySeq = 0, executionFloor }) {
  const compare = reportOrderComparator(journal)
  const legacy = executionFloor === undefined
  const excluded = new Set([...supersededKeys(journal), ...abortedKeys(journal)])
  const dispatches = new Map(), commits = new Map()
  for (const e of journal) {
    const d = e.detail ?? {}
    if (e.type === "dispatched") dispatches.set(d.key, dispatches.has(d.key) ? null : e)
    if (e.type === "report-committed") commits.set(d.reportId + "\u0000" + (d.ver ?? 1), e)
  }
  const dispatchOf = (r) => dispatches.get(r?.dispatchKey)
  const committed = (r) => commits.get(r?.reportId + "\u0000" + (r?.ver ?? 1))
  const frozen = (text, digest) => typeof text === "string" && Boolean(text) && digestBytes(Buffer.from(text, "utf8")) === digest
  const requests=journal.filter(e=>e.type==='artifact-retake-requested'&&e.detail.purpose==='expert-evidence'&&e.detail.effect==='recordRecheck'&&e.detail.stageEntrySeq===stageEntrySeq)
  const facts=requests.length?ownerResponseFacts({journal,reports,ids:[...new Set(requests.map(e=>e.detail.package??null))],stage,stageEntrySeq}):new Map()
  const evidenceFloor=Math.max(0,...requests.map(e=>ownerResponseCompletion(facts.get(e.detail.package??null),d=>d.retakeFor===e.detail.requestId&&d.effect==='recordRecheck'&&digestValue(d.evidence)===digestValue(e.detail.evidence),e.seq).completed?.seq??0))
  const current = reports.filter((r) => {
    if (r.kind !== "review" || !["challenger", "expert"].includes(r.role)) return false
    if (legacy) return true
    const e = dispatchOf(r), c = committed(r), d = e?.detail
    return executionFloor !== null && Number.isSafeInteger(executionFloor) && !excluded.has(r.dispatchKey) &&
      e?.seq > Math.max(executionFloor, stageEntrySeq,evidenceFloor) && d.stage === stage && r.stage === stage && d.role === r.role &&
      d.kind === (r.role === "challenger" ? "review" : "verdict") && c?.seq > e.seq && c.detail.dispatchKey === d.key && c.detail.role === r.role &&
      Array.isArray(d.reviewBaseline) && frozen(d.prompt, d.lease?.deliveryRef?.digest ?? d.promptDigest) && (d.lease || !d.continuation || frozen(d.promptFull, d.promptFullDigest))
  })
  const challenger = lastOf(current, (r) => r.role === "challenger", compare)
  // Expert 必须在当前组合 Challenger 实际提交之后获派，迟到旧裁决或同 key 重交不补齐这一因果。
  const expert = lastOf(current, (r) => r.role === "expert" && (legacy || challenger && dispatchOf(r)?.seq > committed(challenger)?.seq), compare)
  const covers = (review, base, id) => {
    if (legacy) return true
    const d = dispatchOf(review)
    return Boolean(base?.seq > 0 && d?.seq > base.seq && d.detail.reviewBaseline.some((row) => (row.package ?? null) === id && row.reportId === base.report.reportId && row.ver === (base.report.ver ?? 1)))
  }
  return { challenger, expert, covers }
}

// 返回波组描述符：
//   {kind:"produce"|"respond", role:"owner", round, owners:[{package,round,continuation}]}
//   {kind:"review",  role:"challenger", round, scope?, continuation}   // 多包组合评审 scope="consolidation"
//   {kind:"verdict", role:"expert", round, continuation}  // continuation = 已有 expert 报告（重裁续派，台账门槛 3）
//   {kind:"gate"} | {kind:"converge-user", reason}
// owners 的 package 为 null 表示单 owner 匿名包；continuation = 该包该角色已有报告（增量续派）。
export function expertWaitSource(expert,journal){
  const dispatch=expert&&journal.find(e=>e.type==="dispatched"&&e.detail.key===expert.dispatchKey)
  const verdict=expert?.payload?.verdict
  const outcome=typeof verdict==="string"?verdict:verdict?.outcome
  if(!dispatch||!["choose-option","need-more-evidence","escalate-to-user"].includes(outcome))return null
  return {reportId:expert.reportId,ver:expert.ver??1,commitSeq:expert.commitSeq,stageEntrySeq:dispatch.detail.stageEntrySeq,reviewBaseline:dispatch.detail.reviewBaseline,requires:expert.requires,technical:outcome,...(expert.payload.recommendation!==undefined?{recommendation:expert.payload.recommendation}:{}),verdict}
}

// 已冻结复验仅在原检查及真实直接依据仍可核验时派发；不因 blocked 重新按宽材料修复。
function sameRetakeRecheck(request,plan,projection,id){
  const recheck=request.recheck,ready=plan?.rechecks.get(id)
  return Boolean(recheck&&ready&&digestValue(ready)===digestValue(recheck)&&recheck.requires.every(ref=>projection.evidence.valid(ref)))
}

export function nextWave({ scenePolicy: sp, reports, extraRounds = 0, packages = null, journal = [], decisions = [], stage = null, stageEntrySeq = 0, executionFloor, projection=null, failurePlan=null }) {
  const items = Array.isArray(packages) ? packages : null
  const ids = items ? items.map((p) => p.id) : [null]
  const depsOf = (id) => items?.find((p) => p.id === id)?.dependsOn ?? []

  // F2 唯一算法：轮次 = 每包 max(已交付报告 round) 投影；报告计数口径删除。
  // lead-refresh 报告不推高投影轮（§6.2.1），但形成待评审基线（delivered 判定含 refresh）。
  // 轮次不因同名包移除重加入或配置变化而退回；材料与检查仍按实际 life 隔离。
  const rounds = projectRounds({ journal, reports: projection?.budgetReports ?? reports })
  const roundOf = (id) => rounds.get(id) ?? 0
  // §6.1/§6.2.1 每包完整清单基线：Map<pkg, {report, seq, round}>——delivered 判定与评审覆盖
  // （challenger 报告须晚于基线提交）都以基线身份为准，刷新报告自动触发重新评审。
  const baselines = deliverBaselines({ journal, reports })
  const lastDeliverAt = (id) => baselines.get(id)?.report.at ?? ""
  // B10/§6.2.1：依赖就绪 = 依赖包已形成有效完整基线（含 Lead 刷新来源，round=0 也算），
  // 不再以 Owner 投影轮 > 0 判断——只有刷新基线的包不应卡住依赖包派发。
  const depsSatisfied = (id) => depsOf(id).every(d=>projection?projection.validMaterials.has(d):baselines.has(d))

  // —— 每包状态推导（F2 按包计轮：轮 = 该包投影轮）——
  // latest challenger review 评审"当轮已交付活跃包"组合
  const compareReports = reportOrderComparator(journal)
  let { challenger, expert, covers } = currentReviewEvidence({ reports, journal, stage, stageEntrySeq, executionFloor })
  if(projection){
    const valid=r=>r&&projection.evidence.valid({taskInstance:journal[0].detail.taskInstance,type:"review",stage:r.stage,stageEntrySeq:r.stageEntrySeq,package:r.package??null,packageLife:r.packageLife??null,reportId:r.reportId,ver:r.ver??1,commitSeq:r.commitSeq})
    if(challenger?.payload?.recommendation==="accept"&&!valid(challenger)){challenger=null;expert=null}
    if((typeof expert?.payload?.verdict==="string"?expert.payload.verdict:expert?.payload?.verdict?.outcome)==="accept"&&!valid(expert))expert=null
  }
  const historyChallenger = lastOf(reports, (r) => r.role === "challenger" && r.kind === "review", compareReports)
  const historyExpert = lastOf(reports, (r) => r.role === "expert" && r.kind === "review", compareReports)

  // 有效 blocked（produce/respond 静止卡判定源）：seq 因果统一投影（effectiveBlockedSet，与 derive 的
  // F5 消费规则 2 同源）——该包最新 owner 报告为 blocked，且锚（报告所属派发的 journal seq）之后无
  // 同包 owner 派发、无任意重拆；blocked 只对"当前范围承诺"有效。
  // 消费动机：blocked 不入投影轮（F2）→ roundOf 恒 0 → 轮次上限永不触发，历史上会无限重派同形状派单。
  const blockedP = effectiveBlockedSet({ journal, reports, packages: items })
  const pendingRetries = pendingRecoveryRetries({ journal, reports, ids,stage,stageEntrySeq })

  // 当轮包集合 = 活跃包中已交付、且交付时间晚于上一份 challenger 评审（同轮修订不再重评）
  // 简化口径：包的最新交付是否晚于其最近一次被评审时的交付。用事实近似：直接按下面每包状态机判定。
  const state = ids.map((id) => {
    const round = roundOf(id)
    return { id, round, delivered: baselines.has(id), depsOk: depsSatisfied(id) }
  })
  const byId = new Map(state.map((s) => [s.id, s]))

  // 判定"包 p 的最新交付是否已被最新 challenger 评审覆盖"：
  // 首选报告内快照 reviewedPackages（registerReview 时 runtime 写入：评审时各包最新轮次，P4）。
  // 覆盖 = 该包当前轮 <= 快照轮次；快照缺失该包或轮次更高 = 未覆盖。旧形状/无字段退化为 at 近似。
  // §6.2/§6.2.1 补充：评审还必须晚于该包基线提交（challengerSeq >= baselineSeq）——
  // 刷新报告或迟到重交形成新基线后，旧评审不再视为覆盖，自动进入重新评审。
  const challengerSeq = challenger ? journalSeqOf(journal, challenger) : -1
  const reviewedP = new Set()
  if (challenger) {
    if (Array.isArray(challenger.reviewedPackages) && challenger.reviewedPackages.every((e) => e && typeof e === "object")) {
      const snap = new Map(challenger.reviewedPackages.map((e) => [e.package ?? null, e.round]))
      for (const s of state) {
        if (!s.delivered) continue
        const base = baselines.get(s.id)
        if (challengerSeq >= 0 && base && challengerSeq < base.seq || !covers(challenger, base, s.id)) continue
        const snapRound = snap.get(s.id)
        if (snapRound !== undefined && s.round <= snapRound) reviewedP.add(s.id)
      }
    } else if (executionFloor === undefined && Array.isArray(challenger.reviewedPackages)) {
      for (const p of challenger.reviewedPackages) reviewedP.add(p ?? null)
    } else if (executionFloor === undefined) {
      for (const s of state) {
        if (s.delivered && lastDeliverAt(s.id) <= challenger.at) reviewedP.add(s.id)
      }
    }
  }

  // §5 归属解析：rework 目标 = must-fix scope 并集（all-covered 或 packages.ids 精确点名）
  const scopeOf = (review) => reworkScopePackages(review)
  const challengerScope = challenger ? scopeOf(challenger) : { all: false, ids: new Set() }
  const recommendation = challenger?.payload?.recommendation
  const verdictOutcome = (typeof expert?.payload?.verdict==="string"?expert.payload.verdict:expert?.payload?.verdict?.outcome)
  // 裁决新鲜度（F8 聚合，§6.2 基线口径）：专家结论必须晚于全部活跃已交付包的最新基线——
  // journal seq 全序优先（含刷新/迟到重交形成的新基线），报告缺事件（旧任务）回退 at 墙钟近似。
  const expertSeq = expert ? journalSeqOf(journal, expert) : -1
  const deliveredIds = ids.filter((id) => byId.get(id).delivered)
  const freshDeliverAt = deliveredIds.reduce((m, id) => (lastDeliverAt(id) > m ? lastDeliverAt(id) : m), "")
  const verdictFreshBySeq = expertSeq >= 0 && deliveredIds.every((id) => {
    const base = baselines.get(id)
    if (executionFloor !== undefined) return covers(expert, base, id)
    if (!base || base.seq === 0) return true // 无基线或基线缺事件锚（旧任务）→ 不构成 seq 约束
    return expertSeq >= base.seq
  })
  const verdictFresh = Boolean(expert) && (verdictFreshBySeq || (executionFloor === undefined && expertSeq < 0 && expert.at > freshDeliverAt))

  // 活跃集演化：从全包出发，应用收敛规则，得到每包终态
  const accepted = new Set() // 本轮已过挑战（等 verdict 或出集）
  const reworkP = new Set() // 被点名待修（下一轮 respond）
  const doneP = new Set() // 收敛出集
  const escalateP = []

  const activeDelivered = state.filter((s) => s.delivered && s.depsOk)
  if (challenger) {
    if (recommendation === "escalate") {
      for (const s of activeDelivered) escalateP.push(s.id)
    } else if (recommendation === "rework") {
      for (const s of activeDelivered) {
        if (!reviewedP.has(s.id)) continue // 评审未覆盖的交付（新基线）不走 rework，进下一轮评审
        if (challengerScope.all || challengerScope.ids.has(s.id)) reworkP.add(s.id)
        else accepted.add(s.id) // 未被点名的包视同本轮通过（F3/§5 选择性）
      }
    } else if (recommendation === "accept") {
      for (const s of activeDelivered) if (reviewedP.has(s.id)) accepted.add(s.id)
    }
  }
  // 非核心：accept 即出集；核心：等 verdict
  if (!sp.core) {
    for (const id of accepted) doneP.add(id)
    accepted.clear()
  } else if (expert && verdictFresh) {
    if (verdictOutcome === "accept") {
      for (const id of accepted) doneP.add(id)
      accepted.clear()
    } else if (verdictOutcome === "rework") {
      // §5/§6.1：技术返工目标 = verdict 报告 must-fix scope 并集（不再无条件全组重派）；
      // 旧形状 verdict（无 scope findings）回退全组（legacy 保守口径）。
      const expertScope = reworkScopePackages(expert)
      for (const id of accepted) {
        if (expertScope.all || expertScope.ids.size === 0 || expertScope.ids.has(id)) {
          reworkP.add(id)
          accepted.delete(id)
        }
        // 未点名的包保留已评状态，避免旧 verdict 反复触发无关复审。
      }
      for (const id of expertScope.ids) if (!reworkP.has(id) && activeDelivered.some((s) => s.id === id)) reworkP.add(id)
    }
    // other verdict（choose-option/need-more-evidence/escalate-to-user）→ converge-user
  }

  // B10/§6.1：有效 blocked 优先于收敛出集——包在有效 blocked 投影中时，即使本轮评审 accept
  // 也不进入 done/accepted（最新事实是 blocked，不得以旧清单绕过阻塞直接过门），留给 blockedActive
  // 静止卡走 §6.3 按包恢复；人工门 rework 的其余既有情况由 derive 的 F5 消费规则接管。
  for (const id of blockedP.keys()) {
    doneP.delete(id)
    accepted.delete(id)
    reworkP.delete(id)
  }
  // retry 是用户已确认的重试承诺；期间其他包的组合 accept 不得消费该包的 Owner 回应。
  for (const id of pendingRetries) {
    doneP.delete(id)
    accepted.delete(id)
    if (!blockedP.has(id) && baselines.has(id)) reworkP.add(id)
  }
  const active = ids.filter((id) => !doneP.has(id))

  const expertWait=sp.core&&verdictFresh?expertWaitSource(expert,journal):null
  const directedRetakes=new Map([...(projection?.retakes??[])].filter(([,request])=>request.purpose==="expert-evidence"))
  // 有效未兑现的定向请求优先于原裁决；一般升级/返工规则不能另派旁包或重新签旧等待卡。
  if (!directedRetakes.size&&(escalateP.length || expertWait || (executionFloor===undefined&&sp.core&&expert&&verdictFresh&&!['accept','rework'].includes(verdictOutcome)&&!expertWait))) {
    const reason = escalateP.length
      ? (items ? "包 " + escalateP.map((id) => id ?? "（单 Owner）").join("、") + " 的挑战者建议升级用户裁决" : "challenger 建议升级用户裁决")
      : "expert 结论 " + (verdictOutcome ?? "unknown") + " 需要用户或 Lead 裁决"
    return { kind: "converge-user", reason, technicalDecision: true,...(!escalateP.length&&expertWait?{expertWait}:{}) }
  }

  if(failurePlan){
    for(const id of failurePlan.repairs.keys())if(baselines.has(id)&&!blockedP.has(id)){reworkP.add(id);doneP.delete(id);accepted.delete(id)}
    // 修复都已发布的观察者只记复验结果，不覆盖材料版本。
    for(const id of failurePlan.rechecks.keys())if(!reworkP.has(id)&&!blockedP.has(id)){reworkP.add(id);doneP.delete(id);accepted.delete(id)}
  }
  const staleTargets=new Set([...(projection?.invalidMaterials.keys()??[]),...(projection?.retakes.keys()??[])])
  for(const id of staleTargets)if(!blockedP.has(id)){reworkP.add(id);doneP.delete(id);accepted.delete(id)}
  const unavailableMaterial=projection&&[...baselines.keys()].some(id=>!projection.validMaterials.has(id))
  const unavailableReview=unavailableMaterial||Boolean(failurePlan?.waitingRechecks?.size)
  // 先补真实失效材料；旧材料保留审计，但不能发送必然失效的组合评审。
  // 先找真正可派的 respond；等待依赖或未解除 blocked 不构成额度耗尽。
  const reworkTodo = [...reworkP].filter((id) => (!directedRetakes.size||directedRetakes.has(id)) && (active.includes(id)||staleTargets.has(id)||failurePlan?.repairs.has(id)||failurePlan?.rechecks.has(id)) && !blockedP.has(id) &&
    // 有直接修复/重新取证理由才可写材料；不能把因依据暂不可用移出的纯复验降级为普通宽写返工。
    (directedRetakes.has(id)?(directedRetakes.get(id).effect!=='recordRecheck'||sameRetakeRecheck(directedRetakes.get(id),failurePlan,projection,id))&&projection.validMaterials.has(id):(!failurePlan?.waitingRechecks?.has(id)||staleTargets.has(id)||failurePlan.repairs.has(id))) &&
    depsSatisfied(id) && depsOf(id).every((dep) => !blockedP.has(dep) && !pendingRetries.has(dep)))
  if (reworkTodo.length) {
    const owners = reworkTodo.map((id) => {
      const request=projection?.retakes.get(id)
      return { package:id,round:roundOf(id)+1,continuation:true,...(request?{retakeFor:request.requestId}:{}),
        ...(request?.purpose==="expert-evidence"?{effect:request.effect,evidence:request.evidence,...(request.recheck?{recheck:request.recheck}:{})}:staleTargets.has(id)?{}:failurePlan?.repairs.has(id)?{repairFor:failurePlan.repairs.get(id)}:failurePlan?.rechecks.has(id)?{effect:"recordRecheck",recheck:failurePlan.rechecks.get(id)}:{}) }
    })
    const budgetOf = roundLimits({ journal, decisions, reports, packages: items, stage, stageEntrySeq, rounds, maxRounds: sp.maxRounds + extraRounds })
    const exhausted = reworkTodo.map(budgetOf).filter((b) => b.used >= b.limit)
    if (exhausted.length) {
      const names = exhausted.map(({ package: id, round, used, limit }) => (id ?? "单 Owner") + "（展示第 " + round + " 轮，自主 " + used + "/" + limit + "）").join("、")
      const feedback = [challenger, ...(sp.core && verdictFresh ? [expert] : [])].filter(Boolean).map((r) => [r.reportId, r.ver ?? 1, journalSeqOf(journal, r)])
      const baselinesIdentity = reworkTodo.map((id) => {
        const base = baselines.get(id)
        return [id, base?.report.reportId ?? null, base?.report.ver ?? null, base?.seq ?? null]
      })
      return { kind: "round-limit", reason: "已达自主轮次上限且仍需返工：" + names + "。追加只给列出的耗尽包各一轮；也可结束任务。",
        roundLimit: { stage, stageEntrySeq, exhausted, targets: reworkTodo, feedback, baselines: baselinesIdentity, planFingerprint: digestValue(items),...(directedRetakes.size?{retakeRequests:[...directedRetakes.values()].map(r=>r.requestId)}:{}), ...(executionFloor !== undefined ? { executionFloor } : {}) }, owners }
    }
    return { kind: "respond", role: "owner", round: Math.max(...owners.map((o) => o.round)), owners }
  }

  // 2) 已交付、未过评审、且未被 rework 点名（点名包走 respond 修复，不重复评审）→ 组合评审；
  // 新合同可能给已经交付的包新增尚无基线的依赖。触发评审与上面的收敛集合使用相同 depsOk，
  // 否则该包的每次 accept 都无法收敛，又永远先于依赖包 produce / blocked 恢复。依赖齐备后组合仍审全部有效交付。
  // 旧任务沿用原触发口径；有效 blocked 不进评审触发集合（B10/§6.1）。
  if(directedRetakes.size){
    const blocked=[...directedRetakes.keys()].filter(id=>blockedP.has(id))
    if(blocked.length)return {kind:'converge-user',reason:'已确认的定向补证实际受阻，尚待该包的恢复方向与授权。',produceBlocked:blocked,packageRecoveryRequired:true}
    return {kind:'gate',reason:'定向补证的实际依赖或依据未齐，保留已确认取证请求。',directedEvidencePending:true}
  }
  const awaitingReview = active.filter((id) => byId.get(id).delivered && (executionFloor === undefined || byId.get(id).depsOk) &&
    !accepted.has(id) && !reworkP.has(id) && !blockedP.has(id))
  if (awaitingReview.length&&!unavailableReview) {
    // 展示轮至少 1（§6.2.1：刷新形成基线而未消耗 Owner 轮时，评审展示轮号不取 0；仅展示序号）
    const round = Math.max(1, ...awaitingReview.map((id) => roundOf(id)))
    return {
      kind: "review",
      role: "challenger",
      round,
      ...(items ? { scope: "consolidation" } : {}),
      continuation: Boolean(historyChallenger),
    }
  }
  // 3) 核心场景待裁决：裁决先于新包派发（裁决可能 rework 既有包，新包应基于已裁决的稳定基线开工）。
  // continuation 仅在重裁（已有 expert 报告）时输出 true：重裁为续派——D3 同角色倒序回溯解析原 Expert 会话
  // （台账 V3-E2E-02「同类问题也发生在 Expert 重裁」的修复落点，缺此前每次重裁断链 fresh 新会话；
  // 首次裁决无报告、无 continuation 语义，与 produce/respond 的 owners[].continuation 风格区分）
  // 有效 rework 裁决已给出时，未点名包仍保留已审状态，但不应重复派 Expert；
  // 若被点名包 blocked，应继续走下方恢复卡，而不是在 verdict 波里空转。
  if (!unavailableReview&&sp.core && accepted.size && !(expert && verdictFresh && verdictOutcome === "rework")) {
    return { kind: "verdict", role: "expert", round: Math.max(...[...accepted].map((id) => roundOf(id))), ...(historyExpert ? { continuation: true } : {}) }
  }
  // 4) 新交付派发（produce）：依赖满足、未交付且未 blocked 的包（F1 分层：依赖包交付后解锁）
  const pending = active.filter((id) => !byId.get(id).delivered && byId.get(id).depsOk)
  // 旧基线可继续评审，但前置包 blocked 或确认 retry 后尚未回应时不能解锁新包。
  const dispatchable = pending.filter((id) => !blockedP.has(id) && depsOf(id).every((dep) => !blockedP.has(dep) && !pendingRetries.has(dep)))
  if (dispatchable.length) {
    const owners = dispatchable.map((id) => ({ package: id, round: roundOf(id) + 1, continuation: false }))
    return { kind: "produce", role: "owner", round: Math.max(...owners.map((o) => o.round)), owners }
  }
  // 5) 有效 blocked 静止卡：评审/返工/新派发均无可派波时，被 blocked 挡住的包出用户卡
  //（awaiting-user 静止；按 §6.3 绑定 blocked 报告及用户方向准备恢复卡，确认后才能解除阻塞）
  const blockedActive = active.filter((id) => blockedP.has(id))
  if (blockedActive.length) {
    const parts = blockedActive.map((id) => {
      const summary = String(blockedP.get(id)?.payload?.summary ?? "")
      const brief = summary.slice(0, 160) + (summary.length > 160 ? "…" : "")
      return `${id == null ? "（单 owner）" : `包 ${id}`}：${brief || "（无说明）"}`
    })
    const reason = `Owner 交付 blocked（当前条件下无法完成）——${parts.join("；")}。先核必要性和授权，用户明确方向与授权后按该包的 blocked 报告引用准备并确认恢复卡，或决定结束；计划变更和路径参数不代表恢复授权`
    // Expert 定点返工目标已 blocked 时，走 §6.3 按包恢复，不能退回旧的整波人工门重派。
    const expertScope = sp.core && expert && verdictFresh && verdictOutcome === "rework" ? reworkScopePackages(expert) : null
    const packageRecoveryRequired = expertScope && !expertScope.all && expertScope.ids.size > 0 && blockedActive.some((id) => expertScope.ids.has(id))
    return { kind: "converge-user", reason, produceBlocked: blockedActive, ...(packageRecoveryRequired ? { packageRecoveryRequired: true } : {}) }
  }
  if(unavailableReview)return {kind:"gate",reason:"当前材料或复验依据不可用；缺实际有效的同版恢复或重新取证依据。"}
  if(failurePlan?.scopeReview)return {kind:"review",role:"challenger",round:Math.max(1,...ids.map(roundOf)),scope:items?"consolidation":undefined,continuation:Boolean(historyChallenger)}
  if(failurePlan?.scopeExpert)return {kind:"verdict",role:"expert",round:Math.max(1,...ids.map(roundOf)),continuation:Boolean(historyExpert)}
  if(failurePlan?.unresolved.length){
    const frozen=journal.find(e=>e.type==="dispatched"&&e.detail.key===challenger?.dispatchKey)?.detail.failureOptions??[]
    const current=failurePlan.unresolved.map(f=>f.failureRef)
    if(current.every(ref=>frozen.some(f=>digestValue(f)===digestValue(ref))))return {kind:"converge-user",reason:"当前失败未定位到合法修复目标；请 Human 明确必要性与修法，不重复派相同意见。",technicalDecision:true}
    return {kind:"review",role:"challenger",round:Math.max(1,...ids.map(roundOf)),scope:items?"consolidation":undefined,continuation:Boolean(historyChallenger)}
  }
  // 6) 活跃集空 → 门
  return { kind: "gate" }
}