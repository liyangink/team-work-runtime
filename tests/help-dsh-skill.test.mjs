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

test("总览和实际派发 help 无规则读取；缺资源可诊断",async t=>{
 const f=await fixture(t),overview=await tw(['help'],f.options);assert.equal(overview.complete,true);assert.ok(bytes(overview)<=1600)
 assert.deepEqual(Object.keys(overview.commands).sort(),[...KNOWN_COMMANDS].filter(n=>n!=='dispatch-abort').sort())
 for(const args of [['-h'],['--help'],['help','-h'],['help','--help']])assert.deepEqual(await tw(args,f.options),overview)
 const dispatch=await tw(['help','tw-dispatch'],f.options);assert.ok(bytes(dispatch)<=1800);assert.deepEqual(Object.keys(dispatch.parameters),['task','ready','brief','note']);assert.match(dispatch.notes.join(' '),/open、plan 后先调 tw-dispatch\(\{task\}\) 签意图卡或取 ready/);assert.match(dispatch.notes.join(' '),/准备回执不是卡，绝不口头代卡/);assert.match(dispatch.notes.join(' '),/wait-children/);assert.match(dispatch.notes.join(' '),/wait-prior-turn/);assert.match(dispatch.notes.join(' '),/立即向用户一句话简报并结束本轮/);for(const word of ['WAIT_MEMBER','tw status','list_agents','send_message','重复派发'])assert.ok(dispatch.notes.join(' ').includes(word),word);assert.deepEqual(f.ruleReads,[]);assert.deepEqual(f.dirReads,[]);assert.deepEqual(await readdir(f.projectRoot),[])
 const fixturePath=path.join(f.packageRoot,'runtime-v3/help/topics.json');await writeFile(fixturePath,'损坏');const degraded=await tw(['help','tw-dispatch'],f.options);assert.equal(degraded.complete,false);assert.ok(degraded.diagnostics?.length)
})
test("Lead 合并规则只由显式 rules 取得，保留项目增量及固定接口指路",async t=>{
 const f=await fixture(t,{rules:true}),base=await tw(['rules','lead'],f.options);assert.equal(base.ok,true);assert.match(base.leadRule,/lease\/1/)
 const lead=path.join(f.projectRoot,'.team-work/rules/lead');await mkdir(lead,{recursive:true});await writeFile(path.join(lead,'README.md'),'项目追加：保留原用户选择。');const merged=await tw(['rules','lead'],f.options);assert.ok(merged.leadRule.includes('项目追加：保留原用户选择。'));assert.ok(merged.leadRule.includes(base.leadRule))
 const point=await tw(['rules','lead','dispatch'],f.options);assert.match(point.leadRule,/lease\/1/);assert.match(point.leadRule,/不复述派单/)
 const help=await tw(['help','rules'],f.options);assert.match(help.notes.join(' '),/仅排查规则源/);assert.deepEqual(help.examples[0].args,['rules','lead','dispatch'])
 const overview=await tw(['help'],f.options);assert.ok(!JSON.stringify(overview).includes('项目追加'));assert.equal((await tw(['help','lead'],f.options)).ok,false)
})
test("原生参数、系统段和实际套件预算",async()=>{
 const regular=twToolDefinition(),dispatch=twDispatchDefinition({});assert.deepEqual(Object.keys(regular.parameters.properties),['args']);assert.deepEqual(Object.keys(dispatch.parameters.properties),['task','ready','brief','note']);assert.equal(dispatch.parameters.additionalProperties,false)
 assert.ok(Buffer.byteLength(decisionTableText())<=600);assert.equal(systemPromptSection({},{}).text(),decisionTableText());assert.match(decisionTableText(),/原卡原序号/);assert.match(decisionTableText(),/待答静止/);assert.match(decisionTableText(),/不得继续委派/);assert.match(decisionTableText(),/不另调 clarity、不猜规则路径/);assert.match(decisionTableText(),/查材料只读指定业务文件及公开回执，不扫任务根、任务内部或宿主 profile；仅有旧摘要就比较，不另搜正文/);assert.match(regular.description,/先 status <task> 取实际 reportId@ver，再 status <task> --report <reportId@ver>.*restore --task <task> --path <文件> --list/);assert.match(regular.description,/dispatch-plan\/--emit-delivery 仅终端/)
 assert.match(dispatch.description,/brief/);assert.match(dispatch.description,/待答停止/)
 for(const description of [dispatch.description,nativeDescription('tw-dispatch',{readStaticFn(){throw Error('合成资源缺失')}}).description]){assert.match(description,/open、plan 后先调 tw-dispatch\(\{task\}\) 签意图卡或取 ready，绝不口头代卡/);assert.match(description,/无报告的 finished\/settled\/inactive 通知也直接输出最终答复并停轮，不再调用工具/);assert.match(description,/wait-children.*wait-prior-turn.*WAIT_MEMBER/);assert.match(description,/立即向用户一句话简报并结束本轮/);for(const word of ['tw status','list_agents','send_message','重复派发'])assert.ok(description.includes(word),word)}
})
test("公共 CLI 和原生真实错参取得对应修法，平台错误目录覆盖实际 TW_* 发射码", async t => {
  const root = await temp(t)
  const opts = { projectRoot: root, userRulesRoot: null }
  const unknown = await tw(["help", "clarity"], opts)
  assert.equal(unknown.code, "USAGE")
  assert.match(unknown.fix,/tw help/);assert.equal((await tw(["rules","lead"],opts)).ok,true)
  const badBoolean = await tw(["archive", "--task", "demo-task", "--confirm", "false"], opts)
  assert.equal(badBoolean.code, "USAGE")
  assert.ok(badBoolean.fix)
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
    assert.ok(failure.fix);assert.equal(failure.receipt.effect,"not-applied")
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
  assert.match(createdUnknown.fix,/仅确定合法安全出口才恢复.*不换 ID/)
})

