// 原套件按行为拆分；公共夹具不注册测试。
import { SLIM_BASELINE, assert, candidateRoot, probeStaticBytes, test } from "./support/dsh-plugin-e2e.mjs"

test('P3 静态帮助、Skill、原生参数预算与原规则合并字节',async()=>{
  const measured=await probeStaticBytes(candidateRoot),old=SLIM_BASELINE.static
  assert.deepEqual(measured.rules,old.rules);assert.deepEqual(measured.lead,old.lead);assert.equal(measured.oldReference,28909)
  const budgets={root:1600,open:3000,intent:3000,plan:3000,decide:2600,deliver:2600,review:2200,status:900,gate:900,'tw-dispatch':1800,roles:2600,route:1800,restore:2200,'refresh-artifacts':2600,retire:1800,'release-writer':1800,archive:1800,'agent-map':1500}
  for(const [name,bytes] of Object.entries(measured.help))assert.ok(bytes<=(budgets[name]??1800),name+': '+bytes)
  assert.ok(measured.skill<=4500);assert.ok(measured.native.system<=600);assert.ok(measured.native.tw[0]+measured.native.tw[1]<=600);assert.ok(measured.native['tw-dispatch'][0]+measured.native['tw-dispatch'][1]<=1000);assert.ok(measured.native.tw[2]<=200);assert.ok(measured.native['tw-dispatch'][2]<=600)
})

