// 只在显式授权的启动器中读指定文件；不启动凭据服务、不探测其他入口、不回显私有值。
import assert from 'node:assert/strict'
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const usable=v=>typeof v==='string'&&v.length>0&&v.trim()===v&&!/[\r\n\0]/.test(v)
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const privateKey=/^(api.?key|access.?token|refresh.?token|authorization|client.?secret|password|headers|env|credential)/i
function assertNoSecrets(value){
  if(Array.isArray(value))value.forEach(assertNoSecrets)
  else if(record(value))for(const [k,v] of Object.entries(value)){assert.ok(!privateKey.test(k),'模型定义含不允许复制的认证字段');assertNoSecrets(v)}
}
export function selectProviderConfig(patch,target){
  assert.ok(Array.isArray(patch),'provider 补丁不是宿主条目数组')
  const candidates=patch.filter(p=>p?.id==='llm-pi-ai'&&record(p.config?.providers)&&Object.hasOwn(p.config.providers,target.provider))
  assert.equal(candidates.length,1,'授权 provider 定义必须唯一')
  const config=candidates[0].config.providers[target.provider], {api,baseURL,models}=config??{}
  assert.ok(usable(api)&&usable(baseURL),'自定义 provider 缺少 api/baseURL')
  const url=new URL(baseURL)
  assert.ok(url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash,'只接受无内嵌认证参数的 HTTPS 路由')
  let selected, model
  if(Array.isArray(models)){
    selected=models.filter(m=>record(m)&&m.id===target.model)
    assert.equal(selected.length,1,'授权模型定义必须唯一');model=selected[0]
  }else{
    assert.ok(record(models)&&Object.hasOwn(models,target.model),'授权模型定义不存在')
    model=models[target.model];selected={[target.model]:model}
  }
  const efforts=model?.reasoningEfforts
  assert.ok(record(model)&&(Array.isArray(efforts)?efforts.includes(target.reasoningEffort):record(efforts)&&Object.hasOwn(efforts,target.reasoningEffort)&&efforts[target.reasoningEffort]!=null&&efforts[target.reasoningEffort]!==false),'授权推理强度不在该模型配置中')
  assertNoSecrets(model)
  return {api,baseURL,models:structuredClone(selected)}
}
// 不把路径、YAML 原文、堆栈或解析异常（可能含密钥）交给日志。
function privateRead(file,{secret=false}={}){
  assert.ok(path.isAbsolute(file)&&realpathSync(path.dirname(file))===path.dirname(file))
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW)
  try{
    const s=fstatSync(fd)
    assert.ok(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&s.size<=1024*1024)
    if(secret)assert.equal(s.mode&0o077,0)
    return readFileSync(fd,'utf8')
  }finally{closeSync(fd)}
}
export async function loadExplicitAuth({entry,target,patchFile,credentialFile,credentialRef,live}){
  const require=createRequire(entry)
  let providerConfig,secret
  try{
    const {parse}=await import(pathToFileURL(require.resolve('yaml')).href)
    providerConfig=selectProviderConfig(parse(privateRead(patchFile),{uniqueKeys:true}),target)
  }catch(e){throw Error(['EACCES','EPERM'].includes(e?.code)?'授权路由文件只读访问被拒绝':'无法解析唯一授权路由及模型强度；不尝试其他配置')}
  if(live)try{
    assert.ok(usable(credentialRef)&&path.isAbsolute(credentialFile))
    const {parseCredentialsDocument}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-credentials-local')).href)
    secret=parseCredentialsDocument(privateRead(credentialFile,{secret:true}),credentialFile).refs.get(credentialRef)
    assert.ok(usable(secret))
  }catch(e){throw Error(['EACCES','EPERM'].includes(e?.code)?'授权凭据文件只读访问被拒绝':'无法解析指定授权凭据引用；不尝试其他认证')}
  return {providerConfig,secret}
}
