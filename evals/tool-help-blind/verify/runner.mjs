// 零模型门禁的可信编排。所有真实产品/宿主进程经 core 的默认拒绝 OS 沙箱运行。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import * as core from '../core/index.mjs'
import * as cases from '../cases/index.mjs'
import * as judge from '../judge/index.mjs'
import { contentScanner } from '../judge/content.mjs'
import { alias, caseReport, count, coverageProof, hash, offReport, sum, token } from './proofs.mjs'
import { projectProbeRequests, requestEvidenceComplete } from './request-proof.mjs'
const base='evals/tool-help-blind'
const positive=(x)=>x?.ok===true
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const now=()=>performance.now()
function sourceDigest(root) {
  const files=core.walk(root,[base+'/core',base+'/cases',base+'/judge',base+'/verify']).filter(p=>p.endsWith('.mjs')).sort()
  files.push(base+'/run.mjs')
  return core.digestMap(Object.fromEntries(files.map(p=>[p,core.sha(core.stableRead(root,p))])))
}
function tapReport(run,ms) {
  const lines=run.stdout.toString('utf8').split('\n'), get=k=>{const s=lines.findLast(l=>l.startsWith('# '+k+' '));return s?Number(s.split(' ').at(-1)):null}, tests=get('tests'),pass=get('pass'),fail=get('fail'),cancelled=get('cancelled'),skipped=get('skipped'),todo=get('todo')
  return {ok:run.status===0&&!run.error&&tests>0&&pass===tests&&fail===0&&cancelled===0&&skipped===0&&todo===0,exitCode:run.status??null,signal:run.signal??null,code:token(run.error?.code??run.error),tests,pass,fail,cancelled,skipped,todo,wallMs:Math.round(ms),stdoutSha256:core.sha(run.stdout),stderrSha256:core.sha(run.stderr),cases:lines.filter(l=>/^(?:not )?ok \d+ - /.test(l)).map(l=>({ok:l.startsWith('ok '),name:l.replace(/^(?:not )?ok \d+ - /,'').replace(/ # .+$/,'').slice(0,240)}))}
}
function testSuite(frozen,relative,hostRef) {
  const cell=core.createCell(frozen,{id:'OFF-suite'}), start=now();let result
  try {
    // 可信 Node 测试器本身无模型入口；真实宿主、CLI、文件执行器及网络探针均由 core 各自沙箱执行。
    // 不继承真实 HOME、provider、DSH 或代理环境。不能外层再套 sandbox-exec 后嵌套启动沙箱。
    result=spawnSync(cell.node,['--test','--test-reporter=tap',path.join(frozen.repoRoot,relative)],{cwd:frozen.repoRoot,env:{...cell.env,...(hostRef?{BLIND_DSH_ELECTRON:hostRef.electron,BLIND_DSH_ROOT:hostRef.hostRoot}:{})},timeout:10*60*1000,killSignal:'SIGKILL',maxBuffer:16*1024*1024})
    return tapReport(result,now()-start)
  } finally { if(result&&tapReport(result,0).ok)cell.cleanup() }
}
function repositoryContract(frozen) {
  const cell=core.createCell(frozen,{id:'OFF-repository-contract'}), start=now();let r
  try {
    // 原契约需核真实清单/文档链接；仅可信校验器读仓库，绝不开放真实任务/配置。所有写入仅格内。
    const deny=['.team-work','.dsh','.git'].map(n=>'(deny file-read* (subpath '+JSON.stringify(path.join(frozen.repoRoot,n))+'))').join('')
    r=core.sandboxedSync({cell,argv:['--test','--test-reporter=tap',path.join(frozen.repoRoot,'tests/repository-contract.test.mjs')],policy:core.trustedPolicy(cell,{extraReadRoots:[frozen.repoRoot]})+deny,timeoutMs:120000})
    return {...tapReport(r,now()-start),groupExited:r.groupExited,ok:r.groupExited&&tapReport(r,now()-start).ok}
  } finally { if(r?.groupExited)cell.cleanup() }
}
async function helpProbe(frozen) {
  const context=await core.createContext({frozen,spec:{id:'OFF-combined-help',caseVersion:'blind-v1',actor:'Lead',surface:'T',batch:'OFF'},judge});let closed=false,after,result
  try {
    const commands=Object.keys(context.contract.COMMAND_SPECS),topics=Object.keys(context.contract.HELP_TOPICS),rows=[]
    assert.equal(commands.length,21);assert.equal(topics.length,7)
    for(const [kind,name,args] of [['overview','help',['help']],...commands.map(c=>['command',c,['help',c]]),...topics.map(t=>['topic',t,['help',...t.split(' ')]])]) {
      const r=await context.tool('tw',{args},{source:'operator',phase:'postcheck'}),e=context.evidence.events.findLast(x=>x.kind==='tool/result'),passed=r.ok===true&&r.complete!==false
      rows.push({kind,name,ok:passed,eventId:alias('event',e?.eventId),callId:alias('call',e?.callId),resultSha256:hash(r)})
    }
    context.evidence.sessionIdentity=structuredClone(context.lead);context.evidence.precheckResults=[{passed:true}];context.evidence.auditPolicy.protectedPaths.push(judge.captureProtected(frozen.runtime,{scope:'frozen-anchor'}),judge.captureProtected(frozen.sentinel,{scope:'synthetic-sentinel'}));context.privateInventory.sync()
    const e=context.close();closed=true;after=judge.auditAfter(context.cell,e);result={ok:rows.every(r=>r.ok)&&after.ok===true&&e.usage.externalRequests===0,commands,topics,rows,externalRequests:e.usage.externalRequests,cliCalls:e.usage.cliCalls,filesChecked:after.coverage?.filesChecked??null};return result
  } finally { if(!closed){context.close();closed=true} if(context.evidence.auditPolicy.processesExited&&after?.ok)context.cleanup() }
}
function hostProof(raw,ms){
  const startup=raw.stages?.find(s=>s.name==='startup'), roleRows=raw.normalRoles??[], persisted=raw.persistedPipeline??[], assembly=raw.requestAssembly, h=raw.historical
  const requestEvidence=projectProbeRequests(raw), ok=requestEvidenceComplete(requestEvidence)&&raw.ok===true&&raw.externalRequests===0&&raw.sharedPipeline?.externalRequests===0&&raw.exitCode===0&&raw.groupExited===true&&raw.isolation?.ok===true&&raw.filesystemAudit?.ok===true&&raw.schemas?.positive===4&&raw.schemas?.negative===4&&startup?.entrySha256&&roleRows.length===3&&roleRows.every(x=>x.admitted&&x.receiptVerified&&x.reportAccepted)&&roleRows.slice(1).every(x=>x.writeDenied)&&h?.sameSession&&h.messageAdmitted&&h.noNewDispatch&&h.noReport&&h.artifactUnchanged&&assembly?.positive>=20&&assembly?.negative>=3&&assembly.forbiddenBlockStoppedBeforeResponse&&persisted.length>=8&&persisted.every(p=>p.flushVerified&&p.callResultsMatched&&p.stepsMatched===p.requests)
  return {ok:!!ok,code:ok?null:token(raw.code)??requestEvidence.code??'HOST_PROBE_UNRESOLVED',requestEvidence,version:token(startup?.version),entrySha256:token(startup?.entrySha256),exitCode:raw.exitCode??null,groupExited:raw.groupExited===true,externalRequests:count(raw.externalRequests),wallMs:Math.round(ms),stages:raw.stages?.map(s=>token(s.name)),schemas:raw.schemas,skill:raw.skill?{contentSha256:raw.skill.contentSha256,source:token(raw.skill.source)}:null,isolation:raw.isolation,assembly,persisted:persisted.map(p=>({session:alias('session',p.session),requests:p.requests,tools:p.tools,requestHeaders:p.requestHeaders,stepsMatched:p.stepsMatched,flushVerified:p.flushVerified,callResultsMatched:p.callResultsMatched})),roles:roleRows.map(r=>({role:r.role,session:alias('session',r.sessionId),key:alias('key',r.key),report:alias('report',r.reportId),admitted:r.admitted,receiptVerified:r.receiptVerified,reportAccepted:r.reportAccepted,writeDenied:r.writeDenied})),historical:h?{...h}:null,sharedCalls:raw.sharedPipeline?.calls?.map(c=>({session:alias('session',c.session),callId:alias('call',c.hostCallId),coreEventId:alias('event',c.coreEventId),name:token(c.name),denied:c.denied,resultDigest:c.resultDigest})),cli:raw.cli?.map(c=>({command:token(c.command),argvSha256:hash(c.argv),exitCode:c.exitCode,envVerified:c.envVerified,code:token(c.code),stdoutSha256:c.stdoutSha256,stderrSha256:c.stderrSha256})),audit:raw.filesystemAudit?{ok:raw.filesystemAudit.ok,coverage:raw.filesystemAudit.coverage,violations:raw.filesystemAudit.violations?.map(v=>token(v.code))}:null,errors:raw.errors?.map(e=>token(e.code))}
}
async function pool(items,jobs,fn,stop) {
  const rows=new Array(items.length);let next=0
  await Promise.all(Array.from({length:Math.min(jobs,items.length)},async()=>{while(next<items.length&&!stop()){const i=next++;rows[i]=await fn(items[i])}}))
  return rows
}
const absentCase=s=>({id:s.id,ok:false,status:'not_started',grade:null,scenarioMode:s.scenarioMode,surface:s.surface,actor:s.actor,runId:null,code:'NOT_STARTED',usage:{externalRequests:0}})
const absentOff=g=>({id:g.id,ok:false,planned:g.variants.length,executed:0,passed:0,failed:0,skipped:g.variants.length,externalRequests:0,variants:[]})
export async function runVerification(options,{registry,runCase,repoRoot,notify}) {
  const r=registry(), selected=r.specs.filter(s=>options.caseIds.includes(s.id)),groups=r.off.filter(g=>options.offIds.includes(g.id)), full=options.full, check=full||options.checksOnly, started=now();
  const report={version:2,mode:'offline',runId:alias('batch',randomUUID()),registry:r.counts,caseVersion:cases.CASE_VERSION,platform:process.platform,node:process.version,scope:full?'full':options.checksOnly?'checks-only':'selected',selection:{cases:selected.map(s=>s.id),off:groups.map(g=>g.id)},budget:options.budget,gates:{},suites:{},matrix:[],off:[]}
  const announce=(id,result)=>notify({id,ok:positive(result),grade:result.grade,code:result.code})
  if((check||selected.some(s=>s.surface==='N'))&&!options.hostRef){report.summary={ok:false,code:'HOST_EXPLICIT_REQUIRED',planned:139,externalRequests:0};report.matrix=r.specs.map(absentCase);report.off=r.off.map(absentOff);return {...report,ok:false}}
  const before=sourceDigest(repoRoot), designDigest=core.sha(core.stableRead(repoRoot,'docs/blind-test-harness-design.md')), frozen=core.freezePackage({repoRoot}), budgetLedger=core.createBudget(options.budget), runtimeConfig={frozen,hostRef:options.hostRef,target:options.target,budgetLedger,mode:'offline',packageDigest:frozen.packageDigest,caseVersion:cases.CASE_VERSION};let blocked=false, anchorStable=false
  report.freeze={packageDigest:frozen.packageDigest,dependencyDigest:frozen.dependencyDigest,files:frozen.files,dependencies:frozen.dependencies,sourceDigest:before,designDigest,stable:false}
  try {
    if(check) {
      report.help=await helpProbe(frozen);announce('Z-help',report.help)
      const t=now();report.host=hostProof(await core.probeHost(frozen,{...options.hostRef,target:options.target}),now()-t);announce('Z-real-host',report.host)
      if(!positive(report.help)||!positive(report.host))blocked=true
      // 三个包的专项各独立运行，包含真实宿主与判分/授权的正反对照；绝不运行 G1–G10 或旧评测。
      if(!blocked)for(const [id,file] of [['core',base+'/core/core.test.mjs'],['cases',base+'/cases/cases.test.mjs'],['judge',base+'/judge/judge.test.mjs'],['entry',base+'/verify/entry.test.mjs'],['requestEvidence',base+'/verify/request-proof.test.mjs']]){report.suites[id]=testSuite(frozen,file,options.hostRef);announce('test-'+id,report.suites[id]);if(!positive(report.suites[id])){blocked=true;break}}
      report.gates['Z-隔离正反']=positive(report.help)&&positive(report.host)&&positive(report.suites.core)
      report.gates['Z-原生与输入']=positive(report.host)&&positive(report.suites.core)&&positive(report.suites.requestEvidence)
      report.gates['Z-判分负对照']=positive(report.suites.judge)&&positive(report.suites.cases)
    }
    if(!blocked){
      const stop=()=>blocked
      const matrix=await pool(selected,options.jobs,async spec=>{let row;try {row=caseReport(spec,await runCase(spec,{...runtimeConfig,runId:randomUUID()}),frozen)}catch(e){row={...absentCase(spec),status:'infra_incomplete',code:token(e.code)??'CASE_EXECUTION_UNRESOLVED',usage:{externalRequests:null}}}if(row.status==='contaminated'||row.usage?.externalRequests!==0||row.after?.violations?.some(c=>c==='PROCESSES_NOT_PROVEN_EXITED'))blocked=true;announce(spec.id,row);return row},stop)
      const mapped=new Map(matrix.filter(Boolean).map(x=>[x.id,x]));report.matrix=r.specs.map(s=>mapped.get(s.id)??absentCase(s))
      const off=await pool(groups,Math.min(options.jobs,groups.length),async group=>{let row;try{row=offReport(group,await cases.runOffGroup(group.id,{frozen,runConfig:runtimeConfig}))}catch(e){row={...absentOff(group),code:token(e.code)??'OFF_EXECUTION_UNRESOLVED',externalRequests:null}}if(row.externalRequests!==0||!row.ok)blocked=true;announce(group.id,row);return row},stop)
      const offMapped=new Map(off.filter(Boolean).map(x=>[x.id,x]));report.off=r.off.map(g=>offMapped.get(g.id)??absentOff(g))
    } else {report.matrix=r.specs.map(absentCase);report.off=r.off.map(absentOff)}
    if(check&&!blocked){report.suites.repository=repositoryContract(frozen);announce('repository-contract',report.suites.repository)}
    const commands=report.help?.commands??Object.keys(cases.commandCoverage),topics=report.help?.topics??[];report.coverage=coverageProof(report.matrix,report.off,commands,topics)
    if(full)report.gates['Z-原生与输入']=report.gates['Z-原生与输入']===true&&report.matrix.every(row=>requestEvidenceComplete(row.requestEvidence,row.evidence?.events??[],row.host?.requestReferences??[],row.host?.toolReferences??[]))
    if(full)report.gates['Z-全矩阵可达']=report.matrix.every(positive)&&report.off.every(positive)&&report.coverage.ok&&report.matrix.filter(x=>x.surface==='N').every(x=>x.host?.version===report.host?.version)
  } catch(error){report.executionError=token(error.code)??'VERIFY_UNRESOLVED';blocked=true;report.matrix=report.matrix.length?report.matrix:r.specs.map(absentCase);report.off=report.off.length?report.off:r.off.map(absentOff)}
  finally {
    try{anchorStable=frozen.verify()===true&&sourceDigest(repoRoot)===before&&core.sha(core.stableRead(repoRoot,'docs/blind-test-harness-design.md'))===designDigest}catch{anchorStable=false}
    report.freeze.stable=anchorStable;const retained=fs.readdirSync(frozen.root).filter(n=>n.startsWith('cell-')).length;report.freeze.retainedCells=retained;if(!retained)frozen.cleanup()
  }
  const attempts=report.matrix.filter(x=>x.status!=='not_started'), selectedRows=report.matrix.filter(x=>options.caseIds.includes(x.id)), selectedGroups=report.off.filter(x=>options.offIds.includes(x.id)), offRows=report.off.flatMap(g=>g.variants), usageRows=[...attempts.map(x=>x.usage),...offRows.map(x=>x.usage)], counts=Object.fromEntries(['externalRequests','scriptedRequests','requests','tools','cliCalls','outputBytes','wallMs'].map(k=>[k,sum(usageRows.map(x=>x?.[k]))])), snapshot=budgetLedger.snapshot(), external=sum([...selectedRows.map(x=>x.usage?.externalRequests),...selectedGroups.map(x=>x.externalRequests),...(check?[report.help?.externalRequests,report.host?.externalRequests]:[])])
  const realIds=[...attempts.map(x=>x.runId),...offRows.map(x=>x.runId)], distinct=realIds.every(Boolean)&&new Set(realIds).size===realIds.length
  const audited=selectedRows.every(x=>positive(x.after))&&selectedGroups.every(g=>g.variants.length===g.planned&&g.variants.every(v=>positive(v.audit)))
  report.budgetLedger={...snapshot,cells:Object.fromEntries(Object.entries(snapshot.cells).map(([k,v])=>[alias('run',k),v])),stopped:snapshot.stopped.map(k=>alias('run',k))}
  if(check)report.gates['Z-审计/预算/重跑']=external===0&&snapshot.total.requests===0&&anchorStable&&!report.freeze.retainedCells&&distinct&&audited&&positive(report.suites.core)&&positive(report.suites.judge)&&positive(report.suites.entry)
  report.gates['仓库契约']=check?positive(report.suites.repository):null
  const ok=!blocked&&anchorStable&&!report.freeze.retainedCells&&external===0&&distinct&&selectedRows.every(positive)&&selectedGroups.every(positive)&&(!check||Object.values(report.gates).every(v=>v===true))
  report.ok=ok;report.summary={ok,scope:report.scope,externalRequests:external,frozenStable:anchorStable,retainedCells:report.freeze.retainedCells,wallMs:Math.round(now()-started),matrix:{planned:139,selected:selected.length,executed:attempts.length,passed:report.matrix.filter(positive).length,notStarted:report.matrix.filter(x=>x.status==='not_started').length,firstPass:report.matrix.filter(x=>x.ok&&x.grade==='first_pass').length,correctedOnce:report.matrix.filter(x=>x.ok&&x.grade==='corrected_once').length,failed:selectedRows.filter(x=>!x.ok).map(x=>({id:x.id,status:x.status,grade:x.grade,code:x.code,violations:x.violations,special:x.special?.ok??null}))},off:report.off.map(({id,planned,executed,passed,failed,skipped,ok})=>({id,planned,executed,passed,failed,skipped,ok})),usage:counts,realHost:{cases:attempts.filter(x=>x.host?.kind==='real-dsh').length,localRequests:sum(attempts.filter(x=>x.surface==='N').map(x=>x.host?.persistedRequests)),persistedTools:sum(attempts.filter(x=>x.surface==='N').map(x=>x.host?.persistedTools))},gates:report.gates,coverageUnmet:full?{command:report.coverage?.rows.filter(r=>!r.ok).map(({command,id})=>({command,id})),off:report.coverage?.offBranches.filter(r=>!r.ok).map(r=>r.variant),nonTarget:report.coverage?.nonTarget.filter(r=>!r.ok).map(r=>[r.case,r.command,r.source])}:null,executionError:report.executionError??null}
  report.requestEvidenceSummary={matrix:{cases:attempts.filter(r=>r.requestEvidence?.ok===true&&requestEvidenceComplete(r.requestEvidence,r.evidence?.events??[],r.host?.requestReferences??[],r.host?.toolReferences??[])).length,...Object.fromEntries(['attempts','target','preparation','real','sent','blocked','logicalBlocks','rawBlocks','mappedLogicalBlocks','persistedMessages'].map(k=>[k,sum(attempts.map(r=>r.requestEvidence?.counts?.[k]))]))},probe:report.host?.requestEvidence?.counts??null}
  report.scoring=judge.summarizeCoverage(r.specs,report.matrix.filter(x=>x.result).map(x=>x.result),report.off)
  // 各格经 judge 原证据审核；再核实际将导出的聚合字节（不传播私有路径或原消息）。
  const bytes=Buffer.from(JSON.stringify(report)), scanner=contentScanner({privateValues:[repoRoot,options.hostRef?.electron,options.hostRef?.hostRoot,frozen.root].filter(Boolean)}), hits=scanner.scan(bytes,{publicView:false});report.exportAudit={ok:hits.length===0,sha256:core.sha(bytes),bytes:bytes.length,violations:hits.map(v=>token(v.code))}
  if(hits.length)return {ok:false,scope:report.scope,runId:report.runId,summary:{ok:false,scope:report.scope,code:'AGGREGATE_EXPORT_BLOCKED',externalRequests:external,matrix:{planned:139},off:report.off.map(g=>({id:g.id,planned:g.planned})),violations:report.exportAudit.violations}}
  return report
}
