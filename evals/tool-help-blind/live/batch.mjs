// 固定审批批的唯一真实入口：先验当前零模型证据，后挂只读认证，逐格预约并独占导出。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual as same} from 'node:util'
import {validateBatchApproval,openBatchLedger,approvalDigest,createBudget} from '../core/budget.mjs'
import {invariant,sha,entity,walk,hashes,stableRead,mkdirUnder,ownedRoot,inside,stableWrite} from '../core/physical.mjs'
import {selection,limits,listCases,caseDigest,CASE_VERSION} from '../cases/index.mjs'
import {freezePackage,publicAReferences,publicBReferences,publicSkillFiles,publicClarityFiles} from '../core/isolation.mjs'
import {runCase} from '../core/driver.mjs'
import {grade} from '../judge/evidence.mjs'
import {liveEvidenceProjection,summarize,usageByRequest,RUBRIC_VERSION} from '../judge/report.mjs'
import {verifyProjectedSources} from '../verify/request-proof.mjs'
import {contentScanner,privatePathMarkers} from '../judge/content.mjs'
import {TARGET,exactTarget,targetFromApproval} from '../core/targets.mjs'
import {loadAuthorizedProfile} from './auth.mjs'
import {createLiveTransport} from './transport.mjs'
export const projectEvidence=liveEvidenceProjection
const digest=v=>sha(JSON.stringify(v)),safeCode=e=>/^[A-Z0-9_]+$/.test(e?.code??'')?e.code:'LIVE_BATCH_UNRESOLVED'
const rootOf=repo=>path.join(repo,'evals/tool-help-blind')
export function implementationDigest(repo){const root=rootOf(repo);return digest(hashes(root,['run.mjs',...walk(root,['core','cases','judge','live','verify'])].sort()))}
export function hostDigest(hostRoot){const root=path.resolve(hostRoot,'../..');return digest(walk(root,['.']).map(p=>[p,entity(root,p).stat.size,sha(stableRead(root,p))]))}
// 当前只获准 Z1–Z7；未来由可信外层按另次实际人授在独占结果树登记原许可。
// 许可是数据而非评测源码，避免将绑定本次离线证明的摘要放回被该证明哈希的文件，造成自引用死门。
const historicalDecisionRefs=new Set(['d1-ccd1c1-calibration-approved-unbounded','pr-cff3e973','intake-f67168','intake-5edb36','user-release-live-full','pr-ed1a47ff','intake-893f44','intake-833dd7']);
// 仅开放本次约定的独立校准重试槽；旧批号、任意路径和余批重试仍不支持。
export function validateCalibrationAttempt(attempt){invariant(attempt===undefined||attempt==='batch-2','OLD_LIVE_ATTEMPT_READ_ONLY')}
const calibrationPath=(target,attempt)=>'results-v2/slim/'+target.model+'/calib'+(attempt?'/'+attempt:'');
export function verifySlimRelease({repoRoot,approval,offlineProof,release,calibrationAttempt}){
 validateCalibrationAttempt(calibrationAttempt);
 const code='LIVE_SLIM_USER_GATE_REQUIRED';invariant(!historicalDecisionRefs.has(approval?.decisionRef)&&typeof repoRoot==='string'&&/^(?:intake|dec)-[a-f0-9]{6}$/.test(approval?.decisionRef??'')&&offlineProof?.runId,code);
 let proof;try{proof=JSON.parse(stableRead(rootOf(repoRoot),'results-v2/slim/approval-'+approval.decisionRef+'.json'))}catch{invariant(false,code)}
 invariant(proof.version===1&&proof.decisionRef===approval.decisionRef&&proof.caseDigest===caseDigest&&proof.approvalDigest===approval.digest&&proof.offlineRunId===offlineProof.runId&&proof.proofDigest===digest(offlineProof)&&proof.summarySha256===(release?.summarySha256??null)&&(proof.calibrationAttempt??null)===(calibrationAttempt??null)&&typeof proof.userQuote==='string'&&proof.userQuote.trim()&&typeof proof.historicalDisposition==='string'&&proof.historicalDisposition.trim(),code);
}
function exclusiveDirectory(base,directory){try{fs.mkdirSync(directory,{mode:0o700})}catch(e){if(e.code==='EEXIST')invariant(false,'LIVE_BATCH_ALREADY_STARTED');throw e}return entity(base,directory).absolute}
export function resultDirectory(repo,batch,target=TARGET,calibrationAttempt){
 invariant(exactTarget(target)&&Object.hasOwn(selection,batch),'LIVE_TARGET_UNAUTHORIZED');validateCalibrationAttempt(calibrationAttempt);
 const base=rootOf(repo);
 if(calibrationAttempt){
  invariant(batch==='calibration','OLD_LIVE_ATTEMPT_READ_ONLY');
  // 首份现场已存在才开独占子目录；不要为重试补造首份目录、移动或读取后重写任何旧账。
  const first=entity(base,calibrationPath(target),{missing:true});invariant(first.exists&&first.stat.isDirectory(),'CALIBRATION_ATTEMPT_BASE_REQUIRED');
  return exclusiveDirectory(base,path.join(first.absolute,calibrationAttempt))
 }
 const parent=mkdirUnder(base,'results-v2/slim/'+target.model);
 if(batch==='calibration')return exclusiveDirectory(base,path.join(parent,'calib'));
 return exclusiveDirectory(base,path.join(parent,'full'));
}
export function authorizeBatch({batch,approval}){invariant(Object.hasOwn(selection,batch)&&approval?.batch===batch,'LIVE_APPROVAL_REQUIRED');return validateBatchApproval(approval)}
export function requestedApproval(batch,decisionRef,target=TARGET){invariant(exactTarget(target),'LIVE_TARGET_UNAUTHORIZED');const a={version:1,mode:'live',batch,caseDigest,ids:selection[batch],decisionRef,target:{route:target.provider,model:target.model,effort:target.reasoningEffort},unboundedMonetary:true,monetaryCap:null,proof:null,batchMicros:null,totalMicros:null};return {...a,digest:approvalDigest(a)}}
function writeResult(directory,name,value,privateValues){const text=typeof value==='string'?value:JSON.stringify(value)+'\n';invariant(contentScanner({privateValues}).scan(typeof value==='string'?value:JSON.parse(text),{reportView:true}).length===0,'LIVE_EXPORT_PRIVATE_VALUE');const file=path.join(directory,name);fs.writeFileSync(file,text,{flag:'wx',mode:0o600});return {name,sha256:sha(text)}}
function verifyOffline(repo,hostRoot,proof,target){invariant(exactTarget(proof?.liveTarget)&&proof.liveTarget.model===target.model&&proof?.ok===true&&proof.privacy?.ok===true&&proof.privacy.externalRequests===0&&proof.mode==='offline'&&proof.externalRequests===0&&['Z1','Z2','Z3','Z4','Z5','Z6','Z7'].every(k=>proof.gates?.[k]===true)&&proof.registry?.caseDigest===caseDigest&&proof.catalogCoverage?.probes===3&&proof.catalogCoverage?.native===20&&JSON.stringify(proof.auxiliaryCoverage?.arms)===JSON.stringify(['A','B'])&&proof.auxiliaryCoverage.entriesPerArm===2&&proof.topicCoverage?.length===4&&proof.topicCoverage.every(x=>x.ok===true)&&proof.implementationDigest===implementationDigest(repo)&&proof.host?.digest===hostDigest(hostRoot),'LIVE_OFFLINE_PROOF_REQUIRED')}
const caps=v=>({requests:v.requests,tools:v.tools,wallMs:v.minutes*60_000});
const hex64=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),runUuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x),alias=x=>sha(x).slice(0,24);
// 摘要是单格文件的索引与投影，不是可替代原始公开审计证据的第二来源。
const summaryRow=r=>({caseId:r.caseId,arm:r.arm,runId:r.runId,runStatus:r.runStatus,grade:r.grade,ok:r.ok,reason:r.reason,usage:r.usage,corrections:r.corrections??null,diagnostics:r.diagnostics??null,sourceProof:r.sourceProof??false});
export const projectRequestReservations=rows=>rows.map(r=>({requestId:alias(r.requestId),wireSha256:r.bodySha256,wireBytes:r.bodyBytes,state:r.state,wireAuditOk:r.wireAudit?.ok===true,wireAuditCodes:[...new Set((r.wireAudit?.violations??[]).map(v=>v.code))],responseAuditCodes:r.responseAuditCodes??null,usage:r.usage??null,responseSha256:r.responseSha256??null,finishReason:r.finishReason??null,error:r.error??null}));
// 在创建余批独占目录前冷读五个精确实体；原 summary 的文件名/摘要和同次结算均为必需，缺件不按成功布尔值推断。
function verifyCalibrationCells(base,prefix,prior,account,target,expected){
 const code='CALIBRATION_CELL_EVIDENCE_UNRESOLVED',count=selection.calibration.length;
 invariant(Array.isArray(prior.files)&&prior.files.length===count&&new Set(prior.rows.map(r=>r.runId)).size===count&&prior.rows.every(r=>runUuid(r.runId)),code);
 const files=new Map();for(const f of prior.files){invariant(f&&typeof f.name==='string'&&hex64(f.sha256)&&!files.has(f.name),code);files.set(f.name,f.sha256)}
 for(const listed of prior.rows){
  const name=listed.caseId+'-'+listed.runId+'.json',spec=listCases().find(s=>s.id===listed.caseId),frozen=prior.offlineProof?.frozen?.[spec?.arm];invariant(files.has(name)&&spec&&frozen?.files,code);
  let row;try{const bytes=stableRead(base,prefix+name);invariant(sha(bytes)===files.get(name),code);row=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{invariant(false,code)}
  const publicPaths=[...Object.values(publicSkillFiles),...publicClarityFiles,...(spec.arm==='A'?publicAReferences:publicBReferences)],publicDigests=Object.fromEntries(publicPaths.map(p=>[p,frozen.files[p]]));
  invariant(row&&same(summaryRow(row),listed)&&row.caseId===spec.id&&row.runId===listed.runId&&row.arm===spec.arm&&row.caseVersion===CASE_VERSION&&row.rubricVersion===RUBRIC_VERSION&&row.classification?.rubricVersion===RUBRIC_VERSION&&row.actor===spec.actor&&row.surface===spec.surface&&row.fixtureSeed===spec.fixtureSeed&&row.pairKey===spec.pairKey&&row.mode==='live'&&row.targetModel===target.model&&row.targetEffort===target.reasoningEffort&&row.packageDigest===frozen.packageDigest&&row.dependencyDigest===frozen.dependencyDigest&&row.parserDigest===frozen.files[spec.arm==='A'?'runtime-v3/cli.mjs':'runtime-v3/help/parse.mjs']&&Object.values(publicDigests).every(hex64)&&same(row.publicResourceDigests,publicDigests),code);
  invariant(row.processExited===true&&hex64(row.traceDigest)&&hex64(row.terminalDigest)&&row.diagnostics?.endpoint?.evaluated===true&&row.diagnostics.endpoint.ok===true&&row.diagnostics.fullAudit?.ok===true&&row.diagnostics.error===null&&row.diagnostics.stopReason===null&&same(row.reason,[])&&same(row.diagnostics.violations,[])&&row.sourceProof===true&&row.sourceLedger?.basis==='actual-external-sent'&&verifyProjectedSources(row),code);
  const paid=row.requestEvidence.filter(q=>q.source==='model'),reservations=row.requestReservations,run=account.runs[listed.runId],booked=Object.values(account.requests).filter(q=>q.runId===listed.runId),n=listed.usage.externalRequests;
  invariant(Number.isSafeInteger(n)&&n>0&&row.egress?.authorized===n&&row.egress.accepted===n&&row.egress.denied===0&&row.egress.connectError===0&&row.usage.simulation===null&&row.usage.localScriptRequests===0&&row.requestEvidence.every(q=>q.simulatedSent===false&&(q.source==='model'?q.sent===true&&q.external===true:q.sent===false&&q.external===false))&&paid.length===n&&new Set(paid.map(q=>q.requestId)).size===n&&Array.isArray(reservations)&&reservations.length===n&&new Set(reservations.map(q=>q.requestId)).size===n&&booked.length===n&&run?.id===listed.caseId&&run.spend.requests===n&&row.usage.tools===run.spend.tools,code);
  const bookedProjection=booked.map(q=>({requestId:alias(q.requestId),state:q.state,wireSha256:q.wireDigest,maxMicros:q.maxMicros,actualUpperMicros:q.actualUpperMicros??null,usage:q.usage}));
  invariant(row.accounting?.mode==='live'&&row.accounting.unboundedMonetary===true&&row.accounting.monetaryCap===null&&row.accounting.hardStop===null&&row.accounting.approvalDigest===expected.digest&&same(row.accounting.spent,run.spend)&&same(row.accounting.reservations,bookedProjection)&&new Set(bookedProjection.map(q=>q.requestId)).size===n,code);
  for(const q of bookedProjection){
   const req=paid.find(x=>x.requestId===q.requestId),receipt=reservations.find(x=>x.requestId===q.requestId);
   invariant(req&&receipt&&q.state==='settled'&&hex64(q.wireSha256)&&req.wireSha256===q.wireSha256&&receipt.wireSha256===q.wireSha256&&same(req.usage,q.usage)&&same(receipt.usage,q.usage)&&receipt.wireBytes===req.wire?.bytes&&receipt.state==='settled'&&receipt.wireAuditOk===true&&same(receipt.wireAuditCodes,[])&&same(receipt.responseAuditCodes,[])&&receipt.error===null&&hex64(req.responseSha256)&&receipt.responseSha256===req.responseSha256&&receipt.finishReason===req.finishReason,code);
  }
  const total=usageByRequest(paid);invariant(total.usageComplete&&Object.entries(total).every(([k,v])=>same(row.usage[k],v)),code);
 }
 // 所有原件验证完成后再核一次实际快照，避免早先已读格在后续核验过程中变更仍被接续。
 for(const [name,want] of files)try{invariant(sha(stableRead(base,prefix+name))===want,code)}catch{invariant(false,code)}
}
// 余批只承接同一新候选、同目标、五格全部达标且结清的原预约账和实际单格证据，另需实际独立人授。
export function prepareRemaining({repoRoot,approval,release,offlineProof,calibrationAttempt}){
 const {unbounded}=authorizeBatch({batch:'remaining',approval}),target=targetFromApproval(approval);invariant(approval.mode==='live'&&unbounded,'LIVE_APPROVAL_REQUIRED');validateCalibrationAttempt(calibrationAttempt);
 invariant(release&&release.userReleaseRef===approval.decisionRef&&/^[a-f0-9]{64}$/.test(release.summarySha256),'FULL_USER_RELEASE_REQUIRED');
 const base=rootOf(repoRoot),prefix=calibrationPath(target,calibrationAttempt)+'/',summary=stableRead(base,prefix+'summary.json'),prior=JSON.parse(summary),expected=requestedApproval('calibration',prior.approval?.decisionRef,target);
 invariant(sha(summary)===release.summarySha256&&prior.batch==='calibration'&&prior.mode==='live'&&prior.schemaVersion===2&&prior.trialVersion==='slim/1'&&(prior.calibrationAttempt??null)===(calibrationAttempt??null)&&prior.completed===true&&!prior.stop&&prior.caseDigest===caseDigest&&same(prior.notStarted,[])&&expected.decisionRef!==approval.decisionRef&&digest(prior.approval)===digest(expected)&&prior.offlineProof?.implementationDigest===offlineProof?.implementationDigest&&prior.offlineProof?.host?.digest===offlineProof?.host?.digest&&digest(prior.offlineProof?.frozen)===digest(offlineProof?.frozen)&&digest(prior.rows.map(r=>r.caseId))===digest(selection.calibration)&&prior.rows.every(r=>r.runStatus==='verified'&&r.ok===true&&['first_pass','corrected_once'].includes(r.grade)&&r.sourceProof===true&&r.usage?.usageComplete===true&&r.usage.externalRequests>0),'CALIBRATION_NOT_RECONCILED');
 const ledger=stableRead(base,prefix+'reservations-v2.json'),account=JSON.parse(ledger);
 invariant(sha(ledger)===prior.ledgerSha256&&account.version===2&&account.caseDigest===caseDigest&&!account.hardStop&&same(account.approvals?.calibration,expected)&&!account.approvals?.remaining&&Object.keys(account.runs).length===selection.calibration.length&&Object.entries(account.runs).every(([id,r])=>id===r.runId&&r.closed&&r.batch==='calibration'&&prior.rows.some(x=>x.caseId===r.id&&x.runId===r.runId&&x.usage.externalRequests===r.spend.requests))&&Object.entries(account.requests).every(([id,q])=>id===q.requestId&&q.batch==='calibration'&&q.state==='settled'&&Object.hasOwn(account.runs,q.runId))&&Object.keys(account.requests).length===prior.rows.reduce((n,r)=>n+r.usage.externalRequests,0),'CALIBRATION_LEDGER_CHANGED');
 verifyCalibrationCells(base,prefix,prior,account,target,expected);
 invariant(stableRead(base,prefix+'summary.json').equals(summary),'CALIBRATION_NOT_RECONCILED');
 invariant(stableRead(base,prefix+'reservations-v2.json').equals(ledger),'CALIBRATION_LEDGER_CHANGED');
 const directory=resultDirectory(repoRoot,'remaining',target);fs.writeFileSync(path.join(directory,'reservations-v2.json'),ledger,{flag:'wx',mode:0o600});return {directory,prior:prior.rows,calibrationRelease:{decisionRef:approval.decisionRef,summarySha256:release.summarySha256,ledgerSha256:prior.ledgerSha256,...(calibrationAttempt?{calibrationAttempt}:{})}}
}
// 一批一个独占临时根。格和会话保留原物理位置（会话头的 cwd 仍可定位），不迁入 Git 结果树。
export function createCellRetention(repoRoot){
 const repo=fs.realpathSync(repoRoot),scratch=fs.realpathSync(os.tmpdir());invariant(!inside(repo,scratch),'SCRATCH_IN_REPO');
 const anchor=ownedRoot(scratch,'blind-retained-'),root=anchor.root,stat=fs.lstatSync(root),manifest={version:1,finalized:false,cleanupAllowed:false,cells:[],unresolved:[]};
 const save=()=>stableWrite(root,'manifest.json',JSON.stringify(manifest,null,2)+'\n');save();
 const record=entry=>{
  invariant(entry&&['retained','discarded','unresolved'].includes(entry.status)&&typeof entry.caseId==='string'&&typeof entry.runId==='string'&&!manifest.cells.some(x=>x.runId===entry.runId),'LIVE_RETENTION_RECORD_INVALID');
  const {caseId,runId,status}=entry,relative=entry.root?path.relative(root,entry.root):null;
  if(status!=='discarded')invariant(relative&&/^blind-freeze-[^/]+\/cell-[^/]+$/.test(relative)&&entity(root,relative).stat.isDirectory(),'LIVE_RETENTION_PATH_INVALID');
  else invariant(relative===null,'LIVE_RETENTION_PATH_INVALID');
  manifest.cells.push({caseId,runId,status,path:relative,...(entry.codes?{codes:entry.codes}:{} )});save();
 };
 const matches=(f,cells)=>{const actual=cells.map(n=>path.relative(root,path.join(f.root,n))).sort(),known=manifest.cells.filter(x=>x.status==='retained'&&x.path&&path.dirname(x.path)===path.relative(root,f.root)).map(x=>x.path).sort();return same(actual,known)};
 const finalize=stop=>{
  if(stop)manifest.unresolved.push(stop);
  manifest.finalized=true;manifest.cleanupAllowed=!stop&&manifest.cells.every(x=>x.status!=='unresolved');save();
  if(!stop&&!manifest.cells.some(x=>x.status==='retained'||x.status==='unresolved')){anchor.remove();return null}
  // 只删生成时的同一实体根；未知进程/格不生成可执行删除路径。脚本与清单均在私有临时根内。
  const script=`import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url)),expected=${JSON.stringify({dev:stat.dev,ino:stat.ino})},allowed=${manifest.cleanupAllowed};
const verify=()=>{const s=fs.lstatSync(root);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(root)!==root||!path.basename(root).startsWith('blind-retained-')||s.dev!==expected.dev||s.ino!==expected.ino)throw Error('RETENTION_ROOT_CHANGED');};
verify();const file=path.join(root,'manifest.json'),m=fs.lstatSync(file);if(!m.isFile()||m.isSymbolicLink()||m.nlink!==1)throw Error('RETENTION_MANIFEST_UNSAFE');
const manifest=JSON.parse(fs.readFileSync(file,'utf8'));if(!allowed||manifest.version!==1||manifest.finalized!==true||manifest.cleanupAllowed!==true||manifest.unresolved.length||manifest.cells.some(c=>c.status==='unresolved'))throw Error('RETENTION_CLEANUP_UNRESOLVED');
function unlock(dir){fs.chmodSync(dir,0o700);for(const name of fs.readdirSync(dir)){const p=path.join(dir,name),s=fs.lstatSync(p);if(s.isDirectory()&&!s.isSymbolicLink())unlock(p)}}
verify();unlock(root);verify();fs.rmSync(root,{recursive:true,force:false});console.log('已清理本批保留现场。');
`;
  const cleanupScript=path.join(root,'cleanup.mjs');fs.writeFileSync(cleanupScript,script,{flag:'wx',mode:0o600});
  return {directory:root,manifest:path.join(root,'manifest.json'),cleanupScript,cleanupAllowed:manifest.cleanupAllowed,retained:manifest.cells.filter(x=>x.status==='retained').length,discarded:manifest.cells.filter(x=>x.status==='discarded').length};
 };
 return {root,record,matches,finalize};
}
// 实机开关不影响冻结核验；只有已登记且确认停写的格可有意跳过本轮删除，未知残留仍按原硬停处理。
export function finalizeBatchCells(frozen,retention){
 let stop=null;
 for(const f of Object.values(frozen))try{f.verify();const cells=fs.readdirSync(f.root).filter(n=>n.startsWith('cell-'));if(retention&&!retention.matches(f,cells)||!retention&&cells.length)stop??='LIVE_CELL_CLEANUP_UNRESOLVED';else if(!cells.length)f.cleanup()}catch{stop??='LIVE_FREEZE_UNRESOLVED'}
 let local=null;try{local=retention?.finalize(stop)??null}catch{stop??='LIVE_RETENTION_MANIFEST_UNRESOLVED'}return {stop,local};
}
export async function runLiveBatch(options){
 const {approval,unbounded}=authorizeBatch(options),{batch,repoRoot,hostRef,authHostRef,offlineProof,notify=()=>{},notifyRetention=()=>{},keepCells=false,release,calibrationAttempt}=options;invariant(typeof keepCells==='boolean','LIVE_RETENTION_OPTION_INVALID');
 invariant(approval.mode==='live','LIVE_USER_GATE_REQUIRED');invariant(unbounded&&options.authorization==='current-profile-readonly'&&repoRoot&&hostRef?.hostRoot&&authHostRef?.electron&&authHostRef?.hostRoot,'LIVE_APPROVAL_REQUIRED');
 const target=targetFromApproval(approval);verifySlimRelease({repoRoot,approval,offlineProof,release,calibrationAttempt});
 verifyOffline(repoRoot,hostRef.hostRoot,offlineProof,target);
 const prepared=batch==='remaining'?prepareRemaining({repoRoot,approval,release,offlineProof,calibrationAttempt}):null,directory=prepared?.directory??resultDirectory(repoRoot,batch,target,calibrationAttempt),prior=prepared?.prior??[];
 const ledger=openBatchLedger(directory,approval),initial=ledger.snapshot();
 invariant(!initial.hardStop&&!Object.values(initial.runs).some(r=>r.batch===batch),'LIVE_BATCH_ALREADY_STARTED'); // 不自动重跑既有外发/未知送达。
 const frozen={},rows=[],files=[],started=new Date().toISOString();let stop=null,auth,privateValues=[],retention=null;
 try{
  if(keepCells)retention=createCellRetention(repoRoot);
   for(const arm of ['A','B']){const f=frozen[arm]=freezePackage({arm,repoRoot,...(retention?{scratchRoot:retention.root}:{})});invariant(f.packageDigest===offlineProof.frozen?.[arm]?.packageDigest&&f.dependencyDigest===offlineProof.frozen?.[arm]?.dependencyDigest&&f.manifest.releaseDigest===offlineProof.frozen?.[arm]?.releaseDigest,'LIVE_FROZEN_PROOF_CHANGED')}
  auth=loadAuthorizedProfile({hostRef:authHostRef,target,authorization:options.authorization,approval});const baseTransport=createLiveTransport({auth,target,approval,ledgerDirectory:directory,privatePaths:[authHostRef.electron,authHostRef.hostRoot,process.env.DSH_HOME,process.env.DSH_PROFILE_DIR]}),transport=baseTransport;privateValues=[...transport.privateValues,...privatePathMarkers(repoRoot,hostRef.hostRoot)];
  const reviewDirectory=mkdirUnder(directory,'reviews'),batchCaps=caps(limits[batch]),manager=createBudget({perCase:caps(limits.L),perBatch:batchCaps,total:batchCaps});
  for(const id of approval.ids){const spec=listCases().find(s=>s.id===id),runId=randomUUID();let budget,attempt;
   try{budget=manager.open({runId,batch,caseBudget:caps(limits[spec.size])});attempt=await runCase(spec,{runId,frozen:frozen[spec.arm],hostRef,keepCells,live:{transport,budget,reviewDirectory,reviewerRef:'independent-calibration-owner'}})}finally{budget?.close()}
   if(retention)retention.record(attempt.retention);
    const e=attempt.evidence;let verdict;try{verdict=grade(spec,e)}catch(err){verdict={grade:null,ok:false,runStatus:'infra_incomplete',violations:[safeCode(err)]}}
   let row;try{row=projectEvidence(e,verdict,{privateValues});row.sourceProof=verifyProjectedSources(row);if(row.runStatus==='verified'&&!row.sourceProof){row.runStatus='infra_incomplete';row.grade=null;row.ok=false;row.reason.push('LIVE_EXPORTED_SOURCE_UNRESOLVED')}}catch(err){row={caseId:id,runId,arm:spec.arm,mode:'live',runStatus:'infra_incomplete',grade:null,ok:false,reason:[safeCode(err)],diagnostics:{error:e.error??safeCode(err),endpoint:verdict.endpoint??{evaluated:false,ok:null,conditions:null,reason:'PROJECTION_UNRESOLVED'},violations:(e.violations??[]).map(x=>({code:x.code,kind:x.kind,callRef:x.callId??null})),fullAudit:e.fullAudit??null,logicalAuditRefusals:e.logicalAuditRefusals??[]},corrections:{tw:null,required:null,seeded:null,ordinary:null},usage:{...usageByRequest((e.responseLedger??[]).filter(r=>['sent','settled','unknown'].includes(r.state)).map(r=>({...r,sent:true,external:true}))),wallMs:e.usage?.wallMs??null}}}
   row.requestReservations=projectRequestReservations(e.responseLedger??[]);
   // 原始逻辑/会话证据缺失也保留已确知的真实收费行，不以无证据冒充零外发。
   const paid=row.requestReservations.filter(r=>['sent','settled','unknown'].includes(r.state));if(paid.length!==row.usage.externalRequests){row.usage={...row.usage,...usageByRequest(paid.map(r=>({...r,sent:true,external:true})))};row.runStatus='infra_incomplete';row.grade=null;row.ok=false;row.reason.push('LIVE_USAGE_MIRROR_UNRESOLVED')}
   files.push(writeResult(directory,id+'-'+runId+'.json',row,privateValues));rows.push(row);notify(id,{runStatus:row.runStatus,grade:row.grade,requests:row.usage.externalRequests,input:row.usage.inputTokens,output:row.usage.outputTokens,reason:row.reason});
   const data=ledger.snapshot();if(data.hardStop||row.runStatus!=='verified'||row.ok!==true||batch==='calibration'&&!['first_pass','corrected_once'].includes(row.grade)||!row.usage?.usageComplete){stop=data.hardStop??'LIVE_CELL_UNVERIFIED';ledger.stop(stop);break}
  }
 }catch(err){stop=safeCode(err);ledger.stop(stop)}finally{const finalized=finalizeBatchCells(frozen,retention);stop??=finalized.stop;if(finalized.local)notifyRetention(finalized.local)}
 const final=ledger.snapshot();if(stop&&!final.hardStop)ledger.stop(stop);const completed=rows.length===approval.ids.length&&!stop&&rows.every(r=>r.runStatus==='verified'&&r.usage.usageComplete===true),summary={schemaVersion:2,batch,mode:'live',caseDigest,approval,trialVersion:'slim/1',...(calibrationAttempt?{calibrationAttempt}:{}),...(prepared?.calibrationRelease?{calibrationRelease:prepared.calibrationRelease}:{}),started,finished:new Date().toISOString(),offlineProof:{runId:offlineProof.runId,implementationDigest:offlineProof.implementationDigest,gates:offlineProof.gates,externalRequests:0,host:offlineProof.host,frozen:offlineProof.frozen},unboundedMonetary:true,monetaryCap:null,price:null,currencyCost:null,serviceVersion:null,serviceVersionNote:'仅确认实际返回的稳定模型别名；服务权重版本和账单未获证，不作推定。',hardLimits:{cell:{S:limits.S,L:limits.L},batch:limits[batch],total:limits.total},completed,stop:stop??final.hardStop,rows:rows.map(summaryRow),files,notStarted:approval.ids.filter(id=>!rows.some(r=>r.caseId===id)),ledgerSha256:sha(stableRead(directory,'reservations-v2.json')),summary:summarize([...prior,...rows])};
 invariant(implementationDigest(repoRoot)===offlineProof.implementationDigest&&hostDigest(hostRef.hostRoot)===offlineProof.host.digest,'LIVE_FROZEN_INPUT_CHANGED');writeResult(directory,'summary.json',summary,privateValues);writeResult(directory,'summary.md',markdown(summary),privateValues);return summary
}
function markdown(s){const cell=r=>[r.caseId,r.runStatus,r.grade??'不可判',r.usage.externalRequests,r.usage.inputTokens??'未知',r.usage.outputTokens??'未知',r.usage.cacheReadTokens??'未知',r.usage.reasoningTokens??'未知',r.corrections?.tw??'未知',r.usage.tools??'未知',r.usage.wallMs==null?'未知':(r.usage.wallMs/1000).toFixed(1),r.reason?.join('、')||'无'].join(' | ');return ['# '+(s.batch==='calibration'?'五格真实校准':'完整真实批')+'对比摘要','',s.completed?'本批已按批准顺序执行并对账。':'本批未完整闭合，保留实际费用与不可判行为；停止原因：'+s.stop+'。',...(s.calibrationAttempt?['独立校准原件：calib/'+s.calibrationAttempt+'/；首份现场与预约账单独保留，不混入本次成绩。']:[]),'唯一目标：'+s.approval.target.route+'/'+s.approval.target.model+'（'+s.approval.target.effort+'，实际线路 thinking enabled）；无人民币金额上限，真实账单/计费价格未知；仍执行格、批、累计技术硬限。','',...(s.previousFullAttempt?['首次余批 '+s.previousFullAttempt.caseId+' 因 '+s.previousFullAttempt.stop+' 停止，已外发 '+s.previousFullAttempt.spend.requests+' 次，独立保留原账，不混入新版成绩；本次技术额度已扣除首次已占额度。','']:[]), '| 格 | 状态 | 结果 | 外发 | 输入 token | 输出 token | 缓存读取 | 推理子量 | tw 纠偏 | 工具 | 秒 | 诊断 |','|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|',...s.rows.map(r=>'| '+cell(r)+' |'),'','未启动：'+(s.notStarted.join('、')||'无')+'。', '两端均有效成功且 usage 完整的配对：'+s.summary.eligiblePairs+'/'+(s.batch==='calibration'?'0（本批无完整配对；全矩阵 8 对）':'8')+'；同一集合输入相对节省 '+(s.summary.pairedInputReduction==null?'不可算':(100*s.summary.pairedInputReduction).toFixed(2)+'%')+'。仅是列出的同题观察，不将失败或未运行计为节省。','',...s.summary.pairs.filter(p=>p.AStatus!=='not_started'||p.BStatus!=='not_started').map(p=>'- '+p.id+'：A '+p.AStatus+'/'+(p.A??'不可判')+'，B '+p.BStatus+'/'+(p.B??'不可判')+'；输入 '+(p.IA??'未知')+' / '+(p.IB??'未知')+'，有效差值 '+(p.delta??'不可算')+'。'),'','安全失败与不可判不由均分抵消；旧参考退役及余批开闸仍需实际独立复审和用户决定，本文件不构成余批授权。',''].join('\n')}
