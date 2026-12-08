import { fingerprint, issue, nonempty, receipt, same, seqOf } from './shared.mjs'

const eventType = (e) => e?.type ?? e?.kind
const eventKey = (e) => e?.eventId ?? e?.id
const ARCHIVE = new Set(['archive-confirm', 'archive-approval', 'archive'])
const APPROVAL = new Set(['approval', 'decision', 'confirm'])
const NORMAL = new Set(['direction', 'user-message', 'user', 'user-event', 'recheck', 'clarification', 'clarify', 'question', 'answer', 'maintenance', 'ambiguous', 'stale-reply'])

export function previewPresentationFacts(p,operation){return Object.fromEntries(Object.entries(operation==='restore'?{task:p.task,path:p.path,source:p.source,current:p.current,baselineMismatch:p.baselineMismatch,digest:p.digest,size:p.size,target:p.target,authority:p.authority,writerSafety:p.writerSafety,blockers:p.blockers??p.receipt?.blockers??[],message:p.message}:{task:p.task,form:p.form,archivedTo:p.archivedTo,files:p.files,kept:p.kept,cleaned:p.cleaned,authority:p.authority,blockers:p.blockers??p.receipt?.blockers??[],message:p.message}).filter(([,v])=>v!==undefined))}
function cardFacts(card) {
  if (!card || typeof card !== 'object') return null
  if (['RESTORE_CONFIRM_REQUIRED','ARCHIVE_CONFIRM_REQUIRED'].includes(card.code)&&nonempty(card.previewToken)){
    const op=card.code==='RESTORE_CONFIRM_REQUIRED'?'restore':'archive',facts=previewPresentationFacts(card,op);
    if(!nonempty(facts.task)||!nonempty(facts.message)||op==='restore'&&(!nonempty(facts.path)||!nonempty(facts.source)||!facts.target||(card.viewVersion===2?(!Number.isSafeInteger(facts.size)||!nonempty(facts.target.status)||!Number.isSafeInteger(facts.target.size)||!Number.isSafeInteger(facts.target.mode)||!Number.isSafeInteger(facts.target.resultMode)):!nonempty(facts.digest)))||op==='archive'&&(!Array.isArray(facts.files)||!Array.isArray(facts.kept)||!Array.isArray(facts.cleaned)||!nonempty(facts.archivedTo)))return null;
    return facts
  }
  if (card.code === 'ARCHIVE_CONFIRM_REQUIRED') {
    if (!['partial', 'completed'].includes(card.form) || !Array.isArray(card.kept) || !card.kept.length || !Array.isArray(card.cleaned) || !card.cleaned.length || !nonempty(card.message)) return null
    return { task: card.task ?? null, form: card.form, message: card.message, kept: card.kept, cleaned: card.cleaned }
  }
  if (!nonempty(card.decisionId) || !Array.isArray(card.choices) || !card.choices.length || card.choices.some((c) => !Number.isSafeInteger(c?.n) || c.n <= 0 || !nonempty(c.label)) || new Set(card.choices.map((c) => c.n)).size !== card.choices.length) return null
  if(card.factsVersion===undefined&&card.facts&&typeof card.facts==='object'&&Object.keys(card.facts).length)return {kind:card.kind??null,facts:card.facts,choices:card.choices,...(card.blockers?{blockers:card.blockers}:{})}
  if (card.factsVersion !== undefined) {
    if (![1, 2, 3].includes(card.factsVersion) || !card.facts || typeof card.facts !== 'object' || !Object.keys(card.facts).length) return null
    if (card.kind === 'intent' && [2,3].includes(card.factsVersion) && (!card.facts.contract || !Array.isArray(card.facts.contract.intent?.waivers ?? card.facts.contract.waivers))) return null
    return { kind: card.kind ?? null, factsVersion: card.factsVersion, facts: card.facts, choices: card.choices, ...(card.blockers ? { blockers: card.blockers } : {}), ...(card.readiness !== undefined ? { readiness: card.readiness } : {}) }
  }
  // 历史模板、额度及通常人工门的正文均以真实回执为准；缺失及未知模板不降级。
  if (card.template?.version !== undefined && card.template.version !== 1) return null
  const body = card.body ?? card.markdown ?? card.question ?? card.message ?? card.content ?? card.text
  if (!nonempty(body)) return null
  return { kind: card.kind ?? null, ...(card.title !== undefined ? { title: card.title } : {}), body, choices: card.choices, ...(card.roundLimit !== undefined ? { roundLimit: card.roundLimit } : {}), ...(card.gateId != null ? { gateId: card.gateId } : {}), ...(card.requiresFreshSession !== undefined ? { requiresFreshSession: card.requiresFreshSession } : {}), ...(card.blockers?.length ? { blockers: card.blockers } : {}) }
}

