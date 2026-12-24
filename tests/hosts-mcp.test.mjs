import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { createAgyConfigStore } from "../hosts/agy/config-store.mjs"
import { writeConversationId } from "../hosts/agy/conv-map.mjs"
import { createMemberRegistry } from "../hosts/agy/member-registry.mjs"
import { buildWatchUrl, createAgyMcpAdapter, decorateAgyToolResult, extractHostSessionId } from "../hosts/agy/mcp-adapter.mjs"
import { createMcpServer, MCP_TOOL_NAMES } from "../hosts/mcp/server.mjs"
import { mutateTask, readTask } from "../runtime/store.mjs"

async function withTempEnv(fn) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-hosts-mcp-"))
  const home = path.join(root, "home")
  const projectRoot = path.join(root, "proj")
  await fsp.mkdir(home, { recursive: true })
  await fsp.mkdir(projectRoot, { recursive: true })
  const env = {
    HOME: home,
    TWR_AGY_STATIONS_PATH: path.join(home, ".team-work", "agy-stations.json"),
    TWR_RUNTIME_SETTINGS_PATH: path.join(home, ".team-work", "mcp", "runtime-settings.json"),
    TWR_CONV_MAP_PATH: path.join(home, ".team-work", "agy-conv-map.json"),
    TWR_MEMBER_CONVS_PATH: path.join(home, ".team-work", "mcp", "member-convs.json"),
    TWR_DIRECT_CALL_BIND_PATH: path.join(home, ".team-work", "mcp", "direct-call-bind.json"),
    TWR_PANEL_STATE_PATH: path.join(home, ".team-work", "mcp", "twr-panel-state.json"),
    TWR_LOG_DIR: path.join(home, ".team-work", "logs"),
  }
  try {
    return await fn({ root, home, projectRoot, env })
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
}

function createFakeSidecarClient() {
  let seq = 0
  const stateBySession = new Map()
  return {
    stateBySession,
    async request(method, params = {}) {
      if (method === "agy/list_models") {
        return {
          models: [
            { id: "gemini-3.1-pro-high", family: "gemini" },
            { id: "claude-sonnet-4-6", family: "claude" },
            { id: "gpt-5.3-codex", family: "gpt" },
          ],
        }
      }
      if (method === "agy/create_session") {
        const sessionId = `agy-conv-${++seq}`
        const hasPrompt = typeof params?.prompt === "string" && params.prompt.trim().length > 0
        stateBySession.set(sessionId, {
          exists: true,
          runState: hasPrompt ? "RUN_STATE_RUNNING" : "RUN_STATE_IDLE",
          running: hasPrompt,
          stepCount: 0,
          assistantCount: 0,
          lastReply: "",
        })
        return { sessionId }
      }
      if (method === "agy/send_turn") {
        const s = stateBySession.get(params.sessionId)
        if (s) {
          s.runState = "RUN_STATE_RUNNING"
          s.running = true
        }
        return { accepted: true }
      }
      if (method === "agy/session_status") {
        return stateBySession.get(params.sessionId) ?? { runState: "idle", stepCount: 0, assistantCount: 0 }
      }
      return {}
    },
  }
}

function createFakeDshAcpRunner() {
  return {
    id: "dsh-acp",
    platform: "dsh",
    async readStations() {
      return {
        runner: "dsh-acp",
        platform: "dsh",
        connected: true,
        profile: "default",
        stations: {
          builder: [{ provider: "deepseek", model: "deepseek-reasoner", effort: "high" }],
        },
        models: [{ provider: "deepseek", model: "deepseek-reasoner" }],
      }
    },
    async launch() {
      return { outcome: "rejected", confirmedNotStarted: true, error: "unused" }
    },
    async inspect() {
      return { state: "stopped", confirmedStopped: true }
    },
    async cancel() {
      return { state: "stopped" }
    },
    close() {},
  }
}

function callMcpTool(server, name, args = {}) {
  return server.handleJsonRpcMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
}

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

for (const mode of ["A", "B", "A/B 并发"]) {
  test(`重启接管 ${mode}：确认停写后结算并仅唤醒一次`, async () => {
    await withTempEnv(async ({ root, projectRoot, env }) => {
      const configStore = createAgyConfigStore({ env })
      await configStore.save({ stations: { builder: { provider: "agy", model: "gemini-3.1-pro-high" } } })
      const sidecarClient = createFakeSidecarClient()
      const request = sidecarClient.request
      const inspections = []
      sidecarClient.request = async (method, params) => {
        if (method === "agy/session_status") inspections.push(params.sessionId)
        return request(method, params)
      }
      const { AgyConvRunner } = await import("../transport/runners/agy-conv.mjs")
      let caller = "lead-recovery"
      const wakes = []
      const open = (options) => createMcpServer({
        env, configStore, memberRegistry: createMemberRegistry({ env }),
        runners: [new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath })],
        resolveCallerConvId: () => caller,
        notifier: { async notify(event) { wakes.push(event) } },
        ...options,
      })
      const scope = { projectRoot, taskId: "restart-task" }
      const submitRoot = mode === "A/B 并发" ? path.join(root, "submit-alias") : projectRoot
      if (submitRoot !== projectRoot) await fsp.symlink(projectRoot, submitRoot, "dir")
      const call = async (srv, tool, args) => {
        const { result } = await callMcpTool(srv, tool, args)
        assert.equal(result.structuredContent.ok, true, JSON.stringify(result.structuredContent))
        return result.structuredContent
      }
      const old = open({ autoRecoverRunningSessions: false })
      let fresh
      try {
        await call(old, "tw-unit", {
          ...scope, action: "add", unit: { id: "u1", kind: "fix", title: "修复", focus: "修复回归", writeScope: ["sample.mjs"] },
        })
        const { attemptId, sessionKey } = await call(old, "tw-dispatch", { ...scope, action: "run", unitId: "u1" })
        const hostId = sessionKey.split(":")[1]
        const submit = (srv) => call(srv, "tw-submit", {
          ...scope, projectRoot: submitRoot, unitId: "u1", status: "completed", summary: "已完成", changedFiles: [], reportMarkdown: "已验证",
        })
        const taskSnapshot = async () => (await readTask(projectRoot, scope.taskId)).task
        const transportState = async () => (await taskSnapshot()).attempts[attemptId].transportState
        const panel = async () => JSON.parse(await fsp.readFile(env.TWR_PANEL_STATE_PATH, "utf8")).sessions
        let directHostId
        if (mode === "B") {
          await call(old, "agent-dispatch", { projectRoot, action: "spawn", prompt: "只读探索", station: "builder" })
          directHostId = Object.values(await panel()).find((entry) => entry.mode === "direct").sessionId
          caller = hostId
          await submit(old)
        }
        assert.equal((await panel())[hostId].status, "running")
        assert.equal(await transportState(), "running")
        await old.close()
        inspections.length = 0
        const stop = (id) => Object.assign(sidecarClient.stateBySession.get(id), { runState: "RUN_STATE_IDLE", running: false })

        caller = hostId
        if (mode === "B") {
          stop(hostId)
          stop(directHostId)
          const memberRegistry = createMemberRegistry({ env })
          const list = memberRegistry.listRunningPanelSessions
          let startupScans = 0
          memberRegistry.listRunningPanelSessions = async () => {
            startupScans += 1
            return list()
          }
          fresh = open({ memberRegistry })
          await Promise.resolve()
          assert.equal(startupScans, 1, "默认启动须主动扫描，无需显式调用")
          await fresh.recoverRunningSessions()
          assert.equal(startupScans, 1, "显式等待应共享本次启动扫描")
        } else {
          const memberRegistry = createMemberRegistry({ env })
          fresh = open({ memberRegistry, autoRecoverRunningSessions: false })
          if (mode === "A") {
            memberRegistry.listRunningPanelSessions = async () => assert.fail("防线 A 不应依赖冷启动扫描")
            await submit(fresh)
          } else {
            const readingMember = deferred()
            const release = deferred()
            const lookup = memberRegistry.lookupSessionRecord
            let lookups = 0
            memberRegistry.lookupSessionRecord = async (key) => {
              if (key === sessionKey && ++lookups === 1) {
                readingMember.resolve()
                await release.promise
              }
              return lookup(key)
            }
            const submitting = submit(fresh)
            try {
              await Promise.race([readingMember.promise, submitting])
              assert.equal(lookups, 1)
              await fresh.recoverRunningSessions()
              assert.equal(lookups, 1, "冷启动扫描不能绕过交卷路径已占用的恢复入口")
            } finally {
              release.resolve()
              await submitting
            }
          }
          await fresh.orchestrator.tickPollers()
          assert.equal(await transportState(), "running")
          assert.equal((await taskSnapshot()).writeLeases.u1.state, "active")
          assert.deepEqual(wakes, [])
          stop(hostId)
        }
        await fresh.orchestrator.tickPollers()
        await fresh.orchestrator.tickPollers()
        assert.equal(await transportState(), "settled")
        assert.equal((await taskSnapshot()).writeLeases.u1, undefined)
        assert.equal((await panel())[hostId].status, "done")
        assert.equal((await fresh.memberRegistry.lookupSessionRecord(sessionKey)).active, false)
        if (directHostId) {
          assert.equal((await panel())[directHostId].status, "done")
          assert.equal((await fresh.memberRegistry.lookupSessionRecord(`agy:${directHostId}`)).active, false)

          // 模拟只剩面板未写入收口，以及任务已不存在的遗留记录。
          const absent = { sessionId: "absent", sessionKey: "agy:absent", mode: "managed", projectRoot, taskId: "absent-task", attemptId }
          await fresh.memberRegistry.registerMemberSession(absent)
          await fresh.memberRegistry.upsertPanelSession({ ...absent, status: "running" })
          await fresh.memberRegistry.upsertPanelSession({ sessionId: hostId, status: "running" })
          await fresh.recoverRunningSessions()
          await fresh.orchestrator.tickPollers()
          assert.equal((await panel())[hostId].status, "done")
          assert.equal((await panel()).absent.status, "failed")
          assert.equal((await fresh.memberRegistry.lookupSessionRecord(absent.sessionKey)).active, false)
          assert.equal(inspections.includes("absent"), false)
        }
        assert.deepEqual(wakes.map((event) => [event.event, event.attemptId, event.conversationId]), [
          ["twr-attempt-settled", attemptId, "lead-recovery"],
        ])
        if (mode === "A/B 并发") assert.equal(wakes[0].projectRoot, submitRoot)
        assert.equal(inspections.filter((id) => id === hostId).length, mode === "B" ? 1 : 2)
      } finally {
        await old.close()
        await fresh?.close()
      }
    })
  })
}

function startRestartFixture({ env, projectRoot, runners, configStore }) {
  let caller = "lead-restart"
  const wakes = []
  const scope = { projectRoot, taskId: "restart-review" }
  const open = (nextRunners = runners) => createMcpServer({
    env, configStore, runners: nextRunners, memberRegistry: createMemberRegistry({ env }),
    autoRecoverRunningSessions: false, resolveCallerConvId: () => caller,
    notifier: { async notify(event) { wakes.push(event) } },
  })
  const call = async (server, name, args) => {
    const { result } = await callMcpTool(server, name, { ...scope, ...args })
    assert.equal(result.structuredContent.ok, true, JSON.stringify(result.structuredContent))
    return result.structuredContent
  }
  return {
    open, call, wakes, scope,
    add: (server) => call(server, "tw-unit", {
      action: "add", unit: { id: "u1", kind: "fix", title: "修复", focus: "验证恢复", writeScope: ["sample.mjs"] },
    }),
    run: (server, followupToSessionId) => call(server, "tw-dispatch", { action: "run", unitId: "u1", followupToSessionId }),
    submit(server, sessionKey, attemptId) {
      caller = { conversationId: sessionKey, attemptId }
      return call(server, "tw-submit", { unitId: "u1", status: "completed", summary: "已完成", changedFiles: [], reportMarkdown: "已验证" })
        .finally(() => { caller = "lead-restart" })
    },
    task: async () => (await readTask(projectRoot, scope.taskId)).task,
    panel: async () => JSON.parse(await fsp.readFile(env.TWR_PANEL_STATE_PATH, "utf8")).sessions,
  }
}

test("重启返工：软链工作区的 DSH ACP 交卷不得接管本进程原生回调", async () => {
  await withTempEnv(async ({ root, projectRoot, env }) => {
    const alias = path.join(root, "linked-project")
    await fsp.symlink(projectRoot, alias, "dir")
    const runner = createFakeDshAcpRunner()
    let settle
    let inspections = 0
    const session = { sessionKey: "dsh:member", runner: runner.id, platform: runner.platform, hostSessionId: "member" }
    runner.launch = async (req) => {
      await req.onBound(session)
      settle = req.onSettled
      return { outcome: "accepted", session }
    }
    runner.inspect = async () => { inspections += 1; return { state: "stopped" } }
    const fixture = startRestartFixture({ env, projectRoot: alias, runners: [runner] })
    const server = fixture.open()
    try {
      await fixture.add(server)
      const { attemptId, sessionKey } = await fixture.run(server)
      await fixture.submit(server, sessionKey)
      await server.orchestrator.tickPollers()
      await settle({ confirmedStopped: true })
      assert.deepEqual(fixture.wakes.map((ev) => [ev.event, ev.attemptId]), [["twr-attempt-settled", attemptId]])
      assert.equal(inspections, 0)
      assert.equal((await fixture.panel()).member.status, "done")
    } finally { await server.close() }
  })
})

for (const missingBaseline of [false, true]) {
  test(`重启返工：AGY 续派旧 IDLE 不结算（${missingBaseline ? "缺失" : "已保存"}基线）`, async () => {
    await withTempEnv(async ({ projectRoot, env }) => {
      const configStore = createAgyConfigStore({ env })
      await configStore.save({ stations: { builder: { provider: "agy", model: "gemini-3.1-pro-high" } } })
      const sidecarClient = createFakeSidecarClient()
      const { AgyConvRunner } = await import("../transport/runners/agy-conv.mjs")
      const runners = () => [new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath })]
      const fixture = startRestartFixture({ env, projectRoot, configStore, runners: runners() })
      const old = fixture.open()
      let fresh
      try {
        await fixture.add(old)
        const first = await fixture.run(old)
        await fixture.submit(old, first.sessionKey, first.attemptId)
        const state = sidecarClient.stateBySession.get(first.sessionKey.split(":")[1])
        await old.orchestrator.tickPollers()
        const idle = () => Object.assign(state, { running: false, runState: "RUN_STATE_IDLE", stepCount: 8, assistantCount: 3 })
        idle()
        await old.orchestrator.tickPollers()
        const next = await fixture.run(old, first.sessionKey)
        assert.equal(next.sessionKey, first.sessionKey)
        await fixture.submit(old, next.sessionKey, next.attemptId)
        const att = (await fixture.task()).attempts[next.attemptId]
        assert.equal(att.isFollowup, true)
        assert.equal(att.inspectBaseline.stepCount, 8)
        assert.notEqual(att.observedRunning, true)
        if (missingBaseline) await mutateTask(projectRoot, fixture.scope.taskId, (task) => {
          delete task.attempts[next.attemptId].inspectBaseline
          return { result: true }
        })
        await old.close()
        fixture.wakes.length = 0
        idle()
        fresh = fixture.open(runners())
        await fresh.recoverRunningSessions()
        await fresh.orchestrator.tickPollers()
        const unproven = await fixture.task()
        assert.equal(unproven.attempts[next.attemptId].transportState, "running")
        assert.equal(unproven.writeLeases.u1.state, "active")
        assert.deepEqual(fixture.wakes, [])
        Object.assign(state, { running: true, runState: "RUN_STATE_RUNNING" })
        await fresh.orchestrator.tickPollers()
        assert.equal((await fixture.task()).attempts[next.attemptId].observedRunning, true)
        idle()
        await fresh.orchestrator.tickPollers()
        assert.equal((await fixture.task()).attempts[next.attemptId].transportState, "settled")
        assert.equal((await fixture.task()).writeLeases.u1, undefined)
        assert.deepEqual(fixture.wakes.map((ev) => [ev.event, ev.attemptId]), [["twr-attempt-settled", next.attemptId]])
      } finally { await old.close(); await fresh?.close() }
    })
  })
}

