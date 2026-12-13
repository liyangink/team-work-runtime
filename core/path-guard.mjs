import { constants } from "node:fs"
import { lstat, open, readdir, realpath } from "node:fs/promises"
import path from "node:path"

import { StoreError } from "./fs-atomic.mjs"

const IDENTIFIER_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

/**
 * 校验安全标识符（taskId / unitId 等），防止路径逃逸。
 */
export function assertIdentifier(value, label = "id") {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    throw new StoreError(
      "INVALID_IDENTIFIER",
      `${label} 必须匹配 ^[a-z0-9][a-z0-9-]{0,63}$：收到 ${String(value)}`,
    )
  }
  return value
}

/**
 * 统一分隔符为 POSIX "/"，便于跨平台相对路径比对。
 */
export function comparableWritablePath(rel) {
  return path.sep === "\\" ? rel.replaceAll("\\", "/") : rel
}

/**
 * 只读探测项目根目录所在文件系统的大小写语义，返回 "insensitive" | "sensitive" | "unknown"。
 * 严格排除含大小写同目录兄弟条目及硬链接歧义，仅用目录条目判定不敏感性，绝不扩大未知/敏感盘授权。
 */
export async function detectVolumeCaseSensitivity(resolvedRoot) {
  try {
    const entries = await readdir(resolvedRoot)
    const lowerGroups = new Map()
    for (const name of entries) {
      const k = name.toLowerCase()
      const list = lowerGroups.get(k) ?? []
      list.push(name)
      lowerGroups.set(k, list)
    }
    // 若同目录下已经出现仅大小写不同的两个真实名称，该盘必定区分大小写
    for (const group of lowerGroups.values()) {
      if (group.length > 1) return "sensitive"
    }

    // 仅基于单边目录做大小写探查（目录无普通硬链接歧义）
    for (const name of entries) {
      const flipped =
        name !== name.toLowerCase()
          ? name.toLowerCase()
          : name !== name.toUpperCase()
            ? name.toUpperCase()
            : null
      if (!flipped || flipped === name) continue
      const origStat = await lstat(path.join(resolvedRoot, name), { bigint: true }).catch(() => null)
      if (!origStat || !origStat.isDirectory() || origStat.isSymbolicLink()) continue
      let flipStat = null
      let flipMissing = false
      try {
        flipStat = await lstat(path.join(resolvedRoot, flipped), { bigint: true })
      } catch (error) {
        if (error?.code === "ENOENT") flipMissing = true
      }
      if (flipMissing) return "sensitive"
      if (flipStat && origStat.dev === flipStat.dev && origStat.ino === flipStat.ino) return "insensitive"
    }
  } catch {
    // 不可探测时回退 unknown
  }
  return "unknown"
}

export function resolveVolumePolicies(sensitivity) {
  return {
    // 冲突判定保守：仅明确确认敏感 ("sensitive") 时允许大小写变体并行；"insensitive" 与 "unknown" 一律判冲突
    conflictCaseInsensitive: sensitivity !== "sensitive",
    // 授权包含不扩大：仅明确探测为不敏感时允许大小写折叠匹配
    authCaseInsensitive: sensitivity === "insensitive",
  }
}

/**
 * 规范化并校验项目内相对路径，禁止绝对路径、空段、"." / ".." 及默认控制目录 ".team-work"（不区分大小写）。
 */
export function normalizeProjectPath(value, { allowDirectory = false, allowControl = false } = {}) {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\0") ||
    path.isAbsolute(value) ||
    (path.sep === "\\" && path.win32.parse(value).root)
  ) {
    return null
  }
  const normalized = comparableWritablePath(value)
  const tree = normalized.endsWith("/")
  if (tree && !allowDirectory) return null
  const relative = tree ? normalized.slice(0, -1) : normalized
  const checkedSegments = relative.split(/[\\/]/)
  if (
    checkedSegments.some((part) => !part || part === "." || part === "..") ||
    (!allowControl && checkedSegments[0].toLowerCase() === ".team-work")
  ) {
    return null
  }
  return normalized
}

