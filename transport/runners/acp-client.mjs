import { StringDecoder } from "node:string_decoder"

const DEFAULT_MAX_FRAME_BYTES = 16 * 1024 * 1024
const MAX_RECENT_ACTIONS = 5
const MAX_RETAINED_SLOTS = 64
const MAX_LAST_TEXT_BYTES = 64 * 1024
const VALID_ACP_STOP_REASONS = new Set(["end_turn", "max_tokens", "stop_sequence", "refusal", "cancelled"])
const VALID_ACP_ALLOW_KINDS = new Set(["allow_once", "allow_always"])

function sliceTailUtf8(text, maxBytes = MAX_LAST_TEXT_BYTES) {
  if (typeof text !== "string" || !text) return { text: "", truncated: false }
  const buf = Buffer.from(text, "utf8")
  if (buf.length <= maxBytes) return { text, truncated: false }
  let start = buf.length - maxBytes
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start += 1
  return { text: buf.subarray(start).toString("utf8"), truncated: true }
}

function clampUtf8Text(text, maxBytes = 2048) {
  if (typeof text !== "string" || !text) return ""
  const buf = Buffer.from(text, "utf8")
  if (buf.length <= maxBytes) return text
  let end = Math.max(0, maxBytes - 12)
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1
  return buf.subarray(0, end).toString("utf8") + "..."
}

function extractAcpContentText(content, maxBytes = 2048) {
  if (!content) return ""
  if (typeof content === "string") return clampUtf8Text(content, maxBytes)
  if (Array.isArray(content)) {
    const parts = []
    for (const item of content) {
      const inner = item?.content ?? item
      if (typeof inner === "string") parts.push(inner)
      else if (typeof inner?.text === "string") parts.push(inner.text)
      else if (typeof inner?.data === "string") parts.push(`[${inner.mimeType || "data"}]`)
    }
    return clampUtf8Text(parts.filter(Boolean).join("\n"), maxBytes)
  }
  if (typeof content.text === "string") return clampUtf8Text(content.text, maxBytes)
  if (content.content) return extractAcpContentText(content.content, maxBytes)
  return ""
}

function summarizeToolInput(params) {
  const raw = params?.rawInput ?? params?.input
  if (raw === undefined || raw === null) return ""
  if (typeof raw === "string") return clampUtf8Text(raw, 2048)
  try {
    return clampUtf8Text(JSON.stringify(raw), 2048)
  } catch {
    return ""
  }
}

function summarizeToolTarget(params) {
  const input = params?.rawInput ?? params?.input ?? params
  if (typeof input === "string") return input.slice(0, 60)
  const candidate = input?.path ?? input?.file ?? input?.command ?? input?.CommandLine ?? input?.pattern ?? input?.query
  if (typeof candidate === "string") {
    return candidate.replace(/[\r\n]+/g, " ").slice(0, 60)
  }
  return ""
}

/**
 * 标准 ACP v1 通用客户端（纯 Node 零新依赖）：
 * - 基于双工流（net.Socket 或内存 PassThrough）执行 NDJSON JSON-RPC 2.0 双向通信；
 * - 自动响应 session/request_permission；
 * - 为每个 sessionId 维护按 activeTurnId 严格隔离的滚动进展槽与末轮文本。
 */
export class AcpClient {
  #stream
  #decoder = new StringDecoder("utf8")
  #buf = ""
  #bufBytes = 0
  #nextId = 1
  #pending = new Map()
  #drainWaiters = new Set()
  #writeChain = Promise.resolve()
  #closed = false
  #maxFrameBytes
  #slots = new Map()
  #activeTurns = new Map()
  #onCloseCallbacks = new Set()
  #pendingSettlements = new Set()
  #permissionPolicy = null

