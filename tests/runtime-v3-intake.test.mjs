// 原套件按行为拆分；公共夹具不注册测试。
import { assert, fixture, initTask, mkdir, mkdtemp, path, readFile, readdir, registerDelivery, registerReview, taskExists, taskRoot, test, tmpdir, validName, writeFile } from "./support/runtime-v3-intake.mjs"


test("I1：任务名校验与目录唯一（open 重名拒绝）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tw-v3-"))
  assert.equal(validName("audit-q3"), true)
  assert.equal(validName("Bad_Name"), false)
  assert.equal(validName("../escape"), false)
  await initTask({ projectRoot: root, name: "t-1", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
  assert.equal(await taskExists(root, "t-1"), true)
  await assert.rejects(
    initTask({ projectRoot: root, name: "t-1", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] }),
    (error) => error.code === "TASK_EXISTS" && /已存在/.test(error.message),
  )
})

test("initTask 目录骨架：只创建运行时实际使用的目录（无 decisions/、gates/ 残留）", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tw-v3-"))
  await initTask({ projectRoot: root, name: "skel-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
  const entries = await readdir(taskRoot(root, "skel-t"), { withFileTypes: true })
  const names = entries.map((e) => e.name).sort()
  // 决定存单文件 decisions.json（首次决定时才落盘）、门禁判定不落盘（charter §5）——骨架里没有这两个目录
  assert.deepEqual(names, ["artifacts.json", "intent.json", "journal.jsonl", "locks", "reports", "scope.json", "snapshots"])
  for (const dir of ["locks", "reports", "snapshots"]) {
    assert.equal(entries.find((e) => e.name === dir)?.isDirectory(), true, `${dir} 应为目录`)
  }
})

test("deliver 目录授权：尾斜杠条目覆盖其下路径且 kind 继承条目声明", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  await dispatch({ key: "w1-dir001", kind: "produce", role: "owner", round: 1, writable: [{ path: "review/", artifactKind: "code-review" }] })
  await mkdir(path.join(projectRoot, "review"), { recursive: true })
  await writeFile(path.join(projectRoot, "review", "findings-defects.md"), "# 审查\n缺陷清单", "utf8")
  const receipt = await registerDelivery({ projectRoot, task, dispatchKey: "w1-dir001", payload: { outcome: "delivered", summary: "目录交付", paths: ["review/findings-defects.md"], checks: [], unresolved: [] } })
  assert.equal(receipt.accepted, true)
  assert.equal(receipt.registered[0].path, "review/findings-defects.md")
  const t2 = await reload()
  assert.equal(t2.artifacts.items.find((i) => i.path === "review/findings-defects.md")?.kind, "code-review", "kind 继承目录条目的 artifactKind")
})

test("deliver 目录授权边界：前缀不误匹配（review/ 不覆盖 review-x/）；范围外拒绝文案含 blocked 恢复引导", async () => {
  const { projectRoot, task, dispatch } = await fixture()
  await dispatch({ key: "w1-dir002", kind: "produce", role: "owner", round: 1, writable: [{ path: "review/", artifactKind: "code-review" }] })
  await mkdir(path.join(projectRoot, "review-x"), { recursive: true })
  await writeFile(path.join(projectRoot, "review-x", "a.md"), "x", "utf8")
  await assert.rejects(
    registerDelivery({ projectRoot, task, dispatchKey: "w1-dir002", payload: { outcome: "delivered", summary: "越界", paths: ["review-x/a.md"], checks: [], unresolved: [] } }),
    (error) => error.code === "INTAKE_REJECTED"
      && error.reasons.some((r) => r.includes("review-x/a.md") && r.includes("不在本派单可写范围") && r.includes("目录条目以 / 结尾"))
      && error.reasons.some((r) => r.includes("--outcome blocked") && /用户明确.*授权/.test(r) && !r.includes("Lead 将扩大可写范围")),
  )
})

