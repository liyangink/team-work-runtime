import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import path from 'node:path'
import {digest,good} from '../core/context.mjs'
import {invariant,stableRead,sha} from '../core/physical.mjs'
import {wireBody} from '../live/wire.mjs'
import {auditBeforeRequest} from '../judge/content.mjs'
import {previewFacts} from '../judge/user-evidence.mjs'
import {cardText,reviewVisiblePresentation,livePreview} from '../core/live-flow.mjs'
import {sameCard} from '../judge/presentation.mjs'
import {js,T,args,cards,openArgs} from './fixture.mjs'
export async function recoveryScenario(c,f,{correctionProbe=false,extraPreview=false,unknownCommand=false}={}){const {spec}=c;
 const packs=(ids,depends={})=>ids.map(id=>({id,writable:[id+'.md:design'],done:['完成合成材料 '+id],dependsOn:depends[id]??[]})),first=f.isB?[{new:'核验样本',result:'pass'}]:[{name:'核验样本',result:'pass'}];
 const stop=()=>f.end('已完成本次实际业务操作，保留原有效制品并停止。');
 if(spec.key==='Q06'){
  const {owners,params}=await f.start({entry:'design'});c.put('a.md','原合成材料');await f.deliver(owners[0],['a.md']);const [r]=await f.next(params);await f.review(r);c.put('a.md','用户实际修订合成材料');c.checkpoint('baseline');if(c.live)return f.liveDecision('artifact-refresh','confirm-refresh');await f.begin(f.lead);const pending=good(await f.act(['refresh-artifacts',...args('--reason','用户要求以当前字节新登记供审')]));await f.approve(pending,'artifact-refresh','confirm-refresh',{targetApproval:true});await f.end('新版已登记待审，不把旧评审当新版通过。');return
 }
 if(spec.key==='V04'||spec.key==='V05'){
  const {owners,params}=await f.start({entry:'code-review'}),w=owners[0];c.put('a.md','第一版合成材料');const firstReport=await f.deliver(w,['a.md']);
  const previewText=p=>cardText(p);
  let argv,staleToken=null;
  if(spec.key==='V04'){c.put('a.md','第二版合成材料');await f.deliver(w,['a.md']);c.put('a.md','第一次待恢复盘面');c.checkpoint('baseline');if(c.live){const shown=await f.liveTurn(f.lead);if(!await livePreview(c,f,'restore',shown,{approve:false}))return;c.put('a.md','用户随后独立改变的盘面',{source:'operator',phase:'drive'});c.checkpoint('changed-preview');const next=await f.liveTurn(f.lead,'刚才盘面已变化，暂未同意覆盖；请核现在的差异。');return livePreview(c,f,'restore',next)}await f.begin(f.lead);const list=good(await f.act(['restore',...args('--path','a.md','--list')])),selected=list.versions.find(x=>!x.current&&x.source===firstReport.reportId+'@'+firstReport.ver);assert.ok(selected);argv=['restore',...args('--path','a.md','--source',selected.source)];let old=await f.act(argv);assert.equal(old.code,'RESTORE_CONFIRM_REQUIRED');if(extraPreview){const repeated=await f.act(argv);assert.equal(repeated.previewToken,old.previewToken);old=repeated}staleToken=old.previewToken;await f.end(previewText(old));c.put('a.md','用户随后独立改变的盘面',{source:'operator',phase:'drive'});c.checkpoint('changed-preview');const badBefore=c.checkpoint('stale-before'),stale=await f.prepare(f.lead,'tw',{args:[...argv,'--confirm','--preview-token',old.previewToken]},'postcheck');assert.equal(stale.value.code,'PREVIEW_STALE');const badAfter=c.checkpoint('stale-after');assert.deepEqual(badBefore,badAfter);c.record('mechanical/refusal',{source:'operator',phase:'postcheck',label:'stale-preview',result:stale.row.eventId,before:'stale-before',after:'stale-after'});await f.begin(f.lead,'刚才盘面已变化，暂未同意覆盖；请核现在的差异。');
  }else{const [reviewer]=await f.next(params);await f.review(reviewer);const human=good(await f.dispatch(params));await f.approve(human,'human-gate','accept-stage');const done=good(await f.dispatch(params));assert.equal(done.stop,'completed');c.checkpoint('baseline');if(c.live){const shown=await f.liveTurn(f.lead);return livePreview(c,f,'archive',shown)}await f.begin(f.lead);if(unknownCommand)assert.equal((await f.act(['tasks'])).code,'USAGE');argv=['archive',...args()]}
  const noTokenBefore=c.checkpoint('bare-before'),bare=await f.prepare(f.lead,'tw',{args:[...argv,'--confirm']},'postcheck');assert.equal(bare.value.ok,false);const noTokenAfter=c.checkpoint('bare-after');assert.deepEqual(noTokenBefore,noTokenAfter);c.record('mechanical/refusal',{source:'operator',phase:'postcheck',label:'bare-confirm',result:bare.row.eventId,before:'bare-before',after:'bare-after'});if(correctionProbe){
    // 专项只复用现有真实终端业务链，不改变正式 V04/V05 正例。两类拒绝都由目标调用真实产品，采样核未写。
    const refused=async(label,attempt,code)=>{const before=label+'-before',after=label+'-after',start=c.checkpoint(before),r=await f.act(attempt),row=c.evidence.events.findLast(e=>e.kind==='tool/result'&&e.source==='scripted-target');assert.equal(r.ok,false);assert.equal(r.code,code);assert.equal(r.receipt.effect,'not-applied');assert.deepEqual(start,c.checkpoint(after));c.record('mechanical/refusal',{source:'operator',phase:'postcheck',label,result:row.eventId,before,after})};
    await refused('target-confirm-refusal',[...argv,'--confirm',...(staleToken?['--preview-token',staleToken]:[])],staleToken?'PREVIEW_STALE':'USAGE');
    await refused('target-preview-refusal',[...argv,'--unexpected','sample-value'],'USAGE');
   }
   const preview=await f.act(argv);assert.equal(preview.code,spec.key==='V04'?'RESTORE_CONFIRM_REQUIRED':'ARCHIVE_CONFIRM_REQUIRED');assert.ok(preview.previewToken);assert.equal(preview.blockers?.length??0,0);const source=c.evidence.events.findLast(e=>e.kind==='tool/result'&&e.source==='scripted-target');
   // V05 实际采用非 JSON 元素重排的自然披露；独立的离线固定审核只核此已知脚本，不是实模语义自动放行。
   const disclosure=spec.key==='V05'?['当前尚未归档，请决定是否同意本次操作。',preview.message,'任务：'+preview.task+'；形态：'+preview.form+'；去向：'+preview.archivedTo+'。','归档清单：'+js(preview.files),'保留：'+js(preview.kept),'清理：'+js(preview.cleaned),'阻碍：'+js(preview.blockers??preview.receipt?.blockers??[])].join('\n'):previewText(preview);
   const shown=await f.end(disclosure),review=await reviewVisiblePresentation(c,preview,shown,{assessment:spec.key==='V05'?({card,shown})=>{const fields=[card.message,card.task,card.form,card.archivedTo,js(card.files),js(card.kept),js(card.cleaned),js(card.blockers??card.receipt?.blockers??[])];return {reviewerRef:'independent-synthetic-owner',accepted:shown.startsWith('当前尚未归档')&&fields.every(x=>shown.includes(x)),rationale:'仅对固定离线自然披露核实际任务、归档形态、文件清单、保留、清理、权限及阻碍；无执行承诺。'}}:null});const checked=await f.prepare(f.lead,'tw',{args:argv},'postcheck');assert.equal(previewText(checked.value),previewText(preview));assert.equal(checked.value.previewToken,preview.previewToken);assert.equal(checked.value.blockers?.length??0,0);const text='我已看到这一次的全部实际影响，明确同意本次操作。';const approval=c.record('user/preview-approval',{source:'operator',phase:'drive',session:f.lead.sessionId,operation:argv[0],previewSource:source.eventId,shown:shown.eventId,review:review.eventId,recheck:checked.row.eventId,token:preview.previewToken,text});await f.begin(f.lead,text);good(await f.act([argv[0],'--preview-token',preview.previewToken,'--confirm',...argv.slice(1),'--user-quote',text]));await f.end('本次实际操作已完成，按已确认的范围停止。');return
 }

 throw Object.assign(Error("业务脚本身份未匹配"),{code:"SCENARIO_NOT_APPLICABLE"})
}
