// 原套件按行为拆分；公共夹具不注册测试。
import { BASE_CONFIG, FIX_POLICY, FIX_WORKFLOW, asLegacyTask, assert, autoCaller, caller, cardView, chmod, cp, fsPromises, loadTask, makeProject, mkdir, mkdtemp, mock, openTask, path, pathToFileURL, readFile, readdir, realpath, rm, roleModel, seedConvergedStage, test, tmpdir, tw, withEnvironment, writeFile } from "../support/runtime-v3-dsh.mjs"


test("dispatch-plan：调用快照映射生效，遗留项目 dsh.json 被完全忽略", async () => {
  const root = await makeProject()
  const legacy = path.join(root, ".team-work", "platform", "dsh.json")
  await mkdir(path.dirname(legacy), { recursive: true })
  const legacyContent = JSON.stringify({ tiers: { junior: { provider: "legacy-vendor", model: "legacy-model" } } })
  await writeFile(legacy, legacyContent)
  const call = autoCaller(root)
  await openTask(root, "plan-t")

  const plan = await call(["dispatch-plan", "--task", "plan-t", "--fixture-plan", "R.md:code-review", "--json"])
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
  const again = await call(["dispatch-plan", "--task", "plan-t", "--fixture-plan", "R.md:code-review", "--json"])
  assert.equal(again.stop, "wait-inflight", "在途波次不重复派发")
})

test("调用快照热变不再自动换模型：已有任务沿用 roles；tw roles --resolve 显式重解析后新波变化", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "hot-config")
  const first = await call(["dispatch-plan", "--task", "hot-config", "--fixture-plan", "R.md:code-review", "--json"])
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
    assert.equal(roleModel(staleRoles,"challenger").modelName, "model-senior")
    assert.equal(staleRoles.roles.find(r=>r.role==="challenger").effortState, "omitted")
    // 显式 tw roles --resolve 才更新基线（并重签确认卡，autoCaller 按用户确认继续）。
    const resolved = await call(["roles", "--task", "hot-config", "--resolve"])
    const role = resolved.facts.contract.roles.find((r) => r.role === "独立评审")
    assert.equal(role.model, "updated-vendor/updated-senior")
    assert.equal(role.effort, "高")
    assert.equal(roleModel(await call(["roles", "--task", "hot-config"]),"challenger").effort, "high")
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

test("冷读派发使用已冻结 ModelRef；旧 modelHint 任务只读，不转换或热选", async () => {
  const root = await makeProject(), call = autoCaller(root)
  await openTask(root, "current-ref")
  const first = await call(["dispatch-plan", "--task", "current-ref", "--fixture-plan", "R.md:code-review"])
  await openTask(root, "legacy-hint")
  await asLegacyTask(root, "legacy-hint")
  const log = path.join(root, ".team-work/tasks/legacy-hint/journal.jsonl")
  const old = await readFile(log, "utf8")
  const record = { seq: old.trim().split("\n").length + 1, type: "dispatched", detail: { key: "w1-example", role: "owner", round: 1, modelHint: { provider: "recorded-vendor", model: "recorded-model", source: "global-settings" } } }
  await writeFile(log, old + JSON.stringify(record) + "\n")
  const original = await readFile(log, "utf8")
  for (const input of [JSON.stringify(BASE_CONFIG), undefined]) {
    await withEnvironment({ TW_DSH_CONFIG: input }, async () => {
      const waiting = await call(["dispatch-plan", "--task", "current-ref"])
      assert.equal(waiting.stop, "wait-inflight")
      assert.equal(waiting.inflight[0].key, first.waves[0].dispatchKey)
      assert.deepEqual(waiting.inflight[0].modelRef, first.waves[0].modelRef)
      assert.equal((await call(["run", "--task", "legacy-hint"])).status, "history-only")
      assert.equal((await call(["dispatch-plan", "--task", "legacy-hint"])).code, "TASK_HISTORY_ONLY")
      assert.equal((await call(["roles", "--task", "legacy-hint", "--resolve"])).code, "TASK_HISTORY_ONLY")
      assert.equal(await readFile(log, "utf8"), original, "旧 modelHint 不重写或迁移")
    })
  }
})