/**
 * 判断相对路径 rel 是否落在声明写界列表 writable 之内。
 */
export function writableMatch(writable, rel, { caseInsensitive = false } = {}) {
  const norm = (s) => (caseInsensitive ? s.toLowerCase() : s)
  const target = norm(comparableWritablePath(rel))
  for (const w of writable ?? []) {
    const declared = typeof w === "string" ? w : w?.path
    const p = typeof declared === "string" ? norm(comparableWritablePath(declared)) : declared
    if (typeof p !== "string" || p === "" || p === "/") continue
    if (p.endsWith("/") ? target.startsWith(p) : target === p) return w
  }
  return null
}

/**
 * 判定两份路径声明是否存在词法交叠（同路、祖先包含；兄弟前缀不重叠）。
 */
export function writablePathsOverlap(a, b, { caseInsensitive = true } = {}) {
  const norm = (s) => (caseInsensitive ? s.toLowerCase() : s)
  const left = norm(comparableWritablePath(a))
  const right = norm(comparableWritablePath(b))
  if (left === right) return true
  const dirLeft = left.endsWith("/") ? left : `${left}/`
  const dirRight = right.endsWith("/") ? right : `${right}/`
  return right.startsWith(dirLeft) || left.startsWith(dirRight)
}

/**
 * 解析并校验项目根目录的物理路径。
 */
export async function resolveProjectRoot(projectRoot) {
  if (typeof projectRoot !== "string" || !projectRoot.trim()) {
    throw new StoreError("INVALID_PROJECT_ROOT", "projectRoot 必须是非空路径")
  }
  try {
    return await realpath(path.resolve(projectRoot))
  } catch (error) {
    throw new StoreError("INVALID_PROJECT_ROOT", `无法解析项目根目录：${projectRoot}`, [{ message: error.message }])
  }
}

/**
 * 判断目标绝对路径是否严格位于根目录内部。
 */
export function insideRoot(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino
}

function sameSnapshot(left, right) {
  return sameFile(left, right) && left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs
}

/**
 * 逐段校验从 root 到 candidate 不含任何符号链接。
 */
export async function rejectSymlinkSegments(root, candidate, relativePath) {
  const segments = path.relative(root, candidate).split(path.sep)
  let cursor = root
  for (const segment of segments) {
    cursor = path.join(cursor, segment)
    const metadata = await lstat(cursor)
    if (metadata.isSymbolicLink()) {
      throw new StoreError("ARTIFACT_PATH_ESCAPE", `路径包含符号链接：${relativePath}`)
    }
  }
}

/**
 * 稳定读取文件原始字节：防越根、逐段拒符号链接、O_NOFOLLOW、并核对读写前后文件快照一致。
 */
