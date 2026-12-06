import { cardView,decisionView,roleModel } from "./support/v3-fixtures.mjs"
// 核心回归：策略和路径等纯函数，以及 keyseal/1 实际签发、收单、波次和门禁。
// 规约映射：§2 I5/I6/I7、§3 E2E-14；批准设计 §8（技术就绪与签封分开）、§11（历史只读）。

import test, { after } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { reportOrderComparator, scenePolicy, resolveExpertRequired } from "../runtime-v3/waves.mjs"
import { artifactsFingerprint, artifactFingerprints } from "../runtime-v3/gate.mjs"
import { writablePathsOverlap } from "../runtime-v3/domain/writable.mjs"
import { loadTask } from "../runtime-v3/store.mjs"
import { makeProject, caller, autoCaller, openTask, asLegacyTask, FIX_WORKFLOW, FIX_POLICY } from "./support/v3-fixtures.mjs"

const home = await mkdtemp(path.join(tmpdir(), "tw-core-home-"))
process.env.HOME = home
after(() => rm(home, { recursive: true, force: true }))
const here = path.dirname(fileURLToPath(import.meta.url))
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
    if (wave.role === "expert") extra.push("--verdict", JSON.stringify({ outcome, rationale: "核对本次材料", confidence: "high", recommendedAction: "按裁决处理" }))
    const receipt = await call("review", "--key", wave.dispatchKey, "--recommendation", recommendation, "--summary", summary, ...extra)
    assert.equal(receipt.accepted, true, JSON.stringify(receipt))
    return receipt
  }
  const extra = [...(expertReview ? ["--expert-review", expertReview] : []), ...(access ? ["--access", JSON.stringify(access)] : [])]
  await openTask(root, name, { entry, extra })
  assert.equal((await state()).protocol, "keyseal/1")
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

test("技术裁决四态：策略原值、任务默认、阶段显式覆盖及回策略优先级同源", () => {
  for (const policyCore of [false, true]) {
    const stageDef = { id: "custom-stage", teamScene: "custom-scene" }
    const p = { ...policy, scenes: { "custom-scene": { core: policyCore } } }
    const variants = [
      [undefined, policyCore],
      [{ default: "require" }, true],
      [{ default: "skip" }, false],
      [{ default: "require", stages: { "custom-stage": "skip" } }, false],
      [{ default: "skip", stages: { "custom-stage": "require" } }, true],
      [{ default: policyCore ? "skip" : "require", stages: { "custom-stage": "policy" } }, policyCore],
      [{ default: "skip", stages: { "other-stage": "require" } }, false],
      [{ stages: { "custom-stage": "require" } }, true],
      [{ stages: { "custom-stage": "skip" } }, false],
    ]
    for (const [expertReview, required] of variants) {
      const context = { stageDef, stageId: stageDef.id, intent: expertReview ? { expertReview } : {} }
      assert.equal(resolveExpertRequired({ policy: p, ...context }), required)
      const sp = scenePolicy(p, stageDef.teamScene, context)
      assert.equal(sp.policyCore, policyCore)
      assert.equal(sp.core, required)
    }
  }
})

for (const required of [false, true]) {
  test("门禁只免裁决：Challenger 和人工批准仍必需（" + (required ? "require" : "skip") + "）", async t => {
    const f = await fixture(t, "gate-contract", { expertReview: required ? "require" : "skip", graph: workflow, teamPolicy: policy })
    const owner = await wave(f, "owner", "--fixture-plan", "R.md:code-review")
    // 直接从 code-review 介入，不把历史阶段产物当成此阶段必交项。
    const initial = await f.gate()
    assertNotReady(initial)
    const missing = initial.blockers.filter(b => b.requirement.includes("尚未登记")).map(b => b.requirement)
    assert.deepEqual(missing, ["阶段产出物 code-review 尚未登记"])
    await f.deliver(owner, "R.md", "合成材料")
    const early = await f.gate()
    assertNotReady(early)
    assert.ok(early.blockers.some(b => /非作者评审未接受/.test(b.requirement)))
    await f.review(await wave(f, "challenger"))
    let reviewed = await f.gate()
    assert.equal(reviewed.blockers.some(b => /Expert.*裁决/.test(b.requirement)), required)
    if (required) {
      assertNotReady(reviewed)
      await f.review(await wave(f, "expert"))
      reviewed = await f.gate()
    }
    assert.equal(reviewed.preHumanReady, true)
    assert.equal(reviewed.passed, false)
    assert.ok(reviewed.blockers.some(b => b.awaitingUser && b.humanSeal))
    assert.equal(reviewed.seal, null, "技术意见不能代签")
    const pending = await f.advance()
    assert.equal(pending.stop, "awaiting-user")
    assert.equal(cardView(pending).kind, "human-gate")
    assert.deepEqual(pending.waves, [])
    assert.equal((await f.choose(cardView(pending))).ok, true)
    assert.equal((await f.gate()).seal.signedBy.role, "Human")
    assert.equal((await f.gate()).passed, true)
    const done = await f.advance()
    assert.equal(done.stop, "completed")
    const committed = (await f.state()).journal.length
    assert.equal((await f.run()).status, "completed")
    assert.equal((await f.advance()).stop, "completed")
    assert.equal((await f.state()).journal.length, committed, "E2E-14：完成回显不产生第二次完成事实")
  })
}

