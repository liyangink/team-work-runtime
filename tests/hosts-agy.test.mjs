import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"

import { createAgyConfigStore, resolveRuntimeSettingsPath } from "../hosts/agy/config-store.mjs"
import { readConversationId } from "../hosts/agy/conv-map.mjs"
import { computeCallerBindKey, createMemberRegistry, resolveStopStatePath } from "../hosts/agy/member-registry.mjs"
import {
  archiveSettledAgySessions,
  buildAgentApiInvocation,
  createAgyRpcHandlers,
  createBucketedSender,
  createMembersApiHandler,
  createMemberStreamApiHandler,
  formatWakeMessage,
} from "../hosts/agy/sidecars/twr-wakeup/index.mjs"
import { createWakeNotifier } from "../hosts/agy/notifier.mjs"
import { AgyConvRunner } from "../transport/runners/agy-conv.mjs"
import { mutateTask } from "../runtime/store.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const HOOK_SCRIPT_PATH = path.resolve(__dirname, "../hosts/agy/hooks/record-conv.mjs")
const STOP_HOOK_SCRIPT_PATH = path.resolve(__dirname, "../hosts/agy/hooks/stop-guard.mjs")

// 运行真实面板脚本；手动驱动定时器与响应，且故意让 mock fetch 忽略 abort。
async function openWatchPanel(search, conversationId = "", { restrictHistory = false } = {}) {
  const panelDir = new URL("../hosts/agy/sidecars/twr-wakeup/", import.meta.url)
  const [html, script] = await Promise.all(["panel.html", "panel.js"].map((file) =>
    fsp.readFile(new URL(file, panelDir), "utf8")))
  function node(tag, hidden = false) {
    const listeners = new Map()
    return {
      tag, hidden, value: "", textContent: "", children: [], scrollTop: 0, scrollHeight: 0, clientHeight: 0,
      appendChild(child) { this.children.push(...(child.tag === "fragment" ? child.children : [child])) },
      replaceChildren(...children) { this.children = []; children.forEach((child) => this.appendChild(child)) },
      addEventListener(type, fn) { listeners.set(type, fn) },
      fire(type) {
        assert.ok(listeners.has(type), `${tag} 未绑定 ${type}`)
        listeners.get(type)()
      },
    }
  }
  const nodes = new Map(Array.from(html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"([^>]*)>/g),
    ([, tag, id, attributes]) => [id, node(tag, /\bhidden\b/.test(attributes))]))
  const document = {
    getElementById: (id) => nodes.get(id),
    createElement: node,
    createDocumentFragment: () => node("fragment"),
  }
  const window = node("window")
  const history = []
  const timers = new Map()
  const requests = []
  const titles = []
  const warnings = []
  const origin = "https://panel.example.invalid"
  window.location = new URL(search, origin)
  window.history = {
    replaceState(state, title, url) {
      history.push([state, title, url])
      if (restrictHistory) throw new DOMException("不允许修改 URL", "SecurityError")
      window.location = new URL(url, window.location)
    },
  }
  window.sidecar = {
    conversationId,
    ui: { setTabTitle: (title) => titles.push(title) },
    fetch(url, { signal }) {
      return new Promise((resolve, reject) => {
        const { pathname, searchParams } = new URL(url, origin)
        requests.push({
          pathname, query: searchParams, signal, reject,
          reply: (data) => resolve({ ok: true, json: async () => data }),
        })
      })
    },
  }
  runInNewContext(script, {
    window, document, URLSearchParams, AbortController,
    console: { warn: (...args) => warnings.push(args) },
    setInterval: (fn, ms) => timers.set(ms, fn),
  }, { filename: "panel.js" })
  return {
    window, history, titles, requests, warnings, el: document.getElementById,
    tick: (ms) => timers.get(ms)(),
    flush: () => new Promise((resolve) => setImmediate(resolve)),
  }
}

const watchMember = (sessionId, title = sessionId, platform = "agy", status = "running") =>
  ({ sessionId, title, platform, status })
const listReply = (members, etag = "list-v1") => ({ ok: true, members, etag })
const streamReply = (member, text = member.title) => ({
  ok: true, member, etag: "stream-v1", events: [{ kind: "assistant", text }],
})

test("观战冷开并发读取，快切器兜底选中当前成员并按 etag 低频刷新", async () => {
  const { el, history, requests, titles, tick, flush } = await openWatchPanel(
    "/pane/?conversationId=lead-a&sessionId=deep-a&display=compact#tail",
  )
  assert.deepEqual(history, [[null, "", "/pane/?conversationId=lead-a&display=compact#tail"]])
  assert.equal(el("view-watch").hidden, false)
  assert.equal(el("watch-title").textContent, "deep-a")
  assert.deepEqual(requests.map((r) => [r.pathname, r.query.get("conversationId"), r.signal.aborted]), [
    ["/api/twr/member-stream", "lead-a", false], ["/api/twr/members", "lead-a", false],
  ])
  assert.equal(requests[0].query.get("sessionId"), "deep-a")
  const peer = watchMember("peer-a", "同聊成员", "dsh", "done")
  requests[1].reply(listReply([peer]))
  await flush()
  const switcher = el("watch-switcher")
  assert.equal(switcher.tag, "select")
  assert.equal(switcher.hidden, false)
  assert.deepEqual(switcher.children.map((option) => [option.value, option.textContent]), [
    ["peer-a", "[已完成] 同聊成员 (DSH)"], ["deep-a", "deep-a（当前观战）"],
  ])
  assert.equal(switcher.value, "deep-a")
  assert.equal(el("view-list").hidden, true)
  assert.equal(el("member-list").children.length, 0)
  tick(1500)
  tick(1500)
  assert.equal(requests.length, 2)
  tick(1500)
  assert.equal(requests[2].query.get("etag"), "list-v1")
  const firstOption = switcher.children[0]
  requests[2].reply({ ok: true, unchanged: true, etag: "list-v1" })
  await flush()
  assert.equal(switcher.children[0], firstOption)

  switcher.value = "not-in-list"
  switcher.fire("change")
  assert.equal(requests.length, 3)
  assert.equal(switcher.value, "deep-a")
  switcher.value = "peer-a"
  switcher.fire("change")
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(requests[3].query.get("sessionId"), "peer-a")
  requests[0].reply(streamReply(watchMember("deep-a", "迟到的旧成员")))
  requests[3].reply(streamReply(peer))
  await flush()
  assert.equal(el("watch-title").textContent, "同聊成员")
  assert.doesNotMatch(titles.join(), /迟到的旧成员/)
  for (let i = 0; i < 3; i++) tick(1500)
  requests[4].reply(listReply([{ ...peer, status: "running" }, watchMember("new-peer")], "list-v2"))
  await flush()
  assert.deepEqual(switcher.children.map((option) => option.value), ["peer-a", "new-peer"])
  assert.match(switcher.children[0].textContent, /^\[运行中\]/)
  assert.equal(switcher.value, "peer-a")
})

test("观战深链等待宿主主会话就绪，仅消费一次", async () => {
  const { el, history, requests, window, tick, flush } = await openWatchPanel("/?sessionId=deep-a#tail")
  assert.deepEqual(history, [[null, "", "/#tail"]])
  tick(1500)
  assert.equal(requests.length, 0)
  assert.equal(el("view-watch").hidden, true)
  window.sidecar.conversationId = "lead-a"
  tick(1500)
  assert.equal(el("view-watch").hidden, false)
  assert.deepEqual(requests.map((r) => r.signal.aborted), [false, false])
  assert.equal(requests[0].query.get("sessionId"), "deep-a")
  el("btn-back").fire("click")
  assert.deepEqual(requests.map((r) => r.signal.aborted), [true, true, false])
  requests[2].reply(listReply([]))
  await flush()
  window.sidecar.conversationId = "lead-b"
  tick(1500)
  assert.equal(requests[3].query.get("conversationId"), "lead-b")
  assert.equal(requests.filter((r) => r.pathname.endsWith("member-stream")).length, 1)
  assert.equal(el("view-watch").hidden, true)
})

test("观战非法深链只清参数，不发送观测流请求", async () => {
  for (const sid of ["", "  ", "../x", "x/y", "x\\y", "x\0y", "\tx", "x\x7f", "other:x", "agy:x", "dsh:x"]) {
    const panel = await openWatchPanel(`/?sessionId=${encodeURIComponent(sid)}&sessionId=duplicate&display=compact#tail`, "lead-a")
    assert.deepEqual(panel.history, [[null, "", "/?display=compact#tail"]], JSON.stringify(sid))
    assert.equal(panel.el("view-watch").hidden, true)
    assert.deepEqual(panel.requests.map((r) => r.pathname), ["/api/twr/members"])
  }
})

test("宿主若拒绝改写地址栏，观战深链仍能打开且不在同页重复消费", async () => {
  const { el, requests, history, warnings } = await openWatchPanel("/?sessionId=deep-a", "lead-a", { restrictHistory: true })
  assert.deepEqual(history, [[null, "", "/"]])
  assert.deepEqual(warnings, [["观战面板无法清理地址栏参数", "SecurityError"]])
  assert.equal(el("view-watch").hidden, false)
  el("btn-back").fire("click")
  assert.equal(el("view-watch").hidden, true)
  assert.equal(requests.filter((r) => r.pathname.endsWith("member-stream")).length, 1)
})

