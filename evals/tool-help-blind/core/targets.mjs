// 真实目标是明确的封闭集合；保留原 Flash 入口，不用模糊匹配或自动降档。
import {invariant} from './physical.mjs'
export const TARGET=Object.freeze({provider:'zhipu',model:'glm-5.3-flash',reasoningEffort:'high'})
export const GLM53_TARGET=Object.freeze({...TARGET,model:'glm-5.3'})
const targets=[TARGET,GLM53_TARGET]
export const exactTarget=t=>!!(t&&Object.keys(t).length===3&&targets.some(x=>Object.keys(x).every(k=>t[k]===x[k])))
export const supportedModel=model=>targets.some(t=>t.model===model)
export function selectTarget(ref){const target=targets.find(t=>ref===t.provider+'/'+t.model);invariant(target,'LIVE_TARGET_UNAUTHORIZED');return target}
export function targetFromApproval(a){const t=selectTarget(a?.target?.route+'/'+a?.target?.model);invariant(a.target.effort===t.reasoningEffort,'LIVE_TARGET_UNAUTHORIZED');return t}
