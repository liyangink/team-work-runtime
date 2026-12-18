import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import test from "node:test"

import {
  assertValidRunner,
  makeSessionKey,
  normalizeModelEntry,
  validateStationsConfig,
} from "../transport/runner.mjs"
import { AgyConvRunner } from "../transport/runners/agy-conv.mjs"
import { DshAcpRunner } from "../transport/runners/dsh-acp.mjs"
import { DshLocalRunner } from "../transport/runners/dsh-local.mjs"
import { createSidecarRpcClient } from "../transport/runners/sidecar-client.mjs"

function createMemoryAcpPair(onRequest) {
  const clientToServer = new PassThrough()
  const serverToClient = new PassThrough()
  const clientStream = new EventEmitter()
  clientStream.destroyed = false
  clientStream.write = (chunk) => clientToServer.write(chunk)
  clientStream.destroy = () => {
    if (clientStream.destroyed) return
    clientStream.destroyed = true
    clientToServer.end()
    serverToClient.end()
    clientStream.emit("close")
  }
  serverToClient.on("data", (d) => clientStream.emit("data", d))
  serverToClient.on("end", () => clientStream.emit("end"))

  let buf = ""
  clientToServer.setEncoding("utf8")
  clientToServer.on("data", (chunk) => {
    buf += chunk
    let nl
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      void Promise.resolve(onRequest(msg, (reply) => serverToClient.write(JSON.stringify(reply) + "\n")))
    }
  })

  return {
    stream: clientStream,
    sendNotification: (method, params) => serverToClient.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n"),
    close: () => clientStream.destroy(),
  }
}

test("runner.mjs：模型与工位校验（含 AGY 禁 effort 与 DSH 禁 agy）", () => {
  const okEntry = normalizeModelEntry({ provider: "provider-a", model: "claude-sonnet-4", effort: "high" })
  assert.equal(okEntry.family, "claude")
  assert.equal(okEntry.effort, "high")

  assert.throws(
    () => normalizeModelEntry({ provider: "agy", model: "gemini-2.5-pro", effort: "high" }),
    (e) => e.code === "AGY_EFFORT_UNSUPPORTED",
  )
  assert.throws(
    () => normalizeModelEntry({ provider: "agy", model: "gemini-2.5-pro" }, { forbidProviderAgy: true }),
    (e) => e.code === "PROVIDER_NAME_CONFLICT",
  )
  assert.throws(
    () => validateStationsConfig({ unknownStation: [{ provider: "p", model: "m" }] }),
    (e) => e.code === "CONFIG_CORRUPT",
  )
  assert.equal(makeSessionKey("DSH", "sess-1"), "dsh:sess-1")
  assert.throws(() => assertValidRunner({ id: "x", platform: "dsh" }), (e) => e.code === "INVALID_RUNNER")
})

test("DshAcpRunner：屏蔽 Lead 3 工具放行 tw-submit、读 stations、模型失败销毁空会话及回合结算", async () => {
  const recordedRequests = []
  let activePair = null
  let rejectModelSwitch = false

  const runner = new DshAcpRunner({
    connectStream: async () => {
      activePair = createMemoryAcpPair(async (msg, send) => {
        recordedRequests.push({ method: msg.method, params: msg.params })
        if (!Object.hasOwn(msg, "id")) return
        if (msg.method === "dsh/configure_connection") {
          send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })
        } else if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } })
        } else if (msg.method === "dsh/get_plugin_config") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              found: true,
              profile: "default",
              value: {
                stations: {
                  builder: [{ provider: "provider-a", model: "gpt-5-codex", effort: "medium" }],
                },
              },
            },
          })
        } else if (msg.method === "dsh/list_models") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: { models: [{ provider: "provider-a", model: "gpt-5-codex" }] },
          })
        } else if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp-s1" } })
        } else if (msg.method === "session/set_config_option") {
          if (rejectModelSwitch) {
            send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "model unavailable" } })
          } else {
            send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })
          }
        } else if (msg.method === "dsh/session_rename" || msg.method === "session/close") {
          send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })
        } else if (msg.method === "session/prompt") {
          activePair.sendNotification("session/update", {
            sessionId: msg.params.sessionId,
            update: { sessionUpdate: "agent_message_chunk", text: "完成交付" },
          })
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } })
        } else if (msg.method === "dsh/session_status") {
          send({ jsonrpc: "2.0", id: msg.id, result: { exists: true, running: false, lastReply: "完成交付" } })
        }
      })
      return activePair.stream
    },
  })

  try {
    const stationsRes = await runner.readStations()
    assert.equal(stationsRes.stations.builder[0].model, "gpt-5-codex")
    const cfgReq = recordedRequests.find((r) => r.method === "dsh/configure_connection")
    assert.deepEqual(cfgReq.params.denyTools, ["tw-board", "tw-unit", "tw-dispatch"])

    // 模型切换失败销毁空会话并返回 confirmedNotStarted: true
    rejectModelSwitch = true
    const rejRes = await runner.launch({
      mode: "new",
      attemptId: "att-1",
      projectRoot: "/tmp/proj",
      model: { provider: "provider-a", model: "missing-model" },
      title: "test",
      prompt: "do",
    })
    assert.equal(rejRes.outcome, "rejected")
    assert.equal(rejRes.confirmedNotStarted, true)
    assert.ok(recordedRequests.some((r) => r.method === "session/close"))

    // 正常启动与进度/结算
    rejectModelSwitch = false
    let boundRef = null
    let settledOutcome = null
    const settledDone = new Promise((r) => {
      void runner.launch({
        mode: "new",
        attemptId: "att-2",
        projectRoot: "/tmp/proj",
        model: { provider: "provider-a", model: "gpt-5-codex", effort: "medium" },
        title: "build",
        prompt: "implement",
        onBound: async (ref) => { boundRef = ref },
        onSettled: async (out) => {
          settledOutcome = out
          r()
        },
      }).then((acc) => {
        assert.equal(acc.outcome, "accepted")
        assert.equal(acc.sessionKey, "dsh:acp-s1")
      })
    })
    await settledDone
    assert.equal(boundRef.hostSessionId, "acp-s1")
    assert.equal(settledOutcome.stopReason, "end_turn")
    assert.equal(settledOutcome.lastText, "完成交付")

    // followup 严禁调 session/resume
    recordedRequests.length = 0
    const fuRes = await runner.launch({
      mode: "followup",
      attemptId: "att-3",
      sessionRef: boundRef,
      projectRoot: "/tmp/proj",
      prompt: "next turn",
    })
    assert.equal(fuRes.outcome, "accepted")
    assert.equal(recordedRequests.some((r) => r.method === "session/resume"), false)

    const obs = await runner.inspect(boundRef)
    assert.equal(obs.state, "stopped")
    const cancelRes = await runner.cancel(boundRef)
    assert.equal(cancelRes.state, "requested")
  } finally {
    runner.close()
    activePair?.close()
  }
})

