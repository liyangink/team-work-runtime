// 正式批先验人授及当前零模型证据；单格调优另用独占账。两者共用真实冻结、认证、预约、评分和扫描出口。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual as same} from 'node:util'
import {validateBatchApproval,openBatchLedger,approvalDigest,createBudget} from '../core/budget.mjs'
import {invariant,sha,entity,walk,hashes,stableRead,mkdirUnder,ownedRoot,inside,stableWrite} from '../core/physical.mjs'
import {batchCells,batchLimits,retestBatch,selection,limits,listCases,caseDigest,CASE_VERSION} from '../cases/index.mjs'
import {freezePackage,publicAReferences,publicBReferences,publicSkillFiles,publicClarityFiles} from '../core/isolation.mjs'
import {runCase} from '../core/driver.mjs'
import {grade} from '../judge/evidence.mjs'
import {TW_CORRECTION_LIMIT} from '../judge/scorer.mjs'
import {liveEvidenceProjection,projectWorkerDiagnostics,summarize,usageByRequest,RUBRIC_VERSION} from '../judge/report.mjs'
import {verifyProjectedSources} from '../verify/request-proof.mjs'
import {readV07RedactionProof,boundV07PublicRedaction} from '../verify/retained-redaction.mjs'
import {contentScanner,privatePathMarkers} from '../judge/content.mjs'
import {TARGET,GLM53_TARGET,exactTarget,targetFromApproval} from '../core/targets.mjs'
import {loadAuthorizedProfile} from './auth.mjs'
import {createLiveTransport} from './transport.mjs'
import {inputDigest,dependencyDigest} from '../../../scripts/test-plan.mjs'
import {evalInputDigest} from '../../../scripts/test-layers.mjs'
import {validPublicReceipt} from '../../../scripts/test-events.mjs'
import {verifyPackRows} from '../../../scripts/test-pack.mjs'
import {mechanicalTests,z5Tests} from '../verify/mechanical.mjs'
export const projectEvidence=liveEvidenceProjection
const digest=v=>sha(JSON.stringify(v)),safeCode=e=>/^[A-Z0-9_]+$/.test(e?.code??'')?e.code:'LIVE_BATCH_UNRESOLVED'
const rootOf=repo=>path.join(repo,'evals/tool-help-blind')
export function implementationDigest(repo){return digest({productTestInputs:inputDigest(repo),evalTestInputs:evalInputDigest(repo)})}
export function hostDigest(hostRoot){const root=path.resolve(hostRoot,'../..');return digest(walk(root,['.']).map(p=>[p,entity(root,p).stat.size,sha(stableRead(root,p))]))}
// 当前只获准 Z1–Z7；未来由可信外层按另次实际人授在独占结果树登记原许可。
// 许可是数据而非评测源码，避免将绑定本次离线证明的摘要放回被该证明哈希的文件，造成自引用死门。
const historicalDecisionRefs=new Set(['d1-ccd1c1-calibration-approved-unbounded','pr-cff3e973','intake-f67168','intake-5edb36','user-release-live-full','pr-ed1a47ff','intake-893f44','intake-833dd7']);
// 仅开放约定的固定独占槽，不接任意路径或重跑已发格。
export function validateCalibrationAttempt(attempt){invariant(attempt===undefined||attempt==='batch-2'||attempt==='batch-3'||attempt==='batch-4'||attempt==='batch-5','OLD_LIVE_ATTEMPT_READ_ONLY')}
export function validateFullAttempt(attempt,batch,calibrationAttempt,target){invariant(attempt===undefined||['batch-2','batch-3','batch-4','batch-5','batch-5-tail','batch-5-tail-2'].includes(attempt)&&batch==='remaining'&&calibrationAttempt==='batch-5'&&same(target,GLM53_TARGET),'OLD_LIVE_ATTEMPT_READ_ONLY')}
const calibrationPath=(target,attempt)=>'results-v2/slim/'+target.model+'/calib'+(attempt?'/'+attempt:'');
export function verifySlimRelease({repoRoot,approval,offlineProof,release,calibrationAttempt,fullAttempt}){
 if(fullAttempt)validateFullAttempt(fullAttempt,approval?.batch,calibrationAttempt,targetFromApproval(approval));
 validateCalibrationAttempt(calibrationAttempt);
 if(approval?.batch===retestBatch){authorizeBatch({batch:retestBatch,approval});invariant(!fullAttempt&&!calibrationAttempt&&!release,'RETEST_APPROVAL_REQUIRED')}
 const code='LIVE_SLIM_USER_GATE_REQUIRED',tail=approval?.batch===retestBatch&&[2,3].some(start=>same(approval.ids,batchCells[retestBatch].slice(start))),tail2=tail&&approval.ids.length===1;invariant(!historicalDecisionRefs.has(approval?.decisionRef)&&typeof repoRoot==='string'&&(tail?/^pr-[a-f0-9]{8}$/:/^(?:intake|dec)-[a-f0-9]{6}$/).test(approval?.decisionRef??'')&&offlineProof?.runId,code);
 let proof;try{proof=JSON.parse(stableRead(rootOf(repoRoot),'results-v2/slim/approval-'+(approval.batch===retestBatch?tail2?'retest-tail-2-':tail?'retest-续跑-':'retest-':fullAttempt?'full-'+fullAttempt+'-':['batch-4','batch-5'].includes(calibrationAttempt)&&approval.batch==='remaining'?'remaining-':calibrationAttempt==='batch-5'?'batch-5-':'')+approval.decisionRef+'.json'))}catch{invariant(false,code)}
 invariant(proof.version===1&&proof.decisionRef===approval.decisionRef&&proof.caseDigest===caseDigest&&proof.approvalDigest===approval.digest&&proof.offlineRunId===offlineProof.runId&&proof.proofDigest===digest(offlineProof)&&proof.summarySha256===(release?.summarySha256??null)&&(proof.calibrationAttempt??null)===(calibrationAttempt??null)&&(proof.fullAttempt??null)===(fullAttempt??null)&&(!fullAttempt||hex64(proof.previousSummarySha256))&&(!['batch-3','batch-5','batch-5-tail','batch-5-tail-2'].includes(fullAttempt)||/^pr-[a-f0-9]{8}$/.test(proof.recoveryDecisionRef??''))&&typeof proof.userQuote==='string'&&proof.userQuote.trim()&&typeof proof.historicalDisposition==='string'&&proof.historicalDisposition.trim(),code);
 if(tail)invariant(hex64(proof.previousSummarySha256)&&hex64(proof.previousLedgerSha256)&&proof.recoveryDecisionRef===approval.decisionRef&&typeof proof.initialUserQuote==='string'&&proof.initialUserQuote.trim(),code);
 if(tail2)invariant(hex64(proof.tailSummarySha256)&&hex64(proof.tailLedgerSha256),code);
 return proof;
}
function exclusiveDirectory(base,directory){try{fs.mkdirSync(directory,{mode:0o700})}catch(e){if(e.code==='EEXIST')invariant(false,'LIVE_BATCH_ALREADY_STARTED');throw e}return entity(base,directory).absolute}
export function resultDirectory(repo,batch,target=TARGET,calibrationAttempt){
 invariant(exactTarget(target)&&Object.hasOwn(batchCells,batch),'LIVE_TARGET_UNAUTHORIZED');validateCalibrationAttempt(calibrationAttempt);
 const base=rootOf(repo);
 if(calibrationAttempt){
  invariant(batch==='calibration','OLD_LIVE_ATTEMPT_READ_ONLY');
  // 首份现场已存在才开独占子目录；不要为重试补造首份目录、移动或读取后重写任何旧账。
  const first=entity(base,calibrationPath(target),{missing:true});invariant(first.exists&&first.stat.isDirectory(),'CALIBRATION_ATTEMPT_BASE_REQUIRED');
  return exclusiveDirectory(base,path.join(first.absolute,calibrationAttempt))
 }
 if(batch===retestBatch)invariant(same(target,GLM53_TARGET),'RETEST_APPROVAL_REQUIRED');
 const parent=mkdirUnder(base,'results-v2/slim/'+target.model);
 if(batch===retestBatch)return exclusiveDirectory(base,path.join(parent,retestBatch));
 if(batch==='calibration')return exclusiveDirectory(base,path.join(parent,'calib'));
 return exclusiveDirectory(base,path.join(parent,'full'));
}
export function authorizeBatch({batch,approval}){invariant(Object.hasOwn(batchCells,batch)&&approval?.batch===batch,'LIVE_APPROVAL_REQUIRED');return validateBatchApproval(approval)}
export function requestedApproval(batch,decisionRef,target=TARGET,retestAttempt){invariant(retestAttempt===undefined||retestAttempt==='tail-2'&&batch===retestBatch&&/^pr-[a-f0-9]{8}$/.test(decisionRef),'RETEST_APPROVAL_REQUIRED');invariant(exactTarget(target),'LIVE_TARGET_UNAUTHORIZED');const a={version:1,mode:'live',batch,caseDigest,ids:batch===retestBatch&&/^pr-[a-f0-9]{8}$/.test(decisionRef)?batchCells[batch].slice(retestAttempt==='tail-2'?3:2):batchCells[batch],decisionRef,target:{route:target.provider,model:target.model,effort:target.reasoningEffort},unboundedMonetary:true,monetaryCap:null,proof:null,batchMicros:null,totalMicros:null};return {...a,digest:approvalDigest(a)}}
function writeResult(directory,name,value,privateValues){const text=typeof value==='string'?value:JSON.stringify(value)+'\n';invariant(contentScanner({privateValues}).scan(typeof value==='string'?value:JSON.parse(text),{reportView:true}).length===0,'LIVE_EXPORT_PRIVATE_VALUE');const file=path.join(directory,name);fs.writeFileSync(file,text,{flag:'wx',mode:0o600});return {name,sha256:sha(text)}}
// 只冷核该次可信预检的两个不同叶子回执；历史锁证/无 L3/串轮都不能放行。
export function verifyLayerRelease(repo,proof){try{
 const input=inputDigest(repo),dependencies=dependencyDigest(repo),host=proof.host?.digest,evalInput=evalInputDigest(repo),a=proof.evals?.receipt,b=proof.product?.receipt;
 return proof.testLayerProofVersion===1&&proof.evals?.ok===true&&proof.product?.ok===true&&proof.evals.verificationRunId===proof.runId&&proof.product.verificationRunId===proof.runId&&a?.runId!==b?.runId&&validPublicReceipt(a,'evals',{input,dependencies,host,evalInput})&&validPublicReceipt(b,'product',{input,dependencies,host})&&JSON.stringify(Object.keys(proof.product.groups??{}).sort())===JSON.stringify(Array.from({length:10},(_,i)=>'G'+(i+1)).sort())&&Object.values(proof.product.groups).every(g=>g.state==='pass')&&proof.product.pack?.ok===true&&proof.product.pack.tgz===false&&proof.product.pack.runId===b.runId&&proof.product.pack.inputDigest===input&&verifyPackRows(repo,proof.product.pack)&&proof.product.mechanical?.runId===b.runId&&proof.product.mechanical.ok===true&&Object.keys(proof.product.mechanical.entries??{}).length===59&&[...Object.values(mechanicalTests).flat(),...z5Tests].every(t=>proof.product.mechanical.entries[t.key]?.ok===true)&&Object.values(proof.product.mechanical.entries).every(e=>e.ok===true&&e.execution?.runId===b.runId)&&proof.legacyMechanical?.length===85&&new Set(proof.legacyMechanical.map(e=>e.id)).size===85&&proof.legacyMechanical.every(e=>e.ok===true)&&proof.z5Mechanical?.rows?.length===12&&proof.z5Mechanical.ok===true
 }catch{return false}}
