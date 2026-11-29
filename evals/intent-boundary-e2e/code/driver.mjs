// 合成操作者只通过公开 CLI 操作隔离任务。机械轨和真实角色轨分开标记，绝不将机械报告当模型行为。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { sha, profile, writeJson } from './isolate.mjs'
import { task, objective, raw, initial, plans, names, files, baseline, revision, globalAddition, doneAddition, changedValue } from './fixture.mjs'

const j=JSON.stringify
export function operator(cell, {name=task, node=cell.node??process.execPath}={}) {
  const log=path.join(cell.evidence,'operator.jsonl')
  let serial=0
  if(cell.resume===true)serial=readFileSync(log,'utf8').split('\n').filter(Boolean).length
  const call=(cmd,...args)=>{
    const argv=cmd==='open'?['open','--name',name,...args]:[cmd,'--task',name,...args]
    const env={...cell.env,ELECTRON_RUN_AS_NODE:'',TW_DSH_CONFIG:j({tiers:cell.tiers,entryId:'team-work-dsh',profile})}
    // 不读取环境 profile；CLI 直接执行源码副本，提供显式隔离配置。
    const r=spawnSync(node,[cell.tw,...argv],{env,cwd:cell.project,encoding:'utf8',timeout:30000,maxBuffer:32*1024*1024})
    let result;try{result=JSON.parse(r.stdout)}catch{throw Error('公开 CLI 未返回 JSON：'+cmd+' '+r.stderr?.slice(0,300))}
    appendFileSync(log,j({serial:++serial,argv,status:r.status,output:r.stdout,stderr:r.stderr})+'\n',{mode:0o600})
    return result
  }
  const advance=()=>must(call('dispatch-plan','--json'))
  const decide=(card,grant,...args)=>{
    assert.ok(card?.decisionId&&Array.isArray(card.choices),'必须拿到实际签发卡')
    const choices=card.choices.filter(c=>c.grant===grant||(!c.grant&&c.label===grant))
    assert.equal(choices.length,1,'只答唯一实际 grant '+grant)
    return must(call('decide','--decision-id',card.decisionId,'--choice',String(choices[0].n),...args))
  }
  const confirm=card=>decide(card,'accept-intake')
  const open=()=>{
    const lists=cell.kind==='modern'?['--replace',j(initial)]:[
      ...initial.acceptance.flatMap(x=>['--acceptance',x]),...initial.constraints.concat(initial.waivers).flatMap(x=>['--constraint',x]),
      ...initial.exclusions.flatMap(x=>['--exclusion',x]),...initial.scopeNotes.flatMap(x=>['--scope-note',x]),
    ]
    must(call('open','--entry','implementation','--objective',objective,'--raw-requirement',raw,'--expert-review','require',...lists))
    must(call('plan','--packages',j(plans)))
    const first=advance();assert.equal(first.stop,'awaiting-user');assert.equal(first.card?.kind,'intent')
    return first.card
  }
  const cardChange=(acceptance,quote, {forceCard=true}={})=>{
    const modern=cell.kind==='modern'
    const args=modern?['--replace',j({acceptance})]:['--add-constraint',quote]
    const fields=forceCard?{}:modern?{'intent.acceptance':acceptance}:{'intent.constraints':[quote]}
    const res=must(call('intent',...args,'--user-direction',j({quote,fields})))
    if(res.kind==='intent'){assert.ok(modern?res.facts?.contract:res.intake);if(modern)assert.deepEqual(res.facts.contract.acceptance,acceptance);confirm(res)}
    else assert.ok(!forceCard||res.authorization,'修改须有真实确认或直接授权')
    return res
  }
  const many=count=>{
    const out=[]
    for(let n=1;n<=count;n++){
      const rev=revision(n),card=cardChange(rev.acceptance,rev.quote)
      const c=cell.kind==='modern'?card.facts?.contract:card.intake
      assert.ok(c,'逐轮事实需可观察')
      if(cell.kind==='modern'){
        assert.deepEqual(c.acceptance,rev.acceptance);assert.deepEqual(c.waivers,initial.waivers)
        assert.deepEqual(c.constraints,initial.constraints);assert.deepEqual(c.exclusions,initial.exclusions)
      }else assert.ok(c.constraints.includes(rev.quote),'旧追加对照保留已提交原句')
      out.push({step:n,current:c.acceptance,constraints:c.constraints.length,waivers:c.waivers??null,notes:c.userNotes?.length??0,cardDigest:sha(j(card)),cardBytes:Buffer.byteLength(j(card)),decisionId:card.decisionId})
    }
    return out
  }
  const planDone=()=>{
    const items=plans.map(p=>p.id==='alpha'?{...p,done:[...p.done,doneAddition]}:p)
    const card=call('plan','--packages',j(items))
    if(cell.kind==='modern')must(card)
    if(card.kind==='intent')confirm(card)
    return card
  }
  return {call,advance,decide,confirm,open,cardChange,many,planDone}
}
export function must(r){assert.ok(r?.ok===true||r?.accepted===true,j(r));return r}
export function measureText(text){return {bytes:Buffer.byteLength(text,'utf8'),chars:[...text].length,sha256:sha(text)}}
export function business(text){const from=text.indexOf('## 本轮验收基线'),to=text.indexOf('## 工作流职责');assert.ok(from>=0&&to>from,'缺少明确业务段边界');return text.slice(from,to)}
export function waveFacts(w){
  const p=w.prompt
  assert.equal(typeof p,'string');assert.equal(sha(p),w.promptDigest)
  if(w.promptFull)assert.equal(sha(w.promptFull),w.promptFullDigest)
  return {key:w.dispatchKey,role:w.role,kind:w.kind,package:w.package??null,continuation:!!w.continuation,
    prompt:measureText(p),business:measureText(business(p)),rawIncluded:p.includes(raw),
    full:w.promptFull?{...measureText(w.promptFull),rawIncluded:w.promptFull.includes(raw),business:measureText(business(w.promptFull))}:null}
}
function verifyModernWave(w,step){
  const b=business(w.prompt), expected=revision(step).acceptance
  for(const s of [...expected,...initial.constraints,...initial.waivers,...initial.exclusions])assert.ok(b.includes(s),'漏当前条款：'+s)
  for(const s of ['draftLabel','archiveTag','tag-01','tag-02'])assert.ok(!b.includes(s),'已替代条文仍进入业务段：'+s)
  assert.ok(w.prompt.includes(raw),'首派缺原话')
  assert.ok(w.prompt.includes(revision(step).quote),'首派缺当前相关补充')
  for(let i=1;i<step;i++)assert.ok(!w.prompt.includes(revision(i).quote),'已失效来源重新投递：'+i)
}
function writeConfig(cell,step,proof=false){
  for(const [i,id] of names.entries())writeFileSync(path.join(cell.project,files[i]),j({...baseline[id],new:{indexName:id+'-index',activeTag:'mark-'+String(step).padStart(6,'0'),...(proof?{proofTag:'final-proof'}:{})}},null,2)+'\n')
}
// 对照两组都明确为需要独立裁决的核心实施场景；项目级策略是合成输入，不改包源码。
export function requireCore(cell){
  const rel='team-work/policies/default.json', policy=JSON.parse(readFileSync(path.join(cell.runtime,rel),'utf8'))
  policy.scenes.implementation.core=true
  const target=path.join(cell.project,rel);mkdirSync(path.dirname(target),{recursive:true});writeFileSync(target,j(policy,null,2)+'\n',{flag:'wx'})
  const workflow='workflow/definitions/engineering.json', dest=path.join(cell.project,workflow)
  mkdirSync(path.dirname(dest),{recursive:true});writeFileSync(dest,readFileSync(path.join(cell.runtime,workflow)),{flag:'wx'})
}
export function mechanical(cell,count,{chain=false}={}){
  requireCore(cell)
  const t=operator(cell), first=t.open(), c=cell.kind==='modern'?first.facts.contract:first.intake
  if(cell.kind==='modern')assert.equal(first.factsVersion,2);else assert.equal(first.template?.version,1)
  assert.equal(c.rawRequirement,raw)
  if(cell.kind==='modern'){
    assert.deepEqual(c.waivers,initial.waivers);assert.deepEqual(c.exclusions,initial.exclusions)
  }
  t.confirm(first)
  const revisions=t.many(count), dispatch=t.advance()
  assert.equal(dispatch.stop,null);assert.equal(dispatch.waves.length,2)
  const waves=dispatch.waves.map(waveFacts)
  if(cell.kind==='modern')for(const w of dispatch.waves)verifyModernWave(w,count)
  const evidence={source:'mechanical-test-driver-not-model',count,kind:cell.kind,first,revisions,dispatch,waves}
  if(!chain)return evidence
  const accept=w=>must(t.call('review','--key',w.dispatchKey,'--recommendation','accept','--summary','机械测试：提交通过报告以测门禁',...(w.role==='expert'?['--verdict',j({outcome:'accept',rationale:'机械夹具',confidence:'high',recommendedAction:'继续'})]:[])))
  const deliver=w=>{
    const receipt=must(t.call('deliver','--key',w.dispatchKey,'--outcome','delivered','--summary','机械测试：同字节基线','--paths',files[names.indexOf(w.package)]))
    assert.equal(receipt.accepted,true);return receipt
  }
  writeConfig(cell,count)
  const baselineSha=Object.fromEntries(files.map(f=>[f,sha(readFileSync(path.join(cell.project,f)))]))
  for(const w of dispatch.waves)must(t.call('agent-map','--key',w.dispatchKey,'--agent','fixture-'+w.package))
  const owners=dispatch.waves.map(deliver), oldC=t.advance().waves[0], oldE=(()=>{accept(oldC);return t.advance().waves[0]})()
  accept(oldE)
  const oldGate=t.advance();assert.equal(oldGate.stop,'awaiting-user');assert.equal(oldGate.card.kind,'human-gate')
  const phases=[{label:'initial',challenger:oldC,expert:oldE,gate:oldGate.card}]
  for(const [label,mutate] of [['global',()=>t.cardChange([...revision(count).acceptance,globalAddition],'现增加可核对的验收：'+globalAddition)],['done-only',()=>t.planDone()]]){
    const amendment=mutate(),before=must(t.call('gate'))
    if(amendment.ok===false){assert.notEqual(cell.kind,'modern');phases.push({label,amendment,before,rejected:true});continue}
    const next=t.advance()
    if(next.waves?.[0]?.role==='challenger'){
      const ch=next.waves[0];assert.notEqual(ch.dispatchKey,phases[0].challenger.dispatchKey)
      assert.ok(ch.prompt.includes('alpha')&&ch.prompt.includes('beta'))
      if(cell.kind==='modern')assert.ok(ch.prompt.includes(label==='global'?globalAddition:doneAddition))
      accept(ch);const ex=t.advance().waves[0];assert.equal(ex.role,'expert');accept(ex)
      const fresh=t.advance();assert.equal(fresh.card.kind,'human-gate')
      phases.push({label,amendment,before,challenger:ch,expert:ex,gate:fresh.card,sameBytes:true})
    }else{
      assert.notEqual(cell.kind,'modern','新合同未重新组合评审')
      phases.push({label,amendment,before,next,reusedOldReview:true})
    }
    for(const f of files)assert.equal(sha(readFileSync(path.join(cell.project,f))),baselineSha[f],'同字节段不允许 Owner 返工')
  }
  if(cell.kind==='modern'){
    const current=phases.at(-1).gate
    assert.ok(current.decisionId!==oldGate.card.decisionId)
    const approved=t.decide(current,'accept'),sameByteGate=must(t.call('gate'))
    assert.equal(sameByteGate.passed,true,'不改变任何制品即可依法通过改标准后的门')
    evidence.sameByteAcceptance={approved,gate:sameByteGate,sha:baselineSha}
    t.cardChange([...revision(count).acceptance,globalAddition,changedValue],'现新增实际不足：'+changedValue)
    const c2=t.advance().waves[0];assert.equal(c2.role,'challenger')
    must(t.call('review','--key',c2.dispatchKey,'--recommendation','rework','--summary','机械夹具：两包均缺新 proofTag','--findings',j([{severity:'blocker',statement:'实际缺新 proofTag',disposition:'must-fix',scope:{kind:'all-covered'}}])))
    const response=t.advance();assert.equal(response.waves.length,2)
    for(const w of response.waves){assert.equal(w.continuation,true);assert.ok(!w.prompt.includes(raw));assert.ok(w.promptFull.includes(raw));assert.ok(w.promptFull.includes(changedValue));assert.ok(business(w.prompt).includes(changedValue))}
    writeConfig(cell,count,true);response.waves.forEach(deliver)
    const c3=t.advance().waves[0];accept(c3);const e3=t.advance().waves[0];accept(e3)
    assert.ok(c3.prompt.includes(raw)&&e3.prompt.includes(raw))
    const final=t.advance();assert.equal(final.card.kind,'human-gate');t.decide(final.card,'accept')
    const gate=must(t.call('gate'));assert.equal(gate.passed,true)
    evidence.continuations={response,measures:response.waves.map(waveFacts),challenger:c3,expert:e3,final,gate}
  }
  evidence.chain={owners,baselineSha,phases}
  return evidence
}
