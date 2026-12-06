// v3 测试共享夹具：目录/定义/日志种子，压缩各测试文件的重复搭建
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { tw,executeDispatchCommand } from "../../runtime-v3/cli.mjs"
import { invocation,withHostInvocation,withDispatchInvocation } from "../../runtime-v3/domain/caller-context.mjs"
import { project } from "../../runtime-v3/shell/public-view.mjs"
import {renderFailure} from "../../runtime-v3/help/errors.mjs"
import { loadTask, withOwnerLock } from "../../runtime-v3/store.mjs"
import { commitRecipe } from "../../runtime-v3/persistence/commit-recipe.mjs"
import { authorizeDispatch } from "../../runtime-v3/domain/access.mjs"
import { deliverBaselines } from "../../runtime-v3/waves.mjs"
import { reviewRequirements } from "../../runtime-v3/domain/evidence.mjs"
import { currentStageOf } from "../../runtime-v3/derive.mjs"
import { digestBytes } from "../../runtime-v3/domain/digests.mjs"

export const FIX_WORKFLOW = {
  terminalStages: ["code-review"],
  gates: [],
  stages: [{ id: "code-review", label: "代码审查", outputs: ["code-review"], teamScene: "code-review" }],
  edges: [],
}
export const FIX_POLICY = { maxAutonomousRounds: 3, costWeights: { junior: 1, senior: 10, expert: 50 }, riskTiers: { critical: "expert", high: "senior" }, roles: { owner: "junior", challenger: "senior", expert: "expert" }, scenes: { "code-review": { core: true } } }

// dispatch-plan 在派发点校验调用快照。本进程默认提供完整三档；
// 个别测试文件可覆盖 TW_DSH_CONFIG，隔离测试负责恢复环境。
process.env.TW_DSH_CONFIG = JSON.stringify({
  "entryId": "team-work-dsh",
  "profile": "fixture-profile",
  "tiers": {
    "junior": {
      "provider": "fx-junior",
      "model": "fx-junior"
    },
    "senior": {
      "provider": "fx-senior",
      "model": "fx-senior"
    },
    "expert": {
      "provider": "fx-expert",
      "model": "fx-expert"
    }
  }
})

// 夹具策略补 roles 兜底段：open 初始化三角色 ModelRef 需要（缺 roles.expert 即 unresolved，属被测语义，
// 夹具统一提供合法默认，个别用例可显式覆盖）。
export function fixturePolicy(policy = FIX_POLICY) {
  if (!policy) return policy
  return { roles: { owner: "junior", challenger: "senior", expert: "expert" }, ...policy }
}

export async function makeProject({ workflow = FIX_WORKFLOW, policy = FIX_POLICY } = {}) {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "tw-fx-"))
  const effectivePolicy = fixturePolicy(policy)
  if (workflow) await mkdir(path.join(projectRoot, "workflow/definitions"), { recursive: true }).then(() => writeFile(path.join(projectRoot, "workflow/definitions/engineering.json"), JSON.stringify(workflow)))
  if (effectivePolicy) await mkdir(path.join(projectRoot, "team-work/policies"), { recursive: true }).then(() => writeFile(path.join(projectRoot, "team-work/policies/default.json"), JSON.stringify(effectivePolicy)))
  return projectRoot
}