  constructor(stream, { maxFrameBytes = DEFAULT_MAX_FRAME_BYTES, permissionPolicy = null } = {}) {
    this.#stream = stream
    this.#maxFrameBytes = maxFrameBytes
    this.#permissionPolicy = typeof permissionPolicy === "function" ? permissionPolicy : null

    stream.on("data", (chunk) => {
      if (this.#closed) return
      const piece = typeof chunk === "string" ? chunk : this.#decoder.write(chunk)
      this.#buf += piece
      this.#bufBytes += Buffer.byteLength(piece, "utf8")
      if (!this.#buf.includes("\n")) {
        if (this.#bufBytes > this.#maxFrameBytes) {
          this.close(new Error("ACP 响应帧超出长度上限"))
        }
        return
      }
      let nl
      while ((nl = this.#buf.indexOf("\n")) !== -1) {
        if (this.#closed) return
        const rawLine = this.#buf.slice(0, nl)
        const tail = this.#buf.slice(nl + 1)
        this.#buf = tail
        this.#bufBytes = Buffer.byteLength(tail, "utf8")
        if (Buffer.byteLength(rawLine, "utf8") > this.#maxFrameBytes) {
          this.close(new Error("ACP 响应帧超出长度上限"))
          return
        }
        const line = rawLine.trim()
        if (!line) continue
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        this.#handleIncoming(msg)
      }
    })

    stream.on("end", () => this.close(new Error("ACP 连接已关闭")))
    stream.on("close", () => this.close(new Error("ACP 连接已关闭")))
    stream.on("error", (err) => this.close(err))
  }

  get closed() {
    return this.#closed
  }

  get hasPendingSettlements() {
    return this.#pendingSettlements.size > 0
  }

  onClose(fn) {
    this.#onCloseCallbacks.add(fn)
    return () => this.#onCloseCallbacks.delete(fn)
  }

  #send(obj, { isCancelled } = {}) {
    if (this.#closed || this.#stream.destroyed) {
      return Promise.reject(new Error("ACP 客户端已关闭"))
    }
    const line = JSON.stringify(obj) + "\n"
    const job = this.#writeChain.then(
      () =>
        new Promise((resolve, reject) => {
          if (isCancelled?.()) {
            const err = new Error(`ACP 请求在发送前已取消：${obj.method ?? ""}`)
            err.code = "ABORTED"
            reject(err)
            return
          }
          if (this.#closed || this.#stream.destroyed) {
            reject(new Error("ACP 客户端已关闭"))
            return
          }
          try {
            const ok = this.#stream.write(line)
            if (ok) {
              resolve()
              return
            }
            const cleanup = () => {
              this.#drainWaiters.delete(onClosed)
              this.#stream.off?.("drain", onDrain)
              this.#stream.off?.("close", onClosed)
              this.#stream.off?.("error", onClosed)
            }
            const onDrain = () => {
              cleanup()
              resolve()
            }
            const onClosed = (err) => {
              cleanup()
              reject(err instanceof Error ? err : new Error("ACP 连接已关闭"))
            }
            this.#drainWaiters.add(onClosed)
            this.#stream.once("drain", onDrain)
            this.#stream.once("close", onClosed)
            this.#stream.once("error", onClosed)
          } catch (err) {
            reject(err)
          }
        }),
    )
    this.#writeChain = job.catch(() => {})
    return job
  }

  /**
   * 发送 JSON-RPC 2.0 请求，支持单请求超时与 AbortSignal；超时或取消不破坏共享底层 Socket。
   */
  request(method, params, { timeoutMs, signal } = {}) {
    if (signal?.aborted) {
      const abortErr = new Error(`ACP 请求已中止：${method}`)
      abortErr.code = "ABORTED"
      return Promise.reject(abortErr)
    }
    const id = this.#nextId++
    return new Promise((resolve, reject) => {
      if (this.#closed) {
        reject(new Error("ACP 客户端已关闭"))
        return
      }
      let timer = null
      let settled = false
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        if (signal) {
          signal.removeEventListener?.("abort", onAbort)
        }
      }
      const finishResolve = (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      }
      const finishReject = (err) => {
        if (settled) return
        settled = true
        cleanup()
        reject(err)
      }
      const onAbort = () => {
        this.#pending.delete(id)
        const err = new Error(`ACP 请求已中止：${method}`)
        err.code = "ABORTED"
        finishReject(err)
      }

      if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          this.#pending.delete(id)
          const err = new Error(`ACP 请求超时（${timeoutMs}ms）：${method}`)
          err.code = "REQUEST_TIMEOUT"
          finishReject(err)
        }, timeoutMs)
        timer.unref?.()
      }
      if (signal) {
        signal.addEventListener?.("abort", onAbort, { once: true })
      }

