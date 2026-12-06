// 成员准入只收集独立问题及可安全核验的值；不锁盘、不保存校验状态、不提交报告。
import { normalizeObservations, checkIdentity, checkRefIdentity } from "./domain/check-observations.mjs"
import { INTAKE_VERSION, REF_VERSION } from "./domain/task-format.mjs"
import { digestValue } from './domain/digests.mjs'
import { normalizeProjectPath,writableMatch } from './domain/writable.mjs'
import { shortLiteral } from './help/errors.mjs'
import { EXPERT_FORMS,expertCombinationError,FINDING_SPEC } from './help/contract.mjs'
import { inspectWritableIdentity,writableIdentityOverlap } from './persistence/file-artifact-repository.mjs'

export class ValidationCollector {
  constructor(initial=[]){this.issues=initial.map(i=>({...i,at:i.at??i.path??i.flag??'payload',message:i.message??'参数不合法。'}))}
  add(rule,at,message,details={}){this.issues.push({rule,at,path:at,message,...details})}
  from(error,rule,at){if(error.issues?.length){for(const [i,e] of error.issues.entries())this.add(e.rule??rule,e.at??e.path??e.flag??at,e.message??error.reasons?.[i]??error.message,{code:error.code,...e})}else for(const message of error.reasons??[error.message])this.add(rule,at,message,{code:error.code,...(error.missingKeys?{missingKeys:error.missingKeys}:{})})}
  get valid(){return this.issues.length===0}
  ordered(){return this.issues.filter((v,i,a)=>a.findIndex(x=>digestValue(x)===digestValue(v))===i).sort((a,b)=>String(a.at).localeCompare(String(b.at))||a.rule.localeCompare(b.rule)||a.message.localeCompare(b.message))}
  reject(code){const issues=this.ordered(),reasons=[...new Set(issues.map(i=>i.message))],codes=new Set(issues.map(i=>i.code??'INTAKE_REJECTED'));throw Object.assign(new Error(reasons.join('；')),{code:code??(codes.size===1?[...codes][0]:'INTAKE_REJECTED'),issues,reasons,effect:'not-applied'})}
  requireValid(){if(!this.valid)this.reject()}
  result(normalized,verifiedBytes,priorReceipt){this.requireValid();return priorReceipt?{kind:'Replay',priorReceipt}:{kind:'Ready',normalized,verifiedBytes}}
}
const normalizeRelative=value=>typeof value==='string'&&value.trim()?normalizeProjectPath(value):null
// —— §5 形状校验原语：未知字段（含嵌套）一次聚合拒绝 ——

const DELIVER_FIELDS = new Set(["outcome", "summary", "paths", "checks", "unresolved", "checkScopeEvidence"])
const REVIEW_FIELDS = new Set(["summary", "recommendation", "findings", "verdict", "checkScopeEvidence"])
const CHECK_FIELDS = new Set(["name", "result"])
const FINDING_FIELDS = new Set(FINDING_SPEC.fields)
const SCOPE_FIELDS = new Set(["kind", "ids"])
const VERDICT_FIELDS = new Set(["outcome", "rationale", "confidence", "recommendedAction", "risks"])

function unknownFields(obj, allowed, label) {
  return Object.keys(obj ?? {}).filter((k) => !allowed.has(k)).map((k) => `${label} 含未知字段「${String(k).slice(0, 120)}」（只接受 ${[...allowed].join("、")}）`)
}


