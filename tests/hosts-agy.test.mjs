import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { createAgyConfigStore, resolveRuntimeSettingsPath } from "../hosts/agy/config-store.mjs"
import { readConversationId } from "../hosts/agy/conv-map.mjs"
import { computeCallerBindKey, createMemberRegistry } from "../hosts/agy/member-registry.mjs"
import {
  createAgyRpcHandlers,
  createBucketedSender,
  createMembersApiHandler,
  createMemberStreamApiHandler,
  formatWakeMessage,
} from "../hosts/agy/sidecars/twr-wakeup/index.mjs"
import { createWakeNotifier } from "../hosts/agy/notifier.mjs"
import { AgyConvRunner } from "../transport/runners/agy-conv.mjs"
import { mutateTask } from "../runtime/store.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const HOOK_SCRIPT_PATH = path.resolve(__dirname, "../hosts/agy/hooks/record-conv.mjs")

async function withTempHome(fn) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-hosts-agy-"))
  const home = path.join(root, "home")
  await fsp.mkdir(home, { recursive: true })
  const env = {
    HOME: home,
    TWR_AGY_STATIONS_PATH: path.join(home, ".team-work", "agy-stations.json"),
    TWR_RUNTIME_SETTINGS_PATH: path.join(home, ".team-work", "mcp", "runtime-settings.json"),
    TWR_CONV_MAP_PATH: path.join(home, ".team-work", "agy-conv-map.json"),
    TWR_MEMBER_CONVS_PATH: path.join(home, ".team-work", "mcp", "member-convs.json"),
    TWR_DIRECT_CALL_BIND_PATH: path.join(home, ".team-work", "mcp", "direct-call-bind.json"),
    TWR_PANEL_STATE_PATH: path.join(home, ".team-work", "mcp", "twr-panel-state.json"),
  }
  try {
    return await fn({ root, home, env })
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
}

function runHookProcess(stdinPayload, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK_SCRIPT_PATH], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    })
    let out = ""
    let err = ""
    child.stdout.on("data", (d) => { out += d.toString("utf8") })
    child.stderr.on("data", (d) => { err += d.toString("utf8") })
    child.on("error", reject)
    child.on("close", (code) => {
      resolve({ code, out: out.trim(), err })
    })
    child.stdin.end(JSON.stringify(stdinPayload))
  })
}

test("hosts/agy/config-store 校验证明：禁非 agy、禁 effort、禁越界 logDir、损坏保护与 runtime-settings 同步", async () => {
  await withTempHome(async ({ home, env }) => {
    const store = createAgyConfigStore({ env })

    await assert.rejects(
      store.save({
        schema: "twr/v4-host-config",
        stations: { builder: { provider: "deepseek", model: "deepseek-chat" } },
      }),
      (err) => err?.code === "AGY_CONFIG_INVALID",
    )

    await assert.rejects(
      store.save({
        schema: "twr/v4-host-config",
        stations: { builder: { provider: "agy", model: "claude-sonnet-4-6", effort: "high" } },
      }),
      (err) => err?.code === "AGY_EFFORT_UNSUPPORTED",
    )

    await assert.rejects(
      store.save({
        schema: "twr/v4-host-config",
        stations: {},
        runtime: { logDir: "/etc/evil-logs" },
      }),
      (err) => err?.code === "INVALID_LOG_DIR",
    )

    const saved = await store.save({
      schema: "twr/v4-host-config",
      stations: {
        scout: { provider: "agy", model: "gemini-3.1-pro-low" },
        reviewer: { provider: "agy", model: "claude-sonnet-4-6" },
      },
      runtime: {
        logDir: path.join(home, ".team-work", "custom-logs"),
        logLevel: "debug",
        stallThresholdMs: 120000,
      },
    })
    assert.equal(saved.ok, true)
    assert.equal(saved.config.stations.scout[0].provider, "agy")
    assert.equal(store.getAgyNotStartedMs(), 180_000)

    const runtimeSettings = JSON.parse(await fsp.readFile(resolveRuntimeSettingsPath(env), "utf8"))
    assert.equal(runtimeSettings.logLevel, "debug")

    // agyNotStartedTimeoutMs 校验区间 [15_000, 600_000] 有限整数及旧配置向后兼容
    for (const badVal of [14_999, 600_001, 180_000.5, true, "not-num"]) {
      await assert.rejects(
        store.save({
          schema: "twr/v4-host-config",
          stations: {},
          runtime: { agyNotStartedTimeoutMs: badVal },
        }),
        (err) => err?.code === "AGY_CONFIG_INVALID",
      )
    }
    const savedNotStarted = await store.save({
      schema: "twr/v4-host-config",
      stations: {},
      runtime: { agyNotStartedTimeoutMs: 45_000 },
    })
    assert.equal(savedNotStarted.ok, true)
    assert.equal(store.getAgyNotStartedMs(), 45_000)
    assert.equal(store.getRuntimeSettings().agyNotStartedTimeoutMs, 45_000)

    // 缺失 agyNotStartedTimeoutMs 的旧配置文件加载完全兼容并回落 180_000
    await fsp.writeFile(
      store.configPath,
      JSON.stringify({ schema: "twr/v4-host-config", stations: {}, runtime: { logLevel: "info", stallThresholdMs: 300_000 } }),
      "utf8",
    )
    store.reload()
    assert.equal(store.getState().corrupt, null)
    assert.equal(store.getAgyNotStartedMs(), 180_000)

    // 破坏原配置后默认禁止覆盖，传 forceOverwrite: true 才允许覆盖
    await fsp.writeFile(store.configPath, "{ corrupt-json", "utf8")
    await assert.rejects(
      store.save({ schema: "twr/v4-host-config", stations: {} }),
      (err) => err?.code === "CONFIG_CORRUPT",
    )
    const recovered = await store.save({ schema: "twr/v4-host-config", stations: {} }, { forceOverwrite: true })
    assert.equal(recovered.ok, true)
  })
})

