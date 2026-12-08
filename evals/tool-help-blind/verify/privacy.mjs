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
import {GLM53_TARGET} from '../core/targets.mjs'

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
  assert.equal(exchanges,1);return {ok:true,checks,treeFindings:report.findings,seamChecks,simulatedExchanges:exchanges,externalRequests:0}
 }finally{own.remove()}
}