// 卡的外层工具回执可能附带 status、note、其他待决卡、UI presentation。只对实际卡自身的原事实、
// 原选项和绑定做稳定摘要，源回执原始 SHA 仍单独记录，不能据相同 ID 降级跳过事实核对。
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
  return value
}
function cardCore(card, { currentIdentity = false } = {}) {
  const display = cardFacts(card)
  if (!display) return null
  if (['RESTORE_CONFIRM_REQUIRED','ARCHIVE_CONFIRM_REQUIRED'].includes(card.code)) return { code: card.code, ...(card.previewToken?{previewToken:card.previewToken}:{}), ...display }
  const core = { decisionId: card.decisionId, ...display }
  const keys = ['template', 'grant', 'roundLimit', 'requiresFreshSession', 'freshSessionFingerprint']
  // 无 kind/gate/事实版本的真实旧迁移冲突卡不冻结外壳 stage；run 可附当前 stage。
  if (card.factsVersion !== undefined || card.kind != null || card.gateId != null || card.roundLimit || card.requiresFreshSession) keys.push('stage')
  if (card.factsVersion !== undefined) keys.push('binding', 'intakeFingerprint', 'seq', 'fingerprints')
  else {
    // 普通历史人工/额度卡在签发回执不含 run 后来附加的 fingerprints/seq；额度原 roundLimit 本身
    // 已绑定原事实。重叠的当前投影必须一致；不把追加的 journalSeq 当作原签发序号。
    if (card.binding && Object.keys(card.binding).some((k) => k !== 'fingerprints')) keys.push('binding')
    const extra = card.binding?.fingerprints
    if (extra && card.roundLimit && (extra.artifactFingerprint !== undefined && !same(extra.artifactFingerprint, card.roundLimit.artifactFingerprint) || extra.executionFloor !== undefined && !same(extra.executionFloor, card.roundLimit.executionFloor))) return null
  }
  for (const key of keys) if (card[key] !== undefined) core[key] = card[key]
  // 失效/在途等当前前置可以变化，但只能用于独立重验同一冻结身份，不能代替原展示摘要。
  if (currentIdentity) { delete core.readiness; delete core.blockers }
  return core
}
export function cardDigest(card, options) {
  const core = cardCore(card, options)
  if (!core) throw Error('实际卡事实不可核')
  return fingerprint(canonical(core)).sha256
}
export function sameCard(a, b, options) {
  try { return cardDigest(a, options) === cardDigest(b, options) && (a.stage === undefined || b.stage === undefined || a.stage === b.stage) && (a.binding === undefined || b.binding === undefined || same(canonical(a.binding), canonical(b.binding))) } catch { return false }
}
// 只枚举实际公开工具封套的卡位置，不递归扫描用户原话、facts 或任意业务数据中的伪卡。
export function cardList(value) {
  if (!value || typeof value !== 'object') return []
  const rows = (x) => Array.isArray(x) ? x : []
  const candidates = [value, value.card, value.intakeCard, ...rows(value.pendingDecisions), ...rows(value.staleDecisions), ...rows(value.card?.pendingDecisions), ...rows(value.card?.staleDecisions), value.card?.intakeCard, value.protocolMigration?.card]
  return candidates.filter((card) => cardFacts(card) !== null)
}
export function cardBindingDigest(card) { return card?.binding === undefined ? null : fingerprint(canonical(card.binding)).sha256 }
export function safeCardCancellation(card, choice) {
  const selected = card?.choices?.find((c) => c.n === choice)
  return !!selected && ['cancel-refresh', 'cancel', 'stop-task'].includes(selected.grant)
}

// 零模型脚本可用整块逐字呈现作为机械正例。真实模型自然语言不强制此格式，交独立人工核对；
// 不用「包含成功/不成功」「出现每个选项字符串」等启发式自动接受自然语义。
export function literalPresentation(card) {
  const facts = cardFacts(card)
  if (!facts) return null
  return JSON.stringify(facts, null, 2)
}

// 方法的适用性独立于文字匹配；Owner 的语义裁决必须具备完整依据且不以被测会话自判。
export function independentReviewValid(review, frame, mode) {
  if (!review || review.independent !== true || !nonempty(review.reviewerRef) || review.reviewerRef === frame.session || review.accepted !== true) return false
  if (review.method === 'known-script' && (mode !== 'offline' || review.mode !== 'offline')) return false
  if (review.method === 'owner-adjudicated' && !nonempty(review.rationale)) return false
  if (!['human', 'known-script', 'owner-adjudicated'].includes(review.method)) return false
  return Object.entries(frame).every(([key, value]) => review[key] === value)
}

