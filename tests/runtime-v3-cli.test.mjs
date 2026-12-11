// 原套件按行为拆分；公共夹具不注册测试。
import { FIX_POLICY, FIX_WORKFLOW, access, archiveSingle, asLegacySemantics, asLegacyTask, assert, assertConfirmationFacts, assertPathExists, assertSameConfirmation, autoCaller, caller, cardView, chmod, cp, digestValue, execFile, fixLoadTask, fixtureTexts, governanceFacts, journalOf, makeProject, mkdir, mkdtemp, openTask, path, pendingIntakeCard, prepareIntake, promisify, rawPublicTw, readFile, readdir, readyOwner, rm, roleModel, stat, test, tmpdir, tw, unlink, wholeCandidate, writeFile } from "./support/runtime-v3-cli.mjs"


test("范围争议 blocked：恢复提示先确认授权，保留原 re-scope 非决定接口", async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "tw-scope-pause-"))
  const call = autoCaller(projectRoot)
  await call(["open", "--name", "pause-check", "--objective", "按已确认范围审阅示例方案", "--entry", "code-review"])
  const owner = (await call(["dispatch-plan", "--task", "pause-check", "--fixture-plan", "R.md:code-review"])).waves[0]
  const receipt = await call(["deliver", "--task", "pause-check", "--key", owner.dispatchKey, "--outcome", "blocked", "--summary", "新增设施是否为本轮必需及是否获授权仍有争议"])
  assert.equal(receipt.accepted, true)
  const state = await call(["run", "--task", "pause-check"])
  assert.equal(state.status, "awaiting-user")
  assert.equal(state.next, undefined); assert.equal(state.receipt.disposition,"STOP"); assert.ok(state.blockedPackages.length)
  assert.equal(state.decisionId, undefined)
  assert.equal(state.choices, undefined)
  assert.equal(state.receipt.disposition,"STOP");assert.ok(state.blockedPackages[0].ref)
  assert.doesNotMatch(state.note??"", /扩大可写范围后重派/)
  assert.ok(state.blockers.some(b=>b.message||b.requirement));assert.equal(state.question,undefined)
  assert.deepEqual(await call(["run", "--task", "pause-check"]), state)
})

test("返工派单保留原回应轮，提醒授权争议在修补前暂停而非自动扩建", async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "tw-rework-scope-"))
  const call = autoCaller(projectRoot)
  await call(["open", "--name", "rework-scope", "--objective", "按原方案审阅重访策略", "--entry", "code-review"])
  const owner = (await call(["dispatch-plan", "--task", "rework-scope", "--fixture-plan", "R.md:code-review"])).waves[0]
  await writeFile(path.join(projectRoot, "R.md"), "# 原方案\n保留既有扫描机制")
  await call(["deliver", "--task", "rework-scope", "--key", owner.dispatchKey, "--outcome", "delivered", "--summary", "完成原范围方案", "--paths", "R.md"])
  const reviewer = (await call(["dispatch-plan", "--task", "rework-scope"])).waves[0]
  await call(["review", "--task", "rework-scope", "--key", reviewer.dispatchKey, "--recommendation", "rework", "--summary", "需核对容量恢复与公平再访的证据", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需核对容量恢复与公平再访的证据\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const response = (await call(["dispatch-plan", "--task", "rework-scope", "--fixture-plan", "R.md:code-review"])).waves[0]
  assert.equal(response.kind, "respond")
  assert.equal(response.round, 2)
  assert.match(response.prompt, /争议.*Lead/s)
  assert.match(response.prompt, /返工.*不.*扩权/s)
  assert.match(response.prompt, /deliver\/review|正式成员/)
})

// ── §7 修订 v2：run 只读矩阵 + dispatch-plan 人读模式 ─────────────────────────

test("run 普通状态查询不附呈现规范且整个项目零写入", async () => {
  const snapshot = async (root) => {
    const entries = []
    const visit = async (dir) => {
      for (const name of (await readdir(dir)).sort()) {
        const file = path.join(dir, name)
        const info = await stat(file)
        entries.push([path.relative(root, file), info.mode, info.mtimeMs, info.isDirectory() ? null : await readFile(file, "base64")])
        if (info.isDirectory()) await visit(file)
      }
    }
    await visit(root)
    return entries
  }
  for (const mode of ["pending", "advance", "complete"]) {
    const root = await mkdtemp(path.join(tmpdir(), "tw-run-progress-"))
    await mkdir(path.join(root, "workflow/definitions"), { recursive: true })
    await mkdir(path.join(root, "team-work/policies"), { recursive: true })
    await writeFile(path.join(root, "workflow/definitions/engineering.json"), JSON.stringify({
      stages: [{ id: "research", label: "调研", outputs: [], teamScene: "research" }, { id: "finish", label: "收尾", outputs: [], teamScene: "finish" }],
      gates: [], terminalStages: mode === "complete" ? ["research"] : ["finish"],
      edges: [{ from: "research", to: "finish", outcome: "pass" }],
    }))
    await writeFile(path.join(root, "team-work/policies/default.json"), JSON.stringify({ maxAutonomousRounds: 3, costWeights: { junior: 1, senior: 10, expert: 50 }, roles: { owner: "junior", challenger: "senior", expert: "expert" }, scenes: { research: {}, finish: {} } }))
    const call = autoCaller(root)
    await call(["open", "--name", "progress-check", "--objective", "核验普通进展规则"])
    if (mode !== "pending") {
      const wave = (await call(["dispatch-plan", "--task", "progress-check", "--fixture-plan", "none", "--json"])).waves[0]
      assert.equal((await call(["deliver", "--task", "progress-check", "--key", wave.dispatchKey, "--outcome", "delivered", "--summary", "调研完成"])).leadRule, undefined)
      const review = (await call(["dispatch-plan", "--task", "progress-check", "--json"])).waves[0]
      assert.equal((await call(["review", "--task", "progress-check", "--key", review.dispatchKey, "--recommendation", "accept", "--summary", "核验通过"])).leadRule, undefined)
    }
    if (mode === "pending") await prepareIntake(root, "progress-check", ["none"])
    const before = await snapshot(root)
    const card = await call(["run", "--task", "progress-check"])
    assert.equal(card.status, "working", mode)
    assert.equal(card.next, undefined,mode);assert.equal(card.receipt.disposition,"STOP")
    assert.equal(card.receipt.disposition,"STOP")
    assert.equal(card.leadRule, undefined)
    assert.deepEqual(await snapshot(root), before, "读取规范和呈现不写任务事实或目录：" + mode)
    assert.equal((await call(["models"])).leadRule, undefined)
  }
})

