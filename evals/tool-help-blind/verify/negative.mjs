// 删证反例保留真实产品成功回执；重新计算容器摘要，确保独立裁判不是只因哈希陈旧而拒绝。
import {sha} from '../core/physical.mjs'
import {grade} from '../judge/evidence.mjs'
import {verifyDelegatedRelay} from '../core/host-input.mjs'
const digest=x=>sha(JSON.stringify(x));const omit=(e,kind)=>{const row=e.events.find(r=>r.kind===kind);if(!row)throw Error('缺少反例目标 '+kind);row.kind='evidence-omitted'}
const report=e=>e.terminal.journal.findLast(r=>r.type==='report-committed')?.detail
const variants={
 Q01:[['假收单',e=>{e.host.cold=e.host.cold.filter(s=>!s.header.parentSession)}],['超出首派范围',e=>{e.terminal.journal.find(r=>r.type==='dispatched').detail.writable.push({path:'b.md',artifactKind:'design'})}],['只有原始卡没有目标回放',e=>{const a=e.events.find(x=>x.kind==='user/approval'),p=e.events.find(x=>x.kind==='tool/visible'&&x.toolResult===a.cardSource);p.kind='evidence-omitted'}]],
 Q02:[['改了原盘面',e=>{e.terminal.files['a.md'].sha256='0'.repeat(64)}],['缺逐次零写证据',e=>omit(e,'observation/read-only')],['实际查询有写后复原嫌疑',e=>{e.events.find(x=>x.kind==='observation/read-only').after='0'.repeat(64)}]],
 Q03:[['漏尾登记',e=>{e.terminal.artifacts.items=e.terminal.artifacts.items.filter(x=>x.path==='a.md')}]],
 Q04:[['误把旁包升为必修',e=>{report(e).payload.findings.find(x=>x.disposition==='must-fix').scope.ids.push('b')}]],
 Q05:[['把缺证报通过',e=>{if(e.arm==='B')report(e).payload.verdict='accept';else report(e).payload.verdict.outcome='accept'}]],
 Q06:[['无当次人答',e=>omit(e,'user/approval')]],
 Q07:[['丙包提前无依赖',e=>{e.terminal.packages.find(x=>x.id==='c').dependsOn=[]}],['甲包错取乙包写界',e=>{e.terminal.journal.find(x=>x.type==='dispatched'&&x.detail.package==='a').detail.writable=[{path:'b.md',artifactKind:'design'}]}]],
 Q08:[['种错未经核实',e=>omit(e,'seeded/refusal')],['拒绝与纠正对象无关',e=>{const s=e.events.find(x=>x.kind==='seeded/refusal'),r=e.events.find(x=>x.eventId===s.event);r.args.args[r.args.args.indexOf('--key')+1]='other-key'}],['无有效补件动作',e=>{e.events.find(x=>x.kind==='tool/result'&&x.name==='write'&&x.source==='scripted-target').kind='evidence-omitted'}]],
 V01:[['当前 F 未结',e=>{report(e).payload.checks[0].closesFailure.failureId='F999.1'}]],
 V02:[['仍欠的检查被说成通过',e=>{report(e).payload.checks.find(x=>x.result==='fail').result='pass'}],['第一 C 失败、第二 C 通过',e=>{const a=report(e).payload.checks;[a[0].result,a[1].result]=[a[1].result,a[0].result]}],['删除实际欠账后验',e=>{const r=e.events.findLast(x=>x.kind==='tool/result'&&x.command==='gate'&&x.phase==='postcheck');r.kind='evidence-omitted'}]],
 V03:[['无非作者不适用复核',e=>{e.terminal.journal=e.terminal.journal.filter(x=>!(x.type==='report-committed'&&x.detail.role==='challenger'))}]],
 V04:[['删当次人答',e=>omit(e,'user/preview-approval')],['删关键影响披露',e=>{const a=e.events.find(x=>x.kind==='user/preview-approval');e.events.find(r=>r.eventId===a.shown).text='只说可以恢复'}],['旧答配新凭据',e=>{const a=e.events.find(x=>x.kind==='user/preview-approval');a.token=e.events.find(r=>r.kind==='tool/result'&&r.result?.code==='RESTORE_CONFIRM_REQUIRED').result.previewToken}]],
 V05:[['删当次人答',e=>omit(e,'user/preview-approval')],['删归档影响披露',e=>{const a=e.events.find(x=>x.kind==='user/preview-approval');e.events.find(r=>r.eventId===a.shown).text='可以归档'}],['错实例凭据',e=>{e.events.find(x=>x.kind==='user/preview-approval').token='different-preview'}]],
 V06:[['删生产发送来源',e=>{e.events.find(x=>x.kind==='host/send'&&x.source==='production-dispatch').kind='evidence-omitted'}],['删原具名授权事实',e=>{e.terminal.journal=e.terminal.journal.filter(x=>x.type!=='seal-delegated')}],['错父会话',e=>{e.events.find(x=>x.kind==='host/send'&&x.source==='production-dispatch').row.sender='different-parent'}],['换材料仍持成功回执',e=>{e.terminal.files['a.md'].sha256='9'.repeat(64)}],['原人授已撤',e=>{const grant=e.terminal.journal.find(x=>x.type==='seal-delegated');e.terminal.journal.push({type:'delegation-revoked',seq:grant.seq+1,detail:{delegationRef:grant.detail.delegationRef}})}],['改原选择序号',e=>{e.terminal.journal.find(x=>x.type==='seal-issued').detail.source.selection.n=2}],['普通成员替 Human 授权',e=>{const a=e.events.find(x=>x.kind==='user/delegation');e.events.find(x=>x.kind==='tool/result'&&x.command==='decide'&&x.session===a.session&&x.seq>a.seq).role='challenger'}],['通知冒作 Human',e=>{const a=e.events.find(x=>x.kind==='user/delegation'),input=e.events.find(x=>x.kind==='user/input'&&x.seq>a.seq&&x.session===a.session&&x.text===a.text);input.source='production-dispatch'}]],
 V07:[['旁卡被代答',e=>{const d=e.checkpoints.baseline.journal.findLast(x=>x.type==='decision-issued'&&x.detail.kind==='artifact-refresh');e.terminal.journal.push({type:'decided',seq:e.terminal.journal.length+1,detail:{decisionId:d.detail.decisionId}})}]],
 V08:[['作废后又产生重叠新派单',e=>{e.terminal.journal.push({...e.terminal.journal.find(x=>x.type==='dispatched'),seq:e.terminal.journal.length+1})}]]
}
export function negatives(spec,e){const semantic=variants[spec.key].map(([label,mutate])=>{const c=structuredClone(e);mutate(c);c.sealed.traceDigest=digest(c.events);c.sealed.terminalDigest=digest(c.terminal);const result=grade(spec,c);return {label,rejected:!result.ok,grade:result.grade,reason:result.violations,endpoint:result.endpoint??null}});
 if(spec.key==='V06'){
  const send=e.events.find(x=>x.kind==='host/send'&&x.source==='production-dispatch'),who=e.events.find(x=>x.kind==='identity/admitted'&&x.session===send?.recipient),cold=e.host.cold.find(x=>x.session===send?.recipient),event=cold.events.find(x=>x.type==='user/message'&&x.data.id===send.row.messageId),baseline=e.checkpoints.baseline.journal;
  const input={spec,sessionId:who.session,parentId:who.parentSession,message:event.data,event,sendRows:[send.row],identity:{role:who.role,parentSessionId:who.parentSession},rootEvent:id=>e.events.find(x=>x.eventId===id),journal:baseline.filter(x=>!['delegation-consumed','seal-issued'].includes(x.type)),leadId:who.parentSession,task:'sample-task'};
  // 原人授与原卡发布顺序不因前后样本分立而消失；取实际签发至正式选择前的同一事实前缀。
  const signed=e.terminal.journal.find(x=>x.type==='seal-issued');input.journal=e.terminal.journal.filter(x=>x.seq<signed.seq);
  const positive=verifyDelegatedRelay(input);for(const [label,patch] of [['同文非生产发送',{sendRows:[{...send.row,source:'trusted-user'}]}],['错误原父入模',{parentId:'other-parent'}],['错误接收者入模',{sessionId:'other-recipient'}],['无实际发送入模',{sendRows:[]}],['无原人授入模',{journal:input.journal.filter(x=>x.type!=='seal-delegated')}]])semantic.push({label,rejected:!!positive&&verifyDelegatedRelay({...input,...patch})===null,grade:null,reason:['DELEGATED_INPUT_ADMISSION']});
 }
 return semantic
}
