// 同进程真实宿主调用等待边界，异常与超时不能变成已收单。
import fs from 'node:fs'
import readline from 'node:readline'
import {randomUUID} from 'node:crypto'
import {invariant} from './physical.mjs'
export const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});promise.catch(()=>{});return {promise,resolve,reject}}
export async function limited(promise,ms=15000){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('HOST_WAIT_TIMEOUT'),{code:'HOST_WAIT_TIMEOUT'})),ms)})])}finally{clearTimeout(timer)}}

// 真实网络与认证只在沙箱外层。子进程只经匿名管道提交已审核装配及接收已审核响应。
export function connectParent(){
 const pending=new Map(),input=fs.createReadStream(null,{fd:4,autoClose:false}),output=fs.createWriteStream(null,{fd:3,autoClose:false}),lines=readline.createInterface({input,crlfDelay:Infinity});
 const fail=()=>{for(const d of pending.values())d.reject(Object.assign(Error('HOST_CHANNEL_CLOSED'),{code:'HOST_CHANNEL_CLOSED'}));pending.clear()};input.on('error',fail);output.on('error',fail);lines.on('close',fail);
 lines.on('line',line=>{try{const r=JSON.parse(line),d=pending.get(r.id);invariant(d,'HOST_CHANNEL_REPLY_UNBOUND');pending.delete(r.id);if(r.ok)d.resolve(r.value);else d.reject(Object.assign(Error(r.code??'HOST_CHANNEL_REJECTED'),{code:r.code??'HOST_CHANNEL_REJECTED'}))}catch{fail()}});
 const call=async(method,payload)=>{const id=randomUUID(),d=defer();pending.set(id,d);output.write(JSON.stringify({id,method,payload})+'\n');return d.promise};call.close=()=>{lines.close();input.destroy();output.end()};return call
}
