// P0：独立的旧版基线与真实 DSH 0.2.2-rc.5 接缝，只在合成项目/会话内写入。
// ProbeAdapter 只产出本地脚本流；正式 tw、工具执行器、收单、父级唤醒、历史装配均为发行版。
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { spawnSync } from "node:child_process"
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile, lstat } from "node:fs/promises"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import test from "node:test"
import { gunzipSync } from "node:zlib"

const repo = fileURLToPath(new URL("../", import.meta.url))
export const OLD_COMMIT = "1b28d3550696742014c63624e5f6b45e2d25f755"
const HOST_VERSION = "0.2.2-rc.5"
const route = { provider: "fixture-probe", model: "fixture-model" }
const bytes = text => Buffer.byteLength(text, "utf8")
const jsonBytes = value => bytes(JSON.stringify(value))
const sha = value => createHash("sha256").update(value).digest("hex")
const json = async file => JSON.parse(await readFile(file, "utf8"))
const importFile = file => import(pathToFileURL(file).href)
const textBlock = text => ({ type: "text", text })
const textOf = message => (message.content ?? []).filter(b => b.type === "text").map(b => b.text).join("\n")
const count = (text, needle) => text.split(needle).length - 1
const waitText = "已确认本轮成员收单，等待正式交付。"
const good = value => { assert.equal(value?.ok, true, JSON.stringify(value)); return value }

export const SAMPLE = Object.freeze({
  objective: "拟订图书角纸面借还登记与分类办法",
  raw: "核对已有登记信息，拟订借还办理流程；分类与上架需有明确标识。",
  longRaw: "核对已有登记信息，拟订借还办理流程；分类与上架需有明确标识。\n" + "既有记录样例：借阅日期、归还日期、分类、经办人；明确缺项如何补齐。\n".repeat(170),
  packages: [
    { id: "a", writable: ["a.md:design"], done: ["完成合成材料 a"], dependsOn: [] },
    { id: "b", writable: ["b.md:design"], done: ["完成合成材料 b"], dependsOn: [] },
  ],
  report: "实际合成材料核验",
  finding: "甲包缺第二项样本",
  finalFinding: "甲包缺第二项样本；乙包已核对。",
  briefs: {
    single: { owner: "完成合成材料 a；先核对已有登记信息，再写清办理流程和所需记录。" },
    both: { "owner@a": "完成合成材料 a，拟订借还登记流程。", "owner@b": "完成合成材料 b，拟订分类与上架标识。" },
    review: { challenger: "独立核对甲乙已交付组合，明确实际缺项和范围，不替 Owner 写材料。" },
    rework: { "owner@a": "独立核实第二项样本缺口，只修改甲包；按实际证据补齐并重交完整清单。" },
  },
})

// 只复制发布集合、已在场的本地依赖闭包；不安装、不读真实 profile 或项目运行任务。
async function manifestRows(root, rels) {
  const rows = []
  async function visit(rel) {
    const file = path.join(root, rel), stat = await lstat(file)
    if (stat.isDirectory()) {
      for (const name of (await readdir(file)).sort()) await visit(path.join(rel, name))
    } else {
      assert.ok(stat.isFile(), "基线只能是实体文件：" + rel)
      const data = await readFile(file)
      rows.push([rel, data.length, sha(data)])
    }
  }
  for (const rel of rels) await visit(rel.replace(/\/$/, ""))
  return rows.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
}
async function releaseRows(root) { return manifestRows(root, ["package.json", ...(await json(path.join(root, "package.json"))).files]) }
const summaryRows = rows => ({ files: rows.length, bytes: rows.reduce((n, row) => n + row[1], 0), digest: sha(JSON.stringify(rows)) })
async function copyDepends(dest) {
  const names = new Set()
  async function add(name) {
    if (names.has(name)) return
    names.add(name)
    const rel = "node_modules/" + name, target = path.join(dest, rel)
    await mkdir(path.dirname(target), { recursive: true })
    await cp(path.join(repo, rel), target, { recursive: true, errorOnExist: true })
    for (const next of Object.keys((await json(path.join(target, "package.json"))).dependencies ?? {})) await add(next)
  }
  for (const name of Object.keys((await json(path.join(dest, "package.json"))).dependencies ?? {})) await add(name)
  return [...names].map(n => "node_modules/" + n)
}

// 后续候选改写产品后仍重跑旧基线：可显式提供旧版实体发布副本；否则从固定 Git blob 提取。
// 无 Git 的隔离候选须设置 TWR_SLIM_BASELINE_ROOT（只含旧产品发布树，不含任务或宿主配置）。
export async function freezeOld(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "twr-slim-old-")))
  t.after(() => rm(root, { recursive: true, force: true }))
  const supplied = process.env.TWR_SLIM_BASELINE_ROOT
  if (supplied) {
    const m = await json(path.join(supplied, "package.json"))
    for (const rel of ["package.json", ...m.files]) {
      const target = path.join(root, rel)
      await mkdir(path.dirname(target), { recursive: true })
      await cp(path.join(supplied, rel), target, { recursive: true, errorOnExist: true })
    }
  } else {
    const oldManifest = spawnSync("git", ["show", OLD_COMMIT + ":package.json"], { cwd: repo, encoding: "utf8" })
    assert.equal(oldManifest.status, 0, "旧版 package.json 不可取；请提供 TWR_SLIM_BASELINE_ROOT")
    const roots = ["package.json", ...JSON.parse(oldManifest.stdout).files, "tests/support/v3-fixtures.mjs"]
    const archive = spawnSync("git", ["archive", "--format=tar", OLD_COMMIT, "--", ...roots], { cwd: repo, maxBuffer: 16 * 1024 * 1024 })
    assert.equal(archive.status, 0, "旧版发布 blob 不可取；请提供 TWR_SLIM_BASELINE_ROOT：" + archive.stderr)
    const extract = spawnSync("tar", ["-xf", "-", "-C", root], { input: archive.stdout })
    assert.equal(extract.status, 0, String(extract.stderr))
  }
  const product = summaryRows(await releaseRows(root)), deps = await copyDepends(root), dependencies = summaryRows(await manifestRows(root, deps))
  assert.deepEqual(product, SLIM_BASELINE.product, "只能重跑已冻结旧版发行集合")
  assert.deepEqual(dependencies, SLIM_BASELINE.dependencies, "旧版实际声明依赖闭包")
  const verify = async () => {
    assert.deepEqual(summaryRows(await releaseRows(root)), product, "冻结产品未改变")
    assert.deepEqual(summaryRows(await manifestRows(root, deps)), dependencies, "冻结本地依赖未改变")
  }
  return { root, product, dependencies, verify }
}

