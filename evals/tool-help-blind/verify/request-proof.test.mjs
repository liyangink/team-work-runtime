import test from 'node:test'
import assert from 'node:assert/strict'
import {projectRequests,sourceLedger} from './request-proof.mjs'
import {sha} from '../core/physical.mjs'
import {usageByRequest,exportReport,liveEvidenceProjection} from '../judge/report.mjs'
import {verifyProjectedSources} from './request-proof.mjs'
import {freezePackage} from '../core/isolation.mjs'
import {runCase} from '../core/driver.mjs'
import {listCases} from '../cases/index.mjs'
import {grade} from '../judge/evidence.mjs'
import {ENDPOINT_CONDITION_IDS} from '../cases/oracle.mjs'
import fs from 'node:fs'
test('导出仅摘要、保留逐请求重放，不输出原字节',()=>{const body='private-synthetic-text',r={kind:'request',requestId:'req',eventId:'e1',session:'session',source:'scripted-target',phase:'drive',external:false,sent:false,blocks:[{kind:'user-message',content:body}]},out=projectRequests({events:[r,{...r,eventId:'e2',requestId:'req2'}]});assert.equal(out.length,2);assert.ok(!JSON.stringify(out).includes(body));assert.equal(out[0].blocks[0].sha256,out[1].blocks[0].sha256);assert.notEqual(out[0].requestId,out[1].requestId);assert.equal(usageByRequest([r]).externalRequests,0)})
test('两个不同原事件同文不合并；同请求复影不增次数，重放与逻辑 wire 项独立',()=>{
 const content='合成同文',bytes=Buffer.byteLength(content),h=sha(content),segment=(id,wireIncluded=true)=>({kind:'user-message',sourceId:sha(id),sha256:h,bytes,resolved:true,wireIncluded,components:[{category:'user-business',sourceRef:sha(id),sha256:h,bytes,origin:{}}]});const a=segment('event-1'),b=segment('event-2'),schema={kind:'tool-schemas',sourceId:sha('history'),sha256:h,bytes,resolved:true,wireIncluded:false,components:[{category:'schema-history',sourceRef:sha('history'),sha256:h,bytes,origin:{}}]};const q=(requestId,blocks)=>({ref:'e'+requestId,requestId,session:'session',source:'scripted-target',sent:false,simulatedSent:true,external:false,wire:{verified:true,sha256:sha(requestId),bytes:123},blocks});const first=q('r1',[a,schema]),second=q('r2',[a,b,schema]),rows=[first,second,structuredClone(second)],ledger=sourceLedger(rows);assert.equal(ledger.complete,true);assert.equal(ledger.requests,2);assert.equal(ledger.buckets['user-business'].unique,2);assert.equal(ledger.buckets['user-business'].occurrences,3);assert.equal(ledger.buckets['user-business'].replayedBytes,bytes);assert.equal(ledger.buckets['schema-history'].wireLogicalBytes,0);assert.equal(ledger.wireLogicalBytes,bytes*3);assert.equal(ledger.bytes,bytes*5);assert.equal(ledger.wireBytes,246);const wrong=structuredClone(second);wrong.blocks[0].sourceId=sha('wrong');assert.equal(sourceLedger([...rows,wrong]).complete,false)
})

test('Q02 实际零模型旧命令拒绝、查询结果和结语可冷读，缺项或改原文被拒',{skip:!process.env.DSH_TEST_HOST,timeout:60000},async()=>{
 const spec=listCases().find(x=>x.id==='Q02-A'),f=freezePackage({arm:'A'});try{
  const {evidence:e}=await runCase(spec,{frozen:f,hostRef:{hostRoot:fs.realpathSync(process.env.DSH_TEST_HOST)},probe:'discovery-1'}),g=grade(spec,e);assert.equal(g.ok,true,e.error);assert.equal(e.usage.externalRequests,0);
  for(const row of [exportReport(e,g),liveEvidenceProjection(e,g)]){
   assert.equal(verifyProjectedSources(row),true);const conditions=row.diagnostics.endpoint.conditions;assert.deepEqual(conditions.map(x=>x.id),ENDPOINT_CONDITION_IDS.Q02);assert.ok(conditions.every(x=>x.satisfied===true));
   const target=row.businessEvidence.tools.filter(x=>x.source==='scripted-target'&&x.kind==='tool/result'),refused=target.find(x=>x.code==='USAGE'),actual=e.events.find(x=>x.eventId===refused.ref),end=row.businessEvidence.authorization.findLast(x=>x.kind==='assistant/end'&&x.source==='scripted-target');assert.deepEqual(refused.args,actual.args);assert.match(refused.resultText,/USAGE/);assert.equal(end.text,e.events.find(x=>x.eventId===end.ref).text);
   for(const mutate of [x=>delete x.diagnostics.endpoint,x=>x.diagnostics.endpoint.conditions.pop(),x=>x.diagnostics.endpoint.conditions[0].satisfied='true',x=>x.diagnostics.endpoint.conditions[0].satisfied=false,x=>x.diagnostics.endpoint.conditions[3].resultRefs=['e99999'],x=>x.businessEvidence.calls[0].args.args.push('--synthetic'),x=>{const t=x.businessEvidence.tools.find(y=>y.ref===refused.ref);t.resultText='改写后的回执'},x=>{const a=x.businessEvidence.authorization.find(y=>y.ref===end.ref);a.text='改写后的结语'}]){const bad=structuredClone(row);mutate(bad);assert.equal(verifyProjectedSources(bad),false)}
  }
 }finally{f.cleanup()}
})
