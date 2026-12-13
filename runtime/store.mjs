import { randomUUID } from "node:crypto"
import { lstat, readdir, readFile } from "node:fs/promises"
import path from "node:path"

import { digestBytes } from "../core/digest.mjs"
import {
  StoreError,
  appendJsonLine,
  atomicJson,
  atomicWrite,
  readJsonIfExists,
  withOwnerLock,
} from "../core/fs-atomic.mjs"
import {
  assertIdentifier,
  insideRoot,
  normalizeProjectPath,
  readStableFileBytes,
  resolveProjectRoot,
} from "../core/path-guard.mjs"

export const TASK_SCHEMA = "twr/v4"

const REPORT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

function createEmptyTask(taskId, resolvedRoot, title = "") {
  const now = new Date().toISOString()
  return {
    schema: TASK_SCHEMA,
    taskId,
    title: typeof title === "string" ? title.trim() : "",
    projectRoot: resolvedRoot,
    revision: 0,
    lastOpId: null,
    createdAt: now,
    updatedAt: now,
    units: {},
    writeLeases: {},
    attempts: {},
    deliveries: {},
    sessions: {},
    reviews: {},
    pendingWake: null,
    alerts: [],
  }
}

async function assertNotSymlinkIfExists(target, label) {
  try {
    const st = await lstat(target)
    if (st.isSymbolicLink()) {
      throw new StoreError("PATH_ESCAPE", `${label} 不能是符号链接：${target}`)
    }
    return st
  } catch (error) {
    if (error?.code === "ENOENT") return null
    if (error instanceof StoreError) throw error
    throw error
  }
}

/**
 * 解析并校验任务目录及其权威快照/日志/报告路径，防范符号链接与路径越界。
 */
export async function resolveTaskPaths(projectRoot, taskId) {
  const resolvedRoot = await resolveProjectRoot(projectRoot)
  assertIdentifier(taskId, "taskId")
  const controlRoot = path.join(resolvedRoot, ".team-work")
  const tasksRoot = path.join(controlRoot, "tasks")
  const taskDir = path.join(tasksRoot, taskId)
  const reportsDir = path.join(taskDir, "reports")
  const taskFile = path.join(taskDir, "task.json")
  const historyFile = path.join(taskDir, "history.jsonl")
  const lockFile = path.join(taskDir, ".lock")

  for (const [candidate, label] of [
    [controlRoot, ".team-work 控制目录"],
    [tasksRoot, "tasks 根目录"],
    [taskDir, `任务目录 ${taskId}`],
    [reportsDir, "reports 目录"],
    [taskFile, "task.json"],
    [historyFile, "history.jsonl"],
  ]) {
    await assertNotSymlinkIfExists(candidate, label)
  }

  return {
    projectRoot: resolvedRoot,
    controlRoot,
    tasksRoot,
    taskDir,
    reportsDir,
    taskFile,
    historyFile,
    lockFile,
  }
}

function assertV4TaskSchema(task, taskId) {
  if (!task || typeof task !== "object" || Array.isArray(task) || task.schema !== TASK_SCHEMA) {
    throw new StoreError(
      "LEGACY_TASK_UNSUPPORTED",
      `任务 ${taskId} 不是受支持的 ${TASK_SCHEMA} 格式；请先归档或清理旧任务目录后再新建`,
    )
  }
}

async function detectLegacyDirectoryContent(taskDir) {
  try {
    const entries = await readdir(taskDir)
    return entries.some(
      (name) =>
        name !== ".lock" &&
        name !== ".lock.recovery" &&
        !name.startsWith(".lock.") &&
        name !== ".DS_Store",
    )
  } catch (error) {
    if (error?.code === "ENOENT") return false
    throw error
  }
}

/**
 * 列出当前项目下的全部 v4 任务及遗留标记（纯只读且逐段核对控制目录非符号链接）。
 */