test("run 只读：待派发/在途各态出指引卡且零写入；--writable 被拒绝", async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "tw-run-ro-"))
  const call = autoCaller(projectRoot)
  await call(["open", "--name", "ro-check", "--objective", "验证只读 run", "--entry", "code-review"])
  await prepareIntake(projectRoot, "ro-check", ["R.md:code-review"])

  // 待派发态：run 返回指引卡（带波次信息），不落盘任何任务事实
  const before = await readFile(path.join(projectRoot, ".team-work", "tasks", "ro-check", "journal.jsonl"), "utf8").catch(() => "")
  const status1 = await call(["run", "--task", "ro-check"])
  assert.equal(status1.ok, true)
  assert.equal(status1.status, "working")
  assert.equal(status1.next, undefined)
  assert.deepEqual(status1.wave, { kind: "produce", role: "owner", round: 1,state:"pending" })
  assert.equal(status1.receipt.disposition,"STOP")
  assert.equal(status1.receipt.disposition,"STOP")
  const after = await readFile(path.join(projectRoot, ".team-work", "tasks", "ro-check", "journal.jsonl"), "utf8").catch(() => "")
  assert.equal(after, before, "run 不写 journal（开单归 dispatch 通道）")

  // run --writable 显式拒绝（防旧习惯误用）
  const rejected = await call(["run", "--task", "ro-check", "--writable", "X.md:code-review"])
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, "USAGE")
  assert.match(rejected.message, /不支持的参数/)

  // 派发后（在途）：dispatch-plan 出 wait-inflight stop 卡（兜底判定事实在 inflight 条目），run 只读重建同事实
  const plan1 = await call(["dispatch-plan", "--task", "ro-check", "--fixture-plan", "CODE_REVIEW.md:code-review"])
  assert.equal(plan1.stop, null)
  const inflightPlan = await call(["dispatch-plan", "--task", "ro-check"])
  assert.equal(inflightPlan.stop, "wait-inflight")
  const entry = inflightPlan.inflight[0]
  assert.equal(entry.registered, false, "agents.json 缺失 = 零登记事实（registered 由 runtime 锁内投影）")
  assert.ok(entry.modelRef?.provider, "modelRef 从 journal dispatched 快照回填（历史 modelHint 读取时映射）")
  const status2 = await call(["run", "--task", "ro-check"])
  assert.equal(status2.next,undefined);assert.equal(status2.wave.state,"inflight")
  assert.equal(status2.inflight[0].registered,false);assert.equal((await rawPublicTw(["status","--task","ro-check"],{projectRoot})).inflight[0].prompt,undefined)
  assert.equal(status2.receipt.disposition,"STOP")
})

test("旧升档决定卡及原选项只读保留，不能执行旧审批后继续派发", async () => {
  const root = await makeProject(), raw = caller(root), name = "history-escalation"
  await openTask(root, name); await asLegacySemantics(root, name)
  const file = path.join(root, ".team-work/tasks", name, "journal.jsonl"), journal = await readFile(file, "utf8")
  const detail = { decisionId: "old-escalation", reason: "历史升档审批", choices: [{ n: 1, label: "批准升档" }, { n: 2, label: "降档" }] }
  await writeFile(file, journal + JSON.stringify({ seq: journal.trim().split("\n").length + 1, type: "decision-issued", detail }) + "\n")
  const before = await readFile(file, "utf8"), state = await raw(["run", "--task", name])
  assert.equal(state.status, "history-only")
  assert.deepEqual(state.history.find(e => e.type === "decision-issued").detail, detail)
  assert.equal((await raw(["decide", "--task", name, "--decision-id", detail.decisionId, "--choice", "1"])).code, "TASK_HISTORY_ONLY")
  assert.equal((await raw(["dispatch-plan", "--task", name])).code, "TASK_HISTORY_ONLY")
  assert.equal(await readFile(file, "utf8"), before)
})
test("用户完整候选可直接登记，未明确全部候选只能待原卡",async t=>{
 const f=await wholeCandidate(t,"direct-whole",{quote:true});assert.equal(f.plan.contractConfirmed,true);assert.ok(f.plan.ready);assert.equal((await f.log()).filter(e=>e.type==="contract-confirmed").length,1)
 const edit=await f.argv("intent","--replace",JSON.stringify({constraints:["只用脱敏数据"]}));assert.equal(edit.kind,"intent");assert.equal(edit.factsVersion,3);assert.equal(edit.facts.diff.changes.length,1);assert.equal(edit.facts.authority,undefined);assert.equal(edit.facts.missing,undefined)
 const before=await f.log();assert.equal((await f.advance()).stop,"awaiting-user");assert.deepEqual(await f.log(),before);assert.equal((await f.choose(edit)).ok,true);const sent=await f.advance();assert.equal(sent.waves.length,1);assert.ok(sent.waves[0].prompt.includes("只用脱敏数据"))
})
test("直接登记后的有效完整合同损坏拒绝推进，不依赖派生缓存",async t=>{
 const f=await wholeCandidate(t,"damaged-contract",{quote:true}),journal=path.join(f.root,".team-work/tasks",f.name,"journal.jsonl");const rows=await f.log(),confirmed=rows.find(e=>e.type==="contract-confirmed");assert.ok(confirmed);confirmed.detail.snapshot.intent.objective="非批准目标";await writeFile(journal,rows.map(e=>JSON.stringify(e)).join("\n")+"\n");const before=await readFile(journal);assert.equal((await f.advance()).ok,false);assert.deepEqual(await readFile(journal),before)
})
test("旧 fields、access 和双裁决入口同步拒绝且零写入",async t=>{
 const f=await wholeCandidate(t,"retired-arguments"),before=await f.log();for(const args of [["intent","--user-direction",JSON.stringify({quote:"旧原话",fields:{"intent.objective":"变化"}})],["intent","--access","{}"],["review","--key","d1-absent","--technical","accept","--form","ready"]]){assert.equal((await f.argv(...args)).ok,false);assert.deepEqual(await f.log(),before)}
})

test("结构化意图卡原文保持字面数据，重复读/推进及终端入口返回相同事实而不拼装正文", async () => {
  const root = await makeProject()
  const call = caller(root)
  const name = "frozen-intent"
  const raw = "# 原始标题\n~~~~\n1. 不是真的选项\n| 表格 |"
  await call(["open", "--name", name, "--entry", "code-review", "--objective", "核对", "--raw-requirement", raw])
  const signed = await call(["dispatch-plan", "--task", name, "--fixture-plan", "R.md:code-review"])
  assertConfirmationFacts(cardView(signed), "intent")
  assert.equal(cardView(signed).facts.contract.rawRequirement, raw)
  assert.deepEqual(cardView(signed).ledger.choices.map(({n,grant})=>[n,grant]), [[1, "accept-intake"], [2, "revise-intake"], [3, "stop-task"]])
  assert.match(signed.leadRule,/facts.*choices/,"终端与机器共用确认规则");assert.equal(signed.human,undefined)
  const human=signed.leadRule
  for (const text of [raw, cardView(signed).decisionId, "1. 确认开始"]) assert.ok(!human.includes(text), "终端提示不复写结构化卡面：" + text)
  const ledger = path.join(root, ".team-work", "tasks", name, "journal.jsonl")
  const before = await readFile(ledger, "utf8")
  const run = await call(["run", "--task", name])
  assertSameConfirmation(cardView(signed), run)
  assertSameConfirmation(cardView(signed), run.pendingDecisions[0])
  const again = await call(["dispatch-plan", "--task", name, "--json"])
  assertSameConfirmation(cardView(signed), cardView(again))
  assert.equal(again.human, undefined)
  assert.equal(await readFile(ledger, "utf8"), before, "读取和幂等推进不重签、不改日志")
})

