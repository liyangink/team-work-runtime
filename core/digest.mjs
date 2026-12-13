import { createHash } from "node:crypto"

/**
 * 磁盘原始字节摘要算法标识，与结构化 canonical JSON 口径严格区分。
 */
export const BYTES_DIGEST_ALGORITHM = "sha256-bytes-v1"

/**
 * 将结构化数据序列化为确定性 JSON 字符串（对象键排序并忽略 undefined 字段）。
 */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (value && typeof value === "object") {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`
  }
  return JSON.stringify(value)
}

/**
 * 计算结构化对象的 SHA-256 摘要，仅用于载荷幂等比对等结构化场景。
 */
export function digestValue(value) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex")
}

/**
 * 计算磁盘原始字节（Buffer）的 SHA-256 摘要，用于文档与产物快照一致性检验。
 */
export function digestBytes(bytes) {
  if (!Buffer.isBuffer(bytes)) {
    throw new TypeError("digestBytes 只接受 Buffer（磁盘原始字节）")
  }
  return createHash("sha256").update(bytes).digest("hex")
}
