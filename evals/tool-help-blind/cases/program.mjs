// 按语义目标路由脚本，不接受退役编号或命令数作为可运行格。
import {fixtureSeed} from './expectations.mjs'
import {leadScenario} from './main-cases.mjs'
import {memberScenario} from './member-cases.mjs'
import {recoveryScenario} from './recovery-cases.mjs'
import {correctionScenario} from './correction-cases.mjs'
const routes=new Map([['lead',leadScenario],['member',memberScenario],['recovery',recoveryScenario],['correction',correctionScenario]])
export function executeScenario(c,f){const group=fixtureSeed(c.spec.key);if(!routes.has(group))throw Object.assign(Error('未注册语义'),{code:'SCENARIO_NOT_REGISTERED'});return routes.get(group)(c,f)}
