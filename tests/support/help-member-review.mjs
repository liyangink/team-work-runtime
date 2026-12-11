import { cardView,decisionView,roleModel,fixtureTw,nativeFixtureCall } from "./v3-fixtures.mjs"
// 成员帮助与真实 CLI 接缝：按已签派单绑定例库、拒绝标签和 15 格裁决，不读取真实任务或用户规则。
import test, { after } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import { tw } from "../../runtime-v3/cli.mjs"
import { loadHelpGroup } from "../../runtime-v3/help/content.mjs"
import { SHARED_KEYS, HELP_TOPICS, DECISION_TOPIC_KEYS, DISPATCH_TOPIC_KEYS, DISPATCH_NOTICE_KEYS, REASON_TAGS } from "../../runtime-v3/help/contract.mjs"
import { parseCommand } from "../../runtime-v3/help/parse.mjs"
import { renderFailure } from "../../runtime-v3/help/errors.mjs"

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

const outcomes = ["accept", "rework", "choose-option", "need-more-evidence", "escalate-to-user"]
const matrix = {
  accept: ["通过，无 must-fix", "返工，须 scoped must-fix", "待用户", "待用户", "待用户"],
  rework: ["拒绝：矛盾", "返工，须 scoped must-fix", "待用户", "待用户", "待用户"],
  escalate: ["拒绝：矛盾", "拒绝：矛盾", "待用户", "待用户", "待用户"],
}

export { DECISION_TOPIC_KEYS, DISPATCH_NOTICE_KEYS, DISPATCH_TOPIC_KEYS, HELP_TOPICS, REASON_TAGS, SHARED_KEYS, after, assert, assertDelivered, assertFix, assertReviewed, bindExample, caller, cardView, createHash, decisionView, delivered, deliveryArgs, examples, finding, fixture, fixtureTw, home, json, loadHelpGroup, matrix, member, mkdir, mkdtemp, nativeFixtureCall, newRoot, nextMember, outcomes, pairPackages, parseCommand, path, priorEnv, readFile, readFileSync, readStaticFn, readdir, renderFailure, reviewArgs, reviewFixture, rm, roleModel, sha256, test, tmpdir, topicsFixture, tw, verdict, writeFile }
