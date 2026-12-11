// 原套件按行为拆分；公共夹具不注册测试。
import { artifactFingerprints, artifactsFingerprint, assert, assertNotReady, cardView, fixture, path, policy, resolveExpertRequired, scenePolicy, test, wave, workflow, writablePathsOverlap } from "./support/runtime-v3-core.mjs"


test("技术裁决四态：策略原值、任务默认、阶段显式覆盖及回策略优先级同源", () => {
  for (const policyCore of [false, true]) {
    const stageDef = { id: "custom-stage", teamScene: "custom-scene" }
    const p = { ...policy, scenes: { "custom-scene": { core: policyCore } } }
    const variants = [
      [undefined, policyCore],
      [{ default: "require" }, true],
      [{ default: "skip" }, false],
      [{ default: "require", stages: { "custom-stage": "skip" } }, false],
      [{ default: "skip", stages: { "custom-stage": "require" } }, true],
      [{ default: policyCore ? "skip" : "require", stages: { "custom-stage": "policy" } }, policyCore],
      [{ default: "skip", stages: { "other-stage": "require" } }, false],
      [{ stages: { "custom-stage": "require" } }, true],
      [{ stages: { "custom-stage": "skip" } }, false],
    ]
    for (const [expertReview, required] of variants) {
      const context = { stageDef, stageId: stageDef.id, intent: expertReview ? { expertReview } : {} }
      assert.equal(resolveExpertRequired({ policy: p, ...context }), required)
      const sp = scenePolicy(p, stageDef.teamScene, context)
      assert.equal(sp.policyCore, policyCore)
      assert.equal(sp.core, required)
    }
  }
})

for (const required of [false, true]) {
  test("门禁只免裁决：Challenger 和人工批准仍必需（" + (required ? "require" : "skip") + "）", async t => {
    const f = await fixture(t, "gate-contract", { expertReview: required ? "require" : "skip", graph: workflow, teamPolicy: policy })
    const owner = await wave(f, "owner", "--fixture-plan", "R.md:code-review")
    // 直接从 code-review 介入，不把历史阶段产物当成此阶段必交项。
    const initial = await f.gate()
    assertNotReady(initial)
    const missing = initial.blockers.filter(b => b.requirement.includes("尚未登记")).map(b => b.requirement)
    assert.deepEqual(missing, ["阶段产出物 code-review 尚未登记"])
    await f.deliver(owner, "R.md", "合成材料")
    const early = await f.gate()
    assertNotReady(early)
    assert.ok(early.blockers.some(b => /非作者评审未接受/.test(b.requirement)))
    await f.review(await wave(f, "challenger"))
    let reviewed = await f.gate()
    assert.equal(reviewed.blockers.some(b => /Expert.*裁决/.test(b.requirement)), required)
    if (required) {
      assertNotReady(reviewed)
      await f.review(await wave(f, "expert"))
      reviewed = await f.gate()
    }
    assert.equal(reviewed.preHumanReady, true)
    assert.equal(reviewed.passed, false)
    assert.ok(reviewed.blockers.some(b => b.awaitingUser && b.humanSeal))
    assert.equal(reviewed.seal, null, "技术意见不能代签")
    const pending = await f.advance()
    assert.equal(pending.stop, "awaiting-user")
    assert.equal(cardView(pending).kind, "human-gate")
    assert.deepEqual(pending.waves, [])
    assert.equal((await f.choose(cardView(pending))).ok, true)
    assert.equal((await f.gate()).seal.signedBy.role, "Human")
    assert.equal((await f.gate()).passed, true)
    const done = await f.advance()
    assert.equal(done.stop, "completed")
    const committed = (await f.state()).journal.length
    assert.equal((await f.run()).status, "completed")
    assert.equal((await f.advance()).stop, "completed")
    assert.equal((await f.state()).journal.length, committed, "E2E-14：完成回显不产生第二次完成事实")
  })
}

for (const setting of ["skip", "require"]) {
  test("首轮 Challenger 建议升级沿用户出口，不冒充接受（" + setting + "）", async t => {
    const f = await fixture(t, "escalate-review", { expertReview: setting })
    await f.deliver(await wave(f, "owner", "--fixture-plan", "R.md:code-review"), "R.md", "合成材料")
    await f.review(await wave(f, "challenger"), { recommendation: "escalate" })
    assertNotReady(await f.gate())
    const result = await f.advance()
    assert.equal(result.stop, "awaiting-user")
    assert.deepEqual(result.waves, [])
    assert.match(cardView(result).question, /challenger|挑战者|评审/)
  })
}

test("可写重叠判定：同名文件/目录与祖先路径组件均重叠，兄弟前缀不重叠", () => {
  // 同一路径只一个 inode：docs 与 docs/、docs 与 docs/x 都判重叠（文件系统同名互斥）
  assert.equal(writablePathsOverlap("docs", "docs/"), true, "文件条目与同名目录条目重叠（同一路径）")
  assert.equal(writablePathsOverlap("docs", "docs/x.md"), true, "文件条目与其下路径重叠（祖先组件）")
  assert.equal(writablePathsOverlap("docs/", "docs/x.md"), true, "目录条目与其下路径重叠")
  assert.equal(writablePathsOverlap("docs", "docs"), true, "相同路径重叠")
  // 兄弟前缀（字符串前缀相同但路径组件不同）不重叠
  assert.equal(writablePathsOverlap("docs/", "docs-x/"), false, "兄弟目录不重叠")
  assert.equal(writablePathsOverlap("docs/", "docs-x/a.md"), false, "目录与兄弟目录下文件不重叠")
  assert.equal(writablePathsOverlap("docs", "other"), false, "不相关路径不重叠")
})

test("artifactFingerprints：目录条目（尾斜杠）归属其下制品，精确条目不扩张", () => {
  const items = [
    { path: "review/findings-a.md", digest: "da" },
    { path: "review/findings-b.md", digest: "db" },
    { path: "review-x/c.md", digest: "dc" },
    { path: "overview.md", digest: "dd" },
  ]
  const pkgs = [
    { id: "a", writable: ["review/:code-review"], done: ["d"], dependsOn: [] },
    { id: "b", writable: ["overview.md:doc"], done: ["d"], dependsOn: [] },
  ]
  const fps = artifactFingerprints(items, pkgs)
  // 包 a：目录条目归属 review/ 下两个制品（含指纹实体，非空集 digest）
  assert.equal(fps.a, artifactsFingerprint(items.filter((i) => i.path.startsWith("review/"))), "目录条目下制品归入包指纹（F5/F6 双指纹与僵局检测不漏检）")
  assert.notEqual(fps.a, artifactsFingerprint([]), "目录条目不得把包指纹算成空集")
  // 兄弟目录 review-x 不归包 a（前缀以路径组件为界）
  const withSibling = artifactFingerprints([...items, { path: "review-x/extra.md", digest: "dx" }], pkgs)
  assert.equal(withSibling.a, fps.a, "兄弟前缀（review-x）不归入目录条目")
  // 精确条目只归自身
  assert.equal(fps.b, artifactsFingerprint([items[3]]), "精确条目只归属自身路径")
})
