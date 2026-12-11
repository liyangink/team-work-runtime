import { cardView,decisionView,roleModel,nativeFixtureCall } from "./v3-fixtures.mjs"
// 运维帮助的公共入口、例库及实际恢复分支。只操作临时合成项目，不使用真实任务、配置或宿主会话。
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile, readFile, readdir, readlink, symlink, rm, chmod, access } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { fixtureTw as tw } from "./v3-fixtures.mjs"
import { loadHelpGroup } from "../../runtime-v3/help/content.mjs"
import { COMMAND_SPECS, publicParameters, REASON_TAGS } from "../../runtime-v3/help/contract.mjs"
import { parseCommand } from "../../runtime-v3/help/parse.mjs"
import { renderFailure } from "../../runtime-v3/help/errors.mjs"
import { digestBytes, digestValue } from "../../runtime-v3/domain/digests.mjs"
import { withOwnerLock } from "../../runtime-v3/persistence/transactions.mjs"
import { dispatchLockPath } from "../../runtime-v3/store.mjs"
import { asLegacyTask } from "./v3-fixtures.mjs"

const names = [ "rules", "models", "init", "restore", "refresh-artifacts", "retire", "release-writer", "dispatch-abort", "migrate", "archive", "agent-map"]
const group = loadHelpGroup("recovery-ops")
assert.equal(group.complete, true, JSON.stringify(group.diagnostics))
const { commands, fixes } = group.data
// 复杂业务分支的合成场景；不再要求帮助列出全部历史示例。
const examples = new Map([["E-models",{"id":"E-models","args":["models"],"preconditions":["查询当前调用快照（可用或 unresolved 均可），只读。"]}],["E-config",{"id":"E-config","args":["models"],"preconditions":["仅合成无插件终端夹具：由调用方将下一条 JSON 作为环境变量 TW_DSH_CONFIG 的值（不是 tw args，也不是实际可用的模型保证）；DSH 不手配此变量。","{\"tiers\":{\"junior\":{\"provider\":\"sample-provider\",\"model\":\"sample-model-basic\"},\"senior\":[{\"provider\":\"sample-provider\",\"model\":\"sample-model-main\",\"effort\":\"high\"}],\"expert\":{\"provider\":\"sample-provider\",\"model\":\"sample-model-review\"}},\"entryId\":\"team-work-dsh\",\"profile\":\"fixture-profile\"}"]}],["E-init",{"id":"E-init","args":["init"],"preconditions":["用户明确需要安装；测试隔离项目与用户公共规则根；默认保留已有目标。"]}],["E-init-force",{"id":"E-init-force","args":["init","--force"],"preconditions":["用户明确同意替换四个目标且已核对备份；仅在隔离项目与公共规则根测试。"]}],["E-restore-list",{"id":"E-restore-list","args":["restore","--task","demo-task","--path","docs/a.md","--list"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）"},"preconditions":["活动任务；实际登记过该文件，有历史或当前快照（可含坏版）；只读。"]}],["E-restore",{"id":"E-restore","args":["restore","--task","demo-task","--path","docs/a.md"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）"},"preconditions":["当前有效清单有可核快照，本次仅预览差异和权限，不写文件。"]}],["E-restore-historical",{"id":"E-restore-historical","args":["restore","--task","demo-task","--path","docs/a.md","--source","deliver-d1-000001@1","--confirm","--preview-token","pv1-fixture-preview"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）","deliver-d1-000001@1":"所选 versions[].source 的实际 reportId@ver","pv1-fixture-preview":"previewToken"},"preconditions":["list 实际返回该可用历史项，用户明确选定；已核对写者停写及需保留的修改；恢复并不把历史版本设为基线。"]}],["E-restore-confirm",{"id":"E-restore-confirm","args":["restore","--task","demo-task","--path","docs/a.md","--source","deliver-d1-000001@1","--confirm","--preview-token","pv1-fixture-preview"],"bind":{"deliver-d1-000001@1":"实际预览 source","pv1-fixture-preview":"previewToken"},"preconditions":["已有可信当前快照，完整预览后用户确实授权覆盖且权利/停写齐备；绑定实际 source。"]}],["E-refresh",{"id":"E-refresh","args":["refresh-artifacts","--task","demo-task","--package","alpha","--paths-json","[\"docs/a.md\",\"docs/table,part.md\"]","--reason","用户明确要求将这两份当前文档纳入待审基线"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）"},"preconditions":["多包 alpha 的实际已批准范围覆盖两份文件，授权可验、字节稳定可读，无在途评审；本次只准备卡，不能以示例理由代替真实用户方向。"]}],["E-refresh-current",{"id":"E-refresh-current","args":["refresh-artifacts","--task","demo-task","--reason","用户要求核对现有文件的新版本"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）"},"preconditions":["单 Owner 有有效完整清单和可核授权，文件稳定可读、无在途评审，真实用户要求以现有清单准备刷新。"]}],["E-refresh-evidence",{"id":"E-refresh-evidence","args":["refresh-artifacts","--task","demo-task","--retake","dec-fixture-expert","--reason","补跑原约定检查","--evidence","{\"paths\":[],\"checks\":[{\"new\":\"结构核对\"}]}"],"bind":{"dec-fixture-expert":"真实当前 Expert 缺证卡 ID"},"preconditions":["真实当前 Expert need-more-evidence 卡、单 Owner 原已授权范围，实际用户要求定向补证；呈现确认卡。"]}],["E-retire",{"id":"E-retire","args":["retire","--task","demo-task","--wave","wv1","--reason","已核实本轮需作废，保留原记录待后续恢复","--user-quote","确切核准作废本轮"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）","wv1":"实际未结波的 waveId"},"preconditions":["Lead 有实际获准作废的未结波，依据其真实回执取 waveId；作废后仍需核旧写者停写。"]}],["E-release",{"id":"E-release","args":["release-writer","--task","demo-task","--key","d1-000001","--quote","旧写者已停止并撤销写入权限，可以登记解除。","--reason","用户确认且已实际核对旧写者停写","--method","核对原会话活动和写入权限撤销"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）","d1-000001":"从实际派单或在途卡得到的 dispatchKey"},"preconditions":["仅合成夹具：已作废 Owner，旧会话/范围可验，无未结复用，夹具中的用户原话及真实停写核实俱备。实际使用替换为真实原话、理由和核实方式。"]}],["E-release-revoke",{"id":"E-release-revoke","args":["release-writer","--task","demo-task","--key","d1-000001","--revoke","--reason","发现需重新核对旧写者状态"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）","d1-000001":"从实际派单或在途卡得到的 dispatchKey"},"preconditions":["已有解除或需幂等撤销的已作废 Owner；已核实际撤销原因。"]}],["E-abort-internal",{"id":"E-abort-internal","args":["dispatch-abort","--task","demo-task","--key","d1-000001","--code","TW_SUB_MODEL_INVALID","--reason","合成预检拒绝，确认未创建也未登记"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）","d1-000001":"从实际派单或在途卡得到的 dispatchKey"},"preconditions":["仅绑定层隔离夹具已命中创建前预检白名单失败，持正确派单锁且全部结清资格满足后自动发出的参数；不是手工调用范例。"]}],["E-migrate",{"id":"E-migrate","args":["migrate","--task","demo-task"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）"},"preconditions":["新协议活动任务；只读确认不需迁移。旧布局以 history-only 拒绝此入口。"]}],["E-archive-preview",{"id":"E-archive-preview","args":["archive","--task","demo-task"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）"},"preconditions":["活动任务；用户考虑归档，先取得完整影响披露，绝不执行删除。"]}],["E-archive-confirm",{"id":"E-archive-confirm","args":["archive","--task","demo-task","--confirm","--preview-token","pv1-fixture-preview"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）","pv1-fixture-preview":"previewToken"},"preconditions":["仅隔离夹具：实际已经完整呈现本次预检并获真实用户同意清理，核实适宜归档；执行不可逆清理，不能代替现有验收批准。"]}],["E-map-internal",{"id":"E-map-internal","args":["agent-map","--task","demo-task","--key","d1-000001","--agent","session-fixture-01"],"bind":{"demo-task":"实际任务名（示例夹具为 demo-task）","d1-000001":"从实际派单或在途卡得到的 dispatchKey","session-fixture-01":"实际终端编排的宿主 sessionId（夹具会话）"},"preconditions":["仅终端编排隔离夹具，实际派单未登记且真实合法会话身份已取得，无写者冲突；DSH 使用内部绑定，不照抄此 ID。"]}]])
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
  assert.ok(result.fix||result.receipt?.message||result.message,code+" 应有合法出口")
  if(fixPattern)assert.match((result.fix??"")+" "+(result.message??""),fixPattern,JSON.stringify(result))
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

export { COMMAND_SPECS, REASON_TAGS, accepted, access, appendLegacy, asLegacyTask, assert, cardView, chmod, commands, config, configJson, decisionView, deliverOne, digestBytes, digestValue, dispatchLockPath, exampleArgs, examples, exists, file, fixes, fixture, group, json, legacyReports, loadHelpGroup, mkdir, mkdtemp, names, nativeFixtureCall, parseCommand, path, publicParameters, readFile, readdir, readlink, refused, renderFailure, restoreArgs, rm, roleModel, successful, symlink, taskArgs, taskName, test, tmpdir, tree, tw, withConfig, withOwnerLock, writeFile }
