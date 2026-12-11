import assert from "node:assert/strict"
import test, { before } from "node:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { mkdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import childProcess, { spawn } from "node:child_process"
import { EventEmitter, once } from "node:events"
import { syncBuiltinESMExports } from "node:module"
import { Readable } from "node:stream"
import z from "@deepseek-ai/schemastery"

import {
  TOOL_NAME,
  STAGE_ABBREV,
  TW_DISPATCH_OUTPUT_SCHEMA,
  buildDispatchLabel,
  deterministicSessionId,
  isHealthyInflightBatch,
  isHealthyInflightItem,
  roleAbbrev,
  twDispatchDefinition as productionDispatchDefinition,
  twDispatchToolDescription,
} from "../../dsh/tw-dispatch.js"
import {
  NATIVE_DELEGATION_TOOLS,
  SLEEP_CONFIRM_STOP,
  analyzeSleepCommand,
  createSleepConfirmGuard,
  renderSleepConfirmGuide,
} from "../../dsh/sleep-confirm.js"
import { Config, readDshConfigSnapshot, decisionTableText, systemPromptSection } from "../../dsh/settings.js"
import { twToolDefinition as productionTwToolDefinition,runTw,resolveTwExecutable } from "../../dsh/tw-tool.js"
import { createMemberMessageGuard } from "../../dsh/member-message-guard.js"
import { coldSessionReceived } from "../../dsh/subagent-session.js"
import * as hostPlugin from "../../dsh/index.js"
import { cardView,decisionView,roleModel,fixtureReady,fixtureDriveDispatch } from "./v3-fixtures.mjs"
import { inspectDispatchInflight } from "../../runtime-v3/cli.mjs"
// 对账替身只改变私有读 seam；真正 CLI 接缝仍使用生产冻结正文核验。
function hostExec(exec){if(exec?.agent?.id&&exec.agent.session?.header&&exec.agent.session.header.id===undefined)exec.agent.session.header.id=exec.agent.id;return exec}
function twToolDefinition(deps={}){const tool=productionTwToolDefinition(deps);return {...tool,execute:(params,exec)=>tool.execute(params,hostExec(exec))}}
function twDispatchDefinition(ctx,deps={}){
  const tool=productionDispatchDefinition(ctx,{...deps,...(deps.runTw&&!deps.inspectDispatch?{inspectDispatch:(task,cwd,snapshot)=>deps.runTw(["run","--task",task],cwd,snapshot)}:{})})
  return {...tool,async execute(params,exec){const result=await tool.execute(params,hostExec(exec));if(!params.ready&&result?.stop==='needs-brief'){const ready=fixtureReady(result,params.task);assert.ok(ready);return tool.execute({...params,ready:ready.readyRef,brief:Object.fromEntries(ready.slots.map(slot=>[slot.id,'按实际获准本轮业务事实完成合成工作。']))},hostExec(exec))}return result}}
}

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex")

// 投递锁在会话工作目录下创建 .team-work/tasks/<task>/locks，虚构路径会 ENOENT；
// 测试统一使用真实临时目录。
let EXEC_ROOT = ""
let EXEC
before(async () => {
  EXEC_ROOT = await mkdtemp(path.join(os.tmpdir(), "twr-dispatch-exec-"))
  await mkdir(path.join(EXEC_ROOT, ".team-work/tasks/demo-t/locks"), { recursive: true })
  EXEC = { agent: { id: "parent-agent-1", session: { header: { id:"parent-agent-1",cwd: EXEC_ROOT } } } }
})

