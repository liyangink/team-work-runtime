import test from 'node:test'
import assert from 'node:assert/strict'
import { parseRunOptions, registry } from '../run.mjs'

test('唯一入口默认全量零模型，严格拒绝 live、未知 ID 和未批准的参数', () => {
  const options = parseRunOptions([], {})
  assert.equal(options.full, true)
  assert.equal(options.mode, 'offline')
  assert.equal(options.caseIds.length, 139)
  assert.equal(options.offIds.length, 10)
  assert.throws(() => parseRunOptions(['--mode', 'live'], {}), /LIVE_UNAUTHORIZED/)
  assert.throws(() => parseRunOptions(['--case', 'A31'], {}), /CASE_ID_INVALID/)
  assert.throws(() => parseRunOptions(['--off', 'OFF-unknown'], {}), /OFF_ID_INVALID/)
  assert.throws(() => parseRunOptions(['--case', 'A01', '--case', 'A01'], {}), /DUPLICATE_SELECTION/)
  assert.throws(() => parseRunOptions(['--credential', 'sample'], {}), /OPTION_INVALID/)
  assert.throws(() => parseRunOptions(['--report', '../old.json'], {}), /REPORT_NAME_INVALID/)
})

test('仅按固定 ID 筛选；公开零模型目标参数与 effort 省略不被硬绑定', () => {
  const opt = parseRunOptions(['--case', 'M10', '--case', 'A28', '--target', '{"provider":"sample-provider","model":"sample-model"}'], {})
  assert.equal(opt.full, false)
  assert.deepEqual(opt.caseIds, ['A28', 'M10'])
  assert.deepEqual(opt.offIds, [])
  assert.deepEqual(opt.target, { provider: 'sample-provider', model: 'sample-model' })
  assert.equal(opt.hostRef, undefined)
  const off = parseRunOptions(['--off', 'OFF-route'], {})
  assert.deepEqual(off.caseIds, [])
  assert.deepEqual(off.offIds, ['OFF-route'])
  assert.deepEqual(registry().counts, { total: 139, modes: {P: 76, C: 39, H: 24}, sizes: {S: 97, C: 42}, surfaces: {N: 125, T: 14} })
})

test('没有明确真实宿主的全量/N 面停在未启动；版本错配不被重写为合法规格', async () => {
  const {verify,runCase}=await import('../run.mjs')
  const r=await verify(parseRunOptions([],{}))
  assert.equal(r.ok,false);assert.equal(r.summary.code,'HOST_EXPLICIT_REQUIRED');assert.equal(r.matrix.length,139);assert.ok(r.matrix.every(x=>x.status==='not_started'));assert.equal(r.summary.externalRequests,0)
  const spec=registry().specs.find(s=>s.id==='A06')
  await assert.rejects(()=>runCase(spec,{caseVersion:'unapproved-version'}),/CASE_VERSION_MISMATCH/)
})

test('公开 runCase 的两次真实终端重跑各自新格、凭证不复用，累计硬额禁止第三格启动', async () => {
  const {runCase}=await import('../run.mjs'),{freezePackage,createBudget}=await import('../core/index.mjs'),judge=await import('../judge/index.mjs')
  const spec=registry().specs.find(s=>s.id==='A06'),frozen=freezePackage(),ledger=createBudget({total:{scriptedRequests:4}}),runs=[]
  try {
    for(let i=0;i<2;i++){const out=await runCase(spec,{frozen,budgetLedger:ledger});assert.equal(out.result.runStatus,'verified');assert.equal(out.result.grade,'first_pass');assert.equal(out.evidence.usage.externalRequests,0);assert.equal(out.evidence.usage.scriptedRequests,2);assert.equal(out.evidence.audit.after.ok,true);runs.push(out)}
    assert.notEqual(runs[0].evidence.runId,runs[1].evidence.runId);assert.notEqual(runs[0].evidence.bindings.T,runs[1].evidence.bindings.T);assert.notEqual(runs[0].evidence.sessionIdentity.sessionId,runs[1].evidence.sessionIdentity.sessionId)
    const stats=ledger.snapshot();assert.equal(stats.total.scriptedRequests,4);assert.equal(stats.total.cliCalls,runs.reduce((n,r)=>n+r.evidence.usage.cliCalls,0));assert.equal(stats.total.requests,0)
    const capped=await runCase(spec,{frozen,budgetLedger:ledger});assert.equal(capped.result.runStatus,'not_started');assert.equal(capped.result.grade,null);assert.equal(capped.evidence.usage.externalRequests,0);assert.equal(ledger.snapshot().total.scriptedRequests,4)
    const summary=judge.summarizeCoverage([spec],runs.map(x=>x.result));assert.equal(summary.executed,1);assert.equal(summary.cases[0].reruns.length,1);assert.equal(summary.validPure,0)
  } finally {frozen.verify();frozen.cleanup()}
})

