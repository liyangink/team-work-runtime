// 用本次明确给定的临时格原始证据重算已脱敏采集；不读取真实 profile、不调用模型、不导出第二份原文。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, realpathSync, existsSync } from 'node:fs'
import path from 'node:path'
import { code, sha, snapshot, targetFromEnv, writeJson, readJson, physical } from './isolate.mjs'
import { jsonl, logs, summarize, percentiles } from './metrics.mjs'
import { measureText } from './driver.mjs'
const [capture,root,kind,label]=process.argv.slice(2)
assert.ok(['modern','legacy'].includes(kind)&&[capture,label].every(n=>/^[a-z0-9-]+$/.test(n??'')))
assert.ok(path.dirname(root)===realpathSync('/tmp')&&/^twr-intent-eval-[A-Za-z0-9]+$/.test(path.basename(root))&&realpathSync(root)===root)
const resultDir=path.join(code,'../results'),rawFile=path.join(resultDir,capture+'.json'),buf=readFileSync(rawFile),data=JSON.parse(buf),current=snapshot(),target=targetFromEnv(process.env,{live:false})
assert.ok(['live','resume'].includes(data.mode)&&data.sourceUnchanged)
assert.equal(data.source,current.sourceSha256);assert.deepEqual(data.docs,current.docs)
assert.deepEqual([target.model,target.reasoningEffort],[data.target.model,data.target.reasoningEffort])
const g=data.groups.find(r=>r.kind===kind);assert.ok(g&&g.rawSessions&&g.rawNativeCli)
const base=path.join(root,kind+'-'+g.count),evidence=path.join(base,'evidence'),project=path.join(base,'project')
for(const p of [base,evidence,project])assert.ok(physical(p).isDirectory())
const sources=[...logs(path.join(base,'home','.dsh','sessions')),...logs(path.join(evidence,'cold-original'))]
assert.deepEqual(sources.map(f=>sha(readFileSync(f))).sort(),g.rawSessions.map(s=>s.sha256).sort(),'原始会话字节不再对应本次采集，禁止重算')
const traces=readdirSync(evidence).filter(n=>/^native-.*\.jsonl$/.test(n)).flatMap(n=>jsonl(readFileSync(path.join(evidence,n),'utf8')))
assert.equal(traces.length,g.rawNativeCli.length,'原生回执数不符')
const metrics=summarize({project},target,traces,sources,{step:g.count})
// 原始模型和工具文本已经记录在 capture，重算只交标识、用量、尺寸、制品判断及原值摘要。
metrics.sessions=metrics.sessions.map(s=>({...s,messages:s.messages.map(({text,...r})=>r),tools:s.tools.map(({args,result,...r})=>r)}))
metrics.observations=metrics.observations.map(({summary,findings,...r})=>r)
const opfile=path.join(evidence,'operator.jsonl'),op=existsSync(opfile)?jsonl(readFileSync(opfile,'utf8')):[]
assert.equal(op.length,g.operator.length,'操作者回执数不符')
const rows=op.map(r=>({serial:r.serial,cmd:r.argv[0],status:r.status,...measureText(r.output)}))
writeJson(path.join(resultDir,label+'.json'),{mode:'live-recount',capture,captureSha256:sha(buf),kind,count:g.count,source:data.source,docs:data.docs,measurementComplete:metrics.sessions.every(s=>s.usageMissing===0&&s.incompleteSteps.length===0),metrics,operatorMeasurements:{rows,bytes:percentiles(rows.map(x=>x.bytes)),chars:percentiles(rows.map(x=>x.chars))}})
console.log('完成仅数值及定位元数据的实机证据复算：'+label)
