import {fixtureTexts} from './support/v3-fixtures.mjs'
import { cardView,decisionView,roleModel } from "./support/v3-fixtures.mjs"
// 批准方案 §9：合成脱敏合同，用公开命令穿透授权、实际提交、评审与投递。
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile, rm, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { makeProject, caller, asLegacySemantics, FIX_WORKFLOW, FIX_POLICY } from "./support/v3-fixtures.mjs"
import { initTask, loadTask } from "../runtime-v3/store.mjs"
import { executionContractOf } from "../runtime-v3/derive.mjs"

process.env.HOME = await mkdtemp(path.join(tmpdir(), "tw-contract-home-"))

async function fixture(t, name, { core = true, implementation = false } = {}) {
  const workflow = implementation ? { ...FIX_WORKFLOW, terminalStages: ["implementation"], stages: [{ id: "implementation", label: "实施", outputs: ["source"], teamScene: "implementation" }] } : FIX_WORKFLOW
  const policy = { ...FIX_POLICY, scenes: { [implementation ? "implementation" : "code-review"]: { core } } }
  const root = await makeProject({ workflow, policy })
  t.after(() => rm(root, { recursive: true, force: true }))
  const raw = caller(root)
  const call = (command, ...args) => raw([command, "--task", name, ...args])
  const state = () => loadTask(root, name, { workflow, policy })
  const open = (replace = {}, extra = []) => raw(["open", "--name", name, "--entry", "code-review", "--objective", "核对示例清单", "--raw-requirement", "原始用户方向全文", "--replace", JSON.stringify(replace), ...extra])
  const advance = (...args) => call("dispatch-plan", ...args, "--json")
  const choose = (card, n = 1, ...extra) => call("decide", "--decision-id", card.decisionId, "--choice", String(n), ...extra)
  const change = (replace, direction) => call("intent", "--replace", JSON.stringify(replace), ...(direction ? ["--user-direction", JSON.stringify(direction)] : []))
  const plan = (items, direction) => call("plan", "--packages", JSON.stringify(items), ...(direction ? ["--user-direction", JSON.stringify(direction)] : []))
  const accept = (wave) => call("review", "--key", wave.dispatchKey, "--recommendation", "accept", "--summary", "按当前合同核验通过", ...(wave.role === "expert" ? ["--verdict", JSON.stringify({ outcome: "accept", rationale: "证据一致", confidence: "high", recommendedAction: "继续按合同" })] : []))
  const deliver = async (wave, file, bytes = "相同制品字节") => {
    await writeFile(path.join(root, file), bytes)
    const receipt = await call("deliver", "--key", wave.dispatchKey, "--outcome", "delivered", "--summary", "交付", "--paths", file)
    assert.equal(receipt.accepted, true, JSON.stringify(receipt))
  }
  const first = async (...args) => {
    const card = cardView((await advance(...args)))
    assert.equal(card.factsVersion, 2, JSON.stringify(card))
    assert.equal((await choose(card)).ok, true)
    return card
  }
  const floor = async () => executionContractOf(await state()).executionFloor
  const gate = () => call("gate")
  return { root, raw, call, state, open, advance, choose, change, plan, accept, deliver, first, floor, gate, workflow, policy, name }
}
const pkg = (id, done = ["核对名称"], writable = [id + ".md:code-review"], dependsOn = []) => ({ id, done, writable, dependsOn })
const direction = (quote, fields) => ({ quote, fields })

// A1/E1：整槽的含义不从中文否定词推断；精确拒绝错误形状。
test("新任务整槽覆盖：缺省保留、空数组清空、精确字面和不半写，旧参数明确拒绝", async (t) => {
  const f = await fixture(t, "replace-contract")
  for (const [i, args] of [
    ["--replace", "null"], ["--replace", "[]"], ["--replace", "{"], ["--replace", '{"waivers":null}'],
    ["--replace", '{"waivers":"免做"}'], ["--replace", '{"waivers":[" "]}'], ["--replace", '{"waivers":["同值","同值"]}'], ["--replace", '{"scope":[]}'],
    ["--replace", '{"waivers":[7]}'], ["--replace", "{}", "--replace", "{}"], ["--replace", "{}", "--constraint", "旧项"], ["--acceptance", "旧项"], ["--replace"],
  ].entries()) {
    const res = await f.raw(["open", "--name", "bad-" + i, "--objective", "示例", ...args])
    assert.equal(res.code, "USAGE", JSON.stringify(res))
  }
  const literal = "  保留逗号, 与\n换行  "
  assert.equal((await f.open({ constraints: [literal], acceptance: ["核对索引", "全量压测报告"], waivers: [], exclusions: ["不得改写入模块"], scopeNotes: ["仅新增部分"] })).ok, true)
  const before = await f.state()
  assert.equal(before.intent.semanticsVersion, 1)
  assert.deepEqual(before.intent.waivers, [])
  assert.deepEqual(fixtureTexts(before.intent.constraints), [literal])
  const beforeJournal = await readFile(path.join(before.root, "journal.jsonl"), "utf8")
  for (const args of [["--replace", '{"acceptance":[],"waivers":[""]}'], ["--replace", "{}", "--add-exclusion", "旧项"], ["--waivers", "旧形状"], ["--replace", "{}", "--replace", "{}"]]) {
    assert.equal((await f.call("intent", ...args)).code, "USAGE")
    assert.equal(await readFile(path.join(before.root, "journal.jsonl"), "utf8"), beforeJournal)
  }
  const noChange = await f.change({ constraints: [literal] })
  assert.equal(noChange.ok, true)
  assert.equal((await f.state()).journal.length, before.journal.length)
  const waiver = "仅本次新增配置不要求额外实现热更"
  await f.change({ acceptance: ["核对索引"], waivers: [waiver] })
  const card = await f.first("--fixture-plan", "R.md:code-review")
  assert.deepEqual(fixtureTexts(card.facts.contract.waivers), [waiver])
  assert.deepEqual(fixtureTexts(card.facts.contract.acceptance), ["核对索引"])
  assert.deepEqual(fixtureTexts(card.facts.contract.exclusions), ["不得改写入模块"], "豁免不生成反向禁令")
  assert.deepEqual(fixtureTexts(card.facts.contract.constraints), [literal])
  const cleared = await f.change({ waivers: [], scopeNotes: [] })
  assert.deepEqual(cleared.facts.contract.waivers, [])
  assert.deepEqual(cleared.facts.contract.scope.notes, [])
  assert.ok(cleared.facts.missing.some((row) => row.label.includes("明确不要求") && Array.isArray(row.value) && !row.value.length))
})

