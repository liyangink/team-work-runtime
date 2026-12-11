// 原套件按行为拆分；公共夹具不注册测试。
import { asLegacySemantics, assert, autoCaller, caller, digestValue, fixture, loadTask, makeProject, openTask, path, policy, readFile, readdir, registerDelivery, registerReview, taskRoot, test, workflow, writeFile } from "../support/runtime-v3-intake.mjs"


test("交付回执：评审返工换 key 后按同包上一份完整清单计算增删", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  const writable = [{ path: "X.md", artifactKind: "code-review" }, { path: "Y.md", artifactKind: "code-review" }]
  await writeFile(path.join(projectRoot, "X.md"), "初稿 X", "utf8")
  await writeFile(path.join(projectRoot, "Y.md"), "初稿 Y", "utf8")
  await dispatch({ key: "owner-first", kind: "produce", role: "owner", round: 1, package: "draft", stage: "code-review", writable })
  const first = await registerDelivery({ projectRoot, task, dispatchKey: "owner-first", payload: { outcome: "delivered", summary: "初稿", paths: ["X.md", "Y.md"] } })
  assert.deepEqual(first.manifest, ["X.md", "Y.md"])
  assert.deepEqual(first.added, ["X.md", "Y.md"], "首份清单中的路径均为新增")
  await dispatch({ key: "challenger-first", kind: "review", role: "challenger", round: 1, stage: "code-review", writable: [] })
  const review = await registerReview({ projectRoot, task, dispatchKey: "challenger-first", payload: { summary: "需要返工", recommendation: "rework", findings: [{ severity: "risk", statement: "修改初稿", disposition: "must-fix", scope: { kind: "all-covered" } }] } })
  assert.equal(review.accepted, true, "先完成真实返工评审")
  await dispatch({ key: "owner-rework", kind: "respond", role: "owner", round: 2, package: "draft", stage: "code-review", writable })
  const rework = await registerDelivery({ projectRoot, task, dispatchKey: "owner-rework", payload: { outcome: "delivered", summary: "返工", paths: ["X.md"] } })
  assert.deepEqual(rework.manifest, ["X.md"])
  assert.equal(rework.added, undefined, "X 已在前置基线中，不得报新增")
  assert.deepEqual(rework.removed, ["Y.md"], "新 key 也须报告前置基线移出的 Y")
  assert.deepEqual((await reload()).artifacts.items.map((item) => item.path), ["X.md"])
  assert.equal(await readFile(path.join(projectRoot, "Y.md"), "utf8"), "初稿 Y", "移出清单不删除磁盘文件")
})

test("交付回执：同 key 幂等保留清单，换 key 或只改内容不报告路径增删", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  const writable = [{ path: "X.md", artifactKind: "code-review" }, { path: "Y.md", artifactKind: "code-review" }]
  await writeFile(path.join(projectRoot, "X.md"), "X1", "utf8")
  await writeFile(path.join(projectRoot, "Y.md"), "Y1", "utf8")
  await dispatch({ key: "owner-a", kind: "produce", role: "owner", round: 1, writable })
  const payload = { outcome: "delivered", summary: "完整交付", paths: ["Y.md", "X.md"] }
  const first = await registerDelivery({ projectRoot, task, dispatchKey: "owner-a", payload })
  const beforeRetry = await reload()
  const retry = await registerDelivery({ projectRoot, task, dispatchKey: "owner-a", payload })
  assert.equal(retry.idempotent, true)
  assert.equal(retry.ver, first.ver)
  assert.deepEqual(retry.registered, first.registered)
  assert.deepEqual(retry.manifest, ["X.md", "Y.md"], "幂等回执包含规范化完整清单")
  assert.equal((await reload()).journal.length, beforeRetry.journal.length, "幂等不新增报告事件")
  await dispatch({ key: "owner-b", kind: "respond", role: "owner", round: 2, writable })
  const next = await registerDelivery({ projectRoot, task, dispatchKey: "owner-b", payload })
  assert.deepEqual(next.manifest, ["X.md", "Y.md"])
  assert.equal(next.added, undefined, "换 key 但清单相同不得误报新增")
  assert.equal(next.removed, undefined)
  await writeFile(path.join(projectRoot, "X.md"), "X2", "utf8")
  const changed = await registerDelivery({ projectRoot, task, dispatchKey: "owner-b", payload })
  assert.equal(changed.ver, 2, "内容变化仍按同 key 产生新版本")
  assert.equal(changed.idempotent, undefined)
  assert.equal(changed.added, undefined, "只改内容不改变路径归属")
  assert.equal(changed.removed, undefined)
  assert.deepEqual(changed.manifest, ["X.md", "Y.md"])
})

