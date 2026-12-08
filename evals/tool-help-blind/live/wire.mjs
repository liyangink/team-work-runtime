// OpenAI-completions 公开协议的单目标响应接缝。真实宿主最终 message/schema 全部由 core 审核；只转换协议形状，不筛选业务文字。
import {invariant,sha} from '../core/physical.mjs'
import {exactTarget} from '../core/targets.mjs'
const json=x=>JSON.stringify(x)
const stringify=x=>typeof x==='string'?x:json(x)
const args=x=>typeof x==='string'?x:json(x)
function schema(s){invariant(s&&typeof s.name==='string'&&s.parameters&&typeof s.parameters==='object','LIVE_SCHEMA_UNSUPPORTED');return {type:'function',function:{name:s.name,description:s.description??'',parameters:s.parameters}}}
function hostMessage(m){
  invariant(m&&['system','user','assistant','tool'].includes(m.role)&&Array.isArray(m.content),'LIVE_MESSAGE_UNSUPPORTED')
  const texts=m.content.filter(c=>c.type==='text').map(c=>c.text),reasoning=m.content.filter(c=>c.type==='reasoning').map(c=>c.text),tools=m.content.filter(c=>c.type==='tool-call')
  invariant(texts.length+reasoning.length+tools.length===m.content.length&&[...texts,...reasoning].every(t=>typeof t==='string'),'LIVE_CONTENT_UNSUPPORTED')
  const text=texts.join('\n')
  if(m.role==='tool'){invariant(typeof m.source?.callId==='string'&&!reasoning.length&&!tools.length,'LIVE_TOOL_HISTORY_UNBOUND');return {role:'tool',tool_call_id:m.source.callId,content:text}}
  if(m.role==='assistant')return {role:'assistant',content:text,...(reasoning.length?{reasoning_content:reasoning.join('\n')}:{}),...(tools.length?{tool_calls:tools.map(c=>({id:c.id,type:'function',function:{name:c.name,arguments:args(c.arguments)}}))}:{})}
  invariant(!reasoning.length&&!tools.length,'LIVE_CONTENT_UNSUPPORTED');return {role:m.role,content:text}
}
function terminalMessages(blocks,history){const messages=[],emitted=new Set();let lastCall=null
  const addReply=(reply)=>{if(emitted.has(reply.responseSha256))return;emitted.add(reply.responseSha256);messages.push({role:'assistant',content:reply.messages.join('\n'),...(reply.reasoning?{reasoning_content:reply.reasoning}:{}),...(reply.tools.length?{tool_calls:reply.tools.map(c=>({id:c.hostCallId,type:'function',function:{name:c.name,arguments:args(c.args)}}))}:{})})}
  for(const {kind,content:c,sourceId,origin} of blocks){if(kind==='tool-schemas')continue;
    if(kind==='assistant-message'&&c?.role==='assistant'){messages.push(hostMessage(c));continue}
    if(kind==='tool-result'&&origin?.hostCallId){messages.push({role:'tool',tool_call_id:origin.hostCallId,content:stringify(c)});continue}
    if(kind==='assistant-message'&&history?.messages.has(sourceId)){const reply=history.messages.get(sourceId);invariant(reply.messages.includes(c),'LIVE_TERMINAL_RESPONSE_UNBOUND');addReply(reply);continue}
    if(kind==='tool-call'){const bound=history?.calls.get(c.callId);if(bound){const {reply,tool}=bound;invariant(tool.name===c.name&&json(tool.args)===json(c.args),'LIVE_TERMINAL_CALL_UNBOUND');addReply(reply);lastCall=tool.hostCallId;continue}invariant(!history,'LIVE_TERMINAL_CALL_UNBOUND');let prev=messages.at(-1);if(prev?.role!=='assistant'||prev.tool_calls===undefined){prev={role:'assistant',content:'',tool_calls:[]};messages.push(prev)}prev.tool_calls.push({id:c.callId,type:'function',function:{name:c.name,arguments:args(c.args)}});lastCall=c.callId;continue}
    if(kind==='tool-result'&&lastCall){messages.push({role:'tool',tool_call_id:lastCall,content:stringify(c)});lastCall=null;continue}
    messages.push({role:['l0','system'].includes(kind)?'system':kind==='assistant-message'?'assistant':'user',content:stringify(c)})
  }return messages
}
export function wireBody(blocks,{native,target,terminalHistory}){
  const messages=native?blocks.filter(b=>b.sourceId.startsWith('session/')).map(b=>hostMessage(b.content)):terminalMessages(blocks,terminalHistory)
  const schemas=native?blocks.filter(b=>b.sourceId.startsWith('schema/')).map(b=>b.content):blocks.find(b=>b.sourceId==='frozen/tool-definitions')?.content
  invariant(Array.isArray(schemas)&&schemas.length&&messages.length,'LIVE_WIRE_INPUT_UNRESOLVED')
  // 已核宿主 pi-ai 1.3.0 的 ZAI detectCompat/buildParams：两种获准目标明确 high 进入 thinking enabled，线路自身不发不支持的 reasoning_effort 字段。
   invariant(target.provider!=='zhipu'||exactTarget(target),'LIVE_TARGET_UNAUTHORIZED');
  invariant(target.reasoningEffort==='high','LIVE_EFFORT_UNRESOLVED');return {model:target.model,messages,tools:schemas.map(schema),thinking:{type:'enabled',clear_thinking:false},stream:true,stream_options:{include_usage:true}}
}
export function parseReply(value,target){
  invariant(value&&Array.isArray(value.choices)&&value.choices.length===1&&(!value.model||value.model===target.model),'LIVE_RESPONSE_TARGET_UNVERIFIED')
  const choice=value.choices[0],message=choice.message;invariant(message?.role==='assistant'&&['stop','tool_calls','length'].includes(choice.finish_reason),'LIVE_RESPONSE_SHAPE_UNSUPPORTED')
  const text=message.content??'',reasoning=message.reasoning_content??message.reasoning??'';invariant(typeof text==='string'&&typeof reasoning==='string','LIVE_RESPONSE_CONTENT_INVALID')
  const tools=(message.tool_calls??[]).map(c=>{invariant(c.type==='function'&&typeof c.id==='string'&&c.id.length&&typeof c.function?.name==='string'&&typeof c.function.arguments==='string','LIVE_TOOL_RESPONSE_INVALID');let parsed;try{parsed=JSON.parse(c.function.arguments)}catch{invariant(false,'LIVE_TOOL_ARGUMENTS_INVALID')}invariant(parsed&&typeof parsed==='object'&&!Array.isArray(parsed),'LIVE_TOOL_ARGUMENTS_INVALID');return {hostCallId:c.id,name:c.function.name,args:parsed}})
  invariant(new Set(tools.map(c=>c.hostCallId)).size===tools.length&&(!tools.length||choice.finish_reason==='tool_calls'),'LIVE_TOOL_RESPONSE_INVALID')
  const count=n=>Number.isSafeInteger(n)&&n>=0?n:null,u=value.usage??{};
  return {messages:text?[text]:[],reasoning,tools,finishReason:choice.finish_reason,usage:{inputTokens:count(u.prompt_tokens),outputTokens:count(u.completion_tokens),cacheReadTokens:count(u.prompt_tokens_details?.cached_tokens),cacheWriteTokens:null,reasoningTokens:count(u.completion_tokens_details?.reasoning_tokens)},responseSha256:sha(json(value))}
}

