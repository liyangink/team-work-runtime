// 自测独立清单及别名查找；不启动模型。
import {validateCoverage} from './coverage.mjs'
import {listCases,validateRegistry} from './index.mjs'
export function registrySelftest(){return {ok:validateCoverage(),registry:validateRegistry(),pairs:listCases().filter(x=>x.arm==='A').map(x=>x.pairKey)}}
