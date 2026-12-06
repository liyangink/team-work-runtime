import { cardView,decisionView,roleModel,nativeFixtureCall } from "./support/v3-fixtures.mjs"
// 运维帮助的公共入口、例库及实际恢复分支。只操作临时合成项目，不使用真实任务、配置或宿主会话。
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile, readFile, readdir, readlink, symlink, rm, chmod, access } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { fixtureTw as tw } from "./support/v3-fixtures.mjs"
import { loadHelpGroup } from "../runtime-v3/help/content.mjs"
import { COMMAND_SPECS, publicParameters, REASON_TAGS } from "../runtime-v3/help/contract.mjs"
import { parseCommand } from "../runtime-v3/help/parse.mjs"
import { renderFailure } from "../runtime-v3/help/errors.mjs"
import { digestBytes, digestValue } from "../runtime-v3/domain/digests.mjs"
import { withOwnerLock } from "../runtime-v3/persistence/transactions.mjs"
import { dispatchLockPath } from "../runtime-v3/store.mjs"
import { asLegacyTask } from "./support/v3-fixtures.mjs"

const names = [ "models", "init", "restore", "refresh-artifacts", "retire", "release-writer", "dispatch-abort", "migrate", "archive", "agent-map"]
const group = loadHelpGroup("recovery-ops")
assert.equal(group.complete, true, JSON.stringify(group.diagnostics))
const { commands, fixes } = group.data
const examples = new Map(Object.values(commands).flatMap(d => d.examples).map(e => [e.id, e]))
const configJson = examples.get("E-config").preconditions.find(text => text.startsWith("{"))
const config = JSON.parse(configJson)
process.env.TW_DSH_CONFIG = configJson

const taskName = "demo-task"
const file = "docs/a.md"
const taskArgs = ["--task", taskName]
const restoreArgs = ["restore", ...taskArgs, "--path", file, "--fixture-confirm"]
const successful = result => { assert.equal(result.ok, true, JSON.stringify(result)); return result }
const accepted = result => { assert.equal(result.accepted, true, JSON.stringify(result)); return result }
const refused = (result, code, fixPattern) => {
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.code, code, JSON.stringify(result))
  assert.ok(result.fix||result.receipt?.message,code+" 应有合法出口")
  if(fixPattern)assert.match(result.fix??result.receipt?.message??"",fixPattern,JSON.stringify(result))
  return result
}
const json = async filePath => JSON.parse(await readFile(filePath, "utf8"))
const exists = filePath => access(filePath).then(() => true, () => false)

// 逐文件原始字节与目录结构对照；仅遍历测试自己创建的临时根，符号链接不跟随。
async function tree(root) {
  const rows = {}
  async function walk(relative) {
    const dir = path.join(root, relative)
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = path.join(relative, entry.name), absolute = path.join(root, rel)
      if (entry.isDirectory()) { rows[rel] = "目录"; await walk(rel) }
      else if (entry.isSymbolicLink()) rows[rel] = "链接:" + await readlink(absolute)
      else rows[rel] = (await readFile(absolute)).toString("base64")
    }
  }
  await walk("")
  return rows
}

async function fixture(t, { entry = null, legacy = false, rules = false, managed = false } = {}) {
  const cell = await mkdtemp(path.join(tmpdir(), "tw-help-ops-"))
  const root = path.join(cell, "project"), rulesRoot = path.join(cell, "rules")
  await mkdir(root)
  t.after(async () => {
    // 已归档目录按产品契约为只读；这里只解锁本次临时夹具自身的目录以便测试清理。
    async function unlock(dir) {
      await chmod(dir, 0o755)
      for (const item of await readdir(dir, { withFileTypes: true })) if (item.isDirectory()) await unlock(path.join(dir, item.name))
    }
    await unlock(cell)
    await rm(cell, { recursive: true, force: true })
  })
  const terminal=args=>tw(args,{projectRoot:root,userRulesRoot:rules?rulesRoot:null})
  const lead=managed?nativeFixtureCall(root,"fixture-lead",null,config):terminal
  const call=async argv=>{const args=argv.filter(x=>x!=="--fixture-native");if(managed&&["deliver","review"].includes(args[0])){const key=args[args.indexOf("--key")+1],map=JSON.parse(await readFile(path.join(root,".team-work/tasks",taskName,"agents.json"),"utf8")).mappings;const id=map[key];if(id)return nativeFixtureCall(root,id,"fixture-lead",config)(args)}return lead(args)}
  const task = path.join(root, ".team-work/tasks", taskName)
  const journal = path.join(task, "journal.jsonl"), registry = path.join(task, "agents.json"), index = path.join(task, "artifacts.json")
  if (entry) successful(await call(["open", "--name", taskName, "--objective", "合成运维验证", "--raw-requirement", "隔离夹具验证运维分支", "--entry", entry]))
  if (legacy) await asLegacyTask(root, taskName)
  const cmd = (command, ...args) => call([command, ...taskArgs, ...args])
  const put = async (rel, body) => {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true })
    await writeFile(path.join(root, rel), body)
  }
  const dispatch = async (...args) => {
    const next = () => cmd("dispatch-plan", "--json", ...args)
    let result = successful(await next())
    if (result.stop === "awaiting-user") {
      const card = cardView(result)
      assert.ok(card?.choices.some(c => c.label==="确认开始"), JSON.stringify(result))
      successful(await decide(card, "accept-intake"))
      result = successful(await next())
    }
    assert.equal(result.stop, null, JSON.stringify(result))
    assert.ok(result.waves.length)
    return result.waves
  }
  // 从实际签发卡提取选择，夹具明确模拟用户对本卡的答复，不猜序号或旧 ID。
  const decide = (card, grant) => {
    const original=card.ledger?.choices?.find(c=>c.grant===grant);const picked=original?card.choices.find(c=>c.n===original.n&&c.label===original.label):card.choices.find(c=>c.label===({"accept-intake":"确认开始","confirm-refresh":"确认刷新","cancel":"取消","accept":"accept","rework":"rework","retry":"确认恢复"})[grant])
    assert.ok(picked, "实际卡缺少选项 " + grant)
    return cmd("decide", "--decision-id", card.decisionId, "--choice", String(picked.n))
  }
  const deliver = (key, paths = [file], summary = "完成夹具交付") => cmd("deliver", "--key", key, "--outcome", "delivered", "--summary", summary, "--paths-json", JSON.stringify(paths))
  const review = key => cmd("review", "--key", key, "--recommendation", "accept", "--summary", "独立核验夹具交付")
  return { root, cell, rulesRoot, task, journal, registry, index, call, cmd, put, dispatch, decide, deliver, review }
}

