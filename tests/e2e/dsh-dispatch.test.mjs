// 原套件按行为拆分；公共夹具不注册测试。
import { EXEC, assert, bIncremental, bParent, bPrompt, before, bindingInbox, bindingWave, cardView, decisionView, deterministicSessionId, fixtureDriveDispatch, hostPlugin, inspectDispatchInflight, makeBindingFixture, makeCtx, makeRunTw, makeTool, mkdir, mkdtemp, os, ownerWave, path, planCard, prepareSessionResetE2E, productionDispatchDefinition, productionTwToolDefinition, readFile, rm, runTw, sha, spawn, test, twDispatchDefinition, twToolDefinition, writeFile } from "../support/dsh-dispatch.mjs"


test("真实 tw 子进程收到宿主调用快照，不读取旧配置", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tw-config-test-"))
  const tiers = { junior: { provider: "provider-example", model: "model-junior" }, senior: { provider: "provider-example", model: "model-senior" }, expert: { provider: "provider-example", model: "model-expert" } }
  const tool = twToolDefinition({ configSnapshot: () => ({ tiers, entryId: "team-work-dsh", profile: "profile-example" }) })
  const result = await tool.execute({ args: ["models"] }, { agent: { session: { header: { cwd: root } } } })
  assert.equal(result.ok, true)
  assert.equal(result.source, "dsh-plugin-config")
  assert.equal(result.profile, "profile-example")
  assert.equal(result.entryId, "team-work-dsh")
  assert.equal(result.tiers.find((tier) => tier.tier === "junior").model, "model-junior")
})

test("真实 CLI 接缝：成员单块冻结正文与 Lead 派发短规则均按新项目树追加一次", async (t) => {
  const project = await mkdtemp(path.join(os.tmpdir(), "twr-clarity-dispatch-"))
  t.after(() => rm(project, { recursive: true, force: true }))
  // CLI 子进程使用包内默认规则和隔离项目追加，不读取执行者的用户公共覆盖。
  const projectDispatchRule = "项目派发追加短规则"
  for (const [relative, text] of [
    [".team-work/rules/lead/dispatch/index.md", projectDispatchRule],
    [".team-work/rules/common/index.md", "## 规范\n\n- 项目成员追加规则"],
    ["team-work/rules/lead/dispatch/index.md", "旧项目派发哨兵"],
    ["team-work/rules/common/index.md", "## 规范\n\n- 旧项目成员哨兵"],
  ]) {
    const file = path.join(project, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text, "utf8")
  }
  const homeKey = process.platform === "win32" ? "USERPROFILE" : "HOME"
  const oldHome = process.env[homeKey]
  // 用户公共树与项目树必须独立，否则路径迁移后项目规则会按公共层整份采用。
  const home = path.join(project, "isolated-home")
  await mkdir(home)
  process.env[homeKey] = home
  t.after(() => {
    if (oldHome === undefined) delete process.env[homeKey]
    else process.env[homeKey] = oldHome
  })
  const snapshot = { entryId: "team-work-dsh", profile: "profile-example", tiers: {
    junior: { provider: "provider-example", model: "model-basic" },
    senior: { provider: "provider-example", model: "model-standard" },
    expert: { provider: "provider-example", model: "model-advanced" },
  } }
  const exec = { agent: { id: EXEC.agent.id, session: { header: { cwd: project } } } }
  const configSnapshot = () => snapshot
  const opened = await twToolDefinition({ configSnapshot }).execute({ args: ["open", "--name", "clarity-seam", "--objective", "审查虚构模块的接口边界", "--entry", "code-review", "--raw-requirement", "完整合成需求"] }, exec)
  assert.equal(opened.ok, true, JSON.stringify(opened))
  const h = makeCtx()
  h.ctx.skills = { register() { return () => {} }, get() { assert.fail("禁止主动调用技能") } }
  // 不替换 runTw/createDirectedSubagent；先展示首卡，再用卡 ID 模拟用户确认。
  const tool = twDispatchDefinition(h.ctx, { configSnapshot })
  assert.equal((await twToolDefinition({configSnapshot}).execute({args:["plan","--task","clarity-seam","--path","AUDIT.md"]},exec)).ok,true)
  const first = await tool.execute({ task: "clarity-seam" }, exec)
  assert.equal(first.stop, "awaiting-user")
  const confirmed = await twToolDefinition({ configSnapshot }).execute({ args: ["decide", "--task", "clarity-seam", "--choice", "1", "--decision-id", decisionView(first)?.decisionId] }, exec)
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed))
  const result = await tool.execute({ task: "clarity-seam" }, exec)
  assert.equal(result.dispatched[0].ok, true, JSON.stringify(result))
  const required = async (resource) => {
    const text = await readFile(new URL(resource, new URL("../",import.meta.url).href), "utf8")
    return text.split("<!-- clarity:required:begin -->")[1].split("<!-- clarity:required:end -->")[0]
  }
  const publicRules = await required("../skills/clarity-guidance/output-standard.md")
  const reviewRules = await required("../skills/clarity-review/references/review-rules.md")
  const message = h.started[0].request.prompt
  assert.equal(message.length, 1, "成员消息是单块业务正文，不再追加规则块")
  assert.equal(message[0].type, "text")
  assert.match(message[0].text, /^# 派单（key: /)
  assert.match(message[0].text, /任务：clarity-seam；阶段：code-review/)
  assert.equal(message[0].text.includes(publicRules), false, "成员正文不注入明晰公共段")
  assert.equal(message[0].text.includes(reviewRules), false, "成员正文不注入明晰审阅段")
  assert.equal(message[0].text.split("项目成员追加规则").length - 1, 1)
  assert.doesNotMatch(message[0].text, /旧项目成员哨兵/)
  const dispatchRules = (await readFile(new URL("../../team-work/rules/lead/dispatch/index.md", import.meta.url), "utf8")).trim()
  const rendered = tool.output.render({}, result)[0].text
  const card = JSON.parse(rendered)
  const jsonText = (text) => JSON.stringify(text).slice(1, -1)
  assert.ok(card.leadRule.endsWith(dispatchRules + "\n\n" + projectDispatchRule), "Lead 只透传包内短规则与新项目追加")
  assert.equal(rendered.split(jsonText(dispatchRules)).length - 1, 1, "包内短规则在最终渲染中只出现一次")
  assert.equal(rendered.split(jsonText(projectDispatchRule)).length - 1, 1, "项目短规则在最终渲染中只出现一次")
  assert.doesNotMatch(rendered, /旧项目派发哨兵/)
  assert.equal(rendered.includes(jsonText(publicRules)), false, "派发结果不带明晰公共段")
  assert.equal(rendered.includes(jsonText(reviewRules)), false, "派发结果不带明晰审阅段")
  assert.equal("waves" in card, false)
  assert.equal(rendered.includes(jsonText(message[0].text)), false, "成员冻结正文不在 Lead 渲染中复述")
  t.diagnostic("真实 CLI 子进程到成员创建参数：单块业务正文 " + message[0].text.length + " 字符；Lead 只渲染派发短规则，未调用技能或真实模型。")
})

