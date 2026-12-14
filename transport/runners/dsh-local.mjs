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
function classifyDshSessionRecord(record, { defaultLiveRunning = false, distinguishAbsent = false } = {}) {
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
  return distinguishAbsent ? "absent" : "unknown"
}

function maxFiniteTurn(...vals) {
  let best = null
  for (const v of vals) {
    if (typeof v === "number" && Number.isFinite(v) && (best === null || v > best)) {
      best = v
    }
  }
  return best
}

function hasCurrentTurnProof(life, liveAgent) {
  if (!life) return true
  const agentLastTurn =
    typeof liveAgent?.phase?.lastTurn === "number" && Number.isFinite(liveAgent.phase.lastTurn)
      ? liveAgent.phase.lastTurn
      : null
  const agentTurnValid =
    agentLastTurn !== null &&
    life.minAllowedTurn !== null &&
    agentLastTurn >= life.minAllowedTurn &&
    !life.rejectedTurns?.has(agentLastTurn)
  if (agentTurnValid) {
    life.progressObserved = true
    life.lastTurn = maxFiniteTurn(life.lastTurn, agentLastTurn)
  }
  if (life.progressObserved || life.turnEndObserved || life.sawAgentRunning || life.observedTurn !== null) {
    return true
  }
  return agentTurnValid
}