test("切窗下一拍前，旧会话成功、业务失败及异常回执都不会串台", async (t) => {
  for (const result of ["成功", "业务错误", "异常"]) {
    await t.test(result, async () => {
      const { el, requests, window, tick, flush, titles } = await openWatchPanel("/?sessionId=deep-a", "lead-a")
      requests[1].reply(listReply([watchMember("peer-a")]))
      await flush()
      const switcher = el("watch-switcher")
      const optionA = switcher.children[0]
      for (let i = 0; i < 3; i++) tick(1500)
      assert.equal(requests.length, 3)
      window.sidecar.conversationId = "lead-b"
      assert.deepEqual([requests[0].signal.aborted, requests[2].signal.aborted], [false, false])
      if (result === "成功") {
        requests[0].reply(streamReply(watchMember("deep-a", "旧会话的迟到输出")))
        requests[2].reply(listReply([watchMember("late-peer-a")]))
      } else if (result === "业务错误") {
        requests[0].reply({ ok: false, code: "FORBIDDEN", message: "旧会话错误" })
        requests[2].reply({ ok: false, message: "旧会话错误" })
      } else {
        requests[0].reject(new Error("旧会话网络异常"))
        requests[2].reject(new Error("旧会话网络异常"))
      }
      await flush()
      assert.equal(el("watch-title").textContent, "deep-a")
      assert.deepEqual(titles, ["deep-a"])
      assert.equal(el("watch-timeline").children.length, 0)
      assert.equal(el("watch-error").hidden, true)
      assert.equal(el("btn-watch-fallback-list").hidden, true)
      assert.equal(el("status-bar").hidden, true)
      assert.equal(switcher.children[0], optionA)
      tick(1000)
      assert.equal(el("view-list").hidden, false)
      assert.equal(switcher.children.length, 0)
      tick(1500)
      assert.equal(requests[3].query.get("conversationId"), "lead-b")
      assert.equal(requests[3].query.has("etag"), false)
      requests[3].reply(listReply([watchMember("peer-b")]))
      await flush()
      assert.equal(el("member-list").children.length, 1)
    })
  }
})

test("无权或无效观战停止流轮询，允许手动刷新、快切和返回列表", async (t) => {
  for (const code of ["FORBIDDEN", "INVALID_PARAMS"]) {
    await t.test(code, async () => {
      const { el, requests, tick, flush } = await openWatchPanel("/?sessionId=deep-a", "lead-a")
      const peer = watchMember("peer-a")
      requests[1].reply(listReply([peer]))
      const denied = { ok: false, code, message: "后端原始文案" }
      requests[0].reply(denied)
      await flush()
      const fallback = el("btn-watch-fallback-list")
      assert.equal(fallback.hidden, false)
      assert.match(el("watch-error").textContent, code === "FORBIDDEN" ? /不属于当前主对话/ : /会话标识无效/)
      tick(1000)
      tick(1000)
      assert.equal(requests.length, 2)
      el("btn-watch-refresh").fire("click")
      assert.equal(requests[2].query.get("sessionId"), "deep-a")
      requests[2].reply(denied)
      await flush()
      const switcher = el("watch-switcher")
      switcher.value = "peer-a"
      switcher.fire("change")
      assert.equal(fallback.hidden, true)
      assert.equal(requests[3].query.get("sessionId"), "peer-a")
      requests[3].reply(streamReply(peer))
      await flush()
      tick(1000)
      assert.equal(requests[4].query.get("etag"), "stream-v1")
      requests[4].reply(denied)
      await flush()
      fallback.fire("click")
      assert.equal(el("view-list").hidden, false)
      assert.equal(el("view-watch").hidden, true)
      assert.equal(fallback.hidden, true)
      assert.equal(el("watch-timeline").children.length, 0)
      assert.equal(requests[5].pathname, "/api/twr/members")
      assert.equal(requests[5].query.has("etag"), false)
    })
  }
})

test("真实切窗或卸载取消两条在途请求，忽略撤销后送达的回执", async (t) => {
  for (const event of ["切窗", "pagehide", "beforeunload"]) {
    await t.test(event, async () => {
      const { el, requests, window, tick, flush } = await openWatchPanel("/?sessionId=deep-a", "lead-a")
      if (event === "切窗") {
        window.sidecar.conversationId = "lead-b"
        tick(1000)
        assert.equal(el("view-list").hidden, false)
      } else {
        window.fire(event)
        for (let i = 0; i < 3; i++) { tick(1000); tick(1500) }
      }
      assert.equal(requests.length, 2)
      assert.deepEqual(requests.map((r) => r.signal.aborted), [true, true])
      requests[0].reply(streamReply(watchMember("deep-a", "迟到的输出")))
      requests[1].reply(listReply([watchMember("peer-a")]))
      await flush()
      assert.equal(el("watch-timeline").children.length, 0)
      assert.equal(el("watch-switcher").children.length, 0)
    })
  }
})

async function withTempHome(fn) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "twr-hosts-agy-"))
  const home = path.join(root, "home")
  await fsp.mkdir(home, { recursive: true })
  const env = {
    HOME: home,
    TWR_AGY_STATIONS_PATH: path.join(home, ".team-work", "agy-stations.json"),
    TWR_RUNTIME_SETTINGS_PATH: path.join(home, ".team-work", "mcp", "runtime-settings.json"),
    TWR_CONV_MAP_PATH: path.join(home, ".team-work", "agy-conv-map.json"),
    TWR_MEMBER_CONVS_PATH: path.join(home, ".team-work", "mcp", "member-convs.json"),
    TWR_DIRECT_CALL_BIND_PATH: path.join(home, ".team-work", "mcp", "direct-call-bind.json"),
    TWR_PANEL_STATE_PATH: path.join(home, ".team-work", "mcp", "twr-panel-state.json"),
    TWR_STOP_STATE_PATH: path.join(home, "stop-state.json"),
  }
  try {
    return await fn({ root, home, env })
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
}

test("重启接管：AGY 新登记表只读枚举持久化的 running 面板记录", async () => {
  await withTempHome(async ({ env }) => {
    const old = createMemberRegistry({ env })
    const managed = { sessionId: "managed", sessionKey: "agy:managed", status: "running", mode: "managed", attemptId: "att-001" }
    const direct = { sessionId: "direct", sessionKey: "agy:direct", status: "running", mode: "direct" }
    const fresh = createMemberRegistry({ env })
    assert.deepEqual(await fresh.listRunningPanelSessions?.(), [])
    for (const entry of [managed, direct, { ...direct, sessionId: "finished", status: "done" }]) {
      await old.upsertPanelSession(entry)
    }
    const before = await fsp.readFile(env.TWR_PANEL_STATE_PATH)
    const running = await fresh.listRunningPanelSessions()
    assert.deepEqual(running.map(({ updatedAt, ...entry }) => entry).sort((a, b) => a.sessionId.localeCompare(b.sessionId)), [direct, managed])
    assert.deepEqual(await fsp.readFile(env.TWR_PANEL_STATE_PATH), before)
    const stale = running.find(({ sessionId }) => sessionId === managed.sessionId)
    await old.upsertPanelSession({ ...managed, attemptId: "att-002" })
    assert.equal(await fresh.upsertPanelSession({ sessionId: managed.sessionId, status: "done" }, { expectedPanelSession: stale }), false)
    const current = (await fresh.listRunningPanelSessions()).find(({ sessionId }) => sessionId === managed.sessionId)
    assert.equal(current.attemptId, "att-002")
  })
})

test("AGY Stop 状态独立落盘，隔离损坏，按时间裁剪并允许幂等清除", async () => {
  await withTempHome(async ({ home, env }) => {
    assert.equal(resolveStopStatePath({ HOME: home }), path.join(home, ".team-work", "mcp", "agy-stop-state.json"))
    const stopStatePath = path.join(home, "override.json")
    assert.equal(resolveStopStatePath({ ...env, TWR_STOP_STATE_PATH: ` ${stopStatePath} ` }), stopStatePath)
    const registry = createMemberRegistry({ env, stopStatePath })
    const peer = createMemberRegistry({ env, stopStatePath })
    assert.equal(registry.stopStatePath, stopStatePath)
    assert.equal(await registry.readStopState("missing"), null)
    assert.equal(await registry.recordStopState(" ", { fullyIdle: false }), false)
    assert.equal(await registry.recordStopState("member", { fullyIdle: "false" }), false)
    await assert.rejects(fsp.stat(stopStatePath), { code: "ENOENT" })

    await fsp.writeFile(stopStatePath, "{ broken")
    assert.equal(await registry.readStopState("member"), null)
    assert.equal(await registry.clearStopState("member"), false)
    assert.equal(await fsp.readFile(stopStatePath, "utf8"), "{ broken")

    const state = { fullyIdle: false, stepIdx: 3, terminationReason: "NO_TOOL_CALL", attemptId: "att-1", turnSeq: 2, updatedAtMs: 900 }
    await Promise.all([
      registry.recordStopState(" member ", state),
      peer.recordStopState("peer", { fullyIdle: true, updatedAtMs: 950 }),
    ])
    assert.deepEqual(await peer.readStopState("member"), { conversationId: "member", ...state })
    assert.equal((await registry.readStopState("peer")).fullyIdle, true)
    await assert.rejects(fsp.stat(registry.memberConvsPath), { code: "ENOENT" })

    const onDisk = JSON.parse(await fsp.readFile(stopStatePath, "utf8"))
    assert.equal(onDisk.schemaVersion, 1)
    onDisk.sessions.invalid = { conversationId: "wrong", fullyIdle: false, updatedAtMs: 999 }
    for (let i = 0; i < 255; i += 1) {
      const conversationId = `seed-${i}`
      onDisk.sessions[conversationId] = { ...state, conversationId, updatedAtMs: i }
    }
    await fsp.writeFile(stopStatePath, JSON.stringify(onDisk))
    assert.equal(await registry.readStopState("invalid"), null)
    await registry.recordStopState("fresh", { fullyIdle: true })
    assert.equal(typeof (await peer.readStopState("fresh")).updatedAtMs, "number")
    const kept = JSON.parse(await fsp.readFile(stopStatePath, "utf8")).sessions
    assert.equal(Object.keys(kept).length, 256)
    assert.equal(await peer.readStopState("seed-1"), null)
    assert.equal((await peer.readStopState("seed-2")).updatedAtMs, 2)
    assert.equal(await registry.clearStopState(" fresh "), true)
    assert.equal(await peer.clearStopState("fresh"), false)
    assert.equal(await peer.readStopState("fresh"), null)
  })
})

