// 原套件按行为拆分；公共夹具不注册测试。
import { FIX_POLICY, FIX_WORKFLOW, PKGS, assert, assertScopedPrompt, autoCaller, cardView, loadTask, makeProject, openTask, path, scopedReworkDispatch, test, writeFile } from "../support/runtime-v3-topology.mjs"


test("多包 blocked：评审优先消化已交付包；blocked 卡放行 plan 重拆扩权，重拆后派新波并带 blocked 原因", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "mpblk-t")
  await call(["plan", "--task", "mpblk-t", "--packages", JSON.stringify([
    { id: "a", writable: ["A.md:code-review"], done: ["a 标准"], dependsOn: [] },
    { id: "b", writable: ["B.md:code-review"], done: ["b 标准"], dependsOn: [] },
  ])])
  const w = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(w.waves.length, 2)
  const keyOf = Object.fromEntries(w.waves.map((x) => [x.package, x.dispatchKey]))
  await writeFile(path.join(root, "A.md"), "a", "utf8")
  await call(["deliver", "--task", "mpblk-t", "--key", keyOf.a, "--outcome", "delivered", "--summary", "a 完成", "--paths", "A.md"])
  await call(["deliver", "--task", "mpblk-t", "--key", keyOf.b, "--outcome", "blocked", "--summary", "需要改 C.md，超出 B 包可写范围"])
  // a 已交付未评审 → 评审波优先消化（b 的 blocked 卡延后）
  const rv = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(rv.waves[0].role, "challenger")
  await call(["review", "--task", "mpblk-t", "--key", rv.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "a 通过"])
  // core 场景 → expert 裁决
  const vd = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(vd.waves[0].role, "expert")
  await call(["review", "--task", "mpblk-t", "--key", vd.waves[0].dispatchKey, "--summary", "裁决；r；a", "--verdict", "accept"])
  // a 出集后 b 仍 blocked → 静止卡（带 blocked 原因摘要）
  const card = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(card.stop, "awaiting-user")
  assert.ok(["WAIT_USER","RECOVER"].includes(card.receipt.disposition))
  assert.match(cardView(card).question, /包 b/)
  assert.match(cardView(card).question, /C\.md/)
  // 新契约 F-N3：重拆扩权不自动解除 blocked；按包恢复卡经用户确认后 b 才重派
  const mpBlockedRef = (card.blockedPackages ?? cardView(card).blockedPackages).find((x) => x.package === "b").ref
  const replan = await call(["plan", "--task", "mpblk-t", "--packages", JSON.stringify([
    { id: "a", writable: ["A.md:code-review"], done: ["a 标准"], dependsOn: [] },
    { id: "b", writable: ["B.md:code-review", "C.md:code-review"], done: ["b 标准"], dependsOn: [] },
  ])])
  assert.equal(replan.ok, true, "重拆被接受（计划可变更）")
  // 实质范围变化后必须先重评 A 的现有制品，而不是绕过 B 的独立恢复。
  const renewed = (await call(["dispatch-plan", "--task", "mpblk-t"])).waves[0]
  assert.equal(renewed.role, "challenger")
  await call(["review", "--task", "mpblk-t", "--key", renewed.dispatchKey, "--recommendation", "accept", "--summary", "新的组合要求通过"])
  const renewedExpert = (await call(["dispatch-plan", "--task", "mpblk-t"])).waves[0]
  assert.equal(renewedExpert.role, "expert")
  await call(["review", "--task", "mpblk-t", "--key", renewedExpert.dispatchKey, "--summary", "重裁通过；r；a", "--verdict", "accept"])
  const stillBlocked = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(stillBlocked.stop, "awaiting-user", "计划变更本身不解除 b 的 blocked（F-N3）")
  const rec = await call(["plan", "--task", "mpblk-t", "--resolve-blocked", JSON.stringify({ package: "b", action: "retry", reason: "用户授权 b 扩权" }), "--blocked-ref", mpBlockedRef])
  assert.ok(rec.decisionId, "签发 b 的 package-recovery 卡")
  await call(["decide", "--task", "mpblk-t", "--choice", "1", "--decision-id", rec.decisionId])
  const d = await call(["dispatch-plan", "--task", "mpblk-t"])
  assert.equal(d.stop, null)
  assert.equal(d.waves[0].package, "b")
  assert.match(d.waves[0].prompt, /上一轮 blocked 原因/)
})

