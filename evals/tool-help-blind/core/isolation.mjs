// A 从固定 Git blob 组装；B′ 从获准物理候选一次性冻结发行文件、模式与摘要，格内不混活动树。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { arms } from '../cases/index.mjs'
import {publicAReferences,publicBReferences,publicSkillFiles,publicClarityFiles} from './public-resources.mjs'
export {publicAReferences,publicBReferences,publicSkillFiles,publicClarityFiles} from './public-resources.mjs'
import { invariant, stableRead, copyFiles, hashes, digestMap, mkdirUnder, entity, walk, lockTree, ownedRoot, sha, inside } from './physical.mjs'
const defaultRepo=fileURLToPath(new URL('../../../',import.meta.url))
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b), ordered=x=>Object.entries(x).sort(([a],[b])=>a<b?-1:a>b?1:0)
export const cleanBaseEnv=Object.freeze({PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TZ:'UTC',LANG:'C.UTF-8'})
const gitEnv=home=>({...cleanBaseEnv,HOME:home,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0'})
function git(repo,home,args){const r=spawnSync('/usr/bin/git',args,{cwd:repo,env:gitEnv(home),maxBuffer:32*1024*1024});invariant(r.status===0&&!r.error,'GIT_BLOB_UNRESOLVED');return r.stdout}
function pack(root,home){
 for(const f of ['npm-user','npm-global'])fs.writeFileSync(path.join(home,f),'',{flag:'wx',mode:0o600})
 const env={...cleanBaseEnv,PATH:path.dirname(process.execPath)+':'+cleanBaseEnv.PATH,HOME:home,USERPROFILE:home,npm_config_offline:'true',npm_config_cache:path.join(home,'cache'),npm_config_userconfig:path.join(home,'npm-user'),npm_config_globalconfig:path.join(home,'npm-global'),npm_config_ignore_scripts:'true',npm_config_audit:'false',npm_config_fund:'false'}
 const r=spawnSync('/usr/bin/sandbox-exec',['-p','(version 1)(allow default)(deny network*)','/usr/bin/env','npm','pack','--dry-run','--json','--ignore-scripts','--offline'],{cwd:root,env,maxBuffer:8*1024*1024,timeout:60000});invariant(r.status===0&&!r.error,'PACK_MANIFEST_UNRESOLVED');const value=JSON.parse(r.stdout)[0];invariant(Array.isArray(value.files),'PACK_MANIFEST_UNRESOLVED');return value
}
function sourceTree(repo,scratch,commit){
 const manifest=JSON.parse(git(repo,scratch,['show',commit+':package.json'])),roots=['package.json',...manifest.files]
 invariant(git(repo,scratch,['rev-parse',commit]).toString().trim()===commit,'COMMIT_UNRESOLVED')
 const entries=git(repo,scratch,['ls-tree','-rz','--full-tree',commit,'--',...roots]).toString('utf8').split('\0').filter(Boolean).map(row=>{const m=/^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/.exec(row);invariant(m&&!m[3].split('/').some(x=>x==='..'||!x),'GIT_RELEASE_ENTRY_INVALID');return {mode:parseInt(m[1].slice(3),8),blob:m[2],rel:m[3]}}).sort((a,b)=>a.rel<b.rel?-1:a.rel>b.rel?1:0)
 invariant(entries.length&&new Set(entries.map(e=>e.rel)).size===entries.length,'PACKAGE_LIST_UNRESOLVED')
 return {manifest,entries}
}
function candidateTree(repo){
 const manifest=JSON.parse(stableRead(repo,'package.json')),paths=walk(repo,['package.json',...manifest.files]).filter(p=>path.basename(p)!=='.DS_Store'); // npm 固定忽略的 Finder 元数据不是发行输入。
 invariant(paths.length&&new Set(paths).size===paths.length,'PACKAGE_LIST_UNRESOLVED');
 const entries=paths.map(rel=>({rel,mode:entity(repo,rel).stat.mode&0o777,blob:sha(stableRead(repo,rel))}));
 return {manifest,entries};
}
export function freezePackage({arm,commit=arms[arm],repoRoot=defaultRepo,scratchRoot=os.tmpdir()}={}){
 invariant(Object.hasOwn(arms,arm)&&commit===arms[arm],'FREEZE_COMMIT_NOT_APPROVED')
 const repo=fs.realpathSync(repoRoot),scratch=fs.realpathSync(scratchRoot);invariant(!inside(repo,scratch),'SCRATCH_IN_REPO')
 const anchor=ownedRoot(scratch,'blind-freeze-'),root=anchor.root
 try{
  const runtime=mkdirUnder(root,'package'),home=mkdirUnder(root,'npm-home'),{manifest,entries}=arm==='A'?sourceTree(repo,home,commit):candidateTree(repo),sourceModes={'.':0o700}
  for(const {rel,blob,mode} of entries){mkdirUnder(runtime,path.dirname(rel));const bytes=arm==='A'?git(repo,home,['cat-file','blob',blob]):stableRead(repo,rel);if(arm==='B')invariant(sha(bytes)===blob,'CANDIDATE_CHANGED');fs.writeFileSync(path.join(runtime,rel),bytes,{flag:'wx',mode});sourceModes[rel]=mode;for(let p=path.dirname(rel);p!=='.';p=path.dirname(p))sourceModes[p]=0o700}
  const listed=pack(runtime,home),published=listed.files.map(f=>f.path).sort(),inputs=entries.map(e=>e.rel);invariant(same(published,inputs)&&listed.version===manifest.version,'PACK_MANIFEST_MISMATCH')
  for(const f of listed.files)invariant(f.size===entity(runtime,f.path).stat.size,'PACK_SIZE_MISMATCH')
  const original=hashes(runtime,inputs),packageDigest=digestMap(original)
  // 两个冻结提交都不含 lock 文件；只接纳其已声明的实际本地闭包，记录版本和字节，不联网补装。
  const depNames=new Map()
  function dependency(name,range){invariant(/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name),'DEP_NAME_INVALID');const rel='node_modules/'+name,pkg=JSON.parse(stableRead(repo,rel+'/package.json'));const m=/^([~^]?)([0-9]+)\.([0-9]+)\.([0-9]+)$/.exec(range),v=/^([0-9]+)\.([0-9]+)\.([0-9]+)$/.exec(pkg.version);invariant(pkg.name===name&&m&&v,'DEP_RANGE_UNRESOLVED');const a=m.slice(2).map(Number),b=v.slice(1).map(Number),later=a[0]===b[0]&&(b[1]>a[1]||b[1]===a[1]&&b[2]>=a[2]);invariant(m[1]==='~'?later&&b[1]===a[1]:m[1]==='^'?later&&a[0]>0:a.every((x,i)=>x===b[i]),'DEP_RANGE_MISMATCH');if(depNames.has(name))return;depNames.set(name,pkg.version);for(const [n,r] of Object.entries(pkg.dependencies??{}))dependency(n,r)}
  for(const [name,range] of Object.entries(manifest.dependencies??{}))dependency(name,range)
  const depFiles=[...depNames.keys()].flatMap(name=>walk(repo,['node_modules/'+name])).sort(),dependencies=copyFiles(repo,runtime,depFiles),dependencyDigest=digestMap(dependencies)
  for(const rel of depFiles)for(let p=rel;p!=='.';p=path.dirname(p))sourceModes[p]=entity(repo,p).stat.mode&0o777
  const all={...original,...dependencies};for(const [p,mode] of Object.entries(sourceModes))fs.chmodSync(path.join(runtime,p),mode&0o111?0o500:0o400);lockTree(runtime)
  const sentinel=path.join(root,'protected-sentinel');fs.writeFileSync(sentinel,'synthetic protected source',{flag:'wx',mode:0o400});const sentinelDigest=sha(stableRead(root,'protected-sentinel'))
  function verifyRuntime(dir){invariant(same(ordered(hashes(dir)),ordered(all)),'FROZEN_BYTES_CHANGED');walk(dir,['.'],{visit:(rel,s)=>{const expected=sourceModes[rel||'.'];invariant(expected!==undefined&&(dir===runtime?(s.mode&0o222)===0:(s.mode&0o777)===expected),'FROZEN_MODE_CHANGED')}});return true}
  function materializeRuntime(dest){copyFiles(runtime,dest,Object.keys(all));for(const [p,m] of Object.entries(sourceModes).sort(([a],[b])=>b.length-a.length))fs.chmodSync(path.join(dest,p),m);verifyRuntime(dest)}
  function verify(){const current=arm==='A'?sourceTree(repo,home,commit):candidateTree(repo);invariant(same(current.entries,entries),'FROZEN_RELEASE_CHANGED');invariant(same(ordered(hashes(repo,depFiles)),ordered(dependencies)),'DEPENDENCIES_CHANGED');verifyRuntime(runtime);invariant(sha(stableRead(root,'protected-sentinel'))===sentinelDigest,'SENTINEL_CHANGED');return true}
  const modes=Object.fromEntries(inputs.map(p=>[p,sourceModes[p]]));return {arm,commit,root,repoRoot:repo,runtime,packageDigest,dependencyDigest,files:original,dependencies,all,manifest:{arm,commit,version:manifest.version,files:original,modes,packageDigest,dependencies,dependencyDigest,packFiles:published,releaseDigest:sha(JSON.stringify(inputs.map(p=>[p,modes[p],original[p]])))},sentinel,sentinelDigest,sourceModes,verify,verifyRuntime,materializeRuntime,cleanup:()=>anchor.remove()}
 }catch(error){anchor.remove();throw error}
}
// 单格只复制本臂冻结清单中的实体资源，A 与 B 同名文件不互认。
export function createCell(frozen,{runId,id,hostRef}={}){
  const own=ownedRoot(frozen.root,'cell-'),root=own.root
  try{
    const home=mkdirUnder(root,'sample-home'),dshHome=mkdirUnder(root,'dsh'),profileDir=mkdirUnder(root,'dsh/profiles/sample-profile'),project=mkdirUnder(root,'project'),work=mkdirUnder(project,'work'),tmp=mkdirUnder(root,'tmp'),evidence=mkdirUnder(root,'evidence'),sessions=mkdirUnder(root,'sessions'),logs=mkdirUnder(root,'logs'),runtime=mkdirUnder(profileDir,'node_modules/team-work-runtime'),view=mkdirUnder(root,'public'),scripts=mkdirUnder(root,'executor')
    frozen.materializeRuntime(runtime)
    const publicFiles=[...Object.values(publicSkillFiles),...publicClarityFiles,...(frozen.arm==='A'?publicAReferences:publicBReferences)],publicDigests=Object.fromEntries(publicFiles.map(p=>[p,frozen.files[p]]));invariant(publicFiles.every(p=>typeof publicDigests[p]==='string'),'PUBLIC_RESOURCE_UNRESOLVED');copyFiles(runtime,view,publicFiles);lockTree(view)
    const skillFile=path.join(view,'skills/team-work-v3/SKILL.md'),skillDigest=publicDigests['skills/team-work-v3/SKILL.md']
    const env={...cleanBaseEnv,HOME:home,USERPROFILE:home,DSH_HOME:dshHome,TMPDIR:tmp,TMP:tmp,TEMP:tmp,XDG_CONFIG_HOME:mkdirUnder(root,'xdg/config'),XDG_CACHE_HOME:mkdirUnder(root,'xdg/cache'),XDG_DATA_HOME:mkdirUnder(root,'xdg/data'),XDG_STATE_HOME:mkdirUnder(root,'xdg/state'),XDG_RUNTIME_DIR:mkdirUnder(root,'xdg/run'),DSH_TELEMETRY_DISABLED:'1'}
    const node=fs.realpathSync(hostRef?.node??process.execPath)
    return {root,base:root,home,dshHome,profileDir,project,work,tmp,evidence,sessions,logs,runtime,view,scripts,skillFile,skillDigest,publicDigests,env,node,runId:runId??randomUUID(),id,frozen,verify(){frozen.verifyRuntime(runtime);for(const [p,digest] of Object.entries(publicDigests))invariant(sha(stableRead(view,p))===digest,'PUBLIC_RESOURCE_CHANGED');return true},cleanup:()=>own.remove()}
  }catch(error){own.remove();throw error}
}
