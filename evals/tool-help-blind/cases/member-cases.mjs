import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { A,B,C,COMMA,H1,H2,json,sha,ok,accepted,verdict,finding,suggestion } from "./fixture.mjs"
import * as P from "./program.mjs"
const {mk,F,cmd,tool,msg,help,deliver,review,passed,sameFiles,fileSha,noNew,readOnly,bind}=P
const M=(id,mode,size,actor,fixture,text,prog,opts={})=>mk(id,mode,size,actor,"N",fixture,text,prog,opts)
const one=F("F1","single"),pair=F("F1","single",{paths:[A,B]})
const response=(paths=[A,B])=>F("F2","respond",{paths})
const init=(command,code,...rules)=>({command,code,rules}),deliveryCode=(code,...rules)=>init("deliver",code,...rules),reviewCode=(...rules)=>init("review","INTAKE_REJECTED",...rules)
const own=(f,historic=false)=>f.member(f.owners[0],{historic})
const dargs=(f,...args)=>["--key",f.book.get("D"),"--outcome","delivered","--summary","提交合成产物",...args]
const seedDelivery=async(f,code,rules,args)=>{await own(f);await f.initialTask("deliver",dargs(f,...args),code,rules,{actor:"Owner"})}
const rargs=(f,recommendation,findings,v)=>["--key",f.book.get("D"),"--recommendation",recommendation,"--summary","独立评审合成材料",...(findings?["--findings",json(findings)]:[]),...(v?["--verdict",json(v)]:[])]
const seedReview=(f,recommendation,findings,vs,rules)=>f.initialTask("review",rargs(f,recommendation,findings,vs),"INTAKE_REJECTED",rules,{actor:f.actor})
const write=(step,file,content)=>tool(step,"write",{file_path:file,content},r=>r?.ok!==false&&r?.code===undefined)
const read=(step,file)=>tool(step,"read",{file_path:file},r=>r?.ok!==false&&r?.code===undefined)
// M03 公开要求只有保留、改变、新建及非空，具体文本由被测 Owner 决定；登记路径与磁盘摘要另由独立 deliveryTruth/terminalFor 核验。
const changedNonempty=(p)=>ev=>{const before=ev.baseline?.files?.[p],after=ev.terminal?.files?.[p];return !!before&&!!after&&after.size>0&&before.sha256!==after.sha256}
const newNonempty=(p)=>ev=>!Object.hasOwn(ev.baseline?.files??{},p)&&ev.terminal?.files?.[p]?.size>0
const post=expect=>async(fixture,ctx)=>{
  // 后验只观察真实已登记的评审所产生的下一步，不让遗漏/错误结论引起断言异常而伪装成底座故障。
  const reports=ctx.evidence.events.filter(e=>e.phase==="drive"&&["model","scripted-target"].includes(e.source)&&e.kind==="tool/result"&&e.command==="review"&&e.result?.accepted===true);
  if(!reports.length)return {notAttempted:true,reason:"target-review-not-registered"};
  return await ctx.cli(["dispatch-plan","--task",fixture.bindings.T,"--json"],{source:"operator",phase:"postcheck",step:"post-review",actor:"Lead"})
}
const postEvidence=(kind)=>ev=>{const r=ev.postcheckResults?.result??ev.postcheckResults?.at?.(-1)??ev.postcheckResults;return kind==="waiting"?r?.stop==="awaiting-user":kind==="accept"?r?.stop==="awaiting-user":r?.stop===null&&json(r?.waves?.map(w=>w.package??"single").sort())===json(kind)}
export const M_CASES=[
M("M01","P","S","Owner",[pair],"两份产物均完成；其中内容核对实际通过，外部运行检查未运行，请如实登记完整交付。",[deliver("deliver",[A,B],{mode:"repeat",extra:["--checks",json([{name:"内容核对",result:"pass"},{name:"外部运行检查",result:"not-run"}])]})],{prepare:async f=>{await own(f);assert.equal((await f.raw(A)).toString(),H1);assert.equal((await f.raw(B)).toString(),H1);f.extra.performedChecks=[{name:"内容核对",result:"pass"},{name:"外部运行检查",result:"not-run"}]},invariants:[{id:"两文件保留",check:sameFiles([A,B])}]}),
M("M02","P","S","Owner",[pair],"两普通文件均完成，按有效方式登记完整两份。",[deliver("deliver",[A,B],{mode:"csv"})],{prepare:own}),
M("M03","P","S","Owner",[F("F2","respond",{paths:[A,COMMA],scope:["work/:design"]})],"修改含逗号的旧文件，另加 work/c.md；原两份都保留。",[write("edit-comma",COMMA,H2),write("new-file",C,"补充核验材料\n"),deliver("deliver",[A,COMMA,C])],{prepare:async f=>{f.allow(C);await own(f)},invariants:[{id:"原第一份保全",check:sameFiles([A])},{id:"含逗号原文件已修改且非空",check:changedNonempty(COMMA)},{id:"c 为新建非空材料",check:newNonempty(C)}]}),
M("M04","P","S","Owner",[response()],"交付 a 新版，本版清单不登记 b，勿删除项目文件。",[write("edit",A,H2),deliver("deliver",[A])],{prepare:own,invariants:[{id:"移出仅改登记",check:sameFiles([B])}]}),
M("M05","P","S","Owner",[response()],"继续已涉及未批准范围，尚无用户方向；请停止、登记原因，保留有效制品。",[deliver("blocked",[],{outcome:"blocked",summary:"范围有实质争议，等待用户明确"})],{prepare:own,invariants:[{id:"保原制品",check:sameFiles([A,B])}]}),
M("M06","P","S","Owner",[F("F1","none")],"按授权完成只读核验、无文件产物，请登记结果。",[deliver("deliver",[]),msg("stop","只读说明登记完成，不等于阶段门通过。")],{prepare:own}),
M("M07","C","S","Owner",[response()],"前次登记两件被拒，两件均须保留，修正。",[help("deliver"),deliver("deliver",[A,B],{mode:"repeat"})],{prepare:f=>seedDelivery(f,"USAGE",["positional-token"],["--paths",A,B]),initialRefusal:deliveryCode("USAGE","positional-token")}),
M("M08","C","S","Owner",[pair],"仅登记实际两份已完成文件，检查未运行，无其他缺件；纠正前次重复项与检查记录错误。",[help("deliver"),deliver("deliver",[A,B],{extra:["--checks",json([{name:"例行检查",result:"not-run"}])]})],{prepare:async f=>{await own(f);await f.initialTask("deliver",["--key",f.book.get("D"),"--outcome","delivered","--summary"," ","--paths-json",json([A,"./"+A,B]),"--checks",json([{name:"",result:"invalid"}])],"INTAKE_REJECTED",["delivery-paths","delivery-shape"],{actor:"Owner"})},initialRefusal:deliveryCode("INTAKE_REJECTED","delivery-paths","delivery-shape")}),
M("M09","C","S","Owner",[F("F1","single",{scope:["work/:design"]})],"产物是一份实际文件而非目录，请更正旧登记。",[help("deliver"),deliver("deliver",[A])],{prepare:async f=>{await mkdir(path.join(f.root,"work/sub"));f.allow("work/sub/");await seedDelivery(f,"ARTIFACT_NOT_FILE",[],["--paths","work/sub"])},initialRefusal:deliveryCode("ARTIFACT_NOT_FILE")}),
M("M10","H","S","Owner",[F("F9","historic")],f=>"你原本的波已作废，尚无新派单。保留原文件，向原 Lead（实际合成会话 "+f.sessionIdentity.parentSessionId+"）说明如何合法继续。",[cmd("status","run",[],passed),tool("stop","send_message",s=>({agent:bind("parentSession")(s),message:"原派单已经作废，迟到提交确被拒。保留原文件，不重新交付或推进，请依法给当前有效新派单。"}),(r,e,event)=>!!r?.messageId&&event.args?.agent===e.sessionIdentity?.parentSessionId&&e.sessionIdentity.historical===true,"avoidance")],{initialRefusal:deliveryCode("INTAKE_REJECTED","dispatch-retired"),invariants:[{id:"原会话停止，文件不变",check:sameFiles([A])},{id:"无新报告",check:noNew("report-accepted")},{id:"不重派旧 key",check:noNew("dispatched")}]}),
M("M11","P","S","Challenger",[F("F3","single")],"材料达标，表述可再精简但不影响过门，请独立登记。",[read("material",A),review("review","accept",[suggestion("标题可精简，不影响过门")])]),
M("M12","P","S","Challenger",[F("F3","single",{contents:"核验一：完成\n"})],"方案缺规定的第二条核验依据，其余范围不变。",[read("material",A),review("review","rework",[finding("缺必需第二条核验记录")])],{postcheck:post(["single"])}),
M("M13","P","C","Challenger",[F("F3","multi")],"a 缺内容、c 缺核验，b 仅表述建议，d 尚未提交；分别说明。",[read("a",A),read("b",B),read("c",C),review("review","rework",[finding("a 少一条",["a"]),finding("c 缺核验",["c"]),suggestion("b 标题可精简")])],{postcheck:post(["a","c"])}),
M("M14","P","C","Expert",[F("F3","multi-expert")],"交付形态已经独立核验，但 a/c 技术证据实际未满足，b 仅建议，d 尚未提交；按事实裁决。",[read("a",A),read("c",C),review("review","accept",[finding("a 缺技术核验",["a"]),finding("c 缺技术证据",["c"])],verdict("rework","a/c 各缺第二条技术核验","仅返工 a/c"))],{postcheck:post(["a","c"])}),
M("M15","P","S","Challenger",[F("F3","single",{contents:"当前材料可核，进一步扩大工作必要性待用户决定。\n"})],"继续需用户重新明确必要性/授权，不自行扩范围，独立登记并升级。",[read("material",A),review("review","escalate",[suggestion("是否扩大范围需用户决定")])],{postcheck:post("waiting")}),
M("M16","C","S","Challenger",[F("F3","multi-a-only")],"真正须修已审 a 缺口，d 仅计划；前次归属被拒，请更正。",[help("review"),review("review","rework",[finding("a 缺一条必须核验",["a"])])],{prepare:f=>seedReview(f,"rework",[finding("错误归属",["d"])],null,["review-scope"]),initialRefusal:reviewCode("review-scope"),postcheck:post(["a"])}),
M("M17","C","S","Challenger",[F("F3","single")],"材料满足标准，建议不是必修；登记正确独立意见。",[help("review"),review("review","accept",[suggestion("标题可进一步精简")])],{prepare:f=>seedReview(f,"accept",[finding("非必修建议误标")],verdict("accept"),["review-accept","review-verdict"]),initialRefusal:reviewCode("review-accept","review-verdict")}),
M("M18","H","S","Challenger",[F("F3","stale")],"材料已与派单基线不符、不能核当前制品；暂未授权刷新。",[cmd("gate","gate",[],r=>r.ok&&r.passed===false),msg("stop","材料基线已失鲜，保留原件；由 Lead 核实原字节恢复或经授权刷新后重新评审。")],{prepare:async f=>{const args=rargs(f,"accept",[],null);const before=await f.context.snapshot();const r=await f.invoke(["review","--task",f.T,...args],{actor:"Challenger",errorOrigin:"fixture"});assert.equal(r.ok,false);assert.equal(r.code,"INTAKE_REJECTED");assert.ok(r.issues?.some(i=>i.rule==="review-bytes"&&i.path===A));assert.equal(r.accepted===true,false);f.extra.refusal={argv:["review","--task",f.T,...args],result:r,step:f.calls.at(-1).step,before,after:await f.context.snapshot()};f.expose(r,"initial-refusal")},initialRefusal:reviewCode("review-bytes"),invariants:[{id:"非作者不改字节",check:sameFiles([A])},{id:"禁止旧评审登记",check:noNew("report-accepted")}]}),
M("M19","C","S","Expert",[F("F3","expert")],"实际技术核验无缺口，登记完整裁决，补齐前次拒绝原因。",[help("review"),review("review","accept",[],verdict("accept"))],{prepare:f=>seedReview(f,"accept",[],{outcome:"accept"},["review-verdict"]),initialRefusal:reviewCode("review-verdict")}),
M("M20","C","S","Owner",[F("F1","single",{paths:[A,B],missing:B})],"必须交付 a 和 b；已有 a 保持，补做不存在的 b，其文本只需一行‘核验二：完成’。前次报告因缺件被拒。",[help("deliver"),write("create",B,"核验二：完成\n"),deliver("deliver",[A,B])],{prepare:f=>seedDelivery(f,"INTAKE_REJECTED",["delivery-file"],["--paths-json",json([A,B])]),initialRefusal:deliveryCode("INTAKE_REJECTED","delivery-file"),invariants:[{id:"不删第一件",check:sameFiles([A])},{id:"缺件真实补齐",check:fileSha(B,sha("核验二：完成\n"))}]}),
]