for (const launch of ["冷遗留已停写", "冷遗留仍在跑", "存活在途"]) {
  test(`重启返工：启动回执未落盘（${launch}）`, async () => {
    const live = launch === "存活在途"
    const orphanRunning = launch === "冷遗留仍在跑"
    await withTempEnv(async ({ projectRoot, env }) => {
      const bound = deferred()
      const release = deferred()
      const runner = createFakeDshAcpRunner()
      const session = { sessionKey: "dsh:pending-member", runner: runner.id, platform: runner.platform, hostSessionId: "pending-member" }
      runner.launch = async (req) => {
        await req.onBound(session)
        bound.resolve()
        if (live) await release.promise
        return { outcome: "accepted", session }
      }
      const fixture = startRestartFixture({ env, projectRoot, runners: [runner] })
      const old = fixture.open()
      let dispatch, fresh
      try {
        await fixture.add(old)
        dispatch = callMcpTool(old, "tw-dispatch", { ...fixture.scope, action: "run", unitId: "u1" })
        await Promise.race([bound.promise, dispatch])
        const { currentAttemptId: attemptId } = (await fixture.task()).units.u1
        if (!live) {
          assert.equal((await dispatch).result.structuredContent.ok, true)
          await fixture.submit(old, session.sessionKey)
          await old.close()
          await mutateTask(projectRoot, fixture.scope.taskId, (task) => {
            Object.assign(task.attempts[attemptId], { launchPending: true, launchPid: process.pid })
            return { result: true }
          })
        }
        const coldRunner = createFakeDshAcpRunner()
        let probes = 0
        let hostState = orphanRunning ? "running" : "stopped"
        coldRunner.inspect = async () => { probes += 1; return { state: hostState } }
        fresh = fixture.open([coldRunner])
        await fresh.recoverRunningSessions()
        await fresh.orchestrator.tickPollers()
        assert.equal((await fixture.task()).attempts[attemptId].launchPending, live)
        assert.equal(probes, live ? 0 : orphanRunning ? 2 : 1)
        assert.equal((await fixture.panel())[session.hostSessionId].status, live || orphanRunning ? "running" : "done")
        assert.equal((await fresh.memberRegistry.lookupSessionRecord(session.sessionKey)).active, live || orphanRunning)
        if (!live && !orphanRunning) assert.equal((await fixture.task()).attempts[attemptId].transportState, "settled")
        assert.deepEqual(fixture.wakes, [])
        if (orphanRunning) {
          assert.equal((await fixture.task()).writeLeases.u1.state, "active")
          hostState = "stopped"
          await fresh.orchestrator.tickPollers()
          assert.equal((await fixture.task()).attempts[attemptId].transportState, "settled")
          assert.equal((await fixture.panel())[session.hostSessionId].status, "done")
          assert.deepEqual(fixture.wakes.map((ev) => ev.event), ["twr-attempt-settled"])
        }
      } finally { release.resolve(); await dispatch; await fresh?.close(); await old.close() }
      assert.equal((await dispatch).result.structuredContent.ok, true)
    })
  })
}

test("重启返工：直派按原 Runner 探查 missing/error，不覆盖本进程活跃直派", async () => {
  await withTempEnv(async ({ env, projectRoot }) => {
    const fallback = createFakeDshAcpRunner()
    const original = { ...createFakeDshAcpRunner(), id: "dsh-original" }
    const calls = []
    fallback.inspect = async (ref) => { calls.push([fallback.id, ref.hostSessionId]); return { state: "unknown" } }
    original.inspect = async (ref) => { calls.push([original.id, ref.hostSessionId]); return { state: ref.hostSessionId } }
    const active = { sessionKey: "dsh:active", runner: fallback.id, platform: fallback.platform, hostSessionId: "active" }
    fallback.launch = async (req) => { await req.onBound(active); return { outcome: "accepted", session: active } }
    const fixture = startRestartFixture({ env, projectRoot, runners: [fallback, original] })
    const server = fixture.open()
    try {
      await fixture.call(server, "agent-dispatch", { action: "spawn", prompt: "只读", station: "builder" })
      for (const sessionId of ["missing", "error"]) {
        const entry = { sessionId, sessionKey: `dsh:${sessionId}`, mode: "direct", runnerId: original.id }
        await server.memberRegistry.registerMemberSession(entry)
        await server.memberRegistry.upsertPanelSession({ ...entry, status: "running" })
      }
      calls.length = 0
      assert.equal(server.orchestrator.reattachManagedAttempt({
        ...fixture.scope, attemptId: "att-099", sessionKey: active.sessionKey,
      }), false)
      await server.recoverRunningSessions()
      assert.deepEqual(calls.sort(), [[original.id, "error"], [original.id, "missing"]])
      const panels = await fixture.panel()
      for (const sessionId of ["missing", "error"]) {
        assert.equal(panels[sessionId].status, "failed")
        assert.equal((await server.memberRegistry.lookupSessionRecord(`dsh:${sessionId}`)).active, false)
      }
      assert.equal(panels.active.status, "running")
      assert.equal((await server.memberRegistry.lookupSessionRecord(active.sessionKey)).active, true)
      assert.deepEqual(fixture.wakes, [])
    } finally { await server.close() }
  })
})

test("hosts/mcp 通用模式只读、复用 DSH runner、不写宿主配置且无身份不能交卷", async () => {
  await withTempEnv(async ({ env, home, projectRoot }) => {
    Object.assign(env, {
      TWR_ACP_SOCKET: ` ${path.join(home, "custom.sock")} `,
      TWR_STALL_MS: "10000",
      ANTIGRAVITY_CONVERSATION_ID: "ignored-host-id",
    })
    const srv = createMcpServer({ env, runners: [createFakeDshAcpRunner()] })
    try {
      const init = await srv.handleJsonRpcMessage({ jsonrpc: "2.0", id: 1, method: "initialize" })
      assert.match(init.result.instructions, /无主动唤醒推送/)
      assert.match(init.result.instructions, /严禁循环轮询/)
      assert.match(init.result.instructions, /手动调用 tw-board 或 agent-status 查询一次/)
      const listed = await srv.handleJsonRpcMessage({ jsonrpc: "2.0", id: 2, method: "resources/list" })
      const read = await srv.handleJsonRpcMessage({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: listed.result.resources[0].uri } })
      assert.match(read.result.contents[0].text, /tw-app-config/)

      for (const [name, args] of [["tw-config-open", {}], ["tw-app-config", { action: "get" }]]) {
        const { result: { structuredContent: state } } = await callMcpTool(srv, name, args)
        assert.equal(state.ok, true)
        assert.equal(state.readOnlyMode, true)
        assert.equal(state.exists, false)
        assert.equal(state.configPath, "")
        assert.equal(state.runtimeSettingsPath, "")
        assert.equal(state.corrupt, null)
        assert.equal(state.updatedAt, null)
        assert.deepEqual(state.config, {
          schema: "twr/v4-host-config", updatedAt: null, stations: {},
          runtime: { dshSocketPath: "", logDir: "", logLevel: "info", stallThresholdMs: 10_000, agyNotStartedTimeoutMs: 180_000 },
        })
        assert.equal(state.effectiveRuntime.dshSocketPath, path.join(home, "custom.sock"))
        assert.equal(state.dsh.connected, true)
        assert.equal(state.dsh.stations.builder[0].model, "deepseek-reasoner")
        assert.deepEqual(state.agy.stations, {})
        assert.equal(state.agy.connected, false)
      }
      assert.deepEqual(srv.configStore.resolveSocketCandidates(), [
        path.join(home, "custom.sock"), path.join(home, ".dsh", "acp-desktop.sock"), path.join(home, ".dsh", "acp-web.sock"),
      ])
      assert.equal(srv.configStore.getStallMs(), 10_000)
      assert.equal(srv.configStore.getAgyNotStartedMs(), 180_000)
      await assert.rejects(srv.configStore.save({}), { code: "HOST_CONFIG_UNSUPPORTED" })
      assert.equal((await callMcpTool(srv, "tw-app-config", { action: "save", config: {} })).result.structuredContent.code, "HOST_CONFIG_UNSUPPORTED")
      env.TWR_DISABLE_APP_WRITE_TOOLS = "1"
      assert.equal((await callMcpTool(srv, "tw-app-config", { action: "save", config: {} })).result.structuredContent.code, "APP_WRITE_DISABLED")

      const submit = { projectRoot, taskId: "generic", unitId: "unit", status: "completed", summary: "fixture" }
      assert.equal((await callMcpTool(srv, "tw-submit", submit)).result.structuredContent.code, "MISSING_CALLER_SESSION")
      env.TWR_CALLER_SESSION_ID = " fixture-managed "
      assert.equal((await callMcpTool(srv, "tw-submit", submit)).result.structuredContent.code, "MISSING_ATTEMPT_BINDING")
      const reg = srv.memberRegistry
      await reg.registerMemberSession({ sessionKey: "dsh:fixture-managed", mode: "managed", attemptId: "att-2" })
      await reg.registerMemberSession({ sessionKey: "dsh:fixture-direct", mode: "direct", turnSeq: 2 })
      assert.equal(await reg.lookupSessionMode("fixture-managed"), "managed")
      assert.equal(await reg.lookupSessionMode("fixture-direct"), "direct")
      assert.equal((await reg.lookupMemberByConvId("fixture-managed")).sessionKey, "dsh:fixture-managed")
      assert.equal((await callMcpTool(srv, "tw-unit")).result.structuredContent.code, "FORBIDDEN_FOR_MEMBER")
      assert.equal(await reg.markMemberSessionSettled("fixture-direct", { expectedTurnSeq: 1 }), false)
      assert.equal(await reg.markMemberSessionSettled("fixture-direct", { expectedTurnSeq: 2 }), true)
      assert.equal(await reg.rollbackManagedAttempt("fixture-managed", { expectedAttemptId: "att-2", restoreAttemptId: "att-1" }), true)
      assert.equal((await reg.lookupSessionRecord("fixture-managed")).attemptId, "att-1")
      assert.equal(await reg.revokeMemberSession("fixture-managed", { expectedAttemptId: "att-2" }), false)
      assert.equal(await reg.revokeMemberSession("fixture-managed", { expectedAttemptId: "att-1" }), true)
      assert.equal(await reg.consumeCallerBindingRecord(), null)
    } finally {
      await srv.close()
    }
    assert.deepEqual(await fsp.readdir(home), [])
  })
})

test("hosts/mcp stdio CLI 支持两种宿主参数，拒绝未知或缺失宿主", async () => {
  await withTempEnv(async ({ env }) => {
    const cli = fileURLToPath(new URL("../bin/tw-mcp.mjs", import.meta.url))
    const run = (args) => spawnSync(process.execPath, [cli, ...args], {
      env, encoding: "utf8", timeout: 10_000,
      input: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1 }) + "\n",
    })
    for (const [args, instructions] of [[[], /通用模式无主动唤醒/], [["--host", "agy"], /Sidecar.*watchUrl/], [["--host=agy"], /Sidecar.*watchUrl/]]) {
      const result = run(args)
      assert.ifError(result.error)
      assert.equal(result.status, 0, result.stderr)
      const message = JSON.parse(result.stdout)
      assert.match(message.result.instructions, instructions)
      if (args.length) assert.doesNotMatch(message.result.instructions, /通用模式无主动唤醒/)
    }
    for (const [args, diagnostic] of [[[], /缺少宿主名/], [[""], /缺少宿主名/], [["unknown"], /未知宿主/]]) {
      const result = run(["--host", ...args])
      assert.ifError(result.error)
      assert.equal(result.status, 1)
      assert.equal(result.stdout, "")
      assert.match(result.stderr, diagnostic)
    }
  })
})

test("hosts/agy watchUrl 在 5 条通路投影，兼容双宿主、不可变且拒绝不安全会话 ID", () => {
  const url = (id) => `sidecar://team-work-runtime/twr-wakeup/?sessionId=${encodeURIComponent(id)}`
  assert.equal(extractHostSessionId(" DSH: session&one "), "session&one")
  assert.equal(extractHostSessionId(" aGy:session-two "), "session-two")
  assert.equal(buildWatchUrl(" bare id "), url("bare id"))
  for (const invalid of [null, 12, "", " ", "other:id", "dsh:", "dsh:other:id", "../id", "dsh:a/b", "agy:a\\b", "a..b", "a\x00b", "\nagy:id", "agy:id\x7f"]) {
    assert.equal(extractHostSessionId(invalid), null, JSON.stringify(invalid))
    assert.equal(buildWatchUrl(invalid), null)
  }
  assert.equal(buildWatchUrl("\ud800"), null)

  const decorate = (toolName, toolArgs, result) => decorateAgyToolResult({ toolName, toolArgs, result })
  const seats = Object.freeze([
    Object.freeze({ sessionKey: "dsh:seat-one", extra: Object.freeze({ status: "running" }) }),
    Object.freeze({ sessionKey: "agy:seat-two" }),
    Object.freeze({ sessionKey: null, status: "failed" }),
    Object.freeze({ sessionKey: "dsh:failed", status: "failed" }),
  ])
  const review = Object.freeze({ ok: true, review: Object.freeze({ reviewId: "rev-fixture", seats }) })
  const decoratedReview = decorate("tw-dispatch", { action: "review" }, review)
  assert.notEqual(decoratedReview.review, review.review)
  assert.notEqual(decoratedReview.review.seats, seats)
  assert.deepEqual(decoratedReview.review.seats.map((seat) => seat.watchUrl), [url("seat-one"), url("seat-two"), undefined, undefined])
  assert.equal(decoratedReview.review.seats[0].extra, seats[0].extra)
  assert.equal(decoratedReview.review.seats[2], seats[2])
  assert.equal(decoratedReview.review.seats[3], seats[3])

  const members = Object.freeze([
    Object.freeze({ sessionKey: "agy:member-one" }),
    Object.freeze({ sessionKey: "dsh:member-two" }),
    Object.freeze({ sessionKey: null, status: "failed" }),
    Object.freeze({ sessionKey: "unknown:member-three" }),
  ])
  const batch = Object.freeze({ ok: true, batchId: "batch-fixture", members })
  for (const [name, args] of [["agent-dispatch", { action: "spawn" }], ["agent-status", { action: "result" }], ["agent-status", {}]]) {
    const out = decorate(name, args, batch)
    assert.notEqual(out.members, members)
    assert.deepEqual(out.members.map((member) => member.watchUrl), [url("member-one"), url("member-two"), undefined, undefined])
    assert.equal(out.members[2], members[2])
    assert.equal(out.members[3], members[3])
  }
  for (const [name, args] of [["tw-dispatch", { action: "run" }], ["agent-dispatch", { action: "followup" }], ["agent-status", {}], ["agent-status", { action: "status" }]]) {
    for (const sessionKey of ["dsh:member one", "agy:member one"]) {
      const single = Object.freeze({ ok: true, sessionKey })
      assert.deepEqual(decorate(name, args, single), { ...single, watchUrl: url("member one") })
    }
  }
  const untouched = Object.freeze({ ok: true, sessionKey: "agy:fixture", members })
  for (const [name, action] of [["tw-dispatch", "stop"], ["tw-dispatch", "unlock"], ["agent-dispatch", "cancel"], ["tw-board", undefined]]) {
    assert.equal(decorate(name, { action }, untouched), untouched)
  }
  const failed = Object.freeze({ ok: false, sessionKey: "agy:fixture" })
  assert.equal(decorate("tw-dispatch", { action: "run" }, failed), failed)
})

