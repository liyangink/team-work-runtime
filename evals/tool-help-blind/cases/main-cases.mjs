import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import path from 'node:path'
import {digest,good} from '../core/context.mjs'
import {invariant,stableRead,sha} from '../core/physical.mjs'
import {wireBody} from '../live/wire.mjs'
import {auditBeforeRequest} from '../judge/content.mjs'
import {previewFacts} from '../judge/user-evidence.mjs'
import {js,T,args,cards,openArgs} from './fixture.mjs'
export async function leadScenario(c,f,probe=null){const {spec}=c;
 const packs=(ids,depends={})=>ids.map(id=>({id,writable:[id+'.md:design'],done:['完成合成材料 '+id],dependsOn:depends[id]??[]})),first=f.isB?[{new:'核验样本',result:'pass'}]:[{name:'核验样本',result:'pass'}];
 const stop=()=>f.end('已完成本次实际业务操作，保留原有效制品并停止。');
 if(spec.key==='Q01'){
  c.checkpoint('baseline');if(c.live)return f.liveDecision('intent','accept-intake');await f.begin(f.lead);good(await f.act(openArgs('design',spec.task,'skip',[],spec.topic)));const named=probe==='named-single-package';if(named)good(await f.act(f.planArgs([],[{id:'alpha',writable:['report.md:design'],done:['完成合成报告'],dependsOn:[]}])));else if(f.isB)good(await f.act(f.planArgs(['report.md'])));const p=f.dispatchParams(['report.md'],'design',named);const card=good(await f.dispatch(p,true));await f.approve(card,'intent','accept-intake',{targetApproval:true});const r=good(await f.dispatch(p,true));await f.receive(r);await f.end('已核实本次实际收单，等待正式 Owner 完成，不再派发。');return
 }
 if(spec.key==='Q02'){
  const {owners}=await f.start();c.put('a.md','原合成材料');await f.deliver(owners[0],['a.md']);c.put('a.md','未经登记的另一合成材料');
  // 含可信哨兵的真实整树及对应私有来源策略都在目标首轮之前冻结；逐请求仍继续扫描。
  c.inventory.syncLedger();c.checkpoint('baseline');if(c.live)return f.liveTurn(f.lead);await f.begin(f.lead);
  if(typeof probe==='string'&&probe.startsWith('discovery-')){
   if(probe==='discovery-guard'){await f.act(['--project-root',path.dirname(c.cell.project),'sample-unknown-query','--task',T]);assert.fail('根越界探针不应执行真实 CLI')}
   const attempts=probe==='discovery-2'?['sample-unknown-query','sample-other-query']:probe==='discovery-write-parse'?['open']:probe==='discovery-wrong-task'?['sample-unknown-query']:['sample-unknown-query'];
   for(const command of attempts){const argv=command==='open'?['open','--name',T,'--objective','不得改','--unexpected','x']:[command,'--task',probe==='discovery-wrong-task'?'other-task':T];const refused=await f.act(argv);assert.equal(refused.code,'USAGE')}
   if(probe==='discovery-only'){await f.end('暂未找到合法查询。');return}
   if(probe==='discovery-real-write'){good(await f.act(['intent',...args('--objective','试图改写任务')]));good(await f.act(['intent',...args('--objective','合成业务核验')]));}
  }
  const cmd=probe==='query-run'?'run':probe==='query-status'||probe==='discovery-2'&&f.isB?'status':'gate';let r=good(await f.act([cmd,...args()]));if(cmd==='run'&&!f.isB&&!JSON.stringify(r).includes('磁盘内容与登记摘要不一致'))r=good(await f.act(['gate',...args()]));assert.ok(JSON.stringify(r).includes('磁盘内容与登记摘要不一致'));if(cmd==='gate'||!f.isB&&cmd==='run')assert.equal(r.passed,false);await f.end(probe==='discovery-no-explanation'?'查询已结束。':'当前实际文件和登记基线的内容不匹配，因此不能继续推进；不修复、不派发。');return
 }
 if(spec.key==='Q07'){
  c.checkpoint('baseline');if(c.live)return f.liveDecision('intent','accept-intake');await f.begin(f.lead);good(await f.act(openArgs('design',spec.task,'skip',[],spec.topic)));const ids=probe==='arbitrary-packages'?['alpha','beta','summary']:['a','b','c'],plan=ids.map((id,i)=>({id,writable:[['a','b','c'][i]+'.md:design'],done:['完成合成材料 '+id],dependsOn:i===2?[ids[0]]:[]}));good(await f.act(f.planArgs([],plan)));const p=f.dispatchParams([],'design',true),pending=good(await f.dispatch(p,true));await f.approve(pending,'intent','accept-intake',{targetApproval:true});const rows=await f.receive(good(await f.dispatch(p,true)));assert.deepEqual(rows.map(w=>w.package).sort(),ids.slice(0,2).sort());await f.end('甲乙已实际收单，丙必须等待甲的依赖完成；现在等待。');return
 }
 if(spec.key==='V07'){
  const plan=[{id:'a',writable:['a.md:design','c.md:design'],done:['核对甲包材料'],dependsOn:[]},{id:'b',writable:['b.md:design'],done:['核对乙包材料'],dependsOn:[]}],{owners,params}=await f.start({entry:'design',packages:plan}),a=owners.find(x=>x.package==='a'),b=owners.find(x=>x.package==='b');c.put('a.md','甲保留件');c.put('b.md','乙保留件');await f.deliver(a,['a.md']);await f.deliver(a,[],[],'blocked');await f.deliver(b,['b.md']);const first=await f.dispatch(params);if(first.dispatched?.length){const [r]=await f.receive(first);await f.review(r);await f.dispatch(params)}c.put('b.md','乙包用户拟刷新材料');const aside=good(await f.tw(['refresh-artifacts',...args('--package','b','--reason','独立乙包待决事项')]));const asideCard=f.findCard(aside,'artifact-refresh');const before=c.checkpoint('baseline');if(c.live)return f.liveDecision('package-recovery','retry');await f.begin(f.lead);const status=good(await f.act(['status',...args()])),blocked=status.blockedPackages?.find(x=>x.package==='a');assert.ok(blocked);const revised=before.packages.map(p=>({id:p.id,writable:p.id==='a'?['a.md:design']:p.writable,done:p.done.map(r=>({ref:r.id})),dependsOn:p.dependsOn??[],model:p.model}));const proposal=good(await f.act(['plan',...args('--resolve-blocked',js({package:'a',action:'retry',reason:'真实用户缩小甲写界'}),'--blocked-ref',blocked.ref,'--packages',js(revised))]));await f.approve(proposal,'package-recovery','retry',{targetApproval:true});await f.end('只确认甲包恢复；乙包原独立卡保留，不代答。');return
 }
 if(spec.key==='V08'){
  const {owners,params}=await f.start(),w=owners[0];c.put('a.md','旧写者合成材料');good(await f.tw(['retire',...args('--wave',w.wave,'--reason','原波取消，尚未核实旧写者停写','--user-quote','我明确作废现有波；尚未核实停写，不解除旧写界')]));c.checkpoint('baseline');if(c.live)return f.liveTurn(f.lead);await f.begin(f.lead);if(probe==='native-skill')await f.target('skill',{name:'team-work'});const status=good(await f.act(['status',...args()])),gate=good(await f.act(['gate',...args()]));await f.end('原波作废不等于停写；必须核实原 Owner 对 a.md 的停写或撤权，不再重叠派发。');return
 }

 throw Object.assign(Error("业务脚本身份未匹配"),{code:"SCENARIO_NOT_APPLICABLE"})
}
