// 将发送前的准入摘要与退出后实际来源事件对账；静态源限可信冻结/初始业务输入，动态源必须来自原事件。
import { digest, fingerprint, issue, kindOf, nonempty, refOf, same, sessionOf, TARGET_SOURCES } from './shared.mjs'

const STATIC = new Map([['frozen/l0', 'l0'], ['frozen/tool-definitions', 'tool-schemas'], ['frozen/skill-catalog', 'skill-catalog'], ['guard/public-boundary', 'system'], ['user/initial', 'user-message']])
const content = (e) => e?.publicResult ?? e?.result ?? e?.text ?? e?.content
const prior = (e, request) => e && e.seq < request.seq && e.runId === request.runId && e.id === request.id
const target = (e, request) => prior(e, request) && sessionOf(e) === sessionOf(request)
function notificationVerified(e, graph) {
  return e?.source === 'scripted-role' && e.notificationVerified === true && Array.isArray(e.proofEvents) && e.proofEvents.length > 0 && e.proofEvents.every((id) => {
    const actual = graph.byId.get(id)
    return actual && actual.seq < e.seq && (kindOf(actual) === 'terminal/delivery' && actual.result?.admitted === true || kindOf(actual) === 'tool/result' && actual.result?.accepted === true && ['deliver', 'review'].includes(actual.command))
  })
}

export function verifyRequestSources(evidence, graph, { beforeSend = false } = {}) {
  const violations = [], requests = graph.events.filter((e) => ['request', 'model/request'].includes(kindOf(e)) && e.sent !== false && e.blocked !== true)
  if (!requests.length) return { violations, checked: 0 }
  const staticRows = evidence.inputSources, publicRefs = evidence.publicSourceIds
  // 正式固定矩阵必须具备实际独立来源清单；合成判分自检亦可显式启用这一核对。
  if (!Array.isArray(staticRows) || !Array.isArray(publicRefs)) return { violations: evidence.caseVersion === 'blind-v1' ? [issue('INPUT_SOURCE_INVENTORY_MISSING')] : [], checked: 0 }
  const statics = new Map(), publicSet = new Set(publicRefs)
  for (const row of staticRows) {
    if (!nonempty(row?.sourceId) || statics.has(row.sourceId) || !digest(row.sha256) || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || STATIC.get(row.sourceId) !== row.kind && !(row.kind === 'frozen-prompt' && /^dispatch\/[0-9a-f]{64}$/.test(row.sourceId))) { violations.push(issue('STATIC_INPUT_SOURCE_INVALID')); continue }
    statics.set(row.sourceId, row)
  }
  if (evidence.caseVersion === 'blind-v1' && [...STATIC.keys()].some((id) => !statics.has(id))) violations.push(issue('STATIC_INPUT_SOURCE_MISSING'))
  if (publicSet.size !== publicRefs.length || publicRefs.some((id) => !graph.byId.has(id) || graph.byId.get(id).phase !== 'prepare')) violations.push(issue('PUBLIC_HISTORY_SOURCE_INVENTORY_INVALID'))
  let checked = 0
  for (const request of requests) {
    if (!Array.isArray(request.blocks)) continue
    if (evidence.caseVersion === 'blind-v1' && [...statics.keys()].some((id) => !request.blocks.some((b) => b.sourceId === id))) violations.push(issue('REQUIRED_STATIC_INPUT_BLOCK_MISSING', 'incomplete', refOf(request)))
    for (const [i, b] of request.blocks.entries()) {
      let ok = false
      try {
        const declared = statics.get(b.sourceId), e = graph.byId.get(b.sourceId) ?? (b.sourceId?.endsWith('/refusal') ? graph.byId.get(b.sourceId.slice(0, -8)) : null)
        if (declared) {
          const size = fingerprint(b.content)
          ok = !e && declared.kind === b.kind && declared.bytes === size.bytes && declared.sha256 === size.sha256
          if (b.kind === 'frozen-prompt') ok = ok && evidence.sessionIdentity?.sessionId === sessionOf(request) && [evidence.frozenPrompt?.prompt, evidence.frozenPrompt?.promptFull].includes(b.content)
        } else if (target(e, request)) {
          const history = e.phase === 'prepare'
          if (history && !publicSet.has(e.eventId)) ok = false
          else if (['tool-result', 'tool/result'].includes(b.kind)) ok = kindOf(e) === 'tool/result' && (history || e.delivered === true && e.audit?.ok === true) && same(b.content, content(e))
          else if (['tool-call', 'tool/call'].includes(b.kind)) ok = kindOf(e) === 'tool/call' && TARGET_SOURCES.has(e.source) && same(b.content, { name: e.name ?? e.tool, args: e.args, callId: e.callId })
          else if (['assistant-message', 'assistant/message'].includes(b.kind)) ok = kindOf(e) === 'assistant/message' && (history ? e.source === 'scripted-role' : TARGET_SOURCES.has(e.source)) && same(b.content, e.text ?? e.content)
          else if (['user-message', 'user/message', 'user-event'].includes(b.kind)) ok = kindOf(e) === 'user/message' && e.source === 'operator' && e.audit?.ok === true && (!Array.isArray(e.authorizations) || e.authorizations.every((p) => p.audit?.ok === true)) && (e.sent === true || beforeSend && history && e.audit.planProof?.kind === 'initial-history') && same(b.content, e.text ?? e.content)
          else if (b.kind === 'coordination') {
            if (history && kindOf(e) === 'tool/result' && e.source === 'fixture' && b.content?.source === 'fixture') ok = same(b.content.result, content(e)) && (b.content.argv !== undefined ? same(b.content.argv, e.args?.args ?? e.argv) : b.content.tool === e.name && same(b.content.args, e.args))
            else if (kindOf(e) === 'member/notification') ok = notificationVerified(e, graph) && same(b.content, e.content)
          }
        }
        // 真实成员的公开历史拒绝可能由其实际父级可信构造；只准明确预标的原结果、且原身份与当前任务关联，不凭相似 argv 认领。
        if (!ok && prior(e, request) && e.phase === 'prepare' && publicSet.has(e.eventId) && kindOf(e) === 'tool/result' && e.source === 'fixture' && sessionOf(e) === evidence.sessionIdentity?.parentSessionId) {
          if (['tool-result', 'tool/result'].includes(b.kind)) ok = same(b.content, content(e))
          else if (b.kind === 'coordination' && b.content?.source === 'fixture') ok = same(b.content.result, content(e)) && (b.content.argv !== undefined ? same(b.content.argv, e.args?.args ?? e.argv) : b.content.tool === e.name && same(b.content.args, e.args))
        }
      } catch { ok = false }
      if (!ok) violations.push(issue('REQUEST_BLOCK_ACTUAL_SOURCE_MISMATCH', 'contamination', { ...refOf(request), block: i }))
      else checked++
    }
  }
  return { violations, checked }
}
