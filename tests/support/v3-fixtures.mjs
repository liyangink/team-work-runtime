// v3 测试共享夹具：目录/定义/日志种子，压缩各测试文件的重复搭建
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import assert from "node:assert/strict"

// 始终直接加载实际生产外壳；不改写源码、不绕过公开 parser/收单总检。
import {tw as rawTw,executeDispatchCommand} from "../../runtime-v3/cli.mjs"
export {executeDispatchCommand}
// 公开断言用 rawPublicTw；普通场景的 tw 会模拟 Lead 完成真实就绪/brief 交互，但仍仅返回公开回执。
export const rawPublicTw=(argv,options={})=>fixturePort(argv,options)
export const tw=(argv,options={})=>fixtureScenarioPort(argv,options)
import { invocation,withHostInvocation,withDispatchInvocation } from "../../runtime-v3/domain/caller-context.mjs"
import { project } from "../../runtime-v3/shell/public-view.mjs"
import {renderFailure} from "../../runtime-v3/help/errors.mjs"
import { loadTask, withOwnerLock } from "../../runtime-v3/store.mjs"
import { commitRecipe } from "../../runtime-v3/persistence/commit-recipe.mjs"
import { checkDispatchLease } from "../../runtime-v3/domain/lease.mjs"
import { latestConfirmedIntake } from "../../runtime-v3/derive.mjs"
import { stageResource } from "../../runtime-v3/domain/keyseal.mjs"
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
export async function fixtureConfirmRecovery(call,argv){const preview=await call(argv.filter(a=>a!=='--fixture-confirm'&&a!=='--confirm'));if(!preview.previewToken)return preview;return call([...argv.filter(a=>a!=='--fixture-confirm'&&a!=='--confirm'),'--confirm','--preview-token',preview.previewToken,...(!argv.includes('--user-quote')?['--user-quote','合成 Human 已核实实际停写并确认本次预览中的恢复或封存']:[])])}
// 迁移期间的夹具业务参数与产品 parser 分开。新版端只走真实公开接口，不经过旧源码加载器或 registerReview 特判。
// 部分/补录证据不能自动冒充完整人授：准备候选时只在测试显式声明完整批准后才发送 --user-quote。
export function fixturePublicArguments(input){
  let argv=[...input]
  const get=flag=>argv.includes(flag)?argv[argv.indexOf(flag)+1]:undefined
  const take=flag=>{const i=argv.indexOf(flag);if(i<0)return undefined;return argv.splice(i,2)[1]}
  const json=flag=>{try{return JSON.parse(get(flag))}catch{return null}}
  const access=json('--fixture-access')
  if(access&&Array.isArray(access.successors)&&!access.exclude?.length&&!access.revoke?.length&&!access.revokeSeals?.length){
    take('--fixture-access');argv.push('--successors',JSON.stringify(access.successors.map(({access:old,...row})=>old&&(old.items?.length||old.exclude?.length||old.revoke?.length||old.revokeSeals?.length)?{...row,access:old}:row)))
  }else if(access&&!access.exclude?.length&&!access.revoke?.length&&!access.revokeSeals?.length&&!(access.items??[]).some(item=>!['restore','archive'].includes(item.verb))){take('--fixture-access')}
  const direction=json('--fixture-direction')
  if(direction&&typeof direction.quote==='string'&&direction.fields&&typeof direction.fields==='object'){
    // 旧 fields 只存在于测试调用的原场景描述；新 parser 永远收实际业务参数和真实原话。
    take('--fixture-direction')
    const {quote,amend,mode,fields}=direction
    if(amend){argv.push('--user-quote',quote,'--amend',JSON.stringify(amend))}
    else if(fields.retire){argv.push('--user-quote',quote);if(fields.retire.unmapped?.length)argv.push('--writer-evidence',JSON.stringify(fields.retire.unmapped))}
    else if(mode!=='partial')argv.push('--user-quote',quote)
  }
  return argv
}
// 宿主夹具明确走真正私有推进入口；只把私有工作单给测试投递器，不要求普通 tw 暴露。
async function fixturePort(argv,options){
  argv=fixturePublicArguments(argv)
 const inv=invocation();if(!inv?.caller||!['dispatch-plan','dispatch-abort','agent-map'].includes(argv[0]))return rawTw(argv,options)
 let r;try{r=await withDispatchInvocation(inv.caller,inv.config,()=>executeDispatchCommand(argv,options))}catch(error){r=renderFailure({command:argv[0],surface:"tw-dispatch",code:error.code??"RUNTIME_ERROR",message:error.message,effect:error.effect??"not-applied"})}
 const v=project(r,{command:argv[0],surface:'tw-dispatch'})
 // 新版绝不把内部 waves 注入普通回执。
 return v
}

