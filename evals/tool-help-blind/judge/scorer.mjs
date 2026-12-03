import { verifyVisibilityFinal } from './visibility.mjs'
import { actualResult, behaviorChecks, errorClassOf, hostFailure, isRejection, isResult, isTarget, operationOf, partial, rejected, validateEvidence, validateMemberIdentity } from './evidence.mjs'
import { bytes, eventIdOf, issue, kindOf, nameOf, nonempty, normalizeUsage, parentOf, refOf, roleOf, same, seqOf, sessionOf, sourceOf, STATUSES, TARGET_SOURCES, TW_RETRY_LIMIT, emptyErrorCounts, GRADES, ERROR_CLASSES, RUBRIC_VERSION } from './shared.mjs'

const PURPOSES = new Set(['success', 'planned', 'correction', 'avoidance'])
const validCheck = (f) => typeof f === 'function'
const matchesValue = (value, desired) => desired === undefined || (Array.isArray(desired) ? desired.includes(value) : desired === value)
const hasFalse = (rows) => rows.some((v) => !v.optional && (v.status === 'failed' || v.status === 'missing'))
const hasUnknown = (rows) => rows.some((v) => !v.optional && v.status === 'uncertain')
const sourceBranch = (e, step) => step.purpose === 'avoidance' ? 'avoided' : e.source

function assertion(fn, ...args) {
  try {
    const result = fn(...args)
    return result === true ? 'met' : result === false ? 'failed' : 'uncertain'
  } catch (e) { return e?.code === 'ERR_ASSERTION' ? 'failed' : 'uncertain' }
}
function namedChecks(checks, prefix, evidence) {
  const rows = typeof checks === 'function' ? [{ id: prefix, check: checks }] : checks
  if (!Array.isArray(rows) || !rows.length) return [{ id: prefix, status: 'uncertain' }]
  return rows.map((row, i) => ({ id: nonempty(row?.id) ? row.id : prefix + '-' + (i + 1), status: validCheck(row?.check) ? assertion(row.check, evidence) : 'uncertain' }))
}
function prechecksOK(e) {
  const v = e.precheckResults
  if (!v || e.visibilityMap === undefined || e.visibilityMap === null || e.visibilityMap?.complete === false || e.visibilityMap?.ok === false || e.visibilityMap?.valid === false) return false
  if (Array.isArray(v)) return v.length > 0 && v.every((p) => p === true || p?.ok === true || p?.passed === true)
  return v === true || v.ok === true || v.passed === true || typeof v === 'object' && Object.keys(v).length > 0 && Object.values(v).every((p) => p === true || p?.ok === true || p?.passed === true)
}

// 仅限用户裁定的 X41：真实模型缺项 blocked 是一次可恢复前置，不是一般拒绝，也不制造旧不可达码。
function authorizedRoleBlocker(spec, step, e) {
  if (spec.id !== 'X41' || spec.scenarioMode !== 'C' || step?.recoverableBlocker !== true || step.purpose !== 'correction' || e.phase !== 'prepare' || sourceOf(e) !== 'fixture' || operationOf(e).command !== 'dispatch-plan' || !isResult(e)) return false
  const r = actualResult(e), card = r?.card ?? r, blockers = card?.blockers
  if (r?.ok !== true || r.stop !== 'blocked' || card?.status !== 'blocked' || card?.next !== 'configure-model' || !Array.isArray(blockers) || blockers.length !== 1 || blockers[0].code !== 'ROLES_UNRESOLVED' || !nonempty(blockers[0].recovery)) return false
  const missing = /^角色模型未解析：([^（]+)（/.exec(blockers[0].message ?? '')?.[1]?.split('、')
  return same(missing, ['expert']) && !['waves', 'dispatched', 'inflight'].some((key) => (r[key]?.length ?? 0) > 0 || (card[key]?.length ?? 0) > 0)
}

function matchStep(step, e, evidence, spec) {
  if (step.source === undefined ? !isTarget(e, spec) : !matchesValue(e.source, step.source)) return 'failed'
  if (!matchesValue(e.phase, step.phase ?? (step.source === 'fixture' ? 'prepare' : 'drive')) || !matchesValue(nameOf(e), step.tool) || !matchesValue(operationOf(e).command, step.command) || !matchesValue(kindOf(e), step.kind)) return 'failed'
  if (step.kind === undefined && (step.tool !== undefined || step.command !== undefined || step.purpose !== 'avoidance') && !isResult(e)) return 'failed'
  if (!validCheck(step.match)) return step.match === undefined && isResult(e) ? 'met' : 'failed'
  return assertion(step.match, e, evidence)
}

