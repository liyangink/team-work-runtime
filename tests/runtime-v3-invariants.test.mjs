// 原套件按行为拆分；公共夹具不注册测试。
import { FIX_POLICY, FIX_WORKFLOW, assert, autoCaller, deriveTask, initTask, loadTask, makeProject, mkdir, openTask, path, readFile, registerDelivery, rm, seedDispatch, test, writeFile } from "./support/runtime-v3-invariants.mjs"


test("I2：名字寻址——重名拒绝并提示、未知任务拒绝并给修复方向（不猜测）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "dup-t")
  const dup = await call(["open", "--name", "dup-t", "--objective", "x", "--entry", "code-review"])
  assert.equal(dup.ok, false)
  assert.equal(dup.code, "TASK_EXISTS")
  assert.match(dup.fix, /不同合法 name|status/)
  const missing = await call(["run", "--task", "never-opened"])
  assert.equal(missing.ok, false)
  assert.equal(missing.code, "TASK_NOT_FOUND")
})

test("I4：门禁判定是任务目录的纯函数——两次加载推导一致，快照不变", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "pure-t")
  const d = await call(["dispatch-plan", "--task", "pure-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "内容", "utf8")
  await call(["deliver", "--task", "pure-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const first = await loadTask(root, "pure-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const state1 = deriveTask(first)
  const second = await loadTask(root, "pure-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const state2 = deriveTask(second)
  assert.deepEqual(state1, state2)
  assert.equal(state1.stage, "code-review")
})

test("I1：deliver 路径逃逸与绝对路径拒绝", async () => {
  const root = await makeProject()
  await initTask({ projectRoot: root, name: "esc-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
  const task = await seedDispatch(root, "esc-t", { key: "k1", kind: "produce", role: "owner", round: 1, writable: [{ path: "OK.md", artifactKind: "code-review" }] })
  await assert.rejects(registerDelivery({ projectRoot: root, task, dispatchKey: "k1", payload: { outcome: "delivered", summary: "s", paths: ["../outside.md"] } }), (e) => e.code === "INTAKE_REJECTED" && /路径不合法/.test(e.message))
  await assert.rejects(registerDelivery({ projectRoot: root, task, dispatchKey: "k1", payload: { outcome: "delivered", summary: "s", paths: ["/etc/passwd"] } }), (e) => e.code === "INTAKE_REJECTED")
})

test("I6 契约：deliver 不接受自评 recommendation（作者不自审）", async () => {
  const root = await makeProject()
  await initTask({ projectRoot: root, name: "norec-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
  const task = await seedDispatch(root, "norec-t", { key: "k2", kind: "produce", role: "owner", round: 1, writable: [{ path: "OK.md", artifactKind: "code-review" }] })
  await writeFile(path.join(root, "OK.md"), "内容", "utf8")
  // 新契约 §5 强类型：deliver payload 拒绝未知字段——自评 recommendation 在接口层同步拒绝（作者不自审前移）
  await assert.rejects(
    registerDelivery({ projectRoot: root, task, dispatchKey: "k2", payload: { outcome: "delivered", summary: "s", paths: ["OK.md"], recommendation: "accept" } }),
    (e) => e.code === "INTAKE_REJECTED" && /recommendation/.test(e.message),
  )
  const after = await loadTask(root, "norec-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(after.reports.find((rep) => rep.dispatchKey === "k2"), undefined, "拒绝不落报告")
})

test("I3：artifacts.json 删除后从 reports+snapshots 自动重建", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "rebuild-t")
  const d = await call(["dispatch-plan", "--task", "rebuild-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "内容 v1", "utf8")
  await call(["deliver", "--task", "rebuild-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const task = await loadTask(root, "rebuild-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  await rm(path.join(task.root, "artifacts.json"))
  const rebuilt = await loadTask(root, "rebuild-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(rebuilt.artifacts.items.length, 1)
  assert.equal(rebuilt.artifacts.items[0].path, "R.md")
})

test("agent-map 合法空账本正常登记（不假成功、不误报损坏）；agents.json 空映射数组合法", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "emptymap-t")
  const d = await call(["dispatch-plan", "--task", "emptymap-t", "--fixture-plan", "R.md:code-review"])
  const task = await loadTask(root, "emptymap-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  // 合法空账本（mappings 空对象）是正常态：登记成功、无 registryRebuilt 假成功/误报
  await writeFile(path.join(task.root, "agents.json"), JSON.stringify({ mappings: {} }), "utf8")
  const mapped = await call(["agent-map", "--task", "emptymap-t", "--key", d.waves[0].dispatchKey, "--agent", "child-x1"])
  assert.equal(mapped.ok, true)
  assert.equal(mapped.registryRebuilt, undefined, "合法空账本不是损坏重建")
  // runtime 投影：owner 波在途 + 登记事实 → run 的 wait-inflight 卡带 registered=true + mappedAgentId
  const runCard = await call(["run", "--task", "emptymap-t"])
  assert.ok(runCard.inflight?.length);assert.equal(runCard.next,undefined)
  const entry = runCard.inflight.find((it) => it.key === d.waves[0].dispatchKey)
  assert.equal(entry.registered, true)
  assert.equal(entry.mappedAgentId, "child-x1")
})

test("I9：未指定 E2E 不主动阻塞；显式指定后才要求落实路线", async () => {
  const workflow = { ...FIX_WORKFLOW, terminalStages: ["finish"], stages: [
    { id: "research", label: "审查", outputs: ["code-review"], teamScene: "code-review", route: { feature: "e2e", defaultOutcome: "skip-e2e", onExplicit: { run: "run-e2e", skip: "skip-e2e" } } },
    { id: "e2e", label: "端到端", outputs: ["e2e-result"], teamScene: "e2e" },
    { id: "finish", label: "结束", outputs: [], teamScene: "finish" },
  ], edges: [{ from: "research", to: "e2e", outcome: "run-e2e" }, { from: "research", to: "finish", outcome: "skip-e2e" }, { from: "e2e", to: "finish", outcome: "pass" }] }
  const root = await makeProject({ workflow }), call = autoCaller(root)
  await openTask(root, "route-t", { entry: null })
  const owner = (await call(["dispatch-plan", "--task", "route-t", "--fixture-plan", "R.md:code-review"])).waves[0]
  assert.ok(owner.dispatchKey)
  assert.ok(!(await call(["gate", "--task", "route-t"])).blockers.some(b => b.route === "e2e"))
  const bad = await call(["route", "--task", "route-t", "--route", "e2e", "--decision", "skip"])
  assert.equal(bad.ok, false, "显式 skip 仍须依据")
})

test("E2E-02：用户约束与排除项进入派单文本", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "con-t")
  await call(["intent", "--task", "con-t", "--replace", JSON.stringify({ constraints: ["重点看认证"], exclusions: ["不看样式"] })])
  const d = await call(["dispatch-plan", "--task", "con-t", "--fixture-plan", "R.md:code-review"])
  assert.equal(d.stop, null)
  assert.match(d.waves[0].prompt, /重点看认证/)
  assert.match(d.waves[0].prompt, /不看样式/)
})

test("E2E-20：intent 任何时候可修订（固化死局非法）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "intent-t")
  const r = await call(["intent", "--task", "intent-t", "--objective", "目标升级", "--replace", JSON.stringify({ constraints: ["含性能"] })])
  assert.equal(r.ok, true)
  assert.equal((await call(["intent", "--task", "intent-t", "--replace", JSON.stringify({ constraints: ["含性能", "再补"] })])).ok, true)
})

test("E2E-15 契约：open 无 mode/create-resume 分支参数（仓库真实 workflow 兜底）", async () => {
  const root = await makeProject({ workflow: null, policy: null })
  const call = autoCaller(root)
  assert.equal((await call(["open", "--name", "mode-t", "--objective", "o"])).ok, true)
  assert.equal((await call(["run", "--task", "ghost"])).code, "TASK_NOT_FOUND")
})

test("E2E-19：v1 遗留 .team-work 上显式 open 自愈且旧文件原样", async () => {
  const root = await makeProject()
  await mkdir(path.join(root, ".team-work"), { recursive: true })
  await writeFile(path.join(root, ".team-work", "config.yaml"), "legacy: true\n")
  await writeFile(path.join(root, ".team-work", "task.json"), "{}")
  const call = autoCaller(root)
  const r = await call(["open", "--name", "on-legacy", "--objective", "o", "--entry", "code-review"])
  assert.equal(r.ok, true)
  assert.match(await readFile(path.join(root, ".team-work", "config.yaml"), "utf8"), /legacy: true/)
})

test("I10：deliver 部分失败零半态", async () => {
  const root = await makeProject()
  await initTask({ projectRoot: root, name: "half-t", objective: "o", entry: "code-review", completion: { mode: "through-stage", stage: "code-review" }, workflowDigest: "wd", stages: [] })
  const task = await seedDispatch(root, "half-t", { key: "k9", kind: "produce", role: "owner", round: 1, writable: [{ path: "A.md", artifactKind: "code-review" }, { path: "B.md", artifactKind: "code-review" }] })
  await writeFile(path.join(root, "A.md"), "有", "utf8")
  await assert.rejects(registerDelivery({ projectRoot: root, task, dispatchKey: "k9", payload: { outcome: "delivered", summary: "s", paths: ["A.md", "B.md"] } }))
  const after = await loadTask(root, "half-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(after.reports.length, 0)
  assert.equal(after.artifacts.items.length, 0)
})

test("I8：tw restore 从最后注册快照恢复被污染制品", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "restore-t", { extra: ["--fixture-access", JSON.stringify({ presets: [{ name: "stage-work" }, { name: "stage-progress" }], items: [{ holder: "Lead", verb: "restore", path: "R.md", kind: "code-review", mode: "current" }] })] })
  const d = await call(["dispatch-plan", "--task", "restore-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "正确内容", "utf8")
  await call(["deliver", "--task", "restore-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  await writeFile(path.join(root, "R.md"), "被篡改", "utf8")
  const r = await call(["restore","--fixture-confirm", "--task", "restore-t", "--path", "R.md"])
  assert.equal(r.ok, true)
  assert.equal(r.restored, "R.md")
  assert.equal(await readFile(path.join(root, "R.md"), "utf8"), "正确内容")
  const miss = await call(["restore","--fixture-confirm", "--task", "restore-t", "--path", "OTHER.md"])
  assert.equal(miss.ok, false)
  assert.equal(miss.code, "RESTORE_BASELINE_UNAVAILABLE")
  assert.match(miss.fix, /--list/, "未知路径拒绝并给历史查询指引")
})

// ── §8 修订 v3（Expert 裁决返工）：run 零写 / 锁内自愈 / 损坏账本无死门 ──────────────

test("run/gate 零写：artifacts.json 损坏时只读重建呈现、文件字节不动；dispatch 同源推进（I3 + run 只读承诺）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "ro-t")
  const d = await call(["dispatch-plan", "--task", "ro-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "内容", "utf8")
  await call(["deliver", "--task", "ro-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const task = await loadTask(root, "ro-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const af = path.join(task.root, "artifacts.json")
  const corrupt = "{broken json"
  await writeFile(af, corrupt, "utf8")
  // 只读命令：内存重建照常呈现（状态卡/门禁可用），但绝不写回（锁外写回正是旧缺陷——与锁内写者竞态覆盖）
  const card = await call(["run", "--task", "ro-t"])
  assert.equal(card.ok, true)
  assert.equal(await readFile(af, "utf8"), corrupt, "run 零写：损坏字节原样")
  const g = await call(["gate", "--task", "ro-t"])
  assert.equal(g.ok, true)
  assert.equal(await readFile(af, "utf8"), corrupt, "gate 零写：损坏字节原样")
  // dispatch 推进以同一权威事实派独审；缓存是否已刷新不作为业务事实。
  const plan = await call(["dispatch-plan", "--task", "ro-t"])
  assert.equal(plan.stop, null)
  assert.equal(plan.waves[0].role, "challenger")
  assert.deepEqual((await loadTask(root, "ro-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })).artifacts.items, task.artifacts.items)
})