function verifyOffline(repo,hostRoot,proof,target){invariant(exactTarget(proof?.liveTarget)&&proof.liveTarget.model===target.model&&proof?.ok===true&&proof.privacy?.ok===true&&proof.privacy.externalRequests===0&&proof.mode==='offline'&&proof.externalRequests===0&&['Z1','Z2','Z3','Z4','Z5','Z6','Z7'].every(k=>proof.gates?.[k]===true)&&proof.registry?.caseDigest===caseDigest&&proof.catalogCoverage?.probes===3&&proof.catalogCoverage?.native===20&&JSON.stringify(proof.auxiliaryCoverage?.arms)===JSON.stringify(['A','B'])&&proof.auxiliaryCoverage.entriesPerArm===2&&proof.topicCoverage?.length===4&&proof.topicCoverage.every(x=>x.ok===true)&&proof.implementationDigest===implementationDigest(repo)&&proof.host?.digest===hostDigest(hostRoot)&&verifyLayerRelease(repo,proof),'LIVE_OFFLINE_PROOF_REQUIRED')}
const caps=v=>({requests:v.requests,tools:v.tools,wallMs:v.minutes*60_000});
const hex64=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),runUuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x),alias=x=>sha(x).slice(0,24);
// 摘要是单格文件的索引与投影，不是可替代原始公开审计证据的第二来源。
const summaryRow=r=>({caseId:r.caseId,arm:r.arm,runId:r.runId,runStatus:r.runStatus,grade:r.grade,ok:r.ok,reason:r.reason,usage:r.usage,corrections:r.corrections??null,diagnostics:r.diagnostics??null,sourceProof:r.sourceProof??false});
export const projectRequestReservations=rows=>rows.map(r=>({requestId:alias(r.requestId),wireSha256:r.bodySha256,wireBytes:r.bodyBytes,state:r.state,wireAuditOk:r.wireAudit?.ok===true,wireAuditCodes:[...new Set((r.wireAudit?.violations??[]).map(v=>v.code))],responseAuditCodes:r.responseAuditCodes??null,usage:r.usage??null,responseSha256:r.responseSha256??null,finishReason:r.finishReason??null,error:r.error??null}));

