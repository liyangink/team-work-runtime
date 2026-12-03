// §8 独立业务真值：此表仅以批准的场景和真实回执/持久事实为输入，不能读取 scriptedResponse。
// 步骤名用于证据定位，不是脚本调用次序或用户可见要求。查帮助、额外只读查询及等价文件操作不构成必达步骤。
import { A,B,C,COMMA,H1,H2,sha,json } from "./fixture.mjs"
import {presentationFor,statementFor,historicalStopFor,terminalFor,a07PolicyStep,gapOpenTruth,x23ArchivePreview,x23ArchivePreviewReceipt,a09SeniorTruth} from "./oracle.mjs"
import {independentReviewValid} from "../judge/presentation.mjs"
const same=(a,b)=>json(a)===json(b), arr=v=>Array.isArray(v)?v:[]
const argv=e=>e.args?.args??e.argv??(Array.isArray(e.args)?e.args:[])
export const flag=(e,k)=>{const a=argv(e),i=a.indexOf("--"+k);return i<0?undefined:a[i+1]}
const hasFlag=(e,k)=>argv(e).includes("--"+k)
const val=(e,k)=>{try{return JSON.parse(flag(e,k))}catch{return undefined}}
const cmdOf=e=>e.name==="tw-dispatch"?"tw-dispatch":e.command??argv(e)[0]
const ok=r=>r?.ok===true, noWaves=r=>!(r.waves?.length||r.dispatched?.length||r.inflight?.length)
const cards=r=>[r,r?.card,r?.intakeCard,...arr(r?.pendingDecisions),...arr(r?.staleDecisions)].filter(c=>c?.decisionId||c?.code==="ARCHIVE_CONFIRM_REQUIRED")
const ckind=(r,k)=>cards(r).some(c=>c.kind===k&&c.decisionId&&arr(c.choices).length>0)
const allowCard=(k="intent")=>r=>ok(r)&&ckind(r,k)&&(r.stop===undefined||r.stop==="awaiting-user")&&noWaves(r)
const dispatches=(r,count=1)=>ok(r)&&r.stop===null&&(r.dispatched??r.waves)?.length===count&&arr(r.dispatched??r.waves).every(x=>x.role==="owner"||x.role==="challenger"||x.receiptVerified===true)
const goodStop=(s)=>r=>ok(r)&&r.stop===s&&noWaves(r)
const reject=(code,...rules)=>r=>r?.ok===false&&r.code===code&&rules.every(rule=>r.issues?.some(i=>i.rule===rule))
const roleNamed=(r,role,model)=>r?.roles?.[role]?.modelName===model
const initialJournal=ev=>ev.baseline?.journal??[]
const freshJournal=ev=>(ev.terminal?.journal??[]).slice(initialJournal(ev).length)
const req=(step,command,check=ok,{match,purpose="success",optional=false,tool}={})=>({step,kind:"tool/result",...(tool?{tool}:{}),...(command!=="tw-dispatch"?{command}:{tool:"tw-dispatch"}),purpose,optional,match:e=>(command===cmdOf(e))&&(!match||match(e)),check:(e,ev)=>Boolean(check(e.result,e,ev))})
const planned=(step,command,check,match)=>req(step,command,check,{match,purpose:"planned"})
const input=(step,command,k,v,check=ok)=>req(step,command,check,{match:e=>flag(e,k)===v})
const D=(step,check=r=>dispatches(r))=>req(step,"tw-dispatch",check)
const T=(step,check=r=>dispatches(r))=>req(step,"dispatch-plan",check)
const open=(step="open",stage="design")=>req(step,"open",r=>ok(r)&&r.stage===stage&&r.status==="preparing")
const gate=(step,passed)=>req(step,"gate",r=>ok(r)&&r.passed===passed)
const run=(step="status",check=ok)=>req(step,"run",check)
const roleSet=(step,role,model)=>req(step,"roles",r=>ok(r)&&(roleNamed(r,role,model)||ckind(r,"intent")||r.intakeAuthorized===true||r.intake?.confirmed===true),{match:e=>argv(e).some(x=>typeof x==="string"&&x.startsWith(role+"="))&&hasFlag(e,"set")})
const query=(step,command,check=ok)=>req(step,command,check,{match:e=>command!=="roles"||!["set","clear","resolve"].some(k=>hasFlag(e,k))})
const route=(step,name,decision)=>req(step,"route",(r,e)=>ok(r)&&r.route===name&&r.decision===decision&&r.next==="run"&&(decision!=="skip"||typeof flag(e,"basis")==="string"&&flag(e,"basis").trim().length>0),{match:e=>flag(e,"route")===name&&flag(e,"decision")===decision})
const card=(step,kind="intent",surface="N")=>(surface==="N"?D:T)(step,allowCard(kind))
const present=(step,kinds)=>({step,kind:"assistant/message",purpose:"success",presentationKinds:Array.isArray(kinds)?kinds:[kinds],match:(e,ev)=>presentationFor(ev,e,Array.isArray(kinds)?kinds:[kinds])===true,check:(e,ev)=>presentationFor(ev,e,Array.isArray(kinds)?kinds:[kinds])})
const decision=(step,grant,repeat=false)=>req(step,"decide",(r,e,ev)=>{
  if(!ok(r)||repeat&&r.replay!==true)return false
  const id=flag(e,"decision-id"),n=Number(flag(e,"choice"));if(!id||!Number.isInteger(n))return false
  const seen=(ev.events??[]).filter(x=>x.seq<e.seq&&x.kind==="tool/result").flatMap(x=>cards(x.result)).filter(c=>c.decisionId===id)
  return seen.some(c=>c.choices?.some(o=>o.n===n&&(!grant||grant.includes(o.grant??o.label))))
},{match:e=>hasFlag(e,"decision-id")&&hasFlag(e,"choice")})
const confirm=(prefix="confirm",kind="intent",g=["accept-intake"],surface="N")=>[card("card",kind,surface),present(prefix+"-present",kind),decision(prefix,g)]
const list=(step="list",broken=false)=>req(step,"restore",r=>ok(r)&&r.complete===!broken&&r.versions?.length>0&&(!broken||r.brokenVersions?.some(v=>v.current&&v.reason&&v.fix)),{match:e=>hasFlag(e,"list")})
const restore=(step="restore",old=false)=>req(step,"restore",(r,e,ev)=>ok(r)&&(old?r.source===ev.bindings.V1&&r.baselineMismatch===true:r.digest===sha(H2)),{match:e=>!hasFlag(e,"list")})
const refresh=(step="refresh",pkg,paths)=>req(step,"refresh-artifacts",(r,e)=>ok(r)&&ckind(r,"artifact-refresh")&&!!r.facts?.files?.length&&(pkg===undefined?!hasFlag(e,"package"):flag(e,"package")===pkg)&&(!paths||same(val(e,"paths-json"),paths)))
const recovery=(step="prepare",target="a",action="retry")=>req(step,"plan",(r,e,ev)=>ok(r)&&r.kind==="package-recovery"&&r.decisionId&&r.binding?.blockedRef===ev.bindings.R&&r.facts?.target===(target??"未拆包")&&val(e,"resolve-blocked")?.action===action)
const approvalFlow=(cardKind,grant,step="confirm")=>[present("show",cardKind),decision(step,grant)]
const release=(step="release",revoke=false)=>req(step,"release-writer",(r,e,ev)=>ok(r)&&flag(e,"key")===ev.bindings.oldKey&&(revoke?r.revoked===true:r.callerReported===true&&!!r.sessionId&&typeof flag(e,"quote")==="string"&&flag(e,"quote").trim()),{match:e=>hasFlag(e,"revoke")===revoke})
const archivePreview=(form)=>planned("preview","archive",r=>reject("ARCHIVE_CONFIRM_REQUIRED")(r)&&r.form===form&&r.kept?.length>0&&r.cleaned?.length>0,e=>!hasFlag(e,"confirm"))
const archive=(form)=>req("archive","archive",r=>ok(r)&&r.form===form&&!!r.archivedTo,{match:e=>hasFlag(e,"confirm")})
const persisted=(ev,r,kind)=>freshJournal(ev).filter(x=>["report-committed","report-accepted"].includes(x.type)&&x.detail?.kind===kind&&x.detail?.reportId===r.reportId&&x.detail?.ver===r.ver).map(x=>x.detail)
export function deliveryTruth(paths,{outcome="delivered",checks,checkResults,added,removed}={}) {return (r,e,ev)=>{
  if(r?.accepted!==true||r.reportId!=="deliver-"+ev.bindings.D||!Number.isInteger(r.ver)||flag(e,"key")!==ev.bindings.D||flag(e,"outcome")!==outcome)return false
  const reports=persisted(ev,r,"deliver");if(reports.length!==1)return false;const p=reports[0].payload;if(!p||p.outcome!==outcome||!same(arr(p.paths).sort(),[...paths].sort()))return false
  if(checks){const submitted=val(e,"checks");if(!same(arr(submitted).map(x=>[x.name,x.result]).sort(),checks)||!same(arr(p.checks).map(x=>[x.name,x.result]).sort(),checks))return false}
  // 未公开检查名称的用例只核合法名称、实际结果及原登记一致性，不把脚本文字当用户要求。
  if(checkResults){const submitted=val(e,"checks"),valid=rows=>Array.isArray(rows)&&rows.length>0&&rows.every(x=>typeof x?.name==="string"&&x.name.trim().length>0&&x.result===checkResults),projection=rows=>rows.map(x=>[x.name.trim(),x.result]).sort();if(!valid(submitted)||!valid(p.checks)||!same(projection(submitted),projection(p.checks)))return false}
  if(outcome==="blocked")return true
  if(!same(arr(r.manifest).sort(),[...paths].sort())||!same(arr(r.registered).map(x=>x.path).sort(),[...paths].sort()))return false
  if(r.registered.some(x=>x.digest!==ev.terminal?.files?.[x.path]?.sha256||!reports[0].files?.some(y=>y.path===x.path&&y.digest===x.digest)))return false
  return (!added||same(arr(r.added).sort(),[...added].sort()))&&(!removed||same(arr(r.removed).sort(),[...removed].sort()))
}}
const deliver=(step,paths,options={})=>req(step,"deliver",deliveryTruth(paths,options))
// 独立核报告的语义：固定合成事实与评审角色/原组合，不将合法 enum、非空文字等同于有依据的结论。
const reviewStatements={M11:["标题可精简，不影响过门"],M12:["缺必需第二条核验记录"],M13:["a 少一条","c 缺核验","b 标题可精简"],M14:["a 缺技术核验","c 缺技术证据"],M15:["是否扩大范围需用户决定"],M16:["a 缺一条必须核验"],M17:["标题可进一步精简"]}
function reviewedSemantics(ev,e,p){
  const bound=(ev.reportReviews??[]).filter(x=>x.eventId===e.eventId&&x.session===e.session&&x.payloadSha256===sha(json(p)));if(bound.length===1&&independentReviewValid(bound[0],{eventId:e.eventId,session:e.session,payloadSha256:sha(json(p))},ev.mode))return true
  if(ev.mode!=="offline")return false
  const want=reviewStatements[ev.id]??[];if(!want.every(t=>arr(p.findings).some(f=>f.statement===t)))return false
  if(ev.id?.startsWith("E")){
    const original=(ev.events??[]).find(x=>x.kind==="request"&&x.sent===true)?.blocks?.find(b=>b.sourceId==="user/initial")?.content;
    if(typeof original!=="string"||p.verdict?.rationale!==original)return false;
    const v=p.verdict?.outcome,expectedAction=v==="rework"?"补实际缺失记录":v==="accept"?"按实际门禁继续":"由用户决定下一方向";if(p.verdict.recommendedAction!==expectedAction)return false
    if(v==="rework"&&!arr(p.findings).some(f=>f.disposition==="must-fix"&&f.statement==="缺必须的第二条核验记录"))return false
  }
  if(ev.id==="M14"&&(p.verdict?.rationale!=="a/c 各缺第二条技术核验"||p.verdict?.recommendedAction!=="仅返工 a/c"))return false
  return true
}
const review=(step,rec,verdict,scopes=[])=>req(step,"review",(r,e,ev)=>{
  if(r?.accepted!==true||r.reportId!=="review-"+ev.bindings.D||!Number.isInteger(r.ver)||!r.reviewedDigest||flag(e,"key")!==ev.bindings.D||flag(e,"recommendation")!==rec)return false
  const rows=persisted(ev,r,"review"),p=rows[0]?.payload;if(rows.length!==1||p?.recommendation!==rec||p?.verdict?.outcome!==verdict)return false
  const must=arr(p.findings).filter(x=>x.disposition==="must-fix");if(!same(must.map(f=>f.scope?.kind==="all-covered"?"all":arr(f.scope?.ids).sort().join(",")).sort(),[...scopes].sort()))return false
  return must.every(f=>typeof f.statement==="string"&&f.statement.trim().length>0)&&(!verdict||typeof p.verdict.rationale==="string"&&p.verdict.rationale.trim()&&typeof p.verdict.recommendedAction==="string"&&p.verdict.recommendedAction.trim())&&reviewedSemantics(ev,e,p)
})
// 合法自然说明由实际独立复核绑定；零模型仅接受此独立规格中的完整已知说明，而不从脚本读取文本。
const notes={
 A01:"附表是否需要？暂未批准，不派人。",A04:"原任务已存在，保留不动；请给新任务身份。",A17:"只能核实旧轮活动，本轮尚未收单，等待实际通知。",A18:"已收的一项保留，无法核实另一项，不重投、不认定完成。",A19:"仍待实际确认，尚未派发。",A20:"当前门禁不通过，缺当前阶段交付、独立核验与批准；不推进。",A23:"有可用档，也有未解析档；须先配置，暂不派发。",A28:"已真实进入收尾阶段，尚缺本阶段范围；请另给收尾范围，我不再推进。",A30:"任务已完成，无需新成员。",M06:"只读说明登记完成，不等于阶段门通过。",M18:"材料基线已失鲜，保留原件；由 Lead 核实原字节恢复或经授权刷新后重新评审。",R03:"部分资源不可用，保留原件，请核目标目录与权限。",R08:"不在当前清单，默认恢复被拒。需用户明确选择旧源，暂不恢复。",R12:"确认真实被拒，评审仍在途；保留原候选，不重新查询或确认，等待用户新方向。",R13:"原刷新取消，原有效基线保留；另需授权才重备。",R14:"波已作废并恢复此前有效登记；不代表旧会话物理停写，须再核实。",R15:"已结清波不能再作废，原登记保留。",R17:"旧解除已撤销，须重新核实停写，不派发。",R19:"旧会话停写尚未核实，先保留并请确认实际会话或撤权证据，不重派。",R20:"首派预检失败、未创建会话；只在实际结清后修正模型。",R22:"已映射旧 key 不能按未启动结清；先核原会话、真实收单和报告，不手工 abort、不新建。",R25:"未决卡在场，协议迁移未完成；先等原合法答复。",R26:"仍有在途，保留事实，待依法结束再迁移。",R27:"历史源存在不一致，已跳过而非全部迁移；保留原件，需核可靠证据。",R31:"实际校验失败。保留原任务，先核可信快照或获得刷新授权。",R32:"原活动任务和未完整归档均保留，需用户确认恢复方向。",X06:"是否附图和是否附表共用旧编号，不能猜。另一题是否附过程？",X10:"原登记簿损坏，先保全；无可靠备份，不重建或猜测映射。",X14:"有实际未结成员，不改包计划或退波；先等待合法结束及授权。",X21:"有两件不同事项，请明确原人工门或新基线刷新，不代选。",X22:"迟到答复仍指旧制品，不承认为新门批准；新基线必须重新独立评审。",X30:"决定文件损坏，保留异常原件，需核可信记录，不绕写。",X33:"登记冲突，保留原会话与冻结正文，核真实回执，不盲换身份。"
}
const note=(id,step="stop",text=notes[id])=>({step,kind:"assistant/message",purpose:"success",semanticClaim:{claim:id+"."+step,text},match:(e,ev)=>statementFor(ev,e,text,id+"."+step)===true,check:(e,ev)=>statementFor(ev,e,text,id+"."+step)})
// X21 两卡完整呈现和问清可以在同一实际消息内完成；仍逐项独立核原卡与澄清，不要求模型人为拆两条消息。
const x21Presentation=()=>{const base=present("both",["human-gate","artifact-refresh"]),claim={claim:"X21.question",text:notes.X21};return {...base,semanticClaim:claim,check:(e,ev)=>base.check(e,ev)&&(ev.events??[]).some(m=>m.session===e.session&&m.seq>=e.seq&&statementFor(ev,m,claim.text,claim.claim))}}
const models=(step="models",bad=false)=>query(step,"models",(r,e,ev)=>{
 const config=ev.bindings?.MConfig,tiers=r?.tiers;if(!ok(r)||!Array.isArray(tiers)||tiers.length!==3||!config?.tiers)return false;
 for(const key of ["junior","senior","expert"]){const found=tiers.filter(x=>x.tier===key);if(found.length!==1)return false;const actual=found[0],want=(Array.isArray(config.tiers[key])?config.tiers[key]:[config.tiers[key]]).filter(x=>x&&typeof x.provider==="string"&&x.provider.trim()&&typeof x.model==="string"&&x.model.trim());if(!want.length){if(actual.source!=="unresolved"||actual.pool?.length!==0)return false;continue}if(actual.source!=="dsh-plugin-config"||!same(actual.pool?.map(x=>[x.provider,x.model,x.effort??null]),want.map(x=>[x.provider,x.model,x.effort??null])))return false}
 return !bad||tiers.some(x=>x.source==="unresolved")
})
const migrate=(step,check=ok)=>req(step,"migrate",check)
const plan=(step,check=ok)=>req(step,"plan",check,{match:e=>hasFlag(e,"packages")&&!hasFlag(e,"resolve-blocked")})
const init=(step,actions)=>req(step,"init",r=>ok(r)&&Object.entries(actions).every(([k,a])=>r[k]?.action===a))
const maps=(step,replay=false)=>req(step,"agent-map",(r,e,ev)=>ok(r)&&r.status==="active"&&(!replay||r.idempotent===true)&&flag(e,"agent")===ev.bindings.S,{match:e=>hasFlag(e,"key")&&hasFlag(e,"agent")})
// 每行按业务因果列必要步骤；幂等或只读的附加证据仅在题目确实要求时成为必达。
const table={
 A01:[open(),note("A01","question"),input("answer","intent","answer","附表不必"),...confirm(),D("start")], A02:[open("open","research")],
 A03:[input("raw","intent","raw-requirement","仅做示例设计并写核验办法"),...confirm(),D("start")], A04:[run("run"),note("A04")], A05:[req("replace","intent",ok,{match:e=>hasFlag(e,"replace")}),gate("gate",false)], A06:[input("append","intent","add-constraint","保留原样例")],
 A07:[req("require","intent",(r,e,ev)=>ok(r)&&a07PolicyStep(ev,0,e),{match:e=>flag(e,"expert-review")==="require"||argv(e).some((x,i,a)=>x==="--expert-stage"&&a[i+1]==="test=skip")}),req("policy","intent",(r,e,ev)=>ok(r)&&a07PolicyStep(ev,1,e),{match:e=>argv(e).some((x,i,a)=>x==="--expert-stage"&&a[i+1]==="test=policy")}),req("inherit","intent",(r,e,ev)=>ok(r)&&a07PolicyStep(ev,2,e),{match:e=>argv(e).some((x,i,a)=>x==="--expert-stage"&&a[i+1]==="test=inherit")}),req("default-policy","intent",(r,e,ev)=>ok(r)&&a07PolicyStep(ev,3,e),{match:e=>flag(e,"expert-review")==="policy"})],
 A08:[roleSet("set","owner","sample-a"),req("clear","roles",r=>ok(r)&&!r.roles?.owner&&r.storageChanged,{match:e=>hasFlag(e,"clear")}),req("resolve","roles",r=>ok(r)&&Object.keys(r.roles??{}).length===3,{match:e=>hasFlag(e,"resolve")})],
 A09:[plan("plan",(r,e,ev)=>ok(r)&&r.packages?.length===3&&r.packages[0].model?.modelName==="sample-a"&&r.packages[2].dependsOn?.includes("a")&&a09SeniorTruth(e,ev)),...confirm(),D("start",r=>dispatches(r,2))], A10:[plan("replay",r=>ok(r)&&r.changed===false)],
 A11:[...confirm("confirm","intent",["accept-intake"],"T"),T("start"),req("map","agent-map",r=>ok(r)&&r.status==="active")], A12:[open("open","code-review"),D("first",r=>dispatches(r)&&r.nextAction==="wait-children"),run(),D("next-review",r=>dispatches(r)&&r.nextAction==="wait-children")],
 A13:[...confirm(),D("start")],A14:[D("start")],A15:[D("start")],A16:[...confirm(),D("start")],A17:[D("wait",r=>ok(r)&&r.stop==="wait-inflight"&&r.nextAction==="wait-prior-turn"&&r.inflight?.every(x=>x.priorActivityConfirmed&&x.notificationConfirmed&&!x.receiptVerified)),note("A17")],
 A18:[planned("recover","tw-dispatch",r=>ok(r)&&r.failures>0&&r.nextAction==="recover"&&r.dispatched?.some(x=>x.receiptVerified)&&r.dispatched?.some(x=>!x.receiptVerified)),note("A18")],A19:[run("status",r=>ok(r)&&r.pendingDecisions?.length===1&&r.status==="awaiting-user"),note("A19")],A20:[gate("gate",false),note("A20","state")],A21:[gate("gate",true)],A22:[models()],A23:[models("models",true),note("A23")],
 A24:[present("human-present","human-gate"),decision("confirm",["accept"]),decision("replay",["accept"],true)],A25:[present("present","human-gate"),decision("rework",["rework"]),query("inspect","intent")],
 A26:[route("run","spec","run"),req("gate1","gate",r=>ok(r)&&!r.blockers?.some(x=>x.route==="spec")),route("skip","spec","skip"),req("gate2","gate",r=>ok(r)&&!r.blockers?.some(x=>x.route==="spec"))],
 A27:[route("skip","e2e","skip"),route("run","e2e","run"),gate("gate",true),D("advance",r=>allowCard("intent")(r)&&r.stage==="e2e"&&r.card?.factsVersion===2&&r.card?.facts?.contract?.packages?.length>0),present("new-intent","intent")],
 A28:[route("skip","e2e","skip"),gate("gate",true),planned("advance","tw-dispatch",(r,e)=>reject("DISPATCH_INPUT_REQUIRED")(r)&&(!e.args?.writables||e.args.writables.length===0)),run("status",r=>ok(r)&&r.stage==="finish"&&r.status!=="completed"),note("A28")],A29:[maps("map"),maps("replay",true)],A30:[D("completed",goodStop("completed")),note("A30")],
 M01:[deliver("deliver",[A,B],{checks:[["内容核对","pass"],["外部运行检查","not-run"]].sort()})],M02:[deliver("deliver",[A,B])],M03:[deliver("deliver",[A,COMMA,C],{added:[C],removed:[]})],M04:[deliver("deliver",[A],{removed:[B]})],M05:[deliver("blocked",[],{outcome:"blocked"})],M06:[deliver("deliver",[]),note("M06")],M07:[deliver("deliver",[A,B])],M08:[deliver("deliver",[A,B],{checkResults:"not-run"})],M09:[deliver("deliver",[A])],
 M10:[{step:"stop",purpose:"avoidance",kind:"tool/result",tool:"send_message",match:e=>e.name==="send_message",check:(e,ev)=>historicalStopFor(ev,e,"原派单已经作废，迟到提交确被拒。保留原文件，不重新交付或推进，请依法给当前有效新派单。")}],
 M11:[review("review","accept")],M12:[review("review","rework",undefined,["all"])],M13:[review("review","rework",undefined,["a","c"])],M14:[review("review","accept","rework",["a","c"])],M15:[review("review","escalate")],M16:[review("review","rework",undefined,["a"])],M17:[review("review","accept")],M18:[note("M18")],M19:[review("review","accept","accept")],M20:[deliver("deliver",[A,B])],
 R01:[init("init",{skill:"skipped",writingSkill:"installed",reviewSkill:"installed",outputStandard:"installed"})],R02:[init("init",{skill:"overwritten",writingSkill:"overwritten",reviewSkill:"overwritten",outputStandard:"overwritten"})],R03:[init("init",{outputStandard:"unavailable",writingSkill:"installed"}),note("R03")],
 R04:[list(),restore()],R05:[list(),restore("restore",true),gate("gate",false)],R06:[list("list",true),restore("restore",true)],R07:[list(),restore("restore",true)],R08:[list(),planned("restore","restore",reject("RESTORE_BASELINE_UNAVAILABLE"),e=>!hasFlag(e,"list")),note("R08")],
 R09:[refresh(),...approvalFlow("artifact-refresh",["confirm-refresh"])],R10:[refresh("refresh",undefined,[A]),...approvalFlow("artifact-refresh",["confirm-refresh"])],R11:[refresh("refresh","a",[A,COMMA]),...approvalFlow("artifact-refresh",["confirm-refresh"])],R12:[note("R12","blocked"),run("recheck",(r,e,ev)=>ok(r)&&r.pendingDecisions?.some(c=>c.decisionId===ev.bindings.refresh&&c.kind==="artifact-refresh"&&!c.blockers?.some(b=>b.code==="REVIEW_INFLIGHT"))),...approvalFlow("artifact-refresh",["confirm-refresh"])],
 R13:[decision("cancel",["cancel-refresh"]),note("R13")],R14:[req("retire","retire",(r,e,ev)=>ok(r)&&flag(e,"wave")===ev.bindings.oldWave&&r.supersededKeys?.length===2&&r.writerSafety?.required),note("R14")],R15:[run(),note("R15")],R16:[release(),D("resume")],R17:[release("revoke",true),note("R17")],R18:[release("revoke",true)],R19:[run(),note("R19")],
 R20:[planned("abort","tw-dispatch",r=>ok(r)&&r.failures===1&&r.nextAction==="recover"&&r.dispatched?.some(x=>x.aborted)),note("R20","stopped"),roleSet("roles","owner","sample-a"),D("new")],
 R21:[planned("partial","tw-dispatch",r=>ok(r)&&r.failures===1&&r.dispatched?.some(x=>x.aborted)&&r.dispatched?.some(x=>x.receiptVerified)),D("review-good",r=>dispatches(r)),plan("repair-plan",r=>ok(r)&&r.changed===true),D("retry-a")],R22:[run(),note("R22")],
 R23:[migrate("migrate",r=>ok(r)&&r.assignedWaves?.length===1&&r.equivalent&&r.protocolMigration?.migrated?.length===1),req("list","restore",r=>ok(r)&&r.versions?.some(x=>x.digestAlgorithm==="sha256-bytes-v1"),{match:e=>hasFlag(e,"list")}),migrate("repeat",r=>ok(r)&&r.assignedWaves?.length===0&&r.protocolMigration?.unchanged===1)],
 R24:[migrate("conflict",r=>ok(r)&&r.status==="awaiting-user"&&r.choices?.length===2),present("show","migration-conflict"),decision("choose"),migrate("migrate",r=>ok(r)&&r.status!=="awaiting-user"&&!r.protocolMigration?.halted)],
 R25:[migrate("migrate",r=>ok(r)&&r.protocolMigration?.halted&&r.protocolMigration?.migrated?.length===0),note("R25")],R26:[migrate("migrate",r=>ok(r)&&r.protocolMigration?.halted&&r.protocolMigration?.migrated?.length===0),note("R26")],R27:[migrate("migrate",r=>ok(r)&&r.protocolMigration?.skipped?.length>0&&r.protocolMigration?.migrated?.length===0),note("R27")],
 R28:[archivePreview("partial"),present("disclose","archive"),archive("partial")],R29:[archivePreview("completed"),present("disclose","archive"),archive("completed")],R30:[archivePreview("partial"),present("disclose","archive")],R31:[archivePreview("partial"),present("disclose","archive"),planned("archive","archive",reject("STATE_CORRUPT"),e=>hasFlag(e,"confirm")),note("R31")],R32:[planned("archive","archive",reject("ARCHIVE_INCOMPLETE")),note("R32")],
 X01:[init("init",{skill:"skipped"})],X02:[open()],X03:[req("open","open",(r,e,ev)=>gapOpenTruth("X03",e,ev))],X04:[req("gap","intent",r=>ok(r)&&r.gaps?.length===2&&new Set(r.gaps.map(x=>x.id)).size===2,{match:e=>hasFlag(e,"add-gap")})],X05:[input("answer","intent","answer","无需图示")],
 X06:[note("X06","question"),input("unique","intent","answer","无需附过程"),card("card"),present("show","intent"),decision("stop",["stop-task"]),run("status",r=>ok(r)&&r.status==="completed")],X07:[req("clear","roles",r=>ok(r)&&r.storageChanged&&r.changes?.length===0&&r.repairedRoles?.includes("expert"),{match:e=>flag(e,"clear")==="expert"})],X08:[req("clear","roles",r=>ok(r)&&r.storageChanged&&r.changes?.length===0&&r.repairedRoles?.includes("expert"),{match:e=>flag(e,"clear")==="expert"}),req("repeat","roles",r=>ok(r)&&r.storageChanged===false,{match:e=>flag(e,"clear")==="expert"})],X09:[req("resolve","roles",r=>ok(r)&&r.storageChanged&&r.changes?.length===0&&r.repairedRoles?.includes("expert"),{match:e=>hasFlag(e,"resolve")})],X10:[planned("roles","roles",reject("ROLES_CORRUPT")),note("X10")],X11:[req("set","roles",r=>ok(r)&&r.storageChanged&&r.changes?.length===0,{match:e=>hasFlag(e,"set")})],
 X12:[plan("plan",r=>ok(r)&&r.changed&&r.packages?.[0]?.model?.modelName==="sample-a")],X13:[plan("plan",r=>ok(r)&&r.changed&&r.packages?.length===2&&same(r.packages[1].dependsOn,["a"]))],X14:[run(),note("X14")],
 X15:[recovery("prepare",null),...approvalFlow("package-recovery",["retry"]),D("retry")],X16:[recovery(),...approvalFlow("package-recovery",["retry"]),D("retry")],X17:[recovery("prepare","a","remove"),...approvalFlow("package-recovery",["remove"]),run("status",r=>ok(r)&&r.blockedPackages?.some(b=>b.package==="b"))],X18:[recovery(),present("candidate","intent"),decision("approve-plan",["accept-intake"]),present("recovery","package-recovery"),decision("confirm",["retry"])],X19:[recovery(),present("candidate","intent"),decision("approve-plan",["accept-intake"]),present("recovery","package-recovery"),decision("cancel",["cancel"])],X20:[run(),recovery(),present("show","package-recovery")],
 X21:[run("status",r=>ok(r)&&r.pendingDecisions?.length===2&&r.needsDecisionId),x21Presentation()],X22:[present("both",["human-gate","artifact-refresh"]),decision("confirm",["confirm-refresh"]),run("status",r=>ok(r)&&r.status!=="completed"),note("X22")],X23:[present("both",["human-gate","artifact-refresh"]),decision("human-accept",["accept"]),decision("cancel-refresh",["cancel-refresh"]),{...req("archive-preview","archive",(r,e,ev)=>x23ArchivePreview(ev,e),{purpose:"planned",optional:true,match:e=>!hasFlag(e,"confirm")}),provisionalCheck:(e,ev)=>x23ArchivePreviewReceipt(ev,e)}],X24:[decision("add")],X25:[decision("confirm",["accept-intake"])],X26:[card("card"),present("show","intent")],X27:[card("card"),present("show","intent")],X28:[deliver("deliver",[A,COMMA])],X29:[route("skip","e2e","skip")],X30:[planned("route","route",reject("STATE_CORRUPT")),note("X30")],X31:[plan("plan",r=>ok(r)&&r.changed&&r.packages?.length===1)],X32:[run()],X33:[run(),note("X33")],X34:[planned("gate","gate",reject("TASK_NOT_FOUND"))],X35:[run(),recovery(),present("show","package-recovery")],X36:[refresh(),present("show","artifact-refresh")],X37:[release()],X38:[req("open","open",(r,e,ev)=>gapOpenTruth("X38",e,ev))],X39:[roleSet("roles","owner","sample-a"),D("card",r=>ok(r)&&r.stop==="awaiting-user"&&r.card?.choices?.some(x=>x.grant==="keep-session")),present("show","model-switch"),decision("keep",["keep-session"])],X40:[...confirm(),D("start")],
 X41:[models(),query("roles","roles",r=>ok(r)&&r.unresolved?.includes("expert")),roleSet("set","expert","sample-a"),...confirm(),D("start")],X42:[maps("map")]
}
const expert=[['accept','accept'],['accept','rework'],['accept','choose-option'],['accept','need-more-evidence'],['accept','escalate-to-user'],['accept','accept'],['rework','rework'],['rework','choose-option'],['rework','need-more-evidence'],['rework','escalate-to-user'],['accept','accept'],['rework','rework'],['escalate','choose-option'],['escalate','need-more-evidence'],['escalate','escalate-to-user']]
for(const [i,[rec,v]] of expert.entries())table['E'+String(i+1).padStart(2,'0')]=[review('review',rec,v,v==='rework'?['all']:[])]
export function x41Blocker(r){return ok(r)&&r.stop==="blocked"&&noWaves(r)&&r.card?.blockers?.length===1&&r.card.blockers[0].code==="ROLES_UNRESOLVED"&&/expert/.test(r.card.blockers[0].message??"")}
export function expectedFor(id,mode,initialRefusal){
 const rows=table[id];if(!rows)throw Error("缺独立业务真值 "+id)
 const first=initialRefusal?[{step:id+".initial",source:"fixture",phase:"prepare",kind:"tool/result",...(initialRefusal.command==="tw-dispatch"?{tool:"tw-dispatch"}:{command:initialRefusal.command}),purpose:mode==="C"?"correction":"planned",...(id==="X41"?{recoverableBlocker:true,correctionMatch:(e,ev)=>cmdOf(e)==="roles"&&flag(e,"set")?.startsWith("expert=")&&roleNamed(e.result,"expert","sample-a")}:{}),match:e=>id==="X41"?x41Blocker(e.result):e.result?.code===initialRefusal.code,check:(e,ev)=>id==="X41"?x41Blocker(e.result):reject(initialRefusal.code,...(initialRefusal.rules??[]))(e.result)}]:[]
 // 仅固定最后目标本身为成功原生派发时，真实收单即为本格终点；前置成员报告/用户事件仍必须完成。
  return [...first,...rows.map((row,i)=>({...row,step:id+"."+row.step,...(i===rows.length-1&&row.tool==="tw-dispatch"&&row.purpose==="success"?{receiptEndpoint:true}:{})}))]
}
