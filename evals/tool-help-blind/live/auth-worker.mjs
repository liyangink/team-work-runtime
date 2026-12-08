// 仅可信外层调用。使用当前宿主的原生解析器；只选择明确批准的一条路由及其引用，不回显诊断对象。
import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {exactTarget} from '../core/targets.mjs'
const [hostRoot,home,profileDir,profile,provider,model,reasoningEffort]=process.argv.slice(2)
const check=(v,code='AUTH_UNRESOLVED')=>{if(!v)throw Object.assign(new Error(code),{code})}
function readOnly(file,{secret=false}={}){
  check(path.isAbsolute(file)&&fs.realpathSync(path.dirname(file))===path.dirname(file))
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
  try {const s=fs.fstatSync(fd);check(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&s.size>0&&s.size<2*1024*1024&&(!secret||!(s.mode&0o077)))
    const raw=fs.readFileSync(fd,'utf8'),after=fs.fstatSync(fd);check(after.ino===s.ino&&after.size===s.size&&after.mtimeMs===s.mtimeMs&&after.ctimeMs===s.ctimeMs);return raw
  } finally {fs.closeSync(fd)}
}
try {
  check(exactTarget({provider,model,reasoningEffort}),'LIVE_TARGET_UNAUTHORIZED')
  check(typeof profile==='string'&&/^[a-zA-Z0-9_.-]+$/.test(profile)&&!['.','..'].includes(profile)&&path.resolve(home,'profiles',profile)===profileDir&&fs.realpathSync(profileDir)===profileDir)
  const require=createRequire(path.join(hostRoot,'package.json')),imp=n=>import(pathToFileURL(require.resolve(n)).href)
  const {parse}=await imp('yaml'),doc=parse(readOnly(path.join(profileDir,'cordis.patch.yml')),{uniqueKeys:true})
  check(Array.isArray(doc),'LIVE_PROFILE_SHAPE')
  const entries=doc.filter(x=>x?.id==='llm-pi-ai'&&Object.hasOwn(x.config?.providers??{},provider))
  check(entries.length===1,'LIVE_ROUTE_NOT_UNIQUE')
  const route=entries[0].config.providers[provider],matches=route.models?.filter(m=>m.id===model)??[]
  check(route.api==='openai-completions'&&matches.length===1&&matches[0].reasoningEfforts?.[reasoningEffort]&&Object.keys(route).every(k=>['api','apiKeyEnv','baseURL','models'].includes(k)),'LIVE_ROUTE_SHAPE_UNSUPPORTED')
  const url=new URL(route.baseURL);check(url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&(!url.port||url.port==='443'),'LIVE_ROUTE_HTTPS_REQUIRED')
  check((url.hostname==='open.bigmodel.cn'||url.hostname==='api.z.ai')&&typeof matches[0].reasoningEfforts[reasoningEffort]==='string'&&matches[0].reasoningEfforts[reasoningEffort].length,'LIVE_ZAI_COMPAT_UNRESOLVED')
  check(typeof route.apiKeyEnv==='string'&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(route.apiKeyEnv),'LIVE_CREDENTIAL_REF_INVALID')
  const {parseCredentialsDocument}=await imp('@deepseek-ai/dsh-credentials-local'),file=path.join(home,'.credentials.yaml'),secret=parseCredentialsDocument(readOnly(file,{secret:true}),file).refs.get(route.apiKeyEnv)
  check(typeof secret==='string'&&secret.length>=12&&secret.trim()===secret&&!/[\r\n\0]/.test(secret),'LIVE_CREDENTIAL_UNRESOLVED')
  // fd 3 是父进程专用匿名管道；stdout/stderr 不承载任何真实配置。
  fs.writeFileSync(3,JSON.stringify({baseURL:url.href,credentialRef:route.apiKeyEnv,secret,model:matches[0].id,effort:reasoningEffort,compatibility:'zai-native-thinking'}))
} catch (e) {process.stderr.write((/^LIVE_[A-Z_]+$/.test(e.code)?e.code:'LIVE_AUTH_UNRESOLVED')+'\n');process.exitCode=1}
