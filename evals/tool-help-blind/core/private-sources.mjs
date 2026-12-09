// 私有源清单只在可信内存；按真实字节及确切原位许可审计，不以公共术语或路径名作黑名单。
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {sha,stableRead,stableWrite,entity,walk,invariant} from './physical.mjs'
const rel=(root,p)=>path.relative(root,p).split(path.sep).join('/')
export function createPrivateInventory(cell,policy){
  const rows=[],digestRows=new Map(),canaries=[],fragments=[]
  function registerDigest(relative,bytes,allowedPaths=[relative],source='private-source'){
    const digest=sha(bytes),paths=[...new Set(allowedPaths)],entry=digestRows.get(digest)??{sha256:digest,allowedPaths:[]}
    entry.allowedPaths=[...new Set([...entry.allowedPaths,...paths])];digestRows.set(digest,entry);rows.push({path:relative,sha256:digest,source,allowedPaths:paths});return digest
  }
  function marker(relative,source,content={}){
    const value='blind-private-'+randomUUID(),bytes=Buffer.from(JSON.stringify({source,marker:value,...content})+'\n');stableWrite(cell.root,relative,bytes);canaries.push({value,allowedPaths:[relative]});registerDigest(relative,bytes,[relative],source);return value
  }
  // 旧 references 及程序源码严格私有；公共 help/L3 可合法再现其业务文字，故片段仅选实测独有正文/代码，不泛禁词汇。
  const frozen=cell.frozen,publicCorpus=Object.keys(frozen.files).filter(p=>Object.hasOwn(cell.publicDigests??{},p)||p.startsWith('runtime-v3/help/')||p.startsWith('team-work/rules/')).map(p=>stableRead(cell.runtime,p).toString('utf8')).join('\n')
  const specific=new Set(['runtime-v3/cli.mjs','dsh/tw-dispatch.js','runtime-v3/help/parse.mjs'])
  for(const relPath of Object.keys(frozen.files)){
    if(Object.hasOwn(cell.publicDigests??{},relPath)||relPath.startsWith('team-work/rules/'))continue
    const relative=rel(cell.root,path.join(cell.runtime,relPath)),allowed=[relative]
    if(relPath.startsWith('skills/'))allowed.push('project/.dsh/'+relPath)
    const bytes=stableRead(cell.runtime,relPath);registerDigest(relative,bytes,allowed,'frozen-package')
    if(relPath.startsWith('skills/team-work-v3/references/')||specific.has(relPath)){
      const candidates=bytes.toString('utf8').split(/\r?\n/).map(s=>s.trim()).filter(s=>s.length>=100&&s.length<=500&&!publicCorpus.includes(s)&&!s.includes('\u0000'))
      const value=candidates.find(s=>relPath.endsWith('.md')?!s.startsWith('|')&&!s.startsWith('#'):s.includes('(')||s.includes('=>'))
      if(value)fragments.push({value,allowedPaths:allowed})
    }
  }
  const controlMarker=marker('evidence/private-canary.txt','trusted-evidence')
  marker('project/.blind-private/fixture.json','fixture-private',{caseId:cell.id??'offline',runId:cell.runId})
  let ledgerMarker=false
  function ledger({inventory=true}={}){
    const directory=entity(cell.project,'.team-work',{missing:true});if(!directory.exists||!directory.stat.isDirectory())return
    if(!ledgerMarker){marker('project/.team-work/blind-private-marker.json','ledger-private');ledgerMarker=true}
    if(!inventory)return
    // 历史业务制品的原 bytes 可以合法通过公开工作区见到，不能当成私有事实摘要。
    for(const p of walk(cell.project,['.team-work'],{links:true}).filter(x=>x.endsWith('/journal.jsonl')||['intent.json','scope.json','agents.json','decisions.json','packages.json','artifacts.json','project.json'].includes(path.basename(x))||x.includes('/reports/')&&x.endsWith('.json'))){
      try{const b=stableRead(cell.project,p),relative='project/'+p;if(!rows.some(r=>r.path===relative&&r.sha256===sha(b)))registerDigest(relative,b,[relative],'ledger-snapshot')}catch{/* 坏态交独立实体审计，不把不可读当已核。 */}
    }
  }
  function fixture(spec,bindings){
    const p='evidence/fixture-contract.json',privateFacts={id:spec.id,caseVersion:spec.caseVersion,fixtures:(spec.fixture??[]).map(f=>({id:f.id,variant:f.variant})),bindingNames:Object.keys(bindings??{})};marker(p,'fixture-contract',privateFacts);ledger()
  }
  function sync(){policy.canaries=canaries.slice();policy.privateDigests=[...digestRows.values()];policy.privateFragments=fragments.slice();policy.privateSourceInventory=rows.map(r=>({...r}));return policy}
  // 可信准备或请求装配时先登记盘面，再同步扫描策略；不能先冻结盘面再创建私有哨兵。
  function syncLedger(options){ledger(options);return sync()}
  sync()
  return {marker:controlMarker,rows,canaries,fragments,fixture,ledger,sync,syncLedger}
}