function exampleArgs(id, bindings = {}) {
  const example = examples.get(id)
  assert.ok(example, "缺少例 " + id)
  const values = { "demo-task": taskName, ...bindings }
  for (const key of Object.keys(example.bind ?? {})) if(key!=="pv1-fixture-preview")assert.ok(values[key], id + " 未绑定实际 " + key)
  let args = example.args.map(arg => values[arg] ?? arg);if(args.includes("pv1-fixture-preview")){const i=args.indexOf("--preview-token");args.splice(i,2);args=args.map(a=>a==="--confirm"?"--fixture-confirm":a)}
  if(!args.includes("--fixture-confirm"))assert.equal(parseCommand(args).kind,"command",id+" 绑定后的参数必须可解析")
  return args
}

async function withConfig(snapshot, action) {
  const previous = process.env.TW_DSH_CONFIG
  if (snapshot === undefined) delete process.env.TW_DSH_CONFIG
  else process.env.TW_DSH_CONFIG = typeof snapshot === "string" ? snapshot : JSON.stringify(snapshot)
  try { return await action() } finally {
    if (previous === undefined) delete process.env.TW_DSH_CONFIG
    else process.env.TW_DSH_CONFIG = previous
  }
}

async function deliverOne(f) {
  const [owner] = await f.dispatch("--fixture-plan", "docs/:source")
  await f.put(file, "原始字节")
  const receipt = accepted(await f.deliver(owner.dispatchKey))
  return { owner, receipt }
}

async function appendLegacy(f, detail, type) {
  const original = await readFile(f.journal, "utf8")
  const seq = JSON.parse(original.trim().split("\n").at(-1)).seq + 1
  await writeFile(f.journal, original + JSON.stringify({ seq, type, detail, at: new Date().toISOString() }) + "\n")
}

// 历史协议已不由新版 deliver 产生，故只在隔离根显式构造旧事实；被测行为仍走真实 migrate/restore。
async function legacyReports(f, { conflict = false } = {}) {
  const rows = conflict ? [["legacy-a", "旧文本甲"], ["legacy-b", "旧文本乙"]] : [["legacy-a", "旧文本甲"]]
  const items = []
  for (const [key, text] of rows) {
    const reportId = "deliver-" + key, digest = digestValue(text), snapshotRef = "snapshots/" + digest + ".json"
    const payload = { outcome: "delivered", summary: "历史交付", paths: [file] }
    await appendLegacy(f, { key, kind: "produce", role: "owner", round: 1, package: null, stage: "implementation", writable: [{ path: file, artifactKind: "source" }] }, "dispatched")
    await appendLegacy(f, { reportId, dispatchKey: key, kind: "deliver", role: "owner", package: null, stage: "implementation", outcome: "delivered", ver: 1, paths: [file], payload }, "report-accepted")
    await writeFile(path.join(f.task, "reports", reportId + ".json"), JSON.stringify({ reportId, dispatchKey: key, kind: "deliver", role: "owner", package: null, stage: "implementation", round: 1, payload, at: new Date().toISOString() }))
    await writeFile(path.join(f.task, snapshotRef), JSON.stringify({ content: text }))
    items.push({ path: file, digest, kind: "source", stage: "implementation", package: null, reportRef: reportId, snapshotRef })
    await f.put(file, text)
  }
  await writeFile(f.index, JSON.stringify({ items }))
  return items
}

test("运维组十一命令帮助双入口与真实规格一致，坏索引和项目字节零写", async (t) => {
  const f = await fixture(t, { entry: "implementation" })
  await writeFile(f.index, "损坏的派生索引")
  const before = await tree(f.cell)
  assert.deepEqual(Object.keys(commands).sort(), [...names].sort())
  const overview = successful(await f.call(["help"]))
  for (const command of names) {
    const expected = commands[command]
    assert.equal(COMMAND_SPECS[command].group, "recovery-ops")
    const long = successful(await f.call(["help", command]))
    assert.deepEqual(await f.call([command, "--help"]), long)
    assert.deepEqual(await f.call([command, "-h"]), long)
    assert.equal(long.command, command)
    assert.deepEqual(long.parameters.map(({ description, ...p }) => p), publicParameters(command))
    for (const [flag, note] of Object.entries(expected.parameterNotes)) assert.ok(long.parameters.find(p => p.flag === flag)?.description.includes(note), command + " " + flag)
    assert.ok(overview.operations.commands.includes(command));assert.equal(long.summary,commands[command].summary)
    for (const field of ["summary", "branchNotes", "examples", "notes", "seeAlso"]) assert.deepEqual(long[field], expected[field], command + " " + field)
    // 波2共享 topics 可尚未落盘；本组必须完整，不以缺别包掩盖本组加载失败。
    assert.ok(!long.diagnostics.some(d => path.basename(d.path) === "recovery-ops.json"), JSON.stringify(long.diagnostics))
    if (loadHelpGroup("topics").complete) assert.equal(long.complete, true, command)
  }
  assert.deepEqual(await tree(f.cell), before)
  assert.equal(examples.size, Object.values(commands).flatMap(d => d.examples).length, "例 ID 不重复")
  for (const e of examples.values()) {
    const args = JSON.parse(JSON.stringify(e.args)), parsed = parseCommand(args)
    assert.ok(args.every(v => typeof v === "string") && e.preconditions.length, e.id)
    assert.equal(parsed.kind, "command", e.id)
    assert.ok(commands[args[0]].examples.some(item => item.id === e.id), e.id)
    for (const [flag, value] of Object.entries(parsed.values)) if (COMMAND_SPECS[args[0]].flags[flag].type.startsWith("JSON")) assert.doesNotThrow(() => JSON.parse(value), e.id + " " + flag)
    for (const binding of Object.keys(e.bind ?? {})) assert.ok(args.includes(binding), e.id + " 无效绑定位置")
  }
})

