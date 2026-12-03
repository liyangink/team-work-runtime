// DSH 绑定：调用配置快照解析、dispatch-plan、models、init 与模型快照。
import assert from "node:assert/strict"
import { writeFile, readFile, access, mkdir, cp, mkdtemp, symlink, chmod, readdir, realpath, rm } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import fsPromises from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test, { mock } from "node:test"

import { tw } from "../runtime-v3/cli.mjs"
import { loadTask } from "../runtime-v3/store.mjs"
import { resolveTiers, validateTierSettings, TIERS } from "../runtime-v3/dsh-map.mjs"
import { FIX_WORKFLOW, FIX_POLICY, makeProject, autoCaller, caller, openTask, seedConvergedStage } from "./support/v3-fixtures.mjs"

const BASE_CONFIG = {
  entryId: "team-work-dsh", profile: "fixture-profile", tiers: {
    junior: { provider: "vendor-junior", model: "model-junior" },
    senior: { provider: "vendor-senior", model: "model-senior" },
    expert: { provider: "vendor-expert", model: "model-expert" },
  },
}
process.env.TW_DSH_CONFIG = JSON.stringify(BASE_CONFIG)

async function setConfig(config) { process.env.TW_DSH_CONFIG = JSON.stringify(config) }

async function hasFile(file) {
  return access(file).then(() => true, () => false)
}

async function withEnvironment(values, action) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    return await action()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test("调用快照：完整三档从插件配置解析并携带 entry/profile 来源", async () => {
  const resolved = await resolveTiers({ configSnapshot: {
    entryId: "team-work-dsh", profile: "fixture-profile", tiers: {
      junior: { provider: "vendor-junior", model: "model-junior" },
      senior: [{ provider: "vendor-senior", model: "model-senior", effort: "high" }],
      expert: { provider: "vendor-expert", model: "model-expert" },
    },
  } })
  assert.equal(resolved.source, "dsh-plugin-config")
  assert.equal(resolved.entryId, "team-work-dsh")
  assert.equal(resolved.profile, "fixture-profile")
  assert.equal(Object.hasOwn(resolved, "file"), false)
  assert.equal(resolved.tiers.junior.model, "model-junior")
  assert.equal(resolved.tiers.senior.effort, "high")
  assert.equal(resolved.tiers.expert.source, "dsh-plugin-config")
  assert.deepEqual(resolved.warnings, [])
})

test("调用快照：环境 JSON 生效，缺失或损坏只返回 unresolved", async () => {
  await withEnvironment({ TW_DSH_CONFIG: JSON.stringify({ entryId: "team-work-dsh", profile: "env-profile", tiers: {
    junior: { provider: "snapshot-provider", model: "snapshot-junior" },
    senior: { provider: "snapshot-provider", model: "snapshot-senior" },
    expert: { provider: "snapshot-provider", model: "snapshot-expert" },
  } }) }, async () => {
    assert.equal((await resolveTiers()).tiers.junior.model, "snapshot-junior")
  })
  for (const input of [undefined, "{invalid", "null", "[]", '{"tiers":{}}']) {
    await withEnvironment({ TW_DSH_CONFIG: input }, async () => {
      const resolved = await resolveTiers()
      for (const tier of TIERS) assert.equal(resolved.tiers[tier].source, "unresolved")
      assert.equal(resolved.profile, "unresolved")
      assert.match(resolved.warnings.join("\n"), /TW_DSH_CONFIG/)
      assert.equal(Object.hasOwn(resolved, "file"), false)
    })
  }
})

test("调用快照：未知封套字段和继承来源不当成可信输入", async () => {
  for (const configSnapshot of [{ ...BASE_CONFIG, extra: true }, Object.create(BASE_CONFIG)]) {
    const resolved = await resolveTiers({ configSnapshot })
    for (const tier of TIERS) assert.equal(resolved.tiers[tier].source, "unresolved")
    assert.match(resolved.warnings.join("\n"), /TW_DSH_CONFIG/)
  }
})

test("调用快照：特殊未知档位在 open 期标 unresolved 且不污染原型；已固化 roles 的派发零配置反查", async () => {
  for (const key of ["__proto__", "constructor", "prototype", "legacy"]) {
    const tiers = JSON.parse('{"' + key + '": {"polluted":true}}')
    const resolved = await resolveTiers({ configSnapshot: { ...BASE_CONFIG, tiers } })
    for (const tier of TIERS) assert.equal(resolved.tiers[tier].source, "unresolved")
    assert.match(resolved.warnings.join("\n"), /MAP_INVALID/)
    assert.ok(resolved.warnings.some((warning) => warning.includes(key)))
    const root = await makeProject()
    const call = autoCaller(root)
    await withEnvironment({ TW_DSH_CONFIG: JSON.stringify({ ...BASE_CONFIG, tiers }) }, async () => {
      const models = await call(["models"])
      assert.match(models.warnings.join("\n"), /MAP_INVALID/)
      // open 期解析失败仅返回准备回执；未解析时不签发不完整卡。
      const opened = await call(["open", "--name", "unknown-tier", "--objective", "o", "--entry", "code-review"])
      assert.equal(opened.status, "preparing")
      assert.deepEqual(opened.unresolved, ["owner", "challenger", "expert"])
      const plan = await call(["dispatch-plan", "--task", "unknown-tier", "--writable", "R.md:code-review", "--json"])
      assert.equal(plan.stop, "blocked", "未解析不签卡、不派发")
      assert.equal(plan.card.blockers[0].code, "ROLES_UNRESOLVED")
      // 派发前没有 roles 也没有确认 → 不会写 dispatched 事实
      const task = await loadTask(root, "unknown-tier", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
      assert.equal(task.journal.some((event) => event.type === "dispatched"), false)
    })
  }
  assert.equal(Object.hasOwn(Object.prototype, "polluted"), false)
})

test("调用快照：继承档位或 provider/model 不能通过完整性", () => {
  const inherited = validateTierSettings(Object.create(BASE_CONFIG.tiers))
  for (const tier of TIERS) assert.equal(inherited.tiers[tier].source, "unresolved")
  const invalid = validateTierSettings({ ...BASE_CONFIG.tiers, junior: Object.create(BASE_CONFIG.tiers.junior) })
  assert.equal(invalid.tiers.junior.source, "unresolved")
  assert.equal(invalid.tiers.senior.source, "dsh-plugin-config")
  assert.match(invalid.warnings.join("\n"), /provider 与 model 必须是非空字符串/)
})

test("调用快照：缺档与无效候选明确 unresolved，不猜测默认", async () => {
  const resolved = await resolveTiers({ configSnapshot: { ...BASE_CONFIG, tiers: {
    junior: BASE_CONFIG.tiers.junior,
    senior: [{ provider: "vendor-a", model: "model-a" }, { provider: "vendor-b", model: "model-b" }],
  } } })
  assert.equal(resolved.tiers.junior.model, "model-junior")
  assert.deepEqual(resolved.tiers.senior.pool.map((item) => item.model), ["model-a", "model-b"])
  assert.equal(resolved.tiers.expert.source, "unresolved")
  assert.match(resolved.warnings.join("\n"), /expert/)
  for (const candidate of [{ provider: "", model: "model" }, { provider: "vendor" }, { provider: "vendor", model: "model", extra: true }]) {
    const invalid = validateTierSettings({ ...BASE_CONFIG.tiers, junior: candidate })
    assert.equal(invalid.tiers.junior.source, "unresolved")
    assert.match(invalid.warnings.join("\n"), /provider 与 model 必须是非空字符串|未知字段/)
  }
})

test("调用快照：旧 settings 文件与显式旧参数均不读取，环境隔离后恢复", async () => {
  const home = path.join(tmpdir(), `tw-dsh-legacy-${process.pid}-${Date.now()}`)
  await mkdir(home, { recursive: true })
  const file = path.join(home, "settings.yaml")
  const old = "team-work-dsh:\n  tiers:\n    junior: { provider: legacy-vendor, model: legacy-model }\n"
  await writeFile(file, old)
  const initial = process.env.TW_DSH_CONFIG
  await withEnvironment({ DSH_SETTINGS: file, DSH_HOME: home, TW_DSH_CONFIG: undefined }, async () => {
    const resolved = await resolveTiers({ settingsFile: file })
    for (const tier of TIERS) assert.equal(resolved.tiers[tier].source, "unresolved")
    assert.match(resolved.warnings.join("\n"), /未提供 TW_DSH_CONFIG/)
  })
  await withEnvironment({ DSH_SETTINGS: file, DSH_HOME: home, TW_DSH_CONFIG: JSON.stringify({ ...BASE_CONFIG, profile: "snapshot-profile" }) }, async () => {
    const resolved = await resolveTiers({ settingsFile: file })
    assert.equal(resolved.tiers.junior.model, "model-junior")
    assert.equal(resolved.profile, "snapshot-profile")
    const root = await makeProject()
    const call = autoCaller(root)
    const models = await call(["models"])
    assert.equal(models.profile, "snapshot-profile")
    assert.equal(Object.hasOwn(models, "file"), false)
    await openTask(root, "snapshot-source")
    const plan = await call(["dispatch-plan", "--task", "snapshot-source", "--writable", "R.md:code-review", "--json"])
    assert.deepEqual(plan.modelSettings, { source: "dsh-plugin-config", entryId: "team-work-dsh", profile: "snapshot-profile" })
  })
  assert.equal(process.env.TW_DSH_CONFIG, initial)
  assert.equal(await readFile(file, "utf8"), old)
})

test("dispatch-plan：调用快照映射生效，遗留项目 dsh.json 被完全忽略", async () => {
  const root = await makeProject()
  const legacy = path.join(root, ".team-work", "platform", "dsh.json")
  await mkdir(path.dirname(legacy), { recursive: true })
  const legacyContent = JSON.stringify({ tiers: { junior: { provider: "legacy-vendor", model: "legacy-model" } } })
  await writeFile(legacy, legacyContent)
  const call = autoCaller(root)
  await openTask(root, "plan-t")

  const plan = await call(["dispatch-plan", "--task", "plan-t", "--writable", "R.md:code-review", "--json"])
  assert.equal(plan.ok, true)
  assert.equal(plan.stop, null)
  assert.equal(plan.waves.length, 1)
  const wave = plan.waves[0]
  assert.equal(wave.role, "owner")
  assert.equal(wave.modelRef.provider, "vendor-junior")
  assert.equal(wave.modelRef.modelName, "model-junior")
  assert.equal(wave.modelSource, "roles")
  assert.deepEqual(plan.modelSettings, { source: "dsh-plugin-config", entryId: "team-work-dsh", profile: "fixture-profile" })
  assert.equal(await readFile(legacy, "utf8"), legacyContent, "遗留文件未被读取后覆盖或改写")

  const task = await loadTask(root, "plan-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const dispatched = task.journal.filter((event) => event.type === "dispatched")
  assert.equal(dispatched.length, 1)
  assert.deepEqual(dispatched[0].detail.modelRef, wave.modelRef, "模型选择与 dispatch-plan 同一事实快照")
  assert.equal(dispatched[0].detail.modelSource, "roles")
  const again = await call(["dispatch-plan", "--task", "plan-t", "--writable", "R.md:code-review", "--json"])
  assert.equal(again.stop, "wait-inflight", "在途波次不重复派发")
})

test("派发人读卡：显示实际 entry/profile 来源", async () => {
  const root = await makeProject()
  await openTask(root, "source-card")
  const plan = await autoCaller(root)(["dispatch-plan", "--task", "source-card", "--writable", "R.md:code-review"])
  assert.match(plan.human.join("\n"), /team-work-dsh/)
  assert.match(plan.human.join("\n"), /fixture-profile/)
})

test("调用快照热变不再自动换模型：已有任务沿用 roles；tw roles --resolve 显式重解析后新波变化", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "hot-config")
  const first = await call(["dispatch-plan", "--task", "hot-config", "--writable", "R.md:code-review", "--json"])
  const oldRef = first.waves[0].modelRef
  const changed = { ...BASE_CONFIG, profile: "updated-profile", tiers: {
    junior: { provider: "updated-vendor", model: "updated-junior" },
    senior: { provider: "updated-vendor", model: "updated-senior", effort: "high" },
    expert: { provider: "updated-vendor", model: "updated-expert" },
  } }
  await withEnvironment({ TW_DSH_CONFIG: JSON.stringify(changed) }, async () => {
    const waiting = await call(["dispatch-plan", "--task", "hot-config", "--json"])
    assert.equal(waiting.stop, "wait-inflight")
    assert.deepEqual(waiting.inflight[0].modelRef, oldRef, "在途重建使用 journal 快照，不重解析配置")
    await writeFile(path.join(root, "R.md"), "报告")
    const delivered = await call(["deliver", "--task", "hot-config", "--key", first.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "完成报告", "--paths", "R.md"])
    assert.equal(delivered.accepted, true)
    // 配置热变不自动改任务 roles（§3.8）：tw roles 读取仍是 open 期固化的旧模型。
    const staleRoles = await call(["roles", "--task", "hot-config"])
    assert.equal(staleRoles.roles.challenger.modelName, "model-senior")
    assert.equal(staleRoles.effortState.challenger, "omitted")
    // 显式 tw roles --resolve 才更新基线（并重签确认卡，autoCaller 按用户确认继续）。
    const resolved = await call(["roles", "--task", "hot-config", "--resolve"])
    const role = resolved.facts.contract.roles.find((r) => r.role === "独立评审")
    assert.equal(role.model, "updated-vendor/updated-senior")
    assert.equal(role.effort, "高")
    assert.equal((await call(["roles", "--task", "hot-config"])).roles.challenger.effort, "high")
    const updated = await call(["dispatch-plan", "--task", "hot-config", "--json"])
    assert.equal(updated.waves[0].modelRef.modelName, "updated-senior")
    assert.equal(updated.waves[0].modelRef.effort, "high")
    assert.equal(updated.modelSettings.profile, "updated-profile", "只读快照来源展示反映当前 profile")
    const task = await loadTask(root, "hot-config", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
    const dispatched = task.journal.filter((event) => event.type === "dispatched")
    assert.deepEqual(dispatched[0].detail.modelRef, oldRef)
    assert.equal(dispatched[1].detail.modelRef.modelName, "updated-senior")
  })
})

test("旧 journal modelHint：读取时映射为 ModelRef，配置变化或快照缺失都不重选已记录的精确模型", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "legacy-hint")
  const first = await call(["dispatch-plan", "--task", "legacy-hint", "--writable", "R.md:code-review", "--json"])
  const journalFile = path.join(root, ".team-work/tasks/legacy-hint/journal.jsonl")
  const events = (await readFile(journalFile, "utf8")).trim().split("\n").map((line) => JSON.parse(line))
  const dispatched = events.find((event) => event.type === "dispatched").detail
  delete dispatched.modelRef
  delete dispatched.modelSource
  dispatched.modelHint = { provider: "recorded-vendor", model: "recorded-model", source: "global-settings", effort: "low", family: "recorded" }
  await writeFile(journalFile, events.map((event) => JSON.stringify(event)).join("\n") + "\n")
  const recordedRef = { provider: "recorded-vendor", modelName: "recorded-model", effort: "low", family: "recorded" }
  for (const input of [JSON.stringify(BASE_CONFIG), undefined]) {
    await withEnvironment({ TW_DSH_CONFIG: input }, async () => {
      const waiting = await call(["dispatch-plan", "--task", "legacy-hint", "--json"])
      assert.equal(waiting.stop, "wait-inflight")
      assert.equal(waiting.inflight[0].dispatchKey, first.waves[0].dispatchKey)
      assert.deepEqual(waiting.inflight[0].modelRef, recordedRef, "历史 modelHint 映射为 ModelRef，不重写历史行")
      assert.equal(waiting.inflight[0].modelSource, "legacy-journal")
    })
  }
})