export async function listTasks(projectRoot) {
  const resolvedRoot = await resolveProjectRoot(projectRoot)
  const controlRoot = path.join(resolvedRoot, ".team-work")
  const tasksRoot = path.join(controlRoot, "tasks")

  const ctrlStat = await assertNotSymlinkIfExists(controlRoot, ".team-work 控制目录")
  if (!ctrlStat || !ctrlStat.isDirectory() || !insideRoot(resolvedRoot, controlRoot)) return []

  const tasksStat = await assertNotSymlinkIfExists(tasksRoot, "tasks 根目录")
  if (!tasksStat || !tasksStat.isDirectory() || !insideRoot(resolvedRoot, tasksRoot)) return []

  const entries = await readdir(tasksRoot, { withFileTypes: true })
  const out = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    try {
      assertIdentifier(entry.name, "taskId")
    } catch {
      continue
    }
    const taskFile = path.join(tasksRoot, entry.name, "task.json")
    const st = await assertNotSymlinkIfExists(taskFile, `${entry.name}/task.json`).catch(() => null)
    if (!st || !st.isFile()) {
      out.push({ taskId: entry.name, schema: "legacy-or-incomplete", title: "", updatedAt: null })
      continue
    }
    try {
      const parsed = await readJsonIfExists(taskFile, null)
      if (parsed && typeof parsed === "object" && parsed.schema === TASK_SCHEMA) {
        const unitValues = Object.values(parsed.units ?? {})
        const activeUnits = unitValues.filter((u) => u.status !== "cancelled")
        const doneUnits = activeUnits.filter((u) => u.status === "done")
        out.push({
          taskId: parsed.taskId ?? entry.name,
          schema: TASK_SCHEMA,
          title: parsed.title ?? "",
          revision: parsed.revision ?? 0,
          unitCount: activeUnits.length,
          doneCount: doneUnits.length,
          updatedAt: parsed.updatedAt ?? null,
        })
      } else {
        out.push({ taskId: entry.name, schema: String(parsed?.schema ?? "corrupt-or-unknown"), title: "", updatedAt: null })
      }
    } catch {
      out.push({ taskId: entry.name, schema: "corrupt", title: "", updatedAt: null })
    }
  }
  return out.sort((a, b) => a.taskId.localeCompare(b.taskId))
}

/**
 * 读取任务权威快照 task.json（纯只读，校验 v4 schema）。
 */
export async function readTask(projectRoot, taskId) {
  const paths = await resolveTaskPaths(projectRoot, taskId)
  const dirStat = await assertNotSymlinkIfExists(paths.taskDir, `任务目录 ${taskId}`)
  if (!dirStat) {
    throw new StoreError("TASK_NOT_FOUND", `任务不存在：${taskId}`)
  }
  const fileStat = await assertNotSymlinkIfExists(paths.taskFile, "task.json")
  if (!fileStat) {
    if (await detectLegacyDirectoryContent(paths.taskDir)) {
      throw new StoreError(
        "LEGACY_TASK_UNSUPPORTED",
        `任务 ${taskId} 目录包含遗留或非 v4 文件，v4 拒绝读取旧数据`,
      )
    }
    throw new StoreError("TASK_NOT_FOUND", `任务快照不存在：${taskId}`)
  }
  const task = await readJsonIfExists(paths.taskFile, null)
  assertV4TaskSchema(task, taskId)
  return { task, paths }
}

/**
 * 在跨 OS 进程文件锁内执行任务状态变更：
 * 锁内重检目录/文件 -> 重读最新 task.json -> 若有实质变化则先写不可变报告、原子替换 task.json、再聚合追加 history.jsonl。
 */
