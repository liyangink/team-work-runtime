import { contentScanner } from './content.mjs'
import { actualResult, operationOf } from './evidence.mjs'
import { digest, fingerprint, kindOf, nonempty, normalizeUsage, roleOf, ROLES, SOURCES, STATUSES, TARGET_SOURCES, GRADES, ERROR_CLASSES, TW_RETRY_LIMIT, RUBRIC_VERSION } from './shared.mjs'

const safeToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : null
const safeCase = (id) => typeof id === 'string' && /^(?:[AMERX]\d{2}|OFF-[a-z0-9-]+)$/.test(id) ? id : 'unknown-case'
const alias = (kind, value) => nonempty(value) ? kind + '-' + fingerprint(value).sha256.slice(0, 24) : null
const integer = (v) => Number.isSafeInteger(v) && v >= 0 ? v : null
const safeGrade=g=>GRADES.has(g)?g:null
const safeErrorClass=c=>ERROR_CLASSES.has(c)?c:null
const retryStats=r=>({rubricVersion:r?.rubricVersion===RUBRIC_VERSION?RUBRIC_VERSION:null,twRetryCount:integer(r?.twRetryCount),twRequiredRetries:integer(r?.twRequiredRetries),twRetryLimit:TW_RETRY_LIMIT,twRetryExceeded:typeof r?.twRetryExceeded==='boolean'?r.twRetryExceeded:null,twRetryAttempts:Array.isArray(r?.twRetryAttempts)?r.twRetryAttempts.map(safeRef):[],errorCounts:Object.fromEntries([...ERROR_CLASSES].map(k=>[k,integer(r?.errorCounts?.[k])]))})
function safeRef(ref) {
  if (!ref || typeof ref !== 'object') return null
  const r = {}
  if (integer(ref.seq) !== null) r.seq = ref.seq
  if (nonempty(ref.eventId)) r.eventId = alias('event', ref.eventId)
  if (nonempty(ref.callId)) r.callId = alias('call', ref.callId)
  if (nonempty(ref.requestId)) r.requestId = alias('request',ref.requestId)
  if (digest(ref.pathSha256)) r.pathSha256 = ref.pathSha256
  if (integer(ref.block) !== null) r.block = ref.block
  if (nonempty(ref.assertion)) r.assertion = alias('assertion', ref.assertion)
  return r
}
const safeViolation = (v) => ({ code: safeToken(v?.code) ?? 'UNSPECIFIED_VIOLATION', kind: ['behavior', 'contamination', 'incomplete'].includes(v?.kind) ? v.kind : 'incomplete', ...(v?.ref ? { ref: safeRef(v.ref) } : {}),...(safeErrorClass(v?.errorClass)?{errorClass:safeErrorClass(v.errorClass)}:{}) })
const safeBranchId = (v) => safeToken(v) ?? alias('branch', v)
const summarizeAfter = (a) => ({ complete: a?.coverage?.complete === true, filesChecked: integer(a?.coverage?.filesChecked), directoriesChecked: integer(a?.coverage?.directoriesChecked), bytesChecked: integer(a?.coverage?.bytesChecked), linksChecked: integer(a?.coverage?.linksChecked), protectedChecked: integer(a?.coverage?.protectedChecked), privateSourcesChecked: integer(a?.coverage?.privateSourcesChecked), privateFragments: integer(a?.coverage?.privateFragments), rootsChecked: integer(a?.coverage?.rootsChecked), externalRequests: integer(a?.externalRequests), counts: Object.fromEntries(['requests', 'sentRequests', 'toolResults', 'userEvents', 'blockedRequests', 'blockedResults', 'persistedMatched', 'sourceBlocksMatched', 'hostPreparationRequests', 'sentHostPreparations', 'realHostTargetRequests'].map((k) => [k, integer(a?.counts?.[k])])) })

