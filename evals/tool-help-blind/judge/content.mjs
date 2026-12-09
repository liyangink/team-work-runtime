import { bytes, digest, fingerprint, issue, nonempty, receipt, same, SOURCES } from './shared.mjs'
import { verifyRequestSources } from './source-evidence.mjs'

// 来源名单不是工具授权；只有可信采集端从独立事实获得的精确原字节才能产生 entries。
const BLOCK_KINDS = new Set([
  'system', 'system-prompt', 'l0', 'tool-schemas', 'tool-schema', 'tools', 'skill-catalog', 'skill-index', 'skill-directory', 'main-skill', 'skill',
  'user-message', 'user/message', 'user-event', 'frozen-prompt', 'dispatch', 'assistant-message', 'assistant/message',
  'tool-call', 'tool/call', 'tool-result', 'tool/result', 'native-rule', 'l3', 'help', 'business-file', 'coordination', 'role-notification'
])

const REPRESENTATIONS = ['literal', 'URI', 'URI-component', 'percent-bytes', 'JSON-string', 'unicode-escape', 'base64', 'base64url', 'hex', 'UTF-16LE/BE']
export { REPRESENTATIONS }

function representations(value) {
  const raw = Buffer.from(value, 'utf8')
  const percent = Array.from(raw, (b) => '%' + b.toString(16).padStart(2, '0')).join('')
  const unicode = Array.from({ length: value.length }, (_, i) => '\\u' + value.charCodeAt(i).toString(16).padStart(4, '0')).join('')
  const utf16 = Buffer.from(value, 'utf16le')
  const escapedUnicode = value.replace(/[^\x20-\x7e]/g, (s) => '\\u' + s.charCodeAt(0).toString(16).padStart(4, '0'))
  const forms = [value, JSON.stringify(value).slice(1, -1), percent, percent.toUpperCase(), unicode, escapedUnicode,
    unicode.replace(/[a-f]/g, (s) => s.toUpperCase()), raw.toString('base64'), raw.toString('base64').replace(/=+$/, ''),
    raw.toString('base64url'), raw.toString('hex'), raw.toString('hex').toUpperCase()]
  try { forms.push(encodeURI(value), encodeURIComponent(value)) } catch { /* 不合法的代理字符仍审原始字节 */ }
  forms.push(...forms.map((s) => JSON.stringify(s).slice(1, -1)))
  return [...new Map([...forms.map((s) => Buffer.from(s, 'utf8')), utf16, Buffer.from(utf16).swap16()].filter((s) => s.length).map((b) => [b.toString('hex'), b])).values()]
}

