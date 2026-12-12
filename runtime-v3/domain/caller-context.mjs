// 调用身份来自宿主执行对象，不进入 argv、环境变量或模型可填参数。终端只有 caller-reported 来源。
import { AsyncLocalStorage } from "node:async_hooks"
import { actorRef, taskInstanceOf } from "./keyseal.mjs"
const calls=new AsyncLocalStorage()
export const invocation=()=>calls.getStore()??null
export const withHostInvocation=(caller,config,fn)=>calls.run({caller,config,surface:'native'},fn)
// 私有适配器才有受控推进及自动 abort 入口；公开参数无此槽。
export const withDispatchInvocation=(caller,config,fn)=>calls.run({caller,config,surface:'dispatch'},fn)
// 终端/MCP 适配器在非原生身份下传递并发隔离的配置快照，不触发 nativeInvocation()。
export const withTerminalConfig=(config,fn)=>calls.run({caller:null,config,surface:'cli'},fn)
export const nativeInvocation=()=>['native','dispatch'].includes(invocation()?.surface)
export const controlledDispatch=d=>d?.briefVersion===1&&d?.originSurface==='NativeBound'&&d?.managedBy==='dsh-dispatch'
// 同一次公共调用的短暂观测信息，只描述真实成功/未证写入，不参与授权或持久化。
export function observeOperation(fn){return calls.run({...invocation(),operation:{committed:0,uncertain:0,advances:[]}},fn)}
export function observeWriteAttempt(){const op=invocation()?.operation;if(op)op.uncertain++}
export function observeWriteApplied(){const op=invocation()?.operation;if(op){op.committed++;op.uncertain=Math.max(0,op.uncertain-1)}}
export function hostCaller(exec){
  const agent=exec?.agent,header=agent?.session?.header
  if(typeof agent?.id!=="string"||!agent.id.trim()||header?.id!==agent.id||typeof header.cwd!=="string"||!header.cwd.trim()||header.parentSession!=null&&(typeof header.parentSession!=='string'||!header.parentSession.trim()||header.parentSession===agent.id))return null
  return {sessionId:agent.id,parentSession:header.parentSession??null,cwd:header.cwd}
}
export function boundActor(view){
  const current=invocation()?.caller
  if(!current)return null
  const lead=view.journal[0]?.detail?.creation?.leadSession
  if(lead&&current.sessionId===lead&&current.parentSession===(view.journal[0]?.detail.creation?.leadParent??null))return actorRef(taskInstanceOf(view),"Lead",lead,"host-bound")
  if(!lead||current.parentSession!==lead)return null
  const registry=view.journal.findLast(e=>e.type==='registry-committed')?.detail.registry??view.registry
  const stageEntry=view.journal.findLast(e=>e.type==='task-opened'||e.type==='stage-advanced')?.seq
  const dispatch=view.journal.findLast(e=>e.type==='dispatched'&&e.detail.stageEntrySeq===stageEntry&&registry?.mappings?.[e.detail.key]===current.sessionId)
  if(!dispatch)return null
  const role=dispatch.detail.role[0].toUpperCase()+dispatch.detail.role.slice(1)
  return {...actorRef(taskInstanceOf(view),role,current.sessionId,"host-bound"),dispatchKey:dispatch.detail.key}
}
// 原会话的历史活动资格仅用于拒收迟报的事实记录，不是当前角色或签封身份。
export function mappedReportActor(view,dispatch){
 const current=invocation()?.caller,lead=view.journal[0]?.detail?.creation?.leadSession
 if(!current||!lead||current.parentSession!==lead||current.sessionId===lead||!dispatch)return null
 const registry=view.journal.findLast(e=>e.type==='registry-committed')?.detail.registry??view.registry
 if(registry?.mappings?.[dispatch.detail.key]!==current.sessionId)return null
 return actorRef(taskInstanceOf(view),dispatch.detail.role[0].toUpperCase()+dispatch.detail.role.slice(1),current.sessionId,'host-bound')
}
export function reportAuthor(view,dispatch,{activityOnly=false}={}){
 const current=invocation()?.caller
 if(current){
   const original=mappedReportActor(view,dispatch),actual=boundActor(view)
   if(!original||!activityOnly&&(!actual||actual.role!==original.role))throw Object.assign(new Error('实际调用会话与派单角色或映射不一致；请使用原合法会话报告。'),{code:'AUTH_ACTOR_INVALID',effect:'not-applied'})
   return original
 }
 if(nativeInvocation())throw Object.assign(new Error('原生会话身份不可核验。'),{code:'AUTH_ACTOR_INVALID',effect:'not-applied'})
 if(controlledDispatch(dispatch.detail)||view.journal[0]?.detail?.creation?.leadSession&&view.journal.findLast(e=>e.type==='registry-committed')?.detail.registry?.mappings?.[dispatch.detail.key])throw Object.assign(new Error('受控原生派单只能由实际绑定的成员会话报告。'),{code:'AUTH_ACTOR_INVALID',effect:'not-applied'})
 return actorRef(taskInstanceOf(view),dispatch.detail.role[0].toUpperCase()+dispatch.detail.role.slice(1),dispatch.detail.key,'caller-reported')
}
