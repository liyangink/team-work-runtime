import assert from "node:assert/strict"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import { StoreError } from "../core/fs-atomic.mjs"
import { assertAcyclic, assertDependenciesSatisfied, computeTopologicalLevels, inspectDependencies } from "../runtime/dag.mjs"
import {
  acquireLease,
  assertChangedFilesWithinScope,
  assertNoWriteScopeConflict,
  assertUnitLeaseFree,
  assertValidWriteScope,
  markLeaseRetiredUnsafe,
  releaseLease,
  unlockRetiredLease,
} from "../runtime/leases.mjs"

test("dag：环路检测、L0/L1/L2 拓扑分层、依赖作废与 force 边界", () => {
  const acyclic = {
    a: { id: "a", status: "done", dependsOn: [] },
    b: { id: "b", status: "pending", dependsOn: ["a"] },
    c: { id: "c", status: "pending", dependsOn: ["a"] },
    d: { id: "d", status: "pending", dependsOn: ["b", "c"] },
    x: { id: "x", status: "cancelled", dependsOn: ["d"] },
  }
  assertAcyclic(acyclic)
  const topo = computeTopologicalLevels(acyclic)
  assert.deepEqual(topo.byLevel, { 0: ["a"], 1: ["b", "c"], 2: ["d"] })
  assert.equal(topo.levels.x, undefined)

  const cyclic = {
    a: { id: "a", status: "pending", dependsOn: ["b"] },
    b: { id: "b", status: "pending", dependsOn: ["c"] },
    c: { id: "c", status: "pending", dependsOn: ["a"] },
  }
  assert.throws(() => assertAcyclic(cyclic), (err) => err instanceof StoreError && err.code === "DAG_CYCLE_DETECTED")

  // force 必须附非空 reason，且不可绕过缺失依赖
  assert.throws(
    () => assertDependenciesSatisfied(acyclic, "d", { force: false }),
    (err) => err.code === "DEPENDENCIES_UNSATISFIED",
  )
  assert.throws(
    () => assertDependenciesSatisfied(acyclic, "d", { force: true, reason: "   " }),
    (err) => err.code === "FORCE_REASON_REQUIRED",
  )
  const forced = assertDependenciesSatisfied(acyclic, "d", { force: true, reason: "Mock 接口已稳定" })
  assert.equal(forced.bypassed, true)

  const withMissing = { a: { id: "a", status: "pending", dependsOn: ["ghost"] } }
  assert.throws(
    () => assertDependenciesSatisfied(withMissing, "a", { force: true, reason: "尝试强绕" }),
    (err) => err.code === "DEPENDENCY_MISSING",
  )

  const withCancelled = {
    old: { id: "old", status: "cancelled", dependsOn: [] },
    cur: { id: "cur", status: "pending", dependsOn: ["old"] },
  }
  const depCheck = inspectDependencies(withCancelled, "cur")
  assert.equal(depCheck.ready, false)
  assert.deepEqual(depCheck.cancelledDeps, ["old"])
})

