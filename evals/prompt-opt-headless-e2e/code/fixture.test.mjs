// 只用合成配置和回环测试数据；绝不读真实认证、启动模型或连接外部网络。
import assert from 'node:assert/strict'
import test from 'node:test'
import net from 'node:net'
import { selectRoute } from './auth.mjs'
import { egress } from './egress.mjs'
const target={provider:'sample-provider',model:'sample-model',reasoningEffort:'max'}
const route={api:'openai-completions',baseURL:'https://example.invalid/v1',apiKeyEnv:'SYNTHETIC_CREDENTIAL',models:[{id:'sample-model',reasoningEfforts:{max:'Max'}},{id:'other-model',reasoningEfforts:{max:'Max'}}]}
const patch=r=>[{id:'llm-pi-ai',config:{providers:{'sample-provider':r}}}]
test('仅选中唯一授权模型，认证引用与路由分离，其他模型不复制',()=>{const selected=selectRoute(patch(route),target);assert.equal(selected.ref,'SYNTHETIC_CREDENTIAL');assert.equal(selected.route.models.length,1);assert.equal(selected.route.models[0].id,target.model);assert.ok(!Object.hasOwn(selected.route,'apiKeyEnv'))})
test('重复 provider、缺强度、内嵌密钥、非 HTTPS 或其他私有字段全部拒绝',()=>{assert.throws(()=>selectRoute([...patch(route),...patch(route)],target));for(const r of [{...route,models:[{...route.models[0],reasoningEfforts:{high:'High'}}]},{...route,baseURL:'http://example.invalid'},{...route,baseURL:'https://example.invalid/?token=synthetic'},{...route,headers:{Authorization:'synthetic'}},{...route,models:[{...route.models[0],apiKey:'fake'}]}])assert.throws(()=>selectRoute(patch(r),target))})
function client(port,authority){return new Promise((resolve,reject)=>{let response='';const socket=net.connect({host:'127.0.0.1',port});socket.setTimeout(3000,()=>socket.destroy(Error('测试超时')));socket.once('error',reject);socket.once('connect',()=>socket.write('CONNECT '+authority+' HTTP/1.1\r\nHost: '+authority+'\r\n\r\n'));socket.on('data',b=>{response+=b.toString();if(response.includes('\r\n\r\n')){socket.destroy();resolve(response)}})})}
test('单目标 CONNECT 入口拒绝未授权目的地，并允许唯一合成目的地且退出',async()=>{const local=net.createServer();await new Promise(resolve=>local.listen(0,'127.0.0.1',resolve));const port=local.address().port;const relay=await egress(new URL('https://127.0.0.1:'+port+'/v1'));try{assert.match(await client(relay.port,'example.invalid:443'),/^HTTP\/1.1 403/);assert.match(await client(relay.port,'127.0.0.1:'+port),/^HTTP\/1.1 200/);assert.deepEqual(relay.counts,{accepted:1,denied:1,connectError:0})}finally{await relay.close();await new Promise(resolve=>local.close(resolve))}})