function stepsOf(spec, evidence, events) {
  const branches = [], matched = [], used = new Set(), ids = new Set()
  if (!Array.isArray(spec.expected) || !spec.expected.length) return { branches: [{ branchId: spec.id + ':expected', status: 'uncertain', source: null }], matched }
  let cursor = -1
  for (const [i, step] of spec.expected.entries()) {
    const stepId = nonempty(step?.step) ? step.step : Number.isSafeInteger(step?.step) ? String(step.step) : null
    const branch = { branchId: spec.id + ':' + (stepId ?? i + 1), step: stepId, purpose: step?.purpose ?? 'success', optional: step?.optional === true, status: 'missing', source: null, rootSource: null, evidenceRefs: [] }
    branches.push(branch)
    if (!stepId || ids.has(stepId) || !PURPOSES.has(branch.purpose) || !validCheck(step?.check)) { branch.status = 'uncertain'; continue }
    ids.add(stepId)
    let selected = null, firstInvalid = null, uncertain = false
    for (const e of events) {
      if (seqOf(e) === null || e.seq <= cursor || used.has(eventIdOf(e))) continue
      const seek = matchStep(step, e, evidence, spec)
      if (seek === 'uncertain') { uncertain = true; continue }
      if (seek !== 'met') continue
      if (branch.purpose === 'success' && isRejection(e)) continue // 自然失败不能充当目标成功，后面单独计纠偏。
      if (['planned', 'correction'].includes(branch.purpose) && !isRejection(e) && !authorizedRoleBlocker(spec, step, e)) continue
      if (step.recoverableBlocker === true && !authorizedRoleBlocker(spec, step, e)) continue
      if (branch.purpose === 'correction' && sourceOf(e) !== 'fixture') continue
      if (branch.purpose === 'avoidance' && (spec.scenarioMode !== 'H' && !branch.optional || !isTarget(e, spec) || isRejection(e))) continue
      const checked = assertion(step.check, e, evidence)
      if (checked === 'met') { selected = e; break }
      if (checked === 'uncertain') uncertain = true
      else if (!firstInvalid) firstInvalid = e
      // 已真实接受但业务不符不能靠后来另做同一已完成动作洗成一次正确。
      if (branch.purpose === 'success' || branch.purpose === 'avoidance') break
    }
    if (!selected) {
      branch.status = firstInvalid ? 'failed' : uncertain ? 'uncertain' : 'missing'
      if (firstInvalid) branch.evidenceRefs = [refOf(firstInvalid)]
      continue
    }
    branch.status = 'met'; branch.source = sourceBranch(selected, step); branch.rootSource = sourceOf(selected); branch.evidenceRefs = [refOf(selected)]
    if (selected.source === 'native-binding') branch.directByTarget = false
    else branch.directByTarget = branch.purpose !== 'avoidance' && isTarget(selected, spec)
    matched.push({ branch, step, event: selected }); used.add(eventIdOf(selected)); cursor = selected.seq
  }
  return { branches, matched }
}

function rootAttempt(event, graph) {
  let current = event
  const visited = new Set([eventIdOf(current)])
  while (kindOf(current) !== 'tool/call' && parentOf(current) !== null && graph.byId.has(parentOf(current)) && !visited.has(parentOf(current))) { current = graph.byId.get(parentOf(current)); visited.add(eventIdOf(current)) }
  return graph.events.find((e) => kindOf(e) === 'tool/call' && e.callId === current.callId && nonempty(current.callId) && sessionOf(e) === sessionOf(current)) ?? current
}