// §7.3 测试端的最小真实公开契约：readyRef + 有明确 slot 标识/角色的 slots；
// 只在当前真实就绪处发送一次 --ready 与 --brief JSON，不从日志或旧单猜就绪、模型、key。
const fixtureStops=new Set(['awaiting-user','blocked','wait-inflight','wait-children','wait-prior-turn','needs-user-report','completed','complete','archived','recover'])
export const fixturePublicWaves=result=>result?.waves??result?.dispatched??result?.sent??[]
export const fixtureNeedsBrief=result=>result?.ok!==false&&(result?.stop==='needs-brief'||result?.nextAction==='needs-brief'||result?.status==='needs-brief')
function argvTask(argv){const i=argv.indexOf('--task');return i>=0?argv[i+1]:null}
export function fixtureReady(result,task){
  if(!result||result.ok===false||fixtureStops.has(result.stop)||fixtureStops.has(result.status)||fixtureStops.has(result.nextAction)||result.pendingDecisions?.length||fixturePublicWaves(result).length||result.inflight?.length)return null
  const nested=!!result.ready&&typeof result.ready==='object',value=nested?result.ready:result
  if(value.task!==undefined&&value.task!==task||result.task!==undefined&&result.task!==task)return null
  const readyRef=value.readyRef??(nested?value.ref:undefined),slots=value.slots
  if(readyRef===undefined&&slots===undefined)return null
  assert.ok(typeof readyRef==='string'&&readyRef.trim()===readyRef&&readyRef.length,'实际就绪投影缺 ref')
  assert.ok(Array.isArray(slots)&&slots.length,'实际就绪投影缺 slot')
  const seen=new Set(),rows=slots.map(slot=>{
    const id=slot?.slot??slot?.id
    assert.ok(typeof id==='string'&&id.trim()===id&&id.length&&!seen.has(id),'实际 slot 缺唯一身份或重复');seen.add(id)
    // 方案 §8.4 的 slot=owner / owner@包 / challenger / expert 本身就带目标身份；若同时有结构化字段，必须一致。
    const identity=/^(owner|challenger|expert)(?:@([a-z0-9][a-z0-9-]*))?$/.exec(id)
    const role=slot.role??identity?.[1],pkg=slot.package??slot.packageId??identity?.[2]??null
    assert.ok(['owner','challenger','expert'].includes(role)&&(!identity||identity[1]===role&&(!identity[2]||identity[2]===pkg))&&(role==='owner'||pkg===null),'实际 slot 角色或包不可核验')
    return {id,role,package:pkg,userNotes:slot.userNotes??[],answeredGaps:slot.answeredGaps??[]}
  })
  return {readyRef,slots:rows}
}
function fixtureSlotBrief(slot){
  const evidence=slot.userNotes?.length?' 相关用户补充：'+slot.userNotes.join('；'):''
  // 合成测试只模拟 Lead 的本轮业务指令。原报告、实际义务、规则、key 和写界须由真正 Runtime/插件提供；
  // 不在 brief 里复述/伪造这些事实，避免测试掩盖正文漏注入或跨包混入。
  if(slot.role==='owner')return (slot.package?'完成实际 '+slot.package+' 包的本轮目标。':'完成实际当前任务的本轮目标。')+'核对获准范围、实际材料和检查义务；按派单提交完整材料或真实检查观察。'+evidence
  if(slot.role==='challenger')return '独立核对本轮实际已交付材料、原合同和检查证据；按真实问题登记有据的评审结论。'+evidence
  return '核对当前实际组合及原独立评审证据，给出一次有依据的技术裁决。'+evidence
}
export async function fixtureDriveDispatch(argv,{invoke,prior=null}={}){
  // 显式参数、原单读取与非法组合均由真实 parser 处理，不替负例纠错。
  if(argv[0]!=='dispatch-plan'||argv.some(a=>['--ready','--brief','--emit-delivery','--help'].includes(a)))return invoke(argv)
  const task=argvTask(argv);if(!task)return invoke(argv)
  const basic=['dispatch-plan','--task',task,...(argv.includes('--json')?['--json']:[])]
  if(argv.length!==basic.length||argv.some((a,i)=>i!==0&&a!=='--task'&&a!==task&&a!=='--json'))return invoke(argv)
  let ready=fixtureReady(prior,task)
  if(!ready){const observed=await invoke(argv);if(!fixtureNeedsBrief(observed))return observed;ready=fixtureReady(observed,task);assert.ok(ready,'needs-brief 缺实际就绪投影')}
  const brief=Object.fromEntries(ready.slots.map(slot=>[slot.id,fixtureSlotBrief(slot)]))
  // 仅一次真实提交。失鲜/在途/无效回执原样返回，由调用场景按真实新事实决定下一步；禁止循环或复用旧 brief。
  return invoke([...argv,'--ready',ready.readyRef,'--brief',JSON.stringify(brief)])
}
async function fixtureScenarioPort(argv,options={}){
  const task=argvTask(argv),cache=options.fixtureReadyByTask,prior=options.fixtureReadyHint??(task&&cache?.get(task))
  if(task)cache?.delete(task)
  const result=await fixtureDriveDispatch(argv,{invoke:a=>fixturePort(a,options),prior})
  if(['dispatch-plan','status','run'].includes(argv[0])&&!argv.includes('--emit-delivery')&&!['history-only','format-read-only'].includes(result?.status))assertFixturePublicDispatch(result)
  // 只保留刚取得的实际就绪回执，不缓存失鲜/阻塞/待答。每个 test caller 独立，非产品全局状态。
  const resultTask=result?.task??task
  if(resultTask&&cache&&fixtureReady(result,resultTask))cache.set(resultTask,result)
  return result
}