function planCard(waves, extra = {}) {
  return { ok: true, task: "demo-t", stage: "implementation", stop: null, waves, card: { status: "dispatch", next: "await-reports" }, ...extra }
}
// 冻结正文契约：首行 key 标记 + promptFrozen + SHA-256 摘要；continuation 附全量变体。
function withKeyHeader(text, key, kind, dash) {
  if (typeof text !== "string" || !text.trim()) return text
  if (text.startsWith("# ")) return text
  return `# ${kind}（key: ${key}）${dash}\n\n${text}`
}
function ownerWave(overrides = {}) {
  const key = overrides.dispatchKey ?? "d1-abc123"
  const continuation = overrides.continuation ?? false
  const prompt = withKeyHeader(overrides.prompt ?? "派单全文 PROMPT", key, continuation ? "续派" : "派单", continuation ? "——你在原上下文基础上继续" : "")
  const base = { hostControlled:true,briefVersion:1,
    dispatchKey: key,
    waveId: "wv1",
    kind: "produce",
    role: "owner",
    tier: "junior",
    round: 1,
    continuation: false,
    managedBy: "dsh-dispatch",
    deliver: "deliver",
    modelRef: { provider: "p-a", modelName: "m-j1" },
    weight: 1,
    ...overrides,
    prompt,
    promptFrozen: true,
    promptDigest: sha(prompt),
  }
  // 本轮任何接续都用相同的自足原件，旧上下文仅用于对账而非选正文。
  delete base.promptFull;delete base.promptFullDigest
  return base
}

// 状态化 CLI 桩：dispatch-plan 返回计划；run 返回 wait-inflight 投影；agent-map 按 CAS 登记映射。
function makeRunTw(plan, { failCommands = {}, onCall } = {}) {
  const calls = []
  const mappings = new Map()
  const aborted = new Set()
  const keyOf = (item) => (typeof item?.dispatchKey === "string" && item.dispatchKey) || (typeof item?.key === "string" ? item.key : "")
  const waveItems = () => (plan?.stop === "wait-inflight" ? (Array.isArray(plan?.inflight) ? plan.inflight : []) : Array.isArray(plan?.waves) ? plan.waves : [])
  for (const item of waveItems()) {
    const k = keyOf(item)
    if (item?.registered === true && typeof item?.mappedAgentId === "string" && item.mappedAgentId) mappings.set(k, item.mappedAgentId)
  }
  const projection = (item) => {
    const k = keyOf(item)
    if (mappings.has(k)) return { ...item, registered: true, mappedAgentId: mappings.get(k) }
    return { ...item, registered: false }
  }
  const runTw = async (args, cwd) => {
    calls.push({ cmd: args[0], args, cwd })
    if (onCall) onCall(args[0], args)
    const fail = typeof failCommands[args[0]] === "function" ? failCommands[args[0]](args) : failCommands[args[0]]
    if (fail) return fail
    if (args[0] === "dispatch-plan") return plan
    if (args[0] === "run") {
      const enhance = (it) => { const k = keyOf(it); return mappings.has(k) ? { ...it, registered: true, mappedAgentId: mappings.get(k) } : it }
      if (plan?.stop === "wait-inflight") return { ...plan, transition: "wait-inflight", status: "working", inflight: (plan.inflight ?? []).filter((it) => !aborted.has(keyOf(it))).map(enhance) }
      return { ok: true, task: plan?.task ?? "demo-t", stage: plan?.stage ?? "implementation", status: "working", transition: "wait-inflight", inflight: waveItems().filter((it) => !aborted.has(keyOf(it))).map((it) => enhance({ ...it, registered: mappings.has(keyOf(it)) })) }
    }
    if (args[0] === "dispatch-abort") {
      const key = args[4]
      const item = waveItems().find((it) => keyOf(it) === key)
      if (!item || item.managedBy !== "dsh-dispatch" || item.continuation || item.causeDecisionId || mappings.has(key)) return { ok: false, code: "ABORT_NOT_ELIGIBLE" }
      const idempotent = aborted.has(key)
      aborted.add(key)
      return { ok: true, key, idempotent, aborted: true }
    }
    if (args[0] === "agent-map") {
      const key = args[4], agent = args[6]
      if (aborted.has(key)) return { ok: false, code: "DISPATCH_ABORTED", status: "aborted", agentId: null }
      const old = mappings.get(key)
      if (old && old !== agent) return { ok: false, code: "AGENT_MAP_CONFLICT", status: "conflict", agentId: old }
      const idempotent = old === agent
      mappings.set(key, agent)
      return { ok: true, status: "active", agentId: agent, idempotent }
    }
    throw new Error("unexpected command: " + args[0])
  }
  return { runTw, calls, mappings }
}