test("原生 tw 与 tw-dispatch：完整首卡停止且不创建成员，按展示卡 ID 确认后才派发", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tw-native-intake-"))
  const h = makeCtx()
  const config = { entryId: "team-work-dsh", profile: "fixture", tiers: {
    junior: { provider: "vendor-example", model: "model-j" },
    senior: { provider: "vendor-example", model: "model-s" },
    expert: { provider: "vendor-example", model: "model-e" },
  } }
  const context = { agent: { id: "parent-example", session: { header: { cwd: root } } } }
  const tool = twToolDefinition({ configSnapshot: () => config })
  const dispatch = twDispatchDefinition(h.ctx, { configSnapshot: () => config })
  const opened = await tool.execute({ args: ["open", "--name", "native-intake", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "用户完整原文"] }, context)
  assert.equal(opened.status, "preparing")
  assert.equal((await tool.execute({args:["plan","--task","native-intake","--path","R.md"]},context)).ok,true)
  const first = await dispatch.execute({ task: "native-intake" }, context)
  assert.equal(first.stop, "awaiting-user")
  assert.equal(first.waves,undefined)
  assert.equal(cardView(first).kind, "intent")
  assert.equal(cardView(first).factsVersion, 3)
  assert.equal(cardView(first).facts.contract.rawRequirement, "用户完整原文")
  assert.deepEqual(cardView(first).facts.contract.singleOwner.writable, [{path:"R.md",kind:"code-review",output:"代码审查报告"}])
  assert.equal(cardView(first).question, undefined)
  const read = await tool.execute({ args: ["run", "--task", "native-intake"] }, context)
  for (const field of ["decisionId", "kind", "factsVersion", "facts", "choices"]) assert.deepEqual(decisionView(read)[field],decisionView(first)[field],field + " 跨工具签发事实一致")
  assert.equal(h.started.length, 0)
  const response = await tool.execute({ args: ["decide", "--task", "native-intake", "--choice", "1", "--decision-id", decisionView(first)?.decisionId] }, context)
  assert.equal(response.ok, true)
  const next = await dispatch.execute({ task: "native-intake" }, context)
  assert.equal(next.dispatched?.length, 1, JSON.stringify(next))
  assert.equal(h.started.length, 1)
})

test("插件装配：只在成员实际收单后提示，冷恢复重建当前身份，CLI 已登记不因回执丢失而拦截", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tw-member-report-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const h = makeCtx()
  const tiers = Object.fromEntries(["junior", "senior", "expert"].map((tier) => [tier, { provider: "example", model: tier }]))
  const definitions = new Map()
  const handlers = new Map()
  h.ctx.tools = { register(def) { definitions.set(def.name, def); return () => definitions.delete(def.name) } }
  h.ctx.on = (event, fn) => { handlers.set(event, fn); return () => handlers.delete(event) }
  h.ctx.subagents.resolveName = (_agent, address) => address === "父会话路由" ? "lead-example" : address
  const mount = () => hostPlugin.apply(h.ctx, { tiers }, { registerEmbeddedSkill: async () => {} })
  const firstMount = await mount()
  t.after(firstMount)
  const lead = { id: "lead-example", session: { header: { id:"lead-example",cwd: root } } }
  const call = (args) => definitions.get("tw").execute({ args }, { agent: lead })
  const dispatch=async params=>{const tool=definitions.get("tw-dispatch"),exec={agent:lead},first=await tool.execute(params,exec);return first.stop==="needs-brief"?tool.execute({...params,ready:first.ready.ref,brief:Object.fromEntries(first.ready.slots.map(x=>[x.slot,"完成实际已批准的业务工作。 "]))},exec):first}
  const task = "member-report"
  await call(["open", "--name", task, "--objective", "验证真实报告回执兜底", "--entry", "implementation", "--raw-requirement", "示例需求"])
  assert.equal((await call(["plan","--task",task,"--path","sample.mjs"])).ok,true)
  const params = { task }
  const intent = await dispatch(params)
  assert.equal(intent.stop, "awaiting-user")
  assert.equal((await call(["decide", "--task", task, "--choice", "1", "--decision-id", cardView(intent).decisionId])).ok, true)
  const plan = await dispatch(params)
  const item = plan.dispatched[0]
  assert.equal(item.ok, true)
  const session = h.ctx.sessions.get(item.sessionId)
  session.header.cwd = root
  const member = { id: item.sessionId, session, phase: { kind: "running", turn: 1, step: 1 } }
  const contexts = []
  let sent = 0
  const fire = (agent = member, target = "父会话路由") => handlers.get("tools/execute")({
    name: "send_message", agent, arguments: { agent: target, message: "示例消息" }, deferContext: (note) => contexts.push(note),
  }, () => { sent++; return { isError: false, value: { messageId: "原生回执" } } })
  assert.equal((await fire(lead, member.id)).isError, false, "Lead 主动协调直通")
  assert.equal((await fire()).isError, false, "只登记/排队而未进入上下文时直通")
  const adopted = { type: "user/message", data: { content: h.started[0].request.prompt } }
  handlers.get("session/event")(session, adopted)
  assert.equal((await fire()).isError, true)
  assert.equal(sent, 2)
  assert.equal(contexts.length, 1)

  // 保留已接纳的派单日志，移走活会话并释放插件，冷读不能依赖原进程内的提示状态。
  session.events.push(adopted)
  await h.ctx.sessions.flush(session)
  await h.ctx.subagents.drainContinuableChildren(lead, [item.sessionId])
  firstMount()
  t.after(await mount())
  const cold = await dispatch({ task })
  assert.equal(cold.inflight[0].resume, "reminder")
  assert.match(h.followups[0].text, /登记则正常结束，不预告、不另发交卷摘要/)
  member.session = h.ctx.sessions.get(item.sessionId)
  member.phase = { kind: "running", turn: 2, step: 1 }
  assert.equal((await fire()).isError, true, "冷读恢复已接纳的 key，首次重新给软提示")
  assert.equal(contexts.length, 2)

  const args = ["deliver", "--task", task, "--key", item.key, "--outcome", "blocked", "--summary", "存在待决范围争议"]
  const standalone = twToolDefinition({ configSnapshot: () => ({ tiers, entryId: "team-work-dsh", profile: "fixture" }) })
  assert.equal((await standalone.execute({ args }, { agent: member })).accepted, true)
  assert.equal((await standalone.execute({ args }, { agent: member })).idempotent, true)
  const journal = path.join(root, ".team-work/tasks", task, "journal.jsonl")
  const before = await readFile(journal, "utf8")
  assert.equal((await fire()).value.messageId, "原生回执", "未收到原生回执也能核实 CLI 已提交的 blocked")
  assert.equal(await readFile(journal, "utf8"), before, "守卫不写任务事实")
})