// 既有业务链夹具的「先准备范围，再推进」简写仅在测试中展开成两次真实调用。
// --fixture-plan 是夹具标记，绝不进入产品 parser；故旧公开参数仍可直接做反例。
// 只从本次收到的公开列表取唯一一张卡；多卡测试须显式选 ID，不以队首冒充答复。
export function decisionView(result,selector){
 const all=[...(result?.pendingDecisions??[]),...(result?.staleDecisions??[])],matching=selector?all.filter(c=>c.decisionId===selector||c.kind===selector):all
 if(matching.length===1)return matching[0]
 if(!selector&&result?.pendingDecisions?.length===1)return result.pendingDecisions[0]
 if(!selector&&matching.filter(c=>c.prepared).length===1)return matching.find(c=>c.prepared)
 return undefined
}
// 许多旧业务测试同时核停止状态和所示卡，集中在测试层选取上下文；不制造私有 binding/grant。
export function cardView(result,selector){if(!result)return result;const card=decisionView(result,selector);const context={...result,...(result.receipt?{blockers:result.receipt.blockers}:{}),...(result.registered&&!result.manifest?{manifest:result.registered.map(r=>r.path)}:{})};return card?{...context,...card,blockers:[...(result.receipt?.blockers??[]),...(card.blockers??[])],stale:result.staleDecisions?.some(c=>c.decisionId===card.decisionId)??false,...(card.facts?.question!==undefined?{question:card.facts.question}:{}),...(card.facts?.gate?{gateId:card.facts.gate}:{}),...(card.facts?.routeSelection?{routeSelection:card.facts.routeSelection}:{}),...(card.facts?.modelChange?{requiresFreshSession:card.facts.modelChange}:{}),...(card.facts?.roundLimit?{roundLimit:card.facts.roundLimit}:{}),...(card.facts?.expertWait?{expertWait:card.facts.expertWait}:{}),...(card.facts?.acceptance?{sealClaims:card.facts.acceptance}:{}),...(card.facts?.signers?{signers:card.facts.signers}:{})}:context}
export const roleModel=(result,role)=>Array.isArray(result.roles)?result.roles.find(r=>r.role===role)?.modelRef:result.roles?.[role]
export async function fixtureConfirmRecovery(call,argv){const preview=await call(argv.filter(a=>a!=='--fixture-confirm'&&a!=='--confirm'));if(!preview.previewToken)return preview;return call([...argv.filter(a=>a!=='--fixture-confirm'&&a!=='--confirm'),'--confirm','--preview-token',preview.previewToken])}
// 宿主夹具明确走真正私有推进入口；只把私有工作单给测试投递器，不要求普通 tw 暴露。
async function fixturePort(argv,options){
 const inv=invocation();if(!inv?.caller||!['dispatch-plan','dispatch-abort','agent-map'].includes(argv[0]))return tw(argv,options)
 let r;try{r=await withDispatchInvocation(inv.caller,inv.config,()=>executeDispatchCommand(argv,options))}catch(error){r=renderFailure({command:argv[0],surface:"tw-dispatch",code:error.code??"RUNTIME_ERROR",message:error.message,effect:error.effect??"not-applied"})}const v=project(r,{command:argv[0],surface:'tw-dispatch'});return {...v,...(r.waves?{waves:r.waves}:{}),...(r.inflight?{inflight:r.inflight}:{}),...(r.card?.status&&!v.status?{status:r.card.status}:{})}
}
export function nativeFixtureCall(projectRoot,sessionId,parentSession=null,config){return argv=>withHostInvocation({sessionId,parentSession,cwd:projectRoot},config??JSON.parse(process.env.TW_DSH_CONFIG),()=>fixtureTw(argv,{projectRoot}))}
async function fixtureInvoke(argv,options={}){
  if(argv.includes('--fixture-confirm'))return fixtureConfirmRecovery(a=>fixturePort(a,options),argv)

  if(argv.includes('--fixture-retire')){
    const args=argv.filter(a=>a!=='--fixture-retire'),task=args[args.indexOf('--task')+1],wave=args[args.indexOf('--wave')+1],reason=args[args.indexOf('--reason')+1],root=path.join(options.projectRoot,'.team-work/tasks',task),journal=(await readFile(path.join(root,'journal.jsonl'),'utf8')).trim().split('\n').map(JSON.parse),registry=journal.findLast(e=>e.type==='registry-committed')?.detail.registry??{mappings:{}}
    const rows=journal.filter(e=>e.type==='dispatched'&&e.detail.waveId===wave&&e.detail.role==='owner'&&e.detail.writable?.length&&!registry.mappings[e.detail.key]&&!journal.some(x=>x.type==='dispatch-aborted'&&x.detail.key===e.detail.key)&&e.detail.originSurface!=='NativeBound').filter(e=>!journal.some(x=>x.type==='report-committed'&&x.detail.dispatchKey===e.detail.key)).map(e=>({key:e.detail.key,neverSent:true,basis:'该测试只调用终端 API 生成原单，夹具未转发本单或留待送项'}))
    if(args.includes('--user-direction'))return fixturePort(args,options)
    return fixturePort([...args,'--user-direction',JSON.stringify({quote:'测试 Human 核实实际退役及每一缺项 '+rows.map(r=>r.key).join('、'),fields:{retire:{wave,reason,unmapped:rows}}})],options)
  }
  if(argv[0]!=='dispatch-plan'||!argv.includes('--fixture-plan'))return fixturePort(argv,options)
  const task=argv[argv.indexOf("--task")+1],ranges=[],advance=[],direction=[]
  for(let i=0;i<argv.length;i++){
    if(argv[i]==="--fixture-plan")ranges.push(argv[++i])
    else if(argv[i]==="--user-direction")direction.push("--user-direction",argv[++i])
    else advance.push(argv[i])
  }
  // 完整工作流必须先真实跨边，不能在上阶段预写下阶段范围。
  const gate=await fixturePort(["gate","--task",task],options)
  if(gate.passed&&gate.transition?.kind==="advance"){
    const moved=await fixturePort(advance,options)
    if(moved.stage===gate.stage||moved.code!=="DISPATCH_INPUT_REQUIRED")return moved
  }
  const prepared=await fixturePort(["plan","--task",task,...(ranges.length===1&&ranges[0]==="none"?["--no-files"]:ranges.flatMap(w=>["--writable",w])),...direction],options)
  if(prepared.ok===false)return prepared
  return fixturePort(advance,options)
}
// 存量业务链夹具的短文本只是测试内的符号名，不是产品参数。只在临时合成任务中解析实际冻结目录；
// 新协议正反矩阵及帮助/原生 parser 的边界测试直接调用 tw（不经过此夹具简写）。
export async function fixtureRefArguments(argv,{projectRoot,exactRefs=false}={}){
  if(exactRefs||!projectRoot||!argv.length)return argv
  // 重复槽名属于真实 parser 负例，不能由夹具 JSON.parse 隐去。
  for(const flag of ['--replace','--user-direction'])if(argv.includes(flag)){const raw=argv[argv.indexOf(flag)+1],keys=[...(raw??'').matchAll(/"(acceptance|constraints|waivers|exclusions|scopeNotes|replace|amend)"\s*:/g)].map(m=>m[1]);if(new Set(keys).size!==keys.length)return argv}
  const args=[...argv],command=args[0],taskName=args[args.indexOf('--task')+1],get=f=>args.includes('--'+f)?args[args.indexOf('--'+f)+1]:undefined,
    json=f=>{try{return JSON.parse(get(f))}catch{return undefined}},put=(f,v)=>{if(args.includes('--'+f))args[args.indexOf('--'+f)+1]=JSON.stringify(v)}
  if(!['deliver','intent','plan','open','decide','refresh-artifacts'].includes(command))return args
  let task,journal=[]
  if(command!=='open')try{const workflow=JSON.parse(await readFile(path.join(projectRoot,'workflow/definitions/engineering.json'),'utf8')),policy=JSON.parse(await readFile(path.join(projectRoot,'team-work/policies/default.json'),'utf8'));task=await loadTask(projectRoot,taskName,{workflow,policy});journal=task.journal}catch{return args}
  const key=get('key'),dispatch=journal.find(e=>e.type==='dispatched'&&e.detail.key===key)?.detail,prior=task?.reports.filter(r=>r.dispatchKey===key).at(-1),catalog=dispatch?.checkCatalog??[]
  function observation(name,result){
    const rows=prior?.payload.checks??[],row=rows.find(c=>c.description===name),frozen=catalog.find(c=>c.description===name)
    if(row){const q=prior.checkRequest?.find(c=>c.new===name||c.ref===row.checkId||c.failure===row.closesFailure?.failureId);if(q&&q.result===result)return {...q};if(row.failureId)return {failure:row.failureId,result};return {ref:row.checkId,result}}
    return frozen?{ref:frozen.checkId,result}:{new:name,result}
  }
  if(command==='deliver'){
    const checks=json('checks');if(Array.isArray(checks))put('checks',checks.map(c=>c&&typeof c.name==='string'&&Object.keys(c).every(k=>['name','result'].includes(k))?observation(c.name,c.result):c))
    for(let i=1;i<args.length;i++)if(['--pass-check','--fail-check','--not-run-check'].includes(args[i])){const f=args[i],name=args[++i];if(typeof name==='string'&&!/^[CF][1-9][0-9]*\.[1-9][0-9]*$/.test(name)&&!name.startsWith('new:')){const row=observation(name,f.slice(2,-6));args[i]=row.ref??row.failure??'new:'+row.new}}
    return args
  }
  const {listsOf,requestedLists,successorField}=await import('../../runtime-v3/domain/clauses.mjs')
  const current=listsOf(task?.intent,task?.packages),replace=json('replace'),packages=json('packages'),access=json('access'),direction=json('user-direction'),amend=direction?.amend
  const pendingLists={}
  const slot=(field,rows)=>{if(!Array.isArray(rows))return rows;pendingLists[field]=rows;return rows.map(row=>{if(row&&typeof row==='object'&&row.id&&row.text)return {ref:row.id};if(typeof row!=='string')return row;const prev=current[field]?.find(c=>c?.text===row);return prev?{ref:prev.id}:row})}
  const replaceSlots=r=>r&&Object.fromEntries(Object.entries(r).map(([k,v])=>[k,slot(k==='scopeNotes'?'intent.scope.notes':'intent.'+k,v)]))
  const packageSlots=rows=>Array.isArray(rows)?rows.map(p=>p&&typeof p==='object'?{...p,done:slot('packages['+p.id+'].done',p.done)}:p):rows
  const accessSlots=a=>a?.successors?{...a,successors:a.successors.map(s=>({...s,...(s.packages?{packages:s.packages.map(p=>({...p,done:slot(successorField(s,p.id),p.done)}))}:{})}))}:a
  if(replace){const mapped=replaceSlots(replace);if(command!=='open'&&JSON.stringify(replace)!==JSON.stringify(mapped))put('replace',mapped)}if(packages)put('packages',packageSlots(packages));if(access)put('access',accessSlots(access))
  if(amend?.replace)amend.replace=replaceSlots(amend.replace);if(amend?.access)amend.access=accessSlots(amend.access)
  function claim(field,rows){if(!Array.isArray(rows))return rows;return rows.map(v=>{if(typeof v!=='string')return v;const old=current[field]?.find(c=>c?.text===v),at=pendingLists[field]?.findIndex(c=>c===v||c?.text===v);return old?{ref:old.id}:at>=0?{at:at+1}:v})}
  function adjustment(rows){if(!Array.isArray(rows)||!task)return rows;return rows.map(row=>{
    if(!row||row.withdraw!==undefined||row.newWaiver!==undefined||!row.field)return row
    const refs=row.failureRef??row.failure,report=task.reports.find(r=>r.reportId===refs?.reportId&&r.ver===refs?.ver),failure=refs?.failureId??report?.payload?.checks?.find(c=>c.description===refs?.check&&c.result==='fail')?.failureId,
      old=current[row.field]?.find(c=>c.text===row.obligation||c.id===row.obligation?.id),at=pendingLists['intent.waivers']?.findIndex(c=>c===row.obligation||c?.text===row.obligation)
    return {failure:failure??'F999.1',...(row.field==='intent.waivers'?{newWaiver:(at??-1)+1}:{withdraw:old?.id??'O999.1'}),reason:row.reason}
  })}
  if(args.includes('--check-scope-changes'))put('check-scope-changes',adjustment(json('check-scope-changes')))
  if(amend?.checkScopeChanges)amend.checkScopeChanges=adjustment(amend.checkScopeChanges)
  if(direction?.fields){const fields=direction.fields;for(const f of Object.keys(fields))if(current[f]||pendingLists[f])fields[f]=claim(f,fields[f]);if(Array.isArray(fields.packages))fields.packages=fields.packages.map(p=>p&&typeof p==='object'?{...p,...(p.done?{done:claim('packages['+p.id+'].done',p.done)}:{})}:p);if(fields['intent.access']?.successors)fields['intent.access']={...fields['intent.access'],successors:fields['intent.access'].successors.map(s=>({...s,...(s.packages?{packages:s.packages.map(p=>({...p,done:claim(successorField(s,p.id),p.done)}))}:{})}))};if(fields['intent.checkScopeChanges'])fields['intent.checkScopeChanges']=adjustment(fields['intent.checkScopeChanges']);put('user-direction',direction)}
  if(command==='refresh-artifacts'){const e=json('evidence'),pkg=get('package')??null;if(e?.checks?.some(c=>typeof c==='string')){const rows=task.reports.filter(r=>r.package===pkg).flatMap(r=>r.payload?.checks??[]);put('evidence',{...e,checks:e.checks.map(c=>{if(typeof c!=='string')return c;const old=rows.findLast(r=>r.description===c);return old?{ref:old.checkId}:{new:c}})})}}
  return args
}
// 文案/原业务值断言仍核原值；有编号的槽必须先确认规范行，再投影测试关心的文字。
export function fixtureTexts(v){
 if(Array.isArray(v))return v.map(fixtureTexts)
 if(!v||typeof v!=='object')return v
 if(Object.hasOwn(v,'text')&&Object.hasOwn(v,'id')&&Object.keys(v).length===2){if(!/^O[1-9][0-9]*\.[1-9][0-9]*$/.test(v.id))throw Error('条款号损坏：'+JSON.stringify(v));return v.text}
 if(Object.hasOwn(v,'itemRef')&&v.value?.id&&v.itemRef!==v.value.id)throw Error('卡面条款标识与值不一致')
 return Object.fromEntries(Object.entries(v).filter(([k])=>!(v.label&&['field','itemRef','unmapped'].includes(k))&&!(v.role&&k==='roleId')).map(([k,x])=>[k,fixtureTexts(x)]))
}
export async function fixtureTw(argv,options={}){
 const result=cardView(await fixtureInvoke(await fixtureRefArguments(argv,options),options));
 // 既有领域链路断言需要原权威批次；只从临时工程读取，不是产品回包字段。
 if(result?.task&&options.projectRoot){try{const journal=JSON.parse('['+(await readFile(path.join(options.projectRoot,'.team-work/tasks',result.task,'journal.jsonl'),'utf8')).trim().split('\n').join(',')+']');const ledger=ids=>journal.findLast(e=>e.type==='decision-issued'&&e.detail.decisionId===ids)?.detail;const card=decisionView(result);if(card)result.ledger=ledger(card.decisionId);if(result.pendingDecisions)result.pendingDecisions=result.pendingDecisions.map(c=>({...c,ledger:ledger(c.decisionId)}));if(result.staleDecisions)result.staleDecisions=result.staleDecisions.map(c=>({...c,ledger:ledger(c.decisionId)}));if(result.waves)result.waves=result.waves.map(w=>({...w,ledger:journal.find(e=>e.type==='dispatched'&&e.detail.key===w.dispatchKey)?.detail}));if(result.inflight)result.inflight=result.inflight.map(w=>({...w,ledger:journal.find(e=>e.type==='dispatched'&&e.detail.key===(w.key??w.dispatchKey))?.detail}));if(result.seal)result.sealRecord=journal.findLast(e=>e.type==='seal-issued'&&JSON.stringify(e.detail.actualChoice)===JSON.stringify(result.seal.actualChoice))?.detail;if(result.decisionId&&!result.ledger)result.ledger=ledger(result.decisionId)}catch{} }
 return result
}
export function caller(projectRoot) {
  return (argv) => fixtureTw(argv, { projectRoot })
}

