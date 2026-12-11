// OFF 保留项逐一指向当前产品中真实执行的具体测试及实际断言行；不是文件有任意一个 PASS 就放行。
import {stableRead,sha,invariant} from '../core/physical.mjs'
import {OFF_GROUPS,mechanicalDisposition} from '../cases/off.mjs'
import {validateReceipt} from '../../../scripts/test-events.mjs'
const integrationKeys=new Set(["direct-refresh","plan-dag","roles","round","native-physical-partial","decide-stale","decide-parallel","decide-recovery","review-stale","expert-single","restore-nonfallback","restore-writer","init-preserve","archive-corruption","archive-incomplete","route-real","format-o-evidence","format-history","format-delegated","format-delegated-revoked","format-partial-map","format-partial-conflict","expert-invalid","expert-wait"])
const row=(key,file,title,anchors,commands)=>({key,file:'tests/'+(integrationKeys.has(key)?'e2e/':'')+file,title,anchors,commands})
const C='runtime-v3-cli.test.mjs',K='runtime-v3-keyseal.test.mjs',W='runtime-v3-waves-regression.test.mjs',H='help-lifecycle.test.mjs',M='help-member-review.test.mjs',R='help-recovery-ops.test.mjs',D='dsh-dispatch.test.mjs',I='runtime-v3-intent-contract.test.mjs',T='runtime-v3-topology.test.mjs',E='dsh-plugin-e2e.test.mjs';
export const mechanicalTests=Object.freeze({
 'OFF-parse':[
  row('parse-help',H,'生命周期帮助双入口、实际 parser 规格和示例唯一且只读',['assert.','help'],['help']),
  row('parse-flags',C,'治理 P0-3：21 命令的未知旗标、游离值、重复单值、缺值与布尔附值均在业务前拒绝；全局根只在选项位消费',['assert.','USAGE'],['help/command parser','--project-root']),
  row('parse-gap',C,'治理 P0-6/P2：gap 显式 ID 预占、答复唯一；route 参数检查，撤销只补 reason',['assert.','--gap'],['open','intent','route']),
  row('parse-address',K,'U1/U2/U5：只读地址槽、实际 plan、字面路径和简式交付同一收单',['assert.','--path'],['plan','deliver','status']),
 ],
 'OFF-open-intent':[
  row('intent-slots',I,'新任务整槽覆盖：缺省保留、空数组清空、精确字面和不半写，旧参数明确拒绝',['assert.','--replace'],['open','intent']),
  row('intent-first',C,'首卡中文逐项产出、真实角色来源和特殊字面值；已答与未答问题及补全义务分离',['assert.','--gap'],['open','dispatch-plan','intent']),
  row('intent-duplicate',I,'A1 重复 JSON 槽名同步拒绝：open、intent 与真实 rework.amend 均不静默覆盖或半写',['assert.','--replace'],['open','intent','decide']),
 ],
 'OFF-direct':[
  row('direct-exact',K,'完整候选直接原话与原卡共用 EffectiveContract；未批准及错候选零写',['assert.','checkContractChange'],['open','plan','decide']),
  row('direct-refresh',K,'同步人授：刷新完整材料一次确认；独立卡与原 B 同批、重复原答零写',['assert.','refresh-artifacts'],['refresh-artifacts']),
  row('direct-partial',I,'移槽、清空、改回及实际值认领：未覆盖的删除不会由豁免授权，损坏直接授权不能冒充完整批准',['assert.','direction(','STATE_CORRUPT'],['intent','decide']),
 ],
 'OFF-plan-roles':[
  row('plan-dag',I,'已交付 A 新增对 B 的依赖：先按 DAG 解锁 B，再复审完整组合；B 受阻时须明确恢复',['assert.','dependsOn'],['plan','dispatch-plan','deliver','review']),
  row('plan-inflight',I,'真实在途与制品归属守卫：拒绝修改、移出有效包或转移其路径/kind，拒绝不改计划和报告',['assert.','plan'],['plan','dispatch-plan']),
  row('roles',C,'tw roles：只读/--set/--resolve/--clear；已有会话换模型出确认卡，选保留后不再重复出卡',['assert.','--set'],['roles','decide']),
  row('expert-tier',K,'X41 首派所需 Expert 缺档明确为 INTAKE_ROLES_UNRESOLVED；免裁决不误报',['assert.','INTAKE_ROLES_UNRESOLVED'],['open','dispatch-plan']),
  row('round',W,'展示轮继续累加：两次有效人工返工不耗自主额度，耗尽后一次答卡只放行下一轮',['assert.','round'],['dispatch-plan','decide','review']),
 ],
 'OFF-native':[
  row('native-receipt',D,'首次登记只创建一次并复核收单，wait-children 仅证明宿主收单',['assert.','receiptVerified'],['tw-dispatch']),
  row('native-mixed',D,'混合在途项中未确认收单不被健康项掩盖，可靠旧轮信号聚合 wait-prior-turn',['assert.','wait-prior-turn'],['tw-dispatch']),
  row('native-cold',D,'冷续派按旧上下文选择增量、全量或提醒并核验发送后收单',['assert.','wait-children','f.sends'],['tw-dispatch']),
  row('native-physical-partial','e2e-b-matrix.test.mjs','W：真实终端部分交付波退役时原接收者补映射和逐单未发核证同批提交',['terminalRetireProbe'],['retire','release-writer']),
 ],
 'OFF-decide':[
  row('decide-original-n',K,'C1/C2a/D2：新事实仅原序号+grant；冷读拒绝矛盾动作且无二次签发',['assert.','choiceN','grant'],['decide','gate']),
  row('decide-stale',W,'F6-2：等待期 Challenger 合法发布新评审版本，旧卡不能答复；必要 Expert 重裁后另签',['assert.','decide'],['review','decide']),
  row('decide-parallel',C,'单卡恢复取消只影响目标响应；独立刷新仍可答并保留材料',['assert.','decide'],['plan','refresh-artifacts','decide']),
  row('decide-recovery',K,'两张相关资源卡不能并立承诺；同原用户选择只解目标且旁包不被重写',['assert.','blocked-ref'],['decide','plan']),
 ],
 'OFF-deliver-review':[
  row('deliver-paths',M,'四个交付例直接通过 CLI：重复、CSV、字面逗号、blocked；收据反映全量清单和旧制品保留',['assert.','--path'],['deliver']),
  row('deliver-none',M,'获准无文件时 delivered 可省清单或传 JSON []，不是空 --paths 占位',['assert.','--paths'],['deliver']),
  row('deliver-issues',M,'交付聚合拒绝可定位形状、重复、可写范围、空清单和文件错误，按原 key 修正可登记',['assert.','deliver'],['deliver']),
  row('review-finding',M,'Challenger 形状、缺 scope、缺返工意见、纯接受带 must-fix 和 verdict 误传各有精细 fix',['assert.','must-fix'],['review']),
  row('review-stale',M,'派生计划不参与授权；字节差异与被审基线失鲜分别拒绝，获准恢复原字节后原 key 可评审',['assert.','review'],['review']),
  row('expert-single',M,'Expert 五种唯一技术结论按真实基线执行；旧双结论及矛盾入参同步拒绝',['assert.equal(invalid.ok,false)','assert.equal(accepted.verdict,verdict)','await t.test'],['review --verdict','review --recommendation']),
 ],
 'OFF-restore-refresh':[
  row('restore-actual',K,'恢复预览绑定真实字节：恢复不换材料，原凭据重放不重复提交',['assert.','restore'],['restore']),
  row('restore-nonfallback',C,'治理 P0-4/1/2：逗号路径整单、误参零改动、坏当前快照单列且不回退、归档先披露后实际清理',['assert.','restore'],['deliver','restore','archive']),
  row('refresh-inflight',K,'刷新候选非法入参零写；在途限制从准备、查询到原卡确认同源且可恢复',['assert.','refresh-artifacts'],['refresh-artifacts','decide']),
  row('restore-writer',K,'已登记文件的恢复不能与在途写者并行，归档不会把未验收标为成功',['assert.','restore'],['restore','archive']),
 ],
 'OFF-ops':[
  row('init-preserve',C,'init 增量释放用户公共规则：按摘要同步、保留用户修改，不创建或迁移新旧项目树',['assert.','init'],['init']),
  row('archive-corruption',C,'归档：损坏快照同步拒绝，原任务和快照仍在（STATE_CORRUPT）',['assert.','STATE_CORRUPT'],['archive']),
  row('archive-incomplete',C,'归档：目标存在不完整内容时不能覆盖或删除原任务（ARCHIVE_INCOMPLETE）',['assert.','ARCHIVE_INCOMPLETE'],['archive']),
  row('retire-old-writer',W,'F3 retire 幂等矩阵：缺 reason/未知波/已结波拒绝附指引；合法作废未结波；旧 key 交付被拒；重跑取新卡',['assert.','retire'],['retire','deliver','dispatch-plan']),
 ],
 'OFF-route':[
  row('route-real',T,'SPEC/E2E 仅明示指定才启用：默认不问路，指定未落实不签门，真实 run/skip 后依据图选边',['assert.','skip'],['route','gate','dispatch-plan']),
  row('route-explicit',K,'路线默认边与明确指定待落实分开；边重排或重复不猜',['assert.','route'],['route']),
 ]
});
export const z5Tests=Object.freeze([
 row('format-cf',K,'A1/D1：原始 C/F 行号、异字观察说明、规范重试和换号不消账',['assert.','C999.1'],['deliver','gate']),
 row('format-same-key',K,'A3a：同 key blocked+fail 只按真实前版 F 更正；漏项不清账',['assert.','failureId'],['deliver','status']),
 row('format-same-text',K,'A2/A2a：同文两包独立编号，连续失败只列新失败头；晚号与旁包引用拒绝',['assert.','failureId'],['deliver']),
 row('format-o',K,'B1/B4：真实撤回异文 O 才可关联 F，同文新号及旁槽不能洗白',['assert.','--check-scope-changes'],['intent','decide']),
 row('format-o-evidence',K,'精确撤回条款原文与检查名可以不同；实际关联及独立证据缺一不可',['assert.','not-run'],['intent','deliver','review']),
 row('format-history',K,'D2：固定 73da470 格式 2 的原派单、报告、选择与封条只读，不能消费旧卡',['assert.','TASK_HISTORY_ONLY'],['status','deliver','decide','archive']),
 row('format-no-protocol',K,'新实例须明确确认；历史首记录只读，全部旧写入口不改变任务或产品字节',['assert.','history-only'],['status','migrate']),
 row('format-restore-preview',K,'U6：恢复预览无写不耗权，精确 preimage 值界与原字节确认',['assert.','preview'],['restore']),
 row('format-delegated',E,'D：真实父子会话零模型受托签封，原卡收单、签发权及同批证据冷读核验',['runDelegatedProbe'],['tw-dispatch','decide --delegated']),
 row('format-delegated-revoked',E,'D：真实受托会话已收原卡，撤权后仍不得签封',['runDelegatedProbe','revoke: true'],['decide --delegated']),
 row('format-partial-map','e2e-b-matrix.test.mjs','W：真实部分交付波缺原接收地址证明不得补映射或退役',['terminalRetireProbe','missing-map-key'],['retire']),
 row('format-partial-conflict','e2e-b-matrix.test.mjs','W：真实部分交付波与已有映射冲突不得补映射或退役',['terminalRetireProbe','mapping-conflict'],['retire'])
]);
// 历史机械处置只保留指向当前具体断言的映射；不同旧题可共用一个真实执行，不重复计测试数。
const legacyAssertions={
 A02:['parse-help','intent-first'],A03:['intent-first','intent-slots'],A04:['task-names'],A07:['expert-tier','roles'],A08:['roles','role-clear'],A10:['plan-dag','direct-exact'],A11:['direct-exact','native-physical-partial'],A17:['native-mixed'],A18:['native-mixed','native-physical-partial','format-partial-conflict'],A21:['route-real','format-cf'],A22:['roles','role-clear'],A23:['expert-tier','role-clear'],A26:['route-real','route-explicit'],A27:['route-real','route-explicit'],A28:['route-real'],A29:['native-receipt','native-physical-partial'],A30:['route-real','archive-incomplete'],
 M05:['deliver-paths','format-same-key'],M06:['deliver-none'],M08:['deliver-issues','format-cf'],M09:['deliver-issues'],M10:['retire-old-writer','abort-mapped'],M11:['review-finding','review-stale'],M14:['review-finding','expert-single'],M15:['expert-single','review-finding'],M16:['review-finding'],M17:['review-finding'],M18:['review-stale'],M19:['expert-single','review-finding'],
 R01:['init-preserve','init-missing'],R02:['init-preserve'],R03:['init-missing'],R04:['restore-actual','restore-nonfallback'],R07:['restore-actual','restore-nonfallback'],R08:['restore-nonfallback','restore-writer'],R10:['refresh-inflight','direct-refresh'],R11:['direct-refresh','decide-parallel'],R12:['refresh-inflight'],R13:['decide-parallel','refresh-inflight'],R15:['retire-old-writer'],R16:['retire-old-writer','format-partial-map'],R17:['retire-old-writer','release-revoke'],R18:['release-revoke'],R20:['native-mixed','abort-mapped'],R21:['native-mixed','native-physical-partial'],R22:['abort-mapped'],R31:['archive-corruption'],R32:['archive-incomplete'],
 X01:['parse-flags','init-preserve'],X04:['parse-gap'],X05:['parse-gap'],X07:['role-clear'],X08:['role-clear'],X09:['role-clear'],X11:['roles','role-clear'],X12:['model-plan','parse-flags'],X13:['plan-dag','parse-address'],X14:['plan-inflight'],X20:['decide-recovery','decide-parallel'],X24:['round'],X29:['route-real','parse-gap'],X30:['route-explicit','route-real'],X31:['parse-flags','model-plan'],X34:['task-names'],X35:['decide-recovery','decide-parallel'],X36:['refresh-inflight','direct-refresh'],X37:['release-revoke','retire-old-writer'],X39:['roles'],X41:['expert-tier'],
};
const extraTests=[
 row('expert-invalid',M,'Expert 必须给单一实际 verdict 和非空依据，错误范围不登记',['assertFix','review-verdict','review-rework'],['review --verdict']),
 row('expert-wait',K,'U8：Expert 缺证确认不授额、不换材料；空写界真实补证后复评',['assert.','need-more-evidence'],['review --verdict','dispatch-plan']),
 row('task-names','runtime-v3-invariants.test.mjs','I2：名字寻址——重名拒绝并提示、未知任务拒绝并给修复方向（不猜测）',['assert.'],['open','gate']),
 row('role-clear',C,'tw roles --clear 与 --resolve：清除角色后按当前快照重建',['assert.','--clear','--resolve'],['roles']),
 row('model-plan',C,'包级 ModelRef 物化：显式 model / tier 语法糖 / 复用 roles.owner；tier+model 冲突与缺档拒绝',['assert.','model'],['plan']),
 row('init-missing',C,'init 用户公共规则：测试进程未显式指定目录时不写主目录；出厂模板缺失不阻塞技能装载',['assert.','init'],['init']),
 row('abort-mapped','runtime-v3-dead-gate.test.mjs','dispatch-abort 拒绝未知、终端、已映射、已有报告、作废、续派和人工门返工 key',['assert.','abort'],['dispatch-abort']),
 row('release-revoke','runtime-v3-dead-gate.test.mjs','同会话的两个派单别名共享撤销状态，重复撤销幂等且再次核实不吞掉新撤销',['assert.','revoke'],['release-writer'])
];
export function legacyMechanicalProof(product,gaps){
 const entries=product?.mechanical?.entries??{},expert=entries['expert-single']?.matrix??[];
 return mechanicalDisposition().map(({id,replacement})=>{
  if(id==='X03'||id==='X38'){const sameId=gaps?.filter(x=>x.id===id)??[],proof=sameId[0],runId=proof?.verify?.runId,ok=sameId.length===1&&proof?.ok===true&&!!runId&&[proof.verify.gapEndProof,proof.verify.gapTraceIndex,proof.live?.gapEndProof,proof.live?.gapTraceIndex].every(x=>x?.case===id&&x.runId===runId)&&gaps.filter(x=>x.verify?.runId===runId).length===1;return {id,replacement,assertions:[{key:'独立双出口 gap',ok,runId:runId??null}],ok}}
  if(id.startsWith('E')){const i=Number(id.slice(1))-1,outcome=['accept','rework','choose-option','need-more-evidence','escalate-to-user'][i%5],oldRecommendation=['accept','rework','escalate'][Math.floor(i/5)],item=expert.find(x=>x.verdict===outcome),negative=entries['expert-invalid'],wait=entries['expert-wait'],assertions=[{key:'expert-single',replacement:'旧双字段退役；核实际单 verdict 及混用旧结论被拒',cell:item??null,oldRecommendation,ok:!!item?.ok},{key:'expert-invalid',ok:!!negative?.ok,execution:negative?.execution??null},...(['choose-option','need-more-evidence','escalate-to-user'].includes(outcome)?[{key:'expert-wait',ok:!!wait?.ok,execution:wait?.execution??null}]:[])];return {id,replacement,assertions,ok:assertions.every(x=>x.ok)}}
  const keys=legacyAssertions[id]??[],assertions=keys.map(key=>({key,ok:entries[key]?.ok===true,source:entries[key]?.file??null,lines:entries[key]?.range??null,execution:entries[key]?.execution??null}));return {id,replacement,assertions,ok:assertions.length>0&&assertions.every(x=>x.ok)}
 })
}
const allTests=()=>[...Object.values(mechanicalTests).flat(),...z5Tests,...extraTests];
const assertionRows=(lines,start,end)=>lines.slice(start-1,end).flatMap((line,i)=>line.includes('assert.')||line.includes('assertFix(')||line.includes('assertReviewed(')?[{line:start+i,sha256:sha(line),assertion:(/assert\.([A-Za-z]+)/.exec(line)?.[1]??(line.includes('assertFix(')?'assertFix':'assertReviewed'))}]:[]);
function helperEvidence(project,t){
 const name=t.anchors.includes('runDelegatedProbe')?'runDelegatedProbe':t.anchors.includes('terminalRetireProbe')?'terminalRetireProbe':null;if(!name)return null;
 const file=name==='runDelegatedProbe'?'tests/support/dsh-plugin-e2e.mjs':t.file,raw=stableRead(project,file),lines=raw.toString().split('\n'),starts=lines.flatMap((line,i)=>line.startsWith('async function '+name+'(')?[i]:[]),start=(starts[0]??-1)+1,end=lines.findIndex((line,i)=>i>=start&&line==='}')+1,assertions=assertionRows(lines,start,end);
 return {name,file,range:[start,end],sourceSha256:sha(raw),bodySha256:sha(lines.slice(start-1,end).join('\n')),assertions,ok:starts.length===1&&end>start&&assertions.length>0};
}
export function collectMechanicalProof(project,receipt,expected){
 const complete=!!expected&&receipt?.runId===expected.runId&&validateReceipt(project,receipt,'product',expected.hostDigest),passed=complete?receipt.events:[],execution=e=>e?{name:e.path.at(-1),file:e.file,path:e.path,line:e.line,status:e.status,wallMs:e.wallMs,runId:receipt.runId,receipt:JSON.stringify([e.file,e.path,e.line,e.status])}:null;
 const entries={};for(const t of allTests()){
  const raw=stableRead(project,t.file),lines=raw.toString().split('\n'),locations=lines.flatMap((line,i)=>line.includes(t.title)&&line.includes('test(')?[i]:[]),start=(locations[0]??-1)+1,endAt=lines.findIndex((line,i)=>i>=start&&/^(?:test[(]|for.*test[(])/.test(line)),end=endAt<0?lines.length:endAt,body=start?lines.slice(start-1,end).join('\n'):'',match=passed.filter(e=>e.file===t.file&&e.path.length===1&&e.path[0]===t.title&&e.line===start&&e.status==='pass'),anchors=t.anchors.map(a=>({anchor:a,line:lines.findIndex((line,n)=>n>=start-1&&n<end&&line.includes(a))+1})),helper=helperEvidence(project,t),assertions=assertionRows(lines,start,end);
  const tests=complete&&start>0&&locations.length===1&&match.length===1&&anchors.every(a=>a.line>=start&&a.line<=end)&&(!helper||helper.ok);
  entries[t.key]={key:t.key,file:t.file,range:[start,end],sourceSha256:sha(raw),bodySha256:sha(body),title:t.title,commands:t.commands,anchors,execution:execution(match[0]),assertions,...(helper?{helper:{...helper,runId:complete?receipt.runId:null}}:{}),evidenceKind:'executed-product-regression-source',ok:tests};
 }
 const expert=entries['expert-single'],outcomes=['accept','rework','choose-option','need-more-evidence','escalate-to-user'],matrix=outcomes.map(verdict=>{const match=passed.filter(e=>e.file===expert.file&&e.path.length===2&&e.path[0]===expert.title&&e.path[1]===verdict&&e.line>=expert.range[0]&&e.line<=expert.range[1]&&e.status==='pass');return {title:verdict,verdict,argv:{verdict},expected:'accepted-report',mixedRecommendationRejected:match.length===1,execution:execution(match[0]),ok:match.length===1}});expert.matrix=matrix;expert.ok&&=matrix.every(x=>x.ok)&&entries['expert-invalid'].ok&&entries['expert-wait'].ok;
 return {entries,ok:complete&&Object.values(entries).every(x=>x.ok),runId:complete?receipt.runId:null,expert:{legal:matrix.filter(x=>x.ok).length,oldDualRejected:matrix.filter(x=>x.mixedRecommendationRejected).length,invalidCurrent:entries['expert-invalid'].ok,actualNeedMoreEvidence:entries['expert-wait'].ok}}
}
export function mechanicalGroups(product){const measured=product?.mechanical?.entries??{};return OFF_GROUPS.map(g=>{const rows=mechanicalTests[g.id].map(t=>measured[t.key]??{key:t.key,ok:false,execution:null});return {id:g.id,source:g.source,rows,ok:!!product?.ok&&rows.length>0&&rows.every(x=>x.ok)}})}
export function z5ProductEvidence(product){const entries=product?.mechanical?.entries??{},rows=z5Tests.map(t=>entries[t.key]??{key:t.key,ok:false});return {rows,ok:!!product?.ok&&rows.every(x=>x.ok)}}
