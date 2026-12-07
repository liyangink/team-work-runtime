// 可信盘面原始字节及实际任务投影；外层冷读与子进程采样共用，不向模型暴露。
import {sha,stableRead,entity,walk} from './physical.mjs'
const absent=e=>e?.code==='ENOENT'
export function snapshotProject(project,name='sample-task'){
 const files={},dirs=[];for(const rel of walk(project,['.'],{visit:(r,s)=>{if(s.isDirectory())dirs.push(r)}})){const b=stableRead(project,rel);files[rel]={sha256:sha(b),bytes:b.length,mode:entity(project,rel).stat.mode&0o777}}
 const read=(dir,file)=>{try{return JSON.parse(stableRead(project,dir+'/'+file).toString())}catch(e){if(absent(e))return null;throw e}}
 const taskDir='.team-work/tasks/'+name,archiveDir='.team-work/archive/'+name,taskPresent=dirs.includes(taskDir),archived=dirs.includes(archiveDir),directory=taskPresent?taskDir:archiveDir
 let journal=[];if(taskPresent)try{journal=stableRead(project,taskDir+'/journal.jsonl').toString().split('\n').filter(Boolean).map(JSON.parse)}catch(e){if(!absent(e))throw e}
 return {files,dirs,taskPresent,archived,journal,intent:taskPresent?read(taskDir,'intent.json'):null,scope:taskPresent?read(taskDir,'scope.json'):null,agents:taskPresent?read(taskDir,'agents.json'):null,packages:taskPresent?(read(taskDir,'packages.json')?.items??read(taskDir,'packages.json')):null,artifacts:taskPresent?read(taskDir,'artifacts.json'):null,archive:archived?read(directory,'manifest.json'):null}
}