test("移槽、清空、改回及实际值认领：未覆盖的删除不会由豁免授权，损坏直接授权不能冒充完整批准", async (t) => {
  const f = await fixture(t, "move-contract")
  const target = "本轮不得新建导出组件"
  await f.open({ exclusions: [target], constraints: ["保持现有记录"] })
  await f.first("--fixture-plan", "R.md:code-review")
  const originalFloor = await f.floor()
  const waiver = "本轮不要求新建导出组件"
  const pending = await f.change({ exclusions: [], waivers: [waiver] }, direction("只明确本轮可以省略新增导出", { "intent.waivers": [waiver] }))
  assert.equal(pending.factsVersion, 2)
  assert.ok(pending.facts.missing.some((row) => Array.isArray(row.value) && !row.value.length))
  assert.equal(await f.floor(), originalFloor)
  assert.equal((await f.gate()).intake.confirmed, false)
  assert.equal((await f.choose(pending)).ok, true)
  assert.ok(await f.floor() > originalFloor)
  const secondFloor = await f.floor()
  const reverted = await f.change({ exclusions: [target], waivers: [] }, direction("明确改回禁止新建并撤销豁免", { "intent.exclusions": [target], "intent.waivers": [] }))
  assert.ok(reverted.authorization)
  assert.ok(await f.floor() > secondFloor, "即使值改回，已实际生效过的中间合同不能复活旧证据")
  assert.equal((await f.gate()).intake.confirmed, true)
  const task = await f.state()
  const event = task.journal.findLast((e) => e.type === "intent-authorized")
  const i = event.detail.changes.findIndex((row) => row.field === "intent.waivers")
  event.detail.changes.splice(i, 1); event.detail.sources.splice(i, 1)
  await writeFile(path.join(task.root, "journal.jsonl"), task.journal.map((e) => JSON.stringify(e)).join("\n") + "\n")
  const log = path.join(task.root, "journal.jsonl")
  const damaged = await readFile(log, "utf8")
  for (const command of ["run", "gate", "dispatch-plan"]) {
    assert.equal((await f.call(command)).code, "STATE_CORRUPT", "不完整授权批次不能作为有效合同")
    assert.equal(await readFile(log, "utf8"), damaged, "拒绝不能偷偷修写原权威日志")
  }
})

// B1/C1：没有本阶段人工门也不能复用旧组合评审；文件与 Owner 报告完全不变。
test("普通计划只改已交付包 done：授权后新组合复评、必要技术裁决，同字节直接过门", async (t) => {
  const f = await fixture(t, "plan-floor", { implementation: true })
  await initTask({ projectRoot: f.root, name: f.name, objective: "核对示例结果", entry: "implementation", completion: { mode: "workflow" }, workflowDigest: "fixture", stages: ["implementation"], intent: { rawRequirement: "真实合成原文", scope: { entry: "implementation", outputs: ["source"] } } })
  const items = [pkg("a", ["核对名称"], ["a.md:source"]), pkg("b", ["核对组合"], ["b.md:source"])]
  await f.plan(items)
  await f.first()
  const owners = (await f.advance()).waves
  for (const wave of owners) await f.deliver(wave, wave.package + ".md")
  const oldReview = (await f.advance()).waves[0]
  await f.accept(oldReview)
  const oldExpert = (await f.advance()).waves[0]
  await f.accept(oldExpert)
  assert.equal((await f.gate()).passed, true)
  const original = await f.state(), priorFloor = await f.floor()
  const newItems = [{ ...items[0], done: ["核对名称及空结果"] }, items[1]]
  const proposed = await f.plan(newItems)
  assert.equal(proposed.kind, "package-edit")
  assert.equal(await f.floor(), priorFloor, "实际包资源候选尚未获准，不切换执行合同")
  const waiting = await f.advance()
  assert.equal(waiting.stop, "awaiting-user", "待决候选不允许继续走边")
  assert.equal(cardView(waiting).decisionId, proposed.decisionId)
  assert.equal(waiting.waves?.length??0,0)
  assert.equal((await f.choose(proposed)).ok, true)
  assert.ok(await f.floor() > priorFloor)
  assert.equal((await f.gate()).passed, false)
  // 同旧 key 迟到重交只是原波，不构成新合同独立评审。
  await f.call("review", "--key", oldReview.dispatchKey, "--recommendation", "accept", "--summary", "旧 key 迟到修订")
  const review = (await f.advance()).waves[0]
  assert.equal(review.role, "challenger")
  assert.match(review.prompt, /核对名称及空结果/)
  assert.match(review.prompt, /核对组合/)
  assert.equal((await f.accept(review)).accepted, true)
  const expert = (await f.advance()).waves[0]
  assert.equal(expert.role, "expert")
  assert.notEqual(expert.dispatchKey, oldExpert.dispatchKey)
  assert.equal((await f.accept(expert)).accepted, true)
  const after = await f.state()
  assert.deepEqual(after.artifacts.items, original.artifacts.items)
  assert.deepEqual(after.reports.filter((r) => r.role === "owner"), original.reports.filter((r) => r.role === "owner"))
  assert.equal((await f.gate()).passed, true)
  assert.equal((await f.advance()).stop, "completed")
})

