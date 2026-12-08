// 同一驱动选择真实两臂脚本；初始化、配对与终态均在可信侧。
import {factory} from './fixture.mjs'
import {probePublicSurface,probeAttachmentSurface} from './visibility.mjs'
import {executeScenario} from './program.mjs'
import {probeCorrectionChain} from './correction-cases.mjs'
import {recoveryScenario} from './recovery-cases.mjs'
import {leadScenario} from './main-cases.mjs'
export {cards} from './fixture.mjs'
export async function runScenario(context,probe){const f=factory(context);return (['query-run','query-status'].includes(probe)||typeof probe==='string'&&probe.startsWith('discovery-'))&&context.spec.key==='Q02'||probe==='arbitrary-packages'&&context.spec.key==='Q07'||probe==='named-single-package'&&context.spec.key==='Q01'?leadScenario(context,f,probe):probe==='extra-preview'&&context.spec.key==='V04'?recoveryScenario(context,f,{extraPreview:true}):probe==='public'?probePublicSurface(context,f):probe==='attachment'?probeAttachmentSurface(context,f):probe==='preview-correction'&&['V04','V05'].includes(context.spec.key)?recoveryScenario(context,f,{correctionProbe:true}):typeof probe==='string'&&/^correction-[234]$/.test(probe)?probeCorrectionChain(context,f,Number(probe.at(-1))):executeScenario(context,f)}
