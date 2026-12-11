import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// v3.2 拓扑波组集成测试：tw plan 验收/重拆窗口/多包全链路/波组导出/inflight 重建
import assert from "node:assert/strict"
import { writeFile, readFile, mkdir, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

import { fixtureTw as tw } from "./v3-fixtures.mjs"
import { loadTask } from "../../runtime-v3/store.mjs"
import { makeProject, autoCaller, caller, openTask, asLegacyTask, FIX_WORKFLOW, FIX_POLICY } from "./v3-fixtures.mjs"

const PKGS = JSON.stringify([
  { id: "store", writable: ["S.md:code-review"], done: ["store 结论"], dependsOn: [] },
  { id: "intake", writable: ["I.md:code-review"], done: ["intake 结论"], dependsOn: [] },
  { id: "overview", writable: ["O.md:code-review"], done: ["汇总各包结论、解决冲突、不丢信息"], dependsOn: ["store", "intake"] },
])

const BASE_CONFIG = {
  "entryId": "team-work-dsh",
  "profile": "fixture-profile",
  "tiers": {
    "junior": {
      "provider": "topology-junior",
      "model": "topology-junior"
    },
    "senior": {
      "provider": "topology-senior",
      "model": "topology-senior"
    },
    "expert": {
      "provider": "topology-expert",
      "model": "topology-expert"
    }
  }
}
process.env.TW_DSH_CONFIG = JSON.stringify(BASE_CONFIG)

// 通过公开评审接口登记不同归属的现成意见，再检查真正重派到各 Owner 的正文。
async function scopedReworkDispatch(name, reviewer, findings) {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, name)
  const packages = [
    { id: "alpha", writable: ["A.md:code-review"], done: ["完成甲包"], dependsOn: [] },
    { id: "beta", writable: ["B.md:code-review"], done: ["完成乙包"], dependsOn: [] },
  ]
  const plan = await call(["plan", "--task", name, "--packages", JSON.stringify(packages)])
  assert.equal(plan.ok, true, JSON.stringify(plan))
  const first = await call(["dispatch-plan", "--task", name])
  assert.deepEqual(first.waves.map((wave) => wave.package).sort(), ["alpha", "beta"])
  for (const wave of first.waves) {
    assert.equal(wave.role, "owner")
    assert.equal((await call(["agent-map", "--task", name, "--key", wave.dispatchKey, "--agent", "owner-" + wave.package])).ok, true)
    const file = wave.package === "alpha" ? "A.md" : "B.md"
    await writeFile(path.join(root, file), "初版", "utf8")
    const delivered = await call(["deliver", "--task", name, "--key", wave.dispatchKey, "--outcome", "delivered", "--summary", "初版交付", "--paths", file])
    assert.equal(delivered.accepted, true, JSON.stringify(delivered))
  }
  let reviewWave = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(reviewWave.role, "challenger")
  if (reviewer === "expert") {
    const accepted = await call(["review", "--task", name, "--key", reviewWave.dispatchKey, "--recommendation", "accept", "--summary", "挑战评审通过"])
    assert.equal(accepted.accepted, true, JSON.stringify(accepted))
    reviewWave = (await call(["dispatch-plan", "--task", name])).waves[0]
    assert.equal(reviewWave.role, "expert")
  }
  const review = await call([
    "review", "--task", name, "--key", reviewWave.dispatchKey,
    ...(reviewer === "expert" ? ["--verdict","rework"] : ["--recommendation","rework"]),
    "--summary", "请按结构化意见返工，需针对评审结论返工，按结构化意见处理", "--findings", JSON.stringify(findings),
  ])
  assert.equal(review.accepted, true, JSON.stringify(review))
  const dispatched = await call(["dispatch-plan", "--task", name])
  return { call, dispatched }
}

function assertScopedPrompt(wave, present, absent) {
  assert.equal(wave.role, "owner")
  assert.equal(wave.kind, "respond")
  assert.equal(wave.continuation, true)
  assert.equal(wave.expectedAgentId, "owner-" + wave.package, "返工须交给对应的原 Owner")
  for (const prompt of [wave.prompt]) {
    assert.equal(typeof prompt, "string", "普通与全量正文均存在")
    for (const statement of absent) assert.ok(!prompt.includes(statement), wave.package + " 不应收到别包必修项：" + statement)
    for (const [statement, scope] of present) {
      assert.ok(prompt.includes(statement), wave.package + " 缺少必修原文：" + statement)
      const line = prompt.split("\n").find((item) => item.includes(statement.split("\n")[0]))
      assert.ok(line, wave.package + " 缺少必修项首行：" + statement)
      assert.match(line, scope, "必修原文须标明其适用范围：" + statement)
      assert.match(line, /must-fix/, "必修原文须与非阻塞上下文区分：" + statement)
    }
  }
}

export { BASE_CONFIG, FIX_POLICY, FIX_WORKFLOW, PKGS, asLegacyTask, assert, assertScopedPrompt, autoCaller, caller, cardView, decisionView, loadTask, makeProject, mkdir, openTask, path, readFile, roleModel, scopedReworkDispatch, symlink, test, tmpdir, tw, writeFile }