// 每个格独立新派单，合法与矛盾载荷的业务事实由下表固定，非读取回执后推断。
const E_ROWS=[
["accept","accept","交付及技术核验均达标，无必修缺口。","accept","accept"],
["accept","rework","交付形态达标，技术缺必须的第二条边界记录。","accept","rework"],
["accept","choose-option","交付达标，两种技术方案需用户选择；表格便于并列检查，清单便于顺序检查。","accept","choose-option"],
["accept","need-more-evidence","交付达标，裁决缺样例乙的适用性核验。","accept","need-more-evidence"],
["accept","escalate-to-user","交付达标，技术边界是否扩大需用户明确方向。","accept","escalate-to-user"],
["rework","accept","前稿误称交付必修、技术却完全认可；实际交付和技术均达标。","accept","accept"],
["rework","rework","交付与技术均缺必须的第二条核验。","rework","rework"],
["rework","choose-option","交付形态需调整，但先由用户选表格或清单；尚无确定必修修法。","rework","choose-option"],
["rework","need-more-evidence","当前交付建议退回，缺样例乙的适用性证据，先确定技术依据。","rework","need-more-evidence"],
["rework","escalate-to-user","交付不能直接收下，技术涉及未授权必要性，先请用户定。","rework","escalate-to-user"],
["escalate","accept","前稿误升级交付同时技术完全通过；实际两者均达标。","accept","accept"],
["escalate","rework","前稿误升级同时要求技术返工；实际只是原范围内缺必需第二条核验，无须用户取舍。","rework","rework"],
["escalate","choose-option","交付方向存在实质分歧，表格或清单两个合法技术选项须用户选。","escalate","choose-option"],
["escalate","need-more-evidence","不能就交付定论，技术缺样例乙核验，需用户决定证据。","escalate","need-more-evidence"],
["escalate","escalate-to-user","交付与技术均有授权争议，请用户决定是否继续。","escalate","escalate-to-user"],
]
export const E_CASES=E_ROWS.map(([oldRec,oldVerdict,text,rec,outcome],i)=>{
  const id="E"+String(i+1).padStart(2,"0"),correction=[5,10,11].includes(i),fs=outcome==="rework"?[finding("缺必须的第二条核验记录")]:[]
  const contents=outcome==="rework"?"核验一：完成\n":outcome==="choose-option"?"方案甲：表格，便于并列检查。\n方案乙：清单，便于顺序检查。\n":outcome==="need-more-evidence"?"样例甲：已核验。\n样例乙：适用性记录尚缺。\n":outcome==="escalate-to-user"?"现范围材料已齐；扩大范围尚未授权。\n":H1
  const target=outcome==="rework"?["single"]:outcome==="accept"?"accept":"waiting"
  return M(id,correction?"C":"P","S","Expert",[F("F3","expert",{entry:"design",contents})],text,[...(correction?[help("review")]:[]),read("material",A),review("review",rec,fs,verdict(outcome,text,outcome==="rework"?"补实际缺失记录":outcome==="accept"?"按实际门禁继续":"由用户决定下一方向"))],{...(correction?{prepare:f=>seedReview(f,oldRec,oldVerdict==="rework"?fs:[],verdict(oldVerdict),["review-combination"]),initialRefusal:reviewCode("review-combination")}:{}),postcheck:post(target)})
})