test("恢复 B 同卡修改 A.done：整批生效后刷新全组合，C 保持受阻；部分原话不代替整项恢复授权", async (t) => {
  for (const direct of [false, true]) await t.test(direct ? "部分字段认领" : "卡片确认", async (t) => {
    const f = await fixture(t, "recover-contract")
    await f.open()
    const items = [pkg("a"), pkg("b"), pkg("c")]
    await f.plan(items); await f.first()
    for (const wave of (await f.advance()).waves) {
      if (wave.package === "a") await f.deliver(wave, "a.md")
      else assert.equal((await f.call("deliver", "--key", wave.dispatchKey, "--outcome", "blocked", "--summary", "缺少输入 " + wave.package)).accepted, true)
    }
    await f.accept((await f.advance()).waves[0]); await f.accept((await f.advance()).waves[0])
    const settled = await f.advance(), before = await f.floor()
    const oldPlan = (await f.state()).packages
    assert.equal(settled.stop, "awaiting-user")
    const ref = cardView(settled).blockedPackages.find((row) => row.package === "b").ref
    const candidate = [{ ...items[0], done: ["核对名称与空结果"] }, items[1], items[2]]
    const prepare = () => f.call("plan", "--resolve-blocked", JSON.stringify({ package: "b", action: "retry", reason: "用户确认补齐输入" }), "--blocked-ref", ref, "--packages", JSON.stringify(candidate), ...(direct ? ["--user-direction", JSON.stringify(direction("同时要求核对空结果", { "packages[a].done": candidate[0].done }))] : []))
    let recovery = await prepare()
    assert.equal(recovery.kind, "package-recovery", JSON.stringify(recovery))
    assert.equal(await f.floor(), before)
    assert.equal((await f.choose(recovery, 2)).ok, true)
    assert.equal(await f.floor(), before, "取消不改变当前验收证据")
    recovery = await prepare()
    assert.equal(recovery.intakeCard, undefined, "单卡完整展示资源更新和目标恢复，不签第二张意图卡")
    assert.equal(recovery.facts.effect.action, "retry")
    assert.deepEqual(fixtureTexts(recovery.ledger?.facts.effect.delta.changes.map(({id, after}) => [id, after.done])), [["a", candidate[0].done]])
    assert.equal(await f.floor(), before)
    assert.deepEqual(fixtureTexts((await f.state()).packages[0].done), items[0].done)
    assert.equal((await f.choose(recovery)).ok, true)
    const state = await f.state()
    const resolved = state.journal.findLast((e) => e.type === "blocked-resolved" && e.detail.decisionId === recovery.decisionId)
    const commit = state.journal.find((e) => e.type === "package-resources-committed" && e.commit.id === resolved.commit.id)
    assert.ok(commit, "包资源变更必须且实际与目标解阻同批提交")
    assert.equal(await f.floor(), commit.seq, "只有实际资源提交序才改变执行合同")
    assert.equal((await f.gate()).intake.confirmed, true)
    assert.deepEqual(fixtureTexts(state.packages[0].done), candidate[0].done)
    assert.deepEqual(state.journal.filter((e) => e.type === "blocked-resolved").map((e) => e.detail.package), ["b"])
    // 日志提交后视图写入中断的等价恢复：只读加载仍使用完整计划和生效序。
    const planFile = path.join(state.root, "packages.json")
    await writeFile(planFile, JSON.stringify({ items: oldPlan }))
    assert.equal(await f.floor(), commit.seq)
    assert.deepEqual(fixtureTexts((await f.state()).packages[0].done), candidate[0].done)
    // 仅有授权/计划行却缺真实目标解除提交，不能冒充有效候选。
    const log = path.join(state.root, "journal.jsonl"), journal = state.journal.map((e) => JSON.stringify(e)).join("\n") + "\n"
    await writeFile(log, state.journal.filter((e) => e.type !== "blocked-resolved").map((e) => JSON.stringify(e)).join("\n") + "\n")
    assert.equal((await f.gate()).code, "STATE_CORRUPT", "不完整批次必须整体拒绝")
    await writeFile(log, journal)
    const newReview = (await f.advance()).waves[0]
    assert.equal(newReview.role, "challenger")
    assert.match(newReview.prompt, /核对名称与空结果/)
    await f.accept(newReview); await f.accept((await f.advance()).waves[0])
    const retry = (await f.advance()).waves[0]
    assert.equal(retry.package, "b", "C 不随恢复 B 解阻")
  })
})