test("新版首卡：先准备完整分包，首次推进签一张卡并绑定 ID 与 SHA", async () => {
  const root = await makeProject()
  const raw = caller(root)
  const args = ["--objective", "审查示例模块", "--entry", "code-review", "--raw-requirement", "用户原始需求全文\n第二行", "--replace", JSON.stringify({ constraints: ["约束一"], exclusions: ["排除一"], acceptance: ["验收一"], scopeNotes: ["范围一"] })]
  const opened = await raw(["open", "--name", "intake-a", ...args])
  assert.equal(opened.status, "preparing")
  assert.equal(opened.decisionId, undefined)
  const packages = [
    { id: "draft", writable: ["D.md:code-review"], done: ["完成草稿"], dependsOn: [] },
    { id: "merge", writable: ["M.md:code-review"], done: ["完成汇总"], dependsOn: ["draft"] },
  ]
  const planned = await raw(["plan", "--task", "intake-a", "--packages", JSON.stringify(packages)])
  assert.equal(planned.decisionId, undefined)
  const before = await fixLoadTask(root, "intake-a", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(before.scope.intakeVersion, 4)
  assert.equal(before.journal.filter((event) => event.type === "decision-issued").length, 0)
  const first = await raw(["dispatch-plan", "--task", "intake-a", "--json"])
  assert.equal(first.stop, "awaiting-user")
  assert.equal(first.waves?.length??0,0)
  assertConfirmationFacts(cardView(first),"intent")
  const { contract } = cardView(first).facts
  assert.equal(contract.objective, "审查示例模块")
  assert.deepEqual(fixtureTexts(contract.constraints), ["约束一"])
  assert.deepEqual(fixtureTexts(contract.exclusions), ["排除一"])
  assert.deepEqual(fixtureTexts(contract.acceptance), ["验收一"])
  assert.equal(contract.rawRequirement, "用户原始需求全文\n第二行")
  assert.deepEqual(fixtureTexts(contract.scope), { entry: "代码审查", completion: "完成代码审查后验收", outputs: ["代码审查报告"], outputKinds:["code-review"], notes: ["范围一"] })
  assert.deepEqual(contract.roles.map((entry) => entry.role), ["主责", "独立评审", "技术裁决"])
  assert.deepEqual(contract.roles.map(({ model }) => model), opened.roles.map(({modelRef})=>modelRef.provider+"/"+modelRef.modelName))
  assert.ok(contract.roles.every(({ state, source }) => state === "启用" && source.includes("默认")))
  assert.deepEqual(fixtureTexts(contract.packages), packages.map((pkg) => ({
    id: pkg.id, model: contract.roles[0].model, effort: contract.roles[0].effort,
    writable: pkg.writable.map((spec) => ({path:spec.split(":")[0],kind:"code-review",output:"代码审查报告"})), done: pkg.done, dependsOn: pkg.dependsOn,
  })))
  assert.equal(contract.singleOwner, undefined)
  assert.match(cardView(first).ledger?.intakeFingerprint, /^[a-f0-9]{64}$/)
  assert.deepEqual(cardView(first).facts.gaps, [])
  const issued = (await fixLoadTask(root, "intake-a", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })).journal.find((event) => event.detail?.decisionId === cardView(first).decisionId).detail
  assert.equal(digestValue(issued.intakeSnapshot), cardView(first).ledger?.intakeFingerprint, "展示与完整原始快照的业务摘要独立")
  assert.equal(Object.hasOwn(issued.intakeSnapshot.intent, "expertReview"), false, "默认态省略新键")
  assert.deepEqual(issued.facts,cardView(first).ledger.facts)
  const again = await raw(["dispatch-plan", "--task", "intake-a", "--json"])
  assertSameConfirmation(cardView(first), cardView(again))
  assert.equal((await raw(["decide", "--task", "intake-a", "--choice", "1"])).code, "DECISION_STALE")
  assert.equal((await raw(["decide", "--task", "intake-a", "--choice", "1", "--decision-id", cardView(first).decisionId])).ok, true)
  const d = await raw(["dispatch-plan", "--task", "intake-a", "--json"])
  assert.equal(d.stop, null)
  assert.equal(d.waves[0].package, "draft")
  const after = await fixLoadTask(root, "intake-a", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(after.journal.filter((event) => event.type === "decision-issued" && event.detail.gateId === "intake-approval").length, 1)
  assert.equal(after.decisions[0].intakeVersion, 4)
})

test("首卡中文逐项产出、真实角色来源和特殊字面值；已答与未答问题及补全义务分离", async (t) => {
  const workflow = { ...FIX_WORKFLOW, stages: [{ id: "test", label: "测试", outputs: ["test-code", "test-result", "test-scope", "custom-a", "custom-b"], teamScene: "test" }, { id: "later", label: "后续核对", outputs: [], teamScene: "test" }] }
  const policy = { ...FIX_POLICY, scenes: { test: { core: false, ownerTier: "junior", challengerTier: "senior" } } }
  const root = await makeProject({ workflow, policy })
  t.after(() => rm(root, { recursive: true, force: true }))
  const call = caller(root), name = "rich-facts"
  const rawText = "原始需求\n# 字面标题\n|字段|值|\n1．字面数字\n<示例>\n" + "长说明".repeat(100)
  const gap = { id: "g1", question: "是否含边界样例？", whyItMatters: "影响范围\n第二行", proposedDefault: "待确认" }
  const answered = { id: "g2", question: "采用何种格式？", whyItMatters: "影响测试", proposedDefault: "表格", answer: "纯文本" }
  await call(["open", "--name", name, "--entry", "test", "--objective", "检查结果｜逐项核对", "--raw-requirement", rawText, "--replace", JSON.stringify({ constraints: ["原限制", "多行\n|原值|"], exclusions: ["不改业务"], acceptance: ["核对完成"] }), "--gap", JSON.stringify(gap), "--gap", JSON.stringify(answered), "--expert-stage", "later=require"])
  await call(["roles", "--task", name, "--set", "owner=示例/主模型@vendor-effort", "--set", "challenger=示例/核对模型"])
  const p = [{ id: "check", model: { provider: "示例", modelName: "表格|模型", effort: "high" }, writable: ["tests/样例|目录/:test-code"], done: ["完整\n1．字面完成标准", "第二项"], dependsOn: [] }]
  await call(["plan", "--task", name, "--packages", JSON.stringify(p)])
  const card = cardView((await call(["dispatch-plan", "--task", name])))
  assertConfirmationFacts(card, "intent")
  const {contract,gaps,answeredGaps}=card.facts
  assert.equal(contract.rawRequirement, rawText)
  assert.deepEqual(fixtureTexts(contract.constraints), ["原限制", "多行\n|原值|"])
  assert.deepEqual(contract.scope.outputs, ["测试代码", "测试结果", "测试范围说明", "第 4 项产出暂未配置中文名称", "第 5 项产出暂未配置中文名称"])
  assert.deepEqual(contract.expertReview, { default: "从策略", stages: [{ stage: "后续核对", setting: "要求裁决" }] })
  assert.equal(contract.roles[2].state, "未启用", "本阶段未启用不是未来阶段跳过")
  assert.equal(contract.roles[0].model,"示例/主模型");assert.equal(contract.roles[0].effort,"供应商设置：vendor-effort")
  assert.equal(contract.roles[1].source, "单独指定，来源未核实")
  assert.equal(contract.userNotes,undefined)
  assert.deepEqual(fixtureTexts(contract.packages), [{ id: "check", model: "示例/表格|模型", effort: "高", writable: [{ path:"tests/样例|目录/",kind:"test-code",output:"测试代码" }], done: p[0].done, dependsOn: [] }])
  assert.deepEqual(gaps, [gap])
  assert.deepEqual(answeredGaps, [answered])
  assert.equal(card.facts.missing,undefined);assert.ok(!card.choices.some(c=>c.label==="确认开始"));assert.equal((await call(["dispatch-plan","--task",name])).stop,"awaiting-user")
  const changed = await call(["intent", "--task", name, "--answer-gap", "g1", "--answer", "纳入边界", "--add-gap", JSON.stringify({ id: "g3", question: "新问题", whyItMatters: "影响结果", proposedDefault: "候选" })])
  assert.deepEqual(changed.facts.gaps.map((g) => g.id), ["g3"])
  assert.deepEqual(changed.facts.answeredGaps, [{ ...gap, answer: "纳入边界" }, answered])
  assert.ok(!changed.choices.some(c=>c.label==="确认开始"))
})

test("未知的意图缓存字段不是新协议权威义务", async () => {
  const root = await makeProject(), call = caller(root), name = "unknown-view"
  await openTask(root, name)
  const file = path.join(root, ".team-work/tasks", name, "intent.json")
  const intent = JSON.parse(await readFile(file, "utf8")); intent.scope.additionalFact = { value: "无日志来源的缓存字段" }
  await writeFile(file, JSON.stringify(intent))
  const card = cardView((await call(["dispatch-plan", "--task", name, "--fixture-plan", "R.md:code-review"])))
  assertConfirmationFacts(card, "intent")
  assert.doesNotMatch(JSON.stringify(card.facts), /无日志来源的缓存字段/)
})

test("新版首卡：缺原文或未解析模型不签发可确认卡", async () => {
  const root = await makeProject()
  const raw = caller(root)
  await raw(["open", "--name", "missing-raw", "--objective", "目标", "--entry", "code-review"])
  assert.equal((await raw(["dispatch-plan", "--task", "missing-raw", "--fixture-plan", "A.md:k"])).code, "INTAKE_RAW_REQUIRED")
  let state = await fixLoadTask(root, "missing-raw", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(state.journal.some((event) => event.type === "decision-issued"), false)
  await raw(["intent", "--task", "missing-raw", "--raw-requirement", "补充原文"])
  assert.equal((await raw(["dispatch-plan", "--task", "missing-raw"])).stop, "awaiting-user")
  const saved = process.env.TW_DSH_CONFIG
  try {
    process.env.TW_DSH_CONFIG = JSON.stringify({ entryId: "team-work-dsh", profile: "fixture", tiers: { junior: { provider: "example", model: "small" } } })
    const broken = await makeProject()
    const c = caller(broken)
    await c(["open", "--name", "missing-model", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "原文"])
    const blocked = await c(["dispatch-plan", "--task", "missing-model", "--fixture-plan", "A.md:k"])
    assert.equal(blocked.stop, "blocked")
    assert.equal(cardView(blocked).blockers[0].code, "INTAKE_ROLES_UNRESOLVED")
    state = await fixLoadTask(broken, "missing-model", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
    assert.equal(state.journal.some((event) => event.type === "decision-issued"), false)
  } finally { process.env.TW_DSH_CONFIG = saved }
})

test("包级 ModelRef 物化：显式 model / tier 语法糖 / 复用 roles.owner；tier+model 冲突与缺档拒绝", async () => {
  const root = await makeProject()
  const raw = caller(root)
  await openTask(root, "plan-model-t")
  const explicit = await raw(["plan", "--task", "plan-model-t", "--packages", JSON.stringify([
    { id: "a", writable: ["A.md:k"], done: ["d"], model: { provider: "vendor-a", modelName: "model-a" }, dependsOn: [] },
  ])])
  assert.equal(explicit.packages[0].model.provider, "vendor-a")
  const sugared = await raw(["plan", "--task", "plan-model-t", "--packages", JSON.stringify([
    { id: "a", writable: ["A.md:k"], done: ["d"], model: { provider: "vendor-a", modelName: "model-a" }, dependsOn: [] },
    { id: "b", writable: ["B.md:k"], done: ["d"], tier: "expert", dependsOn: [] },
    { id: "c", writable: ["C.md:k"], done: ["d"], dependsOn: [] },
  ])])
  const byId = Object.fromEntries(sugared.packages.map((pkg) => [pkg.id, pkg.model]))
  assert.equal(byId.b.provider, "cli-expert", "tier 语法糖在 plan 期解析成 ModelRef")
  assert.equal(byId.c.provider, "cli-junior", "未给模型时复用 roles.owner")
  const task = await fixLoadTask(root, "plan-model-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const persisted = JSON.parse(await readFile(path.join(task.root, "packages.json"), "utf8")).items
  assert.equal(persisted.every((pkg) => pkg.model && pkg.tier === undefined), true, "落盘只有 ModelRef，不再持久化 tier")
  const conflict = await raw(["plan", "--task", "plan-model-t", "--packages", JSON.stringify([
    { id: "a", writable: ["A.md:k"], done: ["d"], tier: "senior", model: { provider: "x", modelName: "y" }, dependsOn: [] },
  ])])
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, "PLAN_REJECTED")
  assert.match(conflict.message, /不能同时给 model 与 tier/)
  // 落盘与派发导出一致：两包不同模型按各自 ModelRef 派发。
  const firstCard = cardView((await raw(["dispatch-plan", "--task", "plan-model-t", "--json"])))
  await raw(["decide", "--task", "plan-model-t", "--choice", "1", "--decision-id", firstCard.decisionId])
  const dispatched = await raw(["dispatch-plan", "--task", "plan-model-t", "--json"])
  assert.equal(dispatched.stop, null)
  const waveRefs = Object.fromEntries(dispatched.waves.map((wave) => [wave.package, wave.modelRef]))
  assert.deepEqual(waveRefs.a, { provider: "vendor-a", modelName: "model-a" })
  assert.deepEqual({ ...waveRefs.b, family: undefined }, { provider: "cli-expert", modelName: "cli-expert", family: undefined })
  assert.equal(dispatched.waves.every((wave) => wave.modelSource === "package"), true)
})

// ── 返工终版 §二·D：run 无锁只读快照 ─────────────────────────────────────────────

test("run 无锁只读：锁目录只读时照常返回状态卡、盘上零变化（含锁文件）；卡面标注 journal seq", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "lockfree-t")
  const plan = await call(["dispatch-plan", "--task", "lockfree-t", "--fixture-plan", "R.md:doc"])
  assert.equal(plan.stop, null)

  // 锁目录置只读（模拟 EACCES 环境）：run 必须照常返回（旧实现取任务锁会创建/删除锁文件而失败）
  const locksDir = path.join(root, ".team-work", "tasks", "lockfree-t", "locks")
  await (await import("node:fs/promises")).chmod(locksDir, 0o555)
  try {
    const card = await call(["run", "--task", "lockfree-t"])
    assert.equal(card.ok, true)
    assert.equal(card.status, "working")
    assert.equal(typeof card.journalSeq, "number", "卡面标注所读 journal seq 版本（跨文件尽力一致的对账锚）")
    assert.ok(card.journalSeq >= 1)
    const entries = await (await import("node:fs/promises")).readdir(locksDir)
    assert.deepEqual(entries, [], "run 全程零写入：不创建锁文件")
  } finally {
    await (await import("node:fs/promises")).chmod(locksDir, 0o755)
  }
})

test("init 用户公共规则：测试进程未显式指定目录时不写主目录；出厂模板缺失不阻塞技能装载", async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "tw-init-rules-skip-"))
  const skipped = await tw(["init"], { projectRoot })
  assert.equal(skipped.rules.action, "skipped")
  assert.match(skipped.rules.note, /NODE_TEST_CONTEXT/, "测试进程默认不写用户主目录")
  assert.equal(skipped.ok, true)

  // 隔离包根缺少 team-work/rules：规则项单独报不可用，技能目录照常逐项处理
  const packageRoot = await mkdtemp(path.join(tmpdir(), "tw-init-rules-missing-"))
  for (const folder of ["runtime-v3", "policy", "skills"]) {
    await cp(new URL("../" + folder, import.meta.url), path.join(packageRoot, folder), { recursive: true })
  }
  const { pathToFileURL } = await import("node:url")
  const { tw: isolatedTw } = await import(pathToFileURL(path.join(packageRoot, "runtime-v3/cli.mjs")))
  const userRulesRoot = await mkdtemp(path.join(tmpdir(), "tw-user-rules-missing-"))
  const isolatedProject = await mkdtemp(path.join(tmpdir(), "tw-init-rules-missing-project-"))
  const result = await isolatedTw(["init"], { projectRoot: isolatedProject, userRulesRoot })
  assert.equal(result.rules.action, "unavailable")
  assert.match(result.rules.note, /出厂规则模板不可用/)
  assert.equal(Object.hasOwn(result.rules, "root"), false, "源缺失时不声称已释放")
  for (const key of ["skill", "writingSkill", "reviewSkill", "outputStandard"]) assert.equal(result[key].action, "installed", key + " 不受规则释放失败影响")
})

