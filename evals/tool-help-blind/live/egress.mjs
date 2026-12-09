// 仅可信外层传输可达。每次经显式授权的同一 HTTPS authority 开独占 CONNECT；不解 TLS，不记录地址、请求或响应。
import net from 'node:net'
import http from 'node:http'
import {invariant} from '../core/physical.mjs'
export async function singleTargetEgress(url,{devTune=false}={}){
  invariant(url instanceof URL&&url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&(!url.port||url.port==='443')&&typeof devTune==='boolean','LIVE_EGRESS_UNRESOLVED')
  const authority=url.hostname+':443',sockets=new Set(),counts={authorized:0,accepted:0,denied:0,connectError:0,tailReset:0};let closed=false,permit=null,closing=null
  const track=s=>{sockets.add(s);s.once('close',()=>sockets.delete(s));s.on('error',()=>{});if(closed)s.destroy();return s}
  const server=http.createServer((_q,r)=>{counts.denied++;r.writeHead(403);r.end()});server.on('connection',track)
  server.on('connect',(req,client,head)=>{
    const allowed=permit&&req.headers['proxy-authorization']==='Bearer '+permit.token&&req.url===authority&&!closed; if(!allowed){counts.denied++;client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return}
    const ticket=permit;permit=null;const up=track(net.connect({host:url.hostname,port:443}));up.once('connect',()=>{ticket.connected=true;counts.accepted++;client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)up.write(head);client.pipe(up);up.pipe(client)})
    // 可信传输已核完整响应并开始销毁该独占连接后才可能是尾部 reset。未达到该时点的异常不得事后重分类；正式批仍计入原 connectError。
    up.once('error',error=>{const tail=error.code==='ECONNRESET'&&ticket.connected&&ticket.cleanup;if(tail)counts.tailReset++;if(!devTune||!tail)counts.connectError++;client.destroy()});up.once('close',()=>client.destroy());client.once('close',()=>up.destroy())
  })
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  return {port:server.address().port,counts,authorize(token){
    invariant(!closed&&!permit&&typeof token==='string'&&token.length>=32,'LIVE_EGRESS_PERMIT_INVALID');const ticket={token,connected:false,cleanup:false};permit=ticket;counts.authorized++;
    return {beginResponseCleanup(){invariant(!closed&&ticket.connected&&!ticket.cleanup,'LIVE_EGRESS_CLEANUP_PHASE');ticket.cleanup=true}}
  },async close(){
    if(closing)return closing;closed=true;permit=null;const serverClosed=new Promise(resolve=>server.close(resolve));
    // 上游 error 在 close 前仍可到达；计数只有每个已跟踪 socket 全部退出后才是最终值。
    const socketsClosed=[...sockets].map(s=>new Promise(resolve=>{s.once('close',resolve);s.destroy()}));closing=Promise.all([serverClosed,...socketsClosed]);await closing
  }}
}
