import { execFile } from "node:child_process"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

import { StoreError } from "../../core/fs-atomic.mjs"
import {
  deriveModelFamily,
  makeSessionKey,
  normalizeModelEntry,
  validateStationsConfig,
} from "../runner.mjs"
import { AcpClient } from "./acp-client.mjs"

const execFileAsync = promisify(execFile)
const DEFAULT_CONTROL_TIMEOUT_MS = 5_000
const DEFAULT_SETUP_TIMEOUT_MS = 20_000

function connectUnixSocket(socketPath, timeoutMs = 800) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath)
    const timer = setTimeout(() => {
      try { sock.destroy() } catch {}
      reject(new Error(`连接超时：${socketPath}`))
    }, timeoutMs)
    timer.unref?.()
    sock.once("connect", () => {
      clearTimeout(timer)
      resolve(sock)
    })
    sock.once("error", (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

export async function defaultCheckTwBinary({ projectRoot, expectedVersion, execFileFn = execFileAsync } = {}) {
  try {
    const { stdout } = await execFileFn("tw", ["--version"], { cwd: projectRoot, timeout: 5000 })
    const actual = String(stdout ?? "").trim()
    if (!actual || (expectedVersion && actual !== expectedVersion)) {
      throw new Error(`成员终端 PATH 中的 tw 版本 (${actual || "unknown"}) 与预期 (${expectedVersion}) 不一致`)
    }
    return actual
  } catch (err) {
    if (err?.code === "ENOENT") {
      throw new Error("成员执行环境 PATH 中找不到 `tw` 可执行命令")
    }
    if (err?.code === "EACCES") {
      throw new Error("成员执行环境中的 `tw` 缺少可执行权限（EACCES）")
    }
    throw err instanceof Error ? err : new Error(String(err))
  }
}

/**
 * DshAcpRunner：通过 DSH Socket 插件经标准 ACP 驱动本机 DSH 成员与配置读取。
 * 连接配置仅屏蔽 Lead 管理工具 ["tw-board", "tw-unit", "tw-dispatch"]，天然放行原生 tw-submit。
 */
export class DshAcpRunner {
  id = "dsh-acp"
  platform = "dsh"
  #client = null
  #retiredClients = new Set()
  #connecting = null
  #closing = false
  #connectedSocketPath = null
  #clientInit = new WeakMap()
  #connectStream
  #socketCandidates
  #resolveSocketCandidates
  #checkTwBinary
  #expectedVersion
  #requireTwCli
  #logger
  #controlTimeoutMs
  #setupTimeoutMs

  constructor({
    connectStream,
    socketCandidates,
    resolveSocketCandidates,
    checkTwBinary,
    expectedVersion,
    requireTwCli = false,
    logger,
    controlTimeoutMs = DEFAULT_CONTROL_TIMEOUT_MS,
    setupTimeoutMs = DEFAULT_SETUP_TIMEOUT_MS,
  } = {}) {
    this.#connectStream = connectStream
    this.#socketCandidates = socketCandidates
    this.#resolveSocketCandidates = resolveSocketCandidates
    this.#checkTwBinary = checkTwBinary ?? defaultCheckTwBinary
    this.#expectedVersion = expectedVersion
    this.#requireTwCli = Boolean(requireTwCli)
    this.#logger = logger
    this.#controlTimeoutMs = controlTimeoutMs
    this.#setupTimeoutMs = setupTimeoutMs
  }

  get socketPath() {
    return this.#connectedSocketPath
  }

  #resolveCandidates() {
    if (typeof this.#resolveSocketCandidates === "function") return this.#resolveSocketCandidates()
    if (typeof this.#socketCandidates === "function") return this.#socketCandidates()
    if (Array.isArray(this.#socketCandidates)) return this.#socketCandidates
    const out = []
    if (process.env.TWR_ACP_SOCKET?.trim()) out.push(process.env.TWR_ACP_SOCKET.trim())
    const dshHome = process.env.DSH_HOME?.trim() || path.join(os.homedir(), ".dsh")
    out.push(path.join(dshHome, "acp-desktop.sock"))
    out.push(path.join(dshHome, "acp-web.sock"))
    return [...new Set(out)]
  }

  async #ensureClient() {
    if (this.#closing) {
      throw new StoreError("DSH_OFFLINE", "DshAcpRunner 正在关闭，禁止建立新连接")
    }
    if (this.#client && !this.#client.closed) return this.#client
    if (this.#connecting) return this.#connecting

    this.#connecting = (async () => {
      let stream = null
      let chosenPath = "memory-stream"
      if (typeof this.#connectStream === "function") {
        stream = await this.#connectStream()
      } else {
        const candidates = this.#resolveCandidates()
        const errors = []
        for (const candidate of candidates) {
          try {
            stream = await connectUnixSocket(candidate)
            chosenPath = candidate
            break
          } catch (err) {
            errors.push(`${candidate}: ${err?.code ?? err?.message}`)
          }
        }
        if (!stream) {
          throw new StoreError(
            "DSH_OFFLINE",
            `无法连接 DSH Socket 插件（已尝试：${errors.join("; ")}）。请先启动已安装 dsh-plugin-acp-socket 的 DSH，或设置 TWR_ACP_SOCKET。`,
          )
        }
      }

      if (this.#closing) {
        try { stream.destroy?.() } catch {}
        throw new StoreError("DSH_OFFLINE", "DshAcpRunner 在连接建立期间已关闭")
      }

      const client = new AcpClient(stream)
      client.onClose(() => {
        if (client.hasPendingSettlements) {
          this.#retiredClients.add(client)
        }
        if (this.#client === client) {
          this.#client = null
          this.#connectedSocketPath = null
        }
      })

      if (this.#closing) {
        const closeErr = new StoreError("DSH_OFFLINE", "DshAcpRunner 在初始化前已关闭")
        client.close(closeErr)
        throw closeErr
      }

      try {
        await client.request(
          "dsh/configure_connection",
          {
            agentPreset: "standard",
            denyTools: ["tw-board", "tw-unit", "tw-dispatch"],
          },
          { timeoutMs: this.#controlTimeoutMs },
        )
      } catch (err) {
        client.close(err)
        throw err
      }

      if (this.#closing) {
        const closeErr = new StoreError("DSH_OFFLINE", "DshAcpRunner 在握手期间已关闭")
        client.close(closeErr)
        throw closeErr
      }

      this.#client = client
      this.#connectedSocketPath = chosenPath
      return client
    })()

    try {
      return await this.#connecting
    } finally {
      this.#connecting = null
    }
  }

  async #ensureInitializedClient(signal) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const client = await this.#ensureClient()
      if (client.closed) continue
      let state = this.#clientInit.get(client)
      if (!state) {
        state = { initialized: false, promise: null }
        this.#clientInit.set(client, state)
      }
      if (state.initialized) return client
      if (!state.promise) {
        state.promise = client
          .request("initialize", { protocolVersion: 1, clientCapabilities: {} }, { timeoutMs: this.#setupTimeoutMs, signal })
          .then(() => {
            state.initialized = true
          })
          .finally(() => {
            state.promise = null
          })
      }
      try {
        await state.promise
      } catch (err) {
        if (err?.code === "REQUEST_TIMEOUT" || err?.code === "ABORTED") throw err
        if (client.closed) continue
        throw err
      }
      if (!client.closed) return client
    }
    throw new StoreError("DSH_OFFLINE", "DSH ACP 连接在初始化期间反复关闭")
  }

  async #probeAvailableModels(client, signal) {
    try {
      const listRes = await client.request("dsh/list_models", {}, { timeoutMs: this.#controlTimeoutMs, signal })
      if (Array.isArray(listRes?.models)) {
        const models = listRes.models
          .filter((m) => m && typeof m.provider === "string" && typeof m.model === "string")
          .map((m) => ({
            provider: m.provider.trim(),
            model: m.model.trim(),
            family: m.family ? String(m.family).trim().toLowerCase() : deriveModelFamily(m.model),
            runner: this.id,
          }))
        return { models, disconnected: false }
      }
      return { models: [], disconnected: false }
    } catch (err) {
      if (typeof err?.code === "number") {
        // 远端明确返回方法未实现等 JSON-RPC 业务码时仅静默降级为空目录
        return { models: [], disconnected: false }
      }
      return { models: [], disconnected: true, error: err?.message ?? String(err) }
    }
  }

  async readStations({ signal } = {}) {
    this.#closing = false
    let client
    let res
    try {
      client = await this.#ensureClient()
      res = await client.request(
        "dsh/get_plugin_config",
        { id: "team-work-dsh" },
        { timeoutMs: this.#controlTimeoutMs, signal },
      )
    } catch (err) {
      if (err instanceof StoreError) throw err
      if (err?.code === "ABORTED") throw err
      throw new StoreError("DSH_OFFLINE", `DSH 连接或读取配置失败：${err?.message ?? String(err)}`)
    }

    if (!res?.found || !res.value || res.value.stations === undefined || res.value.stations === null) {
      const probe = await this.#probeAvailableModels(client, signal)
      if (probe.disconnected) {
        throw new StoreError("DSH_OFFLINE", `DSH 读取可用模型列表时连接断开：${probe.error}`)
      }
      const warning = !res?.found
        ? "DSH 当前 Profile 未安装或未启用 team-work-dsh 插件"
        : "DSH 中 team-work-dsh 插件尚未配置 stations"
      return {
        runner: this.id,
        platform: this.platform,
        connected: true,
        profile: res?.profile ?? "unresolved",
        stations: {},
        models: probe.models,
        warning,
      }
    }

    const stations = validateStationsConfig(res.value.stations, {
      runnerId: this.id,
      forbidProviderAgy: true,
      errorCode: "DSH_CONFIG_CORRUPT",
    })
    const probe = await this.#probeAvailableModels(client, signal)
    if (probe.disconnected) {
      throw new StoreError("DSH_OFFLINE", `DSH 读取可用模型列表时连接断开：${probe.error}`)
    }

    return {
      runner: this.id,
      platform: this.platform,
      connected: true,
      profile: res.profile ?? "unresolved",
      stations,
      models: probe.models,
    }
  }

  async launch(req) {
    this.#closing = false
    const mode = req?.mode ?? "new"
    const signal = req?.signal

    let normalizedModel = null
    if (req?.model) {
      try {
        normalizedModel = normalizeModelEntry(req.model, { runnerId: this.id, forbidProviderAgy: true })
      } catch (err) {
        return { outcome: "rejected", confirmedNotStarted: true, error: err.message }
      }
    }

    if (this.#requireTwCli) {
      try {
        await this.#checkTwBinary({ projectRoot: req.projectRoot, expectedVersion: this.#expectedVersion })
      } catch (err) {
        return { outcome: "rejected", confirmedNotStarted: true, error: err.message }
      }
    }

    let client
    try {
      client = await this.#ensureInitializedClient(signal)
    } catch (err) {
      // 初始化发生在任何 session/new 与 session/resume 调用之前，超时或连接失败均确认未启动成员会话（P1-01）
      return { outcome: "rejected", confirmedNotStarted: true, error: err.message }
    }

    const closeEmptySessionSafe = async (sid) => {
      try {
        await client.request("session/close", { sessionId: sid }, { timeoutMs: this.#controlTimeoutMs })
        return { closed: true, error: null }
      } catch (closeErr) {
        return { closed: false, error: closeErr?.message ?? String(closeErr) }
      }
    }

    let hostSessionId = req?.sessionRef?.hostSessionId ?? null
    if (mode === "new") {
      if (!normalizedModel) {
        return { outcome: "rejected", confirmedNotStarted: true, error: "新建 DSH ACP 会话缺少有效模型规格" }
      }
      let created
      try {
        created = await client.request(
          "session/new",
          { cwd: req.projectRoot, mcpServers: [] },
          { timeoutMs: this.#setupTimeoutMs, signal },
        )
      } catch (err) {
        if (typeof err?.code === "number") {
          return { outcome: "rejected", confirmedNotStarted: true, error: err.message }
        }
        return { outcome: "unknown", error: `session/new 结果未知，保留保护：${err.message}` }
      }
      hostSessionId = created?.sessionId
      if (!hostSessionId) {
        return { outcome: "unknown", error: "session/new 未返回 sessionId" }
      }

      const sessionKey = makeSessionKey(this.platform, hostSessionId)
      const sessionRef = {
        sessionKey,
        runner: this.id,
        platform: this.platform,
        hostSessionId,
      }

      try {
        await client.request(
          "session/set_config_option",
          {
            sessionId: hostSessionId,
            configId: "model",
            value: JSON.stringify([normalizedModel.provider, normalizedModel.model]),
          },
          { timeoutMs: this.#setupTimeoutMs, signal },
        )
        if (normalizedModel.effort) {
          await client.request(
            "session/set_config_option",
            {
              sessionId: hostSessionId,
              configId: "reasoning_effort",
              value: normalizedModel.effort,
            },
            { timeoutMs: this.#setupTimeoutMs, signal },
          )
        }
        if (req.title) {
          await client.request(
            "dsh/session_rename",
            { sessionId: hostSessionId, title: req.title },
            { timeoutMs: this.#controlTimeoutMs, signal },
          )
        }
      } catch (err) {
        const closeRes = await closeEmptySessionSafe(hostSessionId)
        if (typeof err?.code === "number" && closeRes.closed) {
          return {
            outcome: "rejected",
            confirmedNotStarted: true,
            error: `模型切换或会话初始化失败（已清理空会话）：${err.message}`,
          }
        }
        const closeNote = closeRes.closed ? "已清理空会话" : `且清理空会话失败(${closeRes.error})`
        return {
          outcome: "unknown",
          sessionKey,
          session: sessionRef,
          error: `会话配置阶段异常（${closeNote}）：${err.message}`,
        }
      }

      try {
        await req.onBound?.(sessionRef)
      } catch (err) {
        const closeRes = await closeEmptySessionSafe(hostSessionId)
        if (!closeRes.closed && err && typeof err === "object") {
          err.sessionKey = sessionKey
          err.session = sessionRef
          err.cleanupFailed = true
          err.cleanupError = closeRes.error
        }
        throw err
      }

      client.startTurn(hostSessionId, req.prompt, {
        onProgress: req.onProgress,
        onSettled: req.onSettled,
      })
      return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel }
    }

    if (mode === "followup" || mode === "resume") {
      if (!hostSessionId) {
        return { outcome: "rejected", confirmedNotStarted: true, error: `${mode} 模式缺少 hostSessionId` }
      }
      const sessionKey = makeSessionKey(this.platform, hostSessionId)
      const sessionRef = {
        sessionKey,
        runner: this.id,
        platform: this.platform,
        hostSessionId,
      }

      if (mode === "resume") {
        try {
          await client.request(
            "session/resume",
            { sessionId: hostSessionId, cwd: req.projectRoot, mcpServers: [] },
            { timeoutMs: this.#setupTimeoutMs, signal },
          )
        } catch (err) {
          if (typeof err?.code === "number") {
            return { outcome: "rejected", confirmedNotStarted: true, error: err.message }
          }
          return { outcome: "unknown", sessionKey, session: sessionRef, error: err.message }
        }
      }

      try {
        if (req.title) {
          await client.request(
            "dsh/session_rename",
            { sessionId: hostSessionId, title: req.title },
            { timeoutMs: this.#controlTimeoutMs, signal },
          )
        }
      } catch (err) {
        if (mode === "resume") {
          const closeRes = await closeEmptySessionSafe(hostSessionId)
          if (typeof err?.code === "number" && closeRes.closed) {
            return { outcome: "rejected", confirmedNotStarted: true, error: err.message }
          }
        } else if (typeof err?.code === "number") {
          return { outcome: "rejected", confirmedNotStarted: true, error: err.message }
        }
        return { outcome: "unknown", sessionKey, session: sessionRef, error: err.message }
      }

      try {
        await req.onBound?.(sessionRef)
      } catch (err) {
        if (mode === "resume") {
          const closeRes = await closeEmptySessionSafe(hostSessionId)
          if (!closeRes.closed && err && typeof err === "object") {
            err.sessionKey = sessionKey
            err.session = sessionRef
            err.cleanupFailed = true
            err.cleanupError = closeRes.error
          }
        }
        throw err
      }

      client.startTurn(hostSessionId, req.prompt, {
        onProgress: req.onProgress,
        onSettled: req.onSettled,
      })
      return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel }
    }

    return { outcome: "rejected", confirmedNotStarted: true, error: `未知启动模式：${mode}` }
  }

  async inspect(sessionRef, { includeLastReply = true } = {}) {
    const hostSessionId = sessionRef?.hostSessionId ?? null
    if (!hostSessionId || this.#closing) return { state: "unknown" }
    try {
      const client = await this.#ensureClient()
      if (this.#closing) return { state: "unknown" }
      const res = await client.request("dsh/session_status", { sessionId: hostSessionId }, { timeoutMs: this.#controlTimeoutMs })
      if (!res || res.exists === false) return { state: "missing" }
      let state = "unknown"
      if (res.running === true || res.turnActive === true || res.status === "running") {
        state = "running"
      } else if (
        res.running === false ||
        res.turnActive === false ||
        res.status === "stopped" ||
        res.status === "idle" ||
        res.status === "completed"
      ) {
        state = "stopped"
      }
      return {
        state,
        ...(includeLastReply && res.lastReply !== undefined ? { lastReply: res.lastReply } : {}),
        progress: this.getCachedProgress(hostSessionId),
      }
    } catch {
      return { state: "unknown" }
    }
  }

  async cancel(sessionRef) {
    const hostSessionId = sessionRef?.hostSessionId ?? null
    if (!hostSessionId || !this.#client || this.#client.closed) {
      return { state: "unknown", hostStopRequired: true }
    }
    try {
      await this.#client.cancelTurn(hostSessionId)
      return { state: "requested", hostStopRequired: false }
    } catch {
      return { state: "unknown", hostStopRequired: true }
    }
  }

  getCachedProgress(hostSessionId) {
    if (!this.#client || this.#client.closed) return null
    return this.#client.getProgress(hostSessionId)
  }

  getLastReply(hostSessionId) {
    if (!this.#client || this.#client.closed) return null
    return this.#client.getLastReply(hostSessionId)
  }

  hasPendingDrain() {
    return Boolean(this.#client?.hasPendingSettlements || this.#retiredClients.size > 0)
  }

  async drain() {
    while (true) {
      const targets = [
        ...(this.#client ? [this.#client] : []),
        ...this.#retiredClients,
      ]
      let hadPending = false
      for (const c of targets) {
        if (c.hasPendingSettlements) hadPending = true
        await c.drainSettlements?.().catch(() => {})
        if (c !== this.#client && !c.hasPendingSettlements) {
          this.#retiredClients.delete(c)
        }
      }
      if (!hadPending && this.#retiredClients.size === 0 && !this.#client?.hasPendingSettlements) {
        break
      }
    }
  }

  close() {
    this.#closing = true
    const c = this.#client
    if (c) {
      this.#retiredClients.add(c)
      c.close()
      this.#client = null
    }
    this.#connectedSocketPath = null
  }
}
