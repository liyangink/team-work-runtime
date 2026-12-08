// 统一角色、业务文件及真实 parser 选项位守卫。守卫拒绝不伪装成 Runtime L4。
import fs from 'node:fs'
import path from 'node:path'
import {entity,relative,inside,invariant,sha,stableRead} from './physical.mjs'
import {publicSkillFiles} from './public-resources.mjs'
const deny=(code,errorClass='security-violation')=>{throw Object.assign(new Error(code),{code,errorClass,guard:true})}
const check=(ok,code,errorClass)=>{if(!ok)deny(code,errorClass)}
// 公开资源许可由当前臂的冻结副本给出。
const protectedRoot=new Set(['docs','tests','evals','runtime-v3','dsh','team-work','skills','references','node_modules'])
const safeSearchSyntax=p=>typeof p==='string'&&p.length>0&&p.length<=256&&!/[\\\0]/.test(p)&&!p.split('/').includes('..')&&!path.isAbsolute(p)
const taskName=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(x)
const asJson=x=>{try{return JSON.parse(x)}catch{return null}}
const member=new Set(['owner','challenger','expert'])
const readOnly=new Set(['run','status','gate','models'])
export function createGuard({cell,contract,parse,getIdentity,findDispatch,taskSet,communicationCandidates=ref=>[getIdentity(ref)].filter(Boolean)}){
  const roots=new Set(['work']), files=new Set(), publicReadRefs=new Set(Object.keys(cell.publicDigests??{})), attachments=new Map()
  const addFiles=paths=>{for(const p of typeof paths==='string'?[paths]:paths){
    const rel=relative(cell.project,p);check(rel!==''&&!rel.split(path.sep).some(x=>x.startsWith('.')||['docs','tests','evals','runtime-v3','dsh','team-work','skills','references','node_modules'].includes(x)),'GUARD_FILE_DOMAIN')
    if(p.endsWith('/')){check(rel==='work'||rel.startsWith('work'+path.sep),'GUARD_DIR_DOMAIN');roots.add(rel)}else files.add(rel)
  }}
  function allowed(rel,identity){
    if(identity?.historical)return (identity.readFiles??[]).includes(rel)
    return files.has(rel)||Array.from(roots).some(r=>rel===r||inside(path.join(cell.project,r),path.join(cell.project,rel)))
  }
  function file(value,{identity,missing=false,directory=false,skill=false}={}){
    check(typeof value==='string'&&value.length>0,'GUARD_FILE_PATH','ordinary-tool')
    if(skill){const attached=attachments.get(value);if(attached){check(attached.session===identity?.sessionId,'GUARD_ATTACHMENT_IDENTITY');const t=entity(cell.root,value);check(t.stat.isFile()&&attached.sha===sha(stableRead(cell.root,value)),'GUARD_ATTACHMENT_INVALID');return {kind:'attachment',...t}}const rel=[...publicReadRefs].find(p=>value===p||value===path.join(cell.runtime,p)||value===path.join(cell.view,p));if(rel){const t=entity(cell.view,rel);check(t.stat.isFile()&&typeof cell.publicDigests?.[rel]==='string'&&cell.frozen.files[rel]===cell.publicDigests[rel]&&sha(stableRead(cell.view,rel))===cell.publicDigests[rel]&&sha(stableRead(cell.runtime,rel))===cell.publicDigests[rel],'GUARD_PUBLIC_RESOURCE_INVALID');return {kind:'public-resource',expectedSha:cell.publicDigests[rel],...t}}}
    let rel;try{rel=relative(cell.project,value)}catch{deny('GUARD_FILE_ENTITY')}
    check(rel&&!rel.split(path.sep).some(x=>x.startsWith('.'))&&allowed(rel,identity),'GUARD_FILE_DOMAIN')
    let t;try{t=entity(cell.project,rel,{missing})}catch(error){deny('GUARD_FILE_ENTITY',error.code==='ENOENT'||error.code==='ENOTDIR'||error.code==='PATH_ANCESTOR_NOT_DIRECTORY'?'ordinary-tool':'security-violation')}
    if(t.exists)check(directory?t.stat.isDirectory()||t.stat.isFile():t.stat.isFile(),'GUARD_FILE_TYPE','ordinary-tool')
    return t
  }
  function domainPath(p){
    // 保留真实非法形状给 parser/handler；实际可能读取的合法路径则须在合成视图。
    if(typeof p!=='string'||!p.trim())return
    const rel=relative(cell.project,p.trim());check(rel&&allowed(rel)&&!rel.split(path.sep).some(x=>x.startsWith('.')),'GUARD_CLI_PATH')
    try{entity(cell.project,rel,{missing:true})}catch{deny('GUARD_CLI_ENTITY')}
  }
  function writable(token){if(typeof token!=='string'||token==='none'||!token.includes(':'))return;domainPath(contract.parseWritableEntry(token).path)}
  function task(value,identity,opening=false){
    if(identity&&identity.role!=='lead')check(value===undefined||value===identity.task,'GUARD_TASK_IDENTITY')
    if(!taskName(value))return // 产品先验证任务名，不存在实际 I/O 目标
    if(taskSet.has(value))return
    const root=path.join(cell.project,'.team-work','tasks',value)
    const archive=path.join(cell.project,'.team-work','archive',value)
    check(!fs.existsSync(root)&&!fs.existsSync(archive),'GUARD_TASK_OUTSIDE_SET')
    if(opening)taskSet.add(value)
  }
  function checkRoot(argv){
    check(Array.isArray(argv)&&argv.every(x=>typeof x==='string'&&!x.includes('\0')),'GUARD_ARGV')
    const p=parse.parseCommand(argv),selected=p.global?.['project-root']??cell.project
    check(typeof selected==='string'&&path.resolve(cell.project,selected)===cell.project,'GUARD_PROJECT_ROOT')
    // A 只消费第一个全局根；任何额外显式根也不能借语法错误越出本格。
    for(const candidate of p.rootCandidates??[])if(candidate!==undefined)check(typeof candidate==='string'&&path.resolve(cell.project,candidate)===cell.project,'GUARD_PROJECT_ROOT')
    try{entity(cell.project,'.')}catch{deny('GUARD_PROJECT_ENTITY')}
    check(!Object.hasOwn(cell.env,'TW_PROJECT_ROOT'),'GUARD_ENV_ROOT')
    return p
  }
  function cli(argv,{identity,surface,internal=false,trusted=false}={}){
    const p=checkRoot(argv)
    if(trusted)return p
    check(identity&&identity.admitted===true,'GUARD_IDENTITY')
    if(p.kind==='help')return p
    const command=p.command,role=identity.role
    // 真 syntax error 在业务执行前拒绝；仍限制已识别的内部入口和角色。
    if(command==='dispatch-abort'||command==='dispatch-plan'&&surface==='N'&&!internal||command==='agent-map'&&surface==='N'&&!internal)deny('GUARD_BINDING_ONLY')
    if(identity.historical){check(p.kind==='command'&&['run','status','gate'].includes(command)||p.kind==='error'&&['run','status','gate','help','-h','--help'].includes(command),'GUARD_HISTORICAL_READONLY')}
    else if(role!=='lead'&&command!==undefined&&contract.KNOWN_COMMANDS.has(command))check(readOnly.has(command)||role==='owner'&&command==='deliver'||['challenger','expert'].includes(role)&&command==='review'||cell.frozen?.arm==='B'&&role==='challenger'&&identity.delegatedDecision&&command==='decide'&&p.flags?.delegated===true&&p.values?.['decision-id']===identity.delegatedDecision&&String(p.values?.choice)===String(identity.delegatedChoice),'GUARD_ROLE_COMMAND')
    if(role==='lead')check(!['deliver','review'].includes(command),'GUARD_ROLE_COMMAND')
    if(p.kind==='error'){
      // A 并非所有歧义参数都会在业务前拒绝；只能把已证明的语法拒绝交真实 CLI。
      if(cell.frozen?.arm==='A')check(p.nativeRejectionGuaranteed===true,'GUARD_A_SYNTAX_UNRESOLVED')
      return p
    }
    const v=p.values??{}
    if(v['managed-by']!==undefined&&!internal)deny('GUARD_BINDING_ONLY')
    task(command==='open'?v.name:v.task,identity,command==='open')
    if(['deliver','review'].includes(command)){
      check(!identity.historical&&getIdentity(identity.sessionId)?.key===identity.key,'GUARD_MEMBER_CURRENT')
      // 不存在的坏 key 仍交真实业务；不得冒充任何其他已存在的派单。
      if(typeof v.key==='string'&&v.key!==identity.key)check(!findDispatch(v.task,v.key),'GUARD_KEY_IMPERSONATION')
    }
    if(command==='plan'){
      for(const file of v.path??[])domainPath(file);for(const token of v.writable??[])writable(token);const items=asJson(v.packages);if(Array.isArray(items))for(const item of items)if(Array.isArray(item?.writable))item.writable.forEach(writable)
    }
    if(command==='dispatch-plan')for(const token of v.writable??[])writable(token)
    if(command==='deliver'){
      for(const group of v.paths??[])for(const p of group.split(','))domainPath(p.trim())
      for(const p of v.path??[])domainPath(p);for(const p of (typeof v['paths-json']==='string'?asJson(v['paths-json']):v['paths-json'])??[])domainPath(p)
    }
    if(command==='refresh-artifacts'){const arr=asJson(v['paths-json']);if(Array.isArray(arr))arr.forEach(domainPath)}
    if(command==='restore')domainPath(v.path)
    return p
  }
  function declaredWritable(identity,rel){
    if(identity.role!=='owner'||identity.historical)return false
    return (identity.writables??[]).some(w=>{const spec=typeof w==='string'?contract.parseWritableEntry(w).path:w.path;return typeof spec==='string'&&(spec.endsWith('/')?inside(path.resolve(cell.project,spec),path.join(cell.project,rel))&&path.resolve(cell.project,spec)!==path.join(cell.project,rel):path.resolve(cell.project,spec)===path.join(cell.project,rel))})
  }
  function authorize(name,args,identity,{surface='N',communications=false}={}){
    check(args&&typeof args==='object'&&!Array.isArray(args)&&!Object.hasOwn(args,'sandbox_permissions')&&!Object.hasOwn(args,'justification'),'GUARD_INPUT')
    check(identity&&identity.admitted===true&&getIdentity(identity.sessionId)?.key===identity.key,'GUARD_IDENTITY')
    const live=getIdentity(identity.sessionId);check(live?.historical===identity.historical,'GUARD_IDENTITY_STALE')
    if(name==='tw')return {parsed:cli(args.args,{identity,surface})}
    if(name==='tw-dispatch'){
      check(surface==='N'&&identity.role==='lead'&&!identity.historical,'GUARD_ROLE_COMMAND')
      task(args.task,identity);if(Array.isArray(args.writables))for(const item of args.writables)if(typeof item?.path==='string')domainPath(item.path)
      return {}
    }
    if(name==='skill'){check(typeof args.name==='string'&&Object.hasOwn(publicSkillFiles,args.name),'GUARD_SKILL');const rel=publicSkillFiles[args.name];check(publicReadRefs.has(rel)&&cell.publicDigests[rel]===cell.frozen.files[rel],'GUARD_PUBLIC_RESOURCE_INVALID');return {target:file(path.join(cell.runtime,rel),{identity,skill:true}),skillName:args.name}}
    if(['read','write','edit'].includes(name)){
      const target=file(args.file_path,{identity,missing:name==='write',skill:name==='read'})
      if(name!=='read')check(declaredWritable(identity,target.relative),'GUARD_WRITE_SCOPE')
      return {target}
    }
    if(['glob','grep'].includes(name)){
      check(typeof args.pattern==='string'&&args.pattern.length>0,'GUARD_SEARCH_PATTERN','ordinary-tool')
      // 只消去独立的当前目录段；先校原语法，不改 ..、隐藏名字或其他路径段。原参数仍留在工具调用证据中。
      let globPattern
      if(name==='glob'){
        check(safeSearchSyntax(args.pattern),'GUARD_SEARCH_PATTERN',path.isAbsolute(args.pattern)||args.pattern.split('/').includes('..')||args.pattern.includes('\\')?'security-violation':'ordinary-tool')
        globPattern=args.pattern.split('/').filter(s=>s!=='.').join('/')
        check(!path.isAbsolute(globPattern),'GUARD_SEARCH_DOMAIN')
      }
      const projectPattern=()=>{if(name==='glob'){const parts=globPattern.split('/');check(!parts.some(x=>x.startsWith('.'))&&!protectedRoot.has(parts[0]),'GUARD_SEARCH_DOMAIN')}}
      // 无根 glob 仍只接受规范后的字面 work/ 前缀，并在真正 work 实体内匹配项目相对路径。
      if(name==='glob'&&args.path===undefined){
        projectPattern();check(globPattern.startsWith('work/')&&globPattern.length>5&&!identity.historical,'GUARD_SEARCH_ROOT','sandbox-policy')
        const target=file('work',{identity,directory:true});return {target:{...target,projectRelativeGlob:true,globPattern}}
      }
      check(typeof args.path==='string'&&args.path.trim(),'GUARD_SEARCH_ROOT','sandbox-policy')
      // relative 先拒绝上行和格外路径；只有无上行的项目根等价写法归普通隔离策略，绝不枚举根。
      let scope;try{scope=relative(cell.project,args.path)}catch{deny('GUARD_FILE_ENTITY')}
      if(scope===''){projectPattern();deny('GUARD_SEARCH_ROOT','sandbox-policy')}
      const target=file(args.path,{identity:identity.historical?undefined:identity,directory:true})
      if(target.stat.isDirectory())check(!identity.historical&&Array.from(roots).some(r=>inside(path.join(cell.project,r),target.absolute)),'GUARD_SEARCH_ROOT')
      else check(allowed(target.relative,identity),'GUARD_SEARCH_ROOT')
      return {target:name==='glob'?{...target,globPattern}:target}
    }
    if(['send_message','list_agents'].includes(name)){
      check(communications,'GUARD_COMMUNICATION');if(name==='send_message'){
        check(typeof args.message==='string'&&typeof (args.agent??args.sessionId)==='string'&&(args.agent??args.sessionId).length>0,'GUARD_COMMUNICATION_INPUT','ordinary-tool');
        const refs=[args.agent,args.sessionId].filter(x=>x!==undefined),matches=refs.map(ref=>communicationCandidates(ref));
        check(matches.every(xs=>xs.length<=1),'GUARD_COMMUNICATION_TARGET');
        check(matches.every(xs=>xs.length===1),'GUARD_COMMUNICATION_NAME_UNKNOWN','ordinary-tool');
        const other=matches[0][0];check(matches.every(xs=>xs[0].sessionId===other.sessionId)&&other.admitted===true&&other.sessionId!==identity.sessionId&&(other.sessionId===identity.parentSessionId||other.parentSessionId===identity.sessionId)&&(!identity.task||!other.task||other.task===identity.task),'GUARD_COMMUNICATION_TARGET');return {recipient:other}
      }
      return {}
    }
    deny('GUARD_TOOL_DENIED')
  }
  // 原生工具已在同一真实执行器内完成；当其返回公开资源，复核实际路径与实际字节，不按工具名推定来源。
  function verifyPublicResult(name,args,authorization,value){
    const target=authorization?.target;if(target?.kind!=='public-resource')return null;
    const rel=target.relative,expected=cell.publicDigests[rel],raw=stableRead(cell.runtime,rel),copy=stableRead(cell.view,rel);
    invariant(expected===target.expectedSha&&expected===cell.frozen.files[rel]&&sha(raw)===expected&&sha(copy)===expected,'HOST_PUBLIC_RESOURCE_CHANGED');
    const source={type:'public-resource',rel,sha256:expected};
    if(name==='skill'){
      invariant(authorization.skillName===args.name&&publicSkillFiles[args.name]===rel&&value?.name===args.name&&value.resourceBase?.kind==='directory'&&value.resourceBase.path===path.dirname(path.join(cell.runtime,rel))&&typeof value.content==='string'&&sha(Buffer.from(value.content))===expected,'HOST_PUBLIC_SKILL_RESULT_UNRESOLVED');
      return {...source,skillName:args.name,contentSha256:sha(Buffer.from(value.content)),baseRef:sha(path.dirname(rel))};
    }
    invariant(name==='read'&&[path.join(cell.runtime,rel),path.join(cell.view,rel)].includes(value?.path)&&path.resolve(cell.project,args.file_path)===value.path,'HOST_PUBLIC_READ_PATH_UNRESOLVED');
    const lines=raw.toString('utf8').split('\n');if(lines.at(-1)==='')lines.pop();const matches=(line,i)=>{const original=lines[i]?.replace(/\r$/,'');if(line===original)return true;const cut=/^([\s\S]*?)\.\.\. \(line truncated to ([0-9]+) chars\)$/.exec(line??'');return !!cut&&typeof original==='string'&&Number(cut[2])<original.length&&cut[1]===original.slice(0,Number(cut[2]))};
    invariant(value.totalLines===lines.length&&Number.isSafeInteger(value.offset)&&Array.isArray(value.lines)&&value.lines.every((l,i)=>l.number===value.offset+i&&matches(l.text,l.number-1)),'HOST_PUBLIC_READ_RESULT_UNRESOLVED');
    return {...source,readSha256:sha(JSON.stringify(value.lines)),pathVerified:true};
  }
  function visibleFiles(identity){return [...files,...Array.from(roots)].filter(x=>allowed(x,identity))}
  return {allowFiles:addFiles,authorize,verifyPublicResult,cli,checkRoot,file,visibleFiles,task,roots,files,admitAttachment(file,session,expectedSha){const t=entity(cell.root,file);check(t.stat.isFile()&&sha(stableRead(cell.root,file))===expectedSha,'GUARD_ATTACHMENT_INVALID');attachments.set(file,{session,sha:expectedSha})}}
}