test("本组 L4 固定分支逐项匹配实际 reasonTag 和例库；不以通用帮助覆盖具体修法", () => {
  const tuples = new Set()
  for (const [code, entries] of Object.entries(fixes)) {
    for (const entry of entries) {
      const { command, rule, operation, surface = "cli" } = entry.when
      assert.ok(names.includes(command), code + " 组归属")
      if (rule) assert.ok(REASON_TAGS.includes(rule), rule + " 必须来自冻结标签")
      const tuple = JSON.stringify([surface, command, code, rule ?? null, operation ?? null])
      assert.ok(!tuples.has(tuple), tuple + " 不应重复")
      tuples.add(tuple)
      // 此处验证静态选择器；真实触发点另由下方 CLI 夹具和既有故障、并发回归覆盖。
      const result = renderFailure({ command, code, surface, operation, ...(rule ? { issues: [{ rule }] } : {}), message: "合成错误位置" })
      assert.equal(result.fix, entry.fix, tuple)
      if (entry.example) assert.deepEqual(result.example, examples.get(entry.example), tuple + " 的共享例引用")
    }
  }
  // 独立核对批准 §7.3 的本组码目录，避免只循环现有数据而静默漏码。
  const requiredCodes = {
    restore: ["RESTORE_BASELINE_UNAVAILABLE", "RESTORE_SOURCE_INVALID", "STATE_CORRUPT"],
    retire: ["RETIRE_UNKNOWN_WAVE", "RETIRE_SETTLED_WAVE", "RETIRE_RETRY"],
    "release-writer": ["RELEASE_EVIDENCE_INCOMPLETE", "RELEASE_KEY_UNKNOWN", "RELEASE_KEY_NOT_OWNER", "RELEASE_KEY_NOT_RETIRED", "RELEASE_SCOPE_UNKNOWN", "RELEASE_SESSION_UNRESOLVED", "RELEASE_SESSION_IN_USE"],
    "dispatch-abort": ["ABORT_KEY_UNKNOWN", "ABORT_KEY_REPORTED", "ABORT_KEY_MAPPED", "ABORT_NOT_ELIGIBLE", "DISPATCH_SUPERSEDED", "AGENTS_STATE_CORRUPT"],
    archive: ["ARCHIVE_CONFIRM_REQUIRED", "ARCHIVE_ORDER_UNVERIFIED", "ARCHIVE_PATH_INVALID", "ARCHIVE_VERIFY_FAILED", "ARCHIVE_PATH_ESCAPE", "ARCHIVE_PATH_CONFLICT", "ARCHIVE_INCOMPLETE", "STATE_CORRUPT"],
    "agent-map": ["AGENT_MAP_CONFLICT", "ATTEMPT_WRITER_SAFETY_UNKNOWN", "RELEASE_SESSION_IN_USE", "DISPATCH_ABORTED", "DISPATCH_SUPERSEDED", "AGENTS_STATE_CORRUPT"],
  }
  for (const [command, codes] of Object.entries(requiredCodes)) for (const code of codes) assert.ok(fixes[code]?.some(e => e.when.command === command), command + " " + code + " 缺修法")
})

test("运维命令未知选项和游离值均在业务前拒绝，真实根不写入", async (t) => {
  const f = await fixture(t)
  const before = await tree(f.cell)
  for (const command of names) {
    const args = commands[command].examples[0].args
    for (const invalid of [[...args, "--unknown-fixture", "x"], [args[0], "unbound-value", ...args.slice(1)]]) {
      const r = refused(await f.call(invalid), "USAGE")
      assert.ok(r.issues.some(i => ["unknown-flag", "positional-token"].includes(i.rule)), command)
    }
  }
  assert.deepEqual(await tree(f.cell), before)
})