test("hosts/agy/hooks/record-conv 子进程实测：Lead 写入映射与绑定、成员仅放行 tw-submit/tw-board 其余 Fail-Closed deny", async () => {
  await withTempHome(async ({ root, env }) => {
    const projectRoot = path.join(root, "repo")
    await fsp.mkdir(projectRoot, { recursive: true })
    const registry = createMemberRegistry({ env })

    // 1. Lead 调用 tw-dispatch 写 agy-conv-map.json
    const leadHook = await runHookProcess(
      {
        conversationId: "lead-conv-a",
        toolCall: {
          name: "call_mcp_tool",
          args: JSON.stringify({
            ToolName: "tw-dispatch",
            Arguments: { projectRoot, taskId: "task-99", action: "run", unitId: "u1" },
          }),
        },
      },
      env,
    )
    assert.equal(leadHook.code, 0)
    assert.equal(JSON.parse(leadHook.out).decision, "allow")
    const mapped = await readConversationId({ projectRoot, taskId: "task-99", mapPath: env.TWR_CONV_MAP_PATH })
    assert.equal(mapped, "lead-conv-a")

    // 2. 登记受控成员后，成员调 tw-unit / agent-dispatch / agent-status / tw-app-config 必须返回 decision: "deny"
    await registry.registerMemberSession({
      mode: "managed",
      sessionKey: "agy:member-conv-b",
      hostSessionId: "member-conv-b",
      attemptId: "att-99",
      taskId: "task-99",
    })

    for (const forbidden of ["tw-unit", "tw-dispatch", "agent-dispatch", "agent-status", "tw-app-config"]) {
      const res = await runHookProcess(
        {
          conversationId: "member-conv-b",
          toolCall: { name: forbidden, args: { projectRoot, taskId: "task-99" } },
        },
        env,
      )
      assert.equal(JSON.parse(res.out).decision, "deny", `成员调 ${forbidden} 必须被 deny`)
    }

    // 3. 成员调 tw-board 与 tw-submit 放行，且 tw-submit 写入 direct-call-bind.json 供 MCP 消费
    const boardRes = await runHookProcess(
      {
        conversationId: "member-conv-b",
        toolCall: { name: "tw-board", args: { projectRoot, taskId: "task-99" } },
      },
      env,
    )
    assert.equal(JSON.parse(boardRes.out).decision, "allow")

    const submitArgs = {
      projectRoot,
      taskId: "task-99",
      unitId: "u1",
      status: "completed",
      summary: "ok",
    }
    const submitRes = await runHookProcess(
      {
        conversationId: "member-conv-b",
        toolCall: { name: "tw-submit", args: submitArgs },
      },
      env,
    )
    assert.equal(JSON.parse(submitRes.out).decision, "allow")

    const consumed = await registry.consumeCallerBindingRecord("tw-submit", submitArgs)
    assert.equal(consumed?.conversationId, "member-conv-b")
    assert.equal(consumed?.attemptId, "att-99")

    // 4. 成员调 tw-board 后绝不能覆写 agy-conv-map.json 中的 Lead 路由；缺 conversationId 时按轻量放行且不写入路由或绑定
    const stillLead = await readConversationId({ projectRoot, taskId: "task-99", mapPath: env.TWR_CONV_MAP_PATH })
    assert.equal(stillLead, "lead-conv-a")

    const noConvHook = await runHookProcess(
      {
        toolCall: { name: "tw-dispatch", args: { projectRoot, taskId: "task-no-conv", action: "run", unitId: "u1" } },
      },
      env,
    )
    assert.equal(JSON.parse(noConvHook.out).decision, "allow")
    assert.equal(await readConversationId({ projectRoot, taskId: "task-no-conv", mapPath: env.TWR_CONV_MAP_PATH, env: {} }), undefined)

    // 5. 受管成员缺少 attemptId 调 tw-submit 仍严格 deny；member-convs.json 损坏时读表 Fail-Open 放行
    await registry.registerMemberSession({
      mode: "managed",
      sessionKey: "agy:member-no-att",
      hostSessionId: "member-no-att",
      taskId: "task-99",
    })
    const noAttSubmitHook = await runHookProcess(
      {
        conversationId: "member-no-att",
        toolCall: { name: "tw-submit", args: submitArgs },
      },
      env,
    )
    assert.equal(JSON.parse(noAttSubmitHook.out).decision, "deny")

    await fsp.writeFile(registry.memberConvsPath, "{ corrupt-hook-convs", "utf8")
    const corruptHookAllow = await runHookProcess(
      {
        conversationId: "lead-conv-a",
        toolCall: { name: "tw-unit", args: { projectRoot, taskId: "task-99", action: "add" } },
      },
      env,
    )
    assert.equal(JSON.parse(corruptHookAllow.out).decision, "allow")
  })
})

