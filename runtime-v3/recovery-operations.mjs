// 恢复/归档共用确定性预览租约。凭据不是权限，仅绑定实际看过的影响与来路。
import path from 'node:path'
import fs from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { digestValue,digestBytes } from './domain/digests.mjs'
import { invocation,observeWriteAttempt,observeWriteApplied } from './domain/caller-context.mjs'
import { taskInstanceOf } from './domain/keyseal.mjs'
import { inspectWritableIdentity,readStableArtifactBytes } from './persistence/file-artifact-repository.mjs'
import { atomicJson,atomicProductReplace,syncDirectory } from './persistence/transactions.mjs'
import { parseJournal } from './persistence/commit-recipe.mjs'
const fail=(code,message)=>Object.assign(new Error(message),{code,effect:"not-applied"})
const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
export const operationActor=()=>invocation()?.caller?{surface:'NativeBound',sessionId:invocation().caller.sessionId,parentSession:invocation().caller.parentSession??null,cwd:invocation().caller.cwd}:{surface:'Terminal'}
export function previewLease(task,op,target,impact,guards){return {v:1,op,taskInstance:taskInstanceOf(task),actor:operationActor(),stage:task.journal.findLast(e=>e.type==='stage-advanced')?.detail.to??task.scope.entry,journalHead:{seq:task.journal.at(-1)?.seq,digest:digestValue(task.journal)},target,impact,guards}}
export const previewToken=lease=>'pv1-'+digestValue(['twr/recovery-preview/v1',lease])
export function confirmPreview(lease,token){if(typeof token!=='string'||!/^pv1-[0-9a-f]{64}$/.test(token)||previewToken(lease)!==token)throw fail('PREVIEW_STALE','预览凭据与当前实例、来路、目标或实际影响不符；重新只读预览。')}
export const newOperationId=()=>randomBytes(16).toString('hex')
const stamp=s=>s?{dev:String(s.dev),ino:String(s.ino)}:null
const signature=s=>s?{...stamp(s),size:String(s.size),mtime:String(s.mtimeNs),ctime:String(s.ctimeNs),mode:Number(s.mode)&0o7777}:null
// 以同一次稳定读的文件与父目录身份、字节及普通 mode 构成真实前像。
export async function restoreTargetState(projectRoot,target){
 const root=await fs.realpath(path.resolve(projectRoot)),before=await inspectWritableIdentity(projectRoot,target),rootStamp=stamp(await fs.lstat(root,{bigint:true})),parentStamps=(x)=>[rootStamp,...(x.missing?x.parents:x.parents.slice(0,-1)).map(stamp)]
 if(before.missing){const again=await inspectWritableIdentity(projectRoot,target);if(!same(again.missing,before.missing)||!same(parentStamps(before),parentStamps(again)))throw fail('ARTIFACT_UNSTABLE','恢复目标父目录正在变化。');return {status:'missing',digest:null,size:null,mode:null,resultMode:0o600,identity:null,parents:parentStamps(before),missing:before.missing}}
 if((Number(before.object.mode)&0o7000)!==0)throw fail('RESTORE_MODE_UNSUPPORTED','目标含特殊权限位；不支持自动覆盖或剥除特权。')
 const bytes=await readStableArtifactBytes(projectRoot,target),after=await inspectWritableIdentity(projectRoot,target)
 if(!same(signature(before.object),signature(after.object))||!same(parentStamps(before),parentStamps(after)))throw fail('ARTIFACT_UNSTABLE','恢复目标字节、权限或身份正在变化。')
 const mode=Number(after.object.mode)&0o777
 return {status:'present',digest:digestBytes(bytes),size:bytes.length,mode,resultMode:mode,identity:stamp(after.object),parents:parentStamps(after),bytes}
}
export const diskFacts=({bytes,...state})=>state
const equalDisk=(a,b)=>same(diskFacts(a),diskFacts(b))
function effect(value){if(invocation()?.operation)invocation().operation.effect=value}
const matchesImage=(state,image)=>state.status===image.status&&state.digest===image.digest&&state.mode===image.mode&&same(state.parents,image.parents)
// 只有同一后像可自动回退；日志无法判定时不猜测，不清除唯一定位记录。
export async function replaceRestoredFile({task,projectRoot,target,before,bytes,operationId,token,commit}){
 const marker=path.join(task.root,'restore.pending'),root=await fs.realpath(projectRoot),candidate=path.join(root,target),parent=path.dirname(candidate),backup=path.join(parent,'.tw-restore-'+operationId+'.preimage')
 let marked=false,backupMade=false,expected=before,tempIdentity=null
 const afterDigest=digestBytes(bytes),afterMode=before.resultMode
 const verifyBefore=async()=>{const now=await restoreTargetState(projectRoot,target);if(!equalDisk(now,expected))throw fail('PREVIEW_STALE','替换前目标真实身份、字节或权限已变化。')}
 const cleanup=async()=>{if(backupMade){await fs.rm(backup,{force:true});backupMade=false;await syncDirectory(parent)}if(marked){await fs.rm(marker,{force:true});marked=false;await syncDirectory(task.root)}}
 try{
   await verifyBefore()
   // 如前像为 Missing，保持原合法重建语义；仅逐段创建已核缺失的父目录。
   if(before.missing?.length>1){let current=root;const segments=target.split('/');for(let i=0;i<segments.length-1;i++){current=path.join(current,segments[i]);if(i>=segments.length-before.missing.length)await fs.mkdir(current);const st=await fs.lstat(current);if(!st.isDirectory()||st.isSymbolicLink())throw fail('ARTIFACT_PATH_ESCAPE','恢复父目录不可核验。')}expected=await restoreTargetState(projectRoot,target);if(expected.status!=='missing'||!same(expected.parents.slice(0,before.parents.length),before.parents))throw fail('PREVIEW_STALE','重建父目录时目标已改变。')}
   if(before.status==='present'){const handle=await fs.open(backup,'wx',0o600);backupMade=true;try{await handle.writeFile(before.bytes);await handle.sync()}finally{await handle.close()}await syncDirectory(parent);if(digestBytes(await fs.readFile(backup))!==before.digest)throw fail('RESTORE_PREIMAGE_INVALID','真实前像保存后校验失败。')}
   await verifyBefore()
   const record={v:1,taskInstance:taskInstanceOf(task),operationId,path:target,previewToken:token,before:diskFacts(before),expected:diskFacts(expected),after:{digest:afterDigest,mode:afterMode},backup:backupMade?path.relative(root,backup):null}
   try{await atomicJson(marker,record);marked=true}catch(error){try{await fs.lstat(marker);marked=true}catch(e){if(e.code!=='ENOENT')marked=true}throw error}
   await atomicProductReplace(candidate,bytes,afterMode,{beforeRename:async stat=>{await verifyBefore();tempIdentity=stamp(stat);observeWriteAttempt()}})
   const actual=await restoreTargetState(projectRoot,target)
   if(actual.digest!==afterDigest||actual.mode!==afterMode||!same(actual.identity,tempIdentity)||!same(actual.parents,expected.parents))throw fail('RESTORE_VERIFY_FAILED','恢复后字节、权限或身份未核验。')
   await commit()
   effect('committed');await cleanup();return {operationId,mode:afterMode}
 }catch(error){
   if(!tempIdentity&&!marked){try{await cleanup()}catch{}effect('not-applied');throw error}
   // 原权威批次是否存在必须重新读取；rename 已成功但 sync/视图异常不等于未提交。
   let journal
   try{journal=parseJournal(await fs.readFile(path.join(task.root,'journal.jsonl'),'utf8'),{workflow:task.workflow})}catch{effect('unknown');throw fail('RESTORE_PENDING','无法核对权威批次；保留前像与单任务暂停记录。')}
   const committed=journal.some(e=>e.type==='artifact-restored'&&e.detail.operationId===operationId&&e.detail.previewToken===token)
   if(committed){effect('committed');try{const actual=await restoreTargetState(projectRoot,target);if(actual.digest!==afterDigest||actual.mode!==afterMode||!same(actual.parents,expected.parents))throw Error('后像变化');await cleanup();return {operationId,mode:afterMode}}catch{throw fail('RESTORE_PENDING','原恢复批次已提交，但后像或清理不可核验；保留暂停记录，不倒回。')}}
   if(!same(journal,task.journal)){effect('unknown');throw fail('RESTORE_PENDING','权威日志在恢复期间变化；保留前像，不猜测。')}
   try{
     const current=await restoreTargetState(projectRoot,target)
     if(!equalDisk(current,expected)){
       if(!marked||!tempIdentity||current.digest!==afterDigest||current.mode!==afterMode||!same(current.identity,tempIdentity)||!same(current.parents,expected.parents))throw Error('实际盘面不是本次后像')
       const guard=async()=>{if(!equalDisk(await restoreTargetState(projectRoot,target),current))throw Error('回退前盘面已变')}
       if(before.status==='missing'){await guard();await fs.rm(candidate);await syncDirectory(parent)}
       else{const raw=await fs.readFile(backup);if(digestBytes(raw)!==before.digest)throw Error('前像校验失败');await atomicProductReplace(candidate,raw,before.mode,{beforeRename:guard})}
     }
     const rolled=await restoreTargetState(projectRoot,target);if(!matchesImage(rolled,{...expected,status:before.status,digest:before.digest,mode:before.mode}))throw Error('前像回读不符')
     await cleanup();effect('not-applied');throw fail('RESTORE_ROLLED_BACK','本次恢复未提交；原盘字节及普通权限已恢复。'+error.message)
   }catch(rollback){if(rollback.code==='RESTORE_ROLLED_BACK')throw rollback;effect('unknown');throw fail('RESTORE_PENDING','恢复结果无法确证或自动回退失败；保留唯一暂停记录与前像，请维护者在停写条件下核对。')}
 }
}