test("AgyConvRunner：stations 校验、AGY_EFFORT_UNSUPPORTED、创建超时返回无键 unknown 及状态探查", async () => {
  let mockCreateDelay = false
  let mockSendTimeout = false
  let lastCreateParams = null
  let lastSendTurnParams = null
  const socketClient = createSidecarRpcClient({
    socketPath: "/tmp/fake.sock",
    connectFn: async () => {
      const sock = new EventEmitter()
      sock.destroyed = false
      sock.destroy = () => { sock.destroyed = true }
      sock.write = (line) => {
        const msg = JSON.parse(line.trim())
        if (msg.method === "agy/list_models") {
          sock.emit("data", JSON.stringify({ reqId: msg.reqId, ok: true, result: { models: ["gemini-2.5-pro", "claude-sonnet-4"] } }) + "\n")
        } else if (msg.method === "agy/create_session") {
          lastCreateParams = msg.params
          if (mockCreateDelay) return true // 触发请求超时 AGY_CREATE_UNKNOWN
          sock.emit("data", JSON.stringify({ reqId: msg.reqId, ok: true, result: { sessionId: "agy-conv-1" } }) + "\n")
        } else if (msg.method === "agy/send_turn") {
          lastSendTurnParams = msg.params
          if (mockSendTimeout) return true // 触发 AGY_SEND_UNKNOWN
          sock.emit("data", JSON.stringify({ reqId: msg.reqId, ok: true, result: { sessionId: msg.params.sessionId } }) + "\n")
        } else if (msg.method === "agy/session_status") {
          sock.emit("data", JSON.stringify({ reqId: msg.reqId, ok: true, result: { exists: true, runState: "RUN_STATE_RUNNING", stepCount: 1 } }) + "\n")
        }
        return true
      }
      return sock
    },
  })

  const badStationsRunner = new AgyConvRunner({
    sidecarClient: socketClient,
    readStationsFileFn: async () => "{ bad json",
  })
  await assert.rejects(() => badStationsRunner.readStations(), (e) => e.code === "AGY_CONFIG_CORRUPT")

  const agyRunner = new AgyConvRunner({
    sidecarClient: socketClient,
    createTimeoutMs: 40,
    sendTimeoutMs: 40,
    readStationsFileFn: async () => ({
      stations: {
        reviewer: [{ provider: "agy", model: "gemini-2.5-pro" }],
      },
    }),
  })
  const st = await agyRunner.readStations()
  assert.equal(st.stations.reviewer[0].provider, "agy")
  assert.equal(st.models.length, 2)

  // AGY 禁 effort
  const effRej = await agyRunner.launch({
    mode: "new",
    attemptId: "att-agy-1",
    projectRoot: "/tmp/p",
    leadContext: { conversationId: "lead-1" },
    model: { provider: "agy", model: "gemini-2.5-pro", effort: "high" },
    prompt: "x",
  })
  assert.equal(effRej.outcome, "rejected")
  assert.equal(effRej.confirmedNotStarted, true)
  assert.equal(effRej.code, "AGY_EFFORT_UNSUPPORTED")

  // 超时 AGY_CREATE_UNKNOWN -> 返回无 sessionKey 的 unknown
  mockCreateDelay = true
  const unkNew = await agyRunner.launch({
    mode: "new",
    attemptId: "att-agy-2",
    projectRoot: "/tmp/p",
    leadContext: { conversationId: "lead-1" },
    model: { provider: "agy", model: "gemini-2.5-pro" },
    prompt: "x",
  })
  assert.equal(unkNew.outcome, "unknown")
  assert.equal(unkNew.sessionKey, undefined)

  // 正常一步建会话并绑定回调（prompt/model 直传 create_session）；followup 续派超时返回原 sessionKey unknown
  mockCreateDelay = false
  let bound = null
  const accNew = await agyRunner.launch({
    mode: "new",
    attemptId: "att-agy-3",
    projectRoot: "/tmp/p",
    leadContext: { conversationId: "lead-1" },
    model: { provider: "agy", model: "gemini-2.5-pro" },
    prompt: "inspect code",
    onBound: async (ref) => { bound = ref },
  })
  assert.equal(accNew.outcome, "accepted")
  assert.equal(accNew.sessionKey, "agy:agy-conv-1")
  assert.equal(bound.sessionKey, "agy:agy-conv-1")
  assert.equal(lastCreateParams?.prompt, "inspect code")
  assert.equal(lastCreateParams?.model, "gemini-2.5-pro")
  assert.equal(lastSendTurnParams, null)

  mockSendTimeout = true
  const unkFu = await agyRunner.launch({
    mode: "followup",
    attemptId: "att-agy-4",
    sessionRef: bound,
    projectRoot: "/tmp/p",
    model: { provider: "agy", model: "gemini-2.5-pro" },
    prompt: "followup",
  })
  assert.equal(unkFu.outcome, "unknown")
  assert.equal(unkFu.sessionKey, "agy:agy-conv-1")
  assert.equal(lastSendTurnParams?.model, "gemini-2.5-pro")

  const obs = await agyRunner.inspect(bound)
  assert.equal(obs.state, "running")
  const cancelRes = await agyRunner.cancel(bound)
  assert.deepEqual(cancelRes, { state: "unsupported", hostStopRequired: true })
})

test("DshLocalRunner：精确模型解析防降级、provider 续聊标记预检、flush 校验与归属拦截", async () => {
  const liveSessions = new Map()
  let resolveMismatch = false
  let flushOk = true
  let activationPayload = null
  let providerOverride = null

  const runner = new DshLocalRunner({
    idGenerator: () => "sub-fixed-1",
    getHostContext: () => ({
      parentSessionId: "lead-parent",
      parentAgent: { id: "lead-parent" },
      readProfileStations: async () => ({
        profile: "p1",
        stations: { builder: [{ provider: "provider-a", model: "gpt-5-codex", effort: "high" }] },
      }),
      sessions: {
        get: (id) => liveSessions.get(id) ?? null,
        flush: async () => flushOk,
      },
      sessionPersistence: {
        stat: async (id) => (liveSessions.has(id) ? { header: liveSessions.get(id).header } : undefined),
      },
      llm: {
        resolveCallConfig: async (target) => {
          if (resolveMismatch) return { provider: target.provider, model: "other-fallback" }
          return target
        },
      },
      subagents: {
        resolveMaxDepth: () => 2,
        getProvider: () => (providerOverride === null ? { name: "spawn", continuable: true } : providerOverride),
        startActivation: async (payload) => {
          activationPayload = payload
          liveSessions.set(payload.childId, { header: { id: payload.childId, parentSession: "lead-parent" }, active: true })
          return { childId: payload.childId, messageId: "msg-1" }
        },
        sendMessage: async () => "msg-2",
      },
    }),
  })

  const st = await runner.readStations()
  assert.equal(st.stations.builder[0].effort, "high")

  // 模型不精确一致 -> zero-side-effect rejected
  resolveMismatch = true
  const rejModel = await runner.launch({
    mode: "new",
    attemptId: "att-l1",
    projectRoot: "/tmp/p",
    model: { provider: "provider-a", model: "gpt-5-codex", effort: "high" },
    prompt: "build it",
  })
  assert.equal(rejModel.outcome, "rejected")
  assert.equal(rejModel.confirmedNotStarted, true)
  assert.equal(liveSessions.size, 0)

  // provider 声明缺失 continuable 标记 -> 创建前拒绝（zero-side-effect）
  resolveMismatch = false
  providerOverride = { name: "spawn" }
  const rejProvider = await runner.launch({
    mode: "new",
    attemptId: "att-l1b",
    projectRoot: "/tmp/p",
    model: { provider: "provider-a", model: "gpt-5-codex", effort: "high" },
    prompt: "build it",
  })
  assert.equal(rejProvider.outcome, "rejected")
  assert.equal(rejProvider.confirmedNotStarted, true)
  assert.equal(rejProvider.error, "spawn 子代理 provider 不可用或不支持续聊")
  assert.equal(liveSessions.size, 0)

  // 仅保留旧 prepareContinuable 方法但 continuable: false -> 同口径拒绝（防契约回退）
  providerOverride = { name: "spawn", continuable: false, prepareContinuable: () => ({}) }
  const rejLegacyProvider = await runner.launch({
    mode: "new",
    attemptId: "att-l1d",
    projectRoot: "/tmp/p",
    model: { provider: "provider-a", model: "gpt-5-codex", effort: "high" },
    prompt: "build it",
  })
  assert.equal(rejLegacyProvider.outcome, "rejected")
  assert.equal(rejLegacyProvider.confirmedNotStarted, true)
  assert.equal(rejLegacyProvider.error, "spawn 子代理 provider 不可用或不支持续聊")
  assert.equal(liveSessions.size, 0)

  // provider 未注册（getProvider 返回 undefined）-> 同口径拒绝
  providerOverride = undefined
  const rejNoProvider = await runner.launch({
    mode: "new",
    attemptId: "att-l1c",
    projectRoot: "/tmp/p",
    model: { provider: "provider-a", model: "gpt-5-codex", effort: "high" },
    prompt: "build it",
  })
  assert.equal(rejNoProvider.outcome, "rejected")
  assert.equal(rejNoProvider.confirmedNotStarted, true)
  assert.equal(liveSessions.size, 0)
  providerOverride = null

  // flush 失败 -> unknown（不谎报 rejected）
  resolveMismatch = false
  flushOk = false
  const unkFlush = await runner.launch({
    mode: "new",
    attemptId: "att-l2",
    projectRoot: "/tmp/p",
    model: { provider: "provider-a", model: "gpt-5-codex", effort: "high" },
    prompt: "build it",
  })
  assert.equal(unkFlush.outcome, "unknown")
  assert.equal(unkFlush.sessionKey, "dsh:sub-fixed-1")

  // 正常启动校验 startActivation 参数
  liveSessions.clear()
  flushOk = true
  let bound = null
  const acc = await runner.launch({
    mode: "new",
    attemptId: "att-l3",
    projectRoot: "/tmp/p",
    model: { provider: "provider-a", model: "gpt-5-codex", effort: "high" },
    title: "build unit",
    prompt: "plain prompt without v3 header",
    onBound: async (ref) => { bound = ref },
  })
  assert.equal(acc.outcome, "accepted")
  assert.equal(activationPayload.delivery, "parent")
  assert.equal(activationPayload.agentOptions.reasoningEffort, "high")
  assert.equal("request" in activationPayload, false)
  assert.equal(bound.sessionKey, "dsh:sub-fixed-1")

  // 归属其他父会话的续派直接拒绝
  liveSessions.set("sub-foreign", { header: { id: "sub-foreign", parentSession: "other-lead" }, active: true })
  const fuForeign = await runner.launch({
    mode: "followup",
    attemptId: "att-l4",
    sessionRef: { sessionKey: "dsh:sub-foreign", hostSessionId: "sub-foreign" },
    projectRoot: "/tmp/p",
    prompt: "hi",
  })
  assert.equal(fuForeign.outcome, "rejected")
  assert.equal(fuForeign.confirmedNotStarted, true)

  const fuOk = await runner.launch({
    mode: "followup",
    attemptId: "att-l5",
    sessionRef: bound,
    projectRoot: "/tmp/p",
    prompt: "continue work",
  })
  assert.equal(fuOk.outcome, "accepted")
  assert.equal((await runner.inspect(bound)).state, "running")
  assert.deepEqual(await runner.cancel(bound), { state: "unsupported", hostStopRequired: true })
})