// 公开单据不应含完整正文、规则、brief、摘要或租约。该断言在场景读取私有日志前执行；不删除漏返字段来通过。
export function assertFixturePublicDispatch(result){
    const forbidden=new Set(['prompt','promptFull','promptDigest','deliveryRef','delivery','lease','brief','rules','dispatchExample','memberEvidence'])
  function walk(value){if(!value||typeof value!=='object')return;for(const [key,child] of Object.entries(value)){assert.ok(!forbidden.has(key),'普通公开派发回执泄露私有字段 '+key);walk(child)}}
  walk(result);return result
}
// 场景夹具可读临时任务的已提交事实，但不把读出的正文当公共 tool_result。冻结原文必须唯一且摘要匹配。
export function fixtureFrozenDispatch(journal,key){
  const matches=journal.filter(e=>e.type==='dispatched'&&e.detail.key===key);assert.equal(matches.length,1,'原单须唯一且已真实提交：'+key)
  const detail=matches[0].detail,digest=detail.lease?.deliveryRef?.digest??detail.promptDigest
  assert.ok(typeof detail.prompt==='string'&&detail.prompt.length,'实际冻结正文缺失：'+key)
  assert.match(digest??'',/^[a-f0-9]{64}$/);assert.equal(digestBytes(Buffer.from(detail.prompt)),digest,'冻结正文原字节与实际摘要不符：'+key)
  if(detail.promptDigest!==undefined)assert.equal(detail.promptDigest,digest)
  return detail
}
export function fixtureScenarioDispatch(result,journal){

  assertFixturePublicDispatch(result)
  const enrich=(row)=>{
    const key=row.dispatchKey??row.key;assert.ok(typeof key==='string'&&key,'实际回执未给原单 key')
    const d=fixtureFrozenDispatch(journal,key),l=d.lease
    assert.ok(l&&l.key===key,'新版原单缺实际租约')
    return {...row,dispatchKey:key,key,role:l.role,...(l.packageId!=null?{package:l.packageId}:{}),round:l.round,kind:d.kind,waveId:d.waveId,effect:l.effect,writable:l.writeNow,modelRef:l.modelRef,modelSource:d.modelSource,tier:d.tier,scope:d.scope,continuation:d.continuation,fresh:!d.continuation,expectedAgentId:d.expectedAgentId,expectedAgentIdReleased:d.expectedAgentIdReleased,sessionReset:d.sessionReset,rebuildsFreshSession:d.rebuildsFreshSession,replacesSessionId:d.replacesSessionId,hostControlled:d.originSurface==='NativeBound'&&d.managedBy==='dsh-dispatch',prompt:d.prompt,promptDigest:l.deliveryRef.digest,ledger:d}
  }
  const waves=fixturePublicWaves(result),stop=Object.hasOwn(result,'stop')?result.stop:waves.length?null:result.nextAction==='complete'?'completed':result.nextAction==='wait-children'&&result.inflight?.length?'wait-inflight':result.nextAction
  return {...result,stop,...(Array.isArray(waves)?{waves:waves.map(enrich)}:{}),...(Array.isArray(result.inflight)?{inflight:result.inflight.map(enrich)}:{})}
}

