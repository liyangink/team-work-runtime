import test from 'node:test'
import assert from 'node:assert/strict'
import {collectEvents} from '../scripts/test-events.mjs'
import {layers,select,evaluateGroups,governance,groupCases} from '../scripts/test-plan.mjs'
const file='tests/example.test.mjs',root='/fixture',event=(type,name,nesting=0,line=2,extra={})=>({type,data:{file:root+'/'+file,name,nesting,line,column:1,...extra}})
const count=(n,overrides={})=>({tests:n,passed:n,failed:0,skipped:0,cancelled:0,todo:0,...overrides})
const summary=(n,overrides={},success=true)=>[{type:'test:summary',data:{file:root+'/'+file,counts:count(n,overrides),duration_ms:1,success}},{type:'test:summary',data:{counts:count(n,overrides),duration_ms:1,success}}]
const begin=(name,nesting,line)=>['test:enqueue','test:dequeue','test:start'].map(type=>event(type,name,nesting,line))
const finish=(name,nesting,line,extra={})=>event('test:pass',name,nesting,line,{details:{duration_ms:1},...extra})
function good(){return [...begin('甲',0,2),...begin('同名',1,3),finish('同名',1,3),finish('甲',0,2),...begin('乙',0,8),...begin('同名',1,9),finish('同名',1,9),finish('乙',0,8),...summary(4)]}
test('同名子项按实际父子栈关联，根与文件 summary 只计一次',()=>{
 const result=collectEvents(root,[file],good(),0);assert.equal(result.ok,true);assert.equal(result.counts.tests,4);assert.deepEqual(result.events.filter(e=>e.nesting===1).map(e=>e.path),[['甲','同名'],['乙','同名']])
})
test('丢失、串换、重复、skip/todo、进程非零或缺 summary 一律不签通过',()=>{
 for(const change of [rows=>rows.splice(4,1),rows=>rows[5].data.name='别的父项',rows=>rows[4].data.file=root+'/tests/unselected.test.mjs',rows=>rows[6].data.skip='实跳过',rows=>rows[6].data.todo='实待办',rows=>rows.splice(-1),rows=>rows.push(rows.at(-1)),rows=>rows[4].data.nesting=0]){
  const rows=good();change(rows);assert.equal(collectEvents(root,[file],rows,0).ok,false)
 }
 assert.equal(collectEvents(root,[file],good(),1).ok,false);assert.equal(collectEvents(root,[file,'tests/missing.test.mjs'],good(),0).ok,false)
 const dup=[...begin('甲',0,2),finish('甲',0,2),...begin('甲',0,8),finish('甲',0,8),...summary(2)];assert.equal(collectEvents(root,[file],dup,0).ok,false)
})
test('选择计划互斥，发布不含评测，治理未选与已选失败不混淆',()=>{
 const all=Object.values(layers).flat();assert.equal(new Set(all).size,all.length);assert.deepEqual(select('release'),select('product'));assert.ok(!select('product').some(f=>f.startsWith('evals/')));assert.equal(select('evals').length,12);assert.equal(Object.keys(governance).length,10)
 const g='tests/tool-help-governance.test.mjs',proof={[g]:{ok:true}},event={...groupCases('G1')[0],status:'pass',line:1}
 const out=evaluateGroups([g],[event],proof);assert.equal(out.G1.state,'pass');assert.equal(out.G2.state,'unverified');assert.equal(evaluateGroups([g],[],proof).G1.state,'fail');assert.equal(evaluateGroups([g],[{...event,status:'skip'}],proof).G1.state,'fail');assert.equal(evaluateGroups([g],[event],{}).G1.state,'fail')
})