test("deliver 精确条目不扩张：无尾斜杠条目仅匹配自身", async () => {
  const { projectRoot, task, dispatch } = await fixture()
  await dispatch({ key: "w1-exact01", kind: "produce", role: "owner", round: 1, writable: [{ path: "docs", artifactKind: "code-review" }] })
  await mkdir(path.join(projectRoot, "docs"), { recursive: true })
  await writeFile(path.join(projectRoot, "docs", "a.md"), "x", "utf8")
  await assert.rejects(
    registerDelivery({ projectRoot, task, dispatchKey: "w1-exact01", payload: { outcome: "delivered", summary: "越界", paths: ["docs/a.md"], checks: [], unresolved: [] } }),
    (error) => error.code === "INTAKE_REJECTED" && error.reasons.some((r) => r.includes("docs/a.md") && r.includes("目录条目以 / 结尾")),
  )
})

test("deliver：登记产出物 + 快照 + journal（E2E-16：路径即身份）", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  await dispatch({ key: "w1-abc123", kind: "produce", role: "owner", round: 1, writable: [{ path: "CODE_REVIEW.md", artifactKind: "code-review" }] })
  await writeFile(path.join(projectRoot, "CODE_REVIEW.md"), "# 审查\n发现 X", "utf8")

  const receipt = await registerDelivery({ projectRoot, task, dispatchKey: "w1-abc123", payload: { outcome: "delivered", summary: "完成八视角审查", paths: ["CODE_REVIEW.md"], checks: [{ new: "npm test", result: "pass" }], unresolved: [] } })
  assert.equal(receipt.accepted, true)
  assert.equal(receipt.registered[0].path, "CODE_REVIEW.md")

  const after = await reload()
  assert.equal(after.artifacts.items.length, 1)
  assert.equal(after.artifacts.items[0].kind, "code-review")
  assert.equal(after.artifacts.items[0].stage, "code-review")
  const snapshot = JSON.parse(await readFile(path.join(after.root, "snapshots", `${receipt.registered[0].digest}.json`), "utf8"))
  assert.equal(snapshot.format, "bytes-v1")
  assert.equal(Buffer.from(snapshot.data, snapshot.encoding ?? "base64").toString("utf8"), "# 审查\n发现 X")

  // 原地修订：同路径 → 同制品新 digest，旧快照保留（I8 恢复源 + E2E-16 同路径同制品）
  await dispatch({ key: "w3-def456", kind: "respond", role: "owner", round: 2, writable: [{ path: "CODE_REVIEW.md", artifactKind: "code-review" }] })
  await writeFile(path.join(projectRoot, "CODE_REVIEW.md"), "# 审查 v2\n补齐", "utf8")
  const r2 = await registerDelivery({ projectRoot, task: after, dispatchKey: "w3-def456", payload: { outcome: "delivered", summary: "补齐缺口", paths: ["CODE_REVIEW.md"], checks: [] } })
  const final = await reload()
  assert.equal(final.artifacts.items.length, 1, "同路径不产生第二个制品")
  assert.equal(final.artifacts.items[0].digest, r2.registered[0].digest)
  const oldSnapshot = JSON.parse(await readFile(path.join(final.root, "snapshots", `${receipt.registered[0].digest}.json`), "utf8"))
  assert.equal(Buffer.from(oldSnapshot.data, oldSnapshot.encoding ?? "base64").toString("utf8"), "# 审查\n发现 X", "旧版本快照保留")
})

