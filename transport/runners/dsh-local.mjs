import crypto from "node:crypto"

import { StoreError } from "../../core/fs-atomic.mjs"
import {
  deriveModelFamily,
  makeSessionKey,
  normalizeModelEntry,
  validateStationsConfig,
} from "../runner.mjs"

export const SUBAGENT_PROVIDER = "spawn"

function memberMessage(text) {
  return [{ type: "text", text }]
}

/**
 * 统一判定 DSH 会话（在场记录或持久化 header）的停写/运行证据：
 * 先排除任何明确运行信号与互斥矛盾状态，再认可有效终态，防止局部停写字段被伪造或误判。
 */
function classifyDshSessionRecord(record, { defaultLiveRunning = false } = {}) {
  if (!record || typeof record !== "object") return "unknown"
  const explicitActive = record.active === true
  const explicitInactive = record.active === false
  const explicitStopped = record.stopped === true
  const explicitNotStopped = record.stopped === false
  const status = typeof record.status === "string" ? record.status.trim().toLowerCase() : ""
  const statusStopped = status === "stopped" || status === "completed" || status === "cancelled" || status === "failed"
  const statusRunning = status === "running" || status === "active"
  const hasValidEndedAt =
    (typeof record.endedAt === "number" && Number.isFinite(record.endedAt) && record.endedAt > 0) ||
    (typeof record.endedAt === "string" && record.endedAt.trim().length > 0 && Number.isFinite(Date.parse(record.endedAt.trim())))

  const hasRunningSignal = explicitActive || explicitNotStopped || statusRunning
  const hasStoppedSignal = explicitInactive || explicitStopped || statusStopped || hasValidEndedAt

  if (hasRunningSignal && hasStoppedSignal) return "unknown"
  if (status && !statusRunning && !statusStopped) return "unknown"
  if (hasStoppedSignal) return "stopped"
  if (hasRunningSignal) return "running"
  if (defaultLiveRunning) return "running"
  return "unknown"
}

/**
 * 清理后的 v4 DSH 同进程子代理 Runner：
 * - 不使用任何 v3 `# 派单（key: ...）` 正则解析正文；
 * - 严格前置校验与精确模型配置，失败 zero-side-effect 返回 rejected(confirmedNotStarted=true)；
 * - startActivation / startContinuable 后强制 flush 持久化确认，未确认时返回 unknown 保留映射。
 */
export class DshLocalRunner {
  id = "dsh-local"
  platform = "dsh"
  #getHostContext
  #subagentProviderName
  #idGenerator
  #launchingChildIds = new Set()
  #cancelledDuringLaunch = new Set()

  constructor({
    getHostContext,
    subagentProviderName = SUBAGENT_PROVIDER,
    idGenerator = () => `sub-${crypto.randomUUID().slice(0, 12)}`,
  } = {}) {
    if (typeof getHostContext !== "function") {
      throw new StoreError("INVALID_RUNNER", "DshLocalRunner 需要有效的 getHostContext() 函数")
    }
    this.#getHostContext = getHostContext
    this.#subagentProviderName = subagentProviderName
    this.#idGenerator = idGenerator
  }

  async #probeSessionState(hostCtx, childId) {
    const { sessions, sessionPersistence, parentSessionId, signal } = hostCtx
    if (typeof parentSessionId !== "string" || !parentSessionId.trim()) {
      return { status: "unknown", message: "父会话 ID 不可用" }
    }
    if (typeof sessions?.get !== "function") {
      return { status: "unknown", message: "sessions.get 不可用" }
    }
    try {
      const live = sessions.get(childId)
      if (live != null) {
        if (
          typeof live?.header?.parentSession !== "string" ||
          !live.header.parentSession ||
          (live.header.id !== undefined && live.header.id !== childId)
        ) {
          return { status: "unknown", message: "在场会话 ID 或父级无法判定" }
        }
        return { status: live.header.parentSession === parentSessionId ? "live" : "foreign", session: live }
      }
    } catch (error) {
      return { status: "unknown", message: String(error?.message ?? error) }
    }