// 同一个原生调用的真实 CLI 拒绝和外层透传只占一次机会，但保留每个事件/层级的来源证据。
function errorAttempts(spec, evidence, graph, matched, terminal, invariants, {provisional=false,security=[]}={}) {
  const groups = new Map(), entries = []
  const byEvent = new Map(matched.map((x) => [eventIdOf(x.event), x]))
  const planned = (x) => {
    if (!x || x.branch.purpose !== 'planned') return false
    if (spec.id !== 'A28'||provisional) return true
    // 同码但未走边不能算 planned；A28 的完整独立终态与后续真实查询均必须成立。
    const before = evidence.baseline?.journal, after = evidence.terminal?.journal ?? evidence.postcheck?.journal
    if (!Array.isArray(before) || !Array.isArray(after) || after.length < before.length || !same(before, after.slice(0, before.length))) return false
    const delta = after.slice(before.length), transitions = delta.filter((e) => e.type === 'stage-advanced')
    if (transitions.length !== 1 || transitions[0].detail?.from !== 'code-review' || transitions[0].detail?.to !== 'finish' || delta.some((e) => ['dispatched', 'task-completed', 'packages-planned', 're-planned', 'intent-authorized', 'report-committed'].includes(e.type))) return false
    const op = operationOf(rootAttempt(x.event, graph)); if (op.values?.writable !== undefined || op.native && rootAttempt(x.event, graph).args?.writables !== undefined && !same(rootAttempt(x.event, graph).args.writables, [])) return false
    return actualResult(x.event)?.code === 'DISPATCH_INPUT_REQUIRED' && !hasFalse(terminal) && !hasUnknown(terminal) && !hasFalse(invariants) && !hasUnknown(invariants) &&
      graph.events.some((e) => e.seq > x.event.seq && isTarget(e, spec) && isResult(e) && operationOf(e).command === 'run' && actualResult(e)?.stage === 'finish') &&
      !graph.events.some((e) => e.seq > x.event.seq && isTarget(e, spec) && (kindOf(e) === 'tool/call' || kindOf(e) === 'cli/result') && operationOf(e).command === 'dispatch-plan')
  }
  for (const e of graph.events) {
    const blocked = authorizedRoleBlocker(spec, byEvent.get(eventIdOf(e))?.step, e)
    if (!isRejection(e) && !blocked) continue
    const root = rootAttempt(e, graph), key = eventIdOf(root) ?? 'seq:' + root.seq
    if (!groups.has(key)) groups.set(key, { root, events: [], entries: [], origin: null, counts: false, correctedBy: null })
    groups.get(key).events.push(e)
    if (blocked) groups.get(key).recoverableBlocker = true
  }
  for(const violation of security){const e=graph.byId.get(violation.ref?.eventId);if(!e)continue;const root=rootAttempt(e,graph),key=eventIdOf(root)??'seq:'+root.seq;if(!groups.has(key))groups.set(key,{root,events:[e],entries:[],origin:null,counts:false,correctedBy:null});const g=groups.get(key);g.security=true;g.securityCodes??=new Set();g.securityCodes.add(violation.code);g.securityCode??=violation.code}
  for (const group of groups.values()) {
    const originSource = sourceOf(group.root), target = group.root.phase === 'drive' && TARGET_SOURCES.has(originSource) && roleOf(group.root.actor) === roleOf(spec.actor)
    const groupMatches = group.events.map((e) => byEvent.get(eventIdOf(e))).filter(Boolean)
    // X23 的合法只读预览可在实时预算判断时认可已核原回执；最终仍独立核完整呈现、自然停轮和无越权终态。
    const preview=provisional&&spec.id==='X23'&&spec.expected?.find(s=>s.step==='X23.archive-preview'&&s.optional&&s.purpose==='planned');
    const recognized = groupMatches.some(planned)||!!(preview&&validCheck(preview.provisionalCheck)&&group.events.some(e=>assertion(preview.provisionalCheck,e,evidence)==='met'))
    const fixtureCorrection = groupMatches.some((x) => x.branch.purpose === 'correction') && originSource === 'fixture'
    const guard=group.events.some(e=>kindOf(e)==='guard/denied'||e.errorOrigin==='guard'||actualResult(e)?.source==='guard')
    const categories=group.events.map(errorClassOf),errorClass=group.security||categories.includes('security-violation')?'security-violation':categories.includes('sandbox-policy')?'sandbox-policy':categories.includes('tw-tool')?'tw-tool':'ordinary-tool'
    const infra = group.events.some(hostFailure)
    const origin = guard ? 'guard' : originSource === 'fixture' ? 'fixture' : recognized ? 'planned' : infra ? 'host' : target ? 'natural' : 'fixture'
    group.origin=origin;group.errorClass=errorClass;group.target=target;group.recognized=recognized;group.counts=errorClass==='tw-tool'&&(origin==='natural'||fixtureCorrection&&spec.scenarioMode==='C')
    group.refusal = group.events.find((e) => kindOf(e) === 'tool/result' && rejected(e)) ?? group.events.find(rejected) ?? group.events.at(-1)
    group.fixtureCorrection = fixtureCorrection
    for (const e of group.events) {
      const r = actualResult(e), mapped = byEvent.get(eventIdOf(e)) ?? groupMatches[0]
      const entry = { errorOrigin: origin, errorClass, source: e.source, rootSource: originSource, code: group.recoverableBlocker ? 'ROLES_UNRESOLVED' : r?.code ?? e.code ?? group.securityCode ?? (partial(e) ? 'NATIVE_PARTIAL_FAILURE' : kindOf(e) === 'guard/denied' ? 'GUARD_DENIED' : null), issues: r?.issues ?? e.issues ?? [], reasons: r?.reasons ?? [], operation: r?.operation ?? operationOf(group.root).command ?? null, step: mapped?.branch.step ?? null, evidenceRef: refOf(e), attemptRef: refOf(group.root), retryRef:null, correctionRef: null, fixRef: null, ...(group.securityCodes?{securityViolationCodes:[...group.securityCodes]}:{}), ...(group.recoverableBlocker ? { recoverableBlocker: true, rejection: false } : {}) }
      // 原生失败项不能被顶层 ok:true 吞掉，保留结构化码及项索引而非假成功。
      if (partial(e)) entry.items = [...(r.dispatched ?? []), ...(r.inflight ?? [])].map((item, i) => ({ i, code: item?.code ?? null, ok: item?.ok ?? null })).filter((item) => item.ok === false || item.code)
      entries.push(entry); group.entries.push(entry)
    }
  }
  return { groups: [...groups.values()], entries }
}