test("dispatch-plan：人工门 stop + 决定后推进到 completed", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "gate-t")
  const plan = await call(["dispatch-plan", "--task", "gate-t", "--json"])
  assert.equal(plan.stop, "awaiting-user")
  assert.ok(cardView(plan).decisionId)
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
  const entry = await autoCaller(root)([...dispatch, "--fixture-plan", "none"])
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
  const next = [...dispatch, "--fixture-plan", "R.md:code-review"]
  const pending = await call(next)
  assert.equal(pending.stage, "code-review", JSON.stringify(pending))
  assert.equal(pending.stop, "awaiting-user", JSON.stringify(pending))
  assert.equal(pending.waves?.length??0,0)
  const { facts } = cardView(pending)
  assert.equal(facts.stage, "审查", "当前阶段与入口阶段分开")
  assert.deepEqual(facts.contract.scope, { entry: "调研", completion: "走完整研发流程", outputs:[],outputKinds:[],notes:[],stageOutputs: [{ stage: "调研", outputs: [] }, { stage: "审查", outputs: ["代码审查报告"] }] })
  assert.deepEqual(facts.contract.singleOwner, { writable: [{ path: null, output: "不授权写入" }], stageWritables: [{ stage: "审查", writable: [{path:"R.md",kind:"code-review",output:"代码审查报告"}] }] })
  const { decisionId, choices } = cardView(pending)
  const accept = choices.find((choice) => choice.label==="确认开始")
  assert.ok(decisionId && accept, "下一阶段应签发可确认的范围卡")
  const approved = await call(["decide", "--task", "adv-t", "--choice", String(accept.n), "--decision-id", decisionId])
  assert.equal(approved.ok, true, JSON.stringify(approved))

  const plan = await call(next)
  assert.equal(plan.stop, null, JSON.stringify(plan))
  assert.equal(plan.stage, "code-review")
  assert.equal(plan.waves[0].modelRef.modelName, "model-junior")
  assert.deepEqual(plan.waves[0].writable, [{ path: "R.md", artifactKind: "code-review" }])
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

