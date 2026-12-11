import {fixtureTexts} from "./v3-fixtures.mjs"
import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// 批准方案 §9：合成脱敏合同，用公开命令穿透授权、实际提交、评审与投递。
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile, rm, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { makeProject, caller, asLegacySemantics, FIX_WORKFLOW, FIX_POLICY } from "./v3-fixtures.mjs"
import { initTask, loadTask } from "../../runtime-v3/store.mjs"
import { executionContractOf } from "../../runtime-v3/derive.mjs"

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
  const change = (replace, direction) => call("intent", "--replace", JSON.stringify(replace), ...(direction ? ["--fixture-direction", JSON.stringify(direction)] : []))
  const plan = (items, direction) => call("plan", "--packages", JSON.stringify(items), ...(direction ? ["--fixture-direction", JSON.stringify(direction)] : []))
  const accept = (wave) => call("review", "--key", wave.dispatchKey, wave.role==="expert"?"--verdict":"--recommendation", "accept", "--summary", "按当前合同核验通过，证据一致，继续按合同")
  const deliver = async (wave, file, bytes = "相同制品字节") => {
    await writeFile(path.join(root, file), bytes)
    const receipt = await call("deliver", "--key", wave.dispatchKey, "--outcome", "delivered", "--summary", "交付", "--paths", file)
    assert.equal(receipt.accepted, true, JSON.stringify(receipt))
  }
  const first = async (...args) => {
    const card = cardView((await advance(...args)))
    assert.equal(card.factsVersion, 3, JSON.stringify(card))
    assert.equal((await choose(card)).ok, true)
    return card
  }
  const floor = async () => executionContractOf(await state()).executionFloor
  const gate = () => call("gate")
  return { root, raw, call, state, open, advance, choose, change, plan, accept, deliver, first, floor, gate, workflow, policy, name }
}
const pkg = (id, done = ["核对名称"], writable = [id + ".md:code-review"], dependsOn = []) => ({ id, done, writable, dependsOn })
const direction = (quote, fields, mode="complete") => ({ quote, fields, mode })

export { FIX_POLICY, FIX_WORKFLOW, asLegacySemantics, assert, caller, cardView, decisionView, direction, executionContractOf, fixture, fixtureTexts, initTask, loadTask, makeProject, mkdtemp, path, pkg, readFile, readdir, rm, roleModel, test, tmpdir, writeFile }