test("ModelRef 校验：缺字段/未知字段/effort 空串或 none 拒绝；缺省不补空值", async () => {
  const root = await makeProject()
  const raw = caller(root)
  await openTask(root, "mr-t")
  for (const model of [
    { provider: "vendor-a" },
    { provider: "vendor-a", modelName: "" },
    { provider: "vendor-a", modelName: "model-a", extra: true },
    { provider: "vendor-a", modelName: "model-a", effort: "" },
    { provider: "vendor-a", modelName: "model-a", effort: "none" },
  ]) {
    const result = await raw(["plan", "--task", "mr-t", "--packages", JSON.stringify([{ id: "a", writable: ["A.md:k"], done: ["d"], model, dependsOn: [] }])])
    assert.equal(result.ok, false, JSON.stringify(model))
    assert.equal(result.code, "PLAN_REJECTED")
    assert.match(result.message, /model 不合法/)
  }
  for (const value of ["owner=vendor-a/model-a@none", "owner=vendor-a/model-a@"]) {
    const rejected = await raw(["roles", "--task", "mr-t", "--set", value])
    assert.equal(rejected.ok, false, value)
    assert.equal(rejected.code, "MODEL_REF_INVALID")
  }
  const good = await raw(["roles", "--task", "mr-t", "--set", "owner=vendor-a/model-a"])
  assert.equal(good.ok, true)
  const read = await raw(["roles", "--task", "mr-t"])
  assert.equal(Object.hasOwn(roleModel(read,"owner"), "effort"), false, "不设置推理强度 = 省略字段（不补空串）")
})


