import test from 'node:test'
import assert from 'node:assert/strict'
import * as core from '../core/index.mjs'
import {runCase,registry} from '../run.mjs'
import {caseReport} from './proofs.mjs'
import {projectCaseRequests,projectProbeRequests,requestEvidenceComplete} from './request-proof.mjs'

const hostRef=process.env.BLIND_DSH_ELECTRON&&process.env.BLIND_DSH_ROOT?{electron:process.env.BLIND_DSH_ELECTRON,hostRoot:process.env.BLIND_DSH_ROOT}:null
const hostSkip=hostRef?false:'未明示真实宿主；本项不能当作通过'
const complete=r=>requestEvidenceComplete(r.requestEvidence,r.evidence?.events??[],r.host?.requestReferences??[],r.host?.toolReferences??[])
const bare=b=>({index:b.index,kind:b.kind,sourceRef:b.sourceRef,bytes:b.bytes,sha256:b.sha256})

// 负对照仅在可信内存删除/错绑证据，不修改规格、产品或会话输入。
test('N/T 逐请求原审核、来源、装配和冷读引用必须完整留存；缺失原记录或导出链不可过门',{skip:hostSkip},async()=>{
  const frozen=core.freezePackage()
  try{
    for(const id of ['M01','A06']){
      const spec=registry().specs.find(s=>s.id===id),out=await runCase(spec,{frozen,hostRef}),e=out.evidence,r=caseReport(spec,out,frozen),ledger=r.requestEvidence
      assert.equal(r.ok,true,id);assert.equal(complete(r),true,id);assert.equal(e.usage.externalRequests,0);assert.equal(ledger.requests.length,e.usage.scriptedRequests);assert.equal(ledger.requests.filter(x=>x.kind==='request').length,e.usage.requests)
      for(const actual of e.events.filter(x=>['request','host/preparation-request'].includes(x.kind))){
        const saved=ledger.requests.find(x=>x.event.seq===actual.seq);assert.ok(saved&&saved.sent===actual.sent&&saved.external===false&&saved.session===saved.event.session)
        if(actual.audit){assert.deepEqual(saved.logicalAudit.blocks.map(bare),actual.audit.blocks);assert.equal(saved.logicalAudit.bytes,actual.audit.bytes);assert.equal(saved.logicalAudit.sha256,actual.audit.sha256)}
        if(actual.rawAudit){assert.deepEqual(saved.rawAudit.blocks.map(bare),actual.rawAudit.blocks);assert.equal(saved.rawAudit.sha256,actual.rawAudit.sha256);assert.equal(saved.rawAudit.blocks.filter(b=>b.origin.type==='message').length,saved.persistence.messageCount);assert.ok(saved.rawAudit.blocks.filter(b=>b.origin.type==='message').every(b=>b.origin.persisted?.eventSha256))}
        if(actual.assemblyProof)assert.deepEqual(saved.assemblyProof.refs.map(x=>({mode:x.mode,path:x.path,sha256:x.sha256})),actual.assemblyProof.refs.map(x=>({mode:x.mode,path:x.path,sha256:x.sha256})))
      }
      if(id==='A06'){assert.ok(ledger.requests.every(x=>x.rawAudit===null&&x.persistence===null&&x.assemblyProof===null));continue}
      assert.ok(ledger.counts.preparation>0&&ledger.counts.real===ledger.requests.length&&ledger.counts.mappedLogicalBlocks===ledger.counts.logicalBlocks)
      const target=x=>x.events.findLast(ev=>ev.kind==='request'&&ev.assemblyProof?.refs.some(q=>q.hostCallId)),prep=x=>x.events.find(ev=>ev.kind==='host/preparation-request')
      for(const [name,mutate] of [
        ['删辅助请求原审核',x=>delete prep(x).rawAudit],['删原逻辑审核块',x=>target(x).audit.blocks.pop()],['删原实际块',x=>target(x).rawAudit.blocks.pop()],['删真实装配映射',x=>target(x).assemblyProof.refs.pop()],['错绑原装配源',x=>{target(x).assemblyProof.refs[0].rawSourceId='unobserved-source'}],['删冷读请求',x=>x.hostPersistence.requestRefs.pop()],['删逐消息冷读',x=>x.hostPersistence.requestRefs.find(y=>y.messageRefs.length).messageRefs.pop()],['错绑原请求',x=>{target(x).requestId='other-request'}]
      ]){const copy=structuredClone(e);mutate(copy);assert.equal(projectCaseRequests(copy).ok,false,name)}
      const noRaw=structuredClone(e);delete prep(noRaw).rawAudit;assert.equal(caseReport(spec,{...out,evidence:noRaw},frozen).ok,false,'实际判分与原退出审计虽曾成功，缺正式逐块留存仍不准过 Z')
      for(const [name,mutate] of [
        ['删导出请求',x=>x.requestEvidence.requests.pop()],['删实际审核块',x=>x.requestEvidence.requests.find(y=>y.rawAudit).rawAudit.blocks.pop()],['删源类别',x=>delete x.requestEvidence.requests.find(y=>y.rawAudit).rawAudit.blocks[0].origin.sourceKind],['删映射',x=>x.requestEvidence.requests.find(y=>y.assemblyProof).assemblyProof.refs.pop()],['删逐消息冷读摘要',x=>delete x.requestEvidence.requests.find(y=>y.persistence).rawAudit.blocks.find(b=>b.origin.type==='message').origin.persisted],['错 request/event 链',x=>{x.evidence.events.find(y=>y.kind==='request').requestId='request-other'}],['删实际工具调用关联',x=>{x.host.toolReferences=[]}],['错装配路径',x=>{x.requestEvidence.requests.find(y=>y.assemblyProof).assemblyProof.refs[0].path=[]}]
      ]){const copy=structuredClone(r);mutate(copy);assert.equal(complete(copy),false,name)}
    }
  }finally{frozen.verify();frozen.cleanup()}
})

