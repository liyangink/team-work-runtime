// L0/L1/专题与精简 Skill 接缝：用隔离资源走真实入口，不读取真实用户规则或旧编排正文。
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { tw } from "../runtime-v3/cli.mjs"
import { HELP_TOPICS, KNOWN_COMMANDS, SHARED_KEYS, DECISION_TOPIC_KEYS, DISPATCH_TOPIC_KEYS, NATIVE_PARAMETER_KEYS } from "../runtime-v3/help/contract.mjs"
import { HELP_GROUPS, loadHelpGroup, nativeDescription } from "../runtime-v3/help/content.mjs"
import { renderFailure } from "../runtime-v3/help/errors.mjs"
import { decisionTableText, systemPromptSection } from "../dsh/settings.js"
import { twToolDefinition } from "../dsh/tw-tool.js"
import { twDispatchDefinition } from "../dsh/tw-dispatch.js"
import { CONFIRMATION_FACTS_HINT } from "../runtime-v3/rules.mjs"

const repo = fileURLToPath(new URL("../", import.meta.url))
const bytes = (value) => Buffer.byteLength(JSON.stringify(value), "utf8")
const idle = /待答本任务不调查、不派发、不轮询、不代答.*仅新的相关用户输入恢复/
const rulePaths = [
  "team-work/rules/lead/README.md",
  ...["decision", "dispatch", "progress"].map(point => "team-work/rules/lead/" + point + "/index.md"),
  "skills/clarity-guidance/output-standard.md", "skills/clarity-review/references/review-rules.md",
]

async function temp(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "twr-help-dsh-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function fixture(t, { rules = false } = {}) {
  const root = await temp(t), packageRoot = path.join(root, "package"), projectRoot = path.join(root, "project"), userRulesRoot = path.join(root, "user-rules")
  const staticPaths = HELP_GROUPS.map(group => "runtime-v3/help/" + group + ".json")
  await mkdir(projectRoot, { recursive: true })
  for (const relative of [...staticPaths, ...(rules ? rulePaths : [])]) {
    const target = path.join(packageRoot, relative)
    await mkdir(path.dirname(target), { recursive: true })
    await copyFile(path.join(repo, relative), target)
  }
  const staticReads = [], ruleReads = [], dirReads = []
  const forbiddenRead = (file) => /(?:^|[\\/])team-work-v3[\\/]references(?:[\\/]|$)/.test(file)
  const options = {
    projectRoot, packageRoot, userRulesRoot,
    readStaticFn(file, encoding) {
      staticReads.push(file)
      assert.ok(staticPaths.some(relative => file === path.join(packageRoot, relative)), "静态帮助只读固定 JSON：" + file)
      return readFileSync(file, encoding)
    },
    readFileFn(file, encoding) {
      ruleReads.push(file)
      assert.ok(!forbiddenRead(file) && file.startsWith(root + path.sep), "不读旧 Reference 或真实用户目录")
      return readFile(file, encoding)
    },
    readdirFn(dir, ...args) {
      dirReads.push(dir)
      assert.ok(!forbiddenRead(dir) && dir.startsWith(root + path.sep), "规则探查限于隔离根")
      return readdir(dir, ...args)
    },
  }
  return { root, packageRoot, projectRoot, userRulesRoot, options, staticReads, ruleReads, dirReads }
}

