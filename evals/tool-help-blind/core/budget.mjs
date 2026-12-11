// 单一可信账本：累计各层占额，活动并发耗时与已关闭格一起计入；核额/扣额不异步让出。
import {invariant} from './physical.mjs'
const fields=['requests','scriptedRequests','tools','cliCalls','outputBytes','wallMs']
const defaults={requests:0,scriptedRequests:1000,tools:1000,cliCalls:2000,outputBytes:128*1024*1024,wallMs:20*60*1000}
const blank=()=>Object.fromEntries(fields.map(k=>[k,0]))
const caps=(x={},base=defaults)=>Object.fromEntries(fields.map(k=>{const v=x[k]??base[k];invariant(Number.isSafeInteger(v)&&v>=0,'BUDGET_INVALID');return[k,v]}))
const aggregateDefaults=Object.fromEntries(fields.map(k=>[k,k==='requests'?0:Number.MAX_SAFE_INTEGER]))
const error=code=>Object.assign(new Error(code),{code,budget:true})
export function createBudget(config={}, {clock=()=>performance.now(), timers=true}={}){
  const total=blank(),batches=new Map(),cells=new Map(),started=clock(),stopped=new Set()
  const perCell=caps(config.perCase??config.cell??config),batchCaps=caps(config.perBatch??config.batch??{},aggregateDefaults),totalCaps=caps(config.total??{},aggregateDefaults)
  let timer=null
  const live=(batch)=>[...cells.values()].filter(c=>!c.closed&&(batch===undefined||c.batch===batch))
  const elapsed=(c,now)=>Math.max(0,now-c.at)
  function wall(c,now=clock()){
    const active=live(),group=active.filter(x=>x.batch===c.batch),allElapsed=active.reduce((sum,x)=>sum+elapsed(x,now),0),groupElapsed=group.reduce((sum,x)=>sum+elapsed(x,now),0)
    const remaining={case:c.limits.wallMs-elapsed(c,now),batch:batchCaps.wallMs-c.group.wallMs-groupElapsed,total:totalCaps.wallMs-total.wallMs-allElapsed,absolute:totalCaps.wallMs-(now-started)}
    // 运行中的每个格都消耗累计时间。计算到下一配额边界的实际时间，而不是只减本格耗时。
    return {remaining,ms:Math.max(0,Math.floor(Math.min(remaining.case,remaining.batch/Math.max(1,group.length),remaining.total/Math.max(1,active.length),remaining.absolute)))}
  }
  function stop(c,code){stopped.add(c.runId);if(!c.controller.signal.aborted)c.controller.abort(error(code))}
  function sweep(){const now=clock();for(const c of live()){const w=wall(c,now);if(w.ms<=0)stop(c,'BUDGET_WALL')}schedule()}
  function schedule(){if(timer){clearTimeout(timer);timer=null}if(!timers)return;const active=live().filter(c=>!c.controller.signal.aborted);if(!active.length)return;const wait=Math.min(...active.map(c=>wall(c).ms));timer=setTimeout(sweep,Math.max(1,Math.min(wait,2147483647)));timer.unref?.()}
  function checkAggregate(group){
    // requests 为 0 是本轮外发禁用，不代表本地脚本未启动；其余实际运行维度耗尽禁止新格。
    for(const k of ['scriptedRequests','tools','cliCalls','outputBytes']){
      if(group[k]>=batchCaps[k])throw error('BUDGET_BATCH_'+k)
      if(total[k]>=totalCaps[k])throw error('BUDGET_TOTAL_'+k)
    }
  }
  function open({runId,batch='OFF',caseBudget}={}){
    invariant(typeof runId==='string'&&!cells.has(runId),'RUN_ID_REUSED');sweep()
    const counts=blank(),group=batches.get(batch)??blank(),requested=caps(caseBudget??{},perCell),limits=Object.fromEntries(fields.map(k=>[k,Math.min(requested[k],perCell[k])])),at=clock(),c={runId,counts,group,batch,at,limits,controller:new AbortController(),closed:false}
    checkAggregate(group)
    // 必须在目录/探针创建前核额。临时纳入活动并发后检查其真实硬限，失败不占用 runId。
    const existing=live(),groupElapsed=existing.filter(x=>x.batch===batch).reduce((sum,x)=>sum+elapsed(x,at),0),allElapsed=existing.reduce((sum,x)=>sum+elapsed(x,at),0)
    if(limits.wallMs<=0||batchCaps.wallMs-group.wallMs-groupElapsed<existing.filter(x=>x.batch===batch).length+1||totalCaps.wallMs-total.wallMs-allElapsed<existing.length+1||totalCaps.wallMs-(at-started)<1)throw error('BUDGET_WALL')
    batches.set(batch,group);cells.set(runId,c);schedule()
    const fail=code=>{stop(c,code);throw error(code)}
    function requireTime(){sweep();if(c.closed)fail('BUDGET_CLOSED');if(c.controller.signal.aborted)throw c.controller.signal.reason??error('BUDGET_STOPPED');const ms=wall(c).ms;if(ms<=0)fail('BUDGET_WALL');return ms}
    return {signal:c.controller.signal,reserve(kind,amount=1){
      invariant(fields.includes(kind)&&kind!=='wallMs'&&Number.isSafeInteger(amount)&&amount>=0,'BUDGET_CHARGE_INVALID');requireTime()
      if(counts[kind]+amount>limits[kind])fail('BUDGET_CELL_'+kind)
      if(group[kind]+amount>batchCaps[kind])fail('BUDGET_BATCH_'+kind)
      if(total[kind]+amount>totalCaps[kind])fail('BUDGET_TOTAL_'+kind)
      counts[kind]+=amount;group[kind]+=amount;total[kind]+=amount
    },remaining:kind=>Math.max(0,Math.min(limits[kind]-counts[kind],batchCaps[kind]-group[kind],totalCaps[kind]-total[kind])),remainingMs:()=>c.closed||c.controller.signal.aborted?0:wall(c).ms,requireTime,
    usage:()=>({...counts,wallMs:Math.ceil(c.closed?counts.wallMs:elapsed(c,clock())),inputTokens:null,outputTokens:null,cacheTokens:null,reasoningTokens:null,externalModelRequests:counts.requests}),
    close(){if(!c.closed){const now=clock();counts.wallMs=elapsed(c,now);c.closed=true;group.wallMs+=counts.wallMs;total.wallMs+=counts.wallMs;sweep()}},
  }}
  return {open,snapshot:()=>({total:{...total},batches:Object.fromEntries([...batches].map(([k,v])=>[k,{...v}])),cells:Object.fromEntries([...cells].map(([k,v])=>[k,{...v.counts}])),stopped:[...stopped]})}
}