test("主 Skill 不超过 4500 B，入口/角色/授权/实际 ready 与低频引用自足",async()=>{
 const text=await readFile(path.join(repo,'skills/team-work-v3/SKILL.md'),'utf8');assert.ok(Buffer.byteLength(text)<=4500);for(const word of ['research','design','implementation','code-review','test','Lead','Owner','Challenger','Expert','ready','brief','deliver','review','--user-quote','待用户','不轮询','指向不明','references/dsh-orchestration.md'])assert.ok(text.includes(word),word);assert.doesNotMatch(text,/--user-direction|--access|--technical|permissionClaims/)
 assert.match(text,/wait-children（WAIT_MEMBER）/);assert.match(text,/wait-prior-turn/);assert.match(text,/立即向用户一句话简报并结束本轮/);for(const word of ['tw status','list_agents','send_message','重复派发'])assert.ok(text.includes(word),word);assert.match(text,/同轮无报告的宿主通知也停，不再用工具/);assert.match(text,/不另调 clarity、不猜规则路径/);assert.match(text,/禁止例行调用全量 tw rules lead/);assert.match(text,/仅排查规则源时按具体时点/);assert.doesNotMatch(text,/规则入口 tw rules lead/);
 const cardGuide=text.split('\n').find(line=>line.startsWith('3. '));assert.match(cardGuide,/呈卡时每个角色的模型、推理强度与来源均须逐行完整写出，不因同源省略/);assert.match(cardGuide,/open 准备合同，plan 准备写界\/包计划.*先调 tw-dispatch\(\{task\}\) 签意图卡或取 ready，绝不口头代卡/);assert.match(text,/tw plan --task sample --path report\.md\n- tw-dispatch\(\{task:"sample"\}\) 签卡；呈用户获答后：tw decide/)
 assert.equal(Buffer.byteLength(await readFile(path.join(repo,'skills/team-work-v3/references/dsh-orchestration.md'),'utf8')),28909)
})

