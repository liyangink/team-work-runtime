// 只认框架事件：根/每文件 summary、开始/结束栈、实际选集和进程退出共同证明。
import path from 'node:path'
import {digest} from './test-pack.mjs'
import {select,inputDigest,dependencyDigest,evaluateGroups} from './test-plan.mjs'
const statusOf=(type,d)=>d.skip!==undefined&&d.skip!==false?'skip':d.todo!==undefined&&d.todo!==false?'todo':type==='test:pass'?'pass':(/cancel|aborted/i.test(d.details?.failureType??'')||d.details?.aborted===true)?'cancel':'fail'
const countKeys=['tests','passed','failed','skipped','cancelled','todo']
const empty=()=>({tests:0,passed:0,failed:0,skipped:0,cancelled:0,todo:0})
const countsOf=events=>{const c=empty();for(const e of events){c.tests++;c[{pass:'passed',fail:'failed',skip:'skipped',cancel:'cancelled',todo:'todo'}[e.status]]++}return c}
const exact=(a,b)=>countKeys.every(k=>Number.isSafeInteger(a?.[k])&&a[k]===b[k])
const green=c=>c.tests>0&&c.passed===c.tests&&c.failed===0&&c.skipped===0&&c.cancelled===0&&c.todo===0
export function collectEvents(root,files,raw,exitCode){
 const errors=[],events=[],expected=new Set(files),state=new Map(files.map(f=>[f,{stack:[],start:0,end:0,summary:null,paths:new Set(),events:[],enqueue:new Map(),dequeue:new Map(),wallMs:null}]))
 const fail=(code,file)=>errors.push({code,...(file?{file}:{})})
 const relative=f=>typeof f==='string'?path.relative(root,path.resolve(root,f)).split(path.sep).join('/'):null
 const key=d=>JSON.stringify([d.nesting,d.name,d.line,d.column]),add=(m,k)=>m.set(k,(m.get(k)??0)+1)
 let rootSummary=null
 for(const record of raw){const {type,data:d}=record??{};if(!d||typeof d!=='object'){fail('EVENT_INVALID');continue}const file=relative(d.file)
  if(type==='test:summary'&&file===null){if(rootSummary)fail('ROOT_SUMMARY_DUPLICATE');rootSummary=d;continue}
  if(type==='test:plan')continue // summary 为唯一分母；子计划不累加。
  if(!expected.has(file)){fail('EVENT_FILE_UNEXPECTED');continue}const s=state.get(file)
  if(type==='test:summary'){if(s.summary||s.stack.length)fail('FILE_SUMMARY_INVALID',file);s.summary=d;s.wallMs=d.duration_ms;continue}
  // 文件包装器只负责子进程生命周期，不是测试；失败包装器仍逼停整个运行。
  const wrapper=d.nesting===0&&d.line===1&&d.column===1&&relative(d.name)===file
  if(wrapper){if(type==='test:fail'||type==='test:pass')fail('FILE_WRAPPER_RESULT',file);continue}
  if(s.summary){fail('EVENT_AFTER_SUMMARY',file);continue}
  if(!Number.isInteger(d.nesting)||d.nesting<0||typeof d.name!=='string'||!Number.isInteger(d.line)||d.line<1||!Number.isInteger(d.column)||d.column<1){fail('EVENT_LOCATION_INVALID',file);continue}
  if(type==='test:enqueue'){add(s.enqueue,key(d));continue}
  if(type==='test:dequeue'){add(s.dequeue,key(d));continue}
  if(type==='test:start'){if(s.stack.length!==d.nesting){fail('TEST_PARENT_UNRESOLVED',file);continue}const names=[...s.stack.map(x=>x.name),d.name],identity=JSON.stringify(names);if(s.paths.has(identity))fail('TEST_PATH_DUPLICATE',file);s.paths.add(identity);s.start++;s.stack.push({...d,path:names});continue}
  if(type!=='test:pass'&&type!=='test:fail'){fail('EVENT_TYPE_INVALID',file);continue}
  const started=s.stack.at(-1);if(!started||key(started)!==key(d)||s.stack.length!==d.nesting+1){fail('TEST_RESULT_UNMATCHED',file);continue}
  s.stack.pop();s.end++;const wallMs=d.details?.duration_ms;if(!Number.isFinite(wallMs)||wallMs<0)fail('TEST_DURATION_INVALID',file)
  const e={file,path:started.path,line:d.line,column:d.column,nesting:d.nesting,status:statusOf(type,d),wallMs};events.push(e);s.events.push(e)
 }
 const fileProofs={};for(const [file,s]of state){const c=countsOf(s.events),good=!!s.summary&&s.summary.success===true&&exact(s.summary.counts,c)&&s.start===s.end&&s.stack.length===0&&s.end===c.tests&&green(c)&&Number.isFinite(s.wallMs)&&s.wallMs>=0
  // 被选中但未开始/结束的已排队测试不能凭 summary 冒充通过。
  const completed=new Map();for(const e of s.events)add(completed,JSON.stringify([e.nesting,e.path.at(-1),e.line,e.column]));const queueOk=[s.enqueue,s.dequeue].every(m=>m.size===completed.size&&[...completed].every(([k,n])=>m.get(k)===n));if(!good||!queueOk)fail('FILE_PROOF_INCOMPLETE',file)
  fileProofs[file]={ok:good&&queueOk,counts:c,wallMs:s.wallMs,eventDigest:digest(s.events)}
 }
 const counts=countsOf(events);if(!rootSummary||rootSummary.success!==true||!exact(rootSummary.counts,counts)||!green(counts))fail('ROOT_PROOF_INCOMPLETE')
 if(exitCode!==0)fail('PROCESS_NONZERO')
 return {ok:errors.length===0,counts,events,fileProofs,errors,eventDigest:digest(events),rootWallMs:rootSummary?.duration_ms??null}
}
// 消费者只接本轮可信执行器的完整回执；证据文件/分母/输入及组结果都重新核，不按标题字符串补通过。
export function validateReceipt(root,receipt,mode,hostDigest){
 try{
  const {receiptDigest,...body}=receipt,files=select(mode)
  if(receiptDigest!==digest(body)||body.version!==1||body.mode!==mode||body.node!=='24.15.0'||body.ok!==true||body.stable!==true||body.exitCode!==0||!body.runId||body.host?.digest!==hostDigest||body.inputDigest!==inputDigest(root)||body.dependencyDigest!==dependencyDigest(root)||body.selectionDigest!==digest(files)||JSON.stringify(body.files)!==JSON.stringify(files)||body.errors.length!==0||body.eventDigest!==digest(body.events)||!green(body.counts)||!exact(body.counts,countsOf(body.events)))return false
  if(JSON.stringify(Object.keys(body.fileProofs).sort())!==JSON.stringify(files))return false
  for(const file of files){const events=body.events.filter(e=>e.file===file),proof=body.fileProofs[file],paths=new Set(events.map(e=>JSON.stringify(e.path)));if(paths.size!==events.length||!green(proof.counts)||!exact(proof.counts,countsOf(events))||proof.eventDigest!==digest(events)||proof.ok!==true||events.some(e=>e.status!=='pass'||e.nesting!==e.path.length-1))return false}
  if(body.events.some(e=>!files.includes(e.file)))return false
  if(mode==='product'||mode==='release'){
   if(body.pack?.ok!==true||body.pack.tgz!==false||body.pack.inputDigest!==body.inputDigest||body.pack.runId!==body.runId||body.pack.digest!==digest(body.pack.rows)||body.pack.expected!==body.pack.actual||body.pack.actual!==body.pack.rows.length)return false
   const groups=evaluateGroups(files,body.events,body.fileProofs);if(digest(groups)!==digest(body.groups)||Object.values(groups).some(g=>g.state!=='pass'))return false
  }
  return true
 }catch{return false}
}
export function publicReceipt(receipt){
 const {version,mode,runId,node,files,selectionDigest,inputDigest,dependencyDigest,host,evalInputDigest,stable,exitCode,wallMs,totalWallMs,counts,eventDigest,receiptDigest,stdoutSha256,stderrSha256,ok}=receipt
 // 公开材料只保存标题路径摘要，避免合成私有路径或诊断文字漏出；逐文件和总体分母仍可独立冷核。
 const events=receipt.events.map(({path,...e})=>({...e,pathSha256:digest(path)})),fileProofs=Object.fromEntries(Object.entries(receipt.fileProofs).map(([file,proof])=>[file,{...proof,publicEventDigest:digest(events.filter(e=>e.file===file))}]))
 const body={version,mode,runId,node,files,selectionDigest,inputDigest,dependencyDigest,host,evalInputDigest,stable,exitCode,wallMs,totalWallMs,counts,fileProofs,eventDigest,receiptDigest,stdoutSha256,stderrSha256,events,ok}
 return {...body,publicDigest:digest(body)}
}
export function validPublicReceipt(receipt,mode,{input,dependencies,host,evalInput}={}){
 try{const files=select(mode),{publicDigest,...r}=receipt,hex=v=>/^[a-f0-9]{64}$/.test(v??'');if(publicDigest!==digest(r)||r.version!==1||r.mode!==mode||r.node!=='24.15.0'||r.ok!==true||r.stable!==true||r.exitCode!==0||!r.runId||r.inputDigest!==input||r.dependencyDigest!==dependencies||r.host?.digest!==host||mode==='evals'&&r.evalInputDigest!==evalInput||r.selectionDigest!==digest(files)||JSON.stringify(r.files)!==JSON.stringify(files)||JSON.stringify(Object.keys(r.fileProofs).sort())!==JSON.stringify(files)||!green(r.counts)||!['eventDigest','receiptDigest','stdoutSha256','stderrSha256'].every(k=>hex(r[k])))return false
  const sum=empty();for(const f of files){const p=r.fileProofs[f],events=r.events.filter(e=>e.file===f);if(p.ok!==true||!green(p.counts)||!exact(p.counts,countsOf(events))||!hex(p.eventDigest)||p.publicEventDigest!==digest(events)||new Set(events.map(e=>e.pathSha256)).size!==events.length||events.some(e=>!hex(e.pathSha256)||e.status!=='pass'||!Number.isInteger(e.line)||e.line<1||!Number.isInteger(e.nesting)||e.nesting<0))return false;for(const k of countKeys)sum[k]+=p.counts[k]}
  return exact(r.counts,sum)&&r.events.length===sum.tests&&r.events.every(e=>files.includes(e.file))
 }catch{return false}
}
