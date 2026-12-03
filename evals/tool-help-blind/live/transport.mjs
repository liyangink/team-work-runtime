// 唯一外发位置；可信外层保有认证，DSH/CLI/文件服务继续全断网。无重试、重定向、其他 provider 或代理回落。
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import {randomBytes} from 'node:crypto'
import {invariant,sha} from '../core/physical.mjs'
import {exactTarget} from './auth.mjs'
import {singleTargetEgress} from './egress.mjs'
import {wireBody,parseStreamReply} from './wire.mjs'
import {contentScanner} from '../judge/content.mjs'
function error(code){return Object.assign(new Error(code),{code})}
function connect(proxy,url,token,signal){return new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port:proxy.port,method:'CONNECT',path:url.hostname+':443',headers:{'Proxy-Authorization':'Bearer '+token},agent:false,signal});req.once('error',()=>reject(error('LIVE_CONNECT_FAILED')));req.once('connect',(r,socket,head)=>{if(r.statusCode!==200||head.length){socket.destroy();reject(error('LIVE_CONNECT_DENIED'));return}const secure=tls.connect({socket,servername:url.hostname,rejectUnauthorized:true,ALPNProtocols:['http/1.1']});let done=false;const stop=()=>secure.destroy(error('LIVE_CONNECT_ABORTED'));signal.addEventListener('abort',stop,{once:true});secure.once('error',()=>{signal.removeEventListener('abort',stop);if(!done)reject(error('LIVE_TLS_FAILED'))});secure.once('secureConnect',()=>{done=true;signal.removeEventListener('abort',stop);resolve(secure)});if(signal.aborted)stop()});req.end()
})}
async function post(proxy,url,secret,body,signal,onSent){
  const token=randomBytes(24).toString('hex');proxy.authorize(token);const socket=await connect(proxy,url,token,signal)
  const agent=new https.Agent({keepAlive:false,maxSockets:1});agent.createConnection=()=>socket
  try{return await new Promise((resolve,reject)=>{
    const request=https.request({host:url.hostname,port:443,path:url.pathname.replace(/\/$/,'')+'/chat/completions',method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),Connection:'close'},agent,signal},res=>{const chunks=[];let size=0;res.on('data',b=>{size+=b.length;if(size>16*1024*1024){request.destroy(error('LIVE_RESPONSE_SIZE_LIMIT'));return}chunks.push(b)});res.once('error',()=>reject(error('LIVE_RESPONSE_IO_FAILED')));res.once('end',()=>{if(res.statusCode!==200){reject(error('LIVE_HTTP_'+res.statusCode));return}resolve({value:Buffer.concat(chunks).toString('utf8'),bytes:size})})});request.once('error',e=>reject(error(e.code==='LIVE_RESPONSE_SIZE_LIMIT'?e.code:'LIVE_REQUEST_IO_FAILED')));onSent();request.end(body)
  })}finally{agent.destroy();socket.destroy()}
}
export function createLiveTransport({auth,target,judge}){
  invariant(exactTarget(target)&&auth?.model===target.model&&auth.effort===target.reasoningEffort&&auth.compatibility==='zai-native-thinking','LIVE_TARGET_UNAUTHORIZED')
  const url=new URL(auth.baseURL);invariant(url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&(!url.port||url.port==='443'),'LIVE_ROUTE_HTTPS_REQUIRED')
  // 真实配置只作为扫描词在可信进程内保留，不进入任何返回给模型的对象。
  const privateValues=[auth.secret,auth.credentialRef,auth.baseURL,url.origin,url.hostname].filter(Boolean)
  return {target,privateValues,async open(context){
    const proxy=await singleTargetEgress(url),requests=[],terminalHistory={messages:new Map(),calls:new Map()};let closed=false,lastResponse=null
    const {budget,evidence}=context;Object.assign(evidence,{liveRequests:requests,routeVerified:true});evidence.auditPolicy.privateValues=[...evidence.auditPolicy.privateValues,...privateValues]
    return {async respond({actual,approved,native,requestRow,logicalAudit,rawAudit}){
      invariant(!closed&&logicalAudit?.ok===true&&(!native||rawAudit?.ok===true)&&actual.runId===evidence.runId&&actual.id===evidence.id&&actual.session===evidence.sessionIdentity.sessionId&&requestRow.requestId===actual.requestId,'LIVE_REQUEST_PRECONDITION')
      budget.requireTime();const body=wireBody(actual.blocks,{native,target,terminalHistory}),want=wireBody(approved,{native,target,terminalHistory}),block={kind:'system',sourceId:'wire/'+actual.requestId,content:body},wire={runId:actual.runId,id:actual.id,session:actual.session,requestId:actual.requestId,blocks:[block],finalInput:[body],complete:true}
      // 将实际待发送的完整协议正文与由独立已审来源转换出的正文逐字核对，不能只审核逻辑 prompt。
      const audit=judge.auditBeforeRequest(wire,{runId:actual.runId,id:actual.id,session:actual.session,entries:[{...block,content:want}],...evidence.auditPolicy});const row={requestId:actual.requestId,session:actual.session,target:{...target},wireAudit:audit,bodySha256:sha(JSON.stringify(body)),bodyBytes:Buffer.byteLength(JSON.stringify(body)),sent:false};requests.push(row)
      invariant(audit.ok,'LIVE_WIRE_AUDIT_BLOCKED');budget.reserve('requests');row.reserved=true
      const started=performance.now();try{const raw=await post(proxy,url,auth.secret,JSON.stringify(body),budget.signal,()=>{row.sent=true;requestRow.sent=true;requestRow.external=true});budget.reserve('outputBytes',raw.bytes);const response=parseStreamReply(raw.value,target);invariant(contentScanner(evidence.auditPolicy).scan({text:response.messages,tools:response.tools,reasoning:response.reasoning}).length===0,'LIVE_RESPONSE_PRIVATE_CONTENT');Object.assign(row,{responseSha256:response.responseSha256,usage:response.usage,finishReason:response.finishReason,responseBytes:raw.bytes,elapsedMs:Math.ceil(performance.now()-started)});lastResponse=response;return response}catch(e){row.error=e.code??'LIVE_TRANSPORT_FAILED';row.elapsedMs=Math.ceil(performance.now()-started);throw error(row.error)}
    },rememberTerminal(response,messageRows,toolRows){invariant(response===lastResponse,'LIVE_TERMINAL_RESPONSE_UNBOUND');for(const m of messageRows)terminalHistory.messages.set(m.eventId,response);for(const r of toolRows){const tool=response.tools.find(t=>t.hostCallId===r.hostCallId);if(tool)terminalHistory.calls.set(r.callId,{reply:response,tool})}},async close(){if(closed)return;closed=true;await proxy.close();evidence.egress={...proxy.counts};invariant(proxy.counts.authorized===requests.filter(r=>r.reserved===true).length&&proxy.counts.denied===0&&proxy.counts.accepted<=proxy.counts.authorized,'LIVE_EGRESS_COUNT_MISMATCH')}}
  }}
}