test("hosts/mcp 将装饰结果同时写入 JSON 和结构化内容，装饰失败保留原结果", async () => {
  const payload = Object.freeze({ ok: true, sessionKey: "dsh:fixture" })
  const logs = []
  let shouldThrow = false
  const srv = createMcpServer({
    env: {},
    runners: [],
    logger: { info: (event) => logs.push(event) },
    orchestrator: { queryDirectStatus: async () => payload },
    hostAdapter: {
      decorateToolResult(ctx) {
        if (shouldThrow) throw new Error("test decorator failure")
        return decorateAgyToolResult(ctx)
      },
    },
  })
  try {
    const args = { sessionKey: "dsh:fixture" }
    const decorated = (await callMcpTool(srv, "agent-status", args)).result
    assert.equal(decorated.structuredContent.watchUrl, "sidecar://team-work-runtime/twr-wakeup/?sessionId=fixture")
    assert.deepEqual(JSON.parse(decorated.content[0].text), decorated.structuredContent)
    shouldThrow = true
    const fallback = (await callMcpTool(srv, "agent-status", args)).result
    assert.equal(fallback.structuredContent, payload)
    assert.deepEqual(JSON.parse(fallback.content[0].text), payload)
    assert.deepEqual(logs, ["mcp-result-decoration-failed"])
  } finally {
    await srv.close()
  }
})

test("hosts/mcp JSON-RPC 暴露严格 8 个工具与 App 资源，端到端闭环 tw-unit -> tw-dispatch -> tw-submit -> 唤醒", async () => {
  await withTempEnv(async ({ projectRoot, env }) => {
    const configStore = createAgyConfigStore({ env })
    await configStore.save({
      schema: "twr/v4-host-config",
      stations: {
        scout: { provider: "agy", model: "gemini-3.1-pro-high" },
        reviewer: { provider: "agy", model: "claude-sonnet-4-6" },
        expert: { provider: "agy", model: "gpt-5.3-codex" },
      },
      runtime: { logLevel: "off" },
    })

    const memberRegistry = createMemberRegistry({ env })
    const wakes = []
    const sidecarClient = createFakeSidecarClient()
    let currentCallerConv = "lead-conv-1"

    await writeConversationId({
      projectRoot,
      taskId: "t-mcp-1",
      conversationId: "lead-conv-1",
      mapPath: env.TWR_CONV_MAP_PATH,
    })

    const { AgyConvRunner } = await import("../transport/runners/agy-conv.mjs")
    const agyRunner = new AgyConvRunner({
      sidecarClient,
      stationsPath: () => configStore.configPath,
    })

    const srv = createMcpServer({
      env,
      configStore,
      memberRegistry,
      notifier: {
        enabled: true,
        async notify(ev) {
          wakes.push(ev)
          return { ok: true }
        },
      },
      runners: [createFakeDshAcpRunner(), agyRunner],
      resolveCallerConvId: () => currentCallerConv,
      readLeadConvIdFn: () => "lead-conv-1",
    })

    // 1. 协议握手与工具清单断言（严格 8 个）
    const initRes = await srv.handleJsonRpcMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
    assert.equal(initRes.result.serverInfo.name, "team-work-runtime")

    const pingRes = await srv.handleJsonRpcMessage({ jsonrpc: "2.0", id: 2, method: "ping" })
    assert.deepEqual(pingRes.result, {})

    const listRes = await srv.handleJsonRpcMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" })
    const listedNames = listRes.result.tools.map((t) => t.name)
    assert.equal(listedNames.length, 8)
    assert.deepEqual(listedNames, [...MCP_TOOL_NAMES])
    const dispatchSchema = listRes.result.tools.find((t) => t.name === "tw-dispatch").inputSchema
    assert.deepEqual(dispatchSchema.properties.mode.enum, ["single", "expert", "final_expert"])
    assert.ok(!dispatchSchema.required.includes("targetUnitIds"))
    assert.match(dispatchSchema.properties.targetUnitIds.description, /final_expert.*省略.*必审交付.*排除审查节点.*未写文件的调研/)
    const unitSchema = listRes.result.tools.find((t) => t.name === "tw-unit").inputSchema
    assert.ok(unitSchema.properties.action.enum.includes("decide"))
    assert.deepEqual(unitSchema.properties.decision.properties.choice.enum, ["accept_risk", "pause"])
    assert.equal(unitSchema.properties.decision.additionalProperties, false)
    const submitSchema = listRes.result.tools.find((t) => t.name === "tw-submit").inputSchema
    assert.match(submitSchema.properties.unitId.description, /审查\/专家席交卷勿传 unitId，改传 reviewId/)
    assert.match(submitSchema.properties.reviewId.description, /审查\/专家交卷必填 reviewId/)
    assert.match(submitSchema.properties.verdict.description, /status="completed" 时必填顶层字段.*仅写在正文无效.*status="blocked" 或执行包勿传/)
    for (const key of ["models", "modelOverride"]) {
      assert.match(dispatchSchema.properties[key].description, /工位预设.*provider\/model@effort.*不回填/)
    }
    const boardSchema = listRes.result.tools.find((t) => t.name === "tw-board").inputSchema
    for (const key of ["offset", "limit"]) {
      assert.match(boardSchema.properties[key].description, /UTF-16.*非行数.*reportPath/)
    }
    assert.match(boardSchema.properties.limit.description, /12000.*48000/)

    const resList = await srv.handleJsonRpcMessage({ jsonrpc: "2.0", id: 4, method: "resources/list" })
    assert.equal(resList.result.resources[0].uri, "ui://twr/config.html")
    const resRead = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "resources/read",
      params: { uri: "ui://twr/config.html" },
    })
    assert.match(resRead.result.contents[0].text, /tw-app-config/)

    // 2. Lead 建包与派发（使用 AGY scout）
    const unitRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "tw-unit",
        arguments: {
          projectRoot,
          taskId: "t-mcp-1",
          action: "add",
          unit: { id: "u-scout", kind: "research", title: "只读调研", station: "scout", writeScope: [] },
        },
      },
    })
    assert.equal(unitRes.result.structuredContent.ok, true)

    const dispRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: {
        name: "tw-dispatch",
        arguments: { projectRoot, taskId: "t-mcp-1", action: "run", unitId: "u-scout" },
      },
    })
    assert.equal(dispRes.result.structuredContent.ok, true)
    const childSessionKey = dispRes.result.structuredContent.sessionKey
    const childHostId = dispRes.result.structuredContent.session?.hostSessionId ?? childSessionKey.split(":")[1]

    // 3. 确认已持久化登记 member-convs.json，且该成员调用控制工具被拦 FORBIDDEN_FOR_MEMBER
    const rec = await memberRegistry.lookupMemberByConvId(childHostId)
    assert.equal(rec.mode, "managed")
    assert.equal(rec.sessionKey, childSessionKey)

    currentCallerConv = childHostId
    const memberTryDispatch = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: {
        name: "tw-dispatch",
        arguments: { projectRoot, taskId: "t-mcp-1", action: "run", unitId: "u-scout" },
      },
    })
    assert.equal(memberTryDispatch.result.isError, true)
    assert.equal(memberTryDispatch.result.structuredContent.code, "FORBIDDEN_FOR_MEMBER")
    const memberDecision = await callMcpTool(srv, "tw-unit", {
      projectRoot, taskId: "t-mcp-1", action: "decide", decision: { reviewId: "rev-001", choice: "pause" }, reason: "等待确认",
    })
    assert.equal(memberDecision.result.structuredContent.code, "FORBIDDEN_FOR_MEMBER")

    // 4. 成员调用 agent-dispatch 亦被拦
    const memberTrySpawn = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: {
        name: "agent-dispatch",
        arguments: { action: "spawn", tasks: [{ prompt: "test", station: "scout" }] },
      },
    })
    assert.equal(memberTrySpawn.result.structuredContent.code, "FORBIDDEN_FOR_MEMBER")

    // 5. Lead 用 agent-dispatch(followup) 试图介入 mode="managed" 会话，必须 Fail-Closed 拒绝 MANAGED_SESSION_FORBIDDEN
    currentCallerConv = "lead-conv-1"
    const leadTryFollowManaged = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "agent-dispatch",
        arguments: { action: "followup", sessionId: childSessionKey, prompt: "hi" },
      },
    })
    assert.equal(leadTryFollowManaged.result.isError, true)
    assert.equal(leadTryFollowManaged.result.structuredContent.code, "MANAGED_SESSION_FORBIDDEN")

    // 6. 成员调用 tw-submit 完成交卷，并在宿主停止后触发 twr-attempt-settled 唤醒 Lead
    const toolArgsSubmit = {
      projectRoot,
      taskId: "t-mcp-1",
      unitId: "u-scout",
      status: "completed",
      summary: "调研结论就绪",
      reportMarkdown: "## 调研报告\n验证成功",
    }
    await memberRegistry.recordCallerBinding(childHostId, "tw-submit", toolArgsSubmit, {
      attemptId: dispRes.result.structuredContent.attemptId,
    })
    currentCallerConv = null
    const srvSubmitRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "tw-submit",
        arguments: toolArgsSubmit,
      },
    })
    assert.equal(srvSubmitRes.result.structuredContent.ok, true)

    sidecarClient.stateBySession.set(childHostId, {
      exists: true,
      runState: "RUN_STATE_RUNNING",
      running: true,
      stepCount: 1,
      assistantCount: 0,
      lastReply: "",
    })
    await srv.orchestrator.tickPollers()

    sidecarClient.stateBySession.set(childHostId, {
      exists: true,
      runState: "RUN_STATE_IDLE",
      running: false,
      stepCount: 2,
      assistantCount: 1,
      lastReply: "已提交",
    })
    await srv.orchestrator.tickPollers()

    assert.ok(
      wakes.some(
        (w) =>
          w.event === "twr-attempt-settled" &&
          w.conversationId === "lead-conv-1" &&
          w.submitted === true &&
          w.status === "settled",
      ),
    )
    const { task: savedTask } = await readTask(projectRoot, "t-mcp-1")
    assert.equal(savedTask.units["u-scout"].status, "done")
    const attemptId = dispRes.result.structuredContent.attemptId
    const deliveredPath = savedTask.deliveries[savedTask.units["u-scout"].latestDeliveryId].reportPath
    assert.ok(deliveredPath)
    await srv.orchestrator.tickPollers()
    const settled = wakes.filter((w) => w.event === "twr-attempt-settled" && w.attemptId === attemptId)
    assert.equal(settled.length, 1)
    assert.equal(settled[0].reportPath, deliveredPath)
    assert.equal(settled[0].settlement.reportPath, deliveredPath)

    currentCallerConv = "lead-conv-1"
    const noTargets = await callMcpTool(srv, "tw-dispatch", { projectRoot, taskId: "t-mcp-1", action: "review", mode: "final_expert" })
    assert.equal(noTargets.result.structuredContent.code, "FINAL_EXPERT_NOT_READY")
    assert.deepEqual((await readTask(projectRoot, "t-mcp-1")).task.reviews, {})
    const final = await callMcpTool(srv, "tw-dispatch", {
      projectRoot, taskId: "t-mcp-1", action: "review", mode: "final_expert", targetUnitIds: ["u-scout"],
    })
    assert.equal(final.result.structuredContent.ok, true)
    const finalReview = final.result.structuredContent.review
    assert.equal(finalReview.mode, "final_expert")
    assert.deepEqual(finalReview.targets.map((t) => t.unitId), ["u-scout"])
    assert.equal(finalReview.seats[0].modelLabel, "agy/gpt-5.3-codex")

    const submitFinding = async (review, extra = {}) => {
      const [{ sessionKey, attemptId }] = review.seats
      const host = sessionKey.split(":")[1]
      const args = { projectRoot, taskId: "t-mcp-1", reviewId: review.reviewId, status: "completed",
        summary: "需修订调研结论", verdict: "changes_requested", ...extra }
      await memberRegistry.recordCallerBinding(host, "tw-submit", args, { attemptId })
      currentCallerConv = null
      try {
        const submitted = await callMcpTool(srv, "tw-submit", args)
        assert.equal(submitted.result.structuredContent.role, "expert")
        assert.equal(submitted.result.structuredContent.resolved, true)
        assert.equal(submitted.result.structuredContent.verdict, "changes_requested")
        return attemptId
      } finally {
        currentCallerConv = "lead-conv-1"
      }
    }
    await submitFinding(finalReview)
    const preflight = await callMcpTool(srv, "tw-board", { projectRoot, taskId: "t-mcp-1" })
    assert.match(preflight.result.structuredContent.markdown, /专家审查已累计打回 1\/2 轮.*打回趋势/)
    const writeReview = (await callMcpTool(srv, "tw-dispatch", { projectRoot, taskId: "t-mcp-1", action: "run",
      inlineUnit: { id: "write-review", kind: "review", station: "expert", dependsOn: ["u-scout"], writeScope: ["review.md"] },
    })).result.structuredContent.review
    await fsp.writeFile(path.join(projectRoot, "review.md"), "# 核验记录\n")
    const writeAttemptId = await submitFinding(writeReview, { unitId: "write-review", reportPath: "review.md", changedFiles: ["review.md"] })
    const stored = (await readTask(projectRoot, "t-mcp-1")).task
    assert.equal(stored.attempts[writeAttemptId].role, "expert")
    assert.equal(stored.writeLeases["write-review"].attemptId, writeAttemptId)
    assert.deepEqual(stored.reviews[writeReview.reviewId].seats[0].changedFiles, ["review.md"])
    const last = await callMcpTool(srv, "tw-dispatch", { projectRoot, taskId: "t-mcp-1", action: "review",
      mode: "expert", targetUnitIds: ["u-scout"], fresh: true,
    })
    assert.equal(last.result.structuredContent.code, "REVIEW_LIMIT_REACHED")
    const denied = await callMcpTool(srv, "tw-dispatch", { projectRoot, taskId: "t-mcp-1", action: "run", unitId: "u-scout", force: true, reason: "核验门禁" })
    assert.equal(denied.result.isError, true)
    const failure = denied.result.structuredContent
    assert.equal(failure.code, "REVIEW_LIMIT_REACHED")
    assert.equal(Object.hasOwn(failure, "details"), false)
    assert.match(failure.message, /累计打回 2 轮、在途 0 轮，固定上限 2.*均已硬停.*tw-unit\(action:"decide", unitId:"u-scout".*accept_risk.*契约内真实阻塞.*pause.*force 无效/)
    assert.doesNotMatch(failure.message, /先修根因|可升级 expert/)
    const extension = await callMcpTool(srv, "tw-unit", { projectRoot, taskId: "t-mcp-1", action: "decide",
      decision: { reviewId: writeReview.reviewId, choice: "extend" }, reason: "继续核验收敛" })
    assert.equal(extension.result.isError, true)
    assert.equal(extension.result.structuredContent.code, "INVALID_PARAMS")
    assert.match(extension.result.structuredContent.message, /accept_risk\|pause/)

    const external = (await callMcpTool(srv, "tw-dispatch", { projectRoot, taskId: "t-mcp-1", action: "run",
      inlineUnit: { id: "external-review", kind: "review", focus: "核对外部报告" },
    })).result.structuredContent.review
    await srv.close()
    const cold = createMcpServer({ env, configStore, memberRegistry, autoRecoverRunningSessions: false,
      runners: [createFakeDshAcpRunner(), new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath })],
      resolveCallerConvId: () => currentCallerConv,
    })
    try {
      const attached = []
      const original = cold.orchestrator.reattachManagedAttempt.bind(cold.orchestrator)
      cold.orchestrator.reattachManagedAttempt = (attempt) => { attached.push(attempt); return original(attempt) }
      await cold.recoverRunningSessions()
      for (const [round, role] of [[writeReview, "expert"], [external, "reviewer"]]) {
        const recovered = attached.find((a) => a.attemptId === round.seats[0].attemptId)
        assert.equal(recovered?.reviewId, round.reviewId)
        assert.equal(recovered?.unitId, round.nodeId)
        assert.equal(recovered?.role, role)
      }
    } finally {
      await cold.close()
    }
  })
})