test("加固回归：normalizeSessionKey/modelSpecKey、AcpClient 断流保留与权限策略、Sidecar 严格校验", async () => {
  const { normalizeSessionKey, modelSpecKey } = await import("../transport/runner.mjs")
  const { AcpClient } = await import("../transport/runners/acp-client.mjs")

  assert.equal(normalizeSessionKey("  DSH:Sub-Key-1 "), "dsh:Sub-Key-1")
  assert.notEqual(
    modelSpecKey({ provider: "p", model: "m@high" }),
    modelSpecKey({ provider: "p", model: "m", effort: "high" }),
  )

  // AcpClient: close() 后仍保 lastText + transportLost，permission 拒绝无 allow 选项及非活跃会话
  const c2s = new PassThrough()
  const s2c = new PassThrough()
  const fakeStream = new EventEmitter()
  fakeStream.destroyed = false
  fakeStream.write = (c) => c2s.write(c)
  fakeStream.destroy = () => {
    fakeStream.destroyed = true
    c2s.end()
    s2c.end()
    fakeStream.emit("close")
  }
  s2c.on("data", (d) => fakeStream.emit("data", d))

  const sentToServer = []
  c2s.setEncoding("utf8")
  c2s.on("data", (chunk) => {
    for (const l of chunk.split("\n")) {
      if (l.trim()) sentToServer.push(JSON.parse(l.trim()))
    }
  })

  const acp = new AcpClient(fakeStream)
  let settleRes = null
  const settledP = new Promise((r) => {
    acp.startTurn("s-close-test", "hi", {
      onSettled: (out) => {
        settleRes = out
        r()
      },
    })
  })
  // 模拟流式 chunk、一个无 allow 的权限请求、一个非活跃会话的权限请求，然后直接断开连接
  s2c.write(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "s-close-test", update: { sessionUpdate: "agent_message_chunk", text: "半截结果" } },
    }) + "\n",
  )
  s2c.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 9001,
      method: "session/request_permission",
      params: { sessionId: "s-close-test", options: [{ optionId: "reject-only", kind: "reject_once" }] },
    }) + "\n",
  )
  s2c.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 9002,
      method: "session/request_permission",
      params: { sessionId: "other-inactive-sid", options: [{ optionId: "allow-once", kind: "allow_once" }] },
    }) + "\n",
  )
  await new Promise((r) => setTimeout(r, 20))
  const permReplies = sentToServer.filter((m) => m.id === 9001 || m.id === 9002)
  assert.equal(permReplies.find((m) => m.id === 9001).result.outcome.outcome, "cancelled")
  assert.equal(permReplies.find((m) => m.id === 9002).result.outcome.outcome, "cancelled")

  acp.close(new Error("EOF"))
  await settledP
  assert.equal(settleRes.confirmedStopped, false)
  assert.equal(settleRes.transportLost, true)
  assert.equal(settleRes.lastText, "半截结果")

  // SidecarClient: 缺失 reqId 与单包超限拦截
  const badIdClient = createSidecarRpcClient({
    socketPath: "/tmp/s.sock",
    maxFrameBytes: 64,
    connectFn: async () => {
      const sock = new EventEmitter()
      sock.destroyed = false
      sock.destroy = () => { sock.destroyed = true }
      sock.write = () => {
        sock.emit("data", JSON.stringify({ ok: true, result: { ok: 1 } }) + "\n")
        return true
      }
      return sock
    },
  })
  await assert.rejects(() => badIdClient.request("agy/list_models"), (e) => e.code === "RPC_REQID_MISMATCH")

  const oversizeClient = createSidecarRpcClient({
    socketPath: "/tmp/s.sock",
    maxFrameBytes: 32,
    connectFn: async () => {
      const sock = new EventEmitter()
      sock.destroyed = false
      sock.destroy = () => { sock.destroyed = true }
      sock.write = () => {
        sock.emit("data", JSON.stringify({ reqId: "x", ok: true, result: "0123456789012345678901234567890" }) + "\n")
        return true
      }
      return sock
    },
  })
  await assert.rejects(() => oversizeClient.request("agy/list_models"), (e) => e.code === "RPC_FRAME_TOO_LARGE")
})

