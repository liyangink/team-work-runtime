import { appendFile, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"

/**
 * 通用持久化存储错误，携带稳定错误码供上层与测试识别。
 */
export class StoreError extends Error {
  constructor(code, message, details = []) {
    super(message)
    this.name = "StoreError"
    this.code = code
    this.details = details
  }
}

/**
 * 刷新目录元数据，确保重命名在崩溃场景下已落盘。
 */
export async function syncDirectory(directory) {
  const handle = await open(directory, "r")
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/**
 * 原子写入文件（0600 临时文件 + fsync + 原子重命名 + 父目录 fsync）。
 */
export async function atomicWrite(target, content) {
  const dir = path.dirname(target)
  await mkdir(dir, { recursive: true })
  const temporary = path.join(dir, `.${path.basename(target)}.${randomUUID()}.tmp`)
  const handle = await open(temporary, "wx", 0o600)
  try {
    await handle.writeFile(content)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await rename(temporary, target)
    await syncDirectory(dir)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

/**
 * 原子写入格式化 JSON 文件。
 */
export async function atomicJson(target, value) {
  await atomicWrite(target, `${JSON.stringify(value, null, 2)}\n`)
}

/**
 * 读取 JSON 文件；不存在返回 fallback，解析损坏抛出 STATE_CORRUPT。
 */
export async function readJsonIfExists(target, fallback = null) {
  let raw
  try {
    raw = await readFile(target, "utf8")
  } catch (error) {
    if (error?.code === "ENOENT") return fallback
    throw error
  }
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw new StoreError("STATE_CORRUPT", `JSON 文件解析失败：${target}`, [{ message: error.message }])
  }
}

/**
 * 以 0600 权限追加单行 JSONL 审计记录。
 */
export async function appendJsonLine(target, value) {
  await mkdir(path.dirname(target), { recursive: true })
  await appendFile(target, `${JSON.stringify(value)}\n`, { encoding: "utf8", mode: 0o600 })
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error.code === "ESRCH") return false
    return true
  }
}

const DEFAULT_LOCK_STALE_MS = 10_000

async function reclaimOrphanedLock(lockPath, staleMs) {
  const recoveryPath = `${lockPath}.recovery`
  let recoveryHandle
  try {
    recoveryHandle = await open(recoveryPath, "wx", 0o600)
  } catch (error) {
    if (error.code === "EEXIST") return false
    throw error
  }
  try {
    let owner
    try {
      owner = JSON.parse(await readFile(lockPath, "utf8"))
    } catch (error) {
      if (error.code === "ENOENT") return true
      if (error instanceof SyntaxError) {
        // 损坏锁：仅当超出回收阈值才视作崩溃残留，避免误删另一进程 open 后尚未写完的年轻锁文件。
        const ageMs = Date.now() - (await stat(lockPath)).mtimeMs
        if (ageMs > staleMs) {
          await rm(lockPath, { force: true })
          return true
        }
        return false
      }
      throw error
    }
    if (processIsAlive(owner.pid)) return false
    await rm(lockPath, { force: true })
    return true
  } finally {
    await recoveryHandle.close()
    await rm(recoveryPath, { force: true })
  }
}

/**
 * 跨 OS 进程独占文件锁，支持死进程孤锁自动回收与 ownerId 校验释放。
 */
export async function withOwnerLock(
  lockPath,
  action,
  { maxAttempts = 401, retryDelayMs = 5, staleMs = DEFAULT_LOCK_STALE_MS } = {},
) {
  await mkdir(path.dirname(lockPath), { recursive: true })
  const ownerId = randomUUID()
  let handle
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      handle = await open(lockPath, "wx", 0o600)
      break
    } catch (error) {
      if (error.code !== "EEXIST") throw error
      if (await reclaimOrphanedLock(lockPath, staleMs)) continue
      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
        continue
      }
      let owner
      try {
        owner = JSON.parse(await readFile(lockPath, "utf8"))
      } catch {
        owner = null
      }
      throw new StoreError("LOCK_UNAVAILABLE", "任务锁被其他写者占用", owner ? [owner] : [])
    }
  }
  try {
    await handle.writeFile(`${JSON.stringify({ ownerId, pid: process.pid, acquiredAt: new Date().toISOString() })}\n`)
    await handle.sync()
    await handle.close()
    handle = null
    return await action(ownerId)
  } finally {
    if (handle) await handle.close()
    try {
      const current = JSON.parse(await readFile(lockPath, "utf8"))
      if (current.ownerId === ownerId) await rm(lockPath, { force: true })
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error
    }
  }
}
