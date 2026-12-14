import os from "node:os"
import path from "node:path"

import { atomicJson, readJsonIfExists, withOwnerLock } from "../../core/fs-atomic.mjs"

const MAX_CONV_ENTRIES = 64

function resolveHomeDir(env = process.env) {
  const h =
    (typeof env?.HOME === "string" && env.HOME.trim()) ||
    (typeof env?.USERPROFILE === "string" && env.USERPROFILE.trim())
  return h || os.homedir()
}

export function defaultConvMapPath(env = process.env) {
  const custom = env?.TWR_CONV_MAP_PATH?.trim()
  return custom || path.join(resolveHomeDir(env), ".team-work", "agy-conv-map.json")
}

export function convMapKey(projectRoot, taskId) {
  return `${path.resolve(String(projectRoot))}\0${String(taskId).trim()}`
}

/**
 * 原子记录 Lead (projectRoot, taskId) -> AGY conversationId 映射（保留最近 64 条）。
 */
export async function writeConversationId({
  projectRoot,
  taskId,
  conversationId,
  env = process.env,
  mapPath = defaultConvMapPath(env),
  now = Date.now(),
} = {}) {
  if (typeof projectRoot !== "string" || !projectRoot.trim() || typeof taskId !== "string" || !taskId.trim()) {
    return false
  }
  if (typeof conversationId !== "string" || !conversationId.trim()) {
    return false
  }

  const key = convMapKey(projectRoot, taskId)
  const convId = conversationId.trim()

  return withOwnerLock(`${mapPath}.lock`, async () => {
    let entries = {}
    try {
      const existing = await readJsonIfExists(mapPath, null)
      if (existing && typeof existing.entries === "object" && existing.entries !== null && !Array.isArray(existing.entries)) {
        entries = { ...existing.entries }
      }
    } catch {}

    entries[key] = { conversationId: convId, updatedAt: now }
    const kept = Object.entries(entries)
      .filter(([, v]) => v && typeof v.conversationId === "string" && typeof v.updatedAt === "number")
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_CONV_ENTRIES)

    await atomicJson(mapPath, {
      version: 2,
      entries: Object.fromEntries(kept),
    })
    return true
  })
}

export async function readConversationId({
  projectRoot,
  taskId,
  env = process.env,
  mapPath = defaultConvMapPath(env),
} = {}) {
  if (typeof projectRoot === "string" && projectRoot.trim() && typeof taskId === "string" && taskId.trim()) {
    try {
      const parsed = await readJsonIfExists(mapPath, null)
      const entry = parsed?.entries?.[convMapKey(projectRoot, taskId)]
      if (typeof entry?.conversationId === "string" && entry.conversationId.trim()) {
        return entry.conversationId.trim()
      }
    } catch {}
  }
  const fallback = env?.ANTIGRAVITY_CONVERSATION_ID?.trim()
  return fallback || undefined
}
