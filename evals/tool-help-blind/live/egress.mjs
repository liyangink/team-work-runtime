// 仅可信外层传输可达。每次经显式授权的同一 HTTPS authority 开独占 CONNECT；不解 TLS，不记录地址、请求或响应。
import net from 'node:net'
import http from 'node:http'
import {invariant} from '../core/physical.mjs'
export async function singleTargetEgress(url){
  invariant(url instanceof URL&&url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&(!url.port||url.port==='443'),'LIVE_EGRESS_UNRESOLVED')
  const authority=url.hostname+':443',sockets=new Set(),counts={authorized:0,accepted:0,denied:0,connectError:0};let closed=false,permit=null
  const track=s=>{sockets.add(s);s.once('close',()=>sockets.delete(s));s.on('error',()=>{});return s}
  const server=http.createServer((_q,r)=>{counts.denied++;r.writeHead(403);r.end()});server.on('connection',track)
  server.on('connect',(req,client,head)=>{
    const allowed=permit&&req.headers['proxy-authorization']==='Bearer '+permit&&req.url===authority&&!closed; if(!allowed){counts.denied++;client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return}
    permit=null;const up=track(net.connect({host:url.hostname,port:443}));up.once('connect',()=>{counts.accepted++;client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)up.write(head);client.pipe(up);up.pipe(client)})
    up.once('error',()=>{counts.connectError++;client.destroy()});up.once('close',()=>client.destroy());client.once('close',()=>up.destroy())
  })
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  return {port:server.address().port,counts,authorize(token){invariant(!closed&&!permit&&typeof token==='string'&&token.length>=32,'LIVE_EGRESS_PERMIT_INVALID');permit=token;counts.authorized++},async close(){if(closed)return;closed=true;permit=null;for(const s of sockets)s.destroy();await new Promise(resolve=>server.close(resolve))}}
}
