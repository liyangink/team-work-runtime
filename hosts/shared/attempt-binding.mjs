import fsp from "node:fs/promises"
import path from "node:path"

import { atomicJson, readJsonIfExists, StoreError, withOwnerLock } from "../../core/fs-atomic.mjs"
import { readTask, resolveTaskPaths } from "../../runtime/store.mjs"

const HOST_BINDINGS_FILE = "host-attempt-bindings.json"

async function hostBindingFilePath(projectRoot, taskId) {
  const paths = await resolveTaskPaths(projectRoot, taskId)
  return {
    filePath: path.join(paths.taskDir, HOST_BINDINGS_FILE),
    lockPath: path.join(paths.taskDir, `${HOST_BINDINGS_FILE}.lock`),
  }
}

/**
 * 持久化派发侧已冻结的宿主会话 -> attemptId 可信映射（供插件重启或跨进程 ACP 交卷校验）。
 */
export async function recordHostAttemptBinding(projectRoot, taskId, callerSessionKey, attemptId) {
  if (
    typeof projectRoot !== "string" ||
    !projectRoot.trim() ||
    typeof taskId !== "string" ||
    !taskId.trim() ||
    typeof callerSessionKey !== "string" ||
    !callerSessionKey.trim() ||
    typeof attemptId !== "string" ||
    !attemptId.trim()
  ) {
    return false
  }
  const { filePath, lockPath } = await hostBindingFilePath(projectRoot, taskId)
  const key = callerSessionKey.trim()
  const aid = attemptId.trim()
  return withOwnerLock(lockPath, async () => {
    let data = { schemaVersion: 1, bindings: {} }
    let raw = null
    try {
      raw = await fsp.readFile(filePath, "utf8")
    } catch (err) {
      if (err?.code !== "ENOENT") {
        throw new StoreError("HOST_BINDING_CORRUPT", `读取宿主会话绑定表失败：${err?.message ?? String(err)}`)
      }
    }
    if (raw !== null) {
      let existing
      try {
        existing = JSON.parse(raw)
      } catch (err) {
        throw new StoreError("HOST_BINDING_CORRUPT", `宿主会话绑定表 JSON 已损坏，拒绝覆写：${err?.message ?? String(err)}`)
      }
      if (
        !existing ||
        typeof existing !== "object" ||
        Array.isArray(existing) ||
        !existing.bindings ||
        typeof existing.bindings !== "object" ||
        Array.isArray(existing.bindings)
      ) {
        throw new StoreError("HOST_BINDING_CORRUPT", "宿主会话绑定表结构无效，拒绝覆写")
      }
      data = { schemaVersion: 1, bindings: { ...existing.bindings } }
    }
    data.bindings[key] = {
      attemptId: aid,
      active: true,
      boundAt: new Date().toISOString(),
    }
    await atomicJson(filePath, data)
    return true
  })
}

export async function readHostAttemptBinding(projectRoot, taskId, callerSessionKey) {
  if (
    typeof projectRoot !== "string" ||
    !projectRoot.trim() ||
    typeof taskId !== "string" ||
    !taskId.trim() ||
    typeof callerSessionKey !== "string" ||
    !callerSessionKey.trim()
  ) {
    return null
  }
  try {
    const { filePath } = await hostBindingFilePath(projectRoot, taskId)
    const parsed = await readJsonIfExists(filePath, null)
    const entry = parsed?.bindings?.[callerSessionKey.trim()]
    if (!entry || entry.active === false) return null
    return typeof entry.attemptId === "string" && entry.attemptId.trim() ? entry.attemptId.trim() : null
  } catch {
    return null
  }
}

export async function clearHostAttemptBinding(projectRoot, taskId, callerSessionKey, expectedAttemptId = null) {
  if (
    typeof projectRoot !== "string" ||
    !projectRoot.trim() ||
    typeof taskId !== "string" ||
    !taskId.trim() ||
    typeof callerSessionKey !== "string" ||
    !callerSessionKey.trim()
  ) {
    return false
  }
  try {
    const { filePath, lockPath } = await hostBindingFilePath(projectRoot, taskId)
    const key = callerSessionKey.trim()
    return await withOwnerLock(lockPath, async () => {
      const existing = await readJsonIfExists(filePath, null)
      if (!existing || typeof existing.bindings !== "object" || !existing.bindings[key]) return false
      if (expectedAttemptId && existing.bindings[key].attemptId !== expectedAttemptId) return false
      const next = { ...existing.bindings }
      delete next[key]
      await atomicJson(filePath, { schemaVersion: 1, bindings: next })
      return true
    })
  } catch {
    return false
  }
}

/**
 * 依据宿主冻结轮次或唯一无歧义身份校验并解析 boundAttemptId：
 * - 若调用边界已冻结 expectedAttemptId，严格只校验并返回该原始轮次（绝不漂移到后续续派轮次）；
 * - 若未传入 expectedAttemptId，仅在整个任务仅有唯一匹配记录时返回，多轮历史绝不猜测。
 */
export async function resolveBoundAttemptForSession(
  projectRoot,
  taskId,
  callerSessionKey,
  { expectedAttemptId = null } = {},
) {
  if (
    typeof projectRoot !== "string" ||
    !projectRoot.trim() ||
    typeof taskId !== "string" ||
    !taskId.trim() ||
    typeof callerSessionKey !== "string" ||
    !callerSessionKey.trim()
  ) {
    return null
  }

  let task
  try {
    const res = await readTask(projectRoot, taskId)
    task = res?.task ?? null
  } catch {
    return null
  }
  if (!task || typeof task !== "object") return null

  const normalizedCaller = callerSessionKey.trim()
  if (typeof expectedAttemptId === "string" && expectedAttemptId.trim()) {
    const att = task.attempts?.[expectedAttemptId.trim()]
    if (!att || att.sessionKey !== normalizedCaller) return null
    return att.attemptId
  }

  const matched = Object.values(task.attempts ?? {}).filter((att) => att && att.sessionKey === normalizedCaller)
  if (matched.length === 1) return matched[0].attemptId ?? null
  return null
}