test("平台无关操作：缺配置快照仍可开任务、查状态、交付和评审", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "deliver-without-config")
  const owner = await call(["dispatch-plan", "--task", "deliver-without-config", "--writable", "D.md:code-review", "--json"])
  await openTask(root, "review-without-config")
  const reviewOwner = await call(["dispatch-plan", "--task", "review-without-config", "--writable", "R.md:code-review", "--json"])
  await writeFile(path.join(root, "R.md"), "评审报告")
  await call(["deliver", "--task", "review-without-config", "--key", reviewOwner.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", "R.md"])
  const reviewer = await call(["dispatch-plan", "--task", "review-without-config", "--json"])
  await withEnvironment({ TW_DSH_CONFIG: undefined }, async () => {
    assert.equal((await call(["open", "--name", "plain-task", "--objective", "平台无关", "--entry", "code-review"])).ok, true)
    assert.equal((await call(["run", "--task", "plain-task"])).ok, true)
    assert.equal((await call(["gate", "--task", "plain-task"])).ok, true)
    await writeFile(path.join(root, "D.md"), "交付报告")
    assert.equal((await call(["deliver", "--task", "deliver-without-config", "--key", owner.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", "D.md"])).accepted, true)
    assert.equal((await call(["review", "--task", "review-without-config", "--key", reviewer.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "独立核验通过"])).accepted, true)
  })
})

test("派发波次固化精确 ModelRef 快照", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "run-hint-t")
  const plan = await call(["dispatch-plan", "--task", "run-hint-t", "--writable", "R.md:code-review", "--json"])
  assert.equal(plan.stop, null)
  const ref = plan.waves[0]?.modelRef
  assert.ok(ref?.provider && ref?.modelName, "派发波次带 modelRef（open 期固化的角色模型）")
  assert.equal(plan.waves[0].modelSource, "roles")
  assert.equal(Object.hasOwn(plan.waves[0], "modelHint"), false, "waves 不再导出 modelHint")
  const task = await loadTask(root, "run-hint-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const dispatched = task.journal.filter((e) => e.type === "dispatched")
  assert.equal(dispatched.length, 1)
  assert.deepEqual(dispatched[0].detail.modelRef, ref, "journal dispatched 事实与派发波次同一快照")
  assert.equal(dispatched[0].detail.modelSource, "roles")
})

test("open 期无调用快照模型配置 → 角色 unresolved；派发返回可恢复 ROLES_UNRESOLVED，不写 dispatched 事实", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await setConfig({ ...BASE_CONFIG, tiers: {} })
  try {
    const opened = await call(["open", "--name", "no-models", "--objective", "o", "--entry", "code-review"])
    assert.equal(opened.status, "preparing")
    assert.ok(opened.unresolved.length)
    const plan = await call(["dispatch-plan", "--task", "no-models", "--writable", "R.md:code-review", "--json"])
    assert.equal(plan.ok, true)
    assert.equal(plan.stop, "blocked", "模型未解析时不签不完整卡")
    assert.equal(plan.card.blockers[0].code, "ROLES_UNRESOLVED")
    // 模拟旧任务直接进入派发（无确认卡）：用 initTask 构造的角色缺失状态验证可恢复阻塞。
    const bare = await makeProject()
    const { initTask } = await import("../runtime-v3/store.mjs")
    await initTask({ semanticsVersion: null, intakeVersion: null, projectRoot: bare, name: "bare-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: ["code-review"] })
    const barePlan = await autoCaller(bare)(["dispatch-plan", "--task", "bare-t", "--writable", "R.md:code-review", "--json"])
    assert.equal(barePlan.stop, "blocked")
    assert.equal(barePlan.card.status, "blocked")
    assert.equal(barePlan.card.next, "configure-model")
    assert.equal(barePlan.card.blockers[0].code, "ROLES_UNRESOLVED")
    assert.match(barePlan.card.blockers[0].recovery, /tw roles --resolve|team-work-dsh\.tiers/)
    const task = await loadTask(bare, "bare-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
    assert.equal(task.journal.some((event) => event.type === "dispatched"), false)
  } finally {
    await setConfig(BASE_CONFIG)
  }
})

test("dispatch-plan：人工门 stop + 决定后推进到 completed", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "gate-t")
  const plan = await call(["dispatch-plan", "--task", "gate-t", "--json"])
  assert.equal(plan.stop, "awaiting-user")
  assert.ok(plan.card.decisionId)
  assert.equal((await call(["decide", "--task", "gate-t", "--choice", "1"])).ok, true)
  const done = await call(["dispatch-plan", "--task", "gate-t", "--json"])
  assert.equal(done.stop, "completed")
})

test("dispatch-plan：入口阶段过门且下一阶段范围获批后派发首波", async () => {
  const workflow = { terminalStages: ["code-review"], gates: [], stages: [
    { id: "research", label: "调研", outputs: [], teamScene: "research" },
    { id: "code-review", label: "审查", outputs: ["code-review"], teamScene: "code-review" },
  ], edges: [{ from: "research", to: "code-review", outcome: "pass" }] }
  const policy = { maxAutonomousRounds: 3, scenes: { research: { core: false }, "code-review": { core: false } } }
  const root = await makeProject({ workflow, policy })
  await openTask(root, "adv-t", { entry: null })

  // 调研无需制品，按入口阶段的空可写范围正常派发、交付和评审。
  const dispatch = ["dispatch-plan", "--task", "adv-t", "--json"]
  const entry = await autoCaller(root)([...dispatch, "--writable", "none"])
  assert.equal(entry.stage, "research", JSON.stringify(entry))
  assert.equal(entry.waves[0]?.role, "owner", JSON.stringify(entry))
  const call = caller(root)
  const delivery = await call(["deliver", "--task", "adv-t", "--key", entry.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "调研已完成。"])
  assert.equal(delivery.accepted, true, JSON.stringify(delivery))
  const review = await call(dispatch)
  assert.equal(review.waves[0]?.role, "challenger", JSON.stringify(review))
  const reviewed = await call(["review", "--task", "adv-t", "--key", review.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "调研通过评审。"])
  assert.equal(reviewed.accepted, true, JSON.stringify(reviewed))

  // 下一阶段不能继承入口阶段的可写授权，按实际签发的意图卡确认。
  const next = [...dispatch, "--writable", "R.md:code-review"]
  const pending = await call(next)
  assert.equal(pending.stage, "code-review", JSON.stringify(pending))
  assert.equal(pending.stop, "awaiting-user", JSON.stringify(pending))
  assert.deepEqual(pending.waves, [])
  const { facts } = pending.card
  assert.equal(facts.stage, "审查", "当前阶段与入口阶段分开")
  assert.deepEqual(facts.contract.scope, { entry: "调研", completion: "走完整研发流程", outputs: [], notes: [], stageOutputs: [{ stage: "调研", outputs: [] }, { stage: "审查", outputs: ["代码审查报告"] }] })
  assert.deepEqual(facts.contract.singleOwner, { writable: [{ path: null, output: "不授权写入" }], stageWritables: [{ stage: "审查", writable: [{ path: "R.md", output: "代码审查报告" }] }] })
  const { decisionId, choices } = pending.card
  const accept = choices.find((choice) => choice.grant === "accept-intake")
  assert.ok(decisionId && accept, "下一阶段应签发可确认的范围卡")
  const approved = await call(["decide", "--task", "adv-t", "--choice", String(accept.n), "--decision-id", decisionId])
  assert.equal(approved.ok, true, JSON.stringify(approved))

  const plan = await call(next)
  assert.equal(plan.stop, null, JSON.stringify(plan))
  assert.equal(plan.stage, "code-review")
  assert.equal(plan.waves[0].modelRef.modelName, "model-junior")
  assert.deepEqual(plan.waves[0].writable, [{ path: "R.md", artifactKind: "code-review" }])
})

test("models 只读调用快照来源；init 只安装 skill，不创建项目 dsh.json", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  const dshFile = path.join(root, ".team-work", "platform", "dsh.json")
  const models = await call(["models"])
  assert.equal(models.ok, true)
  assert.equal(models.source, "dsh-plugin-config")
  assert.equal(models.entryId, "team-work-dsh")
  assert.equal(models.profile, "fixture-profile")
  assert.equal(Object.hasOwn(models, "file"), false)
  assert.equal(models.tiers.find((tier) => tier.tier === "senior").model, "model-senior")
  assert.equal(await hasFile(dshFile), false, "models 不创建项目映射")

  const first = await tw(["init"], { projectRoot: root })
  assert.equal(first.ok, true)
  assert.equal(first.skill.action, "installed")
  assert.equal(Object.hasOwn(first, "mapping"), false)
  assert.equal(await hasFile(dshFile), false, "init 不创建项目映射")
  const skill = await readFile(path.join(root, ".dsh/skills/team-work-v3/SKILL.md"), "utf8")
  assert.match(skill, /team-work（v3）/)
  const second = await tw(["init"], { projectRoot: root })
  assert.equal(second.skill.action, "skipped")
  for (const key of ["writingSkill", "reviewSkill", "outputStandard"]) {
    assert.equal(first[key].action, "installed")
    assert.equal(second[key].action, "skipped")
  }
  assert.match(second.note, /版本混用待核/)
})

test("init 四目标：混合副本逐项保留，force 不触碰公共目录其他文件", async () => {
  const root = await makeProject()
  const base = path.join(root, ".dsh/skills")
  await mkdir(path.join(base, "team-work-v3"), { recursive: true })
  await writeFile(path.join(base, "team-work-v3/user-note.md"), "无入口也要保留")
  await mkdir(path.join(base, "clarity-guidance"), { recursive: true })
  await writeFile(path.join(base, "clarity-guidance/output-standard.md"), "已有自定义正文")
  await writeFile(path.join(base, "clarity-guidance/other.md"), "无关文件")
  const mixed = await tw(["init"], { projectRoot: root })
  assert.equal(mixed.skill.action, "skipped")
  assert.equal(mixed.outputStandard.action, "skipped")
  assert.equal(mixed.writingSkill.action, "installed")
  assert.equal(await readFile(path.join(base, "clarity-guidance/output-standard.md"), "utf8"), "已有自定义正文")
  const forced = await tw(["init", "--force"], { projectRoot: root })
  for (const key of ["skill", "writingSkill", "reviewSkill", "outputStandard"]) assert.equal(forced[key].action, "overwritten")
  assert.match(await readFile(path.join(base, "clarity-guidance/output-standard.md"), "utf8"), /clarity:required:begin/)
  assert.equal(await readFile(path.join(base, "clarity-guidance/other.md"), "utf8"), "无关文件")
  assert.equal((await readdir(base)).filter((name) => name.startsWith(".tw-init-")).length, 0)
})

test("init 符号链接逃逸：父路径和目标都逐项拒绝，外部内容保持", async () => {
  for (const parent of [true, false]) {
    const root = await makeProject()
    const outside = await mkdtemp(path.join(tmpdir(), "tw-init-outside-"))
    const original = path.join(outside, "SKILL.md")
    await writeFile(original, "外部原内容")
    const base = path.join(root, ".dsh/skills")
    if (parent) {
      await mkdir(path.join(root, ".dsh"))
      await symlink(outside, base)
    } else {
      await mkdir(base, { recursive: true })
      await symlink(outside, path.join(base, "team-work-v3"))
    }
    const result = await tw(["init", "--force"], { projectRoot: root })
    assert.equal(result.skill.action, "unavailable")
    assert.match(result.skill.note, /符号链接越出项目根/)
    assert.equal(await readFile(original, "utf8"), "外部原内容")
    if (parent) for (const key of ["writingSkill", "reviewSkill", "outputStandard"]) assert.equal(result[key].action, "unavailable")
  }
})

test("init 隔离坏源和暂存失败：不先删除已有目标，其他项独立完成", async () => {
  const packageRoot = await realpath(await mkdtemp(path.join(tmpdir(), "tw-init-source-")))
  for (const folder of ["runtime-v3", "policy"]) await cp(new URL("../" + folder, import.meta.url), path.join(packageRoot, folder), { recursive: true })
  for (const name of ["team-work-v3", "clarity-writing", "clarity-review"]) {
    await mkdir(path.join(packageRoot, "skills", name), { recursive: true })
    await writeFile(path.join(packageRoot, "skills", name, "SKILL.md"), "# 隔离技能")
  }
  await mkdir(path.join(packageRoot, "skills/clarity-guidance"))
  await writeFile(path.join(packageRoot, "skills/clarity-guidance/output-standard.md"), "坏标记")
  const { tw: isolatedTw } = await import(pathToFileURL(path.join(packageRoot, "runtime-v3/cli.mjs")))
  const root = await realpath(await makeProject())
  const publicTarget = path.join(root, ".dsh/skills/clarity-guidance/output-standard.md")
  await mkdir(path.dirname(publicTarget), { recursive: true })
  await writeFile(publicTarget, "最后有效内容")
  const result = await isolatedTw(["init", "--force"], { projectRoot: root })
  assert.equal(result.outputStandard.action, "unavailable")
  assert.match(result.outputStandard.note, /必读标记/)
  assert.equal(await readFile(publicTarget, "utf8"), "最后有效内容")
  assert.equal(result.writingSkill.action, "unavailable", "公共源不可用时先诊断，不安装缺依赖入口")
  assert.match(result.note, /部分失败/)
  const skillTarget = path.join(root, ".dsh/skills/team-work-v3")
  await writeFile(path.join(skillTarget, "SKILL.md"), "先前有效技能")
  for (const operation of ["cp", "rename"]) {
    const original = fsPromises[operation]
    const mocked = mock.method(fsPromises, operation, async (...args) => {
      const affected = operation === "cp" ? args[0] === path.join(packageRoot, "skills/team-work-v3") : args[1] === skillTarget && path.basename(args[0]) === "content"
      if (affected) { const error = new Error("隔离故障"); error.code = "EIO"; throw error }
      return original(...args)
    })
    try {
      const failed = await isolatedTw(["init", "--force"], { projectRoot: root })
      assert.equal(failed.skill.action, "unavailable", operation + " 失败应可见")
      assert.match(failed.skill.note, /EIO/)
      assert.equal(await readFile(path.join(skillTarget, "SKILL.md"), "utf8"), "先前有效技能", operation + " 失败保留最后有效内容")
    } finally { mocked.mock.restore() }
  }
  if (process.getuid?.() !== 0) {
    // 暂存目录创建被系统拒绝时，旧目录仍在原位置。
    const base = path.join(root, ".dsh/skills")
    await chmod(base, 0o555)
    try {
      const failed = await isolatedTw(["init", "--force"], { projectRoot: root })
      assert.equal(failed.skill.action, "unavailable")
      assert.match(await readFile(path.join(base, "team-work-v3/SKILL.md"), "utf8"), /先前有效技能/)
    } finally { await chmod(base, 0o755) }
  }
  // 发布与回滚都失败，即使目标被占位也不得把备份当垃圾删除。
  const rename = fsPromises.rename
  const fault = mock.method(fsPromises, "rename", async (from, to) => {
    if (to === skillTarget && path.basename(from) === "content") {
      await mkdir(to)
      await writeFile(path.join(to, "SKILL.md"), "故障占位，不是恢复的旧内容")
      const error = new Error("发布失败"); error.code = "EIO"; throw error
    }
    if (to === skillTarget && path.basename(from) === "previous") {
      const error = new Error("回滚失败"); error.code = "EIO"; throw error
    }
    return rename(from, to)
  })
  try {
    const failed = await isolatedTw(["init", "--force"], { projectRoot: root })
    assert.equal(failed.skill.action, "unavailable")
    const backup = failed.skill.note.match(/原内容备份保留在 (.+)$/)?.[1]
    assert.ok(backup, "回滚失败须给可恢复备份位置")
    assert.equal(await readFile(path.join(backup, "SKILL.md"), "utf8"), "先前有效技能")
    assert.match(await readFile(path.join(skillTarget, "SKILL.md"), "utf8"), /故障占位/)
  } finally { fault.mock.restore() }
})

test("init 新技能已知依赖：缺件、目录假冒与暂存丢失均保留旧有效入口", async () => {
  const packageRoot = await realpath(await mkdtemp(path.join(tmpdir(), "tw-init-dependencies-")))
  for (const folder of ["runtime-v3", "policy", "skills"]) await cp(new URL("../" + folder, import.meta.url), path.join(packageRoot, folder), { recursive: true })
  const { tw: isolatedTw } = await import(pathToFileURL(path.join(packageRoot, "runtime-v3/cli.mjs")))
  const root = await realpath(await makeProject())
  await isolatedTw(["init"], { projectRoot: root })
  const reviewTarget = path.join(root, ".dsh/skills/clarity-review")
  await writeFile(path.join(reviewTarget, "SKILL.md"), "旧有效审阅入口")
  for (const reference of ["review-rules", "standalone-records", "examples"]) {
    const source = path.join(packageRoot, "skills/clarity-review/references", reference + ".md")
    const body = await readFile(source, "utf8")
    await rm(source)
    const missing = await isolatedTw(["init", "--force"], { projectRoot: root })
    assert.equal(missing.reviewSkill.action, "unavailable")
    assert.ok(missing.reviewSkill.note.includes(source), "指出实际缺件")
    assert.equal(await readFile(path.join(reviewTarget, "SKILL.md"), "utf8"), "旧有效审阅入口")
    await mkdir(source)
    const directory = await isolatedTw(["init", "--force"], { projectRoot: root })
    assert.equal(directory.reviewSkill.action, "unavailable")
    assert.match(directory.reviewSkill.note, /普通文件/)
    await rm(source, { recursive: true })
    await writeFile(source, body)
  }
  const originalCopy = fsPromises.cp
  const fault = mock.method(fsPromises, "cp", async (from, to, options) => {
    await originalCopy(from, to, options)
    if (from === path.join(packageRoot, "skills/clarity-review")) await rm(path.join(to, "references/examples.md"))
  })
  try {
    const lost = await isolatedTw(["init", "--force"], { projectRoot: root })
    assert.equal(lost.reviewSkill.action, "unavailable")
    assert.match(lost.reviewSkill.note, /暂存资源.*examples\.md/)
    assert.equal(await readFile(path.join(reviewTarget, "SKILL.md"), "utf8"), "旧有效审阅入口")
  } finally { fault.mock.restore() }
  const writingTarget = path.join(root, ".dsh/skills/clarity-writing/SKILL.md")
  await writeFile(writingTarget, "旧有效写作入口")
  const publicSource = path.join(packageRoot, "skills/clarity-guidance/output-standard.md")
  await rm(publicSource)
  const noPublic = await isolatedTw(["init", "--force"], { projectRoot: root })
  assert.equal(noPublic.writingSkill.action, "unavailable")
  assert.equal(noPublic.reviewSkill.action, "unavailable")
  assert.ok(noPublic.writingSkill.note.includes(publicSource))
  assert.equal(await readFile(writingTarget, "utf8"), "旧有效写作入口")
  assert.equal(await readFile(path.join(reviewTarget, "SKILL.md"), "utf8"), "旧有效审阅入口")
  assert.match(noPublic.note, /部分失败/)
})

test("可选 effort：调用快照候选条目透传", async () => {
  await setConfig({ ...BASE_CONFIG, tiers: {
  "junior": {
    "provider": "vendor-junior",
    "model": "model-junior"
  },
  "senior": {
    "provider": "vendor-senior",
    "model": "model-senior",
    "effort": "high"
  },
  "expert": {
    "provider": "vendor-expert",
    "model": "model-expert"
  }
} })
  try {
    const resolved = await resolveTiers()
    assert.equal(resolved.tiers.senior.effort, "high")
  } finally {
    await setConfig(BASE_CONFIG)
  }
})

test("verdict 派单必须内嵌工具调用指令", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "vd-t")
  const first = await call(["dispatch-plan", "--task", "vd-t", "--writable", "R.md:code-review", "--json"])
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "vd-t", "--key", first.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  await call(["review", "--task", "vd-t", "--key", (await call(["dispatch-plan", "--task", "vd-t", "--json"])).waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const plan = await call(["dispatch-plan", "--task", "vd-t", "--json"])
  assert.equal(plan.waves[0].kind, "verdict")
  assert.match(plan.waves[0].prompt, /review --task vd-t --key /)
  assert.match(plan.waves[0].prompt, /--verdict/)
  assert.match(plan.waves[0].dispatchExample, /--verdict/)
})

test("dispatch-plan stop:blocked 的 blockers 保持对象数组", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "blk-t")
  const owner = await call(["dispatch-plan", "--task", "blk-t", "--writable", "R.md:code-review", "--json"])
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "blk-t", "--key", owner.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md", "--checks", '[{"name":"lint","result":"fail"}]'])
  const challenger = (await call(["dispatch-plan", "--task", "blk-t", "--json"])).waves[0]
  assert.equal((await call(["review", "--task", "blk-t", "--key", challenger.dispatchKey, "--recommendation", "accept", "--summary", "s"])).accepted, true)
  const expert = (await call(["dispatch-plan", "--task", "blk-t", "--json"])).waves[0]
  assert.equal((await call(["review", "--task", "blk-t", "--key", expert.dispatchKey, "--recommendation", "accept", "--summary", "s", "--verdict", JSON.stringify({ outcome: "accept", rationale: "r", confidence: "high", recommendedAction: "a" })])).accepted, true)
  await call(["route", "--task", "blk-t", "--route", "e2e", "--decision", "skip", "--basis", "测试"])
  const gate = await call(["dispatch-plan", "--task", "blk-t", "--json"])
  assert.equal(gate.stop, "awaiting-user")
  assert.ok(gate.card.decisionId, "人工门决定卡由 dispatch 通道首签")
  await call(["decide", "--task", "blk-t", "--choice", "1"])
  const plan = await call(["dispatch-plan", "--task", "blk-t", "--json"])
  assert.equal(plan.stop, "blocked")
  assert.ok(Array.isArray(plan.card.blockers) && plan.card.blockers.every((blocker) => typeof blocker === "object" && blocker.recovery))
})

