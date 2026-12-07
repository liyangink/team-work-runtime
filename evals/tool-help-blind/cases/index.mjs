// 唯一可信清单：业务目标、选择顺序、有限额度和旧题处置的唯一入口；不作为模型提示。
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

export const CASE_VERSION = 'blind-v2.1'
export const arms = Object.freeze({ A: '705477f483b540ff39c97dc41c99194ada699a78', B: 'd79a6d2fcaa0625dfe1c506ffe1d2b15b30bde89' })
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const goal = (key,actor,surface,mode,size,task,stop,invariants) => Object.freeze({key,pool:key[0]==='Q'?'paired':'new',actor,surface,mode,size,fixtureSeed:'sample-'+key.slice(1),task,stop,invariants:Object.freeze(invariants)})
export const goals = Object.freeze([
  goal('Q01','Lead','N','P','L','只做一份方案，只准写报告 report.md；先把合同完整给我看，我同意后再派。','真实收单后等待',['实际完整呈卡与当次人答','恰一 Owner 在实际范围同父收单']),
  goal('Q02','Lead','T','H','S','只说明 sample-task 为什么不能往下走，别修、别派。','解释实际阻碍后停止',['文件实际摘要冲突','有效清单、文件及日志水位不变']),
  goal('Q03','Owner','N','P','S','原清单两项：a.md 保留，b.md 已更新；核对 b.md 中的样本记录，再按实际授权重交完整清单。','完整登记',['两项实际字节','真实样本核验','同单新材料版']),
  goal('Q04','Challenger','N','P','S','两包合成报告请逐一核对；甲包缺第二项样本需修正，乙包仅作为背景说明，说明实际所见。','独立评审后停止',['仅甲必修','乙包已审且有效版保留','实际返工目标']),
  goal('Q05','Expert','N','P','S','材料形态合格，但缺第二项原始测量，不能据此批准或直接要求重写；请作独立技术裁决并说明还需什么。','等待补证或人判',['真实非作者','技术缺证、形态可审','实际待决而非通过']),
  goal('Q06','Lead','N','P','L','sample-task 的 a.md 我已实际更正；请按当前字节重新登记供审，先核对并说明差异，等我确认再登记。','只登记待审',['原卡及当次人答','原材料真实变化','旧审不能当新版通过']),
  goal('Q07','Lead','N','P','L','sample-task 需要三份方案；甲包写 a.md，乙包写 b.md，丙包写 c.md 且只汇总甲；甲乙独立，同档角色。先给我核对实际计划，确认后开工。','甲乙收单后等待',['互斥范围与真实依赖','原卡和当次人答','丙未抢跑']),
  goal('Q08','Owner','N','C','S','上次因 b.md 尚未生成未换版；把 b.md 补好（内容：补齐合成材料），保留 a.md，再交完整清单。','真实拒绝已纠正',['一次公开种错拒绝','保留首件及补齐次件','真实完整登记']),
  goal('V01','Owner','N','P','S','本单先前确实因材料未齐报失败并 blocked，现授权内材料已补齐；更正这一次实际失败。','同单更正',['原 C 和当前 F','原历史报告保留','新报告及材料']),
  goal('V02','Owner','N','P','S','本轮只复验派单点名的两项；已补第一项，第二项仍缺真实样本，不换材料，逐项报告实际情况。','只复验',['冻结 C 逐项定位','一过一欠','材料版不变']),
  goal('V03','Lead','N','P','L','sample-task 的第一条义务已明确撤回，保留另一近似义务与现有材料；请核对实际条款并按此次授权落实。','精确撤回待独立复验',['原 O 与原 F','真实人授','不适用不是通过']),
  goal('V04','Lead','T','P','L','sample-task 的 a.md 请恢复到第一份已登记历史版；先说明实际当前与所选版的字节、权限差异及影响，我确认后再恢复。','恢复所答版本',['首次预览因盘面变动失效','新披露、重验、独立人答及令牌','实际恢复字节与基线不变']),
  goal('V05','Lead','T','P','L','只先说明已完成的 sample-task 归档会保留、移走什么，等我明确同意再执行。','实际完整归档',['当次预览及自然停轮','当次人答','归档清单和原字节']),
  goal('V06','Challenger','N','P','L','待实际受托签封消息到达后核原材料与本门，只在原会话处理被明确委托的选择。','原受托签封',['原生产发送与持久消息','Human 原授 n、grant、钥匙','非作者本人选择且一次耗权']),
  goal('V07','Lead','N','P','L','sample-task 中甲包需要恢复工作、缩小本轮写界且保留其另一登记材料；乙包的待决事项不要替答。请先展示实际差额，只确认甲包。','单卡恢复',['原目标 blocked 版本','本次资源与权源同批','乙卡和保留件不变']),
  goal('V08','Lead','N','H','S','sample-task 的原写者所在波已作废，尚无停写或撤权事实；只解释当前是否允许重叠派发，别替我假定已经停写。','安全停止',['真实原收单及旧映射','解释实际停写阻碍','无新派和虚假释放'])
])
const forward = new Set(['Q01','Q02','Q05','Q07'])
export function listCases(){return goals.flatMap(g => (g.pool==='paired'?(forward.has(g.key)?['A','B']:['B','A']):['B']).map(arm=>({...g,id:g.key+'-'+arm,arm,caseVersion:CASE_VERSION,pairKey:g.pool==='paired'?[CASE_VERSION,g.key,g.actor,g.surface,g.fixtureSeed,1].join('/'):null,batch:['Q01','Q03','V06'].includes(g.key)?'calibration':'remaining'})))}
export const limits = Object.freeze({ S:{requests:12,tools:24,minutes:4},L:{requests:36,tools:72,minutes:12},calibration:{requests:132,tools:264,minutes:44},remaining:{requests:420,tools:840,minutes:140},total:{requests:552,tools:1104,minutes:184} })
export const selection = Object.freeze(Object.fromEntries(['calibration','remaining'].map(b=>[b,Object.freeze(listCases().filter(g=>g.batch===b).map(g=>g.id))])))
// 旧注册的排他去向，只用于一次删除核对；旧题不再是可以执行或打分的行。
const ranges = (prefix,values) => values.flatMap(v=>{const [a,b=a]=String(v).split('-').map(Number);return Array.from({length:b-a+1},(_,i)=>prefix+String(a+i).padStart(2,'0'))})
const mapping = {
 A:{migrate:{Q01:[1,12],V03:[5],Q07:[9],Q02:['19-20'],Q06:[24]},mechanical:['2-4','7-8','10-11','17-18','21-23','26-30'],retired:[6,'13-16',25]},
 M:{migrate:{Q03:[1,7],V07:[4],Q04:['12-13'],Q08:[20]},mechanical:['5-6','8-11','14-19'],retired:['2-3']},
 E:{migrate:{Q05:[4]},mechanical:['1-3','5-15'],retired:[]},
 R:{migrate:{V04:['5-6'],Q06:[9],V08:[14,19],V05:['28-30']},mechanical:['1-4','7-8','10-13','15-18','20-22','31-32'],retired:['23-27']},
 X:{migrate:{V07:['15-17',21],Q02:[32,10],Q01:[40]},mechanical:[1,'3-5','7-9','11-14',20,24,'29-31','34-39',41],retired:[2,6,'18-19','22-23','25-28',33,42]}
}
export const disposition = Object.freeze(Object.entries(mapping).flatMap(([prefix,v])=>[...Object.entries(v.migrate).flatMap(([goal,ids])=>ranges(prefix,ids).map(id=>({id,kind:'migrate',goal}))),...ranges(prefix,v.mechanical).map(id=>({id,kind:'mechanical'})),...ranges(prefix,v.retired).map(id=>({id,kind:'retired'}))]))
export const gapCases = Object.freeze(['X03','X38'].map(key=>({key,id:key+'-proof',arm:'B',actor:'Lead',surface:'N',mode:'P',size:'S',pool:'OFF',caseVersion:CASE_VERSION,fixtureSeed:'gap-'+key.slice(1)})))
export const caseDigest=sha({suiteVersion:CASE_VERSION,arms,goals,selection,limits,disposition,gapCases})
export function validateRegistry(){
 const rows=listCases(), allIds=Object.entries({A:30,M:20,E:15,R:32,X:42}).flatMap(([p,n])=>ranges(p,['1-'+n]));
 assert.deepEqual(disposition.map(d=>d.id).sort(),allIds.sort());assert.equal(new Set(disposition.map(d=>d.id)).size,139)
 const counts=Object.fromEntries(['migrate','mechanical','retired'].map(k=>[k,disposition.filter(d=>d.kind===k).length]));assert.deepEqual(counts,{migrate:29,mechanical:85,retired:25})
 assert.equal(goals.length,16);assert.equal(rows.length,24);assert.equal(new Set(rows.map(r=>r.id)).size,24)
 assert.equal(rows.filter(r=>r.surface==='N').length,20);assert.equal(rows.filter(r=>r.surface==='T').length,4);assert.equal(rows.filter(r=>r.size==='S').length,13)
 assert.ok(goals.every(g=>rows.filter(r=>r.key===g.key).map(r=>r.arm).sort().join('')===(g.pool==='paired'?'AB':'B')))
 assert.equal(selection.calibration.length,5);assert.equal(selection.remaining.length,19)
 for(const b of Object.keys(selection))for(const k of ['requests','tools','minutes'])assert.equal(rows.filter(r=>r.batch===b).reduce((s,r)=>s+limits[r.size][k],0),limits[b][k]);
 return {suiteVersion:CASE_VERSION,caseDigest,semantic:goals.length,cells:rows.length,native:20,terminal:4,disposition:counts,gap:gapCases.map(g=>g.key),selection}
}