test('三份当前低频参考的实际 argv、单 verdict 与公开确认事实形状一致',async t=>{
  const {parseCommand}=await import('../runtime-v3/help/parse.mjs'),{makeProject,caller,openTaskRaw,rawPublicTw,decisionView}=await import('./support/v3-fixtures.mjs')
  const files=['rules','scenarios','topology-and-cost'],docs=new Map(),examples=[]
  for(const file of files){const text=await readFile(path.join(repo,'skills/team-work-v3/references',file+'.md'),'utf8');docs.set(file,text);assert.doesNotMatch(text,/--technical\b|--form\b|--user-direction|--access\b|factsVersion:\s*[12]\b|leadGeneralRules|tw help clarity|beforeSha256|afterSha256|facts\.missing|\bcoverage\b|\bpresentation\b|candidatePlan/);const lines=[...text.matchAll(/^\["[^\n]+\]$/gm)].map(m=>JSON.parse(m[0]));assert.ok(lines.length,file);for(const argv of lines){assert.equal(parseCommand(argv).kind,'command',JSON.stringify(argv));examples.push(argv)}}
  for(const command of ['plan','refresh-artifacts','review','restore','dispatch-plan','status','decide','roles','rules'])assert.ok(examples.some(x=>x[0]===command),command)
  const root=await makeProject();t.after(()=>rm(root,{recursive:true,force:true}));const name='current-reference',call=caller(root),raw=(cmd,...args)=>rawPublicTw([cmd,'--task',name,...args],{projectRoot:root}),story=docs.get('scenarios'),rules=docs.get('rules')
  const readRule=await rawPublicTw(['rules','lead','decision'],{projectRoot:root});assert.equal(readRule.ok,true);for(const key of ['leadRule','sourceFiles','complete']){assert.ok(Object.hasOwn(readRule,key));assert.ok(rules.includes(key))}
  await openTaskRaw(root,name,{extra:['--expert-review','skip','--replace',JSON.stringify({acceptance:['真实验收'],constraints:['真实必要条件'],waivers:['无需上线'],exclusions:['禁止部署']})]});await call(['plan','--task',name,'--path','a.md']);const issued=await raw('dispatch-plan'),card=decisionView(issued,'intent');assert.equal(issued.viewVersion,2);assert.equal(card.factsVersion,3)
  for(const key of ['kind','factsVersion','facts','choices','decisionId','readinessCode','readiness']){assert.ok(Object.hasOwn(card,key),key);assert.ok(story.includes(key),key)}
  for(const key of ['acceptance','constraints','waivers','exclusions','scope','roles','singleOwner','rawRequirement']){assert.ok(Object.hasOwn(card.facts.contract,key),key);assert.ok(story.includes(key),key)}
  const chosen=card.choices.find(x=>x.label==='确认开始');assert.ok(chosen);assert.equal((await raw('decide','--decision-id',card.decisionId,'--choice',String(chosen.n))).ok,true);const ready=await raw('status');assert.ok(ready.ready.slots[0]);const sent=await call(['dispatch-plan','--task',name]);assert.equal(sent.waves.length,1);await writeFile(path.join(root,'a.md'),'真实前版');const delivered=await call(['deliver','--task',name,'--key',sent.waves[0].dispatchKey,'--outcome','delivered','--summary','真实材料','--path','a.md']);assert.equal(delivered.accepted,true)
  await writeFile(path.join(root,'a.md'),'实际新版');const refresh=decisionView(await raw('refresh-artifacts','--reason','依据实际用户方向准备刷新'),'artifact-refresh');assert.equal(refresh.factsVersion,3);const effect=refresh.facts.effect;assert.ok(effect.previousReportId);const row=effect.changes[0];assert.equal(row.path,'a.md');assert.equal(row.bytesChanged,true);for(const key of ['changes','bytesChanged','before','after','previousReportId','previousVer'])assert.ok(story.includes(key),key)
})