    if (typeof sessionPersistence?.stat !== "function") {
      return { status: "unknown", message: "sessionPersistence.stat 不可用" }
    }
    try {
      const found = await sessionPersistence.stat(childId, { signal })
      // 异步持久化探查完成后必须同步复核在场缓存，消除异步窗口内的 TOCTOU 状态错位
      try {
        const liveRecheck = sessions.get(childId)
        if (liveRecheck != null) {
          if (
            typeof liveRecheck?.header?.parentSession !== "string" ||
            !liveRecheck.header.parentSession ||
            (liveRecheck.header.id !== undefined && liveRecheck.header.id !== childId)
          ) {
            return { status: "unknown", message: "复核在场会话 ID 或父级无法判定" }
          }
          return {
            status: liveRecheck.header.parentSession === parentSessionId ? "live" : "foreign",
            session: liveRecheck,
          }
        }
      } catch (recheckErr) {
        return { status: "unknown", message: String(recheckErr?.message ?? recheckErr) }
      }
      if (found === undefined || found === null) return { status: "none" }
      if (
        !found?.header ||
        found.header.id !== childId ||
        typeof found.header.parentSession !== "string" ||
        !found.header.parentSession
      ) {
        return { status: "unknown", message: "持久化元数据或父级无法判定" }
      }
      return { status: found.header.parentSession === parentSessionId ? "ours" : "foreign", header: found.header }
    } catch (error) {
      return { status: "unknown", message: String(error?.message ?? error) }
    }
  }

  async readStations() {
    const hostCtx = await Promise.resolve(this.#getHostContext())
    if (!hostCtx) {
      throw new StoreError("DSH_OFFLINE", "DSH 本地宿主上下文不可用")
    }
    const rawConfig = typeof hostCtx.readProfileStations === "function"
      ? await hostCtx.readProfileStations()
      : null
    const rawModels = typeof hostCtx.listHostModels === "function"
      ? await hostCtx.listHostModels().catch(() => [])
      : []
    const models = Array.isArray(rawModels)
      ? rawModels
          .filter((m) => m && typeof m.provider === "string" && typeof m.model === "string")
          .map((m) => ({
            provider: m.provider.trim(),
            model: m.model.trim(),
            family: m.family ? String(m.family).trim().toLowerCase() : deriveModelFamily(m.model),
            runner: this.id,
          }))
      : []

    if (!rawConfig || rawConfig.stations === undefined || rawConfig.stations === null) {
      return {
        runner: this.id,
        platform: this.platform,
        connected: true,
        profile: rawConfig?.profile ?? "default",
        stations: {},
        models,
        warning: "DSH 当前 Profile 尚未配置 stations",
      }
    }
    const stations = validateStationsConfig(rawConfig.stations, {
      runnerId: this.id,
      forbidProviderAgy: true,
      errorCode: "DSH_CONFIG_CORRUPT",
    })

    return {
      runner: this.id,
      platform: this.platform,
      connected: true,
      profile: rawConfig.profile ?? "default",
      stations,
      models,
    }
  }

  async launch(req) {
    const mode = req?.mode ?? "new"
    let hostCtx
    try {
      hostCtx = await Promise.resolve(this.#getHostContext())
    } catch (err) {
      return {
        outcome: "rejected",
        confirmedNotStarted: true,
        error: `获取 DSH 宿主上下文失败：${err?.message ?? String(err)}`,
      }
    }
    if (!hostCtx) {
      return { outcome: "rejected", confirmedNotStarted: true, error: "DSH 宿主上下文不可用" }
    }

    const { sessions, subagents, llm, parentAgent, parentSessionId, signal } = hostCtx
    const effectiveParent = parentAgent ?? (parentSessionId ? { id: parentSessionId } : null)
    const effectiveParentId = effectiveParent?.id ?? parentSessionId

    if (!effectiveParentId || typeof req?.prompt !== "string" || !req.prompt.trim()) {
      return { outcome: "rejected", confirmedNotStarted: true, error: "缺少有效父会话或派单正文" }
    }

    let normalizedModel = null
    if (req?.model) {
      try {
        normalizedModel = normalizeModelEntry(req.model, { runnerId: this.id, forbidProviderAgy: true })
      } catch (err) {
        return { outcome: "rejected", confirmedNotStarted: true, error: err.message }
      }
    }

    if (mode === "new") {
      if (!normalizedModel) {
        return { outcome: "rejected", confirmedNotStarted: true, error: "新建 DSH 子代理缺少有效模型配置" }
      }
      if (typeof llm?.resolveCallConfig !== "function") {
        return { outcome: "rejected", confirmedNotStarted: true, error: "llm.resolveCallConfig 不可用" }
      }
      let resolved
      try {
        resolved = await llm.resolveCallConfig({
          provider: normalizedModel.provider,
          model: normalizedModel.model,
          ...(normalizedModel.effort ? { reasoningEffort: normalizedModel.effort } : {}),
        })
      } catch (err) {
        return { outcome: "rejected", confirmedNotStarted: true, error: `模型解析失败：${err.message}` }
      }
      if (
        !resolved ||
        resolved.provider !== normalizedModel.provider ||
        resolved.model !== normalizedModel.model ||
        (normalizedModel.effort !== undefined && resolved.reasoningEffort !== normalizedModel.effort)
      ) {
        return {
          outcome: "rejected",
          confirmedNotStarted: true,
          error: "宿主未确认精确模型或 effort，拒绝回退到其他模型",
        }
      }

      if (
        (typeof subagents?.startActivation !== "function" && typeof subagents?.startContinuable !== "function") ||
        typeof subagents?.resolveMaxDepth !== "function"
      ) {
        return { outcome: "rejected", confirmedNotStarted: true, error: "subagents 启动能力不可用" }
      }
      let provider
      let maxDepth
      try {
        provider = subagents.getProvider?.(this.#subagentProviderName)
        if (!provider || typeof provider.prepareContinuable !== "function") {
          return { outcome: "rejected", confirmedNotStarted: true, error: "spawn 子代理 provider 不可用或不支持续聊" }
        }
        maxDepth = subagents.resolveMaxDepth()
      } catch (err) {
        return { outcome: "rejected", confirmedNotStarted: true, error: `子代理提供者预检失败：${err.message}` }
      }

      const childId = req.requestedSessionId ?? this.#idGenerator(req)
      const probe = await this.#probeSessionState({ ...hostCtx, parentSessionId: effectiveParentId }, childId)
      if (probe.status === "foreign") {
        return { outcome: "rejected", confirmedNotStarted: true, error: `子会话 ${childId} 归属其他父会话（接管冲突）` }
      }
      if (probe.status !== "none") {
        return { outcome: "rejected", confirmedNotStarted: true, error: `子会话 ${childId} 状态非空闲 (${probe.status})` }
      }

      const sessionKey = makeSessionKey(this.platform, childId)
      const sessionRef = {
        sessionKey,
        runner: this.id,
        platform: this.platform,
        hostSessionId: childId,
      }
      this.#launchingChildIds.add(childId)
      this.#cancelledDuringLaunch.delete(childId)
      let startRes
      try {
        // 先完成身份绑定校验，再启动宿主子代理，避免启动前竞态或绑定失败误启动
        await req.onBound?.(sessionRef)

        const agentOptions = {
          provider: resolved.provider,
          model: resolved.model,
          ...(resolved.reasoningEffort ? { reasoningEffort: resolved.reasoningEffort } : {}),
        }
        const activation = typeof subagents.startActivation === "function"
        const createFn = activation ? subagents.startActivation : subagents.startContinuable
        const request = { parent: effectiveParent, prompt: memberMessage(req.prompt), agentOptions, maxDepth }

        try {
          startRes = await createFn.call(subagents, {
            provider: this.#subagentProviderName,
            label: req.title || req.attemptId,
            childId,
            request,
            ...(activation
              ? {
                  parent: request.parent,
                  prompt: request.prompt,
                  agentOptions: request.agentOptions,
                  maxDepth: request.maxDepth,
                  delivery: "parent",
                }
              : {}),
            signal: signal ?? new AbortController().signal,
          })
        } catch (err) {
          if (err?.confirmedNotStarted === true) {
            return { outcome: "rejected", confirmedNotStarted: true, error: `子代理确认未启动：${err.message}` }
          }
          // 已发生启动调用后的异常绝不凭单次非原子缺席假定未创建，统一返回带键 unknown 交由解锁核验
          return {
            outcome: "unknown",
            sessionKey,
            session: sessionRef,
            error: `子代理启动调用异常，状态未明：${err.message}`,
          }
        }

        // 第一时间提取并托管 completionPromise，防止后续校验或补取消抛出导致 unhandledRejection
        const completionPromise =
          (startRes?.result && typeof startRes.result.then === "function" ? startRes.result : null) ??
          (startRes?.done && typeof startRes.done.then === "function" ? startRes.done : null)
        if (completionPromise) {
          completionPromise.catch(() => {})
        }

        // 先核对返回子会话身份一致，严禁拿错配 ID（如宿主错误返回的受管 ID）去补调 cancel
        if (startRes?.childId !== undefined && startRes.childId !== childId) {
          const mismatchId = startRes.childId
          const mismatchKey = makeSessionKey(this.platform, mismatchId)
          return {
            outcome: "unknown",
            sessionKey: mismatchKey,
            session: { sessionKey: mismatchKey, runner: this.id, platform: this.platform, hostSessionId: mismatchId },
            error: `宿主返回不同子会话 ID (${mismatchId} != ${childId})`,
          }
        }

        if (this.#cancelledDuringLaunch.has(childId)) {
          const cancelFn = subagents?.cancel ?? subagents?.stop
          if (typeof cancelFn === "function") {
            try {
              const cancelRet = cancelFn.call(subagents, childId)
              if (cancelRet && typeof cancelRet.then === "function") {
                void cancelRet.catch(() => {})
              }
            } catch {
              // 同步/异步补取消失败均尽力收口，不得破坏已有 promise 托管或掩盖主流程
            }
          }
        }

        try {
          const childSession = sessions?.get?.(childId)
          if (!childSession || typeof sessions?.flush !== "function") {
            return { outcome: "unknown", sessionKey, session: sessionRef, error: "子会话已创建但未取得持久化确认接口" }
          }
          const flushed = await sessions.flush(childSession)
          if (flushed !== true) {
            return { outcome: "unknown", sessionKey, session: sessionRef, error: "子会话初始消息 flush 未确认" }
          }
        } catch (err) {
          return { outcome: "unknown", sessionKey, session: sessionRef, error: `子会话持久化确认失败：${err.message}` }
        }

        if (completionPromise && typeof req.onSettled === "function") {
          void completionPromise.then(
            async (out) => {
              const obs = await this.inspect(sessionRef)
              const lastText = typeof out?.lastText === "string" ? out.lastText : (typeof out === "string" ? out : "")
              if (obs.state === "running") {
                await req.onSettled({ confirmedStopped: false, stillRunning: true, lastText })
                return
              }
              if (obs.state === "stopped") {
                await req.onSettled({ confirmedStopped: true, lastText })
                return
              }
              await req.onSettled({
                confirmedStopped: false,
                transportLost: true,
                error: `子会话退出状态未确认停写 (${obs.state})`,
                lastText,
              })
            },
            async (err) => {
              const obs = await this.inspect(sessionRef)
              const errMsg = err?.message ?? String(err)
              if (obs.state === "running") {
                await req.onSettled({ confirmedStopped: false, stillRunning: true, error: errMsg, lastText: "" })
                return
              }
              await req.onSettled({
                confirmedStopped: obs.state === "stopped",
                ...(obs.state !== "stopped" ? { transportLost: true } : {}),
                error: errMsg,
                lastText: "",
              })
            },
          )
          return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel }
        }

        return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel, needsPolling: true }
      } finally {
        this.#launchingChildIds.delete(childId)
        this.#cancelledDuringLaunch.delete(childId)
      }
    }

    if (mode === "followup" || mode === "resume") {
      const childId = req?.sessionRef?.hostSessionId
      if (typeof childId !== "string" || !childId.trim()) {
        return { outcome: "rejected", confirmedNotStarted: true, error: `${mode} 模式缺少 hostSessionId` }
      }
      const probe = await this.#probeSessionState({ ...hostCtx, parentSessionId: effectiveParentId }, childId)
      if (probe.status !== "live" && probe.status !== "ours") {
        return {
          outcome: "rejected",
          confirmedNotStarted: true,
          error: `子会话 ${childId} 归属状态不可安全续派 (${probe.status})`,
        }
      }
      if (typeof subagents?.sendMessage !== "function") {
        return { outcome: "rejected", confirmedNotStarted: true, error: "subagents.sendMessage 不可用" }
      }

      const sessionKey = makeSessionKey(this.platform, childId)
      const sessionRef = {
        sessionKey,
        runner: this.id,
        platform: this.platform,
        hostSessionId: childId,
      }
      await req.onBound?.(sessionRef)
      let sendRes
      let fuCompletion = null
      try {
        sendRes = await subagents.sendMessage(
          effectiveParent,
          childId,
          memberMessage(req.prompt),
          { signal: signal ?? new AbortController().signal },
        )
        fuCompletion =
          (sendRes?.result && typeof sendRes.result.then === "function" ? sendRes.result : null) ??
          (sendRes?.done && typeof sendRes.done.then === "function" ? sendRes.done : null)
        if (fuCompletion) {
          fuCompletion.catch(() => {})
        }
        const messageId = typeof sendRes === "string" ? sendRes : sendRes?.messageId
        if (typeof messageId !== "string" || !messageId.trim()) {
          return { outcome: "unknown", sessionKey, session: sessionRef, error: "续派未返回可确认的消息 ID" }
        }
      } catch (err) {
        return { outcome: "unknown", sessionKey, session: sessionRef, error: `续派投递未确认：${err.message}` }
      }
      if (fuCompletion && typeof req.onSettled === "function") {
        void fuCompletion.then(
          async (out) => {
            const obs = await this.inspect(sessionRef)
            const lastText = typeof out?.lastText === "string" ? out.lastText : (typeof out === "string" ? out : "")
            if (obs.state === "running") {
              await req.onSettled({ confirmedStopped: false, stillRunning: true, lastText })
              return
            }
            if (obs.state === "stopped") {
              await req.onSettled({ confirmedStopped: true, lastText })
              return
            }
            await req.onSettled({
              confirmedStopped: false,
              transportLost: true,
              error: `续派退出状态未确认停写 (${obs.state})`,
              lastText,
            })
          },
          async (err) => {
            const obs = await this.inspect(sessionRef)
            const errMsg = err?.message ?? String(err)
            if (obs.state === "running") {
              await req.onSettled({ confirmedStopped: false, stillRunning: true, error: errMsg, lastText: "" })
              return
            }
            await req.onSettled({
              confirmedStopped: obs.state === "stopped",
              ...(obs.state !== "stopped" ? { transportLost: true } : {}),
              error: errMsg,
              lastText: "",
            })
          },
        )
        return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel }
      }
      return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel, needsPolling: true }
    }

    return { outcome: "rejected", confirmedNotStarted: true, error: `未知启动模式：${mode}` }
  }

  async inspect(sessionRef) {
    const childId = sessionRef?.hostSessionId ?? null
    if (!childId) return { state: "unknown" }
    try {
      const hostCtx = await Promise.resolve(this.#getHostContext())
      if (!hostCtx) return { state: "unknown" }
      const probe = await this.#probeSessionState(hostCtx, childId)
      if (probe.status === "live") {
        return { state: classifyDshSessionRecord(probe.session, { defaultLiveRunning: true }) }
      }
      if (probe.status === "ours") {
        return { state: classifyDshSessionRecord(probe.header, { defaultLiveRunning: false }) }
      }
      if (probe.status === "none") {
        return this.#launchingChildIds.has(childId) ? { state: "unknown" } : { state: "missing" }
      }
      return { state: "unknown" }
    } catch {
      return { state: "unknown" }
    }
  }

  async cancel(sessionRef) {
    const childId = sessionRef?.hostSessionId ?? null
    if (!childId) return { state: "unknown", hostStopRequired: true }
    try {
      const hostCtx = await Promise.resolve(this.#getHostContext())
      if (!hostCtx) return { state: "unknown", hostStopRequired: true }
      const probe = await this.#probeSessionState(hostCtx, childId)
      if (probe.status === "none") {
        if (this.#launchingChildIds.has(childId)) {
          this.#cancelledDuringLaunch.add(childId)
          return { state: "unknown", hostStopRequired: true }
        }
        return { state: "stopped", hostStopRequired: false, reason: "session_not_found" }
      }
      if (probe.status !== "live" && probe.status !== "ours") {
        return { state: "unknown", hostStopRequired: true }
      }
      const cancelFn = hostCtx?.subagents?.cancel ?? hostCtx?.subagents?.stop
      if (typeof cancelFn === "function") {
        const res = await cancelFn.call(hostCtx.subagents, childId)
        if (res === true || res?.stopped === true || res?.state === "stopped") {
          return { state: "stopped", hostStopRequired: false }
        }
        if (res?.state === "requested") {
          return { state: "requested", hostStopRequired: Boolean(res.hostStopRequired) }
        }
        if (res?.state === "unsupported") {
          return { state: "unsupported", hostStopRequired: true }
        }
        return { state: "unknown", hostStopRequired: true }
      }
    } catch {
      return { state: "unknown", hostStopRequired: true }
    }
    return { state: "unsupported", hostStopRequired: true }
  }
}
