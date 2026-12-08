// 权威日志批次。每条事件保持原有可读形状，批序、摘要及实例标识让截断和混入的记录不可被视图补全。
import { readFile } from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { atomicWrite } from "./transactions.mjs"
import { digestValue } from "../domain/digests.mjs"
import { validateDecisionFacts } from "../domain/decision-choice.mjs"
import { validateClauseFacts } from "../domain/clauses.mjs"
import { leaseFormat, keysealHistory } from "../domain/task-format.mjs"
import { validateLeaseFacts } from "../domain/lease-facts.mjs"
import { validateCheckFacts } from "../domain/check-observations.mjs"
import { requireWritableFormat } from "../domain/task-format.mjs"
import { PROTOCOL, protocolOf } from "../domain/keyseal.mjs"
import { observeWriteAttempt, observeWriteApplied } from "../domain/caller-context.mjs"

const EVENT_TYPES = new Set(["task-opened","intent-prepared","intent-authorized","packages-planned","re-planned","packages-model-materialized","package-resources-committed","roles-initialized","role-models-changed","registry-committed","decision-issued","decided","route-recorded","dispatched","dispatch-superseded","dispatch-aborted","report-committed","blocked-resolved","stage-advanced","task-completed","session-reset","writer-activity","writer-released","writer-release-revoked","access-set","grant-issued","grant-derived","key-used","key-revoked","seal-issued","seal-revoked","check-scope-changed","artifact-restored","archive-authorized","artifact-retake-requested","contract-confirmed","seal-delegated","delegation-revoked","delegation-consumed","material-removal-authorized"])
const oldAuthority=new Set(["intent-authorized","access-set","grant-issued","grant-derived","key-used","key-revoked"])
const corrupt = (message) => Object.assign(new Error(message),{code:"STATE_CORRUPT"})
const stale = (message) => Object.assign(new Error(message),{code:"DECISION_STALE"})
const retiredControl=e=>["decision-issued","decided","intent-authorized"].includes(e.type)&&(e.detail?.recoveryAuthorization||e.detail?.migrate)
function validateFacts(journal,workflow){
  try{
    validateDecisionFacts(journal)
    validateClauseFacts(journal)
    validateCheckFacts(journal)
    if(leaseFormat(journal))validateLeaseFacts(journal,workflow)
  }catch(error){if(error.code)throw error;throw corrupt('原任务业务事实形状损坏：'+error.message)}
}
export function parseJournal(raw,{workflow}={}) {
  const lines=typeof raw==="string"?raw.split("\n").filter((line)=>line.trim()):[]
  if(!lines.length)throw corrupt("任务日志为空；保留原任务并核对可信备份。")
  const journal=lines.map((line,index)=>{
    let e
    try{e=JSON.parse(line)}catch{throw corrupt("任务日志第 "+(index+1)+" 条不是有效 JSON；保留原件。")}
    if(!e || typeof e!=="object" || Array.isArray(e) || typeof e.type!=="string" || !e.type)throw corrupt("任务日志第 "+(index+1)+" 条不是有效事件。")
    return e
  })
  const first=journal[0],protocol=first.detail?.protocol
  if(![PROTOCOL,"keyseal/1"].includes(protocol)&&journal.slice(1).some(e=>e.commit?.protocol!==undefined))throw corrupt("日志含新协议批次但首记录无相同协议；不能当历史任务降级。")
  if([PROTOCOL,"keyseal/1"].includes(protocol)){
    const instance=first.detail.taskInstance
    if(first.seq!==1 || first.type!=="task-opened")throw corrupt("新协议首记录损坏。")
    const ids=new Set()
    for(let i=1;i<journal.length;){
      const b=journal[i].commit
      if(b?.protocol!==protocol || b.taskInstance!==instance || typeof b.id!=="string" || ids.has(b.id) || !Number.isSafeInteger(b.count) || b.count<=0 || !Number.isSafeInteger(b.baseSeq) || b.baseSeq!==i || i+b.count>journal.length)throw corrupt("权威日志批次头损坏、重复或不完整；不能从缓存补造。")
      ids.add(b.id)
      const group=journal.slice(i,i+b.count)
      for(const [offset,e] of group.entries()){
        const c=e.commit
        // 新任务只接受新协议决定来源，不给旧双卡或迁移决定进入执行投影的机会。
        if(protocol===PROTOCOL&&(retiredControl(e)||oldAuthority.has(e.type)))throw corrupt("新协议日志包含已退役的双卡/迁移控制事实；保留原件，不执行旧控制分支。")
        if(e.seq!==i+offset+1 || !EVENT_TYPES.has(e.type) || e.type==="task-opened" || c?.id!==b.id || c.index!==offset || c.count!==b.count || c.taskInstance!==instance || c.protocol!==protocol || c.baseSeq!==b.baseSeq || c.digest!==b.digest || digestValue(c.source??null)!==digestValue(b.source??null))throw corrupt("权威日志批次成员不一致；保留原任务。")
      }
      const plain=group.map(({commit,...e})=>e)
      if(digestValue({events:plain,source:b.source??null})!==b.digest)throw corrupt("权威日志批次摘要不一致。")
      i+=b.count
    }
  }
  validateFacts(journal,workflow)
  return journal
}