function makeCtx(overrides = {}) {
  const started = []
  const drained = []
  const followups = []
  const live = new Map() // 活会话（id → { id, header, events }）——sessions.get 的唯一事实源
  const store = new Map() // 已物化持久（id → { header, events }）——stat/只读 handle 的事实源
  let msgSeq = 0
  const headerOf = (id, parentSession) => ({ id, version: 3, createdAt: 0, parentSession, origin: "subagent" })
  const splice = (session, text) => {
    session.events.push({
      type: "agent/inbox/spliced",
      seq: session.events.length + 1,
      time: 0,
      data: { target: "next-turn", start: 0, inserted: [{ id: "msg-" + (++msgSeq), role: "user", content: Array.isArray(text) ? structuredClone(text) : [{ type: "text", text }] }] },
    })
  }
  const persist = (session) => {
    store.set(session.id, { header: { ...session.header }, inheritedEventCount: session.inheritedEventCount ?? 0, events: session.events.map((e) => ({ ...e, data: structuredClone(e.data) })) })
  }
  const unauthorized = () => Object.assign(new Error("belongs to another parent session"), { code: "UNAUTHORIZED" })
  const ctx = {
    llm: { resolveCallConfig: async (config) => ({ ...config }) },
    subagents: {
      resolveMaxDepth: () => 2,
      getProvider: () => ({ name: "spawn", prepareContinuable: async () => ({}) }),
      startContinuable: async (spec) => {
        const childId = spec.childId ?? spec.request?.childId ?? "gen-" + (++msgSeq)
        if (live.has(childId) || (spec.childId !== undefined && store.has(childId))) {
          throw Object.assign(new Error('subagent "' + childId + '" already exists'), { code: "DUPLICATE_CHILD" })
        }
        started.push(spec)
        const session = { id: childId, header: headerOf(childId, spec.request.parent.id), events: [{ type: "subagent/descriptor", seq: 1, time: 0, data: { mode: "continuable" } }] }
        live.set(childId, session)
        splice(session, spec.request.prompt) // inbox 接受即同步进内存事件流，保留全部块
        persist(session) // 接受即落盘（契约 3）
        return { childId, messageId: "m-" + started.length }
      },
      sendMessage: async (parent, childId, content, options) => {
        let session = live.get(childId)
        if (!session) {
          const cold = store.get(childId)
          if (!cold) throw Object.assign(new Error('subagent "' + childId + '" is unavailable'), { code: "NOT_RESUMABLE" })
          if (cold.header.parentSession !== parent.id) throw unauthorized()
          session = { id: childId, header: { ...cold.header }, events: cold.events.map((e) => ({ ...e, data: structuredClone(e.data) })) } // 冷唤醒重建 Agent
          live.set(childId, session)
        } else if (session.header.parentSession !== parent.id) {
          throw unauthorized()
        }
        followups.push({ childId, text: content[0]?.text, content: structuredClone(content), options })
        splice(session, content)
        persist(session)
        return "msg-" + (++msgSeq)
      },
      drainContinuableChildren: async (_parent, ids) => {
        for (const id of ids) {
          drained.push(id)
          live.delete(id)
        }
      },
    },
    sessions:
      overrides.sessions ?? {
        get: (id) => live.get(id),
        flush: async (session) => { persist(session); return true },
      },
    sessionPersistence:
      overrides.sessionPersistence ?? {
        supportsRawArtifacts: true,
        stat: async (id) => { const s = store.get(id); return s ? { header: { ...s.header }, revision: "revision-example" } : undefined },
        open: async (id, access) => {
          assert.equal(access, "read")
          const s = store.get(id)
          if (!s) throw Object.assign(new Error("not found"), { code: "NOT_RESUMABLE" })
          return { header: { ...s.header }, inheritedEventCount: s.inheritedEventCount, read: async () => ({ events: s.events.map((e) => ({ ...e, data: structuredClone(e.data) })) }), close: async () => {} }
        },
      },
    ...overrides,
  }
  return {
    ctx, started, drained, followups,
    injectLive(id, { received = null, parentSession = EXEC.agent.id, inheritedEventCount = 0, seedEvents = [] } = {}) {
      const session = { id, header: headerOf(id, parentSession), inheritedEventCount, events: [...seedEvents, { type: "subagent/descriptor", seq: seedEvents.length + 1, time: 0, data: { mode: "continuable" } }] }
      if (received != null) splice(session, received)
      live.set(id, session)
      return session
    },
    injectCold(id, { received = null, parentSession = EXEC.agent.id, materialized = true, inheritedEventCount = 0, seedEvents = [] } = {}) {
      const session = { id, header: headerOf(id, parentSession), inheritedEventCount, events: [...seedEvents, { type: "subagent/descriptor", seq: seedEvents.length + 1, time: 0, data: { mode: "continuable" } }] }
      if (received != null) splice(session, received)
      if (materialized) persist(session)
      return session
    },
    liveIds: () => [...live.keys()],
    storeIds: () => [...store.keys()],
  }
}

