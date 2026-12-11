// 原套件按行为拆分；公共夹具不注册测试。
import { REASON_TAGS, assert, assertDelivered, assertFix, assertReviewed, bindExample, caller, delivered, deliveryArgs, examples, finding, fixture, json, member, mkdir, newRoot, parseCommand, path, readFile, readStaticFn, readdir, renderFailure, reviewArgs, reviewFixture, test, verdict, writeFile } from "./support/help-member-review.mjs"


test("成员帮助真实 parser 单 verdict 与完整清单约束，双入口只读",async t=>{
 const root=await newRoot(t),call=caller(root)
 for(const command of ['deliver','review']){const h=await call(['help',command]);assert.equal(h.complete,true);assert.deepEqual(await call([command,'--help']),h);assert.deepEqual(await call([command,'-h']),h);for(const e of h.examples)assert.equal(parseCommand(e.args).kind,'command');assert.doesNotMatch(JSON.stringify(h),/--technical|--form|--because|--confidence|--next|permissionClaims/);assert.ok(Buffer.byteLength(JSON.stringify(h))<=2600)}
 assert.match((await call(['help','review'])).notes.join(' '),/severity:"info".*"risk".*"blocker"/)
 assert.match((await call(['help','deliver'])).notes.join(' '),/更正当前 F.*failure:"F...", result:"pass"/)
 assert.deepEqual(await readdir(root),[])
})
test("四个交付例直接通过 CLI：重复、CSV、字面逗号、blocked；收据反映全量清单和旧制品保留", async (t) => {
  const f = await fixture(t, { restorePath: "docs/table,part.md" })
  const run = (id) => f.call(bindExample(id, f, f.owner))
  const first = await run("E-deliver")
  assertDelivered(first, f.owner, ["docs/a.md", "docs/b.md"])
  assert.deepEqual(first.added,["docs/a.md","docs/b.md"])
  for(const entry of first.registered)assert.equal(entry.digest,undefined,"普通交付成功回执不泄露原摘要")
  const replay = await run("E-deliver")
  assert.equal(replay.idempotent, true)
  assert.equal(replay.ver, first.ver)
  const csv = await run("E-deliver-csv")
  assertDelivered(csv, f.owner, first.manifest)
  assert.equal(csv.ver, first.ver + 1)
  const comma = await run("E-deliver-comma")
  assertDelivered(comma, f.owner, ["docs/a.md", "docs/table,part.md"])
  assert.deepEqual(comma.added, ["docs/table,part.md"])
  assert.deepEqual(comma.removed, ["docs/b.md"])
  assert.equal(await readFile(path.join(f.root, "docs/b.md"), "utf8"), "合成待审文件 docs/b.md", "移出清单不删磁盘文件")
  const blocked = await run("E-deliver-blocked")
  assertDelivered(blocked, f.owner, [])
  assert.equal(blocked.ver, comma.ver + 1)
  assert.equal(blocked.removed, undefined, "blocked 不表示上一有效清单被移除")
  // 默认恢复仍取 blocked 之前的有效制品。再交原清单也不会报告这些路径为新增。
  const restoration = await f.call(["restore", "--fixture-confirm", "--task", f.name, "--path", "docs/table,part.md"])
  assert.equal(restoration.ok, true, json(restoration))
  const afterBlocked = await run("E-deliver-comma")
  assertDelivered(afterBlocked, f.owner, comma.manifest)
  assert.equal(afterBlocked.added, undefined)
  assert.equal(afterBlocked.removed, undefined)
})

test("获准无文件时 delivered 可省清单或传 JSON []，不是空 --paths 占位", async (t) => {
  const f = await fixture(t, { noWritable: true })
  const args = deliveryArgs(f, f.owner, "--outcome", "delivered", "--summary", "获准无文件的说明")
  const first = await f.call(args)
  assertDelivered(first, f.owner, [])
  const replay = await f.call([...args, "--paths-json", "[]"])
  assert.equal(replay.idempotent, true)
  assert.equal(replay.ver, first.ver)
})
test("交付语法拒绝直达正确清单与 JSON fix，不回显长原文", async (t) => {
  const f = await fixture(t)
  const prefix = deliveryArgs(f, f.owner, "--outcome", "delivered", "--summary", "提交完整清单")
  for (const [args, rule] of [
    [["--paths"], "missing-value"],
    [["--paths", "docs/a.md", "docs/b.md"], "positional-token"],
    [["--paths", "docs/a.md", "--paths-json", '["docs/a.md"]'], "paths-mode"],
    [["--paths-json", '{"file":"docs/a.md"}'], "json-shape"],
    [["--paths-json", '["docs/a.md",1]'], "json-shape"],
    [["--paths-json", "null"], "json-shape"],
  ]) {
    const rejected = await f.call([...prefix, ...args])
    assertFix(rejected, "deliver", [rule], "USAGE")
    assert.match(rejected.fix,/--path/)
  }
  const canary = "合成原文不可整段回显".repeat(300)
  const badJson = await f.call([...prefix, "--checks", '[{"name":"' + canary])
  assertFix(badJson, "deliver", ["json-syntax"], "USAGE")
  assert.equal(badJson.issues[0].flag, "--checks")
  assert.doesNotMatch(json(badJson), /合成原文不可整段回显/)
  const corrected = await f.call(bindExample("E-deliver-comma", f, f.owner))
  assertDelivered(corrected, f.owner, ["docs/a.md", "docs/table,part.md"])
  assert.equal(corrected.ver, 1, "错参未登记报告")
})