// 与现行逐源账一致：I 是实际 Adapter messages 各块及 tools 各 schema 的 JSON UTF-8 之和；
// toolHistory 是宿主归档附属数据，单列不重复加进 I。assembled 是同批 {messages,tools} 的数组、对象包装全量。
// 路径归一只替换两个实体临时根，rawI/rawAssembled 保留实跑原字节。unique 按会话+真实消息 ID，不按文本消重。
export function requestLedger(records, roots = {}, include = () => true) {
  const normalize = value => {
    let text = JSON.stringify(value)
    for (const [root, alias] of Object.entries(roots).sort((a, b) => b[0].length - a[0].length)) text = text.split(root).join(alias)
    return bytes(text)
  }
  const bytesOf = (parts, size = normalize) => parts.reduce((n, part) => n + size(part), 0)
  const fields = ["I", "rawI", "assembled", "rawAssembled", "O", "toolResult", "unique", "replay", "schemas", "toolHistory", "dispatch", "dispatchText"]
  const unique = new Map(), perRequest = [], roles = {}, operations = new Map()
  for (const row of records) {
    if (row.action?.tool) operations.set(row.action.tool.id, row.action.tool)
    const input = { messages: row.messages, tools: row.tools }, blocks = [...row.messages, ...row.tools]
    const measure = { role: row.role, phase: row.phase, I: bytesOf(blocks), rawI: bytesOf(blocks, jsonBytes), assembled: normalize(input), rawAssembled: jsonBytes(input), schemas: bytesOf(row.tools), toolHistory: normalize(row.toolHistory), toolResult: 0, unique: 0, replay: 0, dispatch: 0, dispatchText: 0, O: row.action?.tool ? normalize({ name: row.action.tool.name, args: row.action.tool.args }) : bytes(row.action?.text ?? ""), bySource: {} }
    const add = (source, size) => { measure.bySource[source] = (measure.bySource[source] ?? 0) + size }
    add("schema", measure.schemas)
    for (const message of row.messages) {
      const size = normalize(message)
      if (message.role === "tool") {
        assert.ok(message.id, "真实工具结果必须有消息身份")
        const key = row.session + ":" + message.id
        const op = operations.get(message.source?.callId)
        assert.ok(op, "工具输出须有实际本地脚本调用来源")
        const category = op.name === "tw" ? "tw/" + op.args.args[0] + (op.args.args[0] === "help" && op.args.args[1] ? "/" + op.args.args[1] : "") : op.name
        add("result/" + category, size)
        measure.toolResult += size
        if (unique.has(key)) {
          assert.equal(unique.get(key), size, "同一结果重放字节不能变化")
          measure.replay += size
        } else { unique.set(key, size); measure.unique += size }
      } else {
        const prompts = message.role === "user" ? (message.content ?? []).filter(b => b.type === "text" && /^# (?:派单|续派|续派全量变体)（key:/.test(b.text)) : []
        if (prompts.length) { measure.dispatch += size; measure.dispatchText += prompts.reduce((n, b) => n + bytes(b.text), 0); add("dispatch-prompt", size) }
        else add(message.role + "/" + (message.source?.kind ?? "message"), size)
      }
    }
    assert.equal(Object.values(measure.bySource).reduce((n, x) => n + x, 0), measure.I, "所有真实输入块恰计一次")
    assert.equal(measure.unique + measure.replay, measure.toolResult)
    if (!include(row)) continue
    const stats = roles[row.role] ??= { requests: 0, ...Object.fromEntries(fields.map(k => [k, 0])) }
    stats.requests++
    for (const key of fields) stats[key] += measure[key]
    perRequest.push(measure)
  }
  return { roles, perRequest, total: Object.fromEntries(["requests", ...fields].map(k => [k, Object.values(roles).reduce((n, row) => n + row[k], 0)])) }
}

// 只使用显式选定的物理宿主。等待的是本地 Adapter 的可观察请求，不依赖墙钟猜收单或轮询任务。
export async function probeHost(t, packageRoot, { host = process.env.DSH_TEST_HOST, customized = false } = {}) {
  assert.ok(host, "真实 P0/P3 探针须指定 DSH_TEST_HOST")
  const meta = await json(path.join(host, "package.json"))
  assert.equal(meta.name, "@deepseek-ai/dsh"); assert.equal(meta.version, HOST_VERSION)
  const require = createRequire(path.join(host, "package.json"))
  const load = name => importFile(require.resolve("@deepseek-ai/" + name))
  const { Context } = await load("cordis"), ctx = new Context({ _isRoot: true })
  const { evaluatePluginCompatibility } = await load("dsh-app-boot")
  assert.equal(evaluatePluginCompatibility(await json(path.join(packageRoot, "package.json")), {}, meta.version), undefined)
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "twr-slim-cell-")))
  const cwd = path.join(root, "project"), home = path.join(root, "home")
  await mkdir(cwd); await mkdir(home)
  const previous = Object.fromEntries(["HOME", "USERPROFILE", "DSH_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"].map(k => [k, process.env[k]]))
  for (const k of Object.keys(previous)) process.env[k] = k === "HOME" || k === "USERPROFILE" ? home : path.join(home, k)
  const receipts = [], fibers = [], parents = [], rows = [], pending = new Map(), waiters = new Map(), results = new Map(), roles = new Map(), errors = []
  let closing = false, externalRequests = 0, phase = "prepare"
  const mount = async (plugin, config = {}) => { const f = ctx.plugin(plugin, config); fibers.push(f); await f.ready; return f }
  const { LlmRuntime, LlmAdapter } = await load("dsh-llm")
  async function close() {
    if (closing) return
    closing = true
    for (const row of rows) row.reply.resolve({ text: "探针清理" })
    try {
      for (const f of fibers.reverse()) await f.dispose()
      assert.equal(externalRequests, 0, "本地 ProbeAdapter 无任何外部推理")
    } finally {
      for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v
      await rm(root, { recursive: true, force: true })
    }
  }
  t.after(close)
  if (customized) {
    const put = async (base, rel, text) => { const target = path.join(base, rel); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, text) }
    await put(path.join(home, ".team-work/rules"), "owner/README.md", "## 规范\n\n公共层样例：核对原借还记录。\n\n## 红线\n\n不得隐去实测缺项。\n")
    await put(path.join(cwd, ".team-work/rules"), "owner/README.md", "## 建议\n\n项目追加样例：分类标识要可查。\n")
    await put(path.join(cwd, ".team-work/rules"), "lead/README.md", "项目 Lead 样例：按原选择登记。\n")
  }
  for (const [pkg, name] of [["dsh-system-prompt", "SystemPrompt"], ["dsh-skill", "SkillRegistry"], ["dsh-tools", "ToolsService"]]) await mount((await load(pkg))[name])
  await mount(await load("dsh-tool-executor-native"))
  await mount((await load("dsh-spill-local")).LocalSpillStore, { root: path.join(root, "spill"), cleanupPeriodDays: 0 })
  await mount(await load("dsh-spill-policy"), { maxInlineTokens: 12_500 })
  await mount((await load("dsh-session")).SessionStore)
  await mount((await load("dsh-session-projection")).SessionProjectionRegistry)
  await mount((await load("dsh-sandbox-policy")).SandboxPolicyService, { mode: "read-only", workspaceRoot: cwd })
  await mount(await load("dsh-session-persistence-jsonl"), { root: path.join(root, "sessions"), compression: "none" })
  await mount((await load("dsh-session-query")).SessionQueryEngine)
  await mount((await load("dsh-agent")).AgentRegistry)
  await mount(LlmRuntime)
  class ProbeAdapter extends LlmAdapter {
    async *stream(options) {
      if (options.provider !== route.provider || options.model !== route.model) { externalRequests++; throw Error("禁止真实模型路由") }
      if (closing) { yield { type: "finish", reason: { kind: "aborted" } }; return }
      const row = { session: options.sessionId, phase, messages: structuredClone(options.messages), tools: structuredClone(options.tools ?? []), toolHistory: structuredClone(options.toolHistory ?? []), reply: Promise.withResolvers() }
      rows.push(row)
      assert.ok(!pending.has(row.session), "同一会话不可并发模型 Step")
      const waiter = waiters.get(row.session)
      if (waiter) { waiters.delete(row.session); waiter.resolve(row) } else pending.set(row.session, row)
      const action = await row.reply.promise
      if (closing || options.signal.aborted) { yield { type: "finish", reason: { kind: "aborted" } }; return }
      if (action.tool) {
        yield { type: "tool-call-delta", index: 0, id: action.tool.id, name: action.tool.name, argumentsDelta: JSON.stringify(action.tool.args) }
        yield { type: "finish", reason: { kind: "tool-calls" } }
      } else {
        yield { type: "text-delta", index: 0, text: action.text }
        yield { type: "finish", reason: { kind: "stop" } }
      }
    }
  }
  ctx.llm.registerAdapter([route.provider], new ProbeAdapter())
  await mount((await load("dsh-fs-sandbox")).SandboxedFileSystem)
  await mount((await load("dsh-working-directory")).WorkingDirectoryService, { defaultDirectory: cwd })
  await mount((await load("dsh-agent-loop")).AgentLoop)
  await mount((await load("dsh-subagent")).SubagentRuntime)
  await mount(await load("dsh-subagent-spawn-in-process"))
  await mount(await load("dsh-tool-skill"))
  await mount(await importFile(path.join(packageRoot, "dsh/index.js")), { tiers: { junior: route, senior: route, expert: route } })
  assert.ok(ctx.tools.get("tw") && ctx.tools.get("tw-dispatch") && ctx.tools.get("skill"), "真实宿主已注册产品及 skill 工具")
  ctx.on("tools/result", (exec, result) => { results.set(exec.callId, result) })
  ctx.on("agent/error", error => { errors.push(error) })
  const handle = await ctx.agents.create({ sessionId: "probe-parent", meta: { cwd }, agentOptions: route })
  parents.push(handle); roles.set(handle.agent.id, "lead")
  let parent = handle.agent
  async function next(id, role) {
    if (role) roles.set(id, role)
    if (pending.has(id)) { const row = pending.get(id); pending.delete(id); return row }
    const waiter = Promise.withResolvers(); assert.ok(!waiters.has(id)); waiters.set(id, waiter)
    let timer
    try { return await Promise.race([waiter.promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error("实际宿主未产生请求：" + (roles.get(id) ?? id) + "; " + JSON.stringify(errors).slice(0, 800))), 15_000) })]) }
    finally { clearTimeout(timer); waiters.delete(id) }
  }
  async function user(text) {
    parent.send({ id: randomUUID(), role: "user", source: { kind: "user" }, content: [textBlock(text)] }, "next-turn", true)
    return next(parent.id)
  }
  function answer(q, action) { assert.equal(q.action, undefined); q.action = action; q.reply.resolve(action) }
  async function call(q, name, args, label = name) {
    const id = randomUUID()
    answer(q, { tool: { id, name, args } })
    const after = await next(q.session)
    const result = results.get(id)
    assert.ok(result && !result.isError, "真实宿主工具失败：" + label + " " + JSON.stringify(result?.content))
    const visible = after.messages.find(m => m.role === "tool" && m.source?.callId === id)
    assert.ok(visible, "工具结果未进入实际下一个请求：" + label)
    assert.deepEqual(visible.content, result.content, "真实结果与 Adapter 可见内容一致")
    const value = name === "skill" ? result.value : JSON.parse(textOf(visible))
    if (name !== "skill") { assert.deepEqual(value, result.value, "以实际可见 JSON 驱动，不借宿主私有值补事实"); good(value) }
    receipts.push({ role: roles.get(q.session) ?? q.session, phase: q.phase, command: label, compact: jsonBytes(value), nativeText: bytes(textOf(visible)), nativeMessage: jsonBytes(visible), leadRule: typeof value?.presentation === "string" ? bytes(value.presentation) : 0 })
    return { q: after, value, visible }
  }
  const tw = (q, ...args) => call(q, "tw", { args }, args[0])
  const dispatch = (q, args) => call(q, "tw-dispatch", args)
  const end = (q, text) => answer(q, { text })
  async function cold(id) {
    const session = ctx.sessions.get(id)
    if (session) assert.equal(await ctx.sessions.flush(session), true)
    const reader = await ctx.sessionPersistence.open(id, "read")
    try { const result = await reader.read(); assert.ok(!result.truncated && !result.hasMore); return { header: reader.header, events: result.events } }
    finally { await reader.close() }
  }
  async function resumeParent() {
    await parent.whenIdle()
    const before = await cold(parent.id)
    await parents.at(-1).dispose()
    assert.equal(ctx.agents.get(parent.id), undefined)
    const resumed = await ctx.agents.resume({ resumeSessionId: parent.id, agentOptions: route })
    parents.push(resumed); assert.notEqual(parent, resumed.agent); parent = resumed.agent
    assert.deepEqual((await cold(parent.id)).events.slice(0, before.events.length), before.events, "恢复父会话保留真实历史")
    return parent
  }
  const log = async task => (await readFile(path.join(cwd, ".team-work/tasks", task, "journal.jsonl"), "utf8")).trim().split("\n").map(JSON.parse)
  const measure = (filter = () => true) => ({ ...requestLedger(rows.map(row => ({ ...row, role: roles.get(row.session) ?? row.session })), { [packageRoot]: "/FIXTURE-PACKAGE", [root]: "/FIXTURE-CELL" }, filter), externalRequests })
  return { ctx, root, cwd, home, get parent() { return parent }, next, user, call, tw, dispatch, end, cold, log, resumeParent, rows, roles, receipts, measure, close, setPhase: v => { phase = v }, errors }
}

