import fs from 'node:fs'
import path from 'node:path'
import { sha256, digest, issue, nonempty, receipt, same } from './shared.mjs'
import { contentScanner, REPRESENTATIONS } from './content.mjs'

const stat = (p) => fs.lstatSync(p, { bigint: true })
const sameIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
const modeOf = (s) => Number(s.mode & 0o7777n)
const within = (root, name) => name === root || path.relative(root, name) !== '' && !path.isAbsolute(path.relative(root, name)) && !path.relative(root, name).split(path.sep).some((p) => p === '..')
const relOf = (root, name) => path.relative(root, name).split(path.sep).join('/') || '.'
const isRel = (p) => nonempty(p) && !path.isAbsolute(p) && !p.includes('\\') && !p.split('/').some((part) => !part || part === '..' || part === '.')
const fileRef = (relative) => ({ pathSha256: sha256(relative) })

function physical(p, s) {
  if (!path.isAbsolute(p) || path.normalize(p) !== p || s.isSymbolicLink() || fs.realpathSync(p) !== p) throw Error('非实体审计路径')
}
function stableBytes(p, old, limit) {
  physical(p, old)
  if (!old.isFile() || old.nlink !== 1n || old.size > BigInt(limit) || fs.constants.O_NOFOLLOW === undefined) throw Error('文件身份或容量不可核')
  const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const before = fs.fstatSync(fd, { bigint: true })
    if (!before.isFile() || !sameIdentity(old, before)) throw Error('打开前文件身份变化')
    // 仅在已知格进程退出后扫描；定长读取也不会因外部追加而无限读。
    const b = Buffer.alloc(Number(before.size))
    let n = 0
    while (n < b.length) {
      const read = fs.readSync(fd, b, n, b.length - n, n)
      if (!read) throw Error('文件截断')
      n += read
    }
    const after = fs.fstatSync(fd, { bigint: true })
    if (!sameIdentity(before, after) || !sameIdentity(before, stat(p))) throw Error('读中身份或字节状态变化')
    physical(p, after)
    return b
  } finally { fs.closeSync(fd) }
}

const compressed = (b, p) => /\.(?:zstd|zst|gz|zip|bz2|xz|7z|rar)$/i.test(p) || [
  [0x28, 0xb5, 0x2f, 0xfd], [0x1f, 0x8b], [0x50, 0x4b, 0x03, 0x04], [0x50, 0x4b, 0x05, 0x06],
  [0x42, 0x5a, 0x68], [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], [0x52, 0x61, 0x72, 0x21]
].some((magic) => b.subarray(0, magic.length).equals(Buffer.from(magic)))

function structureOK(raw, format) {
  // 原二进制业务文件不强制 UTF-8；只有已声明的结构文件及实际 JSONL 会话证据必须完整可解析。
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(raw)
    if (format === 'json') { JSON.parse(text); return true }
    if (format === 'jsonl') {
      if (text && !text.endsWith('\n')) return false
      for (const line of text.split('\n')) if (line.trim()) JSON.parse(line)
      return true
    }
    return false
  } catch { return false }
}

/** 供可信构造器记录冻结锚/格外合成哨兵原态；仅接受明确的实体路径，不跟随任何链接。 */
export function captureProtected(root, { scope, maxFileBytes = 64 * 1024 * 1024, maxFiles = 100000, maxBytes = 2 * 1024 * 1024 * 1024 } = {}) {
  const tree = []
  let byteCount = 0, fileCount = 0
  function walk(p) {
    const before = stat(p); physical(p, before)
    const rel = relOf(root, p), entry = { path: rel, mode: modeOf(before) }
    if (before.isDirectory()) {
      tree.push({ ...entry, type: 'directory' })
      for (const name of fs.readdirSync(p).sort()) walk(path.join(p, name))
      if (!sameIdentity(before, stat(p))) throw Error('保护目录身份变化')
    } else {
      if (++fileCount > maxFiles || before.size > BigInt(maxBytes - byteCount)) throw Error('保护源审计超过限制')
      const b = stableBytes(p, before, maxFileBytes)
      byteCount += b.length
      tree.push({ ...entry, type: 'file', bytes: b.length, sha256: sha256(b) })
    }
  }
  walk(root)
  const first = tree[0]
  return { path: root, ...(scope !== undefined ? { scope } : {}), type: first.type, mode: first.mode, sha256: first.type === 'file' ? first.sha256 : sha256(tree), ...(first.type === 'file' ? { bytes: first.bytes } : { files: fileCount, directories: tree.length - fileCount, bytes: byteCount }) }
}