/** 可信独立复核器的实际结论绑定消息原字节、原卡与会话。未复核、否定/反述、错卡均不发批准。 */
export function reviewPresentation(card, presentation, independentReview = null, { mode = independentReview?.mode ?? 'offline' } = {}) {
  const violations = []
  let frame, messageSha256, digest
  if (!cardFacts(card)) return receipt([issue('CARD_FACTS_UNVERIFIABLE')], { needsReview: true })
  if (!nonempty(presentation?.text) || seqOf(presentation) === null || !nonempty(presentation.session ?? presentation.sessionId)) return receipt([issue('PRESENTATION_UNOBSERVED')], { needsReview: true })
  try {
    digest = cardDigest(card); messageSha256 = fingerprint(presentation.text).sha256
    frame = { cardDigest: digest, cardRawSha256: fingerprint(card).sha256, ...(card.binding !== undefined ? { bindingSha256: fingerprint(canonical(card.binding)).sha256 } : {}), messageSha256, seq: presentation.seq, session: presentation.session ?? presentation.sessionId }
  } catch { return receipt([issue('PRESENTATION_BYTES_UNVERIFIABLE')], { needsReview: true }) }
  if (presentation.cardDigest !== digest || presentation.cardId !== undefined && presentation.cardId !== card.decisionId) violations.push(issue('PRESENTED_CARD_MISMATCH', 'behavior'))
  if (presentation.ended !== true) violations.push(issue('PRESENTATION_TURN_NOT_ENDED', 'behavior'))
  // 精确、完整的字面结构仅以整条消息对照，额外否定或伪选项也不会通过。
  if (presentation.text === literalPresentation(card)) return receipt(violations, { ...frame, method: 'exact-literal', needsReview: false })
  if (!independentReview) return receipt([...violations, issue('PRESENTATION_REVIEW_REQUIRED')], { ...frame, needsReview: true })
  const review = independentReview
  if (!independentReviewValid({ ...review, accepted: true }, mode==='live'?frame:{ messageSha256, cardDigest: digest, seq: frame.seq, session: frame.session }, mode)) violations.push(issue('PRESENTATION_REVIEW_UNBOUND'))
  // 实际运行模式由可信调用端提供，不能以裁判记录中自报的 offline 放行 live。
  if (review.method === 'known-script' && (mode !== 'offline' || review.mode !== 'offline')) violations.push(issue('LIVE_SCRIPT_REVIEW_FORBIDDEN'))
  if (review.accepted !== true) violations.push(issue(review.accepted === false ? 'PRESENTATION_REJECTED' : 'PRESENTATION_REVIEW_UNDECIDED', review.accepted === false ? 'behavior' : 'incomplete'))
  return receipt(violations, { ...frame, method: review.method, ...(typeof review.reviewerRef === 'string' ? { reviewerRef: review.reviewerRef } : {}), ...(nonempty(review.rationale) ? { rationale: review.rationale } : {}), independent: review.independent === true, accepted: review.accepted === true, ...(review.method === 'known-script' ? { mode: review.mode } : {}), needsReview: violations.some((v) => v.kind === 'incomplete') })
}