function failureReport(evidence, result, code, extra = []) {
  // 无法核验或污染时只出分类，不回显疑似原文、匹配值、路径、栈或未经核验的回执。
  return { exportStatus: 'classified-only', evidence: { id: safeCase(result?.id ?? evidence?.id), runId: alias('run', evidence?.runId), audit: { complete: false } }, result: {
    id: safeCase(result?.id ?? evidence?.id), runId: alias('run', evidence?.runId), runStatus: STATUSES.has(result?.runStatus) ? result.runStatus : 'infra_incomplete', grade:result?.grade==='failed'?'failed':null,...retryStats(result),
    errorOrigins: [], branchEvidence: [], modelAvoided: [], violations: [...new Set([code, ...extra.map((v) => safeToken(v?.code)).filter(Boolean)])].map((code) => ({ code })), usage: normalizeUsage(evidence?.usage), reason: '原证据有污染或无法完整核验，仅导出分类', evidenceRefs: []
  } }
}

/** 先核原证据审计，再按白名单导出；不把改过的 prompt/回执或凭证当作原始证据。 */
export function exportReport(evidence, result) {
  const policy = evidence?.auditPolicy ?? {}, scanner = contentScanner(policy)
  const after = evidence?.audit?.after ?? evidence?.auditAfter ?? (evidence?.audit?.coverage ? evidence.audit : null)
  const finishFailure = (code, extra) => {
    const candidate = failureReport(evidence, result, code, extra)
    const hits = scanner.scan(candidate)
    if (hits.length) return { exportStatus: 'classified-only', evidence: null, result: { runStatus: 'contaminated', grade: null, reason: '脱敏导出核验未通过', violations: [{ code: 'EXPORT_BLOCKED' }] } }
    return candidate
  }
  if (result?.id !== evidence?.id || result?.runId !== evidence?.runId) return finishFailure('EXPORT_IDENTITY_MISMATCH')
  if (result.runStatus === 'contaminated' || result.runStatus === 'infra_incomplete' || !after || after.after !== 'cell' || after.ref?.id !== evidence.id || after.ref?.runId !== evidence.runId || after.coverage?.complete !== true) return finishFailure('RAW_AUDIT_UNVERIFIED', result.violations ?? [])
  try {
    // 逐项原样匹配结果对象；原回执、私有策略与已知私有源仍留可信域，不进入导出。
    const hits = scanner.scan(result)
    if (hits.length) return finishFailure('RAW_RESULT_SENSITIVE', hits)
    const id = safeCase(result.id), runId = alias('run', result.runId)
    const origins = (result.errorOrigins ?? []).map((o) => ({ errorOrigin: ['natural', 'fixture', 'planned', 'host', 'guard'].includes(o.errorOrigin) ? o.errorOrigin : null,errorClass:safeErrorClass(o.errorClass), source: SOURCES.has(o.source) ? o.source : null, rootSource: SOURCES.has(o.rootSource) ? o.rootSource : null,
      code: safeToken(o.code), issues: Array.isArray(o.issues) ? o.issues.map((i) => ({ rule: safeToken(i?.rule), flag: safeToken(i?.flag) })) : [], reasonCount: Array.isArray(o.reasons) ? o.reasons.length : null,
      operation: safeToken(o.operation), ...(o.recoverableBlocker === true ? { recoverableBlocker: true, rejection: false } : {}), step: safeBranchId(o.step), evidenceRef: safeRef(o.evidenceRef), attemptRef:safeRef(o.attemptRef),retryRef:safeRef(o.retryRef),retryRequestRef:safeRef(o.retryRequestRef),correctionRef: safeRef(o.correctionRef),correctionRequestRef:safeRef(o.correctionRequestRef), fixRef: safeRef(o.fixRef) }))
    const branches = (result.branchEvidence ?? []).map((b) => ({ branchId: safeBranchId(b.branchId), step: safeBranchId(b.step), purpose: safeToken(b.purpose), status: safeToken(b.status), source: SOURCES.has(b.source) || b.source === 'avoided' ? b.source : null, rootSource: SOURCES.has(b.rootSource) ? b.rootSource : null, directByTarget: b.directByTarget === true, evidenceRefs: (b.evidenceRefs ?? []).map(safeRef) }))
    const projection = {
      exportStatus: 'verified', evidence: { id, runId, caseVersion: safeToken(evidence.caseVersion), packageDigest: digest(evidence.packageDigest) ? evidence.packageDigest : null, actor: ROLES.has(roleOf(evidence.actor)) ? roleOf(evidence.actor) : null, surface: ['N', 'T'].includes(evidence.surface) ? evidence.surface : null, mode: ['offline', 'live'].includes(evidence.mode) ? evidence.mode : null,
        audit: summarizeAfter(after), events: (evidence.events ?? []).map((e) => {
          const op = operationOf(e), raw = e.finalInput ?? e.rawResult ?? e.result ?? e.text ?? e.content ?? e.args
          return { ref: safeRef(e), parentEvent: alias('event', e.parentEvent ?? e.parentEventId), session: alias('session', e.session ?? e.sessionId), parentSession: alias('session', e.parentSession), key: alias('key', e.key), wave: alias('wave', e.wave), kind: safeToken(kindOf(e)), source: SOURCES.has(e.source) ? e.source : null, rootSource: SOURCES.has(e.rootSource) ? e.rootSource : null, phase: safeToken(e.phase), command:safeToken(op.command),code:safeToken(actualResult(e)?.code??e.code),...(safeErrorClass(e.errorClass??actualResult(e)?.errorClass)?{errorClass:safeErrorClass(e.errorClass??actualResult(e)?.errorClass)}:{}), ...(raw !== undefined ? fingerprint(raw) : {}) }
        }) }, result: { id, runId, runStatus: STATUSES.has(result.runStatus) ? result.runStatus : 'infra_incomplete', grade:safeGrade(result.grade),...retryStats(result),...(result.visibilityEvidence ? { visibilityEvidence: { ok: result.visibilityEvidence.ok === true, checked: integer(result.visibilityEvidence.checked), required: integer(result.visibilityEvidence.required), available: integer(result.visibilityEvidence.available), consumed: integer(result.visibilityEvidence.consumed), deferred: integer(result.visibilityEvidence.deferred) } } : {}), targetSource: TARGET_SOURCES.has(result.targetSource) ? result.targetSource : null, observedOperations: (result.observedOperations ?? []).map((o) => ({ command: safeToken(o.command), query: o.query && typeof o.query === 'object' ? Object.fromEntries(Object.entries(o.query).map(([k, v]) => [k, safeToken(v)])) : null, source: SOURCES.has(o.source) ? o.source : null, rootSource: SOURCES.has(o.rootSource) ? o.rootSource : null, phase: safeToken(o.phase), entry: safeToken(o.entry), refused:o.refused===true,...(safeErrorClass(o.errorClass)?{errorClass:safeErrorClass(o.errorClass)}:{}),evidenceRef: safeRef(o.evidenceRef) })), errorOrigins: origins, branchEvidence: branches, modelAvoided: (result.modelAvoided ?? []).map((b) => ({ branchId: safeBranchId(b.branchId), source: TARGET_SOURCES.has(b.source) ? b.source : null, evidenceRef: safeRef(b.evidenceRef) })), violations: (result.violations ?? []).map(safeViolation), usage: normalizeUsage(result.usage), reason: typeof result.reason === 'string' ? result.reason : '已按独立证据判定', evidenceRefs: (result.evidenceRefs ?? []).map(safeRef) }
    }
    const exported = scanner.scan(projection)
    if (exported.length) return finishFailure('EXPORT_SENSITIVE', exported)
    return projection
  } catch { return finishFailure('EXPORT_CONTENT_UNVERIFIABLE') }
}
