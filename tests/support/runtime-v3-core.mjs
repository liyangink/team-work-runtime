import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// 核心回归：策略和路径等纯函数，以及 lease/1 实际签发、收单、波次和门禁。
// 规约映射：§2 I5/I6/I7、§3 E2E-14；批准设计 §8（技术就绪与签封分开）、§11（历史只读）。

import test, { after } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { reportOrderComparator, scenePolicy, resolveExpertRequired } from "../../runtime-v3/waves.mjs"
import { artifactsFingerprint, artifactFingerprints } from "../../runtime-v3/gate.mjs"
import { writablePathsOverlap } from "../../runtime-v3/domain/writable.mjs"
import { loadTask } from "../../runtime-v3/store.mjs"
import { makeProject, caller, autoCaller, openTask, asLegacyTask, FIX_WORKFLOW, FIX_POLICY } from "./v3-fixtures.mjs"

const home = await mkdtemp(path.join(tmpdir(), "tw-core-home-"))
process.env.HOME = home
after(() => rm(home, { recursive: true, force: true }))
const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../")
const workflow = JSON.parse(await readFile(path.join(here, "../workflow/definitions/engineering.json"), "utf8"))
const policy = JSON.parse(await readFile(path.join(here, "../team-work/policies/default.json"), "utf8"))
const all = { kind: "all-covered" }
const targets = (...ids) => ({ kind: "packages", ids })
const pkg = (id, dependsOn = []) => ({ id, writable: [id + ".md:code-review"], done: ["核对本包材料"], dependsOn })

// 实际用户选择首张意图卡后才派发；其后的验收卡、额度卡由各用例显式答复。
// 不用旧式指纹、report-accepted 种子或手工补授权冒充当前可执行门。
async function fixture(t, name, { expertReview, access, graph = FIX_WORKFLOW, teamPolicy = FIX_POLICY, entry = "code-review" } = {}) {
  const root = await makeProject({ workflow: graph, policy: teamPolicy })
  t.after(() => rm(root, { recursive: true, force: true }))
  const raw = caller(root), automatic = autoCaller(root), taskArgs = ["--task", name]
  const call = (command, ...args) => raw([command, ...taskArgs, ...args])
  const advance = (...args) => automatic(["dispatch-plan", ...taskArgs, ...args])
  const choose = (card, choice = card.choices[0].n) => call("decide", "--decision-id", card.decisionId, "--choice", String(choice))
  const plan = items => call("plan", "--packages", JSON.stringify(items))
  const state = () => loadTask(root, name, { workflow: graph, policy: teamPolicy })
  const gate = () => call("gate")
  const run = () => call("run")
  const deliver = async (wave, file, text, checks = []) => {
    await writeFile(path.join(root, file), text, "utf8")
    const receipt = await call("deliver", "--key", wave.dispatchKey, "--outcome", "delivered", "--summary", "本次材料", "--paths", file, "--checks", JSON.stringify(checks))
    assert.equal(receipt.accepted, true, JSON.stringify(receipt))
    return receipt
  }
  const review = async (wave, { recommendation = "accept", outcome = recommendation, scope = all, summary = "独立核验" } = {}) => {
    const extra = recommendation === "rework" || outcome === "rework"
      ? ["--findings", JSON.stringify([{ severity: "risk", statement: "核对后需要修订", disposition: "must-fix", scope }])] : []
    const selector=wave.role==="expert"?["--verdict",outcome]:["--recommendation",recommendation]
    const receipt = await call("review", "--key", wave.dispatchKey, ...selector, "--summary", summary+"；核对本次材料并按实际裁决处理", ...extra)
    assert.equal(receipt.accepted, true, JSON.stringify(receipt))
    return receipt
  }
  const extra = [...(expertReview ? ["--expert-review", expertReview] : []), ...(access ? ["--fixture-access", JSON.stringify(access)] : [])]
  await openTask(root, name, { entry, extra })
  assert.equal((await state()).protocol, "lease/1")
  return { root, call, advance, choose, plan, state, gate, run, deliver, review }
}

async function wave(f, role, ...args) {
  const result = await f.advance(...args)
  assert.equal(result.stop, null, JSON.stringify(result))
  assert.equal(result.waves.length, 1)
  assert.equal(result.waves[0].role, role)
  return result.waves[0]
}

// 技术条件不足时不应生成本门签封请求；只应看到实际欠缺项及恢复入口。
function assertNotReady(gate) {
  assert.equal(gate.passed, false)
  assert.equal(gate.preHumanReady, false)
  assert.ok(!gate.blockers.some(b => b.humanSeal), "技术条件未齐，不先请求人工确认")
}

async function acceptStage(f) {
  const owner = await wave(f, "owner", "--fixture-plan", "R.md:code-review")
  await f.deliver(owner, "R.md", "合成审查材料")
  const challenger = await wave(f, "challenger")
  await f.review(challenger)
  const expert = await wave(f, "expert")
  await f.review(expert)
  const result = await f.advance()
  assert.equal(result.stop, "awaiting-user")
  assert.equal(cardView(result).kind, "human-gate")
  assert.equal((await f.choose(cardView(result))).ok, true)
  const gate = await f.gate()
  assert.equal(gate.passed, true)
  assert.equal(gate.seal.signedBy.role, "Human")
  return { owner, challenger, expert, card: cardView(result), seal: gate.seal }
}

export { FIX_POLICY, FIX_WORKFLOW, acceptStage, after, all, artifactFingerprints, artifactsFingerprint, asLegacyTask, assert, assertNotReady, autoCaller, caller, cardView, decisionView, fileURLToPath, fixture, here, home, loadTask, makeProject, mkdtemp, openTask, path, pkg, policy, readFile, reportOrderComparator, resolveExpertRequired, rm, roleModel, scenePolicy, targets, test, tmpdir, wave, workflow, writablePathsOverlap, writeFile }
