import assert from "node:assert/strict"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import vm from "node:vm"
import { fileURLToPath } from "node:url"

import { apply, Config, name as PLUGIN_NAME, readDshStationsSnapshot } from "../hosts/dsh/index.mjs"
import { createMemberMessageGuard } from "../hosts/dsh/member-message-guard.mjs"
import { readTask } from "../runtime/store.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BADGE_JS_PATH = path.resolve(__dirname, "../hosts/dsh/client/badge.js")

function messageGuardFixture(t, overrides = {}) {
  const binding = {
    mode: "managed", hostSessionId: "member-fixture", sessionKey: "dsh:member-fixture",
    projectRoot: "/fixture", taskId: "fixture-task", attemptId: "att-001", leadConversationId: "lead-fixture",
  }
  const task = {
    attempts: { "att-001": {
      attemptId: binding.attemptId, sessionKey: binding.sessionKey,
      role: "owner", unitId: "fixture-unit", transportState: "prepared", launchPending: true,
    } },
    units: { "fixture-unit": { currentAttemptId: binding.attemptId, status: "running" } },
  }
  const agent = { id: binding.hostSessionId }
  const state = { activeAttemptId: binding.attemptId, nextCalls: 0 }
  const signal = new AbortController().signal
  const guard = createMemberMessageGuard({
    async resolveName(caller, name, actualSignal) {
      assert.equal(caller, agent)
      assert.equal(actualSignal, signal)
      return name === "lead" ? binding.leadConversationId : name
    },
    async readTask(root, id) {
      assert.equal(root, binding.projectRoot)
      assert.equal(id, binding.taskId)
      return task
    },
    getActiveAttemptId: () => state.activeAttemptId,
    ...overrides,
  })
  t.after(() => guard.dispose())
  guard.bind(binding)
  const event = (type, turn, step) => guard.observe({ id: agent.id }, { type, data: { turn, step } })
  const send = (recipient = "lead", message = "测试消息", exec = {}, next = () => {
    state.nextCalls += 1
    return "native-result"
  }) => guard.execute({ name: "send_message", agent, arguments: { agent: recipient, message }, signal, ...exec }, next)
  return { guard, binding, task, agent, state, event, send }
}

function assertMemberMessageDeferred(result) {
  const message = result?.error?.message
  assert.match(message ?? "", /本次未投递.*后续 Step 重发/)
  assert.deepEqual(result, {
    isError: true,
    error: { message, info: { name: "MemberMessageDeferred", code: "TWR_MEMBER_MESSAGE_DEFERRED" } },
    content: [{ type: "text", text: message }],
  })
}

test("DSH 成员消息：同 Step 并发均软拦，下一 Step 并发只投递一次", async (t) => {
  const { event, send, state } = messageGuardFixture(t)
  event("step/start", 1, 1)
  for (const result of await Promise.all([send(), send("lead-fixture", "改了正文")])) {
    assertMemberMessageDeferred(result)
  }
  assert.equal(state.nextCalls, 0)
  event("step/end", 1, 1)
  event("step/start", 1, 2)
  const results = await Promise.all([send("lead-fixture"), send()])
  assert.equal(results.filter((result) => result === "native-result").length, 1)
  assertMemberMessageDeferred(results.find((result) => result !== "native-result"))
  assert.equal(state.nextCalls, 1)
})

test("DSH 成员消息：缺事件、畸形或其他会话的事件不构成拦截证据", async (t) => {
  const { guard, event, send, state } = messageGuardFixture(t)
  assert.equal(await send(), "native-result")
  guard.observe({ id: "other-fixture" }, { type: "step/start", data: { turn: 1, step: 1 } })
  event("step/start", "1", 1)
  event("step/start", 1)
  event("turn/start", 1, 1)
  event("step/end", 1, 1)
  assert.equal(await send(), "native-result")
  event("step/start", 1, 1)
  assertMemberMessageDeferred(await send())
  assert.equal(state.nextCalls, 2)
})

test("DSH 成员消息：重复及迟到事件不能重开 Step 或重发许可", async (t) => {
  const { event, send, state } = messageGuardFixture(t)
  event("step/start", 2, 1)
  assertMemberMessageDeferred(await send())
  event("step/end", 2, 1)
  event("step/start", 2, 1)
  assert.equal(await send(), "native-result", "已关闭且无法证实的 Step 交回宿主")
  event("step/start", 2, 2)
  assert.equal(await send(), "native-result", "正常下一步仍可确认一次")
  event("step/start", 2, 2)
  event("step/end", 2, 1)
  event("turn/end", 1)
  assertMemberMessageDeferred(await send())
  assert.equal(state.nextCalls, 2)
})

test("DSH 成员消息：同 turn 跨中间 Step 放行一次、同 Step 并发不搭便车，跨 turn 或续派不沿用旧许可", async (t) => {
  const { guard, binding, task, event, send, state } = messageGuardFixture(t)
  event("step/start", 1, 1)
  assertMemberMessageDeferred(await send())
  // 重复绑定不更换已冻结的 Lead，也不刷新当前步。
  guard.bind({ ...binding, leadConversationId: "other-lead" })
  assertMemberMessageDeferred(await send())

  // 跳过 Step 2（期间做其他工具调用，未发消息），在更晚的 Step 3 重发应放行一次，且同 Step 并发第二条不搭便车、不种新 hint。
  event("step/end", 1, 1)
  event("step/start", 1, 2)
  event("step/end", 1, 2)
  event("step/start", 1, 3)
  const step3Results = await Promise.all([send("lead-fixture", "跨步重发"), send("lead", "同步并发搭便车")])
  assert.equal(step3Results.filter((result) => result === "native-result").length, 1)
  assertMemberMessageDeferred(step3Results.find((result) => result !== "native-result"))
  assert.equal(state.nextCalls, 1)

  // Step 3 的并发软拦不种下新 hint，因此 Step 4 再发新消息必须重新软拦一次。
  event("step/end", 1, 3)
  event("step/start", 1, 4)
  assertMemberMessageDeferred(await send("lead", "放行后更晚步再发"))
  assert.equal(state.nextCalls, 1)

  // 回合结束后迟到事件不能重开 Step；跨新 turn 不继承上一 turn 的 hint 或放行水位。
  event("turn/end", 1)
  event("step/start", 1, 5)
  assert.equal(await send(), "native-result", "回合结束后旧事件不能重开")
  event("step/start", 2, 5)
  assertMemberMessageDeferred(await send())

  // 即使未收到 turn/end，直接进入更新 turn 也不继承旧 turn 的 hint。
  event("step/start", 3, 6)
  assertMemberMessageDeferred(await send())

  const attemptId = "att-002"
  task.attempts[attemptId] = { ...task.attempts[binding.attemptId], attemptId }
  task.units["fixture-unit"].currentAttemptId = attemptId
  state.activeAttemptId = attemptId
  assert.equal(await send(), "native-result", "内存轮次不一致时放行")
  guard.bind({ ...binding, attemptId })
  assert.equal(await send(), "native-result", "续派必须重新观察 Step")
  event("step/start", 3, 7)
  guard.forget(binding.sessionKey, binding.attemptId)
  assertMemberMessageDeferred(await send())
  guard.forget(binding.sessionKey, attemptId)
  assert.equal(await send(), "native-result", "撤销当前绑定后放行")
  assert.equal(state.nextCalls, 5)
})

test("DSH 成员消息：非目标调用和缺失受管资格一律交回原工具", async (t) => {
  const { guard, binding, task, agent, event, send, state } = messageGuardFixture(t)
  const attempt = task.attempts[binding.attemptId]
  event("step/start", 1, 1)
  assert.equal(await send("peer-fixture"), "native-result")
  assert.equal(await send("lead", "正文", { name: "other_tool" }), "native-result")
  assert.equal(await send("", "正文"), "native-result")
  assert.equal(await send("lead", 42), "native-result")
  assert.equal(await send("lead", "正文", { signal: AbortSignal.abort() }), "native-result")
  assert.equal(await send("lead", "正文", { agent: { id: "unbound-fixture" } }), "native-result")
  agent.session = { header: { parentSession: "other-lead" } }
  assert.equal(await send(), "native-result")
  agent.session.header.parentSession = binding.leadConversationId
  attempt.submittedDigest = "fixture-digest"
  assert.equal(await send(), "native-result")
  delete attempt.submittedDigest
  attempt.identityInvalidated = true
  assert.equal(await send(), "native-result")
  delete attempt.identityInvalidated
  assertMemberMessageDeferred(await send())

  guard.forget(binding.sessionKey, binding.attemptId)
  guard.bind({ ...binding, mode: "direct" })
  event("step/start", 1, 2)
  assert.equal(await send(), "native-result")
  assert.equal(state.nextCalls, 10)
})

test("DSH 成员消息：普通审查和专家仅在本轮席位仍有效时软拦", async (t) => {
  for (const role of ["reviewer", "expert"]) {
    const { binding, task, event, send, state } = messageGuardFixture(t)
    const reviewId = "rev-fixture"
    const seatId = "seat-fixture"
    const seat = { seatId, attemptId: binding.attemptId, sessionKey: binding.sessionKey, status: "running" }
    Object.assign(task.attempts[binding.attemptId], { role, reviewId, seatId })
    task.reviews = { [reviewId]: { seats: [seat] } }
    event("step/start", 1, 1)
    assertMemberMessageDeferred(await send())
    seat.invalidatedReason = "撤销夹具"
    assert.equal(await send(), "native-result", role)
    assert.equal(state.nextCalls, 1, role)
  }
})

