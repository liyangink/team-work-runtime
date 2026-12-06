import {fixtureTexts} from './support/v3-fixtures.mjs'
import { cardView,decisionView,roleModel } from "./support/v3-fixtures.mjs"
// 生命周期帮助：真实 CLI 入口、原例库、真实卡和受阻引用的独立隔离测试。
import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { fixtureTw as tw } from "./support/v3-fixtures.mjs"
import { COMMAND_SPECS, REASON_TAGS } from "../runtime-v3/help/contract.mjs"
import { loadHelpGroup } from "../runtime-v3/help/content.mjs"
import { parseCommand } from "../runtime-v3/help/parse.mjs"
import { renderFailure } from "../runtime-v3/help/errors.mjs"

const group = loadHelpGroup("lifecycle")
assert.equal(group.complete, true, JSON.stringify(group.diagnostics))
const commands = group.data.commands
const examples = Object.values(commands).flatMap((command) => command.examples)
const name = "demo-task"
const taskArgs = (command, ...args) => [command, "--task", name, ...args]
const sampleConfig = {
  entryId: "team-work-dsh", profile: "fixture-profile",
  tiers: {
    junior: { provider: "sample-provider", model: "sample-junior" },
    senior: { provider: "sample-provider", model: "sample-senior", effort: "medium" },
    expert: { provider: "sample-provider", model: "sample-expert" },
  },
}

// 全部用例不读真实 HOME/宿主配置，也不连接模型。派单事实均生成于每例独立的临时项目。
const savedEnv = Object.fromEntries(["HOME", "USERPROFILE", "TW_DSH_CONFIG", "TW_PROJECT_ROOT"].map((key) => [key, process.env[key]]))
let fakeHome
before(async () => {
  fakeHome = await mkdtemp(path.join(tmpdir(), "tw-help-life-home-"))
  process.env.HOME = fakeHome
  process.env.USERPROFILE = fakeHome
  process.env.TW_DSH_CONFIG = JSON.stringify(sampleConfig)
  delete process.env.TW_PROJECT_ROOT
})
after(async () => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  if (fakeHome) await rm(fakeHome, { recursive: true, force: true })
})

const ok = (result) => {
  assert.equal(result.ok, true, JSON.stringify({ code: result.code, message: result.message, stop: result.stop, card: cardView(result)?.note, fix: result.fix }))
  return result
}
const accepted = (result) => assert.equal(result.accepted, true, JSON.stringify(result))
async function fixture(t) {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "tw-help-life-"))
  t.after(() => rm(projectRoot, { recursive: true, force: true }))
  const call = (argv) => tw(argv, { projectRoot, userRulesRoot: null })
  return {
    projectRoot, call,
    task: (command, ...args) => call(taskArgs(command, ...args)),
    write: async (relative, text) => {
      const target = path.join(projectRoot, relative)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, text)
    },
  }
}

