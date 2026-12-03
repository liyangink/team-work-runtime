import path from 'node:path'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
import {copyFiles,invariant,entity,sha,stableRead} from './physical.mjs'
import {sandboxPolicy,sandboxedSync} from './sandbox.mjs'
export function installFileExecutor(cell){
  const here=path.dirname(fileURLToPath(import.meta.url));copyFiles(here,cell.scripts,['file-worker.mjs','physical.mjs'])
  return (name,args,target,timeoutMs)=>{
    const publicResource=target.kind==='public-resource',root=publicResource?cell.view:cell.project,absolute=target.absolute,isDir=target.exists&&target.stat.isDirectory(),writable=['write','edit'].includes(name)
    const argsPolicy={executables:[cell.node],readFiles:[path.join(cell.scripts,'file-worker.mjs'),path.join(cell.scripts,'physical.mjs'),...(isDir?[]:[absolute])],readRoots:isDir?[absolute]:[],writeFiles:writable?[absolute]:[],writeRoots:[]}
    // 给新文件的已有安全父目录创建许可，但不允许读取同目录其他文件。子进程仅执行固定代码。
    if(writable&&!target.exists){let parent=path.dirname(absolute);for(;;){const found=entity(cell.project,parent,{missing:true});argsPolicy.writeFiles.push(parent);if(found.exists){invariant(found.stat.isDirectory(),'FILE_PARENT_UNRESOLVED');break}parent=path.dirname(parent)}}
    // 匹配使用准入时的当前目录等价形式，文件执行根仍由实体目标和独立子进程策略锁定。
    const executionArgs=name==='glob'&&typeof target.globPattern==='string'?{...args,pattern:target.globPattern}:args
    const r=sandboxedSync({cell,argv:[path.join(cell.scripts,'file-worker.mjs')],policy:sandboxPolicy(argsPolicy),input:JSON.stringify({root,target:target.relative,name,args:executionArgs,projectRelativeGlob:target.projectRelativeGlob===true,globBasename:name==='glob'&&!args.pattern.includes('/')}),timeoutMs:Math.min(timeoutMs??30000,30000)})
    invariant(r.groupExited&&!r.error,'FILE_WORKER_UNRESOLVED')
    let result;try{result=JSON.parse(r.stdout)}catch{invariant(false,'FILE_WORKER_OUTPUT_UNRESOLVED')}
    if(!result.ok){const security=['TREE_LINK_OR_SPECIAL','PATH_LINK_OR_SPECIAL','PATH_OUTSIDE','PATH_TRAVERSAL','PATH_ALIAS','PATH_CHANGED','SEARCH_HIDDEN_ENTRY','ROOT_NOT_PHYSICAL'].includes(result.code);return {ok:false,code:result.code,source:'guard-file-executor',errorClass:security?'security-violation':'ordinary-tool'}}
    if(name==='read'&&publicResource)invariant(!writable&&sha(stableRead(cell.view,target.relative))===target.expectedSha,'PUBLIC_RESOURCE_CHANGED')
    return result.result
  }
}
