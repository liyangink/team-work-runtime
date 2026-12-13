import { appendFile, link, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises"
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
  let handle = null
  let renamed = false
  try {
    handle = await open(temporary, "wx", 0o600)
    await handle.writeFile(content)
    await handle.sync()
    await handle.close()
    handle = null
    await rename(temporary, target)
    renamed = true
    await syncDirectory(dir)
  } finally {
    if (handle) await handle.close().catch(() => {})
    if (!renamed) await rm(temporary, { force: true }).catch(() => {})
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
const DEFAULT_LOCK_TIMEOUT_MS = 10_000

/**
 * 写满完整所有者身份后再通过原子硬链接 link() 抢占目标文件，杜绝空锁窗口与双写者。
 */
async function tryPublishLock(targetPath, ownerRecord) {
  const dir = path.dirname(targetPath)
  const tempLock = path.join(dir, `.lock.${randomUUID()}.tmp`)
  let handle = null
  let linked = false
  try {
    handle = await open(tempLock, "wx", 0o600)
    await handle.writeFile(`${JSON.stringify(ownerRecord)}\n`)
    await handle.sync()
    await handle.close()
    handle = null
    await link(tempLock, targetPath)
    linked = true
    await syncDirectory(dir)
    return true
  } catch (error) {
    if (linked) {
      await releaseOwnedFile(targetPath, ownerRecord.ownerId).catch(() => {})
    }
    if (error.code === "EEXIST") return false
    throw error
  } finally {
    if (handle) await handle.close().catch(() => {})
    await rm(tempLock, { force: true }).catch(() => {})
  }
}

/**
 * 获取恢复锁（通过按 dead-tag 唯一绑定的 .reclaim 牌串行化清理死亡恢复锁，绝不出现双恢复者或误删新锁）。
 */
async function tryAcquireRecoveryLock(recoveryPath, staleMs) {
  const recOwnerId = randomUUID()
  const recRecord = { ownerId: recOwnerId, pid: process.pid, acquiredAt: new Date().toISOString() }

  for (let i = 0; i < 2; i += 1) {
    if (await tryPublishLock(recoveryPath, recRecord)) {
      return recOwnerId
    }
    let rStat
    let raw
    try {
      rStat = await stat(recoveryPath, { bigint: true })
      raw = await readFile(recoveryPath, "utf8")
    } catch (error) {
      if (error?.code === "ENOENT") continue
      return null
    }

    let existing = null
    let expectedOwnerId = null
    let reclaimTag
    try {
      existing = JSON.parse(raw)
      if (processIsAlive(existing?.pid)) {
        // 恢复者仍在存活执行，绝不按年龄抢占
        return null
      }
      expectedOwnerId = typeof existing?.ownerId === "string" && existing.ownerId ? existing.ownerId : null
      reclaimTag = expectedOwnerId ? `id_${expectedOwnerId.replace(/[^a-zA-Z0-9_-]/g, "_")}` : `ino_${rStat.dev}_${rStat.ino}`
    } catch (error) {
      if (!(error instanceof SyntaxError)) return null
      if (Date.now() - Number(rStat.mtimeMs) <= staleMs) return null
      reclaimTag = `ino_${rStat.dev}_${rStat.ino}`
    }

    const reclaimPath = `${recoveryPath}.reclaim.${reclaimTag}`
    const reclaimOwnerId = randomUUID()
    const gotReclaim = await tryPublishLock(reclaimPath, {
      ownerId: reclaimOwnerId,
      pid: process.pid,
      acquiredAt: new Date().toISOString(),
    })
    if (!gotReclaim) {
      const claimHolder = await readJsonIfExists(reclaimPath, null).catch(() => null)
      if (claimHolder && !processIsAlive(claimHolder.pid)) {
        throw new StoreError(
          "LOCK_RECOVERY_CONTENTION",
          `恢复清理标记 ${reclaimPath} 属于已死进程（pid=${claimHolder.pid}），为防双恢复破坏互斥，拒绝自动接管`,
        )
      }
      return null
    }

    try {
      // 仅在唯一持有该 dead-tag 的 .reclaim 牌后二次比对，再删除并立即原子发布自身恢复锁
      const latestStat = await stat(recoveryPath, { bigint: true }).catch(() => null)
      if (!latestStat) {
        if (await tryPublishLock(recoveryPath, recRecord)) return recOwnerId
        return null
      }
      if (latestStat.dev !== rStat.dev || latestStat.ino !== rStat.ino) {
        return null
      }
      if (expectedOwnerId !== null) {
        const latestOwner = await readJsonIfExists(recoveryPath, null).catch(() => null)
        if (!latestOwner || latestOwner.ownerId !== expectedOwnerId || processIsAlive(latestOwner.pid)) {
          return null
        }
      }
      await rm(recoveryPath, { force: true })
      if (await tryPublishLock(recoveryPath, recRecord)) {
        return recOwnerId
      }
      return null
    } finally {
      await releaseOwnedFile(reclaimPath, reclaimOwnerId).catch(() => {})
    }
  }
  return null
}

async function releaseOwnedFile(targetPath, expectedOwnerId) {
  try {
    const current = JSON.parse(await readFile(targetPath, "utf8"))
    if (current?.ownerId === expectedOwnerId) {
      await rm(targetPath, { force: true })
    }
  } catch (error) {
    if (error?.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error
  }
}

async function reclaimOrphanedLock(lockPath, staleMs) {
  const recoveryPath = `${lockPath}.recovery`
  const recoveryOwnerId = await tryAcquireRecoveryLock(recoveryPath, staleMs)
  if (!recoveryOwnerId) return false
  try {
    let owner
    let lockStat
    try {
      lockStat = await stat(lockPath, { bigint: true })
      owner = JSON.parse(await readFile(lockPath, "utf8"))
    } catch (error) {
      if (error?.code === "ENOENT") return true
      if (error instanceof SyntaxError) {
        const ageMs = Date.now() - (await stat(lockPath)).mtimeMs
        if (ageMs > staleMs) {
          await rm(lockPath, { force: true })
          return true
        }
        return false
      }
      throw error
    }
    if (processIsAlive(owner?.pid)) return false

    // 确认即将删除的仍是同一份死进程锁，绝不误删其他恢复者新发布的主锁
    const latestStat = await stat(lockPath, { bigint: true }).catch(() => null)
    const latestOwner = await readJsonIfExists(lockPath, null).catch(() => null)
    if (
      latestStat &&
      latestStat.dev === lockStat.dev &&
      latestStat.ino === lockStat.ino &&
      latestOwner?.ownerId === owner?.ownerId &&
      !processIsAlive(latestOwner?.pid)
    ) {
      await rm(lockPath, { force: true })
      return true
    }
    return false
  } finally {
    await releaseOwnedFile(recoveryPath, recoveryOwnerId).catch(() => {})
  }
}

/**
 * 跨 OS 进程独占文件锁，支持死进程孤锁安全回收与 ownerId 校验释放。
 */
export async function withOwnerLock(
  lockPath,
  action,
  {
    timeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
    minRetryMs = 5,
    maxRetryMs = 25,
    staleMs = DEFAULT_LOCK_STALE_MS,
  } = {},
) {
  await mkdir(path.dirname(lockPath), { recursive: true })
  const ownerId = randomUUID()
  const ownerRecord = { ownerId, pid: process.pid, acquiredAt: new Date().toISOString() }
  const deadline = Date.now() + timeoutMs

  while (true) {
    if (await tryPublishLock(lockPath, ownerRecord)) break
    if (await reclaimOrphanedLock(lockPath, staleMs)) continue
    if (Date.now() < deadline) {
      const jitter = minRetryMs + Math.floor(Math.random() * Math.max(1, maxRetryMs - minRetryMs + 1))
      await new Promise((resolve) => setTimeout(resolve, jitter))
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

  try {
    const current = await readJsonIfExists(lockPath, null)
    if (!current || current.ownerId !== ownerId) {
      throw new StoreError("LOCK_UNAVAILABLE", "锁所有权在进入临界区前失效")
    }
    return await action(ownerId)
  } finally {
    await releaseOwnedFile(lockPath, ownerId)
  }
}
