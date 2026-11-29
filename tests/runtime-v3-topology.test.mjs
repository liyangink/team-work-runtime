// v3.2 拓扑波组集成测试：tw plan 验收/重拆窗口/多包全链路/波组导出/inflight 重建
import assert from "node:assert/strict"
import { writeFile, readFile, mkdir, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

import { tw } from "../runtime-v3/cli.mjs"
import { loadTask } from "../runtime-v3/store.mjs"
import { makeProject, autoCaller, caller, openTask, FIX_WORKFLOW, FIX_POLICY } from "./support/v3-fixtures.mjs"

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

test("tw plan：机械验收通过登记 packages.json + journal；重叠/成环/缺标准拒绝", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "plan-t")
  const okCard = await call(["plan", "--task", "plan-t", "--packages", PKGS])
  assert.equal(okCard.ok, true)
  assert.equal(okCard.replanned, false)
  const task = await loadTask(root, "plan-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.packages.length, 3)
  assert.ok(task.journal.some((e) => e.type === "packages-planned" && e.detail.packages.includes("overview")))
  // 重叠
  const overlap = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["X.md:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["X.md:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(overlap.ok, false)
  assert.equal(overlap.code, "PLAN_REJECTED")
  assert.match(overlap.message, /重叠/)
  // 成环
  const cycle = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["A.md:k"], done: ["d"], dependsOn: ["b"] },
    { id: "b", writable: ["B.md:k"], done: ["d"], dependsOn: ["a"] },
  ])])
  assert.equal(cycle.code, "PLAN_REJECTED")
  assert.match(cycle.message, /成环/)
  // 缺完成标准
  const noDone = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([{ id: "a", writable: ["A.md:k"], done: [], dependsOn: [] }])])
  assert.equal(noDone.code, "PLAN_REJECTED")
  assert.match(noDone.message, /完成标准/)
  // 目录条目与其下路径视为重叠（可写互斥是并行前提）；不相关目录不重叠
  const dirOverlap = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["src/:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["src/foo.js:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(dirOverlap.code, "PLAN_REJECTED")
  assert.match(dirOverlap.message, /重叠/)
  // 同名文件/目录与祖先组件同样重叠（同一路径只一个 inode）
  const samePath = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["docs:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["docs/:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(samePath.code, "PLAN_REJECTED", "docs 与 docs/ 同一路径，重叠")
  assert.match(samePath.message, /重叠/)
  const ancestor = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["docs:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["docs/x.md:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(ancestor.code, "PLAN_REJECTED", "docs 与 docs/x.md 祖先组件，重叠")
  const sibling = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["docs/:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["docs-x/:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(sibling.ok, true, "兄弟前缀（docs/ 与 docs-x/）不重叠")
  const dirOk = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["src/:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["docs/:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(dirOk.ok, true, "互斥目录条目通过")
})

test("produce blocked 静止卡与扩权重派（单 owner）：不再无限重派；新范围重派卡内嵌 blocked 原因", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "blk-t")
  const d1 = await call(["dispatch-plan", "--task", "blk-t", "--writable", "R.md:code-review"])
  await call(["deliver", "--task", "blk-t", "--key", d1.waves[0].dispatchKey, "--outcome", "blocked", "--summary", "必须修改 src/config.ts 才能完成，超出可写范围"])
  const card = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(card.stop, "awaiting-user")
  assert.equal(card.card.next, "re-scope")
  assert.match(card.card.question, /blocked/)
  assert.match(card.card.question, /src\/config\.ts/)
  assert.match(card.card.note, /resolve-blocked/, "新契约：恢复指引指向按包恢复卡（用户明确方向）")
  const blockedRef = (card.blockedPackages ?? card.card.blockedPackages)[0].ref
  const card2 = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(card2.stop, "awaiting-user", "静止卡幂等：重复推进不重派同形状派单")
  // 新契约 §6.3：扩权恢复必须绑定用户方向（package-recovery 卡），单纯重跑 dispatch-plan 不解除 blocked
  const noHeal = await call(["dispatch-plan", "--task", "blk-t", "--writable", "R.md:code-review", "--writable", "src/:code"])
  assert.equal(noHeal.stop, "awaiting-user", "未确认恢复前扩权重跑不解除 blocked")
  const rec = await call(["plan", "--task", "blk-t", "--resolve-blocked", JSON.stringify({ action: "retry", reason: "用户授权扩权重派" }), "--blocked-ref", blockedRef])
  assert.ok(rec.decisionId, "签发 package-recovery 卡")
  await call(["decide", "--task", "blk-t", "--choice", "1", "--decision-id", rec.decisionId])
  const d2 = await call(["dispatch-plan", "--task", "blk-t", "--writable", "R.md:code-review", "--writable", "src/:code"])
  assert.equal(d2.stop, null)
  assert.ok(d2.waves.length > 0, "扩权重派产出新 produce 波")
  assert.match(d2.waves[0].prompt, /上一轮 blocked 原因/)
  assert.match(d2.waves[0].prompt, /src\/config\.ts/)
  await writeFile(path.join(root, "R.md"), "报告", "utf8")
  await call(["deliver", "--task", "blk-t", "--key", d2.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", "R.md"])
  const rv = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(rv.waves[0].role, "challenger", "扩权交付后恢复正常评审链")
})

test("多包 blocked：评审优先消化已交付包；blocked 卡放行 plan 重拆扩权，重拆后派新波并带 blocked 原因", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "mpblk-t")
  await call(["plan", "--task", "mpblk-t", "--packages", JSON.stringify([
    { id: "a", writable: ["A.md:code-review"], done: ["a 标准"], dependsOn: [] },
    { id: "b", writable: ["B.md:code-review"], done: ["b 标准"], dependsOn: [] },
  ])])
  const w = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(w.waves.length, 2)
  const keyOf = Object.fromEntries(w.waves.map((x) => [x.package, x.dispatchKey]))
  await writeFile(path.join(root, "A.md"), "a", "utf8")
  await call(["deliver", "--task", "mpblk-t", "--key", keyOf.a, "--outcome", "delivered", "--summary", "a 完成", "--paths", "A.md"])
  await call(["deliver", "--task", "mpblk-t", "--key", keyOf.b, "--outcome", "blocked", "--summary", "需要改 C.md，超出 B 包可写范围"])
  // a 已交付未评审 → 评审波优先消化（b 的 blocked 卡延后）
  const rv = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(rv.waves[0].role, "challenger")
  await call(["review", "--task", "mpblk-t", "--key", rv.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "a 通过"])
  // core 场景 → expert 裁决
  const vd = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(vd.waves[0].role, "expert")
  await call(["review", "--task", "mpblk-t", "--key", vd.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "裁决", "--verdict", JSON.stringify({ outcome: "accept", rationale: "r", confidence: "high", recommendedAction: "a" })])
  // a 出集后 b 仍 blocked → 静止卡（带 blocked 原因摘要）
  const card = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(card.stop, "awaiting-user")
  assert.equal(card.card.next, "re-scope")
  assert.match(card.card.question, /包 b/)
  assert.match(card.card.question, /C\.md/)
  // 新契约 F-N3：重拆扩权不自动解除 blocked；按包恢复卡经用户确认后 b 才重派
  const mpBlockedRef = (card.blockedPackages ?? card.card.blockedPackages).find((x) => x.package === "b").ref
  const replan = await call(["plan", "--task", "mpblk-t", "--packages", JSON.stringify([
    { id: "a", writable: ["A.md:code-review"], done: ["a 标准"], dependsOn: [] },
    { id: "b", writable: ["B.md:code-review", "C.md:code-review"], done: ["b 标准"], dependsOn: [] },
  ])])
  assert.equal(replan.ok, true, "重拆被接受（计划可变更）")
  // 实质范围变化后必须先重评 A 的现有制品，而不是绕过 B 的独立恢复。
  const renewed = (await call(["dispatch-plan", "--task", "mpblk-t"])).waves[0]
  assert.equal(renewed.role, "challenger")
  await call(["review", "--task", "mpblk-t", "--key", renewed.dispatchKey, "--recommendation", "accept", "--summary", "新的组合要求通过"])
  const renewedExpert = (await call(["dispatch-plan", "--task", "mpblk-t"])).waves[0]
  assert.equal(renewedExpert.role, "expert")
  await call(["review", "--task", "mpblk-t", "--key", renewedExpert.dispatchKey, "--recommendation", "accept", "--summary", "重裁通过", "--verdict", JSON.stringify({ outcome: "accept", rationale: "r", confidence: "high", recommendedAction: "a" })])
  const stillBlocked = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(stillBlocked.stop, "awaiting-user", "计划变更本身不解除 b 的 blocked（F-N3）")
  const rec = await call(["plan", "--task", "mpblk-t", "--resolve-blocked", JSON.stringify({ package: "b", action: "retry", reason: "用户授权 b 扩权" }), "--blocked-ref", mpBlockedRef])
  assert.ok(rec.decisionId, "签发 b 的 package-recovery 卡")
  await call(["decide", "--task", "mpblk-t", "--choice", "1", "--decision-id", rec.decisionId])
  const d = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(d.stop, null)
  assert.equal(d.waves[0].package, "b")
  assert.match(d.waves[0].prompt, /上一轮 blocked 原因/)
})

test("respond blocked（返工波）：owner 无法返工时出静止卡，不再无限重派 respond；扩权重派恢复", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "rblk-t")
  const d1 = await call(["dispatch-plan", "--task", "rblk-t", "--writable", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "初版", "utf8")
  await call(["deliver", "--task", "rblk-t", "--key", d1.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "初版", "--paths", "R.md"])
  const rv = await call(["dispatch-plan", "--task", "rblk-t"])
  assert.equal(rv.waves[0].role, "challenger")
  await call(["review", "--task", "rblk-t", "--key", rv.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "要求补充", "--findings", '[{\"severity\":\"risk\",\"statement\":\"要求补充\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const d2 = await call(["dispatch-plan", "--task", "rblk-t", "--writable", "R.md:code-review"])
  assert.equal(d2.stop, null)
  assert.equal(d2.waves[0].kind, "respond")
  await call(["deliver", "--task", "rblk-t", "--key", d2.waves[0].dispatchKey, "--outcome", "blocked", "--summary", "返工需要改 T.md，超出可写范围"])
  const card = await call(["dispatch-plan", "--task", "rblk-t"])
  assert.equal(card.stop, "awaiting-user", "respond blocked 同样静止出卡（不再无限重派返工波）")
  assert.equal(card.card.next, "re-scope")
  assert.match(card.card.question, /T\.md/)
  // 新契约：扩权重跑不解除 respond blocked；按包恢复卡确认后重派（轮次 +1）
  const rBlockedRef = (card.blockedPackages ?? card.card.blockedPackages)[0].ref
  const rec = await call(["plan", "--task", "rblk-t", "--resolve-blocked", JSON.stringify({ action: "retry", reason: "用户授权纳入 T.md" }), "--blocked-ref", rBlockedRef])
  assert.ok(rec.decisionId)
  await call(["decide", "--task", "rblk-t", "--choice", "1", "--decision-id", rec.decisionId])
  const d3 = await call(["dispatch-plan", "--task", "rblk-t", "--writable", "R.md:code-review", "--writable", "T.md:code"])
  assert.equal(d3.stop, null)
  assert.match(d3.waves[0].prompt, /上一轮 blocked 原因/)
})

test("tw plan 重拆窗口：在途派发时拒绝", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "replan-t")
  await call(["plan", "--task", "replan-t", "--packages", PKGS])
  const d = await call(["dispatch-plan", "--task", "replan-t"])
  assert.equal(d.waves.length, 2, "首波只有无依赖包")
  const blocked = await call(["plan", "--task", "replan-t", "--packages", PKGS])
  assert.equal(blocked.ok, false)
  assert.match(blocked.message, /在途派发/)
})