test("总览及派发主题在无旧参考、规则和配置的隔离包完整可读；不探查规则或写项目", async t => {
  const f = await fixture(t)
  const overview = await tw(["help"], f.options)
  assert.equal(overview.ok, true)
  assert.equal(overview.complete, true, JSON.stringify(overview.diagnostics))
  assert.deepEqual([...Object.keys(overview.commands),...overview.operations.commands].sort(), [...KNOWN_COMMANDS].sort())
  assert.equal(Object.keys(overview.commands).length+overview.operations.commands.length,21)
  assert.equal(overview.leadGeneralRules, undefined, "总览不加载通用规则")
  assert.equal(overview.leadGeneralRulesSources, undefined)
  assert.match(overview.notes.join("\n"), /tw help lead/)
  assert.match(overview.topics.join("\n"), /tw help tw-dispatch.*tw help lead.*tw help clarity/)
  for (const args of [["-h"], ["--help"], ["help", "-h"], ["help", "--help"]]) assert.deepEqual(await tw(args, f.options), overview)

  const dispatch = await tw(["help", "tw-dispatch"], f.options)
  assert.equal(dispatch.ok, true)
  assert.equal(dispatch.complete, true, JSON.stringify(dispatch.diagnostics))
  assert.equal(dispatch.packageReference, undefined, "不反吐旧 28.9 KB 参考")
  assert.deepEqual(Object.keys(dispatch.sections).sort(), [...DISPATCH_TOPIC_KEYS].sort())
  assert.deepEqual(dispatch.parameters.map(p=>p.name),["task","note"])
  assert.match(dispatch.sections["T-dispatch-3"], /dispatched.*stop:wait-inflight.*inflight/)
  assert.match(dispatch.sections["T-dispatch-4"], /不调查.*不派发.*不轮询.*不代答.*仅新的相关用户输入恢复/)
  assert.match(dispatch.sections["T-dispatch-4"], /plan --resolve-blocked\/--blocked-ref.*明确指定/)
  assert.match(dispatch.sections["T-dispatch-8"], /全已报告.*重新推进.*不重投/)
  assert.match(dispatch.sections["T-dispatch-9"], /receiptVerified:true.*ok:true.*sessionId/)
  assert.match(dispatch.sections["T-dispatch-11"], /未登记首派.*aborted:true.*无需 retire.*不能这样结清/)
  assert.match(dispatch.sections["T-dispatch-12"], /不保证跨崩溃恰好一次/)
  assert.ok(f.staticReads.length > 0)
  assert.deepEqual(f.ruleReads, [], "总览和静态派发主题零异步资源读取")
  assert.deepEqual(f.dirReads, [], "总览和静态派发主题零目录探查")
  assert.deepEqual(await readdir(f.projectRoot), [], "帮助不创建任务或文件")
  assert.ok(bytes(overview) <= 5 * 1024, "总览应显著小于旧 13,248 B")
  assert.ok(bytes(dispatch) <= 8 * 1024, "不削安全边界的派发专题预算")
  t.diagnostic("紧凑 JSON：总览 " + bytes(overview) + " B，派发专题 " + bytes(dispatch) + " B")
})

test("七专题与共享 P-* 组装完整，六个规则主题只反吐真实来源和一次正文", async t => {
  const f = await fixture(t, { rules: true })
  const resource = loadHelpGroup("topics", f.options)
  assert.equal(resource.complete, true)
  assert.deepEqual(Object.keys(resource.data.shared).sort(), [...SHARED_KEYS].sort())
  assert.deepEqual(Object.keys(resource.data.topics).sort(), Object.keys(HELP_TOPICS).sort())
  const retired = []
  if (/旧任务\s*trim/.test(resource.data.shared["P-answer"])) retired.push("P-answer：旧任务不得写 gap 答复")
  for (const topic of Object.keys(HELP_TOPICS).filter(name => name !== "tw-dispatch")) {
    const card = await tw(["help", ...topic.split(" ")], f.options)
    assert.equal(card.ok, true, topic)
    assert.equal(card.complete, true, topic + " " + JSON.stringify(card.diagnostics))
    assert.equal(card.packageReference, undefined)
    assert.equal(card.examples.length, 1, topic + " 有实际 argv 例")
    assert.deepEqual(await tw(card.examples[0].args, f.options), card, topic + " 例子可执行")
    if (topic === "lead") {
      assert.ok(card.leadGeneralRules.includes("Lead"))
      assert.deepEqual(card.leadGeneralRulesSources, ["package"])
      assert.ok(card.sourceFiles.some(source => source.layer === "package" && source.status === "loaded"))
    } else if (topic === "lead decision") {
      assert.deepEqual(Object.keys(card.sections).sort(), ["confirmation", "review"])
      assert.ok(card.sections.confirmation.length > 0 && card.sections.review.length > 0)
      assert.equal(card.confirmationFactsHint, CONFIRMATION_FACTS_HINT)
      assert.equal(card.rules, undefined)
      assert.equal(card.text, undefined)
      assert.deepEqual(Object.keys(card.navigation).sort(), [...DECISION_TOPIC_KEYS].sort())
      assert.match(card.navigation.K5, /旧摘要不可核验.*原先无文件.*不拿当前磁盘冒充旧摘要/)
      // 恢复现在只有一张资源卡：准备不解阻，确认同批更新点名资源及目标；不得依赖退役的候选意图卡。
      const recovery = card.navigation.K6
      if (!/(?:单卡|单张|一张)/.test(recovery) || !/确认.*(?:同批|原子)/.test(recovery) || !/(?:仅|只)解除.*目标/.test(recovery) || !/取消.*不(?:提交|生效|解除|改变)/.test(recovery) || /recoveryAuthorization|candidatePlan|候选确认只授权绑定/.test(recovery)) retired.push("K6：恢复须单卡确认、点名资源同批生效并仅解目标，取消无效果")
      assert.match(card.navigation.K7, /pendingDecisions\/staleDecisions.*按 ID 去重.*前置阻碍/)
      assert.match(card.navigation.K8, /不默认第1项或队首.*实际展示卡 ID\/原序号.*不能拿最新 ID 替旧答/)
      const historical = card.navigation.K9
      if (!/(?:旧任务|history-only).*只读/.test(historical) || !/(?:另名|另开|不同名称).*重新授权/.test(historical) || /按旧模式|template\.version:1/.test(historical)) retired.push("K9：旧任务仅查历史、另名开单重新授权，不答旧卡")
      assert.match(historical, /坏新卡不降级/, "未知或损坏的新事实不可降级为旧协议")
    } else if (topic.startsWith("lead ")) {
      assert.ok(card.text.length > 0)
      assert.equal(card.rules, undefined)
      assert.ok(card.sourceFiles.some(source => source.layer === "package"))
    } else {
      assert.equal(card.sections.length, topic === "clarity review" ? 2 : 1)
      assert.equal(card.sources.length, card.sections.length)
      assert.equal(card.text, undefined)
      for (const section of card.sections) {
        assert.ok(section.text.length > 0)
        assert.equal(section.formatted, undefined, "不重复返回 formatted 正文")
        assert.ok(card.sources.includes(section.source))
      }
    }
  }
  assert.ok(f.ruleReads.length > 0, "规则主题确实读取规则而非静态复写")
  assert.ok(f.ruleReads.every(file => rulePaths.some(relative => file === path.join(f.packageRoot, relative) ||
    (relative.startsWith("team-work/rules/") && [path.join(f.userRulesRoot, relative.slice("team-work/rules/".length)), path.join(f.projectRoot, "." + relative)].includes(file)))))
  assert.deepEqual(await readdir(f.projectRoot), [])
  assert.deepEqual(retired, [], "活动帮助仍含已退役的双卡/旧写入口")
})

