import { cardView,decisionView,roleModel,fixtureTw,rawPublicTw } from "./support/v3-fixtures.mjs"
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
  const call=args=>fixtureTw(args,opts)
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

test("G1：实际业务 switch、唯一参数源及三组短帮助严格对齐",async t=>{
 const f=await fixture(t),data=groups(),root=good(await f.call(['help'])),source=await read('runtime-v3/cli.mjs'),body=source.split('switch (cmd) {').at(-1).split('default:')[0],cases=[...body.matchAll(/case ["']([a-z-]+)["']:/g)].map(m=>m[1]);assert.deepEqual(cases.sort(),Object.keys(COMMAND_SPECS).sort());assert.equal(root.commands['dispatch-abort'],undefined)
 for(const [cmd,spec]of Object.entries(COMMAND_SPECS)){const help=good(await f.call(['help',cmd]));assert.equal(help.complete,true);assert.deepEqual(help.examples,data[spec.group].commands[cmd].examples);assert.deepEqual(help.parameters.map(p=>p.flag),Object.entries(spec.flags).filter(([,info])=>!info.legacyRejected&&!info.internal).map(([flag])=>'--'+flag));for(const row of help.parameters){assert.ok(help.usage.includes(row.flag)||cmd==='status'||cmd==='gate'||cmd==='rules');assert.ok(row.type)}assert.doesNotMatch(json(help),/--user-direction|--access\b|permissionClaims|--technical|--form/)}
 assert.deepEqual(keys(data.native.tw.parameterDescriptions),[...NATIVE_PARAMETER_KEYS.tw].sort());assert.deepEqual(keys(data.native['tw-dispatch'].parameterDescriptions),[...NATIVE_PARAMETER_KEYS['tw-dispatch']].sort());assert.deepEqual(keys(GLOBAL_SPECS),['project-root'])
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
      assert.deepEqual(seen,all)
      for (const argv of [["help", "help"], ["help", "clarity"], ["run", "--task", name, "--help"], ["models", "--force", "--help"], ["plan", "--packages", "--help"], ["open", "--raw-requirement", "--help"], ["restore", "--path", "--help", "--list"]]) {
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

test("G3：精简后的全部实际帮助例解析，真实业务场景覆盖确认、交付、评审与恢复",async t=>{
 const f=await fixture(t),data=groups(),seen=new Set();for(const group of COMMAND_GROUPS)for(const [cmd,d]of Object.entries(data[group].commands))for(const e of d.examples){assert.ok(!seen.has(e.id));seen.add(e.id);assert.equal(parseCommand(e.args).kind,'command',e.id);assert.equal(e.args[0],cmd)}
 const name='actual-g3',call=(cmd,...args)=>fixtureTw([cmd,'--task',name,...args],f.opts);good(await f.call(['open','--name',name,'--objective','按帮助核实际报告','--entry','code-review','--expert-review','skip','--raw-requirement','合成实际报告']));good(await call('plan','--path','docs/a.md'));const first=good(await call('dispatch-plan')),card=decisionView(first,'intent');assert.ok(card);good(await call('decide','--decision-id',card.decisionId,'--choice',String(card.choices.find(c=>c.label==='确认开始').n)));const sent=good(await call('dispatch-plan')).waves[0];await f.put('docs/a.md','原始报告');const registered=await call('deliver','--key',sent.key,'--outcome','delivered','--summary','真实原报告','--path','docs/a.md');assert.equal(registered.accepted,true);const reviewer=good(await call('dispatch-plan')).waves[0];assert.equal((await call('review','--key',reviewer.key,'--recommendation','accept','--summary','非作者独审')).accepted,true);const history=good(await call('status','--report',registered.reportId+'@'+registered.ver));assert.equal(history.payload.summary,'真实原报告');await f.put('docs/a.md','被改');const preview=await call('restore','--path','docs/a.md');assert.equal(preview.code,'RESTORE_CONFIRM_REQUIRED');good(await call('restore','--path','docs/a.md','--confirm','--preview-token',preview.previewToken,'--user-quote','确认该真实预览且无旧写者，恢复原文件'));assert.equal(await readFile(path.join(f.projectRoot,'docs/a.md'),'utf8'),'原始报告')
 await regression(t,['help-lifecycle.test.mjs','help-member-review.test.mjs','help-recovery-ops.test.mjs'],null,['短例','交付例','评审例','低频运维'])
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
  for(const [outcome,hasWritable,recheck,hasBase] of [["delivered",true,false,false],["delivered",false,false,false],["blocked",true,false,true],["delivered",false,true,true],["delivered",false,false,true]]){
    const action=renderMemberActionHint({task:name,key:"d1-fixture",role:"owner",outcome,hasWritable,baseline:{paths:hasBase?["docs/a.md"]:[]},recheck});assert.match(action,/--key d1-fixture/);assert.ok(action.includes("--outcome "+outcome));assert.equal(action.includes("--path "),outcome==="delivered"&&!recheck&&(hasWritable||hasBase))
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
    assert.match(history.note??history.message??"",/停写.*另开.*重新授权/)
  }
  for (const [command, ...argv] of [
    ["roles", "--resolve"],
    ["intent", "--answer-gap", "same", "--answer", "不得猜题"],
    ["intent", "--answer-gap", "unique", "--answer", "唯一的实际答复"],
    ["plan", "--writable", "docs/a.md:design"],
  ]) refused(await legacy.task(command, ...argv), "TASK_HISTORY_ONLY")
  assert.deepEqual(await tree(legacy.root), before, "历史查询及拒绝不得修改任何原字节或创建卡片")
  // 角色状态改由权威日志重放：不再验证直接编辑 agents.json 就能修改有效角色。
  await regression(t, ["runtime-v3-cli.test.mjs"], "治理 P0|角色已固化时热配置不自动改健康角色|角色账本派生视图|tw roles --clear 与 --resolve", ["治理 P0-3", "治理 P0-4/1/2", "治理 P0-6/P2", "治理 P0-4：唯一冻结正文", "角色已固化时热配置不自动改健康角色", "角色账本派生视图", "tw roles --clear 与 --resolve"])
  await regression(t, ["runtime-v3-dsh.test.mjs"], "首推返回可恢复 INTAKE_ROLES_UNRESOLVED|新协议角色缓存缺失不按现配重选", ["首推返回可恢复 INTAKE_ROLES_UNRESOLVED", "新协议角色缓存缺失不按现配重选"])
  await regression(t, ["dsh-dispatch.test.mjs"], "缺冻结标记、摘要损坏|冷续派按旧上下文选择|规则字段变化不改变|冷续投重验期间", ["缺冻结标记、摘要损坏", "冷续派按旧上下文选择", "规则字段变化不改变"])
})

test("G5：公开回执只保留真实 ready、原卡和在途证据",async t=>{const def=twDispatchDefinition({},{});assert.deepEqual(keys(def.parameters.properties),['brief','note','ready','task']);assert.ok(def.output.schema.properties.nextAction.enum.includes('needs-brief'));assert.ok(def.output.schema.properties.nextAction.enum.includes('wait-prior-turn'));await regression(t,['dsh-dispatch.test.mjs','dsh-subagent-session.test.mjs','runtime-v3-waves-regression.test.mjs'],null,['冻结','冷会话','写者'])})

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
  const cases=[{label:"仅任务名",params:{task:name}},{label:"标签",params:{task:name,note:"示例"}},{label:"实际 ready/brief",params:{task:name,ready:"r-fixture",brief:{owner:"实际业务指令"}}}]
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
    invalid(dispatchDef.output.schema,{...publicStopped,nextAction:"guess-create"},"未知 nextAction 不能通过")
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
      assert.deepEqual(dispatchCalls.at(-1),params.ready?[...base,"--ready",params.ready,"--brief",JSON.stringify(params.brief)]:base,label+" CLI 语义不变")
      assert.deepEqual(params,original,label + " 输入未被改写")
    }
    assert.equal(dispatchCalls.length,cases.length)
    for(const params of rejected){invalid(dispatchDef.parameters,params,"退役字段或错误类型");const r=await dispatchDef.execute(params,context);assert.equal(r.code,"USAGE");assert.equal(r.receipt.effect,"not-applied")}
    // DSH 0.2.2-rc.5 的动态键对象 schema 仅支持布尔 additionalProperties；槽值由生产 execute 验证。
    const badBrief={task:name,ready:"r-fixture",brief:{owner:3}};valid(dispatchDef.parameters,badBrief,"真实宿主允许动态槽对象");const badValue=await dispatchDef.execute(badBrief,context);assert.equal(badValue.code,"USAGE");assert.equal(badValue.receipt.effect,"not-applied")
    assert.equal(dispatchCalls.length,cases.length,"退役字段和非法槽值不会抵达 CLI")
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

test("G6：实际错误有唯一可执行修法及完整聚合定位",async t=>{const data=groups(),f=await fixture(t);for(const [group,table]of Object.entries(data))for(const [code,entries]of Object.entries(table.fixes)){assert.equal(new Set(entries.map(e=>json(e.when))).size,entries.length,group+code);for(const entry of entries){assert.ok(entry.fix.trim());const facts={...entry.when,code,message:'合成拒绝',...(entry.when.rule?{issues:[{rule:entry.when.rule,message:'实际缺项'}]}:{})};const rendered=renderFailure(facts);assert.ok(rendered.fix);assert.equal(rendered.ok,false);assert.equal(rendered.code,code);assert.doesNotMatch(rendered.fix,/--user-direction|--access\b|permissionClaims/)}}const before=await tree(f.root);for(const argv of [['open','--name','example','--objective','目标','--access','{}'],['plan','--task','example','--packages','{'],['dispatch-plan','--task','example','--ready','r-unknown'],['decide','--task','example','--choice','bad']]){const rejected=await f.call(argv);assert.equal(rejected.ok,false);assert.ok(rejected.fix);assert.deepEqual(await tree(f.root),before)};await regression(t,['help-member-review.test.mjs'],null,['交付聚合拒绝','Challenger 形状'])})

test("G7：审查、现行授权与确认新鲜度保留，未指定走默认边、已指定取最新确认选择", async t => {
  // 15 格及两种成员作用域复用真实评审夹具；旧卡、新鲜度、恢复/刷新使用已有锁内回归。
  await regression(t, ["help-member-review.test.mjs", "runtime-v3-intent-contract.test.mjs", "runtime-v3-core.test.mjs"], null, ["Expert 五种唯一技术结论", "多包 scope 只允许已审有效包", "同字节直接过门", "裁决新鲜度", "人工门新鲜度"])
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
    await initTask({ projectRoot: p.projectRoot, name, objective: "合成路线回归", entry, completion: {mode:"workflow"}, workflowDigest: workflow.version, stages: workflow.stages.map(s => s.id), intent: {rawRequirement:latest === null ? "未指定 E2E" : "按有据的最新实际选择执行或跳过 E2E", scope:{entry,outputs:relevant.outputs},routeRequests,successors:access.successors} })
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
    assert.equal((await p.task("review","--key",expert.dispatchKey,"--verdict","accept","--summary","技术核验；核对合成制品，按实际门禁继续")).accepted,true)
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
    assert.ok(!(gate.receipt.blockers??[]).some(b=>b.route===route))
    const result = good(await advance())
    assert.equal(result.stage,target,json(result))
    assert.equal(good(await p.task("run")).stage,target)
    assert.equal((await routeRows()).length,latest === null ? 0 : 2,"走边不另造路线决定")
  }
})

test("G8：旧参考零隐式读取、原规则不被删、自定义与真实短预算",async t=>{const f=await fixture(t),reads=[],opts={...f.opts,readStaticFn(file,enc){reads.push(file);assert.doesNotMatch(file,/team-work-v3[\/]references/);return readFileSync(file,enc)},readFileFn(file,enc){assert.doesNotMatch(file,/team-work-v3[\/]references/);return readFile(file,enc)}};const root=good(await getHelp({kind:'root'},opts)),dispatch=good(await getHelp(HELP_TOPICS['tw-dispatch'],opts));assert.ok(size(json(root))<=1600);assert.ok(size(json(dispatch))<=1800);assert.ok(reads.every(f=>f.endsWith('.json')));const system=systemPromptSection(null,{tiers:{}}).text(),skill=await read('skills/team-work-v3/SKILL.md');assert.ok(size(system)<=600);assert.ok(size(skill)<=4500);assert.match(system,/待答静止/);assert.match(skill,/不轮询、不派成员/);assert.doesNotMatch(system,/当前普通委派第一候选/);for(const [name,max]of [['tw',600],['tw-dispatch',1000]]){const tool=name==='tw'?twToolDefinition():twDispatchDefinition({});assert.ok(size(tool.description)+size(json(tool.parameters))<=max)}await regression(t,['runtime-v3-rules.test.mjs','runtime-v3-rules-lazy.test.mjs'],null,['三层','热变','Lead'])})

test("G9：真实发布包固定资源及并发停写回归（库存最终同步属 P4）",async t=>{const {stdout}=await exec('npm',['pack','--dry-run','--json','--ignore-scripts'],{cwd:repo,env:{...process.env,npm_config_cache:path.join(home,'npm-cache'),npm_config_offline:'true'},maxBuffer:2*1024*1024,timeout:60000}),[pack]=JSON.parse(stdout),files=new Set(pack.files.map(f=>f.path));for(const file of (await readdir(path.join(repo,'runtime-v3/help'))).map(f=>'runtime-v3/help/'+f))assert.ok(files.has(file),file);for(const file of ['runtime-v3/domain/lease.mjs','dsh/tw-dispatch.js','skills/team-work-v3/SKILL.md','skills/team-work-v3/references/dsh-orchestration.md'])assert.ok(files.has(file),file);assert.ok(!files.has('runtime-v3/domain/access.mjs'));assert.equal([...files].filter(f=>f.startsWith('team-work/rules/')).length,27);assert.ok(![...files].some(f=>/^(?:tests|docs|evals|\.team-work)\//.test(f)));await regression(t,['runtime-v3-dead-gate.test.mjs','runtime-v3-concurrency.test.mjs'],null,['迟到','并发'])})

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
  assert.match(skill,/references\/dsh-orchestration\.md/);assert.ok(size(skill)<=4500)
  // 测试自身只使用 real CLI、隔离文件和宿主替身，不调用外部模型、不执行评测批任务。
  assert.ok((await read("docs/tool-help-governance-design.md")).includes("任务5 才执行实际模型"))
})
