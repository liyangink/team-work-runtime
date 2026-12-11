// 原套件按行为拆分；公共夹具不注册测试。
import { actualChoice, assert, before, commands, confirm, decisionView, examples, fixture, ok, open, path, prepare, readFile, rejectedWithoutWrite, taskArgs, test, tree } from "../support/help-lifecycle.mjs"

test("生命周期短例在实际隔离任务完整执行（准备、意图、原卡、投递、只读状态）",async t=>{
  const f=await fixture(t),ex=(cmd,id)=>commands[cmd].examples.find(e=>!id||e.id===id).args
  const call=async(cmd,id)=>f.call(ex(cmd,id))
  ok(await call('open'));ok(await call('intent'));ok(await call('plan'))
  let card=decisionView(ok(await call('dispatch-plan')),'intent');assert.ok(card);assert.equal(card.factsVersion,3)
  const before=await tree(f.projectRoot);ok(await call('status'));ok(await call('gate'));assert.deepEqual(await tree(f.projectRoot),before)
  const decision=ex('decide').map(a=>a==='dec-example'?card.decisionId:a);ok(await f.call(decision))
  const sent=ok(await call('dispatch-plan'));assert.equal(sent.waves.length,1)
  const journal=JSON.parse('['+(await readFile(path.join(f.projectRoot,'.team-work/tasks/sample/journal.jsonl'),'utf8')).trim().split('\n').join(',')+']');assert.equal(journal.filter(e=>e.type==='dispatched').length,1)
  assert.equal(journal.find(e=>e.type==='dispatched').detail.lease.key,sent.waves[0].key)
})

test("生命周期 L4：决定必须绑定实际卡，非法 amend 与已决异序号不改变事实", async (t) => {
  const f = await fixture(t)
  await open(f)
  const card = await prepare(f, "--writable", "docs/a.md:design")
  const choice = actualChoice(card, (item) => item.label==="确认开始")
  await rejectedWithoutWrite(f, taskArgs("decide", "--choice", choice), "DECISION_STALE", "decision-id", /原被答卡 ID.*原 n/)
  await rejectedWithoutWrite(f, taskArgs("decide", "--decision-id", card.decisionId, "--choice", choice, "--user-quote","合成答复","--amend",'{"objective":"新目标"}'), "USAGE", "decide-amend", /仅实际 human-gate rework/)
  await confirm(f, card)
  const other = actualChoice(card, (item) => item.grant === "revise-intake")
  await rejectedWithoutWrite(f, taskArgs("decide", "--decision-id", card.decisionId, "--choice", other), "DECISION_STALE", "decision-choice", /同 ID 同序号/)
})