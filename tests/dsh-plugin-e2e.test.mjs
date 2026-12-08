// 显式选定新版隔离宿主，验证真实 Cordis 生命周期；不读取用户的宿主或 profile。
import assert from "node:assert/strict"
import { readFile, mkdtemp, rm, mkdir, writeFile, realpath } from "node:fs/promises"
import { createHash } from "node:crypto"
import os from "node:os"
import { createRequire } from "node:module"
import path from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import vm from "node:vm"
import { coldSessionReceived } from "../dsh/subagent-session.js"

const verifiedHostVersions = ["0.2.0-rc.2", "0.2.1-rc.2"]

async function hostContext(t) {
  const host = process.env.DSH_TEST_HOST
  if (!host) { t.skip("未指定 DSH_TEST_HOST；新版隔离宿主验证未执行"); return null }
  const metadata = JSON.parse(await readFile(path.join(host, "package.json"), "utf8"))
  assert.equal(metadata.name, "@deepseek-ai/dsh")
  const require = createRequire(path.join(host, "package.json"))
  const { evaluatePluginCompatibility } = await import(pathToFileURL(require.resolve("@deepseek-ai/dsh-app-boot")).href)
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"))
  assert.equal(evaluatePluginCompatibility(manifest, {}, metadata.version), undefined, "实际宿主须通过当前根包的官方兼容检查")
  const { Context } = await import(pathToFileURL(require.resolve("@deepseek-ai/cordis")).href)
  return new Context({ _isRoot: true })
}

test("真实宿主兼容检查：已测两版通过，加载范围边界遵循声明", async (t) => {
  const ctx = await hostContext(t)
  if (!ctx) return
  const require = createRequire(path.join(process.env.DSH_TEST_HOST, "package.json"))
  const { evaluatePluginCompatibility } = await import(pathToFileURL(require.resolve("@deepseek-ai/dsh-app-boot")).href)
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"))
  for (const version of verifiedHostVersions) assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined)
  const oldManifest = { ...manifest, peerDependencies: { "@deepseek-ai/dsh": "0.2.0-rc.2" } }
  assert.equal(evaluatePluginCompatibility(oldManifest, {}, "0.2.1-rc.2").exempted, false)
  // 以下版本仅作范围规则输入，不代表它们已发布或已完成运行验证。
  for (const version of ["0.2.0-rc.3", "0.2.0", "0.2.1-rc.1", "0.2.1", "0.2.2-rc.1", "0.2.99", "0.3.0-rc.1", "0.3.0", "1.0.0"]) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, version)
  }
  for (const version of ["0.1.7-rc.2", "0.2.0-rc.1"]) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version).exempted, false, version)
  }
})

test("新版真实 Cordis：空 tiers 可启动，只注册 tw/tw-dispatch 和内嵌 skill", async (t) => {
  const ctx = await hostContext(t)
  if (!ctx) return
  const plugin = await import("../dsh/index.js")
  const registered = [], configurations = []
  ctx.provide("subagents", {})
  ctx.provide("skills", { register(spec) { registered.push(["skill", spec.name]); return () => {} } })
  ctx.provide("tools", { register(definition) { registered.push(["tool", definition.name]); return () => {} } })
  ctx.provide("settings", { configure(options) { configurations.push(options); return () => {} } })
  const fiber = ctx.plugin(plugin, {})
  await fiber
  assert.deepEqual(registered.filter(([kind]) => kind === "tool").map(([, name]) => name), ["tw", "tw-dispatch"])
  assert.deepEqual(registered.filter(([kind]) => kind === "skill").map(([, name]) => name), ["team-work", "clarity-writing", "clarity-review"])
  assert.deepEqual(configurations, [{ auto: false }])
  await fiber.dispose()
})

test("新版真实 skill 工具：随包正文/相邻资源/来源优先级及插件独立释放", async (t) => {
  const ctx = await hostContext(t)
  if (!ctx) return
  const host = process.env.DSH_TEST_HOST
  const require = createRequire(path.join(host, "package.json"))
  const { SkillRegistry } = await import(pathToFileURL(require.resolve("@deepseek-ai/dsh-skill")).href)
  const { SandboxedFileSystem } = await import(pathToFileURL(require.resolve("@deepseek-ai/dsh-fs-sandbox")).href)
  const skillToolPlugin = await import(pathToFileURL(require.resolve("@deepseek-ai/dsh-tool-skill")).href)
  const runtimePlugin = await import("../dsh/index.js")
  const tools = new Map()
  ctx.provide("tools", { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) }, get(name) { return tools.get(name) } })
  ctx.provide("agents", {})
  ctx.provide("systemPrompt", { section() { return () => {} } })
  ctx.provide("workingDirectory", { ensure: async (agent) => agent.session.header.cwd })
  ctx.provide("subagents", {})
  ctx.provide("sandboxPolicy", { defaultMode: "read-only", resolve: () => ({ mode: "read-only" }) })
  const filesystemBackend = ctx.plugin(SandboxedFileSystem, {})
  await filesystemBackend
  const registry = ctx.plugin(SkillRegistry)
  await registry
  const loader = ctx.plugin(skillToolPlugin)
  await loader
  const installed = ctx.plugin(runtimePlugin)
  await installed
  const skillTool = tools.get("skill")
  const cwd = await mkdtemp(path.join(os.tmpdir(), "twr-skill-host-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const exec = { agent: { id: "agent-example", session: { header: { cwd } } }, signal: new AbortController().signal }
  for (const [name, directory] of [["team-work", "team-work-v3"], ["clarity-writing", "clarity-writing"], ["clarity-review", "clarity-review"]]) {
    const loaded = await skillTool.execute({ name }, exec)
    assert.equal(loaded.provider, "runtime")
    assert.equal(loaded.resourceBase.path, path.resolve("skills", directory))
    assert.equal(loaded.content, await readFile(path.join(loaded.resourceBase.path, "SKILL.md"), "utf8"))
    assert.match(skillTool.output.render({ name }, loaded)[0].text, new RegExp(name))
    const resource = name === "team-work" ? "references/scenarios.md" : "../clarity-guidance/output-standard.md"
    const target = await ctx.fs.resolve(path.resolve(loaded.resourceBase.path, resource))
    assert.ok((await ctx.fs.readText(target, exec.signal)).length > 0)
    if (name === "clarity-review") assert.ok((await ctx.fs.readText(await ctx.fs.resolve(path.join(loaded.resourceBase.path, "references/review-rules.md")), exec.signal)).length > 0)
  }
  // 真实 filesystem provider 在临时根里产生项目/用户来源，不访问个人技能。
  const filesystemPlugin = await import(pathToFileURL(require.resolve("@deepseek-ai/dsh-skill-filesystem")).href)
  const project = path.join(cwd, "project-example")
  const isolatedUser = path.join(cwd, "user-example")
  const { resolveTeamWorkReferencesDir } = await import("../dsh/skill-embed.js")
  const projectSkill = path.join(project, ".dsh/skills/clarity-writing")
  const projectTeamWorkSkill = path.join(project, ".dsh/skills/team-work-v3")
  await mkdir(path.join(project, ".git"), { recursive: true })
  await mkdir(path.join(isolatedUser, "skills/clarity-writing"), { recursive: true })
  await writeFile(path.join(isolatedUser, "skills/clarity-writing/SKILL.md"), "---\nname: clarity-writing\ndescription: 用户来源\n---\n用户正文")
  exec.agent.session.header.cwd = project
  const filesystem = ctx.plugin(filesystemPlugin, { dshHome: isolatedUser, agentsHome: path.join(cwd, "agents-empty"), bundledSkillDir: path.join(cwd, "bundled-empty"), watch: false })
  await filesystem
  assert.equal((await skillTool.execute({ name: "clarity-writing" }, exec)).provider, "runtime")
  await mkdir(projectSkill, { recursive: true })
  await writeFile(path.join(projectSkill, "SKILL.md"), "---\nname: clarity-writing\ndescription: 项目来源\n---\n项目正文")
  await mkdir(path.join(projectTeamWorkSkill, "references"), { recursive: true })
  await writeFile(path.join(projectTeamWorkSkill, "SKILL.md"), "---\nname: team-work\ndescription: 项目来源 team-work\n---\n项目 team-work 正文")
  for (const refFile of ["topology-and-cost.md", "scenarios.md", "dsh-orchestration.md", "rules.md"]) {
    await writeFile(path.join(projectTeamWorkSkill, "references", refFile), "# 项目级 " + refFile)
  }
  ctx.skills.invalidateCache()
  const projectLoaded = await skillTool.execute({ name: "clarity-writing" }, exec)
  assert.equal(projectLoaded.provider, "filesystem")
  assert.equal(projectLoaded.content, "项目正文")
  assert.equal(projectLoaded.resourceBase.path, projectSkill)
  const projectTeamWorkLoaded = await skillTool.execute({ name: "team-work" }, exec)
  assert.equal(projectTeamWorkLoaded.provider, "filesystem")
  assert.equal(projectTeamWorkLoaded.resourceBase.path, projectTeamWorkSkill)
  const projectRefDir = resolveTeamWorkReferencesDir(projectTeamWorkLoaded.resourceBase)
  for (const refFile of ["topology-and-cost.md", "scenarios.md", "dsh-orchestration.md", "rules.md"]) {
    const resolvedRef = await ctx.fs.resolve(path.join(projectRefDir, refFile))
    assert.equal(await ctx.fs.readText(resolvedRef, exec.signal), "# 项目级 " + refFile)
  }
  await rm(projectSkill, { recursive: true })
  await rm(projectTeamWorkSkill, { recursive: true })
  ctx.skills.invalidateCache()
  const duplicateOff = ctx.skills.register({ name: "clarity-writing", description: "重复条目", source: "duplicate-example", content: "不得替换" })
  duplicateOff()
  assert.notEqual((await skillTool.execute({ name: "clarity-writing" }, exec)).content, "不得替换")
  await installed.dispose()
  assert.equal((await skillTool.execute({ name: "clarity-writing" }, exec)).content, "用户正文")
  assert.equal((await ctx.skills.get("clarity-writing", { cwd: project, scope: exec.agent })).source, "user-dsh")
  assert.equal(await ctx.skills.get("clarity-review", { cwd: project, scope: exec.agent }), undefined)
  await filesystem.dispose()
  await loader.dispose()
  await registry.dispose()
  await filesystemBackend.dispose()
  t.diagnostic("实际 skill 工具、filesystem 选源和 read-only SandboxedFileSystem 相邻资源读取通过；这是宿主文件接口权限，不是内核 shell sandbox。")
})

