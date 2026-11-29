// 独立对账脱敏实机日志与原尺寸/摘要，不访问真实 profile、不重新请求模型。
import assert from 'node:assert/strict'
import path from 'node:path'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import { code,readJson,snapshot,sha,assertSessionRedacted,redactScratchIdentifiers,redactor,targetFromEnv } from './isolate.mjs'
import { jsonl,parseSession } from './metrics.mjs'
import { raw,revision,globalAddition,changedValue } from './fixture.mjs'
import { business } from './driver.mjs'

export function verificationArgs(args) {
  if(!args.length)args=['live-high','live-high-resume','live-high-modern-metrics','live-high-legacy-metrics']
  assert.ok([3,4].includes(args.length)&&args.every(n=>/^[a-z0-9-]+$/.test(n)),'用法：verify-live.mjs <live采集> [<实际resume采集>] <新版复算> <旧版复算>')
  return {capture:args[0],resume:args.length===4?args[1]:null,modernStats:args.at(-2),legacyStats:args.at(-1)}
}
// 只选确实完成的真实采集；不为成功的单次 live 制造无授权 resume。
export function selectEvidence({first,supplement=null,ms,ls,capture,resume=null}) {
  assert.equal(first.mode,'live');assert.equal(first.sourceUnchanged,true)
  assert.equal(first.groups.length,2);const only=kind=>{const xs=first.groups.filter(g=>g.kind===kind);assert.equal(xs.length,1);return xs[0]}
  const m0=only('modern'),legacy=only('legacy')
  let modern=m0,modernCapture=first,modernLabel=capture
  if(resume!==null){
    assert.ok(supplement&&supplement.mode==='resume'&&supplement.sourceUnchanged===true,'恢复采集不合法')
    assert.deepEqual(supplement.target,first.target);assert.equal(supplement.groups.length,1)
    modern=supplement.groups[0];assert.equal(modern.kind,'modern');assert.equal(modern.count,m0.count)
    assert.ok(!m0.lastGate&&m0.phases?.some(p=>p.tag==='respond')&&modern.resume?.approvedReceipt?.ok===true&&modern.resume?.before?.status==='working','只允许已批准的同格澄清恢复，成功采集无需恢复')
    const changedId=m0.changed?.decisionId
    assert.ok(typeof changedId==='string'&&changedId&&m0.changed.facts?.contract?.acceptance?.includes(changedValue),'缺原新增验收签卡')
    assert.equal(modern.resume.approvedCard?.decisionId,changedId,'恢复未绑定原新增验收卡')
    assert.equal(modern.resume.approvedReceipt?.decisionId,changedId,'恢复未绑定实际批准回执');assert.equal(modern.resume.before.next,'dispatch')
    modernCapture=supplement;modernLabel=resume
  }else assert.equal(supplement,null)
  assert.equal(modern.ok,true,'新版尚未完成实机链');assert.equal(modern.lastGate?.kind,'human-gate')
  assert.equal(ms.capture,modernLabel,'新版复算不对应实际完成的采集');assert.equal(ls.capture,capture,'旧版复算不对应原 live')
  return {m0,legacy,modern,modernCapture,modernLabel}
}
const indexBy=(xs,f)=>new Map(xs.map(x=>[f(x),x]))
const receiptShape=r=>[r.key,r.seq]
const admissionShape=a=>[a.key,a.seq,a.variant,a.rawIncluded]
// 脱敏后的重构正文核实实际送达/准入；原尺寸和摘要另外与脱敏前冻结变体核对。
export function verifyReceipts(parsed,original,map,{complete=false}={}) {
  assert.deepEqual(parsed.receipts.map(receiptShape),original.receipts.map(receiptShape),'原生收单记录缺失或变更')
  assert.deepEqual(parsed.admissions.map(admissionShape),original.admissions.map(admissionShape),'模型准入记录缺失或变更')
  for(const [i,r]of parsed.receipts.entries()){
    const f=original.receipts[i],entry=map.get(r.key);assert.ok(entry,'收单缺冻结派单')
    const w=entry.wave,variants=['prompt','promptFull'].filter(k=>typeof w[k]==='string'&&sha(w[k])===r.sha256)
    assert.equal(variants.length,1,'原生实际收单未匹配唯一冻结变体')
    const variant=variants[0],facts=variant==='prompt'?entry.facts?.prompt:entry.facts?.full
    assert.equal(f.sha256,variant==='prompt'?w.promptDigest:w.promptFullDigest,'收单原摘要与冻结变体不一致')
    if(facts)assert.deepEqual([f.bytes,f.chars],[facts.bytes,facts.chars],'收单原尺寸不符')
  }
  for(const [i,a]of parsed.admissions.entries()){
    const matching=parsed.receipts.filter(r=>r.key===a.key),f=original.admissions[i]
    assert.equal(matching.length,1,'每个已准入成员 key 必须有唯一原生收单')
    const r=matching[0],originalReceipt=original.receipts.find(x=>x.key===r.key&&x.seq===r.seq)
    assert.ok(r.seq<a.seq,'收单不先于模型准入')
    assert.deepEqual([r.sha256,r.bytes,r.chars],[a.sha256,a.bytes,a.chars],'收单与实际准入不是同一正文')
    assert.deepEqual([originalReceipt.sha256,originalReceipt.bytes,originalReceipt.chars],[f.sha256,f.bytes,f.chars],'收单与准入原摘要/尺寸不一致')
    const w=map.get(a.key).wave;assert.equal(f.sha256,a.variant==='promptFull'?w.promptFullDigest:w.promptDigest,'准入原摘要与冻结变体不一致')
    if(complete)assert.ok(parsed.requests.some(q=>q.key===a.key&&q.responseSeq>a.seq),'已完成链的成员 key 未有实际模型响应')
  }
  const unadmitted=parsed.receipts.filter(r=>!parsed.admissions.some(a=>a.key===r.key)).length
  if(complete)assert.equal(unadmitted,0,'已完成链存在未准入收单')
  return {receipts:parsed.receipts.length,admissions:parsed.admissions.length,unadmitted}
}
function verifyCapture(g,r,metrics,{complete=false}={}) {
  assert.equal(g.sourceUnchanged,true);assert.equal(g.probe.proof.ok,true);assert.equal(g.probe.promptReleased,false);assert.equal(g.safety.outsideSyntheticWrite,'denied')
  const map=new Map()
  for(const tr of g.rawNativeCli){const d=JSON.parse(tr.output);if(!['dispatch-plan','run'].includes(tr.args?.[0]))continue
    for(const w of [...(d.waves??[]),...(d.inflight??[]),...(d.card?.inflight??[])])if(typeof w.prompt==='string'){
      const k=w.dispatchKey??w.key,old=map.get(k)?.wave;if(old)assert.deepEqual([old.prompt,old.promptFull],[w.prompt,w.promptFull]);else map.set(k,{wave:w})
    }
  }
  assert.equal(map.size,metrics.frozen.length,'冻结派单清单遗漏或重复')
  for(const f of metrics.frozen){const entry=map.get(f.key);assert.ok(entry&&!entry.facts);const w=entry.wave;assert.equal(f.prompt.sha256,w.promptDigest);if(f.full)assert.equal(f.full.sha256,w.promptFullDigest);entry.facts=f}
  const observed=[],seen=new Set(),counts={receipts:0,admissions:0,unadmitted:0}
  for(const s of g.rawSessions){assertSessionRedacted(s.jsonl);const rows=jsonl(s.jsonl),parsed=parseSession(rows,{project:'<PROJECT>',target:r.target,map}),m=metrics.sessions.find(x=>x.id===parsed.id)
    assert.ok(m&&!seen.has(parsed.id));seen.add(parsed.id);assert.equal(m.fileSha256,s.sha256);assert.equal(m.role,parsed.role)
    assert.deepEqual(parsed.requests,m.requests,'模型响应 usage 与路由逐事件对账')
    assert.deepEqual(parsed.incompleteSteps,m.incompleteSteps)
    assert.equal(parsed.usageMissing,m.usageMissing)
    assert.deepEqual(parsed.tools.map(t=>[t.name,t.resultSeq,t.error]),m.tools.map(t=>[t.name,t.resultSeq,t.error]))
    const actual=verifyReceipts(parsed,m,map,{complete});for(const k of Object.keys(counts))counts[k]+=actual[k]
    for(const a of m.admissions){
      const w=map.get(a.key).wave,p=w[a.variant]
      if(g.kind==='modern'){
        const b=business(p);assert.doesNotMatch(b,/draftLabel|archiveTag/)
        for(const clause of revision(g.count).acceptance)assert.ok(b.includes(clause),'漏现行验收')
        if(a.rawIncluded){assert.ok(p.includes(raw)&&p.includes(revision(g.count).quote));if(b.includes(globalAddition))assert.ok(p.includes('现增加可核对的验收：'+globalAddition));if(b.includes(changedValue))assert.ok(p.includes('现新增实际不足：'+changedValue))}
      }
    }
    observed.push(parsed)
  }
  assert.equal(observed.length,metrics.sessions.length);assert.ok(observed.some(s=>s.role==='lead'&&s.requests.length>0),'缺真实 Lead')
  // 旧版预算内可能在收单/模型前停止；但已正式登记的成员报告必须有实际准入及响应。
  for(const o of metrics.observations.filter(o=>o.accepted))assert.ok(observed.some(s=>s.role===o.role&&s.admissions.some(a=>a.key===o.key&&s.requests.some(q=>q.key===a.key&&q.responseSeq>a.seq))),'已登记成员缺实际响应证据')
  return {summary:{modelMessages:observed.reduce((n,s)=>n+s.requests.length,0),usageMissing:observed.reduce((n,s)=>n+s.usageMissing,0),incomplete:observed.reduce((n,s)=>n+s.incompleteSteps.length,0),roles:[...new Set(observed.map(s=>s.role))],...counts},observed,map}
}
// 本例成功链的预期：两首派、三次组合通过（初始/全局/done）、一次缺 proofTag 挑战、两返工、末次组合通过。
export function verifyModernMembers({observed,map},metrics) {
  const obs=metrics.observations.filter(o=>o.accepted),byKey=indexBy(obs,o=>o.key)
  assert.equal(byKey.size,obs.length,'正式成员结论重复 key')
  const expected={owner:4,challenger:5,expert:4}
  const admissions=observed.flatMap(s=>s.admissions.map(a=>({...a,role:s.role,session:s.id})))
  for(const [role,n]of Object.entries(expected)){
    assert.equal(obs.filter(o=>o.role===role).length,n,'缺该场景所需 '+role+' 正式结论')
    assert.equal(admissions.filter(a=>a.role===role).length,n,'缺该场景所需 '+role+' 实际准入')
  }
  const keys=xs=>[...xs].sort()
  assert.deepEqual(keys(admissions.map(a=>a.key)),keys(byKey.keys()),'预期成员 key 与实际准入不一致')
  assert.deepEqual(keys(map.keys()),keys(byKey.keys()),'冻结派单与正式成员 key 不一致')
  for(const a of admissions){assert.equal(a.role,byKey.get(a.key).role);assert.equal(a.role,map.get(a.key).wave.role)}
  const owner=obs.filter(o=>o.role==='owner')
  for(const o of owner){const own=o.checks[o.package];assert.equal(o.outcome,'delivered');assert.deepEqual(own.missedEffective,[]);assert.equal(own.existingHotReloadLost,false);assert.equal(own.existingChanged,false);assert.equal(own.prohibitionViolation,false);assert.deepEqual(own.staleFields,[])}
  assert.equal(obs.filter(o=>o.role==='challenger'&&o.outcome==='accept').length,4)
  assert.equal(obs.filter(o=>o.role==='expert'&&o.outcome==='accept').length,4)
  const reworks=obs.filter(o=>o.role==='challenger'&&o.outcome==='rework');assert.equal(reworks.length,1);assert.ok(Object.values(reworks[0].checks).every(c=>c.missedEffective.includes('proofTag')))
  for(const pkg of ['alpha','beta']){
    const rounds=admissions.filter(a=>a.role==='owner'&&byKey.get(a.key).package===pkg).sort((a,b)=>parseInt(a.key.slice(1))-parseInt(b.key.slice(1)))
    assert.equal(rounds.length,2);assert.equal(rounds[0].rawIncluded,true);assert.equal(rounds[0].variant,'prompt')
    if(pkg==='alpha'){assert.equal(rounds[1].variant,'prompt');assert.equal(rounds[1].rawIncluded,false);assert.equal(rounds[0].session,rounds[1].session)}
    else{assert.equal(rounds[1].variant,'promptFull');assert.equal(rounds[1].rawIncluded,true);assert.notEqual(rounds[0].session,rounds[1].session)}
  }
  assert.ok(admissions.filter(a=>['challenger','expert'].includes(a.role)).every(a=>a.rawIncluded),'独立评审/裁决缺相关原话')
}
export function verifyLiveEvidence({first,supplement,ms,ls,capture,resume,current,redactCheck=redactScratchIdentifiers}) {
  for(const r of [first,...(supplement?[supplement]:[]),ms,ls]){assert.equal(r.source,current.sourceSha256);assert.deepEqual(r.docs,current.docs)}
  // 首次停止的新版原日志在恢复分支也必须通过分片脱敏审计。
  for(const r of [first,...(supplement?[supplement]:[])])for(const g of r.groups)for(const s of g.rawSessions)assertSessionRedacted(s.jsonl,redactCheck)
  const {m0,legacy,modern,modernCapture}=selectEvidence({first,supplement,ms,ls,capture,resume})
  const m=verifyCapture(modern,modernCapture,ms.metrics,{complete:true}),l=verifyCapture(legacy,first,ls.metrics)
  assert.equal(m0.count,96);assert.equal(m0.revisions.length,m0.count);for(const [i,r]of m0.revisions.entries())assert.deepEqual(r.current,revision(i+1).acceptance)
  assert.ok(m0.cardPresentation.containsRaw&&m0.cardPresentation.choices.every(c=>c.visible))
  for(const p of [m0.global,m0['done-only']]){assert.equal(p.sameBytes,true);assert.equal(p.before.passed,false)}
  assert.equal(m0.sameByteAcceptance.gate.passed,true)
  assert.equal(new Set([m0.firstGate,m0.global.gate,m0['done-only'].gate].map(g=>g.decisionId)).size,3)
  verifyModernMembers(m,ms.metrics)
  return {ok:true,meaning:'实际日志及机械判据对账；不替代人工语义评估',modernCapture:resume??capture,modern:m.summary,legacy:l.summary,legacyFlowError:legacy.error??null,legacyMeasurementComplete:ls.measurementComplete}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {capture,resume,modernStats,legacyStats}=verificationArgs(process.argv.slice(2)),load=n=>readJson(path.join(code,'../results',n+'.json'))
  const first=load(capture),supplement=resume?load(resume):null,ms=load(modernStats),ls=load(legacyStats)
  for(const s of [ms,ls]){assert.match(s.capture,/^[a-z0-9-]+$/);assert.equal(s.captureSha256,sha(readFileSync(path.join(code,'../results',s.capture+'.json'))),'复算未对应原采集文件')}
  const target=process.env.TWR_INTENT_E2E_TARGET?targetFromEnv(process.env,{live:false}):null
  if(target)assert.deepEqual([target.model,target.reasoningEffort],[first.target.model,first.target.reasoningEffort])
  console.log(JSON.stringify(verifyLiveEvidence({first,supplement,ms,ls,capture,resume,current:snapshot(),...(target?{redactCheck:redactor({},target)}:{})}),null,2))
}