// 控制目录的已存在祖先及缺失段，同盘发布前后以目录身份核验。
export async function archiveDestinationState(projectRoot,dest){
 const root=await fs.realpath(projectRoot),relative=path.relative(path.resolve(projectRoot),path.resolve(dest)),segments=relative.split(path.sep),parents=[]
 if(relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||!relative)throw fail('ARCHIVE_PATH_ESCAPE','归档目标不在项目中。')
 let current=root;const identity=async file=>{const st=await fs.lstat(file,{bigint:true});if(!st.isDirectory()||st.isSymbolicLink())throw fail('ARCHIVE_PATH_ESCAPE','归档目录层级含链接或非目录。');return stamp(st)}
 parents.push({path:'.',...await identity(root)})
 for(let i=0;i<segments.length-1;i++){current=path.join(current,segments[i]);try{parents.push({path:segments.slice(0,i+1).join('/'),...await identity(current)})}catch(error){if(error.code!=='ENOENT')throw error;return {parents,missing:segments.slice(i,-1),target:null}}}
 const target=path.join(current,segments.at(-1));try{return {parents,missing:[],target:await identity(target)}}catch(error){if(error.code!=='ENOENT')throw error;return {parents,missing:[],target:null}}
}
export const archiveParentMatches=(before,after)=>same(before.parents,after.parents.slice(0,before.parents.length))&&(!before.missing.length?same(before.parents,after.parents):after.parents.length===before.parents.length+before.missing.length)&&after.missing.length===0