test("agent-map 只登记续派映射：agents.json 收敛纯 mappings、拒绝 --model-hint", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "snapshot-t")
  const plan = await call(["dispatch-plan", "--task", "snapshot-t", "--writable", "R.md:code-review", "--json"])
  assert.ok(plan.waves[0].modelRef?.provider && plan.waves[0].modelRef?.modelName, "dispatch-plan 输出 modelRef（tw-dispatch 的创建来源，经 toHostTarget 映射）")
  const mapped = await call(["agent-map", "--task", "snapshot-t", "--key", plan.waves[0].dispatchKey, "--agent", "child-a"])
  assert.equal(mapped.ok, true)
  assert.equal(mapped.agent, "child-a")
  assert.equal(mapped.modelHint, undefined, "agent-map 不返回模型快照（模型在 roles/packages 固化，tw-dispatch 按 modelRef 创建）")
  const agents = JSON.parse(await readFile(path.join(root, ".team-work", "tasks", "snapshot-t", "agents.json"), "utf8"))
  assert.equal(agents.mappings[plan.waves[0].dispatchKey], "child-a")
  assert.equal(agents.modelHints, undefined, "agents.json 不再落盘 modelHints")
  assert.equal(agents.tagHints, undefined)
  assert.equal(agents.pendingTags, undefined)
  const manual = await call(["agent-map", "--task", "snapshot-t", "--key", plan.waves[0].dispatchKey, "--agent", "child-b", "--model-hint", '{"provider":"other","model":"other"}'])
  assert.equal(manual.ok, false)
  assert.match(manual.message, /不接受 --model-hint/)
})