// 既有业务流程用例显式模拟用户看到意图卡后按卡号确认；确认门专项仍使用 caller 原始接口。
// 首卡在第一次 dispatch 才出现，重签卡仍可能由 plan/intent/roles 返回。
export function autoCaller(projectRoot) {
  const call = caller(projectRoot)
  return async (argv) => {
    const args = argv[0] === "open" && !argv.includes("--raw-requirement")
      ? [...argv, "--raw-requirement", "测试用户的完整合成需求"] : argv
    const result = await call(args)
    const card=decisionView(result)
    const isIntake=card?.kind==="intent"||card?.kind==="package-edit"
    const option=card?.choices.find(c=>["确认开始","确认包资源变更"].includes(c.label))
    if(isIntake&&option&&result.status==="awaiting-user"){
      const confirmed = await call(["decide", "--task", result.task, "--choice", String(option.n), "--decision-id", card.decisionId])
      // 并发推进时另一测试调用可能已经确认同一张卡；重推导由 Runtime 保证。
      if (confirmed.ok === false && confirmed.code !== "DECISION_STALE") throw new Error("模拟确认失败：" + JSON.stringify(confirmed))
      if (args[0] === "dispatch-plan") {
        const next = await call(args)
        if (result.warnings?.length) next.warnings = [...new Set([...(result.warnings ?? []), ...(next.warnings ?? [])])]
        return next
      }
    }
    return result
  }
}