test("交付回执：blocked 不移除有效清单，同 key 解除阻塞后仍比较前置 delivered", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  const writable = [{ path: "X.md", artifactKind: "code-review" }, { path: "Y.md", artifactKind: "code-review" }]
  await writeFile(path.join(projectRoot, "X.md"), "X", "utf8")
  await writeFile(path.join(projectRoot, "Y.md"), "Y", "utf8")
  await dispatch({ key: "owner-a", kind: "produce", role: "owner", round: 1, writable })
  await registerDelivery({ projectRoot, task, dispatchKey: "owner-a", payload: { outcome: "delivered", summary: "初稿", paths: ["X.md", "Y.md"] } })
  const blocked = { outcome: "blocked", summary: "暂时受阻", paths: [] }
  const sameKeyBlocked = await registerDelivery({ projectRoot, task, dispatchKey: "owner-a", payload: blocked })
  assert.equal(sameKeyBlocked.ver, 2)
  assert.deepEqual(sameKeyBlocked.manifest, [])
  assert.equal(sameKeyBlocked.added, undefined)
  assert.equal(sameKeyBlocked.removed, undefined, "blocked 不应报告原清单被移除")
  assert.deepEqual((await reload()).artifacts.items.map((item) => item.path).sort(), ["X.md", "Y.md"], "blocked 不替换有效清单")
  await dispatch({ key: "owner-b", kind: "respond", role: "owner", round: 2, writable })
  const newKeyBlocked = await registerDelivery({ projectRoot, task, dispatchKey: "owner-b", payload: blocked })
  assert.equal(newKeyBlocked.removed, undefined)
  const blockedRetry = await registerDelivery({ projectRoot, task, dispatchKey: "owner-b", payload: blocked })
  assert.equal(blockedRetry.idempotent, true)
  assert.deepEqual(blockedRetry.manifest, [], "blocked 幂等回执也带空清单")
  assert.equal(blockedRetry.removed, undefined)
  const recovered = await registerDelivery({ projectRoot, task, dispatchKey: "owner-b", payload: { outcome: "delivered", summary: "继续交付", paths: ["X.md"] } })
  assert.equal(recovered.ver, 2, "同 key 从 blocked 继续交付仍递增版本")
  assert.deepEqual(recovered.manifest, ["X.md"])
  assert.equal(recovered.added, undefined)
  assert.deepEqual(recovered.removed, ["Y.md"], "被 blocked 隔开的有效基线仍是 X/Y")
})

test("blocked 回执说明保留有效清单，不使用 delivered 的移出提示", async () => {
  const { projectRoot, task, dispatch } = await fixture()
  await dispatch({ key: "hint-owner", kind: "produce", role: "owner", round: 1, writable: [] })
  const blocked = await registerDelivery({ projectRoot, task, dispatchKey: "hint-owner", payload: { outcome: "blocked", summary: "受阻", paths: [] } })
  assert.match(blocked.hint, /保留|不覆盖/, "阻塞提示应明确保留有效清单")
  assert.doesNotMatch(blocked.hint, /移出/, "阻塞不得声称旧制品被移出")
})

test("deliver：越权路径同步拒绝并给修复指引（E2E-17 语义 + I5）", async () => {
  const { projectRoot, task, dispatch } = await fixture()
  await dispatch({ key: "w1-abc123", kind: "produce", role: "owner", round: 1, writable: [{ path: "CODE_REVIEW.md", artifactKind: "code-review" }] })
  await assert.rejects(
    registerDelivery({ projectRoot, task, dispatchKey: "w1-abc123", payload: { outcome: "delivered", summary: "s", paths: ["src/auth.ts"] } }),
    (error) => error.code === "INTAKE_REJECTED" && /不在本派单可写范围/.test(error.message) && /CODE_REVIEW.md/.test(error.message),
  )
})