test("真实 CoreRuntime CLI 与绑定接缝：首卡、用户确认、锁内重验及宿主桩收单", async () => {
  const f = await makeBindingFixture()
  const snapshot = { entryId: "team-work-dsh", profile: "profile-example", tiers: { junior: { provider: "provider-example", model: "model-basic" }, senior: { provider: "provider-example", model: "model-standard" }, expert: { provider: "provider-example", model: "model-advanced" } } }
  const configSnapshot = () => snapshot
  const tw = twToolDefinition({ configSnapshot })
  const opened = await tw.execute({ args: ["open", "--name", "seam-example", "--objective", "验证派发接缝", "--entry", "code-review", "--raw-requirement", "虚构需求"] }, f.exec)
  assert.equal(opened.ok, true, JSON.stringify(opened))
  const dispatch = twDispatchDefinition(f.ctx, { configSnapshot })
  assert.equal((await tw.execute({args:["plan","--task","seam-example","--path","AUDIT.md"]},f.exec)).ok,true)
  const first = await dispatch.execute({ task: "seam-example" }, f.exec)
  assert.equal(first.stop, "awaiting-user", JSON.stringify(first))
  const confirmed = await tw.execute({ args: ["decide", "--task", "seam-example", "--choice", "1", "--decision-id", decisionView(first)?.decisionId] }, f.exec)
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed))
  const out = await dispatch.execute({ task: "seam-example" }, f.exec)
  assert.equal(f.starts.length, 1, JSON.stringify(out))
  assert.equal(out.nextAction, "wait-children", JSON.stringify(out))
  assert.equal(out.dispatched[0].receiptVerified, true, JSON.stringify(out))
  assert.match(f.starts[0].prompt[0].text, /^# 派单（key: /)
})

test("两个进程同 key 投递锁不允许临界区交叠", { timeout: 10000 }, async () => {
  const f = await makeBindingFixture()
  const script = `
    import { appendFile } from "node:fs/promises";
    import path from "node:path";
    import { pathToFileURL } from "node:url";
    const [root, id, repo] = process.argv.slice(2);
    const { dispatchLockPath, withOwnerLock } = await import(pathToFileURL(path.join(repo, "runtime-v3/store.mjs")));
    const wait = (kind) => new Promise((resolve) => { const on = (v) => { if (v === kind) { process.off("message", on); resolve() } }; process.on("message", on) });
    process.on("disconnect", () => process.exit(1));
    process.send({ type: "ready" });
    await wait("go");
    process.send({ type: "attempt" });
    await withOwnerLock(dispatchLockPath(root, "demo", "d2-example"), async () => {
      await appendFile(path.join(root, "audit.txt"), "start " + id + "\\n");
      process.send({ type: "entered" });
      await wait("release");
      await appendFile(path.join(root, "audit.txt"), "end " + id + "\\n");
    });
    process.send({ type: "done" });
    process.disconnect();
  `
  const scriptPath = path.join(f.root, "lock-probe.mjs")
  await (await import("node:fs/promises")).writeFile(scriptPath, script)
  const children = ["a", "b"].map((id) => spawn(process.execPath, [scriptPath, f.root, id, process.cwd()], { stdio: ["ignore", "ignore", "pipe", "ipc"] }))
  const waitMessage = (child, type) => new Promise((resolve, reject) => {
    const on = (value) => { if (value?.type === type) { cleanup(); resolve() } }
    const error = (e) => { cleanup(); reject(e) }
    const cleanup = () => { child.off("message", on); child.off("error", error) }
    child.on("message", on); child.on("error", error)
  })
  try {
    await Promise.all(children.map((c) => waitMessage(c, "ready")))
    const attempts = children.map((c) => waitMessage(c, "attempt"))
    const entered = children.map((c) => waitMessage(c, "entered"))
    const done = children.map((c) => waitMessage(c, "done"))
    children.forEach((c) => c.send("go"))
    await Promise.all(attempts)
    const first = await Promise.race(entered.map((p, i) => p.then(() => i)))
    let overlapping = false
    entered[1 - first].then(() => { overlapping = true })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(overlapping, false, "第二进程不能同时进入同 key 临界区")
    children[first].send("release")
    await done[first]
    await entered[1 - first]
    children[1 - first].send("release")
    await Promise.all(done)
    const lines = (await readFile(path.join(f.root, "audit.txt"), "utf8")).trim().split("\n")
    assert.deepEqual(lines.map((line) => line.split(" ")[0]), ["start", "end", "start", "end"])
    assert.equal(lines[0].split(" ")[1], lines[1].split(" ")[1])
    assert.equal(lines[2].split(" ")[1], lines[3].split(" ")[1])
  } finally {
    for (const child of children) if (child.exitCode === null && !child.killed) child.kill()
  }
})

