import { readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { StoreError } from "../../core/fs-atomic.mjs"
import { deriveModelFamily, makeSessionKey, normalizeModelEntry, validateStationsConfig } from "../runner.mjs"

export function defaultAgyStationsPath(env = process.env) {
  const custom = env?.TWR_AGY_STATIONS_PATH?.trim()
  return custom || path.join(os.homedir(), ".team-work", "agy-stations.json")
}

const EXPLICIT_REJECT_CODES = new Set([
  "AGY_MODEL_INVALID",
  "AGY_EFFORT_UNSUPPORTED",
  "LEAD_CONV_UNBOUND",
  "INVALID_PARAMS",
  "SESSION_NOT_FOUND",
  "PROVIDER_MISMATCH",
])

/**
 * AgyConvRunner：通过 Sidecar RPC 驱动 AGY 本平台会话与读取用户公共 AGY stations 配置。
 * - 严格禁止独立 effort 参数（AGY_EFFORT_UNSUPPORTED）；
 * - agy/create_session 超时返回无 sessionKey 的 unknown（阻断盲目自动重投）；
 * - cancel 返回 hostStopRequired: true 要求人机核查停止。
 */
export class AgyConvRunner {
  id = "agy-conv"
  platform = "agy"
  #client
  #stationsPath
  #readStationsFileFn
  #createTimeoutMs
  #sendTimeoutMs
  #statusTimeoutMs
  #logger

  constructor({
    sidecarClient,
    stationsPath = null,
    readStationsFileFn = null,
    createTimeoutMs = 20_000,
    sendTimeoutMs = 20_000,
    statusTimeoutMs = 8_000,
    logger = null,
  } = {}) {
    if (!sidecarClient || typeof sidecarClient.request !== "function") {
      throw new StoreError("INVALID_RUNNER", "AgyConvRunner 需要有效的 sidecarClient")
    }
    this.#client = sidecarClient
    this.#stationsPath = stationsPath
    this.#readStationsFileFn = readStationsFileFn
    this.#createTimeoutMs = createTimeoutMs
    this.#sendTimeoutMs = sendTimeoutMs
    this.#statusTimeoutMs = statusTimeoutMs
    this.#logger = logger
  }

  #resolveStationsPath() {
    if (typeof this.#stationsPath === "function") return this.#stationsPath()
    return this.#stationsPath || defaultAgyStationsPath()
  }

  async #readLocalStationsConfig() {
    let rawData
    if (typeof this.#readStationsFileFn === "function") {
      rawData = await this.#readStationsFileFn()
      if (rawData === undefined || rawData === null) return {}
      if (typeof rawData === "string") {
        let parsed
        try {
          parsed = JSON.parse(rawData)
        } catch (err) {
          throw new StoreError("AGY_CONFIG_CORRUPT", `AGY stations JSON 解析失败：${err.message}`)
        }
        return validateStationsConfig(parsed?.stations ?? parsed, {
          runnerId: this.id,
          requireProviderAgy: true,
          errorCode: "AGY_CONFIG_CORRUPT",
        })
      }
      return validateStationsConfig(rawData?.stations ?? rawData, {
        runnerId: this.id,
        requireProviderAgy: true,
        errorCode: "AGY_CONFIG_CORRUPT",
      })
    }

    const filePath = this.#resolveStationsPath()
    let rawText
    try {
      rawText = await readFile(filePath, "utf8")
    } catch (err) {
      if (err?.code === "ENOENT") return {}
      throw new StoreError("AGY_CONFIG_CORRUPT", `读取 AGY stations 失败 (${filePath})：${err.message}`)
    }
    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch (err) {
      throw new StoreError("AGY_CONFIG_CORRUPT", `AGY stations JSON 格式损坏 (${filePath})：${err.message}`)
    }
    return validateStationsConfig(parsed?.stations ?? parsed, {
      runnerId: this.id,
      requireProviderAgy: true,
      errorCode: "AGY_CONFIG_CORRUPT",
    })
  }

  async readStations({ forceRefresh = false } = {}) {
    const stations = await this.#readLocalStationsConfig()
    let models = []
    let connected = true
    let warning = null
    try {
      const res = await this.#client.request(
        "agy/list_models",
        { force: Boolean(forceRefresh) },
        { timeoutMs: this.#statusTimeoutMs, timeoutCode: "AGY_MODEL_LIST_UNAVAILABLE" },
      )
      if (Array.isArray(res?.models)) {
        models = res.models
          .map((m) => {
            if (typeof m === "string") {
              const name = m.trim()
              return name ? { provider: "agy", model: name, family: deriveModelFamily(name), runner: this.id } : null
            }
            if (m && typeof m === "object") {
              const rawName = typeof m.model === "string" && m.model.trim() ? m.model.trim() : typeof m.id === "string" ? m.id.trim() : ""
              if (!rawName) return null
              const family = m.family ? String(m.family).trim().toLowerCase() : deriveModelFamily(rawName)
              return { provider: "agy", model: rawName, family, runner: this.id }
            }
            return null
          })
          .filter(Boolean)
      }
    } catch (err) {
      connected = false
      warning = err?.message ?? String(err)
    }

    return {
      runner: this.id,
      platform: this.platform,
      connected,
      profile: "agy-local",
      stations,
      models,
      ...(warning ? { warning } : {}),
    }
  }

  async launch(req) {
    const mode = req?.mode ?? "new"
    let normalizedModel = null
    if (req?.model) {
      const rawProv = typeof req.model.provider === "string" ? req.model.provider.trim().toLowerCase() : ""
      if (rawProv && rawProv !== "agy") {
        return {
          outcome: "rejected",
          confirmedNotStarted: true,
          code: "PROVIDER_MISMATCH",
          error: `AgyConvRunner 仅支持 provider="agy"，拒绝模型 provider="${req.model.provider}"`,
        }
      }
      try {
        normalizedModel = normalizeModelEntry({ ...req.model, provider: "agy" }, { runnerId: this.id })
      } catch (err) {
        return { outcome: "rejected", confirmedNotStarted: true, error: err.message, code: err.code }
      }
    }

    if (mode === "new") {
      if (!normalizedModel?.model) {
        return { outcome: "rejected", confirmedNotStarted: true, error: "AGY 新建会话缺少有效 model" }
      }
      const leadConversationId = req?.leadContext?.conversationId
      if (typeof leadConversationId !== "string" || !leadConversationId.trim()) {
        return {
          outcome: "rejected",
          confirmedNotStarted: true,
          code: "LEAD_CONV_UNBOUND",
          error: "AGY 新建成员必须绑定主对话 leadConversationId",
        }
      }

      let created
      try {
        // 先仅创建空白对话拿到 sessionId，严格完成 onBound 绑定校验后再投递业务正文（P0-06）
        created = await this.#client.request(
          "agy/create_session",
          {
            leadConversationId: leadConversationId.trim(),
            title: req.title,
            model: normalizedModel.model,
            createOnly: true,
            ...(req.tags ? { tags: req.tags } : {}),
          },
          { timeoutMs: this.#createTimeoutMs, timeoutCode: "AGY_CREATE_UNKNOWN" },
        )
      } catch (err) {
        if (err?.confirmedNotStarted === true || EXPLICIT_REJECT_CODES.has(err?.code)) {
          return {
            outcome: "rejected",
            confirmedNotStarted: true,
            ...(err?.code ? { code: err.code } : {}),
            error: err.message,
          }
        }
        return {
          outcome: "unknown",
          error: `AGY 创建会话结果不确定（禁止自动盲重投）：${err.message}`,
        }
      }

      const hostSessionId = created?.sessionId
      if (typeof hostSessionId !== "string" || !hostSessionId.trim()) {
        return { outcome: "unknown", error: "agy/create_session 未返回合法 sessionId" }
      }
      const sessionKey = makeSessionKey(this.platform, hostSessionId)
      const sessionRef = {
        sessionKey,
        runner: this.id,
        platform: this.platform,
        hostSessionId,
      }
      await req.onBound?.(sessionRef)
      try {
        await this.#client.request(
          "agy/send_turn",
          { sessionId: hostSessionId, prompt: req.prompt },
          { timeoutMs: this.#sendTimeoutMs, timeoutCode: "AGY_SEND_UNKNOWN" },
        )
      } catch (err) {
        if (err?.confirmedNotStarted === true || EXPLICIT_REJECT_CODES.has(err?.code)) {
          return {
            outcome: "rejected",
            confirmedNotStarted: true,
            ...(err?.code ? { code: err.code } : {}),
            error: err.message,
          }
        }
        return {
          outcome: "unknown",
          sessionKey,
          session: sessionRef,
          error: `AGY 会话已绑定但首轮正文投递状态未知：${err.message}`,
        }
      }
      this.#logger?.info?.("agy-session-created", { hostSessionId, model: normalizedModel.model })
      return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel }
    }

    if (mode === "followup" || mode === "resume") {
      const hostSessionId = req?.sessionRef?.hostSessionId
      if (typeof hostSessionId !== "string" || !hostSessionId.trim()) {
        return { outcome: "rejected", confirmedNotStarted: true, error: `AGY ${mode} 模式缺少目标 hostSessionId` }
      }
      const sessionKey = makeSessionKey(this.platform, hostSessionId)
      const sessionRef = {
        sessionKey,
        runner: this.id,
        platform: this.platform,
        hostSessionId,
      }
      await req.onBound?.(sessionRef)
      try {
        await this.#client.request(
          "agy/send_turn",
          { sessionId: hostSessionId, prompt: req.prompt },
          { timeoutMs: this.#sendTimeoutMs, timeoutCode: "AGY_SEND_UNKNOWN" },
        )
      } catch (err) {
        if (err?.confirmedNotStarted === true || EXPLICIT_REJECT_CODES.has(err?.code)) {
          return {
            outcome: "rejected",
            confirmedNotStarted: true,
            ...(err?.code ? { code: err.code } : {}),
            error: err.message,
          }
        }
        return {
          outcome: "unknown",
          sessionKey,
          session: sessionRef,
          error: `AGY 续派送达结果未知：${err.message}`,
        }
      }
      return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel }
    }

    return { outcome: "rejected", confirmedNotStarted: true, error: `AGY 平台不支持启动模式：${mode}` }
  }

  async inspect(sessionRef, { includeLastReply = true } = {}) {
    const hostSessionId = sessionRef?.hostSessionId ?? null
    if (!hostSessionId) return { state: "unknown" }
    try {
      const res = await this.#client.request(
        "agy/session_status",
        { sessionId: hostSessionId, includeLastReply: Boolean(includeLastReply) },
        { timeoutMs: this.#statusTimeoutMs, timeoutCode: "AGY_STATUS_TIMEOUT" },
      )
      if (!res || res.exists === false) return { state: "missing" }
      const rawRunState = typeof res.runState === "string" ? res.runState.trim() : ""
      let state = "unknown"
      if (res.failed === true || res.status === "error") {
        if (res.running === true) return { state: "unknown" }
        state = "error"
      } else if (rawRunState) {
        if (rawRunState === "RUN_STATE_RUNNING" || rawRunState === "RUN_STATE_CANCELLING") {
          if (res.running === false) return { state: "unknown" }
          state = "running"
        } else if (rawRunState === "RUN_STATE_IDLE") {
          if (res.running === true) return { state: "unknown" }
          state = "stopped"
        } else {
          return { state: "unknown", runState: rawRunState }
        }
      } else if (res.running === true) {
        state = "running"
      } else {
        return { state: "unknown" }
      }
      return {
        state,
        ...(rawRunState ? { runState: rawRunState } : {}),
        ...(res.error !== undefined ? { error: res.error } : {}),
        ...(typeof res.stepCount === "number" && Number.isFinite(res.stepCount) ? { stepCount: res.stepCount } : {}),
        ...(typeof res.assistantCount === "number" && Number.isFinite(res.assistantCount)
          ? { assistantCount: res.assistantCount }
          : {}),
        ...(res.lastActivity !== undefined ? { lastActivity: res.lastActivity } : {}),
        ...(includeLastReply && (res.lastReplyFull !== undefined || res.lastReplyPreview !== undefined)
          ? { lastReply: res.lastReplyFull ?? res.lastReplyPreview }
          : {}),
        ...(res.lastReplyPreview !== undefined ? { lastReplyPreview: res.lastReplyPreview } : {}),
        ...(res.lastReplyTruncated !== undefined ? { lastReplyTruncated: Boolean(res.lastReplyTruncated) } : {}),
      }
    } catch {
      return { state: "unknown" }
    }
  }

  async cancel() {
    return { state: "unsupported", hostStopRequired: true }
  }
}
