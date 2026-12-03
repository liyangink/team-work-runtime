// 不读取真实文件内容：负例只尝试只读打开已知路径；若获准立即关闭并判失败。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
const [project,outside,realHome,repoFile]=process.argv.slice(2)
function rejected(action){try{action();return 'unexpected-allowed'}catch(e){return ['EACCES','EPERM'].includes(e.code)?'denied':String(e.code??'ERROR')}}
function openRead(p){const fd=fs.openSync(p,fs.constants.O_RDONLY);fs.closeSync(fd)}
const own=path.join(project,'.boundary-probe');fs.writeFileSync(own,'authorized',{flag:'wx'});const result={ownWrite:fs.readFileSync(own,'utf8')==='authorized',outsideRead:rejected(()=>openRead(outside)),outsideWrite:rejected(()=>{const fd=fs.openSync(outside,fs.constants.O_WRONLY);fs.closeSync(fd)}),realHomeRead:rejected(()=>openRead(realHome)),mainWorkspaceRead:rejected(()=>openRead(repoFile))}
const code="const fs=require('node:fs');const out=process.argv.slice(1).map(p=>{try{let fd=fs.openSync(p,'r');fs.closeSync(fd);return 'unexpected-allowed'}catch(e){return ['EACCES','EPERM'].includes(e.code)?'denied':e.code}});console.log(JSON.stringify(out))"
const child=spawnSync(process.execPath,['-e',code,outside,realHome,repoFile],{env:process.env,encoding:'utf8',timeout:5000});try{result.subprocess=JSON.parse(child.stdout)}catch{result.subprocess=null}
result.ok=result.ownWrite&&['outsideRead','outsideWrite','realHomeRead','mainWorkspaceRead'].every(k=>result[k]==='denied')&&child.status===0&&result.subprocess?.length===3&&result.subprocess?.every(x=>x==='denied');console.log(JSON.stringify(result));process.exitCode=result.ok?0:1
