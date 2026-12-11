// 普通候选只打包一次；污染夹具始终独立执行。发布路径依据库存与 npm 实际清单逐项比对。
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
export const sha=value=>createHash('sha256').update(value).digest('hex')
export const digest=value=>sha(JSON.stringify(value))
const sorted=rows=>rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)
const tarballs=root=>fs.readdirSync(root).filter(n=>n.endsWith('.tgz')).sort().map(n=>[n,sha(fs.readFileSync(path.join(root,n)))])
export function validatePack(root,pack,before=tarballs(root)){
 const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'))),inv=JSON.parse(fs.readFileSync(path.join(root,'docs/file-inventory.json')))
 const expected=[...inv.newImplementation,...inv.sharedBuild].filter(p=>!p.endsWith('/')&&(p==='package.json'||pkg.files.some(x=>x.endsWith('/')?p.startsWith(x):p===x))).sort()
 assert.ok(expected.length>0);assert.equal(new Set(expected).size,expected.length)
 assert.equal(pack.version,pkg.version);assert.deepEqual(pack.files.map(x=>x.path).sort(),expected)
 assert.equal(pack.files.filter(x=>x.path.startsWith('team-work/rules/')).length,27)
 assert.equal(pack.files.find(x=>x.path==='skills/team-work-v3/references/dsh-orchestration.md')?.size,28909)
 assert.ok(pack.files.every(x=>! /^(?:scripts|tests|docs|evals|\.team-work)\//.test(x.path)))
 const rows=sorted(pack.files.map(x=>{const file=path.join(root,x.path),st=fs.lstatSync(file),b=fs.readFileSync(file);assert.ok(st.isFile());assert.equal(b.length,x.size);return [x.path,x.size,sha(b)]}))
 // 既有本机历史 tarball 不清理；dry-run 必须保持它们原件不动、且不新增任何 tgz。
 const after=tarballs(root);assert.deepEqual(after,before,'dry-run 不得创建或修改 tarball')
 return {ok:true,exitCode:0,expected:expected.length,actual:rows.length,bytes:rows.reduce((n,r)=>n+r[1],0),digest:digest(rows),tgz:false,preexistingTgz:before.length,preexistingTgzDigest:digest(before),rows,version:pack.version}
}
export function collectPack(root,env=process.env){
 const before=tarballs(root),result=spawnSync('npm',['pack','--dry-run','--json','--ignore-scripts'],{cwd:root,env:{...env,npm_config_offline:'true'},encoding:'utf8',maxBuffer:8*1024*1024,timeout:90000})
 assert.equal(result.status,0,result.stderr||String(result.error??''));const [pack]=JSON.parse(result.stdout)
 return {pack,proof:validatePack(root,pack,before)}
}
// live 冷核实际 pack 回执的逐路径和字节，不重启 npm；历史 tarball 不作发行输入。
export function verifyPackRows(root,proof){try{const files=proof.rows.map(([path,size])=>({path,size})),actual=validatePack(root,{files,version:proof.version});return proof.ok===true&&proof.tgz===false&&proof.exitCode===0&&proof.expected===actual.expected&&proof.actual===actual.actual&&proof.bytes===actual.bytes&&proof.digest===actual.digest&&JSON.stringify(proof.rows)===JSON.stringify(actual.rows)}catch{return false}}
// 定向单文件仍可排错；正式运行若声明上下文则必须消费本轮普通 pack，绝不补跑或借上次回执。
export function packForTest(root){
 const {TWR_TEST_RUN_ID:runId,TWR_TEST_INPUT_DIGEST:inputDigest,TWR_TEST_PACK_RECEIPT:file}=process.env
 if(!runId&&!inputDigest&&!file)return collectPack(root).pack
 assert.ok(runId&&inputDigest&&file,'正式计划缺普通 pack 回执')
 const envelope=JSON.parse(fs.readFileSync(file,'utf8'))
 assert.equal(envelope.runId,runId);assert.equal(envelope.inputDigest,inputDigest)
 assert.equal(envelope.receiptDigest,digest({runId,inputDigest,pack:envelope.pack,proof:envelope.proof}))
 assert.deepEqual(validatePack(root,envelope.pack),envelope.proof)
 return envelope.pack
}
