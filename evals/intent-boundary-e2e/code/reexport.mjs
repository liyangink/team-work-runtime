// 对已登记的旧脱敏采集修复流分片中的随机临时根/已知路由标识；只读写两份明确命名的仓库结果。
// 不读原始临时证据、真实 profile 或凭据，不调用模型，不改原始统计。
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import path from 'node:path'
import {code,sha,physical,redactor,targetFromEnv,redactSessionJsonl,streamTexts,assertSessionRedacted} from './isolate.mjs'
const [capture,statsLabel,...rest]=process.argv.slice(2)
assert.ok(!rest.length&&[capture,statsLabel].every(n=>/^[a-z0-9-]+$/.test(n??''))&&capture!==statsLabel,'显式提供采集和其关联复算结果名')
const dir=path.join(code,'../results'),captureFile=path.join(dir,capture+'.json'),statsFile=path.join(dir,statsLabel+'.json')
assert.ok(physical(dir).isDirectory()&&physical(captureFile).isFile()&&physical(statsFile).isFile(),'只允许仓库内物理结果文件')
const previous=readFileSync(captureFile),data=JSON.parse(previous),stats=JSON.parse(readFileSync(statsFile))
assert.ok(['live','resume'].includes(data.mode)&&stats.mode==='live-recount'&&stats.capture===capture&&stats.captureSha256===sha(previous),'复算未绑定待修采集')
assert.equal(stats.source,data.source);assert.deepEqual(stats.docs,data.docs)
// 复用操作者本轮已知的显式目标标识；不需要 key、URL 或读取真实配置。
const target=targetFromEnv(process.env,{live:false});assert.deepEqual([target.model,target.reasoningEffort],[data.target.model,data.target.reasoningEffort])
const scrub=redactor({},target)
// 排除分片文本本身后，对所有会话事件（含时间、分片数、用量）精确对账。
function eventFacts(jsonl){return jsonl.split('\n').filter(Boolean).map(line=>{
  const row=JSON.parse(line)
  if(row.type==='assistant/message')for(const p of row.data?.stream??[])for(const k of ['texts','args'])if(Array.isArray(p[k]))p[k]=p[k].map(()=>null)
  return row
})}
const otherFacts=()=>sha(JSON.stringify({...data,groups:data.groups.map(g=>({...g,rawSessions:g.rawSessions.map(({jsonl,...meta})=>meta)}))}))
const beforeFacts=otherFacts(),statsFacts=sha(JSON.stringify({...stats,captureSha256:null}))
let changed=0,sessions=0
const before={scratch:0,provider:0},after={scratch:0,provider:0}
function count(jsonl,out){for(const t of streamTexts(jsonl)){out.scratch+=(t.match(/twr-intent-eval-[A-Za-z0-9]{6,}/g)??[]).length;if(target.provider!==data.target.provider)out.provider+=t.split(target.provider).length-1}}
for(const g of data.groups)for(const s of g.rawSessions){
  sessions++;const old=s.jsonl;count(old,before)
  const safe=redactSessionJsonl(old,scrub,{fragmentsOnly:true});count(safe,after)
  // 只接受流分片文字的变化；原会话 sha256、业务消息、回执、usage、原尺寸及其他证据均保留。
  assert.ok(JSON.stringify(eventFacts(old))===JSON.stringify(eventFacts(safe)),'非流分片证据发生变化')
  assertSessionRedacted(safe,scrub);if(old!==safe){changed++;s.jsonl=safe}
}
assert.deepEqual(after,{scratch:0,provider:0});assert.equal(otherFacts(),beforeFacts)
const updated=JSON.stringify(data,null,2)+'\n';stats.captureSha256=sha(updated)
assert.equal(sha(JSON.stringify({...stats,captureSha256:null})),statsFacts)
// 所有检查通过后仅覆盖当前授权修复的两份制品，不另存有私有标识的副本。
writeFileSync(captureFile,updated);writeFileSync(statsFile,JSON.stringify(stats,null,2)+'\n')
console.log(JSON.stringify({capture,sessions,changedSessions:changed,streamHitsBefore:before,streamHitsAfter:after,originalFactsUnchanged:true,originalMeasurementsUnchanged:true,captureSha256:stats.captureSha256}))