export async function mutateTask(
  projectRoot,
  taskId,
  mutator,
  { createIfMissing = false, title = "", opId = null } = {},
) {
  const paths = await resolveTaskPaths(projectRoot, taskId)
  return withOwnerLock(paths.lockFile, async () => {
    await assertNotSymlinkIfExists(paths.taskDir, `任务目录 ${taskId}`)
    const fileStat = await assertNotSymlinkIfExists(paths.taskFile, "task.json")

    let task
    if (!fileStat) {
      if (await detectLegacyDirectoryContent(paths.taskDir)) {
        throw new StoreError(
          "LEGACY_TASK_UNSUPPORTED",
          `任务 ${taskId} 存在非 v4 遗留文件内容，拒绝覆盖`,
        )
      }
      if (!createIfMissing) {
        throw new StoreError("TASK_NOT_FOUND", `任务不存在：${taskId}`)
      }
      task = createEmptyTask(taskId, paths.projectRoot, title)
    } else {
      const existing = await readJsonIfExists(paths.taskFile, undefined)
      assertV4TaskSchema(existing, taskId)
      task = existing
    }

    const out = (await mutator(task, paths)) ?? {}
    if (out.noChange === true) {
      return out.result !== undefined ? out.result : task
    }

    // 1. 不可变外置报告先行：同编号仅允许内容完全一致的幂等复用，禁止静默覆写不同正文
    const reportWrites = [
      ...(Array.isArray(out.reportWrites) ? out.reportWrites : []),
      ...(out.reportWrite ? [out.reportWrite] : []),
    ]
    for (const item of reportWrites) {
      if (!item || typeof item.path !== "string" || typeof item.content !== "string") continue
      const base = path.basename(item.path)
      if (item.path !== base || base.includes("..")) {
        throw new StoreError("ARTIFACT_PATH_ESCAPE", `非法报告文件名：${item.path}`)
      }
      const target = path.resolve(paths.reportsDir, base)
      if (!insideRoot(paths.reportsDir, target)) {
        throw new StoreError("ARTIFACT_PATH_ESCAPE", `非法报告文件名：${item.path}`)
      }
      const existingReportStat = await assertNotSymlinkIfExists(target, `报告文件 ${item.path}`)
      const incomingDigest = digestBytes(Buffer.from(item.content, "utf8"))
      if (existingReportStat) {
        const oldBytes = await readFile(target)
        if (digestBytes(oldBytes) === incomingDigest) continue
        throw new StoreError("REPORT_IMMUTABLE_CONFLICT", `不可变报告 ${item.path} 已存在且内容不一致，禁止覆写`)
      }
      await atomicWrite(target, item.content)
    }

    // 2. 原子替换 task.json（唯一权威提交点）
    task.revision = (Number.isInteger(task.revision) ? task.revision : 0) + 1
    task.lastOpId = opId || randomUUID()
    task.updatedAt = new Date().toISOString()
    await atomicJson(paths.taskFile, task)

    // 3. 每个 revision 聚合为单条审计记录追加至 history.jsonl
    const events = [
      ...(Array.isArray(out.auditEvents) ? out.auditEvents : []),
      ...(out.auditEvent ? [out.auditEvent] : []),
    ].filter((ev) => ev && typeof ev === "object")

    if (events.length > 0) {
      const record =
        events.length === 1
          ? { rev: task.revision, ts: task.updatedAt, opId: task.lastOpId, ...events[0] }
          : { rev: task.revision, ts: task.updatedAt, opId: task.lastOpId, type: "batch", events }
      try {
        await appendJsonLine(paths.historyFile, record)
      } catch (err) {
        throw new StoreError(
          "AUDIT_APPEND_FAILED",
          `task.json (rev=${task.revision}) 已提交成功，但历史审计追加失败：${err.message}`,
          [{ committed: true, revision: task.revision, opId: task.lastOpId, auditPending: true }],
        )
      }
    }

    return out.result !== undefined ? out.result : task
  })
}

/**
 * 分页读取外置报告全文（支持按 reportId / deliveryId / attemptId 查找所有已登记报告或 reports/<id>.md）。
 */
export async function readReportSlice(projectRoot, taskId, reportId, { offset = 0, limit = 12_000 } = {}) {
  if (typeof reportId !== "string" || !reportId.trim()) {
    throw new StoreError("INVALID_PARAMS", "reportId 必须是非空字符串")
  }
  const cleanId = reportId.trim()
  const { task, paths } = await readTask(projectRoot, taskId)

  let projectRelative = null
  const delivery = Object.values(task.deliveries ?? {}).find(
    (d) => d.deliveryId === cleanId || d.reportId === cleanId || d.attemptId === cleanId,
  )
  if (delivery?.reportPath) {
    projectRelative = delivery.reportPath
  }
  if (!projectRelative) {
    for (const rev of Object.values(task.reviews ?? {})) {
      const seat = (rev.seats ?? []).find((s) => s.reportId === cleanId || s.attemptId === cleanId)
      if (seat?.reportPath) {
        projectRelative = seat.reportPath
        break
      }
    }
  }
  if (!projectRelative) {
    const att = Object.values(task.attempts ?? {}).find(
      (a) => a.reportId === cleanId || a.attemptId === cleanId,
    )
    if (att?.reportPath) {
      projectRelative = att.reportPath
    }
  }
  if (!projectRelative) {
    const bareId = cleanId.endsWith(".md") ? cleanId.slice(0, -3) : cleanId
    if (!REPORT_ID_PATTERN.test(bareId)) {
      throw new StoreError("INVALID_PARAMS", `非法的 reportId：${cleanId}`)
    }
    projectRelative = `.team-work/tasks/${taskId}/reports/${bareId}.md`
  }

  const normalized = normalizeProjectPath(projectRelative, { allowDirectory: false, allowControl: true })
  if (!normalized) {
    throw new StoreError("ARTIFACT_PATH_ESCAPE", `报告路径非法：${projectRelative}`)
  }
  const bytes = await readStableFileBytes(paths.projectRoot, normalized, { allowControl: true })
  const text = bytes.toString("utf8")
  const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0
  const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 48_000) : 12_000
  const slice = text.slice(safeOffset, safeOffset + safeLimit)
  const nextOffset = safeOffset + slice.length
  return {
    reportId: cleanId,
    path: normalized,
    totalChars: text.length,
    totalBytes: bytes.length,
    offset: safeOffset,
    limit: safeLimit,
    nextOffset: nextOffset < text.length ? nextOffset : null,
    truncated: nextOffset < text.length,
    content: slice,
  }
}