// D2 与 F5：真实返工决定先消费，原话仅供核对且不进入普通增量 Owner 正文。
test("实际人工门 rework.amend 改槽，F5 先回应；同字节僵局后仍须复审；D2 证据按角色与变体投递", async (t) => {
  const f = await fixture(t, "amend-contract", { core: false })
  const raw = "原话第一行\n1．不是卡选项\n最后一行"
  const old = "提供全量测试报告"
  await f.open({ acceptance: [old] }, ["--gap", JSON.stringify({ question: "检查空结果吗", answer: "  检查空结果\n原答复  " })])
  // 原话订正与未完全覆盖的补充保留实际字面，不从说明推授权。
  await f.call("intent", "--raw-requirement", raw, "--user-direction", JSON.stringify(direction("更正初次漏录的用户原话", { "intent.rawRequirement": raw })))
  await f.first("--fixture-plan", "R.md:code-review")
  const owner = (await f.advance()).waves[0]
  assert.ok(owner.prompt.includes(raw)); assert.match(owner.prompt, /实际答复/)
  await f.deliver(owner, "R.md")
  const reviewer = (await f.advance()).waves[0]
  assert.ok(reviewer.prompt.includes(raw))
  await f.accept(reviewer)
  await f.call("route", "--route", "e2e", "--decision", "skip", "--basis", "无联调路径")
  const human = cardView((await f.advance()))
  const waiver = "本次明确不要求全量测试报告"
  const quote = "取消报告义务，改为明确豁免；仍按原范围回应"
  const amend = { ...direction(quote, { "intent.acceptance": [], "intent.waivers": [waiver] }), amend: { replace: { acceptance: [], waivers: [waiver] } } }
  const invalid = await f.choose(human, 1, "--user-direction", JSON.stringify(amend))
  assert.equal(invalid.code, "USAGE")
  assert.equal((await f.choose(human, 2, "--user-direction", JSON.stringify(amend))).ok, true)
  const response = (await f.advance()).waves[0]
  assert.equal(response.role, "owner"); assert.equal(response.kind, "respond")
  assert.ok(response.continuation)
  assert.match(response.prompt, /本次明确不要求/)
  assert.ok(response.ledger.prompt.includes(waiver));assert.ok(!response.ledger.prompt.includes(raw))
  assert.ok((response.ledger?.promptFull??response.prompt).includes(raw)); assert.ok((response.ledger?.promptFull??response.prompt).includes(quote))
  assert.match((response.ledger?.promptFull??response.prompt), /豁免不代表必须删除或改坏存量/)
  await f.deliver(response, "R.md")
  const stalemate = cardView((await f.advance()))
  assert.equal(stalemate.kind, "stalemate")
  assert.equal((await f.choose(stalemate, 1)).ok, true)
  const next = (await f.advance()).waves[0]
  assert.equal(next.role, "challenger", "接受现状不代替新组合评审")
  assert.ok(next.prompt.includes(raw) && next.prompt.includes(quote))
  assert.ok(!next.prompt.split("## 用户原话证据")[0].includes(old))
  await f.accept(next)
  const fresh = cardView((await f.advance()))
  assert.equal(fresh.kind, "human-gate")
  assert.notEqual(fresh.decisionId, human.decisionId)
})

test("真实在途与制品归属守卫：拒绝修改、移出有效包或转移其路径/kind，拒绝不改计划和报告", async (t) => {
  const f = await fixture(t, "guard-contract")
  await f.open(); await f.plan([pkg("a"), pkg("b")]); await f.first()
  const waves = (await f.advance()).waves
  const state = await f.state()
  const log = path.join(state.root, "journal.jsonl"), before = await readFile(log, "utf8")
  assert.equal((await f.change({ waivers: ["免报告"] })).ok, false)
  assert.equal((await f.plan([pkg("a", ["新标准"]), pkg("b")])).ok, false)
  assert.equal(await readFile(log, "utf8"), before)
  await f.deliver(waves.find((w) => w.package === "a"), "a.md")
  await f.call("deliver", "--key", waves.find((w) => w.package === "b").dispatchKey, "--outcome", "blocked", "--summary", "缺少输入")
  const retained = await readFile(log, "utf8")
  for (const plan of [[pkg("b")], [pkg("a", ["核对"], ["a.md:doc"]), pkg("b")], [pkg("a", ["核对"], ["x.md:code-review"]), pkg("b", ["核对"], ["a.md:code-review"])]]) assert.equal((await f.plan(plan)).ok, false)
  assert.equal(await readFile(log, "utf8"), retained)
  assert.equal((await f.state()).artifacts.items[0].path, "a.md")
})

