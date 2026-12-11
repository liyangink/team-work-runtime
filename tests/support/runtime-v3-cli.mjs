import {fixtureTexts,rawPublicTw} from "./v3-fixtures.mjs"
import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// runtime-v3 CLI 全链路：code-review 介入 → Owner → Challenger → Expert → 人工门 accept → completed → archive
// 规约映射：DoD #4 的工具序列彩排（无真实模型）、E2E-14 终态幂等、I7 静止、§5.2 归档

import test from "node:test"
import assert from "assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, writeFile, readFile, readdir, stat, access, cp, unlink, rm, chmod, realpath } from "node:fs/promises"
import { readFileSync } from "node:fs"
import { digestValue } from "../../runtime-v3/domain/digests.mjs"
import fsPromises from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

import { fixtureTw as tw } from "./v3-fixtures.mjs"
import { artifactsFingerprint } from "../../runtime-v3/gate.mjs"

// 用户公共规则隔离：把 HOME 指到临时目录，派单只读该目录下的 ~/.team-work/rules，
// 不读开发机上的真实用户规则（否则断言会随本机自定义漂移）。
process.env.HOME = await mkdtemp(path.join(tmpdir(), "tw-cli-home-"))

// dispatch-plan 在派发点校验调用快照；本文件自带完整三档。
process.env.TW_DSH_CONFIG = JSON.stringify({
  "entryId": "team-work-dsh",
  "profile": "fixture-profile",
  "tiers": {
    "junior": {
      "provider": "cli-junior",
      "model": "cli-junior"
    },
    "senior": {
      "provider": "cli-senior",
      "model": "cli-senior"
    },
    "expert": {
      "provider": "cli-expert",
      "model": "cli-expert"
    }
  }
})

// ── 批 D：删除升档审批的反向断言与旧卡收口；批 B/C：意图确认门与换模型确认 ──

import { makeProject, autoCaller, caller, openTask, asLegacyTask, asLegacySemantics, prepareIntake, FIX_WORKFLOW, FIX_POLICY } from "./v3-fixtures.mjs"

// 追加任意 journal 事件（旧协议迁移用例构造历史事实；seq 自现有事实推导）
async function assertPathExists(target, message) {
  await access(target).then(() => true, () => assert.fail(message ?? ("路径不存在：" + target)))
}

async function appendEvents(root, name, events) {
  const file = path.join(root, ".team-work", "tasks", name, "journal.jsonl")
  const journal = await readFile(file, "utf8")
  let seq = journal.trim().split("\n").filter((l) => l.trim()).length
  const stamp = new Date().toISOString()
  await writeFile(file, journal + events.map((e) => JSON.stringify({ seq: ++seq, at: stamp, ...e })).join("\n") + "\n", "utf8")
}
import { loadTask as fixLoadTask } from "../../runtime-v3/store.mjs"

// 退役 fields 认领 DSL 不再构造权限。以下真实 CLI 同时验证完整候选/人授、实际模型、
// 未确认的提案、同一原人门的修订以及旧语法拒绝；没有权限表替测试造授权。
async function wholeCandidate(t,name,{expert="skip",quote=false}={}){
 const root=await makeProject(),call=caller(root),argv=(cmd,...rest)=>call([cmd,"--task",name,...rest]);t.after(()=>rm(root,{recursive:true,force:true}));
 const log=async()=>JSON.parse('['+(await readFile(path.join(root,".team-work/tasks",name,"journal.jsonl"),"utf8")).trim().split("\n").join(',')+']')
 const opened=await call(["open","--name",name,"--objective","核对当前完整报告","--entry","code-review","--raw-requirement","核对当前完整报告，限 R.md；独立验收。","--expert-review",expert]);assert.equal(opened.ok,true,JSON.stringify(opened))
 const plan=await argv("plan","--path","R.md",...(quote?["--user-quote","已看完整实际候选，确认报告范围、独审、模型和当前全部条件。"]:[]));assert.equal(plan.ok,true,JSON.stringify(plan))
 const choose=async(card,grant="accept-intake",...rest)=>{const issued=(await log()).find(e=>e.type==="decision-issued"&&e.detail.decisionId===card.decisionId).detail,pick=issued.choices.find(c=>c.grant===grant);assert.ok(pick);assert.ok(card.choices.some(c=>c.n===pick.n));return argv("decide","--decision-id",card.decisionId,"--choice",String(pick.n),...rest)}
 const prepare=async()=>{const next=await argv("dispatch-plan");return decisionView(next,"intent")??next};const advance=()=>argv("dispatch-plan")
 return {root,call,argv,log,choose,prepare,advance,plan,name}
}