test("TW_CMD 覆盖派单内的成员工具调用指令", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "cmd-t")
  const previous = process.env.TW_CMD
  process.env.TW_CMD = "twx"
  try {
    const card = await call(["dispatch-plan", "--task", "cmd-t", "--writable", "R.md:code-review", "--json"])
    assert.match(card.waves[0].prompt, /twx deliver --task cmd-t/)
  } finally {
    if (previous === undefined) delete process.env.TW_CMD
    else process.env.TW_CMD = previous
  }
})

test("幂等重交：同 key 同 payload 不追加第二条 report-accepted", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "idem-t")
  const plan = await call(["dispatch-plan", "--task", "idem-t", "--writable", "R.md:code-review", "--json"])
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "idem-t", "--key", plan.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const again = await call(["deliver", "--task", "idem-t", "--key", plan.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  assert.equal(again.idempotent, true)
  const task = await loadTask(root, "idem-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.journal.filter((event) => event.type === "report-committed").length, 1, "幂等重交不追加第二条提交事实")
})

test("总览只导航，参数与选模细节下沉到实际命令规格", async () => {
  const help = await tw(["help"], { userRulesRoot: null })
  assert.equal(Object.keys(help.commands).length, 21)
  assert.equal(help.leadGeneralRules, undefined)
  assert.match(help.notes.join(" "), /tw help lead/)
  for (const command of ["open", "intent"]) {
    const detail = await tw([command, "--help"])
    assert.deepEqual(detail.parameters.find((p) => p.flag === "--expert-review").enum, ["policy", "require", "skip"])
    assert.equal(detail.parameters.find((p) => p.flag === "--expert-stage").repeatable, true)
  }
  assert.equal((await tw(["models", "--help"])).parameters.length, 0)
})

test("policy.roles.expert 缺失 → expert unresolved（不再硬编码 expert 字面量），补配置后 tw roles --resolve 恢复", async () => {
  const policy = {
    maxAutonomousRounds: 3, costWeights: { junior: 1, senior: 10, expert: 50 },
    riskTiers: { critical: "expert", high: "senior" },
    roles: { owner: "junior", challenger: "senior" },
    scenes: { "code-review": { core: true } },
  }
  const root = await makeProject({ policy })
  const call = autoCaller(root)
  const opened = await call(["open", "--name", "no-expert", "--objective", "o", "--entry", "code-review"])
  assert.equal(opened.status, "preparing")
  assert.deepEqual(opened.unresolved, ["expert"], "roles.expert 缺失即 unresolved")
  const waiting = await call(["dispatch-plan", "--task", "no-expert", "--writable", "R.md:code-review"])
  assert.equal(waiting.stop, "blocked")
  assert.equal(waiting.card.blockers[0].code, "ROLES_UNRESOLVED")

  // 补齐 policy.roles.expert → --resolve 重建（autoCaller 按用户确认继续）
  const policyFile = path.join(root, "team-work/policies/default.json")
  const current = JSON.parse(await readFile(policyFile, "utf8"))
  current.roles.expert = "expert"
  await writeFile(policyFile, JSON.stringify(current))
  const resolved = await call(["roles", "--task", "no-expert", "--resolve"])
  assert.equal(resolved.roles.expert.modelName, "model-expert")
  const d = await call(["dispatch-plan", "--task", "no-expert", "--writable", "R.md:code-review", "--json"])
  assert.equal(d.stop, null)
  assert.equal(d.waves[0].modelRef.modelName, "model-junior")
})

test("前向可达裁决角色要求：仅回退边不阻断，未来可达 require 必须补模型", async (t) => {
  const workflow = { terminalStages: ["finish"], gates: [], stages: [
    { id: "research", label: "调研", outputs: [], teamScene: "research" },
    { id: "check", label: "核对", outputs: [], teamScene: "check" },
    { id: "finish", label: "收尾", outputs: [], teamScene: "finish" },
  ], edges: [
    { from: "research", to: "finish", outcome: "pass" },
    { from: "finish", to: "check", outcome: "return-design" },
    { from: "research", to: "check", outcome: "rework" },
    { from: "check", to: "finish", outcome: "pass" },
  ] }
  const policy = { ...FIX_POLICY, scenes: { research: { core: false }, check: { core: true }, finish: { core: false } } }
  const missingExpert = { ...BASE_CONFIG, tiers: { junior: BASE_CONFIG.tiers.junior, senior: BASE_CONFIG.tiers.senior } }
  const variants = [
    ["through-stage", true, true, [], false],
    ["return-only", false, false, [], false],
    ["forward-required", false, true, [], true],
    ["skip-forward", false, true, ["--expert-review", "skip"], false],
    ["future-policy", false, true, ["--expert-review", "skip", "--expert-stage", "check=policy"], true],
    ["future-require", false, false, ["--expert-stage", "finish=require"], true],
  ]
  await withEnvironment({ TW_DSH_CONFIG: JSON.stringify(missingExpert) }, async () => {
    for (const [name, scoped, forward, flags, required] of variants) await t.test(name, async (t) => {
      const wf = structuredClone(workflow)
      if (forward) wf.edges.push({ from: "research", to: "check", outcome: "use-spec" })
      const root = await makeProject({ workflow: wf, policy })
      t.after(() => rm(root, { recursive: true, force: true }))
      const call = caller(root)
      const opened = await call(["open", "--name", name, "--objective", "核对范围", "--raw-requirement", "用户方向", ...(scoped ? ["--entry", "research"] : []), ...flags])
      assert.equal(opened.ok, true)
      assert.deepEqual(opened.unresolved ?? [], required ? ["expert"] : [], "角色义务仅来自可达阶段")
      const roles = await call(["roles", "--task", name])
      assert.deepEqual(roles.unresolved, required ? ["expert"] : [])
      const first = await call(["dispatch-plan", "--task", name, "--writable", "none"])
      if (required) {
        assert.equal(first.stop, "blocked")
        assert.equal(first.card.blockers[0].code, "ROLES_UNRESOLVED")
        const state = await loadTask(root, name, { workflow: wf, policy })
        assert.equal(state.journal.some((e) => e.type === "dispatched"), false)
      } else {
        assert.equal(first.stop, "awaiting-user")
        const card = first.card
        assert.equal(card.factsVersion, 2)
        assert.deepEqual(card.facts.contract.roles.map(({ role }) => role), ["主责", "独立评审", "技术裁决"])
        assert.equal(card.facts.contract.roles[2].model, null)
        assert.equal(card.facts.contract.roles[2].state, "未启用")
        assert.equal((await call(["decide", "--task", name, "--decision-id", card.decisionId, "--choice", "1"])).ok, true)
        const plan = await call(["dispatch-plan", "--task", name])
        assert.equal(plan.waves[0].role, "owner")
      }
    })
  })
})

test("已跳过 Expert 的任务启用裁决并补缺模型：正常推进仅补 Expert，已固化角色与真实来源不变", async (t) => {
  const root = await makeProject()
  t.after(() => rm(root, { recursive: true, force: true }))
  const call = caller(root), name = "fill-expert-only"
  const missingExpert = { ...BASE_CONFIG, tiers: { junior: BASE_CONFIG.tiers.junior, senior: BASE_CONFIG.tiers.senior } }
  const repaired = { ...BASE_CONFIG, profile: "updated-profile", tiers: {
    junior: { provider: "updated-vendor", model: "updated-junior" },
    senior: { provider: "updated-vendor", model: "updated-senior" },
    expert: { provider: "updated-vendor", model: "updated-expert", effort: "max" },
  } }
  const choose = (card) => call(["decide", "--task", name, "--decision-id", card.decisionId, "--choice", "1"])
  await withEnvironment({ TW_DSH_CONFIG: JSON.stringify(missingExpert) }, async () => {
    const opened = await call(["open", "--name", name, "--entry", "code-review", "--objective", "核对报告", "--raw-requirement", "暂不执行技术裁决", "--expert-review", "skip"])
    assert.equal(opened.ok, true)
    assert.deepEqual(opened.unresolved ?? [], [], "跳过模式无需 Expert 模型")
    assert.equal((await call(["roles", "--task", name, "--set", "owner=示例/指定主责@high", "--user-direction", JSON.stringify({ quote: "主责使用指定模型", fields: { "roles.owner": "示例/指定主责@high" } })])).ok, true)
    assert.equal((await call(["roles", "--task", name, "--set", "challenger=示例/独立核对@low"])).ok, true)
    const first = (await call(["dispatch-plan", "--task", name, "--writable", "R.md:code-review", "--json"])).card
    const originalRows = first.facts.contract.roles.slice(0, 2)
    assert.deepEqual(originalRows, [
      { role: "主责", model: "示例/指定主责", effort: "高", source: "用户指定", state: "启用" },
      { role: "独立评审", model: "示例/独立核对", effort: "低", source: "单独指定，来源未核实", state: "启用" },
    ])
    assert.equal(first.facts.contract.roles[2].model, null)
    assert.equal(first.facts.contract.roles[2].state, "未启用")
    assert.equal((await choose(first)).ok, true)
    const originalRefs = (await call(["roles", "--task", name])).roles
    assert.equal(originalRefs.expert, undefined)
    const enabled = await call(["intent", "--task", name, "--expert-review", "require"])
    assert.equal(enabled.ok, true)
    const blocked = await call(["dispatch-plan", "--task", name, "--json"])
    assert.equal(blocked.stop, "blocked")
    assert.equal(blocked.card.blockers[0].code, "ROLES_UNRESOLVED")
    assert.deepEqual(blocked.waves, [])

    // 配置同时改变主责/评审候选池，但补缺是正常派发初始化，不是显式重选 roles --resolve。
    await withEnvironment({ TW_DSH_CONFIG: JSON.stringify(repaired) }, async () => {
      const pending = await call(["dispatch-plan", "--task", name, "--json"])
      assert.equal(pending.stop, "awaiting-user")
      assert.deepEqual(pending.waves, [])
      const card = pending.card
      assert.equal(card.factsVersion, 2)
      assert.notEqual(card.decisionId, first.decisionId)
      assert.equal(card.binding.baseDecisionId, first.decisionId)
      assert.deepEqual(card.facts.contract.roles.slice(0, 2), originalRows, "只补缺 Expert，不把已固化角色重写成策略默认来源")
      assert.deepEqual(card.facts.contract.expertReview, { default: "要求裁决", stages: [] })
      assert.equal(card.facts.contract.roles[2].model, "updated-vendor/updated-expert")
      assert.equal(card.facts.contract.roles[2].effort, "最高")
      assert.equal(card.facts.contract.roles[2].state, "启用")
      const refs = (await call(["roles", "--task", name])).roles
      assert.deepEqual(refs.owner, originalRefs.owner)
      assert.deepEqual(refs.challenger, originalRefs.challenger)
      assert.equal(refs.expert.modelName, "updated-expert")
      assert.equal((await call(["gate", "--task", name])).intake.confirmed, false)
      assert.equal((await choose(card)).ok, true)
      const dispatched = await call(["dispatch-plan", "--task", name, "--json"])
      assert.equal(dispatched.stop, null)
      assert.equal(dispatched.waves[0].role, "owner")
      assert.deepEqual(dispatched.waves[0].modelRef, originalRefs.owner, "实际派发也保持已固化模型")
    })
  })
})

test("派发零配置反查：open 后调用快照损坏/变化都不影响已固化 roles 的派发", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "zero-parse-t")
  await withEnvironment({ TW_DSH_CONFIG: "{invalid" }, async () => {
    const plan = await call(["dispatch-plan", "--task", "zero-parse-t", "--writable", "R.md:code-review", "--json"])
    assert.equal(plan.stop, null, "派发不依赖调用快照解析")
    assert.equal(plan.waves[0].modelRef.modelName, "model-junior", "直接用 open 期固化的 roles")
    assert.equal(plan.waves[0].modelSource, "roles")
    assert.ok(plan.warnings.some((warning) => /TW_DSH_CONFIG/.test(warning)), "只读快照仍报告解析警告，但不参与派发取值")
  })
})