// Ghost Wave 防护（收编自 dsh-binding 包）：原 Owner 在锁内重验期间先行交付时，
// 只读 run 重验不得产生未投递的下一波（幽灵波），对账不得声称在途。
test("已有 Owner 先交付时，锁内重验不得创建未投递的下一波", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "twr-ghost-repro-"))
  const exec = { agent: { id: "parent-example", session: { header: { cwd: root } } } }
  const snapshot = { entryId: "team-work-dsh", profile: "profile-example", tiers: { junior: { provider: "provider-example", model: "model-basic" }, senior: { provider: "provider-example", model: "model-standard" }, expert: { provider: "provider-example", model: "model-advanced" } } }
  const tw = twToolDefinition({ configSnapshot: () => snapshot })
  const call = (args) => tw.execute({ args }, exec)
  await (await import("node:fs/promises")).writeFile(path.join(root, "artifact.md"), "独立夹具内容\n")
  const opened = await call(["open", "--name", "ghost-example", "--objective", "验证对账不会推进下一波", "--entry", "implementation", "--raw-requirement", "虚构需求"])
  assert.equal(opened.ok, true, JSON.stringify(opened))
  let armed = false, submitted = false, before, firstKey
  const {executeDispatchCommand}=await import("../../runtime-v3/cli.mjs"),{withDispatchInvocation}=await import("../../runtime-v3/domain/caller-context.mjs");const actor={sessionId:exec.agent.id,parentSession:null,cwd:root};const privateCall=args=>withDispatchInvocation(actor,snapshot,()=>executeDispatchCommand(args,{projectRoot:root}));
  const cli = async (args) => {
    const out = await (args[0]==='dispatch-plan'?privateCall(args):call(args))
    if (armed && !submitted && args[0] === "dispatch-plan" && out.stop === null && out.waves?.length) {
      submitted = true
      firstKey = out.waves[0].dispatchKey ?? out.waves[0].key
      const child=deterministicSessionId('ghost-example',firstKey);assert.equal((await privateCall(['agent-map','--task','ghost-example','--key',firstKey,'--agent',child])).ok,true);const delivered=await tw.execute({args:['deliver','--task','ghost-example','--key',firstKey,'--outcome','delivered','--summary','原 Owner 已提交交付。','--paths','artifact.md']},{agent:{id:child,session:{header:{id:child,parentSession:actor.sessionId,cwd:root}}}})
      assert.equal(delivered.accepted, true, JSON.stringify(delivered))
      before = await call(["run", "--task", "ghost-example"])
    }
    return out
  }
  let starts = 0
  const ctx = { sessions: { get: () => undefined }, sessionPersistence: { stat: async () => undefined }, subagents: { startActivation: async () => { starts++; throw Error("不可达") } } }
  const dispatch = twDispatchDefinition(ctx, { runTw: cli,inspectDispatch:(name,projectRoot)=>withDispatchInvocation(actor,snapshot,()=>inspectDispatchInflight({name,projectRoot})),configSnapshot: () => snapshot })
  assert.equal((await call(["plan","--task","ghost-example","--path","artifact.md"])).ok,true)
  const card = await dispatch.execute({ task: "ghost-example" }, exec)
  assert.equal(card.stop, "awaiting-user", JSON.stringify(card))
  const decision = await call(["decide", "--task", "ghost-example", "--choice", "1", "--decision-id", cardView(card).decisionId])
  assert.equal(decision.ok, true, JSON.stringify(decision))
  armed = true
  const out = await dispatch.execute({ task: "ghost-example" }, exec)
  const after = await call(["run", "--task", "ghost-example"])
  assert.equal(starts, 0)
  assert.equal(after.journalSeq, before.journalSeq, "锁内重验不得写入下一波事实")
  assert.equal((after.inflight ?? []).length, 0, "对账不应生成未投递的新派单")
})

test("端到端死门 1 修复（真实 CLI + tw-dispatch）：未注册 provider 预检失败不写映射自动结清，改模型直推成功", async () => {
  const f = await makeBindingFixture()
  const snapshot = {
    entryId: "team-work-dsh",
    profile: "profile-example",
    tiers: {
      junior: { provider: "provider-unregistered", model: "model-gone" },
      senior: { provider: "provider-example", model: "model-standard" },
      expert: { provider: "provider-example", model: "model-advanced" },
    },
  }
  f.ctx.llm.resolveCallConfig = async (cfg) => {
    if (cfg.provider === "provider-unregistered") throw new Error("provider not registered: " + cfg.provider)
    return { ...cfg }
  }
  const tw = twToolDefinition({ configSnapshot: () => snapshot })
  const opened = await tw.execute({ args: ["open", "--name", "dead1-e2e", "--objective", "验证未注册 provider 自动结清", "--entry", "code-review", "--raw-requirement", "虚构需求"] }, f.exec)
  assert.equal(opened.ok, true)
  const dispatch = twDispatchDefinition(f.ctx, { configSnapshot: () => snapshot })
  assert.equal((await tw.execute({args:["plan","--task","dead1-e2e","--path","AUDIT.md"]},f.exec)).ok,true)
  const first = await dispatch.execute({ task: "dead1-e2e" }, f.exec)
  assert.equal(first.stop, "awaiting-user")
  assert.equal((await tw.execute({ args: ["decide", "--task", "dead1-e2e", "--choice", "1", "--decision-id", decisionView(first)?.decisionId] }, f.exec)).ok, true)

  // 1) 未注册 provider 预检失败：0 次子会话创建、0 条映射写入、自动结清
  const failOut = await dispatch.execute({ task: "dead1-e2e" }, f.exec)
  assert.equal(f.starts.length, 0)
  assert.equal(failOut.dispatched[0].ok, false)
  assert.equal(failOut.dispatched[0].code, "TW_SUB_MODEL_INVALID")
  assert.equal(failOut.dispatched[0].aborted, true)
  const agentsAfterFail = JSON.parse(await readFile(path.join(f.root, ".team-work", "tasks", "dead1-e2e", "agents.json"), "utf8"))
  assert.deepEqual(agentsAfterFail.mappings, {}, "预检失败不写 agents.json 映射")

  // 2) 直接改 roles 后推进：无需 retire，直接开新波并创建成功
  const chg = await tw.execute({
    args: [
      "roles", "--task", "dead1-e2e", "--set", "owner=provider-example/model-standard",
      "--user-quote", "改用 standard",
    ],
  }, f.exec)
  assert.equal(chg.ok, true, JSON.stringify(chg))
  const okOut = await dispatch.execute({ task: "dead1-e2e" }, f.exec)
  assert.equal(okOut.nextAction, "wait-children", JSON.stringify(okOut))
  assert.equal(f.starts.length, 1)
  assert.equal(okOut.dispatched[0].waveId, "wv2")
})

