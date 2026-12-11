// 原套件按行为拆分；公共夹具不注册测试。
import { assert, assertDelivered, assertFix, assertReviewed, bindExample, delivered, examples, finding, fixture, json, nextMember, pairPackages, path, readFile, reviewArgs, reviewFixture, rm, sha256, test, verdict, writeFile } from "../support/help-member-review.mjs"


test("六个评审例以真实角色/包/有效基线执行，核收据、幂等和选择性返工", async (t) => {
  for (const id of [...examples.keys()].filter((id) => id.startsWith("E-review-"))) {
    await t.test(id, async (caseTest) => {
      const role = examples.get(id).bind["d2-000002"].startsWith("expert") ? "expert" : "challenger"
      const f = await reviewFixture(caseTest, { role, ...(id === "E-review-rework" ? { packages: pairPackages } : {}) })
      const args = bindExample(id, f, f.reviewer)
      const receipt = await f.call(args)
      assertReviewed(receipt, f.reviewer)
      const replay = await f.call(args)
      assert.equal(replay.idempotent, true)
      assert.equal(replay.ver, receipt.ver)
      assert.equal(replay.reportRecord.taskSha,receipt.reportRecord.taskSha)
      if (["E-review-single", "E-review-rework", "E-review-expert"].includes(id)) {
        const respond = await nextMember(f, "owner")
        assert.equal(respond.kind, "respond")
        if (id === "E-review-rework") assert.equal(respond.package, "alpha")
      } else if (id === "E-review-escalate") {
        const stop = await f.advance()
        assert.equal(stop.stop, "awaiting-user", "待决类 Expert 结论不作为技术通过")
        assert.equal(stop.waves?.length ?? 0, 0)
      }
    })
  }
})

test("Expert 五种唯一技术结论按真实基线执行；旧双结论及矛盾入参同步拒绝",async t=>{
 for(const verdict of ['accept','rework','choose-option','need-more-evidence','escalate-to-user'])await t.test(verdict,async t=>{
   const f=await reviewFixture(t,{role:'expert'}),key=f.reviewer.dispatchKey,base=['review','--task',f.name??'demo-task','--key',key,'--summary','基于当前独立评审定位实际依据和建议']
   const invalid=await f.call([...base,'--verdict',verdict,'--recommendation','accept']);assert.equal(invalid.ok,false)
   const findings=verdict==='rework'?['--findings',JSON.stringify([{severity:'blocker',statement:'实际证据未完整',scope:{kind:'all-covered'},disposition:'must-fix'}])]:[]
   const accepted=await f.call([...base,'--verdict',verdict,...findings]);assert.equal(accepted.accepted,true,JSON.stringify(accepted));assert.equal(accepted.verdict,verdict)
 })
})

test("多包 scope 只允许已审有效包，点名意见的范围取 must-fix 并集而非 context", async (t) => {
  const packages = [...pairPackages, { id: "gamma", file: "docs/table,part.md", dependsOn: ["alpha", "beta"] }]
  const f = await reviewFixture(t, { packages })
  assert.deepEqual(f.owners.map((wave) => wave.package).sort(), ["alpha", "beta"], "gamma 仍只有计划、未交付")
  const prefix = reviewArgs(f, f.reviewer, "--recommendation", "rework", "--summary", "合成包范围")
  for (const ids of [["gamma"], [], ["alpha", "alpha"], ["alpha", " "]]) {
    const result = await f.call([...prefix, "--findings", json([finding({ kind: "packages", ids })])])
    assertFix(result, "review", ["review-scope"])
    assert.match(result.fix,/实际被审包/)
  }
  const scoped = [finding({ kind: "packages", ids: ["alpha"] }), finding({ kind: "packages", ids: ["beta"] }), { severity: "risk", statement: "背景建议", disposition: "context" }]
  assertReviewed(await f.call([...prefix, "--findings", json(scoped)]), f.reviewer)
  const response = await f.advance()
  assert.equal(response.stop, null, json(response))
  assert.ok(response.waves.every((wave) => wave.role === "owner" && wave.kind === "respond"))
  assert.deepEqual(response.waves.map((wave) => wave.package).sort(), ["alpha", "beta"])
})

