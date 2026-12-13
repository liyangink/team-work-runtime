import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { BYTES_DIGEST_ALGORITHM, digestBytes, digestValue } from "../core/digest.mjs"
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
  detectVolumeCaseSensitivity,
  inspectWritableIdentity,
  normalizeProjectPath,
  readStableFileBytes,
  resolveVolumePolicies,
  writableIdentityOverlap,
  writableMatch,
  writablePathsOverlap,
} from "../core/path-guard.mjs"
import { parseRuleSections, readMergedRuleText } from "../core/rules-loader.mjs"

// 子进程压测入口：独立进程持文件锁读取-递增-原子写盘
if (process.argv.includes("--lock-worker")) {
  const lockPath = process.env.CORE_LOCK_PATH
  const dataPath = process.env.CORE_DATA_PATH
  const workerId = process.env.CORE_WORKER_ID
  const loops = Number(process.env.CORE_WORKER_LOOPS || "10")
  for (let i = 0; i < loops; i += 1) {
    await withOwnerLock(lockPath, async () => {
      const data = JSON.parse(await fsp.readFile(dataPath, "utf8"))
      data.counter += 1
      data.records.push(`${workerId}:${i}`)
      await atomicJson(dataPath, data)
    })
  }
  process.exit(0)
}

test("fs-atomic：原子写 0600 权限、损坏 JSON 检测与纯追加历史日志", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-core-fs-"))
  try {
    const file = path.join(dir, "nested", "state.json")
    await atomicJson(file, { ok: true, rev: 1 })
    const st = await fsp.lstat(file)
    assert.equal(st.mode & 0o777, 0o600)
    assert.deepEqual(await readJsonIfExists(file), { ok: true, rev: 1 })
    assert.equal(await readJsonIfExists(path.join(dir, "missing.json"), null), null)

    await atomicWrite(file, "{broken-json")
    await assert.rejects(() => readJsonIfExists(file), (err) => err instanceof StoreError && err.code === "STATE_CORRUPT")

    const logFile = path.join(dir, "history.jsonl")
    await appendJsonLine(logFile, { rev: 1, type: "a" })
    await appendJsonLine(logFile, { rev: 2, type: "b" })
    const lines = (await fsp.readFile(logFile, "utf8")).trim().split("\n").map(JSON.parse)
    assert.deepEqual(lines, [{ rev: 1, type: "a" }, { rev: 2, type: "b" }])
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test("withOwnerLock：多 OS 子进程并发零丢写，且可自动回收死进程/超时孤锁", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-core-lock-"))
  try {
    const lockPath = path.join(dir, "task.lock")
    const dataPath = path.join(dir, "task.json")
    await atomicJson(dataPath, { counter: 0, records: [] })

    const selfPath = fileURLToPath(import.meta.url)
    const runWorker = (workerId, loops) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [selfPath, "--lock-worker"], {
          env: {
            ...process.env,
            CORE_LOCK_PATH: lockPath,
            CORE_DATA_PATH: dataPath,
            CORE_WORKER_ID: workerId,
            CORE_WORKER_LOOPS: String(loops),
          },
          stdio: "inherit",
        })
        child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`worker exit ${code}`))))
      })

    await Promise.all([runWorker("W1", 10), runWorker("W2", 10), runWorker("W3", 10)])
    const finalData = JSON.parse(await fsp.readFile(dataPath, "utf8"))
    assert.equal(finalData.counter, 30)
    assert.equal(finalData.records.length, 30)

    // 死进程孤锁回收：已退出子进程 PID 留下的锁应被立即回收
    const exitedChild = spawn(process.execPath, ["-e", "process.exit(0)"])
    const deadPid = exitedChild.pid
    await new Promise((r) => exitedChild.on("close", r))
    await fsp.writeFile(lockPath, JSON.stringify({ ownerId: "dead-owner", pid: deadPid }))
    const entered = await withOwnerLock(lockPath, async () => "reclaimed")
    assert.equal(entered, "reclaimed")

    // 损坏且超过 staleMs 阈值的锁应被自动回收
    await fsp.writeFile(lockPath, "{half-written")
    await new Promise((r) => setTimeout(r, 30))
    const enteredStale = await withOwnerLock(lockPath, async () => "reclaimed-corrupt", { staleMs: 10 })
    assert.equal(enteredStale, "reclaimed-corrupt")

    // .lock.recovery 残留超龄且无存活 PID 持有的恢复锁也应被自动清理
    await fsp.writeFile(lockPath, JSON.stringify({ ownerId: "dead-owner", pid: deadPid }))
    await fsp.writeFile(`${lockPath}.recovery`, JSON.stringify({ ownerId: "dead-rec", pid: deadPid }))
    await new Promise((r) => setTimeout(r, 30))
    const enteredRec = await withOwnerLock(lockPath, async () => "reclaimed-recovery", { staleMs: 10 })
    assert.equal(enteredRec, "reclaimed-recovery")

    // 若 .lock.recovery 被存活进程持有（哪怕超过 staleMs），另一竞争者绝不能靠超时抢占破坏互斥
    const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"])
    try {
      await fsp.writeFile(lockPath, JSON.stringify({ ownerId: "dead-owner", pid: deadPid }))
      await fsp.writeFile(`${lockPath}.recovery`, JSON.stringify({ ownerId: "live-rec", pid: sleeper.pid }))
      await new Promise((r) => setTimeout(r, 25))
      await assert.rejects(
        () => withOwnerLock(lockPath, async () => "must-not-enter", { timeoutMs: 60, staleMs: 10 }),
        (e) => e.code === "LOCK_UNAVAILABLE",
      )
    } finally {
      sleeper.kill("SIGKILL")
      await new Promise((r) => sleeper.on("close", r))
      await fsp.rm(`${lockPath}.recovery`, { force: true }).catch(() => {})
      await fsp.rm(lockPath, { force: true }).catch(() => {})
    }
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test("digest：双口径隔离（canonical JSON vs 原始字节 Buffer）", () => {
  assert.equal(BYTES_DIGEST_ALGORITHM, "sha256-bytes-v1")
  assert.equal(digestValue({ b: 2, a: 1, skipped: undefined }), digestValue({ a: 1, b: 2 }))
  assert.notEqual(digestValue("abc"), digestBytes(Buffer.from("abc", "utf8")))
  assert.match(digestBytes(Buffer.from("hello", "utf8")), /^[a-f0-9]{64}$/)
  assert.throws(() => digestBytes("not-a-buffer"), TypeError)
})