// 核对签发事实与凭证，而不是 Runtime 曾生成的 Markdown 排版。动态 readiness/阻碍可以随重验改变。
function assertConfirmationFacts(card, kind, version = 3) {
  assert.equal(card.kind, kind)
  assert.equal(card.factsVersion, version)
  assert.ok(card.decisionId)
  assert.match(card.facts.title, /[\u4e00-\u9fff]/)
  if (kind === "intent") assert.match(card.facts.stage, /[\u4e00-\u9fff]/)
  else assert.ok(card.facts.stage, "资源卡列实际阶段 ID")
  for (const field of ["question", "template", "intake", "intakeSnapshot", "refresh", "proposed", "recovery", "type"]) assert.equal(Object.hasOwn(card, field), false, "新卡不得返回旧正文或重复原快照：" + field)
  assert.ok(card.ledger?.binding||card.ledger?.resourceBinding||card.ledger?.refresh)
  assert.ok(card.choices.length)
  assert.equal(new Set(card.choices.map(({ n }) => n)).size, card.choices.length)
  assert.ok(card.choices.every(({n,label,desc,grant})=>Number.isInteger(n)&&n>0&&label&&desc&&grant===undefined))
}

function assertSameConfirmation(signed, projected) {
  for (const key of ["kind", "decisionId", "factsVersion", "facts", "choices", "binding", "intakeFingerprint"]) assert.deepEqual(projected[key], signed[key], "同一 ID 的签发字段必须原样投影：" + key)
}


// init 的用户公共规则释放：与技能目录装载独立，按文件摘要增量同步并保护用户修改。
const USER_RULES_SOURCE = new URL("../../team-work/rules/", import.meta.url)
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex")
const exists = (file) => access(file).then(() => true, () => false)