test("Lead 四专题仅从新项目规则树追加，返回真实来源及新路径指引；旧树零探查", async t => {
  const f = await fixture(t, { rules: true })
  const rules = f.options
  const oldDir = path.join(f.projectRoot, "team-work/rules")
  const projectDir = path.join(f.projectRoot, ".team-work/rules")
  const targets = [[[], "lead/README.md"], ...["decision", "dispatch", "progress"].map(point => [[point], "lead/" + point + "/index.md"])]
  for (const [, relative] of targets) {
    const target = path.join(oldDir, relative)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, "旧树规则哨兵")
  }
  const oldAbsent = []
  for (const [point, relative] of targets) {
    const card = await tw(["help", "lead", ...point], rules)
    assert.equal(card.complete, true)
    assert.ok(card.sourceFiles.some(source => source.layer === "package" && source.path === path.join(f.packageRoot, "team-work/rules", relative)))
    assert.equal(card.sourceFiles.some(source => source.layer === "project"), false, "仅旧树存在不读旧规则")
    assert.doesNotMatch(JSON.stringify(card), /旧树规则哨兵/)
    assert.ok(card.notes.join("\n").includes(".team-work/rules/" + (relative.endsWith("README.md") ? relative : path.dirname(relative).split(path.sep).join("/") + "/")), "实际静态 notes 指路到新树")
    oldAbsent.push(card)
  }
  for (const [, relative] of targets) {
    const target = path.join(projectDir, relative)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, "新树规则哨兵 " + relative)
  }
  for (const [point, relative] of targets) {
    const card = await tw(["help", "lead", ...point], rules)
    assert.equal(card.complete, true)
    const projectFile = card.sourceFiles.find(source => source.layer === "project")
    assert.equal(projectFile.path, path.join(projectDir, relative))
    assert.equal(projectFile.status, point.length === 0 ? "loaded" : "appended")
    const body = point[0] === "decision" ? card.sections.review : point.length === 0 ? card.leadGeneralRules : card.text
    assert.equal(body.split("新树规则哨兵 " + relative).length - 1, 1, "新规则只追加一次")
    assert.doesNotMatch(JSON.stringify(card), /旧树规则哨兵/)
  }
  assert.ok(f.ruleReads.includes(path.join(projectDir, "lead/README.md")))
  assert.ok(f.dirReads.includes(path.join(projectDir, "lead/dispatch")))
  assert.ok([...f.ruleReads, ...f.dirReads].every(file => file !== oldDir && !file.startsWith(oldDir + path.sep)), "所有 Lead 主题旧树均无枚举或读取")
  // 删除项目新树后，源文件和正文立即回到最初的包内基线，旧树仍未读。
  await rm(projectDir, { recursive: true })
  for (const [i, [point]] of targets.entries()) assert.deepEqual(await tw(["help", "lead", ...point], rules), oldAbsent[i])
  assert.ok([...f.ruleReads, ...f.dirReads].every(file => file !== oldDir && !file.startsWith(oldDir + path.sep)))
  const init = await tw(["help", "init"], rules)
  assert.equal(init.complete, true)
  assert.match(init.branchNotes.join("\n"), /包内 team-work\/rules\/.*用户公共 ~\/\.team-work\/rules\/.*项目根 \.team-work\/rules\/.*init 不创建、迁移项目规则或修改 \.gitignore/)
})

