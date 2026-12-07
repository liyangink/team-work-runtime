// 仅加载当前受管 profile 中明确授权的公共模型引用，不向夹具/日志/argv 传递认证。
import path from 'node:path'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {invariant} from '../core/physical.mjs'
import {validateBatchApproval} from '../core/budget.mjs'
export const TARGET=Object.freeze({provider:'zhipu',model:'glm-5.3-flash',reasoningEffort:'high'})
export function exactTarget(t){return t&&Object.keys(t).length===3&&Object.keys(TARGET).every(k=>t[k]===TARGET[k])}
export function loadAuthorizedProfile({hostRef,target,authorization,approval,env=process.env}){
  validateBatchApproval(approval);invariant(approval.mode==='live'&&approval.target.route===target?.provider&&approval.target.model===target?.model&&approval.target.effort===target?.reasoningEffort,'LIVE_BATCH_TARGET_MISMATCH');
  invariant(authorization==='current-profile-readonly'&&exactTarget(target)&&hostRef?.electron&&hostRef?.hostRoot,'LIVE_UNAUTHORIZED')
  const exe=fs.realpathSync(hostRef.electron),app=path.dirname(path.dirname(exe)),relative=path.relative(app,hostRef.hostRoot);invariant(relative&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative)&&hostRef.hostRoot.endsWith('/node_modules/@deepseek-ai/dsh'),'LIVE_HOST_UNAPPROVED')
  const {DSH_HOME:home,DSH_PROFILE_DIR:profileDir,DSH_PROFILE:profile}=env;
  invariant(home&&profileDir&&profile&&path.isAbsolute(home)&&path.resolve(home,'profiles',profile)===profileDir,'LIVE_CURRENT_PROFILE_UNRESOLVED')
  const worker=fileURLToPath(new URL('./auth-worker.mjs',import.meta.url)),r=spawnSync(hostRef.electron,[worker,hostRef.hostRoot,home,profileDir,profile],{env:{ELECTRON_RUN_AS_NODE:'1',PATH:'/usr/bin:/bin'},stdio:['ignore','ignore','pipe','pipe'],timeout:15000,maxBuffer:128*1024})
  invariant(r.status===0&&!r.error&&r.output?.[3]?.length>0,'LIVE_AUTH_UNRESOLVED')
  let auth;try{auth=JSON.parse(r.output[3]);}finally{r.output[3].fill(0)}
  invariant(auth.model===target.model&&auth.effort===target.reasoningEffort&&typeof auth.secret==='string'&&auth.secret.length>=12,'LIVE_AUTH_UNRESOLVED')
  return auth
}