test("hosts/agy Sidecar: createOnly=true、5 种 v4 唤醒事件格式化及面板读 v4 看板摘要", async () => {
  await withTempHome(async ({ root, env }) => {
    // 1. agy/create_session 支持 createOnly: true 省略 prompt，普通模式仍拒空 prompt
    const capturedRequests = []
    const rpc = createAgyRpcHandlers({
      env,
      convRpcFn: async (method, body) => {
        capturedRequests.push({ method, body })
        if (method === "GetConversation") {
          return { ok: true, json: { conversation: { metadata: { projectId: "proj-1" } } } }
        }
        if (method === "CreateConversation") {
          return { ok: true, json: { conversation: { id: "new-conv-1" } } }
        }
        if (method === "UpdateConversation") {
          return { ok: true, json: {} }
        }
        return { ok: true, json: {} }
      },
    })

    const createdEmpty = await rpc["agy/create_session"]({
      leadConversationId: "lead-1",
      model: "gemini-3.1-pro-high",
      createOnly: true,
      title: "scout-1",
    })
    assert.equal(createdEmpty.sessionId, "new-conv-1")
    const createBody = capturedRequests.find((r) => r.method === "CreateConversation").body
    assert.equal(Object.hasOwn(createBody, "prompt"), false)

    await assert.rejects(
      rpc["agy/create_session"]({
        leadConversationId: "lead-1",
        model: "gemini-3.1-pro-high",
      }),
      (err) => err?.code === "INVALID_PARAMS",
    )

    // 2. formatWakeMessage 覆盖 5 种 v4 事件且无旧 tw status / tw-progress 残留
    for (const ev of [
      { event: "twr-attempt-settled", projectRoot: "/tmp/p", taskId: "t1", attemptId: "att-1", role: "owner", unitId: "u1", status: "settled", submitted: true },
      { event: "twr-attempt-unobserved", projectRoot: "/tmp/p", taskId: "t1", attemptId: "att-2", role: "owner", unitId: "u1" },
      { event: "twr-attempt-stalled", projectRoot: "/tmp/p", taskId: "t1", attemptId: "att-3", sessionKey: "agy:c1", idleSec: 605 },
      { event: "agent-batch-settled", projectRoot: "/tmp/p", batchId: "b1", results: [{ platform: "agy", sessionKey: "agy:c2", status: "done" }] },
      { event: "agent-batch-stalled", projectRoot: "/tmp/p", batchId: "b1", platform: "agy", sessionKey: "agy:c2", idleSec: 605 },
    ]) {
      const msg = formatWakeMessage(ev)
      assert.ok(msg.title && msg.content)
      assert.doesNotMatch(msg.content, /tw status|tw-progress/)
    }

    // 3. 面板 API handler 读取 twr-panel-state.json 并投影真实 v4 task.json 摘要
    const projRoot = path.join(root, "panel-proj")
    await fsp.mkdir(projRoot, { recursive: true })
    await mutateTask(
      projRoot,
      "task-panel",
      (t) => {
        t.units.u1 = { id: "u1", title: "测试包", kind: "code", status: "running", writeScope: ["src/"], dependsOn: [] }
        return { result: t }
      },
      { createIfMissing: true, title: "面板测试任务" },
    )

    const registry = createMemberRegistry({ env })
    await registry.upsertPanelSession({
      sessionId: "sess-1",
      sessionKey: "agy:sess-1",
      platform: "agy",
      mode: "managed",
      status: "running",
      projectRoot: projRoot,
      taskId: "task-panel",
      unitId: "u1",
      station: "builder",
      role: "owner",
      leadConversationId: "lead-panel",
      startedAt: new Date().toISOString(),
    })

    const membersHandler = createMembersApiHandler({ env })
    const panelRes = await membersHandler({ conversationId: "lead-panel" })
    assert.equal(panelRes.ok, true)
    assert.equal(panelRes.members.length, 1)
    assert.equal(panelRes.members[0].taskId, "task-panel")
    assert.equal(panelRes.members[0].mode, "managed")
    assert.equal(panelRes.members[0].taskSummary.totalUnits, 1)

    // 4. Sidecar agy/session_status 缺省/未知 runState 不得假定 IDLE，串联 AgyConvRunner 必须返 unknown
    const statusUnknownRpc = createAgyRpcHandlers({
      env,
      convRpcFn: async (method) => {
        if (method === "GetConversation") return { ok: true, json: { conversation: { state: {} } } }
        return { ok: true, json: {} }
      },
    })
    const unknownClient = {
      request: (m, p) => statusUnknownRpc[m](p),
    }
    const runnerUnknown = new AgyConvRunner({ sidecarClient: unknownClient })
    const obsUnknown = await runnerUnknown.inspect({ hostSessionId: "s-unknown-1" })
    assert.equal(obsUnknown.state, "unknown")

    // 5. createBucketedSender 发送失败不产生 unhandledRejection
    let unhandledCount = 0
    const onUnhandled = () => { unhandledCount += 1 }
    process.once("unhandledRejection", onUnhandled)
    const sender = createBucketedSender({
      execFileFn: async () => { throw new Error("send failed") },
      env: { ...env, ANTIGRAVITY_AGENTAPI_EXE: "/nonexistent/agentapi" },
    })
    await assert.rejects(sender.send({ conversationId: "conv-err", title: "t", content: "c" }), /send failed/)
    await new Promise((r) => setTimeout(r, 20))
    process.off("unhandledRejection", onUnhandled)
    assert.equal(unhandledCount, 0)

    // 6. DSH 观测流写读端联调 & Notifier 脱敏 lastText
    await registry.upsertPanelSession({
      sessionId: "dsh-sess-1",
      sessionKey: "dsh:dsh-sess-1",
      platform: "dsh",
      mode: "managed",
      status: "running",
      projectRoot: projRoot,
      taskId: "task-panel",
      unitId: "u1",
      station: "builder",
      role: "owner",
      leadConversationId: "lead-panel",
      startedAt: new Date().toISOString(),
    })
    await registry.appendStreamEvent("dsh-sess-1", { kind: "tool_call", callId: "c1", name: "grep", input: "Authorization: Bearer secret-123" })
    // 跨分片 JSON 敏感键值不得拼接还原
    await registry.appendStreamEvent("dsh-sess-1", { kind: "assistant", text: '{"api_key":"sk-frag-' })
    await registry.appendStreamEvent("dsh-sess-1", { kind: "assistant", text: '99999"} ok' })
    const streamHandler = createMemberStreamApiHandler({ env })
    const streamRes = await streamHandler({ conversationId: "lead-panel", sessionId: "dsh-sess-1" })
    assert.equal(streamRes.ok, true)
    assert.equal(streamRes.events.length, 2)
    assert.match(streamRes.events[0].input, /\[REDACTED\]/)
    assert.doesNotMatch(streamRes.events[0].input, /secret-123/)
    assert.doesNotMatch(streamRes.events[1].text, /sk-frag-|99999/)

    let deliveredWakeJson = null
    const notifier = createWakeNotifier({
      connectStream: async () => {
        const { PassThrough } = await import("node:stream")
        const s = new PassThrough()
        s.on("data", (d) => {
          for (const line of d.toString("utf8").split("\n").filter(Boolean)) {
            const msg = JSON.parse(line)
            if (msg.event) {
              deliveredWakeJson = msg
              s.write(JSON.stringify({ ack: true }) + "\n")
            }
          }
        })
        return s
      },
    })
    await notifier.notify({
      event: "agent-batch-settled",
      batchId: "b1",
      results: [{ platform: "agy", sessionKey: "agy:s1", status: "done", lastText: 'Bearer topsecret-999 {"api_key":"sk-json-999"}' }],
    })
    assert.doesNotMatch(deliveredWakeJson.results[0].lastText, /topsecret-999|sk-json-999/)

    // 7. 仅凭 env.HOME（不显式传 mapPath/socketPath）读写 conv-map、notifier 与 sidecar-client 路径一致，且 2 MiB 上限绝不超写
    const { writeConversationId: writeConvByEnv, readConversationId: readConvByEnv } = await import("../hosts/agy/conv-map.mjs")
    const { defaultWakeSocketPath: wakePathByEnv } = await import("../hosts/agy/notifier.mjs")
    const { defaultRpcSocketPath: rpcPathByEnv } = await import("../transport/runners/sidecar-client.mjs")
    const isolatedEnv = { HOME: path.join(root, "iso-home") }
    await fsp.mkdir(isolatedEnv.HOME, { recursive: true })
    await writeConvByEnv({ projectRoot: projRoot, taskId: "t-iso", conversationId: "lead-iso-1", env: isolatedEnv })
    assert.equal(await readConvByEnv({ projectRoot: projRoot, taskId: "t-iso", env: isolatedEnv }), "lead-iso-1")
    assert.ok(wakePathByEnv(isolatedEnv).startsWith(isolatedEnv.HOME))
    assert.ok(rpcPathByEnv(isolatedEnv).startsWith(isolatedEnv.HOME))

    const streamCapFile = path.join(registry.streamsDir, "cap-sess.jsonl")
    const hugeChunk = "z".repeat(4000)
    await fsp.writeFile(streamCapFile, `${JSON.stringify({ kind: "assistant", text: hugeChunk })}\n`.repeat(520), { mode: 0o600 })
    const registryPeer = createMemberRegistry({ env })
    const [w1, w2] = await Promise.all([
      registry.appendStreamEvent("cap-sess", { kind: "assistant", text: hugeChunk }),
      registryPeer.appendStreamEvent("cap-sess", { kind: "assistant", text: hugeChunk }),
    ])
    assert.equal(w1, false)
    assert.equal(w2, false)
    const statCap = await fsp.stat(streamCapFile)
    assert.ok(statCap.size <= 2 * 1024 * 1024, `观测流文件不可超 2 MiB，实际 ${statCap.size}`)
  })
})

