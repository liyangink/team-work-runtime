import { cardView,decisionView,roleModel } from "./support/v3-fixtures.mjs"
// 批准稿 §9.3 的组合门禁。分组的状态例复用已交付的真实入口回归，
// 本文件补跨组一致性、原始字节、实际选边与发布资源检查；不再复制一套业务夹具。
import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createRequire } from "node:module"
import { promisify } from "node:util"
import { tw, KNOWN_COMMANDS } from "../runtime-v3/cli.mjs"
import { COMMAND_SPECS, GLOBAL_SPECS, HELP_TOPICS, REASON_TAGS, NATIVE_PARAMETER_KEYS, SHARED_KEYS, DISPATCH_NOTICE_KEYS , parseWritableEntry } from "../runtime-v3/help/contract.mjs"
import { parseCommand, classifyHelpQuery, isStrictReadOnlyHelpArgs } from "../runtime-v3/help/parse.mjs"
import { getHelp } from "../runtime-v3/help/index.mjs"
import { HELP_GROUPS, COMMAND_GROUPS, loadHelpGroup } from "../runtime-v3/help/content.mjs"
import { renderFailure } from "../runtime-v3/help/errors.mjs"
import { renderMemberActionHint } from "../runtime-v3/help/member-hints.mjs"
import { normalizeModelRef } from "../runtime-v3/dsh-map.mjs"
import { initTask } from "../runtime-v3/store.mjs"
import { systemPromptSection } from "../dsh/settings.js"
import { twToolDefinition } from "../dsh/tw-tool.js"
import { twDispatchDefinition } from "../dsh/tw-dispatch.js"