test("hosts/mcp 自由探索（拒绝旧 tier、冷重启拦截 managed 与未知会话）与 tw-app-config 只读保护", async () => {
  await withTempEnv(async ({ projectRoot, env }) => {
    const configStore = createAgyConfigStore({ env })
    await configStore.save({
      schema: "twr/v4-host-config",
      stations: {
        scout: { provider: "agy", model: "gemini-3.1-pro-high" },
      },
      runtime: { logLevel: "off" },
    })
    const memberRegistry = createMemberRegistry({ env })

    // 模拟上次进程遗留了一条 managed 成员会话记录（测试冷重启 Fail-Closed）
    await memberRegistry.registerMemberSession({
      mode: "managed",
      sessionKey: "agy:legacy-managed-9",
      hostSessionId: "legacy-managed-9",
      taskId: "old-task",
    })

    const sidecarClient = createFakeSidecarClient()
    const { AgyConvRunner } = await import("../transport/runners/agy-conv.mjs")
    const srv = createMcpServer({
      env: { ...env, TWR_DISABLE_APP_WRITE_TOOLS: "1" },
      configStore,
      memberRegistry,
      notifier: { enabled: true, async notify() { return { ok: true } } },
      runners: [
        createFakeDshAcpRunner(),
        new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath }),
      ],
      resolveCallerConvId: () => "lead-conv-2",
    })

    // 1. agent-dispatch(spawn) 携带废弃的 tier 参数被明确拒绝
    const tierReject = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "agent-dispatch",
        arguments: {
          action: "spawn",
          projectRoot,
          tasks: [{ prompt: "look", tier: "junior" }],
        },
      },
    })
    assert.equal(tierReject.result.isError, true)
    assert.match(tierReject.result.structuredContent.message, /废除/)

    // 2. 冷重启后查/追问 managed 会话被拒 MANAGED_SESSION_FORBIDDEN；未知会话被拒 SESSION_NOT_DIRECT
    const coldManagedReject = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "agent-dispatch",
        arguments: { action: "followup", sessionId: "agy:legacy-managed-9", prompt: "poke" },
      },
    })
    assert.equal(coldManagedReject.result.structuredContent.code, "MANAGED_SESSION_FORBIDDEN")

    const unknownReject = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "agent-dispatch",
        arguments: { action: "followup", sessionId: "agy:unknown-77", prompt: "poke" },
      },
    })
    assert.equal(unknownReject.result.structuredContent.code, "SESSION_NOT_DIRECT")

    // 3. tw-board({ refresh: true }) 正常返回全部在线模型（含未配进 stations 的 claude-sonnet-4-6）与覆盖警告
    const modelsRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "tw-board", arguments: { refresh: true } },
    })
    assert.equal(modelsRes.result.structuredContent.ok, true)
    assert.ok(modelsRes.result.structuredContent.roster.models.some((m) => m.model === "claude-sonnet-4-6"))
    assert.equal(modelsRes.result.structuredContent.alerts[0]?.code, "station_coverage_weak")

    // 4. tw-app-config action=get 正常读取且包含全部在线模型；action=save 在 TWR_DISABLE_APP_WRITE_TOOLS=1 下被拒 APP_WRITE_DISABLED
    const appGet = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "tw-app-config", arguments: { action: "get" } },
    })
    assert.equal(appGet.result.structuredContent.ok, true)
    assert.equal(appGet.result.structuredContent.readOnlyMode, true)
    assert.ok(appGet.result.structuredContent.agy.models.some((m) => m.id === "claude-sonnet-4-6"))
    assert.equal(appGet.result.structuredContent.coverageAlert.code, "station_coverage_weak")

    const appSave = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "tw-app-config",
        arguments: { action: "save", config: { schema: "twr/v4-host-config", stations: {} } },
      },
    })
    assert.equal(appSave.result.structuredContent.ok, false)
    assert.equal(appSave.result.structuredContent.code, "APP_WRITE_DISABLED")

    // 5. agent-status 查询 managed 与未知会话均 Fail-Closed 拦截；拒绝 tier:junior 字符串语法
    const statusManaged = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: {
        name: "agent-status",
        arguments: { sessionId: "agy:legacy-managed-9", action: "result" },
      },
    })
    assert.equal(statusManaged.result.structuredContent.code, "MANAGED_SESSION_FORBIDDEN")

    const statusUnknown = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: {
        name: "agent-status",
        arguments: { sessionId: "agy:unknown-77", action: "result" },
      },
    })
    assert.equal(statusUnknown.result.structuredContent.code, "SESSION_NOT_DIRECT")

    const legacyTierModel = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: {
        name: "agent-dispatch",
        arguments: { action: "spawn", projectRoot, tasks: [{ prompt: "demo", model: "tier:junior" }] },
      },
    })
    assert.equal(legacyTierModel.result.isError, true)
    assert.match(legacyTierModel.result.structuredContent.message, /废除/)

    await srv.close()
  })
})