test('真实宿主探针逐块留存正向与阻断候选，阻断和冷读锚不得靠汇总数补造',{skip:hostSkip},async()=>{
  const frozen=core.freezePackage()
  try{
    const raw=await core.probeHost(frozen,hostRef),ledger=projectProbeRequests(raw);assert.equal(raw.ok,true);assert.equal(ledger.ok,true,ledger.code);assert.equal(requestEvidenceComplete(ledger),true);assert.equal(raw.externalRequests,0)
    const actual=raw.requests.filter(r=>r.adapter===true),blocked=actual.filter(r=>r.sent===false);assert.equal(ledger.requests.length,actual.length);assert.equal(ledger.counts.blocked,blocked.length);assert.ok(blocked.length>=3);assert.ok(ledger.requests.filter(r=>r.blocked).every(r=>r.sent===false&&r.violations.length&&r.sharedRequest.auditOk===false))
    for(const [i,row] of ledger.requests.entries()){assert.deepEqual(row.rawAudit.blocks.map(bare),actual[i].audit.blocks);assert.equal(row.rawAudit.sha256,actual[i].finalInputSha256);assert.equal(row.rawAudit.bytes,actual[i].finalInputBytes);assert.equal(row.persistence.stepAnchor.sha256,actual[i].stepAnchor.sha256);assert.equal(row.persistence.headerAnchor.sha256,actual[i].headerAnchor.sha256);assert.equal(row.coreEventId,null)}
    for(const [name,mutate] of [['删原探针块',x=>x.requests.find(r=>r.adapter).audit.blocks.pop()],['删共享管线请求',x=>x.sharedPipeline.requests.pop()],['删冷读会话',x=>x.persistedPipeline.pop()]]){const copy=structuredClone(raw);mutate(copy);assert.equal(projectProbeRequests(copy).ok,false,name)}
    for(const [name,mutate] of [['删阻断行',x=>x.requests.splice(x.requests.findIndex(r=>r.blocked),1)],['删实际块',x=>x.requests[0].rawAudit.blocks.pop()],['删共享证明',x=>delete x.requests[0].sharedRequest],['删冷读锚',x=>delete x.requests[0].persistence.stepAnchor],['删冷读会话',x=>x.persistedSessions.pop()]]){const copy=structuredClone(ledger);mutate(copy);assert.equal(requestEvidenceComplete(copy),false,name)}
    // 仅允许结构化来源与指纹，不包含原文本、参数和块内容。
    const forbiddenKeys=new Set(['content','finalInput','sourceId','rawSourceId','text','arguments','entries','payload','request']);const walk=v=>{if(v&&typeof v==='object')for(const [k,x] of Object.entries(v)){assert.ok(!forbiddenKeys.has(k),'不得导出原始内容字段 '+k);walk(x)}};walk(ledger)
  }finally{frozen.verify();frozen.cleanup()}
})