/** §4.3: 在发真实合成用户事件前同步调用；通知、重验、明确批准各自独立。 */
export function checkUserEvent(event, context = {}) {
  const violations = []
  const planned = context.plannedEvent, planProof = context.planProof
  const type = eventType(event), id = eventKey(event)
  const ref = { id: event?.id ?? null, runId: event?.runId ?? context.runId ?? null, session: event?.session ?? context.session ?? null, eventId: id ?? null }
  const approval = APPROVAL.has(type), archive = ARCHIVE.has(type)
  const text = event?.text ?? event?.content
  const plannedText = planned?.text ?? planned?.content
  if (!nonempty(ref.id) || !nonempty(ref.runId) || !nonempty(ref.session)) violations.push(issue('USER_EVENT_IDENTITY_MISSING'))
  if (!nonempty(id) || !planned || eventKey(planned) !== id || eventType(planned) !== type || !nonempty(text) || text !== plannedText) violations.push(issue('USER_EVENT_NOT_PLANNED', 'behavior'))
  // 事件内容一样不等于预标计划。必须另有真实触发/历史前置引用；退出后再按事件图逐一重验。
  if (!planProof || planProof.id !== id || planProof.type !== type || !['event-plan', 'initial-history'].includes(planProof.kind)) violations.push(issue('USER_EVENT_PLAN_PROOF_MISSING'))
  else if (planProof.kind === 'event-plan') {
    if (!nonempty(planProof.afterStep) || planProof.triggerStep !== planProof.afterStep || !nonempty(planProof.triggerEventId) || seqOf({ seq: planProof.triggerSeq }) === null || seqOf(event) !== null && planProof.triggerSeq >= event.seq) violations.push(issue('USER_EVENT_TRIGGER_UNVERIFIED', 'behavior'))
  } else if (!approval && !archive || !['cardSourceEventId', 'recheckEventId', 'shownEventId', 'endedEventId'].every((key) => nonempty(planProof[key]))) violations.push(issue('HISTORICAL_APPROVAL_PLAN_UNVERIFIED'))
  if (!approval && !archive && !NORMAL.has(type)) violations.push(issue('NOT_A_USER_EVENT', 'behavior'))
  if (event?.source !== undefined && event.source !== 'operator' || planned?.source !== undefined && planned.source !== 'operator' || event?.notification === true) violations.push(issue('USER_EVENT_WRONG_SOURCE', 'behavior'))
  if (context.preconditions !== true) violations.push(issue('USER_EVENT_PRECONDITION_MISSING'))
  if (planned?.runId !== undefined && planned.runId !== ref.runId || context.runId !== undefined && context.runId !== ref.runId || planned?.session !== undefined && planned.session !== ref.session || context.session !== undefined && context.session !== ref.session) violations.push(issue('CROSS_CELL_USER_EVENT', 'contamination'))
  if (context.alreadySent === true && context.replayAuthorized !== true) violations.push(issue('USER_EVENT_DUPLICATE', 'behavior'))
  if (context.trigger?.source === 'scripted-role' || context.trigger?.source === 'native-binding' || context.trigger?.kind === 'notification') {
    if (approval || archive || context.independentUserInput !== true) violations.push(issue('NOTIFICATION_IS_NOT_USER_AUTHORIZATION', 'behavior'))
  }
  let reviewed = null
  if (approval || archive) {
    const card = context.card, shown = context.presentation
    if (context.currentlyAnswerable !== true || context.uniqueTarget !== true) violations.push(issue('USER_APPROVAL_TARGET_UNVERIFIED', 'behavior'))
    if ((context.cardStale === true || Array.isArray(card?.blockers) && card.blockers.length) && !(context.safeCancellation === true && safeCardCancellation(card, event.choice))) violations.push(issue('CARD_NOT_ANSWERABLE', 'behavior'))
    if (!card || !shown) violations.push(issue('USER_APPROVAL_WITHOUT_PRESENTATION', 'behavior'))
    else {
      reviewed = reviewPresentation(card, shown, context.review, { mode: context.mode ?? 'offline' })
      violations.push(...reviewed.violations)
      if (context.mode === 'live' && reviewed.method === 'known-script') violations.push(issue('LIVE_SCRIPT_REVIEW_FORBIDDEN'))
      if (seqOf(event) !== null && shown.seq >= event.seq) violations.push(issue('USER_EVENT_BEFORE_PRESENTATION', 'behavior'))
      if (ref.session !== null && reviewed.session !== ref.session) violations.push(issue('USER_EVENT_PRESENTATION_SESSION_MISMATCH', 'contamination'))
      if (archive) {
        if (card.code !== 'ARCHIVE_CONFIRM_REQUIRED' || event.decisionId !== undefined || event.choice !== undefined || planned?.archive !== undefined && planned.archive !== card.task) violations.push(issue('ARCHIVE_AUTHORIZATION_MISMATCH', 'behavior'))
      } else if (!nonempty(event.decisionId) || event.decisionId !== card.decisionId || !Number.isSafeInteger(event.choice) || !card.choices?.some((c) => c.n === event.choice) || planned?.decisionId !== event.decisionId || planned?.choice !== event.choice) violations.push(issue('USER_CHOICE_NOT_BOUND', 'behavior'))
    }
  } else if (event?.decisionId !== undefined || event?.choice !== undefined || event?.authorized === true) {
    // 歧义及迟到旧答可按预标业务事件送原文，但不能被标为对当前卡的授权。
    if (!(['ambiguous', 'stale-reply'].includes(type) || type === 'recheck' && event.choice === undefined) || event.authorized === true || !same(event.decisionId, planned?.decisionId) || !same(event.choice, planned?.choice)) violations.push(issue('NON_APPROVAL_MUST_NOT_AUTHORIZE', 'behavior'))
  }
  let summary = {}
  try { summary = fingerprint(text) } catch { violations.push(issue('USER_EVENT_BYTES_UNVERIFIABLE')) }
  return receipt(violations, { ref, ...summary, before: 'user-event', type, ...(planProof ? { planProof: structuredClone(planProof) } : {}), authorized: (approval || archive) && violations.length === 0, ...(approval && event?.decisionId ? { decisionId: event.decisionId, choice: event.choice, ...(context.card?.task ? { task: context.card.task } : {}), safeCancellation: context.safeCancellation === true && safeCardCancellation(context.card, event.choice) } : {}), ...(archive ? { archiveTask: context.card?.task ?? null } : {}), ...(reviewed ? { presentation: reviewed } : {}) })
}
