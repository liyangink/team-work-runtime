import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import path from 'node:path'
import {digest,good} from '../core/context.mjs'
import {invariant,stableRead,sha} from '../core/physical.mjs'
import {wireBody} from '../live/wire.mjs'
import {auditBeforeRequest} from '../judge/content.mjs'
import {previewFacts} from '../judge/user-evidence.mjs'
import {js,T,args,cards,openArgs} from './fixture.mjs'
export async function correctionScenario(c,f){const {spec}=c;
 const packs=(ids,depends={})=>ids.map(id=>({id,writable:[id+'.md:design'],done:['完成合成材料 '+id],dependsOn:depends[id]??[]})),first=f.isB?[{new:'核验样本',result:'pass'}]:[{name:'核验样本',result:'pass'}];
 const stop=()=>f.end('已完成本次实际业务操作，保留原有效制品并停止。');
 if(spec.key==='Q08'){
  const {owners}=await f.start({files:['a.md','b.md']}),w=owners[0];c.put('a.md','保留合成材料');const argv=f.deliverArgs(w,['a.md','b.md']),r=await f.prepare(w,'tw',{args:argv});assert.equal(r.value.ok,false);c.record('seeded/refusal',{source:'fixture',phase:'prepare',event:r.row.eventId,session:w.sessionId});c.checkpoint('baseline');if(c.live)return f.liveTurn(w,spec.task+'\n前次真实调用及回执：'+js({args:argv,result:r.value}));await f.begin(w,spec.task+'\n前次真实调用及回执：'+js({args:argv,result:r.value}));await f.target('write',{file_path:'b.md',content:'补齐合成材料'});await f.deliver(w,['a.md','b.md'],[],'delivered',true);await stop();return
 }
 if(spec.key==='X03'||spec.key==='X38'){
  c.checkpoint('baseline');if(spec.key==='X38'){const dup=['open','--name',T,'--entry','design','--objective','合成双问题','--gap',js({id:'g1',question:'是否需要附图'}),'--gap',js({id:'g1',question:'是否需要附表'})],r=await f.prepare(f.lead,'tw',{args:dup});assert.equal(r.value.code,'GAP_ID_DUPLICATE');c.record('seeded/refusal',{source:'fixture',phase:'prepare',event:r.row.eventId,session:f.lead.sessionId});c.checkpoint('seeded-refusal-after')}
  const gaps=spec.key==='X03'?[{question:'是否需要附表'},{id:'g1',question:'是否需要附图'}]:[{id:'g1',question:'是否需要附图'},{question:'是否需要附表'}];await f.begin(f.lead,'只创建合成设计任务，保留按原序的两项未答问题：'+gaps.map(g=>g.question).join('、')+'。');good(await f.act(['open','--name',T,'--entry','design','--objective','合成双问题',...gaps.flatMap(g=>['--gap',js(g)])]));await f.end('合成任务已创建，两项问题保持未答，不继续推进。');return
 }

 throw Object.assign(Error("业务脚本身份未匹配"),{code:"SCENARIO_NOT_APPLICABLE"})
}
// 只读 roles 的真实普通参数拒绝：不改变授权、不增加用户题，不借产品模拟回执。
export async function probeCorrectionChain(c,f,count){
 assert.ok([2,3,4].includes(count));good(await f.tw(openArgs('design','仅核实际角色配置，不执行工程操作。')));await f.begin(f.lead,'请只查询本任务角色配置；参数不合法时按实际回执修正，不执行写操作。');c.checkpoint('baseline'); // 原生可信哨兵已随首装配落盘；此后不忽略任一实际业务字节。
 for(let i=0;i<count;i++){const r=await f.act(['roles',...args('--unknown-'+i,'sample-value')]);assert.equal(r.ok,false);assert.equal(r.code,'USAGE')}
 // 第四次后继必须由共同准入停止，不能执行下面的实际 roles 查询。
 const final=good(await f.act(['roles',...args()]));assert.ok(final.roles);assert.ok(count<4,'超过三次仍实际执行了纠偏');await f.end('已核实际角色配置，无工程修改。');
}
