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
import { renderMemberActionHint } from "../runtime-v3/help/member-hints.mjs"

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
const examples = new Map(Object.values(member.data?.commands ?? {}).flatMap((command) => command.examples.map((example) => [example.id, example])))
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
  const access = restorePath ? ["--access", json({ presets: [{ name: "stage-work" }, { name: "stage-progress" }], items: [{ holder: "Lead", verb: "restore", path: restorePath, kind: "code-review", mode: "current", uses: 1 }] })] : []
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
  for (const entry of receipt.registered) assert.match(entry.digest, /^[0-9a-f]{64}$/)
}
function assertReviewed(receipt, wave) {
  assert.equal(receipt.accepted, true, json(receipt))
  assert.equal(receipt.reportId, "review-" + wave.dispatchKey)
  assert.ok(Number.isInteger(receipt.ver) && receipt.ver > 0)
  assert.match(receipt.reviewedDigest, /^[0-9a-f]{64}$/)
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
    const entry = member.data.fixes[code].find((item) => item.when.rule === rule && (item.when.command === undefined || item.when.command === command))
    assert.ok(entry, "缺精细 fix 文案 " + command + "/" + rule)
    assert.ok(response.fix.includes(entry.fix), "未选中精细 fix " + command + "/" + rule + "：" + response.fix)
  }
}

test("deliver/review 两种帮助入口读取真实成员数据，参数、嵌套形状、收据和例库齐备", async (t) => {
  assert.equal(member.complete, true, json(member.diagnostics))
  assert.deepEqual(member.diagnostics, [])
  assert.deepEqual(Object.keys(member.data.commands).sort(), ["deliver", "review"])
  assert.deepEqual(Object.keys(member.data.dispatchNotices).sort(), [...DISPATCH_NOTICE_KEYS].sort())
  const root = await newRoot(t), call = caller(root)
  const flags = {
    deliver: ["--task","--key","--outcome","--summary","--path","--pass-check","--fail-check","--not-run-check","--no-checks","--paths","--paths-json","--checks","--check-scope-evidence","--unresolved"],
    review: ["--task","--key","--recommendation","--summary","--technical","--form","--because","--confidence","--next","--risk","--findings","--check-scope-evidence","--verdict"],
  }
  for (const command of Object.keys(flags)) {
    const help = await call(["help", command])
    assert.equal(help.complete, true, json(help.diagnostics))
    assert.equal(help.command, command)
    assert.deepEqual(await call([command, "--help"]), help)
    assert.deepEqual(await call([command, "-h"]), help)
    assert.deepEqual(help.parameters.map((p) => p.flag), flags[command])
    assert.deepEqual(help.parameters.filter((p) => p.required).map((p) => p.flag), flags[command].slice(0, command==="deliver"?4:2))
    assert.ok(help.parameters.every((p) => p.description.trim()))
    assert.match(help.parameters.find((p) => p.flag === "--task").description, /P-task/)
    assert.match(help.parameters.find((p) => p.flag === "--key").description, /P-key/)
    const scopeEvidence = help.parameters.find(p => p.flag === "--check-scope-evidence").description
    assert.match(scopeEvidence,/派单.*项号.*item:1.*basis.*not-applicable/)
    assert.match(scopeEvidence,/Owner.*not-run/, "义务调整不把不适用冒作通过")
    assert.deepEqual(help.examples, member.data.commands[command].examples)
    for (const example of help.examples) {
      assert.ok(example.args.every((arg) => typeof arg === "string"))
      assert.equal(parseCommand(example.args).kind, "command", example.id)
      assert.ok(example.preconditions.length && example.bind["demo-task"] === "task.name")
    }
    for (const field of ["accepted:true", "reportId", "ver", "idempotent:true"]) assert.ok(help.notes.join("\n").includes(field), command + " 缺凭证 " + field)
    if (command === "deliver") {
      assert.equal(help.parameters.find((p) => p.flag === "--paths").repeatable, true)
      assert.deepEqual(help.parameters.find((p) => p.flag === "--paths-json").forbiddenWith, ["paths"])
      assert.deepEqual(help.parameters.find((p) => p.flag === "--outcome").enum, ["delivered", "blocked"])
      for (const field of ["registered", "added/removed"]) assert.ok(help.notes.join("\n").includes(field))
      assert.match(help.branchNotes.join("\n"), /blocked 必须空清单，不替换上一有效清单/)
      assert.match(help.branchNotes.join("\n"), /publishMaterial.*移出权限.*recordRecheck.*不改产品文件.*paths 省略\/\[\].*冻结材料.*不更新基线/,
        "帮助区分完整材料发布和不换版的纯复验")
    } else {
      assert.deepEqual(help.parameters.find((p) => p.flag === "--recommendation").enum, ["accept", "rework", "escalate"])
      assert.match(help.notes.join("\n"), /reviewedDigest/)
      assert.match(help.branchNotes.join("\n"),/scope/)
    }
  }
  assert.deepEqual([...examples.keys()], ["E-deliver", "E-deliver-csv", "E-deliver-comma", "E-deliver-blocked", "E-review-accept", "E-review-rework", "E-review-single", "E-review-expert", "E-review-expert-accept", "E-review-escalate"])
  assert.deepEqual(await readdir(root), [], "帮助不初始化任务目录")
})