test("DSH 成员消息：解析、读盘及守卫异常 fail-open，下游异常原样传递且不重试", async (t) => {
  const failure = new Error("夹具故障")
  for (const [dependency, fail] of [
    ["resolveName", async () => { throw failure }],
    ["readTask", async () => { throw failure }],
    ["getActiveAttemptId", () => { throw failure }],
  ]) {
    const { event, send, state } = messageGuardFixture(t, { [dependency]: fail })
    event("step/start", 1, 1)
    assert.equal(await send(), "native-result", dependency)
    assert.equal(state.nextCalls, 1, dependency)
  }

  const { event, send } = messageGuardFixture(t, { readTask: async () => { throw failure } })
  event("step/start", 1, 1)
  const nativeError = new Error("原生工具失败")
  let nextCalls = 0
  await assert.rejects(send("lead", "正文", {}, () => {
    nextCalls += 1
    throw nativeError
  }), (error) => error === nativeError)
  assert.equal(nextCalls, 1)
})

test("DSH 成员消息：异步读盘期间 Step 结束，不消耗新 Step 的许可", async (t) => {
  const { promise: reading, resolve: markReading } = Promise.withResolvers()
  const { promise: release, resolve: finishReading } = Promise.withResolvers()
  const { task, event, send, state } = messageGuardFixture(t, {
    async readTask() {
      markReading()
      await release
      return task
    },
  })
  event("step/start", 1, 1)
  const inFlight = send()
  await reading
  event("step/end", 1, 1)
  event("step/start", 1, 2)
  finishReading()
  assert.equal(await inFlight, "native-result")
  assertMemberMessageDeferred(await send())
  assert.equal(state.nextCalls, 1)
})

async function withTempProject(fn) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-hosts-dsh-"))
  try {
    return await fn(root)
  } finally {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
}

function createFakeDshHost({ stations = {}, models = [] } = {}) {
  const registeredTools = new Map()
  const registeredSkills = []
  const promptSections = []
  const activeRecords = new Map()
  const sessionHeaders = new Map()
  const persistedHeaders = new Map()
  const launchedSubagents = []
  let childSeq = 0

  const activeAgents = new Map()
  const sessions = {
    currentSessionId: "lead-main-1",
    get(id) {
      return activeRecords.get(id) ?? null
    },
    async flush(sess) {
      return Boolean(sess)
    },
    forParent(parentId) {
      return [...activeRecords.values()].filter((r) => r.header?.parentSession === parentId)
    },
    async list() {
      return [...activeRecords.values()]
    },
  }
  const agents = {
    get(id) {
      return activeAgents.get(id) ?? null
    },
  }

  function projectRootFallback(opts) {
    return opts?.cwd || ""
  }

  const sessionPersistence = {
    async stat(id) {
      const h = persistedHeaders.get(id)
      return h ? { header: h } : null
    },
    async readHeader(id) {
      return persistedHeaders.get(id) ?? null
    },
    async flush() {
      return true
    },
  }

  const llm = {
    listProviders() {
      return [{ id: "openai", name: "OpenAI" }, { id: "anthropic", name: "Anthropic" }]
    },
    listModels(providerId) {
      if (providerId === "openai") return [{ id: "gpt-5.3", family: "gpt" }]
      if (providerId === "anthropic") return [{ id: "claude-sonnet-4-6", family: "claude" }]
      return []
    },
    async resolveCallConfig(opts) {
      return {
        provider: opts.provider,
        model: opts.model,
        ...(opts.effort ? { reasoningEffort: opts.effort } : {}),
      }
    },
  }

  const eventListeners = new Map()

  const subagents = {
    async resolveName(caller, name) {
      return name === "lead" ? caller.session.header.parentSession : name
    },
    listModels: async () => models,
    resolveMaxDepth: () => 2,
    getProvider: (name) =>
      name === "spawn"
        ? {
            name: "spawn",
            continuable: true,
          }
        : null,
    startActivation(opts) {
      const id = opts.childId || `dsh-sub-${++childSeq}`
      // 模拟真实 DSH Session 对象：无人工 active/stopped/endedAt 字段
      const rec = {
        id,
        header: {
          id,
          parentSession: opts.parent?.id || opts.parentSessionId || "lead-main-1",
          cwd: projectRootFallback(opts),
        },
        messages: opts.prompt,
        model: opts.agentOptions,
      }
      activeRecords.set(id, rec)
      sessionHeaders.set(id, rec.header)
      persistedHeaders.set(id, { id, parentSession: rec.header.parentSession })
      const agentObj = {
        id,
        status: "running",
        phase: { kind: "running" },
        inbox: { hasPending: false },
        session: rec,
      }
      activeAgents.set(id, agentObj)
      let settleFn
      const completionPromise = new Promise((resolve) => {
        settleFn = resolve
      })
      launchedSubagents.push({
        id,
        opts,
        agent: agentObj,
        finish(text = "完成") {
          agentObj.status = "idle"
          agentObj.phase = { kind: "idle" }
          for (const h of eventListeners.get("agent/status") ?? []) h({ agent: agentObj, status: "idle" })
          settleFn({ text, lastText: text })
        },
      })
      return { id, childId: id, done: completionPromise, result: completionPromise }
    },
    async sendMessage(_parent, childId, _msg) {
      const existing = activeAgents.get(childId)
      if (existing) {
        existing.status = "running"
        existing.phase = { kind: "running" }
      }
      for (const h of eventListeners.get("agent/status") ?? []) {
        if (existing) h({ agent: existing, status: "running" })
      }
      return { messageId: `msg-${childId}-fu` }
    },
    async interrupt(id, authority) {
      if (!authority || authority.kind !== "ancestor" || !authority.agent || agents.get(authority.agent.id) !== authority.agent || authority.agent.id === id) {
        throw new Error("UNAUTHORIZED interrupt authority")
      }
      activeRecords.get(id)
      return { ok: true, interrupted: true }
    },
  }

  const ctx = {
    config: { stations },
    profileContext: { name: "work" },
    sessions,
    subagents,
    agents,
    llm,
    sessionPersistence,
    on(eventName, handler) {
      if (!eventListeners.has(eventName)) eventListeners.set(eventName, new Set())
      eventListeners.get(eventName).add(handler)
      return () => eventListeners.get(eventName)?.delete(handler)
    },
    emitSessionEvent(session, ev) {
      for (const h of eventListeners.get("session/event") ?? []) h(session, ev)
    },
    emitAgentStatus(id, status) {
      const existing = activeAgents.get(id) ?? { id, inbox: { hasPending: false } }
      existing.status = status
      existing.phase = { kind: status }
      activeAgents.set(id, existing)
      for (const h of eventListeners.get("agent/status") ?? []) h({ agent: existing, status })
    },
    tools: {
      register(def) {
        // 严格模拟真实 DSH ToolsService 对 output.schema 的硬校验
        if (!def?.output || typeof def.output.schema !== "object" || def.output.schema === null) {
          throw new Error("unsupported JSON schema: schema must be a schema object")
        }
        registeredTools.set(def.name, def)
        return () => registeredTools.delete(def.name)
      },
    },
    skills: {
      register(desc) {
        if (typeof desc?.source !== "string" || !desc.source) {
          throw new Error(`loaded skill "${desc?.name}" source must be a string`)
        }
        registeredSkills.push(desc)
        return () => {
          const i = registeredSkills.indexOf(desc)
          if (i >= 0) registeredSkills.splice(i, 1)
        }
      },
    },
    systemPrompt: {
      section(sec) {
        promptSections.push(sec)
        return () => {}
      },
    },
    settings: {
      configure() {
        return () => {}
      },
    },
    logger: { warn() {}, info() {} },
  }

  return {
    ctx,
    registeredTools,
    registeredSkills,
    promptSections,
    launchedSubagents,
    eventListeners,
    dispatchNativeTool(exec, next) {
      const listeners = [...(eventListeners.get("tools/execute") ?? [])]
      return listeners.reduceRight((chain, listener) => () => listener(exec, chain), next)()
    },
    makeExec(agentId, cwd, parentSession = null) {
      if (!activeAgents.has(agentId)) {
        activeAgents.set(agentId, {
          id: agentId,
          session: {
            header: {
              id: agentId,
              cwd,
              ...(parentSession ? { parentSession } : {}),
            },
          },
        })
      } else {
        const cur = activeAgents.get(agentId)
        if (!cur.session) cur.session = { header: { id: agentId } }
        if (!cur.session.header) cur.session.header = { id: agentId }
        if (cwd) cur.session.header.cwd = cwd
        if (parentSession) cur.session.header.parentSession = parentSession
      }
      return {
        agent: activeAgents.get(agentId),
        signal: new AbortController().signal,
      }
    },
  }
}

test("hosts/dsh settings Config 与 readDshStationsSnapshot 支持 6 工位并禁止 agy", () => {
  assert.equal(PLUGIN_NAME, "team-work-dsh")
  const valid = {
    stations: {
      scout: { provider: "deepseek", model: "deepseek-chat" },
      builder: [
        { provider: "deepseek", model: "deepseek-reasoner", effort: "high", family: "deepseek" },
      ],
      reviewer: { provider: "openai", model: "gpt-5" },
      expert: { provider: "anthropic", model: "claude-opus-4-6" },
    },
  }
  const parsed = Config(valid)
  const snapParsed = readDshStationsSnapshot({}, parsed)
  assert.ok(snapParsed.scout)

  const snap = readDshStationsSnapshot({ config: valid }, {})
  assert.equal(snap.builder[0].effort, "high")
  assert.equal(snap.reviewer[0].provider, "openai")

  assert.throws(
    () => Config({ stations: { scout: { provider: "agy", model: "gemini-3-pro" } } }),
    /agy/i,
  )
  assert.throws(
    () => Config({ stations: { scout: { provider: "agy ", model: "gemini-3-pro" } } }),
    /agy|pattern/i,
  )
})