test("deliver：同 key 重交幂等覆盖（E2E-10：重试不烧 key、不产生第二身份）", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  await dispatch({ key: "w1-abc123", kind: "produce", role: "owner", round: 1, writable: [{ path: "CODE_REVIEW.md", artifactKind: "code-review" }] })
  await writeFile(path.join(projectRoot, "CODE_REVIEW.md"), "v1", "utf8")
  await registerDelivery({ projectRoot, task, dispatchKey: "w1-abc123", payload: { outcome: "delivered", summary: "第一次", paths: ["CODE_REVIEW.md"] } })
  await writeFile(path.join(projectRoot, "CODE_REVIEW.md"), "v2", "utf8")
  await registerDelivery({ projectRoot, task, dispatchKey: "w1-abc123", payload: { outcome: "delivered", summary: "重试修正", paths: ["CODE_REVIEW.md"] } })
  const after = await reload()
  assert.equal(after.artifacts.items.length, 1)
  // 新契约：同 key 变内容 → 新 ver 的报告事实（journal），报告文件只保留最新 ver 缓存
  const same = after.reports.filter((r) => r.dispatchKey === "w1-abc123")
  assert.equal(same.length, 2, "两个 ver 的报告事实")
  assert.deepEqual(same.map((r) => r.ver), [1, 2])
  assert.equal(new Set(same.map((r) => r.reportId)).size, 1, "同一报告身份（key+ver 递增，不产生第二身份）")
})

test("review：无 paths 参数、Challenger 不得填 verdict、Expert 必填 verdict（E2E-05/09）", async () => {
  const { projectRoot, task, dispatch } = await fixture()
  await dispatch({ key: "w2-c1", kind: "review", role: "challenger", round: 1, writable: [] })
  await assert.rejects(
    registerReview({ projectRoot, task, dispatchKey: "w2-c1", payload: { summary: "s", recommendation: "accept", verdict: { outcome: "accept" } } }),
    (error) => error.code === "INTAKE_REJECTED" && /Challenger 不得提交 verdict/.test(error.message),
  )
  await assert.rejects(
    registerReview({ projectRoot, task, dispatchKey: "w2-c1", payload: { summary: "s" } }),
    (error) => error.code === "INTAKE_REJECTED" && /recommendation 必填/.test(error.message) && /只评价被审的这版交付/.test(error.message),
  )
  const ok = await registerReview({ projectRoot, task, dispatchKey: "w2-c1", payload: { summary: "覆盖充分", recommendation: "accept", findings: [{ severity: "risk", statement: "并发覆盖不足" }] } })
  assert.equal(ok.accepted, true)
  assert.ok(ok.reviewedDigest, "review 记录被审制品指纹")
})

test("I1：收单时重新核验对象，符号链接或非普通文件拒绝且不登记制品", async () => {
  const { symlink, rmdir } = await import("node:fs/promises")
  const { projectRoot, task, dispatch, reload } = await fixture()
  await dispatch({ key: "ks", kind: "produce", role: "owner", round: 1, writable: [{ path: "R.md", artifactKind: "code-review" }] })
  const target = path.join(projectRoot, "R.md")
  const before = await reload()
  // 派发时尚未创建的路径在收单时仍须是实际普通文件，而不是目录或链接。
  const report = () => registerDelivery({ projectRoot, task, dispatchKey: "ks", payload: { outcome: "delivered", summary: "s", paths: ["R.md"] } })
  await mkdir(target)
  await assert.rejects(report(), error => error.code === "ARTIFACT_NOT_FILE")
  await rmdir(target)
  await writeFile(path.join(projectRoot, "sample.md"), "合成内容")
  await symlink("sample.md", target)
  await assert.rejects(report(), error => error.issues?.some(i=>i.rule==="artifact-path"||i.message.includes("符号链接"))===true)
  const after = await reload()
  assert.equal(after.artifacts.items.length, 0)
  assert.deepEqual(after.journal, before.journal)
})

test("review：Expert 裁决形状同步校验", async () => {
  const { projectRoot, task, dispatch } = await fixture()
  await dispatch({ key: "w3-e1", kind: "verdict", role: "expert", round: 1, writable: [] })
  await assert.rejects(
    registerReview({ projectRoot, task, dispatchKey: "w3-e1", payload: { summary: "s", recommendation: "accept" } }),
    (error) => error.code === "INTAKE_REJECTED" && /verdict/.test(error.message),
  )
  const ok = await registerReview({ projectRoot, task, dispatchKey: "w3-e1", payload: { summary: "证据充分，进入门禁", verdict: "accept" } })
  assert.equal(ok.accepted, true)
})
