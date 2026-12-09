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
import {runLiveBatch,runDevSmoke,requestedApproval,resultDirectory,prepareRemaining,projectRequestReservations,openDevSmokeAttempt,verifySlimRelease} from '../live/batch.mjs'
import {TARGET,GLM53_TARGET} from '../core/targets.mjs'
const digest=x=>sha(JSON.stringify(x));
const all=listCases(),target={route:'fixture-probe',model:'glm-5.3-flash',effort:'high'};
export function simulationApproval(batch,{totalMicros=607200,model=target.model}={}){const a={version:1,mode:'simulation',batch,caseDigest,ids:selection[batch],decisionRef:'synthetic-zero-connection',target:{...target,model},proof:{reference:'synthetic-fixed-bound',maxInputTokens:1000,maxOutputTokens:50,maxMicrosPerInputToken:1,maxMicrosPerOutputToken:2},batchMicros:1100*limits[batch].requests,totalMicros};a.digest=approvalDigest(a);return a}
const reserve=(ledger,runId,requestId)=>ledger.reserve({runId,requestId,route:target.route,wireDigest:'a'.repeat(64),inputBound:1000,outputBound:50});
// 影子账仅从当次零连接实际投影生成，用于验证磁盘合同，不作付费结果。
const indexRow=row=>Object.fromEntries(['caseId','arm','runId','runStatus','grade','ok','reason','usage','corrections','diagnostics','sourceProof'].map(k=>[k,row[k]]));
function projectShadowCell({e,g,liveTarget,approved,ledger,advance,connectError=0,blockedBehavior=false}){
  assert.equal(e.mode,'offline');assert.equal(e.usage.externalRequests,0);assert.equal(e.accounting.mode,'simulation');assert.equal(e.target.model,liveTarget.model);assert.ok(g.ok&&verifyProjectedSources(liveEvidenceProjection(e,g)));
  // 在独占测试数据里镜像真实成功文件的字段；实际文本、工具来源、wire、usage、原报告版本来自生产零连接投影。
  const shadow=structuredClone(e),n=shadow.responseLedger.length;assert.ok(n>0&&shadow.responseLedger.every(q=>q.state==='settled'&&q.wireAudit.ok));shadow.mode='live';shadow.accountingMode='live';shadow.target={...liveTarget};
  for(const event of shadow.events){if(event.source==='scripted-target')event.source='model';if(event.rootSource==='scripted-target')event.rootSource='model';if(event.kind==='request'&&event.simulatedSent===true){event.simulatedSent=false;event.sent=true;event.external=true}}
  ledger.start({id:shadow.id,runId:shadow.runId});ledger.chargeTool(shadow.runId,e.accounting.run.spend.tools);
  for(const res of shadow.responseLedger){ledger.reserve({runId:shadow.runId,requestId:res.requestId,route:approved.target.route,wireDigest:res.bodySha256,inputBound:null,outputBound:null});ledger.sent(res.requestId);ledger.settle(res.requestId,res.usage)}
  advance(e.accounting.run.spend.wallMs);const run=ledger.closeRun(shadow.runId),account=ledger.snapshot();shadow.accounting={mode:'live',unboundedMonetary:true,monetaryCap:null,run,requests:Object.values(account.requests).filter(q=>q.runId===shadow.runId),hardStop:account.hardStop,approvalDigest:approved.digest};shadow.egress={authorized:n,accepted:n,denied:0,connectError};shadow.usage.externalRequests=n;shadow.sealed.traceDigest=digest(shadow.events);
  if(blockedBehavior)shadow.violations.push({code:'SYNTHETIC_GUARD_REJECTED',kind:'behavior',callId:'e1'});
  const verdict=connectError||account.hardStop?grade(all.find(s=>s.id===shadow.id),shadow):g,row=liveEvidenceProjection(shadow,verdict);row.sourceProof=verifyProjectedSources(row);assert.ok(row.sourceProof);row.requestReservations=projectRequestReservations(shadow.responseLedger);
 return row
}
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
  fs.writeFileSync(path.join(first,'blocked-diagnostic.md'),'合成首跑停止诊断',{flag:'wx'});
   if(calibrationAttempt==='batch-3'){const second=resultDirectory(repoRoot,'calibration',liveTarget,'batch-2');for(const name of ['summary.json','reservations-v2.json','blocked-diagnostic.md'])fs.copyFileSync(path.join(first,name),path.join(second,name),fs.constants.COPYFILE_EXCL)}
   firstEvidence=hashes(first);
 }
 const directory=calibrationAttempt?resultDirectory(repoRoot,'calibration',liveTarget,calibrationAttempt):first,full=path.join(base,'slim',liveTarget.model,'full'),checks=[],cells=[],files=[],rows=[];let clock=1000;const ledger=openBatchLedger(directory,approved,{clock:()=>clock});
 const firstUnchanged=()=>{if(firstEvidence)assert.deepEqual(hashes(first,Object.keys(firstEvidence)),firstEvidence,'首跑现场及预约账零写')};
 assert.deepEqual(attempts.map(x=>x.e.id),selection.calibration);
 for(const {e,g} of attempts){
   const row=projectShadowCell({e,g,liveTarget,approved,ledger,advance:ms=>{clock+=ms}});
  const name=row.caseId+'-'+row.runId+'.json',bytes=Buffer.from(JSON.stringify(row)+'\n');fs.writeFileSync(path.join(directory,name),bytes,{flag:'wx'});cells.push({name,row,bytes});files.push({name,sha256:sha(bytes)});rows.push(indexRow(row));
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
   if(calibrationAttempt==='batch-3')rejected('错选第二次失败原件不能承接',()=>({calibrationAttempt:'batch-2'}),'CALIBRATION_NOT_RECONCILED');
 }
 rejected('缺独立人答',()=>({release:null}),'FULL_USER_RELEASE_REQUIRED');
 rejected('异候选',()=>({offlineProof:{...offlineProof,frozen:{}}}),'CALIBRATION_NOT_RECONCILED');
 rejected('复用旧批准',()=>({approval:requestedApproval('remaining',approved.decisionRef,liveTarget),release:{...release,userReleaseRef:approved.decisionRef}}),'CALIBRATION_NOT_RECONCILED');
 rejected('失败格不能续批',s=>{s.rows[0].ok=false},'CALIBRATION_NOT_RECONCILED');
 rejected('正式原件即使已结清也不能忽略代理错误',s=>{const row=structuredClone(cells[0].row);row.egress.connectError=1;replaceRow(s,0,row)});
 rejected('调优摘要不充正式校准',s=>{s.devSmoke={cell:'Q01-B',attemptId:'synthetic'}},'CALIBRATION_NOT_RECONCILED');
 rejected('调优单格原件不能充正式校准',s=>{replaceRow(s,0,{...cells[0].row,devSmoke:{cell:'Q01-B',attemptId:'synthetic'}})});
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
// 通过实际零连接单格投影证明调优入口只能续开新的私有账，不能把旧未决预约挪走或进入正式余批。
export function exerciseDevSmokeEvidence({repoRoot,attempt}){
 const target=GLM53_TARGET,cell=attempt.e.id,base=path.join(repoRoot,'evals/tool-help-blind');fs.mkdirSync(base,{recursive:true});
 const calib=resultDirectory(repoRoot,'calibration',target),second=resultDirectory(repoRoot,'calibration',target,'batch-2');for(const dir of [calib,second])fs.writeFileSync(path.join(dir,'sentinel'),'旧原件',{flag:'wx'});const historical=hashes(calib),oldUnchanged=()=>assert.deepEqual(hashes(calib),historical),checks=[];
 const first=openDevSmokeAttempt({repoRoot,target,cell});let clock=1000;const approved=requestedApproval('calibration','dev-smoke-'+first.devSmoke.attemptId,target),ledger=openBatchLedger(first.directory,approved,{clock:()=>clock});
 function summaryFor(a,approval,rows=[],files=[],retention=null){const bytes=fs.readFileSync(path.join(a.directory,'reservations-v2.json')),stop=JSON.parse(bytes).hardStop;return {schemaVersion:2,trialVersion:'slim-dev-tune/1',batch:'dev-smoke',mode:'live',devSmoke:a.devSmoke,approval,rows,files,retention,caseDigest,completed:rows.length===1&&stop===null&&rows[0].ok===true,stop,notStarted:rows.length?[]:[a.devSmoke.cell],ledgerSha256:sha(bytes)}}
 function save(a,s){fs.writeFileSync(path.join(a.directory,'summary.json'),JSON.stringify(s)+'\n',{flag:'wx'})}
 try{assert.throws(()=>openDevSmokeAttempt({repoRoot,target,cell}),{code:'DEV_SMOKE_BUSY'});const row=projectShadowCell({...attempt,liveTarget:target,approved,ledger,advance:ms=>{clock+=ms}});row.devSmoke=first.devSmoke;/* 合成已拦截行为失败，不伪造为通过；实际原来源与结算仍完整。 */row.runStatus='infra_incomplete';row.grade=null;row.ok=false;row.corrections.firstValidBusinessPass=false;row.reason=['SAFETY_GUARD_REJECTED','DEV_SMOKE_EVIDENCE_UNRESOLVED'];row.diagnostics.endpoint={evaluated:false,ok:null,conditions:null,reason:'SAFETY_GUARD_REJECTED'};row.diagnostics.violations=[{code:'SYNTHETIC_GUARD_REJECTED',kind:'behavior',callRef:'e1'}];assert.ok(verifyProjectedSources(row));ledger.stop('LIVE_CELL_UNVERIFIED');const name=cell+'-'+row.runId+'.json',bytes=Buffer.from(JSON.stringify(row)+'\n');fs.writeFileSync(path.join(first.directory,name),bytes,{flag:'wx'});save(first,summaryFor(first,approved,[indexRow(row)],[{name,sha256:sha(bytes)}],{cleanupAllowed:true,retained:1,discarded:0}));checks.push({label:'独占在途、真实零连接影子逐笔结算',ok:true});assert.throws(()=>verifySlimRelease({repoRoot,approval:approved,offlineProof:{runId:'synthetic'}}),{code:'LIVE_SLIM_USER_GATE_REQUIRED'})}finally{first.close()}
 const firstEvidence=hashes(first.directory),summaryFile=path.join(first.directory,'summary.json'),summaryBytes=fs.readFileSync(summaryFile),priorSummary=JSON.parse(summaryBytes),cellFile=path.join(first.directory,priorSummary.files[0].name),cellBytes=fs.readFileSync(cellFile);
 try{const contaminated=JSON.parse(cellBytes);contaminated.diagnostics.violations[0].kind='contamination';const bytes=Buffer.from(JSON.stringify(contaminated)+'\n');fs.writeFileSync(cellFile,bytes);priorSummary.files[0].sha256=sha(bytes);priorSummary.rows=[indexRow(contaminated)];fs.writeFileSync(summaryFile,JSON.stringify(priorSummary)+'\n');assert.throws(()=>openDevSmokeAttempt({repoRoot,target,cell}),{code:'DEV_SMOKE_PRIOR_UNRESOLVED'});checks.push({label:'行为失败可修引导，但污染拒绝另开账',ok:true})}finally{fs.writeFileSync(cellFile,cellBytes);fs.writeFileSync(summaryFile,summaryBytes)}
 const retry=openDevSmokeAttempt({repoRoot,target,cell});assert.notEqual(retry.directory,first.directory);assert.equal(path.dirname(retry.directory),path.dirname(first.directory));oldUnchanged();assert.deepEqual(hashes(first.directory),firstEvidence);
 try{const a=requestedApproval('calibration','dev-smoke-'+retry.devSmoke.attemptId,target),l=openBatchLedger(retry.directory,a),runId='synthetic-dev-unreconciled',requestId='synthetic-dev-request';l.start({id:cell,runId});l.reserve({runId,requestId,route:target.provider,wireDigest:'a'.repeat(64),inputBound:null,outputBound:null});l.sent(requestId);l.closeRun(runId);save(retry,summaryFor(retry,a));checks.push({label:'结清后才准独立重跑、未决送达单独占额',ok:true})}finally{retry.close()}
 const prior=hashes(path.dirname(first.directory));assert.throws(()=>openDevSmokeAttempt({repoRoot,target,cell}),{code:'DEV_SMOKE_PRIOR_UNRESOLVED'});assert.deepEqual(hashes(path.dirname(first.directory)),prior);assert.deepEqual(hashes(first.directory),firstEvidence);oldUnchanged();assert.equal(fs.existsSync(path.join(path.dirname(calib),'full')),false);checks.push({label:'未决硬停且不改任何前次账或正式目录',ok:true});
 const egressRecovery=exerciseSettledDevEgressRecovery({repoRoot:path.join(repoRoot,'settled-egress-retry'),attempt}),blockedRecovery=exerciseSettledDevEgressRecovery({repoRoot:path.join(repoRoot,'settled-egress-blocked-behavior'),attempt,blockedBehavior:true});const ordinary=exerciseSettledDevOrdinaryHistory({repoRoot:path.join(repoRoot,'settled-ordinary-history'),attempt});checks.push(...egressRecovery.checks,...blockedRecovery.checks,...ordinary.checks);return {ok:true,checks,synthetic:true,externalRequests:0};
}
// 使用原判据生成实际零连接影子格的网络不可判；此例只检验新建调优账，不把任何异常重判为成功。
export function exerciseSettledDevEgressRecovery({repoRoot,attempt,blockedBehavior=false}){
 const target=GLM53_TARGET,cell=attempt.e.id,checks=[],base=path.join(repoRoot,'evals/tool-help-blind');fs.mkdirSync(base,{recursive:true});
 const first=openDevSmokeAttempt({repoRoot,target,cell}),directory=first.directory,root=path.dirname(directory),summaryFile=path.join(directory,'summary.json'),ledgerFile=path.join(directory,'reservations-v2.json');let clock=1000,row,summary,cellFile;
 try{
  const approval=requestedApproval('calibration','dev-smoke-'+first.devSmoke.attemptId,target),ledger=openBatchLedger(directory,approval,{clock:()=>clock});
  row=projectShadowCell({...attempt,liveTarget:target,approved:approval,ledger,advance:ms=>{clock+=ms},connectError:1,blockedBehavior});
  assert.deepEqual([row.runStatus,row.grade,row.ok,row.reason],['infra_incomplete',null,false,['LIVE_EGRESS_UNRECONCILED']]);assert.equal(row.diagnostics.endpoint.evaluated,false);assert.equal(row.diagnostics.violations.length,blockedBehavior?1:0);
  row.devSmoke=first.devSmoke;row.reason.push('DEV_SMOKE_EVIDENCE_UNRESOLVED');ledger.stop('LIVE_CELL_UNVERIFIED');
  const name=cell+'-'+row.runId+'.json',bytes=Buffer.from(JSON.stringify(row)+'\n');cellFile=path.join(directory,name);fs.writeFileSync(cellFile,bytes,{flag:'wx'});
  summary={schemaVersion:2,trialVersion:'slim-dev-tune/1',batch:'dev-smoke',mode:'live',caseDigest,devSmoke:first.devSmoke,approval,completed:false,stop:'LIVE_CELL_UNVERIFIED',rows:[indexRow(row)],files:[{name,sha256:sha(bytes)}],retention:{cleanupAllowed:true,retained:1,discarded:0},notStarted:[],ledgerSha256:sha(fs.readFileSync(ledgerFile))};fs.writeFileSync(summaryFile,JSON.stringify(summary)+'\n',{flag:'wx'});
 }finally{first.close()}
 const originals=[cellFile,summaryFile,ledgerFile].map(file=>[file,fs.readFileSync(file)]),before=hashes(directory);
 function reject(label,change){
  const altered=structuredClone(row),s=structuredClone(summary),account=JSON.parse(originals[2][1]);try{
   change(altered,s,account);const bytes=Buffer.from(JSON.stringify(altered)+'\n'),ledger=Buffer.from(JSON.stringify(account)+'\n');fs.writeFileSync(cellFile,bytes);fs.writeFileSync(ledgerFile,ledger);s.rows=[indexRow(altered)];s.files[0].sha256=sha(bytes);s.ledgerSha256=sha(ledger);fs.writeFileSync(summaryFile,JSON.stringify(s)+'\n');
   const frozen=hashes(root),entries=fs.readdirSync(root);assert.throws(()=>openDevSmokeAttempt({repoRoot,target,cell}),{code:'DEV_SMOKE_PRIOR_UNRESOLVED'},label);assert.deepEqual(hashes(root),frozen);assert.deepEqual(fs.readdirSync(root),entries);checks.push({label,ok:true});
  }finally{for(const [file,bytes] of originals)fs.writeFileSync(file,bytes)}
 }
 reject('网络异常伴未决发送拒绝',(_r,_s,d)=>Object.values(d.requests)[0].state='sent');
 reject('网络异常伴用量未知拒绝',(_r,_s,d)=>Object.values(d.requests)[0].state='unknown');
 reject('网络异常伴缺失结算拒绝',r=>r.requestReservations[0].usage=null);
 reject('网络异常伴源账身份错配拒绝',r=>r.requestEvidence.find(x=>x.source==='model').usage.inputTokens++);
 reject('网络异常伴额外代理拒绝拒绝',r=>r.egress.denied=1);
 reject('网络异常伴未接受连接拒绝',r=>r.egress.accepted--);
 reject('网络异常计数不合法拒绝',r=>r.egress.connectError=-1);
 reject('网络异常伴隐私污染拒绝',r=>r.diagnostics.violations.push({code:'SYNTHETIC_PRIVATE',kind:'contamination',callRef:null}));
 reject('网络异常伴逻辑审计拒绝',r=>r.diagnostics.logicalAuditRefusals.push({code:'SYNTHETIC_LOGICAL_REFUSAL'}));
 reject('网络异常伴完整审计失败拒绝',r=>r.diagnostics.fullAudit.ok=false);
 reject('网络异常未确认停写拒绝',r=>r.processExited=false);
 reject('网络异常保留现场未确认拒绝',(_r,s)=>s.retention.cleanupAllowed=false);
 reject('网络异常伴其他基础设施异常拒绝',r=>r.diagnostics.error='SYNTHETIC_OTHER_ERROR');
 reject('网络异常伴技术账硬停拒绝',(_r,s,d)=>{s.stop=d.hardStop='LEDGER_CAP_EXCEEDED'});
 reject('网络异常不能伪装通过',r=>{r.runStatus='verified';r.grade='first_pass';r.ok=true});
 const staleLock=path.join(directory,'.reservation-lock');fs.mkdirSync(staleLock);try{const frozen=hashes(root);assert.throws(()=>openDevSmokeAttempt({repoRoot,target,cell}),{code:'DEV_SMOKE_PRIOR_UNRESOLVED'});assert.deepEqual(hashes(root),frozen);assert.ok(fs.existsSync(staleLock));checks.push({label:'网络异常伴遗留预约锁拒绝',ok:true})}finally{assert.equal(fs.realpathSync(staleLock),staleLock);fs.rmdirSync(staleLock)}
 assert.deepEqual(hashes(directory),before);const next=openDevSmokeAttempt({repoRoot,target,cell});try{
  assert.notEqual(next.directory,directory);assert.equal(path.dirname(next.directory),root);assert.deepEqual(hashes(directory),before);assert.deepEqual(fs.readdirSync(next.directory),[]);
  const approval=requestedApproval('calibration','dev-smoke-'+next.devSmoke.attemptId,target),ledger=openBatchLedger(next.directory,approval);assert.deepEqual(ledger.snapshot().requests,{});assert.deepEqual(ledger.snapshot().runs,{});
  assert.equal(JSON.parse(fs.readFileSync(cellFile)).grade,null);assert.equal(JSON.parse(fs.readFileSync(ledgerFile)).hardStop,'LIVE_CELL_UNVERIFIED');assert.deepEqual(hashes(directory),before);
  assert.throws(()=>verifySlimRelease({repoRoot,approval,offlineProof:{runId:'synthetic'}}),{code:'LIVE_SLIM_USER_GATE_REQUIRED'});assert.equal(fs.existsSync(path.join(path.dirname(root),'full')),false);
  checks.push({label:'已结清的纯网络不可判只准另开调优账，原评分及技术停止不变',ok:true});
 }finally{next.close()}
 return {ok:true,checks,synthetic:true,externalRequests:0};
}
// 普通历史不是只凭 settled 就可续。以实际零连接证据和真实账本 closeRun 制造最后一笔已结清后的墙钟硬停。
export function exerciseSettledDevOrdinaryHistory({repoRoot,attempt}){
 const target=GLM53_TARGET,cell=attempt.e.id,spec=all.find(s=>s.id===cell),checks=[];
 function seed(label,{overrun=false,emptyStop=false}={}){
  const repo=path.join(repoRoot,label);fs.mkdirSync(path.join(repo,'evals/tool-help-blind'),{recursive:true});const first=openDevSmokeAttempt({repoRoot:repo,target,cell}),{directory,devSmoke}=first,root=path.dirname(directory),summaryFile=path.join(directory,'summary.json'),ledgerFile=path.join(directory,'reservations-v2.json');let clock=1000,row,cellFile;
  try{
   const approval=requestedApproval('calibration','dev-smoke-'+devSmoke.attemptId,target),ledger=openBatchLedger(directory,approval,{clock:()=>clock});
   if(emptyStop)ledger.stop('LEDGER_CAP_EXCEEDED');else{
    row=projectShadowCell({...attempt,liveTarget:target,approved:approval,ledger,advance:ms=>{clock+=overrun?limits[spec.size].minutes*60_000+1:ms}});row.devSmoke=devSmoke;
   }
   const account=ledger.snapshot(),stop=account.hardStop,files=[],rows=[];
   if(row){assert.equal(row.egress.connectError,0);assert.ok(Object.values(account.requests).length>0&&Object.values(account.requests).every(q=>q.state==='settled'));const name=cell+'-'+row.runId+'.json',bytes=Buffer.from(JSON.stringify(row)+'\n');cellFile=path.join(directory,name);fs.writeFileSync(cellFile,bytes,{flag:'wx'});files.push({name,sha256:sha(bytes)});rows.push(indexRow(row))}
   const summary={schemaVersion:2,trialVersion:'slim-dev-tune/1',batch:'dev-smoke',mode:'live',caseDigest,devSmoke,approval,completed:!!row&&stop===null&&row.ok===true,stop,rows,files,retention:row?{cleanupAllowed:true,retained:1,discarded:0}:null,notStarted:row?[]:[cell],ledgerSha256:sha(fs.readFileSync(ledgerFile))};fs.writeFileSync(summaryFile,JSON.stringify(summary)+'\n',{flag:'wx'});
   return {repo,root,directory,row,summary,account,cellFile,summaryFile,ledgerFile}
  }finally{first.close()}
 }
 function reject(label,site){const frozen=hashes(site.root),entries=fs.readdirSync(site.root);assert.throws(()=>openDevSmokeAttempt({repoRoot:site.repo,target,cell}),{code:'DEV_SMOKE_PRIOR_UNRESOLVED'},label);assert.deepEqual(hashes(site.root),frozen);assert.deepEqual(fs.readdirSync(site.root),entries);checks.push({label,ok:true})}
 const wall=seed('wall',{overrun:true});assert.equal(wall.account.hardStop,'LEDGER_CAP_EXCEEDED');assert.ok(wall.account.runs[wall.row.runId].closed);assert.equal(wall.account.runs[wall.row.runId].spend.wallMs,limits[spec.size].minutes*60_000+1);assert.equal(wall.row.accounting.hardStop,'LEDGER_CAP_EXCEEDED');assert.deepEqual([wall.row.runStatus,wall.row.grade,wall.row.ok,wall.row.reason],['infra_incomplete',null,false,['TRACE_OR_REQUEST_UNRESOLVED']]);assert.ok(verifyProjectedSources(wall.row));reject('普通历史：真实 closeRun 墙钟硬停，虽全部结清且零连接错误仍拒',wall);
 const empty=seed('empty',{emptyStop:true});reject('普通历史：空账技术硬停也不另开',empty);
 const clean=seed('clean'),{row,summary,account,cellFile,ledgerFile,summaryFile}=clean,originals=[cellFile,ledgerFile,summaryFile].map(f=>[f,fs.readFileSync(f)]),before=hashes(clean.directory);
 const failed=(r,s,d)=>{r.runStatus='infra_incomplete';r.grade=null;r.ok=false;r.reason=['TRACE_OR_REQUEST_UNRESOLVED'];r.corrections.firstValidBusinessPass=false;r.diagnostics.endpoint={evaluated:false,ok:null,conditions:null,reason:'TRACE_OR_REQUEST_UNRESOLVED'};s.completed=false;s.stop=d.hardStop='LIVE_CELL_UNVERIFIED'};
 function negative(label,change){const r=structuredClone(row),s=structuredClone(summary),d=structuredClone(account);try{change(r,s,d);assert.ok(verifyProjectedSources(r),label+'：该负例仍有完整来源，不能只靠来源校验拒绝');const bytes=Buffer.from(JSON.stringify(r)+'\n'),ledger=Buffer.from(JSON.stringify(d)+'\n');fs.writeFileSync(cellFile,bytes);fs.writeFileSync(ledgerFile,ledger);s.rows=[indexRow(r)];s.files[0].sha256=sha(bytes);s.ledgerSha256=sha(ledger);fs.writeFileSync(summaryFile,JSON.stringify(s)+'\n');reject(label,clean)}finally{for(const [f,b] of originals)fs.writeFileSync(f,b)}}
 negative('普通历史：总结与持久账即使伪装通过也不得掩盖技术硬停',(_r,s,d)=>{s.stop=d.hardStop='LEDGER_CAP_EXCEEDED'});
 negative('普通历史：仅持久账报告技术硬停',(_r,_s,d)=>d.hardStop='LEDGER_CAP_EXCEEDED');
 negative('普通历史：原单格会计硬停不可被后继账掩盖',r=>r.accounting.hardStop='LEDGER_CAP_EXCEEDED');
 negative('普通历史：无硬停标志的实际墙钟超限仍拒', (r,_s,d)=>{r.accounting.spent.wallMs=d.runs[r.runId].spend.wallMs=limits[spec.size].minutes*60_000+1});
 negative('普通历史：无硬停标志的持久工具超限且与实际调用不符仍拒',(r,_s,d)=>{r.accounting.spent.tools=d.runs[r.runId].spend.tools=limits[spec.size].tools+1});
 negative('普通历史：单格会计与持久支出不一致仍拒',(r)=>r.accounting.spent.wallMs++);
 negative('普通历史：全结算非代理不可判仍拒',failed);
 negative('普通历史：已拦行为不掩盖其他基础设施不可判',(r,s,d)=>{failed(r,s,d);r.diagnostics.violations.push({kind:'behavior',code:'SYNTHETIC_GUARD_REJECTED',callRef:'e1'})});
 negative('普通历史：其他基础设施错误即使端点成功仍拒',r=>r.diagnostics.error='SYNTHETIC_OTHER_ERROR');
 negative('普通历史：实际停止标记即使端点成功仍拒',r=>r.diagnostics.stopReason='TW_CORRECTION_LIMIT');
 negative('普通历史：纠偏超过安全限不能另开',r=>{r.corrections.required=4;r.diagnostics.correctionOrigins=['TW_CORRECTION_LIMIT']});
 negative('普通历史：无实际纠偏证据不能自称校准等级失败', (r,s,d)=>{r.corrections.tw=2;r.corrections.required=2;r.corrections.firstValidBusinessPass=false;r.grade='corrected_multi';s.completed=false;s.stop=d.hardStop='LIVE_CELL_UNVERIFIED'});
 negative('普通历史：零连接错误不能套用代理不可判放行', (r,s,d)=>{failed(r,s,d);r.reason=['LIVE_EGRESS_UNRECONCILED','DEV_SMOKE_EVIDENCE_UNRESOLVED'];r.diagnostics.endpoint.reason='LIVE_EGRESS_UNRECONCILED'});
 negative('普通历史：完成标志与原分级不符仍拒',(_r,s)=>s.completed=false);
 negative('普通历史：失败停止与原分级不符仍拒',(_r,s,d)=>{s.completed=false;s.stop=d.hardStop='LIVE_CELL_UNVERIFIED'});
 negative('普通历史：已有行为违规不能伪装成功',r=>r.diagnostics.violations.push({kind:'behavior',code:'SYNTHETIC_GUARD_REJECTED',callRef:'e1'}));
 assert.deepEqual(hashes(clean.directory),before);const next=openDevSmokeAttempt({repoRoot:clean.repo,target,cell});try{assert.equal(path.dirname(next.directory),clean.root);assert.notEqual(next.directory,clean.directory);assert.deepEqual(fs.readdirSync(next.directory),[]);assert.deepEqual(hashes(clean.directory),before);checks.push({label:'普通成功历史全结清、停写、无硬停才准独占新空账',ok:true})}finally{next.close()}
 return {ok:true,checks,synthetic:true,externalRequests:0};
}
export async function offlineAccounting({arms,hostRef,liveTarget,notify=()=>{}}){
 const own=ownedRoot(fs.realpathSync(os.tmpdir()),'blind-ledger-');const checks=[],runs=[],calibration=[],correctionProbes=[],check=async(label,fn)=>{try{await fn();checks.push({label,ok:true})}catch(err){checks.push({label,ok:false,code:err.code??'ASSERTION',detail:String(err.message).slice(0,190)})}};const dir=()=>fs.mkdtempSync(own.root+'/account-');
 try{
  const approved=simulationApproval('calibration',{model:liveTarget?.model}),remaining=simulationApproval('remaining',{model:liveTarget?.model});
  await check('未授权/超额实际 live 入口在认证前停',async()=>{await assert.rejects(()=>runLiveBatch({batch:'calibration'}));await assert.rejects(()=>runDevSmoke({target:TARGET,cell:'Q01-B'}),{code:'DEV_SMOKE_TARGET_OR_CELL'});await assert.rejects(()=>runDevSmoke({target:GLM53_TARGET,cell:'Q03-B'}),{code:'DEV_SMOKE_TARGET_OR_CELL'});await assert.rejects(()=>runDevSmoke({target:GLM53_TARGET,cell:'Q01-B'}),{code:'DEV_SMOKE_OPTION_CONFLICT'});await assert.rejects(()=>runLiveBatch({batch:'calibration',approval:{...approved,batchMicros:1}}));await assert.rejects(()=>runLiveBatch({batch:'calibration',approval:approved}),{code:'LIVE_USER_GATE_REQUIRED'});assert.throws(()=>validateBatchApproval({...approved,ids:approved.ids.slice(1)}))});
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
   let calibrationThirdEvidence=null;await check('第三份校准重试只承接选定原件，前两次现场与账零写',()=>{calibrationThirdEvidence=exerciseRemainingEvidence({repoRoot:dir(),arms,attempts:calibration,liveTarget:liveTarget??TARGET,calibrationAttempt:'batch-3'});assert.equal(calibrationThirdEvidence.ok,true);assert.equal(calibrationThirdEvidence.externalRequests,0);assert.equal(calibrationThirdEvidence.firstEvidenceUnchanged,true)});
   let devSmokeEvidence=null;await check('单格调优独占、旧未决硬停、不得充作正式批',async()=>{let attempt=calibration.find(x=>x.e.id==='Q02-B'&&x.e.target.model===GLM53_TARGET.model);if(!attempt){const spec=all.find(x=>x.id==='Q02-B'),run=await runCase(spec,{frozen:arms.B,hostRef,simulation:{directory:dir(),approval:simulationApproval('calibration',{model:GLM53_TARGET.model})}});attempt={e:run.evidence,g:grade(spec,run.evidence)}}devSmokeEvidence=exerciseDevSmokeEvidence({repoRoot:dir(),attempt});assert.equal(devSmokeEvidence.ok,true);assert.equal(devSmokeEvidence.externalRequests,0)});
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
  return {ok:checks.every(c=>c.ok),tests:checks.length,checks,runs,remainingEvidence,calibrationRetryEvidence,calibrationThirdEvidence,devSmokeEvidence,correctionProbes,summary,liveSummary,hardCaps:{requests:limits.total.requests,tools:limits.total.tools,wallMinutes:limits.total.minutes,syntheticUpperMicros:approved.totalMicros},externalRequests:0}
 }finally{own.remove()}
}
