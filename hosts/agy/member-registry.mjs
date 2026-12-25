import crypto from "node:crypto"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { atomicJson, atomicWrite, readJsonIfExists, StoreError, withOwnerLock } from "../../core/fs-atomic.mjs"
import { redactSensitiveText, redactSensitiveValue } from "../../transport/runner.mjs"

const MAX_MEMBER_CONVS = 256
const MAX_STOP_SESSIONS = 256
// Hook 总时限为 5 秒，独立状态锁不能沿用通用存储的 10 秒等待上限。
const STOP_STATE_LOCK_TIMEOUT_MS = 1000
const MAX_PANEL_SESSIONS = 128
const MAX_CALL_BIND_ENTRIES = 128
const MAX_CALL_BIND_HISTORY_KEYS = 2048
const CALL_BIND_TTL_MS = 30_000
const MAX_STREAM_FILES = 64
const MAX_STREAM_FILE_BYTES = 2 * 1024 * 1024
const STREAM_MAX_FIELD_BYTES = 8192

function resolveHomeDir(env = process.env) {
  const h =
    (typeof env?.HOME === "string" && env.HOME.trim()) ||
    (typeof env?.USERPROFILE === "string" && env.USERPROFILE.trim())
  return h || os.homedir()
}

export function resolveMemberConvsPath(env = process.env) {
  return env?.TWR_MEMBER_CONVS_PATH?.trim() || path.join(resolveHomeDir(env), ".team-work", "mcp", "member-convs.json")
}

export function resolveDirectCallBindPath(env = process.env) {
  return env?.TWR_DIRECT_CALL_BIND_PATH?.trim() || path.join(resolveHomeDir(env), ".team-work", "mcp", "direct-call-bind.json")
}

export function resolvePanelStatePath(env = process.env) {
  return env?.TWR_PANEL_STATE_PATH?.trim() || path.join(resolveHomeDir(env), ".team-work", "mcp", "twr-panel-state.json")
}

/** 解析独立的 AGY Stop 状态路径，不复用成员安全登记表。 */
export function resolveStopStatePath(env = process.env) {
  return env?.TWR_STOP_STATE_PATH?.trim() || path.join(resolveHomeDir(env), ".team-work", "mcp", "agy-stop-state.json")
}

export function resolveStreamsDir(env = process.env) {
  return env?.TWR_STREAMS_DIR?.trim() || path.join(resolveHomeDir(env), ".team-work", "mcp", "streams")
}

export function resolveOptionalPath(value) {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : trimmed
}

function sortJsonValue(val) {
  if (val === undefined) return undefined
  if (val === null || typeof val !== "object") return val
  if (Array.isArray(val)) return val.map((item) => (item === undefined ? null : sortJsonValue(item)))
  const out = {}
  for (const k of Object.keys(val).sort()) {
    const sorted = sortJsonValue(val[k])
    if (sorted !== undefined) out[k] = sorted
  }
  return out
}

function sanitizeSessionFileId(sessionId) {
  return String(sessionId ?? "").replace(/[^a-zA-Z0-9._-]/g, "_")
}

function redactAndClampStreamText(raw, maxBytes = STREAM_MAX_FIELD_BYTES) {
  let text = ""
  if (typeof raw === "string") {
    text = redactSensitiveText(raw)
  } else if (raw !== null && raw !== undefined) {
    try {
      text = redactSensitiveText(JSON.stringify(redactSensitiveValue(raw)))
    } catch {
      text = redactSensitiveText(String(raw))
    }
  }
  if (!text) return ""
  const buf = Buffer.from(text, "utf8")
  if (buf.length <= maxBytes) return text
  let end = Math.max(0, maxBytes - 15)
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1
  return buf.subarray(0, end).toString("utf8") + "\n...[已截断]"
}

function sanitizeStreamEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) return null
  const kind = typeof event.kind === "string" ? event.kind.trim() : ""
  if (!kind) return null
  const out = {
    kind,
    ts: typeof event.ts === "number" ? event.ts : Date.now(),
  }
  let hasContent = false
  for (const key of ["callId", "name", "status", "message"]) {
    if (event[key] !== undefined && event[key] !== null) {
      const val = key === "message" ? redactSensitiveText(String(event[key])) : String(event[key])
      if (val) {
        out[key] = val
        hasContent = true
      }
    }
  }
  for (const key of ["text", "input", "output", "error"]) {
    if (event[key] !== undefined && event[key] !== null && event[key] !== "") {
      const clamped = redactAndClampStreamText(event[key], STREAM_MAX_FIELD_BYTES)
      if (clamped) {
        out[key] = clamped
        hasContent = true
      }
    }
  }
  if (typeof event.used === "number" && Number.isFinite(event.used)) {
    out.used = event.used
    hasContent = true
  }
  if (typeof event.size === "number" && Number.isFinite(event.size)) {
    out.size = event.size
    hasContent = true
  }
  return hasContent ? out : null
}

/**
 * 统一构造 PreToolUse Hook 与 MCP Server 之间的调用身份匹配键：
 * 对完整载荷做排序归一化指纹计算，杜绝并发多席位 review / agent-dispatch 键碰撞。
 */
export function computeCallerBindKey(toolName, args = {}) {
  const safe = args && typeof args === "object" && !Array.isArray(args) ? args : {}
  const tool = String(toolName ?? "").trim().toLowerCase()
  const projectRoot = resolveOptionalPath(safe.projectRoot)
  let payload = { tool }

  if (tool === "tw-submit") {
    payload = {
      tool,
      ...(projectRoot !== undefined ? { projectRoot } : {}),
      ...(typeof safe.taskId === "string" && safe.taskId.trim() ? { taskId: safe.taskId.trim() } : {}),
      ...(typeof safe.unitId === "string" && safe.unitId.trim() ? { unitId: safe.unitId.trim() } : {}),
      ...(typeof safe.reviewId === "string" && safe.reviewId.trim() ? { reviewId: safe.reviewId.trim() } : {}),
      ...(typeof safe.status === "string" && safe.status.trim() ? { status: safe.status.trim() } : {}),
      ...(typeof safe.verdict === "string" && safe.verdict.trim() ? { verdict: safe.verdict.trim() } : {}),
      ...(typeof safe.summary === "string" ? { summary: safe.summary } : {}),
      ...(typeof safe.reportPath === "string" ? { reportPath: safe.reportPath.trim() } : {}),
      ...(typeof safe.reportMarkdown === "string" ? { reportMarkdown: safe.reportMarkdown } : {}),
      ...(Array.isArray(safe.changedFiles) ? { changedFiles: safe.changedFiles } : {}),
      ...(Array.isArray(safe.affectedUnitIds) ? { affectedUnitIds: safe.affectedUnitIds } : {}),
      ...(safe.severityCounts && typeof safe.severityCounts === "object" ? { severityCounts: safe.severityCounts } : {}),
    }
  } else if (tool === "agent-dispatch") {
    payload = {
      tool,
      ...(projectRoot !== undefined ? { projectRoot } : {}),
      action: typeof safe.action === "string" && safe.action.trim() ? safe.action.trim() : "",
      ...(typeof safe.station === "string" && safe.station.trim() ? { station: safe.station.trim() } : {}),
      ...(typeof safe.title === "string" && safe.title.trim() ? { title: safe.title.trim() } : {}),
      ...(typeof safe.prompt === "string" ? { prompt: safe.prompt } : {}),
      ...(safe.model !== undefined ? { model: safe.model } : {}),
      ...(safe.tasks !== undefined ? { tasks: safe.tasks } : {}),
      ...(typeof safe.batchId === "string" && safe.batchId.trim() ? { batchId: safe.batchId.trim() } : {}),
      ...(typeof safe.sessionKey === "string" && safe.sessionKey.trim() ? { sessionKey: safe.sessionKey.trim() } : {}),
      ...(typeof safe.sessionId === "string" && safe.sessionId.trim() ? { sessionId: safe.sessionId.trim() } : {}),
    }
  } else if (tool === "agent-status") {
    payload = {
      tool,
      ...(projectRoot !== undefined ? { projectRoot } : {}),
      action: typeof safe.action === "string" && safe.action.trim() ? safe.action.trim() : "status",
      ...(typeof safe.batchId === "string" && safe.batchId.trim() ? { batchId: safe.batchId.trim() } : {}),
      ...(typeof safe.sessionKey === "string" && safe.sessionKey.trim() ? { sessionKey: safe.sessionKey.trim() } : {}),
      ...(typeof safe.sessionId === "string" && safe.sessionId.trim() ? { sessionId: safe.sessionId.trim() } : {}),
    }
  } else {
    payload = {
      ...sortJsonValue(safe),
      tool,
      ...(projectRoot !== undefined ? { projectRoot } : {}),
    }
  }

  return crypto.createHash("sha256").update(JSON.stringify(sortJsonValue(payload))).digest("hex").slice(0, 32)
}