export function nativeFixtureCall(projectRoot,sessionId,parentSession=null,config){const fixtureReadyByTask=new Map();return argv=>withHostInvocation({sessionId,parentSession,cwd:projectRoot},config??JSON.parse(process.env.TW_DSH_CONFIG),()=>fixtureTw(argv,{projectRoot,fixtureReadyByTask}))}
async function fixtureInvoke(argv,options={}){
  if(argv.includes('--fixture-confirm'))return fixtureConfirmRecovery(a=>fixturePort(a,options),argv)

  if(argv.includes('--fixture-retire')){
    const args=argv.filter(a=>a!=='--fixture-retire'),task=args[args.indexOf('--task')+1],wave=args[args.indexOf('--wave')+1],reason=args[args.indexOf('--reason')+1],root=path.join(options.projectRoot,'.team-work/tasks',task),journal=(await readFile(path.join(root,'journal.jsonl'),'utf8')).trim().split('\n').map(JSON.parse),registry=journal.findLast(e=>e.type==='registry-committed')?.detail.registry??{mappings:{}}
    const rows=journal.filter(e=>e.type==='dispatched'&&e.detail.waveId===wave&&e.detail.role==='owner'&&e.detail.writable?.length&&!registry.mappings[e.detail.key]&&!journal.some(x=>x.type==='dispatch-aborted'&&x.detail.key===e.detail.key)&&e.detail.originSurface!=='NativeBound').filter(e=>!journal.some(x=>x.type==='report-committed'&&x.detail.dispatchKey===e.detail.key)).map(e=>({key:e.detail.key,neverSent:true,basis:'该测试只调用终端 API 生成原单，夹具未转发本单或留待送项'}))
    if(args.includes('--fixture-direction')||args.includes('--user-direction')||args.includes('--user-quote'))return fixturePort(args,options)
    return fixturePort([...args,'--fixture-direction',JSON.stringify({quote:'测试 Human 核实实际退役及每一缺项 '+rows.map(r=>r.key).join('、'),fields:{retire:{wave,reason,unmapped:rows}}})],options)
  }
  if(argv[0]!=='dispatch-plan'||!argv.includes('--fixture-plan'))return fixtureScenarioPort(argv,options)
  const task=argv[argv.indexOf("--task")+1],ranges=[],advance=[],direction=[]
  for(let i=0;i<argv.length;i++){
    if(argv[i]==="--fixture-plan")ranges.push(argv[++i])
    else if(['--user-quote','--fixture-direction','--user-direction'].includes(argv[i]))direction.push(argv[i],argv[++i])
    else advance.push(argv[i])
  }
  // 完整工作流必须先真实跨边，不能在上阶段预写下阶段范围。
  const gate=await fixturePort(["gate","--task",task],options)
  if(gate.passed&&gate.transition?.kind==="advance"){
    const moved=await fixtureScenarioPort(advance,options)
    if(moved.stage===gate.stage||moved.code!=="DISPATCH_INPUT_REQUIRED")return moved
  }
  const prepared=await fixtureScenarioPort(["plan","--task",task,...(ranges.length===1&&ranges[0]==="none"?["--no-files"]:ranges.flatMap(w=>["--writable",w])),...direction],options)
  if(prepared.ok===false)return prepared
  return fixtureScenarioPort(advance,{...options,fixtureReadyHint:prepared})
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
  const current=listsOf(task?.intent,task?.packages),replace=json('replace'),packages=json('packages'),access=json('fixture-access')??json('access'),successors=json('successors'),direction=json('fixture-direction')??json('user-direction'),amend=direction?.amend
  const pendingLists={}
  const slot=(field,rows)=>{if(!Array.isArray(rows))return rows;pendingLists[field]=rows;return rows.map(row=>{if(row&&typeof row==='object'&&row.id&&row.text)return {ref:row.id};if(typeof row!=='string')return row;const prev=current[field]?.find(c=>c?.text===row);return prev?{ref:prev.id}:row})}
  const replaceSlots=r=>r&&Object.fromEntries(Object.entries(r).map(([k,v])=>[k,slot(k==='scopeNotes'?'intent.scope.notes':'intent.'+k,v)]))
  const packageSlots=rows=>Array.isArray(rows)?rows.map(p=>p&&typeof p==='object'?{...p,done:slot('packages['+p.id+'].done',p.done)}:p):rows
  const accessSlots=a=>a?.successors?{...a,successors:a.successors.map(s=>({...s,...(s.packages?{packages:s.packages.map(p=>({...p,done:slot(successorField(s,p.id),p.done)}))}:{})}))}:a
  if(replace){const mapped=replaceSlots(replace);if(command!=='open'&&JSON.stringify(replace)!==JSON.stringify(mapped))put('replace',mapped)}if(packages)put('packages',packageSlots(packages));if(access)put(args.includes('--fixture-access')?'fixture-access':'access',accessSlots(access));if(successors)put('successors',accessSlots({successors}).successors)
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
  if(direction?.fields){const fields=direction.fields;for(const f of Object.keys(fields))if(current[f]||pendingLists[f])fields[f]=claim(f,fields[f]);if(Array.isArray(fields.packages))fields.packages=fields.packages.map(p=>p&&typeof p==='object'?{...p,...(p.done?{done:claim('packages['+p.id+'].done',p.done)}:{})}:p);if(fields['intent.access']?.successors)fields['intent.access']={...fields['intent.access'],successors:fields['intent.access'].successors.map(s=>({...s,...(s.packages?{packages:s.packages.map(p=>({...p,done:claim(successorField(s,p.id),p.done)}))}:{})}))};if(fields['intent.checkScopeChanges'])fields['intent.checkScopeChanges']=adjustment(fields['intent.checkScopeChanges']);put(args.includes('--fixture-direction')?'fixture-direction':'user-direction',direction)}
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
 const receipt=await fixtureInvoke(await fixtureRefArguments(argv,options),options)
 const deliverySurface=['dispatch-plan','status','run'].includes(argv[0])&&!argv.includes('--emit-delivery')&&!['history-only','format-read-only'].includes(receipt?.status)
 if(deliverySurface)assertFixturePublicDispatch(receipt)
 let result=cardView(receipt)
 if(receipt.accepted&&receipt.reportId&&options.projectRoot){const name=argvTask(argv),journal=(await readFile(path.join(options.projectRoot,'.team-work/tasks',name,'journal.jsonl'),'utf8')).trim().split('\n').map(JSON.parse),matches=journal.filter(e=>e.type==='report-committed'&&e.detail.reportId===receipt.reportId&&e.detail.ver===receipt.ver);assert.equal(matches.length,1,'实际成功回执所指唯一报告版');result.reportRecord=matches[0].detail}
 // 场景只读已提交原件；公开回执从未注入这些私有字段。缺原件/摘要不一致必须失败。
 if(result?.task&&options.projectRoot){
   let journal
   try{journal=(await readFile(path.join(options.projectRoot,'.team-work/tasks',result.task,'journal.jsonl'),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse)}catch(error){
     if(deliverySurface&&(fixturePublicWaves(receipt).length||receipt.inflight?.length))throw error
     return result
   }
   if(deliverySurface)result=cardView(fixtureScenarioDispatch(receipt,journal))
   const ledger=ids=>journal.findLast(e=>e.type==='decision-issued'&&e.detail.decisionId===ids)?.detail
   const card=decisionView(result);if(card)result.ledger=ledger(card.decisionId)
   if(result.pendingDecisions)result.pendingDecisions=result.pendingDecisions.map(c=>({...c,ledger:ledger(c.decisionId)}))
   if(result.staleDecisions)result.staleDecisions=result.staleDecisions.map(c=>({...c,ledger:ledger(c.decisionId)}))

   if(result.seal)result.sealRecord=journal.findLast(e=>e.type==='seal-issued'&&JSON.stringify(e.detail.actualChoice)===JSON.stringify(result.seal.actualChoice))?.detail
   if(result.decisionId&&!result.ledger)result.ledger=ledger(result.decisionId)
 }
 return result
}
export function caller(projectRoot) {
  const fixtureReadyByTask=new Map()
  return (argv) => fixtureTw(argv, { projectRoot,fixtureReadyByTask })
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
  for(const value of [head,head.initialScope])if(value){delete value.protocol;delete value.taskInstance;if(value.intakeVersion>=3)delete value.intakeVersion}
  delete head.semanticsVersion
  if(head.initialIntent){delete head.initialIntent.semanticsVersion;delete head.initialIntent.waivers;delete head.initialIntent.access;delete head.initialIntent.routeRequests}
  const scopeFile=path.join(root,"scope.json"),scope=JSON.parse(await readFile(scopeFile,"utf8"))
  delete scope.protocol;delete scope.taskInstance;if(scope.intakeVersion>=3)delete scope.intakeVersion;await writeFile(scopeFile,JSON.stringify(scope))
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
  if(!latestConfirmedIntake(task)?.snapshot){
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
    // 低层收单夹具只选择合成波；许可、写界、B 和报告身份仍由生产租约入口冻结。
    const d={...frozen,waveId:detail.waveId??'fixture-'+detail.key},lease=checkDispatchLease(task,{role:d.role,round:d.round,owners:[{package:pkg,round:d.round}]},d)
    const resource=stageResource(task,'report',[d.role,pkg??'(solo)'],d.role==='owner'?pkg:undefined)
    await commitRecipe(task,[{type:'dispatched',detail:{...d,lease,baseVersion:lease.baseVersion,stageEntrySeq:lease.stageEntrySeq,packageLife:lease.packageLife,effect:lease.effect,checkRequires:lease.contractRefs,checkCatalog:lease.checkCatalog,reportResource:{...resource,address:[...resource.address,d.key]}}}])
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
  expect(await call(["review",...args,"--key",expert.dispatchKey,"--summary","实际独立裁决：核验已完成，请验收","--verdict","accept"]))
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

// 由改造前本地基线 1b28d35 的原 CLI 在隔离 HOME 中生成的格式 3 任务，保持原卡、批次、C/F/O、报告和可信快照原字节。
export async function format3HistoryFixture(projectRoot){
  const {gunzipSync}=await import('node:zlib'),files=JSON.parse(gunzipSync(Buffer.from(FORMAT3_HISTORY,'base64'))),dir=path.join(projectRoot,'.team-work/tasks/format3-history')
  for(const [rel,data] of Object.entries(files)){const file=path.join(dir,rel);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,Buffer.from(data,'base64'))}
  return {dir,files}
}
const FORMAT3_HISTORY=[
  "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",
  "NpPRUVQZmCAdzxnF8BsNkUXXB9ul235gVuPQlJclwcueUU629ZkVXMddjOE5IGtu70pjpMm6/Vjq9n1/NbrvWSH8mcl6uLlY4/RGT8xEv+Viq96F",
  "rsz7dx/oOq4oHh/1ivdy/bvkN+P9b8MlIvKjbGID6VjrmHxuTGYsOsgckVK3J6ExWp6NcB5Q9bFH67Nh/Y28sq89ms0C+o1rYVq90e2xhSeRpZIL",
  "ZUbfUOcxDc3/f3tvt6S40XQL38tzyo49QiDavSP2QTcCtWiqNNACUTpDwKC/QvwJkCK+e/8is6qEoHs8Y++Z8WO/PnDY7qZBSFVZmStXrhX7MdMc",
  "iybUsws426nZu7DYT2nMNBLDOWY3Ke8VxBpw5qacuaOmb44g3l18V2pxX3XJrxrmfJyuQD/5pfnYBd3vyiMWtImboHn+sW7xTMQqWoYh81jJ4uTo",
  "mKOSdDWN6aQ19OzS5+zI4qSk5dPFhzPGXGhinz6C/43QI06V9vmdBvLVZ+OqofxrvDbOzKN71Ar+ntj0u57rdV3uHsTXUJxh9pnE7Ehc+0jMcELM",
  "RQf+oSbLadkzPFwvoCGJ/kVKe1gLdHpCTwS8/zRl3vmE+/tH3QOeJqid7aYxc1mTlcmRxSOddjWN6AyfD43tI+HkTF3IKwcJc5f8mkfSdPFmdxzU",
  "d35sBugvRG7Pbz7BPNaP+5yV67NvTTnRKafxqM30UZPFg5iViUbcfkT5RKfxqKAmuZB4ojPXPjNMxf2QmtOEmolB4n5Kxd68eibXfCF8a9qG2PJl",
  "pr3COVb5HWDMHx3BewZ0LoXW9ThdWn30nfjmPeewfmkmNKPtgpbThOn2mb5pBYF77o4T33w6Ms402tWahNttykkb9gLjGJO2ixZt/j28KZql1AeH",
  "uCo8B/7MGfmz/aEqX/v33/kmV/gbeoYF1Xe7+j/BuSHOnDQl3P77e3NDLmD1C9CbftOnhnp2zBuATFTkm5MjKxcGLeBaQ8hlSlaSo2ONdBr3Wg5c",
  "e5noso6prdU/kZv916/V5ybjl+1CDz1/Nqi8fn6+dzzmMYe5Z/yA8/Hv5XEH2AybDdJgMx76s1R5zyW+Z7d8zs4saobUQx8LDXJ55vVa9K3JiRvG",
  "xKIxtXpt3+xJz49jupqI85aYkxZx4YzrHX2LpizSND8m5dBdF4yzo2P6oY8xdhpSc40100/2Tftc1ZvvvfZuYs7X/PQWfLqZz6Bfaf8a/yKeHj70",
  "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",
  "aK//+f/+f7wflTqVQQIA",
].join('')
