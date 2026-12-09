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

test("生命周期帮助双入口、实际 parser 规格和示例唯一且只读",async t=>{
  const f=await fixture(t),before=await tree(f.projectRoot),root=ok(await f.call(['help']))
  assert.equal(root.complete,true);assert.ok(Buffer.byteLength(JSON.stringify(root))<=1600)
  for(const cmd of ['status','gate'])assert.match(root.commands[cmd],/必填.*--task <名>.*位置/,cmd+' 总览须明示必需任务名及位置写法')
  assert.ok(!JSON.stringify(root).includes('dispatch-abort'));const ids=new Set()
  for(const [command,detail] of Object.entries(commands)){
    const help=ok(await f.call(['help',command]));assert.equal(help.complete,true);assert.deepEqual(await f.call([command,'--help']),help);assert.deepEqual(await f.call([command,'-h']),help)
    assert.equal(help.summary,root.commands[command]);assert.equal(help.usage.includes('tw '+command),true)
    if(command==='open'){
      const note=help.notes.find(x=>x.includes('--replace'));assert.match(note,/acceptance\/constraints\/waivers\/exclusions\/scopeNotes.*字符串数组 string\[\]/)
      const argv=help.examples.find(e=>e.id==='open-example').args,index=argv.indexOf('--replace');assert.ok(index>=0,'开单示例须实际展示整槽数组')
      const replace=JSON.parse(argv[index+1]);assert.ok(Object.keys(replace).length);for(const list of Object.values(replace))assert.ok(Array.isArray(list)&&list.length&&list.every(x=>typeof x==='string'&&x.trim()))
    }
    assert.deepEqual(help.parameters.map(p=>p.flag),Object.entries(COMMAND_SPECS[command].flags).filter(([,x])=>!x.legacyRejected&&!x.internal).map(([k])=>'--'+k))
    for(const example of detail.examples){assert.ok(!ids.has(example.id));ids.add(example.id);assert.equal(parseCommand(example.args,{allowGlobal:false}).kind,'command',example.id)}
    assert.doesNotMatch(JSON.stringify(help),/permissionClaims|--access\b|--user-direction|technical\/form|promptFull/)
  }
  assert.deepEqual(await tree(f.projectRoot),before)
})
test("生命周期短例在实际隔离任务完整执行（准备、意图、原卡、投递、只读状态）",async t=>{
  const f=await fixture(t),ex=(cmd,id)=>commands[cmd].examples.find(e=>!id||e.id===id).args
  const call=async(cmd,id)=>f.call(ex(cmd,id))
  ok(await call('open'));ok(await call('intent'));ok(await call('plan'))
  let card=decisionView(ok(await call('dispatch-plan')),'intent');assert.ok(card);assert.equal(card.factsVersion,3)
  const before=await tree(f.projectRoot);ok(await call('status'));ok(await call('gate'));assert.deepEqual(await tree(f.projectRoot),before)
  const decision=ex('decide').map(a=>a==='dec-example'?card.decisionId:a);ok(await f.call(decision))
  const sent=ok(await call('dispatch-plan'));assert.equal(sent.waves.length,1)
  const journal=JSON.parse('['+(await readFile(path.join(f.projectRoot,'.team-work/tasks/sample/journal.jsonl'),'utf8')).trim().split('\n').join(',')+']');assert.equal(journal.filter(e=>e.type==='dispatched').length,1)
  assert.equal(journal.find(e=>e.type==='dispatched').detail.lease.key,sent.waves[0].key)
})
test("只读状态与门查询如实说明实际阻碍，保持停止及零业务写入", async t => {
  const f=await fixture(t);await open(f,'implementation','--expert-review','skip');await confirm(f,await prepare(f,'--writable','docs/a.md:source'));const [owner]=await nextWave(f,'owner');
  await f.write('docs/a.md','合成原材料');accepted(await f.task('deliver','--key',owner.dispatchKey,'--outcome','delivered','--summary','核验示例','--path','docs/a.md'));await f.write('docs/a.md','合成修订材料');
  const before=await tree(f.projectRoot);
  for(const cmd of ['status','gate']){
    const result=ok(await f.task(cmd)),help=ok(await f.call(['help',cmd]));assert.match(JSON.stringify(result.receipt.blockers),/磁盘内容与登记摘要不一致/);assert.equal(result.receipt.effect,'observed');assert.equal(result.receipt.disposition,'STOP');assert.match(help.summary,/实际(?:原因|阻碍原文)/);assert.match(help.notes.join(' '),/实际阻碍原文.*完整句/);assert.ok(Buffer.byteLength(JSON.stringify(help))<=900);
  }
  assert.deepEqual(await tree(f.projectRoot),before);
})
async function rejectedWithoutWrite(f,argv,code,rule,pattern){const before=await tree(f.projectRoot),r=await f.call(argv);assert.equal(r.ok,false,JSON.stringify(r));assert.equal(r.code,code,JSON.stringify(r));assert.ok(r.issues?.some(x=>x.rule===rule),rule+JSON.stringify(r));assert.ok(r.fix);assert.deepEqual(await tree(f.projectRoot),before);return r}
test("生命周期 L4：开单整槽与 gap、意图答复、roles 模式、run 废弃参数、路由依据的真实拒绝", async (t) => {
  const f = await fixture(t)
  const base = ["open", "--name", name, "--objective", "整理示例"]
  const canary = "合成需求片段".repeat(600)
  const syntax = await rejectedWithoutWrite(f, [...base, "--replace", '{"acceptance":["' + canary + '",}'], "USAGE", "json-syntax", /--replace.*waivers/)
  assert.ok(!JSON.stringify(syntax).includes(canary), "不用完整原始输入纠错")
  await rejectedWithoutWrite(f, [...base, "--replace", '{"waivers":[],"waivers":["旧值"]}'], "USAGE", "replace-duplicate", /重复.*槽/)
  for(const slot of ['acceptance','constraints','waivers','exclusions','scopeNotes'])await rejectedWithoutWrite(f,[...base,'--replace',JSON.stringify({[slot]:'误把条款写成字符串'})],'USAGE','replace-shape')
  await rejectedWithoutWrite(f, [...base, "--constraint", "示例"], "USAGE", "unknown-flag", /不支持|参数|帮助/)
  await rejectedWithoutWrite(f, [...base, "--gap", '{"id":"format","question":"问一"}', "--gap", '{"id":"format","question":"问二"}'], "GAP_ID_DUPLICATE", "gap-duplicate", /唯一 id/)
  ok(await open(f))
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
  assert.match(rejected.fix,/--packages/)
  assert.equal(ok(await f.task("plan","--path","report.md")).changed,true)
})

test("生命周期 L4：决定必须绑定实际卡，非法 amend 与已决异序号不改变事实", async (t) => {
  const f = await fixture(t)
  await open(f)
  const card = await prepare(f, "--writable", "docs/a.md:design")
  const choice = actualChoice(card, (item) => item.label==="确认开始")
  await rejectedWithoutWrite(f, taskArgs("decide", "--choice", choice), "DECISION_STALE", "decision-id", /原被答卡 ID.*原 n/)
  await rejectedWithoutWrite(f, taskArgs("decide", "--decision-id", card.decisionId, "--choice", choice, "--user-quote","合成答复","--amend",'{"objective":"新目标"}'), "USAGE", "decide-amend", /仅实际 human-gate rework/)
  await confirm(f, card)
  const other = actualChoice(card, (item) => item.grant === "revise-intake")
  await rejectedWithoutWrite(f, taskArgs("decide", "--decision-id", card.decisionId, "--choice", other), "DECISION_STALE", "decision-choice", /同 ID 同序号/)
})