// F-10：换模型卡回滚必须提交完整包计划，视图损坏及提交失败均可恢复。
async function preparePackageRollback(name, includeSecond = false) {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, name)
  const a = { id: "a", writable: ["A.md:code-review"], done: ["完成"], dependsOn: [] }
  const b = { id: "b", writable: ["B.md:code-review"], done: ["保留"], dependsOn: [] }
  const packages = includeSecond ? [a, b] : [a]
  assert.equal((await call(["plan", "--task", name, "--packages", JSON.stringify(packages)])).ok, true)
  const first = await call(["dispatch-plan", "--task", name])
  const firstA = first.waves.find((wave) => wave.package === "a")
  assert.equal((await call(["agent-map", "--task", name, "--key", firstA.dispatchKey, "--agent", "child-a"])).ok, true)
  for (const wave of first.waves) {
    const file = wave.package.toUpperCase() + ".md"
    await writeFile(path.join(root, file), "初次交付 " + wave.package)
    const receipt = await call(["deliver", "--task", name, "--key", wave.dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", file])
    assert.equal(receipt.accepted, true, JSON.stringify(receipt))
  }
  const review = await call(["dispatch-plan", "--task", name])
  const result = await call(["review", "--task", name, "--key", review.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需要修改", "--findings", JSON.stringify([{ severity: "risk", statement: "需要修改", disposition: "must-fix", scope: { kind: "all-covered" } }])])
  assert.equal(result.accepted, true, JSON.stringify(result))
  const changed = [{ ...a, model: { provider: "example", modelName: "new-model" } }, ...(includeSecond ? [b] : [])]
  assert.equal((await call(["plan", "--task", name, "--packages", JSON.stringify(changed)])).ok, true)
  const fresh = await call(["dispatch-plan", "--task", name])
  assert.equal(cardView(fresh).requiresFreshSession.target, "package")
  return { root, call, fresh }
}

// ── 返工轮 2 收编：cmdArchive bytes-v1 归档回归（源自 runtime-v3/.validation-d31-PQXzvW1B/regression.mjs，
//    运行时负责人提供的 12 项验证用例；合入保持断言语义不变，归一命名与消息） ──

async function archiveSingle(name, bytes) {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, name)
  const wave = (await call(["dispatch-plan", "--task", name, "--fixture-plan", "out.bin:code-review"])).waves[0]
  await writeFile(path.join(root, "out.bin"), bytes)
  const r = await call(["deliver", "--task", name, "--key", wave.dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", "out.bin"])
  assert.equal(r.accepted, true, JSON.stringify(r))
  return { root, call, task: await fixLoadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY }) }
}

async function archivePair(name, { payloads = null } = {}) {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, name)
  const packages = [
    { id: "a", writable: ["a/:code-review"], done: ["a"], dependsOn: [] },
    { id: "b", writable: ["b/:code-review"], done: ["b"], dependsOn: [] },
  ]
  assert.equal((await call(["plan", "--task", name, "--packages", JSON.stringify(packages)])).ok, true)
  const waves = (await call(["dispatch-plan", "--task", name])).waves
  for (const w of waves) {
    const text = payloads?.[w.package] ?? (w.package === "a" ? "甲快照" : "乙快照")
    await mkdir(path.join(root, w.package), { recursive: true })
    await writeFile(path.join(root, w.package, "index.js"), text)
    const r = await call(["deliver", "--task", name, "--key", w.dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", w.package + "/index.js"])
    assert.equal(r.accepted, true, JSON.stringify(r))
  }
  const task = await fixLoadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  return { root, call, task }
}

// ── journal 读错/空/损坏的入口级故障注入 ──
// 源自 runtime-v3/.validation-d34-Utr3ZzES/regression.mjs（运行时负责人 28 项验证，合入保持断言语义不变）。

// 按调用栈位置注入指定文件的读取故障（fs.promises.readFile 补丁 + syncBuiltinESMExports 刷新绑定）。
import { syncBuiltinESMExports } from "node:module"
import nodeFs from "node:fs"
import { unlink as unlinkFile } from "node:fs/promises"
import { digestBytes } from "../../runtime-v3/domain/digests.mjs"

const journalOf = (root, name) => path.join(root, ".team-work", "tasks", name, "journal.jsonl")

async function injectJournalRead(root, name, at, code, action) {
  const target = path.resolve(journalOf(root, name))
  const original = nodeFs.promises.readFile
  let injected = 0
  nodeFs.promises.readFile = async (...args) => {
    if (typeof args[0] === "string" && path.resolve(args[0]) === target && !injected && (new Error().stack ?? "").includes(at)) {
      injected += 1
      const error = new Error("注入 " + code + " 到 " + at); error.code = code; throw error
    }
    return original(...args)
  }
  syncBuiltinESMExports()
  let result
  try { result = await action() } finally { nodeFs.promises.readFile = original; syncBuiltinESMExports() }
  assert.equal(injected, 1, "必须在 " + at + " 实际触发指定文件读取故障")
  return result
}

async function replaceJournalRead(root, name, at, replacement, action) {
  const target = path.resolve(journalOf(root, name))
  const original = nodeFs.promises.readFile
  let injected = 0
  nodeFs.promises.readFile = async (...args) => {
    if (typeof args[0] === "string" && path.resolve(args[0]) === target && !injected && (new Error().stack ?? "").includes(at)) {
      injected += 1
      return replacement
    }
    return original(...args)
  }
  syncBuiltinESMExports()
  let result
  try { result = await action() } finally { nodeFs.promises.readFile = original; syncBuiltinESMExports() }
  assert.equal(injected, 1, "必须在 " + at + " 实际触发损坏数据注入")
  return result
}

async function readyOwner(name) {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, name)
  const p = await call(["dispatch-plan", "--task", name, "--fixture-plan", "R.md:code-review"])
  assert.ok(p.waves?.[0], JSON.stringify(p))
  await writeFile(path.join(root, "R.md"), "原内容")
  return { root, call, key: p.waves[0].dispatchKey }
}

async function pendingIntakeCard(name) {
  const root = await makeProject()
  const call = caller(root)
  await openTask(root, name)
  const p = await call(["dispatch-plan", "--task", name, "--fixture-plan", "R.md:code-review"])
  assert.equal(p.stop, "awaiting-user", JSON.stringify(p))
  return { root, call, card: cardView(p) }
}

// 仅用于合成项目的零写入及失败回滚对照：记录树形和每个文件的原始字节摘要。
async function governanceFacts(root) {
  const result = {}
  const walk = async (dir, prefix = "") => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const relative = prefix + entry.name
      if (entry.isDirectory()) { result[relative + "/"] = "dir"; await walk(path.join(dir, entry.name), relative + "/") }
      else result[relative] = createHash("sha256").update(await readFile(path.join(dir, entry.name))).digest("hex")
    }
  }
  await walk(root)
  return result
}
export { FIX_POLICY, FIX_WORKFLOW, USER_RULES_SOURCE, access, appendEvents, archivePair, archiveSingle, artifactsFingerprint, asLegacySemantics, asLegacyTask, assert, assertConfirmationFacts, assertPathExists, assertSameConfirmation, autoCaller, caller, cardView, chmod, cp, createHash, decisionView, digestBytes, digestValue, execFile, exists, fixLoadTask, fixtureTexts, fsPromises, governanceFacts, injectJournalRead, journalOf, makeProject, mkdir, mkdtemp, nodeFs, openTask, path, pendingIntakeCard, prepareIntake, preparePackageRollback, promisify, rawPublicTw, readFile, readFileSync, readdir, readyOwner, realpath, replaceJournalRead, rm, roleModel, sha256, stat, syncBuiltinESMExports, test, tmpdir, tw, unlink, unlinkFile, wholeCandidate, writeFile }
