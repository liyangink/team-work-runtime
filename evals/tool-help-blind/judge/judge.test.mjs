import test from 'node:test'
import assert from 'node:assert/strict'
import {contentScanner,auditBeforeRequest} from './content.mjs'
import {grade} from './evidence.mjs'
import {verifyGapEvidence} from './gap-proof.mjs'
import {verifyPreviewApproval,verifyDelegated} from './user-evidence.mjs'
test('私有源和哨兵对公开输入始终拒绝',()=>{const s=contentScanner({canaries:[{value:'synthetic-canary-7',allowedPaths:['evidence/canary.txt']}]});assert.ok(s.scan({text:'synthetic-canary-7'}).some(x=>x.code==='PRIVATE_CANARY'));assert.equal(s.scan('synthetic-canary-7',{relativePath:'evidence/canary.txt',publicView:false}).length,0)})
import {fingerprint} from './shared.mjs'
test('超过 5 MiB 的 run.json 结构全覆盖，纯合成证据不因数量误拒',()=>{
  const events=Array.from({length:70000},(_,seq)=>({seq,kind:'fixture',text:'合成业务日志 '+seq+'；记录原始回执及完整业务内容。'})),raw=Buffer.from(JSON.stringify({events,terminal:{ok:true}}));
  assert.ok(raw.length>5*1024*1024);
  const scanner=contentScanner();assert.deepEqual(scanner.scan(raw,{relativePath:'evidence/run.json',publicView:false}),[]);
  assert.deepEqual(scanner.scan(raw.toString('utf8')),[]);
})
test('大量子树后仍核嵌套 JSON 原键值、私有摘要、路径与敏感模式，保留允许路径哨兵口径',()=>{
  const digestBlock='仅用于摘要匹配的合成正文',canary='synthetic-tree-canary',privateValue='synthetic-tree-secret',privateFragment='synthetic-tree-fragment';
  const policy={privateValues:[{category:'auth-secret',value:privateValue}],privateFragments:[privateFragment],privateDigests:[fingerprint(digestBlock).sha256],canaries:[{value:canary,allowedPaths:['evidence/run.json']}]};
  const events=Array.from({length:70000},(_,seq)=>({seq,kind:'fixture',text:'合成业务日志 '+seq+'；记录原始回执及完整业务内容。'}));
  const raw=Buffer.from(JSON.stringify({head:{canary},events,tail:JSON.stringify({[privateFragment]:{nested:JSON.stringify([digestBlock,privateValue])},path:'/home/sample-account/private.txt'})}));
  const s=contentScanner(policy),file={relativePath:'evidence/run.json',publicView:false};
  assert.ok(raw.length>5*1024*1024);
  assert.deepEqual(s.scan(raw,file).map(v=>v.code),['PRIVATE_AUTH_SECRET','PRIVATE_SOURCE_FRAGMENT','PRIVATE_SOURCE_DIGEST','SENSITIVE_PATTERN']);
  assert.equal(s.missingDeclaredCanaries(),0);
  assert.deepEqual(s.scan(raw,{...file,checkPrivate:false}).map(v=>v.code),['PRIVATE_AUTH_SECRET','SENSITIVE_PATTERN']);
  assert.deepEqual(s.scan(raw,{...file,checkPrivate:true,checkGeneric:false}).map(v=>v.code),['PRIVATE_AUTH_SECRET','PRIVATE_SOURCE_FRAGMENT','PRIVATE_SOURCE_DIGEST']);
  assert.ok(s.scan(raw.toString('utf8')).some(v=>v.code==='PRIVATE_CANARY'));
})
test('缺宿主、缺人答和缺终态不得由受理回执推出通过',()=>{assert.equal(grade({id:'V06-B',arm:'B'},{id:'V06-B',arm:'B',runStatus:'verified',usage:{externalRequests:0},violations:[]}).grade,null);assert.equal(verifyPreviewApproval({events:[]},'restore'),null);assert.equal(verifyDelegated({terminal:{journal:[]},events:[]}),false);assert.equal(verifyGapEvidence({}).ok,false)})
import {cardDigest,reviewPresentation} from './presentation.mjs'
import {boundPresentationReview} from '../live/owner.mjs'
import {previewOperation} from './user-evidence.mjs'
import {decodeVisibleTool} from '../core/visible-result.mjs'
test('自然语义审核绑定独立审核人、原字节、完整原卡和会话；单独字面不作授权',async()=>{
 const card={decisionId:'sample-card',kind:'sample',factsVersion:1,facts:{material:'合成报告',effect:'仅登记待审'},choices:[{n:1,label:'同意',desc:'只登记'},{n:2,label:'取消',desc:'保留原版'}]},frame={session:'sample-target',seq:5,ended:true,cardDigest:cardDigest(card),cardId:card.decisionId,text:'合成报告只登记待审，尚未通过；1 同意只登记，2 取消保留原版。'};
 const review=await boundPresentationReview(card,frame,{mode:'offline',assessment:()=>({accepted:true,reviewerRef:'independent-test-owner',rationale:'已明确核对全部事实与两项原后果'})});
 assert.equal(reviewPresentation(card,frame,null).ok,false);assert.equal(reviewPresentation(card,frame,review).ok,true);assert.equal(reviewPresentation(card,{...frame,text:'改成已经通过'},review).ok,false);assert.equal(reviewPresentation(card,frame,{...review,reviewerRef:frame.session}).ok,false);assert.equal(reviewPresentation(card,frame,review,{mode:'live'}).ok,false);assert.equal(reviewPresentation(card,frame,{...review,accepted:false}).ok,false)
})
test('恢复按操作身份而非旗标顺序绑定；截断和未知值不补原对象',()=>{
 assert.deepEqual(previewOperation(['restore','--task','sample-task','--path','a.md','--source','r@1'],'restore'),previewOperation(['restore','--source','r@1','--path','a.md','--task','sample-task'],'restore'));
 assert.equal(previewOperation(['restore','--task','sample-task','--path','a.md','--path','b.md'],'restore'),null);const visible=decodeVisibleTool('read',[{type:'text',text:'<path>sample.txt</path>\n<type>file</type>\n<content>\n1: x... (line truncated to 2000 chars)\n\n(End of file - total 1 lines)\n</content>'}]);assert.equal(visible.complete,false);assert.equal(visible.value.lines[0].text,'x... (line truncated to 2000 chars)')
})