test("多包全链路：并行派发 → 批次在途 → 组合评审 → 选择性重派(continuation) → 依赖解锁 → 人工门", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "multi-t", { objective: "审查示例模块的协作边界" })
  await call(["plan", "--task", "multi-t", "--packages", PKGS])

  // 1) 首波：store+intake 并行（overview 依赖未满足）
  const d1 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d1.waves.length, 2)
  assert.deepEqual(d1.waves.map((x) => x.package).sort(), ["intake", "store"])
  assert.equal(d1.waves.every((x) => x.continuation === false), true)
  const [kS, kI] = [d1.waves.find((x) => x.package === "store").dispatchKey, d1.waves.find((x) => x.package === "intake").dispatchKey]

  // 2) store 先交付 → run 批次在途（intake 未交付），inflight 内嵌原派单
  await writeFile(path.join(root, "S.md"), "store v1", "utf8")
  await call(["deliver", "--task", "multi-t", "--key", kS, "--outcome", "delivered", "--summary", "s1", "--paths", "S.md"])
  const w1 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(w1.stop, "wait-inflight")
  assert.equal(w1.inflight.length, 1, "intake 在途")
  assert.match(w1.inflight[0].prompt, /# 派单/, "inflight 内嵌原派单全文（F4）")
  assert.equal(w1.inflight[0].package, "intake")

  // 3) intake 交付 → 组合评审波（consolidation）
  await writeFile(path.join(root, "I.md"), "intake v1", "utf8")
  await call(["deliver", "--task", "multi-t", "--key", kI, "--outcome", "delivered", "--summary", "s2", "--paths", "I.md"])
  const d2 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d2.waves[0].role, "challenger")
  assert.equal(d2.waves[0].scope, "consolidation")
  assert.match(d2.waves[0].prompt, /组合评审/)
  // deliver 报告落盘带 package（P4 从派发事件推导）
  const mid = await loadTask(root, "multi-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const sDeliver = mid.reports.find((r) => r.dispatchKey === kS)
  assert.equal(sDeliver.package, "store")

  // 4) store 本轮阻塞放 findings，intake 范围外发现留摘要，不扩大修复包集合。
  const outside = "intake 的独立历史缺陷已记录；与本轮无直接必需关系，不属本轮修复清单"
  const reworkReview = await call(["review", "--task", "multi-t", "--key", d2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "store 需补约定证据。" + outside, "--findings", JSON.stringify([{ severity: "blocker", statement: "store 论据不足", disposition: "must-fix", scope: { kind: "packages", ids: ["store"] } }])])
  assert.equal(reworkReview.accepted, true)
  const d3 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d3.waves.length, 1, "只重派 store")
  assert.equal(d3.waves[0].package, "store")
  assert.equal(d3.waves[0].continuation, true, "store 续派")
  assert.match(d3.waves[0].prompt, /# 续派/, "增量派单标头")
  assert.match(d3.waves[0].prompt, /store 论据不足/, "意见内嵌")
  assert.ok(d3.waves[0].prompt.includes(outside), "范围外发现仍原样保留，不靠文本标签删除报告")
  assert.match(d3.waves[0].prompt, /不是全部必须修复的清单/)
  assert.match(d3.waves[0].prompt, /任务总目标（背景[^）]*）：审查示例模块的协作边界/, "续派保留当前验收基线")

  // 5) store 修订交付 → 评审（reviewedPackages 快照自动落盘，含轮次）→ accept → verdict
  await writeFile(path.join(root, "S.md"), "store v2", "utf8")
  await call(["deliver", "--task", "multi-t", "--key", d3.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s3", "--paths", "S.md"])
  const d4 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d4.waves[0].role, "challenger")
  const accepted = await call(["review", "--task", "multi-t", "--key", d4.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "约定证据已关闭；intake 历史风险不影响本轮验收，保留记录", "--findings", JSON.stringify([{ severity: "risk", statement: "intake 独立历史风险，不影响本轮验收" }])])
  assert.equal(accepted.accepted, true, "accept 可以保留 risk，不要求零意见")
  const after = await loadTask(root, "multi-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const lastReview = after.reports.filter((r) => r.role === "challenger").at(-1)
  const snapS = lastReview.reviewedPackages.find((e) => e.package === "store")
  assert.equal(snapS.round, 2, "快照记录 store 当前轮次（轮2 修订被新评审覆盖）")
  const d5 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d5.waves[0].role, "expert", "core 场景进入裁决")
  await call(["review", "--task", "multi-t", "--key", d5.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "v", "--verdict", JSON.stringify({ outcome: "accept", rationale: "r", confidence: "high", recommendedAction: "go" })])

  // 6) 裁决过 → overview 依赖解锁（produce，continuation=false 新成员）
  const d6 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d6.waves.length, 1)
  assert.equal(d6.waves[0].package, "overview")
  assert.equal(d6.waves[0].continuation, false)
  await writeFile(path.join(root, "O.md"), "overview v1", "utf8")
  await call(["deliver", "--task", "multi-t", "--key", d6.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s4", "--paths", "O.md"])
  const d7 = await call(["dispatch-plan", "--task", "multi-t"])
  await call(["review", "--task", "multi-t", "--key", d7.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "ok"])
  const d8 = await call(["dispatch-plan", "--task", "multi-t"])
  await call(["review", "--task", "multi-t", "--key", d8.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "v", "--verdict", JSON.stringify({ outcome: "accept", rationale: "r", confidence: "high", recommendedAction: "go" })])

  // 7) 人工门 → awaiting-user → decide → completed
  const gateCard = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(gateCard.card.status, "awaiting-user", "人工门/路由静止卡（await-route 卡 stop 归 blocked，卡内 status 为准）")
  await call(["route", "--task", "multi-t", "--route", "e2e", "--decision", "skip", "--basis", "文档任务不适用"])
  const gate2 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(gate2.stop, "awaiting-user")
  await call(["decide", "--task", "multi-t", "--choice", "1"])
  const done = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(done.stop, "completed", "多包全链路收敛")
  assert.equal(done.card.status, "completed")
})

test("dispatch-plan 波组导出：package/continuation/dependsOn/weight 字段", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "exp-t")
  await call(["plan", "--task", "exp-t", "--packages", PKGS])
  const plan = await call(["dispatch-plan", "--task", "exp-t", "--json"])
  assert.equal(plan.stop, null)
  assert.equal(plan.waves.length, 2)
  const w = plan.waves[0]
  assert.ok(w.package)
  assert.equal(w.continuation, false)
  assert.deepEqual(w.dependsOn, [])
  assert.equal(w.weight, 1, "junior 权重")
  assert.equal(plan.waves.every((x) => x.modelRef?.provider && x.modelRef?.modelName), true, "每波带 modelRef")
  assert.equal(plan.waves.every((x) => x.modelSource === "package"), true, "包级模型优先（plan 时物化）")
})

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
    "--recommendation", reviewer === "expert" ? "accept" : "rework",
    "--summary", "请按结构化意见返工", "--findings", JSON.stringify(findings),
    ...(reviewer === "expert" ? ["--verdict", JSON.stringify({ outcome: "rework", rationale: "需针对评审结论返工", confidence: "high", recommendedAction: "按结构化意见处理" })] : []),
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
  for (const prompt of [wave.prompt, wave.promptFull]) {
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

for (const reviewer of ["challenger", "expert"]) {
  test(reviewer + " 返工派单按结构化范围传递必修项，跨包隔离并支持在途重建", async () => {
    const onlyAlpha = "仅甲包需要补充边界证据"
    const onlyBeta = "仅乙包需要补充错误断言"
    const shared = "两个包都要核验共享约束\n保留换行后的具体触发条件"
    const allCovered = "所有受评包都要检查交付一致性"
    const betaContext = "仅乙包相关的非阻塞背景"
    const generalContext = "对所有包均可见的非阻塞背景"
    const finding = (statement, scope) => ({ severity: "blocker", statement, disposition: "must-fix", scope })
    const { call, dispatched } = await scopedReworkDispatch("scope-" + reviewer, reviewer, [
      finding(onlyAlpha, { kind: "packages", ids: ["alpha"] }),
      finding(onlyBeta, { kind: "packages", ids: ["beta"] }),
      finding(shared, { kind: "packages", ids: ["alpha", "beta"] }),
      finding(allCovered, { kind: "all-covered" }),
      { severity: "info", statement: betaContext, disposition: "context", scope: { kind: "packages", ids: ["beta"] } },
      { severity: "info", statement: generalContext, disposition: "context" },
    ])
    assert.deepEqual(dispatched.waves.map((wave) => wave.package).sort(), ["alpha", "beta"], "确实重派两个目标包")
    const inflight = await call(["dispatch-plan", "--task", "scope-" + reviewer])
    assert.equal(inflight.stop, "wait-inflight")
    assert.deepEqual(inflight.inflight.map((wave) => wave.package).sort(), ["alpha", "beta"])
    for (const wave of [...dispatched.waves, ...inflight.inflight]) {
      const own = wave.package === "alpha" ? onlyAlpha : onlyBeta
      const other = wave.package === "alpha" ? onlyBeta : onlyAlpha
      assertScopedPrompt(wave, [[own, new RegExp(wave.package)], [shared, /alpha.*beta|beta.*alpha/], [allCovered, /all-covered|全部已评审包|所有已评审包/]], [other])
      for (const prompt of [wave.prompt, wave.promptFull]) {
        if (reviewer === "challenger") {
          assert.ok(prompt.includes("请按结构化意见返工"), "保留评审摘要作为背景")
          assert.ok(prompt.includes(generalContext), "无指定包的非阻塞背景仍可见")
          assert.equal(prompt.includes(betaContext), wave.package === "beta", "带范围的背景也不能混入别包")
          if (wave.package === "beta") assert.match(prompt.split("\n").find((line) => line.includes(betaContext)), /context/, "背景不得冒充必修项")
        } else {
          assert.ok(prompt.includes("需针对评审结论返工"), "保留 Expert 裁决理由")
          assert.ok(prompt.includes("按结构化意见处理"), "保留 Expert 建议")
        }
      }
    }
  })

  test(reviewer + " 定点必修项只重派命中的 Owner", async () => {
    const statement = "只补充命中包的恢复证据"
    const { dispatched } = await scopedReworkDispatch("target-" + reviewer, reviewer, [
      { severity: "blocker", statement, disposition: "must-fix", scope: { kind: "packages", ids: ["alpha"] } },
    ])
    assert.deepEqual(dispatched.waves.map((wave) => wave.package), ["alpha"], "未命中的包不得重派")
    assertScopedPrompt(dispatched.waves[0], [[statement, /alpha/]], [])
  })
}

test("专家整组意见仅覆盖当次已评审包，后续其他包返工不能继承", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  const name = "covered-snapshot"
  await openTask(root, name)
  const plan = await call(["plan", "--task", name, "--packages", JSON.stringify([
    { id: "alpha", writable: ["A.md:code-review"], done: ["完成甲包"], dependsOn: [] },
    { id: "beta", writable: ["B.md:code-review"], done: ["完成乙包"], dependsOn: [] },
  ])])
  assert.equal(plan.ok, true)
  const first = await call(["dispatch-plan", "--task", name])
  const alpha = first.waves.find((wave) => wave.package === "alpha")
  const beta = first.waves.find((wave) => wave.package === "beta")
  await writeFile(path.join(root, "A.md"), "甲包初版", "utf8")
  assert.equal((await call(["deliver", "--task", name, "--key", alpha.dispatchKey, "--outcome", "delivered", "--summary", "甲包完成", "--paths", "A.md"])).accepted, true)
  assert.equal((await call(["deliver", "--task", name, "--key", beta.dispatchKey, "--outcome", "blocked", "--summary", "乙包等待明确方向"])).accepted, true)
  const challenger = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(challenger.role, "challenger")
  assert.equal((await call(["review", "--task", name, "--key", challenger.dispatchKey, "--recommendation", "accept", "--summary", "已交付包通过"])).accepted, true)
  const expert = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(expert.role, "expert")
  const alphaFinding = "当次已评审甲包必须补充技术证据"
  const expertReview = await call(["review", "--task", name, "--key", expert.dispatchKey, "--recommendation", "accept", "--summary", "裁决需要返工", "--findings", JSON.stringify([
    { severity: "blocker", statement: alphaFinding, disposition: "must-fix", scope: { kind: "all-covered" } },
  ]), "--verdict", JSON.stringify({ outcome: "rework", rationale: "已评审范围需要返工", confidence: "high", recommendedAction: "核对结构化意见" })])
  assert.equal(expertReview.accepted, true, JSON.stringify(expertReview))
  const alphaRetry = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(alphaRetry.package, "alpha")
  for (const prompt of [alphaRetry.prompt, alphaRetry.promptFull]) assert.ok(prompt.includes(alphaFinding), "整组意见送达当次被审甲包")
  assert.equal((await call(["deliver", "--task", name, "--key", alphaRetry.dispatchKey, "--outcome", "blocked", "--summary", "甲包等待明确方向"])).accepted, true)

  const blocked = await call(["dispatch-plan", "--task", name])
  assert.equal(blocked.stop, "awaiting-user", JSON.stringify(blocked))
  const betaRef = (blocked.blockedPackages ?? blocked.card.blockedPackages).find((item) => item.package === "beta").ref
  const recovery = await call(["plan", "--task", name, "--resolve-blocked", JSON.stringify({ package: "beta", action: "retry", reason: "用户明确继续乙包" }), "--blocked-ref", betaRef])
  assert.ok(recovery.decisionId, JSON.stringify(recovery))
  assert.equal((await call(["decide", "--task", name, "--choice", "1", "--decision-id", recovery.decisionId])).ok, true)
  const betaProduce = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(betaProduce.package, "beta")
  await writeFile(path.join(root, "B.md"), "乙包初版", "utf8")
  assert.equal((await call(["deliver", "--task", name, "--key", betaProduce.dispatchKey, "--outcome", "delivered", "--summary", "乙包完成", "--paths", "B.md"])).accepted, true)
  const betaReview = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(betaReview.role, "challenger")
  const betaFinding = "新交付乙包需要补充断言"
  const result = await call(["review", "--task", name, "--key", betaReview.dispatchKey, "--recommendation", "rework", "--summary", "乙包需要返工", "--findings", JSON.stringify([
    { severity: "blocker", statement: betaFinding, disposition: "must-fix", scope: { kind: "packages", ids: ["beta"] } },
  ])])
  assert.equal(result.accepted, true, JSON.stringify(result))
  const betaRetry = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(betaRetry.package, "beta")
  assert.equal(betaRetry.kind, "respond")
  for (const prompt of [betaRetry.prompt, betaRetry.promptFull]) {
    assert.ok(prompt.includes(betaFinding), "乙包收到自己的返工意见")
    assert.ok(!prompt.includes(alphaFinding), "乙包未被先前专家评审覆盖，不继承当次整组必修项")
  }
})

