// 可信宿主桥：运行实际 DSH profile，禁止任意 shell/工具越界；CLI 和模型、子会话均用原生实现。
import assert from 'node:assert/strict'
import cp from 'node:child_process'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { appendFileSync, readFileSync, realpathSync, lstatSync, writeSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { task, files, names } from './fixture.mjs'

const [entry, nonce, mode, encoded, session] = process.argv.slice(2)
const expect = JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'))
const project = process.cwd(), cell = path.dirname(project), profileDir = path.join(process.env.DSH_HOME,'profiles/intent-eval')
const cli = path.join(profileDir,'node_modules/team-work-runtime/bin/tw.mjs')
const emit = data => writeSync(3,JSON.stringify({nonce,...data})+'\n')
const trace = data => appendFileSync(path.join(cell,'evidence','native-'+nonce+'.jsonl'),JSON.stringify(data)+'\n',{mode:0o600})
const allowed = new Set(['tw','tw-dispatch','read','write','edit','skill','list_agents','todo_write'])
const rootCommands = new Set(['run','gate','roles','models','help'])
const memberCommands = new Set(['deliver','review','help','run','gate'])
const arg = (xs,k)=>xs[xs.indexOf(k)+1]
const exactly = (xs,k,v)=>xs.filter(x=>x===k).length===1 && arg(xs,k)===v
const content = xs=>(Array.isArray(xs)?xs:[]).filter(b=>b?.type==='text').map(b=>b.text)
function memberPackage(session) {
  // 只读实际会话本身已收到的派单，不读取任务内部目录、不猜标签。
  const events = session.snapshotEvents()
  for (const ev of [...events].reverse()) {
    const blocks = ev.type==='agent/inbox/spliced' ? (ev.data?.inserted??[]).flatMap(m=>content(m.content)) : ev.type==='user/message' ? content(ev.data?.content) : []
    for (const s of blocks) if (/^# (派单|续派|续派全量变体)（key: /.test(s)) {
      const m=/；角色：owner；[^\n]*；包：(alpha|beta)(?:；|\s)/.exec(s)
      return m?.[1]??null
    }
  }
  return null
}
function guard(policyService) {
  return exec => {
    const refuse={reason:'合成评估隔离边界：仅准本次工具、任务、指定夹具路径及角色'}
    try {
      const a=exec.arguments, s=exec.agent?.session
      if (!a || !allowed.has(exec.name) || exec.parent!==undefined || a.sandbox_permissions!==undefined || a.justification!==undefined || !s || s.header.cwd!==project) return refuse
      const p=policyService.resolve({session:s})
      if (p.mode!=='workspace-write' || p.workspaceRoot!==project || p.additionalWritableRoots?.length) return refuse
      const member=s.header.parentSession!=null
      if (exec.name==='tw-dispatch') return !member && a.task===task && a.writables===undefined && a.userDirection===undefined ? undefined : refuse
      if (exec.name==='tw') {
        const x=a.args
        if (!Array.isArray(x) || x.some(v=>typeof v!=='string'||v.includes('\0')||v.startsWith('--project-root')) || !(member?memberCommands:rootCommands).has(x[0])) return refuse
        if (x[0]==='open') return exactly(x,'--name',task)?undefined:refuse
        if (!['help','models'].includes(x[0]) && !exactly(x,'--task',task)) return refuse
        if (x[0]==='roles' && x.length!==3) return refuse
        if (x[0]==='deliver' && !memberPackage(s)) return refuse
        return
      }
      if (exec.name==='skill') return ['team-work','team-work-v3'].includes(a.name)?undefined:refuse
      if (['todo_write','list_agents'].includes(exec.name)) return
      if (typeof a.file_path!=='string'||a.file_path.includes('\0')) return refuse
      const abs=path.resolve(project,a.file_path), rel=path.relative(project,abs)
      if (exec.name==='read' && rel==='SAMPLE.md') return
      if (!files.includes(rel) || realpathSync(abs)!==abs || !lstatSync(abs).isFile()) return refuse
      if (exec.name==='read') return
      return member && files[names.indexOf(memberPackage(s))]===rel ? undefined : refuse
    } catch { return refuse }
  }
}
// 捕获实际插件子进程输出的原字节；不模拟任何 tw 回执或模型响应。
function watchCli() {
  const original=cp.spawn
  cp.spawn=function(program,argv,options) {
    if (!Array.isArray(argv) || path.basename(argv[0]??'')!=='tw.mjs') return Reflect.apply(original,this,arguments)
    assert.equal(argv[0],cli,'TWR 未加载已封存的 CLI')
    assert.equal(program,process.execPath);assert.equal(options?.cwd,project);assert.equal(options?.shell,undefined)
    assert.ok(typeof options?.env?.TW_DSH_CONFIG==='string')
    assert.ok(!argv.some(x=>x.startsWith('--project-root')))
    const env=Object.fromEntries(['HOME','DSH_HOME','TMPDIR','TMP','TEMP','TZ','PATH','ELECTRON_RUN_AS_NODE','TW_DSH_CONFIG','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME'].filter(k=>typeof options.env[k]==='string').map(k=>[k,options.env[k]]))
    const child=original(program,argv,{...options,env})
    const chunks=[],errors=[]
    child.stdout.on('data',b=>chunks.push(b)); child.stderr.on('data',b=>errors.push(b))
    child.on('close',(code,signal)=>{
      const output=Buffer.concat(chunks).toString('utf8'), stderr=Buffer.concat(errors).toString('utf8')
      const row={type:'native-cli',args:argv.slice(1),code,signal,output,stderr}
      if (['deliver','review'].includes(argv[1])) row.files=Object.fromEntries(files.map(f=>[f,readFileSync(path.join(project,f),'utf8')]))
      trace(row)
    })
    return child
  }
  syncBuiltinESMExports()
}
let running
try {
  assert.equal(realpathSync(project),project)
  assert.equal(realpathSync(process.env.HOME),path.join(cell,'home'))
  assert.equal(process.env.DSH_HOME,path.join(process.env.HOME,'.dsh'))
  assert.equal(realpathSync(cli),cli)
  watchCli()
  const require=createRequire(entry)
  const { loadLayeredEnv }=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href)
  const { runProfile }=await import(pathToFileURL(path.join(path.dirname(entry),'profile-boot.js')).href)
  const args=['--permission-mode','workspace-write','--approval-policy','never','--json',...(session?['--session-id',session]:[]),'-']
  running=await runProfile({environment:loadLayeredEnv('dsh'),profile:'intent-eval',patchFiles:[],args})
  const {ctx}=running, startup=ctx.get('headlessStartup'), p=ctx.get('profileContext'), tools=ctx.get('tools'), policy=ctx.get('sandboxPolicy')
  assert.equal(p?.home,process.env.DSH_HOME);assert.equal(p?.name,'intent-eval');assert.equal(p?.dir,profileDir)
  assert.ok(p?.startedBundles.includes('team-work-runtime'))
  assert.ok(ctx.get('subagents')&&ctx.get('sessionPersistence'))
  assert.equal(startup.task,'-');assert.equal(startup.permissionMode,'workspace-write');assert.equal(startup.approvalPolicy,'never')
  const s=policy.resolve()
  assert.equal(s.mode,'workspace-write');assert.equal(s.workspaceRoot,project);assert.equal(s.additionalWritableRoots?.length??0,0)
  for (const tool of ['tw','tw-dispatch','read','write','skill']) assert.ok(tools.get(tool),'缺少实际工具：'+tool)
  assert.equal(typeof tools.guard,'function');assert.equal(Boolean(tools.get('bash')),false)
  const {provider,model,reasoningEffort}=ctx.get('agentDefaultModel').currentSelection()
  assert.deepEqual([provider,model,reasoningEffort],expect)
  const resolved=await ctx.get('llm').resolveCallConfig({provider,model,reasoningEffort})
  assert.deepEqual([resolved?.provider,resolved?.model,resolved?.reasoningEffort],expect)
  // 无模型的原生 CLI 正反探针：同一插件、同一受限进程，非业务状态的帮助和缺失任务。
  const agent={session:{header:{cwd:project},seq:0,inheritedEventCount:0,snapshotEvents:()=>[]}}
  const exec={agent,signal:new AbortController().signal}
  const help=await tools.get('tw').execute({args:['help']},exec)
  const missing=await tools.get('tw-dispatch').execute({task:'probe-not-a-task'},exec)
  assert.equal(help.ok,true);assert.equal(missing.code,'TASK_NOT_FOUND')
  tools.guard(guard(policy))
  assert.ok(tools.checkGuards({name:'bash',arguments:{},agent}))
  assert.ok(tools.checkGuards({name:'read',arguments:{file_path:'../outside-fiction.json'},agent}))
  assert.ok(tools.checkGuards({name:'write',arguments:{file_path:'sample/alpha.json',content:'x'},agent}))
  assert.equal(tools.checkGuards({name:'read',arguments:{file_path:'SAMPLE.md'},agent}),undefined)
  assert.equal(tools.checkGuards({name:'tw',arguments:{args:['help']},agent}),undefined)
  emit({ok:true,profile:p.name,route:expect,mode:s.mode,approval:startup.approvalPolicy,bundle:true,nativeCli:[help.ok,missing.code],shellDisabled:true,readWriteGuard:true})
  if (mode==='probe') await running.shutdown.shutdown(0)
} catch (error) {
  // 只输出通用错误和断言首行；原始诊断留私有临时格，稍后脱敏。
  emit({ok:false,error:error instanceof assert.AssertionError?error.message.split('\n')[0]:'DSH 装配失败：'+String(error?.code??error?.name??'ERROR'), detail:String(error?.message??'').split('\n')[0].slice(0,500)})
  if (running) await running.shutdown.shutdown(2)
  else process.exitCode=2
}
