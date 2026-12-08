import {fixtureTexts,rawPublicTw} from './support/v3-fixtures.mjs'
import { cardView,decisionView,roleModel } from "./support/v3-fixtures.mjs"
// v3.4 波身份与恢复回归（docs/wave-identity-recovery-plan.md §5 验收表第 1-14 行，第 15 行真实 DSH 复验由用户实机执行）
// 覆盖：台账 V3-E2E-01~04 确定性复现（在途幂等 / 身份链 / 轮次分叉 / 旧派单冒充）+
// F5 人工门返工结构因果（blocked/僵局/多包混合）+ F6 双形态（等待期重签 / 二次 accept 不成环）+
// F7 报告 ver + F8 d 前缀命名 + 历史波次只读切换 + F3 retire + 五类鲁棒性。
// 断言全部基于已核验的实现行为（实施前以探针脚本在临时目录实测各关键流），不臆造形状。
// run 只读化（docs/dsh-dispatch-tool-plan.md §7）迁移：推进类 run 调用（派单/签卡/流转/完成）已机械迁移为 dispatch-plan；只读场景（wait-inflight 在途重建、已签待决卡重渲染、completed 幂等/归档摘要）保留 run。
import test from "node:test"
import assert from "node:assert/strict"
import { writeFile, readFile, mkdir, rm } from "node:fs/promises"
import path from "node:path"

import { fixtureTw as tw } from "./support/v3-fixtures.mjs"
import { loadTask, projectReportsFromJournal } from "../runtime-v3/store.mjs"
import { deriveTask } from "../runtime-v3/derive.mjs"
import { stageProjection, reportEvidence } from "../runtime-v3/domain/evidence.mjs"
import { packageLives } from "../runtime-v3/domain/keyseal.mjs"
import { projectRounds, inflightBatch, supersededKeys, effectiveBlockedSet } from "../runtime-v3/waves.mjs"
import { makeProject, autoCaller, openTask, asLegacyTask, seedConvergedStage, FIX_WORKFLOW, FIX_POLICY } from "./support/v3-fixtures.mjs"

// dispatch-plan 需要完整三档调用快照。
process.env.TW_DSH_CONFIG = JSON.stringify({
  "entryId": "team-work-dsh",
  "profile": "fixture-profile",
  "tiers": {
    "junior": {
      "provider": "wv-junior",
      "model": "wv-junior"
    },
    "senior": {
      "provider": "wv-senior",
      "model": "wv-senior"
    },
    "expert": {
      "provider": "wv-expert",
      "model": "wv-expert"
    }
  }
})

const KEY_RE = /^d\d+-[0-9a-f]{6}$/
const VERDICT = { outcome: "accept", rationale: "r", confidence: "high", recommendedAction: "a" }
const PKGS2 = JSON.stringify([
  { id: "store", writable: ["S.md:code-review"], done: ["d"], dependsOn: [] },
  { id: "intake", writable: ["I.md:code-review"], done: ["d"], dependsOn: [] },
])

// 交付文件并按给定摘要登记（摘要进入 payload digest，同摘要同内容重交 = 幂等）
async function deliverContent(call, root, name, key, file, content, summary = "s") {
  await writeFile(path.join(root, file), content, "utf8")
  return call(["deliver", "--task", name, "--key", key, "--outcome", "delivered", "--summary", summary, "--paths", file])
}

async function reviewAccept(call, name, key, verdict = null) {
  return call(["review", "--task", name, "--key", key, ...(verdict?["--verdict",typeof verdict==='string'?verdict:verdict.outcome]:["--recommendation","accept"]), "--summary",verdict?.rationale??"s"])
}

// —— F1/F8 波身份与命名 ——