test("四个交付例直接通过 CLI：重复、CSV、字面逗号、blocked；收据反映全量清单和旧制品保留", async (t) => {
  const f = await fixture(t, { restorePath: "docs/table,part.md" })
  const run = (id) => f.call(bindExample(id, f, f.owner))
  const first = await run("E-deliver")
  assertDelivered(first, f.owner, ["docs/a.md", "docs/b.md"])
  assert.deepEqual(first.added, ["docs/a.md", "docs/b.md"])
  for (const entry of first.registered) assert.equal(entry.digest, sha256(await readFile(path.join(f.root, entry.path))))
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
      assert.equal(replay.reviewedDigest, receipt.reviewedDigest)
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

test("Expert 帮助矩阵逐格与真实 CLI 一致：一通过、二返工、九待决、三矛盾", async (t) => {
  const notes = member.data.commands.review.branchNotes
  const help=await tw(["help","review"]);assert.equal(Object.values(help.expertForms).flat().length,12)
  for (const [recommendation, cells] of Object.entries(matrix)) {
    assert.deepEqual(outcomes.map(o=>help.expertForms[o].includes(({accept:"ready",rework:"revise",escalate:"refer"})[recommendation])),cells.map(c=>c!=="拒绝：矛盾"))
    for (const [index, outcome] of outcomes.entries()) {
      await t.test(recommendation + "×" + outcome, async (cell) => {
        const f = await reviewFixture(cell, { role: "expert" })
        const v=verdict(outcome);const args=reviewArgs(f,f.reviewer,"--technical",outcome,"--form",({accept:"ready",rework:"revise",escalate:"refer"})[recommendation],"--because",v.rationale,"--confidence",v.confidence,"--next",v.recommendedAction,
          ...(outcome === "rework" ? ["--findings", json([finding()])] : []))
        const result = await f.call(args)
        const expected = cells[index]
        if (expected === "拒绝：矛盾") {
          assertFix(result, "review", ["review-combination"])
          assert.match(result.fix,/technical|技术/)
          assert.match(result.fix,/真实|实际|结论/)
        } else {
          assertReviewed(result, f.reviewer)
          assert.equal(result.ver, 1)
          if (expected === "待用户") {
            const stop = await f.advance()
            assert.equal(stop.stop, "awaiting-user", json(stop))
            assert.equal(stop.waves?.length ?? 0, 0)
          } else if (expected.startsWith("返工")) {
            assert.equal((await nextMember(f, "owner")).kind, "respond")
          }
        }
      })
    }
  }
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
  assert.match(invalid.fix,/每个路径一个值/)
  assert.match(invalid.fix, /blocked.*空清单/)
  assert.match(invalid.fix, /不.*造设施|勿先改范围外/)
  const empty = await f.call(deliveryArgs(f, f.owner, "--outcome", "delivered", "--summary", "漏清单"))
  assertFix(empty, "deliver", ["delivery-paths"])
  const malformedOutcome = await f.call(deliveryArgs(f, f.owner, "--outcome", "unknown", "--summary", "未知结果", "--paths", "docs/a.md"))
  assertFix(malformedOutcome, "deliver", ["delivery-shape"])
  const missing = await delivered(f, f.owner, ["docs/missing.md"])
  assertFix(missing, "deliver", ["delivery-file"])
  assert.match(missing.fix, /读中变化.*文件稳定/)
  assert.match(missing.fix, /非普通文件/)
  await mkdir(path.join(f.root, "docs/sub"))
  const directory = await delivered(f, f.owner, ["docs/sub"])
  assert.equal(directory.code, "ARTIFACT_NOT_FILE")
  assert.match(directory.fix, /不能登记目录/)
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
  assert.match(late.fix, /不用旧 key 重试.*Lead/)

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
    assert.match(result.fix, /本次已审有效包集合/)
  }
  const scoped = [finding({ kind: "packages", ids: ["alpha"] }), finding({ kind: "packages", ids: ["beta"] }), { severity: "risk", statement: "背景建议", disposition: "context" }]
  assertReviewed(await f.call([...prefix, "--findings", json(scoped)]), f.reviewer)
  const response = await f.advance()
  assert.equal(response.stop, null, json(response))
  assert.ok(response.waves.every((wave) => wave.role === "owner" && wave.kind === "respond"))
  assert.deepEqual(response.waves.map((wave) => wave.package).sort(), ["alpha", "beta"])
})

test("Expert 必须完整裁决，附加条件由 verdict 而不是 recommendation 决定", async (t) => {
  const f = await reviewFixture(t, { role: "expert" })
  const prefix = reviewArgs(f, f.reviewer, "--recommendation", "accept", "--summary", "合成裁决")
  assertFix(await f.call(prefix), "review", ["review-verdict"])
  const badVerdict = { outcome: "pass", rationale: " ", confidence: "invalid", recommendedAction: "", risks: [""], extra: true }
  const invalid = await f.call([...prefix, "--verdict", json(badVerdict)])
  assertFix(invalid, "review", ["review-verdict"])
  for (const field of ["verdict.outcome", "verdict.rationale", "verdict.confidence", "verdict.recommendedAction", "verdict.risks"]) assert.ok(invalid.issues.some((issue) => issue.path === field), field)
  assertFix(await f.call([...prefix, "--verdict", json(verdict("rework"))]), "review", ["review-rework"])
  assertFix(await f.call([...prefix, "--verdict", json(verdict("accept")), "--findings", json([finding()])]), "review", ["review-accept"])
  const corrected = await f.call(bindExample("E-review-expert", f, f.reviewer))
  assertReviewed(corrected, f.reviewer)
  assert.equal(corrected.ver, 1)
})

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
  assert.match(stale.fix, /Lead.*新派评审/)
})

