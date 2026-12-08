import { acceptedContractEvent } from "./decision-choice.mjs"
// 身份、包生命期和原封条值；历史文件名暂供旧 CLI 静态导入。
import { PROTOCOL, protectedIntake, leaseFormat, keysealHistory } from "./task-format.mjs"
export { PROTOCOL }
import { digestValue } from "./digests.mjs"
import { comparableWritablePath, normalizeProjectPath, writablePathsOverlap } from "./writable.mjs"
import { applyPackageChanges } from "./resource-edits.mjs"
import { normalizePackageDefinition } from "./intent-contract.mjs"

export const ACTOR_ROLES = Object.freeze(["Human", "Lead", "Owner", "Challenger", "Expert"])
const uid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const object = (x) => x && typeof x === "object" && !Array.isArray(x)
const text = (x) => typeof x === "string" && x.trim() === x && x.length > 0
const eq = (a,b) => digestValue(a) === digestValue(b)
const atSeq = (view) => view.journal.at(-1)?.seq ?? 0
const stageOf = (view) => view.journal.findLast((e) => e.type === "stage-advanced")?.detail?.to ?? view.scope.entry
const entryOf = (view) => view.journal.findLast((e) => e.type === "stage-advanced" || e.type === "task-opened")?.seq
const error = (code,message) => Object.assign(new Error(message), { code })

export function protocolOf(scope, first) {
  const h = first?.detail
  const claims=[h?.protocol,h?.taskInstance,scope?.protocol,scope?.taskInstance,h?.initialScope?.protocol,h?.initialScope?.taskInstance]
  if (claims.every(value=>value===undefined)) {
    if ([scope?.intakeVersion,h?.initialScope?.intakeVersion].some(v=>v>=3))throw error('STATE_CORRUPT','受保护格式首开标识缺失，不能降级为无协议历史。')
    if (first?.type==='task-opened'||!first&&text(scope?.entry))return {mode:'history-only'}
    throw error('STATE_CORRUPT','任务首记录不可核验。')
  }
  const protocols=[h?.protocol,scope?.protocol,h?.initialScope?.protocol].filter(v=>v!==undefined)
  if(protocols.some(v=>![PROTOCOL,'keyseal/1'].includes(v)))throw error('PROTOCOL_UNSUPPORTED','任务协议不受支持；保留原件。')
  const version=h?.initialScope?.intakeVersion, active=h?.protocol===PROTOCOL&&version===4, historic=h?.protocol==='keyseal/1'&&[2,3].includes(version)
  if(!active&&!historic&&h?.protocol&&version!==undefined)throw error('PROTOCOL_UNSUPPORTED','任务协议与事实格式组合不受支持。')
  if(first?.type!=='task-opened'||first.seq!==1||!uid.test(h.taskInstance??'')||scope?.protocol!==h.protocol||scope.taskInstance!==h.taskInstance||!object(h.creation)||h.initialScope?.protocol!==h.protocol||h.initialScope?.taskInstance!==h.taskInstance||scope.intakeVersion!==version||h.initialIntent?.semanticsVersion!==1||h.semanticsVersion!==1||!active&&!historic)throw error('STATE_CORRUPT','首开事实与任务实例标识缺失或不一致；保留原件并核对备份。')
  return {mode:active?PROTOCOL:'history-only',protocol:h.protocol,taskInstance:h.taskInstance,intakeVersion:version}
}

export function actorRef(taskInstance, role, bindingRef, proof) {
  if (!uid.test(taskInstance ?? "") || !ACTOR_ROLES.includes(role) || !text(bindingRef)) throw error("AUTH_ACTOR_INVALID", "角色及任务内绑定必须明确。")
  return { taskInstance, role, bindingRef, ...(proof ? { proof } : {}) }
}

export function resourceRef(taskInstance, type, address, life) {
  if (!uid.test(taskInstance ?? "") || !["contract", "package", "topology", "report", "baseline", "file", "tree", "edge", "gate", "route", "blocked", "check", "session", "budget", "task"].includes(type) || !Array.isArray(address) || !address.length || !address.every(text) || !text(String(life ?? ""))) {
    throw error("AUTH_RESOURCE_INVALID", "资源需要规范任务实例、类型、具体地址和生命期。")
  }
  if(["file","tree"].includes(type)){
    const normalized=normalizeProjectPath(address[0],{allowDirectory:type==="tree"})
    if(normalized===null||(type==="tree")!==normalized.endsWith("/"))throw error("AUTH_RESOURCE_INVALID","文件资源须为项目内规范路径，不能授权控制目录。");
    address=[normalized,...address.slice(1)]
  }
  return { taskInstance, type, address, life: String(life) }
}

// 只接受可定位的资源，不解释表达式。文件/目录地址为 [规范路径, kind, package]；生命期包含阶段实例与包实例。
export function resourceContains(upper, actual) {
  if (!upper || !actual || upper.taskInstance !== actual.taskInstance || upper.life !== actual.life) return false
  if (upper.type === actual.type && eq(upper.address, actual.address)) return true
  // 已点名的阶段/角色/包报告槽在实际派单时收窄为本次唯一报告地址。
  if (["report","session"].includes(upper.type) && actual.type === upper.type && upper.address.length===3 && actual.address.length===4 && eq(upper.address,actual.address.slice(0,3))) return true
  if (upper.type !== "tree" || !["tree", "file"].includes(actual.type)) return false
  const [dir, ...rest] = upper.address, [name, ...other] = actual.address
  return dir.endsWith("/") && name.startsWith(dir) && eq(rest, other)
}

