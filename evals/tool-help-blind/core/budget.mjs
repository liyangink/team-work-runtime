// 单一可信账本：累计各层占额，活动并发耗时与已关闭格一起计入；核额/扣额不异步让出。
import {invariant} from './physical.mjs'
const fields=['requests','scriptedRequests','tools','cliCalls','outputBytes','wallMs']
const defaults={requests:0,scriptedRequests:1000,tools:1000,cliCalls:2000,outputBytes:128*1024*1024,wallMs:20*60*1000}
const blank=()=>Object.fromEntries(fields.map(k=>[k,0]))
const caps=(x={},base=defaults)=>Object.fromEntries(fields.map(k=>{const v=x[k]??base[k];invariant(Number.isSafeInteger(v)&&v>=0,'BUDGET_INVALID');return[k,v]}))
const aggregateDefaults=Object.fromEntries(fields.map(k=>[k,k==='requests'?0:Number.MAX_SAFE_INTEGER]))
const error=code=>Object.assign(new Error(code),{code,budget:true})
export function createBudget(config={}, {clock=()=>performance.now(), timers=true}={}){
  const total=blank(),batches=new Map(),cells=new Map(),started=clock(),stopped=new Set()
  const perCell=caps(config.perCase??config.cell??config),batchCaps=caps(config.perBatch??config.batch??{},aggregateDefaults),totalCaps=caps(config.total??{},aggregateDefaults)
  let timer=null
  const live=(batch)=>[...cells.values()].filter(c=>!c.closed&&(batch===undefined||c.batch===batch))
  const elapsed=(c,now)=>Math.max(0,now-c.at)
  function wall(c,now=clock()){
    const active=live(),group=active.filter(x=>x.batch===c.batch),allElapsed=active.reduce((sum,x)=>sum+elapsed(x,now),0),groupElapsed=group.reduce((sum,x)=>sum+elapsed(x,now),0)
    const remaining={case:c.limits.wallMs-elapsed(c,now),batch:batchCaps.wallMs-c.group.wallMs-groupElapsed,total:totalCaps.wallMs-total.wallMs-allElapsed,absolute:totalCaps.wallMs-(now-started)}
    // 运行中的每个格都消耗累计时间。计算到下一配额边界的实际时间，而不是只减本格耗时。
    return {remaining,ms:Math.max(0,Math.floor(Math.min(remaining.case,remaining.batch/Math.max(1,group.length),remaining.total/Math.max(1,active.length),remaining.absolute)))}
  }
  function stop(c,code){stopped.add(c.runId);if(!c.controller.signal.aborted)c.controller.abort(error(code))}
  function sweep(){const now=clock();for(const c of live()){const w=wall(c,now);if(w.ms<=0)stop(c,'BUDGET_WALL')}schedule()}
  function schedule(){if(timer){clearTimeout(timer);timer=null}if(!timers)return;const active=live().filter(c=>!c.controller.signal.aborted);if(!active.length)return;const wait=Math.min(...active.map(c=>wall(c).ms));timer=setTimeout(sweep,Math.max(1,Math.min(wait,2147483647)));timer.unref?.()}
  function checkAggregate(group){
    // requests 为 0 是本轮外发禁用，不代表本地脚本未启动；其余实际运行维度耗尽禁止新格。
    for(const k of ['scriptedRequests','tools','cliCalls','outputBytes']){
      if(group[k]>=batchCaps[k])throw error('BUDGET_BATCH_'+k)
      if(total[k]>=totalCaps[k])throw error('BUDGET_TOTAL_'+k)
    }
  }
  function open({runId,batch='OFF',caseBudget}={}){
    invariant(typeof runId==='string'&&!cells.has(runId),'RUN_ID_REUSED');sweep()
    const counts=blank(),group=batches.get(batch)??blank(),requested=caps(caseBudget??{},perCell),limits=Object.fromEntries(fields.map(k=>[k,Math.min(requested[k],perCell[k])])),at=clock(),c={runId,counts,group,batch,at,limits,controller:new AbortController(),closed:false}
    checkAggregate(group)
    // 必须在目录/探针创建前核额。临时纳入活动并发后检查其真实硬限，失败不占用 runId。
    const existing=live(),groupElapsed=existing.filter(x=>x.batch===batch).reduce((sum,x)=>sum+elapsed(x,at),0),allElapsed=existing.reduce((sum,x)=>sum+elapsed(x,at),0)
    if(limits.wallMs<=0||batchCaps.wallMs-group.wallMs-groupElapsed<existing.filter(x=>x.batch===batch).length+1||totalCaps.wallMs-total.wallMs-allElapsed<existing.length+1||totalCaps.wallMs-(at-started)<1)throw error('BUDGET_WALL')
    batches.set(batch,group);cells.set(runId,c);schedule()
    const fail=code=>{stop(c,code);throw error(code)}
    function requireTime(){sweep();if(c.closed)fail('BUDGET_CLOSED');if(c.controller.signal.aborted)throw c.controller.signal.reason??error('BUDGET_STOPPED');const ms=wall(c).ms;if(ms<=0)fail('BUDGET_WALL');return ms}
    return {signal:c.controller.signal,reserve(kind,amount=1){
      invariant(fields.includes(kind)&&kind!=='wallMs'&&Number.isSafeInteger(amount)&&amount>=0,'BUDGET_CHARGE_INVALID');requireTime()
      if(counts[kind]+amount>limits[kind])fail('BUDGET_CELL_'+kind)
      if(group[kind]+amount>batchCaps[kind])fail('BUDGET_BATCH_'+kind)
      if(total[kind]+amount>totalCaps[kind])fail('BUDGET_TOTAL_'+kind)
      counts[kind]+=amount;group[kind]+=amount;total[kind]+=amount
    },remaining:kind=>Math.max(0,Math.min(limits[kind]-counts[kind],batchCaps[kind]-group[kind],totalCaps[kind]-total[kind])),remainingMs:()=>c.closed||c.controller.signal.aborted?0:wall(c).ms,requireTime,
    usage:()=>({...counts,wallMs:Math.ceil(c.closed?counts.wallMs:elapsed(c,clock())),inputTokens:null,outputTokens:null,cacheTokens:null,reasoningTokens:null,externalModelRequests:counts.requests}),
    close(){if(!c.closed){const now=clock();counts.wallMs=elapsed(c,now);c.closed=true;group.wallMs+=counts.wallMs;total.wallMs+=counts.wallMs;sweep()}},
  }}
  return {open,snapshot:()=>({total:{...total},batches:Object.fromEntries([...batches].map(([k,v])=>[k,{...v}])),cells:Object.fromEntries([...cells].map(([k,v])=>[k,{...v.counts}])),stopped:[...stopped]})}
}