test("全部成员结构化 INTAKE_REJECTED 标签有唯一精细 fix，合成聚合不依赖错误自然语言", () => {
  const expected = {
    deliver: ["dispatch-key", "dispatch-retired", "dispatch-aborted", "delivery-shape", "delivery-paths", "delivery-scope", "delivery-file"],
    review: ["dispatch-key", "dispatch-retired", "dispatch-aborted", "review-shape", "review-scope", "review-rework", "review-accept", "review-verdict", "review-combination", "review-baseline", "review-bytes", "review-plan"],
  }
  assert.deepEqual(member.data.fixes.INTAKE_REJECTED.filter((entry) => entry.when.rule).map((entry) => entry.when.rule).sort(), [...new Set(Object.values(expected).flat())].sort())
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

test("renderMemberActionHint 消费五个固定 key，首派/保留/空基线及无文件、blocked 的显示例同真实 parser", () => {
  const data = member.data.dispatchNotices
  const identity = { task: "sample-task", key: "d7-000007", role: "owner" }
  const compose = (extra = {}) => renderMemberActionHint({ ...identity, ...extra }, { readStaticFn })
  const initial = compose()
  assert.equal(initial.baselineNotice, data["D-deliver-base-none"])
  assert.ok(initial.actionHint.includes(data["D-deliver-call"]))
  assert.ok(initial.dispatchExample.includes(data["D-deliver-example"]))
  const baseline = { reportId: "deliver-d3-000004", ver: 2, paths: ["docs/a.md", "docs/table,part.md"] }
  const kept = compose({ baseline })
  assert.match(kept.baselineNotice, /deliver-d3-000004 v2/)
  for (const file of baseline.paths) assert.ok(kept.baselineNotice.includes("- " + file))
  assert.ok(kept.baselineNotice.endsWith(data["D-deliver-base-kept"]))
  const empty = compose({ baseline: { ...baseline, paths: [] }, hasWritable: false })
  assert.match(empty.baselineNotice, /deliver-d3-000004 v2.*清单为空/)
  assert.ok(empty.baselineNotice.endsWith(data["D-deliver-base-empty"]))
  const blocked = compose({ outcome: "blocked", baseline })
  const parseDisplay = (hint) => parseCommand(hint.split("（")[0].split(" ").slice(1).map((arg) => ({ "<一句话>": "实际结论", "<文件路径>": "docs/table,part.md" })[arg] ?? arg))
  for (const [hint, outcome, hasPaths] of [[initial, "delivered", true], [kept, "delivered", true], [empty, "delivered", false], [blocked, "blocked", false]]) {
    for (const text of [hint.actionHint, hint.dispatchExample]) {
      const parsed = parseDisplay(text)
      assert.equal(parsed.kind, "command", text)
      assert.equal(parsed.command, "deliver")
      assert.equal(parsed.values.task, identity.task)
      assert.equal(parsed.values.key, identity.key)
      assert.equal(parsed.values.outcome, outcome)
      assert.equal(parsed.values.paths, undefined)
      assert.deepEqual(parsed.values.path,hasPaths?["docs/table,part.md"]:undefined)
    }
  }
  for (const role of ["challenger", "expert"]) {
    const hint = compose({ role })
    assert.equal(hint.baselineNotice, "")
    assert.match(hint.actionHint,/^tw review --task sample-task --key d7-000007 --(?:technical|recommendation)/)
    assert.equal(hint.actionHint.includes("--technical"), role === "expert")
    assert.doesNotMatch(hint.actionHint, /--paths/)
  }
  const missing = renderMemberActionHint(identity, { readStaticFn: () => { throw Object.assign(new Error("合成资源缺失"), { code: "ENOENT" }) } })
  assert.match(missing.actionHint, /--path.*--pass-check/)
  assert.doesNotMatch(missing.actionHint, /references/)
})

test("真实新续派的完整/增量提示及 dispatchExample 使用成员组文案，展示逗号基线", async (t) => {
  const f = await fixture(t)
  assert.ok(f.owner.prompt.includes(member.data.dispatchNotices["D-deliver-base-none"]))
  assert.ok(f.owner.prompt.includes(member.data.dispatchNotices["D-deliver-call"]))
  const receipt = await f.call(bindExample("E-deliver-comma", f, f.owner))
  assertDelivered(receipt, f.owner, ["docs/a.md", "docs/table,part.md"])
  const reviewer = await nextMember(f, "challenger")
  assertReviewed(await f.call(bindExample("E-review-single", f, reviewer)), reviewer)
  const response = await nextMember(f, "owner")
  assert.equal(response.continuation, true)
  assert.notEqual(response.dispatchKey, f.owner.dispatchKey)
  for (const text of [response.ledger.prompt,response.ledger.promptFull]) {
    assert.ok(text.includes(member.data.dispatchNotices["D-deliver-call"]))
    assert.ok(text.includes(member.data.dispatchNotices["D-deliver-base-kept"]))
    for (const file of receipt.manifest) assert.ok(text.includes(file))
  }
  assert.ok(response.ledger.prompt.includes("--path"))
  assert.match(response.prompt,/--path/)
  assert.equal(response.promptDigest, sha256(response.prompt))
  assert.equal(response.ledger.promptFullDigest,sha256(response.ledger.promptFull))
})