test("member-registry 安全加固：跨 TTL 复用防错配、字节级流式边界脱敏、内部记录严校验与 2 MiB 临界并发写 + hook 豁免", async () => {
  await withTempHome(async ({ root, env }) => {
    const registry = createMemberRegistry({ env })

    // 1. 跨 TTL 过期后 B 复用同载荷 -> 延迟 A 消费抛 AMBIGUOUS_CALL_BINDING
    const sameArgs = { projectRoot: root, taskId: "t-exp-reuse", unitId: "u1", status: "completed", summary: "same" }
    const t0 = 1_700_100_000_000
    await registry.recordCallerBinding("conv-A", "tw-submit", sameArgs, { attemptId: "att-A", now: t0, ttlMs: 30_000 })
    // t0 + 40s 时 conv-A 已过期超过 30s，B 以相同参数登记，随后若再触发消费必拒绝猜测
    await registry.recordCallerBinding("conv-B", "tw-submit", sameArgs, { attemptId: "att-B", now: t0 + 40_000, ttlMs: 30_000 })
    await assert.rejects(
      () => registry.consumeCallerBindingRecord("tw-submit", sameArgs, { now: t0 + 41_000, ttlMs: 30_000 }),
      (e) => e?.code === "AMBIGUOUS_CALL_BINDING",
    )

    // 2. 3 组跨分片流式脱敏（直接读原始 .jsonl 磁盘字节断言零明文泄漏）
    // (a) JSON 键名腰斩
    await registry.appendStreamEvent("split-json-key", { kind: "assistant", text: '{"api_' })
    await registry.appendStreamEvent("split-json-key", { kind: "assistant", text: 'key":"sk-split-key-999"} tail' })
    await registry.flushStreams()
    const rawSplitKey = await fsp.readFile(path.join(registry.streamsDir, "split-json-key.jsonl"), "utf8")
    assert.match(rawSplitKey, /\[REDACTED\]/)
    assert.doesNotMatch(rawSplitKey, /sk-split-key-999/)

    // (b) Bearer 词与值腰斩
    await registry.appendStreamEvent("split-bearer", { kind: "assistant", text: "Authorization: Bear" })
    await registry.appendStreamEvent("split-bearer", { kind: "assistant", text: "er tok-part1" })
    await registry.appendStreamEvent("split-bearer", { kind: "assistant", text: "part2 done" })
    await registry.flushStreams()
    const rawBearer = await fsp.readFile(path.join(registry.streamsDir, "split-bearer.jsonl"), "utf8")
    assert.match(rawBearer, /\[REDACTED\]/)
    assert.doesNotMatch(rawBearer, /tok-part1|part2/)

    // (c) 中间穿插 tool_call / thought / usage 后继续输出敏感值
    await registry.appendStreamEvent("interleave-kind", { kind: "assistant", text: "Bearer tokA-" })
    await registry.appendStreamEvent("interleave-kind", { kind: "tool_call", callId: "tc1", name: "ls", input: "src" })
    await registry.appendStreamEvent("interleave-kind", { kind: "thought", text: '{"secret":"thought-sec-111"}' })
    await registry.appendStreamEvent("interleave-kind", { kind: "usage", used: 1200, size: 8000 })
    await registry.appendStreamEvent("interleave-kind", { kind: "assistant", text: "restA next" })
    await registry.flushStreams()
    const rawInterleave = await fsp.readFile(path.join(registry.streamsDir, "interleave-kind.jsonl"), "utf8")
    assert.match(rawInterleave, /\[REDACTED\]/)
    assert.doesNotMatch(rawInterleave, /tokA-|restA|thought-sec-111/)

    // 3. member-convs.json 局部坏条目在锁内备份隔离并完整保留健康受管成员记录；顶层损坏备份重建
    const strictReg = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(root, "strict-members.json") } })
    await strictReg.registerMemberSession({ mode: "managed", sessionKey: "agy:healthy-1", hostSessionId: "healthy-1", platform: "agy", attemptId: "att-h1" })
    await strictReg.registerMemberSession({ mode: "managed", sessionKey: "agy:ok-1", hostSessionId: "ok-1", platform: "agy" })
    const parsedStrict = JSON.parse(await fsp.readFile(strictReg.memberConvsPath, "utf8"))
    delete parsedStrict.members["agy:ok-1"].updatedAt
    await fsp.writeFile(strictReg.memberConvsPath, JSON.stringify(parsedStrict), "utf8")
    // 无锁读取触发锁内双检备份并仅隔离坏条目，保留健康成员
    const [rLookupHealthy, rLookupBad, rRegNew] = await Promise.all([
      strictReg.lookupMemberByConvId("healthy-1"),
      strictReg.lookupMemberByConvId("ok-1"),
      strictReg.registerMemberSession({ mode: "direct", sessionKey: "agy:ok-2", hostSessionId: "ok-2", platform: "agy" }),
    ])
    assert.equal(rLookupHealthy?.sessionKey, "agy:healthy-1")
    assert.equal(rLookupHealthy?.attemptId, "att-h1")
    assert.equal(rLookupBad, null)
    assert.equal(rRegNew, true)
    assert.equal((await strictReg.lookupMemberByConvId("healthy-1"))?.attemptId, "att-h1")
    assert.equal((await strictReg.lookupMemberByConvId("ok-2"))?.sessionKey, "agy:ok-2")
    const rootFiles = await fsp.readdir(root)
    assert.ok(rootFiles.some((f) => f.startsWith("strict-members.json.corrupt-")))

    // 4. 两独立实例在文件剩余约 800B 临界点并发写入，严守 2 MiB 硬上限且恰有一方写入成功
    const edgeFile = path.join(registry.streamsDir, "edge-cap.jsonl")
    await fsp.mkdir(registry.streamsDir, { recursive: true })
    const padSize = 2 * 1024 * 1024 - 800
    const lineTemplate = `${JSON.stringify({ kind: "assistant", text: "a".repeat(1000) })}\n`
    const countLines = Math.floor(padSize / Buffer.byteLength(lineTemplate, "utf8"))
    let initialBytes = lineTemplate.repeat(countLines)
    const diff = padSize - Buffer.byteLength(initialBytes, "utf8")
    if (diff > 50) {
      initialBytes += `${JSON.stringify({ kind: "assistant", text: "b".repeat(diff - 35) })}\n`
    }
    await fsp.writeFile(edgeFile, initialBytes, { mode: 0o600 })
    const peerA = createMemberRegistry({ env })
    const peerB = createMemberRegistry({ env })
    const [rEdgeA, rEdgeB] = await Promise.all([
      peerA.appendStreamEvent("edge-cap", { kind: "assistant", text: "x".repeat(450) }),
      peerB.appendStreamEvent("edge-cap", { kind: "assistant", text: "y".repeat(450) }),
    ])
    await Promise.all([peerA.flushStreams(), peerB.flushStreams()])
    assert.equal(Number(rEdgeA === true) + Number(rEdgeB === true), 1, "剩余约 800B 时两个 450B+ 元数据载荷须恰有一条成功、一条截断拒写")
    const edgeStat = await fsp.stat(edgeFile)
    assert.ok(edgeStat.size <= 2 * 1024 * 1024, `临界并发写不得突破 2 MiB 上限，实际 ${edgeStat.size}`)

    // 4.5 P0-5 全切点（含逐 1 字符切分与转义引号/连续反斜杠）脱敏且 flushStreams() 不丢正常前后文 + direct-call-bind.json 损坏 Fail-Closed + P1-4 注册表口径统一
    const matrixCases = [
      { name: "json-key", input: 'prefix {"api_key":"sk-split-999"} suffix', secretRe: /sk-split-999/, keepBefore: "prefix", keepAfter: "suffix", expectedJoined: 'prefix {"api_key":"[REDACTED]"} suffix' },
      { name: "json-escaped-quote", input: 'prefix {"api_key":"sk-a\\"b\\\\"} suffix', secretRe: /sk-a|b\\/, keepBefore: "prefix", keepAfter: "suffix", expectedJoined: 'prefix {"api_key":"[REDACTED]"} suffix' },
      { name: "json-triple-bs-quote", input: 'prefix {"api_key":"sk-\\\\\\"c"} suffix', secretRe: /sk-|\\+"c/, keepBefore: "prefix", keepAfter: "suffix", expectedJoined: 'prefix {"api_key":"[REDACTED]"} suffix' },
      { name: "auth-bearer", input: "head Authorization: Bearer tok-xyz-789 tail", secretRe: /tok-xyz-789/, keepBefore: "head", keepAfter: "tail", expectedJoinedRe: /^head (?:Authorization: )?\[REDACTED\] tail$/ },
      { name: "kv-bearer", input: "intro Bearer sec-abc-123 outro", secretRe: /sec-abc-123/, keepBefore: "intro", keepAfter: "outro" },
    ]
    for (const mc of matrixCases) {
      for (let split = 1; split < mc.input.length; split += 1) {
        const sid = `cut-${mc.name}-${split}`
        await registry.appendStreamEvent(sid, { kind: "assistant", text: mc.input.slice(0, split) })
        await registry.appendStreamEvent(sid, { kind: "assistant", text: mc.input.slice(split) })
        await registry.flushStreams()
        const rawBytes = await fsp.readFile(path.join(registry.streamsDir, `${sid}.jsonl`), "utf8")
        assert.doesNotMatch(rawBytes, mc.secretRe, `${sid}: 切点 ${split} 不得泄漏明文`)
        assert.match(rawBytes, /\[REDACTED\]/)
        const joined = rawBytes.trim().split("\n").map((l) => JSON.parse(l).text ?? "").join("")
        assert.doesNotMatch(joined, mc.secretRe, `${sid}: 重拼 joined 不得含敏感明文片段`)
        if (mc.expectedJoined) {
          assert.equal(joined, mc.expectedJoined, `${sid}: 重拼 joined 必须精确还原前后缀与 JSON 闭合并脱敏`)
        }
        if (mc.expectedJoinedRe) {
          assert.match(joined, mc.expectedJoinedRe, `${sid}: 重拼 joined 必须符合合法脱敏格式`)
        }
        assert.ok(joined.includes(mc.keepBefore) && joined.includes(mc.keepAfter), `${sid}: flush 后正常前后文必须完整保留，实际 "${joined}"`)
      }
      // 逐 1 字符流式切分
      const charSid = `char1-${mc.name}`
      for (const ch of mc.input) {
        await registry.appendStreamEvent(charSid, { kind: "assistant", text: ch })
      }
      await registry.flushStreams()
      const charRaw = await fsp.readFile(path.join(registry.streamsDir, `${charSid}.jsonl`), "utf8")
      assert.doesNotMatch(charRaw, mc.secretRe)
      assert.match(charRaw, /\[REDACTED\]/)
      const charJoined = charRaw.trim().split("\n").map((l) => JSON.parse(l).text ?? "").join("")
      assert.doesNotMatch(charJoined, mc.secretRe, `${charSid}: 逐字重拼 charJoined 不得含敏感明文片段`)
      if (mc.expectedJoined) {
        assert.equal(charJoined, mc.expectedJoined, `${charSid}: 逐字重拼 charJoined 必须精确还原`)
      }
      if (mc.expectedJoinedRe) {
        assert.match(charJoined, mc.expectedJoinedRe, `${charSid}: 逐字重拼 charJoined 必须符合合法脱敏格式`)
      }
      assert.ok(charJoined.includes(mc.keepBefore) && charJoined.includes(mc.keepAfter), `${charSid}: 逐字流 flush 后不得丢正常文本，实际 "${charJoined}"`)
    }

    // flush-only 尾部暂存文本不得丢失（如单字符后缀被 holdback 后随 flush 吐出）
    await registry.appendStreamEvent("flush-tail-only", { kind: "assistant", text: "hello " })
    await registry.appendStreamEvent("flush-tail-only", { kind: "assistant", text: "a" })
    await registry.flushStreams()
    const tailJoined = (await fsp.readFile(path.join(registry.streamsDir, "flush-tail-only.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).text ?? "")
      .join("")
    assert.equal(tailJoined, "hello a")

    const corruptBindReg = createMemberRegistry({ env: { ...env, TWR_DIRECT_CALL_BIND_PATH: path.join(root, "corrupt-bind.json") } })
    await fsp.writeFile(corruptBindReg.directCallBindPath, "{ broken bind json", "utf8")
    assert.equal(await corruptBindReg.consumeCallerBindingRecord("tw-submit", { projectRoot: root, taskId: "t" }), null)
    assert.ok((await fsp.readdir(root)).some((f) => f.startsWith("corrupt-bind.json.corrupt-")))
    assert.equal(await corruptBindReg.recordCallerBinding("c-x", "tw-submit", { projectRoot: root, taskId: "t" }), true)
    assert.equal((await corruptBindReg.consumeCallerBindingRecord("tw-submit", { projectRoot: root, taskId: "t" }))?.conversationId, "c-x")
    // 内层 queues / taintedKeys 非法结构备份隔离后继续，不触发 CALL_BIND_CORRUPT 全局硬阻断
    await fsp.writeFile(corruptBindReg.directCallBindPath, JSON.stringify({ schemaVersion: 2, queues: { k1: [{ conversationId: "", ts: 1 }] } }), "utf8")
    assert.equal(await corruptBindReg.consumeCallerBindingRecord("tw-submit", { projectRoot: root, taskId: "t" }), null)
    await fsp.writeFile(corruptBindReg.directCallBindPath, JSON.stringify({ schemaVersion: 2, queues: {}, taintedKeys: { k1: { reason: "r", ts: "bad" } } }), "utf8")
    assert.equal(await corruptBindReg.recordCallerBinding("c-x2", "tw-submit", { projectRoot: root, taskId: "t" }), true)
    assert.equal((await corruptBindReg.consumeCallerBindingRecord("tw-submit", { projectRoot: root, taskId: "t" }))?.conversationId, "c-x2")

    // P1-4 补强：非法 turnSeq（0 / 小数）、无冒号键与 sessionKey 冲突、非字符串 expectedAttemptId 全部显式拦截（坏记录在读时备份隔离，写入仍严拦）
    const p14Reg = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(root, "p14-members.json") } })
    await assert.rejects(
      () => p14Reg.registerMemberSession({ mode: "direct", sessionKey: "agy:ts-bad0", hostSessionId: "ts-bad0", turnSeq: 0 }),
      (e) => e?.code === "INVALID_PARAMS",
    )
    await assert.rejects(
      () => p14Reg.registerMemberSession({ mode: "direct", sessionKey: "agy:ts-badf", hostSessionId: "ts-badf", turnSeq: 1.5 }),
      (e) => e?.code === "INVALID_PARAMS",
    )
    const noColonReg = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(root, "nocolon-convs.json") } })
    await fsp.writeFile(
      noColonReg.memberConvsPath,
      JSON.stringify({ schemaVersion: 2, members: { "raw-a": { sessionKey: "raw-b", mode: "direct", active: true, updatedAt: Date.now() } } }),
      "utf8",
    )
    assert.equal(await noColonReg.lookupSessionRecord("raw-a"), null)
    await p14Reg.registerMemberSession({ mode: "managed", sessionKey: "dsh:exp-str", hostSessionId: "exp-str", platform: "dsh", attemptId: "att-exp" })
    assert.equal(await p14Reg.markMemberSessionSettled("dsh:exp-str", { expectedAttemptId: 123 }), false)
    assert.equal((await p14Reg.lookupSessionRecord("dsh:exp-str")).active, true)

    // P1-4 补强（反例）：非法 sessionKey 类型、hostSessionId 跨身份、跨平台同名 ID 矛盾条目在读时被备份隔离（且保留同文件健康条目），写入仍同源拒写且不改磁盘原文件
    for (const [label, badRecord] of [
      ["non-str-sk", { sessionKey: 123, hostSessionId: "b", mode: "managed", updatedAt: Date.now() }],
      ["missing-sk-diff-host", { hostSessionId: "b", mode: "managed", updatedAt: Date.now() }],
      ["same-sk-diff-host", { sessionKey: "dsh:a", hostSessionId: "b", mode: "managed", updatedAt: Date.now() }],
      ["cross-plat-host", { sessionKey: "dsh:a", platform: "dsh", hostSessionId: "agy:a", mode: "direct", active: true, turnSeq: 1, updatedAt: Date.now() }],
      ["cross-plat-conv", { sessionKey: "dsh:a", platform: "dsh", conversationId: "agy:a", mode: "direct", active: true, turnSeq: 1, updatedAt: Date.now() }],
    ]) {
      const badFileReg = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(root, `p14-bad-${label}.json`) } })
      await fsp.writeFile(
        badFileReg.memberConvsPath,
        JSON.stringify({
          schemaVersion: 2,
          members: {
            "dsh:a": badRecord,
            "agy:keep-ok": { sessionKey: "agy:keep-ok", hostSessionId: "keep-ok", platform: "agy", mode: "managed", active: true, updatedAt: Date.now() },
          },
        }),
        "utf8",
      )
      assert.equal(await badFileReg.lookupSessionRecord("dsh:a"), null)
      assert.equal((await badFileReg.lookupSessionRecord("agy:keep-ok"))?.sessionKey, "agy:keep-ok")
    }
    const beforeP14Bytes = await fsp.readFile(p14Reg.memberConvsPath, "utf8")
    for (const badWrite of [
      { mode: "direct", sessionKey: "dsh:a", hostSessionId: "agy:a", platform: "dsh" },
      { mode: "direct", sessionKey: "dsh:a", hostSessionId: "a", platform: "agy" },
      { mode: "direct", sessionKey: "x", hostSessionId: "a", platform: "dsh" },
      { mode: "direct", sessionKey: 123, hostSessionId: "a", platform: "dsh" },
    ]) {
      await assert.rejects(
        () => p14Reg.registerMemberSession(badWrite),
        (e) => e?.code === "INVALID_PARAMS",
      )
    }
    assert.equal(await fsp.readFile(p14Reg.memberConvsPath, "utf8"), beforeP14Bytes, "非法 registerMemberSession 拒写后绝不可更改磁盘原文件")

    // 省略 platform 登记或磁盘缺少 platform 字段时，跨平台完整键查询不得误命中
    await p14Reg.registerMemberSession({ mode: "direct", sessionKey: "dsh:only-dsh", hostSessionId: "only-dsh" })
    assert.equal(await p14Reg.lookupSessionRecord("agy:only-dsh"), null)
    assert.equal((await p14Reg.lookupSessionRecord("dsh:only-dsh"))?.sessionKey, "dsh:only-dsh")
    const legacyNoPlatReg = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(root, "legacy-no-plat.json") } })
    await fsp.writeFile(
      legacyNoPlatReg.memberConvsPath,
      JSON.stringify({ schemaVersion: 2, members: { "dsh:legacy-no-plat": { sessionKey: "dsh:legacy-no-plat", hostSessionId: "legacy-no-plat", mode: "direct", active: true, updatedAt: Date.now() } } }),
      "utf8",
    )
    assert.equal(await legacyNoPlatReg.lookupSessionRecord("agy:legacy-no-plat"), null)

    // P2-1 补强：recentIdentities 空串条目隔离后保留有效记录 + 2048 键边界保留 / 第 2049 键 CALL_BIND_CAPACITY_OVERFLOW 且原文件不变 / 超 24h 保护窗恢复
    await fsp.writeFile(
      corruptBindReg.directCallBindPath,
      JSON.stringify({ schemaVersion: 2, queues: {}, recentIdentities: { k1: { identity: "   ", ts: Date.now() } } }),
      "utf8",
    )
    assert.equal(await corruptBindReg.recordCallerBinding("c-x3", "tw-submit", { projectRoot: root, taskId: "t" }), true)

    const capReg = createMemberRegistry({ env: { ...env, TWR_DIRECT_CALL_BIND_PATH: path.join(root, "cap-2048-bind.json") } })
    const baseCapT = 1_700_000_000_000
    const exact2048Recent = {}
    for (let i = 0; i < 2048; i += 1) {
      exact2048Recent[`hist-${i}`] = { identity: `c-${i}\0`, ts: baseCapT }
    }
    await fsp.writeFile(
      capReg.directCallBindPath,
      JSON.stringify({ schemaVersion: 2, queues: {}, taintedKeys: {}, recentIdentities: exact2048Recent }),
      "utf8",
    )
    // 第 2048 条历史记录在窗口内必须完整保留不触发超限
    const exact2048Ok = await capReg.recordCallerBinding("cap-c1", "tw-submit", { projectRoot: root, taskId: "cap-2048" }, { now: baseCapT })
    assert.equal(exact2048Ok, true)
    const after2048 = JSON.parse(await fsp.readFile(capReg.directCallBindPath, "utf8"))
    assert.equal(Object.keys(after2048.recentIdentities).length, 2048)
    // 引入第 2049 条刚过期的队列记录 -> 触发第 2049 条 recentIdentities -> 抛 CALL_BIND_CAPACITY_OVERFLOW 且原文件字节不变
    const saved2048 = {
      schemaVersion: 2,
      queues: { "stale-2049-q": [{ conversationId: "old-s", ts: baseCapT }] },
      taintedKeys: after2048.taintedKeys,
      recentIdentities: exact2048Recent,
    }
    const frozen2048Str = JSON.stringify(saved2048)
    await fsp.writeFile(capReg.directCallBindPath, frozen2048Str, "utf8")
    await assert.rejects(
      () => capReg.recordCallerBinding("cap-next", "tw-submit", { projectRoot: root, taskId: "cap-over" }, { now: baseCapT + 60_000 }),
      (e) => e?.code === "CALL_BIND_CAPACITY_OVERFLOW",
    )
    assert.equal(await fsp.readFile(capReg.directCallBindPath, "utf8"), frozen2048Str, "超限拒写时绝不得破坏或改写原有绑定文件")
    // 超过 24 小时安全窗口后旧历史过期释放，新登记正常恢复
    const recoveredAfter25h = await capReg.recordCallerBinding("cap-next", "tw-submit", { projectRoot: root, taskId: "cap-over" }, { now: baseCapT + 25 * 60 * 60 * 1000 })
    assert.equal(recoveredAfter25h, true)

    // 5. record-conv.mjs 对 tw-app-config（get 与 save）：无 conversationId 放行；受控执行成员会话严格 deny
    const { execFile } = await import("node:child_process")
    const { fileURLToPath } = await import("node:url")
    const hookScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../hosts/agy/hooks/record-conv.mjs")
    const runHook = (payloadObj) =>
      new Promise((resolve, reject) => {
        const child = execFile(process.execPath, [hookScript], { env: { ...process.env, ...env } }, (err, stdout, stderr) => {
          if (err) reject(new Error(stderr || err.message))
          else resolve(JSON.parse(stdout.trim()))
        })
        child.stdin.end(JSON.stringify(payloadObj))
      })
    assert.equal((await runHook({ toolCall: { name: "tw-app-config", args: { action: "get" } } })).decision, "allow")
    assert.equal((await runHook({ toolCall: { name: "tw-app-config", args: { action: "save", stations: {} } } })).decision, "allow")

    await registry.registerMemberSession({ mode: "managed", sessionKey: "agy:mem-hook-1", hostSessionId: "mem-hook-1", platform: "agy" })
    assert.equal(
      (await runHook({ conversationId: "mem-hook-1", toolCall: { name: "tw-app-config", args: { action: "get" } } })).decision,
      "deny",
    )
    assert.equal(
      (await runHook({ conversationId: "mem-hook-1", toolCall: { name: "tw-app-config", args: { action: "save", stations: {} } } })).decision,
      "deny",
    )

    // 6. computeCallerBindKey 对 agent-dispatch 的扁平单任务、followup 与 cancel 生成互相区分的稳定指纹
    const kSpawnFlat = computeCallerBindKey("agent-dispatch", { action: "spawn", station: "scout", prompt: "inspect" })
    const kSpawnCancel = computeCallerBindKey("agent-dispatch", { action: "cancel", batchId: "b-1" })
    const kFollow = computeCallerBindKey("agent-dispatch", { action: "followup", sessionKey: "agy:s-1", prompt: "next" })
    assert.notEqual(kSpawnFlat, kSpawnCancel)
    assert.notEqual(kSpawnFlat, kFollow)
    assert.equal(
      kSpawnFlat,
      computeCallerBindKey("agent-dispatch", { prompt: "inspect", station: "scout", action: "spawn" }),
    )
  })
})
