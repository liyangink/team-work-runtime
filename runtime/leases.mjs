import { StoreError } from "../core/fs-atomic.mjs"
import { digestBytes } from "../core/digest.mjs"
import {
  detectVolumeCaseSensitivity,
  inspectWritableIdentity,
  normalizeProjectPath,
  readStableFileBytes,
  resolveProjectRoot,
  resolveVolumePolicies,
  writableIdentityOverlap,
  writableMatch,
  writablePathsOverlap,
} from "../core/path-guard.mjs"
import { isInFlightState } from "./review-policy.mjs"

// 审查席只占用它所属的审查节点，不占被审执行包。
function attemptBelongsToUnit(task, att, unitId) {
  if (att?.unitId !== unitId) return false
  if (att.role === "owner") return true
  return (att.role === "reviewer" || att.role === "expert") && task.reviews?.[att.reviewId]?.nodeId === unitId
}

/**
 * 校验并规范化包声明的 writeScope（冲突去重用当前卷实际大小写语义；授权绝不放大）。
 */
export async function assertValidWriteScope(projectRoot, writeScope = []) {
  if (!Array.isArray(writeScope)) {
    throw new StoreError("INVALID_PARAMS", "writeScope 必须是字符串数组（只读包传 []）")
  }
  const resolvedRoot = await resolveProjectRoot(projectRoot)
  const sensitivity = await detectVolumeCaseSensitivity(resolvedRoot)
  const { authCaseInsensitive } = resolveVolumePolicies(sensitivity)
  const deduped = []
  const seen = new Set()
  for (const raw of writeScope) {
    const norm = normalizeProjectPath(raw, { allowDirectory: true, allowControl: false })
    if (norm === null) {
      throw new StoreError("ARTIFACT_PATH_ESCAPE", `非法 writeScope 路径声明：${String(raw)}`)
    }
    await inspectWritableIdentity(resolvedRoot, norm)
    const key = authCaseInsensitive ? norm.toLowerCase() : norm
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(norm)
  }
  return deduped
}

/**
 * 检查包是否仍持有活跃/未停写保护租约，或尚存在在途执行实例（含只读包）。
 */
export function assertUnitLeaseFree(task, unitId, operation = "操作") {
  const lease = task.writeLeases?.[unitId]
  if (lease && (lease.state === "active" || lease.state === "retired_unsafe")) {
    throw new StoreError(
      "LEASE_LOCKED",
      `包 ${unitId} 存在未释放的写租约（state=${lease.state}, attempt=${lease.attemptId ?? "-"}），禁止${operation}`,
      [{ unitId, lease }],
    )
  }
  const activeAttempt = Object.values(task.attempts ?? {}).find(
    (att) => attemptBelongsToUnit(task, att, unitId) && (isInFlightState(att.transportState) || att.launchPending === true),
  )
  if (activeAttempt) {
    throw new StoreError(
      "ATTEMPT_ACTIVE",
      `包 ${unitId} 尚有在途执行实例（${activeAttempt.attemptId}, state=${activeAttempt.transportState}），禁止${operation}`,
      [{ unitId, attemptId: activeAttempt.attemptId, transportState: activeAttempt.transportState }],
    )
  }
}

/**
 * 断言候选写界在同任务内不与任何其他活跃或 retired_unsafe 写租约冲突（冲突校验保守）。
 */
export async function assertNoWriteScopeConflict(projectRoot, task, targetUnitId, requestedPaths, { caseInsensitiveOverride = null } = {}) {
  if (!Array.isArray(requestedPaths) || requestedPaths.length === 0) return
  const resolvedRoot = await resolveProjectRoot(projectRoot)
  const sensitivity = await detectVolumeCaseSensitivity(resolvedRoot)
  const caseInsensitive = caseInsensitiveOverride ?? resolveVolumePolicies(sensitivity).conflictCaseInsensitive

  const candidateIdentities = []
  for (const p of requestedPaths) {
    candidateIdentities.push({
      raw: p,
      identity: await inspectWritableIdentity(resolvedRoot, p),
    })
  }

  for (const [leaseUnitId, lease] of Object.entries(task.writeLeases ?? {})) {
    if (leaseUnitId === targetUnitId) continue
    if (!lease || (lease.state !== "active" && lease.state !== "retired_unsafe")) continue
    const leasedPaths = Array.isArray(lease.paths) ? lease.paths : []
    for (const activePath of leasedPaths) {
      let activeIdentity
      try {
        activeIdentity = await inspectWritableIdentity(resolvedRoot, activePath)
      } catch (err) {
        throw new StoreError(
          "WRITE_LEASE_IDENTITY_CORRUPT",
          `既有租约 ${leaseUnitId} (${activePath}) 的物理路径状态异常（${err.message}），拒绝在异常期间并发启动写包 ${targetUnitId}`,
          [{ conflictUnitId: leaseUnitId, conflictPath: activePath, reason: err.message }],
        )
      }
      for (const cand of candidateIdentities) {
        const lexicalConflict = writablePathsOverlap(cand.raw, activePath, { caseInsensitive })
        const physicalConflict = writableIdentityOverlap(cand.identity, activeIdentity, { caseInsensitive })
        if (lexicalConflict || physicalConflict) {
          throw new StoreError(
            "WRITE_SCOPE_CONFLICT",
            `写界冲突：包 ${targetUnitId} (${cand.raw}) 与同任务租约 ${leaseUnitId} (${activePath}, state=${lease.state}) 存在交叠`,
            [{ targetUnitId, path: cand.raw, conflictUnitId: leaseUnitId, conflictPath: activePath, state: lease.state }],
          )
        }
      }
    }
  }
}

