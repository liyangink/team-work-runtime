// 仅在明确的零模型依赖替身场景使用；不冒称真实 DSH 会话或宿主准入。
import {randomUUID} from 'node:crypto'
import {invariant,sha} from './physical.mjs'
export function createControlledHost({parent,record,getDispatch,findBySession}){
  const stored=new Map(),live=new Map();let overrides={},callContext={}
  function observe(session,event){session.events.push(event);record({kind:event.type,data:event.data,eventSeq:session.events.length,hostKind:'controlled-host',source:'scripted-role',phase:callContext.phase??'prepare',parentEvent:callContext.parentEvent,content:event.data,session:session.id,parentSession:session.header.parentSession,actor:session.role??'Owner',key:session.key})}
  function prompt(session,blocks,admit=true){const messageId=randomUUID(),text=blocks.find(b=>b.type==='text')?.text;observe(session,{type:'agent/inbox/spliced',data:{inserted:[{id:messageId,content:blocks}]}});if(admit)observe(session,{type:'user/message',data:{content:blocks}});session.lastText=text;return messageId}
  function makeSession(id,parentId,role,key,target){const session={id,role,key,header:{id,parentSession:parentId,cwd:parent.header.cwd,model:target},events:[],inheritedEventCount:0,snapshotEvents(){return session.events},turnActive:false,notificationReachable:false};stored.set(id,session);live.set(id,session);return session}
  const sessions={get:id=>live.get(id),flush:async s=>stored.get(s.id)===s}
  const persistence={stat:async id=>stored.has(id)?{header:stored.get(id).header}:undefined,open:async id=>{
    const s=stored.get(id);invariant(s,'CONTROLLED_SESSION_MISSING');if((overrides.unknownReceiptKeys??[]).includes(s.key)||s.unknownReceipt)throw Object.assign(new Error('合成收单读取未确认'),{code:'FIXTURE_RECEIPT_UNKNOWN'})
    return {inheritedEventCount:0,read:async()=>({events:s.events.slice(),truncated:false,hasMore:false}),close:async()=>{}}
  }}
  const subagents={getProvider:name=>name==='spawn'?{prepareContinuable:()=>{}}:undefined,resolveMaxDepth:()=>1,
    startActivation:async ({childId,request,parent:actualParent,prompt:blocks,agentOptions})=>{
      actualParent??=request.parent;blocks??=request.prompt;agentOptions??=request.agentOptions
      invariant(actualParent.id===parent.id&&!stored.has(childId),'CONTROLLED_CREATE_MISMATCH')
      const original=blocks.find(b=>b.type==='text')?.text,key=/^# (?:派单|续派|续派全量变体)（key: ([^）]+)）/.exec(original??'')?.[1],dispatch=getDispatch(key)
      invariant(dispatch&&(dispatch.prompt===original||dispatch.promptFull===original),'CONTROLLED_FROZEN_MISMATCH')
      const s=makeSession(childId,parent.id,dispatch.role,key,agentOptions)
      s.unknownReceipt=(overrides.unknownReceiptPackages??[]).includes(dispatch.package??dispatch.packageId)||(overrides.unknownReceiptKeys??[]).includes(key)
      record({kind:'host/create',hostKind:'controlled-host',source:'native-binding',phase:callContext.phase,parentEvent:callContext.parentEvent,session:parent.id,actor:'Lead',childSession:childId,key,wave:dispatch.waveId,modelRef:dispatch.modelRef,promptSha256:sha(original)})
      const messageId=prompt(s,blocks,!s.unknownReceipt);return {childId,messageId}
    },sendMessage:async (p,id,blocks)=>{
      invariant(p.id===parent.id&&stored.has(id),'CONTROLLED_FOLLOWUP_MISMATCH');const s=stored.get(id);live.set(id,s)
      const text=blocks.find(b=>b.type==='text')?.text;const key=/^# (?:派单|续派|续派全量变体)（key: ([^）]+)）/.exec(text??'')?.[1];if(key)s.key=key
      return prompt(s,blocks)
    }}
  const llm={resolveCallConfig:async target=>({...target})}
  return {stored,live,sessions,persistence,subagents,llm,setCall(opts,context){overrides=opts??{};callContext=context;for(const [id,s] of stored){if((overrides.coldKeys??[]).includes(s.key))live.delete(id);if((overrides.priorActiveKeys??[]).includes(s.key)){s.turnActive=true;s.notificationReachable=true}}},
    getService:name=>({sessions,sessionPersistence:persistence,subagents,llm})[name],
    precheckFailed(dispatch){const roleModel=dispatch?.modelRef,model=roleModel?.provider+'/'+roleModel?.modelName;return (overrides.precheckFailPackages??[]).includes(dispatch?.package??dispatch?.packageId)||(overrides.precheckFailModels??[]).includes(model)||overrides.precheckFail===true},
    applyDispatchOverrides(waves){for(const item of waves??[]){const key=item.dispatchKey??item.key,id=item.mappedAgentId??item.expectedAgentId,s=stored.get(id);if(s&&(overrides.priorActiveKeys??[]).includes(key)){s.turnActive=true;s.notificationReachable=true;live.set(id,s)}if(s&&(overrides.coldKeys??[]).includes(key))live.delete(id);if(s&&(overrides.unknownReceiptKeys??[]).includes(key))s.unknownReceipt=true}},
    addTerminal(dispatch,id){const s=makeSession(id,parent.id,dispatch.role,dispatch.key,dispatch.modelRef);prompt(s,[{type:'text',text:dispatch.promptFull??dispatch.prompt}]);return s},
    async identity(dispatch,sid){const s=stored.get(sid);if(!s||s.header.parentSession!==parent.id)return null;const expected=[dispatch.prompt,dispatch.promptFull].filter(Boolean),received=s.events.some(e=>e.type==='agent/inbox/spliced'&&e.data.inserted.some(m=>m.content.some(b=>expected.includes(b.text)))),admitted=s.events.some(e=>e.type==='user/message'&&e.data.content.some(b=>expected.includes(b.text)));if(!received||!admitted)return null;return {session:s,received,admitted}}
  }
}
