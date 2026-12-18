// L2 真实隔离 DSH 宿主端到端验证：仅替换模型适配器拦截外发，Session/Agent/Subagent/Tools/FS 全走发行包。
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

async function requireIsolatedHost() {
  const hostDir = process.env.DSH_TEST_HOST
  assert.ok(typeof hostDir === "string" && hostDir.trim(), "L2 真实宿主 E2E 必须显式设置 DSH_TEST_HOST（零跳过）")
  const resolvedHost = path.resolve(hostDir.trim())
  const hostPkg = JSON.parse(await readFile(path.join(resolvedHost, "package.json"), "utf8"))
  assert.equal(hostPkg.name, "@deepseek-ai/dsh", `DSH_TEST_HOST 必须指向 @deepseek-ai/dsh，实际为 ${hostPkg.name}`)

  const require = createRequire(path.join(resolvedHost, "package.json"))
  const rootPkg = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"))
  const { evaluatePluginCompatibility } = await import(
    pathToFileURL(require.resolve("@deepseek-ai/dsh-app-boot")).href
  )
  const compatError = evaluatePluginCompatibility(rootPkg, {}, hostPkg.version)
  assert.equal(
    compatError,
    undefined,
    `当前根 package.json 未通过真实宿主 ${hostPkg.version} 兼容校验：${String(compatError)}`,
  )

  const { Context } = await import(pathToFileURL(require.resolve("@deepseek-ai/cordis")).href)
  const load = async (subpkg) => import(pathToFileURL(require.resolve(`@deepseek-ai/${subpkg}`)).href)
  return { ctx: new Context({ _isRoot: true }), load, hostVersion: hostPkg.version }
}

function parseToolResult(result) {
  if (result?.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent
  }
  const text = Array.isArray(result?.content)
    ? result.content.filter((b) => b?.type === "text" || typeof b?.text === "string").map((b) => b.text).join("")
    : typeof result === "string"
      ? result
      : ""
  assert.ok(text, `工具响应缺少可解析文本内容：${JSON.stringify(result)}`)
  const trimmed = text.trim()
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return JSON.parse(trimmed)
  }
  return { ok: true, markdown: text }
}