test("respond blocked（返工波）：owner 无法返工时出静止卡，不再无限重派 respond；扩权重派恢复", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "rblk-t")
  const d1 = await call(["dispatch-plan", "--task", "rblk-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "初版", "utf8")
  await call(["deliver", "--task", "rblk-t", "--key", d1.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "初版", "--paths", "R.md"])
  const rv = await call(["dispatch-plan", "--task", "rblk-t"])
  assert.equal(rv.waves[0].role, "challenger")
  await call(["review", "--task", "rblk-t", "--key", rv.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "要求补充", "--findings", '[{\"severity\":\"risk\",\"statement\":\"要求补充\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  const d2 = await call(["dispatch-plan", "--task", "rblk-t", "--fixture-plan", "R.md:code-review"])
  assert.equal(d2.stop, null)
  assert.equal(d2.waves[0].kind, "respond")
  await call(["deliver", "--task", "rblk-t", "--key", d2.waves[0].dispatchKey, "--outcome", "blocked", "--summary", "返工需要改 T.md，超出可写范围"])
  const card = await call(["dispatch-plan", "--task", "rblk-t"])
  assert.equal(card.stop, "awaiting-user", "respond blocked 同样静止出卡（不再无限重派返工波）")
  assert.ok(["WAIT_USER","RECOVER"].includes(card.receipt.disposition))
  assert.match(cardView(card).question, /T\.md/)
  // 新契约：扩权重跑不解除 respond blocked；按包恢复卡确认后重派（轮次 +1）
  const rBlockedRef = (card.blockedPackages ?? cardView(card).blockedPackages)[0].ref
  const rec = await call(["plan", "--task", "rblk-t", "--resolve-blocked", JSON.stringify({ action: "retry", reason: "用户授权纳入 T.md" }), "--blocked-ref", rBlockedRef])
  assert.ok(rec.decisionId)
  await call(["decide", "--task", "rblk-t", "--choice", "1", "--decision-id", rec.decisionId])
  const d3 = await call(["dispatch-plan", "--task", "rblk-t", "--fixture-plan", "R.md:code-review", "--fixture-plan", "T.md:code","--fixture-direction",JSON.stringify({quote:"确实需要增加本轮 T.md",fields:{ownerSelection:["R.md:code-review","T.md:code"],writable:["R.md:code-review","T.md:code"]}})])
  assert.equal(d3.stop, null)
  assert.match(d3.waves[0].prompt, /上一轮 blocked 原因/)
})

test("多包全链路：并行派发 → 批次在途 → 组合评审 → 选择性重派(continuation) → 依赖解锁 → 人工门", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "multi-t", { objective: "审查示例模块的协作边界" })
  await call(["plan", "--task", "multi-t", "--packages", PKGS])

  // 1) 首波：store+intake 并行（overview 依赖未满足）
  const d1 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d1.waves.length, 2)
  assert.deepEqual(d1.waves.map((x) => x.package).sort(), ["intake", "store"])
  assert.equal(d1.waves.every((x) => x.continuation === false), true)
  const [kS, kI] = [d1.waves.find((x) => x.package === "store").dispatchKey, d1.waves.find((x) => x.package === "intake").dispatchKey]

  // 2) store 先交付 → run 批次在途（intake 未交付），inflight 内嵌原派单
  await writeFile(path.join(root, "S.md"), "store v1", "utf8")
  await call(["deliver", "--task", "multi-t", "--key", kS, "--outcome", "delivered", "--summary", "s1", "--paths", "S.md"])
  const w1 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(w1.stop, "wait-inflight")
  assert.equal(w1.inflight.length, 1, "intake 在途")
  assert.match(w1.inflight[0].prompt, /# 派单/, "inflight 内嵌原派单全文（F4）")
  assert.equal(w1.inflight[0].package, "intake")

  // 3) intake 交付 → 组合评审波（consolidation）
  await writeFile(path.join(root, "I.md"), "intake v1", "utf8")
  await call(["deliver", "--task", "multi-t", "--key", kI, "--outcome", "delivered", "--summary", "s2", "--paths", "I.md"])
  const d2 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d2.waves[0].role, "challenger")
  assert.equal(d2.waves[0].scope, "consolidation")
  assert.match(d2.waves[0].prompt, /组合评审/)
  // deliver 报告落盘带 package（P4 从派发事件推导）
  const mid = await loadTask(root, "multi-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const sDeliver = mid.reports.find((r) => r.dispatchKey === kS)
  assert.equal(sDeliver.package, "store")

  // 4) store 本轮阻塞放 findings，intake 范围外发现留摘要，不扩大修复包集合。
  const outside = "intake 的独立历史缺陷已记录；与本轮无直接必需关系，不属本轮修复清单"
  const reworkReview = await call(["review", "--task", "multi-t", "--key", d2.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "store 需补约定证据。" + outside, "--findings", JSON.stringify([{ severity: "blocker", statement: "store 论据不足", disposition: "must-fix", scope: { kind: "packages", ids: ["store"] } }])])
  assert.equal(reworkReview.accepted, true)
  const d3 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d3.waves.length, 1, "只重派 store")
  assert.equal(d3.waves[0].package, "store")
  assert.equal(d3.waves[0].continuation, true, "store 续派")
  assert.match(d3.waves[0].prompt, /# 续派/, "增量派单标头")
  assert.match(d3.waves[0].prompt, /store 论据不足/, "意见内嵌")
  assert.ok(d3.waves[0].prompt.includes(outside), "范围外发现仍原样保留，不靠文本标签删除报告")
  assert.match(d3.waves[0].prompt, /不是全部必须修复的清单/)
  assert.match(d3.waves[0].prompt, /当前合同目标：审查示例模块的协作边界/, "续派保留当前验收基线")

  // 5) store 修订交付 → 评审（reviewedPackages 快照自动落盘，含轮次）→ accept → verdict
  await writeFile(path.join(root, "S.md"), "store v2", "utf8")
  await call(["deliver", "--task", "multi-t", "--key", d3.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s3", "--paths", "S.md"])
  const d4 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d4.waves[0].role, "challenger")
  const accepted = await call(["review", "--task", "multi-t", "--key", d4.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "约定证据已关闭；intake 历史风险不影响本轮验收，保留记录", "--findings", JSON.stringify([{ severity: "risk", statement: "intake 独立历史风险，不影响本轮验收" }])])
  assert.equal(accepted.accepted, true, "accept 可以保留 risk，不要求零意见")
  const after = await loadTask(root, "multi-t", { workflow: FIX_WORKFLOW, policy: FIX_POLICY })
  const lastReview = after.reports.filter((r) => r.role === "challenger").at(-1)
  const snapS = lastReview.reviewedPackages.find((e) => e.package === "store")
  assert.equal(snapS.round, 2, "快照记录 store 当前轮次（轮2 修订被新评审覆盖）")
  const d5 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d5.waves[0].role, "expert", "core 场景进入裁决")
  await call(["review", "--task", "multi-t", "--key", d5.waves[0].dispatchKey, "--summary", "v；r；go", "--verdict", "accept"])

  // 6) 裁决过 → overview 依赖解锁（produce，continuation=false 新成员）
  const d6 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(d6.waves.length, 1)
  assert.equal(d6.waves[0].package, "overview")
  assert.equal(d6.waves[0].continuation, false)
  await writeFile(path.join(root, "O.md"), "overview v1", "utf8")
  await call(["deliver", "--task", "multi-t", "--key", d6.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s4", "--paths", "O.md"])
  const d7 = await call(["dispatch-plan", "--task", "multi-t"])
  await call(["review", "--task", "multi-t", "--key", d7.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "ok"])
  const d8 = await call(["dispatch-plan", "--task", "multi-t"])
  await call(["review", "--task", "multi-t", "--key", d8.waves[0].dispatchKey, "--summary", "v；r；go", "--verdict", "accept"])

  // 7) 人工门 → awaiting-user → decide → completed
  const gateCard = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(cardView(gateCard).status, "awaiting-user", "人工门/路由静止卡（await-route 卡 stop 归 blocked，卡内 status 为准）")
  await call(["route", "--task", "multi-t", "--route", "e2e", "--decision", "skip", "--basis", "文档任务不适用"])
  const gate2 = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(gate2.stop, "awaiting-user")
  await call(["decide", "--task", "multi-t", "--choice", "1"])
  const done = await call(["dispatch-plan", "--task", "multi-t"])
  assert.equal(done.stop, "completed", "多包全链路收敛")
  assert.equal(cardView(done).status, "completed")
})

test("dispatch-plan 波组导出：package/continuation/dependsOn/weight 字段", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "exp-t")
  await call(["plan", "--task", "exp-t", "--packages", PKGS])
  const plan = await call(["dispatch-plan", "--task", "exp-t", "--json"])
  assert.equal(plan.stop, null)
  assert.equal(plan.waves.length, 2)
  const w = plan.waves[0]
  assert.ok(w.package)
  assert.equal(w.continuation, false)
  assert.equal(w.dependsOn,undefined,"公开原单不复制计划依赖；由真实 DAG 解锁证明")
  assert.equal(w.tier,"junior")
  assert.equal(plan.waves.every((x) => x.modelRef?.provider && x.modelRef?.modelName), true, "每波带 modelRef")
  assert.equal(plan.waves.every((x) => x.modelSource === "package"), true, "包级模型优先（plan 时物化）")
})

