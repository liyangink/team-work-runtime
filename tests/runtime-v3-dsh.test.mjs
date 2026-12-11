// 原套件按行为拆分；公共夹具不注册测试。
import { BASE_CONFIG, FIX_POLICY, FIX_WORKFLOW, TIERS, assert, autoCaller, caller, cardView, hasFile, loadTask, makeProject, mkdir, mkdtemp, openTask, path, readFile, resolveTiers, roleModel, setConfig, symlink, test, tmpdir, tw, validateTierSettings, withEnvironment, writeFile } from "./support/runtime-v3-dsh.mjs"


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
      const plan = await call(["dispatch-plan", "--task", "unknown-tier", "--fixture-plan", "R.md:code-review", "--json"])
      assert.equal(plan.stop, "blocked", "未解析不签卡、不派发")
      assert.equal(cardView(plan).blockers[0].code, "INTAKE_ROLES_UNRESOLVED")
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
    const plan = await call(["dispatch-plan", "--task", "snapshot-source", "--fixture-plan", "R.md:code-review", "--json"])
    assert.deepEqual(plan.modelSettings, { source: "dsh-plugin-config", entryId: "team-work-dsh", profile: "snapshot-profile" })
  })
  assert.equal(process.env.TW_DSH_CONFIG, initial)
  assert.equal(await readFile(file, "utf8"), old)
})

test("派发人读卡：显示实际 entry/profile 来源", async () => {
  const root = await makeProject()
  await openTask(root, "source-card")
  const plan = await autoCaller(root)(["dispatch-plan", "--task", "source-card", "--fixture-plan", "R.md:code-review"])
  assert.match(JSON.stringify(plan.modelSettings), /team-work-dsh/)
  assert.match(JSON.stringify(plan.modelSettings), /fixture-profile/)
})

test("平台无关操作：缺配置快照仍可开任务、查状态、交付和评审", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "deliver-without-config")
  const owner = await call(["dispatch-plan", "--task", "deliver-without-config", "--fixture-plan", "D.md:code-review", "--json"])
  await openTask(root, "review-without-config")
  const reviewOwner = await call(["dispatch-plan", "--task", "review-without-config", "--fixture-plan", "R.md:code-review", "--json"])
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
  const plan = await call(["dispatch-plan", "--task", "run-hint-t", "--fixture-plan", "R.md:code-review", "--json"])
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

test("open 期无调用快照模型配置 → 角色 unresolved；首推返回可恢复 INTAKE_ROLES_UNRESOLVED，不签卡授钥匙", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await setConfig({ ...BASE_CONFIG, tiers: {} })
  try {
    const opened = await call(["open", "--name", "no-models", "--objective", "o", "--entry", "code-review"])
    assert.equal(opened.status, "preparing")
    assert.ok(opened.unresolved.length)
    const plan = await call(["dispatch-plan", "--task", "no-models", "--fixture-plan", "R.md:code-review", "--json"])
    assert.equal(plan.ok, true)
    assert.equal(plan.stop, "blocked", "模型未解析时不签不完整卡")
    assert.equal(cardView(plan).blockers[0].code, "INTAKE_ROLES_UNRESOLVED")
    assert.equal(plan.waves?.length??0,0)
    const task = await loadTask(root, "no-models", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
    assert.equal(task.journal.some(e => ["dispatched", "grant-issued", "decision-issued"].includes(e.type)), false)
    await setConfig(BASE_CONFIG)
    assert.deepEqual((await call(["roles", "--task", "no-models", "--resolve"])).unresolved, [])
    const next = await call(["dispatch-plan", "--task", "no-models", "--fixture-plan", "R.md:code-review"])
    assert.equal(next.stop, null)
    assert.equal(next.waves[0].role, "owner")
  } finally {
    await setConfig(BASE_CONFIG)
  }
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
  assert.match(skill, /lease\/1/)
  const second = await tw(["init"], { projectRoot: root })
  assert.equal(second.skill.action, "skipped")
  for (const key of ["writingSkill", "reviewSkill", "outputStandard"]) {
    assert.equal(first[key].action, "installed")
    assert.equal(second[key].action, "skipped")
  }
  assert.match(second.note, /版本混用待核/)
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

test("agent-map 只登记续派映射：agents.json 收敛纯 mappings、拒绝 --model-hint", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "snapshot-t")
  const plan = await call(["dispatch-plan", "--task", "snapshot-t", "--fixture-plan", "R.md:code-review", "--json"])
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
    const card = await call(["dispatch-plan", "--task", "cmd-t", "--fixture-plan", "R.md:code-review", "--json"])
    assert.match(card.waves[0].prompt,/twx deliver --task cmd-t/)
  } finally {
    if (previous === undefined) delete process.env.TW_CMD
    else process.env.TW_CMD = previous
  }
})

