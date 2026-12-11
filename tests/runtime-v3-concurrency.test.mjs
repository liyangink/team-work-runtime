// 原套件按行为拆分；公共夹具不注册测试。
import { FIX_POLICY, FIX_WORKFLOW, assert, autoCaller, caller, cardView, initTask, loadTask, makeProject, mkdtemp, path, registerDelivery, seedDispatch, taskRoot, test, tmpdir, tw, utimes, writeFile } from "./support/runtime-v3-concurrency.mjs"


test("并发 deliver：两个不同 key 同时交付，登记互不丢失", async () => {
  const projectRoot = await makeProject()
  const call=autoCaller(projectRoot)
  assert.equal((await call(["open","--name","conc-deliver","--entry","code-review","--objective","o"])).ok,true)
  // 两包同一真实计划、同一已确认波，不能通过改派生索引或交错重拆模拟并发。
  assert.equal((await call(["plan","--task","conc-deliver","--packages",JSON.stringify([{id:"a",writable:["A.md:code-review"],done:["d"],dependsOn:[]},{id:"b",writable:["B.md:code-review"],done:["d"],dependsOn:[]}])])).ok,true)
  const dispatched=await call(["dispatch-plan","--task","conc-deliver"])
  assert.equal(dispatched.waves.length,2,JSON.stringify(dispatched));const keyFor=id=>dispatched.waves.find(w=>w.package===id).dispatchKey
  await writeFile(path.join(projectRoot, "A.md"), "A 内容", "utf8")
  await writeFile(path.join(projectRoot, "B.md"), "B 内容", "utf8")
  const taskA = await loadTask(projectRoot, "conc-deliver", { workflow: FIX_WORKFLOW, FIX_POLICY })

  const [ra, rb] = await Promise.all([
    registerDelivery({ projectRoot, task: taskA, dispatchKey: keyFor("a"), payload: { outcome: "delivered", summary: "A", paths: ["A.md"] } }),
    registerDelivery({ projectRoot, task: taskA, dispatchKey: keyFor("b"), payload: { outcome: "delivered", summary: "B", paths: ["B.md"] } }),
  ])
  assert.equal(ra.accepted, true)
  assert.equal(rb.accepted, true)
  const after = await loadTask(projectRoot, "conc-deliver", { workflow: FIX_WORKFLOW, FIX_POLICY })
  const paths = after.artifacts.items.map((i) => i.path).sort()
  assert.deepEqual(paths, ["A.md", "B.md"], "并发交付的登记必须都在（复核缺陷 1：曾丢失先写者）")
  assert.equal(after.reports.length, 2)
})

test("并发 dispatch-plan：同波次只派发一次（一个 dispatch key）", async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "tw-conc-"))
  const call = autoCaller(projectRoot)
  await call(["open", "--name", "conc-run", "--objective", "o", "--entry", "code-review"])
  const [c1, c2] = await Promise.all([
    call(["dispatch-plan", "--task", "conc-run", "--fixture-plan", "R.md:code-review"]),
    call(["dispatch-plan", "--task", "conc-run", "--fixture-plan", "R.md:code-review"]),
  ])
  const dispatches = [c1, c2].filter((c) => c.stop === null && c.waves.length > 0)
  assert.equal(dispatches.length, 1, "并发推进只有一方拿到派单（复核缺陷 4：曾双重派发），另一方应为 wait-inflight 状态卡")
  const other = [c1, c2].find((c) => !(c.stop === null && c.waves.length > 0))
  assert.equal(other.stop, "wait-inflight", "另一方锁内重推导得到在途重建卡：" + JSON.stringify(other))
  const task = await loadTask(projectRoot, "conc-run", { workflow: FIX_WORKFLOW, FIX_POLICY })
  const dispatchedEvents = task.journal.filter((e) => e.type === "dispatched")
  assert.equal(dispatchedEvents.length, 1, "journal 只有一条 dispatched")
})

test("多路径部分失败不留孤儿快照（I10 补强：断言 snapshots）", async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "tw-conc-"))
  await initTask({ projectRoot, name: "orphan-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
  const task = await loadTask(projectRoot, "orphan-t", { workflow: FIX_WORKFLOW, FIX_POLICY })
  await seedDispatch(projectRoot, "orphan-t", { key: "k-orp", kind: "produce", role: "owner", round: 1, writable: [{ path: "OK1.md", artifactKind: "code-review" }, { path: "MISSING.md", artifactKind: "code-review" }] })
  await writeFile(path.join(projectRoot, "OK1.md"), "有", "utf8")
  const fsp = await import("node:fs/promises")
  await assert.rejects(registerDelivery({ projectRoot, task, dispatchKey: "k-orp", payload: { outcome: "delivered", summary: "s", paths: ["OK1.md", "MISSING.md"] } }))
  const snaps = await fsp.readdir(path.join(taskRoot(projectRoot, "orphan-t"), "snapshots")).catch(() => [])
  assert.equal(snaps.length, 0, "失败后 snapshots 目录为空（复核缺陷 3：曾留孤儿快照）")
})

