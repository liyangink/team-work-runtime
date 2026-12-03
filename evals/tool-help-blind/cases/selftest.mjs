// 本包独立自检。真实用量在关闭后汇总，缺计数不是零；仅运行新增评测专项。
import assert from "node:assert/strict"
import {freezePackage,createContext} from "../core/index.mjs"
import {listCases,prepareFixture,offlineResponse,validateRegistry} from "./index.mjs"
import * as judge from "../judge/index.mjs"
const mode=process.argv[2]??"prepare",ids=process.argv.slice(3),specs=listCases().filter(s=>!ids.length||ids.includes(s.id))
console.log("注册",JSON.stringify(validateRegistry()));console.log("本包运行面：可信机械或 controlled-diagnostic；正式 N 实际宿主由组合入口另验。");const frozen=freezePackage();let fail=0,tested=specs.length,external=0,unknown=0
function count(value){if(!Number.isSafeInteger(value)||value<0){unknown++;return false}external+=value;return value===0}
function reason(error){return String(error?.message??error).split("\n").slice(0,5).join(" ").replace(/(?:\/Users\/|\/home\/)[^\s"]+/g,"<PRIVATE_PATH>")}
try{
  if(mode==="off"){
    const {listOffCases,runOffGroup}=await import("./off.mjs"),list=listOffCases().filter(g=>!ids.length||ids.includes(g.id));tested=list.reduce((n,g)=>n+g.variants.length,0)
    for(const g of list){const r=await runOffGroup(g.id,{frozen});fail+=r.failed;if(!count(r.externalRequests)&&!r.failed)fail++;console.log(g.id,r.passed+"/"+r.planned,"失败",r.failed,JSON.stringify(r.variants.filter(v=>!v.passed).map(v=>({name:v.name,code:v.code,reason:v.reason,audit:v.audit?.violations?.map(x=>x.code)}))))}
  }else if(mode==="prepare"){
    for(const s of specs){let context,error,prepared,usage;try{context=await createContext({frozen,spec:s,judge});prepared=await prepareFixture(s,context);assert.ok(prepared.precheckResults.every(p=>p.passed))}catch(e){error=e}finally{if(context){try{usage=context.close().usage}catch(e){error??=e}finally{context.cleanup()}}}if(!count(usage?.externalRequests))error??=Error("关闭后的外部请求计数未证实为零");if(error){fail++;console.log(s.id,"前置失败",reason(error))}else console.log(s.id,"前置通过",prepared.constructionEvidence.length)}
  }else if(mode==="drive"){
    const {runCase}=await import("../core/driver.mjs")
    for(const s of specs){try{const {result,evidence}=await runCase(s,{frozen,hostMode:"controlled-diagnostic"},{prepareFixture,offlineResponse,judge});const terminal=evidence.events?.filter(e=>e.source==="scripted-target"&&e.kind==="tool/result").at(-1),zero=count(evidence.usage?.externalRequests),good=zero&&result.runStatus==="verified"&&result.grade===(s.scenarioMode==="C"?"corrected_once":"first_pass");if(!good)fail++;console.log(s.id,result.runStatus,result.grade,result.reason??"",good?"":JSON.stringify({last:terminal&&{step:terminal.step,code:terminal.result?.code,result:terminal.result?.ok,stop:terminal.result?.stop},branches:result.branchEvidence?.filter(b=>b.status!=="met").map(b=>({step:b.step,status:b.status})),detail:evidence.reasonDetail,violations:result.violations}).slice(0,1700))}catch(e){unknown++;fail++;console.log(s.id,"驱动失败",reason(e))}}
  }else throw Error("只允许 prepare、drive 或 off")
}finally{frozen.cleanup()}
console.log("合计",tested,"失败",fail,"实际外部模型请求",unknown?"unresolved（已核 "+external+"，缺计数 "+unknown+"）":external);if(fail||unknown||external)process.exitCode=1
