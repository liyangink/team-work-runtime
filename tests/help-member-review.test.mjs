import { cardView,decisionView,roleModel,fixtureTw,nativeFixtureCall } from "./support/v3-fixtures.mjs"
// 成员帮助与真实 CLI 接缝：按已签派单绑定例库、拒绝标签和 15 格裁决，不读取真实任务或用户规则。
import test, { after } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import { tw } from "../runtime-v3/cli.mjs"
import { loadHelpGroup } from "../runtime-v3/help/content.mjs"
import { SHARED_KEYS, HELP_TOPICS, DECISION_TOPIC_KEYS, DISPATCH_TOPIC_KEYS, DISPATCH_NOTICE_KEYS, REASON_TAGS } from "../runtime-v3/help/contract.mjs"
import { parseCommand } from "../runtime-v3/help/parse.mjs"
import { renderFailure } from "../runtime-v3/help/errors.mjs"

const home = await mkdtemp(path.join(tmpdir(), "tw-member-home-"))
const priorEnv = Object.fromEntries(["HOME", "USERPROFILE", "TW_DSH_CONFIG", "TW_CMD"].map((key) => [key, process.env[key]]))
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  TW_CMD: "tw",
  TW_DSH_CONFIG: JSON.stringify({ entryId: "team-work-dsh", profile: "fixture-profile", tiers: Object.fromEntries(
    ["junior", "senior", "expert"].map((tier) => [tier, { provider: "sample-provider", model: "sample-" + tier }])
  ) }),
})
after(async () => {
  for (const [key, value] of Object.entries(priorEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await rm(home, { recursive: true, force: true })
})

// 共享 topics 由同波另一包填写；只替代它的已冻结装配形状，成员 JSON 始终从仓库真实读取。
const topicsFixture = JSON.stringify({
  shared: Object.fromEntries(SHARED_KEYS.map((key) => [key, "共享说明夹具 " + key])),
  overview: Object.fromEntries([1, 2, 3, 4, 5].map((n) => ["H1-" + n, "导航夹具 " + n])),
  topics: Object.fromEntries(Object.keys(HELP_TOPICS).map((id) => [id, {
    notes: [], seeAlso: [],
    ...(id === "tw-dispatch" ? { sections: Object.fromEntries(DISPATCH_TOPIC_KEYS.map((key) => [key, "派发夹具 " + key])) } : {}),
    ...(id === "lead decision" ? { sections: Object.fromEntries(DECISION_TOPIC_KEYS.map((key) => [key, "决定夹具 " + key])) } : {}),
  }])),
  fixes: {},
})
function readStaticFn(file, encoding) {
  if (path.basename(file) === "topics.json") return topicsFixture
  assert.equal(path.basename(file), "member-review.json", "成员帮助不读其他资源或旧参考")
  return readFileSync(file, encoding)
}
const member = loadHelpGroup("member-review")
// 复杂业务分支的合成场景；不再要求帮助列出全部历史示例。
const examples = new Map([["E-deliver",{"id":"E-deliver","args":["deliver","--task","demo-task","--key","d1-000001","--outcome","delivered","--summary","完成方案并核对约定范围，未运行实施测试。","--path","docs/a.md","--path","docs/b.md","--pass-check","new:文案核对","--not-run-check","new:实施测试","--unresolved","[\"实施验证留后续\"]"],"bind":{"demo-task":"task.name","d1-000001":"owner.dispatchKey"},"preconditions":["当前 Owner key 有效，已授权两个存在的普通文件 docs/a.md、docs/b.md。","两文件是本包当前阶段完整清单。"]}],["E-deliver-csv",{"id":"E-deliver-csv","args":["deliver","--task","demo-task","--key","d1-000001","--outcome","delivered","--summary","完成两份已授权文档。","--path","docs/a.md","--path","docs/b.md"],"bind":{"demo-task":"task.name","d1-000001":"owner.dispatchKey"},"preconditions":["当前有效 Owner 派单已授权两个存在的普通文件 docs/a.md、docs/b.md，文件名不含逗号。","两文件是本包当前阶段完整清单。"]}],["E-deliver-comma",{"id":"E-deliver-comma","args":["deliver","--task","demo-task","--key","d1-000001","--outcome","delivered","--summary","完成方案及附表。","--path","docs/a.md","--path","docs/table,part.md"],"bind":{"demo-task":"task.name","d1-000001":"owner.dispatchKey"},"preconditions":["当前有效 Owner 派单已授权两个存在的文件 docs/a.md、docs/table,part.md，第二个文件名含字面逗号。","两文件是本包当前阶段完整清单。"]}],["E-deliver-blocked",{"id":"E-deliver-blocked","args":["deliver","--task","demo-task","--key","d1-000001","--outcome","blocked","--summary","完成定义需额外授权，已停止依赖工作并保留原制品。","--unresolved","[\"需确认是否允许新增文档\"]","--no-checks"],"bind":{"demo-task":"task.name","d1-000001":"owner.dispatchKey"},"preconditions":["Owner 派单 key 仍有效；完成定义确有额外授权争议，受影响工作已停止。","不登记路径，也不覆盖原有效制品。"]}],["E-review-accept",{"id":"E-review-accept","args":["review","--task","demo-task","--key","d2-000002","--recommendation","accept","--summary","本版方案已覆盖约定范围，所查接缝一致。"],"bind":{"demo-task":"task.name","d2-000002":"challenger.dispatchKey"},"preconditions":["实际 Challenger 派单，冻结的被审基线仍有效、文件字节一致。"]}],["E-review-rework",{"id":"E-review-rework","args":["review","--task","demo-task","--key","d2-000002","--recommendation","rework","--summary","alpha 草稿缺少验证办法，须补齐。","--findings","[{\"severity\":\"blocker\",\"statement\":\"alpha 的 docs/a.md 第3节缺验收证据定义\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"packages\",\"ids\":[\"alpha\"]}}]"],"bind":{"demo-task":"task.name","d2-000002":"challenger.dispatchKey"},"preconditions":["实际多包 Challenger 派单，此次已审 alpha、beta，二者有效报告在场且字节一致。","仅 alpha 有必须返工的缺口。"]}],["E-review-single",{"id":"E-review-single","args":["review","--task","demo-task","--key","d2-000002","--recommendation","rework","--summary","本版方案缺恢复方法。","--findings","[{\"severity\":\"blocker\",\"statement\":\"恢复章节未定义失败处理\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]"],"bind":{"demo-task":"task.name","d2-000002":"challenger.dispatchKey"},"preconditions":["实际单 Owner 任务的 Challenger 派单；被审基线有效且字节一致。"]}],["E-review-expert",{"id":"E-review-expert","args":["review","--task","demo-task","--key","d2-000002","--summary","审查可定位，但技术接缝仍须修订。 参数说明遗漏条件，导致无法恢复；按 must-fix 返工并重新复核","--findings","[{\"severity\":\"blocker\",\"statement\":\"参数说明与校验不一致\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]","--verdict","rework"],"bind":{"demo-task":"task.name","d2-000002":"expert.dispatchKey"},"preconditions":["实际 Expert 派单，冻结基线有效且字节一致；审查意见与技术裁决结论不同。"]}],["E-review-expert-accept",{"id":"E-review-expert-accept","args":["review","--task","demo-task","--key","d2-000002","--summary","接缝与已批准合同一致。 逐项核对接口和恢复路径一致；按现行门禁继续","--verdict","accept"],"bind":{"demo-task":"task.name","d2-000002":"expert.dispatchKey"},"preconditions":["实际 Expert 派单，冻结基线有效且字节一致，真实裁决是接受。"]}],["E-review-escalate",{"id":"E-review-escalate","args":["review","--task","demo-task","--key","d2-000002","--summary","新增授权存在分歧，需要用户确定。 现有记录不能证明额外范围获批；暂停依赖工作，核对用户明确授权","--verdict","need-more-evidence"],"bind":{"demo-task":"task.name","d2-000002":"expert.dispatchKey"},"preconditions":["实际 Expert 派单，冻结基线有效且字节一致，需要更多证据而非技术通过。"]}]])
const json = JSON.stringify
const sha256 = (value) => createHash("sha256").update(value).digest("hex")

async function newRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), "tw-member-help-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
const caller=projectRoot=>async args=>fixtureTw(args,{projectRoot,userRulesRoot:null,readStaticFn})

async function fixture(t, { packages, noWritable = false, managed = false, restorePath } = {}) {
  const root=await newRoot(t),name="member-fixture",call=managed?nativeFixtureCall(root,"member-help-lead"):caller(root)
  await mkdir(path.join(root, "docs"))
  for (const file of ["docs/a.md", "docs/b.md", "docs/table,part.md"]) {
    await writeFile(path.join(root, file), "合成待审文件 " + file)
  }
  // 需要恢复字节的例子由夹具 Human 在首卡明确授予该文件的恢复权，不从材料登记权推断。
  const access=[] // 实际覆盖只由本次可信预览与 Human 原话确认。
  const opened = await call(["open", "--name", name, "--entry", "code-review", "--objective", "核对示例制品", "--raw-requirement", "核验实际交付和评审", ...access])
  assert.equal(opened.ok, true, json(opened))
  if (packages) {
    const planned = await call(["plan", "--task", name, "--packages", json(packages.map(({ id, file, dependsOn = [] }) => ({ id, writable: [file + ":code-review"], done: ["核对示例制品"], dependsOn })))])
    assert.equal(planned.ok, true, json(planned))
  }
  if(!packages)assert.equal((await call(["plan","--task",name,...(noWritable?["--no-files"]:["--path","docs/"])])).ok,true)
  const firstArgs = ["dispatch-plan", "--task", name, "--json", ]
  const prepared = await call(firstArgs)
  // 模拟用户检查本夹具的真实签发卡后确认，不假定序号或构造 key。
  assert.equal(prepared.stop, "awaiting-user", json(prepared))
  const card = cardView(prepared)
  assert.equal(card.kind, "intent")
  const option = card.choices.find((item) => item.label==="确认开始")
  assert.ok(option, "确认选项必须来自实际签发卡")
  const confirmed = await call(["decide", "--task", name, "--decision-id", card.decisionId, "--choice", String(option.n)])
  assert.equal(confirmed.ok, true, json(confirmed))
  const first = await call(firstArgs)
  assert.equal(first.stop, null, json(first))
  assert.ok(first.waves.length && first.waves.every((wave) => wave.role === "owner"))
  return { root, name, call, owners: first.waves, owner: first.waves[0], advance: () => call(["dispatch-plan", "--task", name, "--json"]) }
}

function bindExample(id, f, wave) {
  const example = examples.get(id)
  assert.ok(example, "缺例库 " + id)
  const values = { "task.name": f.name, [wave.role + ".dispatchKey"]: wave.dispatchKey }
  return example.args.map((arg) => {
    if (!Object.hasOwn(example.bind ?? {}, arg)) return arg
    assert.ok(values[example.bind[arg]], id + " 未绑定实际派单：" + arg)
    return values[example.bind[arg]]
  })
}
const deliveryArgs = (f, wave, ...args) => ["deliver", "--task", f.name, "--key", wave.dispatchKey, ...args]
const reviewArgs = (f, wave, ...args) => ["review", "--task", f.name, "--key", wave.dispatchKey, ...args]
const delivered = (f, wave, paths, summary = "合成制品交付") => f.call(deliveryArgs(f, wave, "--outcome", "delivered", "--summary", summary, "--paths-json", json(paths)))
const finding = (scope = { kind: "all-covered" }) => ({ severity: "blocker", statement: "核对可定位缺口", disposition: "must-fix", scope })
const verdict = (outcome) => ({ outcome, rationale: "已核对合成制品和当前合同", confidence: "high", recommendedAction: "按实际裁决处理", risks: [] })
function assertDelivered(receipt, wave, paths) {
  assert.equal(receipt.accepted, true, json(receipt))
  assert.equal(receipt.reportId, "deliver-" + wave.dispatchKey)
  assert.ok(Number.isInteger(receipt.ver) && receipt.ver > 0)
  assert.deepEqual(receipt.manifest, [...paths].sort())
  assert.deepEqual(receipt.registered.map((entry) => entry.path), receipt.manifest)
  for(const entry of receipt.registered){assert.equal(entry.digest,undefined);assert.match(receipt.reportRecord.files.find(f=>f.path===entry.path).digest,/^[0-9a-f]{64}$/)}
}
function assertReviewed(receipt, wave) {
  assert.equal(receipt.accepted, true, json(receipt))
  assert.equal(receipt.reportId, "review-" + wave.dispatchKey)
  assert.ok(Number.isInteger(receipt.ver) && receipt.ver > 0)
  assert.equal(receipt.reviewedDigest,undefined);assert.match(receipt.reportRecord.taskSha,/^[0-9a-f]{64}$/)
}
async function nextMember(f, role) {
  const result = await f.advance()
  assert.equal(result.stop, null, json(result))
  assert.equal(result.waves.length, 1)
  assert.equal(result.waves[0].role, role, json(result.waves[0]))
  return result.waves[0]
}
const pairPackages = [ { id: "alpha", file: "docs/a.md" }, { id: "beta", file: "docs/b.md" } ]
async function reviewFixture(t, { packages, role = "challenger", restorePath } = {}) {
  const f = await fixture(t, { packages, restorePath })
  for (const wave of f.owners) {
    const paths = packages ? [packages.find((pkg) => pkg.id === wave.package).file] : ["docs/a.md"]
    assertDelivered(await delivered(f, wave, paths), wave, paths)
  }
  const challenger = await nextMember(f, "challenger")
  let reviewer = challenger
  if (role === "expert") {
    assertReviewed(await f.call(bindExample("E-review-accept", f, challenger)), challenger)
    reviewer = await nextMember(f, "expert")
  }
  return { ...f, challenger, reviewer }
}

// 从真实拒绝回执验证结构化标签能定位本包分支，而非退化成码级通用提示。
function assertFix(response, command, rules, code = "INTAKE_REJECTED") {
  assert.equal(response.ok, false, json(response))
  if(code==="USAGE"&&response.code==="INTAKE_REJECTED")assert.ok(response.issues?.some(i=>rules.includes(i.rule)),json(response));else assert.equal(response.code,code,json(response))
  assert.notEqual(response.accepted, true)
  if(code==="INTAKE_REJECTED")assert.ok(response.issues?.length)
  for (const rule of rules) {
    assert.ok(response.issues?.some((issue) => issue.rule === rule), "缺实际原因 " + rule + "：" + json(response))
    const entry=member.data.fixes[code]?.find(item=>item.when.rule===rule&&(item.when.command===undefined||item.when.command===command));assert.ok(response.fix);if(entry)assert.ok(response.fix.includes(entry.fix)||code==="USAGE",rule)
  }
}

test("成员帮助真实 parser 单 verdict 与完整清单约束，双入口只读",async t=>{
 const root=await newRoot(t),call=caller(root)
 for(const command of ['deliver','review']){const h=await call(['help',command]);assert.equal(h.complete,true);assert.deepEqual(await call([command,'--help']),h);assert.deepEqual(await call([command,'-h']),h);for(const e of h.examples)assert.equal(parseCommand(e.args).kind,'command');assert.doesNotMatch(JSON.stringify(h),/--technical|--form|--because|--confidence|--next|permissionClaims/);assert.ok(Buffer.byteLength(JSON.stringify(h))<=2600)}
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

const outcomes = ["accept", "rework", "choose-option", "need-more-evidence", "escalate-to-user"]
const matrix = {
  accept: ["通过，无 must-fix", "返工，须 scoped must-fix", "待用户", "待用户", "待用户"],
  rework: ["拒绝：矛盾", "返工，须 scoped must-fix", "待用户", "待用户", "待用户"],
  escalate: ["拒绝：矛盾", "拒绝：矛盾", "待用户", "待用户", "待用户"],
}

test("Expert 五种唯一技术结论按真实基线执行；旧双结论及矛盾入参同步拒绝",async t=>{
 for(const verdict of ['accept','rework','choose-option','need-more-evidence','escalate-to-user'])await t.test(verdict,async t=>{
   const f=await reviewFixture(t,{role:'expert'}),key=f.reviewer.dispatchKey,base=['review','--task',f.name??'demo-task','--key',key,'--summary','基于当前独立评审定位实际依据和建议']
   const invalid=await f.call([...base,'--verdict',verdict,'--recommendation','accept']);assert.equal(invalid.ok,false)
   const findings=verdict==='rework'?['--findings',JSON.stringify([{severity:'blocker',statement:'实际证据未完整',scope:{kind:'all-covered'},disposition:'must-fix'}])]:[]
   const accepted=await f.call([...base,'--verdict',verdict,...findings]);assert.equal(accepted.accepted,true,JSON.stringify(accepted));assert.equal(accepted.verdict,verdict)
 })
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
