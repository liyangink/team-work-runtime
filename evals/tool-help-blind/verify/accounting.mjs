// 本模块只用合成响应；同一 runCase 执行实际宿主/CLI，真实服务不打开。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {ownedRoot,sha,hashes} from '../core/physical.mjs'
import {listCases,caseDigest,selection,limits} from '../cases/index.mjs'
import {openBatchLedger,approvalDigest,validateBatchApproval} from '../core/budget.mjs'
import {runCase} from '../core/driver.mjs'
import {grade} from '../judge/evidence.mjs'
import {correctionGrade,validCorrectionStop} from '../judge/scorer.mjs'
import {observedRequests} from '../core/live-proof.mjs'
import {verifyProjectedSources,sourceLedger} from './request-proof.mjs'
import {exportReport,liveEvidenceProjection,summarize,usageByRequest} from '../judge/report.mjs'
import {runLiveBatch,requestedApproval,resultDirectory,prepareRemaining,projectRequestReservations} from '../live/batch.mjs'
import {TARGET} from '../core/targets.mjs'
const digest=x=>sha(JSON.stringify(x));
const all=listCases(),target={route:'fixture-probe',model:'glm-5.3-flash',effort:'high'};
export function simulationApproval(batch,{totalMicros=607200,model=target.model}={}){const a={version:1,mode:'simulation',batch,caseDigest,ids:selection[batch],decisionRef:'synthetic-zero-connection',target:{...target,model},proof:{reference:'synthetic-fixed-bound',maxInputTokens:1000,maxOutputTokens:50,maxMicrosPerInputToken:1,maxMicrosPerOutputToken:2},batchMicros:1100*limits[batch].requests,totalMicros};a.digest=approvalDigest(a);return a}
const reserve=(ledger,runId,requestId)=>ledger.reserve({runId,requestId,route:target.route,wireDigest:'a'.repeat(64),inputBound:1000,outputBound:50});
// 仅在独占合成目录验证真实批次的磁盘合同：五格原来源取自刚跑的零连接实际宿主/CLI。
// 网络标记和无金额上限的预约账只是影子文件的测试输入；不送真实请求、不改原合成核验、不导出为实测结果。
export function exerciseRemainingEvidence({repoRoot,arms,attempts,liveTarget=TARGET,calibrationAttempt}){
 const base=path.join(repoRoot,'evals/tool-help-blind/results-v2'),approved=requestedApproval('calibration','intake-123456',liveTarget),remaining=requestedApproval('remaining','dec-654321',liveTarget),offlineProof={implementationDigest:'a'.repeat(64),host:{digest:'b'.repeat(64)},frozen:Object.fromEntries(Object.entries(arms).map(([arm,f])=>[arm,f.manifest]))};
 for(const name of ['calib','full','glm53']){fs.mkdirSync(path.join(base,name),{recursive:true});fs.writeFileSync(path.join(base,name,'sentinel'),'历史原字节',{flag:'wx'})}
 const first=resultDirectory(repoRoot,'calibration',liveTarget);let firstEvidence=null;
 if(calibrationAttempt){
  // 另设一份已停止的首跑影子账；不把失败格移进重跑的成绩或余批预约。
  const firstApproval=requestedApproval('calibration','intake-111111',liveTarget),old=openBatchLedger(first,firstApproval,{clock:()=>1000}),runId='synthetic-first',requestId='synthetic-first-request';
  old.start({id:selection.calibration[0],runId});old.reserve({runId,requestId,route:firstApproval.target.route,wireDigest:'a'.repeat(64),inputBound:null,outputBound:null});old.sent(requestId);old.settle(requestId,{inputTokens:100,outputTokens:12});old.closeRun(runId);old.stop('CONTENT_STRUCTURE_COVERAGE_LIMIT');
  fs.writeFileSync(path.join(first,'summary.json'),JSON.stringify({schemaVersion:2,trialVersion:'slim/1',batch:'calibration',mode:'live',completed:false,approval:firstApproval,stop:'CONTENT_STRUCTURE_COVERAGE_LIMIT'}),{flag:'wx'});
  fs.writeFileSync(path.join(first,'blocked-diagnostic.md'),'合成首跑停止诊断',{flag:'wx'});firstEvidence=hashes(first);
 }
 const directory=calibrationAttempt?resultDirectory(repoRoot,'calibration',liveTarget,calibrationAttempt):first,full=path.join(base,'slim',liveTarget.model,'full'),checks=[],cells=[],files=[],rows=[];let clock=1000;const ledger=openBatchLedger(directory,approved,{clock:()=>clock});
 const firstUnchanged=()=>{if(firstEvidence)assert.deepEqual(hashes(first,Object.keys(firstEvidence)),firstEvidence,'首跑现场及预约账零写')};
 assert.deepEqual(attempts.map(x=>x.e.id),selection.calibration);
 for(const {e,g} of attempts){
  assert.equal(e.mode,'offline');assert.equal(e.usage.externalRequests,0);assert.equal(e.accounting.mode,'simulation');assert.equal(e.target.model,liveTarget.model);assert.ok(g.ok&&verifyProjectedSources(liveEvidenceProjection(e,g)));
  // 在独占测试数据里镜像真实成功文件的字段；实际文本、工具来源、wire、usage、原报告版本来自生产零连接投影。
  const shadow=structuredClone(e),n=shadow.responseLedger.length;assert.ok(n>0&&shadow.responseLedger.every(q=>q.state==='settled'&&q.wireAudit.ok));shadow.mode='live';shadow.accountingMode='live';shadow.target={...liveTarget};
  for(const event of shadow.events){if(event.source==='scripted-target')event.source='model';if(event.rootSource==='scripted-target')event.rootSource='model';if(event.kind==='request'&&event.simulatedSent===true){event.simulatedSent=false;event.sent=true;event.external=true}}
  ledger.start({id:shadow.id,runId:shadow.runId});ledger.chargeTool(shadow.runId,e.accounting.run.spend.tools);
  for(const res of shadow.responseLedger){ledger.reserve({runId:shadow.runId,requestId:res.requestId,route:approved.target.route,wireDigest:res.bodySha256,inputBound:null,outputBound:null});ledger.sent(res.requestId);ledger.settle(res.requestId,res.usage)}
  clock+=e.accounting.run.spend.wallMs;const run=ledger.closeRun(shadow.runId),account=ledger.snapshot();shadow.accounting={mode:'live',unboundedMonetary:true,monetaryCap:null,run,requests:Object.values(account.requests).filter(q=>q.runId===shadow.runId),hardStop:account.hardStop,approvalDigest:approved.digest};shadow.egress={authorized:n,accepted:n,denied:0,connectError:0};shadow.usage.externalRequests=n;shadow.sealed.traceDigest=digest(shadow.events);
  const row=liveEvidenceProjection(shadow,g);row.sourceProof=verifyProjectedSources(row);assert.ok(row.sourceProof);row.requestReservations=projectRequestReservations(shadow.responseLedger);
  const name=row.caseId+'-'+row.runId+'.json',bytes=Buffer.from(JSON.stringify(row)+'\n');fs.writeFileSync(path.join(directory,name),bytes,{flag:'wx'});cells.push({name,row,bytes});files.push({name,sha256:sha(bytes)});rows.push(Object.fromEntries(['caseId','arm','runId','runStatus','grade','ok','reason','usage','corrections','diagnostics','sourceProof'].map(k=>[k,row[k]])));
 }
 const ledgerFile=path.join(directory,'reservations-v2.json'),ledgerBytes=fs.readFileSync(ledgerFile),summaryFile=path.join(directory,'summary.json'),summary={schemaVersion:2,trialVersion:'slim/1',mode:'live',batch:'calibration',...(calibrationAttempt?{calibrationAttempt}:{}),completed:true,stop:null,caseDigest,approval:approved,offlineProof,rows,files,notStarted:[],ledgerSha256:sha(ledgerBytes)},writeSummary=value=>{const bytes=Buffer.from(JSON.stringify(value)+'\n');fs.writeFileSync(summaryFile,bytes);return {userReleaseRef:remaining.decisionRef,summarySha256:sha(bytes)}};
 const release=writeSummary(summary),options={repoRoot,approval:remaining,release,offlineProof,calibrationAttempt},code='CALIBRATION_CELL_EVIDENCE_UNRESOLVED';
 function rejected(label,change=()=>{},errorCode=code){
  const altered=structuredClone(summary);try{const overrides=change(altered)??{},request={...options,release:writeSummary(altered),...overrides},before=hashes(directory);assert.throws(()=>prepareRemaining(request),{code:errorCode},label);assert.deepEqual(hashes(directory),before,label+' 不能改原五格与账');assert.equal(fs.existsSync(full),false,label+' 不能创建余批');firstUnchanged();checks.push({label,ok:true})}finally{for(const cell of cells)fs.writeFileSync(path.join(directory,cell.name),cell.bytes);fs.writeFileSync(ledgerFile,ledgerBytes);writeSummary(summary)}
 }
 const replaceRow=(s,i,row)=>{const bytes=Buffer.from(JSON.stringify(row)+'\n');fs.writeFileSync(path.join(directory,cells[i].name),bytes);s.files[i].sha256=sha(bytes)};
 assert.throws(()=>resultDirectory(repoRoot,'calibration',liveTarget),{code:'LIVE_BATCH_ALREADY_STARTED'});
 if(calibrationAttempt){
  assert.throws(()=>resultDirectory(repoRoot,'calibration',liveTarget,calibrationAttempt),{code:'LIVE_BATCH_ALREADY_STARTED'});
  rejected('省略重试目录不得回落承接首份失败账',()=>({calibrationAttempt:undefined}),'CALIBRATION_NOT_RECONCILED');
  rejected('重试摘要身份必须匹配明确选择',s=>{delete s.calibrationAttempt},'CALIBRATION_NOT_RECONCILED');
 }
 rejected('缺独立人答',()=>({release:null}),'FULL_USER_RELEASE_REQUIRED');
 rejected('异候选',()=>({offlineProof:{...offlineProof,frozen:{}}}),'CALIBRATION_NOT_RECONCILED');
 rejected('复用旧批准',()=>({approval:requestedApproval('remaining',approved.decisionRef,liveTarget),release:{...release,userReleaseRef:approved.decisionRef}}),'CALIBRATION_NOT_RECONCILED');
 rejected('失败格不能续批',s=>{s.rows[0].ok=false},'CALIBRATION_NOT_RECONCILED');
 rejected('仅有成功摘要无文件清单',s=>{delete s.files});
 rejected('缺一条唯一文件登记',s=>{s.files.pop()});
 rejected('重复/错名文件登记',s=>{s.files[1]={...s.files[0]}});
 rejected('跨目录文件名不读取',s=>{s.files[0].name='../'+s.files[0].name});
 rejected('文件登记在场但原实体丢失',()=>{const file=path.join(directory,cells[0].name);assert.equal(fs.realpathSync(file),file);fs.unlinkSync(file)});
 rejected('已有批准摘要下替换原实体',()=>{fs.writeFileSync(path.join(directory,cells[0].name),cells[1].bytes)});
 rejected('重新登记替代摘要也不接错格/错运行',s=>{replaceRow(s,0,cells[1].row)});
 rejected('单格身份或当前版本错',s=>{replaceRow(s,0,{...cells[0].row,caseVersion:'historical'})});
 rejected('单格实际发行摘要不符',s=>{replaceRow(s,0,{...cells[0].row,packageDigest:'0'.repeat(64)})});
 rejected('摘要与单格真实用量不符',s=>{s.rows[0].usage.inputTokens++});
 rejected('sourceProof 声称成功但实际来源破损',s=>{const row=structuredClone(cells[0].row);row.requestEvidence[0].auditProof.ok=false;assert.equal(verifyProjectedSources(row),false);replaceRow(s,0,row)});
 rejected('原逐笔预约与已审 wire 错配，即使来源仍通过',s=>{const row=structuredClone(cells[0].row);row.requestReservations[0].wireSha256='0'.repeat(64);assert.ok(verifyProjectedSources(row));replaceRow(s,0,row)});
 rejected('原逐笔结算用量被改',s=>{const row=structuredClone(cells[0].row);row.accounting.reservations[0].usage.inputTokens++;replaceRow(s,0,row)});
 rejected('原账 runId 不对应实际格',s=>{const account=JSON.parse(ledgerBytes),q=Object.values(account.requests)[0];q.runId=rows[1].runId;const bytes=Buffer.from(JSON.stringify(account)+'\n');fs.writeFileSync(ledgerFile,bytes);s.ledgerSha256=sha(bytes)});
 const before=hashes(directory),prepared=prepareRemaining(options);assert.equal(prepared.directory,full);assert.deepEqual(prepared.prior,rows);assert.equal(prepared.calibrationRelease.calibrationAttempt,calibrationAttempt);assert.deepEqual(fs.readFileSync(path.join(full,'reservations-v2.json')),ledgerBytes);firstUnchanged();assert.deepEqual(hashes(directory),before);assert.throws(()=>prepareRemaining(options),{code:'LIVE_BATCH_ALREADY_STARTED'});
 const joined=openBatchLedger(full,remaining).snapshot();assert.equal(Object.keys(joined.runs).length,5);assert.equal(Object.keys(joined.requests).length,rows.reduce((n,r)=>n+r.usage.externalRequests,0));assert.deepEqual(fs.readFileSync(ledgerFile),ledgerBytes);for(const name of ['calib','full','glm53'])assert.equal(fs.readFileSync(path.join(base,name,'sentinel'),'utf8'),'历史原字节');
 firstUnchanged();checks.push({label:'五格实体、原逐笔账和冷验来源齐全才独占承接，原证据不写',ok:true});return {ok:true,cells:cells.length,checks,synthetic:true,externalRequests:0,...(calibrationAttempt?{calibrationAttempt,firstEvidenceUnchanged:true}:{})};
}
export async function offlineAccounting({arms,hostRef,liveTarget,notify=()=>{}}){
 const own=ownedRoot(fs.realpathSync(os.tmpdir()),'blind-ledger-');const checks=[],runs=[],calibration=[],correctionProbes=[],check=async(label,fn)=>{try{await fn();checks.push({label,ok:true})}catch(err){checks.push({label,ok:false,code:err.code??'ASSERTION',detail:String(err.message).slice(0,190)})}};const dir=()=>fs.mkdtempSync(own.root+'/account-');
 try{
  const approved=simulationApproval('calibration',{model:liveTarget?.model}),remaining=simulationApproval('remaining',{model:liveTarget?.model});
  await check('未授权/超额实际 live 入口在认证前停',async()=>{await assert.rejects(()=>runLiveBatch({batch:'calibration'}));await assert.rejects(()=>runLiveBatch({batch:'calibration',approval:{...approved,batchMicros:1}}));await assert.rejects(()=>runLiveBatch({batch:'calibration',approval:approved}),{code:'LIVE_USER_GATE_REQUIRED'});assert.throws(()=>validateBatchApproval({...approved,ids:approved.ids.slice(1)}))});
  const unresolved=dir();let clock=1000,l=openBatchLedger(unresolved,approved,{clock:()=>clock});l.start({id:'Q05-B',runId:'uncertain-run'});reserve(l,'uncertain-run','unknown');l.sent('unknown');
  await check('重启保留已发及未决上界',()=>{l=openBatchLedger(unresolved,approved,{clock:()=>++clock});assert.equal(l.snapshot().requests.unknown.state,'sent');assert.equal(l.snapshot().runs['uncertain-run'].spend.micros,1100);assert.throws(()=>reserve(l,'uncertain-run','unknown'));assert.throws(()=>l.start({id:'Q05-B',runId:'new-run'}));l.closeRun('uncertain-run');assert.equal(l.snapshot().hardStop,'UNRECONCILED_RESERVATION');assert.throws(()=>l.start({id:'Q01-B',runId:'after'}))});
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
  const full=l.snapshot();await check('两批实际累计 552/1104/272 分钟及不可重置',()=>{const rows=Object.values(full.runs);assert.equal(rows.length,24);assert.equal(Object.keys(full.requests).length,limits.total.requests);for(const k of ['requests','tools','wallMs'])assert.equal(rows.reduce((n,r)=>n+r.spend[k],0),k==='wallMs'?limits.total.minutes*60000:limits.total[k]);assert.equal(rows.reduce((n,r)=>n+r.spend.micros,0),approved.totalMicros);assert.throws(()=>openBatchLedger(exact,{...remaining,totalMicros:approved.totalMicros+1}))});
  const time=dir();clock=1000;l=openBatchLedger(time,approved,{clock:()=>clock});l.start({id:'Q02-B',runId:'timed'});reserve(l,'timed','timed-send');clock+=240001;await check('预约后到实际发送时也不可超时',()=>{assert.throws(()=>l.sent('timed-send'),{code:'LEDGER_CAP_EXCEEDED'});assert.equal(l.snapshot().requests['timed-send'].state,'reserved');l.closeRun('timed');assert.ok(l.snapshot().hardStop)});
  for(const [name,fullMs] of [['S',240000],['L',1200000]]){const d=dir(),id=name==='S'?'Q02-B':'Q06-B';let now=2000;const a=openBatchLedger(d,approved,{clock:()=>now});a.start({id,runId:'boundary'});now+=fullMs-1;reserve(a,'boundary','last');a.sent('last');a.settle('last',{inputTokens:100,outputTokens:12});now++;await check(name+' 精确墙钟边界发送和预约都不再准入',()=>{assert.throws(()=>reserve(a,'boundary','late'),{code:'LEDGER_CAP_EXCEEDED'});assert.throws(()=>a.chargeTool('boundary'),{code:'LEDGER_CAP_EXCEEDED'});assert.equal(a.closeRun('boundary').spend.wallMs,fullMs)});const b=openBatchLedger(dir(),approved,{clock:()=>now});b.start({id,runId:'pre-send'});now+=fullMs-1;reserve(b,'pre-send','reserved');now++;await check(name+' 已预约但到墙钟即拒实际发送并保留占额',()=>{assert.throws(()=>b.sent('reserved'),{code:'LEDGER_CAP_EXCEEDED'});assert.equal(b.snapshot().requests.reserved.state,'reserved');b.closeRun('pre-send');assert.ok(b.snapshot().hardStop)})}
  // 同一物理驱动的合成运行；校准五格全部对账后才可用余批 T。最后一格故意缺 usage，必须终止，不作为成功。
  const real=dir(),ordered=[...approved.ids,'Q01-A','Q05-A','Q08-B','Q08-A','Q02-A','Q03-A','Q03-B'];
  for(const id of ordered){const spec=all.find(s=>s.id===id),approval=spec.batch==='calibration'?approved:remaining,missing=id==='Q03-B';
   const attempt=await runCase(spec,{frozen:arms[spec.arm],hostRef,simulation:{directory:real,approval,...(missing?{missingUsageAt:0}:{})}}),e=attempt.evidence,g=grade(spec,e),v=exportReport(e,g),live=liveEvidenceProjection(e,g);runs.push({id,verify:v,live,error:e.error??null});if(spec.batch==='calibration')calibration.push({e,g});
   await check(id+' 双出口实际合成计量',()=>{assert.equal(v.usage.externalRequests,0);assert.deepEqual(v.usage,live.usage);assert.ok(verifyProjectedSources(v)&&verifyProjectedSources(live),'实际来源账未闭合');assert.deepEqual(v.sourceLedger,live.sourceLedger);assert.deepEqual(v.milestones,live.milestones);assert.equal(v.accounting.mode,'simulation');assert.equal(v.accounting.spent.requests,v.usage.simulation.simulatedRequests);assert.equal(v.requestEvidence.filter(q=>q.simulatedSent).length,v.usage.simulation.simulatedRequests);assert.ok(v.requestEvidence.every(q=>!q.external&&!q.sent&&(!q.simulatedSent||q.source==='scripted-target')));if(missing){assert.equal(g.grade,null);assert.equal(g.ok,false);assert.equal(v.usage.simulation.usageComplete,false);assert.equal(v.usage.simulation.inputTokens,null);assert.ok(v.accounting.hardStop)}else{assert.equal(g.ok,true,JSON.stringify(g.violations));assert.equal(v.accounting.hardStop,null);assert.equal(v.accounting.spent.tools,v.usage.tools);const u=v.usage.simulation,n=u.simulatedRequests;assert.equal(u.inputTokens,n*100+n*(n-1)/2);assert.equal(u.outputTokens,n*12);assert.equal(u.cacheReadTokens,n*40);assert.equal(u.reasoningTokens,n*6);assert.equal(u.cacheWriteTokens,null);assert.equal(u.usageComplete,true)}});
   if(!missing&&e.accounting){await check(id+' 双出口同请求去重/冲突',()=>{const dup=structuredClone(e),r=dup.events.find(x=>x.simulatedSent);dup.events.push(structuredClone(r));assert.deepEqual(exportReport(dup,g).usage.simulation,v.usage.simulation);assert.deepEqual(liveEvidenceProjection(dup,g).usage.simulation,v.usage.simulation);assert.deepEqual(exportReport(dup,g).sourceLedger,v.sourceLedger);assert.deepEqual(liveEvidenceProjection(dup,g).sourceLedger,v.sourceLedger);dup.events.at(-1).usage.inputTokens++;assert.throws(()=>exportReport(dup,g));assert.throws(()=>liveEvidenceProjection(dup,g))})}
   if(v.sourceUsage['dispatch-prompt'].occurrences){await check(id+' 两出口错原派单来源冷拒绝',()=>{for(const good of [v,live]){const bad=structuredClone(good),c=bad.requestEvidence.flatMap(q=>q.blocks.flatMap(b=>b.components)).find(c=>c.category==='dispatch-prompt');c.origin.dispatch.promptSha256='0'.repeat(64);bad.sourceLedger=sourceLedger(bad.requestEvidence.filter(q=>q.simulatedSent),{basis:bad.sourceLedger.basis});bad.sourceUsage=bad.sourceLedger.buckets;assert.equal(verifyProjectedSources(bad),false)}})}
    notify('Z7-'+id,checks.at(-1)?.ok===true)
  }
  let remainingEvidence=null;await check('余批冷核原五格文件、来源与逐笔结算才准独占承接',()=>{remainingEvidence=exerciseRemainingEvidence({repoRoot:dir(),arms,attempts:calibration,liveTarget:liveTarget??TARGET});assert.equal(remainingEvidence.ok,true);assert.equal(remainingEvidence.externalRequests,0)});
   let calibrationRetryEvidence=null;await check('独占校准重试只承接选定原件，首份失败现场与账零写',()=>{calibrationRetryEvidence=exerciseRemainingEvidence({repoRoot:dir(),arms,attempts:calibration,liveTarget:liveTarget??TARGET,calibrationAttempt:'batch-2'});assert.equal(calibrationRetryEvidence.ok,true);assert.equal(calibrationRetryEvidence.externalRequests,0);assert.equal(calibrationRetryEvidence.firstEvidenceUnchanged,true)});
  // 专用机械探针另有独占模拟账，不计入 24 规划格或实际外发；T 使用已完成的纯合成校准快照供同一剩余批入口复验。
  for(const surface of ['N','T'])for(const n of [2,3,4]){
   const spec=all.find(s=>s.id===(surface==='N'?'Q01-B':'Q02-B')),directory=dir(),approval=approved;
   const run=await runCase(spec,{frozen:arms.B,hostRef,probe:'correction-'+n,simulation:{directory,approval}}),e=run.evidence,g=correctionGrade(spec,e),expected=n===4?'failed':'corrected_multi',status=e.runStatus;
   const result={...g,runStatus:status,ok:g.grade!=='failed',violations:g.errorOrigins,usage:e.usage},v=exportReport(e,result),live=liveEvidenceProjection(e,result),proven=validCorrectionStop(spec,e),calls=e.events.filter(x=>x.kind==='tool/result'&&x.source==='scripted-target'&&x.command==='roles'),unchanged=digest(e.checkpoints.baseline)===digest(e.terminal);
   correctionProbes.push({surface,n,expected,verify:v,live,validStop:proven,unchanged,actualCalls:calls.length,actualRejected:calls.filter(x=>x.result?.ok===false).length,error:e.error??null});
   await check(surface+' 连续 '+n+' 次与即时上限双出口',()=>{assert.ok(run.ok&&observedRequests(e,spec)&&unchanged);assert.equal(g.grade,expected);assert.equal(g.twCorrections,Math.min(n,3));assert.equal(calls.length,n===4?4:n+1);assert.equal(calls.filter(x=>x.result?.ok===false).length,n);assert.equal(v.usage.externalRequests,0);assert.equal(v.accounting.spent.tools,calls.length);assert.deepEqual(v.sourceLedger,live.sourceLedger);assert.ok(verifyProjectedSources(v)&&verifyProjectedSources(live));if(n===4){assert.ok(proven);assert.equal(e.stopReason,'TW_CORRECTION_LIMIT');assert.equal(v.accounting.hardStop,'TW_CORRECTION_LIMIT');assert.equal(v.businessEvidence.correctionStop.length,1);assert.equal(v.businessEvidence.correctionStop[0].attempts,3);assert.equal(grade(spec,e).grade,'failed')}else{assert.equal(proven,false);assert.equal(new Set(g.correctionEvidence.map(x=>x.attemptRoot)).size,n);assert.equal(new Set(g.correctionEvidence.map(x=>x.closedBy)).size,1);assert.ok(g.correctionEvidence.every(x=>x.closedBy));assert.equal(v.accounting.hardStop,null)}});notify('Z7-correction-'+surface+'-'+n,checks.at(-1)?.ok===true)
  }
  let summary,liveSummary;await check('两实际出口同配对、单边缺 usage 不进成功成本',()=>{summary=summarize(runs.map(r=>r.verify),{simulation:true});liveSummary=summarize(runs.map(r=>r.live),{simulation:true});assert.deepEqual(summary,liveSummary);assert.equal(summary.planned,24);assert.equal(summary.eligiblePairs,4);const q=summary.pairs.find(r=>r.id==='Q03');assert.equal(q.eligible,false);assert.equal(q.outcome,'A-only-success');assert.equal(q.IB,null);assert.equal(summary.allAttempts.B.inputTokens,null);assert.equal(summarize(runs.map(r=>r.verify)).eligiblePairs,0)});
  await check('实际缺 usage 后持久停账',()=>{const l=openBatchLedger(real,remaining),d=l.snapshot();assert.ok(d.hardStop);assert.throws(()=>l.start({id:'V01-B',runId:'later'}));assert.equal(Object.values(d.requests).filter(q=>q.state==='unknown').length,1)});
  return {ok:checks.every(c=>c.ok),tests:checks.length,checks,runs,remainingEvidence,calibrationRetryEvidence,correctionProbes,summary,liveSummary,hardCaps:{requests:limits.total.requests,tools:limits.total.tools,wallMinutes:limits.total.minutes,syntheticUpperMicros:approved.totalMicros},externalRequests:0}
 }finally{own.remove()}
}