test("端到端死门 2 修复（真实 CLI + tw-dispatch）：作废拦截、解除与撤销恢复拦截", async () => {
  const f = await makeBindingFixture()
  const snapshot = { entryId: "team-work-dsh", profile: "profile-example", tiers: { junior: { provider: "provider-example", model: "model-basic" }, senior: { provider: "provider-example", model: "model-standard" }, expert: { provider: "provider-example", model: "model-advanced" } } }
  const tw = twToolDefinition({ configSnapshot: () => snapshot })
  await tw.execute({ args: ["open", "--name", "dead2-e2e", "--objective", "验证作废写者安全解除", "--entry", "code-review", "--raw-requirement", "虚构需求"] }, f.exec)
  const dispatch = twDispatchDefinition(f.ctx, { configSnapshot: () => snapshot })
  assert.equal((await tw.execute({args:["plan","--task","dead2-e2e","--path","AUDIT.md"]},f.exec)).ok,true)
  const card = await dispatch.execute({ task: "dead2-e2e" }, f.exec)
  await tw.execute({ args: ["decide", "--task", "dead2-e2e", "--choice", "1", "--decision-id", cardView(card).decisionId] }, f.exec)
  const w1 = await dispatch.execute({ task: "dead2-e2e" }, f.exec)
  assert.equal(w1.nextAction, "wait-children")
  const oldKey = w1.dispatched[0].key
  const oldWave = w1.dispatched[0].waveId

  // 作废波次 → 再次派发在开单前被阻断（不产生新波）
  const ret = await tw.execute({ args: ["retire", "--task", "dead2-e2e", "--wave", oldWave, "--reason", "成员卡住","--user-quote","用户明确作废实际派发波，保留原件并先核实停写。"] }, f.exec)
  assert.equal(ret.ok, true)
  const blk = await dispatch.execute({ task: "dead2-e2e" }, f.exec)
  assert.equal(blk.stop, "blocked")
  assert.equal(blk.code, "WRITER_SAFETY_UNKNOWN")
  assert.equal(f.starts.length, 1)

  // 人工核实停写后可以开新波；投递前撤销解除，禁止登记与补派。
  const release = ["release-writer", "--task", "dead2-e2e", "--key", oldKey, "--quote", "已核实停写", "--reason", "放行重派"]
  const revoke = ["release-writer", "--task", "dead2-e2e", "--key", oldKey, "--revoke", "--reason", "发现旧成员活动"]
  const rel = await tw.execute({ args: release }, f.exec)
  assert.equal(rel.ok, true, JSON.stringify(rel))
  const {executeDispatchCommand}=await import("../../runtime-v3/cli.mjs"),{withDispatchInvocation}=await import("../../runtime-v3/domain/caller-context.mjs"),{fixtureDriveDispatch}=await import("../support/v3-fixtures.mjs");const next=await fixtureDriveDispatch(['dispatch-plan','--task','dead2-e2e','--json'],{invoke:argv=>withDispatchInvocation({sessionId:bParent,parentSession:null,cwd:f.root},snapshot,()=>executeDispatchCommand(argv,{projectRoot:f.root}))})
  assert.equal(next.stop, null, JSON.stringify(next))
  const newKey = next.waves[0].dispatchKey
  assert.equal((await tw.execute({ args: revoke }, f.exec)).ok, true)
  const blocked = await dispatch.execute({ task: "dead2-e2e" }, f.exec)
  assert.equal(blocked.inflight[0].code, "TW_DISPATCH_WRITER_SAFETY_UNKNOWN")
  assert.equal(f.starts.length, 1)
  const agents = JSON.parse(await readFile(path.join(f.root, ".team-work", "tasks", "dead2-e2e", "agents.json"), "utf8"))
  assert.equal(agents.mappings[newKey], undefined)

  // 重新核实后原在途 key 可继续创建；已收单 live 等待不因随后撤销而产生新投递。
  assert.equal((await tw.execute({ args: release }, f.exec)).ok, true)
  const w2 = await dispatch.execute({ task: "dead2-e2e" }, f.exec)
  assert.equal(w2.nextAction, "wait-children", JSON.stringify(w2))
  assert.equal(f.starts.length, 2)
  assert.equal(w2.inflight[0].key, newKey)
  assert.notEqual(w2.inflight[0].sessionId, w1.dispatched[0].sessionId)
  assert.equal((await tw.execute({ args: revoke }, f.exec)).ok, true)
  const waiting = await dispatch.execute({ task: "dead2-e2e" }, f.exec)
  assert.equal(waiting.inflight[0].action, "wait")
  assert.equal(f.starts.length, 2)
  assert.equal(f.sends.length, 0)
})