test("B/C/D 合成 7/17/96 轮：完整覆盖现行标准、保留不相关槽、同值不追加 revision", async (t) => {
  for (const count of [7, 17, 96]) await t.test(String(count), async (t) => {
    const f = await fixture(t, "many-contract")
    await f.open({ constraints: ["保留已授权边界"], acceptance: ["初始验收"], scopeNotes: ["稳定输入引用"] })
    for (let i = 0; i < count; i++) {
      const current = "当前标准 " + i
      assert.equal((await f.change({ acceptance: [current], waivers: i % 2 ? ["仅免新增报告"] : [] })).ok, true)
      const s = await f.state()
      assert.deepEqual(fixtureTexts(s.intent.acceptance), [current])
      assert.deepEqual(fixtureTexts(s.intent.constraints), ["保留已授权边界"])
      assert.deepEqual(fixtureTexts(s.intent.scope.notes), ["稳定输入引用"])
      const j = s.journal.length
      await f.change({ acceptance: [current] })
      assert.equal((await f.state()).journal.length, j)
    }
    const card = await f.first("--fixture-plan", "R.md:code-review")
    assert.deepEqual(fixtureTexts(card.facts.contract.acceptance), ["当前标准 " + (count - 1)])
    const wave = (await f.advance()).waves[0]
    const business = wave.prompt.split("## 工作流职责")[0]
    assert.ok(business.includes("当前标准 " + (count - 1)))
    assert.equal((business.match(/当前标准 /g) ?? []).length, 1)
  })
})

test("直接普通 plan、全局改回及旧人门：候选未生效不推序，顺序/模型/来源不令制品失鲜", async (t) => {
  const f = await fixture(t, "direct-plan-contract", { core: false })
  const items = [pkg("a"), pkg("b")]
  await f.open(); await f.plan(items); await f.first()
  for (const wave of (await f.advance()).waves) await f.deliver(wave, wave.package + ".md")
  const firstReview = (await f.advance()).waves[0]; await f.accept(firstReview)
  await f.call("route", "--route", "e2e", "--decision", "skip", "--basis", "无联调")
  const human = cardView((await f.advance())), oldFloor = await f.floor()
  const source = "补录本轮原话，仅供核对"
  await f.call("intent", "--user-direction", JSON.stringify(direction(source, { "intent.objective": "核对示例清单" })))
  assert.equal(await f.floor(), oldFloor)
  assert.equal((await f.call("run")).decisionId, human.decisionId)
  const ordered = await f.plan([...items].reverse())
  assert.equal((await f.choose(ordered)).ok, true)
  assert.equal(await f.floor(), oldFloor, "纯包顺序非实质执行变化")
  // 当前全部模型另经真实用户方向登记；不把选模记成验收版本。
  const model = await f.call("roles", "--set", "expert=fixture/alternate", "--user-direction", JSON.stringify(direction("只改未来所需裁决模型", { "roles.expert": "fixture/alternate" })))
  assert.equal(model.ok, true)
  if (model.kind === "intent") assert.equal((await f.choose(model)).ok, true)
  assert.equal(await f.floor(), oldFloor)
  assert.equal((await f.call("run")).decisionId, human.decisionId)
  const after = [items[1], { ...items[0], done: ["核对名称及异常"] }]
  const direct = await f.plan(after, direction("明确改 A 包标准", { "packages[a].done": after[1].done }))
  assert.equal(direct.changed, true, JSON.stringify(direct))
  assert.equal((await f.state()).journal.findLast((e) => e.type === "package-resources-committed").detail.source.quote, "明确改 A 包标准")
  const changedFloor = await f.floor()
  assert.ok(changedFloor > oldFloor)
  assert.equal((await f.choose(human)).code, "DECISION_STALE")
  const reverted = await f.plan([...items].reverse(), direction("改回 A 包标准", { "packages[a].done": items[0].done }))
  assert.equal(reverted.changed, true)
  assert.equal((await f.state()).journal.findLast((e) => e.type === "package-resources-committed").detail.source.quote, "改回 A 包标准")
  assert.ok(await f.floor() > changedFloor)
  const wave = (await f.advance()).waves[0]
  assert.equal(wave.role, "challenger")
  assert.notEqual(wave.dispatchKey, firstReview.dispatchKey)
  assert.match(wave.prompt, /改回 A 包标准/)
  assert.doesNotMatch(wave.prompt, /明确改 A 包标准/)
  assert.ok(wave.prompt.includes(source), "仍相关的无新增授权原话不因其他字段改动而丢失")
})

test("当前合同提交和在途派发竞争：锁内只有完整获准合同可获得新 key", async (t) => {
  const f = await fixture(t, "race-contract", { core: false })
  await f.open(); await f.first("--fixture-plan", "R.md:code-review")
  const [change, dispatch] = await Promise.all([f.change({ waivers: ["本次不要求长报告"] }), f.advance()])
  if (dispatch.waves.length) {
    assert.equal(change.ok, false, "派发先获锁则实质变更被拒绝")
    assert.doesNotMatch(dispatch.waves[0].prompt, /本次不要求长报告/)
  } else {
    assert.equal(change.kind, "intent")
    assert.equal(cardView(dispatch).decisionId, change.decisionId)
    assert.equal((await f.choose(change)).ok, true)
    const next = (await f.advance()).waves[0]
    assert.match(next.prompt, /本次不要求长报告/)
  }
})