function runHookProcess(stdinPayload, env, { script = HOOK_SCRIPT_PATH, raw = false, keepStdinOpen = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 7000,
    })
    let out = ""
    let err = ""
    child.stdout.on("data", (d) => { out += d.toString("utf8") })
    child.stderr.on("data", (d) => { err += d.toString("utf8") })
    child.on("error", reject)
    child.on("close", (code) => {
      resolve({ code, out: out.trim(), err })
    })
    if (!keepStdinOpen) child.stdin.end(raw ? stdinPayload : JSON.stringify(stdinPayload))
  })
}

test("hosts/agy/config-store 校验证明：禁非 agy、禁 effort、禁越界 logDir、损坏保护与 runtime-settings 同步", async () => {
  await withTempHome(async ({ home, env }) => {
    const store = createAgyConfigStore({ env })

    await assert.rejects(
      store.save({
        schema: "twr/v4-host-config",
        stations: { builder: { provider: "deepseek", model: "deepseek-chat" } },
      }),
      (err) => err?.code === "AGY_CONFIG_INVALID",
    )

    await assert.rejects(
      store.save({
        schema: "twr/v4-host-config",
        stations: { builder: { provider: "agy", model: "claude-sonnet-4-6", effort: "high" } },
      }),
      (err) => err?.code === "AGY_EFFORT_UNSUPPORTED",
    )

    await assert.rejects(
      store.save({
        schema: "twr/v4-host-config",
        stations: {},
        runtime: { logDir: "/etc/evil-logs" },
      }),
      (err) => err?.code === "INVALID_LOG_DIR",
    )

    const saved = await store.save({
      schema: "twr/v4-host-config",
      stations: {
        scout: { provider: "agy", model: "gemini-3.1-pro-low" },
        reviewer: { provider: "agy", model: "claude-sonnet-4-6" },
      },
      runtime: {
        logDir: path.join(home, ".team-work", "custom-logs"),
        logLevel: "debug",
        stallThresholdMs: 120000,
      },
    })
    assert.equal(saved.ok, true)
    assert.equal(saved.config.stations.scout[0].provider, "agy")
    assert.equal(store.getAgyNotStartedMs(), 180_000)

    const runtimeSettings = JSON.parse(await fsp.readFile(resolveRuntimeSettingsPath(env), "utf8"))
    assert.equal(runtimeSettings.logLevel, "debug")

    // agyNotStartedTimeoutMs 校验区间 [15_000, 600_000] 有限整数及旧配置向后兼容
    for (const badVal of [14_999, 600_001, 180_000.5, true, "not-num"]) {
      await assert.rejects(
        store.save({
          schema: "twr/v4-host-config",
          stations: {},
          runtime: { agyNotStartedTimeoutMs: badVal },
        }),
        (err) => err?.code === "AGY_CONFIG_INVALID",
      )
    }
    const savedNotStarted = await store.save({
      schema: "twr/v4-host-config",
      stations: {},
      runtime: { agyNotStartedTimeoutMs: 45_000 },
    })
    assert.equal(savedNotStarted.ok, true)
    assert.equal(store.getAgyNotStartedMs(), 45_000)
    assert.equal(store.getRuntimeSettings().agyNotStartedTimeoutMs, 45_000)

    // 缺失 agyNotStartedTimeoutMs 的旧配置文件加载完全兼容并回落 180_000
    await fsp.writeFile(
      store.configPath,
      JSON.stringify({ schema: "twr/v4-host-config", stations: {}, runtime: { logLevel: "info", stallThresholdMs: 300_000 } }),
      "utf8",
    )
    store.reload()
    assert.equal(store.getState().corrupt, null)
    assert.equal(store.getAgyNotStartedMs(), 180_000)

    // 破坏原配置后默认禁止覆盖，传 forceOverwrite: true 才允许覆盖
    await fsp.writeFile(store.configPath, "{ corrupt-json", "utf8")
    await assert.rejects(
      store.save({ schema: "twr/v4-host-config", stations: {} }),
      (err) => err?.code === "CONFIG_CORRUPT",
    )
    const recovered = await store.save({ schema: "twr/v4-host-config", stations: {} }, { forceOverwrite: true })
    assert.equal(recovered.ok, true)
  })
})

test("hosts/agy/hooks/record-conv 子进程实测：Lead 写入映射与绑定、成员仅放行 tw-submit/tw-board 其余 Fail-Closed deny", async () => {
  await withTempHome(async ({ root, env }) => {
    const projectRoot = path.join(root, "repo")
    await fsp.mkdir(projectRoot, { recursive: true })
    const registry = createMemberRegistry({ env })

    // 1. Lead 调用 tw-dispatch 写 agy-conv-map.json
    const leadHook = await runHookProcess(
      {
        conversationId: "lead-conv-a",
        toolCall: {
          name: "call_mcp_tool",
          args: JSON.stringify({
            ToolName: "tw-dispatch",
            Arguments: { projectRoot, taskId: "task-99", action: "run", unitId: "u1" },
          }),
        },
      },
      env,
    )
    assert.equal(leadHook.code, 0)
    assert.equal(JSON.parse(leadHook.out).decision, "allow")
    const mapped = await readConversationId({ projectRoot, taskId: "task-99", mapPath: env.TWR_CONV_MAP_PATH })
    assert.equal(mapped, "lead-conv-a")

    // 2. 登记受控成员后，成员调 tw-unit / agent-dispatch / agent-status / tw-app-config 必须返回 decision: "deny"
    await registry.registerMemberSession({
      mode: "managed",
      sessionKey: "agy:member-conv-b",
      hostSessionId: "member-conv-b",
      attemptId: "att-99",
      taskId: "task-99",
    })

    for (const forbidden of ["tw-unit", "tw-dispatch", "agent-dispatch", "agent-status", "tw-app-config"]) {
      const res = await runHookProcess(
        {
          conversationId: "member-conv-b",
          toolCall: { name: forbidden, args: { projectRoot, taskId: "task-99" } },
        },
        env,
      )
      assert.equal(JSON.parse(res.out).decision, "deny", `成员调 ${forbidden} 必须被 deny`)
    }

    // 3. 成员调 tw-board 与 tw-submit 放行，且 tw-submit 写入 direct-call-bind.json 供 MCP 消费
    const boardRes = await runHookProcess(
      {
        conversationId: "member-conv-b",
        toolCall: { name: "tw-board", args: { projectRoot, taskId: "task-99" } },
      },
      env,
    )
    assert.equal(JSON.parse(boardRes.out).decision, "allow")

    const submitArgs = {
      projectRoot,
      taskId: "task-99",
      unitId: "u1",
      status: "completed",
      summary: "ok",
    }
    const submitRes = await runHookProcess(
      {
        conversationId: "member-conv-b",
        toolCall: { name: "tw-submit", args: submitArgs },
      },
      env,
    )
    assert.equal(JSON.parse(submitRes.out).decision, "allow")

    const consumed = await registry.consumeCallerBindingRecord("tw-submit", submitArgs)
    assert.equal(consumed?.conversationId, "member-conv-b")
    assert.equal(consumed?.attemptId, "att-99")

    // 4. 成员调 tw-board 后绝不能覆写 agy-conv-map.json 中的 Lead 路由；缺 conversationId 时按轻量放行且不写入路由或绑定
    const stillLead = await readConversationId({ projectRoot, taskId: "task-99", mapPath: env.TWR_CONV_MAP_PATH })
    assert.equal(stillLead, "lead-conv-a")

    const noConvHook = await runHookProcess(
      {
        toolCall: { name: "tw-dispatch", args: { projectRoot, taskId: "task-no-conv", action: "run", unitId: "u1" } },
      },
      env,
    )
    assert.equal(JSON.parse(noConvHook.out).decision, "allow")
    assert.equal(await readConversationId({ projectRoot, taskId: "task-no-conv", mapPath: env.TWR_CONV_MAP_PATH, env: {} }), undefined)

    // 5. 受管成员缺少 attemptId 调 tw-submit 仍严格 deny；member-convs.json 损坏时读表 Fail-Open 放行
    await registry.registerMemberSession({
      mode: "managed",
      sessionKey: "agy:member-no-att",
      hostSessionId: "member-no-att",
      taskId: "task-99",
    })
    const noAttSubmitHook = await runHookProcess(
      {
        conversationId: "member-no-att",
        toolCall: { name: "tw-submit", args: submitArgs },
      },
      env,
    )
    assert.equal(JSON.parse(noAttSubmitHook.out).decision, "deny")

    await fsp.writeFile(registry.memberConvsPath, "{ corrupt-hook-convs", "utf8")
    const corruptHookAllow = await runHookProcess(
      {
        conversationId: "lead-conv-a",
        toolCall: { name: "tw-unit", args: { projectRoot, taskId: "task-99", action: "add" } },
      },
      env,
    )
    assert.equal(JSON.parse(corruptHookAllow.out).decision, "allow")
  })
})

