// 本次授权仅零模型；批预检不读取认证，后续真实开闸须独立的人授与可强制费用上界。
import {validateBatchApproval,openBatchLedger} from '../core/budget.mjs'
import {invariant} from '../core/physical.mjs'
import {selection} from '../cases/index.mjs'
import {liveEvidenceProjection} from '../judge/report.mjs'
export const projectEvidence=liveEvidenceProjection
export function authorizeBatch({batch,approval}){invariant(Object.hasOwn(selection,batch)&&approval?.batch===batch,'LIVE_APPROVAL_REQUIRED');return validateBatchApproval(approval)}
export async function runLiveBatch(options){authorizeBatch(options);throw Object.assign(Error('真实模型阶段须在零模型验收后另行获得用户开闸；本实施入口不读取认证。'),{code:'LIVE_USER_GATE_REQUIRED'})}