test("S0 固定四项静止禁止独立于 Lead 空覆盖、缺层及读取故障，且不常驻候选", async t => {
  const f = await fixture(t, { rules: true })
  const context = { get() { throw new Error("系统段不应获取规则或配置") } }
  const config = { tiers: { get() { throw new Error("系统段不应读取动态候选") } } }
  const section = systemPromptSection(context, config)
  assert.equal(section.name, "team-work-dsh:delegation")
  assert.equal(section.order, 150)
  const fixed = section.text()
  assert.equal(fixed, nativeDescription("system").description)
  assert.match(fixed, idle)
  assert.match(fixed, /kind\/factsVersion\/facts.*原 choices.*实际被答卡 ID\/原序号/)
  assert.match(fixed, /裁决默认按项目策略.*仅调整设置.*用户明确方向.*不跳过独立评审或人工门/)
  assert.match(fixed, /junior.*可写为空.*不得继续委托/)
  assert.doesNotMatch(fixed, /sample-model|当前普通委派第一候选/)
  assert.equal(decisionTableText(), fixed)
  assert.ok(Buffer.byteLength(fixed) <= 1395, "930 B 基线的约 1.5 倍预算")
  const generalPath = path.join(f.userRulesRoot, "lead/README.md")
  const decisionPath = path.join(f.userRulesRoot, "lead/decision/index.md")
  await mkdir(path.dirname(decisionPath), { recursive: true })
  await writeFile(generalPath, "\n", "utf8")
  await writeFile(decisionPath, "\n", "utf8")
  const empty = await tw(["help", "lead"], f.options)
  assert.equal(empty.leadGeneralRules, "")
  assert.ok(empty.sourceFiles.some(source => source.layer === "user" && source.status === "empty-override"))
  const decision = await tw(["help", "lead", "decision"], f.options)
  assert.deepEqual(decision.sections, { review: "", confirmation: "" })
  assert.equal(decision.confirmationFactsHint, CONFIRMATION_FACTS_HINT)
  assert.equal(Object.keys(decision.navigation).length, 10, "空覆盖不能清除固定 K 导航")
  assert.equal(section.text(), fixed, "空定制层不能覆盖 S0-2")
  const missing = await tw(["help", "lead"], { ...f.options, userRulesRoot: null })
  assert.equal(missing.complete, true)
  assert.deepEqual(missing.leadGeneralRulesSources, ["package"])
  assert.equal(section.text(), fixed, "定制层缺失不影响 S0-2")
  const broken = await tw(["help", "lead"], { ...f.options, readFileFn(file, encoding) {
    if (file === generalPath) throw Object.assign(new Error("合成读取错误"), { code: "EACCES" })
    return f.options.readFileFn(file, encoding)
  } })
  assert.equal(broken.complete, false)
  assert.ok(broken.diagnostics.some(item => item.layer === "user" && item.code === "EACCES"))
  assert.deepEqual(broken.leadGeneralRulesSources, ["package"])
  assert.equal(section.text(), fixed, "规则读取故障不影响 S0-2")
  const fallback = nativeDescription("system", { packageRoot: path.join(f.root, "missing-native") })
  assert.match(fallback.description, idle, "阶段性静态资源缺失仍保留固定安全底线")
  t.diagnostic("系统段 UTF-8：930 B → " + Buffer.byteLength(fixed) + " B")
})