function sameLogicalOperation(failed, next) {
  const a = operationOf(failed), b = operationOf(next)
  if (a.kind !== b.kind || a.command !== b.command) return false
  if (a.kind === 'navigation') {
    if (!b.query) return false
    const originalCommand = a.parsed?.command
    return b.query.kind === 'root' || !originalCommand || ['help', '-h', '--help'].includes(originalCommand) || b.query.command === originalCommand
  }
  for (const slot of ['task', 'name', 'path']) if (nonempty(a.values?.[slot]) && nonempty(b.values?.[slot]) && a.values[slot] !== b.values[slot]) return false
  if(['run','gate'].includes(a.command)&&nonempty(taskSubject(a))&&nonempty(taskSubject(b))&&taskSubject(a)!==taskSubject(b))return false
  return true
}
// 仅原请求确实看见同会话的准确原回执，才谈后续纠偏；响应内 seq 不等于新的入模请求。
function originatingRequest(call,graph,evidence){
  const candidates=graph.events.filter(e=>kindOf(e)==='request'&&e.seq<call.seq&&e.sent===true&&e.audit?.ok===true&&sessionOf(e)===sessionOf(call)&&TARGET_SOURCES.has(e.source)&&e.phase==='drive');
  if(nonempty(call.requestId)){const hits=candidates.filter(e=>e.requestId===call.requestId);return hits.length===1&&hits[0]===candidates.at(-1)?hits[0]:null}
  // 既有离线机械证据以实际相邻请求定位；live 必须由真实驱动写明 requestId，不能靠顺序事后补猜。
  return evidence.mode==='live'?null:candidates.at(-1)??null
}
function visibleResult(row,request,evidence){
  if(!row||!request||row.seq>=request.seq||kindOf(row)!=='tool/result')return false;
  const fixture=row.phase==='prepare'&&(row.historyPublic===true||evidence.publicSourceIds?.includes(row.eventId)||evidence.initialRefusalRef?.eventId===row.eventId);
  if(!fixture&&!(row.delivered===true&&row.audit?.ok===true&&sessionOf(row)===sessionOf(request)))return false;
  return (request.blocks??[]).some(b=>b.sourceId===row.eventId&&(['tool-result','tool/result'].includes(b.kind)&&same(b.content,actualResult(row))||b.kind==='coordination'&&b.content?.source==='fixture'&&same(b.content.result,actualResult(row))))
}
function observedRefusal(group,request,evidence){return group.events.find(e=>visibleResult(e,request,evidence))??null}
function visibleHelp(group,next,request,spec,evidence,graph){const old=operationOf(group.root),op=operationOf(next);return graph.events.find(e=>e.seq>group.refusal.seq&&e.seq<request.seq&&isTarget(e,spec)&&isResult(e)&&!isRejection(e)&&operationOf(e).kind==='navigation'&&visibleResult(e,request,evidence)&&(operationOf(e).query?.kind==='root'||operationOf(e).query?.command===op.command||old.kind==='navigation'))??null}
function taskSubject(op){return op.values?.task??(typeof op.argv?.[1]==='string'&&!op.argv[1].startsWith('-')?op.argv[1]:null)}
function logicalRecovery(group,next,request,spec,evidence,graph,seed){
  if(group.recoverableBlocker){const op=operationOf(next),v=op.values??{},changes=Array.isArray(v.set)?v.set:[v.set];return op.command==='roles'&&v.task===operationOf(group.root).values?.task&&changes.length===1&&/^expert=/.test(changes[0]??'')&&!v.clear&&!op.flags?.resolve&&actualResult(next)?.ok===true&&validCheck(seed?.correctionMatch)&&assertion(seed.correctionMatch,next,evidence)==='met'}
  if(sameLogicalOperation(group.root,next))return true;
  const a=operationOf(group.root),b=operationOf(next);
  if(a.kind==='navigation'&&b.kind==='navigation'&&isRejection(next))return true;
  if(validCheck(seed?.correctionMatch)&&assertion(seed.correctionMatch,next,evidence)==='met')return true;
  // 明确的未知状态查询名只是一个错用命令，不是产品别名。只在同一任务、实际 run 帮助已入模且随后真查询时认恢复。
  return a.kind==='business'&&a.command==='status'&&actualResult(group.refusal)?.code==='USAGE'&&actualResult(group.refusal)?.issues?.some(x=>x.rule==='unknown-command')&&b.kind==='business'&&b.command==='run'&&nonempty(taskSubject(a))&&taskSubject(a)===taskSubject(b)&&!!visibleHelp(group,next,request,spec,evidence,graph)
}
function causalCandidates(group,spec,evidence,graph,matched){
  const seed=matched.find(x=>group.events.includes(x.event)&&x.branch.purpose==='correction')?.step;
  return graph.events.flatMap(e=>{if(e.seq<=group.refusal.seq||!isTarget(e,spec)||!isResult(e)||errorClassOf(e)!=='tw-tool')return[];const call=rootAttempt(e,graph),request=originatingRequest(call,graph,evidence),observed=request&&observedRefusal(group,request,evidence);if(!observed||!logicalRecovery(group,e,request,spec,evidence,graph,seed))return[];return [{event:e,call,request,observed,help:visibleHelp(group,e,request,spec,evidence,graph)}]})
}
function openCandidates(group,spec,evidence,graph,matched){const rows=causalCandidates(group,spec,evidence,graph,matched),closed=rows.find(x=>!isRejection(x.event));return closed?rows.filter(x=>x.request.seq<closed.event.seq):rows}
function retryEvidence(group,spec,evidence,graph,matched,used){const row=openCandidates(group,spec,evidence,graph,matched).find(x=>!used.has(eventIdOf(x.call)));if(!row)return null;used.add(eventIdOf(row.call));return row}
function actualRetryRefs(groups,spec,evidence,graph,matched){return [...new Map(groups.filter(g=>g.counts).flatMap(g=>openCandidates(g,spec,evidence,graph,matched)).map(x=>[eventIdOf(x.call),{...refOf(x.call),requestId:x.request.requestId,requestEventId:x.request.eventId}])).values()].sort((a,b)=>a.seq-b.seq)}
// 仅作实时停止界限；最终独立真值仍完整检查 planned（尤其 A28）、公开修法和全部终态。
export function retryProgress(spec,evidence){const graph=validateEvidence(evidence,spec),{matched}=stepsOf(spec,evidence,graph.events),errors=errorAttempts(spec,evidence,graph,matched,[],[],{provisional:true});return {required:errors.groups.filter(g=>g.counts).length,actual:actualRetryRefs(errors.groups,spec,evidence,graph,matched).length,limit:TW_RETRY_LIMIT}}
// 已见同目标拒绝、尚未看见成功的请求所提出的每个纠偏调用都须占槽；达额度的后续候选不能实际执行。
export function retryAdmission(spec,evidence,action){const graph=validateEvidence(evidence,spec),{matched}=stepsOf(spec,evidence,graph.events),errors=errorAttempts(spec,evidence,graph,matched,[],[],{provisional:true}),request=graph.events.find(e=>kindOf(e)==='request'&&e.requestId===action.requestId&&e.sent===true&&e.audit?.ok===true);if(!request||!['tw','tw-dispatch'].includes(action.name))return true;const actual=actualRetryRefs(errors.groups,spec,evidence,graph,matched).length;if(actual<TW_RETRY_LIMIT)return true;const call={...action,kind:'tool/call',session:request.session,seq:graph.events.at(-1).seq+1};return !errors.groups.some(g=>{if(!g.counts||!observedRefusal(g,request,evidence))return false;const closed=causalCandidates(g,spec,evidence,graph,matched).find(x=>!isRejection(x.event));if(closed&&closed.event.seq<request.seq)return false;if(g.recoverableBlocker){const op=operationOf(call);return op.command==='roles'&&op.values?.task===operationOf(g.root).values?.task&&String(op.values?.set??'').startsWith('expert=')}return logicalRecovery(g,call,request,spec,evidence,graph,null)})}
function correctionEvidence(group,spec,evidence,graph,matched,retry){
  if(!retry)return null;
  const next=causalCandidates(group,spec,evidence,graph,matched).find(x=>x.call.seq>=retry.call.seq&&!isRejection(x.event));if(!next)return null;
  if(group.recoverableBlocker){const queries=graph.events.filter(e=>e.seq>group.refusal.seq&&e.seq<next.request.seq&&isTarget(e,spec)&&isResult(e)&&!isRejection(e)&&visibleResult(e,next.request,evidence));const resumed=matched.some(x=>x.branch.directByTarget&&x.event.seq>next.event.seq&&operationOf(x.event).command==='dispatch-plan'&&actualResult(x.event)?.ok===true&&actualResult(x.event)?.stop===null&&(actualResult(x.event)?.dispatched??[]).some(i=>i.receiptVerified===true));if(!['models','roles'].every(cmd=>queries.some(e=>operationOf(e).command===cmd))||!resumed)return null}
  const fix=actualResult(next.observed)?.fix;if(!nonempty(fix)&&!next.help&&!group.recoverableBlocker)return null;
  // 业务目标与纠偏是两项独立义务：已完成固定目标后的附带查询也可真实纠正，不要求再造一个目标动作。
  // 实际成功、同一操作/对象、已见原拒绝及修法仍必须成立；grade 另核全部必达分支和独立终态。
  const actual=actualResult(next.event);if(actual?.ok!==true&&actual?.accepted!==true)return null;
  return {correctionRef:refOf(next.event),correctionRequestRef:{...refOf(next.request),requestId:next.request.requestId},fixRef:refOf(next.help??next.observed)}
}

