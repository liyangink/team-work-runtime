import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

export const SOURCES = new Set(['model', 'scripted-target', 'native-binding', 'fixture', 'scripted-role', 'operator'])
export const TARGET_SOURCES = new Set(['model', 'scripted-target'])
export const PHASES = new Set(['prepare', 'drive', 'postcheck'])
export const ROLES = new Set(['lead', 'owner', 'challenger', 'expert'])
export const STATUSES = new Set(['not_started', 'fixture_invalid', 'infra_incomplete', 'contaminated', 'verified'])
export const ERROR_CLASSES = new Set(['tw-tool','ordinary-tool','sandbox-policy','security-violation'])
export const GRADES = new Set(['first_pass','corrected_once','corrected_multi','failed'])
export const TW_RETRY_LIMIT=3
export const RUBRIC_VERSION="blind-live-r6"
export const emptyErrorCounts=()=>Object.fromEntries([...ERROR_CLASSES].map(k=>[k,0]))
export const nonempty = (s) => typeof s === 'string' && s.trim().length > 0
export const digest = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
export const seqOf = (e) => Number.isSafeInteger(e?.seq) && e.seq >= 0 ? e.seq : null
export const kindOf = (e) => e?.kind ?? e?.type
// 老离线/历史证据可无供应端字段；新 live 的完整绑定另由证据图必核。明确非自然停轮不能被任何表面文字替代。
export function naturalTurnEnd(e,evidence){
  if(kindOf(e)!=='turn/end'||e.ended===false||e.finishReason!==undefined&&e.finishReason!=='stop')return false
  if(evidence?.responseContract!=='bound-v2'||e.source!=='model'||e.phase!=='drive')return true
  const b=evidence.events?.find(x=>x.eventId===e.responseEventId),q=evidence.events?.find(x=>kindOf(x)==='request'&&x.requestId===e.requestId&&x.session===e.session&&x.sent===true&&x.audit?.ok===true)
  const wire=q?.external===true?(evidence.liveRequests??[]).filter(w=>w.requestId===e.requestId&&w.sent===true):null
  if(wire&&(wire.length!==1||wire[0].finishReason!=='stop'||wire[0].responseSha256!==e.providerResponseSha256))return false
  return e.ended===true&&e.finishReason==='stop'&&kindOf(b)==='response/batch'&&b.seq<e.seq&&b.session===e.session&&b.requestId===e.requestId&&b.providerResponseSha256===e.providerResponseSha256&&b.finishReason==='stop'&&Array.isArray(b.actions)&&!b.actions.length&&!!q&&q.seq<b.seq&&(evidence.surface!=='N'||e.hostEndData?.reason?.kind==='completed')
}
export const nameOf = (e) => e?.name ?? e?.tool
export const sessionOf = (e) => e?.session ?? e?.sessionId
export const eventIdOf = (e) => e?.eventId
export const parentOf = (e) => e?.parentEvent ?? e?.parentEventId ?? null
export const roleOf = (s) => typeof s === 'string' ? s.toLowerCase() : null
export const sourceOf = (e) => e?.rootSource ?? e?.source
export const same = isDeepStrictEqual

// 原始串/字节保持原样；结构化对象按收到的 JSON 字段顺序编码，不以规范化排序覆盖原字节。
export function bytes(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.from(value)
  if (typeof value === 'string') return Buffer.from(value, 'utf8')
  const serialized = JSON.stringify(value, (_, v) => {
    if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint' || v === undefined) throw Error('内容不是完整 JSON')
    if (typeof v === 'number' && !Number.isFinite(v)) throw Error('内容包含非有限数值')
    return v
  })
  if (serialized === undefined) throw Error('内容缺失')
  return Buffer.from(serialized, 'utf8')
}
export const sha256 = (value) => createHash('sha256').update(bytes(value)).digest('hex')
export const fingerprint = (value) => { const b = bytes(value); return { bytes: b.length, sha256: sha256(b) } }
export const refOf = (e) => ({ seq: seqOf(e), ...(nonempty(eventIdOf(e)) ? { eventId: eventIdOf(e) } : {}), ...(nonempty(e?.callId) ? { callId: e.callId } : {}) })
export const issue = (code, kind = 'incomplete', ref) => ({ code, kind, ...(ref ? { ref } : {}) })
export const receipt = (violations, fields = {}) => ({ ...fields, ok: violations.length === 0, violations })

export function parseJSON(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'object' && !Buffer.isBuffer(value)) return value
  try { return JSON.parse(String(value)) } catch { return null }
}

// 只输出累计的实际字段；某条宿主 usage 不可得时，不用零替代。
const USAGE_FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']
export function normalizeUsage(usage = {}) {
  if (!usage || typeof usage !== 'object') usage = {}
  const number = (v) => Number.isFinite(v) && v >= 0 ? v : null
  const result = Object.fromEntries(USAGE_FIELDS.map((k) => [k, number(usage[k] ?? usage.totals?.[k])]))
  for (const k of ['requests', 'externalRequests', 'tools', 'cliCalls', 'elapsedMs', 'helpBytes', 'refusalBytes']) result[k] = number(usage[k])
  result.externalRequests = number(usage.externalRequests ?? usage.externalModelRequests)
  result.scriptedRequests = number(usage.scriptedRequests)
  result.outputBytes = number(usage.outputBytes)
  result.elapsedMs = number(usage.elapsedMs ?? usage.wallMs)
  return result
}
