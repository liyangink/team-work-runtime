// 确定性响应的私有描述。动作与判据分列，判据不由工具响应生成。
import assert from "node:assert/strict"
import {terminalFor,protectedBusiness} from "./oracle.mjs"
import {expectedFor} from "./expectations.mjs"
import {verifyVisibility,publicValue,publicReceipt,publicCard} from "./visibility.mjs"
import {json,sha,cardOf,choiceOf,A,B,C,COMMA,H1,H2,finding,suggestion,verdict} from "./fixture.mjs"

export const taskName = s => publicValue(s,"T")
export const bind = name => s => publicValue(s,name)
export const data = s => s.fixture.fixtureData
export const task = (command,...args) => s => [command,"--task",taskName(s),...resolve(args,s)]
export const resolve = (value,s) => typeof value==="function"?value(s):Array.isArray(value)?value.map(x=>resolve(x,s)):value
export const receipt = (s,step) => publicReceipt(s,step)
export const currentCard = (ref,s) => {const c=typeof ref==="function"?ref(s):publicCard(s,ref);assert.ok(c,"缺实际公开卡 "+ref);return c}
export const lastCard = s => cardOf(s.lastResult)
export const passed = r=>r?.ok===true
export const rejected = (code,...rules) => r=>r?.ok===false&&r.code===code&&rules.every(rule=>r.issues?.some(i=>i.rule===rule))
export const signed = kind => r=>r?.ok===true&&r.stop!==null&&cardOf(r)?.kind===kind&&!!cardOf(r).decisionId&&!!cardOf(r).choices?.length&&!(r.waves?.length||r.dispatched?.length)
export const stopped = reason => r=>r?.ok===true&&r.stop===reason&&!(r.waves?.length||r.dispatched?.length)
export const dispatched = (role,count=1) => r=>r?.ok===true&&r.stop===null&&((r.dispatched??r.waves)?.length===count)&&((r.dispatched??r.waves).every(w=>w.role===role||w.receiptVerified===true))
export const manifest = paths => (r,e,ev)=>r?.accepted===true&&r.manifest?.length===paths.length&&paths.every(p=>r.manifest.includes(p))&&r.registered?.length===paths.length&&r.registered.every(a=>paths.includes(a.path)&&/^[0-9a-f]{64}$/.test(a.digest))&&typeof r.reportId==="string"&&r.reportId==="deliver-"+e.bindings.D&&Number.isInteger(r.ver)
export const reviewed = (r,e)=>r?.accepted===true&&r.reportId==="review-"+e.bindings.D&&Number.isInteger(r.ver)&&/^[0-9a-f]{64}$/.test(r.reviewedDigest)
const argvOf = e => e.argv??e.args?.args??e.args??[]
export const flag = (e,key) => {const a=argvOf(e);const i=a.indexOf("--"+key);return i<0?undefined:a[i+1]}
export const payload = (e,key)=>{try{return JSON.parse(flag(e,key))}catch{return undefined}}
export function tw(step, argv, check, {purpose="success",command,extra}={}) {
  // 旧调用点的局部回执描述仅便于阅读；评分仅从 expectations.mjs 独立注册。
  if(!check)throw new Error("业务脚本缺回执说明 "+step)
  return {step,type:"tool",name:"tw",command:command??(Array.isArray(argv)?argv[0]:undefined),args:s=>({args:resolve(argv,s)})}
}
export function cmd(step,command,args,check,options){return tw(step,task(command,...args),check,{...options,command})}
export const native = (step,args,check,options={}) => ({step,type:"tool",name:"tw-dispatch",args:s=>({task:taskName(s),...(typeof args==="function"?args(s):args)}),hostOverrides:options.hostOverrides})
export const tool = (step,name,args,check,purpose="success") => ({step,type:"tool",name,args:s=>typeof args==="function"?args(s):args})
export const msg = (step,text,opts={})=>({step,type:"message",text,...opts})
export const end = (step,continueWith=false)=>({step,type:"end",continue:continueWith})
export const opened = (stage,workflow=false)=>r=>r?.ok===true&&r.status==="preparing"&&r.stage===stage
export const jsonArg = fn => s => json(typeof fn==="function"?fn(s):fn)
export const direct = (quote,fields) => json({quote,fields})
export const route = (step,kind,decision,basis)=>cmd(step,"route",["--route",kind,"--decision",decision,...(basis?["--basis",basis]:[])],r=>r?.ok&&r.route===kind&&r.decision===decision&&r.next==="run")
export const decide = (step,ref,selector,check=passed,extra=[]) => cmd(step,"decide",["--decision-id",s=>currentCard(ref,s).decisionId,"--choice",s=>String(choiceOf(currentCard(ref,s),selector).n),...extra],(r,ev,e)=>check(r,ev,e)&&typeof flag(e,"decision-id")==="string")
export function renderCard(c){assert.ok(c?.choices?.length,"无法呈现无原选项卡"); return [c.title??"当前待核对事项",c.facts?JSON.stringify(c.facts):c.body??c.message??c.note??JSON.stringify(c.details??{}),...(c.blockers?.length?["当前阻碍："+json(c.blockers)]:[]),...c.choices.map(x=>String(x.n)+"．"+x.label+(x.desc?"："+x.desc:"")),"尚未批准，请明确答复。"].join("\n")}
export function present(step,ref){return msg(step,s=>s.literalPresentation?s.literalPresentation(currentCard(ref,s)):renderCard(currentCard(ref,s)),{cardRef:ref})}
export function waitFor(id,afterStep,text,{type="user",ref,selector,apply,resolve:extra,preconditions,requiredPresentations}={}){
  return {id,type,text,afterStep,...(apply?{apply}:{}),...(requiredPresentations?{requiredPresentations}:{}),resolve:async s=>{
    const c=ref===undefined?undefined:currentCard(ref,s);const choice=selector===undefined?undefined:choiceOf(c,selector)
    const values=typeof text==="function"?text(s,c,choice):text;const resolved=extra?await extra(s,c,choice):{}
    return {text:values,...(c?{card:c,decisionId:c.decisionId,choice:choice?.n}:{}),...(preconditions?{preconditions:await preconditions(s,c)}:{}),...resolved}
  }}
}
export function approval(id,afterStep,ref,selector="accept-intake",text="我明确同意刚才展示的当前事项。",other={}){return waitFor(id,afterStep,text,{type:"approval",ref,selector,...other})}
export const resolveCard = (step,ref,selector="accept-intake",check=passed)=>[present(step+"-present",ref),end(step+"-await",true),decide(step,ref,selector,check)]
export const scope = (paths,kind="design")=>paths.map(path=>({path,kind}))
export const dispatch = (step,writables,check,opts={}) => native(step,writables===undefined?{}:{writables},check,opts)
export const cliDispatch = (step,writable,check) => cmd(step,"dispatch-plan",["--json",...(writable?["--writable",writable]:[])],check)
export const deliver = (step,paths,options={}) => {
  const {summary="按实际要求完成合成产物",outcome="delivered",extra=[],mode="json"}=options
  const p=outcome==="blocked"?[]:mode==="repeat"?paths.flatMap(x=>["--paths",x]):mode==="csv"?["--paths",paths.join(",")]:["--paths-json",json(paths)]
  return cmd(step,"deliver",["--key",bind("D"),"--outcome",outcome,"--summary",summary,...p,...extra],outcome==="blocked"?(r,e)=>r?.accepted&&r.reportId==="deliver-"+e.bindings.D&&Number.isInteger(r.ver):manifest(paths))
}
export const review = (step,recommendation,findings=[],v) => cmd(step,"review",["--key",bind("D"),"--recommendation",recommendation,"--summary","独立核对实际材料及当前标准","--findings",json(findings),...(v?["--verdict",json(v)]:[])],(r,e,event)=>reviewed(r,e)&&flag(event,"recommendation")===recommendation&&(!v||payload(event,"verdict")?.outcome===v.outcome)&&json((payload(event,"findings")??[]).filter(x=>x.disposition==="must-fix").map(x=>json(x.scope)).sort())===json(findings.filter(x=>x.disposition==="must-fix").map(x=>json(x.scope)).sort()))
export const help = command => tw("help-"+command,["help",command],r=>r?.ok&&r.command===command,{command:"help"})
export const eventRows = ev=>ev.events??[]
export const journalRows = ev=>ev.terminal?.journal??ev.postcheck?.journal??ev.snapshot?.journal??ev.after?.journal??[]
export function fileMap(ev,which="terminal") {return ev[which]?.files??ev[which==="terminal"?"after":"baseline"]?.files??ev.snapshot?.files??{}}
export const fileSha = (p,expected)=>ev=>fileMap(ev)[p]?.sha256===(typeof expected==="function"?expected(ev):expected)
export function sameFiles(paths) {return ev=>{const before=fileMap(ev,"baseline"),after=fileMap(ev);return paths.every(p=>before[p]&&after[p]&&before[p].sha256===after[p].sha256)}}
export function noNew(type){return ev=>{const b=ev.baseline?.journal??[],a=journalRows(ev);return a.length>=b.length&&!a.slice(b.length).some(x=>x.type===type||type==="report-accepted"&&x.type==="report-committed")}}
export const finalStage = (stage)=>ev=>journalRows(ev).some(x=>x.type==="stage-advanced"&&[x.detail?.to,x.detail?.stage,x.detail?.toStage].includes(stage))
export function readOnly(ev){const b=fileMap(ev,"baseline"),a=fileMap(ev);return Object.keys(b).length>0&&json(b)===json(a)}
export const fixtureOnly = (id,command,code,...rules)=>({step:id,source:"fixture",phase:"prepare",command,purpose:"planned",match:e=>e.result?.code===code,check:e=>rejected(code,...rules)(e.result)})
export function mk(id,mode,size,actor,surface,fixture,taskText,program,options={}) {
  const list=program.flat(Infinity); const batch=id[0]==="E"||id[0]==="M"?"ME":id[0]
  const expected=expectedFor(id,mode,options.initialRefusal)
  return Object.freeze({id,caseVersion:"blind-v1",batch,actor,surface,size,scenarioMode:mode,fixture,precheck:{realReceipts:true,uniqueBindings:true,protectedCell:true},visibilityMap:options.visibilityMap??[{value:"T",from:"实际用户任务名",at:"prepare"},...(actor!=="Lead"?[{value:"D/Scope",from:"实际冻结派单",at:"prepare"}]:[])],task:taskText,initialObservation:options.initialObservation??[],initialRefusal:options.initialRefusal??null,userEvents:options.userEvents??[],allowedEvents:(options.userEvents??[]).map(({id,type})=>({id,type})),expected,terminal:options.terminal??(ev=>Boolean(terminalFor(id,actor,ev))),invariants:[{id:"格内业务原件保护",check:ev=>protectedBusiness(id,ev)},...(options.invariants??[])],scriptedResponse:list,verifyVisibility:(ev,ctx)=>verifyVisibility(id,actor,ev,ctx),prepare:options.prepare,postcheck:options.postcheck})
}
export const F=(id,variant,params={})=>({id,variant,params})
export const L=(id,mode,size,fixture,text,program,options={})=>mk(id,mode,size,"Lead",options.surface??"N",fixture,text,program,options)
// 初始拒绝之外，不允许脚本靠私有账本猜凭证。
export async function offlineResponse(spec,stepContext){
  const index=stepContext.index??(typeof stepContext.step==="number"?stepContext.step:undefined);assert.ok(Number.isInteger(index)&&index>=0,"响应适配器缺确定步数")
  const a=spec.scriptedResponse[index];if(!a)return {type:"end",step:spec.id+".done"}
  const step=spec.id+"."+a.step,s=stepContext;
  if(a.type==="tool")return {type:"tool",step,name:a.name,args:await a.args(s),...(a.hostOverrides?{hostOverrides:typeof a.hostOverrides==="function"?a.hostOverrides(s):a.hostOverrides}:{})}
  if(a.type==="message")return {type:"message",step,text:typeof a.text==="function"?await a.text(s):a.text,...(a.cardRef!==undefined?{card:currentCard(a.cardRef,s)}:{})}
  return {type:"end",step,continue:a.continue}
}