for (const reviewer of ["challenger", "expert"]) {
  test(reviewer + " 返工派单按结构化范围传递必修项，跨包隔离并支持在途重建", async () => {
    const onlyAlpha = "仅甲包需要补充边界证据"
    const onlyBeta = "仅乙包需要补充错误断言"
    const shared = "两个包都要核验共享约束\n保留换行后的具体触发条件"
    const allCovered = "所有受评包都要检查交付一致性"
    const betaContext = "仅乙包相关的非阻塞背景"
    const generalContext = "对所有包均可见的非阻塞背景"
    const finding = (statement, scope) => ({ severity: "blocker", statement, disposition: "must-fix", scope })
    const { call, dispatched } = await scopedReworkDispatch("scope-" + reviewer, reviewer, [
      finding(onlyAlpha, { kind: "packages", ids: ["alpha"] }),
      finding(onlyBeta, { kind: "packages", ids: ["beta"] }),
      finding(shared, { kind: "packages", ids: ["alpha", "beta"] }),
      finding(allCovered, { kind: "all-covered" }),
      { severity: "info", statement: betaContext, disposition: "context", scope: { kind: "packages", ids: ["beta"] } },
      { severity: "info", statement: generalContext, disposition: "context" },
    ])
    assert.deepEqual(dispatched.waves.map((wave) => wave.package).sort(), ["alpha", "beta"], "确实重派两个目标包")
    const inflight = await call(["dispatch-plan", "--task", "scope-" + reviewer])
    assert.equal(inflight.stop, "wait-inflight")
    assert.deepEqual(inflight.inflight.map((wave) => wave.package).sort(), ["alpha", "beta"])
    for (const wave of [...dispatched.waves, ...inflight.inflight]) {
      const own = wave.package === "alpha" ? onlyAlpha : onlyBeta
      const other = wave.package === "alpha" ? onlyBeta : onlyAlpha
      assertScopedPrompt(wave, [[own, new RegExp(wave.package)], [shared, /alpha.*beta|beta.*alpha/], [allCovered, /all-covered|全部已评审包|所有已评审包/]], [other])
      for (const prompt of [wave.prompt]) {
        if (reviewer === "challenger") {
          assert.ok(prompt.includes("请按结构化意见返工"), "保留评审摘要作为背景")
          assert.ok(prompt.includes(generalContext), "无指定包的非阻塞背景仍可见")
          assert.equal(prompt.includes(betaContext), wave.package === "beta", "带范围的背景也不能混入别包")
          if (wave.package === "beta") assert.match(prompt.split("\n").find((line) => line.includes(betaContext)), /context/, "背景不得冒充必修项")
        } else {
          assert.ok(prompt.includes("需针对评审结论返工"), "保留 Expert 裁决理由")
          assert.ok(prompt.includes("按结构化意见处理"), "保留 Expert 建议")
        }
      }
    }
  })

  test(reviewer + " 定点必修项只重派命中的 Owner", async () => {
    const statement = "只补充命中包的恢复证据"
    const { dispatched } = await scopedReworkDispatch("target-" + reviewer, reviewer, [
      { severity: "blocker", statement, disposition: "must-fix", scope: { kind: "packages", ids: ["alpha"] } },
    ])
    assert.deepEqual(dispatched.waves.map((wave) => wave.package), ["alpha"], "未命中的包不得重派")
    assertScopedPrompt(dispatched.waves[0], [[statement, /alpha/]], [])
  })
}

