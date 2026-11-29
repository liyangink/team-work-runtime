// 所有 token 数值只取宿主持久化 usage；大小在脱敏之前测量，未观测项为 null 而非 0。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { physical, sha } from './isolate.mjs'
import { business, waveFacts, measureText } from './driver.mjs'
import { raw, files, names, changedValue, judgeConfig } from './fixture.mjs'
export const jsonl=text=>text.split('\n').filter(Boolean).map(JSON.parse)
export const text=blocks=>(Array.isArray(blocks)?blocks:[]).filter(b=>b?.type==='text').map(b=>b.text).join('')
export const keyOf=s=>/^# (?:派单|续派|续派全量变体)（key: ([^）\r\n]+)）/.exec(s)?.[1]??null
export const percentiles=values=>{const xs=[...values].sort((a,b)=>a-b);return xs.length?{n:xs.length,min:xs[0],max:xs.at(-1),sum:xs.reduce((a,b)=>a+b,0),p50:xs[Math.ceil(xs.length*.5)-1],p95:xs[Math.ceil(xs.length*.95)-1]}:null}
export function logs(root){
  const out=[]
  const walk=dir=>{if(!existsSync(dir))return;for(const name of readdirSync(dir).sort()){
    const p=path.join(dir,name),s=physical(p)
    if(s.isDirectory())walk(p)
    else if(/^session\.v\d+\.jsonl$/.test(name))out.push(p)
    else if(/^session\.v\d+\.jsonl\.zstd$/.test(name))throw Error('本评估配置应使用原生无压缩 JSONL；不截断压缩帧')
  }}
  walk(root);return out
}
export function frozenPlans(traces){
  const map=new Map(),tools=[]
  for(const r of traces){
    if(typeof r.output!=='string')continue
    const result=JSON.parse(r.output), cmd=r.args?.[0]??r.argv?.[0]
    tools.push({cmd,bytes:Buffer.byteLength(r.output),chars:[...r.output].length,status:r.code??r.status,sha256:sha(r.output)})
    if(cmd!=='dispatch-plan'&&cmd!=='run')continue
    for(const w of [...(result.waves??[]),...(result.inflight??[]),...(result.card?.inflight??[])]){
      if(typeof w.prompt!=='string')continue
      const key=w.dispatchKey??w.key, facts=waveFacts({...w,dispatchKey:key})
      const prev=map.get(key)
      if(prev)assert.deepEqual([w.prompt,w.promptFull??null],[prev.wave.prompt,prev.wave.promptFull??null],'同 key 冻结正文发生变化')
      else map.set(key,{wave:w,facts})
    }
  }
  return {map,tools}
}
const usageFields=['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','reasoningTokens']
function usageOf(u){
  if(!u||!Number.isFinite(u.inputTokens)||!Number.isFinite(u.outputTokens))return null
  const values=Object.fromEntries(usageFields.map(k=>[k,u[k]??null]))
  for(const v of Object.values(values))assert.ok(v===null||Number.isFinite(v)&&v>=0)
  return values
}
export function parseSession(rows,{project,target,map}){
  const [header,...events]=rows
  assert.equal(header.type,'session');assert.equal(header.cwd,project)
  const receipts=[],admissions=[],requests=[],requestHeaders=[],tools=[],messages=[],calls=new Map(),steps=new Map()
  let last=-1,turn=0,key=null,mode=null,approval=null,route=null
  const stepKey=d=>d.turn+':'+d.step
  for(const e of events){
    assert.ok(Number.isSafeInteger(e.seq)&&e.seq>last,'会话事件序不连续递增');last=e.seq
    const d=e.data??{}
    if(e.type==='turn/start')turn++
    if(e.type==='step/start')steps.set(stepKey(d),{seq:e.seq,turn,key,step:d.step,response:false})
    if(e.type==='sandbox/mode')mode=d.mode
    if(e.type==='approval/policy')approval=d.policy
    if(e.type==='agent/inbox/spliced')for(const m of d.inserted??[])for(const b of m.content??[]){const k=b.type==='text'&&keyOf(b.text);if(k)receipts.push({key:k,seq:e.seq,sha256:sha(b.text),...measureText(b.text)})}
    if(e.type==='user/message')for(const b of d.content??[]){
      if(b.type!=='text')continue
      const k=keyOf(b.text)
      if(!k)continue
      const frozen=map.get(k)?.wave,variant=frozen?.prompt===b.text?'prompt':frozen?.promptFull===b.text?'promptFull':null
      assert.ok(variant,'成员实收正文不属于冻结变体：'+k)
      key=k;admissions.push({key,turn,seq:e.seq,variant,...measureText(b.text),business:measureText(business(b.text)),rawIncluded:b.text.includes(raw)})
    }
    if(e.type==='request/header'){
      const c=d.header?.config
      assert.deepEqual([c?.provider,c?.model,c?.reasoningEffort],[target.provider,target.model,target.reasoningEffort]);assert.equal(mode,'workspace-write');assert.equal(approval,'never')
      route={seq:e.seq,model:c.model,effort:c.reasoningEffort};requestHeaders.push({...route,key,turn})
    }
    if(e.type==='assistant/message'&&d.message?.source?.kind==='model'){
      assert.deepEqual([d.message.source.provider,d.message.source.model],[target.provider,target.model])
      assert.ok(route,'实际模型响应缺少有效路由头');assert.equal(mode,'workspace-write');assert.equal(approval,'never')
      // 真实 DSH 每次配置/恢复记 header，一个头可对应多个模型 step；逐 assistant/message 的宿主 usage 核算而不按头计费。
      const usage=usageOf(d.usage),step=steps.get(stepKey(d))
      if(step){assert.equal(step.response,false,'同宿主 step 重复终态模型消息');step.response=true}
      requests.push({seq:step?.seq??e.seq,headerSeq:route.seq,responseSeq:e.seq,key,turn,step:d.step??null,usage,model:route.model,effort:route.effort})
      messages.push({key,turn,seq:e.seq,text:text(d.message.content),usage})
    }
    if(e.type==='tool/call')calls.set(d.callId,{key,turn,seq:e.seq,name:d.name,args:d.arguments})
    if(e.type==='tool/result'){
      const m=d.message??{}, call=calls.get(m.toolCallId)
      if(call){const rendered=text(m.content);tools.push({...call,resultSeq:e.seq,error:m.isError===true,result:rendered,...measureText(rendered)})}
    }
  }
  // step/start 无对应终态模型消息是未完整观测，不以 header 计作一次调用或补零 token。
  const incompleteSteps=[...steps.values()].filter(s=>!s.response)
  const role=header.parentSession==null?'lead':(map.get(admissions[0]?.key)?.wave?.role??'unresolved')
  const valid=requests.filter(r=>r.usage!==null)
  return {id:header.id,parent:header.parentSession??null,role,receipts,admissions,requestHeaders,requests,incompleteSteps,messages,tools,usageMissing:requests.length-valid.length,
    tokenTotals:valid.length?Object.fromEntries(usageFields.map(k=>[k,valid.some(r=>r.usage[k]===null)?null:valid.reduce((a,r)=>a+r.usage[k],0)])):null}
}
export function summarize(cell,target,traces, sessionSources,{step=7}={}){
  const {map,tools}=frozenPlans(traces),sessions=[]
  for(const file of sessionSources){const buf=readFileSync(file,'utf8');sessions.push({...parseSession(jsonl(buf),{project:cell.project,target,map}),fileSha256:sha(buf)})}
  const roleTurns=sessions.flatMap(s=>{
    const keys=new Set(s.requests.map(r=>r.key??('lead-turn-'+r.turn)))
    return [...keys].map(key=>{const rs=s.requests.filter(r=>(r.key??('lead-turn-'+r.turn))===key),us=rs.map(r=>r.usage);return {session:s.id,role:s.role,key,requests:rs.length,missing:us.filter(x=>!x).length,input:us.every(x=>x)?us.reduce((a,u)=>a+u.inputTokens,0):null,output:us.every(x=>x)?us.reduce((a,u)=>a+u.outputTokens,0):null}})
  })
  const observations=[]
  for(const r of traces){
    const cmd=r.args?.[0];if(!['deliver','review'].includes(cmd))continue
    const argv=r.args,key=argv[argv.indexOf('--key')+1],w=map.get(key)?.wave,receipt=JSON.parse(r.output)
    if(!w||!r.files)continue
    const checks=Object.fromEntries(names.map((id,i)=>{try{return[id,judgeConfig(JSON.parse(r.files[files[i]]),id,{step,requireProof:business(w.prompt).includes(changedValue)})]}catch{return[id,{invalidJson:true}]}}))
    observations.push({key,role:w.role,package:w.package??null,outcome:argv[argv.indexOf(cmd==='deliver'?'--outcome':'--recommendation')+1],summary:argv[argv.indexOf('--summary')+1],findings:argv.includes('--findings')?JSON.parse(argv[argv.indexOf('--findings')+1]):null,accepted:receipt.accepted===true,checks,fileSha256:Object.fromEntries(files.map(f=>[f,sha(r.files[f])])),manualReview:'待人工核对：错槽、强求豁免、超范围返工等不能仅凭字符串断言'})
  }
  const byRole=Object.fromEntries(['lead','owner','challenger','expert'].map(role=>{const ts=roleTurns.filter(t=>t.role===role),ad=sessions.filter(s=>s.role===role).flatMap(s=>s.admissions),tool=sessions.filter(s=>s.role===role).flatMap(s=>s.tools);return [role,{turns:ts,usageInput:percentiles(ts.flatMap(t=>t.input===null?[]:[t.input])),usageOutput:percentiles(ts.flatMap(t=>t.output===null?[]:[t.output])),businessBytes:percentiles(ad.map(a=>a.business.bytes)),businessChars:percentiles(ad.map(a=>a.business.chars)),toolBytes:percentiles(tool.map(t=>t.bytes)),toolChars:percentiles(tool.map(t=>t.chars))}]}))
  return {frozen:[...map.values()].map(x=>x.facts),tools,cliBytes:percentiles(tools.map(x=>x.bytes)),cliChars:percentiles(tools.map(x=>x.chars)),sessions,byRole,observations}
}
