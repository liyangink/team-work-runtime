// tag-hints 写端清理回归（定向委派第二阶段）：runtime 派发不再落盘 tagHints/pendingTags——
// 模型选择快照只存在于 journal 的 dispatched 事实（dispatch-plan 导出）；agents.json 由 agent-map
// 单独登记 mappings。本文件保留最小残留断言，防止标签写端被无意恢复。
import assert from "node:assert/strict"
import test from "node:test"
import { mkdtemp, readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { tw } from "../runtime-v3/cli.mjs"

// open 期从调用快照解析三角色（roles 固化后派发零配置反查）——本文件独立于 v3-fixtures，进程级装一份临时快照。
process.env.TW_DSH_CONFIG = JSON.stringify({ entryId: "team-work-dsh", profile: "profile-example", tiers: {
  junior: { provider: "provider-example", model: "model-junior" },
  senior: { provider: "provider-example", model: "model-senior" },
  expert: { provider: "provider-example", model: "model-expert" },
} })

test("写端清理：cli 不再导出 tagLabel/persistTagHints（标签落盘链已删）", async () => {
  const cli = await import("../runtime-v3/cli.mjs")
  assert.equal(cli.tagLabel, undefined)
  assert.equal(cli.persistTagHints, undefined)
})

test("agents.json 只保留 mappings + roles：派发落盘事实只在 journal（无 tagHints/pendingTags/modelHints 键）", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tw-tag-"))
  const opened = await tw(["open", "--name", "demo-t", "--objective", "o", "--entry", "code-review", "--raw-requirement", "合成原文", "--replace", JSON.stringify({ acceptance: ["合成验收"] })], { projectRoot: root })
  assert.equal(opened.ok, true)
  const prepared = await tw(["plan", "--task", "demo-t", "--path", "R.md"], { projectRoot: root })
  assert.equal(prepared.ok, true, JSON.stringify(prepared))
  const card = await tw(["dispatch-plan", "--task", "demo-t"], { projectRoot: root })
  assert.equal(card.stop, "awaiting-user")
  const decided=await tw(["decide","--task","demo-t","--choice","1","--decision-id",card.pendingDecisions[0].decisionId],{projectRoot:root});assert.equal(decided.ok,true);assert.ok(decided.ready)
  const plan=await tw(["dispatch-plan","--task","demo-t","--ready",decided.ready.ref,"--brief",JSON.stringify({owner:"完成实际已确认审查材料。"})],{projectRoot:root})
  assert.equal(plan.ok, true)
  assert.equal(plan.stop, null)
  assert.ok(plan.waves.length > 0)
  const agents = JSON.parse(await readFile(path.join(root, ".team-work", "tasks", "demo-t", "agents.json"), "utf8"))
  assert.deepEqual(Object.keys(agents).sort(), ["mappings", "roles"], "agents.json 只保留 mappings + roles")
  assert.deepEqual(agents.mappings, {}, "派发不写续派映射（登记唯一入口 = tw agent-map）")
  assert.deepEqual(Object.keys(agents.roles).sort(), ["challenger", "expert", "owner"], "open 期固化三角色 ModelRef")
  const journal = await readFile(path.join(root, ".team-work", "tasks", "demo-t", "journal.jsonl"), "utf8")
  assert.ok(journal.includes('"dispatched"'), "派发事实仍落 journal（modelRef 快照在 dispatched.detail 内）")
  const dispatched = JSON.parse(journal.trim().split("\n").find((line) => line.includes('"dispatched"')))
  assert.ok(dispatched.detail.modelRef?.provider && dispatched.detail.modelRef?.modelName, "journal 快照带 modelRef")
  assert.equal(dispatched.detail.modelHint, undefined, "新派发不再写 modelHint")
  const rows = journal.trim().split("\n").map(JSON.parse)
  assert.equal(rows[0].detail.initialScope.intakeVersion, 4)
  assert.deepEqual(rows[0].detail.initialIntent.acceptance, [{ id: "O" + rows[0].seq + ".1", text: "合成验收" }])
  const answer = rows.find(e => e.type === "decided" && e.detail.decisionId === card.pendingDecisions[0].decisionId)
  assert.equal(answer.detail.choiceN, 1)
  assert.equal(answer.detail.grant, "accept-intake")
  assert.equal(Object.hasOwn(answer.detail, "choice"), false, "标签与旧选项文字都不是派发寻址")
})