test("交付聚合拒绝可定位形状、重复、可写范围、空清单和文件错误，按原 key 修正可登记", async (t) => {
  const f = await fixture(t)
  const invalid = await f.call(deliveryArgs(f, f.owner, "--outcome", "blocked", "--summary", " ", "--paths-json", '["docs/a.md","./docs/a.md","other.md"]', "--checks", '[{"name":"","result":"incorrect","extra":true}]', "--unresolved", '[""]'))
  assertFix(invalid, "deliver", ["delivery-shape", "delivery-paths", "delivery-scope"])
  assert.ok(invalid.issues.length>=6)
  assert.match(invalid.fix,/--path/)
  assert.match(invalid.fix, /blocked.*空清单/)
  assert.match(invalid.fix,/授权争议|blocked/)
  const empty = await f.call(deliveryArgs(f, f.owner, "--outcome", "delivered", "--summary", "漏清单"))
  assertFix(empty, "deliver", ["delivery-paths"])
  const malformedOutcome = await f.call(deliveryArgs(f, f.owner, "--outcome", "unknown", "--summary", "未知结果", "--paths", "docs/a.md"))
  assertFix(malformedOutcome, "deliver", ["delivery-shape"])
  const missing = await delivered(f, f.owner, ["docs/missing.md"])
  assertFix(missing, "deliver", ["delivery-file"])
  assert.match(missing.fix,/实际普通文件/)
  assert.match(missing.fix,/不存在|越界/)
  await mkdir(path.join(f.root, "docs/sub"))
  const directory = await delivered(f, f.owner, ["docs/sub"])
  assert.equal(directory.code, "ARTIFACT_NOT_FILE")
  assert.ok(directory.fix)
  await writeFile(path.join(f.root, "docs/missing.md"), "合法修正的文件")
  const corrected = await delivered(f, f.owner, ["docs/missing.md"])
  assertDelivered(corrected, f.owner, ["docs/missing.md"])
  assert.equal(corrected.ver, 1)
})

test("未知或错角色 key、作废和未启动结清分别给合法出口，不把旧 key 当可重试", async (t) => {
  const f = await fixture(t)
  const wrongReview = await f.call(reviewArgs(f, f.owner, "--recommendation", "accept", "--summary", "错角色"))
  assertFix(wrongReview, "review", ["dispatch-key"])
  const unknownDelivery = await f.call(deliveryArgs(f, { dispatchKey: "d9-000001" }, "--outcome", "blocked", "--summary", "未知 key"))
  assertFix(unknownDelivery, "deliver", ["dispatch-key"])
  const retired = await f.call(["retire", "--fixture-retire", "--task", f.name, "--wave", f.owner.waveId, "--reason", "合成波次作废"])
  assert.equal(retired.ok, true, json(retired))
  const late = await f.call(deliveryArgs(f, f.owner, "--outcome", "blocked", "--summary", "迟到报告"))
  assertFix(late, "deliver", ["dispatch-retired"])
  assert.match(late.fix,/Lead.*停写|作废/)

  // 仅隔离夹具模拟绑定层创建前预检未启动，覆盖真实结清拒绝；不是手工回收真实成员。
  const g = await fixture(t, { managed: true })
  const aborted = await g.call(["dispatch-abort", "--task", g.name, "--key", g.owner.dispatchKey, "--code", "TW_SUB_MODEL_INVALID", "--reason", "合成未启动预检"])
  assert.equal(aborted.aborted, true, json(aborted))
  const rejected = await g.call(deliveryArgs(g, g.owner, "--outcome", "blocked", "--summary", "结清旧 key"))
  assert.equal(rejected.code,"AUTH_ACTOR_INVALID");assert.equal(rejected.receipt.effect,"not-applied");assert.ok(rejected.issues.some(i=>i.rule==="dispatch-key"),"无真实未启动会话不伪造迟到活动")
})