// 开任务但不确认意图（确认门用例可通过 extra 显式提供原文）。
export async function openTaskRaw(projectRoot, name, { objective = "o", entry = "code-review", extra = [] } = {}) {
  const call = caller(projectRoot)
  const r = await call(["open", "--name", name, "--objective", objective, ...(entry ? ["--entry", entry] : []), ...(!extra.includes("--raw-requirement") ? ["--raw-requirement", "测试用户的完整合成需求"] : []), ...extra])
  if (r.ok === false) throw new Error("openTask failed: " + JSON.stringify(r))
  return r
}

// 测试调用方必须从实际收到的卡传入 ID，不能根据当前待决状态猜测。
export async function confirmIntake(projectRoot, name, decisionId) {
  return caller(projectRoot)(["decide", "--task", name, "--choice", "1", "--decision-id", decisionId])
}

export async function openTask(projectRoot, name, options = {}) {
  return openTaskRaw(projectRoot, name, options)
}

// 某些状态测试需要确认首卡但不实际派发：以原始接口模拟一次明确的用户确认。
export async function prepareIntake(projectRoot, name, writable = []) {
  const call = caller(projectRoot)
  const result = await call(["dispatch-plan", "--task", name, ...writable.flatMap((item) => ["--fixture-plan", item])])
  const card=decisionView(result,"intent")
  if(result.stop!=="awaiting-user"||!card)throw new Error("未得到意图确认卡："+JSON.stringify(result))
  const choice=card.choices.find(item=>item.label==="确认开始")
  const confirmed=await call(["decide","--task",name,"--choice",String(choice.n),"--decision-id",card.decisionId])
  if (!confirmed.ok) throw new Error("确认意图卡失败：" + JSON.stringify(confirmed))
  return card
}