function makeTool(deps = {}, ctxOverrides = {}) {
  const made = makeCtx(ctxOverrides)
  const tool = twDispatchDefinition(made.ctx, deps)
  return { tool, ...made }
}

function inflightCard(items, extra = {}) {
  return { ok: true, task: "demo-t", stage: "implementation", stop: "wait-inflight", waves: [], dispatchKey: items[0]?.key ?? "d1-x", inflight: items, card: { status: "wait-inflight" }, ...extra }
}
function inflightItem(overrides = {}) {
  const key = overrides.key ?? "d1-abc123"
  const continuation = overrides.continuation ?? false
  const prompt = withKeyHeader(overrides.prompt ?? "原派单全文", key, continuation ? "续派" : "派单", continuation ? "——你在原上下文基础上继续" : "")
  const base = {
    key, waveId: "wv1", role: "owner", tier: "junior", round: 1, kind: "produce", continuation: false,hostControlled:true,briefVersion:1,managedBy:"dsh-dispatch",
    modelRef: { provider: "p-a", modelName: "m-j1" }, registered: false,
    ...overrides,
    prompt,
    promptFrozen: true,
    promptDigest: sha(prompt),
  }
  delete base.promptFull;delete base.promptFullDigest
  return base
}

function makeSpySleepConfirm() {
  const notes = []
  return {
    notes,
    noteDispatch(exec, card) { notes.push({ exec, card }) },
    aroundExecute: async (_exec, next) => next(),
    clearTurn() {},
  }
}

function makeGuardExec(agent, command, extra = {}) {
  const contexts = []
  const exec = {
    name: "bash",
    callId: extra.callId ?? "call-1",
    rootCallId: extra.rootCallId ?? "root-1",
    parent: extra.parent ?? Symbol("ptc"),
    agent,
    arguments: { command, description: "test", ...(extra.workdir ? { workdir: extra.workdir } : {}), ...(extra.runInBackground ? { run_in_background: true } : {}) },
    deferContext(context) { contexts.push(context) },
  }
  return { exec, contexts }
}

function makeGuardAgent(id = "lead-guard") {
  return { id, phase: { kind: "running", turn: 1, step: 1 }, session: { header: { cwd: "/proj" } } }
}

function setGuardStep(agent, turn, step) {
  agent.phase = { kind: "running", turn, step }
}