export function validateDeliveryPayload({ payload, writable=null, keepCandidates=[], dispatch, collector=new ValidationCollector(),format3=INTAKE_VERSION===REF_VERSION }) {
  const add=collector.add.bind(collector)
  const source = payload
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    add("delivery-shape","payload","payload 必须是对象（outcome/summary/paths/checks/unresolved）");return {paths:[],checks:[],unresolved:[]}
  }
  for (const reason of unknownFields(source, DELIVER_FIELDS, "deliver 参数")) add("delivery-shape", "payload", reason)
  const { outcome, summary, paths = [], checks = [], unresolved = [] } = source
  if (outcome !== "delivered" && outcome !== "blocked") add("delivery-shape", "outcome", "outcome 只能是 delivered 或 blocked")
  if (typeof summary !== "string" || summary.trim() === "") add("delivery-shape", "summary", "summary 必填（一句话说明本轮做了什么）")
  // B13：先判形状再遍历——任何非数组输入在遍历前聚合拒绝，不抛裸 TypeError（§5 同步汇总）
  const pathsOk = Array.isArray(paths)
  if (!pathsOk) add("delivery-paths", "paths", "paths 必须是路径数组（本包当前阶段的完整交付清单，不是增量）")
  else if (paths.some((p) => typeof p !== "string")) add("delivery-paths", "paths", "paths 的每一项都必须是字符串路径")
  const checksOk = Array.isArray(checks)
  const observations=format3?normalizeObservations(checks,collector):[]
  if (!format3&&!checksOk) add("delivery-shape", "checks", "checks 必须是数组 [{name, result}]")
  const checkNames = new Set()
  for (const [index, c] of (!format3&&checksOk ? checks : []).entries()) {
    const field = "checks[" + index + "]"
    if (!c || typeof c !== "object" || Array.isArray(c)) { add("delivery-shape", field, `check 格式错误：${field}（需要 {name, result}）`); continue }
    for (const reason of unknownFields(c, CHECK_FIELDS, field)) add("delivery-shape", field, reason)
    if (typeof c.name !== "string" || c.name.trim() === "") add("delivery-shape", field + ".name", `check.name 非空：${field}`)
    else if (checkNames.has(c.name)) add("delivery-shape", field, `check.name 重复：${shortLiteral(c.name)}（同名检查只能一条）`)
    checkNames.add(c.name)
    if (!["pass", "fail", "not-run"].includes(c.result)) add("delivery-shape", field + ".result", `check.result 只能是 pass|fail|not-run：${field}`)
  }
  const unresolvedOk = Array.isArray(unresolved)
  if (!unresolvedOk) add("delivery-shape", "unresolved", "unresolved 必须是字符串数组")
  else if (unresolved.some((u) => typeof u !== "string" || u.trim() === "")) add("delivery-shape", "unresolved", "unresolved 的每一项都必须是非空字符串")
  const normalized = []
  const seen = new Set()
  for (const [index, p] of (Array.isArray(paths) ? paths : []).entries()) {
    const rel = normalizeRelative(p)
    if (rel === null) { add("delivery-scope", "paths[" + index + "]", `路径不合法：${shortLiteral(p)}（必须是项目内相对路径）`); continue }
    if (seen.has(rel)) { add("delivery-paths", "paths[" + index + "]", `路径重复：${rel}（完整清单内每条路径只出现一次）`); continue }
    seen.add(rel)
    if (writable!==null&&!writableMatch(writable, rel) && !keepCandidates.some(f=>f.path===rel)) {
      // 恢复边双层（无死门）：目录条目语义提示（写法纠正）+ blocked 升级通道（任务确需范围外路径时）
      add("delivery-scope", "paths[" + index + "]", `路径 ${rel} 不在本派单可写范围或冻结保留清单（${writable.map((w) => w?.path ?? String(w)).join("、") || "无"}；目录条目以 / 结尾才授权其下路径，如 docs/。本派单：${dispatch.detail.role} 轮次 ${dispatch.detail.round}${dispatch.detail.package ? " 包 " + dispatch.detail.package : ""}）。若完成目标确需范围外修改，或必要性/修法授权仍有实质争议：不要改派单外文件或先造新方案——以 --outcome blocked 交付（paths 留空），在 summary/unresolved 写明基线、证据和待确认方向，保留原有效制品。Lead 先请用户明确方向与授权，再按原恢复通道处理，不自行扩权。其余发现写进已有交付物或 unresolved。`)
      continue
    }
    normalized.push(rel)
  }
  if (outcome === "blocked" && Array.isArray(paths)&&paths.length > 0) {
    add("delivery-paths", "paths", "blocked 交付的 paths 必须为空（blocked 不登记制品、不覆盖此前有效清单；说明写 summary/unresolved）")
  }
  if (outcome === "delivered" && normalized.length === 0 && writable?.length > 0&&Array.isArray(paths)&&paths.length===0) {
    add("delivery-paths", "paths", "本轮声明 delivered 但没有登记任何路径；--path 是本包完整交付清单：要保留此前交付的文件必须全部重新列入，空清单就表示此前文件不再属于本包有效制品。纯反驳/说明请确认派单是否允许无产出交付。")
  }
  normalized.sort()
  // 形状错误时返回安全空集合（调用方在 reasons 非空时已拒绝；防御后续构造读到非法形状）
  return {outcome, summary, paths: normalized, checks:format3?observations:checksOk?checks.filter(c=>c&&typeof c.name==="string"&&["pass","fail","not-run"].includes(c.result)):[], unresolved:unresolvedOk?unresolved.filter(u=>typeof u==="string"):[] }
}


