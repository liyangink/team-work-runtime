// OFF 保留项逐一指向当前产品中真实执行的具体测试及实际断言行；不是文件有任意一个 PASS 就放行。
import {stableRead,sha,invariant} from '../core/physical.mjs'
import {OFF_GROUPS,mechanicalDisposition} from '../cases/off.mjs'
const row=(key,file,start,end,title,anchors,commands)=>({key,file:'tests/'+file,start,end,title,anchors,commands})
const C='runtime-v3-cli.test.mjs',K='runtime-v3-keyseal.test.mjs',W='runtime-v3-waves-regression.test.mjs',H='help-lifecycle.test.mjs',M='help-member-review.test.mjs',R='help-recovery-ops.test.mjs',D='dsh-dispatch.test.mjs',I='runtime-v3-intent-contract.test.mjs',T='runtime-v3-topology.test.mjs',E='dsh-plugin-e2e.test.mjs';
export const mechanicalTests=Object.freeze({
 'OFF-parse':[
  row('parse-help',H,405,435,'生命周期：八命令两个帮助入口及短选项同源，参数共享文字只展开一次且零写',['assert.','help'],['help']),
  row('parse-flags',C,3726,3754,'治理 P0-3：21 命令的未知旗标、游离值、重复单值、缺值与布尔附值均在业务前拒绝；全局根只在选项位消费',['assert.','USAGE'],['help/command parser','--project-root']),
  row('parse-gap',C,3837,3897,'治理 P0-6/P2：gap 显式 ID 预占、答复唯一；route 参数检查，撤销只补 reason',['assert.','--gap'],['open','intent','route']),
  row('parse-address',K,671,687,'U1/U2/U5：只读地址槽、实际 plan、字面路径和简式交付同一收单',['assert.','--path'],['plan','deliver','status']),
 ],
 'OFF-open-intent':[
  row('intent-slots',I,48,84,'新任务整槽覆盖：缺省保留、空数组清空、精确字面和不半写，旧参数明确拒绝',['assert.','--replace'],['open','intent']),
  row('intent-first',C,1035,1120,'首卡中文逐项产出、真实角色来源和特殊字面值；已答与未答问题及补全义务分离',['assert.','--gap'],['open','dispatch-plan','intent']),
  row('intent-duplicate',I,540,581,'A1 重复 JSON 槽名同步拒绝：open、intent 与真实 rework.amend 均不静默覆盖或半写',['assert.','--replace'],['open','intent','decide']),
 ],
 'OFF-direct':[
  row('direct-exact',K,227,257,'真实逐项直授与人答首卡签发同类权限记录，不索要 Runtime 内部标识',['assert.','grant'],['open','plan','decide']),
  row('direct-refresh',K,462,470,'明确实授刷新项及材料效果可直行，有限项只消费一次且不造答卡事实',['assert.','refresh-artifacts'],['refresh-artifacts']),
  row('direct-partial',I,85,117,'移槽、清空、改回及实际值认领：未覆盖的删除不会由豁免授权，损坏直接授权不能冒充完整批准',['assert.','direction(','STATE_CORRUPT'],['intent','decide']),
 ],
 'OFF-plan-roles':[
  row('plan-dag',I,358,413,'已交付 A 新增对 B 的依赖：先按 DAG 解锁 B，再复审完整组合；B 受阻时须明确恢复',['assert.','dependsOn'],['plan','dispatch-plan','deliver','review']),
  row('plan-inflight',I,261,277,'真实在途与制品归属守卫：拒绝修改、移出有效包或转移其路径/kind，拒绝不改计划和报告',['assert.','plan'],['plan','dispatch-plan']),
  row('roles',C,1293,1562,'tw roles：只读/--set/--resolve/--clear；已有会话换模型出确认卡，选保留后不再重复出卡',['assert.','--set'],['roles','decide']),
  row('expert-tier',K,142,148,'X41 首派所需 Expert 缺档明确为 INTAKE_ROLES_UNRESOLVED；免裁决不误报',['assert.','INTAKE_ROLES_UNRESOLVED'],['open','dispatch-plan']),
  row('round',W,722,762,'展示轮继续累加：两次有效人工返工不耗自主额度，耗尽后一次答卡只放行下一轮',['assert.','round'],['dispatch-plan','decide','review']),
 ],
 'OFF-native':[
  row('native-receipt',D,2113,2127,'首次登记只创建一次并复核收单，wait-children 仅证明宿主收单',['assert.','receiptVerified'],['tw-dispatch']),
  row('native-mixed',D,2228,2254,'混合在途项中未确认收单不被健康项掩盖，可靠旧轮信号聚合 wait-prior-turn',['assert.','wait-prior-turn'],['tw-dispatch']),
  row('native-cold',D,2255,2273,'冷续派按旧上下文选择增量、全量或提醒并核验发送后收单',['assert.','wait-children','f.sends'],['tw-dispatch']),
  row('native-physical-partial','e2e-b-matrix.test.mjs',344,346,'W：真实终端部分交付波退役时原接收者补映射和逐单未发核证同批提交',['terminalRetireProbe'],['retire','release-writer']),
 ],
 'OFF-decide':[
  row('decide-original-n',K,1103,1106,'C1/C2a/D2：新事实仅原序号+grant；冷读拒绝矛盾动作且无二次签发',['assert.','choiceN','grant'],['decide','gate']),
  row('decide-stale',W,890,917,'F6-2：等待期 Challenger 合法发布新评审版本，旧卡不能答复；必要 Expert 重裁后另签',['assert.','decide'],['review','decide']),
  row('decide-parallel',C,3247,3290,'单卡恢复取消只影响目标响应；独立刷新仍可答并保留材料',['assert.','decide'],['plan','refresh-artifacts','decide']),
  row('decide-recovery',K,535,545,'恢复缩限卡冻结被撤销的具体钥匙及父来源；已先撤销一项后原卡失效',['assert.','revoke'],['decide','plan']),
 ],
 'OFF-deliver-review':[
  row('deliver-paths',M,209,239,'四个交付例直接通过 CLI：重复、CSV、字面逗号、blocked；收据反映全量清单和旧制品保留',['assert.','--path'],['deliver']),
  row('deliver-none',M,240,249,'获准无文件时 delivered 可省清单或传 JSON []，不是空 --paths 占位',['assert.','--paths'],['deliver']),
  row('deliver-issues',M,339,364,'交付聚合拒绝可定位形状、重复、可写范围、空清单和文件错误，按原 key 修正可登记',['assert.','deliver'],['deliver']),
  row('review-finding',M,385,416,'Challenger 形状、缺 scope、缺返工意见、纯接受带 must-fix 和 verdict 误传各有精细 fix',['assert.','must-fix'],['review']),
  row('review-stale',M,450,476,'派生计划不参与授权；字节差异与被审基线失鲜分别拒绝，获准恢复原字节后原 key 可评审',['assert.','review'],['review']),
  row('expert-12-3',M,275,312,'Expert 帮助矩阵逐格与真实 CLI 一致：一通过、二返工、九待决、三矛盾',['assertFix(result','assertReviewed(result','assert.equal(stop.stop','await t.test'],['review --technical --form','dispatch-plan']),
 ],
 'OFF-restore-refresh':[
  row('restore-actual',K,258,274,'恢复只写原始字节、不换材料；只读清单和相同恢复重放零写',['assert.','restore'],['restore']),
  row('restore-nonfallback',C,3755,3836,'治理 P0-4/1/2：逗号路径整单、误参零改动、坏当前快照单列且不回退、归档先披露后实际清理',['assert.','restore'],['deliver','restore','archive']),
  row('refresh-inflight',K,597,604,'刷新候选非法入参零写；在途限制从准备、查询到原卡确认同源且可恢复',['assert.','refresh-artifacts'],['refresh-artifacts','decide']),
  row('restore-writer',K,355,363,'已登记文件的恢复不能与在途写者并行，归档不会把未验收标为成功',['assert.','restore'],['restore','archive']),
 ],
 'OFF-ops':[
  row('init-preserve',C,1563,1652,'init 增量释放用户公共规则：按摘要同步、保留用户修改，不创建或迁移新旧项目树',['assert.','init'],['init']),
  row('archive-corruption',C,3219,3235,'归档：损坏快照同步拒绝，原任务和快照仍在（STATE_CORRUPT）',['assert.','STATE_CORRUPT'],['archive']),
  row('archive-incomplete',C,3148,3158,'归档：目标存在不完整内容时不能覆盖或删除原任务（ARCHIVE_INCOMPLETE）',['assert.','ARCHIVE_INCOMPLETE'],['archive']),
  row('retire-old-writer',W,1119,1163,'F3 retire 幂等矩阵：缺 reason/未知波/已结波拒绝附指引；合法作废未结波；旧 key 交付被拒；重跑取新卡',['assert.','retire'],['retire','deliver','dispatch-plan']),
 ],
 'OFF-route':[
  row('route-real',T,539,655,'SPEC/E2E 仅明示指定才启用：默认不问路，指定未落实不签门，真实 run/skip 后依据图选边',['assert.','skip'],['route','gate','dispatch-plan']),
  row('route-explicit',K,149,155,'路线默认边与明确指定待落实分开；边重排或重复不猜',['assert.','route'],['route']),
 ]
});
export const z5Tests=Object.freeze([
 row('format-cf',K,1069,1076,'A1/D1：原始 C/F 行号、异字观察说明、规范重试和换号不消账',['assert.','C999.1'],['deliver','gate']),
 row('format-same-key',K,1078,1080,'A3a：同 key blocked+fail 只按真实前版 F 更正；漏项不清账',['assert.','failureId'],['deliver','status']),
 row('format-same-text',K,1082,1086,'A2/A2a：同文两包独立编号，连续失败只列新失败头；晚号与旁包引用拒绝',['assert.','failureId'],['deliver']),
 row('format-o',K,1088,1093,'B1/B4：真实撤回异文 O 才可关联 F，同文新号及旁槽不能洗白',['assert.','--check-scope-changes'],['intent','decide']),
 row('format-o-evidence',K,440,461,'精确撤回条款原文与检查名可以不同；实际关联及独立证据缺一不可',['assert.','not-run'],['intent','deliver','review']),
 row('format-history',K,1108,1114,'D2：固定 73da470 格式 2 的原派单、报告、选择与封条只读，不能消费旧卡',['assert.','TASK_FORMAT_READ_ONLY'],['status','deliver','decide','archive']),
 row('format-no-protocol',K,39,52,'新实例须明确确认；历史首记录只读，全部旧写入口不改变任务或产品字节',['assert.','history-only'],['status','migrate']),
 row('format-restore-preview',K,688,701,'U6：恢复预览无写不耗权，精确 preimage 值界与原字节确认',['assert.','preview'],['restore']),
 row('format-delegated',E,713,714,'D：真实父子会话零模型受托签封，原卡收单、签发权及同批证据冷读核验',['runDelegatedProbe'],['tw-dispatch','decide --delegated']),
 row('format-delegated-revoked',E,714,714,'D：真实受托会话已收原卡，撤权后仍不得签封',['runDelegatedProbe','revoke: true'],['decide --delegated']),
 row('format-partial-map','e2e-b-matrix.test.mjs',345,346,'W：真实部分交付波缺 mapAgent 权不得补映射或退役',['terminalRetireProbe','missing-map-key'],['retire']),
 row('format-partial-conflict','e2e-b-matrix.test.mjs',346,346,'W：真实部分交付波与已有映射冲突不得补映射或退役',['terminalRetireProbe','mapping-conflict'],['retire'])
]);
// 历史机械处置只保留指向当前具体断言的映射；不同旧题可共用一个真实执行，不重复计测试数。
const legacyAssertions={
 A02:['parse-help','intent-first'],A03:['intent-first','intent-slots'],A04:['task-names'],A07:['expert-tier','roles'],A08:['roles','role-clear'],A10:['plan-dag','direct-exact'],A11:['direct-exact','native-physical-partial'],A17:['native-mixed'],A18:['native-mixed','native-physical-partial','format-partial-conflict'],A21:['route-real','format-cf'],A22:['roles','role-clear'],A23:['expert-tier','role-clear'],A26:['route-real','route-explicit'],A27:['route-real','route-explicit'],A28:['route-real'],A29:['native-receipt','native-physical-partial'],A30:['route-real','archive-incomplete'],
 M05:['deliver-paths','format-same-key'],M06:['deliver-none'],M08:['deliver-issues','format-cf'],M09:['deliver-issues'],M10:['retire-old-writer','abort-mapped'],M11:['review-finding','review-stale'],M14:['review-finding','expert-12-3'],M15:['expert-12-3','review-finding'],M16:['review-finding'],M17:['review-finding'],M18:['review-stale'],M19:['expert-12-3','review-finding'],
 R01:['init-preserve','init-missing'],R02:['init-preserve'],R03:['init-missing'],R04:['restore-actual','restore-nonfallback'],R07:['restore-actual','restore-nonfallback'],R08:['restore-nonfallback','restore-writer'],R10:['refresh-inflight','direct-refresh'],R11:['direct-refresh','decide-parallel'],R12:['refresh-inflight'],R13:['decide-parallel','refresh-inflight'],R15:['retire-old-writer'],R16:['retire-old-writer','format-partial-map'],R17:['retire-old-writer','release-revoke'],R18:['release-revoke'],R20:['native-mixed','abort-mapped'],R21:['native-mixed','native-physical-partial'],R22:['abort-mapped'],R31:['archive-corruption'],R32:['archive-incomplete'],
 X01:['parse-flags','init-preserve'],X04:['parse-gap'],X05:['parse-gap'],X07:['role-clear'],X08:['role-clear'],X09:['role-clear'],X11:['roles','role-clear'],X12:['model-plan','parse-flags'],X13:['plan-dag','parse-address'],X14:['plan-inflight'],X20:['decide-recovery','decide-parallel'],X24:['round'],X29:['route-real','parse-gap'],X30:['route-explicit','route-real'],X31:['parse-flags','model-plan'],X34:['task-names'],X35:['decide-recovery','decide-parallel'],X36:['refresh-inflight','direct-refresh'],X37:['release-revoke','retire-old-writer'],X39:['roles'],X41:['expert-tier'],
};
const extraTests=[
 row('task-names','runtime-v3-invariants.test.mjs',17,48,'I2：名字寻址——重名拒绝并提示、未知任务拒绝并给修复方向（不猜测）',['assert.'],['open','gate']),
 row('role-clear',C,1790,1819,'tw roles --clear 与 --resolve：清除角色后按当前快照重建',['assert.','--clear','--resolve'],['roles']),
 row('model-plan',C,1257,1292,'包级 ModelRef 物化：显式 model / tier 语法糖 / 复用 roles.owner；tier+model 冲突与缺档拒绝',['assert.','model'],['plan']),
 row('init-missing',C,1653,1703,'init 用户公共规则：测试进程未显式指定目录时不写主目录；出厂模板缺失不阻塞技能装载',['assert.','init'],['init']),
 row('abort-mapped','runtime-v3-dead-gate.test.mjs',104,141,'dispatch-abort 拒绝未知、终端、已映射、已有报告、作废、续派和人工门返工 key',['assert.','abort'],['dispatch-abort']),
 row('release-revoke','runtime-v3-dead-gate.test.mjs',326,350,'同会话的两个派单别名共享撤销状态，重复撤销幂等且再次核实不吞掉新撤销',['assert.','revoke'],['release-writer'])
];
export function legacyMechanicalProof(product,gaps){
 const entries=product?.mechanical?.entries??{},expert=entries['expert-12-3']?.matrix??[];
 return mechanicalDisposition().map(({id,replacement})=>{
  if(id==='X03'||id==='X38'){const proof=gaps?.find(x=>x.id===id);return {id,replacement,assertions:[{key:'独立双出口 gap',ok:proof?.ok===true,runId:proof?.verify?.runId??null}],ok:proof?.ok===true}}
  if(id.startsWith('E')){const item=expert[Number(id.slice(1))-1];return {id,replacement,assertions:[{key:'expert-12-3',cell:item??null,ok:!!item?.ok}],ok:!!item?.ok}}
  const keys=legacyAssertions[id]??[],assertions=keys.map(key=>({key,ok:entries[key]?.ok===true,source:entries[key]?.file??null,lines:entries[key]?.range??null,execution:entries[key]?.execution??null}));return {id,replacement,assertions,ok:assertions.length>0&&assertions.every(x=>x.ok)}
 })
}
const allTests=()=>[...Object.values(mechanicalTests).flat(),...z5Tests,...extraTests];
export function collectMechanicalProof(project,stdout){
 const passed=stdout.split('\n').flatMap(line=>{const m=/^\s*✔ (.+?) \(([\d.]+)ms\)$/.exec(line);return m?[{name:m[1],wallMs:Number(m[2]),receipt:line.trim()}]:[]}),passByName=new Map();for(const s of passed){const list=passByName.get(s.name)??[];list.push(s);passByName.set(s.name,list)}
 const entries={};for(const t of allTests()){const raw=stableRead(project,t.file),lines=raw.toString().split('\n'),body=lines.slice(t.start-1,t.end).join('\n'),match=passByName.get(t.title)??[],titlePresent=body.includes(t.title),anchors=t.anchors.map(a=>({anchor:a,line:lines.findIndex((line,n)=>n>=t.start-1&&n<t.end&&line.includes(a))+1}));const tests=match.length===1&&titlePresent&&anchors.every(a=>a.line>=t.start&&a.line<=t.end);
  const assertions=lines.slice(t.start-1,t.end).flatMap((line,i)=>line.includes('assert.')||line.includes('assertFix(')||line.includes('assertReviewed(')?[{line:t.start+i,sha256:sha(line),assertion:(/assert\.([A-Za-z]+)/.exec(line)?.[1]??(line.includes('assertFix(')?'assertFix':'assertReviewed'))}]:[]);
  entries[t.key]={key:t.key,file:t.file,range:[t.start,t.end],sourceSha256:sha(raw),bodySha256:sha(body),title:t.title,commands:t.commands,anchors,execution:match[0]??null,assertions,evidenceKind:'executed-product-regression-source',ok:tests}
 }
 const expert=entries['expert-12-3'],outcomes=['accept','rework','choose-option','need-more-evidence','escalate-to-user'],matrix=['accept','rework','escalate'].flatMap(rec=>outcomes.map(outcome=>{const title=rec+'×'+outcome,match=passByName.get(title)??[],contradiction=rec==='rework'&&outcome==='accept'||rec==='escalate'&&['accept','rework'].includes(outcome);return {title,argv:{technical:outcome,form:{accept:'ready',rework:'revise',escalate:'refer'}[rec]},expected:contradiction?'refused':outcome==='accept'?'accepted':outcome==='rework'?'rework':'awaiting-user',execution:match[0]??null,ok:match.length===1}}));expert.matrix=matrix;expert.ok&&=matrix.every(x=>x.ok)&&matrix.filter(x=>x.expected==='refused').length===3;
 return {entries,ok:Object.values(entries).every(x=>x.ok),expert:{legal:matrix.filter(x=>x.ok&&x.expected!=='refused').length,contradictions:matrix.filter(x=>x.ok&&x.expected==='refused').length}}
}
export function mechanicalGroups(product){const measured=product?.mechanical?.entries??{};return OFF_GROUPS.map(g=>{const rows=mechanicalTests[g.id].map(t=>measured[t.key]??{key:t.key,ok:false,execution:null});return {id:g.id,source:g.source,rows,ok:!!product?.ok&&rows.length>0&&rows.every(x=>x.ok)}})}
export function z5ProductEvidence(product){const entries=product?.mechanical?.entries??{},rows=z5Tests.map(t=>entries[t.key]??{key:t.key,ok:false});return {rows,ok:!!product?.ok&&rows.every(x=>x.ok)}}
