import { StoreError } from "../core/fs-atomic.mjs"
import { assertIdentifier } from "../core/path-guard.mjs"
import { deliveryForUnit, isDeliveredUnitStatus, reviewNodeState } from "./review-policy.mjs"

/**
 * 校验并去重 dependsOn（必须是数组，绝不把字符串或非数组静默吞掉）。
 */
export function normalizeDependsOn(rawDeps) {
  if (!Array.isArray(rawDeps)) {
    throw new StoreError("INVALID_PARAMS", "dependsOn 必须是字符串数组")
  }
  const out = []
  const seen = new Set()
  for (const dep of rawDeps) {
    assertIdentifier(dep, "dependsOn")
    if (seen.has(dep)) continue
    seen.add(dep)
    out.push(dep)
  }
  return out
}

/**
 * 在当前非 cancelled 包子图中检测有向环；若存在环路返回环路径数组，否则返回 null。
 */
export function detectCycle(unitsMap) {
  const units = unitsMap ?? {}
  const activeIds = Object.keys(units).filter((id) => units[id]?.status !== "cancelled")
  const activeSet = new Set(activeIds)
  const state = new Map()
  const stack = []

  function dfs(id) {
    state.set(id, 1)
    stack.push(id)
    const deps = Array.isArray(units[id]?.dependsOn) ? units[id].dependsOn : []
    for (const dep of deps) {
      if (!activeSet.has(dep)) continue
      const depState = state.get(dep) ?? 0
      if (depState === 1) {
        const idx = stack.indexOf(dep)
        return [...stack.slice(idx), dep]
      }
      if (depState === 0) {
        const cycle = dfs(dep)
        if (cycle) return cycle
      }
    }
    stack.pop()
    state.set(id, 2)
    return null
  }

  for (const id of activeIds.sort()) {
    if ((state.get(id) ?? 0) === 0) {
      const cycle = dfs(id)
      if (cycle) return cycle
    }
  }
  return null
}

/**
 * 断言活跃包依赖关系无环，出现环路时抛出 DAG_CYCLE_DETECTED。
 */
export function assertAcyclic(unitsMap) {
  const cycle = detectCycle(unitsMap)
  if (cycle) {
    throw new StoreError("DAG_CYCLE_DETECTED", `包依赖存在环路：${cycle.join(" -> ")}`, [{ cycle }])
  }
}

/**
 * 计算非 cancelled 包的拓扑层级（L0, L1, L2...）。
 */
export function computeTopologicalLevels(unitsMap) {
  assertAcyclic(unitsMap)
  const units = unitsMap ?? {}
  const activeIds = Object.keys(units)
    .filter((id) => units[id]?.status !== "cancelled")
    .sort()
  const activeSet = new Set(activeIds)
  const memo = new Map()

  function levelOf(id) {
    if (memo.has(id)) return memo.get(id)
    const deps = Array.isArray(units[id]?.dependsOn) ? units[id].dependsOn : []
    let maxParent = -1
    for (const dep of deps) {
      if (!activeSet.has(dep)) continue
      maxParent = Math.max(maxParent, levelOf(dep))
    }
    const lvl = maxParent + 1
    memo.set(id, lvl)
    return lvl
  }

  const levels = {}
  const byLevel = {}
  for (const id of activeIds) {
    const lvl = levelOf(id)
    levels[id] = lvl
    if (!byLevel[lvl]) byLevel[lvl] = []
    byLevel[lvl].push(id)
  }
  const orderedIds = Object.keys(byLevel)
    .map(Number)
    .sort((a, b) => a - b)
    .flatMap((lvl) => byLevel[lvl])

  return { levels, byLevel, orderedIds }
}

/**
 * 检查单个包的前置依赖状态。
 */
export function inspectDependencies(unitsMap, unitId, { task = null } = {}) {
  const units = unitsMap ?? {}
  const unit = units[unitId]
  if (!unit) {
    throw new StoreError("UNIT_NOT_FOUND", `包不存在：${unitId}`)
  }
  const deps = Array.isArray(unit.dependsOn) ? unit.dependsOn : []
  const unsatisfied = []
  const cancelledDeps = []
  const missingDeps = []

  for (const dep of deps) {
    const target = units[dep]
    if (!target) {
      missingDeps.push(dep)
    } else if (target.status === "cancelled") {
      cancelledDeps.push(dep)
    } else if (target.kind === "review") {
      const state = task && reviewNodeState(task, dep)
      if (!state?.ready) unsatisfied.push({ unitId: dep, status: state?.stale ? "stale" : state?.status ?? target.status })
    } else if (unit.kind === "review") {
      if (!isDeliveredUnitStatus(target.status) || !deliveryForUnit(task, dep, target.latestDeliveryId)) {
        unsatisfied.push({ unitId: dep, status: target.status })
      }
    } else if (target.status !== "done") {
      unsatisfied.push({ unitId: dep, status: target.status })
    }
  }

  const ready = unsatisfied.length === 0 && cancelledDeps.length === 0 && missingDeps.length === 0
  return { ready, unsatisfied, cancelledDeps, missingDeps }
}

/**
 * force 只绕过依赖状态等待，不把 check 中缺失或未核验的材料变成可用制品。
 */
export function assertDependenciesSatisfied(unitsMap, unitId, { force = false, reason = "", task = null } = {}) {
  const check = inspectDependencies(unitsMap, unitId, { task })
  if (check.missingDeps.length > 0) {
    throw new StoreError(
      "DEPENDENCY_MISSING",
      `包 ${unitId} 引用了不存在的前置包：${check.missingDeps.join(", ")}`,
      [check],
    )
  }
  if (check.ready) return { bypassed: false, check }
  if (force) {
    if (typeof reason !== "string" || !reason.trim()) {
      throw new StoreError("FORCE_REASON_REQUIRED", "使用 force 绕过前置依赖检查时必须提供非空 reason")
    }
    return { bypassed: true, reason: reason.trim(), check }
  }
  const detailParts = []
  if (check.unsatisfied.length > 0) {
    detailParts.push(`未完成前置包：${check.unsatisfied.map((x) => `${x.unitId}(${x.status})`).join(", ")}`)
  }
  if (check.cancelledDeps.length > 0) {
    detailParts.push(`已作废前置包：${check.cancelledDeps.join(", ")}`)
  }
  throw new StoreError(
    "DEPENDENCIES_UNSATISFIED",
    `包 ${unitId} 前置依赖尚未就绪（${detailParts.join("；")}）；可等待完成、修改 dependsOn 或传 force+reason 绕过`,
    [check],
  )
}
