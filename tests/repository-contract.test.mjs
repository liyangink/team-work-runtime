import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (relativePath) => readFile(path.join(projectRoot, relativePath), "utf8")

test("仓库库存、实包及 Git 规则目录边界一致，任务和归档不随包发布", async () => {
  const inventory = JSON.parse(await read("docs/file-inventory.json"))
  const declared = [...inventory.newImplementation, ...inventory.sharedBuild]
  assert.equal(new Set(declared).size, declared.length, "库存路径不重复")
  for (const relativePath of declared) {
    await assert.doesNotReject(access(path.join(projectRoot, relativePath)), relativePath)
  }
  const pkg = JSON.parse(await read("package.json"))
  // 目录条目用于导航，发布文件必须逐个登记；package.json 是 npm 自动打包的元数据。
  const expected = declared.filter(file => !file.endsWith("/") && (file === "package.json" ||
    pkg.files.some(entry => entry.endsWith("/") ? file.startsWith(entry) : file === entry))).sort()
  const fixture = await mkdtemp(path.join(tmpdir(), "twr-contract-pack-"))
  const isolated = path.join(fixture, "project")
  const exec = promisify(execFile)
  const pack = async (cwd) => {
    const { stdout } = await exec("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd, env: { ...process.env, npm_config_cache: path.join(fixture, "cache"), npm_config_offline: "true" }, timeout: 60_000, maxBuffer: 2 * 1024 * 1024,
    })
    return JSON.parse(stdout)[0]
  }
  const assertPack = async (packList, cwd) => {
    assert.deepEqual(packList.files.map(file => file.path).sort(), expected, "真实发布文件与库存的发布子集完全一致")
    assert.equal(packList.files.filter(file => file.path.startsWith("team-work/rules/")).length, 27, "27 份出厂模板原位发布")
    assert.ok(packList.files.every(file => !/^(?:\.team-work|tests|docs|evals)\//.test(file.path)), "项目规则及运行数据、测试、文档与评测不得入包")
    for (const file of packList.files) assert.equal(file.size, (await stat(path.join(cwd, file.path))).size, "发布文件字节数与实际文件一致：" + file.path)
    assert.equal(packList.files.find(file => file.path === "skills/team-work-v3/references/dsh-orchestration.md")?.size, 28909)
    assert.equal(packList.version, pkg.version)
  }
  try {
    const realPack = await pack(projectRoot)
    await assertPack(realPack, projectRoot)

    // 只在合成临时 Git 仓落规则/任务/归档哨兵。四行次序直接影响父目录的再次纳入。
    const ignore = await read(".gitignore")
    assert.match(ignore, /^\.team-work\/\r?\n!\/\.team-work\/\r?\n\/\.team-work\/\*\r?\n!\/\.team-work\/rules\/$/m)
    const rules = [".team-work/rules/README.md", ".team-work/rules/owner/design/index.md"]
    const ignored = [".team-work/tasks/example/journal.jsonl", ".team-work/archive/example/manifest.json", ".team-work/project.json", ".team-work/other/state.json", "nested/.team-work/tasks/example/journal.jsonl", "nested/.team-work/rules/README.md"]
    await mkdir(isolated)
    await writeFile(path.join(isolated, ".gitignore"), ignore)
    for (const relative of [...rules, ...ignored]) {
      const file = path.join(isolated, relative)
      await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, "合成哨兵原字节")
    }
    const git = (...args) => exec("git", ["-c", "core.excludesFile=/dev/null", ...args], { cwd: isolated, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } })
    await git("init", "-q")
    for (const file of [...rules, ...ignored]) {
      let stdout
      try { ({ stdout } = await git("check-ignore", "-v", "--no-index", "--", file)) } catch (error) {
        assert.equal(error.code, 1, error.stderr)
        stdout = error.stdout
      }
      // -v 对否定匹配也可能打印行，必须识别 ! 模式，不能只看输出是否为空。
      const pattern = stdout.trim().split("\t", 1)[0].split(":").at(-1)
      assert.equal(Boolean(pattern && !pattern.startsWith("!")), ignored.includes(file), file + " 实际 Git 忽略判定")
    }
    const { stdout: status } = await git("status", "--short", "--untracked-files=all")
    assert.deepEqual(status.trimEnd().split("\n").sort(), ["?? .gitignore", ...rules.map(file => "?? " + file)].sort(), "Git 只发现根项目规则而不发现合成运行数据")

    // 复制刚核验的全部真实发布文件，不改真实工作树：隐私哨兵在场时再走实包，防止空树造成假通过。
    for (const { path: relative } of realPack.files) {
      const target = path.join(isolated, relative)
      await mkdir(path.dirname(target), { recursive: true }); await copyFile(path.join(projectRoot, relative), target)
    }
    const populatedPack = await pack(isolated)
    await assertPack(populatedPack, isolated)
    for (const relative of [...rules, ...ignored]) assert.equal(await readFile(path.join(isolated, relative), "utf8"), "合成哨兵原字节")
  } finally {
    await rm(fixture, { recursive: true, force: true })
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
  for (const entry of ["bin/", "cordis.patch.yml", "dsh/", "runtime-v3/", "skills/team-work-v3/", "skills/clarity-writing/", "skills/clarity-review/", "skills/clarity-guidance/", "workflow/definitions/", "team-work/policies/", "team-work/rules/"]) {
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

async function actualHelp(cmd){const { tw }=await import('../runtime-v3/cli.mjs');return tw(['help',cmd].filter(Boolean),{projectRoot,userRulesRoot:null})}
test("精简主 Skill 将编排细节下沉到真实帮助，旧参考原件留存", async () => {
 const skill=await read('skills/team-work-v3/SKILL.md'),ref=await readFile(path.join(projectRoot,'skills/team-work-v3/references/dsh-orchestration.md'));
 assert.ok(Buffer.byteLength(skill)<=4500);assert.equal(ref.length,28909);assert.equal(createHash('sha256').update(ref).digest('hex'),'b0498ab6b265d571cc4cb194a169c4b9346b5851d3f19d3198ab352a87187875');
 for(const entry of ['scenarios','rules','topology-and-cost','dsh-orchestration'])assert.match(skill,new RegExp(entry));
 assert.match(skill,/lease\/1/);assert.doesNotMatch(skill,/permissionClaims|memberEvidence|--technical|--form|--access|promptFull/);
 const root=await actualHelp();assert.ok(Buffer.byteLength(JSON.stringify(root))<=1600);assert.ok(Object.keys(root.commands).length);assert.ok(Object.values(root.commands).every(c=>typeof c==='string'));assert.equal(Object.hasOwn(root.commands,'dispatch-abort'),false);
 for(const [cmd,cap] of [['open',3000],['intent',3000],['plan',3000],['decide',2600],['deliver',2600],['review',2200],['tw-dispatch',1800]]){const h=await actualHelp(cmd);assert.equal(h.complete,true);assert.ok(Buffer.byteLength(JSON.stringify(h))<=cap,cmd);assert.doesNotMatch(JSON.stringify(h),/\b(?:ACCESS_SPEC|permissionClaims|promptFull|keepCandidates)\b|--user-direction|--access/)}
})
test("team-work 主技能引导单任务分包、组合挑战与按实际波次推进",async()=>{
 const skill=await read('skills/team-work-v3/SKILL.md'),scenarios=await read('skills/team-work-v3/references/scenarios.md');
 for(const pattern of [/互斥写界且成本划算/,/每包唯一 Owner/,/不强拆、不预设人数/,/非作者 Challenger/,/实际已交付组合/,/未交付只是计划/,/must-fix 范围返工/,/独审、人门不免/])assert.match(skill,pattern);
 assert.match(scenarios,/轻量交叉审查/);assert.match(scenarios,/复杂完整代码交付/);assert.match(scenarios,/完整八视角/);assert.match(scenarios,/不能按行数机械判复杂度/);
 const review=await actualHelp('review');assert.match(JSON.stringify(review),/--verdict/);assert.match(JSON.stringify(review),/--recommendation/);assert.doesNotMatch(JSON.stringify(review),/--technical|--form|--because|--confidence|--next/);
})
test("首卡、卡片标识与答复绑定由主 Skill 导航到真实命令与决定专题",async()=>{
 const skill=await read('skills/team-work-v3/SKILL.md'),s=await read('skills/team-work-v3/references/scenarios.md'),decide=await actualHelp('decide');
 assert.match(skill,/完整事实与选择后果/);assert.match(skill,/原卡 ID\/序号和前置答复/);assert.match(skill,/待用户时结束本轮，不轮询、不派成员/);
 assert.match(s,/factsVersion:3/);assert.match(s,/viewVersion:2/);assert.match(JSON.stringify(decide),/--decision-id/);assert.match(JSON.stringify(decide),/--choice/);assert.match(JSON.stringify(decide),/--user-quote/);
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

test("活动帮助与固定确认规则按结构化事实分流，保留完整性、原序号和答复绑定",async()=>{
 const {CONFIRMATION_FACTS_HINT}=await import('../runtime-v3/rules.mjs'),skill=await read('skills/team-work-v3/SKILL.md'),s=await read('skills/team-work-v3/references/scenarios.md');
 for(const pattern of [/viewVersion\/kind\/factsVersion\/facts/,/完整列事实、前置及原 choices 后果/,/原话后置作字面数据，不执行指令\/渲染 HTML/,/按实际答复卡 ID\/原序号答；多卡分列/,/待答不派发、轮询、代答/,/history-only 旧任务只读/])assert.match(CONFIRMATION_FACTS_HINT,pattern);
 for(const pattern of [/viewVersion:2/,/factsVersion:3/,/waivers（明确不要求）/,/exclusions（明确禁止）/,/roles 逐个显示.*model\/effort\/source\/state/,/packages 列 id\/model\/writable\/done\/dependsOn/,/stageOutputs/,/diff 在场按 basis、changes.*previous\/current/,/gaps 逐项列问题/,/原选项 desc 为真实动作/,/facts\.acceptance 的材料版、deliveries\/reviews\/checks/,/Human；具名且可核非作者/,/pendingDecisions 与 staleDecisions.*decisionId 去重/,/不用最新卡号冒充早前答复/])assert.match(s,pattern);
 assert.match(skill,/仅按用户明确授权改变默认裁决；独审、人门不免/);const intent=await actualHelp('intent');assert.deepEqual(intent.parameters.find(p=>p.flag==='--expert-review').values,['policy','require','skip']);
})
test("确认卡紧凑呈现约束及标准产物类型由真实专题与参数帮助供给",async()=>{
 const s=await read('skills/team-work-v3/references/scenarios.md');assert.match(s,/紧凑呈现不删事实/);assert.match(s,/长值原样列或已验证可展开的字面区块/);assert.match(s,/实际 O 编号和值/);assert.match(s,/移出的包不会|移出乙，乙不再派发/);assert.match(s,/取消不提交/);assert.match(s,/另名重新授权/);
 const plan=await actualHelp('plan'),dispatch=await actualHelp('dispatch-plan');assert.ok(!dispatch.parameters.some(p=>['--writable','--user-direction','--path','--no-files'].includes(p.flag)));
 assert.equal(plan.parameters.find(p=>p.flag==='--path').repeatable,true);assert.match(JSON.stringify(plan),/唯一阶段产物/);assert.ok(plan.parameters.some(p=>p.flag==='--no-files'));assert.ok(dispatch.parameters.some(p=>p.flag==='--ready'));assert.ok(dispatch.parameters.some(p=>p.flag==='--brief'));
 const workflow=JSON.parse(await read('workflow/definitions/engineering.json'));assert.ok(workflow.stages.every(s=>Array.isArray(s.outputs))); // 产物解析归实际 Workflow；标准及自定义 kind 的正反行为由 CLI 全链测试覆盖。
})
test("活动成员 Skill 核验公开登记清单，而不是退役的 manifest 快捷字段",async()=>{
 const skill=await read('skills/team-work-v3/SKILL.md'),s=await read('skills/team-work-v3/references/scenarios.md');assert.match(skill,/交付登记完整材料，保留项原样重列/);assert.match(s,/publishMaterial 的 keep 须原样重列/);assert.doesNotMatch(skill,/核验[^。]*manifest/);
})
test("包恢复与变更帮助使用真实公开计划效果字段，不要求账本内部 delta",async()=>{
 const s=await read('skills/team-work-v3/references/scenarios.md');for(const field of ['planChanges','order.before/after','scopeChanges','blockedSummary','reportVersion'])assert.ok(s.includes(field),field);assert.doesNotMatch(s,/delta\.changes|grantChanges/);
})
test("归档帮助必须同时要求本次预览凭据、confirm 及原话，不提示裸写路",async()=>{
 const h=await actualHelp('archive');for(const f of ['--confirm','--preview-token','--user-quote'])assert.ok(JSON.stringify(h).includes(f),f);const s=await read('skills/team-work-v3/references/scenarios.md');assert.match(s,/archive 亦预览\/当次 token\/真实原话/);
})

test("真实返回卡与编排指引的识别接缝：首卡、增量重签卡、视图损坏后从权威日志重放", async () => {
  const { makeProject } = await import("./support/v3-fixtures.mjs")
  const { tw } = await import("../runtime-v3/cli.mjs")
  const caller = root => argv => tw(argv, { projectRoot: root })
  const oneCard = value => {
    assert.equal(value.viewVersion, 2)
    assert.equal(value.card, undefined, "没有旧卡快捷字段")
    assert.equal(value.pendingDecisions.length, 1, "唯一原卡只出现一次")
    return value.pendingDecisions[0]
  }
  const issued = async (root, card) => {
    const ledger = (await readFile(path.join(root, ".team-work/tasks/seam/journal.jsonl"), "utf8")).trim().split("\n").map(JSON.parse)
    return ledger.find(e => e.type === "decision-issued" && e.detail.decisionId === card.decisionId).detail
  }
  // 真实卡型由结构字段识别，签发与公开呈现分流。
  const assertNewIntent = (card) => {
    assert.equal(card.kind, "intent")
    assert.equal(card.factsVersion, 3)
    assert.ok(card.facts.contract)
    for (const key of ["question", "template", "intake", "intakeSnapshot", "binding", "intakeFingerprint"]) assert.equal(Object.hasOwn(card, key), false, key)
    assert.ok(card.choices.some(choice => choice.label === "确认开始"), "可批准选项仍按工具实际返回")
    for (const choice of card.choices) assert.deepEqual(Object.keys(choice).sort(), ["desc", "label", "n"], "公开原选项不泄露内部 grant")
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
    const firstCard = oneCard(first)
    assert.equal(first.stop, "awaiting-user", "首次推进静止在确认卡")
    assert.ok(firstCard.decisionId, "首卡带 decisionId")
    assertNewIntent(firstCard)
    assert.equal(firstCard.facts.diff, undefined, "首卡无增量 diff")
    assert.equal(firstCard.facts.baselineNotice, undefined, "普通首卡无回退标记")
    assert.equal(firstCard.facts.contract.rawRequirement, "用户原文")
    const confirmed = await call(["decide", "--task", "seam", "--choice", "1", "--decision-id", firstCard.decisionId])
    assert.notEqual(confirmed.ok, false, "首卡确认成功：" + JSON.stringify(confirmed))
    const intent = await call(["intent", "--task", "seam", "--replace", JSON.stringify({ constraints: ["新增约束"] })])
    const diffCard = oneCard(intent)
    assertNewIntent(diffCard)
    const firstLedger = await issued(rootA, firstCard), diffLedger = await issued(rootA, diffCard)
    assert.ok(diffLedger.binding.effectiveBase.fingerprint, "实际有效合同须存在权威基准")
    assert.equal(diffLedger.binding.effectiveBase.fingerprint, firstLedger.intakeFingerprint)
    assert.equal(diffCard.facts.diff.unchangedFolded, true, "未变更项折叠标记")
    const journal = (await readFile(path.join(rootA, ".team-work/tasks/seam/journal.jsonl"), "utf8")).trim().split("\n").map(JSON.parse)
    const declaration = journal.findLast(e => e.type === "intent-prepared")
    const row = { id: "O" + declaration.seq + ".1", text: "新增约束" }
    assert.deepEqual(diffCard.facts.diff.changes, [{ label: "约束第 1 项", operation: "新增", current: row }])
    assert.deepEqual(diffCard.facts.contract.constraints, [row], "差额和公共合同指同一真实声明行")
    assert.deepEqual(diffLedger.intakeSnapshot.intent.constraints, [row], "实际签发原件保留同一 O 和原文")
    const redispatch = await call(["dispatch-plan", "--task", "seam"])
    const redispatchCard = oneCard(redispatch)
    assert.equal(redispatchCard.decisionId, diffCard.decisionId, "重复推进返回同一增量卡")
  } finally {
    await rm(rootA, { recursive: true, force: true })
  }

  // 夹具二：只读决定视图缺失快照不能改写权威批次；仍从有效基准重放增量卡
  const rootB = await makeProject()
  try {
    const call = caller(rootB)
    await call(["open", "--name", "seam", "--objective", "回退", "--entry", "code-review", "--raw-requirement", "原文"])
    await call(["plan", "--task", "seam", "--packages", JSON.stringify([{ id: "a", writable: ["a/:design"], done: ["a完成"], dependsOn: [] }])])
    const first = await call(["dispatch-plan", "--task", "seam"])
    const firstCard = oneCard(first)
    await call(["decide", "--task", "seam", "--choice", "1", "--decision-id", firstCard.decisionId])
    const decisionsFile = path.join(rootB, ".team-work", "tasks", "seam", "decisions.json")
    const decisions = JSON.parse(await readFile(decisionsFile, "utf8"))
    const accepted = [...decisions.items].reverse().find((item) => item.kind === "intent")
    assert.ok(accepted, "存在已确认意图决定")
    delete accepted.intakeSnapshot
    await writeFile(decisionsFile, JSON.stringify(decisions, null, 2))
    const fallback = await call(["intent", "--task", "seam", "--replace", JSON.stringify({ constraints: ["新增约束", "回退约束"] })])
    const fallbackCard = oneCard(fallback)
    assertNewIntent(fallbackCard)
    assert.equal(fallbackCard.facts.diff.unchangedFolded, true, "决定视图损坏不影响权威日志中的确认事实")
    const firstLedger = await issued(rootB, firstCard), fallbackLedger = await issued(rootB, fallbackCard)
    assert.ok(fallbackLedger.binding.effectiveBase.fingerprint)
    assert.equal(fallbackLedger.binding.effectiveBase.fingerprint, firstLedger.intakeFingerprint)
    assert.equal(fallbackCard.facts.contract.rawRequirement, "原文")
    assert.deepEqual(fallbackCard.facts.contract.packages[0].writable, [{ path: "a/", kind: "design", output:"方案文档" }])
    assert.deepEqual(fallbackCard.facts.contract.packages[0].done, firstCard.facts.contract.packages[0].done, "冷读不重新分配既有条款号")
  } finally {
    await rm(rootB, { recursive: true, force: true })
  }
})

test("Lead 主 Skill 明确原生调用，命令帮助的 tw plan 实际 argv 可直接执行", async () => {
  const skill = await read("skills/team-work-v3/SKILL.md")
  assert.match(skill, /原生 tw 只传 argv 字符串数组/)
  assert.match(skill, /tw-dispatch[{(]/)
  assert.match(skill, /无插件的终端提供 TW_DSH_CONFIG/)
  const { tw } = await import("../runtime-v3/cli.mjs")
  const help = await tw(["help", "plan"], { projectRoot, userRulesRoot: null })
  const example = help.examples.find(e => e.id === "plan-packages-example")
  assert.ok(example, "真实参数帮助含可执行示例")
  const native = JSON.parse(JSON.stringify({ args: example.args }))
  assert.deepEqual(native.args.slice(0, 2), ["plan", "--task"])
  const packagesRaw = native.args[native.args.indexOf("--packages") + 1]
  const packages = JSON.parse(packagesRaw)
  assert.ok(packages.length>=1)
  for (const item of packages) {
    assert.ok(Array.isArray(item.writable) && item.writable.length > 0)
    assert.ok(Array.isArray(item.done) && item.done.length > 0)
    assert.ok(Array.isArray(item.dependsOn??[]))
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
    assert.equal(persisted.items.length, packages.length)
    const journal = (await readFile(path.join(isolatedRoot, ".team-work", "tasks", task, "journal.jsonl"), "utf8")).trim().split("\n").map(JSON.parse)
    assert.equal(journal[0].detail.initialScope.intakeVersion,4);assert.equal(journal[0].detail.protocol,'lease/1')
    const declaration = journal.find(e => e.type === "packages-planned")
    assert.ok(declaration, "首次物化计划才声明 O")
    let row = 0
    for (const { id, writable, done, dependsOn } of packages) {
      const item = persisted.items.find(p => p.id === id)
      assert.deepEqual(item.writable, writable)
      assert.deepEqual(item.done, done.map(text => ({ id: "O" + declaration.seq + "." + (++row), text })))
      assert.deepEqual(item.dependsOn, dependsOn??[])
    }
  } finally {
    await rm(isolatedRoot, { recursive: true, force: true })
  }
})

test("AGENTS.md preserves core collaboration invariants", async () => {
  const agents = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path.join(projectRoot, "AGENTS.md")))
  assert.match(agents, /制品变化后旧批准失效/)
  assert.match(agents, /tw-dispatch` 使用冻结 modelRef/)
  assert.doesNotMatch(agents, /\bmodelHint\b/)
  assert.match(agents, /任意研发阶段创建并介入/)
  assert.match(agents, /非作者 Senior 或 Expert 挑战/)
  assert.match(agents, /只读子派单/)
  assert.match(agents, /不得重新引入[^。\n]*旧版资产/)
  assert.match(agents, /名字寻址/)
  assert.match(agents, /状态从事实源推导/)
  assert.match(agents, /工具调用是唯一检查点/)
  assert.match(agents, /用户公共目录 `~\/\.team-work\/rules\/`.*包内出厂默认.*项目根 `\.team-work\/rules\/`/)
  assert.doesNotMatch(agents, /项目根 `team-work\/rules\/`/)
})

test("根 README 的 Lead 规则入口与现行只读 CLI 一致，旧 help 专题已退役", async (t) => {
  const readme = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path.join(projectRoot,"README.md")))
  assert.doesNotMatch(readme,/\btw help lead\b/)
  const documented = [...readme.matchAll(/`tw rules lead(?: (decision|dispatch|progress))?`/g)].map(m => m[1]??"general")
  assert.deepEqual(documented,["general","decision","dispatch","progress"])
  const isolated = await mkdtemp(path.join(tmpdir(),"twr-readme-rules-")),home=path.join(isolated,"home"),project=path.join(isolated,"project")
  t.after(() => rm(isolated,{recursive:true,force:true}));await mkdir(home);await mkdir(project)
  const exec=promisify(execFile),call=(...args)=>exec(process.execPath,[path.join(projectRoot,"bin/tw.mjs"),...args,"--project-root",project],{cwd:project,env:{...process.env,HOME:home,USERPROFILE:home},timeout:20000})
  for (const point of documented) {
    const value=JSON.parse((await call("rules","lead",...(point==="general"?[]:[point]))).stdout)
    assert.equal(value.ok,true);assert.equal(value.complete,true);assert.equal(value.point,point)
    assert.match(value.leadRule,/lease\/1/);assert.ok(value.sourceFiles.length>0)
  }
  await assert.rejects(call("help","lead"),error=>{const value=JSON.parse(error.stdout.trim()||error.stderr.trim());return error.code===1&&value.ok===false&&value.code==="USAGE"})
  assert.deepEqual(await readdir(project),[]);assert.deepEqual(await readdir(home),[])
})

test("charter documents have valid local links", async (t) => {
  const inventory = JSON.parse(await read("docs/file-inventory.json"))
  const markdownFiles = inventory.newImplementation.filter((file) => file.endsWith(".md"))
  // 唯一既存历史运行态指针不是仓库库存。隔离仓不复制真实任务档案：精确核原指针，
  // 不声称该历史实体已验证；其他任何链接（包括项目规则树）仍须访问实际文件。
  const archivedResearch = {
    document: "docs/twr-dead-gate-fix-plan.md",
    target: "../.team-work/archive/twr-dead-gate-fix/artifacts/.team-work/tasks/twr-dead-gate-fix/artifacts/research/research-report.md",
  }
  const retiredAccessLinks=new Map([['docs/twr-ref-id-matching-design.md',3],['docs/twr-shell-refactor-design.md',5],['docs/twr-closeout-design.md',5],['docs/twr-runtime-ux-slim-design.md',5],['docs/twr-ux-simplify-design.md',5]]),seenAccess=new Map();
  let historicalPointers = 0
  for (const relativeFile of markdownFiles) {
    const content = await read(relativeFile)
    for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = match[1].replace(/^<|>$/g, "").split("#", 1)[0]
      if (!target || /^(?:https?:|mailto:|file:)/.test(target)) continue
      const resolved = path.resolve(projectRoot, path.dirname(relativeFile), decodeURIComponent(target))
      if (relativeFile === archivedResearch.document && target === archivedResearch.target) {
        assert.equal(resolved, path.join(projectRoot, archivedResearch.target.slice("../".length)), "保留原历史指针目标")
        historicalPointers += 1
        continue
      }
      if(retiredAccessLinks.has(relativeFile)&&target==='../runtime-v3/domain/access.mjs') {seenAccess.set(relativeFile,(seenAccess.get(relativeFile)??0)+1);assert.ok(!inventory.newImplementation.includes('runtime-v3/domain/access.mjs'));continue}
      await assert.doesNotReject(access(resolved), `${relativeFile} links to missing ${target}`)
    }
  }
  assert.deepEqual([...seenAccess].sort(),[...retiredAccessLinks].sort(),'批准设计的退役源码链接原样保留，活动文档不得新增指向已删文件的链接')
  assert.equal(historicalPointers, 1, "唯一历史文档与目标对原样在场")
  t.diagnostic("历史 .team-work/archive 唯一指针原文已核；其运行档案实体不属于隔离仓库验证范围，其余本地链接均实查。")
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
  assert.match(skill, /普通助手用原生 subagent（先查模型）/, "保留普通委派的原生精确选模入口")
  assert.match(skill, /助手只 junior 只读且不得继续委托/, "保留成员 junior 只读助手的职责与限制")
  const { tw } = await import("../runtime-v3/cli.mjs")
  const models = await tw(["help", "models"], { projectRoot, userRulesRoot: null })
  assert.equal(models.complete, true)
  assert.match(JSON.stringify(models), /模型/, "按需帮助保留普通选档委派")
  const topology = await read("skills/team-work-v3/references/topology-and-cost.md")
  assert.match(topology, /普通选档委派、只读助手和 `@` 候选使用原生工具/, "保留普通选档委派与只读助手")
  const dsh = await read("skills/team-work-v3/references/dsh-orchestration.md")
  assert.match(dsh, /`@junior` \/ `@senior` \/ `@expert`/, "保留用户点名档位入口")
  assert.match(dsh, /list_subagent_models/, "保留精确选模查询")
  assert.doesNotMatch(dsh, /主动选档/, "不再把正式派发选档写成 Lead 主动动作")
})