test("专家整组意见仅覆盖当次已评审包，后续其他包返工不能继承", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  const name = "covered-snapshot"
  await openTask(root, name)
  const plan = await call(["plan", "--task", name, "--packages", JSON.stringify([
    { id: "alpha", writable: ["A.md:code-review"], done: ["完成甲包"], dependsOn: [] },
    { id: "beta", writable: ["B.md:code-review"], done: ["完成乙包"], dependsOn: [] },
  ])])
  assert.equal(plan.ok, true)
  const first = await call(["dispatch-plan", "--task", name])
  const alpha = first.waves.find((wave) => wave.package === "alpha")
  const beta = first.waves.find((wave) => wave.package === "beta")
  await writeFile(path.join(root, "A.md"), "甲包初版", "utf8")
  assert.equal((await call(["deliver", "--task", name, "--key", alpha.dispatchKey, "--outcome", "delivered", "--summary", "甲包完成", "--paths", "A.md"])).accepted, true)
  assert.equal((await call(["deliver", "--task", name, "--key", beta.dispatchKey, "--outcome", "blocked", "--summary", "乙包等待明确方向"])).accepted, true)
  const challenger = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(challenger.role, "challenger")
  assert.equal((await call(["review", "--task", name, "--key", challenger.dispatchKey, "--recommendation", "accept", "--summary", "已交付包通过"])).accepted, true)
  const expert = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(expert.role, "expert")
  const alphaFinding = "当次已评审甲包必须补充技术证据"
  const expertReview = await call(["review", "--task", name, "--key", expert.dispatchKey, "--summary", "裁决需要返工；已评审范围需要返工；核对结构化意见", "--findings", JSON.stringify([
    { severity: "blocker", statement: alphaFinding, disposition: "must-fix", scope: { kind: "all-covered" } },
  ]), "--verdict", "rework"])
  assert.equal(expertReview.accepted, true, JSON.stringify(expertReview))
  const alphaRetry = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(alphaRetry.package, "alpha")
  for (const prompt of [alphaRetry.prompt, alphaRetry.prompt]) assert.ok(prompt.includes(alphaFinding), "整组意见送达当次被审甲包")
  assert.equal((await call(["deliver", "--task", name, "--key", alphaRetry.dispatchKey, "--outcome", "blocked", "--summary", "甲包等待明确方向"])).accepted, true)

  const blocked = await call(["dispatch-plan", "--task", name])
  assert.equal(blocked.stop, "awaiting-user", JSON.stringify(blocked))
  const betaRef = (blocked.blockedPackages ?? cardView(blocked).blockedPackages).find((item) => item.package === "beta").ref
  const recovery = await call(["plan", "--task", name, "--resolve-blocked", JSON.stringify({ package: "beta", action: "retry", reason: "用户明确继续乙包" }), "--blocked-ref", betaRef])
  assert.ok(recovery.decisionId, JSON.stringify(recovery))
  assert.equal((await call(["decide", "--task", name, "--choice", "1", "--decision-id", recovery.decisionId])).ok, true)
  const betaProduce = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(betaProduce.package, "beta")
  await writeFile(path.join(root, "B.md"), "乙包初版", "utf8")
  assert.equal((await call(["deliver", "--task", name, "--key", betaProduce.dispatchKey, "--outcome", "delivered", "--summary", "乙包完成", "--paths", "B.md"])).accepted, true)
  const betaReview = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(betaReview.role, "challenger")
  const betaFinding = "新交付乙包需要补充断言"
  const result = await call(["review", "--task", name, "--key", betaReview.dispatchKey, "--recommendation", "rework", "--summary", "乙包需要返工", "--findings", JSON.stringify([
    { severity: "blocker", statement: betaFinding, disposition: "must-fix", scope: { kind: "packages", ids: ["beta"] } },
  ])])
  assert.equal(result.accepted, true, JSON.stringify(result))
  const betaRetry = (await call(["dispatch-plan", "--task", name])).waves[0]
  assert.equal(betaRetry.package, "beta")
  assert.equal(betaRetry.kind, "respond")
  for (const prompt of [betaRetry.ledger?.prompt??betaRetry.prompt,betaRetry.ledger?.promptFull??betaRetry.prompt]) {
    assert.ok(prompt.includes(betaFinding), "乙包收到自己的返工意见")
    assert.ok(!prompt.includes(alphaFinding), "乙包未被先前专家评审覆盖，不继承当次整组必修项")
  }
})