// 原生 OpenAI 兼容流：严格聚合同一选择的原始增量；usage 仅采用实际服务流返回。
export function parseStreamReply(raw,target){
  const out={model:null,choices:[{finish_reason:null,message:{role:'assistant',content:'',reasoning_content:'',tool_calls:[]}}]},tools=new Map();let complete=false;
  for(const line of raw.split(/\r?\n/)){if(!line.startsWith('data:'))continue;const v=line.slice(5).trim();if(v==='[DONE]'){complete=true;continue}if(!v)continue;let x;try{x=JSON.parse(v)}catch{invariant(false,'LIVE_STREAM_JSON_INVALID')}invariant(!x.error&&Array.isArray(x.choices),'LIVE_STREAM_ERROR');if(x.model){invariant(x.model===target.model&&(!out.model||out.model===x.model),'LIVE_RESPONSE_TARGET_UNVERIFIED');out.model=x.model}if(x.usage)out.usage=x.usage;for(const c of x.choices){invariant(c.index===0,'LIVE_STREAM_CHOICE_UNSUPPORTED');const d=c.delta??{},m=out.choices[0].message;if(d.content!=null){invariant(typeof d.content==='string','LIVE_RESPONSE_CONTENT_INVALID');m.content+=d.content}const thinking=d.reasoning_content??d.reasoning??d.reasoning_text;if(thinking!=null){invariant(typeof thinking==='string','LIVE_RESPONSE_CONTENT_INVALID');m.reasoning_content+=thinking}for(const t of d.tool_calls??[]){invariant(Number.isSafeInteger(t.index)&&t.index>=0,'LIVE_TOOL_RESPONSE_INVALID');const row=tools.get(t.index)??{id:null,type:'function',function:{name:'',arguments:''}};if(t.id!=null){invariant(!row.id||row.id===t.id,'LIVE_TOOL_RESPONSE_INVALID');row.id=t.id}if(t.type)invariant(t.type==='function','LIVE_TOOL_RESPONSE_INVALID');if(t.function?.name!=null)row.function.name+=t.function.name;if(t.function?.arguments!=null)row.function.arguments+=t.function.arguments;tools.set(t.index,row)}if(c.finish_reason!=null)out.choices[0].finish_reason=c.finish_reason}}
  invariant(complete&&out.model===target.model&&out.choices[0].finish_reason,'LIVE_STREAM_INCOMPLETE');out.choices[0].message.tool_calls=[...tools].sort((a,b)=>a[0]-b[0]).map(x=>x[1]);return {...parseReply(out,target),responseSha256:sha(raw)}
}
