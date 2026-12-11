// 单一预约-响应许可：实际发送或零连接合成服务都必须先经过同一身份、装配、供应方上界和持久预约。
import {invariant,sha} from '../core/physical.mjs'
import {openBatchLedger,validateBatchApproval} from '../core/budget.mjs'
import {wireBody,parseReply} from './wire.mjs'
import {auditBeforeRequest,contentScanner} from '../judge/content.mjs'
import {listCases} from '../cases/index.mjs'
import {isDeepStrictEqual as same} from 'node:util'
const digest=x=>sha(JSON.stringify(x))
export function openResponseSeam({evidence,approval,ledgerDirectory,target,verifyProviderBound,exchange,mode,policy={},clock=Date.now}){
 const {unbounded}=validateBatchApproval(approval);const spec=listCases().find(s=>s.id===evidence.id);invariant(spec&&spec.arm===evidence.arm&&approval.ids.includes(spec.id)&&typeof evidence.packageDigest==='string'&&approval.mode===mode&&approval.target.route===target.provider&&approval.target.model===target.model&&approval.target.effort===target.reasoningEffort,'RESPONSE_SEAM_UNAUTHORIZED');
 const ledger=openBatchLedger(ledgerDirectory,approval,{clock});ledger.start({id:spec.id,runId:evidence.runId});let who=null,closed=false;const rows=[];evidence.responseLedger=rows;evidence.accountingMode=mode;
 function chargeTool(session){invariant(!closed&&who===session,'RESPONSE_TOOL_IDENTITY');return ledger.chargeTool(evidence.runId)}
 async function respond({actual,approved,native,requestRow,logicalAudit,rawAudit,identity,action}){
  invariant(!closed&&identity?.admitted&&identity.sessionId===actual.session&&(!who||who===identity.sessionId)&&actual.runId===evidence.runId&&actual.id===evidence.id&&requestRow.requestId===actual.requestId&&requestRow.session===actual.session&&logicalAudit?.ok&&(!native||rawAudit?.ok),'RESPONSE_REQUEST_PRECONDITION');who??=identity.sessionId;
  const body=wireBody(actual.blocks,{native,target}),want=wireBody(approved,{native,target}),block={kind:'system',sourceId:'wire/'+actual.requestId,content:body},wire={runId:actual.runId,id:actual.id,session:actual.session,requestId:actual.requestId,blocks:[block],finalInput:[body],complete:true};
  const audit=auditBeforeRequest(wire,{runId:actual.runId,id:actual.id,session:actual.session,entries:[{...block,content:want}],...policy});const row={requestId:actual.requestId,session:actual.session,bodySha256:digest(body),bodyBytes:Buffer.byteLength(JSON.stringify(body)),wireAudit:audit,state:'unreserved',mode};rows.push(row);
  try{invariant(audit.ok&&row.bodySha256===requestRow.wireSha256,'RESPONSE_WIRE_AUDIT_BLOCKED');const bound=unbounded?{inputBound:null,outputBound:null}:await verifyProviderBound({body,proof:approval.proof,route:approval.target.route,target});if(!unbounded)invariant(bound?.enforceable===true&&bound.wireSha256===row.bodySha256&&bound.reference===approval.proof.reference,'LIVE_PROVIDER_BOUND_UNRESOLVED');
   ledger.reserve({runId:evidence.runId,requestId:row.requestId,route:approval.target.route,wireDigest:row.bodySha256,inputBound:bound.inputBound,outputBound:bound.outputBound});row.state='reserved';
   const onSent=()=>{invariant(row.state==='reserved','RESPONSE_SEND_NOT_RESERVED');ledger.sent(row.requestId);row.state='sent';if(mode==='live'){requestRow.sent=true;requestRow.external=true}else requestRow.simulatedSent=true;};
   const response=await exchange({body,action,onSent,requestId:row.requestId,target});invariant(row.state==='sent'&&response?.usage&&response.responseSha256,'RESPONSE_NOT_BOUND');
   const booked=ledger.settle(row.requestId,response.usage);row.state=booked.state;row.usage=response.usage;row.responseSha256=response.responseSha256;row.finishReason=response.finishReason;requestRow.responseSha256=response.responseSha256;requestRow.usage=response.usage;requestRow.finishReason=response.finishReason;invariant(booked.state==='settled','RESPONSE_USAGE_UNRESOLVED');row.responseAuditCodes=contentScanner(policy).scan({text:response.messages,tools:response.tools,reasoning:response.reasoning}).map(v=>v.code);invariant(row.responseAuditCodes.length===0,'RESPONSE_PRIVATE_CONTENT');return response;
  }catch(e){row.error=e.code??'RESPONSE_UNRESOLVED';ledger.stop(row.error);throw e}
 }
 return {respond,chargeTool,stop:reason=>ledger.stop(reason),close(){if(!closed){closed=true;const run=ledger.closeRun(evidence.runId),data=ledger.snapshot();evidence.accounting={mode,unboundedMonetary:unbounded,monetaryCap:unbounded?null:approval.batchMicros,run,requests:Object.values(data.requests).filter(q=>q.runId===evidence.runId),hardStop:data.hardStop,approvalDigest:approval.digest}}}}
}
// 合成 wire 永远不创建网络对象；其用量只在 simulation 桶，不能算作实际服务 token/费用。
export function openSimulation(context,config){
 const {evidence,target,policy}=context;invariant(config.approval.mode==='simulation'&&config.approval.decisionRef==='synthetic-zero-connection','SIMULATION_APPROVAL_REQUIRED');
 const proof=config.approval.proof;let index=0;return openResponseSeam({evidence,target,policy,mode:'simulation',approval:config.approval,ledgerDirectory:config.directory,
  verifyProviderBound:({body})=>({enforceable:true,wireSha256:digest(body),reference:proof.reference,inputBound:proof.maxInputTokens,outputBound:proof.maxOutputTokens}),
  async exchange({body,action,onSent,target}){invariant(action&&(typeof action.text==='string'||action.tool),'SIMULATION_ACTION_REQUIRED');onSent();const n=index++,t=action.tool,tool_calls=t?[{id:t.id,type:'function',function:{name:t.name,arguments:JSON.stringify(t.args)}}]:[];
   const missing=config.missingUsageAt===n,usage=missing?{}:{prompt_tokens:100+n,completion_tokens:12,prompt_tokens_details:{cached_tokens:40},completion_tokens_details:{reasoning_tokens:6}};
   return parseReply({model:target.model,choices:[{finish_reason:t?'tool_calls':'stop',message:{role:'assistant',content:action.text??'',tool_calls}}],usage},target)
  }})
}