for (const setting of ["skip", "require"]) {
  test("首轮 Challenger 建议升级沿用户出口，不冒充接受（" + setting + "）", async t => {
    const f = await fixture(t, "escalate-review", { expertReview: setting })
    await f.deliver(await wave(f, "owner", "--fixture-plan", "R.md:code-review"), "R.md", "合成材料")
    await f.review(await wave(f, "challenger"), { recommendation: "escalate" })
    assertNotReady(await f.gate())
    const result = await f.advance()
    assert.equal(result.stop, "awaiting-user")
    assert.deepEqual(result.waves, [])
    assert.match(cardView(result).question, /challenger|挑战者|评审/)
  })
}

test("首轮 Expert 建议升级，不能直接越过技术裁决", async t => {
  const f = await fixture(t, "escalate-expert")
  await f.deliver(await wave(f, "owner", "--fixture-plan", "R.md:code-review"), "R.md", "合成材料")
  await f.review(await wave(f, "challenger"))
  await f.review(await wave(f, "expert"), { outcome: "escalate-to-user" })
  assertNotReady(await f.gate())
  const result = await f.advance()
  assert.equal(result.stop, "awaiting-user")
  assert.deepEqual(result.waves, [])
  assert.match(cardView(result).question, /expert|裁决/)
})

test("I6/三轮收敛：结构化必修意见按实际包计轮，耗尽只点名返工包", async t => {
  const f = await fixture(t, "round-budget", { expertReview: "skip" })
  assert.equal((await f.plan([pkg("a"), pkg("b"), pkg("summary", ["a", "b"])] )).ok, true)
  const first = await f.advance()
  assert.deepEqual(first.waves.map(w => w.package), ["a", "b"], "依赖未就绪不派汇总包")
  for (const item of first.waves) await f.deliver(item, item.package + ".md", "初稿")
  for (let round = 1; round <= 3; round++) {
    await f.review(await wave(f, "challenger"), { recommendation: "rework", scope: targets("a") })
    if (round === 3) break
    const repair = await wave(f, "owner")
    assert.equal(repair.kind, "respond")
    assert.equal(repair.round, round + 1)
    assert.equal(repair.package, "a", "仅重派被明确点名且已审的包")
    assert.equal(repair.continuation, true)
    await f.deliver(repair, "a.md", "修复版本 " + (round + 1))
  }
  const exhausted = await f.advance()
  assert.equal(exhausted.stop, "awaiting-user")
  assert.deepEqual(exhausted.waves, [])
  assert.deepEqual(cardView(exhausted).roundLimit.exhausted.map(item => item.package), ["a"])
})

test("波组 DAG 分层及聚合裁决新鲜度：依赖交付经独审和裁决后解锁，汇总材料仍要独审", async t => {
  const f = await fixture(t, "dag-review")
  assert.equal((await f.plan([pkg("a"), pkg("b"), pkg("summary", ["a", "b"])] )).ok, true)
  const first = await f.advance()
  assert.deepEqual(first.waves.map(w => w.package), ["a", "b"])
  for (const item of first.waves) await f.deliver(item, item.package + ".md", "合成材料")
  await f.review(await wave(f, "challenger"))
  await f.review(await wave(f, "expert"))
  const summary = await wave(f, "owner")
  assert.equal(summary.package, "summary")
  await f.deliver(summary, "summary.md", "组合报告")
  assertNotReady(await f.gate())
  await f.review(await wave(f, "challenger"))
  const freshExpert = await wave(f, "expert")
  assert.equal(freshExpert.continuation, true)
  await f.review(freshExpert)
  assert.equal((await f.gate()).preHumanReady, true)
})

