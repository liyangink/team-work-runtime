// E2E-B：压轴功能矩阵（runtime 全功能，node:test 全自动）
// 覆盖 F-3（默认配置零配置走通）/F-4（自定义配置生效）/F-6（数据隔离 agents.json 层）/
//       F-9（包级选模不再签升档卡）/F-10（多视角组合审查全流程）/F-11（e2eTemplate 物化）
// F-5/F-7（注入/effort 实机）与 F-12（徽标）留真实 dsh 环境人工/半自动确认（E2E-C）。
import assert from "node:assert/strict"
import { writeFile, mkdir, readFile, access, rm } from "node:fs/promises"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"
import { createHash } from "node:crypto"
import path from "node:path"
import test from "node:test"

import { makeProject, autoCaller, caller, decisionView, fixtureDriveDispatch } from "../support/v3-fixtures.mjs"

const BASE_CONFIG = {
  "entryId": "team-work-dsh",
  "profile": "fixture-profile",
  "tiers": {
    "junior": {
      "provider": "e2e-junior",
      "model": "e2e-junior"
    },
    "senior": {
      "provider": "e2e-senior",
      "model": "e2e-senior"
    },
    "expert": {
      "provider": "e2e-expert",
      "model": "e2e-expert"
    }
  }
}
process.env.TW_DSH_CONFIG = JSON.stringify(BASE_CONFIG)

