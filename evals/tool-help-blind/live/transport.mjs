// 唯一外发位置；可信外层保有认证，DSH/CLI/文件服务继续全断网。无重试、重定向、其他 provider 或代理回落。
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import {randomBytes} from 'node:crypto'
import {invariant,sha} from '../core/physical.mjs'
import {exactTarget,GLM53_TARGET} from './auth.mjs'
import {singleTargetEgress} from './egress.mjs'
import {wireBody,parseStreamReply} from './wire.mjs'
import {privatePathMarkers} from '../judge/content.mjs'
import {validateBatchApproval,openBatchLedger} from '../core/budget.mjs'
import {openResponseSeam} from './response-seam.mjs'
function error(code){return Object.assign(new Error(code),{code})}
function connect(proxy,url,token,signal){return new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port:proxy.port,method:'CONNECT',path:url.hostname+':443',headers:{'Proxy-Authorization':'Bearer '+token},agent:false,signal});req.once('error',()=>reject(error('LIVE_CONNECT_FAILED')));req.once('connect',(r,socket,head)=>{if(r.statusCode!==200||head.length){socket.destroy();reject(error('LIVE_CONNECT_DENIED'));return}const secure=tls.connect({socket,servername:url.hostname,rejectUnauthorized:true,ALPNProtocols:['http/1.1']});let done=false;const stop=()=>secure.destroy(error('LIVE_CONNECT_ABORTED'));signal.addEventListener('abort',stop,{once:true});secure.once('error',()=>{signal.removeEventListener('abort',stop);if(!done)reject(error('LIVE_TLS_FAILED'))});secure.once('secureConnect',()=>{done=true;signal.removeEventListener('abort',stop);resolve(secure)});if(signal.aborted)stop()});req.end()
})}
async function post(proxy,url,secret,body,signal,onSent,validateResponse){
  const token=randomBytes(24).toString('hex'),ticket=proxy.authorize(token),socket=await connect(proxy,url,token,signal)
  const agent=new https.Agent({keepAlive:false,maxSockets:1});agent.createConnection=()=>socket
  try{const raw=await new Promise((resolve,reject)=>{
    const request=https.request({host:url.hostname,port:443,path:url.pathname.replace(/\/$/,'')+'/chat/completions',method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),Connection:'close'},agent,signal},res=>{const chunks=[];let size=0;res.on('data',b=>{size+=b.length;if(size>16*1024*1024){request.destroy(error('LIVE_RESPONSE_SIZE_LIMIT'));return}chunks.push(b)});res.once('error',()=>reject(error('LIVE_RESPONSE_IO_FAILED')));res.once('end',()=>{if(res.statusCode!==200){reject(error('LIVE_HTTP_'+res.statusCode));return}if(!res.complete){reject(error('LIVE_RESPONSE_IO_FAILED'));return}resolve({value:Buffer.concat(chunks).toString('utf8'),bytes:size})})});request.once('error',e=>reject(error(e.code==='LIVE_RESPONSE_SIZE_LIMIT'?e.code:'LIVE_REQUEST_IO_FAILED')));onSent();request.end(body)
  });const reply=validateResponse(raw);
    // TLS/HTTP 完整、实际流终止及目标别名已通过解析，计量齐备才记可信清理边界；其后的 ledger 和隐私扫描仍照常执行。
    if([reply.usage?.inputTokens,reply.usage?.outputTokens].every(n=>Number.isSafeInteger(n)&&n>=0))ticket.beginResponseCleanup();return reply
  }finally{agent.destroy();socket.destroy()}
}
export function createLiveTransport({auth,target,judge,approval,ledgerDirectory,verifyProviderBound,privatePaths=[],devTune=false}){
  const {unbounded}=validateBatchApproval(approval);invariant(approval.mode==='live'&&typeof ledgerDirectory==='string'&&(unbounded||typeof verifyProviderBound==='function')&&approval.target.route===target?.provider&&approval.target.model===target?.model&&approval.target.effort===target?.reasoningEffort,'LIVE_APPROVAL_REQUIRED');
  invariant(exactTarget(target)&&auth?.model===target.model&&auth.effort===target.reasoningEffort&&auth.compatibility==='zai-native-thinking','LIVE_TARGET_UNAUTHORIZED');
  invariant(typeof devTune==='boolean'&&(!devTune||target.model===GLM53_TARGET.model&&approval.batch==='calibration'&&/^dev-smoke-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(approval.decisionRef)),'LIVE_DEV_EGRESS_CONTEXT');
  const url=new URL(auth.baseURL);invariant(url.protocol==='https:'&&['open.bigmodel.cn','api.z.ai'].includes(url.hostname)&&!url.username&&!url.password&&!url.search&&!url.hash&&(!url.port||url.port==='443'),'LIVE_ROUTE_HTTPS_REQUIRED');
  const privateValues=[{category:'auth-secret',value:auth.secret},...[auth.credentialRef,auth.baseURL,url.origin,url.hostname].map(value=>({category:'route-metadata',value})),...privatePathMarkers(...privatePaths)];
   invariant(privateValues.every(x=>typeof x.value==='string'&&x.value.trim().length>0),'LIVE_AUTH_UNRESOLVED');
  return {target,privateValues,async open(context){const {budget,evidence}=context;invariant(evidence.mode==='live','LIVE_REQUEST_PRECONDITION');let proxy=null;
   const policy={...evidence.auditPolicy,privateValues:[...(evidence.auditPolicy?.privateValues??[]),...privateValues]},seam=openResponseSeam({evidence,approval,ledgerDirectory,target,verifyProviderBound,mode:'live',policy,async exchange({body,onSent}){budget.requireTime();budget.reserve('requests');if(!proxy)proxy=await singleTargetEgress(url,{devTune});return post(proxy,url,auth.secret,JSON.stringify(body),budget.signal,()=>{budget.requireTime();onSent()},raw=>{budget.reserve('outputBytes',raw.bytes);return parseStreamReply(raw.value,target)})}});
   return {async respond(request){return seam.respond({...request,identity:context.evidence.sessionIdentity})},chargeTool:seam.chargeTool,stop:seam.stop,async close(){try{if(proxy){await proxy.close();evidence.egress={...proxy.counts};invariant(proxy.counts.denied===0,'LIVE_EGRESS_COUNT_MISMATCH')}}finally{seam.close()}}}
  }}
}