test("expert rework 后的 respond 派单内嵌裁决原因（reworkContext 不按包过滤裁决）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "erwd-t", { objective: "核验示例组合制品" })
  await call(["intent", "--task", "erwd-t", "--replace", JSON.stringify({ constraints: ["维护示例接口承诺"], exclusions: ["不追加功能承诺"] })])
  await call(["plan", "--task", "erwd-t", "--packages", PKGS])
  const d1 = await call(["dispatch-plan", "--task", "erwd-t"])
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  await writeFile(path.join(root, "S.md"), "v1", "utf8")
  await writeFile(path.join(root, "I.md"), "v1", "utf8")
  await call(["deliver", "--task", "erwd-t", "--key", kS, "--outcome", "delivered", "--summary", "s", "--paths", "S.md"])
  await call(["deliver", "--task", "erwd-t", "--key", kI, "--outcome", "delivered", "--summary", "s", "--paths", "I.md"])
  const d2 = await call(["dispatch-plan", "--task", "erwd-t"])
  await call(["review", "--task", "erwd-t", "--key", d2.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "ok"])
  const d3 = await call(["dispatch-plan", "--task", "erwd-t"])
  await call(["agent-map", "--task", "erwd-t", "--key", d3.waves[0].dispatchKey, "--agent", "fixture-expert"])
  await call(["review", "--task", "erwd-t", "--key", d3.waves[0].dispatchKey, "--summary", "v；总览交付物缺失，模块文档本身可接受；补齐缺失交付物", "--findings", '[{"severity":"risk","statement":"总览交付物缺失","disposition":"must-fix","scope":{"kind":"all-covered"}}]', "--verdict", "rework"])
  const d4 = await call(["dispatch-plan", "--task", "erwd-t"])
  assert.equal(d4.waves.length, 2, "verdict rework 无归属 → 全组 respond")
  for (const card of d4.waves) {
    assert.match(card.prompt, /意见和裁决上下文.*不是全部必须修复的清单/, "保留裁决原文，同时提醒独立核验本轮阻塞")
    assert.match(card.prompt, /Expert 裁决（rework）/, "每个包的回应派单都带裁决原因")
    assert.match(card.prompt, /总览交付物缺失/, "裁决 rationale 内嵌")
  }
  for (const wave of d4.waves) {
    const file = wave.package === "store" ? "S.md" : "I.md"
    await writeFile(path.join(root, file), "修订后的示例证据", "utf8")
    await call(["deliver", "--task", "erwd-t", "--key", wave.dispatchKey, "--outcome", "delivered", "--summary", "已核验并修订", "--paths", file])
  }
  const revised = (await call(["dispatch-plan", "--task", "erwd-t"])).waves[0]
  await call(["review", "--task", "erwd-t", "--key", revised.dispatchKey, "--recommendation", "accept", "--summary", "复审通过"])
  const expertAgain = (await call(["dispatch-plan", "--task", "erwd-t"])).waves[0]
  assert.equal(expertAgain.continuation, true)
  assert.equal(expertAgain.expectedAgentId, "fixture-expert")
  const expertInflight = (await call(["dispatch-plan", "--task", "erwd-t"])).inflight[0]
  for (const wave of [revised, expertAgain, expertInflight]) {
    for (const prompt of [wave.prompt]) {
      assert.ok(prompt.includes("当前合同目标"));for (const fact of ["维护示例接口承诺", "不追加功能承诺", ...JSON.parse(PKGS).filter(pkg=>prompt.includes(pkg.id+"（已交付）")).flatMap(pkg=>pkg.done)]) assert.equal(prompt.split(fact).length - 1, 1, "多包复审/重裁/在途两种正文保留一次基线：" + fact)
    }
  }
})