test("旧任务 roles 迁移：owner 取历史实际派发模型（不随新配置换），无历史角色才按 policy 解析", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "migrate-roles")
  const first = await call(["dispatch-plan", "--task", "migrate-roles", "--writable", "R.md:code-review", "--json"])
  const oldOwner = first.waves[0].modelRef
  // 模拟旧任务：agents.json 只有 mappings（roles 字段缺失）
  const agentsFile = path.join(root, ".team-work/tasks/migrate-roles/agents.json")
  await writeFile(agentsFile, JSON.stringify({ mappings: {} }))
  await writeFile(path.join(root, "R.md"), "x")
  await call(["deliver", "--task", "migrate-roles", "--key", first.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const changed = { ...BASE_CONFIG, profile: "updated-profile", tiers: {
    junior: { provider: "new-vendor", model: "new-junior" },
    senior: { provider: "new-vendor", model: "new-senior" },
    expert: { provider: "new-vendor", model: "new-expert" },
  } }
  await withEnvironment({ TW_DSH_CONFIG: JSON.stringify(changed) }, async () => {
    // 迁移先于确认门：roles 已按历史/新配置重建，确认卡因 roles 变化重签。
    const gated = await caller(root)(["dispatch-plan", "--task", "migrate-roles", "--json"])
    assert.equal(gated.stop, "awaiting-user")
    const migrated = JSON.parse(await readFile(agentsFile, "utf8"))
    assert.equal(migrated.roles.owner.modelName, oldOwner.modelName, "owner 取历史实际派发模型，不随新配置换")
    assert.equal(migrated.roles.challenger.modelName, "new-senior", "无历史的 challenger 按当前快照解析")
    assert.equal(migrated.mappings.constructor, Object, "mappings 保留")
    const task = await loadTask(root, "migrate-roles", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
    const initialized = task.journal.filter((event) => event.type === "roles-initialized").at(-1)
    assert.equal(initialized.detail.source, "migrated")
    await call(["decide", "--task", "migrate-roles", "--choice", "1", "--decision-id", gated.card.decisionId])
    const next = await call(["dispatch-plan", "--task", "migrate-roles", "--json"])
    assert.equal(next.stop, null)
    assert.equal(next.waves[0].modelRef.modelName, "new-senior")
  })
})

test("E3：场景档与 policy.roles 默认档都缺失 → 三角色 unresolved，档位溯源不伪报来源", async () => {
  const policy = { maxAutonomousRounds: 3, roles: {}, scenes: { "code-review": { core: true } } }
  const root = await makeProject({ policy })
  const call = autoCaller(root)
  const opened = await call(["open", "--name", "no-tiers", "--objective", "o", "--entry", "code-review"])
  assert.equal(opened.status, "preparing")
  assert.deepEqual(opened.unresolved, ["owner", "challenger", "expert"], "缺角色默认档不再用 junior/senior/expert 字面量补齐")
  const roles = await call(["roles", "--task", "no-tiers"])
  assert.deepEqual(roles.unresolved, ["owner", "challenger", "expert"])
  for (const detail of roles.details) {
    assert.match(detail.tierProvenance ?? "", /^unresolved：/, "档位溯源必须如实标 unresolved：" + detail.role)
  }
  const plan = await call(["dispatch-plan", "--task", "no-tiers", "--writable", "R.md:code-review"])
  assert.equal(plan.stop, "blocked", "未解析角色不签发确认卡")
  assert.equal(plan.card.blockers[0].code, "ROLES_UNRESOLVED")

  // 旧任务（无 intake 卡）直接派发：缺角色档位返回可恢复 blocked，不猜默认模型。
  const bare = await makeProject({ policy })
  const { initTask } = await import("../runtime-v3/store.mjs")
  await initTask({ semanticsVersion: null, intakeVersion: null, projectRoot: bare, name: "bare-no-tiers", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: ["code-review"] })
  const blocked = await autoCaller(bare)(["dispatch-plan", "--task", "bare-no-tiers", "--writable", "R.md:code-review"])
  assert.equal(blocked.stop, "blocked", "缺角色档位时不派发")
  assert.equal(blocked.card.blockers[0].code, "ROLES_UNRESOLVED")
  assert.match(blocked.card.blockers[0].message, /roles/)
})


test("E4：stop 卡路径不读取配置快照；配置快照只在派发计划展示时按需读取", async () => {
  const root = await makeProject()
  const raw = caller(root)
  await raw(["open", "--name", "lazy-config-t", "--objective", "o", "--entry", "code-review", "--raw-requirement", "合成原文"])
  const before = await withEnvironment({ TW_DSH_CONFIG: "{invalid" }, async () => raw(["dispatch-plan", "--task", "lazy-config-t", "--writable", "R.md:code-review"]))
  assert.equal(before.stop, "awaiting-user", "未确认意图卡先静止")
  assert.equal(before.warnings, undefined, "stop 路径不依赖 resolveTiers（无配置警告）")
  const models = await withEnvironment({ TW_DSH_CONFIG: "{invalid" }, async () => raw(["models"]))
  assert.ok(models.warnings.some((warning) => /TW_DSH_CONFIG/.test(warning)), "tw models 仍显式报告快照问题")
})

test("细分帮助、主题帮助与安全边界：全部命令三入口、JSON 示例实际解析、选项位识别、歧义拒绝、字面值 --help 及零写保证", async (t) => {
  const realWorkflow = JSON.parse(await readFile(new URL("../workflow/definitions/engineering.json", import.meta.url), "utf8"))
  const realPolicy = JSON.parse(await readFile(new URL("../team-work/policies/default.json", import.meta.url), "utf8"))
  const root = await makeProject({ workflow: realWorkflow, policy: realPolicy })
  t.after(() => rm(root, { recursive: true, force: true }))
  const call = (argv, extra = {}) => tw(argv, { projectRoot: root, userRulesRoot: null, ...extra })

  // 波1不拥有静态内容文件。以固定组注入脱敏数据验证装配；规则正文仍从原选择器实际读取。
  const { COMMAND_SPECS, SHARED_KEYS, HELP_TOPICS, DISPATCH_TOPIC_KEYS, DECISION_TOPIC_KEYS, DISPATCH_NOTICE_KEYS } = await import("../runtime-v3/help/contract.mjs")
  const groups = Object.fromEntries(["lifecycle", "member-review", "recovery-ops"].map((group) => [group, { fixes: {}, commands: Object.fromEntries(Object.entries(COMMAND_SPECS).filter(([, spec]) => spec.group === group).map(([name]) => [name, { summary: "测试说明 " + name, parameterNotes: {}, branchNotes: [], notes: [], seeAlso: [], examples: [{ id: "fixture-" + name, args: [name, "--help"], preconditions: [] }] }])) }]))
  groups["member-review"].dispatchNotices = Object.fromEntries(DISPATCH_NOTICE_KEYS.map((key) => [key, "测试提示 " + key]))
  const topics = { fixes: {}, shared: Object.fromEntries(SHARED_KEYS.map((key) => [key, "测试共享 " + key])), overview: Object.fromEntries([1,2,3,4,5].map((n) => ["H1-" + n, n === 4 ? "开工查 tw help lead" : "测试导航 " + n])), topics: Object.fromEntries(Object.keys(HELP_TOPICS).map((key) => [key, { notes: [], seeAlso: [] }])) }
  for (const [topicId, topic] of Object.entries(topics.topics)) {
    topic.examples = [{ id: "fixture-topic-" + topicId.replaceAll(" ", "-"), args: ["help", ...topicId.split(" ")], preconditions: ["只读帮助"] }]
  }
  topics.topics["tw-dispatch"].sections = Object.fromEntries(DISPATCH_TOPIC_KEYS.map((key) => [key, "测试派发导航 " + key]))
  topics.topics["lead decision"].sections = Object.fromEntries(DECISION_TOPIC_KEYS.map((key) => [key, "测试确认导航 " + key]))
  const native = { fixes: {}, system: { description: "测试系统" }, tw: { description: "测试 tw", parameterDescriptions: {}, outputDescriptions: {} }, "tw-dispatch": { description: "测试派发", parameterDescriptions: { task: "任务", note: "简述", writables: "数组或 none", userDirection: "实际授权" }, outputDescriptions: {} } }
  const helpData = { ...groups, topics, native }
  const staticOptions = { readStaticFn: (file) => JSON.stringify(helpData[path.basename(file, ".json")]), readFileFn: async (file, enc) => { assert.doesNotMatch(file, /dsh-orchestration\.md$/); return readFile(file, enc) } }
  const help = (argv) => call(argv, staticOptions)
  const expectedCommands = Object.keys(COMMAND_SPECS).sort()
  const rootH = await help(["help"])
  assert.deepEqual(Object.keys(rootH.commands).sort(), expectedCommands)
  assert.deepEqual(await help(["-h"]), rootH)
  assert.deepEqual(await help(["--help"]), rootH)
  assert.equal(rootH.complete, true)
  assert.deepEqual(rootH.diagnostics, [])
  assert.equal(rootH.leadGeneralRules, undefined, "总览不再读规则正文")
  for (const cmd of expectedCommands) {
    const bySub = await help(["help", cmd])
    assert.equal(bySub.ok, true, cmd)
    assert.equal(bySub.command, cmd)
    assert.equal(bySub.summary, rootH.commands[cmd])
    assert.equal(bySub.complete, true, cmd)
    assert.ok(bySub.usage.includes(cmd))
    assert.ok(Array.isArray(bySub.parameters))
    assert.deepEqual(bySub.examples[0].args, [cmd, "--help"])
    assert.deepEqual(await help([cmd, "-h"]), bySub)
    assert.deepEqual(await help([cmd, "--help"]), bySub)
  }
  const dshTopic = await help(["help", "tw-dispatch"])
  assert.equal(dshTopic.complete, true)
  assert.equal(dshTopic.packageReference, undefined)
  assert.deepEqual(dshTopic.examples, topics.topics["tw-dispatch"].examples)
  assert.deepEqual(Object.keys(dshTopic.sections), DISPATCH_TOPIC_KEYS)
  const absent = await call(["help", "tw-dispatch"], { readStaticFn: () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }) }, readFileFn: () => { assert.fail("静态主题不读旧参考") } })
  assert.equal(absent.ok, true)
  assert.equal(absent.complete, false)
  assert.ok(absent.diagnostics.length)
  const leadGen = await help(["help", "lead"])
  assert.ok(leadGen.leadGeneralRules)
  assert.deepEqual(leadGen.leadGeneralRulesSources, ["package"])
  for (const pt of ["decision", "dispatch", "progress"]) {
    const ptHelp = await help(["help", "lead", pt])
    assert.equal(ptHelp.complete, true, pt)
    assert.equal(ptHelp.rules, undefined)
    if (pt === "decision") {
      assert.equal(ptHelp.text, undefined)
      assert.ok(ptHelp.sections.review.length)
      assert.ok(ptHelp.sections.confirmation.length)
      assert.ok(ptHelp.confirmationFactsHint.length)
    } else assert.ok(ptHelp.text.length)
  }
  for (const sub of ["public", "review"]) {
    const cl = await help(["help", "clarity", sub])
    assert.equal(cl.ok, true)
    assert.equal(cl.complete, true)
    assert.equal(cl.text, undefined)
    assert.equal(cl.sections.length, sub === "review" ? 2 : 1)
    assert.ok(cl.sections.every((item) => item.text.length > 0))
  }

  // 六个真实规则专题都要合并静态完整性、保留原正文/来源，并实际装配例库。
  for (const topicId of Object.keys(topics.topics).filter((id) => id !== "tw-dispatch")) {
    const argv = ["help", ...topicId.split(" ")]
    const full = await help(argv)
    assert.equal(full.complete, true, topicId)
    assert.deepEqual(full.examples, topics.topics[topicId].examples, topicId)
    for (const [code, readStaticFn] of [
      ["ENOENT", () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }) }],
      ["HELP_RESOURCE_INVALID", () => JSON.stringify({ fixes: {} })],
    ]) {
      const partial = await call(argv, { ...staticOptions, readStaticFn })
      assert.equal(partial.ok, full.ok, topicId + " 规则可读性不受文案缺失影响")
      assert.equal(partial.complete, false, topicId + " 静态资源不完整")
      assert.ok(partial.diagnostics.some((d) => d.code === code && d.path.endsWith("topics.json")))
      assert.deepEqual(partial.examples, [])
      for (const key of ["leadGeneralRules", "leadGeneralRulesSources", "text", "sections", "sourceFiles", "sources", "confirmationFactsHint"]) {
        assert.deepEqual(partial[key], full[key], topicId + " 保留真实 " + key)
      }
      if (topicId === "lead decision") assert.equal(partial.navigation, undefined, "缺文案不冒充 K 导航")
    }
  }

  for (const bad of [
    ["help", "unknown-topic"],
    ["help", "lead", "unknown"],
    ["help", "clarity"],
    ["help", "clarity", "unknown"],
    ["help", "open", "extra"],
    ["-h", "open"],
    ["--help", "--task", "x"],
    ["unknown-cmd", "--help"],
  ]) {
    const res = await call(bad)
    assert.equal(res.ok, false, JSON.stringify(bad))
    assert.equal(res.code, "USAGE", JSON.stringify(bad))
    assert.match(res.message + " " + res.fix, /tw help/, JSON.stringify(bad))
  }

  // 4) 零写保证、附带业务参数的选项位帮助、歧义形状拒绝与字面值 --help 正常业务执行
  await withEnvironment({ TW_DSH_CONFIG: JSON.stringify(BASE_CONFIG) }, async () => {
    // 4a) 正向执行 open/intent/roles/restore 帮助中的示例与参数契约（Finding 1 & 3）
    const openArgs = ["open", "--name", "sample-task", "--objective", "示例实施", "--entry", "implementation", "--raw-requirement", "需完成修正；不要求报告；禁止改历史", "--replace", JSON.stringify({ acceptance: ["完成修正"], waivers: ["不要求报告"], exclusions: ["禁止改历史"], constraints: ["拟议约束"] }), "--user-direction", JSON.stringify({ quote: "需完成修正；不要求报告；禁止改历史", fields: { "intent.acceptance": ["完成修正"], "intent.waivers": ["不要求报告"], "intent.exclusions": ["禁止改历史"] } }), "--gap", JSON.stringify({ question: "重试次数？", whyItMatters: "影响异常恢复等待时长", proposedDefault: "保持默认 3 次" })]
    groups.lifecycle.commands.open.examples[0].args = openArgs
    const openHelpCard = await help(["help", "open"])
    const openExRes = await call(openHelpCard.examples[0].args)
    assert.equal(openExRes.ok, true, "open 帮助示例可直接执行：" + JSON.stringify(openExRes))
    const sampleIntent1 = JSON.parse(await readFile(path.join(root, ".team-work/tasks/sample-task/intent.json"), "utf8"))
    assert.equal(sampleIntent1.gaps[0].whyItMatters, "影响异常恢复等待时长", "gap 真实保留 whyItMatters")
    assert.equal(sampleIntent1.gaps[0].proposedDefault, "保持默认 3 次", "gap 真实保留 proposedDefault")
    const sampleFirstCard = (await call(["dispatch-plan", "--task", "sample-task", "--writable", "src/index.mjs:source", "--json"])).card
    assert.equal(sampleFirstCard.kind, "intent")
    assert.equal(sampleFirstCard.facts.gaps[0].whyItMatters, "影响异常恢复等待时长")
    assert.equal(sampleFirstCard.facts.gaps[0].proposedDefault, "保持默认 3 次")
    // 原话已认领的 acceptance/waivers/exclusions 不在 missing，未在原话认领的拟议 constraints 与首派 writable 进入 missing
    const missingLabels = sampleFirstCard.facts.missing.map((m) => m.label)
    assert.ok(missingLabels.some((l) => l.startsWith("约束")), "未在原话认领的拟议约束进入 missing：" + JSON.stringify(missingLabels))
    assert.equal(missingLabels.some((l) => l.startsWith("验收") || l.startsWith("豁免") || l.startsWith("排除")), false, "原话已认领条目不重复进入 missing")

    groups.lifecycle.commands.intent.examples[0].args = ["intent", "--task", "sample-task", "--add-gap", JSON.stringify({ question: "诊断比例？", whyItMatters: "决定默认诊断开销", proposedDefault: "固定为 10%" }), "--expert-stage", "implementation=require"]
    const intentHelpCard = await help(["help", "intent"])
    const intentExRes = await call(intentHelpCard.examples[0].args)
    assert.equal(intentExRes.ok, true, "intent 帮助示例可直接执行：" + JSON.stringify(intentExRes))
    const sampleIntent2 = JSON.parse(await readFile(path.join(root, ".team-work/tasks/sample-task/intent.json"), "utf8"))
    const gap2 = sampleIntent2.gaps.find((g) => g.id === "g2")
    assert.equal(gap2.whyItMatters, "决定默认诊断开销")
    assert.equal(gap2.proposedDefault, "固定为 10%")
    assert.equal(sampleIntent2.expertReview.stages.implementation, "require")

    // roles --clear 仅删除固化角色使其变为 unresolved，--resolve 才按当前快照重解析（Finding 3）
    const clearedRole = await call(["roles", "--task", "sample-task", "--clear", "expert"])
    assert.equal(clearedRole.ok, true)
    assert.equal(clearedRole.roles.expert, undefined)
    assert.deepEqual(clearedRole.unresolved, ["expert"], "--clear 删除后需裁决任务的 expert 进入 unresolved，不自动回退重解析")
    const reResolvedRole = await call(["roles", "--task", "sample-task", "--resolve"])
    assert.equal(reResolvedRole.ok, true)
    assert.deepEqual(reResolvedRole.unresolved, [])
    assert.equal(reResolvedRole.roles.expert.modelName, "model-expert")

    // 4b) 准备一个合成任务，验证 --raw-requirement / --answer-gap / --answer / --path / --paths 字面值恰为 --help 或 -h 的合法业务执行
    const opened = await call([
      "open", "--name", "lit-help-t", "--objective", "验证字面值 --help",
      "--entry", "code-review", "--raw-requirement", "--help",
      "--gap", JSON.stringify({ id: "--help", question: "ID 为 --help 的问题？", whyItMatters: "影响范围", proposedDefault: "默认 A" }),
      "--gap", JSON.stringify({ id: "-h", question: "ID 为 -h 的问题？", whyItMatters: "影响边界", proposedDefault: "默认 B" }),
    ])
    assert.equal(opened.ok, true, "raw-requirement 值恰为 --help 正常执行 open")
    const intentFile = path.join(root, ".team-work/tasks/lit-help-t/intent.json")
    const journalFile = path.join(root, ".team-work/tasks/lit-help-t/journal.jsonl")
    const agentsFile = path.join(root, ".team-work/tasks/lit-help-t/agents.json")
    const intentData1 = JSON.parse(await readFile(intentFile, "utf8"))
    assert.equal(intentData1.rawRequirement, "--help", "rawRequirement 原样保留 --help")

    const answered1 = await call(["intent", "--task", "lit-help-t", "--answer-gap", "--help", "--answer", "--help"])
    assert.equal(answered1.ok, true, "answer-gap 与 answer 值均恰为 --help 正常执行 intent：" + JSON.stringify(answered1))
    const answered2 = await call(["intent", "--task", "lit-help-t", "--answer-gap", "-h", "--answer", "用户对 -h 的实际答复"])
    assert.equal(answered2.ok, true, "answer-gap 值恰为 -h 正常执行 intent：" + JSON.stringify(answered2))
    const intentData2 = JSON.parse(await readFile(intentFile, "utf8"))
    assert.equal(intentData2.gaps.find((g) => g.id === "--help").answer, "--help", "gap(--help) answer 原样保留 --help")
    assert.equal(intentData2.gaps.find((g) => g.id === "-h").answer, "用户对 -h 的实际答复", "gap(-h) answer 原样保留")

    // 确认首卡并核对 answeredGaps 投影与 gaps 清空，再以文件名为 "--help" 与 "-h" 的合法项目相对路径执行 deliver 与 restore --list / --source
    const litFirst = await call(["dispatch-plan", "--task", "lit-help-t", "--writable", "--help:code-review", "--writable", "-h:code-review", "--json"])
    assert.equal(litFirst.stop, "awaiting-user")
    assert.deepEqual(litFirst.card.facts.gaps, [], "两个字面值 ID 的 gap 答复后未答列表为空")
    assert.equal(litFirst.card.facts.answeredGaps.length, 2, "两个已答 gap 完整投影到 answeredGaps")
    assert.equal(litFirst.card.facts.answeredGaps[0].answer, "--help")
    assert.equal(litFirst.card.facts.answeredGaps[1].answer, "用户对 -h 的实际答复")
    assert.equal((await call(["decide", "--task", "lit-help-t", "--choice", "1", "--decision-id", litFirst.card.decisionId])).ok, true)
    const litDisp = await call(["dispatch-plan", "--task", "lit-help-t", "--json"])
    assert.equal(litDisp.stop, null)
    const litKey = litDisp.waves[0].dispatchKey
    await writeFile(path.join(root, "--help"), "content-v1-help\n", "utf8")
    await writeFile(path.join(root, "-h"), "content-v1-h\n", "utf8")
    // 验证 agent-map 的 --agent 值恰为 -h 或 --help 时正常登记并支持同 key 同 ID 幂等核对（Expert Finding 1）
    const mapDashH1 = await call(["agent-map", "--task", "lit-help-t", "--key", litKey, "--agent", "-h"])
    assert.equal(mapDashH1.ok, true, "agent-map --agent -h 首次登记成功：" + JSON.stringify(mapDashH1))
    assert.equal(mapDashH1.agentId, "-h")
    assert.equal(mapDashH1.idempotent, false)
    const mapDashH2 = await call(["agent-map", "--task", "lit-help-t", "--key", litKey, "--agent", "-h"])
    assert.equal(mapDashH2.ok, true, "agent-map --agent -h 同 key 同 ID 幂等核对成功")
    assert.equal(mapDashH2.idempotent, true)

    const litDeliv = await call(["deliver", "--task", "lit-help-t", "--key", litKey, "--outcome", "delivered", "--summary", "交付 --help 与 -h 文件", "--paths", "--help", "--paths", "-h"])
    assert.equal(litDeliv.accepted, true, "deliver --paths --help --paths -h 正常登记")
    const litChal = await call(["dispatch-plan", "--task", "lit-help-t", "--json"])
    assert.equal(litChal.stop, null)
    const chalKey = litChal.waves[0].dispatchKey
    const mapHelp1 = await call(["agent-map", "--task", "lit-help-t", "--key", chalKey, "--agent", "--help"])
    assert.equal(mapHelp1.ok, true, "agent-map --agent --help 首次登记成功：" + JSON.stringify(mapHelp1))
    assert.equal(mapHelp1.agentId, "--help")
    assert.equal(mapHelp1.idempotent, false)
    const mapHelp2 = await call(["agent-map", "--task", "lit-help-t", "--key", chalKey, "--agent", "--help"])
    assert.equal(mapHelp2.ok, true, "agent-map --agent --help 同 key 同 ID 幂等核对成功")
    assert.equal(mapHelp2.idempotent, true)

    await writeFile(path.join(root, "--help"), "modified\n", "utf8")
    const litList = await call(["restore", "--task", "lit-help-t", "--path", "--help", "--list"])
    assert.equal(litList.ok, true, "restore --path --help --list 正常列出版本")
    assert.equal(litList.versions[0].source, "deliver-" + litKey + "@1", "version source 格式为 deliver-<key>@1")
    const litRestored = await call(["restore", "--task", "lit-help-t", "--path", "--help"])
    assert.equal(litRestored.ok, true, "restore --path --help 正常恢复当前有效清单字节")
    assert.equal(await readFile(path.join(root, "--help"), "utf8"), "content-v1-help\n")
    await writeFile(path.join(root, "-h"), "modified-h\n", "utf8")
    const litRestoredBySource = await call(["restore", "--task", "lit-help-t", "--path", "-h", "--source", litList.versions[0].source])
    assert.equal(litRestoredBySource.ok, true, "restore --path -h --source deliver-<key>@1 正常恢复")
    assert.equal(await readFile(path.join(root, "-h"), "utf8"), "content-v1-h\n")

    // 4c) 核验 dispatch-plan / tw-dispatch / agent-map / route / archive 细分帮助与真实行为一致（Expert Finding 2 & 3）
    const amHelp = await call(["agent-map", "--help"])
    assert.equal(amHelp.parameters.some((p) => p.flag === "--model-hint"), false, "agent-map 帮助不把已废弃的 --model-hint 列为可选参数")
    assert.doesNotMatch(amHelp.usage, /--model-hint/)
    const amReject = await call(["agent-map", "--task", "lit-help-t", "--key", chalKey, "--agent", "--help", "--model-hint", "x"])
    assert.equal(amReject.ok, false)
    assert.equal(amReject.code, "USAGE")

    const rtHelp = await call(["route", "--help"])
    assert.equal(rtHelp.parameters.find((p) => p.flag === "--basis").requiredWhen, "--decision skip")
    for (const rKind of ["spec", "e2e"]) {
      const noBasis = await call(["route", "--task", "lit-help-t", "--route", rKind, "--decision", "skip"])
      assert.equal(noBasis.ok, false, rKind + " skip 缺 basis 拒绝")
      assert.equal(noBasis.code, "USAGE")
      const withBasis = await call(["route", "--task", "lit-help-t", "--route", rKind, "--decision", "skip", "--basis", "测试跳过依据"])
      assert.equal(withBasis.ok, true, rKind + " skip 带 basis 成功")
    }

    const arHelp = await call(["archive", "--help"])
    assert.equal(arHelp.parameters.find((p) => p.flag === "--confirm").arity, 0)
    // 未完成任务 sample-task 尚无损坏产物，用户明确要求不再继续时可 partial 归档并幂等重放
    const disclosure = await call(["archive", "--task", "sample-task"])
    assert.equal(disclosure.code, "ARCHIVE_CONFIRM_REQUIRED")
    assert.equal(disclosure.form, "partial")
    const partialArch = await call(["archive", "--task", "sample-task", "--confirm"])
    assert.equal(partialArch.ok, true)
    assert.equal(partialArch.form, "partial")
    const partialArchAgain = await call(["archive", "--task", "sample-task"])
    assert.equal(partialArchAgain.ok, true)
    assert.equal(partialArchAgain.form, "partial")
    const { chmod } = await import("node:fs/promises")
    const archDir = path.join(root, ".team-work/archive/sample-task")
    await chmod(path.join(archDir, "artifacts"), 0o755)
    await chmod(archDir, 0o755)

    const snapshotFiles = async () => ({
      intent: await readFile(intentFile, "utf8"),
      journal: await readFile(journalFile, "utf8"),
      agents: await readFile(agentsFile, "utf8"),
    })
    const before = await snapshotFiles()

    // 附带合法业务参数且帮助位无歧义识别 → 仅查帮助、不执行业务
    for (const args of [
      ["open", "--name", "never-created", "--objective", "不应创建", "--help"],
      ["intent", "--task", "lit-help-t", "--objective", "不应修改", "-h"],
      ["restore", "--task", "lit-help-t", "--path", "R.md", "--list", "--help"],
      ["release-writer", "--task", "lit-help-t", "--key", "d1-x", "--revoke", "--reason", "r", "-h"],
    ]) {
      const h = await call(args)
      assert.equal(h.ok, true, JSON.stringify(args))
      assert.equal(h.command, args[0], JSON.stringify(args))
    }

    // 歧义形状 → 返回 USAGE 错误，不执行业务
    for (const args of [
      ["run", "--task", "--help"],
      ["open", "--name", "--help", "--objective", "x"],
      ["open", "--name", "never-created", "--unknown-flag", "v", "--help"],
      ["open", "--name", "never-created", "--raw-requirement", "--help", "--help"],
      ["decide", "--task", "lit-help-t", "--choice", "-h"],
      ["init", "--force", "yes", "--help"],
    ]) {
      const bad = await call(args)
      assert.equal(bad.ok, false, JSON.stringify(args))
      assert.equal(bad.code, "USAGE", JSON.stringify(args))
    }

    const after = await snapshotFiles()
    assert.deepEqual(after, before, "帮助查询与歧义拒绝均保持任务/日志/映射零写入")
    await assert.rejects(readFile(path.join(root, ".team-work/tasks/never-created/intent.json"), "utf8"), { code: "ENOENT" })
  })
})