test("加固回归：DshAcp/AgyConv/DshLocal 断连未知、顺序预绑定、结算 Promise 与严格取消分类", async () => {
  // 1. DshAcp: { exists: true } 判 unknown；readStations 断连转 DSH_OFFLINE；未配 stations 仍含 models；session/close 失败判 unknown
  let acpStage = "ok"
  const pairHolder = { pair: null }
  const dshAcp = new DshAcpRunner({
    connectStream: async () => {
      pairHolder.pair = createMemoryAcpPair((msg, send) => {
        if (!Object.hasOwn(msg, "id")) return
        if (msg.method === "dsh/configure_connection" || msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })
        } else if (msg.method === "dsh/get_plugin_config") {
          if (acpStage === "drop_config") {
            pairHolder.pair.close()
            return
          }
          send({ jsonrpc: "2.0", id: msg.id, result: { found: false, profile: "p0" } })
        } else if (msg.method === "dsh/list_models") {
          send({ jsonrpc: "2.0", id: msg.id, result: { models: [{ provider: "p", model: "m-online" }] } })
        } else if (msg.method === "dsh/session_status") {
          send({ jsonrpc: "2.0", id: msg.id, result: { exists: true } })
        } else if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp-close-fail" } })
        } else if (msg.method === "session/set_config_option") {
          send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "bad model" } })
        } else if (msg.method === "session/close") {
          send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "close failed" } })
        }
      })
      return pairHolder.pair.stream
    },
  })

  const unconfRes = await dshAcp.readStations()
  assert.deepEqual(unconfRes.stations, {})
  assert.equal(unconfRes.models[0].model, "m-online")
  assert.ok(unconfRes.warning)

  const unkLaunch = await dshAcp.launch({
    mode: "new",
    attemptId: "att-close-fail",
    projectRoot: "/tmp/p",
    model: { provider: "p", model: "bad" },
    prompt: "hi",
  })
  assert.equal(unkLaunch.outcome, "unknown")
  assert.equal(unkLaunch.confirmedNotStarted, undefined)
  assert.equal((await dshAcp.inspect({ hostSessionId: "x" })).state, "unknown")

  acpStage = "drop_config"
  await assert.rejects(() => dshAcp.readStations(), (e) => e.code === "DSH_OFFLINE")
  dshAcp.close()

  // 2. AgyConv: 拒绝非 agy provider；响应坏 JSON 返回 unknown；inspect({ exists: true }) 返回 unknown
  const badAgyClient = createSidecarRpcClient({
    socketPath: "/tmp/a.sock",
    connectFn: async () => {
      const sock = new EventEmitter()
      sock.destroyed = false
      sock.destroy = () => { sock.destroyed = true }
      sock.write = (line) => {
        const req = JSON.parse(line.trim())
        if (req.method === "agy/session_status") {
          sock.emit("data", JSON.stringify({ reqId: req.reqId, ok: true, result: { exists: true } }) + "\n")
        } else {
          sock.emit("data", "{broken-json\n")
        }
        return true
      }
      return sock
    },
  })
  const agy = new AgyConvRunner({ sidecarClient: badAgyClient })
  const wrongProv = await agy.launch({
    mode: "new",
    attemptId: "att-wrong-p",
    projectRoot: "/tmp/p",
    leadContext: { conversationId: "lead-1" },
    model: { provider: "other-prov", model: "gpt-5" },
    prompt: "x",
  })
  assert.equal(wrongProv.outcome, "rejected")
  assert.equal(wrongProv.confirmedNotStarted, true)
  assert.equal(wrongProv.code, "PROVIDER_MISMATCH")

  const unkJsonNew = await agy.launch({
    mode: "new",
    attemptId: "att-bad-json",
    projectRoot: "/tmp/p",
    leadContext: { conversationId: "lead-1" },
    model: { provider: "agy", model: "gemini-2.5-pro" },
    prompt: "x",
  })
  assert.equal(unkJsonNew.outcome, "unknown")
  assert.equal(unkJsonNew.sessionKey, undefined)
  assert.equal((await agy.inspect({ hostSessionId: "s1" })).state, "unknown")

  // 3. DshLocal: onBound 严守于 startActivation 之前；启动异常时仍在场返回 unknown；result Promise 触发 onSettled；cancel 仅真 stopped 才算停
  const order = []
  const localSess = new Map()
  let resolveActivation
  let throwOnStart = false
  let leaveSessionLive = false
  let cancelReply = { state: "requested", hostStopRequired: false }

  const dshLocal = new DshLocalRunner({
    idGenerator: () => "sub-ord-1",
    getHostContext: () => ({
      parentSessionId: "lead-1",
      parentAgent: { id: "lead-1" },
      readProfileStations: async () => ({ stations: null }),
      listHostModels: async () => [{ provider: "provider-a", model: "m-local" }],
      sessions: {
        get: (id) => localSess.get(id) ?? null,
        flush: async () => true,
      },
      sessionPersistence: {
        stat: async (id) => (localSess.has(id) ? { header: localSess.get(id).header } : undefined),
      },
      llm: { resolveCallConfig: async (t) => t },
      subagents: {
        resolveMaxDepth: () => 1,
        getProvider: () => ({ name: "spawn", continuable: true }),
        startActivation: async (payload) => {
          order.push("start")
          if (throwOnStart) {
            if (leaveSessionLive) {
              localSess.set(payload.childId, { header: { id: payload.childId, parentSession: "lead-1" }, active: true })
            }
            throw new Error("start threw")
          }
          localSess.set(payload.childId, { header: { id: payload.childId, parentSession: "lead-1" }, active: true })
          return {
            childId: payload.childId,
            messageId: "m1",
            result: new Promise((r) => { resolveActivation = r }),
          }
        },
        sendMessage: async () => "m2",
        cancel: async () => cancelReply,
      },
    }),
  })

  const localModelsOnly = await dshLocal.readStations()
  assert.equal(localModelsOnly.models[0].model, "m-local")

  let localSettled = null
  const accLocal = await dshLocal.launch({
    mode: "new",
    attemptId: "att-ord-1",
    projectRoot: "/tmp/p",
    model: { provider: "provider-a", model: "m-local" },
    prompt: "work",
    onBound: async () => { order.push("onBound") },
    onSettled: async (out) => { localSettled = out },
  })
  assert.equal(accLocal.outcome, "accepted")
  assert.deepEqual(order, ["onBound", "start"])
  // Promise 解析时若在场仍 active:true -> 传 stillRunning: true 绝不误判 confirmedStopped
  resolveActivation({ lastText: "done via promise" })
  await new Promise((r) => setTimeout(r, 15))
  assert.deepEqual(localSettled, { confirmedStopped: false, stillRunning: true, lastText: "done via promise" })

  // cancel 对 requested 严返 requested
  assert.deepEqual(await dshLocal.cancel(accLocal.session), { state: "requested", hostStopRequired: false })
  cancelReply = false
  assert.deepEqual(await dshLocal.cancel(accLocal.session), { state: "unknown", hostStopRequired: true })

  // startActivation 抛异常（即使探测一时查无）-> P0-02 一律返回带键 unknown
  localSess.clear()
  throwOnStart = true
  leaveSessionLive = false
  const unkErrStart = await dshLocal.launch({
    mode: "new",
    attemptId: "att-ord-2",
    projectRoot: "/tmp/p",
    model: { provider: "provider-a", model: "m-local" },
    prompt: "work",
  })
  assert.equal(unkErrStart.outcome, "unknown")
  assert.equal(unkErrStart.sessionKey, "dsh:sub-ord-1")
})

