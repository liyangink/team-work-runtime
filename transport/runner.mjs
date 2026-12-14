import { StoreError } from "../core/fs-atomic.mjs"

export const STATION_KEYS = Object.freeze(["scout", "architect", "builder", "reviewer", "expert", "default"])
export const PRIMARY_STATIONS = Object.freeze(["scout", "architect", "builder", "reviewer", "expert"])
export const FALLBACK_ELIGIBLE_STATIONS = new Set(["scout", "architect", "builder"])

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function deriveModelFamily(model) {
  const m = String(model ?? "").trim().toLowerCase()
  if (m.startsWith("claude")) return "claude"
  if (m.startsWith("gemini")) return "gemini"
  if (m.startsWith("gpt")) return "gpt"
  return m.split(/[-_./]/)[0] || "unknown"
}

const SENSITIVE_KEY_PATTERN = /(?:api[_-]?key|token|secret|password|passwd|csrf|authorization|cookie|credential)/i

export function redactSensitiveText(text) {
  if (typeof text !== "string" || !text) return ""
  return text
    .replace(
      /("(?:[^"]*(?:api[_-]?key|token|secret|password|passwd|csrf|authorization|cookie|credential)[^"]*)"\s*:\s*)"(?:\\.|[^"\\])*"/gi,
      '$1"[REDACTED]"',
    )
    .replace(
      /('(?:[^']*(?:api[_-]?key|token|secret|password|passwd|csrf|authorization|cookie|credential)[^']*)'\s*:\s*)'(?:\\.|[^'\\])*'/gi,
      "$1'[REDACTED]'",
    )
    .replace(/\bAuthorization\s*:\s*(?:(?:Bearer|Basic|Digest|Token|ApiKey)\s+)?\S+/gi, "Authorization: [REDACTED]")
    .replace(/\b(?:Bearer|token|api[_-]?key|secret|password|passwd|csrf|authorization|access[_-]?token|refresh[_-]?token)\b[=:\s]+\S+/gi, "[REDACTED]")
}

export function redactSensitiveValue(value, depth = 0) {
  if (depth > 8) return "[TRUNCATED]"
  if (typeof value === "string") return redactSensitiveText(value)
  if (Array.isArray(value)) return value.map((v) => redactSensitiveValue(v, depth + 1))
  if (!value || typeof value !== "object") return value
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = "[REDACTED]"
    } else {
      out[k] = redactSensitiveValue(v, depth + 1)
    }
  }
  return out
}

export function normalizeModelEntry(raw, { runnerId = "unknown", station = null, forbidProviderAgy = false } = {}) {
  if (!isPlainObject(raw)) {
    throw new StoreError("CONFIG_CORRUPT", `${runnerId} 工位${station ? ` ${station}` : ""} 模型配置项必须是对象`)
  }
  if (Object.hasOwn(raw, "tier")) {
    throw new StoreError("INVALID_MODEL", `tier 语法已在 v4 废除，请直接指定精确 provider/model`)
  }
  const provider = typeof raw.provider === "string" ? raw.provider.trim() : ""
  const model = typeof (raw.model ?? raw.modelName) === "string" ? String(raw.model ?? raw.modelName).trim() : ""
  if (/^tier:/i.test(provider) || /^tier:/i.test(model)) {
    throw new StoreError("INVALID_MODEL", `tier 语法已在 v4 废除，请直接指定精确 provider/model`)
  }
  if (!provider || !model) {
    throw new StoreError("CONFIG_CORRUPT", `${runnerId} 工位${station ? ` ${station}` : ""} 模型配置缺少非空 provider/model`)
  }

  const normalizedProvider = provider.toLowerCase() === "agy" ? "agy" : provider
  if (forbidProviderAgy && normalizedProvider === "agy") {
    throw new StoreError(
      "PROVIDER_NAME_CONFLICT",
      `${runnerId} 工位${station ? ` ${station}` : ""} 禁止使用保留 provider 名称 "agy"`,
    )
  }

  let effort
  if (Object.hasOwn(raw, "effort") && raw.effort !== undefined) {
    if (typeof raw.effort !== "string" || !raw.effort.trim() || raw.effort.trim() === "none") {
      throw new StoreError(
        "CONFIG_CORRUPT",
        `${runnerId} 工位${station ? ` ${station}` : ""} effort 必须是非空字符串且不能为 "none"`,
      )
    }
    effort = raw.effort.trim()
    if (normalizedProvider === "agy") {
      throw new StoreError(
        "AGY_EFFORT_UNSUPPORTED",
        `AGY 平台不支持独立 effort 参数（收到 effort=${effort}）；请改用带强度后缀的精确 model ID`,
      )
    }
  }

  let family = deriveModelFamily(model)
  if (Object.hasOwn(raw, "family") && raw.family !== undefined) {
    if (typeof raw.family !== "string" || !raw.family.trim()) {
      throw new StoreError("CONFIG_CORRUPT", `${runnerId} 工位${station ? ` ${station}` : ""} family 必须是非空字符串`)
    }
    family = raw.family.trim().toLowerCase()
  }

  return {
    provider: normalizedProvider,
    model,
    family,
    ...(effort !== undefined ? { effort } : {}),
  }
}

