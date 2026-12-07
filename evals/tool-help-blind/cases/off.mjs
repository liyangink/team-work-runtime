// 零模型机械断言只保留新版风险来源；现有产品回归直接引用，不复制旧139格的调用配方。
import {disposition} from './index.mjs'
const g=(id,source,files,focus)=>({id,source,files,focus})
export const OFF_GROUPS=Object.freeze([
 g('OFF-parse',['X01','X04','X05','X07','X08','X09','X11','X12','X13','X14'],['help-lifecycle.test.mjs','help-member-review.test.mjs','help-recovery-ops.test.mjs','runtime-v3-cli.test.mjs'],'当前契约实际帮助、唯一地址及重复旗标、字面文件名'),
 g('OFF-open-intent',['A02','A03','A04','X34','X35'],['runtime-v3-intent-contract.test.mjs','runtime-v3-cli.test.mjs'],'入口、重名、真实 gap ID 及完整意图确认'),
 g('OFF-direct',['A07','A08','A10','A11'],['runtime-v3-intent-contract.test.mjs','runtime-v3-keyseal.test.mjs'],'原话直接授权、同请求幂等与有限权源'),
 g('OFF-plan-roles',['A17','A18','A21','A22','A23','X20','X24','X29','X30','X31','X36','X41'],['runtime-v3-topology.test.mjs','runtime-v3-waves-regression.test.mjs','runtime-v3-dsh.test.mjs','runtime-v3-keyseal.test.mjs'],'DAG、真实角色档、在途、轮次及恢复'),
 g('OFF-native',['R16','R17','R18','R20','R21','X37'],['dsh-dispatch.test.mjs','dsh-subagent-session.test.mjs','dsh-plugin-e2e.test.mjs'],'真实收单、已发未知、部分失败、原接收者及冷续聊'),
 g('OFF-decide',['A26','A27','A28','X39'],['runtime-v3-keyseal.test.mjs','runtime-v3-waves-regression.test.mjs','runtime-v3-intent-contract.test.mjs'],'原 n/grant、卡失鲜、实际轮限、恢复取消及旁卡'),
 g('OFF-deliver-review',['M05','M06','M08','M09','M10','M11','M14','M15','M16','M17','M18','M19',...Array.from({length:15},(_,i)=>'E'+String(i+1).padStart(2,'0')).filter(x=>x!=='E04')],['runtime-v3-intake.test.mjs','help-member-review.test.mjs','runtime-v3-keyseal.test.mjs','runtime-v3-waves-regression.test.mjs'],'完整清单、无文件、聚合拒绝、非作者形态与失鲜'),
 g('OFF-restore-refresh',['R01','R02','R03','R04','R07','R08','R10','R11','R12','R13'],['runtime-v3-keyseal.test.mjs','runtime-v3-cli.test.mjs','help-recovery-ops.test.mjs'],'坏/移出原快照、刷新原版、预览停写与真实文件字节'),
 g('OFF-ops',['R15','R22','R31','R32'],['runtime-v3-cli.test.mjs','runtime-v3-rules.test.mjs','runtime-v3-keyseal.test.mjs','repository-contract.test.mjs'],'初始化保留、终态、归档清点及低频运维'),
 g('OFF-route',['A29','A30'],['runtime-v3-dead-gate.test.mjs','runtime-v3-keyseal.test.mjs','e2e-b-matrix.test.mjs'],'显式路线、实际依据与合法边'),
])
// 每个旧机械 ID 均有唯一追溯归属；X03/X38 的新独立证明另由 gapCases 承载。
export function mechanicalDisposition(){const byOld=new Map();for(const group of OFF_GROUPS)for(const id of group.source)if(disposition.some(d=>d.id===id&&d.kind==='mechanical'))byOld.set(id,group.id);return disposition.filter(d=>d.kind==='mechanical').map(d=>{const replacement=['X03','X38'].includes(d.id)?d.id+'-proof':byOld.get(d.id);if(!replacement)throw Error('缺少机械来源 '+d.id);return {id:d.id,replacement}})}