// 旧任务只读快照选择、另名输入恢复与原字节封存；绝不把原批准、报告身份或失败账转入新任务。
import { inspectTaskProtocol, readTaskHistory, loadTask, withTaskWrite, archiveRoot, taskRoot, restorePause } from './store.mjs'
import { normalizeProjectPath, writableIncludes } from './domain/writable.mjs'
import { effectiveContractOf, checkContractChange } from './domain/lease.mjs'
import { decodeRange } from './domain/owner-scope.mjs'
import { writerLock } from './domain/writer-lock.mjs'
import { commitRecipe } from './persistence/commit-recipe.mjs'
import { assertDistinctResources } from './persistence/file-artifact-repository.mjs'

// 历史任务的文件是证据而非当前执行态；只有可信原报告和匹配快照才能取回字节。
export async function historySnapshots(projectRoot,historyTask,target){
  const wanted=normalizeProjectPath(target);if(!wanted)throw fail('ARTIFACT_PATH_ESCAPE','历史路径须为项目内合法文件。')
  const header=await inspectTaskProtocol(projectRoot,historyTask)
  if(!header||header.mode!=='history-only')throw fail('TASK_HISTORY_ONLY','请选择实际历史任务。')
  const history=await readTaskHistory(projectRoot,historyTask,header),rows=[]
  for(const r of history.reports??[]){
    if(r.kind!=='deliver'||r.role!=='owner'||r.payload?.outcome==='blocked'||r.effect==='recordRecheck')continue
    for(const f of r.files??[])if(f.path===wanted){
      if(!/^[a-f0-9]{64}$/.test(f.digest??'')||f.snapshotRef&&f.snapshotRef!=='snapshots/'+f.digest+'.json')throw fail('STATE_CORRUPT','历史报告快照引用损坏。')
      const raw=await readStableArtifactBytes(header.root,'snapshots/'+f.digest+'.json');let saved,bytes
      try{saved=JSON.parse(raw);if(saved.format==='bytes-v1'&&saved.digestAlgorithm==='sha256-bytes-v1'&&f.digestAlgorithm==='sha256-bytes-v1'){bytes=Buffer.from(saved.data,'base64');if(bytes.toString('base64')!==saved.data||digestBytes(bytes)!==f.digest)throw Error('bytes')}else if(typeof saved.content==='string'&&digestValue(saved.content)===f.digest){bytes=Buffer.from(saved.content,'utf8')}else throw Error('format');if(saved.digest!==f.digest)throw Error('digest')}catch{throw fail('STATE_CORRUPT','旧报告快照内容无法核验；保留原件或恢复可信备份。')}
      rows.push({source:r.reportId+'@'+(r.ver??1),path:wanted,kind:f.kind,stage:r.stage,digest:f.digest,digestAlgorithm:f.digestAlgorithm??null,size:bytes.length,bytes,snapshotDigest:digestBytes(raw),historyTask,taskInstance:header.taskInstance??null})
    }
  }
  return {header,rows}
}
export async function previewHistoryRestore({projectRoot,taskName,historyTask,target,source}){
  if(taskName===historyTask)throw fail('TASK_FORMAT_READ_ONLY','只允许另名新任务恢复原快照。')
  const task=await loadTask(projectRoot,taskName),contract=effectiveContractOf(task)
  const {header,rows}=await historySnapshots(projectRoot,historyTask,target)
  if(!source)return {rows:rows.map(({bytes,...r})=>r),history:true}
  const choices=rows.filter(r=>r.source===source)
  if(choices.length!==1)throw fail('RESTORE_SOURCE_INVALID','须选实际唯一历史报告版本。')
  const selected=choices[0],range=[{path:selected.path,artifactKind:selected.kind}]
  const bounds=contract?.packages?.length?contract.packages.flatMap(p=>decodeRange(p.writable)):decodeRange(contract?.stageWritable)
  if(!contract||!writableIncludes(bounds,range))throw fail('AUTH_RESOURCE_INVALID','恢复目标不在新任务已授权合同写界。')
  const writers=writerLock(task,range),before=await restoreTargetState(projectRoot,selected.path),paused=await restorePause(task)
  await assertDistinctResources(projectRoot,[{owner:'restore',path:selected.path},...(task.artifacts?.items??[]).filter(f=>f.path!==selected.path).map(f=>({owner:'material',path:f.path}))])
  const {bytes,...snapshot}=selected,impact={snapshot,disk:diskFacts(before),historyFingerprint:digestValue(header.journal)}
  const lease=previewLease(task,'restore-from-history',selected.path,impact,{writers,paused})
  return {task,selected,before,lease,previewToken:previewToken(lease),writerSafety:writers,paused,impact}
}
export async function restoreFromHistory({projectRoot,taskName,historyTask,target,source,token,quote}){
  if(typeof quote!=='string'||!quote.trim())throw fail('CONTRACT_UNCONFIRMED','须记录已核实原会话停写及明确恢复的本次用户原话。')
  const task=await loadTask(projectRoot,taskName)
  return withTaskWrite(task,async()=>{
    const p=await previewHistoryRestore({projectRoot,taskName,historyTask,target,source});confirmPreview(p.lease,token)
    if(p.writerSafety.required||p.paused)throw fail('WRITER_SAFETY_UNKNOWN','新任务目标仍有写者或未解恢复。')
    const candidate=p.impact,approval={kind:'callerReported',quote,candidate};checkContractChange(p.task,candidate,approval,{special:true,affected:[{path:target,artifactKind:p.selected.kind}]})
    const operationId=newOperationId()
    if(p.before.digest===digestBytes(p.selected.bytes))return {unchanged:true,history:true}
    return replaceRestoredFile({task:p.task,projectRoot,target,before:p.before,bytes:p.selected.bytes,operationId,token,commit:()=>commitRecipe(p.task,[{type:'artifact-restored',detail:{path:target,source:{kind:'callerReported',quote},historySource:candidate.snapshot,operationId,previewToken:token,actor:operationActor(),mode:p.before.resultMode}}],{operationId})})
  })
}