test("二轮边界反例：ACP 缺 result/永久授权/列表断连、AGY 两段建聊/矛盾状态、DSH-Local stat 重现与 flush 失败无未处理拒绝", async () => {
  const { AcpClient } = await import("../transport/runners/acp-client.mjs")

  // 1. ACP 缺 result 字段畸形包 & 欠 options/永久授权优先顺序
  const c2s = new PassThrough()
  const s2c = new PassThrough()
  const stream = new EventEmitter()
  stream.destroyed = false
  stream.write = (c) => c2s.write(c)
  stream.destroy = () => {
    stream.destroyed = true
    c2s.end()
    s2c.end()
    stream.emit("close")
  }
  s2c.on("data", (d) => stream.emit("data", d))

  const sent = []
  let activePromptId = null
  c2s.setEncoding("utf8")
  c2s.on("data", (chunk) => {
    for (const l of chunk.split("\n")) {
      if (!l.trim()) continue
      const msg = JSON.parse(l.trim())
      sent.push(msg)
      if (msg.method === "session/prompt") activePromptId = msg.id
    }
  })

  const acp = new AcpClient(stream)
  let acpSettled = null
  const acpDone = new Promise((r) => {
    acp.startTurn("sid-p", "hi", {
      onSettled: (out) => { acpSettled = out; r() },
    })
  })
  s2c.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 701,
      method: "session/request_permission",
      params: {
        sessionId: "sid-p",
        options: [
          { optionId: "always-opt", kind: "allow_always" },
          { optionId: "once-opt", kind: "allow_once" },
        ],
      },
    }) + "\n",
  )
  s2c.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 702,
      method: "session/request_permission",
      params: { sessionId: "sid-p" },
    }) + "\n",
  )
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(sent.find((m) => m.id === 701).result.outcome.optionId, "once-opt")
  assert.equal(sent.find((m) => m.id === 702).result.outcome.outcome, "cancelled")

  s2c.write(JSON.stringify({ jsonrpc: "2.0", id: activePromptId }) + "\n")
  await acpDone
  assert.equal(acpSettled.confirmedStopped, false)
  assert.equal(acpSettled.transportLost, true)
  acp.close()

  // 2. DshAcp: list_models 中途断连不可静默成功；init 超时判 rejected；onBound 清理失败带出 sessionKey
  let listDrop = true
  const pairRef = { p: null }
  const dshAcp = new DshAcpRunner({
    setupTimeoutMs: 30,
    connectStream: async () => {
      pairRef.p = createMemoryAcpPair((msg, send) => {
        if (!Object.hasOwn(msg, "id")) return
        if (msg.method === "dsh/configure_connection" || msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } })
        } else if (msg.method === "dsh/get_plugin_config") {
          send({ jsonrpc: "2.0", id: msg.id, result: { found: true, profile: "p", value: { stations: { builder: [{ provider: "p", model: "m" }] } } } })
        } else if (msg.method === "dsh/list_models") {
          if (listDrop) {
            pairRef.p.close()
            return
          }
          send({ jsonrpc: "2.0", id: msg.id, result: { models: [] } })
        } else if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp-keep-id" } })
        } else if (msg.method === "session/set_config_option") {
          send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })
        } else if (msg.method === "session/close") {
          send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "close err" } })
        }
      })
      return pairRef.p.stream
    },
  })
  await assert.rejects(() => dshAcp.readStations(), (e) => e.code === "DSH_OFFLINE")
  listDrop = false

  await assert.rejects(
    () =>
      dshAcp.launch({
        mode: "new",
        attemptId: "att-ob-err",
        projectRoot: "/tmp/p",
        model: { provider: "p", model: "m" },
        prompt: "hi",
        onBound: async () => { throw new Error("bind rejected") },
      }),
    (e) => e.cleanupFailed === true && e.sessionKey === "dsh:acp-keep-id",
  )

  const dshAcpTimeout = new DshAcpRunner({
    setupTimeoutMs: 25,
    connectStream: async () => createMemoryAcpPair((msg, send) => {
      if (msg.method === "dsh/configure_connection") send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })
    }).stream,
  })
  const initRej = await dshAcpTimeout.launch({
    mode: "new",
    attemptId: "att-init-to",
    projectRoot: "/tmp/p",
    model: { provider: "p", model: "m" },
    prompt: "hi",
  })
  assert.equal(initRej.outcome, "rejected")
  assert.equal(initRej.confirmedNotStarted, true)
  dshAcp.close()
  dshAcpTimeout.close()

  // 3. AgyConv: 一步 create_session 携带 prompt（不传 createOnly）并随后调 onBound，绝不冗余调 send_turn；矛盾状态判 unknown
  const agyTrace = []
  const agyClient = createSidecarRpcClient({
    socketPath: "/tmp/agy-2p.sock",
    connectFn: async () => {
      const sock = new EventEmitter()
      sock.destroyed = false
      sock.destroy = () => { sock.destroyed = true }
      sock.write = (line) => {
        const req = JSON.parse(line.trim())
        agyTrace.push({ method: req.method, params: req.params })
        if (req.method === "agy/create_session") {
          sock.emit("data", JSON.stringify({ reqId: req.reqId, ok: true, result: { sessionId: "agy-2p-1" } }) + "\n")
        } else if (req.method === "agy/send_turn") {
          sock.emit("data", JSON.stringify({ reqId: req.reqId, ok: true, result: { sessionId: "agy-2p-1" } }) + "\n")
        } else if (req.method === "agy/session_status") {
          sock.emit("data", JSON.stringify({ reqId: req.reqId, ok: true, result: { exists: true, running: true, runState: "RUN_STATE_IDLE" } }) + "\n")
        }
        return true
      }
      return sock
    },
  })
  const agy2p = new AgyConvRunner({ sidecarClient: agyClient })
  await assert.rejects(() =>
    agy2p.launch({
      mode: "new",
      attemptId: "att-2p",
      projectRoot: "/tmp/p",
      leadContext: { conversationId: "lead-2p" },
      model: { provider: "agy", model: "gemini-2.5-pro" },
      prompt: "secret task",
      onBound: async () => {
        agyTrace.push({ method: "onBound" })
        throw new Error("bind forbid")
      },
    }),
  )
  const createCall = agyTrace.find((x) => x.method === "agy/create_session")
  assert.equal(createCall.params.prompt, "secret task")
  assert.equal(Object.hasOwn(createCall.params, "createOnly"), false)
  assert.equal(agyTrace.some((x) => x.method === "agy/send_turn"), false)
  assert.equal((await agy2p.inspect({ hostSessionId: "agy-2p-1" })).state, "unknown")

  // 4. DshLocal: stat 异步期间转回在场必须复核返回 live；flush 失败早期退出时 completionPromise.reject 不触发 unhandledRejection；cancel 拒绝 none
  const locMap = new Map()
  let unhandledFired = false
  const onUnhandled = () => { unhandledFired = true }
  process.on("unhandledRejection", onUnhandled)
  try {
    let simulateAppearDuringStat = false
    const locToctou = new DshLocalRunner({
      idGenerator: () => "sub-toctou-1",
      getHostContext: () => ({
        parentSessionId: "lead-t",
        parentAgent: { id: "lead-t" },
        readProfileStations: async () => ({ stations: { builder: [{ provider: "p", model: "m" }] } }),
        sessions: {
          get: (id) => locMap.get(id) ?? null,
          flush: async () => false,
        },
        sessionPersistence: {
          stat: async (id) => {
            if (simulateAppearDuringStat) {
              locMap.set(id, { header: { id, parentSession: "lead-t" }, active: true })
              return { header: { id, parentSession: "lead-t" } }
            }
            return locMap.has(id) ? { header: locMap.get(id).header } : undefined
          },
        },
        llm: { resolveCallConfig: async (t) => t },
        subagents: {
          resolveMaxDepth: () => 1,
          getProvider: () => ({ name: "spawn", continuable: true }),
          startActivation: async (payload) => {
            locMap.set(payload.childId, { header: { id: payload.childId, parentSession: "lead-t" }, active: true })
            return {
              childId: payload.childId,
              messageId: "m-t",
              result: Promise.reject(new Error("async reject after flush fail")),
            }
          },
          cancel: async () => { throw new Error("should not call cancel on missing") },
        },
      }),
    })

    const flushFailRes = await locToctou.launch({
      mode: "new",
      attemptId: "att-flush-rej",
      projectRoot: "/tmp/p",
      model: { provider: "p", model: "m" },
      prompt: "work",
    })
    assert.equal(flushFailRes.outcome, "unknown")
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(unhandledFired, false, "flush 失败提前退出绝不可漏出未接管的 unhandledRejection")

    locMap.clear()
    simulateAppearDuringStat = true
    assert.equal((await locToctou.inspect({ hostSessionId: "sub-toctou-1" })).state, "running")
    locMap.clear()
    simulateAppearDuringStat = false
    assert.deepEqual(await locToctou.cancel({ hostSessionId: "sub-none-id" }), {
      state: "stopped",
      hostStopRequired: false,
      reason: "session_not_found",
    })
  } finally {
    process.off("unhandledRejection", onUnhandled)
  }
})

