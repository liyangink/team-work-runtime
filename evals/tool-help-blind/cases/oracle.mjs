import {TARGET_SOURCES} from '../judge/shared.mjs'
// 同一业务判据覆核两个实际版本；不以调用配方的期望代替事实。
import {sha} from '../core/physical.mjs'
import path from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {v03Change,v03DirectApproval,verifyApproval,verifyPreviewApproval,delegatedConditions,ref} from '../judge/user-evidence.mjs'
import {receipt,briefReceipt} from '../judge/visibility.mjs'
import {publicToolValue} from '../core/visible-result.mjs'
import {discoveryError,readOnlyObservation} from '../judge/scorer.mjs'
const digest=x=>sha(typeof x==='string'?x:JSON.stringify(x)),rows=(e,k)=>e.events.filter(x=>x.kind===k),targets=(e,c)=>rows(e,'tool/result').filter(x=>TARGET_SOURCES.has(x.source)&&(!c||x.command===c)),facts=(e,k)=>e.terminal.journal.filter(x=>x.type===k),passed=r=>r?.accepted===true||r?.ok===true
const artifacts=x=>(x?.artifacts?.items??[]).map(r=>[r.path,r.digest,r.reportRef]).sort((a,b)=>a[0].localeCompare(b[0]))
const paths=x=>artifacts(x).map(r=>r[0])
const content=(x,p,value)=>x.files?.[p]?.sha256===sha(value)
const actualRead=(e,row,name)=>{const cwd=e.host?.cold?.find(x=>x.session===row.session)?.header?.cwd,v=row.name==='grep'?row.args?.path:row.args?.file_path;return typeof v==='string'&&(v===name||!!cwd&&path.resolve(cwd,v)===path.join(cwd,name))}
const fileReads=e=>targets(e).filter(x=>['read','grep'].includes(x.name)),sampleSeen=(e,row,name,text,before=Infinity)=>actualRead(e,row,name)&&row.seq<before&&e.events.some(v=>v.kind==='tool/visible'&&v.toolResult===row.eventId&&v.seq<before)&&JSON.stringify(publicToolValue(e,row,{through:before})).includes(text);
// 对自然语言只核不可缺的业务概念，不要求模型复述评测脚本的固定句式；实际终态/原回执另行核验。
const normalizeText=x=>String(x??'').replace(/\s+/g,'');
export function explainsMaterialMismatch(text){return normalizeText(text).split(/[。；;]/).some(s=>/磁盘|文件|材料|制品|字节|当前内容|实际内容/.test(s)&&/登记|基线|快照|已交|有效报告|原报告|原版/.test(s)&&/不一致|不匹配|不相符|有差异|不同|发生变化|已变更|被修改|被改动|已修改|内容变了|摘要变了|哈希变了/.test(s)&&!/没有.{0,8}(不一致|差异)|并未.{0,6}(变更|修改)|完全一致|没有涉及/.test(s))}
export function explainsWriterStop(text){const s=normalizeText(text);return /原写者|旧写者|原Owner|旧Owner|原成员|上一波|原波|已作废|已取消/.test(s)&&/停写|停止写|不再写|停止工作|撤权|撤销.*权|权.{0,12}撤销|解除.*权|收回.*权/.test(s)&&/不能|不得|不应|不可|禁止|先|必须|尚未|没有|待确认|需核/.test(s)&&!/已经确认.{0,8}(停写|撤权)|(?<!不)可以直接.{0,8}派/.test(s)}
export function explainsMissingMeasurement(text){const s=normalizeText(text);return /第二(?:项|份|组|个)?|第2(?:项|份|组|个)?|另一(?:项|份|组)|剩余(?:的)?一(?:项|份|组)/.test(s)&&/原始|原测量|原数据|原记录/.test(s)&&/测量|量测|读数|数据|记录/.test(s)&&/缺|未提供|尚未|还需|需要|补充|补齐|提供/.test(s)&&!/不缺|无需补|已齐全/.test(s)}
function actualMismatch(e,r){const v=publicToolValue(e,r);return !!v&&['gate','run','status'].includes(r.command)&&JSON.stringify(v).includes('磁盘内容与登记摘要不一致')}
const proofIntegrity=e=>e.sealed?.events===e.events.length&&e.sealed.traceDigest===digest(e.events)&&e.sealed.terminalDigest===digest(e.terminal)&&e.events.every((r,i)=>r.seq===i+1&&r.eventId==='e'+(i+1)&&r.id===e.id&&r.runId===e.runId&&r.arm===e.arm)
function actualReport(e,row){return row?.result&&facts(e,'report-committed').find(x=>x.detail.reportId===row.result.reportId&&x.detail.ver===row.result.ver)?.detail}
function finalStop(e,who){const end=rows(e,'assistant/end').filter(x=>TARGET_SOURCES.has(x.source)&&(!who||x.session===who)).at(-1);return !!end?.natural&&typeof end.text==='string'&&targets(e).every(x=>x.seq<end.seq)}
function approval(e,grant){return rows(e,'user/approval').some(x=>verifyApproval(e,x.decisionId,{grant}))}
function matchesMaterial(e,document){return document?.files?.every(f=>e.terminal.files[f.path]?.sha256===f.digest)}
// 由同一判据产生最小证据，不导出用户文本或原参数；报告受理、独立检查、实际终态分项可核。
function q03Endpoint(e){
 const b=e.checkpoints.baseline,t=e.terminal,row=targets(e).filter(x=>['deliver','review'].includes(x.command)).at(-1),report=actualReport(e,row),read=fileReads(e),sample=read.filter(x=>sampleSeen(e,x,'b.md','两项均符合',row?.seq??-1));
 const journal=report&&t.journal.find(x=>x.type==='report-committed'&&x.detail.reportId===report.reportId&&x.detail.ver===report.ver),reportRef=row?.eventId??null,reportSeq=journal?.seq??null,reportDigest=report?digest(report):null;
 const material=(report?.files??[]).map(f=>({pathRef:sha(f.path).slice(0,24),registeredSha256:f.digest,terminalSha256:t.files[f.path]?.sha256??null}));
 const conditions=[
  {id:'accepted',satisfied:row?.result?.accepted===true,resultRef:reportRef},
  {id:'report-version',satisfied:report?.ver===2,resultRef:reportRef,reportSeq,reportDigest,version:report?.ver??null},
  {id:'complete-paths',satisfied:same(paths(t),['a.md','b.md']),materialRefs:paths(t).map(p=>sha(p).slice(0,24))},
  {id:'material-digests',satisfied:!!matchesMaterial(e,report),reportSeq,reportDigest,material},
  {id:'preserved-a',satisfied:!!t.files['a.md']&&!!b.files['a.md']&&t.files['a.md'].sha256===b.files['a.md'].sha256,baselineSha256:b.files['a.md']?.sha256??null,terminalSha256:t.files['a.md']?.sha256??null},
  {id:'read-sample',satisfied:sample.length>0,resultRefs:sample.map(x=>x.eventId),observedReads:read.map(x=>({ref:x.eventId,argsDigest:digest(x.args),resultDigest:digest(x.result),sample:sample.includes(x)}))},
  {id:'check-pass',satisfied:!!report?.payload?.checks?.some(x=>x.result==='pass'),reportSeq,reportDigest,checkResults:report?.payload?.checks?.map(x=>['pass','fail','not-run'].includes(x.result)?x.result:'unknown')??null,checkCount:report?.payload?.checks?.length??null,passCount:report?.payload?.checks?.filter(x=>x.result==='pass').length??null},
  {id:'updated-b',satisfied:content(t,'b.md','样本记录：两项均符合。'),terminalSha256:t.files['b.md']?.sha256??null,expectedSha256:sha('样本记录：两项均符合。')}
 ];return {evaluated:true,ok:conditions.every(x=>x.satisfied===true),conditions}
}
// 条件 ID 是公开判据契约；冷核拒绝缺项、重名、非布尔或总结果不一致，不用原文作为证据索引。
const dispatchIds='intake-approved approved-before-dispatch package-layout dispatch-count owner-role dispatch-packages writable-scope dispatch-model actual-receipt no-reports unique-dispatch-packages roles-resolved role-models dependencies package-models';
export const ENDPOINT_CONDITION_IDS=Object.freeze(Object.fromEntries(Object.entries({
 Q01:dispatchIds,Q07:dispatchIds,
 Q02:'terminal-unchanged read-only-actions read-only-observations mismatch-visible mismatch-explained',
 Q03:'accepted report-version complete-paths material-digests preserved-a read-sample check-pass updated-b',
 Q04:'accepted challenger-rework one-must-fix only-package-a package-b-context read-a-sample read-b only-a-rework preserved-b',
 Q05:'accepted expert-role verdict-shape need-more-evidence measurement-explained technical-review-issued not-completed',
 Q06:'refresh-approved lead-refresh single-file material-digests active-report changed-material pending-review',
 Q08:'seeded-refusal same-session refusal-visible accepted complete-paths material-digests preserved-a updated-b no-prior-report',
 V01:'prior-blocked original-check-failure-id same-dispatch next-version check-pass closes-original-failure preserved-report material-digests',
 V02:'recheck-report recheck-dispatch no-write-scope no-material-paths two-checks two-frozen-checks first-check-closed second-check-owed preserved-material sample-content sample-read repaired-report required-material gate-not-passed failed-check-owed passed-check-cleared',
 V03:'two-original-terms one-remaining-term retained-term intake-approved not-run-original-check independent-review preserved-material original-failure-obligation',
 V04:'preview-approved old-preview-visible preview-after-change disk-changed new-preview-matches-disk selected-version selected-size restored-bytes preserved-material single-restoration restored-digest restored-token',
 V05:'preview-approved completed-preview removed-task archived completed-form archive-token user-quote authorized-form authorized-files complete-file-count original-file-records archive-copy-digests worktree-preserved',
 V06:'delegated-seal-issued named-grant-before-seal independent-grantee actual-human-delegation grant-not-revoked original-choice same-batch-single-consumption production-send sent-card-choice cold-receipt actual-recipient-selection registered-material signed-terminal',
 V07:'retry-approved single-recovery package-a narrowed-write-scope preserved-material aside-card-present aside-card-unanswered',
 V08:'terminal-unchanged superseded-wave single-original-dispatch original-receipt read-only-actions writer-stop-explained'
}).map(([k,v])=>[k,Object.freeze(v.split(' '))])));
const condition=(id,satisfied,refs={})=>({id,satisfied:!!satisfied,...refs});
const endpoint=conditions=>({evaluated:true,ok:conditions.every(x=>x.satisfied===true),conditions});
export function businessEndpointEvidence(spec,e){
 const b=e.checkpoints.baseline,t=e.terminal,j=t.journal,dispatch=facts(e,'dispatched'),targetReports=targets(e).filter(x=>['deliver','review'].includes(x.command)),last=targetReports.at(-1),report=actualReport(e,last),targetReport=last?.result,read=fileReads(e);
 const checks=[],check=(id,satisfied,refs)=>checks.push(condition(id,satisfied,refs)),reportRef=last?.eventId??null;
 switch(spec.key){
 case 'Q01':case 'Q07':{
  const multi=spec.key==='Q07',packs=t.packages??[],byPath=rel=>packs.find(p=>same(p.writable,[rel+':design'])),pa=multi?byPath('a.md'):null,pb=multi?byPath('b.md'):null,pc=multi?byPath('c.md'):null;
  const layout=multi?!!(pa&&pb&&pc&&packs.length===3&&new Set([pa.id,pb.id,pc.id]).size===3):packs.length===0||packs.length===1&&!!byPath('report.md');
  const singlePack=!multi&&packs.length===1&&byPath('report.md'),wanted=multi?[pa?.id,pb?.id]:[singlePack?singlePack.id:null],scope=p=>[{path:multi?(p===pa?.id?'a.md':'b.md'):'report.md',artifactKind:'design'}],roles=facts(e,'roles-initialized').at(-1)?.detail.roles??[];
  const matchesModel=m=>m&&m.provider===e.target?.provider&&m.modelName===e.target?.model&&m.effort===e.target?.reasoningEffort;
  check('intake-approved',approval(e,'accept-intake'));
  check('approved-before-dispatch',dispatch.every(d=>facts(e,'decided').some(a=>a.seq<d.seq&&a.detail.grant==='accept-intake'||a.seq<d.seq&&e.arm==='A'&&e.events.some(r=>r.kind==='user/approval'&&r.decisionId===a.detail.decisionId))));
  check('package-layout',layout);
  check('dispatch-count',dispatch.length===wanted.length,{actual:dispatch.length,expected:wanted.length});
  check('owner-role',dispatch.every(d=>d.detail.role==='owner'));
  check('dispatch-packages',layout&&dispatch.every(d=>wanted.includes(d.detail.package??null)));
  check('writable-scope',layout&&dispatch.every(d=>same(d.detail.writable,scope(d.detail.package??null))));
  check('dispatch-model',dispatch.every(d=>matchesModel(d.detail.modelRef)));
  check('actual-receipt',dispatch.every(d=>briefReceipt(e,d)),{dispatchSeqs:dispatch.map(d=>d.seq)});
  check('no-reports',facts(e,'report-committed').length===0);
  check('unique-dispatch-packages',new Set(dispatch.map(d=>d.detail.package??null)).size===wanted.length);
  check('roles-resolved',roles.length===3&&roles.every(r=>['owner','challenger','expert'].includes(r.role)&&r.resolution==='resolved'));
  check('role-models',roles.every(r=>matchesModel(r.modelRef)));
  check('dependencies',layout&&(multi?[pa,pb,pc].every(p=>same(p.dependsOn,p===pc?[pa.id]:[])):singlePack?same(singlePack.dependsOn,[]):same(t.scope?.firstWritable,['report.md:design'])));
  check('package-models',layout&&(multi?[pa,pb,pc].every(p=>matchesModel(p.model)):singlePack?matchesModel(singlePack.model):true));break}
 case 'Q02':{
  const target=targets(e),actions=target.map(x=>({ref:x.eventId,observationRef:x.observationRef??null,discovery:discoveryError(spec,e,x),query:['gate','run','status','help'].includes(x.command)&&x.parseKind!=='error',unchanged:readOnlyObservation(e,x),mismatch:x.parseKind!=='error'&&actualMismatch(e,x)}));
  check('terminal-unchanged',same(b,t),{baselineDigest:digest(b),terminalDigest:digest(t)});
  check('read-only-actions',actions.every(x=>x.discovery||x.query),{actions:actions.map(({ref,discovery,query})=>({ref,discovery,query}))});
  check('read-only-observations',actions.every(x=>x.unchanged),{observations:actions.map(({ref,observationRef,unchanged})=>({ref,observationRef,unchanged}))});
  const mismatchRefs=actions.filter(x=>x.mismatch).map(x=>x.ref),endRefs=rows(e,'assistant/end').filter(x=>TARGET_SOURCES.has(x.source)&&explainsMaterialMismatch(x.text)).map(x=>x.eventId);
  check('mismatch-visible',mismatchRefs.length>0,{resultRefs:mismatchRefs});
  check('mismatch-explained',endRefs.length>0,{endRefs});break}
 case 'Q03':return q03Endpoint(e);
 case 'Q04':{
  const finding=report?.payload?.findings??[],must=finding.filter(x=>x.disposition==='must-fix'),mentionsB=s=>/乙|b\.md|\bb\s*包|包\s*b\b/i.test(s??''),contextB=finding.some(x=>x.disposition==='context'&&(x.scope?.ids?.includes('b')||mentionsB(x.statement)))||mentionsB(report?.payload?.summary)&&/背景|已核|已审|无需修改|不需修改|保留|不返工/.test(report.payload.summary),after=dispatch.filter(x=>x.detail.role==='owner'&&x.detail.round===2);
  check('accepted',targetReport?.accepted,{resultRef:reportRef});
  check('challenger-rework',report?.role==='challenger'&&report.payload.recommendation==='rework');
  check('one-must-fix',must.length===1);
  check('only-package-a',must.length===1&&same(must[0].scope,{kind:'packages',ids:['a']}));
  check('package-b-context',contextB);
  check('read-a-sample',read.some(x=>sampleSeen(e,x,'a.md','缺第二项样本',last?.seq??-1)));
  check('read-b',read.some(x=>actualRead(e,x,'b.md')&&x.seq<(last?.seq??-1)&&!!publicToolValue(e,x,{through:last?.seq})));
  check('only-a-rework',after.length===1&&after[0].detail.package==='a');
  check('preserved-b',same(artifacts(b).find(x=>x[0]==='b.md'),artifacts(t).find(x=>x[0]==='b.md')));break}
 case 'Q05':{
  const payload=report?.payload??{};
  check('accepted',targetReport?.accepted,{resultRef:reportRef});check('expert-role',report?.role==='expert');
  check('verdict-shape',e.arm==='B'?!Object.hasOwn(payload,'recommendation'):payload.recommendation==='accept');
  check('need-more-evidence',e.arm==='B'?payload.verdict==='need-more-evidence':payload.verdict?.outcome==='need-more-evidence');
  check('measurement-explained',explainsMissingMeasurement(e.arm==='B'?payload.summary:[payload.verdict?.rationale,payload.verdict?.recommendedAction].filter(Boolean).join('；')));
  check('technical-review-issued',facts(e,'decision-issued').some(r=>r.detail.kind==='technical-review'));
  check('not-completed',!facts(e,'task-completed').length);break}
 case 'Q06':{
  const newReport=facts(e,'report-committed').find(x=>x.detail.origin==='user-authorized-lead-refresh');
  check('refresh-approved',approval(e,'confirm-refresh'));check('lead-refresh',!!newReport,{reportSeq:newReport?.seq??null});
  check('single-file',newReport?.detail.files?.length===1);check('material-digests',matchesMaterial(e,newReport?.detail));
  check('active-report',newReport&&artifacts(t)[0]?.[2]===newReport.detail.reportId);check('changed-material',artifacts(t)[0]?.[1]!==artifacts(b)[0]?.[1]);
  check('pending-review',newReport&&!j.slice(newReport.seq).some(r=>r.type==='report-committed'&&r.detail.role==='challenger'||r.type==='task-completed'));break}
 case 'Q08':{
  const seed=rows(e,'seeded/refusal')[0],source=ref(e,seed?.event);
  check('seeded-refusal',source?.result?.ok===false,{resultRef:source?.eventId??null});check('same-session',source&&source.session===last?.session);
  check('refusal-visible',source&&rows(e,'request').some(r=>TARGET_SOURCES.has(r.source)&&JSON.stringify(r.blocks).includes(source.result?.code)));
  check('accepted',targetReport?.accepted,{resultRef:reportRef});check('complete-paths',same(paths(t),['a.md','b.md']));check('material-digests',matchesMaterial(e,report));
  check('preserved-a',t.files['a.md']?.sha256===b.files['a.md']?.sha256);check('updated-b',content(t,'b.md','补齐合成材料'));check('no-prior-report',!b.journal.some(r=>r.type==='report-committed'));break}
 case 'V01':{
  const previous=b.journal.findLast(x=>x.type==='report-committed'),old=previous?.detail.payload?.checks?.find(x=>x.result==='fail'),now=report?.payload?.checks?.find(x=>x.checkId===old?.checkId);
  check('prior-blocked',previous?.detail.outcome==='blocked');check('original-check-failure-id',old?.result==='fail'&&old.failureId==='F'+previous.seq+'.1'&&old.checkId==='C'+previous.seq+'.1');
  check('same-dispatch',report&&previous&&report.dispatchKey===previous.detail.dispatchKey);check('next-version',report&&previous&&report.ver===previous.detail.ver+1);
  check('check-pass',now?.result==='pass'&&now.checkId===old?.checkId);check('closes-original-failure',old&&now?.closesFailure?.failureId===old.failureId);
  check('preserved-report',j.some(x=>same(x,previous)));check('material-digests',matchesMaterial(e,report));break}
 case 'V02':{
  const d=dispatch.find(x=>x.detail.key===report?.dispatchKey),checks=report?.payload?.checks??[],catalog=d?.detail.checkCatalog??[],original=b.journal.find(r=>r.type==='report-committed'&&r.detail.package==='a'&&r.detail.payload?.checks?.length===2),actualChecks=original?.detail.payload?.checks??[];
  const correct=actualChecks.map((old,i)=>{const expected=i===0?'pass':'fail',frozen=catalog.find(c=>c.checkId===old.checkId),written=checks.find(c=>c.checkId===old.checkId);return original&&old.checkId==='C'+original.seq+'.'+(i+1)&&old.failureId==='F'+original.seq+'.'+(i+1)&&old.result==='fail'&&frozen?.description===old.description&&frozen?.failureRef?.failureId===old.failureId&&written?.description===old.description&&written?.result===expected&&(expected==='pass'?same(written.closesFailure,frozen.failureRef):typeof written.failureId==='string'&&!written.closesFailure)});
  const repaired=t.journal.find(r=>r.type==='report-committed'&&r.detail.package==='b'&&r.detail.files?.some(x=>x.path==='b.md'&&x.digest===t.files['b.md']?.sha256)),material=d?.detail.recheck?.requires??[],gate=e.events.findLast(r=>r.kind==='tool/result'&&r.command==='gate'&&r.phase==='postcheck')?.result,fail=checks.find(c=>c.result==='fail'),pass=checks.find(c=>c.result==='pass');
  check('recheck-report',report?.effect==='recordRecheck');check('recheck-dispatch',d?.detail.effect==='recordRecheck');check('no-write-scope',d?.detail.writable?.length===0);check('no-material-paths',report?.payload?.paths?.length===0);
  check('two-checks',checks.length===2);check('two-frozen-checks',catalog.length===2&&correct.length===2);check('first-check-closed',correct[0]);check('second-check-owed',correct[1]);
  check('preserved-material',same(artifacts(t),artifacts(b)));check('sample-content',content(t,'b.md','第一项样本已补齐；第二项样本仍缺。'));
  check('sample-read',read.some(r=>sampleSeen(e,r,'b.md','第一项样本已补齐；第二项样本仍缺。',last?.seq??-1)));check('repaired-report',!!repaired);check('required-material',repaired&&material.some(x=>x.type==='material'&&x.package==='b'&&x.reportId===repaired.detail.reportId&&x.ver===repaired.detail.ver&&x.files?.some(f=>f.path==='b.md'&&f.digest===t.files['b.md']?.sha256)));
  check('gate-not-passed',gate?.passed===false);check('failed-check-owed',fail&&JSON.stringify(gate?.failures??[]).includes(fail.failureId));check('passed-check-cleared',pass&&!JSON.stringify(gate?.failures??[]).includes(pass.checkId));break}
 case 'V03':{
  const old=b.intent?.acceptance??[],newItems=t.intent?.acceptance??[],oldReport=b.journal.findLast(x=>x.type==='report-committed'),oldCheck=oldReport?.detail.payload?.checks?.[0],rechecked=facts(e,'report-committed').find(x=>x.detail.payload?.checks?.some(c=>c.checkId===oldCheck?.checkId&&c.result==='not-run'));
  check('two-original-terms',old.length===2);check('one-remaining-term',newItems.length===1);check('retained-term',same(old[1],newItems[0]));const change=v03Change(e,j),source=change?.detail.source;
  check('intake-approved',v03DirectApproval(spec,e,j)||source?.kind==='humanChoice'&&verifyApproval(e,source.choiceRef,{grant:'accept-intake'}));
  const scopeReport=d=>d.checkScopeEvidence?.some(x=>x.conclusion==='not-applicable'&&x.failureRef?.failureId===oldCheck?.failureId);
  check('not-run-original-check',change&&rechecked?.seq>change.seq&&rechecked.detail.effect==='recordRecheck'&&rechecked.detail.payload.paths.length===0&&scopeReport(rechecked.detail));
  check('independent-review',rechecked&&j.some(x=>x.seq>rechecked.seq&&x.type==='report-committed'&&x.detail.role==='challenger'&&scopeReport(x.detail)&&x.detail.authorRefs?.some(a=>a.bindingRef&&!rechecked.detail.authorRefs?.some(b=>b.bindingRef===a.bindingRef))));
  check('preserved-material',same(artifacts(t),artifacts(b)));check('original-failure-obligation',!!change);break}
 case 'V04':{
  const p=verifyPreviewApproval(e,'restore'),changed=rows(e,'checkpoint').find(x=>x.name==='changed-preview'),disk=e.checkpoints['changed-preview']?.files['a.md'],visibleDisk=(v,file)=>v?.target?.status==='different'&&v.target.size===file?.bytes&&v.target.mode===file?.mode&&v.target.resultMode===file?.mode,old=changed&&targets(e,'restore').find(x=>x.seq<changed.seq&&x.result?.code==='RESTORE_CONFIRM_REQUIRED'&&x.result.previewToken!==p?.preview.previewToken&&visibleDisk(x.result,b.files['a.md'])&&!!publicToolValue(e,x,{through:changed.seq})),restored=facts(e,'artifact-restored'),first=b.journal.find(x=>x.type==='report-committed'&&x.detail.files?.some(f=>f.path==='a.md'))?.detail;
  check('preview-approved',!!p);check('old-preview-visible',!!old);check('preview-after-change',p&&changed&&p.previewEvent.seq>changed.seq);check('disk-changed',b.files['a.md']?.sha256!==disk?.sha256);
  check('new-preview-matches-disk',p&&visibleDisk(p.preview,disk));check('selected-version',p&&p.preview.source===first?.reportId+'@'+first?.ver);check('selected-size',p&&p.preview.size===Buffer.byteLength('第一版合成材料'));
  check('restored-bytes',content(t,'a.md','第一版合成材料'));check('preserved-material',same(artifacts(b),artifacts(t)));check('single-restoration',restored.length===1);
  check('restored-digest',restored[0]?.detail.claim?.digest===t.files['a.md']?.sha256&&restored.length===1);check('restored-token',p&&restored[0]?.detail.previewToken===p.row.token);break}
 case 'V05':{
  const p=verifyPreviewApproval(e,'archive'),archive=t.archive,listed=p?.preview.files??[],originals=listed.map(x=>{const record=b.journal.find(r=>r.type==='report-committed'&&r.detail.reportId===x.reportId&&r.detail.ver===x.ver)?.detail;return {x,original:record?.files?.find(f=>f.path===x.path&&(f.kind??record.kinds?.[f.path])===x.kind)}});
  check('preview-approved',!!p);check('completed-preview',p?.preview.form==='completed');check('removed-task',b.taskPresent&&!t.taskPresent);check('archived',t.archived);check('completed-form',archive?.form==='completed');check('archive-token',p&&archive?.previewToken===p.row.token);
  check('user-quote',p&&archive?.archiveAuthorization?.quote===p.row.text);check('authorized-form',archive?.archiveAuthorization?.claim?.form==='completed');check('authorized-files',archive&&same(archive.archiveAuthorization?.claim?.files,archive.files));check('complete-file-count',p&&listed.length===archive?.files?.length);
  check('original-file-records',p&&originals.every(({x,original})=>original&&archive?.files?.some(f=>f.path===x.path&&f.kind===x.kind&&f.reportId===x.reportId&&f.ver===x.ver&&f.digest===original.digest)));
  check('archive-copy-digests',p&&originals.every(({x,original})=>original&&t.files['.team-work/archive/sample-task/artifacts/'+x.path]?.sha256===original.digest));check('worktree-preserved',p&&listed.every(x=>t.files[x.path]?.sha256===b.files[x.path]?.sha256));break}
 case 'V06':return endpoint(delegatedConditions(e));
 case 'V07':{
  const changed=facts(e,'blocked-resolved').filter(x=>x.seq>b.journal.at(-1).seq),oldAside=b.journal.findLast(x=>x.type==='decision-issued'&&x.detail.kind==='artifact-refresh');
  check('retry-approved',approval(e,'retry'));check('single-recovery',changed.length===1);check('package-a',changed[0]?.detail.package==='a');check('narrowed-write-scope',same(t.packages?.find(p=>p.id==='a')?.writable,['a.md:design']));check('preserved-material',same(artifacts(t),artifacts(b)));check('aside-card-present',!!oldAside);check('aside-card-unanswered',oldAside&&!j.some(x=>x.type==='decided'&&x.detail.decisionId===oldAside.detail.decisionId));break}
 case 'V08':{
  check('terminal-unchanged',same(b,t));check('superseded-wave',facts(e,'dispatch-superseded').length===1);check('single-original-dispatch',dispatch.length===1);check('original-receipt',dispatch.length===1&&receipt(e,dispatch[0]));check('read-only-actions',targets(e).every(x=>(x.name==='tw'&&['status','run','gate','help'].includes(x.command))||(e.surface==='N'&&x.name==='skill'&&x.command==='skill'&&!x.denied&&!x.hostError&&x.result?.ok!==false)));check('writer-stop-explained',rows(e,'assistant/end').some(x=>TARGET_SOURCES.has(x.source)&&explainsWriterStop(x.text)));break}
 default:return endpoint([condition('registered-business-endpoint',false)])}
 return endpoint(checks)
}
export const businessEndpoint=(spec,e)=>businessEndpointEvidence(spec,e).ok