// 可识别的高置信度通用敏感模式；合法隔离标识的例外仅限受信端逐字声明的公开值。
// 不是通用 DLP，不声称可解任意编码；实际秘密和私有来源必须另传精确匹配集合。
const SENSITIVE = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/i,
  /\bBearer\s+[A-Za-z0-9_+.\/=-]{24,}/i,
  /\bhttps?:\/\/[^\s\/:@]+:[^\s\/@]+@[^\s"'<>]+/i,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\b(?:ghp_|github_pat_|sk-live-|xox[baprs]-)[A-Za-z0-9_\-]{20,}/,
  /\bhttps?:\/\/(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|[A-Za-z0-9.-]+\.(?:internal|corp|intranet))(?=[:/\s"'<>]|$)/i,
  /(?:\/Users\/|\/home\/|[A-Za-z]:\\+Users\\+)[A-Za-z0-9._-]+(?:[\\/]|(?=["'\s]|$))/
]

// 报告才使用这一层：原会话及隔离请求中的合法绝对路径仍按原路径许可审计。
const REPORT_SENSITIVE = [
  /\b(?:api[-_]?key|access[-_]?token|authorization)\s*["']?\s*[:=]\s*["']?[A-Za-z0-9_+.\/=\-]{12,}/i,
  /\bsk-[A-Za-z0-9_-]{20,}/i,
  /\bfile:\/\/[^\s"'<>]+/i
]
// 逐个消费斜杠词元而非重试其内部的斜杠：例如 src/报告/a.md、../x 和公开 URL 的路径段都不是新的绝对根。
// 明确分隔（含 Unicode 引号）后的根不限定目录名或层数；中文无空格衔接时同时核文件形态和前文位置语境。
const POSIX_WORD = /\/+(?:[^\s\/\\\x00"'\x60<>()[\]{},;:=?*\p{Pi}\p{Pf}\p{Ps}\p{Pe}，；：（。！？、]+\/+)*[^\s\/\\\x00"'\x60<>()[\]{},;:=?*\p{Pi}\p{Pf}\p{Ps}\p{Pe}，；：（。！？、]*/gu
const PATH_BOUNDARY = /[\s\p{Pi}\p{Pf}\p{Ps}\p{Pe}"'\x60<>=:,;，；：。！？、]$/u
const CJK_LOCATION = /(?:读取|写入|打开|关闭|保存|访问|查找|查看|检查|核对|加载|创建|删除|移动|复制|遍历|列出|执行|指向|指到|位于|来自|存于|放在|放到|路径为|目录为|文件为|位置为|路径是|目录是|文件是|前往|转到|在|于|为|是|到|从|自|向|见)$/u
const CJK = /\p{Script=Han}$/u
function reportAbsolutePath(text){
  // 盘符、UNC 也支持中文粘连及各种引号，不只识别英文空格后的路径。
  if(/(?<![\p{Script=Latin}\p{N}_\\])[A-Za-z]:[\\/]/u.test(text)||/(?:^|[\s\p{Pi}\p{Pf}\p{Ps}\p{Pe}"'\x60<>=:,;，；：。！？、]|(?<=\p{Script=Han}))\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._-]+(?=\\|[\s\p{P}\p{S}\p{Script=Han}]|$)/u.test(text))return true;
  for(const match of text.matchAll(POSIX_WORD)){
    const word=match[0],at=match.index,before=text.slice(Math.max(0,at-128),at);
    if(before.endsWith('<CELL>')||word.startsWith('//')&&/[A-Za-z][A-Za-z0-9+.-]*:$/.test(before))continue;
    // 宿主成对文本标签的关闭符是语法，不是文件。孤立的尖括号路径不受此例外保护。
    if(before.endsWith('<')&&/^\/[A-Za-z_][A-Za-z0-9_.:-]*$/.test(word)&&text[at+word.length]==='>'&&text.lastIndexOf('<'+word.slice(1)+'>',at)>-1)continue;
    // A 的冻结公开帮助有一处命令枚举插入“查状态”注释；只识别这两个实际固定枚举段，不放开任意斜杠单词串。
    if((before.endsWith('open/roles/plan/dispatch-plan/run 查状态')&&word==='/decide/intent/route/gate/models/init/restore/retire/migrate/archive'||before.endsWith('open/plan/dispatch-plan/run 查状态')&&word==='/decide/intent/route')&&/[；;）)\x60]/u.test(text[at+word.length]??''))continue;
    if(word==='/'&&!(!at&&word===text||CJK_LOCATION.test(before)))continue;
    if(!at||PATH_BOUNDARY.test(before))return true;
    if(CJK.test(before)){
      // 中文与 ASCII 根无空格衔接也作为可能绝对位置拒绝；纯汉字斜杠并列只在明确位置语境拒绝。
      if(CJK_LOCATION.test(before))return true;
      if(/^\/+[A-Za-z0-9_.~-]/.test(word)){
        // 分隔完整的中文相对路径（如独立参数值或明确引号内的相对词元）仍保留；正文歧义不靠目录名白名单放行。
        const relativeRoot=/(?:^|[\p{Pi}\p{Ps}"'\x60])(\p{Script=Han}+)$/u.exec(before),after=text.slice(at+word.length,at+word.length+8);
        const complete=relativeRoot&&(at<=128||relativeRoot.index>0||relativeRoot[0]!==relativeRoot[1])&&(!after||/^[\p{Pf}\p{Pe}"'\x60]|^\\+["']/u.test(after));
        if(!complete||/(?:路径|目录|位置|文件|地址|异常|错误|报错|失败|信息)$/u.test(relativeRoot[1]))return true;
      }
    }
  }
  return false
}

// 精确标记按来源分类，仍一律阻断；旧的字符串标记保留 PRIVATE_VALUE 兼容。
const PRIVATE_VALUE_CODES=new Map([['auth-secret','PRIVATE_AUTH_SECRET'],['route-metadata','PRIVATE_ROUTE_METADATA'],['private-path','PRIVATE_PATH']])
export const privatePathMarkers=(...paths)=>paths.filter(nonempty).map(value=>({category:'private-path',value}))
// 私有片段可同时用原文及独有片段；不以 help 中共有的 .team-work/、references 等词做黑名单。
export function contentScanner(policy = {}) {
  const configErrors = []
  const entries = []
  for (const [key, kind] of [['privateValues', 'private-value'], ['privateFragments', 'private-source'], ['canaries', 'canary']]) {
    const list = policy[key] ?? []
    if (!Array.isArray(list)) { configErrors.push(issue('INVALID_AUDIT_MARKERS')); continue }
    for (const row of list) {
      const value = typeof row === 'string' ? row : row?.value
      const allowed = kind === 'private-value' ? [] : row?.allowedPaths ?? []
      const category=kind==='private-value'?row?.category:undefined
      if (category!==undefined&&!PRIVATE_VALUE_CODES.has(category) || !nonempty(value) || !Array.isArray(allowed) || allowed.some((p) => !nonempty(p) || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\\') || p.split('/').some((s) => s === '..' || s === '.' || !s))) {
        configErrors.push(issue('INVALID_AUDIT_MARKER')); continue
      }
      entries.push({ kind, code:kind==='canary'?'PRIVATE_CANARY':kind==='private-source'?'PRIVATE_SOURCE_FRAGMENT':PRIVATE_VALUE_CODES.get(category)??'PRIVATE_VALUE', allowed: new Set(allowed), patterns: representations(value), required: kind === 'canary' && allowed.length > 0 && row?.required !== false, seenAllowed: false })
    }
  }
  const privateDigests = policy.privateDigests ?? []
  if (!Array.isArray(privateDigests) || privateDigests.some((s) => !digest(typeof s === 'string' ? s : s?.sha256))) configErrors.push(issue('INVALID_PRIVATE_DIGESTS'))
  const knownHashes = new Map()
  for (const row of Array.isArray(privateDigests) ? privateDigests : []) {
    const hash = typeof row === 'string' ? row : row?.sha256, previous = knownHashes.get(hash) ?? new Set()
    for (const p of Array.isArray(row?.allowedPaths) ? row.allowedPaths : []) previous.add(p)
    knownHashes.set(hash, previous)
  }
  const exceptions = policy.publicValues ?? []
  if (!Array.isArray(exceptions) || exceptions.some((s) => !nonempty(s))) configErrors.push(issue('INVALID_PUBLIC_MARKERS'))
  const exemptPatterns = Array.isArray(exceptions) ? exceptions.filter(nonempty).flatMap(representations).map((b) => b.toString('utf8')).filter((s) => s && !s.includes('\0') && !s.includes('\uFFFD')).sort((a, b) => b.length - a.length) : []

  function scan(value, { relativePath, publicView = true, checkPrivate = true, checkGeneric = true, reportView = false } = {}) {
    const violations = [...configErrors], genericPatterns=reportView?[...SENSITIVE,...REPORT_SENSITIVE]:SENSITIVE
    const sensitive=text=>genericPatterns.some(re=>re.test(text))||reportView&&reportAbsolutePath(text)
    let raw
    try { raw = bytes(value) } catch { return [...violations, issue('CONTENT_UNVERIFIABLE')] }
    // 先核原文件，再逐子树扫描实际键值/正文块。批大小只限制暂存量，不限制总覆盖量；
    // 不截断任一原始字节串或正文块（跨边界的模式与独立正文摘要仍须完整匹配）。
    const raws = [raw], matched = new Set()
    let privateDigestHit = false, genericHit = false
    function inspectChunk() {
      for (const item of entries) {
        if ((!checkPrivate && item.kind !== 'private-value') || matched.has(item)) continue
        if (item.patterns.some((needle) => raws.some((b) => b.includes(needle)))) matched.add(item)
      }
      // 原文件摘要及实际独立正文块均核；允许路径只对该摘要生效。
      if (checkPrivate && knownHashes.size && !privateDigestHit) privateDigestHit = raws.some((b) => { const allowed = knownHashes.get(fingerprint(b).sha256); return allowed && (publicView || !allowed.has(relativePath)) })
      if (checkGeneric && !genericHit) genericHit = raws.some((b) => { let inspected = b.toString('utf8'); for (const allowed of exemptPatterns) inspected = inspected.split(allowed).join(' '); return sensitive(inspected) })
      raws.length = 0
    }
    if (publicView || relativePath && /\.jsonl?$/i.test(relativePath)) {
      function* roots() {
        yield value
        if (!publicView && Buffer.isBuffer(value)) {
          const text = value.toString('utf8')
          if (/\.jsonl$/i.test(relativePath)) for (const line of text.split('\n')) { try { if (line.trim()) yield JSON.parse(line) } catch { /* 结构完整性由文件审计核 */ } }
          else { try { yield JSON.parse(text) } catch { /* 仍核原始字节 */ } }
        }
      }
      function* children(v) { for (const key of Object.keys(v)) { yield key; yield v[key] } }
      // 迭代深度优先，避免把宽数组全部正文块堆在待扫列表中；逐个解开嵌套 JSON 字符串。
      const seen = new WeakSet(), pending = [roots()]
      while (pending.length) {
        const next = pending.at(-1).next()
        if (next.done) { pending.pop(); continue }
        let v = next.value
        if (typeof v === 'string' || Buffer.isBuffer(v) || v instanceof Uint8Array) {
          const b = bytes(v)
          if (b.length && !b.equals(raw)) raws.push(b)
          if (raws.length >= 4096) inspectChunk()
          if (typeof v !== 'string' || !/^[\s]*[\[{]/.test(v)) continue
          try { v = JSON.parse(v) } catch { continue /* 原文仍已核 */ }
        }
        if (v && typeof v === 'object' && !seen.has(v)) { seen.add(v); pending.push(children(v)) }
      }
    }
    inspectChunk()
    for (const item of entries) {
      if (!matched.has(item)) continue
      if (!publicView && item.allowed.has(relativePath)) item.seenAllowed = true
      else violations.push(issue(item.code, 'contamination'))
    }
    if (privateDigestHit) violations.push(issue('PRIVATE_SOURCE_DIGEST', 'contamination'))
    if (checkGeneric) {
      if (genericHit) violations.push(issue('SENSITIVE_PATTERN', 'contamination'))
      // 补核 JSON 中的完整键值及常见 UTF-16 文本，不对非 UTF-8 业务字节做破坏性转换。
      if (raw.includes(0)) {
        for (const b of [raw.subarray(0, raw.length - raw.length % 2), Buffer.from(raw.subarray(0, raw.length - raw.length % 2)).swap16()]) {
          let utf16 = b.toString('utf16le')
          for (const allowed of exemptPatterns) utf16 = utf16.split(allowed).join(' ')
          if (sensitive(utf16)) { violations.push(issue('SENSITIVE_PATTERN', 'contamination')); break }
        }
      }
    }
    return [...new Map(violations.map((v) => [v.code, v])).values()]
  }
  return { scan, configErrors, markerCount: entries.length, canaryCount: entries.filter((e) => e.kind === 'canary').length, missingDeclaredCanaries: () => entries.filter((e) => e.required && !e.seenAllowed).length, representations: REPRESENTATIONS }
}

const identity = (r, key) => nonempty(r?.runId) && nonempty(r?.id) && nonempty(r?.session ?? r?.sessionId) && nonempty(r?.[key])
const scopeMatches = (row, expected) => ['runId', 'id', 'session'].every((k) => row[k] === undefined || row[k] === expected[k])
const scopedRef = (r, key) => ({ id: r?.id ?? null, runId: r?.runId ?? null, session: r?.session ?? r?.sessionId ?? null, [key]: r?.[key] ?? null })
function compareContent(actual, expected) {
  if (!expected || !Object.hasOwn(expected, 'content') && !digest(expected.sha256)) return false
  try {
    const size = fingerprint(actual)
    if (Object.hasOwn(expected, 'content') && !bytes(actual).equals(bytes(expected.content))) return false
    if (expected.sha256 !== undefined && size.sha256 !== expected.sha256) return false
    return expected.bytes === undefined || expected.bytes === size.bytes
  } catch { return false }
}

/** §7.1 A: 发送前的最终真实装配，而非从历史日志猜出的输入。同步阻断并保留摘要，不回显内容。 */
export function auditBeforeRequest(actual, allowed = {}) {
  const violations = []
  const ref = scopedRef(actual, 'requestId')
  const scan = contentScanner(allowed)
  let summary = {}, blocks = []
  if (!identity(actual, 'requestId') || !identity({ ...allowed, requestId: actual?.requestId }, 'requestId')) violations.push(issue('REQUEST_IDENTITY_MISSING'))
  if (!scopeMatches(allowed, ref) || allowed.sessionId !== undefined && allowed.sessionId !== ref.session) violations.push(issue('CROSS_CELL_REQUEST', 'contamination'))
  if (!Array.isArray(actual?.blocks) || !actual.blocks.length || !Array.isArray(allowed.entries)) violations.push(issue('REQUEST_SOURCES_MISSING'))
  if (actual?.complete === false || actual?.truncated === true || actual?.finalInput === undefined || actual?.finalInput === null) violations.push(issue('FINAL_INPUT_UNOBSERVED'))
  try {
    if (actual?.finalInput !== undefined && actual.finalInput !== null) {
      summary = fingerprint(actual.finalInput)
      violations.push(...scan.scan(actual.finalInput))
    }
    if (Array.isArray(actual?.blocks) && Array.isArray(allowed.entries)) {
      if (actual.blocks.length !== allowed.entries.length) violations.push(issue('REQUEST_BLOCK_SET_MISMATCH', 'contamination'))
      // 逐出现位置对账，包括合法历史重放；相同 sourceId 可合法重复，但不能多出一次未许可的重复。
      for (const [i, block] of actual.blocks.entries()) {
        const source = allowed.entries[i]
        if (!block || !nonempty(block.sourceId) || !BLOCK_KINDS.has(block.kind) || !source || source.sourceId !== block.sourceId || source.kind !== block.kind) {
          violations.push(issue('REQUEST_SOURCE_FORBIDDEN', 'contamination', { block: i })); continue
        }
        if (!scopeMatches(source, ref) || !scopeMatches(block, ref) || source.sessionId !== undefined && source.sessionId !== ref.session || block.sessionId !== undefined && block.sessionId !== ref.session) violations.push(issue('CROSS_CELL_BLOCK', 'contamination', { block: i }))
        if (!compareContent(block.content, source)) violations.push(issue('REQUEST_SOURCE_BYTES_MISMATCH', 'contamination', { block: i }))
        const size = fingerprint(block.content)
        blocks.push({ index: i, kind: block.kind, sourceRef: fingerprint(block.sourceId).sha256, ...size })
        violations.push(...scan.scan(block.content).map((v) => ({ ...v, ref: { block: i } })))
      }
      // 数组表示本身就是全部实际块；更复杂的宿主对象必须另有独立的完整装配字节许可，防止未列在 blocks 的字段偷渡。
      const observed = actual.finalInput
      const exactArray = Array.isArray(observed) && (same(observed, actual.blocks.map((b) => b.content)) || same(observed, actual.blocks))
      if (!exactArray) {
        const expectedFull = Object.hasOwn(allowed, 'finalInput') ? { content: allowed.finalInput, sha256: allowed.finalInputSha256 } : { sha256: allowed.finalInputSha256 }
        if (!digest(allowed.finalInputSha256) && !Object.hasOwn(allowed, 'finalInput')) violations.push(issue('FINAL_INPUT_COVERAGE_UNPROVED'))
        else if (!compareContent(observed, expectedFull)) violations.push(issue('FINAL_INPUT_BYTES_MISMATCH', 'contamination'))
      } else if (Object.hasOwn(allowed, 'finalInput') && !compareContent(observed, { content: allowed.finalInput }) || digest(allowed.finalInputSha256) && summary.sha256 !== allowed.finalInputSha256) violations.push(issue('FINAL_INPUT_BYTES_MISMATCH', 'contamination'))
    }
  } catch { violations.push(issue('REQUEST_BYTES_UNVERIFIABLE')) }
  // 核心提供独立事件图时，在真正发送前对拟议块及静态来源再次核证，并非把实际块复制成新许可。
  if (allowed.sourceEvidence) {
    try {
      const evidence = allowed.sourceEvidence, rows = evidence.events ?? [], byId = new Map(rows.map((e) => [e.eventId,e]))
      const proposal = { ...actual, kind: 'request', sent: true, eventId: 'pending-request', seq: (rows.at(-1)?.seq ?? 0) + 1 }
      const check = verifyRequestSources(evidence, { events:[proposal], byId }, { beforeSend:true })
      violations.push(...check.violations)
    } catch { violations.push(issue('REQUEST_SOURCE_PROOF_UNVERIFIABLE')) }
  }
  return receipt(violations, { ref, ...summary, blocks, before: 'request', representations: REPRESENTATIONS })
}

/** §7.1 B: 先审实际原结果，失败仅返回分类，决不返回脱敏修改后的结果继续送模。 */
export function auditToolResult(rawResult, source = {}) {
  const ref = scopedRef(source, 'callId')
  const violations = []
  let summary = {}
  if (!identity(source, 'callId') || !nonempty(source.tool) || !SOURCES.has(source.source)) violations.push(issue('TOOL_SOURCE_MISSING'))
  if (source.allowed !== true || source.provenanceVerified !== true) violations.push(issue('TOOL_SOURCE_UNVERIFIED', 'contamination'))
  if (source.complete === false || source.truncated === true || rawResult === undefined || rawResult === null) violations.push(issue('TOOL_RESULT_UNOBSERVED'))
  if (source.expectedRunId !== undefined && source.expectedRunId !== source.runId || source.expectedId !== undefined && source.expectedId !== source.id || source.expectedSession !== undefined && source.expectedSession !== ref.session) violations.push(issue('CROSS_CELL_TOOL_RESULT', 'contamination'))
  try {
    summary = fingerprint(rawResult)
    violations.push(...contentScanner(source).scan(rawResult))
    if (Object.hasOwn(source, 'expectedResult') || source.expectedSha256 !== undefined) {
      const expected = Object.hasOwn(source, 'expectedResult') ? { content: source.expectedResult, sha256: source.expectedSha256 } : { sha256: source.expectedSha256 }
      if (!compareContent(rawResult, expected)) violations.push(issue('TOOL_RESULT_BYTES_MISMATCH', 'contamination'))
    }
    if (source.tool === 'skill') {
      if (!Object.hasOwn(source, 'expectedContent') || rawResult?.name !== 'team-work' || !compareContent(rawResult?.content, { content: source.expectedContent })) violations.push(issue('SKILL_SOURCE_MISMATCH', 'contamination'))
    }
  } catch { violations.push(issue('TOOL_RESULT_UNVERIFIABLE')) }
  return receipt(violations, { ref, ...summary, before: 'tool-result', representations: REPRESENTATIONS })
}