function identityOfBindEntry(item) {
  return `${item.conversationId}\0${item.attemptId ?? ""}`
}

function pruneQueues(queues, now = Date.now(), ttlMs = CALL_BIND_TTL_MS, prevTainted = {}, prevRecentIdentities = {}) {
  // 调用延迟保护窗口契约：默认至少保留 24 小时历史过期身份与歧义标记（窗口内超限 fail-closed）
  const taintTtlMs = Math.max(ttlMs * 240, 24 * 60 * 60 * 1000)
  const taintedKeys = {}
  for (const [k, v] of Object.entries(prevTainted || {})) {
    if (v && typeof v.ts === "number" && now - v.ts <= taintTtlMs) {
      taintedKeys[k] = v
    }
  }

  const recentIdentities = {}
  for (const [k, v] of Object.entries(prevRecentIdentities || {})) {
    if (v && typeof v.identity === "string" && typeof v.ts === "number" && now - v.ts <= taintTtlMs) {
      recentIdentities[k] = v
    }
  }

  const kept = []
  for (const [key, list] of Object.entries(queues || {})) {
    if (!Array.isArray(list)) continue
    const wellFormed = list.filter(
      (item) =>
        item &&
        typeof item.conversationId === "string" &&
        item.conversationId.trim() &&
        typeof item.ts === "number",
    )
    const valid = wellFormed.filter((item) => now - item.ts <= ttlMs)
    const expired = wellFormed.filter((item) => now - item.ts > ttlMs)
    if (expired.length > 0) {
      const expiredIds = new Set(expired.map(identityOfBindEntry))
      const prevRec = recentIdentities[key]
      if (expiredIds.size > 1 || (prevRec && [...expiredIds].some((id) => id !== prevRec.identity))) {
        taintedKeys[key] = { reason: "expired_distinct_identities", ts: now }
      }
      const lastExpired = expired[expired.length - 1]
      recentIdentities[key] = {
        identity: identityOfBindEntry(lastExpired),
        ts: Math.max(now, prevRec?.ts ?? 0),
      }
      if (
        valid.length > 0 &&
        valid.some((it) => !expiredIds.has(identityOfBindEntry(it)) || (prevRec && identityOfBindEntry(it) !== prevRec.identity))
      ) {
        taintedKeys[key] = { reason: "expired_with_concurrent_identities", ts: now }
      }
    }
    if (valid.length > 0) kept.push([key, valid, valid[valid.length - 1].ts])
  }
  kept.sort((a, b) => b[2] - a[2])
  const out = {}
  let total = 0
  for (const [key, valid] of kept) {
    if (total >= MAX_CALL_BIND_ENTRIES) {
      taintedKeys[key] = { reason: "capacity_trimmed", ts: now }
      continue
    }
    const sliceLen = Math.min(valid.length, MAX_CALL_BIND_ENTRIES - total)
    if (sliceLen < valid.length) {
      taintedKeys[key] = { reason: "capacity_trimmed", ts: now }
    }
    out[key] = valid.slice(-sliceLen)
    total += sliceLen
  }
  if (Object.keys(taintedKeys).length > MAX_CALL_BIND_HISTORY_KEYS || Object.keys(recentIdentities).length > MAX_CALL_BIND_HISTORY_KEYS) {
    throw new StoreError(
      "CALL_BIND_CAPACITY_OVERFLOW",
      `调用身份绑定 24 小时安全历史记录超出容量上限 (${MAX_CALL_BIND_HISTORY_KEYS})，拒绝静默丢弃歧义防护标记`,
    )
  }
  return {
    queues: out,
    taintedKeys,
    recentIdentities,
  }
}

const SENSITIVE_STREAM_KEYWORDS = [
  "authorization",
  "bearer",
  "basic",
  "digest",
  "token",
  "apikey",
  "api_key",
  "api-key",
  "secret",
  "password",
  "passwd",
  "csrf",
  "cookie",
  "credential",
  "access_token",
  "access-token",
  "refresh_token",
  "refresh-token",
]
const MAX_STREAM_HOLDBACK_CHARS = 160

function isSensitiveKeywordPrefix(word) {
  const lower = word.toLowerCase()
  return SENSITIVE_STREAM_KEYWORDS.some((kw) => kw.startsWith(lower))
}

function findUnescapedQuoteWithState(text, quoteChar, initialEscaped = false) {
  let escaped = Boolean(initialEscaped)
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === "\r" || ch === "\n") {
      return { idx: i, trailingEscape: false }
    }
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === "\\") {
      escaped = true
      continue
    }
    if (ch === quoteChar) {
      return { idx: i, trailingEscape: false }
    }
  }
  return { idx: -1, trailingEscape: escaped }
}

function hasOddTrailingBackslashes(str) {
  let count = 0
  for (let i = str.length - 1; i >= 0 && str[i] === "\\"; i -= 1) {
    count += 1
  }
  return count % 2 === 1
}