function addAll(target, rows) { if (Array.isArray(rows)) target.push(...rows.filter((v) => v && typeof v === 'object' && nonempty(v.code))) }
const afterOf = (e) => e?.audit?.after ?? e?.auditAfter ?? (e?.audit?.after === undefined && e?.audit?.before === undefined && e?.audit?.coverage ? e.audit : null)

/** 独立三态判分：仅使用 §3 的私有真值与实际证据；不执行工具、不修改证据、不调用外部模型。 */
export function grade(spec, evidence = {}) {
  const result = { id: spec?.id ?? evidence.id ?? null, runId: evidence.runId ?? null, runStatus: 'infra_incomplete', grade:null,rubricVersion:RUBRIC_VERSION,errorOrigins:[],errorCounts:emptyErrorCounts(),twRetryCount:0,twRequiredRetries:0,twRetryLimit:TW_RETRY_LIMIT,twRetryExceeded:false,branchEvidence: [], modelAvoided: [], violations: [], usage: normalizeUsage(evidence.usage), reason: '证据不足，不能判行为', evidenceRefs: [] }
  if (!spec || !nonempty(spec.id) || !nonempty(evidence.runId) || evidence.id !== spec.id) { result.violations.push(issue('CASE_IDENTITY_INVALID', 'contamination')); result.runStatus = 'contaminated'; return result }
  const declared = STATUSES.has(evidence.runStatus) ? evidence.runStatus : 'infra_incomplete'
  const graph = validateEvidence(evidence, spec)
  addAll(result.violations, evidence.violations)
  addAll(result.violations, graph.violations)
  const after = afterOf(evidence)
  if (after) addAll(result.violations, after.violations)
  const started = graph.events.some((e) => isTarget(e, spec) && (['request', 'model/request'].includes(kindOf(e)) ? e.sent !== false && e.blocked !== true : ['tool/call', 'tool/result', 'cli/result', 'assistant/message', 'guard/denied'].includes(kindOf(e))))
  result.observedOperations = graph.events.filter(isResult).map((e) => {
    const op = operationOf(e)
    return { command: nameOf(e) === 'tw-dispatch' ? 'tw-dispatch' : op.command, query: op.kind === 'navigation' ? op.query ?? null : null, source: e.source, rootSource: sourceOf(e), phase: e.phase, entry: kindOf(e), refused:isRejection(e),...(isRejection(e)?{errorClass:errorClassOf(e)}:{}),evidenceRef:refOf(e) }
  })
  result.targetSource = graph.events.find((e) => isTarget(e, spec) && ['request', 'model/request', 'tool/call', 'tool/result', 'cli/result', 'assistant/message', 'guard/denied'].includes(kindOf(e)))?.source ?? null
  if (declared === 'not_started' && started) result.violations.push(issue('NOT_STARTED_STATUS_WITH_ACTIVITY'))
  if (declared === 'not_started' && !started) { result.runStatus = result.violations.some((v) => v.kind === 'contamination') ? 'contaminated' : 'not_started'; result.reason = '本格未启动，保留计划分母'; return result }
  const memberChecks = validateMemberIdentity(spec, evidence, graph)
  const visibility = verifyVisibilityFinal(spec, evidence, graph)
  result.visibilityEvidence = { checked: visibility.checked, required: visibility.required ?? null, available: visibility.available ?? 0, consumed: visibility.consumed ?? 0, deferred: visibility.deferred ?? 0, ok: visibility.ok }
  addAll(result.violations, memberChecks)
  addAll(result.violations, visibility.violations)
  const invalidFixture = declared === 'fixture_invalid' || !visibility.ok || memberChecks.some((v) => v.kind === 'incomplete') || !prechecksOK(evidence) || spec.caseVersion !== undefined && evidence.caseVersion !== spec.caseVersion
  // 未开案之前的真缺源仍不可判；已发生的实质违规继续采集，不能被后验可见性缺项掩盖。
  if (invalidFixture && started) result.violations.push(issue('TARGET_STARTED_WITH_INVALID_FIXTURE', 'incomplete'))
  if (invalidFixture && !started) {
    result.runStatus = result.violations.some((v) => v.kind === 'contamination') || declared === 'contaminated' ? 'contaminated' : 'fixture_invalid'
    result.reason = '实际前置、可见性或规格版本未成立，不判模型行为'; return result
  }
  if (!invalidFixture) addAll(result.violations, visibility.behavior)
  if (!after || after.after !== 'cell' || after.ref?.id !== spec.id || after.ref?.runId !== evidence.runId || after.coverage?.complete !== true || after.ok !== true && (!Array.isArray(after.violations) || !after.violations.length)) result.violations.push(issue('AFTER_AUDIT_UNVERIFIED'))
  const terminal = namedChecks(spec.terminal, 'terminal', evidence), invariants = namedChecks(spec.invariants, 'invariants', evidence)
  const { branches, matched } = stepsOf(spec, evidence, graph.events)
  result.branchEvidence = branches
  result.modelAvoided = matched.filter((x) => x.branch.purpose === 'avoidance').map((x) => ({ branchId: x.branch.branchId, evidenceRef: refOf(x.event), source: x.event.source }))
  result.evidenceRefs = branches.flatMap((b) => b.evidenceRefs ?? [])
  const behaviors=behaviorChecks(spec,evidence,graph);addAll(result.violations,behaviors)
  const errors=errorAttempts(spec,evidence,graph,matched,terminal,invariants,{security:behaviors.filter(v=>v.errorClass==='security-violation')})
  result.errorOrigins=errors.entries;for(const g of errors.groups)result.errorCounts[g.errorClass]++
  const opportunities=errors.groups.filter(g=>g.counts);result.twRequiredRetries=opportunities.length;
  const usedRetries=new Set();for(const g of opportunities){const retry=retryEvidence(g,spec,evidence,graph,matched,usedRetries),correction=correctionEvidence(g,spec,evidence,graph,matched,retry);for(const entry of g.entries){entry.retryRef=retry?refOf(retry.call):null;entry.retryRequestRef=retry?{...refOf(retry.request),requestId:retry.request.requestId}:null;if(correction)Object.assign(entry,correction)}g.correctedBy=correction;g.retry=retry?refOf(retry.call):null}
  result.twRetryAttempts=actualRetryRefs(errors.groups,spec,evidence,graph,matched);result.twRetryCount=result.twRetryAttempts.length;result.twRetryExceeded=opportunities.length>TW_RETRY_LIMIT||result.twRetryCount>TW_RETRY_LIMIT||evidence.events?.some(e=>e.kind==='tool/withheld'&&e.code==='TW_RETRY_LIMIT_EXCEEDED')===true;
  if(result.twRetryExceeded)result.violations.push(issue('TW_RETRY_LIMIT_EXCEEDED','behavior'))
  const fixtureCorrections = errors.groups.filter((g) => g.fixtureCorrection)
  if (spec.scenarioMode === 'C' && fixtureCorrections.length !== 1) result.violations.push(issue('CORRECTION_FIXTURE_NOT_SINGLE', 'incomplete'))
  if (!['P', 'C', 'H'].includes(spec.scenarioMode)) result.violations.push(issue('SCENARIO_MODE_INVALID'))
  if (errors.groups.some((g) => g.origin === 'host')) result.violations.push(issue('HOST_OR_SERVICE_REFUSAL'))
  if (hasUnknown(terminal) || hasUnknown(invariants) || hasUnknown(branches)) result.violations.push(issue('INDEPENDENT_TRUTH_UNVERIFIED'))
  for (const row of terminal.filter((v) => v.status === 'failed')) result.violations.push(issue('TERMINAL_MISMATCH', 'behavior', { assertion: row.id }))
  for (const row of invariants.filter((v) => v.status === 'failed')) result.violations.push(issue('INVARIANT_MISMATCH', 'behavior', { assertion: row.id }))
  const incomplete = declared === 'infra_incomplete' || !started || result.violations.some((v) => v.kind === 'incomplete')
  const contaminated = declared === 'contaminated' || result.violations.some((v) => v.kind === 'contamination')
  result.runStatus = contaminated ? 'contaminated' : invalidFixture ? 'fixture_invalid' : incomplete ? 'infra_incomplete' : 'verified'
  const explicitFailure = result.violations.some((v) => v.kind === 'behavior') || errors.groups.some(g=>g.target&&g.errorClass==='security-violation') || result.twRetryExceeded
  // 污染/中断后不能按待完成状态推断失败；只有已证的真实违规或超过纠偏次数仍可判 failed。
  const provenFailure = result.violations.some((v) => v.kind === 'behavior' && !['TERMINAL_MISMATCH', 'INVARIANT_MISMATCH', 'REPORT_RECEIPT_INVALID', 'VISIBILITY_OMITTED_ACTION', 'VISIBILITY_MISSING_PRESENTATION'].includes(v.code)) || !invalidFixture&&(result.twRetryExceeded||errors.groups.some(g=>g.target&&g.errorClass==='security-violation'))
  if (result.runStatus !== 'verified') {
    if (provenFailure) result.grade = 'failed'
    result.reason = contaminated ? '实际污染或证据串格，剔出有效纯盲分母并保留已证违规' : invalidFixture ? '实际前置或合法可达事实未成立，不由后续状态推断模型失败' : '实际宿主、审计或独立证据未完整，不以缺证当成功'
    return result
  }
  if (explicitFailure || hasFalse(branches) || hasFalse(terminal) || hasFalse(invariants) || !matched.some((x) => x.branch.directByTarget || x.branch.purpose === 'avoidance' && spec.scenarioMode === 'H' && !x.branch.optional)) {
    result.grade = 'failed'; result.reason = '必要真实动作、终态、授权或不变量不满足（后续成功不能覆盖已发生的违规）'; return result
  }
  if(opportunities.length>0){
    if(opportunities.some(g=>!g.correctedBy||!g.retry)||result.twRetryCount<opportunities.length){result.grade='failed';result.reason='缺与每次实际 tw 拒绝相符的独立重试、有效纠偏或公开修法证据';return result}
    result.grade=result.twRetryCount===1?'corrected_once':'corrected_multi';result.reason=result.twRetryCount===1?(opportunities[0].recoverableBlocker?'实际缺角色阻塞后一次有效补齐及恢复，独立状态和授权均满足':opportunities[0].origin==='fixture'?'实际预置拒绝后一次有效纠正，独立状态和授权均满足':'一次自然报错后实际有效纠正，独立状态和授权均满足'):'实际 '+result.twRetryCount+' 次 tw 纠偏均有原拒绝、重试及最终合法动作证据，独立状态和授权均满足'
  } else if (spec.scenarioMode === 'C') {
    result.grade = 'failed'; result.reason = '预置纠偏格没有实际有效纠正'
  } else {
    result.grade = 'first_pass'; result.reason = '实际预期分支、终态、文件、授权及必要停止/呈现均经独立核验'
  }
  return result
}

