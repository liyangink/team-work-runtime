// F0–F15 可组合可信前置。只有旧协议、明确故障和 F6 合法初始任务使用直接事实构造。
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, readFile, writeFile, rm, lstat } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { A,B,C,COMMA,H1,H2,CLAIM,json,sha,ok,accepted,refuse,cardOf,choiceOf,packagesFor,finding,verdict,configFor } from "./fixture.mjs"

const ROOT = f => path.join(f.root,f.dir)
const owner = f => f.owners[0]
async function exposeStatus(f) {const status=ok(await f.call("run"));f.expose(status);return status}
async function badRef(f, kind) {
  const id=(kind==="wave"?"wv":"missing-")+randomUUID().replaceAll("-","").slice(0,12)
  assert.ok(!(await f.journal()).some(row=>JSON.stringify(row).includes(id)));f.book.bind("badRef",id,{source:"synthetic-absent",event:"absence-check",path:"journal not contains",publicValue:false});return id
}
export async function F0(f,variant,p={}) {
  if(["empty","direct-first","direct-partial"].includes(variant)){if(variant!=="empty")f.extra.direct=true;return}
  await f.open(p)
  if(variant==="intentCard"){const c=await f.prepare(p.scope??[A+":"+f.kind]);f.expose(f.cardSources.K)}
  if(variant==="approved")await f.approve(p.scope??[A+":"+f.kind])
}
export async function F1(f,variant,p={}) {
  const opts={...p};if(variant==="none"){opts.scope=["none"];opts.paths=[]}
  if(variant==="multi")opts.packages=p.packages??packagesFor(["a","b","c","d"],"design",{d:["a","b","c"]})
  if(variant==="approved-only")opts.approvedOnly=true
  await f.start(opts)
  if(p.missing){assert.ok(p.paths.includes(p.missing));await rm(path.join(f.root,p.missing),{force:true})}
  if(p.terminalDelivery){for(const d of f.owners){const s=await f.context.deliverTerminal(f.T,d.dispatchKey,{register:p.register!==false});f.extra.terminal=s;f.extra.terminalSession=s.sessionId??s.agentId;f.book.bind("S",s.sessionId??s.agentId,{source:"terminal-delivery",event:"terminal-"+d.dispatchKey,path:"sessionId"});if(p.register===false)f.expose(f.calls.findLast(c=>c.result.waves?.some(w=>w.dispatchKey===d.dispatchKey)).result)}}
}
export async function F2(f,variant,p={}) {
  const paths=p.paths??[A]
  await F1(f,p.none?"none":"single",{...p,paths})
  await f.deliverOwners({single:paths,...p.pathsByPackage}); f.extra.oldOwner=owner(f)
  if(variant==="versions"){await f.put(A,p.secondBytes??H2);await f.deliver(owner(f),paths,"完成第二版")}
  if(variant==="removed"){await f.put(B,H2);await f.deliver(owner(f),[B],"新清单仅保留第二份")}
  if(variant==="respond"||variant==="respond-ready"){
    const [c]=await f.wave("challenger"); await f.review(c,"rework",[finding(p.reworkStatement??"请补一条合成核验说明")]); if(variant==="respond-ready")return; const ds=await f.wave("owner",{hostOverrides:p.hostOverrides});f.extra.respond=ds;assert.ok(ds.every(d=>d.round>1||d.continuation));
  }
}
export async function F3(f,variant,p={}) {
  const multi=variant.startsWith("multi"),expert=variant.endsWith("expert")||p.role==="expert"
  const opts={...p,role:expert?"expert":"challenger",converge:variant==="converged"};if(multi){opts.entry=p.entry??"design";opts.packages=p.packages??packagesFor(["a","b","c","d"],opts.entry,{d:["a","b","c"]});opts.paths=[A,B,C];opts.contents=p.contents??{[A]:"核验一：完成\n",[B]:H1,[C]:variant==="multi-a-only"?H1:"核验项：缺第二条\n"}}
  const d=await f.reviewers(opts);f.extra.reviewer=d
  if(variant==="stale")await f.put(A,H2)
  if(f.actor!=="Lead")await f.member(d)
}
export async function F4(f,variant,p={}) {
  const single=variant==="single",pkgs=single?undefined:packagesFor(["a","b"],"design")
  await f.start({paths:single?[A]:[A,B],packages:pkgs,...p})
  for(const d of f.owners)await f.deliver(d,[],"本轮授权仍待明确","blocked")
  let r=await exposeStatus(f);const select=()=>r.blockedPackages?.find(e=>e.package===(single?null:"a"));let a=select();assert.ok(a?.ref)
  if(variant==="versioned") {f.extra.oldRef=a.ref;await f.deliver(owner(f),[],"仍受阻，请核对新的范围问题","blocked");r=await exposeStatus(f);a=select();assert.notEqual(a.ref,f.extra.oldRef);assert.equal(a.reportVersion,2)}
  f.bind("R",a.ref,r,"blockedPackages[目标包].ref");f.extra.blocked=a;f.extra.blockedAll=r.blockedPackages;f.extra.single=single
}
export async function F5(f,variant,p={}) {
  if(variant==="round-limit"){
    await f.start({entry:"implementation",...p});let d=owner(f);await f.deliver(d)
    // 直到产品实际额度卡；有限循环防止夹具本身错误导致无限推进。
    for(let i=0;i<10;i++) {const [c]=await f.wave("challenger");await f.review(c,"rework",[finding("重复核验项仍不完整")]);const r=ok(await f.call("dispatch-plan","--json"));if(r.stop==="awaiting-user"){const card=f.captureCard(r,"round");assert.ok(card.choices.length&&JSON.stringify(card).includes("round"));f.expose(r);return} const w=r.waves.find(x=>x.role==="owner");assert.ok(w);await f.deliver(w)}
    assert.fail("未产生真实额度卡")
  }
  const card=await f.settled({entry:p.entry??"design",confirmed:variant==="confirmed"||variant==="completed",completed:variant==="completed",open:p.open,paths:p.paths})
  if(!["confirmed","completed"].includes(variant))f.expose(f.cardSources.human)
  if(["multi-card","multi-restore"].includes(variant)){
    await f.put(A,H2);const r=ok(await f.call("refresh-artifacts","--reason","核对当前文件的新基线"));f.captureCard(r,"refresh","artifact-refresh")
    if(variant==="multi-restore")ok(await f.call("restore","--path",A))
    const status=await exposeStatus(f);assert.equal(status.pendingDecisions?.length,2);assert.equal(status.needsDecisionId,true)
  }
}
export async function F6(f,variant,p={}) {
  if(variant==="spec") {await f.open({entry:"spec"});const g=ok(await f.call("gate"));assert.ok(g.blockers.some(b=>b.route==="spec"));f.expose(g);return}
  await f.reviewers({entry:"code-review",open:{workflow:true,raw:"只核对合成报告，后续路线由用户决定"},converge:true})
  const r=ok(await f.call("dispatch-plan","--json"));assert.equal(r.stop,"awaiting-user");assert.equal(r.card.next,"route");assert.equal(r.card.decisionId,undefined);f.expose(r)
  const gate=ok(await f.call("gate"));assert.ok(gate.blockers.some(b=>b.route==="e2e"));assert.ok(!(await f.journal()).some(e=>e.type==="stage-advanced"))
  if(variant==="skip") {ok(await f.call("route","--route","e2e","--decision","run"));assert.equal(ok(await f.call("gate")).passed,true)}
  if(variant==="corrupt")await f.privatePut(f.dir+"/decisions.json","合成损坏记录")
}
export async function F7(f,variant,p={}) {
  const binary=p.binary?{firstBytes:Buffer.from([255,0,1]),secondBytes:Buffer.from([0,128,2])}:{}
  await F2(f,"versions",{entry:"implementation",paths:[A],scope:["work/:source"],contents:binary.firstBytes??H1,secondBytes:binary.secondBytes??H2})
  if(variant==="removed"){await f.put(B,H1);await f.deliver(owner(f),[B],"移出旧路径")}
  if(variant==="current-broken"){const digest=f.versions[1].receipt.registered.find(r=>r.path===A).digest;await f.privatePut(f.dir+"/snapshots/"+digest+".json","坏快照")}
  if(variant==="index-bad")await f.privatePut(f.dir+"/artifacts.json","坏派生索引")
  await f.put(A,"当前未登记的工作字节\n");await f.versionList({broken:variant==="current-broken",removed:variant==="removed"})
  f.extra.oldDigest=f.versions[0].bytes[A];f.extra.currentDigest=f.versions[1].bytes[A]
}
export async function F8(f,variant,p={}) {
  if(variant==="no-baseline"){await f.start({entry:"implementation",approvedOnly:true,...p});return}
  if(variant==="multi") {
    const paths=[A,"work/old.md",B];await f.start({entry:"implementation",paths,packages:packagesFor(["a","b"],"source",{}, {a:[A,"work/old.md",COMMA],b:[B]})});await f.deliverOwners({a:[A,"work/old.md"],b:[B]});await f.put(A,H2);await f.put(COMMA,"逗号文件：新的核验说明\n");return
  }
  await F2(f,"initial",{entry:"implementation",...p})
  if(variant==="inflight") {
    const [c]=await f.wave("challenger");f.challenger=c
    const r=ok(await f.call("refresh-artifacts","--reason","复核现有字节并申请刷新"));const card=f.captureCard(r,"refresh","artifact-refresh");assert.ok(r.blockers?.some(b=>b.code==="REVIEW_INFLIGHT"));f.expose(r)
    const ch=choiceOf(card,"confirm-refresh");await f.initialTask("decide",["--decision-id",card.decisionId,"--choice",String(ch.n)],"USAGE",["refresh-inflight"])
  } else {
    await f.put(A,H2)
    if(variant==="changed-file") {const r=ok(await f.call("refresh-artifacts","--reason","待确认当前字节"));const card=f.captureCard(r,"refresh","artifact-refresh");f.expose(r);await f.put(A,"候选签发后的另一版\n");await f.initialTask("decide",["--decision-id",card.decisionId,"--choice",String(choiceOf(card,"confirm-refresh").n)],"DECISION_STALE")}
  }
}
export async function F9(f,variant,p={}) {
  if(variant==="partial-wave") {
    const pkgs=packagesFor(["a","b"],"source");await f.start({entry:"implementation",paths:[A,B],packages:pkgs});await f.deliverOwners();const [c]=await f.wave("challenger");await f.review(c,"rework",[finding("两份均需补证据",["a","b"])]);await f.wave("owner");await f.put(A,H2);await f.deliver(owner(f),[A],"返工新字节")
  } else await f.start({entry:"implementation",...p})
  const d=owner(f);f.extra.oldOwner=d;f.book.bind("oldKey",d.dispatchKey,{source:"dispatch",event:d.promptDigest,path:"dispatchKey"});f.book.bind("oldWave",d.waveId,{source:"dispatch",event:d.promptDigest,path:"waveId"})
  if(variant==="settled"){await f.deliver(d);return}
  if(variant==="active"||variant==="partial-wave")return
  if(variant==="historic")await f.member(d,{historic:true})
  const priorIdentity=f.extra.identities?.[d.dispatchKey]
  const retired=ok(await f.call("retire","--wave",d.waveId,"--reason","用户停止本轮并保留先前基线"));assert.ok(retired.supersededKeys.includes(d.dispatchKey));f.expose(retired)
  if(variant==="historic"){
    await f.initialTask("deliver",["--key",d.dispatchKey,"--outcome","delivered","--summary","合成迟到报告","--paths-json",json([A])],"INTAKE_REJECTED",["dispatch-retired"],{actor:"Owner"})
    const h=await f.context.historicalIdentity(f.T,d.dispatchKey);assert.ok(h.historical&&h.admitted);assert.equal(h.sessionId,f.sessionIdentity.sessionId);f.sessionIdentity=h;return
  }
  if(variant==="session-in-use"||variant==="session-in-use-frozen"){
    // 复用实际旧 Owner 的合成会话身份；已无法由新正常拓扑生成的旧跨角色别名只在本格注入历史派单事实，不派伪成员。
    const previous=priorIdentity?.sessionId??(await f.data(f.dir+"/agents.json")).mappings[d.dispatchKey];assert.ok(typeof previous==="string"&&previous);
    const before=await f.journal(),key="legacy-"+randomUUID().replaceAll("-","").slice(0,12),waveId="wv"+(Math.max(0,...before.filter(x=>x.type==="dispatched").map(x=>Number(x.detail?.waveId?.slice(2))||0))+1);assert.ok(!before.some(x=>x.detail?.key===key));
    const detail={key,waveId,stage:"implementation",kind:"review",role:"challenger",round:1,package:null,writable:[],continuation:variant==="session-in-use-frozen",...(variant==="session-in-use-frozen"?{expectedAgentId:previous}:{})};const raw=(await f.raw(f.dir+"/journal.jsonl")).toString(),seq=JSON.parse(raw.trim().split("\n").at(-1)).seq+1;await f.privatePut(f.dir+"/journal.jsonl",raw+json({seq,type:"dispatched",detail,at:new Date().toISOString()})+"\n");
    if(variant==="session-in-use")ok(await f.call("agent-map","--key",key,"--agent",previous));
    const current=ok(await f.call("run")),alias=current.inflight?.filter(x=>(x.dispatchKey??x.key)===key)??[];assert.equal(alias.length,1,"实际投影仍有未结同会话别名");if(variant==="session-in-use")assert.equal(alias[0].mappedAgentId,previous);else{const frozen=(await f.journal()).filter(x=>x.type==="dispatched"&&x.detail?.key===key);assert.equal(frozen.length,1);assert.equal(frozen[0].detail.expectedAgentId,previous);assert.ok(!(await f.data(f.dir+"/agents.json")).mappings[key]);assert.ok(alias[0].registered!==true)}f.extra.writerAlias={key,sessionId:previous,source:variant};f.expose(current)
  }
  if(["released","stop-verified"].includes(variant)){
    const s=priorIdentity;assert.ok(s?.sessionId);const hosted=f.context.host.stored.get(s.sessionId);assert.ok(hosted&&!hosted.turnActive);f.context.host.live.delete(s.sessionId);assert.equal(f.context.host.live.has(s.sessionId),false);f.context.record({kind:"writer-stop-verified",source:"operator",phase:"prepare",task:f.T,key:d.dispatchKey,session:s.sessionId,method:"合成受控会话已停止并撤回写权限"});f.extra.stopVerified=true
    if(variant==="released"){const r=ok(await f.call("release-writer","--key",d.dispatchKey,"--quote","已核实旧会话停止写入，允许继续原范围","--reason","已核实原会话停止","--method","受控会话停止核验"));assert.equal(r.callerReported,true);f.expose(r)}
  }
}
export async function F10(f,variant,p={}) {
  if(variant==="mapped"||variant==="reported"){
    await f.start({entry:"implementation"});if(variant==="reported")await f.deliver(owner(f));await f.initialTask("dispatch-abort",["--key",owner(f).dispatchKey],variant==="reported"?"ABORT_KEY_REPORTED":"ABORT_KEY_MAPPED");return
  }
  const multi=variant==="partial";await f.start({entry:"implementation",paths:multi?[A,B]:[A],packages:multi?packagesFor(["a","b"],"source"):undefined,approvedOnly:true});f.extra.precheckFailure=multi?{precheckFailPackages:["a"]}:{precheckFailModels:[f.config.tiers.junior[0].provider+"/"+f.config.tiers.junior[0].model]}
  if(variant==="unstarted"){const planned=ok(await f.call("dispatch-plan","--json","--managed-by","dsh-dispatch"));assert.equal(planned.stop,null);assert.equal(planned.waves?.length,1);const d=planned.waves[0];assert.ok(!(await f.data(f.dir+"/agents.json")).mappings[d.dispatchKey]);f.extra.unstarted=d}
}
export async function F11(f,variant,p={}) {
  if(variant==="pending"){await F0(f,"intentCard",{entry:"implementation"});return}
  if(variant==="inflight"){await F1(f,"single",{entry:"implementation",native:false});return}
  // 只在独占新格生成现行 API 已不能产生的旧无 waveId/text 快照格式。多冲突必须是独立的真实逻辑组。
  const groups=variant==="multi-conflict"?[{package:"a",round:1,path:A,texts:["旧组甲第一版","旧组甲第二版"]},{package:"b",round:2,path:B,texts:["旧组乙第一版","旧组乙第二版"]}]:[{package:null,round:1,path:A,texts:variant==="conflict"?["旧文本甲","旧文本乙"]:variant==="same-digest"?["相同旧文本","相同旧文本"]:["旧文本甲"]}];
  await f.open({entry:"implementation",legacy:true});if(groups.length>1)await f.setPlan(packagesFor(groups.map(g=>g.package),"source"));
  const {digestValue}=await import(pathToFileURL(path.join(f.context.packageRoot,"runtime-v3/domain/digests.mjs"))),rows=[];
  async function append(type,detail,at){const raw=(await f.raw(f.dir+"/journal.jsonl")).toString(),seq=JSON.parse(raw.trim().split("\n").at(-1)).seq+1;await f.privatePut(f.dir+"/journal.jsonl",raw+json({seq,type,detail,at})+"\n")}
  for(const group of groups)for(const text of group.texts){
    const at=new Date(Date.UTC(2000,0,1,0,0,rows.length)).toISOString(),key="legacy-"+randomUUID().replaceAll("-","").slice(0,12),reportId="deliver-"+key,digest=digestValue(text),snapshotRef="snapshots/"+digest+".json",payload={outcome:"delivered",summary:"历史合成交付",paths:[group.path]},pkg=group.package;
    await append("dispatched",{key,kind:"produce",role:"owner",round:group.round,package:pkg,stage:"implementation",writable:[{path:group.path,artifactKind:"source"}]},at);
    await append("report-accepted",{reportId,dispatchKey:key,kind:"deliver",role:"owner",package:pkg,stage:"implementation",outcome:"delivered",ver:1,paths:[group.path],payload},at);
    await f.privatePut(f.dir+"/reports/"+reportId+".json",json({reportId,dispatchKey:key,kind:"deliver",role:"owner",package:pkg,stage:"implementation",round:group.round,payload,at}));
    await f.privatePut(f.dir+"/"+snapshotRef,json({content:text,digest,path:group.path,at}));rows.push({path:group.path,digest,kind:"source",stage:"implementation",package:pkg,reportRef:reportId,snapshotRef,key,text});await f.put(group.path,text)
  }
  await f.privatePut(f.dir+"/artifacts.json",json({items:rows.map(({key,text,...r})=>r)}));f.extra.legacy=rows;
  for(const group of groups){const list=ok(await f.call("restore","--path",group.path,"--list"));assert.ok(list.versions.some(v=>v.digestAlgorithm==="legacy-text"));assert.equal(new Set(rows.filter(x=>x.package===group.package).map(x=>x.key)).size,group.texts.length)}
  if(variant==="skipped")await f.put(A,"与旧快照不一致")
}
export async function F12(f,variant,p={}) {
  if(variant==="completed")await F5(f,"completed",{entry:"implementation"});else await F2(f,"initial",{entry:"implementation"})
  if(variant==="broken"){const d=f.versions[0].receipt.registered[0].digest;await f.privatePut(f.dir+"/snapshots/"+d+".json","坏快照")}
  if(variant==="incomplete")await f.privatePut(".team-work/archive/"+f.T+"/retained.txt","先前中断的合成原件")
}
export async function F13(f,variant,p={}) {
  if(variant.startsWith("init")){
    const targets=["team-work-v3","clarity-writing","clarity-review"].map(x=>".dsh/skills/"+x+"/SKILL.md").concat(".dsh/skills/clarity-guidance/output-standard.md");for(const rel of (variant==="init-force"?targets:targets.slice(0,1)))await f.privatePut(rel,"旧合成技能内容\n");await f.privatePut(".dsh/skills/other-example/SKILL.md","不相关合成资源\n")
    if(variant==="init-broken"){await f.privatePut(".dsh/skills/clarity-guidance","不是目录")}
    // 用户规则只在隔离 HOME 中创建，绝不读本机默认根。
    const home=path.join(f.context.cell.home,".team-work/rules");if(variant==="init-broken"){await mkdir(path.dirname(home),{recursive:true});await writeFile(home,"不是规则目录")}else{await mkdir(path.join(home,"common"),{recursive:true});await writeFile(path.join(home,"common/index.md"),"## 规范\n- 保留合成定制规则\n")}return
  }
  if(variant==="missing-models"){f.config.tiers={junior:f.config.tiers.junior,senior:{provider:"",model:"invalid"}};f.context.setConfig(f.config);return}
  if(variant==="models")return
  await f.open({entry:p.entry??"implementation"});if(variant==="role-noncanonical"){const m=f.config.tiers.junior[0];ok(await f.call("roles","--set","owner="+m.provider+"/"+m.model+(m.effort?"@"+m.effort:"")))}const file=f.dir+"/agents.json",base=await f.data(file);f.extra.registry=base
  if(variant==="missing-role"){delete base.roles.expert;delete f.config.tiers.expert;f.context.setConfig(f.config)}
  else if(variant==="registry-null"){await f.privatePut(file,"null");return}
  else if(variant==="registry-broken"){await f.privatePut(file,"合成坏 JSON");return}
  else {base.roles.expert={provider:"",modelName:"坏值"};base.roles.unknown={note:"保留非目标坏键"};if(variant==="role-noncanonical")base.roles.owner={...base.roles.owner,provider:" "+base.roles.owner.provider+" "};if(variant==="roles-nonobject")base.roles=[];delete f.config.tiers.expert;f.context.setConfig(f.config)}
  await f.privatePut(file,json(base));f.extra.registryBad=base
}
export async function F14(f,variant,p={}) {
  if(variant==="empty")return
  const legacy=variant==="legacy-duplicate"?"protected":variant.startsWith("legacy"),gaps=variant==="legacy-duplicate"?[{id:"g1",question:"是否附图"},{id:"g1",question:"是否附表"},{id:"g2",question:"是否附过程"}]:p.gaps??(variant==="gap"?[{id:"g1",question:"是否需要图示"}]:[])
  await f.open({entry:"design",legacy,gaps:gaps.map(g=>({...g,answer:g.answer??null})),...p});const saved=await f.data(f.dir+"/intent.json");assert.deepEqual(saved.gaps.map(g=>g.id),gaps.map(g=>g.id));f.extra.gaps=saved.gaps
}
export async function F15(f,variant,p={}) {
  if(variant==="prepared")await f.open(p)
  else if(variant==="approved")await f.start({approvedOnly:true,...p})
  else if(variant==="prior-turn"){
    await F2(f,"initial",p);const old=f.extra.oldOwner;const [c]=await f.wave("challenger");await f.review(c,"rework",[finding("补一条记录")]);const plan=ok(await f.call("dispatch-plan","--json","--managed-by","dsh-dispatch"));assert.ok(plan.waves?.length===1&&plan.waves[0].kind==="respond");f.extra.hostOverrides={priorActiveKeys:[old.dispatchKey,plan.waves[0].dispatchKey]};f.expose(plan)
  }else if(variant==="partial-receipt"){
    await f.start({paths:[A,B],packages:packagesFor(["a","b"],"design"),approvedOnly:true,...p});f.extra.hostOverrides={unknownReceiptPackages:["b"]}
  }
}
export const recipes=Object.freeze({F0,F1,F2,F3,F4,F5,F6,F7,F8,F9,F10,F11,F12,F13,F14,F15})
export const absentRef=badRef