test("hosts/dsh apply 注册精确 4 工具、拦截成员控制权、自动绑定 tw-submit 并干净清理", async () => {
  await withTempProject(async (projectRoot) => {
    const wakes = []
    let resolveSettledWake
    const settledWakePromise = new Promise((resolve) => {
      resolveSettledWake = resolve
    })
    const host = createFakeDshHost({
      stations: {
        scout: { provider: "deepseek", model: "deepseek-chat" },
        builder: { provider: "openai", model: "gpt-5.3" },
        reviewer: { provider: "anthropic", model: "claude-sonnet-4-6" },
        expert: { provider: "google", model: "gemini-3.1-pro" },
      },
    })

    const dispose = await apply(host.ctx, {}, {
      userRulesDir: path.join(projectRoot, "empty-user-rules"),
      onWakeLead: (ev) => {
        wakes.push(ev)
        if (ev?.event === "twr-attempt-settled") {
          resolveSettledWake?.(ev)
        }
      },
    })

    assert.deepEqual([...host.registeredTools.keys()].sort(), ["tw-board", "tw-dispatch", "tw-submit", "tw-unit"])
    assert.equal(host.registeredSkills.length, 1)
    assert.equal(host.registeredSkills[0].source, "team-work-runtime")
    const sharedSkillDir = path.resolve(__dirname, "../skills/team-work")
    assert.deepEqual(host.registeredSkills[0].resourceBase, { kind: "directory", path: sharedSkillDir })
    assert.equal(host.registeredSkills[0].content, await fsp.readFile(path.join(sharedSkillDir, "SKILL.md"), "utf8"))
    assert.equal(host.promptSections.length, 1)

    const twBoard = host.registeredTools.get("tw-board")
    const twUnit = host.registeredTools.get("tw-unit")
    const twDispatch = host.registeredTools.get("tw-dispatch")
    const twSubmit = host.registeredTools.get("tw-submit")
    const leadExec = host.makeExec("lead-main-1", projectRoot)

    // 0. 验证通过 llm.listProviders + llm.listModels 拉取到在线模型
    const rosterRes = await twBoard.execute({}, leadExec)
    assert.equal(rosterRes.ok, true)
    assert.ok(rosterRes.roster.models.some((m) => m.provider === "openai" && m.model === "gpt-5.3"))
    assert.match(rosterRes.markdown, /在线 Runner：dsh-local/)
    assert.deepEqual(twBoard.output.render({}, rosterRes), [{ type: "text", text: rosterRes.markdown }])

    // 1. Lead 通过 exec cwd 自动补全 projectRoot 并建包 + 派发
    const addRes = await twUnit.execute(
      {
        taskId: "t-dsh-1",
        taskTitle: "DSH 原生集成验证",
        action: "add",
        unit: { id: "u1", title: "核心实施", writeScope: ["src/"], station: "builder" },
      },
      leadExec,
    )
    assert.equal(addRes.ok, true)

    const dispatchRes = await twDispatch.execute(
      { taskId: "t-dsh-1", action: "run", unitId: "u1" },
      leadExec,
    )
    assert.equal(dispatchRes.ok, true)
    assert.equal(host.launchedSubagents.length, 1)

    const child = host.launchedSubagents[0]
    const memberExec = host.makeExec(child.id, projectRoot, "lead-main-1")
    const sendLead = () => host.dispatchNativeTool({
      ...memberExec, name: "send_message", arguments: { agent: "lead", message: "阻塞求助" },
    }, () => "native-result")
    host.ctx.sessions.currentSessionId = "other-lead-session"
    host.ctx.emitSessionEvent(child.agent.session, { type: "step/start", data: { turn: 1, step: 1 } })
    assertMemberMessageDeferred(await sendLead())
    const failedSubmit = await twSubmit.execute(
      { taskId: "t-dsh-1", unitId: "wrong-unit", status: "blocked", summary: "无效交卷" }, memberExec,
    )
    assert.equal(failedSubmit.code, "UNIT_MISMATCH")
    assertMemberMessageDeferred(await sendLead())

    // 2. 子代理尝试调 tw-unit / tw-dispatch 被拦截 FORBIDDEN_FOR_MEMBER
    const memberUnitTry = await twUnit.execute(
      { taskId: "t-dsh-1", action: "finish", unitId: "u1" },
      memberExec,
    )
    assert.equal(memberUnitTry.ok, false)
    assert.equal(memberUnitTry.code, "FORBIDDEN_FOR_MEMBER")

    const memberDispatchTry = await twDispatch.execute(
      { taskId: "t-dsh-1", action: "run", unitId: "u1" },
      memberExec,
    )
    assert.equal(memberDispatchTry.ok, false)
    assert.equal(memberDispatchTry.code, "FORBIDDEN_FOR_MEMBER")

    // 3. Lead 顶层会话误调 tw-submit，反查不到对应 attempt，被 MISSING_ATTEMPT_BINDING 拦截
    const leadSubmitTry = await twSubmit.execute(
      { taskId: "t-dsh-1", unitId: "u1", status: "completed", summary: "伪造交卷" },
      leadExec,
    )
    assert.equal(leadSubmitTry.ok, false)
    assert.equal(leadSubmitTry.code, "MISSING_ATTEMPT_BINDING")

    // 4. 真实子代理写盘并在 writeScope 内调用 tw-submit：自动注入 callerSessionKey="dsh:<childId>" 与权威 boundAttemptId
    await fsp.mkdir(path.join(projectRoot, "src"), { recursive: true })
    await fsp.writeFile(path.join(projectRoot, "src/main.mjs"), "export const ok = true\n", "utf8")
    const submitRes = await twSubmit.execute(
      {
        taskId: "t-dsh-1",
        unitId: "u1",
        status: "completed",
        summary: "已完成核心实现与自测",
        changedFiles: ["src/main.mjs"],
        reportMarkdown: "## 交付\n已完成实现。",
      },
      memberExec,
    )
    assert.equal(submitRes.ok, true)
    assert.equal(await sendLead(), "native-result")

    // 5. 模拟用户切走当前焦点会话后子代理才异步结束，仍须准确校验原父会话并触发唤醒
    host.ctx.sessions.currentSessionId = "other-lead-session"
    child.finish("done")
    await Promise.race([
      settledWakePromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error("等待 twr-attempt-settled 超时")), 3000)),
    ])

    const { task: saved } = await readTask(projectRoot, "t-dsh-1")
    assert.equal(saved.units.u1.status, "reviewing")
    assert.ok(wakes.some((w) => w.event === "twr-attempt-settled" && w.attemptId === dispatchRes.attemptId))

    const projectArgs = { projectRoot }
    const projectBoard = await twBoard.execute(projectArgs, leadExec)
    assert.ok(projectBoard.tasks.some((entry) => entry.taskId === "t-dsh-1"))
    assert.match(twBoard.output.render(projectArgs, projectBoard)[0].text, /v4 活跃任务/)
    const taskArgs = { projectRoot, taskId: "t-dsh-1" }
    const taskBoard = await twBoard.execute(taskArgs, leadExec)
    assert.equal(taskBoard.projection.rows[0].latestSessionKey, dispatchRes.sessionKey)
    assert.ok(twBoard.output.render(taskArgs, taskBoard)[0].text.includes(dispatchRes.sessionKey))
    const reportArgs = { ...taskArgs, reportId: submitRes.deliveryId }
    const report = await twBoard.execute(reportArgs, leadExec)
    assert.equal(report.report.content, "## 交付\n已完成实现。")
    assert.equal(report.taskSummary.unitCounts.reviewing, 1)
    assert.deepEqual(twBoard.output.render(reportArgs, report), [{ type: "text", text: report.markdown }])

    dispose()
    assert.equal(host.registeredTools.size, 0)
    assert.equal(host.registeredSkills.length, 0)
    for (const event of ["tools/execute", "session/event", "agent/status"]) {
      assert.equal(host.eventListeners.get(event)?.size, 0, `${event} 监听未清理`)
    }
  })
})