// 封存原目录，不补写旧授权事件；清单包含每一实际文件及目录，拒链接和非普通对象。
async function historyManifest(root){
  const st=await fs.lstat(root);if(!st.isDirectory()||st.isSymbolicLink())throw fail('ARCHIVE_PATH_ESCAPE','历史根不是可信目录。')
  const rows=[]
  async function walk(dir,relative=''){
    for(const name of (await fs.readdir(dir)).sort()){
      const rel=relative?relative+'/'+name:name,absolute=path.join(dir,name),stat=await fs.lstat(absolute)
      if(stat.isSymbolicLink())throw fail('ARCHIVE_PATH_ESCAPE','历史目录含链接：'+rel)
      if(stat.isDirectory()){rows.push({path:rel+'/',mode:stat.mode&0o777});await walk(absolute,rel)}
      else if(stat.isFile()){const bytes=await readStableArtifactBytes(root,rel);rows.push({path:rel,mode:stat.mode&0o777,size:bytes.length,digest:digestBytes(bytes)})}
      else throw fail('ARCHIVE_PATH_ESCAPE','历史目录含非普通对象：'+rel)
    }
  }
  await walk(root);return rows
}
export async function previewHistoryArchive(projectRoot,historyTask){
  const header=await inspectTaskProtocol(projectRoot,historyTask)
  if(!header||header.mode!=='history-only')throw fail('TASK_HISTORY_ONLY','只封存实际历史任务。')
  const source=taskRoot(projectRoot,historyTask),destination=archiveRoot(projectRoot,historyTask),destState=await archiveDestinationState(projectRoot,destination)
  const rows=await historyManifest(source),impact={historyTask,taskInstance:header.taskInstance??null,source,destination,destState,rows}
  if(destState.target)throw fail('ARCHIVE_PATH_CONFLICT','归档目标已存在，保留原件。')
  return {impact,previewToken:'history-'+digestValue(impact),form:'history-only'}
}
export async function archiveHistory(projectRoot,historyTask,{token,quote}={}){
  if(typeof quote!=='string'||!quote.trim())throw fail('CONTRACT_UNCONFIRMED','须由 Human 明确确认原写者停写及封存。')
  const p=await previewHistoryArchive(projectRoot,historyTask);if(token!==p.previewToken)throw fail('PREVIEW_STALE','历史原件或归档目标已变化，重新预览。')
  const {source,destination,rows,destState}=p.impact
  // 用户已核实所有潜在旧写者停写。仍在移动前复核源清单和目标父目录身份。
  await fs.mkdir(path.dirname(destination),{recursive:true})
  const after=await archiveDestinationState(projectRoot,destination)
  if(after.target||!archiveParentMatches(destState,after)||!same(rows,await historyManifest(source)))throw fail('PREVIEW_STALE','封存前实际源或目标变化。')
  observeWriteAttempt()
  await fs.rename(source,destination)
  if(!same(rows,await historyManifest(destination)))throw Object.assign(fail('ARCHIVE_INCOMPLETE','已移动但原字节不能完整核验，保留归档供人工核对。'),{effect:'partial'})
  await syncDirectory(path.dirname(source));await syncDirectory(path.dirname(destination));observeWriteApplied()
  return {ok:true,task:historyTask,form:'history-only',status:'archived',archived:true,archivedTo:path.relative(projectRoot,destination),filesCount:rows.length}
}