test("端到端 session-reset 修复（真实 CLI + tw-dispatch）：换模型选 2 重开新会话不再卡在 TW_DISPATCH_EXPECTED_AGENT_MISSING", async () => {
  const task = "reset-e2e"
  const { f, dispatch, oldSessionId } = await prepareSessionResetE2E(task)
  const o2 = await dispatch.execute({ task }, f.exec)
  assert.equal(o2.nextAction, "wait-children", JSON.stringify(o2))
  assert.equal(o2.dispatched[0].action, "fresh_rebuilt")
  const frozen=JSON.parse((await readFile(path.join(f.root,".team-work/tasks",task,"journal.jsonl"),"utf8")).trim().split("\n").find(line=>{const e=JSON.parse(line);return e.type==="dispatched"&&e.detail.key===o2.dispatched[0].key})).detail
  assert.equal(frozen.sessionReset,true);assert.equal(frozen.lease.modelRef.modelName,"model-standard")
  assert.notEqual(o2.dispatched[0].sessionId, oldSessionId)
  assert.equal(o2.dispatched[0].sessionId, deterministicSessionId(task, o2.dispatched[0].key))
  assert.match(f.starts.at(-1).request.prompt[0].text,/^# 续派/)
})

test("端到端终端 session-reset 登记非确定性新会话后，DSH 按原映射核验活/冷接续", async () => {
  const task = "terminal-reset-e2e"
  const { f, call, dispatch, oldSessionId } = await prepareSessionResetE2E(task)
  const plan = await call(["dispatch-plan", "--task", task, "--json"])
  assert.equal(plan.stop, null, JSON.stringify(plan))
  const item = plan.waves[0], id = "terminal-new-session"
  assert.equal(item.sessionReset, true)
  assert.equal(item.managedBy, undefined)
  assert.notEqual(id, deterministicSessionId(task, item.dispatchKey))
  assert.notEqual(id, oldSessionId)
  assert.equal((await call(["agent-map", "--task", task, "--key", item.dispatchKey, "--agent", id])).ok, true)
  const session = { header: { id, parentSession: bParent,cwd:f.root }, inheritedEventCount: 0, events: [bindingInbox(item.prompt)] }
  f.live.set(id, session)
  f.stored.set(id, structuredClone(session))
  const starts = f.starts.length, sends = f.sends.length
  const live = await dispatch.execute({ task }, f.exec)
  assert.equal(live.nextAction, "wait-children", JSON.stringify(live))
  assert.equal(live.inflight[0].action, "wait")
  assert.equal(live.inflight[0].sessionId, id)
  assert.equal(f.starts.length, starts)
  assert.equal(f.sends.length, sends)
  // 冷会话已可靠收单，只向原会话发送续行提醒，不重建或改映射。
  f.live.delete(id)
  const cold = await dispatch.execute({ task }, f.exec)
  assert.equal(cold.nextAction, "wait-children", JSON.stringify(cold))
  assert.equal(cold.inflight[0].action, "followup")
  assert.equal(cold.inflight[0].sessionId, id)
  assert.equal(cold.inflight[0].resume, "reminder")
  assert.equal(f.starts.length, starts)
  assert.equal(f.sends.length, sends + 1)
  assert.equal(f.sends.at(-1)[1], id)
})

test("旧写者冲突不误伤已登记且已收单的 live 等待，未创建或补投", async () => {
  const safety = { status: "unknown", required: true, conflicts: [{ dispatchKey: "d0-old", sessionId: "s-old" }], recovery: "核实停写" }
  const f = await makeBindingFixture({ item: bindingWave({ writerSafety: safety }), registered: true })
  f.setSession([bindingInbox(bPrompt)])
  const out = await f.dispatch.execute({ task: "demo" }, f.exec)
  assert.equal(out.nextAction, "wait-children")
  assert.equal(out.inflight[0].action, "wait")
  assert.equal(out.inflight[0].receiptVerified, true)
  assert.equal(f.starts.length + f.sends.length, 0)
  // 同一映射的冷补投仍受停写拦截。
  f.live.delete(f.id)
  const cold = await f.dispatch.execute({ task: "demo" }, f.exec)
  assert.equal(cold.inflight[0].code, "TW_DISPATCH_WRITER_SAFETY_UNKNOWN")
  assert.equal(f.starts.length + f.sends.length, 0)
})

test("自动结清只接受受控未登记首派的确定性创建前校验失败", async () => {
  for (const [mode, extra, registered] of [
    ["首派", {}, false],
    ["终端", { managedBy: undefined }, false],
    ["续派", { continuation: true, expectedAgentId: "old-session", prompt: bIncremental, promptDigest: sha(bIncremental) }, false],
    ["人工门返工", { causeDecisionId: "decision-example" }, false],
    ["已登记", {}, true],
    ["状态不确定", {}, false],
  ]) {
    const f = await makeBindingFixture({ item: bindingWave(extra), registered })
    const code = mode === "状态不确定" ? "TW_SUB_SESSION_UNKNOWN" : "TW_SUB_MODEL_INVALID"
    // 宿主预检桩仅返回错误，不进入创建入口。
    const out = await twDispatchDefinition(f.ctx, {
      runTw: async (args, cwd) => f.runTw(args, cwd),
      precheckDirectedSubagent: async () => ({ ok: false, code, message: "预检未通过" }),
    }).execute({ task: "demo" }, f.exec)
    assert.equal(out.inflight[0].ok, false, mode)
    assert.equal(out.inflight[0].aborted, mode === "首派" ? true : undefined, mode)
    assert.equal(f.calls.filter((args) => args[0] === "dispatch-abort").length, mode === "首派" ? 1 : 0, mode)
    assert.equal(f.starts.length + f.sends.length, 0, mode)
    assert.equal(f.mappings.size, registered ? 1 : 0, mode)
  }
})

test("重建 key 若已错映射到旧会话，则阻断且零宿主投递", async () => {
  const item = bindingWave({ continuation: true, sessionReset: true, rebuildsFreshSession: true, expectedAgentId: "old-session", prompt: bIncremental, promptDigest: sha(bIncremental) })
  const f = await makeBindingFixture({ item, registered: true })
  f.setSession([])
  const out = await f.dispatch.execute({ task: "demo" }, f.exec)
  assert.equal(out.inflight[0].code, "TW_DISPATCH_REGISTER_FAILED")
  assert.equal(f.starts.length + f.sends.length, 0)
})

test("健康批 N=1/2/8 公共等待说明只出现一次，不随 N 线性重复，异常与等待旧轮不被掩盖", async () => {
  for (const n of [1, 2, 8]) {
    const waves = Array.from({ length: n }, (_, i) => ownerWave({
      dispatchKey: "d" + (i + 1) + "-pkg" + (i + 1),
      waveId: "wv1",
      package: "pkg-" + (i + 1),
    }))
    const { runTw } = makeRunTw(planCard(waves))
    const { tool } = makeTool({ runTw })
    const out = await tool.execute({ task: "demo-t" }, EXEC)
    assert.equal(out.nextAction, "wait-children", "N=" + n)
    assert.equal(out.dispatched.length, n, "N=" + n)
    const rendered = tool.output.render({}, out)[0].text
    const sharedWaitCount = rendered.split("收单不等于成员活动、完成或通知可达").length - 1
    assert.equal(sharedWaitCount,1,"聚合等待回执必须明确解释一次，不能隐藏或逐项重复")
    assert.equal(rendered.split("立即向用户一句话简报并结束本轮，等待成员完成通知").length-1,1,"停轮指令也仅在批汇总出现一次");assert.equal(rendered.split("无报告的 finished/settled/inactive 通知也直接输出最终答复并停轮").length-1,1,"无交付通知不触发续派，提示仍只出现一次")
    for (let i = 0; i < n; i += 1) {
      const item = out.dispatched[i]
      assert.equal(item.ok, true)
      assert.equal(item.key, "d" + (i + 1) + "-pkg" + (i + 1))
      assert.equal(item.receiptVerified, true)
      assert.equal(item.action, "wait")
      assert.equal(item.message, "已核实本轮收单（wait）。")
    }
  }
})

test("治理 P1-9：原生仅转送任务名，路径语法属于 plan",async()=>{
  const {parseCommand}=await import("../../runtime-v3/help/parse.mjs")
  const calls=[];const def=twDispatchDefinition({}, {runTw:async args=>{calls.push(args);return {ok:true,stop:"completed"}}})
  assert.equal((await def.execute({task:"sample-task",note:"说明"},EXEC)).ok,true)
  assert.deepEqual(calls[0],["dispatch-plan","--task","sample-task","--json"])
  for(const writables of [null,false,"",[],"none",[{path:"docs/a:b.md",kind:"doc"}]])assert.equal((await def.execute({task:"sample-task",writables},EXEC)).code,"USAGE")
  assert.equal(calls.length,1)
  assert.equal(parseCommand(["plan","--task","sample-task","--path","docs/a:b.md"]).kind,"command")
})


test('外壳 N/W：原生未绑定拒写、公开 tw 不推进、受控单终端不可取正文，外部终端原接收者不可证时零创建和补投',async()=>{
 const {makeProject}=await import("../support/v3-fixtures.mjs"),{tw,executeDispatchCommand}=await import("../../runtime-v3/cli.mjs"),{withHostInvocation,withDispatchInvocation}=await import("../../runtime-v3/domain/caller-context.mjs");const root=await makeProject(),name='native-origin',a=['--task',name],conf={entryId:'team-work-dsh',profile:'fixture-profile',tiers:{junior:{provider:'sample',model:'j'},senior:{provider:'sample',model:'s'},expert:{provider:'sample',model:'e'}}},parent={sessionId:'parent',parentSession:null,cwd:root},exec={agent:{id:'parent',session:{header:{id:'parent',cwd:root}}}},native=productionTwToolDefinition({configSnapshot:()=>conf}),terminal=(argv)=>tw(argv,{projectRoot:root}),bound=(argv)=>withHostInvocation(parent,conf,()=>tw(argv,{projectRoot:root})),privateCall=async argv=>{const invoke=opts=>withDispatchInvocation(parent,conf,()=>executeDispatchCommand(opts,{projectRoot:root}));return fixtureDriveDispatch(argv,{invoke})};
 const open=['open','--name',name,'--entry','code-review','--objective','o','--raw-requirement','r','--expert-review','skip'];assert.equal((await native.execute({args:open},{agent:{id:'parent',session:{header:{cwd:root}}}})).code,'AUTH_ACTOR_INVALID');assert.equal((await native.execute({args:open,actor:{role:'Lead'}},exec)).ok,false);assert.equal((await native.execute({args:open},exec)).ok,true);assert.equal((await native.execute({args:['dispatch-plan',...a]},exec)).code,'AUTH_ACTOR_INVALID');assert.equal((await native.execute({args:['dispatch-plan','--help']},exec)).ok,true);assert.equal((await bound(['plan',...a,'--path','a.md'])).ok,true);let p=await privateCall(['dispatch-plan',...a,'--json']),id=p.pendingDecisions?.find(c=>c.kind==='intent')?.decisionId??p.card?.decisionId;assert.ok(id,JSON.stringify(p));assert.equal((await bound(['decide',...a,'--decision-id',id,'--choice','1'])).ok,true);p=await privateCall(['dispatch-plan',...a,'--json']);assert.equal(p.waves.length,1,JSON.stringify(p));const key=p.waves[0].dispatchKey;assert.equal(p.waves[0].hostControlled,true);const exported=await terminal(['dispatch-plan',...a,'--json']);assert.ok(exported.inflight.some(r=>r.key===key));assert.ok(!exported.inflight.some(r=>r.prompt||r.prompt));assert.equal((await terminal(['dispatch-abort',...a,'--key',key])).code,'ABORT_NOT_ELIGIBLE');assert.equal((await terminal(['deliver',...a,'--key',key,'--summary','冒充','--outcome','blocked'])).ok,false);
 const other='terminal-origin',b=['--task',other];let r=await terminal(['open','--name',other,'--entry','code-review','--objective','o','--raw-requirement','r','--expert-review','skip']);assert.equal(r.ok,true);assert.equal((await terminal(['plan',...b,'--path','b.md'])).ok,true);r=await terminal(['dispatch-plan',...b]);assert.equal((await terminal(['decide',...b,'--decision-id',r.pendingDecisions[0].decisionId,'--choice','1'])).ok,true);r=await fixtureDriveDispatch(['dispatch-plan',...b],{invoke:terminal});const terminalKey=r.waves[0].key;assert.equal((await terminal(['agent-map',...b,'--key',terminalKey,'--agent','external-session'])).ok,true);let starts=0,followups=0;const dispatch=productionDispatchDefinition({}, {configSnapshot:()=>conf,getService:n=>({sessions:{get:()=>null},sessionPersistence:{stat:async()=>undefined},subagents:{followup:async()=>{followups++;throw Error('不应补投')}}})[n],startDirectedSubagent:async()=>{starts++;throw Error('不应创建')}});const denied=await dispatch.execute({task:other},exec);assert.ok(denied.inflight?.some(i=>i.code==='TW_DISPATCH_EXTERNAL_TARGET'),JSON.stringify(denied));assert.equal(starts,0);assert.equal(followups,0);
});


test('外壳 N/L：原生长原话待决、status 与帮助均为无损 JSON',async()=>{
  const {makeProject}=await import("../support/v3-fixtures.mjs"),{tw}=await import("../../runtime-v3/cli.mjs")
  const root=await makeProject(),task='fixture-lossless-views',a=['--task',task],config=JSON.parse(process.env.TW_DSH_CONFIG)
  const exec={agent:{id:'fixture-json-lead',session:{header:{id:'fixture-json-lead',cwd:root}}}}
  const native=productionTwToolDefinition({configSnapshot:()=>config}),dispatch=productionDispatchDefinition({}, {configSnapshot:()=>config,precheckDirectedSubagent:()=>assert.fail('待决不预检'),startDirectedSubagent:()=>assert.fail('待决不创建')})
  const raw=('合法用户原话 🎯'+String.fromCharCode(10,34,92)).repeat(7000)+'完整尾部'
  const check=(def,params,result)=>{assert.deepEqual(result,JSON.parse(def.output.render(params,result)[0].text));return result}
  const call=async argv=>check(native,{args:argv},await native.execute({args:argv},exec))
  assert.equal((await call(['open','--name',task,'--entry','code-review','--objective','合成','--raw-requirement',raw,'--expert-review','skip'])).ok,true)
  assert.equal((await call(['plan',...a,'--path','a.md'])).ok,true)
  const stopping=check(dispatch,{task},await dispatch.execute({task},exec));assert.equal(stopping.stop,'awaiting-user')
  assert.equal(stopping.pendingDecisions[0].facts.contract.rawRequirement,raw);assert.ok(JSON.stringify(stopping).length>49985)
  assert.equal(stopping.pendingDecisions[0].facts.contract.access,undefined)
  const status=await call(['status',...a]),terminal=await tw(['status',...a],{projectRoot:root})
  assert.deepEqual(status.pendingDecisions,terminal.pendingDecisions);assert.deepEqual(terminal,JSON.parse(JSON.stringify(terminal)))
  assert.equal(status.pendingDecisions[0].facts.contract.rawRequirement,raw);assert.equal((await call(['help','plan'])).ok,true)
  assert.equal((await call(['gate',...a])).receipt.disposition,'STOP')
});

test('外壳 N：原生基础登记 schema 与真实成功、拒绝及精确重放回执一致',async()=>{
 const {makeProject}=await import("../support/v3-fixtures.mjs"),{executeDispatchCommand}=await import("../../runtime-v3/cli.mjs"),{withDispatchInvocation}=await import("../../runtime-v3/domain/caller-context.mjs");const root=await makeProject(),task='native-report-schema',parent={sessionId:'report-lead',parentSession:null,cwd:root},config=JSON.parse(process.env.TW_DSH_CONFIG),native=productionTwToolDefinition({configSnapshot:()=>config}),a=['--task',task];const exec=(id=parent.sessionId,child=false)=>({agent:{id,session:{header:{id,cwd:root,...(child?{parentSession:parent.sessionId}:{})}}}}),call=(argv,who=exec())=>native.execute({args:argv},who),privateCall=async argv=>fixtureDriveDispatch(argv,{invoke:x=>withDispatchInvocation(parent,config,()=>executeDispatchCommand(x,{projectRoot:root}))});
 const schema=native.output.schema;for(const [field,type] of Object.entries({accepted:'boolean',reportId:'string',ver:'integer'})){assert.equal(schema.properties[field].type,type);assert.ok(!(schema.required??[]).includes(field))}
 assert.equal((await call(['open','--name',task,'--objective','合成报告','--entry','code-review','--raw-requirement','真实合成','--expert-review','skip'])).ok,true);assert.equal((await call(['plan',...a,'--path','a.md'])).ok,true);let plan=await privateCall(['dispatch-plan',...a]);const card=plan.pendingDecisions.find(c=>c.kind==='intent');assert.equal((await call(['decide',...a,'--decision-id',card.decisionId,'--choice','1'])).ok,true);
 const checkReceipt=(r,expected)=>{assert.equal(r.receipt.effect,expected);const decoded=JSON.parse(native.output.render({},r)[0].text);assert.deepEqual(decoded,r);if(expected==='not-applied'){assert.equal(r.ok,false);assert.equal(r.reportId,undefined);assert.equal(r.ver,undefined);assert.notEqual(r.accepted,true)}else{assert.equal(typeof r.accepted,'boolean');assert.equal(r.accepted,true);assert.equal(typeof r.reportId,'string');assert.ok(Number.isInteger(r.ver))}}
 for(const role of ['owner','challenger']){plan=await privateCall(['dispatch-plan',...a]);const w=plan.waves[0];assert.equal(w.role,role);const id=w.deterministicTargetId??deterministicSessionId(task,w.dispatchKey);const mapped=await privateCall(['agent-map',...a,'--key',w.dispatchKey,'--agent',id]);assert.equal(mapped.ok,true,JSON.stringify(mapped));const who=exec(id,true);if(role==='owner')await writeFile(path.join(root,'a.md'),'真实登记字节');const argv=role==='owner'?['deliver',...a,'--key',w.dispatchKey,'--summary','实际交付','--outcome','delivered','--path','a.md']:['review',...a,'--key',w.dispatchKey,'--summary','实际独审','--recommendation','accept'];const before=await readFile(path.join(root,'.team-work/tasks',task,'journal.jsonl'));checkReceipt(await call(argv,exec('other-session',true)),'not-applied');assert.deepEqual(await readFile(path.join(root,'.team-work/tasks',task,'journal.jsonl')),before);const accepted=await call(argv,who);checkReceipt(accepted,'committed');const committed=await readFile(path.join(root,'.team-work/tasks',task,'journal.jsonl')),replay=await call(argv,who);checkReceipt(replay,'replayed');assert.equal(replay.reportId,accepted.reportId);assert.equal(replay.ver,accepted.ver);assert.deepEqual(await readFile(path.join(root,'.team-work/tasks',task,'journal.jsonl')),committed)}
});