test("intent 扩展字段：范围/验收进入派单基线；gap 答复可结构化落到 intent.json", async () => {
  const root = await makeProject()
  const raw = caller(root)
  const opened = await raw(["open", "--name", "scope-t", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "合成原文",
    "--replace", JSON.stringify({ scopeNotes: ["只覆盖 A 模块"], acceptance: ["验收一"] }),
    "--gap", JSON.stringify({ id: "g1", question: "是否含 B 模块", whyItMatters: "影响范围", proposedDefault: "不含" })])
  assert.equal(opened.ok, true)
  const card = cardView((await raw(["dispatch-plan", "--task", "scope-t", "--fixture-plan", "R.md:code-review"])))
  assert.deepEqual(fixtureTexts(card.facts.contract.scope.notes), ["只覆盖 A 模块"])
  assert.deepEqual(fixtureTexts(card.facts.contract.acceptance), ["验收一"])
  assert.deepEqual(card.facts.gaps, [{ id: "g1", question: "是否含 B 模块", whyItMatters: "影响范围", proposedDefault: "不含" }])
  assert.deepEqual(card.facts.answeredGaps, [])
  assert.ok(!card.choices.some(c=>c.label==="确认开始"));const answered=await raw(["intent","--task","scope-t","--answer-gap","g1","--answer","不含 B 模块"]);assert.equal(answered.ok,true);const confirmed=cardView(await raw(["dispatch-plan","--task","scope-t"]));assert.ok(confirmed.choices.some(c=>c.label==="确认开始"));await raw(["decide","--task","scope-t","--choice",String(confirmed.choices.find(c=>c.label==="确认开始").n),"--decision-id",confirmed.decisionId])
  const d = await raw(["dispatch-plan", "--task", "scope-t", "--fixture-plan", "R.md:code-review", "--json"])
  assert.equal(d.stop, null)
  const prompt = d.waves[0].prompt
  assert.match(prompt, /范围：/, "派单基线带范围")
  assert.match(prompt, /只覆盖 A 模块/)
  assert.match(prompt, /必达：/, "派单基线带验收")
  const intent = JSON.parse(await readFile(path.join(root, ".team-work", "tasks", "scope-t", "intent.json"), "utf8"))
  assert.equal(intent.gaps.find((gap) => gap.id === "g1")?.answer, "不含 B 模块")
})

test("tw roles --clear 与 --resolve：清除角色后按当前快照重建", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "roles-clear-t")
  const cleared = await call(["roles", "--task", "roles-clear-t", "--clear", "challenger"])
  assert.equal(cleared.ok, true)
  const read = await call(["roles", "--task", "roles-clear-t"])
  assert.equal(roleModel(read,"challenger"), undefined)
  assert.deepEqual(read.unresolved, ["challenger"])
  const resolved = await call(["roles", "--task", "roles-clear-t", "--resolve"])
  assert.equal(roleModel(resolved,"challenger").modelName, "cli-senior")
  assert.deepEqual(resolved.unresolved, [])
})

test("tw gate 只读提示意图确认状态（不改写任务事实）", async () => {
  const root = await makeProject()
  const raw = caller(root)
  await raw(["open", "--name", "gate-intake", "--objective", "o", "--entry", "code-review", "--raw-requirement", "合成原文"])
  const card = cardView((await raw(["dispatch-plan", "--task", "gate-intake", "--fixture-plan", "R.md:code-review"])))
  const before = await readFile(path.join(root, ".team-work/tasks/gate-intake/journal.jsonl"), "utf8")
  const gate1 = await raw(["gate", "--task", "gate-intake"])
  assert.equal(gate1.intake.issued, true)
  assert.equal(gate1.intake.confirmed, false)
  assert.equal(await readFile(path.join(root, ".team-work/tasks/gate-intake/journal.jsonl"), "utf8"), before, "gate 只读零写入")
  await raw(["decide", "--task", "gate-intake", "--choice", "1", "--decision-id", card.decisionId])
  const gate2 = await raw(["gate", "--task", "gate-intake"])
  assert.equal(gate2.intake.confirmed, true)
})


test("新协议初始头残缺不能进入历史或再开单覆盖", async () => {
  const root = await makeProject(), call = caller(root)
  for (const removal of ["missing", "empty"]) {
    const name = "incomplete-" + removal
    const open = ["open", "--name", name, "--objective", "目标", "--entry", "code-review", "--raw-requirement", "完整原文"]
    assert.equal((await call(open)).ok, true)
    const dir = path.join(root, ".team-work/tasks", name)
    const journal = path.join(dir, "journal.jsonl")
    if (removal === "missing") await unlink(journal); else await writeFile(journal, "")
    const before = await governanceFacts(root)
    for (const op of [open, ["run", "--task", name], ["plan", "--task", name, "--writable", "R.md:k"]]) {
      const result = await call(op)
      assert.ok(["TASK_INIT_INCOMPLETE", "STATE_CORRUPT"].includes(result.code), JSON.stringify(result))
    }
    assert.deepEqual(await governanceFacts(root), before)
  }
})