test("path-guard：标识符白名单、写界重叠、大小写与物理 inode 校验及稳定读取", async () => {
  assert.equal(assertIdentifier("auth-refactor-01"), "auth-refactor-01")
  for (const bad of ["", "Auth", "../escape", "a/b", "a_b", "a".repeat(65)]) {
    assert.throws(() => assertIdentifier(bad), (err) => err instanceof StoreError && err.code === "INVALID_IDENTIFIER")
  }

  assert.equal(normalizeProjectPath(".team-work/tasks/a/task.json"), null)
  assert.equal(normalizeProjectPath(".team-work/tasks/a/task.json", { allowControl: true }), ".team-work/tasks/a/task.json")
  assert.equal(normalizeProjectPath("src/auth/", { allowDirectory: false }), null)
  assert.equal(normalizeProjectPath("src/auth/", { allowDirectory: true }), "src/auth/")
  assert.equal(normalizeProjectPath("../out.js"), null)

  assert.equal(writablePathsOverlap("docs/", "docs-x/", { caseInsensitive: false }), false)
  assert.equal(writablePathsOverlap("src/auth/", "src/auth/token.mjs", { caseInsensitive: false }), true)
  assert.equal(writablePathsOverlap("src/Auth/", "src/auth/token.mjs", { caseInsensitive: true }), true)
  assert.ok(writableMatch(["src/Auth/"], "src/auth/token.mjs", { caseInsensitive: true }))

  const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-core-path-"))
  try {
    await fsp.mkdir(path.join(ws, "src/auth"), { recursive: true })
    await fsp.writeFile(path.join(ws, "src/auth/index.mjs"), "export default 1\n", "utf8")
    await fsp.mkdir(path.join(ws, "outside"), { recursive: true })
    await fsp.writeFile(path.join(ws, "outside/secret.txt"), "secret\n", "utf8")
    await fsp.symlink(path.join(ws, "outside"), path.join(ws, "src/sym-dir"))

    const bytes = await readStableFileBytes(ws, "src/auth/index.mjs")
    assert.equal(bytes.toString("utf8"), "export default 1\n")
    await assert.rejects(() => readStableFileBytes(ws, "src/sym-dir/secret.txt"), (e) => e.code === "ARTIFACT_PATH_ESCAPE")
    await assert.rejects(() => readStableFileBytes(ws, "src/missing.txt"), (e) => e.code === "ARTIFACT_MISSING")

    await assert.rejects(() => inspectWritableIdentity(ws, "src/sym-dir/"), (e) => e.code === "ARTIFACT_PATH_ESCAPE")
    await assert.rejects(() => inspectWritableIdentity(ws, "src/auth"), (e) => e.code === "ARTIFACT_NOT_FILE")

    const idA = await inspectWritableIdentity(ws, "src/auth/NewDir/a.js")
    const idB = await inspectWritableIdentity(ws, "src/auth/newdir/")
    assert.equal(writableIdentityOverlap(idA, idB, { caseInsensitive: true }), true)
    assert.equal(writableIdentityOverlap(idA, idB, { caseInsensitive: false }), false)

    const idC = await inspectWritableIdentity(ws, "src/other/c.js")
    assert.equal(writableIdentityOverlap(idA, idC), false)

    // 从项目根顶层起均尚未创建的路径也应通过 rootMeta 正确判重
    const topA = await inspectWritableIdentity(ws, "top-new/")
    const topB = await inspectWritableIdentity(ws, "Top-New/a.mjs")
    assert.equal(writableIdentityOverlap(topA, topB, { caseInsensitive: true }), true)
    assert.equal(writableIdentityOverlap(topA, topB, { caseInsensitive: false }), false)

    // 同 inode 的大小写硬链接文件不可将大小写探测误导为 "insensitive"；无歧义目录能精确验证盘语义；unknown 必保守拦截冲突不放大授权
    await fsp.mkdir(path.join(ws, "CaseDir"))
    await fsp.writeFile(path.join(ws, "HardLinkA.txt"), "h")
    try {
      await fsp.link(path.join(ws, "HardLinkA.txt"), path.join(ws, "hardlinka.txt"))
    } catch {
      // 不敏感盘下创建大小写硬链接会报 EEXIST
    }
    const emptyProbeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-empty-probe-"))
    try {
      assert.equal(await detectVolumeCaseSensitivity(emptyProbeDir), "unknown")
    } finally {
      await fsp.rm(emptyProbeDir, { recursive: true, force: true })
    }
    const sens = await detectVolumeCaseSensitivity(ws)
    const dirFlipMatch = await fsp
      .lstat(path.join(ws, "casedir"))
      .then(() => true)
      .catch(() => false)
    assert.equal(sens, dirFlipMatch ? "insensitive" : "sensitive")
    assert.deepEqual(resolveVolumePolicies("unknown"), { conflictCaseInsensitive: true, authCaseInsensitive: false })
    assert.deepEqual(resolveVolumePolicies("sensitive"), { conflictCaseInsensitive: false, authCaseInsensitive: false })
    assert.deepEqual(resolveVolumePolicies("insensitive"), { conflictCaseInsensitive: true, authCaseInsensitive: true })
  } finally {
    await fsp.rm(ws, { recursive: true, force: true })
  }
})