function evaluateDshSettlement(hostCtx, childId, { isError = false, errorMsg = null, lastText = "", fromActivationCompletion = false } = {}) {
  const liveAgent = typeof hostCtx?.agents?.get === "function" ? hostCtx.agents.get(childId) : null
  if (
    liveAgent?.status === "running" ||
    liveAgent?.phase?.kind === "running" ||
    liveAgent?.inbox?.hasPending === true
  ) {
    return {
      confirmedStopped: false,
      stillRunning: true,
      ...(errorMsg ? { error: errorMsg } : {}),
      lastText: isError ? "" : lastText,
    }
  }
  const liveRec = hostCtx?.sessions?.get?.(childId) ?? null
  const explicitObs = liveRec
    ? classifyDshSessionRecord(liveRec, { defaultLiveRunning: false, distinguishAbsent: true })
    : "missing"
  if (explicitObs === "running") {
    return { confirmedStopped: false, stillRunning: true, ...(errorMsg ? { error: errorMsg } : {}), lastText: isError ? "" : lastText }
  }
  if (explicitObs === "unknown") {
    return {
      confirmedStopped: false,
      transportLost: true,
      error: errorMsg || "DSH 会话停写状态矛盾或无法判定",
      lastText: isError ? "" : lastText,
    }
  }
  if (isError && explicitObs !== "stopped") {
    return {
      confirmedStopped: false,
      transportLost: true,
      error: errorMsg || "DSH 会话异常结束且未确认停写",
      lastText: "",
    }
  }
  const agentConfirmedIdle =
    liveAgent &&
    (liveAgent.status === "idle" || liveAgent.phase?.kind === "idle") &&
    liveAgent.inbox?.hasPending !== true
  if (explicitObs === "missing" && !fromActivationCompletion && !agentConfirmedIdle) {
    return {
      confirmedStopped: false,
      transportLost: true,
      error: errorMsg || "DSH 会话记录缺失且无法确认停写",
      lastText: isError ? "" : lastText,
    }
  }
  if (explicitObs === "absent" && !fromActivationCompletion && !agentConfirmedIdle) {
    return {
      confirmedStopped: false,
      stillRunning: true,
      ...(errorMsg ? { error: errorMsg } : {}),
      lastText: isError ? "" : lastText,
    }
  }
  return {
    confirmedStopped: true,
    ...(errorMsg ? { error: errorMsg } : {}),
    lastText: isError ? "" : lastText,
  }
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
  #turnLifecycle = new Map() // childId -> { turnSeq, minAllowedTurn, expectedTurn, observedTurn, lastTurn, rejectedTurns, state, hostCtx, onSettled, settled, bufferedEndEvent }

  #resolveInterruptAuthority(hostCtx, effectiveParentId, childId) {
    if (!effectiveParentId) return null
    const fromRegistry = typeof hostCtx?.agents?.get === "function" ? hostCtx.agents.get(effectiveParentId) : null
    const fromResolver = typeof hostCtx?.resolveParentAgent === "function" ? hostCtx.resolveParentAgent(effectiveParentId) : null
    const fromDirect = hostCtx?.parentAgent?.id === effectiveParentId ? hostCtx.parentAgent : null
    const candidate = fromRegistry ?? fromResolver ?? fromDirect ?? null
    if (!candidate || typeof candidate !== "object") return null
    if (candidate.id === childId) return null
    if (typeof hostCtx?.agents?.get === "function" && hostCtx.agents.get(candidate.id) !== candidate) return null
    return { kind: "ancestor", agent: candidate }
  }

  #createTurnLifecycle(childId, { expectedTurn = null, hostCtx = null, onSettled = null, state = "launching" } = {}) {
    const prevLife = this.#turnLifecycle.get(childId) ?? null
    const liveAgent = typeof hostCtx?.agents?.get === "function" ? hostCtx.agents.get(childId) : null
    const liveAgentTurn =
      typeof liveAgent?.phase?.lastTurn === "number" && Number.isFinite(liveAgent.phase.lastTurn)
        ? liveAgent.phase.lastTurn
        : null
    const rejectedTurns = new Set(prevLife?.rejectedTurns ?? [])
    if (typeof prevLife?.lastTurn === "number" && Number.isFinite(prevLife.lastTurn)) rejectedTurns.add(prevLife.lastTurn)
    if (typeof prevLife?.observedTurn === "number" && Number.isFinite(prevLife.observedTurn)) rejectedTurns.add(prevLife.observedTurn)
    if (liveAgentTurn !== null && (expectedTurn === null || liveAgentTurn < expectedTurn)) {
      rejectedTurns.add(liveAgentTurn)
    }
    const prevConfirmedTurn = maxFiniteTurn(prevLife?.lastTurn, prevLife?.observedTurn, expectedTurn === null ? liveAgentTurn : null)
    const minAllowedTurn =
      expectedTurn !== null
        ? expectedTurn
        : prevConfirmedTurn !== null
          ? prevConfirmedTurn + 1
          : null
    const life = {
      turnSeq: (prevLife?.turnSeq ?? 0) + 1,
      minAllowedTurn,
      expectedTurn: minAllowedTurn,
      observedTurn: null,
      lastTurn: prevConfirmedTurn,
      rejectedTurns,
      state,
      hostCtx,
      onSettled,
      settled: false,
      completionPending: false,
      progressObserved: false,
      turnEndObserved: false,
      sawAgentRunning: false,
      lastText: "",
      bufferedEndEvent: null,
    }
    this.#turnLifecycle.set(childId, life)
    return { life, prevLife }
  }

  #restoreTurnLifecycle(childId, life, prevLife) {
    if (this.#turnLifecycle.get(childId) !== life) return
    if (prevLife) this.#turnLifecycle.set(childId, prevLife)
    else this.#turnLifecycle.delete(childId)
  }

  #finalizeTurnEnd(childId, life, { eventTurn = null, lastText = "" } = {}) {
    if (!life || life.settled || life.state === "unknown" || life.completionPending === true) return
    const settlement = evaluateDshSettlement(life.hostCtx, childId, {
      isError: false,
      lastText,
      fromActivationCompletion: false,
    })
    const liveAgent = typeof life.hostCtx?.agents?.get === "function" ? life.hostCtx.agents.get(childId) : null
    const agentLastTurn =
      typeof liveAgent?.phase?.lastTurn === "number" && Number.isFinite(liveAgent.phase.lastTurn)
        ? liveAgent.phase.lastTurn
        : null
    if (settlement.confirmedStopped === true) {
      life.state = "stopped"
      life.settled = true
      life.lastTurn = maxFiniteTurn(life.lastTurn, eventTurn, life.observedTurn, agentLastTurn, life.expectedTurn)
    } else if (settlement.stillRunning === true) {
      life.state = "running"
      if (eventTurn !== null) life.lastTurn = maxFiniteTurn(life.lastTurn, eventTurn)
    } else if (settlement.transportLost === true) {
      life.state = "unknown"
      life.settled = true
    }
    const cb = life.onSettled
    if (typeof cb === "function") {
      void Promise.resolve().then(() => cb(settlement)).catch(() => {})
    }
  }

  #attachCompletionSettlement(childId, turnSeq, hostCtx, completionPromise, onSettled) {
    void completionPromise.then(
      async (out) => {
        const life = this.#turnLifecycle.get(childId)
        if (!life || life.turnSeq !== turnSeq || life.settled || life.state === "unknown") return
        life.completionPending = false
        const lastText = typeof out?.lastText === "string" ? out.lastText : (typeof out === "string" ? out : "")
        const settlement = evaluateDshSettlement(hostCtx, childId, {
          isError: false,
          lastText,
          fromActivationCompletion: true,
        })
        const compAgent = typeof hostCtx?.agents?.get === "function" ? hostCtx.agents.get(childId) : null
        const agentLastTurn =
          typeof compAgent?.phase?.lastTurn === "number" && Number.isFinite(compAgent.phase.lastTurn)
            ? compAgent.phase.lastTurn
            : null
        if (settlement.confirmedStopped === true) {
          life.state = "stopped"
          life.settled = true
          life.lastTurn = maxFiniteTurn(life.lastTurn, life.observedTurn, agentLastTurn, life.expectedTurn)
        } else if (settlement.stillRunning === true) {
          life.state = "running"
          life.progressObserved = true
        } else if (settlement.transportLost === true) {
          life.state = "unknown"
          life.settled = true
        }
        await onSettled(settlement)
      },
      async (err) => {
        const life = this.#turnLifecycle.get(childId)
        if (!life || life.turnSeq !== turnSeq || life.settled || life.state === "unknown") return
        life.completionPending = false
        const errMsg = err?.message ?? String(err)
        const settlement = evaluateDshSettlement(hostCtx, childId, {
          isError: true,
          errorMsg: errMsg,
          lastText: "",
          fromActivationCompletion: true,
        })
        const compErrAgent = typeof hostCtx?.agents?.get === "function" ? hostCtx.agents.get(childId) : null
        const agentErrTurn =
          typeof compErrAgent?.phase?.lastTurn === "number" && Number.isFinite(compErrAgent.phase.lastTurn)
            ? compErrAgent.phase.lastTurn
            : null
        if (settlement.confirmedStopped === true) {
          life.state = "stopped"
          life.settled = true
          life.lastTurn = maxFiniteTurn(life.lastTurn, life.observedTurn, agentErrTurn, life.expectedTurn)
        } else if (settlement.stillRunning === true) {
          life.state = "running"
          life.progressObserved = true
        } else if (settlement.transportLost === true) {
          life.state = "unknown"
          life.settled = true
        }
        await onSettled(settlement)
      },
    )
  }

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
        parentSessionId: effectiveParentId,
      }
      this.#launchingChildIds.add(childId)
      this.#cancelledDuringLaunch.delete(childId)
      const effectiveLaunchHostCtx = { ...hostCtx, parentSessionId: effectiveParentId }
      const { life: launchLife, prevLife } = this.#createTurnLifecycle(childId, {
        expectedTurn: 1,
        hostCtx: effectiveLaunchHostCtx,
        onSettled: req.onSettled ?? null,
        state: "launching",
      })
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
            this.#restoreTurnLifecycle(childId, launchLife, prevLife)
            return { outcome: "rejected", confirmedNotStarted: true, error: `子代理确认未启动：${err.message}` }
          }
          launchLife.state = "unknown"
          launchLife.settled = false
          launchLife.bufferedEndEvent = null
          // 已发生启动调用后的异常绝不凭单次非原子缺席假定未创建，统一返回带键 unknown 交由解锁核验
          return {
            outcome: "unknown",
            sessionKey,
            session: sessionRef,
            error: `子代理启动调用异常，状态未明：${err.message}`,
          }
        }

      const completionPromise =
        (startRes?.result && typeof startRes.result.then === "function" ? startRes.result : null) ??
        (startRes?.done && typeof startRes.done.then === "function" ? startRes.done : null)
      if (completionPromise) {
        completionPromise.catch(() => {})
      }
      launchLife.completionPending = Boolean(completionPromise)

      // 先核对返回子会话身份一致，严禁拿错配 ID（如宿主错误返回的受管 ID）去补调 cancel
      if (startRes?.childId !== undefined && startRes.childId !== childId) {
        this.#restoreTurnLifecycle(childId, launchLife, prevLife)
        const mismatchId = startRes.childId
        const mismatchKey = makeSessionKey(this.platform, mismatchId)
        return {
          outcome: "unknown",
          sessionKey: mismatchKey,
          session: { sessionKey: mismatchKey, runner: this.id, platform: this.platform, hostSessionId: mismatchId },
          error: `宿主返回不同子会话 ID (${mismatchId} != ${childId})`,
        }
      }

      launchLife.state = "running"

      if (this.#cancelledDuringLaunch.has(childId)) {
        const interruptFn = subagents?.interrupt
        if (typeof interruptFn === "function") {
          const authority = this.#resolveInterruptAuthority(effectiveLaunchHostCtx, effectiveParentId, childId)
          if (authority) {
            try {
              const cancelRet = interruptFn.call(subagents, childId, authority)
              if (cancelRet && typeof cancelRet.then === "function") {
                void cancelRet.catch(() => {})
              }
            } catch {}
          }
        } else {
          const cancelFn = subagents?.cancel ?? subagents?.stop
          if (typeof cancelFn === "function") {
            try {
              const cancelRet = cancelFn.call(subagents, childId)
              if (cancelRet && typeof cancelRet.then === "function") {
                void cancelRet.catch(() => {})
              }
            } catch {}
          }
        }
      }

      try {
        const childSession = sessions?.get?.(childId)
        if (!childSession || typeof sessions?.flush !== "function") {
          launchLife.state = "unknown"
          return { outcome: "unknown", sessionKey, session: sessionRef, error: "子会话已创建但未取得持久化确认接口" }
        }
        const flushed = await sessions.flush(childSession)
        if (flushed !== true) {
          launchLife.state = "unknown"
          return { outcome: "unknown", sessionKey, session: sessionRef, error: "子会话初始消息 flush 未确认" }
        }
        // 新建会话首轮允许以初始 active=true 记录作为进展锚点，防止未发出事件的新建会话卡在无进展态
        if (
          classifyDshSessionRecord(childSession, { defaultLiveRunning: false, distinguishAbsent: true }) === "running"
        ) {
          launchLife.progressObserved = true
        }
      } catch (err) {
        launchLife.state = "unknown"
        return { outcome: "unknown", sessionKey, session: sessionRef, error: `子会话持久化确认失败：${err.message}` }
      }

      if (launchLife.bufferedEndEvent) {
        const buffered = launchLife.bufferedEndEvent
        launchLife.bufferedEndEvent = null
        if (launchLife.completionPending) {
          if (buffered.eventTurn !== null) launchLife.lastTurn = buffered.eventTurn
        } else {
          this.#finalizeTurnEnd(childId, launchLife, buffered)
        }
      }

      if (completionPromise && typeof req.onSettled === "function") {
        this.#attachCompletionSettlement(childId, launchLife.turnSeq, effectiveLaunchHostCtx, completionPromise, req.onSettled)
        return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel }
      }
      if (completionPromise) {
        const expectedSeq = launchLife.turnSeq
        void completionPromise
          .finally(() => {
            const l = this.#turnLifecycle.get(childId)
            if (l && l.turnSeq === expectedSeq) l.completionPending = false
          })
          .catch(() => {})
      }

        return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel, needsPolling: true }
      } finally {
        if (this.#turnLifecycle.get(childId) === launchLife && launchLife.state === "launching") {
          this.#restoreTurnLifecycle(childId, launchLife, prevLife)
        }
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
        parentSessionId: effectiveParentId,
      }
      await req.onBound?.(sessionRef)
      const effectiveFuHostCtx = { ...hostCtx, parentSessionId: effectiveParentId }
      const { life: fuLife, prevLife: prevFuLife } = this.#createTurnLifecycle(childId, {
        hostCtx: effectiveFuHostCtx,
        onSettled: req.onSettled ?? null,
        state: "launching",
      })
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
        fuLife.completionPending = Boolean(fuCompletion)
        const messageId = typeof sendRes === "string" ? sendRes : sendRes?.messageId
        if (typeof messageId !== "string" || !messageId.trim()) {
          fuLife.state = "unknown"
          fuLife.settled = false
          fuLife.bufferedEndEvent = null
          return { outcome: "unknown", sessionKey, session: sessionRef, error: "续派未返回可确认的消息 ID" }
        }
      } catch (err) {
        if (err?.confirmedNotStarted === true) {
          this.#restoreTurnLifecycle(childId, fuLife, prevFuLife)
          return { outcome: "rejected", confirmedNotStarted: true, error: `续派确认未投递：${err.message}` }
        }
        fuLife.state = "unknown"
        fuLife.settled = false
        fuLife.bufferedEndEvent = null
        return { outcome: "unknown", sessionKey, session: sessionRef, error: `续派投递未确认：${err.message}` }
      }
      fuLife.state = "running"
      if (fuLife.bufferedEndEvent) {
        const buffered = fuLife.bufferedEndEvent
        fuLife.bufferedEndEvent = null
        if (fuLife.completionPending) {
          if (buffered.eventTurn !== null) fuLife.lastTurn = buffered.eventTurn
        } else {
          this.#finalizeTurnEnd(childId, fuLife, buffered)
        }
      }
      if (fuCompletion && typeof req.onSettled === "function") {
        this.#attachCompletionSettlement(childId, fuLife.turnSeq, effectiveFuHostCtx, fuCompletion, req.onSettled)
        return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel }
      }
      if (fuCompletion) {
        const expectedSeq = fuLife.turnSeq
        void fuCompletion
          .finally(() => {
            const l = this.#turnLifecycle.get(childId)
            if (l && l.turnSeq === expectedSeq) l.completionPending = false
          })
          .catch(() => {})
      }
      return { outcome: "accepted", sessionKey, session: sessionRef, model: normalizedModel, needsPolling: true }
    }

    return { outcome: "rejected", confirmedNotStarted: true, error: `未知启动模式：${mode}` }
  }

  /**
   * 消费 DSH 宿主 `session/event`（如 turn/start、turn/end），校验回合归属并支持启动中早到事件缓冲与统一停写评估。
   */
  observeSessionEvent(session, event) {
    const childId = typeof session?.id === "string" ? session.id.trim() : ""
    if (!childId) return
    const life = this.#turnLifecycle.get(childId)
    if (!life || life.settled || life.state === "unknown") return

    const eventTurn =
      typeof event?.data?.turn === "number" && Number.isFinite(event.data.turn)
        ? event.data.turn
        : typeof event?.turn === "number" && Number.isFinite(event.turn)
          ? event.turn
          : null

    if (event?.type === "turn/start") {
      // 严禁无回合号绕过进度校验（避免旧轮次或匿名事件伪造当前轮次已开始）
      if (eventTurn === null) return
      if (life.rejectedTurns?.has(eventTurn)) return
      if (life.minAllowedTurn !== null && eventTurn < life.minAllowedTurn) return
      life.observedTurn = eventTurn
      life.progressObserved = true
      if (life.state !== "launching") life.state = "running"
      return
    }
    if (event?.type === "turn/end") {
      // 严禁无回合号绕过回合校验
      if (eventTurn === null) return
      if (life.rejectedTurns?.has(eventTurn)) return
      if (life.minAllowedTurn !== null && eventTurn < life.minAllowedTurn) return
      if (life.observedTurn !== null) {
        if (eventTurn !== life.observedTurn) return
      } else if (life.expectedTurn === null || eventTurn !== life.expectedTurn) {
        return
      }
      const lastText =
        typeof event?.lastText === "string"
          ? event.lastText
          : typeof event?.data?.lastText === "string"
            ? event.data.lastText
            : ""
      life.progressObserved = true
      life.turnEndObserved = true
      life.lastTurn = eventTurn
      if (lastText) life.lastText = lastText
      if (life.completionPending === true) {
        return
      }
      if (life.state === "launching") {
        life.bufferedEndEvent = { eventTurn, lastText }
        return
      }
      this.#finalizeTurnEnd(childId, life, { eventTurn, lastText })
    }
  }

  /**
   * 消费 DSH 宿主 `agent/status`（`{ agent, status: 'running' | 'idle' }`）事件，在真实驱动循环彻底回归空闲后补结算。
   */
  observeAgentStatus(payload) {
    const childId =
      typeof payload?.agent?.id === "string"
        ? payload.agent.id.trim()
        : typeof payload?.sessionId === "string"
          ? payload.sessionId.trim()
          : ""
    if (!childId) return
    const status = typeof payload?.status === "string" ? payload.status.trim().toLowerCase() : ""
    if (!status) return
    const life = this.#turnLifecycle.get(childId)
    if (!life || life.settled || life.state === "unknown") return

    if (status === "running") {
      life.sawAgentRunning = true
      life.progressObserved = true
      if (life.state !== "launching") life.state = "running"
      return
    }

    if (status === "idle") {
      if (life.completionPending === true) return
      const liveAgent = payload?.agent ?? life.hostCtx?.agents?.get?.(childId) ?? null
      const agentLastTurn =
        typeof liveAgent?.phase?.lastTurn === "number" && Number.isFinite(liveAgent.phase.lastTurn)
          ? liveAgent.phase.lastTurn
          : null
      if (life.state === "running" && hasCurrentTurnProof(life, liveAgent)) {
        this.#finalizeTurnEnd(childId, life, {
          eventTurn: maxFiniteTurn(life.observedTurn, agentLastTurn, life.lastTurn),
          lastText: life.lastText || "",
        })
      }
    }
  }

  async inspect(sessionRef) {
    const childId = sessionRef?.hostSessionId ?? null
    if (!childId) return { state: "unknown" }
    try {
      const hostCtx = await Promise.resolve(this.#getHostContext())
      if (!hostCtx) return { state: "unknown" }
      const effectiveHostCtx = {
        ...hostCtx,
        parentSessionId: sessionRef?.parentSessionId ?? hostCtx.parentSessionId,
      }
      const probe = await this.#probeSessionState(effectiveHostCtx, childId)
      const life = this.#turnLifecycle.get(childId)
      if (probe.status === "live") {
        const liveAgent = typeof effectiveHostCtx?.agents?.get === "function" ? effectiveHostCtx.agents.get(childId) : null
        if (
          liveAgent?.status === "running" ||
          liveAgent?.phase?.kind === "running" ||
          liveAgent?.inbox?.hasPending === true
        ) {
          if (life && life.state !== "unknown") {
            life.sawAgentRunning = true
            life.progressObserved = true
          }
          return { state: "running" }
        }
        const explicit = classifyDshSessionRecord(probe.session, { defaultLiveRunning: false, distinguishAbsent: true })
        if (explicit === "running") {
          if (life && life.state !== "unknown") {
            life.progressObserved = true
          }
          return { state: "running" }
        }
        if (explicit !== "absent") {
          if (explicit === "stopped") {
            if (life?.state === "launching" || life?.state === "unknown") return { state: "unknown" }
            if (life?.completionPending === true && !life.settled) return { state: "running" }
            if (life && !life.settled && !hasCurrentTurnProof(life, liveAgent)) return { state: "running" }
            if (life && !life.settled) {
              const agentTurn =
                typeof liveAgent?.phase?.lastTurn === "number" && Number.isFinite(liveAgent.phase.lastTurn)
                  ? liveAgent.phase.lastTurn
                  : null
              life.lastTurn = maxFiniteTurn(life.lastTurn, life.observedTurn, agentTurn, life.expectedTurn)
            }
          }
          return { state: explicit }
        }
        if (
          liveAgent &&
          (liveAgent.status === "idle" || liveAgent.phase?.kind === "idle") &&
          liveAgent.inbox?.hasPending !== true
        ) {
          if (life?.state === "launching" || life?.state === "unknown") return { state: "unknown" }
          if (life?.completionPending === true && !life.settled) return { state: "running" }
          if (life && !life.settled && !hasCurrentTurnProof(life, liveAgent)) return { state: "running" }
          if (life && !life.settled) {
            const agentTurn =
              typeof liveAgent?.phase?.lastTurn === "number" && Number.isFinite(liveAgent.phase.lastTurn)
                ? liveAgent.phase.lastTurn
                : null
            life.lastTurn = maxFiniteTurn(life.lastTurn, life.observedTurn, agentTurn, life.expectedTurn)
          }
          return { state: "stopped" }
        }
        if (life) return { state: life.state === "launching" ? "unknown" : life.state }
        return { state: "running" }
      }
      if (probe.status === "ours") {
        const explicit = classifyDshSessionRecord(probe.header, { defaultLiveRunning: false, distinguishAbsent: true })
        if (explicit === "running") {
          if (life && life.state !== "unknown") {
            life.progressObserved = true
          }
          return { state: "running" }
        }
        if (explicit !== "absent") {
          if (explicit === "stopped") {
            if (life?.state === "launching" || life?.state === "unknown") return { state: "unknown" }
            if (life?.completionPending === true && !life.settled) return { state: "running" }
            if (life && !life.settled && !hasCurrentTurnProof(life, null)) return { state: "running" }
            if (life && !life.settled) {
              life.lastTurn = maxFiniteTurn(life.lastTurn, life.observedTurn, life.expectedTurn)
            }
          }
          return { state: explicit }
        }
        if (life?.state === "stopped") return { state: "stopped" }
        return { state: "unknown" }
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
      const effectiveHostCtx = {
        ...hostCtx,
        parentSessionId: sessionRef?.parentSessionId ?? hostCtx.parentSessionId,
      }
      const probe = await this.#probeSessionState(effectiveHostCtx, childId)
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
      const interruptFn = hostCtx?.subagents?.interrupt
      if (typeof interruptFn === "function") {
        const effectiveParentForAuth = effectiveHostCtx.parentSessionId ?? probe.session?.header?.parentSession ?? probe.header?.parentSession ?? null
        const authority = this.#resolveInterruptAuthority(effectiveHostCtx, effectiveParentForAuth, childId)
        if (!authority) {
          return { state: "unknown", hostStopRequired: true }
        }
        const res = await interruptFn.call(hostCtx.subagents, childId, authority)
        if (res === true || res?.stopped === true || res?.state === "stopped") {
          const life = this.#turnLifecycle.get(childId)
          if (life) {
            life.state = "stopped"
            life.settled = true
          }
          return { state: "stopped", hostStopRequired: false }
        }
        if (res?.state === "unsupported") {
          return { state: "unsupported", hostStopRequired: true }
        }
        return { state: "requested", hostStopRequired: false }
      }
      const cancelFn = hostCtx?.subagents?.cancel ?? hostCtx?.subagents?.stop
      if (typeof cancelFn === "function") {
        const res = await cancelFn.call(hostCtx.subagents, childId)
        if (res === true || res?.stopped === true || res?.state === "stopped") {
          const life = this.#turnLifecycle.get(childId)
          if (life) {
            life.state = "stopped"
            life.settled = true
          }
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