// 一并比较目录存在性与文件原始字节，避免把只读验证降为只看时间戳。
async function tree(root, relative = "") {
  const entries = (await readdir(path.join(root, relative), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
  const rows = []
  for (const entry of entries) {
    const target = path.join(relative, entry.name)
    if (entry.isDirectory()) rows.push([target + "/"], ...await tree(root, target))
    else rows.push([target, createHash("sha256").update(await readFile(path.join(root, target))).digest("hex")])
  }
  return rows
}

function exampleArgs(example, bindings = {}) {
  assert.deepEqual(Object.keys(bindings).sort(), Object.keys(example.bind ?? {}).sort(), example.id + " 必须绑定全部演示凭证，不能猜实际 ID")
  for (const key of Object.keys(bindings)) {
    assert.ok(example.args.includes(key), example.id + " 不存在绑定占位值：" + key)
    assert.equal(typeof bindings[key], "string")
    assert.ok(bindings[key].trim())
  }
  return example.args.map((arg) => Object.hasOwn(bindings, arg) ? bindings[arg] : arg)
}
const execute = (f, example, bindings) => f.call(exampleArgs(example, bindings))
const exampleOf = (id) => {
  const example = examples.find((item) => item.id === id)
  assert.ok(example, "缺例库项 " + id)
  return example
}
async function open(f, entry = "design", ...extra) {
  const result = ok(await f.call(["open", "--name", name, "--objective", "整理示例方案", ...(entry?["--entry",entry]:[]), "--raw-requirement", "请整理示例方案，并保留验证依据。", ...extra]))
  assert.equal(result.status, "preparing")
  return result
}
async function prepare(f, ...args) {
  if(args.length)ok(await f.task("plan",...args));
  const result = ok(await f.task("dispatch-plan"))
  assert.equal(result.stop, "awaiting-user", JSON.stringify(result))
  assert.equal(cardView(result).kind, "intent")
  assert.ok(cardView(result).facts && cardView(result).decisionId)
  assert.deepEqual(result.waves, [])
  return cardView(result)
}
function actualChoice(card, predicate) {
  const choices=card.ledger?card.ledger.choices.filter(predicate).map(choice=>card.choices.find(c=>c.n===choice.n&&c.label===choice.label)).filter(Boolean):card.choices.filter(predicate)
  assert.equal(choices.length, 1, "从实际卡中确定唯一的模拟用户选项")
  return String(choices[0].n)
}
async function confirm(f, card) {
  return ok(await f.task("decide", "--decision-id", card.decisionId, "--choice", actualChoice(card, (choice) => choice.label==="确认开始")))
}
async function nextWave(f, role) {
  const result = ok(await f.task("dispatch-plan", "--json"))
  assert.equal(result.stop, null, JSON.stringify(cardView(result)))
  assert.ok(result.waves.length > 0)
  assert.ok(result.waves.every((item) => item.role === role))
  return result.waves
}
async function converge(f, entry, kind, extra = []) {
  await open(f, entry, ...extra)
  await confirm(f, await prepare(f, "--writable", "docs/a.md:" + kind))
  const [owner] = await nextWave(f, "owner")
  await f.write("docs/a.md", "示例制品及核验依据\n")
  accepted(await f.task("deliver", "--key", owner.dispatchKey, "--outcome", "delivered", "--summary", "完成示例制品", "--paths", "docs/a.md"))
  const [challenger] = await nextWave(f, "challenger")
  accepted(await f.task("review", "--key", challenger.dispatchKey, "--recommendation", "accept", "--summary", "独立核验方案"))
  const [expert] = await nextWave(f, "expert")
  accepted(await f.task("review", "--key", expert.dispatchKey, "--recommendation", "accept", "--summary", "技术核验通过", "--verdict", JSON.stringify({ outcome: "accept", rationale: "核对合成制品", confidence: "high", recommendedAction: "按实际门禁推进" })))
}

// 路由例在一个完整工作流的实际分叉运行；显式阶段入口只验收到该阶段，不询问下一分叉。
async function convergeRoute(f,feature,choice,kind){
  const branch=feature==='spec'?'use-spec':'run-e2e',normal=feature==='spec'?'skip-spec':'skip-e2e'
  const graph={stages:[{id:"research",teamScene:"design",outputs:[kind],route:{feature,defaultOutcome:normal,onExplicit:{run:branch,skip:normal}}},{id:feature,teamScene:feature,outputs:[kind]},{id:"finish",teamScene:"finish",outputs:["delivery-report"]}],edges:[{from:"research",to:feature,outcome:branch},{from:"research",to:"finish",outcome:normal},{from:feature,to:"finish",outcome:"pass"}],terminalStages:["finish"],gates:[]}
  await f.write("workflow/definitions/engineering.json",JSON.stringify(graph))
  await f.write("team-work/policies/default.json",await readFile(new URL("../team-work/policies/default.json",import.meta.url),"utf8"))
  await converge(f,null,kind,["--route-requests",JSON.stringify([{stage:"research",feature,values:[choice]}])])
}

// 恢复例先真实签卡、派发并登记 blocked；从 run 的 blockedPackages 取 ref。
// remove 例让独立 beta 也真实受阻并结束在途。仅 beta 已交付时仍有可评审波，run 不一定展示 blockedPackages。
async function blockTask(f, { single = false, independentBeta = false } = {}) {
  await open(f)
  if (!single) {
    ok(await f.task("plan", "--packages", JSON.stringify([
      { id: "alpha", writable: ["docs/a.md:design"], done: ["完成草稿"], dependsOn: [] },
      { id: "beta", writable: ["docs/b.md:design"], done: ["独立形成方案"], dependsOn: independentBeta ? [] : ["alpha"] },
    ])))
  }
  const card = await prepare(f, ...(single ? ["--writable", "docs/a.md:design"] : []))
  await confirm(f, card)
  const owners = await nextWave(f, "owner")
  const blocked = owners.find((item) => single || item.package === "alpha")
  assert.ok(blocked)
  accepted(await f.task("deliver", "--key", blocked.dispatchKey, "--outcome", "blocked", "--summary", "是否继续草稿工作需用户明确方向"))
  if (independentBeta) {
    const beta = owners.find((item) => item.package === "beta")
    assert.ok(beta)
    accepted(await f.task("deliver", "--key", beta.dispatchKey, "--outcome", "blocked", "--summary", "独立方案的范围仍待明确"))
  }
  const status = ok(await f.task("run"))
  const evidence = status.blockedPackages?.find((item) => item.package === (single ? null : "alpha"))
  assert.ok(evidence, JSON.stringify(status))
  assert.equal(evidence.dispatchKey, blocked.dispatchKey)
  return evidence.ref
}

const scenarios = {
  "E-open": async (f, example) => {
    const result = ok(await execute(f, example))
    assert.equal(result.stage, "design")
    assert.equal(result.status, "preparing")
    assert.equal(result.status,"preparing")
    const card = await prepare(f, "--writable", "docs/a.md:design")
    assert.equal(card.factsVersion, 2)
    assert.deepEqual(card.facts.contract.waivers, [])
    assert.deepEqual(fixtureTexts(card.facts.contract.acceptance), ["方案包含验证办法"])
    assert.equal(card.facts.contract.rawRequirement, "请整理示例方案，只完成设计，方案需包含验证办法。")
  },
  "E-open-default": async (f, example) => {
    // 真实终端每个 argv 独立传入；不走 shell，也不使用真实环境的 projectRoot。
    const bin = fileURLToPath(new URL("../bin/tw.mjs", import.meta.url))
    const { stdout } = await promisify(execFile)(process.execPath, [bin, ...exampleArgs(example)], { cwd: f.projectRoot })
    const result = ok(JSON.parse(stdout))
    assert.equal(result.stage, "research")
    assert.equal(result.status, "preparing")
    assert.match(result.note, /完整工作流/)
  },
  "E-intent": async (f, example) => {
    ok(await execute(f, exampleOf("E-open")))
    const result = ok(await execute(f, example))
    assert.deepEqual(fixtureTexts(result.waivers), ["不要求附表"])
    assert.deepEqual(fixtureTexts(result.acceptance), ["方案包含验证办法"])
    assert.deepEqual(fixtureTexts(result.exclusions), ["不实施"], "豁免不推出新禁令，保留原有效禁止")
    assert.equal(result.gaps.find((gap) => gap.id === "format")?.answer, "不要求附表，仍需包含验证办法。")
  },
  "E-intent-access": async (f, example) => {
    await open(f)
    await confirm(f, await prepare(f, "--writable", "docs/a.md:design"))
    const card = ok(await execute(f, example))
    assert.equal(card.kind,"intent")
    assert.ok(card.facts.permissions.length)
    assert.ok(!card.facts.permissions.some(row=>JSON.stringify(row).includes('"advance"')), "当前拟议集不承诺前进")
    assert.ok(card.choices.some(c=>c.label==="确认开始"),JSON.stringify({choices:card.choices,missing:card.facts.missing,question:card.question}))
    await confirm(f,card)
    const [owner] = await nextWave(f,"owner")
    assert.ok(owner.dispatchKey,"保留的工作权限可正常派发")
  },
  "E-expert": async (f, example) => {
    await open(f)
    ok(await execute(f, example))
    const card = await prepare(f, "--writable", "docs/a.md:design")
    assert.deepEqual(card.facts.contract.expertReview, { default: "要求裁决", stages: [{ stage: "测试", setting: "跳过裁决" }] })
  },
  "E-roles-view": async (f, example) => {
    const initial = await open(f)
    const before = await tree(f.projectRoot)
    const result = ok(await execute(f, example))
    assert.deepEqual(result.roles.map(({role,modelRef})=>({role,modelRef})),initial.roles.map(({role,modelRef})=>({role,modelRef})))
    assert.deepEqual(result.unresolved, [])
    assert.deepEqual(await tree(f.projectRoot), before, "查固化角色零写")
  },
  "E-roles-set": async (f, example) => {
    await open(f)
    const result = ok(await execute(f, example))
    assert.equal(roleModel(result,"owner").provider, "sample-provider")
    assert.equal(roleModel(result,"owner").modelName, "sample-model")
    assert.equal(result.storageChanged, true)
    assert.equal(result.changes[0].role, "owner")
  },
  "E-roles-tier": async (f, example) => {
    await open(f)
    const result = ok(await execute(f, example))
    assert.equal(roleModel(result,"challenger").modelName, "sample-senior")
    assert.equal(roleModel(result,"challenger").effort, "high", "显式 effort 覆盖候选值")
  },
  "E-roles-clear": async (f, example) => {
    await open(f)
    const result = ok(await execute(f, example))
    assert.equal(Object.hasOwn(result.roles, "owner"), false)
    assert.ok(result.unresolved.includes("owner"))
    assert.equal(result.storageChanged, true)
    const models=rows=>rows.map(({role,modelRef})=>({role,modelRef})).sort((a,b)=>a.role.localeCompare(b.role));assert.deepEqual(models(ok(await f.task("roles")).roles),models(result.roles))
  },
  "E-roles-resolve": async (f, example) => {
    const initial = await open(f)
    ok(await execute(f, exampleOf("E-roles-clear")))
    const result = ok(await execute(f, example))
    const models=rows=>rows.map(({role,modelRef})=>({role,modelRef})).sort((a,b)=>a.role.localeCompare(b.role));assert.deepEqual(models(result.roles),models(initial.roles))
    assert.deepEqual(result.unresolved, [])
    assert.equal(result.storageChanged, true)
    const again = ok(await execute(f, example))
    assert.equal(again.storageChanged, false)
    assert.deepEqual(again.changes, [])
  },
  "E-plan": async (f, example) => {
    const initial = await open(f)
    const result = ok(await execute(f, example))
    assert.equal(result.changed, true)
    const [alpha, beta] = result.packages
    assert.equal(alpha.id, "alpha")
    assert.deepEqual(alpha.model, { provider: "sample-provider", modelName: "sample-model", effort: "high" })
    assert.deepEqual(beta.model, roleModel(initial,"owner"))
    assert.deepEqual(beta.dependsOn, ["alpha"])
    const card = await prepare(f)
    assert.equal(card.facts.contract.packages.length, 2)
  },
  "E-plan-tier": async (f, example) => {
    await open(f)
    const result = ok(await execute(f, example))
    assert.equal(result.changed, true)
    assert.equal(result.packages[0].model.modelName, "sample-senior")
    assert.equal(result.packages[0].model.effort, "medium")
  },
  "E-plan-retry": async (f, example) => {
    const ref = await blockTask(f)
    const result = ok(await execute(f, example, { "d1-000001#v1": ref }))
    assert.equal(result.kind, "package-recovery")
    assert.equal(result.status, "awaiting-user")
    assert.equal(result.facts.target, "alpha")
    assert.ok(ok(await f.task("run")).blockedPackages.some((item) => item.ref === ref), "准备恢复不解除原 blocked")
  },
  "E-plan-single": async (f, example) => {
    const ref = await blockTask(f, { single: true })
    const result = ok(await execute(f, example, { "d1-000001#v1": ref }))
    assert.equal(result.kind, "package-recovery")
    assert.equal(result.facts.target, "单 Owner")
    assert.ok(ok(await f.task("run")).blockedPackages.some((item) => item.ref === ref && item.package === null))
  },
  "E-plan-remove": async (f, example) => {
    const ref = await blockTask(f, { independentBeta: true })
    const beta=(await f.task("status")).packages.find(p=>p.id==="beta"),candidate=example.args[example.args.indexOf("--packages")+1];const result=ok(await execute(f,example,{"d1-000001#v1":ref,[candidate]:JSON.stringify([{id:beta.id,writable:beta.writable,done:beta.done.map(r=>({ref:r.id})),dependsOn:beta.dependsOn}])}))
    assert.equal(result.kind, "package-recovery")
    assert.equal(result.facts.effect.planChanges.length, 1)
    assert.equal(result.facts.effect.planChanges[0].id,"alpha")
    const state = ok(await f.task("run"))
    assert.equal(state.pendingDecisions.length,1,"恢复只签发一张资源卡")
    assert.equal(state.pendingDecisions[0].decisionId,result.decisionId)
    assert.ok(state.blockedPackages.some((item) => item.ref === ref), "候选 remove 尚未移出目标")
    assert.ok(state.blockedPackages.some((item) => item.package === "beta"), "另一包的受阻状态也未解除")
  },
  "E-dispatch":async(f,example)=>{
    await open(f);const prepared=ok(await execute(f,example));assert.deepEqual(prepared.selection,["docs/a.md:design"]);assert.equal(prepared.approved,null)
    const card=await prepare(f);assert.match(JSON.stringify(card.facts.contract.singleOwner.writable),/docs\/a.md/)
  },
  "E-dispatch-none":async(f,example)=>{
    await open(f,"research");const prepared=ok(await execute(f,example));assert.deepEqual(prepared.selection,["none"])
    await confirm(f,await prepare(f));const [wave]=await nextWave(f,"owner");assert.deepEqual(wave.writable,[])
  },
  "E-plan-typed":async(f,example)=>{
    await open(f);const prepared=ok(await execute(f,example));assert.deepEqual(prepared.selection,["docs/a.md:design","docs/inventory.json:doc"])
    await confirm(f,await prepare(f));const [wave]=await nextWave(f,"owner");assert.deepEqual(wave.writable,[{path:"docs/a.md",artifactKind:"design"},{path:"docs/inventory.json",artifactKind:"doc"}])
  },
  "E-gate":async(f,example)=>{
    await open(f);const before=await tree(f.projectRoot),r=ok(await execute(f,example));assert.equal(r.passed,false);assert.equal(r.actionPlan,undefined);assert.equal(r.receipt.disposition,"STOP");assert.deepEqual(await tree(f.projectRoot),before)
  },
  "E-dispatch-next": async (f, example) => {
    await open(f)
    await confirm(f, await prepare(f, "--writable", "docs/a.md:design"))
    const result = ok(await execute(f, example))
    assert.equal(result.stop, null)
    assert.equal(result.waves[0].role, "owner")
    assert.ok(result.waves[0].dispatchKey)
    assert.equal(result.waves[0].promptDigest, createHash("sha256").update(result.waves[0].prompt).digest("hex"))
  },
  "E-run": async (f, example) => {
    await open(f)
    const before = await tree(f.projectRoot)
    const result = ok(await execute(f, example))
    assert.equal(result.status, "preparing")
    assert.equal(result.next,undefined);assert.equal(result.receipt.disposition,"STOP")
    assert.equal(result.decisionId,undefined)
    assert.deepEqual(await tree(f.projectRoot), before)
  },
  "E-decide": async (f, example) => {
    await open(f)
    const card = await prepare(f, "--writable", "docs/a.md:design")
    const args = { "dec-fixture-confirm": card.decisionId, "1": actualChoice(card, (choice) => choice.label==="确认开始") }
    const result = ok(await execute(f, example, args))
    assert.equal(result.decisionId, card.decisionId)
    assert.equal(result.receipt.disposition,"STOP")
    const before = await tree(f.projectRoot)
    assert.equal(ok(await execute(f, example, args)).replay, true)
    assert.deepEqual(await tree(f.projectRoot), before, "同 ID 同序号重放零写")
  },
  "E-decide-amend": async (f, example) => {
    await converge(f, "design", "design", ["--expert-review", "require"])
    const waiting = ok(await f.task("dispatch-plan"))
    assert.equal(waiting.stop, "awaiting-user")
    assert.equal(cardView(waiting).kind, "human-gate")
    const card = cardView(waiting)
    const result = ok(await execute(f, example, { "dec-fixture-human": card.decisionId, "2": actualChoice(card, (choice) => choice.label === "rework") }))
    assert.equal(result.choice, "rework")
    assert.equal(result.decisionId, card.decisionId)
    const state = ok(await f.task("run"))
    assert.notEqual(state.status, "completed", "返工不是人工批准")
    // 实际返回的合同准备值可由本次意图查询类修改回执核对，无需读内部状态。
    const intent = ok(await f.task("intent"))
    assert.deepEqual(fixtureTexts(intent.waivers), ["不要求附表"])
    const next = ok(await f.task("dispatch-plan"))
    assert.notEqual(next.stop, "completed")
  },
  "E-route-run": async (f, example) => {
    await convergeRoute(f,"spec","run","spec")
    const waiting = ok(await f.task("dispatch-plan"))
    assert.equal(waiting.stop, "awaiting-user")
    assert.ok(["WAIT_USER","RECOVER"].includes(waiting.receipt.disposition))
    assert.equal(cardView(waiting).decisionId, undefined)
    assert.equal(cardView(waiting).route, "spec")
    const result = ok(await execute(f, example))
    assert.equal(result.kind,"route-choice")
    assert.equal(result.facts.routeSelection.choice,"run")
    assert.equal(result.facts.routeSelection.route,"spec")
    await f.task("decide","--decision-id",result.decisionId,"--choice",actualChoice(result,c=>c.grant==="record-route")).then(ok)
    assert.notEqual(ok(await f.task("run")).next, "route", "无 ID 路由提示的合法出口")
  },
  "E-route-skip": async (f, example) => {
    await convergeRoute(f,"e2e","skip","code-review")
    await f.write("docs/applicability.md", "# 适用性\n## 第2节\n无可运行端到端入口（隔离示例仅为报告）。\n")
    const waiting = ok(await f.task("dispatch-plan"))
    assert.equal(waiting.stop, "awaiting-user")
    assert.ok(["WAIT_USER","RECOVER"].includes(waiting.receipt.disposition))
    assert.equal(cardView(waiting).route, "e2e")
    const result = ok(await execute(f, example))
    assert.equal(result.kind,"route-choice")
    assert.equal(result.facts.routeSelection.choice,"skip")
    assert.equal(result.facts.routeSelection.basis,"docs/applicability.md 第2节说明无可运行端到端入口")
    await f.task("decide","--decision-id",result.decisionId,"--choice",actualChoice(result,c=>c.grant==="record-route")).then(ok)
    const state = ok(await f.task("run"))
    assert.notEqual(state.next, "route")
    assert.notEqual(state.status, "completed", "只登记路由，不替人门完成任务")
  },
}

test("生命周期：八命令两个帮助入口及短选项同源，参数共享文字只展开一次且零写", async (t) => {
  const f = await fixture(t)
  const topics = loadHelpGroup("topics")
  assert.equal(topics.complete, true, JSON.stringify(topics.diagnostics))
  const before = await tree(f.projectRoot)
  const top = ok(await f.call(["help"]))
  const expectedNames = ["open", "intent", "roles", "plan", "dispatch-plan", "decide", "route", "status", "gate"]
  assert.deepEqual(Object.keys(commands).sort(),expectedNames.sort())
  for (const name of expectedNames) {
    const help = ok(await f.call(["help", name]))
    assert.equal(help.complete, true, JSON.stringify(help.diagnostics))
    assert.deepEqual(help.diagnostics, [])
    assert.deepEqual(await f.call([name, "--help"]), help)
    assert.deepEqual(await f.call([name, "-h"]), help)
    assert.equal(help.summary, top.commands[name], name + " 的总览摘要应同源")
    assert.deepEqual(help.examples, commands[name].examples)
    const flags = Object.entries(COMMAND_SPECS[name].flags).filter(([, spec]) => !spec.legacyRejected && !spec.internal)
    assert.deepEqual(help.parameters.map((p) => p.flag), flags.map(([flag]) => "--" + flag))
    for (const parameter of help.parameters) assert.ok(parameter.description.trim(), "缺参数文案 " + name + " " + parameter.flag)
    if (name === "plan") {
      const typed = help.parameters.find(p => p.flag === "--writable").description
      assert.match(typed, /终端 CLI 与原生 tw 均按字面参数传递，不做隐式 trim 或拆分/)
      assert.doesNotMatch(typed, /原生先各自 trim/)
    }
    const text = help.parameters.map((p) => p.description).join("\n")
    const sharedKeys = new Set(flags.flatMap(([, spec]) => spec.shared ?? []))
    for (const key of sharedKeys) assert.equal(text.split(topics.data.shared[key]).length, 2, name + " 应恰好展开一次 " + key)
  }
  assert.deepEqual(await tree(f.projectRoot), before)
})

test("生命周期：活动帮助不得把历史任务或双卡候选当作可执行写入口", async t => {
  const f = await fixture(t)
  const intent = ok(await f.call(["help", "intent"])), decide = ok(await f.call(["help", "decide"]))
  assert.match(intent.branchNotes.join("\n"), /(?:旧任务|历史任务).*只读/)
  const checks = [
    ["intent.branchNotes", intent.branchNotes.join("\n"), /历史任务仅沿用|旧任务仅按策略执行/],
    ["intent.parameters", intent.parameters.map(p => p.description).join("\n"), /仅历史语义任务：追加|旧任务\s*trim/],
    ["decide.parameters", decide.parameters.map(p => p.description).join("\n"), /普通旧卡允许省略|历史语义还可用/],
    ["decide.branchNotes", decide.branchNotes.join("\n"), /候选意图确认不提交候选/],
    ["expert-unprotected.fix", renderFailure({code:"USAGE",command:"intent",message:"合成拒绝",issues:[{rule:"expert-unprotected"}]}).fix, /保留原合同继续其合法流程/],
  ]
  const retired = checks.filter(([,text,pattern]) => pattern.test(text)).map(([label]) => label)
  assert.deepEqual(retired, [], "history-only 旧任务须另名开单重新授权；单卡恢复不得给出退役的候选确认入口")
})

test("生命周期：23 个例库唯一且 JSON 内外形状和冻结参数语法一致", () => {
  assert.equal(examples.length,25)
  assert.deepEqual(examples.map((e) => e.id).sort(), Object.keys(scenarios).sort(), "每个实际帮助例必须有隔离执行场景")
  for (const [command, detail] of Object.entries(commands)) for (const example of detail.examples) {
    const argv = JSON.parse(JSON.stringify(example.args))
    assert.ok(argv.every((arg) => typeof arg === "string"), example.id)
    assert.equal(argv[0], command)
    assert.ok(example.preconditions.length > 0)
    const result = parseCommand(argv, { allowGlobal: false })
    assert.equal(result.kind, "command", JSON.stringify({ example: example.id, result }))
    for (const [flag, spec] of Object.entries(COMMAND_SPECS[command].flags)) {
      if (!spec.type.startsWith("JSON") || !Object.hasOwn(result.values, flag)) continue
      for (const value of spec.repeatable ? result.values[flag] : [result.values[flag]]) {
        const parsed = JSON.parse(value)
        assert.ok(parsed && typeof parsed === "object", example.id + " --" + flag)
        assert.equal(Array.isArray(parsed), spec.type === "JSON array", example.id + " --" + flag)
      }
    }
  }
})

for (const example of examples) test("生命周期例库 " + example.id + "：" + example.preconditions[0], async (t) => {
  const f = await fixture(t)
  // 直接使用公开帮助返回的 argv、前提和 bind，而不是重写一份测试示例。
  const help = ok(await f.call(["help", example.args[0]]))
  assert.equal(help.complete, true, JSON.stringify(help.diagnostics))
  const rendered = help.examples.find((item) => item.id === example.id)
  assert.ok(rendered)
  await scenarios[example.id](f, rendered)
})

test("生命周期 L4：全部静态 fix 匹配键唯一、标签与例库引用可核", () => {
  const seen = new Set()
  for (const [code, entries] of Object.entries(group.data.fixes)) for (const { when, fix, example } of entries) {
    const key = JSON.stringify([code, when.surface ?? null, when.command ?? null, when.rule ?? null, when.operation ?? null])
    assert.ok(!seen.has(key), "重复错误匹配键 " + key)
    seen.add(key)
    assert.ok(!when.command || Object.hasOwn(commands, when.command), key)
    assert.ok(!when.rule || REASON_TAGS.includes(when.rule), key)
    assert.ok(fix.trim())
    if (example) assert.ok(examples.some((item) => item.id === example), "未知例库引用 " + example)
    // 标签本身不附会业务状态；此处仅验证选择器确实采用了组内指定文字。
    const command = when.command ?? (code === "MODEL_REF_INVALID" ? "open" : when.rule === "risk" || when.rule?.startsWith("expert-") ? "intent" : "dispatch-plan")
    const result = renderFailure({ code, command, message: "合成错误", ...(when.rule ? { issues: [{ rule: when.rule }] } : {}), ...(when.operation ? { operation: when.operation } : {}), ...(when.surface ? { surface: when.surface } : {}) })
    if(["status","gate"].includes(when.command)&&["TASK_NOT_FOUND","RUNTIME_ERROR"].includes(code))assert.match(result.fix,/核对任务名称/);else assert.equal(result.fix,fix,key)
    if (example) assert.equal(result.example?.id, example, key)
  }
})

async function rejectedWithoutWrite(f, argv, code, rule, pattern) {
  const before = await tree(f.projectRoot)
  const result = await f.call(argv)
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.code, code)
  if (rule) assert.ok(result.issues?.some((issue) => issue.rule === rule), JSON.stringify(result))
  assert.match(result.fix, pattern)
  assert.deepEqual(await tree(f.projectRoot), before, "拒绝参数或前置条件不改变该夹具的持久事实")
  return result
}

test("生命周期 L4：开单整槽与 gap、意图答复、roles 模式、run 废弃参数、路由依据的真实拒绝", async (t) => {
  const f = await fixture(t)
  const base = ["open", "--name", name, "--objective", "整理示例"]
  const canary = "合成需求片段".repeat(600)
  const syntax = await rejectedWithoutWrite(f, [...base, "--replace", '{"acceptance":["' + canary + '",}'], "USAGE", "json-syntax", /--replace.*waivers/)
  assert.ok(!JSON.stringify(syntax).includes(canary), "不用完整原始输入纠错")
  await rejectedWithoutWrite(f, [...base, "--replace", '{"waivers":[],"waivers":["旧值"]}'], "USAGE", "replace-duplicate", /重复.*槽/)
  await rejectedWithoutWrite(f, [...base, "--constraint", "示例"], "USAGE", "unknown-flag", /不支持|参数|帮助/)
  await rejectedWithoutWrite(f, [...base, "--gap", '{"id":"format","question":"问一"}', "--gap", '{"id":"format","question":"问二"}'], "GAP_ID_DUPLICATE", "gap-duplicate", /唯一 id/)
  ok(await execute(f, exampleOf("E-open")))
  await rejectedWithoutWrite(f, taskArgs("intent", "--answer", "真实答复"), "USAGE", "gap-answer-pair", /--answer-gap.*--answer/)
  await rejectedWithoutWrite(f, taskArgs("roles", "--clear", "owner", "--resolve"), "USAGE", "roles-mode", /单独.*--set\/--clear/)
  await rejectedWithoutWrite(f, taskArgs("roles", "--set", 'owner={"provider":"sample-provider"}'), "USAGE", "roles-assignment", /sample-provider\/sample-model/)
  await rejectedWithoutWrite(f, taskArgs("run", "--writable", "docs/a.md:design"), "USAGE", "unknown-flag", /参数|旗标/)
  await rejectedWithoutWrite(f, taskArgs("route", "--route", "e2e", "--decision", "skip", "--basis", "  "), "USAGE", "route-basis", /非空白.*--basis/)
})

test("生命周期 L4：plan 重叠与 shape 给出不同修法，孤立 blocked-ref 拒绝；合法例可再准备", async (t) => {
  const f = await fixture(t)
  await open(f)
  await rejectedWithoutWrite(f, taskArgs("plan", "--blocked-ref", "d-fixture#v1", "--packages", "[]"), "USAGE", "plan-recovery-mode", /成对/)
  const malformed = [{ id: "alpha", writable: ["docs/:design"], done: [], model: "sample-provider/sample-model" }, { id: "beta", writable: ["docs/a.md:design"], done: ["完成示例"] }]
  const rejected = await rejectedWithoutWrite(f, taskArgs("plan", "--packages", JSON.stringify(malformed)), "PLAN_REJECTED", "plan-overlap", /祖先目录不能重复授权/)
  assert.ok(rejected.issues.some((issue) => issue.rule === "plan-model"))
  assert.ok(rejected.issues.some((issue) => issue.rule === "plan-shape"))
  assert.match(rejected.fix, /model\/tier 二选一/)
  assert.match(rejected.fix, /非空数组/)
  assert.equal(ok(await execute(f, exampleOf("E-plan"))).changed, true)
})

test("生命周期 L4：决定必须绑定实际卡，非法 amend 与已决异序号不改变事实", async (t) => {
  const f = await fixture(t)
  await open(f)
  const card = await prepare(f, "--writable", "docs/a.md:design")
  const choice = actualChoice(card, (item) => item.label==="确认开始")
  await rejectedWithoutWrite(f, taskArgs("decide", "--choice", choice), "DECISION_STALE", "decision-id", /原被答卡 ID.*原 n/)
  await rejectedWithoutWrite(f, taskArgs("decide", "--decision-id", card.decisionId, "--choice", choice, "--user-direction", '{"quote":"合成答复","fields":{},"amend":{"objective":"新目标"}}'), "USAGE", "decide-amend", /仅实际 human-gate rework/)
  await confirm(f, card)
  const other = actualChoice(card, (item) => item.grant === "revise-intake")
  await rejectedWithoutWrite(f, taskArgs("decide", "--decision-id", card.decisionId, "--choice", other), "DECISION_STALE", "decision-choice", /同 ID 同序号/)
})