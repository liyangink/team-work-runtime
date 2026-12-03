import assert from "node:assert/strict"
import { access, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (relativePath) => readFile(path.join(projectRoot, relativePath), "utf8")

test("repository inventory contains only the current implementation", async () => {
  const inventory = JSON.parse(await read("docs/file-inventory.json"))
  for (const relativePath of [...inventory.newImplementation, ...inventory.sharedBuild]) {
    await assert.doesNotReject(access(path.join(projectRoot, relativePath)), relativePath)
  }
  assert.equal("legacyArchive" in inventory, false)
  await assert.rejects(access(path.join(projectRoot, "archive")), (error) => error.code === "ENOENT")
  assert.ok(inventory.rules.some((rule) => rule.includes("Git history")))
})

test("v3 assets exist and historical trees are removed (git history preserves them)", async () => {
  for (const present of ["runtime-v3/cli.mjs", "bin/tw.mjs", "dsh/index.js", "dsh/client/badge.js", "cordis.patch.yml", "tests/e2e-root.test.mjs", "skills/team-work-v3/SKILL.md", "docs/runtime-v3-charter.md"]) {
    await assert.doesNotReject(access(path.join(projectRoot, present)), present)
  }
  for (const removed of ["plugins/opencode", "installer", "runtime", "runtime/application", "runtime/domain/reducer.mjs", "schemas/v2", "tests/v2", "packages/dsh-plugin", "scripts/install-local.mjs", "scripts/uninstall-local.mjs", "scripts/e2e-c1.mjs", "docs/phase3-plugin-plan.md", "docs/pre-phase3-plan.md", "dsh/inject.js", "dsh/tw-tool-subagent.js"]) {
    await assert.rejects(access(path.join(projectRoot, removed)), (error) => error.code === "ENOENT", removed)
  }
})

test("package metadata is intact (install simulation once caught corruption)", async () => {
  const pkg = JSON.parse(await read("package.json"))
  assert.equal(typeof pkg.name, "string")
  assert.ok(pkg.name.length > 0)
  assert.match(pkg.version, /^\d+\.\d+\.\d+/, "version 语义化")
  assert.equal(typeof pkg.bin?.tw, "string")
  assert.ok(pkg.bin.tw.length > 0)
  assert.equal(pkg.main, "./dsh/index.js", "唯一根制品直接提供 DSH host 入口")
  assert.equal(pkg.exports?.["./client"], "./dsh/client/badge.js", "唯一根制品直接提供 Web client")
  assert.equal(pkg.dsh?.bundle?.patch, "./cordis.patch.yml", "唯一根制品声明 DSH bundle patch")
  assert.equal(pkg.peerDependencies?.["@deepseek-ai/dsh"], ">=0.2.0-rc.2", "仅约束最低兼容版本 >=0.2.0-rc.2")
  assert.equal(pkg.peerDependencies?.["@deepseek-ai/dsh-agent"], undefined, "模型注入安装器已下线")
  assert.equal(pkg.dependencies?.["@deepseek-ai/schemastery"], "~3.18.4", "直接使用的 schema 依赖在根制品声明")
  assert.ok(!pkg.files.some((entry) => entry.startsWith("packages/")), "唯一根制品不得收编旧 packages 子包")
  for (const entry of ["bin/", "cordis.patch.yml", "dsh/", "runtime-v3/", "skills/team-work-v3/", "skills/clarity-writing/", "skills/clarity-review/", "skills/clarity-guidance/", "workflow/definitions/", "team-work/policies/"]) {
    assert.ok(pkg.files.includes(entry), `files 缺 ${entry}`)
  }
})

test("clarity 技能携带同级公共资源，必读段各只有一个原文来源", async () => {
  const inventory = JSON.parse(await read("docs/file-inventory.json"))
  const files = [
    "skills/clarity-guidance/output-standard.md",
    "skills/clarity-writing/SKILL.md",
    "skills/clarity-review/SKILL.md",
    "skills/clarity-review/references/review-rules.md",
    "skills/clarity-review/references/standalone-records.md",
    "skills/clarity-review/references/examples.md",
  ]
  for (const file of files) {
    assert.ok(inventory.newImplementation.includes(file), file)
    assert.ok(!inventory.planned.includes(file), file)
  }
  for (const name of ["clarity-writing", "clarity-review"]) {
    const skill = await read(`skills/${name}/SKILL.md`)
    assert.ok(skill.startsWith(`---\nname: ${name}\n`), name)
    assert.ok(skill.includes("../clarity-guidance/output-standard.md"), "两个入口链接同一公共规范")
  }
  for (const file of [files[0], files[3]]) {
    const content = await read(file)
    const begin = "<!-- clarity:required:begin -->"
    const end = "<!-- clarity:required:end -->"
    assert.equal(content.split(begin).length, 2, `${file} 唯一开始标记`)
    assert.equal(content.split(end).length, 2, `${file} 唯一结束标记`)
    assert.ok(content.indexOf(begin) < content.indexOf(end), `${file} 标记顺序`)
    assert.ok(content.slice(content.indexOf(begin) + begin.length, content.indexOf(end)).trim(), `${file} 必读原文非空`)
  }
  await assert.rejects(access(path.join(projectRoot, "skills/clarity-guidance/SKILL.md")), (error) => error.code === "ENOENT", "公共资源不是第三个新技能")
  await assert.rejects(access(path.join(projectRoot, "skills/clarity-review/references/state-model.md")), (error) => error.code === "ENOENT", "状态模型并入独立记录，无副本")
})

test("精简主 Skill 将编排细节下沉到真实帮助，旧参考原件留存", async () => {
  const skill = await read("skills/team-work-v3/SKILL.md")
  assert.doesNotMatch(skill, /references\/|dsh-orchestration\.md/, "不再导航旧参考")
  assert.match(skill, /tw help <命令>/, "按实际命令查询参数与示例")
  assert.match(skill, /tw help deliver.*tw help review/, "成员分工导航")
  const { tw } = await import("../runtime-v3/cli.mjs")
  const topic = await tw(["help", "tw-dispatch"], { projectRoot, userRulesRoot: null })
  assert.equal(topic.complete, true)
  assert.equal(topic.packageReference, undefined, "不携旧正文")
  assert.match(JSON.stringify(topic.sections), /dispatch-plan/)
  await assert.doesNotReject(access(path.join(projectRoot, "skills/team-work-v3/references/dsh-orchestration.md")), "旧参考待盲测后再决定")
})

test("team-work 主技能引导单任务分包、组合挑战与按实际波次推进", async () => {
  const skill = await read("skills/team-work-v3/SKILL.md")
  assert.match(skill, /能独立验收、写范围互斥且成本合理才分包/)
  assert.match(skill, /安全可拆时优先并行[^。]*不预设包数/)
  assert.match(skill, /dependsOn.*只给必须等上游交付的包/)
  assert.match(skill, /整个计划含依赖包的写范围均须互斥/)
  assert.match(skill, /每包唯一 Owner、有可定位产物、完成标准/)
  assert.match(skill, /DSH 正式波次用原生 `tw-dispatch` 推进/)
  assert.match(skill, /不因某一包先交而重复派波/)
  assert.match(skill, /非作者 Challenger 审当时已交付包的组合及接缝/)
  assert.match(skill, /未交付包只是计划，不作为缺交付的返工依据/)
  assert.match(skill, /must-fix 的合法 scope 并集决定，不错点未被审包/)
  assert.match(skill, /归属有误或结论不一致先暂停请原评审者核验，不由 Lead 改写技术结论/)
  assert.match(skill, /实际授权设置和实际波次决定是否有 Expert/)
  assert.match(skill, /不自行增减角色、加轮或预测下一波/)
  assert.doesNotMatch(skill, /核心场景|非核心场景|核心 Expert|第三轮 Expert/)
  assert.match(skill, /汇总交付后重审新组合及必要重裁/)
  assert.match(skill, /跳过 Expert 不跳独立评审或人工门/)
  assert.match(skill, /基线变化须重审/)
  assert.match(skill, /实质争议先停依赖工作/)
  assert.match(skill, /待答本任务不调查、不派发、不轮询、不代答/)
})

test("首卡、卡片标识与答复绑定由主 Skill 导航到真实命令与决定专题", async () => {
  const skill = await read("skills/team-work-v3/SKILL.md")
  const { tw } = await import("../runtime-v3/cli.mjs")
  const help = (...args) => tw(["help", ...args], { projectRoot, userRulesRoot: null })
  const [open, decide, decision] = await Promise.all([help("open"), help("decide"), help("lead", "decision")])
  for (const result of [open, decide, decision]) assert.equal(result.complete, true)
  assert.match(skill, /初始准备回执不是首派批准/)
  assert.match(open.branchNotes.join("\n"), /准备回执.*尚未派发或完成意图确认/)
  assert.match(decision.navigation.K2, /每包 model\/writable\/done\/dependsOn/)
  assert.match(decision.navigation.K2, /分阶段\/首派单 Owner 可写或无授权/)
  assert.match(skill, /tw help lead decision/)
  assert.match(skill, /实际展示且被答复的卡 ID\/原序号交 `tw decide`/)
  assert.match(skill, /不拿最新 ID 代旧答/)
  assert.match(decide.parameters.find(item => item.flag === "--decision-id").description, /round-limit（即使单张）均必填/)
  assert.match(decide.branchNotes.join("\n"), /失效按原推进通道重签/)
  assert.match(decision.navigation.K8, /实际展示卡 ID\/原序号交 decide/)
})

test("历史已批准的增量 Diff 方案保留原文，不以旧接口文字约束新式卡", async () => {
  // 旧方案只作为批准历史留存；当前活动接口在下一个用例和真实投影接缝中验证。
  const plan = await read("docs/glm53-eval-findings-fix-plan.md")
  assert.match(plan, /### 重签确认卡的增量 Diff 展示（用户补充要求）/, "方案增补增量 Diff 小节")
  assert.match(plan, /最近一次已确认（`accept-intake`）快照/, "增量基准是最近一次已确认快照")
  assert.match(plan, /首屏突出增量变更/, "首屏突出增量变更")
  assert.match(plan, /未变更区块不重复展开/, "未变更项折叠引用")
  assert.match(plan, /[.]diff/, "结构化返回给出 intake.diff")
  assert.match(plan, /baseDecisionId, baseFingerprint, changes/, "结构化字段与 Runtime 接口一致")
  assert.match(plan, /unchangedFolded: true/, "结构化含未变更折叠标识")
  assert.match(plan, /kind: "added" [|] "removed" [|] "modified"/, "变更条目类型为新增/删除/修改")
  assert.match(plan, /首卡未确认前完整展示/, "首卡未确认前完整展示")
  assert.match(plan, /已有 `accept-intake` 确认后重签时，首屏标明基准卡 `baseDecisionId`/, "重签首屏标明基准卡")
  assert.match(plan, /缺少可核验完整快照时不伪造增量，安全回退完整卡并提示/, "历史缺快照回退完整卡")
  assert.match(plan, /diffBaselineUnavailable/, "回退有结构化标记")
  assert.match(plan, /完整[*][*] `intakeSnapshot` 计算/, "指纹仍覆盖完整快照")
  assert.match(plan, /SHA-256/, "指纹算法写明")
  assert.match(plan, /增量 Diff 不参与指纹、不放宽确认门/, "增量不改变确认语义")
  assert.match(plan, /unchangedCount/, "结构化含未变项计数")
  assert.match(plan, /识别与呈现分流/, "方案写识别与呈现分流")
  assert.match(plan, /不依赖 `question` 标题/, "识别不依赖 question 标题")
})

test("活动帮助与固定确认规则按结构化事实分流，保留完整性、原序号和答复绑定", async () => {
  const { tw } = await import("../runtime-v3/cli.mjs")
  const { systemPromptSection } = await import("../dsh/settings.js")
  const skill = await read("skills/team-work-v3/SKILL.md")
  const { complete, navigation, confirmationFactsHint, sections } = await tw(["help", "lead", "decision"], { projectRoot, userRulesRoot: null })
  assert.equal(complete, true)
  const { K1, K2, K3, K4, K7, K8, K9 } = navigation
  assert.match(K1, /kind、factsVersion、facts.*2=.*1=/)
  assert.match(K3, /facts\.diff.*basis.*changes.*首屏.*待确认变化.*已授权后置/)
  assert.match(K3, /未变引用本卡完整 contract.*基准不可核验时重建完整基准/)
  assert.match(navigation.K10, /机器 ID\/指纹\/grant\/binding 仅工具消费/); assert.match(confirmationFactsHint, /只按当前卡 facts 里的完整事实呈现/)
  assert.match(K2, /验收\+必要条件、明确不要求、明确禁止/)
  assert.match(K4, /原始需求、有关真实补充和实际原答复在选项后完整附上/)
  assert.match(K7, /前置阻碍置前/)
  assert.match(K8, /唯一已完整展示且语境明确的确认直接用该 ID/)
  assert.match(K8, /多卡指向不明.*先问清.*不能拿最新 ID 替旧答/)
  assert.match(K9, /坏新卡不降级/)
  assert.match(skill, /kind\/factsVersion\/facts.*完整事实、原 choices/)
  assert.match(systemPromptSection(null, { tiers: {} }).text(), /kind\/factsVersion\/facts.*完整呈现/)
  assert.doesNotMatch(JSON.stringify(navigation), /intake[.]diff|diffBaselineUnavailable|unchangedCount|原样呈现已签正文|首屏标明基准卡/)
  const section = sections.confirmation
  assert.ok(section, "确认规则有独立短段")
  for (const requirement of [/新版先目标、本次必须满足.*明确不要求.*明确禁止/, /逐项产出/, /角色｜模型｜推理强度｜来源或状态/, /包｜模型｜可写范围｜完成标准｜依赖/, /全部 planChanges（含其他包/, /原\/当前字节 SHA-256/, /前缀、同卡明细给全值/, /原序号、短名、后果/, /没有确认项就不加/, /原文和用户补充置于事实\/选项之后/, /不渲染原始 HTML/, /实际展示且被答复的卡原 ID、原序号/, /不派发、不轮询、不代答/]) assert.match(section, requirement)
  const intent = await tw(["help", "intent"], { projectRoot, userRulesRoot: null })
  const expert = intent.parameters.find(p => p.flag === "--expert-review")
  assert.deepEqual(expert.enum, ["policy", "require", "skip"])
  assert.match(expert.description, /stageId=policy\|require\|skip\|inherit.*仅按用户明确授权修改设置/)
  assert.doesNotMatch(skill, /核心场景|非核心场景|核心 Expert/)
})

test("确认卡紧凑呈现约束及标准产物类型由真实专题与参数帮助供给", async () => {
  const { CONFIRMATION_FACTS_HINT } = await import("../runtime-v3/rules.mjs")
  const { tw } = await import("../runtime-v3/cli.mjs")
  const help = (...args) => tw(["help", ...args], { projectRoot, userRulesRoot: null })
  const decision = await help("lead", "decision")
  assert.equal(decision.complete, true)
  assert.equal(decision.confirmationFactsHint, CONFIRMATION_FACTS_HINT)
  const combinedDecision = CONFIRMATION_FACTS_HINT + "\n\n" + decision.sections.confirmation
  const compactness = [
    [/自然语言句子.*纯文本.*禁止.*反引号/, "避免整句成为行内代码块"],
    [/行内代码仅用于路径、模型名、命令、短枚举或哈希/, "限定行内代码用途"],
    [/多行原文用引用块或围栏代码块/, "长原文保留全文"],
    [/粗体小标题.*平铺单层.*列表/, "紧凑标题与扁平列表"],
    [/禁止.*二级有序列表/, "不嵌套二级有序列表"],
    [/###.*####.*---/, "避免过多大间距 Markdown 标记"],
    [/普通首卡.*missing.*一行.*同卡上方.*不逐条重抄/, "已有完整合同不再复读缺项原文"],
    [/baselineNotice.*增量.*本次待核对项/, "基准或增量只点名本次缺项"],
    [/阶段、入口、结束方式、逐项产出.*单主责.*紧凑行/, "合并阶段与可写范围"],
    [/空.*notes.*gaps.*answeredGaps.*不单列.*标题/, "不显示空标题"],
    [/产物中文别名.*括注.*实际登记 kind，必须保留.*不以中文同名/, "保留不同登记类型的业务事实"],
  ]
  for (const [surface, text] of Object.entries({ hint: CONFIRMATION_FACTS_HINT, decision: combinedDecision })) {
    for (const [pattern, meaning] of compactness) assert.match(text, pattern, surface + "：" + meaning)
  }
  assert.doesNotMatch(decision.sections.confirmation, /紧凑版式：自然语言句子/, "不重复固定底线")
  // 新版不在主 Skill 或可覆盖规则重复详情：专门导航即使清空定制段仍可达。
  const k = decision.navigation
  assert.match(k.K7, /pendingDecisions\/staleDecisions.*按 ID 去重/)
  assert.match(k.K7, /readiness\/blockers、暂不能确认及前置阻碍置前/)
  assert.match(k.K5, /旧摘要不可核验和原先无文件.*不拿当前磁盘冒充旧摘要/)
  assert.match(k.K5, /approvedWritable.*不冒称意图已确认/)
  assert.match(k.K6, /候选确认只授权绑定，不提交计划、不解除 blocked、不派发/)
  assert.match(k.K6, /恢复确认才.*提交整份候选.*仅解除目标记录，其他移出包不等于解其受阻/)
  assert.match(k.K9, /template\.version:1 已含选项不重抄/)
  assert.match(k.K9, /坏新卡不降级.*原入口重签.*未知版本用支持版本核验/)
  const skill = await read("skills/team-work-v3/SKILL.md")
  assert.match(skill, /无 ID 且 next=re-scope 的受阻提示不是决定卡/)
  const dispatch = await help("dispatch-plan")
  const kindNotes = dispatch.parameters.find(p => p.flag === "--writable").description
  const workflow = JSON.parse(await read("workflow/definitions/engineering.json"))
  for (const { id, outputs } of workflow.stages) assert.ok(kindNotes.includes(id + "→" + outputs.join("/")), "帮助声明标准产物：" + id)
  assert.match(kindNotes, /辅助类型.*实际 workflow outputs.*门禁核所需实际类型.*中文显示括注才是实际登记 kind/)
})

test("真实返回卡与编排指引的识别接缝：首卡、增量重签卡、基线缺失回退卡", async () => {
  const { makeProject, caller } = await import("./support/v3-fixtures.mjs")
  // 真实卡型由结构字段识别，签发与呈现分流不依赖正文或某个批准选项。
  const assertNewIntent = (card) => {
    assert.equal(card.kind, "intent")
    assert.equal(card.factsVersion, 2)
    assert.ok(card.facts.contract)
    for (const key of ["question", "template", "intake", "intakeSnapshot"]) assert.equal(Object.hasOwn(card, key), false, key)
    assert.ok(card.choices.some((choice) => choice.grant === "accept-intake"), "可批准选项仍按工具实际返回")
  }

  // 夹具一：首卡 → 确认 → 改意图 → 增量重签卡（重复推进不重签）
  const rootA = await makeProject()
  try {
    const call = caller(rootA)
    const opened = await call(["open", "--name", "seam", "--objective", "接缝", "--entry", "code-review", "--raw-requirement", "用户原文"])
    assert.notEqual(opened.ok, false, "open 成功：" + JSON.stringify(opened))
    const planned = await call(["plan", "--task", "seam", "--packages", JSON.stringify([{ id: "a", writable: ["a/:design"], done: ["a完成"], dependsOn: [] }])])
    assert.notEqual(planned.ok, false, "plan 成功：" + JSON.stringify(planned))
    const first = await call(["dispatch-plan", "--task", "seam"])
    const firstCard = first.card ?? first
    assert.equal(first.stop, "awaiting-user", "首次推进静止在确认卡")
    assert.ok(firstCard.decisionId, "首卡带 decisionId")
    assertNewIntent(firstCard)
    assert.equal(firstCard.facts.diff, undefined, "首卡无增量 diff")
    assert.equal(firstCard.facts.baselineNotice, undefined, "普通首卡无回退标记")
    assert.equal(firstCard.facts.contract.rawRequirement, "用户原文")
    const confirmed = await call(["decide", "--task", "seam", "--choice", "1", "--decision-id", firstCard.decisionId])
    assert.notEqual(confirmed.ok, false, "首卡确认成功：" + JSON.stringify(confirmed))
    const intent = await call(["intent", "--task", "seam", "--replace", JSON.stringify({ constraints: ["新增约束"] })])
    const diffCard = intent.card ?? intent
    assertNewIntent(diffCard)
    assert.equal(diffCard.binding.baseDecisionId, firstCard.decisionId, "增量基准是已确认首卡")
    assert.equal(diffCard.binding.baseFingerprint, firstCard.intakeFingerprint)
    assert.equal(diffCard.facts.diff.unchangedFolded, true, "未变更项折叠标记")
    assert.deepEqual(diffCard.facts.diff.changes, [{ label: "约束第 1 项", operation: "新增", current: "新增约束", coverage: "待确认" }])
    assert.deepEqual(diffCard.facts.contract.constraints, ["新增约束"])
    const redispatch = await call(["dispatch-plan", "--task", "seam"])
    const redispatchCard = redispatch.card ?? redispatch
    assert.equal(redispatchCard.decisionId, diffCard.decisionId, "重复推进返回同一增量卡")
  } finally {
    await rm(rootA, { recursive: true, force: true })
  }

  // 夹具二：已确认记录缺少完整快照 → 安全回退完整卡并提示
  const rootB = await makeProject()
  try {
    const call = caller(rootB)
    await call(["open", "--name", "seam", "--objective", "回退", "--entry", "code-review", "--raw-requirement", "原文"])
    await call(["plan", "--task", "seam", "--packages", JSON.stringify([{ id: "a", writable: ["a/:design"], done: ["a完成"], dependsOn: [] }])])
    const first = await call(["dispatch-plan", "--task", "seam"])
    const firstCard = first.card ?? first
    await call(["decide", "--task", "seam", "--choice", "1", "--decision-id", firstCard.decisionId])
    const decisionsFile = path.join(rootB, ".team-work", "tasks", "seam", "decisions.json")
    const decisions = JSON.parse(await readFile(decisionsFile, "utf8"))
    const accepted = [...decisions.items].reverse().find((item) => item.gateId === "intake-approval" && item.grant === "accept-intake")
    assert.ok(accepted, "存在已确认意图决定")
    delete accepted.intakeSnapshot
    await writeFile(decisionsFile, JSON.stringify(decisions, null, 2))
    const fallback = await call(["intent", "--task", "seam", "--replace", JSON.stringify({ constraints: ["新增约束", "回退约束"] })])
    const fallbackCard = fallback.card ?? fallback
    assertNewIntent(fallbackCard)
    assert.equal(fallbackCard.facts.diff, undefined, "回退卡不带增量 diff")
    assert.equal(fallbackCard.facts.baselineNotice.status, "基准不可核验")
    assert.equal(fallbackCard.binding.baseDecisionId, undefined, "不可核验不再返回可用基准卡号")
    assert.equal(fallbackCard.facts.contract.rawRequirement, "原文")
    assert.deepEqual(fallbackCard.facts.contract.packages[0].writable, [{ path: "a/", output: "方案文档" }])
  } finally {
    await rm(rootB, { recursive: true, force: true })
  }
})

test("Lead 主 Skill 明确原生调用，命令帮助的 tw plan 实际 argv 可直接执行", async () => {
  const skill = await read("skills/team-work-v3/SKILL.md")
  assert.match(skill, /其他命令用原生 `tw`，args 是 CLI 参数字符串数组/)
  assert.match(skill, /DSH 正式波次用原生 `tw-dispatch` 推进/)
  assert.match(skill, /插件自动传当前配置快照，不手拼/)
  const { tw } = await import("../runtime-v3/cli.mjs")
  const help = await tw(["help", "plan"], { projectRoot, userRulesRoot: null })
  const example = help.examples.find(e => e.id === "E-plan")
  assert.ok(example, "真实参数帮助含可执行示例")
  const native = JSON.parse(JSON.stringify({ args: example.args }))
  assert.deepEqual(native.args.slice(0, 2), ["plan", "--task"])
  const packagesRaw = native.args[native.args.indexOf("--packages") + 1]
  const packages = JSON.parse(packagesRaw)
  assert.equal(packages.length, 2)
  for (const item of packages) {
    assert.ok(Array.isArray(item.writable) && item.writable.length > 0)
    assert.ok(Array.isArray(item.done) && item.done.length > 0)
    assert.ok(Array.isArray(item.dependsOn))
  }
  const { makeProject, caller } = await import("./support/v3-fixtures.mjs")
  const isolatedRoot = await makeProject({ workflow: null })
  try {
    const call = caller(isolatedRoot)
    const task = native.args[native.args.indexOf("--task") + 1]
    const opened = await call(["open", "--name", task, "--objective", "示例任务", "--entry", "design", "--raw-requirement", "用户原文"])
    assert.equal(opened.ok, true, JSON.stringify(opened))
    const planned = await call(native.args)
    assert.equal(planned.ok, true, JSON.stringify(planned))
    const persisted = JSON.parse(await readFile(path.join(isolatedRoot, ".team-work", "tasks", task, "packages.json"), "utf8"))
    assert.equal(persisted.items.length, 2)
    for (const { id, writable, done, dependsOn } of packages) {
      const item = persisted.items.find(p => p.id === id)
      assert.deepEqual(item.writable, writable)
      assert.deepEqual(item.done, done)
      assert.deepEqual(item.dependsOn, dependsOn)
    }
  } finally {
    await rm(isolatedRoot, { recursive: true, force: true })
  }
})

test("AGENTS.md preserves core collaboration invariants", async () => {
  const agents = await read("AGENTS.md")
  assert.match(agents, /任意研发阶段创建并介入/)
  assert.match(agents, /非作者 Senior 或 Expert 挑战/)
  assert.match(agents, /只读子派单/)
  assert.match(agents, /不得重新引入[^。\n]*旧版资产/)
  assert.match(agents, /名字寻址/)
  assert.match(agents, /状态从事实源推导/)
  assert.match(agents, /工具调用是唯一检查点/)
})

test("charter documents have valid local links", async () => {
  const inventory = JSON.parse(await read("docs/file-inventory.json"))
  const markdownFiles = inventory.newImplementation.filter((file) => file.endsWith(".md"))
  for (const relativeFile of markdownFiles) {
    const content = await read(relativeFile)
    for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = match[1].replace(/^<|>$/g, "").split("#", 1)[0]
      if (!target || /^(?:https?:|mailto:|file:)/.test(target)) continue
      const resolved = path.resolve(projectRoot, path.dirname(relativeFile), decodeURIComponent(target))
      await assert.doesNotReject(access(resolved), `${relativeFile} links to missing ${target}`)
    }
  }
})

test("成本判据与升档审批已从用户可见文案与 kernel 清理（§9.3 反向断言）", async () => {
  const surfaces = [
    "README.md",
    "skills/team-work-v3/SKILL.md",
    "skills/team-work-v3/references/topology-and-cost.md",
    "skills/team-work-v3/references/scenarios.md",
    "skills/team-work-v3/references/dsh-orchestration.md",
    "skills/team-work-v3/references/rules.md",
    "team-work/rules/lead/README.md",
    "dsh/settings.js",
    "dsh/client/badge.js",
    "dsh/tw-dispatch.js",
  ]
  for (const surface of surfaces) {
    const text = await read(surface)
    assert.doesNotMatch(text, /升档审批|权重倍数|approve-escalation|按失败成本升档|默认 junior|赚便宜|单位成本最低/, surface + " 不得保留旧成本判据或升档审批文案")
  }
  const kernel = await read("policy/kernel.mjs")
  assert.doesNotMatch(kernel, /COST_WEIGHTS|costWeightForTier/, "kernel 死常量已删除")
  for (const surface of ["runtime-v3/cli.mjs", "runtime-v3/waves.mjs", "runtime-v3/derive.mjs", "runtime-v3/store.mjs", "dsh/subagent-session.js"]) {
    const text = await read(surface)
    assert.doesNotMatch(text, /COST_WEIGHTS|costWeightForTier/, surface + " 不得引用已删除的成本常量")
  }
  // 文档与默认策略的数据链说明在位（避免只删不补）。
  const defaultPolicy = JSON.parse(await read("team-work/policies/default.json"))
  assert.deepEqual(defaultPolicy.roles, { owner: "junior", challenger: "senior", expert: "expert" }, "default.json 提供 roles 兜底段")
  const inventory = JSON.parse(await read("docs/file-inventory.json"))
  assert.ok(inventory.newImplementation.includes("docs/dispatch-intent-optimization-plan.md"), "file-inventory 登记本次方案")
  assert.ok(inventory.newImplementation.includes("docs/glm53-eval-findings-fix-plan.md"), "file-inventory 登记 GLM-5.3 修复方案")
  assert.ok(inventory.newImplementation.includes("docs/parallel-package-guidance-plan.md"), "file-inventory 登记已批准的分包方案")
  assert.ok(inventory.newImplementation.includes("docs/lead-reporting-alignment-plan.md"), "file-inventory 登记已批准的汇报方案")
  assert.ok(inventory.newImplementation.includes("docs/prompt-injection-optimization-plan.md"), "file-inventory 登记已批准的提示词与按需帮助重构方案")
})

test("正式派发选档与核心场景预测已从 Skill 清理", async () => {
  const surfaces = [
    "skills/team-work-v3/SKILL.md",
    "skills/team-work-v3/references/topology-and-cost.md",
    "skills/team-work-v3/references/dsh-orchestration.md",
    "skills/team-work-v3/references/scenarios.md",
  ]
  for (const surface of surfaces) {
    const text = await read(surface)
    assert.doesNotMatch(text, /--risk/, surface + " 不得引导 --risk 升档")
    assert.doesNotMatch(text, /tier:senior|tier: "expert"/, surface + " 不得给 tier 选档示例")
    assert.doesNotMatch(text, /核心场景|非核心场景|核心 Expert|核心跨模块|核心重裁|核心技术分歧/, surface + " 不得写核心/非核心场景预测")
    assert.doesNotMatch(text, /需要更强或更弱的模型|按任务类型主动选档|自行调整模型|档位用途/, surface + " 不得引导主动换档")
  }
  // 普通委派、只读助手与精确选模边界保留，不误伤角色名
  const skill = await read("skills/team-work-v3/SKILL.md")
  assert.match(skill, /普通委派、用户指定档位用原生 `subagent`/, "保留用户指定档位的普通委派")
  assert.match(skill, /junior 只读助手/, "保留成员 junior 只读助手")
  const topology = await read("skills/team-work-v3/references/topology-and-cost.md")
  assert.match(topology, /普通选档委派、只读助手和 `@` 候选使用原生工具/, "保留普通选档委派与只读助手")
  const dsh = await read("skills/team-work-v3/references/dsh-orchestration.md")
  assert.match(dsh, /`@junior` \/ `@senior` \/ `@expert`/, "保留用户点名档位入口")
  assert.match(dsh, /list_subagent_models/, "保留精确选模查询")
  assert.doesNotMatch(dsh, /主动选档/, "不再把正式派发选档写成 Lead 主动动作")
})