test("Challenger 形状、缺 scope、缺返工意见、纯接受带 must-fix 和 verdict 误传各有精细 fix", async (t) => {
  const f = await reviewFixture(t)
  const prefix = (recommendation, summary = "合成意见") => reviewArgs(f, f.reviewer, "--recommendation", recommendation, "--summary", summary)
  const invalid = await f.call([...prefix("rework", " "), "--findings", json([{ severity: "risk", statement: "缺范围", disposition: "must-fix", package: "alpha" }]), "--verdict", "{}"])
  assertFix(invalid, "review", ["review-shape", "review-scope", "review-verdict", "review-rework"])
  assert.ok(invalid.issues.length >= 4)
  assert.match(invalid.fix,/Challenger.*recommendation/)
  const wrongDelivery = await f.call(deliveryArgs(f, f.reviewer, "--outcome", "blocked", "--summary", "错角色"))
  assertFix(wrongDelivery, "deliver", ["dispatch-key"])
  const noMustFix = await f.call(prefix("rework"))
  assertFix(noMustFix, "review", ["review-rework"])
  const falseAccept = await f.call([...prefix("accept"), "--findings", json([finding()])])
  assertFix(falseAccept, "review", ["review-accept"])
  for (const scope of [{ kind: "all-covered", ids: ["alpha"] }, { kind: "packages", ids: ["alpha"] }]) {
    assertFix(await f.call([...prefix("rework"), "--findings", json([finding(scope)])]), "review", ["review-scope"])
  }
  const canary = "合成评审正文不可回显".repeat(300)
  const malformed = await f.call([...prefix("accept"), "--findings", '[{"statement":"' + canary])
  assertFix(malformed, "review", ["json-syntax"], "USAGE")
  assert.equal(malformed.issues[0].flag, "--findings")
  assert.doesNotMatch(json(malformed), /合成评审正文不可回显/)
  const context = [{ severity: "risk", statement: "非阻塞建议", disposition: "context" }, { severity: "info", statement: "背景事实" }]
  assertFix(await f.call([...prefix("accept"), "--findings", json([{ ...context[0], scope: { kind: "all-covered", ids: [] } }])]), "review", ["review-scope"])
  const accepted = await f.call([...prefix("accept"), "--findings", json(context)])
  assertReviewed(accepted, f.reviewer)
  assert.equal(accepted.ver, 1)
  const escalated = await f.call(prefix("escalate"))
  assertReviewed(escalated, f.reviewer)
  assert.equal(escalated.ver, 2)
  assert.equal((await f.advance()).stop, "awaiting-user", "Challenger 升级不是通过或自动返工")
})

test("全部成员结构化 INTAKE_REJECTED 标签有唯一精细 fix，合成聚合不依赖错误自然语言", () => {
  const expected = {
    deliver: ["dispatch-key", "dispatch-retired", "dispatch-aborted", "delivery-shape", "delivery-paths", "delivery-scope", "delivery-file"],
    review: ["dispatch-key", "dispatch-retired", "dispatch-aborted", "review-shape", "review-scope", "review-rework", "review-accept", "review-verdict", "review-baseline", "review-bytes", "review-plan"],
  }
  assert.deepEqual(member.data.fixes.INTAKE_REJECTED.map(e=>e.when.rule).sort(),[...new Set(Object.values(expected).flat())].sort())
  for (const [command, rules] of Object.entries(expected)) {
    assert.ok(rules.every((rule) => REASON_TAGS.includes(rule)))
    const reasons = rules.map((_, i) => "字面理由 " + i)
    const issues = rules.map((rule) => ({ rule }))
    const rendered = renderFailure({ command, code: "INTAKE_REJECTED", message: "与原因标签无关的字面文字", reasons, issues }, { readStaticFn })
    assertFix(rendered, command, rules)
    assert.deepEqual(rendered.reasons, reasons)
    assert.deepEqual(rendered.issues, issues)
    assert.doesNotMatch(rendered.fix, /^按本次 reasons 与结构化问题/)
  }
})

test("成员帮助所有实际短例使用真实 parser",()=>{for(const [cmd,d] of Object.entries(member.data.commands))for(const e of d.examples){const parsed=parseCommand(e.args);assert.equal(parsed.kind,"command");assert.equal(parsed.command,cmd);assert.ok(parsed.values.summary);if(cmd==="review")assert.ok(parsed.values.recommendation||parsed.values.verdict)}})
