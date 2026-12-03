// 独立文件执行域，仅接收已准入实体目标；不调用 shell、不枚举保护目录。
import fs from 'node:fs'
import path from 'node:path'
import {entity,stableRead,stableWrite,walk,invariant,relative} from './physical.mjs'
const input=JSON.parse(fs.readFileSync(0,'utf8'))
function pattern(glob,basename){
  invariant(typeof glob==='string'&&glob.length<=256&&!glob.includes('..'),'SEARCH_PATTERN_INVALID')
  // 只在已检查的实体清单内匹配；原 pattern 有路径分隔符时，去掉独立 . 也不改为跨深度 basename 搜索。
  return p=>path.matchesGlob(p,glob)||(basename??!glob.includes('/'))&&path.matchesGlob(path.basename(p),glob)
}
function execute({root,target,name,args,projectRelativeGlob=false,globBasename}){
  const t=entity(root,target,{missing:name==='write'})
  if(name==='read'){
    const bytes=stableRead(root,t.relative),lines=bytes.toString('utf8').split(/\r?\n/)
    const offset=args.offset??1,limit=args.limit??2000
    invariant(Number.isSafeInteger(offset)&&offset>=1&&Number.isSafeInteger(limit)&&limit>=1&&limit<=10000,'FILE_RANGE_INVALID')
    return {path:t.relative,offset,totalLines:lines.length,lines:lines.slice(offset-1,offset-1+limit).map((text,i)=>({number:offset+i,text}))}
  }
  if(name==='write'||name==='edit'){
    const before=t.exists?stableRead(root,t.relative).toString('utf8'):null
    let after
    if(name==='write'){invariant(typeof args.content==='string','FILE_CONTENT_INVALID');after=args.content}
    else{invariant(typeof args.old_string==='string'&&args.old_string.length&&typeof args.new_string==='string'&&typeof before==='string','EDIT_CONTENT_INVALID');const count=before.split(args.old_string).length-1;invariant(count>0&&(args.replace_all===true||count===1),'EDIT_MATCH_INVALID');after=args.replace_all===true?before.replaceAll(args.old_string,args.new_string):before.replace(args.old_string,()=>args.new_string)}
    stableWrite(root,t.relative,Buffer.from(after));return {path:t.relative,before,after,operation:t.exists?'update':'create'}
  }
  invariant(t.exists,'SEARCH_ROOT_MISSING')
  const list=t.stat.isFile()?[t.relative]:walk(root,[t.relative],{visit:rel=>invariant(!rel.split(path.sep).some(x=>x.startsWith('.')),'SEARCH_HIDDEN_ENTRY')});const scoped=p=>path.relative(t.stat.isDirectory()?t.absolute:path.dirname(t.absolute),path.join(root,p))
  if(name==='glob')return {root:t.relative,paths:list.filter(p=>pattern(args.pattern,globBasename)(projectRelativeGlob?p:scoped(p)))}
  if(name==='grep'){
    invariant(typeof args.pattern==='string'&&args.pattern.length<=512,'SEARCH_PATTERN_INVALID')
    const regex=new RegExp(args.pattern),include=args.include?pattern(args.include):()=>true,matches=[]
    for(const rel of list.filter(p=>include(scoped(p))))for(const [i,line] of stableRead(root,rel).toString('utf8').split(/\r?\n/).entries())if(regex.test(line)){matches.push({path:rel,lineNumber:i+1,line});invariant(matches.length<=10000,'SEARCH_OUTPUT_LIMIT')}
    return {matches}
  }
  invariant(false,'FILE_TOOL_INVALID')
}
try{const result=execute(input);process.stdout.write(JSON.stringify({ok:true,result}))}catch(error){process.stdout.write(JSON.stringify({ok:false,code:error.code??'FILE_EXECUTION_UNRESOLVED'}));process.exitCode=1}