function validateScope(scope, label, { reviewableIds, singleOwner }) {
  const reasons = []
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) {
    return [`${label}：scope 必须是对象 {kind:"all-covered"} 或 {kind:"packages", ids:[...]}`]
  }
  reasons.push(...unknownFields(scope, SCOPE_FIELDS, label))
  if (scope.kind === "all-covered") {
    if (scope.ids !== undefined) reasons.push(`${label}：all-covered 不带 ids`)
  } else if (scope.kind === "packages") {
    if (!Array.isArray(scope.ids) || scope.ids.length === 0) {
      reasons.push(`${label}：packages scope 的 ids 必须是非空数组`)
    } else {
      if (scope.ids.some((id) => typeof id !== "string" || id.trim() === "")) reasons.push(`${label}：ids 的每一项都必须是非空字符串`)
      if (new Set(scope.ids).size !== scope.ids.length) reasons.push(`${label}：ids 不得重复`)
      for (const id of scope.ids) {
        if (typeof id === "string" && reviewableIds&&!reviewableIds.has(id)) {
          reasons.push(`${label}：包 ID「${shortLiteral(id)}」不属于本次评审覆盖的有效包集合；可选 ID：${[...reviewableIds].join("、") || "无"}。`)
        }
      }
    }
  } else {
    reasons.push(`${label}：scope.kind 必须是 all-covered 或 packages（返工范围是模型的语义判断，不能省略）`)
  }
  if (singleOwner && scope.kind === "packages") {
    reasons.push(`${label}：单 Owner 任务没有包 ID 可点名，只能用 {kind:"all-covered"}`)
  }
  return reasons
}