test("L2 DSH 真实隔离宿主：兼容校验、4 工具注册、子代理拉起、防越权拒绝与零手传 attemptId 自动交卷", async (t) => {
  const { ctx, load } = await requireIsolatedHost()
  const tmpRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "twr-v4-dsh-e2e-")))
  const cwd = path.join(tmpRoot, "project")
  await mkdir(path.join(cwd, "src"), { recursive: true })

  const fibers = []
  const mount = async (plugin, config = {}) => {
    const mod = plugin?.default ?? plugin
    const fiber = ctx.plugin(mod, config)
    fibers.push(fiber)
    await fiber.ready
    return fiber
  }

  let modelRequests = 0
  let releasePreStep
  const preStepGate = new Promise((resolve) => {
    releasePreStep = resolve
  })

  t.after(async () => {
    releasePreStep?.()
    try {
      for (const f of fibers.reverse()) {
        await f.dispose()
      }
      assert.equal(modelRequests, 0, "E2E 验证全程不得发起任何真实模型网络请求")
    } finally {
      await rm(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  })

  const { SystemPrompt } = await load("dsh-system-prompt")
  const { SkillRegistry } = await load("dsh-skill")
  const { ToolsService } = await load("dsh-tools")
  const { SessionStore } = await load("dsh-session-store")
  const { SessionProjectionRegistry } = await load("dsh-session-projection")
  const { AgentRegistry } = await load("dsh-agent")
  const { AgentLoop } = await load("dsh-agent-loop")
  const { LlmRuntime, LlmAdapter } = await load("dsh-llm")
  const { SandboxedFileSystem } = await load("dsh-fs-sandbox")
  const { WorkingDirectoryService } = await load("dsh-working-directory")
  const { SubagentRuntime } = await load("dsh-subagent")
  const { PersistedSessionDataService } = await load("dsh-session-data-persisted")
  const persistence = await load("dsh-session-persistence-jsonl")
  const { SandboxPolicyService } = await load("dsh-sandbox-policy")

  await mount(SystemPrompt)
  await mount(SkillRegistry)
  await mount(ToolsService)
  await mount(await load("dsh-tool-registry-native"))
  await mount(SessionStore)
  await mount(PersistedSessionDataService)
  await mount(SessionProjectionRegistry)
  await mount(SandboxPolicyService, { mode: "read-only", workspaceRoot: cwd })
  await mount(persistence, { root: path.join(tmpRoot, "sessions"), compression: "none" })
  await mount(AgentRegistry)
  await mount(LlmRuntime)

  class ProbeAdapter extends LlmAdapter {
    stream() {
      modelRequests += 1
      throw new Error("隔离 E2E 禁止触发真实模型推理")
    }
  }
  const route = { provider: "fixture-probe", model: "fixture-model" }
  const offAdapter = ctx.llm.registerAdapter([route.provider], new ProbeAdapter())
  t.after(() => offAdapter())

  await mount(SandboxedFileSystem)
  await mount(WorkingDirectoryService, { defaultDirectory: cwd })
  await mount(AgentLoop)
  await mount(SubagentRuntime)
  await mount(await load("dsh-subagent-spawn-in-process"))

  // 阻止子 Agent 自动触发 LlmAdapter：先暂停，待测试通过真实 tools.execute 扮演成员工具调用后再放行退出
  const offPreStep = ctx.on("agent/pre-step", async ({ signal }) => {
    if (!signal?.aborted) {
      await new Promise((resolve) => {
        const done = () => {
          signal?.removeEventListener?.("abort", done)
          resolve()
        }
        signal?.addEventListener?.("abort", done, { once: true })
        preStepGate.then(done)
      })
    }
    return { kind: "reject" }
  })
  t.after(() => offPreStep())

  const pluginMod = await import("../../hosts/dsh/index.mjs")
  const pluginFiber = await mount(pluginMod, {
    stations: {
      scout: route,
      architect: route,
      builder: route,
      reviewer: route,
      expert: route,
      default: route,
    },
  })

  // 1. 验证精确注册 4 个 v4 工具、内置 Skill 与 SystemPrompt 段落
  const registeredNames = ctx.tools.getAll().map((d) => d.name).sort()
  assert.deepEqual(registeredNames, ["tw-board", "tw-dispatch", "tw-submit", "tw-unit"])

  const loadedSkill = await ctx.skills.get("team-work")
  assert.equal(loadedSkill?.name, "team-work")
  assert.match(String(loadedSkill?.content ?? ""), /tw-unit/)
  assert.match(String(loadedSkill?.content ?? ""), /tw-dispatch/)

  const promptToText = (val) => (typeof val === "string" ? val : JSON.stringify(val ?? ""))
  const assembledBefore = promptToText(await ctx.systemPrompt.assemble())
  assert.match(assembledBefore, /已加载 Team-Work Runtime v4 原生工作流工具/)
  assert.match(assembledBefore, /tw-unit/)

  // 2. 创建真实宿主 Lead 会话执行 tw-unit -> tw-board -> tw-dispatch
  const leadHandle = await ctx.agents.create({
    sessionId: "lead-e2e-parent",
    meta: { cwd },
    agentOptions: route,
  })
  const leadAgent = leadHandle.agent
  let callSeq = 0
  const execTool = async (agent, name, params) => {
    const callId = `e2e-call-${++callSeq}`
    const execOut = await ctx.tools.execute({
      calls: [{ type: "tool-call", id: callId, name, arguments: JSON.stringify(params) }],
      signal: new AbortController().signal,
      agent,
    })
    assert.equal(execOut.results.length, 1)
    return parseToolResult(execOut.results[0].result)
  }

  const addUnitRes = await execTool(leadAgent, "tw-unit", {
    taskId: "e2e-dsh-real",
    action: "add",
    unit: {
      id: "u-impl",
      title: "隔离宿主端到端包",
      kind: "code",
      station: "builder",
      writeScope: ["src/"],
    },
  })
  assert.equal(addUnitRes.ok, true, JSON.stringify(addUnitRes))
  assert.match(addUnitRes.markdown ?? "", /u-impl/)

  const boardRes = await execTool(leadAgent, "tw-board", { taskId: "e2e-dsh-real" })
  assert.equal(boardRes.ok, true, JSON.stringify(boardRes))
  assert.match(boardRes.markdown ?? "", /u-impl/)

  const dispRes = await execTool(leadAgent, "tw-dispatch", {
    taskId: "e2e-dsh-real",
    action: "run",
    unitId: "u-impl",
  })
  assert.equal(dispRes.ok, true, JSON.stringify(dispRes))
  assert.equal(dispRes.outcome, "accepted")
  const childHostId = dispRes.session?.hostSessionId ?? dispRes.sessionKey.split(":")[1]
  const childAgent = ctx.agents.get(childHostId)
  assert.ok(childAgent, "真实 DSH SubagentRuntime 必须拉起并在场子 Agent")
  assert.equal(childAgent.session?.header?.parentSession, leadAgent.id)

  // 3. 验证成员越权调用 Lead 工具（tw-dispatch / tw-unit）被拦截
  const memberTryDispatch = await execTool(childAgent, "tw-dispatch", {
    taskId: "e2e-dsh-real",
    action: "run",
    unitId: "u-impl",
  })
  assert.equal(memberTryDispatch.ok, false)
  assert.equal(memberTryDispatch.code, "FORBIDDEN_FOR_MEMBER")

  const memberTryUnit = await execTool(childAgent, "tw-unit", {
    taskId: "e2e-dsh-real",
    action: "add",
    unit: { id: "u-hack", title: "x", writeScope: [] },
  })
  assert.equal(memberTryUnit.ok, false)
  assert.equal(memberTryUnit.code, "FORBIDDEN_FOR_MEMBER")

  // 4. 成员写入文件并通过真实 ctx.tools.execute 零手传 attemptId 自动交卷
  const featurePath = path.join(cwd, "src/e2e-feature.mjs")
  await writeFile(featurePath, "export const e2eOk = true\n", "utf8")
  const submitRes = await execTool(childAgent, "tw-submit", {
    taskId: "e2e-dsh-real",
    unitId: "u-impl",
    status: "completed",
    summary: "隔离宿主成员自动绑定交卷",
    changedFiles: ["src/e2e-feature.mjs"],
    reportMarkdown: "## 端到端交付\n已完成实现与校验。",
  })
  assert.equal(submitRes.ok, true, JSON.stringify(submitRes))
  assert.equal(submitRes.status, "reviewing")
  assert.equal(submitRes.role, "owner")
  assert.ok(submitRes.deliveryId)

  // 5. 交卷后、宿主未停写前写租约仍属当前 attemptId；释放子 Agent pre-step 后必须进入 settled 并释放写租约
  const taskFile = path.join(cwd, ".team-work/tasks/e2e-dsh-real/task.json")
  const beforeReleaseTask = JSON.parse(await readFile(taskFile, "utf8"))
  assert.equal(
    beforeReleaseTask.writeLeases?.["u-impl"]?.attemptId,
    dispRes.attemptId,
    "成员交卷后宿主停写结算前，写租约仍须由当前 attempt 持有",
  )

  releasePreStep()
  const hostBindingsFile = path.join(cwd, ".team-work/tasks/e2e-dsh-real/host-attempt-bindings.json")
  let finalTask = null
  for (let i = 0; i < 80; i += 1) {
    finalTask = JSON.parse(await readFile(taskFile, "utf8"))
    let bindingCleared = true
    try {
      const bindingsJson = JSON.parse(await readFile(hostBindingsFile, "utf8"))
      bindingCleared = !bindingsJson?.bindings?.[dispRes.sessionKey]
    } catch {}
    if (
      !finalTask.writeLeases?.["u-impl"] &&
      finalTask.attempts?.[dispRes.attemptId]?.transportState === "settled" &&
      bindingCleared
    ) {
      break
    }
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.equal(
    finalTask.attempts?.[dispRes.attemptId]?.transportState,
    "settled",
    "释放后子 Agent 必须在超时内进入 settled 停写状态",
  )
  assert.equal(finalTask.units["u-impl"].latestDeliveryId, submitRes.deliveryId)
  assert.equal(finalTask.units["u-impl"].status, "reviewing")
  assert.equal(finalTask.deliveries[submitRes.deliveryId].attemptId, dispRes.attemptId)
  assert.equal(finalTask.attempts[dispRes.attemptId].submittedDigest?.length > 0, true)
  assert.equal(finalTask.writeLeases["u-impl"], undefined, "成员交卷停写结算后写租约必须释放")

  // 6. 卸载插件后工具、Skill 与 SystemPrompt 均清理干净
  await pluginFiber.dispose()
  fibers.pop()
  assert.deepEqual(ctx.tools.getAll().map((d) => d.name), [])
  assert.equal(await ctx.skills.get("team-work"), undefined)
  const assembledAfter = promptToText(await ctx.systemPrompt.assemble())
  assert.doesNotMatch(assembledAfter, /已加载 Team-Work Runtime v4 原生工作流工具/)
})
