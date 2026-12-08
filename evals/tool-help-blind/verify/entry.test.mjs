import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {ownedRoot,sha} from '../core/physical.mjs'
import {caseDigest,selection,listCases,limits} from '../cases/index.mjs'
import {parseRunOptions,registry} from '../run.mjs'
import {requestedApproval,verifySlimRelease} from '../live/batch.mjs'
import {TARGET,GLM53_TARGET} from '../core/targets.mjs'
import {freezePackage} from '../core/isolation.mjs'
import {runCase} from '../core/driver.mjs'
import {grade} from '../judge/evidence.mjs'
import {simulationApproval,exerciseRemainingEvidence} from './accounting.mjs'
const common=(target)=>['--mode','live','--target',target.provider+'/'+target.model,'--batch','calibration','--unbounded-monetary','--decision-ref','intake-123456','--offline-proof','offline-00000000-0000-0000-0000-000000000000.json'];
test('新版两目标均仅按实际目标/批次/新证据进入；旧批和任意输出拒绝',()=>{
 assert.equal(parseRunOptions([],{}).mode,'offline');assert.equal(registry().specs.length,24);assert.deepEqual(selection.calibration,['Q01-B','Q02-B','Q05-B','Q06-B','V06-B']);
 for(const target of [TARGET,GLM53_TARGET]){assert.deepEqual(parseRunOptions(['--target',target.provider+'/'+target.model],{}).target,target);assert.deepEqual(parseRunOptions(common(target),{}).target,target);const approval=requestedApproval('calibration','intake-123456',target);assert.throws(()=>verifySlimRelease({approval,offlineProof:{runId:'synthetic'}}),{code:'LIVE_SLIM_USER_GATE_REQUIRED'})}
 for(const argv of [['--id','A01'],['--report','results/old.json'],['--target','other'],['--mode','live'],['--batch','remaining'],[...common(TARGET),'--calib-attempt','batch-4'],[...common(TARGET),'--full-attempt','batch-2'],common(TARGET).map(x=>x==='calibration'?'remaining':x)])assert.throws(()=>parseRunOptions(argv,{}));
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
   const proof=exerciseRemainingEvidence({repoRoot:fs.mkdtempSync(path.join(own.root,'batch-')),arms,attempts,liveTarget});assert.equal(proof.externalRequests,0);assert.equal(proof.cells,5);assert.ok(proof.synthetic&&proof.ok&&proof.checks.length>=19&&proof.checks.every(x=>x.ok));
  }
  assert.equal(limits.total.minutes,272);
 }finally{for(const f of Object.values(arms))f.cleanup();own.remove()}
})
