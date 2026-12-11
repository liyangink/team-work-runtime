// 原套件按行为拆分；公共夹具不注册测试。
import { asLegacySemantics, assert, assertPlanRaceRefused, caller, makeProject, path, readFile, reviewPlanFixture, taskRoot, test } from "../support/runtime-v3-concurrency.mjs"


test("新语义并发重拆与返工评审：两种锁序均保护已有交付，评审不重复消费", async (t) => {
  for (const order of ["plan 先完成", "review 先完成", "实际并发"]) await t.test(order, async () => {
    const f = await reviewPlanFixture()
    const before = await f.state()
    const planFile = path.join(before.root, "packages.json")
    const planBytes = await readFile(planFile, "utf8")
    let planned, reviewed
    if (order === "plan 先完成") {
      planned = await f.replan()
      assertPlanRaceRefused(f, planned, "inflight")
      assert.deepEqual((await f.state()).journal, before.journal, "在途拒绝零写入")
      reviewed = await f.review()
    } else if (order === "review 先完成") {
      reviewed = await f.review()
      const afterReview = await f.state()
      planned = await f.replan()
      assertPlanRaceRefused(f, planned, "ownership")
      assert.deepEqual((await f.state()).journal, afterReview.journal, "归属拒绝零写入")
    } else {
      let release
      const barrier = new Promise((resolve) => { release = resolve })
      const planning = barrier.then(f.replan)
      const reviewing = barrier.then(f.review)
      release()
      ;[planned, reviewed] = await Promise.all([planning, reviewing])
      assertPlanRaceRefused(f, planned)
    }
    // 锁内无论哪方先行，新的归属保护不改变合法评审及原交付。
    assert.equal(reviewed.accepted, true, JSON.stringify(reviewed))
    const after = await f.state()
    assert.deepEqual(after.packages, before.packages, "所有锁序均保留原 A 计划")
    assert.equal(await readFile(planFile, "utf8"), planBytes, "非法计划不能写入物化视图")
    assert.deepEqual(after.artifacts.items, before.artifacts.items, "保留原制品登记")
    assert.deepEqual(after.reports.filter((r) => r.role === "owner"), before.reports.filter((r) => r.role === "owner"), "保留原有效交付报告")
    assert.deepEqual(after.decisions, before.decisions, "未签发变更批准")
    assert.equal(await readFile(path.join(f.projectRoot, "A.md"), "utf8"), "交付")
    assert.deepEqual(after.journal.slice(0, before.journal.length), before.journal)
    const appended = after.journal.slice(before.journal.length)
    const reports = appended.filter(e => e.type === "report-committed")
    assert.equal(reports.length, 1, "仅一份合法评审")
    assert.equal(reports[0].detail.reportId, reviewed.reportId)
    assert.equal(reports[0].detail.recommendation, "rework")
    assert.ok(appended.every(e => e.commit.id === reports[0].commit.id && ["report-committed", "key-used"].includes(e.type)), "报告及实际用权在同批提交，无计划半写")
    const retry = await f.review()
    assert.equal(retry.idempotent, true, JSON.stringify(retry))
    assert.equal(retry.reportId, reviewed.reportId)
    assert.equal(retry.ver, reviewed.ver)
    assert.deepEqual((await f.state()).journal, after.journal, "评审重放零写入")
    const next = await f.call(["dispatch-plan", "--task", f.name])
    assert.deepEqual(next.waves.map((w) => [w.role, w.kind, w.package]), [["owner", "respond", "a"]], "返工继续针对有效的原包")
  })
})

test("历史任务并发重拆与旧评审写入均拒绝，查询不改日志", async () => {
  const root = await makeProject(), call = caller(root), name = "history-race"
  await call(["open", "--name", name, "--objective", "目标", "--entry", "code-review", "--raw-requirement", "合成原文"])
  await asLegacySemantics(root, name)
  const journal = path.join(taskRoot(root, name), "journal.jsonl")
  const before = await readFile(journal, "utf8")
  const results = await Promise.all([
    call(["plan", "--task", name, "--packages", JSON.stringify([{ id: "a", writable: ["A.md:code-review"], done: ["完成"] }])]),
    call(["review", "--task", name, "--key", "history-key", "--recommendation", "accept", "--summary", "历史评审"]),
    call(["run", "--task", name]),
  ])
  assert.deepEqual(results.slice(0, 2).map(r => r.code), ["TASK_HISTORY_ONLY", "TASK_HISTORY_ONLY"])
  assert.equal(results[2].status, "history-only")
  assert.equal(results[2].waves?.length??0,0)
  assert.equal(await readFile(journal, "utf8"), before)
})