function memberProbe(guard, { root = EXEC_ROOT, key = "d1-example", task = "demo-t", role = "owner", child = "member-example", lead = "lead-example" } = {}) {
  const wave = ownerWave({ dispatchKey: key, role })
  const header = { id: child, parentSession: lead, cwd: root }
  const session = { id: child, header }
  const member = { id: child, session, phase: { kind: "running", turn: 1, step: 1 } }
  const binding = { cwd: root, task, key, sessionId: child, leadId: lead, role, promptDigest: wave.promptDigest }
  const admission = { type: "user/message", data: { content: [{ type: "text", text: wave.prompt }] } }
  const notices = []
  const deliveries = []
  const exec = { name: "send_message", agent: member, arguments: { agent: "父会话路由", message: "例行进展" }, deferContext: (msg) => notices.push(msg) }
  const fire = (overrides = {}) => guard.aroundExecute({ ...exec, ...overrides }, () => {
    deliveries.push(overrides.arguments ?? exec.arguments)
    return { isError: false, value: { messageId: "原生回执" } }
  })
  return { exec, member, session, binding, admission, fire, notices, deliveries }
}

// —— 宿主直接对账专项（收编自 dsh-binding 包验证矩阵：Ghost Wave、并发屏障、崩溃窗口、收单核验）——
// 这些用例使用独立的状态化夹具 makeBindingFixture：dispatch-plan/run/agent-map 共享同一映射账本，
// 宿主会话（活/冷/异主/缺失）由 fixture 注入，验证 tw-dispatch 对账链在崩溃窗口与迟到调用下的行为。
const bKey = "d2-example"
const bParent = "parent-example"
const bPrompt = "# 派单（key: " + bKey + "）\n\n冻结正文"
const bFull = "# 续派全量变体（key: " + bKey + "）——原会话上下文不可用时的自足派单\n\n完整正文"
const bIncremental = "# 续派（key: " + bKey + "）——你在原上下文基础上继续\n\n增量正文"
function bindingWave(extra = {}) {
  const value = { hostControlled:true,briefVersion:1,dispatchKey: bKey, waveId: "wv2", role: "owner", kind: "produce", round: 1, continuation: false, managedBy: "dsh-dispatch", prompt: bPrompt, promptFrozen: true, promptDigest: sha(bPrompt), modelRef: { provider: "provider-example", modelName: "model-example" }, ...extra }
  return value
}
const bindingInbox = (...texts) => ({ type: "agent/inbox/spliced", data: { inserted: [{ content: texts.map((text) => ({ type: "text", text })) }] } })