// 旧公开接口仅是 P0 基线驱动，后续用相同业务文本与观测器替换入口为 ready/brief。
export async function prepare(h, { dual = false, long = false } = {}) {
  const name = "sample-task", raw = long ? SAMPLE.longRaw : SAMPLE.raw
  let q = await h.user(raw)
  ;({ q } = await h.call(q, "skill", { name: "team-work" }))
  ;({ q } = await h.tw(q, "help", ...(long ? ["open"] : [])))
  ;({ q } = await h.tw(q, "open", "--name", name, "--entry", "design", "--objective", SAMPLE.objective, "--raw-requirement", raw, "--expert-review", "skip"))
  ;({ q } = dual ? await h.tw(q, "plan", "--task", name, "--packages", JSON.stringify(SAMPLE.packages)) : await h.tw(q, "plan", "--task", name, "--path", "a.md"))
  const stopped = await h.dispatch(q, { task: name })
  const [card] = stopped.value.pendingDecisions.filter(c => c.kind === "intent")
  assert.ok(card); assert.equal(stopped.value.stop, "awaiting-user")
  // 合成 Human 按原卡实际签发的序号答复；呈示完整公开 facts 与原 choices，绝不以固定 1 冒充批准。
  const issued = (await h.log(name)).find(e => e.type === "decision-issued" && e.detail.decisionId === card.decisionId)
  assert.deepEqual(card.choices, issued.detail.choices.map(({ n, label, desc }) => ({ n, label, desc })))
  const choice = issued.detail.choices.find(c => c.grant === "accept-intake")
  assert.ok(choice)
  h.end(stopped.q, JSON.stringify(card))
  await h.parent.whenIdle()
  h.setPhase("first")
  q = await h.user(String(choice.n))
  const decided = await h.tw(q, "decide", "--task", name, "--decision-id", card.decisionId, "--choice", String(choice.n))
  return { name, q: decided.q, decided: decided.value }
}
export async function receive(h, name, d) {
  assert.equal(d.receiptVerified, true, JSON.stringify(d)); assert.ok(d.sessionId)
  const role = d.role === "owner" ? "owner" + (d.package ? "@" + d.package : "") : d.role
  const q = await h.next(d.sessionId, role)
  const frozen = (await h.log(name)).find(e => e.type === "dispatched" && e.detail.key === d.key).detail
  const full = [frozen.prompt, frozen.promptFull].filter(v => typeof v === "string")
  assert.equal(sha(frozen.prompt), frozen.promptDigest, "旧版冻结正文摘要对账")
  if (typeof frozen.promptFull === "string") assert.equal(sha(frozen.promptFull), frozen.promptFullDigest ?? frozen.promptDigest, "旧版全量正文摘要对账")
  const admitted = q.messages.filter(m => m.role === "user").flatMap(m => m.content ?? []).filter(b => b.type === "text" && full.includes(b.text))
  const matches = admitted.filter(b => b.text.split("\n")[0].includes("（key: " + d.key + "）"))
  assert.equal(matches.length, 1, "本轮正式正文只准入一次")
  const stored = await h.cold(d.sessionId)
  assert.equal(stored.header.parentSession, h.parent.id)
  assert.equal(stored.header.cwd, h.cwd)
  assert.ok(stored.events.some(e => e.type === "agent/inbox/spliced" && e.data.inserted?.some(m => m.content.some(b => b.type === "text" && full.includes(b.text)))))
  return { q, row: d, prompt: matches[0].text }
}
export async function ownerReport(h, name, member, file) {
  await writeFile(path.join(h.cwd, file), "合成登记材料：" + file)
  let { q } = await h.call(member.q, "skill", { name: "team-work" })
  const ret = await h.tw(q, "deliver", "--task", name, "--key", member.row.key, "--outcome", "delivered", "--summary", SAMPLE.report, "--path", file)
  assert.equal(ret.value.accepted, true)
  return ret
}
function assertNotEcho(result, members) {
  const strings = value => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : []
  const visible = strings(JSON.parse(textOf(result.visible)))
  for (const m of members) assert.ok(!visible.some(v => v.includes(m.prompt)), "Lead 正常回执不能回吐成员私有正文")
}

// 新版只替换实际公开入口，不重写业务过程或计量器；advance 必须返回真实已核收单回执 q/value/visible/rows。
// 不允许 Adapter 自造 readyRef、报告或成员正文；新格式的字段投影由 P3 通过这些回调提供。
export const oldDriver = {
  prepare,
  async advance(h, q, { name }) { const result = await h.dispatch(q, { task: name }); return { ...result, rows: result.value.dispatched } },
  receive,
  ownerReport,
  reportVersion: value => value.ver,
}
export async function single(t, root, { long = false, driver = oldDriver } = {}) {
  const h = await probeHost(t, root)
  const { name, q, decided } = await driver.prepare(h, { long })
  const sent = await driver.advance(h, q, { name, purpose: "single", facts: decided, brief: SAMPLE.briefs.single })
  assert.equal(sent.value.nextAction, "wait-children")
  assert.equal(sent.rows.length, 1)
  const owner = await driver.receive(h, name, sent.rows[0])
  assertNotEcho(sent, [owner])
  h.end(sent.q, waitText); await h.parent.whenIdle()
  const delivered = await driver.ownerReport(h, name, owner, "a.md")
  // Lead 首派已确认收单且停轮、成员真实登记当前提交；收账截至其交付回执可见，不混入随后独审推进。
  h.setPhase("after")
  h.end(delivered.q, SAMPLE.report)
  const settled = await h.next(h.parent.id)
  assert.ok(settled.messages.some(m => m.source?.kind === "subagent-settled" && m.source.senderSessionId === owner.row.sessionId))
  const scope = h.measure(r => r.phase !== "after"), suffix = h.measure(r => !["prepare", "after"].includes(r.phase))
  h.end(settled, "已收到正式交付。")
  await h.parent.whenIdle()
  const result = { scope, suffix, receipts: h.receipts, receipt: jsonBytes(sent.value), delivered: jsonBytes(delivered.value) }
  await h.close()
  return result
}

export async function dual(t, root, { cold = false, driver = oldDriver } = {}) {
  const h = await probeHost(t, root)
  const { name, q, decided } = await driver.prepare(h, { dual: true })
  const first = await driver.advance(h, q, { name, purpose: "both", facts: decided, brief: SAMPLE.briefs.both })
  assert.equal(first.value.nextAction, "wait-children")
  assert.equal(first.rows.length, 2)
  const [a, b] = await Promise.all(["a", "b"].map(id => driver.receive(h, name, first.rows.find(d => d.package === id))))
  assert.notEqual(a.row.sessionId, b.row.sessionId); assertNotEcho(first, [a, b])
  h.end(first.q, waitText); await h.parent.whenIdle()
  h.setPhase("owners")
  const ar = await driver.ownerReport(h, name, a, "a.md"), br = await driver.ownerReport(h, name, b, "b.md")
  h.end(ar.q, SAMPLE.report)
  // 保留真实先到通知，等待后一个；不靠人工拼接或假定宿主总是合并双通知。
  let lead = await h.next(h.parent.id)
  assert.ok(lead.messages.some(m => m.source?.kind === "subagent-settled" && m.source.senderSessionId === a.row.sessionId))
  h.end(lead, "甲包实际交付已收，等待乙包结束。")
  await h.parent.whenIdle()
  h.end(br.q, SAMPLE.report)
  lead = await h.next(h.parent.id)
  assert.ok(lead.messages.some(m => m.source?.kind === "subagent-settled" && m.source.senderSessionId === b.row.sessionId))
  h.setPhase("review")
  let facts
  if (cold) {
    h.end(lead, "两包均已交付，后续从真实状态取证。")
    await h.resumeParent()
    lead = await h.user("请继续独立核验，以已登记材料为准。")
    const before = await h.log(name)
    ;({ q: lead, value: facts } = await h.tw(lead, "status", name))
    assert.deepEqual(await h.log(name), before, "冷 Lead 取数是只读事实")
  }
  const reviewBatch = await driver.advance(h, lead, { name, purpose: "review", facts, brief: SAMPLE.briefs.review })
  assert.equal(reviewBatch.value.nextAction, "wait-children")
  assert.equal(reviewBatch.rows.length, 1)
  const reviewer = await driver.receive(h, name, reviewBatch.rows[0])
  assert.equal(reviewer.row.role, "challenger"); assert.notEqual(reviewer.row.sessionId, a.row.sessionId); assert.notEqual(reviewer.row.sessionId, b.row.sessionId)
  assert.ok(reviewer.prompt.includes("a.md") && reviewer.prompt.includes("b.md") && reviewer.prompt.includes(SAMPLE.report), "组合独审实际收到甲乙原材料及摘要")
  assertNotEcho(reviewBatch, [reviewer]); h.end(reviewBatch.q, waitText); await h.parent.whenIdle()
  let rq = reviewer.q
  ;({ q: rq } = await h.call(rq, "skill", { name: "team-work" }))
  ;({ q: rq } = await h.tw(rq, "help", "review"))
  const findings = statement => JSON.stringify([{ severity: "risk", disposition: "must-fix", scope: { kind: "packages", ids: ["a"] }, statement }])
  const review = (request, statement, summary) => h.tw(request, "review", "--task", name, "--key", reviewer.row.key, "--recommendation", "rework", "--summary", summary, "--findings", findings(statement))
  const aBytes = await readFile(path.join(h.cwd, "a.md")), bBytes = await readFile(path.join(h.cwd, "b.md"))
  const r1 = await review(rq, "甲包应补样本", "核验发现甲包需补记录。")
  const r2 = await review(r1.q, SAMPLE.finding, SAMPLE.finalFinding)
  assert.equal(r1.value.accepted, true); assert.equal(r2.value.accepted, true)
  assert.equal(driver.reportVersion(r2.value), driver.reportVersion(r1.value) + 1, "同 key 同材料字节意见更正是新报告版")
  assert.deepEqual(await readFile(path.join(h.cwd, "a.md")), aBytes); assert.deepEqual(await readFile(path.join(h.cwd, "b.md")), bBytes)
  h.end(r2.q, SAMPLE.finalFinding)
  lead = await h.next(h.parent.id)
  h.setPhase("rework")
  facts = undefined
  let terminalBytes = null
  if (cold) {
    h.end(lead, "独审已登记，按实际更正版取证。")
    await h.resumeParent()
    lead = await h.user("请按已登记的确切返工意见继续。")
    const before = await h.log(name)
    ;({ q: lead, value: facts } = await h.tw(lead, "status", name))
    assert.deepEqual(await h.log(name), before)
    // 新终端进程不借已运行宿主内存或口头总结。只读输出另计（不是模型请求）。
    const terminal = spawnSync(process.execPath, [path.join(root, "bin/tw.mjs"), "status", name], { cwd: h.cwd, env: { ...process.env, TW_PROJECT_ROOT: h.cwd }, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 })
    assert.equal(terminal.status, 0, terminal.stderr + terminal.stdout)
    good(JSON.parse(terminal.stdout)); assert.deepEqual(await h.log(name), before)
    terminalBytes = bytes(terminal.stdout)
  }
  const retry = await driver.advance(h, lead, { name, purpose: "rework", facts, brief: SAMPLE.briefs.rework })
  assert.equal(retry.value.nextAction, "wait-children", JSON.stringify(retry.value))
  assert.equal(retry.rows.length, 1, "只返工甲包")
  const reworked = await driver.receive(h, name, retry.rows[0])
  assert.equal(reworked.row.package, "a"); assert.equal(reworked.row.sessionId, a.row.sessionId, "实际原会话返工，不另建甲或重派乙")
  assert.ok(reworked.prompt.includes(SAMPLE.finding)); assert.ok(!reworked.prompt.includes("甲包应补样本"), "冻结返工单选择更正后的实际意见")
  assert.ok(reworked.q.messages.some(m => m.content?.some(b => b.text === a.prompt)), "原会话实际重放旧派单")
  assert.deepEqual(await readFile(path.join(h.cwd, "b.md")), bBytes)
  assertNotEcho(retry, [reworked]); h.end(retry.q, waitText); await h.parent.whenIdle()
  const result = { scope: h.measure(), suffix: h.measure(r => r.phase !== "prepare"), receipts: h.receipts, terminalBytes }
  await h.close()
  return result
}