test("init 隔离坏源和暂存失败：不先删除已有目标，其他项独立完成", async () => {
  const packageRoot = await realpath(await mkdtemp(path.join(tmpdir(), "tw-init-source-")))
  for (const folder of ["runtime-v3", "policy"]) await cp(new URL("../../" + folder, import.meta.url), path.join(packageRoot, folder), { recursive: true })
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
  for (const folder of ["runtime-v3", "policy", "skills"]) await cp(new URL("../../" + folder, import.meta.url), path.join(packageRoot, folder), { recursive: true })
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

test("verdict 派单必须内嵌工具调用指令", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "vd-t")
  const first = await call(["dispatch-plan", "--task", "vd-t", "--fixture-plan", "R.md:code-review", "--json"])
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "vd-t", "--key", first.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  await call(["review", "--task", "vd-t", "--key", (await call(["dispatch-plan", "--task", "vd-t", "--json"])).waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  const plan = await call(["dispatch-plan", "--task", "vd-t", "--json"])
  assert.equal(plan.waves[0].kind, "verdict")
  assert.match(plan.waves[0].prompt, /review --task vd-t --key /)
  assert.match(plan.waves[0].prompt,/--verdict/)
  assert.match(plan.waves[0].prompt,/--verdict/)
})

test("dispatch-plan stop:blocked 的 blockers 保持对象数组，签封也不能掩盖材料字节偏离", async () => {
  const root = await makeProject()
  const { call } = await seedConvergedStage(root, "blk-t")
  const gate = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(gate.stop, "awaiting-user")
  assert.equal((await call(["decide", "--task", "blk-t", "--decision-id", cardView(gate).decisionId, "--choice", "1"])).ok, true)
  await writeFile(path.join(root, "R.md"), "偏离已登记材料", "utf8")
  const plan = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(plan.stop, "blocked")
  assert.equal(plan.waves?.length??0,0)
  assert.ok(cardView(plan).blockers.length && cardView(plan).blockers.every(b => typeof b === "object" && b.recovery))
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
    ["default-fork", false, true, [], false],
    ["forward-required", false, true, [], true],
    ["skip-forward", false, true, ["--expert-review", "skip"], false],
    ["future-policy", false, true, ["--expert-review", "skip", "--expert-stage", "check=policy"], true],
    ["future-require", false, false, ["--expert-stage", "finish=require"], true],
  ]
  await withEnvironment({ TW_DSH_CONFIG: JSON.stringify(missingExpert) }, async () => {
    for (const [name, scoped, forward, flags, required] of variants) await t.test(name, async (t) => {
      const wf = structuredClone(workflow)
      if (forward) {
        wf.stages[0].route = { feature: "spec", defaultOutcome: "pass", onExplicit: { run: "use-spec", skip: "pass" } }
        wf.edges.push({ from: "research", to: "check", outcome: "use-spec" })
      }
      const explicit = forward && !scoped && name !== "default-fork" ? ["--route-requests", JSON.stringify([{ stage: "research", feature: "spec", values: ["run"] }])] : []
      const root = await makeProject({ workflow: wf, policy })
      t.after(() => rm(root, { recursive: true, force: true }))
      const call = caller(root)
      const opened = await call(["open", "--name", name, "--objective", "核对范围", "--raw-requirement", "用户方向", ...(scoped ? ["--entry", "research"] : []), ...explicit, ...flags])
      assert.equal(opened.ok, true)
      assert.deepEqual(opened.unresolved ?? [], required ? ["expert"] : [], "角色义务仅来自可达阶段")
      const roles = await call(["roles", "--task", name])
      assert.deepEqual(roles.unresolved, required ? ["expert"] : [])
      const first = await call(["dispatch-plan", "--task", name, "--fixture-plan", "none"])
      if (required) {
        assert.equal(first.stop, "blocked")
        assert.equal(cardView(first).blockers[0].code, "INTAKE_ROLES_UNRESOLVED")
        const state = await loadTask(root, name, { workflow: wf, policy })
        assert.equal(state.journal.some((e) => e.type === "dispatched"), false)
      } else {
        assert.equal(first.stop, "awaiting-user")
        const card = cardView(first)
        assert.equal(card.factsVersion,3)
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
    assert.equal((await call(["roles", "--task", name, "--set", "owner=示例/指定主责@high", "--user-quote","主责使用指定模型"])).ok, true)
    assert.equal((await call(["roles", "--task", name, "--set", "challenger=示例/独立核对@low"])).ok, true)
    const first = cardView((await call(["dispatch-plan", "--task", name, "--fixture-plan", "R.md:code-review", "--json"])))
    const originalRows = first.facts.contract.roles.slice(0, 2)
    assert.deepEqual(originalRows, [
      { roleId:"owner",role: "主责", model: "示例/指定主责", effort: "高", source: "用户明确指定（来源记录）", state: "启用" },
      { roleId:"challenger",role: "独立评审", model: "示例/独立核对", effort: "低", source: "单独指定，来源未核实", state: "启用" },
    ])
    assert.equal(first.facts.contract.roles[2].model, null)
    assert.equal(first.facts.contract.roles[2].state, "未启用")
    assert.equal((await choose(first)).ok, true)
    const originalRefs = (await call(["roles", "--task", name])).roles
    assert.equal(originalRefs.find(r=>r.role==="expert")?.modelRef??null,null)
    const enabled = await call(["intent", "--task", name, "--expert-review", "require"])
    assert.equal(enabled.ok, true)
    const blocked = await call(["dispatch-plan", "--task", name, "--json"])
    assert.equal(blocked.stop, "blocked")
    assert.equal(cardView(blocked).blockers[0].code, "ROLES_UNRESOLVED")
    assert.equal(blocked.waves?.length??0,0)

    // 配置同时改变主责/评审候选池，但补缺是正常派发初始化，不是显式重选 roles --resolve。
    await withEnvironment({ TW_DSH_CONFIG: JSON.stringify(repaired) }, async () => {
      const pending = await call(["dispatch-plan", "--task", name, "--json"])
      assert.equal(pending.stop, "awaiting-user")
      assert.equal(pending.waves?.length??0,0)
      const card = cardView(pending)
      assert.equal(card.factsVersion,3)
      assert.notEqual(card.decisionId, first.decisionId)
      assert.equal(card.ledger.binding.effectiveBase.fingerprint,first.ledger.intakeFingerprint)
      assert.deepEqual(card.facts.contract.roles.slice(0, 2), originalRows, "只补缺 Expert，不把已固化角色重写成策略默认来源")
      assert.deepEqual(card.facts.contract.expertReview, { default: "要求裁决", stages: [] })
      assert.equal(card.facts.contract.roles[2].model, "updated-vendor/updated-expert")
      assert.equal(card.facts.contract.roles[2].effort, "最高")
      assert.equal(card.facts.contract.roles[2].state, "启用")
      const refs = (await call(["roles", "--task", name])).roles
      assert.deepEqual(refs.find(r=>r.role==="owner").modelRef,originalRefs.find(r=>r.role==="owner").modelRef)
      assert.deepEqual(refs.find(r=>r.role==="challenger").modelRef,originalRefs.find(r=>r.role==="challenger").modelRef)
      assert.equal(refs.find(r=>r.role==="expert").modelRef.modelName, "updated-expert")
      assert.equal((await call(["gate", "--task", name])).intake.confirmed, false)
      assert.equal((await choose(card)).ok, true)
      const dispatched = await call(["dispatch-plan", "--task", name, "--json"])
      assert.equal(dispatched.stop, null)
      assert.equal(dispatched.waves[0].role, "owner")
      assert.deepEqual(dispatched.waves[0].modelRef,originalRefs.find(r=>r.role==="owner").modelRef, "实际派发也保持已固化模型")
    })
  })
})

test("派发零配置反查：open 后调用快照损坏/变化都不影响已固化 roles 的派发", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "zero-parse-t")
  await withEnvironment({ TW_DSH_CONFIG: "{invalid" }, async () => {
    const plan = await call(["dispatch-plan", "--task", "zero-parse-t", "--fixture-plan", "R.md:code-review", "--json"])
    assert.equal(plan.stop, null, "派发不依赖调用快照解析")
    assert.equal(plan.waves[0].modelRef.modelName, "model-junior", "直接用 open 期固化的 roles")
    assert.equal(plan.waves[0].modelSource, "roles")
    assert.ok(plan.warnings.some((warning) => /TW_DSH_CONFIG/.test(warning)), "只读快照仍报告解析警告，但不参与派发取值")
  })
})

test("细分帮助、主题帮助与安全边界：全部命令三入口、JSON 示例实际解析、选项位识别、歧义拒绝、字面值 --help 及零写保证", async (t) => {
  const realWorkflow = JSON.parse(await readFile(new URL("../../workflow/definitions/engineering.json", import.meta.url), "utf8"))
  const realPolicy = JSON.parse(await readFile(new URL("../../team-work/policies/default.json", import.meta.url), "utf8"))
  const root = await makeProject({ workflow: realWorkflow, policy: realPolicy })
  t.after(() => rm(root, { recursive: true, force: true }))
  const call = (argv, extra = {}) => tw(argv, { projectRoot: root, userRulesRoot: null, ...extra })

  // 用实际获准的新 help 数据，全部命令入口同 parser，规则另按需读取。
  const {COMMAND_SPECS}=await import("../../runtime-v3/help/contract.mjs"),{loadHelpGroup}=await import("../../runtime-v3/help/content.mjs"),{parseCommand}=await import("../../runtime-v3/help/parse.mjs");const groups=Object.fromEntries(['lifecycle','member-review','recovery-ops'].map(g=>[g,structuredClone(loadHelpGroup(g).data)])),helpData={...groups,topics:loadHelpGroup('topics').data,native:loadHelpGroup('native').data},staticOptions={readStaticFn:file=>JSON.stringify(helpData[path.basename(file,'.json')])},help=argv=>call(argv,staticOptions)
  const rootH=await help(['help']);assert.equal(rootH.complete,true);assert.deepEqual(await help(['-h']),rootH);assert.deepEqual(await help(['--help']),rootH)
  for(const [cmd,spec]of Object.entries(COMMAND_SPECS)){const h=await help(['help',cmd]);assert.equal(h.complete,true);assert.deepEqual(await help([cmd,'--help']),h);assert.deepEqual(await help([cmd,'-h']),h);for(const example of h.examples)assert.equal(parseCommand(example.args).kind,'command')}
  assert.equal((await call(['rules','lead','decision'])).ok,true)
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
    const openArgs = ["open", "--name", "sample-task", "--objective", "示例实施", "--entry", "implementation", "--raw-requirement", "需完成修正；不要求报告；禁止改历史", "--replace", JSON.stringify({ acceptance: ["完成修正"], waivers: ["不要求报告"], exclusions: ["禁止改历史"], constraints: ["拟议约束"] }), "--gap", JSON.stringify({ question: "重试次数？", whyItMatters: "影响异常恢复等待时长", proposedDefault: "保持默认 3 次" })]
    groups.lifecycle.commands.open.examples[0].args = openArgs
    const openHelpCard = await help(["help", "open"])
    const openExRes = await call(openHelpCard.examples[0].args)
    assert.equal(openExRes.ok, true, "open 帮助示例可直接执行：" + JSON.stringify(openExRes))
    const sampleIntent1 = JSON.parse(await readFile(path.join(root, ".team-work/tasks/sample-task/intent.json"), "utf8"))
    assert.equal(sampleIntent1.gaps[0].whyItMatters, "影响异常恢复等待时长", "gap 真实保留 whyItMatters")
    assert.equal(sampleIntent1.gaps[0].proposedDefault, "保持默认 3 次", "gap 真实保留 proposedDefault")
    const sampleFirstCard = cardView((await call(["dispatch-plan", "--task", "sample-task", "--fixture-plan", "src/index.mjs:source", "--json"])))
    assert.equal(sampleFirstCard.kind, "intent")
    assert.equal(sampleFirstCard.facts.gaps[0].whyItMatters, "影响异常恢复等待时长")
    assert.equal(sampleFirstCard.facts.gaps[0].proposedDefault, "保持默认 3 次")
    // 原话已认领的 acceptance/waivers/exclusions 不在 missing，未在原话认领的拟议 constraints 与首派 writable 进入 missing
    assert.equal(sampleFirstCard.facts.missing,undefined);assert.ok(!sampleFirstCard.choices.some(c=>c.label==="确认开始"))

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
    assert.equal(roleModel(clearedRole,"expert"), undefined)
    assert.deepEqual(clearedRole.unresolved, ["expert"], "--clear 删除后需裁决任务的 expert 进入 unresolved，不自动回退重解析")
    const reResolvedRole = await call(["roles", "--task", "sample-task", "--resolve"])
    assert.equal(reResolvedRole.ok, true)
    assert.deepEqual(reResolvedRole.unresolved, [])
    assert.equal(roleModel(reResolvedRole,"expert").modelName, "model-expert")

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
    const litFirst = await call(["dispatch-plan", "--task", "lit-help-t", "--fixture-plan", "--help:code-review", "--fixture-plan", "-h:code-review", "--json"])
    assert.equal(litFirst.stop,"awaiting-user",JSON.stringify(litFirst))
    assert.deepEqual(cardView(litFirst).facts.gaps, [], "两个字面值 ID 的 gap 答复后未答列表为空")
    assert.equal(cardView(litFirst).facts.answeredGaps.length, 2, "两个已答 gap 完整投影到 answeredGaps")
    assert.equal(cardView(litFirst).facts.answeredGaps[0].answer, "--help")
    assert.equal(cardView(litFirst).facts.answeredGaps[1].answer, "用户对 -h 的实际答复")
    assert.equal((await call(["decide", "--task", "lit-help-t", "--choice", "1", "--decision-id", cardView(litFirst).decisionId])).ok, true)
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
    // 先在读面确认实际版本和影响，再携本次凭据执行。
    const litPreview=await call(["restore","--task","lit-help-t","--path","--help"]);assert.ok(litPreview.previewToken,JSON.stringify(litPreview))
    const litRestored=await call(["restore","--confirm","--preview-token",litPreview.previewToken,"--user-quote","明确确认当前真实快照预览及覆盖。","--task","lit-help-t","--path","--help"])
    assert.equal(litRestored.ok, true, "restore --path --help 正常恢复当前有效清单字节")
    assert.equal(await readFile(path.join(root, "--help"), "utf8"), "content-v1-help\n")
    await writeFile(path.join(root, "-h"), "modified-h\n", "utf8")
    const litHistory=await call(["restore","--task","lit-help-t","--path","-h","--source",litList.versions[0].source]);assert.ok(litHistory.previewToken,JSON.stringify(litHistory));const litRestoredBySource=await call(["restore","--confirm","--preview-token",litHistory.previewToken,"--user-quote","明确确认指定源版及覆盖。","--task","lit-help-t","--path","-h","--source",litList.versions[0].source])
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
    assert.equal(rtHelp.parameters.find((p) => p.flag === "--basis").when, "--decision skip")
    for (const rKind of ["spec", "e2e"]) {
      const noBasis = await call(["route", "--task", "lit-help-t", "--route", rKind, "--decision", "skip"])
      assert.equal(noBasis.ok, false, rKind + " skip 缺 basis 拒绝")
      assert.equal(noBasis.code, "USAGE")
      const withBasis = await call(["route", "--task", "lit-help-t", "--route", rKind, "--decision", "skip", "--basis", "测试跳过依据"])
      assert.equal(withBasis.code, "USAGE", "through-stage 已到明确终点，带依据也不登记无关分叉")
    }

    const arHelp = await call(["archive", "--help"])
    assert.equal(arHelp.parameters.find(p=>p.flag==="--confirm").type,"boolean")
    // 未完成任务 sample-task 尚无损坏产物，用户明确要求不再继续时可 partial 归档并幂等重放
    const disclosure = await call(["archive", "--task", "sample-task"])
    assert.equal(disclosure.code, "ARCHIVE_CONFIRM_REQUIRED")
    assert.equal(disclosure.form, "partial")
    const partialArch=await call(["archive","--task","sample-task","--confirm","--preview-token",disclosure.previewToken,"--user-quote","确认实际预览及停写，按 partial 封存。"])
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

    // 混带业务槽不执行；精确帮助独立可用。
    for (const args of [
      ["open", "--name", "never-created", "--objective", "不应创建", "--help"],
      ["intent", "--task", "lit-help-t", "--objective", "不应修改", "-h"],
      ["restore", "--task", "lit-help-t", "--path", "R.md", "--list", "--help"],
      ["release-writer", "--task", "lit-help-t", "--key", "d1-x", "--revoke", "--reason", "r", "-h"],
    ]) {
      const h = await call(args)
      assert.equal(h.code,"USAGE",JSON.stringify(args));assert.ok(h.issues.some(i=>i.rule==="help-slot"),JSON.stringify(h));const exact=await call([args[0],"--help"]);assert.equal(exact.command,args[0]);assert.equal(exact.ok,true)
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
  const { twToolDefinition, runTw } = await import("../../dsh/tw-tool.js")
  const root = await makeProject()
  t.after(() => rm(root, { recursive: true, force: true }))
  const exec = { agent: { id: "lead", session: { header: { id:"lead", cwd: root } } } }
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
      ["help","rules"],
    ]) {
      const res = await tool.execute({ args: validHelpArgs }, exec)
      assert.equal(res.ok, true, JSON.stringify(validHelpArgs))
    }
    assert.equal(noted, 0, "帮助调用不触发报告回执记账")

    // 无 cwd 时仍按原不可确定指引返回 TW_CWD_UNRESOLVED，不猜项目
    const noCwdRes = await tool.execute({ args: ["help"] }, {})
    assert.equal(noCwdRes.ok,true,"精确帮助无需宿主身份或项目根")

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
