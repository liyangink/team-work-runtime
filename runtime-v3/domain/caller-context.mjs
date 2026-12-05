// 调用身份来自宿主执行对象，不进入 argv、环境变量或模型可填参数。终端只有 caller-reported 来源。
import { AsyncLocalStorage } from "node:async_hooks"
import { actorRef, taskInstanceOf } from "./keyseal.mjs"
const calls=new AsyncLocalStorage()
export const invocation=()=>calls.getStore()??null
export const withHostInvocation=(caller,config,fn)=>calls.run({caller,config},fn)
// 同一次公共调用的短暂观测信息，只描述真实成功/未证写入，不参与授权或持久化。
export function observeOperation(fn){return calls.run({...invocation(),operation:{committed:0,uncertain:0}},fn)}
export function observeWriteAttempt(){const op=invocation()?.operation;if(op)op.uncertain++}
export function observeWriteApplied(){const op=invocation()?.operation;if(op){op.committed++;op.uncertain=Math.max(0,op.uncertain-1)}}
export function hostCaller(exec){
  const agent=exec?.agent,header=agent?.session?.header
  if(typeof agent?.id!=="string"||!agent.id||header?.id!==agent.id||typeof header.cwd!=="string"||!header.cwd)return null
  return {sessionId:agent.id,parentSession:header.parentSession??null,cwd:header.cwd}
}
export function boundActor(view){
  const current=invocation()?.caller
  if(!current)return null
  const lead=view.journal[0]?.detail?.creation?.leadSession
  if(lead&&current.sessionId===lead)return actorRef(taskInstanceOf(view),"Lead",lead,"host-bound")
  if(!lead||current.parentSession!==lead)return null
  const registry=view.journal.findLast(e=>e.type==='registry-committed')?.detail.registry??view.registry
  const stageEntry=view.journal.findLast(e=>e.type==='task-opened'||e.type==='stage-advanced')?.seq
  const dispatch=view.journal.findLast(e=>e.type==='dispatched'&&e.detail.stageEntrySeq===stageEntry&&registry?.mappings?.[e.detail.key]===current.sessionId)
  if(!dispatch)return null
  const role=dispatch.detail.role[0].toUpperCase()+dispatch.detail.role.slice(1)
  return {...actorRef(taskInstanceOf(view),role,current.sessionId,"host-bound"),dispatchKey:dispatch.detail.key}
}
export function reportAuthor(view,dispatch){
  const current=invocation()?.caller,actual=boundActor(view)
  if(current){
    const role=dispatch.detail.role[0].toUpperCase()+dispatch.detail.role.slice(1)
    const registry=view.journal.findLast(e=>e.type==='registry-committed')?.detail.registry??view.registry
    if(!actual||actual.role!==role||registry?.mappings?.[dispatch.detail.key]!==current.sessionId)throw Object.assign(new Error('实际调用会话与派单角色或映射不一致；请使用原合法会话报告。'),{code:'AUTH_ACTOR_INVALID'})
    return actorRef(taskInstanceOf(view),role,actual.bindingRef,"host-bound")
  }
  return actorRef(taskInstanceOf(view),dispatch.detail.role[0].toUpperCase()+dispatch.detail.role.slice(1),dispatch.detail.key,"caller-reported")
}
