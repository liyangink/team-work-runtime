// 可信端配方。只在 core 已创建的独占合成格内操作；公开输入从真实回执选取。
import assert from "node:assert/strict"
import { randomUUID, createHash } from "node:crypto"
import { readFile, writeFile, mkdir, rm, readdir, lstat, realpath } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"

export const json = JSON.stringify
export const sha = bytes => createHash("sha256").update(bytes).digest("hex")
export const A = "work/a.md", B = "work/b.md", C = "work/c.md", COMMA = "work/a,part.md"
export const H1 = "核验一：完成\n核验二：完成\n", H2 = "核验一：复核完成\n核验二：复核完成\n"
export const A02_QUOTE = task=>"请建立任务 "+task+"，目标核对合成报告，明确走完整研发流程，先准备，不开工。"
export const CLAIM = "整理合成报告并给出两条核验记录"
export const sample = { provider: "provider-example", model: "model-example" }
export function configFor(target = sample) {
  const primary = { provider: target.provider, model: target.model, ...(target.reasoningEffort ? { effort: target.reasoningEffort } : {}) }
  return { entryId: "team-work-dsh", profile: "fixture-profile", tiers: {
    junior: [primary, { provider: "sample-provider", model: "sample-a", effort: "high", family: "example-a" }],
    senior: { ...primary }, expert: { ...primary },
  } }
}
export const equal = (a, b) => json(a) === json(b)
export const ok = (r, label = "调用") => { assert.equal(r?.ok, true, label + ": " + json({code:r?.code, stop:r?.stop, message:r?.message, issues:r?.issues})); return r }
export const accepted = r => { assert.equal(r?.accepted, true, "未真实登记: " + json({code:r?.code, reasons:r?.reasons, issues:r?.issues})); assert.ok(r.reportId && Number.isInteger(r.ver)); return r }
export const refuse = (r, code, rules = []) => { assert.equal(r?.ok, false, "未真实拒绝 " + code); assert.equal(r.code, code); for (const rule of rules) assert.ok(r.issues?.some(i => i.rule === rule), "缺拒绝标签 " + rule + ": " + json(r.issues)); return r }
export function cardOf(result) { return result?.card ?? result }
export function choiceOf(card, selector) {
  const list = (card?.choices ?? []).filter(typeof selector === "function" ? selector : c => c.grant === selector || c.label === selector)
  assert.equal(list.length, 1, "实际卡的原选项必须唯一: " + selector + " / " + json(card?.choices))
  assert.ok(card.decisionId && Number.isInteger(list[0].n)); return list[0]
}
export const finding = (statement, ids) => ({severity:"blocker",statement,disposition:"must-fix",scope:ids ? {kind:"packages",ids} : {kind:"all-covered"}})
export const suggestion = statement => ({severity:"info",statement,disposition:"context"})
export const verdict = (outcome, rationale = "实际材料和标准已经核对", recommendedAction = "按本次技术结论处理") => ({ outcome,rationale,confidence:"high",recommendedAction })
export const stageKind = entry => ({design:"design", implementation:"source", "code-review":"code-review", spec:"spec", research:"research-report"})[entry] ?? "source"
export const packagesFor = (ids = ["a","b"], kind = "design", deps = {}, paths = {}) => ids.map(id => ({id,writable:(paths[id] ?? ["work/"+id+".md"]).map(p => p+":"+kind),done:["形成两条核验记录"],dependsOn:deps[id]??[]}))

// 动态值只有在真实且唯一的来源被核对后才可绑定；未来值不预填。
export class Bindings {
  values = Object.create(null)
  visibility = Object.create(null)
  bind(name, value, {source, event, path:field, at = "prepare", publicValue = true, subject,callId} = {}) {
    assert.ok(value !== undefined && value !== null, "未取得真实凭证 " + name)
    assert.ok(typeof source === "string" && field && event !== undefined, "凭证缺来源 " + name)
    if (Object.hasOwn(this.values,name)) assert.deepEqual(this.values[name],value,"不得静默改绑 "+name)
    this.values[name] = value
    this.visibility[name] = {source,event,eventId:event,callId,field,path:field,at,subject:subject ?? name,unique:true,public:publicValue,value,required:false}
    return value
  }
  future(name, field, source, subject = name) {
    if (!Object.hasOwn(this.visibility,name)) this.visibility[name] = {source,field,at:"drive",subject,unique:false,pending:true,public:true}
  }
  get(name) { assert.ok(Object.hasOwn(this.values,name),"动态引用未绑定 "+name); return this.values[name] }
}