test("原生 tw 配置快照抛错时：仅严格只读帮助白名单降级执行并从子进程环境剔除 TW_DSH_CONFIG", async (t) => {
  const { twToolDefinition, runTw } = await import("../dsh/tw-tool.js")
  const root = await makeProject()
  t.after(() => rm(root, { recursive: true, force: true }))
  const exec = { agent: { id: "lead", session: { header: { cwd: root } } } }
  const throwingConfig = () => { throw new Error("模拟配置服务故障") }

  // 0) 真实子进程探针直接观测 process.env.TW_DSH_CONFIG：证明快照抛错降级时子进程环境键实际不存在，正常快照时精确透传（Finding 6）
  const probeScript = path.join(root, "env-probe.mjs")
  await writeFile(probeScript, 'process.stdout.write(JSON.stringify({ ok: true, hasTwDshConfig: Object.hasOwn(process.env, "TW_DSH_CONFIG"), value: process.env.TW_DSH_CONFIG ?? null }))\n', "utf8")
  await withEnvironment({ TW_DSH_CONFIG: '{"tiers":"polluted-parent-env"}' }, async () => {
    const fallbackTool = twToolDefinition({
      configSnapshot: throwingConfig,
      runTw: (_execPath, args, cwd, snapshot) => runTw(probeScript, args, cwd, snapshot),
    })
    const probeFallback = await fallbackTool.execute({ args: ["help"] }, exec)
    assert.equal(probeFallback.ok, true)
    assert.equal(probeFallback.hasTwDshConfig, false, "快照抛错降级时真实子进程环境中 TW_DSH_CONFIG 已被删除")
    assert.equal(probeFallback.value, null)

    const validSnap = { tiers: { junior: { provider: "p", model: "m" } }, entryId: "team-work-dsh", profile: "demo" }
    const normalTool = twToolDefinition({
      configSnapshot: () => validSnap,
      runTw: (_execPath, args, cwd, snapshot) => runTw(probeScript, args, cwd, snapshot),
    })
    const probeNormal = await normalTool.execute({ args: ["help"] }, exec)
    assert.equal(probeNormal.ok, true)
    assert.equal(probeNormal.hasTwDshConfig, true, "正常快照时真实子进程收到 TW_DSH_CONFIG")
    assert.deepEqual(JSON.parse(probeNormal.value), validSnap)
  })

  // 1) 真实 runTw 子进程：父进程环境预设污染的 TW_DSH_CONFIG，验证快照抛错降级时子进程已删除 TW_DSH_CONFIG 且不触发 memberGuard
  let noted = 0
  const tool = twToolDefinition({
    configSnapshot: throwingConfig,
    memberGuard: { noteReport: () => { noted += 1 } },
  })
  await withEnvironment({ TW_DSH_CONFIG: '{"tiers":"polluted-parent-env"}' }, async () => {
    for (const validHelpArgs of [
      ["help"],
      ["-h"],
      ["--help"],
      ["open", "--help"],
      ["review", "-h"],
      ["dispatch-abort", "--help"],
      ["release-writer", "-h"],
      ["help", "plan"],
      ["help", "tw-dispatch"],
      ["help", "lead"],
      ["help", "lead", "decision"],
      ["help", "clarity", "public"],
    ]) {
      const res = await tool.execute({ args: validHelpArgs }, exec)
      assert.equal(res.ok, true, JSON.stringify(validHelpArgs))
    }
    assert.equal(noted, 0, "帮助调用不触发报告回执记账")

    // 无 cwd 时仍按原不可确定指引返回 TW_CWD_UNRESOLVED，不猜项目
    const noCwdRes = await tool.execute({ args: ["help"] }, {})
    assert.equal(noCwdRes.ok, false)
    assert.equal(noCwdRes.code, "TW_CWD_UNRESOLVED")

    // 非白名单调用（含 models、夹带业务参数的 --help、未知主题）在快照抛错时直接返回 TW_DSH_CONFIG_UNRESOLVED，零子进程调用
    let childCalls = 0
    const spyTool = twToolDefinition({
      configSnapshot: throwingConfig,
      runTw: async () => { childCalls += 1; return { ok: true } },
    })
    for (const blockedArgs of [
      ["models"],
      ["run", "--task", "t"],
      ["open", "--name", "t", "--objective", "o", "--help"],
      ["agent-map", "--task", "t", "--key", "d1-x", "--agent", "-h"],
      ["agent-map", "--task", "t", "--help"],
      ["help", "unknown"],
      ["help", "clarity"],
      ["-h", "open"],
    ]) {
      const res = await spyTool.execute({ args: blockedArgs }, exec)
      assert.equal(res.ok, false, JSON.stringify(blockedArgs))
      assert.equal(res.code, "TW_DSH_CONFIG_UNRESOLVED", JSON.stringify(blockedArgs))
    }
    assert.equal(childCalls, 0, "非白名单在配置抛错时零子进程调用")
  })
})