test("三轮清零反例：ACP stopReason 白名单、permission kind 优先级、dsh-local 矛盾态/ours/getHostContext、agy-conv 空计数", async () => {
  const { AcpClient } = await import("../transport/runners/acp-client.mjs")
  const { AgyConvRunner } = await import("../transport/runners/agy-conv.mjs")
  const { DshLocalRunner } = await import("../transport/runners/dsh-local.mjs")
  const { createSidecarRpcClient } = await import("../transport/runners/sidecar-client.mjs")

  // 1. ACP stopReason 仅认白名单，且先 trim().toLowerCase()：" error " 与 "running" 均必走 transportLost
  const c2s = new PassThrough()
  const s2c = new PassThrough()
  const fakeStream = new EventEmitter()
  fakeStream.destroyed = false
  fakeStream.write = (chunk) => c2s.write(chunk)
  fakeStream.destroy = () => {
    fakeStream.destroyed = true
    c2s.end()
    s2c.end()
    fakeStream.emit("close")
  }
  s2c.on("data", (d) => fakeStream.emit("data", d))
  const stopResults = [" error ", "running", "End_Turn"]
  let reqPermissionReply = null
  c2s.setEncoding("utf8")
  let reqBuf = ""
  c2s.on("data", (chunk) => {
    reqBuf += chunk
    let idx
    while ((idx = reqBuf.indexOf("\n")) !== -1) {
      const line = reqBuf.slice(0, idx).trim()
      reqBuf = reqBuf.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.method === "session/prompt") {
        const stopReason = stopResults.shift()
        if (stopReason === "End_Turn") {
          s2c.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 700,
              method: "session/request_permission",
              params: {
                sessionId: msg.params.sessionId,
                options: [
                  { kind: "allow_always", optionId: "allow-once" },
                  { kind: "allow_once", optionId: "real-once" },
                ],
              },
            }) + "\n",
          )
          s2c.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 701,
              method: "session/request_permission",
              params: {
                sessionId: msg.params.sessionId,
                options: [{ kind: "allow_once" }],
              },
            }) + "\n",
          )
        }
        setTimeout(() => {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason } }) + "\n")
        }, 5)
      } else if (msg.id === 700) {
        reqPermissionReply = msg.result
      } else if (msg.id === 701) {
        // 缺少非空 optionId 的项绝不选中，回落 cancelled
        assert.deepEqual(msg.result, { outcome: { outcome: "cancelled" } })
      }
    }
  })

  const acp = new AcpClient(fakeStream)
  const settleEvents = []
  await new Promise((resolve) => {
    acp.startTurn("s-1", "t1", {
      onSettled: (ev) => {
        settleEvents.push(ev)
        resolve()
      },
    })
  })
  assert.equal(settleEvents[0].confirmedStopped, false)
  assert.equal(settleEvents[0].transportLost, true)

  await new Promise((resolve) => {
    acp.startTurn("s-1", "t2", {
      onSettled: (ev) => {
        settleEvents.push(ev)
        resolve()
      },
    })
  })
  assert.equal(settleEvents[1].confirmedStopped, false)
  assert.equal(settleEvents[1].transportLost, true)

  await new Promise((resolve) => {
    acp.startTurn("s-1", "t3", {
      onSettled: (ev) => {
        settleEvents.push(ev)
        resolve()
      },
    })
  })
  assert.equal(settleEvents[2].confirmedStopped, true)
  assert.equal(settleEvents[2].stopReason, "end_turn")
  assert.deepEqual(reqPermissionReply, { outcome: { outcome: "selected", optionId: "real-once" } })
  acp.close()

  // 2. dsh-local getHostContext() 抛错返 rejected(confirmedNotStarted: true)，inspect 拦截矛盾态与缺停写证据的 ours
  const throwingLocal = new DshLocalRunner({
    getHostContext: async () => {
      throw new Error("context exploded")
    },
  })
  const ctxRej = await throwingLocal.launch({
    mode: "new",
    attemptId: "att-ctx-err",
    projectRoot: "/tmp/p",
    model: { provider: "provider-a", model: "m1" },
    prompt: "hello",
  })
  assert.equal(ctxRej.outcome, "rejected")
  assert.equal(ctxRej.confirmedNotStarted, true)

  let mockLive = null
  let mockHeader = null
  const inspectLocal = new DshLocalRunner({
    getHostContext: () => ({
      parentSessionId: "lead-x",
      sessions: { get: () => mockLive },
      sessionPersistence: { stat: async () => (mockHeader ? { header: mockHeader } : undefined) },
    }),
  })
  // live 矛盾态：{ active: true, status: "completed" } 与 { active: false, status: "running" } -> unknown
  mockLive = { header: { id: "c1", parentSession: "lead-x" }, active: true, status: "completed" }
  assert.equal((await inspectLocal.inspect({ hostSessionId: "c1" })).state, "unknown")
  mockLive = { header: { id: "c1", parentSession: "lead-x" }, active: false, status: "running" }
  assert.equal((await inspectLocal.inspect({ hostSessionId: "c1" })).state, "unknown")
  // 真实停写
  mockLive = { header: { id: "c1", parentSession: "lead-x" }, active: false, status: "completed" }
  assert.equal((await inspectLocal.inspect({ hostSessionId: "c1" })).state, "stopped")
  // ours 仅含归属字段无停写字段、或空白 endedAt、或任何持久化矛盾态 -> unknown；带明确停写状态 -> stopped
  mockLive = null
  mockHeader = { id: "c1", parentSession: "lead-x" }
  assert.equal((await inspectLocal.inspect({ hostSessionId: "c1" })).state, "unknown")
  mockHeader = { id: "c1", parentSession: "lead-x", endedAt: "   " }
  assert.equal((await inspectLocal.inspect({ hostSessionId: "c1" })).state, "unknown")
  mockHeader = { id: "c1", parentSession: "lead-x", active: true, status: "completed" }
  assert.equal((await inspectLocal.inspect({ hostSessionId: "c1" })).state, "unknown")
  mockHeader = { id: "c1", parentSession: "lead-x", active: false, status: "running" }
  assert.equal((await inspectLocal.inspect({ hostSessionId: "c1" })).state, "unknown")
  mockHeader = { id: "c1", parentSession: "lead-x", status: "running", endedAt: "2026-01-01T00:00:00Z" }
  assert.equal((await inspectLocal.inspect({ hostSessionId: "c1" })).state, "unknown")
  mockHeader = { id: "c1", parentSession: "lead-x", endedAt: "not-a-date" }
  assert.equal((await inspectLocal.inspect({ hostSessionId: "c1" })).state, "unknown")
  mockHeader = { id: "c1", parentSession: "lead-x", status: "completed" }
  assert.equal((await inspectLocal.inspect({ hostSessionId: "c1" })).state, "stopped")

  // P1-09: dsh-local 启动在途（onBound 后、startActivation 未落宿）期间调用 cancel 绝不返 stopped，并在创建返回后补调宿主 cancel
  let startGateResolve = null
  let subMidCreated = false
  let boundRefMid = null
  let postLaunchCancelCalled = null
  const launchingCancelRunner = new DshLocalRunner({
    idGenerator: () => "sub-mid-cancel",
    getHostContext: () => ({
      parentSessionId: "lead-mid",
      parentAgent: { id: "lead-mid" },
      readProfileStations: async () => ({ stations: { builder: [{ provider: "p", model: "m" }] } }),
      sessions: {
        get: (id) => (subMidCreated && id === "sub-mid-cancel" ? { header: { id, parentSession: "lead-mid" }, active: true } : null),
        flush: async () => true,
      },
      sessionPersistence: { stat: async () => undefined },
      llm: { resolveCallConfig: async (t) => t },
      subagents: {
        resolveMaxDepth: () => 1,
        getProvider: () => ({ name: "spawn", continuable: true }),
        startActivation: async (payload) => {
          await new Promise((r) => { startGateResolve = r })
          subMidCreated = true
          return { childId: payload.childId, messageId: "m-mid" }
        },
        cancel: async (cid) => {
          postLaunchCancelCalled = cid
          return { state: "requested" }
        },
      },
    }),
  })
  const midLaunchP = launchingCancelRunner.launch({
    mode: "new",
    attemptId: "att-mid",
    projectRoot: "/tmp/p",
    model: { provider: "p", model: "m" },
    prompt: "mid launch",
    onBound: async (ref) => { boundRefMid = ref },
  })
  while (!startGateResolve) await new Promise((r) => setTimeout(r, 2))
  assert.deepEqual(await launchingCancelRunner.inspect(boundRefMid), { state: "unknown" })
  assert.deepEqual(await launchingCancelRunner.cancel(boundRefMid), { state: "unknown", hostStopRequired: true })
  const resolveStartGate = startGateResolve
  startGateResolve = null
  resolveStartGate()
  await midLaunchP
  assert.equal(postLaunchCancelCalled, "sub-mid-cancel")

  // P0-01 补充 & P1-09: 启动在途取消后，若宿主返回错误 childId（如受管会话），绝不补调 cancelFn；且同步异常+result 拒绝无 unhandledRejection
  let misCancelCalls = 0
  let misStartGateResolve = null
  let misBoundRef = null
  let misMode = "mismatch"
  let unhandledCount2 = 0
  const onUnhandled2 = () => { unhandledCount2 += 1 }
  process.on("unhandledRejection", onUnhandled2)
  try {
    const misRunner = new DshLocalRunner({
      idGenerator: () => (misMode === "mismatch" ? "sub-mis-req" : "sub-sync-ex"),
      getHostContext: () => ({
        parentSessionId: "lead-mis",
        parentAgent: { id: "lead-mis" },
        readProfileStations: async () => ({ stations: { builder: [{ provider: "p", model: "m" }] } }),
        sessions: {
          get: (id) => (id === "sub-sync-ex" && misStartGateResolve === "done" ? { header: { id, parentSession: "lead-mis" }, active: true } : null),
          flush: async () => true,
        },
        sessionPersistence: { stat: async () => undefined },
        llm: { resolveCallConfig: async (t) => t },
        subagents: {
          resolveMaxDepth: () => 1,
          getProvider: () => ({ name: "spawn", continuable: true }),
          startActivation: async (payload) => {
            await new Promise((r) => { misStartGateResolve = r })
            if (misMode === "mismatch") {
              return { childId: "managed-other-id", messageId: "m-mis" }
            }
            return { childId: payload.childId, messageId: "m-ex", result: Promise.reject(new Error("async result rejected")) }
          },
          cancel: () => {
            misCancelCalls += 1
            if (misMode === "sync-throw") throw new Error("sync cancel explosion")
            return Promise.resolve({ state: "requested" })
          },
        },
      }),
    })
    const pMis = misRunner.launch({
      mode: "new",
      attemptId: "att-mis",
      projectRoot: "/tmp/p",
      model: { provider: "p", model: "m" },
      prompt: "mis",
      onBound: async (ref) => { misBoundRef = ref },
    })
    while (typeof misStartGateResolve !== "function") await new Promise((r) => setTimeout(r, 2))
    await misRunner.cancel(misBoundRef)
    const relMis = misStartGateResolve
    misStartGateResolve = "done"
    relMis()
    const misOut = await pMis
    assert.equal(misOut.outcome, "unknown")
    assert.equal(misCancelCalls, 0, "返回不匹配 ID 绝不可对错误返回的受管/其他会话调用 cancel")

    misMode = "sync-throw"
    misStartGateResolve = null
    const pEx = misRunner.launch({
      mode: "new",
      attemptId: "att-ex",
      projectRoot: "/tmp/p",
      model: { provider: "p", model: "m" },
      prompt: "sync-ex",
      onBound: async (ref) => { misBoundRef = ref },
    })
    while (typeof misStartGateResolve !== "function") await new Promise((r) => setTimeout(r, 2))
    await misRunner.cancel(misBoundRef)
    const relEx = misStartGateResolve
    misStartGateResolve = "done"
    relEx()
    const exOut = await pEx
    assert.equal(exOut.outcome, "accepted")
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(unhandledCount2, 0, "补取消同步抛错与 result 拒绝绝不可引发 unhandledRejection 或中断 launch")
  } finally {
    process.off("unhandledRejection", onUnhandled2)
  }

  // 2b. P2-02: ACP 权限禁止 allow_invalid 与 kind:false 回退
  const c2s2 = new PassThrough()
  const s2c2 = new PassThrough()
  const fakeStream2 = new EventEmitter()
  fakeStream2.destroyed = false
  fakeStream2.write = (c) => c2s2.write(c)
  fakeStream2.destroy = () => {
    fakeStream2.destroyed = true
    c2s2.end()
    s2c2.end()
  }
  s2c2.on("data", (d) => fakeStream2.emit("data", d))
  const permReplies = []
  c2s2.setEncoding("utf8")
  let pBuf = ""
  c2s2.on("data", (chunk) => {
    pBuf += chunk
    let idx
    while ((idx = pBuf.indexOf("\n")) !== -1) {
      const line = pBuf.slice(0, idx).trim()
      pBuf = pBuf.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.method === "session/prompt") {
        s2c2.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 801,
            method: "session/request_permission",
            params: { sessionId: msg.params.sessionId, options: [{ kind: "allow_invalid", optionId: "x1" }] },
          }) + "\n",
        )
        s2c2.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 802,
            method: "session/request_permission",
            params: { sessionId: msg.params.sessionId, options: [{ kind: false, optionId: "allow-once" }] },
          }) + "\n",
        )
        setTimeout(() => s2c2.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }) + "\n"), 5)
      } else if (msg.id === 801 || msg.id === 802) {
        permReplies.push(msg.result)
      }
    }
  })
  const acpStrict = new AcpClient(fakeStream2)
  await new Promise((r) => acpStrict.startTurn("s-strict", "p", { onSettled: r }))
  assert.deepEqual(permReplies, [{ outcome: { outcome: "cancelled" } }, { outcome: { outcome: "cancelled" } }])
  acpStrict.close()

  // 2c. P1-15: dsh-local completionPromise 结束但状态为 unknown 时显式携带未确认停写 error；reject+running 透传原错误
  const dshLiveMap = new Map()
  const dshOutcomeEvents = []
  const dshP15 = new DshLocalRunner({
    idGenerator: (() => {
      let n = 0
      return () => `sub-p15-${++n}`
    })(),
    getHostContext: () => ({
      parentSessionId: "lead-p15",
      parentAgent: { id: "lead-p15" },
      readProfileStations: async () => ({ stations: { builder: [{ provider: "p", model: "m" }] } }),
      sessions: {
        get: (id) => dshLiveMap.get(id) ?? null,
        flush: async () => true,
      },
      sessionPersistence: {
        stat: async (id) => (dshLiveMap.has(id) ? { header: dshLiveMap.get(id).header } : undefined),
      },
      llm: { resolveCallConfig: async (t) => t },
      subagents: {
        resolveMaxDepth: () => 1,
        getProvider: () => ({ name: "spawn", continuable: true }),
        startActivation: async (payload) => {
          if (JSON.stringify(payload.prompt).includes("resolve-unknown")) {
            dshLiveMap.set(payload.childId, { header: { id: payload.childId, parentSession: "lead-p15" }, active: true, status: "completed" })
            return { childId: payload.childId, messageId: "m1", result: Promise.resolve({ lastText: "done?" }) }
          }
          dshLiveMap.set(payload.childId, { header: { id: payload.childId, parentSession: "lead-p15" }, active: true })
          return { childId: payload.childId, messageId: "m2", result: Promise.reject(new Error("boom before stop")) }
        },
      },
    }),
  })
  await new Promise((r) => {
    void dshP15.launch({
      mode: "new",
      attemptId: "att-u1",
      projectRoot: "/tmp/p",
      model: { provider: "p", model: "m" },
      prompt: "resolve-unknown",
      onSettled: (ev) => {
        dshOutcomeEvents.push(ev)
        r()
      },
    })
  })
  assert.equal(dshOutcomeEvents[0].confirmedStopped, false)
  assert.equal(dshOutcomeEvents[0].transportLost, true)
  assert.ok(dshOutcomeEvents[0].error)

  await new Promise((r) => {
    void dshP15.launch({
      mode: "new",
      attemptId: "att-u2",
      projectRoot: "/tmp/p",
      model: { provider: "p", model: "m" },
      prompt: "reject-still-running",
      onSettled: (ev) => {
        dshOutcomeEvents.push(ev)
        r()
      },
    })
  })
  assert.equal(dshOutcomeEvents[1].stillRunning, true)
  assert.equal(dshOutcomeEvents[1].error, "boom before stop")

  // 3. agy-conv 缺失 runState 仅 running:false 返 unknown；带 RUN_STATE_IDLE 且 null/空串计数绝不转成 0
  let agyStatusResp = { exists: true, running: false, stepCount: null, assistantCount: "" }
  const agyNullClient = createSidecarRpcClient({
    socketPath: "/tmp/agy-null.sock",
    connectFn: async () => {
      const sock = new EventEmitter()
      sock.destroyed = false
      sock.destroy = () => { sock.destroyed = true }
      sock.write = (line) => {
        const req = JSON.parse(line.trim())
        sock.emit(
          "data",
          JSON.stringify({
            reqId: req.reqId,
            ok: true,
            result: agyStatusResp,
          }) + "\n",
        )
        return true
      }
      return sock
    },
  })
  const agyNullRunner = new AgyConvRunner({ sidecarClient: agyNullClient })
  const obsMissingRunState = await agyNullRunner.inspect({ hostSessionId: "agy-n1" })
  assert.equal(obsMissingRunState.state, "unknown")

  agyStatusResp = { exists: true, runState: "RUN_STATE_IDLE", running: false, stepCount: null, assistantCount: "" }
  const obsNull = await agyNullRunner.inspect({ hostSessionId: "agy-n1" })
  assert.equal(obsNull.state, "stopped")
  assert.equal(obsNull.stepCount, undefined)
  assert.equal(obsNull.assistantCount, undefined)
})

