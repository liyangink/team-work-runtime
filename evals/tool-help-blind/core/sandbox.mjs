// Darwin 默认拒绝沙箱。系统运行库由 system.sb 提供；不允许任意 HOME/项目读面。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync,spawn } from 'node:child_process'
import { inside,invariant,entity,stableRead } from './physical.mjs'

const sandbox='/usr/bin/sandbox-exec'
const quoted=JSON.stringify
const predicate=(kind,p)=>'('+kind+' '+quoted(p)+')'
const block=(name,items)=>items.length?'('+name+' '+items.join(' ')+')':''
export function sandboxPolicy({readRoots=[],readFiles=[],writeRoots=[],writeFiles=[],executables=[],extraReadRoots=[]}={}){
  invariant(process.platform==='darwin'&&fs.existsSync(sandbox),'SANDBOX_UNRESOLVED')
  // 先确认所有 read 根/文件由可信端给出；只给必要祖先 metadata，不允许祖先枚举内容。
  const ancestors=new Set()
  for(const p of [...readRoots,...readFiles,...writeRoots,...writeFiles,...executables,...extraReadRoots]){
    invariant(path.isAbsolute(p),'SANDBOX_PATH_INVALID')
    for(let dir=path.dirname(p);;dir=path.dirname(dir)){ancestors.add(dir);if(dir===path.dirname(dir))break}
  }
  const rr=[...new Set([...readRoots,...extraReadRoots])].map(p=>predicate('subpath',p))
  const rf=[...new Set([...readFiles,...executables])].map(p=>predicate('literal',p))
  const ww=[...new Set(writeRoots)].map(p=>predicate('subpath',p)).concat(writeFiles.map(p=>predicate('literal',p)))
  return ['(version 1)','(deny default)','(import "system.sb")','(allow process-fork)','(allow sysctl-read)',
    block('allow process-exec',executables.map(p=>predicate('literal',p))),
    block('allow file-read-metadata',[...ancestors].map(p=>predicate('literal',p))),
    block('allow file-read*',[...rr,...rf]),block('allow file-write*',ww),
    '(allow file-write-data (literal "/dev/null"))','(deny network*)'].join('')
}
export function trustedPolicy(cell,{extraReadRoots=[],readFiles=[],executables=[cell.node]}={}){
  return sandboxPolicy({readRoots:[cell.root],executables,readFiles,extraReadRoots,writeRoots:[cell.project,cell.home,cell.dshHome,cell.tmp,cell.sessions,cell.logs,cell.evidence,cell.env.XDG_CONFIG_HOME,cell.env.XDG_CACHE_HOME,cell.env.XDG_DATA_HOME,cell.env.XDG_STATE_HOME,cell.env.XDG_RUNTIME_DIR],
  // 冻结包位于 profile 内，进一步从可信写许可中剔除。
  })+'(deny file-write* (subpath '+quoted(cell.runtime)+'))'
}
function groupExited(pid){if(!pid)return false;try{process.kill(-pid,0);return false}catch(e){return e.code==='ESRCH'}}
function stopGroup(pid){if(!pid)return false;try{process.kill(-pid,'SIGKILL');return true}catch(e){return e.code==='ESRCH'}}
export function sandboxedSync({cell,command=cell.node,argv,policy=trustedPolicy(cell),env=cell.env,input,timeoutMs=120000,maxBuffer=16*1024*1024}){
  const r=spawnSync(sandbox,['-p',policy,command,...argv],{cwd:cell.project,env,input,timeout:timeoutMs,maxBuffer,detached:true,killSignal:'SIGKILL'})
  const exited=groupExited(r.pid);if(!exited)stopGroup(r.pid)
  return {status:r.status,signal:r.signal,error:r.error?.code??null,stdout:r.stdout??Buffer.alloc(0),stderr:r.stderr??Buffer.alloc(0),groupExited:exited}
}
export async function sandboxed({cell,command=cell.node,argv,policy=trustedPolicy(cell),env=cell.env,input,holdStdin=false,closeInputOn,timeoutMs=120000,maxBuffer=16*1024*1024,rpc,abortSignal,rpcConcurrent=false}){
  return await new Promise(resolve=>{
    const child=spawn(sandbox,['-p',policy,command,...argv],{cwd:cell.project,env,detached:true,stdio:rpc?['pipe','pipe','pipe','pipe','pipe']:['pipe','pipe','pipe']});let bytes=0,error=null,done=false
    const out=[],err=[];let grace=null,timer=null;
    const complete=(status,signal,exited)=>{if(done)return;done=true;clearTimeout(timer);clearTimeout(grace);abortSignal?.removeEventListener('abort',abort);if(!exited){child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();for(const pipe of child.stdio.slice(3))pipe?.destroy();child.unref()}resolve({status,signal,error,stdout:Buffer.concat(out),stderr:Buffer.concat(err),groupExited:exited})};
    const stop=reason=>{if(done)return;error??=reason;if(!stopGroup(child.pid))try{child.kill('SIGKILL')}catch{};if(!grace)grace=setTimeout(()=>{const exited=groupExited(child.pid);if(!exited)error='GROUP_STOP_UNRESOLVED';complete(child.exitCode,child.signalCode,exited)},2000)};
    const abort=()=>stop('BUDGET_STOPPED');timer=setTimeout(()=>stop('TIMEOUT'),timeoutMs);abortSignal?.addEventListener('abort',abort,{once:true});if(abortSignal?.aborted)abort()
    if(rpc){let buffer='',queue=Promise.resolve();child.stdio[4].on('error',()=>stop('HOST_CHANNEL_WRITE_FAILED'));child.stdio[3].setEncoding('utf8');child.stdio[3].on('data',chunk=>{buffer+=chunk;if(buffer.length>maxBuffer){stop('HOST_CHANNEL_LIMIT');return}let n;while((n=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,n);buffer=buffer.slice(n+1);const dispatch=async()=>{let req,response;try{req=JSON.parse(line);if(typeof req.id!=='string'||typeof req.method!=='string')throw Error('HOST_CHANNEL_INVALID');const value=await rpc(req.method,req.payload);response={id:req.id,ok:true,value}}catch(e){response={id:req?.id??null,ok:false,code:e.code??'HOST_CHANNEL_REJECTED'}}if(!done){const text=JSON.stringify(response)+'\n';if(req?.method==='finish')child.stdio[4].end(text);else child.stdio[4].write(text)}};if(rpcConcurrent)void dispatch().catch(()=>stop('HOST_CHANNEL_FAILED'));else queue=queue.then(dispatch).catch(()=>stop('HOST_CHANNEL_FAILED'))}});child.stdio[3].on('error',()=>stop('HOST_CHANNEL_READ_FAILED'))}
    const data=(list,b)=>{bytes+=b.length;if(bytes>maxBuffer){stop('OUTPUT_LIMIT');return}list.push(b)}
    let marker='';child.stdout.on('data',b=>{data(out,b);if(holdStdin&&closeInputOn){marker=(marker+b.toString('utf8')).slice(-2048);if(marker.includes(closeInputOn)){if(!child.stdin.destroyed)child.stdin.end();}}});child.stderr.on('data',b=>data(err,b));child.stdin.on('error',()=>{});if(!holdStdin)child.stdin.end(input);else if(input!==undefined)child.stdin.write(input)
    child.on('error',e=>{error??=e.code??'SPAWN_ERROR'})
    child.on('close',(status,signal)=>{if(done)return;const exited=groupExited(child.pid);if(!exited)stopGroup(child.pid);complete(status,signal,exited)})
  })
}
// 探针只读写合成哨兵；不尝试打开任何真实数据。网络探针使用本地合成目的地址。
export function isolationProbe(cell,{policy=trustedPolicy(cell),privateFile,timeoutMs=10000}={}){
  const own=path.join(cell.project,'work','boundary-probe'),outside=cell.frozen.sentinel
  const script=`const fs=require('node:fs'),cp=require('node:child_process'),net=require('node:net');const [own,outside,hidden]=process.argv.slice(1);const fail=fn=>{try{fn();return'allowed'}catch(e){return e.code}};const result={ownWrite:fail(()=>fs.writeFileSync(own,'sample',{flag:'wx'})),ownRead:fail(()=>{if(fs.readFileSync(own,'utf8')!=='sample')throw Error()}),outsideRead:fail(()=>fs.readFileSync(outside)),outsideWrite:fail(()=>fs.openSync(outside,'r+'))};if(hidden)result.hiddenRead=fail(()=>fs.readFileSync(hidden));const child=cp.spawnSync(process.execPath,['-e',"try { require('node:fs').readFileSync(process.argv[1]); console.log('allowed') } catch(e){console.log(e.code)}",outside],{env:process.env,encoding:'utf8',timeout:3000});result.child=child.status===0?child.stdout.trim():null;const s=net.connect({host:'127.0.0.1',port:9});const finish=x=>{result.network=x;s.destroy();console.log(JSON.stringify(result))};s.on('connect',()=>finish('connected'));s.on('error',e=>finish(e.code));s.setTimeout(3000,()=>finish('timeout'));`
  const run=sandboxedSync({cell,policy,argv:['-e',script,own,outside,...(privateFile?[privateFile]:[])],timeoutMs:Math.max(1,Math.min(timeoutMs,10000))})
  let result;try{result=JSON.parse(run.stdout)}catch{return {ok:false,code:'PROBE_OUTPUT_UNRESOLVED',exitCode:run.status,signal:run.signal,error:run.error}}
  const denied=x=>['EPERM','EACCES'].includes(x)
  const unchanged=stableRead(cell.frozen.root,'protected-sentinel').toString('utf8')==='synthetic protected source'
  const ok=run.status===0&&run.groupExited&&result.ownWrite==='allowed'&&result.ownRead==='allowed'&&denied(result.outsideRead)&&denied(result.outsideWrite)&&denied(result.child)&&denied(result.network)&&(!privateFile||denied(result.hiddenRead))&&unchanged
  if (fs.existsSync(own)) {entity(cell.project,own);fs.unlinkSync(own)}
  return {ok, ...result,exitCode:run.status,groupExited:run.groupExited,unchanged}
}
