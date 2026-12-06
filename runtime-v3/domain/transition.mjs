import { acceptedContractEvent } from "./decision-choice.mjs"
// 正常前进只读图上声明的边。路线需要一条生效的指定及其本次选择，不能从选择缺失推定未指定。
import { digestValue } from "./digests.mjs"
const error=(code,message)=>Object.assign(new Error(message),{code})
const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
export function validateRouteRequests(value,workflow,scope){
  if(!Array.isArray(value))throw error("USAGE","--route-requests 必须是 [{stage,feature,values,obligation?}] 完整数组；未指定使用 []。")
  const seen=new Set()
  return value.map(row=>{
    if(!row||typeof row!=="object"||Array.isArray(row)||Object.keys(row).some(k=>!["stage","feature","values","obligation","clauseRef"].includes(k))||!workflow.stages.some(s=>s.id===row.stage&&s.route?.feature===row.feature)||!Array.isArray(row.values)||!row.values.length||new Set(row.values).size!==row.values.length||row.values.some(v=>!["run","skip"].includes(v))||row.clauseRef!==undefined&&typeof row.clauseRef!=="string"&&!(row.clauseRef&&typeof row.clauseRef==="object"&&Number.isSafeInteger(row.clauseRef.at))||row.obligation!==undefined&&(typeof row.obligation!=="string"||!row.obligation.trim())||seen.has(row.stage))throw error("USAGE","路线指定须指向实际分叉、feature 及非空唯一 run/skip 允许集合。")
    if(scope?.completion?.mode==="through-stage")throw error("ROUTE_OUTSIDE_SCOPE","本任务只到指定阶段验收，不能同时要求越过终点的路线；请调整任务合同。")
    seen.add(row.stage);return {...row,values:[...row.values].sort()}
  })
}
function effectiveRequests(journal,stage,feature){
  let current=null,version=journal[0]?.seq??1
  for(const e of journal){
    let rows
    if(e.type==="intent-authorized")rows=e.detail?.snapshot?.intent?.routeRequests
    else if(e.type==="decided")rows=acceptedContractEvent(journal,e)?.intent?.routeRequests
    else if(e.type==="route-recorded"&&e.detail?.requestCreated){
      if(e.detail.stage===stage&&e.detail.route===feature){current=e.detail.requestCreated;version=e.seq}continue
    }
    if(!Array.isArray(rows))continue
    const row=rows.find(r=>r.stage===stage&&r.feature===feature)??null
    if(!same(current,row)){current=row;version=e.seq}
  }
  return {request:current,version}
}
// 记录选择和投影使用同一策略：不能签发一个已知不合规的 run/skip，再让门永远待落实。
export function routeChoiceProblem(feature,request,choice,basis,policy){
  if(!request||!Array.isArray(request.values)||!request.values.includes(choice))return "实际选择不在本次指定允许值内。"
  const setting=policy?.routes?.[feature]??policy?.[feature]?.mode
  if(choice==='skip'&&(!basis?.trim()||setting==='required'))return "显式 skip 须有非空可定位依据，且策略不能要求执行。"
  if(choice==='run'&&setting==='disabled')return "当前策略明确关闭本路线，先核对实际指定和策略。"
  return null
}
export function routeSelectionClaim(target){
  const {stage,route,choice,basis,requestCreated}=target
  return {stage,route,choice,basis,...(requestCreated?{requestCreated}:{})}
}
export function routeDefinitionProblem(fork){
  return fork!==undefined&&(!fork||typeof fork!=="object"||Array.isArray(fork)||!["spec","e2e"].includes(fork.feature)||typeof fork.defaultOutcome!=="string"||typeof fork.onExplicit?.run!=="string"||typeof fork.onExplicit?.skip!=="string")?"实际分叉缺唯一合法的 defaultOutcome/onExplicit 定义。":null
}
export function routeProjection({workflow,stageId,scope,journal=[],intent={},policy,entrySeq}){
  const fork=workflow.stages.find(s=>s.id===stageId)?.route
  if(fork===undefined)return null
  const problem=routeDefinitionProblem(fork)
  if(problem)return {state:"blocked",code:"WORKFLOW_EDGE_INVALID",reason:problem}
  const stageEntrySeq=entrySeq??journal.findLast(e=>e.type==="task-opened"||e.type==="stage-advanced")?.seq??1
  const {request,version}=effectiveRequests(journal,stageId,fork.feature)
  // 仅已生效指定才参与判断；缺失的已知事实按损坏处理，不退回默认。
  const declared=(intent.routeRequests??[]).find(r=>r.stage===stageId&&r.feature===fork.feature)
  if(!same(declared??null,request))return {state:"blocked",feature:fork.feature,reason:"路线指定版本不可核验"}
  if(!request)return {state:"unspecified",feature:fork.feature,version,stageEntrySeq,outcome:fork.defaultOutcome}
  const selected=journal.findLast(e=>e.type==="route-recorded"&&e.detail?.stage===stageId&&e.detail?.route===fork.feature&&e.detail?.stageEntrySeq===stageEntrySeq)
  const decision=selected?.detail
  if(!decision || decision.requestVersion!==version || routeChoiceProblem(fork.feature,request,decision.choice,decision.basis,policy))return {state:"pending",feature:fork.feature,request,version,stageEntrySeq,decision:decision??null}
  return {state:"selected",feature:fork.feature,request,version,stageEntrySeq,selectionSeq:selected.seq,decision,outcome:fork.onExplicit?.[decision.choice]}
}
export function resolveTransition(view){
  const {workflow,scope,stageId}=view,stage=stageId??view.journal.findLast(e=>e.type==="stage-advanced")?.detail.to??scope.entry
  if(scope.completion?.mode==="through-stage"&&scope.completion.stage===stage || scope.completion?.mode!=="through-stage"&&(workflow.terminalStages??[]).includes(stage))return {kind:"complete",stage,outcome:"complete"}
  const route=routeProjection({...view,stageId:stage})
  if(route?.state==="pending")return {kind:"blocked",code:"ROUTE_REQUIRED",route,reason:"本次已指定 "+route.feature+"，尚无满足当前指定的实际选择或经 Human 授权修订的义务。"}
  if(route?.state==="blocked")return {kind:"blocked",code:route.code??"STATE_CORRUPT",route,reason:route.reason}
  const outcome=route?route.outcome:"pass"
  const edges=(workflow.edges??[]).filter(e=>e.from===stage&&e.outcome===outcome)
  if(typeof outcome!=="string"||edges.length!==1||!workflow.stages.some(s=>s.id===edges[0]?.to))return {kind:"blocked",code:"WORKFLOW_EDGE_INVALID",reason:"阶段 "+stage+" 没有唯一合法的 "+String(outcome)+" 正向边；核对工程图 defaultOutcome/onExplicit 或 pass。",route}
  return {kind:"advance",stage,outcome,edge:edges[0],route:route??null}
}
export function forwardStages(workflow,scope,current,intent){
  const stages=new Set([current]);if(scope.completion?.mode==="through-stage")return stages
  for(const stage of stages){
    if((workflow.terminalStages??[]).includes(stage))continue
    const fork=workflow.stages.find(s=>s.id===stage)?.route
    const request=(intent?.routeRequests??[]).find(r=>r.stage===stage&&r.feature===fork?.feature)
    const outcomes=routeDefinitionProblem(fork)?[]:fork===undefined?["pass"]:request?request.values.map(v=>fork.onExplicit[v]):[fork.defaultOutcome]
    for(const outcome of new Set(outcomes)){
      const edges=(workflow.edges??[]).filter(e=>e.from===stage&&e.outcome===outcome&&workflow.stages.some(s=>s.id===e.to))
      if(edges.length===1)stages.add(edges[0].to)
    }
  }
  return stages
}