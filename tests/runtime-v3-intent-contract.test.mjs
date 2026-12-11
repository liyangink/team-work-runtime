// 原套件按行为拆分；公共夹具不注册测试。
import { asLegacySemantics, assert, cardView, direction, fixture, fixtureTexts, path, pkg, readFile, readdir, test, writeFile } from "./support/runtime-v3-intent-contract.mjs"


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
  assert.equal(cleared.facts.missing,undefined,"完整当前候选列空豁免；不另造字段认领表")
})

test("移槽、清空、改回及实际值认领：未覆盖的删除不会由豁免授权，损坏直接授权不能冒充完整批准", async (t) => {
  const f = await fixture(t, "move-contract")
  const target = "本轮不得新建导出组件"
  await f.open({ exclusions: [target], constraints: ["保持现有记录"] })
  await f.first("--fixture-plan", "R.md:code-review")
  const originalFloor = await f.floor()
  const waiver = "本轮不要求新建导出组件"
  const pending = await f.change({ exclusions: [], waivers: [waiver] }, direction("只明确本轮可以省略新增导出", { "intent.waivers": [waiver] }, "partial"))
  assert.equal(pending.factsVersion, 3)
  assert.deepEqual(pending.facts.contract.exclusions,[],"清空实质差额必须在完整候选中出现")
  assert.equal(await f.floor(), originalFloor)
  assert.equal((await f.gate()).intake.confirmed, false)
  assert.equal((await f.choose(pending)).ok, true)
  assert.ok(await f.floor() > originalFloor)
  const secondFloor = await f.floor()
  const reverted = await f.change({ exclusions: [target], waivers: [] }, direction("明确改回禁止新建并撤销豁免", { "intent.exclusions": [target], "intent.waivers": [] }))
  assert.equal(reverted.contractConfirmed,true)
  assert.ok(await f.floor() > secondFloor, "即使值改回，已实际生效过的中间合同不能复活旧证据")
  assert.equal((await f.gate()).intake.confirmed, true)
  const task = await f.state()
  const event = task.journal.findLast(e=>e.type==='contract-confirmed')
  if(event.type==='contract-confirmed')event.detail.approval.candidateDigest='0'.repeat(64)
  else {const i=event.detail.changes.findIndex(row=>row.field==='intent.waivers');event.detail.changes.splice(i,1);event.detail.sources.splice(i,1)}
  await writeFile(path.join(task.root, "journal.jsonl"), task.journal.map((e) => JSON.stringify(e)).join("\n") + "\n")
  const log = path.join(task.root, "journal.jsonl")
  const damaged = await readFile(log, "utf8")
  for (const command of ["run", "gate", "dispatch-plan"]) {
    assert.equal((await f.call(command)).code, "STATE_CORRUPT", "不完整授权批次不能作为有效合同")
    assert.equal(await readFile(log, "utf8"), damaged, "拒绝不能偷偷修写原权威日志")
  }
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
  assert.equal((await f.choose(human, 2, "--fixture-direction", JSON.stringify(valid))).ok, true)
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
  assert.equal(state.protocol, "lease/1")
  const file = path.join(state.root, "intent.json")
  for (const bad of [{ ...state.intent, semanticsVersion: 7 }, { ...state.intent, waivers: undefined }, { ...state.intent, semanticsVersion: undefined, waivers: undefined }]) {
    await writeFile(file, JSON.stringify(bad))
    assert.deepEqual((await modern.state()).intent, state.intent, "缓存不定义权威合同或协议")
    assert.equal((await modern.call("run")).ok, true)
    assert.equal(await readFile(file, "utf8"), JSON.stringify(bad), "只读查询不修写缓存")
  }
})
