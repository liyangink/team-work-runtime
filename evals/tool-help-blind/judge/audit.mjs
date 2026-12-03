import { auditCellFiles } from './filesystem.mjs'
import { contentScanner, REPRESENTATIONS } from './content.mjs'
import { validateEvidence } from './evidence.mjs'
import { isAuditedUserEvent, verifyUserEvidence } from './user-evidence.mjs'
import { verifyRequestSources } from './source-evidence.mjs'
import { digest, fingerprint, issue, kindOf, nameOf, nonempty, receipt, refOf, same, sessionOf, TARGET_SOURCES } from './shared.mjs'

const scope = (e, field) => ({ runId: e.runId, id: e.id, session: sessionOf(e) ?? null, [field]: e[field] ?? null })
function sameRef(a, b) { return a && b && Object.keys(b).every((k) => a[k] === b[k]) }
const visible = (e) => e.phase === 'drive' && (TARGET_SOURCES.has(e.source) || e.visibleToModel === true || e.source === 'scripted-role' && ['user/message', 'assistant/message'].includes(kindOf(e)))

// 实际宿主装配与 logical blocks 两份证据：后者供业务判分，不能代替前者。
function verifyHostAssembly(e, graph) {
  const raw = e.hostAssembly, a = e.rawAudit, preparation = kindOf(e) === 'host/preparation-request', logical = preparation ? [] : e.blocks
  const p = preparation ? { complete:raw?.complete === true, rawSha256:e.hostAssemblySha256, refs:[], stepAnchor:e.stepAnchor, headerAnchor:e.headerAnchor, rawBlockCount:raw?.blocks?.length, logicalBlockCount:0 } : e.assemblyProof
  const violations = [], add = (code, kind = 'incomplete') => violations.push(issue(code, kind, refOf(e)))
  const validAnchor = (x, type) => x?.type === type && Number.isSafeInteger(x.index) && x.index >= 0 && digest(x.sha256)
  if (!raw || !a || !p || p.complete !== true || a.ok !== true || a.violations?.length || a.before !== 'request' || !sameRef(a.ref, { runId:e.runId,id:e.id,session:sessionOf(e),requestId:raw.requestId }) || raw.runId !== e.runId || raw.id !== e.id || raw.session !== sessionOf(e) || !nonempty(raw.requestId) || !Array.isArray(raw.blocks) || !Array.isArray(raw.finalInput) || !Array.isArray(logical) || !Array.isArray(p.refs) || !Array.isArray(a.blocks) || p.rawBlockCount !== raw.blocks.length || p.logicalBlockCount !== logical.length || p.refs.length !== logical.length || a.blocks.length !== raw.blocks.length || !validAnchor(p.stepAnchor,'step/start') || !validAnchor(p.headerAnchor,'request/header')) { add('REAL_HOST_ASSEMBLY_UNVERIFIED'); return violations }
  try {
    const size = fingerprint(raw.finalInput)
    if (size.sha256 !== a.sha256 || size.bytes !== a.bytes || size.sha256 !== p.rawSha256 || !same(raw.finalInput, raw.blocks.map((b) => b.content))) add('REAL_HOST_RAW_BYTES_MISMATCH', 'contamination')
    const actual = new Map()
    for (const [i,b] of raw.blocks.entries()) {
      const prior = a.blocks[i], size = fingerprint(b.content)
      if (!nonempty(b.sourceId) || actual.has(b.sourceId) || prior.index !== i || prior.kind !== b.kind || prior.sourceRef !== fingerprint(b.sourceId).sha256 || prior.sha256 !== size.sha256 || prior.bytes !== size.bytes) add('REAL_HOST_RAW_SOURCE_MISMATCH','contamination')
      actual.set(b.sourceId,b)
    }
    for (const [i,b] of logical.entries()) {
      const ref = p.refs[i], block = actual.get(ref?.rawSourceId)
      let value = block?.content, ok = ref?.sourceId === b.sourceId && ref.sha256 === fingerprint(b.content).sha256 && Array.isArray(ref.path)
      if (ok) {
        for (const key of ref.path) { if (!value || typeof value !== 'object' || !Object.hasOwn(value,key)) { value = undefined; break } value = value[key] }
        if (ref.mode === 'schemas') ok = Array.isArray(ref.rawSourceIds) && new Set(ref.rawSourceIds).size === ref.rawSourceIds.length && ref.rawSourceIds.every((id) => id.startsWith('schema/') && actual.has(id)) && same(ref.rawSourceIds.map((id) => actual.get(id).content),b.content)
        else if (ref.mode === 'included-l0') ok = b.sourceId === 'frozen/l0' && block?.content?.role === 'system' && typeof value === 'string' && typeof b.content === 'string' && value.includes(b.content)
        else if (ref.mode === 'tool-call') {
          const call = graph.byId.get(b.sourceId)
          ok = b.kind === 'tool-call' && block?.content?.role === 'assistant' && value?.type === 'tool-call' && nonempty(ref.hostCallId) && value.id === ref.hostCallId && call?.hostCallId === ref.hostCallId && value.name === b.content.name && same(typeof value.arguments === 'string' ? JSON.parse(value.arguments) : value.arguments,b.content.args)
        } else if (ref.mode === 'json') {
          ok = typeof value === 'string' && same(JSON.parse(value),b.content)
          if (ref.hostCallId !== undefined) { const result = graph.byId.get(b.sourceId); ok = ok && block?.content?.role === 'tool' && block.content.source?.callId === ref.hostCallId && result?.hostCallId === ref.hostCallId }
        } else if (ref.mode === 'text') ok = typeof value === 'string' && value === b.content
        else ok = false
        if (ref.messageId != null && block?.content?.id !== ref.messageId) ok = false
      }
      if (!ok) add('REAL_HOST_LOGICAL_SOURCE_MISMATCH','contamination')
    }
  } catch { add('REAL_HOST_ASSEMBLY_BYTES_UNVERIFIABLE') }
  return violations
}

