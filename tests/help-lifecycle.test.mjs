// 原套件按行为拆分；公共夹具不注册测试。
import { COMMAND_SPECS, accepted, assert, before, commands, confirm, examples, fixture, name, nextWave, ok, open, parseCommand, prepare, rejectedWithoutWrite, taskArgs, test, tree } from "./support/help-lifecycle.mjs"


test("生命周期帮助双入口、实际 parser 规格和示例唯一且只读",async t=>{
  const f=await fixture(t),before=await tree(f.projectRoot),root=ok(await f.call(['help']))
  assert.equal(root.complete,true);assert.ok(Buffer.byteLength(JSON.stringify(root))<=1600)
  for(const cmd of ['status','gate'])assert.match(root.commands[cmd],/必填.*--task <名>.*位置/,cmd+' 总览须明示必需任务名及位置写法')
  assert.ok(!JSON.stringify(root).includes('dispatch-abort'));const ids=new Set()
  for(const [command,detail] of Object.entries(commands)){
    const help=ok(await f.call(['help',command]));assert.equal(help.complete,true);assert.deepEqual(await f.call([command,'--help']),help);assert.deepEqual(await f.call([command,'-h']),help)
    assert.equal(help.summary,root.commands[command]);assert.equal(help.usage.includes('tw '+command),true)
    if(command==='open'){
      const note=help.notes.find(x=>x.includes('--replace'));assert.match(note,/acceptance\/constraints\/waivers\/exclusions\/scopeNotes.*字符串数组 string\[\]/)
      const argv=help.examples.find(e=>e.id==='open-example').args,index=argv.indexOf('--replace');assert.ok(index>=0,'开单示例须实际展示整槽数组')
      const replace=JSON.parse(argv[index+1]);assert.ok(Object.keys(replace).length);for(const list of Object.values(replace))assert.ok(Array.isArray(list)&&list.length&&list.every(x=>typeof x==='string'&&x.trim()))
    }
    if(command==='intent')assert.match(help.notes.join(' '),/ref:"O...".*--check-scope-changes.*failure:"F...".*withdraw:"O...".*newWaiver.*现行硬条款.*完整 waivers.*真正新增/)
    if(command==='plan')assert.match(help.notes.join(' '),/--resolve-blocked.*package\?.*action:"retry"\|"remove".*reason.*--blocked-ref.*改包写界.*--packages/)
    assert.deepEqual(help.parameters.map(p=>p.flag),Object.entries(COMMAND_SPECS[command].flags).filter(([,x])=>!x.legacyRejected&&!x.internal).map(([k])=>'--'+k))
    for(const example of detail.examples){assert.ok(!ids.has(example.id));ids.add(example.id);assert.equal(parseCommand(example.args,{allowGlobal:false}).kind,'command',example.id)}
    assert.doesNotMatch(JSON.stringify(help),/permissionClaims|--access\b|--user-direction|technical\/form|promptFull/)
  }
  assert.deepEqual(await tree(f.projectRoot),before)
})
test("只读状态与门查询如实说明实际阻碍，保持停止及零业务写入", async t => {
  const f=await fixture(t);await open(f,'implementation','--expert-review','skip');await confirm(f,await prepare(f,'--writable','docs/a.md:source'));const [owner]=await nextWave(f,'owner');
  await f.write('docs/a.md','合成原材料');accepted(await f.task('deliver','--key',owner.dispatchKey,'--outcome','delivered','--summary','核验示例','--path','docs/a.md'));await f.write('docs/a.md','合成修订材料');
  const before=await tree(f.projectRoot);
  for(const cmd of ['status','gate']){
    const result=ok(await f.task(cmd)),help=ok(await f.call(['help',cmd]));assert.match(JSON.stringify(result.receipt.blockers),/磁盘内容与登记摘要不一致/);assert.equal(result.receipt.effect,'observed');assert.equal(result.receipt.disposition,'STOP');assert.match(help.summary,/实际(?:原因|阻碍原文)/);assert.match(help.notes.join(' '),/实际阻碍原文.*完整句/);assert.ok(Buffer.byteLength(JSON.stringify(help))<=900);
  }
  assert.deepEqual(await tree(f.projectRoot),before);
})
test("生命周期 L4：开单整槽与 gap、意图答复、roles 模式、run 废弃参数、路由依据的真实拒绝", async (t) => {
  const f = await fixture(t)
  const base = ["open", "--name", name, "--objective", "整理示例"]
  const canary = "合成需求片段".repeat(600)
  const syntax = await rejectedWithoutWrite(f, [...base, "--replace", '{"acceptance":["' + canary + '",}'], "USAGE", "json-syntax", /--replace.*waivers/)
  assert.ok(!JSON.stringify(syntax).includes(canary), "不用完整原始输入纠错")
  await rejectedWithoutWrite(f, [...base, "--replace", '{"waivers":[],"waivers":["旧值"]}'], "USAGE", "replace-duplicate", /重复.*槽/)
  for(const slot of ['acceptance','constraints','waivers','exclusions','scopeNotes'])await rejectedWithoutWrite(f,[...base,'--replace',JSON.stringify({[slot]:'误把条款写成字符串'})],'USAGE','replace-shape')
  await rejectedWithoutWrite(f, [...base, "--constraint", "示例"], "USAGE", "unknown-flag", /不支持|参数|帮助/)
  await rejectedWithoutWrite(f, [...base, "--gap", '{"id":"format","question":"问一"}', "--gap", '{"id":"format","question":"问二"}'], "GAP_ID_DUPLICATE", "gap-duplicate", /唯一 id/)
  ok(await open(f))
  await rejectedWithoutWrite(f, taskArgs("intent", "--answer", "真实答复"), "USAGE", "gap-answer-pair", /--answer-gap.*--answer/)
  await rejectedWithoutWrite(f, taskArgs("roles", "--clear", "owner", "--resolve"), "USAGE", "roles-mode", /单独.*--set\/--clear/)
  await rejectedWithoutWrite(f, taskArgs("roles", "--set", 'owner={"provider":"sample-provider"}'), "USAGE", "roles-assignment", /sample-provider\/sample-model/)
  await rejectedWithoutWrite(f, taskArgs("run", "--writable", "docs/a.md:design"), "USAGE", "unknown-flag", /参数|旗标/)
  await rejectedWithoutWrite(f, taskArgs("route", "--route", "e2e", "--decision", "skip", "--basis", "  "), "USAGE", "route-basis", /非空白.*--basis/)
})