test("交付回执：旧 key 同载荷可幂等重显，但不得用新载荷覆盖更新基线", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  const writable = [{ path: "X.md", artifactKind: "code-review" }, { path: "Y.md", artifactKind: "code-review" }, { path: "Z.md", artifactKind: "code-review" }]
  for (const name of ["X.md", "Y.md", "Z.md"]) await writeFile(path.join(projectRoot, name), name, "utf8")
  await dispatch({ key: "owner-a", kind: "produce", role: "owner", round: 1, package: "draft", writable })
  const old = { outcome: "delivered", summary: "初稿", paths: ["X.md", "Y.md"] }
  await registerDelivery({ projectRoot, task, dispatchKey: "owner-a", payload: old })
  await dispatch({ key: "owner-b", kind: "respond", role: "owner", round: 2, package: "draft", writable })
  await registerDelivery({ projectRoot, task, dispatchKey: "owner-b", payload: { outcome: "delivered", summary: "新版", paths: ["X.md", "Z.md"] } })
  const before = await reload()
  const unchangedLate = await registerDelivery({ projectRoot, task, dispatchKey: "owner-a", payload: old })
  assert.equal(unchangedLate.idempotent, true, "旧 key 的相同交付仍按自身报告幂等")
  assert.deepEqual(unchangedLate.manifest, ["X.md", "Y.md"])
  await assert.rejects(registerDelivery({ projectRoot, task, dispatchKey: "owner-a", payload: { ...old, summary: "迟到修订" } }), (error) => error.code === "INTAKE_REJECTED" && /基线版本已变化/.test(error.message))
  const after = await reload()
  assert.deepEqual(after.journal, before.journal)
  assert.deepEqual(after.artifacts.items.map(item => item.path).sort(), ["X.md", "Z.md"])
})

test("交付回执：不同包的独立清单不能污染当前包的前置基线", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  const writable = [{ path: "X.md", artifactKind: "code-review" }, { path: "Y.md", artifactKind: "code-review" }]
  const other = [{ path: "U.md", artifactKind: "code-review" }]
  const plan = await autoCaller(projectRoot)(["plan", "--task", "audit-x", "--packages", JSON.stringify([
    { id: "draft", writable: ["X.md:code-review", "Y.md:code-review"], done: ["草稿"] },
    { id: "other", writable: ["U.md:code-review"], done: ["其他包"] },
  ])])
  assert.equal(plan.ok, true, JSON.stringify(plan))
  for (const name of ["X.md", "Y.md", "U.md"]) await writeFile(path.join(projectRoot, name), name, "utf8")
  await dispatch({ key: "draft-first", waveId: "fixture-pair", kind: "produce", role: "owner", round: 1, package: "draft", writable })
  await dispatch({ key: "other-package", waveId: "fixture-pair", kind: "produce", role: "owner", round: 1, package: "other", writable: other })
  await registerDelivery({ projectRoot, task, dispatchKey: "draft-first", payload: { outcome: "delivered", summary: "草稿", paths: ["X.md", "Y.md"] } })
  await registerDelivery({ projectRoot, task, dispatchKey: "other-package", payload: { outcome: "delivered", summary: "其他包", paths: ["U.md"] } })
  await dispatch({ key: "draft-next", kind: "respond", role: "owner", round: 2, package: "draft", writable })
  const next = await registerDelivery({ projectRoot, task, dispatchKey: "draft-next", payload: { outcome: "delivered", summary: "草稿返工", paths: ["X.md"] } })
  assert.equal(next.added, undefined)
  assert.deepEqual(next.removed, ["Y.md"], "同包基线为 X/Y，不能混入其他包 U")
  assert.deepEqual((await reload()).artifacts.items.map(item => item.path).sort(), ["U.md", "X.md"])
})

