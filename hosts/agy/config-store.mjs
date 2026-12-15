import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { atomicJson, StoreError, withOwnerLock } from "../../core/fs-atomic.mjs"
import { STATION_KEYS, validateStationsConfig } from "../../transport/runner.mjs"

const MACOS_SUN_PATH_SAFE_MAX = 99
const MIN_STALL_MS = 10_000
const MAX_STALL_MS = 86_400_000
const DEFAULT_STALL_MS = 600_000
const MIN_AGY_NOT_STARTED_MS = 15_000
const MAX_AGY_NOT_STARTED_MS = 600_000
const DEFAULT_AGY_NOT_STARTED_MS = 180_000
const VALID_LOG_LEVELS = new Set(["off", "info", "debug"])

export const AGY_CONFIG_SCHEMA = "twr/v4-host-config"

function makeConfigError(code, message) {
  return new StoreError(code, message)
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function resolveRealPathWithTail(targetPath) {
  const normalized = path.resolve(targetPath)
  const tail = []
  let cursor = normalized
  while (true) {
    try {
      const real = fs.realpathSync(cursor)
      return path.join(real, ...tail)
    } catch (err) {
      if (err?.code === "ENOENT") {
        const parent = path.dirname(cursor)
        if (parent === cursor) break
        tail.unshift(path.basename(cursor))
        cursor = parent
        continue
      }
      throw err
    }
  }
  return normalized
}

export function resolveAgyStationsPath(env = process.env) {
  const explicit = env?.TWR_AGY_STATIONS_PATH?.trim()
  if (explicit) return explicit
  const home = env?.HOME?.trim() || os.homedir()
  return path.join(home, ".team-work", "agy-stations.json")
}

export function resolveRuntimeSettingsPath(env = process.env) {
  const explicit = env?.TWR_RUNTIME_SETTINGS_PATH?.trim()
  if (explicit) return explicit
  const home = env?.HOME?.trim() || os.homedir()
  return path.join(home, ".team-work", "mcp", "runtime-settings.json")
}

export function resolveAllowedLogRoots(env = process.env) {
  const home = env?.HOME?.trim() || os.homedir()
  const rawRoots = [
    path.join(home, ".team-work"),
    env?.PLUGIN_DATA?.trim() || "",
    os.tmpdir(),
    ...(env?.TWR_ALLOWED_LOG_ROOTS ? String(env.TWR_ALLOWED_LOG_ROOTS).split(path.delimiter) : []),
  ].filter(Boolean)
  return [...new Set(rawRoots.map((root) => resolveRealPathWithTail(root)))]
}

/**
 * 校验 logDir：留空走默认；非空必须为绝对路径、无 `..` 越界且落在用户公共目录或系统临时目录。
 */
export function validateLogDir(rawPath, { env = process.env } = {}) {
  if (rawPath === undefined || rawPath === null) return ""
  if (typeof rawPath !== "string") {
    throw makeConfigError("INVALID_LOG_DIR", "runtime.logDir 必须是字符串")
  }
  const trimmed = rawPath.trim()
  if (!trimmed) return ""
  if (!path.isAbsolute(trimmed)) {
    throw makeConfigError("INVALID_LOG_DIR", `logDir 必须是绝对路径：${trimmed}`)
  }
  if (trimmed.split(/[\\/]+/).includes("..")) {
    throw makeConfigError("INVALID_LOG_DIR", `logDir 禁止包含 '..' 越界路径段：${trimmed}`)
  }
  let realTarget
  try {
    realTarget = resolveRealPathWithTail(trimmed)
  } catch (err) {
    throw makeConfigError("INVALID_LOG_DIR", `无法解析 logDir 路径（${String(err?.message ?? err)}）`)
  }
  const allowedRoots = resolveAllowedLogRoots(env)
  const allowed = allowedRoots.some((root) => realTarget === root || realTarget.startsWith(root + path.sep))
  if (!allowed) {
    throw makeConfigError(
      "INVALID_LOG_DIR",
      `logDir 仅允许落在 ~/.team-work/、PLUGIN_DATA 或系统临时目录下：${trimmed}`,
    )
  }
  return trimmed
}

function defaultConfigPayload() {
  return {
    schema: AGY_CONFIG_SCHEMA,
    updatedAt: null,
    stations: {},
    runtime: {
      dshSocketPath: "",
      logDir: "",
      logLevel: "info",
      stallThresholdMs: DEFAULT_STALL_MS,
      agyNotStartedTimeoutMs: DEFAULT_AGY_NOT_STARTED_MS,
    },
  }
}

function validateAgyHostConfig(input, { env = process.env } = {}) {
  if (!isPlainObject(input)) {
    throw makeConfigError("AGY_CONFIG_INVALID", "AGY 配置根节点必须是 JSON 对象")
  }
  for (const k of Object.keys(input)) {
    if (!["schema", "updatedAt", "stations", "runtime"].includes(k)) {
      throw makeConfigError("AGY_CONFIG_INVALID", `AGY 配置包含未知顶层键：${k}`)
    }
  }
  if (input.schema !== undefined && input.schema !== AGY_CONFIG_SCHEMA) {
    throw makeConfigError("AGY_CONFIG_INVALID", `不支持的 schema：${String(input.schema)}（预期 ${AGY_CONFIG_SCHEMA}）`)
  }

  const rawStations = input.stations ?? {}
  if (!isPlainObject(rawStations)) {
    throw makeConfigError("AGY_CONFIG_INVALID", "stations 必须是 JSON 对象")
  }
  const stations = validateStationsConfig(rawStations, {
    runnerId: "agy-conv",
    requireProviderAgy: true,
    errorCode: "AGY_CONFIG_INVALID",
  })

  const rawRuntime = input.runtime ?? {}
  if (!isPlainObject(rawRuntime)) {
    throw makeConfigError("AGY_CONFIG_INVALID", "runtime 必须是 JSON 对象")
  }
  for (const k of Object.keys(rawRuntime)) {
    if (!["dshSocketPath", "logDir", "logLevel", "stallThresholdMs", "agyNotStartedTimeoutMs"].includes(k)) {
      throw makeConfigError("AGY_CONFIG_INVALID", `runtime 包含未知字段：${k}`)
    }
  }

  let dshSocketPath = ""
  if (rawRuntime.dshSocketPath !== undefined && rawRuntime.dshSocketPath !== null) {
    if (typeof rawRuntime.dshSocketPath !== "string") {
      throw makeConfigError("AGY_CONFIG_INVALID", "runtime.dshSocketPath 必须是字符串")
    }
    dshSocketPath = rawRuntime.dshSocketPath.trim()
    if (dshSocketPath) {
      if (!path.isAbsolute(dshSocketPath) || dshSocketPath.split(/[\\/]+/).includes("..")) {
        throw makeConfigError("AGY_CONFIG_INVALID", `runtime.dshSocketPath 必须是无 '..' 的绝对路径：${dshSocketPath}`)
      }
      if (Buffer.byteLength(dshSocketPath, "utf8") > MACOS_SUN_PATH_SAFE_MAX) {
        throw makeConfigError("AGY_CONFIG_INVALID", `runtime.dshSocketPath 字节长度不能超过 ${MACOS_SUN_PATH_SAFE_MAX}`)
      }
    }
  }

  const logDir = validateLogDir(rawRuntime.logDir, { env })
  const rawLevel =
    typeof rawRuntime.logLevel === "string" && rawRuntime.logLevel.trim()
      ? rawRuntime.logLevel.trim().toLowerCase()
      : "info"
  if (!VALID_LOG_LEVELS.has(rawLevel)) {
    throw makeConfigError("AGY_CONFIG_INVALID", `runtime.logLevel 仅支持 off | info | debug（收到：${rawLevel}）`)
  }

  let stallThresholdMs = DEFAULT_STALL_MS
  if (rawRuntime.stallThresholdMs !== undefined && rawRuntime.stallThresholdMs !== null && rawRuntime.stallThresholdMs !== "") {
    const parsed = Number(rawRuntime.stallThresholdMs)
    if (!Number.isInteger(parsed) || parsed < MIN_STALL_MS || parsed > MAX_STALL_MS) {
      throw makeConfigError(
        "AGY_CONFIG_INVALID",
        `runtime.stallThresholdMs 必须是 [${MIN_STALL_MS}, ${MAX_STALL_MS}] 区间内的整数`,
      )
    }
    stallThresholdMs = parsed
  }

  let agyNotStartedTimeoutMs = DEFAULT_AGY_NOT_STARTED_MS
  if (
    rawRuntime.agyNotStartedTimeoutMs !== undefined &&
    rawRuntime.agyNotStartedTimeoutMs !== null &&
    rawRuntime.agyNotStartedTimeoutMs !== ""
  ) {
    if (typeof rawRuntime.agyNotStartedTimeoutMs !== "number" && typeof rawRuntime.agyNotStartedTimeoutMs !== "string") {
      throw makeConfigError(
        "AGY_CONFIG_INVALID",
        `runtime.agyNotStartedTimeoutMs 必须是 [${MIN_AGY_NOT_STARTED_MS}, ${MAX_AGY_NOT_STARTED_MS}] 区间内的整数`,
      )
    }
    const parsed = Number(rawRuntime.agyNotStartedTimeoutMs)
    if (!Number.isInteger(parsed) || parsed < MIN_AGY_NOT_STARTED_MS || parsed > MAX_AGY_NOT_STARTED_MS) {
      throw makeConfigError(
        "AGY_CONFIG_INVALID",
        `runtime.agyNotStartedTimeoutMs 必须是 [${MIN_AGY_NOT_STARTED_MS}, ${MAX_AGY_NOT_STARTED_MS}] 区间内的整数`,
      )
    }
    agyNotStartedTimeoutMs = parsed
  }

  return {
    schema: AGY_CONFIG_SCHEMA,
    updatedAt: typeof input.updatedAt === "string" ? input.updatedAt : null,
    stations,
    runtime: {
      dshSocketPath,
      logDir,
      logLevel: rawLevel,
      stallThresholdMs,
      agyNotStartedTimeoutMs,
    },
  }
}

export function createAgyConfigStore({
  env = process.env,
  configPath,
  runtimeSettingsPath,
  logger = null,
} = {}) {
  const targetConfigPath = configPath?.trim() || resolveAgyStationsPath(env)
  const targetRuntimeSettingsPath = runtimeSettingsPath?.trim() || resolveRuntimeSettingsPath(env)

  let config = defaultConfigPayload()
  let exists = false
  let corrupt = null
  let updatedAt = null

  function loadInitialSync() {
    try {
      const raw = fs.readFileSync(targetConfigPath, "utf8")
      exists = true
      const parsed = JSON.parse(raw)
      config = validateAgyHostConfig(parsed, { env })
      corrupt = null
      updatedAt = config.updatedAt
      if (!updatedAt) {
        try {
          updatedAt = fs.statSync(targetConfigPath).mtime.toISOString()
        } catch {}
      }
    } catch (err) {
      if (err?.code === "ENOENT") {
        exists = false
        corrupt = null
        config = defaultConfigPayload()
        updatedAt = null
        return
      }
      exists = true
      config = defaultConfigPayload()
      corrupt = {
        code: "CONFIG_CORRUPT",
        message: `AGY 配置文件 ${targetConfigPath} 损坏或格式非法（${String(err?.message ?? err)}）；已保护原文件不静默覆盖`,
      }
    }
  }

  loadInitialSync()

  function resolveEffectiveRuntime() {
    const home = env?.HOME?.trim() || os.homedir()
    const defaultLogDir = env?.TWR_LOG_DIR?.trim() || path.join(home, ".team-work", "logs")
    const envLevel = env?.TWR_LOG_LEVEL?.trim()?.toLowerCase()
    const defaultLevel = VALID_LOG_LEVELS.has(envLevel) ? envLevel : "info"
    const envStall = Number(env?.TWR_STALL_MS)
    const defaultStall =
      Number.isFinite(envStall) && envStall >= MIN_STALL_MS && envStall <= MAX_STALL_MS
        ? Math.round(envStall)
        : DEFAULT_STALL_MS

    const explicitSocket = config.runtime.dshSocketPath?.trim()
    const explicitLogDir = config.runtime.logDir?.trim()
    const effectiveLevel = exists && !corrupt ? config.runtime.logLevel : defaultLevel
    const effectiveStall = exists && !corrupt ? config.runtime.stallThresholdMs : defaultStall
    const effectiveAgyNotStarted =
      exists && !corrupt ? (config.runtime.agyNotStartedTimeoutMs ?? DEFAULT_AGY_NOT_STARTED_MS) : DEFAULT_AGY_NOT_STARTED_MS

    return {
      dshSocketPath: explicitSocket || env?.TWR_ACP_SOCKET?.trim() || "",
      logDir: explicitLogDir || defaultLogDir,
      logLevel: effectiveLevel,
      stallThresholdMs: effectiveStall,
      agyNotStartedTimeoutMs: effectiveAgyNotStarted,
    }
  }

  async function syncRuntimeSettings(eff) {
    const payload = {
      schemaVersion: 2,
      logDir: eff.logDir,
      logLevel: eff.logLevel,
      updatedAt: new Date().toISOString(),
    }
    await atomicJson(targetRuntimeSettingsPath, payload)
  }

  async function save(nextInput, { forceOverwrite = false } = {}) {
    return withOwnerLock(`${targetConfigPath}.lock`, async () => {
      // 并发下再次从磁盘核查损坏态，防止绕过内存状态直接覆盖
      try {
        const raw = await fsp.readFile(targetConfigPath, "utf8")
        const parsed = JSON.parse(raw)
        validateAgyHostConfig(parsed, { env })
      } catch (err) {
        if (err?.code !== "ENOENT" && !forceOverwrite) {
          throw makeConfigError(
            "CONFIG_CORRUPT",
            `AGY 配置文件 ${targetConfigPath} 损坏或格式非法，需传 forceOverwrite: true 才允许覆盖`,
          )
        }
      }

      const validated = validateAgyHostConfig(nextInput, { env })
      const nowIso = new Date().toISOString()
      const toWrite = {
        ...validated,
        updatedAt: nowIso,
      }
      await atomicJson(targetConfigPath, toWrite)
      await fsp.chmod(targetConfigPath, 0o600).catch(() => {})

      config = toWrite
      exists = true
      corrupt = null
      updatedAt = nowIso

      const effectiveRuntime = resolveEffectiveRuntime()
      const warnings = []
      try {
        await syncRuntimeSettings(effectiveRuntime)
      } catch (err) {
        const msg = `主配置已保存，但同步 Sidecar 运行时设置失败：${String(err?.message ?? err)}`
        warnings.push(msg)
        logger?.info?.("agy-runtime-settings-sync-warn", { detail: msg })
      }

      return {
        ok: true,
        config: structuredClone(config),
        effectiveRuntime,
        configPath: targetConfigPath,
        runtimeSettingsPath: targetRuntimeSettingsPath,
        updatedAt,
        warnings,
      }
    })
  }

  function getState() {
    return {
      exists,
      corrupt,
      configPath: targetConfigPath,
      runtimeSettingsPath: targetRuntimeSettingsPath,
      updatedAt,
      config: structuredClone(config),
      effectiveRuntime: resolveEffectiveRuntime(),
    }
  }

  function resolveSocketCandidates() {
    const home = env?.HOME?.trim() || os.homedir()
    const dshHome = env?.DSH_HOME?.trim() || path.join(home, ".dsh")
    const out = []
    const customSocket = config.runtime.dshSocketPath?.trim()
    if (customSocket) out.push(customSocket)
    else if (env?.TWR_ACP_SOCKET?.trim()) out.push(env.TWR_ACP_SOCKET.trim())
    out.push(path.join(dshHome, "acp-desktop.sock"))
    out.push(path.join(dshHome, "acp-web.sock"))
    return [...new Set(out)]
  }

  return {
    configPath: targetConfigPath,
    runtimeSettingsPath: targetRuntimeSettingsPath,
    stationKeys: STATION_KEYS,
    getState,
    getConfig: () => structuredClone(config),
    getStations: () => structuredClone(config.stations),
    getRuntimeSettings: resolveEffectiveRuntime,
    getStallMs: () => resolveEffectiveRuntime().stallThresholdMs,
    getAgyNotStartedMs: () => resolveEffectiveRuntime().agyNotStartedTimeoutMs,
    resolveSocketCandidates,
    save,
    reload: loadInitialSync,
  }
}
