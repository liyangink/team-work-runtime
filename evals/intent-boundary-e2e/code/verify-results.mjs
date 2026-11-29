// 对已保存的脱敏证据重新核对；不访问模型/真实任务/真实 profile。
import assert from 'node:assert/strict'
import path from 'node:path'
import { code, readJson, snapshot, sha } from './isolate.mjs'
import { initial, raw, revision } from './fixture.mjs'
import { business,measureText } from './driver.mjs'
const base=path.join(code,'../results')
const [matrix='mechanical-evidence',probe='host-probe-final']=process.argv.slice(2)
for(const n of [matrix,probe])assert.match(n,/^[a-z0-9-]+$/)
const data=readJson(path.join(base,matrix+'.json')),host=readJson(path.join(base,probe+'.json')),current=snapshot()
assert.equal(data.mode,'mechanical');assert.equal(host.mode,'probe')
for(const r of [data,host]){assert.equal(r.sourceUnchanged,true);assert.equal(r.source,current.sourceSha256);assert.deepEqual(r.docs,current.docs)}
assert.equal(host.groups.length,2)
for(const g of host.groups){assert.equal(g.ok,true);assert.equal(g.probe.proof.ok,true);assert.equal(g.probe.promptReleased,false);assert.equal(g.probe.proof.bundle,true);assert.equal(g.probe.proof.shellDisabled,true);assert.equal(g.safety.outsideSyntheticWrite,'denied');assert.equal(g.safety.realProfileOpened,false)}
const table=[]
for(const n of [7,17,96])for(const kind of ['modern','legacy']){
  const matches=data.groups.filter(g=>g.kind===kind&&g.count===n);assert.equal(matches.length,1)
  const g=matches[0],m=g.mechanical;assert.equal(g.ok,true);assert.equal(m.revisions.length,n)
  assert.equal(m.source,'mechanical-test-driver-not-model')
  assert.equal(g.sourceSha256,host.groups.find(x=>x.kind===kind).sourceSha256)
  if(kind==='modern'){
    assert.equal(g.sourceSha256,current.sourceSha256)
    assert.deepEqual(m.first.facts.contract.waivers,initial.waivers)
    assert.deepEqual(m.first.facts.contract.exclusions,initial.exclusions)
    m.revisions.forEach((r,i)=>assert.deepEqual(r.current,revision(i+1).acceptance))
  }
  m.dispatch.waves.forEach((w,i)=>{
    assert.deepEqual(measureText(business(w.prompt)),m.waves[i].business,'业务段原值核对')
    if(kind==='modern'){
      assert.ok(w.prompt.includes(raw)&&w.prompt.includes(revision(n).quote))
      for(let step=1;step<n;step++)assert.ok(!w.prompt.includes(revision(step).quote))
      for(const s of revision(n).acceptance)assert.ok(business(w.prompt).includes(s))
    }
  })
  assert.ok(g.operatorMeasurements.rows.length>=n)
  table.push({kind,n,business:m.waves[0].business.bytes,chars:m.waves[0].business.chars,toolP50:g.operatorMeasurements.bytes.p50,toolP95:g.operatorMeasurements.bytes.p95})
}
const modern=data.groups.find(g=>g.kind==='modern'&&g.count===7).mechanical
const phases=modern.chain.phases
assert.deepEqual(phases.map(x=>x.label),['initial','global','done-only'])
assert.equal(new Set(phases.map(p=>p.challenger.dispatchKey)).size,3)
assert.equal(new Set(phases.map(p=>p.expert.dispatchKey)).size,3)
for(const p of phases.slice(1)){assert.equal(p.sameBytes,true);assert.equal(p.before.passed,false)}
assert.equal(modern.sameByteAcceptance.gate.passed,true)
assert.deepEqual(modern.sameByteAcceptance.sha,modern.chain.baselineSha)
for(const w of modern.continuations.measures){assert.equal(w.continuation,true);assert.equal(w.rawIncluded,false);assert.equal(w.full.rawIncluded,true);assert.deepEqual(w.business,w.full.business)}
assert.equal(modern.continuations.gate.passed,true)
console.log(JSON.stringify({ok:true,hostProbe:'两版零模型预检',matrix:'六格机械验收',modelUsage:null,table},null,2))
