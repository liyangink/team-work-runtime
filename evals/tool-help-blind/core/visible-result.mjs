// 目标只接收宿主实际回放的文本块解析值；原 execute 对象只留给可信观察和裁判。
import {sha,invariant} from './physical.mjs'
import {isDeepStrictEqual as same} from 'node:util'
export const digest=x=>sha(typeof x==='string'?x:JSON.stringify(x))
const textOf=blocks=>{invariant(Array.isArray(blocks)&&blocks.length&&blocks.every(b=>b.type==='text'&&typeof b.text==='string'),'VISIBLE_BLOCKS_UNRESOLVED');return blocks.map(b=>b.text).join('\n')}
export function decodeVisibleTool(name,blocks){
 const text=textOf(blocks),locator=/Full formatted result stored at: (.+?)\. Use read with offset\/limit/.exec(text);
 if(locator)return {complete:false,value:{ok:false,code:'VISIBLE_ATTACHMENT_REQUIRED',attachment:{file:locator[1]}}};
 try{const value=JSON.parse(text);return {complete:true,value}}catch{}
 if(name==='read'){
  const m=/<path>([^\n]+)<\/path>\n<type>file<\/type>\n<content>\n([\s\S]*?)\n<\/content>$/.exec(text);if(!m)return {complete:false,value:{ok:false,code:'VISIBLE_READ_UNRESOLVED',text}};
  const all=m[2].split('\n'),lines=all.map(s=>/^([0-9]+): (.*)$/.exec(s)).filter(Boolean).map(([,n,text])=>({number:Number(n),text})),end=/\(End of file - total ([0-9]+) lines\)/.exec(m[2]),range=/\(Showing lines [0-9]+-[0-9]+ of ([0-9]+)\./.exec(m[2]);
  const totalLines=Number(end?.[1]??range?.[1]??0)||null,complete=!!totalLines&&lines.length>0&&!lines.some(l=>/\.\.\. \(line truncated to [0-9]+ chars\)$/.test(l.text));
  return {complete,value:{path:m[1],offset:lines[0]?.number??null,lines,totalLines}}
 }
 if(name==='skill'){
  const m=/<skill_content name="([^"\n]+)">\n<skill_resources>\nBase directory for this skill: ([^\n]+)\n[\s\S]*?<\/skill_resources>\n\n<skill_instructions>\n([\s\S]*)\n<\/skill_instructions>\n<\/skill_content>$/.exec(text);if(m)return {complete:true,value:{name:m[1],resourceBase:{kind:'directory',path:m[2]},content:m[3]}}
 }
 // 没有公开结构的响应只返回实际可见文字；不得从原始值补字段。
 return {complete:true,value:{text}}
}
export function replayedTool(e,row,{requireComplete=false}={}){
 if(!row)return null;if(e.surface==='T'){
  const r=e.events.find(x=>x.kind==='request'&&x.session===row.session&&x.seq>row.seq&&x.blocks?.some(b=>b.kind==='tool-result'&&b.sourceId===row.eventId&&same(b.content,row.result)));
  return r?{complete:true,value:structuredClone(row.result),requestId:r.requestId}:null
 }
 const proof=e.events.find(x=>x.kind==='tool/visible'&&x.toolResult===row.eventId&&x.session===row.session&&x.seq>row.seq);if(!proof)return null;
 const req=e.events.find(x=>x.kind==='request'&&x.requestId===proof.requestId&&x.session===row.session&&x.seq>row.seq&&x.seq<proof.seq);
 const block=req?.blocks?.find(b=>b.content?.role==='tool'&&b.content.source?.callId===row.hostCallId);if(!block||!same(block.content.content,proof.blocks)||proof.digest!==digest(proof.blocks))return null;
 let v;try{v=decodeVisibleTool(row.name,proof.blocks)}catch{return null}if(!same(v,proof.decoded)||requireComplete&&!v.complete)return null;
 return {...v,requestId:req.requestId,ref:proof.eventId}
}
// 对精确附件的合法实际 read 前后逐行合并；任何截断、跳行、异会话或错误路径不补齐。
export function reconstructedAttachment(e,source,through=Infinity){
 const original=replayedTool(e,source);if(original?.complete||original?.value?.code!=='VISIBLE_ATTACHMENT_REQUIRED')return null;
 const file=original.value.attachment.file,att=source.attachment;if(!att||att.file!==file)return null;
 const lines=new Map();let total=null;
 for(const r of e.events.filter(x=>x.kind==='tool/result'&&x.name==='read'&&x.session===source.session&&x.seq>source.seq&&x.seq<through&&x.args?.file_path===file)){
  const read=replayedTool(e,r,{requireComplete:true});if(!read||read.value.path!==file||!read.value.totalLines)return null;if(total!==null&&total!==read.value.totalLines)return null;total=read.value.totalLines;
  for(const l of read.value.lines){if(lines.has(l.number)&&lines.get(l.number)!==l.text)return null;lines.set(l.number,l.text)}
 }
 if(!total||lines.size!==total||Array.from({length:total},(_,i)=>i+1).some(n=>!lines.has(n)))return null;
 const text=Array.from({length:total},(_,i)=>lines.get(i+1)).join('\n');if(sha(text)!==att.sha256||Buffer.byteLength(text)!==att.bytes)return null;
 try{return decodeVisibleTool(source.name,[{type:'text',text}])}catch{return null}
}
export function publicToolValue(e,row,{through=Infinity}={}){const v=replayedTool(e,row,{requireComplete:true});return v?.value??reconstructedAttachment(e,row,through)?.value??null}