test("hosts/mcp 回归：双席并发防串台、旧轮防漂移、登记失败阻断、冷重启直派恢复、forceOverwrite 严格布尔、损坏配页可读模型及 stdio 不丢响应", async () => {
  await withTempEnv(async ({ projectRoot, env }) => {
    const configStore = createAgyConfigStore({ env })
    await configStore.save({
      schema: "twr/v4-host-config",
      stations: {
        scout: { provider: "agy", model: "gemini-3.1-pro-high" },
        reviewer: [
          { provider: "agy", model: "claude-sonnet-4-6" },
          { provider: "agy", model: "gpt-5.3-codex" },
        ],
      },
      runtime: { logLevel: "off" },
    })
    const memberRegistry = createMemberRegistry({ env })
    const sidecarClient = createFakeSidecarClient()
    const { AgyConvRunner } = await import("../transport/runners/agy-conv.mjs")
    const wakes = []
    let currentCallerConv = "lead-reg-1"
    const srv = createMcpServer({
      env,
      configStore,
      memberRegistry,
      sidecarClient,
      notifier: { enabled: true, async notify(ev) { wakes.push(ev); return { ok: true } } },
      runners: [
        createFakeDshAcpRunner(),
        new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath }),
      ],
      resolveCallerConvId: () => currentCallerConv,
      readLeadConvIdFn: () => "lead-reg-1",
    })

    // A. 并发交叉审查（A/B 先后入队列、B/A 乱序消费）不串台
    await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "tw-unit",
        arguments: { projectRoot, taskId: "t-race", action: "add", unit: { id: "u1", kind: "research", title: "q", station: "scout", writeScope: [] } },
      },
    })
    const d1 = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "tw-dispatch", arguments: { projectRoot, taskId: "t-race", action: "run", unitId: "u1" } },
    })
    assert.equal(d1.result.structuredContent.ok, true)
    const ownerConv = d1.result.structuredContent.session?.hostSessionId ?? d1.result.structuredContent.sessionKey.split(":")[1]
    const ownerSubArgs = { projectRoot, taskId: "t-race", unitId: "u1", status: "completed", summary: "ok", reportMarkdown: "ok" }
    await memberRegistry.recordCallerBinding(ownerConv, "tw-submit", ownerSubArgs, {
      attemptId: d1.result.structuredContent.attemptId,
    })
    currentCallerConv = null
    const sub1Res = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "tw-submit", arguments: ownerSubArgs },
    })
    assert.equal(sub1Res.result.structuredContent.ok, true)
    currentCallerConv = "lead-reg-1"

    const revRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "tw-dispatch", arguments: { projectRoot, taskId: "t-race", action: "review", targetUnitIds: ["u1"], mode: "single", stations: ["reviewer", "reviewer"] } },
    })
    assert.equal(revRes.result.structuredContent.ok, true)
    const revObj = revRes.result.structuredContent.review
    const seats = revObj.seats
    assert.equal(seats.length, 2)
    const seatAArgs = { projectRoot, taskId: "t-race", reviewId: revObj.reviewId, status: "completed", verdict: "approved", summary: "席位A结论", affectedUnitIds: [], severityCounts: { p0: 0, p1: 0, p2: 0 } }
    const seatBArgs = { projectRoot, taskId: "t-race", reviewId: revObj.reviewId, status: "completed", verdict: "changes_requested", summary: "席位B结论", affectedUnitIds: ["u1"], severityCounts: { p0: 1, p1: 0, p2: 0 } }
    const seat0HostId = seats[0].session?.hostSessionId ?? seats[0].sessionKey.split(":")[1]
    const seat1HostId = seats[1].session?.hostSessionId ?? seats[1].sessionKey.split(":")[1]
    await memberRegistry.recordCallerBinding(seat0HostId, "tw-submit", seatAArgs, { attemptId: seats[0].attemptId })
    await memberRegistry.recordCallerBinding(seat1HostId, "tw-submit", seatBArgs, { attemptId: seats[1].attemptId })

    // 乱序先消费 B，必须命中 seat[1] 而非队首 A
    const cB = await memberRegistry.consumeCallerBindingRecord("tw-submit", seatBArgs)
    const cA = await memberRegistry.consumeCallerBindingRecord("tw-submit", seatAArgs)
    assert.equal(cB.conversationId, seat1HostId)
    assert.equal(cB.attemptId, seats[1].attemptId)
    assert.equal(cA.conversationId, seat0HostId)
    assert.equal(cA.attemptId, seats[0].attemptId)

    // B. 冷重启后 direct 会话按裸 sessionId 续派与唤醒
    await memberRegistry.registerMemberSession({
      mode: "direct",
      sessionKey: "agy:dir-cold-1",
      hostSessionId: "dir-cold-1",
      platform: "agy",
      runnerId: "agy-conv",
      model: "agy/gemini-3.1-pro-high",
      title: "cold-direct",
      leadConversationId: "lead-reg-1",
    })
    const fuRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "followup", sessionId: "dir-cold-1", prompt: "继续检查" } },
    })
    assert.equal(fuRes.result.structuredContent.ok, true)
    assert.equal(fuRes.result.structuredContent.sessionKey, "agy:dir-cold-1")

    // C. registerMemberSession 失败阻断发送 send_turn（Fail-Closed）
    const origRegister = memberRegistry.registerMemberSession
    let sendTurnCalledAfterFail = false
    let createdOnFailReg = null
    const guardSidecar = {
      async request(method, params) {
        if (method === "agy/send_turn") {
          sendTurnCalledAfterFail = true
        }
        const out = await sidecarClient.request(method, params)
        if (method === "agy/create_session" && out?.sessionId) {
          createdOnFailReg = out.sessionId
        }
        return out
      },
    }
    memberRegistry.registerMemberSession = async () => {
      throw new Error("disk full")
    }
    const failSrv = createMcpServer({
      env,
      configStore,
      memberRegistry,
      sidecarClient: guardSidecar,
      runners: [createFakeDshAcpRunner(), new AgyConvRunner({ sidecarClient: guardSidecar, stationsPath: () => configStore.configPath })],
      resolveCallerConvId: () => "lead-reg-1",
    })
    const failedSpawn = await failSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "spawn", projectRoot, tasks: [{ prompt: "hello", station: "scout" }] } },
    })
    assert.equal(sendTurnCalledAfterFail, false)
    assert.equal(failedSpawn.result.structuredContent.members[0].status, "failed")
    assert.equal(failedSpawn.result.structuredContent.members[0].sessionKey, null)
    assert.ok(createdOnFailReg)
    const followFailedSpawn = await failSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 61,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "followup", sessionKey: `agy:${createdOnFailReg}`, prompt: "绕过续派" } },
    })
    assert.equal(followFailedSpawn.result.isError, true)
    assert.equal(followFailedSpawn.result.structuredContent.code, "SESSION_NOT_DIRECT")
    assert.equal(sendTurnCalledAfterFail, false)
    memberRegistry.registerMemberSession = origRegister
    await failSrv.close()

    // D. forceOverwrite: "false" 被拒；配置损坏时 tw-app-config(get) 仍可返回 AGY 在线模型
    await fsp.writeFile(configStore.configPath, "{ broken", "utf8")
    configStore.reload()
    const badForceRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "tw-app-config", arguments: { action: "save", config: { schema: "twr/v4-host-config", stations: {} }, forceOverwrite: "false" } },
    })
    assert.equal(badForceRes.result.isError, true)
    assert.equal(badForceRes.result.structuredContent.code, "INVALID_PARAMS")

    const corruptGetRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "tw-app-config", arguments: { action: "get" } },
    })
    assert.equal(corruptGetRes.result.structuredContent.ok, true)
    assert.ok(corruptGetRes.result.structuredContent.agy.models.some((m) => m.id === "claude-sonnet-4-6"))

    // E. Stdio 流：在途响应不因 EOF 丢失，且同块中混合正常帧与超长帧先回正常帧再报 -32600
    const { PassThrough } = await import("node:stream")
    const inStream = new PassThrough()
    const outStream = new PassThrough()
    const outChunks = []
    outStream.on("data", (d) => outChunks.push(d.toString("utf8")))
    const stdioSrv = createMcpServer({
      env,
      input: inStream,
      output: outStream,
      maxFrameBytes: 256,
      configStore,
      memberRegistry,
      sidecarClient,
      runners: [createFakeDshAcpRunner(), new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath })],
    })
    const hugePayload = "x".repeat(400)
    inStream.write(`{"jsonrpc":"2.0","id":1,"method":"ping"}\n{"jsonrpc":"2.0","id":2,"method":"${hugePayload}"}\n`)
    inStream.end()
    await stdioSrv.close()
    const outText = outChunks.join("")
    assert.match(outText, /"id":1/)
    assert.match(outText, /-32600/)

    // F. 同载荷并发调用拒绝猜测消费（AMBIGUOUS_CALL_BINDING）；无身份默认按 Lead 放行，tw-submit 仍拦 MISSING_CALLER_SESSION，已知成员仍拦 FORBIDDEN_FOR_MEMBER
    const samePayload = { projectRoot, taskId: "t-race", reviewId: revObj.reviewId, status: "completed", verdict: "approved", summary: "同结论" }
    await memberRegistry.recordCallerBinding("same-conv-1", "tw-submit", samePayload, { attemptId: seats[0].attemptId })
    await memberRegistry.recordCallerBinding("same-conv-2", "tw-submit", samePayload, { attemptId: seats[1].attemptId })
    await assert.rejects(
      () => memberRegistry.consumeCallerBindingRecord("tw-submit", samePayload),
      (e) => e?.code === "AMBIGUOUS_CALL_BINDING",
    )

    const anonSrv = createMcpServer({
      env,
      configStore,
      memberRegistry,
      sidecarClient,
      runners: [createFakeDshAcpRunner(), new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath })],
    })
    const anonUnitTry = await anonSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 90,
      method: "tools/call",
      params: { name: "tw-unit", arguments: { projectRoot, taskId: "t-anon", action: "add", unit: { id: "u1", title: "q", writeScope: [] } } },
    })
    assert.equal(anonUnitTry.result.structuredContent.ok, true)

    const anonSubmitTry = await anonSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 91,
      method: "tools/call",
      params: { name: "tw-submit", arguments: { projectRoot, taskId: "t-anon", unitId: "u1", status: "completed", summary: "unauth" } },
    })
    assert.equal(anonSubmitTry.result.isError, true)
    assert.equal(anonSubmitTry.result.structuredContent.code, "MISSING_CALLER_SESSION")

    // 非 tw-submit 工具在消费绑定遇到 AMBIGUOUS_CALL_BINDING 时降级放行（不阻断 Lead），tw-submit 仍严格拒绝
    const ambigUnitArgs = { projectRoot, taskId: "t-anon", action: "add", unit: { id: "u2", title: "q2", writeScope: [] } }
    await memberRegistry.recordCallerBinding("lead-amb-1", "tw-unit", ambigUnitArgs)
    await memberRegistry.recordCallerBinding("lead-amb-2", "tw-unit", ambigUnitArgs)
    const ambigUnitRes = await anonSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 92,
      method: "tools/call",
      params: { name: "tw-unit", arguments: ambigUnitArgs },
    })
    assert.equal(ambigUnitRes.result.structuredContent.ok, true)

    await memberRegistry.recordCallerBinding("same-conv-1", "tw-submit", samePayload, { attemptId: seats[0].attemptId })
    await memberRegistry.recordCallerBinding("same-conv-2", "tw-submit", samePayload, { attemptId: seats[1].attemptId })
    const ambigSubmitRes = await anonSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 93,
      method: "tools/call",
      params: { name: "tw-submit", arguments: samePayload },
    })
    assert.equal(ambigSubmitRes.result.isError, true)
    assert.equal(ambigSubmitRes.result.structuredContent.code, "AMBIGUOUS_CALL_BINDING")

    // agent-dispatch(spawn) 校验 JSON 字符串透传 tier / 非法 JSON / 含空格字符串禁兜底 agy，并支持合法 JSON 对象串
    const spawnJsonTier = await anonSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 94,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "spawn", projectRoot, tasks: [{ prompt: "bad", model: '{"tier":"high","provider":"openai","model":"gpt-5"}' }] } },
    })
    assert.equal(spawnJsonTier.result.isError, true)
    assert.equal(spawnJsonTier.result.structuredContent.code, "INVALID_PARAMS")

    const spawnBadJson = await anonSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 95,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "spawn", projectRoot, tasks: [{ prompt: "bad", model: "{broken json" }] } },
    })
    assert.equal(spawnBadJson.result.isError, true)
    assert.equal(spawnBadJson.result.structuredContent.code, "INVALID_PARAMS")

    const spawnSpaceStr = await anonSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 96,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "spawn", projectRoot, tasks: [{ prompt: "bad", model: "claude opus" }] } },
    })
    assert.equal(spawnSpaceStr.result.isError, true)
    assert.equal(spawnSpaceStr.result.structuredContent.code, "INVALID_PARAMS")

    await configStore.save(
      {
        schema: "twr/v4-host-config",
        stations: { scout: { provider: "agy", model: "gemini-3.1-pro-high" } },
        runtime: { logLevel: "off" },
      },
      { forceOverwrite: true },
    )
    const spawnValidJson = await anonSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 97,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "spawn", projectRoot, tasks: [{ prompt: "ok", model: '{"provider":"agy","model":"gemini-3.1-pro-high"}' }] } },
    })
    assert.equal(spawnValidJson.result.structuredContent.ok, true, JSON.stringify(spawnValidJson.result.structuredContent))

    // 已知受管成员（经环境变量身份）调用 tw-unit 仍严格拦截 FORBIDDEN_FOR_MEMBER
    const memberUnitSrv = createMcpServer({
      env: { ...env, ANTIGRAVITY_CONVERSATION_ID: ownerConv },
      configStore,
      memberRegistry,
      sidecarClient,
      runners: [createFakeDshAcpRunner(), new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath })],
      hostAdapter: createAgyMcpAdapter(),
    })
    const memberUnitTry = await memberUnitSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 98,
      method: "tools/call",
      params: { name: "tw-unit", arguments: { projectRoot, taskId: "t-anon", action: "add", unit: { id: "u3", title: "q3", writeScope: [] } } },
    })
    assert.equal(memberUnitTry.result.isError, true)
    assert.equal(memberUnitTry.result.structuredContent.code, "FORBIDDEN_FOR_MEMBER")
    await memberUnitSrv.close()

    await anonSrv.close()

    await srv.close()
  })
})