test("交付回执：同包同基线不能产生重叠租约；当前发布与旧单迟报竞争只保留有效 B", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  const writable = [{ path: "X.md", artifactKind: "code-review" }, { path: "Y.md", artifactKind: "code-review" }]
  await writeFile(path.join(projectRoot, "X.md"), "X", "utf8")
  await writeFile(path.join(projectRoot, "Y.md"), "Y", "utf8")
  await dispatch({ key: "initial", kind: "produce", role: "owner", round: 1, package: "draft", writable })
  await registerDelivery({ projectRoot, task, dispatchKey: "initial", payload: { outcome: "delivered", summary: "初稿", paths: ["X.md", "Y.md"] } })
  // 收单层的并发对照：固定前置版本的两份报告，不能将后一份重新解释为对新基线的修改。
  await dispatch({ key: "later-x", kind: "respond", role: "owner", round: 2, package: "draft", writable })
  const before=await reload()
  await assert.rejects(dispatch({ key: "later-y", kind: "respond", role: "owner", round: 2, package: "draft", writable }),{code:'DISPATCH_NOT_READY'})
  assert.deepEqual((await reload()).journal,before.journal)
  const results = await Promise.allSettled([
    registerDelivery({ projectRoot, task, dispatchKey: "later-x", payload: { outcome: "delivered", summary: "仅交 X", paths: ["X.md"] } }),
    registerDelivery({ projectRoot, task, dispatchKey: "initial", payload: { outcome: "delivered", summary: "旧单仅交 Y", paths: ["Y.md"] } }),
  ])
  const good = results.filter(r => r.status === "fulfilled"), bad = results.filter(r => r.status === "rejected")
  assert.equal(good.length, 1)
  assert.equal(bad.length, 1)
  assert.equal(bad[0].reason.code, "INTAKE_REJECTED")
  assert.match(bad[0].reason.message, /基线版本已变化|回应资格已被实际新派单/)
  const final = await reload()
  assert.deepEqual(final.artifacts.items.map(item => item.path), good[0].value.manifest)
  assert.equal(final.reports.filter(r => r.dispatchKey.startsWith("later-")).length, 1)
})

test("历史增量报告只供查阅；旧 key 不能交付或评审，也不能刷新为新基线", async () => {
  const projectRoot = await makeProject()
  const name = "old-intake", raw = caller(projectRoot)
  await openTask(projectRoot, name)
  const root = taskRoot(projectRoot, name)
  await asLegacySemantics(projectRoot, name)
  const journal = path.join(root, "journal.jsonl")
  const first = await readFile(journal, "utf8")
  const seq = first.trim().split("\n").length
  const paths = ["X.md", "Y.md"]
  const oldReport = (key, index, files) => ({ reportId: "deliver-" + key, dispatchKey: key, role: "owner", kind: "deliver", round: index, stage: "code-review", payload: { outcome: "delivered", summary: "旧增量", paths: files }, at: "2026-01-01T00:00:00Z" })
  const reports = [oldReport("legacy-a", 1, paths), oldReport("legacy-b", 2, [paths[0]])]
  const entries = paths.map((file, i) => ({ path: file, kind: "code-review", digest: digestValue(file), reportRef: reports[1 - i].reportId }))
  const facts = reports.map((report, i) => ({ seq: seq + i + 1, at: report.at, type: "report-accepted", detail: { reportId: report.reportId, dispatchKey: report.dispatchKey } }))
  await writeFile(journal, first + facts.map(event => JSON.stringify(event) + "\n").join(""))
  const indexFile = path.join(root, "artifacts.json")
  await writeFile(indexFile, JSON.stringify({ items: entries }))
  for (const report of reports) await writeFile(path.join(root, "reports", report.reportId + ".json"), JSON.stringify(report))
  const files = [journal, indexFile, ...reports.map(report => path.join(root, "reports", report.reportId + ".json"))]
  const bytes = await Promise.all(files.map(file => readFile(file)))
  for (const cmd of ["run", "gate"]) {
    const result = await raw([cmd, "--task", name])
    assert.equal(result.status, "history-only")
    assert.equal(result.waves?.length??0,0)
    assert.deepEqual(result.artifacts, entries)
    assert.deepEqual(result.reports.map(r => r.reportId).sort(), reports.map(r => r.reportId).sort())
  }
  for (const cmd of [
    ["deliver", "--key", "legacy-a", "--outcome", "blocked", "--summary", "旧报告"],
    ["review", "--key", "legacy-b", "--recommendation", "accept", "--summary", "旧报告"],
    ["refresh-artifacts", "--reason", "旧记录"],
  ]) assert.equal((await raw([cmd[0], "--task", name, ...cmd.slice(1)])).code, "TASK_HISTORY_ONLY")
  assert.deepEqual(await Promise.all(files.map(file => readFile(file))), bytes, "历史报告、清单和日志不改写")
})