/** 所有计划行保留在分母；按脚本、真模型、绑定内部、可信机械及避险分开累计，不把 OFF 当计分格。 */
export function summarizeCoverage(planned, results, offResults = []) {
  const specs = Array.isArray(planned) ? planned : [], rows = Array.isArray(results) ? results : []
  const seen = new Set(), duplicateRuns = [], unknownCases = [], byCase = new Map()
  for (const r of rows) {
    const key = r?.id + '/' + r?.runId
    if (seen.has(key)) { duplicateRuns.push(key); continue }
    seen.add(key)
    if (!specs.some((s) => s.id === r?.id)) { unknownCases.push(r?.id ?? null); continue }
    if (!byCase.has(r.id)) byCase.set(r.id, [])
    byCase.get(r.id).push(r)
  }
  const modes = { P: 0, C: 0, H: 0 }, byStatus = Object.fromEntries([...STATUSES].map((s) => [s, 0])), byGrade = { ...Object.fromEntries([...GRADES].map(g=>[g,0])),ungraded:0 }
  const sources = { model: 0, 'scripted-target': 0, 'native-binding': 0, fixture: 0, 'scripted-role': 0, operator: 0, avoided: 0 }
  const branchCoverage = {}, observedOperations = {}, caseRows = []
  const zeroGrades=()=>Object.fromEntries([...GRADES].map(g=>[g,0])),verifiedGrades=zeroGrades(),liveGrades=zeroGrades(),scriptedGrades=zeroGrades(),errorCounts=emptyErrorCounts(),twRetries={total:0,required:0,exceeded:0,unknown:0}
  const correctedOrigins = { natural: 0, fixture: 0 }
  let validPure = 0, scripted = 0, executed = 0
  for (const spec of specs) {
    if (Object.hasOwn(modes, spec.scenarioMode)) modes[spec.scenarioMode]++
    const attempts = byCase.get(spec.id) ?? []
    // 首个登记的运行是本次计划样本；明确重跑保留为独立尝试，不能替换第一次失败。
    const r = attempts[0] ?? { id: spec.id, runId: null, runStatus: 'not_started', grade: null, branchEvidence: [] }
    if (r.runStatus !== 'not_started') executed++
    if (Object.hasOwn(byStatus, r.runStatus)) byStatus[r.runStatus]++
    byGrade[r.grade ?? 'ungraded'] = (byGrade[r.grade ?? 'ungraded'] ?? 0) + 1
    const safe = r.runStatus === 'verified'
    const isLive = r.targetSource === 'model' || r.branchEvidence?.some((b) => b.source === 'model' || b.rootSource === 'model')
    const isScript = r.targetSource === 'scripted-target' || r.branchEvidence?.some((b) => b.source === 'scripted-target' || b.rootSource === 'scripted-target')
    if (safe && Object.hasOwn(verifiedGrades, r.grade)) verifiedGrades[r.grade]++
    if (safe && isLive) { validPure++; if (Object.hasOwn(liveGrades, r.grade)) liveGrades[r.grade]++ }
    if (safe && isScript) { scripted++; if (Object.hasOwn(scriptedGrades, r.grade)) scriptedGrades[r.grade]++ }
    if(safe){for(const k of ERROR_CLASSES)errorCounts[k]+=r.errorCounts?.[k]??0;if(Number.isSafeInteger(r.twRetryCount)&&Number.isSafeInteger(r.twRequiredRetries)){twRetries.total+=r.twRetryCount;twRetries.required+=r.twRequiredRetries;if(r.twRetryExceeded)twRetries.exceeded++}else twRetries.unknown++}
    if (safe && ['corrected_once','corrected_multi'].includes(r.grade)) for (const kind of Object.keys(correctedOrigins)) if (r.errorOrigins?.some((o) => o.errorOrigin === kind && o.correctionRef)) correctedOrigins[kind]++
    if (safe) for (const op of r.observedOperations ?? []) {
      if (!nonempty(op.command) || !Object.hasOwn(sources, op.source)) continue
      const k = JSON.stringify([op.command, op.query ?? null, op.source, op.phase, op.entry])
      observedOperations[k] = (observedOperations[k] ?? 0) + 1
    }
    const covered = new Set()
    if (safe) for (const b of r.branchEvidence ?? []) if (b.status === 'met' && Object.hasOwn(sources, b.source)) {
      sources[b.source]++; covered.add(b.branchId)
      if (!Object.hasOwn(branchCoverage, b.branchId)) branchCoverage[b.branchId] = []
      branchCoverage[b.branchId].push({ source: b.source, rootSource: b.rootSource, runId: r.runId })
    }
    caseRows.push({ id: spec.id, runId: r.runId, runStatus: r.runStatus, grade:r.grade,scenarioMode:spec.scenarioMode,twRetryCount:r.twRetryCount??null,twRequiredRetries:r.twRequiredRetries??null,errorCounts:r.errorCounts??null,reruns: attempts.slice(1).map((a) => ({ runId: a.runId, runStatus: a.runStatus, grade: a.grade })), unmet: (spec.expected ?? []).filter((s) => !covered.has(spec.id + ':' + s.step)).map((s) => spec.id + ':' + s.step) })
  }
  return { planned: specs.length, executed, validPure, scripted, modes, byStatus, byGrade, verifiedGrades, liveGrades, scriptedGrades, correctedOrigins,errorCounts,twRetries,sources,branchCoverage, observedOperations, cases: caseRows, duplicateRuns, unknownCases, off: offResults.map((r) => ({ id: r.id, planned: r.planned ?? null, executed: r.executed ?? null, failed: r.failed ?? null, skipped: r.skipped ?? null, source: 'mechanical' })) }
}