const repo = path.resolve(fileURLToPath(new URL("../", import.meta.url)))
const read = (file) => readFile(path.join(repo, file), "utf8")
const exec = promisify(execFile)
const json = JSON.stringify
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")
const size = (text) => Buffer.byteLength(text, "utf8")
const keys = (object) => Object.keys(object).sort()
const name = "demo-task"
const config = { entryId: "team-work-dsh", profile: "fixture-profile", tiers: Object.fromEntries(
  ["junior", "senior", "expert"].map(tier => [tier, { provider: "sample-provider", model: "sample-" + tier }])
) }
const groups = () => Object.fromEntries(HELP_GROUPS.map(group => {
  const loaded = loadHelpGroup(group)
  assert.equal(loaded.complete, true, group + "：" + json(loaded.diagnostics))
  assert.deepEqual(loaded.diagnostics, [])
  return [group, loaded.data]
}))
const good = (result) => { assert.equal(result.ok, true, json(result)); return result }
const refused = (result, code) => { assert.equal(result.ok, false, json(result)); assert.equal(result.code, code, json(result)); assert.ok(result.fix, code); return result }
const taskArgs = (cmd, ...args) => [cmd, "--task", name, ...args]
let home
const envKeys = ["HOME", "USERPROFILE", "TW_DSH_CONFIG", "TW_PROJECT_ROOT", "TW_CMD"]
const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))
before(async () => {
  home = await mkdtemp(path.join(tmpdir(), "twr-governance-home-"))
  Object.assign(process.env, { HOME: home, USERPROFILE: home, TW_DSH_CONFIG: json(config), TW_CMD: "tw" })
  delete process.env.TW_PROJECT_ROOT
})
after(async () => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value
  }
  if (home) await rm(home, { recursive: true, force: true })
})
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "twr-governance-"))
  const projectRoot = path.join(root, "project"), userRulesRoot = path.join(root, "user-rules")
  await mkdir(projectRoot)
  t.after(() => rm(root, { recursive: true, force: true }))
  const opts = { projectRoot, userRulesRoot }
  const call = args => tw(args, opts)
  const put = async (relative, body) => {
    const file = path.join(projectRoot, relative)
    await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, body)
  }
  return { root, projectRoot, userRulesRoot, opts, call, put, task: (cmd, ...args) => call(taskArgs(cmd, ...args)) }
}
// 目录存在性、符号链接目标和文件原始字节都参与比较；只遍历本测试生成的根。
async function tree(root, rel = "") {
  const out = []
  for (const item of (await readdir(path.join(root, rel), { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
    const name = path.join(rel, item.name), file = path.join(root, name)
    if (item.isDirectory()) out.push([name + "/"], ...await tree(root, name))
    else if (item.isSymbolicLink()) out.push([name, "link", await readlink(file)])
    else out.push([name, sha(await readFile(file))])
  }
  return out
}
const helpQueries = () => [["help"], ["-h"], ["--help"], ...Object.keys(COMMAND_SPECS).flatMap(cmd => [["help", cmd], [cmd, "--help"], [cmd, "-h"]]), ...Object.keys(HELP_TOPICS).map(topic => ["help", ...topic.split(" ")])]

// 复用分组真实场景，保持子进程环境互斥、统计实际执行而非只检查测试名称。
// npm test 还独立运行这些套件；组合门单跑同样不能漏掉必要行为证据。
async function regression(t, files, pattern, expectedNames = []) {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT
  let stdout
  try {
    ({ stdout } = await exec(process.execPath, ["--test", "--test-reporter=tap", ...(pattern ? ["--test-name-pattern", pattern] : []), ...files.map(file => "tests/" + file)], { cwd: repo, env, maxBuffer: 8 * 1024 * 1024, timeout: 120000 }))
  } catch (error) { assert.fail("实际子套件失败：" + files.join(", ") + "\n" + (error.stdout ?? "").slice(-16000) + "\n" + (error.stderr ?? error.message)) }
  const count = key => Number(stdout.match(new RegExp("^# " + key + " (\\d+)$", "m"))?.[1])
  assert.ok(count("pass") > 0, "不得只运行空匹配或跳过")
  assert.equal(count("fail"), 0)
  assert.equal(count("cancelled"), 0)
  // 较旧 Node 版本会把 --test-name-pattern 排除项计作 skip；只豁免名称筛选，不豁免实际选中场景。
  const skipped = stdout.split("\n").filter(line => /^\s*ok \d+ .*# SKIP/.test(line))
  assert.equal(skipped.filter(line => !pattern || !/name does not match pattern/i.test(line)).length, 0)
  assert.equal(count("skipped"), skipped.length)
  const passed = [...stdout.matchAll(/^\s*ok \d+ - (.+)$/gm)].map(match => match[1])
  for (const expected of expectedNames) assert.ok(passed.some(label => label.includes(expected) && !label.includes("# SKIP")), "缺实际通过的场景：" + expected)
  t.diagnostic(files.join(", ") + "：" + count("pass") + " 通过，0 跳过（复用回归的计数，不重复计作外层 npm 用例）")
}

test("G1：实际业务 switch、单参数源、三组与帮助渲染严格对齐", async t => {
  const f = await fixture(t), data = groups(), top = good(await f.call(["help"]))
  const source = await read("runtime-v3/cli.mjs")
  const actions = source.split("switch (cmd) {").at(-1).split("\n      default:")[0]
  const cases = [...actions.matchAll(/case ["']([a-z-]+)["']:([\s\S]*?)(?=\n\s*case ["']|$)/g)]
  const commands = Object.keys(COMMAND_SPECS)
  assert.equal(commands.length, 21)
  assert.deepEqual([...KNOWN_COMMANDS].sort(), commands.slice().sort())
  assert.deepEqual(cases.map(m => m[1]).sort(), commands.slice().sort())
  assert.deepEqual([...keys(top.commands),...top.operations.commands].sort(),commands.slice().sort())
  assert.deepEqual(COMMAND_GROUPS.map(g => Object.keys(data[g].commands).length), [9, 2, 10])
  assert.deepEqual(keys(data.topics.topics), keys(HELP_TOPICS))
  assert.equal(keys(HELP_TOPICS).length, 7)
  assert.deepEqual(keys(data.topics.shared), [...SHARED_KEYS].sort())
  assert.deepEqual(keys(data["member-review"].dispatchNotices), [...DISPATCH_NOTICE_KEYS].sort())
  assert.deepEqual(keys(GLOBAL_SPECS), ["project-root"])
  const rejected = []
  for (const [, cmd, action] of cases) {
    const spec = COMMAND_SPECS[cmd], detail = data[spec.group].commands[cmd]
    const help = good(await f.call(["help", cmd]))
    assert.equal(help.complete, true, cmd)
    assert.deepEqual(help.diagnostics, [])
    if(top.commands[cmd])assert.equal(help.summary,top.commands[cmd],cmd+" 摘要");else assert.ok(top.operations.commands.includes(cmd))
    assert.deepEqual(help.examples, detail.examples, cmd + " 例库")
    // 用真实执行入口的读取项反向核对，捕获只在 parser 登记却从未被 handler 消费的字段。
    const member=source.slice(source.indexOf("function memberSubmission("),source.indexOf("function localMemberProblems("));
    const body=action+(cmd==="deliver"?member.slice(member.indexOf("if(parsed.command"),member.indexOf("\n  return {payload:{summary:")):cmd==="review"?member.slice(member.indexOf("\n  return {payload:{summary:")):"");
    const reads = new Set([...body.matchAll(/(?:\bargs|\bflags)(?:\.([\w-]+)|\[["']([\w-]+)["']\])|\b(?:repeated|json)\(["']([\w-]+)["']/g)].map(m=>m[1]??m[2]??m[3]))
    if (/\bdirection\b/.test(action)) reads.add("user-direction")
    if (/\breplace\b/.test(action)) reads.add("replace")
    if (action.includes("...expertParams")) { reads.add("expert-review"); reads.add("expert-stage") }
    const enabled = Object.entries(spec.flags).filter(([, info]) => !info.legacyRejected)
    assert.deepEqual([...reads].filter(flag => !spec.flags[flag]?.legacyRejected).sort(), enabled.map(([flag]) => flag).sort(), cmd + " 执行参数")
    const visible = enabled.filter(([,info]) => !info.internal)
    assert.deepEqual(help.parameters.map(p => p.flag), visible.map(([flag]) => "--" + flag), cmd)
    for (const [flag, info] of visible) {
      const param = help.parameters.find(p => p.flag === "--" + flag)
      for (const key of ["arity", "repeatable", "type", "enum", "default", "defaultMode", "requiredWhen", "forbiddenWith", "allowedWhen", "historicalOnly"]) assert.deepEqual(param[key], info[key], cmd + " --" + flag + " " + key)
      assert.equal(param.required, info.required ?? false)
      assert.ok(param.description.trim(), cmd + " --" + flag + " 文案")
      assert.ok(help.usage.includes("--" + flag), cmd)
    }
    for (const [flag, info] of Object.entries(spec.flags)) if (info.legacyRejected) rejected.push(cmd + " --" + flag)
    for (const link of help.seeAlso) assert.equal(parseCommand(link.split(" ").slice(1)).kind, "help", link)
  }
  assert.deepEqual(rejected.sort(),["agent-map --model-hint"])
  assert.deepEqual(keys(COMMAND_SPECS.route.flags), ["basis", "decision", "route", "task", "user-direction"], "keyseal/1 的明确选路来源；不恢复其他已撤回参数")
  assert.deepEqual(keys(COMMAND_SPECS.archive.flags),["confirm","preview-token","task"])
  assert.equal(COMMAND_SPECS.archive.flags.confirm.arity, 0)
  assert.deepEqual(keys(data.native.tw.parameterDescriptions), [...NATIVE_PARAMETER_KEYS.tw].sort())
  assert.deepEqual(keys(data.native["tw-dispatch"].parameterDescriptions), [...NATIVE_PARAMETER_KEYS["tw-dispatch"]].sort())
})

test("G2：全部帮助入口在空项目、坏索引只读项目和原生配置故障下零写入", async t => {
  const f = await fixture(t), all = helpQueries()
  for (const damaged of [false, true]) {
    if (damaged) {
      good(await f.call(["open", "--name", name, "--objective", "合成帮助测试", "--entry", "design", "--raw-requirement", "仅测试"]));
      await f.put(".team-work/tasks/" + name + "/artifacts.json", "合成坏索引")
      await f.put(".team-work/platform/dsh.json", "合成配置原字节")
    }
    const original = await tree(f.root)
    await chmod(f.projectRoot, 0o555)
    try {
      for (const argv of all) {
        assert.equal(classifyHelpQuery(argv).kind, parseCommand(argv).query.kind, json(argv))
        assert.equal(isStrictReadOnlyHelpArgs(argv), true, json(argv))
        const help = good(await f.call(argv)); assert.equal(help.complete, true, json(argv))
        assert.deepEqual(await tree(f.root), original, "帮助不写：" + json(argv))
      }
      const seen = []
      const native = twToolDefinition({ configSnapshot() { throw new Error("合成配置不可读") }, async runTw(_exe, argv, cwd, snapshot) {
        assert.equal(cwd, f.projectRoot); assert.equal(snapshot, undefined); seen.push(argv); return f.call(argv)
      } })
      const context = { agent: { session: { header: { cwd: f.projectRoot } } } }
      for (const argv of all) assert.equal((await native.execute({ args: argv }, context)).ok, true, json(argv))
      assert.deepEqual(seen, all)
      for (const argv of [["help", "help"], ["help", "clarity"], ["help", "--help"], ["run", "--task", name, "--help"], ["models", "--force", "--help"], ["plan", "--packages", "--help"], ["open", "--raw-requirement", "--help"], ["restore", "--path", "--help", "--list"]]) {
        assert.equal(isStrictReadOnlyHelpArgs(argv), false, json(argv))
        refused(await native.execute({ args: argv }, context), "TW_DSH_CONFIG_UNRESOLVED")
      }
      assert.deepEqual(seen, all, "非白名单不调用 CLI")
      assert.deepEqual(await tree(f.root), original)
    } finally { await chmod(f.projectRoot, 0o755) }
  }
  // 原生和终端全局根优先级、字面 -h/--help、真实子进程环境剔除由独立回归验证。
  await regression(t, ["runtime-v3-dsh.test.mjs"], "细分帮助、主题帮助与安全边界|原生 tw 配置快照抛错时", ["细分帮助、主题帮助与安全边界", "原生 tw 配置快照抛错时"])
  assert.equal(parseCommand(["--project-root", "examples/demo-project", "help", "plan"]).global["project-root"], "examples/demo-project")
  const missing = parseCommand(["open","--name",name,"--objective","--project-root","examples/demo-project"])
  assert.equal(missing.kind,"error");assert.ok(missing.issues.some(i=>i.flag==="--objective"&&i.rule==="missing-value"));assert.equal(missing.global["project-root"],"examples/demo-project")
  const literal=parseCommand(["open","--name",name,"--objective","字面 --project-root"])
  assert.equal(literal.values.objective,"字面 --project-root");assert.deepEqual(literal.global,{})
  // 真实子进程验证优先级；三根都由本夹具创建，不读取任何实际项目或真实配置。
  const roots = await Promise.all(["cwd", "env", "explicit"].map(async part => {
    const dir = path.join(f.root, part); await mkdir(dir); return dir
  }))
  const [cwd, envRoot, explicit] = roots
  const cli = path.join(repo, "bin/tw.mjs")
  const native = twToolDefinition({ configSnapshot: () => config })
  const context={agent:{id:"fixture-root-lead",session:{header:{id:"fixture-root-lead",cwd}}}}
  try {
    for(const [part,selected,flags,environmentRoot] of [["explicit",explicit,["--project-root",explicit],envRoot],["env",envRoot,[],envRoot],["cwd",cwd,[],undefined]]) {
      if(environmentRoot===undefined)delete process.env.TW_PROJECT_ROOT
      else process.env.TW_PROJECT_ROOT=environmentRoot
      const terminalArgs=["open","--name","terminal-root","--objective","合成优先级","--raw-requirement","字面 --project-root"]
      const {stdout}=await exec(process.execPath,[cli,...terminalArgs,...flags],{cwd,env:process.env});good(JSON.parse(stdout))
      const terminal=JSON.parse(await readFile(path.join(selected,".team-work/tasks/terminal-root/intent.json"),"utf8"));assert.equal(terminal.rawRequirement,"字面 --project-root")
      const nativeName="native-root-"+part,nativeArgs=terminalArgs.map(arg=>arg==="terminal-root"?nativeName:arg),before=await tree(f.root)
      if(flags.length){refused(await native.execute({args:[...nativeArgs,...flags]},context),"USAGE");assert.deepEqual(await tree(f.root),before,"原生根覆写零写")}
      good(await native.execute({args:nativeArgs},context))
      const intent=JSON.parse(await readFile(path.join(cwd,".team-work/tasks",nativeName,"intent.json"),"utf8"));assert.equal(intent.rawRequirement,"字面 --project-root")
      for(const other of [envRoot,explicit])await assert.rejects(access(path.join(other,".team-work/tasks",nativeName)),{code:"ENOENT"})
      // 终端按三种根优先级写入；原生始终只认真实 header.cwd，根覆写与环境不改变来路。
    }
  } finally { delete process.env.TW_PROJECT_ROOT }
})

test("G3：54 个仍适用批准例原样对账、1 个退役例按新协议替换，全组真实执行", async t => {
  const f = await fixture(t), data = groups(), published = new Map()
  const add = (example, payload) => { assert.ok(!published.has(example.id), example.id + " 重复"); published.set(example.id, payload) }
  for (const command of Object.keys(COMMAND_SPECS)) {
    const detail = good(await f.call(["help", command])); assert.equal(detail.complete, true)
    for (const example of detail.examples) add(example, example.id === "E-config" ? JSON.parse(example.preconditions.find(line => line.startsWith("{"))) : example.args)
  }
  for (const topic of Object.keys(HELP_TOPICS)) {
    const detail = good(await f.call(["help", ...topic.split(" ")])); assert.equal(detail.complete, true)
    for (const example of detail.examples ?? []) add(example, example.args)
    for (const example of detail.nativeExamples ?? []) add(example, example.params)
  }
  // 批准稿有 55 个 JSON 围栏；E-native-next 的名称与前一例同一标题行，仍按独立围栏逐例对账。
  const design = await read("docs/tool-help-governance-design.md")
  const library = [...design.slice(design.indexOf("## 5. L2"), design.indexOf("## 8. 旧文档")).matchAll(/(?:^|\n)(?:\x60{3}|~{3})json\s*\n([\s\S]*?)\n(?:\x60{3}|~{3})/g)].map(m => JSON.parse(m[1]))
  assert.equal(library.length, 55)
  // 不按文案标题猜 ID：仍适用批准例的实际 JSON 与公开帮助 payload 多重集合完全对应。
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object" ? Object.fromEntries(keys(value).map(k => [k, canonical(value[k])])) : value
  const payload = value => json(canonical(value))
  const supplement = [...published].filter(([id]) => /^E-(?:lead(?:-decision|-dispatch|-progress)?|clarity-(?:public|review))$/.test(id))
  assert.equal(supplement.length, 6, "新增六个只读专题例")
  // 后续明确批准的 keyseal/1 切换废除旧任务写入：只替换这一历史 intent 示例，原批准稿不改。
  const obsolete=["intent","--task","demo-task","--add-constraint","保留原例子"]
  assert.equal(library.filter(v=>payload(v)===payload(obsolete)).length,1)
  assert.ok(published.has("E-intent-access"))
  // 本轮批准的语法迁移只改变这些确定的参数位，业务语义以及无关例仍按原文核。
  const migrateExample=value=>{
    if(!Array.isArray(value)){if(value.task){const {writables:_retired,userDirection:_direction,...rest}=value;return rest}return value}
    const args=[...value],command=args[0]
    if(["run","gate"].includes(command))return [command==="run"?"status":"gate",args[2]]
    if(command==="dispatch-plan"&&args.includes("--writable")){const i=args.indexOf("--writable"),range=args[i+1];if(range==="none")return ["plan","--task",args[2],"--no-files"];args[0]="plan";args.splice(i,2,"--path",range.slice(0,range.lastIndexOf(":")));return args}
    if(command==="restore"&&args.includes("--source"))return [...args.filter(x=>x!=="--confirm"),"--confirm","--preview-token","pv1-fixture-preview"]
    if(command==="archive"&&args.includes("--confirm"))return [...args,"--preview-token","pv1-fixture-preview"]
    if(command==="deliver"){
      const next=[];for(let i=0;i<args.length;i++){const token=args[i];if(token==="--paths")next.push(...args[++i].split(",").flatMap(path=>["--path",path]));else if(token==="--paths-json")next.push(...JSON.parse(args[++i]).flatMap(path=>["--path",path]));else if(token==="--checks")next.push(...JSON.parse(args[++i]).flatMap(check=>["--"+check.result+"-check","new:"+check.name]));else if(["--pass-check","--fail-check","--not-run-check"].includes(token))next.push(token,"new:"+args[++i]);else next.push(token)}
      if(args.includes("blocked"))next.push("--no-checks");return next
    }
    if(command==="review"&&args.includes("--verdict")){
      const i=args.indexOf("--verdict"),v=JSON.parse(args[i+1]),rec=args[args.indexOf("--recommendation")+1];args.splice(i,2,"--technical",v.outcome,"--form",({accept:"ready",rework:"revise",escalate:"refer"})[rec],"--because",v.rationale,"--confidence",v.confidence,"--next",v.recommendedAction,...(v.risks??[]).flatMap(r=>["--risk",r]));args.splice(args.indexOf("--recommendation"),2)
    }
    // 精确编号方案只替换五类已明确变化的参数位；原批准稿与其他例保持逐值对照。
    const directionIndex=args.indexOf('--user-direction')+1,replaceIndex=args.indexOf('--replace')+1
    if(directionIndex){const d=JSON.parse(args[directionIndex]);let changed=false
      if(command==='open'&&d.fields['intent.acceptance']?.[0]==='方案包含验证办法'){d.fields['intent.acceptance']=[{at:1}];changed=true}
      if(command==='intent'&&d.fields['intent.waivers']?.[0]==='不要求附表'&&d.fields['intent.acceptance']?.[0]==='方案包含验证办法'){d.fields['intent.waivers']=[{at:1}];d.fields['intent.acceptance']=[{ref:'O1.1'}];const r=JSON.parse(args[replaceIndex]);r.acceptance=[{ref:'O1.1'}];args[replaceIndex]=json(r);changed=true}
      if(command==='decide'&&d.amend?.replace?.waivers?.[0]==='不要求附表'){d.fields['intent.waivers']=[{at:1}];changed=true}
      if(changed)args[directionIndex]=json(d)
    }
    if(command==='plan'&&args.includes('--resolve-blocked')&&args.includes('--packages')){const i=args.indexOf('--packages')+1,rows=JSON.parse(args[i]);if(rows.length===1&&rows[0].id==='beta'&&rows[0].done?.[0]==='独立形成方案'){rows[0].done=[{ref:'O5.2'}];args[i]=json(rows)}}
    return args
  }
  const newlyApproved=new Set(["E-intent-access","E-plan-typed","E-restore-confirm","E-refresh-evidence",...supplement.map(([id])=>id)])
  assert.deepEqual([...published].filter(([id])=>!newlyApproved.has(id)).map(([,v])=>payload(v)).sort(),library.filter(v=>payload(v)!==payload(obsolete)).map(migrateExample).map(payload).sort(),"旧例仅按本次批准的明确槽迁移，无关例保持")
  for (const [id, argv] of published) if (Array.isArray(argv)) {
    assert.ok(argv.every(item => typeof item === "string"), id)
    const parsed = parseCommand(argv); assert.notEqual(parsed.kind, "error", id + " " + json(parsed))
    if (parsed.kind === "command") for (const [flag, spec] of Object.entries(COMMAND_SPECS[parsed.command].flags)) {
      if (!spec.type.startsWith("JSON") || !Object.hasOwn(parsed.values, flag)) continue
      if (flag === "paths-json" && parsed.command === "deliver") { assert.ok(parsed.values[flag].every(item => typeof item === "string")); continue }
      for (const value of spec.repeatable ? parsed.values[flag] : [parsed.values[flag]]) assert.doesNotThrow(() => JSON.parse(value), id + " --" + flag)
    }
  }
  // error.example 中独立的 argv（其余引用例按组执行）也必须真正到达帮助节点。
  for (const group of HELP_GROUPS) for (const entries of Object.values(data[group].fixes)) for (const entry of entries) if (entry.example && typeof entry.example !== "string") {
    const result = good(await f.call(entry.example.args)); assert.equal(result.complete, true, entry.example.id)
  }
  const lifeIds = Object.values(data.lifecycle.commands).flatMap(d => d.examples.map(e => "生命周期例库 " + e.id + "："))
  await regression(t, ["help-lifecycle.test.mjs", "help-member-review.test.mjs", "help-recovery-ops.test.mjs", "help-dsh-skill.test.mjs"], null,
    [...lifeIds, "四个交付例直接通过 CLI", "六个评审例以真实角色", "从已加载例库执行全部十八个实际 argv 例", "E-root 终端与 E-native 三分支例", "七专题与共享 P-*"])
  t.diagnostic("54 个仍适用批准例、1 个新协议替换例及 6 个只读专题例实际执行，另执行 2 个内联纠错帮助例；退役的旧写入例未执行")
})

test("G4：P0 真缺陷、历史任务只读与冻结正文回归", async t => {
  const f = await fixture(t)
  const initial = await tree(f.root)
  for (const [cmd, spec] of Object.entries(COMMAND_SPECS)) {
    const errors = [[cmd, "--unknown-fixture"], [cmd, "游离值"]]
    for (const [flag, info] of Object.entries(spec.flags).filter(([,v]) => !v.legacyRejected)) {
      if (!info.arity) errors.push([cmd, "--" + flag, "false"], [cmd, "--" + flag, "--" + flag])
      else { errors.push([cmd, "--" + flag]); if (!info.repeatable) errors.push([cmd, "--" + flag, "示例值", "--" + flag, "另一值"]) }
    }
    for (const argv of errors) { const result = refused(await f.call(argv), "USAGE"); assert.ok(result.issues?.length, json(argv)); assert.deepEqual(await tree(f.root), initial, json(argv)) }
  }
  const repeated = parseCommand(["plan", "--task", name, "--writable", "docs/a.md:design", "--writable", "docs/b.md:design"])
  assert.deepEqual(repeated.values.writable, ["docs/a.md:design", "docs/b.md:design"])
  for (const [outcome, hasWritable] of [["delivered", true], ["delivered", false], ["blocked", true]]) {
    const hints = renderMemberActionHint({ task: name, key: "d1-fixture", role: "owner", outcome, hasWritable })
    assert.match(hints.actionHint, /--path/)
    assert.match(hints.actionHint,/真实|实际/)
    assert.equal(hints.dispatchExample.split("（", 1)[0].includes("--path "), outcome === "delivered" && hasWritable)
  }
  // 隔离的历史资料夹具：旧任务即使有唯一 gap 也不再写答复、签卡或收尾。
  // 新任务的重复 gap 校验仍由下方实际 CLI 回归验证。
  const legacy = await fixture(t), workflow = JSON.parse(await read("workflow/definitions/engineering.json"))
  const root = ".team-work/tasks/" + name + "/"
  await legacy.put(root + "scope.json", json({ entry:"design", completion:{mode:"through-stage",stage:"design"}, workflowDigest:workflow.version, stages:workflow.stages.map(s=>s.id) }))
  await legacy.put(root + "intent.json", json({ objective:"旧问题夹具", rawRequirement:"核对原问题", scope:{entry:"design",outputs:["design"]}, gaps:[{id:"same",question:"甲",answer:null},{id:"same",question:"乙",answer:null},{id:"unique",question:"丙",answer:null}] }))
  await legacy.put(root + "journal.jsonl", json({seq:1,type:"task-opened",detail:{name,objective:"旧问题夹具",entry:"design"}}) + "\n")
  await legacy.put("docs/a.md", "历史制品原字节")
  const before = await tree(legacy.root)
  for (const command of ["run", "gate"]) {
    const history = good(await legacy.task(command))
    assert.equal(history.status, "history-only")
    assert.equal(history.waves?.length??0,0)
    assert.match(history.note, /停写.*另开.*重新授权/)
  }
  for (const [command, ...argv] of [
    ["roles", "--resolve"],
    ["intent", "--answer-gap", "same", "--answer", "不得猜题"],
    ["intent", "--answer-gap", "unique", "--answer", "唯一的实际答复"],
    ["plan", "--writable", "docs/a.md:design"],
  ]) refused(await legacy.task(command, ...argv), "TASK_HISTORY_ONLY")
  assert.deepEqual(await tree(legacy.root), before, "历史查询及拒绝不得修改任何原字节或创建卡片")
  // 角色状态改由权威日志重放：不再验证直接编辑 agents.json 就能修改有效角色。
  await regression(t, ["runtime-v3-cli.test.mjs"], "治理 P0|角色已固化时热配置不自动改健康角色|角色账本派生视图|tw roles --clear 与 --resolve", ["治理 P0-3", "治理 P0-4/1/2", "治理 P0-6/P2", "治理 P0-4：新协议冻结", "角色已固化时热配置不自动改健康角色", "角色账本派生视图", "tw roles --clear 与 --resolve"])
  await regression(t, ["runtime-v3-dsh.test.mjs"], "首推返回可恢复 INTAKE_ROLES_UNRESOLVED|新协议角色缓存缺失不按现配重选", ["首推返回可恢复 INTAKE_ROLES_UNRESOLVED", "新协议角色缓存缺失不按现配重选"])
  await regression(t, ["dsh-dispatch.test.mjs"], "缺冻结标记、摘要损坏|冷续派按旧上下文选择|规则字段变化不改变|冷续投重验期间", ["缺冻结标记、摘要损坏", "冷续派按旧上下文选择", "规则字段变化不改变"])
})

test("G5：原生与终端范围无损、三 nextAction 和五种 stop 真实对账", async t => {
  const def = twDispatchDefinition({}, {})
  assert.deepEqual(Object.keys(def.parameters.properties),["task","note"])
  assert.deepEqual(def.output.schema.properties.nextAction.enum, ["wait-children", "wait-prior-turn", "recover"])
  assert.deepEqual(def.output.schema.properties.stop.oneOf, [{type:"string",enum:["awaiting-user","wait-inflight","completed","blocked","archived"]},{type:"null"}])
  for(const [value,expected] of [["docs/a.md:custom",{path:"docs/a.md",artifactKind:"custom"}],["docs/a:b.md:source",{path:"docs/a:b.md",artifactKind:"source"}]])assert.deepEqual(parseWritableEntry(value),expected)
  for (const array of ["dispatched", "inflight"]) for (const key of ["key", "ok", "action", "receiptVerified", "sessionId", "messageId", "registered", "accepted", "fix"]) assert.ok(def.output.schema.properties[array].items.properties[key], array + "." + key)
  await regression(t, ["dsh-dispatch.test.mjs"], "治理 P1-9|透传：awaiting-user|健康批 N=1/2/8|混合在途项|活会话未收本轮且显式|首次登记只创建一次|多包波：|真实 CoreRuntime CLI 与绑定接缝|创建失败：模型验证", ["治理 P1-9", "透传：awaiting-user", "健康批 N=1/2/8", "混合在途项", "真实 CoreRuntime CLI 与绑定接缝"])
})

// §3.2 P1-9 明确要求实际宿主的 schema 校验；替身通过不能替代此门禁。
// 仅使用调用者显式提供的隔离 DSH_TEST_HOST，不探查本机安装或用户 profile，不请求模型。
test("G5 隔离真实宿主：生产原生工具 schema 与 task/note 实际传参", async t => {
  const host = process.env.DSH_TEST_HOST
  if (!host) { t.skip("未指定 DSH_TEST_HOST；P1-9 真实宿主 schema 验证未执行"); return }
  const pkg = JSON.parse(await readFile(path.join(host, "package.json"), "utf8"))
  assert.equal(pkg.name, "@deepseek-ai/dsh")
  const require = createRequire(path.join(path.resolve(host), "package.json"))
  const validatorFile = await realpath(require.resolve("@deepseek-ai/dsh-tools"))
  const physicalHost = await realpath(host)
  // 发布的 DSH 包位于隔离 node_modules/@deepseek-ai/dsh 内，校验器是同一 node_modules 的兄弟包。
  // 也兼容真实宿主源码根带自己的 node_modules；先归一物理路径，避免临时目录 /var 与 /private/var 的别名误判。
  const packageScope = path.dirname(physicalHost), modules = path.dirname(packageScope)
  const hostModules = path.basename(packageScope) === "@deepseek-ai" && path.basename(modules) === "node_modules" ? modules : physicalHost
  const relative = path.relative(hostModules, validatorFile)
  assert.ok(relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative), "真实校验器必须来自指定隔离宿主的依赖目录")
  const { assertObjectJsonSchema, validateJsonSchemaValue } = await import(pathToFileURL(validatorFile).href)
  assert.equal(typeof assertObjectJsonSchema, "function")
  assert.equal(typeof validateJsonSchemaValue, "function")
  t.diagnostic("真实宿主 " + pkg.version + " / @deepseek-ai/dsh-tools：assertObjectJsonSchema + validateJsonSchemaValue（Node " + process.version + "）")
  const valid = (schema, value, label) => assert.deepEqual(validateJsonSchemaValue(schema, value), [], label)
  const invalid = (schema, value, label) => assert.ok(validateJsonSchemaValue(schema, value).length > 0, label)
  const cases=[{label:"仅任务名",params:{task:name}},{label:"标签",params:{task:name,note:"示例"}}]
  const rejected=[{task:name,writables:[]},{task:name,writables:"none"},{task:name,userDirection:{}},{task:name,note:3}]
  const f = await fixture(t)
  const context={agent:{id:"fixture-g5-lead",session:{header:{id:"fixture-g5-lead",cwd:f.projectRoot}}}}
  const unbound={agent:{session:{header:{cwd:f.projectRoot}}}}
  const twCalls = [], dispatchCalls = []
  const twDef = twToolDefinition({configSnapshot:()=>config, async runTw(_exe,args,cwd,snapshot) {
    assert.equal(cwd,f.projectRoot); assert.deepEqual(snapshot,config); twCalls.push(args); return f.call(args)
  }})
  const {project}=await import("../runtime-v3/shell/public-view.mjs")
  const stopped={ok:true,task:name,stage:"design",status:"awaiting-user",stop:"awaiting-user",waves:[],pendingDecisions:[{decisionId:"dec-g5-fixture",kind:"human-gate",question:"合成待验收材料",choices:[{n:1,label:"accept",desc:"接受"}],readiness:"确认时重验"}],receipt:{effect:"observed",blockers:[],exit:{kind:"WAIT_USER",message:"等待用户实际答复"}}}
  const {attachReceipt}=await import("../runtime-v3/help/errors.mjs")
  const publicStopped=project(attachReceipt(stopped,{command:"dispatch-plan",surface:"tw-dispatch",effect:"observed"}),{command:"dispatch-plan",surface:"tw-dispatch"})
  const dispatchDef = twDispatchDefinition({}, {configSnapshot:()=>config, async runTw(args,cwd,snapshot) {
    assert.equal(cwd,f.projectRoot); assert.deepEqual(snapshot,config); dispatchCalls.push(args); return stopped
  }, precheckDirectedSubagent:()=>assert.fail("静止夹具不预检成员"), startDirectedSubagent:()=>assert.fail("静止夹具不创建成员")})
  await t.test("生产 tw 参数及输出使用真实宿主校验器", async () => {
    assertObjectJsonSchema(twDef.parameters)
    assertObjectJsonSchema(twDef.output.schema)
    const params = {args:["help","plan"]}
    valid(twDef.parameters,params,"合法 tw args")
    invalid(twDef.parameters,{args:["help",{}]},"tw args 项须为字符串")
    invalid(twDef.parameters,{args:["help"],actor:"fake"},"额外属性不合法")
    assert.equal((await twDef.execute({args:["open","--name","unbound-fixture","--objective","禁止写入"]},unbound)).code,"AUTH_ACTOR_INVALID")
    assert.equal((await twDef.execute({args:["help"],actor:"fake"},context)).code,"USAGE");assert.deepEqual(twCalls,[],"无身份或非法属性不进入 CLI")
    const result = await twDef.execute(params,context)
    assert.equal(result.command,"plan")
    valid(twDef.output.schema,result,"真实 CLI 帮助输出")
    assert.deepEqual(twCalls,[params.args])
  })
  await t.test("生产 tw-dispatch 输出 schema 与实际停止回执可校验", () => {
    assertObjectJsonSchema(dispatchDef.output.schema)
    valid(dispatchDef.output.schema,publicStopped,"公开等待用户卡")
    assert.deepEqual(publicStopped,JSON.parse(JSON.stringify(publicStopped)),"生产投影无损 JSON")
    assert.equal(publicStopped.card,undefined);assert.equal(publicStopped.receipt.disposition,"WAIT_USER")
    invalid(dispatchDef.output.schema,{...publicStopped,nextAction:"complete"},"已废弃 nextAction 不能通过")
  })
  await t.test("完整生产 tw-dispatch 入参 schema 可由宿主接受且无损传参", async sub => {
    // 不以删关键字、复制假 schema 或调用绑定绕过真实宿主验收。
    try { assertObjectJsonSchema(dispatchDef.parameters) } catch (error) {
      sub.diagnostic("生产 schema 被真实宿主拒绝：" + (error?.code ?? error?.name) + "；" + error?.message)
      assert.deepEqual(dispatchCalls,[],"未通过宿主 schema 的工具不应进入绑定")
      throw error
    }
    const base=["dispatch-plan","--task",name,"--json"]
    const noIdentity=await dispatchDef.execute({task:name},unbound);assert.equal(noIdentity.code,"AUTH_ACTOR_INVALID");assert.deepEqual(dispatchCalls,[],"无实际身份不得进入推进")
    for(const {label,params} of cases){
      const original = structuredClone(params)
      valid(dispatchDef.parameters,params,label)
      const result = await dispatchDef.execute(params,context)
      assert.equal(result.stop,"awaiting-user",label)
      valid(dispatchDef.output.schema,result,label+" 回执")
      assert.deepEqual(result,publicStopped);assert.deepEqual(result,JSON.parse(JSON.stringify(result)),"实际原生返回无损 JSON")
      assert.deepEqual(dispatchCalls.at(-1),base,label + " CLI 语义不变")
      assert.deepEqual(params,original,label + " 输入未被改写")
    }
    assert.equal(dispatchCalls.length,cases.length)
    for(const params of rejected){invalid(dispatchDef.parameters,params,"退役字段或错误类型");const r=await dispatchDef.execute(params,context);assert.equal(r.code,"USAGE");assert.equal(r.receipt.effect,"not-applied")}
    assert.equal(dispatchCalls.length,cases.length,"原生旧字段不会抵达 CLI")
    sub.diagnostic("生产 schema 通过；仅 task 及 task/note 实际传参，退役字段与错误类型拒绝，均符合合同")
  })
})

// fix 文案中的具体 JSON 例须能原样解析；{quote,fields} 等类型简写不是 JSON 示例。
function assertInlineExamples(text, label) {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (!['{"', '["', '[{'].includes(text.slice(i, i + 2))) continue
    const start = i, stack = []
    let quoted = false, escaped = false, closed = false
    for (; i < text.length; i++) {
      const ch = text[i]
      if (quoted) {
        if (escaped) escaped = false
        else if (ch === "\\") escaped = true
        else if (ch === '"') quoted = false
      } else if (ch === '"') quoted = true
      else if (ch === "{" || ch === "[") stack.push(ch)
      else if (ch === "}" || ch === "]") {
        assert.equal(stack.pop(), ch === "}" ? "{" : "[", label)
        if (!stack.length) { closed = true; break }
      }
    }
    assert.ok(closed, label + " 内联示例未闭合")
    assert.doesNotThrow(() => JSON.parse(text.slice(start, i + 1)), label)
    count++
  }
  return count
}

test("G6：所有实际固定错误码和结构化标签均有唯一匹配与具体恢复导航", async t => {
  const data = groups(), codes = new Set(), tags = new Set(), matchKeys = new Set()
  const flags = new Set(["help", ...Object.keys(GLOBAL_SPECS), ...Object.values(COMMAND_SPECS).flatMap(spec => Object.keys(spec.flags))])
  let inlineExamples = 0
  const f = await fixture(t)
  for (const [group, content] of Object.entries(data)) for (const [code, entries] of Object.entries(content.fixes)) {
    codes.add(code)
    for (const { when, fix, example } of entries) {
      const match = json([when.surface ?? null, when.command ?? null, code, when.rule ?? null, when.operation ?? null])
      assert.ok(!matchKeys.has(match), "重复 L4 分支 " + match); matchKeys.add(match)
      if (when.rule) { assert.ok(REASON_TAGS.includes(when.rule), match); tags.add(when.rule) }
      if (when.command) assert.ok(COMMAND_SPECS[when.command], match)
      if (when.surface) assert.ok(["cli", "tw", "tw-dispatch"].includes(when.surface), match)
      const command = when.command ?? (COMMAND_GROUPS.includes(group) ? Object.keys(content.commands)[0] : undefined)
      const surface = when.surface ?? (group === "native" ? (code.startsWith("TW_TIMEOUT") || code.startsWith("TW_OUTPUT") || code.startsWith("TW_SPAWN") || code === "TW_CWD_UNRESOLVED" ? "tw" : "tw-dispatch") : "cli")
      const result = renderFailure({ command, code, message: "合成拒绝", surface, operation: when.operation, issues: when.rule ? [{rule: when.rule}] : undefined })
      assert.equal(result.code, code); assert.equal(result.ok, false); assert.ok(result.fix.trim(), match)
      if (when.rule || when.operation || when.command) assert.ok(result.fix.includes(fix), "实际分支修法被覆盖：" + match)
      if (example) {
        const e = typeof example === "string" ? Object.values(content.commands ?? {}).flatMap(d => d.examples).find(e => e.id === example) : example
        assert.ok(e, match + " 引用的例库不存在")
        assert.notEqual(parseCommand(e.args).kind, "error", match)
        if (result.fix.includes(fix)) assert.deepEqual(result.example, e, match + " 实际返回正确例库")
      }
      inlineExamples += assertInlineExamples(fix, match)
      for (const flag of fix.matchAll(/--([a-z][a-z-]*)/g)) assert.ok(flags.has(flag[1]), match + " 指向未知旗标 " + flag[0])
      for (const link of fix.matchAll(/\btw help ([a-z-]+)(?: (decision|dispatch|progress|public|review))?/g)) assert.equal(parseCommand(["help", ...link.slice(1).filter(Boolean)]).kind, "help", match + " " + link[0])
    }
  }
  // model-ref 是 dsh-map 实际标签，合法修法取同一 MODEL_REF_INVALID 命令/码级分支而非另造拒绝。
  assert.throws(() => normalizeModelRef({ provider: "sample-provider", model: "sample-model" }), error => {
    assert.equal(error.code, "MODEL_REF_INVALID"); assert.equal(error.issues[0].rule, "model-ref")
    assert.match(renderFailure({ command:"roles", code:error.code, message:"合成模型错误", issues:error.issues }).fix, /modelName/)
    tags.add("model-ref"); return true
  })
  assert.deepEqual([...tags].sort(), [...REASON_TAGS].sort())
  const emitters = ["runtime-v3/cli.mjs", "runtime-v3/intake.mjs", "runtime-v3/store.mjs", "runtime-v3/gate.mjs", "runtime-v3/derive.mjs", "runtime-v3/waves.mjs", "runtime-v3/rules.mjs", "runtime-v3/dsh-map.mjs", "runtime-v3/persistence/file-artifact-repository.mjs", "runtime-v3/persistence/paths.mjs", "runtime-v3/persistence/store-error.mjs", "runtime-v3/persistence/transactions.mjs", "dsh/tw-tool.js", "dsh/tw-dispatch.js", "dsh/subagent-session.js", "runtime-v3/help/parse.mjs", "runtime-v3/help/content.mjs"]
  const actualCodes = new Set()
  for (const file of emitters) for (const match of (await read(file)).matchAll(/(?:\b(?:fail|storeError|err|failure|reject|error|blocker)\(\s*|\bcode\s*[:=]\s*)["']([A-Z][A-Z0-9_]{2,})["']/g)) actualCodes.add(match[1])
  for (const code of actualCodes) assert.ok(codes.has(code), "固定发射码无修法：" + code)
  // 另从批准的 L4 触发表独立提取固定码（含动态 blocker、历史兼容和系统 I/O），避免源码扫描遗漏非 fail 的发射点。
  const design = await read("docs/tool-help-governance-design.md")
  const l4Rows = design.slice(design.indexOf("### 7.2"), design.indexOf("## 8. 旧文档")).split("\n").filter(line=>line.startsWith("| ")).map(line=>line.split("|")[1])
  const designCodes = new Set(l4Rows.flatMap(row=>[...row.matchAll(/\b(?:[A-Z][A-Z0-9]*_)+[A-Z0-9]+\b|\bUSAGE\b|\bEIO\b|\bEACCES\b|\bEPERM\b|\bENOENT\b|\bENOTDIR\b/g)].map(m=>m[0])))
  // 任务 2 已批准彻底移除原生范围输入及其专用拒绝码；冻结旧触发表不改。
  const retired=new Set(["TW_DISPATCH_WRITABLES_INVALID"])
  for(const code of retired){assert.ok(designCodes.has(code));assert.ok(!actualCodes.has(code)&&!codes.has(code),"退役码不得发射或留在活动帮助："+code)}
  for(const code of designCodes)if(!retired.has(code))assert.ok(codes.has(code),"批准 L4 码缺修法："+code)
  t.diagnostic("定稿 L4 " + designCodes.size + " 个固定码均在目录")
  const canary = "合成诊断原文不应回显".repeat(200)
  const bad = refused(await f.call(["open", "--name", name, "--objective", "合成", "--user-direction", '{"quote":"' + canary]), "USAGE")
  assert.equal(bad.issues[0].flag, "--user-direction"); assert.ok(!json(bad).includes(canary.slice(0, 100)))
  const unknown = renderFailure({ code:"FIXTURE_UNKNOWN", message:"未知结果", surface:"tw-dispatch" })
  assert.match(unknown.fix, /核.*保留|保留.*核/); assert.match(unknown.fix, /不盲目|不得|不能/)
  await regression(t, ["runtime-v3-cli.test.mjs", "runtime-v3-dsh.test.mjs"], "治理 P1-10|治理返工 P1-10|治理返工 P1-10：候选", ["治理 P1-10", "治理返工 P1-10/P2-13", "候选配置长未知键"])
  t.diagnostic("L4 " + matchKeys.size + " 个不重复匹配，" + codes.size + " 个码，" + tags.size + " 个原因标签；实际固定字面发射码 " + actualCodes.size + "，" + inlineExamples + " 个内联 JSON 模板可解析")
})

test("G7：审查、现行授权与确认新鲜度保留，未指定走默认边、已指定取最新确认选择", async t => {
  // 15 格及两种成员作用域复用真实评审夹具；旧卡、新鲜度、恢复/刷新使用已有锁内回归。
  await regression(t, ["help-member-review.test.mjs", "runtime-v3-intent-contract.test.mjs", "runtime-v3-core.test.mjs"], null, ["Expert 帮助矩阵逐格", "多包 scope 只允许已审有效包", "同字节直接过门", "裁决新鲜度", "人工门新鲜度"])
  // 未指定不询问；已明确指定时，实际选择由 Human 确认，登记不等于走边。
  const workflow = JSON.parse(await read("workflow/definitions/engineering.json"))
  for (const latest of [null, "skip", "run"]) {
    const entry = "code-review", route = "e2e"
    const relevant = workflow.stages.find(stage => stage.id === entry)
    const outcome = latest === null ? relevant.route.defaultOutcome : relevant.route.onExplicit[latest]
    const target = workflow.edges.find(e => e.from === entry && e.outcome === outcome).to
    const targetKind = workflow.stages.find(s => s.id === target).outputs[0]
    const p = await fixture(t)
    // Store 初始化入口仅用于从真实工程图的代码审查分叉开始完整工作流；
    // CLI 显式 --entry 是 through-stage。后继路径和两种实际选择都随首卡真实核对，不预造任何派单或决定。
    const routeRequests = latest === null ? [] : [{stage:entry,feature:route,values:["run","skip"]}]
    const access = { presets:[{name:"stage-work"},{name:"stage-progress"}], successors:[{ from:entry,to:target,outcome,writable:["docs/next.md:"+targetKind] }] }
    await initTask({ projectRoot: p.projectRoot, name, objective: "合成路线回归", entry, completion: {mode:"workflow"}, workflowDigest: workflow.version, stages: workflow.stages.map(s => s.id), intent: {rawRequirement:latest === null ? "未指定 E2E" : "按有据的最新实际选择执行或跳过 E2E", scope:{entry,outputs:relevant.outputs}, routeRequests, access} })
    good(await p.task("roles", "--resolve"))
    const advance = (...args) => p.task("dispatch-plan", ...args, "--json")
    good(await p.task("plan","--writable","docs/a.md:"+relevant.outputs[0]));const first=good(await advance())
    assert.equal(first.stop, "awaiting-user"); const card = cardView(first)
    const accept = card.choices.find(c => c.label==="确认开始"); assert.ok(accept)
    good(await p.task("decide", "--decision-id", card.decisionId, "--choice", String(accept.n)))
    const owner = good(await advance()).waves[0]; assert.equal(owner.role,"owner")
    await p.put("docs/a.md", "合成路线证据")
    assert.equal((await p.task("deliver", "--key", owner.dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", "docs/a.md")).accepted, true)
    const challenger = good(await advance()).waves[0]; assert.equal(challenger.role,"challenger")
    assert.equal((await p.task("review","--key",challenger.dispatchKey,"--recommendation","accept","--summary","独立核验")).accepted,true)
    const expert = good(await advance()).waves[0]; assert.equal(expert.role,"expert")
    assert.equal((await p.task("review","--key",expert.dispatchKey,"--recommendation","accept","--summary","技术核验", "--verdict",json({outcome:"accept",rationale:"核对合成制品",confidence:"high",recommendedAction:"按实际门禁继续"}))).accepted,true)
    const logPath = path.join(p.projectRoot, ".team-work/tasks", name, "journal.jsonl")
    const routeRows = async () => (await readFile(logPath, "utf8")).trim().split("\n").map(JSON.parse).filter(e => e.type === "route-recorded")
    if (latest !== null) {
      const waiting = good(await advance())
      assert.equal(waiting.stop,"awaiting-user")
      assert.equal(waiting.route,route);assert.equal(waiting.receipt.disposition,"WAIT_USER")
      assert.equal(cardView(waiting).decisionId, undefined)
      assert.ok(good(await p.task("gate")).receipt.blockers.some(b=>b.route===route), "已指定但未落实，不得走默认边")
      const routeArgs = taskArgs("route", "--route", route)
      refused(await p.call([...routeArgs,"--decision","skip","--basis"," "]), "USAGE")
      await p.put("docs/applicability.md", "合成夹具无可运行端到端入口。")
      const prepareChoice = decision => p.call([...routeArgs,"--decision",decision,...(decision === "skip" ? ["--basis","docs/applicability.md"] : [])])
      const set = async decision => {
        const before = await routeRows()
        const candidate=decisionView(good(await prepareChoice(decision)),"route-choice")
        assert.equal(candidate.kind,"route-choice")
        assert.equal(candidate.facts.routeSelection.choice,decision)
        assert.deepEqual(await routeRows(), before, "只准备，不登记实际选择")
        const confirm = candidate.choices.find(c=>c.n===1); assert.ok(confirm)
        good(await p.task("decide", "--decision-id",candidate.decisionId,"--choice",String(confirm.n)))
        assert.equal(good(await p.task("run")).stage,entry,"登记选择不推进阶段")
      }
      const older = latest === "skip" ? "run" : "skip"
      await set(older)
      const oldBytes = await readFile(logPath), oldRows = await routeRows()
      assert.equal(oldRows.length,1); assert.equal(oldRows[0].detail.choice,older)
      // 新协议只信权威日志；派生 decisions.json 故障不再代表决定证据读取失败。
      await chmod(logPath, 0o000)
      try { refused(await prepareChoice(latest), "EACCES") } finally { await chmod(logPath, 0o644) }
      assert.deepEqual(await readFile(logPath), oldBytes)
      await set(latest)
      const rows = await routeRows()
      assert.deepEqual(rows.slice(0,oldRows.length),oldRows)
      assert.equal(rows.at(-1).detail.choice,latest)
      assert.equal(rows.length,oldRows.length+1)
    } else {
      assert.deepEqual(await routeRows(), [], "未指定不能伪造用户 skip 决定")
    }
    const gate = good(await p.task("gate"))
    assert.equal(gate.passed,true,json(gate))
    assert.ok(!gate.receipt.blockers.some(b=>b.route===route))
    const result = good(await advance())
    assert.equal(result.stage,target,json(result))
    assert.equal(good(await p.task("run")).stage,target)
    assert.equal((await routeRows()).length,latest === null ? 0 : 2,"走边不另造路线决定")
  }
})

test("G8：旧参考零读取、固定等待与规则分流、UTF-8 体积及脱敏", async t => {
  const f = await fixture(t), reads = []
  const guardedRead = (file) => { reads.push(file); assert.doesNotMatch(file, /team-work-v3[\\/]references[\\/]/) }
  const packageRoot = path.join(f.root, "package")
  const resources = [...HELP_GROUPS.map(group => "runtime-v3/help/" + group + ".json"), "team-work/rules/lead/README.md", ...["decision","dispatch","progress"].map(point=>"team-work/rules/lead/"+point+"/index.md"), "skills/clarity-guidance/output-standard.md", "skills/clarity-review/references/review-rules.md"]
  for (const file of resources) { const target = path.join(packageRoot,file); await mkdir(path.dirname(target),{recursive:true}); await copyFile(path.join(repo,file),target) }
  const opts = { ...f.opts, packageRoot,
    readStaticFn(file, enc) { guardedRead(file); return readFileSync(file,enc) },
    readFileFn(file,enc) { guardedRead(file); return readFile(file,enc) },
    readdirFn(dir,...args) { guardedRead(dir); return readdir(dir,...args) },
  }
  const root = good(await getHelp({kind:"root"},opts)), dispatch = good(await getHelp(HELP_TOPICS["tw-dispatch"],opts))
  assert.equal(root.complete,true); assert.equal(dispatch.complete,true); assert.equal(dispatch.packageReference,undefined); assert.equal(root.leadGeneralRules,undefined)
  assert.ok(reads.every(file=>file.endsWith(".json")), "总览和派发仅静态读取")
  for (const query of Object.values(HELP_TOPICS)) assert.equal((await getHelp(query,opts)).complete,true)
  const idle = /待答本任务不调查、不派发、不轮询、不代答.*仅新的相关用户输入恢复/
  const system = systemPromptSection(null,{tiers:{}}).text(), skill = await read("skills/team-work-v3/SKILL.md")
  assert.match(system,idle); assert.match(skill,idle); assert.match(dispatch.sections["T-dispatch-4"],/不调查.*不派发.*不轮询.*不代答.*仅新的相关用户输入恢复/)
  assert.match(skill,/非用户通知不恢复，其他独立任务不受此限/)
  assert.doesNotMatch(system,/sample-provider|sample-model|当前普通委派第一候选/)
  const twDef = twToolDefinition(), dDef = twDispatchDefinition({}, {})
  const compact = value=>size(json(value).replaceAll(packageRoot,"/FIXTURE-PACKAGE").replaceAll(f.projectRoot,"/FIXTURE-PROJECT"))
  const pretty = value=>size(json(value,null,2).replaceAll(packageRoot,"/FIXTURE-PACKAGE").replaceAll(f.projectRoot,"/FIXTURE-PROJECT"))
  assert.ok(size(system)<=1395); assert.ok(size(skill)<=8192); assert.ok(size(twDef.description)<=503); assert.ok(size(dDef.description)<=1167)
  assert.ok(compact(root)<13213); assert.ok(compact(dispatch)<33231)
  const measured = { root:[compact(root),pretty(root)], "tw-dispatch":[compact(dispatch),pretty(dispatch)], system:size(system), skill:size(skill), twDescription:size(twDef.description), twDispatchDescription:size(dDef.description), twParameters:compact(twDef.parameters), twDispatchParameters:compact(dDef.parameters), twDispatchOutputSchema:compact(dDef.output.schema) }
  for (const cmd of Object.keys(COMMAND_SPECS)) { const item = await getHelp({kind:"command",command:cmd},opts); measured[cmd]=[compact(item),pretty(item)] }
  for (const id of keys(HELP_TOPICS).filter(id=>id!=="tw-dispatch")) { const item=await getHelp(HELP_TOPICS[id],opts); measured[id]=[compact(item),pretty(item)] }
  t.diagnostic("UTF-8 B（帮助紧凑/美化 JSON；路径归一化）：" + json(measured))
  // 只扫描本轮新帮助、例库、Skill、配套测试、批准文档；不扫描真实配置或用户目录。
  const sensitive = /(?:\/Users\/[^\s"/]+|\/home\/[^\s"/]+|[A-Za-z]:\\Users\\[^\s"\\]+|https?:\/\/(?:10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)|\b(?:sk|api-key)-[A-Za-z0-9]{24,}\b|\b(?:Bearer|Authorization:)\s+[A-Za-z0-9._-]{30,})/i
  const scan = [...(await readdir(path.join(repo,"runtime-v3/help"))).map(file=>"runtime-v3/help/"+file), "skills/team-work-v3/SKILL.md", "docs/tool-help-governance-design.md", "dsh/settings.js", "dsh/tw-tool.js", "dsh/tw-dispatch.js", ...["help-lifecycle","help-member-review","help-recovery-ops","help-dsh-skill","tool-help-governance","repository-contract"].map(n=>"tests/"+n+".test.mjs")]
  for (const file of scan) assert.doesNotMatch(await read(file),sensitive,file+" 静态制品脱敏")
  await regression(t,["runtime-v3-rules.test.mjs","runtime-v3-rules-lazy.test.mjs"],null,["Lead","clarity"])
})

test("G9：打包列表、文件清单和所有固定资源相符，既有 IO/并发恢复回归可运行", async t => {
  const inventory = JSON.parse(await read("docs/file-inventory.json")), declared = [...inventory.newImplementation,...inventory.sharedBuild]
  const modules = (await readdir(path.join(repo,"runtime-v3/help"))).sort().map(file=>"runtime-v3/help/"+file)
  assert.equal(modules.length,11)
  const addedTests = ["help-lifecycle","help-member-review","help-recovery-ops","help-dsh-skill","tool-help-governance"].map(file=>"tests/"+file+".test.mjs")
  for (const file of [...modules,...addedTests,"docs/tool-help-governance-design.md"]) { assert.ok(declared.includes(file),"清单缺 " + file); await access(path.join(repo,file)) }
  const {stdout} = await exec("npm",["pack","--dry-run","--json","--ignore-scripts"],{cwd:repo,env:{...process.env,npm_config_cache:path.join(home,"npm-cache")},maxBuffer:2*1024*1024,timeout:60000})
  const [pack]=JSON.parse(stdout), files=new Set(pack.files.map(f=>f.path))
  for (const file of [...modules,...declared.filter(file=>file.startsWith("team-work/rules/")&&!file.endsWith("/")),"skills/team-work-v3/SKILL.md","skills/team-work-v3/references/dsh-orchestration.md","skills/clarity-guidance/output-standard.md","skills/clarity-review/references/review-rules.md"]) assert.ok(files.has(file),"发布包缺 " + file)
  assert.ok([...files].every(file=>declared.includes(file)||declared.some(entry=>entry.endsWith("/")&&file.startsWith(entry))), "发布文件必须在库存中")
  assert.equal([...files].filter(file => file.startsWith("team-work/rules/")).length, 27, "出厂规则树的 27 份文件保留")
  assert.ok(![...files].some(file=>/^(?:\.team-work|tests|docs|evals)\//.test(file)), "项目规则与其他运行数据不随包发布")
  t.diagnostic(pack.entryCount+" 个发布文件；其中 11 个新帮助文件齐备")
  await regression(t,["runtime-v3-dead-gate.test.mjs","runtime-v3-concurrency.test.mjs"],null,["迟到","并发"])
})

test("G10：零模型实施验收，批准稿及历史原件保留，盲测另期", async () => {
  const reference = await readFile(path.join(repo,"skills/team-work-v3/references/dsh-orchestration.md"))
  assert.equal(reference.length,28909)
  assert.equal(sha(reference),"b0498ab6b265d571cc4cb194a169c4b9346b5851d3f19d3198ab352a87187875")
  for (const [file, digest] of [
    ["twr-closeout-design.md", "fa5613ef44c7f1e1c5ad53d5fccb1ad12bbcc9c97785a3ba07033779158bc795"],
    ["twr-core-auth-gate-design.md", "15a6df7b426c90899f105e8b8a0cc91fb275cc459e969925022ff4aa23a4db4c"],
    ["twr-ux-simplify-design.md", "b18b839a3601566acfffad9858eb05f10be27d7479a9b64accfdf8b76be65cc2"],
  ]) assert.equal(sha(await readFile(path.join(repo, "docs", file))), digest, "批准设计冻结：" + file)
  assert.equal(sha(await readFile(path.join(repo,"docs/prompt-injection-optimization-plan.md"))),"df11fb29999be006f7c2776093af9bad158d833c7a2a881c04de855cf738978f")
  assert.equal(sha(await readFile(path.join(repo,"docs/tool-help-governance-design.md"))),"a38a5d07f00c5a76e3514d6d9371dfa5f1c71b86e7497be08a1b188b5ba5c6ff")
  const skill = await read("skills/team-work-v3/SKILL.md")
  assert.doesNotMatch(skill,/references\/|dsh-orchestration\.md/)
  // 测试自身只使用 real CLI、隔离文件和宿主替身，不调用外部模型、不执行评测批任务。
  assert.ok((await read("docs/tool-help-governance-design.md")).includes("任务5 才执行实际模型"))
})