// 有限批预约账由唯一发送点调用；跨进程不依赖内存中的默认上限。
// 预约在实际发送前持久化；不明送达状态永不按未发送释放额度。
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { selection, batchCells, batchLimits, retestBatch, limits, listCases, caseDigest } from '../cases/index.mjs'
import { sha, entity, stableRead } from './physical.mjs'
import {exactTarget,supportedModel,GLM53_TARGET} from './targets.mjs'
const keyOf=value=>sha(JSON.stringify(value)), safeInt=x=>Number.isSafeInteger(x)&&x>=0
const completeUsage=u=>u&&safeInt(u.inputTokens)&&safeInt(u.outputTokens)&&['cacheReadTokens','cacheWriteTokens','reasoningTokens'].every(k=>u[k]==null||safeInt(u[k]))&&(u.cacheReadTokens==null||u.cacheReadTokens<=u.inputTokens)&&(u.reasoningTokens==null||u.reasoningTokens<=u.outputTokens)
const emptySpend=(unbounded=false)=>({requests:0,tools:0,wallMs:0,micros:unbounded?null:0})
const addSpend=(a,b)=>Object.fromEntries(Object.keys(a).map(k=>[k,a[k]===null||b[k]===null?null:a[k]+(b[k]??0)]))
const ceiling=(a,b)=>Object.keys(b).every(k=>safeInt(a[k])&&a[k]<=b[k])
const bodyOfApproval=a=>({version:a.version,mode:a.mode??'live',batch:a.batch,caseDigest:a.caseDigest,ids:a.ids,decisionRef:a.decisionRef,target:a.target,proof:a.proof,batchMicros:a.batchMicros,totalMicros:a.totalMicros,...(a.unboundedMonetary===true?{unboundedMonetary:true,monetaryCap:a.monetaryCap}:{})})
export function validateBatchApproval(a){
 invariant(a&&a.version===1&&['simulation','live'].includes(a.mode??'live')&&Object.hasOwn(batchCells,a.batch)&&a.caseDigest===caseDigest&&(JSON.stringify(a.ids)===JSON.stringify(batchCells[a.batch])||a.batch===retestBatch&&/^pr-[a-f0-9]{8}$/.test(a.decisionRef??'')&&[2,3].some(start=>JSON.stringify(a.ids)===JSON.stringify(batchCells[retestBatch].slice(start))))&&typeof a.decisionRef==='string'&&a.decisionRef.length>0,'BATCH_APPROVAL_UNRESOLVED')
 invariant(a.target&&((a.mode??'live')==='live'?exactTarget({provider:a.target.route,model:a.target.model,reasoningEffort:a.target.effort}):typeof a.target.route==='string'&&a.target.route.length&&supportedModel(a.target.model)&&a.target.effort==='high'),'BATCH_TARGET_UNRESOLVED')
 if(a.batch===retestBatch)invariant(a.mode==='live'&&a.unboundedMonetary===true&&a.target.route===GLM53_TARGET.provider&&a.target.model===GLM53_TARGET.model,'RETEST_APPROVAL_REQUIRED');
 invariant(a.unboundedMonetary===undefined||typeof a.unboundedMonetary==='boolean','BATCH_MONETARY_MODE_INVALID')
 if(a.unboundedMonetary===true){
  invariant(a.monetaryCap===null&&a.proof===null&&a.batchMicros===null&&a.totalMicros===null,'BATCH_UNBOUNDED_CONFLICT');
  invariant(a.digest===keyOf(bodyOfApproval(a)),'BATCH_APPROVAL_DIGEST_MISMATCH');return {approval:a,per:null,unbounded:true}
 }
 const p=a.proof;invariant(p&&typeof p.reference==='string'&&p.reference.length&&['maxInputTokens','maxOutputTokens','maxMicrosPerInputToken','maxMicrosPerOutputToken'].every(k=>safeInt(p[k]))&&p.maxInputTokens>0&&p.maxOutputTokens>0,'BATCH_PRICE_BOUND_UNRESOLVED')
 const per=p.maxInputTokens*p.maxMicrosPerInputToken+p.maxOutputTokens*p.maxMicrosPerOutputToken
 invariant(safeInt(per)&&safeInt(a.batchMicros)&&safeInt(a.totalMicros)&&a.totalMicros>=a.batchMicros&&a.totalMicros<=200_000_000&&a.batchMicros<=(a.batch==='calibration'?50_000_000:150_000_000)&&safeInt(per*limits[a.batch].requests)&&per*limits[a.batch].requests<=a.batchMicros,'BATCH_PRICE_BOUND_EXCEEDED')
 invariant(a.digest===keyOf(bodyOfApproval(a)),'BATCH_APPROVAL_DIGEST_MISMATCH');return {approval:a,per,unbounded:false}
}
export const approvalDigest=approval=>keyOf(bodyOfApproval(approval))
function atomicLedger(root,name,value){const temp=path.join(root,name+'.'+randomUUID());fs.writeFileSync(temp,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});let fd=fs.openSync(temp,'r+');try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}fs.renameSync(temp,path.join(root,name));fd=fs.openSync(root,'r');try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
export function openBatchLedger(directory,approval,{clock=Date.now}={}){
 const {per,unbounded}=validateBatchApproval(approval),root=fs.realpathSync(directory),name='reservations-v2.json',lockPath=path.join(root,'.reservation-lock'),batch=approval.batch,byId=new Map(listCases().map(c=>[c.id,c]))
 invariant(entity(root).stat.isDirectory(),'LEDGER_DIRECTORY_REQUIRED')
 function withLedger(action){try{fs.mkdirSync(lockPath,{mode:0o700})}catch(e){throw error(e.code==='EEXIST'?'LEDGER_LOCKED':'LEDGER_UNRESOLVED')}
  try{let data;try{data=JSON.parse(stableRead(root,name))}catch(e){if(e.code!=='ENOENT')throw e;data={version:2,caseDigest,approvals:{},runs:{},requests:{},hardStop:null}}
   invariant(data.version===2&&data.caseDigest===caseDigest&&data.approvals&&data.runs&&data.requests,'LEDGER_FORMAT_MISMATCH');
   // 专测绝不承接或反向并入原两批的预约账。
   invariant(batch===retestBatch?Object.keys(data.approvals).every(b=>b===retestBatch):!data.approvals[retestBatch],'LEDGER_BATCH_ISOLATION');const old=data.approvals[batch];invariant(!old||old.digest===approval.digest,'BATCH_APPROVAL_CHANGED')
   if(!old){if(batch==='remaining'){const prior=data.approvals.calibration,runs=Object.values(data.runs).filter(r=>r.batch==='calibration');invariant(prior&&!data.hardStop&&prior.mode===(approval.mode??'live')&&prior.totalMicros===approval.totalMicros&&(prior.unboundedMonetary===true)===unbounded&&JSON.stringify(prior.target)===JSON.stringify(approval.target)&&selection.calibration.every(id=>runs.some(r=>r.id===id&&r.closed&&r.spend.requests>0))&&runs.every(r=>r.closed),'CALIBRATION_NOT_RECONCILED')}data.approvals[batch]=bodyOfApproval(approval);data.approvals[batch].digest=approval.digest}
   const result=action(data);atomicLedger(root,name,data);return result
  }finally{fs.rmdirSync(lockPath)}
 }
 const activeRun=(d,runId)=>{invariant(!d.hardStop,'LEDGER_HARD_STOP');const r=d.runs[runId];invariant(r&&!r.closed&&r.batch===batch,'LEDGER_RUN_UNRESOLVED');return r}
 function spent(d,rows){return rows.reduce((sum,r)=>{invariant(safeInt(r.at)&&safeInt(clock())&&clock()>=r.at,'LEDGER_CLOCK_UNRESOLVED');return addSpend(sum,{...r.spend,wallMs:r.closed?r.spend.wallMs:Math.max(r.spend.wallMs,clock()-r.at)})},emptySpend(unbounded))}
 // 仅末槽可以携带旧 429 的独立技术占额，不把它写成当前格的收费记录。
 const finalSlot=d=>unbounded&&approval.mode==='live'&&batch==='remaining'&&approval.target.route===GLM53_TARGET.provider&&approval.target.model===GLM53_TARGET.model&&d.frozenExcluded?.caseId==='V04-B'&&d.frozenExcluded?.stop==='UNRECONCILED_RESERVATION'&&d.frozenExcluded?.spend?.requests===1&&['requests','tools','wallMs'].every(k=>safeInt(d.frozenExcluded.spend[k]))&&d.frozenExcluded.spend.micros===null;
 function assertCaps(d,run,delta={},admission=false){const rows=Object.values(d.runs),spec=byId.get(run.id),caps=limits[spec.size],c=addSpend(spent(d,[run]),delta),b=addSpend(addSpend(spent(d,rows.filter(r=>r.batch===batch)),delta),finalSlot(d)?d.frozenExcluded.spend:{}),all=addSpend(addSpend(spent(d,rows),delta),finalSlot(d)?d.frozenExcluded.spend:{})
   invariant(ceiling(c,{requests:caps.requests,tools:caps.tools,wallMs:caps.minutes*60_000,...(unbounded?{}:{micros:per*caps.requests})})&&ceiling(b,{requests:batchLimits[batch].requests,tools:batchLimits[batch].tools,wallMs:batchLimits[batch].minutes*60_000,...(unbounded?{}:{micros:approval.batchMicros})})&&ceiling(all,{requests:limits.total.requests,tools:limits.total.tools,wallMs:limits.total.minutes*60_000,...(unbounded?{}:{micros:approval.totalMicros})}),'LEDGER_CAP_EXCEEDED');if(admission)invariant(c.wallMs<caps.minutes*60_000&&b.wallMs<batchLimits[batch].minutes*60_000&&all.wallMs<limits.total.minutes*60_000,'LEDGER_CAP_EXCEEDED')}
 withLedger(()=>null)
 return {
   start({id,runId}){return withLedger(d=>{invariant(!d.hardStop&&approval.ids.includes(id)&&typeof runId==='string'&&runId&&!Object.hasOwn(d.runs,runId),'LEDGER_RUN_UNRESOLVED');invariant(!Object.values(d.runs).some(r=>!r.closed||r.id===id&&r.spend.requests>0),'LEDGER_RERUN_OR_INFLIGHT');const r={id,runId,batch,at:clock(),closed:false,spend:emptySpend(unbounded)};d.runs[runId]=r;assertCaps(d,r,{},true);return structuredClone(r)})},
   chargeTool(runId,count=1){return withLedger(d=>{const r=activeRun(d,runId);invariant(safeInt(count),'LEDGER_CHARGE_INVALID');assertCaps(d,r,{tools:count},true);r.spend.tools+=count;return r.spend.tools})},
   reserve({runId,requestId,route,wireDigest,inputBound,outputBound}){return withLedger(d=>{const r=activeRun(d,runId);invariant(typeof requestId==='string'&&requestId&&!Object.hasOwn(d.requests,requestId)&&route===approval.target.route&&typeof wireDigest==='string'&&/^[a-f0-9]{64}$/.test(wireDigest)&&(unbounded?inputBound===null&&outputBound===null:safeInt(inputBound)&&inputBound<=approval.proof.maxInputTokens&&safeInt(outputBound)&&outputBound>0&&outputBound<=approval.proof.maxOutputTokens),'LEDGER_REQUEST_INVALID');assertCaps(d,r,{requests:1,micros:per},true);r.spend.requests++;if(!unbounded)r.spend.micros+=per;const q={runId,requestId,batch,wireDigest,state:'reserved',maxMicros:per,inputBound,outputBound,usage:null};d.requests[requestId]=q;return {...q}})},
   sent(requestId){return withLedger(d=>{const q=d.requests[requestId];invariant(q?.state==='reserved'&&q.batch===batch,'LEDGER_SEND_NOT_RESERVED');assertCaps(d,activeRun(d,q.runId),{},true);q.state='sent';return {...q}})},
   settle(requestId,usage){return withLedger(d=>{const q=d.requests[requestId];invariant(q&&q.batch===batch&&['sent','settled','unknown'].includes(q.state),'LEDGER_SETTLE_UNRESOLVED');if(q.state==='settled'||q.state==='unknown'){invariant(keyOf(q.usage)===keyOf(usage??null),'LEDGER_USAGE_CONFLICT');return {...q}}const r=d.runs[q.runId];q.usage=usage??null;if(!completeUsage(usage)||!unbounded&&(usage.inputTokens>q.inputBound||usage.outputTokens>q.outputBound)){q.state='unknown';d.hardStop='USAGE_UNRESOLVED';return {...q}}const p=approval.proof,cost=unbounded?null:usage.inputTokens*p.maxMicrosPerInputToken+usage.outputTokens*p.maxMicrosPerOutputToken;if(!unbounded){invariant(safeInt(cost)&&cost<=q.maxMicros,'LEDGER_ACTUAL_OVER_BOUND');r.spend.micros-=q.maxMicros-cost}q.state='settled';q.actualUpperMicros=cost;return {...q}})},
   // 仅能取消明确还没有打开发送许可的预约；崩溃后的 reserved 也保留，须另人工核账。
   closeRun(runId){return withLedger(d=>{const r=d.runs[runId];invariant(r&&r.batch===batch,'LEDGER_RUN_UNRESOLVED');if(!r.closed){r.spend.wallMs=Math.max(r.spend.wallMs,clock()-r.at);r.closed=true;try{assertCaps(d,r)}catch(e){d.hardStop??=e.code??'LEDGER_CAP_EXCEEDED'}if(Object.values(d.requests).some(q=>q.runId===runId&&['reserved','sent'].includes(q.state))&&(!finalSlot(d)||d.hardStop!=='LEDGER_CAP_EXCEEDED'))d.hardStop='UNRECONCILED_RESERVATION'}return structuredClone(r)})},
   // 只在末槽原格已结束、外层审计并持久化失败原件之后使用；预约与 usage 均不变，后格仍受技术硬限。
   continueClosedCell(runId,reason){return withLedger(d=>{const r=d.runs[runId];invariant(finalSlot(d)&&d.hardStop===reason&&r?.closed===true&&['V04-B','V05-B','V07-B','V08-B'].includes(r.id)&&Object.values(d.runs).every(x=>x.closed)&&(['UNRECONCILED_RESERVATION','USAGE_UNRESOLVED','TW_CORRECTION_LIMIT','LIVE_CONNECT_FAILED','LIVE_TLS_FAILED','LIVE_REQUEST_IO_FAILED','LIVE_RESPONSE_IO_FAILED','LIVE_EGRESS_UNRECONCILED'].includes(reason)||/^LIVE_HTTP_[45]\d\d$/.test(reason)),'LEDGER_CONTINUATION_DENIED');assertCaps(d,r);d.cellStops??={};invariant(!Object.hasOwn(d.cellStops,runId),'LEDGER_CONTINUATION_DENIED');d.cellStops[runId]=reason;d.hardStop=null;return true})},
   stop(reason){return withLedger(d=>{invariant(typeof reason==='string'&&reason.length,'LEDGER_STOP_INVALID');d.hardStop??=reason;return d.hardStop})},
   snapshot(){return withLedger(d=>structuredClone(d))}
 }
}