test("损坏锁回收（评审 B F1）：超龄损坏锁自动回收，不永久卡死", async () => {
  const { withOwnerLock } = await import("../runtime-v3/persistence/transactions.mjs")
  const root = await mkdtemp(path.join(tmpdir(), "tw-lock-"))
  const lockPath = path.join(root, "task.lock")
  await writeFile(lockPath, "{ 半截崩溃残留，不是 JSON", "utf8")
  // mtime 回拨到 11 秒前：越过回收年龄阈值（写入竞态窗口是毫秒级，不受影响）
  const old = new Date(Date.now() - 11_000)
  await utimes(lockPath, old, old)
  const result = await withOwnerLock(lockPath, async () => "ok")
  assert.equal(result, "ok", "超龄损坏锁应被回收而非 LOCK_CORRUPT 永久失败")
})

test("新版并发 open：同名独占创建最多一个成功，完整任务不可覆盖", async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "tw-open-"))
  const args = ["open", "--name", "same-name", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "完整原文"]
  const [a, b] = await Promise.all([tw(args, { projectRoot }), tw(args, { projectRoot })])
  assert.equal([a, b].filter((result) => result.ok === true).length, 1)
  const refused = [a, b].find((result) => result.ok === false)
  assert.ok(["TASK_EXISTS", "TASK_INIT_INCOMPLETE"].includes(refused.code), JSON.stringify(refused))
  const task = await loadTask(projectRoot, "same-name", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.intent.rawRequirement, "完整原文")
  assert.equal((await tw(args, { projectRoot })).code, "TASK_EXISTS")
})

test("并发复用明确完整合同只登记一次授权和一条派单", async () => {
  const root=await makeProject(),name='concurrent-direction',call=caller(root),quote='用户完整确认当前目标、指定角色模型和实际报告路径，可开始。'
  const {withTaskWrite}=await import('../runtime-v3/store.mjs'),{commitRecipe}=await import('../runtime-v3/persistence/commit-recipe.mjs'),{intakeSnapshot}=await import('../runtime-v3/domain/intent-contract.mjs'),{checkContractChange}=await import('../runtime-v3/domain/lease.mjs')
  await call(['open','--name',name,'--entry','code-review','--objective','核对报告','--raw-requirement',quote]);await call(['roles','--task',name,'--set','owner=sample/owner','--set','challenger=sample/challenger','--set','expert=sample/expert']);await call(['plan','--task',name,'--path','R.md'])
  const load=()=>loadTask(root,name,{workflow:FIX_WORKFLOW,policy:FIX_POLICY}),base=await load(),confirm=()=>withTaskWrite(base,async()=>{const task=await load(),candidate=intakeSnapshot({task,roles:task.registry.roles,packages:task.packages}),approved=checkContractChange(task,candidate,{kind:'callerReported',quote,candidate});assert.equal(approved.status,'allow');if(approved.event)await commitRecipe(task,[approved.event]);return approved})
  const approvals=await Promise.all([confirm(),confirm(),confirm()]);assert.equal(approvals.filter(r=>r.event).length,1);assert.equal(approvals.filter(r=>r.idempotent).length,2)
  const results=await Promise.all([1,2,3].map(()=>call(['dispatch-plan','--task',name,'--json'])));assert.equal(results.filter(r=>r.stop===null).length,1);assert.equal(results.filter(r=>r.stop==='wait-inflight').length,2)
  const task=await load();assert.equal(task.journal.filter(e=>e.type==='contract-confirmed').length,1);assert.equal(task.journal.filter(e=>e.type==='dispatched').length,1);assert.equal(task.journal.filter(e=>e.type==='decision-issued').length,0)
})

test("新版并发首卡：相同准备只签一次且不派发", async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "tw-first-card-"))
  const call = (args) => tw(args, { projectRoot })
  await call(["open", "--name", "concurrent-card", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "完整原文"])
  const args = ["dispatch-plan", "--task", "concurrent-card", "--fixture-plan", "R.md:code-review"]
  const [a, b] = await Promise.all([call(args), call(args)])
  assert.equal(a.stop, "awaiting-user")
  assert.equal(b.stop, "awaiting-user")
  assert.equal(cardView(a).decisionId, cardView(b).decisionId)
  const task = await loadTask(projectRoot, "concurrent-card", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.journal.filter((event) => event.type === "decision-issued").length, 1)
  assert.equal(task.journal.some((event) => event.type === "dispatched"), false)
})

test("并发屏障：B 先签发后迟到 A 答复，不能消费 B 或写派单", async () => {
  const projectRoot = await makeProject()
  const call = caller(projectRoot)
  await call(["open", "--name", "late-answer", "--objective", "目标", "--entry", "code-review", "--raw-requirement", "合成原文"])
  const a = cardView((await call(["dispatch-plan", "--task", "late-answer", "--fixture-plan", "A.md:k"])))
  let release
  const barrier = new Promise((resolve) => { release = resolve })
  const delayed = barrier.then(() => call(["decide", "--task", "late-answer", "--choice", "1", "--decision-id", a.decisionId]))
  const b = cardView((await call(["dispatch-plan", "--task", "late-answer", "--fixture-plan", "B.md:k"])))
  const before = await loadTask(projectRoot, "late-answer", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  release()
  assert.equal((await delayed).code, "DECISION_STALE")
  const after = await loadTask(projectRoot, "late-answer", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.deepEqual(after.decisions, before.decisions, "迟到答复不写决定")
  assert.deepEqual(after.journal, before.journal, "迟到答复不写事件")
  assert.equal((await call(["run", "--task", "late-answer"])).decisionId, b.decisionId)
  assert.equal(after.journal.some((event) => event.type === "dispatched"), false)
  assert.equal((await call(["decide", "--task", "late-answer", "--choice", "1", "--decision-id", b.decisionId])).ok, true)
})