test("原生说明由同源数据装配，真实回执枚举及逐项收单含义不漂移", () => {
  const twDef = twToolDefinition(), dispatchDef = twDispatchDefinition({}, {})
  const content = loadHelpGroup("native")
  assert.equal(content.complete, true)
  for (const name of ["tw", "tw-dispatch"]) assert.deepEqual(Object.keys(content.data[name].parameterDescriptions).sort(), [...NATIVE_PARAMETER_KEYS[name]].sort())
  assert.equal(twDef.description, content.data.tw.description)
  assert.equal(twDef.parameters.properties.args.description, content.data.tw.parameterDescriptions.args)
  assert.match(twDef.description, /accepted:true/)
  assert.equal(dispatchDef.description, content.data["tw-dispatch"].description)
  assert.ok(!dispatchDef.description.includes(decisionTableText()))
  const props = dispatchDef.parameters.properties
  assert.deepEqual(Object.keys(props).sort(), ["note", "task"])
  assert.equal(props.writables,undefined);assert.equal(props.userDirection,undefined)
  const output = dispatchDef.output.schema.properties
  assert.deepEqual(output.nextAction.enum, ["wait-children", "wait-prior-turn", "recover"])
  assert.match(output.nextAction.description, /recover=.*全已报告/)
  assert.match(output.dispatched.description, /stop:wait-inflight.*也可能/)
  for (const array of ["dispatched", "inflight"]) {
    assert.match(output[array].items.properties.receiptVerified.description, /冻结正文/)
    assert.match(output[array].items.properties.registered.description, /不是收单/)
    assert.ok(Object.hasOwn(output[array].items.properties, "fix"))
  }
})

test("E-root 终端与 E-native 三分支例按合成实际任务前提执行；确认前零创建", async t => {
  const root = await temp(t)
  const { nativeExamples, examples } = (await tw(["help", "tw-dispatch"], { projectRoot: root, userRulesRoot: null }))
  const terminalExample = examples.find(x => x.id === "E-root")
  await mkdir(path.join(root, "examples/demo-project"), { recursive: true })
  const env = { ...process.env, HOME: root, TW_PROJECT_ROOT: root }
  delete env.TW_DSH_CONFIG
  const queried = JSON.parse(execFileSync(process.execPath, [path.join(repo, "bin/tw.mjs"), ...terminalExample.args], { cwd: root, env, encoding: "utf8" }))
  assert.equal(queried.ok, true)
  assert.equal(queried.command, "plan")
  const snapshot = { entryId: "team-work-dsh", profile: "sample-profile", tiers: Object.fromEntries(["junior", "senior", "expert"].map(tier => [tier, { provider: "sample-provider", model: "sample-model-" + tier }])) }
  const previous = process.env.TW_DSH_CONFIG
  process.env.TW_DSH_CONFIG = JSON.stringify(snapshot)
  try {
    assert.deepEqual(nativeExamples.map(example => example.id), ["E-native-dispatch", "E-native-none", "E-native-next"])
    for (const example of nativeExamples) await t.test(example.id, async () => {
      const projectRoot = path.join(root, example.id)
      await mkdir(projectRoot, { recursive: true })
      const call = args => tw(args, { projectRoot, userRulesRoot: null })
      const opened = await call(["open", "--name", "demo-task", "--objective", "整理示例方案", "--entry", "design", "--raw-requirement", "请整理示例方案。" + (example.params.userDirection?.quote ?? "")])
      assert.equal(opened.ok, true, JSON.stringify(opened))
      if (example.id === "E-native-next") {
        const packages = [
          { id: "alpha", writable: ["docs/a.md:design"], done: ["完成示例方案草稿"], dependsOn: [] },
          { id: "beta", writable: ["docs/b.md:design"], done: ["合成示例验证说明"], dependsOn: ["alpha"] },
        ]
        const planned = await call(["plan", "--task", "demo-task", "--packages", JSON.stringify(packages)])
        assert.equal(planned.ok, true, JSON.stringify(planned))
      }
      if(example.id!=="E-native-next")assert.equal((await call(["plan","--task","demo-task",...(example.id==="E-native-none"?["--no-files"]:["--path","docs/a.md"])] )).ok,true)
      const captured = []
      const dispatch = twDispatchDefinition({}, {
        configSnapshot: () => snapshot,
        runTw: async (args, cwd, actual) => { assert.equal(cwd, projectRoot); assert.deepEqual(actual, snapshot); captured.push(args); return call(args) },
        precheckDirectedSubagent: () => assert.fail("未确认不得预检创建"),
        startDirectedSubagent: () => assert.fail("未确认不得创建成员"),
      })
      const result = await dispatch.execute(example.params, { agent: { id: "lead-fixture", session: { header: { id:"lead-fixture", cwd: projectRoot } } } })
      assert.equal(result.ok, true, JSON.stringify(result))
      assert.equal(result.stop, "awaiting-user", example.id + " 未确认合同须停")
      assert.equal(result.dispatched, undefined)
      const expected = ["dispatch-plan", "--task", "demo-task", "--json"]
      assert.deepEqual(captured, [expected], "按原生语义实际执行解析与准备，不改认领内容")
    })
  } finally {
    if (previous === undefined) delete process.env.TW_DSH_CONFIG
    else process.env.TW_DSH_CONFIG = previous
  }
})