test("hosts/dsh 核心工具注册失败即中止清理 + 真实 Session 续派 turn/end 结项与切窗后 stop 撤权", async () => {
  await withTempProject(async (projectRoot) => {
    // 1. 工具注册器抛出异常时，apply() 立即回滚清理并向外抛出
    const badHost = createFakeDshHost({ stations: {} })
    let count = 0
    badHost.ctx.tools.register = (def) => {
      count += 1
      if (count === 2) throw new Error("mock schema rejected")
      badHost.registeredTools.set(def.name, def)
      return () => badHost.registeredTools.delete(def.name)
    }
    await assert.rejects(apply(badHost.ctx, {}), /mock schema rejected/)
    assert.equal(badHost.registeredTools.size, 0)

    // 2. 切窗后对运行中 DSH 子代理发起 followup + stop，验证 turn/end 停写事件与 cancel parentSessionId 保持
    const host = createFakeDshHost({
      stations: {
        builder: { provider: "openai", model: "gpt-5.3" },
      },
    })
    const wakes = []
    const dispose = await apply(host.ctx, {}, {
      userRulesDir: path.join(projectRoot, "empty-user-rules"),
      onWakeLead: (ev) => wakes.push(ev),
    })

    const twUnit = host.registeredTools.get("tw-unit")
    const twDispatch = host.registeredTools.get("tw-dispatch")
    const twSubmit = host.registeredTools.get("tw-submit")
    const leadExec = host.makeExec("lead-main-1", projectRoot)
    const waitWakeForAttempt = async (attemptId) => {
      for (let i = 0; i < 100; i += 1) {
        if (wakes.some((w) => w.attemptId === attemptId && w.event === "twr-attempt-settled")) return
        await new Promise((r) => setTimeout(r, 15))
      }
      throw new Error(`等待 attempt ${attemptId} 结算唤醒超时`)
    }
    await twUnit.execute(
      { taskId: "t-dsh-2", action: "add", unit: { id: "u1", title: "测试", writeScope: ["src/"], station: "builder" } },
      leadExec,
    )
    const d1 = await twDispatch.execute({ taskId: "t-dsh-2", action: "run", unitId: "u1" }, leadExec)
    assert.equal(d1.ok, true)
    const sub1Exec = host.makeExec(host.launchedSubagents[0].id, projectRoot, "lead-main-1")
    await fsp.mkdir(path.join(projectRoot, "src"), { recursive: true })
    await fsp.writeFile(path.join(projectRoot, "src/step1.mjs"), "export const v = 1\n", "utf8")
    const sub1Res = await twSubmit.execute(
      {
        taskId: "t-dsh-2",
        unitId: "u1",
        status: "completed",
        summary: "首轮完成",
        changedFiles: ["src/step1.mjs"],
        reportMarkdown: "## 首轮交付\n完成。",
      },
      sub1Exec,
    )
    assert.equal(sub1Res.ok, true)
    host.launchedSubagents[0].finish("first done")
    await waitWakeForAttempt(d1.attemptId)

    // 默认续派同会话并模拟切走焦点，先交卷再发 turn/end
    const d2 = await twDispatch.execute(
      { taskId: "t-dsh-2", action: "run", unitId: "u1" },
      leadExec,
    )
    assert.equal(d2.ok, true)
    assert.equal(d2.autoFollowup, true)
    assert.equal(d2.sessionKey, d1.sessionKey)
    await fsp.writeFile(path.join(projectRoot, "src/step2.mjs"), "export const v = 2\n", "utf8")
    const sub2Res = await twSubmit.execute(
      {
        taskId: "t-dsh-2",
        unitId: "u1",
        status: "completed",
        summary: "续派轮完成",
        changedFiles: ["src/step2.mjs"],
        reportMarkdown: "## 续派交付\n完成。",
      },
      sub1Exec,
    )
    assert.equal(sub2Res.ok, true)
    host.ctx.sessions.currentSessionId = "other-window"
    // 错误回合号 turn=99 的事件必须被忽略；仅 turn/end(turn=2) 但 agent 仍在跑时也不得提前结算；直至 agent/status=idle 才正常结算
    host.ctx.emitSessionEvent({ id: host.launchedSubagents[0].id }, { type: "turn/end", data: { turn: 99 }, lastText: "wrong turn" })
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(wakes.some((w) => w.attemptId === d2.attemptId && w.event === "twr-attempt-settled"), false)

    host.ctx.emitSessionEvent({ id: host.launchedSubagents[0].id }, { type: "turn/end", data: { turn: 2 }, lastText: "followup done" })
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(wakes.some((w) => w.attemptId === d2.attemptId && w.event === "twr-attempt-settled"), false)

    host.ctx.emitAgentStatus(host.launchedSubagents[0].id, "idle")
    await waitWakeForAttempt(d2.attemptId)

    // 再次续派运行中，切走焦点后调用 tw-dispatch(stop) 须透传 parentSessionId 并返回 interrupt 请求态
    const d3 = await twDispatch.execute(
      { taskId: "t-dsh-2", action: "run", unitId: "u1", followupToSessionId: d1.sessionKey },
      leadExec,
    )
    assert.equal(d3.ok, true)
    const stopRes = await twDispatch.execute(
      { taskId: "t-dsh-2", action: "stop", unitId: "u1", reason: "切窗中止" },
      leadExec,
    )
    assert.equal(stopRes.ok, true)
    assert.equal(stopRes.status, "blocked")
    assert.equal(stopRes.cancelReceipt?.state, "requested")
    assert.equal(stopRes.cancelReceipt?.hostStopRequired, false)

    // 同会话存在多轮历史时，未传 expectedAttemptId 必须拒绝自动匹配返回 null
    const { resolveBoundAttemptForSession } = await import("../hosts/shared/attempt-binding.mjs")
    assert.equal(await resolveBoundAttemptForSession(projectRoot, "t-dsh-2", d1.sessionKey), null)
    assert.equal(await resolveBoundAttemptForSession(projectRoot, "t-dsh-2", d1.sessionKey, { expectedAttemptId: d2.attemptId }), d2.attemptId)

    // 早到 turn/end 事件缓冲 + 矛盾 live 状态不误报 confirmedStopped: true
    const { DshLocalRunner } = await import("../transport/runners/dsh-local.mjs")
    let bufSettled = null
    let runnerRef = null
    let bufLive = null
    const bufAgent = { id: "c-buf", status: "running", phase: { kind: "running" }, inbox: { hasPending: false } }
    const bufRunner = new DshLocalRunner({
      getHostContext: () => ({
        parentSessionId: "lead-buf",
        sessions: { get: () => bufLive, flush: async () => Boolean(bufLive) },
        agents: { get: (id) => (id === "c-buf" ? bufAgent : null) },
        sessionPersistence: { stat: async () => (bufLive ? { header: bufLive.header } : null) },
        llm: host.ctx.llm,
        subagents: {
          ...host.ctx.subagents,
          startActivation(opts) {
            bufLive = { id: opts.childId, header: { id: opts.childId, parentSession: "lead-buf" } }
            return { id: opts.childId, childId: opts.childId }
          },
          async sendMessage(_p, childId) {
            bufAgent.status = "idle"
            bufAgent.phase = { kind: "idle" }
            runnerRef.observeSessionEvent({ id: childId }, { type: "turn/end", data: { turn: 2 }, lastText: "early end" })
            return { messageId: "msg-early" }
          },
        },
      }),
    })
    runnerRef = bufRunner
    const initLaunch = await bufRunner.launch({
      mode: "new",
      attemptId: "att-b1",
      requestedSessionId: "c-buf",
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "start",
      onSettled: () => {},
    })
    assert.equal(initLaunch.outcome, "accepted")
    bufAgent.status = "idle"
    bufAgent.phase = { kind: "idle" }
    bufRunner.observeSessionEvent({ id: "c-buf" }, { type: "turn/end", data: { turn: 1 }, lastText: "t1" })
    await bufRunner.launch({
      mode: "followup",
      attemptId: "att-b2",
      sessionRef: initLaunch.session,
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "fu",
      onSettled: (ev) => { bufSettled = ev },
    })
    for (let i = 0; i < 100 && !bufSettled; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.equal(bufSettled?.confirmedStopped, true)
    assert.equal(bufSettled?.lastText, "early end")

    // 续派投递不明时不恢复旧轮 stopped；支持额外宿主回合 turn=3 与冷恢复盲 end 拒收
    let failFuMode = false
    const fuAgent = { id: "c-fu", status: "running", phase: { kind: "running" }, inbox: { hasPending: false } }
    const fuSafeRunner = new DshLocalRunner({
      getHostContext: () => ({
        parentSessionId: "lead-fu",
        sessions: { get: () => ({ id: "c-fu", header: { id: "c-fu", parentSession: "lead-fu" } }), flush: async () => true },
        agents: { get: (id) => (id === "c-fu" ? fuAgent : null) },
        sessionPersistence: { stat: async () => ({ header: { id: "c-fu", parentSession: "lead-fu" } }) },
        llm: host.ctx.llm,
        subagents: {
          ...host.ctx.subagents,
          startActivation: (opts) => ({ id: opts.childId, childId: opts.childId }),
          async sendMessage() {
            if (failFuMode) throw new Error("send lost")
            fuAgent.status = "running"
            fuAgent.phase = { kind: "running" }
            return { messageId: "msg-fu-ok" }
          },
        },
      }),
    })
    await fuSafeRunner.launch({
      mode: "new",
      attemptId: "att-f1",
      requestedSessionId: "c-fu",
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "r1",
      onSettled: () => {},
    })
    fuAgent.status = "idle"
    fuAgent.phase = { kind: "idle" }
    fuSafeRunner.observeSessionEvent({ id: "c-fu" }, { type: "turn/end", data: { turn: 1 }, lastText: "d1" })
    failFuMode = true
    const unkFu = await fuSafeRunner.launch({
      mode: "followup",
      attemptId: "att-f2",
      sessionRef: { hostSessionId: "c-fu", parentSessionId: "lead-fu" },
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "r2",
      onSettled: () => {},
    })
    assert.equal(unkFu.outcome, "unknown")
    assert.equal((await fuSafeRunner.inspect({ hostSessionId: "c-fu", parentSessionId: "lead-fu" })).state, "unknown")

    // 跳过 turn=2（额外宿主回合），直接 turn/start(3)+turn/end(3)+agent/status(idle) 须正常结算
    failFuMode = false
    let turn3Settled = null
    await fuSafeRunner.launch({
      mode: "followup",
      attemptId: "att-f3",
      sessionRef: { hostSessionId: "c-fu", parentSessionId: "lead-fu" },
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "r3",
      onSettled: (ev) => { turn3Settled = ev },
    })
    fuSafeRunner.observeSessionEvent({ id: "c-fu" }, { type: "turn/start", data: { turn: 3 } })
    fuSafeRunner.observeSessionEvent({ id: "c-fu" }, { type: "turn/end", data: { turn: 3 }, lastText: "turn-3-done" })
    fuAgent.status = "idle"
    fuAgent.phase = { kind: "idle" }
    fuSafeRunner.observeAgentStatus({ agent: fuAgent, status: "idle" })
    for (let i = 0; i < 100 && !turn3Settled; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.equal(turn3Settled?.confirmedStopped, true)
    assert.equal(turn3Settled?.lastText, "turn-3-done")

    // 独立第二插件实例（模拟跨进程/重启后内存映射为空）第 2 轮无须手动写盘即自动凭持久化 host-attempt-bindings 合法交卷
    const crossHost = createFakeDshHost({ stations: { builder: { provider: "openai", model: "gpt-5.3" } } })
    const disposeCross = await apply(crossHost.ctx, {}, { userRulesDir: path.join(projectRoot, "empty-user-rules") })
    const crossSubmit = crossHost.registeredTools.get("tw-submit")
    await twUnit.execute(
      { taskId: "t-cross-proc", action: "add", unit: { id: "u-cp", title: "cp", writeScope: ["src/"], station: "builder" } },
      leadExec,
    )
    const cp1 = await twDispatch.execute({ taskId: "t-cross-proc", action: "run", unitId: "u-cp" }, leadExec)
    const cpExec = host.makeExec(cp1.sessionKey.split(":")[1], projectRoot, "lead-main-1")
    await fsp.writeFile(path.join(projectRoot, "src/cp1.mjs"), "export const a = 1\n", "utf8")
    await twSubmit.execute({ taskId: "t-cross-proc", unitId: "u-cp", status: "completed", summary: "cp1", changedFiles: ["src/cp1.mjs"], reportMarkdown: "ok" }, cpExec)
    host.launchedSubagents[host.launchedSubagents.length - 1].finish("done")
    await waitWakeForAttempt(cp1.attemptId)
    const cp2 = await twDispatch.execute({ taskId: "t-cross-proc", action: "run", unitId: "u-cp", followupToSessionId: cp1.sessionKey }, leadExec)
    assert.equal(cp2.ok, true)
    await fsp.writeFile(path.join(projectRoot, "src/cp2.mjs"), "export const a = 2\n", "utf8")
    const crossSubRes = await crossSubmit.execute(
      { taskId: "t-cross-proc", unitId: "u-cp", status: "completed", summary: "cp2", changedFiles: ["src/cp2.mjs"], reportMarkdown: "ok2" },
      crossHost.makeExec(cp1.sessionKey.split(":")[1], projectRoot, "lead-main-1"),
    )
    assert.equal(crossSubRes.ok, true)
    const cpSubId = cp1.sessionKey.split(":")[1]
    host.ctx.emitSessionEvent({ id: cpSubId }, { type: "turn/end", data: { turn: 2 }, lastText: "cp2 done" })
    host.ctx.emitAgentStatus(cpSubId, "idle")
    await waitWakeForAttempt(cp2.attemptId)
    disposeCross()

    dispose()
  })
})

test("hosts/dsh/client/badge.js 支持工位表单、@ 工位触发器与新旧宿主模型目录", async (t) => {
  const code = fs.readFileSync(BADGE_JS_PATH, "utf8")
  let loadedModule = null

  function makeReactStub() {
    let slotIdx = 0
    let mounting = false
    const stateSlots = []
    const effects = []
    return {
      render(component, props, mount = false) {
        slotIdx = 0
        mounting = mount
        if (mounting) stateSlots.length = 0
        const tree = component(props)
        effects.splice(0).forEach((effect) => effect())
        return tree
      },
      createElement(type, props, ...children) {
        return { type, props: props || {}, children: children.flat(Infinity).filter((c) => c != null) }
      },
      useState(init) {
        const idx = slotIdx++
        if (!(idx in stateSlots)) {
          stateSlots[idx] = typeof init === "function" ? init() : init
        }
        return [
          stateSlots[idx],
          (updater) => {
            stateSlots[idx] = typeof updater === "function" ? updater(stateSlots[idx]) : updater
          },
        ]
      },
      useEffect(effect) {
        if (mounting) effects.push(effect)
      },
    }
  }

  const reactStub = makeReactStub()
  const registeredSources = []
  const registeredSlots = new Map()
  let currentSnapshot = {
    status: "ready",
    writable: true,
    revision: 1,
    value: {
      stations: {
        builder: [{ provider: "sample-provider", model: "sample-model" }],
      },
    },
  }
  const mutations = []

  const formStub = {
    getSnapshot: () => currentSnapshot,
    subscribe: () => () => {},
    async mutate(ops, rev) {
      mutations.push({ ops, rev })
      const setOp = ops.find((o) => o.op === "set" && o.path?.[0] === "stations")
      if (setOp) {
        currentSnapshot = {
          status: "ready",
          writable: true,
          revision: rev + 1,
          value: { stations: setOp.value },
        }
      }
      return true
    },
  }

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          loadedModule = entry
        },
      },
    },
    globalThis: {},
  }
  sandbox.globalThis = sandbox.window
  vm.runInNewContext(code, sandbox)

  assert.equal(loadedModule.id, "team-work-runtime")
  const plugin = loadedModule.factory((id) => {
    if (id === "react") return reactStub
    if (id === "@deepseek-ai/dsh-client-ui-primitives") return {}
    throw new Error(`unexpected require ${id}`)
  })

  const webCtx = {
    logger: { warn() {} },
    inputTriggers: {
      registerSource(src) {
        registeredSources.push(src)
        return () => {}
      },
    },
    configForms: {
      get: () => formStub,
      whileServed: (_ns, fn) => fn(),
    },
    slots: {
      inject: (_name, fn) => fn(),
      register(meta, component) {
        registeredSlots.set(meta.id, { meta, component })
        return () => registeredSlots.delete(meta.id)
      },
    },
    sessions: { subagentAddress: () => null },
    get(name) { return this[name] },
    "remote.llm": {
      listProviders: async () => [{ id: "sample-provider", name: "示例 Provider" }],
    },
  }

  const cleanup = plugin.apply(webCtx)
  assert.equal(registeredSources.length, 1)
  const trigger = registeredSources[0]
  assert.deepEqual([...trigger.lexicon()], ["scout", "architect", "builder", "reviewer", "expert"])

  const cands = await trigger.candidates(null, { query: "re" })
  assert.deepEqual(
    [...cands.map((c) => c.name)],
    ["reviewer"],
  )

  const serializedBuilder = await trigger.codec.serialize("@builder")
  assert.match(serializedBuilder, /"provider":"sample-provider"/)
  assert.match(serializedBuilder, /"model":"sample-model"/)

  const picked = trigger.onPick({ candidate: { name: "builder" } })
  const matchedSource = registeredSources.find((s) => s.name === picked?.insert?.source)
  assert.equal(matchedSource, trigger, "insert.source 必须与 registerSource().name 精确一致")
  const serializedPicked = await matchedSource.codec.serialize(picked.insert.ref)
  assert.match(serializedPicked, /"provider":"sample-provider"/)

  const serializedUnresolved = await trigger.codec.serialize("@reviewer")
  assert.match(serializedUnresolved, /unresolved/)

  const settingsSlot = registeredSlots.get("team-work-dsh-stations")
  assert.ok(settingsSlot)
  const settingsProps = { form: formStub }
  const textDump = JSON.stringify(reactStub.render(settingsSlot.component, settingsProps))
  assert.match(textDump, /station_coverage_weak/)
  assert.match(textDump, /scout/)
  assert.match(textDump, /expert/)
  assert.doesNotMatch(textDump, /tw open/)

  const catalogValue = {
    groups: [{ id: "sample-provider", models: [{ id: "sample-model", name: "示例模型" }] }],
    failures: [],
  }
  let legacyReads = 0
  const legacy = {
    async modelCatalog() {
      legacyReads += 1
      return catalogValue
    },
  }
  function findSaveButton(node) {
    if (node?.type === "button" && node.children.includes("保存")) return node
    for (const child of node?.children ?? []) {
      const result = findSaveButton(child)
      if (result) return result
    }
  }
  async function loadSettings(models, session) {
    legacyReads = 0
    webCtx["remote.models"] = models
    webCtx["remote.session"] = session
    reactStub.render(settingsSlot.component, settingsProps, true)
    await new Promise((resolve) => setImmediate(resolve))
    const tree = reactStub.render(settingsSlot.component, settingsProps)
    const saveButton = findSaveButton(tree)
    assert.ok(saveButton)
    return { text: JSON.stringify(tree), saveButton }
  }

  await t.test("新版目录生效，保存前使用同一接口复查", async () => {
    let reads = 0
    const models = {
      async catalog() {
        assert.equal(this, models)
        reads += 1
        return { ok: true, value: catalogValue }
      },
    }
    const { text, saveButton } = await loadSettings(models, undefined)
    assert.match(text, /示例模型/)
    assert.doesNotMatch(text, /目录读取失败/)
    assert.equal(saveButton.props.disabled, false)
    webCtx["remote.session"] = legacy
    await saveButton.props.onClick()
    assert.equal(reads, 2)
    assert.equal(legacyReads, 0)
    assert.equal(mutations.length, 1)
  })

  await t.test("新版目录缺失时使用旧版目录", async () => {
    const { text, saveButton } = await loadSettings(undefined, legacy)
    assert.match(text, /示例模型/)
    assert.equal(saveButton.props.disabled, false)
    assert.equal(legacyReads, 1)
  })

  await t.test("新版目录拒绝时显示原错误并且不回退", async () => {
    const { text, saveButton } = await loadSettings({
      async catalog() { return { ok: false, error: { message: "示例目录错误" } } },
    }, legacy)
    assert.match(text, /目录读取失败：示例目录错误/)
    assert.equal(saveButton.props.disabled, true)
    assert.equal(legacyReads, 0)
  })

  await t.test("两种目录接口均缺失时报告接口不可用", async () => {
    const { text, saveButton } = await loadSettings(undefined, undefined)
    assert.match(text, /目录读取失败：模型目录接口不可用/)
    assert.equal(saveButton.props.disabled, true)
  })

  await cleanup()
})