// 仅在首次签卡前构造历史只读夹具，不能用来取得新协议执行权限。
export async function asLegacySemantics(projectRoot, name) {
  const root = path.join(projectRoot, ".team-work", "tasks", name)
  const file = path.join(root, "intent.json")
  const intent = JSON.parse(await readFile(file, "utf8"))
  delete intent.semanticsVersion
  delete intent.waivers
  if (!intent.scope?.notes?.length) delete intent.scope.notes
  const journalFile = path.join(root, "journal.jsonl")
  const events = (await readFile(journalFile, "utf8")).trim().split("\n").map(JSON.parse)
  if (events.some((e) => ["decision-issued", "dispatched", "intent-authorized"].includes(e.type))) throw Error("历史模式夹具只能在首次确认前构造")
  const head=events[0].detail
  for(const value of [head,head.initialScope])if(value){delete value.protocol;delete value.taskInstance;if(value.intakeVersion===3)delete value.intakeVersion}
  delete head.semanticsVersion
  if(head.initialIntent){delete head.initialIntent.semanticsVersion;delete head.initialIntent.waivers;delete head.initialIntent.access;delete head.initialIntent.routeRequests}
  const scopeFile=path.join(root,"scope.json"),scope=JSON.parse(await readFile(scopeFile,"utf8"))
  delete scope.protocol;delete scope.taskInstance;if(scope.intakeVersion===3)delete scope.intakeVersion;await writeFile(scopeFile,JSON.stringify(scope))
  for(const e of events){delete e.commit;if(e.type==="intent-prepared")e.detail.changes=e.detail.changes.filter(c=>!["intent.waivers","intent.scope.notes","intent.access","intent.routeRequests"].includes(c.field))}
  await writeFile(file, JSON.stringify(intent))
  await writeFile(journalFile, events.map((e) => JSON.stringify(e)).join("\n") + "\n")
}