test("交付回执：空清单须经明确移出授权，后续材料不继承被移出的登记", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  const writable = [{ path: "X.md", artifactKind: "code-review" }, { path: "Y.md", artifactKind: "code-review" }]
  for (const name of ["X.md", "Y.md"]) await writeFile(path.join(projectRoot, name), name, "utf8")
  await dispatch({ key: "new-first", kind: "produce", role: "owner", round: 1, writable })
  await registerDelivery({ projectRoot, task, dispatchKey: "new-first", payload: { outcome: "delivered", summary: "初稿", paths: ["X.md", "Y.md"] } })
  const before = await reload()
  await assert.rejects(registerDelivery({ projectRoot, task, dispatchKey: "new-first", payload: { outcome: "delivered", summary: "无产物", paths: [] } }), error => error.code === "INTAKE_REJECTED")
  assert.deepEqual((await reload()).journal, before.journal)
  const call = caller(projectRoot)
  const card = await call(["refresh-artifacts", "--task", "audit-x", "--paths-json", "[]", "--reason", "用户明确移出原清单"])
  assert.equal(card.kind, "artifact-refresh", JSON.stringify(card))
  const receipt = await call(["decide", "--task", "audit-x", "--decision-id", card.decisionId, "--choice", "1"])
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.deepEqual((await reload()).artifacts.items, [])
  await dispatch({ key: "new-after-empty", kind: "respond", role: "owner", round: 2, writable })
  const next = await registerDelivery({ projectRoot, task, dispatchKey: "new-after-empty", payload: { outcome: "delivered", summary: "新交付", paths: ["X.md"] } })
  assert.deepEqual(next.added, ["X.md"], "前置完整清单为空，X 是新增")
  assert.equal(next.removed, undefined, "不得从旧清单补回路径")
  assert.equal(await readFile(path.join(projectRoot, "Y.md"), "utf8"), "Y.md", "移出登记不删除文件")
})

test("交付回执：用户确认的 Lead 刷新后旧派单不得重新发布材料", async () => {
  const projectRoot = await makeProject()
  const call = autoCaller(projectRoot)
  await openTask(projectRoot, "refresh-receipt")
  const firstWave = await call(["dispatch-plan", "--task", "refresh-receipt", "--fixture-plan", "X.md:code-review", "--fixture-plan", "Y.md:code-review", "--fixture-plan", "Z.md:code-review"])
  const key = firstWave.waves[0].dispatchKey
  for (const name of ["X.md", "Y.md", "Z.md"]) await writeFile(path.join(projectRoot, name), name, "utf8")
  const first = await call(["deliver", "--task", "refresh-receipt", "--key", key, "--outcome", "delivered", "--summary", "初稿", "--paths", "X.md,Y.md"])
  assert.equal(first.accepted, true, JSON.stringify(first))
  const card = await call(["refresh-artifacts", "--task", "refresh-receipt", "--paths-json", JSON.stringify(["X.md", "Z.md"]), "--reason", "准备用户确认的刷新"])
  assert.equal(card.kind, "artifact-refresh", JSON.stringify(card))
  const confirmed = await call(["decide", "--task", "refresh-receipt", "--choice", "1", "--decision-id", card.decisionId])
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed))
  const before = await loadTask(projectRoot, "refresh-receipt", { workflow, policy })
  const late = await call(["deliver", "--task", "refresh-receipt", "--key", key, "--outcome", "delivered", "--summary", "迟到修订", "--paths", "X.md,Y.md"])
  assert.equal(late.code, "INTAKE_REJECTED", JSON.stringify(late))
  assert.match(late.message, /基线版本已变化/)
  const after = await loadTask(projectRoot, "refresh-receipt", { workflow, policy })
  assert.deepEqual(after.journal, before.journal, "迟到交付不得替换用户确认的新基线")
  assert.deepEqual(after.artifacts.items.map(i => i.path).sort(), ["X.md", "Z.md"])
})