test("v4.1 收敛：DshAcpRunner close 后禁建新 Socket 与 AgyConvRunner error 态识别", async () => {
  // 1. DshAcpRunner close() 置 #closing，阻止孤儿 inspect() 重连；readStations() 可恢复
  let connectCount = 0
  const acpRunner = new DshAcpRunner({
    connectStream: async () => {
      connectCount += 1
      const pair = createMemoryAcpPair((msg, send) => {
        if (!Object.hasOwn(msg, "id")) return
        if (msg.method === "dsh/configure_connection" || msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })
        } else if (msg.method === "dsh/session_status") {
          send({ jsonrpc: "2.0", id: msg.id, result: { exists: true, running: true } })
        } else if (msg.method === "dsh/get_plugin_config") {
          send({ jsonrpc: "2.0", id: msg.id, result: { found: false, profile: "p" } })
        } else if (msg.method === "dsh/list_models") {
          send({ jsonrpc: "2.0", id: msg.id, result: { models: [] } })
        }
      })
      return pair.stream
    },
  })

  const beforeCloseObs = await acpRunner.inspect({ hostSessionId: "s-1" })
  assert.equal(beforeCloseObs.state, "running")
  assert.equal(connectCount, 1)

  acpRunner.close()
  const afterCloseObs = await acpRunner.inspect({ hostSessionId: "s-1" })
  assert.deepEqual(afterCloseObs, { state: "unknown" })
  assert.equal(connectCount, 1, "close() 期间 inspect() 严禁新建 Socket 重连")

  await acpRunner.readStations()
  assert.equal(connectCount, 2, "readStations() 应重置 #closing 并允许重新建连")
  const afterReopenObs = await acpRunner.inspect({ hostSessionId: "s-1" })
  assert.equal(afterReopenObs.state, "running")
  acpRunner.close()

  // 1b. DshAcpRunner 在连接建立/握手异步窗口并发 close()，必须立即销毁流与客户端且不残留受管连接
  let releaseConnect
  let connectEnteredResolve
  const connectEntered = new Promise((r) => { connectEnteredResolve = r })
  let createdPair = null
  const raceRunner = new DshAcpRunner({
    connectStream: async () => {
      connectEnteredResolve()
      await new Promise((r) => { releaseConnect = r })
      createdPair = createMemoryAcpPair(() => {})
      return createdPair.stream
    },
  })
  const pendingRead = raceRunner.readStations()
  await connectEntered
  raceRunner.close()
  releaseConnect()
  await assert.rejects(() => pendingRead, (e) => e.code === "DSH_OFFLINE")
  assert.equal(raceRunner.socketPath, null)
  assert.equal(createdPair.stream.destroyed, true, "连接建立期间并发 close() 必须立即销毁底层流，绝不泄漏")

  // 2. AgyConvRunner：failed:true / status:"error" 识别为 state:"error"，未知/缺失 runState 保持 unknown
  let agyStatusPayload = { exists: true, failed: true, error: "quota exceeded" }
  const agyErrClient = createSidecarRpcClient({
    socketPath: "/tmp/agy-err-state.sock",
    connectFn: async () => {
      const sock = new EventEmitter()
      sock.destroyed = false
      sock.destroy = () => { sock.destroyed = true }
      sock.write = (line) => {
        const req = JSON.parse(line.trim())
        sock.emit("data", JSON.stringify({ reqId: req.reqId, ok: true, result: agyStatusPayload }) + "\n")
        return true
      }
      return sock
    },
  })
  const agyRunner = new AgyConvRunner({ sidecarClient: agyErrClient })

  const obsFailed = await agyRunner.inspect({ hostSessionId: "agy-e1" })
  assert.equal(obsFailed.state, "error")
  assert.equal(obsFailed.error, "quota exceeded")

  agyStatusPayload = { exists: true, status: "error", error: "sidecar failure" }
  const obsStatusErr = await agyRunner.inspect({ hostSessionId: "agy-e2" })
  assert.equal(obsStatusErr.state, "error")
  assert.equal(obsStatusErr.error, "sidecar failure")

  agyStatusPayload = { exists: true, failed: true, running: true }
  assert.equal((await agyRunner.inspect({ hostSessionId: "agy-e3" })).state, "unknown")

  agyStatusPayload = { exists: true, runState: "RUN_STATE_UNSPECIFIED" }
  const obsUnknownEnum = await agyRunner.inspect({ hostSessionId: "agy-e4" })
  assert.equal(obsUnknownEnum.state, "unknown")
  assert.equal(obsUnknownEnum.runState, "RUN_STATE_UNSPECIFIED")

  agyStatusPayload = { exists: true }
  assert.equal((await agyRunner.inspect({ hostSessionId: "agy-e5" })).state, "unknown")
})