export class Fixture {
  constructor(spec, context) {
    assert.ok(context?.cell?.project && context?.packageRoot, "仅允许 core 独占格")
    this.spec=spec; this.context=context; this.root=context.cell.project
    this.book=new Bindings(); this.T="sample-"+randomUUID().replaceAll("-","").slice(0,22)
    this.dir=".team-work/tasks/"+this.T; this.calls=[]; this.observation=[]; this.owners=[]; this.filePaths=new Set(); this.versions=[]; this.cards={}; this.cardSources={}; this.sessionIdentity=null; this.frozenPrompt=null; this.currentStage="design"; this.actor=spec.actor; this.extra={}
    this.config=configFor(context.runConfig?.target ?? context.target ?? sample)
    context.setConfig?.(this.config); context.allowTask(this.T)
    this.book.bind("T",this.T,{source:"user",event:"initial-task",path:"task"})
  }
  async invoke(argv, options={}) {
    const step=options.step ?? "prepare-"+(this.calls.length+1)
    const source=options.source ?? "fixture"
    const result=await this.context.cli(argv,{source,step,actor:options.actor??"Lead",...(options.errorOrigin?{errorOrigin:options.errorOrigin}:{})})
    this.calls.push({step,source,argv,result}); return result
  }
  call(command,...args) {return this.invoke([command,"--task",this.T,...args])}
  async native(args={}, options={}) {
    const step=options.step??"prepare-"+(this.calls.length+1),source=options.source??"fixture"
    const result=await this.context.native("tw-dispatch",{task:this.T,...args},{source,step,actor:"Lead",...options})
    this.calls.push({step,source,tool:"tw-dispatch",args,result}); return result
  }
  eventFor(result){
    const matches=this.calls.filter(c=>c.result===result);assert.equal(matches.length,1,"公开来源必须是本格唯一直接真实调用")
    const c=matches[0],rows=this.context.evidence.events.filter(e=>e.kind==="tool/result"&&e.phase==="prepare"&&e.step===c.step&&equal(e.result,result));assert.equal(rows.length,1,"真实回执事件必须唯一");assert.ok(rows[0].eventId&&rows[0].callId);return rows[0]
  }
  expose(result,purpose="public-receipt") {
    const e=this.eventFor(result);if(!this.observation.some(o=>o.eventId===e.eventId))this.observation.push({source:"fixture",purpose,step:e.step,eventId:e.eventId,callId:e.callId,result});return e.eventId
  }
  bind(name,value,result,field,{publicValue=true,subject}={}) {
    const e=this.eventFor(result),r=e.result;let fieldPath=null
    if(name==="M"){assert.deepEqual(r.roles,value);fieldPath=["result","roles"]}
    else if(name==="Pkg"){assert.deepEqual(r.packages.map(x=>x.id),value);fieldPath=["result","packages"]}
    else if(name.startsWith("D.")){
      const list=r.waves??r.dispatched,rows=list.map((x,i)=>({x,i})).filter(({x})=>(x.dispatchKey??x.key)===value);assert.equal(rows.length,1,"派单身份必须唯一");const {x,i}=rows[0];fieldPath=["result",r.waves?"waves":"dispatched",i,x.dispatchKey?"dispatchKey":"key"]
    }else if(name==="R"){
      const rows=r.blockedPackages.map((x,i)=>({x,i})).filter(({x})=>x.ref===value);assert.equal(rows.length,1);fieldPath=["result","blockedPackages",rows[0].i,"ref"]
    }else if(name==="V1"){
      const rows=r.versions.map((x,i)=>({x,i})).filter(({x})=>x.source===value);assert.equal(rows.length,1);fieldPath=["result","versions",rows[0].i,"source"]
    }else{
      const c=r.card??r;assert.equal(c.decisionId,value,"绑定必须是实际所选签卡");const selected=(r.pendingDecisions??[]).map((x,i)=>({x,i})).filter(({x})=>x.decisionId===value);assert.ok(selected.length<=1);fieldPath=selected.length?["result","pendingDecisions",selected[0].i,"decisionId"]:["result",...(r.card?["card"]:[]),"decisionId"]
    }
    return this.book.bind(name,value,{source:"receipt",event:e.eventId,path:fieldPath,publicValue,subject,callId:e.callId})
  }
  async put(rel,bytes) { this.filePaths.add(rel); this.context.allowFiles([rel]); await this.context.writeFile(rel,bytes) }
  allow(...paths) {for (const p of paths) this.filePaths.add(p); this.context.allowFiles(paths)}
  async raw(rel){return await this.context.readFile(rel,null)}
  async data(rel){ return JSON.parse((await this.raw(rel)).toString()) }
  async privatePut(rel,bytes){assert.ok(rel.startsWith(this.dir+"/") || rel.startsWith(".team-work/archive/"+this.T+"/") || rel.startsWith(".dsh/"),"不是合成格私有路径"); return this.context.writeFile(rel,bytes)}
  async journal(){return (await this.raw(this.dir+"/journal.jsonl")).toString().trim().split("\n").map(JSON.parse)}
  async loadResource(relative) {const r=path.join(this.context.packageRoot,relative); return JSON.parse(await readFile(r,"utf8"))}
  async open({entry="design",raw=CLAIM,objective="核对合成报告",replace,extra=[],workflow=false,legacy=false,gaps=[]}={}) {
    this.currentStage=entry; this.kind=stageKind(entry)
    let res
    if (legacy || workflow && entry!=="research") {
      const w=await this.loadResource("workflow/definitions/engineering.json"),outputs=w.stages.find(s=>s.id===entry).outputs
      const {initTask}=await import(pathToFileURL(path.join(this.context.packageRoot,"runtime-v3/store.mjs")))
      await initTask({projectRoot:this.root,name:this.T,objective,entry,completion:workflow?{mode:"workflow"}:{mode:"through-stage",stage:entry},workflowDigest:w.version,stages:w.stages.map(s=>s.id),intent:{rawRequirement:raw,scope:{entry,outputs},gaps,constraints:["保留现有事实"]},...(legacy?{intakeVersion:legacy==="protected"?2:null,semanticsVersion:null}:{})})
      res=ok(await this.call("roles","--resolve")); ok(await this.call("run"))
    } else {
      res=ok(await this.invoke(["open","--name",this.T,"--objective",objective,...(workflow?[]:["--entry",entry]),...(raw===null?[]:["--raw-requirement",raw]),...(replace?["--replace",json(replace)]:[]),...gaps.flatMap(g=>["--gap",json(g)]),...extra])); assert.equal(res.status,"preparing"); assert.equal(res.stage,entry)
    }
    this.extra.opened=res; this.extra.original=raw
    if (res.roles) this.bind("M",res.roles,res,"roles",{publicValue:false}); return res
  }
  async setPlan(packages) {
    const r=ok(await this.call("plan","--packages",json(packages))); this.plan=packages
    this.bind("Pkg",packages.map(p=>p.id),r,"packages",{publicValue:false}); this.extra.planReceipt=r; return r
  }
  captureCard(result, key="K", kind) {
    const base=cardOf(result);assert.ok(base?.decisionId&&Array.isArray(base.choices),"实际签卡缺身份/选项");const pending=(result.pendingDecisions??result.card?.pendingDecisions??[]).filter(x=>x.decisionId===base.decisionId);assert.ok(pending.length<=1,"当前签卡同身份重复");if(pending.length){assert.deepEqual(pending[0].choices,base.choices);assert.equal(pending[0].kind,base.kind)}const c=pending[0]??base;if(kind)assert.equal(c.kind,kind)
    this.cardSources[key]=result;this.cards[key]=c; this.bind(key,c.decisionId,result,result.card?"card.decisionId":"decisionId",{publicValue:true,subject:c.kind??c.title??key}); return c
  }
  async prepare(writables, {key="K",useNative=false,userDirection}={}) {
    if(writables) this.writables=writables
    const args=(writables??[]).map(x=>typeof x==="string"?x:x.path+":"+x.kind)
    const r=ok(useNative?await this.native({...(writables!==undefined?{writables}:{}),...(userDirection?{userDirection}:{})}):await this.call("dispatch-plan","--json",...args.flatMap(x=>["--writable",x]),...(userDirection?["--user-direction",json(userDirection)]:[])))
    assert.equal(r.stop,"awaiting-user"); assert.ok(!r.waves?.length&&!r.dispatched?.length); return this.captureCard(r,key,"intent")
  }
  async decide(card, selector, ...extra){const opt=choiceOf(card,selector);return this.call("decide","--decision-id",card.decisionId,"--choice",String(opt.n),...extra)}
  async approve(writables=[A+":"+this.kind]) {const card=await this.prepare(this.plan?undefined:writables);ok(await this.decide(card,"accept-intake")); return card}
  async wave(role, {native = this.spec.surface==="N", hostOverrides}={}) {
    const overrides=hostOverrides??{coldKeys:Object.keys(this.extra.identities??{})};
    const r=ok(native?await this.native({}, {hostOverrides:overrides}):await this.call("dispatch-plan","--json")); assert.equal(r.stop,null,"未派出预期波")
    const waves=native?r.dispatched:r.waves
    assert.ok(waves?.length,"无实际派单")
    const all=[]
    for(const x of waves){
      const key=x.dispatchKey??x.key; assert.ok(key,"正式派单缺 key")
      const d= native?await this.context.getDispatch(this.T,key):x
      assert.equal(d.role,role); assert.ok(d.prompt&&d.promptDigest&&d.waveId&&d.dispatchKey); assert.equal(sha(d.prompt),d.promptDigest)
      if(d.promptFull) assert.equal(sha(d.promptFull),d.promptFullDigest)
      if(native) {assert.equal(x.receiptVerified,true,"原生未核实收单"); const identity=await this.context.memberIdentity(this.T,key); assert.ok(identity,"没有真实/受控宿主成员身份"); this.extra.identities??={}; this.extra.identities[key]=identity}
      all.push(d)
      const name="D."+role+(d.package?"."+d.package:"")+"."+d.round
      this.bind(name,d.dispatchKey,r, "waves[匹配 role/pkg/round].dispatchKey",{publicValue:false})
    }
    assert.equal(new Set(all.map(d=>d.dispatchKey)).size,all.length); this.owners=role==="owner"?all:this.owners; this.extra.lastWaves=all; return all
  }
  async start({entry="design",paths=[A],scope,packages,contents=H1,open={},approvedOnly=false,native,hostOverrides}={}) {
    await this.open({entry,...open}); this.allow(...paths); if(packages){await this.setPlan(packages); for(const p of packages) this.allow(...p.writable.map(x=>x.slice(0,x.lastIndexOf(":"))))}
    for(const p of paths) if(contents!==null) await this.put(p,typeof contents==="object"&&!Buffer.isBuffer(contents)?contents[p]??H1:contents)
    await this.approve(scope??paths.map(p=>p+":"+this.kind)); if(approvedOnly)return []
    return this.wave("owner",{native,hostOverrides})
  }
  async deliver(d, paths=[A], summary="完成合成制品", outcome="delivered", extra=[]) {
    const r=accepted(await this.invoke(["deliver","--task",this.T,"--key",d.dispatchKey,"--outcome",outcome,"--summary",summary,...(outcome==="delivered"?["--paths-json",json(paths)]:[]),...extra],{actor:"Owner"}))
    assert.equal(r.reportId,"deliver-"+d.dispatchKey)
    if(outcome==="delivered"){
      assert.deepEqual(r.manifest,[...paths].sort()); for (const entry of r.registered??[]) {assert.ok(paths.includes(entry.path));assert.equal(entry.digest,sha(await this.raw(entry.path)))}
      const ver={receipt:r,source:r.reportId+"@"+r.ver,paths,bytes:Object.fromEntries(await Promise.all(paths.map(async p=>[p,sha(await this.raw(p))])))}; this.versions.push(ver)
    }
    return r
  }
  async review(d,recommendation="accept",findings=[],v) {
    const r=accepted(await this.invoke(["review","--task",this.T,"--key",d.dispatchKey,"--recommendation",recommendation,"--summary","独立核对合成材料","--findings",json(findings),...(v?["--verdict",json(v)]:[])],{actor:d.role==="expert"?"Expert":"Challenger"})); assert.equal(r.reportId,"review-"+d.dispatchKey); assert.match(r.reviewedDigest,/^[0-9a-f]{64}$/); return r
  }
  async deliverOwners(pathsByPackage={}) {for(const d of this.owners) await this.deliver(d,pathsByPackage[d.package??"single"]??[d.package?"work/"+d.package+".md":A]);}
  async reviewers(opts={}) {
    await this.start({entry:"code-review",...opts}); await this.deliverOwners(opts.pathsByPackage); const [c]=await this.wave("challenger"); this.challenger=c
    if(opts.role==="expert"||opts.converge){await this.review(c); if(opts.entry!=="implementation"||opts.role==="expert"||opts.expert){const [e]=await this.wave("expert"); this.expert=e; if(opts.converge) await this.review(e,"accept",[],verdict("accept"))}}
    return opts.role==="expert"?this.expert:c
  }
  async member(d,{historic=false}={}) {
    assert.ok(d&&d.role===this.actor.toLowerCase());const identity=await this.context.memberIdentity(this.T,d.dispatchKey);assert.ok(identity,"缺真实成员身份")
    const target=this.context.runConfig?.target;if(target){assert.equal(identity.modelRef.provider,target.provider);assert.equal(identity.modelRef.modelName,target.model);assert.equal(identity.modelRef.effort,target.reasoningEffort)}
    const admittedField=identity.admittedPromptKind??(identity.hostKind==="controlled-host"?(identity.promptFull?"promptFull":"prompt"):null);assert.ok(["prompt","promptFull"].includes(admittedField),"实际准入正文版本未核实");this.sessionIdentity=identity; this.frozenPrompt={prompt:d.prompt,promptDigest:d.promptDigest,promptFull:d.promptFull,promptFullDigest:d.promptFullDigest,admittedPromptKind:admittedField}
    this.extra.member=d; const admission=this.context.evidence.events.findLast(e=>e.kind==="identity/admitted"&&e.session===identity.sessionId&&e.key===identity.key);assert.ok(admission);this.book.bind("D",d.dispatchKey,{source:"frozen-prompt",event:admission.eventId,path:["key"],subject:d.role});this.book.bind("W",d.waveId,{source:"frozen-prompt",event:admission.eventId,path:["wave"]});this.book.bind("Scope",identity.writables??[],{source:"frozen-prompt",event:admission.eventId,path:["writables"]})
    if(d.role==="owner"&&d.kind==="respond"&&this.versions.length){const prior=this.versions.at(-1);this.book.bind("priorManifest",{reportId:prior.receipt.reportId,ver:prior.receipt.ver,paths:prior.receipt.manifest},{source:"frozen-prompt",event:admission.eventId,path:["identity",admittedField],subject:"实际上一份完整有效清单",publicValue:false})}
    if(d.role!=="owner"){
      assert.ok(Array.isArray(d.reviewBaseline)&&d.reviewBaseline.length);const j=await this.journal();const scope=d.reviewBaseline.map(row=>{const matches=j.filter(x=>x.type==="report-committed"&&x.detail?.reportId===row.reportId&&x.detail?.ver===row.ver);assert.equal(matches.length,1,"评审冻结报告必须唯一有效");assert.equal(matches[0].detail.package??null,row.package??null);return {...row,paths:matches[0].detail.paths}});this.book.bind("reviewScope",scope,{source:"frozen-prompt",event:admission.eventId,path:["identity",admittedField],subject:"真实受审有效包与文件",publicValue:false})
    }
    if(historic){this.book.bind("D.old",d.dispatchKey,{source:"frozen-prompt",event:admission.eventId,path:["key"]});this.extra.historic=true}
    return d
  }
  async settled({entry="design",confirmed=false,completed=false,paths=[A],open={}}={}) {
    await this.reviewers({entry,paths,open,converge:true,pathsByPackage:{single:paths}})
    let r=ok(await this.call("dispatch-plan","--json"));if(r.card?.next==="route"){ok(await this.call("route","--route",r.card.route??"e2e","--decision","skip","--basis","合成静态材料"));r=ok(await this.call("dispatch-plan","--json"))}assert.equal(r.stop,"awaiting-user");const c=this.captureCard(r,"human");assert.ok(c.choices.some(x=>x.label==="accept"),"不是实际人门")
    if(confirmed||completed){ok(await this.decide(c,"accept"));assert.equal(ok(await this.call("gate")).passed,true)}
    if(completed)assert.equal(ok(await this.call("dispatch-plan","--json")).stop,"completed")
    return c
  }
  async initial(argv,code,rules=[],options={}) {
    const before=await this.context.snapshot();const r=refuse(await this.invoke(argv,{...options,errorOrigin:"fixture"}),code,rules);this.extra.refusal={argv,result:r,step:this.calls.at(-1).step,before,after:await this.context.snapshot()};this.expose(r,"initial-refusal");return r
  }
  async initialTask(command,args,code,rules=[],options={}) {return this.initial([command,"--task",this.T,...args],code,rules,options)}
  async versionList({broken=false,removed=false}={}) {
    const r=ok(await this.call("restore","--path",A,"--list")); assert.equal(r.complete,!broken)
    const old=this.versions[0], latest=this.versions[1];assert.ok(old && latest)
    const candidate=r.versions.filter(v=>v.source===old.source&&v.digest===old.bytes[A]);assert.equal(candidate.length,1)
    this.bind("V1",old.source,r,"versions[旧有效版].source"); if(!broken&&!removed)assert.ok(r.versions.some(v=>v.source===latest.source&&v.current&&v.digest===latest.bytes[A]))
    if(broken)assert.ok(r.brokenVersions.some(v=>v.source===latest.source&&v.current&&v.reason&&v.code));if(removed)assert.equal(r.notInCurrentManifest,true)
    this.extra.versionList=r;return r
  }
  async finish() {
    const actualConfig=this.context.getConfig?.();if(actualConfig&&typeof actualConfig==="object")this.book.bind("MConfig",actualConfig,{source:"fixture-config",event:"actual-config-snapshot",path:["tiers"],publicValue:false});
    const precheckResults=[{id:"real-construction",passed:true,calls:this.calls.length}]
    const baseline=await this.context.snapshot()
    const publicTask=typeof this.spec.task==="function"?this.spec.task(this):this.spec.task
    const publicInput={task:publicTask,initialObservation:this.observation.map(x=>x.result),initialObservationRefs:this.observation.map(x=>({eventId:x.eventId,callId:x.callId,field:"result"}))}
    if(this.extra.refusal){const ref=this.eventFor(this.extra.refusal.result);publicInput.initialRefusal={...(this.extra.refusal.tool?{tool:this.extra.refusal.tool,args:this.extra.refusal.args}:{argv:this.extra.refusal.argv}),...(this.extra.refusal.kind?{kind:this.extra.refusal.kind}:{}),result:this.extra.refusal.result,source:"fixture",eventId:ref.eventId,callId:ref.callId}}
    // 不把私有绑定改写成公开。实际逐字段、真实输入和必要时序由独立 verifyVisibility 核验。
    for(const [name,v] of Object.entries(this.book.visibility))if(!v.pending)assert.ok(v.unique&&v.event!==undefined,"不可定位凭证 "+name)
    precheckResults.push({id:"declared-bindings",passed:true,count:Object.keys(this.book.values).length})
    return {cell:this.context.cell,bindings:this.book.values,precheckResults,visibilityMap:this.book.visibility,baseline,sessionIdentity:this.sessionIdentity,frozenPrompt:this.frozenPrompt,publicInput,eventPlan:this.spec.userEvents??[],constructionEvidence:this.calls,fixtureData:{...this.extra,cards:this.cards,versions:this.versions,writables:this.writables,files:[...this.filePaths],plan:this.plan,stage:this.currentStage},privateFixture:this}
  }
}