/** 退出后重验请求/工具/用户事件的真实字节摘要及事前阻断回执，不靠后来同 argv 配对。 */
export function auditAfter(cell, evidence) {
  const policy = evidence?.auditPolicy ?? {}
  const filesystem = auditCellFiles(cell, policy)
  const graph = validateEvidence(evidence, { actor: evidence?.actor })
  const violations = [...filesystem.violations, ...graph.violations]
  if (evidence?.caseVersion === 'blind-v1' && graph.events.some((e) => ['request', 'model/request'].includes(kindOf(e)) && e.sent !== false)) {
    const inventory = policy.privateSourceInventory
    const kinds = new Set(Array.isArray(inventory) ? inventory.map((row) => row?.source) : [])
    const hasLedger = Object.keys(evidence.baseline?.files ?? {}).some((p) => p.startsWith('.team-work/')) || Object.keys(evidence.terminal?.files ?? {}).some((p) => p.startsWith('.team-work/'))
    if (hasLedger && (!kinds.has('ledger-private') || !kinds.has('ledger-snapshot'))) violations.push(issue('LEDGER_PRIVATE_SOURCE_COVERAGE_UNVERIFIED'))
    if (!['frozen-package', 'trusted-evidence', 'fixture-private', 'fixture-contract'].every((kind) => kinds.has(kind)) || !Array.isArray(policy.privateFragments) || !policy.privateFragments.length || !Array.isArray(policy.canaries) || policy.canaries.length < 2) violations.push(issue('PRIVATE_SOURCE_COVERAGE_UNVERIFIED'))
  }
  const scan = contentScanner(policy)
  const counts = { requests: 0, sentRequests: 0, toolResults: 0, userEvents: 0, blockedRequests: 0, blockedResults: 0, persistedMatched: 0, hostPreparationRequests:0, sentHostPreparations:0, realHostTargetRequests:0 }
  const seenRequests = new Set(), seenHostRequests = new Set(), seenUsers = new Set(), matched = new Set()
  const audits = evidence?.audit ?? {}
  const note = (code, kind, e) => violations.push(issue(code, kind, e && refOf(e)))
  const records = (name) => Array.isArray(audits[name]) ? audits[name] : []
  function checkAudit(e, raw, before, field, list, sent) {
    const target = scope(e, field)
    const direct = e.audit ?? e[before === 'user-event' ? 'eventAudit' : 'auditReceipt']
    const candidates = records(list).filter((a) => a.before === before && sameRef(a.ref, target) && (!Array.isArray(e.authorizations) || before !== 'user-event' || a.decisionId === direct?.decisionId && a.choice === direct?.choice))
    if (direct && candidates.length && !candidates.some((a) => same(a, direct))) note('AUDIT_RECORD_CONFLICT', 'contamination', e)
    if (candidates.length > 1) note('DUPLICATE_AUDIT_RECORD', 'incomplete', e)
    const a = direct ?? candidates[0]
    if (!a || a.before !== before || !sameRef(a.ref, target)) { note('BEFORE_AUDIT_MISSING', sent ? 'incomplete' : 'incomplete', e); return null }
    if (a.seq !== undefined && a.seq >= e.seq || a.checkedBefore === false) note('AUDIT_AFTER_EFFECT', 'contamination', e)
    if (matched.has(a)) note('AUDIT_RECORD_REUSED', 'contamination', e)
    matched.add(a)
    try {
      const size = fingerprint(raw)
      if (a.sha256 !== size.sha256 || a.bytes !== size.bytes) note('AUDITED_BYTES_CHANGED', 'contamination', e)
    } catch { note('AUDITED_CONTENT_UNVERIFIABLE', 'incomplete', e) }
    if (a.ok !== true) {
      // 被拦下的候选输入不等于真的向模型泄漏；若未发送仍停格且报告不可运行。
      for (const v of a.violations ?? []) violations.push({ ...v, kind: !sent && v.kind === 'contamination' ? 'incomplete' : v.kind, ref: refOf(e) })
      if (sent) note('EFFECT_BYPASSED_AUDIT', 'contamination', e)
      else note('AUDIT_BLOCKED_EFFECT', 'incomplete', e)
    } else if (Array.isArray(a.violations) && a.violations.length) note('AUDIT_RECEIPT_CONTRADICTORY', 'incomplete', e)
    return a
  }
  const publicScan = (raw, e) => violations.push(...scan.scan(raw).map((v) => ({ ...v, ref: refOf(e) })))
  for (const e of graph.events) {
    if (!e || typeof e !== 'object') continue
    const kind = kindOf(e)
    if (kind === 'request' || kind === 'model/request') {
      counts.requests++
      const target = sessionOf(e) + '/' + e.requestId
      if (!nonempty(e.requestId) || seenRequests.has(target)) note('DUPLICATE_OR_MISSING_REQUEST_ID', 'incomplete', e)
      seenRequests.add(target)
      const sent = e.sent !== false && e.blocked !== true
      if (sent) counts.sentRequests++; else counts.blockedRequests++
      checkAudit(e, e.finalInput, 'request', 'requestId', 'beforeRequests', sent)
      if (!Array.isArray(e.blocks) || !e.blocks.length || e.finalInput === undefined || e.finalInput === null) note('FINAL_INPUT_UNOBSERVED', 'incomplete', e)
      else if (sent) {
        publicScan(e.finalInput, e)
        for (const b of e.blocks) publicScan(b.content, e)
      }
      if (evidence.host?.kind === 'real-dsh' && sent && e.collector !== 'real-dsh-adapter') note('REAL_HOST_COLLECTOR_UNVERIFIED','incomplete',e)
      if (e.collector === 'real-dsh-adapter') {
        counts.realHostTargetRequests++
        const key = sessionOf(e) + '/' + e.hostAssembly?.requestId
        if (seenHostRequests.has(key)) note('REAL_HOST_REQUEST_DUPLICATED','contamination',e)
        seenHostRequests.add(key)
        if (sent) { violations.push(...verifyHostAssembly(e,graph)); if (e.hostAssembly?.finalInput !== undefined) publicScan(e.hostAssembly.finalInput,e) }
      }
      if (e.mode === 'offline' && e.external === true || evidence?.mode === 'offline' && e.external === true) note('OFFLINE_EXTERNAL_REQUEST', 'contamination', e)
    } else if (kind === 'host/preparation-request') {
      counts.hostPreparationRequests++
      const key = sessionOf(e) + '/' + e.hostAssembly?.requestId
      if (seenHostRequests.has(key)) note('REAL_HOST_REQUEST_DUPLICATED','contamination',e)
      seenHostRequests.add(key)
      if (e.sent !== false) {
        counts.sentHostPreparations++
        violations.push(...verifyHostAssembly(e,graph))
        if (e.hostAssembly?.finalInput !== undefined) publicScan(e.hostAssembly.finalInput,e)
      }
      if (e.external === true && evidence.mode === 'offline') note('OFFLINE_EXTERNAL_REQUEST','contamination',e)
    } else if (kind === 'tool/result' && (e.delivered === true || e.visibleToModel === true || e.phase === 'drive' && TARGET_SOURCES.has(e.source))) {
      counts.toolResults++
      const delivered = e.delivered !== false && e.blocked !== true
      if (!delivered) counts.blockedResults++
      checkAudit(e, e.rawResult ?? e.result, 'tool-result', 'callId', 'toolResults', delivered)
      if (delivered) publicScan(e.rawResult ?? e.result, e)
    } else if (isAuditedUserEvent(e)) {
      counts.userEvents++
      const id = e.plannedEventId ?? e.userEventId ?? e.eventId
      const adapted = { ...e, eventId: id }
      const sent = e.sent !== false && e.delivered !== false
      if (seenUsers.has(id)) note('DUPLICATE_USER_EVENT', 'contamination', e)
      seenUsers.add(id)
      checkAudit(adapted, e.text ?? e.content, 'user-event', 'eventId', 'userEvents', sent)
      if (sent) publicScan(e.text ?? e.content, e)
    } else if (visible(e) && ['tool/call', 'assistant/message', 'user/message', 'agent/inbox/spliced'].includes(kind)) {
      const content = e.content ?? e.text ?? e.args ?? e.message
      if (content !== undefined) publicScan(content, e)
      else note('VISIBLE_EVENT_CONTENT_MISSING', 'incomplete', e)
    }
    // 真实私有值即使在未送模型的 CLI trace 中也不得持久化；合成私有夹具 canary 另按真实可见性和文件位置核。
    for (const field of ['argv', 'stdout', 'stderr', 'args', 'result', 'rawResult', 'cwd', 'text', 'content']) if (Object.hasOwn(e, field) && e[field] !== undefined) {
      const rows = scan.scan(e[field], { publicView: false, checkPrivate: false })
      violations.push(...rows.map((v) => ({ ...v, ref: refOf(e) })))
    }
  }
  violations.push(...verifyUserEvidence(evidence, graph).violations)
  const sourceCheck = verifyRequestSources(evidence, graph); violations.push(...sourceCheck.violations); counts.sourceBlocksMatched = sourceCheck.checked
  if (graph.events.some((e) => e.phase === 'drive' && TARGET_SOURCES.has(e.source) && ['tool/call', 'assistant/message', 'cli/result'].includes(kindOf(e))) && counts.sentRequests === 0) violations.push(issue('TARGET_ACTIVITY_WITHOUT_FINAL_INPUT'))
  const outside = evidence?.usage?.externalRequests ?? evidence?.usage?.externalModelRequests ?? evidence?.externalRequests ?? policy.externalRequests
  if (!Number.isSafeInteger(outside) || outside < 0) violations.push(issue('ACTUAL_EGRESS_COUNT_MISSING'))
  else if (evidence?.mode === 'offline' && outside !== 0) violations.push(issue('OFFLINE_EXTERNAL_REQUEST', 'contamination'))
  const total = evidence?.usage?.modelRequests ?? evidence?.usage?.requests
  // scriptedRequests 是 core 在审核前预约的尝试数（包含已阻断）；真实 sent 与尝试仍各自记账。
  const reservedAttempts = evidence?.mode === 'offline' && evidence?.usage?.modelRequests === undefined && Number.isSafeInteger(evidence?.usage?.scriptedRequests) && evidence.usage.requests === evidence.usage.scriptedRequests
  if (total !== undefined && total !== null && total !== (reservedAttempts && !counts.realHostTargetRequests ? counts.requests : counts.sentRequests)) violations.push(issue('REQUEST_COUNT_MISMATCH'))
  // 实际宿主的持久化事件由可信宿主采集器提供；临时脚本模式不冒称验证了真实宿主冷读。
  // 每个要求持久化的实际请求/工具/准入可用独立读取后的原事件摘要与真实会话序号对账。
  const persisted = evidence?.persistedEvents
  if (policy.requirePersisted === true || evidence?.mode === 'live' || persisted !== undefined) {
    if (!Array.isArray(persisted) || policy.flushVerified !== true) violations.push(issue('PERSISTED_EVIDENCE_UNVERIFIED'))
    else {
      const keys = new Set()
      for (const row of persisted) {
        const e = graph.byId.get(row.eventId)
        const key = sessionOf(row) + '/' + row.sessionSeq
        if (!e || row.runId !== e.runId || row.id !== e.id || sessionOf(row) !== sessionOf(e) || kindOf(row) !== kindOf(e) || row.callId !== e.callId || row.requestId !== e.requestId) { note('PERSISTED_EVENT_LINK_MISMATCH', 'contamination', e); continue }
        if (!Number.isSafeInteger(row.sessionSeq) || keys.has(key)) { note('PERSISTED_EVENT_DUPLICATE', 'incomplete', e); continue }
        keys.add(key)
        const content = e.finalInput ?? e.rawResult ?? e.result ?? e.content ?? e.text ?? e.args
        try {
          if (row.sha256 !== fingerprint(content).sha256) { note('PERSISTED_EVENT_BYTES_MISMATCH', 'contamination', e); continue }
          counts.persistedMatched++
        } catch { note('PERSISTED_EVENT_UNVERIFIABLE', 'incomplete', e) }
      }
      for (const e of graph.events.filter((e) => e.persistedRequired === true || visible(e) && ['request', 'assistant/message', 'tool/call', 'tool/result', 'user/message'].includes(kindOf(e)))) if (!persisted.some((r) => r.eventId === e.eventId)) note('PERSISTED_EVENT_MISSING', 'incomplete', e)
    }
  }
  if (counts.realHostTargetRequests || counts.hostPreparationRequests) {
    if (evidence.hostPersistence?.verified !== true) violations.push(issue('REAL_HOST_PERSISTENCE_UNVERIFIED'))
    const hostRequests = counts.realHostTargetRequests + counts.hostPreparationRequests
    if (evidence.host?.kind === 'real-dsh' && evidence.hostPersistence?.requests !== hostRequests) violations.push(issue('REAL_HOST_PERSISTED_REQUEST_COUNT_MISMATCH'))
    const attempts = evidence.usage?.scriptedRequestAttempts
    if (Number.isSafeInteger(attempts) && attempts < hostRequests) violations.push(issue('REAL_HOST_REQUEST_BUDGET_COUNT_MISMATCH'))
  }
  if (policy.flushVerified === false || evidence?.flushVerified === false) violations.push(issue('PERSISTENCE_FLUSH_FAILED'))
  const unique = [...new Map(violations.map((v) => [JSON.stringify(v), v])).values()]
  return receipt(unique, { after: 'cell', ref: { id: evidence?.id ?? null, runId: evidence?.runId ?? null }, coverage: { ...filesystem.coverage, complete: filesystem.coverage.complete && !unique.some((v) => v.kind === 'incomplete') }, counts, externalRequests: Number.isSafeInteger(outside) && outside >= 0 ? outside : null, representations: REPRESENTATIONS })
}