test("DSH 安全边界：多回合禁早释锁/无回合拒收/切窗 unlock 防绕过/冷重启 unlock 自动收敛/损坏绑定拒覆写与 rejected 撤销", async () => {
  await withTempProject(async (projectRoot) => {
    const { DshLocalRunner } = await import("../transport/runners/dsh-local.mjs")
    const { recordHostAttemptBinding, readHostAttemptBinding } = await import("../hosts/shared/attempt-binding.mjs")
    const { resolveTaskPaths } = await import("../runtime/store.mjs")
    const { atomicJson } = await import("../core/fs-atomic.mjs")

    // 1. completionPromise 模式下单次 turn/end 与无回合号事件不得提前结算；续派 unknown 忽略事件
    let settleFn = null
    let settledCount = 0
    const multiAgent = { id: "c-multi", status: "running", phase: { kind: "running" }, inbox: { hasPending: true } }
    let multiRec = null
    const multiRunner = new DshLocalRunner({
      getHostContext: () => ({
        parentSessionId: "lead-m",
        sessions: { get: (id) => (id === "c-multi" ? multiRec : null), flush: async () => Boolean(multiRec) },
        agents: { get: (id) => (id === "c-multi" && multiRec ? multiAgent : null) },
        sessionPersistence: { stat: async () => (multiRec ? { header: multiRec.header } : null) },
        llm: {
          resolveCallConfig: async (o) => ({ provider: o.provider, model: o.model }),
        },
        subagents: {
          resolveMaxDepth: () => 2,
          getProvider: () => ({ name: "spawn", continuable: true }),
          startActivation() {
            multiRec = { id: "c-multi", header: { id: "c-multi", parentSession: "lead-m" } }
            const p = new Promise((r) => { settleFn = r })
            return { childId: "c-multi", done: p, result: p }
          },
          async sendMessage() {
            throw new Error("network lost")
          },
        },
      }),
    })
    await multiRunner.launch({
      mode: "new",
      attemptId: "att-m1",
      requestedSessionId: "c-multi",
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "multi-turn",
      onSettled: () => { settledCount += 1 },
    })
    multiRunner.observeSessionEvent({ id: "c-multi" }, { type: "turn/end", data: { turn: 1 }, lastText: "mid-turn" })
    multiRunner.observeAgentStatus({ agent: multiAgent, status: "idle" })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(settledCount, 0, "completionPromise 未完成前中间 turn/end 与伪 idle 不得抢先结算")
    multiAgent.status = "idle"
    multiAgent.phase = { kind: "idle" }
    multiAgent.inbox.hasPending = false
    settleFn({ lastText: "all-done" })
    for (let i = 0; i < 50 && settledCount === 0; i += 1) await new Promise((r) => setTimeout(r, 10))
    assert.equal(settledCount, 1)

    const unkFuRes = await multiRunner.launch({
      mode: "followup",
      attemptId: "att-m2",
      sessionRef: { hostSessionId: "c-multi", parentSessionId: "lead-m" },
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "fu-lost",
      onSettled: () => { settledCount += 1 },
    })
    assert.equal(unkFuRes.outcome, "unknown")
    multiRunner.observeSessionEvent({ id: "c-multi" }, { type: "turn/end", data: { turn: 2 } })
    multiRunner.observeSessionEvent({ id: "c-multi" }, { type: "turn/end" })
    multiRunner.observeAgentStatus({ agent: multiAgent, status: "idle" })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(settledCount, 1, "unknown 投递后及无回合号 turn/end 不得触发结算")

    // 2. 切窗 unlock 透传原 parentSessionId 拦截仍在跑写者 + 冷重启孤儿 launchPending 经公开 unlock 自动收敛 + rejected 撤销绑定 + 结算清内存映射
    const host = createFakeDshHost({ stations: { builder: { provider: "openai", model: "gpt-5.3" } } })
    let rejectNext = false
    const origStart = host.ctx.subagents.startActivation
    host.ctx.subagents.startActivation = (opts) => {
      if (rejectNext) {
        const err = new Error("host rejected before start")
        err.confirmedNotStarted = true
        throw err
      }
      return origStart(opts)
    }
    const wakes = []
    const dispose = await apply(host.ctx, {}, {
      userRulesDir: path.join(projectRoot, "empty-user-rules"),
      onWakeLead: (ev) => wakes.push(ev),
    })
    const twUnit = host.registeredTools.get("tw-unit")
    const twDispatch = host.registeredTools.get("tw-dispatch")
    const twSubmit = host.registeredTools.get("tw-submit")
    const leadExec = host.makeExec("lead-main-1", projectRoot)

    await twUnit.execute({ taskId: "t-sec", action: "open", goal: "安全测试" }, leadExec)
    await twUnit.execute({ taskId: "t-sec", action: "add", unit: { id: "u-win", title: "win", writeScope: ["src/"], station: "builder" } }, leadExec)
    const runWin = await twDispatch.execute({ taskId: "t-sec", action: "run", unitId: "u-win" }, leadExec)
    assert.equal(runWin.ok, true)
    assert.equal(await readHostAttemptBinding(projectRoot, "t-sec", runWin.sessionKey), runWin.attemptId)

    // 先 stop 把租约置为 retired_unsafe（但子代理仍在运行），随后切换到新窗口调 unlock，仍必须拦截 SESSION_STILL_RUNNING
    await twDispatch.execute({ taskId: "t-sec", action: "stop", unitId: "u-win", reason: "暂停核查" }, leadExec)
    host.ctx.sessions.currentSessionId = "other-focus-window"
    const otherLeadExec = host.makeExec("other-focus-window", projectRoot)
    const unlockBlocked = await twDispatch.execute(
      { taskId: "t-sec", action: "unlock", unitId: "u-win", verificationNote: "切窗试解锁" },
      otherLeadExec,
    )
    assert.equal(unlockBlocked.ok, false)
    assert.equal(unlockBlocked.code, "SESSION_STILL_RUNNING")

    // 停写后 unlock 成功
    host.launchedSubagents[0].finish("stopped cleanly")
    for (let i = 0; i < 80 && !wakes.some((w) => w.attemptId === runWin.attemptId); i += 1) {
      await new Promise((r) => setTimeout(r, 15))
    }
    assert.equal(await readHostAttemptBinding(projectRoot, "t-sec", runWin.sessionKey), null, "结算后须清理磁盘与内存绑定")
    const unlockOk = await twDispatch.execute(
      { taskId: "t-sec", action: "unlock", unitId: "u-win", verificationNote: "已停写" },
      otherLeadExec,
    )
    assert.equal(unlockOk.ok, true)

    // 双轮同会话正常结算后，原成员自身调 tw-submit 必因内存 activeAttemptBySessionKey 与磁盘绑定均已清除而抛 MISSING_ATTEMPT_BINDING
    await twUnit.execute({ taskId: "t-sec", action: "add", unit: { id: "u-mem", title: "mem", writeScope: ["mem/"], station: "builder" } }, leadExec)
    const mem1 = await twDispatch.execute({ taskId: "t-sec", action: "run", unitId: "u-mem" }, leadExec)
    assert.equal(mem1.ok, true)
    const memIdx = host.launchedSubagents.length - 1
    const memExec = host.makeExec(mem1.sessionKey.split(":")[1], projectRoot, "lead-main-1")
    await fsp.mkdir(path.join(projectRoot, "mem"), { recursive: true })
    await fsp.writeFile(path.join(projectRoot, "mem/a.mjs"), "export const x = 1\n", "utf8")
    assert.equal(
      (await twSubmit.execute({ taskId: "t-sec", unitId: "u-mem", status: "completed", summary: "r1", changedFiles: ["mem/a.mjs"], reportMarkdown: "ok" }, memExec)).ok,
      true,
    )
    host.launchedSubagents[memIdx].finish("round 1 stopped")
    for (let i = 0; i < 80 && !wakes.some((w) => w.attemptId === mem1.attemptId); i += 1) {
      await new Promise((r) => setTimeout(r, 15))
    }
    const memFu = await twDispatch.execute(
      { taskId: "t-sec", action: "run", unitId: "u-mem", followupToSessionId: mem1.sessionKey },
      leadExec,
    )
    assert.equal(memFu.ok, true)
    assert.equal(await readHostAttemptBinding(projectRoot, "t-sec", mem1.sessionKey), memFu.attemptId)
    host.ctx.emitSessionEvent({ id: host.launchedSubagents[memIdx].id }, { type: "turn/end", data: { turn: 2 }, lastText: "mem2" })
    host.ctx.emitAgentStatus(host.launchedSubagents[memIdx].id, "idle")
    for (let i = 0; i < 80 && !wakes.some((w) => w.attemptId === memFu.attemptId); i += 1) {
      await new Promise((r) => setTimeout(r, 15))
    }
    assert.equal(await readHostAttemptBinding(projectRoot, "t-sec", mem1.sessionKey), null)
    const submitAfterSettled = await twSubmit.execute(
      { taskId: "t-sec", unitId: "u-mem", status: "completed", summary: "after settle", reportMarkdown: "bad" },
      memExec,
    )
    assert.equal(submitAfterSettled.ok, false)
    assert.equal(submitAfterSettled.code, "MISSING_ATTEMPT_BINDING")

    // 验证 onBound 之后被宿主 rejected(confirmedNotStarted) 撤销内存与磁盘绑定（确保原成员也不能凭残留绑定交卷）
    await twUnit.execute({ taskId: "t-sec", action: "add", unit: { id: "u-rej", title: "rej", writeScope: ["rej/"], station: "builder" } }, leadExec)
    rejectNext = true
    const rejRes = await twDispatch.execute({ taskId: "t-sec", action: "run", unitId: "u-rej" }, leadExec)
    assert.equal(rejRes.ok, false)
    assert.equal(rejRes.outcome, "rejected")
    const { task: taskAfterRej } = await readTask(projectRoot, "t-sec")
    const rejAttSession = taskAfterRej.attempts[rejRes.attemptId]?.sessionKey
    assert.ok(rejAttSession, "onBound 阶段已绑定临时会话键")
    assert.equal(await readHostAttemptBinding(projectRoot, "t-sec", rejAttSession), null, "confirmedNotStarted 拒绝后必须撤销 host-attempt-bindings")
    const rejMemberSubmit = await twSubmit.execute(
      { taskId: "t-sec", unitId: "u-rej", status: "completed", summary: "bad", reportMarkdown: "bad" },
      host.makeExec(rejAttSession.split(":")[1], projectRoot, "lead-main-1"),
    )
    assert.equal(rejMemberSubmit.ok, false)
    assert.ok(rejMemberSubmit.code === "MISSING_ATTEMPT_BINDING" || rejMemberSubmit.code === "ATTEMPT_REVOKED")
    // 通过再次检查损坏绑定文件拒绝覆写
    await recordHostAttemptBinding(projectRoot, "t-sec", "dsh:keep-me", "att-keep")
    const paths = await resolveTaskPaths(projectRoot, "t-sec")
    const bindFile = path.join(paths.taskDir, "host-attempt-bindings.json")
    const corruptRaw = "{ broken json"
    await fsp.writeFile(bindFile, corruptRaw, "utf8")
    await assert.rejects(
      () => recordHostAttemptBinding(projectRoot, "t-sec", "dsh:other", "att-other"),
      (e) => e?.code === "HOST_BINDING_CORRUPT",
    )
    assert.equal(await fsp.readFile(bindFile, "utf8"), corruptRaw)
    await fsp.rm(bindFile, { force: true })

    // 3. P0-1 补强：有效 accepted 续派拒绝无回合号事件；陈旧 stopped/idle（无本轮进度）返回 running 不早释；missing 非 completion 报 transportLost；completionPromise 落成 stillRunning 后允许后续轮询收口
    let staleSessionActive = false
    const fuPollAgent = { id: "c-poll", status: "idle", phase: { kind: "idle", lastTurn: 1 }, inbox: { hasPending: false } }
    let pollSettled = 0
    const pollRunner = new DshLocalRunner({
      getHostContext: () => ({
        parentSessionId: "lead-poll",
        sessions: {
          get: (id) => (id === "c-poll" ? { id: "c-poll", active: staleSessionActive, header: { id: "c-poll", parentSession: "lead-poll" } } : null),
          flush: async () => true,
        },
        agents: { get: (id) => (id === "c-poll" ? fuPollAgent : null) },
        sessionPersistence: { stat: async () => ({ header: { id: "c-poll", parentSession: "lead-poll" } }) },
        llm: { resolveCallConfig: async (o) => ({ provider: o.provider, model: o.model }) },
        subagents: {
          resolveMaxDepth: () => 2,
          getProvider: () => ({ name: "spawn", continuable: true }),
          async sendMessage() { return { messageId: "msg-poll-1" } },
        },
      }),
    })
    const pollFu = await pollRunner.launch({
      mode: "followup",
      attemptId: "att-p1",
      sessionRef: { hostSessionId: "c-poll", parentSessionId: "lead-poll" },
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "poll",
      onSettled: () => { pollSettled += 1 },
    })
    assert.equal(pollFu.outcome, "accepted")
    assert.equal(pollFu.needsPolling, true)
    assert.equal((await pollRunner.inspect({ hostSessionId: "c-poll", parentSessionId: "lead-poll" })).state, "running", "尚无本轮进度证明时见陈旧 stopped/idle 必须维持 running")
    // 匿名（无回合号）turn/start 绝不可伪造 progressObserved
    pollRunner.observeSessionEvent({ id: "c-poll" }, { type: "turn/start" })
    assert.equal((await pollRunner.inspect({ hostSessionId: "c-poll", parentSessionId: "lead-poll" })).state, "running", "无回合号 turn/start 不得充当本轮进度证明")
    pollRunner.observeSessionEvent({ id: "c-poll" }, { type: "turn/end" })
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(pollSettled, 0, "有效 accepted 续派也必须拒绝无回合号 turn/end")
    pollRunner.observeSessionEvent({ id: "c-poll" }, { type: "turn/start", data: { turn: 2 } })
    assert.equal((await pollRunner.inspect({ hostSessionId: "c-poll", parentSessionId: "lead-poll" })).state, "stopped", "获得本轮回合证明后再见 idle/stopped 可确认 stopped")

    // completionPromise 先落成 stillRunning: true 后转 idle，inspect() 与后续结算不得再被 completionPending 永久锁死
    let resolveComp = null
    const compPromise = new Promise((r) => { resolveComp = r })
    const compAgent = { id: "c-comp", status: "running", phase: { kind: "running", lastTurn: 1 }, inbox: { hasPending: false } }
    let compSessionExists = false
    const compSettlements = []
    const compRunner = new DshLocalRunner({
      getHostContext: () => ({
        parentSessionId: "lead-comp",
        sessions: {
          get: (id) => (id === "c-comp" && compSessionExists ? { id: "c-comp", header: { id: "c-comp", parentSession: "lead-comp" } } : null),
          flush: async () => true,
        },
        agents: { get: (id) => (id === "c-comp" ? compAgent : null) },
        sessionPersistence: { stat: async () => (compSessionExists ? { header: { id: "c-comp", parentSession: "lead-comp" } } : null) },
        llm: { resolveCallConfig: async (o) => ({ provider: o.provider, model: o.model }) },
        subagents: {
          resolveMaxDepth: () => 2,
          getProvider: () => ({ name: "spawn", continuable: true }),
          startActivation: () => {
            compSessionExists = true
            return { childId: "c-comp", result: compPromise }
          },
        },
      }),
    })
    const compLaunch = await compRunner.launch({
      mode: "new",
      attemptId: "att-comp",
      requestedSessionId: "c-comp",
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "comp",
      onSettled: (s) => { compSettlements.push(s) },
    })
    assert.equal(compLaunch.outcome, "accepted")
    resolveComp({ lastText: "still-busy" })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(compSettlements.at(-1)?.stillRunning, true)
    compAgent.status = "idle"
    compAgent.phase = { kind: "idle", lastTurn: 1 }
    assert.equal((await compRunner.inspect({ hostSessionId: "c-comp", parentSessionId: "lead-comp" })).state, "stopped", "completionPromise 结束后转 idle 不得被 completionPending 锁死")
    compRunner.observeAgentStatus({ agent: compAgent, status: "idle" })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(compSettlements.at(-1)?.confirmedStopped, true, "completionPromise 落盘 stillRunning 后收到 agent/status(idle) 必须完成补结算")

    // 先 accepted 启动成功后会话突然消失 -> 必触发 onSettled({ transportLost: true }) 且 inspect() === "missing"
    let missSessionAlive = false
    let missSettledPayload = null
    const missLiveRunner = new DshLocalRunner({
      getHostContext: () => ({
        parentSessionId: "lead-miss-2",
        sessions: {
          get: (id) => (id === "c-miss-live" && missSessionAlive ? { id: "c-miss-live", header: { id: "c-miss-live", parentSession: "lead-miss-2" } } : null),
          flush: async () => true,
        },
        agents: { get: () => null },
        sessionPersistence: { stat: async () => (missSessionAlive ? { header: { id: "c-miss-live", parentSession: "lead-miss-2" } } : null) },
        llm: { resolveCallConfig: async (o) => ({ provider: o.provider, model: o.model }) },
        subagents: {
          resolveMaxDepth: () => 2,
          getProvider: () => ({ name: "spawn", continuable: true }),
          startActivation: () => {
            missSessionAlive = true
            return { childId: "c-miss-live" }
          },
        },
      }),
    })
    const missAcc = await missLiveRunner.launch({
      mode: "new",
      attemptId: "att-ms-live",
      requestedSessionId: "c-miss-live",
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "m2",
      onSettled: (e) => { missSettledPayload = e },
    })
    assert.equal(missAcc.outcome, "accepted")
    missSessionAlive = false
    missLiveRunner.observeSessionEvent({ id: "c-miss-live" }, { type: "turn/end", data: { turn: 1 } })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(missSettledPayload?.confirmedStopped, false)
    assert.equal(missSettledPayload?.transportLost, true, "已启动会话消失再收 turn/end 必须判定 transportLost: true")
    assert.equal((await missLiveRunner.inspect({ hostSessionId: "c-miss-live", parentSessionId: "lead-miss-2" })).state, "missing")

    // 连续三轮 P0-1 防穿模：R1(turn/end=1) -> R2(仅 turn/start=2 + agent/status idle 补结算) -> R3 绝不可消费 R2 遗留的 phase.lastTurn=2
    let r3SessionAlive = false
    const r3Agent = { id: "c-r3", status: "running", phase: { kind: "running" }, inbox: { hasPending: false } }
    const r3Settled = []
    const r3Runner = new DshLocalRunner({
      getHostContext: () => ({
        parentSessionId: "lead-r3",
        sessions: {
          get: (id) => (id === "c-r3" && r3SessionAlive ? { id: "c-r3", header: { id: "c-r3", parentSession: "lead-r3" } } : null),
          flush: async () => true,
        },
        agents: { get: (id) => (id === "c-r3" ? r3Agent : null) },
        sessionPersistence: { stat: async () => (r3SessionAlive ? { header: { id: "c-r3", parentSession: "lead-r3" } } : null) },
        llm: { resolveCallConfig: async (o) => ({ provider: o.provider, model: o.model }) },
        subagents: {
          resolveMaxDepth: () => 2,
          getProvider: () => ({ name: "spawn", continuable: true }),
          startActivation: () => {
            r3SessionAlive = true
            return { childId: "c-r3" }
          },
          async sendMessage() {
            return { messageId: "msg-r3" }
          },
        },
      }),
    })
    const r3First = await r3Runner.launch({
      mode: "new",
      attemptId: "att-r3-1",
      requestedSessionId: "c-r3",
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "r1",
      onSettled: (s) => r3Settled.push(s),
    })
    assert.equal(r3First.outcome, "accepted")
    r3Agent.status = "idle"
    r3Agent.phase = { kind: "idle", lastTurn: 1 }
    r3Runner.observeSessionEvent({ id: "c-r3" }, { type: "turn/end", data: { turn: 1 } })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(r3Settled.length, 1)

    const r3Second = await r3Runner.launch({
      mode: "followup",
      attemptId: "att-r3-2",
      sessionRef: { hostSessionId: "c-r3", parentSessionId: "lead-r3" },
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "r2",
      onSettled: (s) => r3Settled.push(s),
    })
    assert.equal(r3Second.outcome, "accepted")
    r3Runner.observeSessionEvent({ id: "c-r3" }, { type: "turn/start", data: { turn: 2 } })
    r3Agent.status = "idle"
    r3Agent.phase = { kind: "idle", lastTurn: 2 }
    // 不发 turn/end(2)，仅经 idle 补结算推进本轮最高确认号至 2
    r3Runner.observeAgentStatus({ agent: r3Agent, status: "idle" })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(r3Settled.length, 2)
    assert.equal(r3Settled[1].confirmedStopped, true)

    const r3Third = await r3Runner.launch({
      mode: "followup",
      attemptId: "att-r3-3",
      sessionRef: { hostSessionId: "c-r3", parentSessionId: "lead-r3" },
      projectRoot,
      model: { provider: "openai", model: "gpt-5.3" },
      prompt: "r3",
      onSettled: (s) => r3Settled.push(s),
    })
    assert.equal(r3Third.outcome, "accepted")
    assert.equal((await r3Runner.inspect({ hostSessionId: "c-r3", parentSessionId: "lead-r3" })).state, "running", "第三轮启动后绝不可消费第二轮遗留的 phase.lastTurn=2 判定为 stopped")
    r3Runner.observeSessionEvent({ id: "c-r3" }, { type: "turn/start", data: { turn: 2 } })
    assert.equal((await r3Runner.inspect({ hostSessionId: "c-r3", parentSessionId: "lead-r3" })).state, "running", "第三轮仍必须拦截重复的 turn=2 事件")
    r3Runner.observeSessionEvent({ id: "c-r3" }, { type: "turn/start", data: { turn: 3 } })
    assert.equal((await r3Runner.inspect({ hostSessionId: "c-r3", parentSessionId: "lead-r3" })).state, "stopped", "收到第三轮真实 turn/start(3) 后才允许确认 stopped")

    // missing 会话不走 activation 完成时必返回 unknown 且不伪造 settled
    const missObs = await (async () => {
      const missRunner = new DshLocalRunner({
        getHostContext: () => ({
          parentSessionId: "lead-miss",
          sessions: { get: () => null, flush: async () => false },
          agents: { get: () => null },
          sessionPersistence: { stat: async () => null },
          llm: { resolveCallConfig: async (o) => ({ provider: o.provider, model: o.model }) },
          subagents: {
            resolveMaxDepth: () => 2,
            getProvider: () => ({ name: "spawn", continuable: true }),
            startActivation: () => ({ childId: "c-miss" }),
          },
        }),
      })
      let res = null
      await missRunner.launch({ mode: "new", attemptId: "att-ms", requestedSessionId: "c-miss", projectRoot, model: { provider: "openai", model: "gpt-5.3" }, prompt: "m", onSettled: (e) => { res = e } })
      return { missRunner, get: () => res }
    })()
    missObs.missRunner.observeSessionEvent({ id: "c-miss" }, { type: "turn/end", data: { turn: 1 } })
    assert.equal(missObs.get(), null)

    // 4. P0-4 补强：真实 launchPid（存活进程拒解锁 / 死亡进程仅收敛本包不碰无关 u-other / 对账期换轮抛 LEASE_CHANGED_CONFLICT）
    const { spawn } = await import("node:child_process")
    const { mutateTask } = await import("../runtime/store.mjs")
    const aliveChild = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)"], { stdio: "ignore" })
    aliveChild.unref?.()
    const deadChild = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" })
    await new Promise((r) => deadChild.once("exit", r))

    let otherRun = null
    try {
      rejectNext = false
      const addOther = await twUnit.execute({ taskId: "t-sec", action: "add", unit: { id: "u-other", title: "other", writeScope: ["other/"], station: "builder" } }, leadExec)
      assert.equal(addOther.ok, true, JSON.stringify(addOther))
      otherRun = await twDispatch.execute({ taskId: "t-sec", action: "run", unitId: "u-other" }, leadExec)
      assert.equal(otherRun.ok, true, JSON.stringify(otherRun))

      await mutateTask(projectRoot, "t-sec", async (t) => {
        t.writeLeases["u-win"] = { state: "retired_unsafe", attemptId: runWin.attemptId, writeScope: ["src/"] }
        t.units["u-win"].status = "blocked"
        t.attempts[runWin.attemptId].launchPending = true
        t.attempts[runWin.attemptId].launchPid = aliveChild.pid
        t.attempts[runWin.attemptId].submittedDigest = null
        t.attempts[runWin.attemptId].transportState = "launching"
        // 模拟 u-other 的执行实例不可观测状态（若全任务对账会误改它为 failed/blocked）
        t.attempts[otherRun.attemptId].sessionKey = null
        return { auditEvent: { type: "test-alive-pid" }, result: null }
      })
      const aliveBlocked = await twDispatch.execute(
        { taskId: "t-sec", action: "unlock", unitId: "u-win", verificationNote: "存活PID" },
        leadExec,
      )
      assert.equal(aliveBlocked.ok, false)
      assert.equal(aliveBlocked.code, "LAUNCH_STILL_IN_FLIGHT")
    } finally {
      try { aliveChild.kill("SIGKILL") } catch {}
    }

    await mutateTask(projectRoot, "t-sec", async (t) => {
      t.attempts[runWin.attemptId].launchPid = deadChild.pid
      return { auditEvent: { type: "test-dead-pid" }, result: null }
    })
    const coldUnlockRes = await twDispatch.execute(
      { taskId: "t-sec", action: "unlock", unitId: "u-win", verificationNote: "死PID仅收敛单实例" },
      leadExec,
    )
    assert.equal(coldUnlockRes.ok, true)
    assert.equal(coldUnlockRes.leaseCleared, true)
    const { task: afterSingleRec } = await readTask(projectRoot, "t-sec")
    assert.equal(afterSingleRec.units["u-other"].status, "running", "单实例恢复 u-win 绝不可改变无关包 u-other 状态")
    assert.equal(afterSingleRec.attempts[otherRun.attemptId].transportState, "running")

    // 对账期间租约替换为新轮次 -> 抛 LEASE_CHANGED_CONFLICT
    const { createRuntimeTools } = await import("../runtime/tools.mjs")
    await mutateTask(projectRoot, "t-sec", async (t) => {
      t.writeLeases["u-win"] = { state: "retired_unsafe", attemptId: runWin.attemptId, writeScope: ["src/"] }
      t.attempts[runWin.attemptId].launchPending = true
      t.attempts[runWin.attemptId].launchPid = deadChild.pid
      return { auditEvent: { type: "test-lease-swap" }, result: null }
    })
    const rtLeaseRace = createRuntimeTools({
      orchestrator: {
        async readRoster() { return { stations: {} } },
        async inspectSession() {
          await mutateTask(projectRoot, "t-sec", async (t) => {
            t.writeLeases["u-win"] = { state: "retired_unsafe", attemptId: "att-newer-gen", writeScope: ["src/"] }
            return { auditEvent: { type: "sim-lease-replaced" }, result: null }
          })
          return { state: "stopped" }
        },
        async cancelSession() { return { state: "stopped" } },
      },
    })
    await assert.rejects(
      () => rtLeaseRace.executeTool("tw-dispatch", { projectRoot, taskId: "t-sec", action: "unlock", unitId: "u-win", verificationNote: "换轮检测" }),
      (e) => e?.code === "LEASE_CHANGED_CONFLICT",
    )

    dispose()
  })
})