test("AGY Stop Hook：后台等待放行，仅对受管未交卷轮次拉回一次", async () => {
  await withTempHome(async ({ root, env }) => {
    const registry = createMemberRegistry({ env })
    const taskId = "stop-hook-task"
    const attemptId = "att-stop"
    const activeAttempt = { transportState: "running" }
    const updateAttempt = (attempt) => mutateTask(root, taskId, (task) => {
      if (attempt) task.attempts[attemptId] = attempt
      else delete task.attempts[attemptId]
    }, { createIfMissing: true })
    await updateAttempt(activeAttempt)
    const register = (id, info) => registry.registerMemberSession({ sessionKey: `agy:${id}`, hostSessionId: id, ...info })
    const bind = { mode: "managed", projectRoot: root, taskId, attemptId, turnSeq: 2 }
    await register("managed", bind)
    await register("direct", { ...bind, mode: "direct" })
    await register("inactive", { ...bind, active: false })
    await register("missing-task", { ...bind, taskId: "absent-task" })
    await register("unbound", { mode: "managed" })

    const stop = async (payload, options = {}) => {
      const res = await runHookProcess(payload, env, { script: STOP_HOOK_SCRIPT_PATH, ...options })
      assert.equal(res.code, 0, res.err)
      assert.equal(res.err, "")
      return JSON.parse(res.out)
    }
    const noTool = { fullyIdle: true, terminationReason: "NO_TOOL_CALL", stepIdx: 5 }
    const allow = { decision: "allow" }
    for (const conversationId of ["unknown", "constructor", "inactive", " "]) {
      assert.deepEqual(await stop({ ...noTool, conversationId }), allow)
    }
    assert.deepEqual(await stop({ ...noTool, conversationId: "managed", fullyIdle: "false" }), allow)
    assert.deepEqual(await stop("{ broken", { raw: true }), allow)
    assert.deepEqual(await stop(null), allow)
    assert.deepEqual(await stop(null, { keepStdinOpen: true }), allow)
    await assert.rejects(fsp.stat(registry.stopStatePath), { code: "ENOENT" })

    for (const conversationId of ["managed", "direct"]) {
      assert.deepEqual(await stop({ ...noTool, conversationId, fullyIdle: false }), allow)
      const { updatedAtMs, ...state } = await registry.readStopState(conversationId)
      assert.ok(Number.isFinite(updatedAtMs))
      assert.deepEqual(state, { ...noTool, conversationId, fullyIdle: false, attemptId, turnSeq: 2 })
    }
    assert.deepEqual(await stop({ ...noTool, conversationId: "direct", stepIdx: "bad" }), allow)
    assert.equal((await registry.readStopState("direct")).fullyIdle, true)
    assert.equal((await registry.readStopState("direct")).stepIdx, null)

    const managedStop = { ...noTool, conversationId: "managed" }
    const continueForSubmission = {
      decision: "continue",
      reason: "检测到当前受管任务尚未调用 tw-submit 交卷。请立即调用 tw-submit 提交最终交付或审查结论后再结束本轮；若任务受阻无法完成，请通过 tw-submit 提交 blocked 结论说明原因。",
    }
    assert.deepEqual(await stop(managedStop), continueForSubmission)
    assert.equal((await registry.readStopState("managed")).fullyIdle, true)
    assert.deepEqual(await stop({ ...managedStop, continuationActive: true }), allow)
    assert.deepEqual(await stop({ ...managedStop, terminationReason: "OTHER" }), allow)
    for (const conversationId of ["missing-task", "unbound"]) {
      assert.deepEqual(await stop({ ...noTool, conversationId }), allow)
      assert.equal((await registry.readStopState(conversationId)).fullyIdle, true)
    }
    for (const attempt of [
      null, "invalid-attempt", {}, { ...activeAttempt, submittedDigest: "fixture-digest" },
      ...["settled", "failed", "cancelled", "revoked", "rejected", "unlocked_abandoned", "unrecognized-state"]
        .map((transportState) => ({ transportState })),
    ]) {
      await updateAttempt(attempt)
      assert.deepEqual(await stop(managedStop), allow, `不可交卷的执行实例必须放行：${JSON.stringify(attempt)}`)
    }
    // 字面量 unknown 是 Runtime 的合法在途状态，不等同于未识别的状态值。
    for (const transportState of ["prepared", "launching", "unknown"]) {
      await updateAttempt({ transportState })
      assert.deepEqual(await stop(managedStop), continueForSubmission, `${transportState} 仍可交卷`)
    }

    // 用目录触发真实 I/O 错误，覆盖读身份与写 Stop 失败的放行路径。
    await fsp.mkdir(path.join(root, "unreadable-store"))
    const unreadableStore = path.join(root, "unreadable-store")
    for (const override of ["TWR_MEMBER_CONVS_PATH", "TWR_STOP_STATE_PATH"]) {
      const res = await runHookProcess({ ...managedStop, fullyIdle: false }, { ...env, [override]: unreadableStore }, { script: STOP_HOOK_SCRIPT_PATH })
      assert.equal(res.code, 0, res.err)
      assert.deepEqual(JSON.parse(res.out), allow)
    }
  })
})

test("AGY Sidecar 与 Runner 只把同轮有效后台等待信号视为运行中", async () => {
  await withTempHome(async ({ root, env }) => {
    const registry = createMemberRegistry({ env })
    const sessionId = "member-stop-state"
    const sessionKey = `agy:${sessionId}`
    const member = { sessionKey, hostSessionId: sessionId, mode: "managed", attemptId: "att-1", turnSeq: 1 }
    let now = 50_000
    let rawState = "RUN_STATE_IDLE"
    let statusAtSend
    const sender = { send: async () => {
      statusAtSend = await registry.readStopState(sessionId)
    } }
    const rpcOptions = {
      env: { ...env, TWR_STOP_IDLE_GRACE_MS: "1000" },
      appDataDir: root,
      nowFn: () => now,
      sender,
      convRpcFn: async () => ({ ok: true, json: { conversation: { state: { runState: rawState } } } }),
    }
    const rpc = createAgyRpcHandlers(rpcOptions)
    const status = () => rpc["agy/session_status"]({ sessionId })
    const runner = new AgyConvRunner({ sidecarClient: { request: (method, params) => rpc[method](params) } })
    const inspect = () => runner.inspect({ hostSessionId: sessionId })
    const record = (overrides = {}) => registry.recordStopState(sessionId, {
      fullyIdle: false, updatedAtMs: now, attemptId: member.attemptId, turnSeq: member.turnSeq, ...overrides,
    })

    await record()
    assert.equal((await inspect()).state, "stopped", "无成员身份时不采信 Stop 状态")
    await registry.registerMemberSession(member)
    const waiting = await status()
    assert.equal(waiting.runState, "RUN_STATE_RUNNING")
    assert.equal(waiting.running, true)
    assert.equal(waiting.backgroundTasksPending, true)
    assert.equal((await inspect()).state, "running")
    rawState = "RUN_STATE_CANCELLING"
    assert.equal((await status()).runState, "RUN_STATE_CANCELLING")
    assert.equal(Object.hasOwn(await status(), "backgroundTasksPending"), false)
    rawState = "RUN_STATE_IDLE"

    now += 1000
    assert.equal((await inspect()).state, "running", "宽限期边界仍有效")
    now += 1
    assert.equal((await inspect()).state, "stopped", "超出环境配置的宽限期")
    const overrideRpc = createAgyRpcHandlers({ ...rpcOptions, memberRegistry: registry, stopIdleGraceMs: 2000 })
    assert.equal((await overrideRpc["agy/session_status"]({ sessionId })).backgroundTasksPending, true)
    const defaultRpc = createAgyRpcHandlers({ ...rpcOptions, env: { ...env, TWR_STOP_IDLE_GRACE_MS: "1.5" } })
    assert.equal((await defaultRpc["agy/session_status"]({ sessionId })).backgroundTasksPending, true)

    await record({ fullyIdle: true })
    assert.equal((await inspect()).state, "stopped", "完全空闲结束等待")
    await record({ attemptId: "att-older" })
    assert.equal((await inspect()).state, "stopped", "不复用前一 attempt 的状态")
    await record({ turnSeq: 2 })
    assert.equal((await inspect()).state, "stopped", "不复用另一 turn 的状态")
    await record()
    await registry.markMemberSessionSettled(sessionKey)
    assert.equal((await inspect()).state, "stopped", "已结算的不再等待")
    await registry.registerMemberSession(member)
    assert.equal((await inspect()).state, "running")
    await rpc["agy/send_turn"]({ sessionId, prompt: "新一轮" })
    assert.equal(statusAtSend, null)
    assert.equal(await registry.readStopState(sessionId), null)
    assert.equal((await inspect()).state, "stopped")
  })
})

test("AGY 不自动归档未交卷的受管会话，已交卷及旧事件仍可归档", async () => {
  const archived = []
  const archiveFn = async (id) => { archived.push(id); return true }
  const event = { event: "twr-attempt-settled", sessionKey: "agy:settled" }
  for (const detail of [
    { settlement: { code: "NO_SUBMISSION" } },
    { settlement: { submitted: false } },
    { submitted: false },
  ]) {
    assert.deepEqual(await archiveSettledAgySessions({ ...event, ...detail }, { archiveFn }), [])
  }
  assert.deepEqual(archived, [])
  assert.deepEqual(await archiveSettledAgySessions({ ...event, submitted: true }, { archiveFn }), ["settled"])
  assert.deepEqual(await archiveSettledAgySessions(event, { archiveFn }), ["settled"])
})