test("人工门新鲜度：裁决义务实际变更后独立复评和签封不能沿用", async t => {
  const f = await fixture(t, "seal-review-setting")
  const accepted = await acceptStage(f)
  const beforeBytes = await readFile(path.join(f.root, "R.md"))
  const proposal = await f.call("intent", "--expert-review", "skip")
  assert.equal(proposal.kind, "intent")
  assert.equal((await f.choose(proposal)).ok, true)
  assertNotReady(await f.gate())
  await f.review(await wave(f, "challenger"))
  const fresh = await f.advance()
  assert.equal(fresh.stop, "awaiting-user")
  assert.equal(cardView(fresh).kind, "human-gate")
  assert.notEqual(cardView(fresh).decisionId, cardView(accepted).decisionId)
  assert.equal((await f.gate()).passed, false, "即使材料字节未变，仍需本次合同对应的封条")
  assert.equal((await f.choose(cardView(fresh))).ok, true)
  const gate = await f.gate()
  assert.equal(gate.passed, true)
  assert.notEqual(gate.sealRecord?.sealId, accepted.sealRecord?.sealId)
  assert.deepEqual(await readFile(path.join(f.root, "R.md")), beforeBytes)
})

test("人工门新鲜度：磁盘暂偏离时不放行，恢复可信同版字节仍用原封条", async t => {
  const access = { presets: [{ name: "stage-work" }, { name: "stage-progress" }], items: [{ holder: "Lead", verb: "restore", path: "R.md", kind: "code-review", mode: "current", uses: 1 }] }
  const f = await fixture(t, "seal-material", { access })
  const { seal } = await acceptStage(f)
  const material = path.join(f.root, "R.md"), original = await readFile(material)
  await writeFile(material, "临时偏离的材料")
  const stale = await f.gate()
  assertNotReady(stale)
  assert.ok(stale.blockers.some(b => /磁盘内容与登记摘要不一致/.test(b.requirement)))
  assert.equal((await f.advance()).stop, "blocked")
  const receipt = await f.call("restore","--fixture-confirm", "--path", "R.md")
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.deepEqual(await readFile(material), original)
  const restored = await f.gate()
  assert.equal(restored.passed, true)
  assert.equal(restored.seal.sealId, seal.sealId)
})

for (const role of ["challenger", "expert"]) {
  test("F-2：" + role + " 同 key 新返工意见使旧封条和旧 accept 失效，实际派修", async t => {
    const f = await fixture(t, "revised-" + role)
    const previous = await acceptStage(f)
    const prior = previous[role]
    const bytes = await readFile(path.join(f.root, "R.md"))
    const next = await f.review(prior, { recommendation: "rework", summary: "补充本轮真实返工意见" })
    assert.equal(next.ver, 2)
    const state = await f.state()
    const versions = state.reports.filter(r => r.dispatchKey === prior.dispatchKey).sort((a, b) => a.ver - b.ver)
    assert.deepEqual(versions.map(r => r.ver), [1, 2])
    // 单独测试时钟回拨：真实提交序比墙钟优先，且同一版本比较相等；不改权威日志或报告字节。
    const compare = reportOrderComparator(state.journal)
    assert.equal(compare(versions[0], { ...versions[0] }), 0)
    assert.ok(compare({ ...versions[1], at: "2026-01-01T00:00:00Z" }, { ...versions[0], at: "2026-01-02T00:00:00Z" }) > 0)
    const gate = await f.gate()
    assertNotReady(gate)
    assert.ok(gate.blockers.some(b => b.requirement.includes(role === "challenger" ? "非作者评审" : "Expert")), JSON.stringify(gate))
    assert.equal(gate.seal, null)
    assert.deepEqual(await readFile(path.join(f.root, "R.md")), bytes, "仅评审意见换版，材料字节未动")
    assert.equal((await wave(f, "owner")).kind, "respond")
  })
}

test("裁决新鲜度：Challenger 合法发布新版 accept 后，旧 Expert 不满足当前门", async t => {
  const f = await fixture(t, "verdict-freshness")
  const previous = await acceptStage(f)
  await f.review(previous.challenger, { summary: "新增实际核对依据" })
  const gate = await f.gate()
  assertNotReady(gate)
  assert.equal(gate.seal, null)
  const expert = await wave(f, "expert")
  assert.equal(expert.continuation, true)
  await f.review(expert)
  const reviewed = await f.advance()
  assert.equal(reviewed.stop, "awaiting-user")
  assert.equal(cardView(reviewed).kind, "human-gate")
  assert.notEqual(cardView(reviewed).decisionId, cardView(previous).decisionId)
  assert.equal((await f.choose(cardView(reviewed))).ok, true)
  assert.equal((await f.gate()).passed, true)
})