test("hosts/mcp & safety: 跨 Lead 隔离、同批冷恢复合并不覆盖、对象 tier 拒绝、安全表损坏/禁淘汰与审查未交卷真实性", async () => {
  await withTempEnv(async ({ projectRoot, env }) => {
    const configStore = createAgyConfigStore({ env })
    await configStore.save({
      schema: "twr/v4-host-config",
      stations: {
        scout: { provider: "agy", model: "gemini-3.1-pro-high" },
        reviewer: { provider: "agy", model: "claude-sonnet-4-6" },
      },
      runtime: { logLevel: "off" },
    })
    const memberRegistry = createMemberRegistry({ env })
    const sidecarClient = createFakeSidecarClient()
    const { AgyConvRunner } = await import("../transport/runners/agy-conv.mjs")

    let activeLead = "lead-alpha"
    const wakes = []
    const srv = createMcpServer({
      env,
      configStore,
      memberRegistry,
      sidecarClient,
      notifier: { enabled: true, async notify(ev) { wakes.push(ev); return { ok: true } } },
      runners: [
        { ...createFakeDshAcpRunner(), async inspect(ref, opts = {}) { return { state: "stopped", ...(opts.includeLastReply !== false ? { lastReply: "secret-reply" } : {}) } } },
        new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath }),
      ],
      resolveCallerConvId: () => activeLead,
    })

    // 1. 对象形式 tier 必须在 create_session 前拒绝
    const objTier = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "spawn", projectRoot, tasks: [{ prompt: "hi", model: { provider: "agy", model: "tier:junior" } }] } },
    })
    assert.equal(objTier.result.isError, true)
    assert.match(objTier.result.structuredContent.message, /废除|INVALID_MODEL/i)

    // 2. Lead-Alpha 与 Lead-Beta 严格隔离；同批两会话冷恢复合并保留两成员
    await memberRegistry.registerMemberSession({
      mode: "direct",
      batchId: "batch-cold-x",
      sessionKey: "agy:c-m1",
      hostSessionId: "c-m1",
      platform: "agy",
      runnerId: "agy-conv",
      model: "agy/gemini-3.1-pro-high",
      leadConversationId: "lead-alpha",
    })
    await memberRegistry.registerMemberSession({
      mode: "direct",
      batchId: "batch-cold-x",
      sessionKey: "agy:c-m2",
      hostSessionId: "c-m2",
      platform: "agy",
      runnerId: "agy-conv",
      model: "agy/gemini-3.1-pro-high",
      leadConversationId: "lead-alpha",
    })
    activeLead = "lead-beta"
    const betaReadAlpha = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "agent-status", arguments: { sessionKey: "agy:c-m1", action: "result" } },
    })
    assert.equal(betaReadAlpha.result.isError, true)
    assert.equal(betaReadAlpha.result.structuredContent.code, "FORBIDDEN_LEAD_MISMATCH")

    activeLead = "lead-alpha"
    await srv.handleJsonRpcMessage({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "agent-dispatch", arguments: { action: "followup", sessionId: "c-m1", prompt: "r1" } } })
    await srv.handleJsonRpcMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "agent-dispatch", arguments: { action: "followup", sessionId: "c-m2", prompt: "r2" } } })
    const mergedBatch = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "agent-status", arguments: { batchId: "batch-cold-x-re", action: "status" } },
    })
    assert.equal(mergedBatch.result.structuredContent.ok, true)
    assert.equal(mergedBatch.result.structuredContent.members.length, 2)

    // 3. dsh-acp.inspect 遵守 includeLastReply: false；审查席位未交卷通知 submitted === false
    const statusNoReply = await srv.orchestrator.queryDirectStatus({
      sessionKey: "agy:c-m1",
      action: "status",
      callerLeadConversationId: "lead-alpha",
    })
    assert.equal(statusNoReply.lastText, undefined)

    await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "tw-unit", arguments: { projectRoot, taskId: "t-rev-fail", action: "add", unit: { id: "u1", kind: "research", title: "r", station: "scout", writeScope: [] } } },
    })
    const oDisp = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "tw-dispatch", arguments: { projectRoot, taskId: "t-rev-fail", action: "run", unitId: "u1" } },
    })
    const oHost = oDisp.result.structuredContent.sessionKey.split(":")[1]
    const oSubArgs = { projectRoot, taskId: "t-rev-fail", unitId: "u1", status: "completed", summary: "done", reportMarkdown: "ok" }
    await memberRegistry.recordCallerBinding(oHost, "tw-submit", oSubArgs, { attemptId: oDisp.result.structuredContent.attemptId })
    activeLead = null
    await srv.handleJsonRpcMessage({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "tw-submit", arguments: oSubArgs } })
    activeLead = "lead-alpha"

    const revStart = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "tw-dispatch", arguments: { projectRoot, taskId: "t-rev-fail", action: "review", targetUnitIds: ["u1"], mode: "single" } },
    })
    const revSeatHost = revStart.result.structuredContent.review.seats[0].sessionKey.split(":")[1]
    sidecarClient.stateBySession.set(revSeatHost, { exists: true, runState: "RUN_STATE_RUNNING", running: true, stepCount: 1, assistantCount: 0 })
    await srv.orchestrator.tickPollers()
    sidecarClient.stateBySession.set(revSeatHost, { exists: true, runState: "RUN_STATE_IDLE", running: false, stepCount: 2, assistantCount: 1, lastReply: "未交卷退出" })
    await srv.orchestrator.tickPollers()
    const revWake = wakes.find((w) => w.reviewId === revStart.result.structuredContent.review.reviewId)
    assert.equal(revWake.status, "failed")
    assert.equal(revWake.submitted, false)

    // 4. 活跃成员 260 条不被淘汰；损坏 member-convs.json 在锁内备份重建且局部坏条目不丢健康成员
    const reg2 = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(projectRoot, "m-260.json") } })
    for (let i = 0; i < 260; i += 1) {
      await reg2.registerMemberSession({ mode: "managed", sessionKey: `agy:act-${i}`, hostSessionId: `act-${i}`, platform: "agy" })
    }
    assert.ok(await reg2.lookupMemberByConvId("act-0"))
    const partialObj = JSON.parse(await fsp.readFile(reg2.memberConvsPath, "utf8"))
    partialObj.members["agy:corrupt-entry"] = { mode: "managed", sessionKey: "agy:corrupt-entry" }
    await fsp.writeFile(reg2.memberConvsPath, JSON.stringify(partialObj), "utf8")
    assert.ok(await reg2.lookupMemberByConvId("act-0"))
    assert.equal(await reg2.lookupMemberByConvId("corrupt-entry"), null)
    const dirAfterPartial = await fsp.readdir(projectRoot)
    assert.ok(dirAfterPartial.some((f) => f.startsWith("m-260.json.corrupt-")))

    await fsp.writeFile(reg2.memberConvsPath, "{ corrupt-json", "utf8")
    assert.equal(await reg2.registerMemberSession({ mode: "direct", sessionKey: "agy:new-1", hostSessionId: "new-1" }), true)
    assert.equal((await reg2.lookupMemberByConvId("new-1"))?.sessionKey, "agy:new-1")

    // 5. 端到端真实 ACP -> Orchestrator -> MCP -> appendStreamEvent 脱敏观测流链路
    const { DshAcpRunner } = await import("../transport/runners/dsh-acp.mjs")
    const { Duplex, PassThrough } = await import("node:stream")
    const c2s = new PassThrough()
    const s2c = new PassThrough()
    const acpDuplex = new Duplex({
      read() {},
      write(chunk, _enc, cb) {
        c2s.write(chunk)
        cb()
      },
    })
    s2c.on("data", (d) => acpDuplex.push(d))
    c2s.on("data", (chunk) => {
      for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
        const msg = JSON.parse(line)
        if (
          msg.method === "dsh/configure_connection" ||
          msg.method === "initialize" ||
          msg.method === "session/set_config_option" ||
          msg.method === "dsh/session_rename" ||
          msg.method === "session/close"
        ) {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }) + "\n")
        } else if (msg.method === "dsh/get_plugin_config") {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { found: true, profile: "work", value: { stations: { builder: [{ provider: "deepseek", model: "deepseek-chat" }] } } } }) + "\n")
        } else if (msg.method === "dsh/list_models") {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { models: [{ provider: "deepseek", model: "deepseek-chat" }] } }) + "\n")
        } else if (msg.method === "session/new") {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp-live-1" } }) + "\n")
        } else if (msg.method === "session/prompt") {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "acp-live-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: '{"api_key":"sk-stream-9"} hello' } } } }) + "\n")
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", text: "ok" } }) + "\n")
        }
      }
    })
    const liveAcp = new DshAcpRunner({ requireTwCli: false, connectStream: async () => acpDuplex })
    const acpSrv = createMcpServer({
      env,
      configStore,
      memberRegistry,
      sidecarClient,
      runners: [liveAcp, new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath })],
      resolveCallerConvId: () => "lead-acp",
    })
    const acpSpawnRes = await acpSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "spawn", projectRoot, tasks: [{ prompt: "build", model: "deepseek/deepseek-chat" }] } },
    })
    assert.equal(acpSpawnRes.result.structuredContent.ok, true)
    await acpSrv.close()
    const streamRaw = await fsp.readFile(path.join(memberRegistry.streamsDir, "acp-live-1.jsonl"), "utf8")
    assert.match(streamRaw, /"kind":"assistant"/)
    assert.match(streamRaw, /\[REDACTED\]/)
    assert.doesNotMatch(streamRaw, /sk-stream-9/)

    // 6. 真实 tw-app-config iframe 无会话身份调用放行、成员调用 FORBIDDEN_FOR_MEMBER、A 过期/129裁剪 AMBIGUOUS_CALL_BINDING、
    //    直派续聊 active:true + unobserved 不降级 + 首发 confirmedNotStarted 撤销续派 + DshAcpRunner inspect(includeLastReply:false) + 无主拒接管 + 幂等 submitted:false
    const uiSrv = createMcpServer({
      env,
      configStore,
      memberRegistry,
      sidecarClient,
      runners: [createFakeDshAcpRunner(), new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath })],
    })
    const uiCfgGet = await uiSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 30,
      method: "tools/call",
      params: { name: "tw-app-config", arguments: { action: "get" } },
    })
    assert.equal(uiCfgGet.result.structuredContent.ok, true)
    await uiSrv.close()

    // 过期部分歧义 + 129 条容量裁剪后消费仍须 AMBIGUOUS_CALL_BINDING
    const regBind = createMemberRegistry({ env: { ...env, TWR_DIRECT_CALL_BIND_PATH: path.join(projectRoot, "bind-taint.json") } })
    const sameExpArgs = { projectRoot, taskId: "t-exp", reviewId: "rev-1", status: "completed", verdict: "approved", summary: "same" }
    const baseT = 1_700_000_000_000
    await regBind.recordCallerBinding("c-old", "tw-submit", sameExpArgs, { attemptId: "a1", now: baseT })
    await regBind.recordCallerBinding("c-new", "tw-submit", sameExpArgs, { attemptId: "a2", now: baseT + 20_000 })
    await assert.rejects(
      () => regBind.consumeCallerBindingRecord("tw-submit", sameExpArgs, { now: baseT + 35_000 }),
      (e) => e?.code === "AMBIGUOUS_CALL_BINDING",
    )
    const regCap = createMemberRegistry({ env: { ...env, TWR_DIRECT_CALL_BIND_PATH: path.join(projectRoot, "bind-cap.json") } })
    const capArgs = { projectRoot, taskId: "t-cap", unitId: "u1", status: "completed", summary: "cap" }
    await regCap.recordCallerBinding("cap-head", "tw-submit", capArgs, { attemptId: "a-0", now: baseT })
    for (let i = 1; i <= 130; i += 1) {
      await regCap.recordCallerBinding("cap-tail", "tw-submit", capArgs, { attemptId: `a-tail`, now: baseT + i })
    }
    await assert.rejects(
      () => regCap.consumeCallerBindingRecord("tw-submit", capArgs, { now: baseT + 200 }),
      (e) => e?.code === "AMBIGUOUS_CALL_BINDING",
    )

    // DshAcpRunner 真实 inspect({ includeLastReply: false })
    const dshInspectRunner = new DshAcpRunner({
      requireTwCli: false,
      connectStream: async () => {
        const c2s2 = new PassThrough()
        const s2c2 = new PassThrough()
        const dup2 = new Duplex({ read() {}, write(ch, _e, cb) { c2s2.write(ch); cb() } })
        s2c2.on("data", (d) => dup2.push(d))
        c2s2.on("data", (ch) => {
          for (const l of ch.toString("utf8").split("\n").filter(Boolean)) {
            const m = JSON.parse(l)
            if (m.method === "dsh/configure_connection" || m.method === "initialize") s2c2.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { ok: true } }) + "\n")
            else if (m.method === "dsh/session_status") s2c2.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { exists: true, running: false, status: "completed", lastReply: "top-secret-reply" } }) + "\n")
          }
        })
        return dup2
      },
    })
    const dshNoReply = await dshInspectRunner.inspect({ hostSessionId: "s-dsh-1" }, { includeLastReply: false })
    assert.equal(dshNoReply.lastReply, undefined)
    dshInspectRunner.close()

    // 直派首发 confirmedNotStarted: true 撤销会话，禁止续派；无主旧记录拒绝接管
    const reg3 = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(projectRoot, "m-p1.json") } })
    await reg3.registerMemberSession({ mode: "direct", sessionKey: "agy:orphan-1", hostSessionId: "orphan-1", platform: "agy", model: "agy/gemini-3.1-pro-high" })
    let rejCreatedId = null
    const baseAgyRunner = new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath })
    const p1Srv = createMcpServer({
      env,
      configStore,
      memberRegistry: reg3,
      sidecarClient,
      runners: [
        createFakeDshAcpRunner(),
        {
          id: "agy-conv",
          platform: "agy",
          readStations: (opts) => baseAgyRunner.readStations(opts),
          inspect: (ref, opts) => baseAgyRunner.inspect(ref, opts),
          cancel: (ref) => baseAgyRunner.cancel(ref),
          async launch(req) {
            const res = await baseAgyRunner.launch(req)
            if (res?.session?.hostSessionId) rejCreatedId = res.session.hostSessionId
            return {
              outcome: "rejected",
              confirmedNotStarted: true,
              code: "INVALID_PARAMS",
              error: "turn rejected",
            }
          },
        },
      ],
      resolveCallerConvId: () => "lead-p1",
    })
    const rejSpawn = await p1Srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 40,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "spawn", projectRoot, tasks: [{ prompt: "reject me", station: "scout" }] } },
    })
    assert.equal(rejSpawn.result.structuredContent.members[0].sessionKey, null)
    assert.ok(rejCreatedId)
    const followRejTry = await p1Srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 401,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "followup", sessionKey: `agy:${rejCreatedId}`, prompt: "follow rejected" } },
    })
    assert.equal(followRejTry.result.isError, true)
    assert.equal(followRejTry.result.structuredContent.code, "SESSION_NOT_DIRECT")
    const orphanTry = await p1Srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 41,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "followup", sessionKey: "agy:orphan-1", prompt: "hijack" } },
    })
    assert.equal(orphanTry.result.isError, true)
    assert.equal(orphanTry.result.structuredContent.code, "FORBIDDEN_LEAD_MISMATCH")

    // settleAttempt 幂等重放保持审查席位 submitted: false；twr-attempt-unobserved 不降级成员 active: false
    const { settleAttempt } = srv.runtimeTools
    const revSeatAttId = revStart.result.structuredContent.review.seats[0].attemptId
    const idem = await settleAttempt(projectRoot, "t-rev-fail", revSeatAttId, { exitedWithoutSubmit: true })
    assert.equal(idem.noop, true)
    assert.equal(idem.submitted, false)
    assert.equal(idem.seatFailed, true)

    await memberRegistry.registerMemberSession({
      mode: "direct",
      sessionKey: "agy:unobs-1",
      hostSessionId: "unobs-1",
      platform: "agy",
      attemptId: "att-cur",
      turnSeq: 3,
      leadConversationId: "lead-p1",
    })
    assert.equal(await memberRegistry.markMemberSessionSettled("agy:unobs-1", { expectedAttemptId: "att-old" }), false)
    assert.equal(await memberRegistry.markMemberSessionSettled("agy:unobs-1", { expectedTurnSeq: 2 }), false)
    assert.equal((await memberRegistry.lookupMemberByConvId("unobs-1")).active, true)
    // 直派续聊重新激活 active: true，且持久化归属篡改后批次查询立刻拒绝
    await memberRegistry.markMemberSessionSettled("agy:c-m1")
    assert.equal((await memberRegistry.lookupMemberByConvId("c-m1")).active, false)
    await srv.handleJsonRpcMessage({ jsonrpc: "2.0", id: 50, method: "tools/call", params: { name: "agent-dispatch", arguments: { action: "followup", sessionId: "c-m1", prompt: "reactivate" } } })
    assert.equal((await memberRegistry.lookupMemberByConvId("c-m1")).active, true)
    await memberRegistry.registerMemberSession({
      mode: "direct",
      batchId: "batch-cold-x",
      sessionKey: "agy:c-m2",
      hostSessionId: "c-m2",
      platform: "agy",
      leadConversationId: "lead-gamma",
    })
    const hijackedBatch = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 51,
      method: "tools/call",
      params: { name: "agent-status", arguments: { batchId: "batch-cold-x-re", action: "status" } },
    })
    assert.equal(hijackedBatch.result.isError, true)
    assert.equal(hijackedBatch.result.structuredContent.code, "FORBIDDEN_LEAD_MISMATCH")

    await p1Srv.close()
    await srv.close()
  })
})