test("hosts/dsh resolveExecCwd 优先采用 workingDirectory 且在 header.cwd 为空串时回退至 header.meta.cwd", async () => {
  await withTempProject(async (projectRoot) => {
    const wdDir = path.join(projectRoot, "wd-target")
    const metaDir = path.join(projectRoot, "meta-target")
    const headerDir = path.join(projectRoot, "header-target")
    await fsp.mkdir(wdDir, { recursive: true })
    await fsp.mkdir(metaDir, { recursive: true })
    await fsp.mkdir(headerDir, { recursive: true })

    let currentWd = wdDir
    const host = createFakeDshHost({
      stations: {
        builder: { provider: "openai", model: "gpt-5.3" },
      },
    })
    host.ctx.workingDirectory = {
      get(session) {
        return session ? currentWd : undefined
      },
    }
    const dispose = await apply(host.ctx, {}, {
      userRulesDir: path.join(projectRoot, "empty-user-rules"),
    })
    try {
      const twUnit = host.registeredTools.get("tw-unit")
      const sessionObj = { id: "s-cwd", header: { cwd: headerDir, meta: { cwd: metaDir } } }
      const exec = { agent: { id: "lead-cwd", parentSession: undefined, session: sessionObj } }

      // 1) workingDirectory.get(session) 存在时优先采用它，而不是 header.cwd
      const res1 = await twUnit.execute(
        {
          taskId: "t-wd-prio",
          action: "add",
          unit: { id: "u-wd", title: "wd", kind: "code", station: "builder", writeScope: ["src/"] },
        },
        exec,
      )
      assert.equal(res1.ok, true)
      await readTask(wdDir, "t-wd-prio")

      // 2) workingDirectory 返回空白串且 header.cwd 为空白串时，必须穿透回退到 header.meta.cwd
      currentWd = ""
      sessionObj.header.cwd = "   "
      const res2 = await twUnit.execute(
        {
          taskId: "t-meta-fallback",
          action: "add",
          unit: { id: "u-meta", title: "meta", kind: "code", station: "builder", writeScope: ["src/"] },
        },
        exec,
      )
      assert.equal(res2.ok, true)
      await readTask(metaDir, "t-meta-fallback")
    } finally {
      dispose()
    }
  })
})
