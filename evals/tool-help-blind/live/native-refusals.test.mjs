import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {ownedRoot,sha} from '../core/physical.mjs'
import {createBudget} from '../core/budget.mjs'
import {freezePackage} from '../core/isolation.mjs'
import {runCase} from '../core/driver.mjs'
import {listCases} from '../cases/index.mjs'
import {TARGET} from './auth.mjs'
import {liveEvidenceProjection} from '../judge/report.mjs'
import {verifyProjectedSources} from '../verify/request-proof.mjs'
import {wireBody} from './wire.mjs'

// 与真实校准走同一个宿主自动多轮接缝，不创建实际传输或认证。
const scenarios=[
 {label:'两项合法工具',id:'Q01-A',tool:{name:'skill',args:{name:'team-work'}}},
 ...['A','B'].flatMap(arm=>['clarity-writing','clarity-review'].map(name=>({label:arm+' 公开辅助 Skill '+name,id:'Q01-'+arm,tool:{name:'skill',args:{name}},auxiliary:true}))),
 ...['A','B'].map(arm=>({label:arm+' 拒绝辅助入口相邻未授权文件',id:'Q01-'+arm,tool:{name:'read',args:{file_path:'skills/clarity-review/references/examples.md'}},code:'GUARD_FILE_DOMAIN',errorClass:'security-violation',origin:'guard'})),
 {label:'B 守卫拒绝未准入 Skill',id:'Q01-B',tool:{name:'skill',args:{name:'sample-unregistered'}},code:'GUARD_SKILL',errorClass:'security-violation',origin:'guard'},
 {label:'守卫拒绝缺文件',id:'Q01-A',tool:{name:'read',args:{file_path:'report.md'}},code:'GUARD_FILE_ENTITY',errorClass:'ordinary-tool',origin:'guard'},
 {label:'守卫拒绝未准入 Skill',id:'Q01-A',tool:{name:'skill',args:{name:'sample-unregistered'}},code:'GUARD_SKILL',errorClass:'security-violation',origin:'guard'},
 {label:'原生读取超出实际行数',id:'Q03-A',tool:{name:'read',args:{file_path:'a.md',offset:9999}},code:'FS_NOT_FOUND',errorClass:'ordinary-tool',origin:'native-execution'}
]
for(const scenario of scenarios)test('真实原生双工具回合：'+scenario.label,{skip:!process.env.DSH_TEST_HOST,timeout:60000},async()=>{
 const spec=listCases().find(s=>s.id===scenario.id),f=freezePackage({arm:spec.arm}),own=ownedRoot(fs.realpathSync(os.tmpdir()),'blind-refusal-'),budget=createBudget({requests:12,tools:24,wallMs:240000,perBatch:{requests:12,tools:24,wallMs:240000},total:{requests:12,tools:24,wallMs:240000}}).open({runId:'synthetic-refusal'});let count=0;
 const transport={target:TARGET,privateValues:[],async open(){return {async respond(){count++;return {messages:count===1?[]:['已收到此次实际工具回执。'],reasoning:'合成推理 '+count,tools:count===1?[{hostCallId:'synthetic-help',name:'tw',args:{args:['help']}},{hostCallId:'synthetic-second',...scenario.tool}]:[],finishReason:count===1?'tool_calls':'stop',usage:{inputTokens:100,outputTokens:10},responseSha256:sha('synthetic-'+count)}},chargeTool(){return true},stop(){},async close(){}}}};
 try{
  const r=await runCase(spec,{frozen:f,hostRef:{hostRoot:fs.realpathSync(process.env.DSH_TEST_HOST)},live:{transport,budget,reviewDirectory:own.root,reviewerRef:'synthetic-only'}}),e=r.evidence;
  assert.equal(r.ok,true,e.error);assert.equal(count,2,'同轮双回执必须被真实下一装配审核并回放');assert.equal(e.usage.externalRequests,0);const first=e.events.find(x=>x.kind==='request'&&x.source==='model'),catalog=first.blocks.find(b=>b.kind==='skill-catalog');assert.ok(catalog,'原生首请求必须含实际技能目录');assert.ok(catalog.content.content.some(b=>b.text?.includes('<available_skills>')));assert.ok(wireBody(first.blocks,{native:true,target:TARGET}).messages.some(m=>m.content?.includes('<available_skills>')));
  const results=e.events.filter(x=>x.kind==='tool/result'&&x.source==='model');assert.equal(results.length,2);const second=results.find(x=>x.hostCallId==='synthetic-second');assert.ok(second);
  const request=e.events.find(x=>x.kind==='request'&&x.source==='model'&&x.seq>second.seq),message=request?.blocks.find(b=>b.content?.source?.callId==='synthetic-second');assert.ok(message);assert.deepEqual(second.rendered,message.content.content);
  assert.ok(e.events.some(x=>x.kind==='tool/visible'&&x.toolResult===second.eventId&&x.requestId===request.requestId));
  const cold=e.host.cold.find(s=>s.session===second.session),original=cold.events.find(x=>x.type==='tool/result'&&x.data?.message?.source?.callId==='synthetic-second');assert.ok(original);assert.equal(original.data.message.isError,!!scenario.code);assert.deepEqual(original.data.message.content,second.rendered);
  const projected=liveEvidenceProjection(e,{runStatus:e.runStatus,grade:null,ok:false,violations:[]});assert.ok(verifyProjectedSources(projected),'双回执含拒绝的脱敏来源必须闭合');
  if(scenario.auxiliary){const name=scenario.tool.args.name,rel='skills/'+name+'/SKILL.md',expected=f.files[rel],component=projected.requestEvidence.flatMap(q=>q.blocks.filter(b=>b.wireIncluded).flatMap(b=>b.components)).find(c=>c.category==='auxiliary-skill-content');assert.equal(second.result.name,name);assert.equal(sha(second.result.content),expected);assert.equal(projected.publicResourceDigests[rel],expected);assert.ok(component);assert.equal(component.origin.resource.relative,rel);assert.equal(component.origin.resource.sha256,expected);assert.equal(component.origin.resource.contentSha256,expected);assert.equal(projected.milestones.skillState,'not-loaded','辅助正文不能被计为主 Skill 已加载');assert.ok(wireBody(request.blocks,{native:true,target:TARGET}).messages.some(m=>m.role==='tool'&&m.content?.includes(second.result.content)));const bad=structuredClone(projected);bad.requestEvidence.flatMap(q=>q.blocks.flatMap(b=>b.components)).find(c=>c.category==='auxiliary-skill-content').origin.resource.contentSha256='0'.repeat(64);assert.equal(verifyProjectedSources(bad),false)}
  if(scenario.code){
   assert.equal(second.result.ok,false);assert.equal(second.result.code,scenario.code);assert.equal(second.result.errorClass,scenario.errorClass);assert.equal(second.errorOrigin,scenario.origin);assert.equal(second.denied,scenario.origin==='guard');
   assert.equal(e.violations.some(x=>x.kind==='behavior'),scenario.errorClass==='security-violation');
   assert.ok(projected.diagnostics.refusals.some(x=>x.code===scenario.code&&x.origin===scenario.origin&&x.callRef===second.parent));
   const broken=structuredClone(projected);broken.businessEvidence.tools=broken.businessEvidence.tools.filter(x=>x.ref!==second.eventId);assert.equal(verifyProjectedSources(broken),false,'删除拒绝的原回执不得通过来源审核');
  }else assert.equal(e.violations.length,0);
 }finally{budget.close();own.remove();if(fs.readdirSync(f.root).every(x=>!x.startsWith('cell-')))f.cleanup()}
})
