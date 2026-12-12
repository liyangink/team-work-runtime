import { StringDecoder } from "node:string_decoder";

const DEFAULT_MAX_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_RECENT_ACTIONS = 5;
const MAX_RETAINED_SLOTS = 64;

function summarizeToolTarget(params) {
  const input = params?.rawInput ?? params?.input ?? params;
  if (typeof input === "string") return input.slice(0, 60);
  const candidate = input?.path ?? input?.file ?? input?.command ?? input?.CommandLine ?? input?.pattern ?? input?.query;
  if (typeof candidate === "string") {
    return candidate.replace(/[\r\n]+/g, " ").slice(0, 60);
  }
  return "";
}

/**
 * 标准 ACP v1 通用客户端（纯 Node 零新依赖）：
 * - 基于抽象双工流（net.Socket 或内存 PassThrough）执行 NDJSON JSON-RPC 2.0 双向通信；
 * - 响应 session/request_permission 请求并返回标准结构 { outcome: { outcome: "selected", optionId: "allow-once" } }；
 * - 为每个 sessionId 维护按 activeTurnId 严格隔离的最近 5 条工具动作滚动槽。
 */
export class AcpClient {
  #stream;
  #decoder = new StringDecoder("utf8");
  #buf = "";
  #bufBytes = 0;
  #nextId = 1;
  #pending = new Map();
  #drainWaiters = new Set();
  #writeChain = Promise.resolve();
  #closed = false;
  #maxFrameBytes;
  #slots = new Map();
  #activeTurns = new Map();
  #onCloseCallbacks = new Set();

