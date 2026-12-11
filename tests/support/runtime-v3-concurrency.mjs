import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// 并发回归（复核修复验证）：并发 deliver 不丢登记、并发 dispatch-plan 推进不双派发、并发 decide 不双记
import test from "node:test"
import assert from "assert/strict"
import {mkdtemp, writeFile, readFile, utimes} from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { fixtureTw as tw } from "./v3-fixtures.mjs"
import { initTask, loadTask, taskRoot } from "../../runtime-v3/store.mjs"
import { registerDelivery } from "../../runtime-v3/intake.mjs"
import { autoCaller, caller, makeProject, seedDispatch, asLegacySemantics, FIX_WORKFLOW, FIX_POLICY } from "./v3-fixtures.mjs"

// 使用同一公开接口构造两种锁序和真正的并发窗口；旧语义单独使用历史夹具。
async function reviewPlanFixture() {
  const projectRoot = await makeProject()
  const call = caller(projectRoot)
  const name = "review-plan-race"
  assert.equal((await call(["open", "--name", name, "--objective", "目标", "--entry", "code-review", "--raw-requirement", "合成原文"])).ok, true)
  const plan = (id) => call(["plan", "--task", name, "--packages", JSON.stringify([{ id, writable: [id.toUpperCase() + ".md:code-review"], done: ["完成"], dependsOn: [] }])])
  assert.equal((await plan("a")).ok, true)
  const first = cardView((await call(["dispatch-plan", "--task", name])))
  assert.equal(first.factsVersion, 3)
  assert.equal((await call(["decide", "--task", name, "--choice", "1", "--decision-id", first.decisionId])).ok, true)
  const owner = (await call(["dispatch-plan", "--task", name])).waves[0]
  await writeFile(path.join(projectRoot, "A.md"), "交付")
  const delivery = await call(["deliver", "--task", name, "--key", owner.dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", "A.md"])
  assert.equal(delivery.accepted, true)
  const reviewer = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(reviewer.role, "challenger")
  const reviewArgs = ["review", "--task", name, "--key", reviewer.dispatchKey, "--recommendation", "rework", "--summary", "需修改", "--findings", JSON.stringify([{ severity: "risk", statement: "问题", disposition: "must-fix", scope: { kind: "packages", ids: ["a"] } }])]
  return {
    projectRoot, call, name, delivery, reviewer,
    replan: () => plan("b"), review: () => call(reviewArgs),
    state: () => loadTask(projectRoot, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY }),
  }
}

function assertPlanRaceRefused(f, planned, phase) {
  assert.equal(planned.ok, false, "不得实际登记移出已有有效交付的计划：" + JSON.stringify(planned))
  assert.equal(planned.code, "PLAN_REJECTED")
  if (phase === "inflight") assert.match(planned.message, /实际受影响资源.*在途派发/)
  else if (phase === "ownership") assert.match(planned.message, /有效制品失去原合法归属：a/)
  else assert.match(planned.message, /在途派发|有效制品失去原合法归属：a/)
}

export { FIX_POLICY, FIX_WORKFLOW, asLegacySemantics, assert, assertPlanRaceRefused, autoCaller, caller, cardView, decisionView, initTask, loadTask, makeProject, mkdtemp, path, readFile, registerDelivery, reviewPlanFixture, roleModel, seedDispatch, taskRoot, test, tmpdir, tw, utimes, writeFile }