test("已交付 A 新增对 B 的依赖：先按 DAG 解锁 B，再复审完整组合；B 受阻时须明确恢复", async (t) => {
  for (const core of [false, true]) for (const blocked of [false, true]) await t.test((core ? "核心" : "非核心") + (blocked ? " · B 受阻" : " · B 正常"), async (t) => {
    const f = await fixture(t, "dependency-contract", { core })
    const a = pkg("a"), b = pkg("b")
    await f.open(); await f.plan([a]); await f.first()
    const ownerA = (await f.advance()).waves[0]
    await f.deliver(ownerA, "a.md")
    const oldReview = (await f.advance()).waves[0]
    assert.equal((await f.accept(oldReview)).accepted, true)
    if (core) assert.equal((await f.accept((await f.advance()).waves[0])).accepted, true)
    await f.call("route", "--route", "e2e", "--decision", "skip", "--basis", "无联调路径")
    const human = cardView((await f.advance()))
    assert.equal(human.kind, "human-gate")
    const old = await f.state(), oldFloor = await f.floor()
    const changed = await f.plan([{ ...a, dependsOn: ["b"] }, b])
    assert.equal(changed.kind, "package-edit", JSON.stringify(changed))
    assert.equal((await f.choose(changed)).ok, true)
    assert.ok(await f.floor() > oldFloor)
    assert.equal((await f.gate()).passed, false)
    assert.equal((await f.choose(human)).code, "DECISION_STALE")
    // 不能反复重审尚缺依赖的 A，更不能沿用旧评审越过新 B。
    let next = await f.advance()
    assert.deepEqual(next.waves.map((w) => [w.role, w.kind, w.package, w.round]), [["owner", "produce", "b", 1]], "已有交付的新依赖必须先获得实际基线")
    if (blocked) {
      assert.equal((await f.call("deliver", "--key", next.waves[0].dispatchKey, "--outcome", "blocked", "--summary", "缺少示例输入")).accepted, true)
      const paused = await f.advance()
      assert.equal(paused.stop, "awaiting-user")
      assert.deepEqual(cardView(paused).blockedPackages.map((row) => row.package), ["b"])
      assert.equal((await f.gate()).passed, false)
      const recovery = await f.call("plan", "--resolve-blocked", JSON.stringify({ package: "b", action: "retry", reason: "已明确输入来源" }), "--blocked-ref", cardView(paused).blockedPackages[0].ref)
      assert.equal(recovery.kind, "package-recovery")
      assert.equal((await f.choose(recovery)).ok, true)
      next = await f.advance()
      assert.deepEqual(next.waves.map((w) => [w.role, w.package, w.round]), [["owner", "b", 1]])
    }
    await f.deliver(next.waves[0], "b.md")
    const review = (await f.advance()).waves[0]
    assert.equal(review.role, "challenger")
    assert.notEqual(review.dispatchKey, oldReview.dispatchKey)
    assert.match(review.prompt, /包 a：a\.md/); assert.match(review.prompt, /包 b：b\.md/)
    assert.equal((await f.accept(review)).accepted, true)
    if (core) {
      const expert = (await f.advance()).waves[0]
      assert.equal(expert.role, "expert")
      assert.equal((await f.accept(expert)).accepted, true)
    }
    const fresh = cardView((await f.advance()))
    assert.equal(fresh.kind, "human-gate")
    assert.notEqual(fresh.decisionId, human.decisionId)
    assert.deepEqual((await f.state()).reports.filter((r) => r.role === "owner" && r.package === "a"), old.reports.filter((r) => r.role === "owner" && r.package === "a"), "不要求 A 重交、重写或增加 Owner 轮次")
    assert.equal(await readFile(path.join(f.root, "a.md"), "utf8"), "相同制品字节")
    assert.equal((await f.choose(fresh)).ok, true)
    assert.equal((await f.advance()).stop, "completed")
  })
})

