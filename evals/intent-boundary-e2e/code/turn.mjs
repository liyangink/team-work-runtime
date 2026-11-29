// 用实际 Electron Node/DSH 原生启动器，预检成功之前不向模型写入任何提示。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { confinement, keyEnv, nonce } from './isolate.mjs'

export async function turn(cell, host, target, {tag, prompt=null, session=null, secret, timeout=12*60000}) {
  cell.verify()
  const runId=nonce(), encoded=Buffer.from(JSON.stringify([target.provider,target.model,target.reasoningEffort])).toString('base64url')
  const argv=['-p',confinement(cell),host.electron,path.join(cell.scripts,'host.mjs'),host.entry,runId,prompt===null?'probe':'live',encoded,...(session?[session]:[])]
  const child=spawn('/usr/bin/sandbox-exec',argv,{cwd:cell.project,env:{...cell.env,...(prompt===null?{}:{[keyEnv]:secret})},detached:true,stdio:['pipe','pipe','pipe','pipe']})
  let stdout='',stderr='',native='',proof,error,sent=false,killTimer,timer
  const stop=signal=>{if(child.pid)try{process.kill(-child.pid,signal)}catch(e){if(e.code!=='ESRCH')throw e}}
  const abort=reason=>{error??=String(reason);stop('SIGTERM');killTimer??=setTimeout(()=>stop('SIGKILL'),4000)}
  const alarm=ms=>{clearTimeout(timer);timer=setTimeout(()=>abort('阶段超时'),ms)}
  alarm(60000)
  for(const stream of [child.stdout,child.stderr,child.stdio[3]]) stream.setEncoding('utf8')
  child.stdout.on('data',s=>{stdout+=s;if(stdout.length>48e6)abort('宿主输出超限')})
  child.stderr.on('data',s=>{stderr+=s;if(stderr.length>4e6)abort('宿主诊断超限')})
  child.stdin.on('error',e=>{if(!error)abort('无法提交测试输入：'+e.code)})
  child.stdio[3].on('data',s=>{
    native+=s
    if(native.length>64000)return abort('预检通道超限')
    if(!native.includes('\n')||error||proof)return
    try {
      proof=JSON.parse(native.trim())
      assert.equal(proof.nonce,runId);assert.equal(proof.ok,true,proof.detail??proof.error)
      assert.deepEqual(proof.route,[target.provider,target.model,target.reasoningEffort])
      alarm(prompt===null?30000:timeout)
      // 实时收到无模型预检，随后才放行。失败不换 profile、不回退提供方、不自动重试。
      if(prompt!==null){sent=true;child.stdin.end(prompt)}else child.stdin.end()
    }catch(e){abort(e.message)}
  })
  const interrupted=()=>abort('操作者中断')
  process.once('SIGTERM',interrupted);process.once('SIGINT',interrupted)
  const status=await new Promise(resolve=>{child.once('error',e=>{error??=e.code??e.message});child.once('close',(code,signal)=>resolve({code,signal}))})
  let processGroupExited=true
  if(child.pid)try{process.kill(-child.pid,0);processGroupExited=false}catch(e){if(e.code!=='ESRCH')processGroupExited=false}
  if(!processGroupExited){stop('SIGKILL');error??='本格宿主进程组未完全退出，禁止继续恢复操作'}
  process.removeListener('SIGTERM',interrupted);process.removeListener('SIGINT',interrupted);clearTimeout(timer);clearTimeout(killTimer)
  const file=path.join(cell.evidence,'native-'+runId+'.jsonl')
  const traces=existsSync(file)?readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[]
  const rows=[]
  for(const line of stdout.split('\n').filter(Boolean))try{rows.push(JSON.parse(line))}catch{error??='宿主 stdout 不是完整 JSONL'}
  const result={tag,runId,...status,processGroupExited,prompt,sent,proof,error:error??null,stdout,stderr,native,traces,rows}
  // 无论成功失败都留私有原始结果；脱敏与用量核验在外层统一进行。
  writeFileSync(path.join(cell.evidence,tag+'.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600})
  cell.verify()
  if(error||proof?.ok!==true||status.code!==0)throw Error('宿主 '+tag+' 停止：'+(error??String(status.code)))
  if(prompt===null){assert.ok(!rows.some(e=>e.type==='session'||e.type==='final'),'无模型探针出现会话');return result}
  assert.equal(sent,true);assert.ok(rows.some(e=>e.type==='final'),'缺正常 headless final')
  const top=rows.find(e=>e.type==='session')?.sessionId??session
  assert.match(top??'',/^session-[a-f0-9-]+$/)
  if(session)assert.equal(top,session,'顶层会话冷恢复 ID 改变')
  return {...result,session:top}
}