/**
 * 校验交卷申报的 changedFiles 全部位于批准 writeScope 内（仅明确为不敏感盘才允许大小写折叠匹配，不扩大未知/敏感盘授权）。
 */
export async function assertChangedFilesWithinScope(projectRoot, unit, changedFiles, { caseInsensitiveOverride = null } = {}) {
  const scope = Array.isArray(unit.writeScope) ? unit.writeScope : []
  if (scope.length === 0) {
    if (Array.isArray(changedFiles) && changedFiles.length > 0) {
      throw new StoreError("READONLY_WRITE_VIOLATION", `只读包 ${unit.id} 严禁申报写产物：${changedFiles.join(", ")}`)
    }
    return { changedFiles: [], fileDigests: {} }
  }

  if (!Array.isArray(changedFiles)) {
    throw new StoreError("INVALID_CHANGED_FILES", `写包 ${unit.id} 调用 tw-submit 时 changedFiles 必须为数组（无修改传 []）`)
  }

  const resolvedRoot = await resolveProjectRoot(projectRoot)
  const sensitivity = await detectVolumeCaseSensitivity(resolvedRoot)
  const authCaseInsensitive = caseInsensitiveOverride ?? resolveVolumePolicies(sensitivity).authCaseInsensitive
  const normalizedFiles = []
  const fileDigests = {}
  const seen = new Set()

  for (const raw of changedFiles) {
    const norm = normalizeProjectPath(raw, { allowDirectory: false, allowControl: false })
    if (norm === null) {
      throw new StoreError("WRITE_SCOPE_VIOLATION", `包 ${unit.id} 申报了非法或越出项目范围的路径：${String(raw)}`)
    }
    if (!writableMatch(scope, norm, { caseInsensitive: authCaseInsensitive })) {
      throw new StoreError(
        "WRITE_SCOPE_VIOLATION",
        `包 ${unit.id} 申报的修改文件 ${norm} 越出了批准写界 [${scope.join(", ")}]`,
      )
    }
    const key = authCaseInsensitive ? norm.toLowerCase() : norm
    if (seen.has(key)) continue
    seen.add(key)
    normalizedFiles.push(norm)

    try {
      const bytes = await readStableFileBytes(resolvedRoot, norm, { allowControl: false })
      fileDigests[norm] = `sha256:${digestBytes(bytes)}`
    } catch (error) {
      if (error?.code !== "ARTIFACT_MISSING") {
        throw error
      }
      const identity = await inspectWritableIdentity(resolvedRoot, norm)
      if (!identity.missing) {
        const retryBytes = await readStableFileBytes(resolvedRoot, norm, { allowControl: false })
        fileDigests[norm] = `sha256:${digestBytes(retryBytes)}`
      } else {
        fileDigests[norm] = "deleted"
      }
    }
  }

  return { changedFiles: normalizedFiles, fileDigests }
}

export function acquireLease(task, { unitId, paths, attemptId }) {
  if (!Array.isArray(paths) || paths.length === 0) return null
  if (!task.writeLeases) task.writeLeases = {}
  const lease = {
    unitId,
    paths: [...paths],
    attemptId,
    state: "active",
    acquiredAt: new Date().toISOString(),
  }
  task.writeLeases[unitId] = lease
  return lease
}

export function markLeaseRetiredUnsafe(task, unitId, reason = "", { expectedAttemptId = null } = {}) {
  const lease = task.writeLeases?.[unitId]
  if (!lease) return null
  if (expectedAttemptId && lease.attemptId !== expectedAttemptId) {
    return null
  }
  lease.state = "retired_unsafe"
  lease.retiredAt = new Date().toISOString()
  if (reason) lease.reason = reason
  return lease
}

export function releaseLease(task, unitId, { expectedAttemptId = null, allowRetired = false } = {}) {
  const lease = task.writeLeases?.[unitId]
  if (!lease) return false
  if (!allowRetired && lease.state === "retired_unsafe") {
    return false
  }
  if (expectedAttemptId && lease.attemptId && lease.attemptId !== expectedAttemptId) {
    return false
  }
  delete task.writeLeases[unitId]
  return true
}

export function unlockRetiredLease(task, unitId, { expectedAttemptId = null } = {}) {
  const lease = task.writeLeases?.[unitId]
  if (!lease) {
    throw new StoreError("LEASE_NOT_RETIRED", `包 ${unitId} 当前没有需要解锁的写租约`)
  }
  if (expectedAttemptId && lease.attemptId !== expectedAttemptId) {
    throw new StoreError(
      "LEASE_CHANGED_CONFLICT",
      `包 ${unitId} 的写租约已从 ${expectedAttemptId} 变更为 ${lease.attemptId}，请基于最新状态重新核查后再解锁`,
    )
  }
  if (lease.state !== "retired_unsafe") {
    throw new StoreError(
      "LEASE_NOT_RETIRED",
      `包 ${unitId} 当前租约状态为 ${lease.state}（非 retired_unsafe），无法执行 unlock`,
    )
  }
  delete task.writeLeases[unitId]
  return true
}
