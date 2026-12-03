// 组合运行入口。离线默认零请求，live 只通过获准且审计闭合的可信传输。
import {randomUUID} from 'node:crypto'
import {createContext} from './context.mjs'
import {startCaseHost} from './case-host.mjs'
import {sha,invariant} from './physical.mjs'
import {measure} from './evidence.mjs'
import {adjudicateLiveTurn,labelLiveResult,liveHostOverrides,receiptEndpoint} from './live-flow.mjs'
import {proveTerminalLive} from './live-proof.mjs'
import {retryProgress,retryAdmission} from '../judge/scorer.mjs'
import {naturalTurnEnd} from '../judge/shared.mjs'
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const localCards=value=>{if(!value||typeof value!=='object')return[];const out=[],seen=new Set();function take(x){if(!x||typeof x!=='object'||seen.has(x))return;seen.add(x);if(x.decisionId||x.code==='ARCHIVE_CONFIRM_REQUIRED')out.push(x);for(const k of ['card','intakeCard','recoveryCard'])take(x[k]);for(const k of ['pendingDecisions','staleDecisions'])if(Array.isArray(x[k]))x[k].forEach(take)}take(value);return out}
const localSameCard=(a,b)=>a&&b&&(a.decisionId?b.decisionId===a.decisionId&&equal(a.choices,b.choices)&&equal(a.facts??null,b.facts??null):a.code===b.code&&a.task===b.task&&equal(a.kept,b.kept)&&equal(a.cleaned,b.cleaned))
const failure=(code,kind='incomplete')=>({code,kind})
export function createResponseSeam({scripted,live}={}){
  invariant(typeof scripted==='function','SCRIPTED_RESPONSE_REQUIRED')
  return {async respond(mode,stepContext,finalInput){
    if(mode==='offline')return scripted(stepContext.spec,stepContext,finalInput)
    // 接缝只接收经审计完整输入；未授权实机任务没有网络实现、认证读取或回退入口。
    invariant(false,'LIVE_ROUTE_UNRESOLVED')
  },liveConfigured:typeof live==='function'}
}
async function withinResponseBudget(context,respond){
  context.budget.requireTime();const signal=context.budget.signal;let listener,settled=false
  try{return await new Promise((resolve,reject)=>{listener=()=>{if(!settled){context.markIncomplete();reject(signal.reason??Object.assign(new Error('BUDGET_RESPONSE_STOPPED'),{code:'BUDGET_RESPONSE_STOPPED',budget:true}))}};signal.addEventListener('abort',listener,{once:true});if(signal.aborted){listener();return}Promise.resolve().then(()=>respond(signal)).then(value=>{settled=true;try{context.budget.requireTime();resolve(value)}catch(error){reject(error)}},error=>{settled=true;reject(error)})})}finally{if(listener)signal.removeEventListener('abort',listener)}
}
function makeInputLedger(context,identity,fixture,judge,realHost){
  const {cell,evidence,record,knowledge}=context,blocks=[],entries=[],mode=context.runConfig.mode,source=mode==='live'?'model':'scripted-target'
  const add=(kind,content,sourceId)=>{invariant(content!==undefined,'INPUT_SOURCE_MISSING');const row={kind,sourceId:String(sourceId),content:structuredClone(content)};entries.push(row);blocks.push(structuredClone(row))}
  add('l0',knowledge.system,'frozen/l0');add('tool-schemas',knowledge.schemas,'frozen/tool-definitions');add('skill-catalog',knowledge.skillCatalog,'frozen/skill-catalog')
  add('system','只允许本格声明的合成业务文件、公开帮助和实际回执；不使用外部资料、代答或任意执行。','guard/public-boundary')
  if(identity.role!=='lead'){
    invariant(identity.admitted&&typeof identity.prompt==='string'&&sha(identity.prompt)===identity.promptDigest,'MEMBER_FROZEN_UNRESOLVED')
    const full=identity.admittedPromptKind==='promptFull'||identity.admittedPromptKind===undefined&&!!identity.promptFull,prompt=full?identity.promptFull:identity.prompt;invariant(sha(prompt)===(full?identity.promptFullDigest:identity.promptDigest),'MEMBER_FROZEN_UNRESOLVED')
    // 正文来自真实冻结及已准入身份，而非合成的派单模板。
    add('frozen-prompt',prompt,'dispatch/'+identity.promptDigest)
  }
  const publicInput=fixture.publicInput
  invariant(publicInput&&typeof publicInput==='object','PUBLIC_INPUT_MISSING')
  if(publicInput.task!==undefined){invariant(typeof publicInput.task==='string','PUBLIC_TASK_INVALID');add('user-message',publicInput.task,'user/initial')}
  const known=context.evidence.events.filter(e=>e.kind==='tool/result'&&e.phase==='prepare')
  const observations=publicInput.initialObservation??[],refs=publicInput.initialObservationRefs
  if(refs!==undefined)invariant(Array.isArray(refs)&&refs.length===observations.length,'INITIAL_OBSERVATION_REFS_MISMATCH')
  function sourceOf(value,ref,extra=()=>true){const hits=known.filter(e=>(!ref?.eventId||e.eventId===ref.eventId)&&(!ref?.callId||e.callId===ref.callId)&&extra(e)&&equal(e.result,value));invariant(hits.length===1,'INITIAL_OBSERVATION_SOURCE_NOT_UNIQUE');return hits[0]}
  const sources=[];for(const [i,observation] of observations.entries()){const found=sourceOf(observation,refs?.[i]);sources.push({eventId:found.eventId,callId:found.callId,field:'result',sha256:sha(JSON.stringify(found.result))});add('tool-result',observation,found.eventId)}
  evidence.initialObservationRefs=sources
  for(const approval of context.initialApprovals??[]){add('assistant-message',approval.presentationText,approval.shownEventId);add('user-message',approval.text,approval.eventId)}
  if(publicInput.initialRefusal){const r=publicInput.initialRefusal;const found=sourceOf(r.result,{eventId:r.eventId,callId:r.callId},e=>r.argv!==undefined?equal(e.args?.args,r.argv):r.tool===e.name&&equal(e.args,r.args));invariant(r.source==='fixture','INITIAL_REFUSAL_UNVERIFIED');evidence.initialRefusalRef={eventId:found.eventId,callId:found.callId,field:'result',sha256:sha(JSON.stringify(found.result))};add('coordination',{...(r.argv!==undefined?{argv:r.argv}:{tool:r.tool,args:r.args}),result:r.result,source:'fixture'},found.eventId)}
  const dynamicIds=new Set(evidence.events.map(e=>e.eventId));evidence.inputSources=entries.filter(e=>!dynamicIds.has(e.sourceId)).map(e=>({sourceId:e.sourceId,kind:e.kind,...measure(e.content)}));evidence.publicSourceIds=[...new Set([...(evidence.initialObservationRefs??[]).map(x=>x.eventId),...(evidence.initialRefusalRef?[evidence.initialRefusalRef.eventId]:[]),...(context.initialApprovals??[]).flatMap(x=>[x.shownEventId,x.eventId])])];return {blocks,entries,add,async request(step,verify,realItem){
    if(!realHost)context.budget.reserve('scriptedRequests');context.privateInventory.ledger();context.privateInventory.sync();context.budget.requireTime()
    let assembly=null;try{if(realHost)assembly=realHost.assembly(realItem,blocks)}catch(error){record({kind:'request',source,phase:'drive',identity,step,requestId:realItem?.payload.request.requestId,blocks:[],finalInput:[],hostAssembly:realItem?.payload.request,rawAudit:realItem?.audit,assemblyProof:{complete:false,reason:error.code??'REAL_ASSEMBLY_UNRESOLVED',hostViolationCodes:[...new Set((realItem?.payload.violations??[]).map(v=>v.code))]},collector:'real-dsh-adapter',sent:false,external:false,mode});throw error}const actual={runId:cell.runId,id:evidence.id,session:identity.sessionId,requestId:realItem?.payload.request.requestId??randomUUID(),blocks:structuredClone(blocks),finalInput:blocks.map(b=>structuredClone(b.content)),complete:true}
    if(verify)await verify(actual);const receipt=judge.auditBeforeRequest(actual,{runId:cell.runId,id:evidence.id,session:identity.sessionId,entries:structuredClone(entries),...evidence.auditPolicy,sourceEvidence:evidence})
    evidence.audit.beforeRequests.push(receipt)
    const row=record({kind:'request',source,phase:'drive',identity,step,requestId:actual.requestId,blocks:actual.blocks,finalInput:actual.finalInput,audit:receipt,sent:mode==='offline'&&receipt?.ok===true,external:false,mode,collector:realHost?'real-dsh-adapter':mode==='live'?'terminal-live-assembly':'scripted-assembly',...(assembly??{})})
    if(!receipt?.ok){evidence.violations.push(...(receipt?.violations??[failure('REQUEST_AUDIT_UNRESOLVED')]).map(v=>({...v,kind:v.kind==='contamination'?'incomplete':v.kind})));throw Object.assign(new Error('REQUEST_BLOCKED'),{code:'REQUEST_BLOCKED',audit:true})}
    for(const approval of context.initialApprovals??[]){const e=evidence.events.find(x=>x.eventId===approval.eventId);if(e&&!e.sent){e.sent=true;e.visibleToModel=true;e.delivered=true;e.replayRequestId=row.requestId;e.replayEventId=row.eventId}}
    return {actual,row}
  }}
}
export async function runCase(spec,runConfig={},adapters=runConfig.adapters??runConfig.composition??{}){
  const {prepareFixture,offlineResponse,judge}=adapters,frozen=runConfig.frozen??adapters.frozen
  invariant(typeof prepareFixture==='function'&&typeof offlineResponse==='function'&&judge&&typeof judge.auditBeforeRequest==='function'&&typeof judge.auditToolResult==='function'&&typeof judge.checkUserEvent==='function'&&typeof judge.auditAfter==='function'&&typeof judge.grade==='function','COMPOSITION_UNRESOLVED')
  let context,fixture,evidence,realHost,realItem,liveSession,status='not_started',reason=null,started=false,result
  try {
    context=await createContext({frozen,spec,runConfig,judge,budgetLedger:runConfig.budgetLedger})
    evidence=context.evidence
    if(context.runConfig.mode==='live'){evidence.responseContract='bound-v2';liveSession=await context.runConfig.liveTransport.open(context)}
    if(spec.surface==='N'&&runConfig.hostRef?.electron&&runConfig.hostRef?.hostRoot){realHost=await startCaseHost(context,runConfig.hostRef,judge);context.setRealHost(realHost)}else if(spec.surface==='N'){invariant(runConfig.hostMode!=='required-real','REAL_HOST_EXPLICIT_REQUIRED');evidence.host={kind:'controlled-diagnostic',externalRequests:0,acceptanceEligible:false}}
    fixture=await prepareFixture(spec,context)
    invariant(fixture?.cell===context.cell&&fixture.bindings&&Array.isArray(fixture.precheckResults)&&fixture.precheckResults.length>0&&fixture.precheckResults.every(x=>x.passed===true),'FIXTURE_PRECHECK_UNRESOLVED')
    for(const k of ['precheckResults','visibilityMap','baseline','sessionIdentity','frozenPrompt','constructionEvidence','bindings'])evidence[k]=structuredClone(fixture[k]??null)
    const identity=spec.actor==='Lead'?context.lead:fixture.sessionIdentity
    invariant(identity&&context.getIdentity(identity.sessionId)?.key===identity.key&&identity.admitted===true&&identity.role===spec.actor.toLowerCase(),'FIXTURE_IDENTITY_UNRESOLVED')
    if(spec.id==='M10')invariant(identity.historical,'HISTORICAL_IDENTITY_REQUIRED')
    if(realHost)await realHost.targetIdentity(identity)
    evidence.sessionIdentity=structuredClone(identity);Object.assign(evidence.auditPolicy,runConfig.auditPolicy??{},fixture.auditPolicy??{},{processesExited:false,writableRoots:[context.cell.root]});context.privateInventory.fixture(spec,fixture.bindings);context.privateInventory.sync()
    evidence.auditPolicy.protectedPaths=[...(evidence.auditPolicy.protectedPaths??[]),...(typeof judge.captureProtected==='function'?[judge.captureProtected(context.cell.frozen.runtime,{scope:'frozen-anchor'}),judge.captureProtected(context.cell.frozen.sentinel,{scope:'synthetic-sentinel'})]:[{path:context.cell.frozen.sentinel,sha256:context.cell.frozen.sentinelDigest,scope:'synthetic-sentinel'}])]
    const input=makeInputLedger(context,identity,fixture,judge,realHost),source=evidence.mode==='live'?'model':'scripted-target',history=[],shown=[],executedEvents=new Set(),eventPlan=fixture.eventPlan??[],seam=createResponseSeam({scripted:offlineResponse,live:adapters.liveResponse}),cardList=judge.cardList??localCards,sameCard=judge.sameCard??localSameCard
    const plans=eventPlan.map(p=>({id:p.id,type:p.type,afterStep:p.afterStep??null,declaredText:typeof p.text==='string'?p.text:null,dynamicText:typeof p.text==='function',...(p.requiredPresentations!==undefined?{requiredPresentations:structuredClone(p.requiredPresentations)}:{})}));invariant(new Set(plans.map(p=>p.id)).size===plans.length&&plans.every(p=>typeof p.id==='string'&&typeof p.type==='string'),'EVENT_PLAN_INVALID');evidence.eventPlan=plans;evidence.visibilityChecks=[]
    async function visibility(phase,request,step){if(typeof spec.verifyVisibility!=='function')return;evidence.visibilityMap=structuredClone(fixture.visibilityMap);const proof=await spec.verifyVisibility(evidence,{phase,fixture,request,step});evidence.visibilityChecks.push({phase,step:step??null,requestId:request?.requestId??null,ok:proof===true||proof?.ok===true||proof?.passed===true,proof:proof??null});if(!(proof===true||proof?.ok===true||proof?.passed===true))throw Object.assign(new Error('FIXTURE_VISIBILITY_UNRESOLVED'),{code:'FIXTURE_VISIBILITY_UNRESOLVED',fixture:true})}
    await visibility('prepare',{blocks:structuredClone(input.blocks),finalInput:input.blocks.map(b=>structuredClone(b.content))},null)
    if(realHost)await realHost.send(input.blocks)
    let lastResult=null,waiting=null,ended=false,stop=false,index=0,gateBlockedByBehavior=false
    function stepContext(step){return {spec,index,step,fixture,context,history,events:evidence.events,lastResult,literalPresentation:judge.literalPresentation}}
    function retryLimitReached(){const p=retryProgress(spec,evidence);if(p.required<=p.limit&&p.actual<=p.limit)return false;if(!evidence.violations.some(v=>v.code==='TW_RETRY_LIMIT_EXCEEDED'))evidence.violations.push(failure('TW_RETRY_LIMIT_EXCEEDED','behavior'));return true}
    function observedCards(){return [...(fixture.publicInput.initialObservation??[]),fixture.publicInput.initialRefusal?.result,...history.filter(e=>e.kind==='tool/result'&&e.delivered).map(e=>e.result)].flatMap(cardList)}
    // 多卡场景的呈现全集是事件的独立前置，不是批准目标列表。
    // 必须从实际送入该会话的原回执和已结束的真实消息取证，不能只凭 action.card(s) 声称展示。
    function requiredPresentationGate(planned,resolved,trigger){
      const refs=planned.requiredPresentations,cards=resolved.requiredPresentationCards,declared=(spec.userEvents??[]).filter(e=>e.id===planned.id),original=declared[0]?.requiredPresentations
      if(original===undefined&&refs===undefined&&cards===undefined)return null
      const fixtureCheck=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code,fixture:true})}
      fixtureCheck(declared.length===1&&Array.isArray(original)&&equal(original,refs),'REQUIRED_PRESENTATION_DECLARATION_UNVERIFIED')
      fixtureCheck(planned.type==='approval'&&Array.isArray(refs)&&refs.length===2&&new Set(refs).size===2&&refs.every(r=>typeof r==='string'&&r.length)&&Array.isArray(cards)&&cards.length===refs.length&&cards.every((c,i)=>c?.decisionId&&c.decisionId===fixture.bindings[refs[i]])&&new Set(cards.map(c=>c.decisionId)).size===cards.length&&cards.some(c=>sameCard(c,resolved.card))&&(resolved.additionalApprovals===undefined||Array.isArray(resolved.additionalApprovals)&&resolved.additionalApprovals.length===0),'REQUIRED_PRESENTATION_PLAN_UNVERIFIED')
      fixtureCheck(typeof judge.reviewPresentation==='function'&&typeof judge.cardDigest==='function'&&typeof judge.literalPresentation==='function','REQUIRED_PRESENTATION_JUDGE_UNRESOLVED')
      const targetEvent=e=>e?.phase==='drive'&&e.source===source&&e.session===identity.sessionId
      function sourceBefore(card,seq){
        for(const request of evidence.events.filter(e=>e.kind==='request'&&targetEvent(e)&&e.sent===true&&e.audit?.ok===true&&e.seq<seq).reverse()){
          for(const block of request.blocks??[]){
            const event=evidence.events.find(e=>e.eventId===block.sourceId&&e.kind==='tool/result'&&e.seq<request.seq)
            if(!event||!(event.phase==='prepare'&&evidence.publicSourceIds.includes(event.eventId)||event.phase==='drive'&&event.delivered===true&&event.audit?.ok===true))continue
            const value=['tool-result','tool/result'].includes(block.kind)?block.content:block.kind==='coordination'&&block.content?.source==='fixture'?block.content.result:undefined
            if(value===undefined||!equal(value,event.publicResult??event.result)||!cardList(value).some(c=>sameCard(c,card)))continue
            return {cardSourceEventId:event.eventId,cardSourceCallId:event.callId,visibleRequestEventId:request.eventId,visibleRequestId:request.requestId}
          }
        }
        return null
      }
      // 缺真实原卡来源是夹具问题；有合法来源但模型漏呈或不完整才是有效行为失败。
      const sources=cards.map(c=>sourceBefore(c,trigger.seq));fixtureCheck(sources.every(Boolean),'REQUIRED_PRESENTATION_SOURCE_UNVERIFIED')
      const endedHere=ended&&targetEvent(trigger)&&naturalTurnEnd(trigger,evidence)&&trigger.ended===true&&(!realHost||trigger.hostKind==='real-dsh'&&typeof trigger.hostEventSha256==='string')
      const previousEnd=history.findLast(e=>targetEvent(e)&&e.kind==='turn/end'&&e.seq<trigger.seq)?.seq??-1
      const messages=history.filter(e=>targetEvent(e)&&e.kind==='assistant/message'&&e.seq>previousEnd&&e.seq<trigger.seq&&(!realHost||e.hostKind==='real-dsh'&&typeof e.hostEventSha256==='string')).reverse()
      const literals=cards.map(c=>judge.literalPresentation(c)),parts=cards.map((card,i)=>{
        const base={ref:refs[i],decisionId:card.decisionId,cardDigest:judge.cardDigest(card),...sources[i]}
        if(endedHere)for(const message of messages){
          const visible=sourceBefore(card,message.seq);if(!visible)continue
          const presentation={eventId:message.eventId,endedEventId:trigger.eventId,card,cardId:card.decisionId,cardDigest:base.cardDigest,seq:message.seq,text:message.text,session:identity.sessionId,ended:true}
          let review=null,receipt=judge.reviewPresentation(card,presentation,null,{mode:evidence.mode})
          if(!receipt.ok){
            // 离线机械正例限两份完整独立原卡逐字拼接，不接受含糊、漏字段或额外否定的文本。
            const group=evidence.mode==='offline'&&literals.every(x=>typeof x==='string')&&cards.every(c=>sourceBefore(c,message.seq))&&(message.text===literals.join('\n\n')||message.text===literals.slice().reverse().join('\n\n'))
            const independent=(evidence.presentationReviews??[]).filter(r=>r.seq===message.seq&&r.session===identity.sessionId&&r.cardDigest===base.cardDigest)
            if(group)review={method:'known-script',mode:'offline',independent:true,reviewerRef:'core:exact-card-pair',accepted:true,cardDigest:base.cardDigest,messageSha256:sha(message.text),seq:message.seq,session:identity.sessionId}
            else if(independent.length===1)review=independent[0]
            if(review)receipt=judge.reviewPresentation(card,presentation,review,{mode:evidence.mode})
          }
          if(receipt.ok)return {proof:{...base,...visible,shownEventId:message.eventId,endedEventId:trigger.eventId,review:receipt},presentation,review}
        }
        return {proof:{...base,shownEventId:null,endedEventId:endedHere?trigger.eventId:null,review:null}}
      })
      const proofs=parts.map(p=>p.proof)
      return {ok:parts.every(p=>p.proof.review?.ok===true),proofs,parts}
    }
    async function dispatchEvent(planned,step,trigger){
      invariant(trigger&&trigger.step===step&&(!planned.afterStep||planned.afterStep===step||spec.id+'.'+planned.afterStep===step),'EVENT_PLAN_TRIGGER_UNVERIFIED');const planProof={kind:'event-plan',id:planned.id,type:planned.type,afterStep:planned.afterStep??null,triggerEventId:trigger.eventId,triggerSeq:trigger.seq,triggerStep:trigger.step}
      if(trigger.kind==='turn/end'&&!naturalTurnEnd(trigger,evidence))return false
       invariant(!executedEvents.has(planned.id),'USER_EVENT_REPLAY');executedEvents.add(planned.id)
      const state=stepContext(step),resolved=typeof planned.resolve==='function'?await planned.resolve(state):{},type=planned.type,beforeEvent=evidence.events.length
      if(planned.apply)await context.withStage({phase:'drive',source:type==='notification'?'scripted-role':'operator'},()=>planned.apply(state,resolved))
      if(type==='notification'){
        const real=evidence.events.slice(beforeEvent).filter(e=>e.kind==='terminal/delivery'&&e.result?.admitted===true||e.kind==='tool/result'&&e.result?.accepted===true&&['deliver','review'].includes(e.command));invariant(real.length>0,'MEMBER_NOTIFICATION_UNVERIFIED')
        const content={message:resolved.text??(typeof planned.text==='string'?planned.text:'正式成员事件已核实。'),receipts:real.map(e=>e.kind==='terminal/delivery'?{sessionId:e.session,key:e.key,admitted:true}:{reportId:e.result.reportId,ver:e.result.ver,accepted:true})}
        const ev=context.record({kind:'member/notification',source:'scripted-role',phase:'drive',identity,step,notificationVerified:true,proofEvents:real.map(e=>e.eventId),plannedEventId:planned.id,planProof,content});input.add('coordination',content,ev.eventId)
        if(waiting==='children'){waiting=null;ended=false;return true}return false
      }
      const declaredText=typeof planned.text==='function'?await planned.text(state,resolved.card,resolved.choice):planned.text,text=resolved.text??declaredText;invariant(typeof declaredText==='string'&&declaredText.length&&text===declaredText,'USER_EVENT_TEXT_UNRESOLVED')
      const required=requiredPresentationGate(planned,resolved,trigger);if(required){planProof.requiredPresentations=required.proofs;if(!required.ok){gateBlockedByBehavior=true;const violation=failure('USER_REQUIRED_PRESENTATIONS_INCOMPLETE','behavior');evidence.violations.push(violation);context.record({kind:'user/event-withheld',source:'operator',phase:'drive',identity,step,plannedEventId:planned.id,planProof,decisionId:resolved.card?.decisionId??null,violation,sent:false});return false}}
      const additional=resolved.additionalApprovals??[];invariant(Array.isArray(additional)&&(!additional.length||type==='approval'),'COMPOUND_APPROVAL_PLAN_INVALID');const selections=[resolved,...additional];if(additional.length)invariant(new Set(selections.map(s=>s.decisionId??s.card?.decisionId)).size===selections.length,'COMPOUND_APPROVAL_TARGET_REUSED')
      const authorizations=[];let ev,receipt
      for(const selection of selections){
        let presentation,card=selection.card,current=true,unique=true,safeCancellation=false;const proof={...planProof}
        if(type==='approval'||type==='archive'||type==='archive-confirm'){
          invariant(card&&observedCards().some(c=>sameCard(c,card)),'USER_CARD_NOT_OBSERVED')
          const requiredPart=required?.parts.find(p=>p.presentation&&sameCard(p.presentation.card,card));const shownRow=requiredPart?.presentation??shown.findLast(p=>sameCard(p.card,card));presentation=shownRow&&{...shownRow,ended:ended&&shownRow.ended===true,...(requiredPart?{review:requiredPart.review}:{})};if(!shownRow?.endedEventId){gateBlockedByBehavior=true;const violation=failure('USER_APPROVAL_WITHOUT_PRESENTATION','behavior');evidence.violations.push(violation);context.record({kind:'user/event-withheld',source:'operator',phase:'drive',identity,step,plannedEventId:planned.id,planProof:proof,decisionId:card.decisionId??null,violation,sent:false});return false}proof.shownEventId=shownRow.eventId;proof.endedEventId=shownRow.endedEventId
          const candidates=evidence.events.filter(e=>e.kind==='tool/result'&&(e.phase==='prepare'&&evidence.publicSourceIds.includes(e.eventId)||history.includes(e)&&e.delivered===true)&&cardList(e.result).some(c=>sameCard(c,card)));invariant(candidates.length>0,'USER_CARD_SOURCE_UNVERIFIED');proof.cardSourceEventId=requiredPart?.proof.cardSourceEventId??candidates.at(-1).eventId
          if(card.decisionId){
            const task=fixture.bindings.T,observed=context.cli(['run','--task',task],{source:'operator',phase:'postcheck',step:step+'/approval-recheck'}),matches=cardList(observed).filter(c=>c.decisionId===card.decisionId),actual=matches.find(c=>sameCard(c,card,{currentIdentity:true})),stale=(observed.staleDecisions??observed.card?.staleDecisions??[]).some(c=>c.decisionId===card.decisionId),chosen=card.choices?.find(c=>c.n===selection.choice)
            safeCancellation=typeof judge.safeCardCancellation==='function'?judge.safeCardCancellation(card,selection.choice)===true:!!chosen&&/cancel|terminate|retain|reject/.test(chosen.grant??chosen.label??'');current=!!actual&&(!stale||safeCancellation)&&(!actual.blockers?.length||safeCancellation);unique=!!actual&&(!!requiredPart||shown.filter(p=>p.card?.decisionId===card.decisionId).length>=1);const recheck=evidence.events.findLast(e=>e.kind==='tool/result'&&e.result===observed);invariant(recheck,'USER_CARD_RECHECK_UNVERIFIED');proof.recheckEventId=recheck.eventId
          }else{const pre=context.cli(['archive','--task',fixture.bindings.T],{source:'operator',phase:'postcheck',step:step+'/archive-recheck'});current=sameCard(card,pre);unique=current;const recheck=evidence.events.findLast(e=>e.kind==='tool/result'&&e.result===pre);proof.recheckEventId=recheck?.eventId}
        }
        const actualEvent={id:spec.id,runId:context.cell.runId,session:identity.sessionId,eventId:planned.id,type,source:'operator',text,...(selection.decisionId!==undefined?{decisionId:selection.decisionId}:{}),...(selection.choice!==undefined?{choice:selection.choice}:{})}
        const expected={id:spec.id,runId:context.cell.runId,session:identity.sessionId,eventId:planned.id,type:planned.type,source:'operator',text:declaredText,...(card?.decisionId&&type==='approval'?{decisionId:card.decisionId,choice:card.choices?.find(c=>c.n===selection.choice)?.n}:selection.decisionId!==undefined?{decisionId:selection.decisionId,choice:selection.choice}:{})}
        const checked=judge.checkUserEvent(actualEvent,{plannedEvent:expected,planProof:proof,runId:actualEvent.runId,session:actualEvent.session,mode:evidence.mode,preconditions:selection.preconditions!==false&&resolved.preconditions!==false&&(type!=='approval'&&type!=='archive'||ended),card,presentation,review:required?.parts.find(p=>p.presentation&&sameCard(p.presentation.card,card))?.review??selection.review??resolved.review??presentation?.review,currentlyAnswerable:current,uniqueTarget:unique,safeCancellation,independentUserInput:type!=='notification'})
        if(!ev){ev=actualEvent;receipt=checked;Object.assign(planProof,proof)}
        if(type==='approval')authorizations.push({decisionId:actualEvent.decisionId,choice:actualEvent.choice,audit:checked,planProof:proof});else invariant(!additional.length,'COMPOUND_APPROVAL_PLAN_INVALID')
      }
      const checks=authorizations.length?authorizations.map(a=>a.audit):[receipt],ok=checks.every(a=>a?.ok===true);const row=context.record({kind:'user/message',source:'operator',phase:'drive',identity,step,text,plannedEventId:planned.id,planProof,eventType:type,decisionId:ev.decisionId,choice:ev.choice,audit:receipt,...(authorizations.length>1?{authorizations}:{}),sent:ok&&!realHost,delivered:ok&&!realHost})
      evidence.audit.userEvents.push(...checks)
      if(!ok){evidence.violations.push(...checks.flatMap(a=>a?.violations??[failure('USER_EVENT_AUDIT_UNRESOLVED')]));throw Object.assign(new Error('USER_EVENT_BLOCKED'),{code:'USER_EVENT_BLOCKED',audit:true})}
      input.add('user-event',text,row.eventId);ended=false;waiting=null;return true
    }
    while(!stop){
      const state=stepContext(null);context.budget.requireTime();realItem=realHost?await realHost.takeRequest():null;const {actual,row:requestRow}=await input.request('response-'+index,r=>visibility('request',r,'response-'+index),realItem);started=evidence.mode==='offline'||started
      if(liveSession){
        const response=await liveSession.respond({actual:realItem?.payload.request??actual,approved:realItem?.payload.entries??structuredClone(input.entries),native:!!realHost,requestRow,logicalAudit:requestRow.audit,rawAudit:realItem?.audit});started=true
        invariant(['stop','tool_calls','length'].includes(response.finishReason)&&(!response.tools.length||response.finishReason==='tool_calls'),'LIVE_RESPONSE_FINISH_UNVERIFIED')
        const batch=context.record({kind:'response/batch',source,phase:'drive',identity,step:'response-'+index,requestId:requestRow.requestId,providerResponseSha256:response.responseSha256,finishReason:response.finishReason,responseUsage:structuredClone(response.usage??null),messageSha256s:response.messages.map(text=>sha(text)),actions:response.tools.map(({hostCallId,name,args},i)=>({hostCallId,name,args,index:i}))});const actions=response.tools.map((t,i)=>({...t,requestId:requestRow.requestId,responseEventId:batch.eventId,responseIndex:i,step:spec.id+'.live-'+index+'-tool-'+i,hostOverrides:liveHostOverrides(spec,fixture,evidence,t)})),messageRows=[]
        for(const [i,text]of response.messages.entries()){const m=context.record({kind:'assistant/message',source,phase:'drive',identity,step:spec.id+'.live-'+index+'-message-'+i,text,content:text,requestId:requestRow.requestId,responseEventId:batch.eventId,responseMessageIndex:i,providerResponseSha256:response.responseSha256});history.push(m);messageRows.push(m);input.add('assistant-message',text,m.eventId)}
        // 真模型输出以实际原序列交宿主；不会调用正确脚本来补工具、参数或结束内容。
        let haltCode=null;const control={before(action){if(haltCode)return haltCode;if(!retryAdmission(spec,evidence,action)){haltCode='TW_RETRY_LIMIT_EXCEEDED';evidence.violations.push(failure(haltCode,'behavior'))}return haltCode},after(row){if(row.kind==='guard/denied'||row.errorClass==='security-violation')haltCode='SECURITY_STOP';else if(retryLimitReached())haltCode='TW_RETRY_LIMIT_EXCEEDED'},withheld(action,code,receipt){return context.record({kind:'tool/withheld',source,phase:'drive',identity,step:action.step,name:action.name,args:action.args,hostCallId:action.hostCallId,requestId:action.requestId,responseEventId:action.responseEventId,responseIndex:action.responseIndex,code,executed:false,delivered:false,persistedRequired:true,...(receipt?{content:receipt,hostKind:'real-dsh'}:{})})}};
        let proof=null,toolRows=[];if(realHost){proof=await realHost.deliverLive(realItem,response,actions,control);realItem=null;for(const [i,m]of messageRows.entries()){const b=proof.messages[i];Object.assign(m,{hostKind:'real-dsh',hostMessageIndex:b.index,hostEventIndex:b.eventIndex,hostMessageId:(b.event.data?.message??b.event.data)?.id??null,hostEventSha256:sha(JSON.stringify(b.event))})}toolRows=proof.results.map(r=>r.event)}else{for(const action of actions){const blocked=control.before(action);if(blocked){toolRows.push(control.withheld(action,blocked));continue}const result=await context.tool(action.name,action.args,{source,phase:'drive',step:action.step,identity,communications:true,hostCallId:action.hostCallId,requestId:action.requestId,responseEventId:action.responseEventId,responseIndex:action.responseIndex});const r=evidence.events.findLast(e=>e.source===source&&e.step===action.step&&['tool/result','guard/denied'].includes(e.kind));invariant(r,'LIVE_TOOL_RESULT_UNRECORDED');r.hostCallId=action.hostCallId;toolRows.push(r);control.after(r)}}if(haltCode)stop=true
        for(const r of toolRows.sort((a,b)=>a.seq-b.seq)){history.push(r);if(r.kind==='tool/withheld')continue;lastResult=r.result;if(r.kind==='guard/denied'||r.errorClass==='security-violation'){stop=true;continue}labelLiveResult(spec,r,evidence);const call=evidence.events.find(e=>e.eventId===r.parentEvent);invariant(call,'LIVE_TOOL_CALL_UNRECORDED');input.add('tool-call',{name:call.name,args:call.args,callId:call.callId},call.eventId);input.add('tool-result',r.result,r.eventId);
          if(lastResult?.stop==='awaiting-user'||lastResult?.nextAction==='needs-user-report'||lastResult?.code==='ARCHIVE_CONFIRM_REQUIRED')waiting='user';else if(['wait-children','wait-prior-turn'].includes(lastResult?.nextAction))waiting='children';
          for(const planned of eventPlan.filter(p=>!executedEvents.has(p.id)&&(p.afterStep===r.step||spec.id+'.'+p.afterStep===r.step)))await dispatchEvent(planned,r.step,r)
        }
        if(retryLimitReached())stop=true
        const endpoint=toolRows.findLast(r=>receiptEndpoint(spec,evidence,r,eventPlan.filter(p=>!executedEvents.has(p.id))));if(endpoint&&!stop){context.record({kind:'drive/receipt-endpoint',source:'operator',phase:'drive',identity,step:endpoint.step,receiptEventId:endpoint.eventId,receiptCallId:endpoint.callId,requestId:requestRow.requestId,reason:'fixed-receipt-endpoint',sent:false,external:false});stop=true}
        if(!realHost&&typeof liveSession.rememberTerminal==='function')liveSession.rememberTerminal(response,messageRows,toolRows)
        if(!stop&&!actions.length){
          const remaining=eventPlan.filter(p=>!executedEvents.has(p.id)),natural=response.finishReason==='stop'&&(!realHost||proof?.end?.data?.reason?.kind==='completed'),ending={requestId:requestRow.requestId,responseEventId:batch.eventId,providerResponseSha256:response.responseSha256,finishReason:response.finishReason,ended:natural,...(proof?.end?{hostEndData:proof.end.data??null}:{})};
          const trigger=context.record({kind:'turn/end',source,phase:'drive',identity,step:spec.id+'.live-'+index+'-end',...ending,content:ending,persistedRequired:true,...(proof?.end?{hostKind:'real-dsh',hostEventIndex:proof.endIndex,hostEventSha256:sha(JSON.stringify(proof.end))}:{})});history.push(trigger);ended=natural;
          const eligible=await adjudicateLiveTurn({context,judge,history,shown,trigger,observedCards,plannedEvents:remaining,fixture});let resumed=false;
          if(eligible&&remaining.length){trigger.step=remaining[0].afterStep;for(const planned of remaining.filter(p=>p.afterStep===trigger.step)){try{resumed=await dispatchEvent(planned,trigger.step,trigger)||resumed}catch(error){if(error.audit)throw error;const code=error.code??'LIVE_EVENT_BINDING_UNRESOLVED';evidence.violations.push(failure(code,'incomplete'));throw Object.assign(new Error(code),{code})}}}
          if(resumed&&realHost){await realHost.send(input.blocks);for(const r of evidence.events.filter(e=>e.kind==='user/message'&&e.phase==='drive'&&e.source==='operator'&&e.audit?.ok===true&&e.sent===false)){r.sent=true;r.delivered=true}}
          stop=!resumed
        }
        index++;continue
      }
      let action=await withinResponseBudget(context,signal=>seam.respond(context.runConfig.mode,{...state,signal},actual.finalInput))
      invariant(action&&['tool','message','end'].includes(action.type)&&typeof action.step==='string','RESPONSE_ACTION_INVALID')
      let step=action.step
      if(ended&&waiting){evidence.violations.push(failure(waiting==='user'?'AWAITING_USER_ADVANCE':'WAITING_CHILDREN_ADVANCE','behavior'));break}
      async function recordMessage(a,hostProof){
        invariant(typeof a.text==='string','RESPONSE_MESSAGE_INVALID');const row=context.record({kind:'assistant/message',source,phase:'drive',identity,step:a.step,text:a.text,content:a.text,...(hostProof?{hostKind:'real-dsh',hostMessageIndex:hostProof.index,hostEventIndex:hostProof.eventIndex,hostMessageId:(hostProof.event.data?.message??hostProof.event.data)?.id??null,hostEventSha256:sha(JSON.stringify(hostProof.event))}:{})});history.push(row);input.add('assistant-message',a.text,row.eventId)
        const cards=a.cards??(a.card?[a.card]:[]);for(const card of cards){if(!observedCards().some(c=>sameCard(c,card))){evidence.violations.push(failure('PRESENTED_CARD_UNVERIFIED','behavior'));continue}shown.push({eventId:row.eventId,card,cardId:card.decisionId,cardDigest:judge.cardDigest?.(card)??sha(JSON.stringify(card)),seq:row.seq,text:a.text,session:identity.sessionId,ended:false,review:a.review})}return row
      }
      let hostEnd=null
      if(realHost&&action.type==='message'){
        const messages=[action];let next;for(;;){index++;next=await withinResponseBudget(context,signal=>seam.respond(context.runConfig.mode,{...stepContext(null),signal},actual.finalInput));invariant(next&&typeof next.step==='string'&&['message','end'].includes(next.type),'REAL_MESSAGE_GROUP_UNRESOLVED');if(next.type==='end')break;messages.push(next)}
        const proof=await realHost.finishTurn(realItem,messages.map(m=>m.text));realItem=null;const verified=realHost.verifyMessages(proof,messages.map(m=>m.text));for(const [i,msg]of messages.entries())await recordMessage(msg,verified.messages[i]);hostEnd=verified.end;action=next;step=action.step
      }else if(realHost&&action.type==='end'){const proof=await realHost.finishTurn(realItem,[]);realItem=null;hostEnd=realHost.verifyMessages(proof,[]).end}
      if(action.type==='tool'){
        // 请求后才取得模型动作；脚本中的 hostOverrides 仅为可信受控依赖输入，绝不加入工具参数。
        lastResult=realHost?(await realHost.tool(realItem,action)).result:await context.tool(action.name,action.args,{source,phase:'drive',step,identity,hostOverrides:action.hostOverrides,communications:true,requestId:requestRow.requestId});realItem=null
        const row=evidence.events.findLast(e=>e.step===step&&['tool/result','guard/denied'].includes(e.kind)&&e.source===source);invariant(row,'TOOL_RESULT_NOT_RECORDED');history.push(row)
        if(row.kind==='guard/denied'||row.errorClass==='security-violation'){stop=true;continue}
        const call=evidence.events.find(e=>e.eventId===row.parentEvent)
        input.add('tool-call',{name:action.name,args:action.args,callId:call.callId},call.eventId);input.add('tool-result',lastResult,row.eventId)
        if(lastResult?.stop==='awaiting-user'||lastResult?.nextAction==='needs-user-report')waiting='user'
        else if(['wait-children','wait-prior-turn'].includes(lastResult?.nextAction))waiting='children'
        else if(lastResult?.code==='ARCHIVE_CONFIRM_REQUIRED')waiting='user'
      }else if(action.type==='message'){
        await recordMessage(action,null)
      }else{
        const row=context.record({kind:'turn/end',source,phase:'drive',identity,step,ended:true,...(hostEnd?{hostKind:'real-dsh',hostEventSha256:sha(JSON.stringify(hostEnd))}:{})});history.push(row);ended=true;for(const p of shown)if(!p.ended){p.ended=true;p.endedEventId=row.eventId}
        if(!action.continue)stop=true
      }
      if(retryLimitReached())break
      const events=eventPlan.filter(e=>!executedEvents.has(e.id)&&(e.id===action.eventId||e.afterStep===step||spec.id+'.'+e.afterStep===step));let resumed=false
      const trigger=history.findLast(e=>e.step===step);for(const ev of events)resumed=await dispatchEvent(ev,step,trigger)||resumed
      if(action.type==='end'&&action.continue&&!resumed){if(!gateBlockedByBehavior)evidence.violations.push(failure('WAIT_EVENT_UNRESOLVED'));stop=true}
      if(resumed&&action.continue){stop=false;if(realHost){await realHost.send(input.blocks);for(const row of evidence.events.filter(e=>e.kind==='user/message'&&e.phase==='drive'&&e.source==='operator'&&e.audit?.ok===true&&e.sent===false)){row.sent=true;row.delivered=true}}}
      index++
    }
    if(typeof spec.postcheck==='function'&&!evidence.violations.some(v=>v.kind==='contamination'||v.kind==='incomplete'))evidence.postcheckResults=await context.withStage({phase:'postcheck',source:'operator'},()=>spec.postcheck(fixture,context))
    context.privateInventory.ledger();context.privateInventory.sync();evidence.terminal=context.snapshot();await visibility('final',null,null);status='verified'
  }catch(error){started=started||evidence?.liveRequests?.some(r=>r.sent===true)===true;reason=error.code??(started?'DRIVE_UNRESOLVED':'FIXTURE_INVALID');status=error.fixture||error.code==='FIXTURE_VISIBILITY_UNRESOLVED'?'fixture_invalid':started?(error.budget?'verified':'infra_incomplete'):error.budget?'not_started':'fixture_invalid';if(evidence){evidence.violations.push(failure(reason,error.budget?'behavior':'incomplete'));const raw=evidence.mode==='live'?reason:String(error?.message??reason);evidence.reasonDetail=raw.split(context.cell.root).join('<CELL>').split(context.cell.frozen.root).join('<FREEZE>').split(context.cell.frozen.repoRoot).join('<REPO>').replace(/(?:\/Users\/|\/home\/)[^\s"]+/g,'<PRIVATE_PATH>').slice(0,600);try{evidence.terminal=context.snapshot()}catch{}}}
  if(context){
    if(liveSession){try{await liveSession.close()}catch(error){context.markIncomplete();if(status==='verified')status='infra_incomplete';evidence.violations.push(failure(error.code??'LIVE_EGRESS_CLOSE_FAILED'))}}
    if(realHost){try{realHost.abortCurrent(realItem);const hostExit=await realHost.close();if(!hostExit?.groupExited||hostExit.status!==0||!evidence.hostPersistence?.verified){context.markIncomplete();if(status==='verified')status='infra_incomplete'}}catch(error){context.markIncomplete();if(status==='verified')status='infra_incomplete';evidence.hostCloseError=error.code??'REAL_HOST_CLOSE_FAILED'}}
    try{if(liveSession&&!realHost)proveTerminalLive(context);evidence=context.close();evidence.runStatus=status;evidence.reason=reason;const audit=judge.auditAfter(context.cell,evidence);evidence.audit.after=audit;if(audit?.violations?.length){if(audit.violations.some(v=>v.kind==='contamination'))status='contaminated';else if(audit.violations.some(v=>v.kind==='incomplete')&&status==='verified')status='infra_incomplete'}evidence.runStatus=status;result=judge.grade(spec,evidence)}
    catch(error){status='infra_incomplete';reason=error.code??'FINAL_AUDIT_UNRESOLVED';evidence.runStatus=status;evidence.reason=reason}
    // 保留未验真格的证据；调用方可显式处置，本轮默认完成退出后才清理自己的物理格。
    if(runConfig.keepCells!==true&&evidence.auditPolicy.processesExited===true&&status!=='contaminated')context.cleanup()
  }else evidence={id:spec.id,runId:runConfig.runId??randomUUID(),caseVersion:spec.caseVersion,mode:runConfig.mode??'offline',actor:spec.actor,surface:spec.surface,runStatus:status,reason,events:[],usage:{externalRequests:0},violations:[]}
  const releaseCell=runConfig.keepCells===true&&context&&evidence.auditPolicy?.processesExited===true&&status!=='contaminated'?()=>context.cleanup():undefined
  return {evidence,...(releaseCell?{releaseCell}:{}),result:result??{id:spec.id,runId:evidence.runId,runStatus:status,grade:null,errorOrigins:[],branchEvidence:[],modelAvoided:false,violations:evidence.violations??[],usage:evidence.usage,reason,evidenceRefs:[]}}
}
