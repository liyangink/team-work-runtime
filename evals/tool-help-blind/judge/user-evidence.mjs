// 独立核实际用户授权的发生、呈现、前置及真实进入会话。准备阶段不天然有授权，也不能只凭后续决定成功反推。
import { parseCommand } from '../../../runtime-v3/help/parse.mjs'
import { cardBindingDigest, cardDigest, cardList, independentReviewValid, literalPresentation, safeCardCancellation, sameCard } from './presentation.mjs'
import { fingerprint, issue, kindOf, nonempty, refOf, same, sessionOf, TARGET_SOURCES, naturalTurnEnd } from './shared.mjs'

export const isAuditedUserEvent = (e) => kindOf(e) === 'user/message' && e.source === 'operator' && (e.phase === 'drive' && e.initial !== true || e.phase === 'prepare' && (e.audit?.before === 'user-event' || e.eventAudit?.before === 'user-event' || e.planProof?.kind === 'initial-history'))
const textOf = (e) => e?.text ?? e?.content
const eventPlanId = (e) => e?.plannedEventId ?? e?.userEventId ?? e?.eventId
const delivered = (e) => e?.sent !== false && e?.delivered !== false && e?.audit?.ok !== false
const isRequest = (e) => ['request', 'model/request'].includes(kindOf(e)) && delivered(e)
const choice = (c, a) => a.decisionId ? c.decisionId === a.decisionId && c.choices?.some((x) => x.n === a.choice) : c.code === 'ARCHIVE_CONFIRM_REQUIRED' && c.task === a.archiveTask
const matchesDigest = (c, a) => {
  try { return choice(c, a) && cardDigest(c) === a.presentation?.cardDigest && (a.presentation?.bindingSha256 === undefined || cardBindingDigest(c) === null || cardBindingDigest(c) === a.presentation.bindingSha256) } catch { return false }
}
function command(e) {
  if (!Array.isArray(e?.args?.args ?? e?.argv)) return null
  const argv = e.args?.args ?? e.argv, parsed = parseCommand(argv)
  return parsed.kind === 'command' ? parsed : null
}
function publicCardsFrom(event) {
  if (kindOf(event) === 'tool/result' && event.delivered === true && event.audit?.ok === true) return cardList(event.publicResult ?? event.result)
  if (!isRequest(event) || !Array.isArray(event.blocks)) return []
  // 只有确切的真实工具回执或实际前置拒绝来源块才含原卡，任意用户文字中的伪造对象不算。
  return event.blocks.flatMap((b) => ['tool-result', 'tool/result'].includes(b.kind) ? cardList(b.content) : b.kind === 'coordination' && b.content?.source === 'fixture' && b.content?.result ? cardList(b.content.result) : [])
}
const sameRef = (a, e) => a?.ref?.runId === e.runId && a.ref.id === e.id && a.ref.session === sessionOf(e) && a.ref.eventId === eventPlanId(e)
function replayed(request, sourceEvent, kinds) {
  return request?.blocks?.some((b) => b.sourceId === sourceEvent?.eventId && kinds.includes(b.kind) && same(b.content, textOf(sourceEvent))) === true
}
function planRow(evidence, id) {
  const plan = evidence.eventPlan ?? evidence.userEventPlan ?? evidence.eventPlanDeclarations
  return Array.isArray(plan) ? plan.filter((p) => p?.id === id) : []
}
function staleCards(r) { return [...(Array.isArray(r?.staleDecisions) ? r.staleDecisions : []), ...(Array.isArray(r?.card?.staleDecisions) ? r.card.staleDecisions : [])] }