      this.#pending.set(id, { resolve: finishResolve, reject: finishReject })
      this.#send({ jsonrpc: "2.0", id, method, params }, { isCancelled: () => settled }).catch((err) => {
        if (this.#pending.delete(id)) finishReject(err)
      })
    })
  }

  cancelTurn(sessionId) {
    return this.notify("session/cancel", { sessionId })
  }

  notify(method, params) {
    return this.#send({ jsonrpc: "2.0", method, params })
  }

  #handleIncoming(msg) {
    if (!msg || typeof msg !== "object") return
    if (Object.hasOwn(msg, "id") && !Object.hasOwn(msg, "method")) {
      const waiter = this.#pending.get(msg.id)
      if (waiter) {
        this.#pending.delete(msg.id)
        if (msg.error) {
          const err = new Error(String(msg.error.message ?? "ACP 请求失败"))
          err.code = msg.error.code
          err.data = msg.error.data
          waiter.reject(err)
        } else if (!Object.hasOwn(msg, "result")) {
          const err = new Error("ACP 响应缺少 result 字段")
          err.code = "ACP_MALFORMED_RESPONSE"
          waiter.reject(err)
        } else {
          waiter.resolve(msg.result)
        }
      }
      return
    }

    if (Object.hasOwn(msg, "id") && msg.method === "session/request_permission") {
      const reqSid = msg.params?.sessionId
      const isTurnActive = reqSid ? this.#activeTurns.has(reqSid) : false
      let permResult
      if (this.#permissionPolicy) {
        permResult = this.#permissionPolicy(msg.params, { activeTurn: isTurnActive })
      } else if (!isTurnActive || !Array.isArray(msg.params?.options) || msg.params.options.length === 0) {
        permResult = { outcome: { outcome: "cancelled" } }
      } else {
        const hasValidOptionId = (opt) => Boolean(opt && typeof opt.optionId === "string" && opt.optionId.trim().length > 0)
        // 严格按合法 allow_* kind 语义优先级选择，拒绝未定义 kind=false 或 allow_invalid 等异常值
        const allowSelected =
          msg.params.options.find((opt) => hasValidOptionId(opt) && opt.kind === "allow_once") ??
          msg.params.options.find(
            (opt) => hasValidOptionId(opt) && (opt.kind === undefined || opt.kind === null) && opt.optionId === "allow-once",
          ) ??
          msg.params.options.find(
            (opt) => hasValidOptionId(opt) && typeof opt.kind === "string" && VALID_ACP_ALLOW_KINDS.has(opt.kind),
          )
        permResult = allowSelected
          ? { outcome: { outcome: "selected", optionId: allowSelected.optionId } }
          : { outcome: { outcome: "cancelled" } }
      }
      void this.#send({
        jsonrpc: "2.0",
        id: msg.id,
        result: permResult,
      }).catch(() => {})
      return
    }

    if (msg.method === "session/update" && msg.params) {
      this.#handleSessionUpdate(msg.params)
    }
  }

  #handleSessionUpdate(params) {
    const sid = params.sessionId
    const turn = this.#activeTurns.get(sid)
    if (!turn) return
    const now = Date.now()
    const slot = this.#slots.get(sid) ?? {
      turnId: turn.turnId,
      startedAt: turn.startedAt,
      lastEventAt: now,
      currentAction: "running",
      recentActions: [],
      toolCalls: new Map(),
      contextTokens: undefined,
      lastText: "",
      lastTextTruncated: false,
    }
    slot.lastEventAt = now
    const upd = params.update ?? params
    const kind = upd.sessionUpdate ?? upd.type
    let streamEvent = null

    if (kind === "tool_call" || kind === "tool_call_update") {
      const callId = upd.toolCallId
      const prevCall = callId ? slot.toolCalls.get(callId) : null
      const incomingTitle = upd.title ?? upd.toolName ?? upd.name
      const incomingTarget = summarizeToolTarget(upd)
      const toolName = incomingTitle ?? prevCall?.title ?? "tool"
      const target = incomingTarget || prevCall?.target || ""
      const status = upd.status ?? (kind === "tool_call" ? "running" : "ok")
      const entry = `${toolName}${target ? `: ${target}` : ""} (${status})`
      slot.currentAction = entry

      if (kind === "tool_call") {
        if (callId) slot.toolCalls.set(callId, { title: toolName, target, entry })
        slot.recentActions.push(entry)
        if (slot.recentActions.length > MAX_RECENT_ACTIONS) slot.recentActions.shift()
        streamEvent = {
          kind: "tool_call",
          callId: callId || "",
          name: toolName,
          status,
          input: summarizeToolInput(upd) || target,
          ts: now,
        }
      } else {
        if (callId) slot.toolCalls.set(callId, { title: toolName, target, entry })
        const prevEntry = prevCall?.entry
        const replaceIdx = prevEntry ? slot.recentActions.lastIndexOf(prevEntry) : -1
        if (replaceIdx >= 0) {
          slot.recentActions[replaceIdx] = entry
        } else if (!prevCall && slot.recentActions.length > 0 && !callId) {
          slot.recentActions[slot.recentActions.length - 1] = entry
        } else {
          slot.recentActions.push(entry)
          if (slot.recentActions.length > MAX_RECENT_ACTIONS) slot.recentActions.shift()
        }
        streamEvent = {
          kind: "tool_result",
          callId: callId || "",
          name: toolName,
          status,
          output: extractAcpContentText(upd.content, 2048),
          ts: now,
        }
      }
    } else if (kind === "agent_thought_chunk") {
      const thoughtText = extractAcpContentText(upd.content ?? upd, 8192)
      if (thoughtText) {
        slot.currentAction = "thinking"
        streamEvent = { kind: "thought", text: thoughtText, ts: now }
      }
    } else if (kind === "agent_message_chunk") {
      const chunkText = typeof upd.content?.text === "string"
        ? upd.content.text
        : typeof upd.text === "string"
          ? upd.text
          : ""
      if (chunkText) {
        const sliced = sliceTailUtf8(slot.lastText + chunkText, MAX_LAST_TEXT_BYTES)
        slot.lastText = sliced.text
        slot.lastTextTruncated = Boolean(slot.lastTextTruncated || sliced.truncated)
        streamEvent = { kind: "assistant", text: chunkText, ts: now }
      }
    } else if (kind === "usage_update" || typeof upd.contextTokens === "number") {
      const used = typeof upd.contextTokens === "number"
        ? upd.contextTokens
        : typeof upd.used === "number"
          ? upd.used
          : undefined
      if (typeof used === "number") {
        slot.contextTokens = used
        const size = typeof upd.size === "number" ? upd.size : undefined
        if (size !== undefined) slot.contextWindow = size
        streamEvent = { kind: "usage", used, ...(size !== undefined ? { size } : {}), ts: now }
      }
    }

    this.#slots.set(sid, slot)
    turn.onProgress?.({
      sessionId: sid,
      slot: this.getProgress(sid),
      ...(streamEvent ? { event: streamEvent } : {}),
    })
  }

  /**
   * 启动非阻塞成员回合，结算或连接中断时触发 onSettled。
   */
  startTurn(sessionId, promptText, { onProgress, onSettled } = {}) {
    const turnId = `${sessionId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
    const startedAt = Date.now()
    const slot = {
      turnId,
      startedAt,
      lastEventAt: startedAt,
      currentAction: "prompted",
      recentActions: [],
      toolCalls: new Map(),
      contextTokens: undefined,
      lastText: "",
      lastTextTruncated: false,
    }
    let settled = false
    const triggerSettled = (payload) => {
      if (settled) return
      settled = true
      const cur = this.#activeTurns.get(sessionId)
      if (cur?.turnId === turnId) this.#activeTurns.delete(sessionId)
      if (typeof onSettled !== "function") return
      const job = Promise.resolve()
        .then(() => onSettled(payload))
        .catch(() => {})
      this.#pendingSettlements.add(job)
      void job.finally(() => {
        this.#pendingSettlements.delete(job)
      })
    }

    this.#activeTurns.set(sessionId, { turnId, startedAt, onProgress, slot, triggerSettled })
    this.#slots.set(sessionId, slot)
    if (this.#slots.size > MAX_RETAINED_SLOTS) {
      for (const oldSid of this.#slots.keys()) {
        if (!this.#activeTurns.has(oldSid)) {
          this.#slots.delete(oldSid)
          if (this.#slots.size <= MAX_RETAINED_SLOTS) break
        }
      }
    }

    const promptPromise = this.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: promptText }],
    })

    promptPromise.then(
      (res) => {
        const normalizedStopReason =
          res && typeof res === "object" && typeof res.stopReason === "string"
            ? res.stopReason.trim().toLowerCase()
            : ""
        const validStopReason = VALID_ACP_STOP_REASONS.has(normalizedStopReason) ? normalizedStopReason : null
        if (!validStopReason) {
          triggerSettled({
            confirmedStopped: false,
            transportLost: true,
            stopReason: normalizedStopReason || "error",
            error: "ACP session/prompt 缺少有效 stopReason",
            ...(slot.lastText ? { lastText: slot.lastText } : {}),
            ...(slot.lastTextTruncated ? { lastTextTruncated: true } : {}),
          })
          return
        }
        triggerSettled({
          confirmedStopped: true,
          stopReason: validStopReason,
          ...(slot.lastText ? { lastText: slot.lastText } : {}),
          ...(slot.lastTextTruncated ? { lastTextTruncated: true } : {}),
        })
      },
      (err) => {
        triggerSettled({
          confirmedStopped: false,
          transportLost: true,
          stopReason: "error",
          error: String(err?.message ?? err),
          ...(slot.lastText ? { lastText: slot.lastText } : {}),
          ...(slot.lastTextTruncated ? { lastTextTruncated: true } : {}),
        })
      },
    )
  }

  getLastReply(sessionId) {
    const slot = this.#slots.get(sessionId)
    if (!slot || !slot.lastText) return null
    return { text: slot.lastText, truncated: Boolean(slot.lastTextTruncated) }
  }

  getProgress(sessionId) {
    const slot = this.#slots.get(sessionId)
    if (!slot) return null
    const now = Date.now()
    return {
      sessionId,
      turnActive: this.#activeTurns.has(sessionId),
      elapsedSec: Math.max(0, Math.round((now - slot.startedAt) / 1000)),
      idleSec: Math.max(0, Math.round((now - slot.lastEventAt) / 1000)),
      idleMs: Math.max(0, now - slot.lastEventAt),
      currentAction: slot.currentAction,
      recentActions: [...slot.recentActions],
      ...(slot.contextTokens !== undefined ? { contextTokens: slot.contextTokens } : {}),
    }
  }

  async drainSettlements() {
    while (this.#pendingSettlements.size > 0) {
      await Promise.allSettled([...this.#pendingSettlements])
    }
  }

  close(reason = new Error("ACP 客户端已关闭")) {
    if (this.#closed) return
    this.#closed = true
    try { this.#decoder.end() } catch {}
    for (const abortDrain of [...this.#drainWaiters]) {
      try { abortDrain(reason) } catch {}
    }
    this.#drainWaiters.clear()
    for (const [id, waiter] of this.#pending) {
      this.#pending.delete(id)
      waiter.reject(reason)
    }
    const errText = String(reason?.message ?? reason)
    for (const [, turn] of [...this.#activeTurns.entries()]) {
      turn.triggerSettled?.({
        confirmedStopped: false,
        transportLost: true,
        stopReason: "error",
        error: errText,
        ...(turn.slot?.lastText ? { lastText: turn.slot.lastText } : {}),
        ...(turn.slot?.lastTextTruncated ? { lastTextTruncated: true } : {}),
      })
    }
    this.#activeTurns.clear()
    this.#slots.clear()
    for (const cb of this.#onCloseCallbacks) {
      try { cb(reason) } catch {}
    }
    this.#onCloseCallbacks.clear()
    if (!this.#stream.destroyed) {
      try { this.#stream.destroy() } catch {}
    }
  }
}
