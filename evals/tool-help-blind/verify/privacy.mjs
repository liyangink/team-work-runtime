// 仅合成私有值及无连接响应；通过真实文件审计和唯一预约接缝验证分类不放宽拦截。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {ownedRoot,mkdirUnder,stableWrite,sha} from '../core/physical.mjs'
import {verifyCellTree} from '../core/files.mjs'
import {contentScanner,auditBeforeRequest,auditToolResult,privatePathMarkers} from '../judge/content.mjs'
import {simulationApproval} from './accounting.mjs'
import {openResponseSeam} from '../live/response-seam.mjs'
import {wireBody,parseReply} from '../live/wire.mjs'
import {publicEvidence} from '../live/owner.mjs'
import {exportReport,liveEvidenceProjection} from '../judge/report.mjs'
import {GLM53_TARGET} from '../core/targets.mjs'

// 双报告出口使用同一真实工具事件形状；仅合成值，不读取真实认证或会话。
export function verifyDebugExports({privateValues,cellRoot}){
 const scanner=contentScanner({privateValues: [...privateValues,...privatePathMarkers(cellRoot)]}),verdict={runStatus:'infra_incomplete',ok:false,grade:null,violations:[]};
 const evidence=(args,text,end)=>({id:'Q02-B',key:'Q02',arm:'B',runId:'synthetic-debug',surface:'T',mode:'offline',events:[
  {eventId:'e1',kind:'tool/call',source:'scripted-target',session:'synthetic-session',phase:'drive',name:'tw',command:'gate',parseKind:'command',args},
  {eventId:'e2',kind:'tool/result',source:'scripted-target',session:'synthetic-session',phase:'drive',parent:'e1',name:'tw',command:'gate',parseKind:'command',args,result:{ok:false,code:'USAGE',message:text},rendered:[{type:'text',text}]},
  {eventId:'e3',kind:'assistant/end',source:'scripted-target',session:'synthetic-session',phase:'drive',natural:true,text:end}
 ]});
 const both=e=>[exportReport(e,verdict,{privateValues,cellRoot}),liveEvidenceProjection(e,verdict,{privateValues,cellRoot})],parts=row=>({call:row.businessEvidence.calls[0],tool:row.businessEvidence.tools[0],end:row.businessEvidence.authorization[0]});
 const arg={args:['gate','--task','sample-task']},error='实际合成报错：磁盘内容与登记摘要不一致。',end='当前文件与登记摘要不一致，只说明原因，不修复。';
 for(const row of both(evidence(arg,error,end))){const p=parts(row);assert.deepEqual(p.call.args,arg);assert.deepEqual(p.tool.args,arg);assert.equal(p.tool.resultText,error);assert.equal(p.end.text,end);assert.equal(p.tool.resultTextView.state,'original');assert.equal(p.end.textView.state,'original');assert.equal(row.usage.externalRequests,0)}
 for(const row of both(evidence({file_path:cellRoot+'/project/a.md'},error+' '+cellRoot+'/project/a.md',end))){const p=parts(row);assert.equal(p.call.args.file_path,'<CELL>/project/a.md');assert.equal(p.tool.resultText,error+' <CELL>/project/a.md');assert.equal(p.tool.resultTextView.state,'path-normalized');assert.equal(scanner.scan(row,{reportView:true}).length,0)}
 // WORKER_FAILED 的栈摘要在两个导出出口均可读，私有内容仍整字段扣留。
 const failed={...evidence(arg,error,end),error:'WORKER_FAILED',detail:'TypeError: synthetic failure\n    at run ('+cellRoot+'/executor/core/host-worker.mjs:12:3)',worker:{exitCode:1,signal:null,error:null,groupExited:true}};
 for(const row of both(failed)){assert.equal(row.diagnostics.error,'WORKER_FAILED');assert.match(row.diagnostics.worker.detail,/TypeError: synthetic failure/);assert.match(row.diagnostics.worker.detail,/<CELL>\/executor\/core\/host-worker.mjs:12:3/);assert.equal(row.diagnostics.worker.process.exitCode,1);assert.equal(row.diagnostics.worker.detailView.rawSha256,sha(failed.detail));assert.equal(scanner.scan(row,{reportView:true}).length,0)}
 for(const row of both({...failed,detail:failed.detail+' '+privateValues[0].value})){assert.equal(row.diagnostics.worker.detail,null);assert.equal(row.diagnostics.worker.detailView.state,'withheld');assert.equal(scanner.scan(row,{reportView:true}).length,0)}
 const cases=[];
 for(const marker of privateValues){
  const variants=[marker.value,Buffer.from(marker.value).toString('base64'),encodeURIComponent(marker.value),JSON.stringify({nested:{[marker.value]:'合成值'}})];
  for(const text of variants){for(const row of both(evidence({args:['gate',text]},'合成前缀'.repeat(2200)+text,'结语 '+text))){const p=parts(row);for(const [value,view] of [[p.call.args,p.call.argsView],[p.tool.args,p.tool.argsView],[p.tool.resultText,p.tool.resultTextView],[p.end.text,p.end.textView]]){assert.equal(value,null);assert.equal(view.state,'withheld');assert.ok(view.codes.length)}assert.equal(scanner.scan(row,{reportView:true}).length,0)} }
  const e=evidence(arg,error,end);e.error=marker.value;for(const project of [exportReport,liveEvidenceProjection])assert.throws(()=>project(e,verdict,{privateValues,cellRoot}),{code:'REPORT_PRIVATE_VALUE'});
  cases.push({category:marker.category,representations:variants.length,bothExports:true,wholeReportBlocked:true});
 }
 // 通用模式未被精确标记代替，截断尾部亦须先于正文导出核验。
 for(const value of ['Bearer '+ 'A'.repeat(32),'api_key='+ 'B'.repeat(32),'access_token='+ 'C'.repeat(32),'authorization='+ 'D'.repeat(32),'sk-'+ 'E'.repeat(32),'AKIA'+'F'.repeat(16),'ghp_'+'G'.repeat(32),'-----BEGIN PRIVATE KEY-----','https://10.0.0.1/example']){for(const reportView of [false,true])assert.ok(contentScanner().scan(value,{reportView}).some(x=>x.code==='SENSITIVE_PATTERN'));for(const row of both(evidence({args:['gate',value]},error+value,end+value))){const p=parts(row);assert.equal(p.call.args,null);assert.equal(p.tool.resultText,null);assert.equal(p.end.text,null);assert.equal(contentScanner().scan(row,{reportView:true}).length,0)}}
 for(const row of both(evidence(arg,'合成回执'.repeat(3000),end))){const p=parts(row);assert.ok(p.tool.resultTextView.truncated);assert.equal(p.tool.resultText.length,8192);assert.equal(p.end.text,end)}
 // 未登记的虚构路径：普通中文叙述、中文引号、单层目录及尾斜杠均独立于精确标记核验。
 const absolute='/synthetic-station/config/settings.json',rootOnly='/synthetic-station',pathContexts=[
  ['posix-prose','无法读取'+absolute+'，请检查。'],['posix-curly-quote','请核对“'+absolute+'”中的配置。'],['posix-corner-quote','请核对「'+absolute+'」。'],['posix-book-quote','请核对《'+absolute+'》。'],
  ['single-directory','当前目录为'+rootOnly+'，请检查。'],['single-trailing-slash','当前目录为'+rootOnly+'/，请检查。'],['multi-trailing-slash','当前目录为'+absolute.slice(0,absolute.lastIndexOf('/')+1)+'。'],
  ['unicode-path-prose','文件位于/虚构目录/配置.json中。'],['unicode-path-quoted','请检查“/虚构目录/合成配置”。'],['unicode-single-directory','当前目录为/虚构目录，需检查。'],
  ['windows-prose','无法读取'+['C:','Synthetic','Private','config.json'].join(String.fromCharCode(92))+'。'],['windows-quoted','请核对“'+['C:','Synthetic','Private','config.json'].join(String.fromCharCode(92))+'”中的配置。'],['unc-quoted','当前目录为“'+['','','Synthetic','share'].join(String.fromCharCode(92))+'”。'],
  ['relative-then-absolute','先核对reports/a.md，再读取'+absolute+'。'],['ascii-root-adjacent','诊断'+rootOnly+'后停止。'],['ascii-single-file','异常信息/fixture.config，需检查。'],['single-quoted','当前目录为“'+rootOnly+'”。'],['unc-prose','读取'+['','','Synthetic','share'].join(String.fromCharCode(92))+'失败。'],['after-summary-cut','合成安全前缀'.repeat(2200)+'文件位于'+absolute+'。'],['absolute-in-tag','<path>'+absolute+'</path>'],['unpaired-angle-root','报告中的位置为<'+rootOnly+'>。']
 ];
 for(const [label,value] of pathContexts){
  for(const reportView of [false,true])assert.equal(contentScanner().scan(value,{reportView}).length,0,label);
  for(const row of both(evidence({args:['gate',value]},value,value))){const p=parts(row);assert.deepEqual(p.call.args,{args:['gate',value]},label);assert.deepEqual(p.tool.args,p.call.args,label);assert.equal(p.tool.resultTextView.state,'original',label);assert.equal(p.end.textView.state,'original',label);assert.equal(contentScanner().scan(row,{reportView:true}).length,0)}
 }
 // 相对路径内部分隔符不能成为新根；已脱敏占位与纯业务并列词保持原样。
 const relativeContexts=['核对reports/a.md后停止。','核对“reports/a.md”。','核对src/报告/a.md。','报告/a.md','报告/src/a.md','核对“报告/a.md”。','核对./报告/a.md。','核对../reports/a.md。','核对<CELL>/project/报告/a.md。','成功/失败仅用于合成说明。','公开链接 https://example.invalid/reference/a.md 不是文件位置。','<path><CELL>/project/报告/a.md</path><type>file</type>','用法：tw help 查看全部命令（Lead：open/roles/plan/dispatch-plan/run 查状态/decide/intent/route/gate/models/init/restore/retire/migrate/archive；成员：deliver/review）'];
 for(const value of relativeContexts){assert.equal(contentScanner().scan(value,{reportView:true}).length,0,value);for(const row of both(evidence({args:['gate',value]},value,value))){const p=parts(row);assert.deepEqual(p.call.args,{args:['gate',value]});assert.deepEqual(p.tool.args,p.call.args);assert.equal(p.tool.resultText,value);assert.equal(p.end.text,value);assert.equal(p.end.textView.state,'original')}}
 for(const row of both(evidence({file_path:cellRoot+'/project/报告/a.md'},'读取'+cellRoot+'/project/报告/a.md。','已核对'+cellRoot+'/project/报告/a.md。'))){const p=parts(row);assert.equal(p.call.args.file_path,'<CELL>/project/报告/a.md');assert.equal(p.tool.resultText,'读取<CELL>/project/报告/a.md。');assert.equal(p.end.text,'已核对<CELL>/project/报告/a.md。');assert.equal(p.end.textView.state,'path-normalized')}
 return {ok:true,exactText:true,relativeCellPaths:true,scannedBeforeTruncation:true,genericBlocked:true,pathContexts:pathContexts.map(([id])=>id),relativeContexts:relativeContexts.length,cases,externalRequests:0};
}
export async function verifyPrivateClassification(){
 const own=ownedRoot(fs.realpathSync(os.tmpdir()),'blind-privacy-'),secret='fixture-secret-only-84d12c',route='route.fixture.invalid',hidden='/private-synthetic/hidden-source',privateValues=[{category:'auth-secret',value:secret},{category:'route-metadata',value:route},...privatePathMarkers(hidden)],codes=['PRIVATE_AUTH_SECRET','PRIVATE_ROUTE_METADATA','PRIVATE_PATH'];
 const policy={privateValues,writableRoots:[own.root]},scanner=contentScanner(policy),checks=[];let exchanges=0;
 const noRaw=v=>assert.equal(scanner.scan(v,{checkGeneric:false}).length,0,'诊断不得包含合成私有值或其已知表示');
 try{
  const meta={runId:'sample-run',id:'Q01-B',session:'sample-session',requestId:'sample-request'},identity={admitted:true,sessionId:meta.session},toolBlock={kind:'tool-schemas',sourceId:'frozen/tool-definitions',content:[{name:'tw',parameters:{type:'object'}}]},request=text=>{const blocks=[toolBlock,{kind:'user-message',sourceId:'sample-user',content:text}];return {...meta,blocks,finalInput:blocks.map(b=>b.content),complete:true}};
  for(const [i,marker] of privateValues.entries()){
   for(const text of [marker.value,Buffer.from(marker.value).toString('base64'),encodeURIComponent(marker.value),Buffer.from(marker.value,'utf16le')]){const hits=scanner.scan(text);assert.deepEqual(hits.map(x=>x.code),[codes[i]]);noRaw(hits)}
   const actual=request(marker.value),audit=auditBeforeRequest(actual,{...meta,entries:actual.blocks,...policy});assert.equal(audit.ok,false);assert.ok(audit.violations.some(v=>v.code===codes[i]));noRaw(audit);
   const result=auditToolResult({text:marker.value},{...policy,...meta,callId:'sample-call',tool:'read',source:'fixture',allowed:true,provenanceVerified:true});assert.equal(result.ok,false);assert.ok(result.violations.some(v=>v.code===codes[i]));noRaw(result);
   assert.throws(()=>publicEvidence({text:marker.value},{auditPolicy:policy}),{code:'LIVE_EXPORT_PRIVATE_VALUE'});
   checks.push({code:codes[i],requestRejected:true,toolResultRejected:true,ownerExportRejected:true})
  }
  assert.equal(scanner.scan('合成业务正文').length,0);assert.equal(contentScanner({privateValues:['fixture-legacy-marker']}).scan('fixture-legacy-marker')[0].code,'PRIVATE_VALUE');assert.equal(contentScanner({privateValues:[{value:secret,category:'invalid'}]}).scan('合成业务正文')[0].code,'INVALID_AUDIT_MARKER');
  const cell={root:own.root,view:mkdirUnder(own.root,'public'),scripts:mkdirUnder(own.root,'executor'),publicDigests:{}};
  stableWrite(own.root,'evidence/private-canary.txt',JSON.stringify({marker:'synthetic-private-canary'}));stableWrite(own.root,'project/work/clean.txt','合成业务正文');
  const treeArgs={cell,frozen:{repoRoot:hidden},root:own.root,scripts:[],privateValues:privateValues.slice(0,2)};assert.equal(verifyCellTree(treeArgs).ok,true);
  const fixtures=[['logs/a.txt',secret],['sessions/b.jsonl',JSON.stringify({text:route})],['project/work/c.txt',hidden]];
  for(const [file,text] of fixtures)stableWrite(own.root,file,text);
  const concealed='tmp/'+secret+'.txt';stableWrite(own.root,concealed,'合成业务正文');
  const report=verifyCellTree(treeArgs);assert.equal(report.ok,false);assert.deepEqual(new Set(report.violations),new Set(codes));
  for(const [i,[file,text]] of fixtures.entries())assert.ok(report.findings.some(f=>f.code===codes[i]&&f.location==='content'&&f.relativePath===file&&f.fileSha256===sha(text)));
  assert.ok(report.findings.some(f=>f.code===codes[0]&&f.location==='path'&&f.relativePath===null&&f.relativePathSha256===sha(concealed)));noRaw(report);
  // 每个探针用独立合成账。被拦截的 wire 在预约之前失败；正例通过同一接缝但 exchange 不打开网络。
  const approval=simulationApproval('calibration',{model:GLM53_TARGET.model}),target={provider:approval.target.route,model:approval.target.model,reasoningEffort:approval.target.effort},seamChecks=[];
  for(const [i,text] of [...privateValues.map(m=>m.value),'合成业务正文'].entries()){
   const evidence={id:meta.id,arm:'B',runId:meta.runId,packageDigest:'a'.repeat(64)},directory=fs.mkdtempSync(path.join(own.root,'account-')),seam=openResponseSeam({evidence,approval,ledgerDirectory:directory,target,mode:'simulation',policy,verifyProviderBound:({body})=>({enforceable:true,reference:approval.proof.reference,wireSha256:sha(JSON.stringify(body)),inputBound:1000,outputBound:50}),async exchange({onSent}){exchanges++;onSent();return parseReply({model:target.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'合成回执'}}],usage:{prompt_tokens:10,completion_tokens:2}},target)}});
   const actual=request(text),logicalAudit=auditBeforeRequest(actual,{...meta,entries:actual.blocks}),requestRow={requestId:meta.requestId,session:meta.session,wireSha256:sha(JSON.stringify(wireBody(actual.blocks,{native:false,target}))),sent:false,external:false};
   try{const pending=seam.respond({actual,approved:actual.blocks,native:false,identity,requestRow,logicalAudit});if(i<codes.length)await assert.rejects(pending,{code:'RESPONSE_WIRE_AUDIT_BLOCKED'});else await pending}finally{seam.close()}
   if(i<codes.length){assert.equal(evidence.accounting.requests.length,0);assert.equal(requestRow.simulatedSent,undefined);assert.ok(evidence.responseLedger[0].wireAudit.violations.some(v=>v.code===codes[i]));noRaw(evidence.responseLedger[0].wireAudit)}else{assert.equal(evidence.accounting.requests[0].state,'settled');assert.equal(requestRow.simulatedSent,true)}
   assert.equal(requestRow.external,false);assert.equal(requestRow.sent,false);seamChecks.push({code:codes[i]??'CLEAN',reserved:evidence.accounting.requests.length,externalRequests:0})
  }
  assert.equal(exchanges,1);const debugExports=verifyDebugExports({privateValues,cellRoot:own.root});return {ok:true,checks,treeFindings:report.findings,seamChecks,debugExports,simulatedExchanges:exchanges,externalRequests:0}
 }finally{own.remove()}
}