test("公共 CLI 和原生真实错参取得对应修法，平台错误目录覆盖实际 TW_* 发射码", async t => {
  const root = await temp(t)
  const opts = { projectRoot: root, userRulesRoot: null }
  const unknown = await tw(["help", "clarity"], opts)
  assert.equal(unknown.code, "USAGE")
  assert.match(unknown.fix, /clarity.*明确子主题/)
  assert.equal((await tw(unknown.example.args, opts)).ok, true)
  const badBoolean = await tw(["archive", "--task", "demo-task", "--confirm", "false"], opts)
  assert.equal(badBoolean.code, "USAGE")
  assert.match(badBoolean.fix, /布尔开关.*不带 true\/false/)
  assert.deepEqual(await readdir(root), [], "错参在业务前拒绝")
  const missingCwd = await twToolDefinition().execute({ args: ["help"] }, {})
  assert.equal(missingCwd.ok,true,"精确帮助无需项目或宿主身份")
  const denied=await twToolDefinition().execute({args:["status","demo-task"]},{})
  assert.equal(denied.code,"TW_CWD_UNRESOLVED");assert.ok(denied.fix)
  const dispatch = twDispatchDefinition({}, { runTw: () => assert.fail("错参不得调 CLI") })
  const exec = { agent: { session: { header: { cwd: root } } } }
  assert.equal((await dispatch.execute({}, exec)).code, "USAGE")
  for (const [writables, rule] of [[null, "writables-shape"], [[{ path: "docs/a.md", kind: "design:doc" }], "writables-field"]]) {
    const failure = await dispatch.execute({ task: "demo-task", writables }, exec)
    assert.equal(failure.code, "USAGE")
    assert.equal(failure.issues[0].rule,"unknown-flag")
    assert.match(failure.fix,/tw plan.*--path/);assert.equal(failure.receipt.effect,"not-applied")
  }
  const native = loadHelpGroup("native").data
  const sources = await Promise.all(["dsh/tw-tool.js", "dsh/tw-dispatch.js", "dsh/subagent-session.js"].map(file => readFile(path.join(repo, file), "utf8")))
  const actualCodes = new Set(sources.flatMap(source => [...source.matchAll(/["'](TW_[A-Z_]+)["']/g)].map(match => match[1])))
  assert.ok(actualCodes.size > 0)
  for (const code of actualCodes) {
    assert.ok(native.fixes[code]?.length, code + " 有同源修法")
    const failure = renderFailure({ surface: "tw-dispatch", code, message: "合成错误", sessionId: "session-fixture" })
    assert.equal(failure.code, code)
    assert.equal(failure.sessionId, "session-fixture")
    assert.ok(native.fixes[code].some(entry => entry.fix === failure.fix), code + " 不回退泛化修法")
  }
  const createdUnknown = renderFailure({ surface: "tw-dispatch", code: "TW_SUB_START_FAILED", message: "结果不明", sessionId: "session-fixture", accepted: true })
  assert.equal(createdUnknown.accepted, true)
  assert.match(createdUnknown.fix, /不换 ID.*仅确定合法安全出口才恢复/)
})

test("主 Skill 的 M1–M12（含 M11b）自足保留职责、授权、静止、独立评审和恢复边界", async t => {
  const skill = await readFile(path.join(repo, "skills/team-work-v3/SKILL.md"), "utf8")
  assert.match(skill, /^---\nname: team-work\ndescription: 用 tw 工具按实际授权、波次与门禁组织研发；成员按派单登记交付或评审。\n---/)
  assert.doesNotMatch(skill, /references\/[\w-]+\.md|dsh-orchestration\.md|ResourceBase 定位/, "不指向旧参考正文")
  for (const [meaning, rule] of [
    ["M1 成员不重建正式团队", /只做派单内工作.*本包完成标准.*不执行 Lead 流程、不重建正式团队/],
    ["M2 完整登记及非作者审查", /完整产物清单.*不是增量.*--path.*accepted.*registered.*Expert.*--technical.*基线变化须重审/],
    ["M3 现行授权分槽和阻塞出口", /验收、必要条件、豁免、禁止分开.*不推删除存量、禁令或扩权.*blocked.*paths 留空.*escalate-to-user/],
    ["M4 限域只读和协作例外", /紧急纠偏、叫停、Lead 问询.*junior 只读助手.*可写为空、不得继续委托/],
    ["M5 Lead 开工帮助和阶段入口", /tw help lead.*code-review.*design.*test.*implementation.*显式 entry 只完成该阶段/],
    ["M6 互斥分包、真实依赖、模型授权", /写范围互斥.*唯一 Owner.*dependsOn.*依赖包的写范围均须互斥.*只按用户明确方向调模型或裁决设置/],
    ["M7 非作者、审查结论与轮次", /非作者 Challenger.*未交付包只是计划.*跳过 Expert 不跳独立评审或人工门.*scope 并集.*不由 Lead 改写技术结论.*三轮.*不自行增减角色/],
    ["M8 推、查、健康等待与不盲重投", /tw-dispatch.*dispatch-plan.*status\/gate 只读查.*健康在途.*不盲重投/],
    ["M9 实质更改重评重批", /初始准备回执不是首派批准.*结束在途并核旧写者.*重审、必要重裁和重批.*同字节.*不代表扩权获准/],
    ["M10 实际卡关联及静止", /tw help lead decision.*实际展示、被答复的卡 ID\/原序号.*不拿最新 ID 代旧答.*缺实际范围或恢复条件.*路线尚未落实.*不用阻塞式问答/],
    ["M11 旧写者与不可逆操作", /单张恢复卡.*同批提交点名资源.*仅解目标.*取消不改资源、不解阻、不动旁卡.*history-only.*restore.*refresh-artifacts.*作废不是旧写者停写证据.*release-writer.*archive.*--confirm/],
    ["M11c 新协议角色、签封及真实依据", /Human 是原始授予和默认签封角色，不是模型.*明确签发委派、真实宿主绑定且非作者.*核（含纯终端）保留 Human 本人确认.*材料\/直接依据换版须重验.*有封条无走边权不推进/],
    ["M11d 复验不改变材料与检查义务", /publishMaterial.*recordRecheck.*只复验指定材料与检查，不改文件、不填 paths.*check-scope-evidence.*not-run 不冒作 pass/],
    ["M11e 明示分叉及历史任务重开", /路线尚未落实.*明确指定待落实.*不走默认边.*未指定 SPEC\/E2E 走图默认边.*不主动问/],
    ["M11b 修订意见不自动回写返工波", /同 key 重交以最新登记版本为准.*已按旧意见派出的返工波不会自动更新依据.*停止依赖施工.*不把迟到新意见强加/],
    ["M12 不重复装载，真实来源诊断", /自动收到对应规则不重复装载 clarity.*tw help clarity public.*tw help clarity review.*固定职责不被外部规则覆盖.*规则缺失或异常查真实诊断/],
  ]) {
    assert.match(skill, rule, meaning)
  }
  assert.match(skill, idle, "M10 待答四项禁止")
  assert.match(skill, /非用户通知不恢复，其他独立任务不受此限/, "M10 只有相关用户输入恢复本任务")
  const actual = Buffer.byteLength(skill, "utf8")
  assert.ok(actual <= 8 * 1024, "保留安全边界后的 8 KiB 建议预算")
  assert.ok(actual < 19936 / 2, "相对 Roadmap 的 19,936 B 改前实测显著减量")
  t.diagnostic("主 Skill UTF-8：19,936 B → " + actual + " B，" + [...skill].length + " 码点")
})
