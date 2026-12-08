// 只在实体隔离子进程执行；实际宿主冷会话、内部真值和脚本证据不进入模型。
import fs from 'node:fs'
import path from 'node:path'
import {createContext} from './context.mjs'
import {startCaseHost} from './case-host.mjs'
import {runScenario} from '../cases/recipes.mjs'
export async function executeWorker(config){
const {cell,spec,hostRoot,probe,simulation,liveTarget}=config;let context,host,evidence
try{
 context=await createContext({cell,spec,simulation,liveTarget});evidence=context.evidence
 if(spec.surface==='N'){host=await startCaseHost(context,hostRoot);context.host=host}
 await runScenario(context,probe)
}catch(e){evidence??={id:spec.id,runId:cell.runId,arm:spec.arm,events:[],usage:{externalRequests:0}};if(e.code==='TW_CORRECTION_LIMIT'&&evidence.events?.some(r=>r.kind==='correction/limit'))evidence.stopReason=e.code;else {evidence.error=e.code??'WORKER_FAILED';evidence.detail=String(e.stack??e.message).split(cell.root).join('<CELL>').split(hostRoot??'<none>').join('<HOST>').slice(0,500)}}
finally{if(evidence?.error&&context?.responseSeam)try{await context.responseSeam.stop(evidence.error)}catch{};if(host)try{await host.close()}catch(e){evidence.error??=e.code??'HOST_CLOSE_FAILED';evidence.closeDetail=String(e.message).split(cell.root).join('<CELL>').slice(0,200)};try{await context?.responseSeam?.close()}catch(e){evidence.error??=e.code??'RESPONSE_LEDGER_CLOSE_FAILED'};context?.closeBridge?.();fs.writeFileSync(path.join(cell.root,'evidence','run.json'),JSON.stringify(evidence)+'\n',{flag:'wx',mode:0o600});process.exitCode=evidence.error?1:0}
}