test("E2E-B F-3：无项目 dsh.json、无插件时，调用快照 tier 配置可完成派发与交付", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await call(["open", "--name", "f3", "--objective", "全流程", "--entry", "code-review"])
  const prepared = await call(["plan", "--task", "f3", "--path", "R.md"])
  assert.equal(prepared.ok, true, JSON.stringify(prepared))
  const plan = await call(["dispatch-plan", "--task", "f3", "--json"])
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.deepEqual(plan.waves[0].writable, [{ path: "R.md", artifactKind: "code-review" }], "唯一产物类型由计划推导，推进使用已批准范围")
  assert.equal(plan.waves[0].modelRef.modelName, "e2e-junior")
  assert.equal(await access(path.join(root, ".team-work", "platform", "dsh.json")).then(() => true, () => false), false)
  await writeFile(path.join(root, "R.md"), "x")
  const dv = await call(["deliver", "--task", "f3", "--key", plan.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--path", "R.md", "--no-checks"])
  assert.equal(dv.accepted, true)
})

test("E2E-B F-9+F-10：多视角包级选模（无需升档审批卡）+ 组合评审收敛", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await call(["open", "--name", "f10", "--objective", "八视角审查 runtime-v3", "--entry", "code-review"])
  // 缩小的多视角夹具：2 个 junior 视角 + 1 个显式 expert 视角 + 汇总包
  const packages = [
    { id: "req-summary", writable: ["review/findings-req.md:code-review"], done: ["需求摘要视角 findings"], dependsOn: [] },
    { id: "types", writable: ["review/findings-types.md:code-review"], done: ["类型不变量视角 findings"], dependsOn: [] },
    { id: "sec-review", writable: ["review/findings-sec.md:code-review"], done: ["缺陷与安全视角 findings"], tier: "expert", dependsOn: [] },
    { id: "summary", writable: ["review/SUMMARY.md:code-review"], done: ["汇总去重归因，出正式报告"], dependsOn: ["req-summary", "types", "sec-review"] },
  ]
  const planned = await call(["plan", "--task", "f10", "--packages", JSON.stringify(packages)])
  assert.equal(planned.ok, true)
  // F-9 反向断言：包级 expert 不再出升档审批卡——逐包模型直接由意图确认卡展示（plan 后已确认）。
  const wave1 = await call(["dispatch-plan", "--task", "f10"])
  assert.equal(wave1.stop, null)
  assert.equal(wave1.waves.length, 3, "三视角并行（汇总包依赖锁）")
  assert.equal(wave1.waves.find((x) => x.package === "sec-review").modelRef.modelName, "e2e-expert", "sec-review 按包级 tier 语法糖用 expert 模型")
  assert.equal(wave1.waves.find((x) => x.package === "req-summary").modelRef.modelName, "e2e-junior", "junior 视角复用 roles.owner")
  // 三视角交付 → 组合评审 → accept → 裁决（core）
  for (const x of wave1.waves) {
    const p = packages.find((item) => item.id === x.package).writable[0].split(":")[0]
    assert.deepEqual(x.writable, [{ path: p, artifactKind: "code-review" }], "派单冻结实际包写界")
    assert.ok(x.prompt.includes(p), "成员派单列出实际可写路径")
    await mkdir(path.dirname(path.join(root, p)), { recursive: true })
    await writeFile(path.join(root, p), "findings for " + x.package)
    const dv = await call(["deliver", "--task", "f10", "--key", x.dispatchKey, "--outcome", "delivered", "--summary", "s", "--path", p, "--no-checks"])
    assert.equal(dv.accepted, true, x.package + " 交付")
  }
  const rv = await call(["dispatch-plan", "--task", "f10"])
  assert.equal(rv.waves[0].scope, "consolidation", "组合评审")
  await call(["review", "--task", "f10", "--key", rv.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "ok"])
  const ve = await call(["dispatch-plan", "--task", "f10"])
  assert.equal(ve.waves[0].role, "expert", "裁决")
  await call(["review", "--task", "f10", "--key", ve.waves[0].dispatchKey, "--verdict", "accept", "--summary","实际组合材料齐备，按已审组合推进"])
  // 汇总包解锁 → 交付 → 评审链 → 完成
  const wave2 = await call(["dispatch-plan", "--task", "f10"])
  assert.equal(wave2.waves.length, 1)
  assert.equal(wave2.waves[0].package, "summary", "汇总包解锁")
  await writeFile(path.join(root, "review/SUMMARY.md"), "汇总")
  await call(["deliver", "--task", "f10", "--key", wave2.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--path", "review/SUMMARY.md", "--no-checks"])
  const rv2 = await call(["dispatch-plan", "--task", "f10"])
  await call(["review", "--task", "f10", "--key", rv2.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "ok"])
  const ve2 = await call(["dispatch-plan", "--task", "f10"])
  await call(["review", "--task", "f10", "--key", ve2.waves[0].dispatchKey, "--verdict", "accept", "--summary","实际组合材料齐备，按已审组合推进"])
  // 直接从 code-review 介入，完成该阶段即可；无需编造 E2E skip。
  const state = await call(["status", "f10"])
  const gate = await call(["gate", "f10"])
  assert.equal(state.stage, "code-review")
  assert.equal(state.receipt.disposition, "STOP", "查询不诱导推进")
  assert.equal(state.next, undefined)
  assert.equal(gate.journalSeq, state.journalSeq, "两次查询不改任务事实")
  assert.equal(gate.transition.kind, "complete", "仅代码审查阶段收尾，不需 E2E 路由")
  const g1 = await call(["dispatch-plan", "--task", "f10"])
  assert.equal(g1.stop, "awaiting-user")
  assert.equal((await call(["decide", "--task", "f10", "--choice", "1","--decision-id",decisionView(g1).decisionId])).ok,true)
  const done = await call(["dispatch-plan", "--task", "f10"])
  assert.equal(done.stop, "completed", "F-10 八视角全流程完成")
  assert.equal(done.status, "completed", "完成卡状态")
})

test("E2E-B F-11：阶段范围准备与 e2eTemplate 两包链（显式 run 路由 → e2e 阶段 → 依赖串行）", async () => {
  const wf = { terminalStages: ["finish"], gates: [], stages: [
    { id: "research", label: "调研", outputs: [], teamScene: "research" },
    { id: "code-review", label: "审查", outputs: ["code-review"], teamScene: "code-review", route: {feature:"e2e",defaultOutcome:"skip-e2e",onExplicit:{run:"run-e2e",skip:"skip-e2e"}} },
    { id: "e2e", label: "端到端", outputs: ["e2e-result"], teamScene: "e2e" },
    { id: "finish", label: "收尾", outputs: [], teamScene: "finish" },
  ], edges: [
    { from: "research", to: "code-review", outcome: "pass" },
    { from: "code-review", to: "e2e", outcome: "run-e2e" },
    { from: "code-review", to: "finish", outcome: "skip-e2e" },
    { from: "e2e", to: "finish", outcome: "pass" },
  ] }
  const pol = { maxAutonomousRounds: 3, scenes: { research: { core: false }, "code-review": { core: false }, e2e: { core: false }, finish: { core: false } }, e2eTemplate: [
    { packageId: "path-design", outputRefs: ["artifact:e2e-design"], dependsOn: [], completionCriteria: ["设计路径"] },
    { packageId: "execution", outputRefs: ["artifact:e2e-result"], dependsOn: ["path-design"], completionCriteria: ["执行留证"] },
  ] }
  const root = await makeProject({ workflow: wf, policy: pol })
  const call = autoCaller(root)
  await call(["open", "--name", "f11", "--objective", "o","--route-requests",JSON.stringify([{stage:"code-review",feature:"e2e",values:["run"]}])])  // 完整工作流中显式指定当前分叉。
  const prepared = await call(["plan", "--task", "f11", "--no-files"])
  assert.equal(prepared.ok, true, JSON.stringify(prepared))
  const r0 = await call(["dispatch-plan", "--task", "f11"])
  assert.equal(r0.stage, "research")
  assert.deepEqual(r0.waves[0].writable, [], "无产物阶段明确空写界")
  assert.equal((await call(["deliver", "--task", "f11", "--key", r0.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "调研", "--no-checks"])).accepted, true)
  const rv0 = await call(["dispatch-plan", "--task", "f11"])
  await call(["review", "--task", "f11", "--key", rv0.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  // 先真实走边，禁止把原阶段范围或尚未批准的新阶段范围当派单写界。
  const advanced = await call(["dispatch-plan", "--task", "f11"])
  assert.equal(advanced.stage, "code-review", JSON.stringify(advanced))
  assert.equal(advanced.code, "DISPATCH_INPUT_REQUIRED")
  assert.deepEqual(advanced.waves, [], "新阶段未准备范围就不派发")
  const reading = await call(["status", "f11"])
  assert.equal(reading.stage, "code-review")
  assert.equal(reading.receipt.disposition, "STOP")
  assert.ok(reading.receipt.blockers.some((blocker) => blocker.code === "DISPATCH_INPUT_REQUIRED"))
  const reviewPlan = await call(["plan", "--task", "f11", "--path", "R.md"])
  assert.equal(reviewPlan.ok, true, JSON.stringify(reviewPlan))
  const d = await call(["dispatch-plan", "--task", "f11"])
  assert.deepEqual(d.waves[0].writable, [{ path: "R.md", artifactKind: "code-review" }])
  await writeFile(path.join(root, "R.md"), "x")
  await call(["deliver", "--task", "f11", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--path", "R.md", "--no-checks"])
  const rv = await call(["dispatch-plan", "--task", "f11"])
  await call(["review", "--task", "f11", "--key", rv.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const waiting=await call(["dispatch-plan","--task","f11"]);assert.equal(waiting.stop,"awaiting-user",JSON.stringify(waiting));assert.equal(waiting.pendingDecisions?.length ?? 0,0,"待落实路线不是决定卡")
  const skip=await call(["route","--task","f11","--route","e2e","--decision","skip","--basis","不符合指定"]);assert.equal(skip.ok,false)
  const route=await call(["route", "--task", "f11", "--route", "e2e", "--decision", "run", "--basis", "适用"]);assert.ok(decisionView(route,"route-choice"),JSON.stringify(route))
  assert.equal((await call(["decide","--task","f11","--decision-id",decisionView(route,"route-choice").decisionId,"--choice","1"])).ok,true)
  // e2eTemplate 在 e2e 阶段首轮派发前物化：确认卡按逐包模型重签一次，确认后真正派发。
  const adv0 = await caller(root)(["dispatch-plan", "--task", "f11"])
  assert.equal(adv0.stop, "awaiting-user", "自动物化触发确认卡重签（列出逐包模型）")
  assert.equal(decisionView(adv0,"intent").facts.contract.packages.length, 2)
  await call(["decide", "--task", "f11", "--choice", "1", "--decision-id", decisionView(adv0,"intent").decisionId])
  const adv = await call(["dispatch-plan", "--task", "f11"])
  assert.equal(adv.stage, "e2e", "D7 run-e2e 边")
  assert.equal(adv.waves.length, 1, "模板物化：首包")
  assert.equal(adv.waves[0].package, "path-design")
  const w1 = adv
  await mkdir(path.join(root, "e2e"), { recursive: true })
  await writeFile(path.join(root, "e2e/e2e-design.md"), "d")
  await call(["deliver", "--task", "f11", "--key", w1.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--path", "e2e/e2e-design.md", "--no-checks"])
  const rv2 = await call(["dispatch-plan", "--task", "f11"])
  await call(["review", "--task", "f11", "--key", rv2.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const w2 = await call(["dispatch-plan", "--task", "f11"])
  assert.equal(w2.waves[0].package, "execution", "依赖解锁第二包")
})

test("E2E-B F-6/F-4：双任务 agent-map 数据隔离 + 调用快照候选池生效", async () => {
  const root = await makeProject()
  process.env.TW_DSH_CONFIG = JSON.stringify({
  "entryId": "team-work-dsh",
  "profile": "fixture-profile",
  "tiers": {
    "junior": [
      {
        "provider": "pool-a",
        "model": "fam-one",
        "family": "one"
      },
      {
        "provider": "pool-b",
        "model": "fam-two",
        "family": "two"
      }
    ],
    "senior": {
      "provider": "pool-senior",
      "model": "sen-m"
    },
    "expert": {
      "provider": "pool-expert",
      "model": "exp-m"
    }
  }
})
  try {
    const call = autoCaller(root)
    const plans = {}
    for (const name of ["iso-a", "iso-b"]) {
      await call(["open", "--name", name, "--objective", "o", "--entry", "code-review"])
      const prepared = await call(["plan", "--task", name, "--path", name + ".md"])
      assert.equal(prepared.ok, true, JSON.stringify(prepared))
      plans[name] = await call(["dispatch-plan", "--task", name, "--json"])
      assert.equal(plans[name].ok, true, JSON.stringify(plans[name]))
      assert.deepEqual(plans[name].waves[0].writable, [{ path: name + ".md", artifactKind: "code-review" }])
    }
    const keyA = plans["iso-a"].waves[0].dispatchKey
    const keyB = plans["iso-b"].waves[0].dispatchKey
    await call(["agent-map", "--task", "iso-a", "--key", keyA, "--agent", "child-A1"])
    await call(["agent-map", "--task", "iso-b", "--key", keyB, "--agent", "child-B1"])
    assert.equal(plans["iso-a"].waves[0].modelRef.modelName, "fam-one", "F-4 调用快照池首选固化进 roles")
    assert.equal(plans["iso-b"].waves[0].modelRef.modelName, "fam-one", "不同任务各自从首选开始（open 期一次解析）")
    const agentsA = JSON.parse(await readFile(path.join(root, ".team-work", "tasks", "iso-a", "agents.json"), "utf8"))
    const agentsB = JSON.parse(await readFile(path.join(root, ".team-work", "tasks", "iso-b", "agents.json"), "utf8"))
    assert.equal(agentsA.modelHints, undefined, "agents.json 收敛纯 mappings")
    assert.equal(agentsB.modelHints, undefined)
    assert.equal(agentsA.mappings[keyA], "child-A1", "F-6 双任务映射各归各任务文件")
    assert.equal(agentsB.mappings[keyB], "child-B1", "F-6 双任务映射各归各任务文件")
    assert.equal(Object.hasOwn(agentsA.mappings, keyB), false, "A 任务文件不含 B 任务映射")
    assert.equal(Object.hasOwn(agentsB.mappings, keyA), false, "B 任务文件不含 A 任务映射")
  } finally {
    process.env.TW_DSH_CONFIG = JSON.stringify(BASE_CONFIG)
  }
})

// W：真实终端进程开单不收接收者；脚本投递器保存实际正文与唯一地址，成员报告仍是 caller-reported。
async function terminalRetireProbe(t, { scenario = "success" } = {}) {
  const root = await makeProject()
  t.after(() => rm(root, { recursive: true, force: true }))
  const exec = promisify(execFile), bin = fileURLToPath(new URL("../../bin/tw.mjs", import.meta.url))
  const name = "terminal-retire", args = (...rest) => ["--task", name, ...rest]
  const raw = async argv => {
    const result=await exec(process.execPath,[bin,...argv],{cwd:root,env:{...process.env,TW_DSH_CONFIG:JSON.stringify(BASE_CONFIG)}}).then(r=>({...r,code:0}),error=>{assert.equal(error.code,1,error.stderr);return error});const value=JSON.parse(result.stdout||result.stderr);assert.equal(result.code===0,value.ok!==false);return value
  }
  const cli=async argv=>{const value=await fixtureDriveDispatch(argv,{invoke:raw});if(argv[0]!=="dispatch-plan"||value.stop!==null||!value.waves?.length)return value;const journal=(await readFile(journalFile,"utf8")).trim().split("\n").map(JSON.parse),waves=[];for(const row of value.waves){const detail=journal.find(e=>e.type==="dispatched"&&e.detail.key===row.key).detail;const delivery=await raw(["dispatch-plan","--task",name,"--emit-delivery",row.key]);assert.equal(delivery.ok,true,JSON.stringify(delivery));assert.equal(delivery.delivery,detail.prompt);assert.equal(createHash("sha256").update(delivery.delivery).digest("hex"),detail.lease.deliveryRef.digest);waves.push({...row,dispatchKey:row.key,prompt:delivery.delivery,promptDigest:detail.lease.deliveryRef.digest})}return {...value,waves}}
  const good = value => { assert.equal(value.ok, true, JSON.stringify(value)); return value }
  const journalFile = path.join(root, ".team-work/tasks", name, "journal.jsonl")
  const journal = async () => (await readFile(journalFile, "utf8")).trim().split("\n").map(JSON.parse)
  const packages = ["a", "b"].map(id => ({ id, writable: [id + ".md:code-review"], done: ["合成交付 " + id], dependsOn: [] }))
  good(await cli(["open", "--name", name, "--objective", "终端部分交付", "--entry", "code-review", "--expert-review", "skip", "--raw-requirement", "合成 Human 审查任务"]))
  good(await cli(["plan", ...args("--packages", JSON.stringify(packages))]))
  const initial = good(await cli(["dispatch-plan", ...args("--json")]))
  assert.equal(initial.pendingDecisions.length, 1)
  const card = initial.pendingDecisions[0]
  const accept = card.choices.find(c => c.label === "确认开始")
  good(await cli(["decide", ...args("--decision-id", card.decisionId, "--choice", String(accept.n))]))
  const wave = good(await cli(["dispatch-plan", ...args("--json")]))
  assert.equal(wave.waves.length, 2, "无需提交接收者参数即可真实开两单")
  const a = wave.waves.find(w => w.package === "a"), b = wave.waves.find(w => w.package === "b")
  const receiver = "original-terminal-a"
  const receiptFile = path.join(root, "terminal-delivery-a.json")
  // 真正交给本地确定接收者的脚本：保存实际收到的正文后写材料；乙完全未转发且没有待送项。
  await exec(process.execPath, ["-e", 'const fs=require("node:fs");const [file,address,key,prompt]=process.argv.slice(1);fs.writeFileSync(file,JSON.stringify({address,key,prompt}));fs.writeFileSync("a.md","合成原材料")', receiptFile, receiver, a.dispatchKey, a.prompt], { cwd: root })
  const receipt = JSON.parse(await readFile(receiptFile, "utf8"))
  assert.deepEqual(receipt, { address: receiver, key: a.dispatchKey, prompt: a.prompt })
  assert.equal(createHash("sha256").update(receipt.prompt).digest("hex"), a.promptDigest)
  const delivered = good(await cli(["deliver", ...args("--key", a.dispatchKey, "--outcome", "delivered", "--summary", "甲真实终端交付", "--path", "a.md", "--no-checks")]))
  assert.equal(delivered.accepted, true)
  const before = await journal()
  const report = before.find(e => e.type === "report-committed" && e.detail.dispatchKey === a.dispatchKey)
  assert.equal(report.detail.authorRefs[0].proof, "caller-reported")
  assert.equal((await cli(["agent-map", ...args("--key", a.dispatchKey, "--agent", receiver)])).status, "reported")
  assert.deepEqual(await journal(), before, "普通 reported 映射仍然只读")
  const reason = "终止原部分交付波"
  const retire = (unmapped, quote = "合成 Human 已核甲的原实际接收地址及乙逐单从未发出，确认终止原波") => cli(["retire", ...args("--wave", a.waveId, "--reason", reason), ...(unmapped?["--user-quote",quote,"--writer-evidence",JSON.stringify(unmapped)]:[])])
  const proofA = { key: a.dispatchKey, agent: receipt.address, basis: "原投递器刚核接收记录中的完整冻结 SHA 及唯一原地址：" + a.promptDigest }
  const proofB = { key: b.dispatchKey, neverSent: true, basis: "本地原投递器未将该 key 转发给任何接收者，也无待送项" }
  const registryFile = path.join(root, ".team-work/tasks", name, "agents.json")
  const assertZeroEffects = async (saved, registry, label) => {
    const actual = await journal()
    for (const type of ["registry-committed", "dispatch-superseded", "key-used"]) {
      assert.deepEqual(actual.filter(e => e.type === type), saved.filter(e => e.type === type), label + "：" + type + " 零增量")
    }
    assert.deepEqual(actual, saved, label + "：权威日志未变")
    assert.deepEqual(await readFile(registryFile), registry, label + "：映射镜像未变")
  }
  const registryBefore = await readFile(registryFile)
  assert.equal(JSON.parse(registryBefore).mappings[a.dispatchKey], undefined, "甲已交但确实尚未登记映射")
  if(scenario==='missing-map-key'){
    const missing=await retire([proofB]);assert.equal(missing.ok,false,JSON.stringify(missing));assert.equal(missing.code,"RETIRE_EVIDENCE_REQUIRED");assert.ok(missing.retireMissing.some(r=>r.key===a.dispatchKey));await assertZeroEffects(before,registryBefore,"缺甲实际原地址证明");return
  }
  if (scenario === "mapping-conflict") {
    const otherAddress = "original-terminal-b", otherReceipt = path.join(root, "terminal-delivery-b.json")
    // 乙亦已实际转发但尚未报告，正常登记其原会话；不能拿乙已有的合法映射补作甲的接收者。
    await exec(process.execPath, ["-e", 'const fs=require("node:fs");const [file,address,key,prompt]=process.argv.slice(1);fs.writeFileSync(file,JSON.stringify({address,key,prompt}))', otherReceipt, otherAddress, b.dispatchKey, b.prompt], { cwd: root })
    assert.deepEqual(JSON.parse(await readFile(otherReceipt, "utf8")), { address: otherAddress, key: b.dispatchKey, prompt: b.prompt })
    good(await cli(["agent-map", ...args("--key", b.dispatchKey, "--agent", otherAddress)]))
    const mappedBefore = await journal(), registryMapped = await readFile(registryFile)
    assert.equal(JSON.parse(registryMapped).mappings[b.dispatchKey], otherAddress)
    assert.equal(JSON.parse(registryMapped).mappings[a.dispatchKey], undefined)
    const collision = await retire([{ ...proofA, agent: otherAddress, basis: "合成错误认领：拟将乙的既有接收地址补作甲的原地址" }], "合成 Human 错认甲接收地址为已登记给乙的会话，申请终止原波")
    assert.equal(collision.ok, false, JSON.stringify(collision))
    assert.equal(collision.code, "AGENT_MAP_CONFLICT", "已有映射的其他包会话不得补作甲的原接收者")
    await assertZeroEffects(mappedBefore, registryMapped, "与已有映射冲突")
    t.diagnostic("真实终端部分交付波：与乙既有映射冲突，映射/退役/钥匙使用增量均为 0。")
    return
  }
  const denied = await retire()
  assert.equal(denied.code, "RETIRE_EVIDENCE_REQUIRED")
  assert.equal((await retire([proofA, { ...proofB, basis: "没有 ACK" }])).ok, false)
  assert.equal((await retire([{ key: a.dispatchKey, neverSent: true, basis: "错误把已交单当未发" }, proofB])).ok, false)
  await assertZeroEffects(before, registryBefore, "缺任一凭据、错误未发声明")
  const retired = good(await retire([proofA, proofB]))
  assert.ok(retired.writerSafety.conflicts.some(w => w.dispatchKey === a.dispatchKey && w.sessionId === receiver))
  assert.ok(retired.writerSafety.undelivered.some(w => w.dispatchKey === b.dispatchKey))
  const after = await journal(), superseded = after.findLast(e => e.type === "dispatch-superseded")
  assert.ok(after.some(e => e.type === "registry-committed" && e.commit.id === superseded.commit.id && e.detail.registry.mappings[a.dispatchKey] === receiver))
  assert.deepEqual(after.filter(e => e.type === "report-committed"), before.filter(e => e.type === "report-committed"), "原材料、作者、版及摘要不变")
  const blocked = await cli(["dispatch-plan", ...args("--json")])
  assert.equal(blocked.waves?.some(w => w.package === "a") ?? false, false, "未核旧写者停写不得重叠派写")
  // 原接收进程已经由 execFile 正常结清，才按原解除流程登记停写。
  good(await cli(["release-writer", ...args("--key", a.dispatchKey, "--quote", "合成 Human 已核原终端接收进程退出且无待写动作", "--reason", "原接收脚本已退出", "--method", "原投递器核正常退出回执")]))
  const resumed = good(await cli(["dispatch-plan", ...args("--json")]))
  assert.ok(resumed.waves.some(w => w.package === "a" && w.dispatchKey !== a.dispatchKey), JSON.stringify(resumed))
}

test("W：真实终端部分交付波退役时原接收者补映射和逐单未发核证同批提交", t => terminalRetireProbe(t))
test("W：真实部分交付波缺原接收地址证明不得补映射或退役", t => terminalRetireProbe(t, { scenario: "missing-map-key" }))
test("W：真实部分交付波与已有映射冲突不得补映射或退役", t => terminalRetireProbe(t, { scenario: "mapping-conflict" }))

// §7 A1/C1/D1：真实 CLI 冷进程，不经 fixtureRefArguments 的文本兼容简写。
test("lease/1 真终端：跨 key 复用 C 消账、原选择回放与冷读证据同一来源", async t => {
  const root = await makeProject(), name = "terminal-ref"
  t.after(() => rm(root, { recursive: true, force: true }))
  const exec = promisify(execFile), bin = fileURLToPath(new URL("../../bin/tw.mjs", import.meta.url))
  const raw = async argv => {
    const result=await exec(process.execPath,[bin,...argv],{cwd:root,env:{...process.env,TW_DSH_CONFIG:JSON.stringify(BASE_CONFIG)}}).then(r=>({...r,code:0}),error=>{assert.equal(error.code,1,error.stderr);return error});const value=JSON.parse(result.stdout||result.stderr);assert.equal(result.code===0,value.ok!==false);return value
  }
  const cli=async argv=>{const value=await fixtureDriveDispatch(argv,{invoke:raw});if(argv[0]!=="dispatch-plan"||value.stop!==null||!value.waves?.length)return value;const journal=(await readFile(journalFile,"utf8")).trim().split("\n").map(JSON.parse),waves=[];for(const row of value.waves){const detail=journal.find(e=>e.type==="dispatched"&&e.detail.key===row.key).detail;const delivery=await raw(["dispatch-plan","--task",name,"--emit-delivery",row.key]);assert.equal(delivery.ok,true,JSON.stringify(delivery));assert.equal(delivery.delivery,detail.prompt);assert.equal(createHash("sha256").update(delivery.delivery).digest("hex"),detail.lease.deliveryRef.digest);waves.push({...row,dispatchKey:row.key,prompt:delivery.delivery,promptDigest:detail.lease.deliveryRef.digest})}return {...value,waves}}
  const good = r => { assert.equal(r.ok, true, JSON.stringify(r)); return r }
  const call = (cmd, ...args) => cli([cmd, "--task", name, ...args])
  const journalFile = path.join(root, ".team-work/tasks", name, "journal.jsonl")
  const ledger = async () => (await readFile(journalFile, "utf8")).trim().split("\n").map(JSON.parse)
  const select = async (card, grant) => {
    const issued = (await ledger()).find(e => e.type === "decision-issued" && e.detail.decisionId === card.decisionId).detail
    assert.deepEqual(card.choices, issued.choices.map(({ n, label, desc }) => ({ n, label, desc })))
    const option = issued.choices.find(c => c.grant === grant)
    assert.ok(option, grant)
    return ["--decision-id", card.decisionId, "--choice", String(option.n)]
  }
  good(await cli(["open", "--name", name, "--objective", "独立的精确检查", "--entry", "code-review", "--expert-review", "skip", "--raw-requirement", "合成验收原文", "--replace", JSON.stringify({ acceptance: ["验证修正"] })]))
  good(await call("plan", "--path", "R.md"))
  const firstCard = decisionView(good(await call("dispatch-plan", "--json")), "intent")
  const firstLog = await ledger()
  assert.equal(firstLog[0].detail.initialScope.intakeVersion, 4)
  const clause = firstCard.facts.contract.acceptance[0]
  assert.deepEqual(clause, { id: "O" + firstLog[0].seq + ".1", text: "验证修正" })
  good(await call("decide", ...await select(firstCard, "accept-intake")))
  const first = good(await call("dispatch-plan", "--json")).waves[0]
  assert.equal(first.role, "owner")
  await writeFile(path.join(root, "R.md"), "原字节")
  const publish = (w, ...checks) => call("deliver", "--key", w.dispatchKey, "--outcome", "delivered", "--summary", "实际观察", "--path", "R.md", ...checks)
  const initial = good(await publish(first, "--fail-check", "new:原检查说明", "--pass-check", "new:另一观察"))
  const failed = initial.checks.find(c => c.result === "fail"), other = initial.checks.find(c => c.result === "pass")
  assert.ok(failed?.failureId && other?.checkId)
  assert.notEqual(failed.checkId, other.checkId)
  const committed = (await ledger()).find(e => e.type === "report-committed" && e.detail.reportId === initial.reportId)
  const row = committed.detail.payload.checks.findIndex(c => c.checkId === failed.checkId) + 1
  assert.equal(failed.checkId, "C" + committed.seq + "." + row)
  assert.equal(failed.failureId, "F" + committed.seq + "." + row)
  const debt = async () => (await call("gate")).failures.map(f => f.failure.failureId??f.failure)
  assert.deepEqual(await debt(), [failed.failureId])
  const repair = good(await call("dispatch-plan", "--json")).waves[0]
  assert.equal(repair.role, "owner")
  assert.notEqual(repair.dispatchKey, first.dispatchKey)
  assert.ok(repair.prompt.includes(failed.checkId) && repair.prompt.includes(failed.failureId), "下一派单冻结实际原 C/F")
  const before = await readFile(journalFile)
  for (const bad of ["原检查说明", "C999999.1"]) assert.equal((await publish(repair, "--pass-check", bad)).ok, false)
  assert.deepEqual(await readFile(journalFile), before)
  await writeFile(path.join(root, "R.md"), "修复后的新字节")
  const observed = JSON.stringify([{ ref: failed.checkId, result: "pass", note: "本轮不同文字的真实说明" }])
  const repaired = good(await publish(repair, "--checks", observed))
  assert.equal(repaired.checks[0].checkId, failed.checkId)
  assert.deepEqual(await debt(), [])
  const repairedLog = await readFile(journalFile)
  const repeat = good(await publish(repair, "--checks", observed))
  assert.equal(repeat.ver, repaired.ver)
  assert.deepEqual(repeat.checks, repaired.checks)
  assert.deepEqual(await readFile(journalFile), repairedLog)
  assert.equal((await call("gate")).passed, false, "编号和 pass 都不是独立审查或人工门")
  const reviewer = good(await call("dispatch-plan", "--json")).waves[0]
  assert.equal(reviewer.role, "challenger")
  good(await call("review", "--key", reviewer.dispatchKey, "--recommendation", "accept", "--summary", "核实际材料与检查"))
  const human = decisionView(good(await call("dispatch-plan", "--json")), "human-gate")
  assert.ok(human)
  const choice = await select(human, "accept-stage")
  good(await call("decide", ...choice))
  const final = await ledger(), seal = final.findLast(e => e.type === "seal-issued")
  const answer = final.find(e => e.type === "decided" && e.detail.decisionId === human.decisionId)
  assert.deepEqual(seal.detail.actualChoice, { decisionId: human.decisionId, n: Number(choice.at(-1)), grant: "accept-stage" })
  assert.equal(answer.commit.id, seal.commit.id)
  assert.equal(Object.hasOwn(answer.detail, "choice"), false)
  assert.equal((await call("decide", ...choice)).replay, true)
  assert.deepEqual(await ledger(), final, "冷进程重放不二次签封或扣权")
  assert.equal((await call("gate")).passed, true)
})