test("生命周期 L4：plan 重叠与 shape 给出不同修法，孤立 blocked-ref 拒绝；合法例可再准备", async (t) => {
  const f = await fixture(t)
  await open(f)
  await rejectedWithoutWrite(f, taskArgs("plan", "--blocked-ref", "d-fixture#v1", "--packages", "[]"), "USAGE", "plan-recovery-mode", /成对/)
  const beforeRecovery=await tree(f.projectRoot)
  const recovery=await f.task('plan','--blocked-ref','d-fixture#v1','--resolve-blocked','{"action":"resume","reason":"合成错误"}')
  assert.equal(recovery.code,'USAGE');assert.match(recovery.message,/action:"retry".*"remove".*reason.*改包写界.*--packages/);assert.deepEqual(await tree(f.projectRoot),beforeRecovery)
  const malformed = [{ id: "alpha", writable: ["docs/:design"], done: [], model: "sample-provider/sample-model" }, { id: "beta", writable: ["docs/a.md:design"], done: ["完成示例"] }]
  const rejected = await rejectedWithoutWrite(f, taskArgs("plan", "--packages", JSON.stringify(malformed)), "PLAN_REJECTED", "plan-overlap", /祖先目录不能重复授权/)
  assert.ok(rejected.issues.some((issue) => issue.rule === "plan-model"))
  assert.ok(rejected.issues.some((issue) => issue.rule === "plan-shape"))
  assert.match(rejected.fix, /model\/tier 二选一/)
  assert.match(rejected.fix,/--packages/)
  assert.equal(ok(await f.task("plan","--path","report.md")).changed,true)
})