test("rules-loader：三层优先级合并（用户含空文件覆盖 -> 出厂回退 -> 项目追加）", async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-core-rules-"))
  try {
    const userDir = path.join(root, "user")
    const pkgDir = path.join(root, "pkg")
    const projDir = path.join(root, "proj")
    await fsp.mkdir(path.join(userDir, "builder"), { recursive: true })
    await fsp.mkdir(path.join(pkgDir, "builder"), { recursive: true })
    await fsp.mkdir(path.join(pkgDir, "reviewer"), { recursive: true })
    await fsp.mkdir(path.join(projDir, "builder"), { recursive: true })

    await fsp.writeFile(path.join(pkgDir, "builder/index.md"), "## 规范\r\n- 出厂规范\r\n## 红线\r\n- 出厂红线\r\n")
    await fsp.writeFile(path.join(pkgDir, "reviewer/index.md"), "## 建议\n- 出厂审查建议\n")
    // 用户空文件应覆盖出厂（不回退）
    await fsp.writeFile(path.join(userDir, "builder/index.md"), "")
    await fsp.writeFile(path.join(projDir, "builder/index.md"), "## 建议\n- 项目追加建议\n")

    const resBuilder = await readMergedRuleText({
      userRulesDir: userDir,
      packageRulesDir: pkgDir,
      projectRulesDir: projDir,
      relativePath: "builder/index.md",
    })
    assert.equal(resBuilder.baselineLayer, "user")
    assert.equal(resBuilder.sections.规范, "")
    assert.equal(resBuilder.sections.红线, "")
    assert.equal(resBuilder.sections.建议, "- 项目追加建议")

    const resReviewer = await readMergedRuleText({
      userRulesDir: userDir,
      packageRulesDir: pkgDir,
      projectRulesDir: projDir,
      relativePath: "reviewer/index.md",
    })
    assert.equal(resReviewer.baselineLayer, "package")
    assert.equal(resReviewer.sections.建议, "- 出厂审查建议")

    const parsed = parseRuleSections("## 其他\n忽略内容\n## 规范\r\n- 规范1\r\n## 红线\n- 红线1\n")
    assert.deepEqual(parsed, { 规范: "- 规范1", 红线: "- 红线1", 建议: "" })

    await assert.rejects(
      () => readMergedRuleText({ userRulesDir: userDir, relativePath: "../outside.md" }),
      (e) => e.code === "RULE_PATH_ESCAPE",
    )

    // 规则目录内包含符号链接必须被拒绝
    await fsp.writeFile(path.join(root, "escape.md"), "leak")
    await fsp.symlink(path.join(root, "escape.md"), path.join(pkgDir, "builder/sym.md"))
    await assert.rejects(
      () => readMergedRuleText({ packageRulesDir: pkgDir, relativePath: "builder/sym.md" }),
      (e) => e.code === "RULE_PATH_ESCAPE",
    )
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test("fs-atomic：死亡主锁与死亡恢复锁并发争抢零双持锁者；死亡 .reclaim 安全拒接", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-dead-reclaim-"))
  try {
    const lockPath = path.join(dir, ".lock")
    const recPath = `${lockPath}.recovery`
    await fsp.writeFile(lockPath, JSON.stringify({ ownerId: "dead-main", pid: 999999 }))
    await fsp.writeFile(recPath, JSON.stringify({ ownerId: "dead-rec", pid: 999998 }))

    let inCritical = 0
    let maxConcurrent = 0
    let doneCount = 0
    await Promise.all(
      Array.from({ length: 10 }, () =>
        withOwnerLock(lockPath, async () => {
          inCritical += 1
          maxConcurrent = Math.max(maxConcurrent, inCritical)
          await new Promise((r) => setTimeout(r, 15))
          inCritical -= 1
          doneCount += 1
        }),
      ),
    )
    assert.equal(maxConcurrent, 1, "死亡恢复锁并发争抢绝不允许双持锁者")
    assert.equal(doneCount, 10)

    // 死亡 .reclaim 清理牌安全拒绝自动覆盖
    const lockPath2 = path.join(dir, "case2/.lock")
    await fsp.mkdir(path.dirname(lockPath2), { recursive: true })
    await fsp.writeFile(lockPath2, JSON.stringify({ ownerId: "dead-2", pid: 999999 }))
    await fsp.writeFile(`${lockPath2}.recovery`, JSON.stringify({ ownerId: "dead-rec-2", pid: 999998 }))
    await fsp.writeFile(
      `${lockPath2}.recovery.reclaim.id_dead-rec-2`,
      JSON.stringify({ ownerId: "dead-claim", pid: 999997 }),
    )
    await assert.rejects(
      () => withOwnerLock(lockPath2, async () => {}, { timeoutMs: 80 }),
      (e) => e.code === "LOCK_RECOVERY_CONTENTION",
    )

    // 新 P1-2：损坏且超龄（SyntaxError + 旧 mtime）恢复锁与主锁，在 bigint stat 下正常减算且安全回收不抛 TypeError
    const lockPath3 = path.join(dir, "case3/.lock")
    await fsp.mkdir(path.dirname(lockPath3), { recursive: true })
    await fsp.writeFile(lockPath3, "{corrupt-main")
    await fsp.writeFile(`${lockPath3}.recovery`, "{corrupt-recovery")
    const past = new Date(Date.now() - 5_000)
    await fsp.utimes(lockPath3, past, past)
    await fsp.utimes(`${lockPath3}.recovery`, past, past)
    let okCase3 = false
    await withOwnerLock(
      lockPath3,
      async () => {
        okCase3 = true
      },
      { staleMs: 50, timeoutMs: 500 },
    )
    assert.equal(okCase3, true, "超龄破损恢复锁应安全回收而不因 BigInt mtimeMs 报错")
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
})
