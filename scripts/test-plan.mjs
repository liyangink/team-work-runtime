// 选集是开发契约；目录发现仅用于拒绝漏登，不参与选集生成。
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {digest,sha} from './test-pack.mjs'
const unitNames=['agy-wakeup','dsh-dispatch','dsh-plugin','dsh-plugin-e2e','dsh-subagent-session','help-dsh-skill','help-lifecycle','help-member-review','help-recovery-ops','mcp-config-center','mcp-execution-engine','mcp-platform','mcp-step3-panel-and-twr','repository-contract','runtime-v3-cli','runtime-v3-concurrency','runtime-v3-core','runtime-v3-dead-gate','runtime-v3-dsh','runtime-v3-intake','runtime-v3-intent-contract','runtime-v3-invariants','runtime-v3-keyseal','runtime-v3-rules','runtime-v3-rules-lazy','runtime-v3-topology','runtime-v3-waves-regression','tag-agent-auto-register','tag-hints-runtime','test-layers','tool-help-governance']
const e2eNames=['dsh-dispatch','dsh-plugin-e2e','e2e-b-matrix','e2e-root','help-lifecycle','help-member-review','help-recovery-ops','repository-contract','runtime-v3-cli','runtime-v3-concurrency','runtime-v3-core','runtime-v3-dead-gate','runtime-v3-dsh','runtime-v3-intake','runtime-v3-intent-contract','runtime-v3-invariants','runtime-v3-keyseal','runtime-v3-rules','runtime-v3-rules-lazy','runtime-v3-topology','runtime-v3-waves-regression','slim-baseline-probe','tool-help-governance']
export const layers=Object.freeze({unit:Object.freeze(unitNames.map(n=>'tests/'+n+'.test.mjs')),e2e:Object.freeze(e2eNames.map(n=>'tests/e2e/'+n+'.test.mjs')),evals:Object.freeze(['evals/evals-harness.test.mjs',...['cases/cases','core/core','judge/judge','judge/scorer','live/live','live/native-refusals','live/rework','verify/entry','verify/matrix-equivalence','verify/privacy','verify/request-proof'].map(n=>'evals/tool-help-blind/'+n+'.test.mjs')])})
export const productFiles=[...layers.unit,...layers.e2e].sort()
export function layerOf(file){return Object.keys(layers).find(k=>layers[k].includes(file))??null}
const unique=files=>[...new Set(files)].sort()
const originFiles=name=>productFiles.filter(f=>path.basename(f)===name+'.test.mjs')
const local=(id,layer='unit',prefix=id+'：')=>({files:[layer==='unit'?'tests/tool-help-governance.test.mjs':'tests/e2e/tool-help-governance.test.mjs'],pattern:prefix,required:[prefix],minimum:1,exact:true})
const external=(names,pattern,required,minimum)=>({files:names.flatMap(originFiles),pattern,required,minimum,exact:!!pattern})
// 十个原 regression 调用的整件/筛选、旧必达标题与原通过次数仍为约束；组内共享叶子不重复启动。
export const governance=Object.freeze({
 G1:[local('G1')],
 G2:[local('G2','e2e'),external(['runtime-v3-dsh'],'细分帮助、主题帮助与安全边界|原生 tw 配置快照抛错时',['细分帮助、主题帮助与安全边界','原生 tw 配置快照抛错时'],2)],
 G3:[local('G3','e2e'),external(['help-lifecycle','help-member-review','help-recovery-ops'],null,['短例','交付例','评审例','低频运维'],48)],
 G4:[local('G4'),external(['runtime-v3-cli'],'治理 P0|角色已固化时热配置不自动改健康角色|角色账本派生视图|tw roles --clear 与 --resolve',['治理 P0-3','治理 P0-4/1/2','治理 P0-6/P2','治理 P0-4：唯一冻结正文','角色已固化时热配置不自动改健康角色','角色账本派生视图','tw roles --clear 与 --resolve'],7),external(['runtime-v3-dsh'],'首推返回可恢复 INTAKE_ROLES_UNRESOLVED|新协议角色缓存缺失不按现配重选',['首推返回可恢复 INTAKE_ROLES_UNRESOLVED','新协议角色缓存缺失不按现配重选'],2),external(['dsh-dispatch'],'缺冻结标记、摘要损坏|冷续派按旧上下文选择|规则字段变化不改变|冷续投重验期间',['缺冻结标记、摘要损坏','冷续派按旧上下文选择','规则字段变化不改变'],4)],
 G5:[local('G5'),local('G5','e2e','G5 隔离真实宿主'),external(['dsh-dispatch','dsh-subagent-session','runtime-v3-waves-regression'],null,['冻结','冷会话','写者'],167)],
 G6:[local('G6'),external(['help-member-review'],null,['交付聚合拒绝','Challenger 形状'],26)],
 G7:[local('G7','e2e'),external(['help-member-review','runtime-v3-intent-contract','runtime-v3-core'],null,['Expert 五种唯一技术结论','多包 scope 只允许已审有效包','同字节直接过门','裁决新鲜度','人工门新鲜度'],68)],
 G8:[local('G8'),external(['runtime-v3-rules','runtime-v3-rules-lazy'],null,['三层','热变','Lead'],45)],
 G9:[local('G9','e2e'),external(['runtime-v3-dead-gate','runtime-v3-concurrency'],null,['迟到','并发'],31)],
 G10:[local('G10')]
})
export function select(mode,group){
 if(mode==='product'||mode==='release')return productFiles
 if(mode==='v3')return productFiles.filter(f=>path.basename(f).startsWith('runtime-v3-'))
 if(mode==='group'){assert.ok(Object.hasOwn(governance,group),'未知治理组');return unique(groupCases(group).map(e=>e.file))}
 assert.ok(Object.hasOwn(layers,mode),'未知测试层');return [...layers[mode]].sort()
}
export function validateLayout(root){
 const discovered=dir=>fs.readdirSync(path.join(root,dir)).filter(n=>n.endsWith('.test.mjs')).map(n=>dir+'/'+n)
 const all=[...layers.unit,...layers.e2e,...layers.evals]
 assert.equal(new Set(all).size,all.length,'测试层不可重复归属')
 assert.deepEqual([...discovered('tests'),...discovered('tests/e2e'),...discovered('evals'),...['cases','core','judge','live','verify'].flatMap(n=>discovered('evals/tool-help-blind/'+n))].sort(),[...all].sort(),'发现的叶子必须显式归层')
}
export function treeRows(root,prefixes,{ignoreFinder=false}={}){
 const files=new Set();function visit(rel){const file=path.join(root,rel),st=fs.lstatSync(file);if(st.isDirectory()){for(const n of fs.readdirSync(file))if(!ignoreFinder||n!=='.DS_Store')visit(rel==='.'?n:rel+'/'+n)}else{assert.ok(st.isFile(),'输入必须是物理文件：'+rel);files.add(rel)}}
 for(const p of prefixes)visit(p)
 return [...files].sort().map(p=>{const b=fs.readFileSync(path.join(root,p));return [p,b.length,sha(b)]})
}
// 固定开发输入，不纳入本轮之后生成的评测报告或运行现场。
export function inputDigest(root){
 const inventory=JSON.parse(fs.readFileSync(path.join(root,'docs/file-inventory.json')));for(const slot of ['newImplementation','sharedBuild'])inventory[slot]=inventory[slot].filter(p=>!/^evals\/tool-help-blind\/results-v2\/slim\/(?:offline|test-layering-acceptance)-[a-f0-9-]+\.json$/.test(p))
 return digest([...treeRows(root,['package.json','README.md','AGENTS.md','agy','bin','dsh','mcp','runtime-v3','policy','workflow','team-work','skills','scripts','tests'],{ignoreFinder:true}),['docs/file-inventory.json',digest(inventory)]])
}
export function dependencyDigest(root){return digest(treeRows(root,['node_modules/@deepseek-ai/schemastery','node_modules/@deepseek-ai/cosmokit','node_modules/@standard-schema/spec']))}
export function physicalHost(root){assert.ok(root&&path.isAbsolute(root),'完整 L2/L3 需要显式隔离 DSH_TEST_HOST');const host=fs.realpathSync(root),pkg=JSON.parse(fs.readFileSync(path.join(host,'package.json')));assert.equal(pkg.name,'@deepseek-ai/dsh');const rows=treeRows(path.resolve(host,'../..'),['.']);return {version:pkg.version,digest:digest(rows),files:rows.length,bytes:rows.reduce((n,r)=>n+r[1],0)}}
// 一次性迁移冻结的实际父子事件为现有组必达成员；新加成员仍须通过所在文件，不能挤掉旧项。
const frozen=JSON.parse(fs.readFileSync(new URL('./test-layer-migration.json',import.meta.url)))
const caseKey=e=>JSON.stringify([e.file,e.path])
export function groupCases(group){return [...new Map(frozen.governance[group].flatMap(c=>c.expected).map(e=>[caseKey(e),e])).values()]}
export function groupPatterns(group){const names=[...new Set(groupCases(group).map(e=>e.path[0]))];return '^(?:'+names.map(n=>RegExp.escape(n)).join('|')+')$'}
export function evaluateGroups(files,events,fileProofs,plannedCases=null){
 const selected=new Set(files),planned=plannedCases?new Set(plannedCases.map(caseKey)):null,out={}
 for(const [id,clauses]of Object.entries(governance)){
  const rows=clauses.map((clause,index)=>{
   const required=frozen.governance[id][index].expected,selectedCases=required.filter(e=>selected.has(e.file)&&(!planned||planned.has(caseKey(e)))),missing=required.filter(e=>!selectedCases.includes(e)),chosen=[...new Set(selectedCases.map(e=>e.file))];
   const matched=events.filter(e=>chosen.includes(e.file)&&(!clause.pattern||new RegExp(clause.pattern).test(e.path[0]))&&(!planned||planned.has(caseKey(e))))
   const fail=chosen.some(f=>fileProofs[f]?.ok!==true)||matched.some(e=>e.status!=='pass')||selectedCases.some(want=>matched.filter(e=>caseKey(e)===caseKey(want)&&e.status==='pass').length!==1)||(!missing.length&&(matched.length<clause.minimum||clause.exact&&matched.filter(e=>e.path.length===1).length!==clause.minimum||clause.required.some(n=>!matched.some(e=>e.path.some(p=>p.includes(n))))))
   return {state:fail?'fail':missing.length?'unverified':'pass',files:[...new Set(required.map(e=>e.file))],missing:missing.map(e=>({file:e.file,path:e.path})),matched:matched.map(e=>({file:e.file,path:e.path,line:e.line,status:e.status})),minimum:clause.minimum,required:clause.required}
  });out[id]={state:rows.some(r=>r.state==='fail')?'fail':rows.some(r=>r.state==='unverified')?'unverified':'pass',rows}
 }return out
}