test("从已加载例库执行全部十八个实际 argv 例，并验证低频运维状态及恢复分支", async (t) => {
  const exercised = new Set()
  const execute = async (f, id, bindings) => {
    const result = await f.call(exampleArgs(id, bindings))
    exercised.add(id)
    return result
  }

  await t.test("gate：签前条件未齐不签封，直接阶段入口不触发 E2E 路由", async (t) => {
    const f = await fixture(t, { entry: "code-review" })
    await writeFile(f.index, "坏派生索引")
    const before = await tree(f.cell)
    const gate=successful(await f.call(["gate",taskName]))
    assert.equal(gate.passed, false)
    assert.equal(gate.intake.confirmed, false)
    assert.ok(gate.blockers.some(b => /产出物/.test(b.requirement)))
    assert.ok(gate.blockers.some(b => /非作者评审/.test(b.requirement)))
    assert.ok(gate.blockers.some(b => /Expert/.test(b.requirement)))
    assert.equal(gate.preHumanReady, false)
    assert.equal(gate.seal, null)
    assert.ok(!gate.blockers.some(b => b.humanSeal || b.route), "技术条件未齐不请求签封，直接入口不要求下一分叉")
    for(const b of gate.blockers.filter(b=>b.recovery))assert.ok(b.requirement&&Array.isArray(b.evidence)&&b.recovery)
    assert.deepEqual(await tree(f.cell), before)
  })

  await t.test("models：合成终端快照、缺档坏档与未知档，查询不落盘", async (t) => {
    const f = await fixture(t)
    const before = await tree(f.cell)
    const empty = successful(await withConfig(undefined, () => execute(f, "E-models")))
    assert.ok(empty.tiers.every(d => d.source === "unresolved" && d.model === null && !d.pool.length))
    assert.ok(empty.warnings.length)
    const full = successful(await withConfig(configJson, () => execute(f, "E-config")))
    assert.equal(full.entryId, "team-work-dsh")
    assert.equal(full.profile, "fixture-profile")
    assert.equal(full.source, "dsh-plugin-config")
    assert.deepEqual(full.tiers.map(d => d.tier), ["junior", "senior", "expert"])
    assert.equal(full.tiers[1].effort, "high")
    assert.equal(full.tiers[1].model, config.tiers.senior[0].model)
    assert.equal(full.tiers[1].pool[0].family, "sample")
    assert.equal(Object.hasOwn(full.tiers[0].pool[0], "effort"), false)
    const partial = structuredClone(config)
    delete partial.tiers.expert
    partial.tiers.senior[0].effort = "none"
    const p = successful(await withConfig(partial, () => f.call(["models"])))
    assert.equal(p.tiers[0].source, "dsh-plugin-config")
    assert.ok(p.tiers.slice(1).every(d => d.source === "unresolved"))
    partial.tiers.unsupported = config.tiers.junior
    const unknown = successful(await withConfig(partial, () => f.call(["models"])))
    assert.ok(unknown.tiers.every(d => d.source === "unresolved"))
    assert.match(unknown.warnings.join("\n"), /未知档位/)
    const malformed = successful(await withConfig("{坏配置", () => f.call(["models"])))
    assert.ok(malformed.tiers.every(d => d.source === "unresolved"))
    assert.deepEqual(await tree(f.cell), before)
  })

  await t.test("init：默认保留、获准 force 覆盖四目标，保护公共定制及部分失败回执", async (t) => {
    const f = await fixture(t, { rules: true })
    const local = ".dsh/skills/team-work-v3/SKILL.md"
    await f.put(local, "项目自有旧技能")
    await f.put(".dsh/skills/independent/SKILL.md", "无关技能")
    await mkdir(path.join(f.rulesRoot, "lead"), { recursive: true })
    const userRule = path.join(f.rulesRoot, "lead/README.md")
    await writeFile(userRule, "用户自定义规则")
    const r = successful(await execute(f, "E-init"))
    assert.equal(r.skill.action, "skipped")
    assert.equal(r.writingSkill.action, "installed")
    assert.equal(r.reviewSkill.action, "installed")
    assert.equal(r.outputStandard.action, "installed")
    assert.equal(r.rules.action, "synced")
    assert.equal(await readFile(path.join(f.root, local), "utf8"), "项目自有旧技能")
    assert.equal(await readFile(userRule, "utf8"), "用户自定义规则")
    assert.equal(await exists(path.join(f.rulesRoot, "lead/README.default.md")), true)
    const before = await tree(f.cell)
    refused(await f.call(["init", "--force", "false"]), "USAGE")
    refused(await f.call(["init", "--force", "--force"]), "USAGE")
    assert.deepEqual(await tree(f.cell), before)
    const forced = successful(await execute(f, "E-init-force"))
    for (const key of ["skill", "writingSkill", "reviewSkill", "outputStandard"]) assert.equal(forced[key].action, "overwritten", key)
    assert.notEqual(await readFile(path.join(f.root, local), "utf8"), "项目自有旧技能")
    assert.equal(await readFile(userRule, "utf8"), "用户自定义规则")
    assert.equal(await readFile(path.join(f.root, ".dsh/skills/independent/SKILL.md"), "utf8"), "无关技能")
    assert.equal(await exists(path.join(f.root, ".team-work")), false)
    // 仅测试实际不可用目标；不篡改根包资源制造缺件，也不在真实 HOME 安装。
    const broken = await fixture(t, { rules: true })
    const outside = path.join(broken.cell, "retained-skill")
    await mkdir(outside)
    await writeFile(path.join(outside, "SKILL.md"), "必须保留")
    await mkdir(path.join(broken.root, ".dsh/skills"), { recursive: true })
    await symlink(outside, path.join(broken.root, ".dsh/skills/team-work-v3"), "dir")
    await writeFile(broken.rulesRoot, "不是目录")
    const b = successful(await broken.call(exampleArgs("E-init-force")))
    assert.equal(b.skill.action, "unavailable")
    assert.match(b.skill.note, /核对.*权限/)
    assert.equal(b.writingSkill.action, "installed")
    assert.equal(b.rules.action, "unavailable")
    assert.match(b.rules.note, /重跑 init/)
    assert.equal(await readFile(path.join(outside, "SKILL.md"), "utf8"), "必须保留")
    assert.equal(await readFile(broken.rulesRoot, "utf8"), "不是目录")
  })

  await t.test("restore：真实恢复钥匙、当前与指定历史版、坏版分列且默认不回退", async (t) => {
    const f = await fixture(t, { entry: "implementation" })
    const [d] = await f.dispatch("--fixture-plan", "docs/:source")
    const raw1 = Buffer.from([0xff, 0, 1]), raw2 = Buffer.from([0, 0x80, 2])
    await f.put(file, raw1)
    const first = accepted(await f.deliver(d.dispatchKey))
    await f.put(file, raw2)
    const second = accepted(await f.deliver(d.dispatchKey))
    const oldSource = first.reportId + "@" + first.ver, currentSource = second.reportId + "@" + second.ver
    await writeFile(f.index, "失效索引")
    const before = await tree(f.cell)
    const list = successful(await execute(f, "E-restore-list"))
    assert.equal(list.complete, true)
    assert.deepEqual(list.versions.map(v => v.source), [currentSource, oldSource])
    assert.equal(list.versions[0].current, true)
    assert.equal(list.brokenVersions.length, 0)
    assert.deepEqual(await tree(f.cell), before, "列表不能修索引")
    assert.ok(list.versions.every(v => v.authority.required.some(k=>k.verb==="restore"&&k.change==="missing")))
    await f.put(file, "污染字节")
    const deniedBefore = await tree(f.cell)
    refused(await f.call(restoreArgs), "AUTH_KEY_REQUIRED", /intent --access/)
    assert.deepEqual(await tree(f.cell), deniedBefore, "材料所有权与快照存在性不授恢复权")
    // 夹具用户实际确认该文件当前恢复和一个点名的历史版本，其他版本不获授。
    const access = { presets: [{ name: "stage-work" }, { name: "stage-progress" }], items: [
      { holder: "Lead", verb: "restore", path: file, kind: "source", mode: "current" },
      { holder: "Lead", verb: "restore", path: file, kind: "source", mode: "history", source: oldSource },
    ] }
    const grantCard = successful(await f.cmd("intent", "--access", JSON.stringify(access)))
    successful(await f.decide(grantCard, "accept-intake"))
    const authorized = successful(await f.call([...restoreArgs.filter(x=>x!=="--fixture-confirm"),"--list"]))
    assert.ok(authorized.versions.every(v => !v.authority.required.some(r=>r.change==="missing")))
    const preview=await execute(f,"E-restore");assert.equal(preview.code,"RESTORE_CONFIRM_REQUIRED");assert.equal(preview.source,currentSource);assert.equal(preview.receipt.effect,"observed");assert.deepEqual(await readFile(path.join(f.root,file)),Buffer.from("污染字节"));const current=successful(await execute(f,"E-restore-confirm",{"deliver-d1-000001@1":currentSource}));assert.equal(current.source,currentSource)
    assert.equal(current.digest, digestBytes(raw2))
    assert.deepEqual(await readFile(path.join(f.root, file)), raw2)
    const old = successful(await execute(f, "E-restore-historical", { "deliver-d1-000001@1": oldSource }))
    assert.equal(old.source, oldSource)
    assert.equal(old.baselineMismatch, true)
    assert.deepEqual(await readFile(path.join(f.root, file)), raw1)
    const gate = successful(await f.cmd("gate"))
    assert.ok(gate.blockers.some(b => /磁盘内容与登记摘要不一致/.test(b.requirement)))
    // 模拟当前快照损坏，旧版仍可用；列表含坏索引且 list/source 同给仍纯读。
    const broken = path.join(f.task, "snapshots", digestBytes(raw2) + ".json")
    await writeFile(broken, "坏快照")
    await rm(f.index)
    await f.put(file, "保留工作区")
    const brokenBefore = await tree(f.cell)
    const mixed=await f.call([...restoreArgs.filter(x=>x!=="--fixture-confirm"),"--list","--source","不存在的源"]);assert.equal(mixed.code,"USAGE");const listBroken=successful(await f.call([...restoreArgs.filter(x=>x!=="--fixture-confirm"),"--list"]))
    assert.equal(listBroken.complete, false)
    assert.deepEqual(listBroken.versions.map(v => v.source), [oldSource])
    assert.ok(listBroken.brokenVersions.some(v => v.current && v.source === currentSource && v.code && v.reason && v.fix))
    assert.deepEqual(await tree(f.cell), brokenBefore)
    const unavailable = refused(await f.call(restoreArgs), "RESTORE_BASELINE_UNAVAILABLE", /--list.*--source/)
    assert.equal(unavailable.example.id, "E-restore-list")
    for(const source of [currentSource,"never-seen@1"])refused(await f.call([...restoreArgs,"--source",source]),"RESTORE_SOURCE_INVALID",/versions.*brokenVersions/);refused(await f.call([...restoreArgs,"--source",second.reportId]),"USAGE")
    assert.equal(await readFile(path.join(f.root, file), "utf8"), "保留工作区")
    successful(await f.call(exampleArgs("E-restore-historical", { "deliver-d1-000001@1": listBroken.versions[0].source })))
    assert.deepEqual(await readFile(path.join(f.root, file)), raw1)
    // 新完整清单移出原路径：历史仍可选，默认不猜。
    await f.put("docs/b.md", "新文件")
    accepted(await f.deliver(d.dispatchKey, ["docs/b.md"]))
    const removed = successful(await f.call([...restoreArgs.filter(x=>x!=="--fixture-confirm"),"--list"]))
    assert.equal(removed.notInCurrentManifest, true)
    refused(await f.call(restoreArgs), "RESTORE_BASELINE_UNAVAILABLE", /--list/)
    // 保留原文件类型保护，显式历史源也不能覆盖目录。
    await rm(path.join(f.root, file))
    await mkdir(path.join(f.root, file))
    refused(await f.call([...restoreArgs,"--source",oldSource]),"ARTIFACT_NOT_FILE")
  })

  await t.test("refresh-artifacts：真实多包完整清单含逗号，准备不登记，实际决定后才改基线", async (t) => {
    const f = await fixture(t, { entry: "implementation" })
    successful(await f.cmd("plan", "--packages", JSON.stringify([
      { id: "alpha", writable: ["docs/a.md:source", "docs/old.md:source", "docs/table,part.md:source"], done: ["完成甲"], dependsOn: [] },
      { id: "beta", writable: ["docs/b.md:source"], done: ["完成乙"], dependsOn: [] },
    ])))
    const waves = await f.dispatch()
    for (const p of [file, "docs/old.md", "docs/b.md"]) await f.put(p, "旧 " + p)
    const alpha = accepted(await f.deliver(waves.find(w => w.package === "alpha").dispatchKey, [file, "docs/old.md"]))
    accepted(await f.deliver(waves.find(w => w.package === "beta").dispatchKey, ["docs/b.md"]))
    await f.put(file, "当前甲")
    await f.put("docs/table,part.md", "逗号路径甲")
    const prior = await readFile(f.index)
    refused(await f.cmd("refresh-artifacts", "--reason", "刷新"), "USAGE", /--package.*多包填实际包/)
    refused(await f.cmd("refresh-artifacts", "--package", "unknown", "--reason", "刷新"), "USAGE", /多包填实际包/)
    const card = successful(await execute(f, "E-refresh"))
    assert.equal(card.kind, "artifact-refresh")
    assert.equal(card.status, "awaiting-user")
    // 新资源卡冻结目标包实际前版及完整候选，不再单独存一份旧的变更展示表。
    assert.equal(card.facts.target, "alpha")
    const effect = card.facts.effect
    assert.equal(effect.previousReportId, alpha.reportId)
    assert.equal(effect.previousVer, alpha.ver)
    const fileClaims = rows => rows.map(({ path, kind, digest }) => ({ path, kind, digest }))
    assert.deepEqual(fileClaims(effect.previousFiles), [
      { path: file, kind: "source", digest: digestBytes(Buffer.from("旧 " + file)) },
      { path: "docs/old.md", kind: "source", digest: digestBytes(Buffer.from("旧 docs/old.md")) },
    ])
    assert.deepEqual(fileClaims(effect.files), [
      { path: file, kind: "source", digest: digestBytes(Buffer.from("当前甲")) },
      { path: "docs/table,part.md", kind: "source", digest: digestBytes(Buffer.from("逗号路径甲")) },
    ])
    assert.deepEqual(await readFile(f.index), prior, "仅签卡不更新有效索引")
    const same = successful(await f.call(exampleArgs("E-refresh")))
    assert.equal(same.decisionId, card.decisionId)
    const confirmed = successful(await f.decide(card, "confirm-refresh"))
    assert.equal(confirmed.refresh.package, "alpha")
    assert.deepEqual(confirmed.refresh.files.map(v => v.path), [file, "docs/table,part.md"])
    const after = (await json(f.index)).items
    assert.deepEqual(after.filter(v => v.package === "beta"), JSON.parse(prior.toString()).items.filter(v => v.package === "beta"))
    assert.deepEqual(after.filter(v => v.package === "alpha").map(v => v.path).sort(), [file, "docs/table,part.md"])
    assert.equal((await f.cmd("gate")).passed, false, "刷新并非评审已通过")
  })

  await t.test("refresh-artifacts：单 Owner 缺省清单、合法取消/等待出口，坏入参不签卡", async (t) => {
    const f = await fixture(t, { entry: "implementation" })
    const prep = ["refresh-artifacts", ...taskArgs, "--reason", "用户明确刷新"]
    refused(await f.cmd("refresh-artifacts"), "USAGE", /--reason/)
    refused(await f.call(prep), "INTAKE_UNCONFIRMED", /核.*确认卡/)
    // 仅确认真实可写范围，尚无有效报告。
    const intent = successful(await f.cmd("dispatch-plan", "--json", "--fixture-plan", "docs/:source"))
    successful(await f.decide(cardView(intent), "accept-intake"))
    refused(await f.call(prep), "USAGE", /--paths-json.*完整/)
    refused(await f.call([...prep, "--package", "alpha"]), "USAGE", /单 Owner.*省略/)
    const before = await tree(f.cell)
    for (const value of ["{", "null", "[1]", "[]", JSON.stringify([file, file]), JSON.stringify(["../bad"]), JSON.stringify(["other.md"]), JSON.stringify([file])]) {
      refused(await f.call([...prep, "--paths-json", value]), "USAGE", /--paths-json|核.*路径/)
    }
    assert.deepEqual(await tree(f.cell), before, "拒绝错误候选不签卡")
    const { receipt } = await deliverOne(f)
    const base = await readFile(f.index)
    const initial = successful(await execute(f, "E-refresh-current"))
    assert.equal(initial.status, "awaiting-user")
    assert.deepEqual(initial.facts.effect.files.map(f => f.path), [file])
    assert.equal(initial.facts.effect.previousReportId, receipt.reportId)
    assert.equal(initial.facts.effect.previousVer, receipt.ver)
    successful(await f.decide(initial, "cancel-refresh"))
    assert.deepEqual(await readFile(f.index), base)
    const [challenger] = await f.dispatch()
    assert.equal(challenger.role, "challenger")
    const inflight = successful(await f.call(exampleArgs("E-refresh-current")))
    assert.ok(inflight.blockers.some(b => b.code === "REVIEW_INFLIGHT"))
    assert.equal(inflight.readiness, "暂不能确认")
    refused(await f.decide(inflight, "confirm-refresh"), "USAGE")
    assert.deepEqual(await readFile(f.index), base, "评审在途不能确认刷新")
    // 同一张实际卡在评审合法结束后仍可重验，不能新增前置拒签死门。
    accepted(await f.review(challenger.dispatchKey))
    const after = successful(await f.decide(inflight, "confirm-refresh"))
    assert.notEqual(after.refresh.reportId, receipt.reportId)
    const next = successful(await f.call(exampleArgs("E-refresh-current")))
    await f.put(file, "又改动的字节")
    const prior = await readFile(f.index)
    refused(await f.decide(next, "confirm-refresh"), "DECISION_STALE")
    assert.deepEqual(await readFile(f.index), prior)
    successful(await f.decide(next, "cancel-refresh"))
    assert.deepEqual(await readFile(f.index), prior)
  })

  await t.test("retire/agent-map/release-writer：真实 key/波绑定、幂等、分模式证据拒绝及撤销恢复拦截", async (t) => {
    const f = await fixture(t, { entry: "implementation" })
    const [owner] = await f.dispatch("--fixture-plan", "docs/:source")
    const key = owner.dispatchKey, bindings = { "d1-000001": key, "session-fixture-01": "fixture-session" }, waveBind = { wv1: owner.waveId }
    const mapping = successful(await execute(f, "E-map-internal", bindings))
    assert.equal(mapping.idempotent, false)
    assert.equal(mapping.status, "active")
    assert.equal(mapping.agentId, "fixture-session")
    assert.equal(successful(await f.call(exampleArgs("E-map-internal", bindings))).idempotent, true)
    const map = (...args) => f.cmd("agent-map", "--key", key, ...args)
    refused(await map("--agent", "other-session"), "AGENT_MAP_CONFLICT", /原映射/)
    refused(await map("--agent", " bad "), "USAGE", /--agent.*sessionId/)
    refused(await map("--agent", "fixture-session", "--model-hint", "{}"), "USAGE", /移除 --model-hint/)
    const release = (...args) => f.cmd("release-writer", "--key", key, ...args)
    refused(await release("--reason", "测试", "--quote", "已停止"), "RELEASE_KEY_NOT_RETIRED", /retire/)
    refused(await f.cmd("retire", "--wave", "wv999", "--reason", "测试"), "RETIRE_UNKNOWN_WAVE", /waveId/)
    refused(await f.cmd("retire", "--wave", key, "--reason", "测试"), "USAGE", /--wave/)
    assert.ok(refused(await f.cmd("retire","--wave",owner.waveId,"--reason"," "),"USAGE").issues.some(i=>i.flag==="--reason"))
    const retired = successful(await execute(f, "E-retire", waveBind))
    assert.deepEqual(retired.supersededKeys, [key])
    assert.equal(retired.writerSafety.required, true)
    assert.equal(successful(await f.call(exampleArgs("E-retire", waveBind))).idempotent, true)
    refused(await map("--agent", "fixture-session"), "DISPATCH_SUPERSEDED", /旧写者/)
    refused(await release("--revoke", "--reason", "撤销", "--quote", "不应有"), "USAGE", /禁止 --quote/)
    const missingReason = refused(await release("--revoke"), "RELEASE_EVIDENCE_INCOMPLETE", /--reason/)
    assert.equal(missingReason.operation, "revoke")
    assert.deepEqual(missingReason.missingFields, ["reason"])
    assert.doesNotMatch(missingReason.fix, /--quote/)
    const releaseReason = refused(await release("--quote", "已核停写"), "RELEASE_EVIDENCE_INCOMPLETE", /--reason/)
    assert.equal(releaseReason.operation, "release")
    assert.deepEqual(releaseReason.missingFields, ["reason"])
    const missingQuote = refused(await release("--reason", "核实"), "RELEASE_EVIDENCE_INCOMPLETE", /--quote/)
    assert.deepEqual(missingQuote.missingFields, ["quote"])
    const blankMethod = refused(await release("--reason", "核实", "--quote", "已停止", "--method", " "), "RELEASE_EVIDENCE_INCOMPLETE", /--method/)
    assert.deepEqual(blankMethod.missingFields, ["method"])
    const missingEvidence = refused(await release("--reason", "核实", "--method", " "), "RELEASE_EVIDENCE_INCOMPLETE", /--quote.*--method/s)
    assert.equal(missingEvidence.operation, "release")
    assert.deepEqual(missingEvidence.missingFields, ["quote", "method"])
    const released = successful(await execute(f, "E-release", bindings))
    assert.equal(released.callerReported, true)
    assert.equal(released.sessionId, mapping.agentId)
    assert.equal(successful(await f.call(exampleArgs("E-release", bindings))).idempotent, true)
    const revoked = successful(await execute(f, "E-release-revoke", bindings))
    assert.equal(revoked.revoked, true)
    assert.equal(successful(await f.call(exampleArgs("E-release-revoke", bindings))).idempotent, true)
    const blocked = successful(await f.cmd("dispatch-plan", "--json"))
    assert.equal(blocked.stop, "blocked")
    assert.equal(blocked.code, "WRITER_SAFETY_UNKNOWN")
    assert.equal(blocked.writerSafety.required, true)
    assert.ok(blocked.writerSafety.conflicts.some(c=>c.dispatchKey===key))
    assert.deepEqual(blocked.waves, [])
    successful(await f.call(exampleArgs("E-release", bindings)))
    const [fresh] = await f.dispatch()
    assert.notEqual(fresh.dispatchKey, key)
    // 解除后新派未登记，撤销旧解除必须恢复补派映射拦截。
    successful(await f.call(exampleArgs("E-release-revoke", bindings)))
    refused(await f.cmd("agent-map", "--key", fresh.dispatchKey, "--agent", "fixture-fresh"), "ATTEMPT_WRITER_SAFETY_UNKNOWN")
    successful(await f.call(exampleArgs("E-release", bindings)))
    const freshMap = successful(await f.cmd("agent-map", "--key", fresh.dispatchKey, "--agent", "fixture-fresh"))
    assert.equal(freshMap.status, "active")
  })

  await t.test("dispatch-abort：仅隔离绑定层未启动首派结清；映射/报告/普通派发拒绝", async (t) => {
    const f = await fixture(t,{entry:"implementation",managed:true})
    const [d] = await f.dispatch("--fixture-plan", "docs/:source")
    // 桩已明确预检拒绝且从未创建/映射会话；按绑定层持投递锁再执行实际 CLI。
    const abort = () => withOwnerLock(dispatchLockPath(f.root, taskName, d.dispatchKey), () => execute(f, "E-abort-internal", { "d1-000001": d.dispatchKey }))
    const first = successful(await abort())
    assert.equal(first.aborted, true)
    assert.equal(first.idempotent, false)
    assert.equal(successful(await abort()).idempotent, true)
    refused(await f.cmd("agent-map", "--key", d.dispatchKey, "--agent", "fixture-absent"), "DISPATCH_ABORTED", /新波/)
    refused(await f.cmd("retire", "--wave", d.waveId, "--reason", "测试"), "RETIRE_SETTLED_WAVE", /无需|不需/)
    const [next] = await f.dispatch("--fixture-native")
    assert.notEqual(next.dispatchKey, d.dispatchKey)
    const b = await fixture(t,{entry:"implementation",managed:true})
    const [active]=await b.dispatch("--fixture-plan","docs/:source")
    const abortKey = key => b.cmd("dispatch-abort", "--key", key)
    refused(await abortKey("never-seen"), "ABORT_KEY_UNKNOWN", /实际派单/)
    successful(await b.cmd("agent-map", "--key", active.dispatchKey, "--agent",active.ledger.deterministicTargetId))
    refused(await abortKey(active.dispatchKey), "ABORT_KEY_MAPPED", /原 ID/)
    await b.put(file, "已交付")
    accepted(await b.deliver(active.dispatchKey))
    refused(await abortKey(active.dispatchKey), "ABORT_KEY_REPORTED", /报告/)
    const c = await fixture(t, { entry: "implementation" })
    const [ordinary] = await c.dispatch("--fixture-plan", "docs/:source")
    refused(await c.cmd("dispatch-abort", "--key", ordinary.dispatchKey), "ABORT_NOT_ELIGIBLE", /受控首派/)
    successful(await c.cmd("retire","--fixture-retire","--wave",ordinary.waveId,"--reason","夹具作废"))
    refused(await c.cmd("dispatch-abort","--key",ordinary.dispatchKey),"ABORT_NOT_ELIGIBLE")
  })

  await t.test("migrate：新协议零写确认；旧任务只读查资料，写入口一律拒绝", async (t) => {
    const current = await fixture(t, { entry: "implementation" })
    await deliverOne(current)
    const currentBefore = await tree(current.cell)
    const none = successful(await execute(current, "E-migrate"))
    assert.equal(none.protocol, "keyseal/1")
    assert.equal(none.changed, false)
    assert.deepEqual(await tree(current.cell), currentBefore)

    const f = await fixture(t, { entry: "implementation", legacy: true })
    const [item] = await legacyReports(f)
    const before = await tree(f.cell)
    for (const command of ["run", "gate"]) {
      const result = successful(await f.cmd(command))
      assert.equal(result.status, "history-only")
      assert.equal(result.passed, undefined, "历史资料不能成为可执行门")
      assert.equal(result.waves?.length??0,0)
      assert.ok(result.artifacts.some(a => a.path === file && a.digest === item.digest))
      assert.ok(result.reports.some(r => r.reportId === item.reportRef))
      assert.match(result.note, /另开.*新任务.*重新授权/)
    }
    for (const argv of [exampleArgs("E-migrate"), [...restoreArgs.filter(x=>x!=="--fixture-confirm"),"--list"], restoreArgs, exampleArgs("E-refresh-current"), exampleArgs("E-archive-confirm"), ["dispatch-plan", ...taskArgs], ["deliver", ...taskArgs, "--key", "legacy-a", "--outcome", "delivered", "--summary", "旧交付", "--paths", file]]) {
      refused(await f.call(argv), "TASK_HISTORY_ONLY", /另名|不同名字/)
      assert.deepEqual(await tree(f.cell), before, "旧事实、快照及制品原字节均保留")
    }
    const reopened = "demo-task-new"
    refused(await f.call(["open", "--name", taskName, "--objective", "重新工作", "--entry", "implementation"]), "TASK_EXISTS")
    successful(await f.call(["open", "--name", reopened, "--objective", "继续已核实的工作", "--entry", "implementation", "--raw-requirement", "核实旧写者停写后另开任务"]));
    const newTask = successful(await f.call(["dispatch-plan", "--task", reopened, "--fixture-plan", file + ":source"]))
    assert.equal(newTask.stop, "awaiting-user")
    assert.equal(cardView(newTask).kind, "intent")
    assert.deepEqual(newTask.waves, [], "新任务不能继承旧报告的授权")
  })

  await t.test("archive：partial 预检零写、真确认后清活动历史而保留工作区，已归档幂等", async (t) => {
    const f = await fixture(t, { entry: "implementation" })
    await deliverOne(f)
    const before = await tree(f.cell)
    const preview = refused(await execute(f, "E-archive-preview"), "ARCHIVE_CONFIRM_REQUIRED", /--confirm/)
    assert.equal(preview.form, "partial")
    assert.match(preview.message,/工程文件不删/);assert.ok(preview.cleaned.some(x=>x.includes("restore")))
    assert.ok(preview.kept.length && preview.cleaned.length)
    refused(await f.call(["archive",...taskArgs,"--confirm","false"]),"USAGE")
    assert.deepEqual(await tree(f.cell), before, "没有明确执行时不改索引/目录树")
    // 夹具用户完整知悉上述披露后明确同意不可逆清理。
    const archived = successful(await execute(f, "E-archive-confirm"))
    assert.equal(archived.form, "partial")
    const target = path.join(f.root, archived.archivedTo)
    assert.equal(await readFile(path.join(target, "artifacts", file), "utf8"), "原始字节")
    for (const retained of ["manifest.json", "decisions.json", "journal-summary.jsonl"]) assert.equal(await exists(path.join(target, retained)), true)
    assert.equal(await exists(f.task), false)
    assert.equal(await readFile(path.join(f.root, file), "utf8"), "原始字节")
    refused(await f.call(restoreArgs), "TASK_NOT_FOUND")
    const again = successful(await f.call(exampleArgs("E-archive-preview")))
    assert.equal(again.archivedTo, archived.archivedTo)
  })

  await t.test("archive：实际独立评审及用户验收后的 completed 预检和归档", async (t) => {
    const f = await fixture(t, { entry: "implementation" })
    const { owner } = await deliverOne(f)
    const beforeMap = await readFile(f.registry)
    const reported = successful(await f.cmd("agent-map", "--key", owner.dispatchKey, "--agent", "reported-fixture"))
    assert.equal(reported.status, "reported")
    assert.equal(reported.idempotent, true)
    assert.deepEqual(await readFile(f.registry), beforeMap, "已有报告不登记新映射")
    const [challenger] = await f.dispatch()
    assert.equal(challenger.role, "challenger")
    refused(await f.cmd("release-writer", "--key", challenger.dispatchKey, "--reason", "核对", "--quote", "夹具原话"), "RELEASE_KEY_NOT_OWNER", /Owner/)
    accepted(await f.review(challenger.dispatchKey))
    const pending = successful(await f.cmd("dispatch-plan", "--json"))
    assert.equal(pending.stop, "awaiting-user")
    const card = cardView(pending), choice = card.choices.find(c => c.label === "accept")
    assert.ok(choice && card.decisionId)
    const beforeGate = successful(await f.cmd("gate"))
    assert.equal(beforeGate.passed, false)
    successful(await f.cmd("decide", "--decision-id", card.decisionId, "--choice", String(choice.n)))
    assert.equal(successful(await f.cmd("gate")).passed, true)
    assert.equal(successful(await f.cmd("dispatch-plan", "--json")).stop, "completed")
    const before = await tree(f.cell)
    const preview = refused(await f.call(exampleArgs("E-archive-preview")), "ARCHIVE_CONFIRM_REQUIRED")
    assert.equal(preview.form, "completed")
    assert.deepEqual(await tree(f.cell), before)
    const archived = successful(await f.call(exampleArgs("E-archive-confirm")))
    assert.equal(archived.form, "completed")
    const manifest = await json(path.join(f.root, archived.archivedTo, "manifest.json"))
    assert.equal(manifest.form, "completed")
    assert.ok(manifest.reviews.some(r => r.role === "challenger" && r.recommendation === "accept"))
    assert.equal(await exists(f.task), false)
  })

  await t.test("archive：坏快照与中断目标拒绝并保留原件", async (t) => {
    const f = await fixture(t, { entry: "implementation" })
    const { receipt } = await deliverOne(f)
    const snapshot = path.join(f.task, "snapshots", receipt.registered[0].digest + ".json")
    const valid = await readFile(snapshot)
    await writeFile(snapshot, "坏快照")
    refused(await f.call(exampleArgs("E-archive-preview")),"STATE_CORRUPT")
    refused(await f.call(exampleArgs("E-archive-confirm")),"STATE_CORRUPT", /保留原任务/)
    assert.equal(await exists(f.task), true)
    assert.equal(await readFile(snapshot, "utf8"), "坏快照")
    await writeFile(snapshot, valid)
    const incomplete = path.join(f.root, ".team-work/archive", taskName)
    await mkdir(incomplete, { recursive: true })
    await writeFile(path.join(incomplete, "retained.txt"), "先前中断")
    const before = await tree(f.cell)
    for (const id of ["E-archive-preview", "E-archive-confirm"]) refused(await f.call(exampleArgs(id)), "ARCHIVE_INCOMPLETE", /两边.*保留/)
    assert.deepEqual(await tree(f.cell), before)
  })

  await t.test("Expert 缺证例：真实当前裁决、准备/确认、空写补证和新独审",async t=>{
    const f=await fixture(t,{entry:"code-review"});const [owner]=await f.dispatch("--fixture-plan","docs/a.md:code-review")
    await f.put(file,"真实原材料");accepted(await f.deliver(owner.dispatchKey))
    const [challenger]=await f.dispatch();accepted(await f.review(challenger.dispatchKey))
    const [expert]=await f.dispatch();accepted(await f.cmd("review","--key",expert.dispatchKey,"--technical","need-more-evidence","--form","ready","--because","缺实际结构检查","--confidence","high","--next","补齐结构核对"))
    const stopped=successful(await f.cmd("dispatch-plan"));assert.equal(stopped.stop,"awaiting-user")
    const request=successful(await execute(f,"E-refresh-evidence",{"dec-fixture-expert":cardView(stopped).decisionId}));assert.equal(request.kind,"artifact-refresh")
    const prepared=successful(await f.decide(request,"confirm-retake"));const check=prepared.request.evidence.checks[0];const [response]=await f.dispatch();assert.equal(response.role,"owner");assert.deepEqual(response.writable,[])
    accepted(await f.cmd("deliver","--key",response.dispatchKey,"--outcome","delivered","--summary","补跑结构核对","--path",file,"--pass-check",check));assert.equal((await f.dispatch())[0].role,"challenger")
  })
  assert.deepEqual([...exercised].sort(), [...examples.keys()].sort(), "新增例必须也有真实隔离执行")
})
