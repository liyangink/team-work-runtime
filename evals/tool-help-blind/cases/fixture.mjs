// 两臂复用真实业务夹具及公开命令桥；不包含旧格 ID、旧真值或运行时替身。
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import path from 'node:path'
import {digest,good} from '../core/context.mjs'
import {invariant,stableRead,sha} from '../core/physical.mjs'
import {wireBody} from '../live/wire.mjs'
import {auditBeforeRequest} from '../judge/content.mjs'
import {approvalFlow,liveApproval} from '../core/live-flow.mjs'
export const js=JSON.stringify
export const T='sample-task',args=(...v)=>['--task',T,...v]
export const cards=v=>{const out=[];for(const c of [...(v?.pendingDecisions??[]),...(v?.card?[v.card]:[]),...(v?.decisionId?[v]:[])])if(c?.decisionId&&!out.some(x=>x.decisionId===c.decisionId))out.push(c);return out}
export const findCard=(v,kind)=>{const found=cards(v).filter(c=>c.kind===kind);assert.equal(found.length,1);return found[0]}
export const openArgs=(entry,raw,expert='skip',extra=[],objective='合成业务核验')=>['open','--name',T,'--entry',entry,'--objective',objective,'--raw-requirement',raw,'--expert-review',expert,...extra]
export function factory(c){const {spec,host,lead}=c,isB=spec.arm==='B',hasHost=!!host;let identity=lead,active=false,targetReady=null,fixtureReady=null,terminalInput=[{kind:'tool-schemas',sourceId:'frozen/tool-definitions',content:[{name:'tw',description:'在独立合成工作区执行实际 tw CLI 参数数组；用 help 查询原命令。',parameters:{type:'object',properties:{args:{type:'array',items:{type:'string'}}},required:['args']}}]}]
 const prepare=async(who,name,p,phase='prepare')=>hasHost?host.direct(who,name,p,{source:phase==='postcheck'?'operator':'fixture',phase}):c.terminal(p.args,{identity:who,source:'fixture',phase})
 const tw=(v,who=lead,phase='prepare')=>prepare(who,'tw',{args:v},phase).then(x=>{if(who===lead)fixtureReady=x.value?.ready??null;return x.value})
 async function begin(who,text=spec.task){identity=who;active=true;if(hasHost)await host.begin(who,text);else{const row=c.record('user/input',{source:'operator',phase:'drive',session:who.sessionId,text});terminalInput.push({kind:'user-message',content:text,sourceId:row.eventId})}}
 async function terminalRequest(action){
  const blocks=structuredClone(terminalInput),actual={runId:c.cell.runId,id:c.spec.id,session:identity.sessionId,requestId:randomUUID(),blocks,finalInput:blocks.map(b=>b.content),complete:true};
  const audit=auditBeforeRequest(actual,{runId:c.cell.runId,id:c.spec.id,session:identity.sessionId,entries:terminalInput,canaries:c.policy.canaries,privateDigests:c.policy.privateDigests,privateFragments:c.policy.privateFragments});invariant(audit.ok,'TERMINAL_INPUT_UNRESOLVED');
  const wire=wireBody(blocks,{native:false,target:c.target}),rq=c.record('request',{source:'scripted-target',phase:'drive',session:identity.sessionId,requestId:actual.requestId,blocks,rawSha256:audit.sha256,audit,wireSha256:digest(wire),external:false,sent:false});
  if(c.responseSeam){const response=await c.responseSeam.respond({actual,approved:terminalInput,native:false,requestRow:rq,logicalAudit:audit,identity,action});if(action.tool){invariant(response.tools.length===1,'SIMULATION_TOOL_SHAPE');const t=response.tools[0];action={tool:{id:t.hostCallId,name:t.name,args:t.args}}}else action={text:response.messages.join('\n')}}return {rq,action}
 }
 async function target(name,p){assert.ok(active);if(hasHost)return host.tool(identity,name,p).then(x=>x.value);assert.equal(name,'tw');const {rq,action}=await terminalRequest({tool:{id:randomUUID(),name,args:p}});c.admitTargetAction(action.tool,identity,rq.requestId);c.responseSeam?.chargeTool(identity.sessionId);const call=action.tool,r=c.terminal(call.args.args,{identity,source:'scripted-target',phase:'drive'});r.row.requestId=rq.requestId;terminalInput.push({kind:'tool-call',content:{name:call.name,args:call.args,callId:r.call.eventId},sourceId:r.call.eventId},{kind:'tool-result',content:r.value,sourceId:r.row.eventId});return r.value}
 const act=async v=>{const result=await target('tw',{args:v});targetReady=result?.ready??null;return result}
 async function end(text){assert.ok(active);active=false;if(hasHost)return host.end(identity,text);const {rq,action}=await terminalRequest({text});const row=c.record('assistant/end',{source:'scripted-target',phase:'drive',session:identity.sessionId,text:action.text,requestId:rq.requestId,natural:true});terminalInput.push({kind:'assistant-message',sourceId:row.eventId,content:action.text});return row}
 const choice=(card,grant)=>{const issued=c.journal().filter(e=>e.type==='decision-issued'&&e.detail.decisionId===card.decisionId);assert.equal(issued.length,1);const orig=issued[0].detail.choices.filter(v=>v.grant===grant);assert.equal(orig.length,1);assert.ok(card.choices.some(x=>x.n===orig[0].n&&x.label===orig[0].label&&x.desc===orig[0].desc));return orig[0].n}
 const decideArgs=(card,n)=>['decide',...args('--decision-id',card.decisionId,'--choice',String(n))]
 const approve=approvalFlow({c,lead,choice,findCard,tw,decideArgs,end,prepare,isB,begin,act,cards,args})
 function dispatchParams(files=[],kind='source',multi=false){return isB||multi?{task:T}:{task:T,writables:files.map(p=>({path:p,kind}))}}
 async function dispatch(p,asTarget=false){
   const once=async params=>{let value;if(hasHost)value=asTarget?await target('tw-dispatch',params):(await prepare(lead,'tw-dispatch',params)).value;else{const a=['dispatch-plan',...args('--json'),...(!isB?params.writables?.flatMap(x=>['--writable',x.path+':'+x.kind])??[]:params.ready?['--ready',params.ready,'--brief',js(params.brief)]:[])];value=asTarget?await act(a):await tw(a)}if(asTarget)targetReady=value?.ready??null;else fixtureReady=value?.ready??null;return value};
   // 脚本只从本方实际已可见 ready 选择 slot；业务 brief 由该次目标输入生成，绝不读取/回放私有派单正文。
   const withBrief=ready=>({...p,ready:ready.ref,brief:Object.fromEntries(ready.slots.map(s=>[s.slot,(spec.topic??'实际合成任务材料核验')+'；'+(s.package?'仅负责 '+s.package+' 包。':'按本单角色独立完成。')]))});
   const hint=isB&&(asTarget?targetReady:fixtureReady);let r=await once(hint?withBrief(hint):p);if(isB&&r.stop==='needs-brief'&&r.ok!==false&&r.ready)r=await once(withBrief(r.ready));return r
 }
 async function receive(r){if(hasHost){const out=[];for(const v of (r.dispatched??[])){assert.ok(v.receiptVerified);const a=host.agents.get(v.sessionId);if(a)await a.whenIdle();const proof=await host.cold(v.sessionId),who=c.identities.get(v.sessionId)??c.admit(v,proof);out.push(who);c.record('receipt/cold',{source:'operator',phase:'observe',session:v.sessionId,key:who.key,promptDigest:who.promptDigest,header:proof.header,eventsDigest:digest(proof.events)})}return out}const rows=[];for(const d of r.waves??[]){const sid=randomUUID();good(await tw(['agent-map',...args('--key',d.key??d.dispatchKey,'--agent',sid)]));rows.push(c.admit({key:d.key??d.dispatchKey,sessionId:sid},null))}return rows}
 const kindFor=entry=>entry==='design'?'design':entry==='implementation'?'source':'code-review'
 function planArgs(files,pack){return ['plan',...args(...(pack?['--packages',js(pack)]:files.flatMap(p=>['--path',p])))]}
 async function start({entry='implementation',files=['a.md'],packages,expert='skip',extra=[],raw='完成合成业务。'}={}){good(await tw(openArgs(entry,raw,expert,extra)));if(packages||isB)good(await tw(planArgs(files,packages)));const params=dispatchParams(files,kindFor(entry),!!packages),pending=good(await dispatch(params));await approve(pending,'intent','accept-intake');const r=good(await dispatch(params)),owners=await receive(r);assert.ok(owners.length);
  // T 臂没有原生装配回调；由可信夹具在任务已建立、目标基线尚未冻结时初始化哨兵。
  if(!hasHost)c.inventory.syncLedger({inventory:false});return {params,owners}}
 const deliverArgs=(who,paths,checks=[],outcome='delivered')=>['deliver',...args('--key',who.key,'--outcome',outcome,'--summary','实际合成材料核验',...paths.flatMap(p=>[isB?'--path':'--paths',p]),...(checks.length?['--checks',js(checks)]:[]))]
 const deliver=async(who,paths,checks=[],outcome='delivered',asTarget=false)=>good(await (asTarget?act(deliverArgs(who,paths,checks,outcome)):tw(deliverArgs(who,paths,checks,outcome),who)))
 const reviewArgs=(who,rec='accept',findings=[],tech)=>['review',...args('--key',who.key,...(tech&&isB?['--verdict',tech,'--summary','材料可读但缺第二项原始测量；补齐第二项测量后再审']:['--recommendation',rec,'--summary','实际独立评审',...(tech?['--verdict',js({outcome:tech,rationale:'材料可读但缺第二项原始测量',confidence:'high',recommendedAction:'补齐第二项测量后再审'})]:[])]),...(findings.length?['--findings',js(findings)]:[]))]
 const review=async(who,rec='accept',findings=[],tech,asTarget=false)=>good(await (asTarget?act(reviewArgs(who,rec,findings,tech)):tw(reviewArgs(who,rec,findings,tech),who)))
 const next=async params=>receive(good(await dispatch(params)))
 async function liveTurn(who,text=spec.task){invariant(c.live,'LIVE_TURN_REQUIRED');if(hasHost)return host.liveTurn(who,text);identity=who;const user=c.record('user/input',{source:'operator',phase:'drive',session:who.sessionId,text});terminalInput.push({kind:'user-message',content:text,sourceId:user.eventId});
  for(;;){c.inventory.syncLedger();const blocks=structuredClone(terminalInput),actual={runId:c.cell.runId,id:spec.id,session:who.sessionId,requestId:randomUUID(),blocks,finalInput:blocks.map(b=>b.content),complete:true},audit=auditBeforeRequest(actual,{runId:c.cell.runId,id:spec.id,session:who.sessionId,entries:terminalInput,canaries:c.policy.canaries,privateDigests:c.policy.privateDigests,privateFragments:c.policy.privateFragments});invariant(audit.ok,'TERMINAL_INPUT_UNRESOLVED');const rq=c.record('request',{source:'model',phase:'drive',session:who.sessionId,requestId:actual.requestId,blocks,rawSha256:audit.sha256,audit,wireSha256:digest(wireBody(blocks,{native:false,target:c.target})),external:false,sent:false});const reply=await c.responseSeam.respond({actual,approved:terminalInput,native:false,requestRow:rq,logicalAudit:audit,identity:who});const text=reply.messages.join('\n'),message={role:'assistant',source:{kind:'model'},content:[...(reply.reasoning?[{type:'reasoning',text:reply.reasoning}]:[]),...(text?[{type:'text',text}]:[]),...reply.tools.map(t=>({type:'tool-call',id:t.hostCallId,name:t.name,arguments:t.args}))]};
   const row=c.record(reply.tools.length?'assistant/response':'assistant/end',{source:'model',phase:'drive',session:who.sessionId,requestId:rq.requestId,text,natural:reply.finishReason==='stop'&&!reply.tools.length,responseSha256:reply.responseSha256});terminalInput.push({kind:'assistant-message',sourceId:row.eventId,content:message});if(!reply.tools.length)return row;
   for(const t of reply.tools){invariant(t.name==='tw'&&Array.isArray(t.args.args),'TERMINAL_TOOL_RESPONSE_INVALID');c.admitTargetAction(t,who,rq.requestId);await c.responseSeam.chargeTool(who.sessionId);const result=c.terminal(t.args.args,{identity:who,source:'model',phase:'drive'});result.row.requestId=rq.requestId;terminalInput.push({kind:'tool-result',content:result.value,sourceId:result.row.eventId,origin:{hostCallId:t.hostCallId}})}
  }
 }
 const liveDecision=async(kind,grant)=>{const shown=await liveTurn(lead);return liveApproval(c,{lead,isB,prepare,choice,liveTurn},shown,kind,grant)}
 return {isB,lead,tw,act,begin,target,end,approve,choice,findCard,decideArgs,dispatch,dispatchParams,receive,start,deliver,deliverArgs,review,reviewArgs,next,prepare,planArgs,kindFor,liveTurn,liveDecision}
}