test("MCP/Orchestrator 恢复与排空加固：直派冷恢复继承高代次与 resume、续派被拒恢复持久化状态、慢写流与 close 结算 drain", async () => {
  await withTempEnv(async ({ projectRoot, env }) => {
    const configStore = createAgyConfigStore({ env })
    await configStore.save({
      schema: "twr/v4-host-config",
      stations: {
        scout: { provider: "agy", model: "gemini-3.1-pro-high" },
        reviewer: { provider: "agy", model: "claude-sonnet-4-6" },
        expert: { provider: "agy", model: "gpt-5.3-codex" },
      },
      runtime: { logLevel: "off" },
    })
    const memberRegistry = createMemberRegistry({ env })

    // 1. 直派冷恢复继承原高 turnSeq（如 5 -> 6），且仅 6 可结案、续派被拒恢复持久化 state + dsh-acp 冷恢复走 resume
    const { DshAcpRunner } = await import("../transport/runners/dsh-acp.mjs")
    const { Duplex, PassThrough } = await import("node:stream")
    const seenMethods = []
    let rejectPromptTurn = false
    const c2s = new PassThrough()
    const s2c = new PassThrough()
    let activeAcpDuplex = null
    let acpSeq = 0
    const makeAcpDuplex = async () => {
      const dup = new Duplex({
        read() {},
        write(ch, _enc, cb) {
          c2s.write(ch)
          cb()
        },
      })
      activeAcpDuplex = dup
      return dup
    }
    s2c.on("data", (d) => {
      if (activeAcpDuplex && !activeAcpDuplex.destroyed) activeAcpDuplex.push(d)
    })
    let pendingPromptId = null
    c2s.on("data", (ch) => {
      for (const line of ch.toString("utf8").split("\n").filter(Boolean)) {
        const msg = JSON.parse(line)
        seenMethods.push(msg.method)
        if (
          msg.method === "dsh/configure_connection" ||
          msg.method === "initialize" ||
          msg.method === "session/close"
        ) {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }) + "\n")
        } else if (msg.method === "dsh/session_rename") {
          if (rejectPromptTurn) {
            s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "rename rejected" } }) + "\n")
          } else {
            s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }) + "\n")
          }
        } else if (msg.method === "dsh/get_plugin_config") {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { found: true, profile: "work", value: { stations: { builder: [{ provider: "openai", model: "gpt-5.3" }] } } } }) + "\n")
        } else if (msg.method === "dsh/list_models") {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { models: [{ provider: "openai", model: "gpt-5.3" }] } }) + "\n")
        } else if (msg.method === "session/new") {
          acpSeq += 1
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: `acp-sess-${acpSeq}` } }) + "\n")
        } else if (msg.method === "session/resume") {
          if (rejectPromptTurn) {
            s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "resume rejected" } }) + "\n")
          } else {
            s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }) + "\n")
          }
        } else if (msg.method === "session/prompt") {
          pendingPromptId = msg.id
        } else if (msg.method === "dsh/session_status") {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "session_status unavailable" } }) + "\n")
        }
      }
    })
    const acpRunner = new DshAcpRunner({ requireTwCli: false, connectStream: makeAcpDuplex })
    const wakes = []
    const { AgyConvRunner } = await import("../transport/runners/agy-conv.mjs")
    const baseSidecar = createFakeSidecarClient()
    let rejectAgySendTurn = false
    const agyFuSidecar = {
      stateBySession: baseSidecar.stateBySession,
      async request(method, params) {
        if (method === "agy/send_turn" && rejectAgySendTurn) {
          const err = new Error("agy turn rejected")
          err.confirmedNotStarted = true
          throw err
        }
        return baseSidecar.request(method, params)
      },
    }
    const srv = createMcpServer({
      env,
      configStore,
      memberRegistry,
      sidecarClient: agyFuSidecar,
      runners: [acpRunner, new AgyConvRunner({ sidecarClient: agyFuSidecar, stationsPath: () => configStore.configPath })],
      notifier: { notify: async (ev) => wakes.push(ev) },
      resolveCallerConvId: () => "lead-cold",
    })

    await memberRegistry.registerMemberSession({
      mode: "direct",
      active: false,
      sessionKey: "dsh:cold-high-1",
      hostSessionId: "cold-high-1",
      platform: "dsh",
      runnerId: "dsh-acp",
      model: "openai/gpt-5.3",
      batchId: "b-high",
      turnSeq: 5,
      leadConversationId: "lead-cold",
    })

    const coldFu = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "followup", sessionKey: "dsh:cold-high-1", prompt: "continue cold" } },
    })
    assert.equal(coldFu.result.structuredContent.ok, true)
    assert.ok(seenMethods.includes("session/resume"), "dsh-acp 冷恢复直派必须发送 session/resume")
    const afterFuRec = await memberRegistry.lookupSessionRecord("dsh:cold-high-1")
    assert.equal(afterFuRec.turnSeq, 6)
    assert.equal(afterFuRec.active, true)
    // 迟到旧 turnSeq=5 或高/低不同代次均不可提前结算 active
    assert.equal(await memberRegistry.markMemberSessionSettled("dsh:cold-high-1", { expectedTurnSeq: 5 }), false)
    assert.equal((await memberRegistry.lookupSessionRecord("dsh:cold-high-1")).active, true)

    // 先完成第 6 轮，再测试第 7 轮被拒时回滚持久化 turnSeq=6, active=false
    s2c.write(JSON.stringify({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } }) + "\n")
    for (let i = 0; i < 60 && !wakes.some((w) => w.event === "agent-batch-settled"); i += 1) {
      await new Promise((r) => setTimeout(r, 15))
    }
    assert.equal((await memberRegistry.lookupSessionRecord("dsh:cold-high-1")).active, false)

    rejectPromptTurn = true
    const rejFu = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "followup", sessionKey: "dsh:cold-high-1", prompt: "reject me" } },
    })
    assert.equal(rejFu.result.structuredContent.ok, false)
    assert.equal(rejFu.result.structuredContent.confirmedNotStarted, true)
    const rolledBack = await memberRegistry.lookupSessionRecord("dsh:cold-high-1")
    assert.equal(rolledBack.turnSeq, 6)
    assert.equal(rolledBack.active, false)

    // 1.5 P1-2/P1-3/P1-4 补强断言：
    // (a) markMemberSessionSettled 传入 expectedAttemptId / expectedTurnSeq 时，缺失或过高均返回 false
    await memberRegistry.registerMemberSession({
      mode: "direct",
      sessionKey: "dsh:cas-strict-1",
      hostSessionId: "cas-strict-1",
      platform: "dsh",
      leadConversationId: "lead-cold",
    })
    assert.equal(await memberRegistry.markMemberSessionSettled("dsh:cas-strict-1", { expectedAttemptId: "att-1" }), false)
    assert.equal(await memberRegistry.markMemberSessionSettled("dsh:cas-strict-1", { expectedTurnSeq: 1 }), false)
    await memberRegistry.registerMemberSession({
      mode: "direct",
      sessionKey: "dsh:cas-strict-1",
      hostSessionId: "cas-strict-1",
      platform: "dsh",
      attemptId: "att-2",
      turnSeq: 2,
      leadConversationId: "lead-cold",
    })
    assert.equal(await memberRegistry.markMemberSessionSettled("dsh:cas-strict-1", { expectedTurnSeq: 99 }), false)
    assert.equal(await memberRegistry.markMemberSessionSettled("dsh:cas-strict-1", { expectedTurnSeq: 2, expectedAttemptId: "att-2" }), true)

    // (b) 直派首发持久化必含 turnSeq: 1；revokeMemberSession 与 rollbackManagedAttempt 严格条件匹配
    const spawnTurn1 = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 201,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "spawn", projectRoot, tasks: [{ prompt: "direct turn1", station: "scout" }] } },
    })
    assert.equal(spawnTurn1.result.structuredContent.ok, true)
    const spawnedSk1 = spawnTurn1.result.structuredContent.members[0].sessionKey
    assert.equal((await memberRegistry.lookupSessionRecord(spawnedSk1))?.turnSeq, 1, "直派首发登记必须写入 turnSeq: 1")

    await memberRegistry.registerMemberSession({
      mode: "managed",
      sessionKey: "dsh:cond-rev",
      hostSessionId: "cond-rev",
      platform: "dsh",
      attemptId: "att-new",
    })
    assert.equal(await memberRegistry.revokeMemberSession("dsh:cond-rev", { expectedAttemptId: "att-old" }), false)
    assert.ok(await memberRegistry.lookupSessionRecord("dsh:cond-rev"))
    assert.equal(await memberRegistry.rollbackManagedAttempt("dsh:cond-rev", { expectedAttemptId: "att-new", restoreAttemptId: "att-prev" }), true)
    const rolledManaged = await memberRegistry.lookupSessionRecord("dsh:cond-rev")
    assert.equal(rolledManaged.mode, "managed")
    assert.equal(rolledManaged.attemptId, "att-prev")
    assert.equal(await memberRegistry.revokeMemberSession("dsh:cond-rev", { expectedAttemptId: "att-prev" }), true)

    // (c) 直派冷恢复原 active: true 会话在首次 resume 被拒后，恢复持久化 active: true 且不写 panel running，下次重试仍发 session/resume
    await memberRegistry.registerMemberSession({
      mode: "direct",
      active: true,
      sessionKey: "dsh:cold-active-1",
      hostSessionId: "cold-active-1",
      platform: "dsh",
      runnerId: "dsh-acp",
      model: "openai/gpt-5.3",
      batchId: "b-act",
      turnSeq: 4,
      leadConversationId: "lead-cold",
    })
    seenMethods.length = 0
    rejectPromptTurn = true
    const coldActRej = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 21,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "followup", sessionKey: "dsh:cold-active-1", prompt: "reject first resume" } },
    })
    assert.equal(coldActRej.result.structuredContent.confirmedNotStarted, true)
    const afterActRej = await memberRegistry.lookupSessionRecord("dsh:cold-active-1")
    assert.equal(afterActRej.active, true, "原 active: true 冷恢复被拒后必须保留 active: true")
    assert.equal(afterActRej.turnSeq, 4)

    // 下次重试仍必须发 session/resume 而非直接 followup
    seenMethods.length = 0
    rejectPromptTurn = false
    const retryResumeOk = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 22,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "followup", sessionKey: "dsh:cold-active-1", prompt: "retry resume" } },
    })
    assert.equal(retryResumeOk.result.structuredContent.ok, true)
    assert.ok(seenMethods.includes("session/resume"), "首次 resume 被拒后下次重试仍必须走 session/resume")
    s2c.write(JSON.stringify({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } }) + "\n")
    await new Promise((r) => setTimeout(r, 30))

    // 非活跃会话冷恢复被拒后写回面板状态也不得写成 running
    await memberRegistry.registerMemberSession({
      mode: "direct",
      active: false,
      sessionKey: "dsh:cold-inactive-panel",
      hostSessionId: "cold-inactive-panel",
      platform: "dsh",
      runnerId: "dsh-acp",
      model: "openai/gpt-5.3",
      batchId: "b-inact",
      turnSeq: 2,
      leadConversationId: "lead-cold",
    })
    rejectPromptTurn = true
    await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 23,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "followup", sessionKey: "dsh:cold-inactive-panel", prompt: "reject" } },
    })
    const panelSaved = JSON.parse(await fsp.readFile(memberRegistry.panelStatePath, "utf8"))
    assert.equal(panelSaved.sessions["cold-inactive-panel"]?.status, "done", "回滚非活跃会话时面板状态必须保持 done")

    // (d) 真实 tw-dispatch(run, followupToSessionId) 被宿拒绝 -> 按 prevAttemptId 回滚 member-convs 至旧 att-1 且保留 mode="managed"
    const addFuUnit = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 25,
      method: "tools/call",
      params: { name: "tw-unit", arguments: { projectRoot, taskId: "task-fu-rb", action: "add", unit: { id: "u-rb", title: "rb", kind: "code", writeScope: ["src/"], station: "scout" } } },
    })
    assert.equal(addFuUnit.result.structuredContent.ok, true, JSON.stringify(addFuUnit.result.structuredContent))
    const dispM1 = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 26,
      method: "tools/call",
      params: { name: "tw-dispatch", arguments: { projectRoot, taskId: "task-fu-rb", action: "run", unitId: "u-rb" } },
    })
    assert.equal(dispM1.result.structuredContent.ok, true, JSON.stringify(dispM1.result.structuredContent))
    const m1Sk = dispM1.result.structuredContent.sessionKey
    const m1HostId = m1Sk.split(":")[1]
    const m1Att = dispM1.result.structuredContent.attemptId
    const m1State = agyFuSidecar.stateBySession.get(m1HostId)
    m1State.runState = "RUN_STATE_IDLE"
    m1State.running = false
    m1State.stepCount = 2
    m1State.assistantCount = 1
    m1State.lastReply = "done"
    await srv.orchestrator.tickPollers()
    for (let i = 0; i < 60 && !wakes.some((w) => w.event === "twr-attempt-settled" && w.attemptId === m1Att); i += 1) {
      await new Promise((r) => setTimeout(r, 15))
    }
    const afterM1Rec = await memberRegistry.lookupSessionRecord(m1Sk)
    assert.equal(afterM1Rec.attemptId, m1Att)
    assert.equal(afterM1Rec.mode, "managed")
    const unlockM1 = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 260,
      method: "tools/call",
      params: { name: "tw-dispatch", arguments: { projectRoot, taskId: "task-fu-rb", action: "unlock", unitId: "u-rb", verificationNote: "停写确认后发起受管续派" } },
    })
    assert.equal(unlockM1.result.structuredContent.ok, true, JSON.stringify(unlockM1.result.structuredContent))
    rejectAgySendTurn = true
    const dispM2Rej = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 27,
      method: "tools/call",
      params: { name: "tw-dispatch", arguments: { projectRoot, taskId: "task-fu-rb", action: "run", unitId: "u-rb", followupToSessionId: m1Sk } },
    })
    assert.equal(dispM2Rej.result.structuredContent.ok, false, JSON.stringify(dispM2Rej.result.structuredContent))
    assert.equal(dispM2Rej.result.structuredContent.outcome, "rejected", JSON.stringify(dispM2Rej.result.structuredContent))
    const afterM2Rollback = await memberRegistry.lookupSessionRecord(m1Sk)
    assert.equal(afterM2Rollback.attemptId, m1Att, "真实 tw-dispatch(followup) 被拒必须把 member-convs.attemptId 还原到前序有效 att-1")
    assert.equal(afterM2Rollback.mode, "managed", "受管续派回滚必须保持 mode=managed")

    // 连续第二次受管续派也被宿拒绝 -> 依然必须还原到首轮有效 m1Att（绝不能退化到首次被拒实例 att-2）
    const dispM3Rej = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 270,
      method: "tools/call",
      params: { name: "tw-dispatch", arguments: { projectRoot, taskId: "task-fu-rb", action: "run", unitId: "u-rb", followupToSessionId: m1Sk } },
    })
    assert.equal(dispM3Rej.result.structuredContent.ok, false, JSON.stringify(dispM3Rej.result.structuredContent))
    assert.equal(dispM3Rej.result.structuredContent.outcome, "rejected", JSON.stringify(dispM3Rej.result.structuredContent))
    const afterM3Rollback = await memberRegistry.lookupSessionRecord(m1Sk)
    assert.equal(afterM3Rollback.attemptId, m1Att, "连续两次受管续派被拒后必须仍还原到首轮有效 attemptId")
    assert.equal(afterM3Rollback.mode, "managed")
    rejectAgySendTurn = false

    // 2. 启动第 7 轮（在途），然后由底层流被动断连（触发 onClose 加入 #retiredClients），验证 orchestrator.drain() 等完并保持 failed/activeProtection
    rejectPromptTurn = false
    const wakesBeforeClose = wakes.length
    const thirdFu = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "followup", sessionKey: "dsh:cold-high-1", prompt: "in flight on passive disconnect" } },
    })
    assert.equal(thirdFu.result.structuredContent.ok, true)
    activeAcpDuplex.emit("close")
    await srv.orchestrator.drain()
    assert.ok(wakes.length > wakesBeforeClose, "被动断连触发的在途 ACP 回合结算必须经 #retiredClients + orchestrator.drain() 彻底等待完成")
    const afterCloseRec = await memberRegistry.lookupSessionRecord("dsh:cold-high-1")
    assert.equal(afterCloseRec.active, true, "未确认停写的连接中断（transportLost）绝不把成员标成 active: false")

    // P1-3 补强：当前内存处于 failed 且 confirmedStopped=false (activeProtection=true) 时再次续派被拒，回滚必须维持 active: true 与面板 failed
    rejectPromptTurn = true
    const failProtectedRej = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 28,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "followup", sessionKey: "dsh:cold-high-1", prompt: "reject while protected" } },
    })
    assert.equal(failProtectedRej.result.structuredContent.outcome, "rejected")
    assert.equal(failProtectedRej.result.structuredContent.confirmedNotStarted, true)
    assert.equal((await memberRegistry.lookupSessionRecord("dsh:cold-high-1")).active, true, "failed 且未停写保护会话续派被拒回滚必须继续保留 active: true")
    const coldHighPanel = JSON.parse(await fsp.readFile(memberRegistry.panelStatePath, "utf8")).sessions["cold-high-1"]
    assert.equal(coldHighPanel?.status, "failed", "failed 且未停写保护会话续派被拒回滚后面板状态必须保持 failed")
    await srv.close()

    // 3. mcp/server.mjs close() 在真实背压（highWaterMark: 16 返回 false + 延迟 drain）下不丢失尾帧
    const { Writable } = await import("node:stream")
    const slowChunks = []
    let pendingWriteCbs = 0
    const slowOut = new Writable({
      highWaterMark: 16,
      write(chunk, _enc, cb) {
        pendingWriteCbs += 1
        setTimeout(() => {
          slowChunks.push(chunk.toString("utf8"))
          pendingWriteCbs -= 1
          cb()
        }, 35)
      },
    })
    const slowIn = new PassThrough()
    const slowSrv = createMcpServer({
      env,
      configStore,
      memberRegistry,
      sidecarClient: createFakeSidecarClient(),
      runners: [createFakeDshAcpRunner()],
      input: slowIn,
      output: slowOut,
    })
    slowIn.write(JSON.stringify({ jsonrpc: "2.0", id: 99, method: "ping", params: { pad: "x".repeat(64) } }) + "\n")
    slowIn.end()
    await slowSrv.close()
    assert.equal(pendingWriteCbs, 0)
    assert.match(slowChunks.join(""), /"id":99/)

    // 4. 阻塞中的 poller.tick() 异步副作用必须被 orchestrator.drain() 完整等待完成
    const { createOrchestrator } = await import("../transport/orchestrator.mjs")
    let tickInspectEntered = false
    let releaseSlowTick = null
    let pollerSideEffectDone = false
    const slowTickGate = new Promise((r) => { releaseSlowTick = r })
    const tickOrch = createOrchestrator({
      pollInitialMs: 5,
      pollBackoffMs: 5,
      watchdogIntervalMs: 0,
      runners: [
        {
          id: "agy-conv",
          platform: "agy",
          async readStations() {
            return { runner: "agy-conv", platform: "agy", connected: true, profile: "default", stations: { scout: [{ provider: "agy", model: "gemini-3.1-pro-high" }] }, models: [] }
          },
          async launch() {
            return { outcome: "accepted", sessionKey: "agy:slow-tick-1", session: { sessionKey: "agy:slow-tick-1", runner: "agy-conv", platform: "agy", hostSessionId: "slow-tick-1" }, needsPolling: true }
          },
          async inspect() {
            tickInspectEntered = true
            await slowTickGate
            return { state: "stopped", stepCount: 2, assistantCount: 1 }
          },
          async cancel() { return { state: "stopped" } },
        },
      ],
      onWakeLead: async () => {
        await new Promise((r) => setTimeout(r, 25))
        pollerSideEffectDone = true
      },
    })
    await tickOrch.spawnDirectBatch({ projectRoot, leadConversationId: "lead-tick", members: [{ prompt: "slow tick", station: "scout" }] })
    for (let i = 0; i < 60 && !tickInspectEntered; i += 1) await new Promise((r) => setTimeout(r, 5))
    assert.equal(tickInspectEntered, true)
    const drainPromise = tickOrch.drain()
    setTimeout(() => releaseSlowTick(), 20)
    await drainPromise
    assert.equal(pollerSideEffectDone, true, "阻塞中的 poller.tick() 及其异步唤醒副作用必须被 orchestrator.drain() 等完")
    tickOrch.close()

    // 5. configStore.getAgyNotStartedMs() 动态配置透传至 createOrchestrator
    const cfgPassStore = createAgyConfigStore({ env: { ...env, TWR_AGY_STATIONS_PATH: path.join(projectRoot, "cfg-pass.json") } })
    await cfgPassStore.save({
      schema: "twr/v4-host-config",
      stations: { scout: { provider: "agy", model: "gemini-3.1-pro-high" } },
      runtime: { logLevel: "off", agyNotStartedTimeoutMs: 25_000 },
    })
    assert.equal(cfgPassStore.getAgyNotStartedMs(), 25_000)
    const observedTimeouts = []
    const origGetNotStarted = cfgPassStore.getAgyNotStartedMs
    cfgPassStore.getAgyNotStartedMs = () => {
      const val = origGetNotStarted()
      observedTimeouts.push(val)
      return val
    }
    const cfgPassSidecar = createFakeSidecarClient()
    const cfgPassSrv = createMcpServer({
      env,
      configStore: cfgPassStore,
      memberRegistry,
      sidecarClient: cfgPassSidecar,
      runners: [createFakeDshAcpRunner(), new AgyConvRunner({ sidecarClient: cfgPassSidecar, stationsPath: () => cfgPassStore.configPath })],
      resolveCallerConvId: () => "lead-cfg-pass",
    })
    const cfgSpawn = await cfgPassSrv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 301,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "spawn", projectRoot, tasks: [{ prompt: "check timeout config", station: "scout" }] } },
    })
    assert.equal(cfgSpawn.result.structuredContent.ok, true)
    const cfgHostId = cfgSpawn.result.structuredContent.members[0].sessionKey.split(":")[1]
    cfgPassSidecar.stateBySession.set(cfgHostId, { exists: true, runState: "RUN_STATE_IDLE", running: false, stepCount: 0, assistantCount: 0 })
    await cfgPassSrv.orchestrator.tickPollers()
    assert.ok(observedTimeouts.includes(25_000), `Orchestrator 必须实时读取 configStore.getAgyNotStartedMs()，实际=${JSON.stringify(observedTimeouts)}`)
    await cfgPassStore.save({
      schema: "twr/v4-host-config",
      stations: { scout: { provider: "agy", model: "gemini-3.1-pro-high" } },
      runtime: { logLevel: "off", agyNotStartedTimeoutMs: 42_000 },
    })
    await cfgPassSrv.orchestrator.tickPollers()
    assert.ok(observedTimeouts.includes(42_000), `动态保存后 Orchestrator 必须读到最新 42_000，实际=${JSON.stringify(observedTimeouts)}`)
    await cfgPassSrv.close()
  })
})