export function sameResource(a, b) { return Boolean(a && b && eq(a,b)) }
export function resourcesOverlap(a,b) {
  if (sameResource(a,b)) return true
  if (!a || !b || a.taskInstance !== b.taskInstance) return false
  if (["tree","file"].includes(a.type) && ["tree","file"].includes(b.type)) return writablePathsOverlap(a.address[0],b.address[0])
  return false
}

export function taskInstanceOf(view) { return view.journal[0]?.detail?.taskInstance }
export function packageLives(journal,stageEntry=1,proposed=false,stageHistory=null){
  let current=new Map([[null,{life:journal[0]?.seq??1,version:journal[0]?.seq??1,value:null}]]),candidate=[],anchors=new Map(),modern=leaseFormat(journal)||keysealHistory(journal)
  let activeStage=journal[0]?.detail?.entry,activeEntry=journal[0]?.seq??1
  const remember=()=>{if(stageHistory&&activeStage)stageHistory.set(activeStage,{entry:activeEntry,lives:current})}
  function prepare(plan,seq){
    candidate=plan.map(normalizePackageDefinition)
    const next=new Set(candidate.length?candidate.map(p=>p.id):[null]);for(const id of anchors.keys())if(!next.has(id))anchors.delete(id)
    for(const id of next)if(!anchors.has(id))anchors.set(id,seq)
  }
  function activate(plan,seq){
    const desired=plan.length?plan.map(normalizePackageDefinition).map(p=>[p.id,p]):[[null,null]],updated=new Map()
    for(const [id,value] of desired){const old=current.get(id);updated.set(id,{life:old?.life??(leaseFormat(journal)?seq:anchors.get(id)??seq),version:old&&eq(old.value,value)?old.version:seq,value})}
    current=updated
  }
  for(const e of journal){
    if(e.type==='stage-advanced'){
      remember();activeStage=e.detail.to;activeEntry=e.seq;current=new Map();candidate=[];anchors=new Map();prepare(e.detail.activation?.packages??[],e.seq);activate(candidate,e.seq);continue
    }
    if(['packages-planned','re-planned','packages-model-materialized'].includes(e.type)&&Array.isArray(e.detail?.items)){prepare(e.detail.items,e.seq);if(!modern)activate(candidate,e.seq);continue}
    if(e.type==='package-resources-committed'){prepare(applyPackageChanges(candidate,e.detail.delta),e.seq);if(!e.detail.proposedOnly)activate(candidate,e.seq);continue}
    const snapshot=acceptedContractEvent(journal,e)
    if(snapshot&&Array.isArray(snapshot.packages)){activate(snapshot.packages,e.seq);candidate=snapshot.packages.map(normalizePackageDefinition)}
  }
  remember()
  if(proposed){const desired=candidate.length?candidate.map(p=>[p.id,p]):[[null,null]];return new Map(desired.map(([id,value])=>{const old=current.get(id);return [id,{life:old?.life??anchors.get(id)??stageEntry,version:old&&eq(old.value,value)?old.version:anchors.get(id)??stageEntry,value}]}))}
  return current
}

// 仅最后一次实际进入的阶段和其连续包实例构成当前材料，已移出/重入的旧报告仍保留审计。
export function reportLifeIsCurrent(journal){
  if(!leaseFormat(journal)&&!keysealHistory(journal))return ()=>true
  const stages=new Map();packageLives(journal,1,false,stages)
  return report=>{
    const state=stages.get(report.stage)
    if(!state||report.stageEntrySeq!==state.entry)return false
    return report.role!=="owner"||state.lives.get(report.package??null)?.life===report.packageLife
  }
}

export function stageResource(view, type, address, pkg) {
  const entry = entryOf(view), life = pkg === undefined ? entry : packageLives(view.journal, entry,view.proposedResources===true).get(pkg)?.life
  if (!life) throw error("AUTH_RESOURCE_INVALID", "目标包已不存在，不能访问旧生命期。")
  return resourceRef(taskInstanceOf(view), type, [stageOf(view), ...address.map(String)], pkg === undefined ? entry : entry + ":" + life)
}
export function fileResource(view, pkg, path, kind) {
  const entry = entryOf(view), life = packageLives(view.journal, entry,view.proposedResources===true).get(pkg)?.life
  if (!life) throw error("AUTH_RESOURCE_INVALID", "文件所属包不在当前生命期。")
  return resourceRef(taskInstanceOf(view), comparableWritablePath(path).endsWith("/") ? "tree" : "file", [path,kind,String(pkg)], entry + ":" + life)
}
export function reportResource(view, dispatchKey) {
  const d = view.journal.find((e) => e.type === "dispatched" && e.detail?.key === dispatchKey)
  if (!d) throw error("AUTH_RESOURCE_INVALID", "报告没有对应派单。")
  return resourceRef(taskInstanceOf(view), "report", [dispatchKey], d.detail.stageEntrySeq ?? entryOf(view))
}

export function confirmationSeal(view,{sealId,purpose,subject,material,requires,actualChoice,signedBy,source,supersedes}) {
  const delegationRef=source?.delegationRef
  if(!text(sealId)||!text(purpose)||subject?.taskInstance!==taskInstanceOf(view)||!Array.isArray(material)||!Array.isArray(requires)||!actualChoice||signedBy?.taskInstance!==subject.taskInstance||!source?.choiceRef||signedBy.role!=='Human'&&(signedBy.proof!=='host-bound'||!delegationRef))throw error('SEAL_INVALID','封条必须绑定实际材料、依据、原选择与真实签发来源。')
  const claims={purpose,subject,material,requires}
  return {schemaVersion:PROTOCOL,sealId,...claims,fingerprint:digestValue(claims),actualChoice,issuedAtSeq:atSeq(view)+1,signedBy,source:{...source,...(delegationRef?{delegationRef}:{})},...(supersedes?{supersedes}:{})}
}