test("治理返工 P1-10：候选配置长未知键只返回有界字面诊断，档位位置和未解析语义不变", async () => {
  const longKey = 'unknown"\n' + "合成未知键".repeat(700) + "-完整尾部不应回显"
  const snapshot = { ...BASE_CONFIG, tiers: { ...BASE_CONFIG.tiers, junior: [BASE_CONFIG.tiers.junior, { provider: "fixture", model: "fixture", [longKey]: true }] } }
  const resolved = await resolveTiers({ configSnapshot: snapshot })
  assert.equal(resolved.tiers.junior.source, "unresolved")
  assert.deepEqual(resolved.tiers.junior.pool, [])
  assert.equal(resolved.tiers.senior.model, BASE_CONFIG.tiers.senior.model)
  const warning = resolved.warnings.find((line) => line.includes("档位 junior"))
  assert.ok(warning.includes("候选 2") && warning.includes("未知字段"))
  assert.ok(warning.includes('\\n') && !warning.includes("\n"), "控制字符按字面转义")
  assert.ok(warning.includes("family") && warning.includes("effort"), "明确合法字段集合")
  assert.ok(Buffer.byteLength(warning) < 1600, "异常长键不能把诊断无界放大")
  assert.ok(!warning.includes("完整尾部不应回显"))
})