// 实测静态 B：不使用模型，不访问个人规则。旧协议从固定发布副本加载。
export async function staticBytes(root) {
  const { getHelp } = await importFile(path.join(root, "runtime-v3/help/index.mjs"))
  const { nativeDescription } = await importFile(path.join(root, "runtime-v3/help/content.mjs"))
  const { nativeParameters } = await importFile(path.join(root, "runtime-v3/help/contract.mjs"))
  const { resolveMemberRules, composeMemberRules, resolveLeadRules, resolveLeadGeneralRules, lockedWorkflowContract } = await importFile(path.join(root, "runtime-v3/rules.mjs"))
  const options = { packageRoot: root, projectRoot: null, userRulesRoot: null }
  const help = { root: jsonBytes(await getHelp({ kind: "root" }, options)) }
  for (const command of ["open", "intent", "plan", "decide", "deliver", "review", "status", "gate", "roles", "route", "restore", "refresh-artifacts", "retire", "release-writer", "archive", "agent-map", "dispatch-plan", "models", "init", "dispatch-abort", "migrate"]) {
    const value = await getHelp({ kind: "command", command }, options); assert.equal(value.complete, true); help[command] = jsonBytes(value)
  }
  help["tw-dispatch"] = jsonBytes(await getHelp({ kind: "topic", topic: "tw-dispatch" }, options))
  const native = { system: bytes(nativeDescription("system", options).description) }
  for (const name of ["tw", "tw-dispatch"]) {
    const d = nativeDescription(name, options)
    native[name] = [bytes(d.description), jsonBytes(nativeParameters(name, d.parameterDescriptions)), jsonBytes(d.outputDescriptions)]
  }
  const rules = {}
  for (const teamScene of ["design", "implementation", "code-review"]) {
    rules[teamScene] = {}
    for (const role of ["owner", "challenger", "expert"]) rules[teamScene][role] = bytes(composeMemberRules(await resolveMemberRules({ ...options, teamScene, role })))
  }
  const lead = { general: bytes((await resolveLeadGeneralRules(options)).text) }
  for (const kind of ["dispatch", "decision", "progress"]) lead[kind] = bytes((await resolveLeadRules({ ...options, kind })).map(x => x.text.trim()).filter(Boolean).join("\n\n"))
  const fixed = Object.fromEntries(["owner", "challenger", "expert"].map(role => [role, bytes(lockedWorkflowContract(role, { modern: true }))]))
  return { help, native, rules, lead, fixed, skill: (await readFile(path.join(root, "skills/team-work-v3/SKILL.md"))).length, oldReference: (await readFile(path.join(root, "skills/team-work-v3/references/dsh-orchestration.md"))).length }
}



