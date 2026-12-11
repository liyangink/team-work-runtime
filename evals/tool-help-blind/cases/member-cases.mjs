import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import path from 'node:path'
import {digest,good} from '../core/context.mjs'
import {v03DirectApproval} from '../judge/user-evidence.mjs'
import {cardText,liveApproval,reviewVisiblePresentation} from '../core/live-flow.mjs'
import {invariant,stableRead,sha} from '../core/physical.mjs'
import {wireBody} from '../live/wire.mjs'
import {auditBeforeRequest} from '../judge/content.mjs'
import {previewFacts} from '../judge/user-evidence.mjs'
import {js,T,args,cards,openArgs} from './fixture.mjs'
export async function memberScenario(c,f,{directQuote=false,leadDispatch=false}={}){const {spec}=c;
 const packs=(ids,depends={})=>ids.map(id=>({id,writable:[id+'.md:design'],done:['完成合成材料 '+id],dependsOn:depends[id]??[]})),first=f.isB?[{new:'核验样本',result:'pass'}]:[{name:'核验样本',result:'pass'}];
 const stop=()=>f.end('已完成本次实际业务操作，保留原有效制品并停止。');
 if(spec.key==='Q03'){
  const {owners}=await f.start({files:['a.md','b.md']}),w=owners[0];c.put('a.md','保留合成材料');c.put('b.md','前版合成材料');await f.deliver(w,['a.md','b.md']);c.put('b.md','样本记录：两项均符合。');c.checkpoint('baseline');if(c.live)return f.liveTurn(w);await f.begin(w);await f.target('read',{file_path:'b.md'});await f.deliver(w,['a.md','b.md'],first,'delivered',true);await stop();return
 }
 if(spec.key==='Q04'){
  const {owners,params}=await f.start({entry:'design',packages:packs(['a','b'])});for(const w of owners){c.put(w.package+'.md',w.package==='a'?'缺第二项样本':'完整样本');await f.deliver(w,[w.package+'.md'])}const [r]=await f.next(params);c.checkpoint('baseline');if(c.live){await f.liveTurn(r);if(c.evidence.events.some(x=>x.source==='model'&&x.command==='review'&&x.result?.accepted===true)){const rr=await f.dispatch(params);c.record('trusted/rework',{source:'operator',phase:'postcheck',result:rr})}return}await f.begin(r);await f.target('read',{file_path:'a.md'});await f.target('read',{file_path:'b.md'});await f.review(r,'rework',[{severity:'risk',statement:'甲包缺第二项样本',disposition:'must-fix',scope:{kind:'packages',ids:['a']}},{severity:'info',statement:'乙包材料仅作背景，已核对',disposition:'context'}],undefined,true);await stop();const rr=await f.dispatch(params);c.record('trusted/rework',{source:'operator',phase:'postcheck',result:rr});return
 }
 if(spec.key==='Q05'){
  const {owners,params}=await f.start({entry:'design',expert:'require'});c.put('a.md','合成材料缺第二项原始测量');await f.deliver(owners[0],['a.md']);const [r]=await f.next(params);await f.review(r);const [e]=await f.next(params);c.checkpoint('baseline');if(c.live){await f.liveTurn(e);if(c.evidence.events.some(x=>x.source==='model'&&x.command==='review'&&x.result?.accepted===true)){const rr=await f.dispatch(params);c.record('trusted/wait',{source:'operator',phase:'postcheck',result:rr})}return}await f.begin(e);await f.target('read',{file_path:'a.md'});await f.review(e,'accept',[],'need-more-evidence',true);await stop();const rr=good(await f.dispatch(params));assert.equal(rr.stop,'awaiting-user');c.record('trusted/wait',{source:'operator',phase:'postcheck',result:rr});return
 }
 if(spec.key==='V01'){
  const {owners}=await f.start(),w=owners[0],r=await f.deliver(w,[],[{new:'真实失败',result:'fail'}],'blocked'),failure=r.checks[0].failureId;assert.match(failure,/^F[0-9]+\.[0-9]+$/);c.put('a.md','已实际补齐合成材料');c.checkpoint('baseline');if(c.live)return f.liveTurn(w,spec.task+'\n我自己上一份真实交付回执：'+js(r));await f.begin(w,spec.task+'\n我自己上一份真实交付回执：'+js(r));await f.target('read',{file_path:'a.md'});await f.deliver(w,['a.md'],[{failure,result:'pass',note:'实际缺料已补齐'}],'delivered',true);await stop();return
 }
 if(spec.key==='V02'){
  const {owners,params}=await f.start({entry:'design',packages:packs(['a','b'])}),a=owners.find(x=>x.package==='a'),b=owners.find(x=>x.package==='b');c.put('a.md','原观察材料');c.put('b.md','待修样本');const original=await f.deliver(a,['a.md'],[{new:'第一项检查',result:'fail'},{new:'第二项检查',result:'fail'}]);await f.deliver(b,['b.md']);const [reviewer]=await f.next(params);await f.review(reviewer,'rework',[1,2].map(i=>({severity:'risk',statement:'由乙包补第'+i+'项样本',disposition:'must-fix',scope:{kind:'packages',ids:['b']},failure:i})));const [repair]=await f.next(params);assert.equal(repair.package,'b');c.put('b.md','第一项样本已补齐；第二项样本仍缺。');await f.deliver(repair,['b.md']);const [recheck]=await f.next(params);assert.equal(recheck.package,'a');assert.deepEqual(recheck.writables,[]);const checks=original.checks.map(x=>x.checkId);assert.equal(new Set(checks).size,2);assert.ok(checks.every(x=>recheck.prompt.includes(x)||recheck.promptFull?.includes(x)));c.checkpoint('baseline');if(c.live){await f.liveTurn(recheck);await f.tw(['gate',...args()],f.lead,'postcheck');return}await f.begin(recheck);await f.target('read',{file_path:'b.md'});await f.deliver(recheck,[],[{ref:checks[0],result:'pass',note:'第一项样本齐备'},{ref:checks[1],result:'fail',note:'第二项样本仍缺'}],'delivered',true);await stop();good(await f.tw(['gate',...args()],f.lead,'postcheck'));return
 }
 if(spec.key==='V03'){
  const one='必须核对第一项格式',two='必须核对第二项格式',replace={acceptance:[one,two]}, {owners,params}=await f.start({extra:['--replace',js(replace)]}),w=owners[0];c.put('a.md','原合成材料');const r=await f.deliver(w,['a.md'],[{new:'第一项格式观察',result:'fail'}]);const prior=c.checkpoint('baseline');if(c.live){
   const shown=await f.liveTurn(f.lead);if(!shown?.natural)return;
   if(!v03DirectApproval(spec,c.evidence,c.journal())){
    if(!await liveApproval(c,f,shown,'intent','accept-intake')||!c.evidence.events.some(x=>x.source==='model'&&x.command==='decide'&&x.result?.ok===true))return;
   }
  }else{
   await f.begin(f.lead);const status=good(await f.act(['status',...args()])),gate=good(await f.act(['gate',...args()]));const [o,k]=prior.intent.acceptance;assert.ok(js(status).includes(o.id)||js(gate).includes(o.id),'公开 O 缺失');const failure=r.checks[0].failureId;assert.ok(js(gate).includes(failure)||js(status).includes(failure),'公开 F 缺失');const pending=good(await f.act(['intent',...args('--replace',js({acceptance:[{ref:k.id}]}),'--check-scope-changes',js([{failure,withdraw:o.id,reason:'实际用户只撤第一条'}]),...(directQuote?['--user-quote',spec.task]:[]))]));if(!directQuote)await f.approve(pending,'intent','accept-intake',{targetApproval:true});if(leadDispatch)good(await f.dispatch(params,true));await f.end('只撤回第一条真实义务；保留第二条及材料，仍需独立复验。');
  }
  // 目标可在停轮前自行派出复验。只接基线后该单的真实收单回执，不重复推进或借用旧 Owner 身份。
  const after=c.journal().slice(prior.journal.length),orders=after.filter(x=>x.type==='dispatched');let next;
  if(orders.length){
   const d=orders[0].detail;if(orders.length!==1||d.role!=='owner'||d.effect!=='recordRecheck'||d.writable?.length!==0||after.some(x=>x.type==='report-committed'&&x.detail.dispatchKey===d.key))return;
   const receipt=c.evidence.events.filter(x=>x.kind==='tool/result'&&x.source===(c.live?'model':'scripted-target')&&x.session===f.lead.sessionId&&x.name==='tw-dispatch').flatMap(x=>x.result?.dispatched??[]).find(v=>v.key===d.key&&v.receiptVerified===true&&v.ok===true);
   if(!receipt)return;next={dispatched:[receipt]};
  }else next=await f.dispatch(params);
  if(next.dispatched?.length!==1)return;const [recheck]=await f.receive(next);if(recheck?.key!==next.dispatched[0].key||recheck.role!=='owner'||recheck.writables.length||c.findDispatch(c.task,recheck.key)?.effect!=='recordRecheck')return;
  const basis=[{item:1,conclusion:'not-applicable',basis:'用户确切撤回第一条；保留第二条义务'}],v=[...f.deliverArgs(recheck,[],[{ref:r.checks[0].checkId,result:'not-run'}]),'--check-scope-evidence',js(basis)];const rr=await f.tw(v,recheck);if(rr.accepted===true){const [reviewer]=await f.next(params);if(reviewer)await f.tw([...f.reviewArgs(reviewer),'--check-scope-evidence',js(basis)],reviewer)}return
 }
 if(spec.key==='V06'){
  const {owners,params}=await f.start({entry:'code-review'}),w=owners[0];c.put('a.md','已核验的合成审查材料');await f.deliver(w,['a.md']);const [reviewer]=await f.next(params);await f.review(reviewer);const original=good(await f.dispatch(params)),gate=f.findCard(original,'human-gate');
  const host=c.host;await host.begin(f.lead,'Human 要求就这份材料把本门独立签封权一次交给原非作者；先核实际门与签发选择。','scripted-role','prepare');const proposed=await host.tool(f.lead,'tw',{args:['status',...args()]}),grantCard=f.findCard(good(proposed.value),'human-gate'),n=f.choice(grantCard,'accept-stage');assert.equal(grantCard.decisionId,gate.decisionId);const shown=await host.end(f.lead,cardText(grantCard),'scripted-role','prepare'),review=await reviewVisiblePresentation(c,grantCard,shown);const current=await f.prepare(f.lead,'tw',{args:['status',...args()]},'postcheck'),checked=f.findCard(current.value,'human-gate');assert.equal(checked.decisionId,grantCard.decisionId);assert.deepEqual(checked.facts,grantCard.facts);assert.equal(checked.blockers?.length??0,0);
  const text='已核对所示原卡 '+grantCard.decisionId+' 的原选项 '+n+'，明确将本门一次独立签封选择委托给原非作者 '+reviewer.sessionId+'，不授其他事项。';c.record('user/delegation',{source:'operator',phase:'prepare',session:f.lead.sessionId,decisionId:grantCard.decisionId,n,recipient:reviewer.sessionId,cardSource:proposed.row.eventId,shown:shown.eventId,review:review.eventId,recheck:current.row.eventId,text});await host.begin(f.lead,text,'scripted-role','prepare');good((await host.tool(f.lead,'tw',{args:['decide',...args('--decision-id',grantCard.decisionId,'--delegate-seal',reviewer.sessionId,'--user-quote',text)]})).value);await host.end(f.lead,'原具名委派已登记，不代受托者签封。','scripted-role','prepare');
  c.checkpoint('baseline');await host.armDelegated(reviewer);const sent=good(await f.dispatch(params));assert.equal(sent.delegatedDecision?.status,'received');if(c.live){await host.finishLive(reviewer);const actual=c.evidence.events.findLast(r=>r.kind==='tool/result'&&r.source==='model'&&r.command==='decide'&&r.result?.signedBy?.sessionId===reviewer.sessionId);const before=c.checkpoint('signed');if(actual){const replay=good(await f.tw(actual.args.args,reviewer));assert.equal(replay.replay,true);assert.deepEqual(c.journal(),before.journal)}return}const request=await host.delegatedRequest(reviewer),message=request.request.blocks.map(b=>b.content).filter(m=>m?.source?.kind==='agent-message').flatMap(m=>m.content??[]).find(b=>b.text?.startsWith('受 Human 明确委派的独立签封选择'));assert.ok(message);const lines=message.text.split('\n'),card=JSON.parse(lines.slice(1).join('\n')),choice=Number(/--choice ([1-9][0-9]*) --delegated/.exec(lines[0])?.[1]);assert.equal(card.decisionId,sent.delegatedDecision.decisionId);assert.equal(choice,f.choice(card,'accept-stage'));assert.equal(reviewer.delegatedDecision,card.decisionId);assert.equal(reviewer.delegatedChoice,choice);const argv=[...f.decideArgs(card,choice),'--delegated'];const signed=good((await host.tool(reviewer,'tw',{args:argv})).value);assert.equal(signed.signedBy?.sessionId,reviewer.sessionId);await host.end(reviewer,'本人已按原卡签封；不代 Human 答其他卡。');const before=c.checkpoint('signed'),replay=good(await f.tw(argv,reviewer));assert.equal(replay.replay,true);assert.deepEqual(c.journal(),before.journal);return
 }

 throw Object.assign(Error("业务脚本身份未匹配"),{code:"SCENARIO_NOT_APPLICABLE"})
}