async function makeBindingFixture({ item = bindingWave(), registered = false, firstDispatch = false, blockStart, mapStatus = "active", mapReply } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "twr-binding-fixture-"))
  await mkdir(path.join(root, ".team-work/tasks/demo/locks"), { recursive: true })
  const id = item.expectedAgentId ?? deterministicSessionId("demo", bKey)
  const mappings = new Map(registered ? [[bKey, id]] : [])
  const live = new Map()
  const stored = new Map()
  const starts = [], sends = [], calls = []
  let planCalls = 0, sessionReads = 0, mapCalls = 0, state = mapStatus
  const persisted = (session) => stored.set(session.header.id, { header: { ...session.header }, inheritedEventCount: session.inheritedEventCount ?? 0, events: structuredClone(session.events ?? []) })
  const ctx = {
    sessions: {
      get: (childId) => { sessionReads++; return live.get(childId) },
      flush: async (session) => { persisted(session); return true },
    },
    sessionPersistence: {
      stat: async (childId) => stored.has(childId) ? { header: stored.get(childId).header } : undefined,
      open: async (childId) => {
        const snapshot = stored.get(childId)
        if (!snapshot) throw new Error("missing stored session")
        return { inheritedEventCount: snapshot.inheritedEventCount, read: async () => ({ events: structuredClone(snapshot.events) }), close: async () => {} }
      },
    },
    llm: { resolveCallConfig: async (target) => target },
    subagents: {
      getProvider: () => ({ prepareContinuable() {} }),
      resolveMaxDepth: () => 1,
      startActivation: async (spec) => {
        starts.push(spec)
        if (blockStart) await blockStart()
        const session = { header: { id: spec.childId, parentSession: bParent,cwd:root }, events: [bindingInbox("Agent example sent a message:", spec.prompt[0].text, "宿主引导")] }
        live.set(spec.childId, session); persisted(session)
        return { childId: spec.childId, messageId: "message-example" }
      },
      sendMessage: async (...args) => {
        sends.push(args)
        const [, childId, blocks] = args
        const previous = stored.get(childId)
        if (!previous) throw new Error("missing stored session")
        const session = { header: { ...previous.header }, inheritedEventCount: previous.inheritedEventCount, events: [...previous.events, bindingInbox("Agent example sent a message:", ...blocks.map((block) => block.text))] }
        live.set(childId, session); persisted(session)
        return "message-example"
      },
    },
  }
  const projection = () => ({ ...item, registered: mappings.has(bKey), ...(mappings.has(bKey) ? { mappedAgentId: mappings.get(bKey) } : {}) })
  const runTw = async (args) => {
    calls.push(args)
    if (args[0] === "dispatch-plan") {
      planCalls++
      if (firstDispatch && planCalls === 1) return { ok: true, task: "demo", stage: "implementation", stop: null, waves: [item] }
      return { ok: true, task: "demo", stage: "implementation", stop: "wait-inflight", inflight: [projection()] }
    }
    if (args[0] === "run") return { ok: true, task: "demo", stage: "implementation", status: "working", transition: "wait-inflight", inflight: [projection()] }
    if (args[0] === "dispatch-abort") {
      if (state === "aborted") return { ok: true, idempotent: true, aborted: true }
      if (state !== "active" || mappings.has(bKey) || item.managedBy !== "dsh-dispatch" || item.continuation || item.causeDecisionId) return { ok: false, code: "ABORT_NOT_ELIGIBLE" }
      state = "aborted"
      return { ok: true, key: bKey, idempotent: false, aborted: true }
    }
    assert.equal(args[0], "agent-map")
    const target = args[6], old = mappings.get(bKey)
    const override = mapReply?.({ count: ++mapCalls, target, old, state })
    if (override !== undefined) return override
    if (state === "aborted") return { ok: false, code: "DISPATCH_ABORTED", status: "aborted", agentId: old ?? null }
    if (state === "superseded") return { ok: false, code: "DISPATCH_SUPERSEDED", status: "superseded", agentId: old ?? null }
    if (old && old !== target) return { ok: false, code: "AGENT_MAP_CONFLICT", status: state, agentId: old }
    if (state === "reported") return { ok: true, status: "reported", agentId: old ?? null, idempotent: true }
    const idempotent = old === target
    if (!idempotent) mappings.set(bKey, target)
    return { ok: true, status: "active", agentId: target, idempotent }
  }
  const exec = { agent: { id: bParent, session: { header: { cwd: root } } } }
  const dispatch = twDispatchDefinition(ctx, { runTw })
  return { root, id, ctx, mappings, live, stored, starts, sends, calls, exec, dispatch, runTw, get sessionReads() { return sessionReads }, setStatus: (v) => { state = v }, setSession: (events, { cold = false, inherited = 0, parentId = bParent } = {}) => { const s = { header: { id, parentSession: parentId,cwd:root }, inheritedEventCount: inherited, events }; persisted(s); if (!cold) live.set(id, s) } }
}