test("SPEC/E2E 仅明示指定才启用：默认不问路，指定未落实不签门，真实 run/skip 后依据图选边", async (t) => {
  for (const feature of ["spec", "e2e"]) for (const mode of ["default", "default-reversed", "run", "skip"]) await t.test(feature + " · " + mode, async () => {
    const fork = feature === "spec" ? "design-review" : "code-review"
    const destination = feature === "spec" ? "implementation" : "finish"
    const run = feature === "spec" ? "use-spec" : "run-e2e", skip = "skip-" + feature
    const wf = { terminalStages: [destination], gates: [{ gateId: "route-approval", stage: fork, requirement: "required", artifactKind: fork }], stages: [
      { id: "research", label: "调研", outputs: [], teamScene: "research" },
      { id: fork, label: "分叉前审查", outputs: [fork], teamScene: fork, route: { feature, defaultOutcome: skip, onExplicit: { run, skip } } },
      { id: feature, label: "显式路线", outputs: [], teamScene: feature },
      { id: destination, label: "默认落点", outputs: [], teamScene: destination },
    ], edges: [
      { from: "research", to: fork, outcome: "pass" },
      { from: fork, to: "research", outcome: "rework" },
      { from: fork, to: feature, outcome: run },
      { from: fork, to: destination, outcome: skip },
      { from: feature, to: destination, outcome: "pass" },
    ] }
    if (mode === "default-reversed") wf.edges.reverse()
    const policy = { ...FIX_POLICY, scenes: Object.fromEntries(wf.stages.map(s => [s.id, { core: false }])) }
    const root = await makeProject({ workflow: wf, policy }), call = autoCaller(root), name = "route-flow"
    const explicit = mode === "run" || mode === "skip"
    await openTask(root, name, { entry: null, extra: explicit ? ["--route-requests", JSON.stringify([{ stage: fork, feature, values: [mode] }])] : [] })
    const args = ["--task", name]
    const push = (...rest) => call(["dispatch-plan", ...args, ...rest])
    const answer = (card) => call(["decide", ...args, "--decision-id", card.decisionId, "--choice", "1"])
    const accept = async () => {
      const next = await push()
      assert.equal(next.waves[0].role, "challenger")
      assert.equal((await call(["review", ...args, "--key", next.waves[0].dispatchKey, "--summary", "独审通过", "--recommendation", "accept"])).accepted, true)
    }
    const owner = await push("--fixture-plan", "none")
    assert.equal(owner.stage, "research")
    assert.equal((await call(["deliver", ...args, "--key", owner.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "调研完成"])).accepted, true)
    await accept()
    const reached = await push("--fixture-plan", "R.md:" + fork)
    assert.equal(reached.stage, fork, "普通 pass 边不受可选路线影响")
    await writeFile(path.join(root, "R.md"), "当前独立审查材料", "utf8")
    assert.equal((await call(["deliver", ...args, "--key", reached.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])).accepted, true)
    await accept()
    let current = await push()
    if (explicit) {
      assert.ok(["WAIT_USER","RECOVER"].includes(current.receipt.disposition), "有生效指定但未选择，不签默认验收门")
      assert.equal(current.waves?.length??0,0)
      assert.equal((await call(["gate", ...args])).preHumanReady, false)
      const before = await loadTask(root, name, { workflow: wf, policy })
      assert.equal(before.journal.some(e => e.type === "decision-issued" && e.detail.gateId === "route-approval"), false)
      const result = await call(["route", ...args, "--route", feature, "--decision", mode, "--basis", "已核对适用范围"])
      assert.equal(result.ok, true, JSON.stringify(result))
      if (result.kind === "route-choice") assert.equal((await answer(result)).ok, true)
      current = await push()
    }
    assert.equal(cardView(current).kind, "human-gate", "正常与显式边均须真实验收，不以 route 代签")
    assert.equal((await answer(cardView(current))).ok, true)
    const next = await push("--fixture-plan", "none")
    const expected = mode === "run" ? feature : destination
    assert.equal(next.stage, expected)
    const task = await loadTask(root, name, { workflow: wf, policy })
    assert.equal(task.journal.findLast(e => e.type === "stage-advanced").detail.to, expected)
    assert.deepEqual(task.journal.filter(e => e.type === "route-recorded").map(e => e.detail.choice), explicit ? [mode] : [], "未指定不写虚构 skip 选择")
  })
})