// 旧格式 2 原合成夹具的压缩数据已在仓库存在；只取冻结版本的字面数据，避免复制 24 KB 或加载当前新实现。
// 无 Git 的候选可提供带旧 tests/support/v3-fixtures.mjs 的 TWR_SLIM_BASELINE_ROOT；若未附带，使用在场的同一原数据并严格核 SHA。
export async function seedHistoryFixtures(packageRoot, projectRoot) {
  let source
  for (const root of [packageRoot, process.env.TWR_SLIM_BASELINE_ROOT, repo].filter(Boolean)) {
    try { source = await readFile(path.join(root, "tests/support/v3-fixtures.mjs"), "utf8"); break }
    catch (e) { if (e.code !== "ENOENT") throw e }
  }
  assert.ok(source, "缺失原格式 2 合成夹具")
  const encoded = source.match(/const FORMAT2_HISTORY\s*=\s*\[([\s\S]*?)\]\.join\(/)?.[1]
  assert.ok(encoded, "缺失冻结的格式 2 字面数据")
  const data = gunzipSync(Buffer.from([...encoded.matchAll(/"([A-Za-z0-9+/=]+)"/g)].map(m => m[1]).join(""), "base64"))
  assert.equal(sha(data), "e71260ad985838636d9b8d07f583341c031a5689e7390b2a0fee566e39acbfe9")
  const { journal, scope } = JSON.parse(data.toString("utf8"))
  assert.equal(scope.intakeVersion, 2)
  const root = path.join(projectRoot, ".team-work/tasks")
  const format2 = path.join(root, "format2-history"), legacy = path.join(root, "history-only")
  await mkdir(format2, { recursive: true }); await mkdir(legacy, { recursive: true })
  await writeFile(path.join(format2, "scope.json"), JSON.stringify(scope), { flag: "wx" })
  await writeFile(path.join(format2, "journal.jsonl"), journal.map(e => JSON.stringify(e)).join("\n") + "\n", { flag: "wx" })
  await writeFile(path.join(legacy, "scope.json"), JSON.stringify({ entry: "design", completion: { mode: "through-stage", stage: "design" } }), { flag: "wx" })
  await writeFile(path.join(legacy, "intent.json"), JSON.stringify({ objective: "旧合成目标" }), { flag: "wx" })
  await writeFile(path.join(legacy, "journal.jsonl"), JSON.stringify({ type: "task-opened", seq: 1, detail: { name: "history-only", objective: "旧合成目标", entry: "design" } }) + "\n", { flag: "wx" })
  return { format2, legacy }
}
async function verifyHistoricalFixtures(h, packageRoot, name) {
  await seedHistoryFixtures(packageRoot, h.cwd)
  const root = path.join(h.cwd, ".team-work/tasks")
  const fixtureRows = {}
  for (const task of [name, "format2-history", "history-only"]) {
    const before = await manifestRows(root, [task])
    const cli = command => {
      const result = spawnSync(process.execPath, [path.join(packageRoot, "bin/tw.mjs"), command, task], { cwd: h.cwd, env: { ...process.env, TW_PROJECT_ROOT: h.cwd }, encoding: "utf8" })
      assert.equal(result.status, 0, result.stdout + result.stderr)
      return good(JSON.parse(result.stdout))
    }
    const status = cli("status"); cli("gate")
    if (task === name) assert.equal((await json(path.join(root, task, "scope.json"))).intakeVersion, 3)
    else if (task === "format2-history") { assert.equal(status.status, "format-read-only"); assert.equal(status.intakeVersion, 2) }
    else assert.equal(status.status, "history-only")
    assert.deepEqual(await manifestRows(root, [task]), before, "历史只读查询保留原全部字节")
    fixtureRows[task] = summaryRows(before)
  }
  return fixtureRows
}

// 接缝试验不进入旧版成本基线：只在隔离宿主添加观察/演示回调，不改变生产 freeze 或通知调度。
async function hookProbe(t, packageRoot) {
  const h = await probeHost(t, packageRoot, { customized: true })
  const { resolveMemberRules, composeMemberRules, resolveLeadGeneralRules, resolveLeadRules } = await importFile(path.join(packageRoot, "runtime-v3/rules.mjs"))
  const options = { packageRoot, projectRoot: h.cwd, userRulesRoot: path.join(h.home, ".team-work/rules") }
  const members = await resolveMemberRules({ ...options, role: "owner", teamScene: "design" })
  const merged = composeMemberRules(members)
  assert.match(merged, /公共层样例：核对原借还记录。/)
  assert.match(merged, /项目追加样例：分类标识要可查。/)
  assert.notEqual(merged, composeMemberRules(await resolveMemberRules({ ...options, projectRoot: null, userRulesRoot: null, role: "owner", teamScene: "design" })))
  const general = (await resolveLeadGeneralRules(options)).text
  const dispatchRules = (await resolveLeadRules({ ...options, kind: "dispatch" })).map(x => x.text.trim()).join("\n\n")
  assert.ok(general.includes("项目 Lead 样例：按原选择登记。"))
  let currentLeadRule = general
  // 真实 SystemPrompt 的 Agent scoped context，不注册全局请求拦截；只对该父会话生效。
  const offContext = h.parent.ctx.systemPrompt.context({ name: "sample-twr-lead-point", order: 210, interpolate: false, text: () => currentLeadRule })
  const leadContexts = q => q.messages.flatMap(m => m.source?.kind === "runtime-context" ? m.source.sections?.filter(x => x.name === "sample-twr-lead-point").map(x => ({ id: m.id, text: x.text })) ?? [] : [])
  const beforeStart = []
  const original = h.ctx.subagents.startActivation.bind(h.ctx.subagents)
  h.ctx.subagents.startActivation = async spec => {
    // 先核实体正文和真实三层输出，再调用原宿主创建入口；不修改已冻结正文/摘要。
    assert.equal(spec.parent.id, h.parent.id)
    assert.equal(spec.prompt.length, 1)
    assert.equal(count(spec.prompt[0].text, merged), 1)
    beforeStart.push({ childId: spec.childId, text: spec.prompt[0].text })
    return original(spec)
  }
  const { name, q } = await prepare(h)
  assert.deepEqual(leadContexts(q).map(c => c.text), [general], "同值 runtime-context 不重复产生历史消息")
  assert.ok(h.rows.filter(r => r.session === h.parent.id).every(r => leadContexts(r).length === 1), "各已有请求回放同一上下文消息，不为每步新建")
  currentLeadRule = dispatchRules
  const sent = await h.dispatch(q, { task: name })
  assert.equal(sent.value.nextAction, "wait-children")
  const owner = await receive(h, name, sent.value.dispatched[0])
  assert.deepEqual(beforeStart.map(x => x.childId), [owner.row.sessionId]); assert.equal(beforeStart[0].text, owner.prompt)
  assert.deepEqual(leadContexts(sent.q).map(c => c.text), [general, dispatchRules], "时点变化实际生成一次新快照，旧历史未凭空消失")
  assert.deepEqual(leadContexts(owner.q), [], "Lead 上下文不泄露给成员")
  assertNotEcho(sent, [owner])
  h.end(sent.q, waitText); await h.parent.whenIdle()
  const result = await ownerReport(h, name, owner, "a.md")
  const currentLog = await h.log(name)
  const committed = currentLog.find(e => e.type === "report-committed" && e.detail.reportId === result.value.reportId && e.detail.ver === result.value.ver)
  assert.ok(committed, "必须存在实际报告提交，不能沿口头结束语伪造就绪")
  const proof = []
  // 已存在的父级 pre-step 只接当前这次真实 subagent-settled 消息；状态来自当前权威日志及旧版公开只读 status。
  // 这里证明宿主能附带真实事实，不把探针投影称作尚未实施的 lease/1 readyRef。
  const offWake = h.parent.ctx.on("agent/pre-step", async (proposed, next) => {
    const accepted = await next()
    const notice = proposed.messages.find(m => m.source?.kind === "subagent-settled" && m.source?.senderSessionId === owner.row.sessionId)
    if (!notice || accepted.kind !== "enter") return accepted
    const before = await h.log(name)
    const value = good(await h.ctx.tools.get("tw", h.parent).execute({ args: ["status", name] }, { agent: h.parent, signal: proposed.signal }))
    assert.deepEqual(await h.log(name), before, "只读取就绪依据未产生业务写入")
    assert.equal(value.wave.role, "challenger", JSON.stringify(value.wave))
    assert.equal(value.wave.state, "pending")
    const report = value.reports.find(r => r.reportId === committed.detail.reportId && r.ver === committed.detail.ver)
    assert.ok(report)
    const data = { stage: value.stage, wave: value.wave, report: report.reportId + "@" + report.ver, summary: committed.detail.payload.summary, paths: committed.detail.files.map(f => f.path) }
    const attached = "就绪事实探针（实际原报告）：" + JSON.stringify(data)
    proof.push({ notice, attached, data })
    return { ...accepted, messages: accepted.messages.map(m => m.id === notice.id ? { ...m, content: [...m.content, textBlock(attached)] } : m) }
  })
  h.end(result.q, SAMPLE.report)
  const wake = await h.next(h.parent.id)
  assert.equal(proof.length, 1)
  const was = proof[0]
  const actual = wake.messages.find(m => m.id === was.notice.id)
  assert.ok(actual, "原父级唤醒输入实际入模")
  assert.deepEqual(actual.source, was.notice.source)
  assert.deepEqual(actual.content, [...was.notice.content, textBlock(was.attached)], "原通知不丢且就绪块随同一真实请求进入")
  assert.deepEqual(was.data.paths, ["a.md"])
  assert.equal(was.data.summary, SAMPLE.report)
  assert.deepEqual(await h.log(name), currentLog, "唤醒没有提前派单、签发或改报告")
  // 再一次正常既有工具步骤：仅历史回放、不新增就绪通知/同值时点上下文。
  const queried = await h.tw(wake, "status", name)
  assert.equal(proof.length, 1); assert.equal(queried.q.messages.filter(m => m.id === actual.id).length, 1)
  assert.equal(leadContexts(queried.q).length, 2)
  const saved = await h.cold(h.parent.id)
  assert.ok(saved.events.some(e => e.type === "user/message" && e.data.id === actual.id && e.data.content.some(b => b.text === was.attached)), "附带事实真实持久化到父会话")
  h.end(queried.q, "已读取实际材料版本，等待下一阶段安排。")
  await h.parent.whenIdle()
  offWake(); offContext()
  const history = await verifyHistoricalFixtures(h, packageRoot, name)
  const resultBytes = { history, hook: "实际父级 scoped context/pre-step", memberMergedBytes: bytes(merged), memberPromptBytes: bytes(owner.prompt), generalBytes: bytes(general), dispatchRuleBytes: bytes(dispatchRules), attachedReadyEvidenceBytes: bytes(was.attached), noticeAddedBytes: jsonBytes(actual) - jsonBytes(was.notice), ruleMessageBytes: sent.q.messages.filter(m => m.source?.sections?.some(x => x.name === "sample-twr-lead-point")).map(jsonBytes), localRequests: h.rows.length, externalRequests: h.measure().externalRequests }
  t.diagnostic(JSON.stringify(resultBytes))
  await h.close()
  return resultBytes
}

// 以下为两次独立同端点实跑一致的旧版采样（Node 24.15.0、真实 DSH 0.2.2-rc.5，所有请求仅本地 ProbeAdapter）。
// whole 含前置 Skill/help/开单/计划/呈卡；suffix 从真实用户答卡后的请求开始，同时计前史实际重放。
// raw 字段保留原采样值，归一值按 /FIXTURE-PACKAGE、/FIXTURE-CELL 跨临时物理根复验；不是 token 或计费。
export const BASELINE_REQUEST_COLUMNS = ["phase","I","rawI","assembled","rawAssembled","O","toolResult","unique","replay","schemas","toolHistory","dispatch","dispatchText","bySource"]
export const BASELINE_RECEIPT_COLUMNS = ["role","phase","command","compact","nativeText","nativeMessage","leadRule"]
export const SLIM_BASELINE = Object.freeze({
  host: { version: HOST_VERSION, files: 20666, bytes: 423537138, digest: "64a22dc42ee1ba9677a9f483a976992359b9e1fc7951d9829c83783cff2ceda6" },
  product: {"files":103,"bytes":1758252,"digest":"2c05294e54d5b5d368e9f62e9cd5af5c629e0e4138ffbef571a1442338b5391a"},
  dependencies: {"files":40,"bytes":207052,"digest":"df4fccd20da8771583aa65efac7234f81703fda9809bfa6a352a873761e093bb"},
  static: {
    "help": {"root":2682,"open":10446,"intent":11523,"plan":12184,"decide":8372,"deliver":7993,"review":10149,"status":1117,"gate":1274,"roles":6466,"route":4278,"restore":4376,"refresh-artifacts":5687,"retire":4313,"release-writer":3787,"archive":2632,"agent-map":2492,"dispatch-plan":1505,"models":2537,"init":2005,"dispatch-abort":2703,"migrate":1165,"tw-dispatch":6073},
    "native": {"system":1315,"tw":[205,299,163],"tw-dispatch":[234,272,2567]},
    "rules": {"design":{"owner":7674,"challenger":9575,"expert":7542},"implementation":{"owner":4575,"challenger":5989,"expert":3865},"code-review":{"owner":4810,"challenger":6728,"expert":5165}},
    "lead": {"general":4328,"dispatch":230,"decision":1093,"progress":344},
    "fixed": {"owner":1817,"challenger":1989,"expert":1993},
    "skill": 8178,
    "oldReference": 28909,
  },
  hook: {"history":{"sample-task":{"files":8,"bytes":91156,"digest":"093ec293bd72ca49888b79c76eef9c2cd73f5b4cd883e266637be583b1f2b4e1"},"format2-history":{"files":2,"bytes":111313,"digest":"2bb1e85fe3a762e209751671a71631c7efdc1b2b66b69825923238d387e4e097"},"history-only":{"files":3,"bytes":215,"digest":"a622857c6a621ce45cf9c9c040b8b5a12c9ed503f9fe6a16a8cf9f4a68fc8636"}},"hook":"实际父级 scoped context/pre-step","memberMergedBytes":6275,"memberPromptBytes":9828,"generalBytes":4372,"dispatchRuleBytes":230,"attachedReadyEvidenceBytes":218,"noticeAddedBytes":276,"ruleMessageBytes":[9934,1674],"localRequests":14,"externalRequests":0},
  scenarios: {
    "warm-short": {
      whole: {"requests":12,"I":308228,"rawI":308916,"assembled":308678,"rawAssembled":309366,"O":6771,"toolResult":157406,"unique":33777,"replay":123629,"schemas":17268,"toolHistory":17592,"dispatch":35466,"dispatchText":33681},
      suffix: {"requests":6,"I":193330,"rawI":193698,"assembled":193564,"rawAssembled":193932,"O":444,"toolResult":87757,"unique":11443,"replay":76314,"schemas":8634,"toolHistory":8796,"dispatch":35466,"dispatchText":33681},
      roles: {"lead":{"requests":9,"I":231734,"rawI":232222,"assembled":232085,"rawAssembled":232573,"O":6540,"toolResult":139095,"unique":24252,"replay":114843,"schemas":12951,"toolHistory":13194,"dispatch":0,"dispatchText":0},"owner":{"requests":3,"I":76494,"rawI":76694,"assembled":76593,"rawAssembled":76793,"O":231,"toolResult":18311,"unique":9525,"replay":8786,"schemas":4317,"toolHistory":4398,"dispatch":35466,"dispatchText":33681}},
      suffixRoles: {"lead":{"requests":3,"I":116836,"rawI":117004,"assembled":116971,"rawAssembled":117139,"O":213,"toolResult":69446,"unique":1918,"replay":67528,"schemas":4317,"toolHistory":4398,"dispatch":0,"dispatchText":0},"owner":{"requests":3,"I":76494,"rawI":76694,"assembled":76593,"rawAssembled":76793,"O":231,"toolResult":18311,"unique":9525,"replay":8786,"schemas":4317,"toolHistory":4398,"dispatch":35466,"dispatchText":33681}},
      steps: {
        "lead": [
          ["prepare",6721,6761,6752,6792,44,0,0,0,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538}],
          ["prepare",15779,15835,15812,15868,38,8786,8786,0,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["prepare",19075,19131,19110,19166,283,11816,3030,8786,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":538,"result/skill":8786,"result/tw/help":3030}],
          ["prepare",20812,20868,20849,20905,77,13022,1206,11816,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":1069,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206}],
          ["prepare",21794,21850,21833,21889,52,13691,669,13022,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":1382,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":669}],
          ["prepare",30717,30773,30758,30814,5833,22334,8643,13691,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":1662,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":669,"result/tw-dispatch":8643}],
          ["first",37804,37860,37847,37903,110,22334,0,22334,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":8626,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":669,"result/tw-dispatch":8643}],
          ["first",38680,38736,38725,38781,52,22860,526,22334,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":8976,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":669,"result/tw-dispatch":8643,"result/tw/decide":526}],
          ["first",40352,40408,40399,40455,51,24252,1392,22860,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":9256,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":669,"result/tw-dispatch":10035,"result/tw/decide":526}],
        ],
        "owner": [
          ["first",19076,19132,19107,19163,44,0,0,0,1439,1466,11822,11227,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11822,"user/runtime-context":1772,"user/skill-catalog":2538}],
          ["first",28134,28206,28167,28239,163,8786,8786,0,1439,1466,11822,11227,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11822,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["first",29284,29356,29319,29391,24,9525,739,8786,1439,1466,11822,11227,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11822,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":683,"result/skill":8786,"result/tw/deliver":739}],
        ],
      },
      receipts: [
        ["lead","prepare","skill",8355,8528,8802,0],
        ["lead","prepare","help",2682,2682,3030,0],
        ["lead","prepare","open",858,858,1206,0],
        ["lead","prepare","plan",387,387,669,0],
        ["lead","prepare","tw-dispatch",7399,7399,8643,1195],
        ["lead","first","decide",254,254,526,0],
        ["lead","first","tw-dispatch",1058,1058,1392,230],
        ["owner","first","skill",8355,8528,8802,0],
        ["owner","first","deliver",443,443,739,0],
      ],
      terminalBytes: null, externalRequests: 0,
    },
    "warm-long": {
      whole: {"requests":12,"I":799321,"rawI":800009,"assembled":799771,"rawAssembled":800459,"O":41122,"toolResult":286285,"unique":59621,"replay":226664,"schemas":17268,"toolHistory":17592,"dispatch":86982,"dispatchText":84684},
      suffix: {"requests":6,"I":477979,"rawI":478347,"assembled":478213,"rawAssembled":478581,"O":444,"toolResult":165289,"unique":11443,"replay":153846,"schemas":8634,"toolHistory":8796,"dispatch":86982,"dispatchText":84684},
      roles: {"lead":{"requests":9,"I":671311,"rawI":671799,"assembled":671662,"rawAssembled":672150,"O":40891,"toolResult":267974,"unique":50096,"replay":217878,"schemas":12951,"toolHistory":13194,"dispatch":0,"dispatchText":0},"owner":{"requests":3,"I":128010,"rawI":128210,"assembled":128109,"rawAssembled":128309,"O":231,"toolResult":18311,"unique":9525,"replay":8786,"schemas":4317,"toolHistory":4398,"dispatch":86982,"dispatchText":84684}},
      suffixRoles: {"lead":{"requests":3,"I":349969,"rawI":350137,"assembled":350104,"rawAssembled":350272,"O":213,"toolResult":146978,"unique":1918,"replay":145060,"schemas":4317,"toolHistory":4398,"dispatch":0,"dispatchText":0},"owner":{"requests":3,"I":128010,"rawI":128210,"assembled":128109,"rawAssembled":128309,"O":231,"toolResult":18311,"unique":9525,"replay":8786,"schemas":4317,"toolHistory":4398,"dispatch":86982,"dispatchText":84684}},
      steps: {
        "lead": [
          ["prepare",23893,23933,23924,23964,44,0,0,0,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":17384,"user/runtime-context":1027,"user/skill-catalog":2538}],
          ["prepare",32951,33007,32984,33040,45,8786,8786,0,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":17384,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["prepare",44757,44813,44792,44848,17455,20317,11531,8786,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":17384,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":547,"result/skill":8786,"result/tw/help/open":11531}],
          ["prepare",63837,63893,63874,63930,77,21523,1206,20317,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":17384,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":18421,"result/skill":8786,"result/tw/help/open":11531,"result/tw/open":1206}],
          ["prepare",64819,64875,64858,64914,52,22192,669,21523,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":17384,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":18734,"result/skill":8786,"result/tw/help/open":11531,"result/tw/open":1206,"result/tw/plan":669}],
          ["prepare",91085,91141,91126,91182,23005,48178,25986,22192,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":17384,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":19014,"result/skill":8786,"result/tw/help/open":11531,"result/tw/open":1206,"result/tw/plan":669,"result/tw-dispatch":25986}],
          ["first",115515,115571,115558,115614,110,48178,0,48178,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":17507,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":43321,"result/skill":8786,"result/tw/help/open":11531,"result/tw/open":1206,"result/tw/plan":669,"result/tw-dispatch":25986}],
          ["first",116391,116447,116436,116492,52,48704,526,48178,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":17507,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":43671,"result/skill":8786,"result/tw/help/open":11531,"result/tw/open":1206,"result/tw/plan":669,"result/tw-dispatch":25986,"result/tw/decide":526}],
          ["first",118063,118119,118110,118166,51,50096,1392,48704,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":17507,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":43951,"result/skill":8786,"result/tw/help/open":11531,"result/tw/open":1206,"result/tw/plan":669,"result/tw-dispatch":27378,"result/tw/decide":526}],
        ],
        "owner": [
          ["first",36248,36304,36279,36335,44,0,0,0,1439,1466,28994,28228,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":28994,"user/runtime-context":1772,"user/skill-catalog":2538}],
          ["first",45306,45378,45339,45411,163,8786,8786,0,1439,1466,28994,28228,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":28994,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["first",46456,46528,46491,46563,24,9525,739,8786,1439,1466,28994,28228,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":28994,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":683,"result/skill":8786,"result/tw/deliver":739}],
        ],
      },
      receipts: [
        ["lead","prepare","skill",8355,8528,8802,0],
        ["lead","prepare","help",10446,10446,11531,0],
        ["lead","prepare","open",858,858,1206,0],
        ["lead","prepare","plan",387,387,669,0],
        ["lead","prepare","tw-dispatch",24571,24571,25986,1195],
        ["lead","first","decide",254,254,526,0],
        ["lead","first","tw-dispatch",1058,1058,1392,230],
        ["owner","first","skill",8355,8528,8802,0],
        ["owner","first","deliver",443,443,739,0],
      ],
      terminalBytes: null, externalRequests: 0,
    },
    "dual-direct": {
      whole: {"requests":26,"I":879333,"rawI":880933,"assembled":880359,"rawAssembled":881959,"O":10230,"toolResult":410201,"unique":71092,"replay":339109,"schemas":37414,"toolHistory":38116,"dispatch":171321,"dispatchText":163253},
      suffix: {"requests":20,"I":761156,"rawI":762436,"assembled":761966,"rawAssembled":763246,"O":1715,"toolResult":337783,"unique":46178,"replay":291605,"schemas":28780,"toolHistory":29320,"dispatch":171321,"dispatchText":163253},
      roles: {"lead":{"requests":14,"I":496330,"rawI":497098,"assembled":496946,"rawAssembled":497714,"O":8982,"toolResult":292124,"unique":30077,"replay":262047,"schemas":20146,"toolHistory":20524,"dispatch":0,"dispatchText":0},"owner@a":{"requests":4,"I":119110,"rawI":119398,"assembled":119246,"rawAssembled":119534,"O":231,"toolResult":27836,"unique":9525,"replay":18311,"schemas":5756,"toolHistory":5864,"dispatch":60417,"dispatchText":57694},"owner@b":{"requests":3,"I":76992,"rawI":77192,"assembled":77091,"rawAssembled":77291,"O":231,"toolResult":18311,"unique":9525,"replay":8786,"schemas":4317,"toolHistory":4398,"dispatch":35964,"dispatchText":34164},"challenger":{"requests":5,"I":186901,"rawI":187245,"assembled":187076,"rawAssembled":187420,"O":786,"toolResult":71930,"unique":21965,"replay":49965,"schemas":7195,"toolHistory":7330,"dispatch":74940,"dispatchText":71395}},
      suffixRoles: {"lead":{"requests":8,"I":378153,"rawI":378601,"assembled":378553,"rawAssembled":379001,"O":467,"toolResult":219706,"unique":5163,"replay":214543,"schemas":11512,"toolHistory":11728,"dispatch":0,"dispatchText":0},"owner@a":{"requests":4,"I":119110,"rawI":119398,"assembled":119246,"rawAssembled":119534,"O":231,"toolResult":27836,"unique":9525,"replay":18311,"schemas":5756,"toolHistory":5864,"dispatch":60417,"dispatchText":57694},"owner@b":{"requests":3,"I":76992,"rawI":77192,"assembled":77091,"rawAssembled":77291,"O":231,"toolResult":18311,"unique":9525,"replay":8786,"schemas":4317,"toolHistory":4398,"dispatch":35964,"dispatchText":34164},"challenger":{"requests":5,"I":186901,"rawI":187245,"assembled":187076,"rawAssembled":187420,"O":786,"toolResult":71930,"unique":21965,"replay":49965,"schemas":7195,"toolHistory":7330,"dispatch":74940,"dispatchText":71395}},
      steps: {
        "lead": [
          ["prepare",6721,6761,6752,6792,44,0,0,0,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538}],
          ["prepare",15779,15835,15812,15868,38,8786,8786,0,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["prepare",19075,19131,19110,19166,283,11816,3030,8786,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":538,"result/skill":8786,"result/tw/help":3030}],
          ["prepare",20812,20868,20849,20905,276,13022,1206,11816,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":1069,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206}],
          ["prepare",22238,22294,22277,22333,52,13880,858,13022,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":1637,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858}],
          ["prepare",33552,33608,33593,33649,7822,24914,11034,13880,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":1917,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":11034}],
          ["first",43030,43086,43073,43129,110,24914,0,24914,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":11272,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":11034}],
          ["first",43906,43962,43951,44007,52,25440,526,24914,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":11622,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":11034,"result/tw/decide":526}],
          ["first",46043,46099,46090,46146,51,27297,1857,25440,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":11902,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":12891,"result/tw/decide":526}],
          ["owners",46792,46848,46841,46897,48,27297,0,27297,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":12132,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":12891,"result/tw/decide":526,"user/subagent-settled":519}],
          ["owners",47538,47594,47589,47645,52,27297,0,27297,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":12359,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":12891,"result/tw/decide":526,"user/subagent-settled":1038}],
          ["review",49213,49269,49266,49322,51,28692,1395,27297,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":12639,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":14286,"result/tw/decide":526,"user/subagent-settled":1038}],
          ["review",49983,50039,50038,50094,52,28692,0,28692,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":12869,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":14286,"result/tw/decide":526,"user/subagent-settled":1578}],
          ["rework",51648,51704,51705,51761,51,30077,1385,28692,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":13149,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":15671,"result/tw/decide":526,"user/subagent-settled":1578}],
        ],
        "owner@a": [
          ["first",19242,19298,19273,19329,44,0,0,0,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538}],
          ["owners",28300,28372,28333,28405,163,8786,8786,0,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["owners",29450,29522,29485,29557,24,9525,739,8786,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":683,"result/skill":8786,"result/tw/deliver":739}],
          ["rework",42118,42206,42155,42243,0,9525,0,9525,1439,1466,24453,23530,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":24453,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":886,"result/skill":8786,"result/tw/deliver":739}],
        ],
        "owner@b": [
          ["first",19242,19298,19273,19329,44,0,0,0,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538}],
          ["owners",28300,28372,28333,28405,163,8786,8786,0,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["owners",29450,29522,29485,29557,24,9525,739,8786,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":683,"result/skill":8786,"result/tw/deliver":739}],
        ],
        "challenger": [
          ["review",22242,22298,22273,22329,44,0,0,0,1439,1466,14988,14279,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":14988,"user/runtime-context":1772,"user/skill-catalog":2538}],
          ["review",31300,31372,31333,31405,47,8786,8786,0,1439,1466,14988,14279,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":14988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["review",42926,42998,42961,43033,316,20135,11349,8786,1439,1466,14988,14279,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":14988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":549,"result/skill":8786,"result/tw/help/review":11349}],
          ["review",44443,44515,44480,44552,334,21044,909,20135,1439,1466,14988,14279,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":14988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":1157,"result/skill":8786,"result/tw/help/review":11349,"result/tw/review":909}],
          ["review",45990,46062,46029,46101,45,21965,921,21044,1439,1466,14988,14279,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":14988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":1783,"result/skill":8786,"result/tw/help/review":11349,"result/tw/review":1830}],
        ],
      },
      receipts: [
        ["lead","prepare","skill",8355,8528,8802,0],
        ["lead","prepare","help",2682,2682,3030,0],
        ["lead","prepare","open",858,858,1206,0],
        ["lead","prepare","plan",546,546,858,0],
        ["lead","prepare","tw-dispatch",9388,9388,11034,1195],
        ["lead","first","decide",254,254,526,0],
        ["lead","first","tw-dispatch",1469,1469,1857,230],
        ["owner@a","first","skill",8355,8528,8802,0],
        ["owner@a","owners","deliver",443,443,739,0],
        ["owner@b","first","skill",8355,8528,8802,0],
        ["owner@b","owners","deliver",443,443,739,0],
        ["lead","owners","tw-dispatch",1061,1061,1395,230],
        ["challenger","review","skill",8355,8528,8802,0],
        ["challenger","review","help",10149,10149,11349,0],
        ["challenger","review","review",589,589,909,0],
        ["challenger","review","review",601,601,921,0],
        ["lead","review","tw-dispatch",1053,1053,1385,230],
      ],
      terminalBytes: null, externalRequests: 0,
    },
    "dual-cold": {
      whole: {"requests":30,"I":1097809,"rawI":1099633,"assembled":1099083,"rawAssembled":1100907,"O":10434,"toolResult":539347,"unique":75504,"replay":463843,"schemas":43170,"toolHistory":43980,"dispatch":171321,"dispatchText":163253},
      suffix: {"requests":24,"I":979632,"rawI":981136,"assembled":980690,"rawAssembled":982194,"O":1919,"toolResult":466929,"unique":50590,"replay":416339,"schemas":34536,"toolHistory":35184,"dispatch":171321,"dispatchText":163253},
      roles: {"lead":{"requests":18,"I":714806,"rawI":715798,"assembled":715670,"rawAssembled":716662,"O":9186,"toolResult":421270,"unique":34489,"replay":386781,"schemas":25902,"toolHistory":26388,"dispatch":0,"dispatchText":0},"owner@a":{"requests":4,"I":119110,"rawI":119398,"assembled":119246,"rawAssembled":119534,"O":231,"toolResult":27836,"unique":9525,"replay":18311,"schemas":5756,"toolHistory":5864,"dispatch":60417,"dispatchText":57694},"owner@b":{"requests":3,"I":76992,"rawI":77192,"assembled":77091,"rawAssembled":77291,"O":231,"toolResult":18311,"unique":9525,"replay":8786,"schemas":4317,"toolHistory":4398,"dispatch":35964,"dispatchText":34164},"challenger":{"requests":5,"I":186901,"rawI":187245,"assembled":187076,"rawAssembled":187420,"O":786,"toolResult":71930,"unique":21965,"replay":49965,"schemas":7195,"toolHistory":7330,"dispatch":74940,"dispatchText":71395}},
      suffixRoles: {"lead":{"requests":12,"I":596629,"rawI":597301,"assembled":597277,"rawAssembled":597949,"O":671,"toolResult":348852,"unique":9575,"replay":339277,"schemas":17268,"toolHistory":17592,"dispatch":0,"dispatchText":0},"owner@a":{"requests":4,"I":119110,"rawI":119398,"assembled":119246,"rawAssembled":119534,"O":231,"toolResult":27836,"unique":9525,"replay":18311,"schemas":5756,"toolHistory":5864,"dispatch":60417,"dispatchText":57694},"owner@b":{"requests":3,"I":76992,"rawI":77192,"assembled":77091,"rawAssembled":77291,"O":231,"toolResult":18311,"unique":9525,"replay":8786,"schemas":4317,"toolHistory":4398,"dispatch":35964,"dispatchText":34164},"challenger":{"requests":5,"I":186901,"rawI":187245,"assembled":187076,"rawAssembled":187420,"O":786,"toolResult":71930,"unique":21965,"replay":49965,"schemas":7195,"toolHistory":7330,"dispatch":74940,"dispatchText":71395}},
      steps: {
        "lead": [
          ["prepare",6721,6761,6752,6792,44,0,0,0,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538}],
          ["prepare",15779,15835,15812,15868,38,8786,8786,0,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["prepare",19075,19131,19110,19166,283,11816,3030,8786,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":538,"result/skill":8786,"result/tw/help":3030}],
          ["prepare",20812,20868,20849,20905,276,13022,1206,11816,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":1069,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206}],
          ["prepare",22238,22294,22277,22333,52,13880,858,13022,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":1637,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858}],
          ["prepare",33552,33608,33593,33649,7822,24914,11034,13880,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":212,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":1917,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":11034}],
          ["first",43030,43086,43073,43129,110,24914,0,24914,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":11272,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":11034}],
          ["first",43906,43962,43951,44007,52,25440,526,24914,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":11622,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":11034,"result/tw/decide":526}],
          ["first",46043,46099,46090,46146,51,27297,1857,25440,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":11902,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":12891,"result/tw/decide":526}],
          ["owners",46792,46848,46841,46897,48,27297,0,27297,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":12132,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":12891,"result/tw/decide":526,"user/subagent-settled":519}],
          ["owners",47538,47594,47589,47645,51,27297,0,27297,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":335,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":12359,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":12891,"result/tw/decide":526,"user/subagent-settled":1038}],
          ["review",47941,47997,47994,48050,54,27297,0,27297,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":508,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":12589,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":12891,"result/tw/decide":526,"user/subagent-settled":1038}],
          ["review",50311,50367,50366,50422,52,29383,2086,27297,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":508,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":12873,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":12891,"result/tw/decide":526,"user/subagent-settled":1038,"result/tw/status":2086}],
          ["review",51986,52042,52043,52099,51,30778,1395,29383,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":508,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":13153,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":14286,"result/tw/decide":526,"user/subagent-settled":1038,"result/tw/status":2086}],
          ["review",52756,52812,52815,52871,45,30778,0,30778,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":508,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":13383,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":14286,"result/tw/decide":526,"user/subagent-settled":1578,"result/tw/status":2086}],
          ["rework",53147,53203,53208,53264,54,30778,0,30778,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":675,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":13607,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":14286,"result/tw/decide":526,"user/subagent-settled":1578,"result/tw/status":2086}],
          ["rework",55757,55813,55820,55876,52,33104,2326,30778,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":675,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":13891,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":14286,"result/tw/decide":526,"user/subagent-settled":1578,"result/tw/status":4412}],
          ["rework",57422,57478,57487,57543,51,34489,1385,33104,1439,1466,0,0,{"schema":1439,"system/system-prompt":1505,"user/user":675,"user/runtime-context":1027,"user/skill-catalog":2538,"assistant/model":14171,"result/skill":8786,"result/tw/help":3030,"result/tw/open":1206,"result/tw/plan":858,"result/tw-dispatch":15671,"result/tw/decide":526,"user/subagent-settled":1578,"result/tw/status":4412}],
        ],
        "owner@a": [
          ["first",19242,19298,19273,19329,44,0,0,0,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538}],
          ["owners",28300,28372,28333,28405,163,8786,8786,0,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["owners",29450,29522,29485,29557,24,9525,739,8786,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":683,"result/skill":8786,"result/tw/deliver":739}],
          ["rework",42118,42206,42155,42243,0,9525,0,9525,1439,1466,24453,23530,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":24453,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":886,"result/skill":8786,"result/tw/deliver":739}],
        ],
        "owner@b": [
          ["first",19242,19298,19273,19329,44,0,0,0,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538}],
          ["owners",28300,28372,28333,28405,163,8786,8786,0,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["owners",29450,29522,29485,29557,24,9525,739,8786,1439,1466,11988,11388,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":11988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":683,"result/skill":8786,"result/tw/deliver":739}],
        ],
        "challenger": [
          ["review",22242,22298,22273,22329,44,0,0,0,1439,1466,14988,14279,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":14988,"user/runtime-context":1772,"user/skill-catalog":2538}],
          ["review",31300,31372,31333,31405,47,8786,8786,0,1439,1466,14988,14279,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":14988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":272,"result/skill":8786}],
          ["review",42926,42998,42961,43033,316,20135,11349,8786,1439,1466,14988,14279,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":14988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":549,"result/skill":8786,"result/tw/help/review":11349}],
          ["review",44443,44515,44480,44552,334,21044,909,20135,1439,1466,14988,14279,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":14988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":1157,"result/skill":8786,"result/tw/help/review":11349,"result/tw/review":909}],
          ["review",45990,46062,46029,46101,45,21965,921,21044,1439,1466,14988,14279,{"schema":1439,"system/system-prompt":1505,"dispatch-prompt":14988,"user/runtime-context":1772,"user/skill-catalog":2538,"assistant/model":1783,"result/skill":8786,"result/tw/help/review":11349,"result/tw/review":1830}],
        ],
      },
      receipts: [
        ["lead","prepare","skill",8355,8528,8802,0],
        ["lead","prepare","help",2682,2682,3030,0],
        ["lead","prepare","open",858,858,1206,0],
        ["lead","prepare","plan",546,546,858,0],
        ["lead","prepare","tw-dispatch",9388,9388,11034,1195],
        ["lead","first","decide",254,254,526,0],
        ["lead","first","tw-dispatch",1469,1469,1857,230],
        ["owner@a","first","skill",8355,8528,8802,0],
        ["owner@a","owners","deliver",443,443,739,0],
        ["owner@b","first","skill",8355,8528,8802,0],
        ["owner@b","owners","deliver",443,443,739,0],
        ["lead","review","status",1592,1592,2086,0],
        ["lead","review","tw-dispatch",1061,1061,1395,230],
        ["challenger","review","skill",8355,8528,8802,0],
        ["challenger","review","help",10149,10149,11349,0],
        ["challenger","review","review",589,589,909,0],
        ["challenger","review","review",601,601,921,0],
        ["lead","rework","status",1796,1796,2326,0],
        ["lead","rework","tw-dispatch",1053,1053,1385,230],
      ],
      terminalBytes: 2752, externalRequests: 0,
    },
  },
})


function comparableMeasures(row) {
  // 原始路径/目录前缀不同不改变比较口径；精确原始采样另留于 SLIM_BASELINE 和本次诊断。
  const { rawI, rawAssembled, dispatchText, ...same } = row
  return same
}
function assertBaseline(scenario, result) {
  const expected = SLIM_BASELINE.scenarios[scenario]
  for (const [ledger, spec, roles] of [[result.scope, expected.whole, expected.roles], [result.suffix, expected.suffix, expected.suffixRoles]]) {
    assert.equal(ledger.externalRequests, 0)
    assert.deepEqual(comparableMeasures(ledger.total), comparableMeasures(spec), scenario + " 完整计量基线")
    assert.deepEqual(Object.fromEntries(Object.entries(ledger.roles).map(([k, v]) => [k, comparableMeasures(v)])), Object.fromEntries(Object.entries(roles).map(([k, v]) => [k, comparableMeasures(v)])))
  }
  for (const [role, steps] of Object.entries(expected.steps)) {
    const actual = result.scope.perRequest.filter(r => r.role === role).map(comparableMeasures)
    const frozen = steps.map(row => comparableMeasures({ role, ...Object.fromEntries(BASELINE_REQUEST_COLUMNS.map((key, index) => [key, row[index]])) }))
    assert.deepEqual(actual, frozen, scenario + " 真实逐请求逐源字节及历史重放：" + role)
  }
  assert.equal(result.terminalBytes ?? null, expected.terminalBytes)
  // skill 回执内含真实资源绝对根，归一后的完整消息已经通过逐源精确对账。
  const nonSkill = receipts => receipts.filter(r => r[2] !== "skill")
  assert.deepEqual(nonSkill(result.receipts.map(r => BASELINE_RECEIPT_COLUMNS.map(key => r[key]))), nonSkill(expected.receipts))
}

// 后续新版必须先通过 same-endpoint 的业务断言，再用此函数比较净成本；不要拿失败轨迹或私有派单回吐替代真实输入。
export function compareSlimCost(scenario, actual) {
  const old = SLIM_BASELINE.scenarios[scenario]
  assert.ok(old, "未知基线业务端点")
  assert.equal(actual.scope.externalRequests, 0); assert.equal(actual.suffix.externalRequests, 0)
  const fields = ["requests", "I", "assembled", "O", "toolResult", "unique", "replay", "dispatch"]
  const compare = (before, after) => Object.fromEntries(fields.map(k => [k, { before: before[k], after: after[k], delta: after[k] - before[k] }]))
  return { whole: compare(old.whole, actual.scope.total), suffix: compare(old.suffix, actual.suffix.total), lead: compare(old.suffixRoles.lead, actual.suffix.roles.lead) }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  test("P0 真实正式投递前规则合并、Lead 时点上下文与原父级唤醒附带事实", { timeout: 120_000 }, async t => {
    if (!process.env.DSH_TEST_HOST) { t.skip("未指定独立 DSH_TEST_HOST"); return }
    const frozen = await freezeOld(t)
    const measured = await hookProbe(t, frozen.root)
    for (const key of ["memberMergedBytes", "generalBytes", "dispatchRuleBytes", "attachedReadyEvidenceBytes", "noticeAddedBytes", "localRequests", "externalRequests"]) assert.equal(measured[key], SLIM_BASELINE.hook[key])
    for (const key of ["format2-history", "history-only"]) assert.deepEqual(measured.history[key], SLIM_BASELINE.hook.history[key])
    await frozen.verify()
  })
  test("P0 静态 help/schema/规则字节与冻结发布来源", async t => {
    const frozen = await freezeOld(t)
    const measured = await staticBytes(frozen.root)
    assert.deepEqual(measured, SLIM_BASELINE.static)
    t.diagnostic(JSON.stringify({ product: frozen.product, dependencies: frozen.dependencies, static: measured }))
    await frozen.verify()
  })
  for (const long of [false, true]) test("P0 真实宿主 warm 单包首派：" + (long ? "长背景" : "短背景"), { timeout: 120_000 }, async t => {
    if (!process.env.DSH_TEST_HOST) { t.skip("未指定独立 DSH_TEST_HOST"); return }
    const frozen = await freezeOld(t)
    const result = await single(t, frozen.root, { long }), scenario = long ? "warm-long" : "warm-short"
    assertBaseline(scenario, result)
    t.diagnostic(JSON.stringify({ scenario, ...result }))
    await frozen.verify()
  })
  for (const cold of [false, true]) test("P0 真实双包独审与仅甲返工：" + (cold ? "冷父级 status 取数" : "原唤醒直接推进"), { timeout: 120_000 }, async t => {
    if (!process.env.DSH_TEST_HOST) { t.skip("未指定独立 DSH_TEST_HOST"); return }
    const frozen = await freezeOld(t)
    const result = await dual(t, frozen.root, { cold }), scenario = cold ? "dual-cold" : "dual-direct"
    assertBaseline(scenario, result)
    t.diagnostic(JSON.stringify({ scenario, ...result }))
    await frozen.verify()
  })
}
