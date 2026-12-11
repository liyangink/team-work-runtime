// 原套件按行为拆分；公共夹具不注册测试。
import { FIX_POLICY, FIX_WORKFLOW, PKGS, asLegacyTask, assert, autoCaller, caller, cardView, decisionView, loadTask, makeProject, mkdir, openTask, path, readFile, roleModel, symlink, test, tw, writeFile } from "./support/runtime-v3-topology.mjs"


test("tw plan：机械验收通过登记 packages.json + journal；重叠/成环/缺标准拒绝", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "plan-t")
  const okCard = await call(["plan", "--task", "plan-t", "--packages", PKGS])
  assert.equal(okCard.ok, true)
  assert.equal(okCard.replanned, false)
  const task = await loadTask(root, "plan-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal(task.packages.length, 3)
  assert.ok(task.journal.some((e) => e.type === "packages-planned" && e.detail.packages.includes("overview")))
  // 重叠
  const overlap = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["X.md:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["X.md:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(overlap.ok, false)
  assert.equal(overlap.code, "PLAN_REJECTED")
  assert.match(overlap.message, /重叠/)
  // 成环
  const cycle = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["A.md:k"], done: ["d"], dependsOn: ["b"] },
    { id: "b", writable: ["B.md:k"], done: ["d"], dependsOn: ["a"] },
  ])])
  assert.equal(cycle.code, "PLAN_REJECTED")
  assert.match(cycle.message, /成环/)
  // 缺完成标准
  const noDone = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([{ id: "a", writable: ["A.md:k"], done: [], dependsOn: [] }])])
  assert.equal(noDone.code, "PLAN_REJECTED")
  assert.match(noDone.message, /完成标准/)
  // 目录条目与其下路径视为重叠（可写互斥是并行前提）；不相关目录不重叠
  const dirOverlap = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["src/:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["src/foo.js:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(dirOverlap.code, "PLAN_REJECTED")
  assert.match(dirOverlap.message, /重叠/)
  // 同名文件/目录与祖先组件同样重叠（同一路径只一个 inode）
  const samePath = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["docs:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["docs/:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(samePath.code, "PLAN_REJECTED", "docs 与 docs/ 同一路径，重叠")
  assert.match(samePath.message, /重叠/)
  const ancestor = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["docs:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["docs/x.md:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(ancestor.code, "PLAN_REJECTED", "docs 与 docs/x.md 祖先组件，重叠")
  const sibling = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["docs/:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["docs-x/:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(sibling.ok, true, "兄弟前缀（docs/ 与 docs-x/）不重叠")
  const dirOk = await call(["plan", "--task", "plan-t", "--packages", JSON.stringify([
    { id: "a", writable: ["src/:k"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["docs/:k"], done: ["d"], dependsOn: [] },
  ])])
  assert.equal(dirOk.ok, true, "互斥目录条目通过")
})

test("produce blocked 静止卡与扩权重派（单 owner）：不再无限重派；新范围重派卡内嵌 blocked 原因", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "blk-t")
  const d1 = await call(["dispatch-plan", "--task", "blk-t", "--fixture-plan", "R.md:code-review"])
  await call(["deliver", "--task", "blk-t", "--key", d1.waves[0].dispatchKey, "--outcome", "blocked", "--summary", "必须修改 src/config.ts 才能完成，超出可写范围"])
  const card = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(card.stop, "awaiting-user")
  assert.ok(["WAIT_USER","RECOVER"].includes(card.receipt.disposition))
  assert.match(cardView(card).question, /blocked/)
  assert.match(cardView(card).question, /src\/config\.ts/)
  assert.match(cardView(card).note, /resolve-blocked/, "新契约：恢复指引指向按包恢复卡（用户明确方向）")
  const blockedRef = (card.blockedPackages ?? cardView(card).blockedPackages)[0].ref
  const card2 = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(card2.stop, "awaiting-user", "静止卡幂等：重复推进不重派同形状派单")
  // 新契约 §6.3：扩权恢复必须绑定用户方向（package-recovery 卡），单纯重跑 dispatch-plan 不解除 blocked
  const noHeal = await call(["dispatch-plan", "--task", "blk-t", "--fixture-plan", "R.md:code-review", "--fixture-plan", "src/:code"])
  assert.equal(noHeal.ok,false,"未确认本轮完整范围扩大，拒绝；blocked 原事实仍在");assert.ok((await call(["status","blk-t"])).blockedPackages.length)
  const rec = await call(["plan", "--task", "blk-t", "--resolve-blocked", JSON.stringify({ action: "retry", reason: "用户授权扩权重派" }), "--blocked-ref", blockedRef])
  assert.ok(rec.decisionId, "签发 package-recovery 卡")
  await call(["decide", "--task", "blk-t", "--choice", "1", "--decision-id", rec.decisionId])
  const d2=await call(["dispatch-plan","--task","blk-t","--fixture-plan","R.md:code-review","--fixture-plan","src/:code","--fixture-direction",JSON.stringify({quote:"用户明确要求本轮增加 src/",fields:{ownerSelection:["R.md:code-review","src/:code"],writable:["R.md:code-review","src/:code"]}})])
  assert.equal(d2.stop, null)
  assert.ok(d2.waves.length > 0, "扩权重派产出新 produce 波")
  assert.match(d2.waves[0].prompt, /上一轮 blocked 原因/)
  assert.match(d2.waves[0].prompt, /src\/config\.ts/)
  await writeFile(path.join(root, "R.md"), "报告", "utf8")
  await call(["deliver", "--task", "blk-t", "--key", d2.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", "R.md"])
  const rv = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(rv.waves[0].role, "challenger", "扩权交付后恢复正常评审链")
})

test("tw plan 重拆窗口：在途期间同值零写，真实变更受影响包才拒绝", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "replan-t")
  await call(["plan", "--task", "replan-t", "--packages", PKGS])
  const d = await call(["dispatch-plan", "--task", "replan-t"])
  assert.equal(d.waves.length, 2, "首波只有无依赖包")
  const before = await loadTask(root, "replan-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  assert.equal((await call(["plan", "--task", "replan-t", "--packages", PKGS])).changed, false)
  const changed = JSON.parse(PKGS).map((p, i) => i === 0 ? { ...p, done: ["修改在途包目标"] } : p)
  const blocked = await call(["plan", "--task", "replan-t", "--packages", JSON.stringify(changed)])
  assert.equal(blocked.code, "PLAN_REJECTED")
  assert.match(blocked.message, /在途派发/)
  assert.deepEqual((await loadTask(root, "replan-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })).journal, before.journal)
})

test("D1：索引缺失从权威报告完整清单恢复 kind；无权威提交的历史报告只作资料", async t => {
  const root = await makeProject(), call = autoCaller(root), name = "d1-t", historyName = "d1-history"
  const { rm } = await import("node:fs/promises")
  t.after(() => rm(root, { recursive: true, force: true }))
  const args = ["--task", name]
  const load = () => loadTask(root, name, { workflow: FIX_WORKFLOW, policy: FIX_POLICY })

  // 历史孤立报告没有可核实派单提交，只能查阅，不能退化成新任务的 misc 制品。
  await openTask(root, historyName)
  await asLegacyTask(root, historyName)
  const historic = { reportId: "old-report", dispatchKey: "old-unknown", role: "owner", kind: "deliver", round: 1, stage: "code-review", payload: { outcome: "delivered", summary: "历史资料", paths: ["H.md"] }, at: "2026-01-01T00:00:00Z" }
  const oldFile = path.join(root, ".team-work/tasks", historyName, "reports", "old-report.json")
  await mkdir(path.dirname(oldFile), { recursive: true })
  await writeFile(oldFile, JSON.stringify(historic))
  await writeFile(path.join(root, "H.md"), "既有历史资料")
  const oldBytes = await readFile(oldFile)
  const old = await call(["gate", "--task", historyName])
  assert.equal(old.status, "history-only")
  assert.equal(old.waves?.length??0,0)
  assert.ok(old.reports.some(r => r.reportId === historic.reportId))
  assert.equal((await call(["dispatch-plan", "--task", historyName])).code, "TASK_HISTORY_ONLY")
  assert.deepEqual(await readFile(oldFile), oldBytes)

  await openTask(root, name)
  const d = await call(["dispatch-plan", ...args, "--fixture-plan", "R.md:code-review"])
  assert.equal(d.stop, null)
  const opened = await load()
  assert.equal(opened.protocol, "lease/1")
  // 模拟派生报告视图中残留的旧资料：无本实例的 report-committed，不能登记任何材料。
  const orphan = path.join(opened.root, "reports", "old-report.json")
  await writeFile(orphan, oldBytes)
  const missing = await call(["gate", ...args])
  assert.ok(missing.blockers.some(b => /code-review 尚未登记/.test(b.requirement)))
  const noMaterial = await load()
  assert.deepEqual(noMaterial.reports, [])
  assert.deepEqual(noMaterial.artifacts.items, [])

  await writeFile(path.join(root, "R.md"), "x", "utf8")
  const receipt = await call(["deliver", ...args, "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  assert.equal(receipt.accepted, true)
  const before = await load(), report = before.reports.find(r => r.reportId === receipt.reportId)
  assert.equal(report.files[0].kind, "code-review", "实际授权的类型进入权威报告清单")
  assert.deepEqual(before.artifacts.items.map(i => [i.path, i.kind, i.digest, i.reportRef]), [["R.md", "code-review", report.files[0].digest, report.reportId]])
  const index = path.join(before.root, "artifacts.json")
  await rm(index)
  const cold = await load()
  assert.deepEqual(cold.artifacts, before.artifacts, "索引缺失时冷读恢复权威完整清单及类型")
  assert.deepEqual(cold.reports, before.reports, "孤立历史报告不能进入当前权威报告集")
  const g = await call(["gate", ...args])
  assert.ok(!g.blockers.some(b => /code-review 尚未登记/.test(b.requirement)), "真实材料的类型满足产出要求")
  assert.equal(g.passed, false, "材料在场仍不代替独立评审")
  await assert.rejects(readFile(index), { code: "ENOENT" }, "只读重放不修写视图")
  assert.deepEqual(await readFile(orphan), oldBytes, "未核验历史来源保持原貌")
})

test("D2：拒绝文案带派单身份（key 错配提示在途清单；路径越界附角色/包/轮次）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "d2-t")
  const d = await call(["dispatch-plan", "--task", "d2-t", "--fixture-plan", "R.md:code-review"])
  // 场景②：不存在 key → 在途清单（提示别用别人 key）
  const rogue = await call(["deliver", "--task", "d2-t", "--key", "w99-nonexist", "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  assert.equal(rogue.ok, false)
  assert.match(rogue.message, /有效.*派单|在途派单/, "key 不存在给在途清单")
  assert.equal((await call(["status","--task","d2-t"])).inflight[0].key,d.waves[0].dispatchKey,"原在途事实保留")
  // 场景①：路径越界 → 附本派单身份
  const cross = await call(["deliver", "--task", "d2-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "OTHER.md"])
  assert.equal(cross.ok, false)
  assert.match(cross.message, /owner 轮次 1/, "越界拒绝附派单身份")
  // 场景①：角色错配（owner key 用于 review）→ 附归属提示
  const roleMix = await call(["review", "--task", "d2-t", "--key", d.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  assert.equal(roleMix.ok, false)
  assert.ok(roleMix.issues.some(i=>i.rule==="dispatch-key"),"错角色派单只拒收，不转移报告身份")
})

test("A：包级模型——tier 非法拒绝；显式 model 优先；risk 只升 owner 角色档；缺省复用 roles.owner（不再出升档卡）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "a-t", { extra: ["--risk", "critical"] })
  // 非法 tier 拒绝
  const bad = await call(["plan", "--task", "a-t", "--packages", JSON.stringify([{ id: "x", writable: ["X.md:k"], done: ["d"], tier: "staff" }])])
  assert.equal(bad.ok, false)
  assert.match(bad.message, /tier 非法/)
  // risk critical 只影响 owner 角色档（open 期已固化）；显式包模型不被 risk 覆盖；未给模型的包复用 roles.owner。
  await call(["plan", "--task", "a-t", "--packages", JSON.stringify([
    { id: "lo", writable: ["LO.md:k"], done: ["d"], dependsOn: [] },
    { id: "hi", writable: ["HI.md:k"], done: ["d"], model: { provider: "vendor-hi", modelName: "model-hi" }, dependsOn: [] },
  ])])
  const d = await call(["dispatch-plan", "--task", "a-t", "--json"])
  assert.equal(d.stop, null, "高于默认档直接派发（升档审批已删除，由意图确认卡把关）")
  const lo = d.waves.find((x) => x.package === "lo")
  const hi = d.waves.find((x) => x.package === "hi")
  assert.equal(lo.modelRef.provider, "topology-expert", "无包模型 + risk critical → 复用 open 期按 expert 解析的 roles.owner")
  assert.equal(hi.modelRef.modelName, "model-hi", "包级显式 ModelRef 优先于 roles")
  assert.equal(hi.modelSource, "package")
  // 同批后续推进幂等：交付 lo 后 hi 在途，不重复派发
  await writeFile(path.join(root, "LO.md"), "x", "utf8")
  await call(["deliver", "--task", "a-t", "--key", lo.dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "LO.md"])
  const w = await call(["dispatch-plan", "--task", "a-t"])
  assert.equal(w.stop, "wait-inflight", "在途不重复派发")
  // 缺省（risk normal）：tier 语法糖物化为具体 ModelRef，tier 展示仍按角色档
  const root2 = await makeProject()
  const call2 = autoCaller(root2)
  await openTask(root2, "a2-t")
  await call2(["plan", "--task", "a2-t", "--packages", JSON.stringify([{ id: "hi", writable: ["HI.md:k"], done: ["d"], tier: "senior", dependsOn: [] }])])
  const d2 = await call2(["dispatch-plan", "--task", "a2-t"])
  assert.equal(d2.waves[0].modelRef.modelName, "topology-senior", "tier 语法糖解析成 senior 档 ModelRef")
  assert.equal(d2.waves[0].tier, "junior", "展示档仍是 owner 角色档（包级只存 model）")
})

test("B：e2eTemplate 物化——entry e2e 直达自动三包（形状映射+依赖锁+已 plan 不覆盖）", async () => {
  const wf = { terminalStages: ["finish"], gates: [], stages: [
    { id: "e2e", label: "端到端", outputs: ["e2e-result"], teamScene: "e2e", route: "e2e" },
  ], edges: [] }
  const pol = { maxAutonomousRounds: 3, scenes: { e2e: { core: true } }, e2eTemplate: [
    { packageId: "path-design", assignmentKind: "e2e", outputRefs: ["artifact:e2e-design"], dependsOn: [], completionCriteria: ["设计真实用户路径"] },
    { packageId: "fixture-implementation", assignmentKind: "e2e", outputRefs: ["artifact:e2e-fixtures"], dependsOn: ["path-design"], completionCriteria: ["实现可重复测试设施"] },
    { packageId: "execution", assignmentKind: "e2e", outputRefs: ["artifact:e2e-result"], dependsOn: ["fixture-implementation"], completionCriteria: ["执行并保留证据"] },
  ] }
  const root = await makeProject({ workflow: wf, policy: pol })
  const call = autoCaller(root)
  await openTask(root, "b-t", { entry: "e2e" })
  // e2eTemplate 在派发前物化三包（带 roles.owner 模型），意图确认卡按逐包模型重签一次。
  const first = await caller(root)(["dispatch-plan", "--task", "b-t"])
  assert.equal(first.stop, "awaiting-user", "自动拆包后确认卡重签并列出逐包模型")
  assert.equal(cardView(first).facts.contract.packages.length, 3)
  assert.equal(cardView(first).facts.contract.packages.every((pkg) => pkg.model?.endsWith("/topology-junior")), true, "e2e 模板包在确认前已物化逐包模型")
  assert.equal((await call(["decide", "--task", "b-t", "--choice", "1", "--decision-id", cardView(first).decisionId])).ok, true)
  const d = await call(["dispatch-plan", "--task", "b-t"])
  assert.equal(d.waves.length, 1, "只派 path-design（后两包依赖锁）")
  assert.equal(d.waves[0].package, "path-design")
  assert.match(d.waves[0].prompt, /e2e\/e2e-design.md/, "形状映射：artifact:e2e-design → e2e/e2e-design.md:e2e-design")
  const task = await loadTask(root, "b-t", { workflow: wf, policy: pol })
  assert.ok(task.journal.some((e) => e.type === "packages-planned" && e.detail.source === "e2eTemplate"), "journal 记物化来源")
  assert.equal(task.packages.length, 3)
  // 已 plan 不覆盖：手动 plan 后 run 保持用户定义
  const root2 = await makeProject({ workflow: wf, policy: pol })
  const call2 = autoCaller(root2)
  await openTask(root2, "b2-t", { entry: "e2e" })
  await call2(["plan", "--task", "b2-t", "--packages", JSON.stringify([{ id: "my-own", writable: ["X.md:e2e-design"], done: ["自定义"], dependsOn: [] }])])
  const d2 = await call2(["dispatch-plan", "--task", "b2-t"])
  assert.equal(d2.waves[0].package, "my-own", "用户已 plan 不被模板覆盖")
})

test("dispatch-plan 不再有升档卡：包级模型差异直接体现为 modelRef，成本把关由初期确认卡承担", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "escdp-t")
  await call(["plan", "--task", "escdp-t", "--packages", JSON.stringify([
    { id: "mech", writable: ["M.md:k"], done: ["机械核对"], dependsOn: [] },
    { id: "arch", writable: ["A.md:k"], done: ["架构裁决"], tier: "expert", dependsOn: [] },
  ])])
  const plan = await call(["dispatch-plan", "--task", "escdp-t", "--json"])
  assert.equal(plan.stop, null, "没有升档审批中断：plan 后确认卡已由用户确认")
  const arch = plan.waves.find((w) => w.package === "arch")
  const mech = plan.waves.find((w) => w.package === "mech")
  assert.equal(arch.modelRef.modelName, "topology-expert", "包级 tier 语法糖解析成 expert 档 ModelRef")
  assert.equal(mech.modelRef.modelName, "topology-junior", "未给模型的包复用 roles.owner")
  assert.equal(JSON.stringify(plan).includes("escalation"), false, "反向断言：不再出现升档字段/卡")
  assert.equal(JSON.stringify(plan).includes("权重倍数"), false)
})

test("写边界声明：owner 派单内嵌越界后果（deliver 拒绝 + 快照恢复）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "wb-t")
  const d = await call(["dispatch-plan", "--task", "wb-t", "--fixture-plan", "R.md:code-review"])
  assert.match(d.waves[0].prompt, /禁止越界/, "边界声明在场")
  assert.match(d.waves[0].prompt, /范围、必要性、修法争议先停依赖/, "恢复前置提示在场")
})

test("后续 Owner 派单只接受已授权路径和类型，不接受别名", async () => {
  for (const mode of ["subset", "prefix", "kind", "alias", "parent"]) {
    const root = await makeProject()
    const call = caller(root)
    const name = "scope-include-" + mode
    await openTask(root, name)
    await mkdir(path.join(root, "docs"))
    await mkdir(path.join(root, "other"))
    const plan = (writable) => call(["dispatch-plan", "--task", name, ...(writable ? ["--fixture-plan", writable] : []), "--json"])
    const original = mode === "parent" ? "docs/R.md:code-review" : "docs/:code-review"
    const card=decisionView(await plan(original))
    assert.equal((await call(["decide", "--task", name, "--decision-id", card.decisionId, "--choice", "1"])).ok, true)
    const owner = (await plan(original)).waves[0]
    await writeFile(path.join(root, "docs/R.md"), "范围内初稿", "utf8")
    await call(["deliver", "--task", name, "--key", owner.dispatchKey, "--outcome", "delivered", "--summary", "初稿", "--paths", "docs/R.md"])
    const review = (await plan()).waves[0]
    await call(["review", "--task", name, "--key", review.dispatchKey, "--recommendation", "rework", "--summary", "继续修订", "--findings", JSON.stringify([{ severity: "risk", statement: "需修订", disposition: "must-fix", scope: { kind: "all-covered" } }])])
    if (mode === "alias") await symlink("../other", path.join(root, "docs/alias"), "dir")
    const writable = { subset: "docs/R.md:code-review", prefix: "docs-other/R.md:code-review", kind: "docs/R.md:source", alias: "docs/alias/R.md:code-review", parent: "docs/:code-review" }[mode]
    const next = await plan(writable)
    if (mode === "alias") {
      assert.equal(next.code, "ARTIFACT_PATH_ESCAPE")
      assert.match(next.message, /符号链接/)
    } else if (mode === "subset") {
      assert.equal(next.stop, null)
      assert.deepEqual(next.waves[0].writable, [{ path: "docs/R.md", artifactKind: "code-review" }])
    } else {
      assert.equal(next.waves?.length??0,0)
      assert.equal(cardView(next).kind, "intent")
    }
  }
})

test("单 owner 任务无 packages：行为与 v3.1 一致（--writable 派单）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "solo-t")
  const d = await call(["dispatch-plan", "--task", "solo-t", "--fixture-plan", "R.md:code-review"])
  assert.equal(d.waves[0].kind, "produce")
  assert.equal(d.waves[0].continuation, false)
  assert.equal(d.waves.length, 1)
  assert.equal(d.waves[0].package, undefined, "单 owner 不带 package 字段")
})

test("risk 升档：critical → expert Owner（只升 owner 档，challenger 不变）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "risk-t")
  await call(["intent", "--task", "risk-t", "--risk", "critical"])
  const d = await call(["dispatch-plan", "--task", "risk-t", "--fixture-plan", "R.md:code-review"])
  assert.equal(d.waves[0].tier, "expert", "critical 任务 Owner 升 expert 档")
  // challenger 档不受 risk 影响（policy challengerTier=senior）
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "risk-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const r = await call(["dispatch-plan", "--task", "risk-t"])
  assert.equal(r.waves[0].tier, "senior", "challenger 档不随 risk 升降")
})

test("候选池家族去重只作用于 roles 初始化：同任务多包统一复用 roles.owner；要不同模型须 plan 显式给 model", async () => {
  const root = await makeProject()
  const saved = process.env.TW_DSH_CONFIG
  // 候选池必须在 open 前生效（roles 在 open 期一次解析并固化，派发期不再查配置）。
  process.env.TW_DSH_CONFIG = JSON.stringify({
    entryId: "team-work-dsh",
    profile: "fixture-profile",
    tiers: {
      junior: [
        { provider: "pool-a", model: "familyone-lite", family: "familyone" },
        { provider: "pool-b", model: "familytwo-lite", family: "familytwo" },
      ],
      senior: { provider: "pool-senior", model: "pool-senior" },
      expert: { provider: "pool-expert", model: "pool-expert" },
    },
  })
  try {
    const call = autoCaller(root)
    await openTask(root, "pool-t")
    const roles = await call(["roles", "--task", "pool-t"])
    assert.equal(roleModel(roles,"owner").modelName, "familyone-lite", "家族去重在 roles 初始化时取序首位")
    assert.deepEqual(roleModel(roles,"owner"), { provider: "pool-a", modelName: "familyone-lite", family: "familyone" })
    await call(["plan", "--task", "pool-t", "--packages", PKGS])
    const plan = await call(["dispatch-plan", "--task", "pool-t", "--json"])
    assert.equal(plan.waves.length, 2, "首波两包（overview 依赖锁）")
    assert.equal(plan.waves.every((wave) => wave.modelRef.modelName === "familyone-lite"), true, "多包统一复用 roles.owner（角色模型稳定，不按波随机换家族）")
    const [first, second] = plan.waves
    await Promise.all([
      call(["agent-map", "--task", "pool-t", "--key", first.dispatchKey, "--agent", "child-one"]),
      call(["agent-map", "--task", "pool-t", "--key", second.dispatchKey, "--agent", "child-two"]),
    ])
    const agents = JSON.parse(await readFile(path.join(root, ".team-work", "tasks", "pool-t", "agents.json"), "utf8"))
    assert.equal(agents.mappings[first.dispatchKey], "child-one")
    assert.equal(agents.mappings[second.dispatchKey], "child-two")
    assert.equal(agents.modelHints, undefined, "agents.json 只保留 mappings + roles")
  } finally {
    process.env.TW_DSH_CONFIG = saved
  }
})

test("plan：非数组可写范围只报告类型错误，不制造逐字符重叠或掩盖其他错误", async () => {
  const root = await makeProject()
  const call = (args) => tw(args, { projectRoot: root })
  for (const value of ["docs/repeated.md:code", {}, 3, null, undefined, []]) {
    const pkg = { id: "one", done: [], dependsOn: [] }
    if (value !== undefined) pkg.writable = value
    const result = await call(["plan", "--task", "unused", "--packages", JSON.stringify([pkg])])
    assert.equal(result.code, "PLAN_REJECTED", JSON.stringify(value))
    assert.match(result.message, /writable/)
    assert.match(result.message, /完成标准/, "同包其他错误仍聚合")
    assert.doesNotMatch(result.message, /可写范围重叠/, "不能把字符串的重复字符当路径")
  }
})

test("原生路径别名和祖先重叠拒绝且保留计划，POSIX 不改变反斜杠文件名语义", async () => {
  const root = await makeProject(), call = caller(root), name = "native-overlap"
  await openTask(root, name)
  const plan = items => call(["plan", "--task", name, "--packages", JSON.stringify(items)])
  const pkg = (id, file) => ({ id, writable: [file + ":code-review"], done: ["完成"], dependsOn: [] })
  assert.equal((await plan([pkg("old", "keep.md")])).ok, true)
  const files = ["packages.json", "journal.jsonl"].map(f => path.join(root, ".team-work/tasks", name, f))
  const before = await Promise.all(files.map(f => readFile(f)))
  const pairs = [["docs/", "docs/shared.js"], ["docs/shared.js", "docs/shared.js"], ["docs/sub/", "docs/sub/child.js"]]
  if (path.sep === "\\") pairs.push(["docs/", "docs\\shared.js"], ["docs\\sub/", "docs/sub\\child.js"])
  for (const [a, b] of pairs) {
    const denied = await plan([pkg("a", a), pkg("b", b)])
    assert.equal(denied.code, "PLAN_REJECTED", JSON.stringify(denied))
    assert.match(denied.message, /可写范围重叠/)
    assert.deepEqual(await Promise.all(files.map(f => readFile(f))), before)
  }
  const safe = path.sep === "\\" ? [pkg("a", "docs/"), pkg("b", "docs-archive/shared.js")] : [pkg("a", "docs/"), pkg("b", "docs\\shared.js"), pkg("c", "C:relative.md")]
  const accepted = await plan(safe)
  assert.equal(accepted.ok, true, JSON.stringify(accepted))
  const prepared = await call(["dispatch-plan", "--task", name])
  assert.equal(prepared.stop, "awaiting-user")
  assert.deepEqual(cardView(prepared).facts.contract.packages.map(p => p.writable), safe.map(p => p.writable.map(spec => ({path:spec.slice(0,spec.lastIndexOf(":")),kind:"code-review",output:"代码审查报告"}))))
})

test("旧重叠计划保留为 history-only，另开新任务的实际互斥范围重新确认后才派发", async () => {
  const root = await makeProject(), call = caller(root), old = "old-overlap", fresh = "fresh-overlap"
  const pkg = (id, file) => ({ id, writable: [file + ":code-review"], done: ["完成"], dependsOn: [] })
  await openTask(root, old)
  await asLegacyTask(root, old)
  const planFile = path.join(root, ".team-work/tasks", old, "packages.json"), journalFile = path.join(path.dirname(planFile), "journal.jsonl")
  await writeFile(planFile, JSON.stringify({ items: [pkg("a", "docs/"), pkg("b", "docs/shared.js")] }))
  const before = await Promise.all([readFile(planFile), readFile(journalFile)])
  const safe = [pkg("a", "docs/"), pkg("b", "docs-archive/shared.js")]
  assert.equal((await call(["run", "--task", old])).status, "history-only")
  assert.equal((await call(["plan", "--task", old, "--packages", JSON.stringify(safe)])).code, "TASK_HISTORY_ONLY")
  assert.equal((await call(["dispatch-plan", "--task", old])).code, "TASK_HISTORY_ONLY")
  assert.deepEqual(await Promise.all([readFile(planFile), readFile(journalFile)]), before)
  await openTask(root, fresh)
  assert.equal((await call(["plan", "--task", fresh, "--packages", JSON.stringify(safe)])).ok, true)
  const prepared = await call(["dispatch-plan", "--task", fresh])
  assert.equal(prepared.stop, "awaiting-user")
  assert.equal(prepared.waves?.length??0,0)
  assert.equal((await call(["decide", "--task", fresh, "--decision-id", cardView(prepared).decisionId, "--choice", "1"])).ok, true)
  assert.equal((await call(["dispatch-plan", "--task", fresh])).waves.length, 2)
})