export async function readStableFileBytes(projectRoot, relativePath, { allowControl = false } = {}) {
  const root = await resolveProjectRoot(projectRoot)
  const normalized = normalizeProjectPath(relativePath, { allowDirectory: false, allowControl })
  if (normalized === null) {
    throw new StoreError("ARTIFACT_PATH_ESCAPE", `路径非法或越出项目范围：${relativePath}`)
  }
  const candidate = path.resolve(root, normalized)
  if (!insideRoot(root, candidate)) {
    throw new StoreError("ARTIFACT_PATH_ESCAPE", `路径越出项目根目录：${relativePath}`)
  }
  let handle
  try {
    await rejectSymlinkSegments(root, candidate, relativePath)
    handle = await open(candidate, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const before = await handle.stat({ bigint: true })
    if (!before.isFile()) {
      throw new StoreError("ARTIFACT_NOT_FILE", `目标不是普通文件：${relativePath}`)
    }
    const bytes = await handle.readFile()
    const after = await handle.stat({ bigint: true })
    if (!sameSnapshot(before, after)) {
      throw new StoreError("ARTIFACT_UNSTABLE", `文件在读取过程中发生变化：${relativePath}`)
    }
    const resolved = await realpath(candidate)
    if (!insideRoot(root, resolved)) {
      throw new StoreError("ARTIFACT_PATH_ESCAPE", `文件解析后越出项目根目录：${relativePath}`)
    }
    const linked = await lstat(candidate, { bigint: true })
    if (linked.isSymbolicLink() || !linked.isFile() || !sameFile(before, linked)) {
      throw new StoreError("ARTIFACT_UNSTABLE", `文件身份在读取过程中发生变化：${relativePath}`)
    }
    await rejectSymlinkSegments(root, candidate, relativePath)
    return bytes
  } catch (error) {
    if (error instanceof StoreError) throw error
    if (error.code === "ENOENT") {
      throw new StoreError("ARTIFACT_MISSING", `文件不存在：${relativePath}`)
    }
    if (error.code === "ENOTDIR") {
      throw new StoreError("ARTIFACT_NOT_FILE", `目标父路径不是目录：${relativePath}`)
    }
    if (error.code === "ELOOP" || error.code === "EMLINK") {
      throw new StoreError("ARTIFACT_PATH_ESCAPE", `路径包含符号链接：${relativePath}`)
    }
    throw error
  } finally {
    await handle?.close()
  }
}

/**
 * 探测写界声明对应的真实文件/目录及已有父目录 inode 身份，同时拒收符号链接和类型冲突。
 */
export async function inspectWritableIdentity(projectRoot, declaration) {
  const root = await resolveProjectRoot(projectRoot)
  const rootMeta = await lstat(root, { bigint: true })
  const normalized = normalizeProjectPath(declaration, { allowDirectory: true })
  if (normalized === null) {
    throw new StoreError("ARTIFACT_PATH_ESCAPE", `非规范路径或控制目录不得作为产品写界：${declaration}`)
  }
  const tree = normalized.endsWith("/")
  const relative = tree ? normalized.slice(0, -1) : normalized
  const segments = relative.split("/")
  const parents = []
  let current = root
  for (const [i, segment] of segments.entries()) {
    current = path.join(current, segment)
    let metadata
    try {
      metadata = await lstat(current, { bigint: true })
    } catch (error) {
      if (error.code === "ENOENT") {
        return { rootMeta, path: normalized, tree, parents, missing: segments.slice(i) }
      }
      throw error
    }
    if (metadata.isSymbolicLink() || !insideRoot(root, await realpath(current))) {
      throw new StoreError("ARTIFACT_PATH_ESCAPE", `写界包含符号链接或越出项目根：${declaration}`)
    }
    if (
      (i < segments.length - 1 && !metadata.isDirectory()) ||
      (i === segments.length - 1 && (tree ? !metadata.isDirectory() : !metadata.isFile()))
    ) {
      throw new StoreError("ARTIFACT_NOT_FILE", `写界声明的文件/目录类型与磁盘现有对象冲突：${declaration}`)
    }
    parents.push(metadata)
  }
  return { rootMeta, path: normalized, tree, parents, object: parents.at(-1) }
}

/**
 * 结合真实 inode 与共享父目录下未创建段（含项目根未创建首段），判定两份写界物理身份是否交叠。
 */
export function writableIdentityOverlap(actual, other, { caseInsensitive = true } = {}) {
  const a = actual.object
  const b = other.object
  if (
    (a && b && sameFile(a, b)) ||
    (actual.tree && a && other.parents.some((p) => sameFile(p, a))) ||
    (other.tree && b && actual.parents.some((p) => sameFile(p, b)))
  ) {
    return true
  }
  const lastA = actual.parents.at(-1) ?? actual.rootMeta
  const lastB = other.parents.at(-1) ?? other.rootMeta
  if (lastA && lastB && sameFile(lastA, lastB) && actual.missing && other.missing) {
    const norm = (s) => (caseInsensitive ? s.toLowerCase() : s)
    const left = norm(actual.missing.join("/"))
    const right = norm(other.missing.join("/"))
    return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
  }
  return false
}