export function validateReviewPayload({payload,dispatch,collector=new ValidationCollector(),reviewableIds=null,singleOwner=false}){
  const { summary, recommendation, findings = [], verdict } = payload ?? {}
  const add=collector.add.bind(collector)
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    add("review-shape","payload","review payload 必须是对象（summary/recommendation/findings/verdict）");return {findings:[]}
  }
  // B13：review 顶层未知字段同步聚合拒绝（与 deliver 口径一致）
  for (const reason of unknownFields(payload, REVIEW_FIELDS, "review 参数")) add("review-shape", "payload", reason)
  const findingsOk = Array.isArray(findings)
  if (!findingsOk) add("review-shape", "findings", "findings 必须是数组")
  if (typeof summary !== "string" || summary.trim() === "") add("review-shape", "summary", "summary 必填")
  if (!["accept", "rework", "escalate"].includes(recommendation)) {
    add("review-shape", "recommendation", "recommendation 必填：accept（这版交付合格）/ rework（这版交付必须重做）/ escalate（升级用户）。它只评价被审的这版交付，不评价产品本身；产品缺陷写 findings。")
  }
  if (!Array.isArray(findings)) add("review-shape", "findings", "findings 必须是数组")
  let mustFixCount = 0
  let hasScopedMustFix = false
  for (let i = 0; i < (findingsOk ? findings.length : 0); i += 1) {
    const f = findings[i]
    const label = `finding 第 ${i + 1} 项`
    if (!f || typeof f !== "object" || Array.isArray(f)) { add("review-shape", "findings[" + i + "]", `${label} 必须是对象 {severity, statement, disposition?, scope?}`); continue }
    const unknown = unknownFields(f, FINDING_FIELDS, label)
    for (const reason of unknown) add("review-shape", "findings[" + i + "]", reason)
    if (f.package !== undefined || f.packages !== undefined) {
      add("review-scope", "findings[" + i + "].scope", `${label} 使用了旧形状字段 ${f.package !== undefined ? "package" : "packages"}：新版用 scope 表达返工范围——整组返工写 "scope":{"kind":"all-covered"}，点名包写 "scope":{"kind":"packages","ids":["<包ID>"]}；可选包 ID：${[...(reviewableIds??[])].join("、") || "无（单 Owner 用 all-covered）"}。`)
    }
    if (!FINDING_SPEC.severity.includes(f.severity)) add("review-shape", "findings[" + i + "].severity", `${label} severity 只能是 info|risk|blocker`)
    if (typeof f.statement !== "string" || f.statement.trim() === "") add("review-shape", "findings[" + i + "].statement", `${label} statement 必填（非空）`)
    if (f.disposition !== undefined && !["must-fix", "context"].includes(f.disposition)) {
      add("review-shape", "findings[" + i + "].disposition", `${label} disposition 只能是 must-fix|context（返工时必填）`)
    }
    if (f.scope !== undefined) for (const reason of validateScope(f.scope, label, { reviewableIds, singleOwner })) add("review-scope", "findings[" + i + "].scope", reason)
    if(f.failure!==undefined&&(!Number.isSafeInteger(f.failure)||f.failure<1||dispatch&&f.failure>(dispatch?.detail.failureOptions??[]).length||f.disposition!=="must-fix"))add("review-scope","findings["+i+"].failure","failure 必须指向本派单列出的检查项号，且该意见是 must-fix。")
    if (f.disposition === "must-fix") {
      mustFixCount += 1
      if (f.scope && typeof f.scope === "object") hasScopedMustFix = true
      if (!f.scope) add("review-scope", "findings[" + i + "].scope", `${label} 是 must-fix 但缺 scope：返工范围是必须显式给出的语义判断——整组 {"kind":"all-covered"} 或点名 {"kind":"packages","ids":[...]}`)
    }
  }
  // —— §5 角色与 verdict ——
  if (dispatch?.detail.role === "expert" || !dispatch&&verdict!==undefined) {
    if (!verdict || typeof verdict !== "object" || Array.isArray(verdict)) {
      add("review-verdict", "verdict", "Expert 裁决必填 verdict 对象：{outcome, rationale, confidence, recommendedAction, risks?}")
    } else {
      for (const reason of unknownFields(verdict, VERDICT_FIELDS, "verdict")) add("review-verdict", "verdict", reason)
      if (!Object.hasOwn(EXPERT_FORMS,verdict.outcome)) {
        add("review-verdict", "verdict.outcome", "verdict.outcome 只能是 accept|rework|choose-option|need-more-evidence|escalate-to-user")
      }
      if (typeof verdict.rationale !== "string" || verdict.rationale.trim() === "") add("review-verdict", "verdict.rationale", "verdict.rationale 必填（非空）")
      if (!["low", "medium", "high"].includes(verdict.confidence)) add("review-verdict", "verdict.confidence", "verdict.confidence 只能是 low|medium|high")
      if (typeof verdict.recommendedAction !== "string" || verdict.recommendedAction.trim() === "") {
        add("review-verdict", "verdict.recommendedAction", "verdict.recommendedAction 必填（非空，说明建议的下一步）")
      }
      if (verdict.risks !== undefined && (!Array.isArray(verdict.risks) || verdict.risks.some((r) => typeof r !== "string" || r.trim() === ""))) {
        add("review-verdict", "verdict.risks", "verdict.risks 必须是非空字符串数组")
      }
      if (verdict.outcome && recommendation) {
        const combo = expertCombinationError(verdict.outcome,recommendation)
        if (combo) add("review-combination", "verdict.outcome", combo)
      }
      if (verdict.outcome === "rework" && !(mustFixCount > 0 && hasScopedMustFix)) {
        add("review-rework", "findings", "verdict=rework 必须有至少一条 must-fix finding 且每条显式 scope（技术返工目标 = must-fix 范围的并集，不用文字暗示全组）")
      }
      if (verdict.outcome === "accept" && mustFixCount > 0) {
        add("review-accept", "findings", "verdict=accept 是纯通过结论，不得携带 must-fix finding（非阻塞建议用 disposition=context）")
      }
    }
  } else if (dispatch&&verdict !== undefined) {
    add("review-verdict", "verdict", "verdict 只能由 Expert 填写；Challenger 请用 findings + recommendation")
  }
  // Challenger 纯 accept 不得携带 must-fix；rework 必须有显式 scope 的 must-fix（§5）。
  if (dispatch?.detail.role === "challenger") {
    if (recommendation === "rework" && !(mustFixCount > 0 && hasScopedMustFix)) {
      add("review-rework", "findings", 'recommendation=rework 必须有至少一条 must-fix finding 且每条显式 scope（返工目标 = must-fix 范围并集；整组 {"kind":"all-covered"} 或点名 {"kind":"packages","ids":[...]}）')
    }
    if (recommendation === "accept" && mustFixCount > 0) {
      add("review-accept", "findings", "recommendation=accept 是纯通过结论，不得携带 must-fix finding（非阻塞建议用 disposition=context）")
    }
  }

  return {summary,recommendation,findings:findingsOk?findings.filter(f=>f&&typeof f==='object'&&!Array.isArray(f)):[],verdict}
}

