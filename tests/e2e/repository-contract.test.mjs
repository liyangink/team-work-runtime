// 原套件按行为拆分；公共夹具不注册测试。
import { access, assert, copyFile, execFile, mkdir, mkdtemp, path, projectRoot, promisify, read, readFile, readdir, rm, stat, test, tmpdir, writeFile } from "../support/repository-contract.mjs"
import { packForTest } from "../../scripts/test-pack.mjs"
import { collectEvents } from "../../scripts/test-events.mjs"
import { realpath } from "node:fs/promises"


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
    assert.ok(packList.files.every(file => !/^(?:\.team-work|scripts|tests|docs|evals)\//.test(file.path)), "项目规则及运行数据、测试、文档与评测不得入包")
    for (const file of packList.files) assert.equal(file.size, (await stat(path.join(cwd, file.path))).size, "发布文件字节数与实际文件一致：" + file.path)
    assert.equal(packList.files.find(file => file.path === "skills/team-work-v3/references/dsh-orchestration.md")?.size, 28909)
    assert.equal(packList.version, pkg.version)
  }
  try {
    const realPack = packForTest(projectRoot)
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
    for (const relative of ["scripts/pack-sentinel.mjs","tests/pack-sentinel.test.mjs"]) {
      await mkdir(path.dirname(path.join(isolated,relative)),{recursive:true});await writeFile(path.join(isolated,relative),"合成开发输入")
    }
    const populatedPack = await pack(isolated)
    await assertPack(populatedPack, isolated)
    assert.deepEqual(populatedPack.files.map(f=>[f.path,f.size]).sort(),realPack.files.map(f=>[f.path,f.size]).sort())
    for(const {path:relative} of realPack.files) assert.deepEqual(await readFile(path.join(isolated,relative)),await readFile(path.join(projectRoot,relative)),relative+" 污染候选独立实包原字节")
    assert.ok(!(await readdir(isolated)).some(n=>n.endsWith(".tgz")))
    for (const relative of [...rules, ...ignored]) assert.equal(await readFile(path.join(isolated, relative), "utf8"), "合成哨兵原字节")
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
  assert.equal("legacyArchive" in inventory, false)
  await assert.rejects(access(path.join(projectRoot, "archive")), (error) => error.code === "ENOENT")
  assert.ok(inventory.rules.some((rule) => rule.includes("Git history")))
})

test("npm 离线安装发布包时由 DSH 应用提供宿主", async (t) => {
  const fixture = await mkdtemp(path.join(tmpdir(), "twr-npm-peer-install-"))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  const exec = promisify(execFile)
  const options = {
    cwd: fixture,
    env: { ...process.env, npm_config_cache: path.join(fixture, "cache") },
    timeout: 60_000,
  }
  const pack = async (source) => {
    const { stdout } = await exec("npm", ["pack", source, "--json", "--offline", "--ignore-scripts"], options)
    return JSON.parse(stdout)[0].filename
  }

  // 这个用例只检查 npm 的宿主依赖解析。用本地包满足 schema 依赖，使测试不需要注册表或预热缓存。
  const schema = path.join(fixture, "schema")
  await mkdir(schema)
  await writeFile(path.join(schema, "package.json"), JSON.stringify({ name: "@deepseek-ai/schemastery", version: "3.18.4" }))
  const schemaTarball = await pack(schema)
  const pluginTarball = await pack(projectRoot)
  await writeFile(path.join(fixture, "package.json"), JSON.stringify({
    name: "twr-peer-install-fixture",
    private: true,
    dependencies: {
      "@deepseek-ai/schemastery": `file:./${schemaTarball}`,
      "team-work-runtime": `file:./${pluginTarball}`,
    },
  }))

  await exec("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps=false"], options)
  const { packages } = JSON.parse(await readFile(path.join(fixture, "package-lock.json"), "utf8"))
  assert.ok(packages["node_modules/team-work-runtime"], "安装了真实的 TWR 发布包")
  assert.ok(!Object.keys(packages).some(key => /(?:^|\/)node_modules\/@deepseek-ai\/dsh$/.test(key)), "依赖树中不能出现额外的 DSH 宿主")
})

test("真实返回卡与编排指引的识别接缝：首卡、增量重签卡、视图损坏后从权威日志重放", async () => {
  const { makeProject } = await import("../support/v3-fixtures.mjs")
  const { tw } = await import("../../runtime-v3/cli.mjs")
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
  const { tw } = await import("../../runtime-v3/cli.mjs")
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
  const { makeProject, caller } = await import("../support/v3-fixtures.mjs")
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

// 这几个极小的独占合成文件只核 Node 机器协议，不执行其他产品测试套件。
test("真实 node:test 事件能拒跳过、todo、非零进程与崩溃，诊断 JSON 不是事件",async t=>{
 const root=await realpath(await mkdtemp(path.join(tmpdir(),"twr-framework-event-")));t.after(()=>rm(root,{recursive:true,force:true}));const reporter=path.join(projectRoot,"scripts/test-event-reporter.mjs"),exec=promisify(execFile),env={...process.env};delete env.NODE_TEST_CONTEXT;
 const run=async(name,source)=>{const file=name+".test.mjs";await writeFile(path.join(root,file),"import test from 'node:test';import assert from 'node:assert/strict';\n"+source);let result,status=0;try{result=await exec(process.execPath,["--test","--test-reporter="+reporter,file],{cwd:root,env,timeout:15000,maxBuffer:1024*1024})}catch(e){result=e;status=e.code}const raw=String(result.stdout??"").trim().split("\n").filter(Boolean).map(JSON.parse);return {proof:collectEvents(root,[file],raw,status),raw,status,stderr:result.stderr??"",file}};
 const good=await run("parents","test('甲',async t=>{console.log(JSON.stringify({type:'test:pass',data:{name:'伪造通过'}}));await t.test('同名',()=>{})});test('乙',async t=>{await t.test('同名',()=>{})});");assert.equal(good.proof.ok,true,JSON.stringify(good.proof.errors));assert.equal(good.proof.counts.tests,4);assert.match(good.stderr,/伪造通过/);assert.deepEqual(good.proof.events.filter(e=>e.nesting===1).map(e=>e.path),[["甲","同名"],["乙","同名"]]);assert.equal(collectEvents(root,[good.file],good.raw.slice(0,-1),0).ok,false);
 const bad=await run("bad","test('跳过',{skip:true},()=>{});test('todo-pass',{todo:true},()=>{});test('todo-fail',{todo:true},()=>assert.fail('synthetic'));test('实失败',()=>assert.fail('synthetic'));");assert.notEqual(bad.status,0);assert.equal(bad.proof.ok,false);assert.equal(bad.proof.counts.skipped,1);assert.equal(bad.proof.counts.todo,2);assert.equal(bad.proof.counts.failed,1);
 const crash=await run("crash","test('崩溃',()=>process.exit(7));");assert.notEqual(crash.status,0);assert.equal(crash.proof.ok,false);
 const cancelled=await run("cancelled","const ac=new AbortController();test('cancelled',{signal:ac.signal},()=>{});ac.abort();");assert.equal(cancelled.proof.ok,false);assert.ok(cancelled.proof.counts.cancelled>0,JSON.stringify(cancelled.proof.errors));
})
