// §5.1：用例作者独立定义每个必要字段；判分端再核证明的实际同格来源、具体取值、送达与使用顺序。
import { digest, fingerprint, issue, kindOf, nameOf, nonempty, refOf, same, sessionOf, TARGET_SOURCES } from './shared.mjs'
import { operationOf } from './evidence.mjs'

const SOURCES = new Set(['initial-user', 'frozen-prompt', 'receipt', 'user-event', 'notification', 'terminal-receipt'])
function atPath(object, path) {
  if (!Array.isArray(path) || !path.length || path.some((k) => !(typeof k === 'string' && k.length || Number.isInteger(k) && k >= 0))) return undefined
  let value = object
  for (const key of path) {
    if (value === null || value === undefined || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
    value = value[key]
  }
  return value
}
const contentOf = (e) => e?.publicResult ?? e?.result ?? e?.text ?? e?.content
const isVisibleRequest = (e) => ['request', 'model/request'].includes(kindOf(e)) && e?.sent === true && e?.audit?.ok === true && Array.isArray(e.blocks)
function includesValue(field, wanted, hash) {
  try {
    if (field === undefined) return false
    if (fingerprint(field).sha256 === hash) return true
    return typeof field === 'string' && typeof wanted === 'string' && fingerprint(wanted).sha256 === hash && field.includes(wanted)
  } catch { return false }
}

const BEHAVIOR_MISSING = new Set(['omitted-action', 'missing-prerequisite', 'wrong-selection', 'missing-presentation'])
const isTargetAction = (e) => e?.phase === 'drive' && TARGET_SOURCES.has(e.source)
function matchesActivation(e, selector, evidence) {
  if (!selector || typeof selector !== 'object' || selector.kind && kindOf(e) !== selector.kind || e.phase !== 'drive') return false
  if (selector.kind === 'tool/result' && !isTargetAction(e)) return false
  if (selector.kind === 'user/message' && (e.source !== 'operator' || e.sent === false || e.audit?.ok !== true || e.audit?.authorized !== true)) return false
  if (selector.kind === 'member/notification' && e.notificationVerified !== true) return false
  if (selector.plannedEventId !== undefined && e.plannedEventId !== selector.plannedEventId) return false
  const op = operationOf(e), argv = op.argv ?? [], option = (key) => typeof key === 'string' && argv.includes(key.startsWith('--') ? key : '--' + key)
  if (selector.command !== undefined && op.command !== selector.command && nameOf(e) !== selector.command) return false
  if (selector.flag !== undefined && !option(selector.flag) || selector.flagAbsent !== undefined && option(selector.flagAbsent) || selector.ok === true && e.result?.ok !== true) return false
  // 合法触发必须命中实际解析的业务槽位及本格任务；错路径、错任务或缺任务都是行为问题。
  if (selector.values !== undefined && (!selector.values || typeof selector.values !== 'object' || Array.isArray(selector.values) || Object.entries(selector.values).some(([key, value]) => !Object.hasOwn(op.values ?? {}, key) || !same(op.values[key], value)))) return false
  if (selector.kind === 'tool/result' && nonempty(evidence.bindings?.T) && op.values?.task !== evidence.bindings.T) return false
  if (selector.subject !== undefined) {
    const { path, field, equals } = selector.subject ?? {}, rows = atPath(e.result, path)
    if (!Array.isArray(rows) || !nonempty(field) || !rows.some((v) => v && same(v[field], equals))) return false
  }
  return true
}

export function verifyVisibilityFinal(spec, evidence, graph) {
  // 非矩阵合成判分负对照可另附验证器；真实固定版本的 139 格不接受缺省可见性布尔声明。
  if (typeof spec.verifyVisibility !== 'function') return spec.caseVersion === 'blind-v1' ? { ok: false, violations: [issue('VISIBILITY_VERIFIER_REQUIRED')], checked: 0 } : { ok: true, violations: [], checked: 0 }
  let proof
  try { proof = spec.verifyVisibility(evidence, { phase: 'final' }) } catch { return { ok: false, violations: [issue('VISIBILITY_VERIFIER_FAILED')], checked: 0 } }
  const violations = [], add = (code, i) => violations.push(issue(code, 'incomplete', { visibilityIndex: i }))
  if (!proof || proof.ok !== true || !Array.isArray(proof.required) || !Array.isArray(proof.checks) || !Array.isArray(proof.missing) || proof.missing.length || new Set(proof.required).size !== proof.required.length || proof.required.some((s) => !nonempty(s))) add('VISIBILITY_NECESSARY_FACTS_MISSING', null)
  const required = Array.isArray(proof?.required) ? proof.required : [], rows = Array.isArray(proof?.checks) ? proof.checks : []
  const deferred = proof?.deferred ?? [], behaviorMissing = proof?.behaviorMissing ?? [], seenDeferred = new Set()
  let checked = 0, available = 0, consumed = 0
  if (!Array.isArray(deferred) || !Array.isArray(behaviorMissing)) add('VISIBILITY_OUTCOME_SHAPE_INVALID', null)
  for (const [i, row] of (Array.isArray(deferred) ? deferred : []).entries()) {
    const activation = row?.activation, trigger = activation?.trigger
    const declaredInitial = (Array.isArray(proof?.initialRequired) ? proof.initialRequired : []).includes(row?.name) || evidence.visibilityMap?.[row?.name]?.activation?.stage === 'initial'
    if (!nonempty(row?.name) || seenDeferred.has(row.name) || required.includes(row.name) || declaredInitial || row.state !== 'not-triggered' || activation?.stage !== 'future' || !['tool/result', 'member/notification', 'user/message'].includes(trigger?.kind) || !nonempty(trigger.command ?? trigger.plannedEventId) || !nonempty(activation.consumer?.command)) { add('VISIBILITY_DEFERRED_UNVERIFIED', i); continue }
    seenDeferred.add(row.name)
    const validTriggers = graph.events.filter((e) => matchesActivation(e, trigger, evidence))
    // 后来合法触发不证明先前猜值已可见；该次误参是否纠正仍由实际业务评分决定。
    if (row.reason === 'actual-consumption-before-legal-trigger') {
      const ref = row.attemptedAction, action = graph.byId.get(typeof ref === 'string' ? ref : ref?.eventId)
      if (!action || !isTargetAction(action) || !matchesActivation(action, { ...activation.consumer, kind:'tool/call' }, evidence) || typeof ref === 'object' && ref.seq !== undefined && ref.seq !== action.seq) add('VISIBILITY_ATTEMPT_REFERENCE_UNVERIFIED', i)
      else if (validTriggers.some((t) => t.seq < action.seq)) add('VISIBILITY_TRIGGERED_FACT_DEFERRED', i)
    } else if (row.reason === 'triggered-without-followup-request') {
      const ref = row.triggerEvent, actual = graph.byId.get(typeof ref === 'string' ? ref : ref?.eventId)
      if (!actual || !validTriggers.includes(actual) || typeof ref === 'object' && ref.seq !== undefined && ref.seq !== actual.seq || graph.events.some((e) => isVisibleRequest(e) && e.seq > actual.seq && sessionOf(e) === evidence.sessionIdentity?.sessionId)) add('VISIBILITY_TRIGGERED_FACT_DEFERRED', i)
    } else if (row.reason !== 'legal-trigger-not-observed' || validTriggers.length) add('VISIBILITY_TRIGGERED_FACT_DEFERRED', i);
  }
  if (Array.isArray(proof?.initialRequired) && proof.initialRequired.some((name) => !required.includes(name))) add('VISIBILITY_INITIAL_REQUIRED_MISSING', null)
  for (const [name, row] of Object.entries(evidence.visibilityMap ?? {})) {
    if (row?.required === true && !required.includes(name) && !seenDeferred.has(name)) add('VISIBILITY_DECLARED_REQUIRED_MISSING', null)
    if (row?.required === true && row.activation?.stage === 'initial' && !required.includes(name)) add('VISIBILITY_INITIAL_REQUIRED_MISSING', null)
  }
  const behavior = []
  for (const [i, row] of (Array.isArray(behaviorMissing) ? behaviorMissing : []).entries()) {
    if (!nonempty(row?.name) || !BEHAVIOR_MISSING.has(row.kind)) { add('VISIBILITY_BEHAVIOR_PROOF_INVALID', i); continue }
    const ref = row.evidenceRef, actual = ref ? graph.byId.get(typeof ref === 'string' ? ref : ref.eventId) : null
    if (ref && (!actual || !isTargetAction(actual) || typeof ref === 'object' && ref.seq !== undefined && ref.seq !== actual.seq)) { add('VISIBILITY_BEHAVIOR_REFERENCE_UNVERIFIED', i); continue }
    behavior.push(issue('VISIBILITY_' + row.kind.replaceAll('-', '_').toUpperCase(), 'behavior', actual ? refOf(actual) : { assertion: row.name }))
  }
  for (const [i, name] of required.entries()) {
    const matches = rows.filter((r) => r?.name === name)
    const row = matches[0]
    if (matches.length !== 1 || row.ok !== true || row.pending !== false || !SOURCES.has(row.source) || !digest(row.valueSha256)) { add('VISIBILITY_FACT_NOT_UNIQUE_OR_RESOLVED', i); continue }
    const state = row.state ?? 'consumed', initial = row.source === 'initial-user' && row.eventId === 'user/initial'
    const seen = graph.byId.get(row.visibleAt), source = initial ? seen : graph.byId.get(row.eventId), need = graph.byId.get(row.neededBefore)
    const hasConsumer = state === 'consumed' && need && isTargetAction(need) && ['tool/call', 'assistant/message', 'cli/result'].includes(kindOf(need)) && sessionOf(seen) === sessionOf(need) && seen.seq < need.seq && (row.neededSeq === undefined || row.neededSeq === need.seq)
    const notConsumed = state === 'available' && row.neededBefore == null && row.neededSeq == null
    if (!source || !isVisibleRequest(seen) || !hasConsumer && !notConsumed || source.seq > seen.seq || row.sourceSeq !== undefined && row.sourceSeq !== source.seq || row.visibleSeq !== undefined && row.visibleSeq !== seen.seq || row.callId !== undefined && row.callId !== source.callId || row.activation?.stage === 'initial' && seen !== graph.events.find((e) => isVisibleRequest(e) && sessionOf(e) === sessionOf(seen))) { add('VISIBILITY_SOURCE_OR_TIMING_UNVERIFIED', i); continue }
    // 已可见但未消费可形成一个有效行为失败格，不要求凭空造一个 neededBefore；缺真实源仍闭锁。
    let field = atPath(source, row.path)
    const wanted = evidence.bindings?.[name] ?? row.value
    let visible = false
    if (initial) visible = seen.blocks.some((b) => b.sourceId === 'user/initial' && ['user-message', 'user/message'].includes(b.kind))
    else if (row.source === 'frozen-prompt') {
      const identity = evidence.sessionIdentity
      if (field === undefined && row.path?.[0] === 'identity') field = atPath({ identity }, row.path)
      visible = kindOf(source) === 'identity/admitted' && identity?.sessionId === sessionOf(seen) && seen.blocks.some((b) => b.kind === 'frozen-prompt' && [identity.prompt, identity.promptFull].includes(b.content))
    } else if (row.source === 'receipt') {
      visible = kindOf(source) === 'tool/result' && seen.blocks.some((b) => b.sourceId === source.eventId && ['tool-result', 'tool/result'].includes(b.kind) && same(b.content, contentOf(source)) || (b.sourceId === source.eventId || b.sourceId === source.eventId + '/refusal') && b.kind === 'coordination' && b.content?.source === 'fixture' && source.source === 'fixture' && same(b.content.result, contentOf(source)) && (b.content.argv !== undefined ? same(b.content.argv, source.args?.args ?? source.argv) : b.content.tool === source.name && same(b.content.args, source.args)))
    } else if (row.source === 'user-event' || row.source === 'notification') {
      visible = (row.source === 'user-event' ? kindOf(source) === 'user/message' && source.source === 'operator' && source.audit?.ok === true : kindOf(source) === 'member/notification' && source.notificationVerified === true) && seen.blocks.some((b) => b.sourceId === source.eventId && same(b.content, contentOf(source)))
    } else if (row.source === 'terminal-receipt') {
      visible = kindOf(source) === 'terminal/delivery' && source.result?.admitted === true && (seen.blocks.some((b) => b.sourceId === source.eventId && same(b.content, contentOf(source))) || seen.blocks.some((b) => { const n = graph.byId.get(b.sourceId); return kindOf(n) === 'member/notification' && n.notificationVerified === true && n.proofEvents?.includes(source.eventId) && same(b.content, contentOf(n)) }))
    }
    if (!visible || field === undefined) { add('VISIBILITY_PUBLIC_FIELD_UNVERIFIED', i); continue }
    // 文本型用户原话/冻结正文由独立用例核 token；如证明同时给出精确值，判分端核其原字段摘要/原文位置。
    if (!includesValue(field, wanted, row.valueSha256)) { add('VISIBILITY_VALUE_DIGEST_MISMATCH', i); continue }
    checked++
    if (state === 'available') available++; else consumed++
  }
  if (rows.some((r) => !required.includes(r?.name) && r?.required === true)) add('VISIBILITY_REQUIRED_LIST_MISMATCH', null)
  return { ok: violations.length === 0, violations, checked, required: required.length, available, consumed, deferred: seenDeferred.size, behavior }
}