// 不适用的规范载荷不携带私有 changeRef；显隐固定结论归一，保留显式空数组与缺省区别。
export function validateScopeEvidence(value,dispatch,{collector,owner=false,checks=[]}={}){
  if(value===undefined)return {rows:[],normalized:undefined}
  if(!Array.isArray(value)){collector.add('check-scope-evidence','checkScopeEvidence','逐项证据须是数组 [{item,basis}]。');return {rows:[],normalized:[]}}
  const options=dispatch?.detail.checkScopeOptions??[],ids=new Set(),rows=[],normalized=[]
  for(const [i,row] of value.entries()){const at='checkScopeEvidence['+i+']';if(!row||typeof row!=='object'||Array.isArray(row)){collector.add('check-scope-evidence',at,'证据须为对象。');continue}
    let valid=true;const bad=(slot,msg)=>{valid=false;collector.add('check-scope-evidence',at+slot,msg)}
    if(Object.keys(row).some(k=>!['item','conclusion','basis'].includes(k)))bad('','不接受未知证据字段。')
    if(!Number.isSafeInteger(row.item)||row.item<1||dispatch&&row.item>options.length||ids.has(row.item))bad('.item','须点名本派单唯一有效项号。')
    if(Object.hasOwn(row,'conclusion')&&row.conclusion!=='not-applicable')bad('.conclusion','固定结论只能为 not-applicable（可省）。')
    if(typeof row.basis!=='string'||!row.basis.trim())bad('.basis','具体依据须非空。')
    const option=options[row.item-1];if(owner&&option&&!checks.some(c=>checkIdentity(c)===checkRefIdentity(option.failureRef)&&c.result==='not-run'))bad('.item','Owner 同项须同时报告 not-run。')
    if(Number.isSafeInteger(row.item))ids.add(row.item);if(valid){normalized.push({item:row.item,conclusion:'not-applicable',basis:row.basis});if(option)rows.push({...option,conclusion:'not-applicable',basis:row.basis})}
  }return {rows,normalized}
}

// 在读候选字节前核物理归属；每个不安全项单列，其他项仍可独立核验。
export async function safeDeliveryPaths(projectRoot,paths,others,collector,pkg){
  const blocked=new Set(),known=[],unknown=[]
  for(const d of others){try{known.push({...d,identity:await inspectWritableIdentity(projectRoot,d.path)})}catch(error){unknown.push(d.path);collector.add('delivery-scope',d.path,'现有材料或写界不可核验：'+d.path);}}
  for(const p of paths){try{const identity=await inspectWritableIdentity(projectRoot,p);for(const d of known)if((d.owner!==pkg||d.candidate)&&writableIdentityOverlap(identity,d.identity)){collector.add('delivery-scope',p,'路径与其他登记路径或包写界指向同一实际对象：'+d.path,{code:'AUTH_PATH_ALIAS'});blocked.add(p);if(d.candidate)blocked.add(d.path)}known.push({owner:pkg,path:p,identity,candidate:true})}catch(error){blocked.add(p);collector.from(error,'delivery-file',p)}}
  // 未核旁包物理地址可能别名任一候选；仍核元数据及独立槽，但不读取无法排除的内容。
  if(unknown.length)return []
  return paths.filter(p=>!blocked.has(p))
}