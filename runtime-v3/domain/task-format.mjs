// 首开事实决定协议代际；呈现版本与业务事实格式无关。
export const PROTOCOL = 'lease/1'
export const INTAKE_VERSION = 4
// 编号因果适用于格式 3 的历史原件及格式 4 的活动任务。
export const REF_VERSION = INTAKE_VERSION
export const protectedIntake = version => [2,3,4].includes(version)
export const leaseFormat = journal => journal?.[0]?.detail?.protocol===PROTOCOL&&journal[0].detail.initialScope?.intakeVersion===INTAKE_VERSION
export const refFormat = journal => leaseFormat(journal)||journal?.[0]?.detail?.protocol==='keyseal/1'&&journal[0].detail.initialScope?.intakeVersion===3
export const keysealHistory = journal => journal?.[0]?.detail?.protocol==='keyseal/1'&&[2,3].includes(journal[0].detail.initialScope?.intakeVersion)
export function requireWritableFormat(version){
  if(version!==INTAKE_VERSION)throw Object.assign(new Error('任务为历史格式，仅查；核实原写者停写后另名恢复或封存。'),{code:'TASK_FORMAT_READ_ONLY'})
}