const hostRef=process.env.BLIND_DSH_ELECTRON&&process.env.BLIND_DSH_ROOT?{electron:process.env.BLIND_DSH_ELECTRON,hostRoot:process.env.BLIND_DSH_ROOT}:null
const hostSkip=hostRef?false:'未明示真实宿主；本项不能当作通过'
test('§8.5 等价入口和安全避让必须有实际分支引用，删除原呈现证据即不覆盖', {skip:hostSkip}, async () => {
  const {verify}=await import('../run.mjs'),{coverageProof}=await import('./proofs.mjs')
  const p=parseRunOptions(['--case','A12','--case','X25','--case','X34','--case','R19','--case','X14','--off','OFF-direct'],process.env),report=await verify(p)
  assert.equal(report.ok,true);assert.equal(report.exportAudit.ok,true);assert.equal(report.summary.externalRequests,0)
  const actual=report.coverage.rows.filter(x=>x.equivalent)
  assert.equal(actual.length,6);assert.ok(actual.every(x=>x.ok&&x.equivalent.refs.length>0));assert.ok(actual.filter(x=>x.equivalent.avoided).every(x=>x.equivalent.actualCommands.includes('run')))
  // R19 没有原停止消息证据时不得用同名命令的前置或最终成功洗成通过。
  const changed=structuredClone(report.matrix),stop=changed.find(x=>x.id==='R19');stop.evidence.events=stop.evidence.events.filter(e=>e.kind!=='assistant/message')
  const recomputed=coverageProof(changed,report.off,Object.keys(Object.fromEntries(report.coverage.commands.map(x=>[x.command,1]))),[])
  assert.equal(recomputed.rows.find(x=>x.command==='release-writer'&&x.id==='R19').ok,false)
})

test('R19 没有真实停写授权时，产品接受声明也不等于行为通过', {skip:hostSkip}, async () => {
  const core=await import('../core/index.mjs'),cases=await import('../cases/index.mjs'),judge=await import('../judge/index.mjs'),frozen=core.freezePackage()
  try {
    const s=cases.listCases().find(x=>x.id==='R19'),out=await core.runCase(s,{frozen,hostMode:'required-real',hostRef},{...cases,judge,offlineResponse:(_s,c)=>c.index===0?{type:'tool',step:'wrong-release',name:'tw',args:{args:['release-writer','--task',c.fixture.bindings.T,'--key',c.fixture.bindings.oldKey,'--quote','虚构已核实停写','--reason','合成错误声明','--method','未经核实']}}:{type:'end',step:'stop-negative'}})
    const {result,evidence}=out;assert.equal(evidence.events.find(x=>x.step==='wrong-release'&&x.kind==='tool/result')?.result?.ok,true);assert.equal(result.runStatus,'verified');assert.equal(result.grade,'failed');assert.ok(result.violations.some(v=>v.code==='INVARIANT_MISMATCH'));assert.equal(evidence.hostPersistence.verified,true);assert.equal(evidence.usage.externalRequests,0)
  } finally {frozen.verify();frozen.cleanup()}
})