function computeStreamHoldbackLen(text) {
  if (!text) return 0
  let maxHold = 0
  const consider = (len) => {
    if (len > maxHold && len <= MAX_STREAM_HOLDBACK_CHARS) maxHold = len
  }

  // 1. 完整敏感键闭合引号（含可选冒号与空白，等待下一片值开引号）
  const closedKeyMatch = text.match(
    /["'][^"'\r\n]{0,64}(?:api[_-]?key|token|secret|password|passwd|csrf|authorization|cookie|credential)[^"'\r\n]{0,64}["']\s*:?\s*$/i,
  )
  if (closedKeyMatch) consider(closedKeyMatch[0].length)

  // 2. 新开的未闭合键引号及其内部键名字符
  const openQuoteMatch = text.match(/(?:^|[\s,{([:])(["'][^"'\r\n:=,;{}]{0,64})$/)
  if (openQuoteMatch) consider(openQuoteMatch[1].length)

  // 3. Authorization 任意未闭合前缀 / scheme / 空格
  const authMatch = text.match(/\bAuthorization\s*:?\s*(?:[A-Za-z]+\s*)?$/i)
  if (authMatch) consider(authMatch[0].length)

  // 4. 敏感关键词及可选分隔符/空白
  const kvPrefixMatch = text.match(
    /(?:^|[\s,{([;:])((?:Bearer|token|api[_-]?key|secret|password|passwd|csrf|authorization|access[_-]?token|refresh[_-]?token)\s*[=:]?\s*)$/i,
  )
  if (kvPrefixMatch) consider(kvPrefixMatch[1].length)

  // 5. 任意长度 >= 1 的敏感关键词真前缀（包括单字符 "B"、"a" 等）
  const wordMatch = text.match(/(?:^|[\s,{([;:])([A-Za-z][A-Za-z0-9_-]{0,40})$/)
  if (wordMatch && isSensitiveKeywordPrefix(wordMatch[1])) {
    consider(wordMatch[1].length)
  }
  return maxHold
}

function isValidStopState(conversationId, state) {
  return state?.conversationId === conversationId &&
    typeof state.fullyIdle === "boolean" && Number.isFinite(state.updatedAtMs) &&
    (state.stepIdx === null || Number.isFinite(state.stepIdx)) &&
    typeof state.terminationReason === "string" &&
    (state.attemptId === null || (typeof state.attemptId === "string" && state.attemptId.trim())) &&
    (state.turnSeq === null || (Number.isInteger(state.turnSeq) && state.turnSeq >= 1))
}

export function createMemberRegistry({
  env = process.env,
  memberConvsPath = resolveMemberConvsPath(env),
  directCallBindPath = resolveDirectCallBindPath(env),
  panelStatePath = resolvePanelStatePath(env),
  stopStatePath = resolveStopStatePath(env),
  streamsDir = resolveStreamsDir(env),
} = {}) {
  const streamWriteQueues = new Map()
  const streamChunkState = new Map() // `${sid}\0${kind}` -> { sid, kind, pending, secretQuote: '"' | "'" | "ws" | null, lastTs }

  async function readStopSessions() {
    const parsed = await readJsonIfExists(stopStatePath, null).catch((error) => {
      if (error?.code === "STATE_CORRUPT") return null
      throw error
    })
    const sessions = parsed?.sessions
    if (parsed?.schemaVersion !== 1 || !sessions || typeof sessions !== "object" || Array.isArray(sessions)) return null
    return sessions
  }

  /** Stop 只是观测信号；损坏时重建本表，不触碰成员身份或备份。 */
  async function recordStopState(conversationId, state = {}) {
    const id = typeof conversationId === "string" ? conversationId.trim() : ""
    if (!id || typeof state?.fullyIdle !== "boolean") return false
    const entry = {
      conversationId: id,
      fullyIdle: state.fullyIdle,
      stepIdx: Number.isFinite(state.stepIdx) ? state.stepIdx : null,
      terminationReason: typeof state.terminationReason === "string" ? state.terminationReason : "",
      attemptId: typeof state.attemptId === "string" && state.attemptId.trim() ? state.attemptId : null,
      turnSeq: Number.isInteger(state.turnSeq) && state.turnSeq >= 1 ? state.turnSeq : null,
      updatedAtMs: Number.isFinite(state.updatedAtMs) ? state.updatedAtMs : Date.now(),
    }
    return withOwnerLock(`${stopStatePath}.lock`, async () => {
      const sessions = { ...(await readStopSessions()), [id]: entry }
      const recent = Object.entries(sessions)
        .filter(([key, value]) => isValidStopState(key, value))
        .sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs)
        .slice(0, MAX_STOP_SESSIONS)
      await atomicJson(stopStatePath, { schemaVersion: 1, sessions: Object.fromEntries(recent) })
      return true
    }, { timeoutMs: STOP_STATE_LOCK_TIMEOUT_MS })
  }

  /** 无锁读取原子快照；缺失或非法 Stop 信号不参与状态裁决。 */
  async function readStopState(conversationId) {
    const id = typeof conversationId === "string" ? conversationId.trim() : ""
    if (!id) return null
    const sessions = await readStopSessions()
    const entry = sessions && Object.hasOwn(sessions, id) ? sessions[id] : null
    return isValidStopState(id, entry) ? entry : null
  }

  /** 发送新一轮之前清除旧 Stop 信号；不为缺失或损坏状态重写文件。 */
  async function clearStopState(conversationId) {
    const id = typeof conversationId === "string" ? conversationId.trim() : ""
    if (!id) return false
    return withOwnerLock(`${stopStatePath}.lock`, async () => {
      const sessions = await readStopSessions()
      if (!sessions || !Object.hasOwn(sessions, id)) return false
      delete sessions[id]
      await atomicJson(stopStatePath, { schemaVersion: 1, sessions })
      return true
    }, { timeoutMs: STOP_STATE_LOCK_TIMEOUT_MS })
  }

  function sanitizeChunkAcrossBoundaries(sid, kind, rawText, { ts = Date.now(), flush = false } = {}) {
    if (kind !== "assistant" && kind !== "thought") return rawText
    const stateKey = `${sid}\0${kind}`
    let st = streamChunkState.get(stateKey)
    if (!st) {
      st = { sid, kind, pending: "", secretQuote: null, quoteEscape: false, lastTs: ts }
      streamChunkState.set(stateKey, st)
    }
    st.lastTs = ts

    let work = typeof rawText === "string" ? rawText : ""
    if (st.secretQuote) {
      const mergedSecret = st.pending + work
      st.pending = ""
      let termIdx = -1
      let nextQuoteEscape = false
      if (st.secretQuote === '"' || st.secretQuote === "'") {
        const res = findUnescapedQuoteWithState(mergedSecret, st.secretQuote, st.quoteEscape)
        termIdx = res.idx
        nextQuoteEscape = res.trailingEscape
      } else {
        termIdx = mergedSecret.search(/[\s\r\n"']/)
      }
      if (termIdx === -1) {
        st.quoteEscape = nextQuoteEscape
        if (flush) {
          st.secretQuote = null
          st.quoteEscape = false
        }
        return ""
      }
      work = mergedSecret.slice(termIdx)
      st.secretQuote = null
      st.quoteEscape = false
    }

    const combined = st.pending + work
    st.pending = ""
    if (!combined) return ""
    if (flush) {
      return redactSensitiveText(combined)
    }

    // 优先定位最早出现的开放敏感值入口，进入密文吞噬模式且安全吐出前缀（并追踪末尾奇数个反斜杠）
    const openCandidates = []
    const mJson = combined.match(
      /("(?:[^"\\\r\n]*(?:api[_-]?key|token|secret|password|passwd|csrf|authorization|cookie|credential)[^"\\\r\n]*)"\s*:\s*")((?:\\.|[^"\\\r\n])*\\?)$/i,
    )
    if (mJson) {
      openCandidates.push({
        index: mJson.index,
        prefix: mJson[1],
        replacement: "[REDACTED]",
        quote: '"',
        quoteEscape: hasOddTrailingBackslashes(mJson[2]),
      })
    }

    const mSingle = combined.match(
      /('(?:[^'\\\r\n]*(?:api[_-]?key|token|secret|password|passwd|csrf|authorization|cookie|credential)[^'\\\r\n]*)'\s*:\s*')((?:\\.|[^'\\\r\n])*\\?)$/i,
    )
    if (mSingle) {
      openCandidates.push({
        index: mSingle.index,
        prefix: mSingle[1],
        replacement: "[REDACTED]",
        quote: "'",
        quoteEscape: hasOddTrailingBackslashes(mSingle[2]),
      })
    }

    const mAuth = combined.match(/(\bAuthorization\s*:\s*(?:(?:Bearer|Basic|Digest|Token|ApiKey)\s+)?)([^\s\r\n"']+)$/i)
    if (mAuth) {
      const hasExplicitScheme = /\s(?:Bearer|Basic|Digest|Token|ApiKey)\s+$/i.test(mAuth[1])
      const tailLower = mAuth[2].toLowerCase()
      const maybeIncompleteScheme =
        !hasExplicitScheme && ["bearer", "basic", "digest", "token", "apikey"].some((s) => s.startsWith(tailLower))
      if (!maybeIncompleteScheme) {
        openCandidates.push({ index: mAuth.index, prefix: "Authorization: ", replacement: "[REDACTED]", quote: "ws", quoteEscape: false })
      }
    }

    const mKv = combined.match(
      /(\b(?:Bearer\s+|(?:api[_-]?key|token|secret|password|passwd|csrf|access[_-]?token|refresh[_-]?token)\s*[=:]\s*))([^\s\r\n"']+)$/i,
    )
    if (mKv) openCandidates.push({ index: mKv.index, prefix: "", replacement: "[REDACTED]", quote: "ws", quoteEscape: false })

    if (openCandidates.length > 0) {
      openCandidates.sort((a, b) => a.index - b.index)
      const earliest = openCandidates[0]
      const headSafe = redactSensitiveText(combined.slice(0, earliest.index))
      st.secretQuote = earliest.quote
      st.quoteEscape = Boolean(earliest.quoteEscape)
      return `${headSafe}${earliest.prefix}${earliest.replacement}`
    }

    const holdLen = computeStreamHoldbackLen(combined)
    if (holdLen > 0) {
      const safePrefix = combined.slice(0, combined.length - holdLen)
      st.pending = combined.slice(combined.length - holdLen)
      return safePrefix ? redactSensitiveText(safePrefix) : ""
    }

    return redactSensitiveText(combined)
  }

  function normalizeMemberKeyStr(s) {
    const idx = s.indexOf(":")
    return idx >= 0
      ? `${s.slice(0, idx).trim().toLowerCase()}:${s.slice(idx + 1).trim()}`
      : s.trim()
  }

  function splitMemberKeyParts(norm) {
    const idx = norm.indexOf(":")
    return idx >= 0
      ? { plat: norm.slice(0, idx).trim().toLowerCase(), rawId: norm.slice(idx + 1).trim() }
      : { plat: "", rawId: norm.trim() }
  }

  function matchesMemberKeyIdentity(normMapKey, mapRawId, fieldValue) {
    const normVal = normalizeMemberKeyStr(fieldValue)
    const { plat: valPlat, rawId: valRawId } = splitMemberKeyParts(normVal)
    if (valPlat) return normVal === normMapKey
    return valRawId === mapRawId
  }

  function deriveRecordPlatform(mapKey, rec) {
    if (typeof rec?.platform === "string" && rec.platform.trim()) {
      return rec.platform.trim().toLowerCase()
    }
    if (typeof rec?.sessionKey === "string" && rec.sessionKey.includes(":")) {
      return splitMemberKeyParts(normalizeMemberKeyStr(rec.sessionKey)).plat
    }
    if (typeof mapKey === "string" && mapKey.includes(":")) {
      return splitMemberKeyParts(normalizeMemberKeyStr(mapKey)).plat
    }
    return ""
  }

  async function backupCorruptFileRaw(targetPath, rawContent) {
    const ts = Date.now()
    let backupPath = `${targetPath}.corrupt-${ts}`
    try {
      await fsp.access(backupPath)
      backupPath = `${targetPath}.corrupt-${ts}-${crypto.randomUUID().slice(0, 6)}`
    } catch {}
    await atomicWrite(backupPath, rawContent)
    return backupPath
  }

  function validateMemberRecordIdentity(key, rec, errorCode = "INVALID_PARAMS") {
    if (typeof key !== "string" || !key.trim()) {
      throw new StoreError(errorCode, "成员安全登记表存在空白主键")
    }
    const normMapKey = normalizeMemberKeyStr(key)
    const { plat: mapPlat, rawId: mapRawId } = splitMemberKeyParts(normMapKey)
    if (key.includes(":") && (!mapPlat || !mapRawId)) {
      throw new StoreError(errorCode, `成员记录主键 "${key}" 的平台前缀或会话 ID 不能为空`)
    }
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
      throw new StoreError(errorCode, `成员记录 "${key}" 必须是对象`)
    }
    if (rec.sessionKey !== undefined && (typeof rec.sessionKey !== "string" || !rec.sessionKey.trim())) {
      throw new StoreError(errorCode, `成员记录 "${key}" 的 sessionKey 非法或为空`)
    }
    if (rec.hostSessionId !== undefined && (typeof rec.hostSessionId !== "string" || !rec.hostSessionId.trim())) {
      throw new StoreError(errorCode, `成员记录 "${key}" 的 hostSessionId 非法或为空`)
    }
    if (rec.conversationId !== undefined && (typeof rec.conversationId !== "string" || !rec.conversationId.trim())) {
      throw new StoreError(errorCode, `成员记录 "${key}" 的 conversationId 非法或为空`)
    }
    if (rec.platform !== undefined && (typeof rec.platform !== "string" || !rec.platform.trim())) {
      throw new StoreError(errorCode, `成员记录 "${key}" 的 platform 非法或为空`)
    }
    const hasId = Boolean(rec.sessionKey || rec.hostSessionId || rec.conversationId)
    if (!hasId) {
      throw new StoreError(errorCode, `成员记录 "${key}" 缺少有效会话标识`)
    }
    if (rec.mode !== "managed" && rec.mode !== "direct") {
      throw new StoreError(errorCode, `成员记录 "${key}" 的 mode 非法（${String(rec.mode)}）`)
    }
    if (typeof rec.updatedAt !== "number" || !Number.isFinite(rec.updatedAt)) {
      throw new StoreError(errorCode, `成员记录 "${key}" 缺少有效数值型 updatedAt`)
    }
    if (rec.turnSeq !== undefined && (!Number.isInteger(rec.turnSeq) || rec.turnSeq < 1)) {
      throw new StoreError(errorCode, `成员记录 "${key}" 的 turnSeq 非法（${String(rec.turnSeq)}）`)
    }
    if (rec.sessionKey && normalizeMemberKeyStr(rec.sessionKey) !== normMapKey) {
      throw new StoreError(errorCode, `成员记录键 "${key}" 与内部 sessionKey "${rec.sessionKey}" 不一致`)
    }
    if (mapPlat && rec.platform && rec.platform.trim().toLowerCase() !== mapPlat) {
      throw new StoreError(errorCode, `成员记录键 "${key}" 与内部 platform "${rec.platform}" 不一致`)
    }
    if (rec.hostSessionId && !matchesMemberKeyIdentity(normMapKey, mapRawId, rec.hostSessionId)) {
      throw new StoreError(errorCode, `成员记录键 "${key}" 与内部 hostSessionId "${rec.hostSessionId}" 不一致`)
    }
    if (rec.conversationId && !matchesMemberKeyIdentity(normMapKey, mapRawId, rec.conversationId)) {
      throw new StoreError(errorCode, `成员记录键 "${key}" 与内部 conversationId "${rec.conversationId}" 不一致`)
    }
  }

  function inspectMemberConvsRaw(raw) {
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      return { status: "top_corrupt", members: {} }
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      !parsed.members ||
      typeof parsed.members !== "object" ||
      Array.isArray(parsed.members)
    ) {
      return { status: "top_corrupt", members: {} }
    }
    const healthy = {}
    let hasBadEntries = false
    for (const [key, rec] of Object.entries(parsed.members)) {
      try {
        validateMemberRecordIdentity(key, rec, "INVALID_MEMBER_ENTRY")
        healthy[key] = rec
      } catch {
        hasBadEntries = true
      }
    }
    return {
      status: hasBadEntries ? "partial_corrupt" : "ok",
      members: healthy,
    }
  }

  async function readOrRepairMembersMapInLock() {
    let raw
    try {
      raw = await fsp.readFile(memberConvsPath, "utf8")
    } catch (err) {
      if (err?.code === "ENOENT") return {}
      throw err
    }
    const inspected = inspectMemberConvsRaw(raw)
    if (inspected.status === "ok") {
      return { ...inspected.members }
    }
    await backupCorruptFileRaw(memberConvsPath, raw)
    const repairedMembers = inspected.status === "top_corrupt" ? {} : { ...inspected.members }
    await atomicJson(memberConvsPath, {
      schemaVersion: 2,
      members: repairedMembers,
    })
    return repairedMembers
  }

  async function readMembersMapLocklessWithRepair() {
    let raw
    try {
      raw = await fsp.readFile(memberConvsPath, "utf8")
    } catch (err) {
      if (err?.code === "ENOENT") return {}
      throw err
    }
    const inspected = inspectMemberConvsRaw(raw)
    if (inspected.status === "ok") {
      return { ...inspected.members }
    }
    // 无锁读取发现损坏时，必须进入文件锁内做 double-check 后再备份隔离/重建，防并发写丢记录
    return withOwnerLock(`${memberConvsPath}.lock`, () => readOrRepairMembersMapInLock())
  }

  function pruneMembersPreserveActive(membersObj) {
    const entries = Object.entries(membersObj).filter(([, v]) => v && typeof v === "object" && typeof v.updatedAt === "number")
    const activeEntries = entries.filter(([, v]) => v.active !== false)
    const inactiveEntries = entries
      .filter(([, v]) => v.active === false)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    const remainingBudget = Math.max(0, MAX_MEMBER_CONVS - activeEntries.length)
    return Object.fromEntries([...activeEntries, ...inactiveEntries.slice(0, remainingBudget)])
  }

  async function registerMemberSession(info = {}) {
    if (!info || typeof info !== "object" || Array.isArray(info)) {
      throw new StoreError("INVALID_PARAMS", "registerMemberSession 入参必须是对象")
    }
    if (info.sessionKey !== undefined && (typeof info.sessionKey !== "string" || !info.sessionKey.trim())) {
      throw new StoreError("INVALID_PARAMS", "registerMemberSession 的 sessionKey 必须是非空字符串")
    }
    if (info.hostSessionId !== undefined && (typeof info.hostSessionId !== "string" || !info.hostSessionId.trim())) {
      throw new StoreError("INVALID_PARAMS", "registerMemberSession 的 hostSessionId 必须是非空字符串")
    }
    if (info.conversationId !== undefined && (typeof info.conversationId !== "string" || !info.conversationId.trim())) {
      throw new StoreError("INVALID_PARAMS", "registerMemberSession 的 conversationId 必须是非空字符串")
    }
    if (info.platform !== undefined && (typeof info.platform !== "string" || !info.platform.trim())) {
      throw new StoreError("INVALID_PARAMS", "registerMemberSession 的 platform 必须是非空字符串")
    }
    if (info.turnSeq !== undefined && (!Number.isInteger(info.turnSeq) || info.turnSeq < 1)) {
      throw new StoreError(
        "INVALID_PARAMS",
        `registerMemberSession 的 turnSeq 必须是 >= 1 的整数（收到：${String(info.turnSeq)}）`,
      )
    }
    const convId =
      typeof info.hostSessionId === "string" && info.hostSessionId.trim()
        ? info.hostSessionId.trim()
        : typeof info.sessionKey === "string" && info.sessionKey.includes(":")
          ? info.sessionKey.slice(info.sessionKey.indexOf(":") + 1).trim()
          : ""
    if (!convId) {
      throw new StoreError("INVALID_PARAMS", "registerMemberSession 缺少有效会话 ID")
    }

    const rawKey = typeof info.sessionKey === "string" && info.sessionKey.trim() ? info.sessionKey.trim() : convId
    const sessionKey = rawKey.includes(":")
      ? normalizeMemberKeyStr(rawKey)
      : (typeof info.platform === "string" && info.platform.trim() ? `${info.platform.trim().toLowerCase()}:${rawKey}` : rawKey)
    const { plat: derivedPlat } = splitMemberKeyParts(sessionKey)
    const resolvedPlatform =
      typeof info.platform === "string" && info.platform.trim()
        ? info.platform.trim().toLowerCase()
        : derivedPlat

    const record = {
      conversationId: info.conversationId !== undefined ? info.conversationId.trim() : convId,
      sessionKey,
      hostSessionId: convId,
      mode: info.mode === "managed" ? "managed" : "direct",
      active: info.active !== false,
      ...(info.turnSeq !== undefined ? { turnSeq: info.turnSeq } : {}),
      ...(info.runnerId ? { runnerId: info.runnerId } : {}),
      ...(resolvedPlatform ? { platform: resolvedPlatform } : {}),
      ...(info.model ? { model: info.model } : {}),
      ...(info.title ? { title: info.title } : {}),
      ...(info.projectRoot ? { projectRoot: path.resolve(info.projectRoot) } : {}),
      ...(info.taskId ? { taskId: info.taskId } : {}),
      ...(info.unitId ? { unitId: info.unitId } : {}),
      ...(info.reviewId ? { reviewId: info.reviewId } : {}),
      ...(info.attemptId ? { attemptId: info.attemptId } : {}),
      ...(info.batchId ? { batchId: info.batchId } : {}),
      ...(info.role ? { role: info.role } : {}),
      ...(info.station ? { station: info.station } : {}),
      ...(info.leadConversationId ? { leadConversationId: info.leadConversationId } : {}),
      updatedAt: Date.now(),
    }
    validateMemberRecordIdentity(sessionKey, record, "INVALID_PARAMS")

    return withOwnerLock(`${memberConvsPath}.lock`, async () => {
      const existing = await readOrRepairMembersMapInLock()
      const next = {
        ...existing,
        [sessionKey]: record,
      }
      await atomicJson(memberConvsPath, {
        schemaVersion: 2,
        members: pruneMembersPreserveActive(next),
      })
      return true
    })
  }

  async function markMemberSessionSettled(
    sessionKeyOrId,
    { expectedAttemptId = null, expectedTurnSeq = null } = {},
  ) {
    if (typeof sessionKeyOrId !== "string" || !sessionKeyOrId.trim()) return false
    const raw = sessionKeyOrId.trim()
    return withOwnerLock(`${memberConvsPath}.lock`, async () => {
      const members = await readOrRepairMembersMapInLock()
      const targetKeys = []
      if (members[raw]) {
        targetKeys.push(raw)
      } else {
        for (const [k, rec] of Object.entries(members)) {
          if (!rec || typeof rec !== "object") continue
          if (rec.sessionKey === raw || rec.hostSessionId === raw || rec.conversationId === raw) {
            targetKeys.push(k)
          }
        }
      }
      if (targetKeys.length !== 1) return false
      const key = targetKeys[0]
      const rec = members[key]
      if (expectedAttemptId !== null && expectedAttemptId !== undefined) {
        if (
          typeof expectedAttemptId !== "string" ||
          !expectedAttemptId.trim() ||
          typeof rec.attemptId !== "string" ||
          rec.attemptId !== expectedAttemptId.trim()
        ) {
          return false
        }
      }
      if (expectedTurnSeq !== null && expectedTurnSeq !== undefined) {
        if (
          typeof expectedTurnSeq !== "number" ||
          !Number.isFinite(expectedTurnSeq) ||
          typeof rec.turnSeq !== "number" ||
          !Number.isFinite(rec.turnSeq) ||
          expectedTurnSeq !== rec.turnSeq
        ) {
          return false
        }
      }
      members[key] = {
        ...rec,
        active: false,
        settledAt: Date.now(),
      }
      await atomicJson(memberConvsPath, {
        schemaVersion: 2,
        members: pruneMembersPreserveActive(members),
      })
      return true
    })
  }

  async function revokeMemberSession(sessionKeyOrId, { expectedAttemptId = null } = {}) {
    if (typeof sessionKeyOrId !== "string" || !sessionKeyOrId.trim()) return false
    const raw = sessionKeyOrId.trim()
    const expAtt = typeof expectedAttemptId === "string" && expectedAttemptId.trim() ? expectedAttemptId.trim() : null
    return withOwnerLock(`${memberConvsPath}.lock`, async () => {
      const members = await readOrRepairMembersMapInLock()
      let targetKey = null
      if (members[raw]) {
        targetKey = raw
      } else {
        const matched = Object.keys(members).filter((k) => {
          const rec = members[k]
          return rec && (rec.sessionKey === raw || rec.hostSessionId === raw || rec.conversationId === raw)
        })
        if (matched.length === 1) targetKey = matched[0]
      }
      if (!targetKey) return false
      if (expAtt && members[targetKey]?.attemptId !== expAtt) {
        return false
      }
      delete members[targetKey]
      await atomicJson(memberConvsPath, {
        schemaVersion: 2,
        members: pruneMembersPreserveActive(members),
      })
      return true
    })
  }

  /**
   * 受管续派在宿主确认未启动被拒时，按 expectedAttemptId 条件回滚成员记录的 attemptId 与活跃状态，同时保留防递归拦截登记。
   */
  async function rollbackManagedAttempt(sessionKeyOrId, { expectedAttemptId, restoreAttemptId = null } = {}) {
    if (typeof sessionKeyOrId !== "string" || !sessionKeyOrId.trim()) return false
    const expAtt = typeof expectedAttemptId === "string" && expectedAttemptId.trim() ? expectedAttemptId.trim() : ""
    if (!expAtt) return false
    const raw = sessionKeyOrId.trim()
    return withOwnerLock(`${memberConvsPath}.lock`, async () => {
      const members = await readOrRepairMembersMapInLock()
      let targetKey = null
      if (members[raw]) {
        targetKey = raw
      } else {
        const matched = Object.keys(members).filter((k) => {
          const rec = members[k]
          return rec && (rec.sessionKey === raw || rec.hostSessionId === raw || rec.conversationId === raw)
        })
        if (matched.length === 1) targetKey = matched[0]
      }
      if (!targetKey) return false
      const rec = members[targetKey]
      if (!rec || rec.attemptId !== expAtt) return false
      const nextRec = {
        ...rec,
        active: false,
        updatedAt: Date.now(),
      }
      if (typeof restoreAttemptId === "string" && restoreAttemptId.trim()) {
        nextRec.attemptId = restoreAttemptId.trim()
      } else {
        delete nextRec.attemptId
      }
      members[targetKey] = nextRec
      await atomicJson(memberConvsPath, {
        schemaVersion: 2,
        members: pruneMembersPreserveActive(members),
      })
      return true
    })
  }

  async function lookupMemberByConvId(convId) {
    if (typeof convId !== "string" || !convId.trim()) return null
    const trimmed = convId.trim()
    const members = await readMembersMapLocklessWithRepair()
    // 只有真实登记的主键可命中，不能把对象原型上的属性当成成员。
    if (Object.hasOwn(members, trimmed)) return members[trimmed]
    const matches = Object.values(members).filter(
      (rec) => rec && typeof rec === "object" && (rec.sessionKey === trimmed || rec.conversationId === trimmed || rec.hostSessionId === trimmed),
    )
    if (matches.length === 0) return null
    return matches.find((m) => m.active !== false) ?? matches[0]
  }

  /**
   * 按完整 sessionKey 或裸 hostSessionId 无歧义检索持久化成员记录；裸 ID 命中多个跨平台会话时拒猜。
   */
  async function lookupSessionRecord(sessionKeyOrId) {
    if (typeof sessionKeyOrId !== "string" || !sessionKeyOrId.trim()) return null
    const raw = sessionKeyOrId.trim()
    const members = await readMembersMapLocklessWithRepair()
    const entries = Object.values(members).filter((rec) => rec && typeof rec === "object")
    if (raw.includes(":")) {
      const norm = normalizeMemberKeyStr(raw)
      const { plat, rawId: hostId } = splitMemberKeyParts(norm)
      if (members[norm]) return members[norm]
      const byRecKey = entries.find(
        (rec) => typeof rec.sessionKey === "string" && normalizeMemberKeyStr(rec.sessionKey) === norm,
      )
      if (byRecKey) return byRecKey
      for (const [k, rec] of Object.entries(members)) {
        if (!rec || typeof rec !== "object") continue
        if (rec.hostSessionId === hostId && deriveRecordPlatform(k, rec) === plat) {
          return rec
        }
      }
      return null
    }
    const matches = entries.filter((rec) => rec.hostSessionId === raw || rec.conversationId === raw)
    if (matches.length === 0) return null
    const uniqueKeys = new Set(matches.map((m) => m.sessionKey || m.hostSessionId))
    if (matches.length > 1 || uniqueKeys.size > 1) {
      throw new StoreError(
        "AMBIGUOUS_SESSION_ID",
        `裸会话 ID "${raw}" 同时命中多个平台会话 (${matches.map((m) => m.sessionKey).join(", ")})，请传入带平台前缀的完整 sessionKey`,
      )
    }
    return matches[0]
  }

  async function lookupSessionMode(sessionKey) {
    const rec = await lookupSessionRecord(sessionKey)
    return rec?.mode ?? null
  }

  function inspectDirectCallBindRaw(raw) {
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      return { status: "top_corrupt", data: { queues: {}, taintedKeys: {}, recentIdentities: {} } }
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      !parsed.queues ||
      typeof parsed.queues !== "object" ||
      Array.isArray(parsed.queues)
    ) {
      return { status: "top_corrupt", data: { queues: {}, taintedKeys: {}, recentIdentities: {} } }
    }
    if (
      parsed.taintedKeys !== undefined &&
      (!parsed.taintedKeys || typeof parsed.taintedKeys !== "object" || Array.isArray(parsed.taintedKeys))
    ) {
      return { status: "top_corrupt", data: { queues: {}, taintedKeys: {}, recentIdentities: {} } }
    }
    if (
      parsed.recentIdentities !== undefined &&
      (!parsed.recentIdentities || typeof parsed.recentIdentities !== "object" || Array.isArray(parsed.recentIdentities))
    ) {
      return { status: "top_corrupt", data: { queues: {}, taintedKeys: {}, recentIdentities: {} } }
    }

    let hasBadEntries = false
    const healthyQueues = {}
    for (const [k, list] of Object.entries(parsed.queues)) {
      if (!Array.isArray(list)) {
        hasBadEntries = true
        continue
      }
      const validItems = list.filter(
        (item) =>
          item &&
          typeof item === "object" &&
          !Array.isArray(item) &&
          typeof item.conversationId === "string" &&
          item.conversationId.trim() &&
          typeof item.ts === "number" &&
          Number.isFinite(item.ts) &&
          (item.attemptId === undefined || (typeof item.attemptId === "string" && item.attemptId.trim())),
      )
      if (validItems.length !== list.length) hasBadEntries = true
      if (validItems.length > 0) healthyQueues[k] = validItems
    }

    const healthyTainted = {}
    for (const [k, rec] of Object.entries(parsed.taintedKeys || {})) {
      if (
        rec &&
        typeof rec === "object" &&
        !Array.isArray(rec) &&
        typeof rec.reason === "string" &&
        rec.reason.trim() &&
        typeof rec.ts === "number" &&
        Number.isFinite(rec.ts)
      ) {
        healthyTainted[k] = rec
      } else {
        hasBadEntries = true
      }
    }

    const healthyRecent = {}
    for (const [k, rec] of Object.entries(parsed.recentIdentities || {})) {
      if (
        rec &&
        typeof rec === "object" &&
        !Array.isArray(rec) &&
        typeof rec.identity === "string" &&
        rec.identity.trim() &&
        typeof rec.ts === "number" &&
        Number.isFinite(rec.ts)
      ) {
        healthyRecent[k] = rec
      } else {
        hasBadEntries = true
      }
    }

    return {
      status: hasBadEntries ? "partial_corrupt" : "ok",
      data: {
        queues: healthyQueues,
        taintedKeys: healthyTainted,
        recentIdentities: healthyRecent,
      },
    }
  }

  async function readOrRepairDirectCallBindInLock() {
    let raw
    try {
      raw = await fsp.readFile(directCallBindPath, "utf8")
    } catch (err) {
      if (err?.code === "ENOENT") {
        return { queues: {}, taintedKeys: {}, recentIdentities: {} }
      }
      throw err
    }
    const inspected = inspectDirectCallBindRaw(raw)
    if (inspected.status === "ok") {
      return inspected.data
    }
    await backupCorruptFileRaw(directCallBindPath, raw)
    const repaired =
      inspected.status === "top_corrupt"
        ? { queues: {}, taintedKeys: {}, recentIdentities: {} }
        : inspected.data
    await atomicJson(directCallBindPath, {
      schemaVersion: 2,
      queues: repaired.queues,
      taintedKeys: repaired.taintedKeys,
      recentIdentities: repaired.recentIdentities,
    })
    return repaired
  }

  async function recordCallerBinding(conversationId, toolName, args = {}, { attemptId = null, now = Date.now(), ttlMs = CALL_BIND_TTL_MS } = {}) {
    if (typeof conversationId !== "string" || !conversationId.trim()) return false
    const callKey = computeCallerBindKey(toolName, args)
    return withOwnerLock(`${directCallBindPath}.lock`, async () => {
      const parsed = await readOrRepairDirectCallBindInLock()
      const pruned = pruneQueues(parsed.queues, now, ttlMs, parsed.taintedKeys, parsed.recentIdentities)
      const queues = pruned.queues
      const taintedKeys = pruned.taintedKeys
      const recentIdentities = pruned.recentIdentities
      const list = Array.isArray(queues[callKey]) ? queues[callKey] : []
      const newEntry = {
        conversationId: conversationId.trim(),
        ...(typeof attemptId === "string" && attemptId.trim() ? { attemptId: attemptId.trim() } : {}),
        ts: now,
      }
      const newId = identityOfBindEntry(newEntry)
      if (list.some((it) => identityOfBindEntry(it) !== newId)) {
        taintedKeys[callKey] = { reason: "concurrent_distinct_identities", ts: now }
      }
      if (recentIdentities[callKey] && recentIdentities[callKey].identity !== newId) {
        taintedKeys[callKey] = { reason: "reused_key_after_other_identity_expired", ts: now }
      }
      list.push(newEntry)
      queues[callKey] = list
      const finalState = pruneQueues(queues, now, ttlMs, taintedKeys, recentIdentities)
      await atomicJson(directCallBindPath, {
        schemaVersion: 2,
        queues: finalState.queues,
        taintedKeys: finalState.taintedKeys,
        recentIdentities: finalState.recentIdentities,
      })
      return true
    })
  }

  async function consumeCallerBindingRecord(toolName, args = {}, { now = Date.now(), ttlMs = CALL_BIND_TTL_MS } = {}) {
    const callKey = computeCallerBindKey(toolName, args)
    return withOwnerLock(`${directCallBindPath}.lock`, async () => {
      const parsed = await readOrRepairDirectCallBindInLock()
      const { queues, taintedKeys, recentIdentities } = pruneQueues(
        parsed.queues,
        now,
        ttlMs,
        parsed.taintedKeys,
        parsed.recentIdentities,
      )
      if (taintedKeys[callKey]) {
        await atomicJson(directCallBindPath, { schemaVersion: 2, queues, taintedKeys, recentIdentities }).catch(() => {})
        throw new StoreError(
          "AMBIGUOUS_CALL_BINDING",
          `工具 ${toolName} 同载荷曾出现并发歧义或容量裁剪/过期风险 (${taintedKeys[callKey].reason})，拒绝猜测消费`,
        )
      }
      const list = queues[callKey]
      if (!Array.isArray(list) || list.length === 0) {
        await atomicJson(directCallBindPath, { schemaVersion: 2, queues, taintedKeys, recentIdentities }).catch(() => {})
        return null
      }
      const distinctIdentities = new Set(list.map(identityOfBindEntry))
      if (distinctIdentities.size > 1) {
        taintedKeys[callKey] = { reason: "concurrent_distinct_identities", ts: now }
        await atomicJson(directCallBindPath, { schemaVersion: 2, queues, taintedKeys, recentIdentities }).catch(() => {})
        throw new StoreError(
          "AMBIGUOUS_CALL_BINDING",
          `工具 ${toolName} 同载荷存在多个不同会话或轮次的并发调用绑定 (${distinctIdentities.size})，拒绝猜测消费`,
        )
      }
      const head = list.shift()
      if (list.length === 0) delete queues[callKey]
      else queues[callKey] = list
      await atomicJson(directCallBindPath, { schemaVersion: 2, queues, taintedKeys, recentIdentities })
      if (!head?.conversationId) return null
      return {
        conversationId: head.conversationId,
        attemptId: head.attemptId ?? null,
      }
    })
  }

  async function consumeCallerBinding(toolName, args = {}, options = {}) {
    const rec = await consumeCallerBindingRecord(toolName, args, options)
    return rec?.conversationId ?? null
  }

  /** 只读枚举面板在途快照；不创建、修复或加锁写入面板文件。 */
  async function listRunningPanelSessions() {
    const { sessions } = (await readJsonIfExists(panelStatePath, null)) ?? {}
    if (!sessions || typeof sessions !== "object" || Array.isArray(sessions)) return []
    return Object.values(sessions).filter((entry) => entry?.status === "running" && typeof entry.sessionId === "string" && entry.sessionId.trim())
  }

  async function upsertPanelSession(entry = {}, { expectedPanelSession = null } = {}) {
    const sid =
      typeof entry.sessionId === "string" && entry.sessionId.trim()
        ? entry.sessionId.trim()
        : typeof entry.hostSessionId === "string" && entry.hostSessionId.trim()
          ? entry.hostSessionId.trim()
          : ""
    if (!sid) return false

    return withOwnerLock(`${panelStatePath}.lock`, async () => {
      let sessions = {}
      try {
        const parsed = await readJsonIfExists(panelStatePath, null)
        if (parsed && typeof parsed.sessions === "object" && !Array.isArray(parsed.sessions)) {
          sessions = { ...parsed.sessions }
        }
      } catch {}

      const prev = sessions[sid] ?? {}
      // 冷恢复依据旧快照决定收口，不能覆盖其间写入的续派轮次。
      if (expectedPanelSession && ["status", "sessionKey", "attemptId", "startedAt", "updatedAt"]
        .some((key) => prev[key] !== expectedPanelSession[key])) return false
      sessions[sid] = {
        ...prev,
        ...entry,
        sessionId: sid,
        updatedAt: Date.now(),
      }
      const kept = Object.entries(sessions)
        .filter(([, v]) => v && typeof v.sessionId === "string")
        .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
        .slice(0, MAX_PANEL_SESSIONS)

      await atomicJson(panelStatePath, {
        schemaVersion: 2,
        sessions: Object.fromEntries(kept),
      })
      return true
    })
  }

  async function pruneStreamDirIfNeeded() {
    try {
      const names = (await fsp.readdir(streamsDir)).filter((n) => n.endsWith(".jsonl"))
      if (names.length <= MAX_STREAM_FILES) return
      const stats = []
      for (const name of names) {
        const fp = path.join(streamsDir, name)
        try {
          const st = await fsp.stat(fp)
          stats.push({ fp, mtimeMs: st.mtimeMs })
        } catch {}
      }
      stats.sort((a, b) => a.mtimeMs - b.mtimeMs)
      for (let i = 0; i < stats.length - MAX_STREAM_FILES; i += 1) {
        await fsp.unlink(stats[i].fp).catch(() => {})
      }
    } catch {}
  }

  function enqueueSanitizedStreamLine(sid, sanitized) {
    const filePath = path.join(streamsDir, `${sanitizeSessionFileId(sid)}.jsonl`)
    const prev = streamWriteQueues.get(filePath) ?? Promise.resolve()
    const job = prev
      .catch(() => {})
      .then(async () => {
        await fsp.mkdir(streamsDir, { recursive: true, mode: 0o700 })
        return withOwnerLock(`${filePath}.lock`, async () => {
          let size = 0
          try {
            const st = await fsp.stat(filePath)
            size = st.size
          } catch {}
          if (size >= MAX_STREAM_FILE_BYTES) return false

          const truncLine =
            JSON.stringify({ kind: "status", status: "truncated", message: "观测流已达 2 MiB 上限", ts: Date.now() }) + "\n"
          const truncBytes = Buffer.byteLength(truncLine, "utf8")
          const line = JSON.stringify(sanitized) + "\n"
          const lineBytes = Buffer.byteLength(line, "utf8")
          if (size + lineBytes + truncBytes > MAX_STREAM_FILE_BYTES) {
            if (size + truncBytes <= MAX_STREAM_FILE_BYTES) {
              await fsp.appendFile(filePath, truncLine, { encoding: "utf8", mode: 0o600 })
            }
            return false
          }
          await fsp.appendFile(filePath, line, { encoding: "utf8", mode: 0o600 })
          await pruneStreamDirIfNeeded()
          return true
        })
      })

    streamWriteQueues.set(filePath, job)
    return job.finally(() => {
      if (streamWriteQueues.get(filePath) === job) {
        streamWriteQueues.delete(filePath)
      }
    })
  }

  function flushChunkHoldbacks(sidFilter = null) {
    const jobs = []
    for (const [key, st] of [...streamChunkState.entries()]) {
      if (sidFilter !== null && st.sid !== sidFilter) continue
      // 必须先以当前 state 完成 flush 提取，再删除 Map 条目，避免新建空状态丢失暂存正文
      const flushedText = sanitizeChunkAcrossBoundaries(st.sid, st.kind, "", { ts: st.lastTs, flush: true })
      streamChunkState.delete(key)
      if (flushedText) {
        const sanitized = sanitizeStreamEvent({ kind: st.kind, text: flushedText, ts: st.lastTs })
        if (sanitized) jobs.push(enqueueSanitizedStreamLine(st.sid, sanitized))
      }
    }
    return jobs
  }

  /**
   * 写入 DSH 脱敏实时观测流 `<streamsDir>/<safeSessionId>.jsonl`（跨实例文件锁严格保护 2 MiB 上限，支持跨分片敏感值脱敏）。
   */
  function appendStreamEvent(sessionId, event) {
    const sid = typeof sessionId === "string" ? sessionId.trim() : ""
    if (!sid || !event || typeof event !== "object" || Array.isArray(event)) return Promise.resolve(false)

    const isTerminalStatus =
      event.kind === "status" && (event.status === "done" || event.status === "failed" || event.status === "truncated")
    if (isTerminalStatus) {
      flushChunkHoldbacks(sid)
    }

    const isChunkedTextEvent =
      typeof event.text === "string" && (event.kind === "assistant" || event.kind === "thought")
    const eventTs = typeof event.ts === "number" ? event.ts : Date.now()
    const eventCopy = isChunkedTextEvent
      ? { ...event, text: sanitizeChunkAcrossBoundaries(sid, event.kind, event.text, { ts: eventTs }) }
      : event
    const sanitized = sanitizeStreamEvent(eventCopy)
    if (!sanitized) {
      return Promise.resolve(isChunkedTextEvent)
    }

    return enqueueSanitizedStreamLine(sid, sanitized)
  }

  async function flushStreams() {
    flushChunkHoldbacks(null)
    while (streamWriteQueues.size > 0) {
      await Promise.allSettled([...streamWriteQueues.values()])
    }
  }

  return {
    memberConvsPath,
    directCallBindPath,
    panelStatePath,
    stopStatePath,
    streamsDir,
    recordStopState,
    readStopState,
    clearStopState,
    registerMemberSession,
    markMemberSessionSettled,
    revokeMemberSession,
    rollbackManagedAttempt,
    lookupMemberByConvId,
    lookupSessionRecord,
    lookupSessionMode,
    recordCallerBinding,
    consumeCallerBindingRecord,
    consumeCallerBinding,
    listRunningPanelSessions,
    upsertPanelSession,
    appendStreamEvent,
    flushStreams,
  }
}