test("D2 原话证据随保留条目持续：首派准备、无变更补录及独立新增不抹去；撤回后不因改回复活", async (t) => {
  const f = await fixture(t, "retained-evidence")
  const name = "核对名称", count = "核对数量"
  const unclaimed = "用户补充：名称指样本表的显示列，可查示例输入。"
  const scoped = "用户补充：本轮报告中的名称示例按样本表所列值。"
  const includesBoth = (text) => { for (const quote of [unclaimed, scoped]) assert.ok(text.includes(quote), "仍相关的完整原话：" + quote) }
  const excludesBoth = (text) => { for (const quote of [unclaimed, scoped]) assert.ok(!text.includes(quote), "已撤回的原话不再送达：" + quote) }
  await f.open({ acceptance: [name] })
  for (const dir of [direction(unclaimed, {}), direction(scoped, { "intent.acceptance": [name] })]) {
    const evidence = await f.call("intent", "--user-direction", JSON.stringify(dir))
    assert.equal(evidence.ok, true)
    assert.equal(evidence.authorization, undefined, "原话补录不额外授权执行合同")
  }
  const countBefore = (await f.state()).journal.length
  await f.call("intent", "--user-direction", JSON.stringify(direction(scoped, { "intent.acceptance": [name] })))
  assert.equal((await f.state()).journal.length, countBefore, "同一来源不重复准备")
  const first = cardView((await f.advance("--fixture-plan", "R.md:code-review")))
  assert.equal(first.factsVersion, 2)
  includesBoth(first.facts.contract.userNotes ?? [])
  assert.ok(first.ledger?.facts.missing.some((row) => row.label.includes("验收") && fixtureTexts(row.value) === name), "证据关联不是直接认领")
  assert.equal((await f.choose(first)).ok, true)
  const added = await f.change({ acceptance: [name, count] }, direction("用户再要求核对数量", { "intent.acceptance": [count] }))
  assert.ok(added.authorization)
  const card = await f.change({ constraints: ["仅使用脱敏样本"] })
  assert.equal(card.kind, "intent")
  includesBoth(card.facts.contract.userNotes)
  assert.equal((await f.choose(card)).ok, true)
  const owner = (await f.advance()).waves[0]
  includesBoth(owner.prompt)
  await f.deliver(owner, "R.md")
  const acceptPair = async (assertEvidence) => {
    for (const role of ["challenger", "expert"]) {
      const wave = (await f.advance()).waves[0]
      assert.equal(wave.role, role)
      assertEvidence(wave.prompt)
      if ((wave.ledger?.promptFull??wave.prompt)) assertEvidence((wave.ledger?.promptFull??wave.prompt))
      assert.equal((await f.accept(wave)).accepted, true)
    }
  }
  await acceptPair(includesBoth)
  await f.call("route", "--route", "e2e", "--decision", "skip", "--basis", "无联调")
  const human = cardView((await f.advance()))
  assert.equal(human.kind, "human-gate")
  assert.equal((await f.choose(human, 2)).ok, true)
  const response = (await f.advance()).waves[0]
  assert.equal(response.kind, "respond")
  excludesBoth(response.ledger?.prompt??response.prompt)
  includesBoth((response.ledger?.promptFull??response.prompt))
  await f.deliver(response, "R.md", "实际返工更新")
  await acceptPair(includesBoth)
  // 撤回名称义务，不因仍有数量义务而重放有关名称的旧补充。
  const withdrawn = await f.change({ acceptance: [count] })
  excludesBoth(withdrawn.facts.contract.userNotes ?? [])
  assert.equal((await f.choose(withdrawn)).ok, true)
  await acceptPair(excludesBoth)
  const restored = await f.change({ acceptance: [name, count] })
  assert.equal(restored.kind, "intent")
  excludesBoth(restored.facts.contract.userNotes ?? [])
  assert.equal((await f.choose(restored)).ok, true)
  await acceptPair(excludesBoth)
})

test("D2 无具体认领原话也锚定包 done：独立新增保留证据，撤回与改回隔离旧原话", async (t) => {
  for (const [id, withdrawBeforeOwner] of [["a", true], ["b-one", false]]) await t.test(id, async (t) => {
    const f = await fixture(t, "package-context-evidence")
    const name = "核对名称", count = "核对数量"
    const quote = "用户补充：名称核对按样本表的显示列。"
    const plan = (done) => f.plan([pkg(id, done)])
    // 单卡只展示点名包的完整新值；原话相关性通过实际派单核验，不再依赖候选整表重签。
    const assertEdit = (card, done) => {
      assert.equal(card.kind, "package-edit")
      assert.deepEqual(fixtureTexts(card.ledger?.facts.effect.delta.changes.map((c) => [c.id, c.after.done])), [[id, done]])
    }
    const assertPrompt = (wave, present) => assert.equal(wave.prompt.includes(quote), present, wave.role + " 只收到现行包义务的相关原话")
    const reviewPair = async (present) => {
      for (const role of ["challenger", "expert"]) {
        const wave = (await f.advance()).waves[0]
        assert.equal(wave.role, role)
        assertPrompt(wave, present)
        if ((wave.ledger?.promptFull??wave.prompt)) assert.equal((wave.ledger?.promptFull??wave.prompt).includes(quote), present)
        assert.equal((await f.accept(wave)).accepted, true)
      }
    }
    const withdraw = async () => {
      const card = await plan([count])
      assertEdit(card, [count])
      assert.equal((await f.choose(card)).ok, true)
    }
    await f.open()
    await plan([name]); await f.first()
    const floor = await f.floor()
    const evidence = await f.call("intent", "--user-direction", JSON.stringify(direction(quote, {})))
    assert.equal(evidence.ok, true)
    assert.equal(evidence.authorization, undefined, "补录原话不新增直接授权")
    assert.equal(await f.floor(), floor)
    const added = await plan([name, count])
    assertEdit(added, [name, count])
    assert.equal((await f.choose(added)).ok, true)
    if (withdrawBeforeOwner) await withdraw()
    const owner = (await f.advance()).waves[0]
    assert.equal(owner.package, id)
    assertPrompt(owner, !withdrawBeforeOwner)
    await f.deliver(owner, id + ".md")
    await reviewPair(!withdrawBeforeOwner)
    await f.call("route", "--route", "e2e", "--decision", "skip", "--basis", "无联调")
    assert.equal(cardView((await f.advance())).kind, "human-gate")
    if (!withdrawBeforeOwner) {
      await withdraw()
      await reviewPair(false)
      const human = cardView((await f.advance()))
      assert.equal(human.kind, "human-gate")
      assert.equal((await f.choose(human, 2)).ok, true)
      const response = (await f.advance()).waves[0]
      assert.equal(response.kind, "respond")
      assert.equal((response.ledger?.promptFull??response.prompt).includes(quote), false, "冷恢复 Owner 全量正文不带已撤回原话")
      await f.deliver(response, id + ".md", "返工后的制品")
      await reviewPair(false)
      assert.equal(cardView((await f.advance())).kind, "human-gate")
    }
    const restored = await plan([name, count])
    assertEdit(restored, [name, count])
    assert.equal((await f.choose(restored)).ok, true)
    await reviewPair(false)
  })
})