test("新版真实 JSONL 后端：单块业务正文冷持久读取保留，业务正文收单判定不变", async (t) => {
  const ctx = await hostContext(t)
  if (!ctx) return
  const require = createRequire(path.join(process.env.DSH_TEST_HOST, "package.json"))
  const persistencePlugin = await import(pathToFileURL(require.resolve("@deepseek-ai/dsh-session-persistence-jsonl")).href)
  const JsonlPersistence = persistencePlugin.default ?? persistencePlugin
  const { createUserMessage } = await import(pathToFileURL(require.resolve("@deepseek-ai/dsh-llm")).href)
  const root = await mkdtemp(path.join(os.tmpdir(), "twr-message-blocks-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const backend = ctx.plugin(JsonlPersistence, { root, compression: "none" })
  await backend
  const persistence = ctx.get("sessionPersistence")
  const content = [{ type: "text", text: "本轮业务派单" }]
  const writer = await persistence.create({ id: "child-example", version: 4, createdAt: 0, isSeeded: false, delegationDepth: 1, cwd: root, parentSession: "parent-example", origin: "subagent" })
  try {
    await writer.append([{ type: "agent/inbox/spliced", seq: 0, time: 0, data: { target: "next-turn", start: 0, inserted: [createUserMessage({ content, source: { kind: "user" } })] } }])
    await writer.flush()
  } finally { await writer.close() }
  const reader = await persistence.open("child-example", "read")
  try { assert.deepEqual((await reader.read()).events[0].data.inserted[0].content, content) } finally { await reader.close() }
  assert.deepEqual(await coldSessionReceived(persistence, "child-example", undefined, ["本轮业务派单"]), { ok: true, received: true, currentReceived: true })
  await backend.dispose()
  const reopened = ctx.plugin(JsonlPersistence, { root, compression: "none" })
  await reopened
  assert.deepEqual(await coldSessionReceived(ctx.get("sessionPersistence"), "child-example", undefined, ["本轮业务派单"]), { ok: true, received: true, currentReceived: true })
  await reopened.dispose()
  t.diagnostic("真实 JSONL 后端跨实例保存和冷读通过；start/send 的完整宿主调度与真实模型未在此测试中执行。")
})

test("新版真实 Cordis：客户端只等各功能依赖，服务迟到可注册，dispose 释放所有贡献", async (t) => {
  const ctx = await hostContext(t)
  if (!ctx) return
  let entry
  vm.runInNewContext(await readFile(new URL("../dsh/client/badge.js", import.meta.url), "utf8"), {
    window: { __ModuleLoader__: { load(registration) { entry = registration } } },
  })
  const plugin = entry.factory(() => ({}))
  let triggerOff = 0, slotOff = 0, servedOff = 0
  const slotNames = [], sources = []
  ctx.provide("inputTriggers", { registerSource(source) { sources.push(source); return () => { triggerOff += 1 } } })
  const fiber = ctx.plugin(plugin)
  await fiber
  assert.equal(sources.length, 1, "无需 remote/sessions/configForms 即可装载档位候选")
  assert.equal(slotNames.length, 0)
  ctx.provide("slots", {
    inject(_name, install) { return install() },
    register(options) { slotNames.push(options.name); return () => { slotOff += 1 } },
  })
  ctx.provide("configForms", {
    get(id) { assert.equal(id, "team-work-dsh"); return { getSnapshot() { return { status: "ready", value: { tiers: {} } } } } },
    whileServed(namespaces, register) {
      assert.deepEqual(Array.from(namespaces), ["team-work-dsh"])
      const off = register(new Set(namespaces))
      return () => { servedOff += 1; off() }
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(slotNames, ["plugins.bundle.config"])
  ctx.provide("sessions", { subagentAddress() { return undefined } })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(slotNames, ["plugins.bundle.config", "conversation.input.right"])
  await fiber.dispose()
  assert.equal(triggerOff, 1)
  assert.equal(slotOff, 2)
  assert.equal(servedOff, 1)
})

test("新版真实 Cordis：组件按完整服务名读取 remote，目录加载不触发命名空间 guard", async (t) => {
  const ctx = await hostContext(t)
  if (!ctx) return
  let entry, component, props, providerReads = 0, modelReads = 0
  const effects = [], cleanup = []
  const React = {
    createElement(type, props, ...children) { return { type, props: { ...props, children } } },
    useState(initial) { return [typeof initial === "function" ? initial() : initial, () => {}] },
    useEffect(effect) { effects.push(effect) },
  }
  vm.runInNewContext(await readFile(new URL("../dsh/client/badge.js", import.meta.url), "utf8"), {
    window: { __ModuleLoader__: { load(registration) { entry = registration } } },
  })
  ctx.provide("remote", new Proxy({}, { get() { throw new Error("cannot get property remote.llm without inject") } }))
  ctx.provide("remote.llm", { async listProviders() { providerReads += 1; return { ok: true, value: [] } } })
  ctx.provide("remote.session", { async modelCatalog() { modelReads += 1; return { ok: true, value: { groups: [], failures: [] } } } })
  ctx.provide("slots", {
    inject(_name, install) { return install() },
    register(options, render) { props = options.inject(); component = render; return () => {} },
  })
  ctx.provide("configForms", {
    get() { return { getSnapshot() { return { status: "ready", writable: true, revision: "revision-demo", value: { tiers: {} } } }, subscribe() { return () => {} } } },
    whileServed(_namespaces, register) { return register(new Set(["team-work-dsh"])) },
  })
  const fiber = ctx.plugin(entry.factory((name) => name === "react" ? React : {}))
  await fiber
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.doesNotThrow(() => component(props))
  for (const effect of effects) cleanup.push(effect())
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(providerReads, 1)
  assert.equal(modelReads, 1)
  cleanup.forEach((dispose) => dispose?.())
  await fiber.dispose()
})

test("隔离宿主 PTC：原生 SDK 软提示未调用发送，下一 Step 仅一次，并给外层 deferContext", async (t) => {
  const ctx = await hostContext(t)
  if (!ctx) return
  const require = createRequire(path.join(process.env.DSH_TEST_HOST, "package.json"))
  const load = async (name) => import(pathToFileURL(require.resolve("@deepseek-ai/" + name)).href)
  let control, tools, ptc, scope
  try {
    [control, tools, ptc, scope] = await Promise.all([load("dsh-tool-subagent-control"), load("dsh-tools"), load("dsh-tool-executor-ptc"), load("dsh-scope")])
  } catch (error) {
    if (error?.code !== "MODULE_NOT_FOUND" && error?.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error
    t.skip("该隔离宿主缺少本用例的现代 PTC 接缝，发送未验")
    return
  }
  if (typeof ptc.PtcExecutor !== "function") { t.skip("该隔离宿主未暴露 PtcExecutor，发送未验"); return }
  const { createMemberMessageGuard } = await import("../dsh/member-message-guard.js")
  const cwd = await mkdtemp(path.join(os.tmpdir(), "tw-ptc-member-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const received = []
  const subagents = {
    resolveName(_agent, name) { return name === "父会话别名" ? "lead-example" : name },
    async sendMessage(_agent, target, blocks) { received.push({ target, blocks }); return "真实工具消息回执" },
  }
  ctx.provide("subagents", subagents)
  ctx.provide("systemPrompt", { getContextOrder: () => 10, getSectionOrder: () => 10, context() {}, section() {}, tools() {} })
  ctx.provide("workingDirectory", { ensure: () => cwd })
  await ctx.plugin(tools.ToolsService).ready
  control.apply(ctx, { interrupt: false })
  // 程序驱动替身只调用宿主真实生成的 SDK 绑定，不替代工具调度、校验、回执和 additionalContexts 合并。
  const runtime = {
    language: "typescript", programFormat: "function-body", retainsState: false, release() {},
    resolve(input) { return { ...input, timeoutMs: null } },
    async run({ bindings, program }) {
      const sdk = bindings[0].functions
      const calls = Array.from({ length: Number(program) }, () => sdk.send_message({ agent: "父会话别名", message: "需要协调的示例" }))
      const results = (await Promise.allSettled(calls)).map((entry) => entry.status === "fulfilled" ? entry.value : { error: entry.reason.message })
      return { logs: [], value: results }
    },
  }
  ctx.provide("ptcRuntime", runtime)
  const guard = createMemberMessageGuard({ resolveRecipient: (exec, name) => subagents.resolveName(exec.agent, name), reportStatus: () => "unreported" })
  ctx.on("tools/execute", (exec, next) => guard.aroundExecute(exec, next))
  t.after(() => guard.dispose())
  const executor = new ptc.PtcExecutor(ctx)
  const session = { id: "member-example", header: { id: "member-example", cwd, parentSession: "lead-example" }, append() {} }
  const agent = { id: session.id, session, phase: { kind: "running", turn: 1, step: 1 } }
  agent.ctx = scope.createScope(ctx, agent).ctx
  guard.trackDispatch({ cwd, task: "示例任务", key: "d1-example", sessionId: session.id, leadId: "lead-example", role: "owner" }, true)
  let sequence = 0
  const run = (sender, calls) => executor.execute({ calls: [{ type: "tool-call", id: "call-" + (++sequence), name: "run_code", arguments: JSON.stringify({ code: String(calls), description: "验证原生消息守卫" }) }], signal: new AbortController().signal, agent: sender })
  const first = await run(agent, 2)
  assert.equal(first.results[0].result.isError, false)
  assert.ok(first.results[0].result.value.result.every((item) => /未发送|还没发/.test(item.error)))
  assert.equal(received.length, 0, "两次 SDK 调用均未进入原生发送体")
  assert.equal(first.additionalContexts?.length, 1, JSON.stringify(first))
  assert.match(first.additionalContexts[0].content[0].text, /这条消息还没发/)
  agent.phase.step = 2
  const later = await run(agent, 2)
  assert.equal(later.additionalContexts?.length ?? 0, 0)
  assert.equal(received.length, 1, "后续 Step 的并发调用仅有一条送达")
  assert.equal(received[0].target, "lead-example")
  const ordinary = { ...agent, id: "ordinary-example", session: { ...session, id: "ordinary-example", header: { ...session.header, id: "ordinary-example" } } }
  ordinary.ctx = scope.createScope(ctx, ordinary).ctx
  await run(ordinary, 1)
  assert.equal(received.length, 2, "相同父级但无正式映射的普通委派不拦截")
})

// 真实宿主：只把模型推理替换为脚本。Session、AgentLoop、SubagentRuntime、spawn、
// JSONL、工具执行器及生产插件均取隔离发行包，不替换映射、收单或签封。
async function realProbeHost(t, { spill = false } = {}) {
  const ctx = await hostContext(t)
  if (!ctx) return null
  const require = createRequire(path.join(process.env.DSH_TEST_HOST, "package.json"))
  const load = async name => import(pathToFileURL(require.resolve("@deepseek-ai/" + name)).href)
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "twr-real-shell-")))
  const cwd = path.join(root, "project")
  await mkdir(cwd)
  const fibers = []
  const mount = async (plugin, config = {}) => {
    const f = ctx.plugin(plugin, config)
    fibers.push(f)
    await f.ready
    return f
  }
  let modelRequests = 0, releaseSteps
  const scriptDone = new Promise(resolve => { releaseSteps = resolve })
  t.after(async () => {
    releaseSteps()
    try {
      for (const f of fibers.reverse()) await f.dispose()
      assert.equal(modelRequests, 0, "未发起任何模型请求")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  const { SystemPrompt } = await load("dsh-system-prompt")
  const { SkillRegistry } = await load("dsh-skill")
  const { ToolsService } = await load("dsh-tools")
  const { SessionStore } = await load("dsh-session")
  const { SessionProjectionRegistry } = await load("dsh-session-projection")
  const { AgentRegistry } = await load("dsh-agent")
  const { AgentLoop } = await load("dsh-agent-loop")
  const { LlmRuntime, LlmAdapter } = await load("dsh-llm")
  const { SandboxedFileSystem } = await load("dsh-fs-sandbox")
  const { WorkingDirectoryService } = await load("dsh-working-directory")
  const { SubagentRuntime } = await load("dsh-subagent")
  const persistence = await load("dsh-session-persistence-jsonl")
  const { SandboxPolicyService } = await load("dsh-sandbox-policy")
  await mount(SystemPrompt)
  await mount(SkillRegistry)
  await mount(ToolsService)
  await mount(await load("dsh-tool-executor-native"))
  await mount(SessionStore)
  await mount(SessionProjectionRegistry)
  await mount(SandboxPolicyService, { mode: "read-only", workspaceRoot: cwd })
  await mount(persistence.default ?? persistence, { root: path.join(root, "sessions"), compression: "none" })
  await mount(AgentRegistry)
  await mount(LlmRuntime)
  class ProbeAdapter extends LlmAdapter {
    stream() { modelRequests++; throw new Error("测试禁止模型请求") }
  }
  const route = { provider: "fixture-probe", model: "fixture-model" }
  const offAdapter = ctx.llm.registerAdapter([route.provider], new ProbeAdapter())
  t.after(() => offAdapter())
  await mount(SandboxedFileSystem)
  await mount(WorkingDirectoryService, { defaultDirectory: cwd })
  await mount(AgentLoop)
  await mount(SubagentRuntime)
  await mount(await load("dsh-subagent-spawn-in-process"))
  // 用户消息照常入队并为 JSONL 持久化；在宿主准备模型请求之前暂停，以下脚本从真实 Agent 调用注册工具。
  const offPreStep = ctx.on("agent/pre-step", async ({ signal }) => {
    if (!signal.aborted) await new Promise(resolve => {
      const done = () => { signal.removeEventListener("abort", done); resolve() }
      signal.addEventListener("abort", done, { once: true })
      scriptDone.then(done)
    })
    return { kind: "reject" }
  })
  t.after(() => offPreStep())
  const runtimePlugin = await import("../dsh/index.js")
  const installed = await mount(runtimePlugin, { tiers: { junior: route, senior: route, expert: route } })
  assert.deepEqual(ctx.tools.definitions().map(d => d.name).sort(), ["tw", "tw-dispatch"])
  if (spill) {
    const { LocalSpillStore } = await load("dsh-spill-local")
    await mount(LocalSpillStore, { root: path.join(root, "spill"), cleanupPeriodDays: 0 })
    // 与批准设计 §4 的真实发行配置一致；不在 TWR 内设置长度门槛。
    await mount(await load("dsh-spill-policy"), { maxInlineTokens: 12_500 })
  }
  const handle = await ctx.agents.create({ sessionId: "probe-parent", meta: { cwd }, agentOptions: route })
  let sequence = 0
  const invoke = async (agent, name, params) => {
    const def = ctx.tools.get(name, agent)
    assert.ok(def, "实际注册工具 " + name)
    const result = await ctx.tools.execute({ calls: [{ type: "tool-call", id: "probe-call-" + (++sequence), name, arguments: JSON.stringify(params) }], signal: new AbortController().signal, agent })
    assert.equal(result.results.length, 1)
    return result.results[0].result
  }
  const call = async (agent, args, name = "tw") => {
    const params = name === "tw" ? { args } : args
    const result = await invoke(agent, name, params)
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return JSON.parse(result.content.map(b => b.text).join(""))
  }
  const good = value => { assert.equal(value.ok, true, JSON.stringify(value)); return value }
  const cold = async id => {
    const session = ctx.sessions.get(id)
    if (session) assert.equal(await ctx.sessions.flush(session), true)
    const reader = await ctx.sessionPersistence.open(id, "read")
    try { return { header: reader.header, ...await reader.read() } } finally { await reader.close() }
  }
  return { ctx, root, cwd, installed, parent: handle.agent, route, invoke, call, good, cold, modelRequests: () => modelRequests }
}

// L：真正生产工具的长正文在宿主截断之前完整可逆；再通过原生执行器、真实 token meter 和 spill backend 做单块精确边界。
test("L：真实宿主 49,984/49,985 UTF-16 单元边界，TWR 长原话不拒绝不删减", { timeout: 60_000 }, async t => {
  const h = await realProbeHost(t, { spill: true })
  if (!h) return
  const { ctx, parent, invoke, call, good, cwd } = h
  const { estimateContent } = await import(pathToFileURL(createRequire(path.join(process.env.DSH_TEST_HOST, "package.json")).resolve("@deepseek-ai/dsh-token-meter/estimate")).href)
  const recoverText = async result => {
    const displayed = result.content.map(b => b.text).join("")
    const locator = displayed.match(/Full formatted result stored at: (.+?)\. Use read with offset\/limit/)
    assert.ok(locator, "真实宿主给出外置全文位置")
    assert.ok(path.resolve(locator[1]).startsWith(path.join(h.root, "spill") + path.sep))
    return (await readFile(locator[1], "utf8"))
  }
  const boundaryName = "shell_length_boundary"
  let boundaryText = ""
  const off = ctx.tools.register({ name: boundaryName, description: "合成长度边界", parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => boundaryText, output: { schema: { type: "string" }, render: (_p, value) => [{ type: "text", text: value }] } })
  try {
    for (const [length, tokens] of [[49_984, 12_500], [49_985, 12_501]]) {
      const marker = "终点😀"
      boundaryText = "中".repeat(length - marker.length) + marker
      assert.equal(boundaryText.length, length)
      assert.equal(estimateContent([{ type: "text", text: boundaryText }]), tokens)
      const result = await invoke(parent, boundaryName, {})
      assert.equal(result.isError, false)
      if (length === 49_984) assert.deepEqual(result.content, [{ type: "text", text: boundaryText }], "等于限额仍完整内联")
      else {
        assert.notEqual(result.content.map(b => b.text).join(""), boundaryText, "多一个 UTF-16 单元触发宿主外置")
        assert.equal(await recoverText(result), boundaryText)
      }
      t.diagnostic("真实 DSH 长度：UTF-16=" + length + " UTF-8=" + Buffer.byteLength(boundaryText) + " tokens=" + tokens + (length === 49_984 ? " 完整内联" : " 外置全文核对相等"))
    }
  } finally { off() }
  const text = "长原话：" + "中😀\\\"\n".repeat(10_000) + "原话尾部不可丢失"
  const name = "length-probe"
  const args = (...rest) => ["--task", name, ...rest]
  good(await call(parent, ["open", "--name", name, "--objective", "长度边界", "--entry", "code-review", "--raw-requirement", "短原话"]))
  good(await call(parent, ["plan", ...args("--path", "result.md")]))
  // 直接调用实际已注册的业务定义，只为观察宿主 post-execute 前的同一生产渲染；随后真实执行器再读同一张卡。
  const exec = { agent: parent, signal: new AbortController().signal }
  const tw = ctx.tools.get("tw", parent), dispatch = ctx.tools.get("tw-dispatch", parent)
  const updated = await tw.execute({ args: ["intent", ...args("--raw-requirement", text)] }, exec)
  good(updated)
  const pending = good(await dispatch.execute({ task: name }, exec))
  assert.equal(pending.stop, "awaiting-user")
  const cards = pending.pendingDecisions.filter(c => c.kind === "intent")
  assert.equal(cards.length, 1)
  assert.equal(cards[0].facts.contract.rawRequirement, text)
  const modelBlock = dispatch.output.render({ task: name }, pending)
  assert.equal(modelBlock.length, 1)
  assert.ok(modelBlock[0].text.length > 49_985)
  const renderedCard = JSON.parse(modelBlock[0].text).pendingDecisions.find(c => c.kind === "intent")
  assert.equal(renderedCard.decisionId, cards[0].decisionId)
  assert.equal(renderedCard.facts.contract.rawRequirement, text, "最终生产 JSON 保留完整原话")
  const journal = path.join(cwd, ".team-work/tasks", name, "journal.jsonl")
  const before = await readFile(journal)
  const status = { args: ["status", name] }
  const raw = good(await tw.execute(status, exec)), rawBlock = tw.output.render(status, raw)[0].text
  assert.equal(raw.pendingDecisions.find(c => c.kind === "intent").facts.contract.rawRequirement, text)
  t.diagnostic("生产长卡交给宿主前：UTF-16=" + rawBlock.length + " UTF-8=" + Buffer.byteLength(rawBlock) + "，原话尾部完整")
  const spilled = await invoke(parent, "tw", status)
  assert.equal(spilled.isError, false, JSON.stringify(spilled.content).slice(0, 2000))
  assert.equal(await recoverText(spilled), rawBlock)
  assert.deepEqual(await readFile(journal), before, "宿主展示变化不改变原卡")
  await h.installed.dispose()
  assert.equal(ctx.tools.get("tw"), undefined)
  assert.equal(ctx.tools.get("tw-dispatch"), undefined)
})

// D：本地脚本扮演合成 Human 和成员，真正的配发、宿主 inbox、持久化与工具执行仍使用发行版。
async function runDelegatedProbe(t, { revoke = false } = {}) {
  const h = await realProbeHost(t)
  if (!h) return
  const { ctx, cwd, parent, call, good, cold, modelRequests } = h
  const name = "delegated-probe", file = "review.md", material = "已核验的合成审查材料"
  const args = (...rest) => ["--task", name, ...rest]
  const lead = argv => call(parent, argv)
  const advance=async()=>{const first=await call(parent,{task:name},"tw-dispatch");if(first.stop!=="needs-brief")return first;return call(parent,{task:name,ready:first.ready.ref,brief:Object.fromEntries(first.ready.slots.map(x=>[x.slot,"按现有真实准备和原材料核对本轮正式工作。"]))},"tw-dispatch")}
  const journalFile = path.join(cwd, ".team-work/tasks", name, "journal.jsonl")
  const ledger = async () => (await readFile(journalFile, "utf8")).trim().split("\n").map(JSON.parse)
  // 用原件的动作核对合成 Human 所见的原序号；工具调用仍只提交实际展示的 n。
  const choose = async (card, grant) => {
    const issued = (await ledger()).filter(e => e.type === "decision-issued" && e.detail.decisionId === card.decisionId)
    assert.equal(issued.length, 1, "每个决定必须有唯一原卡")
    assert.deepEqual(card.choices, issued[0].detail.choices.map(({ n, label, desc }) => ({ n, label, desc })), "公共卡原序号、显示原文、后果均与签发原件一致")
    const matches = issued[0].detail.choices.filter(c => c.grant === grant)
    assert.equal(matches.length, 1, "原卡实际动作唯一：" + grant)
    return matches[0].n
  }
  const cardOf = (value, kind) => {
    good(value)
    const cards = value.pendingDecisions.filter(c => c.kind === kind)
    assert.equal(cards.length, 1, JSON.stringify(value))
    assert.equal(value.card, undefined, "只使用公开原卡列表")
    return cards[0]
  }
  const decide = (who, card, n, delegated = false) => call(who, ["decide", ...args("--decision-id", card.decisionId, "--choice", String(n), ...(delegated ? ["--delegated"] : []))])
  const confirm = async card => decide(parent, card, await choose(card, "accept-intake"))
  for (const [tool, params] of [["tw", { args: ["help"], extra: true }], ["tw", { args: [123] }], ["tw-dispatch", { task: name, extra: true }]]) {
    const rejected = await h.invoke(parent, tool, params)
    if (!rejected.isError) {
      const value = JSON.parse(rejected.content.map(b => b.text).join(""))
      assert.equal(value.ok, false, "真实入口拒绝非声明输入")
      assert.equal(value.receipt.effect, "not-applied")
    }
  }
  good(await lead(["open", "--name", name, "--objective", "实际独立材料签封", "--entry", "code-review", "--expert-review", "skip", "--raw-requirement", "合成 Human 要求独立审查并另行签封"]))
  good(await lead(["plan", ...args("--path", file)]))
  good(await confirm(cardOf(await advance(), "intent")))
  const receive = async role => {
    const batch = good(await advance())
    assert.equal(batch.failures ?? 0, 0, JSON.stringify(batch))
    const rows = batch.dispatched.filter(r => r.role === role)
    assert.equal(rows.length, 1, JSON.stringify(batch))
    const item = rows[0]
    assert.equal(item.receiptVerified, true, JSON.stringify(item))
    const agent = ctx.agents.get(item.sessionId)
    assert.ok(agent, "真实宿主子 Agent 在场")
    const received = await cold(item.sessionId)
    assert.equal(received.header.parentSession, parent.id)
    assert.equal(received.header.cwd, cwd)
    const frozen = (await ledger()).find(e => e.type === "dispatched" && e.detail.key === item.key).detail
    assert.equal(createHash("sha256").update(frozen.prompt).digest("hex"), frozen.promptDigest)
    assert.equal(await coldSessionReceived(ctx.sessionPersistence, item.sessionId, undefined, [frozen.prompt], item.key).then(r => r.currentReceived), true, "本轮原冻结派单真实持久化")
    // 读取宿主写入的原业务消息，既不伪造 header，也不代成员写收单事件。
    assert.ok(received.events.some(e => e.type === "agent/inbox/spliced" && e.data.inserted?.some(m => m.content.some(b => b.type === "text" && b.text === frozen.prompt))))
    return { agent, item }
  }
  const owner = await receive("owner")
  await writeFile(path.join(cwd, file), material)
  const delivery = good(await call(owner.agent, ["deliver", ...args("--key", owner.item.key, "--outcome", "delivered", "--summary", "合成材料已交", "--path", file, "--pass-check", "new:独立核验材料")]))
  assert.equal(delivery.accepted, true)
  const observation = delivery.checks[0]
  const origin = (await ledger()).find(e => e.type === "report-committed" && e.detail.reportId === delivery.reportId)
  assert.equal(observation.checkId, "C" + origin.seq + ".1", "原生收单公开检查号对应真实声明行")
  assert.equal(observation.result, "pass")
  assert.equal(observation.failureId, undefined)
  const reviewer = await receive("challenger")
  assert.notEqual(reviewer.agent.id, owner.agent.id)
  const review = good(await call(reviewer.agent, ["review", ...args("--key", reviewer.item.key, "--recommendation", "accept", "--summary", "非作者独立核验")]))
  assert.equal(review.accepted, true)
  let card = cardOf(await advance(), "human-gate")
  // 普通工作权并不授签封。没有 signSeal、没有本人真实选择均不会发封条。
  const noGrant = await decide(reviewer.agent, card, await choose(card, "accept-stage"), true)
  assert.equal(noGrant.ok, false, JSON.stringify(noGrant))
  assert.equal((await ledger()).filter(e => e.type === "seal-issued").length, 0)
  // 知道真实独立接收者及原卡后，仅为该门明确具名委派一次。
  const acceptChoice={decisionId:card.decisionId,n:await choose(card,"accept-stage"),grant:"accept-stage"}
  const delegated=good(await lead(["decide",...args("--decision-id",card.decisionId,"--delegate-seal",reviewer.agent.id,"--user-quote","确认让当前实际独立 Challenger 本人判断并在同意时签该原卡。")]));assert.equal(delegated.effect,"seal-delegated")
  const grantJournal=await ledger(),originGrant=grantJournal.findLast(e=>e.type==="seal-delegated"),taskInstance=grantJournal[0].detail.taskInstance
  assert.equal(grantJournal[0].detail.initialScope.intakeVersion,4)
  assert.ok(originGrant);assert.deepEqual(originGrant.detail.selection,acceptChoice);assert.equal(originGrant.detail.signer.bindingRef,reviewer.agent.id);assert.equal(originGrant.detail.signer.role,"Challenger");assert.equal(originGrant.detail.signer.proof,"host-bound");assert.equal(originGrant.detail.source.kind,"callerReported")
  const materialReport=grantJournal.find(e=>e.type==="report-committed"&&e.detail.reportId===delivery.reportId&&e.detail.ver===delivery.ver);assert.ok(materialReport)
  const expectedSubject={path:file,kind:"code-review",package:null,ownerLife:materialReport.detail.packageLife,stageEntrySeq:materialReport.detail.stageEntrySeq}
  assert.equal(originGrant.detail.claims.subject.taskInstance,taskInstance);assert.deepEqual(originGrant.detail.claims.material.map(m=>({path:m.path,kind:m.kind,package:m.package??null,ownerLife:m.ownerLife,stageEntrySeq:m.stageEntrySeq})),[expectedSubject])
  const usesOf=events=>events.filter(e=>e.type==="delegation-consumed"&&e.detail.delegationRef===originGrant.detail.delegationRef)
  assert.equal(usesOf(grantJournal).length,0)
  const sent = good(await advance())
  card = cardOf(sent, "human-gate")
  assert.equal(sent.delegatedDecision?.decisionId, card.decisionId)
  assert.equal(sent.delegatedDecision?.status, "received", JSON.stringify(sent))
  const signer = card.facts.signers.find(s => s.role === "Challenger")
  assert.equal(signer.sessionId, reviewer.agent.id)
  assert.equal(card.facts.acceptance.material[0].path, file)
  assert.equal(card.facts.acceptance.material[0].baseline.reportId, delivery.reportId)
  const received = await cold(reviewer.agent.id)
  const messages = received.events.filter(e => e.type === "agent/inbox/spliced").flatMap(e => e.data.inserted ?? [])
  const original = messages.flatMap(m => m.content ?? []).filter(b => b.type === "text" && b.text.startsWith("受 Human 明确委派的独立签封选择") && b.text.includes(card.decisionId))
  assert.equal(original.length, 1, "宿主实际只向所授非作者传同一张原卡")
  const actualCard = JSON.parse(original[0].text.slice(original[0].text.indexOf("\n") + 1))
  assert.deepEqual(actualCard, card, "受托者所收与当前公开原卡的事实、原序号及后果相同")
  // 必须由真实通知给出原 n，不能在测试中自行选择第 1 项或从 accept 文案寻找。
  const notified = original[0].text.slice(0, original[0].text.indexOf("\n")).match(/--choice ([1-9][0-9]*) --delegated/)
  assert.ok(notified, "真实受托通知必须给出原卡序号")
  const acceptN = Number(notified[1])
  assert.equal(acceptN, await choose(actualCard, "accept-stage"), "真实受托通知按原 grant 解析 n")
  const actualChoice = { decisionId: actualCard.decisionId, n: acceptN, grant: "accept-stage" }
  if (revoke) {
    // 授权范围由真实 Human 变更卡撤回，原卡虽确曾送达，也不因此保有签发权。
    const events = await ledger()
    good(await lead(["decide",...args("--decision-id",card.decisionId,"--revoke-delegation","--user-quote","撤回本次已明确的原签封委派。")]));
    const withdrawn = await ledger()
    const revocations = withdrawn.slice(events.length).filter(e => e.type === "delegation-revoked" && e.detail.delegationRef === originGrant.detail.delegationRef)
    assert.equal(revocations.length, 1, "撤回的是当前确切签封钥匙")
    const denied = await decide(reviewer.agent, actualCard, acceptN, true)
    assert.equal(denied.ok, false, JSON.stringify(denied))
    const afterDenial = await ledger()
    assert.equal(afterDenial.filter(e => e.type === "seal-issued").length, 0)
    assert.equal(usesOf(withdrawn).length, 0)
    assert.equal(usesOf(afterDenial).length, 0, "已注销的确切钥匙没有使用增量")
    assert.deepEqual(afterDenial, withdrawn, "拒签不改变日志")
    assert.equal(modelRequests(), 0)
    t.diagnostic("真实非作者已收原卡、确切 Human 签封钥匙已撤回：封条和用权增量均为 0；模型请求数 0。")
    return
  }
  const beforeSign = await readFile(journalFile)
  assert.equal((await ledger()).filter(e => e.type === "seal-issued").length, 0, "真实送达仍未签发")
  assert.equal((await decide(owner.agent, card, acceptN, true)).ok, false, "作者无权签此门")
  const stranger = await ctx.agents.create({ sessionId: "probe-other-parent", meta: { cwd }, agentOptions: h.route })
  assert.equal((await decide(stranger.agent, card, acceptN, true)).ok, false, "其他真实会话无权签此门")
  const nonAccept = await choose(actualCard, "rework-stage")
  assert.notEqual(nonAccept, acceptN)
  assert.equal((await decide(reviewer.agent, card, nonAccept, true)).ok, false, "受托权只许独立接受")
  await writeFile(path.join(cwd, file), "变动后的另一版材料")
  assert.equal((await decide(reviewer.agent, card, acceptN, true)).ok, false, "原卡不能为变动字节签封")
  await writeFile(path.join(cwd, file), material)
  assert.deepEqual(await readFile(journalFile), beforeSign, "负例未提交签发或用权事实")
  const signed = good(await decide(reviewer.agent, actualCard, acceptN, true))
  assert.equal(signed.signedBy.role, "Challenger")
  assert.equal(signed.signedBy.sessionId, reviewer.agent.id)
  const journal = await ledger(), seals = journal.filter(e => e.type === "seal-issued")
  assert.equal(seals.length, 1)
  const seal = seals[0]
  assert.equal(seal.detail.signedBy.bindingRef, reviewer.agent.id)
  assert.equal(seal.detail.signedBy.proof, "host-bound")
  assert.equal(seal.detail.source.kind, "delegatedChoice")
  assert.equal(seal.detail.source.delegationRef,originGrant.detail.delegationRef,"封条绑定实际具名委派")
  assert.equal(seal.detail.source.choiceRef, actualCard.decisionId)
  assert.deepEqual(seal.detail.source.selection, actualChoice)
  assert.deepEqual(seal.detail.actualChoice, actualChoice, "封条与原卡、真实通知和实际答复绑定")
  assert.equal(seal.detail.subject.gateOrRequest, card.facts.gate)
  assert.equal(seal.detail.subject.taskInstance, taskInstance)
  assert.equal(seal.detail.subject.stageEntry, expectedSubject.stageEntrySeq)
  assert.equal(seal.detail.material.length, 1)
  const sealed = seal.detail.material[0]
  assert.deepEqual({ path: sealed.path, kind: sealed.kind, package: sealed.package ?? null, ownerLife: sealed.ownerLife, stageEntrySeq: sealed.stageEntrySeq }, expectedSubject)
  assert.equal(sealed.baseline.reportId, delivery.reportId)
  assert.equal(sealed.baseline.ver, delivery.ver)
  assert.equal(sealed.bytesDigest, createHash("sha256").update(material).digest("hex"))
  assert.ok(sealed.authorRefs.some(a => a.role === "Owner" && a.bindingRef === owner.agent.id && a.proof === "host-bound"), "原材料作者为实际 Owner 而非 signer")
  const batch = journal.filter(e => e.commit?.id === seal.commit.id)
  const signChoices = batch.filter(e => e.type === "decided" && e.detail.decisionId === actualCard.decisionId)
  assert.equal(signChoices.length, 1)
  assert.equal(signChoices[0].detail.choiceN, actualChoice.n)
  assert.equal(signChoices[0].detail.grant, actualChoice.grant)
  assert.equal(Object.hasOwn(signChoices[0].detail, "choice"), false)
  assert.equal(signChoices[0].detail.sealId, seal.detail.sealId)
  assert.deepEqual(signChoices[0].detail.signedBy, seal.detail.signedBy)
  const signUses=batch.filter(e=>e.type==="delegation-consumed");assert.equal(signUses.length,1);assert.equal(signUses[0].detail.delegationRef,originGrant.detail.delegationRef);assert.equal(signUses[0].detail.sealId,seal.detail.sealId);assert.deepEqual(usesOf(journal),signUses)
  const replay = good(await decide(reviewer.agent, actualCard, acceptN, true))
  assert.equal(replay.replay, true)
  const replayed = await ledger()
  assert.deepEqual(replayed.filter(e => e.type === "seal-issued"), seals)
  assert.deepEqual(usesOf(replayed),usesOf(journal),"重放不重复消费委派")
  assert.deepEqual(usesOf(replayed), signUses)
  assert.deepEqual(replayed, journal, "原选择重显不重复写入权威批次")
  const gate = good(await lead(["gate", name]))
  assert.equal(gate.passed, true)
  const stopped = await advance()
  assert.equal(stopped.stop,"completed","Lead 按当前合同完成合法门；封条本身没有追加任何写界")
  assert.equal((await ledger()).filter(e=>e.type==="task-completed").length,1)
  assert.equal(modelRequests(), 0)
  t.diagnostic("真实宿主实际父子会话派收、原卡送达、独立本人选择及权威批次冷读通过；模型请求数 0。")
}

test("D：真实父子会话零模型受托签封，原卡收单、签发权及同批证据冷读核验", { timeout: 60_000 }, t => runDelegatedProbe(t))
test("D：真实受托会话已收原卡，撤权后仍不得签封", { timeout: 60_000 }, t => runDelegatedProbe(t, { revoke: true }))

// D2：同一真实宿主读取固定旧账；Web 原生工具与独立终端 CLI 呈现同一历史证据，且不能续派或答复。
test("D2：真实宿主只读格式 2 原卡及旧检查，不分配伪号、不迁移", { timeout: 60_000 }, async t => {
  const h = await realProbeHost(t)
  if (!h) return
  const { format2HistoryFixture } = await import("./support/v3-fixtures.mjs")
  const { dir, journal } = await format2HistoryFixture(h.cwd)
  const name = "format2-history", journalPath = path.join(dir, "journal.jsonl"), scopePath = path.join(dir, "scope.json")
  const before = await Promise.all([readFile(journalPath), readFile(scopePath)])
  const native = h.good(await h.call(h.parent, ["status", name]))
  assert.equal(native.intakeVersion, 2)
  assert.equal(native.status, "format-read-only")
  assert.equal(native.pendingDecisions, undefined)
  const { execFile } = await import("node:child_process")
  const { promisify } = await import("node:util")
  const { fileURLToPath } = await import("node:url")
  const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../bin/tw.mjs", import.meta.url)), "status", name], { cwd: h.cwd, maxBuffer: 2 * 1024 * 1024 })
  const terminal = JSON.parse(stdout)
  for (const field of ["intakeVersion", "status", "history", "reports", "journalSeq"]) assert.deepEqual(native[field], terminal[field], "终端与原生只读相同的原事实：" + field)
  const oldCheck = native.reports.flatMap(r => r.checks ?? []).find(c => c.name === "冒烟")
  assert.ok(oldCheck)
  assert.equal(oldCheck.checkId, undefined)
  assert.ok(native.history.some(e => e.type === "decided" && e.detail.choice === "accept"))
  const oldCard = journal.findLast(e => e.type === "decided")
  const denied = await h.call(h.parent, ["decide", "--task", name, "--decision-id", oldCard.detail.decisionId, "--choice", "1"])
  assert.equal(denied.code, "TASK_HISTORY_ONLY")
  const stopped = await h.call(h.parent, { task: name }, "tw-dispatch")
  assert.equal(stopped.code, "TASK_HISTORY_ONLY")
  assert.equal(stopped.dispatched?.length ?? 0, 0)
  assert.deepEqual(await Promise.all([readFile(journalPath), readFile(scopePath)]), before)
  assert.equal(h.modelRequests(), 0)
})



// P0 观察器保留原业务端点、旧量账及真实宿主；候选只适配新公开入口与冻结租约。
import {SAMPLE as COST_SAMPLE, oldDriver as costOldDriver, single as costSingle, dual as costDual, compareSlimCost, staticBytes as probeStaticBytes, SLIM_BASELINE, probeHost as costHost, prepare as costPrepare} from './slim-baseline-probe.test.mjs'
const candidateRoot=path.resolve(new URL('..',import.meta.url).pathname)
const costDriver={
  ...costOldDriver,
  async advance(h,q,{name,facts,brief,purpose}){
    let ready=facts?.ready
    if(!ready){const block=q.messages.flatMap(m=>m.content??[]).findLast(b=>b.type==='text'&&b.text.startsWith('TWR 就绪：'));if(block){const v=JSON.parse(block.text.slice('TWR 就绪：'.length));if(v.task===name)ready=v.ready}}
    assert.ok(ready,'相同标准端点应复用真实准备回执、状态或原唤醒附带事实，而非固定增一步：'+purpose)
    const result=await h.dispatch(q,{task:name,ready:ready.ref,brief})
    return {...result,rows:result.value.dispatched??result.value.sent}
  },
  async receive(h,name,d){
    assert.equal(d.receiptVerified,true);assert.ok(d.sessionId)
    const role=d.role==='owner'?'owner'+(d.package?'@'+d.package:''):d.role,q=await h.next(d.sessionId,role)
    const frozen=(await h.log(name)).find(e=>e.type==='dispatched'&&e.detail.key===d.key).detail
    assert.equal(frozen.promptFull,undefined);assert.equal(frozen.promptFullDigest,undefined)
    assert.equal(createHash('sha256').update(frozen.prompt).digest('hex'),frozen.lease.deliveryRef.digest)
    const admitted=q.messages.filter(m=>m.role==='user').flatMap(m=>m.content??[]).filter(b=>b.type==='text'&&b.text===frozen.prompt)
    assert.equal(admitted.length,1)
    const stored=await h.cold(d.sessionId);assert.equal(stored.header.parentSession,h.parent.id);assert.equal(stored.header.cwd,h.cwd)
    assert.ok(stored.events.some(e=>e.type==='agent/inbox/spliced'&&e.data.inserted?.some(m=>m.content.some(b=>b.type==='text'&&b.text===frozen.prompt))))
    const {resolveMemberRules,composeMemberRules,LEASE_INTERFACE_HINT}=await import('../runtime-v3/rules.mjs')
    const merged=composeMemberRules(await resolveMemberRules({projectRoot:h.cwd,userRulesRoot:path.join(h.home,'.team-work/rules'),role:d.role,teamScene:'design'}))
    assert.ok(merged);assert.equal(frozen.prompt.split(merged).length-1,1);assert.ok(frozen.prompt.indexOf(LEASE_INTERFACE_HINT)<frozen.prompt.indexOf(merged))
    return {q,row:d,prompt:frozen.prompt}
  }
}
for(const [scenario,options] of [['warm-short',{long:false}],['warm-long',{long:true}],['dual-direct',{cold:false}],['dual-cold',{cold:true}]])test('P3 同成功端点零模型净账：'+scenario,{timeout:120_000},async t=>{
  if(!process.env.DSH_TEST_HOST){t.skip('未指定独立 DSH_TEST_HOST');return}
  const actual=await(scenario.startsWith('warm')?costSingle:costDual)(t,candidateRoot,{...options,driver:costDriver}),comparison=compareSlimCost(scenario,actual)
  for(const part of ['whole','suffix']){assert.equal(comparison[part].requests.delta,0);assert.ok(comparison[part].I.delta<0);assert.ok(comparison[part].toolResult.delta<0)}
  t.diagnostic(JSON.stringify({scenario,comparison,externalRequests:actual.scope.externalRequests}))
})
test('P3 真实三层成员规则完整进入唯一冻结正文，Lead 不收到业务 brief',{timeout:120_000},async t=>{
  if(!process.env.DSH_TEST_HOST){t.skip('未指定独立 DSH_TEST_HOST');return}
  const h=await costHost(t,candidateRoot,{customized:true}),{name,q,decided}=await costPrepare(h),sent=await costDriver.advance(h,q,{name,facts:decided,brief:COST_SAMPLE.briefs.single,purpose:'single'})
  assert.equal(sent.rows.length,1);const member=await costDriver.receive(h,name,sent.rows[0]);assert.ok(member.prompt.includes('公共层样例：核对原借还记录。'));assert.ok(member.prompt.includes('项目追加样例：分类标识要可查。'));assert.ok(member.prompt.includes(COST_SAMPLE.briefs.single.owner));assert.ok(!JSON.stringify(sent.value).includes(COST_SAMPLE.briefs.single.owner))
  h.end(sent.q,'等待正式交付。');h.end(member.q,'结束合成探针。');await h.close()
})
test('P3 静态帮助、Skill、原生参数预算与原规则合并字节',async()=>{
  const measured=await probeStaticBytes(candidateRoot),old=SLIM_BASELINE.static
  assert.deepEqual(measured.rules,old.rules);assert.deepEqual(measured.lead,old.lead);assert.equal(measured.oldReference,28909)
  const budgets={root:1600,open:3000,intent:3000,plan:3000,decide:2600,deliver:2600,review:2200,status:900,gate:900,'tw-dispatch':1800,roles:2600,route:1800,restore:2200,'refresh-artifacts':2600,retire:1800,'release-writer':1800,archive:1800,'agent-map':1500}
  for(const [name,bytes] of Object.entries(measured.help))assert.ok(bytes<=(budgets[name]??1800),name+': '+bytes)
  assert.ok(measured.skill<=4500);assert.ok(measured.native.system<=600);assert.ok(measured.native.tw[0]+measured.native.tw[1]<=600);assert.ok(measured.native['tw-dispatch'][0]+measured.native['tw-dispatch'][1]<=1000);assert.ok(measured.native.tw[2]<=200);assert.ok(measured.native['tw-dispatch'][2]<=600)
})


test('P3 就绪 ref 失鲜、缺/多 slot 与重复提交不另冻结成员原单',{timeout:120_000},async t=>{
  if(!process.env.DSH_TEST_HOST){t.skip('未指定独立 DSH_TEST_HOST');return}
  const h=await costHost(t,candidateRoot),prepared=await costPrepare(h),name=prepared.name
  let q=prepared.q,ready=prepared.decided.ready;assert.ok(ready)
  let before=await h.log(name)
  for(const params of [{task:name,ready:'r-obsolete',brief:{owner:'旧版本不执行'}},{task:name,ready:ready.ref,brief:{}},{task:name,ready:ready.ref,brief:{owner:'有效文本',expert:'意外额外槽'}}]){
    const stopped=await h.ctx.tools.get("tw-dispatch",h.parent).execute(params,{agent:h.parent,signal:new AbortController().signal});assert.equal(stopped.code,'READY_STALE',JSON.stringify(stopped));assert.equal(stopped.receipt.effect,"not-applied");assert.deepEqual(await h.log(name),before);assert.equal(stopped.ready.ref,ready.ref)
  }
  const sent=await h.dispatch(q,{task:name,ready:ready.ref,brief:COST_SAMPLE.briefs.single});assert.equal(sent.value.nextAction,'wait-children');assert.equal(sent.value.dispatched.length,1);assert.equal(sent.value.receipt.disposition,'WAIT_MEMBER');assert.match(sent.value.receipt.message,/立即向用户一句话简报并结束本轮，等待成员完成通知/);for(const word of ['tw status','list_agents','send_message','重复派发'])assert.ok(sent.value.receipt.message.includes(word),word)
  const member=await costDriver.receive(h,name,sent.value.dispatched[0]);q=sent.q;before=await h.log(name)
  const repeated=await h.dispatch(q,{task:name,ready:ready.ref,brief:{owner:'不得改写已冻结的本次业务 brief'}});assert.equal(repeated.value.nextAction,'wait-children');assert.deepEqual(await h.log(name),before);assert.equal(before.filter(e=>e.type==='dispatched').length,1)
  h.end(repeated.q,'等待成员正式交付。');h.end(member.q,'结束合成探针。');await h.close()
})

// 同文件字节、相同目标槽及轮次不代表同一业务反馈。真实原报告更正必须改变 readyRef。
test('P3 两包同字节独审更正使原 ready 失鲜，真实定点只重派甲，冷读确切报告',{timeout:120_000},async t=>{
  if(!process.env.DSH_TEST_HOST){t.skip('未指定独立 DSH_TEST_HOST');return}
  const h=await costHost(t,candidateRoot),prep=await costPrepare(h,{dual:true}),name=prep.name,first=await costDriver.advance(h,prep.q,{name,facts:prep.decided,brief:COST_SAMPLE.briefs.both,purpose:'both'})
  const [a,b]=await Promise.all(['a','b'].map(id=>costDriver.receive(h,name,first.rows.find(d=>d.package===id))));h.end(first.q,'等待两份原报告');await h.parent.whenIdle()
  const ar=await costDriver.ownerReport(h,name,a,'a.md'),br=await costDriver.ownerReport(h,name,b,'b.md');h.end(ar.q,'甲已真实登记');let lead=await h.next(h.parent.id);h.end(lead,'等乙');await h.parent.whenIdle();h.end(br.q,'乙已真实登记');lead=await h.next(h.parent.id)
  const review=await costDriver.advance(h,lead,{name,brief:COST_SAMPLE.briefs.review,purpose:'review'}),member=await costDriver.receive(h,name,review.rows[0]);h.end(review.q,'等待真实独立报告');await h.parent.whenIdle()
  const originalA=await readFile(path.join(h.cwd,'a.md')),originalB=await readFile(path.join(h.cwd,'b.md')),submission=statement=>JSON.stringify([{severity:'risk',disposition:'must-fix',scope:{kind:'packages',ids:['a']},statement}]),submit=(q,statement)=>h.tw(q,'review','--task',name,'--key',member.row.key,'--recommendation','rework','--summary',statement,'--findings',submission(statement))
  const v1=await submit(member.q,'查证甲旧实际记录'),native=h.ctx.tools.get('tw',h.parent),exec={agent:h.parent,signal:new AbortController().signal},status=()=>native.execute({args:['status',name]},exec)
  const prior=await status();assert.ok(prior.ready);assert.equal(prior.ready.slots[0].slot,'owner@a');assert.equal(prior.ready.slots.length,1);const v2=await submit(v1.q,'查证甲更正后的实际检查记录');assert.equal(v2.value.ver,v1.value.ver+1)
  const before=await h.log(name),fresh=await status();assert.notEqual(prior.ready.ref,fresh.ready.ref);assert.deepEqual(prior.ready.slots.map(s=>s.slot),fresh.ready.slots.map(s=>s.slot));assert.equal(prior.ready.round,fresh.ready.round)
  const rejected=await h.ctx.tools.get('tw-dispatch',h.parent).execute({task:name,ready:prior.ready.ref,brief:COST_SAMPLE.briefs.rework},exec);assert.equal(rejected.code,'READY_STALE');assert.equal(rejected.receipt.effect,'not-applied');assert.deepEqual(await h.log(name),before)
  const original=await native.execute({args:['status',name,'--report',v2.value.reportId+'@'+v2.value.ver]},exec);assert.equal(original.ok,true);assert.equal(original.history,false);assert.ok(original.payload.findings.some(f=>f.statement==='查证甲更正后的实际检查记录'))
  const historical=await native.execute({args:['status',name,'--report',v1.value.reportId+'@'+v1.value.ver]},exec);assert.equal(historical.ok,true);assert.equal(historical.history,true);assert.equal(historical.payload.summary,'查证甲旧实际记录');assert.ok(historical.payload.findings.some(f=>f.statement==='查证甲旧实际记录'));for(const [selector,code] of [[v1.value.reportId+'@1@2','USAGE'],[v1.value.reportId+'@99999','REPORT_NOT_FOUND']]){const invalid=await native.execute({args:['status',name,'--report',selector]},exec);assert.equal(invalid.code,code);assert.equal(invalid.history,undefined)}assert.deepEqual(await h.log(name),before)
  h.end(v2.q,'已登记复核的更正版');lead=await h.next(h.parent.id);const next=await costDriver.advance(h,lead,{name,facts:fresh,brief:COST_SAMPLE.briefs.rework,purpose:'rework'});assert.equal(next.rows.length,1);assert.equal(next.rows[0].package,'a');assert.equal(next.rows[0].sessionId,a.row.sessionId);const responded=await costDriver.receive(h,name,next.rows[0]);assert.ok(responded.prompt.includes('查证甲更正后的实际检查记录'));assert.ok(!responded.prompt.includes('查证甲旧实际记录'));assert.deepEqual(await readFile(path.join(h.cwd,'a.md')),originalA);assert.deepEqual(await readFile(path.join(h.cwd,'b.md')),originalB);h.end(next.q,'等甲按真实证据返工');h.end(responded.q,'结束合成测试');assert.equal(h.measure().externalRequests,0);await h.close()
})

// 同一真实宿主链路：普通通过观察、跨包实际修复后的纯复验、独审原证据与历史标志。
test('P3 原通过检查和纯复验的 C/F 及直接依据随真实 ready 和冻结独审到达',{timeout:120_000},async t=>{
  if(!process.env.DSH_TEST_HOST){t.skip('未指定独立 DSH_TEST_HOST');return}
  const h=await costHost(t,candidateRoot),prep=await costPrepare(h,{dual:true}),name=prep.name,first=await costDriver.advance(h,prep.q,{name,facts:prep.decided,brief:COST_SAMPLE.briefs.both,purpose:'both'})
  const native=h.ctx.tools.get('tw',h.parent),exec={agent:h.parent,signal:new AbortController().signal},read=(...args)=>native.execute({args:['status',name,...args]},exec)
  const receipt=async(id)=>{const got=await read('--report',id);assert.equal(got.ok,true,JSON.stringify(got));return got}
  const advance=async(lead,purpose)=>{const fact=await read();assert.ok(fact.ready,JSON.stringify(fact));const brief=Object.fromEntries(fact.ready.slots.map(x=>[x.slot,'按本轮真实选择完成工作，不复述检查内容']));return {fact,sent:await costDriver.advance(h,lead,{name,facts:fact,brief,purpose})}}
  const finishLead=async(q)=>{h.end(q,'等待实际成员正式报告。');await h.parent.whenIdle()}
  const finishMember=async(q)=>{h.end(q,'实际报告已登记');return h.next(h.parent.id)}
  const frozenLine=(prompt,r)=>{const witness=prompt.split('\n').find(line=>line.startsWith('实际检查：')&&line.includes(r.report)&&line.includes(r.checkId));assert.ok(witness,prompt);for(const fact of [r.description,'结果 '+r.result,...(r.closesFailure?[r.closesFailure.failureId]:[]),...(r.requires??[]).map(x=>x.report).filter(Boolean)])assert.ok(witness.includes(fact),witness);return witness}
  const [a,b]=await Promise.all(['a','b'].map(id=>costDriver.receive(h,name,first.rows.find(d=>d.package===id))));await finishLead(first.q)
  await writeFile(path.join(h.cwd,'a.md'),'甲原材料');await writeFile(path.join(h.cwd,'b.md'),'乙原材料')
  const ar=await h.tw(a.q,'deliver','--task',name,'--key',a.row.key,'--outcome','delivered','--summary','甲实际原报告','--path','a.md','--fail-check','new:借还总条目校验'),br=await h.tw(b.q,'deliver','--task',name,'--key',b.row.key,'--outcome','delivered','--summary','乙实际原报告','--path','b.md','--pass-check','new:乙登记字段实际复核');assert.equal(ar.value.accepted,true);assert.equal(br.value.accepted,true)
  let lead=await finishMember(ar.q);await finishLead(lead);lead=await finishMember(br.q)
  const firstReview=await advance(lead,'review'),one=firstReview.fact.ready.slots[0].checks,fail=one.failures[0],pass=one.observations[0];assert.equal(fail.description,'借还总条目校验');assert.equal(fail.result,'fail');assert.match(fail.failureId,/^F/);assert.equal(fail.report,ar.value.reportId+'@'+ar.value.ver);assert.equal(pass.description,'乙登记字段实际复核');assert.equal(pass.result,'pass');assert.match(pass.checkId,/^C/);assert.equal(pass.report,br.value.reportId+'@'+br.value.ver);assert.doesNotMatch(JSON.stringify(one),/[a-f0-9]{64}/)
  const challenge=await costDriver.receive(h,name,firstReview.sent.rows[0]);frozenLine(challenge.prompt,pass);assert.match(challenge.prompt,new RegExp(fail.failureId.replace('.','\\.')));await finishLead(firstReview.sent.q)
  const critique=await h.tw(challenge.q,'review','--task',name,'--key',challenge.row.key,'--recommendation','rework','--summary','乙修复甲观察的真实缺陷','--findings',JSON.stringify([{severity:'blocker',statement:'乙修实际登记条目问题',disposition:'must-fix',scope:{kind:'packages',ids:['b']},failure:fail.item}]));assert.equal(critique.value.accepted,true);lead=await finishMember(critique.q)
  const fix=await advance(lead,'repair');assert.deepEqual(fix.sent.rows.map(r=>r.package),['b']);const repair=await costDriver.receive(h,name,fix.sent.rows[0]);assert.match(repair.prompt,/乙修实际登记条目问题/);assert.ok(repair.prompt.includes(fail.failureId));await finishLead(fix.sent.q)
  await writeFile(path.join(h.cwd,'b.md'),'乙实际修复后的材料');const fixed=await h.tw(repair.q,'deliver','--task',name,'--key',repair.row.key,'--outcome','delivered','--summary','乙已实际修复','--path','b.md');assert.equal(fixed.value.accepted,true);lead=await finishMember(fixed.q)
  const recheck=await advance(lead,'recheck');assert.deepEqual(recheck.sent.rows.map(r=>r.package),['a']);assert.equal(recheck.fact.ready.slots[0].effect,'recordRecheck');const retaken=await costDriver.receive(h,name,recheck.sent.rows[0]);assert.match(retaken.prompt,/只复验/);assert.ok(retaken.prompt.includes(fail.checkId));assert.ok(retaken.prompt.includes(fail.failureId));assert.ok(retaken.prompt.includes(fixed.value.reportId+'@'+fixed.value.ver));await finishLead(recheck.sent.q)
  const checked=await h.tw(retaken.q,'deliver','--task',name,'--key',retaken.row.key,'--outcome','delivered','--summary','在原材料和修复版上实际复验通过','--pass-check',fail.checkId);assert.equal(checked.value.accepted,true,JSON.stringify(checked.value));assert.equal(checked.value.effect,'recordRecheck');lead=await finishMember(checked.q)
  const second=await advance(lead,'review'),observations=second.fact.ready.slots[0].checks.observations;assert.equal(observations.length,1);const obs=observations[0];assert.equal(obs.report,checked.value.reportId+'@'+checked.value.ver);assert.equal(obs.checkId,fail.checkId);assert.equal(obs.description,fail.description);assert.equal(obs.result,'pass');assert.equal(obs.closesFailure.failureId,fail.failureId);assert.ok(obs.requires.some(r=>r.report===fixed.value.reportId+'@'+fixed.value.ver));assert.ok(obs.requires.some(r=>r.report===ar.value.reportId+'@'+ar.value.ver));assert.equal((await receipt(br.value.reportId+'@'+br.value.ver)).history,true);assert.equal((await receipt(critique.value.reportId+'@'+critique.value.ver)).history,true);assert.equal((await receipt(checked.value.reportId+'@'+checked.value.ver)).history,false)
  const member=await costDriver.receive(h,name,second.sent.rows[0]);frozenLine(member.prompt,obs);assert.ok(!member.prompt.includes(pass.description),'旧乙材料检查不能误用');await finishLead(second.sent.q)
  const accepted=await h.tw(member.q,'review','--task',name,'--key',member.row.key,'--recommendation','accept','--summary','真实检查和材料复核通过');assert.equal(accepted.value.accepted,true);lead=await finishMember(accepted.q);const acceptedRef=accepted.value.reportId+'@'+accepted.value.ver,journal=await h.log(name);assert.equal((await receipt(acceptedRef)).history,false);await writeFile(path.join(h.cwd,'b.md'),'尚未确认的磁盘偏离');assert.equal((await receipt(acceptedRef)).history,true);assert.equal((await receipt(fixed.value.reportId+'@'+fixed.value.ver)).history,true);assert.equal((await receipt(checked.value.reportId+'@'+checked.value.ver)).history,true);await writeFile(path.join(h.cwd,'b.md'),'乙实际修复后的材料');assert.equal((await receipt(acceptedRef)).history,false);assert.deepEqual(await h.log(name),journal);h.end(lead,'独审已登记，保留合法人工门。');await h.parent.whenIdle();assert.equal(h.measure().externalRequests,0);await h.close()
})