// 模拟更早的历史布局，同样只读；新版流程不得以此获得执行权限。
export async function asLegacyTask(projectRoot, name) {
  await asLegacySemantics(projectRoot, name)
  const file = path.join(projectRoot, ".team-work", "tasks", name, "scope.json")
  const scope = JSON.parse(await readFile(file, "utf8"))
  delete scope.intakeVersion
  await writeFile(file, JSON.stringify(scope))
}

export async function seedDispatch(projectRoot,name,detail){
  // 只给测试确实声明的资源授权，复用生产授权选择器和提交批次。低层收单测试保留可定位的合成 key。
  const load=()=>loadTask(projectRoot,name,{workflow:FIX_WORKFLOW,policy:FIX_POLICY}),call=autoCaller(projectRoot),raw=caller(projectRoot),args=["--task",name]
  let task=await load()
  if(!task.intent.rawRequirement){const r=await call(["intent",...args,"--raw-requirement","合成收单测试需求"]);if(r.ok===false)throw Error(JSON.stringify(r))}
  task=await load()
  const writable=(detail.writable??[]).map(w=>w.path+":"+w.artifactKind),pkg=detail.package??null
  if(pkg!==null&&!task.packages?.some(p=>p.id===pkg)){
    const plan=[...(task.packages??[]),{id:pkg,writable,done:["交付本包测试对象"],dependsOn:[]}]
    const r=await call(["plan",...args,"--packages",JSON.stringify(plan)]);if(r.ok===false)throw Error(JSON.stringify(r))
    task=await load()
  }
  if(!task.journal.some(e=>e.type==="grant-issued")){
    const r=await raw(["dispatch-plan",...args,...(!task.packages?.length?(writable.length?writable:["none"]).flatMap(w=>["--fixture-plan",w]):[])])
    const card=decisionView(r,"intent");if(!card?.choices.some(c=>c.label==="确认开始"))throw Error("收单种子缺合法确认卡："+JSON.stringify(r))
    const option=card.choices.find(c=>c.label==="确认开始");const d=await raw(["decide",...args,"--decision-id",card.decisionId,"--choice",String(option.n)]);if(!d.ok)throw Error(JSON.stringify(d))
    task=await load()
  }
  return withOwnerLock(path.join(task.root,"locks","task.lock"),async()=>{
    task=await load();const stage=currentStageOf(task.journal,task.scope),bases=deliverBaselines({journal:task.journal,reports:task.reports.filter(r=>r.stage===stage)}),base=bases.get(pkg)?.report
    if(detail.stage!==undefined&&detail.stage!==stage)throw Error("测试种子不能伪造跨阶段派单")
    const prompt="合成低层收单派单："+detail.key
    const frozen={...detail,stage,package:pkg,writable:detail.writable??[],prompt,promptDigest:digestBytes(Buffer.from(prompt)),requires:detail.role==="owner"?[]:reviewRequirements(task,detail.role),...(detail.role!=="owner"?{reviewBaseline:[...bases].map(([package_,b])=>({package:package_,reportId:b.report.reportId,ver:b.report.ver}))}:{})}
    const plan=authorizeDispatch(task,frozen)
    await commitRecipe(task,[{type:"dispatched",detail:{...plan.detail,baseVersion:base?{reportId:base.reportId,ver:base.ver}:null}},...plan.events])
    return load()
  })
}