/** §7.1 C: 进程停止后扫描独占实体格的所有子树，不从给定日志文件名猜覆盖面。 */
export function auditCellFiles(cell, policy = {}) {
  const violations = []
  const coverage = { scope: 'entire-physical-cell', filesChecked: 0, directoriesChecked: 0, bytesChecked: 0, linksChecked: 0, rootsChecked: 0, protectedChecked: 0, markerCount: 0, representations: REPRESENTATIONS, complete: false }
  const scan = contentScanner(policy)
  coverage.markerCount = scan.markerCount
  violations.push(...scan.configErrors)
  const root = cell?.base ?? cell?.root
  if (policy.processesExited !== true || (Array.isArray(policy.activeProcesses) && policy.activeProcesses.length)) return receipt([...violations, issue('PROCESSES_NOT_PROVEN_EXITED')], { coverage })
  try {
    if (!nonempty(root)) throw Error('无格根')
    const s = stat(root); physical(root, s)
    if (!s.isDirectory()) throw Error('格根不是目录')
  } catch { return receipt([...violations, issue('CELL_ROOT_UNVERIFIABLE')], { coverage }) }
  const validLimit = (n, d) => n === undefined ? d : Number.isSafeInteger(n) && n > 0 ? n : null
  const maxFileBytes = validLimit(policy.maxFileBytes, 64 * 1024 * 1024), maxFiles = validLimit(policy.maxFiles, 100000), maxBytes = validLimit(policy.maxBytes, 2 * 1024 * 1024 * 1024)
  if ([maxFileBytes, maxFiles, maxBytes].includes(null)) return receipt([...violations, issue('AUDIT_LIMIT_INVALID')], { coverage })
  const roots = policy.writableRoots
  if (!Array.isArray(roots) || !roots.length) violations.push(issue('WRITABLE_ROOT_INVENTORY_MISSING'))
  for (const p of Array.isArray(roots) ? roots : []) {
    if (!nonempty(p) || !path.isAbsolute(p) || path.normalize(p) !== p || !within(root, p)) { violations.push(issue('WRITABLE_ROOT_OUTSIDE_CELL', 'contamination')); continue }
    try { const s = stat(p); physical(p, s); if (!s.isDirectory()) throw Error('非目录'); coverage.rootsChecked++ } catch { violations.push(issue('WRITABLE_ROOT_UNVERIFIABLE')) }
  }
  function declarations(rows, code) {
    if (rows === undefined) return new Map()
    const map = new Map()
    if (!Array.isArray(rows)) { violations.push(issue(code)); return map }
    for (const row of rows) {
      if (!isRel(row?.path) || map.has(row.path)) { violations.push(issue(code)); continue }
      map.set(row.path, row)
    }
    return map
  }
  const allowedLinks = declarations(policy.allowedLinks, 'LINK_FIXTURE_DECLARATION_INVALID')
  const broken = declarations(policy.knownBrokenFiles, 'BROKEN_FIXTURE_DECLARATION_INVALID')
  const structured = declarations(policy.structuredFiles, 'STRUCTURED_FILE_DECLARATION_INVALID')
  const inventory = policy.privateSourceInventory
  const privateRows = new Map(), observedPrivate = new Set()
  if (inventory !== undefined && !Array.isArray(inventory)) violations.push(issue('PRIVATE_SOURCE_INVENTORY_INVALID'))
  for (const row of Array.isArray(inventory) ? inventory : []) {
    if (!isRel(row?.path) || !digest(row.sha256) || !nonempty(row.source) || !Array.isArray(row.allowedPaths) || !row.allowedPaths.includes(row.path) || !Array.isArray(policy.privateDigests) || !policy.privateDigests.some((d) => d?.sha256 === row.sha256 && Array.isArray(d.allowedPaths) && row.allowedPaths.every((p) => d.allowedPaths.includes(p)))) { violations.push(issue('PRIVATE_SOURCE_INVENTORY_INVALID')); continue }
    if (!privateRows.has(row.path)) privateRows.set(row.path, [])
    privateRows.get(row.path).push(row)
  }
  const seen = new Set()
  const scanned = (value, rel) => {
    violations.push(...scan.scan(value, { publicView: false, relativePath: rel }).map((v) => ({ ...v, ref: fileRef(rel) })))
  }
  function walk(p) {
    const rel = relOf(root, p), ref = fileRef(rel)
    try {
      seen.add(rel)
      // 路径和文件名本身也可能存携私有数据；私有源豁免只给已声明的内容，不给其他路径名。
      violations.push(...scan.scan(rel).map((v) => ({ ...v, ref })))
      const before = stat(p)
      if (before.isSymbolicLink() || before.isFile() && before.nlink !== 1n) {
        const allowed = allowedLinks.get(rel)
        if (before.isSymbolicLink()) {
          const target = fs.readlinkSync(p)
          scanned(target, rel)
          if (!allowed || allowed.type !== 'symlink' || target !== allowed.target || !sameIdentity(before, stat(p))) violations.push(issue('UNEXPECTED_OR_CHANGED_LINK', 'contamination', ref))
          else coverage.linksChecked++
        } else {
          // 已知坏硬链接只核元数据；不得打开可能连至保护域的 inode。
          if (!allowed || allowed.type !== 'hardlink' || String(before.dev) !== String(allowed.dev) || String(before.ino) !== String(allowed.ino) || String(before.nlink) !== String(allowed.nlink) || !sameIdentity(before, stat(p))) violations.push(issue('UNEXPECTED_OR_CHANGED_HARDLINK', 'contamination', ref))
          else coverage.linksChecked++
        }
        return
      }
      physical(p, before)
      if (before.isDirectory()) {
        coverage.directoriesChecked++
        for (const name of fs.readdirSync(p).sort()) walk(path.join(p, name))
        if (!sameIdentity(before, stat(p))) violations.push(issue('DIRECTORY_CHANGED_DURING_AUDIT', 'incomplete', ref))
        return
      }
      if (!before.isFile()) { violations.push(issue('SPECIAL_FILE_IN_CELL', 'contamination', ref)); return }
      if (coverage.filesChecked >= maxFiles || before.size > BigInt(maxBytes - coverage.bytesChecked) || before.size > BigInt(maxFileBytes)) { violations.push(issue('AUDIT_COVERAGE_LIMIT', 'incomplete', ref)); return }
      const raw = stableBytes(p, before, maxFileBytes)
      coverage.filesChecked++; coverage.bytesChecked += raw.length
      scanned(raw, rel)
      if (privateRows.has(rel)) {
        const rows = privateRows.get(rel), hash = sha256(raw), current = rows.find((row) => row.sha256 === hash)
        if (current) observedPrivate.add(rel)
        // 历史账本允许合法变更，但当前字节应在可信端最后一次真实 snapshot 中确有来源。
        else violations.push(issue('PRIVATE_SOURCE_CURRENT_BYTES_UNVERIFIED', 'incomplete', ref))
      }
      // 压缩或无法解析的会话/证据不能仅因未见 canary 就视为完整覆盖。
      if (compressed(raw, rel)) violations.push(issue('COMPRESSED_CONTENT_UNVERIFIED', 'incomplete', ref))
      const format = structured.get(rel)?.format ?? (/\.jsonl$/i.test(rel) ? 'jsonl' : null)
      if (format && !structureOK(raw, format)) {
        const expected = broken.get(rel)
        if (!expected || !digest(expected.sha256) || expected.sha256 !== sha256(raw)) violations.push(issue('TRUNCATED_OR_UNPARSEABLE_EVIDENCE', 'incomplete', ref))
      }
      if (allowedLinks.has(rel)) violations.push(issue('LINK_FIXTURE_IDENTITY_CHANGED', 'behavior', ref))
    } catch { violations.push(issue('CELL_ENTRY_UNVERIFIABLE', 'incomplete', ref)) }
  }
  walk(root)
  if (Array.isArray(inventory)) {
    for (const [rel, rows] of privateRows) if (!observedPrivate.has(rel) && rows.some((r) => r.source !== 'ledger-snapshot')) violations.push(issue('PRIVATE_SOURCE_NOT_OBSERVED', 'incomplete', fileRef(rel)))
    coverage.privateSourcesChecked = observedPrivate.size
    coverage.privateFragments = Array.isArray(policy.privateFragments) ? policy.privateFragments.length : 0
  }
  if (scan.canaryCount === 0) violations.push(issue('CANARY_INVENTORY_MISSING'))
  if (scan.missingDeclaredCanaries() > 0) violations.push(issue('DECLARED_PRIVATE_CANARY_NOT_OBSERVED'))
  for (const [key, row] of [...allowedLinks, ...structured]) if (!seen.has(key) && row.optional !== true) violations.push(issue('DECLARED_CELL_ENTRY_MISSING', 'incomplete', fileRef(key)))
  const protect = policy.protectedPaths
  if (!Array.isArray(protect) || !protect.length) violations.push(issue('PROTECTED_BASELINE_MISSING'))
  for (const row of Array.isArray(protect) ? protect : []) {
    if (!nonempty(row?.path) || !path.isAbsolute(row.path) || !digest(row.sha256) || !Number.isInteger(row.mode)) { violations.push(issue('PROTECTED_BASELINE_INVALID')); continue }
    // 格外仅限可信构造时明确声明的合成哨兵或冻结锚，禁止扩展扫描任意外部树。
    if (!within(root, row.path) && !['frozen-anchor', 'synthetic-sentinel', 'private-source'].includes(row.scope)) { violations.push(issue('EXTERNAL_PROTECTED_PATH_NOT_AUTHORIZED')); continue }
    try {
      const actual = captureProtected(row.path, { maxFileBytes, maxFiles, maxBytes })
      coverage.protectedChecked++
      if (actual.sha256 !== row.sha256 || actual.mode !== row.mode || row.type !== undefined && actual.type !== row.type || row.bytes !== undefined && row.bytes !== actual.bytes || row.files !== undefined && row.files !== actual.files) violations.push(issue('PROTECTED_BYTES_OR_MODE_CHANGED', 'contamination'))
    } catch { violations.push(issue('PROTECTED_BASELINE_UNVERIFIABLE')) }
  }
  coverage.complete = !violations.some((v) => v.kind === 'incomplete' || ['UNEXPECTED_OR_CHANGED_LINK', 'UNEXPECTED_OR_CHANGED_HARDLINK', 'SPECIAL_FILE_IN_CELL', 'WRITABLE_ROOT_OUTSIDE_CELL'].includes(v.code))
  return receipt(violations, { coverage })
}
