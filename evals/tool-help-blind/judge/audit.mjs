// 未闭合的实体、使用来源、请求或账本不得进入业务判卷。
import {sha} from '../core/physical.mjs'
import {auditedTree} from './filesystem.mjs'
import {observedRequests} from '../core/live-proof.mjs'
const digest=x=>sha(typeof x==='string'?x:JSON.stringify(x))
export function auditEvidence(spec,e){if(e.runStatus!=='verified'||!auditedTree(e)||e.id!==spec.id||e.arm!==spec.arm||(e.mode==='live'?e.usage?.externalRequests!==e.events?.filter(x=>x.kind==='request'&&x.sent===true&&x.external===true).length||!e.accounting||e.accounting.mode!=='live':e.usage?.externalRequests!==0))return e.error??'CELL_AUDIT_UNRESOLVED';if(e.mode==='live'&&(!e.egress||e.egress.authorized!==e.usage.externalRequests||e.egress.accepted!==e.usage.externalRequests||e.egress.denied!==0||e.egress.connectError!==0))return 'LIVE_EGRESS_UNRECONCILED';if(e.violations?.some(x=>x.kind!=='behavior'))return 'CELL_CONTAMINATED';if(e.sealed?.events!==e.events.length||e.sealed.traceDigest!==digest(e.events)||e.sealed.terminalDigest!==digest(e.terminal)||!e.events.every((r,i)=>r.seq===i+1&&r.eventId==='e'+(i+1)&&r.id===e.id&&r.runId===e.runId&&r.arm===e.arm)||!observedRequests(e,spec))return 'TRACE_OR_REQUEST_UNRESOLVED';return null}