test("Expert 必须给单一实际 verdict 和非空依据，错误范围不登记",async t=>{const f=await reviewFixture(t,{role:"expert"}),p=reviewArgs(f,f.reviewer,"--summary","本次实际核对报告");assertFix(await f.call(p),"review",["review-verdict"]);assertFix(await f.call([...p,"--verdict","rework"]),"review",["review-rework"]);assertFix(await f.call([...p,"--verdict","accept","--findings",json([finding()])]),"review",["review-accept"]);const bad=await f.call([...p,"--verdict","pass"]);assert.equal(bad.ok,false);const accepted=await f.call(bindExample("E-review-expert",f,f.reviewer));assertReviewed(accepted,f.reviewer);assert.equal(accepted.ver,1)})

test("派生计划不参与授权；字节差异与被审基线失鲜分别拒绝，获准恢复原字节后原 key 可评审", async (t) => {
  const f = await reviewFixture(t, { restorePath: "docs/a.md" })
  const args = bindExample("E-review-accept", f, f.reviewer)
  // 新协议以完整日志批次为权威；只读核对不得因派生计划损坏改变组合，也不修盘。
  const planFile = path.join(f.root, ".team-work", "tasks", f.name, "packages.json")
  const status = await f.call(["run", "--task", f.name])
  await writeFile(planFile, "无效 JSON")
  assert.deepEqual(await f.call(["run", "--task", f.name]), status)
  assert.equal(await readFile(planFile, "utf8"), "无效 JSON")
  await rm(planFile)
  await writeFile(path.join(f.root, "docs/a.md"), "已变化而未登记的字节")
  const changed = await f.call(args)
  assertFix(changed, "review", ["review-bytes"])
  assert.match(changed.fix, /tw restore/)
  assert.match(changed.fix, /tw refresh-artifacts/)
  assert.equal((await f.call(["restore", "--fixture-confirm", "--task", f.name, "--path", "docs/a.md"])).ok, true)
  const accepted = await f.call(args)
  assertReviewed(accepted, f.reviewer)
  assert.equal(accepted.ver, 1)
  // 原 Owner 合法修订形成新报告身份，即使磁盘字节相同也不能用旧评审 key 认领。
  const revised = await delivered(f, f.owner, ["docs/a.md"], "真实修订摘要")
  assert.equal(revised.ver, 2)
  const stale = await f.call(args)
  assertFix(stale, "review", ["review-baseline"])
  assert.match(stale.fix,/Lead.*新派独立评审/)
})

test("真实新续派唯一冻结正文及完整逗号清单", async (t) => {
  const f = await fixture(t)
  assert.match(f.owner.prompt,/实际写界/)
  assert.match(f.owner.prompt,/--path/)
  const receipt = await f.call(bindExample("E-deliver-comma", f, f.owner))
  assertDelivered(receipt, f.owner, ["docs/a.md", "docs/table,part.md"])
  const reviewer = await nextMember(f, "challenger")
  assertReviewed(await f.call(bindExample("E-review-single", f, reviewer)), reviewer)
  const response = await nextMember(f, "owner")
  assert.equal(response.continuation, true)
  assert.notEqual(response.dispatchKey, f.owner.dispatchKey)
  for(const text of [response.prompt]){
    assert.match(text,/完整清单/);assert.match(text,/--path/)
    for (const file of receipt.manifest) assert.ok(text.includes(file))
  }
  assert.ok(response.ledger.prompt.includes("--path"))
  assert.match(response.prompt,/--path/)
  assert.equal(response.promptDigest, sha256(response.prompt))
  assert.equal(response.ledger.promptFull,undefined)
})