test("D3/D4：verdict 波续派带 expectedAgentId；inflight 输出带 dispatchKey", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "d34-t", { objective: "核验示例技术约定" })
  await call(["intent", "--task", "d34-t", "--replace", JSON.stringify({ constraints: ["保持示例契约"], exclusions: ["不开发额外能力"] })])
  const d = await call(["dispatch-plan", "--task", "d34-t", "--fixture-plan", "R.md:code-review"])
  await writeFile(path.join(root, "R.md"), "x", "utf8")
  await call(["deliver", "--task", "d34-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const rv = await call(["dispatch-plan", "--task", "d34-t"])
  await call(["review", "--task", "d34-t", "--key", rv.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  // 首裁：登记 Expert 映射并给 rework 裁决 → 构造同角色二次续派（重裁）
  const ve = await call(["dispatch-plan", "--task", "d34-t"])
  await call(["agent-map", "--task", "d34-t", "--key", ve.waves[0].dispatchKey, "--agent", "agent-exp-1"])
  await call(["review", "--task", "d34-t", "--key", ve.waves[0].dispatchKey, "--summary", "v；r；a", "--findings", '[{"severity":"risk","statement":"需修订","disposition":"must-fix","scope":{"kind":"all-covered"}}]', "--verdict", "rework"])
  const k2 = (await call(["dispatch-plan", "--task", "d34-t", "--json", "--fixture-plan", "R.md:code-review"])).waves[0]
  for (const prompt of [k2.prompt]) {
    assert.match(prompt, /需修订/, "无包 Owner 必须收到只写在 Expert finding 中的必修原文")
    assert.match(prompt.split("\n").find((line) => line.includes("需修订")), /all-covered|全部已评审包|所有已评审包/, "无包必修项仍须标明范围")
  }
  await writeFile(path.join(root, "R.md"), "v2", "utf8")
  await call(["deliver", "--task", "d34-t", "--key", k2.dispatchKey, "--outcome", "delivered", "--summary", "s", "--paths", "R.md"])
  const rv2 = await call(["dispatch-plan", "--task", "d34-t"])
  await call(["review", "--task", "d34-t", "--key", rv2.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "s"])
  // 重裁（同角色二次续派）：倒序回溯解析原 Expert（台账 V3-E2E-02 Expert 重裁断链修复）
  const ve2 = (await call(["dispatch-plan", "--task", "d34-t", "--json"])).waves[0]
  assert.equal(ve2.role, "expert")
  assert.equal(ve2.continuation, true, "重裁为续派")
  assert.equal(ve2.expectedAgentId, "agent-exp-1", "verdict 波续派带 expectedAgentId（测试名与正文一致）")
  const verdictInflight = (await call(["dispatch-plan", "--task", "d34-t"])).inflight[0]
  assert.equal(verdictInflight.prompt, ve2.prompt)
  assert.equal(verdictInflight.promptFull, ve2.promptFull)
  for (const wave of [d.waves[0], rv.waves[0], ve.waves[0], k2, rv2.waves[0], ve2, verdictInflight]) {
    for (const prompt of [wave.prompt].filter(Boolean)) {
      for (const fact of ["核验示例技术约定", "保持示例契约", "不开发额外能力"]) assert.equal(prompt.split(fact).length - 1, 1, "无包首派/回应/复审/重裁各有一次当前基线：" + fact)
      assert.doesNotMatch(prompt, /^本包完成标准：|^各包完成标准（/m, "无包角色不臆造 done")
    }
  }
  await call(["review", "--task", "d34-t", "--key", ve2.dispatchKey, "--summary", "v；r；a", "--verdict", "accept"])
  // 人工门：过掉再走 e2e-skip → completed
  await call(["route", "--task", "d34-t", "--route", "e2e", "--decision", "skip", "--basis", "x"])
  const g1 = await call(["dispatch-plan", "--task", "d34-t"])
  await call(["decide", "--task", "d34-t", "--choice", "1"])
  // D4：在途卡 inflight 元素带 dispatchKey（与 waves 统一）
  const root2 = await makeProject()
  const call2 = autoCaller(root2)
  await openTask(root2, "d4-t")
  await call2(["dispatch-plan", "--task", "d4-t", "--fixture-plan", "R.md:code-review"])
  const w = await call2(["dispatch-plan", "--task", "d4-t"])
  assert.equal(w.stop, "wait-inflight")
  assert.ok(w.inflight[0].key,"inflight 元素含唯一业务 key")
})

test("D6：多包任务的评审/裁决派单内嵌包计划（未交付包不构成 rework 依据）", async () => {
  const root = await makeProject()
  const call = autoCaller(root)
  await openTask(root, "d6-t")
  await call(["plan", "--task", "d6-t", "--packages", PKGS])
  const d1 = await call(["dispatch-plan", "--task", "d6-t"])
  const kS = d1.waves.find((x) => x.package === "store").dispatchKey
  const kI = d1.waves.find((x) => x.package === "intake").dispatchKey
  await writeFile(path.join(root, "S.md"), "v1", "utf8")
  await writeFile(path.join(root, "I.md"), "v1", "utf8")
  await call(["deliver", "--task", "d6-t", "--key", kS, "--outcome", "delivered", "--summary", "s", "--paths", "S.md"])
  await call(["deliver", "--task", "d6-t", "--key", kI, "--outcome", "delivered", "--summary", "s", "--paths", "I.md"])
  const rv = await call(["dispatch-plan", "--task", "d6-t"])
  assert.match(rv.waves[0].prompt, /包计划：store（已交付）.*intake（已交付）.*overview（未交付，依赖满足后自动派发）/, "评审派单内嵌包计划事实")
  assert.match(rv.waves[0].prompt, /未交付计划不是缺交付返工依据/, "明确指引避免缺包误判")
  for (const pkg of JSON.parse(PKGS).filter(p=>p.id!=="overview")) {
    for (const done of pkg.done) assert.equal(rv.waves[0].prompt.split(done).length - 1, 1, "评审者必须收到一次包完成标准：" + pkg.id)
  }
  await call(["review", "--task", "d6-t", "--key", rv.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "已交付包符合约定"])
  const expert = (await call(["dispatch-plan", "--task", "d6-t"])).waves[0]
  assert.equal(expert.role, "expert")
  assert.match(expert.prompt, /overview（未交付，依赖满足后自动派发）/)
  assert.match(expert.prompt,/未交付计划不是缺交付返工依据/)
  for(const pkg of JSON.parse(PKGS))for(const done of pkg.done)assert.equal(expert.prompt.split(done).length-1,pkg.id==="overview"?0:1,"只列已审范围的完成标准："+pkg.id)
})
