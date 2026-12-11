import { packForTest } from "../../scripts/test-pack.mjs"
// 原套件按行为拆分；公共夹具不注册测试。
import { COMMAND_GROUPS, access, assert, before, cardView, chmod, classifyHelpQuery, config, createRequire, decisionView, exec, fixture, fixtureTw, good, groups, helpQueries, home, initTask, isStrictReadOnlyHelpArgs, json, mkdir, name, parseCommand, path, pathToFileURL, read, readFile, readdir, realpath, refused, repo, taskArgs, test, tree, twDispatchDefinition, twToolDefinition } from "../support/tool-help-governance.mjs"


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
  // 外部回归由同轮组清单核对。
  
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
 
})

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
  const {project}=await import("../../runtime-v3/shell/public-view.mjs")
  const stopped={ok:true,task:name,stage:"design",status:"awaiting-user",stop:"awaiting-user",waves:[],pendingDecisions:[{decisionId:"dec-g5-fixture",kind:"human-gate",question:"合成待验收材料",choices:[{n:1,label:"accept",desc:"接受"}],readiness:"确认时重验"}],receipt:{effect:"observed",blockers:[],exit:{kind:"WAIT_USER",message:"等待用户实际答复"}}}
  const {attachReceipt}=await import("../../runtime-v3/help/errors.mjs")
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

test("G7：审查、现行授权与确认新鲜度保留，未指定走默认边、已指定取最新确认选择", async t => {
  // 外部评审回归由同轮组清单核对。
  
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

test("G9：真实发布包固定资源及并发停写回归（库存最终同步属 P4）",async t=>{const pack=packForTest(repo),files=new Set(pack.files.map(f=>f.path));for(const file of (await readdir(path.join(repo,'runtime-v3/help'))).map(f=>'runtime-v3/help/'+f))assert.ok(files.has(file),file);for(const file of ['runtime-v3/domain/lease.mjs','dsh/tw-dispatch.js','skills/team-work-v3/SKILL.md','skills/team-work-v3/references/dsh-orchestration.md'])assert.ok(files.has(file),file);assert.ok(!files.has('runtime-v3/domain/access.mjs'));assert.equal([...files].filter(f=>f.startsWith('team-work/rules/')).length,27);assert.ok(![...files].some(f=>/^(?:scripts|tests|docs|evals|\.team-work)\//.test(f)));})
