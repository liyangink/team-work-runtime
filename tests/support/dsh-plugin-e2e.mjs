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
import { coldSessionReceived } from "../../dsh/subagent-session.js"

const verifiedHostVersions = ["0.2.0-rc.2", "0.2.1-rc.2"]

async function hostContext(t) {
  const host = process.env.DSH_TEST_HOST
  if (!host) { t.skip("未指定 DSH_TEST_HOST；新版隔离宿主验证未执行"); return null }
  const metadata = JSON.parse(await readFile(path.join(host, "package.json"), "utf8"))
  assert.equal(metadata.name, "@deepseek-ai/dsh")
  const require = createRequire(path.join(host, "package.json"))
  const { evaluatePluginCompatibility } = await import(pathToFileURL(require.resolve("@deepseek-ai/dsh-app-boot")).href)
  const manifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"))
  assert.equal(evaluatePluginCompatibility(manifest, {}, metadata.version), undefined, "实际宿主须通过当前根包的官方兼容检查")
  const { Context } = await import(pathToFileURL(require.resolve("@deepseek-ai/cordis")).href)
  return new Context({ _isRoot: true })
}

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
  const runtimePlugin = await import("../../dsh/index.js")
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



// P0 观察器保留原业务端点、旧量账及真实宿主；候选只适配新公开入口与冻结租约。
import {SAMPLE as COST_SAMPLE, oldDriver as costOldDriver, single as costSingle, dual as costDual, compareSlimCost, staticBytes as probeStaticBytes, SLIM_BASELINE, probeHost as costHost, prepare as costPrepare} from "./slim-baseline-probe.mjs"
const candidateRoot=path.resolve(new URL("../..",import.meta.url).pathname)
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
    const {resolveMemberRules,composeMemberRules,LEASE_INTERFACE_HINT}=await import("../../runtime-v3/rules.mjs")
    const merged=composeMemberRules(await resolveMemberRules({projectRoot:h.cwd,userRulesRoot:path.join(h.home,'.team-work/rules'),role:d.role,teamScene:'design'}))
    assert.ok(merged);assert.equal(frozen.prompt.split(merged).length-1,1);assert.ok(frozen.prompt.indexOf(LEASE_INTERFACE_HINT)<frozen.prompt.indexOf(merged))
    return {q,row:d,prompt:frozen.prompt}
  }
}


export { COST_SAMPLE, SLIM_BASELINE, assert, candidateRoot, coldSessionReceived, compareSlimCost, costDriver, costDual, costHost, costOldDriver, costPrepare, costSingle, createHash, createRequire, hostContext, mkdir, mkdtemp, os, path, pathToFileURL, probeStaticBytes, readFile, realProbeHost, realpath, rm, runDelegatedProbe, test, verifiedHostVersions, vm, writeFile }