test("门：Owner 的 fail 检查先派合法修复，随后独审和必要裁决，不能先签门", async t => {
  const f = await fixture(t, "failed-check")
  const first = await wave(f, "owner", "--fixture-plan", "R.md:code-review")
  await f.deliver(first, "R.md", "初稿", [{ name: "lint", result: "fail" }])
  const gate = await f.gate()
  assertNotReady(gate)
  assert.ok(gate.blockers.some(b => /检查未通过.*lint/.test(b.requirement)))
  const repair = await wave(f, "owner")
  assert.equal(repair.kind, "respond")
  await f.deliver(repair, "R.md", "修复后", [{ name: "lint", result: "pass" }])
  assert.ok(!(await f.gate()).blockers.some(b => /检查未通过/.test(b.requirement)))
  await f.review(await wave(f, "challenger"))
  await f.review(await wave(f, "expert"))
  assert.equal((await f.gate()).preHumanReady, true)
})

test("历史任务的旧式通过事实仅供查阅，不重算为可执行门", async t => {
  const f = await fixture(t, "history-gate")
  await asLegacyTask(f.root, "history-gate")
  const log = path.join(f.root, ".team-work/tasks/history-gate/journal.jsonl")
  const events = (await readFile(log, "utf8")).trim().split("\n").map(JSON.parse)
  const before = events.map(e => JSON.stringify(e)).join("\n") + "\n"
  const last = events.at(-1).seq
  await writeFile(log, before + JSON.stringify({ seq: last + 1, type: "task-completed", at: "2026-01-01T00:00:00Z", detail: { stage: "code-review" } }) + "\n")
  const frozen = await readFile(log)
  assert.equal((await f.run()).status, "history-only")
  assert.equal((await f.gate()).status, "history-only")
  assert.equal((await f.call("dispatch-plan")).code, "TASK_HISTORY_ONLY")
  assert.deepEqual(await readFile(log), frozen)
})

test("可写重叠判定：同名文件/目录与祖先路径组件均重叠，兄弟前缀不重叠", () => {
  // 同一路径只一个 inode：docs 与 docs/、docs 与 docs/x 都判重叠（文件系统同名互斥）
  assert.equal(writablePathsOverlap("docs", "docs/"), true, "文件条目与同名目录条目重叠（同一路径）")
  assert.equal(writablePathsOverlap("docs", "docs/x.md"), true, "文件条目与其下路径重叠（祖先组件）")
  assert.equal(writablePathsOverlap("docs/", "docs/x.md"), true, "目录条目与其下路径重叠")
  assert.equal(writablePathsOverlap("docs", "docs"), true, "相同路径重叠")
  // 兄弟前缀（字符串前缀相同但路径组件不同）不重叠
  assert.equal(writablePathsOverlap("docs/", "docs-x/"), false, "兄弟目录不重叠")
  assert.equal(writablePathsOverlap("docs/", "docs-x/a.md"), false, "目录与兄弟目录下文件不重叠")
  assert.equal(writablePathsOverlap("docs", "other"), false, "不相关路径不重叠")
})

test("artifactFingerprints：目录条目（尾斜杠）归属其下制品，精确条目不扩张", () => {
  const items = [
    { path: "review/findings-a.md", digest: "da" },
    { path: "review/findings-b.md", digest: "db" },
    { path: "review-x/c.md", digest: "dc" },
    { path: "overview.md", digest: "dd" },
  ]
  const pkgs = [
    { id: "a", writable: ["review/:code-review"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["overview.md:doc"], done: ["d"], dependsOn: [] },
  ]
  const fps = artifactFingerprints(items, pkgs)
  // 包 a：目录条目归属 review/ 下两个制品（含指纹实体，非空集 digest）
  assert.equal(fps.a, artifactsFingerprint(items.filter((i) => i.path.startsWith("review/"))), "目录条目下制品归入包指纹（F5/F6 双指纹与僵局检测不漏检）")
  assert.notEqual(fps.a, artifactsFingerprint([]), "目录条目不得把包指纹算成空集")
  // 兄弟目录 review-x 不归包 a（前缀以路径组件为界）
  const withSibling = artifactFingerprints([...items, { path: "review-x/extra.md", digest: "dx" }], pkgs)
  assert.equal(withSibling.a, fps.a, "兄弟前缀（review-x）不归入目录条目")
  // 精确条目只归自身
  assert.equal(fps.b, artifactsFingerprint([items[3]]), "精确条目只归属自身路径")
})