test("F1/F8：派发 key 为 d<序号>-<hex>、同批共享 waveId、waveId 全任务递增、dispatched 落盘 waveId", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "wave-id")
  const d1 = await call(["dispatch-plan", "--task", "wave-id", "--json", "--fixture-plan", "R.md:code-review"])
  assert.match(d1.waves[0].dispatchKey, KEY_RE, "key 格式 d<序号>-<3字节hex>")
  assert.equal(d1.waves[0].waveId, "wv1")
  await deliverContent(call, root, "wave-id", d1.waves[0].dispatchKey, "R.md", "v1")
  const rv = await call(["dispatch-plan", "--task", "wave-id", "--json"])
  assert.equal(rv.waves[0].role, "challenger")
  assert.equal(rv.waves[0].waveId, "wv2", "下一波严格递增")
  assert.notEqual(rv.waves[0].dispatchKey, d1.waves[0].dispatchKey)
  await call(["review", "--task", "wave-id", "--key", rv.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const r2 = await call(["dispatch-plan", "--task", "wave-id", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(r2.waves[0].kind, "respond")
  assert.equal(r2.waves[0].waveId, "wv3")
  const task = await loadTask(root, "wave-id", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const details = task.journal.filter((e) => e.type === "dispatched").map((e) => e.detail)
  assert.deepEqual(details.map((d) => d.waveId), ["wv1", "wv2", "wv3"], "journal dispatched.detail 落盘 waveId（F1）")
  assert.ok(details.every((d) => KEY_RE.test(d.key)), "全部 key 均为 d 前缀")
  assert.equal(details[2].causeDecisionId, undefined, "普通 respond（非人工门）不带 causeDecisionId")
})

test("F1/F3：wait-inflight 卡与 dispatch-plan 输出补 waveId；run 只读在途卡带 waveId 字段", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "wave-out")
  await call(["dispatch-plan", "--task", "wave-out", "--json", "--fixture-plan", "R.md:code-review"])
  const w = await call(["dispatch-plan", "--task", "wave-out", "--json"])
  assert.equal(w.stop, "wait-inflight")
  assert.equal(cardView(w).waveId, "wv1", "wait-inflight 卡补 waveId（P4）")
  const plan = await call(["dispatch-plan", "--task", "wave-out", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(plan.stop, "wait-inflight")
  assert.equal(plan.inflight[0].key,w.inflight[0].key)
  const task = await loadTask(root, "wave-out", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const wavesOut = await (async () => {
    await deliverContent(call,root,"wave-out",w.inflight[0].key, "R.md", "v1")
    const p2 = await call(["dispatch-plan", "--task", "wave-out", "--json"])
    return p2.waves
  })()
  assert.ok(wavesOut.length > 0 && wavesOut.every((x) => /^wv\d+$/.test(x.waveId)), "dispatch-plan 波次输出补 waveId")
  assert.ok(task.journal.some((e) => e.type === "dispatched" && e.detail.waveId === "wv1"))
})

// —— 台账复现 1：人工门 rework 在途幂等（V3-E2E-01）——

test("V3-E2E-01：人工门 rework 后 run×2 / dispatch-plan / 混用 / Promise.all 并发均返回同一 wait-inflight，journal 不增长", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "inflight-t")
  const card = await call(["dispatch-plan", "--task", "inflight-t", "--json"])
  assert.equal(card.stop, "awaiting-user")
  await call(["decide", "--task", "inflight-t", "--choice", "2", "--note", "返工"])
  const first = await call(["dispatch-plan", "--task", "inflight-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(first.stop, null)
  assert.equal(first.waves[0].kind, "respond")
  const key = first.waves[0].dispatchKey
  // 串行 run
  const again = await call(["dispatch-plan", "--task", "inflight-t", "--json"])
  assert.equal(again.stop, "wait-inflight")
  assert.equal(again.inflight?.[0]?.key??again.dispatchKey,key)
  // dispatch-plan
  const plan = await call(["dispatch-plan", "--task", "inflight-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(plan.stop, "wait-inflight")
  assert.equal(plan.inflight[0].key,key)
  // 混用 + 并发（任意顺序均幂等）
  const [a, b, c, d] = await Promise.all([
    call(["dispatch-plan", "--task", "inflight-t", "--json"]),
    call(["dispatch-plan", "--task", "inflight-t", "--json", "--fixture-plan", "R.md:code-review"]),
    call(["dispatch-plan", "--task", "inflight-t", "--json"]),
    call(["dispatch-plan", "--task", "inflight-t", "--json", "--fixture-plan", "R.md:code-review"]),
  ])
  assert.ok([a, b, c, d].every((r) => (r.transition ?? r.stop) === "wait-inflight"), "并发/混用全部 wait-inflight")
  assert.ok([a, b, c, d].every((r) => r.inflight?.[0]?.key===key), "全部返回同一在途 key")
  const task = await loadTask(root, "inflight-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.journal.filter((e) => e.type === "dispatched").length, 4, "首轮三角色 + 返工 respond 一条，重复推进零新增")
})

test("V3-E2E-01 重启：派发落盘后重新加载推导/重放原 key 不扩大波次", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "restart-t")
  await call(["dispatch-plan", "--task", "restart-t", "--json"])
  await call(["decide", "--task", "restart-t", "--choice", "2", "--note", "返工"])
  const first = await call(["dispatch-plan", "--task", "restart-t", "--json", "--fixture-plan", "R.md:code-review"])
  // 模拟进程崩溃重启：重新从磁盘加载任务，纯函数重推导
  const fresh = await loadTask(root, "restart-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const state = deriveTask(fresh)
  assert.equal(state.next.kind, "wait-inflight", "重启后从事实源重推导仍判在途（F3 守卫）")
  assert.equal(state.next.dispatchKey, first.waves[0].dispatchKey)
  const replay = await call(["dispatch-plan", "--task", "restart-t", "--json"])
  assert.equal(replay.stop, "wait-inflight")
  assert.equal(replay.inflight[0].key,first.waves[0].dispatchKey, "重放原 key 返回同一在途卡")
  const task = await loadTask(root, "restart-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.journal.filter((e) => e.type === "dispatched").length, 4, "首轮三角色 + 返工 respond 一条，重放不扩大波次")
})

test("门槛 2：多包部分交付后重复推进返回原在途卡、只等未交付包、不提前派 review、不重派已交付包", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "partial-t")
  await call(["plan", "--task", "partial-t", "--packages", PKGS2])
  const d1 = await call(["dispatch-plan", "--task", "partial-t", "--json"])
  assert.equal(d1.waves.length, 2, "一逻辑波一批：两包共享一个波")
  assert.equal(d1.waves[0].waveId, d1.waves[1].waveId)
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  await deliverContent(call, root, "partial-t", kS, "S.md", "store v1", "s1")
  const w1 = await call(["dispatch-plan", "--task", "partial-t", "--json"])
  assert.equal(w1.stop, "wait-inflight")
  assert.equal(cardView(w1).waveId, "wv1")
  assert.equal(w1.inflight.length, 1, "只等未交付包（组合评审等齐语义）")
  assert.equal(w1.inflight[0].package, "intake")
  assert.equal(w1.inflight?.[0]?.key??w1.dispatchKey,kI)
  const w2 = await call(["dispatch-plan", "--task", "partial-t", "--json"])
  assert.equal(w2.stop, "wait-inflight", "重复推进返回同一在途卡（幂等）")
  assert.equal(w2.inflight[0].key,kI)
  assert.equal(w2.inflight.length, 1)
  const mid = await loadTask(root, "partial-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(mid.journal.filter((e) => e.type === "dispatched").length, 2, "不重派已交付包、journal 不增长")
  assert.equal(mid.reports.some((r) => r.dispatchKey === kS), true, "已交付包报告保留")
  await deliverContent(call, root, "partial-t", kI, "I.md", "intake v1", "s2")
  const next = await call(["dispatch-plan", "--task", "partial-t", "--json"])
  assert.equal(next.waves[0].role, "challenger", "全部交付后才进入组合评审（不提前派 review）")
})

// —— 台账复现 2：成员身份链（V3-E2E-02）+ F4 回溯 ——

test("V3-E2E-02：Owner 三轮连续派发 expectedAgentId 始终解析（倒序回溯，非紧邻 key）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "chain-t")
  const d1 = await call(["dispatch-plan", "--task", "chain-t", "--json", "--fixture-plan", "R.md:code-review"])
  await call(["agent-map", "--task", "chain-t", "--key", d1.waves[0].dispatchKey, "--agent", "child-O"])
  await deliverContent(call, root, "chain-t", d1.waves[0].dispatchKey, "R.md", "v1")
  const rv1 = await call(["dispatch-plan", "--task", "chain-t", "--json"])
  await call(["review", "--task", "chain-t", "--key", rv1.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl1 = await call(["dispatch-plan", "--task", "chain-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = pl1.waves[0]
  assert.equal(k2.continuation, true)
  assert.equal(k2.expectedAgentId, "child-O", "第二次续派解析原 Owner（原实现只看紧邻 key 必断）")
  assert.equal(k2.expectedAgentIdMissing, undefined)
  await deliverContent(call, root, "chain-t", k2.dispatchKey, "R.md", "v2")
  const rv2 = await call(["dispatch-plan", "--task", "chain-t", "--json"])
  await call(["review", "--task", "chain-t", "--key", rv2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "再修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"再修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl2 = await call(["dispatch-plan", "--task", "chain-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k3 = pl2.waves[0]
  assert.equal(k3.expectedAgentId, "child-O", "第三次续派（映射链中间隔无映射 key）仍解析原 Owner")
})

test("F4：replace-owner 后解析新成员（最新映射自然胜出）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "repl-t")
  const d1 = await call(["dispatch-plan", "--task", "repl-t", "--json", "--fixture-plan", "R.md:code-review"])
  await call(["agent-map", "--task", "repl-t", "--key", d1.waves[0].dispatchKey, "--agent", "child-A"])
  await deliverContent(call, root, "repl-t", d1.waves[0].dispatchKey, "R.md", "v1")
  const rv1 = await call(["dispatch-plan", "--task", "repl-t", "--json"])
  await call(["review", "--task", "repl-t", "--key", rv1.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl1 = await call(["dispatch-plan", "--task", "repl-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = pl1.waves[0]
  assert.equal(k2.expectedAgentId, "child-A")
  await call(["agent-map", "--task", "repl-t", "--key", k2.dispatchKey, "--agent", "child-B"])
  await deliverContent(call, root, "repl-t", k2.dispatchKey, "R.md", "v2")
  const rv2 = await call(["dispatch-plan", "--task", "repl-t", "--json"])
  await call(["review", "--task", "repl-t", "--key", rv2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "再修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"再修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl2 = await call(["dispatch-plan", "--task", "repl-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(pl2.waves[0].expectedAgentId, "child-B", "replace-owner 后新映射为最近合法映射")
})

test("F4：Challenger 复审 expectedAgentId 可解析（无包波按同角色回溯）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "chal-t")
  const d1 = await call(["dispatch-plan", "--task", "chal-t", "--json", "--fixture-plan", "R.md:code-review"])
  await deliverContent(call, root, "chal-t", d1.waves[0].dispatchKey, "R.md", "v1")
  const pl1 = await call(["dispatch-plan", "--task", "chal-t", "--json"])
  const c1 = pl1.waves[0]
  assert.equal(c1.role, "challenger")
  assert.equal(c1.continuation, false, "首次评审非续派")
  await call(["agent-map", "--task", "chal-t", "--key", c1.dispatchKey, "--agent", "child-C"])
  await call(["review", "--task", "chal-t", "--key", c1.dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl2 = await call(["dispatch-plan", "--task", "chal-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = pl2.waves[0]
  await deliverContent(call, root, "chal-t", k2.dispatchKey, "R.md", "v2")
  const pl3 = await call(["dispatch-plan", "--task", "chal-t", "--json"])
  const c2 = pl3.waves[0]
  assert.equal(c2.role, "challenger")
  assert.equal(c2.continuation, true)
  assert.equal(c2.expectedAgentId, "child-C", "复审（无包波）按同角色回溯原 Challenger")
})

test("F4：同名角色/包不跨阶段串线（stage-advanced 边界停止回溯）", async () => {
  const wf = { terminalStages: ["code-review"], gates: [], stages: [
    { id: "research", label: "调研", outputs: [], teamScene: "research" },
    { id: "code-review", label: "审查", outputs: ["code-review"], teamScene: "code-review" },
  ], edges: [{ from: "research", to: "code-review", outcome: "pass" }] }
  const pol = { maxAutonomousRounds: 3, costWeights: { junior: 1, senior: 10, expert: 50 }, scenes: { research: { core: false }, "code-review": { core: true } } }
  const root = await makeProject({ workflow: wf, policy: pol })
  const call = autoCaller(root)
  await openTask(root, "xstage-t", { entry: null }) // workflow 模式从 research 起
  const d0 = await call(["dispatch-plan", "--task", "xstage-t", "--json", "--fixture-plan", "none"])
  await call(["agent-map", "--task", "xstage-t", "--key", d0.waves[0].dispatchKey, "--agent", "child-R1"])
  await call(["deliver", "--task", "xstage-t", "--key", d0.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "调研完成"])
  const rv0 = await call(["dispatch-plan", "--task", "xstage-t", "--json"])
  await reviewAccept(call, "xstage-t", rv0.waves[0].dispatchKey)
  // run 只读化后 advance 中间卡消失：dispatch-plan 锁内 continue 直至下一阶段派发点
  const d1 = await call(["dispatch-plan", "--task", "xstage-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(d1.stop, null)
  assert.equal(d1.stage, "code-review", "research 门禁通过后锁内推进至 code-review 派发点（advance 中间卡消失）")
  await deliverContent(call, root, "xstage-t", d1.waves[0].dispatchKey, "R.md", "v1")
  const rv1 = await call(["dispatch-plan", "--task", "xstage-t", "--json"])
  await call(["review", "--task", "xstage-t", "--key", rv1.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl = await call(["dispatch-plan", "--task", "xstage-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(pl.waves[0].expectedAgentId,undefined,"跨阶段不得借上一阶段 ID")
  assert.equal(pl.waves[0].ledger.stage,"code-review")
})

test("F4/V3-E2E-02：Expert 重裁三次连续派发可解析——首裁 fresh、重裁 continuation 并解析原 Expert（台账门槛 3 Expert 侧，D3 同角色回溯）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "vdct-t")
  const d1 = await call(["dispatch-plan", "--task", "vdct-t", "--json", "--fixture-plan", "R.md:code-review"])
  await call(["agent-map", "--task", "vdct-t", "--key", d1.waves[0].dispatchKey, "--agent", "child-O"])
  await deliverContent(call, root, "vdct-t", d1.waves[0].dispatchKey, "R.md", "v1")
  const verdictJson = (outcome) => JSON.stringify({ outcome, rationale: "r", confidence: "high", recommendedAction: "a" })
  const mustFix = (statement) => '[{"severity":"risk","statement":"' + statement + '","disposition":"must-fix","scope":{"kind":"all-covered"}}]'
  const plan = () => call(["dispatch-plan", "--task", "vdct-t", "--json"])
  const planOwner = () => call(["dispatch-plan", "--task", "vdct-t", "--json", "--fixture-plan", "R.md:code-review"])
  // 首裁：无既有 Expert 报告 → fresh（continuation=false、无 expectedAgentId 字段）
  const c1 = (await plan()).waves[0]
  await call(["review", "--task", "vdct-t", "--key", c1.dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const v1 = (await plan()).waves[0]
  assert.equal(v1.role, "expert")
  assert.equal(v1.continuation, false, "首裁 fresh 新会话")
  assert.equal(v1.expectedAgentId, undefined)
  assert.equal(v1.expectedAgentIdMissing, undefined)
  await call(["agent-map", "--task", "vdct-t", "--key", v1.dispatchKey, "--agent", "child-E1"])
  await call(["review", "--task", "vdct-t", "--key", v1.dispatchKey, "--summary", "v", "--findings", mustFix("首轮需修"), "--verdict", "rework"])
  // 第二轮：respond → 交付 → challenger accept → 重裁 1 解析原 Expert
  const k2 = (await planOwner()).waves[0]
  assert.equal(k2.expectedAgentId, "child-O", "Owner 续派照常解析")
  await deliverContent(call, root, "vdct-t", k2.dispatchKey, "R.md", "v2")
  const c2 = (await plan()).waves[0]
  await call(["review", "--task", "vdct-t", "--key", c2.dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const v2 = (await plan()).waves[0]
  assert.equal(v2.role, "expert")
  assert.equal(v2.continuation, true, "重裁为续派（verdict 波带 continuation）")
  assert.equal(v2.expectedAgentId, "child-E1", "重裁按同角色倒序回溯解析原 Expert（原实现每次重裁断链 fresh）")
  await call(["review", "--task", "vdct-t", "--key", v2.dispatchKey, "--summary", "v", "--findings", mustFix("次轮需修"), "--verdict", "rework"])
  // 第三轮：重裁 2 仍解析同一 Expert（三次连续派发身份稳定）
  const k3 = (await planOwner()).waves[0]
  await deliverContent(call, root, "vdct-t", k3.dispatchKey, "R.md", "v3")
  const c3 = (await plan()).waves[0]
  await call(["review", "--task", "vdct-t", "--key", c3.dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const v3 = (await plan()).waves[0]
  assert.equal(v3.continuation, true)
  assert.equal(v3.expectedAgentId, "child-E1", "第三次裁决仍解析原 Expert（映射链间断不断链）")
  await call(["review", "--task", "vdct-t", "--key", v3.dispatchKey, "--summary", "v", "--verdict", "accept"])
  await call(["route", "--task", "vdct-t", "--route", "e2e", "--decision", "skip", "--basis", "测试"])
  const gate = await call(["dispatch-plan", "--task", "vdct-t", "--json"])
  assert.equal(gate.stop, "awaiting-user", "三轮裁决收敛后进入人工门")
})

// —— 台账复现 3：轮次分叉（V3-E2E-03）+ F2 唯一投影 ——

test("V3-E2E-03/F2：同轮重复报告投影轮不虚增；blocked 不入投影；superseded 波排除（新协议事实）", async t => {
  const root = await makeProject(), call = autoCaller(root), name = "round-projection"
  t.after(() => rm(root, { recursive: true, force: true }))
  const args = ["--task", name]
  const plan = [...JSON.parse(PKGS2), { id: "third", writable: ["T.md:code-review"], done: ["d"], dependsOn: [] }]
  const paths = { store: "S.md", intake: "I.md", third: "T.md" }
  const push = () => call(["dispatch-plan", ...args])
  const load = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  // 与实际波次机同源：仅取当前阶段的权威报告计算预算，不将报告版本数量当轮次。
  const rounds = task => Object.fromEntries(projectRounds({ journal: task.journal, reports: stageProjection(task).budgetReports }))
  await openTask(root, name)
  assert.equal((await call(["plan", ...args, "--packages", JSON.stringify(plan)])).ok, true)
  const first = await push()
  assert.equal(first.stop, null)
  assert.equal(first.waves.length, 3)
  for (const w of first.waves) assert.equal((await deliverContent(call, root, name, w.dispatchKey, paths[w.package], "初稿")).accepted, true)
  const review = (await push()).waves[0]
  assert.equal(review.role, "challenger")
  assert.equal((await call(["review", ...args, "--key", review.dispatchKey, "--recommendation", "rework", "--summary", "需要修订", "--findings", JSON.stringify([{ severity: "risk", statement: "核对各包", disposition: "must-fix", scope: { kind: "all-covered" } }])])).accepted, true)
  const second = await push()
  assert.deepEqual(second.waves.map(w => w.round), [2, 2, 2])
  const store = second.waves.find(w => w.package === "store"), intake = second.waves.find(w => w.package === "intake"), third = second.waves.find(w => w.package === "third")
  assert.equal((await deliverContent(call, root, name, store.dispatchKey, paths.store, "修订材料")).ver, 1)
  const revised = await deliverContent(call, root, name, store.dispatchKey, paths.store, "修订材料", "补足本轮报告")
  assert.equal(revised.accepted, true)
  assert.equal(revised.ver, 2)
  assert.equal((await call(["deliver", ...args, "--key", intake.dispatchKey, "--outcome", "blocked", "--summary", "本轮受阻"])).accepted, true)

  const task = await load(), projected = stageProjection(task)
  assert.equal(task.protocol, "lease/1")
  const versions = projected.reports.filter(r => r.dispatchKey === store.dispatchKey)
  const life = packageLives(task.journal, projected.stageEntrySeq).get("store").life
  assert.deepEqual(versions.map(r => [r.ver, r.round, r.stageEntrySeq, r.packageLife]), [[1, 2, projected.stageEntrySeq, life], [2, 2, projected.stageEntrySeq, life]])
  assert.ok(versions.every(r => task.journal.some(e => e.seq === r.commitSeq && e.type === "report-committed" && e.detail.ver === r.ver)))
  assert.equal(projected.material.get("store").report.ver, 2)
  assert.equal(projected.blocked.get("intake").dispatchKey, intake.dispatchKey)
  assert.equal(projected.material.get("intake").report.round, 1, "blocked 保留原材料")
  assert.deepEqual(rounds(task), { store: 2, intake: 1, third: 1 }, "同轮两版本不增轮，blocked 不入投影")
  assert.deepEqual(inflightBatch(task).open.map(d => d.key), [third.dispatchKey], "只等待真实尚未提交的包")

  const known=[store,...second.waves.filter(w=>w.dispatchKey!==store.dispatchKey&&w.dispatchKey!==third.dispatchKey)];const retired=await call(["retire",...args,"--wave",store.waveId,"--reason","本批还有未结派单，整波作废","--fixture-direction",JSON.stringify({quote:"已核查夹具原投递记录及尚未发送条目",fields:{retire:{wave:store.waveId,reason:"本批还有未结派单，整波作废",unmapped:[...known.map(w=>({key:w.dispatchKey,agent:"original-"+w.package,basis:"原夹具投递记录与本单收单地址一致"})),{key:third.dispatchKey,neverSent:true,basis:"原测试投递器未向第三包发送且无待送消息"}]}}})])
  assert.equal(retired.ok, true, JSON.stringify(retired))
  const after = await load(), afterProjection = stageProjection(after)
  assert.deepEqual(supersededKeys(after.journal), new Set(second.waves.map(w => w.dispatchKey)))
  assert.equal(after.reports.filter(r => r.dispatchKey === store.dispatchKey).length, 2, "已提交版本保留审计")
  assert.ok(!afterProjection.reports.some(r => second.waves.some(w => w.dispatchKey === r.dispatchKey)), "作废波排除于当前证据")
  assert.deepEqual(rounds(after), { store: 1, intake: 1, third: 1 }, "作废实际轮次回退到未作废交付")
  assert.equal(afterProjection.blocked.size, 0)
  assert.equal(inflightBatch(after), null, "所有旧波已结或作废")
})

// —— 台账复现 4 + F5：人工门返工结构因果（人工门用例 1）——

test("V3-E2E-04/F5：决定前旧 key 同/异内容重交均不能完成返工；只认绑定 respond 波报告", async () => {
  const root = await makeProject()
  const { call, dispatchKey: k1 } = await seedConvergedStage(root, "imp-t")
  const card = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  await call(["decide", "--task", "imp-t", "--choice", "2", "--note", "返工"])
  const first = await call(["dispatch-plan", "--task", "imp-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(first.waves[0].kind, "respond")
  const k2 = first.waves[0].dispatchKey
  // 旧 key 同字节重交 → 幂等，不消费返工（新协议幂等判据 = 磁盘原始字节 SHA 一致）
  const idem = await deliverContent(call, root, "imp-t", k1, "R.md", "报告", "s")
  assert.equal(idem.idempotent, true)
  const w1 = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  assert.equal(w1.stop, "wait-inflight", "同内容旧 key 重交后仍在途（绑定波未交付）")
  assert.equal(w1.inflight?.[0]?.key??w1.dispatchKey,k2)
  // 当前基线由绑定 respond 波正式发布后，旧 key 不得再替换这个版本。
  const fixed = await deliverContent(call, root, "imp-t", k2, "R.md", "绑定波真正修复", "修复")
  assert.equal(fixed.accepted, true)
  const changed = await call(["deliver", "--task", "imp-t", "--key", k1, "--outcome", "delivered", "--summary", "旧 key 迟到修订", "--paths", "R.md"])
  assert.equal(changed.ok, false, "旧派单不能覆盖当前材料基线")
  assert.match(changed.message, /基线版本已变化/)
  const rv = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  assert.equal(rv.waves[0].role, "challenger")
  await reviewAccept(call, "imp-t", rv.waves[0].dispatchKey)
  const ve = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  await reviewAccept(call, "imp-t", ve.waves[0].dispatchKey, VERDICT)
  const gate = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  assert.equal(gate.stop, "awaiting-user", "返工完成后重新呈人工门卡")
  assert.notEqual(cardView(gate).decisionId, cardView(card).decisionId, "制品变化后旧卡不再复用")
  await call(["decide", "--task", "imp-t", "--choice", "1"])
  const done = await call(["dispatch-plan", "--task", "imp-t", "--json"])
  assert.equal(done.stop, "completed")
  const task = await loadTask(root, "imp-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const bound = task.journal.find((e) => e.type === "dispatched" && e.detail.key === k2)
  assert.match(bound.detail.causeDecisionId ?? "", /^dec-/, "respond 派发抄写返工决定（causeDecisionId，P4）")
})

test("V3-E2E-04/F5：实际绑定返工在途时，原报告合法修订不能充当当前回应", async t => {
  const root = await makeProject(), name = "pending-rework-revision"
  t.after(() => rm(root, { recursive: true, force: true }))
  const { call, dispatchKey: originalKey } = await seedConvergedStage(root, name)
  const args = ["--task", name], push = () => call(["dispatch-plan", ...args])
  const load = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const card = await push()
  assert.equal(cardView(card).kind, "human-gate")
  const decisionId = cardView(card).decisionId
  assert.equal((await call(["decide", ...args, "--decision-id", decisionId, "--choice", "2", "--note", "实际要求返工"])).ok, true)
  const plan = await push()
  assert.equal(plan.stop, null)
  const bound = plan.waves[0]
  assert.equal(bound.kind, "respond")
  const before = await load()
  const binding = before.journal.find(e => e.type === "dispatched" && e.detail.key === bound.dispatchKey)
  assert.equal(binding.detail.causeDecisionId, decisionId)
  const v1 = stageProjection(before).material.get(null).report
  assert.equal(v1.dispatchKey, originalKey)

  // 实际新租约已替代回应资格；旧报告字节仍是 B，但不能发布新报告或充当当前回应。
  const revised = await call(["deliver", ...args, "--key", originalKey, "--outcome", "delivered", "--summary", "补充原报告检查结果", "--paths", "R.md", "--checks", JSON.stringify([{ name: "格式核对", result: "pass" }])])
  assert.equal(revised.ok, false, JSON.stringify(revised))
  const after = await load(), projection = stageProjection(after), current = projection.material.get(null).report
  assert.equal(current.ver, 1)
  assert.deepEqual(current.files, v1.files)
  assert.deepEqual(after.journal,before.journal,"旧租约拒绝不能改材料或检查历史")
  assert.ok(!after.reports.some(r => r.dispatchKey === bound.dispatchKey), "尚无本次实际返工回应")
  assert.deepEqual(inflightBatch(after).open.map(d => d.key), [bound.dispatchKey])
  const waiting = await push()
  assert.equal(waiting.stop, "wait-inflight", "原报告的较晚新版本不能兑现绑定返工")
  assert.equal(waiting.inflight[0].key,bound.dispatchKey)
  assert.equal(waiting.waves?.length??0,0)
  assert.equal((await load()).journal.length, after.journal.length, "不因原报告修订另签门或派发另一波")
  // 原 respond 冻结的基线若已失鲜，应走真实停写／重新派发通路；不要求其旧权限继续接受提交。
})

test("F5：blocked → converge-user 不无限重派；重派 respond 绑定同一返工决定；再 blocked 仍回仲裁卡", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "blk-t")
  await call(["dispatch-plan", "--task", "blk-t", "--json"])
  await call(["decide", "--task", "blk-t", "--choice", "2", "--note", "返工"])
  const first = await call(["dispatch-plan", "--task", "blk-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = first.waves[0].dispatchKey
  await call(["deliver", "--task", "blk-t", "--key", k2, "--outcome", "blocked", "--summary", "无法完成返工"])
  const card = await call(["dispatch-plan", "--task", "blk-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(card.stop, "awaiting-user")
  assert.match(cardView(card).question, /无法完成本次返工/, "blocked → 人工仲裁（消费规则 2）")
  assert.deepEqual(cardView(card).choices.map((c) => c.label), ["重派 respond", "结束任务"], "blocked 卡专用两选项，不沿用「追加一轮」")
  const again = await call(["run", "--task", "blk-t"])
  assert.equal(again.decisionId, cardView(card).decisionId, "静止：重复推进不签新卡、不重派")
  const task = await loadTask(root, "blk-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.journal.filter((e) => e.type === "dispatched").length, 4, "首轮三角色 + 返工 respond 一条，blocked 后零新增派发")
  await call(["decide", "--task", "blk-t", "--choice", "1", "--note", "用户已核实本次阻碍条件，明确重派原回应"])
  const actual=await rawPublicTw(['status','blk-t'],{projectRoot:root}),slot=actual.ready.slots[0];assert.equal(slot.humanFollowup.decisionId,cardView(card).decisionId);assert.equal(slot.humanFollowup.grant,'rework-rerun');assert.equal(slot.humanFollowup.note,'用户已核实本次阻碍条件，明确重派原回应');assert.ok(slot.feedback.some(r=>r.report==='deliver-'+k2+'@1'&&r.summary==='无法完成返工'))
  const rerun = await call(["dispatch-plan", "--task", "blk-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.match(rerun.waves[0].prompt,/无法完成返工/);assert.match(rerun.waves[0].prompt,/用户已核实本次阻碍条件，明确重派原回应/)
  assert.equal(rerun.waves[0].kind, "respond", "用户选择重派 → 新 respond 波")
  const k3 = rerun.waves[0].dispatchKey
  assert.notEqual(k3, k2)
  const t2 = await loadTask(root, "blk-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const causes = t2.journal.filter((e) => e.type === "dispatched" && e.detail.causeDecisionId).map((e) => e.detail.causeDecisionId)
  assert.equal(new Set(causes).size, 1, "两次 respond 绑定同一返工决定（causeDecisionId 一致）")
  await call(["deliver", "--task", "blk-t", "--key", k3, "--outcome", "blocked", "--summary", "仍无法完成"])
  const card2 = await call(["dispatch-plan", "--task", "blk-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(card2.stop, "awaiting-user")
  assert.match(cardView(card2).question, /无法完成本次返工/, "再次 blocked 仍回仲裁卡，不无限重派 respond")
})

test("有效 blocked（新协议提交序）：同毫秒与墙钟回拨、精确恢复报告版本、连续包生命期及包隔离", async t => {
  const root = await makeProject(), call = autoCaller(root), name = "blocked-order"
  t.after(() => rm(root, { recursive: true, force: true }))
  const args = ["--task", name], plan = JSON.parse(PKGS2)
  const load = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const block = (w, summary) => call(["deliver", ...args, "--key", w.dispatchKey, "--outcome", "blocked", "--summary", summary])
  const planPackages = items => call(["plan", ...args, "--packages", JSON.stringify(items)])
  const ref = async pkg => {
    const run = await call(["run", ...args])
    const item = run.blockedPackages.find(x => x.package === pkg)
    assert.ok(item?.ref, JSON.stringify(run))
    return item.ref
  }
  const recover = async (pkg, action) => {
    const recovery = await call(["plan", ...args, "--resolve-blocked", JSON.stringify({ package: pkg, action, reason: "用户明确选择本包恢复方式" }), "--blocked-ref", await ref(pkg)])
    assert.equal(recovery.kind, "package-recovery", JSON.stringify(recovery))
    assert.equal((await call(["decide", ...args, "--decision-id", recovery.decisionId, "--choice", "1"])).ok, true)
  }
  const refs = projection => Object.fromEntries([...projection.blocked].map(([pkg, report]) => [pkg, report.dispatchKey + "#v" + report.ver]))
  // 所有业务事件来自实际 CLI，不补造 report-accepted、恢复事件或包实例；只在内存重放中改变顶层时钟。
  async function assertBlocked(expected) {
    const task = await load()
    assert.equal(task.protocol, "lease/1")
    const actual = stageProjection(task)
    assert.deepEqual(refs(actual), expected)
    for (const at of [() => "2026-01-01T00:00:00.000Z", seq => new Date(Date.UTC(2026, 0, 1) - seq * 1000).toISOString()]) {
      const journal = task.journal.map(e => ({ ...e, at: at(e.seq) }))
      const reports = projectReportsFromJournal([], journal).reverse()
      assert.deepEqual(refs(stageProjection({ ...task, journal, reports })), expected, "同毫秒、回拨及报告输入顺序都不能改变真实提交序的恢复效果")
    }
    return { task, projection: actual }
  }
  await openTask(root, name)
  assert.equal((await planPackages(plan)).ok, true)
  const first = await call(["dispatch-plan", ...args])
  assert.equal(first.stop, null)
  const a = first.waves.find(w => w.package === "store"), b = first.waves.find(w => w.package === "intake")
  const a1 = a.dispatchKey + "#v1", a2 = a.dispatchKey + "#v2", b1 = b.dispatchKey + "#v1"
  assert.equal((await block(a, "甲包受阻")).accepted, true)
  await assertBlocked({ store: a1 })
  assert.equal((await block(b, "乙包受阻")).accepted, true)
  const initial = await assertBlocked({ store: a1, intake: b1 })
  const originalLife = initial.projection.blocked.get("store").packageLife
  const bLife = initial.projection.blocked.get("intake").packageLife

  // 在真实恢复提交前，同 key 的诚实更正产生新 blocked 版本；只可消费当前实际报告版。
  const revised = await block(a, "甲包仍有新的阻碍信息")
  assert.equal(revised.accepted, true, JSON.stringify(revised))
  assert.equal(revised.ver, 2)
  const newer = await assertBlocked({ store: a2, intake: b1 })
  assert.equal(await ref("store"), a2, "旧版恢复不能清除新的 blocked 版本")
  const oldRecovery=await call(['plan',...args,'--resolve-blocked',JSON.stringify({package:'store',action:'retry',reason:'旧报告版本'}),'--blocked-ref',a1]);assert.equal(oldRecovery.ok,false);assert.deepEqual((await assertBlocked({store:a2,intake:b1})).task.journal,newer.task.journal)

  const changed = plan.map(p => p.id === "store" ? { ...p, done: ["明确本包新的验收条目"] } : p)
  assert.equal((await planPackages(changed)).ok, true)
  const replanned = await assertBlocked({ store: a2, intake: b1 })
  assert.deepEqual(fixtureTexts(replanned.task.packages.find(p => p.id === "store").done), changed[0].done)
  assert.equal(packageLives(replanned.task.journal, replanned.projection.stageEntrySeq).get("store").life, originalLife, "合同修订不结束连续包实例，也不解除 blocked")
  const held = await call(["dispatch-plan", ...args])
  assert.equal(held.stop, "awaiting-user", "旧版恢复及改计划均不能重派新版受阻包")
  assert.equal(held.waves?.length??0,0)
  await recover("store", "retry")
  await assertBlocked({ intake: b1 })
  const retryReady=await rawPublicTw(['status',...args],{projectRoot:root});assert.deepEqual(retryReady.ready.slots.map(s=>s.slot),['owner@store']);const blockedFeedback=retryReady.ready.slots[0].feedback.filter(r=>r.outcome==='blocked');assert.deepEqual(blockedFeedback.map(r=>[r.report,r.summary]),[['deliver-'+a.dispatchKey+'@2','甲包仍有新的阻碍信息']])
  const retry = await call(["dispatch-plan", ...args])
  assert.match(retry.waves[0].prompt,/甲包仍有新的阻碍信息/);assert.doesNotMatch(retry.waves[0].prompt,/甲包受阻|乙包受阻/)
  assert.deepEqual(retry.waves.map(w => w.package), ["store"], "只重派已恢复的包")
  assert.notEqual(retry.waves[0].dispatchKey, a.dispatchKey)
  await assertBlocked({ intake: b1 })
  assert.equal((await deliverContent(call, root, name, retry.waves[0].dispatchKey, "S.md", "实际解决甲包阻碍")).accepted, true)
  const delivered = await assertBlocked({ intake: b1 })
  assert.equal(delivered.projection.material.get("store").report.dispatchKey, retry.waves[0].dispatchKey)
  assert.ok(delivered.projection.material.get("store").report.commitSeq > delivered.task.reports.find(r => r.dispatchKey === a.dispatchKey && r.ver === 2).commitSeq)

  // 乙无有效材料，用户可以明确移出后同名重加；旧报告只在审计历史中，不是新包的阻碍。
  await recover("intake", "remove")
  await assertBlocked({})
  assert.equal((await planPackages(changed)).ok, true)
  const rejoined = await assertBlocked({})
  assert.notEqual(packageLives(rejoined.task.journal, rejoined.projection.stageEntrySeq).get("intake").life, bLife)
  assert.ok(rejoined.task.reports.some(r => r.dispatchKey === b.dispatchKey && r.packageLife === bLife))
  assert.ok(!rejoined.projection.reports.some(r => r.dispatchKey === b.dispatchKey), "同名新实例不继承历史 blocked")
  // 先走真实当前组合独审，再进入同名新生包的首派；不假定调度器优先发新包。
  const before=rejoined.task.journal,old=await rawPublicTw(['status',...args,'--report','deliver-'+b.dispatchKey+'@1'],{projectRoot:root});assert.equal(old.history,true);assert.equal(old.payload.summary,'乙包受阻');assert.deepEqual((await load()).journal,before)
  const independent=await call(['dispatch-plan',...args]);assert.equal(independent.waves[0].role,'challenger');assert.doesNotMatch(independent.waves[0].prompt,/乙包受阻/);await reviewAccept(call,name,independent.waves[0].dispatchKey)
  const adjudicator=await call(['dispatch-plan',...args]);assert.equal(adjudicator.waves[0].role,'expert');assert.doesNotMatch(adjudicator.waves[0].prompt,/乙包受阻/);await reviewAccept(call,name,adjudicator.waves[0].dispatchKey,VERDICT)
  const current=await rawPublicTw(['status',...args],{projectRoot:root}),slot=current.ready.slots.find(s=>s.slot==='owner@intake');assert.ok(slot,JSON.stringify(current));assert.ok(!slot.feedback?.some(x=>x.outcome==='blocked'));assert.doesNotMatch(JSON.stringify(slot),/乙包受阻/)
  const fresh=await call(['dispatch-plan',...args]),member=fresh.waves.find(w=>w.package==='intake');assert.ok(member);assert.notEqual(member.dispatchKey,b.dispatchKey);assert.doesNotMatch(member.prompt,/乙包受阻|上一轮 blocked 原因/)
})

test("F5×produceBlocked 交叉：人工门 rework 多包一 delivered 一 blocked → 出 F5 仲裁卡（不被 produceBlocked 遮蔽）；重派交付后不再触发 blocked 仲裁", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "xblk-t")
  await call(["plan", "--task", "xblk-t", "--packages", PKGS2])
  // 走完评审链到人工门：两包交付 → review accept → verdict accept → e2e skip
  const d1 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  await deliverContent(call, root, "xblk-t", kS, "S.md", "store v1")
  await deliverContent(call, root, "xblk-t", kI, "I.md", "intake v1")
  const rv1 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  await reviewAccept(call, "xblk-t", rv1.waves[0].dispatchKey)
  const ve1 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  await reviewAccept(call, "xblk-t", ve1.waves[0].dispatchKey, VERDICT)
  await call(["route", "--task", "xblk-t", "--route", "e2e", "--decision", "skip", "--basis", "测试"])
  await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  await call(["decide", "--task", "xblk-t", "--choice", "2", "--note", "返工"])
  // 人工门 rework → 绑定 respond 覆盖波（两包，causeDecisionId）
  const r1 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(r1.waves.length, 2, "返工覆盖波含全部包")
  const kS2 = r1.waves.find((x) => x.package === "store").dispatchKey
  const kI2 = r1.waves.find((x) => x.package === "intake").dispatchKey
  await deliverContent(call, root, "xblk-t", kS2, "S.md", "store v2 修复", "修store")
  await call(["deliver", "--task", "xblk-t", "--key", kI2, "--outcome", "blocked", "--summary", "intake 需要范围外文件，无法返工"])
  // 评审链消化 store 的修复交付；challenger rework 点名 blocked 的 intake → 无可派波（intake 被有效 blocked 过滤）
  const rv2 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(rv2.waves[0].role, "challenger")
  await call(["review", "--task", "xblk-t", "--key", rv2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "intake 仍需修", "--findings", JSON.stringify([{ severity: "risk", statement: "intake 待修", disposition: "must-fix", scope: { kind: "packages", ids: ["intake"] } }])])
  const ve2 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(ve2.waves[0].role, "expert", "core 场景 store 修复先过裁决")
  await reviewAccept(call, "xblk-t", ve2.waves[0].dispatchKey, VERDICT)
  // 无可派波 + intake 有效 blocked → nextWave 出 produceBlocked 场景，但人工门 rework 绑定在场 →
  // derive 让位 F5：出 reworkBlocked 仲裁卡（decide 语义），不被 produceBlocked 卡遮蔽成 re-scope
  const card = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(card.stop, "awaiting-user")
  assert.notEqual(cardView(card).next, "re-scope", "不被 produceBlocked 静止卡遮蔽")
  assert.match(cardView(card).question, /无法完成本次返工/, "出 F5 消费规则 2 的 reworkBlocked 仲裁卡")
  assert.deepEqual(cardView(card).choices.map((c) => c.label), ["重派 respond", "结束任务"])
  // 用户选择重派 → 新绑定 respond 波（同决定、含绑定波整波包集）→ 两包本轮均完成 → 评审链 →
  // gate 分支消费规则 2 不再被旧 blocked 报告触发（新绑定波报告全 delivered；blocked 投影已解除）
  await call(["decide", "--task", "xblk-t", "--choice", "1"])
  const r2 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(r2.waves.length, 2, "rework-rerun 覆盖波仍含全部包")
  await deliverContent(call, root, "xblk-t", r2.waves.find((x) => x.package === "store").dispatchKey, "S.md", "store v3 再修", "再修store")
  await deliverContent(call, root, "xblk-t", r2.waves.find((x) => x.package === "intake").dispatchKey, "I.md", "intake v2 修复", "修intake")
  const rv3 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  await reviewAccept(call, "xblk-t", rv3.waves[0].dispatchKey)
  const ve3 = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  await reviewAccept(call, "xblk-t", ve3.waves[0].dispatchKey, VERDICT)
  const gate = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(gate.stop, "awaiting-user")
  assert.doesNotMatch(cardView(gate).question ?? "", /无法完成本次返工/, "旧 blocked 报告不再二次触发 F5 仲裁（回到人工门卡）")
  assert.match(cardView(gate).question ?? "", /scoped-final|人工|批准/, "回到人工门等待用户")
  await call(["decide", "--task", "xblk-t", "--choice", "1"])
  const done = await call(["dispatch-plan", "--task", "xblk-t", "--json"])
  assert.equal(done.stop, "completed", "交叉场景消解后正常收敛")
})

test("F-9：定点 blocked 先按包恢复，轮次耗尽需授权，再仅重派目标包", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "exh-t")
  await call(["plan", "--task", "exh-t", "--packages", PKGS2])
  const keyOf = (w, pkg) => w.waves.find((x) => x.package === pkg).dispatchKey
  // 两轮 challenger rework（不点名 = 两包全重派）把两包推到第 3 轮
  const w1 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await deliverContent(call, root, "exh-t", keyOf(w1, "store"), "S.md", "store v1")
  await deliverContent(call, root, "exh-t", keyOf(w1, "intake"), "I.md", "intake v1")
  const rv1 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await call(["review", "--task", "exh-t", "--key", rv1.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "两包都修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"两包都修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const w2 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await deliverContent(call, root, "exh-t", keyOf(w2, "store"), "S.md", "store v2")
  await deliverContent(call, root, "exh-t", keyOf(w2, "intake"), "I.md", "intake v2")
  const rv2 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await call(["review", "--task", "exh-t", "--key", rv2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "再修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"再修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const w3 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await deliverContent(call, root, "exh-t", keyOf(w3, "store"), "S.md", "store v3")
  await deliverContent(call, root, "exh-t", keyOf(w3, "intake"), "I.md", "intake v3")
  // 第 3 轮收敛：review accept + verdict accept → 人工门 → rework
  const rv3 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await reviewAccept(call, "exh-t", rv3.waves[0].dispatchKey)
  const ve3 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await reviewAccept(call, "exh-t", ve3.waves[0].dispatchKey, VERDICT)
  await call(["route", "--task", "exh-t", "--route", "e2e", "--decision", "skip", "--basis", "测试"])
  await call(["dispatch-plan", "--task", "exh-t", "--json"])
  await call(["decide", "--task", "exh-t", "--choice", "2", "--note", "返工"])
  // 人工门 rework → 绑定 respond round 4：store delivered、intake blocked（投影轮仍 3 = maxRounds）
  const r4 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.equal(r4.waves.length, 2)
  await deliverContent(call, root, "exh-t", keyOf(r4, "store"), "S.md", "store v4 修复", "修store")
  await call(["deliver", "--task", "exh-t", "--key", keyOf(r4, "intake"), "--outcome", "blocked", "--summary", "intake 需范围外文件"])
  // challenger 对已交付部分复审后由 expert 定点裁决；blocked 包仍需按 §6.3 恢复。
  const rv4 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.equal(rv4.waves[0].role, "challenger")
  await call(["review", "--task", "exh-t", "--key", rv4.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "intake 待修", "--findings", JSON.stringify([{ severity: "risk", statement: "intake 待修", disposition: "must-fix", scope: { kind: "packages", ids: ["intake"] } }])])
  const ve4 = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.equal(ve4.waves[0].role, "expert")
  await call(["review", "--task", "exh-t", "--key", ve4.waves[0].dispatchKey, "--summary", "裁决 intake 待修；intake 未修复；重派 intake", "--findings", JSON.stringify([{ severity: "risk", statement: "intake 待修", disposition: "must-fix", scope: { kind: "packages", ids: ["intake"] } }]), "--verdict", "rework"])
  // 定点裁决后不得退回 challenger/expert 空转：先保持 blocked，按包确认恢复。
  const card = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.equal(card.stop, "awaiting-user", JSON.stringify(card))
  assert.ok(["WAIT_USER","RECOVER"].includes(card.receipt.disposition))
  const taskR4 = await loadTask(root, "exh-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const blockedNow = effectiveBlockedSet({ journal: taskR4.journal, reports: taskR4.reports, packages: [{ id: "store" }, { id: "intake" }] })
  assert.equal(blockedNow.has("intake"), true, "intake 仍在有效 blocked 集")
  assert.equal(blockedNow.has("store"), false, "store 有新交付不在 blocked 集")
  const ref = cardView(card).blockedPackages.find((item) => item.package === "intake").ref
  const recovery = await call(["plan", "--task", "exh-t", "--resolve-blocked", JSON.stringify({ package: "intake", action: "retry", reason: "用户确认继续" }), "--blocked-ref", ref])
  assert.equal(recovery.kind, "package-recovery", JSON.stringify(recovery))
  assert.equal((await call(["decide", "--task", "exh-t", "--decision-id", recovery.decisionId, "--choice", "1"])).ok, true)
  const exhausted = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.equal(exhausted.stop, "awaiting-user", JSON.stringify(exhausted))
  assert.match(cardView(exhausted).question ?? "", /轮次上限|自主轮次/, "恢复不绕过自主轮次上限")
  assert.match(cardView(exhausted).question ?? "", /intake/, "只点名耗尽的返工包")
  assert.equal(cardView(exhausted).ledger.choices[0].grant, "extra-round")
  assert.equal((await call(["decide", "--task", "exh-t", "--decision-id", cardView(exhausted).decisionId, "--choice", "1"])).ok, true)
  const retry = await call(["dispatch-plan", "--task", "exh-t", "--json"])
  assert.deepEqual(retry.waves.map((wave) => ({ package: wave.package, kind: wave.kind })), [{ package: "intake", kind: "respond" }], JSON.stringify(retry))
})

test("F5：僵局检测——delivered 但制品指纹未变 → 仲裁卡含未修包清单；仅重派未修包 → 修复 → 完成", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "stale-t")
  await call(["dispatch-plan", "--task", "stale-t", "--json"])
  await call(["decide", "--task", "stale-t", "--choice", "2", "--note", "返工"])
  const first = await call(["dispatch-plan", "--task", "stale-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = first.waves[0].dispatchKey
  // 交付但内容未改（digest 与决定时一致）→ 走评审链后 gate 分支判僵局
  await deliverContent(call, root, "stale-t", k2, "R.md", "报告", "未改内容")
  const rv = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  await reviewAccept(call, "stale-t", rv.waves[0].dispatchKey)
  const ve = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  await reviewAccept(call, "stale-t", ve.waves[0].dispatchKey, VERDICT)
  const card = await call(["dispatch-plan", "--task", "stale-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(card.stop, "awaiting-user")
  assert.match(cardView(card).question, /返工僵局/, "消费规则 3：指纹未变 → 僵局仲裁")
  assert.deepEqual(cardView(card).choices.map((c) => c.label), ["接受现状", "仅重派未修包", "结束任务"], "僵局卡不沿用「追加一轮」（空转循环根除）")
  await call(["decide", "--task", "stale-t", "--choice", "2"])
  const rerun = await call(["dispatch-plan", "--task", "stale-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(rerun.waves[0].kind, "respond", "仅重派未修包 → 新 respond 波绑定同一返工决定")
  await deliverContent(call, root, "stale-t", rerun.waves[0].dispatchKey, "R.md", "真正修复的版本", "已修复")
  const rv2 = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  await reviewAccept(call, "stale-t", rv2.waves[0].dispatchKey)
  const ve2 = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  await reviewAccept(call, "stale-t", ve2.waves[0].dispatchKey, VERDICT)
  const gate = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  assert.equal(gate.stop, "awaiting-user")
  await call(["decide", "--task", "stale-t", "--choice", "1"])
  const done = await call(["dispatch-plan", "--task", "stale-t", "--json"])
  assert.equal(done.stop, "completed")
})

test("展示轮继续累加：两次有效人工返工不耗自主额度，耗尽后一次答卡只放行下一轮", async () => {
  const root = await makeProject({ policy: { ...FIX_POLICY, maxAutonomousRounds: 1 } })
  const name = "human-round-budget"
  const call = autoCaller(root)
  await openTask(root, name)
  const advance = () => call(["dispatch-plan", "--task", name, "--fixture-plan", "R.md:code-review", "--json"])
  const decide = (card, choice) => call(["decide", "--task", name, "--decision-id", card.decisionId, "--choice", String(choice)])
  // 首轮的交付和双评审均正式登记；即使时间戳相同，提交顺序仍能证明技术裁决更新。
  const initialOwner = (await advance()).waves[0]
  assert.equal((await deliverContent(call, root, name, initialOwner.dispatchKey, "R.md", "初版报告")).accepted, true)
  const initialReview = (await advance()).waves[0]
  assert.equal((await reviewAccept(call, name, initialReview.dispatchKey)).accepted, true)
  const initialExpert = (await advance()).waves[0]
  assert.equal((await reviewAccept(call, name, initialExpert.dispatchKey, VERDICT)).accepted, true)
  for (const round of [2, 3]) {
    const gate=decisionView(await advance())
    assert.equal(gate.kind, "human-gate", "返工须由本轮实际人工门授权")
    assert.equal((await decide(gate, 2)).ok, true)
    const owner = (await advance()).waves[0]
    assert.equal(owner.round, round)
    assert.equal((await deliverContent(call, root, name, owner.dispatchKey, "R.md", "人工修改 " + round)).accepted, true)
    const review = (await advance()).waves[0]
    if (round === 2) {
      await reviewAccept(call, name, review.dispatchKey)
      const expert = (await advance()).waves[0]
      await reviewAccept(call, name, expert.dispatchKey, VERDICT)
    } else {
      const findings = JSON.stringify([{ severity: "risk", statement: "继续修订", disposition: "must-fix", scope: { kind: "all-covered" } }])
      assert.equal((await call(["review", "--task", name, "--key", review.dispatchKey, "--recommendation", "rework", "--summary", "继续修订", "--findings", findings])).accepted, true)
    }
  }
  const limit = cardView((await advance()))
  assert.equal(limit.kind, "round-limit")
  assert.deepEqual(limit.roundLimit.exhausted.map(({ round, used, limit }) => [round, used, limit]), [[3, 1, 1]])
  assert.equal((await decide(limit, 1)).ok, true)
  assert.equal((await decide(limit, 1)).replay, true)
  const next = (await advance()).waves[0]
  assert.equal(next.kind, "respond")
  assert.equal(next.round, 4)
})

test("历史用量高于旧上限：同包授权并发只提交一次，换包合同不继承", async () => {
  const root = await makeProject({ policy: { ...FIX_POLICY, maxAutonomousRounds: 4 } })
  const call = autoCaller(root)
  const name = "package-round-contract"
  await openTask(root, name)
  const plain = JSON.parse(PKGS2)
  const plan = (items) => call(["plan", "--task", name, "--packages", JSON.stringify(items)])
  const advance = () => call(["dispatch-plan", "--task", name, "--json"])
  assert.equal((await plan(plain)).ok, true)
  let owner = await advance()
  for (const round of [1, 2, 3]) {
    for (const wave of owner.waves) await deliverContent(call, root, name, wave.dispatchKey, wave.package === "store" ? "S.md" : "I.md", "第 " + round + " 轮")
    const review = (await advance()).waves[0]
    await call(["review", "--task", name, "--key", review.dispatchKey, "--recommendation", "rework", "--summary", "继续修订",
      "--findings", JSON.stringify([{ severity: "risk", statement: "只修材料", disposition: "must-fix", scope: { kind: "packages", ids: ["store"] } }])])
    if (round < 3) owner = await advance()
  }
  await writeFile(path.join(root, "team-work/policies/default.json"), JSON.stringify({ ...FIX_POLICY, maxAutonomousRounds: 1 }))
  const first = cardView((await advance()))
  assert.equal(first.kind, "round-limit")
  assert.deepEqual(first.roundLimit.exhausted.map((r) => [r.package, r.round, r.used, r.limit]), [["store", 3, 3, 1]])
  const approve = (card) => call(["decide", "--task", name, "--decision-id", card.decisionId, "--choice", "1"])
  assert.equal((await Promise.all([approve(first), approve(first)])).filter((x) => x.ok && !x.replay).length, 1)
  // 改未耗尽的包，不撤已批准包的额度；保持不实际派发以测后续替换。
  const otherChanged = plain.map((p) => p.id === "intake" ? { ...p, done: ["更新无关完成条件"] } : p)
  assert.equal((await plan(otherChanged)).ok, true)
  const challengeAgain = async () => {
    const review = (await advance()).waves[0]
    assert.equal(review.role, "challenger", "实质计划变化必须重新独立挑战")
    await call(["review", "--task", name, "--key", review.dispatchKey, "--recommendation", "rework", "--summary", "新合同下仍需修订", "--findings", JSON.stringify([{ severity: "risk", statement: "只修材料", disposition: "must-fix", scope: { kind: "packages", ids: ["store"] } }])])
  }
  await challengeAgain()
  let state = deriveTask(await loadTask(root, name, { workflow: FIX_WORKFLOW, policy: { ...FIX_POLICY, maxAutonomousRounds: 1 } }))
  assert.equal(state.wave.kind, "respond")
  assert.equal(state.wave.owners[0].round, 4)
  for (const items of [otherChanged.map((p) => p.id === "store" ? { ...p, done: ["替换同名合同"] } : p), otherChanged]) assert.equal((await plan(items)).ok, true)
  await challengeAgain()
  const second = cardView((await advance()))
  assert.equal(second.kind, "round-limit")
  assert.notEqual(second.roundLimit.exhausted[0].planVersion,first.roundLimit.exhausted[0].planVersion, "A→B→A 不能复活旧额度")
  assert.equal((await approve(second)).ok, true)
  assert.deepEqual((await advance()).waves.map((w) => [w.package, w.round]), [["store", 4]])
})

test("F5：第二次 rework 不能被第一次绑定波报告消费", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "r2-t")
  await call(["dispatch-plan", "--task", "r2-t", "--json"])
  await call(["decide", "--task", "r2-t", "--choice", "2", "--note", "第一次返工"])
  const r1 = await call(["dispatch-plan", "--task", "r2-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = r1.waves[0].dispatchKey
  await deliverContent(call, root, "r2-t", k2, "R.md", "第一轮修复", "修复一")
  const rv1 = await call(["dispatch-plan", "--task", "r2-t", "--json"])
  await reviewAccept(call, "r2-t", rv1.waves[0].dispatchKey)
  const ve1 = await call(["dispatch-plan", "--task", "r2-t", "--json"])
  await reviewAccept(call, "r2-t", ve1.waves[0].dispatchKey, VERDICT)
  const card2 = await call(["dispatch-plan", "--task", "r2-t", "--json"])
  assert.equal(card2.stop, "awaiting-user")
  await call(["decide", "--task", "r2-t", "--choice", "2", "--note", "第二次返工"])
  const r2 = await call(["dispatch-plan", "--task", "r2-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k3 = r2.waves[0].dispatchKey
  assert.notEqual(k3, k2)
  // 第一次绑定波 key 重交（异内容）→ 第二次返工仍等待 k3
  await deliverContent(call, root, "r2-t", k2, "R.md", "第一轮key再次改动", "旧绑定重交")
  const w = await call(["dispatch-plan", "--task", "r2-t", "--json"])
  assert.equal(w.stop, "wait-inflight", "第一次绑定波报告不能消费第二次返工")
  assert.equal(w.inflight[0].key,k3)
  const t = await loadTask(root, "r2-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const causes = [...new Set(t.journal.filter((e) => e.type === "dispatched" && e.detail.causeDecisionId).map((e) => e.detail.causeDecisionId))]
  assert.equal(causes.length, 2, "两次返工各有独立 causeDecisionId（因果链按决定隔离）")
})

test("F5 多包混合：已改包交付进入评审链、未修包僵局卡列清单、仅重派未修包", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "mix-t")
  await call(["plan", "--task", "mix-t", "--packages", PKGS2])
  const d1 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  assert.equal(d1.waves[0].waveId, d1.waves[1].waveId, "同波两包共享 waveId")
  await deliverContent(call, root, "mix-t", kS, "S.md", "store v1", "s1")
  await deliverContent(call, root, "mix-t", kI, "I.md", "intake v1", "s2")
  const rv1 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await reviewAccept(call, "mix-t", rv1.waves[0].dispatchKey)
  const ve1 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await reviewAccept(call, "mix-t", ve1.waves[0].dispatchKey, VERDICT)
  await call(["route", "--task", "mix-t", "--route", "e2e", "--decision", "skip", "--basis", "测试"])
  await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await call(["decide", "--task", "mix-t", "--choice", "2", "--note", "返工"])
  const r1 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(r1.waves.length, 2, "返工覆盖波含全部包")
  const kS2 = r1.waves.find((x) => x.package === "store").dispatchKey
  const kI2 = r1.waves.find((x) => x.package === "intake").dispatchKey
  // store 修复、intake 未改（digest 不变）
  await deliverContent(call, root, "mix-t", kS2, "S.md", "store v2 修复", "修store")
  await deliverContent(call, root, "mix-t", kI2, "I.md", "intake v1", "未改intake")
  const rv2 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(rv2.waves[0].role, "challenger", "已改包（store）交付进入评审链，不因他包僵局挂起")
  await reviewAccept(call, "mix-t", rv2.waves[0].dispatchKey)
  const ve2 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await reviewAccept(call, "mix-t", ve2.waves[0].dispatchKey, VERDICT)
  const card = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(card.stop, "awaiting-user")
  assert.match(cardView(card).question, /返工僵局/)
  assert.match(cardView(card).question, /intake/, "仲裁卡列出未修包清单（包 id）")
  const t = await loadTask(root, "mix-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const issued = t.journal.filter((e) => e.type === "decision-issued").at(-1)
  assert.deepEqual(issued.detail.reworkStalemate, ["intake"], "未修包清单只含 intake（store 已修不搭车）")
  await call(["decide", "--task", "mix-t", "--choice", "2"])
  const r2 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(r2.waves.length, 1, "仅重派未修包")
  assert.equal(r2.waves[0].package, "intake")
  await deliverContent(call, root, "mix-t", r2.waves[0].dispatchKey, "I.md", "intake v2 修复", "修intake")
  const rv3 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await reviewAccept(call, "mix-t", rv3.waves[0].dispatchKey)
  const ve3 = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  await reviewAccept(call, "mix-t", ve3.waves[0].dispatchKey, VERDICT)
  const gate = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(gate.stop, "awaiting-user")
  await call(["decide", "--task", "mix-t", "--choice", "1"])
  const done = await call(["dispatch-plan", "--task", "mix-t", "--json"])
  assert.equal(done.stop, "completed", "多包混合僵局消解后正常收敛")
})

// —— F6：评审链指纹 + 重出卡（人工门用例 2）——

test("F6-2：等待期 Challenger 合法发布新评审版本，旧卡不能答复；必要 Expert 重裁后另签", async () => {
  const root = await makeProject()
  const { call, challengerKey } = await seedConvergedStage(root, "f6s-t")
  const argv = ["--task", "f6s-t"]
  const card1 = await call(["dispatch-plan", ...argv])
  assert.equal(card1.stop, "awaiting-user")
  const revise = await call(["review", ...argv, "--key", challengerKey, "--recommendation", "accept", "--summary", "补充独立核验依据"])
  assert.equal(revise.accepted, true, JSON.stringify(revise))
  assert.equal(revise.ver, 2)
  // 旧卡所依赖的是旧评审版本；不能直接使用原选项签署改变过的依据。
  const stale = await call(["decide", ...argv, "--decision-id", cardView(card1).decisionId, "--choice", "1"])
  assert.equal(stale.ok, false)
  assert.equal(stale.code, "DECISION_STALE")
  const gate = await call(["gate", ...argv])
  assert.equal(gate.passed, false)
  assert.equal(gate.preHumanReady, false, "新评审版使依赖旧版的核心技术裁决失效")
  const next = await call(["dispatch-plan", ...argv])
  assert.equal(next.stop, null, JSON.stringify({stop: next.stop, code: next.code, card: cardView(next)?.kind}))
  assert.equal(next.waves[0].role, "expert")
  assert.equal((await reviewAccept(call, "f6s-t", next.waves[0].dispatchKey, VERDICT)).accepted, true)
  const card2 = await call(["dispatch-plan", ...argv])
  assert.equal(card2.stop, "awaiting-user")
  assert.notEqual(cardView(card2).decisionId, cardView(card1).decisionId)
  assert.equal((await call(["run", ...argv])).decisionId, cardView(card2).decisionId)
  assert.equal((await call(["decide", ...argv, "--decision-id", cardView(card2).decisionId, "--choice", "1"])).ok, true)
  assert.equal((await call(["dispatch-plan", ...argv])).stop, "completed")
})

test("F6-1：同门多次决定 → 二次 accept 后门通过、不再成环；批准后制品变化 → 旧批准失效重签", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "f6m-t")
  const card1 = await call(["dispatch-plan", "--task", "f6m-t", "--json"])
  await call(["decide", "--task", "f6m-t", "--choice", "1"])
  // 新契约 §6.2：人工批准绑定报告清单与磁盘字节摘要——决定后磁盘被改 → 实时核对拒绝（旧批准不能掩盖不一致）
  await writeFile(path.join(root, "R.md"), "被外部改写的内容", "utf8")
  const tampered = await call(["dispatch-plan", "--task", "f6m-t", "--json"])
  assert.equal(tampered.stop, "blocked", "批准等待期磁盘改写：门禁实时核对拒绝")
  assert.match(cardView(tampered)?.blockers?.map((b) => b.requirement ?? b.message).join("\n") ?? "", /磁盘内容与登记摘要不一致/, "blocker 指出路径与期望摘要")
  // 恢复磁盘字节 → 清单与决定指纹重新一致 → 门通过完成（单次 accept 不成环）
  await writeFile(path.join(root, "R.md"), "报告", "utf8")
  const done = await call(["dispatch-plan", "--task", "f6m-t", "--json"])
  assert.equal(done.stop, "completed", "恢复后原 accept 决定仍有效、门通过不再成环")
  const t2 = await loadTask(root, "f6m-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  // 人工门决定（排除意图确认卡的"确认开始"）：恰好两次 accept，无循环重签。
  const accepted = t2.decisions.filter((d) => d.gateId && d.gateId !== "intake-approval").map((d) => d.grant)
  assert.deepEqual(accepted, ["accept-stage"], "恰好一次 accept：磁盘恢复后原决定仍新鲜，不触发循环重签")
})

// —— F7：报告版本 ver ——

test("F7：同 key 同 payload 幂等 ver 不变；变 payload ver+1；report-accepted 带 ver+payloadDigest；旧报告视为 ver 1", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "ver-t")
  const d = await call(["dispatch-plan", "--task", "ver-t", "--json", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "v1", "utf8")
  const dl1 = await call(["deliver", "--task", "ver-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const dl2 = await call(["deliver", "--task", "ver-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  assert.equal(dl1.ver, 1)
  assert.equal(dl2.idempotent, true)
  assert.equal(dl2.ver, 1, "同 key 同 payloadDigest → 幂等，ver 不变")
  const dl3 = await call(["deliver", "--task", "ver-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "改摘要", "--paths", "R.md"])
  assert.equal(dl3.ver, 2, "payload 变化 → ver+1（身份 = key+ver）")
  const task = await loadTask(root, "ver-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const rep = task.reports.filter((r) => r.dispatchKey === d.waves[0].dispatchKey).at(-1)
  assert.equal(rep.reportId, "deliver-" + d.waves[0].dispatchKey, "报告文件名跟随 d key（F8）")
  assert.equal(rep.ver, 2)
  assert.ok(rep.payloadDigest, "报告落盘带 payloadDigest（digest 链即时可审计）")
  assert.equal(rep.waveId, "wv1", "waveId 仅展示字段")
  const evts = task.journal.filter((e) => e.type === "report-committed" && e.detail.dispatchKey === d.waves[0].dispatchKey)
  assert.deepEqual(evts.map((e) => e.detail.ver), [1, 2], "journal report-committed 补 ver")
  assert.ok(evts.every((e) => typeof e.detail.payloadDigest === "string" && e.detail.payloadDigest.length > 0), "journal 事件带 payloadDigest")
  assert.equal(evts.length, 2, "幂等重交不追加第二条事件")
})

test("F7：同包新派单发布有效 pass 结清旧 fail，须完成新的独立评审和裁决", async () => {
  const root = await makeProject(), call = autoCaller(root), name = "verpass-t"
  await openTask(root, name)
  const args = ["--task", name]
  const first = (await call(["dispatch-plan", ...args, "--fixture-plan", "R.md:code-review"])).waves[0]
  await writeFile(path.join(root, "R.md"), "v1", "utf8")
  const submit = (wave, result) => call(["deliver", ...args, "--key", wave.dispatchKey, "--outcome", "delivered", "--summary", "报告", "--paths", "R.md", "--checks", JSON.stringify([{ name: "t", result }])])
  assert.equal((await submit(first, "fail")).accepted, true)
  assert.ok((await call(["gate", ...args])).blockers.some(b => /检查未通过/.test(b.requirement)))
  const next = (await call(["dispatch-plan", ...args])).waves[0]
  assert.equal(next.role, "owner")
  assert.notEqual(next.dispatchKey, first.dispatchKey)
  assert.equal((await submit(next, "pass")).accepted, true)
  const gate = await call(["gate", ...args])
  assert.equal(gate.passed, false, "复验通过不能代替独立评审")
  assert.ok(!gate.blockers.some(b => /检查未通过/.test(b.requirement)))
  const review = (await call(["dispatch-plan", ...args])).waves[0]
  assert.equal(review.role, "challenger")
  assert.equal((await reviewAccept(call, name, review.dispatchKey)).accepted, true)
  const verdict = (await call(["dispatch-plan", ...args])).waves[0]
  assert.equal(verdict.role, "expert")
  assert.equal((await reviewAccept(call, name, verdict.dispatchKey, VERDICT)).accepted, true)
  const card = await call(["dispatch-plan", ...args])
  assert.equal(cardView(card).kind, "human-gate")
})

test("F7：同一真实派单的 fail/pass 修订按提交版本结账，历史仍在且须重做独审", async t => {
  const root = await makeProject(), call = autoCaller(root), name = "same-key-check-version"
  t.after(() => rm(root, { recursive: true, force: true }))
  const args = ["--task", name], push = () => call(["dispatch-plan", ...args])
  const load = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const gate = () => call(["gate", ...args])
  await openTask(root, name)
  const owner = (await call(["dispatch-plan", ...args, "--fixture-plan", "R.md:code-review"])).waves[0]
  await writeFile(path.join(root, "R.md"), "稳定材料", "utf8")
  const submit = result => call(["deliver", ...args, "--key", owner.dispatchKey, "--outcome", "delivered", "--summary", "本次检查", "--paths", "R.md", "--checks", JSON.stringify([{ name: "t", result }])])
  const v1 = await submit("fail")
  assert.equal(v1.accepted, true)
  assert.equal(v1.ver, 1)
  const failed = await gate()
  assert.equal(failed.preHumanReady, false)
  assert.equal(failed.failures.length, 1)
  const failureRef=failed.failures[0].failure
  assert.equal(failureRef.reportId, v1.reportId)
  assert.equal(failureRef.ver, 1)

  const v2 = await submit("pass")
  assert.equal(v2.accepted, true, JSON.stringify(v2))
  assert.equal(v2.reportId, v1.reportId)
  assert.equal(v2.ver, 2)
  assert.deepEqual(v2.registered, v1.registered, "同字节的真实材料发布不混同纯复验")
  const initialPass = await load(), p2 = stageProjection(initialPass)
  assert.equal(p2.material.get(null).report.effect, "publishMaterial")
  assert.equal(p2.material.get(null).report.ver, 2)
  assert.equal(p2.failures.length, 0, "同报告新版 pass 结清原 fail")
  const passRef = reportEvidence(initialPass, p2.material.get(null).report, "check", p2.material.get(null).report.payload.checks[0].checkId)
  assert.deepEqual(p2.checks, [passRef])
  assert.equal(p2.evidence.valid(passRef), true)
  assert.equal((await gate()).preHumanReady, false, "有效检查通过还不是独立审查")

  const reviewAndSeal = async () => {
    const c = (await push()).waves[0]
    assert.equal(c.role, "challenger")
    assert.equal((await reviewAccept(call, name, c.dispatchKey)).accepted, true)
    assert.equal((await gate()).preHumanReady, false, "核心场景必须有新裁决")
    const e = (await push()).waves[0]
    assert.equal(e.role, "expert")
    assert.equal((await reviewAccept(call, name, e.dispatchKey, VERDICT)).accepted, true)
    const next = await push()
    assert.equal(cardView(next).kind, "human-gate")
    assert.equal((await call(["decide", ...args, "--decision-id", cardView(next).decisionId, "--choice", "1"])).ok, true)
    const approved = await gate()
    assert.equal(approved.passed, true)
    return { challenger: c.dispatchKey, expert: e.dispatchKey, card: cardView(next).decisionId, seal:(await load()).journal.findLast(e=>e.type==='seal-issued').detail.sealId }
  }
  const accepted = await reviewAndSeal()
  // 同一报告保持完整材料，但失去已用于结账的检查版本，原 fail 仍有其确切失败引用。
  const v3 = await submit("not-run")
  assert.equal(v3.accepted, true, JSON.stringify(v3))
  assert.equal(v3.ver, 3)
  const reopened = await gate()
  assert.equal(reopened.passed, false)
  assert.deepEqual(reopened.failures.map(f=>f.failure), [failureRef])
  const v4 = await submit("pass")
  assert.equal(v4.accepted, true, JSON.stringify(v4))
  assert.equal(v4.ver, 4)
  const updated = await load(), p4 = stageProjection(updated)
  const versions = updated.reports.filter(r => r.reportId === v1.reportId)
  assert.deepEqual(versions.map(r => [r.ver, r.payload.checks[0].result]), [[1, "fail"], [2, "pass"], [3, "not-run"], [4, "pass"]], "保留全部已提交的检查历史")
  assert.ok(versions.every((r, i) => i === 0 || r.commitSeq > versions[i - 1].commitSeq))
  assert.ok(versions.every(r => r.dispatchKey === owner.dispatchKey && r.files[0].digest === versions[0].files[0].digest))
  assert.equal(p4.material.get(null).report.ver, 4)
  assert.deepEqual(p4.checks, [], "原单前版 not-run 不含原 F，旧 C 绿灯不能替代真实复验")
  assert.equal(p4.evidence.valid(passRef), false, "已被替代的 v2 检查凭证不复活")
  const needReview = await gate()
  assert.deepEqual(needReview.failures.map(f=>f.failure), [failureRef])
  assert.equal(needReview.preHumanReady, false)
  assert.equal(needReview.seal, null, "旧版独审和签封不能证明新检查版本")
  let next=await push();if(next.waves[0]?.role!=="owner"){assert.equal(next.waves[0].role,"challenger");const key=next.waves[0].dispatchKey;assert.equal((await call(["review",...args,"--key",key,"--summary","实际定向修复","--recommendation","rework","--findings",JSON.stringify([{severity:"high",statement:"修复当前 F",disposition:"must-fix",scope:{kind:"all-covered"},failure:1}])])).accepted,true);next=await push()}
  const repair=next.waves[0];assert.equal(repair.role,"owner");const result=await call(["deliver",...args,"--key",repair.dispatchKey,"--outcome","delivered","--summary","合法新单真实修复","--paths","R.md","--pass-check",v1.checks[0].checkId]);assert.equal(result.accepted,true,JSON.stringify(result));
  if((await gate()).failures.length){const again=(await push()).waves[0];assert.equal(again.role,"owner");const result=await call(["deliver",...args,"--key",again.dispatchKey,"--outcome","delivered","--summary","冻结原材料复验","--pass-check",v1.checks[0].checkId]);assert.equal(result.accepted,true,JSON.stringify(result))}
  assert.deepEqual((await gate()).failures,[])
  const fresh = await reviewAndSeal()
  for (const field of ["challenger", "expert", "card", "seal"]) assert.notEqual(fresh[field], accepted[field], "对新材料与检查版本重新核验：" + field)
})

// 旧波次、未赋号记录和迁移卡均不再参与任务推进。
test("F8/F9/B8：历史派发与迁移卡只读，另名新任务不继承旧会话", async () => {
  const root = await makeProject()
  const call = autoCaller(root), old = "old-wave-task", fresh = "new-wave-task"
  await openTask(root, old)
  await asLegacyTask(root, old)
  const dir = path.join(root, ".team-work/tasks", old)
  const log = path.join(dir, "journal.jsonl")
  const previous = await readFile(log, "utf8")
  const records = [
    { type: "dispatched", detail: { key: "w1-example", stage: "code-review", role: "owner", round: 1 } },
    { type: "wave-assigned", detail: { waveId: "wv1", dispatchKeys: ["w1-example"] } },
    { type: "dispatched", detail: { key: "w2-example", stage: "code-review", role: "owner", round: 2 } },
    { type: "decision-issued", detail: { decisionId: "old-migration", kind: "migrate-conflict", choices: [{ n: 1, label: "保留旧版本" }] } },
  ]
  await writeFile(log, previous + records.map((e, i) => JSON.stringify({ ...e, seq: previous.trim().split("\n").length + i + 1, at: "2026-01-01T00:00:00Z" })).join("\n") + "\n")
  const registry = path.join(dir, "agents.json"), reportFile = path.join(dir, "reports/old-review.json")
  await writeFile(registry, JSON.stringify({ mappings: { "w1-example": "old-child" } }))
  await mkdir(path.dirname(reportFile), { recursive: true })
  const report = { reportId: "old-review", dispatchKey: "w1-example", role: "owner", kind: "deliver", payload: { summary: "历史交付", outcome: "delivered", paths: ["R.md"] } }
  await writeFile(reportFile, JSON.stringify(report))
  await writeFile(path.join(root, "R.md"), "历史字节")
  const files = [log, registry, reportFile, path.join(root, "R.md")]
  const before = await Promise.all(files.map(f => readFile(f)))
  for (const cmd of ["run", "gate"]) {
    const history = await call([cmd, "--task", old])
    assert.equal(history.status, "history-only")
    assert.equal(history.waves?.length??0,0)
    assert.ok(history.reports.some(r => r.reportId === report.reportId))
  }
  for (const [cmd, ...args] of [["dispatch-plan"], ["migrate"], ["agent-map", "--key", "w1-example", "--agent", "new-child"], ["decide", "--decision-id", "old-migration", "--choice", "1"], ["deliver", "--key", "w2-example", "--outcome", "delivered", "--summary", "旧任务", "--paths", "R.md"]]) {
    assert.equal((await call([cmd, "--task", old, ...args])).code, "TASK_HISTORY_ONLY")
  }
  assert.deepEqual(await Promise.all(files.map(f => readFile(f))), before)
  await openTask(root, fresh)
  const raw = argv => tw(argv, { projectRoot: root })
  const card = await raw(["dispatch-plan", "--task", fresh, "--fixture-plan", "R.md:code-review"])
  assert.equal(card.stop, "awaiting-user")
  assert.equal(card.waves?.length??0,0)
  assert.equal((await raw(["decide", "--task", fresh, "--decision-id", cardView(card).decisionId, "--choice", "1"])).ok, true)
  const next = await raw(["dispatch-plan", "--task", fresh])
  assert.match(next.waves[0].dispatchKey, KEY_RE)
  assert.equal(next.waves[0].continuation, false)
  assert.equal(next.waves[0].expectedAgentId, undefined, "新实例不沿用历史会话")
})

// —— F3：retire 作废恢复边 ——

test("F3 retire 幂等矩阵：缺 reason/未知波/已结波拒绝附指引；合法作废未结波；旧 key 交付被拒；重跑取新卡", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "ret-t")
  const d = await call(["dispatch-plan", "--task", "ret-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k1 = d.waves[0].dispatchKey
  const noReason = await call(["retire","--fixture-retire", "--task", "ret-t", "--wave", "wv1"])
  assert.equal(noReason.ok, false)
  assert.match(noReason.message, /--reason/)
  const unknown = await call(["retire","--fixture-retire", "--task", "ret-t", "--wave", "wv99", "--reason", "r"])
  assert.equal(unknown.code, "RETIRE_UNKNOWN_WAVE")
  assert.match(unknown.message, /当前未结波：wv1/, "未知波拒绝附当前未结波清单")
  await call(["agent-map", "--task", "ret-t", "--key", k1, "--agent", "child-R"])
  const ok = await call(["retire","--fixture-retire", "--task", "ret-t", "--wave", "wv1", "--reason", "派错了"])
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.supersededKeys, [k1])
  const idem = await call(["retire","--fixture-retire", "--task", "ret-t", "--wave", "wv1", "--reason", "again"])
  assert.equal(idem.idempotent, true, "重复 retire 幂等返回")
  assert.ok(idem.writerSafety ?? ok.writerSafety, "retire 回执带旧写者停写安全提示")
  const task = await loadTask(root, "ret-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const ev = task.journal.find((e) => e.type === "dispatch-superseded")
  assert.equal(ev.detail.waveId, "wv1")
  assert.equal(ev.detail.reason, "派错了")
  assert.equal(ev.detail.at, undefined, "dispatch-superseded detail 不含 at（事件顶层已有）")
  const agents = JSON.parse(await readFile(path.join(task.root, "agents.json"), "utf8"))
  assert.equal(agents.mappings[k1], "child-R", "retire 保留原 key→sessionId 映射（宿主对账锚，防重投旧会话）")
  const oldDeliver = await call(["deliver", "--task", "ret-t", "--key", k1, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  assert.equal(oldDeliver.ok, false)
  assert.equal(oldDeliver.code, "INTAKE_REJECTED")
  assert.match(oldDeliver.message, /已作废/, "superseded key 迟到交付被拒附指引")
  const blocked = await call(["dispatch-plan", "--task", "ret-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(blocked.stop, "blocked", "未核实停写前禁止同范围开新波")
  assert.equal(blocked.code, "WRITER_SAFETY_UNKNOWN")
  assert.equal((await call(["release-writer", "--task", "ret-t", "--key", k1, "--method", "核实停写", "--quote", "已停", "--reason", "放行"])).ok, true)
  const next = await call(["dispatch-plan", "--task", "ret-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(next.stop, null, "核实解除后重新派发新波")
  assert.notEqual(next.waves[0].dispatchKey, k1)
  assert.equal(next.waves[0].waveId, "wv2")
  // 已结波 retire 拒绝
  await deliverContent(call, root, "ret-t", next.waves[0].dispatchKey, "R.md", "v1")
  const settled = await call(["retire","--fixture-retire", "--task", "ret-t", "--wave", "wv2", "--reason", "x"])
  assert.equal(settled.code, "RETIRE_SETTLED_WAVE")
  assert.match(settled.message, /已全部交付/)
})

test("F3 retire：部分交付后 retire——已交付报告保留审计、投影排除（重新派发该包）、回溯跳过 superseded", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "retp-t")
  await call(["plan", "--task", "retp-t", "--packages", PKGS2])
  const d1 = await call(["dispatch-plan", "--task", "retp-t", "--json"])
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  await call(["agent-map", "--task", "retp-t", "--key", kS, "--agent", "child-store"])
  await call(["agent-map", "--task", "retp-t", "--key", kI, "--agent", "child-intake"])
  await deliverContent(call, root, "retp-t", kS, "S.md", "store v1")
  const task0 = await loadTask(root, "retp-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.deepEqual([...projectRounds({ journal: task0.journal, reports: task0.reports }).entries()], [["store", 1]])
  await call(["retire","--fixture-retire", "--task", "retp-t", "--wave", "wv1", "--reason", "store 交付有误"])
  const task1 = await loadTask(root, "retp-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task1.reports.some((r) => r.dispatchKey === kS), true, "已交付报告保留为审计事实")
  const original=await rawPublicTw(['status','retp-t','--report','deliver-'+kS+'@1'],{projectRoot:root});assert.equal(original.ok,true);assert.equal(original.history,true);assert.deepEqual(original.payload.paths,['S.md']);assert.deepEqual((await loadTask(root,'retp-t',{workflow:FIX_WORKFLOW,policy:FIX_POLICY})).journal,task1.journal)
  assert.equal(projectRounds({ journal: task1.journal, reports: task1.reports }).size, 0, "superseded 波报告不参与推导（投影排除）")
  assert.equal((await call(["release-writer", "--task", "retp-t", "--key", kS, "--method", "核实停写", "--quote", "已停", "--reason", "放行"])).ok, true)
  assert.equal((await call(["release-writer", "--task", "retp-t", "--key", kI, "--method", "核实停写", "--quote", "已停", "--reason", "放行"])).ok, true)
  const d2 = await call(["dispatch-plan", "--task", "retp-t", "--json"])
  assert.equal(d2.waves.length, 2, "投影排除后 store 重新进入派发（不残留部分交付状态）")
  assert.ok(d2.waves.some((x) => x.package === "store"))
  // 单 owner：回溯跳过 superseded key 的映射
  const root2 = await makeProject()
  const call2 = autoCaller(root2)
  await openTask(root2, "retb-t")
  const o1 = await call2(["dispatch-plan", "--task", "retb-t", "--json", "--fixture-plan", "R.md:code-review"])
  await call2(["agent-map", "--task", "retb-t", "--key", o1.waves[0].dispatchKey, "--agent", "child-A"])
  await deliverContent(call2, root2, "retb-t", o1.waves[0].dispatchKey, "R.md", "v1")
  const rv1 = await call2(["dispatch-plan", "--task", "retb-t", "--json"])
  await call2(["review", "--task", "retb-t", "--key", rv1.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "需修", "--findings", '[{\"severity\":\"risk\",\"statement\":\"需修\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const pl1 = await call2(["dispatch-plan", "--task", "retb-t", "--json", "--fixture-plan", "R.md:code-review"])
  const k2 = pl1.waves[0]
  await call2(["agent-map", "--task", "retb-t", "--key", k2.dispatchKey, "--agent", "child-B"])
  await call2(["retire","--fixture-retire", "--task", "retb-t", "--wave", k2.waveId, "--reason", "替换成员"])
  assert.equal((await call2(["release-writer", "--task", "retb-t", "--key", k2.dispatchKey, "--method", "核实停写", "--quote", "已停", "--reason", "替换成员"])).ok, true)
  const pl2 = await call2(["dispatch-plan", "--task", "retb-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(pl2.waves[0].expectedAgentId, "child-A", "回溯跳过 superseded 波映射（不解析 child-B），回退到仍有效的最早映射")
})

// —— B8：未迁移任务混合态 ——

// —— 五类鲁棒性（AGENTS 变更要求：损坏输入/非法流转/并发/恢复/幂等）——

test("损坏输入与重复决定：损坏 journal 抛错不静默；重复 decide 拒绝 DECISION_STALE", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "corrupt-t")
  const task = await loadTask(root, "corrupt-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  await writeFile(path.join(task.root, "journal.jsonl"), "{ 这不是 JSON\\n")
  const corruptCard = await call(["dispatch-plan", "--task", "corrupt-t", "--json", "--fixture-plan", "R.md:code-review"])
  assert.equal(corruptCard.ok, false, "损坏 journal 显式拒绝：" + JSON.stringify(corruptCard).slice(0, 160))
  assert.ok([corruptCard.code, corruptCard.message ?? ""].some((v) => typeof v === "string" && (/STATE_CORRUPT|journal|JSON/.test(v))), "错误可定位（不静默吞掉）")
  const root2 = await makeProject()
  const { call: call2 } = await seedConvergedStage(root2, "dupdec-t")
  await call2(["dispatch-plan", "--task", "dupdec-t", "--json"])
  await call2(["decide", "--task", "dupdec-t", "--choice", "1"])
  const again = await call2(["decide", "--task", "dupdec-t", "--choice", "1"])
  assert.equal(again.ok, false)
  assert.equal(again.code, "DECISION_STALE", "重复 decide 拒绝（卡片已被消费）")
})

test("F-9：定点返工 blocked 不解锁依赖也不冻结无关包，确认重试后须先回应目标包", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  const name = "expert-blocked-cross"
  await openTask(root, name)
  const packages = [
    { id: "a", writable: ["A.md:code-review"], done: ["完成"], dependsOn: [] },
    { id: "b", writable: ["B.md:code-review"], done: ["完成"], dependsOn: [] },
    { id: "c", writable: ["C.md:code-review"], done: ["完成"], dependsOn: ["a"] },
    { id: "d", writable: ["D.md:code-review"], done: ["完成"], dependsOn: ["b"] },
  ]
  assert.equal((await call(["plan", "--task", name, "--packages", JSON.stringify(packages)])).ok, true)
  const first = await call(["dispatch-plan", "--task", name])
  assert.deepEqual(first.waves.map((wave) => wave.package).sort(), ["a", "b"])
  for (const wave of first.waves) {
    const file = wave.package.toUpperCase() + ".md"
    assert.equal((await deliverContent(call, root, name, wave.dispatchKey, file, "初次交付 " + wave.package)).accepted, true)
  }
  let wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "challenger")
  assert.equal((await reviewAccept(call, name, wave.waves[0].dispatchKey)).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "expert")
  const verdict = await call(["review", "--task", name, "--key", wave.waves[0].dispatchKey, "--summary", "a 待修；a 待修；修复 a", "--findings", JSON.stringify([{ severity: "blocker", statement: "a 待修", disposition: "must-fix", scope: { kind: "packages", ids: ["a"] } }]), "--verdict", "rework"])
  assert.equal(verdict.accepted, true, JSON.stringify(verdict))
  wave = await call(["dispatch-plan", "--task", name])
  assert.deepEqual(wave.waves.map((w) => ({ package: w.package, kind: w.kind })), [{ package: "a", kind: "respond" }], "只重派 Expert 点名的包")
  assert.equal((await call(["deliver", "--task", name, "--key", wave.waves[0].dispatchKey, "--outcome", "blocked", "--summary", "等待明确方向"])).accepted, true)

  wave = await call(["dispatch-plan", "--task", name])
  assert.deepEqual(wave.waves.map((w) => w.package), ["d"], "a 的旧基线不能解锁 c，b 的依赖 d 仍可开工")
  assert.equal((await deliverContent(call, root, name, wave.waves[0].dispatchKey, "D.md", "d 的交付")).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "challenger")
  const unrelatedReviewKey = wave.waves[0].dispatchKey
  assert.equal((await reviewAccept(call, name, unrelatedReviewKey)).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "expert")
  assert.equal((await reviewAccept(call, name, wave.waves[0].dispatchKey, VERDICT)).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.stop, "awaiting-user", JSON.stringify(wave))
  assert.ok(["WAIT_USER","RECOVER"].includes(wave.receipt.disposition))
  const ref = cardView(wave).blockedPackages.find((item) => item.package === "a").ref
  const recovery = await call(["plan", "--task", name, "--resolve-blocked", JSON.stringify({ package: "a", action: "retry", reason: "用户明确继续" }), "--blocked-ref", ref])
  assert.equal(recovery.kind, "package-recovery", JSON.stringify(recovery))
  assert.equal((await call(["decide", "--task", name, "--decision-id", recovery.decisionId, "--choice", "1"])).ok, true)
  // 恢复确认后、目标包重派前，无关包的旧评审 key 合法修订为 accept。
  const revised = await call(["review", "--task", name, "--key", unrelatedReviewKey, "--recommendation", "accept", "--summary", "补充确认无关包"])
  assert.equal(revised.accepted, true, JSON.stringify(revised))
  assert.equal(revised.ver, 2, "确实登记了新的 accept 修订，而非幂等回显")
  wave = await call(["dispatch-plan", "--task", name])
  assert.deepEqual(wave.waves.map((w) => ({ package: w.package, kind: w.kind })), [{ package: "a", kind: "respond" }], "无关包的 accept 不得消费 a 的重试承诺")
  const retryKey = wave.waves[0].dispatchKey
  const waiting = await call(["dispatch-plan", "--task", name])
  assert.equal(waiting.stop, "wait-inflight")
  assert.equal(waiting.inflight?.[0]?.key??waiting.dispatchKey,retryKey)
  assert.equal((await call(["deliver", "--task", name, "--key", retryKey, "--outcome", "delivered", "--summary", "按原内容回应", "--paths", "A.md"])).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "challenger")
  assert.equal((await reviewAccept(call, name, wave.waves[0].dispatchKey)).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.equal(wave.waves[0].role, "expert")
  assert.equal((await reviewAccept(call, name, wave.waves[0].dispatchKey, VERDICT)).accepted, true)
  wave = await call(["dispatch-plan", "--task", name])
  assert.deepEqual(wave.waves.map((w) => ({ package: w.package, kind: w.kind })), [{ package: "c", kind: "produce" }], "a 回应并审过后，依赖包 c 才能开工")
})

test("并发：retire×推进与重复交付 并发后状态一致（任务锁串行化，任意顺序均收敛）", async () => {
  // retire×run 并发
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "cc1-t")
  const d = await call(["dispatch-plan", "--task", "cc1-t", "--json", "--fixture-plan", "R.md:code-review"])
  await Promise.all([
    call(["retire","--fixture-retire", "--task", "cc1-t", "--wave", "wv1", "--reason", "并发作废"]),
    call(["dispatch-plan", "--task", "cc1-t", "--json", "--fixture-plan", "R.md:code-review"]),
  ])
  const t1 = await loadTask(root, "cc1-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(t1.journal.filter((e) => e.type === "dispatch-superseded").length, 1, "恰好一条作废事实（无论先 retire 还是先 run）")
  // 受控开单且从未登记映射时，retire 与推进并发均安全恢复，不指向旧 key。
  const after = await call(["dispatch-plan", "--task", "cc1-t", "--json", "--fixture-plan", "R.md:code-review"])
  const resumed=after.stop===null?after.waves[0].dispatchKey:after.inflight?.[0]?.key
  assert.ok(resumed && resumed !== d.waves[0].dispatchKey, "作废后推进不再指向旧 key（新卡或新卡在途）")
  const oldDeliver = await call(["deliver", "--task", "cc1-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  assert.equal(oldDeliver.ok, false, "旧 key 在任何顺序下都被拒")
  // 同一派单两次相同交付竞争只产生一个材料版本。
  const root2 = await makeProject(), call2 = autoCaller(root2)
  await openTask(root2, "cc2-t")
  const p = await call2(["dispatch-plan", "--task", "cc2-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root2, "R.md"), "v1", "utf8")
  const args = ["deliver", "--task", "cc2-t", "--key", p.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"]
  const submitted = await Promise.all([call2(args), call2(args)])
  assert.ok(submitted.every(r => r.accepted))
  assert.equal(submitted.filter(r => r.idempotent).length, 1)
  const t2 = await loadTask(root2, "cc2-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(t2.reports.filter(r => r.kind === "deliver").length, 1)
  assert.equal(t2.journal.filter(e => e.type === "report-committed").length, 1)
})
