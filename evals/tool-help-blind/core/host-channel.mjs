// 仅可信宿主进程与其启动器之间的固定管道；不向模型注册，不承载任意命令。
import fs from 'node:fs'
import {createInterface} from 'node:readline'
import {randomUUID} from 'node:crypto'
export function hostChannel(){
  const pending=new Map(),input=fs.createReadStream(null,{fd:4,autoClose:false}),output=fs.createWriteStream(null,{fd:3,autoClose:false}),lines=createInterface({input,crlfDelay:Infinity});let closed=false;output.on('error',e=>{for(const p of pending.values())p.reject(e);pending.clear()})
  lines.on('line',line=>{try{const r=JSON.parse(line),p=pending.get(r.id);if(!p)return;pending.delete(r.id);if(r.ok)p.resolve(r.value);else p.reject(Object.assign(new Error(r.code??'HOST_CHANNEL_REJECTED'),{code:r.code}))}catch{for(const p of pending.values())p.reject(new Error('HOST_CHANNEL_INVALID'));pending.clear()}})
  return {call(method,payload){if(closed)return Promise.reject(new Error('HOST_CHANNEL_CLOSED'));const id=randomUUID();return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});try{output.write(JSON.stringify({id,method,payload})+'\n')}catch(e){pending.delete(id);reject(e)}})},close(){closed=true;lines.close();input.destroy();output.end();for(const p of pending.values())p.reject(new Error('HOST_CHANNEL_CLOSED'));pending.clear()}}
}