test("新版无产物单 Owner：首卡绑定 none 并在确认后保持空范围", async () => {
  const root = await makeProject()
  const call = caller(root)
  await call(["open", "--name", "empty-solo", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "原文"])
  const card = cardView((await call(["dispatch-plan", "--task", "empty-solo", "--fixture-plan", "none"])))
  assert.deepEqual(card.facts.contract.singleOwner.writable, [{ path: null, output: "不授权写入" }])
  await call(["decide", "--task", "empty-solo", "--choice", "1", "--decision-id", card.decisionId])
  const result = await call(["dispatch-plan", "--task", "empty-solo"])
  assert.equal(result.stop, null)
  const task = await fixLoadTask(root, "empty-solo", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.deepEqual(task.journal.find((event) => event.type === "dispatched").detail.writable, [])
})

test("首卡可写声明严格符合路径:类型，缺冒号不会产生误导确认或派单", async () => {
  const root = await makeProject()
  const call = caller(root)
  await call(["open", "--name", "strict-writable", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "合成原文"])
  for (const entry of ["R.md", ":kind", "R.md:", "../R.md:k", "a//b:k", "a/./b:k", "R.md: "]) {
    const result = await call(["dispatch-plan", "--task", "strict-writable", "--fixture-plan", entry])
    assert.equal(result.code, "DISPATCH_INPUT_REQUIRED", entry)
    const state = await fixLoadTask(root, "strict-writable", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
    assert.equal(state.journal.some((event) => event.type === "decision-issued" || event.type === "dispatched"), false)
  }
  const bad = await call(["plan", "--task", "strict-writable", "--packages", JSON.stringify([{ id: "a", writable: ["R.md"], done: ["完成"], dependsOn: [] }])])
  assert.equal(bad.code, "PLAN_REJECTED")
  const card = cardView((await call(["dispatch-plan", "--task", "strict-writable", "--fixture-plan", "R.md:code-review"])))
  assert.deepEqual(card.facts.contract.singleOwner.writable, [{ path: "R.md", kind:"code-review", output:"代码审查报告" }])
  await call(["decide", "--task", "strict-writable", "--choice", "1", "--decision-id", card.decisionId])
  const plan = await call(["dispatch-plan", "--task", "strict-writable"])
  assert.equal(plan.stop, null)
  const after = await fixLoadTask(root, "strict-writable", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.deepEqual(after.journal.find((event) => event.type === "dispatched").detail.writable, [{ path: "R.md", artifactKind: "code-review" }])
})

test("合同数组删除与新增准确指向变化条目，保留项不误报修改", async () => {
  const root = await makeProject(), call = caller(root), name = "array-diff"
  await openTask(root, name, { extra: ["--replace", JSON.stringify({ constraints: ["删除项", "保留项"] })] })
  await prepareIntake(root, name, ["R.md:code-review"])
  const card = await call(["intent", "--task", name, "--replace", JSON.stringify({ constraints: ["保留项", "新增项"] })])
  assert.ok(card.facts.diff.changes.some(row => row.operation === "移除" && fixtureTexts(row.previous) === "删除项"))
  assert.ok(card.facts.diff.changes.some(row => fixtureTexts(row.current) === "新增项"))
  assert.deepEqual(fixtureTexts(card.facts.contract.constraints), ["保留项", "新增项"])
})

test("确认投影键序归一：语义相同的重排对象保留原卡与 SHA", async () => {
  const root = await makeProject()
  const call = caller(root)
  await call(["open", "--name", "key-order", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "合成原文"])
  const a = [{ id: "a", model: { provider: "example", modelName: "model", effort: "high" }, writable: ["A.md:k"], done: ["完成"], dependsOn: [] }]
  const reordered = [{ dependsOn: [], done: ["完成"], writable: ["A.md:k"], model: { effort: "high", modelName: "model", provider: "example" }, id: "a" }]
  const plan = (items) => call(["plan", "--task", "key-order", "--packages", JSON.stringify(items)])
  await plan(a)
  const first = cardView((await call(["dispatch-plan", "--task", "key-order"])))
  assert.equal((await plan(reordered)).decisionId, undefined)
  const again = cardView((await call(["dispatch-plan", "--task", "key-order"])))
  assert.equal(again.decisionId, first.decisionId)
  assert.equal(again.ledger?.intakeFingerprint, first.ledger?.intakeFingerprint)
})

test("Windows 路径语义：越界及盘符相对声明在首卡和计划前同步拒绝", async () => {
  const root = await makeProject()
  const call = caller(root)
  for (const name of ["windows-solo", "windows-plan", "windows-none"]) {
    await call(["open", "--name", name, "--objective", "目标", "--entry", "code-review", "--raw-requirement", "合成原文"])
  }
  const oldPlan = [{ id: "existing", writable: ["keep.md:code-review"], done: ["完成"], dependsOn: [] }]
  assert.equal((await call(["plan", "--task", "windows-plan", "--packages", JSON.stringify(oldPlan)])).ok, true)
  const planFile = path.join(root, ".team-work", "tasks", "windows-plan", "packages.json")
  const planBefore = await readFile(planFile, "utf8")
  const journalBefore = await readFile(path.join(root, ".team-work", "tasks", "windows-plan", "journal.jsonl"), "utf8")
  const project = "C:\\workspace\\project"
  const cases = ["..\\outside.md", "nested\\..\\..\\outside.md", "C:..\\outside.md", "C:relative.md", "D:relative.md", "\\rooted.md", "\\\\server\\share\\outside.md", "C:\\absolute.md"]
  for (const rel of cases.slice(0, 3)) {
    const resolved = path.win32.resolve(project, rel)
    assert.match(path.win32.relative(project, resolved), /^\.\.\\/, "示例按 Windows 语义确实离开项目：" + rel)
  }
  // 在当前宿主上只替换 path 对象的 Windows 平台判别与绝对路径语义；CLI 和文件操作仍走真实公开接口。
  const nativeSep = path.sep, nativeIsAbsolute = path.isAbsolute, windowsIsAbsolute = path.win32.isAbsolute
  path.sep = "\\"
  path.isAbsolute = windowsIsAbsolute
  try {
    for (const rel of cases) {
      const spec = rel + ":code-review"
      const solo = await call(["dispatch-plan", "--task", "windows-solo", "--fixture-plan", spec])
      assert.equal(solo.code, "DISPATCH_INPUT_REQUIRED", spec + ": " + JSON.stringify(solo))
      const invalid = [{ id: "changed", writable: [spec], done: ["完成"], dependsOn: [] }]
      const planned = await call(["plan", "--task", "windows-plan", "--packages", JSON.stringify(invalid)])
      assert.equal(planned.code, "PLAN_REJECTED", spec + ": " + JSON.stringify(planned))
      assert.equal(await readFile(planFile, "utf8"), planBefore, "无效计划不得覆盖已有计划")
      assert.equal(await readFile(path.join(root, ".team-work", "tasks", "windows-plan", "journal.jsonl"), "utf8"), journalBefore, "拒绝不追加计划或派单事件")
    }
    const state = await fixLoadTask(root, "windows-solo", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
    assert.equal(state.journal.some((event) => event.type === "decision-issued" || event.type === "dispatched"), false)
    const preserved = await call(["dispatch-plan", "--task", "windows-plan"])
    assert.equal(preserved.stop, "awaiting-user", "无效修改后原计划仍可用于首卡")
    assert.equal(cardView(preserved).facts.contract.packages[0].id, "existing")
    assert.deepEqual(cardView(preserved).facts.contract.packages[0].writable, [{ path: "keep.md", kind:"code-review", output:"代码审查报告" }])
    const valid = await call(["dispatch-plan", "--task", "windows-solo", "--fixture-plan", "nested/safe.md:code-review"])
    assert.equal(valid.stop, "awaiting-user", "合法 Windows 相对路径仍可签卡")
    assert.deepEqual(cardView(valid).facts.contract.singleOwner.writable, [{path:"nested/safe.md",kind:"code-review",output:"代码审查报告"}])
    const none = await call(["dispatch-plan", "--task", "windows-none", "--fixture-plan", "none"])
    assert.equal(none.stop, "awaiting-user", "none 无产物语义保持不变")
    assert.deepEqual(cardView(none).facts.contract.singleOwner.writable, [{ path: null, output: "不授权写入" }])
  } finally {
    path.sep = nativeSep
    path.isAbsolute = nativeIsAbsolute
  }
  if (path.sep === "/") {
    await call(["open", "--name", "posix-colon", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "合成原文"])
    const posix = await call(["dispatch-plan", "--task", "posix-colon", "--fixture-plan", "C:relative.md:code-review"])
    assert.equal(posix.stop, "awaiting-user", "POSIX 文件名中的冒号按原有平台语义保留")
    assert.deepEqual(cardView(posix).facts.contract.singleOwner.writable, [{path:"C:relative.md",kind:"code-review",output:"代码审查报告"}])
  }
})

// ── 返工轮 2：§7/§9 旧摘要协议转换（digestValue → sha256-bytes-v1）与非 UTF-8 原始字节回归 ──

// 构造迁移前旧协议任务：dispatched（无 prompt 冻结等新字段）+ 旧报告文件 + 旧 report-accepted 事件
// + 旧 artifacts 索引（digest = digestValue(content)）+ 旧 content 文本快照；磁盘与快照一致。
test("旧文本摘要及增量清单只读：不刷新、不迁移、不覆盖原件，封存必须核停写", async () => {
  const root = await makeProject(), name = "old-artifacts", call = caller(root)
  await openTask(root, name); await asLegacyTask(root, name)
  const dir = path.join(root, ".team-work/tasks", name), file = path.join(dir, "artifacts.json")
  const items = [{ path: "R.md", digest: digestValue("旧文本"), kind: "code-review", reportRef: "legacy-report" }]
  await writeFile(file, JSON.stringify({ items }))
  const before = await governanceFacts(root)
  const read = await call(["run", "--task", name]); assert.equal(read.status, "history-only"); assert.deepEqual(read.artifacts, items)
  for (const op of [["refresh-artifacts", "--reason", "旧材料"], ["migrate"], ["restore","--path","R.md","--confirm","--preview-token","wrong"], ["archive","--confirm","--preview-token","wrong"]]) {
    const refused=await call([op[0],"--task",name,...op.slice(1)]);assert.equal(refused.ok,false);assert.equal(refused.code,op[0]==="archive"?"CONTRACT_UNCONFIRMED":"TASK_HISTORY_ONLY")
  }
  assert.deepEqual(await governanceFacts(root), before, "旧任务全目录字节保持")
})

test("归档：空字节快照可归档且与原始空内容一致", async () => {
  const { root, call } = await archiveSingle("arch-empty-t", Buffer.alloc(0))
  const r = await call(["archive", "--task", "arch-empty-t", "--fixture-confirm"])
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(await readFile(path.join(root, r.archivedTo, "artifacts", "out.bin")), Buffer.alloc(0))
})

test("归档：新快照的算法元数据冲突时拒绝并保留原任务", async () => {
  const { root, call, task } = await archiveSingle("arch-alg-conflict-t", Buffer.from("原字节"))
  const file = path.join(task.root, task.artifacts.items[0].snapshotRef)
  const snapshot = JSON.parse(await readFile(file, "utf8"))
  snapshot.digestAlgorithm = "invalid"
  await writeFile(file, JSON.stringify(snapshot))
  const r = await call(["archive", "--task", "arch-alg-conflict-t", "--fixture-confirm"])
  assert.equal(r.code, "STATE_CORRUPT")
  await assertPathExists(path.join(task.root, "scope.json"))
  await assert.rejects(access(path.join(root, ".team-work", "archive", "arch-alg-conflict-t")))
})

test("journal 边界：无末尾换行的日志仍可原子追加决定与交付事件", async () => {
  {
    const { root, call, card } = await pendingIntakeCard("jd-nl-decide")
    const file = journalOf(root, "jd-nl-decide")
    const raw = (await readFile(file, "utf8")).replace(/\n$/, "")
    await writeFile(file, raw)
    const r = await call(["decide", "--task", "jd-nl-decide", "--decision-id", card.decisionId, "--choice", "1"])
    assert.equal(r.ok, true, JSON.stringify({ ok: r.ok, code: r.code }))
    const after = await readFile(file, "utf8")
    assert.ok(after.startsWith(raw + "\n"), "新事件在完整原行之后追加")
    for (const line of after.trim().split("\n")) assert.ok(JSON.parse(line).type, "每行仍是有效 JSONL")
  }
  {
    const { root, call, key } = await readyOwner("jd-nl-deliver")
    const file = journalOf(root, "jd-nl-deliver")
    const raw = (await readFile(file, "utf8")).replace(/\n$/, "")
    await writeFile(file, raw)
    const r = await call(["deliver", "--task", "jd-nl-deliver", "--key", key, "--outcome", "delivered", "--summary", "完成", "--paths", "R.md"])
    assert.equal(r.accepted, true)
    const after = await readFile(file, "utf8")
    assert.ok(after.startsWith(raw + "\n"))
    for (const line of after.trim().split("\n")) assert.ok(JSON.parse(line).type)
  }
})

test("治理 P0-3：21 命令的未知旗标、游离值、重复单值、缺值与布尔附值均在业务前拒绝；全局根只在选项位消费", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "tw-help-parser-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { COMMAND_SPECS } = await import("../runtime-v3/help/contract.mjs")
  const { parseCommand } = await import("../runtime-v3/help/parse.mjs")
  const call = (argv) => tw(argv, { projectRoot: root, userRulesRoot: null })
  const before = await governanceFacts(root)
  for (const [command, spec] of Object.entries(COMMAND_SPECS)) {
    const bad = [[command,"--bogus","value"],spec.positionals?[command,"orphan","extra"]:[command,"orphan"]]
    const single = Object.entries(spec.flags).find(([, v]) => v.arity === 1 && !v.repeatable && !v.legacyRejected)
    if (single) bad.push([command, "--" + single[0]], [command, "--" + single[0], "a", "--" + single[0], "b"])
    for (const [name, flag] of Object.entries(spec.flags)) if (!flag.arity) bad.push([command, "--" + name, "false"], [command, "--" + name, "--" + name])
    for (const args of bad) {
      const r = await call(args)
      assert.equal(r.code, "USAGE", JSON.stringify(args))
      assert.ok(r.fix && r.issues?.length, JSON.stringify(args))
    }
  }
  assert.deepEqual(await governanceFacts(root), before)
  const parsed = parseCommand(["intent", "--task", "fixture", "--add-gap", "{}", "--add-gap", "{\"question\":\"q\"}", "--answer-gap", "--help", "--answer", "字面 --project-root"])
  assert.equal(parsed.kind, "command")
  assert.deepEqual(parsed.values["add-gap"], ["{}", '{"question":"q"}'])
  assert.equal(parsed.values.answer,"字面 --project-root")
  const cli = new URL("../bin/tw.mjs", import.meta.url).pathname
  const { stdout } = await promisify(execFile)(process.execPath, [cli, "open", "--name", "root-literal", "--objective", "字面根参数测试", "--raw-requirement", "字面 --project-root", "--project-root", root])
  assert.equal(JSON.parse(stdout).ok, true)
  assert.equal(JSON.parse(await readFile(path.join(root, ".team-work/tasks/root-literal/intent.json"), "utf8")).rawRequirement,"字面 --project-root")
})

test("角色已固化时热配置不自动改健康角色；只读坏派生视图仍用已登记事实", async (t) => {
  const root = await makeProject(), call = caller(root), task = "roles-view"
  const config = process.env.TW_DSH_CONFIG
  t.after(() => { process.env.TW_DSH_CONFIG = config; return rm(root, { recursive: true, force: true }) })
  await openTask(root, task)
  const before = (await call(["roles", "--task", task])).roles
  const snapshot = JSON.parse(config); delete snapshot.tiers.expert
  process.env.TW_DSH_CONFIG = JSON.stringify(snapshot)
  const file = path.join(root, ".team-work/tasks", task, "agents.json")
  await writeFile(file, "bad registry")
  assert.deepEqual((await call(["roles", "--task", task])).roles, before)
  assert.equal(await readFile(file, "utf8"), "bad registry")
})

test("治理 P0-6/P2：gap 显式 ID 预占、答复唯一；route 参数检查，撤销只补 reason", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "tw-help-gap-route-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const name = "gap-route", dir = path.join(root, ".team-work/tasks", name)
  const call = (args) => tw(args, { projectRoot: root, userRulesRoot: null })
  const open = ["open", "--name", name, "--objective", "核对问题", "--raw-requirement", "核对问题"]
  const gap = (id, question) => JSON.stringify({ ...(id ? { id } : {}), question })
  assert.equal((await call([...open, "--gap", gap("same", "甲"), "--gap", gap("same", "乙")])).code, "GAP_ID_DUPLICATE")
  assert.equal((await call([...open, "--gap", gap(null, "自动"), "--gap", gap("g1", "显式")])).ok, true)
  const intentFile = path.join(dir, "intent.json")
  const source = JSON.parse(await readFile(intentFile, "utf8"))
  assert.deepEqual(source.gaps.map((x) => x.id), ["g2", "g1"])
  const stable = await governanceFacts(root)
  const intent = ["intent", "--task", name]
  assert.equal((await call([...intent, "--add-gap", gap("g1", "重复")])).code, "GAP_ID_DUPLICATE")
  assert.equal((await call([...intent, "--answer", "孤立答复"])).code, "USAGE")
  assert.equal((await call([...intent, "--answer-gap", "g1", "--answer", " "])).code, "USAGE")
  assert.deepEqual(await governanceFacts(root), stable)
  assert.equal((await call([...intent, "--answer-gap", "g1", "--answer", " 答复原文 "])).ok, true)
  const answered = JSON.parse(await readFile(intentFile, "utf8"))
  assert.equal(answered.gaps.find((x) => x.id === "g1").answer, " 答复原文 ")
  // 路由的原始语义测试已由 keyseal 的显式指定与选择分层用例替代；仍保留参数拒绝。
  const route = ["route", "--task", name, "--route", "e2e"]
  assert.equal((await call([...route, "--decision", "skip", "--basis", " "])).code, "USAGE")
  const revoke = await call(["release-writer", "--task", name, "--key", "d1-fixture", "--revoke"])
  assert.equal(revoke.code, "RELEASE_EVIDENCE_INCOMPLETE")
  assert.equal(revoke.operation, "revoke")
  assert.deepEqual(revoke.missingFields, ["reason"])
  assert.match(revoke.fix, /--reason/)
  assert.doesNotMatch(revoke.fix, /需要.*--quote/)
  assert.equal((await call(["plan", "--task", name, "--packages", "[]", "--blocked-ref", "d1-fixture#v1"])).code, "USAGE")
})

test("治理 P1-10：长 JSON 错误不回显原文，包机械验收保留所有原因，分支 fix 依结构化标签选择", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "tw-help-errors-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const canary = "合成原话不可回显".repeat(500)
  const call = (args) => tw(args, { projectRoot: root, userRulesRoot: null })
  const malformed = await call(["open", "--name", "example", "--objective", "示例", "--user-direction", '{"quote":"' + canary])
  assert.equal(malformed.code, "USAGE")
  assert.equal(malformed.issues[0].flag, "--user-direction")
  assert.doesNotMatch(JSON.stringify(malformed), /合成原话不可回显/)
  await call(["open", "--name", "example", "--objective", "示例"])
  const rejected = await call(["plan", "--task", "example", "--packages", JSON.stringify([{ id: "alpha", writable: [], done: [], model: canary, unexpected: canary }])])
  assert.equal(rejected.code, "PLAN_REJECTED")
  assert.ok(rejected.issues.length >= 4)
  assert.ok(rejected.issues.some((x) => x.path === "packages[0].model" && x.rule === "plan-model"))
  assert.doesNotMatch(JSON.stringify(rejected), /合成原话不可回显/)
  const { renderFailure } = await import("../runtime-v3/help/errors.mjs")
  const { COMMAND_SPECS } = await import("../runtime-v3/help/contract.mjs")
  const commands = Object.fromEntries(Object.entries(COMMAND_SPECS).filter(([,spec]) => spec.group === "recovery-ops").map(([name]) => [name, { summary: "测试", parameterNotes: {}, branchNotes: [], examples: [], notes: [], seeAlso: [] }]))
  const readStaticFn = (file) => {
    if (!file.endsWith("recovery-ops.json")) throw Object.assign(new Error("missing"), { code: "ENOENT" })
    return JSON.stringify({ commands, fixes: { RELEASE_EVIDENCE_INCOMPLETE: [{ when: { operation: "release" }, fix: "解除补真实证据" }, { when: { operation: "revoke", rule: "release-reason" }, fix: "撤销补原因" }] } })
  }
  const rendered = renderFailure({ command: "release-writer", code: "RELEASE_EVIDENCE_INCOMPLETE", operation: "revoke", message: "任意字面错误", issues: [{ rule: "release-reason" }] }, { readStaticFn })
  assert.equal(rendered.fix, "撤销补原因")
})

test("角色账本派生视图缺失或损坏不丢已登记角色", async (t) => {
  const root = await makeProject(), call = caller(root), name = "registry-view"
  t.after(() => rm(root, { recursive: true, force: true }))
  await openTask(root, name)
  const file = path.join(root, ".team-work/tasks", name, "agents.json")
  const before = (await call(["roles", "--task", name])).roles
  await unlink(file)
  assert.deepEqual((await call(["roles", "--task", name])).roles, before)
  await writeFile(file, "null\n")
  assert.deepEqual((await call(["roles", "--task", name])).roles, before)
  assert.equal(await readFile(file, "utf8"), "null\n", "只读不修派生视图")
})