  constructor(stream, { maxFrameBytes = DEFAULT_MAX_FRAME_BYTES } = {}) {
    this.#stream = stream;
    this.#maxFrameBytes = maxFrameBytes;

    stream.on("data", (chunk) => {
      if (this.#closed) return;
      const piece = typeof chunk === "string" ? chunk : this.#decoder.write(chunk);
      this.#buf += piece;
      this.#bufBytes += Buffer.byteLength(piece, "utf8");
      if (!this.#buf.includes("\n")) {
        if (this.#bufBytes > this.#maxFrameBytes) {
          this.close(new Error("ACP 响应帧超出长度上限"));
        }
        return;
      }
      let nl;
      while ((nl = this.#buf.indexOf("\n")) !== -1) {
        if (this.#closed) return;
        const rawLine = this.#buf.slice(0, nl);
        const tail = this.#buf.slice(nl + 1);
        this.#buf = tail;
        this.#bufBytes = Buffer.byteLength(tail, "utf8");
        if (Buffer.byteLength(rawLine, "utf8") > this.#maxFrameBytes) {
          this.close(new Error("ACP 响应帧超出长度上限"));
          return;
        }
        const line = rawLine.trim();
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        this.#handleIncoming(msg);
      }
    });

    stream.on("end", () => this.close(new Error("ACP 连接已关闭")));
    stream.on("close", () => this.close(new Error("ACP 连接已关闭")));
    stream.on("error", (err) => this.close(err));
  }

  get closed() {
    return this.#closed;
  }

  onClose(fn) {
    this.#onCloseCallbacks.add(fn);
    return () => this.#onCloseCallbacks.delete(fn);
  }

  #send(obj) {
    if (this.#closed || this.#stream.destroyed) {
      return Promise.reject(new Error("ACP 客户端已关闭"));
    }
    const line = JSON.stringify(obj) + "\n";
    const job = this.#writeChain.then(
      () =>
        new Promise((resolve, reject) => {
          if (this.#closed || this.#stream.destroyed) {
            reject(new Error("ACP 客户端已关闭"));
            return;
          }
          try {
            const ok = this.#stream.write(line);
            if (ok) {
              resolve();
              return;
            }
            const cleanup = () => {
              this.#drainWaiters.delete(onClosed);
              this.#stream.off?.("drain", onDrain);
              this.#stream.off?.("close", onClosed);
              this.#stream.off?.("error", onClosed);
            };
            const onDrain = () => {
              cleanup();
              resolve();
            };
            const onClosed = (err) => {
              cleanup();
              reject(err instanceof Error ? err : new Error("ACP 连接已关闭"));
            };
            this.#drainWaiters.add(onClosed);
            this.#stream.once("drain", onDrain);
            this.#stream.once("close", onClosed);
            this.#stream.once("error", onClosed);
          } catch (err) {
            reject(err);
          }
        }),
    );
    this.#writeChain = job.catch(() => {});
    return job;
  }

  request(method, params) {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      if (this.#closed) {
        reject(new Error("ACP 客户端已关闭"));
        return;
      }
      this.#pending.set(id, { resolve, reject });
      this.#send({ jsonrpc: "2.0", id, method, params }).catch((err) => {
        if (this.#pending.delete(id)) reject(err);
      });
    });
  }

  notify(method, params) {
    return this.#send({ jsonrpc: "2.0", method, params });
  }

  #handleIncoming(msg) {
    if (!msg || typeof msg !== "object") return;
    if (Object.hasOwn(msg, "id") && !Object.hasOwn(msg, "method")) {
      const waiter = this.#pending.get(msg.id);
      if (waiter) {
        this.#pending.delete(msg.id);
        if (msg.error) {
          const err = new Error(String(msg.error.message ?? "ACP 请求失败"));
          err.code = msg.error.code;
          err.data = msg.error.data;
          waiter.reject(err);
        } else {
          waiter.resolve(msg.result);
        }
      }
      return;
    }

    if (Object.hasOwn(msg, "id") && msg.method === "session/request_permission") {
      // 标准回执格式（M0 源码与实测确认）
      void this.#send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { outcome: { outcome: "selected", optionId: "allow-once" } },
      }).catch(() => {});
      return;
    }

    if (msg.method === "session/update" && msg.params) {
      this.#handleSessionUpdate(msg.params);
    }
  }

  #handleSessionUpdate(params) {
    const sid = params.sessionId;
    const turn = this.#activeTurns.get(sid);
    // Turn 级隔离：只消费当前活跃 turn 内的流式更新，防止观战插话污染进展槽
    if (!turn) return;
    const now = Date.now();
    const slot = this.#slots.get(sid) ?? {
      turnId: turn.turnId,
      startedAt: turn.startedAt,
      lastEventAt: now,
      currentAction: "running",
      recentActions: [],
      toolCalls: new Map(),
      contextTokens: undefined,
      lastText: "",
    };
    slot.lastEventAt = now;
    const upd = params.update ?? params;
    const kind = upd.sessionUpdate ?? upd.type;

    if (kind === "tool_call" || kind === "tool_call_update") {
      const callId = upd.toolCallId;
      const prevCall = callId ? slot.toolCalls.get(callId) : null;
      const incomingTitle = upd.title ?? upd.toolName ?? upd.name;
      const incomingTarget = summarizeToolTarget(upd);
      const toolName = incomingTitle ?? prevCall?.title ?? "tool";
      const target = incomingTarget || prevCall?.target || "";
      const status = upd.status ?? (kind === "tool_call" ? "running" : "ok");
      const entry = `${toolName}${target ? `: ${target}` : ""} (${status})`;
      slot.currentAction = entry;

      if (kind === "tool_call") {
        if (callId) {
          slot.toolCalls.set(callId, { title: toolName, target, entry });
        }
        slot.recentActions.push(entry);
        if (slot.recentActions.length > MAX_RECENT_ACTIONS) {
          slot.recentActions.shift();
        }
      } else {
        if (callId) {
          slot.toolCalls.set(callId, { title: toolName, target, entry });
        }
        const prevEntry = prevCall?.entry;
        const replaceIdx = prevEntry ? slot.recentActions.lastIndexOf(prevEntry) : -1;
        if (replaceIdx >= 0) {
          slot.recentActions[replaceIdx] = entry;
        } else if (!prevCall && slot.recentActions.length > 0 && !callId) {
          slot.recentActions[slot.recentActions.length - 1] = entry;
        } else {
          slot.recentActions.push(entry);
          if (slot.recentActions.length > MAX_RECENT_ACTIONS) {
            slot.recentActions.shift();
          }
        }
      }
    } else if (kind === "agent_message_chunk") {
      const chunkText = typeof upd.content?.text === "string"
        ? upd.content.text
        : typeof upd.text === "string"
          ? upd.text
          : "";
      if (chunkText) {
        slot.lastText = (slot.lastText + chunkText).slice(-400);
      }
    } else if (kind === "usage_update" || typeof upd.contextTokens === "number") {
      if (typeof upd.contextTokens === "number") slot.contextTokens = upd.contextTokens;
      else if (typeof upd.used === "number") slot.contextTokens = upd.used;
    }

    this.#slots.set(sid, slot);
    turn.onProgress?.({ sessionId: sid, slot: this.getProgress(sid) });
  }

  /**
   * 启动非阻塞成员回合，结算或连接中断时触发 onSettled。
   */
  startTurn(sessionId, promptText, { onProgress, onSettled } = {}) {
    const turnId = `${sessionId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    const startedAt = Date.now();
    this.#activeTurns.set(sessionId, { turnId, startedAt, onProgress });
    this.#slots.set(sessionId, {
      turnId,
      startedAt,
      lastEventAt: startedAt,
      currentAction: "prompted",
      recentActions: [],
      toolCalls: new Map(),
      contextTokens: undefined,
      lastText: "",
    });
    if (this.#slots.size > MAX_RETAINED_SLOTS) {
      for (const oldSid of this.#slots.keys()) {
        if (!this.#activeTurns.has(oldSid)) {
          this.#slots.delete(oldSid);
          if (this.#slots.size <= MAX_RETAINED_SLOTS) break;
        }
      }
    }

    const promptPromise = this.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: promptText }],
    });

    promptPromise.then(
      (res) => {
        const cur = this.#activeTurns.get(sessionId);
        if (cur?.turnId === turnId) this.#activeTurns.delete(sessionId);
        const slot = this.#slots.get(sessionId);
        onSettled?.({
          stopReason: res?.stopReason ?? "end_turn",
          ...(slot?.lastText ? { lastText: slot.lastText } : {}),
        });
      },
      (err) => {
        const cur = this.#activeTurns.get(sessionId);
        if (cur?.turnId === turnId) this.#activeTurns.delete(sessionId);
        const slot = this.#slots.get(sessionId);
        onSettled?.({
          stopReason: "error",
          error: String(err?.message ?? err),
          ...(slot?.lastText ? { lastText: slot.lastText } : {}),
        });
      },
    );
  }

  getProgress(sessionId) {
    const slot = this.#slots.get(sessionId);
    if (!slot) return null;
    const now = Date.now();
    return {
      sessionId,
      turnActive: this.#activeTurns.has(sessionId),
      elapsedSec: Math.max(0, Math.round((now - slot.startedAt) / 1000)),
      idleSec: Math.max(0, Math.round((now - slot.lastEventAt) / 1000)),
      idleMs: Math.max(0, now - slot.lastEventAt),
      currentAction: slot.currentAction,
      recentActions: [...slot.recentActions],
      ...(slot.contextTokens !== undefined ? { contextTokens: slot.contextTokens } : {}),
    };
  }

  close(reason = new Error("ACP 客户端已关闭")) {
    if (this.#closed) return;
    this.#closed = true;
    try { this.#decoder.end(); } catch {}
    for (const abortDrain of [...this.#drainWaiters]) {
      try { abortDrain(reason); } catch {}
    }
    this.#drainWaiters.clear();
    for (const [id, waiter] of this.#pending) {
      this.#pending.delete(id);
      waiter.reject(reason);
    }
    this.#activeTurns.clear();
    this.#slots.clear();
    for (const cb of this.#onCloseCallbacks) {
      try { cb(reason); } catch {}
    }
    this.#onCloseCallbacks.clear();
    if (!this.#stream.destroyed) {
      try { this.#stream.destroy(); } catch {}
    }
  }
}