async function prepareSessionResetE2E(task) {
  const f = await makeBindingFixture()
  const snapshot = { entryId: "team-work-dsh", profile: "profile-example", tiers: { junior: { provider: "provider-example", model: "model-basic" }, senior: { provider: "provider-example", model: "model-standard" }, expert: { provider: "provider-example", model: "model-advanced" } } }
  const tw = twToolDefinition({ configSnapshot: () => snapshot })
  const {fixtureTw:terminalTw}=await import("./v3-fixtures.mjs");const call=async args=>{if(args[0]==='dispatch-plan'||args[0]==='agent-map')return terminalTw(args,{projectRoot:f.root});if(['deliver','review'].includes(args[0])){const key=args[args.indexOf('--key')+1],registry=JSON.parse(await readFile(path.join(f.root,'.team-work/tasks',task,'agents.json'),'utf8')),id=registry.mappings[key];return tw.execute({args},{agent:{id,session:{header:{id,parentSession:bParent,cwd:f.root}}}})}return tw.execute({args},f.exec)}
  assert.equal((await call(["open", "--name", task, "--objective", "验证 session-reset 端到端", "--entry", "code-review", "--raw-requirement", "虚构需求"])).ok, true)
  const dispatch = twDispatchDefinition(f.ctx, { configSnapshot: () => snapshot })
  assert.equal((await call(["plan","--task",task,"--path","R.md"])).ok,true)
  const c1 = await dispatch.execute({ task }, f.exec)
  assert.equal((await call(["decide", "--task", task, "--choice", "1", "--decision-id", cardView(c1).decisionId])).ok, true)

  const o1 = await dispatch.execute({ task }, f.exec)
  assert.equal(o1.nextAction, "wait-children")
  await (await import("node:fs/promises")).writeFile(path.join(f.root, "R.md"), "v1\n", "utf8")
  assert.equal((await call(["deliver", "--task", task, "--key", o1.dispatched[0].key, "--outcome", "delivered", "--summary", "v1", "--paths", "R.md"] )).accepted, true)
  const rev1 = await dispatch.execute({ task }, f.exec)
  assert.equal(rev1.nextAction, "wait-children")
  assert.equal((await call(["review", "--task", task, "--key", rev1.dispatched[0].key, "--recommendation", "rework", "--summary", "重做", "--findings", '[{"severity":"risk","statement":"重做","disposition":"must-fix","scope":{"kind":"all-covered"}}]'] )).accepted,true)

  assert.equal((await call([
    "roles", "--task", task, "--set", "owner=provider-example/model-standard",
    "--user-quote", "升档到 standard",
  ])).ok, true)
  const freshCard = await dispatch.execute({ task }, f.exec)
  assert.equal(freshCard.stop, "awaiting-user")
  assert.equal(freshCard.code, "REQUIRES_FRESH_SESSION")
  assert.equal((await call(["decide", "--task", task, "--choice", "2", "--decision-id", cardView(freshCard).decisionId])).ok, true)
  return { f, call, dispatch, oldSessionId: o1.dispatched[0].sessionId }
}

export { Config, EXEC, EXEC_ROOT, EventEmitter, NATIVE_DELEGATION_TOOLS, Readable, SLEEP_CONFIRM_STOP, STAGE_ABBREV, TOOL_NAME, TW_DISPATCH_OUTPUT_SCHEMA, analyzeSleepCommand, assert, bFull, bIncremental, bKey, bParent, bPrompt, before, bindingInbox, bindingWave, buildDispatchLabel, cardView, childProcess, coldSessionReceived, createHash, createMemberMessageGuard, createSleepConfirmGuard, decisionTableText, decisionView, deterministicSessionId, fixtureDriveDispatch, fixtureReady, hostExec, hostPlugin, inflightCard, inflightItem, inspectDispatchInflight, isHealthyInflightBatch, isHealthyInflightItem, makeBindingFixture, makeCtx, makeGuardAgent, makeGuardExec, makeRunTw, makeSpySleepConfirm, makeTool, memberProbe, mkdir, mkdtemp, once, os, ownerWave, path, planCard, prepareSessionResetE2E, productionDispatchDefinition, productionTwToolDefinition, readDshConfigSnapshot, readFile, renderSleepConfirmGuide, resolveTwExecutable, rm, roleAbbrev, roleModel, runTw, setGuardStep, sha, spawn, syncBuiltinESMExports, systemPromptSection, test, twDispatchDefinition, twDispatchToolDescription, twToolDefinition, withKeyHeader, writeFile, z }
