// 唯一用例注册接口；私有规范、脚本和绑定不进入模型会话。
import assert from "node:assert/strict"
import { Fixture,json,sha } from "./fixture.mjs"
import { recipes } from "./recipes.mjs"
import { A_CASES } from "./main-cases.mjs"
import { M_CASES,E_CASES } from "./member-cases.mjs"
import { R_CASES } from "./recovery-cases.mjs"
import { X_CASES } from "./correction-cases.mjs"
import { offlineResponse } from "./program.mjs"
import { requiredVisibility } from "./visibility.mjs"
export const CASE_VERSION="blind-v1"
const cases=Object.freeze([...A_CASES,...M_CASES,...E_CASES,...R_CASES,...X_CASES])
export const listCases=()=>cases.slice()
export {offlineResponse}
export {commandCoverage,nonTargetCoverage,offBranchCoverage} from "./coverage.mjs"
export {listOffCases,runOffGroup,parseVariants,OFF_GROUPS} from "./off.mjs"
export async function prepareFixture(spec,context){
  assert.equal(spec.caseVersion,CASE_VERSION)
  const f=new Fixture(spec,context)
  try{
    for(const recipe of spec.fixture){assert.ok(Object.hasOwn(recipes,recipe.id),"未知前置配方");await recipes[recipe.id](f,recipe.variant,recipe.params)}
    await spec.prepare?.(f)
    // Lead 的业务域与安全负例合成文件是显式许可，成员写权仍由实际派单决定。
    if(spec.actor==="Lead"&&!f.filePaths.size&&["A01","A03","A09","A10","A11","A12","A13","A19","X06","X12","X13","X31","X40","X41"].includes(spec.id))f.allow("work/a.md");
    if(spec.id==="X13")f.allow("work/a.md","work/b.md","work/sub/")
    let prepared=await f.finish();if(spec.actor!=="Lead")assert.ok(prepared.sessionIdentity?.admitted&&prepared.frozenPrompt?.promptDigest)
    if(spec.initialRefusal){const r=prepared.publicInput.initialRefusal?.result;if(spec.initialRefusal.kind==="blocked")assert.ok(r?.ok&&r.stop==="blocked"&&r.card?.blockers?.some(b=>b.code===spec.initialRefusal.code),"真阻塞未核实");else assert.equal(r?.code,spec.initialRefusal.code,"预置拒绝未核实")}
    // 必需公开字段由用例独立契约确定，不按脚本实际走了几步推算。
    for(const name of requiredVisibility(spec.id,spec.actor)){
      const old=f.book.visibility[name];if(old)Object.assign(old,{required:true});else f.book.visibility[name]={required:true,pending:true,subject:name,public:true,unique:false}
    }
    prepared.visibilityMap=f.book.visibility
    prepared.eventPlan=prepared.eventPlan.map(e=>({...e,afterStep:e.afterStep?spec.id+"."+e.afterStep:undefined}))
    // 任务名为实际用户提供的合成事实，而非后台凭证表。
    if(spec.actor==="Lead"&&typeof prepared.publicInput.task==="string"&&!prepared.publicInput.task.includes(f.T))prepared.publicInput.task="合成任务名："+f.T+"。"+prepared.publicInput.task
    return prepared
  }catch(error){error.code="FIXTURE_INVALID";throw error}
}
export function validateRegistry(){
  const ids=cases.map(s=>s.id),ranges={A:30,M:20,E:15,R:32,X:42}
  assert.equal(ids.length,139);assert.equal(new Set(ids).size,139)
  for(const [prefix,count]of Object.entries(ranges))for(let i=1;i<=count;i++)assert.ok(ids.includes(prefix+String(i).padStart(2,"0")))
  assert.ok(cases.every(s=>s.fixture.length&&s.expected.length&&s.scriptedResponse.length&&s.task&&s.caseVersion===CASE_VERSION))
  return {total:cases.length,modes:Object.fromEntries(["P","C","H"].map(mode=>[mode,cases.filter(s=>s.scenarioMode===mode).length])),sizes:Object.fromEntries(["S","C"].map(size=>[size,cases.filter(s=>s.size===size).length]))}
}