test("hosts/agy Sidecar: createOnly=true、5 种 v4 唤醒事件格式化及面板读 v4 看板摘要", async () => {
  await withTempHome(async ({ root, env }) => {
    // 1. agy/create_session 支持 createOnly: true 省略 prompt，普通模式仍拒空 prompt
    const capturedRequests = []
    const rpc = createAgyRpcHandlers({
      env,
      convRpcFn: async (method, body) => {
        capturedRequests.push({ method, body })
        if (method === "GetConversation") {
          return { ok: true, json: { conversation: { metadata: { projectId: "proj-1" } } } }
        }
        if (method === "CreateConversation") {
          return { ok: true, json: { conversation: { id: "new-conv-1" } } }
        }
        if (method === "UpdateConversation") {
          return { ok: true, json: {} }
        }
        return { ok: true, json: {} }
      },
    })

    const createdEmpty = await rpc["agy/create_session"]({
      leadConversationId: "lead-1",
      model: "gemini-3.1-pro-high",
      createOnly: true,
      title: "scout-1",
    })
    assert.equal(createdEmpty.sessionId, "new-conv-1")
    assert.equal(createdEmpty.archived, false)
    assert.equal(capturedRequests.some((r) => r.method === "UpdateConversation"), false)
    const createBody = capturedRequests.find((r) => r.method === "CreateConversation").body
    assert.equal(Object.hasOwn(createBody, "prompt"), false)

    await assert.rejects(
      rpc["agy/create_session"]({
        leadConversationId: "lead-1",
        model: "gemini-3.1-pro-high",
      }),
      (err) => err?.code === "INVALID_PARAMS",
    )

    // 1.5 buildAgentApiInvocation 与 agy/send_turn 必须携带 --as-user 及可选 --model=<model>
    const invAsUser = buildAgentApiInvocation({
      conversationId: "conv-u1",
      content: "start task",
      model: "demo-model",
      env: { TWR_WAKE_AS_USER: "1" },
    })
    assert.equal(invAsUser.command, "agentapi")
    assert.deepEqual(invAsUser.args, ["send-message", "--as-user", "--model=demo-model", "conv-u1", "start task"])

    const invAsAgent = buildAgentApiInvocation({
      conversationId: "conv-u2",
      content: "notify",
      model: "demo-model",
      env: { TWR_WAKE_AS_USER: "0" },
    })
    assert.deepEqual(invAsAgent.args, ["send-message", "conv-u2", "notify"])

    const sendTurnInvocations = []
    const sendTurnSequence = []
    const sendTurnRpc = createAgyRpcHandlers({
      env: { ...env, ANTIGRAVITY_AGENTAPI_EXE: "/fake/agentapi" },
      execFileFn: async (cmd, args) => {
        sendTurnSequence.push({ kind: "send", args })
        sendTurnInvocations.push({ cmd, args })
        return { stdout: "", stderr: "" }
      },
      convRpcFn: async (method, body) => {
        sendTurnSequence.push({ kind: "rpc", method, body })
        return { ok: true, json: {} }
      },
    })
    const sendTurnRes = await sendTurnRpc["agy/send_turn"]({
      sessionId: "new-conv-1",
      prompt: "run first turn",
      model: "demo-model",
    })
    assert.equal(sendTurnRes.archived, false)
    assert.equal(sendTurnInvocations.length, 1)
    assert.deepEqual(sendTurnInvocations[0].args, [
      "agentapi",
      "send-message",
      "--as-user",
      "--model=demo-model",
      "new-conv-1",
      "run first turn",
    ])
    assert.equal(sendTurnSequence.length, 2)
    assert.deepEqual(sendTurnSequence[0], {
      kind: "rpc",
      method: "UpdateConversation",
      body: { conversationId: "new-conv-1", annotations: { archived: false } },
    })
    assert.equal(sendTurnSequence[1].kind, "send")

    // 1.6 archiveSettledAgySessions：仅归档确认停写的 agy 成员，不碰 dsh/unobserved/stalled 或主 Lead 会话
    const archivedSids = []
    const archiveWrap = async (sid) => {
      archivedSids.push(sid)
      return true
    }
    await archiveSettledAgySessions(
      { event: "twr-attempt-settled", conversationId: "lead-main", sessionKey: "agy:mem-1", settlement: { unobserved: false } },
      { archiveFn: archiveWrap },
    )
    await archiveSettledAgySessions(
      { event: "twr-attempt-settled", conversationId: "lead-main", sessionKey: "agy:lead-main", settlement: { unobserved: false } },
      { archiveFn: archiveWrap },
    )
    await archiveSettledAgySessions(
      { event: "twr-attempt-settled", conversationId: "lead-main", sessionKey: "dsh:dsh-1", settlement: { unobserved: false } },
      { archiveFn: archiveWrap },
    )
    await archiveSettledAgySessions(
      { event: "twr-attempt-settled", conversationId: "lead-main", sessionKey: "agy:mem-unobs", settlement: { unobserved: true } },
      { archiveFn: archiveWrap },
    )
    await archiveSettledAgySessions(
      { event: "twr-attempt-unobserved", conversationId: "lead-main", sessionKey: "agy:mem-lost" },
      { archiveFn: archiveWrap },
    )
    await archiveSettledAgySessions(
      { event: "twr-attempt-stalled", conversationId: "lead-main", sessionKey: "agy:mem-stall" },
      { archiveFn: archiveWrap },
    )
    await archiveSettledAgySessions(
      {
        event: "agent-batch-settled",
        conversationId: "lead-main",
        results: [
          { platform: "agy", sessionKey: "agy:dir-1", status: "done", confirmedStopped: true },
          { platform: "agy", sessionKey: "agy:dir-unproven", status: "failed", confirmedStopped: false },
          { platform: "dsh", sessionKey: "dsh:dir-dsh", status: "done", confirmedStopped: true },
        ],
      },
      { archiveFn: archiveWrap },
    )
    assert.deepEqual(archivedSids, ["mem-1", "dir-1"])

    // 2. formatWakeMessage 覆盖 5 种 v4 事件且无旧 tw status / tw-progress 残留
    for (const ev of [
      { event: "twr-attempt-settled", projectRoot: "/tmp/p", taskId: "t1", attemptId: "att-1", role: "owner", unitId: "u1", status: "settled", submitted: true },
      { event: "twr-attempt-unobserved", projectRoot: "/tmp/p", taskId: "t1", attemptId: "att-2", role: "owner", unitId: "u1" },
      { event: "twr-attempt-stalled", projectRoot: "/tmp/p", taskId: "t1", attemptId: "att-3", sessionKey: "agy:c1", idleSec: 605 },
      { event: "agent-batch-settled", projectRoot: "/tmp/p", batchId: "b1", results: [{ platform: "agy", sessionKey: "agy:c2", status: "done" }] },
      { event: "agent-batch-stalled", projectRoot: "/tmp/p", batchId: "b1", platform: "agy", sessionKey: "agy:c2", idleSec: 605 },
    ]) {
      const msg = formatWakeMessage(ev)
      assert.ok(msg.title && msg.content)
      assert.doesNotMatch(msg.content, /tw status|tw-progress/)
    }

    const settled = { event: "twr-attempt-settled", taskId: "t1", settlement: { reportPath: "ignored.md" } }
    const baseline = formatWakeMessage({ event: "twr-attempt-settled", taskId: "t1" })
    for (const reportPath of [undefined, null, 42, "", " \x00\r\n\u2028\u2029 "]) {
      assert.deepEqual(formatWakeMessage({ ...settled, reportPath }), baseline)
    }
    const suffix = `${"r".repeat(221)}.md`
    const reportPath = ` \r.team-work/reports/\x00${suffix}\r\n\u2028\u2029secret=masked-fixture\x7f `
    assert.deepEqual(formatWakeMessage({ ...settled, reportPath }), {
      ...baseline,
      content: `${baseline.content}\n报告（相对项目根，可直接读取）：.team-work/reports/ ${suffix}   [REDACTED]`,
    })
    const unobserved = { event: "twr-attempt-unobserved", taskId: "t1" }
    assert.deepEqual(formatWakeMessage({ ...unobserved, reportPath }), formatWakeMessage(unobserved))

    // 3. 面板 API handler 读取 twr-panel-state.json 并投影真实 v4 task.json 摘要
    const projRoot = path.join(root, "panel-proj")
    await fsp.mkdir(projRoot, { recursive: true })
    await mutateTask(
      projRoot,
      "task-panel",
      (t) => {
        t.units.u1 = { id: "u1", title: "测试包", kind: "code", status: "running", writeScope: ["src/"], dependsOn: [] }
        return { result: t }
      },
      { createIfMissing: true, title: "面板测试任务" },
    )

    const registry = createMemberRegistry({ env })
    await registry.upsertPanelSession({
      sessionId: "sess-1",
      sessionKey: "agy:sess-1",
      platform: "agy",
      mode: "managed",
      status: "running",
      projectRoot: projRoot,
      taskId: "task-panel",
      unitId: "u1",
      station: "builder",
      role: "owner",
      leadConversationId: "lead-panel",
      startedAt: new Date().toISOString(),
    })

    const membersHandler = createMembersApiHandler({ env })
    const panelRes = await membersHandler({ conversationId: "lead-panel" })
    assert.equal(panelRes.ok, true)
    assert.equal(panelRes.members.length, 1)
    assert.equal(panelRes.members[0].taskId, "task-panel")
    assert.equal(panelRes.members[0].mode, "managed")
    assert.equal(panelRes.members[0].taskSummary.totalUnits, 1)

    // 4. Sidecar agy/session_status 缺省/未知 runState 不得假定 IDLE，串联 AgyConvRunner 必须返 unknown
    const statusUnknownRpc = createAgyRpcHandlers({
      env,
      convRpcFn: async (method) => {
        if (method === "GetConversation") return { ok: true, json: { conversation: { state: {} } } }
        return { ok: true, json: {} }
      },
    })
    const unknownClient = {
      request: (m, p) => statusUnknownRpc[m](p),
    }
    const runnerUnknown = new AgyConvRunner({ sidecarClient: unknownClient })
    const obsUnknown = await runnerUnknown.inspect({ hostSessionId: "s-unknown-1" })
    assert.equal(obsUnknown.state, "unknown")

    // 5. createBucketedSender 发送失败不产生 unhandledRejection
    let unhandledCount = 0
    const onUnhandled = () => { unhandledCount += 1 }
    process.once("unhandledRejection", onUnhandled)
    const sender = createBucketedSender({
      execFileFn: async () => { throw new Error("send failed") },
      env: { ...env, ANTIGRAVITY_AGENTAPI_EXE: "/nonexistent/agentapi" },
    })
    await assert.rejects(sender.send({ conversationId: "conv-err", title: "t", content: "c" }), /send failed/)
    await new Promise((r) => setTimeout(r, 20))
    process.off("unhandledRejection", onUnhandled)
    assert.equal(unhandledCount, 0)

    // 6. DSH 观测流写读端联调 & Notifier 脱敏 lastText
    await registry.upsertPanelSession({
      sessionId: "dsh-sess-1",
      sessionKey: "dsh:dsh-sess-1",
      platform: "dsh",
      mode: "managed",
      status: "running",
      projectRoot: projRoot,
      taskId: "task-panel",
      unitId: "u1",
      station: "builder",
      role: "owner",
      leadConversationId: "lead-panel",
      startedAt: new Date().toISOString(),
    })
    await registry.appendStreamEvent("dsh-sess-1", { kind: "tool_call", callId: "c1", name: "grep", input: "Authorization: Bearer secret-123" })
    // 跨分片 JSON 敏感键值不得拼接还原
    await registry.appendStreamEvent("dsh-sess-1", { kind: "assistant", text: '{"api_key":"sk-frag-' })
    await registry.appendStreamEvent("dsh-sess-1", { kind: "assistant", text: '99999"} ok' })
    const streamHandler = createMemberStreamApiHandler({ env })
    const streamRes = await streamHandler({ conversationId: "lead-panel", sessionId: "dsh-sess-1" })
    assert.equal(streamRes.ok, true)
    assert.equal(streamRes.events.length, 2)
    assert.match(streamRes.events[0].input, /\[REDACTED\]/)
    assert.doesNotMatch(streamRes.events[0].input, /secret-123/)
    assert.doesNotMatch(streamRes.events[1].text, /sk-frag-|99999/)

    let deliveredWakeJson = null
    const notifier = createWakeNotifier({
      connectStream: async () => {
        const { PassThrough } = await import("node:stream")
        const s = new PassThrough()
        s.on("data", (d) => {
          for (const line of d.toString("utf8").split("\n").filter(Boolean)) {
            const msg = JSON.parse(line)
            if (msg.event) {
              deliveredWakeJson = msg
              s.write(JSON.stringify({ ack: true }) + "\n")
            }
          }
        })
        return s
      },
    })
    await notifier.notify({
      event: "agent-batch-settled",
      batchId: "b1",
      results: [{ platform: "agy", sessionKey: "agy:s1", status: "done", lastText: 'Bearer topsecret-999 {"api_key":"sk-json-999"}' }],
    })
    assert.doesNotMatch(deliveredWakeJson.results[0].lastText, /topsecret-999|sk-json-999/)

    // 7. 仅凭 env.HOME（不显式传 mapPath/socketPath）读写 conv-map、notifier 与 sidecar-client 路径一致，且 2 MiB 上限绝不超写
    const { writeConversationId: writeConvByEnv, readConversationId: readConvByEnv } = await import("../hosts/agy/conv-map.mjs")
    const { defaultWakeSocketPath: wakePathByEnv } = await import("../hosts/agy/notifier.mjs")
    const { defaultRpcSocketPath: rpcPathByEnv } = await import("../transport/runners/sidecar-client.mjs")
    const isolatedEnv = { HOME: path.join(root, "iso-home") }
    await fsp.mkdir(isolatedEnv.HOME, { recursive: true })
    await writeConvByEnv({ projectRoot: projRoot, taskId: "t-iso", conversationId: "lead-iso-1", env: isolatedEnv })
    assert.equal(await readConvByEnv({ projectRoot: projRoot, taskId: "t-iso", env: isolatedEnv }), "lead-iso-1")
    assert.ok(wakePathByEnv(isolatedEnv).startsWith(isolatedEnv.HOME))
    assert.ok(rpcPathByEnv(isolatedEnv).startsWith(isolatedEnv.HOME))

    const streamCapFile = path.join(registry.streamsDir, "cap-sess.jsonl")
    const hugeChunk = "z".repeat(4000)
    await fsp.writeFile(streamCapFile, `${JSON.stringify({ kind: "assistant", text: hugeChunk })}\n`.repeat(520), { mode: 0o600 })
    const registryPeer = createMemberRegistry({ env })
    const [w1, w2] = await Promise.all([
      registry.appendStreamEvent("cap-sess", { kind: "assistant", text: hugeChunk }),
      registryPeer.appendStreamEvent("cap-sess", { kind: "assistant", text: hugeChunk }),
    ])
    assert.equal(w1, false)
    assert.equal(w2, false)
    const statCap = await fsp.stat(streamCapFile)
    assert.ok(statCap.size <= 2 * 1024 * 1024, `观测流文件不可超 2 MiB，实际 ${statCap.size}`)
  })
})

