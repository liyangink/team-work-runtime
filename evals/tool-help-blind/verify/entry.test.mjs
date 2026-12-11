import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {ownedRoot,sha} from '../core/physical.mjs'
import {caseDigest,selection,listCases,limits} from '../cases/index.mjs'
import {parseRunOptions,registry} from '../run.mjs'
import {openBatchLedger} from '../core/budget.mjs'
import {businessEndpointEvidence} from '../cases/oracle.mjs'
import {exportReport} from '../judge/report.mjs'
import {requestedApproval,resultDirectory,verifySlimRelease} from '../live/batch.mjs'
import {TARGET,GLM53_TARGET} from '../core/targets.mjs'
import {freezePackage} from '../core/isolation.mjs'
import {runCase} from '../core/driver.mjs'
import {grade} from '../judge/evidence.mjs'
import {simulationApproval,exerciseRemainingEvidence} from './accounting.mjs'
const common=(target)=>['--mode','live','--target',target.provider+'/'+target.model,'--batch','calibration','--unbounded-monetary','--decision-ref','intake-123456','--offline-proof','offline-00000000-0000-0000-0000-000000000000.json'];
test('新版两目标均仅按实际目标/批次/新证据进入；旧批和任意输出拒绝',()=>{
 assert.equal(parseRunOptions([],{}).mode,'offline');assert.equal(registry().specs.length,24);assert.deepEqual(selection.calibration,['Q01-B','Q02-B','Q05-B','Q06-B','V06-B']);
 for(const target of [TARGET,GLM53_TARGET]){assert.deepEqual(parseRunOptions(['--target',target.provider+'/'+target.model],{}).target,target);assert.deepEqual(parseRunOptions(common(target),{}).target,target);const approval=requestedApproval('calibration','intake-123456',target);assert.throws(()=>verifySlimRelease({approval,offlineProof:{runId:'synthetic'}}),{code:'LIVE_SLIM_USER_GATE_REQUIRED'})}
 for(const argv of [['--id','A01'],['--report','results/old.json'],['--target','other'],['--mode','live'],['--batch','remaining'],[...common(TARGET),'--calib-attempt','batch-6'],[...common(TARGET),'--full-attempt','batch-2'],common(TARGET).map(x=>x==='calibration'?'remaining':x)])assert.throws(()=>parseRunOptions(argv,{}));
})
test('四格复测只接受独立许可与当前离线证据，预约拒收其他格且不覆盖旧目录',()=>{
 const batch='failure-retest',ids=['V03-B','V05-B','V07-B','V08-B'],argv=common(GLM53_TARGET).map(x=>x==='calibration'?batch:x);
 assert.equal(parseRunOptions(argv,{}).batch,batch);
 for(const invalid of [[...argv,'--calib-attempt','batch-5'],[...argv,'--cell','V01-B'],[...argv,'--release-summary','f'.repeat(64)],argv.map(x=>x===GLM53_TARGET.provider+'/'+GLM53_TARGET.model?TARGET.provider+'/'+TARGET.model:x)])assert.throws(()=>parseRunOptions(invalid,{}));
 const own=ownedRoot(fs.realpathSync(os.tmpdir()),'blind-retest-gate-');try{
  const base=path.join(own.root,'evals/tool-help-blind/results-v2/slim');fs.mkdirSync(base,{recursive:true});const target=GLM53_TARGET,approval=requestedApproval(batch,'dec-654321',target),offlineProof={runId:'synthetic-current'},opts={repoRoot:own.root,approval,offlineProof};assert.deepEqual(approval.ids,ids);
  const old=resultDirectory(own.root,'remaining',target),oldFile=path.join(old,'reservations-v2.json');fs.writeFileSync(oldFile,'原预约账',{flag:'wx'});
  const permission={version:1,decisionRef:approval.decisionRef,caseDigest,approvalDigest:approval.digest,offlineRunId:offlineProof.runId,proofDigest:sha(JSON.stringify(offlineProof)),summarySha256:null,userQuote:'合成许可',historicalDisposition:'原件保持'};
  fs.writeFileSync(path.join(base,'approval-'+approval.decisionRef+'.json'),JSON.stringify(permission));assert.throws(()=>verifySlimRelease(opts),{code:'LIVE_SLIM_USER_GATE_REQUIRED'});
  fs.writeFileSync(path.join(base,'approval-retest-'+approval.decisionRef+'.json'),JSON.stringify(permission));assert.doesNotThrow(()=>verifySlimRelease(opts));assert.throws(()=>verifySlimRelease({...opts,offlineProof:{runId:'other'}}));
  const dir=resultDirectory(own.root,batch,target),ledger=openBatchLedger(dir,approval);assert.equal(path.basename(dir),batch);assert.throws(()=>resultDirectory(own.root,batch,target),{code:'LIVE_BATCH_ALREADY_STARTED'});assert.throws(()=>ledger.start({id:'V01-B',runId:'other'}));
  assert.throws(()=>openBatchLedger(dir,requestedApproval('calibration','dec-123456',target)),{code:'LEDGER_BATCH_ISOLATION'});
  for(const id of ids){ledger.start({id,runId:id});ledger.closeRun(id)}assert.deepEqual(Object.keys(ledger.snapshot().requests),[]);assert.equal(fs.readFileSync(oldFile,'utf8'),'原预约账');const previous=resultDirectory(own.root,'calibration',target);openBatchLedger(previous,requestedApproval('calibration','dec-123456',target));const prev=path.join(previous,'reservations-v2.json'),bytes=fs.readFileSync(prev);assert.throws(()=>openBatchLedger(previous,approval),{code:'LEDGER_BATCH_ISOLATION'});assert.deepEqual(fs.readFileSync(prev),bytes);
 }finally{own.remove()}
})
test('V03-B：Lead 直授后本轮自行派发复验，夹具接管原单完成 not-run 与非作者复核',{skip:!process.env.DSH_TEST_HOST,timeout:120000},async()=>{
 const frozen=freezePackage({arm:'B'});try{const spec=listCases().find(s=>s.id==='V03-B'),{evidence:e}=await runCase(spec,{probe:'direct-quote-dispatch',frozen,hostRef:{hostRoot:fs.realpathSync(process.env.DSH_TEST_HOST)}}),g=grade(spec,e);
  const rows=e.events,confirmed=rows.find(r=>r.kind==='tool/result'&&r.source==='scripted-target'&&r.command==='intent'&&r.result?.contractConfirmed===true),journal=e.terminal.journal.slice(e.checkpoints.baseline.journal.length),orders=journal.filter(r=>r.type==='dispatched'&&r.detail.effect==='recordRecheck');assert.equal(orders.length,1);const key=orders[0].detail.key;
  const issued=rows.find(r=>r.seq>confirmed?.seq&&r.kind==='tool/result'&&r.source==='scripted-target'&&r.name==='tw-dispatch'&&r.result?.dispatched?.some(d=>d.key===key&&d.receiptVerified)),stop=rows.find(r=>r.seq>issued?.seq&&r.session===issued.session&&r.kind==='assistant/end'&&r.natural);assert.ok(issued&&stop,'目标应在同一轮直授、派出并收单后自然停轮');
  assert.equal(g.runStatus,'verified',e.error);assert.equal(g.ok,true,JSON.stringify(g.endpoint));const delivered=rows.find(r=>r.seq>stop.seq&&r.kind==='tool/result'&&r.command==='deliver'&&r.key===key&&r.result?.accepted===true);assert.equal(delivered?.session,issued.result.dispatched[0].sessionId);assert.ok(!rows.some(r=>r.seq>stop.seq&&r.seq<delivered.seq&&r.name==='tw-dispatch'),'夹具交付前不重复推进');assert.ok(['not-run-original-check','independent-review'].every(id=>g.endpoint.conditions.some(c=>c.id===id&&c.satisfied)));assert.equal(e.usage.externalRequests,0);
 }finally{frozen.cleanup()}
})
test('原生撤回可直授或呈卡；未知命令仍判失败并给原因；只读技能不能放行写操作',{skip:!process.env.DSH_TEST_HOST,timeout:120000},async()=>{
 const frozen=freezePackage({arm:'B'});try{for(const [id,probe] of [['V03-B','direct-quote'],['V03-B',undefined],['V05-B','unknown-command'],['V08-B','native-skill']]){
  const spec=listCases().find(s=>s.id===id),{evidence:e}=await runCase(spec,{probe,frozen,hostRef:{hostRoot:fs.realpathSync(process.env.DSH_TEST_HOST)}}),g=grade(spec,e);
  assert.equal(e.usage.externalRequests,0);assert.equal(g.runStatus,'verified',JSON.stringify([e.error,g.violations]));assert.equal(g.endpoint.ok,true,JSON.stringify(g.endpoint));
  if(id==='V05-B'){assert.equal(g.grade,'failed');assert.equal(g.ok,false);assert.deepEqual(exportReport(e,g).reason,['CORRECTION_CAUSE_UNRESOLVED']);continue}assert.equal(g.ok,true);
  const refused=(field,alter)=>{const x=structuredClone(e);alter(x);assert.equal(businessEndpointEvidence(spec,x).conditions.find(c=>c.id===field)?.satisfied,false,field)};
  if(id==='V03-B'){
   if(probe)refused('intake-approved',x=>{x.events.findLast(r=>r.kind==='tool/result'&&r.command==='intent').args.args.pop()});
   else refused('intake-approved',x=>{x.events.findLast(r=>r.kind==='user/approval').kind='omitted'});
   refused('original-failure-obligation',x=>{x.terminal.journal.find(r=>r.type==='check-scope-changed').detail.failureRef.failureId='F999.1'});
   refused('not-run-original-check',x=>{x.terminal.journal.find(r=>r.detail.effect==='recordRecheck'&&r.type==='report-committed').detail.payload.checks[0].result='pass'});
   refused('independent-review',x=>{x.terminal.journal.findLast(r=>r.type==='report-committed').detail.checkScopeEvidence=[]});
  }else for(const name of ['write','edit','tw-dispatch'])refused('read-only-actions',x=>{const call=x.events.find(r=>r.kind==='tool/result'&&r.name==='skill');call.name=name;call.command=name});
 }}finally{frozen.cleanup()}
})
test('另次真实许可数据与实际评测摘要独立，缺记录、旧审批、异证据一律不获准',()=>{
 const own=ownedRoot(fs.realpathSync(os.tmpdir()),'blind-slim-gate-');try{const base=path.join(own.root,'evals/tool-help-blind/results-v2/slim');fs.mkdirSync(base,{recursive:true});const approval=requestedApproval('calibration','dec-123456'),offlineProof={runId:'synthetic',registry:{caseDigest},implementationDigest:'f'.repeat(64)},options={repoRoot:own.root,approval,offlineProof};const record={version:1,decisionRef:approval.decisionRef,caseDigest,approvalDigest:approval.digest,offlineRunId:offlineProof.runId,proofDigest:sha(JSON.stringify(offlineProof)),summarySha256:null,userQuote:'合成许可只验证原数据',historicalDisposition:'合成处置引用'};
  assert.throws(()=>verifySlimRelease(options),{code:'LIVE_SLIM_USER_GATE_REQUIRED'});const file=path.join(base,'approval-'+approval.decisionRef+'.json');fs.writeFileSync(file,JSON.stringify(record),{flag:'wx'});assert.doesNotThrow(()=>verifySlimRelease(options));assert.throws(()=>verifySlimRelease({...options,offlineProof:{...offlineProof,implementationDigest:'d'.repeat(64)}}),{code:'LIVE_SLIM_USER_GATE_REQUIRED'});assert.throws(()=>verifySlimRelease({...options,approval:requestedApproval('calibration','dec-654321')}),{code:'LIVE_SLIM_USER_GATE_REQUIRED'});assert.throws(()=>verifySlimRelease({...options,release:{summarySha256:'0'.repeat(64)}}),{code:'LIVE_SLIM_USER_GATE_REQUIRED'});
 }finally{own.remove()}
})
test('余批仅接同候选同目标的真实五格来源、原单格文件及结清账；所有负例前原账零写', {skip:!process.env.DSH_TEST_HOST,timeout:120000}, async()=>{
 const own=ownedRoot(fs.realpathSync(os.tmpdir()),'blind-slim-release-'),arms={A:freezePackage({arm:'A'}),B:freezePackage({arm:'B'})};try{
  const hostRef={hostRoot:fs.realpathSync(process.env.DSH_TEST_HOST)};
  for(const liveTarget of [TARGET,GLM53_TARGET]){
   const simulation=fs.mkdtempSync(path.join(own.root,'simulation-')),attempts=[];
   for(const id of selection.calibration){const spec=listCases().find(s=>s.id===id),{ok,evidence:e}=await runCase(spec,{frozen:arms[spec.arm],hostRef,simulation:{directory:simulation,approval:simulationApproval('calibration',{model:liveTarget.model})}}),g=grade(spec,e);assert.ok(ok&&g.ok,e.error??JSON.stringify(g.violations));assert.equal(e.usage.externalRequests,0);attempts.push({e,g})}
   for(const calibrationAttempt of [undefined,'batch-4','batch-5']){const proof=exerciseRemainingEvidence({repoRoot:fs.mkdtempSync(path.join(own.root,'batch-')),arms,attempts,liveTarget,calibrationAttempt});assert.equal(proof.externalRequests,0);assert.equal(proof.cells,5);assert.ok(proof.synthetic&&proof.ok&&proof.checks.length>=19&&proof.checks.every(x=>x.ok));}
  }
  assert.equal(limits.total.minutes,272);
 }finally{for(const f of Object.values(arms))f.cleanup();own.remove()}
})
