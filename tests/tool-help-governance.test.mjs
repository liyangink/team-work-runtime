// 原套件按行为拆分；公共夹具不注册测试。
import { COMMAND_SPECS, GLOBAL_SPECS, HELP_TOPICS, NATIVE_PARAMETER_KEYS, assert, before, fixture, getHelp, good, groups, json, keys, name, parseCommand, path, read, readFile, readFileSync, refused, renderFailure, renderMemberActionHint, repo, sha, size, systemPromptSection, test, tree, tw, twDispatchDefinition, twToolDefinition } from "./support/tool-help-governance.mjs"


test("G1：实际业务 switch、唯一参数源及三组短帮助严格对齐",async t=>{
 const f=await fixture(t),data=groups(),root=good(await f.call(['help'])),source=await read('runtime-v3/cli.mjs'),body=source.split('switch (cmd) {').at(-1).split('default:')[0],cases=[...body.matchAll(/case ["']([a-z-]+)["']:/g)].map(m=>m[1]);assert.deepEqual(cases.sort(),Object.keys(COMMAND_SPECS).sort());assert.equal(root.commands['dispatch-abort'],undefined)
 for(const [cmd,spec]of Object.entries(COMMAND_SPECS)){const help=good(await f.call(['help',cmd]));assert.equal(help.complete,true);assert.deepEqual(help.examples,data[spec.group].commands[cmd].examples);assert.deepEqual(help.parameters.map(p=>p.flag),Object.entries(spec.flags).filter(([,info])=>!info.legacyRejected&&!info.internal).map(([flag])=>'--'+flag));for(const row of help.parameters){assert.ok(help.usage.includes(row.flag)||cmd==='status'||cmd==='gate'||cmd==='rules');assert.ok(row.type)}assert.doesNotMatch(json(help),/--user-direction|--access\b|permissionClaims|--technical|--form/)}
 assert.deepEqual(keys(data.native.tw.parameterDescriptions),[...NATIVE_PARAMETER_KEYS.tw].sort());assert.deepEqual(keys(data.native['tw-dispatch'].parameterDescriptions),[...NATIVE_PARAMETER_KEYS['tw-dispatch']].sort());assert.deepEqual(keys(GLOBAL_SPECS),['project-root'])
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
  
  
  
})

test("G5：公开回执只保留真实 ready、原卡和在途证据",async t=>{const def=twDispatchDefinition({},{});assert.deepEqual(keys(def.parameters.properties),['brief','note','ready','task']);assert.ok(def.output.schema.properties.nextAction.enum.includes('needs-brief'));assert.ok(def.output.schema.properties.nextAction.enum.includes('wait-prior-turn'));})

test("G6：实际错误有唯一可执行修法及完整聚合定位",async t=>{const data=groups(),f=await fixture(t);for(const [group,table]of Object.entries(data))for(const [code,entries]of Object.entries(table.fixes)){assert.equal(new Set(entries.map(e=>json(e.when))).size,entries.length,group+code);for(const entry of entries){assert.ok(entry.fix.trim());const facts={...entry.when,code,message:'合成拒绝',...(entry.when.rule?{issues:[{rule:entry.when.rule,message:'实际缺项'}]}:{})};const rendered=renderFailure(facts);assert.ok(rendered.fix);assert.equal(rendered.ok,false);assert.equal(rendered.code,code);assert.doesNotMatch(rendered.fix,/--user-direction|--access\b|permissionClaims/)}}const before=await tree(f.root);for(const argv of [['open','--name','example','--objective','目标','--access','{}'],['plan','--task','example','--packages','{'],['dispatch-plan','--task','example','--ready','r-unknown'],['decide','--task','example','--choice','bad']]){const rejected=await f.call(argv);assert.equal(rejected.ok,false);assert.ok(rejected.fix);assert.deepEqual(await tree(f.root),before)};})

test("G8：旧参考零隐式读取、原规则不被删、自定义与真实短预算",async t=>{const f=await fixture(t),reads=[],opts={...f.opts,readStaticFn(file,enc){reads.push(file);assert.doesNotMatch(file,/team-work-v3[\/]references/);return readFileSync(file,enc)},readFileFn(file,enc){assert.doesNotMatch(file,/team-work-v3[\/]references/);return readFile(file,enc)}};const root=good(await getHelp({kind:'root'},opts)),dispatch=good(await getHelp(HELP_TOPICS['tw-dispatch'],opts));assert.ok(size(json(root))<=1600);assert.ok(size(json(dispatch))<=1800);assert.ok(reads.every(f=>f.endsWith('.json')));const system=systemPromptSection(null,{tiers:{}}).text(),skill=await read('skills/team-work-v3/SKILL.md');assert.ok(size(system)<=600);assert.ok(size(skill)<=4500);assert.match(system,/待答静止/);assert.match(skill,/不轮询、不派成员/);assert.doesNotMatch(system,/当前普通委派第一候选/);for(const [name,max]of [['tw',600],['tw-dispatch',1000]]){const tool=name==='tw'?twToolDefinition():twDispatchDefinition({});assert.ok(size(tool.description)+size(json(tool.parameters))<=max)}})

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
