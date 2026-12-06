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
export async function fixtureTw(argv,options={}){
 const result=cardView(await fixtureInvoke(argv,options));
 // 既有领域链路断言需要原权威批次；只从临时工程读取，不是产品回包字段。
 if(result?.task&&options.projectRoot){try{const journal=JSON.parse('['+(await readFile(path.join(options.projectRoot,'.team-work/tasks',result.task,'journal.jsonl'),'utf8')).trim().split('\n').join(',')+']');const ledger=ids=>journal.findLast(e=>e.type==='decision-issued'&&e.detail.decisionId===ids)?.detail;const card=decisionView(result);if(card)result.ledger=ledger(card.decisionId);if(result.pendingDecisions)result.pendingDecisions=result.pendingDecisions.map(c=>({...c,ledger:ledger(c.decisionId)}));if(result.staleDecisions)result.staleDecisions=result.staleDecisions.map(c=>({...c,ledger:ledger(c.decisionId)}));if(result.waves)result.waves=result.waves.map(w=>({...w,ledger:journal.find(e=>e.type==='dispatched'&&e.detail.key===w.dispatchKey)?.detail}));if(result.inflight)result.inflight=result.inflight.map(w=>({...w,ledger:journal.find(e=>e.type==='dispatched'&&e.detail.key===(w.key??w.dispatchKey))?.detail}));if(result.seal)result.sealRecord=journal.findLast(e=>e.type==='seal-issued'&&e.detail.actualChoice===result.seal.actualChoice)?.detail;if(result.decisionId&&!result.ledger)result.ledger=ledger(result.decisionId)}catch{} }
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
  for(const value of [head,head.initialScope])if(value){delete value.protocol;delete value.taskInstance}
  delete head.semanticsVersion
  if(head.initialIntent){delete head.initialIntent.semanticsVersion;delete head.initialIntent.waivers;delete head.initialIntent.access;delete head.initialIntent.routeRequests}
  const scopeFile=path.join(root,"scope.json"),scope=JSON.parse(await readFile(scopeFile,"utf8"))
  delete scope.protocol;delete scope.taskInstance;await writeFile(scopeFile,JSON.stringify(scope))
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