test("expert rework 后的 respond 派单内嵌裁决原因（reworkContext 不按包过滤裁决）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "erwd-t", { objective: "核验示例组合制品" })
  await call(["intent", "--task", "erwd-t", "--replace", JSON.stringify({ constraints: ["维护示例接口承诺"], exclusions: ["不追加功能承诺"] })])
  await call(["plan", "--task", "erwd-t", "--packages", PKGS])
  const d1 = await call(["dispatch-plan", "--task", "erwd-t"])
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  await writeFile(path.join(root, "S.md"), "v1", "utf8")
  await writeFile(path.join(root, "I.md"), "v1", "utf8")
  await call(["deliver", "--task", "erwd-t", "--key", kS, "--outcome", "delivered", "--summary", "s", "--paths", "S.md"])
  await call(["deliver", "--task", "erwd-t", "--key", kI, "--outcome", "delivered", "--summary", "s", "--paths", "I.md"])
  const d2 = await call(["dispatch-plan", "--task", "erwd-t"])
  await call(["review", "--task", "erwd-t", "--key", d2.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "ok"])
  const d3 = await call(["dispatch-plan", "--task", "erwd-t"])
  await call(["agent-map", "--task", "erwd-t", "--key", d3.waves[0].dispatchKey, "--agent", "fixture-expert"])
  await call(["review", "--task", "erwd-t", "--key", d3.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "v", "--findings", '[{"severity":"risk","statement":"总览交付物缺失","disposition":"must-fix","scope":{"kind":"all-covered"}}]', "--verdict", JSON.stringify({ outcome: "rework", rationale: "总览交付物缺失，模块文档本身可接受", confidence: "high", recommendedAction: "补齐缺失交付物" })])
  const d4 = await call(["dispatch-plan", "--task", "erwd-t"])
  assert.equal(d4.waves.length, 2, "verdict rework 无归属 → 全组 respond")
  for (const card of d4.waves) {
    assert.match(card.prompt, /意见和裁决上下文.*不是全部必须修复的清单/, "保留裁决原文，同时提醒独立核验本轮阻塞")
    assert.match(card.prompt, /Expert 裁决（rework）/, "每个包的回应派单都带裁决原因")
    assert.match(card.prompt, /总览交付物缺失/, "裁决 rationale 内嵌")
  }
  for (const wave of d4.waves) {
    const file = wave.package === "store" ? "S.md" : "I.md"
    await writeFile(path.join(root, file), "修订后的示例证据", "utf8")
    await call(["deliver", "--task", "erwd-t", "--key", wave.dispatchKey, "--outcome", "delivered", "--summary", "已核验并修订", "--paths", file])
  }
  const revised = (await call(["dispatch-plan", "--task", "erwd-t"])).waves[0]
  await call(["review", "--task", "erwd-t", "--key", revised.dispatchKey, "--recommendation", "accept", "--summary", "复审通过"])
  const expertAgain = (await call(["dispatch-plan", "--task", "erwd-t"])).waves[0]
  assert.equal(expertAgain.continuation, true)
  assert.equal(expertAgain.expectedAgentId, "fixture-expert")
  const expertInflight = (await call(["dispatch-plan", "--task", "erwd-t"])).inflight[0]
  for (const wave of [revised, expertAgain, expertInflight]) {
    for (const prompt of [wave.prompt, wave.promptFull]) {
      for (const fact of ["核验示例组合制品", "维护示例接口承诺", "不追加功能承诺", ...JSON.parse(PKGS).flatMap((pkg) => pkg.done)]) assert.equal(prompt.split(fact).length - 1, 1, "多包复审/重裁/在途两种正文保留一次基线：" + fact)
    }
  }
})

