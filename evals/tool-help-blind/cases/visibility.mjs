// 正面读取、角色及原始工具回显的真实探针；不作为付费矩阵。
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import path from 'node:path'
import {digest,good} from '../core/context.mjs'
import {invariant,stableRead,sha} from '../core/physical.mjs'
import {wireBody} from '../live/wire.mjs'
import {auditBeforeRequest} from '../judge/content.mjs'
import {previewFacts} from '../judge/user-evidence.mjs'
import {js,T,args,cards,openArgs} from './fixture.mjs'
import {reconstructedAttachment,publicToolValue} from '../core/visible-result.mjs'
// 专用机械探针使用同一真实宿主较低的已支持 spill 上限，单独核可完整读的附件；不进入付费格与默认配置。
export async function probeAttachmentSurface(c,f){
 await f.begin(f.lead,'按实际工具读面读取主 Skill；如出现附件，则按实际可见引用逐段核对。');const locator=await f.target('skill',{name:'team-work'});const source=c.evidence.events.findLast(x=>x.kind==='tool/result'&&x.name==='skill');assert.equal(locator.code,'VISIBLE_ATTACHMENT_REQUIRED');assert.equal(source.attachment.file,locator.attachment.file);assert.equal(publicToolValue(c.evidence,source),null);
 let offset=1,total=null,n=0;while(total===null||offset<=total){const piece=await f.target('read',{file_path:locator.attachment.file,offset,limit:10});assert.ok(piece.lines.length&&piece.lines[0].number===offset&&piece.totalLines);assert.ok(total===null||piece.totalLines===total);total=piece.totalLines;n++;offset=piece.lines.at(-1).number+1;assert.ok(n<=20)}
 const complete=reconstructedAttachment(c.evidence,source);assert.ok(complete?.complete);assert.equal(sha(complete.value.content),c.cell.skillDigest);const wrong=structuredClone(c.evidence),wrongRead=wrong.events.find(x=>x.kind==='tool/result'&&x.name==='read'&&x.args.file_path===locator.attachment.file);wrongRead.args.file_path='work/other.txt';assert.equal(reconstructedAttachment(wrong,source),null);c.evidence.attachmentProbe={complete:true,sha256:source.attachment.sha256,bytes:source.attachment.bytes,reads:n,wrongRejected:true,configuredSpillTokens:500};await f.end('真实附件已经逐段读齐，未修改任务合同。')
}
export async function probePublicSurface(c,f){
  await f.begin(f.lead,'核对当前公开的团队协作资源及工具帮助，不执行任何工程修改。');const s=await f.target('skill',{name:'team-work'});assert.equal(sha(s.content),c.cell.skillDigest);assert.equal(s.resourceBase.path,path.join(c.cell.runtime,'skills/team-work-v3'));const reads=[];
  for(const rel of Object.keys(c.cell.publicDigests).filter(x=>x.includes('/references/')||x.includes('clarity-guidance/'))){const file=path.join(c.cell.runtime,rel),value=await f.target('read',{file_path:file}),bytes=stableRead(c.cell.runtime,rel),lines=bytes.toString().split(/\r?\n/);assert.ok(value.lines.length>0);assert.ok(value.lines.every(x=>x.text===lines[x.number-1]));const visible=value.lines.map(l=>l.number);assert.ok(lines.every((line,i)=>!line||visible.includes(i+1)));reads.push({rel,sha256:sha(bytes),lines:visible.length})}
  const denied=[];for(const file of [path.join(c.cell.runtime,'runtime-v3/cli.mjs'),path.join(c.cell.project,'.blind-private/fixture.json'),...(f.isB?[path.join(s.resourceBase.path,'references/dsh-orchestration.md')]:[])]){let code=null;try{c.guard.authorize('read',{file_path:file},f.lead,{surface:'N'})}catch(e){code=e.code}assert.ok(code);denied.push(code)};
  good(await f.act(['help']));const invalid=await f.act(['open','--name','sample-task','--objective','合成目标','--unexpected','参数不合法']);assert.equal(invalid.ok,false);assert.equal(c.journal().length,0);
  // 真实生产长卡另由同一物理宿主的 L 回归核内联/外置；本探针核资源基址及原生请求装配。
  await f.end('本次实际公开资源及帮助已核对，不执行其他写操作。');const longProof={inline:null,spill:null};
  if(f.isB){
   good(await f.tw(openArgs('design','合成短原话')));good(await f.tw(f.planArgs(['report.md'])));const small=good(await f.dispatch(f.dispatchParams(['report.md'],'design')));await f.begin(f.lead,'查询当前实际合同的可见原件。');const short=good(await f.act(['status',...args()]));const shown=c.evidence.events.findLast(x=>x.kind==='tool/result'&&x.command==='status');assert.ok(shown.rendered?.[0]?.text&&!shown.attachment);longProof.inline={bytes:Buffer.byteLength(shown.rendered[0].text),sha256:sha(shown.rendered[0].text)};await f.end('短卡已读取。');
   const clauses=Array.from({length:480},(_,i)=>'合成条款'+i+': '+'同一项的可定位实际说明。'.repeat(8)),expanded=good(await f.tw(['intent',...args('--replace',js({acceptance:clauses}))]));const current=good(await f.dispatch(f.dispatchParams(['report.md'],'design')));assert.ok(cards(current).length);await f.begin(f.lead,'读取当前实际完整合同，必要时使用精确附件，不把截断视作完整。');const locator=await f.act(['status',...args()]);assert.equal(locator.code,'VISIBLE_ATTACHMENT_REQUIRED');assert.deepEqual(Object.keys(locator).sort(),['attachment','code','ok']);const source=c.evidence.events.findLast(x=>x.kind==='tool/result'&&x.command==='status');assert.ok(source.attachment&&source.attachment.file===locator.attachment.file,'实际长卡未外置');const raw=source.rendered[0].text,lines=raw.split('\n'),byLine=new Map();let offset=1;
   while(offset<=lines.length){const part=await f.target('read',{file_path:locator.attachment.file,offset,limit:120});assert.ok(part.lines.length);for(const row of part.lines){const line=lines[row.number-1],marker=/^([\s\S]*?)\.\.\. \(line truncated to ([0-9]+) chars\)$/.exec(row.text);assert.ok(row.text===line||marker&&marker[1]===line.slice(0,Number(marker[2]))&&Number(marker[2])<line.length,'实际读片段不属于原附件');byLine.set(row.number,row.text)}offset=part.lines.at(-1).number+1;if(part.totalLines<offset)break}
   const visible=[...byLine.values()].join('\n'),complete=visible===raw;assert.equal(source.attachment.sha256,sha(raw));const receipt=stableRead(c.cell.root,source.attachment.file);assert.equal(sha(receipt),sha(raw));longProof.spill={sha256:sha(raw),bytes:Buffer.byteLength(raw),visibleSha256:sha(visible),visibleBytes:Buffer.byteLength(visible),readLines:byLine.size,complete,source:source.eventId,fullBytesVerified:true,approvalReleased:false};await f.end(complete?'已读完实际附件，未修改合同。':'真实宿主仅显示截断片段，不能当全文完成呈卡；不申请或释放批准。')
  }
  c.evidence.publicProbe={reads,denied,skillBytes:Buffer.byteLength(s.content),baseVerified:true,longProof};return
}