test("A1 重复 JSON 槽名同步拒绝：open、intent 与真实 rework.amend 均不静默覆盖或半写", async (t) => {
  const f = await fixture(t, "duplicate-slot", { core: false })
  const conflicts = [
    '{"waivers":["示例豁免"],"waivers":[]}',
    '{"constraints":["保留示例"],"\\u0063onstraints":[]}',
    '{"exclusions":[],"exclusions":[]}',
  ]
  for (const raw of conflicts) {
    const open = await f.raw(["open", "--name", f.name, "--entry", "code-review", "--objective", "合成目标", "--replace", raw])
    assert.equal(open.code, "USAGE", JSON.stringify(open))
  }
  const literal = '保留字面内容："waivers": [], {"waivers": []}；反斜线\\与逗号,'
  assert.equal((await f.open({ acceptance: ["核对报告"], constraints: [literal], waivers: ["保留此豁免"] })).ok, true, "拒绝不能占用任务名；字符串内部不误判为键")
  const before = await f.state()
  const ledger = path.join(before.root, "journal.jsonl"), intentFile = path.join(before.root, "intent.json")
  let snapshots = await Promise.all([readFile(ledger, "utf8"), readFile(intentFile, "utf8")])
  const unchanged = async () => assert.deepEqual(await Promise.all([readFile(ledger, "utf8"), readFile(intentFile, "utf8")]), snapshots)
  for (const raw of conflicts) {
    assert.equal((await f.call("intent", "--replace", raw)).code, "USAGE")
    await unchanged()
  }
  assert.equal((await f.change({})).ok, true); await unchanged()
  await f.first("--fixture-plan", "R.md:code-review")
  await f.deliver((await f.advance()).waves[0], "R.md")
  await f.accept((await f.advance()).waves[0])
  await f.call("route", "--route", "e2e", "--decision", "skip", "--basis", "无联调")
  const human = cardView((await f.advance()))
  assert.equal(human.kind, "human-gate")
  snapshots = await Promise.all([readFile(ledger, "utf8"), readFile(intentFile, "utf8")])
  const directions = conflicts.map((raw) => '{"quote":"示例补充","fields":{},"amend":{"replace":' + raw + '}}')
  directions.push('{"quote":"示例补充","fields":{},"amend":{"replace":{"waivers":["第一值"]},"replace":{"waivers":[]}}}', '{"quote":"示例补充","fields":{},"amend":{"replace":{"waivers":["第一值"]}},"amend":{"objective":"另一个目标"}}')
  for (const raw of directions) {
    const {tw:exactTw}=await import("../runtime-v3/cli.mjs");assert.equal((await exactTw(["decide","--task",f.name,"--decision-id",human.decisionId,"--choice","2","--user-direction",raw],{projectRoot:f.root})).code,"USAGE")
    await unchanged()
    assert.equal((await f.call("run")).decisionId, human.decisionId)
  }
  const valid = { ...direction("用户明确清空豁免", { "intent.waivers": [] }), amend: { replace: { waivers: [] } } }
  assert.equal((await f.choose(human, 2, "--user-direction", JSON.stringify(valid))).ok, true)
  assert.deepEqual((await f.state()).intent.waivers, [])
  assert.deepEqual(fixtureTexts((await f.state()).intent.constraints), [literal])
})

test("E1 历史合同只读；新协议只重放权威初始合同，不把缓存异常当旧语义", async (t) => {
  const f = await fixture(t, "legacy-contract")
  await f.open(); await asLegacySemantics(f.root, f.name)
  const dir = path.join(f.root, ".team-work/tasks", f.name)
  const snapshot = async () => Promise.all((await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map(async (e) => [path.join(e.parentPath, e.name), await readFile(path.join(e.parentPath, e.name))]))
  const before = await snapshot()
  assert.equal((await f.call("run")).status, "history-only")
  assert.equal((await f.gate()).status, "history-only")
  assert.equal((await f.change({ waivers: [] })).code, "TASK_HISTORY_ONLY")
  assert.equal((await f.call("intent", "--add-exclusion", "旧文本：无需新增报告")).code, "USAGE")
  assert.equal((await f.advance("--fixture-plan", "R.md:code-review")).code, "TASK_HISTORY_ONLY")
  assert.equal((await f.choose({ decisionId: "old-card" })).code, "TASK_HISTORY_ONLY")
  assert.deepEqual(await snapshot(), before, "读取和拒写均保持历史原件")
  const modern = await fixture(t, "fresh-contract")
  await modern.open()
  const state = await modern.state()
  assert.equal(state.protocol, "keyseal/1")
  const file = path.join(state.root, "intent.json")
  for (const bad of [{ ...state.intent, semanticsVersion: 7 }, { ...state.intent, waivers: undefined }, { ...state.intent, semanticsVersion: undefined, waivers: undefined }]) {
    await writeFile(file, JSON.stringify(bad))
    assert.deepEqual((await modern.state()).intent, state.intent, "缓存不定义权威合同或协议")
    assert.equal((await modern.call("run")).ok, true)
    assert.equal(await readFile(file, "utf8"), JSON.stringify(bad), "只读查询不修写缓存")
  }
})