export async function seedReviewReport(projectRoot, name, { role, recommendation = "accept", verdict, dispatchKey = "seed", round = 1 }) {
  const task = await loadTask(projectRoot, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  await mkdir(path.join(task.root, "reports"), { recursive: true })
  const id = `seed-${role}-${Date.now().toString(36)}`
  await writeFile(path.join(task.root, "reports", `${id}.json`), JSON.stringify({
    reportId: id, dispatchKey, role, kind: "review", round, stage: "code-review", taskSha: "seed",
    payload: { summary: "s", recommendation, ...(verdict ? { verdict } : {}) }, at: new Date().toISOString(),
  }))
  return id
}

// 收敛链夹具使用实际派发、交付和独立审查；不伪造旧评审文件作为新任务授权。
export async function seedConvergedStage(projectRoot, name) {
  const call=autoCaller(projectRoot),args=["--task",name]
  await openTask(projectRoot,name)
  const expect=result=>{if(result.ok===false||result.accepted===false)throw Error("收敛夹具失败："+JSON.stringify(result));return result}
  const dispatch=async(extra=[])=>{const p=expect(await call(["dispatch-plan",...args,...extra]));if(!p.waves?.length)throw Error("收敛夹具未得到派单："+JSON.stringify(p));return p.waves[0]}
  const owner=await dispatch(["--fixture-plan","R.md:code-review"])
  await writeFile(path.join(projectRoot,"R.md"),"报告","utf8")
  expect(await call(["deliver",...args,"--key",owner.dispatchKey,"--outcome","delivered","--summary","s","--paths","R.md"]))
  const challenger=await dispatch()
  expect(await call(["agent-map",...args,"--key",challenger.dispatchKey,"--agent","fixture-challenger"]))
  expect(await call(["review",...args,"--key",challenger.dispatchKey,"--summary","s","--recommendation","accept"]))
  const expert=await dispatch()
  expect(await call(["agent-map",...args,"--key",expert.dispatchKey,"--agent","fixture-expert"]))
  expect(await call(["review",...args,"--key",expert.dispatchKey,"--summary","s","--recommendation","accept","--verdict",JSON.stringify({outcome:"accept",rationale:"r",confidence:"high",recommendedAction:"a"})]))
  const task=await loadTask(projectRoot,name,{workflow:FIX_WORKFLOW,policy:FIX_POLICY})
  return {call,task,dispatchKey:owner.dispatchKey,challengerKey:challenger.dispatchKey,expertKey:expert.dispatchKey}
}

// 纯函数层报告构造器（gate/derive 测试共用）；时间戳随轮次单调（裁决新鲜度依赖 at）
const t = (n) => `2026-01-01T00:00:${String(n).padStart(2, "0")}Z`
export const ownerDeliver = (round, extra = {}) => ({ reportId: `o${round}`, role: "owner", kind: "deliver", round, stage: "code-review", payload: { outcome: "delivered", summary: "s", paths: ["CODE_REVIEW.md"], checks: [], ...extra }, at: t((round - 1) * 10 + 1) })
export const challengerReview = (round, recommendation) => ({ reportId: `c${round}`, role: "challenger", kind: "review", round, stage: "code-review", reviewedPackages: [{ package: null, round }], payload: { summary: "s", findings: [], recommendation }, at: t((round - 1) * 10 + 2) })
export const expertVerdict = (outcome) => ({ reportId: "e1", role: "expert", kind: "review", round: 1, stage: "code-review", payload: { summary: "s", recommendation: "accept", verdict: { outcome, rationale: "r", confidence: "high", risks: [], recommendedAction: "a" } }, at: t(3) })
export const registeredArtifacts = { items: [{ path: "CODE_REVIEW.md", digest: "a".repeat(64), digestAlgorithm: "sha256-bytes-v1", kind: "code-review", stage: "code-review", reportRef: "o1", snapshotRef: "snap1" }] }
export const throughStageScope = { entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd" }
export const e2eSkipped = [{ route: "e2e", choice: "skip", basis: "测试夹具：跳过" }]
export const acceptedChain = () => [ownerDeliver(1), challengerReview(1, "accept"), expertVerdict("accept")]
// v3.2 波组夹具：包化 deliver/review（package 由 runtime 从派发事件写入报告）
// reviewed 快照便捷构造：包名数组 + 各包评审时轮次（默认 1）
export const snap = (pkgs, round = 1) => pkgs.map((p) => ({ package: p ?? null, round }))
export const pkgDeliver = (pkg, round, extra = {}) => ({ reportId: `o-${pkg ?? "solo"}-${round}`, role: "owner", kind: "deliver", round, stage: "code-review", package: pkg ?? null, payload: { outcome: "delivered", summary: "s", paths: [], checks: [], ...extra }, at: t((round - 1) * 10 + 1) })
export const pkgReview = (round, recommendation, packages_ = undefined, reviewed = undefined, extraPayload = {}) => ({ reportId: `c-${round}`, role: "challenger", kind: "review", round, stage: "code-review", ...(reviewed ? { reviewedPackages: reviewed } : {}), payload: { summary: "s", recommendation, ...(packages_ ? { findings: packages_.map((p) => ({ severity: "risk", statement: "s", ...(p != null ? { package: p } : {}) })) } : {}), ...extraPayload }, at: t((round - 1) * 10 + 5) })
export const pkgVerdict = (outcome, round = 1) => ({ reportId: `e-${round}`, role: "expert", kind: "review", round, stage: "code-review", payload: { summary: "s", recommendation: "accept", verdict: { outcome, rationale: "r", confidence: "high", risks: [], recommendedAction: "a" } }, at: t((round - 1) * 10 + 7) })
export const PACKAGES = [
  { id: "store", writable: ["runtime-v3/store.mjs"], done: ["覆盖 store"], dependsOn: [] },
  { id: "intake", writable: ["runtime-v3/intake.mjs"], done: ["覆盖 intake"], dependsOn: [] },
  { id: "cli", writable: ["runtime-v3/cli.mjs"], done: ["覆盖 cli"], dependsOn: [] },
  { id: "overview", writable: ["docs/overview.md"], done: ["汇总各包结论、解决冲突、不丢信息"], dependsOn: ["store", "intake", "cli"] },
]

// 由 73da470 的真实格式 2 CLI 合成任务生成；原决策、派单、封条及批次摘要留存，不造伪号。
export async function format2HistoryFixture(projectRoot,until=Infinity) {
  const {gunzipSync}=await import("node:zlib")
  const {journal,scope}=JSON.parse(gunzipSync(Buffer.from(FORMAT2_HISTORY,"base64")))
  const dir=path.join(projectRoot,".team-work/tasks/format2-history")
  await mkdir(dir,{recursive:true})
  await writeFile(path.join(dir,"scope.json"),JSON.stringify(scope))
  await writeFile(path.join(dir,"journal.jsonl"),journal.filter(e=>e.seq<=until).map(e=>JSON.stringify(e)).join("\n")+"\n")
  return {dir,journal}
}
const FORMAT2_HISTORY=[
  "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"
].join('')