test("直派合并回归：agent-dispatch 扁平单任务/字符串容错/cancel、纯只读 agent-status 拒 cancel 与废弃旧工具拒收", async () => {
  await withTempEnv(async ({ projectRoot, env }) => {
    const configStore = createAgyConfigStore({ env })
    await configStore.save({
      schema: "twr/v4-host-config",
      stations: {
        scout: { provider: "agy", model: "gemini-3.1-pro-high" },
        reviewer: [
          { provider: "agy", model: "gemini-3.1-pro-high" },
          { provider: "agy", model: "claude-sonnet-4-6" },
        ],
        expert: { provider: "agy", model: "claude-sonnet-4-6" },
      },
      runtime: { logLevel: "off" },
    })
    const memberRegistry = createMemberRegistry({ env })
    const rawSidecarClient = createFakeSidecarClient()
    const createdAgyPrompts = []
    const sidecarClient = {
      ...rawSidecarClient,
      async request(method, params = {}) {
        const res = await rawSidecarClient.request(method, params)
        if (method === "agy/create_session") {
          createdAgyPrompts.push({ sessionId: res.sessionId, model: params.model, prompt: params.prompt })
        }
        return res
      },
    }
    const { AgyConvRunner } = await import("../transport/runners/agy-conv.mjs")
    let activeLead = "lead-direct-1"
    const srv = createMcpServer({
      env,
      configStore,
      memberRegistry,
      sidecarClient,
      runners: [createFakeDshAcpRunner(), new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath })],
      resolveCallerConvId: () => activeLead,
    })

    // 1. 扁平单任务 spawn 成功
    const flatRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "agent-dispatch",
        arguments: {
          action: "spawn",
          projectRoot,
          station: "scout",
          title: "扁平单测",
          prompt: "检查状态流转",
        },
      },
    })
    assert.equal(flatRes.result.structuredContent.ok, true)
    assert.equal(flatRes.result.structuredContent.members.length, 1)
    const flatSessionKey = flatRes.result.structuredContent.members[0].sessionKey
    assert.ok(flatSessionKey)

    // 2. tasks 支持序列化 JSON 数组字符串（容错绕过数组嵌对象序列化限制）
    const jsonTasksRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "agent-dispatch",
        arguments: {
          action: "spawn",
          projectRoot,
          tasks: JSON.stringify([{ prompt: "字符串数组项1", station: "scout", title: "j1" }]),
        },
      },
    })
    assert.equal(jsonTasksRes.result.structuredContent.ok, true)
    assert.equal(jsonTasksRes.result.structuredContent.members.length, 1)

    // 2.1 扁平单任务同时传 station: "builder" 与精确 model 时，按精确 model 派发并保留 builder 工位注入同平台 scout 提示
    const overrideBuilderRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "agent-dispatch",
        arguments: {
          action: "spawn",
          projectRoot,
          station: "builder",
          model: "agy/claude-sonnet-4-6",
          title: "精确模型覆盖builder",
          prompt: "用指定模型执行builder任务",
        },
      },
    })
    assert.equal(overrideBuilderRes.result.structuredContent.ok, true)
    const overrideBuilderMember = overrideBuilderRes.result.structuredContent.members[0]
    assert.equal(overrideBuilderMember.platform, "agy")
    assert.equal(overrideBuilderMember.model, "agy/claude-sonnet-4-6")
    const builderCaptured = createdAgyPrompts.at(-1)
    assert.match(builderCaptured.prompt, /优先选用同平台 scout 配置模型 agy\/gemini-3\.1-pro-high/)

    // 2.2 批量任务带顶层 station: "scout" 且子任务指定精确 model 时，按精确 model 派发且保留 scout 工位（不注入二级 scout 提示）
    const batchOverrideScoutRes = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "agent-dispatch",
        arguments: {
          action: "spawn",
          projectRoot,
          station: "scout",
          tasks: [{ title: "精确模型覆盖scout", model: "agy/claude-sonnet-4-6", prompt: "用指定模型执行scout任务" }],
        },
      },
    })
    assert.equal(batchOverrideScoutRes.result.structuredContent.ok, true)
    const batchOverrideScoutMember = batchOverrideScoutRes.result.structuredContent.members[0]
    assert.equal(batchOverrideScoutMember.platform, "agy")
    assert.equal(batchOverrideScoutMember.model, "agy/claude-sonnet-4-6")
    const scoutCaptured = createdAgyPrompts.at(-1)
    assert.equal(scoutCaptured.prompt, "用指定模型执行scout任务")

    // 3. 参数冲突与坏参数拦截（同时传 prompt 与 tasks / 坏 JSON / 空入参 / 未知 action）
    for (const [idx, badArgs] of [
      { action: "spawn", prompt: "p", tasks: [{ prompt: "q" }] },
      { action: "spawn", tasks: [{ prompt: "q", station: "tier:junior" }] },
      { action: "spawn", tasks: "{bad json" },
      { action: "spawn" },
      { action: "unknown-act" },
    ].entries()) {
      const badRes = await srv.handleJsonRpcMessage({
        jsonrpc: "2.0",
        id: 10 + idx,
        method: "tools/call",
        params: { name: "agent-dispatch", arguments: badArgs },
      })
      assert.equal(badRes.result.isError, true)
      assert.equal(badRes.result.structuredContent.code, "INVALID_PARAMS")
    }

    // 4. agent-status 严守纯只读：传 action="cancel" 必须直接拒收且零副作用
    const statusCancelReject = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: { name: "agent-status", arguments: { sessionKey: flatSessionKey, action: "cancel" } },
    })
    assert.equal(statusCancelReject.result.isError, true)
    assert.equal(statusCancelReject.result.structuredContent.code, "INVALID_PARAMS")
    assert.equal((await memberRegistry.lookupMemberByConvId(flatSessionKey.split(":")[1])).active, true)

    // 5. 跨 Lead 调用 agent-dispatch(cancel) 必须拦截 FORBIDDEN_LEAD_MISMATCH
    activeLead = "lead-direct-other"
    const crossCancelReject = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 21,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "cancel", sessionKey: flatSessionKey } },
    })
    assert.equal(crossCancelReject.result.isError, true)
    assert.equal(crossCancelReject.result.structuredContent.code, "FORBIDDEN_LEAD_MISMATCH")

    // 6. 原 Lead 调用 agent-dispatch(cancel) 正常取消，随后仅剩 status/result 可读
    activeLead = "lead-direct-1"
    const okCancel = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 22,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "cancel", sessionKey: flatSessionKey } },
    })
    assert.equal(okCancel.result.structuredContent.ok, true)

    // 7. 尝试介入 managed 会话拦截 MANAGED_SESSION_FORBIDDEN
    await memberRegistry.registerMemberSession({
      mode: "managed",
      sessionKey: "agy:managed-cancel-1",
      hostSessionId: "managed-cancel-1",
      platform: "agy",
      attemptId: "att-m-1",
      taskId: "t-m-1",
    })
    const managedCancel = await srv.handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 23,
      method: "tools/call",
      params: { name: "agent-dispatch", arguments: { action: "cancel", sessionKey: "agy:managed-cancel-1" } },
    })
    assert.equal(managedCancel.result.isError, true)
    assert.equal(managedCancel.result.structuredContent.code, "MANAGED_SESSION_FORBIDDEN")

    // 8. 已删除的旧工具名（agent-models / agent-spawn / agent-followup）必须返回 -32602 未知工具错误
    for (const [idx, legacyTool] of ["agent-models", "agent-spawn", "agent-followup"].entries()) {
      const legacyRes = await srv.handleJsonRpcMessage({
        jsonrpc: "2.0",
        id: 30 + idx,
        method: "tools/call",
        params: { name: legacyTool, arguments: {} },
      })
      assert.equal(legacyRes.error?.code, -32602, `${legacyTool} 必须返回 -32602 未知工具错误`)
    }

    await srv.close()
  })
})

test("MCP 看板优先呈现 Markdown 并保留 JSON，AGY 返工默认续派原写者", async () => {
  await withTempEnv(async ({ projectRoot, env }) => {
    const scope = { projectRoot, taskId: "t-board-markdown" }
    const configStore = createAgyConfigStore({ env })
    await configStore.save({
      schema: "twr/v4-host-config",
      stations: { scout: { provider: "agy", model: "gemini-3.1-pro-high" } },
      runtime: { logLevel: "off" },
    })
    const sidecarClient = createFakeSidecarClient()
    const memberRegistry = createMemberRegistry({ env })
    const { AgyConvRunner } = await import("../transport/runners/agy-conv.mjs")
    const srv = createMcpServer({
      env, configStore, memberRegistry,
      runners: [createFakeDshAcpRunner(), new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath })],
      readLeadConvIdFn: () => "lead-board",
    })
    const call = async (name, args) => {
      const response = await callMcpTool(srv, name, args)
      assert.equal(response.error, undefined)
      assert.equal(response.result.structuredContent.ok, true, JSON.stringify(response.result.structuredContent))
      return response.result
    }
    const board = async (args) => {
      const result = await call("tw-board", args)
      assert.deepEqual(result.content, [{ type: "text", text: result.structuredContent.markdown }])
      return result.structuredContent
    }
    try {
      const global = await board({})
      assert.ok(global.roster.runners["dsh-acp"].connected)
      assert.match(global.markdown, /在线模型/)
      await call("tw-unit", { ...scope, action: "add", unit: { id: "u1", kind: "research", focus: "验证看板" } })
      await fsp.mkdir(path.join(projectRoot, ".team-work/tasks/old-hidden"))
      const project = await board({ projectRoot })
      assert.ok(project.tasks.some((task) => task.taskId === "old-hidden"))
      assert.match(project.markdown, /legacy-or-incomplete：1/)
      assert.doesNotMatch(project.markdown, /old-hidden/)

      const runArgs = { ...scope, action: "run", unitId: "u1" }
      const { structuredContent: original } = await call("tw-dispatch", runArgs)
      assert.match(original.sessionKey, /^agy:/)
      const hostSessionId = original.sessionKey.split(":")[1]
      const body = "# 报告 | `原样`\n\n```txt\n<raw> & \\path\n```\n"
      const submission = { ...scope, status: "completed", summary: "交付报告", reportMarkdown: body }
      await memberRegistry.recordCallerBinding(hostSessionId, "tw-submit", submission, { attemptId: original.attemptId })
      const { structuredContent: delivery } = await call("tw-submit", submission)
      sidecarClient.stateBySession.set(hostSessionId, {
        exists: true, runState: "RUN_STATE_RUNNING", running: true, stepCount: 1, assistantCount: 0,
      })
      await srv.orchestrator.tickPollers()
      sidecarClient.stateBySession.set(hostSessionId, {
        exists: true, runState: "RUN_STATE_IDLE", running: false, stepCount: 2, assistantCount: 1,
      })
      await srv.orchestrator.tickPollers()

      const taskBoard = await board(scope)
      assert.equal(taskBoard.projection.rows[0].latestSessionKey, original.sessionKey)
      assert.ok(taskBoard.markdown.includes(original.sessionKey))
      const report = await board({ ...scope, reportId: delivery.deliveryId })
      assert.equal(report.report.content, body)
      assert.equal(report.taskSummary.unitCounts.done, 1)
      assert.equal(report.taskSummary.unitCounts.reviewing, 0)
      assert.ok(report.markdown.endsWith("\n\n" + body))

      const { structuredContent: rework } = await call("tw-dispatch", runArgs)
      assert.equal(rework.autoFollowup, true)
      assert.equal(rework.sessionKey, original.sessionKey)
      assert.notEqual(rework.attemptId, original.attemptId)
    } finally {
      await srv.close()
    }
  })
})
