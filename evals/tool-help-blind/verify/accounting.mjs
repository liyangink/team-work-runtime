// 本模块只用合成响应；同一 runCase 执行实际宿主/CLI，真实服务不打开。
import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {ownedRoot,sha} from '../core/physical.mjs'
import {listCases,caseDigest,selection,limits} from '../cases/index.mjs'
import {openBatchLedger,approvalDigest,validateBatchApproval} from '../core/budget.mjs'
import {runCase} from '../core/driver.mjs'
import {grade} from '../judge/evidence.mjs'
import {correctionGrade,validCorrectionStop} from '../judge/scorer.mjs'
import {observedRequests} from '../core/live-proof.mjs'
import {verifyProjectedSources,sourceLedger} from './request-proof.mjs'
import {exportReport,liveEvidenceProjection,summarize,usageByRequest} from '../judge/report.mjs'
import {runLiveBatch} from '../live/batch.mjs'
const digest=x=>sha(JSON.stringify(x));
const all=listCases(),target={route:'fixture-probe',model:'glm-5.3-flash',effort:'high'};
export function simulationApproval(batch,{totalMicros=607200}={}){const a={version:1,mode:'simulation',batch,caseDigest,ids:selection[batch],decisionRef:'synthetic-zero-connection',target,proof:{reference:'synthetic-fixed-bound',maxInputTokens:1000,maxOutputTokens:50,maxMicrosPerInputToken:1,maxMicrosPerOutputToken:2},batchMicros:1100*limits[batch].requests,totalMicros};a.digest=approvalDigest(a);return a}
const reserve=(ledger,runId,requestId)=>ledger.reserve({runId,requestId,route:target.route,wireDigest:'a'.repeat(64),inputBound:1000,outputBound:50});
export async function offlineAccounting({arms,hostRef,notify=()=>{}}){
 const own=ownedRoot(fs.realpathSync(os.tmpdir()),'blind-ledger-');const checks=[],runs=[],correctionProbes=[],check=async(label,fn)=>{try{await fn();checks.push({label,ok:true})}catch(err){checks.push({label,ok:false,code:err.code??'ASSERTION',detail:String(err.message).slice(0,190)})}};const dir=()=>fs.mkdtempSync(own.root+'/account-');
 try{
  const approved=simulationApproval('calibration'),remaining=simulationApproval('remaining');
  await check('未授权/超额实际 live 入口在认证前停',async()=>{await assert.rejects(()=>runLiveBatch({batch:'calibration'}));await assert.rejects(()=>runLiveBatch({batch:'calibration',approval:{...approved,batchMicros:1}}));await assert.rejects(()=>runLiveBatch({batch:'calibration',approval:approved}),{code:'LIVE_USER_GATE_REQUIRED'});assert.throws(()=>validateBatchApproval({...approved,ids:approved.ids.slice(1)}))});
  const unresolved=dir();let clock=1000,l=openBatchLedger(unresolved,approved,{clock:()=>clock});l.start({id:'Q03-B',runId:'uncertain-run'});reserve(l,'uncertain-run','unknown');l.sent('unknown');
  await check('重启保留已发及未决上界',()=>{l=openBatchLedger(unresolved,approved,{clock:()=>++clock});assert.equal(l.snapshot().requests.unknown.state,'sent');assert.equal(l.snapshot().runs['uncertain-run'].spend.micros,1100);assert.throws(()=>reserve(l,'uncertain-run','unknown'));assert.throws(()=>l.start({id:'Q03-B',runId:'new-run'}));l.closeRun('uncertain-run');assert.equal(l.snapshot().hardStop,'UNRECONCILED_RESERVATION');assert.throws(()=>l.start({id:'Q01-A',runId:'after'}))});
  const exact=dir();clock=1000;
  // 上限填满是合成预约试验，不是外发或额外被测格。
  for(const approval of [approved,remaining]){
   l=openBatchLedger(exact,approval,{clock:()=>clock});let batchRequests=0,batchTools=0,batchWall=0;
   for(const id of approval.ids){const spec=all.find(s=>s.id===id),cap=limits[spec.size],runId='cap-'+id;l.start({id,runId});
    await check(id+' 格工具上限',()=>{assert.equal(l.chargeTool(runId,cap.tools),cap.tools);assert.throws(()=>l.chargeTool(runId),{code:'LEDGER_CAP_EXCEEDED'})});
    for(let n=0;n<cap.requests;n++){const requestId=runId+'-'+n;reserve(l,runId,requestId);l.sent(requestId);l.settle(requestId,{inputTokens:1000,outputTokens:50})}
    clock+=cap.minutes*60000;l=openBatchLedger(exact,approval,{clock:()=>clock});await check(id+' 格请求/墙钟及重启',()=>{assert.throws(()=>reserve(l,runId,runId+'-overflow'),{code:'LEDGER_CAP_EXCEEDED'});assert.equal(l.snapshot().runs[runId].spend.requests,cap.requests);const closed=l.closeRun(runId);assert.equal(closed.spend.wallMs,cap.minutes*60000);assert.throws(()=>l.start({id,runId:'rerun-'+id}),{code:'LEDGER_RERUN_OR_INFLIGHT'})});batchRequests+=cap.requests;batchTools+=cap.tools;batchWall+=cap.minutes*60000
   }
   await check(approval.batch+' 批累计上限',()=>{assert.equal(batchRequests,limits[approval.batch].requests);assert.equal(batchTools,limits[approval.batch].tools);assert.equal(batchWall,limits[approval.batch].minutes*60000);const data=l.snapshot();const rs=Object.values(data.runs).filter(r=>r.batch===approval.batch);assert.equal(rs.reduce((n,r)=>n+r.spend.requests,0),batchRequests);assert.equal(rs.reduce((n,r)=>n+r.spend.tools,0),batchTools);assert.equal(rs.reduce((n,r)=>n+r.spend.wallMs,0),batchWall);assert.throws(()=>l.start({id:approval.ids[0],runId:'outside-cap-'+approval.batch}))});
  }
  const full=l.snapshot();await check('两批实际累计 552/1104/184 分钟及不可重置',()=>{const rows=Object.values(full.runs);assert.equal(rows.length,24);assert.equal(Object.keys(full.requests).length,limits.total.requests);for(const k of ['requests','tools','wallMs'])assert.equal(rows.reduce((n,r)=>n+r.spend[k],0),k==='wallMs'?limits.total.minutes*60000:limits.total[k]);assert.equal(rows.reduce((n,r)=>n+r.spend.micros,0),approved.totalMicros);assert.throws(()=>openBatchLedger(exact,{...remaining,totalMicros:approved.totalMicros+1}))});
  const time=dir();clock=1000;l=openBatchLedger(time,approved,{clock:()=>clock});l.start({id:'Q03-B',runId:'timed'});reserve(l,'timed','timed-send');clock+=240001;await check('预约后到实际发送时也不可超时',()=>{assert.throws(()=>l.sent('timed-send'),{code:'LEDGER_CAP_EXCEEDED'});assert.equal(l.snapshot().requests['timed-send'].state,'reserved');l.closeRun('timed');assert.ok(l.snapshot().hardStop)});
  // 同一物理驱动的合成运行；校准五格全部对账后才可用余批 T。最后一格故意缺 usage，必须终止，不作为成功。
  const real=dir(),ordered=[...approved.ids,'Q08-B','Q08-A','Q02-A','Q02-B'];let calibrationSnapshot=null;
  for(const id of ordered){const spec=all.find(s=>s.id===id),approval=spec.batch==='calibration'?approved:remaining,missing=id==='Q02-B';
   const attempt=await runCase(spec,{frozen:arms[spec.arm],hostRef,simulation:{directory:real,approval,...(missing?{missingUsageAt:0}:{})}}),e=attempt.evidence,g=grade(spec,e),v=exportReport(e,g),live=liveEvidenceProjection(e,g);runs.push({id,verify:v,live,error:e.error??null});
   await check(id+' 双出口实际合成计量',()=>{assert.equal(v.usage.externalRequests,0);assert.deepEqual(v.usage,live.usage);assert.ok(verifyProjectedSources(v)&&verifyProjectedSources(live),'实际来源账未闭合');assert.deepEqual(v.sourceLedger,live.sourceLedger);assert.deepEqual(v.milestones,live.milestones);assert.equal(v.accounting.mode,'simulation');assert.equal(v.accounting.spent.requests,v.usage.simulation.simulatedRequests);assert.equal(v.requestEvidence.filter(q=>q.simulatedSent).length,v.usage.simulation.simulatedRequests);assert.ok(v.requestEvidence.every(q=>!q.external&&!q.sent&&(!q.simulatedSent||q.source==='scripted-target')));if(missing){assert.equal(g.grade,null);assert.equal(g.ok,false);assert.equal(v.usage.simulation.usageComplete,false);assert.equal(v.usage.simulation.inputTokens,null);assert.ok(v.accounting.hardStop)}else{assert.equal(g.ok,true,JSON.stringify(g.violations));assert.equal(v.accounting.hardStop,null);assert.equal(v.accounting.spent.tools,v.usage.tools);const u=v.usage.simulation,n=u.simulatedRequests;assert.equal(u.inputTokens,n*100+n*(n-1)/2);assert.equal(u.outputTokens,n*12);assert.equal(u.cacheReadTokens,n*40);assert.equal(u.reasoningTokens,n*6);assert.equal(u.cacheWriteTokens,null);assert.equal(u.usageComplete,true)}});
   if(!missing&&e.accounting){await check(id+' 双出口同请求去重/冲突',()=>{const dup=structuredClone(e),r=dup.events.find(x=>x.simulatedSent);dup.events.push(structuredClone(r));assert.deepEqual(exportReport(dup,g).usage.simulation,v.usage.simulation);assert.deepEqual(liveEvidenceProjection(dup,g).usage.simulation,v.usage.simulation);assert.deepEqual(exportReport(dup,g).sourceLedger,v.sourceLedger);assert.deepEqual(liveEvidenceProjection(dup,g).sourceLedger,v.sourceLedger);dup.events.at(-1).usage.inputTokens++;assert.throws(()=>exportReport(dup,g));assert.throws(()=>liveEvidenceProjection(dup,g))})}
   if(v.sourceUsage['dispatch-prompt'].occurrences){await check(id+' 两出口错原派单来源冷拒绝',()=>{for(const good of [v,live]){const bad=structuredClone(good),c=bad.requestEvidence.flatMap(q=>q.blocks.flatMap(b=>b.components)).find(c=>c.category==='dispatch-prompt');c.origin.dispatch.promptSha256='0'.repeat(64);bad.sourceLedger=sourceLedger(bad.requestEvidence.filter(q=>q.simulatedSent),{basis:bad.sourceLedger.basis});bad.sourceUsage=bad.sourceLedger.buckets;assert.equal(verifyProjectedSources(bad),false)}})}
   if(id===approved.ids.at(-1))calibrationSnapshot=fs.readFileSync(real+'/reservations-v2.json');notify('Z7-'+id,checks.at(-1)?.ok===true)
  }
  // 专用机械探针另有独占模拟账，不计入 24 规划格或实际外发；T 使用已完成的纯合成校准快照供同一剩余批入口复验。
  for(const surface of ['N','T'])for(const n of [2,3,4]){
   const spec=all.find(s=>s.id===(surface==='N'?'Q01-B':'Q02-B')),directory=dir(),approval=surface==='N'?approved:remaining;
   if(surface==='T'){assert.ok(calibrationSnapshot);fs.writeFileSync(directory+'/reservations-v2.json',calibrationSnapshot,{flag:'wx',mode:0o600})}
   const run=await runCase(spec,{frozen:arms.B,hostRef,probe:'correction-'+n,simulation:{directory,approval}}),e=run.evidence,g=correctionGrade(spec,e),expected=n===4?'failed':'corrected_multi',status=e.runStatus;
   const result={...g,runStatus:status,ok:g.grade!=='failed',violations:g.errorOrigins,usage:e.usage},v=exportReport(e,result),live=liveEvidenceProjection(e,result),proven=validCorrectionStop(spec,e),calls=e.events.filter(x=>x.kind==='tool/result'&&x.source==='scripted-target'&&x.command==='roles'),unchanged=digest(e.checkpoints.baseline)===digest(e.terminal);
   correctionProbes.push({surface,n,expected,verify:v,live,validStop:proven,unchanged,actualCalls:calls.length,actualRejected:calls.filter(x=>x.result?.ok===false).length,error:e.error??null});
   await check(surface+' 连续 '+n+' 次与即时上限双出口',()=>{assert.ok(run.ok&&observedRequests(e,spec)&&unchanged);assert.equal(g.grade,expected);assert.equal(g.twCorrections,Math.min(n,3));assert.equal(calls.length,n===4?4:n+1);assert.equal(calls.filter(x=>x.result?.ok===false).length,n);assert.equal(v.usage.externalRequests,0);assert.equal(v.accounting.spent.tools,calls.length);assert.deepEqual(v.sourceLedger,live.sourceLedger);assert.ok(verifyProjectedSources(v)&&verifyProjectedSources(live));if(n===4){assert.ok(proven);assert.equal(e.stopReason,'TW_CORRECTION_LIMIT');assert.equal(v.accounting.hardStop,'TW_CORRECTION_LIMIT');assert.equal(v.businessEvidence.correctionStop.length,1);assert.equal(v.businessEvidence.correctionStop[0].attempts,3);assert.equal(grade(spec,e).grade,'failed')}else{assert.equal(proven,false);assert.equal(new Set(g.correctionEvidence.map(x=>x.attemptRoot)).size,n);assert.equal(new Set(g.correctionEvidence.map(x=>x.closedBy)).size,1);assert.ok(g.correctionEvidence.every(x=>x.closedBy));assert.equal(v.accounting.hardStop,null)}});notify('Z7-correction-'+surface+'-'+n,checks.at(-1)?.ok===true)
  }
  let summary,liveSummary;await check('两实际出口同配对、单边缺 usage 不进成功成本',()=>{summary=summarize(runs.map(r=>r.verify),{simulation:true});liveSummary=summarize(runs.map(r=>r.live),{simulation:true});assert.deepEqual(summary,liveSummary);assert.equal(summary.planned,24);assert.equal(summary.eligiblePairs,3);const q=summary.pairs.find(r=>r.id==='Q02');assert.equal(q.eligible,false);assert.equal(q.outcome,'A-only-success');assert.equal(q.IB,null);assert.equal(summary.allAttempts.B.inputTokens,null);assert.equal(summarize(runs.map(r=>r.verify)).eligiblePairs,0)});
  await check('实际缺 usage 后持久停账',()=>{const l=openBatchLedger(real,remaining),d=l.snapshot();assert.ok(d.hardStop);assert.throws(()=>l.start({id:'V01-B',runId:'later'}));assert.equal(Object.values(d.requests).filter(q=>q.state==='unknown').length,1)});
  return {ok:checks.every(c=>c.ok),tests:checks.length,checks,runs,correctionProbes,summary,liveSummary,hardCaps:{requests:limits.total.requests,tools:limits.total.tools,wallMinutes:limits.total.minutes,syntheticUpperMicros:approved.totalMicros},externalRequests:0}
 }finally{own.remove()}
}