test("幂等重交：同 key 同 payload 不追加第二条 report-accepted", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "idem-t")
  const plan = await call(["dispatch-plan", "--task", "idem-t", "--fixture-plan", "R.md:code-review", "--json"])
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "idem-t", "--key", plan.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const again = await call(["deliver", "--task", "idem-t", "--key", plan.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  assert.equal(again.idempotent, true)
  const task = await loadTask(root, "idem-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.journal.filter((event) => event.type === "report-committed").length, 1, "幂等重交不追加第二条提交事实")
})

test("总览只导航，参数与选模细节下沉到实际命令规格", async () => {
  const help = await tw(["help"], { userRulesRoot: null })
  assert.ok(Object.keys(help.commands).length>=20)
  assert.equal(help.leadGeneralRules, undefined)
  assert.ok(help.commands.rules)
  for (const command of ["open", "intent"]) {
    const detail = await tw([command, "--help"])
    assert.deepEqual(detail.parameters.find((p) => p.flag === "--expert-review").values, ["policy", "require", "skip"])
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
  const waiting = await call(["dispatch-plan", "--task", "no-expert", "--fixture-plan", "R.md:code-review"])
  assert.equal(waiting.stop, "blocked")
  assert.equal(cardView(waiting).blockers[0].code, "INTAKE_ROLES_UNRESOLVED")

  // 补齐 policy.roles.expert → --resolve 重建（autoCaller 按用户确认继续）
  const policyFile = path.join(root, "team-work/policies/default.json")
  const current = JSON.parse(await readFile(policyFile, "utf8"))
  current.roles.expert = "expert"
  await writeFile(policyFile, JSON.stringify(current))
  const resolved = await call(["roles", "--task", "no-expert", "--resolve"])
  assert.equal(roleModel(resolved,"expert").modelName, "model-expert")
  const d = await call(["dispatch-plan", "--task", "no-expert", "--fixture-plan", "R.md:code-review", "--json"])
  assert.equal(d.stop, null)
  assert.equal(d.waves[0].modelRef.modelName, "model-junior")
})

test("新协议角色缓存缺失不按现配重选，冷读继续使用原已固化模型", async () => {
  const root = await makeProject(), call = autoCaller(root)
  await openTask(root, "roles-cache")
  const first = await call(["dispatch-plan", "--task", "roles-cache", "--fixture-plan", "R.md:code-review"])
  const initial = await call(["roles", "--task", "roles-cache"])
  const agentsFile = path.join(root, ".team-work/tasks/roles-cache/agents.json")
  await writeFile(agentsFile, JSON.stringify({ mappings: {} }))
  await writeFile(path.join(root, "R.md"), "x")
  assert.equal((await call(["deliver", "--task", "roles-cache", "--key", first.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])).accepted, true)
  const changed = { ...BASE_CONFIG, profile: "updated-profile", tiers: {
    junior: { provider: "new-vendor", model: "new-junior" },
    senior: { provider: "new-vendor", model: "new-senior" },
    expert: { provider: "new-vendor", model: "new-expert" },
  } }
  await withEnvironment({ TW_DSH_CONFIG: JSON.stringify(changed) }, async () => {
    assert.deepEqual((await call(["roles", "--task", "roles-cache"])).roles, initial.roles)
    const next = await call(["dispatch-plan", "--task", "roles-cache"])
    assert.equal(next.stop, null)
    assert.equal(next.waves[0].role, "challenger")
    assert.deepEqual(next.waves[0].modelRef, roleModel(initial,"challenger"))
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
  for (const detail of roles.roles) {
    assert.match(detail.tierProvenance ?? "", /^unresolved：/, "档位溯源必须如实标 unresolved：" + detail.role)
  }
  const plan = await call(["dispatch-plan", "--task", "no-tiers", "--fixture-plan", "R.md:code-review"])
  assert.equal(plan.stop, "blocked", "未解析角色不签发确认卡")
  assert.equal(cardView(plan).blockers[0].code, "INTAKE_ROLES_UNRESOLVED")

  const state = await loadTask(root, "no-tiers", { workflow: FIX_WORKFLOW, policy })
  assert.equal(state.journal.some(e => ["dispatched", "grant-issued", "decision-issued"].includes(e.type)), false)
})


test("E4：stop 卡路径不读取配置快照；配置快照只在派发计划展示时按需读取", async () => {
  const root = await makeProject()
  const raw = caller(root)
  await raw(["open", "--name", "lazy-config-t", "--objective", "o", "--entry", "code-review", "--raw-requirement", "合成原文"])
  const before = await withEnvironment({ TW_DSH_CONFIG: "{invalid" }, async () => raw(["dispatch-plan", "--task", "lazy-config-t", "--fixture-plan", "R.md:code-review"]))
  assert.equal(before.stop, "awaiting-user", "未确认意图卡先静止")
  assert.equal(before.warnings, undefined, "stop 路径不依赖 resolveTiers（无配置警告）")
  const models = await withEnvironment({ TW_DSH_CONFIG: "{invalid" }, async () => raw(["models"]))
  assert.ok(models.warnings.some((warning) => /TW_DSH_CONFIG/.test(warning)), "tw models 仍显式报告快照问题")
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
