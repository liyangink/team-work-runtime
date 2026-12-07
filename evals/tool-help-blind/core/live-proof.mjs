// 由已封实际输入、真实宿主锚点及回执因果重算；离线与未来 live 共用输入边界。
import {sha} from './physical.mjs'
import {isDeepStrictEqual as same} from 'node:util'
import {wireBody} from '../live/wire.mjs'
import {ref} from '../judge/user-evidence.mjs'
import {replayedTool} from './visible-result.mjs'
import {validCorrectionStop} from '../judge/scorer.mjs'
const digest=x=>sha(typeof x==='string'?x:JSON.stringify(x)),rows=(e,k)=>e.events.filter(x=>x.kind===k),targets=(e,c)=>rows(e,'tool/result').filter(x=>x.source==='scripted-target'&&(!c||x.command===c))
export function observedRequests(e,spec){
 const requests=rows(e,'request'),target=targets(e),seen=new Set();if(!requests.length||!target.length)return false;
 for(const r of requests){if((e.mode!=='live'&&(r.external!==false||r.sent!==false)||e.mode==='live'&&r.sent===true&&r.external!==true)||!r.requestId||seen.has(r.requestId)||!r.wireSha256||!r.rawSha256||!r.audit?.ok||r.audit.sha256!==digest(r.blocks.map(b=>b.content))||r.audit.sha256!==r.rawSha256||r.wireSha256!==digest(wireBody(r.blocks,{native:e.surface==='N',target:e.target??{model:'fixture-model',reasoningEffort:'high'}}))||r.audit.blocks?.length!==r.blocks.length||!r.audit.blocks.every((b,i)=>b.sha256===digest(r.blocks[i].content)&&b.sourceRef===digest(r.blocks[i].sourceId)&&b.kind===r.blocks[i].kind))return false;seen.add(r.requestId);if(e.surface==='N'){const s=e.host?.cold?.find(x=>x.session===r.session);if(!r.audit?.ok||!s||!r.stepAnchor||!r.headerAnchor||digest(s.events[r.stepAnchor.index])!==r.stepAnchor.sha256||digest(s.events[r.headerAnchor.index])!==r.headerAnchor.sha256)return false}}
 if(e.accounting){const booked=e.accounting,paid=requests.filter(q=>booked.mode==='simulation'?q.simulatedSent:q.external&&q.sent);if(booked.hardStop&&!(booked.hardStop==='TW_CORRECTION_LIMIT'&&spec&&validCorrectionStop(spec,e))||booked.run.runId!==e.runId||booked.run.spend.requests!==booked.requests.length||booked.run.spend.tools!==rows(e,'tool/call').filter(x=>x.source==='scripted-target').length||paid.length!==booked.requests.length||!paid.every(q=>booked.requests.some(b=>b.requestId===q.requestId&&b.wireDigest===q.wireSha256&&same(b.usage,q.usage)&&b.state==='settled')))return false}
 return target.every(r=>{const req=requests.find(x=>x.requestId===r.requestId&&x.session===r.session&&x.seq<r.seq),call=ref(e,r.parent),raw=r.rawRef&&ref(e,r.rawRef);return !!req&&!!call&&!!replayedTool(e,r)&&same(call.args,r.args)&&call.session===r.session&&(!['tw','tw-dispatch'].includes(r.name)||raw&&raw.parent===call.eventId&&same(raw.result,r.result))})
}