test("返工 finding scope 须锁内精确匹配计划，拒绝不落报告并可用原 key 修正", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  const plan = await autoCaller(projectRoot)(["plan", "--task", "audit-x", "--packages", JSON.stringify([
    { id: "draft", writable: ["D.md:code-review"], done: ["草稿"] },
    { id: "merge", writable: ["M.md:code-review"], done: ["汇总"] },
  ])])
  assert.equal(plan.ok, true, JSON.stringify(plan))
  await dispatch({ key: "own-d01", waveId: "fixture-review-pair", kind: "produce", role: "owner", round: 1, package: "draft", writable: [{ path: "D.md", artifactKind: "code-review" }] })
  await dispatch({ key: "own-m01", waveId: "fixture-review-pair", kind: "produce", role: "owner", round: 1, package: "merge", writable: [{ path: "M.md", artifactKind: "code-review" }] })
  await writeFile(path.join(projectRoot, "D.md"), "草稿", "utf8")
  await writeFile(path.join(projectRoot, "M.md"), "汇总", "utf8")
  await registerDelivery({ projectRoot, task, dispatchKey: "own-d01", payload: { outcome: "delivered", summary: "s", paths: ["D.md"], checks: [], unresolved: [] } })
  await registerDelivery({ projectRoot, task, dispatchKey: "own-m01", payload: { outcome: "delivered", summary: "s", paths: ["M.md"], checks: [], unresolved: [] } })
  const task2 = await reload()
  await dispatch({ key: "review-package", kind: "review", role: "challenger", round: 1, writable: [] })
  const journalFile = path.join(task2.root, "journal.jsonl")
  const journal = await readFile(journalFile, "utf8")
  // §5 scope 强类型：点名包必须精确属于被审包集合；形状非法聚合拒绝
  for (const scope of [{ kind: "packages", ids: ["unknown"] }, { kind: "packages", ids: ["draft", "unknown"] }, { kind: "packages", ids: [] }, { kind: "packages", ids: "draft" }, { kind: "all-covered", ids: ["draft"] }, { kind: "whole-group" }, "all-covered", null]) {
    await assert.rejects(registerReview({ projectRoot, task, dispatchKey: "review-package", payload: { summary: "返工", recommendation: "rework", findings: [{ severity: "risk", statement: "修改", disposition: "must-fix", scope }] } }),
      (error) => error.code === "INTAKE_REJECTED", JSON.stringify(scope))
    assert.equal(await readFile(journalFile, "utf8"), journal, "拒绝不追加 journal")
    assert.equal((await readdir(path.join(task2.root, "reports"))).includes("review-review-package.json"), false, "拒绝不写评审报告")
  }
  const payload = { summary: "返工", recommendation: "rework", findings: [
    { severity: "risk", statement: "修改草稿", disposition: "must-fix", scope: { kind: "packages", ids: ["draft"] } },
    { severity: "risk", statement: "修改汇总", disposition: "must-fix", scope: { kind: "packages", ids: ["merge"] } },
    { severity: "info", statement: "上下文说明" },
  ] }
  const ok = await registerReview({ projectRoot, task, dispatchKey: "review-package", payload })
  assert.equal(ok.accepted, true)
  const report = JSON.parse(await readFile(path.join(task.root, "reports", "review-review-package.json"), "utf8"))
  assert.equal(report.payload.findings[2].scope, undefined, "上下文意见不携带 scope")
  assert.equal((await registerReview({ projectRoot, task, dispatchKey: "review-package", payload })).idempotent, true)
})

test("返工 scope 以冻结派单为准；匿名任务不允许点名其他包，坏计划视图不改变实际覆盖", async () => {
  const { projectRoot, task, dispatch, reload } = await fixture()
  await dispatch({ key: "review-expert", kind: "verdict", role: "expert", round: 1, writable: [] })
  const verdict = "rework"
  const payloadPkgs = { summary: "须修正后返工", verdict, findings: [{ severity: "risk", statement: "问题", disposition: "must-fix", scope: { kind: "packages", ids: ["draft"] } }] }
  const payloadAll = { ...payloadPkgs, findings: [{ severity: "risk", statement: "问题", disposition: "must-fix", scope: { kind: "all-covered" } }] }
  const planFile = path.join(task.root, "packages.json")
  const before = await reload()
  for (const corrupt of ["{", "null", JSON.stringify({ items: [{ id: "draft" }] })]) {
    await writeFile(planFile, corrupt)
    await assert.rejects(registerReview({ projectRoot, task, dispatchKey: "review-expert", payload: payloadPkgs }), (error) => error.code === "INTAKE_REJECTED" && /单 Owner|不属于|scope/.test(error.message))
    assert.deepEqual((await reload()).journal, before.journal, "派单覆盖不能被计划视图改变")
  }
  assert.equal((await registerReview({ projectRoot, task, dispatchKey: "review-expert", payload: payloadAll })).accepted, true, "按权威覆盖评审")
  await dispatch({ key: "review-accept", kind: "review", role: "challenger", round: 1, writable: [] })
  await writeFile(planFile, "{")
  assert.equal((await registerReview({ projectRoot, task, dispatchKey: "review-accept", payload: { summary: "接受", recommendation: "accept", findings: [{ severity: "info", statement: "说明" }] } })).accepted, true, "重放权威事实不依赖损坏的派生视图")
})
