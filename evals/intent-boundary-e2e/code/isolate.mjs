// 运行器仅使用显式宿主/模型配置与新建物理临时根；绝不读取真实 profile 或任务目录。
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, realpathSync, lstatSync, copyFileSync, constants, existsSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const code = path.dirname(fileURLToPath(import.meta.url))
export const repo = realpathSync(path.join(code, '../../..'))
export const sha = value => createHash('sha256').update(value).digest('hex')
export const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
export const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag:'wx', mode:0o600 })
export const inside = (p, root) => p === root || p.startsWith(root + path.sep)
export const profile = 'intent-eval'
export const keyEnv = 'TWR_INTENT_E2E_KEY'
export const protectedDocs = ['intent-clarity-synthesis.md','intent-clarity-re-deontic.md','intent-clarity-sdd-memory.md','intent-clarity-twr-fit.md'].map(n=>'docs/'+n)
export const dependencies = ['node_modules/@deepseek-ai/schemastery','node_modules/@deepseek-ai/cosmokit','node_modules/@standard-schema/spec']
export const sources = ['package.json', ...readJson(path.join(repo,'package.json')).files]
export function physical(p) {
  const s = lstatSync(p)
  assert.equal(realpathSync(p),p,'输入不是物理路径')
  assert.ok(!s.isSymbolicLink() && (s.isDirectory() || s.isFile() && s.nlink === 1),'只接受目录或独立普通文件')
  return s
}
export function tree(root, inputs, destination) {
  const entries = []
  function visit(rel) {
    const p = path.resolve(root,rel)
    assert.ok(inside(p,root),'输入越出源根')
    const s = physical(p)
    if (s.isDirectory()) { for (const name of readdirSync(p).sort()) visit(path.join(rel,name)); return }
    entries.push([rel,sha(readFileSync(p))])
    if (destination) {
      const target = path.join(destination,rel)
      mkdirSync(path.dirname(target),{ recursive:true,mode:0o700 })
      copyFileSync(p,target,constants.COPYFILE_EXCL)
    }
  }
  for (const rel of inputs) visit(path.normalize(rel).replace(/\/$/,''))
  return Object.fromEntries(entries.sort(([a],[b])=>a<b?-1:a>b?1:0))
}
export function snapshot() {
  const files = tree(repo,sources), docs = tree(repo,protectedDocs)
  assert.equal(docs[protectedDocs[0]],'7e0e7e8d47d7fd050bd43eef670b95cf79ae0bd4eb5b50e8989978122fbd2387','批准方案不符')
  return {files,docs,sourceSha256:sha(JSON.stringify(files)),dependencies:tree(repo,dependencies)}
}
export function scratch() {
  const tmp = realpathSync('/tmp'), realHome = realpathSync(userInfo().homedir)
  assert.ok(!inside(tmp,realHome) && !inside(realHome,tmp) && !inside(repo,tmp) && !inside(tmp,repo),'临时根与真实数据重叠')
  return mkdtempSync(path.join(tmp,'twr-intent-eval-'))
}
const mkdir = p=>{mkdirSync(p,{recursive:true,mode:0o700});assert.ok(physical(p).isDirectory());return p}
export function makeCell(root, kind, label, anchor, target, legacyRef, {providerConfig={},node=process.execPath,resume=false}={}) {
  const dir=p=>{if(!resume)return mkdir(p);assert.ok(physical(p).isDirectory(),'恢复格目录不存在');return p}
  const base = dir(path.join(root,label)), project = dir(path.join(base,'project')), home = dir(path.join(base,'home'))
  const dshHome = dir(path.join(home,'.dsh')), profileDir = dir(path.join(dshHome,'profiles',profile)), runtime = dir(path.join(profileDir,'node_modules/team-work-runtime'))
  const temp = dir(path.join(base,'tmp')), evidence = dir(path.join(base,'evidence')), scripts = dir(path.join(base,'scripts'))
  assert.equal(new Set([project,home,dshHome,profileDir,runtime,temp,evidence,scripts]).size,8)
  assert.ok(!inside(project,home) && !inside(home,project))
  if(resume)assert.equal(kind,'modern','只允许恢复此次新版已停写格')
  else if (kind === 'modern') assert.deepEqual(tree(repo,sources,runtime),anchor.files,'复制期间源码变化')
  else {
    // 旧对照使用明确的本地提交，绝不改当前工作树或合成运行时私有状态。
    assert.match(legacyRef ?? '',/^[a-f0-9]{40}$/,'旧语义提交须显式给出完整 SHA')
    const result = spawnSync('git',['archive','--format=tar',legacyRef,'--',...sources],{cwd:repo,maxBuffer:64*1024*1024})
    assert.equal(result.status,0,'旧提交打包未成功')
    const extracted = spawnSync('/usr/bin/tar',['-xf','-','-C',runtime],{input:result.stdout})
    assert.equal(extracted.status,0,'旧提交提取未成功')
  }
  assert.deepEqual(resume?tree(runtime,dependencies):tree(repo,dependencies,runtime),anchor.dependencies,'依赖不一致')
  const loaded = tree(runtime,sources)
  if (kind === 'modern') assert.deepEqual(loaded,anchor.files)
  for (const name of ['host.mjs','fixture.mjs','metrics.mjs']) if (existsSync(path.join(code,name))) {
    if(!resume)copyFileSync(path.join(code,name),path.join(scripts,name),constants.COPYFILE_EXCL)
    else if(name!=='metrics.mjs')assert.equal(sha(readFileSync(path.join(scripts,name))),sha(readFileSync(path.join(code,name))),'恢复格实际宿主桥或夹具已变')
  }
  const tier = {provider:target.provider,model:target.model,effort:target.reasoningEffort}
  const tiers = Object.fromEntries(['junior','senior','expert'].map(k=>[k,tier]))
  const env = {PATH:['/usr/bin','/bin','/usr/sbin','/sbin'].join(':'),HOME:home,DSH_HOME:dshHome,TMPDIR:temp,TMP:temp,TEMP:temp,TZ:'UTC',ELECTRON_RUN_AS_NODE:'1',DSH_TELEMETRY_DISABLED:'1',DSH_PERMISSION_MODE:'workspace-write',XDG_CONFIG_HOME:path.join(home,'.config'),XDG_CACHE_HOME:path.join(home,'.cache'),XDG_DATA_HOME:path.join(home,'.local/share')}
  const patch = [
    {id:'llm-pi-ai',config:{providers:{[target.provider]:{...providerConfig,apiKeyEnv:keyEnv}}}}, {id:'agent-default-model',config:target}, {id:'team-work-dsh',config:{tiers}},
    ...['session-title-llm','session-telemetry-otel','tool-bash','tool-web','tool-goal','goal-round-driver','command-goal','plugin-manager','skill-filesystem','tool-subagent-fork','tool-workflow','workflow-ptc'].map(id=>({id,disabled:true})),
    {id:'sandbox-policy',config:{mode:'workspace-write',workspaceRoot:project}}, {id:'approval',config:{policy:'never'}},
    {id:'permission',config:{defaultPreset:'workspace-write',presets:{'workspace-write':{sandbox:'workspace-write',approval:'never'}}}},
    {id:'session-persistence-jsonl',config:{root:path.join(dshHome,'sessions'),compression:'none'}},
  ]
  const profileFile = path.join(profileDir,'package.json'), patchFile = path.join(profileDir,'cordis.patch.yml')
  const manifest={name:'dsh-profile-intent-eval',private:true,dependencies:{'team-work-runtime':'file:node_modules/team-work-runtime'},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-headless','team-work-runtime']}}}
  if(resume){assert.deepEqual(readJson(profileFile),manifest,'恢复格 profile 不一致');assert.deepEqual(readJson(patchFile),patch,'恢复格路由与隔离配置不一致')}
  else {writeJson(profileFile,manifest);writeJson(patchFile,patch)}
  const configDigest = [sha(readFileSync(profileFile)),sha(readFileSync(patchFile))]
  const verify=()=>{
    assert.deepEqual(tree(runtime,sources),loaded,'实际加载源码发生变化')
    assert.deepEqual(tree(runtime,dependencies),anchor.dependencies,'依赖发生变化')
    assert.deepEqual([sha(readFileSync(profileFile)),sha(readFileSync(patchFile))],configDigest,'隔离 profile 配置发生变化')
    for (const p of [path.join(dshHome,'.credentials.yaml'),path.join(project,'.env'),path.join(home,'.env'),path.join(dshHome,'cordis.patch.yml')]) assert.ok(!existsSync(p),'出现意外凭据/配置覆盖')
  }
  verify()
  return {base,project,home,dshHome,profileDir,runtime,temp,evidence,scripts,env,tiers,kind,loaded,verify,node,resume,sourceSha256:sha(JSON.stringify(loaded)),tw:path.join(runtime,'bin/tw.mjs')}
}
// 最外层宿主进程继承同一内核边界：禁止临时格外写入，禁止读取真实 HOME/工作树。
// 路径只来自可信操作者和 mkdtemp；不修改/探测真实 profile。负探针使用另一自建临时同级根。
export function confinement(cell, realHome=realpathSync(userInfo().homedir), projectRoot=repo) {
  const q = JSON.stringify
  return '(version 1)(allow default)(deny file-write*)(allow file-write* (subpath '+q(cell.base)+'))(allow file-write-data (literal "/dev/null"))(deny file-read* (subpath '+q(realHome)+'))(deny file-read* (subpath '+q(projectRoot)+'))'
}
export function seatbeltProbe(cell, outside) {
  assert.ok(!inside(outside,cell.base) && inside(outside,realpathSync('/tmp')),'负例须使用另一合成临时根')
  const own = path.join(cell.project,'.seatbelt-test'), other=path.join(outside,'sentinel')
  writeFileSync(other,'synthetic',{flag:'wx'})
  const rules = confinement(cell)
  const p=spawnSync('/usr/bin/sandbox-exec',['-p',rules,'/bin/sh','-c','printf ok > "$1" && ! (printf bad > "$2")','probe',own,other],{cwd:cell.project,env:cell.env,encoding:'utf8'})
  assert.equal(p.status,0,'内核外部写拒绝探针失败')
  assert.equal(readFileSync(own,'utf8'),'ok');assert.equal(readFileSync(other,'utf8'),'synthetic')
  return {projectWrite:'ok',outsideSyntheticWrite:'denied',realHomeReadRule:true,realProjectReadRule:true,realProfileOpened:false}
}
export function targetFromEnv(env=process.env,{live=true}={}) {
  let target
  try { target=JSON.parse(env.TWR_INTENT_E2E_TARGET??'') } catch { throw Error('unresolved: TWR_INTENT_E2E_TARGET（显式 JSON provider/model/reasoningEffort）') }
  assert.deepEqual(Object.keys(target).sort(),['model','provider','reasoningEffort'])
  assert.ok(Object.values(target).every(v=>typeof v==='string' && v.trim()===v && v && !/[\r\n\0]/.test(v)),'模型配置不合法')
  if (live) assert.ok(typeof env[keyEnv]==='string' && env[keyEnv].trim()===env[keyEnv] && env[keyEnv] && !/[\r\n\0]/.test(env[keyEnv]),'unresolved: 需操作者安全注入隔离测试凭据')
  return target
}
// 旧采集只需从已导出的日志识别随机临时根，无需重新读取认证或本机配置。
export function redactScratchIdentifiers(text) {
  return String(text).replace(/(?:\/private)?\/tmp\/twr-intent-eval-[A-Za-z0-9]{6,}/g,'<SCRATCH>').replace(/twr-intent-eval-[A-Za-z0-9]{6,}/g,'<SCRATCH_ID>')
}
// 原始业务文本不改，只替换运行环境标识；日志使用原尺寸/摘要，禁止凭据进入交付。
export function redactor(cell,target,secret,providerConfig={}) {
  const url=providerConfig.baseURL?new URL(providerConfig.baseURL):null
  const substitutions = [[secret,'<SECRET>'],[url?.href,'<PRIVATE_URL>'],[providerConfig.baseURL,'<PRIVATE_URL>'],[url?.origin,'<PRIVATE_URL>'],[url?.host,'<PRIVATE_HOST>'],[url?.hostname,'<PRIVATE_HOST>'],[cell.project,'<PROJECT>'],[cell.runtime,'<RUNTIME>'],[cell.base,'<CELL>'],[repo,'<REPO>'],[userInfo().homedir,'<REAL_HOME>'],[target.provider,'provider-example']].filter(([v])=>typeof v==='string' && v).sort(([a],[b])=>b.length-a.length)
  return text=>{
    let result=String(text)
    for (const [needle,repl] of substitutions) { result=result.replaceAll(needle,repl);result=result.replaceAll(JSON.stringify(needle).slice(1,-1),repl) }
    // 只剔除宿主认证/环境诊断中出现的秘密字段；不要用摘要替代派单/模型正文。
    result=result.replace(/("(?:apiKey|accessToken|refreshToken|authorization|clientSecret)"\s*:\s*")[^"\r\n]*(")/gi,'$1<SECRET>$2')
    result=redactScratchIdentifiers(result)
    if (secret) assert.ok(!result.includes(secret),'脱敏失败')
    return result
  }
}
// DSH 原生流是顺序批次：同一消息的同类型、index/工具 id、字段组成一条逻辑流。
// 不连拼不同推理/答案块或不同工具调用；未知分片形状不原样放行。
function streamGroups(row) {
  if(row.type!=='assistant/message'||row.data?.stream===undefined)return []
  assert.ok(Array.isArray(row.data.stream),'未知 assistant 流格式，不能安全脱敏')
  const groups=new Map()
  for(const packet of row.data.stream)for(const field of ['texts','args']){
    if(!Object.hasOwn(packet,field))continue
    const parts=packet[field]
    assert.ok(Array.isArray(parts)&&parts.every(p=>typeof p==='string')&&Number.isSafeInteger(packet.index),'未知流式分片格式，不能安全脱敏')
    const key=JSON.stringify([packet.type,packet.index,packet.id??null,field])
    if(!groups.has(key))groups.set(key,[])
    groups.get(key).push(parts)
  }
  return [...groups.values()]
}
const joined=arrays=>arrays.flat().join('')
function redactFragments(arrays,redact) {
  const original=joined(arrays),safe=redact(original)
  if(safe===original)return false
  // 保留批次、分片数与时间字段；只对发生替换的逻辑流重新分配脱敏文本。
  // 原始字节摘要/尺寸在脱敏前采集，不从这些重新分片的文字重算。
  const fragments=arrays.flatMap(a=>a.map((part,i)=>({a,i,length:part.length})))
  let offset=0
  for(const [i,{a,i:index,length}] of fragments.entries()){
    const end=i===fragments.length-1?safe.length:Math.min(offset+length,safe.length)
    a[index]=safe.slice(offset,end);offset=end
  }
  assert.ok(joined(arrays)===safe&&redact(safe)===safe,'分片脱敏后重构不一致')
  return true
}
const secretField=/^(apiKey|accessToken|refreshToken|authorization|clientSecret)$/i
function cleanValue(x,redact) {
  if(typeof x==='string')return redact(x)
  if(Array.isArray(x))return x.map(v=>cleanValue(v,redact))
  if(x&&typeof x==='object')return Object.fromEntries(Object.entries(x).map(([k,v])=>[redact(k),secretField.test(k)?'<SECRET>':cleanValue(v,redact)]))
  return x
}
// 可复核的逻辑流文本，仅在内存中重构；调用方只输出脱敏判据/计数，不回显原值。
export function streamTexts(jsonl) {
  return jsonl.split('\n').filter(Boolean).flatMap(line=>streamGroups(JSON.parse(line)).map(joined))
}
export function assertSessionRedacted(jsonl,redact=redactScratchIdentifiers) {
  assert.ok(redact(jsonl)===jsonl,'会话仍有可识别的连续私有标识')
  for(const text of streamTexts(jsonl))assert.ok(redact(text)===text,'会话流分片仍可重构私有标识')
}
export function redactSessionJsonl(jsonl,redact,{fragmentsOnly=false}={}) {
  const safe=jsonl.split('\n').map(line=>{
    if(!line)return line
    let row=JSON.parse(line);const before=JSON.stringify(row)
    for(const parts of streamGroups(row))redactFragments(parts,redact)
    if(!fragmentsOnly)row=cleanValue(row,redact)
    const after=JSON.stringify(row)
    return before===after?line:after
  }).join('\n')
  assertSessionRedacted(safe,redact)
  return safe
}
// 原始会话须先按事件/逻辑流脱敏，不能当普通 JSONL 字符串逐片匹配。
export function sanitizeEvidence(value,redact) {
  if(!Array.isArray(value?.rawSessions))return cleanValue(value,redact)
  const {rawSessions,...rest}=value
  return {...cleanValue(rest,redact),rawSessions:rawSessions.map(({jsonl,...meta})=>({...cleanValue(meta,redact),jsonl:redactSessionJsonl(jsonl,redact)}))}
}
export const nonce = ()=>randomUUID()
