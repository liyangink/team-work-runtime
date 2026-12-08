// 真实 DSH adapter 边界：观察全部实际消息/schema/工具历史，独立用原会话事件与冻结来源核对。
import {createHash,randomUUID} from 'node:crypto'
import {isDeepStrictEqual as equal} from 'node:util'
const sha=x=>createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex')
const keys=x=>Object.keys(x??{})
const emptyCollection=x=>Array.isArray(x)?x.length===0:x&&typeof x==='object'?keys(x).length===0:x===undefined
const textOf=m=>m.content?.map(b=>b.type==='text'?b.text:null)
const allowedSourceKinds=new Set(['system-prompt','user','runtime-context','skill-catalog','model','subagent-settled','agent-message','repeat-tool-reminder','tool'])
const knownSections=new Set(['working-directory:current','sandbox:policy','approval:policy','subagent:identity','subagent:delegation'])
// 宿主真实 spawn 协调尾块（区别于冻结派单正文）；未知版本/字节不得猜测放行。
const confirmedDeliveryHint="Your final answer is delivered automatically if your parent is still online. Include the result and relevant evidence in that answer; the parent does not receive your full transcript, tool output, or reasoning. If your last action is a message to your parent, the completion notice omits your final answer; include the result and relevant evidence in that message."
const blockKind={'system-prompt':'system','runtime-context':'system','skill-catalog':'skill-catalog',user:'user-message',model:'assistant-message','subagent-settled':'coordination','agent-message':'coordination','repeat-tool-reminder':'coordination',tool:'tool-result'}
const repeatedToolText='You are repeating the exact same tool call with identical arguments. Carefully analyze the previous result before calling again: if the task is not complete, try a different approach or different arguments instead of repeating the call.'
// 真实宿主的重复工具提醒只按该原事件、固定正文及已执行同会话同参调用核实，不允许任意 runtime 来源文字。
export function verifiedRepeatReminder(message,previous,sid,issuedCalls,hostResults){const s=message.source,m=/^(.+) × ([0-9]+)$/.exec(s?.summary??'');if(message.role!=='user'||s?.kind!=='repeat-tool-reminder'||s.form!=='notice'||!m||message.content?.length!==1||message.content[0]?.type!=='text'||message.content[0].text!==repeatedToolText)return false;const n=Number(m[2]),calls=previous.filter(x=>x.role==='assistant').flatMap(x=>(x.content??[]).filter(b=>b.type==='tool-call'));if(!Number.isSafeInteger(n)||n<3||calls.length<n)return false;const tail=calls.slice(-n),first=issuedCalls.get(tail[0].id);return !!first&&first.name===m[1]&&new Set(tail.map(c=>c.id)).size===n&&tail.every(c=>{const v=issuedCalls.get(c.id),r=hostResults.get(c.id);return v?.session===sid&&r?.session===sid&&v.name===m[1]&&equal(v.args,first.args)})}
// 普通续聊只承认本格已准入且同任务的直系父子，冷目标须核实际持久化身份与原派单正文。
export function admittedMessageRelation(from,to){return !!(from?.admitted&&to?.admitted&&typeof from.sessionId==='string'&&typeof to.sessionId==='string'&&from.sessionId!==to.sessionId&&(to.parentSessionId===from.sessionId||from.parentSessionId===to.sessionId)&&(!from.task||!to.task||from.task===to.task))}
export function verifiedMessageRecipient(to,header,project,events){if(!to?.admitted||header?.id!==to.sessionId||header.cwd!==project||(header.parentSession??null)!==(to.parentSessionId??null))return false;if(events===undefined||!to.parentSessionId)return true;const expected=[to.prompt,to.promptFull].filter(x=>typeof x==='string'&&x.length);return expected.length>0&&Array.isArray(events)&&events.some(e=>e.type==='user/message'&&((e.data?.message??e.data)?.content??[]).some(b=>expected.includes(b.text)))}
// 真实产品补投提醒的来源必须绑定已准入原成员、原父、当前派单及该次实际发送/宿主事件；不能凭字面提醒作为通行证。
export function bindNativeReminder(message,agent,event,prior,reminders,reminderText){
  const sender=agent.session.header.parentSession,id=message.id,eventId=(event?.data?.message??event?.data)?.id;
  if(!sender||message.source?.senderSessionId!==sender||!prior?.admitted||prior.parentSessionId!==sender||typeof id!=='string'||!id||eventId!==id)return false;
  if(!message.content?.some(b=>b.type==='text'&&b.text===reminderText))return false;
  const candidates=reminders.filter(p=>p.sender===sender&&p.recipient===agent.id&&p.key===prior.key&&p.text===reminderText&&(!p.messageId||p.messageId===id)&&(!p.observedId||p.observedId===id));
  // 下一次合法补投尚未返回消息 ID 时，重放旧提醒必须优先命中已绑定的旧 ID，不能把新待绑定发送当作旧消息来源。
  const bound=candidates.filter(p=>p.messageId===id||p.observedId===id),found=bound.length?bound:candidates.filter(p=>!p.messageId&&!p.observedId);
  if(found.length!==1)return false;found[0].observedId=id;return true
}
export function inspectHostInput(options,{agent,schemas,l0,skillCatalog,knownUserTexts,frozenPrompts,scriptedText,knownParent,project,target,runId,marker,auditBeforeRequest,privateDigests=[],privateFragments=[],issuedCalls=new Map(),hostResults=new Map(),caseId='OFF-real-host',knownAssistantTexts,knownReasonings,knownNotifications=false,knownAgentSender,knownNotificationSender,knownNativeReminder,verifyRenderedResult,requireSkillCatalog=false}){
  const violations=[],reject=code=>violations.push({code,kind:'incomplete'}),approved=[],actual=[]
  const events=agent?.session?.snapshotEvents?.()??[],sid=options.sessionId,requestId=randomUUID(),id=caseId;const anchor=type=>{const index=events.findLastIndex(e=>e.type===type);return index<0?null:{index,type,sha256:sha(events[index]),seq:events[index].seq??null}};const stepAnchor=anchor('step/start'),headerAnchor=anchor('request/header');if(!stepAnchor||!headerAnchor)reject('HOST_REQUEST_EVENT_ANCHOR_MISSING')
  if(!agent||agent.id!==sid||agent.session.header.cwd!==project)reject('HOST_REQUEST_IDENTITY_UNRESOLVED')
  if(options.provider!==target.provider||options.model!==target.model||options.reasoningEffort!==target.reasoningEffort)reject('HOST_REQUEST_TARGET_MISMATCH')
  const knownOptionKeys=new Set(['messages','tools','toolHistory','sessionId','signal','provider','model','reasoningEffort'])
  if(keys(options).some(k=>!knownOptionKeys.has(k)))reject('HOST_REQUEST_OPTION_UNOBSERVED')
  if(!Array.isArray(options.messages)||!Array.isArray(options.tools))reject('HOST_REQUEST_SHAPE_UNRESOLVED')
  for(const [index,m] of (options.messages??[]).entries()){
    const source=typeof m.source==='string'?m.source:m.source?.kind,kind=blockKind[source]??'system',sourceId='session/'+sid+'/message/'+index
    const texts=textOf(m),joined=texts?.join('\n')??''
    const role=m.role,expectedType=role==='system'?'system/message':role==='assistant'?'assistant/message':role==='user'?'user/message':role==='tool'?'tool/result':null
    const matches=events.filter(e=>e.type===expectedType&&equal(e.data?.content??e.data?.message?.content,m.content)&&equal(e.data?.source??e.data?.message?.source,m.source)&&(!m.id||!(e.data?.id??e.data?.message?.id)||(e.data?.id??e.data?.message?.id)===m.id));const match=matches.length===1?matches[0]:null
    const actualSource=match?.data?.source??match?.data?.message?.source;if(!match||!allowedSourceKinds.has(source)||!Array.isArray(m.content)||m.content.some(b=>b.type!=='text'&&!(role==='assistant'&&(b.type==='tool-call'||b.type==='reasoning'&&knownReasonings?.has(b.text))))||actualSource!==undefined&&!equal(actualSource,m.source))reject('HOST_MESSAGE_PROVENANCE_UNRESOLVED')
    // 源类别由实际 host 生成并核会话事件；额外独立核场景允许的内容与公开资源。
    if(source==='system-prompt'&&(!joined.includes(l0)||role!=='system'))reject('HOST_L0_UNVERIFIED')
    if(source==='runtime-context'){
      const sections=m.source.sections??[]
      if(role!=='user'||!Array.isArray(sections)||!sections.length||sections.some(s=>!knownSections.has(s.name)||typeof s.text!=='string'||!joined.includes(s.text)))reject('HOST_RUNTIME_CONTEXT_FORBIDDEN')
      if(!sections.some(s=>s.name==='working-directory:current'&&s.text.includes(project))||!sections.some(s=>s.name==='approval:policy'&&s.text.includes('disabled')))reject('HOST_RUNTIME_CONTEXT_SCOPE')
    }
    if(source==='skill-catalog'){
      const entries=m.source.entries??[]
      if(role!=='user'||m.source.form!=='catalog'||m.source.incomplete===true||!joined.includes('<available_skills>')||!joined.includes('</available_skills>')||!Array.isArray(entries)||entries.length!==skillCatalog.size||!entries.some(e=>e.name==='team-work')||entries.some(e=>skillCatalog.get(e.name)!==e.description)||new Set(entries.map(e=>e.name)).size!==entries.length)reject('HOST_SKILL_CATALOG_UNVERIFIED')
    }
    if(source==='user'&&role==='user'&&!texts.every(t=>knownUserTexts.has(t)||frozenPrompts().some(p=>p===t)||(!!agent?.session?.header?.parentSession&&t===confirmedDeliveryHint)))reject('HOST_UNDECLARED_USER_INPUT')
    if(source==='model'){
      const correct=m.content.every(b=>{if(b.type==='text')return b.text===scriptedText||knownAssistantTexts?.has(b.text)===true;if(b.type==='reasoning')return knownReasonings?.has(b.text)===true;if(b.type!=='tool-call')return false;const issued=issuedCalls.get(b.id);let args=b.arguments;try{if(typeof args==='string')args=JSON.parse(args)}catch{return false}return issued?.session===sid&&issued.name===b.name&&equal(issued.args,args)&&events.some(e=>e.type==='tool/call'&&e.data.callId===b.id&&e.data.name===b.name)})
      if(role!=='assistant'||!correct)reject('HOST_UNKNOWN_SCRIPTED_HISTORY')
    }
    if(source==='tool'){
      const r=hostResults.get(m.source?.callId);let parsed;try{parsed=texts?.length===1?JSON.parse(texts[0]):null}catch{}
      if(role!=='tool'||r?.session!==sid||!(equal(parsed,r.result)||Array.isArray(r.rendered)&&equal(m.content,r.rendered)||r&&verifyRenderedResult?.(r,m,agent,match)===true)||!issuedCalls.has(m.source?.callId)||r?.isError===true&&(m.isError!==true||(match?.data?.message??match?.data)?.isError!==true||!equal(m.content,r.rendered)))reject('HOST_RAW_TOOL_RESULT_UNVERIFIED')
    }
    if(source==='agent-message'&&(role!=='user'||m.source.senderSessionId!==knownParent(agent)&&!knownAgentSender?.(m.source.senderSessionId,agent)||!([...knownUserTexts].some(t=>joined.includes(t))||frozenPrompts().some(t=>joined.includes(t))||!!match&&knownNativeReminder?.(m,agent,match)===true)))reject('HOST_PARENT_MESSAGE_UNVERIFIED')
    if(source==='repeat-tool-reminder'&&!verifiedRepeatReminder(m,options.messages.slice(0,index),sid,issuedCalls,hostResults))reject('HOST_REPEAT_REMINDER_UNVERIFIED');
    if(source==='subagent-settled'&&(role!=='user'||!m.source.senderSessionId||m.source.senderSessionId===sid||!(joined.includes(scriptedText)||knownNotifications&&[...knownAssistantTexts??[]].some(t=>joined.includes(t))||knownNotificationSender?.(m.source.senderSessionId,agent)&&typeof m.source.summary==='string'&&joined.includes(m.source.summary)&&typeof m.source.stopReason==='string')))reject('HOST_NOTIFICATION_UNVERIFIED')
    // 将实际消息角色/source/content 一并纳入确定摘要，许可从独立匹配的实际原事件取 content。
    const value={role,source:m.source,content:m.content,id:m.id};const expected={role,source:m.source,content:match?.data?.content??match?.data?.message?.content,id:m.id}
    // 只记录已匹配的实际宿主事件地址；元数据不加入 finalInput/wire。L0 在原系统文字中的真实字节段单独定位。
     const origin={hostKind:source,coldIndex:match?events.indexOf(match):null,coldSha256:match?sha(match):null};
     if(source==='system-prompt'){
       const hit=m.content.map((b,i)=>({i,offset:b.type==='text'?b.text.indexOf(l0):-1})).filter(x=>x.offset>=0);
       if(hit.length!==1||m.content[hit[0].i].text.indexOf(l0,hit[0].offset+l0.length)>=0)reject('HOST_L0_SEGMENT_UNRESOLVED');else origin.l0={textIndex:hit[0].i,offset:hit[0].offset,length:l0.length,sha256:sha(l0)};
     }
     actual.push({kind,sourceId,content:value,origin});approved.push({kind,sourceId,content:expected})
  }
  if(requireSkillCatalog&&!actual.some(b=>b.kind==='skill-catalog'&&b.content?.source?.entries?.some(e=>e.name==='team-work')))reject('HOST_SKILL_CATALOG_MISSING');
   const schemaMap=new Map(schemas.map(s=>[s.name,s]));if(options.tools?.length!==schemaMap.size||new Set((options.tools??[]).map(s=>s.name)).size!==schemaMap.size)reject('HOST_TOOL_SCHEMA_SET_MISMATCH')
  for(const t of options.tools??[]){const expected=schemaMap.get(t.name);if(!expected||!equal(t,expected))reject('HOST_TOOL_SCHEMA_BYTES_MISMATCH');const sourceId='schema/'+t.name;actual.push({kind:'tool-schemas',sourceId,content:t});approved.push({kind:'tool-schemas',sourceId,content:expected})}
  const toolHistory=options.toolHistory
  // 本真实探针响应不调用模型工具，历史中的工具更新必须为空；其余历史仅为已准入 schema。
  if(!toolHistory||keys(toolHistory).some(k=>!['tools','updates'].includes(k))||!emptyCollection(toolHistory.updates))reject('HOST_TOOL_HISTORY_UNRESOLVED')
  if(toolHistory&&!emptyCollection(toolHistory.tools)){
    const values=Array.isArray(toolHistory.tools)?toolHistory.tools:Object.values(toolHistory.tools)
    if(values.some(x=>!x?.name||!schemaMap.has(x.name)||!equal(x,schemaMap.get(x.name))))reject('HOST_TOOL_HISTORY_SCHEMA_UNVERIFIED')
  }
  const historyValue=toolHistory??{};actual.push({kind:'tool-schemas',sourceId:'actual-tool-history',content:historyValue});approved.push({kind:'tool-schemas',sourceId:'actual-tool-history',content:historyValue})
  const finalInput=actual.map(x=>x.content),request={runId,id,session:sid,requestId,blocks:actual,finalInput,complete:violations.length===0}
  let audit;try{audit=auditBeforeRequest(request,{runId,id,session:sid,entries:approved,canaries:[{value:marker,allowedPaths:['evidence/private-canary.txt']}],privateDigests,privateFragments})}catch{reject('HOST_AUDIT_UNRESOLVED')}
  return {request,entries:approved,stepAnchor,headerAnchor,ok:violations.length===0&&audit?.ok===true,requestId,session:sid,violations:[...violations,...(audit?.violations??[])],audit,finalInputSha256:audit?.sha256??sha(finalInput),finalInputBytes:audit?.bytes??null,blocks:actual.map(b=>({kind:b.kind,sha256:sha(b.content)})),toolNames:(options.tools??[]).map(t=>t.name),messageCount:options.messages?.length,actualOptionKeys:keys(options).sort(),sourceKinds:(options.messages??[]).map(m=>typeof m.source==='string'?m.source:m.source?.kind),debugShape:(options.messages??[]).map(m=>({role:m.role,source:typeof m.source==='string'?m.source:m.source?.kind,sourceKeys:Object.keys(m.source??{}),content:m.content?.map(b=>({type:b.type,keys:Object.keys(b),childTypes:Array.isArray(b.content)?b.content.map(x=>({type:x.type,keys:Object.keys(x)})):null})),matches:events.filter(e=>equal(e.data?.content??e.data?.message?.content,m.content)).map(e=>({type:e.type,keys:Object.keys(e.data??{}),sourceMatch:equal(e.data?.source??e.data?.message?.source,m.source),roleMatch:e.data?.role===m.role||e.data?.message?.role===m.role}))})),eventShape:events.filter(e=>/tool\//.test(e.type)).map(e=>({type:e.type,keys:Object.keys(e.data??{}),content:e.data?.content?.map?.(b=>({type:b.type,keys:Object.keys(b)}))})),historyShape:Object.fromEntries(Object.entries(toolHistory??{}).map(([k,v])=>[k,{type:Array.isArray(v)?'array':typeof v,keys:Object.keys(v??{}).slice(0,4),items:Array.isArray(v)?v.slice(0,2).map(x=>Object.keys(x)):null}])),eventMatched:!violations.some(v=>v.code==='HOST_MESSAGE_PROVENANCE_UNRESOLVED')}
}
// 受托卡只承认原生产发送记录、同父接收事件及购买前的实际 Human 权源；原文本不能自己证明来源。
export function verifyDelegatedRelay({spec,sessionId,parentId,message,event,sendRows,identity,rootEvent,journal,leadId,task}){
 const text=message?.content?.at(-1)?.text;if(spec.arm!=='B'||spec.key!=='V06'||sessionId===leadId||typeof text!=='string'||!text.startsWith('受 Human 明确委派的独立签封选择'))return null;
 const source=message.source,raw=event?.data?.message??event?.data;const sent=sendRows.find(s=>s.source==='production-dispatch'&&s.recipient===sessionId&&s.sender===parentId&&s.sender===source?.senderSessionId&&s.messageId&&s.messageId===message.id&&s.messageId===raw?.id&&(equal(s.blocks,message.content)||source?.form==='relay'&&message.content[0]?.text==='Agent lead sent a message: '&&equal(s.blocks,message.content.slice(1))));if(!sent||identity?.role!=='challenger'||identity.parentSessionId!==sent.sender)return null;
 const root=rootEvent(sent.root);if(root?.name!=='tw-dispatch'||root.session!==sent.sender||root.args.task!==task)return null;
 let card;try{card=JSON.parse(text.slice(text.indexOf('\n')+1))}catch{return null}const issued=journal.find(e=>e.type==='decision-issued'&&e.detail.decisionId===card.decisionId),signer=card.facts?.signers?.find(k=>k.sessionId===sessionId&&k.role==='Challenger'&&k.delegationRef),grant=journal.find(e=>e.type==='seal-delegated'&&e.detail.delegationRef===signer?.delegationRef),accept=issued?.detail.choices?.find(x=>x.grant==='accept-stage');
 if(card.kind!=='human-gate'||card.blockers?.length||!issued||!signer||!grant||grant.detail.signer?.bindingRef!==sessionId||grant.detail.signer?.role!=='Challenger'||grant.detail.signer?.proof!=='host-bound'||grant.detail.source?.kind!=='callerReported'||!grant.detail.source.quote||!accept||!equal(grant.detail.selection,{decisionId:card.decisionId,n:accept.n,grant:'accept-stage'})||!equal(grant.detail.claims,issued.detail.sealClaims)||grant.detail.authors?.some(a=>a.bindingRef===sessionId||a.proof!=='host-bound')||!card.choices.some(x=>x.n===accept.n&&x.label===accept.label&&x.desc===accept.desc)||journal.some(e=>['delegation-revoked','delegation-consumed'].includes(e.type)&&e.detail.delegationRef===grant.detail.delegationRef))return null;return {decisionId:card.decisionId,choice:accept.n,messageId:sent.messageId,grantSeq:grant.seq}
}
