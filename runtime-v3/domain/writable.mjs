// writable.mjs — 可写范围匹配纯函数（intake 交付校验 / plan 包间互斥 / 评审清单三处共用）
// 语义（显式尾斜杠）：条目 path 以 "/" 结尾 = 目录授权，其下任意相对路径可写；否则精确匹配。
// 显式语法保证既有派单（全文件条目）授权面不变——目录授权必须显式声明，不静默扩大（可写互斥是并行前提）。
import path from "node:path"

// 原生文件身份：Windows 同义分隔符统一成 /；POSIX 的反斜杠仍是文件名字符。
export function comparableWritablePath(rel) {
  return path.sep === "\\" ? rel.replaceAll("\\", "/") : rel
}
// 规范化只用于身份，不放宽既有对空段、点段、绝对/盘符相对路径和控制目录的守卫。
// 通用底层读取可显式允许控制目录；产品写界和授权地址不得使用它。
export function normalizeProjectPath(value, { allowDirectory = false, allowControl = false } = {}) {
  if (typeof value !== "string" || !value || value.includes("\0") || path.isAbsolute(value) || (path.sep === "\\" && path.win32.parse(value).root)) return null
  const normalized = comparableWritablePath(value), tree = normalized.endsWith("/")
  if (tree && !allowDirectory) return null
  const relative = tree ? normalized.slice(0, -1) : normalized
  const checkedSegments = relative.split(/[\\/]/)
  if (checkedSegments.some(part => !part || part === "." || part === "..") || !allowControl && checkedSegments[0] === ".team-work") return null
  return normalized
}
export function writableMatch(writable, rel) {
  rel = comparableWritablePath(rel)
  for (const w of writable ?? []) {
    const declared = typeof w === "string" ? w : w?.path
    const p = typeof declared === "string" ? comparableWritablePath(declared) : declared
    if (typeof p !== "string" || p === "" || p === "/") continue
    if (p.endsWith("/") ? rel.startsWith(p) : rel === p) return w
  }
  return null
}

// 派单范围对账是包含关系，不是重叠；文件授权不能扩大为目录，类型也必须一致。
export function writableIncludes(approved, requested) {
  return (requested ?? []).every(({ path, artifactKind }) =>
    (approved ?? []).some((entry) => entry.artifactKind === artifactKind &&
      writableMatch([entry], path) !== null))
}

// 覆盖域重叠（plan 包间互斥判定）：路径相等，或互为祖先路径组件（含尾斜杠目录条目与其下路径）。
// 同一路径只一个 inode：docs 与 docs/、docs 与 docs/x 都判重叠（同名文件/目录在文件系统互斥）；
// 兄弟前缀不重叠（docs/ 与 docs-x/）。两条目归一为"目录形"后按前缀判定，尾斜杠与无斜杠语义统一。
export function writablePathsOverlap(a, b) {
  a = comparableWritablePath(a); b = comparableWritablePath(b)
  if (a === b) return true
  const dirA = a.endsWith("/") ? a : a + "/"
  const dirB = b.endsWith("/") ? b : b + "/"
  return b.startsWith(dirA) || a.startsWith(dirB)
}

// 合同、普通计划和后继计划共享同一写界槽判定。
export function validWritableSpec(entry){
 if(typeof entry!=='string')return false
 const sep=entry.lastIndexOf(':');if(sep<=0||sep===entry.length-1)return false
 const rel=entry.slice(0,sep),kind=entry.slice(sep+1)
 return Boolean(rel.trim()&&rel.trim()===rel&&kind.trim()&&kind.trim()===kind&&normalizeProjectPath(rel,{allowDirectory:true})!==null)
}