export function validateStationsConfig(
  rawStations,
  { runnerId = "unknown", forbidProviderAgy = false, requireProviderAgy = false, errorCode = "CONFIG_CORRUPT" } = {},
) {
  if (rawStations === undefined || rawStations === null) return {}
  if (!isPlainObject(rawStations)) {
    throw new StoreError(errorCode, `${runnerId} stations 配置必须是 JSON 对象`)
  }
  const out = {}
  for (const [key, rawEntry] of Object.entries(rawStations)) {
    if (!STATION_KEYS.includes(key)) {
      throw new StoreError(errorCode, `${runnerId} stations 含未知工位键：${key}`)
    }
    const candidates = Array.isArray(rawEntry) ? rawEntry : [rawEntry]
    if (candidates.length === 0) {
      throw new StoreError(errorCode, `${runnerId} 工位 ${key} 候选数组不能为空`)
    }
    const normalized = []
    for (const item of candidates) {
      const entry = normalizeModelEntry(item, { runnerId, station: key, forbidProviderAgy })
      if (requireProviderAgy && entry.provider !== "agy") {
        throw new StoreError(errorCode, `${runnerId} 工位 ${key} 的 provider 必须为 "agy"，收到：${entry.provider}`)
      }
      normalized.push(entry)
    }
    out[key] = normalized
  }
  return out
}

/**
 * 统一构造跨平台逻辑会话键 `${platform}:${hostSessionId}`，与 runtime/board.mjs 命名空间保持同构。
 */
export function makeSessionKey(platform, hostSessionId) {
  const p = String(platform ?? "").trim().toLowerCase()
  const h = String(hostSessionId ?? "").trim()
  if (!p || !h) {
    throw new StoreError("INVALID_PARAMS", "makeSessionKey 需要非空 platform 与 hostSessionId")
  }
  return `${p}:${h}`
}

export function normalizeSessionKey(sessionKey) {
  if (typeof sessionKey !== "string") return null
  const trimmed = sessionKey.trim()
  if (!trimmed) return null
  const colonIdx = trimmed.indexOf(":")
  if (colonIdx <= 0) return trimmed
  const prefix = trimmed.slice(0, colonIdx).trim().toLowerCase()
  const hostId = trimmed.slice(colonIdx + 1).trim()
  if (!prefix || !hostId) return trimmed
  return `${prefix}:${hostId}`
}

export function parseSessionKeyPlatform(sessionKey) {
  if (typeof sessionKey !== "string" || !sessionKey.includes(":")) return null
  const prefix = sessionKey.split(":")[0].trim().toLowerCase()
  return prefix || null
}

export function distinctModelKey(entry) {
  if (!entry) return ""
  const p = String(entry.provider ?? "").trim()
  const m = String(entry.model ?? entry.modelName ?? "").trim()
  return `${p}/${m}`
}

export function modelSpecKey(entry) {
  if (!entry) return ""
  const p = String(entry.provider ?? "").trim()
  const m = String(entry.model ?? entry.modelName ?? "").trim()
  const effort = typeof entry?.effort === "string" && entry.effort.trim() ? entry.effort.trim() : ""
  return JSON.stringify([p, m, effort])
}

/**
 * 校验 Runner 是否实现全部 4 个深度控制面方法：readStations / launch / inspect / cancel。
 */
export function assertValidRunner(runner) {
  if (!runner || typeof runner.id !== "string" || !runner.id.trim()) {
    throw new StoreError("INVALID_RUNNER", "Runner 必须提供非空字符串 id")
  }
  if (runner.platform !== "dsh" && runner.platform !== "agy") {
    throw new StoreError("INVALID_RUNNER", `Runner (${runner.id}) platform 必须为 "dsh" 或 "agy"`)
  }
  for (const method of ["readStations", "launch", "inspect", "cancel"]) {
    if (typeof runner[method] !== "function") {
      throw new StoreError("INVALID_RUNNER", `Runner (${runner.id}) 缺少必需方法 ${method}()`)
    }
  }
  return runner
}
