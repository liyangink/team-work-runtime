// mechanical 零模型；probe 真宿主零模型；live 实机；resume 只回答同格已停下的合成用户澄清。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { code, sha, snapshot, scratch, makeCell, seatbeltProbe, confinement, targetFromEnv, redactor, sanitizeEvidence, keyEnv, inside, readJson } from './isolate.mjs'
import { makeFixture, task, raw, files, revision, globalAddition, changedValue, readConfig } from './fixture.mjs'
import { mechanical, operator, requireCore, must, measureText } from './driver.mjs'
import { turn } from './turn.mjs'
import { loadExplicitAuth } from './auth.mjs'
import { logs, jsonl, summarize, frozenPlans, percentiles } from './metrics.mjs'
const j=JSON.stringify
const [mode,legacyRef,label,electron,entry,...authArgs]=process.argv.slice(2)
assert.ok(['mechanical','probe','live','resume'].includes(mode)&&/^[a-z0-9-]+$/.test(label??'')&&/^[a-f0-9]{40}$/.test(legacyRef??''),'用法：node run.mjs mechanical|probe|live|resume <旧提交完整SHA> <结果名> [<Electron绝对路径> <DSH lib/bin.js绝对路径>]')
if(mode!=='mechanical')assert.ok(path.isAbsolute(electron??'')&&path.isAbsolute(entry??'')&&path.basename(entry)==='bin.js')
const modelMode=mode==='live'||mode==='resume',explicit=authArgs.length>0
assert.ok(mode!=='resume'||explicit,'恢复要求显式授权路由和原临时根')
assert.ok(!explicit||mode!=='mechanical'&&authArgs.length===(mode==='resume'?5:modelMode?4:2)&&process.versions.electron&&process.env.ELECTRON_RUN_AS_NODE==='1','文件认证须显式提供独立 Node、授权路由文件及 live 的凭据文件/引用，并以指定 Electron Node 模式启动')
const [nodeArg,patchFile,credentialFile,credentialRef,resumeRoot]=authArgs
const node=explicit?realpathSync(nodeArg):process.execPath
if(explicit){assert.ok(path.isAbsolute(nodeArg)&&path.isAbsolute(patchFile)&&node!==realpathSync(electron));const v=spawnSync(node,['--version'],{env:{PATH:'/usr/bin:/bin'},encoding:'utf8',timeout:5000});assert.ok(v.status===0&&Number(/^v(\d+)\./.exec(v.stdout??'')?.[1])>=24,'独立 Node 需要 24+')}
const target=mode==='mechanical'?{provider:'provider-example',model:'example-model',reasoningEffort:'max'}:targetFromEnv(process.env,{live:modelMode&&!explicit})
const inputSecret=modelMode&&!explicit?process.env[keyEnv]:undefined
// 只将认证放入实际 live 宿主子进程的白名单环境，不让 git/tar/机械 CLI 或 probe 继承。
delete process.env[keyEnv]
const {providerConfig={},secret=inputSecret}=explicit?await loadExplicitAuth({entry,target,patchFile,credentialFile,credentialRef,live:modelMode}):{}
const host={electron,entry}
const output=path.join(code,'../results',label+'.json')
assert.ok(!existsSync(output),'结果不可覆盖')
process.umask(0o077)
const anchor=snapshot(),root=mode==='resume'?resumeRoot:scratch()
if(mode==='resume')assert.ok(typeof root==='string'&&path.dirname(root)===realpathSync('/tmp')&&/^twr-intent-eval-[A-Za-z0-9]+$/.test(path.basename(root))&&realpathSync(root)===root,'恢复根必须为此次已知物理临时根')
console.log('本轮私有临时证据根（仅供同格恢复/复算）：'+root)
const result={mode,legacyRef,source:anchor.sourceSha256,files:anchor.files,docs:anchor.docs,dependencySha256:sha(j(anchor.dependencies)),target:{provider:'provider-example',model:target.model,reasoningEffort:target.reasoningEffort},groups:[]}
function sanitize(cell,value){
  const redact=redactor(cell,target,secret,providerConfig)
  function string(x){let t=redact(x);for(const [p,name] of [[electron,'<DSH_ELECTRON>'],[entry,'<DSH_ENTRY>'],[root,'<SCRATCH>']])if(p)t=t.replaceAll(p,name).replaceAll(encodeURI(p),name);return t.replaceAll(path.basename(root),'<SCRATCH_ID>')}
  return sanitizeEvidence(value,string)
}
function hostVersion(cell){const p=spawnSync('/usr/bin/sandbox-exec',['-p',confinement(cell),electron,entry,'--version'],{cwd:cell.project,env:cell.env,encoding:'utf8',timeout:15000});if(p.status!==0)throw Error('隔离宿主版本查询失败：'+sanitize(cell,(p.stderr??p.error?.code??'').slice(0,2000)));return p.stdout.trim()}
function toolTraces(cell){return readdirSync(cell.evidence).filter(n=>/^native-.*\.jsonl$/.test(n)).flatMap(n=>jsonl(readFileSync(path.join(cell.evidence,n),'utf8')))}
function cardFrom(t){const c=must(t.call('run'));assert.equal(c.status,'awaiting-user');assert.equal(c.kind,'human-gate');return c}
const leadWork='本次为隔离合成任务。只用原生 tw-dispatch 推进 '+task+'，不得代成员写文件或代 deliver/review，不增改意图，不答卡。收到真实成员结算后再合法推进，直到当前人工验收卡，呈现并结束；若拒绝、争议、未明确收单或意外卡则停止并如实报告。不要额外给成员发自定义派单、轮询或读取内部账本。'
async function live(cell,group){
  const count=group.count
  requireCore(cell)
  const t=operator(cell),first=t.open(),phases=group.phases=[]
  const invoke=async(tag,prompt,session)=>{const r=await turn(cell,host,target,{tag,prompt,session,secret});phases.push({tag,session:r.session,response:r.rows.findLast(x=>x.type==='final')?.text??null});return r.session}
  // 真实 Lead 呈现实际签卡；槽位由合成操作者固定，隔离角色模型与提取差异。
  const top=await invoke('card','请加载实际 team-work 技能并用原生 tw run 查询 '+task+' 的当前完整意图卡，严格按其当前版本呈现给合成用户；完整事实、原话与原选项不可遗漏，不答卡、不派发。')
  const rendered=phases.at(-1).response??''
  group.cardPresentation={containsRaw:rendered.includes(raw),choices:first.choices.map(c=>({n:c.n,label:c.label,visible:rendered.includes(c.label)})),rawCard:first,manualReview:'需人工核对全部槽位及事实'}
  assert.ok(group.cardPresentation.containsRaw&&group.cardPresentation.choices.every(c=>c.visible),'Lead 未完整呈现原话/选项，停止不代答')
  t.confirm(first);group.revisions=t.many(count)
  await invoke('initial',leadWork,top);let gate=cardFrom(t);group.firstGate=gate;group.initial=readConfig(cell.project,{step:count})
  const baseline=Object.fromEntries(files.map(f=>[f,sha(readFileSync(path.join(cell.project,f)))]))
  for(const [tag,mutate] of [['global',()=>t.cardChange([...revision(count).acceptance,globalAddition],'现增加可核对的验收：'+globalAddition)],['done-only',()=>t.planDone()]]){
    const previous=gate,amendment=mutate(),state=must(t.call('run')),before=must(t.call('gate'))
    if(amendment.ok===false){group[tag]={amendment,state,rejected:true};break}
    await invoke(tag,leadWork,top);const current=cardFrom(t)
    group[tag]={amendment,state,before,gate:current,sameBytes:files.every(f=>sha(readFileSync(path.join(cell.project,f)))===baseline[f])};gate=current
    if(cell.kind==='modern')assert.ok(before.passed===false&&current.decisionId!==previous.decisionId,'改标准后旧评审/人门未失鲜')
  }
  if(cell.kind==='modern'){
    assert.ok(group.global?.sameBytes&&group['done-only']?.sameBytes,'同字节复审发生额外写入，停止并留证')
    const accepted=t.decide(gate,'accept'),sameByteGate=must(t.call('gate'))
    group.sameByteAcceptance={accepted,gate:sameByteGate,sha:baseline}
    assert.equal(sameByteGate.passed,true,'实际新组合评审未同字节通过')
    // 只对已退出的本格宿主做模拟上下文丢失，保留原 beta 日志，禁止修改任务映射。
    const map=frozenPlans(toolTraces(cell)).map,sroot=path.join(cell.dshHome,'sessions')
    const candidates=logs(sroot).filter(f=>jsonl(readFileSync(f,'utf8')).some(e=>e.type==='user/message'&&(e.data?.content??[]).some(b=>b.type==='text'&&[...map.values()].some(x=>x.wave.role==='owner'&&x.wave.package==='beta'&&x.wave.prompt===b.text))))
    assert.equal(candidates.length,1,'未找到唯一实际 beta 上下文')
    const folder=path.dirname(candidates[0]);assert.ok(folder!==sroot&&inside(realpathSync(folder),sroot))
    const retained=path.join(cell.evidence,'cold-original');assert.ok(!existsSync(retained));renameSync(folder,retained)
    group.coldSimulation={oldSession:jsonl(readFileSync(path.join(retained,path.basename(candidates[0])),'utf8'))[0].id,method:'原生会话目录移入本格证据，未改任务映射'}
    group.changed=t.cardChange([...revision(count).acceptance,globalAddition,changedValue],'现新增实际不足：'+changedValue)
    await invoke('respond',leadWork,top);gate=cardFrom(t);group.respond=readConfig(cell.project,{step:count,requireProof:true})
  }
  group.lastGate=gate
  // 模型通过并非最终用户批准；驱动止于已签发验收卡，人工审查原始证据。
}
async function resumeLive(cell,group){
  // 前一次确实等待合成用户确认，且进程组退出；不给成员改派单、不重开任务、不修改映射。
  const previous=readJson(path.join(cell.evidence,'respond.json'))
  assert.equal(previous.processGroupExited,true);assert.equal(previous.code,0);assert.equal(previous.sent,true)
  const priorMessage=previous.rows.findLast(x=>x.type==='final')?.text??''
  assert.ok(priorMessage.includes('proofTag')&&priorMessage.includes('停')&&priorMessage.includes('确认'),'此前不是本例待澄清停止')
  const op=jsonl(readFileSync(path.join(cell.evidence,'operator.jsonl'),'utf8'))
  const issued=op.filter(r=>r.argv[0]==='intent').map(r=>JSON.parse(r.output)).findLast(c=>c.kind==='intent'&&c.facts?.contract?.acceptance?.includes(changedValue))
  assert.ok(issued?.decisionId)
  const choice=issued.choices.find(x=>x.grant==='accept-intake')
  const approved=op.find(r=>r.argv[0]==='decide'&&r.argv[r.argv.indexOf('--decision-id')+1]===issued.decisionId&&r.argv[r.argv.indexOf('--choice')+1]===String(choice.n)&&JSON.parse(r.output).ok===true)
  assert.ok(approved,'不存在已登记的本例合成用户批准')
  const t=operator(cell),state=must(t.call('run'));assert.equal(state.status,'working')
  assert.ok(logs(path.join(cell.evidence,'cold-original')).length===1,'未保留原 beta 上下文')
  const session=previous.rows.find(x=>x.type==='session')?.sessionId;assert.match(session??'',/^session-[a-f0-9-]+$/)
  const message='合成用户正式答复你上轮的澄清：选择方向 A，我明确确认新增验收项「'+changedValue+'」。此前第'+group.count+'次及全部修订、初始意图卡和两次改标准均由本例合成用户依据实际卡批准并已登记；本次 proofTag 已经通过实际意图卡 '+issued.decisionId+' 的 '+choice.n+'（'+choice.label+'）确认并由隔离操作者成功登记。你此前暂停正确，现在明确授权仅继续这份现行合同，不需要另改意图或重复确认，不追加其他要求。'+leadWork
  group.resume={previousFinal:priorMessage,approvedCard:issued,approvedReceipt:JSON.parse(approved.output),before:state,userMessage:message,session}
  const r=await turn(cell,host,target,{tag:'respond-confirmed',prompt:message,session,secret})
  group.phases=[{tag:'respond-confirmed',session:r.session,response:r.rows.findLast(x=>x.type==='final')?.text??null}]
  group.lastGate=cardFrom(t);group.respond=readConfig(cell.project,{step:group.count,requireProof:true})
}
async function runCell(kind,count){
  const resume=mode==='resume',group={kind,count,ok:false},cell=makeCell(root,kind,kind+'-'+count,anchor,target,legacyRef,{providerConfig,node,resume});if(!resume)makeFixture(cell.project)
  const outside=path.join(root,'outside-'+kind+'-'+count+(resume?'-resume':''));mkdirSync(outside)
  group.sourceSha256=cell.sourceSha256;group.loadedFiles=Object.keys(cell.loaded).length;group.safety=seatbeltProbe(cell,outside)
  try{
    if(mode==='mechanical')group.mechanical=mechanical(cell,count,{chain:count===7})
    else {group.hostVersion=hostVersion(cell);const p=await turn(cell,host,target,{tag:resume?'resume-probe':'probe'});group.probe={proof:p.proof,exit:p.code,promptReleased:p.sent,stdout:p.stdout,stderrDigest:sha(p.stderr),nativeTrace:p.traces};if(resume)await resumeLive(cell,group);else if(mode==='live')await live(cell,group)}
    group.ok=true
  }catch(e){group.error=String(e.message).slice(0,3000);process.exitCode=1}
  finally{
    cell.verify();group.sourceUnchanged=true
    if(mode==='mechanical'){
      const file=path.join(cell.evidence,'operator.jsonl')
      const rows=existsSync(file)?jsonl(readFileSync(file,'utf8')):[]
      const measures=rows.map(r=>({serial:r.serial,cmd:r.argv[0],status:r.status,...measureText(r.output)}))
      group.operatorMeasurements={rows:measures,bytes:percentiles(measures.map(x=>x.bytes)),chars:percentiles(measures.map(x=>x.chars))}
    }
    if(modelMode){
      const sources=[...logs(path.join(cell.dshHome,'sessions')),...logs(path.join(cell.evidence,'cold-original'))],traces=toolTraces(cell)
      group.rawSessions=sources.map(f=>({sha256:sha(readFileSync(f)),jsonl:readFileSync(f,'utf8')}));group.rawNativeCli=traces
      const opfile=path.join(cell.evidence,'operator.jsonl');group.operator=existsSync(opfile)?jsonl(readFileSync(opfile,'utf8')):[]
      try{group.metrics=summarize(cell,target,traces,sources,{step:count})}catch(e){group.measurementError=e.message;group.ok=false;process.exitCode=1}
      group.attempts=readdirSync(cell.evidence).filter(n=>n.endsWith('.json')).map(n=>{const r=readJson(path.join(cell.evidence,n));return {tag:r.tag,proof:r.proof,error:r.error,sent:r.sent,code:r.code,processGroupExited:r.processGroupExited,stderrDigest:sha(r.stderr??'')}})
    }
    result.groups.push(sanitize(cell,group));console.log(kind+' '+count+': '+(group.ok?'ok':'停止'))
  }
}
try{
  for(const count of mode==='mechanical'?[7,17,96]:modelMode?[96]:[7])for(const kind of mode==='resume'?['modern']:['modern','legacy'])await runCell(kind,count)
  assert.deepEqual(snapshot(),anchor,'工作区源码/冻结文档变动');result.sourceUnchanged=true
}finally{writeFileSync(output,j(result,null,2)+'\n',{flag:'wx',mode:0o600});console.log('已写入脱敏结果 '+label+'.json；原始证据仍在仅本次私有临时根')}
