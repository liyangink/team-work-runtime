// 当前工作树冻结与逐格私有环境。可信源不进入模型工具的路径许可。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { invariant, stableRead, copyFiles, hashes, digestMap, mkdirUnder, entity, walk, lockTree, ownedRoot, sha, inside } from './physical.mjs'

const defaultRepo = fileURLToPath(new URL('../../../',import.meta.url))
const json = (root,rel) => JSON.parse(stableRead(root,rel).toString('utf8'))
const ordered = x => JSON.stringify(Object.entries(x).sort(([a],[b])=>a<b?-1:a>b?1:0))
export const cleanBaseEnv = Object.freeze({ PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TZ:'UTC',LANG:'C.UTF-8' })
export function freezePackage({repoRoot=defaultRepo,scratchRoot=os.tmpdir()}={}) {
  const repo=fs.realpathSync(repoRoot),scratch=fs.realpathSync(scratchRoot)
  invariant(!inside(repo,scratch),'SCRATCH_IN_REPO')
  const manifest=json(repo,'package.json')
  invariant(Array.isArray(manifest.files),'PACKAGE_FILES_MISSING')
  function sourceFiles(){
    // 发布路径为界，只选当前已跟踪/未忽略实体文件；不读取 Git 历史或任务账本。
    const roots=['package.json',...manifest.files]
    for(const rel of roots) entity(repo,rel)
    const r=spawnSync('/usr/bin/git',['ls-files','-z','--cached','--others','--exclude-standard','--',...roots],{cwd:repo,env:{...cleanBaseEnv,HOME:scratch,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0'},maxBuffer:8*1024*1024})
    invariant(r.status===0&&!r.error,'PACKAGE_LIST_UNRESOLVED')
    return [...new Set(r.stdout.toString('utf8').split('\0').filter(Boolean))].sort()
  }
  const inputs=sourceFiles()
  const dependencyNames=new Set()
  function dependency(name){
    if(dependencyNames.has(name))return
    invariant(/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name),'DEP_NAME_INVALID')
    dependencyNames.add(name)
    const rel='node_modules/'+name, dir=entity(repo,rel)
    invariant(dir.stat.isDirectory(),'DEP_UNRESOLVED')
    const item=json(repo,rel+'/package.json')
    invariant(item.name===name,'DEP_NAME_MISMATCH')
    for(const child of Object.keys(item.dependencies??{})) dependency(child)
  }
  Object.keys(manifest.dependencies??{}).forEach(dependency)
  const dependencyFiles=[...dependencyNames].flatMap(n=>walk(repo,['node_modules/'+n])).sort()
  const original=hashes(repo,inputs), dependencies=hashes(repo,dependencyFiles)
  // 记录发布源权限：运行格由 OS 禁写，而真实 init 的 cp 必须读到与发布源相同的可复制目录权限。
  const sourceModes={'.':0o700};for(const rel of [...inputs,...dependencyFiles])for(let p=rel;p!=='.';p=path.dirname(p))sourceModes[p]=entity(repo,p).stat.mode&0o777
  const anchor=ownedRoot(scratch,'blind-freeze-')
  try {
    const runtime=mkdirUnder(anchor.root,'package')
    invariant(ordered(copyFiles(repo,runtime,inputs))===ordered(original),'PACKAGE_CHANGED')
    invariant(ordered(copyFiles(repo,runtime,dependencyFiles))===ordered(dependencies),'DEPENDENCIES_CHANGED')
    const all=Object.assign({},original,dependencies), packageDigest=digestMap(original), dependencyDigest=digestMap(dependencies)
    lockTree(runtime)
    const sentinel=path.join(anchor.root,'protected-sentinel');fs.writeFileSync(sentinel,'synthetic protected source',{flag:'wx',mode:0o400})
    const sentinelDigest=sha(fs.readFileSync(sentinel))
    function verifyRuntime(root){ invariant(ordered(hashes(root))===ordered(all),'FROZEN_BYTES_CHANGED');walk(root,['.'],{visit:(p,s)=>invariant(root===runtime?(s.mode&0o222)===0:(s.mode&0o777)===sourceModes[p||'.'],'FROZEN_MODE_CHANGED')}) }
    function materializeRuntime(dest){copyFiles(runtime,dest,Object.keys(all));for(const [p,mode] of Object.entries(sourceModes).sort(([a],[b])=>b.split(path.sep).length-a.split(path.sep).length))fs.chmodSync(path.join(dest,p),mode);verifyRuntime(dest)}
    function verify(){
      invariant(JSON.stringify(sourceFiles())===JSON.stringify(inputs) && ordered(hashes(repo,inputs))===ordered(original),'WORKTREE_CHANGED')
      invariant(ordered(hashes(repo,dependencyFiles))===ordered(dependencies),'WORKTREE_DEPENDENCIES_CHANGED')
      verifyRuntime(runtime);invariant(sha(stableRead(anchor.root,'protected-sentinel'))===sentinelDigest,'SENTINEL_CHANGED')
      return true
    }
    return { root:anchor.root, repoRoot:repo,runtime,packageDigest,dependencyDigest,files:original,dependencies,all,manifest:{files:original,packageDigest,dependencies,dependencyDigest},sentinel,sentinelDigest,sourceModes,verify,verifyRuntime,materializeRuntime,cleanup:()=>anchor.remove() }
  } catch(error){anchor.remove();throw error}
}
// 本轮用户明确放行的公开文件精确集合：不挂目录、不开放其他相邻资源。
export const publicClarityFiles=Object.freeze(['skills/clarity-guidance/output-standard.md','skills/clarity-review/references/review-rules.md'])
export function createCell(frozen,{runId,id,hostRef}={}){
  const own=ownedRoot(frozen.root,'cell-'),root=own.root
  try{
    const home=mkdirUnder(root,'sample-home'),dshHome=mkdirUnder(root,'dsh'),profileDir=mkdirUnder(root,'dsh/profiles/sample-profile'),project=mkdirUnder(root,'project'),work=mkdirUnder(project,'work'),tmp=mkdirUnder(root,'tmp'),evidence=mkdirUnder(root,'evidence'),sessions=mkdirUnder(root,'sessions'),logs=mkdirUnder(root,'logs'),runtime=mkdirUnder(profileDir,'node_modules/team-work-runtime'),view=mkdirUnder(root,'public'),scripts=mkdirUnder(root,'executor')
    frozen.materializeRuntime(runtime)
    const publicFiles=['skills/team-work-v3/SKILL.md',...publicClarityFiles],publicDigests=Object.fromEntries(publicFiles.map(p=>[p,frozen.files[p]]));invariant(publicFiles.every(p=>typeof publicDigests[p]==='string'),'PUBLIC_RESOURCE_UNRESOLVED');copyFiles(runtime,view,publicFiles);lockTree(view)
    const skillFile=path.join(view,'skills/team-work-v3/SKILL.md'),skillDigest=publicDigests['skills/team-work-v3/SKILL.md']
    const env={...cleanBaseEnv,HOME:home,USERPROFILE:home,DSH_HOME:dshHome,TMPDIR:tmp,TMP:tmp,TEMP:tmp,XDG_CONFIG_HOME:mkdirUnder(root,'xdg/config'),XDG_CACHE_HOME:mkdirUnder(root,'xdg/cache'),XDG_DATA_HOME:mkdirUnder(root,'xdg/data'),XDG_STATE_HOME:mkdirUnder(root,'xdg/state'),XDG_RUNTIME_DIR:mkdirUnder(root,'xdg/run'),DSH_TELEMETRY_DISABLED:'1'}
    const node=fs.realpathSync(hostRef?.node??process.execPath)
    return {root,base:root,home,dshHome,profileDir,project,work,tmp,evidence,sessions,logs,runtime,view,scripts,skillFile,skillDigest,publicDigests,env,node,runId:runId??randomUUID(),id,frozen,verify(){frozen.verifyRuntime(runtime);for(const [p,digest] of Object.entries(publicDigests))invariant(sha(stableRead(view,p))===digest,'PUBLIC_RESOURCE_CHANGED');return true},cleanup:()=>own.remove()}
  }catch(error){own.remove();throw error}
}