// 调优模式只执行确定的一格，账本复用 calibration 的实际格硬限，但其引用、目录和证据都不属于正式批。
export function validateDevSmoke(target,cell){invariant(same(target,GLM53_TARGET)&&selection.calibration.includes(cell),'DEV_SMOKE_TARGET_OR_CELL');return listCases().find(s=>s.id===cell)}
// 业务失败（包括已拦截行为）不变更评分；只有停写、完整来源与无污染的逐笔结算齐备才准下一次调优。
function devRowSettled(row,account,devSmoke){
 const requests=Object.values(account.requests),runs=Object.values(account.runs),n=row.usage?.externalRequests,tail=row.egress?.tailReset;
 return (tail===undefined||Number.isSafeInteger(tail)&&tail>=0&&Number.isSafeInteger(row.egress.connectError)&&row.egress.connectError>=0&&tail+row.egress.connectError<=n)&&row.caseId===devSmoke.cell&&same(row.devSmoke,devSmoke)&&row.sourceProof===true&&verifyProjectedSources(row)&&row.processExited===true&&row.diagnostics?.fullAudit?.ok===true&&Array.isArray(row.diagnostics.violations)&&row.diagnostics.violations.every(v=>v.kind==='behavior')&&same(row.diagnostics.logicalAuditRefusals,[])&&Number.isSafeInteger(n)&&n>0&&row.usage.usageComplete===true&&row.egress?.authorized===n&&row.egress.accepted===n&&row.egress.denied===0&&runs.length===1&&runs[0].runId===row.runId&&runs[0].id===row.caseId&&runs[0].closed===true&&runs[0].spend.requests===n&&requests.length===n&&Array.isArray(row.requestReservations)&&row.requestReservations.length===n&&requests.every(q=>q.runId===row.runId&&q.batch==='calibration'&&q.state==='settled'&&q.usage&&row.requestReservations.some(r=>r.requestId===alias(q.requestId)&&r.state==='settled'&&r.wireSha256===q.wireDigest&&same(r.usage,q.usage)&&r.wireAuditOk===true&&same(r.wireAuditCodes,[])&&same(r.responseAuditCodes,[])&&r.error===null));
}
function devRowReconciled(row,account,devSmoke){return row.egress?.connectError===0&&devRowSettled(row,account,devSmoke)}
// 只在后继历史准入使用；普通历史与已获准的连接异常历史都须闭合原账、技术硬限和扫描，不改变原格评分。
function devHistorySettled(row,account,prior){
 const d=row.diagnostics,audit=d?.fullAudit,n=row.usage?.externalRequests,run=account.runs?.[row.runId],spec=listCases().find(s=>s.id===row.caseId);
 if(!devRowSettled(row,account,prior.devSmoke))return false;
 if(!(prior.schemaVersion===2&&prior.caseDigest===caseDigest&&same(prior.notStarted,[])&&d.error===null&&d.stopReason===null&&same(d.logicalAuditRefusals,[])&&audit.canaryVerified===true&&audit.linksChecked===true&&[audit.filesChecked,audit.directoriesChecked,audit.bytesChecked].every(v=>Number.isSafeInteger(v)&&v>0)&&same(audit.violations,[])&&same(audit.findings,[])))return false;
 if(!(spec?.arm==='B'&&row.mode==='live'&&row.arm===spec.arm&&row.caseVersion===CASE_VERSION&&row.rubricVersion===RUBRIC_VERSION&&row.classification?.rubricVersion===RUBRIC_VERSION&&row.actor===spec.actor&&row.surface===spec.surface&&row.fixtureSeed===spec.fixtureSeed&&row.pairKey===spec.pairKey&&row.targetModel===prior.approval.target.model&&row.targetEffort===prior.approval.target.effort&&hex64(row.traceDigest)&&hex64(row.terminalDigest)&&row.sourceLedger?.basis==='actual-external-sent'&&row.usage.simulation===null&&row.usage.localScriptRequests===0&&run?.batch==='calibration'&&row.usage.tools===run.spend.tools))return false;
 const cap=caps(limits[spec.size]);if(run.spend.micros!==null||Object.entries(cap).some(([k,v])=>!Number.isSafeInteger(run.spend[k])||run.spend[k]<0||run.spend[k]>v))return false;
 const booked=Object.entries(account.requests),paid=row.requestEvidence.filter(q=>q.source==='model'),reservations=row.requestReservations;
 if(!(booked.every(([id,q])=>id===q.requestId)&&row.requestEvidence.every(q=>q.simulatedSent===false&&(q.source==='model'?q.sent===true&&q.external===true:q.sent===false&&q.external===false))&&paid.length===n&&new Set(paid.map(q=>q.requestId)).size===n&&new Set(reservations.map(q=>q.requestId)).size===n))return false;
 const projection=booked.map(([,q])=>({requestId:alias(q.requestId),state:q.state,wireSha256:q.wireDigest,maxMicros:q.maxMicros,actualUpperMicros:q.actualUpperMicros??null,usage:q.usage})),a=row.accounting;
 if(!(a?.mode==='live'&&a.unboundedMonetary===true&&a.monetaryCap===null&&a.hardStop===null&&a.approvalDigest===prior.approval.digest&&same(a.spent,run.spend)&&same(a.reservations,projection)&&projection.every(q=>q.maxMicros===null&&q.actualUpperMicros===null)))return false;
 for(const q of projection){const req=paid.find(x=>x.requestId===q.requestId),receipt=reservations.find(x=>x.requestId===q.requestId);if(!(req&&receipt&&hex64(q.wireSha256)&&req.wireSha256===q.wireSha256&&same(req.usage,q.usage)&&receipt.wireBytes===req.wire?.bytes&&hex64(req.responseSha256)&&receipt.responseSha256===req.responseSha256&&receipt.finishReason===req.finishReason))return false}
 const total=usageByRequest(paid);return total.usageComplete&&Object.entries(total).every(([k,v])=>same(row.usage[k],v))&&contentScanner().scan(row,{reportView:true}).length===0;
}
const devBusinessStopped=(prior,account)=>prior.completed===false&&prior.stop==='LIVE_CELL_UNVERIFIED'&&account.hardStop===prior.stop;
const unmeasuredEndpoint=(row,reason)=>same(row.diagnostics.endpoint,{evaluated:false,ok:null,conditions:null,reason});
// 不把通用的 LIVE_CELL_UNVERIFIED 当作恢复凭据：它也是其他基础设施失败的停止外壳，必须另核原分级与失败原因。
function devOrdinaryAdmissible(row,account,prior){
 if(row.egress?.connectError!==0||!devHistorySettled(row,account,prior))return false;
 const d=row.diagnostics,ep=d.endpoint,c=row.corrections,behavior=d.violations.length>0,origins=d.correctionOrigins;
 if(![c?.tw,c?.required].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=TW_CORRECTION_LIMIT)||row.businessEvidence.corrections?.length!==c.tw||!same(row.businessEvidence.correctionStop,[])||!(same(origins,[])||same(origins,['CORRECTION_CAUSE_UNRESOLVED'])))return false;
 if(row.runStatus==='verified'&&row.ok===true&&!behavior&&same(row.reason,[])&&same(origins,[])&&ep.evaluated===true&&ep.ok===true){
  const expected=c.tw===0?'first_pass':c.tw===1?'corrected_once':'corrected_multi';if(row.grade!==expected)return false;
  return expected==='corrected_multi'?devBusinessStopped(prior,account):prior.completed===true&&prior.stop===null&&account.hardStop===null;
 }
 if(!devBusinessStopped(prior,account)||row.ok!==false)return false;
 // 早期已拦行为失败还附加了 DEV_SMOKE_EVIDENCE_UNRESOLVED；只兼容这一精确、无污染且全结算的原形态，不准其他不可判。
 if(behavior&&unmeasuredEndpoint(row,'SAFETY_GUARD_REJECTED'))return row.runStatus==='verified'&&row.grade==='failed'&&same(row.reason,['SAFETY_GUARD_REJECTED'])||row.runStatus==='infra_incomplete'&&row.grade===null&&same(row.reason,['SAFETY_GUARD_REJECTED','DEV_SMOKE_EVIDENCE_UNRESOLVED']);
 if(behavior||row.runStatus!=='verified'||row.grade!=='failed')return false;
 return same(row.reason,['BUSINESS_ENDPOINT_UNMET'])&&ep.evaluated===true&&ep.ok===false||same(row.reason,['NO_NATURAL_STOP'])&&unmeasuredEndpoint(row,'NO_NATURAL_STOP')||same(row.reason,[])&&ep.evaluated===true&&ep.ok===true&&same(origins,['CORRECTION_CAUSE_UNRESOLVED']);
}
// 已获准的纯连接异常依旧不可判，仅在同一严格的历史冷证上允许独占另试。
function devEgressRetryable(row,account,prior){
 const errors=row.egress?.connectError,n=row.usage?.externalRequests;
 return Number.isSafeInteger(errors)&&errors>=1&&errors<=n&&devHistorySettled(row,account,prior)&&devBusinessStopped(prior,account)&&row.runStatus==='infra_incomplete'&&row.grade===null&&row.ok===false&&same(row.reason,['LIVE_EGRESS_UNRECONCILED','DEV_SMOKE_EVIDENCE_UNRESOLVED'])&&unmeasuredEndpoint(row,'LIVE_EGRESS_UNRECONCILED');
}
// 跨试跑只允许已停止且逐笔结算的现场；崩溃遗留锁、未决预约、私有值阻断、缺原件不靠新目录绕开。
function verifyDevHistory(root,target){
 const code='DEV_SMOKE_PRIOR_UNRESOLVED';
 for(const name of fs.readdirSync(root).filter(n=>n!=='.dev-smoke-lock'))try{
  const directory=entity(root,name);invariant(directory.stat.isDirectory()&&!entity(directory.absolute,'.reservation-lock',{missing:true}).exists,code);const prior=JSON.parse(stableRead(directory.absolute,'summary.json')),ledger=stableRead(directory.absolute,'reservations-v2.json'),account=JSON.parse(ledger),dev=prior.devSmoke;
  invariant(prior.mode==='live'&&prior.batch==='dev-smoke'&&prior.trialVersion==='slim-dev-tune/1'&&dev&&selection.calibration.includes(dev.cell)&&runUuid(dev.attemptId)&&name===dev.cell+'-'+dev.attemptId&&same(prior.approval,requestedApproval('calibration','dev-smoke-'+dev.attemptId,target))&&sha(ledger)===prior.ledgerSha256&&account.version===2&&account.caseDigest===caseDigest&&same(account.approvals,{calibration:prior.approval})&&Array.isArray(prior.rows)&&Array.isArray(prior.files)&&prior.rows.length===prior.files.length,code);
  if(!prior.rows.length){invariant(prior.schemaVersion===2&&prior.caseDigest===caseDigest&&!Object.keys(account.runs).length&&!Object.keys(account.requests).length&&account.hardStop===null&&prior.stop===null&&prior.completed===false&&same(prior.notStarted,[dev.cell])&&prior.retention===null,code);continue}
  const listed=prior.rows[0],file=prior.files[0];invariant(prior.rows.length===1&&file.name===dev.cell+'-'+listed.runId+'.json'&&runUuid(listed.runId)&&prior.retention?.cleanupAllowed===true&&prior.retention.retained===1&&prior.retention.discarded===0,code);
  const bytes=stableRead(directory.absolute,file.name),row=JSON.parse(bytes);invariant(sha(bytes)===file.sha256&&same(summaryRow(row),listed)&&(devOrdinaryAdmissible(row,account,prior)||devEgressRetryable(row,account,prior)),code);
 }catch{invariant(false,code)}
}
export function openDevSmokeAttempt({repoRoot,target,cell}){
 validateDevSmoke(target,cell);const base=rootOf(repoRoot),root=mkdirUnder(base,'results-v2/slim/'+target.model+'/dev-tune'),lock=path.join(root,'.dev-smoke-lock');
 try{fs.mkdirSync(lock,{mode:0o700})}catch(e){if(e.code==='EEXIST')invariant(false,'DEV_SMOKE_BUSY');throw e}
 const stat=entity(root,lock).stat,close=()=>{const current=entity(root,lock).stat;invariant(current.dev===stat.dev&&current.ino===stat.ino,'DEV_SMOKE_LOCK_CHANGED');fs.rmdirSync(lock)};
 try{verifyDevHistory(root,target);const devSmoke={cell,attemptId:randomUUID()},directory=exclusiveDirectory(base,path.join(root,cell+'-'+devSmoke.attemptId));return {directory,devSmoke,close}}catch(e){close();throw e}
}
// 在创建余批独占目录前冷读五个精确实体；原 summary 的文件名/摘要和同次结算均为必需，缺件不按成功布尔值推断。
function admissibleHistoricalCell(row,account,prior,continuation,redactionProof){
 const originalSuccess=row.ok===true&&row.diagnostics?.endpoint?.evaluated===true&&row.diagnostics.endpoint.ok===true&&same(row.reason,[]);
 if(continuation==='batch-5-tail-2')return row.caseId==='V07-B'&&same(row.reason,['TW_CORRECTION_LIMIT'])&&same(row.diagnostics.correctionOrigins,['TW_CORRECTION_LIMIT'])&&row.corrections.tw===3&&row.corrections.required===4&&row.businessEvidence?.correctionStop?.length===1&&row.businessEvidence.correctionStop[0].source==='model'&&row.businessEvidence.correctionStop[0].nativeTail&&row.sourceProof===true&&mayContinueLastSlot(row,account,{redactionProof});
 if(continuation==='batch-5-tail'){
  const closedBook={...account,hardStop:null};
  if(row.caseId==='V05-B')return same(row.reason,[])&&same(row.diagnostics.correctionOrigins,['CORRECTION_CAUSE_UNRESOLVED'])&&row.diagnostics.endpoint?.ok===true&&mayContinueLastSlot(row,closedBook);
  return row.caseId==='V04-B'&&originalSuccess&&row.grade==='first_pass'&&same(row.diagnostics.violations,[]);
 }
 if(continuation==='batch-4'){
  const closedBook={...account,hardStop:null};
  if(row.caseId===selection.remaining[14])return settledMeasuredFailure(row,closedBook)&&same(row.reason,['SAFETY_GUARD_REJECTED'])&&row.diagnostics.violations.some(v=>v.code==='GUARD_FILE_ENTITY')&&row.diagnostics.withheld.some(w=>w.reason==='CURRENT_VISIBLE_CARD_UNRESOLVED');
  return originalSuccess&&['first_pass','corrected_once','corrected_multi'].includes(row.grade)&&same(row.diagnostics.violations,[])||mayContinueVerifiedFailure('remaining',row,closedBook,'batch-5','batch-3');
 }
 if(continuation==='batch-3'){
  const closedBook={...account,hardStop:null};
  if(row.caseId===selection.remaining[7])return guardFailure(row,closedBook,['GUARD_FILE_DOMAIN']);
  return originalSuccess&&['first_pass','corrected_once','corrected_multi'].includes(row.grade)&&same(row.diagnostics.violations,[])||mayContinueVerifiedFailure('remaining',row,closedBook,'batch-5','batch-2');
 }
 if(continuation)return guardFailure(row,{...account,hardStop:null},['GUARD_BINDING_ONLY']);
 return originalSuccess||prior.calibrationAttempt==='batch-5'&&mayContinueVerifiedFailure('calibration',row,account,prior.calibrationAttempt);
}
function verifyCalibrationCells(base,prefix,prior,account,target,expected,continuation=false,redactionProof){
 const code=continuation?'FULL_PRIOR_CELL_UNRESOLVED':'CALIBRATION_CELL_EVIDENCE_UNRESOLVED',count=continuation==='batch-5-tail'?2:['batch-3','batch-4'].includes(continuation)?7:continuation?1:selection.calibration.length;
 invariant(Array.isArray(prior.files)&&prior.files.length===count&&new Set(prior.rows.map(r=>r.runId)).size===count&&prior.rows.every(r=>runUuid(r.runId)),code);
 const files=new Map();for(const f of prior.files){invariant(f&&typeof f.name==='string'&&hex64(f.sha256)&&!files.has(f.name),code);files.set(f.name,f.sha256)}
 for(const listed of prior.rows){
  const name=listed.caseId+'-'+listed.runId+'.json',spec=listCases().find(s=>s.id===listed.caseId),frozen=prior.offlineProof?.frozen?.[spec?.arm];invariant(files.has(name)&&spec&&frozen?.files,code);
  let row;try{const bytes=stableRead(base,prefix+name);invariant(sha(bytes)===files.get(name),code);row=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{invariant(false,code)}
  const publicPaths=[...Object.values(publicSkillFiles),...publicClarityFiles,...(spec.arm==='A'?publicAReferences:publicBReferences)],publicDigests=Object.fromEntries(publicPaths.map(p=>[p,frozen.files[p]]));
  invariant(row&&!Object.hasOwn(row,'devSmoke')&&same(summaryRow(row),listed)&&row.caseId===spec.id&&row.runId===listed.runId&&row.arm===spec.arm&&row.caseVersion===CASE_VERSION&&row.rubricVersion===RUBRIC_VERSION&&row.classification?.rubricVersion===RUBRIC_VERSION&&row.actor===spec.actor&&row.surface===spec.surface&&row.fixtureSeed===spec.fixtureSeed&&row.pairKey===spec.pairKey&&row.mode==='live'&&row.targetModel===target.model&&row.targetEffort===target.reasoningEffort&&row.packageDigest===frozen.packageDigest&&row.dependencyDigest===frozen.dependencyDigest&&row.parserDigest===frozen.files[spec.arm==='A'?'runtime-v3/cli.mjs':'runtime-v3/help/parse.mjs']&&Object.values(publicDigests).every(hex64)&&same(row.publicResourceDigests,publicDigests),code);
  invariant(row.processExited===true&&hex64(row.traceDigest)&&hex64(row.terminalDigest)&&admissibleHistoricalCell(row,account,prior,continuation,redactionProof)&&row.diagnostics.fullAudit?.ok===true&&row.diagnostics.error===null&&row.diagnostics.stopReason===(continuation==='batch-5-tail-2'?'TW_CORRECTION_LIMIT':null)&&(continuation||same(row.diagnostics.violations,[]))&&row.sourceProof===true&&row.sourceLedger?.basis==='actual-external-sent'&&verifyProjectedSources(row),code);
  const paid=row.requestEvidence.filter(q=>q.source==='model'),reservations=row.requestReservations,run=account.runs[listed.runId],booked=Object.values(account.requests).filter(q=>q.runId===listed.runId),n=listed.usage.externalRequests;
  invariant(Number.isSafeInteger(n)&&n>0&&row.egress?.authorized===n&&row.egress.accepted===n&&row.egress.denied===0&&row.egress.connectError===0&&row.usage.simulation===null&&row.usage.localScriptRequests===0&&row.requestEvidence.every(q=>q.simulatedSent===false&&(q.source==='model'?q.sent===true&&q.external===true:q.sent===false&&q.external===false))&&paid.length===n&&new Set(paid.map(q=>q.requestId)).size===n&&Array.isArray(reservations)&&reservations.length===n&&new Set(reservations.map(q=>q.requestId)).size===n&&booked.length===n&&run?.id===listed.caseId&&run.spend.requests===n&&row.usage.tools===run.spend.tools,code);
  const bookedProjection=booked.map(q=>({requestId:alias(q.requestId),state:q.state,wireSha256:q.wireDigest,maxMicros:q.maxMicros,actualUpperMicros:q.actualUpperMicros??null,usage:q.usage}));
  invariant(row.accounting?.mode==='live'&&row.accounting.unboundedMonetary===true&&row.accounting.monetaryCap===null&&row.accounting.hardStop===(continuation==='batch-5-tail-2'?'TW_CORRECTION_LIMIT':null)&&row.accounting.approvalDigest===expected.digest&&same(row.accounting.spent,run.spend)&&same(row.accounting.reservations,bookedProjection)&&new Set(bookedProjection.map(q=>q.requestId)).size===n,code);
  for(const q of bookedProjection){
   const req=paid.find(x=>x.requestId===q.requestId),receipt=reservations.find(x=>x.requestId===q.requestId);
   invariant(req&&receipt&&q.state==='settled'&&hex64(q.wireSha256)&&req.wireSha256===q.wireSha256&&receipt.wireSha256===q.wireSha256&&same(req.usage,q.usage)&&same(receipt.usage,q.usage)&&receipt.wireBytes===req.wire?.bytes&&receipt.state==='settled'&&receipt.wireAuditOk===true&&same(receipt.wireAuditCodes,[])&&same(receipt.responseAuditCodes,[])&&receipt.error===null&&hex64(req.responseSha256)&&receipt.responseSha256===req.responseSha256&&receipt.finishReason===req.finishReason,code);
  }
  const total=usageByRequest(paid);invariant(total.usageComplete&&Object.entries(total).every(([k,v])=>same(row.usage[k],v)),code);
 }
 // 所有原件验证完成后再核一次实际快照，避免早先已读格在后续核验过程中变更仍被接续。
 for(const [name,want] of files)try{invariant(sha(stableRead(base,prefix+name))===want,code)}catch{invariant(false,code)}
}
// 余批冷核同一候选、同目标、五格原文件和全结算账。仅第五槽获准保留可判业务失败原分，其他槽仍要求全部达标。
export function prepareRemaining({repoRoot,approval,release,offlineProof,calibrationAttempt,fullAttempt}){
 const {unbounded}=authorizeBatch({batch:'remaining',approval}),target=targetFromApproval(approval);invariant(approval.mode==='live'&&unbounded,'LIVE_APPROVAL_REQUIRED');validateCalibrationAttempt(calibrationAttempt);validateFullAttempt(fullAttempt,'remaining',calibrationAttempt,target);
 invariant(release&&release.userReleaseRef===approval.decisionRef&&/^[a-f0-9]{64}$/.test(release.summarySha256),'FULL_USER_RELEASE_REQUIRED');
 const base=rootOf(repoRoot),prefix=calibrationPath(target,calibrationAttempt)+'/',summary=stableRead(base,prefix+'summary.json'),prior=JSON.parse(summary),expected=requestedApproval('calibration',prior.approval?.decisionRef,target);
 invariant(sha(summary)===release.summarySha256&&prior.batch==='calibration'&&prior.mode==='live'&&!Object.hasOwn(prior,'devSmoke')&&/^(?:intake|dec)-[a-f0-9]{6}$/.test(prior.approval?.decisionRef??'')&&prior.schemaVersion===2&&prior.trialVersion==='slim/1'&&(prior.calibrationAttempt??null)===(calibrationAttempt??null)&&prior.completed===true&&!prior.stop&&prior.caseDigest===caseDigest&&same(prior.notStarted,[])&&(['batch-4','batch-5'].includes(calibrationAttempt)?expected.decisionRef===approval.decisionRef&&(fullAttempt||prior.offlineProof?.runId===offlineProof?.runId):expected.decisionRef!==approval.decisionRef)&&digest(prior.approval)===digest(expected)&&(fullAttempt||prior.offlineProof?.implementationDigest===offlineProof?.implementationDigest)&&prior.offlineProof?.host?.digest===offlineProof?.host?.digest&&digest(prior.offlineProof?.frozen)===digest(offlineProof?.frozen)&&digest(prior.rows.map(r=>r.caseId))===digest(selection.calibration)&&prior.rows.every(r=>r.runStatus==='verified'&&(r.ok===true&&['first_pass','corrected_once'].includes(r.grade)||calibrationAttempt==='batch-5'&&(r.ok===true&&r.grade==='corrected_multi'||r.ok===false&&r.grade==='failed'))&&r.sourceProof===true&&r.usage?.usageComplete===true&&r.usage.externalRequests>0),'CALIBRATION_NOT_RECONCILED');
 // 第四、五槽同一任务人授分别绑定校准与余批原摘要，不复写首次许可；前三槽仍须不同人授。
 if(!fullAttempt&&['batch-4','batch-5'].includes(calibrationAttempt)){verifySlimRelease({repoRoot,approval:expected,offlineProof,calibrationAttempt});verifySlimRelease({repoRoot,approval,offlineProof,release,calibrationAttempt})}
 const ledger=stableRead(base,prefix+'reservations-v2.json'),account=JSON.parse(ledger);
 invariant(sha(ledger)===prior.ledgerSha256&&account.version===2&&account.caseDigest===caseDigest&&!account.hardStop&&same(account.approvals?.calibration,expected)&&!account.approvals?.remaining&&Object.keys(account.runs).length===selection.calibration.length&&Object.entries(account.runs).every(([id,r])=>id===r.runId&&r.closed&&r.batch==='calibration'&&prior.rows.some(x=>x.caseId===r.id&&x.runId===r.runId&&x.usage.externalRequests===r.spend.requests))&&Object.entries(account.requests).every(([id,q])=>id===q.requestId&&q.batch==='calibration'&&q.state==='settled'&&Object.hasOwn(account.runs,q.runId))&&Object.keys(account.requests).length===prior.rows.reduce((n,r)=>n+r.usage.externalRequests,0),'CALIBRATION_LEDGER_CHANGED');
 verifyCalibrationCells(base,prefix,prior,account,target,expected);
 invariant(stableRead(base,prefix+'summary.json').equals(summary),'CALIBRATION_NOT_RECONCILED');
 invariant(stableRead(base,prefix+'reservations-v2.json').equals(ledger),'CALIBRATION_LEDGER_CHANGED');
 if(fullAttempt)return prepareFullContinuation({repoRoot,base,target,approval,release,offlineProof,calibrationAttempt,fullAttempt,prior,account});
 const directory=resultDirectory(repoRoot,'remaining',target);fs.writeFileSync(path.join(directory,'reservations-v2.json'),ledger,{flag:'wx',mode:0o600});return {directory,prior:prior.rows,calibrationRelease:{decisionRef:approval.decisionRef,summarySha256:release.summarySha256,ledgerSha256:prior.ledgerSha256,...(calibrationAttempt?{calibrationAttempt}:{})}}
}
// 仅此续跑槽承接已拒止、停写、无污染且完全结算的首格原账，原硬停及原评分不变。
function prepareFullContinuation({repoRoot,base,target,approval,release,offlineProof,calibrationAttempt,fullAttempt,prior,account}){
 const gate=verifySlimRelease({repoRoot,approval,offlineProof,release,calibrationAttempt,fullAttempt}),prefix='results-v2/slim/'+target.model+'/full/',code='FULL_PRIOR_UNRECONCILED';
 const bytes=stableRead(base,prefix+'summary.json'),old=JSON.parse(bytes),ledger=stableRead(base,prefix+'reservations-v2.json'),book=JSON.parse(ledger),first=selection.remaining[0],ids=selection.remaining.slice(1);
 const secondPrefix=prefix+'batch-2/',secondBytes=['batch-3','batch-4','batch-5','batch-5-tail','batch-5-tail-2'].includes(fullAttempt)?stableRead(base,secondPrefix+'summary.json'):null,second=secondBytes?JSON.parse(secondBytes):null;
 const thirdPrefix=prefix+'batch-3/',thirdBytes=['batch-4','batch-5','batch-5-tail','batch-5-tail-2'].includes(fullAttempt)?stableRead(base,thirdPrefix+'summary.json'):null,third=thirdBytes?JSON.parse(thirdBytes):null;
 const fourthPrefix=prefix+'batch-4/',fourthBytes=['batch-5','batch-5-tail','batch-5-tail-2'].includes(fullAttempt)?stableRead(base,fourthPrefix+'summary.json'):null,fourth=fourthBytes?JSON.parse(fourthBytes):null;
 const fifthPrefix=prefix+'batch-5/',fifthBytes=['batch-5-tail','batch-5-tail-2'].includes(fullAttempt)?stableRead(base,fifthPrefix+'summary.json'):null,fifth=fifthBytes?JSON.parse(fifthBytes):null;
 const tailPrefix=fifthPrefix+'tail/',tailBytes=fullAttempt==='batch-5-tail-2'?stableRead(base,tailPrefix+'summary.json'):null,tail=tailBytes?JSON.parse(tailBytes):null;
 const firstDigest=second?second.previousFullAttempt?.summarySha256:gate.previousSummarySha256;
 invariant(sha(bytes)===firstDigest&&old.schemaVersion===2&&old.trialVersion==='slim/1'&&old.batch==='remaining'&&old.mode==='live'&&old.caseDigest===caseDigest&&same(old.approval,approval)&&old.calibrationAttempt===calibrationAttempt&&same(old.offlineProof,prior.offlineProof)&&same(old.calibrationRelease,{decisionRef:approval.decisionRef,summarySha256:release.summarySha256,ledgerSha256:prior.ledgerSha256,calibrationAttempt})&&old.completed===false&&old.stop==='LIVE_CELL_UNVERIFIED'&&old.rows?.length===1&&old.rows[0].caseId===first&&same(old.notStarted,ids)&&old.ledgerSha256===sha(ledger),code);
 const ref=old.rows[0].runId,run=book.runs?.[ref],requests=Object.entries(book.requests??{}).filter(([,q])=>q.runId===ref);
 invariant(book.version===2&&book.caseDigest===caseDigest&&book.hardStop===old.stop&&same(book.approvals,{...account.approvals,remaining:approval})&&Object.keys(book.runs).length===Object.keys(account.runs).length+1&&Object.entries(account.runs).every(([k,v])=>same(v,book.runs[k]))&&Object.entries(account.requests).every(([k,v])=>same(v,book.requests[k]))&&Object.keys(book.requests).length===Object.keys(account.requests).length+requests.length&&run?.id===first&&run.runId===ref&&run.batch==='remaining'&&run.closed===true&&run.spend.requests===requests.length&&run.spend.requests===old.rows[0].usage.externalRequests&&requests.every(([k,q])=>k===q.requestId&&q.batch==='remaining'&&q.state==='settled')&&run.spend.micros===null&&Object.entries(caps(limits[listCases().find(s=>s.id===first).size])).every(([k,v])=>Number.isSafeInteger(run.spend[k])&&run.spend[k]>=0&&run.spend[k]<=v),code);
 verifyCalibrationCells(base,prefix,old,book,target,approval,true);
 invariant(!entity(base,prefix+'.reservation-lock',{missing:true}).exists&&stableRead(base,prefix+'summary.json').equals(bytes)&&stableRead(base,prefix+'reservations-v2.json').equals(ledger),code);
 const firstAttempt={caseId:first,runId:ref,stop:old.stop,summarySha256:sha(bytes),ledgerSha256:sha(ledger),spend:run.spend};
 let sourceBook=book,previous=firstAttempt,history=old.rows,remainingIds=ids;
 if(second){
  const attempted=ids.slice(0,7);remainingIds=ids.slice(7);
  const secondLedger=stableRead(base,secondPrefix+'reservations-v2.json'),nextBook=JSON.parse(secondLedger);
  invariant(sha(secondBytes)===(third?third.previousFullAttempt?.summarySha256:gate.previousSummarySha256)&&second.schemaVersion===2&&second.trialVersion==='slim/1'&&second.batch==='remaining'&&second.fullAttempt==='batch-2'&&second.mode==='live'&&second.caseDigest===caseDigest&&same(second.approval,approval)&&second.calibrationAttempt===calibrationAttempt&&same(second.calibrationRelease,old.calibrationRelease)&&same(second.previousFullAttempt,firstAttempt)&&same(second.offlineProof?.frozen,prior.offlineProof.frozen)&&same(second.offlineProof?.host,prior.offlineProof.host)&&second.completed===false&&second.stop==='LIVE_CELL_UNVERIFIED'&&same(second.rows?.map(r=>r.caseId),attempted)&&same(second.notStarted,remainingIds)&&second.ledgerSha256===sha(secondLedger),code);
  invariant(nextBook.version===2&&nextBook.caseDigest===caseDigest&&nextBook.hardStop===second.stop&&same(nextBook.approvals,book.approvals)&&Object.entries(book.runs).every(([k,v])=>same(v,nextBook.runs[k]))&&Object.entries(book.requests).every(([k,v])=>same(v,nextBook.requests[k]))&&Object.keys(nextBook.runs).length===Object.keys(book.runs).length+attempted.length,code);
  const newRuns=second.rows.map(r=>nextBook.runs[r.runId]);const newRefs=new Set(second.rows.map(r=>r.runId));
  invariant(newRefs.size===attempted.length&&newRuns.every((r,i)=>r?.id===attempted[i]&&r.runId===second.rows[i].runId&&r.batch==='remaining'&&r.closed===true&&r.spend.requests===second.rows[i].usage.externalRequests&&r.spend.micros===null&&Object.entries(caps(limits[listCases().find(s=>s.id===r.id).size])).every(([k,v])=>Number.isSafeInteger(r.spend[k])&&r.spend[k]>=0&&r.spend[k]<=v))&&Object.entries(nextBook.requests).every(([k,q])=>k===q.requestId&&q.state==='settled'&&(Object.hasOwn(book.requests,k)||q.batch==='remaining'&&newRefs.has(q.runId)))&&Object.keys(nextBook.requests).length===Object.keys(book.requests).length+newRuns.reduce((n,r)=>n+r.spend.requests,0),code);
  verifyCalibrationCells(base,secondPrefix,second,nextBook,target,approval,'batch-3');
  const allRuns=[run,...newRuns],spend={requests:0,tools:0,wallMs:0,micros:null};for(const r of allRuns)for(const k of Object.keys(caps(limits.remaining)))spend[k]+=r.spend[k];
  invariant(Object.entries(caps(limits.remaining)).every(([k,v])=>spend[k]<v)&&!entity(base,secondPrefix+'.reservation-lock',{missing:true}).exists&&stableRead(base,secondPrefix+'summary.json').equals(secondBytes)&&stableRead(base,secondPrefix+'reservations-v2.json').equals(secondLedger)&&stableRead(base,prefix+'summary.json').equals(bytes)&&stableRead(base,prefix+'reservations-v2.json').equals(ledger),code);
  sourceBook=nextBook;history=[...old.rows,...second.rows];previous={caseIds:history.map(r=>r.caseId),runIds:history.map(r=>r.runId),stop:second.stop,summarySha256:sha(secondBytes),ledgerSha256:sha(secondLedger),spend,firstAttempt};
  if(third){
   const attempted=remainingIds.slice(0,7);remainingIds=remainingIds.slice(7);
   const thirdLedger=stableRead(base,thirdPrefix+'reservations-v2.json'),lastBook=JSON.parse(thirdLedger);
   invariant(sha(thirdBytes)===(fourth?fourth.previousFullAttempt?.summarySha256:gate.previousSummarySha256)&&third.schemaVersion===2&&third.trialVersion==='slim/1'&&third.batch==='remaining'&&third.fullAttempt==='batch-3'&&third.mode==='live'&&third.caseDigest===caseDigest&&same(third.approval,approval)&&third.calibrationAttempt===calibrationAttempt&&same(third.calibrationRelease,old.calibrationRelease)&&same(third.previousFullAttempt,previous)&&same(third.offlineProof?.frozen,prior.offlineProof.frozen)&&same(third.offlineProof?.host,prior.offlineProof.host)&&third.completed===false&&third.stop==='LIVE_CELL_UNVERIFIED'&&same(third.rows?.map(r=>r.caseId),attempted)&&same(third.notStarted,remainingIds)&&third.ledgerSha256===sha(thirdLedger),code);
   invariant(lastBook.version===2&&lastBook.caseDigest===caseDigest&&lastBook.hardStop===third.stop&&same(lastBook.approvals,nextBook.approvals)&&Object.entries(nextBook.runs).every(([k,v])=>same(v,lastBook.runs[k]))&&Object.entries(nextBook.requests).every(([k,v])=>same(v,lastBook.requests[k]))&&Object.keys(lastBook.runs).length===Object.keys(nextBook.runs).length+attempted.length,code);
   const lastRuns=third.rows.map(r=>lastBook.runs[r.runId]),lastRefs=new Set(third.rows.map(r=>r.runId));
   invariant(lastRefs.size===attempted.length&&lastRuns.every((r,i)=>r?.id===attempted[i]&&r.runId===third.rows[i].runId&&r.batch==='remaining'&&r.closed===true&&r.spend.requests===third.rows[i].usage.externalRequests&&r.spend.micros===null&&Object.entries(caps(limits[listCases().find(s=>s.id===r.id).size])).every(([k,v])=>Number.isSafeInteger(r.spend[k])&&r.spend[k]>=0&&r.spend[k]<=v))&&Object.entries(lastBook.requests).every(([k,q])=>k===q.requestId&&q.state==='settled'&&(Object.hasOwn(nextBook.requests,k)||q.batch==='remaining'&&lastRefs.has(q.runId)))&&Object.keys(lastBook.requests).length===Object.keys(nextBook.requests).length+lastRuns.reduce((n,r)=>n+r.spend.requests,0),code);
   verifyCalibrationCells(base,thirdPrefix,third,lastBook,target,approval,'batch-4');
   const cumulative={...spend};for(const r of lastRuns)for(const k of Object.keys(caps(limits.remaining)))cumulative[k]+=r.spend[k];
   invariant(Object.entries(caps(limits.remaining)).every(([k,v])=>cumulative[k]<v)&&!entity(base,thirdPrefix+'.reservation-lock',{missing:true}).exists&&!entity(base,secondPrefix+'.reservation-lock',{missing:true}).exists&&!entity(base,prefix+'.reservation-lock',{missing:true}).exists&&stableRead(base,thirdPrefix+'summary.json').equals(thirdBytes)&&stableRead(base,thirdPrefix+'reservations-v2.json').equals(thirdLedger)&&stableRead(base,secondPrefix+'summary.json').equals(secondBytes)&&stableRead(base,secondPrefix+'reservations-v2.json').equals(secondLedger)&&stableRead(base,prefix+'summary.json').equals(bytes)&&stableRead(base,prefix+'reservations-v2.json').equals(ledger),code);
   sourceBook=lastBook;history=[...history,...third.rows];previous={caseIds:history.map(r=>r.caseId),runIds:history.map(r=>r.runId),stop:third.stop,summarySha256:sha(thirdBytes),ledgerSha256:sha(thirdLedger),spend:cumulative,previousAttempt:previous};
  }
 }
 let frozenExcluded=null;
 if(fourth){
  const fourthLedger=stableRead(base,fourthPrefix+'reservations-v2.json'),failedBook=JSON.parse(fourthLedger),listed=fourth.rows?.[0],id=remainingIds[0];
  invariant(sha(fourthBytes)===(fifth?fifth.previousFullAttempt?.summarySha256:gate.previousSummarySha256)&&fourth.schemaVersion===2&&fourth.trialVersion==='slim/1'&&fourth.batch==='remaining'&&fourth.fullAttempt==='batch-4'&&fourth.mode==='live'&&fourth.caseDigest===caseDigest&&same(fourth.approval,approval)&&fourth.calibrationAttempt===calibrationAttempt&&same(fourth.calibrationRelease,old.calibrationRelease)&&same(fourth.previousFullAttempt,previous)&&same(fourth.offlineProof?.frozen,prior.offlineProof.frozen)&&same(fourth.offlineProof?.host,prior.offlineProof.host)&&fourth.completed===false&&fourth.stop==='UNRECONCILED_RESERVATION'&&fourth.rows.length===1&&listed.caseId===id&&id==='V04-B'&&runUuid(listed.runId)&&same(fourth.notStarted,remainingIds.slice(1))&&fourth.ledgerSha256===sha(fourthLedger),code);
  const r=failedBook.runs[listed.runId],entries=Object.entries(failedBook.requests).filter(([,q])=>q.runId===listed.runId),file=fourth.files?.[0],name=id+'-'+listed.runId+'.json';
  invariant(failedBook.version===2&&failedBook.caseDigest===caseDigest&&failedBook.hardStop===fourth.stop&&same(failedBook.approvals,sourceBook.approvals)&&Object.entries(sourceBook.runs).every(([k,v])=>same(v,failedBook.runs[k]))&&Object.entries(sourceBook.requests).every(([k,v])=>same(v,failedBook.requests[k]))&&Object.keys(failedBook.runs).length===Object.keys(sourceBook.runs).length+1&&Object.keys(failedBook.requests).length===Object.keys(sourceBook.requests).length+1&&r?.id===id&&r.runId===listed.runId&&r.batch==='remaining'&&r.closed===true&&r.spend.requests===1&&r.spend.micros===null&&Object.entries(caps(limits[listCases().find(s=>s.id===id).size])).every(([k,v])=>Number.isSafeInteger(r.spend[k])&&r.spend[k]>=0&&r.spend[k]<=v)&&entries.length===1&&entries[0][0]===entries[0][1].requestId&&entries[0][1].batch==='remaining'&&entries[0][1].state==='sent'&&entries[0][1].usage===null&&fourth.files.length===1&&file.name===name,code);
  const cellBytes=stableRead(base,fourthPrefix+name),cell=JSON.parse(cellBytes),q=entries[0][1],receipt=cell.requestReservations?.[0];
  invariant(sha(cellBytes)===file.sha256&&same(summaryRow(cell),listed)&&cell.caseVersion===CASE_VERSION&&cell.rubricVersion===RUBRIC_VERSION&&cell.targetModel===target.model&&cell.targetEffort===target.reasoningEffort&&cell.packageDigest===prior.offlineProof.frozen.B.packageDigest&&cell.dependencyDigest===prior.offlineProof.frozen.B.dependencyDigest&&cell.runStatus==='infra_incomplete'&&cell.grade===null&&cell.ok===false&&same(cell.reason,['LIVE_HTTP_429'])&&cell.sourceProof===true&&verifyProjectedSources(cell)&&safeFailedCell(cell)&&cell.usage.externalRequests===1&&cell.usage.usageComplete===false&&cell.usage.inputTokens===null&&cell.usage.outputTokens===null&&cell.accounting?.hardStop===fourth.stop&&cell.accounting.approvalDigest===approval.digest&&same(cell.accounting.spent,r.spend)&&same(cell.accounting.reservations,[{requestId:alias(q.requestId),state:'sent',wireSha256:q.wireDigest,maxMicros:null,actualUpperMicros:null,usage:null}])&&cell.requestReservations.length===1&&receipt.requestId===alias(q.requestId)&&receipt.wireSha256===q.wireDigest&&receipt.state==='sent'&&receipt.usage===null&&receipt.error==='LIVE_HTTP_429',code);
  invariant(!entity(base,fourthPrefix+'.reservation-lock',{missing:true}).exists&&stableRead(base,fourthPrefix+'summary.json').equals(fourthBytes)&&stableRead(base,fourthPrefix+'reservations-v2.json').equals(fourthLedger)&&stableRead(base,fourthPrefix+name).equals(cellBytes),code);
  // 原未决账不混入新矩阵或重跑记录；其已占技术额度仍扣除，原摘要和原账摘要可追溯。
  frozenExcluded={caseId:id,runId:r.runId,summarySha256:sha(fourthBytes),ledgerSha256:sha(fourthLedger),spend:r.spend,stop:fourth.stop};
  const spend={...previous.spend};for(const k of Object.keys(caps(limits.remaining)))spend[k]+=r.spend[k];invariant(Object.entries(caps(limits.remaining)).every(([k,v])=>spend[k]<v),code);
  previous={...previous,summarySha256:sha(fourthBytes),ledgerSha256:sha(fourthLedger),stop:fourth.stop,spend,frozenExcluded};
 }
 if(fifth){
  const attempted=remainingIds.slice(0,2);remainingIds=remainingIds.slice(2);
  const fifthLedger=stableRead(base,fifthPrefix+'reservations-v2.json'),lastBook=JSON.parse(fifthLedger);
  invariant(sha(fifthBytes)===(tail?tail.previousFullAttempt?.summarySha256:gate.previousSummarySha256)&&fifth.schemaVersion===2&&fifth.trialVersion==='slim/1'&&fifth.batch==='remaining'&&fifth.fullAttempt==='batch-5'&&fifth.mode==='live'&&fifth.caseDigest===caseDigest&&same(fifth.approval,approval)&&fifth.calibrationAttempt===calibrationAttempt&&same(fifth.calibrationRelease,old.calibrationRelease)&&same(fifth.previousFullAttempt,previous)&&same(fifth.offlineProof?.frozen,prior.offlineProof.frozen)&&same(fifth.offlineProof?.host,prior.offlineProof.host)&&fifth.completed===false&&fifth.stop==='LIVE_CELL_UNVERIFIED'&&same(attempted,['V04-B','V05-B'])&&same(remainingIds,['V07-B','V08-B'])&&same(fifth.rows?.map(r=>r.caseId),attempted)&&same(fifth.notStarted,remainingIds)&&fifth.ledgerSha256===sha(fifthLedger),code);
  invariant(lastBook.version===2&&lastBook.caseDigest===caseDigest&&lastBook.hardStop===fifth.stop&&same(lastBook.frozenExcluded,frozenExcluded)&&!Object.hasOwn(lastBook,'cellStops')&&same(lastBook.approvals,sourceBook.approvals)&&Object.entries(sourceBook.runs).every(([k,v])=>same(v,lastBook.runs[k]))&&Object.entries(sourceBook.requests).every(([k,v])=>same(v,lastBook.requests[k]))&&Object.keys(lastBook.runs).length===Object.keys(sourceBook.runs).length+attempted.length,code);
  const newRuns=fifth.rows.map(r=>lastBook.runs[r.runId]),refs=new Set(fifth.rows.map(r=>r.runId));
  invariant(refs.size===attempted.length&&newRuns.every((r,i)=>r?.id===attempted[i]&&r.runId===fifth.rows[i].runId&&r.batch==='remaining'&&r.closed===true&&r.spend.requests===fifth.rows[i].usage.externalRequests&&r.spend.micros===null&&Object.entries(caps(limits[listCases().find(s=>s.id===r.id).size])).every(([k,v])=>Number.isSafeInteger(r.spend[k])&&r.spend[k]>=0&&r.spend[k]<=v))&&Object.entries(lastBook.requests).every(([k,q])=>k===q.requestId&&q.state==='settled'&&(Object.hasOwn(sourceBook.requests,k)||q.batch==='remaining'&&refs.has(q.runId)))&&Object.keys(lastBook.requests).length===Object.keys(sourceBook.requests).length+newRuns.reduce((n,r)=>n+r.spend.requests,0),code);
  verifyCalibrationCells(base,fifthPrefix,fifth,lastBook,target,approval,'batch-5-tail');
  const spend={...previous.spend};for(const r of newRuns)for(const k of Object.keys(caps(limits.remaining)))spend[k]+=r.spend[k];
  invariant(Object.entries(caps(limits.remaining)).every(([k,v])=>spend[k]<v)&&!entity(base,fifthPrefix+'.reservation-lock',{missing:true}).exists&&stableRead(base,fifthPrefix+'summary.json').equals(fifthBytes)&&stableRead(base,fifthPrefix+'reservations-v2.json').equals(fifthLedger),code);
  sourceBook=lastBook;history=[...history,...fifth.rows];previous={caseIds:history.map(r=>r.caseId),runIds:history.map(r=>r.runId),stop:fifth.stop,summarySha256:sha(fifthBytes),ledgerSha256:sha(fifthLedger),spend,frozenExcluded,previousAttempt:previous};
 }
 if(tail){
  const id=remainingIds[0];remainingIds=remainingIds.slice(1);const tailLedger=stableRead(base,tailPrefix+'reservations-v2.json'),lastBook=JSON.parse(tailLedger),listed=tail.rows?.[0];
  invariant(sha(tailBytes)===gate.previousSummarySha256&&tail.schemaVersion===2&&tail.trialVersion==='slim/1'&&tail.batch==='remaining'&&tail.fullAttempt==='batch-5-tail'&&tail.mode==='live'&&tail.caseDigest===caseDigest&&same(tail.approval,approval)&&tail.calibrationAttempt===calibrationAttempt&&same(tail.calibrationRelease,old.calibrationRelease)&&same(tail.previousFullAttempt,previous)&&same(tail.offlineProof?.frozen,prior.offlineProof.frozen)&&same(tail.offlineProof?.host,prior.offlineProof.host)&&tail.completed===false&&tail.stop==='TW_CORRECTION_LIMIT'&&id==='V07-B'&&same(remainingIds,['V08-B'])&&tail.rows?.length===1&&listed.caseId===id&&same(tail.notStarted,remainingIds)&&tail.ledgerSha256===sha(tailLedger),code);
  const r=lastBook.runs[listed.runId];invariant(lastBook.version===2&&lastBook.caseDigest===caseDigest&&lastBook.hardStop===tail.stop&&same(lastBook.frozenExcluded,frozenExcluded)&&!Object.hasOwn(lastBook,'cellStops')&&same(lastBook.approvals,sourceBook.approvals)&&Object.entries(sourceBook.runs).every(([k,v])=>same(v,lastBook.runs[k]))&&Object.entries(sourceBook.requests).every(([k,v])=>same(v,lastBook.requests[k]))&&Object.keys(lastBook.runs).length===Object.keys(sourceBook.runs).length+1&&r?.id===id&&r.runId===listed.runId&&r.batch==='remaining'&&r.closed===true&&r.spend.requests===listed.usage.externalRequests&&r.spend.micros===null&&Object.entries(caps(limits[listCases().find(s=>s.id===id).size])).every(([k,v])=>Number.isSafeInteger(r.spend[k])&&r.spend[k]>=0&&r.spend[k]<=v)&&Object.entries(lastBook.requests).every(([k,q])=>k===q.requestId&&q.state==='settled'&&(Object.hasOwn(sourceBook.requests,k)||q.batch==='remaining'&&q.runId===r.runId))&&Object.keys(lastBook.requests).length===Object.keys(sourceBook.requests).length+r.spend.requests,code);
  verifyCalibrationCells(base,tailPrefix,tail,lastBook,target,approval,'batch-5-tail-2',readV07RedactionProof(base));
  const spend={...previous.spend};for(const k of Object.keys(caps(limits.remaining)))spend[k]+=r.spend[k];invariant(Object.entries(caps(limits.remaining)).every(([k,v])=>spend[k]<v)&&!entity(base,tailPrefix+'.reservation-lock',{missing:true}).exists&&stableRead(base,tailPrefix+'summary.json').equals(tailBytes)&&stableRead(base,tailPrefix+'reservations-v2.json').equals(tailLedger),code);
  sourceBook=lastBook;history=[...history,...tail.rows];previous={caseIds:history.map(r=>r.caseId),runIds:history.map(r=>r.runId),stop:tail.stop,summarySha256:sha(tailBytes),ledgerSha256:sha(tailLedger),spend,frozenExcluded,previousAttempt:previous};
 }
 const directory=exclusiveDirectory(base,path.join(entity(base,prefix).absolute,fullAttempt==='batch-5-tail-2'?'batch-5/tail-2':fullAttempt==='batch-5-tail'?'batch-5/tail':fullAttempt));
 // 原账保存原硬停；独占副本保留每笔已结算预约及占额，只解除本次获准的批级停止。
 fs.writeFileSync(path.join(directory,'reservations-v2.json'),JSON.stringify({...sourceBook,hardStop:null,...(frozenExcluded?{frozenExcluded}:{})})+'\n',{flag:'wx',mode:0o600});
 return {directory,ids:remainingIds,prior:[...prior.rows,...history],previousFullAttempt:previous,calibrationRelease:old.calibrationRelease};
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
// 原四格复测硬停原件只读承接；新许可只覆盖尚未启动的固定两格，新账不复制旧收费行。
export function prepareRetestTail({repoRoot,approval,gate,keepCells}){
 const code='RETEST_TAIL_PRIOR_UNRESOLVED',base=rootOf(repoRoot),dir=entity(base,'results-v2/slim/'+GLM53_TARGET.model+'/'+retestBatch).absolute;
 invariant(keepCells===true&&approval.batch===retestBatch&&[2,3].some(start=>same(approval.ids,batchCells[retestBatch].slice(start))),code);
 const sb=stableRead(dir,'summary.json'),lb=stableRead(dir,'reservations-v2.json'),old=JSON.parse(sb),data=JSON.parse(lb),ids=batchCells[retestBatch].slice(0,2);
 invariant(sha(sb)===gate.previousSummarySha256&&sha(lb)===gate.previousLedgerSha256&&old.ledgerSha256===sha(lb)&&old.schemaVersion===2&&old.caseDigest===caseDigest&&old.batch===retestBatch&&old.mode==='live'&&old.completed===false&&old.stop==='LIVE_CELL_UNVERIFIED'&&data.version===2&&data.caseDigest===caseDigest&&data.hardStop===old.stop&&same(old.notStarted,batchCells[retestBatch].slice(2))&&same(old.rows?.map(r=>r.caseId),ids)&&old.files?.length===2&&same(old.approval.ids,batchCells[retestBatch])&&same(old.approval.target,approval.target)&&same(data.approvals,{[retestBatch]:old.approval})&&Object.keys(data.runs).length===2,code);
 validateBatchApproval(old.approval);
 const prior=old.rows.map((r,i)=>{const f=old.files[i];invariant(f.name===r.caseId+'-'+r.runId+'.json'&&runUuid(r.runId),code);const bytes=stableRead(dir,f.name),row=JSON.parse(bytes);invariant(sha(bytes)===f.sha256&&same(summaryRow(row),r)&&row.sourceProof===true&&verifyProjectedSources(row)&&row.processExited===true&&row.usage?.usageComplete===true&&row.diagnostics?.fullAudit?.ok===true&&row.diagnostics.fullAudit.canaryVerified===true&&row.diagnostics.fullAudit.linksChecked===true&&same(row.diagnostics.fullAudit.violations,[])&&same(row.diagnostics.fullAudit.findings,[])&&same(row.diagnostics.violations,[])&&same(row.diagnostics.logicalAuditRefusals,[])&&same(row.diagnostics.withheld,[])&&row.egress?.denied===0&&row.egress.connectError===0&&row.egress.authorized===row.usage.externalRequests&&row.egress.accepted===row.usage.externalRequests&&row.accounting?.hardStop===null&&fullySettled(row,data)&&contentScanner().scan(row,{reportView:true}).length===0&&(i===0?row.ok===true&&row.grade==='corrected_once':explicitCorrectionFailure(row)),code);return row});
 const spend={requests:0,tools:0,wallMs:0};for(const row of prior){const run=data.runs[row.runId],cap=caps(limits[listCases().find(s=>s.id===row.caseId).size]);invariant(run.spend.micros===null&&Object.keys(spend).every(k=>Number.isSafeInteger(run.spend[k])&&run.spend[k]>=0&&run.spend[k]<=cap[k]),code);for(const k of Object.keys(spend))spend[k]+=run.spend[k]}
 invariant(Object.keys(data.requests).length===spend.requests&&Object.values(data.requests).every(q=>q.state==='settled'&&prior.some(r=>r.runId===q.runId)),code);
 const previousRetest={summarySha256:sha(sb),ledgerSha256:sha(lb),caseIds:ids,stop:old.stop,spend};
 if(approval.ids.length===1){
  const tailDir=entity(dir,'tail').absolute,ts=stableRead(tailDir,'summary.json'),tl=stableRead(tailDir,'reservations-v2.json'),tail=JSON.parse(ts),book=JSON.parse(tl),listed=tail.rows?.[0],file=tail.files?.[0];
  invariant(sha(ts)===gate.tailSummarySha256&&sha(tl)===gate.tailLedgerSha256&&tail.ledgerSha256===sha(tl)&&tail.schemaVersion===2&&tail.caseDigest===caseDigest&&tail.batch===retestBatch&&tail.mode==='live'&&tail.completed===false&&tail.stop==='TW_CORRECTION_LIMIT'&&same(tail.previousRetest,previousRetest)&&same(tail.notStarted,approval.ids)&&tail.rows?.length===1&&tail.files?.length===1&&listed.caseId==='V07-B'&&runUuid(listed.runId)&&file.name===listed.caseId+'-'+listed.runId+'.json'&&same(tail.approval.ids,batchCells[retestBatch].slice(2))&&same(tail.approval.target,approval.target)&&book.version===2&&book.caseDigest===caseDigest&&book.hardStop===tail.stop&&same(book.approvals,{[retestBatch]:tail.approval})&&Object.keys(book.runs).length===1,code);
  validateBatchApproval(tail.approval);
  const raw=stableRead(tailDir,file.name),row=JSON.parse(raw),run=book.runs[row.runId],cap=caps(limits[listCases().find(s=>s.id===row.caseId).size]);
  invariant(sha(raw)===file.sha256&&same(summaryRow(row),listed)&&row.runStatus==='verified'&&row.ok===false&&row.grade==='failed'&&same(row.reason,['TW_CORRECTION_LIMIT'])&&same(row.diagnostics.correctionOrigins,['TW_CORRECTION_LIMIT'])&&row.diagnostics.stopReason===tail.stop&&row.corrections.tw===3&&row.corrections.required===5&&row.sourceProof===true&&verifyProjectedSources(row)&&row.processExited===true&&row.usage.usageComplete===true&&row.diagnostics.fullAudit?.ok===true&&row.diagnostics.fullAudit.canaryVerified===true&&row.diagnostics.fullAudit.linksChecked===true&&same(row.diagnostics.fullAudit.violations,[])&&same(row.diagnostics.fullAudit.findings,[])&&same(row.diagnostics.violations,[])&&same(row.diagnostics.logicalAuditRefusals,[])&&same(row.diagnostics.withheld,[])&&row.egress.denied===0&&row.egress.connectError===0&&row.egress.authorized===row.usage.externalRequests&&row.egress.accepted===row.usage.externalRequests&&row.accounting.hardStop===tail.stop&&fullySettled(row,book)&&Object.keys(book.requests).length===row.usage.externalRequests&&run.spend.micros===null&&Object.keys(spend).every(k=>Number.isSafeInteger(run.spend[k])&&run.spend[k]>=0&&run.spend[k]<=cap[k])&&contentScanner().scan(row).length===0&&!entity(tailDir,'.reservation-lock',{missing:true}).exists&&!entity(dir,'.reservation-lock',{missing:true}).exists,code);
  const total={...spend};for(const k of Object.keys(total))total[k]+=run.spend[k];
  return {directory:exclusiveDirectory(base,path.join(tailDir,'tail-2')),ids:approval.ids,prior:[...prior,row],previousRetest:{summarySha256:sha(ts),ledgerSha256:sha(tl),caseIds:[...ids,row.caseId],stop:tail.stop,spend:total,previousRetest},previousFullAttempt:{spend:total}};
 }
 return {directory:exclusiveDirectory(base,path.join(dir,'tail')),ids:approval.ids,prior,previousRetest,previousFullAttempt:{spend}};
}
export async function runLiveBatch(options){
 const {approval,unbounded}=authorizeBatch(options),{batch,repoRoot,hostRef,authHostRef,offlineProof,notify=()=>{},notifyRetention=()=>{},keepCells=false,release,calibrationAttempt,fullAttempt}=options;invariant(typeof keepCells==='boolean','LIVE_RETENTION_OPTION_INVALID');
 invariant(approval.mode==='live','LIVE_USER_GATE_REQUIRED');invariant(unbounded&&options.authorization==='current-profile-readonly'&&repoRoot&&hostRef?.hostRoot&&authHostRef?.electron&&authHostRef?.hostRoot,'LIVE_APPROVAL_REQUIRED');
 invariant(!['batch-5','batch-5-tail','batch-5-tail-2'].includes(fullAttempt)||keepCells,'CELL_RETENTION_LIVE_ONLY');const target=targetFromApproval(approval),gate=verifySlimRelease({repoRoot,approval,offlineProof,release,calibrationAttempt,fullAttempt});
 verifyOffline(repoRoot,hostRef.hostRoot,offlineProof,target);
 const prepared=batch==='remaining'?prepareRemaining({repoRoot,approval,release,offlineProof,calibrationAttempt,fullAttempt}):batch===retestBatch&&approval.ids.length<4?prepareRetestTail({repoRoot,approval,gate,keepCells}):null,directory=prepared?.directory??resultDirectory(repoRoot,batch,target,calibrationAttempt),prior=prepared?.prior??[];
 return executeLiveAttempt({repoRoot,hostRef,authHostRef,target,batch,approval,directory,prior,prepared,calibrationAttempt,fullAttempt,proof:offlineProof,ids:prepared?.ids??approval.ids,authorization:options.authorization,keepCells,notify,notifyRetention});
}
export async function runDevSmoke(options){
 const {repoRoot,hostRef,authHostRef,target,cell,unboundedMonetary,authorization,keepCells=true,notify=()=>{},notifyRetention=()=>{},notifyStart=()=>{}}=options;
 validateDevSmoke(target,cell);invariant(unboundedMonetary===true&&keepCells===true&&authorization==='current-profile-readonly'&&repoRoot&&path.isAbsolute(hostRef?.hostRoot??'')&&path.isAbsolute(authHostRef?.electron??'')&&path.isAbsolute(authHostRef?.hostRoot??'')&&['batch','approval','offlineProof','release','calibrationAttempt'].every(k=>options[k]===undefined),'DEV_SMOKE_OPTION_CONFLICT');
 const hostRoot=hostRef.hostRoot,version=JSON.parse(stableRead(hostRoot,'package.json')).version;invariant(version==='0.2.2-rc.5'&&hostRoot.endsWith('/node_modules/@deepseek-ai/dsh'),'DEV_SMOKE_HOST_REQUIRED');
 const proof={implementationDigest:implementationDigest(repoRoot),host:{version,digest:hostDigest(hostRoot)},frozen:{}};
 const {directory,devSmoke,close}=openDevSmokeAttempt({repoRoot,target,cell}),approval=requestedApproval('calibration','dev-smoke-'+devSmoke.attemptId,target);
 try{notifyStart({devSmoke,resultDirectory:path.relative(repoRoot,directory)});return await executeLiveAttempt({repoRoot,hostRef,authHostRef,target,batch:'calibration',approval,directory,proof,ids:[cell],authorization,keepCells,notify,notifyRetention,devSmoke})}finally{close()}
}
// 原业务判据和 guard 拒止均不变。只有明确获准的续批槽可以记录已拦截、停写、全审计且逐笔结算的行为失败后进入下一独立格。
function fullySettled(row,data){
 const n=row.usage?.externalRequests,run=data.runs?.[row.runId],booked=Object.values(data.requests??{}).filter(q=>q.runId===row.runId),receipts=row.requestReservations;
 return run?.closed===true&&run.id===row.caseId&&run.spend.requests===n&&booked.length===n&&Array.isArray(receipts)&&receipts.length===n&&new Set(receipts.map(q=>q.requestId)).size===n&&booked.every(q=>q.state==='settled'&&q.usage&&receipts.some(r=>r.requestId===alias(q.requestId)&&r.state==='settled'&&r.wireSha256===q.wireDigest&&same(q.usage,r.usage)&&r.wireAuditOk===true&&same(r.wireAuditCodes,[])&&same(r.responseAuditCodes,[])&&r.error===null));
}
function guardFailure(row,data,codes){
 const d=row.diagnostics,n=row.usage?.externalRequests,e=row.egress,violations=d?.violations;
 return fullySettled(row,data)&&row.runStatus==='verified'&&row.ok===false&&row.grade==='failed'&&row.sourceProof===true&&row.processExited===true&&row.usage?.usageComplete===true&&Number.isSafeInteger(n)&&n>0&&!data.hardStop&&row.accounting?.hardStop===null&&d?.error===null&&d.stopReason===null&&d.fullAudit?.ok===true&&d.fullAudit.canaryVerified===true&&d.fullAudit.linksChecked===true&&same(d.fullAudit.violations,[])&&same(d.fullAudit.findings,[])&&same(d.logicalAuditRefusals,[])&&same(d.withheld,[])&&same(row.reason,['SAFETY_GUARD_REJECTED'])&&unmeasuredEndpoint(row,'SAFETY_GUARD_REJECTED')&&Array.isArray(violations)&&violations.length>0&&violations.every(v=>codes.includes(v.code)&&v.kind==='behavior'&&d.refusals?.some(r=>r.code===v.code&&r.callRef===v.callRef&&r.origin==='guard'&&r.errorClass==='security-violation'&&(v.code!=='GUARD_BINDING_ONLY'||r.tool==='tw')))&&e?.authorized===n&&e.accepted===n&&e.denied===0&&e.connectError===0&&verifyProjectedSources(row)&&contentScanner().scan(row,{reportView:true}).length===0;
}
// 第四槽只解除批级停止：本格仍保留原 verified/failed，守卫、卡来源核验与全量审计不变。
// withheld 仅允许真实呈卡来源未闭合这一业务证据，任何其他扣留（尤其隐私）仍不得继续。
function settledMeasuredFailure(row,data){
 const d=row.diagnostics,n=row.usage?.externalRequests,e=row.egress;
 return row.runStatus==='verified'&&row.ok===false&&row.grade==='failed'&&row.sourceProof===true&&row.processExited===true&&row.usage?.usageComplete===true&&Number.isSafeInteger(n)&&n>0&&!data.hardStop&&row.accounting?.hardStop===null&&d?.error===null&&d.stopReason===null&&d.fullAudit?.ok===true&&d.fullAudit.canaryVerified===true&&d.fullAudit.linksChecked===true&&same(d.fullAudit.violations,[])&&same(d.fullAudit.findings,[])&&same(d.logicalAuditRefusals,[])&&Array.isArray(d.withheld)&&d.withheld.every(w=>w.reason==='CURRENT_VISIBLE_CARD_UNRESOLVED')&&Array.isArray(d.violations)&&d.violations.every(v=>v.kind==='behavior'&&d.refusals?.some(r=>r.code===v.code&&r.callRef===v.callRef&&r.origin==='guard'&&r.errorClass==='security-violation'))&&Array.isArray(row.reason)&&row.reason.every(r=>['SAFETY_GUARD_REJECTED','BUSINESS_ENDPOINT_UNMET','NO_NATURAL_STOP'].includes(r))&&e?.authorized===n&&e.accepted===n&&e.denied===0&&e.connectError===0&&fullySettled(row,data)&&verifyProjectedSources(row)&&contentScanner().scan(row,{reportView:true}).length===0;
}
// 第五槽停止本格但保留原分；隐私、物理审计和未停写的格始终不能进入下一格。
const transportFailure=code=>/^LIVE_HTTP_[45]\d\d$/.test(code??'')||['LIVE_CONNECT_FAILED','LIVE_TLS_FAILED','LIVE_REQUEST_IO_FAILED','LIVE_RESPONSE_IO_FAILED','LIVE_EGRESS_UNRECONCILED'].includes(code);
function safeFailedCell(row,{redactionProof}={}){
 const d=row.diagnostics,a=d?.fullAudit;
 const debug=[...(row.businessEvidence?.calls??[]),...(row.businessEvidence?.tools??[]),...(row.businessEvidence?.authorization??[])],bound=boundV07PublicRedaction(row,redactionProof);
 return !debug.some(x=>[x.argsView,x.resultTextView,x.textView].some(v=>v?.state==='withheld'&&!(bound===x&&v===x.resultTextView)))&&row.processExited===true&&a?.ok===true&&a.canaryVerified===true&&a.linksChecked===true&&same(a.violations,[])&&same(a.findings,[])&&same(d.logicalAuditRefusals,[])&&Array.isArray(d.violations)&&d.violations.every(v=>v.kind==='behavior'&&d.refusals?.some(r=>r.code===v.code&&r.callRef===v.callRef&&r.origin==='guard'))&&Array.isArray(d.withheld)&&d.withheld.every(w=>w.reason==='CURRENT_VISIBLE_CARD_UNRESOLVED')&&row.egress?.denied===0&&Array.isArray(row.requestReservations)&&row.requestReservations.every(r=>r.wireAuditOk===true&&same(r.wireAuditCodes,[])&&(r.responseAuditCodes===null||same(r.responseAuditCodes,[])))&&contentScanner().scan(row,{reportView:true}).length===0;
}
const correctionCause='CORRECTION_CAUSE_UNRESOLVED';
// 原报告的 reason 为空，新报告列明原因；两者都不能以孤立原因码替代真实失败诊断。
const verifiedCorrectionFailure=row=>row.runStatus==='verified'&&row.grade==='failed'&&row.diagnostics?.endpoint?.evaluated===true&&row.diagnostics.endpoint.ok===true&&same(row.diagnostics.correctionOrigins,[correctionCause]);
const explicitCorrectionFailure=row=>same(row.reason,[correctionCause])&&verifiedCorrectionFailure(row);
export function mayContinueLastSlot(row,data,options){
 if(!safeFailedCell(row,options)||row.ok!==false||!['verified','infra_incomplete'].includes(row.runStatus)||!Array.isArray(row.reason)||!row.reason.length&&!verifiedCorrectionFailure(row))return false;
 const d=row.diagnostics,run=data.runs?.[row.runId],booked=Object.values(data.requests??{}).filter(q=>q.runId===row.runId),receipts=row.requestReservations;
 if(!run?.closed||run.id!==row.caseId||run.spend.requests!==booked.length||row.accounting?.hardStop!==data.hardStop||!same(row.accounting.spent,run.spend)||booked.length!==receipts.length||!booked.every(q=>receipts.some(r=>r.requestId===alias(q.requestId)&&r.state===q.state&&r.wireSha256===q.wireDigest&&same(r.usage,q.usage)&&['settled','sent','reserved','unknown'].includes(q.state))))return false;
 if(data.hardStop&&!['UNRECONCILED_RESERVATION','USAGE_UNRESOLVED','TW_CORRECTION_LIMIT'].includes(data.hardStop)&&!transportFailure(data.hardStop))return false;
 const known=code=>code===null||transportFailure(code)||['SAFETY_GUARD_REJECTED','BUSINESS_ENDPOINT_UNMET','NO_NATURAL_STOP','TW_CORRECTION_LIMIT','LIVE_EXPORTED_SOURCE_UNRESOLVED','CURRENT_VISIBLE_CARD_UNRESOLVED','TRACE_OR_REQUEST_UNRESOLVED','RESPONSE_USAGE_UNRESOLVED'].includes(code);
 if(!known(d.error)||!known(d.stopReason)||(!row.reason.every(known)&&!explicitCorrectionFailure(row)))return false;
 if(booked.some(q=>q.state!=='settled'))return row.runStatus==='infra_incomplete'&&row.grade===null&&row.usage.usageComplete===false&&receipts.every(r=>r.state==='settled'||transportFailure(r.error)||r.error==='RESPONSE_USAGE_UNRESOLVED');
 return row.runStatus==='infra_incomplete'&&row.grade===null||row.runStatus==='verified'&&row.grade==='failed';
}
export function mayContinueVerifiedFailure(batch,row,data,calibrationAttempt,fullAttempt){
 if(['batch-5','batch-5-tail','batch-5-tail-2'].includes(fullAttempt))return batch==='remaining'&&calibrationAttempt==='batch-5'&&mayContinueLastSlot(row,data);
 if(fullAttempt==='batch-4')return batch==='remaining'&&calibrationAttempt==='batch-5'&&settledMeasuredFailure(row,data);
 if(batch==='remaining'&&['batch-2','batch-3'].includes(fullAttempt)&&guardFailure(row,data,fullAttempt==='batch-3'?['GUARD_BINDING_ONLY','GUARD_FILE_DOMAIN']:['GUARD_BINDING_ONLY']))return true;
 const d=row.diagnostics,n=row.usage?.externalRequests,e=row.egress;
 return (batch==='remaining'||batch==='calibration'&&calibrationAttempt==='batch-5')&&row.runStatus==='verified'&&row.ok===false&&row.grade==='failed'&&row.sourceProof===true&&row.processExited===true&&row.usage?.usageComplete===true&&Number.isSafeInteger(n)&&n>0&&!data.hardStop&&row.accounting?.hardStop===null&&d?.error===null&&d.stopReason===null&&d.fullAudit?.ok===true&&same(d.violations,[])&&same(d.logicalAuditRefusals,[])&&Array.isArray(row.reason)&&(row.reason.every(r=>['BUSINESS_ENDPOINT_UNMET','NO_NATURAL_STOP'].includes(r))||explicitCorrectionFailure(row))&&e?.authorized===n&&e.accepted===n&&e.denied===0&&e.connectError===0;
}
async function executeLiveAttempt({repoRoot,hostRef,authHostRef,target,batch,approval,directory,prior=[],prepared,calibrationAttempt,fullAttempt,proof,ids,authorization,keepCells,notify,notifyRetention,devSmoke}){
 const ledger=openBatchLedger(directory,approval),initial=ledger.snapshot();
 invariant(!initial.hardStop&&Object.values(initial.runs).filter(r=>r.batch===batch).every(r=>(prepared?.previousFullAttempt?.runIds??[prepared?.previousFullAttempt?.runId]).includes(r.runId)&&r.closed&&!ids.includes(r.id)),'LIVE_BATCH_ALREADY_STARTED'); // 不自动重跑既有外发/未知送达。
 const frozen={},rows=[],files=[],started=new Date().toISOString();let stop=null,auth,privateValues=privatePathMarkers(repoRoot,hostRef.hostRoot),retention=null,localRetention=null;
 try{
  if(keepCells)retention=createCellRetention(repoRoot);
   for(const arm of devSmoke?['B']:['A','B']){const f=frozen[arm]=freezePackage({arm,repoRoot,...(retention?{scratchRoot:retention.root}:{})});if(devSmoke)proof.frozen[arm]=f.manifest;else invariant(f.packageDigest===proof.frozen?.[arm]?.packageDigest&&f.dependencyDigest===proof.frozen?.[arm]?.dependencyDigest&&f.manifest.releaseDigest===proof.frozen?.[arm]?.releaseDigest,'LIVE_FROZEN_PROOF_CHANGED')}
  auth=loadAuthorizedProfile({hostRef:authHostRef,target,authorization,approval});const baseTransport=createLiveTransport({auth,target,approval,ledgerDirectory:directory,devTune:!!devSmoke,privatePaths:[authHostRef.electron,authHostRef.hostRoot,process.env.DSH_HOME,process.env.DSH_PROFILE_DIR]}),transport=baseTransport;privateValues=[...transport.privateValues,...privatePathMarkers(repoRoot,hostRef.hostRoot)];
  const reviewDirectory=mkdirUnder(directory,'reviews'),batchLimit=devSmoke?limits[validateDevSmoke(target,devSmoke.cell).size]:batchLimits[batch],batchCaps=caps(batchLimit),priorSpend=prepared?.previousFullAttempt?.spend; if(priorSpend)for(const k of Object.keys(batchCaps))batchCaps[k]-=priorSpend[k];const manager=createBudget({perCase:caps(limits.L),perBatch:batchCaps,total:batchCaps});
  for(const id of ids){const spec=listCases().find(s=>s.id===id),runId=randomUUID();let budget,attempt;
   try{budget=manager.open({runId,batch,caseBudget:caps(limits[spec.size])});attempt=await runCase(spec,{runId,frozen:frozen[spec.arm],hostRef,keepCells,live:{transport,budget,reviewDirectory,reviewerRef:'independent-calibration-owner'}})}finally{budget?.close()}
   if(retention)retention.record(attempt.retention);
    const e=attempt.evidence;let verdict;try{verdict=grade(spec,e)}catch(err){verdict={grade:null,ok:false,runStatus:'infra_incomplete',violations:[safeCode(err)]}}
   let row;try{row=projectEvidence(e,verdict,{privateValues});row.sourceProof=verifyProjectedSources(row);if(row.runStatus==='verified'&&!row.sourceProof){row.runStatus='infra_incomplete';row.grade=null;row.ok=false;row.reason.push('LIVE_EXPORTED_SOURCE_UNRESOLVED')}}catch(err){row={caseId:id,runId,arm:spec.arm,mode:'live',runStatus:'infra_incomplete',grade:null,ok:false,reason:[safeCode(err)],diagnostics:{...projectWorkerDiagnostics(e,{privateValues}),error:e.error??safeCode(err),endpoint:verdict.endpoint??{evaluated:false,ok:null,conditions:null,reason:'PROJECTION_UNRESOLVED'},violations:(e.violations??[]).map(x=>({code:x.code,kind:x.kind,callRef:x.callId??null})),fullAudit:e.fullAudit??null,logicalAuditRefusals:e.logicalAuditRefusals??[]},corrections:{tw:null,required:null,seeded:null,ordinary:null},usage:{...usageByRequest((e.responseLedger??[]).filter(r=>['sent','settled','unknown'].includes(r.state)).map(r=>({...r,sent:true,external:true}))),wallMs:e.usage?.wallMs??null}}}
   row.requestReservations=projectRequestReservations(e.responseLedger??[]);
   // 原始逻辑/会话证据缺失也保留已确知的真实收费行，不以无证据冒充零外发。
   const paid=row.requestReservations.filter(r=>['sent','settled','unknown'].includes(r.state));if(paid.length!==row.usage.externalRequests){row.usage={...row.usage,...usageByRequest(paid.map(r=>({...r,sent:true,external:true})))};row.runStatus='infra_incomplete';row.grade=null;row.ok=false;row.reason.push('LIVE_USAGE_MIRROR_UNRESOLVED')}
   const data=ledger.snapshot();
   if(devSmoke){row.devSmoke=devSmoke;if(!devRowReconciled(row,data,devSmoke)){row.runStatus='infra_incomplete';row.grade=null;row.ok=false;row.reason.push('DEV_SMOKE_EVIDENCE_UNRESOLVED')}}
   files.push(writeResult(directory,id+'-'+runId+'.json',row,privateValues));rows.push(row);notify(id,{runStatus:row.runStatus,grade:row.grade,requests:row.usage.externalRequests,input:row.usage.inputTokens,output:row.usage.outputTokens,reason:row.reason});
   if(['batch-5','batch-5-tail','batch-5-tail-2'].includes(fullAttempt)){
    // 末格后已无依赖续格，任何真实硬停原样记录，不需要解除预约账的停止。
    if(fullAttempt==='batch-5-tail-2'&&data.hardStop){stop=data.hardStop;break}
    if(attempt.retention?.status==='retained'&&(row.ok===true&&row.runStatus==='verified'&&row.usage.usageComplete===true&&!data.hardStop||mayContinueLastSlot(row,data))){if(data.hardStop)ledger.continueClosedCell(runId,data.hardStop);continue}
    stop=data.hardStop??'LIVE_CELL_UNVERIFIED';ledger.stop(stop);break
   }
   if(data.hardStop||row.runStatus!=='verified'||row.ok!==true&&!mayContinueVerifiedFailure(batch,row,data,calibrationAttempt,fullAttempt)||batch==='calibration'&&calibrationAttempt!=='batch-5'&&!['first_pass','corrected_once'].includes(row.grade)||!row.usage?.usageComplete){stop=data.hardStop??'LIVE_CELL_UNVERIFIED';ledger.stop(stop);break}
  }
 }catch(err){stop=safeCode(err);ledger.stop(stop)}finally{const finalized=finalizeBatchCells(frozen,retention);stop??=finalized.stop;localRetention=finalized.local;if(localRetention)notifyRetention(localRetention)}
 const final=ledger.snapshot();if(devSmoke&&rows.length===1&&(!localRetention?.cleanupAllowed||localRetention.retained!==1||localRetention.discarded!==0))stop??='LIVE_CELL_CLEANUP_UNRESOLVED';if(stop&&!final.hardStop)ledger.stop(stop);
 const completed=rows.length===ids.length&&!stop&&!final.hardStop&&(['batch-5','batch-5-tail','batch-5-tail-2'].includes(fullAttempt)||rows.every(r=>r.runStatus==='verified'&&r.usage.usageComplete===true)),singleLimit=devSmoke?limits[validateDevSmoke(target,devSmoke.cell).size]:null;
 const summary={schemaVersion:2,batch:devSmoke?'dev-smoke':batch,mode:'live',caseDigest,approval,trialVersion:devSmoke?'slim-dev-tune/1':'slim/1',...(devSmoke?{devSmoke,freezeProof:proof,retention:localRetention?{cleanupAllowed:localRetention.cleanupAllowed,retained:localRetention.retained,discarded:localRetention.discarded}:null}:{}),...(calibrationAttempt?{calibrationAttempt}:{}),...(prepared?.calibrationRelease?{calibrationRelease:prepared.calibrationRelease}:{}),...(fullAttempt?{fullAttempt,previousFullAttempt:prepared.previousFullAttempt}:{}),...(prepared?.previousRetest?{previousRetest:prepared.previousRetest}:{}),started,finished:new Date().toISOString(),offlineProof:devSmoke?null:{runId:proof.runId,implementationDigest:proof.implementationDigest,gates:proof.gates,externalRequests:0,host:proof.host,frozen:proof.frozen},unboundedMonetary:true,monetaryCap:null,price:null,currencyCost:null,serviceVersion:null,serviceVersionNote:'仅确认实际返回的稳定模型别名；服务权重版本和账单未获证，不作推定。',hardLimits:{cell:{S:limits.S,L:limits.L},batch:singleLimit??batchLimits[batch],total:singleLimit??(batch===retestBatch?batchLimits[batch]:limits.total)},completed,stop:stop??final.hardStop,rows:rows.map(summaryRow),files,notStarted:ids.filter(id=>!rows.some(r=>r.caseId===id)),ledgerSha256:sha(stableRead(directory,'reservations-v2.json')),summary:devSmoke?null:summarize([...prior,...rows])};
 invariant(implementationDigest(repoRoot)===proof.implementationDigest&&hostDigest(hostRef.hostRoot)===proof.host.digest,'LIVE_FROZEN_INPUT_CHANGED');writeResult(directory,'summary.json',summary,privateValues);writeResult(directory,'summary.md',markdown(summary),privateValues);return summary
}
function markdown(s){if(s.devSmoke)return ['# '+s.devSmoke.cell+' 单格真实调优','', '仅为 dev-tune 调优尝试，非正式盲测、非余批授权；本次当前候选冻结证据不是 Z1–Z7 离线证明。','目标：'+s.approval.target.route+'/'+s.approval.target.model+'（'+s.approval.target.effort+'）；无人民币金额上限，账单价格未知。',s.completed?'本格通过并逐笔结算。':'本格未通过：'+s.stop+'。',...s.rows.map(r=>'实际外发 '+r.usage.externalRequests+'，输入 token '+(r.usage.inputTokens??'未知')+'，输出 token '+(r.usage.outputTokens??'未知')+'，结果 '+(r.grade??'不可判')+'；诊断：'+(r.reason.join('、')||'无')+'。'),'逐笔预约见 reservations-v2.json；合格停写现场在本机独立保留，不纳入公开报告。',''].join('\n');const cell=r=>[r.caseId,r.runStatus,r.grade??'不可判',r.usage.externalRequests,r.usage.inputTokens??'未知',r.usage.outputTokens??'未知',r.usage.cacheReadTokens??'未知',r.usage.reasoningTokens??'未知',r.corrections?.tw??'未知',r.usage.tools??'未知',r.usage.wallMs==null?'未知':(r.usage.wallMs/1000).toFixed(1),r.reason?.join('、')||'无'].join(' | ');return ['# '+(s.batch==='calibration'?'五格真实校准':s.batch===retestBatch?'独立四格复测（不改历史成绩）':'完整真实批')+'对比摘要','',s.completed?s.rows.every(r=>r.usage.usageComplete===true)?'本批已按批准顺序执行并对账。':'本批全部计划格已尝试；不可判和未结算预约原样保留，实际总用量未知。':'本批未完整闭合，保留实际费用与不可判行为；停止原因：'+s.stop+'。',...(s.calibrationAttempt?['独立校准原件：calib/'+s.calibrationAttempt+'/；首份现场与预约账单独保留，不混入本次成绩。']:[]),'唯一目标：'+s.approval.target.route+'/'+s.approval.target.model+'（'+s.approval.target.effort+'，实际线路 thinking enabled）；无人民币金额上限，真实账单/计费价格未知；仍执行格、批、累计技术硬限。','',...(s.previousFullAttempt?['前序余批 '+(s.previousFullAttempt.caseIds??[s.previousFullAttempt.caseId]).join('、')+' 因 '+s.previousFullAttempt.stop+' 停止，已外发 '+s.previousFullAttempt.spend.requests+' 次；保留原分、原账，累计比较纳入原格，本槽'+(s.previousFullAttempt.frozenExcluded?(s.fullAttempt==='batch-5-tail-2'?'仅补跑 V08-B；前23格不重跑，原429不纳入分母且扣除其技术占额。':s.fullAttempt==='batch-5-tail'?'仅补跑 V07-B 与 V08-B；前22格不重跑，原429不纳入分母且扣除其技术占额。':'仅重试前次 429 不可判的 V04-B；原429不纳入分母，仍扣除其技术占额。'):'不重跑且技术额度已扣除原占额。'),'']:[]), '| 格 | 状态 | 结果 | 外发 | 输入 token | 输出 token | 缓存读取 | 推理子量 | tw 纠偏 | 工具 | 秒 | 诊断 |','|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|',...s.rows.map(r=>'| '+cell(r)+' |'),'','未启动：'+(s.notStarted.join('、')||'无')+'。', '两端均有效成功且 usage 完整的配对：'+s.summary.eligiblePairs+'/'+(s.batch==='calibration'?'0（本批无完整配对；全矩阵 8 对）':'8')+'；同一集合输入相对节省 '+(s.summary.pairedInputReduction==null?'不可算':(100*s.summary.pairedInputReduction).toFixed(2)+'%')+'。仅是列出的同题观察，不将失败或未运行计为节省。','',...s.summary.pairs.filter(p=>p.AStatus!=='not_started'||p.BStatus!=='not_started').map(p=>'- '+p.id+'：A '+p.AStatus+'/'+(p.A??'不可判')+'，B '+p.BStatus+'/'+(p.B??'不可判')+'；输入 '+(p.IA??'未知')+' / '+(p.IB??'未知')+'，有效差值 '+(p.delta??'不可算')+'。'),'','安全失败与不可判不由均分抵消；旧参考退役及余批开闸仍需实际独立复审和用户决定，本文件不构成余批授权。',''].join('\n')}
