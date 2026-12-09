// 同一个物理候选执行原产品 npm test 与 dry-run；不改产品源码/测试、不读取真实项目运行状态。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawnSync} from 'node:child_process'
import {collectMechanicalProof} from './mechanical.mjs'
import {contentScanner} from '../judge/content.mjs'
import {sha,invariant,walk,stableRead,mkdirUnder,ownedRoot,entity,same} from '../core/physical.mjs'
const digest=x=>sha(JSON.stringify(x)),ordered=x=>x.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)
const rows=(root,files)=>ordered(files.map(p=>{const b=stableRead(root,p);return [p,b.length,sha(b)]}))
// 库存和历史 Markdown 链接须在候选内实际可读。macOS 的 libuv 不一定实现 FICLONE，原生 cp -c 优先写时复制，不能则普通拷贝。
// 仅当整棵历史目录与冻结名单一致时批量克隆；不共享 inode、不引入名单外文件或原仓链接。
function cloneHistoryTrees(src,dst,original){
 const cloned=new Map();if(process.platform!=='darwin')return cloned
 for(const prefix of ['evals/tool-help-blind/results','evals/tool-help-blind/results-v2']){
  const expected=original.filter(([rel])=>rel.startsWith(prefix+'/')).map(([rel])=>rel);if(!expected.length||entity(dst,prefix,{missing:true}).exists)continue
  const inputs=new Map(),actual=walk(src,[prefix],{visit:(rel,stat)=>{if(stat.isFile())inputs.set(rel,stat)}});if(JSON.stringify(expected)!==JSON.stringify(actual))continue
  mkdirUnder(dst,path.dirname(prefix));const target=path.join(dst,prefix),result=spawnSync('/bin/cp',['-cR','-P','-n',entity(src,prefix).absolute,target])
  if(result.status!==0){invariant(!entity(dst,prefix,{missing:true}).exists,'PRODUCT_HISTORY_CLONE_FAILED');continue}
  const dirs=[],copied=walk(dst,[prefix],{visit:(rel,stat)=>{if(stat.isDirectory())dirs.push(rel)}});invariant(JSON.stringify(copied)===JSON.stringify(expected),'PRODUCT_HISTORY_COPY_CHANGED')
  for(const rel of dirs)fs.chmodSync(path.join(dst,rel),0o700)
  for(const [rel,stat] of inputs)cloned.set(rel,stat)
 }
 return cloned
}
// 复制后先核原始 SHA，测试结束仍逐件重核源与候选。普通路径及名单非完整子树用独立文件拷贝。
export function copyProductInputs(src,dst,names){
 const original=rows(src,names),cloned=cloneHistoryTrees(src,dst,original)
 for(const [rel,size,hash] of original){
  const from=entity(src,rel),before=cloned.get(rel)??from.stat;invariant(before.isFile()&&before.size===size,'COPY_INPUT_CHANGED')
  if(!cloned.has(rel)){mkdirUnder(dst,path.dirname(rel));fs.copyFileSync(from.absolute,path.join(dst,rel),fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE)}
  const after=entity(src,rel).stat,to=entity(dst,rel);invariant(same(before,after)&&after.size===size&&after.mtimeMs===before.mtimeMs&&after.ctimeMs===before.ctimeMs,'COPY_INPUT_CHANGED')
  invariant(to.stat.isFile()&&(to.stat.dev!==before.dev||to.stat.ino!==before.ino),'COPY_TARGET_NOT_PRIVATE');fs.chmodSync(to.absolute,before.mode&0o777)
  invariant(sha(stableRead(dst,rel))===hash,'COPY_DIGEST_MISMATCH')
 }
 return original
}
// 原测试标题先按原字面匹配 PASS，公开时才核标题/回执文字。标题提到单层绝对目录或歧义斜杠时仅留其原摘要，实际源码行、断言摘要和测试计数不变。
const labelScanner=contentScanner(),safeLabel=text=>labelScanner.scan(text,{reportView:true}).length?'[测试文字未公开，原文 SHA-256 '+sha(text)+']':text;
function publicMechanical(proof){
 const visitExecution=x=>{if(x){x.name=safeLabel(x.name);x.receipt=safeLabel(x.receipt)}};
 for(const row of Object.values(proof.entries)){row.title=safeLabel(row.title);visitExecution(row.execution);for(const item of row.matrix??[]){item.title=safeLabel(item.title);visitExecution(item.execution)}}
 return proof
}
export function runProductSuite(repoRoot,hostRoot){
 const repo=fs.realpathSync(repoRoot),temp=ownedRoot(fs.realpathSync(os.tmpdir()),'blind-product-'),root=temp.root,project=path.join(root,'project'),home=path.join(root,'home');fs.mkdirSync(project);fs.mkdirSync(home);fs.mkdirSync(path.join(root,'tmp'));
 try{
  const git=spawnSync('/usr/bin/git',['ls-files','-z','--cached','--others','--exclude-standard'],{cwd:repo,env:{PATH:'/usr/bin:/bin',HOME:home,GIT_CONFIG_NOSYSTEM:'1',GIT_OPTIONAL_LOCKS:'0'},maxBuffer:8*1024*1024});invariant(git.status===0,'PRODUCT_INPUT_LIST_UNRESOLVED');const names=[...new Set(git.stdout.toString().split('\0').filter(p=>p&&!p.startsWith('.team-work/')&&fs.existsSync(path.join(repo,p))))].sort(),original=copyProductInputs(repo,project,names);
    // 依照既有 P0 净成本探针的明确外部只读实体入口；旧固定 Git blob 不复制任何历史任务。
  const baseline=path.join(root,'baseline');fs.mkdirSync(baseline);const old='1b28d3550696742014c63624e5f6b45e2d25f755',oldManifest=spawnSync('/usr/bin/git',['show',old+':package.json'],{cwd:repo,encoding:'utf8'});invariant(oldManifest.status===0,'PRODUCT_BASELINE_UNRESOLVED');const oldPaths=['package.json',...JSON.parse(oldManifest.stdout).files,'tests/support/v3-fixtures.mjs'],archive=spawnSync('/usr/bin/git',['archive','--format=tar',old,'--',...oldPaths],{cwd:repo,maxBuffer:16*1024*1024});invariant(archive.status===0,'PRODUCT_BASELINE_UNRESOLVED');invariant(spawnSync('/usr/bin/tar',['-xf','-','-C',baseline],{input:archive.stdout}).status===0,'PRODUCT_BASELINE_UNRESOLVED');
  const deps=['node_modules/@deepseek-ai/schemastery','node_modules/@deepseek-ai/cosmokit','node_modules/@standard-schema/spec'].flatMap(p=>walk(repo,[p])),depRows=copyProductInputs(repo,project,deps);
  const nodeDir=path.join(root,'bin'),npmRoot=fs.realpathSync(path.dirname(path.dirname(fs.realpathSync(path.join(path.dirname(process.execPath),'npm'))))),realHome=os.userInfo().homedir,callerHome=os.homedir();fs.mkdirSync(nodeDir);fs.copyFileSync(process.execPath,path.join(nodeDir,'node'));fs.chmodSync(path.join(nodeDir,'node'),0o700);fs.cpSync(npmRoot,path.join(root,'npm'),{recursive:true,dereference:true});fs.writeFileSync(path.join(nodeDir,'npm'),'#!/bin/sh\nexec '+JSON.stringify(path.join(nodeDir,'node'))+' '+JSON.stringify(path.join(root,'npm/bin/npm-cli.js'))+' "$@"\n',{mode:0o700});const env={PATH:nodeDir+':/usr/bin:/bin:/usr/sbin:/sbin',HOME:home,USERPROFILE:home,DSH_HOME:path.join(home,'dsh'),XDG_CONFIG_HOME:path.join(home,'xdg-config'),XDG_CACHE_HOME:path.join(home,'xdg-cache'),XDG_DATA_HOME:path.join(home,'xdg-data'),TMPDIR:'/tmp',LANG:'C.UTF-8',TZ:'UTC',DSH_TEST_HOST:hostRoot,TWR_SLIM_BASELINE_ROOT:baseline,DSH_TELEMETRY_DISABLED:'1',npm_config_offline:'true',npm_config_cache:path.join(home,'npm-cache'),npm_config_userconfig:path.join(home,'npm-user'),npm_config_globalconfig:path.join(home,'npm-global'),npm_config_audit:'false',npm_config_fund:'false'};fs.writeFileSync(env.npm_config_userconfig,'');fs.writeFileSync(env.npm_config_globalconfig,'');
  // 产品原有的环回服务测试可用，外网与真实用户目录仍拒绝；Node/npm 本身只读。
  const lit=JSON.stringify,policy='(version 1)(allow default)(deny network*)(allow network-inbound (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))(deny file-read* (subpath '+lit(realHome)+'))(deny file-write* (subpath '+lit(realHome)+'))(deny file-read* (subpath '+lit(callerHome)+'))(deny file-write* (subpath '+lit(callerHome)+'))(deny file-read* (subpath '+lit(repo)+'))(deny file-write* (subpath '+lit(repo)+'))';
  const execute=(cmd,args,timeout)=>spawnSync('/usr/bin/sandbox-exec',['-p',policy,'/usr/bin/env',cmd,...args],{cwd:project,env,timeout,maxBuffer:32*1024*1024,encoding:'utf8',killSignal:'SIGKILL'}),begin=performance.now();
  const test=execute('npm',['test'],600000),log=test.stdout??'',n=k=>{const m=[...log.matchAll(new RegExp('(?:ℹ|#) '+k+' ([0-9]+)','g'))].at(-1);return m?Number(m[1]):null},suite={files:names.filter(p=>/^tests\/[^/]+\.test\.mjs$/.test(p)).length,tests:n('tests'),pass:n('pass'),fail:n('fail'),skipped:n('skipped'),cancelled:n('cancelled'),todo:n('todo'),exitCode:test.status,wallMs:Math.ceil(performance.now()-begin),stdoutSha256:sha(log),stderrSha256:sha(test.stderr??'')};suite.ok=suite.exitCode===0&&suite.files>=29&&Number.isSafeInteger(suite.tests)&&suite.tests>0&&suite.pass===suite.tests&&suite.fail===0&&suite.skipped===0&&suite.cancelled===0&&suite.todo===0;
  const pack=execute('npm',['pack','--dry-run','--json','--ignore-scripts'],90000);let listed=[];try{listed=JSON.parse(pack.stdout)[0].files}catch{}const inv=JSON.parse(stableRead(project,'docs/file-inventory.json')),pkg=JSON.parse(stableRead(project,'package.json')),expected=[...inv.newImplementation,...inv.sharedBuild].filter(p=>!p.endsWith('/')&&(p==='package.json'||pkg.files.some(x=>x.endsWith('/')?p.startsWith(x):p===x))).sort(),actual=listed.map(x=>x.path).sort(),packRows=listed.map(x=>[x.path,x.size,sha(stableRead(project,x.path))]).sort((a,b)=>a[0].localeCompare(b[0]));const packProof={ok:pack.status===0&&expected.length>0&&packRows.filter(x=>x[0].startsWith('team-work/rules/')).length===27&&listed.find(x=>x.path==='skills/team-work-v3/references/dsh-orchestration.md')?.size===28909&&JSON.stringify(expected)===JSON.stringify(actual)&&listed.every(x=>entity(project,x.path).stat.size===x.size),exitCode:pack.status,expected:expected.length,actual:actual.length,bytes:listed.reduce((n,x)=>n+x.size,0),digest:digest(packRows),tgz:fs.readdirSync(project).some(n=>n.endsWith('.tgz'))};
  const stable=digest(rows(repo,names))===digest(original)&&digest(rows(project,names))===digest(original)&&digest(rows(repo,deps))===digest(depRows)&&digest(rows(project,deps))===digest(depRows);const matched={};for(const file of names.filter(p=>/^tests\/[^/]+\.test\.mjs$/.test(p))){const text=stableRead(project,file).toString(),names=[...text.matchAll(/\btest\(\s*["']([^"'\n]+)["']/g)].map(m=>m[1]);matched[file.split('/').at(-1)]={sourceSha256:sha(text),assertions:names.filter(s=>log.includes(s)).map(s=>safeLabel(s).slice(0,200))}}return {ok:suite.ok&&packProof.ok&&!packProof.tgz&&stable,suite,pack:packProof,source:{count:original.length,bytes:original.reduce((n,r)=>n+r[1],0),digest:digest(original),stable},dependencies:{count:depRows.length,digest:digest(depRows)},hostVersion:JSON.parse(stableRead(hostRoot,'package.json')).version,matched,mechanical:publicMechanical(collectMechanicalProof(project,log)),failures:suite.ok?[]:[...log.split('\n').filter(x=>x.includes('✖')||x.includes('not ok')),...(test.stderr??'').split('\n').filter(Boolean).slice(-10),...(pack.stderr??'').split('\n').filter(Boolean).slice(-5)].map(s=>s.replaceAll(root,'<ISOLATED>').replaceAll(hostRoot,'<HOST>').replaceAll(realHome,'<HOME>').slice(0,200)).slice(0,30)}
 }finally{temp.remove()}
}
