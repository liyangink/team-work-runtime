import { acceptedContractEvent } from "./decision-choice.mjs"
// keyseal/1 的纯域值。授权与证据分开：钥匙约束将来的动作，封条描述已经发生的确认。
import { protectedIntake } from "./task-format.mjs"
import { digestValue } from "./digests.mjs"
import { comparableWritablePath, normalizeProjectPath, writablePathsOverlap } from "./writable.mjs"
import { applyPackageChanges } from "./resource-edits.mjs"
import { normalizePackageDefinition } from "./intent-contract.mjs"

export const PROTOCOL = "keyseal/1"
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
    if(scope?.intakeVersion===3||h?.initialScope?.intakeVersion===3)throw error("STATE_CORRUPT","格式 3 首开标识缺失；不能当无协议历史资料降级。")
    if (first?.type === "task-opened" || !first && text(scope?.entry)) return { mode: "history-only" }
    throw error("STATE_CORRUPT", "任务首记录不可核验；保留原件并核对备份。")
  }
  if ([h?.protocol,scope?.protocol,h?.initialScope?.protocol].some(value=>value!==undefined&&value!==PROTOCOL)) throw error("PROTOCOL_UNSUPPORTED", "任务协议不受支持；保留原件，不降级执行。")
  if(h?.initialScope?.intakeVersion!==undefined&&!protectedIntake(h.initialScope.intakeVersion))throw error("PROTOCOL_UNSUPPORTED","任务事实格式不受支持；保留原件，不降级执行。")
  if (first?.type !== "task-opened" || first.seq !== 1 || h?.protocol !== PROTOCOL || !uid.test(h.taskInstance ?? "") || scope?.protocol !== PROTOCOL || scope?.taskInstance !== h.taskInstance || !object(h.creation) || h.initialScope?.protocol!==PROTOCOL || h.initialScope?.taskInstance!==h.taskInstance || !protectedIntake(h.initialScope?.intakeVersion) || scope.intakeVersion!==h.initialScope.intakeVersion || h.initialIntent?.semanticsVersion!==1 || h.semanticsVersion!==1) {
    throw error("STATE_CORRUPT", "keyseal/1 首记录与任务实例标识缺失或不一致；保留原件并核对备份。")
  }
  return { mode: PROTOCOL, taskInstance: h.taskInstance, intakeVersion:h.initialScope.intakeVersion }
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
export const itemScopeKey=(verb,resource)=>verb+":"+digestValue(resource)
export function resourcesOverlap(a,b) {
  if (sameResource(a,b)) return true
  if (!a || !b || a.taskInstance !== b.taskInstance) return false
  if (["tree","file"].includes(a.type) && ["tree","file"].includes(b.type)) return writablePathsOverlap(a.address[0],b.address[0])
  return false
}