// 调用者已持任务锁。先做业务核验及快照准备，再一次替换日志；所有 JSON 视图只能随后刷新。
export async function commitRecipe(task, events, {operationId=randomUUID(), source=null}={}) {
  if(!Array.isArray(events)||!events.length||events.some(e=>!EVENT_TYPES.has(e.type)||e.type==="task-opened"||retiredControl(e)||oldAuthority.has(e.type)))throw corrupt("提交包含未登记领域效果。")
  const file=path.join(task.root,"journal.jsonl"),raw=await readFile(file,"utf8"),previous=parseJournal(raw,{workflow:task.workflow})
  const scope=JSON.parse(await readFile(path.join(task.root,"scope.json"),"utf8"))
  const {mode,taskInstance,intakeVersion}=protocolOf(scope,previous[0])
  if(mode!==PROTOCOL)throw Object.assign(new Error("历史任务只读；另开新任务重新授权。"),{code:"TASK_HISTORY_ONLY"})
  requireWritableFormat(intakeVersion)
  if(task.journal[0]?.detail?.taskInstance!==taskInstance)throw stale("任务实例已变化，拒绝旧操作。")
  const existing=previous.filter(e=>e.commit?.id===operationId)
  const payload=events.map(({type,detail})=>({type,detail}))
  if(existing.length){
    if(digestValue(existing.map(({type,detail})=>({type,detail})))!==digestValue(payload) || digestValue(existing[0].commit.source??null)!==digestValue(source??null))throw stale("同一操作 ID 的事实或提交来源不同。")
    task.journal=previous
    return {journal:previous,entries:existing,idempotent:true,operationId}
  }
  if(previous.length!==task.journal.length || digestValue(previous)!==digestValue(task.journal))throw stale("锁内任务读取版本已变化，请重新取证。")
  const plain=events.map((event,i)=>JSON.parse(JSON.stringify({...event,seq:previous.length+i+1,at:event.at??new Date().toISOString()})))
  const batch={protocol:PROTOCOL,taskInstance,id:operationId,baseSeq:previous.length,count:plain.length,digest:digestValue({events:plain,source:source??null}),source}
  const entries=plain.map((event,index)=>({...event,commit:{...batch,index}}))
  validateFacts([...previous,...entries],task.workflow)
  const separator=raw.endsWith("\n")?"":"\n"
  observeWriteAttempt()
  await atomicWrite(file,raw+separator+entries.map(e=>JSON.stringify(e)+"\n").join(""))
  task.journal=[...previous,...entries]
  observeWriteApplied()
  return {journal:task.journal,entries,operationId,idempotent:false}
}