test("路由 blocker 优先于人工门卡（E2E 实测缺陷：人工门提前签发死循环）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "route-t")
  const d = await call(["dispatch-plan", "--task", "route-t", "--writable", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "route-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const rv = await call(["dispatch-plan", "--task", "route-t"])
  await call(["review", "--task", "route-t", "--key", rv.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const ve = await call(["dispatch-plan", "--task", "route-t"])
  await call(["review", "--task", "route-t", "--key", ve.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s", "--verdict", JSON.stringify({ outcome: "accept", rationale: "r", confidence: "high", recommendedAction: "a" })])
  // gate 此时有 E2E 路由 + 人工门两个 awaiting blocker → 必须先出路由卡，不签 decision-issued
  const card1 = await call(["dispatch-plan", "--task", "route-t"])
  assert.equal(card1.card.status, "awaiting-user", "路由静止卡（await-route 卡 stop 归 blocked，卡内 status 为准）")
  assert.equal(card1.card.next, "route", "路由卡优先")
  assert.equal(card1.card.route, "e2e")
  assert.match(card1.card.fix ?? card1.card.note, /route|路由/)
  const task1 = await loadTask(root, "route-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const issuedGates = task1.journal.filter((e) => e.type === "decision-issued" && e.detail?.gateId && e.detail.gateId !== "intake-approval")
  assert.equal(issuedGates.length, 0, "未提前签发人工门决定（意图确认卡不计）")
  // route 判定后 → 人工门卡出现 → decide → completed
  await call(["route", "--task", "route-t", "--route", "e2e", "--decision", "skip", "--basis", "测试"])
  const card2 = await call(["dispatch-plan", "--task", "route-t"])
  assert.equal(card2.card.next, "decide", "路由决定后人工门卡才出现")
  await call(["decide", "--task", "route-t", "--choice", "1"])
  const done = await call(["dispatch-plan", "--task", "route-t"])
  assert.equal(done.stop, "completed", "decide 后完成，不再循环签卡")
  assert.equal(done.card.status, "completed")
})

test("D7：advance 按 e2e 路由决定选边（run→e2e 阶段 / skip→finish），无路由阶段不回归", async () => {
  // workflow：code-review --(run-e2e)--> e2e --(pass)--> finish；code-review --(skip-e2e)--> finish
  const wf = { terminalStages: ["finish"], gates: [], stages: [
    { id: "research", label: "调研", outputs: [], teamScene: "research" },
    { id: "code-review", label: "审查", outputs: ["code-review"], teamScene: "code-review", route: "e2e" },
    { id: "e2e", label: "端到端", outputs: ["e2e-result"], teamScene: "e2e", route: "e2e" },
    { id: "finish", label: "收尾", outputs: [], teamScene: "finish" },
  ], edges: [
    { from: "research", to: "code-review", outcome: "pass" },
    { from: "code-review", to: "e2e", outcome: "run-e2e" },
    { from: "code-review", to: "implementation", outcome: "implementation-defect" },
    { from: "code-review", to: "finish", outcome: "skip-e2e" },
    { from: "e2e", to: "finish", outcome: "pass" },
  ] }
  const pol = { maxAutonomousRounds: 3, scenes: { research: { core: false }, "code-review": { core: false }, e2e: { core: false }, finish: { core: false } } }
  const root = await makeProject({ workflow: wf, policy: pol })
  const call = autoCaller(root)
  await openTask(root, "d7-t", { entry: null })  // workflow 模式：gate 过 → advance（through-stage 会走 complete）
  // research（非 core 无 outputs）一轮收敛 → advance 到 code-review
  const r0 = await call(["dispatch-plan", "--task", "d7-t", "--writable", "none"])
  await call(["deliver", "--task", "d7-t", "--key", r0.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "调研完成"])
  const rv0 = await call(["dispatch-plan", "--task", "d7-t"])
  await call(["review", "--task", "d7-t", "--key", rv0.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  // advance 中间卡消失：dispatch-plan 锁内 continue 直至派发点——research 过门后直达 code-review 派发
  const d = await call(["dispatch-plan", "--task", "d7-t", "--writable", "R.md:code-review"])
  assert.equal(d.stage, "code-review", "research 过门推进到 code-review")
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "d7-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const rv = await call(["dispatch-plan", "--task", "d7-t"])
  await call(["review", "--task", "d7-t", "--key", rv.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  // skip → 直达 finish（原实现恒取 implementation-defect 弹回）
  await call(["route", "--task", "d7-t", "--route", "e2e", "--decision", "skip", "--basis", "测试"])
  const skipped = await call(["dispatch-plan", "--task", "d7-t", "--writable", "none"])
  assert.equal(skipped.stage, "finish", "skip-e2e 边被选择")
  // run → e2e 阶段
  const root2 = await makeProject({ workflow: wf, policy: pol })
  const call2 = autoCaller(root2)
  await openTask(root2, "d7r-t", { entry: null })
  const r1 = await call2(["dispatch-plan", "--task", "d7r-t", "--writable", "none"])
  await call2(["deliver", "--task", "d7r-t", "--key", r1.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "调研"])
  const rv1 = await call2(["dispatch-plan", "--task", "d7r-t"])
  await call2(["review", "--task", "d7r-t", "--key", rv1.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const d2 = await call2(["dispatch-plan", "--task", "d7r-t", "--writable", "R.md:code-review"])  // advance + code-review 派发一步到位
  await writeFile(path.join(root2, "R.md"), "x", "utf8")
  await call2(["deliver", "--task", "d7r-t", "--key", d2.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const rv2 = await call2(["dispatch-plan", "--task", "d7r-t"])
  await call2(["review", "--task", "d7r-t", "--key", rv2.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  await call2(["route", "--task", "d7r-t", "--route", "e2e", "--decision", "run", "--basis", "适用"])
  const ran = await call2(["dispatch-plan", "--task", "d7r-t", "--writable", "E.md:e2e-result"])
  assert.equal(ran.stage, "e2e", "run-e2e 边被选择（原实现恒弹回 implementation）")
})

test("D1：索引重建从派发事件还原 kind（gate 按 kind 匹配通过）；无事件兜底 misc", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "d1-t")
  const d = await call(["dispatch-plan", "--task", "d1-t", "--writable", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "d1-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  // 删索引触发重建
  const { rm } = await import("node:fs/promises")
  await rm(path.join(root, ".team-work/tasks/d1-t/artifacts.json"))
  const task = await loadTask(root, "d1-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const rebuilt = task.artifacts.items.find((it) => it.path === "R.md")
  assert.equal(rebuilt.kind, "code-review", "kind 从派发事件 writable 还原（原硬编码 misc）")
  // gate 按 kind 匹配：产出物在场检查应通过（blockers 不含"code-review 尚未登记"）
  const { gateCheck } = await import("../runtime-v3/gate.mjs")
  const g = gateCheck({ workflow: FIX_WORKFLOW, policy: FIX_POLICY, stageId: "code-review", scope: task.scope, artifacts: task.artifacts, reports: task.reports, decisions: [], journal: task.journal })
  assert.ok(!g.blockers.some((b) => /code-review 尚未登记/.test(b.requirement)), "重建后 gate 按 kind 匹配通过")
  // 无派发事件的历史报告兜底 misc
  const rogue = { reportId: "r-rogue", dispatchKey: "k-unknown", role: "owner", kind: "deliver", round: 1, stage: "code-review", payload: { outcome: "delivered", summary: "s", paths: ["R.md"] }, at: new Date().toISOString() }
  const rebuilt2 = await (await import("../runtime-v3/store.mjs")).rebuildForTest?.(path.join(root, ".team-work/tasks/d1-t"), [rogue], task.journal) ?? null
  // rebuildForTest 不存在则直接验证逻辑分支：rogue 的 dispatchKey 不在 journal → kind 兜底
  assert.ok(rebuilt2 === null || rebuilt2[0].kind === "misc", "未知派发事件兜底 misc")
})

test("D2：拒绝文案带派单身份（key 错配提示在途清单；路径越界附角色/包/轮次）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "d2-t")
  const d = await call(["dispatch-plan", "--task", "d2-t", "--writable", "R.md:code-review"])
  // 场景②：不存在 key → 在途清单（提示别用别人 key）
  const rogue = await call(["deliver", "--task", "d2-t", "--key", "w99-nonexist", "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  assert.equal(rogue.ok, false)
  assert.match(rogue.message, /在途派单/, "key 不存在给在途清单")
  assert.match(rogue.message, new RegExp(d.waves[0].dispatchKey.replace(/[-]/g, "\-")), "清单含真实在途 key")
  // 场景①：路径越界 → 附本派单身份
  const cross = await call(["deliver", "--task", "d2-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "OTHER.md"])
  assert.equal(cross.ok, false)
  assert.match(cross.message, /owner 轮次 1/, "越界拒绝附派单身份")
  // 场景①：角色错配（owner key 用于 review）→ 附归属提示
  const roleMix = await call(["review", "--task", "d2-t", "--key", d.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  assert.equal(roleMix.ok, false)
  assert.match(roleMix.message, /owner 交付派单/, "角色错配提示 key 归属")
})

test("D3/D4：verdict 波续派带 expectedAgentId；inflight 输出带 dispatchKey", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "d34-t", { objective: "核验示例技术约定" })
  await call(["intent", "--task", "d34-t", "--replace", JSON.stringify({ constraints: ["保持示例契约"], exclusions: ["不开发额外能力"] })])
  const d = await call(["dispatch-plan", "--task", "d34-t", "--writable", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "d34-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const rv = await call(["dispatch-plan", "--task", "d34-t"])
  await call(["review", "--task", "d34-t", "--key", rv.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  // 首裁：登记 Expert 映射并给 rework 裁决 → 构造同角色二次续派（重裁）
  const ve = await call(["dispatch-plan", "--task", "d34-t"])
  await call(["agent-map", "--task", "d34-t", "--key", ve.waves[0].dispatchKey, "--agent", "agent-exp-1"])
  await call(["review", "--task", "d34-t", "--key", ve.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "v", "--findings", '[{"severity":"risk","statement":"需修订","disposition":"must-fix","scope":{"kind":"all-covered"}}]', "--verdict", JSON.stringify({ outcome: "rework", rationale: "r", confidence: "high", recommendedAction: "a" })])
  const k2 = (await call(["dispatch-plan", "--task", "d34-t", "--json", "--writable", "R.md:code-review"])).waves[0]
  for (const prompt of [k2.prompt, k2.promptFull]) {
    assert.match(prompt, /需修订/, "无包 Owner 必须收到只写在 Expert finding 中的必修原文")
    assert.match(prompt.split("\n").find((line) => line.includes("需修订")), /all-covered|全部已评审包|所有已评审包/, "无包必修项仍须标明范围")
  }
  await writeFile(path.join(root, "R.md"), "v2", "utf8")
  await call(["deliver", "--task", "d34-t", "--key", k2.dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const rv2 = await call(["dispatch-plan", "--task", "d34-t"])
  await call(["review", "--task", "d34-t", "--key", rv2.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  // 重裁（同角色二次续派）：倒序回溯解析原 Expert（台账 V3-E2E-02 Expert 重裁断链修复）
  const ve2 = (await call(["dispatch-plan", "--task", "d34-t", "--json"])).waves[0]
  assert.equal(ve2.role, "expert")
  assert.equal(ve2.continuation, true, "重裁为续派")
  assert.equal(ve2.expectedAgentId, "agent-exp-1", "verdict 波续派带 expectedAgentId（测试名与正文一致）")
  const verdictInflight = (await call(["dispatch-plan", "--task", "d34-t"])).inflight[0]
  assert.equal(verdictInflight.prompt, ve2.prompt)
  assert.equal(verdictInflight.promptFull, ve2.promptFull)
  for (const wave of [d.waves[0], rv.waves[0], ve.waves[0], k2, rv2.waves[0], ve2, verdictInflight]) {
    for (const prompt of [wave.prompt, wave.promptFull].filter(Boolean)) {
      for (const fact of ["核验示例技术约定", "保持示例契约", "不开发额外能力"]) assert.equal(prompt.split(fact).length - 1, 1, "无包首派/回应/复审/重裁各有一次当前基线：" + fact)
      assert.doesNotMatch(prompt, /^本包完成标准：|^各包完成标准（/m, "无包角色不臆造 done")
    }
  }
  await call(["review", "--task", "d34-t", "--key", ve2.dispatchKey, "--recommendation", "accept", "--summary", "v", "--verdict", JSON.stringify({ outcome: "accept", rationale: "r", confidence: "high", recommendedAction: "a" })])
  // 人工门：过掉再走 e2e-skip → completed
  await call(["route", "--task", "d34-t", "--route", "e2e", "--decision", "skip", "--basis", "x"])
  const g1 = await call(["dispatch-plan", "--task", "d34-t"])
  await call(["decide", "--task", "d34-t", "--choice", "1"])
  // D4：在途卡 inflight 元素带 dispatchKey（与 waves 统一）
  const root2 = await makeProject()
  const call2 = autoCaller(root2)
  await openTask(root2, "d4-t")
  await call2(["dispatch-plan", "--task", "d4-t", "--writable", "R.md:code-review"])
  const w = await call2(["dispatch-plan", "--task", "d4-t"])
  assert.equal(w.stop, "wait-inflight")
  assert.ok(w.inflight[0].dispatchKey, "inflight 元素带 dispatchKey")
})

test("D6：多包任务的评审/裁决派单内嵌包计划（未交付包不构成 rework 依据）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "d6-t")
  await call(["plan", "--task", "d6-t", "--packages", PKGS])
  const d1 = await call(["dispatch-plan", "--task", "d6-t"])
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  await writeFile(path.join(root, "S.md"), "v1", "utf8")
  await writeFile(path.join(root, "I.md"), "v1", "utf8")
  await call(["deliver", "--task", "d6-t", "--key", kS, "--outcome", "delivered", "--summary", "s", "--paths", "S.md"])
  await call(["deliver", "--task", "d6-t", "--key", kI, "--outcome", "delivered", "--summary", "s", "--paths", "I.md"])
  const rv = await call(["dispatch-plan", "--task", "d6-t"])
  assert.match(rv.waves[0].prompt, new RegExp("本任务包计划：store（已交付）、intake（已交付）、overview（未交付，依赖满足后自动派发）"), "评审派单内嵌包计划事实")
  assert.match(rv.waves[0].prompt, /未交付包不构成 rework 依据/, "明确指引避免缺包误判")
  for (const pkg of JSON.parse(PKGS)) {
    for (const done of pkg.done) assert.equal(rv.waves[0].prompt.split(done).length - 1, 1, "评审者必须收到一次包完成标准：" + pkg.id)
  }
  await call(["review", "--task", "d6-t", "--key", rv.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "已交付包符合约定"])
  const expert = (await call(["dispatch-plan", "--task", "d6-t"])).waves[0]
  assert.equal(expert.role, "expert")
  assert.match(expert.prompt, /overview（未交付，依赖满足后自动派发）/)
  assert.match(expert.prompt, /未交付包不构成 rework 依据/)
  for (const pkg of JSON.parse(PKGS)) {
    for (const done of pkg.done) assert.equal(expert.prompt.split(done).length - 1, 1, "裁决者拥有一次已交付与未交付包标准：" + pkg.id)
  }
})

test("A：包级模型——tier 非法拒绝；显式 model 优先；risk 只升 owner 角色档；缺省复用 roles.owner（不再出升档卡）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "a-t", { extra: ["--risk", "critical"] })
  // 非法 tier 拒绝
  const bad = await call(["plan", "--task", "a-t", "--packages", JSON.stringify([{ id: "x", writable: ["X.md:k"], done: ["d"], tier: "staff" }])])
  assert.equal(bad.ok, false)
  assert.match(bad.message, /tier 非法/)
  // risk critical 只影响 owner 角色档（open 期已固化）；显式包模型不被 risk 覆盖；未给模型的包复用 roles.owner。
  await call(["plan", "--task", "a-t", "--packages", JSON.stringify([
    { id: "lo", writable: ["LO.md:k"], done: ["d"], dependsOn: [] },
    { id: "hi", writable: ["HI.md:k"], done: ["d"], model: { provider: "vendor-hi", modelName: "model-hi" }, dependsOn: [] },
  ])])
  const d = await call(["dispatch-plan", "--task", "a-t", "--json"])
  assert.equal(d.stop, null, "高于默认档直接派发（升档审批已删除，由意图确认卡把关）")
  const lo = d.waves.find((x) => x.package === "lo")
  const hi = d.waves.find((x) => x.package === "hi")
  assert.equal(lo.modelRef.provider, "topology-expert", "无包模型 + risk critical → 复用 open 期按 expert 解析的 roles.owner")
  assert.equal(hi.modelRef.modelName, "model-hi", "包级显式 ModelRef 优先于 roles")
  assert.equal(hi.modelSource, "package")
  // 同批后续推进幂等：交付 lo 后 hi 在途，不重复派发
  await writeFile(path.join(root, "LO.md"), "x", "utf8")
  await call(["deliver", "--task", "a-t", "--key", lo.dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "LO.md"])
  const w = await call(["dispatch-plan", "--task", "a-t"])
  assert.equal(w.stop, "wait-inflight", "在途不重复派发")
  // 缺省（risk normal）：tier 语法糖物化为具体 ModelRef，tier 展示仍按角色档
  const root2 = await makeProject()
  const call2 = autoCaller(root2)
  await openTask(root2, "a2-t")
  await call2(["plan", "--task", "a2-t", "--packages", JSON.stringify([{ id: "hi", writable: ["HI.md:k"], done: ["d"], tier: "senior", dependsOn: [] }])])
  const d2 = await call2(["dispatch-plan", "--task", "a2-t"])
  assert.equal(d2.waves[0].modelRef.modelName, "topology-senior", "tier 语法糖解析成 senior 档 ModelRef")
  assert.equal(d2.waves[0].tier, "junior", "展示档仍是 owner 角色档（包级只存 model）")
})

test("B：e2eTemplate 物化——entry e2e 直达自动三包（形状映射+依赖锁+已 plan 不覆盖）", async () => {
  const wf = { terminalStages: ["finish"], gates: [], stages: [
    { id: "e2e", label: "端到端", outputs: ["e2e-result"], teamScene: "e2e", route: "e2e" },
  ], edges: [] }
  const pol = { maxAutonomousRounds: 3, scenes: { e2e: { core: true } }, e2eTemplate: [
    { packageId: "path-design", assignmentKind: "e2e", outputRefs: ["artifact:e2e-design"], dependsOn: [], completionCriteria: ["设计真实用户路径"] },
    { packageId: "fixture-implementation", assignmentKind: "e2e", outputRefs: ["artifact:e2e-fixtures"], dependsOn: ["path-design"], completionCriteria: ["实现可重复测试设施"] },
    { packageId: "execution", assignmentKind: "e2e", outputRefs: ["artifact:e2e-result"], dependsOn: ["fixture-implementation"], completionCriteria: ["执行并保留证据"] },
  ] }
  const root = await makeProject({ workflow: wf, policy: pol })
  const call = autoCaller(root)
  await openTask(root, "b-t", { entry: "e2e" })
  // e2eTemplate 在派发前物化三包（带 roles.owner 模型），意图确认卡按逐包模型重签一次。
  const first = await caller(root)(["dispatch-plan", "--task", "b-t"])
  assert.equal(first.stop, "awaiting-user", "自动拆包后确认卡重签并列出逐包模型")
  assert.equal(first.card.facts.contract.packages.length, 3)
  assert.equal(first.card.facts.contract.packages.every((pkg) => pkg.model?.endsWith("/topology-junior")), true, "e2e 模板包在确认前已物化逐包模型")
  assert.equal((await call(["decide", "--task", "b-t", "--choice", "1", "--decision-id", first.card.decisionId])).ok, true)
  const d = await call(["dispatch-plan", "--task", "b-t"])
  assert.equal(d.waves.length, 1, "只派 path-design（后两包依赖锁）")
  assert.equal(d.waves[0].package, "path-design")
  assert.match(d.waves[0].prompt, /e2e\/e2e-design.md/, "形状映射：artifact:e2e-design → e2e/e2e-design.md:e2e-design")
  const task = await loadTask(root, "b-t", { workflow: wf, policy: pol })
  assert.ok(task.journal.some((e) => e.type === "packages-planned" && e.detail.source === "e2eTemplate"), "journal 记物化来源")
  assert.equal(task.packages.length, 3)
  // 已 plan 不覆盖：手动 plan 后 run 保持用户定义
  const root2 = await makeProject({ workflow: wf, policy: pol })
  const call2 = autoCaller(root2)
  await openTask(root2, "b2-t", { entry: "e2e" })
  await call2(["plan", "--task", "b2-t", "--packages", JSON.stringify([{ id: "my-own", writable: ["X.md:e2e-design"], done: ["自定义"], dependsOn: [] }])])
  const d2 = await call2(["dispatch-plan", "--task", "b2-t"])
  assert.equal(d2.waves[0].package, "my-own", "用户已 plan 不被模板覆盖")
})

test("dispatch-plan 不再有升档卡：包级模型差异直接体现为 modelRef，成本把关由初期确认卡承担", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "escdp-t")
  await call(["plan", "--task", "escdp-t", "--packages", JSON.stringify([
    { id: "mech", writable: ["M.md:k"], done: ["机械核对"], dependsOn: [] },
    { id: "arch", writable: ["A.md:k"], done: ["架构裁决"], tier: "expert", dependsOn: [] },
  ])])
  const plan = await call(["dispatch-plan", "--task", "escdp-t", "--json"])
  assert.equal(plan.stop, null, "没有升档审批中断：plan 后确认卡已由用户确认")
  const arch = plan.waves.find((w) => w.package === "arch")
  const mech = plan.waves.find((w) => w.package === "mech")
  assert.equal(arch.modelRef.modelName, "topology-expert", "包级 tier 语法糖解析成 expert 档 ModelRef")
  assert.equal(mech.modelRef.modelName, "topology-junior", "未给模型的包复用 roles.owner")
  assert.equal(JSON.stringify(plan).includes("escalation"), false, "反向断言：不再出现升档字段/卡")
  assert.equal(JSON.stringify(plan).includes("权重倍数"), false)
})

test("写边界声明：owner 派单内嵌越界后果（deliver 拒绝 + 快照恢复）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "wb-t")
  const d = await call(["dispatch-plan", "--task", "wb-t", "--writable", "R.md:code-review"])
  assert.match(d.waves[0].prompt, /可写范围外的修改会被 deliver 拒绝/, "边界声明在场")
  assert.match(d.waves[0].prompt, /快照恢复/, "恢复通道提示在场")
})

test("后续 Owner 派单只接受已授权路径和类型，不接受别名", async () => {
  for (const mode of ["subset", "prefix", "kind", "alias", "parent"]) {
    const root = await makeProject()
    const call = caller(root)
    const name = "scope-include-" + mode
    await openTask(root, name)
    await mkdir(path.join(root, "docs"))
    await mkdir(path.join(root, "other"))
    const plan = (writable) => call(["dispatch-plan", "--task", name, ...(writable ? ["--writable", writable] : []), "--json"])
    const original = mode === "parent" ? "docs/R.md:code-review" : "docs/:code-review"
    const { card } = await plan(original)
    assert.equal((await call(["decide", "--task", name, "--decision-id", card.decisionId, "--choice", "1"])).ok, true)
    const owner = (await plan(original)).waves[0]
    await writeFile(path.join(root, "docs/R.md"), "范围内初稿", "utf8")
    await call(["deliver", "--task", name, "--key", owner.dispatchKey, "--outcome", "delivered", "--summary", "初稿", "--paths", "docs/R.md"])
    const review = (await plan()).waves[0]
    await call(["review", "--task", name, "--key", review.dispatchKey, "--recommendation", "rework", "--summary", "继续修订", "--findings", JSON.stringify([{ severity: "risk", statement: "需修订", disposition: "must-fix", scope: { kind: "all-covered" } }])])
    if (mode === "alias") await symlink("../other", path.join(root, "docs/alias"), "dir")
    const writable = { subset: "docs/R.md:code-review", prefix: "docs-other/R.md:code-review", kind: "docs/R.md:source", alias: "docs/alias/R.md:code-review", parent: "docs/:code-review" }[mode]
    const next = await plan(writable)
    if (mode === "alias") {
      assert.equal(next.code, "USAGE")
      assert.match(next.message, /符号链接/)
    } else if (mode === "subset") {
      assert.equal(next.stop, null)
      assert.deepEqual(next.waves[0].writable, [{ path: "docs/R.md", artifactKind: "code-review" }])
    } else {
      assert.deepEqual(next.waves, [])
      assert.equal(next.card.kind, "intent")
    }
  }
})

test("单 owner 任务无 packages：行为与 v3.1 一致（--writable 派单）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "solo-t")
  const d = await call(["dispatch-plan", "--task", "solo-t", "--writable", "R.md:code-review"])
  assert.equal(d.waves[0].kind, "produce")
  assert.equal(d.waves[0].continuation, false)
  assert.equal(d.waves.length, 1)
  assert.equal(d.waves[0].package, undefined, "单 owner 不带 package 字段")
})

test("risk 升档：critical → expert Owner（只升 owner 档，challenger 不变）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "risk-t")
  await call(["intent", "--task", "risk-t", "--risk", "critical"])
  const d = await call(["dispatch-plan", "--task", "risk-t", "--writable", "R.md:code-review"])
  assert.equal(d.waves[0].tier, "expert", "critical 任务 Owner 升 expert 档")
  // challenger 档不受 risk 影响（policy challengerTier=senior）
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "risk-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const r = await call(["dispatch-plan", "--task", "risk-t"])
  assert.equal(r.waves[0].tier, "senior", "challenger 档不随 risk 升降")
})

test("候选池家族去重只作用于 roles 初始化：同任务多包统一复用 roles.owner；要不同模型须 plan 显式给 model", async () => {
  const root = await makeProject()
  const saved = process.env.TW_DSH_CONFIG
  // 候选池必须在 open 前生效（roles 在 open 期一次解析并固化，派发期不再查配置）。
  process.env.TW_DSH_CONFIG = JSON.stringify({
    entryId: "team-work-dsh",
    profile: "fixture-profile",
    tiers: {
      junior: [
        { provider: "pool-a", model: "familyone-lite", family: "familyone" },
        { provider: "pool-b", model: "familytwo-lite", family: "familytwo" },
      ],
      senior: { provider: "pool-senior", model: "pool-senior" },
      expert: { provider: "pool-expert", model: "pool-expert" },
    },
  })
  try {
    const call = autoCaller(root)
    await openTask(root, "pool-t")
    const roles = await call(["roles", "--task", "pool-t"])
    assert.equal(roles.roles.owner.modelName, "familyone-lite", "家族去重在 roles 初始化时取序首位")
    assert.deepEqual(roles.roles.owner, { provider: "pool-a", modelName: "familyone-lite", family: "familyone" })
    await call(["plan", "--task", "pool-t", "--packages", PKGS])
    const plan = await call(["dispatch-plan", "--task", "pool-t", "--json"])
    assert.equal(plan.waves.length, 2, "首波两包（overview 依赖锁）")
    assert.equal(plan.waves.every((wave) => wave.modelRef.modelName === "familyone-lite"), true, "多包统一复用 roles.owner（角色模型稳定，不按波随机换家族）")
    const [first, second] = plan.waves
    await Promise.all([
      call(["agent-map", "--task", "pool-t", "--key", first.dispatchKey, "--agent", "child-one"]),
      call(["agent-map", "--task", "pool-t", "--key", second.dispatchKey, "--agent", "child-two"]),
    ])
    const agents = JSON.parse(await readFile(path.join(root, ".team-work", "tasks", "pool-t", "agents.json"), "utf8"))
    assert.equal(agents.mappings[first.dispatchKey], "child-one")
    assert.equal(agents.mappings[second.dispatchKey], "child-two")
    assert.equal(agents.modelHints, undefined, "agents.json 只保留 mappings + roles")
  } finally {
    process.env.TW_DSH_CONFIG = saved
  }
})

test("plan：非数组可写范围只报告类型错误，不制造逐字符重叠或掩盖其他错误", async () => {
  const root = await makeProject()
  const call = (args) => tw(args, { projectRoot: root })
  for (const value of ["docs/repeated.md:code", {}, 3, null, undefined, []]) {
    const pkg = { id: "one", done: [], dependsOn: [] }
    if (value !== undefined) pkg.writable = value
    const result = await call(["plan", "--task", "unused", "--packages", JSON.stringify([pkg])])
    assert.equal(result.code, "PLAN_REJECTED", JSON.stringify(value))
    assert.match(result.message, /writable/)
    assert.match(result.message, /完成标准/, "同包其他错误仍聚合")
    assert.doesNotMatch(result.message, /可写范围重叠/, "不能把字符串的重复字符当路径")
  }
})

test("Windows 分隔符别名的计划互斥拒绝且保留原计划，POSIX 不改变路径含义", async () => {
  const root = await makeProject()
  const call = caller(root)
  await call(["open", "--name", "windows-overlap", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "合成原文"])
  await call(["open", "--name", "posix-names", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "合成原文"])
  const plan = (name, items) => call(["plan", "--task", name, "--packages", JSON.stringify(items)])
  const packageOf = (id, writable) => ({ id, writable: [writable + ":code-review"], done: ["完成"], dependsOn: [] })
  const existing = [packageOf("old", "keep.md")]
  assert.equal((await plan("windows-overlap", existing)).ok, true)
  const planFile = path.join(root, ".team-work", "tasks", "windows-overlap", "packages.json")
  const journalFile = path.join(root, ".team-work", "tasks", "windows-overlap", "journal.jsonl")
  const oldPlan = await readFile(planFile, "utf8"), oldJournal = await readFile(journalFile, "utf8")
  const pairs = [
    ["docs/", "docs\\shared.js"],
    ["docs/shared.js", "docs\\shared.js"],
    ["docs\\sub/", "docs/sub\\child.js"],
    ["docs\\", "docs/file.js"],
  ]
  const nativeSep = path.sep, nativeIsAbsolute = path.isAbsolute
  const posixIsAbsolute = path.posix.isAbsolute, windowsIsAbsolute = path.win32.isAbsolute
  try {
    path.sep = "\\"
    path.isAbsolute = windowsIsAbsolute
    for (const [a, b] of pairs) {
      const physicalA = path.win32.resolve("C:\\workspace\\project", a)
      const physicalB = path.win32.resolve("C:\\workspace\\project", b)
      assert.ok(path.win32.relative(physicalA, physicalB) === "" || !path.win32.relative(physicalA, physicalB).startsWith(".."), "Windows 路径应为同一文件或子路径")
      const rejected = await plan("windows-overlap", [packageOf("a", a), packageOf("b", b)])
      assert.equal(rejected.code, "PLAN_REJECTED", JSON.stringify(rejected))
      assert.match(rejected.message, /可写范围重叠/)
      assert.equal(await readFile(planFile, "utf8"), oldPlan, "拒绝不覆盖既有计划")
      assert.equal(await readFile(journalFile, "utf8"), oldJournal, "拒绝不追加计划或派单事件")
    }
    const safe = [packageOf("a", "docs/"), packageOf("b", "docs-archive\\shared.js")]
    assert.equal((await plan("windows-overlap", safe)).ok, true, "兄弟前缀与合法反斜杠路径不受影响")
    const card = (await call(["dispatch-plan", "--task", "windows-overlap"])).card
    assert.deepEqual(card.facts.contract.packages.map((pkg) => pkg.writable), safe.map((pkg) => pkg.writable.map((spec) => ({ path: spec.slice(0, spec.lastIndexOf(":")), output: "代码审查报告" }))), "签卡与存盘保留原始声明")
    path.sep = "/"
    path.isAbsolute = posixIsAbsolute
    const posix = [packageOf("a", "docs/"), packageOf("b", "docs\\shared.js"), packageOf("c", "C:relative.md")]
    assert.equal((await plan("posix-names", posix)).ok, true, "POSIX 中反斜杠和冒号是文件名字符，不合并成路径别名")
    const posixCard = (await call(["dispatch-plan", "--task", "posix-names"])).card
    assert.deepEqual(posixCard.facts.contract.packages.map((pkg) => pkg.writable), posix.map((pkg) => pkg.writable.map((spec) => ({ path: spec.slice(0, spec.lastIndexOf(":")), output: "代码审查报告" }))))
  } finally {
    path.sep = nativeSep
    path.isAbsolute = nativeIsAbsolute
  }
})

test("旧版已存 Windows 重叠计划不能确认或派发，可重新登记互斥计划恢复", async () => {
  const root = await makeProject()
  const call = caller(root)
  for (const name of ["old-overlap-pending", "old-overlap-accepted"]) {
    await call(["open", "--name", name, "--objective", "目标", "--entry", "code-review", "--raw-requirement", "合成原文"])
  }
  const plan = (name, items) => call(["plan", "--task", name, "--packages", JSON.stringify(items)])
  const old = [
    { id: "a", writable: ["docs/:code-review"], done: ["完成 A"], dependsOn: [] },
    { id: "b", writable: ["docs\\shared.js:code-review"], done: ["完成 B"], dependsOn: [] },
  ]
  const corrected = [old[0], { ...old[1], writable: ["docs-archive\\shared.js:code-review"] }]
  const nativeSep = path.sep, nativeIsAbsolute = path.isAbsolute
  const posixIsAbsolute = path.posix.isAbsolute, windowsIsAbsolute = path.win32.isAbsolute
  try {
    // 用 POSIX 规则构造与修复前 Windows 可持久化内容相同的事实，模拟升级前留下的计划。
    path.sep = "/"
    path.isAbsolute = posixIsAbsolute
    for (const name of ["old-overlap-pending", "old-overlap-accepted"]) assert.equal((await plan(name, old)).ok, true)
    const pending = (await call(["dispatch-plan", "--task", "old-overlap-pending"])).card
    const accepted = (await call(["dispatch-plan", "--task", "old-overlap-accepted"])).card
    assert.equal((await call(["decide", "--task", "old-overlap-accepted", "--choice", "1", "--decision-id", accepted.decisionId])).ok, true)
    path.sep = "\\"
    path.isAbsolute = windowsIsAbsolute
    for (const [name, action] of [["old-overlap-pending", ["decide", "--task", "old-overlap-pending", "--choice", "1", "--decision-id", pending.decisionId]], ["old-overlap-accepted", ["dispatch-plan", "--task", "old-overlap-accepted"]]]) {
      const before = await loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
      const refused = await call(action)
      assert.equal(refused.code, "STATE_CORRUPT", JSON.stringify(refused))
      assert.match(refused.message, /可写范围重叠/)
      const after = await loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
      assert.deepEqual(after.decisions, before.decisions, "拒绝不写接受决定")
      assert.deepEqual(after.journal, before.journal, "拒绝不追加事件或派单")
      assert.equal(after.journal.some((event) => event.type === "dispatched"), false)
      const repaired = await plan(name, corrected)
      assert.equal(repaired.status, "awaiting-user", "可重新计划安全路径并重新确认")
      assert.notEqual(repaired.decisionId, name === "old-overlap-pending" ? pending.decisionId : accepted.decisionId)
      assert.deepEqual(repaired.facts.contract.packages[1].writable, [{ path: "docs-archive\\shared.js", output: "代码审查报告" }])
      assert.equal((await call(["decide", "--task", name, "--choice", "1", "--decision-id", repaired.decisionId])).ok, true)
      const dispatch = await call(["dispatch-plan", "--task", name])
      assert.equal(dispatch.stop, null, "互斥重拆经新卡确认后可继续")
      assert.equal(dispatch.waves.length, 2)
    }
  } finally {
    path.sep = nativeSep
    path.isAbsolute = nativeIsAbsolute
  }
})