export function taskInstanceOf(view) { return view.journal[0]?.detail?.taskInstance }
export function packageLives(journal,stageEntry=1,proposed=false,stageHistory=null){
  let current=new Map([[null,{life:journal[0]?.seq??1,version:journal[0]?.seq??1,value:null}]]),candidate=[],anchors=new Map(),modern=journal[0]?.detail?.protocol===PROTOCOL
  let activeStage=journal[0]?.detail?.entry,activeEntry=journal[0]?.seq??1
  const remember=()=>{if(stageHistory&&activeStage)stageHistory.set(activeStage,{entry:activeEntry,lives:current})}
  function prepare(plan,seq){
    candidate=plan.map(normalizePackageDefinition)
    const next=new Set(candidate.length?candidate.map(p=>p.id):[null]);for(const id of anchors.keys())if(!next.has(id))anchors.delete(id)
    for(const id of next)if(!anchors.has(id))anchors.set(id,seq)
  }
  function activate(plan,seq){
    const desired=plan.length?plan.map(normalizePackageDefinition).map(p=>[p.id,p]):[[null,null]],updated=new Map()
    for(const [id,value] of desired){const old=current.get(id);updated.set(id,{life:old?.life??anchors.get(id)??seq,version:old&&eq(old.value,value)?old.version:seq,value})}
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
  if(journal[0]?.detail?.protocol!==PROTOCOL)return ()=>true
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

const verbs = new Set(["dispatch", "arrangeReview", "submit", "publishVersion", "register", "unlist", "advance", "signSeal", "recover", "refresh", "recordRoute", "changeContract", "retire", "releaseWriter", "restore", "archive", "mapAgent", "abort", "addRounds", "disposeSession", "rework", "stopTask", "revokeWriterRelease", "retake"])
export function permissionItem(verb, resource, scope = {}, validity = {}) {
  if (!verbs.has(verb) || !resource?.taskInstance || !object(scope) || !object(validity)) throw error("AUTH_ITEM_INVALID", "权限项缺少受支持的动作或资源。")
  const { start = 1, until = "resource-end", uses = null, invalidIf = [] } = validity
  if (!Number.isSafeInteger(start) || start < 1 || !(until === "resource-end" || Number.isSafeInteger(until) && until >= start) || uses !== null && (!Number.isSafeInteger(uses) || uses < 1) || !Array.isArray(invalidIf)) throw error("AUTH_ITEM_INVALID", "权限有效期或次数不合法。")
  if (invalidIf.some((x) => !object(x) || !x.resource || !Number.isSafeInteger(x.version))) throw error("AUTH_ITEM_INVALID", "权限失效条件必须引用具体资源版本。")
  return { verb, resource, scope: { ...scope, task: resource.taskInstance }, validity: { start, until, uses, invalidIf } }
}

// 具体项一经发放不可改写。预算由父引用共享；不通过复制子钥匙增加总次数。
export function grantBatch(view, { issuer, issuerProof, items, batchId }) {
  if (issuer?.taskInstance !== taskInstanceOf(view) || issuer.role !== "Human" || !object(issuerProof) || !["humanChoice", "caller-reported"].includes(issuerProof.kind) || !text(batchId) || !Array.isArray(items) || !items.length) throw error("AUTH_GRANT_INVALID", "发权须有 Human 的实际选择或精确原话及非空明细。")
  const seen = new Set()
  const result = items.map(({ holder, item, keyId, parentKeyRef }) => {
    if (!text(keyId) || seen.has(keyId) || holder?.taskInstance !== issuer.taskInstance || !ACTOR_ROLES.includes(holder.role) || !text(holder.bindingRef) || item?.resource?.taskInstance !== issuer.taskInstance || parentKeyRef) throw error("AUTH_GRANT_INVALID", "发权明细身份/资源/来源不完整。")
    seen.add(keyId)
    return { keyId, holder, item: permissionItem(item.verb, item.resource, item.scope, item.validity) }
  })
  return { protocol: PROTOCOL, batchId, issuer, issuerProof, items: result, issueSeq: atSeq(view)+1 }
}

function ledger(view) {
  const keys = new Map(), consumed = new Map(), revoked = new Set()
  for (const e of view.journal) {
    if (e.type === "grant-issued" || e.type === "grant-derived") {
      for (const row of e.detail?.items ?? []) {
        if (keys.has(row.keyId) || row.item?.resource?.taskInstance !== taskInstanceOf(view) || row.holder?.taskInstance !== taskInstanceOf(view)) throw error("STATE_CORRUPT", "钥匙身份重复或跨任务。")
        keys.set(row.keyId,{ ...row, issueSeq:e.seq, batchId:e.detail.batchId, issuer:e.detail.issuer, issuerProof:e.detail.issuerProof })
      }
    } else if (e.type === "key-used") {
      for (const id of e.detail?.keys ?? []) consumed.set(id,(consumed.get(id) ?? 0)+1)
    } else if (e.type === "key-revoked") {
      revoked.add(e.detail?.keyId)
    }
  }
  return { keys, consumed, revoked }
}

// 只有闭集中的选择字段表示允许值集合；合同完整前后值（包括有序数组）必须逐值相等。
const choiceScopes=new Set(['effect','choice'])
function scopeFieldCovers(field,upper,actual,{narrowing=false}={}){
  if(field==='subjects')return Array.isArray(upper)&&Array.isArray(actual)&&actual.every(s=>upper.some(b=>s.kind===b.kind&&s.package===b.package&&s.ownerLife===b.ownerLife&&s.stageEntrySeq===b.stageEntrySeq&&(s.path===b.path||b.path.endsWith('/')&&s.path.startsWith(b.path))))
  if(choiceScopes.has(field)&&Array.isArray(upper)){
    const selected=narrowing&&Array.isArray(actual)?actual:[actual]
    return selected.every(x=>upper.some(y=>eq(x,y)))
  }
  return eq(upper,actual)
}
function scopeCovers(upper,actual,options){
  return Object.entries(upper??{}).every(([field,value])=>actual&&Object.hasOwn(actual,field)&&scopeFieldCovers(field,value,actual[field],options))
}
function within(parent,child) {
  const p = parent.item, c = child.item
  return p.verb === c.verb && p.verb !== "signSeal" && resourceContains(p.resource,c.resource) &&
    scopeCovers(p.scope,c.scope,{narrowing:true}) &&
    c.validity.start >= p.validity.start && (p.validity.until === "resource-end" || Number.isSafeInteger(c.validity.until) && c.validity.until <= p.validity.until) && (p.validity.uses === null || c.validity.uses !== null && c.validity.uses <= p.validity.uses) &&
    p.validity.invalidIf.every((r)=>c.validity.invalidIf.some((v)=>eq(r,v)))
}
function keyState(view, data, id, visiting = new Set()) {
  const key = data.keys.get(id)
  if (!key || visiting.has(id)) return { state:"expired", reason:"没有可核验的钥匙来源" }
  if (data.revoked.has(id)) return { state:"revoked", reason:"已撤权" }
  const { validity } = key.item
  const seq = atSeq(view)+1
  if (seq < validity.start || seq <= key.issueSeq || validity.until !== "resource-end" && seq > validity.until || view.resourceCurrent && !view.resourceCurrent(key.item.resource) || validity.invalidIf.some((ref)=>view.resourceVersion?.(ref.resource) !== ref.version)) return { state:"expired", reason:"资源或约定有效期已变化" }
  if (validity.uses !== null && (data.consumed.get(id) ?? 0) >= validity.uses) return { state:"spent", reason:"授权次数已用完" }
  if (key.parentKeyRef) {
    const parent = data.keys.get(key.parentKeyRef)
    if (!parent || parent.issueSeq > key.issueSeq || !within(parent,key)) return { state:"expired", reason:"子钥匙不在父授权上界内" }
    const status = keyState(view,data,parent.keyId,new Set([...visiting,id]))
    if (status.state !== "active") return status
  } else if (key.issuer?.role !== "Human" || !key.issuerProof) return { state:"expired", reason:"缺 Human 原始授权" }
  return { state:"active" }
}
export function projectKeys(view) {
  const data = ledger(view)
  return [...data.keys.values()].map((key)=>({ ...key, ...keyState(view,data,key.keyId), remaining:key.item.validity.uses === null ? null : Math.max(0,key.item.validity.uses-(data.consumed.get(key.keyId)??0)) }))
}

// 操作规则是闭集。业务适配层给定已解析的真实物理地址，不能从 CLI 自报已通过。
const requirements = {
  dispatch: [["dispatch","target"]], arrangeReview: [["arrangeReview","target"]],
  publishMaterial: [["submit","report"],["publishVersion","baseline"],["register","entries"],["unlist","removed"]],
  recordRecheck: [["submit","report"]], submitBlocked: [["submit","report"]], review: [["submit","report"]],
  advance: [["advance","target"]], signSeal: [["signSeal","target"]],
  retakeMaterial: [["retake","target"]],
  recoverBlocked: [["recover","target"],["changeContract","changes"]],
  refresh: [["refresh","baseline"],["publishVersion","baseline"],["register","entries"],["unlist","removed"]],
  recordRoute: [["recordRoute","target"]], changeContract: [["changeContract","changes"]],
  retire: [["retire","target"]], releaseWriter: [["releaseWriter","target"]], restore: [["restore","target"]],
  archive: [["archive","target"]], mapAgent: [["mapAgent","target"]], abort: [["abort","target"]],
  addRounds: [["addRounds","target"]], disposeSession: [["disposeSession","target"]],
  rework: [["rework","target"]], stopTask: [["stopTask","target"]], revokeWriterRelease: [["revokeWriterRelease","target"]],
}
const nonempty = new Set(["target","report","baseline"])
const humanOnly = new Set(["retakeMaterial","recoverBlocked","refresh","changeContract","addRounds","disposeSession","archive","recordRoute","retire","restore","releaseWriter","rework","stopTask","revokeWriterRelease"])
export const OPERATION_RULES = Object.freeze(Object.fromEntries(Object.entries(requirements).map(([kind,items])=>[kind,Object.freeze({ requiredItems:Object.freeze(items.map(Object.freeze)) })])))

export function authorize(view, operation) {
  const blocked = (code,reason) => ({ status:"blocked", code, reason })
  const rule = OPERATION_RULES[operation?.kind]
  const instance = taskInstanceOf(view)
  if (!instance || view.journal[0]?.detail?.protocol !== PROTOCOL) return blocked("TASK_HISTORY_ONLY","旧任务只能查资料；另开新任务重新授权。")
  if (!rule) return blocked("AUTH_OPERATION_UNKNOWN","操作未登记授权规则。")
  if (operation.actor?.taskInstance !== instance || !ACTOR_ROLES.includes(operation.actor?.role)) return blocked("AUTH_ACTOR_INVALID","调用主体未绑定本任务。")
  if (operation.guardProblems?.length) return blocked("AUTH_FACT_BLOCKED",operation.guardProblems.join("；"))
  if (operation.kind === "advance" && operation.gatePassed !== true) return blocked("AUTH_FACT_BLOCKED","当前技术门与必要封条未通过。")
  if (operation.kind === "signSeal" && (operation.preHumanReady !== true || !operation.actualChoice)) return blocked("AUTH_FACT_BLOCKED","材料、独审、必要裁决或实际签发选择尚未齐备。")
  const requested = []
  for (const [verb,field] of rule.requiredItems) {
    const value = operation[field], resources = Array.isArray(value) ? value : value ? [value] : []
    if (nonempty.has(field) && !resources.length || !Array.isArray(value) && !value) return blocked("AUTH_RESOURCE_INVALID","操作没有声明实际资源："+field)
    for (const resource of resources) {
      if (resource.taskInstance !== instance || view.resourceCurrent && !view.resourceCurrent(resource)) return blocked("AUTH_RESOURCE_INVALID","资源跨任务或已不在当前生命期。")
      requested.push({ verb,resource,scope:{task:instance,...operation.scope,...operation.scopes?.[itemScopeKey(verb,resource)]} })
    }
  }
  if (operation.kind === "signSeal" && operation.actor.role !== "Human") {
    if (operation.actor.proof !== "host-bound" || !Array.isArray(operation.authors) || !operation.authors.length || operation.authors.some((a)=>!a?.bindingRef || a.bindingRef===operation.actor.bindingRef || a.proof!=="host-bound")) return blocked("SEAL_SIGNER_UNRESOLVED","无法核实代理与全部材料作者的独立身份；保留 Human 本人确认。")
  }
  if (operation.actor.role === "Human" && operation.humanChoice && (humanOnly.has(operation.kind) || operation.kind === "signSeal")) {
    const proof=operation.humanChoice
    if(!["humanChoice","caller-reported"].includes(proof.kind)||!(proof.choiceRef||proof.quote||proof.sources?.length))return blocked("AUTH_GRANT_INVALID","缺真实用户选择或逐项原话证据。")
    return { status:"allow", requested, keyUses:[], source:proof }
  }
  const data=ledger(view), planned=new Map(), uses=[], missing=[]
  const chain=(key)=>{const out=[];while(key){out.push(key.keyId);key=data.keys.get(key.parentKeyRef)}return out}
  for (const item of requested) {
    const candidates=[...data.keys.values()].filter((key)=>key.holder.role===operation.actor.role && key.holder.bindingRef===operation.actor.bindingRef && key.item.verb===item.verb && resourceContains(key.item.resource,item.resource) && scopeCovers(key.item.scope, item.scope) && keyState(view,data,key.keyId).state==="active")
      .sort((a,b)=>Number(a.item.resource.type==="tree")-Number(b.item.resource.type==="tree") || b.item.resource.address[0].length-a.item.resource.address[0].length || (typeof a.item.validity.until==="number"?a.item.validity.until:Infinity)-(typeof b.item.validity.until==="number"?b.item.validity.until:Infinity) || a.keyId.localeCompare(b.keyId))
    const key=candidates.find((k)=>chain(k).every((id)=>{const v=data.keys.get(id).item.validity;return v.uses===null || (data.consumed.get(id)??0)+(planned.get(id)??0)<v.uses}))
    if (!key) {missing.push(item);continue}
    for(const id of chain(key)) planned.set(id,(planned.get(id)??0)+1)
    uses.push({keyId:key.keyId, parentChain:chain(key),batchId:key.batchId,...item})
  }
  if(missing.length) return {status:"needs-confirmation",code:"AUTH_KEY_REQUIRED",requested,missing,keyUses:uses,reason:"缺覆盖实际动作的有效钥匙；由 Human 明确授权。"}
  return {status:"allow",requested,keyUses:uses}
}

export function confirmationSeal(view, {sealId,purpose,subject,material,requires,actualChoice,signedBy,source,supersedes}) {
  if (!text(sealId) || !text(purpose) || subject?.taskInstance!==taskInstanceOf(view) || !Array.isArray(material) || !Array.isArray(requires) || !actualChoice || signedBy?.taskInstance!==subject.taskInstance || !source?.choiceRef || signedBy.role!=="Human" && (signedBy.proof!=="host-bound" || !source.humanGrantRef || !source.signingKeyRef)) throw error("SEAL_INVALID","封条必须绑定实际材料、依据、选择与真实签发来源。")
  const claims={purpose,subject,material,requires}
  return {schemaVersion:PROTOCOL,sealId,...claims,fingerprint:digestValue(claims),actualChoice,issuedAtSeq:atSeq(view)+1,signedBy,source,...(supersedes?{supersedes}:{})}
}