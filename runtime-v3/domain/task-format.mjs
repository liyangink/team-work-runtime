// 首开事实决定协议代际；呈现版本与业务事实格式无关。
export const REF_VERSION = 3
export const INTAKE_VERSION = REF_VERSION
export const protectedIntake = version => version===2 || version===REF_VERSION
export const refFormat = journal => journal?.[0]?.detail?.protocol==='keyseal/1'&&journal[0].detail.initialScope?.intakeVersion===REF_VERSION
export function requireWritableFormat(version){
  if(version!==INTAKE_VERSION)throw Object.assign(new Error('任务为原格式，仅查；在原版本收尾或核实停写后另名开任务。'),{code:'TASK_FORMAT_READ_ONLY'})
}