test("member-registry 安全加固：跨 TTL 复用防错配、字节级流式边界脱敏、内部记录严校验与 2 MiB 临界并发写 + hook 豁免", async () => {
  await withTempHome(async ({ root, env }) => {
    const registry = createMemberRegistry({ env })

    // 1. 跨 TTL 过期后 B 复用同载荷 -> 延迟 A 消费抛 AMBIGUOUS_CALL_BINDING
    const sameArgs = { projectRoot: root, taskId: "t-exp-reuse", unitId: "u1", status: "completed", summary: "same" }
    const t0 = 1_700_100_000_000
    await registry.recordCallerBinding("conv-A", "tw-submit", sameArgs, { attemptId: "att-A", now: t0, ttlMs: 30_000 })
    // t0 + 40s 时 conv-A 已过期超过 30s，B 以相同参数登记，随后若再触发消费必拒绝猜测
    await registry.recordCallerBinding("conv-B", "tw-submit", sameArgs, { attemptId: "att-B", now: t0 + 40_000, ttlMs: 30_000 })
    await assert.rejects(
      () => registry.consumeCallerBindingRecord("tw-submit", sameArgs, { now: t0 + 41_000, ttlMs: 30_000 }),
      (e) => e?.code === "AMBIGUOUS_CALL_BINDING",
    )

    // 2. 3 组跨分片流式脱敏（直接读原始 .jsonl 磁盘字节断言零明文泄漏）
    // (a) JSON 键名腰斩
    await registry.appendStreamEvent("split-json-key", { kind: "assistant", text: '{"api_' })
    await registry.appendStreamEvent("split-json-key", { kind: "assistant", text: 'key":"sk-split-key-999"} tail' })
    await registry.flushStreams()
    const rawSplitKey = await fsp.readFile(path.join(registry.streamsDir, "split-json-key.jsonl"), "utf8")
    assert.match(rawSplitKey, /\[REDACTED\]/)
    assert.doesNotMatch(rawSplitKey, /sk-split-key-999/)

    // (b) Bearer 词与值腰斩
    await registry.appendStreamEvent("split-bearer", { kind: "assistant", text: "Authorization: Bear" })
    await registry.appendStreamEvent("split-bearer", { kind: "assistant", text: "er tok-part1" })
    await registry.appendStreamEvent("split-bearer", { kind: "assistant", text: "part2 done" })
    await registry.flushStreams()
    const rawBearer = await fsp.readFile(path.join(registry.streamsDir, "split-bearer.jsonl"), "utf8")
    assert.match(rawBearer, /\[REDACTED\]/)
    assert.doesNotMatch(rawBearer, /tok-part1|part2/)

    // (c) 中间穿插 tool_call / thought / usage 后继续输出敏感值
    await registry.appendStreamEvent("interleave-kind", { kind: "assistant", text: "Bearer tokA-" })
    await registry.appendStreamEvent("interleave-kind", { kind: "tool_call", callId: "tc1", name: "ls", input: "src" })
    await registry.appendStreamEvent("interleave-kind", { kind: "thought", text: '{"secret":"thought-sec-111"}' })
    await registry.appendStreamEvent("interleave-kind", { kind: "usage", used: 1200, size: 8000 })
    await registry.appendStreamEvent("interleave-kind", { kind: "assistant", text: "restA next" })
    await registry.flushStreams()
    const rawInterleave = await fsp.readFile(path.join(registry.streamsDir, "interleave-kind.jsonl"), "utf8")
    assert.match(rawInterleave, /\[REDACTED\]/)
    assert.doesNotMatch(rawInterleave, /tokA-|restA|thought-sec-111/)

    // 3. member-convs.json 局部坏条目在锁内备份隔离并完整保留健康受管成员记录；顶层损坏备份重建
    const strictReg = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(root, "strict-members.json") } })
    await strictReg.registerMemberSession({ mode: "managed", sessionKey: "agy:healthy-1", hostSessionId: "healthy-1", platform: "agy", attemptId: "att-h1" })
    await strictReg.registerMemberSession({ mode: "managed", sessionKey: "agy:ok-1", hostSessionId: "ok-1", platform: "agy" })
    const parsedStrict = JSON.parse(await fsp.readFile(strictReg.memberConvsPath, "utf8"))
    delete parsedStrict.members["agy:ok-1"].updatedAt
    await fsp.writeFile(strictReg.memberConvsPath, JSON.stringify(parsedStrict), "utf8")
    // 无锁读取触发锁内双检备份并仅隔离坏条目，保留健康成员
    const [rLookupHealthy, rLookupBad, rRegNew] = await Promise.all([
      strictReg.lookupMemberByConvId("healthy-1"),
      strictReg.lookupMemberByConvId("ok-1"),
      strictReg.registerMemberSession({ mode: "direct", sessionKey: "agy:ok-2", hostSessionId: "ok-2", platform: "agy" }),
    ])
    assert.equal(rLookupHealthy?.sessionKey, "agy:healthy-1")
    assert.equal(rLookupHealthy?.attemptId, "att-h1")
    assert.equal(rLookupBad, null)
    assert.equal(rRegNew, true)
    assert.equal((await strictReg.lookupMemberByConvId("healthy-1"))?.attemptId, "att-h1")
    assert.equal((await strictReg.lookupMemberByConvId("ok-2"))?.sessionKey, "agy:ok-2")
    const rootFiles = await fsp.readdir(root)
    assert.ok(rootFiles.some((f) => f.startsWith("strict-members.json.corrupt-")))

    // 4. 两独立实例在文件剩余约 800B 临界点并发写入，严守 2 MiB 硬上限且恰有一方写入成功
    const edgeFile = path.join(registry.streamsDir, "edge-cap.jsonl")
    await fsp.mkdir(registry.streamsDir, { recursive: true })
    const padSize = 2 * 1024 * 1024 - 800
    const lineTemplate = `${JSON.stringify({ kind: "assistant", text: "a".repeat(1000) })}\n`
    const countLines = Math.floor(padSize / Buffer.byteLength(lineTemplate, "utf8"))
    let initialBytes = lineTemplate.repeat(countLines)
    const diff = padSize - Buffer.byteLength(initialBytes, "utf8")
    if (diff > 50) {
      initialBytes += `${JSON.stringify({ kind: "assistant", text: "b".repeat(diff - 35) })}\n`
    }
    await fsp.writeFile(edgeFile, initialBytes, { mode: 0o600 })
    const peerA = createMemberRegistry({ env })
    const peerB = createMemberRegistry({ env })
    const [rEdgeA, rEdgeB] = await Promise.all([
      peerA.appendStreamEvent("edge-cap", { kind: "assistant", text: "x".repeat(450) }),
      peerB.appendStreamEvent("edge-cap", { kind: "assistant", text: "y".repeat(450) }),
    ])
    await Promise.all([peerA.flushStreams(), peerB.flushStreams()])
    assert.equal(Number(rEdgeA === true) + Number(rEdgeB === true), 1, "剩余约 800B 时两个 450B+ 元数据载荷须恰有一条成功、一条截断拒写")
    const edgeStat = await fsp.stat(edgeFile)
    assert.ok(edgeStat.size <= 2 * 1024 * 1024, `临界并发写不得突破 2 MiB 上限，实际 ${edgeStat.size}`)

    // 4.5 P0-5 全切点（含逐 1 字符切分与转义引号/连续反斜杠）脱敏且 flushStreams() 不丢正常前后文 + direct-call-bind.json 损坏 Fail-Closed + P1-4 注册表口径统一
    const matrixCases = [
      { name: "json-key", input: 'prefix {"api_key":"sk-split-999"} suffix', secretRe: /sk-split-999/, keepBefore: "prefix", keepAfter: "suffix", expectedJoined: 'prefix {"api_key":"[REDACTED]"} suffix' },
      { name: "json-escaped-quote", input: 'prefix {"api_key":"sk-a\\"b\\\\"} suffix', secretRe: /sk-a|b\\/, keepBefore: "prefix", keepAfter: "suffix", expectedJoined: 'prefix {"api_key":"[REDACTED]"} suffix' },
      { name: "json-triple-bs-quote", input: 'prefix {"api_key":"sk-\\\\\\"c"} suffix', secretRe: /sk-|\\+"c/, keepBefore: "prefix", keepAfter: "suffix", expectedJoined: 'prefix {"api_key":"[REDACTED]"} suffix' },
      { name: "auth-bearer", input: "head Authorization: Bearer tok-xyz-789 tail", secretRe: /tok-xyz-789/, keepBefore: "head", keepAfter: "tail", expectedJoinedRe: /^head (?:Authorization: )?\[REDACTED\] tail$/ },
      { name: "kv-bearer", input: "intro Bearer sec-abc-123 outro", secretRe: /sec-abc-123/, keepBefore: "intro", keepAfter: "outro" },
    ]
    for (const mc of matrixCases) {
      for (let split = 1; split < mc.input.length; split += 1) {
        const sid = `cut-${mc.name}-${split}`
        await registry.appendStreamEvent(sid, { kind: "assistant", text: mc.input.slice(0, split) })
        await registry.appendStreamEvent(sid, { kind: "assistant", text: mc.input.slice(split) })
        await registry.flushStreams()
        const rawBytes = await fsp.readFile(path.join(registry.streamsDir, `${sid}.jsonl`), "utf8")
        assert.doesNotMatch(rawBytes, mc.secretRe, `${sid}: 切点 ${split} 不得泄漏明文`)
        assert.match(rawBytes, /\[REDACTED\]/)
        const joined = rawBytes.trim().split("\n").map((l) => JSON.parse(l).text ?? "").join("")
        assert.doesNotMatch(joined, mc.secretRe, `${sid}: 重拼 joined 不得含敏感明文片段`)
        if (mc.expectedJoined) {
          assert.equal(joined, mc.expectedJoined, `${sid}: 重拼 joined 必须精确还原前后缀与 JSON 闭合并脱敏`)
        }
        if (mc.expectedJoinedRe) {
          assert.match(joined, mc.expectedJoinedRe, `${sid}: 重拼 joined 必须符合合法脱敏格式`)
        }
        assert.ok(joined.includes(mc.keepBefore) && joined.includes(mc.keepAfter), `${sid}: flush 后正常前后文必须完整保留，实际 "${joined}"`)
      }
      // 逐 1 字符流式切分
      const charSid = `char1-${mc.name}`
      for (const ch of mc.input) {
        await registry.appendStreamEvent(charSid, { kind: "assistant", text: ch })
      }
      await registry.flushStreams()
      const charRaw = await fsp.readFile(path.join(registry.streamsDir, `${charSid}.jsonl`), "utf8")
      assert.doesNotMatch(charRaw, mc.secretRe)
      assert.match(charRaw, /\[REDACTED\]/)
      const charJoined = charRaw.trim().split("\n").map((l) => JSON.parse(l).text ?? "").join("")
      assert.doesNotMatch(charJoined, mc.secretRe, `${charSid}: 逐字重拼 charJoined 不得含敏感明文片段`)
      if (mc.expectedJoined) {
        assert.equal(charJoined, mc.expectedJoined, `${charSid}: 逐字重拼 charJoined 必须精确还原`)
      }
      if (mc.expectedJoinedRe) {
        assert.match(charJoined, mc.expectedJoinedRe, `${charSid}: 逐字重拼 charJoined 必须符合合法脱敏格式`)
      }
      assert.ok(charJoined.includes(mc.keepBefore) && charJoined.includes(mc.keepAfter), `${charSid}: 逐字流 flush 后不得丢正常文本，实际 "${charJoined}"`)
    }

    // flush-only 尾部暂存文本不得丢失（如单字符后缀被 holdback 后随 flush 吐出）
    await registry.appendStreamEvent("flush-tail-only", { kind: "assistant", text: "hello " })
    await registry.appendStreamEvent("flush-tail-only", { kind: "assistant", text: "a" })
    await registry.flushStreams()
    const tailJoined = (await fsp.readFile(path.join(registry.streamsDir, "flush-tail-only.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).text ?? "")
      .join("")
    assert.equal(tailJoined, "hello a")

    const corruptBindReg = createMemberRegistry({ env: { ...env, TWR_DIRECT_CALL_BIND_PATH: path.join(root, "corrupt-bind.json") } })
    await fsp.writeFile(corruptBindReg.directCallBindPath, "{ broken bind json", "utf8")
    assert.equal(await corruptBindReg.consumeCallerBindingRecord("tw-submit", { projectRoot: root, taskId: "t" }), null)
    assert.ok((await fsp.readdir(root)).some((f) => f.startsWith("corrupt-bind.json.corrupt-")))
    assert.equal(await corruptBindReg.recordCallerBinding("c-x", "tw-submit", { projectRoot: root, taskId: "t" }), true)
    assert.equal((await corruptBindReg.consumeCallerBindingRecord("tw-submit", { projectRoot: root, taskId: "t" }))?.conversationId, "c-x")
    // 内层 queues / taintedKeys 非法结构备份隔离后继续，不触发 CALL_BIND_CORRUPT 全局硬阻断
    await fsp.writeFile(corruptBindReg.directCallBindPath, JSON.stringify({ schemaVersion: 2, queues: { k1: [{ conversationId: "", ts: 1 }] } }), "utf8")
    assert.equal(await corruptBindReg.consumeCallerBindingRecord("tw-submit", { projectRoot: root, taskId: "t" }), null)
    await fsp.writeFile(corruptBindReg.directCallBindPath, JSON.stringify({ schemaVersion: 2, queues: {}, taintedKeys: { k1: { reason: "r", ts: "bad" } } }), "utf8")
    assert.equal(await corruptBindReg.recordCallerBinding("c-x2", "tw-submit", { projectRoot: root, taskId: "t" }), true)
    assert.equal((await corruptBindReg.consumeCallerBindingRecord("tw-submit", { projectRoot: root, taskId: "t" }))?.conversationId, "c-x2")

    // P1-4 补强：非法 turnSeq（0 / 小数）、无冒号键与 sessionKey 冲突、非字符串 expectedAttemptId 全部显式拦截（坏记录在读时备份隔离，写入仍严拦）
    const p14Reg = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(root, "p14-members.json") } })
    await assert.rejects(
      () => p14Reg.registerMemberSession({ mode: "direct", sessionKey: "agy:ts-bad0", hostSessionId: "ts-bad0", turnSeq: 0 }),
      (e) => e?.code === "INVALID_PARAMS",
    )
    await assert.rejects(
      () => p14Reg.registerMemberSession({ mode: "direct", sessionKey: "agy:ts-badf", hostSessionId: "ts-badf", turnSeq: 1.5 }),
      (e) => e?.code === "INVALID_PARAMS",
    )
    const noColonReg = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(root, "nocolon-convs.json") } })
    await fsp.writeFile(
      noColonReg.memberConvsPath,
      JSON.stringify({ schemaVersion: 2, members: { "raw-a": { sessionKey: "raw-b", mode: "direct", active: true, updatedAt: Date.now() } } }),
      "utf8",
    )
    assert.equal(await noColonReg.lookupSessionRecord("raw-a"), null)
    await p14Reg.registerMemberSession({ mode: "managed", sessionKey: "dsh:exp-str", hostSessionId: "exp-str", platform: "dsh", attemptId: "att-exp" })
    assert.equal(await p14Reg.markMemberSessionSettled("dsh:exp-str", { expectedAttemptId: 123 }), false)
    assert.equal((await p14Reg.lookupSessionRecord("dsh:exp-str")).active, true)

    // P1-4 补强（反例）：非法 sessionKey 类型、hostSessionId 跨身份、跨平台同名 ID 矛盾条目在读时被备份隔离（且保留同文件健康条目），写入仍同源拒写且不改磁盘原文件
    for (const [label, badRecord] of [
      ["non-str-sk", { sessionKey: 123, hostSessionId: "b", mode: "managed", updatedAt: Date.now() }],
      ["missing-sk-diff-host", { hostSessionId: "b", mode: "managed", updatedAt: Date.now() }],
      ["same-sk-diff-host", { sessionKey: "dsh:a", hostSessionId: "b", mode: "managed", updatedAt: Date.now() }],
      ["cross-plat-host", { sessionKey: "dsh:a", platform: "dsh", hostSessionId: "agy:a", mode: "direct", active: true, turnSeq: 1, updatedAt: Date.now() }],
      ["cross-plat-conv", { sessionKey: "dsh:a", platform: "dsh", conversationId: "agy:a", mode: "direct", active: true, turnSeq: 1, updatedAt: Date.now() }],
    ]) {
      const badFileReg = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(root, `p14-bad-${label}.json`) } })
      await fsp.writeFile(
        badFileReg.memberConvsPath,
        JSON.stringify({
          schemaVersion: 2,
          members: {
            "dsh:a": badRecord,
            "agy:keep-ok": { sessionKey: "agy:keep-ok", hostSessionId: "keep-ok", platform: "agy", mode: "managed", active: true, updatedAt: Date.now() },
          },
        }),
        "utf8",
      )
      assert.equal(await badFileReg.lookupSessionRecord("dsh:a"), null)
      assert.equal((await badFileReg.lookupSessionRecord("agy:keep-ok"))?.sessionKey, "agy:keep-ok")
    }
    const beforeP14Bytes = await fsp.readFile(p14Reg.memberConvsPath, "utf8")
    for (const badWrite of [
      { mode: "direct", sessionKey: "dsh:a", hostSessionId: "agy:a", platform: "dsh" },
      { mode: "direct", sessionKey: "dsh:a", hostSessionId: "a", platform: "agy" },
      { mode: "direct", sessionKey: "x", hostSessionId: "a", platform: "dsh" },
      { mode: "direct", sessionKey: 123, hostSessionId: "a", platform: "dsh" },
    ]) {
      await assert.rejects(
        () => p14Reg.registerMemberSession(badWrite),
        (e) => e?.code === "INVALID_PARAMS",
      )
    }
    assert.equal(await fsp.readFile(p14Reg.memberConvsPath, "utf8"), beforeP14Bytes, "非法 registerMemberSession 拒写后绝不可更改磁盘原文件")

    // 省略 platform 登记或磁盘缺少 platform 字段时，跨平台完整键查询不得误命中
    await p14Reg.registerMemberSession({ mode: "direct", sessionKey: "dsh:only-dsh", hostSessionId: "only-dsh" })
    assert.equal(await p14Reg.lookupSessionRecord("agy:only-dsh"), null)
    assert.equal((await p14Reg.lookupSessionRecord("dsh:only-dsh"))?.sessionKey, "dsh:only-dsh")
    const legacyNoPlatReg = createMemberRegistry({ env: { ...env, TWR_MEMBER_CONVS_PATH: path.join(root, "legacy-no-plat.json") } })
    await fsp.writeFile(
      legacyNoPlatReg.memberConvsPath,
      JSON.stringify({ schemaVersion: 2, members: { "dsh:legacy-no-plat": { sessionKey: "dsh:legacy-no-plat", hostSessionId: "legacy-no-plat", mode: "direct", active: true, updatedAt: Date.now() } } }),
      "utf8",
    )
    assert.equal(await legacyNoPlatReg.lookupSessionRecord("agy:legacy-no-plat"), null)

    // P2-1 补强：recentIdentities 空串条目隔离后保留有效记录 + 2048 键边界保留 / 第 2049 键 CALL_BIND_CAPACITY_OVERFLOW 且原文件不变 / 超 24h 保护窗恢复
    await fsp.writeFile(
      corruptBindReg.directCallBindPath,
      JSON.stringify({ schemaVersion: 2, queues: {}, recentIdentities: { k1: { identity: "   ", ts: Date.now() } } }),
      "utf8",
    )
    assert.equal(await corruptBindReg.recordCallerBinding("c-x3", "tw-submit", { projectRoot: root, taskId: "t" }), true)

    const capReg = createMemberRegistry({ env: { ...env, TWR_DIRECT_CALL_BIND_PATH: path.join(root, "cap-2048-bind.json") } })
    const baseCapT = 1_700_000_000_000
    const exact2048Recent = {}
    for (let i = 0; i < 2048; i += 1) {
      exact2048Recent[`hist-${i}`] = { identity: `c-${i}\0`, ts: baseCapT }
    }
    await fsp.writeFile(
      capReg.directCallBindPath,
      JSON.stringify({ schemaVersion: 2, queues: {}, taintedKeys: {}, recentIdentities: exact2048Recent }),
      "utf8",
    )
    // 第 2048 条历史记录在窗口内必须完整保留不触发超限
    const exact2048Ok = await capReg.recordCallerBinding("cap-c1", "tw-submit", { projectRoot: root, taskId: "cap-2048" }, { now: baseCapT })
    assert.equal(exact2048Ok, true)
    const after2048 = JSON.parse(await fsp.readFile(capReg.directCallBindPath, "utf8"))
    assert.equal(Object.keys(after2048.recentIdentities).length, 2048)
    // 引入第 2049 条刚过期的队列记录 -> 触发第 2049 条 recentIdentities -> 抛 CALL_BIND_CAPACITY_OVERFLOW 且原文件字节不变
    const saved2048 = {
      schemaVersion: 2,
      queues: { "stale-2049-q": [{ conversationId: "old-s", ts: baseCapT }] },
      taintedKeys: after2048.taintedKeys,
      recentIdentities: exact2048Recent,
    }
    const frozen2048Str = JSON.stringify(saved2048)
    await fsp.writeFile(capReg.directCallBindPath, frozen2048Str, "utf8")
    await assert.rejects(
      () => capReg.recordCallerBinding("cap-next", "tw-submit", { projectRoot: root, taskId: "cap-over" }, { now: baseCapT + 60_000 }),
      (e) => e?.code === "CALL_BIND_CAPACITY_OVERFLOW",
    )
    assert.equal(await fsp.readFile(capReg.directCallBindPath, "utf8"), frozen2048Str, "超限拒写时绝不得破坏或改写原有绑定文件")
    // 超过 24 小时安全窗口后旧历史过期释放，新登记正常恢复
    const recoveredAfter25h = await capReg.recordCallerBinding("cap-next", "tw-submit", { projectRoot: root, taskId: "cap-over" }, { now: baseCapT + 25 * 60 * 60 * 1000 })
    assert.equal(recoveredAfter25h, true)

    // 5. record-conv.mjs 对 tw-app-config（get 与 save）：无 conversationId 放行；受控执行成员会话严格 deny
    const { execFile } = await import("node:child_process")
    const { fileURLToPath } = await import("node:url")
    const hookScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../hosts/agy/hooks/record-conv.mjs")
    const runHook = (payloadObj) =>
      new Promise((resolve, reject) => {
        const child = execFile(process.execPath, [hookScript], { env: { ...process.env, ...env } }, (err, stdout, stderr) => {
          if (err) reject(new Error(stderr || err.message))
          else resolve(JSON.parse(stdout.trim()))
        })
        child.stdin.end(JSON.stringify(payloadObj))
      })
    assert.equal((await runHook({ toolCall: { name: "tw-app-config", args: { action: "get" } } })).decision, "allow")
    assert.equal((await runHook({ toolCall: { name: "tw-app-config", args: { action: "save", stations: {} } } })).decision, "allow")

    await registry.registerMemberSession({ mode: "managed", sessionKey: "agy:mem-hook-1", hostSessionId: "mem-hook-1", platform: "agy" })
    assert.equal(
      (await runHook({ conversationId: "mem-hook-1", toolCall: { name: "tw-app-config", args: { action: "get" } } })).decision,
      "deny",
    )
    assert.equal(
      (await runHook({ conversationId: "mem-hook-1", toolCall: { name: "tw-app-config", args: { action: "save", stations: {} } } })).decision,
      "deny",
    )

    // 6. computeCallerBindKey 对 agent-dispatch 的扁平单任务、followup 与 cancel 生成互相区分的稳定指纹
    const kSpawnFlat = computeCallerBindKey("agent-dispatch", { action: "spawn", station: "scout", prompt: "inspect" })
    const kSpawnCancel = computeCallerBindKey("agent-dispatch", { action: "cancel", batchId: "b-1" })
    const kFollow = computeCallerBindKey("agent-dispatch", { action: "followup", sessionKey: "agy:s-1", prompt: "next" })
    assert.notEqual(kSpawnFlat, kSpawnCancel)
    assert.notEqual(kSpawnFlat, kFollow)
    assert.equal(
      kSpawnFlat,
      computeCallerBindKey("agent-dispatch", { prompt: "inspect", station: "scout", action: "spawn" }),
    )
  })
})
