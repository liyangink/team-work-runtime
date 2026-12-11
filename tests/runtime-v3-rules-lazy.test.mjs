// 原套件按行为拆分；公共夹具不注册测试。
import { FLOW_POLICY, FLOW_WORKFLOW, IMPL_POLICY, IMPL_WORKFLOW, assert, autoCaller, cardView, corruptLeadRule, corruptMemberRule, createClarityGuidanceReader, makeProject, mock, openTask, path, readFile, resolveLeadRules, test, writeFile } from "./support/runtime-v3-rules-lazy.mjs"


test("run 路径惰性化：非派发路径零成员规则 I/O，派发与在途重建恰好一次", async () => {
  const projectRoot = await makeProject({ workflow: FLOW_WORKFLOW, policy: FLOW_POLICY })
  await corruptMemberRule(projectRoot)
  const call = autoCaller(projectRoot)
  // workflow 模式：不传 entry（入口 research），跑完整 research → implementation → finish
  await openTask(projectRoot, "lazy-t", { objective: "实现模块 X", entry: null })

  const warns = []
  mock.method(console, "warn", (...args) => warns.push(args.join(" ")))
  const io = () => warns.length

  // ① 任务不存在：存在性检查前置路径，零成员规则 I/O
  const ghost = await call(["run", "--task", "ghost-t"])
  assert.equal(ghost.ok, false)
  assert.equal(io(), 0, "任务不存在路径零成员规则 I/O")

  // ② 真正派发（owner）：恰好 1 次；规则正文照常随卡到达（基线层完整）
  const d = await call(["dispatch-plan", "--task", "lazy-t", "--fixture-plan", "none"])
  assert.equal(d.stop, null)
  assert.equal(d.waves.length, 1)
  assert.equal(io(), 1, "派发路径恰好 1 次成员规则 I/O")
  assert.match(d.waves[0].prompt, /不盲目接受派单提供的信息/, "成员规则（包内基线）注入派单")

  // ③ 在途补发重建（已派发未交付再 dispatch-plan → wait-inflight stop 卡内嵌重建文本）：恰好 1 次
  const inflight = await call(["dispatch-plan", "--task", "lazy-t"])
  assert.equal(inflight.stop, "wait-inflight")
  assert.equal(io(),1,"冻结在途工作单不重读成员规则")
  assert.match(inflight.inflight[0].prompt, /不盲目接受派单提供的信息/, "在途重建文本注入规则")

  // ④ 交付后 challenger 派发：恰好 1 次
  await call(["deliver", "--task", "lazy-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "完成"])
  const c = await call(["dispatch-plan", "--task", "lazy-t"])
  assert.equal(c.waves[0].role, "challenger")
  assert.equal(io(),2,"评审派发读取一次真实新成员规则")

  // ⑤ 评审 accept 后 advance 转移（research → implementation）：转移本身零成员规则 I/O，落点派发付 1 次
  await call(["review", "--task", "lazy-t", "--key", c.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "通过"])
  const adv = await call(["dispatch-plan", "--task", "lazy-t", "--fixture-plan", "src.mjs:source"])
  assert.equal(adv.stop, null)
  assert.equal(adv.stage, "implementation")
  assert.equal(adv.waves[0].role, "owner")
  assert.equal(io(),3,"advance 转移零成员规则 I/O，落点派发恰好一次")

  // ⑥ implementation 阶段交付后 challenger 派发：恰好 1 次
  await writeFile(path.join(projectRoot, "src.mjs"), "export const x = 1", "utf8")
  await call(["deliver", "--task", "lazy-t", "--key", adv.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", "src.mjs"])
  const c2 = await call(["dispatch-plan", "--task", "lazy-t"])
  assert.equal(c2.waves[0].role, "challenger")
  assert.equal(io(),4,"implementation 阶段评审派发一次成员规则 I/O")
  await call(["review", "--task", "lazy-t", "--key", c2.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "通过"])
  const adv2 = await call(["dispatch-plan", "--task", "lazy-t", "--fixture-plan", "none"])
  assert.equal(adv2.stop, null)
  assert.equal(adv2.stage, "finish")
  assert.equal(adv2.waves[0].role, "owner")
  assert.equal(io(),5,"finish 阶段落点派发恰好一次成员规则 I/O")

  // ⑦ finish 阶段收尾链：deliver → challenger 派发 → accept → 终态
  await call(["deliver", "--task", "lazy-t", "--key", adv2.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "收尾"])
  const c3 = await call(["dispatch-plan", "--task", "lazy-t"])
  assert.equal(c3.waves[0].role, "challenger")
  assert.equal(io(),6,"finish 阶段评审派发恰好一次成员规则 I/O")
  await call(["review", "--task", "lazy-t", "--key", c3.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "通过"])
  const done = await call(["dispatch-plan", "--task", "lazy-t"])
  assert.equal(done.stop, "completed")
  assert.equal(cardView(done).status, "completed")
  assert.equal(io(),6,'终态完成卡零成员规则 I/O')

  // ⑧ 幂等完成卡（run 只读幂等返回同一完成卡）：零成员规则 I/O
  const again = await call(["run", "--task", "lazy-t"])
  assert.equal(again.status, "completed")
  assert.equal(again.next,undefined);assert.equal(again.receipt.disposition,"STOP")
  assert.equal(io(),6,"幂等完成卡零成员规则 I/O")
})

test("Lead 短段惰性接缝：未选不读，只读指定时点；人工审阅短段独立于公共段", async (t) => {
  const projectRoot = await makeProject({ workflow: IMPL_WORKFLOW, policy: IMPL_POLICY })
  for (const kind of ["dispatch", "progress", "decision"]) await corruptLeadRule(projectRoot, kind)
  const warnings = []
  t.mock.method(console, "warn", (...args) => warnings.push(args.join(" ")))
  const counts = () => ["dispatch", "progress", "decision"].map((kind) => warnings.filter((line) => line.includes("lead/" + kind + "/")).length)
  const reads = []
  const clarity = createClarityGuidanceReader({ read(file, encoding) { reads.push(path.basename(file)); return readFile(file, encoding) } })
  assert.deepEqual(counts(), [0, 0, 0])
  assert.deepEqual(reads, [], "仅创建同源读取器不读资源")
  for (const [kind, seen] of [["dispatch", [1, 0, 0]], ["progress", [1, 1, 0]], ["decision", [1, 1, 1]]]) {
    const rules = await resolveLeadRules({ kind, projectRoot, userRulesRoot: null })
    assert.ok(rules.length, "项目规则读取损坏不影响包内基线")
    assert.deepEqual(counts(), seen)
    assert.deepEqual(reads, [], "按时点选 Lead 规则不会隐式加载任何 clarity")
  }
  const [first, second] = await Promise.all([clarity({ shortReview: true }), clarity({ shortReview: true })])
  assert.equal(first, second)
  assert.match(first, /审阅短节选/)
  assert.doesNotMatch(first, /公共必读|审阅必读/)
  assert.deepEqual(reads, ["review-rules.md"], "只读取一次同源审阅资源，不读公共段")
})