test("leases：按租约自身状态互斥、物理大小写/软链交叠与 changedFiles 越界拦截", async () => {
  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-rt-lease-"))
  try {
    await fsp.mkdir(path.join(ws, "src/auth"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src/auth/token.mjs"), "export const t = 1\n")
    await fsp.mkdir(path.join(ws, "src/ui"), { recursive: true })
    await fsp.mkdir(path.join(ws, "outside"), { recursive: true })
    await fsp.symlink(path.join(ws, "outside"), path.join(ws, "src/sym"))

    await assert.rejects(() => assertValidWriteScope(ws, ["src/sym/"]), (e) => e.code === "ARTIFACT_PATH_ESCAPE")
    const validScope = await assertValidWriteScope(ws, ["src/auth/", "src/auth/"])
    assert.deepEqual(validScope, ["src/auth/"])

    // 即便 unit.status 已经是 done/reviewing，只要 writeLeases 仍是 active，必须继续互斥拦截
    const task = {
      units: { u1: { id: "u1", status: "reviewing", writeScope: ["src/auth/"] } },
      writeLeases: {},
    }
    acquireLease(task, { unitId: "u1", paths: ["src/auth/"], attemptId: "att-1" })
    assert.throws(() => assertUnitLeaseFree(task, "u1", "修改写界"), (e) => e.code === "LEASE_LOCKED")
    // 明确区分大小写语义：对于尚未创建的多级目录，不敏感模式下拦截，敏感模式下允许区分且不扩大授权
    await assert.rejects(
      () => assertNoWriteScopeConflict(ws, task, "u2", ["src/Auth/sub.mjs"], { caseInsensitiveOverride: true }),
      (e) => e.code === "WRITE_SCOPE_CONFLICT",
    )
    acquireLease(task, { unitId: "u-new", paths: ["future/Auth/"], attemptId: "att-new" })
    await assertNoWriteScopeConflict(ws, task, "u2", ["future/auth/sub.mjs"], { caseInsensitiveOverride: false })
    await assert.rejects(
      () => assertNoWriteScopeConflict(ws, task, "u2", ["future/auth/sub.mjs"], { caseInsensitiveOverride: true }),
      (e) => e.code === "WRITE_SCOPE_CONFLICT",
    )
    releaseLease(task, "u-new")
    await assert.rejects(
      () => assertChangedFilesWithinScope(ws, { id: "u1", writeScope: ["src/auth/"] }, ["src/Auth/token.mjs"], { caseInsensitiveOverride: false }),
      (e) => e.code === "WRITE_SCOPE_VIOLATION",
    )
    // 不交叠目录允许并行
    await assertNoWriteScopeConflict(ws, task, "u3", ["src/ui/"])

    markLeaseRetiredUnsafe(task, "u1", "stopped")
    await assert.rejects(
      () => assertNoWriteScopeConflict(ws, task, "u2", ["src/auth/"]),
      (e) => e.code === "WRITE_SCOPE_CONFLICT",
    )
    unlockRetiredLease(task, "u1")
    assertUnitLeaseFree(task, "u1", "修改写界")

    // changedFiles 校验（含字节摘要与删除标记）
    await assert.rejects(
      () => assertChangedFilesWithinScope(ws, { id: "u1", writeScope: ["src/auth/"] }, undefined),
      (e) => e.code === "INVALID_CHANGED_FILES",
    )
    await assert.rejects(
      () => assertChangedFilesWithinScope(ws, { id: "u1", writeScope: ["src/auth/"] }, ["src/ui/btn.mjs"]),
      (e) => e.code === "WRITE_SCOPE_VIOLATION",
    )
    await assert.rejects(
      () => assertChangedFilesWithinScope(ws, { id: "ro", writeScope: [] }, ["src/auth/token.mjs"]),
      (e) => e.code === "READONLY_WRITE_VIOLATION",
    )

    const checked = await assertChangedFilesWithinScope(ws, { id: "u1", writeScope: ["src/auth/"] }, [
      "src/auth/token.mjs",
      "src/auth/removed.mjs",
    ])
    assert.match(checked.fileDigests["src/auth/token.mjs"], /^sha256:[a-f0-9]{64}$/)
    assert.equal(checked.fileDigests["src/auth/removed.mjs"], "deleted")

    // 若已持租约目录被中途篡改为符号链接，assertNoWriteScopeConflict 不可吞错放行
    await fsp.rm(path.join(ws, "src/auth"), { recursive: true, force: true })
    await fsp.symlink(path.join(ws, "outside"), path.join(ws, "src/auth"))
    acquireLease(task, { unitId: "u1", paths: ["src/auth/"], attemptId: "att-bad" })
    await assert.rejects(
      () => assertNoWriteScopeConflict(ws, task, "u3", ["src/ui/"]),
      (e) => e.code === "WRITE_LEASE_IDENTITY_CORRUPT",
    )

    releaseLease(task, "u1")
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})