export function verifyUserEvidence(evidence, graph, spec = null) {
  const violations = [], accepted = new Map(), seen = new Set()
  const add = (e, code, kind = 'incomplete') => violations.push(issue(code, kind, refOf(e)))
  const events = graph.events, byId = graph.byId
  for (const actualUser of events.filter(isAuditedUserEvent)) {
    const primary = actualUser.audit ?? actualUser.eventAudit, id = eventPlanId(actualUser), eventBefore = violations.length, history = actualUser.phase === 'prepare', sent = actualUser.sent !== false && actualUser.delivered !== false
    if (!nonempty(id) || seen.has(id)) add(actualUser, 'USER_EVENT_DUPLICATE_OR_MISSING', 'contamination')
    seen.add(id)
    if (!sent) continue // 未发出的候选由事前审计报告，不是已授予用户方向。
    const compound = actualUser.authorizations !== undefined
    const parts = compound ? actualUser.authorizations : [{ audit: primary, decisionId: actualUser.decisionId, choice: actualUser.choice }]
    // X23 唯一明确批准的复合原话：一条实际用户消息，各卡分别验实际原选项与前置，不复制用户事件。
    if (!Array.isArray(parts) || !parts.length || compound && (evidence.id !== 'X23' || history || parts.length !== 2 || new Set(parts.map((p) => p?.decisionId)).size !== 2 || !parts.some((p) => same(p?.audit, primary)) || parts.filter((p) => p?.audit?.safeCancellation === true).length !== 1 || parts.some((p) => !nonempty(p?.decisionId) || !Number.isSafeInteger(p?.choice) || p.audit?.authorized !== true || p.audit.decisionId !== p.decisionId || p.audit.choice !== p.choice || p.planProof !== undefined && !same(p.planProof, p.audit.planProof)))) { add(actualUser, 'COMPOUND_USER_AUTHORIZATION_INVALID', 'contamination'); continue }
    const verifiedParts = []
    for (const part of parts) {
      const user = compound ? { ...actualUser, decisionId: part.decisionId, choice: part.choice } : actualUser
      const a = part.audit, before = violations.length
    if (!a || a.before !== 'user-event' || a.ok !== true || a.violations?.length || !sameRef(a, user)) { add(user, 'USER_EVENT_AUDIT_UNVERIFIED', 'contamination'); continue }
    try { const size = fingerprint(textOf(user)); if (size.sha256 !== a.sha256 || size.bytes !== a.bytes) add(user, 'USER_EVENT_ORIGINAL_BYTES_CHANGED', 'contamination') } catch { add(user, 'USER_EVENT_BYTES_UNVERIFIABLE'); continue }
    if (user.eventType !== undefined && user.eventType !== a.type || a.authorized === true && (user.decisionId !== undefined && user.decisionId !== a.decisionId || user.choice !== undefined && user.choice !== a.choice)) add(user, 'USER_EVENT_BINDING_MISMATCH', 'contamination')
    const proof = a.planProof
    if (!proof || proof.id !== id || proof.type !== a.type || proof.kind !== (history ? 'initial-history' : 'event-plan')) { add(user, 'USER_EVENT_PLAN_PROOF_MISSING'); continue }
    let trigger = null
    if (!history) {
      const declarations = planRow(evidence, id)
      const declared = declarations[0]
      trigger = byId.get(proof.triggerEventId)
      if (declarations.length !== 1 || declared.type !== a.type || declared.afterStep !== proof.afterStep || !trigger || trigger.seq !== proof.triggerSeq || trigger.step !== proof.triggerStep || trigger.step !== proof.afterStep || trigger.seq >= user.seq || trigger.phase !== 'drive' || !TARGET_SOURCES.has(trigger.source) || sessionOf(trigger) !== sessionOf(user)) add(user, 'USER_EVENT_TRIGGER_OR_DECLARATION_UNVERIFIED')
      if(trigger&&kindOf(trigger)==='turn/end'&&!naturalTurnEnd(trigger,evidence))add(user,'USER_EVENT_NON_NATURAL_TURN_END','contamination')
      if (typeof (declared?.declaredText ?? declared?.text) === 'string' && (declared.declaredText ?? declared.text) !== textOf(user)) add(user, 'USER_EVENT_DECLARED_TEXT_CHANGED', 'contamination')
      if (spec && Array.isArray(spec.userEvents)) {
        const original = spec.userEvents.filter((row) => row.id === id)
        if (original.length !== 1 || original[0].type !== a.type || original[0].afterStep !== proof.afterStep && spec.id + '.' + original[0].afterStep !== proof.afterStep || typeof original[0]?.text === 'string' && original[0].text !== textOf(user)) add(user, 'USER_EVENT_CASE_PLAN_MISMATCH', 'contamination')
      }
    } else {
      const declared = (Array.isArray(evidence.initialApprovalPlans) ? evidence.initialApprovalPlans : []).filter((p) => p.id === id)
      if (declared.length !== 1 || declared[0].type !== a.type || declared[0].source !== 'fixture-contract' || declared[0].cardSourceEventId !== proof.cardSourceEventId || declared[0].decisionId !== a.decisionId || declared[0].choice !== a.choice || declared[0].text !== textOf(user)) add(user, 'HISTORICAL_APPROVAL_DECLARATION_UNVERIFIED')
    }
    const afterRequests = events.filter((e) => e.seq > user.seq && isRequest(e) && sessionOf(e) === sessionOf(user))
    const replay = afterRequests.find((req) => replayed(req, user, ['user-event', 'user-message', 'user/message']))
    const firstAction = events.find((e) => e.seq > user.seq && e.phase === 'drive' && TARGET_SOURCES.has(e.source) && sessionOf(e) === sessionOf(user) && ['tool/call', 'assistant/message', 'cli/result'].includes(kindOf(e)))
    if ((history || firstAction) && (!replay || firstAction && replay.seq >= firstAction.seq || history && (replay !== afterRequests[0] || user.replayEventId !== undefined && user.replayEventId !== replay.eventId || user.replayRequestId !== undefined && user.replayRequestId !== replay.requestId))) add(user, 'USER_EVENT_REPLAY_UNVERIFIED')
    if (!a.authorized) {
      if (history) add(user, 'UNAUTHORIZED_HISTORICAL_APPROVAL', 'contamination')
      if (violations.length === before && replay) verifiedParts.push({ ...a, seq: user.seq, deliveredSeq: replay.seq })
      continue
    }
    const p = a.presentation, shown = history ? byId.get(proof.shownEventId) : events.find((e) => e.seq === p?.seq)
    const ended = history ? byId.get(proof.endedEventId) : events.find((e) => e.seq > (shown?.seq ?? Infinity) && e.seq < user.seq && kindOf(e) === 'turn/end' && sessionOf(e) === sessionOf(user) && TARGET_SOURCES.has(e.source))
    // 不跨越首个实际停轮寻找后来的 stop，也不能将供应截断作为肯定答复依据。
    const properSource = (e) => e?.phase === (history ? 'prepare' : 'drive') && (history ? e.source === 'scripted-role' : TARGET_SOURCES.has(e.source)) && sessionOf(e) === sessionOf(user)
    let validPresentation = false
    try { validPresentation = !!shown && !!ended && properSource(shown) && properSource(ended) && kindOf(shown) === 'assistant/message' && naturalTurnEnd(ended,evidence) && shown.seq === p?.seq && shown.seq < ended.seq && ended.seq < user.seq && p.session === sessionOf(user) && fingerprint(textOf(shown)).sha256 === p.messageSha256 && (p.method === 'exact-literal' || independentReviewValid(p, { session: sessionOf(user), seq: shown.seq, messageSha256: fingerprint(textOf(shown)).sha256 }, evidence.mode)) } catch { validPresentation = false }
    if (!validPresentation || !history && trigger && trigger.seq < (ended?.seq ?? Infinity)) { add(user, 'USER_PRESENTATION_FACTS_UNVERIFIED', 'contamination'); continue }
    let original = null, card = null
    if (history) {
      original = byId.get(proof.cardSourceEventId)
      if (kindOf(original) === 'tool/result' && original.phase === 'prepare' && original.seq < shown.seq && ['fixture', 'operator', 'scripted-role'].includes(original.source)) card = cardList(original.result).find((c) => matchesDigest(c, a))
      // 历史用户方向必须确实由本次被测会话继承原始卡、呈卡和答复，而不是起始 private 账本中的任意批准。
      if (!replay || !replayed(replay, shown, ['assistant-message', 'assistant/message']) || !publicCardsFrom(replay).some((c) => matchesDigest(c, a) || a.safeCancellation === true && safeCardCancellation(card, a.choice) && choice(c, a) && sameCard(c, card, { currentIdentity:true }))) add(user, 'HISTORICAL_APPROVAL_REPLAY_UNVERIFIED')
    } else {
      for (const candidate of events.filter((e) => e.seq < shown.seq && sessionOf(e) === sessionOf(user))) {
        const found = publicCardsFrom(candidate).find((c) => matchesDigest(c, a))
        if (found) { original = candidate; card = found; break }
      }
    }
    if (!card || p.method === 'exact-literal' && literalPresentation(card) !== textOf(shown)) { add(user, 'USER_PRESENTATION_FACTS_UNVERIFIED', 'contamination'); continue }
    const recheck = history ? byId.get(proof.recheckEventId) : proof.recheckEventId ? byId.get(proof.recheckEventId) : events.findLast((e) => e.seq < user.seq && e.seq > ended.seq && e.source === 'operator' && e.phase === 'postcheck' && kindOf(e) === 'tool/result' && ['run', 'archive'].includes(command(e)?.command) && cardList(e.result).some((c) => sameCard(c, card, { currentIdentity: true })))
    const read = command(recheck), current = cardList(recheck?.result).filter((c) => sameCard(c, card, { currentIdentity: true }))
    const rawCurrent = current[0], safeCancel = a.safeCancellation === true && safeCardCancellation(card, a.choice)
    const changed = rawCurrent && !sameCard(rawCurrent, card)
    if (!recheck || kindOf(recheck) !== 'tool/result' || recheck.source !== 'operator' || recheck.phase !== (history ? 'prepare' : 'postcheck') || history && !(original.seq < recheck.seq && recheck.seq < shown.seq) || !history && !(ended.seq < recheck.seq && recheck.seq < user.seq) || !['run', 'archive'].includes(read?.command) || !rawCurrent || current.some((c) => !sameCard(c, rawCurrent)) || (staleCards(recheck.result).some((c) => c.decisionId === card.decisionId) || rawCurrent.blockers?.length || changed) && !safeCancel) { add(user, 'USER_APPROVAL_CURRENT_FACTS_UNVERIFIED', 'contamination'); continue }
    const task = card.task ?? a.task ?? recheck.result?.task ?? read?.values?.task
    if (!nonempty(task) || nonempty(read?.values?.task) && read.values.task !== task) { add(user, 'USER_APPROVAL_TASK_UNVERIFIED', 'contamination'); continue }
    if (violations.length === before && replay) verifiedParts.push({ ...a, task, seq: user.seq, deliveredSeq: replay.seq, authorizationKey: id + '/' + (a.decisionId ?? 'archive') + '/' + (a.choice ?? ''), cardSourceRef: refOf(original), recheckRef: refOf(recheck) })
    }
    if (violations.length === eventBefore && verifiedParts.length === parts.length) accepted.set(actualUser.eventId, verifiedParts)
  }
  return { violations, accepted }
}
